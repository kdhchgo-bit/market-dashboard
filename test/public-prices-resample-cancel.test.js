import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { json, request } from '../feeds/catalog.mjs';
import { aggregate, cryptoBars, publicBook, resample, stockBars } from '../feeds/public-prices.mjs';
import { timeframe } from '../src/markets.js';

const ts = iso => Date.parse(iso) / 1000;

function makeMstLine(rawCode, isin, name, group = 'ST') {
  const buf = Buffer.alloc(63, 0x20);
  buf.write(rawCode.slice(0, 9), 0, 'ascii');
  buf.write(isin.slice(0, 12), 9, 'ascii');
  buf.write(name, 21, 40, 'latin1');
  buf.write(group.slice(0, 2), 61, 'ascii');
  return buf;
}

function makeKrZip(fileName, lines) {
  const payload = Buffer.concat(lines.map(line => Buffer.concat([line, Buffer.from([10])])));
  return new Uint8Array(zipSync({ [fileName]: new Uint8Array(payload) }));
}

function serveKrMasterZip(href) {
  if (href.includes('kospi_code.mst.zip')) {
    return new Response(makeKrZip('kospi_code.mst', [
      makeMstLine('005930', 'KR7005930003', 'SAMSUNG ELEC', 'ST'),
    ]), { status: 200 });
  }
  if (href.includes('kosdaq_code.mst.zip')) {
    return new Response(makeKrZip('kosdaq_code.mst', [
      makeMstLine('035720', 'KR7035720002', 'KAKAO', 'ST'),
    ]), { status: 200 });
  }
  if (href.includes('konex_code.mst.zip')) {
    return new Response(makeKrZip('konex_code.mst', [
      makeMstLine('099999', 'KR7099999000', 'KONEX TEST', 'ST'),
    ]), { status: 200 });
  }
  return null;
}

function createAbortAwarePendingFetch(onCall) {
  return (url, init) => new Promise((_resolve, reject) => {
    onCall?.(String(url), init);
    const signal = init?.signal;
    const rejectAbort = () => {
      const reason = signal?.reason;
      reject(reason instanceof Error && reason.name === 'AbortError'
        ? reason
        : new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (signal?.aborted) {
      rejectAbort();
      return;
    }
    signal?.addEventListener('abort', rejectAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// 1. aggregate & resample edge cases
// ---------------------------------------------------------------------------

test('aggregate aligns buckets, preserves undefined volume when any bar lacks volume, and avoids mutating inputs', () => {
  const bars = [
    { time: 300, open: 100, high: 105, low: 98, close: 102, volume: 0 },
    { time: 360, open: 102, high: 108, low: 101, close: 106, volume: 25 },
    { time: 600, open: 106, high: 110, low: 104, close: 109, volume: 40 },
    { time: 720, open: 109, high: 112, low: 107, close: 111, volume: undefined },
    { time: 840, open: 111, high: 113, low: 110, close: 112, volume: 90 },
    { time: 900, open: 112, high: 115, low: 111, close: 114, volume: null },
    { time: 960, open: 114, high: 116, low: 112, close: 115, volume: 50 },
    { time: 1200, open: 115, high: 117, low: 114, close: 116 },
  ];
  const snapshot = structuredClone(bars);

  const out = aggregate(bars, 300);
  assert.deepEqual(bars, snapshot);
  assert.equal(out.length, 4);

  // Finite 0 + 25 -> 25
  assert.deepEqual(out[0], { time: 300, open: 100, high: 108, low: 98, close: 106, volume: 25 });
  // Once undefined appears in a bucket, later bars in the same bucket keep volume undefined
  assert.deepEqual(out[1], { time: 600, open: 106, high: 113, low: 104, close: 112, volume: undefined });
  assert.equal(Object.hasOwn(out[1], 'volume'), true);
  // Leading null volume followed by numeric volume also collapses to undefined
  assert.deepEqual(out[2], { time: 900, open: 112, high: 116, low: 111, close: 115, volume: undefined });
  // Single bar missing volume property stays undefined
  assert.equal(out[3].time, 1200);
  assert.equal(out[3].volume, undefined);

  // Custom startOf alignment function overrides default Math.floor division
  const custom = aggregate(
    [
      { time: 100, open: 1, high: 3, low: 1, close: 2, volume: 5 },
      { time: 150, open: 2, high: 4, low: 0, close: 3, volume: 7 },
      { time: 200, open: 3, high: 5, low: 2, close: 4, volume: undefined },
    ],
    100,
    t => (t < 180 ? 100 : 200),
  );
  assert.deepEqual(custom, [
    { time: 100, open: 1, high: 4, low: 0, close: 3, volume: 12 },
    { time: 200, open: 3, high: 5, low: 2, close: 4, volume: undefined },
  ]);
});

test('resample aligns 5m and 1h boundaries across crypto, kr, and us (including DST)', () => {
  // 5m & 1h on crypto (UTC aligned)
  const cryptoInput = [
    { time: ts('2026-11-25T00:00:00Z'), open: 10, high: 12, low: 9, close: 11, volume: 1 },
    { time: ts('2026-11-25T00:04:00Z'), open: 11, high: 13, low: 10, close: 12, volume: 2 },
    { time: ts('2026-11-25T00:05:00Z'), open: 12, high: 14, low: 11, close: 13, volume: undefined },
    { time: ts('2026-11-25T00:59:00Z'), open: 13, high: 15, low: 12, close: 14, volume: 4 },
    { time: ts('2026-11-25T01:00:00Z'), open: 14, high: 16, low: 13, close: 15, volume: 5 },
  ];
  assert.deepEqual(
    resample(cryptoInput, timeframe('5m'), 'crypto', ts('2026-11-25T00:00:00Z'), ts('2026-11-25T01:00:00Z')),
    [
      { time: ts('2026-11-25T00:00:00Z'), open: 10, high: 13, low: 9, close: 12, volume: 3 },
      { time: ts('2026-11-25T00:05:00Z'), open: 12, high: 14, low: 11, close: 13, volume: undefined },
      { time: ts('2026-11-25T00:55:00Z'), open: 13, high: 15, low: 12, close: 14, volume: 4 },
      { time: ts('2026-11-25T01:00:00Z'), open: 14, high: 16, low: 13, close: 15, volume: 5 },
    ],
  );
  assert.deepEqual(
    resample(cryptoInput, timeframe('1h'), 'crypto', ts('2026-11-25T00:00:00Z'), ts('2026-11-25T01:00:00Z')),
    [
      { time: ts('2026-11-25T00:00:00Z'), open: 10, high: 15, low: 9, close: 14, volume: undefined },
      { time: ts('2026-11-25T01:00:00Z'), open: 14, high: 16, low: 13, close: 15, volume: 5 },
    ],
  );

  // kr 1h session alignment: 08:00-09:00 KST (23:00Z), 09:00+ KST (00:00Z), 15:00-15:30 KST (06:00Z), 15:30+ KST (06:30Z)
  const krInput = [
    { time: ts('2026-11-24T23:55:00Z'), open: 50, high: 51, low: 49, close: 50, volume: 10 },
    { time: ts('2026-11-25T00:00:00Z'), open: 50, high: 52, low: 50, close: 51, volume: 20 },
    { time: ts('2026-11-25T06:25:00Z'), open: 51, high: 53, low: 51, close: 52, volume: 30 },
    { time: ts('2026-11-25T06:30:00Z'), open: 52, high: 54, low: 52, close: 53, volume: undefined },
  ];
  assert.deepEqual(
    resample(krInput, timeframe('1h'), 'kr', ts('2026-11-24T23:00:00Z'), ts('2026-11-25T07:00:00Z')).map(b => [b.time, b.volume]),
    [
      [ts('2026-11-24T23:00:00Z'), 10],
      [ts('2026-11-25T00:00:00Z'), 20],
      [ts('2026-11-25T06:00:00Z'), 30],
      [ts('2026-11-25T06:30:00Z'), undefined],
    ],
  );

  // us 5m & 1h alignment: EDT (July, UTC-4 -> 09:30 ET = 13:30Z) and EST (Nov, UTC-5 -> 09:30 ET = 14:30Z)
  const usEdtInput = [
    { time: ts('2026-07-15T13:25:00Z'), open: 100, high: 101, low: 99, close: 100, volume: 5 }, // 09:25 EDT (pre-market)
    { time: ts('2026-07-15T13:30:00Z'), open: 100, high: 103, low: 100, close: 102, volume: 10 }, // 09:30 EDT
    { time: ts('2026-07-15T14:25:00Z'), open: 102, high: 104, low: 101, close: 103, volume: 15 }, // 10:25 EDT
    { time: ts('2026-07-15T14:30:00Z'), open: 103, high: 105, low: 102, close: 104, volume: 20 }, // 10:30 EDT
  ];
  assert.deepEqual(
    resample(usEdtInput, timeframe('1h'), 'us', ts('2026-07-15T12:00:00Z'), ts('2026-07-15T15:00:00Z')).map(b => [b.time, b.volume]),
    [
      [ts('2026-07-15T13:00:00Z'), 5],
      [ts('2026-07-15T13:30:00Z'), 25],
      [ts('2026-07-15T14:30:00Z'), 20],
    ],
  );

  const usEstInput = [
    { time: ts('2026-11-25T14:29:00Z'), open: 200, high: 201, low: 199, close: 200, volume: 3 }, // 09:29 EST
    { time: ts('2026-11-25T14:30:00Z'), open: 200, high: 202, low: 200, close: 201, volume: 7 }, // 09:30 EST
    { time: ts('2026-11-25T14:34:00Z'), open: 201, high: 203, low: 201, close: 202, volume: 8 }, // 09:34 EST
  ];
  assert.deepEqual(
    resample(usEstInput, timeframe('5m'), 'us', ts('2026-11-25T14:00:00Z'), ts('2026-11-25T15:00:00Z')).map(b => [b.time, b.volume]),
    [
      [ts('2026-11-25T14:25:00Z'), 3],
      [ts('2026-11-25T14:30:00Z'), 15],
    ],
  );
});

test('resample aligns D, W, M boundaries, preserves undefined volume, and filters [from, to] inclusively', () => {
  // D alignment uses dailyLabel = true (UTC day floor even for kr/us)
  const dailyInput = [
    { time: ts('2026-03-09T23:00:00Z'), open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: ts('2026-03-10T00:00:00Z'), open: 11, high: 13, low: 10, close: 12, volume: 50 },
    { time: ts('2026-03-10T15:00:00Z'), open: 12, high: 14, low: 11, close: 13, volume: undefined },
    { time: ts('2026-03-11T00:00:00Z'), open: 13, high: 15, low: 12, close: 14, volume: 75 },
  ];
  assert.deepEqual(
    resample(dailyInput, timeframe('D'), 'kr', ts('2026-03-10T00:00:00Z'), ts('2026-03-11T00:00:00Z')),
    [
      { time: ts('2026-03-10T00:00:00Z'), open: 11, high: 14, low: 10, close: 13, volume: undefined },
      { time: ts('2026-03-11T00:00:00Z'), open: 13, high: 15, low: 12, close: 14, volume: 75 },
    ],
  );

  // W alignment: Monday-anchored weeks (2026-11-23 Mon .. 2026-11-29 Sun, then 2026-11-30 Mon)
  const weeklyInput = [
    { time: ts('2026-11-22T00:00:00Z'), open: 90, high: 95, low: 88, close: 92, volume: 10 }, // Sun -> week of 2026-11-16
    { time: ts('2026-11-23T00:00:00Z'), open: 92, high: 96, low: 91, close: 94, volume: 20 }, // Mon -> week of 2026-11-23
    { time: ts('2026-11-27T00:00:00Z'), open: 94, high: 99, low: 93, close: 97, volume: 30 }, // Fri -> week of 2026-11-23
    { time: ts('2026-11-29T12:00:00Z'), open: 97, high: 98, low: 95, close: 96, volume: 40 }, // Sun -> week of 2026-11-23
    { time: ts('2026-11-30T00:00:00Z'), open: 96, high: 101, low: 95, close: 100, volume: undefined }, // Mon -> week of 2026-11-30
    { time: ts('2026-12-01T00:00:00Z'), open: 100, high: 102, low: 99, close: 101, volume: 50 }, // Tue -> week of 2026-11-30
    { time: ts('2026-12-07T00:00:00Z'), open: 101, high: 104, low: 100, close: 103, volume: 60 }, // Mon -> week of 2026-12-07
  ];
  assert.deepEqual(
    resample(weeklyInput, timeframe('W'), 'us', ts('2026-11-23T00:00:00Z'), ts('2026-11-30T00:00:00Z')),
    [
      { time: ts('2026-11-23T00:00:00Z'), open: 92, high: 99, low: 91, close: 96, volume: 90 },
      { time: ts('2026-11-30T00:00:00Z'), open: 96, high: 102, low: 95, close: 101, volume: undefined },
    ],
  );

  // M alignment: leap-year Feb (2024-02-29), non-leap Feb (2026-02-28), and Dec->Jan year rollover
  const monthlyInput = [
    { time: ts('2024-02-01T00:00:00Z'), open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: ts('2024-02-29T00:00:00Z'), open: 11, high: 14, low: 10, close: 13, volume: 200 },
    { time: ts('2026-02-02T00:00:00Z'), open: 20, high: 22, low: 19, close: 21, volume: 300 },
    { time: ts('2026-02-28T00:00:00Z'), open: 21, high: 25, low: 20, close: 24, volume: null },
    { time: ts('2026-12-15T00:00:00Z'), open: 30, high: 35, low: 29, close: 34, volume: 400 },
    { time: ts('2026-12-31T23:00:00Z'), open: 34, high: 36, low: 33, close: 35, volume: 500 },
    { time: ts('2027-01-01T00:00:00Z'), open: 35, high: 38, low: 34, close: 37, volume: 600 },
  ];
  assert.deepEqual(
    resample(monthlyInput, timeframe('M'), 'crypto', ts('2024-02-01T00:00:00Z'), ts('2026-12-01T00:00:00Z')),
    [
      { time: ts('2024-02-01T00:00:00Z'), open: 10, high: 14, low: 9, close: 13, volume: 300 },
      { time: ts('2026-02-01T00:00:00Z'), open: 20, high: 25, low: 19, close: 24, volume: undefined },
      { time: ts('2026-12-01T00:00:00Z'), open: 30, high: 36, low: 29, close: 35, volume: 900 },
    ],
  );

  // [from, to] filtering checks bucket start, not raw constituent bar time
  const boundaryInput = [
    { time: ts('2026-11-25T10:03:00Z'), open: 1, high: 2, low: 1, close: 2, volume: 10 }, // bucket 10:00
    { time: ts('2026-11-25T10:05:00Z'), open: 2, high: 3, low: 2, close: 3, volume: 20 }, // bucket 10:05
    { time: ts('2026-11-25T10:10:00Z'), open: 3, high: 4, low: 3, close: 4, volume: 30 }, // bucket 10:10
    { time: ts('2026-11-25T10:15:00Z'), open: 4, high: 5, low: 4, close: 5, volume: 40 }, // bucket 10:15
  ];
  assert.deepEqual(
    resample(boundaryInput, timeframe('5m'), 'crypto', ts('2026-11-25T10:01:00Z'), ts('2026-11-25T10:10:00Z')).map(b => b.time),
    [ts('2026-11-25T10:05:00Z'), ts('2026-11-25T10:10:00Z')],
  );
  assert.deepEqual(
    resample(boundaryInput, timeframe('5m'), 'crypto', ts('2026-11-25T10:15:00Z'), ts('2026-11-25T10:00:00Z')),
    [],
  );
});

// ---------------------------------------------------------------------------
// 2. stockBars (kr & us fallback chains): mid-fallback AbortSignal propagation
// ---------------------------------------------------------------------------

test('stockBars(kr): AbortSignal propagates AbortError immediately across every stage of Npay -> Yahoo fallback', async t => {
  const from = ts('2026-11-25T00:00:00Z');
  const to = ts('2026-11-26T23:59:59Z');

  // Stage 0: pre-aborted signal makes zero fetches
  let preAbortedCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    preAbortedCalls += 1;
    return Response.json([]);
  });
  const preAc = new AbortController();
  preAc.abort();
  await assert.rejects(
    stockBars('kr', '005930', 'D', from, to, { signal: preAc.signal }),
    err => err.name === 'AbortError',
  );
  assert.equal(preAbortedCalls, 0);

  // Stage 1: abort mid-flight on primary Npay source -> must NOT fall back to catalog/Yahoo
  const stage1Ac = new AbortController();
  const stage1Hosts = [];
  t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch(href => {
    stage1Hosts.push(new URL(href).hostname);
  }));
  const stage1Promise = stockBars('kr', '005930', 'D', from, to, { signal: stage1Ac.signal });
  stage1Ac.abort();
  await assert.rejects(stage1Promise, err => err.name === 'AbortError');
  assert.deepEqual(stage1Hosts, ['api.stock.naver.com']);

  // Stage 2: Npay fails (HTTP 500), then AbortSignal aborts synchronously before/during non-Abort rejection handling
  // (e.g. primary fetch aborts controller and throws a generic network error) -> must NOT fall through to Yahoo
  const stage2Ac = new AbortController();
  const stage2Hosts = [];
  t.mock.method(globalThis, 'fetch', async url => {
    stage2Hosts.push(new URL(url).hostname);
    stage2Ac.abort();
    throw new TypeError('network interrupted by abort');
  });
  await assert.rejects(
    stockBars('kr', '005930', 'D', from, to, { signal: stage2Ac.signal }),
    err => err instanceof TypeError && /network interrupted/.test(err.message),
  );
  assert.deepEqual(stage2Hosts, ['api.stock.naver.com']);

  // Stage 3: Npay fails (HTTP 500) -> enters Yahoo backup -> abort while yahooKoreaSymbol waits on dws.co.kr master zip
  const stage3Ac = new AbortController();
  const stage3Hosts = [];
  const deferredZipResponses = [];
  t.mock.method(globalThis, 'fetch', url => {
    const href = String(url);
    stage3Hosts.push(new URL(href).hostname);
    if (href.startsWith('https://api.stock.naver.com/')) {
      return Promise.resolve(new Response('naver error', { status: 500 }));
    }
    if (href.includes('new.real.download.dws.co.kr')) {
      return new Promise(resolve => {
        deferredZipResponses.push(() => resolve(serveKrMasterZip(href)));
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const stage3Promise = stockBars('kr', '005930', 'D', from, to, { signal: stage3Ac.signal });
  while (deferredZipResponses.length < 3) {
    await new Promise(resolve => setImmediate(resolve));
  }
  stage3Ac.abort();
  await assert.rejects(stage3Promise, err => err.name === 'AbortError');
  assert.equal(stage3Hosts.includes('query1.finance.yahoo.com'), false);
  for (const finishZip of deferredZipResponses) finishZip();

  // Stage 4: Npay returns empty [] -> enters Yahoo backup -> abort mid-flight on query1.finance.yahoo.com
  // Must propagate AbortError instead of returning the recorded empty Npay result.
  const stage4Ac = new AbortController();
  const stage4Hosts = [];
  const yahooPending = createAbortAwarePendingFetch(href => {
    stage4Hosts.push(new URL(href).hostname);
  });
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return Promise.resolve(zip);
    if (href.startsWith('https://api.stock.naver.com/')) {
      stage4Hosts.push(new URL(href).hostname);
      return Promise.resolve(Response.json([]));
    }
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return yahooPending(url, init);
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const stage4Promise = stockBars('kr', '005930', 'D', from, to, { signal: stage4Ac.signal });
  while (!stage4Hosts.includes('query1.finance.yahoo.com')) {
    await new Promise(resolve => setImmediate(resolve));
  }
  stage4Ac.abort();
  await assert.rejects(stage4Promise, err => err.name === 'AbortError');
  assert.deepEqual(stage4Hosts, ['api.stock.naver.com', 'query1.finance.yahoo.com']);
});

test('stockBars(us): AbortSignal propagates AbortError immediately across Yahoo -> Npay fallback and pagination', async t => {
  const from = ts('2026-11-20T00:00:00Z');
  const to = ts('2026-11-26T23:59:59Z');

  // Stage 0: pre-aborted signal makes zero fetches
  let preAbortedCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    preAbortedCalls += 1;
    return Response.json({});
  });
  const preAc = new AbortController();
  preAc.abort();
  await assert.rejects(
    stockBars('us', 'AAPL', 'D', from, to, { signal: preAc.signal }),
    err => err.name === 'AbortError',
  );
  assert.equal(preAbortedCalls, 0);

  // Stage 1: abort mid-flight on primary Yahoo Finance -> must NOT call ac.stock.naver.com or api.stock.naver.com
  const stage1Ac = new AbortController();
  const stage1Hosts = [];
  t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch(href => {
    stage1Hosts.push(new URL(href).hostname);
  }));
  const stage1Promise = stockBars('us', 'AAPL', 'D', from, to, { signal: stage1Ac.signal });
  stage1Ac.abort();
  await assert.rejects(stage1Promise, err => err.name === 'AbortError');
  assert.deepEqual(stage1Hosts, ['query1.finance.yahoo.com']);

  // Stage 2: Yahoo fails (HTTP 503) -> enters Npay US lookup (ac.stock.naver.com) -> abort during lookup
  const stage2Ac = new AbortController();
  const stage2Hosts = [];
  const acPending = createAbortAwarePendingFetch(href => {
    stage2Hosts.push(new URL(href).hostname);
  });
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      stage2Hosts.push(new URL(href).hostname);
      return Promise.resolve(new Response('yahoo unavailable', { status: 503 }));
    }
    if (href.startsWith('https://ac.stock.naver.com/')) {
      return acPending(url, init);
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const stage2Promise = stockBars('us', 'AAPL', 'D', from, to, { signal: stage2Ac.signal });
  while (!stage2Hosts.includes('ac.stock.naver.com')) {
    await new Promise(resolve => setImmediate(resolve));
  }
  stage2Ac.abort();
  await assert.rejects(stage2Promise, err => err.name === 'AbortError');
  assert.deepEqual(stage2Hosts, ['query1.finance.yahoo.com', 'ac.stock.naver.com']);

  // Stage 3: Yahoo returns empty bars -> Npay lookup succeeds -> abort during Npay US daily chart fetch
  // Must propagate AbortError instead of returning Yahoo empty bars
  const stage3Ac = new AbortController();
  const stage3Hosts = [];
  const naverDailyPending = createAbortAwarePendingFetch(href => {
    stage3Hosts.push(new URL(href).hostname);
  });
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      stage3Hosts.push(new URL(href).hostname);
      return Promise.resolve(Response.json({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } }));
    }
    if (href.startsWith('https://ac.stock.naver.com/')) {
      stage3Hosts.push(new URL(href).hostname);
      return Promise.resolve(Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      }));
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/')) {
      return naverDailyPending(url, init);
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const stage3Promise = stockBars('us', 'AAPL', 'D', from, to, { signal: stage3Ac.signal });
  while (!stage3Hosts.includes('api.stock.naver.com')) {
    await new Promise(resolve => setImmediate(resolve));
  }
  stage3Ac.abort();
  await assert.rejects(stage3Promise, err => err.name === 'AbortError');
  assert.deepEqual(stage3Hosts, ['query1.finance.yahoo.com', 'ac.stock.naver.com', 'api.stock.naver.com']);

  // Stage 4: Yahoo fails -> Npay US intraday 5m pagination -> page 1 succeeds, abort during page 2
  const stage4Ac = new AbortController();
  let naverPageCalls = 0;
  const page2Pending = createAbortAwarePendingFetch();
  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return Promise.resolve(new Response('yahoo error', { status: 500 }));
    }
    if (href.startsWith('https://ac.stock.naver.com/')) {
      return Promise.resolve(Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      }));
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/ITEM/')) {
      naverPageCalls += 1;
      if (naverPageCalls === 1) {
        return Promise.resolve(Response.json({
          candleList: [
            { tradeAt: '2026-11-26T15:00:00Z', openPrice: 230, highPrice: 231, lowPrice: 229, closePrice: 230.5, tradingVolume: 100 },
          ],
        }));
      }
      return page2Pending(url, init);
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const stage4Promise = stockBars('us', 'AAPL', '5m', from, to, { signal: stage4Ac.signal });
  while (naverPageCalls < 2) {
    await new Promise(resolve => setImmediate(resolve));
  }
  stage4Ac.abort();
  await assert.rejects(stage4Promise, err => err.name === 'AbortError');
  assert.equal(naverPageCalls, 2);
});

// ---------------------------------------------------------------------------
// 3. HTTP non-OK errors: clear contextual errors without leaking URL secrets
// ---------------------------------------------------------------------------

test('request and json format HTTP non-OK errors as "<hostname> HTTP <status>" without leaking URL or body secrets', async t => {
  const secretUser = 'secret-user';
  const secretPass = 'super-secret-password-999';
  const secretPathToken = 'PATH_SECRET_TOKEN_XYZ';
  const secretApiKey = 'API_KEY_SECRET_ABC123';
  const secretQueryToken = 'QUERY_TOKEN_SECRET_789';
  const secretBodyText = 'INTERNAL_UPSTREAM_SECRET_TRACEBACK';

  const sensitiveUrl = `https://${secretUser}:${secretPass}@data.secret-host.example/v1/${secretPathToken}/bars?api_key=${secretApiKey}&token=${secretQueryToken}`;

  for (const status of [401, 403, 404, 429, 500, 503]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(secretBodyText, { status }));
    await assert.rejects(
      request(sensitiveUrl),
      err => {
        assert.equal(err.message, `data.secret-host.example HTTP ${status}`);
        const text = `${err.message}\n${err.stack ?? ''}`;
        for (const leak of [secretUser, secretPass, secretPathToken, secretApiKey, secretQueryToken, secretBodyText]) {
          assert.equal(text.includes(leak), false, `unexpected leak: ${leak}`);
        }
        return true;
      },
    );
  }

  t.mock.method(globalThis, 'fetch', async () => new Response(secretBodyText, { status: 403 }));
  await assert.rejects(
    json(sensitiveUrl),
    err => err.message === 'data.secret-host.example HTTP 403',
  );
});

test('stockBars, cryptoBars, and publicBook surface contextual "<hostname> HTTP <status>" errors without query or body leaks', async t => {
  const from = ts('2026-11-25T00:00:00Z');
  const to = ts('2026-11-26T00:00:00Z');

  // stockBars(kr): both Npay (502) and Yahoo (503) fail -> surfaces primary contextual error without query/body leaks
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/')) {
      return new Response('NAVER_SECRET_BODY_LEAK', { status: 502 });
    }
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('YAHOO_SECRET_BODY_LEAK', { status: 503 });
    }
    throw new Error('Unexpected URL: ' + href);
  });
  await assert.rejects(
    stockBars('kr', '005930', 'D', from, to),
    err => {
      assert.equal(err.message, 'api.stock.naver.com HTTP 502');
      assert.equal(err.message.includes('startDateTime'), false);
      assert.equal(err.message.includes('005930'), false);
      assert.equal(err.message.includes('SECRET_BODY_LEAK'), false);
      return true;
    },
  );

  // stockBars(us): Yahoo (429) fails and Npay US lookup (500) fails -> surfaces Yahoo contextual error
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('YAHOO_RATE_LIMIT_SECRET', { status: 429 });
    }
    if (href.startsWith('https://ac.stock.naver.com/')) {
      return new Response('NAVER_AC_SECRET', { status: 500 });
    }
    throw new Error('Unexpected URL: ' + href);
  });
  await assert.rejects(
    stockBars('us', 'AAPL', 'D', from, to),
    err => {
      assert.equal(err.message, 'query1.finance.yahoo.com HTTP 429');
      assert.equal(err.message.includes('period1'), false);
      assert.equal(err.message.includes('AAPL'), false);
      assert.equal(err.message.includes('SECRET'), false);
      return true;
    },
  );

  // cryptoBars & publicBook across venues on HTTP non-OK
  t.mock.method(globalThis, 'fetch', async () => new Response('UPSTREAM_SECRET_DETAIL', { status: 503 }));
  await assert.rejects(
    cryptoBars('upbit', 'KRW-BTC', '1m', from, to),
    err => err.message === 'api.upbit.com HTTP 503' && !err.message.includes('KRW-BTC') && !err.message.includes('UPSTREAM_SECRET_DETAIL'),
  );
  await assert.rejects(
    cryptoBars('spot', 'BTCUSDT', '1m', from, to),
    err => err.message === 'api.binance.com HTTP 503' && !err.message.includes('BTCUSDT') && !err.message.includes('UPSTREAM_SECRET_DETAIL'),
  );
  await assert.rejects(
    cryptoBars('crypto', 'BTCUSDT', '1m', from, to),
    err => err.message === 'fapi.binance.com HTTP 503' && !err.message.includes('endTime') && !err.message.includes('UPSTREAM_SECRET_DETAIL'),
  );
  await assert.rejects(
    publicBook('us', 'AAPL'),
    err => err.message === 'cdn-api.cboe.com HTTP 503' && !err.message.includes('AAPL') && !err.message.includes('UPSTREAM_SECRET_DETAIL'),
  );
  await assert.rejects(
    publicBook('kr', '005930'),
    err => err.message === 'stock.naver.com HTTP 503' && !err.message.includes('depth=10') && !err.message.includes('UPSTREAM_SECRET_DETAIL'),
  );
});
