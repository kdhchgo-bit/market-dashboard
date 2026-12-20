import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { createMarketEngine } from '../market-service.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

function makeUpbitCatalogPayload() {
  const rows = [
    { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin ALPHA' },
    { market: 'KRW-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
  ];
  for (let i = 1; i <= 48; i += 1) {
    const code = String(i).padStart(3, '0');
    rows.push({
      market: `KRW-U${code}`,
      korean_name: `업비트토큰${code}`,
      english_name: `Upbit ALPHA ${code}`,
    });
  }
  return rows;
}

function createOfflineCatalogFetchMock(onCall) {
  return async (url, init) => {
    const href = String(url);
    onCall?.(href, init);

    if (href.includes('kospi_code.mst.zip')) {
      const lines = [
        makeMstLine('005930', 'KR7005930003', 'SAMSUNG ELEC', 'ST'),
        makeMstLine('Q500001', 'KR7500001001', 'TEST ETN', 'EN'),
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        lines.push(makeMstLine(`1000${num}`, `KR71000${num}000`, `KR SHARE ${num}`, 'ST'));
      }
      return new Response(makeKrZip('kospi_code.mst', lines), { status: 200 });
    }

    if (href.includes('kosdaq_code.mst.zip')) {
      return new Response(makeKrZip('kosdaq_code.mst', [
        makeMstLine('035720', 'KR7035720002', 'KAKAO', 'ST'),
        makeMstLine('069500', 'KR7069500007', 'KODEX 200', 'EF'),
      ]), { status: 200 });
    }

    if (href.includes('konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', [
        makeMstLine('200001', 'KR7200001001', 'KONEX CORP', 'ST'),
      ]), { status: 200 });
    }

    if (href.includes('nasdaqtraded.txt')) {
      const lines = [
        'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue',
        'Y|AAPL|Apple Inc. ALPHA|Q||N|100|N',
        'Y|MSFT|Microsoft Corp.|Q||N|100|N',
        'Y|IBM|IBM Corp. ALPHA|N||N|100|N',
        'Y|SPY|SPDR S&P 500|P||Y|100|N',
        'Y|AMX|American Alpha|A||N|100|N',
        'Y|TEST|Test Symbol|Q||N|100|Y',
        'N|SKIP|Not Traded|Q||N|100|N',
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        lines.push(`Y|US${num}|US Equity ${num} ALPHA|Q||N|100|N`);
      }
      return new Response(lines.join('\n'), { status: 200 });
    }

    if (href.includes('api.upbit.com/v1/market/all')) {
      return Response.json(makeUpbitCatalogPayload());
    }

    if (href.includes('api.binance.com/api/v3/exchangeInfo')) {
      const symbols = [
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
        {
          symbol: 'HALTEDUSDT',
          status: 'BREAK',
          isSpotTradingAllowed: true,
          baseAsset: 'HALTED',
          quoteAsset: 'USDT',
          filters: [],
        },
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        symbols.push({
          symbol: `SP${num}USDT`,
          status: 'TRADING',
          isSpotTradingAllowed: true,
          baseAsset: `SP${num}`,
          quoteAsset: 'USDT',
          filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.01' },
            { filterType: 'LOT_SIZE', stepSize: '0.01' },
          ],
        });
      }
      return Response.json({ symbols });
    }

    if (href.includes('fapi.binance.com/fapi/v1/exchangeInfo')) {
      const symbols = [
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
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        symbols.push({
          symbol: `CR${num}USDT`,
          status: 'TRADING',
          baseAsset: `CR${num}`,
          quoteAsset: 'USDT',
          filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.1' },
            { filterType: 'LOT_SIZE', stepSize: '0.001' },
          ],
        });
      }
      return Response.json({ symbols });
    }

    throw new Error(`Unexpected fetch URL in offline test: ${href}`);
  };
}

function createTestEngine(t) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-search-contract-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
  });

  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return engine;
}

// Run before catalog-populating tests so the 'upbit' catalog entry is guaranteed uncached.
test('concurrent caller AbortSignal aborts only that caller without cancelling shared catalog() fetch', async t => {
  const catalogDeferred = createDeferred();
  let fetchCount = 0;
  let fetchSignal;

  t.mock.method(globalThis, 'fetch', (url, init) => {
    const href = String(url);
    if (href.includes('api.upbit.com/v1/market/all')) {
      fetchCount += 1;
      fetchSignal = init?.signal;
      return catalogDeferred.promise;
    }
    throw new Error(`Unexpected fetch URL in concurrency test: ${href}`);
  });

  const engine = createTestEngine(t);

  // Pre-aborted caller signal must fail immediately without triggering fetch.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    engine.call('search.all', { market: 'upbit', q: 'UPBIT:BTC' }, { signal: preAborted.signal }),
    { code: 'ABORTED', status: 499 },
  );
  await assert.rejects(
    engine.call('search.symbols', { market: 'upbit', q: 'BTC' }, { signal: preAborted.signal }),
    { code: 'ABORTED', status: 499 },
  );
  assert.equal(fetchCount, 0);

  const c1 = new AbortController();
  const c2 = new AbortController();
  const c3 = new AbortController();

  const p1 = engine.call('search.all', { market: 'upbit', q: 'UPBIT:BTC' }, { signal: c1.signal });
  const p2 = engine.call('search.all', { market: 'upbit', q: 'UPBIT:ETH' }, { signal: c2.signal });
  const p3 = engine.call('search.symbols', { market: 'upbit', q: 'KRW-U' }, { signal: c3.signal });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCount, 1);
  assert.ok(fetchSignal instanceof AbortSignal);
  assert.equal(fetchSignal.aborted, false);

  let p2Settled = false;
  let p3Settled = false;
  p2.then(() => { p2Settled = true; }, () => { p2Settled = true; });
  p3.then(() => { p3Settled = true; }, () => { p3Settled = true; });

  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED', status: 499 });

  assert.equal(fetchCount, 1);
  assert.equal(fetchSignal.aborted, false);
  assert.equal(p2Settled, false);
  assert.equal(p3Settled, false);

  catalogDeferred.resolve(Response.json(makeUpbitCatalogPayload()));

  const [res2, res3] = await Promise.all([p2, p3]);
  assert.equal(res2.length, 1);
  assert.equal(res2[0].symbol, 'KRW-ETH');
  assert.equal(res2[0].exchange, 'upbit');

  assert.equal(res3.length, 40);
  assert.ok(res3.every(item => item.exchange === 'upbit' && item.symbol.startsWith('KRW-U')));
});

test('search.all returns at most 60 instruments and supports KRX/US/UPBIT/BINANCE/NASDAQ/NYSE scope prefixes', async t => {
  t.mock.method(globalThis, 'fetch', createOfflineCatalogFetchMock());
  const engine = createTestEngine(t);

  // Scope: KRX:
  const krxAll = await engine.call('search.all', { market: 'us', q: 'KRX:' });
  assert.ok(krxAll.length > 0 && krxAll.length <= 60);
  assert.ok(krxAll.every(item => item.exchange === 'kr'));
  assert.ok(krxAll.some(item => item.symbol === '005930'));

  const krxEtn = await engine.call('search.all', { market: 'us', q: 'KRX:500001' });
  assert.equal(krxEtn.length, 1);
  assert.equal(krxEtn[0].symbol, '500001');
  assert.equal(krxEtn[0].assetClass, 'ETN');

  const krxLower = await engine.call('search.all', { market: 'us', q: 'krx:035720' });
  assert.deepEqual(krxLower.map(item => item.symbol), ['035720']);

  // Scope: US:
  const usAll = await engine.call('search.all', { market: 'kr', q: 'US:' });
  assert.ok(usAll.length > 0 && usAll.length <= 60);
  assert.ok(usAll.every(item => item.exchange === 'us'));
  assert.ok(!usAll.some(item => item.symbol === 'TEST' || item.symbol === 'SKIP'));

  // Scope: NASDAQ:
  const nasdaqAll = await engine.call('search.all', { market: 'kr', q: 'NASDAQ:' });
  assert.ok(nasdaqAll.length > 0);
  assert.ok(nasdaqAll.every(item => item.exchange === 'us' && item.name.endsWith('· NASDAQ')));
  assert.ok(!nasdaqAll.some(item => ['IBM', 'SPY', 'AMX'].includes(item.symbol)));
  assert.deepEqual((await engine.call('search.all', { market: 'kr', q: 'nasdaq:AAPL' })).map(i => i.symbol), ['AAPL']);

  // Scope: NYSE: (includes NYSE, NYSE Arca, NYSE American; excludes NASDAQ)
  const nyseAll = await engine.call('search.all', { market: 'kr', q: 'NYSE:' });
  assert.deepEqual(nyseAll.map(item => item.symbol).sort(), ['AMX', 'IBM', 'SPY']);
  assert.ok(nyseAll.every(item => item.exchange === 'us' && item.name.split(' · ').at(-1).startsWith('NYSE')));

  // Scope: UPBIT:
  const upbitAll = await engine.call('search.all', { market: 'kr', q: 'UPBIT:BTC' });
  assert.equal(upbitAll.length, 1);
  assert.equal(upbitAll[0].exchange, 'upbit');
  assert.equal(upbitAll[0].symbol, 'KRW-BTC');

  // Scope: BINANCE: combines crypto + spot (> 60 raw matches) and caps at 60
  const binanceCapped = await engine.call('search.all', { market: 'kr', q: 'BINANCE:' });
  assert.equal(binanceCapped.length, 60);
  assert.ok(binanceCapped.every(item => item.exchange === 'crypto' || item.exchange === 'spot'));
  assert.ok(binanceCapped.some(item => item.exchange === 'crypto'));
  assert.ok(binanceCapped.some(item => item.exchange === 'spot'));

  const binanceBtc = await engine.call('search.all', { market: 'kr', q: 'BINANCE:BTC' });
  assert.deepEqual(binanceBtc.map(item => item.exchange).sort(), ['crypto', 'spot']);

  // Cross-market query exceeding 60 matches across markets is capped at 60
  const crossMarket = await engine.call('search.all', { market: 'us', q: 'ALPHA' });
  assert.equal(crossMarket.length, 60);

  // Unknown market rejects with INVALID_ARGUMENT
  await assert.rejects(
    engine.call('search.all', { market: 'unknown', q: 'BTC' }),
    { code: 'INVALID_ARGUMENT', status: 400 },
  );
});

test('search.symbols returns at most 40 instruments for a single market and rejects unknown market with INVALID_ARGUMENT', async t => {
  t.mock.method(globalThis, 'fetch', createOfflineCatalogFetchMock());
  const engine = createTestEngine(t);

  for (const market of ['kr', 'us', 'upbit', 'crypto', 'spot']) {
    const rows = await engine.call('search.symbols', { market, q: '' });
    assert.equal(rows.length, 40, `expected 40 capped symbols for ${market}`);
    assert.ok(rows.every(item => item.exchange === market), `expected single market ${market}`);
  }

  const exactKr = await engine.call('search.symbols', { market: 'kr', q: '005930' });
  assert.deepEqual(exactKr.map(item => item.symbol), ['005930']);
  assert.equal(exactKr[0].exchange, 'kr');
  assert.equal(exactKr[0].quoteCurrency, 'KRW');

  const exactSpot = await engine.call('search.symbols', { market: 'spot', q: 'HALTED' });
  assert.deepEqual(exactSpot, []);

  for (const invalidMarket of ['unknown', '', null, undefined, 123, 'toString', '__proto__', 'constructor']) {
    await assert.rejects(
      engine.call('search.symbols', { market: invalidMarket, q: 'BTC' }),
      { code: 'INVALID_ARGUMENT', status: 400 },
    );
  }
});
