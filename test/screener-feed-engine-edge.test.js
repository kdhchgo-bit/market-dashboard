import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreener, screenCutoff, screenValues } from '../feeds/screener.mjs';

function makeTempRanks(t, ranksData, filename = 'ranks.json') {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-screener-edge-'));
  const file = join(dir, filename);
  if (ranksData !== undefined) {
    writeFileSync(file, typeof ranksData === 'string' ? ranksData : JSON.stringify(ranksData), 'utf8');
  }
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file };
}

function makeBars({
  count = 25,
  endTime,
  step = 86400,
  closeAt = i => 100 + i,
  volumeAt = () => 100,
} = {}) {
  const start = endTime - (count - 1) * step;
  return Array.from({ length: count }, (_, i) => ({
    time: start + i * step,
    open: 99 + i,
    high: 102 + i,
    low: 98 + i,
    close: closeAt(i),
    volume: volumeAt(i),
  }));
}

function forbidNetwork(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', (...args) => {
    calls.push(args);
    throw new Error('Unexpected network request in offline test');
  });
  return calls;
}

function makeAbortSignalShutdown(t) {
  const controller = new AbortController();
  t.after(() => controller.abort());
  return controller.signal;
}

test('screenPage validates group, interval, offset, and asOf window before reading catalog or candles', async t => {
  const netCalls = forbidNetwork(t);
  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T00:00:00Z',
    kr: [{ rank: 1, exchange: 'kr', instrument: '005930', name: 'Samsung' }],
    us: [],
    crypto: [],
  });
  let candleCalls = 0;
  const screenPage = createScreener(async () => {
    candleCalls += 1;
    return { source: 'kr', bars: [] };
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  const now = Math.floor(Date.now() / 1000);
  const invalidCases = [
    { group: 'fx', interval: 'D', offset: '0' },
    { group: '', interval: 'D', offset: '0' },
    { group: 'kr', interval: '5m', offset: '0' },
    { group: 'kr', interval: 'toString', offset: '0' },
    { group: 'kr', interval: 'D', offset: '-1' },
    { group: 'kr', interval: 'D', offset: '100' },
    { group: 'kr', interval: 'D', offset: '1.5' },
    { group: 'kr', interval: 'D', offset: 'abc' },
    { group: 'kr', interval: 'D', offset: '' },
    { group: 'kr', interval: 'D', offset: null },
    { group: 'kr', interval: 'D', offset: '0', asOf: 'not-a-number' },
    { group: 'kr', interval: 'D', offset: '0', asOf: '' },
    { group: 'kr', interval: 'D', offset: '0', asOf: now + 60 },
    { group: 'kr', interval: 'D', offset: '0', asOf: now - 3 * 3600 - 10 },
    { group: 'kr', interval: 'D', offset: '0', asOf: now - 0.5 },
  ];

  for (const params of invalidCases) {
    await assert.rejects(
      () => screenPage(params),
      err => err?.status === 400 && err instanceof Error,
      `Expected status 400 for ${JSON.stringify(params)}`,
    );
  }
  assert.equal(candleCalls, 0);
  assert.equal(netCalls.length, 0);
});

test('screenPage paginates 6-per-page, filters invalid market instruments, caps at 100, and tracks withinTop100', async t => {
  const netCalls = forbidNetwork(t);
  const baseMs = Date.UTC(2026, 10, 26, 12, 0, 0);
  t.mock.method(Date, 'now', () => baseMs);
  const at = Math.floor(baseMs / 1000);

  const cryptoRows = [
    { rank: 1, exchange: 'unknown_ex', instrument: 'BTCUSDT', name: 'BadExchange' },
    { rank: 2, exchange: 'upbit', instrument: 'BTCUSDT', name: 'BadUpbitFormat' },
    { rank: 3, exchange: 'crypto', instrument: 'X', name: 'TooShortPair' },
    { rank: 4, exchange: 'kr', instrument: 'AAPL', name: 'BadKrSymbol' },
    { rank: 5, exchange: 'us', instrument: '123BAD', name: 'BadUsSymbol' },
  ];
  for (let i = 1; i <= 105; i += 1) {
    cryptoRows.push({
      rank: 5 + i,
      exchange: i % 2 === 0 ? 'upbit' : 'crypto',
      instrument: i % 2 === 0 ? `KRW-TOK${i}` : `TOK${i}USDT`,
      name: `Token ${i}`,
    });
  }

  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T11:55:00Z',
    crypto: cryptoRows,
    kr: [],
    us: [],
  });

  const loadArgs = [];
  const screenPage = createScreener(async (exchange, symbol, interval, from, to, opts) => {
    loadArgs.push({ exchange, symbol, interval, from, to, hasSignal: Boolean(opts?.signal) });
    return {
      source: exchange,
      bars: makeBars({ count: 25, endTime: to - 86400, step: 86400 }),
    };
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  const page0 = await screenPage({ group: 'crypto', interval: 'D', offset: '0', asOf: at });
  assert.equal(page0.asOf, at);
  assert.equal(page0.rankedAt, '2026-11-26T11:55:00Z');
  assert.equal(page0.total, 100);
  // Ranks 6..100 (95 rows) are <= 100; ranks 101..105 (5 rows) filled in after 5 invalid rows.
  assert.equal(page0.withinTop100, 95);
  assert.equal(page0.next, 6);
  assert.deepEqual(
    page0.items.map(item => [item.rank, item.exchange, item.symbol]),
    [
      [6, 'crypto', 'TOK1USDT'],
      [7, 'upbit', 'KRW-TOK2'],
      [8, 'crypto', 'TOK3USDT'],
      [9, 'upbit', 'KRW-TOK4'],
      [10, 'crypto', 'TOK5USDT'],
      [11, 'upbit', 'KRW-TOK6'],
    ],
  );
  assert.equal(loadArgs.length, 6);
  for (const call of loadArgs) {
    assert.equal(call.interval, 'D');
    assert.equal(call.to - call.from, 410 * 86400);
    assert.equal(call.hasSignal, true);
  }

  const pageLast = await screenPage({ group: 'crypto', interval: 'D', offset: '96', asOf: at });
  assert.equal(pageLast.total, 100);
  assert.equal(pageLast.next, null);
  assert.deepEqual(
    pageLast.items.map(item => [item.rank, item.symbol]),
    [
      [102, 'TOK97USDT'],
      [103, 'KRW-TOK98'],
      [104, 'TOK99USDT'],
      [105, 'KRW-TOK100'],
    ],
  );

  // Empty & past-end offsets perform 0 candle fetches.
  const emptyRes = await screenPage({ group: 'kr', interval: '15m', offset: '0', asOf: at });
  assert.deepEqual(emptyRes, {
    asOf: at,
    rankedAt: '2026-11-26T11:55:00Z',
    total: 0,
    withinTop100: 0,
    next: null,
    items: [],
  });

  const beforePastEnd = loadArgs.length;
  const pastEnd = await screenPage({ group: 'us', interval: '1h', offset: '12', asOf: at });
  assert.equal(pastEnd.next, null);
  assert.deepEqual(pastEnd.items, []);
  assert.equal(loadArgs.length, beforePastEnd);

  // Verify lookback windows for 15m (12 days) and 1h (35 days).
  const { file: smallFile } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T11:55:00Z',
    us: [{ rank: 1, exchange: 'us', instrument: 'AAPL', name: 'Apple' }],
  });
  const lookbacks = [];
  const smallScreener = createScreener(async (_ex, _sym, interval, from, to) => {
    lookbacks.push({ interval, spanDays: (to - from) / 86400 });
    return { source: 'us', bars: makeBars({ count: 25, endTime: to - 3600, step: 3600 }) };
  }, { ranksFile: smallFile, signal: makeAbortSignalShutdown(t) });

  await smallScreener({ group: 'us', interval: '15m', offset: '0', asOf: at });
  await smallScreener({ group: 'us', interval: '1h', offset: '0', asOf: at });
  assert.deepEqual(lookbacks, [
    { interval: '15m', spanDays: 12 },
    { interval: '1h', spanDays: 35 },
  ]);
  assert.equal(netCalls.length, 0);
});

test('ranksFile falls back to bundledRanksFile and rejects missing or malformed catalog JSON', async t => {
  const netCalls = forbidNetwork(t);
  const { dir, file: bundled } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T01:00:00Z',
    kr: [{ rank: 1, exchange: 'kr', instrument: '005930', name: 'Samsung' }],
  }, 'bundled.json');

  const missingUserRanks = join(dir, 'does-not-exist.json');
  const fallbackScreener = createScreener(async exchange => ({
    source: exchange,
    bars: [{ time: 100, close: 50000, volume: 100 }],
  }), { ranksFile: missingUserRanks, bundledRanksFile: bundled, signal: makeAbortSignalShutdown(t) });

  const fallbackPage = await fallbackScreener({ group: 'kr', interval: 'D', offset: '0' });
  assert.equal(fallbackPage.rankedAt, '2026-11-26T01:00:00Z');
  assert.equal(fallbackPage.items[0].symbol, '005930');
  assert.equal(fallbackPage.items[0].close, 50000);

  const missingBoth = createScreener(async () => ({ source: 'kr', bars: [] }), {
    ranksFile: missingUserRanks,
    bundledRanksFile: join(dir, 'missing-bundled.json'),
    signal: makeAbortSignalShutdown(t),
  });
  await assert.rejects(() => missingBoth({ group: 'kr' }), { code: 'ENOENT' });

  const { file: corruptFile } = makeTempRanks(t, '{not-valid-json', 'corrupt.json');
  const corruptScreener = createScreener(async () => ({ source: 'kr', bars: [] }), {
    ranksFile: corruptFile,
    signal: makeAbortSignalShutdown(t),
  });
  await assert.rejects(() => corruptScreener({ group: 'kr' }), SyntaxError);
  assert.equal(netCalls.length, 0);
});

test('screenValues and screenPage handle null, undefined, NaN, missing closes, and zero last volume', async t => {
  const netCalls = forbidNetwork(t);
  const bucket = 10000;

  // 1. Last bar missing/undefined close with >= 15 completed bars -> rsi null, 'RSI 계산 불가'
  const undefLast = makeBars({
    count: 21,
    endTime: bucket - 60,
    step: 60,
    closeAt: i => (i === 20 ? undefined : 100 + i),
  });
  const undefRes = screenValues(undefLast, bucket);
  assert.equal(undefRes.close, undefined);
  assert.equal(undefRes.rsi, null);
  assert.equal(undefRes.relativeVolume, 1);
  assert.equal(undefRes.detail, '확정 21봉 · RSI 계산 불가');

  // 2. Last bar missing `close` property altogether with < 15 completed bars -> 'RSI에 15봉 필요'
  const shortMissingClose = Array.from({ length: 5 }, (_, i) => ({
    time: bucket - (5 - i) * 60,
    volume: 10,
  }));
  const shortRes = screenValues(shortMissingClose, bucket);
  assert.equal(shortRes.close, undefined);
  assert.equal(shortRes.rsi, null);
  assert.equal(shortRes.relativeVolume, null);
  assert.equal(shortRes.detail, '확정 5봉 · RSI에 15봉 필요, 거래량 배수에 21봉 필요');

  // 3. Last bar NaN close -> rsi null, 'RSI 계산 불가'
  const nanLast = makeBars({
    count: 21,
    endTime: bucket - 60,
    step: 60,
    closeAt: i => (i === 20 ? Number.NaN : 100 + i),
  });
  const nanRes = screenValues(nanLast, bucket);
  assert.equal(Number.isNaN(nanRes.close), true);
  assert.equal(nanRes.rsi, null);
  assert.equal(nanRes.detail, '확정 21봉 · RSI 계산 불가');

  // 4. Prior bar immediately before last having undefined close -> finite close, rsi null
  const prevUndef = makeBars({
    count: 21,
    endTime: bucket - 60,
    step: 60,
    closeAt: i => (i === 19 ? undefined : 100 + i),
  });
  const prevUndefRes = screenValues(prevUndef, bucket);
  assert.equal(prevUndefRes.close, 120);
  assert.equal(prevUndefRes.rsi, null);
  assert.equal(prevUndefRes.detail, '확정 21봉 · RSI 계산 불가');

  // 5. Last bar null close -> close remains null and finite RSI is returned without error
  const nullLast = makeBars({
    count: 21,
    endTime: bucket - 60,
    step: 60,
    closeAt: i => (i === 20 ? null : 100 + i),
  });
  const nullRes = screenValues(nullLast, bucket);
  assert.equal(nullRes.close, null);
  assert.equal(Number.isFinite(nullRes.rsi), true);
  assert.equal(nullRes.relativeVolume, 1);
  assert.equal('detail' in nullRes, false);

  // 6. Zero last volume with positive 20-bar average -> relativeVolume 0 (valid, no detail)
  const zeroLastVol = makeBars({
    count: 21,
    endTime: bucket - 60,
    step: 60,
    volumeAt: i => (i === 20 ? 0 : 25),
  });
  const zeroVolRes = screenValues(zeroLastVol, bucket);
  assert.equal(zeroVolRes.relativeVolume, 0);
  assert.equal('detail' in zeroVolRes, false);

  // Verify end-to-end through screenPage alongside a symbol with only forming bars.
  const baseMs = Date.UTC(2026, 10, 26, 12, 5, 0);
  t.mock.method(Date, 'now', () => baseMs);
  const at = Math.floor(baseMs / 1000);
  const cutoff = screenCutoff('crypto', '15m', at);
  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    crypto: [
      { rank: 1, exchange: 'crypto', instrument: 'UNDEFUSDT', name: 'UndefClose' },
      { rank: 2, exchange: 'crypto', instrument: 'NULLUSDT', name: 'NullClose' },
      { rank: 3, exchange: 'crypto', instrument: 'FORMUSDT', name: 'FormingOnly' },
    ],
  });

  const screenPage = createScreener(async (_ex, symbol) => {
    if (symbol === 'UNDEFUSDT') {
      return {
        source: 'crypto',
        bars: makeBars({ count: 21, endTime: cutoff - 900, step: 900, closeAt: i => (i === 20 ? undefined : 50 + i) }),
      };
    }
    if (symbol === 'NULLUSDT') {
      return {
        source: 'crypto',
        bars: makeBars({ count: 21, endTime: cutoff - 900, step: 900, closeAt: i => (i === 20 ? null : 50 + i) }),
      };
    }
    return {
      source: 'crypto',
      bars: [{ time: cutoff, close: 100, volume: 10 }],
    };
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  const page = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: at });
  assert.equal(page.items[0].rsi, null);
  assert.equal(page.items[0].detail, '확정 21봉 · RSI 계산 불가');
  assert.equal(page.items[1].close, null);
  assert.equal(Number.isFinite(page.items[1].rsi), true);
  assert.equal(page.items[2].error, '완료된 봉 없음');
  assert.equal(netCalls.length, 0);
});

test('cache reuses within bucket/TTL and invalidates on interval switch, bucket rollover, 120s success TTL, and 15s error TTL', async t => {
  const netCalls = forbidNetwork(t);
  let nowMs = Date.UTC(2026, 10, 26, 12, 5, 0);
  t.mock.method(Date, 'now', () => nowMs);

  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    crypto: [
      { rank: 1, exchange: 'crypto', instrument: 'BTCUSDT', name: 'Bitcoin' },
      { rank: 2, exchange: 'crypto', instrument: 'ETHUSDT', name: 'Ethereum' },
    ],
  });

  const callCounts = new Map();
  let ethShouldFail = true;
  let btcClose = 100;
  const screenPage = createScreener(async (_ex, symbol, interval, _from, to) => {
    const k = `${symbol}:${interval}`;
    callCounts.set(k, (callCounts.get(k) ?? 0) + 1);
    if (symbol === 'ETHUSDT' && ethShouldFail) {
      throw new Error('temporary failure');
    }
    return {
      source: 'crypto',
      bars: [{ time: to - 3600, close: symbol === 'BTCUSDT' ? btcClose : 200, volume: 50 }],
    };
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  const at0 = Math.floor(nowMs / 1000);
  const p1 = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: at0 });
  assert.equal(p1.items[0].close, 100);
  assert.equal(p1.items[1].error, 'temporary failure');
  assert.equal(callCounts.get('BTCUSDT:15m'), 1);
  assert.equal(callCounts.get('ETHUSDT:15m'), 1);

  // Within 15s (e.g. +14_999ms) and same 15m bucket: both success and error are served from cache.
  nowMs += 14_999;
  btcClose = 111;
  ethShouldFail = false;
  const p2 = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: at0 });
  assert.equal(p2.items[0].close, 100);
  assert.equal(p2.items[0].checkedAt, p1.items[0].checkedAt);
  assert.equal(p2.items[1].error, 'temporary failure');
  assert.equal(callCounts.get('BTCUSDT:15m'), 1);
  assert.equal(callCounts.get('ETHUSDT:15m'), 1);

  // At +15_000ms (still same 15m bucket): error TTL expired -> ETH retried and succeeds; BTC success still cached.
  nowMs += 1;
  const p3 = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: at0 });
  assert.equal(p3.items[0].close, 100);
  assert.equal(p3.items[1].close, 200);
  assert.equal(callCounts.get('BTCUSDT:15m'), 1);
  assert.equal(callCounts.get('ETHUSDT:15m'), 2);

  // At +120_000ms from p1 (within same 15m bucket 12:00..12:15): BTC success TTL expired -> re-fetches 111.
  nowMs += 105_000; // total +120_000ms from start (12:07:00)
  const p4 = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: Math.floor(nowMs / 1000) });
  assert.equal(p4.items[0].close, 111);
  assert.equal(callCounts.get('BTCUSDT:15m'), 2);

  // Different interval uses separate cache key even at same timestamp.
  await screenPage({ group: 'crypto', interval: '1h', offset: '0', asOf: Math.floor(nowMs / 1000) });
  assert.equal(callCounts.get('BTCUSDT:1h'), 1);

  // Crossing 15m bucket boundary (12:15:00) invalidates cache even 1s after a fresh fetch!
  nowMs = Date.UTC(2026, 10, 26, 12, 14, 59);
  btcClose = 222;
  const beforeBoundary = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: Math.floor(nowMs / 1000) });
  assert.equal(beforeBoundary.items[0].close, 222);
  assert.equal(callCounts.get('BTCUSDT:15m'), 3);

  nowMs += 1000; // 12:15:00 -> new 15m bucket
  btcClose = 333;
  const afterBoundary = await screenPage({ group: 'crypto', interval: '15m', offset: '0', asOf: Math.floor(nowMs / 1000) });
  assert.equal(afterBoundary.items[0].close, 333);
  assert.equal(callCounts.get('BTCUSDT:15m'), 4);
  assert.equal(netCalls.length, 0);
});

test('AbortSignal pre-abort, mid-scan single-caller abort, queued cancellation, and cache eviction', async t => {
  const netCalls = forbidNetwork(t);
  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    kr: Array.from({ length: 6 }, (_, i) => ({
      rank: i + 1,
      exchange: 'kr',
      instrument: `00000${i + 1}`,
      name: `KR${i + 1}`,
    })),
  });

  const started = [];
  const abortedTaskSignals = [];
  let allowFinish = false;
  const pendingResolvers = [];

  const screenPage = createScreener((exchange, symbol, _interval, _from, _to, { signal }) => {
    started.push(symbol);
    if (allowFinish) {
      return Promise.resolve({ source: exchange, bars: [{ time: 100, close: 77, volume: 10 }] });
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        abortedTaskSignals.push(symbol);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pendingResolvers.push(() => {
        signal.removeEventListener('abort', onAbort);
        resolve({ source: exchange, bars: [{ time: 100, close: 55, volume: 10 }] });
      });
    });
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  // 1. Pre-aborted caller signal with custom AbortError reason
  const preController = new AbortController();
  const customAbort = Object.assign(new Error('caller cancelled early'), { name: 'AbortError' });
  preController.abort(customAbort);
  await assert.rejects(
    () => screenPage({ group: 'kr', interval: 'D', offset: '0' }, { signal: preController.signal }),
    err => err === customAbort,
  );
  assert.equal(started.length, 0);

  // 2. Mid-scan abort: 3 lanes active, 3 queued; queued symbols never invoke loadCandles.
  const scanController = new AbortController();
  const scanPromise = screenPage({ group: 'kr', interval: 'D', offset: '0' }, { signal: scanController.signal });

  // Wait for the 3 lanes to start loadCandles.
  while (started.length < 3) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(started.length, 3);

  scanController.abort();
  await assert.rejects(() => scanPromise, err => err?.name === 'AbortError');
  assert.deepEqual(abortedTaskSignals.sort(), ['000001', '000002', '000003']);

  // Give lanes a chance to drain queued items; queued 000004..000006 must NOT call loadCandles.
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(started.length, 3);

  // 3. Evicted cache entries allow a fresh scan to run and succeed.
  allowFinish = true;
  const fresh = await screenPage({ group: 'kr', interval: 'D', offset: '0' });
  assert.equal(fresh.items.length, 6);
  assert.equal(fresh.items.every(item => item.close === 77), true);
  assert.equal(started.length, 9);
  assert.equal(netCalls.length, 0);
});

test('shared pending entry keeps running when one caller aborts, while shutdownSignal aborts all waiters and tasks', async t => {
  const netCalls = forbidNetwork(t);
  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    us: [{ rank: 1, exchange: 'us', instrument: 'AAPL', name: 'Apple' }],
  });

  const shutdownController = new AbortController();
  t.after(() => shutdownController.abort());

  let taskSignalRef = null;
  let resolveLoad;
  let callCount = 0;

  const screenPage = createScreener((_ex, _sym, _int, _from, _to, { signal }) => {
    callCount += 1;
    taskSignalRef = signal;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      resolveLoad = resolve;
    });
  }, { ranksFile: file, signal: shutdownController.signal });

  const controllerA = new AbortController();
  const controllerB = new AbortController();
  const promiseA = screenPage({ group: 'us', interval: 'D', offset: '0' }, { signal: controllerA.signal });
  const promiseB = screenPage({ group: 'us', interval: 'D', offset: '0' }, { signal: controllerB.signal });
  // Prevent unhandled rejection if an assertion fails before promiseB is awaited.
  promiseB.catch(() => {});

  while (!resolveLoad) {
    await new Promise(resolve => setImmediate(resolve));
  }
  // Allow both concurrent screenPage calls to finish readFile() and register as waiters on the shared cache entry.
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(callCount, 1);

  // Aborting caller A must reject A only, keeping taskSignal active for caller B.
  controllerA.abort();
  await assert.rejects(() => promiseA, err => err?.name === 'AbortError');
  assert.equal(taskSignalRef.aborted, false);

  resolveLoad({ source: 'us', bars: [{ time: 100, close: 199, volume: 20 }] });
  const resultB = await promiseB;
  assert.equal(resultB.items[0].close, 199);

  // Now verify shutdownSignal aborts an in-flight scan with no caller signal and blocks subsequent calls.
  resolveLoad = null;
  const { file: file2 } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    us: [{ rank: 1, exchange: 'us', instrument: 'MSFT', name: 'Microsoft' }],
  });
  const shutdownScreener = createScreener((_ex, _sym, _int, _from, _to, { signal }) => new Promise((resolve, reject) => {
    taskSignalRef = signal;
    resolveLoad = resolve;
    signal.addEventListener('abort', () => reject(new DOMException('Shutdown abort', 'AbortError')), { once: true });
  }), { ranksFile: file2, signal: shutdownController.signal });

  const inflight = shutdownScreener({ group: 'us', interval: 'D', offset: '0' });
  while (!resolveLoad) {
    await new Promise(resolve => setImmediate(resolve));
  }
  shutdownController.abort();
  await assert.rejects(() => inflight, err => err?.name === 'AbortError');
  assert.equal(taskSignalRef.aborted, true);

  await assert.rejects(
    () => shutdownScreener({ group: 'us', interval: 'D', offset: '0' }),
    err => err?.name === 'AbortError',
  );
  assert.equal(netCalls.length, 0);
});

test('non-abort errors isolate per symbol with fallback message, while abort-coded errors propagate without caching', async t => {
  const netCalls = forbidNetwork(t);
  const { file } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    us: [
      { rank: 1, exchange: 'us', instrument: 'AAPL', name: 'Apple' },
      { rank: 2, exchange: 'us', instrument: 'NVDA', name: 'Nvidia' },
      { rank: 3, exchange: 'us', instrument: 'ABORTME', name: 'AbortCase' },
    ],
  });

  let mode = 'non-abort';
  let abortCalls = 0;
  const screenPage = createScreener(async (exchange, symbol) => {
    if (symbol === 'AAPL') throw new Error('');
    if (symbol === 'NVDA') return { source: exchange, bars: [{ time: 100, close: 150, volume: 10 }] };
    if (symbol === 'ABORTME') {
      abortCalls += 1;
      if (mode === 'abort-code') {
        throw Object.assign(new Error('cancelled by provider'), { code: 'ABORT_ERR' });
      }
      return { source: exchange, bars: [{ time: 100, close: 300, volume: 10 }] };
    }
    return { source: exchange, bars: [] };
  }, { ranksFile: file, signal: makeAbortSignalShutdown(t) });

  const okPage = await screenPage({ group: 'us', interval: 'D', offset: '0' });
  assert.equal(okPage.items[0].error, '시세 조회 실패');
  assert.equal(okPage.items[1].close, 150);
  assert.equal(okPage.items[2].close, 300);

  // Fresh screener where ABORTME throws an ABORT_ERR code: entire page rejects and does not cache ABORTME.
  mode = 'abort-code';
  abortCalls = 0;
  const { file: abortFile } = makeTempRanks(t, {
    fetchedAt: '2026-11-26T12:00:00Z',
    us: [{ rank: 1, exchange: 'us', instrument: 'ABORTME', name: 'AbortCase' }],
  });
  const abortScreener = createScreener(async (exchange) => {
    abortCalls += 1;
    if (mode === 'abort-code') {
      throw Object.assign(new Error('aborted downstream'), { code: 'ABORT_ERR' });
    }
    return { source: exchange, bars: [{ time: 100, close: 320, volume: 10 }] };
  }, { ranksFile: abortFile, signal: makeAbortSignalShutdown(t) });

  await assert.rejects(() => abortScreener({ group: 'us', interval: 'D', offset: '0' }), { code: 'ABORT_ERR' });
  mode = 'ok';
  const recovered = await abortScreener({ group: 'us', interval: 'D', offset: '0' });
  assert.equal(abortCalls, 2);
  assert.equal(recovered.items[0].close, 320);
  assert.equal(netCalls.length, 0);
});
