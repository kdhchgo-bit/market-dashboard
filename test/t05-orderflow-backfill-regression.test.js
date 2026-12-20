import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { publicTrades } from '../feeds/public-trades.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createMarketFeed } from '../src/market-data.js';

function makeTempDir(prefix = 't05-regression-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function measureTimerLag(intervalMs = 10) {
  let maxLagMs = 0;
  let lastExpected = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = Math.max(0, now - lastExpected);
    if (lag > maxLagMs) maxLagMs = lag;
    lastExpected = now + intervalMs;
  }, intervalMs);
  return {
    stop() {
      clearInterval(timer);
      return maxLagMs;
    },
  };
}

test('T05-1: live-merged first bar recomputes open/close/minDelta/maxDelta chronologically and stores real candles', () => {
  const barStart = 1_764_000_000; // divisible by 60
  // Chronological ticks in the same 1m bar:
  // id 1: ask 10 @ 100 (delta +10)
  // id 2: bid 25 @ 99  (delta -15, minDelta -15, maxDelta +10)
  // id 3: ask 20 @ 102 (delta +5)
  // id 4: bid 5  @ 101 (delta 0)
  const chronoTicks = [
    { time: barStart + 5, price: 100, qty: 10, side: 'ask', id: 1 },
    { time: barStart + 15, price: 99, qty: 25, side: 'bid', id: 2 },
    { time: barStart + 35, price: 102, qty: 20, side: 'ask', id: 3 },
    { time: barStart + 45, price: 101, qty: 5, side: 'bid', id: 4 },
  ];

  // Reference chronological replay
  const ref = createFootprintProcessor({ market: 'crypto', interval: '1m' });
  ref.mergeHistoricalTicks(chronoTicks);
  const refBar = ref.getFootprints()[0];

  // Live ticks 3, 4 arrive FIRST, then backfill merges ticks 1, 2
  const live = createFootprintProcessor({ market: 'crypto', interval: '1m' });
  const liveRes = live.processLiveTrades(chronoTicks.slice(2));
  assert.equal(liveRes.updates.length, 2);
  // CandleBuilder return unwrap check: getCandles() must hold real bar objects with finite time
  const liveCandles = live.getCandles();
  assert.equal(liveCandles.length, 1);
  assert.equal(liveCandles[0].time, barStart);

  live.mergeHistoricalTicks(chronoTicks.slice(0, 2));
  const mergedBar = live.getFootprints()[0];

  assert.equal(mergedBar.open, refBar.open, 'open should match earliest backfilled tick');
  assert.equal(mergedBar.close, refBar.close, 'close should match latest live tick');
  assert.equal(mergedBar.high, refBar.high);
  assert.equal(mergedBar.low, refBar.low);
  assert.equal(mergedBar.delta, refBar.delta);
  assert.equal(mergedBar.minDelta, refBar.minDelta, 'minDelta should match chronological order');
  assert.equal(mergedBar.maxDelta, refBar.maxDelta, 'maxDelta should match chronological order');
  assert.equal(mergedBar.tradeCount, refBar.tradeCount);
  assert.deepEqual(mergedBar.cells, refBar.cells);
});

test('T05-2: zero-trade bars via fillEmptyBars skip partial bars and merge cleanly on reaggregate', () => {
  const base = 1_764_000_000; // 5m aligned? ensure 300s aligned
  const t0 = Math.floor(base / 300) * 300;
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1 });
  proc.mergeHistoricalTicks([
    { time: t0 + 10, price: 100, qty: 2, side: 'ask', id: 1 },
    { time: t0 + 190, price: 105, qty: 3, side: 'bid', id: 2 },
  ], { partialTimes: new Set([t0 + 120]) });

  // Fill 5 consecutive 1m candle times: t0 (active), t0+60 (0-trade), t0+120 (partial -> skip), t0+180 (active), t0+240 (0-trade)
  const filled = proc.fillEmptyBars([t0, t0 + 60, t0 + 120, t0 + 180, t0 + 240]);
  assert.deepEqual(filled.map(b => b.time), [t0, t0 + 60, t0 + 180, t0 + 240]);
  assert.equal(filled[1].zeroTrade, true);
  assert.equal(filled[1].tradeCount, 0);
  assert.deepEqual(filled[1].cells, []);

  // Reaggregate 1m -> 5m: should combine active + zero-trade bars cleanly without NaN/Infinity
  const agg5m = proc.reaggregate('5m');
  assert.equal(agg5m.length, 1);
  assert.equal(agg5m[0].open, 100);
  assert.equal(agg5m[0].close, 105);
  assert.equal(agg5m[0].high, 105);
  assert.equal(agg5m[0].low, 100);
  assert.equal(agg5m[0].tradeCount, 2);
});

test('T05-3: aggTrade ID gap with idGapPolicy=markPartial invokes onIdGap and preserves prior bars', () => {
  const t0 = 1_764_000_000;
  const gaps = [];
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    idGapPolicy: 'markPartial',
    onIdGap: info => gaps.push(info),
  });

  proc.processLiveTrades([
    { time: t0 + 5, price: 100, qty: 1, side: 'ask', id: 100 },
    { time: t0 + 65, price: 101, qty: 2, side: 'bid', id: 101 },
    // ID gap: 101 -> 105
    { time: t0 + 70, price: 102, qty: 3, side: 'ask', id: 105 },
  ]);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].prevId, 101);
  assert.equal(gaps[0].nextId, 105);
  const bars = proc.getFootprints();
  assert.equal(bars.length, 2, 'prior completed bar must not be wiped');
  assert.equal(bars[0].partial, undefined);
  assert.equal(bars[1].partial, true, 'affected bar should be marked partial');
});

test('T05-4: today-UTC .jsonl.gz cache records cached range to .ranges.json and !retainTicks deduplicates .gz + .chunks', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dateStr = '2026-11-27';
  const dayStart = Date.parse(`${dateStr}T00:00:00.000Z`);
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  // Pre-seed today's .jsonl.gz covering [10m, 20m] with NO .ranges.json
  const gzTicks = [
    { time: (dayStart + 10 * 60_000) / 1000, price: 95000, qty: 1, side: 'ask', id: 10 },
    { time: (dayStart + 20 * 60_000) / 1000, price: 95010, qty: 2, side: 'bid', id: 20 },
  ];
  fs.writeFileSync(
    path.join(cacheDir, `${dateStr}.jsonl.gz`),
    zlib.gzipSync(Buffer.from(gzTicks.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8'))
  );

  const restRanges = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => dayStart + 35 * 60_000,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      restRanges.push([startTime, endTime]);
      // Return a tick inside the requested range plus an overlapping id=20 to test dedupe
      const rows = [];
      if (startTime <= dayStart + 5 * 60_000 && endTime >= dayStart + 5 * 60_000) {
        rows.push({ a: 5, p: '94990', q: '0.5', T: dayStart + 5 * 60_000, m: false });
      }
      if (startTime <= dayStart + 25 * 60_000 && endTime >= dayStart + 25 * 60_000) {
        rows.push({ a: 25, p: '95020', q: '0.7', T: dayStart + 25 * 60_000, m: true });
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => rows };
    },
  });

  // First backfill: [0m, 30m] -> should fetch [20m+1, 30m] and [0m, 10m-1], and persist [10m, 20m] in .ranges.json
  const r1 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayStart + 30 * 60_000,
    retainTicks: false,
  });
  assert.equal(r1.state, 'completed');
  const firstCallCount = restRanges.length;
  assert.ok(firstCallCount >= 2);

  // Second backfill for the exact same [0m, 30m] must make ZERO REST calls (middle [10m, 20m] was saved!)
  const emitted2 = [];
  const r2 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayStart + 30 * 60_000,
    retainTicks: false,
    onTicks: batch => emitted2.push(...batch),
  });
  assert.equal(restRanges.length, firstCallCount, 'second backfill must not re-fetch cached middle range');
  assert.equal(r2.fetchedTicks, 4);
  assert.equal(emitted2.length, 4);
});

test('T05-5: visibleFrom/visibleTo prioritizes visible window before remaining range', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStart = Date.parse('2026-11-27T00:00:00.000Z');
  const fetchedStarts = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => dayStart + 90 * 60_000,
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async (url) => {
      const u = new URL(url);
      fetchedStarts.push(Number(u.searchParams.get('startTime')));
      return { ok: true, status: 200, headers: new Headers(), json: async () => [] };
    },
  });

  // Total [0m, 60m], visible window is [10m, 20m]
  await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayStart + 60 * 60_000,
    visibleFrom: dayStart + 10 * 60_000,
    visibleTo: dayStart + 20 * 60_000,
    retainTicks: false,
  });

  assert.ok(fetchedStarts.length >= 2);
  assert.ok(
    fetchedStarts[0] >= dayStart + 10 * 60_000 && fetchedStarts[0] <= dayStart + 20 * 60_000,
    `expected first REST fetch inside visible window [10m, 20m], got offset ${(fetchedStarts[0] - dayStart) / 60_000}m`
  );
});

test('T05-6: publicTrades Binance aggTrades continues pagination across aggTrade ID gaps', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  let calls = 0;
  globalThis.fetch = async (url) => {
    calls += 1;
    const u = new URL(url);
    const fromId = u.searchParams.get('fromId');
    if (!fromId) {
      // Latest page: 1000 trades with IDs 2001..3000
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        a: 2001 + i,
        p: '100',
        q: '1',
        T: 1_764_000_000_000 + i * 10,
        m: false,
      }));
      return { ok: true, status: 200, json: async () => rows };
    }
    // Older page has an ID gap at 2000 (last ID is 1998 instead of 2000!)
    const rows = Array.from({ length: 500 }, (_, i) => ({
      a: 1499 + i,
      p: '99',
      q: '1',
      T: 1_763_999_000_000 + i * 10,
      m: true,
    }));
    return { ok: true, status: 200, json: async () => rows };
  };

  const trades = await publicTrades('spot', 'BTCUSDT', undefined, { allowGapBridge: true });
  assert.equal(calls, 2);
  assert.equal(trades.length, 1500, 'older page before aggTrade ID gap must not be discarded');
  assert.equal(trades[0].id, 1499);
  assert.equal(trades.at(-1).id, 3000);
});

test('T05-7: routing reasons for kr/us sampleOnly backfill, upbit 7-day clamp, and market-data.js initial bars delivery', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => Date.parse('2026-11-27T12:00:00.000Z'),
    fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => '[]' }),
  });

  const krRes = await bf.backfill({
    market: 'kr',
    symbol: '005930',
    from: Date.parse('2026-11-27T00:00:00.000Z'),
    to: Date.parse('2026-11-27T06:00:00.000Z'),
  });
  assert.equal(krRes.sampleOnly, true);
  assert.ok(krRes.reason && krRes.reason.includes('표본'));

  const upbitOldRes = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-BTC',
    from: Date.parse('2026-11-01T00:00:00.000Z'),
    to: Date.parse('2026-11-02T00:00:00.000Z'),
  });
  assert.ok(upbitOldRes.reason && upbitOldRes.reason.includes('7일'));

  // market-data.js: requestBackfill delivers returned bars immediately even if subscribeFootprint hasn't emitted yet
  let receivedBars = [];
  let receivedStatuses = [];
  const feed = createMarketFeed({
    useEngineFootprint: true,
    client: {
      backfillFootprint: async () => ({
        state: 'completed',
        progress: 1,
        fetchedTicks: 2,
        bars: [{ time: 1_764_000_000, cells: [{ price: 100, bidVol: 1, askVol: 2 }], delta: 1, tradeCount: 2 }],
      }),
    },
    onFootprints: bars => { receivedBars = bars; },
    onBackfillStatus: st => { receivedStatuses.push(st); },
  });
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(receivedBars.length, 1);
  assert.equal(receivedStatuses.at(-1)?.state, 'completed');
  feed.stop();
});

test('T05-8: footprint.backfill before subscribeFootprint returns non-empty bars and seeds newly subscribed hub', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dateStr = '2026-11-25';
  const dayStart = Date.parse(`${dateStr}T00:00:00.000Z`);
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  const lines = [
    JSON.stringify({ time: dayStart / 1000 + 10, price: 95000, qty: 1, side: 'ask', id: 1 }),
    JSON.stringify({ time: dayStart / 1000 + 70, price: 95100, qty: 2, side: 'bid', id: 2 }),
  ];
  fs.writeFileSync(path.join(cacheDir, `${dateStr}.jsonl.gz`), zlib.gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf8')));

  const engine = createMarketEngine({
    dataDirectory: dir,
    WebSocket: class DummyWS {
      constructor() {
        this.readyState = 1;
        queueMicrotask(() => this._open?.());
      }
      addEventListener(type, fn) { if (type === 'open') this._open = fn; }
      send() {}
      close() {}
    },
  });
  t.after(() => engine.close());

  // Call footprint.backfill BEFORE any subscribe('footprint', ...)
  const bfRes = await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: dayStart,
    to: dayStart + 120_000,
  });
  assert.equal(bfRes.bars.length, 2, 'backfill without active hub must still build and return bars');

  // Now subscribe to footprint hub: it should immediately inherit the cached backfill bars
  const received = [];
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => {
    if (ev.type === 'footprint') received.push(ev.bars);
  });
  await new Promise(r => setTimeout(r, 30));
  sub.close();
  assert.ok(received.some(bars => bars.length === 2), 'new hub must inherit recent backfill bars');
});

test('T05-9: unsorted 25,000-tick compaction keeps event-loop timer lag < 50ms via async merge sort', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dateStr = '2026-11-25';
  const dayStart = Date.parse(`${dateStr}T00:00:00.000Z`);
  const dayEnd = dayStart + 86_400_000 - 1;
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  // Write 25,000 reverse-ordered (worst-case unsorted) ticks in .chunks.jsonl
  const total = 25_000;
  const ws = fs.createWriteStream(path.join(cacheDir, `${dateStr}.chunks.jsonl`), 'utf8');
  for (let i = total - 1; i >= 0; i--) {
    ws.write(`{"time":${(dayStart + i * 1000) / 1000},"price":95000,"qty":0.1,"side":"ask","id":${i + 1}}\n`);
  }
  await new Promise(resolve => ws.end(resolve));
  fs.writeFileSync(path.join(cacheDir, `${dateStr}.ranges.json`), JSON.stringify({
    ranges: [{ from: dayStart, to: dayEnd, source: 'rest' }],
  }));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => Date.parse('2026-11-27T01:00:00.000Z'),
    fetchImpl: async () => { throw new Error('should not fetch'); },
  });

  const monitor = measureTimerLag(10);
  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayEnd,
    retainTicks: false,
  });
  const maxLagMs = monitor.stop();

  assert.equal(res.state, 'completed');
  assert.equal(res.fetchedTicks, total);
  assert.ok(maxLagMs < 50, `expected max timer lag < 50ms on 25k unsorted compaction, got ${maxLagMs.toFixed(2)}ms`);
});
