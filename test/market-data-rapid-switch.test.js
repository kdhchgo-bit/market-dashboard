import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketFeed } from '../src/market-data.js';

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function sideVolumes(bar) {
  return bar.cells.reduce(([bid, ask], cell) => [bid + cell.bidVol, ask + cell.askVol], [0, 0]);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('rapid getBars switching across symbols and intervals ignores out-of-order stale responses and forwards AbortSignal', async () => {
  const requests = [];
  const historyEvents = [];
  const qualityEvents = [];
  const footprintClears = [];

  const client = {
    getBars(params, opts) {
      const gate = deferred();
      requests.push({ params, signal: opts?.signal, gate });
      return gate.promise;
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints(bars) {
      footprintClears.push(bars);
    },
    onStatus() {},
    onHistory(source, bar, tick, quality) {
      historyEvents.push({ source, bar, tick, quality });
    },
    onQuality(quality) {
      qualityEvents.push(quality);
    },
  });

  const c1 = new AbortController();
  const c2 = new AbortController();
  const c3 = new AbortController();
  const c4 = new AbortController();

  const p1 = feed.getBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m', from: 1000, to: 1600, signal: c1.signal });
  const p2 = feed.getBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m', from: 1000, to: 2500, signal: c2.signal });
  const p3 = feed.getBars({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m', from: 1000, to: 2500, signal: c3.signal });
  const p4 = feed.getBars({ exchange: 'us', symbol: 'AAPL', interval: '15m', from: 1000, to: 4600, signal: c4.signal });

  assert.equal(requests.length, 4);
  assert.equal(requests[0].signal, c1.signal);
  assert.equal(requests[1].signal, c2.signal);
  assert.equal(requests[2].signal, c3.signal);
  assert.equal(requests[3].signal, c4.signal);
  assert.equal(footprintClears.length, 4);
  for (const cleared of footprintClears) {
    assert.deepEqual(cleared, []);
  }

  // Abort superseded requests and verify passed signals observe abort immediately.
  c1.abort();
  c2.abort();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(requests[2].signal.aborted, false);
  assert.equal(requests[3].signal.aborted, false);

  const activeQuality = { mode: 'delayed', stale: false, sideInferred: true, note: 'Nasdaq 15m' };
  const activeBar = { time: 3700, open: 190, high: 192, low: 189, close: 191, volume: 40 };

  // Resolve out of order: active p4 first, then stale p3, then reject aborted p1, then resolve stale p2.
  requests[3].gate.resolve({
    bars: [activeBar],
    source: 'Nasdaq 지연 시세',
    tick: 0.01,
    quality: activeQuality,
  });
  const res4 = await p4;
  assert.deepEqual(res4, [activeBar]);

  requests[2].gate.resolve({
    bars: [{ time: 2200, open: 2500, high: 2510, low: 2490, close: 2505, volume: 12 }],
    source: 'stale-eth',
    tick: 0.01,
    quality: { mode: 'realtime', stale: false },
  });
  const res3 = await p3;
  assert.equal(res3.length, 1);

  const abortErr = new DOMException('Aborted', 'AbortError');
  requests[0].gate.reject(abortErr);
  await assert.rejects(p1, err => err.name === 'AbortError');

  requests[1].gate.resolve({
    bars: [{ time: 2200, open: 60000, high: 60100, low: 59900, close: 60050, volume: 5 }],
    source: 'stale-btc-5m',
    tick: 0.1,
    quality: { mode: 'unavailable', stale: true },
  });
  await p2;

  // Only the final active exchange/symbol/interval updated history and quality.
  assert.equal(historyEvents.length, 1);
  assert.deepEqual(historyEvents[0], {
    source: 'Nasdaq 지연 시세',
    bar: activeBar,
    tick: 0.01,
    quality: activeQuality,
  });
  assert.deepEqual(qualityEvents, [activeQuality]);
});

test('subscribeBars cleans up active subscribeTrades streams immediately on unsubscribe and rapid switching', async () => {
  const streams = [];
  const getPrintsCalls = [];
  const published = [];
  const statuses = [];
  const depths = [];
  let footprints = [];

  const client = {
    getPrints(params, opts) {
      const gate = deferred();
      getPrintsCalls.push({ params, signal: opts?.signal, gate });
      return gate.promise;
    },
    subscribeTrades(params, callbacks) {
      const stream = {
        params,
        callbacks,
        closeCalls: 0,
        close() {
          this.closeCalls += 1;
        },
      };
      streams.push(stream);
      return {
        close() {
          stream.close();
        },
      };
    },
  };

  const feed = createMarketFeed({
    client,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
    onDepth: book => depths.push(book),
  });

  // 1) Unsubscribing mid-recovery closes subscribeTrades and aborts recovery getPrints immediately.
  const sub1Publish = bar => published.push({ sub: 1, bar });
  const unsub1 = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, sub1Publish);
  assert.equal(streams.length, 1);
  streams[0].callbacks.onOpen();
  assert.equal(getPrintsCalls.length, 1);
  assert.equal(getPrintsCalls[0].signal.aborted, false);

  unsub1();
  assert.equal(streams[0].closeCalls, 1);
  assert.equal(getPrintsCalls[0].signal.aborted, true);

  // Late callbacks and resolving aborted getPrints must be ignored.
  const statusCountBeforeLate = statuses.length;
  const footprintsBeforeLate = footprints;
  streams[0].callbacks.onTrades([{ time: 1700, id: 1, price: 100, qty: 2, side: 'ask' }]);
  streams[0].callbacks.onStatus({ message: 'late status' });
  streams[0].callbacks.onDepth({ bids: [[100, 1]], asks: [[101, 1]] });
  streams[0].callbacks.onError(new Error('late error'));
  streams[0].callbacks.onClose({ recoverable: true });
  getPrintsCalls[0].gate.resolve({ prints: [{ time: 1699, id: 0, price: 99, qty: 1, side: 'bid' }] });
  await flushMicrotasks();

  assert.equal(published.length, 0);
  assert.equal(statuses.length, statusCountBeforeLate);
  assert.equal(depths.length, 0);
  assert.equal(footprints, footprintsBeforeLate);

  // 2) Rapid switching across intervals and symbols closes the previous stream immediately
  //    and stale unsubscribe handles must NOT close the newly active subscription.
  const unsub2 = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, bar => published.push({ sub: 2, bar }));
  assert.equal(streams.length, 2);
  streams[1].callbacks.onOpen();
  assert.equal(getPrintsCalls.length, 2);

  // Switch interval on same symbol (1m -> 5m)
  const unsub3 = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' }, bar => published.push({ sub: 3, bar }));
  assert.equal(streams[1].closeCalls, 1);
  assert.equal(getPrintsCalls[1].signal.aborted, true);
  assert.equal(streams.length, 3);

  // Calling stale unsub2 after switch must be a no-op on streams[2].
  unsub2();
  assert.equal(streams[2].closeCalls, 0);

  // Switch symbol (BTCUSDT 5m -> ETHUSDT 5m)
  const unsub4 = feed.subscribeBars({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' }, bar => published.push({ sub: 4, bar }));
  assert.equal(streams[2].closeCalls, 1);
  assert.equal(streams.length, 4);

  // Calling stale unsub3 must not affect streams[3].
  unsub3();
  assert.equal(streams[3].closeCalls, 0);

  // Active stream[3] still publishes cleanly until unsub4 is called.
  streams[3].callbacks.onOpen();
  getPrintsCalls[2].gate.resolve({ prints: [] });
  await flushMicrotasks();
  streams[3].callbacks.onTrades([{ time: 1800, id: 10, price: 2500, qty: 3, side: 'ask' }]);
  assert.equal(published.length, 1);
  assert.equal(published[0].sub, 4);

  unsub4();
  assert.equal(streams[3].closeCalls, 1);
});

test('subscribeBars clears polling timers and aborts in-flight polls on unsubscribe or switch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const pollCalls = [];
  const qualityEvents = [];
  const statuses = [];
  let resyncs = 0;

  const client = {
    getPrints(params, opts) {
      const gate = deferred();
      pollCalls.push({ params, signal: opts?.signal, gate });
      return gate.promise;
    },
    subscribeTrades() {
      return { close() {} };
    },
  };

  const feed = createMarketFeed({
    access: { us: false, kr: false },
    client,
    onFootprints() {},
    onStatus: msg => statuses.push(msg),
    onQuality: q => qualityEvents.push(q),
  });

  // 1) Scheduled polling timer is cancelled immediately on unsubscribe.
  const unsubUs = feed.subscribeBars(
    { exchange: 'us', symbol: 'AAPL', interval: '1m' },
    () => {},
    { onResync: () => { resyncs += 1; } },
  );
  assert.equal(pollCalls.length, 1);
  const usQuality = { mode: 'sample', stale: false, sideInferred: true };
  pollCalls[0].gate.resolve({
    prints: [{ time: 1700, price: 200, qty: 10, tickSize: 0.01 }],
    source: 'Nasdaq 최근 체결 표본',
    quality: usQuality,
  });
  await flushMicrotasks();
  assert.deepEqual(qualityEvents, [usQuality]);
  assert.equal(statuses.length, 1);

  unsubUs();
  t.mock.timers.tick(90000);
  await flushMicrotasks();
  assert.equal(pollCalls.length, 1);
  assert.equal(resyncs, 0);

  // 2) Switching while a poll is in-flight aborts its signal and suppresses timer/status/quality side effects.
  const unsubKr = feed.subscribeBars(
    { exchange: 'kr', symbol: '005930', interval: '1m' },
    () => {},
    { onResync: () => { resyncs += 1; } },
  );
  assert.equal(pollCalls.length, 2);
  assert.equal(pollCalls[1].signal.aborted, false);

  // Switch rapidly from kr polling to crypto streaming before kr getPrints resolves.
  const unsubCrypto = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  t.after(unsubCrypto);
  assert.equal(pollCalls[1].signal.aborted, true);

  // Stale unsubKr must not affect crypto session, and resolving aborted kr poll must not emit or schedule timers.
  unsubKr();
  pollCalls[1].gate.resolve({
    prints: [{ time: 1710, id: '2026112600010', price: 70000, qty: 10 }],
    source: '매일경제 지연 체결 표본',
    quality: { mode: 'delayed', stale: true },
  });
  await flushMicrotasks();

  t.mock.timers.tick(90000);
  await flushMicrotasks();

  assert.equal(pollCalls.length, 2);
  assert.equal(resyncs, 0);
  assert.deepEqual(qualityEvents, [usQuality]);
  assert.equal(statuses.length, 1);
});

test('subscribeTrades handles resyncRequired, dropped > 0 status messages, depth, and forwards quality badges', async t => {
  const qualityEvents = [];
  const statuses = [];
  const depths = [];
  const published = [];
  let footprints = [];
  let callbacks;
  let getPrintsCalls = 0;

  const client = {
    async getBars() {
      return {
        bars: [{ time: 1680, open: 100, high: 101, low: 99, close: 100, volume: 10 }],
        source: 'Binance USDⓈ-M',
        tick: 0.1,
        quality: { mode: 'realtime', stale: false },
      };
    },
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
    onQuality: q => qualityEvents.push(q),
    onDepth: book => depths.push(book),
  });

  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  const bars = await feed.getBars({ ...req, from: 1680, to: 1740 });
  assert.equal(bars.length, 1);
  assert.deepEqual(qualityEvents, [{ mode: 'realtime', stale: false }]);

  const unsub = feed.subscribeBars(req, bar => published.push(bar));
  t.after(unsub);

  callbacks.onOpen();
  await flushMicrotasks();
  assert.equal(getPrintsCalls, 1);

  // Initial trades populate footprint.
  callbacks.onTrades([
    { time: 1700, id: 1, price: 100, qty: 3, side: 'ask' },
    { time: 1701, id: 2, price: 100, qty: 1, side: 'bid' },
  ]);
  assert.deepEqual(sideVolumes(footprints[0]), [1, 3]);

  // dropped > 0 without resyncRequired does not crash or discard contiguous ticks.
  callbacks.onTrades(
    [{ time: 1702, id: 3, price: 100.5, qty: 2, side: 'ask' }],
    { dropped: 2, resyncRequired: false },
  );
  assert.equal(getPrintsCalls, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [1, 5]);

  // resyncRequired: true with dropped > 0 restarts footprint cleanly, skips getPrints, and tags status.
  callbacks.onTrades(
    [{ time: 1710, id: 20, price: 102, qty: 6, side: 'bid' }],
    { dropped: 16, resyncRequired: true },
  );
  assert.equal(getPrintsCalls, 1);
  assert.equal(statuses.at(-1), 'Binance USDⓈ-M · 체결 공백 이후 재집계');
  assert.equal(footprints.length, 1);
  assert.deepEqual(sideVolumes(footprints[0]), [6, 0]);
  assert.equal(footprints[0].tradeCount, 1);
  assert.equal(published.at(-1).close, 102);

  // Subsequent status events (including empty/missing message) keep coverage suffix cleanly.
  callbacks.onStatus({ message: '스트림 정상' });
  assert.equal(statuses.at(-1), '스트림 정상 · 체결 공백 이후 재집계');
  callbacks.onStatus({});
  assert.equal(statuses.at(-1), ' · 체결 공백 이후 재집계');

  // Depth updates carrying quality badge metadata are forwarded intact.
  const depthEvent = {
    bids: [[101.9, 5]],
    asks: [[102.0, 4]],
    quality: { mode: 'realtime', stale: false },
  };
  callbacks.onDepth(depthEvent);
  assert.deepEqual(depths, [depthEvent]);

  // Switching to polling fallback forwards getPrints quality badge cleanly.
  const sampleQuality = { mode: 'sample', stale: false, sideInferred: true, note: '공개 체결 표본' };
  client.getPrints = async () => ({
    prints: [{ time: 1720, price: 205, qty: 8, tickSize: 0.01 }],
    source: 'Nasdaq 최근 체결 표본',
    quality: sampleQuality,
  });
  const unsubUs = feed.subscribeBars({ exchange: 'us', symbol: 'AAPL', interval: '1m' }, () => {});
  t.after(unsubUs);
  await flushMicrotasks();

  assert.deepEqual(qualityEvents, [
    { mode: 'realtime', stale: false },
    sampleQuality,
  ]);
});
