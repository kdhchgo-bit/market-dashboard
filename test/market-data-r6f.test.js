import assert from 'node:assert/strict';
import test from 'node:test';
import { compareIds, createMarketFeed } from '../src/market-data.js';

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

test('compareIds handles BigInt, numeric strings, mixed numeric types, and KR date-seq suffixes', () => {
  // BigInt above Number.MAX_SAFE_INTEGER
  assert.equal(compareIds(9007199254740993n, 9007199254740994n), -1);
  assert.equal(compareIds(9007199254740994n, 9007199254740993n), 1);
  assert.equal(compareIds(9007199254740993n, 9007199254740993n), 0);

  // Numeric strings ('9' < '10', not lexicographical)
  assert.equal(compareIds('9', '10'), -1);
  assert.equal(compareIds('10', '9'), 1);
  assert.equal(compareIds('9007199254740993', '9007199254740994'), -1);

  // Mixed BigInt / number / numeric string
  assert.equal(compareIds(9007199254740993n, '9007199254740994'), -1);
  assert.equal(compareIds(10, '9'), 1);
  assert.equal(compareIds(10n, 10), 0);

  // KR date-sequence suffixes ('...-9' < '...-10')
  assert.equal(compareIds('2026-11-28-9', '2026-11-28-10'), -1);
  assert.equal(compareIds('2026-11-28-10', '2026-11-28-9'), 1);
  assert.equal(compareIds('2026-11-28-10', '2026-11-28-10'), 0);
  assert.equal(compareIds('2026-11-27-100', '2026-11-28-1'), -1);
});

test('kr polling fallback accepts ...-10 after ...-9 without dropping fresh ticks', async () => {
  let latestFootprints = [];
  const prints = [
    { time: 1_700_000_000, price: 70000, qty: 2, id: '2026-11-28-7' },
    { time: 1_700_000_001, price: 70100, qty: 2, id: '2026-11-28-9' },
    { time: 1_700_000_002, price: 70200, qty: 1, id: '2026-11-28-10' },
  ];

  const feed = createMarketFeed({
    client: {
      async getPrints() {
        return { prints, source: 'KRX 지연 체결' };
      },
    },
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus() {},
  });

  const release = feed.subscribeBars({ exchange: 'kr', symbol: '005930', interval: '1m' }, () => {});
  await flushMicrotasks();

  assert.equal(latestFootprints.length, 1);
  const bar = latestFootprints[0];
  // Tick ...-9 (qty 2, ask) and tick ...-10 (qty 1, ask) should both be aggregated (total askVol = 3)
  const totalAsk = bar.cells.reduce((sum, c) => sum + c.askVol, 0);
  assert.equal(totalAsk, 3);
  assert.equal(bar.close, 70200);

  release();
  feed.stop();
});

test('crypto subscribeTrades handles numeric string IDs ("9" -> "10") and BigInt IDs above MAX_SAFE_INTEGER', async () => {
  let latestFootprints = [];
  let streamCb;
  const getPrintsCalls = [];

  const feed = createMarketFeed({
    client: {
      async getPrints(params) {
        getPrintsCalls.push(params);
        return { prints: [] };
      },
      subscribeTrades(_params, callbacks) {
        streamCb = callbacks;
        return { close() {} };
      },
    },
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus() {},
  });

  const release = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  // Numeric string IDs: "9" -> "10" must not treat "10" <= "9" as stale
  streamCb.onTrades([
    { time: 1_700_000_000, price: 60000, qty: 1, side: 'ask', id: '9' },
    { time: 1_700_000_001, price: 60001, qty: 2, side: 'ask', id: '10' },
  ]);
  assert.equal(latestFootprints.length, 1);
  assert.equal(latestFootprints[0].tradeCount, 2);
  assert.equal(getPrintsCalls.length, 1); // only initial open recovery

  // BigInt IDs above MAX_SAFE_INTEGER: switch symbol, then contiguous BigInt must not throw or trigger gap recovery
  release();
  const release2 = feed.subscribeBars({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  streamCb.onTrades([
    { time: 1_700_000_002, price: 3000, qty: 1, side: 'bid', id: 9007199254740993n },
    { time: 1_700_000_003, price: 3001, qty: 1, side: 'ask', id: 9007199254740994n },
  ]);
  assert.equal(latestFootprints.length, 1);
  assert.equal(latestFootprints[0].tradeCount, 2);
  assert.equal(getPrintsCalls.length, 2); // only the two initial onOpen recoveries, no gap recovery

  release2();
  feed.stop();
});

test('getRawTicks retains ticks, returns shallow copy, preserves across interval change, and clears on symbol/exchange change', async () => {
  let streamCb;
  const feed = createMarketFeed({
    client: {
      async getPrints() { return { prints: [] }; },
      subscribeTrades(_params, callbacks) {
        streamCb = callbacks;
        return { close() {} };
      },
    },
    onFootprints() {},
    onStatus() {},
  });

  assert.deepEqual(feed.getRawTicks(), []);

  const release1 = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  streamCb.onTrades([
    { time: 1_700_000_001, price: 60000, qty: 1.5, side: 'ask', id: '1' },
    { time: 1_700_000_002, price: 59990, qty: 2.0, side: 'bid', id: '2' },
    // Duplicate/stale tick must not be retained
    { time: 1_700_000_001, price: 60000, qty: 9.9, side: 'ask', id: '1' },
  ]);

  const snapshot = feed.getRawTicks();
  assert.equal(snapshot.length, 2);
  assert.equal(snapshot[0].time, 1_700_000_001);
  assert.equal(snapshot[1].id, '2');

  // Shallow copy: mutating returned array does not affect internal buffer
  snapshot.pop();
  assert.equal(feed.getRawTicks().length, 2);

  // Interval change on same exchange + symbol preserves rawTicks
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' });
  assert.equal(feed.getRawTicks().length, 2);

  // Symbol change clears rawTicks
  feed.select({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' });
  assert.equal(feed.getRawTicks().length, 0);

  // Add a tick on ETHUSDT, then exchange change clears rawTicks
  const release2 = feed.subscribeBars({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();
  streamCb.onTrades([{ time: 1_700_000_010, price: 3000, qty: 1, side: 'ask', id: '10' }]);
  assert.equal(feed.getRawTicks().length, 1);

  feed.select({ exchange: 'upbit', symbol: 'KRW-BTC', interval: '5m' });
  assert.equal(feed.getRawTicks().length, 0);

  release1();
  release2();
  feed.stop();
});

test('getRawTicks bounds buffer to 50_000 newest ticks and clears on resyncRequired', async () => {
  let streamCb;
  const feed = createMarketFeed({
    client: {
      async getPrints() { return { prints: [] }; },
      subscribeTrades(_params, callbacks) {
        streamCb = callbacks;
        return { close() {} };
      },
    },
    onFootprints() {},
    onStatus() {},
  });

  const release = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  const total = 51_500;
  const batch = new Array(total);
  for (let i = 0; i < total; i++) {
    batch[i] = {
      time: 1_700_000_000 + i,
      price: 60000 + (i % 10),
      qty: 1,
      side: i % 2 === 0 ? 'ask' : 'bid',
      id: String(i + 1),
    };
  }
  streamCb.onTrades(batch);

  const retained = feed.getRawTicks();
  assert.equal(retained.length, 50_000);
  assert.equal(retained[0].id, String(total - 50_000 + 1));
  assert.equal(retained.at(-1).id, String(total));

  // resyncRequired clears rawTicks along with footprints
  streamCb.onTrades([], { resyncRequired: true });
  assert.equal(feed.getRawTicks().length, 0);

  release();
  feed.stop();
});

test('requestBackfill rounds default to timestamp up with Math.ceil to avoid sub-second gap before live WS', async t => {
  const origDateNow = Date.now;
  t.after(() => { Date.now = origDateNow; });

  const backfillCalls = [];
  const feed = createMarketFeed({
    client: {
      async backfillFootprint(params) {
        backfillCalls.push(params);
        return { state: 'ready', progress: 1 };
      },
      cancelBackfill() {},
    },
    useEngineFootprint: true,
    onFootprints() {},
    onStatus() {},
  });

  // Sub-second timestamp (750ms past the second) must ceil to next second so to*1000 >= Date.now()
  Date.now = () => 1_700_000_000_750;
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' });
  await flushMicrotasks();

  assert.equal(backfillCalls.length, 1);
  assert.equal(backfillCalls[0].to, 1_700_000_001);
  assert.ok(backfillCalls[0].to * 1000 >= 1_700_000_000_750);
  assert.equal(backfillCalls[0].to - backfillCalls[0].from, 260 * 300);

  // Exact second boundary stays on that second
  Date.now = () => 1_700_000_000_000;
  await feed.requestBackfill();
  assert.equal(backfillCalls.length, 2);
  assert.equal(backfillCalls[1].to, 1_700_000_000);

  feed.stop();
});
