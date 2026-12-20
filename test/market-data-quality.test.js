import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketFeed } from '../src/market-data.js';

function sideVolumes(bar) {
  return bar.cells.reduce(([bid, ask], cell) => [bid + cell.bidVol, ask + cell.askVol], [0, 0]);
}

test('getBars passes source, last bar, tick, and exact DataQuality to onHistory and onQuality', async () => {
  const quality = { mode: 'realtime', stale: false };
  const bars = [
    { time: 1700, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { time: 1760, open: 101, high: 105, low: 100, close: 104, volume: 25 },
  ];
  const calls = [];
  const historyEvents = [];
  const qualityEvents = [];

  const client = {
    async getBars(params) {
      calls.push(params);
      return {
        bars,
        source: 'Binance USDⓈ-M',
        tick: 0.1,
        quality,
      };
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints() {},
    onStatus() {},
    onHistory(source, bar, tick, receivedQuality) {
      historyEvents.push({ source, bar, tick, quality: receivedQuality });
    },
    onQuality(receivedQuality) {
      qualityEvents.push(receivedQuality);
    },
  });

  const result = await feed.getBars({
    exchange: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: 1700,
    to: 1820,
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: 1700,
    to: 1820,
  });
  assert.deepEqual(result, bars);
  assert.equal(historyEvents.length, 1);
  assert.equal(historyEvents[0].source, 'Binance USDⓈ-M');
  assert.deepEqual(historyEvents[0].bar, bars[1]);
  assert.equal(historyEvents[0].tick, 0.1);
  assert.deepEqual(historyEvents[0].quality, quality);
  assert.equal(historyEvents[0].quality, quality);

  assert.equal(qualityEvents.length, 1);
  assert.deepEqual(qualityEvents[0], quality);
  assert.equal(qualityEvents[0], quality);
});

test('getBars forwards delayed/inferred DataQuality and ignores stale responses after symbol switch', async () => {
  const delayedQuality = {
    mode: 'delayed',
    stale: true,
    sideInferred: true,
    note: '최근 체결 없음',
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const krBars = [
    { time: nowSec - 120, open: 70000, high: 70500, low: 69800, close: 70200, volume: 120 },
    { time: nowSec - 60, open: 70200, high: 70600, low: 70100, close: 70400, volume: 80 },
  ];

  let resolveStale;
  const historyEvents = [];
  const qualityEvents = [];

  const client = {
    getBars(params) {
      if (params.symbol === '005930') {
        return Promise.resolve({
          bars: krBars,
          source: '한국거래소 지연 시세',
          tick: 100,
          quality: delayedQuality,
        });
      }
      return new Promise(resolve => {
        resolveStale = resolve;
      });
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints() {},
    onStatus() {},
    onHistory(source, bar, tick, quality) {
      historyEvents.push({ source, bar, tick, quality });
    },
    onQuality(quality) {
      qualityEvents.push(quality);
    },
  });

  const returned = await feed.getBars({
    exchange: 'kr',
    symbol: '005930',
    interval: '1m',
    from: nowSec - 180,
    to: nowSec,
  });

  assert.deepEqual(returned, krBars);
  assert.equal(historyEvents.length, 1);
  assert.deepEqual(historyEvents[0], {
    source: '한국거래소 지연 시세',
    bar: krBars[1],
    tick: 100,
    quality: delayedQuality,
  });
  assert.deepEqual(qualityEvents, [delayedQuality]);

  // Trigger an in-flight getBars for 000660, then switch symbol before it resolves.
  const stalePromise = feed.getBars({
    exchange: 'kr',
    symbol: '000660',
    interval: '1m',
    from: nowSec - 180,
    to: nowSec,
  });
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  resolveStale({
    bars: [{ time: nowSec - 60, open: 100, high: 100, low: 100, close: 100, volume: 1 }],
    source: 'stale',
    tick: 100,
    quality: { mode: 'unavailable' },
  });
  await stalePromise;

  assert.equal(historyEvents.length, 1);
  assert.equal(qualityEvents.length, 1);
});

test('subscribeBars public polling forwards getPrints DataQuality to onQuality', async t => {
  const sampleQuality = {
    mode: 'sample',
    stale: false,
    sideInferred: true,
    note: '공개 최근 체결 표본',
  };
  const qualityEvents = [];
  const statuses = [];

  const client = {
    async getPrints() {
      return {
        prints: [{ time: 1700, price: 200.5, qty: 10, tickSize: 0.01 }],
        source: 'Nasdaq 최근 체결 표본',
        quality: sampleQuality,
      };
    },
  };

  const feed = createMarketFeed({
    access: { us: false },
    client,
    onFootprints() {},
    onStatus: msg => statuses.push(msg),
    onQuality: q => qualityEvents.push(q),
  });

  const req = { exchange: 'us', symbol: 'AAPL', interval: '1m' };
  const release = feed.subscribeBars(req, () => {});
  t.after(release);

  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(qualityEvents, [sampleQuality]);
  assert.equal(statuses.length, 1);
  assert.match(statuses[0], /Nasdaq 최근 체결 표본/);
});

test('subscribeTrades with resyncRequired: true restarts footprint aggregation and emits resync status', async t => {
  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  let callbacks;
  let getPrintsCalls = 0;
  let footprints = [];
  const statuses = [];
  const publishedBars = [];

  const client = {
    async getPrints() {
      getPrintsCalls += 1;
      return { prints: [], source: 'Binance USDⓈ-M' };
    },
    subscribeTrades(_params, cb) {
      callbacks = cb;
      return { close() {} };
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
    onBarChanged() {},
  });

  feed.select(req);
  const release = feed.subscribeBars(req, bar => publishedBars.push(bar));
  t.after(release);

  callbacks.onOpen();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(getPrintsCalls, 1);

  // Pre-gap trades in the same 1m bucket (1680..1739)
  callbacks.onTrades([
    { time: 1700, id: 1, price: 100, qty: 5, side: 'ask' },
    { time: 1701, id: 2, price: 100, qty: 2, side: 'bid' },
  ]);

  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [2, 5]);
  assert.equal(footprints[0].tradeCount, 2);
  assert.equal(footprints[0].delta, 3);

  // Gap signaled via meta.resyncRequired: true with jumped trade IDs
  callbacks.onTrades(
    [
      { time: 1710, id: 10, price: 101, qty: 4, side: 'bid' },
      { time: 1711, id: 11, price: 101, qty: 1, side: 'ask' },
    ],
    { dropped: 7, resyncRequired: true },
  );

  // Should NOT call getPrints again when meta.resyncRequired is already true
  assert.equal(getPrintsCalls, 1);

  // Status should report footprint re-aggregation notice
  assert.equal(statuses.at(-1), 'Binance USDⓈ-M · 체결 공백 이후 재집계');

  // Footprint should be cleanly re-aggregated from post-gap trades only
  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [4, 1]);
  assert.equal(footprints[0].tradeCount, 2);
  assert.equal(footprints[0].delta, -3);
  assert.equal(publishedBars.at(-1).close, 101);

  // Subsequent stream status messages preserve the resync coverage suffix
  callbacks.onStatus({ message: '체결 스트림 연결됨' });
  assert.equal(statuses.at(-1), '체결 스트림 연결됨 · 체결 공백 이후 재집계');
});

test('subscribeTrades handles empty batch with resyncRequired: true and resets footprint for subsequent trades', t => {
  const req = { exchange: 'kr', symbol: '005930', interval: '1m' };
  let callbacks;
  let footprints = [];
  const statuses = [];

  const client = {
    subscribeTrades(_params, cb) {
      callbacks = cb;
      return { close() {} };
    },
  };

  const feed = createMarketFeed({
    access: { kr: true },
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
  });

  feed.select(req);
  const release = feed.subscribeBars(req, () => {});
  t.after(release);

  callbacks.onOpen();
  callbacks.onTrades([
    { time: 1700, id: '1', price: 70000, qty: 10, side: 'ask' },
  ]);
  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].delta, 10);

  // Empty batch carrying resyncRequired: true still resets aggregator & notifies status
  callbacks.onTrades([], { dropped: 3, resyncRequired: true });
  assert.equal(statuses.at(-1), '국내 주식 · 체결 공백 이후 재집계');

  // Next batch starts from clean footprint state without pre-gap delta
  callbacks.onTrades(
    [{ time: 1710, id: '5', price: 70100, qty: 6, side: 'bid' }],
    { dropped: 0, resyncRequired: false },
  );
  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [6, 0]);
  assert.equal(footprints[0].tradeCount, 1);
  assert.equal(footprints[0].delta, -6);
});
