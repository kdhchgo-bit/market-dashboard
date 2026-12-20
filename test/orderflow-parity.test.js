import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createFootprintProcessor,
  createHeatmapProcessor,
  groupRows,
  priceStep,
  unseenPrints,
} from '../feeds/orderflow.mjs';
import { createMarketFeed } from '../src/market-data.js';
import { bookToColumn } from '../vendor/open-dom-heatmap/book.js';

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function normalizeBar(bar) {
  return {
    time: bar.time,
    cells: bar.cells.map(c => ({
      price: c.price,
      bidVol: c.bidVol,
      askVol: c.askVol,
    })),
    delta: bar.delta,
    minDelta: bar.minDelta,
    maxDelta: bar.maxDelta,
    rowSize: bar.rowSize,
    tradeCount: bar.tradeCount,
  };
}

function assertFootprintParity(actualBars, expectedBars) {
  assert.equal(actualBars.length, expectedBars.length);
  for (let i = 0; i < expectedBars.length; i++) {
    assert.deepEqual(normalizeBar(actualBars[i]), normalizeBar(expectedBars[i]));
  }
}

function createFeedHarness({ access, prints = [], source = 'Binance USDⓈ-M' } = {}) {
  let streamCb;
  let footprints = [];
  let currentPrints = prints;

  const client = {
    async getPrints() {
      return {
        prints: typeof currentPrints === 'function' ? currentPrints() : currentPrints,
        source,
      };
    },
    subscribeTrades(_params, cb) {
      streamCb = {
        open() { cb.onOpen?.(); },
        trades(items, meta) { cb.onTrades?.(items, meta); },
      };
      return { close() {} };
    },
  };

  const feed = createMarketFeed({
    access,
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus() {},
  });

  return {
    feed,
    getFootprints: () => footprints,
    getStream: () => streamCb,
    setPrints(next) {
      currentPrints = next;
    },
  };
}

test('crypto footprint parity: createFootprintProcessor matches createMarketFeed across ticks, rollover, and groupRows', async t => {
  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  const seed = { time: 1680, open: 50000, high: 50010, low: 49990, close: 50005, volume: 12 };
  const batch1 = [
    { time: 1690, id: 1, price: 50012, qty: 3, side: 'ask' },
    { time: 1700, id: 2, price: 50008, qty: 5, side: 'bid' },
    { time: 1715, id: 3, price: 50015, qty: 2 },
    { time: 1720, id: 4, price: 50015, qty: 4 },
  ];
  const batch2 = [
    { time: 1740, id: 5, price: 50020, qty: 6, side: 'bid' },
    { time: 1755, id: 6, price: 50018, qty: 1.5 },
  ];

  const harness = createFeedHarness();
  const release = harness.feed.subscribeBars(req, () => {}, { seedFrom: seed });
  t.after(release);

  harness.getStream().open();
  await flushMicrotasks();

  const processor = createFootprintProcessor({
    market: req.exchange,
    interval: req.interval,
    seedFrom: seed,
  });

  harness.getStream().trades(batch1);
  processor.processLiveTrades(batch1);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());

  // groupRows parity
  const groupedProc = groupRows(processor.getFootprints()[0], 5);
  const groupedFeed = groupRows(harness.getFootprints()[0], 5);
  assert.deepEqual(normalizeBar(groupedProc), normalizeBar(groupedFeed));

  // Candle rollover + quote classification parity
  harness.getStream().trades(batch2);
  processor.processLiveTrades(batch2);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());

  // Stale tick rejection parity (time < lastLiveTime or id <= lastLiveId)
  const staleBatch = [
    { time: 1750, id: 7, price: 49900, qty: 99, side: 'bid' },
    { time: 1760, id: 6, price: 49900, qty: 99, side: 'bid' },
  ];
  harness.getStream().trades(staleBatch);
  processor.processLiveTrades(staleBatch);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());
});

test('upbit footprint parity and sequential_id > Number.MAX_SAFE_INTEGER precision', async t => {
  const req = { exchange: 'upbit', symbol: 'KRW-BTC', interval: '1m' };
  const trades = [
    { time: 1700, id: '17955676997990001', price: 100000000, qty: 1, side: 'ask' },
    { time: 1705, id: '17955676997990050', price: 100001000, qty: 2, side: 'bid' },
    { time: 1760, id: '17955676997990099', price: 100002000, qty: 3, side: 'ask' },
  ];

  const harness = createFeedHarness({ source: '업비트' });
  const release = harness.feed.subscribeBars(req, () => {});
  t.after(release);
  harness.getStream().open();
  await flushMicrotasks();

  const processor = createFootprintProcessor({ market: req.exchange, interval: req.interval });

  harness.getStream().trades(trades);
  processor.processLiveTrades(trades);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());

  // Precision test beyond Number.MAX_SAFE_INTEGER (9007199254740991)
  // In JS Number, 9007199254740992 === 9007199254740993, so BigInt comparison is required.
  const bigIdProc = createFootprintProcessor({ market: 'upbit', interval: '1m' });
  bigIdProc.processLiveTrades([
    { time: 1800, id: '9007199254740992', price: 100000000, qty: 1, side: 'ask' },
    { time: 1801, id: '9007199254740993', price: 100000000, qty: 2, side: 'bid' }, // must NOT be treated as <= 9007199254740992
    { time: 1802, id: '9007199254740993', price: 100000000, qty: 9, side: 'bid' }, // exact duplicate -> skipped
    { time: 1803, id: '9007199254740994', price: 100005000, qty: 4, side: 'ask' },
  ]);

  const bars = bigIdProc.getFootprints();
  assert.equal(bars.length, 1);
  assert.equal(bars[0].tradeCount, 3);
  assert.equal(bars[0].delta, 3); // +1 - 2 + 4
  assert.equal(bigIdProc.getLastPrintId(), '9007199254740994');
});

test('kr public prints parity, volume gap reset, and date boundary handling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const req = { exchange: 'kr', symbol: '069500', interval: '1m' };
  const poll1 = [
    { time: 1700, price: 100, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000001' },
    { time: 1700, price: 100, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000002' },
    { time: 1700, price: 105, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000003' }, // uptick -> ask
    { time: 1700, price: 105, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000004' }, // same -> ask
    { time: 1700, price: 100, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000005' }, // downtick -> bid
    { time: 1700, price: 95, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000009' },  // volume gap (9 - 5 != 1) -> reset side
    { time: 1700, price: 95, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000010' },  // still unclassified
    { time: 1700, price: 100, qty: 1, tickSize: 5, id: '2026-11-25-0000000000000011' }, // uptick -> ask
  ];
  const poll2 = [
    ...poll1,
    { time: 1705, price: 95, qty: 2, tickSize: 5, id: '2026-11-26-0000000000000002' },  // date boundary -> reset side
    { time: 1706, price: 90, qty: 3, tickSize: 5, id: '2026-11-26-0000000000000005' },  // downtick -> bid (qty 3)
  ];

  const harness = createFeedHarness({ access: { kr: false }, prints: poll1, source: '매경 공개 체결' });
  const release = harness.feed.subscribeBars(req, () => {});
  t.after(release);
  await flushMicrotasks();

  const processor = createFootprintProcessor({ market: 'kr', interval: '1m' });
  processor.processPublicPrints(poll1);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());
  assert.equal(processor.getFootprints()[0].tradeCount, 4);

  // Advance timer for second poll (date boundary + volume gap)
  harness.setPrints(poll2);
  t.mock.timers.tick(30000);
  await flushMicrotasks();

  processor.processPublicPrints(poll2);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());
  assert.equal(processor.getFootprints()[0].tradeCount, 5);
  assert.equal(processor.getFootprints()[0].delta, -1); // ask 3 - bid 4
});

test('us public prints parity: unseenPrints multiplicity and window eviction reset', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const req = { exchange: 'us', symbol: 'AAPL', interval: '1m' };
  const f1 = { time: 7200, price: 200, qty: 5, tickSize: 0.01 };
  const f2 = { time: 7201, price: 200.1, qty: 4, tickSize: 0.01 };
  const f3 = { time: 7202, price: 200.05, qty: 3, tickSize: 0.01 };
  const snapshots = [
    [f1, f1, f2],
    [f1, f1, f2],
    [f3],
    [f3, { time: 7203, price: 200.0, qty: 2, tickSize: 0.01 }],
  ];

  let idx = 0;
  const harness = createFeedHarness({
    access: { us: false },
    prints: () => snapshots[idx++],
    source: 'Nasdaq 최근 체결 표본',
  });
  const release = harness.feed.subscribeBars(req, () => {});
  t.after(release);
  await flushMicrotasks();

  const processor = createFootprintProcessor({ market: 'us', interval: '1m' });
  processor.processPublicPrints(snapshots[0]);
  assertFootprintParity(processor.getFootprints(), harness.getFootprints());

  for (let i = 1; i < snapshots.length; i++) {
    t.mock.timers.tick(30000);
    await flushMicrotasks();
    processor.processPublicPrints(snapshots[i]);
    assertFootprintParity(processor.getFootprints(), harness.getFootprints());
  }

  // Verify unseenPrints export from orderflow.mjs
  const cursor = { time: -Infinity, counts: new Map() };
  assert.equal(unseenPrints([f1, f1], cursor).length, 2);
  assert.equal(unseenPrints([f1, f1], cursor).length, 0);
});

test('heatmap parity: createHeatmapProcessor matches bookToColumn screen calculation including gap columns', () => {
  const period = 1500;
  const market = 'crypto';
  const processor = createHeatmapProcessor({ market, period });

  // Screen calculation state (mirrors src/depth.js)
  let screenBucket;
  let screenSeq = 0;
  let screenLastSample;
  const screenCols = [];

  function pushScreen(book, time) {
    const bid = Number(book.bids[0]?.[0]);
    const ask = Number(book.asks[0]?.[0]);
    if (!(bid > 0 && ask > 0)) return;
    if (!screenBucket) {
      const steps = [book.bids, book.asks]
        .flatMap(side => side.slice(1, 10).map(([p], i) => Math.abs(p - side[i][0])))
        .filter(p => p > 0);
      screenBucket = steps.length ? Number(Math.min(...steps).toPrecision(8)) : priceStep(market, (bid + ask) / 2);
    }
    const column = bookToColumn(book.bids, book.asks, { bucket: screenBucket, rows: 140 });
    const gaps = screenLastSample ? Math.min(1600, Math.round((time - screenLastSample) / period) - 1) : 0;
    for (let i = 0; i < gaps; i++) screenCols.push({ seq: screenSeq++, v: null });
    screenCols.push({ ...column, seq: screenSeq++, observed: time });
    screenLastSample = time;
  }

  const book1 = {
    bids: [[50000, 1.5], [49995, 2.0], [49990, 3.2]],
    asks: [[50005, 1.1], [50010, 4.0], [50015, 2.5]],
  };
  const book2 = {
    bids: [[50005, 2.2], [50000, 1.8], [49995, 0.9]],
    asks: [[50010, 3.3], [50015, 5.1], [50025, 1.4]],
  };
  const invalidBook = { bids: [], asks: [[50010, 1]] };

  const t0 = 10000;
  const t1 = t0 + period;
  const t2 = t1 + period * 4; // 3 gap columns expected

  assert.deepEqual(processor.push(invalidBook, t0), []);
  pushScreen(invalidBook, t0);

  processor.push(book1, t0);
  pushScreen(book1, t0);

  processor.push(book2, t1);
  pushScreen(book2, t1);

  processor.push(book1, t2);
  pushScreen(book1, t2);

  assert.equal(processor.getBucket(), screenBucket);

  const procCols = processor.getColumns();
  assert.equal(procCols.length, screenCols.length);
  assert.equal(procCols.length, 6); // 3 data + 3 gap columns

  for (let i = 0; i < screenCols.length; i++) {
    assert.equal(procCols[i].seq, screenCols[i].seq);
    if (screenCols[i].v === null) {
      assert.deepEqual(procCols[i], { seq: screenCols[i].seq, v: null });
    } else {
      assert.equal(procCols[i].mid, screenCols[i].mid);
      assert.equal(procCols[i].kb, screenCols[i].kb);
      assert.equal(procCols[i].observed, screenCols[i].observed);
      assert.deepEqual(Array.from(procCols[i].v), Array.from(screenCols[i].v));
    }
  }
});

test('heatmap parity: single-level book falls back to priceStep for bucket size', () => {
  const processor = createHeatmapProcessor({ market: 'kr', period: 5000 });
  const book = {
    bids: [[70000, 120]],
    asks: [[70100, 80]],
  };
  const expectedBucket = priceStep('kr', 70050);
  const expectedCol = bookToColumn(book.bids, book.asks, { bucket: expectedBucket, rows: 140 });

  const added = processor.push(book, 20000);
  assert.equal(added.length, 1);
  assert.equal(processor.getBucket(), expectedBucket);
  assert.equal(added[0].mid, expectedCol.mid);
  assert.equal(added[0].kb, expectedCol.kb);
  assert.deepEqual(Array.from(added[0].v), Array.from(expectedCol.v));
});

test('crypto/spot sequence gap (> lastPrintId + 1) triggers restartFootprint in processLiveTrades', () => {
  for (const market of ['crypto', 'spot']) {
    const processor = createFootprintProcessor({ market, interval: '1m', detectIdGap: true });

    processor.processLiveTrades([
      { time: 1690, id: 1, price: 50000, qty: 3, side: 'ask' },
      { time: 1695, id: 2, price: 50005, qty: 2, side: 'bid' },
    ]);
    assert.equal(processor.getFootprints().length, 1);
    assert.equal(processor.getFootprints()[0].tradeCount, 2);
    assert.equal(processor.getLastPrintId(), 2);

    // Sequence gap: id 5 > 2 + 1 -> restartFootprint() clears prior bar and starts fresh
    processor.processLiveTrades([
      { time: 1700, id: 5, price: 50010, qty: 4, side: 'ask' },
    ]);
    const afterGap = processor.getFootprints();
    assert.equal(afterGap.length, 1);
    assert.equal(afterGap[0].tradeCount, 1);
    assert.equal(afterGap[0].delta, 4);
    assert.equal(processor.getLastPrintId(), 5);

    // Contiguous id: 6 === 5 + 1 -> accumulates without restarting
    processor.processLiveTrades([
      { time: 1705, id: 6, price: 50010, qty: 1, side: 'bid' },
    ]);
    const afterContiguous = processor.getFootprints();
    assert.equal(afterContiguous.length, 1);
    assert.equal(afterContiguous[0].tradeCount, 2);
    assert.equal(afterContiguous[0].delta, 3);
    assert.equal(processor.getLastPrintId(), 6);
  }
});
