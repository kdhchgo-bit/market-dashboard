import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import {
  catalog,
  clearCatalogShutdownSignal,
  request,
  searchAll,
  searchSymbols,
  setCatalogShutdownSignal,
} from '../feeds/catalog.mjs';
import { createScreener } from '../feeds/screener.mjs';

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

function createCatalogFetchMock(onCall) {
  return async (url, init) => {
    const href = String(url);
    onCall?.(href, init);
    if (href.includes('kospi_code.mst.zip')) {
      const zip = makeKrZip('kospi_code.mst', [
        makeMstLine('005930', 'KR7005930003', 'SAMSUNG ELEC', 'ST'),
        makeMstLine('Q500001', 'KR7500001001', 'TEST ETN', 'EN'),
      ]);
      return new Response(zip, { status: 200 });
    }
    if (href.includes('kosdaq_code.mst.zip')) {
      const zip = makeKrZip('kosdaq_code.mst', [
        makeMstLine('035720', 'KR7035720002', 'KAKAO', 'ST'),
      ]);
      return new Response(zip, { status: 200 });
    }
    if (href.includes('konex_code.mst.zip')) {
      const zip = makeKrZip('konex_code.mst', []);
      return new Response(zip, { status: 200 });
    }
    if (href.includes('nasdaqtraded.txt')) {
      const text = [
        'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue',
        'Y|AAPL|Apple Inc.|Q||N|100|N',
        'Y|IBM|IBM Corp.|N||N|100|N',
        'Y|SPY|SPDR S&P 500|P||Y|100|N',
        'Y|TEST|Test Symbol|Q||N|100|Y',
        'N|SKIP|Not Traded|Q||N|100|N',
      ].join('\n');
      return new Response(text, { status: 200 });
    }
    if (href.includes('api.upbit.com/v1/market/all')) {
      return Response.json([
        { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
        { market: 'KRW-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
      ]);
    }
    if (href.includes('api.binance.com/api/v3/exchangeInfo')) {
      return Response.json({
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            isSpotTradingAllowed: true,
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.01' },
              { filterType: 'LOT_SIZE', stepSize: '0.0001' },
            ],
          },
        ],
      });
    }
    if (href.includes('fapi.binance.com/fapi/v1/exchangeInfo')) {
      return Response.json({
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.1' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
        ],
      });
    }
    throw new Error('Unexpected fetch URL in offline test: ' + href);
  };
}

test('catalog.mjs request() composes caller AbortSignal with 10s timeout and enforces signal guards', async t => {
  const seenSignals = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    seenSignals.push(init.signal);
    return Response.json({ ok: true });
  });

  // Without caller signal: still attaches timeout AbortSignal
  await request('https://api.binance.com/api/v3/ping');
  assert.equal(seenSignals.length, 1);
  assert.ok(seenSignals[0] instanceof AbortSignal);
  assert.equal(seenSignals[0].aborted, false);

  // With caller signal: composes caller signal + timeout signal instead of forwarding raw signal
  const caller = new AbortController();
  await request('https://api.binance.com/api/v3/ping', { signal: caller.signal });
  assert.equal(seenSignals.length, 2);
  assert.notEqual(seenSignals[1], caller.signal);
  assert.equal(seenSignals[1].aborted, false);
  caller.abort();
  assert.equal(seenSignals[1].aborted, true);

  // Pre-aborted signals reject immediately without issuing fetch
  const fetchCountBeforePreAborted = seenSignals.length;
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(catalog('upbit', { signal: preAborted.signal }), err => err.name === 'AbortError');
  await assert.rejects(searchSymbols('upbit', 'BTC', { signal: preAborted.signal }), err => err.name === 'AbortError');
  await assert.rejects(searchAll('upbit', 'BTC', { signal: preAborted.signal }), err => err.name === 'AbortError');
  assert.equal(seenSignals.length, fetchCountBeforePreAborted);
});

test('catalog.mjs isolates shared in-flight cancellation across concurrent callers and handles shutdown signal', async t => {
  let fetchHandler;
  t.mock.method(globalThis, 'fetch', (...args) => fetchHandler(...args));

  // Shared in-flight isolation on 'upbit'
  let resolveUpbit;
  let upbitCalls = 0;
  let upbitFetchSignal;
  fetchHandler = (_url, init) => {
    upbitCalls += 1;
    upbitFetchSignal = init.signal;
    return new Promise(resolve => {
      resolveUpbit = () => resolve(Response.json([
        { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
      ]));
    });
  };

  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = catalog('upbit', { signal: c1.signal });
  const p2 = catalog('upbit', { signal: c2.signal });

  c1.abort();
  await assert.rejects(p1, err => err.name === 'AbortError');
  assert.equal(upbitCalls, 1);
  assert.equal(upbitFetchSignal.aborted, false);

  resolveUpbit();
  const upbitRows = await p2;
  assert.equal(upbitRows[0].symbol, 'KRW-BTC');

  // Shutdown signal aborts in-flight catalog load and does not poison subsequent loads once cleared
  const shutdown = new AbortController();
  setCatalogShutdownSignal(shutdown.signal);
  t.after(() => clearCatalogShutdownSignal(shutdown.signal));

  let cryptoCalls = 0;
  let cryptoFetchSignal;
  fetchHandler = (_url, init) => {
    cryptoCalls += 1;
    cryptoFetchSignal = init.signal;
    if (cryptoCalls === 1) {
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        }, { once: true });
      });
    }
    return Response.json({
      symbols: [
        {
          symbol: 'BTCUSDT',
          status: 'TRADING',
          baseAsset: 'BTC',
          quoteAsset: 'USDT',
          filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.1' },
            { filterType: 'LOT_SIZE', stepSize: '0.001' },
          ],
        },
      ],
    });
  };

  const pCryptoAborted = catalog('crypto');
  shutdown.abort();
  await assert.rejects(pCryptoAborted, err => err.name === 'AbortError');
  assert.equal(cryptoFetchSignal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));

  clearCatalogShutdownSignal(shutdown.signal);
  const cryptoRows = await catalog('crypto');
  assert.equal(cryptoCalls, 2);
  assert.equal(cryptoRows[0].symbol, 'BTCUSDT');
});

test('searchAll parses KRX/US/UPBIT/BINANCE/NASDAQ/NYSE scope prefixes and blocks prototype-chain keys', async t => {
  const requestedUrls = [];
  t.mock.method(globalThis, 'fetch', createCatalogFetchMock(url => requestedUrls.push(url)));

  // KRX: only loads Korean master files and normalizes Q-prefixed ETN symbol
  const krx = await searchAll('us', 'KRX:');
  assert.ok(krx.every(r => r.exchange === 'kr'));
  assert.ok(krx.some(r => r.symbol === '005930'));
  assert.ok(krx.some(r => r.symbol === '500001' && r.assetClass === 'ETN'));
  assert.ok(requestedUrls.every(u => u.includes('dws.co.kr')));

  // Case-insensitive krx: prefix
  const krxLower = await searchAll('us', 'krx:035720');
  assert.deepEqual(krxLower.map(r => r.symbol), ['035720']);

  // US: returns NASDAQ, NYSE, and NYSE Arca listings
  const us = await searchAll('kr', 'US:');
  assert.deepEqual(us.map(r => r.symbol).sort(), ['AAPL', 'IBM', 'SPY']);

  // NASDAQ: excludes NYSE and NYSE Arca
  const nasdaq = await searchAll('kr', 'NASDAQ:');
  assert.deepEqual(nasdaq.map(r => r.symbol), ['AAPL']);
  assert.deepEqual((await searchAll('kr', 'nasdaq:aapl')).map(r => r.symbol), ['AAPL']);

  // NYSE: includes NYSE and NYSE Arca, excludes NASDAQ
  const nyse = await searchAll('kr', 'NYSE:');
  assert.deepEqual(nyse.map(r => r.symbol).sort(), ['IBM', 'SPY']);

  // UPBIT: only returns upbit rows
  const upbitRows = await searchAll('kr', 'UPBIT:BTC');
  assert.ok(upbitRows.length > 0);
  assert.ok(upbitRows.every(r => r.exchange === 'upbit'));
  assert.equal(upbitRows[0].symbol, 'KRW-BTC');

  // BINANCE: returns both crypto (USD-M) and spot rows
  const binanceRows = await searchAll('kr', 'BINANCE:BTC');
  assert.deepEqual(binanceRows.map(r => r.exchange).sort(), ['crypto', 'spot']);

  // Prototype-chain keys must not crash, match Object.prototype properties, or leak anything
  const protoQueries = [
    'toString:',
    'toString:BTC',
    '__proto__:',
    '__proto__:AAPL',
    'constructor:',
    'constructor:005930',
    'hasOwnProperty:BTC',
    'valueOf:',
    ':',
  ];
  for (const query of protoQueries) {
    const out = await searchAll('kr', query);
    assert.deepEqual(out, [], `expected empty result without prototype leak for ${query}`);
  }
  assert.equal(Object.hasOwn(Object.prototype, 'KRX'), false);
});

test('createScreener reads bundled data/market-cap.json cleanly when injected via path', async t => {
  const bundledRanksFile = fileURLToPath(new URL('../data/market-cap.json', import.meta.url));
  const missingRanksFile = join(tmpdir(), 'nonexistent-market-cap-' + process.pid + '.json');

  const bars = Array.from({ length: 30 }, (_, i) => ({
    time: i * 86400,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 100 + i,
    volume: 1000,
  }));

  const shutdown = new AbortController();
  t.after(() => shutdown.abort());

  // Fallback to injected bundledRanksFile when ranksFile does not exist
  const screenFromBundled = createScreener(
    async exchange => ({ source: exchange, bars }),
    { ranksFile: missingRanksFile, bundledRanksFile, signal: shutdown.signal },
  );

  for (const group of ['kr', 'us', 'crypto']) {
    const page = await screenFromBundled({ group, interval: 'D', offset: '0' });
    assert.ok(typeof page.rankedAt === 'string' && !Number.isNaN(Date.parse(page.rankedAt)));
    assert.equal(page.total, 100);
    assert.ok(page.withinTop100 > 0);
    assert.equal(page.items.length, 6);
    assert.equal(page.next, 6);
    for (const item of page.items) {
      assert.equal(typeof item.rank, 'number');
      assert.equal(typeof item.exchange, 'string');
      assert.equal(typeof item.symbol, 'string');
      assert.equal(typeof item.name, 'string');
      assert.equal(item.error, undefined);
      assert.equal(typeof item.close, 'number');
    }
  }

  // Direct ranksFile injection with bundled data/market-cap.json
  const screenFromDirect = createScreener(
    async exchange => ({ source: exchange, bars }),
    { ranksFile: bundledRanksFile, signal: shutdown.signal },
  );
  const directKr = await screenFromDirect({ group: 'kr', interval: 'D', offset: '0' });
  assert.equal(directKr.items[0].symbol, '005930');
  assert.equal(directKr.items[0].rank, 1);
});
