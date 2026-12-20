import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketFeed, groupRows, priceStep, unseenPrints } from '../src/market-data.js';

function sideVolumes(bar) {
  return bar.cells.reduce(([bid, ask], cell) => [bid + cell.bidVol, ask + cell.askVol], [0, 0]);
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function createStreamClient({ prints = [], source = 'Binance USDⓈ-M', quality } = {}) {
  const streams = [];
  const getPrintsCalls = [];
  let currentPrints = prints;

  const client = {
    async getBars() {
      return { bars: [], source, tick: 0.1, quality };
    },
    async getPrints(params, opts) {
      getPrintsCalls.push({ params, signal: opts?.signal });
      return { prints: typeof currentPrints === 'function' ? currentPrints(params, opts) : currentPrints, source, quality };
    },
    subscribeTrades(params, callbacks) {
      const stream = {
        params,
        callbacks,
        closed: false,
        open() {
          callbacks.onOpen?.();
        },
        trade(time, price, qty, side, id, tickSize) {
          callbacks.onTrades?.([{ time, price, qty, side, id, tickSize }]);
        },
        trades(items, meta) {
          callbacks.onTrades?.(items, meta);
        },
        depth(book) {
          callbacks.onDepth?.(book);
        },
        status(message) {
          callbacks.onStatus?.({ message });
        },
        error(err) {
          callbacks.onError?.(err);
        },
        closeEvent(event) {
          callbacks.onClose?.(event);
        },
        close() {
          this.closed = true;
        },
      };
      streams.push(stream);
      return {
        close() {
          stream.closed = true;
        },
      };
    },
  };

  return {
    client,
    streams,
    getPrintsCalls,
    setPrints(next) {
      currentPrints = next;
    },
  };
}

test('getBars validates requests, widens initial non-crypto history window, and skips widening after load', async () => {
  const calls = [];
  const historyEvents = [];
  const qualityEvents = [];
  const nowSec = Math.floor(Date.now() / 1000);
  const fullBars = Array.from({ length: 10 }, (_, idx) => ({
    time: nowSec - (10 - idx) * 60,
    open: 70000 + idx * 100,
    high: 70100 + idx * 100,
    low: 69900 + idx * 100,
    close: 70050 + idx * 100,
    volume: 10 + idx,
  }));

  const client = {
    async getBars(params, opts) {
      calls.push({ params, opts });
      return {
        bars: fullBars,
        source: '한국거래소 지연 시세',
        tick: 100,
        quality: { mode: 'delayed', stale: false },
      };
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints() {},
    onStatus() {},
    onHistory(source, lastBar, tick, quality) {
      historyEvents.push({ source, lastBar, tick, quality });
    },
    onQuality(quality) {
      qualityEvents.push(quality);
    },
  });

  // Invalid requests short-circuit without hitting client.getBars.
  assert.deepEqual(await feed.getBars({ exchange: 'kr', symbol: '', interval: '1m' }), []);
  assert.deepEqual(await feed.getBars({ exchange: 'unknown', symbol: '005930', interval: '1m' }), []);
  assert.deepEqual(await feed.getBars({ exchange: 'kr', symbol: '005930', interval: 'invalid' }), []);
  assert.equal(calls.length, 0);

  // Initial stock request near current time widens `from` by 7 days and slices to requested window.
  const start = nowSec - 180;
  const firstBars = await feed.getBars({
    exchange: 'kr',
    symbol: '005930',
    interval: '1m',
    from: start,
    to: nowSec,
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].params.from < start);
  assert.equal(firstBars.length, 3);
  assert.deepEqual(firstBars, fullBars.slice(-3));
  assert.equal(historyEvents.length, 1);
  assert.equal(historyEvents[0].source, '한국거래소 지연 시세');
  assert.equal(historyEvents[0].tick, 100);
  assert.deepEqual(historyEvents[0].lastBar, fullBars.at(-1));
  assert.deepEqual(qualityEvents, [{ mode: 'delayed', stale: false }]);

  // Subsequent paging request keeps exact `from` because historyLoaded is true.
  const olderStart = nowSec - 3600;
  const olderEnd = nowSec - 3000;
  const pagedBars = await feed.getBars({
    exchange: 'kr',
    symbol: '005930',
    interval: '1m',
    from: olderStart,
    to: olderEnd,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.from, olderStart);
  assert.equal(calls[1].params.to, olderEnd);
  assert.equal(pagedBars.length, 10);
});

test('subscribeBars seeds initial candle, aggregates footprint delta/volume/ticks, and rolls over on candle close', async t => {
  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  const seed = { time: 1680, open: 50000, high: 50010, low: 49990, close: 50005, volume: 12 };
  const { client, streams } = createStreamClient();

  let footprints = [];
  const published = [];
  const barChanged = [];

  const feed = createMarketFeed({
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus() {},
    onBarChanged: bar => barChanged.push(bar),
  });

  const release = feed.subscribeBars(req, (bar, meta) => published.push({ bar: { ...bar }, meta }), {
    seedFrom: seed,
  });
  t.after(release);

  const [stream] = streams;
  stream.open();
  await flushMicrotasks();

  // First 1m bucket [1680, 1740): unclassified quote-rule trades + explicit sides.
  stream.trades([
    { time: 1690, id: 1, price: 50012, qty: 3, side: 'ask' },
    { time: 1700, id: 2, price: 50008, qty: 5, side: 'bid' },
    { time: 1715, id: 3, price: 50015, qty: 2 }, // uptick -> classified as ask
    { time: 1720, id: 4, price: 50015, qty: 4 }, // zero-tick after ask -> classified as ask
  ]);

  assert.equal(published.length, 4);
  assert.equal(published.at(-1).bar.time, 1680);
  assert.equal(published.at(-1).bar.open, 50000);
  assert.equal(published.at(-1).bar.high, 50015);
  assert.equal(published.at(-1).bar.low, 49990);
  assert.equal(published.at(-1).bar.close, 50015);
  assert.equal(published.at(-1).bar.volume, 26); // 12 seeded + 3 + 5 + 2 + 4
  assert.equal(barChanged.length, 4);

  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].time, 1680);
  assert.equal(footprints[0].rowSize, priceStep('crypto', 50012));
  assert.deepEqual(sideVolumes(footprints[0]), [5, 9]);
  assert.equal(footprints[0].delta, 4);
  assert.equal(footprints[0].maxDelta, 4);
  assert.equal(footprints[0].minDelta, -2);
  assert.equal(footprints[0].tradeCount, 4);

  // groupRows aggregates cells while preserving delta, tradeCount, and side volumes.
  const grouped = groupRows(footprints[0], 5);
  assert.equal(grouped.rowSize, footprints[0].rowSize * 5);
  assert.deepEqual(sideVolumes(grouped), [5, 9]);
  assert.equal(grouped.delta, 4);
  assert.equal(grouped.tradeCount, 4);

  // Candle close rollover into next 1m bucket [1740, 1800).
  stream.trade(1740, 50020, 6, 'bid', 5);

  assert.equal(published.length, 5);
  assert.equal(published.at(-1).bar.time, 1740);
  assert.equal(published.at(-1).bar.open, 50020);
  assert.equal(published.at(-1).bar.volume, 6);
  assert.equal(published.at(-1).meta.provisional, false);

  assert.equal(footprints.length, 2);
  assert.equal(footprints[0].time, 1680);
  assert.equal(footprints[0].delta, 4);
  assert.equal(footprints[1].time, 1740);
  assert.deepEqual(sideVolumes(footprints[1]), [6, 0]);
  assert.equal(footprints[1].delta, -6);
  assert.equal(footprints[1].tradeCount, 1);
});

test('footprint history trims oldest bars beyond 650 candles', async t => {
  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  const { client, streams } = createStreamClient();
  let footprints = [];

  const feed = createMarketFeed({
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus() {},
  });

  const release = feed.subscribeBars(req, () => {});
  t.after(release);

  const [stream] = streams;
  stream.open();
  await flushMicrotasks();

  const batch = Array.from({ length: 655 }, (_, i) => ({
    time: 600 + i * 60,
    id: i + 1,
    price: 100,
    qty: 1,
    side: 'ask',
  }));
  stream.trades(batch);

  assert.equal(footprints.length, 650);
  assert.equal(footprints[0].time, 600 + 5 * 60);
  assert.equal(footprints.at(-1).time, 600 + 654 * 60);
});

test('unsubscribeBars release cleanup, stale release guard, and destroy-equivalent select teardown', async () => {
  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  const { client, streams, getPrintsCalls } = createStreamClient();

  let footprints = [];
  const statuses = [];
  const depths = [];
  const publishedA = [];
  const publishedB = [];
  let resyncCount = 0;

  const feed = createMarketFeed({
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
    onDepth: book => depths.push(book),
  });

  // Invalid subscribeBars request returns harmless noop release function.
  const noopRelease = feed.subscribeBars({ exchange: 'crypto', symbol: '', interval: '1m' }, () => {});
  assert.doesNotThrow(() => noopRelease());
  assert.equal(streams.length, 0);

  const releaseA = feed.subscribeBars(req, bar => publishedA.push(bar), {
    seedFrom: { time: 1680, open: 100, high: 101, low: 99, close: 100, volume: 10 },
  });
  const [stream] = streams;
  stream.open();
  await flushMicrotasks();
  assert.equal(getPrintsCalls[0].signal.aborted, false);

  // Re-subscribing with a newer receiver keeps the stream open and reconciles/seeds newer candle.
  const releaseB = feed.subscribeBars(req, bar => publishedB.push(bar), {
    seedFrom: { time: 1740, open: 105, high: 106, low: 104, close: 105, volume: 2 },
    onResync: () => { resyncCount += 1; },
  });
  assert.equal(streams.length, 1);

  // Calling stale releaseA must NOT close the active session owned by publishB.
  releaseA();
  assert.equal(stream.closed, false);

  stream.trade(1750, 107, 3, 'ask', 1);
  assert.equal(publishedA.length, 0);
  assert.equal(publishedB.length, 1);
  assert.equal(publishedB[0].time, 1740);
  assert.equal(publishedB[0].volume, 5);

  // Calling active releaseB closes stream, aborts signal, and ignores further events.
  releaseB();
  assert.equal(stream.closed, true);
  assert.equal(getPrintsCalls[0].signal.aborted, true);

  const statusBefore = statuses.length;
  const depthBefore = depths.length;
  stream.trade(1760, 108, 1, 'ask', 2);
  stream.depth({ bids: [], asks: [] });
  stream.status('ignored');
  stream.error(new Error('ignored'));
  stream.closeEvent({ recoverable: true });
  assert.equal(publishedB.length, 1);
  assert.equal(statuses.length, statusBefore);
  assert.equal(depths.length, depthBefore);

  // Re-open on same feed, then tear down via select({ exchange: '__destroyed__', ... }) as chart-workspace does.
  const releaseC = feed.subscribeBars(req, () => {}, { onResync: () => { resyncCount += 1; } });
  const stream2 = streams[1];
  stream2.open();
  await flushMicrotasks();
  stream2.trade(1760, 108, 2, 'bid', 2);
  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [2, 3]);
  stream2.trade(1800, 109, 1, 'ask', 3);
  assert.equal(footprints.length, 2);

  const switched = feed.select({ exchange: '__destroyed__', symbol: '', interval: '' });
  assert.equal(switched, true);
  assert.equal(stream2.closed, true);
  assert.deepEqual(footprints, []);
  stream2.open();
  assert.equal(resyncCount, 0);
  releaseC();
});

test('kr polling fallback infers side, resets on volume gap/date boundary, schedules resync, and cleans up timer on release', async t => {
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
    { time: 1705, price: 95, qty: 2, tickSize: 5, id: '2026-11-26-0000000000000002' },  // date changed -> reset side
    { time: 1706, price: 90, qty: 3, tickSize: 5, id: '2026-11-26-0000000000000005' },  // downtick -> bid (qty 3)
  ];

  let batch = poll1;
  let pollCalls = 0;
  let resyncs = 0;
  let footprints = [];
  const statuses = [];
  let failNext = false;

  const client = {
    async getPrints() {
      pollCalls += 1;
      if (failNext) throw new Error('network down');
      return { prints: batch, source: '매경 공개 체결' };
    },
    subscribeTrades() {
      throw new Error('subscribeTrades must not be called for kr without access.kr');
    },
  };

  const feed = createMarketFeed({
    access: { kr: false },
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
  });

  const release = feed.subscribeBars(req, () => {}, { onResync: () => { resyncs += 1; } });
  await flushMicrotasks();

  assert.equal(pollCalls, 1);
  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [1, 3]);
  assert.equal(footprints[0].tradeCount, 4);
  assert.match(statuses.at(-1), /매경 공개 체결 8건/);

  // Advance 30s polling interval -> triggers onResync and second poll.
  batch = poll2;
  t.mock.timers.tick(30000);
  await flushMicrotasks();

  assert.equal(resyncs, 1);
  assert.equal(pollCalls, 2);
  assert.deepEqual(sideVolumes(footprints[0]), [4, 3]);
  assert.equal(footprints[0].tradeCount, 5);

  // Polling error reports failure message without breaking schedule.
  failNext = true;
  t.mock.timers.tick(30000);
  await flushMicrotasks();
  assert.equal(pollCalls, 3);
  assert.match(statuses.at(-1), /공개 체결 조회 실패 · network down/);

  // Release clears pending polling timer so no further polls occur.
  release();
  t.mock.timers.tick(60000);
  await flushMicrotasks();
  assert.equal(pollCalls, 3);
  assert.equal(resyncs, 2);
});

test('us polling fallback deduplicates snapshot multiplicity via unseenPrints and resets when previous fill leaves window', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const req = { exchange: 'us', symbol: 'AAPL', interval: '1m' };
  const f1 = { time: 7200, price: 200, qty: 5, tickSize: 0.01 };
  const f2 = { time: 7201, price: 200.1, qty: 4, tickSize: 0.01 };
  const f3 = { time: 7202, price: 200.05, qty: 3, tickSize: 0.01 };
  const snapshots = [
    [f1, f1, f2],       // 1st f1 seeds previous, 2nd f1 has no side, f2 uptick -> ask (qty 4)
    [f1, f1, f2],       // exact duplicate snapshot -> 0 new prints
    [f3],               // previous (f2) no longer in window -> resets side, f3 seeds previous (unclassified)
    [f3, { time: 7203, price: 200.0, qty: 2, tickSize: 0.01 }], // downtick from f3 -> bid (qty 2)
  ];

  let idx = 0;
  let footprints = [];
  const qualities = [];
  const client = {
    async getPrints() {
      const prints = snapshots[idx++];
      return {
        prints,
        source: 'Nasdaq 최근 체결 표본',
        quality: { mode: 'sample', stale: false, sideInferred: true },
      };
    },
  };

  const feed = createMarketFeed({
    access: { us: false },
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus() {},
    onQuality: q => qualities.push(q),
  });

  const release = feed.subscribeBars(req, () => {});
  t.after(release);

  await flushMicrotasks();
  assert.deepEqual(sideVolumes(footprints[0]), [0, 4]);
  assert.equal(qualities.length, 1);

  t.mock.timers.tick(30000);
  await flushMicrotasks();
  assert.deepEqual(sideVolumes(footprints[0]), [0, 4]);

  t.mock.timers.tick(30000);
  await flushMicrotasks();
  assert.deepEqual(sideVolumes(footprints[0]), [0, 4]);

  t.mock.timers.tick(30000);
  await flushMicrotasks();
  assert.deepEqual(sideVolumes(footprints[0]), [2, 4]);
  assert.equal(footprints[0].tradeCount, 2);
});

test('crypto vs upbit live WebSocket updates: recovery gap handling, stale-tick/bar rejection, and restartFootprint()', async t => {
  // 1) Binance crypto: buffers live trades during recovery and triggers recoverTrades + restartFootprint on numeric ID gap.
  {
    const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
    let resolvePrints;
    const getPrintsQueries = [];
    let footprints = [];
    const statuses = [];
    const published = [];

    const client = {
      getPrints(params) {
        getPrintsQueries.push(params);
        if (getPrintsQueries.length === 1) {
          return new Promise(resolve => {
            resolvePrints = resolve;
          });
        }
        return Promise.resolve({
          prints: [
            { time: 1705, id: 10, price: 100, qty: 4, side: 'ask' },
          ],
          source: 'Binance USDⓈ-M',
        });
      },
      subscribeTrades(_params, cb) {
        client._cb = cb;
        return { close() {} };
      },
    };

    const feed = createMarketFeed({
      client,
      onFootprints: bars => { footprints = bars; },
      onStatus: msg => statuses.push(msg),
    });

    const release = feed.subscribeBars(req, bar => published.push({ ...bar }), {
      seedFrom: { time: 1680, open: 100, high: 100, low: 100, close: 100, volume: 1 },
    });
    t.after(release);

    client._cb.onOpen();
    // Live tick arrives while recoverTrades is pending -> buffered and processed into CandleBuilder.
    client._cb.onTrades([{ time: 1701, id: 2, price: 101, qty: 2, side: 'ask' }]);
    assert.equal(published.length, 1);
    assert.equal(footprints.length, 0);

    resolvePrints({
      prints: [{ time: 1700, id: 1, price: 100, qty: 3, side: 'bid' }],
      source: 'Binance USDⓈ-M',
    });
    await flushMicrotasks();

    assert.equal(footprints.length, 1);
    assert.deepEqual(sideVolumes(footprints[0]), [3, 2]);
    assert.equal(footprints[0].delta, -1);

    // Stale ticks (time < lastLiveTime OR id <= lastLiveId) are rejected.
    const countBeforeStale = published.length;
    client._cb.onTrades([
      { time: 1700, id: 3, price: 99, qty: 50, side: 'bid' }, // time < 1701
      { time: 1702, id: 2, price: 99, qty: 50, side: 'bid' }, // id <= 2
    ]);
    assert.equal(published.length, countBeforeStale);
    assert.deepEqual(sideVolumes(footprints[0]), [3, 2]);

    // ID jump (11 > lastPrintId 2 + 1) triggers recoverTrades([tick]) and restartFootprint() when gap remains.
    client._cb.onTrades([{ time: 1706, id: 11, price: 102, qty: 5, side: 'bid' }]);
    await flushMicrotasks();

    assert.equal(getPrintsQueries.length, 2);
    assert.equal(getPrintsQueries[1].since, '2');
    assert.match(statuses.at(-1), /체결 공백 이후 재집계/);
    // Pre-gap footprint (id 1,2) cleared; post-gap recovery (id 10,11) aggregated cleanly.
    assert.deepEqual(sideVolumes(footprints[0]), [5, 4]);
    assert.equal(footprints[0].delta, -1);
    assert.equal(footprints[0].tradeCount, 2);

    // Subsequent status retains coverage suffix.
    client._cb.onStatus({ message: '실시간 수신 중' });
    assert.equal(statuses.at(-1), '실시간 수신 중 · 체결 공백 이후 재집계');
  }

  // 2) Upbit: reconnect recovery restarts footprint only if snapshot fails to overlap previousId, and never triggers numeric +1 gap checks.
  {
    const req = { exchange: 'upbit', symbol: 'KRW-BTC', interval: '1m' };
    const { client, streams, getPrintsCalls, setPrints } = createStreamClient({ source: '업비트' });
    let footprints = [];
    const statuses = [];
    const published = [];

    const feed = createMarketFeed({
      client,
      onFootprints: bars => { footprints = bars; },
      onStatus: msg => statuses.push(msg),
    });

    const release = feed.subscribeBars(req, bar => published.push({ ...bar }));
    t.after(release);

    const [stream] = streams;
    stream.open();
    await flushMicrotasks();

    // Non-consecutive Upbit sequential IDs do NOT trigger gap recovery.
    stream.trade(1700, 100000000, 1, 'ask', '17955676997990001');
    stream.trade(1705, 100001000, 2, 'bid', '17955676997990050');
    assert.equal(getPrintsCalls.length, 1);
    assert.deepEqual(sideVolumes(footprints[0]), [2, 1]);

    // Reconnect with Upbit recovery snapshot containing only newer IDs (> previousId) -> calls restartFootprint().
    setPrints([
      { time: 1710, id: '17955676997990100', price: 100002000, qty: 3, side: 'ask' },
    ]);
    stream.open();
    await flushMicrotasks();

    assert.equal(getPrintsCalls.length, 2);
    assert.equal(getPrintsCalls[1].params.since, '17955676997990050');
    assert.match(statuses.at(-1), /업비트 · 체결 공백 이후 재집계/);
    assert.deepEqual(sideVolumes(footprints[0]), [0, 3]);
    assert.equal(footprints[0].tradeCount, 1);

    // A live tick older than recoverTrades's lastTime (1710) is skipped from footprint;
    // and if older than seeded previous bar in CandleBuilder, CandleBuilder drops it too.
    stream.trade(1709, 99999000, 99, 'bid', '17955676997990101');
    assert.deepEqual(sideVolumes(footprints[0]), [0, 3]);
  }
});

test('CandleBuilder dropOlderThanPrevBar rejects stale-bar ticks older than seeded previous candle', async t => {
  const req = { exchange: 'kr', symbol: '005930', interval: '1m' };
  const { client, streams } = createStreamClient({ source: '한국투자증권' });
  const published = [];
  const statuses = [];
  let footprints = [];

  const feed = createMarketFeed({
    access: { kr: true },
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
  });

  const release = feed.subscribeBars(req, bar => published.push({ ...bar }), {
    seedFrom: { time: 1740, open: 70000, high: 70200, low: 69900, close: 70100, volume: 10 },
  });
  t.after(release);

  const [stream] = streams;
  stream.open();

  // Move CandleBuilder one bucket forward so prev bar is 1740 and current bar is 1800.
  stream.trade(1805, 70300, 4, 'ask', '10');
  assert.equal(published.length, 1);
  assert.equal(published[0].time, 1800);

  // Tick falling into bucket 1680 (older than prev bar 1740) would be dropped by CandleBuilder;
  // and `lastLiveTime` also rejects tick.time < 1805.
  stream.trade(1685, 69000, 50, 'bid', '11');
  assert.equal(published.length, 1);
  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].delta, 4);

  // Verify recoverable vs fatal close status messages for access-enabled stream.
  stream.closeEvent({ recoverable: true });
  assert.equal(statuses.at(-1), '국내 주식 · 체결 재연결 중');
  stream.closeEvent({ recoverable: false, reason: '세션 만료' });
  assert.equal(statuses.at(-1), '국내 주식 · 세션 만료');
});

test('unseenPrints preserves same-second duplicate multiplicity', () => {
  const cursor = { time: -Infinity, counts: new Map() };
  const tick = { time: 1000, price: 50, qty: 2 };
  assert.equal(unseenPrints([tick, tick], cursor).length, 2);
  assert.equal(unseenPrints([tick, tick], cursor).length, 0);
  assert.equal(unseenPrints([tick, tick, tick], cursor).length, 1);
});
