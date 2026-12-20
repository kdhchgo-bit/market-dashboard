import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';

let importSeq = 0;
async function loadFreshCatalogModule() {
  importSeq += 1;
  return import(`../feeds/catalog.mjs?parse_edge=${importSeq}`);
}

function makeMstLine(rawCode, isin, nameBytesOrText, group = 'ST', totalLength = 63) {
  const buf = Buffer.alloc(Math.max(totalLength, 21), 0x20);
  buf.write(rawCode.slice(0, 9), 0, 'ascii');
  buf.write(isin.slice(0, 12), 9, 'ascii');
  if (totalLength > 21) {
    const nameBuf = Buffer.isBuffer(nameBytesOrText)
      ? nameBytesOrText
      : Buffer.from(nameBytesOrText, 'latin1');
    nameBuf.copy(buf, 21, 0, Math.min(nameBuf.length, Math.max(0, totalLength - 21), 40));
  }
  if (totalLength >= 63 && group) {
    buf.write(group.slice(0, 2), 61, 'ascii');
  }
  return buf;
}

function makeKrZip(fileName, lines, { trailingNewline = true } = {}) {
  const chunks = [];
  for (let i = 0; i < lines.length; i += 1) {
    chunks.push(lines[i]);
    if (i < lines.length - 1 || trailingNewline) {
      chunks.push(Buffer.from([10]));
    }
  }
  const payload = Buffer.concat(chunks);
  return new Uint8Array(zipSync({ [fileName]: new Uint8Array(payload) }));
}

test('catalog spot/crypto filters by TRADING (and isSpotTradingAllowed for spot) without USDT/PERPETUAL restriction, and upbit keeps all pairs', async t => {
  const mod = await loadFreshCatalogModule();

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href === 'https://api.binance.com/api/v3/exchangeInfo') {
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
          {
            symbol: 'ETHBTC',
            status: 'TRADING',
            // omitted isSpotTradingAllowed !== false -> allowed
            baseAsset: 'ETH',
            quoteAsset: 'BTC',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.00001' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
          {
            symbol: 'MARGINONLYUSDT',
            status: 'TRADING',
            isSpotTradingAllowed: false,
            baseAsset: 'MARGINONLY',
            quoteAsset: 'USDT',
            filters: [],
          },
          {
            symbol: 'BREAKUSDT',
            status: 'BREAK',
            isSpotTradingAllowed: true,
            baseAsset: 'BREAK',
            quoteAsset: 'USDT',
            filters: [],
          },
        ],
      });
    }
    if (href === 'https://fapi.binance.com/fapi/v1/exchangeInfo') {
      return Response.json({
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            contractType: 'PERPETUAL',
            isSpotTradingAllowed: false,
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.1' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
          {
            symbol: 'BTCUSDT_261225',
            status: 'TRADING',
            contractType: 'CURRENT_QUARTER',
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            filters: [],
          },
          {
            symbol: 'ETHUSDC',
            status: 'TRADING',
            contractType: 'PERPETUAL',
            baseAsset: 'ETH',
            quoteAsset: 'USDC',
            filters: [],
          },
          {
            symbol: 'SETTLINGUSDT',
            status: 'SETTLING',
            contractType: 'PERPETUAL',
            baseAsset: 'SETTLING',
            quoteAsset: 'USDT',
            filters: [],
          },
        ],
      });
    }
    if (href === 'https://api.upbit.com/v1/market/all') {
      return Response.json([
        { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
        { market: 'BTC-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
        { market: 'USDT-XRP', korean_name: '리플', english_name: 'XRP' },
      ]);
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  const spotRows = await mod.catalog('spot');
  assert.deepEqual(spotRows.map(r => r.symbol), ['BTCUSDT', 'ETHBTC']);
  assert.equal(spotRows[0].quoteCurrency, 'USDT');
  assert.equal(spotRows[0].tickSize, 0.01);
  assert.equal(spotRows[0].minContract, 0.0001);
  assert.equal(spotRows[1].quoteCurrency, 'BTC');

  const cryptoRows = await mod.catalog('crypto');
  assert.deepEqual(cryptoRows.map(r => r.symbol), ['BTCUSDT', 'BTCUSDT_261225', 'ETHUSDC']);
  assert.equal(cryptoRows[0].tickSize, 0.1);
  assert.equal(cryptoRows[0].minContract, 0.001);
  assert.ok(Number.isNaN(cryptoRows[1].tickSize));
  assert.ok(Number.isNaN(cryptoRows[1].minContract));
  assert.equal(cryptoRows[2].quoteCurrency, 'USDC');

  const upbitRows = await mod.catalog('upbit');
  assert.deepEqual(
    upbitRows.map(r => ({ symbol: r.symbol, quoteCurrency: r.quoteCurrency })),
    [
      { symbol: 'KRW-BTC', quoteCurrency: 'KRW' },
      { symbol: 'BTC-ETH', quoteCurrency: 'BTC' },
      { symbol: 'USDT-XRP', quoteCurrency: 'USDT' },
    ],
  );

  // Querying 'KRW-' narrows upbit results to KRW pairs via searchSymbols
  const krwOnly = await mod.searchSymbols('upbit', 'KRW-');
  assert.deepEqual(krwOnly.map(r => r.symbol), ['KRW-BTC']);
});

test('catalog kr parses fixed-width EUC-KR lines, Q-prefix, ETF/ETN, 61-byte boundary, and keeps raw ISIN', async t => {
  const mod = await loadFreshCatalogModule();
  // EUC-KR bytes for "삼성전자"
  const eucKrSamsung = Buffer.from([0xbb, 0xef, 0xbc, 0xba, 0xc0, 0xfc, 0xc0, 0xda]);

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.endsWith('/kospi_code.mst.zip')) {
      const zip = makeKrZip(
        'kospi_code.mst',
        [
          makeMstLine('005930', 'KR7005930003', eucKrSamsung, 'ST'),
          makeMstLine('069500', 'NOT_VALID_IS', 'KODEX 200', 'EF'),
          makeMstLine('Q500001', 'KR7500001001', 'SHINHAN ETN', 'EN'),
          makeMstLine('005930_NX', 'KR7005930003', 'SAMSUNG NX', 'ST'),
          // Exactly 61 bytes (no group bytes 61..63) -> valid, type undefined
          makeMstLine('000660', 'KR7000660001', 'SK HYNIX', '', 61),
          // 60 bytes (< 61) -> skipped
          makeMstLine('000001', 'KR7000001001', 'TOO SHORT', '', 60),
          // Delimited / malformed symbol -> fails markets.kr.format and skipped
          makeMstLine('005930|A', 'KR7005930003', 'DELIMITED', 'ST'),
          // 6-char Q-prefixed symbol does not match ^Q[0-9A-Z]{6}$ so Q is preserved
          makeMstLine('Q12345', 'KR7012345001', 'SIX CHAR Q', 'ST'),
          // 5-char symbol fails markets.kr.format and is skipped
          makeMstLine('Q1234', 'KR7001234001', 'FIVE CHAR Q', 'ST'),
          // Last line without trailing newline
          makeMstLine('005380', '', 'HYUNDAI MOTOR', 'ST'),
        ],
        { trailingNewline: false },
      );
      return new Response(zip, { status: 200 });
    }
    if (href.endsWith('/kosdaq_code.mst.zip')) {
      return new Response(
        makeKrZip('kosdaq_code.mst', [
          makeMstLine('035720', 'KR7035720002', 'KAKAO', 'ST'),
          makeMstLine('Q5A0001', 'KR75A0001001', 'ALPHANUM ETN', 'EN'),
        ]),
        { status: 200 },
      );
    }
    if (href.endsWith('/konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', []), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  const rows = await mod.catalog('kr');
  assert.deepEqual(rows, [
    { symbol: '005930', isin: 'KR7005930003', type: undefined, name: '삼성전자', venue: 'KOSPI' },
    { symbol: '069500', isin: 'NOT_VALID_IS', type: 'ETF', name: 'KODEX 200', venue: 'KOSPI' },
    { symbol: '500001', isin: 'KR7500001001', type: 'ETN', name: 'SHINHAN ETN', venue: 'KOSPI' },
    { symbol: '005930_NX', isin: 'KR7005930003', type: undefined, name: 'SAMSUNG NX', venue: 'KOSPI' },
    { symbol: '000660', isin: 'KR7000660001', type: undefined, name: 'SK HYNIX', venue: 'KOSPI' },
    { symbol: 'Q12345', isin: 'KR7012345001', type: undefined, name: 'SIX CHAR Q', venue: 'KOSPI' },
    { symbol: '005380', isin: '', type: undefined, name: 'HYUNDAI MOTOR', venue: 'KOSPI' },
    { symbol: '035720', isin: 'KR7035720002', type: undefined, name: 'KAKAO', venue: 'KOSDAQ' },
    { symbol: '5A0001', isin: 'KR75A0001001', type: 'ETN', name: 'ALPHANUM ETN', venue: 'KOSDAQ' },
  ]);
});

test('catalog kr rejects on malformed/missing-entry/empty ZIP when uncached, and falls back to stale cache after TTL expires', async t => {
  const uncachedMod = await loadFreshCatalogModule();
  let mode = 'corrupt-zip';

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (mode === 'corrupt-zip' && href.endsWith('/kospi_code.mst.zip')) {
      return new Response(Buffer.from('not-a-valid-zip-payload'), { status: 200 });
    }
    if (mode === 'missing-entry' && href.endsWith('/kospi_code.mst.zip')) {
      return new Response(makeKrZip('wrong_name.mst', [makeMstLine('005930', 'KR7005930003', 'SAMSUNG', 'ST')]), { status: 200 });
    }
    if (mode === 'empty-rows') {
      const file = href.split('/').pop().replace('.zip', '');
      return new Response(makeKrZip(file, []), { status: 200 });
    }
    if (href.endsWith('/kospi_code.mst.zip')) {
      return new Response(makeKrZip('kospi_code.mst', [makeMstLine('005930', 'KR7005930003', 'SAMSUNG', 'ST')]), { status: 200 });
    }
    if (href.endsWith('/kosdaq_code.mst.zip')) {
      return new Response(makeKrZip('kosdaq_code.mst', []), { status: 200 });
    }
    if (href.endsWith('/konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', []), { status: 200 });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  await assert.rejects(uncachedMod.catalog('kr'));

  mode = 'missing-entry';
  await assert.rejects(uncachedMod.catalog('kr'), TypeError);

  mode = 'empty-rows';
  await assert.rejects(uncachedMod.catalog('kr'), /비어 있습니다/);

  // Fresh module for stale-cache fallback verification
  const staleMod = await loadFreshCatalogModule();
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);

  let fetchCalls = 0;
  let serveCorrupt = false;
  t.mock.method(globalThis, 'fetch', async url => {
    fetchCalls += 1;
    const href = String(url);
    if (serveCorrupt && href.endsWith('/kospi_code.mst.zip')) {
      return new Response(Buffer.from('corrupt-after-expiry'), { status: 200 });
    }
    const file = href.split('/').pop().replace('.zip', '');
    const lines = file === 'kospi_code.mst'
      ? [makeMstLine('005930', 'KR7005930003', 'SAMSUNG', 'ST')]
      : [];
    return new Response(makeKrZip(file, lines), { status: 200 });
  });

  const initial = await staleMod.catalog('kr');
  assert.equal(initial.length, 1);
  assert.equal(initial[0].symbol, '005930');
  assert.equal(fetchCalls, 3);

  // Expire the 1-hour cache TTL and serve malformed ZIP on reload
  now += 3_600_001;
  serveCorrupt = true;
  const fallbackRows = await staleMod.catalog('kr');
  assert.equal(fallbackRows.length, 1);
  assert.equal(fallbackRows[0].symbol, '005930');
  assert.equal(fetchCalls, 6);

  // Within the 60s error backoff window, cached rows are returned without re-fetching
  now += 30_000;
  const backedOffRows = await staleMod.catalog('kr');
  assert.equal(backedOffRows[0].symbol, '005930');
  assert.equal(fetchCalls, 6);
});

test('searchSymbols caps at 40 and searchAll caps at 60 without cross-exchange deduplication across mixed queries', async t => {
  const mod = await loadFreshCatalogModule();

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.endsWith('/kospi_code.mst.zip')) {
      const lines = [makeMstLine('005930', 'KR7005930003', 'MIXED MATCH KR', 'ST')];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        lines.push(makeMstLine(`9000${num}`, `KR79000${num}000`, `MIX${num} CORP`, 'ST'));
      }
      return new Response(makeKrZip('kospi_code.mst', lines), { status: 200 });
    }
    if (href.endsWith('/kosdaq_code.mst.zip')) {
      return new Response(makeKrZip('kosdaq_code.mst', []), { status: 200 });
    }
    if (href.endsWith('/konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', []), { status: 200 });
    }
    if (href.includes('nasdaqtraded.txt')) {
      const lines = [
        'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue',
        'Y|MIX|MIXED Corp|Q||N|100|N',
        'Y|AMIXZ|MIX|N||N|100|N',
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        lines.push(`Y|MIXU${num}|US Mixed ${num}|Q||N|100|N`);
      }
      return new Response(lines.join('\n'), { status: 200 });
    }
    if (href.includes('api.upbit.com/v1/market/all')) {
      const rows = [{ market: 'KRW-MIX', korean_name: '믹스', english_name: 'MIX Token' }];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        rows.push({ market: `KRW-MX${num}`, korean_name: `믹스${num}`, english_name: `MIX ${num}` });
      }
      return Response.json(rows);
    }
    if (href.includes('api.binance.com/api/v3/exchangeInfo')) {
      const symbols = [
        { symbol: 'BTCUSDT', status: 'TRADING', isSpotTradingAllowed: true, baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] },
        { symbol: 'MIXUSDT', status: 'TRADING', isSpotTradingAllowed: true, baseAsset: 'MIX', quoteAsset: 'USDT', filters: [] },
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        symbols.push({ symbol: `MIXSP${num}USDT`, status: 'TRADING', isSpotTradingAllowed: true, baseAsset: `MIXSP${num}`, quoteAsset: 'USDT', filters: [] });
      }
      return Response.json({ symbols });
    }
    if (href.includes('fapi.binance.com/fapi/v1/exchangeInfo')) {
      const symbols = [
        { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] },
        { symbol: 'MIXUSDT', status: 'TRADING', baseAsset: 'MIX', quoteAsset: 'USDT', filters: [] },
      ];
      for (let i = 1; i <= 45; i += 1) {
        const num = String(i).padStart(2, '0');
        symbols.push({ symbol: `MIXCR${num}USDT`, status: 'TRADING', baseAsset: `MIXCR${num}`, quoteAsset: 'USDT', filters: [] });
      }
      return Response.json({ symbols });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  // Single-market searchSymbols caps at 40 and ranks exact -> name -> prefix -> substring
  const usMixed = await mod.searchSymbols('us', 'mix');
  assert.equal(usMixed.length, 40);
  assert.ok(usMixed.every(r => r.exchange === 'us'));
  assert.equal(usMixed[0].symbol, 'MIX');
  assert.equal(usMixed[1].symbol, 'AMIXZ'); // exact name 'MIX'

  const krAll = await mod.searchSymbols('kr', '');
  assert.equal(krAll.length, 40);

  // searchAll caps at 60 across mixed markets and preserves preferred exchange first without deduping spot vs crypto
  const btcCross = await mod.searchAll('spot', 'BTCUSDT');
  assert.deepEqual(
    btcCross.map(r => ({ symbol: r.symbol, exchange: r.exchange })),
    [
      { symbol: 'BTCUSDT', exchange: 'spot' },
      { symbol: 'BTCUSDT', exchange: 'crypto' },
    ],
  );

  const mixedAll = await mod.searchAll('us', 'mix');
  assert.equal(mixedAll.length, 60);
  assert.equal(mixedAll[0].symbol, 'MIX');
  assert.equal(mixedAll[0].exchange, 'us');
  assert.equal(mixedAll[1].symbol, 'AMIXZ');
  assert.ok(new Set(mixedAll.map(r => r.exchange)).size >= 2);
});

test('searchAll tolerates partial market failure via Promise.allSettled and rejects when all markets fail', async t => {
  const mod = await loadFreshCatalogModule();
  let failAll = false;

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (failAll || href.includes('dws.co.kr') || href.includes('nasdaqtraded.txt')) {
      return new Response('upstream error', { status: 503 });
    }
    if (href.includes('api.upbit.com/v1/market/all')) {
      return Response.json([{ market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' }]);
    }
    if (href.includes('api.binance.com/api/v3/exchangeInfo')) {
      return Response.json({
        symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', isSpotTradingAllowed: true, baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] }],
      });
    }
    if (href.includes('fapi.binance.com/fapi/v1/exchangeInfo')) {
      return Response.json({
        symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: [] }],
      });
    }
    throw new Error(`Unexpected fetch URL: ${href}`);
  });

  // Partial failure (kr + us down, crypto/spot/upbit healthy) still returns healthy matches
  const partial = await mod.searchAll('kr', 'BTC');
  assert.deepEqual(
    partial.map(r => `${r.exchange}:${r.symbol}`).sort(),
    ['crypto:BTCUSDT', 'spot:BTCUSDT', 'upbit:KRW-BTC'],
  );

  // Scoped query where all target markets fail rejects with HTTP error
  failAll = true;
  await assert.rejects(mod.searchAll('kr', 'KRX:005930'), /HTTP 503/);
});
