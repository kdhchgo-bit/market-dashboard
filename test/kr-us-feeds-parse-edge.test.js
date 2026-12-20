import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { candleEnd, candleStart, timeframe, tradingDay } from '../src/markets.js';
import { aggregate, publicBook, resample, stockBars } from '../feeds/public-prices.mjs';
import { maekyungTrades, nasdaqTrades, publicTrades } from '../feeds/public-trades.mjs';
import { screenCutoff } from '../feeds/screener.mjs';

let catalogSeq = 0;
async function loadFreshCatalog() {
  catalogSeq += 1;
  return import(`../feeds/catalog.mjs?kr_us_edge=${catalogSeq}`);
}

const ts = iso => Date.parse(iso) / 1000;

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
  return new Uint8Array(zipSync({ [fileName]: new Uint8Array(Buffer.concat(chunks)) }));
}

function serveKrMasterZip(href) {
  if (href.includes('kospi_code.mst.zip')) {
    return new Response(makeKrZip('kospi_code.mst', [
      makeMstLine('005930', 'KR7005930003', Buffer.from([0xbb, 0xef, 0xbc, 0xba, 0xc0, 0xfc, 0xc0, 0xda]), 'ST'),
      makeMstLine('069500', 'KR7069500007', 'KODEX 200', 'EF'),
      makeMstLine('Q500001', 'KR7500001001', 'TEST ETN', 'EN'),
    ]), { status: 200 });
  }
  if (href.includes('kosdaq_code.mst.zip')) {
    return new Response(makeKrZip('kosdaq_code.mst', [
      makeMstLine('035720', 'KR7035720002', Buffer.from([0xc4, 0xab, 0xc4, 0xab, 0xbf, 0xc0]), 'ST'),
    ]), { status: 200 });
  }
  if (href.includes('konex_code.mst.zip')) {
    return new Response(makeKrZip('konex_code.mst', [
      makeMstLine('099999', 'KR7099999000', 'KONEX TEST', 'ST'),
    ]), { status: 200 });
  }
  return null;
}

function easternStamp(offsetMs = 0) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/New_York',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date(Date.now() + offsetMs));
}

function mkMaekyungPage({
  isin = 'KR7005930003',
  scriptIsin = isin,
  day = '2026-11-26',
  label = '11.26',
  amp = '&amp;',
  tableClass = 'table-stock time line ',
  rowsHtml = '',
  omitTable = false,
} = {}) {
  const table = omitTable ? '' : `<table class="${tableClass}"><tbody>${rowsHtml}</tbody></table>`;
  return `
    <html>
      <body>
        <script>var stock_code = '${scriptIsin}';</script>
        <div id="stock_day"> ${label} 15:30 </div>
        <iframe src="/price/hourly?day=${day}${amp}stock_code=${isin}"></iframe>
        ${table}
      </body>
    </html>
  `;
}

function mkMaekyungRow({ time, price, amount, volume }) {
  return `<tr>
    <td><span class="time">${time}</span></td>
    <td><span class="contract">${price}</span></td>
    <td><span class="amount">${amount}</span></td>
    <td><span class="volume">${volume}</span></td>
  </tr>`;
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
// 1. KR EUC-KR master zip parsing & US master parsing + malformed responses
// ---------------------------------------------------------------------------

test('catalog(kr): decodes EUC-KR Hangul names, Q-prefixed codes, EF/EN types, short/invalid lines, and missing trailing newline', async t => {
  const { catalog, searchSymbols } = await loadFreshCatalog();

  // EUC-KR bytes: 삼성전자, 카카오, 코넥스주
  const samsungEucKr = Buffer.from([0xbb, 0xef, 0xbc, 0xba, 0xc0, 0xfc, 0xc0, 0xda]);
  const kakaoEucKr = Buffer.from([0xc4, 0xab, 0xc4, 0xab, 0xbf, 0xc0]);
  const konexEucKr = Buffer.from([0xc4, 0xda, 0xb3, 0xd8, 0xbd, 0xba, 0xc1, 0xd6]);

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.endsWith('/kospi_code.mst.zip')) {
      return new Response(makeKrZip('kospi_code.mst', [
        makeMstLine('005930', 'KR7005930003', samsungEucKr, 'ST'),
        makeMstLine('Q500001', 'KR7500001001', 'SAMSUNG ETN', 'EN'),
        makeMstLine('069500', 'KR7069500007', 'KODEX 200', 'EF'),
        makeMstLine('005930', 'KR7005930003', 'SHORT', 'ST', 60), // < 61 bytes ignored
        makeMstLine('BAD!@#', 'KR7000000000', 'INVALID CODE', 'ST'),
      ], { trailingNewline: false }), { status: 200 });
    }
    if (href.endsWith('/kosdaq_code.mst.zip')) {
      return new Response(makeKrZip('kosdaq_code.mst', [
        makeMstLine('035720', 'KR7035720002', kakaoEucKr, 'ST'),
      ]), { status: 200 });
    }
    if (href.endsWith('/konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', [
        makeMstLine('099999', 'KR7099999000', konexEucKr, 'ST'),
      ], { trailingNewline: false }), { status: 200 });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const rows = await catalog('kr');
  assert.deepEqual(rows, [
    { symbol: '005930', isin: 'KR7005930003', type: undefined, name: '삼성전자', venue: 'KOSPI' },
    { symbol: '500001', isin: 'KR7500001001', type: 'ETN', name: 'SAMSUNG ETN', venue: 'KOSPI' },
    { symbol: '069500', isin: 'KR7069500007', type: 'ETF', name: 'KODEX 200', venue: 'KOSPI' },
    { symbol: '035720', isin: 'KR7035720002', type: undefined, name: '카카오', venue: 'KOSDAQ' },
    { symbol: '099999', isin: 'KR7099999000', type: undefined, name: '코넥스주', venue: 'KONEX' },
  ]);

  const byHangul = await searchSymbols('kr', '삼성');
  assert.equal(byHangul.length, 1);
  assert.deepEqual(byHangul[0], {
    symbol: '005930',
    exchange: 'kr',
    name: '삼성전자 · KOSPI',
    assetClass: 'KOSPI',
    quoteCurrency: 'KRW',
    tickSize: undefined,
    minContract: undefined,
  });

  const byCode = await searchSymbols('kr', '500001');
  assert.equal(byCode[0].symbol, '500001');
  assert.equal(byCode[0].assetClass, 'ETN');
});

test('catalog(kr): rejects corrupted zip, missing .mst entry, HTTP error, and empty master rows', async t => {
  // 1. Corrupted zip payload
  {
    const { catalog } = await loadFreshCatalog();
    t.mock.method(globalThis, 'fetch', async url => {
      const href = String(url);
      if (href.endsWith('/kospi_code.mst.zip')) {
        return new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200 });
      }
      return serveKrMasterZip(href);
    });
    await assert.rejects(() => catalog('kr'), Error);
  }

  // 2. Missing expected .mst entry inside zip
  {
    const { catalog } = await loadFreshCatalog();
    t.mock.method(globalThis, 'fetch', async url => {
      const href = String(url);
      if (href.endsWith('/kospi_code.mst.zip')) {
        return new Response(makeKrZip('wrong_name.mst', [makeMstLine('005930', 'KR7005930003', 'SAMSUNG')]), { status: 200 });
      }
      return serveKrMasterZip(href);
    });
    await assert.rejects(() => catalog('kr'), Error);
  }

  // 3. HTTP 503 failure
  {
    const { catalog } = await loadFreshCatalog();
    t.mock.method(globalThis, 'fetch', async url => {
      const href = String(url);
      if (href.endsWith('/kosdaq_code.mst.zip')) {
        return new Response('unavailable', { status: 503 });
      }
      return serveKrMasterZip(href);
    });
    await assert.rejects(() => catalog('kr'), /new\.real\.download\.dws\.co\.kr HTTP 503/);
  }

  // 4. All master files empty / contain no valid rows
  {
    const { catalog } = await loadFreshCatalog();
    t.mock.method(globalThis, 'fetch', async url => {
      const href = String(url);
      const file = href.split('/').pop().replace('.zip', '');
      return new Response(makeKrZip(file, []), { status: 200 });
    });
    await assert.rejects(() => catalog('kr'), /국내 주식 종목 목록이 비어 있습니다\./);
  }
});

test('catalog(us): parses nasdaqtraded.txt venues/ETF flags, ignores test/malformed rows, and rejects HTTP/empty payloads', async t => {
  {
    const { catalog } = await loadFreshCatalog();
    const body = [
      'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares',
      'Y|AAPL|Apple Inc. - Common Stock|Q|Q|N|100|N|N||AAPL|N',
      'Y|BRK.B|Berkshire Hathaway Inc. Class B|N| |N|100|N|N|BRK.B|BRK.B|N',
      'Y|SPY|SPDR S&P 500 ETF Trust|P| |Y|100|N|N|SPY|SPY|N',
      'Y|TEST|Test Issue|Q|Q|N|100|Y|N||TEST|N',
      'N|UNTR|Untraded|N| |N|100|N|N||UNTR|N',
      'Y|bad_sym|Lowercase Bad|Z| |N|100|N|N||bad_sym|N',
      'File Creation Time: 1126202612:00|||||||',
    ].join('\r\n');

    t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(String(url), 'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt');
      return new Response(body, { status: 200 });
    });

    const rows = await catalog('us');
    assert.deepEqual(rows, [
      { symbol: 'AAPL', name: 'Apple Inc. - Common Stock', venue: 'NASDAQ', type: '미국 증권' },
      { symbol: 'BRK.B', name: 'Berkshire Hathaway Inc. Class B', venue: 'NYSE', type: '미국 증권' },
      { symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust', venue: 'NYSE Arca', type: 'ETF' },
    ]);
  }

  {
    const { catalog } = await loadFreshCatalog();
    t.mock.method(globalThis, 'fetch', async () => new Response('header only\n', { status: 200 }));
    await assert.rejects(() => catalog('us'), /미국 주식 종목 목록이 비어 있습니다\./);
  }
});

// ---------------------------------------------------------------------------
// 2. KR HTML parsing (maekyungTrades & publicTrades('kr'))
// ---------------------------------------------------------------------------

test('maekyungTrades: parses KST timestamps, comma/decimal prices, sorting by time+id, and drops malformed rows', () => {
  const isin = 'KR7005930003';
  const html = mkMaekyungPage({
    isin,
    day: '2026-11-26',
    label: '11.26',
    amp: '&', // unescaped ampersand variant
    tableClass: 'table-stock time line', // no trailing space
    rowsHtml: [
      mkMaekyungRow({ time: '09:00:05', price: '70,500', amount: '200', volume: '500' }),
      mkMaekyungRow({ time: '09:00:05', price: '70,400', amount: '100', volume: '300' }),
      mkMaekyungRow({ time: '09:00:01', price: '70,300.5', amount: '50', volume: '100' }),
      // Malformed rows that must be filtered out:
      mkMaekyungRow({ time: '09:00:02', price: '0', amount: '10', volume: '110' }), // price <= 0
      mkMaekyungRow({ time: '09:00:03', price: '70,000', amount: '0', volume: '110' }), // qty <= 0
      mkMaekyungRow({ time: '09:00:04', price: '70,000', amount: '500', volume: '400' }), // volume < qty
      mkMaekyungRow({ time: '09:00:06', price: '70,000', amount: '10', volume: '9007199254740993' }), // !isSafeInteger
      mkMaekyungRow({ time: '25:00:00', price: '70,000', amount: '10', volume: '600' }), // invalid hour -> NaN time
      mkMaekyungRow({ time: 'bad', price: '70,000', amount: '10', volume: '610' }), // non-HH:MM:SS
    ].join(''),
  });

  const rows = maekyungTrades(html, isin);
  assert.deepEqual(rows, [
    {
      time: ts('2026-11-26T09:00:01+09:00'),
      price: 70300.5,
      qty: 50,
      id: '2026-11-26-0000000000000100',
    },
    {
      time: ts('2026-11-26T09:00:05+09:00'),
      price: 70400,
      qty: 100,
      id: '2026-11-26-0000000000000300',
    },
    {
      time: ts('2026-11-26T09:00:05+09:00'),
      price: 70500,
      qty: 200,
      id: '2026-11-26-0000000000000500',
    },
  ]);
});

test('maekyungTrades & publicTrades(kr): rejects header mismatches, enforces ETF/ETN tickSize, and skips invalid ISIN', async t => {
  const isin = 'KR7005930003';
  const rowHtml = mkMaekyungRow({ time: '10:00:00', price: '50,000', amount: '10', volume: '100' });

  assert.deepEqual(
    maekyungTrades(mkMaekyungPage({ isin, scriptIsin: 'KR7000000000', rowsHtml: rowHtml }), isin),
    [],
  );
  assert.deepEqual(
    maekyungTrades(mkMaekyungPage({ isin, day: '2026-11-25', label: '11.26', rowsHtml: rowHtml }), isin),
    [],
  );
  assert.deepEqual(
    maekyungTrades(mkMaekyungPage({ isin, omitTable: true }), isin),
    [],
  );
  assert.deepEqual(maekyungTrades('<html>not found</html>', isin), []);

  let mkHits = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href === 'https://stock.mk.co.kr/price/home/KR7069500007') {
      mkHits += 1;
      return new Response(mkMaekyungPage({
        isin: 'KR7069500007',
        day: '2026-11-26',
        label: '11.26',
        rowsHtml: [
          mkMaekyungRow({ time: '09:05:00', price: '1,990', amount: '5', volume: '10' }),
          mkMaekyungRow({ time: '09:05:01', price: '2,000', amount: '5', volume: '20' }),
        ].join(''),
      }), { status: 200 });
    }
    if (href === 'https://stock.mk.co.kr/price/home/KR7005930003') {
      mkHits += 1;
      return new Response('bad gateway', { status: 502 });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const etfTicks = await publicTrades('kr', '069500');
  assert.equal(etfTicks.length, 2);
  assert.equal(etfTicks[0].tickSize, 1);
  assert.equal(etfTicks[1].tickSize, 5);

  const missingSymbolTicks = await publicTrades('kr', 'NOTINSYS');
  assert.deepEqual(missingSymbolTicks, []);
  assert.equal(mkHits, 1);

  await assert.rejects(() => publicTrades('kr', '005930'), /stock\.mk\.co\.kr HTTP 502/);
});

// ---------------------------------------------------------------------------
// 3. US & KR bar / quote parsing edge cases
// ---------------------------------------------------------------------------

test('stockBars(kr): parses Npay daily & minute bars, filters non-finite OHLCV, rejects suffix, and handles Yahoo fallback', async t => {
  const from = ts('2026-11-26T00:00:00+09:00');
  const to = ts('2026-11-26T15:30:00+09:00');

  await assert.rejects(
    () => stockBars('kr', '005930_NX', '15m', from, to),
    /거래소 접미사는 키움 연결에서 지원합니다\./,
  );

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/minute')) {
      return Response.json([
        { localDateTime: '20261126090000', openPrice: 70000, highPrice: 70200, lowPrice: 69900, currentPrice: 70100, accumulatedTradingVolume: 100 },
        { localDateTime: '20261126090500', openPrice: 70100, highPrice: 70500, lowPrice: 70000, currentPrice: 70400, accumulatedTradingVolume: 250 },
        { localDateTime: '20261126091000', openPrice: null, highPrice: 70500, lowPrice: 70000, currentPrice: 70400, accumulatedTradingVolume: 300 }, // non-finite dropped
        { localDateTime: '20261126091500', openPrice: 70400, highPrice: 70600, lowPrice: 70300, currentPrice: 70550, accumulatedTradingVolume: Number.NaN }, // dropped
      ]);
    }
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/035720/minute')) {
      return Response.json([]); // empty -> triggers Yahoo .KQ fallback
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/035720.KQ')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [
              ts('2026-11-26T00:00:00Z'), // aligned 30m -> kept
              ts('2026-11-26T00:15:00Z'), // unaligned for 30m (1h fetches 30m) -> skipped
              ts('2026-11-26T00:30:00Z'), // aligned 30m -> aggregated into 00:00Z 1h bar
              ts('2026-11-26T01:00:00Z'), // null close -> skipped
            ],
            indicators: {
              quote: [{
                open: [40000, 40100, 40200, 40500],
                high: [40300, 40400, 40600, 40700],
                low: [39900, 40000, 40100, 40400],
                close: [40200, 40300, 40500, null],
                volume: [1000, 500, 2000, 300],
              }],
            },
          }],
        },
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/099999/day')) {
      return new Response('error', { status: 500 });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const krMin = await stockBars('kr', '005930', '15m', from, to);
  assert.equal(krMin.source, 'Npay 증권');
  assert.deepEqual(krMin.bars, [{
    time: ts('2026-11-26T09:00:00+09:00'),
    open: 70000,
    high: 70500,
    low: 69900,
    close: 70400,
    volume: 350,
  }]);

  const krYahoo = await stockBars('kr', '035720', '1h', from, to);
  assert.equal(krYahoo.source, 'Yahoo Finance');
  assert.deepEqual(krYahoo.bars, [{
    time: ts('2026-11-26T00:00:00Z'),
    open: 40000,
    high: 40600,
    low: 39900,
    close: 40500,
    volume: 3000,
  }]);

  // KONEX cannot fall back to Yahoo -> throws Npay's earlier failure
  await assert.rejects(() => stockBars('kr', '099999', 'D', from, to), /api\.stock\.naver\.com HTTP 500/);
});

test('stockBars(us): handles Yahoo BRK.B -> BRK-B, Yahoo error -> Npay US daily & intraday fallback, and missing US symbol', async t => {
  const from = ts('2026-11-25T14:30:00Z');
  const to = ts('2026-11-25T16:30:00Z');
  const seenUrls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    seenUrls.push(href);

    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/BRK-B')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [ts('2026-11-25T15:00:00Z'), ts('2026-11-25T15:30:00Z')],
            indicators: {
              quote: [{
                open: [450, 452],
                high: [455, 456],
                low: [449, 451],
                close: [452, 454],
                volume: [1000, 1200],
              }],
            },
          }],
        },
      });
    }

    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
      return Response.json({
        chart: { result: null, error: { description: 'No data found, symbol may be delisted' } },
      });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac?q=AAPL')) {
      return Response.json({
        items: [
          { nationCode: 'KOR', code: 'AAPL', reutersCode: 'AAPL.K', typeCode: 'KOSPI' },
          { nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' },
        ],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/ITEM/NASDAQ/AAPL.O/interval/5')) {
      return Response.json({
        candleList: [
          { tradeAt: '2026-11-25T14:30:00Z', openPrice: 220, highPrice: 221, lowPrice: 219.5, closePrice: 220.5, tradingVolume: 500 },
          { tradeAt: '2026-11-25T14:35:00Z', openPrice: 220.5, highPrice: 222, lowPrice: 220, closePrice: 221.5, tradingVolume: 600 },
        ],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/item/AAPL.O/day')) {
      return Response.json([
        { localDate: '20261125', openPrice: 220, highPrice: 223, lowPrice: 219, closePrice: 222, accumulatedTradingVolume: 10000 },
      ]);
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/MISSING')) {
      return Response.json({ chart: { result: null, error: { description: 'Not Found' } } });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac?q=MISSING')) {
      return Response.json({ items: [] });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const brk = await stockBars('us', 'BRK.B', '1h', from, to);
  assert.equal(brk.source, 'Yahoo Finance');
  assert.ok(seenUrls.some(u => u.includes('/chart/BRK-B?') && u.includes('interval=30m')));
  assert.deepEqual(brk.bars, [{
    time: ts('2026-11-25T15:00:00Z'),
    open: 450,
    high: 456,
    low: 449,
    close: 454,
    volume: 2200,
  }]);

  const aapl15m = await stockBars('us', 'AAPL', '15m', from, to);
  assert.equal(aapl15m.source, 'Npay 증권');
  assert.deepEqual(aapl15m.bars, [{
    time: ts('2026-11-25T14:30:00Z'),
    open: 220,
    high: 222,
    low: 219.5,
    close: 221.5,
    volume: 1100,
  }]);

  const aaplDay = await stockBars('us', 'AAPL', 'D', from, to);
  assert.equal(aaplDay.source, 'Npay 증권');
  assert.deepEqual(aaplDay.bars, [{
    time: ts('2026-11-25T00:00:00Z'),
    open: 220,
    high: 223,
    low: 219,
    close: 222,
    volume: 10000,
  }]);

  await assert.rejects(() => stockBars('us', 'MISSING', 'D', from, to), /Not Found/);
});

test('publicBook(us & kr): validates Cboe EDGX freshness/symbol/sorting and Npay 10호가 sorting/error', async t => {
  await assert.rejects(() => publicBook('kr', '005930_AL'), /공개 호가는 기본 종목 코드로 조회하세요\./);

  let mode = 'fresh';
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href === 'https://cdn-api.cboe.com/api/global/book/edgx/AAPL') {
      if (mode === 'fresh') {
        return Response.json({
          success: true,
          data: {
            symbol: 'AAPL',
            timestamp: easternStamp(-30_000),
            bids: [[10, '220.10'], [0, '220.20'], [25, '220.50'], [5, '0']],
            asks: [[15, '221.00'], [20, '220.80'], [-1, '220.70']],
          },
        });
      }
      if (mode === 'stale') {
        return Response.json({
          success: true,
          data: { symbol: 'AAPL', timestamp: easternStamp(-240_000), bids: [[10, '220']], asks: [[10, '221']] },
        });
      }
      if (mode === 'future') {
        return Response.json({
          success: true,
          data: { symbol: 'AAPL', timestamp: easternStamp(30_000), bids: [[10, '220']], asks: [[10, '221']] },
        });
      }
      return Response.json({
        success: false,
        data: { symbol: 'MSFT', bids: [[10, '220']], asks: [[10, '221']] },
      });
    }
    if (href === 'https://stock.naver.com/api/stockSecurity/items/v2/domestic/005930/order-book?depth=10') {
      return Response.json({
        bidLevels: [{ price: '70100', volume: '10' }, { price: '70200', volume: '5' }, { price: '0', volume: '10' }],
        askLevels: [{ price: '70500', volume: '8' }, { price: '70300', volume: '12' }, { price: '70400', volume: '0' }],
      });
    }
    if (href === 'https://stock.naver.com/api/stockSecurity/items/v2/domestic/035720/order-book?depth=10') {
      return new Response('err', { status: 500 });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fresh = await publicBook('us', 'AAPL');
  assert.equal(fresh.source, 'Cboe EDGX');
  assert.equal(fresh.retryMs, 10000);
  assert.deepEqual(fresh.bids, [[220.5, 25], [220.1, 10]]);
  assert.deepEqual(fresh.asks, [[220.8, 20], [221, 15]]);

  mode = 'stale';
  const stale = await publicBook('us', 'AAPL');
  assert.deepEqual(stale.bids, []);
  assert.deepEqual(stale.asks, []);
  assert.equal(stale.retryMs, 60000);
  assert.match(stale.message, /Cboe EDGX 최신 호가 없음 · 소스 시각 .* ET/);

  mode = 'future';
  const future = await publicBook('us', 'AAPL');
  assert.equal(future.retryMs, 60000);
  assert.deepEqual(future.bids, []);

  mode = 'invalid';
  const invalid = await publicBook('us', 'AAPL');
  assert.equal(invalid.message, 'Cboe EDGX 최신 호가 없음');
  assert.equal(invalid.retryMs, 60000);

  const krBook = await publicBook('kr', '005930');
  assert.equal(krBook.source, 'Npay 증권 · 10호가 스냅샷');
  assert.deepEqual(krBook.bids, [[70200, 5], [70100, 10]]);
  assert.deepEqual(krBook.asks, [[70300, 12], [70500, 8]]);

  await assert.rejects(() => publicBook('kr', '035720'), /stock\.naver\.com HTTP 500/);
});

test('nasdaqTrades & publicTrades(us): handles 12h/24h clocks, EST vs EDT DST offsets, malformed ticks, and ETF 1001 retry', async t => {
  // Regular session in winter EST (-05:00) with 12h AM/PM edge cases (12:00 AM -> 00:00, 12:00 PM -> 12:00)
  const winterRegular = nasdaqTrades({
    message: ['Data updated Jan 15, 2026'],
    rows: [
      { nlsTime: '12:00:05 PM', nlsPrice: '$1,234.50', nlsShareVolume: '2,000' },
      { nlsTime: '12:00:01 AM', nlsPrice: '$100.00', nlsShareVolume: '10' },
      { nlsTime: 'bad-time', nlsPrice: '$100.00', nlsShareVolume: '10' },
      { nlsTime: '09:30:00 AM', nlsPrice: '$0.00', nlsShareVolume: '10' },
    ],
  }, false);
  assert.deepEqual(winterRegular, [
    { time: ts('2026-01-15T00:00:01-05:00'), price: 100, qty: 10 },
    { time: ts('2026-01-15T12:00:05-05:00'), price: 1234.5, qty: 2000 },
  ]);

  // Extended session in summer EDT (-04:00)
  const summerExtended = nasdaqTrades({
    lastUpdateInfo: ['Market updated Jul 15, 2026 08:00:00 ET'],
    tradeDetailTable: {
      rows: [
        { time: '16:05:00', price: '$250.25', shareVolume: '50' },
        { time: '16:04:00', price: '$250.00', shareVolume: '0' }, // zero qty filtered
      ],
    },
  }, true);
  assert.deepEqual(summerExtended, [
    { time: ts('2026-07-15T16:05:00-04:00'), price: 250.25, qty: 50 },
  ]);

  assert.deepEqual(nasdaqTrades({ message: ['no date here'], rows: [] }, false), []);

  // publicTrades('us') retries with assetclass=etf on bCodeMessage code 1001
  const requests = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    requests.push(href);
    const parsed = new URL(href);
    if (parsed.searchParams.get('assetclass') === 'stocks') {
      return Response.json({ status: { bCodeMessage: [{ code: 1001 }] }, data: null });
    }
    if (parsed.searchParams.get('assetclass') === 'etf') {
      const isExtended = parsed.pathname.endsWith('/extended-trading');
      return Response.json({
        data: isExtended
          ? {
              lastUpdateInfo: ['Updated Nov 26, 2026'],
              tradeDetailTable: { rows: [{ time: '08:15:00', price: '$500.10', shareVolume: '100' }] },
            }
          : {
              message: ['Updated Nov 26, 2026'],
              rows: [{ nlsTime: '10:15:00', nlsPrice: '$500.10', nlsShareVolume: '100' }],
            },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const etfTicks = await publicTrades('us', 'SPY');
  assert.equal(requests.length, 2);
  assert.match(requests[0], /assetclass=stocks/);
  assert.match(requests[1], /assetclass=etf/);
  assert.equal(etfTicks.length, 1);
  assert.equal(etfTicks[0].price, 500.1);
});

// ---------------------------------------------------------------------------
// 4. Session / timezone clamping & resample / screenCutoff
// ---------------------------------------------------------------------------

test('markets & resample & screenCutoff: clamps KR/US sessions across KST, EST/EDT, and DST transitions', () => {
  const f30m = timeframe('30m');
  const f1h = timeframe('1h');
  const f4h = timeframe('4h');
  const fD = timeframe('D');

  // KR: 08:00, 09:00, 15:30 KST session cuts
  const krPre = candleStart(f30m, ts('2026-11-26T08:40:00+09:00'), 'kr');
  assert.equal(krPre, ts('2026-11-26T08:30:00+09:00'));
  assert.equal(candleEnd(f30m, krPre, 'kr'), ts('2026-11-26T09:00:00+09:00'));

  const krClose1h = candleStart(f1h, ts('2026-11-26T15:10:00+09:00'), 'kr');
  assert.equal(krClose1h, ts('2026-11-26T15:00:00+09:00'));
  assert.equal(candleEnd(f1h, krClose1h, 'kr'), ts('2026-11-26T15:30:00+09:00')); // clamped to 30m

  const krClose4h = candleStart(f4h, ts('2026-11-26T13:30:00+09:00'), 'kr');
  assert.equal(krClose4h, ts('2026-11-26T13:00:00+09:00'));
  assert.equal(candleEnd(f4h, krClose4h, 'kr'), ts('2026-11-26T15:30:00+09:00'));

  // US winter EST (-05:00): cuts 04:00, 09:30, 16:00 ET
  const usWinPre1h = candleStart(f1h, ts('2026-01-15T09:15:00-05:00'), 'us');
  assert.equal(usWinPre1h, ts('2026-01-15T09:00:00-05:00'));
  assert.equal(candleEnd(f1h, usWinPre1h, 'us'), ts('2026-01-15T09:30:00-05:00'));

  const usWinReg4h = candleStart(f4h, ts('2026-01-15T14:00:00-05:00'), 'us');
  assert.equal(usWinReg4h, ts('2026-01-15T13:30:00-05:00'));
  assert.equal(candleEnd(f4h, usWinReg4h, 'us'), ts('2026-01-15T16:00:00-05:00'));

  // US summer EDT (-04:00) & DST spring-forward (2026-03-08) / fall-back (2026-11-01)
  const usSumReg1h = candleStart(f1h, ts('2026-07-15T10:15:00-04:00'), 'us');
  assert.equal(usSumReg1h, ts('2026-07-15T09:30:00-04:00'));
  assert.equal(tradingDay(ts('2026-03-08T23:30:00-04:00'), 'us'), ts('2026-03-08T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-11-01T23:30:00-05:00'), 'us'), ts('2026-11-01T00:00:00Z'));

  // resample clamps to [from, to] and aggregates per KR session
  const resampled = resample(
    [
      { time: ts('2026-11-26T08:45:00+09:00'), open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: ts('2026-11-26T09:00:00+09:00'), open: 101, high: 105, low: 100, close: 104, volume: 20 },
      { time: ts('2026-11-26T09:30:00+09:00'), open: 104, high: 106, low: 103, close: 105, volume: 30 },
      { time: ts('2026-11-26T10:00:00+09:00'), open: 105, high: 107, low: 104, close: 106, volume: 40 },
    ],
    f1h,
    'kr',
    ts('2026-11-26T09:00:00+09:00'),
    ts('2026-11-26T09:59:59+09:00'),
  );
  assert.deepEqual(resampled, [{
    time: ts('2026-11-26T09:00:00+09:00'),
    open: 101,
    high: 106,
    low: 100,
    close: 105,
    volume: 50,
  }]);

  // screenCutoff shifts daily stock boundary by +4h (20:00 local -> next day label eligible)
  assert.equal(screenCutoff('kr', 'D', ts('2026-11-26T19:59:59+09:00')), ts('2026-11-26T00:00:00Z'));
  assert.equal(screenCutoff('kr', 'D', ts('2026-11-26T20:00:00+09:00')), ts('2026-11-27T00:00:00Z'));
  assert.equal(screenCutoff('us', 'D', ts('2026-11-26T20:00:00-05:00')), ts('2026-11-27T00:00:00Z'));
  assert.equal(screenCutoff('crypto', 'D', ts('2026-11-26T20:00:00Z')), ts('2026-11-26T00:00:00Z'));
  assert.equal(candleStart(fD, ts('2026-11-26T20:00:00+09:00'), 'kr'), ts('2026-11-26T00:00:00Z'));
});

// ---------------------------------------------------------------------------
// 5. AbortSignal handling (pre-aborted, in-flight without fallback, shutdown)
// ---------------------------------------------------------------------------

test('AbortSignal: pre-aborted signal short-circuits fetch across catalog, stockBars, publicBook, and publicTrades', async t => {
  const { catalog, searchSymbols } = await loadFreshCatalog();
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1;
    throw new Error('fetch should not be called when already aborted');
  });

  const controller = new AbortController();
  controller.abort();

  await assert.rejects(() => catalog('kr', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => searchSymbols('us', 'AAPL', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => stockBars('kr', '005930', 'D', 1, 2, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => stockBars('us', 'AAPL', 'D', 1, 2, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => publicBook('us', 'AAPL', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => publicBook('kr', '005930', { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => publicTrades('kr', '005930', undefined, { signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => publicTrades('us', 'AAPL', undefined, { signal: controller.signal }), { name: 'AbortError' });

  assert.equal(fetchCalls, 0);
});

test('AbortSignal: in-flight abort cancels pending fetch without fallback and respects catalog shutdown signal', async t => {
  // 1. stockBars(kr) aborted during Npay request must NOT fall back to Yahoo
  {
    const seen = [];
    t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch(url => seen.push(url)));
    const controller = new AbortController();
    const promise = stockBars('kr', '005930', 'D', 1000, 2000, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(() => promise, { name: 'AbortError' });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /^https:\/\/api\.stock\.naver\.com\/chart\/domestic\/item\/005930\/day/);
  }

  // 2. stockBars(us) aborted during Yahoo request must NOT fall back to Npay US
  {
    const seen = [];
    t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch(url => seen.push(url)));
    const controller = new AbortController();
    const promise = stockBars('us', 'AAPL', 'D', 1000, 2000, { signal: controller.signal });
    setTimeout(() => controller.abort('user-cancel'), 10);
    await assert.rejects(() => promise, err => err?.name === 'AbortError');
    assert.equal(seen.length, 1);
    assert.match(seen[0], /^https:\/\/query1\.finance\.yahoo\.com\/v8\/finance\/chart\/AAPL/);
  }

  // 3. publicTrades(us) aborted during stocks request must NOT retry assetclass=etf
  {
    const seen = [];
    t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch(url => seen.push(url)));
    const controller = new AbortController();
    const promise = publicTrades('us', 'SPY', undefined, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(() => promise, { name: 'AbortError' });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /assetclass=stocks/);
  }

  // 4. publicBook(us) aborted during Cboe request
  {
    t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch());
    const controller = new AbortController();
    const promise = publicBook('us', 'AAPL', { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(() => promise, { name: 'AbortError' });
  }

  // 5. catalog shutdown signal aborts in-flight catalog(kr) with normalized AbortError and does not poison subsequent load
  {
    const { catalog, setCatalogShutdownSignal, clearCatalogShutdownSignal } = await loadFreshCatalog();
    const shutdown = new AbortController();
    setCatalogShutdownSignal(shutdown.signal);
    t.mock.method(globalThis, 'fetch', createAbortAwarePendingFetch());

    const pending = catalog('kr');
    setTimeout(() => shutdown.abort('engine-stopping'), 10);
    await assert.rejects(
      () => pending,
      err => err instanceof DOMException && err.name === 'AbortError',
    );
    clearCatalogShutdownSignal(shutdown.signal);

    t.mock.method(globalThis, 'fetch', async url => {
      const zip = serveKrMasterZip(String(url));
      if (zip) return zip;
      throw new Error('Unexpected URL: ' + url);
    });
    const rows = await catalog('kr');
    assert.ok(rows.some(r => r.symbol === '005930' && r.name === '삼성전자'));
  }
});
