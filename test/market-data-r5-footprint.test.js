import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketFeed } from '../src/market-data.js';

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function assertStrictly260ContiguousBars(bars, startTime, intervalSec) {
  assert.equal(bars.length, 260, `expected 260 bars, got ${bars.length}`);
  const seen = new Set();
  for (let i = 0; i < 260; i++) {
    const bar = bars[i];
    const expectedTime = startTime + i * intervalSec;
    assert.equal(bar.time, expectedTime, `bar[${i}].time=${bar.time} !== expected ${expectedTime}`);
    assert.equal(seen.has(bar.time), false, `duplicate bar time at ${bar.time}`);
    seen.add(bar.time);
    if (i > 0) {
      assert.ok(bars[i].time > bars[i - 1].time, `bars not strictly sorted at index ${i}`);
    }
  }
  assert.equal(seen.size, 260);
}

test('requestBackfill computes 260-bar (~21.7h) 5m window, priorityFrom, and forwards barsWithData/expectedBars', async () => {
  const backfillCalls = [];
  const backfillStatuses = [];

  const client = {
    async backfillFootprint(params, opts) {
      backfillCalls.push({ params, signal: opts?.signal });
      return {
        state: 'running',
        progress: 0.5,
        fetchedTicks: 1200,
        barsWithData: 130,
        expectedBars: 260,
        coveredFrom: params.priorityFrom ?? params.from,
        coveredTo: params.to,
      };
    },
    cancelBackfill() {},
  };

  const feed = createMarketFeed({
    client,
    useEngineFootprint: true,
    onFootprints() {},
    onStatus() {},
    onBackfillStatus(status) {
      backfillStatuses.push(status);
    },
  });

  // 1. select() triggers initial 260-bar backfill automatically when useEngineFootprint=true
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' });
  await flushMicrotasks();

  assert.equal(backfillCalls.length, 1);
  const initial = backfillCalls[0].params;
  assert.equal(initial.market, 'crypto');
  assert.equal(initial.symbol, 'BTCUSDT');
  assert.equal(initial.interval, '5m');
  assert.equal(initial.to - initial.from, 260 * 300); // 78000s ≈ 21.67h
  assert.equal(initial.to - initial.priorityFrom, 30 * 300); // defaultPriorityBars = 30
  assert.equal(backfillStatuses.length, 1);
  assert.equal(backfillStatuses[0].barsWithData, 130);
  assert.equal(backfillStatuses[0].expectedBars, 260);

  // 2. Explicit requestBackfill clamps priorityFrom within [from, to]
  const fixedTo = 1_700_078_000;
  const fixedFrom = fixedTo - 260 * 300;
  await feed.requestBackfill({
    from: fixedFrom,
    to: fixedTo,
    priorityFrom: fixedFrom - 600, // below `from` -> clamped to `from`
  });
  assert.equal(backfillCalls.length, 2);
  assert.equal(backfillCalls[1].params.from, fixedFrom);
  assert.equal(backfillCalls[1].params.to, fixedTo);
  assert.equal(backfillCalls[1].params.priorityFrom, fixedFrom);

  // 3. When visibleFrom/visibleTo are passed without priorityFrom, priorityFrom is omitted
  await feed.requestBackfill({
    from: fixedFrom,
    to: fixedTo,
    visibleFrom: fixedTo - 3000,
    visibleTo: fixedTo,
  });
  assert.equal(backfillCalls.length, 3);
  assert.equal('priorityFrom' in backfillCalls[2].params, false);
  assert.equal(backfillCalls[2].params.visibleFrom, fixedTo - 3000);
  assert.equal(backfillCalls[2].params.visibleTo, fixedTo);

  feed.stop();
});

test('engine footprint subscribeFootprint delivers full 260-bar (~21.7h) backfill without gaps, duplicates, or misordering', async t => {
  const intervalSec = 300; // 5m
  const startTime = 1_700_000_100; // multiple of 300
  const fullBars = Array.from({ length: 260 }, (_, i) => ({
    time: startTime + i * intervalSec,
    open: 60000 + i,
    high: 60010 + i,
    low: 59990 + i,
    close: 60005 + i,
    volume: 10 + (i % 5),
    delta: (i % 2 === 0 ? 1 : -1) * 2,
    rowSize: 1,
    cells: [{ price: 60000 + i, bidVol: 4, askVol: 6 }],
  }));

  let footprintCb;
  const client = {
    async backfillFootprint() {
      return { state: 'running', progress: 0.1, barsWithData: 30, expectedBars: 260 };
    },
    cancelBackfill() {},
    subscribeFootprint(_params, callbacks) {
      footprintCb = callbacks;
      return { close() {} };
    },
  };

  let latestFootprints = [];
  const statuses = [];
  const feed = createMarketFeed({
    client,
    useEngineFootprint: true,
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus() {},
    onBackfillStatus(status) {
      statuses.push(status);
    },
  });

  const release = feed.subscribeBars(
    { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
    () => {},
  );
  t.after(() => {
    release();
    feed.stop();
  });

  footprintCb.onOpen?.();
  footprintCb.onFootprint?.({
    type: 'backfill',
    state: 'ready',
    progress: 1,
    fetchedTicks: 5200,
    barsWithData: 260,
    expectedBars: 260,
    coveredFrom: startTime,
    coveredTo: startTime + 259 * intervalSec,
    bars: fullBars,
  });

  assertStrictly260ContiguousBars(latestFootprints, startTime, intervalSec);
  const lastStatus = statuses.at(-1);
  assert.equal(lastStatus.state, 'ready');
  assert.equal(lastStatus.progress, 1);
  assert.equal(lastStatus.barsWithData, 260);
  assert.equal(lastStatus.expectedBars, 260);
});

test('client-side footprint aggregation fills exactly 260 5m bars (~21.7h) via backfill + live trades without missing, duplicate, or out-of-order bars', async t => {
  const intervalSec = 300; // 5m * 260 = 78,000s (~21.7h)
  const startTime = 1_700_000_100; // aligned to 300s boundary

  // Build 2 trades per bar for the first 250 bars (recovered via getPrints)
  const backfillPrints = [];
  let tradeId = 1;
  for (let i = 0; i < 250; i++) {
    const barTime = startTime + i * intervalSec;
    backfillPrints.push(
      { time: barTime + 10, id: tradeId++, price: 50000 + i * 0.5, qty: 2, side: 'ask', tickSize: 0.5 },
      { time: barTime + 120, id: tradeId++, price: 50000 + i * 0.5, qty: 1, side: 'bid', tickSize: 0.5 },
    );
  }

  // Remaining 10 bars arrive as live WebSocket trades (plus a duplicate/stale tick that must be ignored)
  const liveTrades = [];
  for (let i = 250; i < 260; i++) {
    const barTime = startTime + i * intervalSec;
    liveTrades.push(
      { time: barTime + 5, id: tradeId++, price: 50000 + i * 0.5, qty: 3, side: 'ask', tickSize: 0.5 },
      { time: barTime + 200, id: tradeId++, price: 50000 + i * 0.5, qty: 1, side: 'bid', tickSize: 0.5 },
    );
  }

  let streamCallbacks;
  const client = {
    async getPrints() {
      return { prints: backfillPrints, source: 'Binance USDⓈ-M' };
    },
    subscribeTrades(_params, callbacks) {
      streamCallbacks = callbacks;
      return { close() {} };
    },
  };

  let latestFootprints = [];
  const publishedBars = [];
  const feed = createMarketFeed({
    client,
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus() {},
  });

  const release = feed.subscribeBars(
    { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
    bar => publishedBars.push(bar),
  );
  t.after(() => {
    release();
    feed.stop();
  });

  streamCallbacks.onOpen?.();
  await flushMicrotasks();

  // Backfill recovery alone should have filled the first 250 bars
  assert.equal(latestFootprints.length, 250);

  // Send remaining 10 bars via live trades, including a duplicate id and an out-of-order stale timestamp
  streamCallbacks.onTrades?.(liveTrades);
  const lastLive = liveTrades.at(-1);
  streamCallbacks.onTrades?.([
    { ...lastLive }, // duplicate id -> ignored
    { time: startTime + 100, id: tradeId++, price: 50000, qty: 99, side: 'ask', tickSize: 0.5 }, // stale time -> ignored
  ]);

  assertStrictly260ContiguousBars(latestFootprints, startTime, intervalSec);

  // Verify aggregated delta & cell volumes for both backfilled and live bars
  assert.equal(latestFootprints[0].delta, 1); // 2 ask - 1 bid
  assert.equal(latestFootprints[249].delta, 1);
  assert.equal(latestFootprints[250].delta, 2); // 3 ask - 1 bid
  assert.equal(latestFootprints[259].delta, 2);
  assert.equal(publishedBars.length > 0, true);
});
