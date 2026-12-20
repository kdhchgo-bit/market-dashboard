import assert from 'node:assert/strict';
import test from 'node:test';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';

function makeTicks(count, { startTime = 1_700_000_040, ticksPerBar = 50, barIntervalSec = 60, startId = 1 } = {}) {
  const ticks = new Array(count);
  for (let i = 0; i < count; i++) {
    const barIdx = Math.floor(i / ticksPerBar);
    const inBar = i % ticksPerBar;
    ticks[i] = {
      time: startTime + barIdx * barIntervalSec + (inBar % barIntervalSec),
      id: startId + i,
      price: 50000 + (i % 10),
      qty: (i % 3) + 1,
      side: i % 2 === 0 ? 'ask' : 'bid',
    };
  }
  return ticks;
}

test('DEFAULT_MAX_TICKS is 20_000 and explicit options.maxTicks is respected', () => {
  const defProc = createFootprintProcessor({ market: 'crypto', interval: '1m' });
  const batch = makeTicks(25_000);
  defProc.mergeHistoricalTicks(batch);
  assert.equal(defProc.getTicks().length, 20_000);
  assert.equal(defProc.getTicks()[0].id, 5_001);

  const customProc = createFootprintProcessor({ market: 'crypto', interval: '1m', maxTicks: 150 });
  customProc.mergeHistoricalTicks(batch.slice(0, 500));
  assert.equal(customProc.getTicks().length, 150);
  assert.equal(customProc.getTicks()[0].id, 351);
});

test('incremental mergeHistoricalTicks deduplicates even after tickBuffer eviction and updates partial flags', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 10,
  });

  // First batch: 2 bars, 10 ticks each -> 20 ticks total, tickBuffer keeps only last 10 (bar 2)
  const start = 1_700_000_040;
  const bar1Ticks = makeTicks(10, { startTime: start, ticksPerBar: 10, startId: 1 });
  const bar2Ticks = makeTicks(10, { startTime: start + 60, ticksPerBar: 10, startId: 11 });

  proc.mergeHistoricalTicks([...bar1Ticks, ...bar2Ticks], { partialTimes: new Set([start]) });
  assert.equal(proc.getTicks().length, 10);
  assert.equal(proc.getFootprints().length, 2);
  assert.equal(proc.getFootprints()[0].tradeCount, 10);
  assert.equal(proc.getFootprints()[0].partial, true);

  // Re-send bar1Ticks (already evicted from tickBuffer) + 1 new tick for bar1 + bar3Ticks
  const extraBar1Tick = { time: start + 15, id: 999, price: 50005, qty: 4, side: 'ask' };
  const bar3Ticks = makeTicks(5, { startTime: start + 120, ticksPerBar: 5, startId: 21 });
  const bars = proc.mergeHistoricalTicks([...bar1Ticks, extraBar1Tick, ...bar3Ticks], { partialTimes: new Set([start + 120]) });

  assert.equal(bars.length, 3);
  assert.equal(bars[0].tradeCount, 11); // 10 original (not double-counted) + 1 new
  assert.equal(bars[0].partial, undefined);
  assert.equal(bars[1].tradeCount, 10);
  assert.equal(bars[2].tradeCount, 5);
  assert.equal(bars[2].partial, true);
});

test('mergeHistoricalTicksAsync yields to event loop per chunkSize and supports AbortSignal', async () => {
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m' });
  const ticks = makeTicks(2_500);

  let yieldTicks = 0;
  let running = true;
  const probe = () => {
    yieldTicks++;
    if (running) setImmediate(probe);
  };
  setImmediate(probe);

  const bars = await proc.mergeHistoricalTicksAsync(ticks, { chunkSize: 500 });
  running = false;

  assert.equal(bars.length, 50);
  assert.ok(yieldTicks >= 4, `expected >= 4 event loop yields, got ${yieldTicks}`);

  // Pre-aborted signal
  const preController = new AbortController();
  preController.abort();
  await assert.rejects(
    () => proc.mergeHistoricalTicksAsync(makeTicks(100, { startId: 10000 }), { signal: preController.signal }),
    { name: 'AbortError' },
  );

  // Abort mid-flight
  const midController = new AbortController();
  const proc2 = createFootprintProcessor({ market: 'crypto', interval: '1m' });
  const bigTicks = makeTicks(5_000);
  setImmediate(() => midController.abort());
  await assert.rejects(
    () => proc2.mergeHistoricalTicksAsync(bigTicks, { chunkSize: 200, signal: midController.signal }),
    { name: 'AbortError' },
  );
  assert.ok(proc2.getFootprints().length === 0, 'aborted merge should not finalize footprints');
});

test('reaggregate upscales from existing footprint cells when tickBuffer is truncated by maxTicks', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 100,
    maxFootprints: 2000,
  });

  // 1800s is aligned to 1m, 5m (300s), 15m (900s), 1h (3600s -> 0 / 3600)
  // Use 1_700_006_400 which is divisible by 86400? Let's compute exact midnight UTC:
  const dayStart = Math.floor(1_700_000_000 / 86400) * 86400; // 1699920000
  // Create 60 bars of 1m (1 hour total), 10 ticks per bar = 600 ticks (> maxTicks=100)
  const ticks = makeTicks(600, {
    startTime: dayStart,
    ticksPerBar: 10,
    barIntervalSec: 60,
  });

  const bars1m = proc.mergeHistoricalTicks(ticks, { partialTimes: new Set([dayStart + 60]) });
  assert.equal(bars1m.length, 60);
  assert.equal(proc.getTicks().length, 100); // only last 10 bars in tickBuffer

  const totalTradeCount = bars1m.reduce((s, b) => s + b.tradeCount, 0);
  const totalDelta = bars1m.reduce((s, b) => s + b.delta, 0);
  assert.equal(totalTradeCount, 600);

  // 1m -> 5m: should retain all 12 bars (not just last 2 from tickBuffer)
  const bars5m = proc.reaggregate('5m');
  assert.equal(bars5m.length, 12);
  assert.equal(bars5m[0].time, dayStart);
  assert.equal(bars5m[0].partial, true); // dayStart + 60 falls inside first 5m bar
  assert.equal(bars5m.reduce((s, b) => s + b.tradeCount, 0), totalTradeCount);
  assert.equal(bars5m.reduce((s, b) => s + b.delta, 0), totalDelta);

  // 5m -> 15m: should retain all 4 bars
  const bars15m = proc.reaggregate('15m');
  assert.equal(bars15m.length, 4);
  assert.equal(bars15m.reduce((s, b) => s + b.tradeCount, 0), totalTradeCount);
  assert.equal(bars15m.reduce((s, b) => s + b.delta, 0), totalDelta);

  // 15m -> 1h: 1 bar
  const bars1h = proc.reaggregate('1h');
  assert.equal(bars1h.length, 1);
  assert.equal(bars1h[0].tradeCount, totalTradeCount);
  assert.equal(bars1h[0].delta, totalDelta);

  // 1h -> D: 1 bar
  const barsD = proc.reaggregate('D');
  assert.equal(barsD.length, 1);
  assert.equal(barsD[0].tradeCount, totalTradeCount);
  assert.equal(barsD[0].delta, totalDelta);

  // Subsequent live trade aggregates into the D bar
  proc.processLiveTrades([
    { time: dayStart + 3600, id: 1001, price: 50005, qty: 7, side: 'ask' },
  ]);
  const afterLive = proc.getFootprints();
  assert.equal(afterLive.length, 1);
  assert.equal(afterLive[0].tradeCount, totalTradeCount + 1);
  assert.equal(afterLive[0].delta, totalDelta + 7);
});

test('50,000-tick incremental backfill completes in O(N) time and caps tickBuffer at 20,000', async () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  const ticks = makeTicks(50_000, {
    startTime: 1_700_000_040,
    ticksPerBar: 50,
    barIntervalSec: 60,
  });

  const t0 = performance.now();
  // Simulate 50 incremental batches of 1,000 ticks using mergeHistoricalTicksAsync
  for (let offset = 0; offset < ticks.length; offset += 1000) {
    await proc.mergeHistoricalTicksAsync(ticks.slice(offset, offset + 1000), { chunkSize: 500 });
  }
  const elapsedMs = performance.now() - t0;

  assert.equal(proc.getTicks().length, 20_000);
  assert.equal(proc.getFootprints().length, 1000);
  assert.ok(elapsedMs < 3000, `50,000-tick incremental backfill took too long: ${elapsedMs.toFixed(1)}ms`);
});
