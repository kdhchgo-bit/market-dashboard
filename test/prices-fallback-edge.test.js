import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { cryptoBars, publicBook, stockBars } from '../feeds/public-prices.mjs';
import { timeframe } from '../src/markets.js';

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
      makeMstLine('069500', 'KR7069500007', 'KODEX 200', 'EF'),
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

function easternStampNow() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/New_York',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date());
}

// ---------------------------------------------------------------------------
// 1. stockBars (kr & us): fallback on invalid/malformed payloads, Yahoo errors,
//    and timestamp alignment
// ---------------------------------------------------------------------------

test('stockBars(kr): Npay invalid JSON and non-array / missing-date payloads fall back to Yahoo Finance', async t => {
  const from = Date.parse('2026-11-24T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T23:59:59Z') / 1000;

  // Case 1: Npay returns invalid JSON (HTTP 200) -> SyntaxError -> falls back to Yahoo (.KS)
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/day')) {
      return new Response('{broken-json', { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/005930.KS')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [Date.parse('2026-11-25T15:00:00Z') / 1000], // 2026-11-26 00:00 KST
            indicators: { quote: [{ open: [70000], high: [71000], low: [69500], close: [70500], volume: [100000] }] },
          }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fromInvalidJson = await stockBars('kr', '005930', 'D', from, to);
  assert.equal(fromInvalidJson.source, 'Yahoo Finance');
  assert.deepEqual(fromInvalidJson.bars, [
    {
      time: Date.parse('2026-11-26T00:00:00Z') / 1000,
      open: 70000,
      high: 71000,
      low: 69500,
      close: 70500,
      volume: 100000,
    },
  ]);

  // Case 2: Npay returns non-array JSON object -> TypeError on rows.map -> falls back to Yahoo (.KQ)
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/035720/day')) {
      return Response.json({ error: 'unexpected payload shape' });
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/035720.KQ')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [Date.parse('2026-11-26T00:00:00Z') / 1000],
            indicators: { quote: [{ open: [40000], high: [41000], low: [39500], close: [40500], volume: [5000] }] },
          }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fromNonArray = await stockBars('kr', '035720', 'D', from, to);
  assert.equal(fromNonArray.source, 'Yahoo Finance');
  assert.equal(fromNonArray.bars.length, 1);
  assert.equal(fromNonArray.bars[0].close, 40500);

  // Case 3: Npay candle row missing localDate/localDateTime -> TypeError in koreanTime -> falls back to Yahoo
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/day')) {
      return Response.json([{ openPrice: 70000, highPrice: 71000, lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: 1 }]);
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/005930.KS')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [Date.parse('2026-11-26T00:00:00Z') / 1000],
            indicators: { quote: [{ open: [70100], high: [71100], low: [69900], close: [70800], volume: [200] }] },
          }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fromMissingDate = await stockBars('kr', '005930', 'D', from, to);
  assert.equal(fromMissingDate.source, 'Yahoo Finance');
  assert.equal(fromMissingDate.bars[0].close, 70800);
});

test('stockBars(kr): all-malformed Npay candle array filters to empty and falls back to Yahoo; partial malformed rows are filtered', async t => {
  const from = Date.parse('2026-11-25T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T23:59:59Z') / 1000;

  // All rows filtered by Number.isFinite guard -> naverKorea returns [] -> stockBars continues to Yahoo
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/day')) {
      return Response.json([
        { localDate: 'bad-date', openPrice: 70000, highPrice: 71000, lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: 10 },
        { localDate: '20261126', openPrice: null, highPrice: 71000, lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: 10 },
        { localDate: '20261126', openPrice: 70000, highPrice: '71000', lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: 10 },
        { localDate: '20261126', openPrice: 70000, highPrice: 71000, lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: null },
      ]);
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/005930.KS')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [Date.parse('2026-11-26T00:00:00Z') / 1000],
            indicators: { quote: [{ open: [70000], high: [71200], low: [69800], close: [70900], volume: [400] }] },
          }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const allFilteredFallback = await stockBars('kr', '005930', 'D', from, to);
  assert.equal(allFilteredFallback.source, 'Yahoo Finance');
  assert.equal(allFilteredFallback.bars.length, 1);
  assert.equal(allFilteredFallback.bars[0].close, 70900);

  // If Npay filters to [] AND Yahoo fails with error JSON, stockBars returns the recorded empty Npay result cleanly
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zip = serveKrMasterZip(href);
    if (zip) return zip;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/day')) {
      return Response.json([
        { localDate: '20261126', openPrice: null, highPrice: 71000, lowPrice: 69000, closePrice: 70500, accumulatedTradingVolume: 10 },
      ]);
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/005930.KS')) {
      return Response.json({ chart: { result: null, error: { description: 'Not Found' } } });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const emptyWhenYahooErrors = await stockBars('kr', '005930', 'D', from, to);
  assert.deepEqual(emptyWhenYahooErrors, { bars: [], source: 'Npay 증권' });

  // Mixed valid + malformed rows in Npay kr: only valid rows survive and Npay wins
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/item/005930/day')) {
      return Response.json([
        { localDate: 'bad-date', openPrice: 1, highPrice: 2, lowPrice: 1, closePrice: 2, accumulatedTradingVolume: 1 },
        { localDate: '20261126', openPrice: 70000, highPrice: 71000, lowPrice: 69500, closePrice: 70400, accumulatedTradingVolume: 1234 },
      ]);
    }
    throw new Error('Yahoo should not be called when Npay has valid bars: ' + href);
  });

  const mixedValid = await stockBars('kr', '005930', 'D', from, to);
  assert.equal(mixedValid.source, 'Npay 증권');
  assert.deepEqual(mixedValid.bars, [
    {
      time: Date.parse('2026-11-26T00:00:00Z') / 1000,
      open: 70000,
      high: 71000,
      low: 69500,
      close: 70400,
      volume: 1234,
    },
  ]);
});

test('stockBars(us): Yahoo missing chart.result[0] / error JSON falls back to Npay US or throws clean error', async t => {
  const from = Date.parse('2026-11-25T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T23:59:59Z') / 1000;

  // Case 1: Yahoo returns chart.error JSON with result: null -> falls back to Npay US
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/AAPL')) {
      return Response.json({
        chart: { result: null, error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } },
      });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/item/AAPL.O/day')) {
      return Response.json([
        { localDate: '20261125', openPrice: 230, highPrice: 234, lowPrice: 229, closePrice: 233, accumulatedTradingVolume: 9000 },
      ]);
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fallbackToNpay = await stockBars('us', 'AAPL', 'D', from, to);
  assert.equal(fallbackToNpay.source, 'Npay 증권');
  assert.deepEqual(fallbackToNpay.bars, [
    {
      time: Date.parse('2026-11-25T00:00:00Z') / 1000,
      open: 230,
      high: 234,
      low: 229,
      close: 233,
      volume: 9000,
    },
  ]);

  // Case 2: Yahoo chart.result[0] missing with error.description AND Npay US fails (not found / malformed) -> throws Yahoo error description
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return Response.json({
        chart: { result: [], error: { description: 'Yahoo Finance custom error description' } },
      });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({ items: [] });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  await assert.rejects(
    stockBars('us', 'ZZZZ', 'D', from, to),
    err => err instanceof Error && err.message === 'Yahoo Finance custom error description',
  );

  // Case 3: Yahoo chart missing both result and error.description AND Npay US returns invalid JSON -> throws clean default Yahoo error
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return Response.json({ chart: {} });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return new Response('{bad-json', { status: 200 });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  await assert.rejects(
    stockBars('us', 'ZZZZ', 'D', from, to),
    err => err instanceof Error && err.message === 'Yahoo Finance 종목 조회 실패',
  );

  // Case 4: Yahoo returns invalid JSON -> falls back to Npay US; if Npay US candleList is malformed -> throws SyntaxError from first source
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('<html>bad gateway</html>', { status: 200 });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/ITEM/NASDAQ/AAPL.O/interval/5')) {
      return Response.json({ candleList: null });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  await assert.rejects(
    stockBars('us', 'AAPL', '15m', from, to),
    err => err instanceof SyntaxError,
  );
});

test('stockBars timestamp alignment across Yahoo (5m, 1h, D) and Npay (kr 15m/D, us 15m)', async t => {
  // 1. US Yahoo 5m: drops unaligned timestamps (t % 300 !== 0) and non-finite OHLC, preserves null volume as undefined
  const t0 = Date.parse('2026-11-25T14:30:00Z') / 1000; // divisible by 300 and 1800 and 3600
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    assert.match(href, /interval=5m/);
    return Response.json({
      chart: {
        result: [{
          timestamp: [t0, t0 + 17, t0 + 300, t0 + 600],
          indicators: {
            quote: [{
              open: [230, 231, 232, null],
              high: [232, 233, 234, 235],
              low: [229, 230, 231, 232],
              close: [231, 232, 233, 234],
              volume: [100, 200, null, 400],
            }],
          },
        }],
      },
    });
  });

  const us5m = await stockBars('us', 'BRK.B', '5m', t0, t0 + 900);
  assert.equal(us5m.source, 'Yahoo Finance');
  assert.deepEqual(us5m.bars, [
    { time: t0, open: 230, high: 232, low: 229, close: 231, volume: 100 },
    { time: t0 + 300, open: 232, high: 234, low: 231, close: 233, volume: undefined },
  ]);

  // 2. US Yahoo 1h: requests interval=30m, filters % 1800 !== 0, aggregates into 3600s buckets
  const h0 = Date.parse('2026-11-25T14:00:00Z') / 1000;
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    assert.match(href, /interval=30m/);
    return Response.json({
      chart: {
        result: [{
          timestamp: [h0, h0 + 900, h0 + 1800, h0 + 3600],
          indicators: {
            quote: [{
              open: [100, 999, 102, 105],
              high: [103, 999, 106, 108],
              low: [99, 999, 101, 104],
              close: [102, 999, 104, 107],
              volume: [10, 500, 20, 30],
            }],
          },
        }],
      },
    });
  });

  const us1h = await stockBars('us', 'AAPL', '1h', h0, h0 + 3600);
  assert.deepEqual(us1h.bars, [
    { time: h0, open: 100, high: 106, low: 99, close: 104, volume: 30 },
    { time: h0 + 3600, open: 105, high: 108, low: 104, close: 107, volume: 30 },
  ]);

  // 3. US Yahoo D: aligns timestamps to America/New_York tradingDay midnight UTC
  //    2026-11-26T04:30:00Z is 2026-11-25 23:30:00 EST -> tradingDay 2026-11-25T00:00:00Z
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /interval=1d/);
    return Response.json({
      chart: {
        result: [{
          timestamp: [Date.parse('2026-11-26T04:30:00Z') / 1000],
          indicators: { quote: [{ open: [10], high: [12], low: [9], close: [11], volume: [50] }] },
        }],
      },
    });
  });

  const usDaily = await stockBars('us', 'AAPL', 'D', Date.parse('2026-11-25T00:00:00Z') / 1000, Date.parse('2026-11-26T23:59:59Z') / 1000);
  assert.equal(usDaily.bars[0].time, Date.parse('2026-11-25T00:00:00Z') / 1000);

  // 4. KR Npay intraday 15m: aggregates 5m KST bars into 900s UTC-aligned buckets and sends KST query params
  let krUrl;
  const krFrom = Date.parse('2026-11-26T00:00:00Z') / 1000; // 09:00 KST
  const krTo = Date.parse('2026-11-26T00:25:00Z') / 1000; // 09:25 KST
  t.mock.method(globalThis, 'fetch', async url => {
    krUrl = String(url);
    return Response.json([
      { localDateTime: '202611260900', openPrice: 70000, highPrice: 70200, lowPrice: 69900, currentPrice: 70100, accumulatedTradingVolume: 10 },
      { localDateTime: '202611260905', openPrice: 70100, highPrice: 70500, lowPrice: 70000, currentPrice: 70400, accumulatedTradingVolume: 25 },
      { localDateTime: '202611260915', openPrice: 70400, highPrice: 70600, lowPrice: 70300, currentPrice: 70500, accumulatedTradingVolume: 15 },
    ]);
  });

  const kr15m = await stockBars('kr', '005930', '15m', krFrom, krTo);
  assert.match(krUrl, /startDateTime=202611260900/);
  assert.match(krUrl, /endDateTime=202611260925/);
  assert.equal(kr15m.source, 'Npay 증권');
  assert.deepEqual(kr15m.bars, [
    { time: Date.parse('2026-11-26T00:00:00Z') / 1000, open: 70000, high: 70500, low: 69900, close: 70400, volume: 35 },
    { time: Date.parse('2026-11-26T00:15:00Z') / 1000, open: 70400, high: 70600, low: 70300, close: 70500, volume: 15 },
  ]);

  // 5. US Npay intraday 15m fallback: requests /interval/5, sorts + deduplicates, and aggregates to 900s
  const usFrom = Date.parse('2026-11-25T14:30:00Z') / 1000;
  const usTo = Date.parse('2026-11-25T14:50:00Z') / 1000;
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('yahoo unavailable', { status: 503 });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/ITEM/NASDAQ/AAPL.O/interval/5')) {
      return Response.json({
        candleList: [
          { tradeAt: '2026-11-25T14:35:00Z', openPrice: 231, highPrice: 235, lowPrice: 230, closePrice: 234, tradingVolume: 20 },
          { tradeAt: '2026-11-25T14:30:00Z', openPrice: 230, highPrice: 232, lowPrice: 229, closePrice: 231, tradingVolume: 10 },
          { tradeAt: '2026-11-25T14:45:00Z', openPrice: 234, highPrice: 236, lowPrice: 233, closePrice: 235, tradingVolume: 30 },
        ],
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const usNpay15m = await stockBars('us', 'AAPL', '15m', usFrom, usTo);
  assert.equal(usNpay15m.source, 'Npay 증권');
  assert.deepEqual(usNpay15m.bars, [
    { time: usFrom, open: 230, high: 235, low: 229, close: 234, volume: 30 },
    { time: usFrom + 900, open: 234, high: 236, low: 233, close: 235, volume: 30 },
  ]);
});

// ---------------------------------------------------------------------------
// 2. cryptoBars (upbit, spot, crypto): multi-page/range handling,
//    NaN/null OHLCV filtering, and empty response handling
// ---------------------------------------------------------------------------

test('cryptoBars(upbit, spot, crypto): multi-page pagination, 8-page partial-candle trim, and range limits', async t => {
  // A. Upbit 2-page pagination for custom 10m frame over 1m source candles
  const upbitBase = Date.parse('2026-11-26T00:00:00Z') / 1000;
  const upbitFrom = upbitBase;
  const upbitTo = upbitBase + 249 * 60;
  const upbitCalls = [];

  const makeUpbitRowsDesc = (startIdx, count) => {
    const out = [];
    for (let i = startIdx + count - 1; i >= startIdx; i--) {
      const iso = new Date((upbitBase + i * 60) * 1000).toISOString().slice(0, 19);
      out.push({
        candle_date_time_utc: iso,
        opening_price: 100 + i,
        high_price: 101 + i,
        low_price: 99 + i,
        trade_price: 100.5 + i,
        candle_acc_trade_volume: 1 + i,
      });
    }
    return out;
  };

  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(String(url));
    upbitCalls.push(u.searchParams.get('to'));
    if (upbitCalls.length === 1) {
      return Response.json(makeUpbitRowsDesc(50, 200)); // 50..249
    }
    if (upbitCalls.length === 2) {
      return Response.json(makeUpbitRowsDesc(0, 50)); // 0..49
    }
    throw new Error('Unexpected extra Upbit page call');
  });

  const upbitPaged = await cryptoBars('upbit', 'KRW-BTC', '1m', upbitFrom, upbitTo, timeframe('10m'));
  assert.equal(upbitCalls.length, 2);
  assert.equal(upbitCalls[1], new Date((upbitBase + 50 * 60) * 1000).toISOString());
  assert.equal(upbitPaged.length, 250);
  assert.equal(upbitPaged[0].time, upbitFrom);
  assert.equal(upbitPaged.at(-1).time, upbitTo);

  // B. Upbit 8-page cap trims incomplete oldest custom candle when bars[0].time > from and not aligned to frame
  //    Each page has 200 1m bars -> 8 pages = 1600 bars.
  //    Pick oldest bar at 00:02Z with 10m frame -> candleStart is 00:00Z < 00:02Z -> drops 00:02Z..00:09Z (8 bars).
  const capFrom = Date.parse('2026-11-25T00:00:00Z') / 1000;
  const firstBarTime = Date.parse('2026-11-26T00:02:00Z') / 1000;
  const capTo = firstBarTime + (8 * 200 - 1) * 60;
  let pageIndex = 0;

  t.mock.method(globalThis, 'fetch', async () => {
    const startOffset = (7 - pageIndex) * 200;
    pageIndex += 1;
    const rows = [];
    for (let i = startOffset + 199; i >= startOffset; i--) {
      rows.push({
        candle_date_time_utc: new Date((firstBarTime + i * 60) * 1000).toISOString().slice(0, 19),
        opening_price: 100,
        high_price: 101,
        low_price: 99,
        trade_price: 100,
        candle_acc_trade_volume: 1,
      });
    }
    return Response.json(rows);
  });

  const trimmed = await cryptoBars('upbit', 'KRW-BTC', '1m', capFrom, capTo, timeframe('10m'));
  assert.equal(pageIndex, 8);
  assert.equal(trimmed.length, 1600 - 8);
  assert.equal(trimmed[0].time, Date.parse('2026-11-26T00:10:00Z') / 1000);

  // C. Binance spot & crypto multi-page pagination + endpoint/limit checks
  for (const [market, expectedHost] of [['spot', 'https://api.binance.com/api/v3/klines'], ['crypto', 'https://fapi.binance.com/fapi/v1/klines']]) {
    const sec = 3600;
    const bFrom = Date.parse('2026-10-01T00:00:00Z') / 1000;
    const bTo = bFrom + 1199 * sec;
    const seen = [];

    const makeKlines = (startIdx, count) => {
      const out = [];
      for (let i = startIdx; i < startIdx + count; i++) {
        out.push([(bFrom + i * sec) * 1000, '100', '105', '99', '102', '12.5']);
      }
      return out;
    };

    t.mock.method(globalThis, 'fetch', async url => {
      const href = String(url);
      assert.ok(href.startsWith(expectedHost), `expected ${expectedHost}, got ${href}`);
      const u = new URL(href);
      seen.push({
        interval: u.searchParams.get('interval'),
        limit: u.searchParams.get('limit'),
        endTime: u.searchParams.get('endTime'),
      });
      if (seen.length === 1) return Response.json(makeKlines(200, 1000));
      if (seen.length === 2) return Response.json(makeKlines(0, 200));
      throw new Error('Unexpected extra Binance page call');
    });

    const bars = await cryptoBars(market, 'BTCUSDT', '1h', bFrom, bTo, timeframe('2h'));
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], { interval: '1h', limit: '1000', endTime: String(bTo * 1000) });
    assert.deepEqual(seen[1], { interval: '1h', limit: '201', endTime: String((bFrom + 200 * sec - 1) * 1000) });
    assert.equal(bars.length, 1200);
    assert.equal(bars[0].time, bFrom);
    assert.equal(bars.at(-1).time, bTo);
  }

  // D. Break guard when exchange returns a page with page[0].time > end
  let guardCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    guardCalls += 1;
    return Response.json([[2000000000000, '1', '2', '1', '2', '3']]);
  });
  const guarded = await cryptoBars('spot', 'BTCUSDT', '1h', 1700000000, 1700003600, timeframe('2h'));
  assert.equal(guardCalls, 1);
  assert.deepEqual(guarded, []);
});

test('cryptoBars(upbit, spot, crypto): NaN/null OHLCV handling and empty / invalid JSON responses', async t => {
  const from = Date.parse('2026-11-26T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T00:05:00Z') / 1000;

  // Upbit: rows with null/invalid candle_date_time_utc yield NaN time and are filtered out;
  // valid-timestamp rows keep numeric or null OHLCV fields as mapped.
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { candle_date_time_utc: '2026-11-26T00:02:00', opening_price: 100, high_price: 105, low_price: 98, trade_price: 102, candle_acc_trade_volume: 4 },
    { candle_date_time_utc: '2026-11-26T00:01:00', opening_price: null, high_price: 104, low_price: 97, trade_price: 101, candle_acc_trade_volume: null },
    { candle_date_time_utc: null, opening_price: 99, high_price: 100, low_price: 98, trade_price: 99, candle_acc_trade_volume: 1 },
    { candle_date_time_utc: 'not-a-timestamp', opening_price: 99, high_price: 100, low_price: 98, trade_price: 99, candle_acc_trade_volume: 1 },
    { candle_date_time_utc: '2026-11-25T23:59:00', opening_price: 90, high_price: 95, low_price: 89, trade_price: 94, candle_acc_trade_volume: 2 },
  ]));

  const upbitBars = await cryptoBars('upbit', 'KRW-BTC', '1m', from, to);
  assert.deepEqual(upbitBars, [
    { time: from + 60, open: null, high: 104, low: 97, close: 101, volume: null },
    { time: from + 120, open: 100, high: 105, low: 98, close: 102, volume: 4 },
  ]);

  // Binance spot & crypto: null/NaN/out-of-range row[0] timestamps are filtered out;
  // non-numeric OHLCV strings coerce to NaN via unary +, null coerces to 0 via unary +.
  for (const market of ['spot', 'crypto']) {
    t.mock.method(globalThis, 'fetch', async () => Response.json([
      [null, '100', '101', '99', '100', '1'],
      ['bad-ts', '100', '101', '99', '100', '1'],
      [(from - 60) * 1000, '100', '101', '99', '100', '1'],
      [from * 1000, 'NaN', '105', null, '102', 'bad-vol'],
      [(from + 60) * 1000, '102', '106', '101', '105', '7.5'],
    ]));

    const binanceBars = await cryptoBars(market, 'BTCUSDT', '1m', from, to);
    assert.equal(binanceBars.length, 2);
    assert.equal(binanceBars[0].time, from);
    assert.ok(Number.isNaN(binanceBars[0].open));
    assert.equal(binanceBars[0].high, 105);
    assert.equal(binanceBars[0].low, 0);
    assert.equal(binanceBars[0].close, 102);
    assert.ok(Number.isNaN(binanceBars[0].volume));
    assert.deepEqual(binanceBars[1], {
      time: from + 60,
      open: 102,
      high: 106,
      low: 101,
      close: 105,
      volume: 7.5,
    });
  }

  // Empty responses across all 3 markets (including empty 2nd page during pagination) + invalid JSON rejection
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  assert.deepEqual(await cryptoBars('upbit', 'KRW-BTC', '1m', from, to), []);
  assert.deepEqual(await cryptoBars('spot', 'BTCUSDT', '1m', from, to), []);
  assert.deepEqual(await cryptoBars('crypto', 'BTCUSDT', 'D', from, to), []);

  let pageNo = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    pageNo += 1;
    if (pageNo === 1) {
      return Response.json(
        Array.from({ length: 200 }, (_, i) => ({
          candle_date_time_utc: new Date((from + (199 - i) * 60) * 1000).toISOString().slice(0, 19),
          opening_price: 100,
          high_price: 101,
          low_price: 99,
          trade_price: 100,
          candle_acc_trade_volume: 1,
        })),
      );
    }
    return Response.json([]);
  });
  const stoppedAtEmptySecondPage = await cryptoBars('upbit', 'KRW-BTC', '1m', from - 600, from + 199 * 60, timeframe('5m'));
  assert.equal(pageNo, 2);
  assert.equal(stoppedAtEmptySecondPage.length, 200);

  for (const market of ['upbit', 'spot', 'crypto']) {
    t.mock.method(globalThis, 'fetch', async () => new Response('{not-json', { status: 200 }));
    await assert.rejects(
      cryptoBars(market, market === 'upbit' ? 'KRW-BTC' : 'BTCUSDT', '1m', from, to),
      err => err instanceof SyntaxError,
    );
  }
});

// ---------------------------------------------------------------------------
// 3. publicBook (us, kr, upbit, spot, crypto): malformed JSON, partial levels,
//    and zero spread handling
// ---------------------------------------------------------------------------

test('publicBook rejects malformed JSON across us, kr, upbit, spot, crypto', async t => {
  const cases = [
    ['us', 'AAPL'],
    ['kr', '005930'],
    ['upbit', 'KRW-BTC'],
    ['spot', 'BTCUSDT'],
    ['crypto', 'BTCUSDT'],
  ];

  // Unparseable JSON body -> SyntaxError across all 5 markets
  for (const [market, symbol] of cases) {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>not json', { status: 200 }));
    await assert.rejects(
      publicBook(market, symbol),
      err => err instanceof SyntaxError,
    );
  }

  // Null JSON payload -> TypeError across all 5 markets
  for (const [market, symbol] of cases) {
    t.mock.method(globalThis, 'fetch', async () => Response.json(null));
    await assert.rejects(
      publicBook(market, symbol),
      err => err instanceof TypeError,
    );
  }

  // Upbit malformed array element (missing orderbook_units) -> TypeError
  t.mock.method(globalThis, 'fetch', async () => Response.json([{}]));
  await assert.rejects(publicBook('upbit', 'KRW-BTC'), err => err instanceof TypeError);

  // US malformed object without data -> returns empty message payload with retryMs 60000
  t.mock.method(globalThis, 'fetch', async () => Response.json({ unexpected: true }));
  const usMalformedObj = await publicBook('us', 'AAPL');
  assert.deepEqual(usMalformedObj.bids, []);
  assert.deepEqual(usMalformedObj.asks, []);
  assert.equal(usMalformedObj.retryMs, 60000);
});

test('publicBook handles partial levels and filters non-positive/NaN levels across markets', async t => {
  const nowEt = easternStampNow();

  // US (Cboe EDGX): bids-only with invalid/zero/negative entries filtered; asks omitted
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    success: true,
    data: {
      symbol: 'AAPL',
      timestamp: nowEt,
      bids: [
        [0, '230.00'],
        [-5, '229.50'],
        [10, '0'],
        [10, 'bad'],
        [null, '229.00'],
        [15, '228.50'],
        [25, '229.25'],
      ],
      asks: null,
    },
  }));
  const usPartial = await publicBook('us', 'AAPL');
  assert.equal(usPartial.source, 'Cboe EDGX');
  assert.deepEqual(usPartial.bids, [[229.25, 25], [228.5, 15]]);
  assert.deepEqual(usPartial.asks, []);

  // KR (Npay): asks-only with invalid/zero/NaN entries filtered; bidLevels omitted
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    askLevels: [
      { price: 0, volume: 10 },
      { price: 70500, volume: 0 },
      { price: null, volume: 5 },
      { price: 'abc', volume: 5 },
      { price: 70200, volume: 30 },
      { price: 70100, volume: 12 },
    ],
  }));
  const krPartial = await publicBook('kr', '005930');
  assert.equal(krPartial.source, 'Npay 증권 · 10호가 스냅샷');
  assert.deepEqual(krPartial.bids, []);
  assert.deepEqual(krPartial.asks, [[70100, 12], [70200, 30]]);

  // Upbit: partial orderbook_units (bid-only / zeroed ask) mapped directly
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    {
      orderbook_units: [
        { bid_price: 135000000, bid_size: 0.4, ask_price: 0, ask_size: 0 },
        { bid_price: 134900000, bid_size: 1.2 },
      ],
    },
  ]));
  const upbitPartial = await publicBook('upbit', 'KRW-BTC');
  assert.equal(upbitPartial.source, '업비트 호가');
  assert.deepEqual(upbitPartial.bids, [[135000000, 0.4], [134900000, 1.2]]);
  assert.deepEqual(upbitPartial.asks, [[0, 0], [undefined, undefined]]);

  // Spot & Crypto: partial one-sided books preserved
  for (const [market, expectedSource] of [['spot', 'Binance 현물 · 100호가'], ['crypto', 'Binance USDⓈ-M · 100호가']]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      bids: [['95000.00', '1.25']],
      asks: [],
    }));
    const book = await publicBook(market, 'BTCUSDT');
    assert.equal(book.source, expectedSource);
    assert.deepEqual(book.bids, [['95000.00', '1.25']]);
    assert.deepEqual(book.asks, []);
  }
});

test('publicBook preserves zero-spread (locked) best bid/ask across us, kr, upbit, spot, crypto', async t => {
  const nowEt = easternStampNow();

  // US zero spread: best bid 230.00 === best ask 230.00
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    success: true,
    data: {
      symbol: 'AAPL',
      timestamp: nowEt,
      bids: [[8, '229.50'], [12, '230.00']],
      asks: [[9, '230.50'], [6, '230.00']],
    },
  }));
  const usZero = await publicBook('us', 'AAPL');
  assert.deepEqual(usZero.bids, [[230, 12], [229.5, 8]]);
  assert.deepEqual(usZero.asks, [[230, 6], [230.5, 9]]);
  assert.equal(usZero.bids[0][0], usZero.asks[0][0]);
  assert.equal(usZero.retryMs, 10000);

  // KR zero spread: best bid 70000 === best ask 70000
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    bidLevels: [{ price: 69900, volume: 20 }, { price: 70000, volume: 10 }],
    askLevels: [{ price: 70100, volume: 15 }, { price: 70000, volume: 5 }],
  }));
  const krZero = await publicBook('kr', '005930');
  assert.deepEqual(krZero.bids, [[70000, 10], [69900, 20]]);
  assert.deepEqual(krZero.asks, [[70000, 5], [70100, 15]]);
  assert.equal(krZero.bids[0][0], krZero.asks[0][0]);

  // Upbit zero spread: bid_price === ask_price
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    {
      orderbook_units: [
        { bid_price: 135000000, bid_size: 0.5, ask_price: 135000000, ask_size: 0.75 },
      ],
    },
  ]));
  const upbitZero = await publicBook('upbit', 'KRW-BTC');
  assert.deepEqual(upbitZero.bids, [[135000000, 0.5]]);
  assert.deepEqual(upbitZero.asks, [[135000000, 0.75]]);
  assert.equal(upbitZero.bids[0][0], upbitZero.asks[0][0]);

  // Binance spot & crypto zero spread: bids[0][0] === asks[0][0]
  for (const market of ['spot', 'crypto']) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      bids: [['95000.00', '2.0'], ['94999.00', '1.0']],
      asks: [['95000.00', '1.5'], ['95001.00', '3.0']],
    }));
    const binanceZero = await publicBook(market, 'BTCUSDT');
    assert.equal(binanceZero.bids[0][0], '95000.00');
    assert.equal(binanceZero.asks[0][0], '95000.00');
    assert.equal(binanceZero.bids[0][0], binanceZero.asks[0][0]);
  }
});
