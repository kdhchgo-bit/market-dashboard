import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { maekyungTrades, parseUpbit, publicTrades } from '../feeds/public-trades.mjs';
import { cryptoBars, publicBook, stockBars } from '../feeds/public-prices.mjs';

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

function mkMaekyungPage({ isin = 'KR7005930003', day = '2026-11-26', label = '11.26', amp = '&amp;', tableHtml }) {
  return `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">${label} 15:30</a>
    <iframe src="/price/hourly?day=${day}${amp}stock_code=${isin}"></iframe>
    ${tableHtml}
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

function createAbortAwareRejectingFetch(onSignal) {
  return (_url, init) => new Promise((_resolve, reject) => {
    onSignal?.(init?.signal);
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (init?.signal?.aborted) {
      onAbort();
      return;
    }
    init?.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function serveKrMasterZip(href) {
  if (href.includes('kospi_code.mst.zip')) {
    return new Response(makeKrZip('kospi_code.mst', [
      makeMstLine('005930', 'KR7005930003', 'SAMSUNG ELEC', 'ST'),
      makeMstLine('069500', 'KR7069500007', 'KODEX 200', 'EF'),
      makeMstLine('Q500001', 'KR7500001001', 'TEST ETN', 'EN'),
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

// ---------------------------------------------------------------------------
// 1. feeds/public-trades.mjs: parseUpbit & maekyungTrades edge cases
// ---------------------------------------------------------------------------

test('parseUpbit preserves large sequential_id strings and rejects malformed JSON', () => {
  const big1 = '17325504000001234567';
  const big2 = '9007199254740993';
  const payload = `[
    {"timestamp":1732550400500,"trade_price":135000000,"trade_volume":0.25,"ask_bid":"BID","sequential_id":${big1}},
    {"timestamp":1732550400000,"trade_price":134900000,"trade_volume":1.5,"ask_bid":"ASK","sequential_id":${big2}},
    {"timestamp":1732550399000,"trade_price":134800000,"trade_volume":0,"ask_bid":"ASK","sequential_id":0}
  ]`;

  const rows = parseUpbit(payload);
  assert.equal(rows.length, 3);
  assert.strictEqual(rows[0].sequential_id, big1);
  assert.strictEqual(rows[1].sequential_id, big2);
  assert.strictEqual(rows[2].sequential_id, '0');
  assert.strictEqual(rows[0].trade_price, 135000000);
  assert.strictEqual(rows[0].trade_volume, 0.25);

  assert.deepEqual(parseUpbit('[]'), []);
  assert.deepEqual(parseUpbit('{}'), {});
  assert.throws(() => parseUpbit('{"sequential_id":123'), SyntaxError);
});

test('maekyungTrades rejects empty tables, malformed numbers, date rollback, and non-matching ISIN', () => {
  const isin = 'KR7005930003';

  // Empty and missing table
  assert.deepEqual(maekyungTrades(mkMaekyungPage({ isin, tableHtml: '' }), isin), []);
  assert.deepEqual(
    maekyungTrades(mkMaekyungPage({ isin, tableHtml: '<table class="table-stock time line "><tbody></tbody></table>' }), isin),
    [],
  );

  // Malformed numbers, non-integer / unsafe volume, invalid clock, volume < qty
  const malformedTable = `
    <table class="table-stock time line">
      <tbody>
        ${mkMaekyungRow({ time: '10:00:00', price: '-', amount: '10', volume: '100' })}
        ${mkMaekyungRow({ time: '10:00:01', price: '0', amount: '10', volume: '100' })}
        ${mkMaekyungRow({ time: '10:00:02', price: '70,000', amount: 'abc', volume: '100' })}
        ${mkMaekyungRow({ time: '10:00:03', price: '70,000', amount: '0', volume: '100' })}
        ${mkMaekyungRow({ time: '10:00:04', price: '70,000', amount: '10', volume: 'NaN' })}
        ${mkMaekyungRow({ time: '10:00:05', price: '70,000', amount: '10', volume: '9.5' })}
        ${mkMaekyungRow({ time: '10:00:06', price: '70,000', amount: '50', volume: '49' })}
        ${mkMaekyungRow({ time: '10:00:07', price: '70,000', amount: '10', volume: '9,007,199,254,740,992' })}
        ${mkMaekyungRow({ time: '25:00:00', price: '70,000', amount: '10', volume: '100' })}
        ${mkMaekyungRow({ time: '10:01:00', price: '70,500', amount: '20', volume: '1,200' })}
        ${mkMaekyungRow({ time: '10:00:30', price: '70,100', amount: '5', volume: '1,000' })}
      </tbody>
    </table>
  `;
  const validHtml = mkMaekyungPage({ isin, day: '2026-11-26', label: '11.26', tableHtml: malformedTable });
  const parsed = maekyungTrades(validHtml, isin);
  assert.deepEqual(parsed, [
    {
      time: Date.parse('2026-11-26T10:00:30+09:00') / 1000,
      price: 70100,
      qty: 5,
      id: '2026-11-26-0000000000001000',
    },
    {
      time: Date.parse('2026-11-26T10:01:00+09:00') / 1000,
      price: 70500,
      qty: 20,
      id: '2026-11-26-0000000000001200',
    },
  ]);

  // Date rollback: iframe day=2026-11-26 vs #stock_day 11.25
  const rolledBackHtml = mkMaekyungPage({ isin, day: '2026-11-26', label: '11.25', tableHtml: malformedTable });
  assert.deepEqual(maekyungTrades(rolledBackHtml, isin), []);

  // Non-matching ISIN across argument, script stock_code, and iframe stock_code
  assert.deepEqual(maekyungTrades(validHtml, 'KR7000660001'), []);
  assert.deepEqual(maekyungTrades(validHtml.replace("stock_code = 'KR7005930003'", "stock_code = 'KR7000660001'"), isin), []);
  assert.deepEqual(maekyungTrades(validHtml.replace('stock_code=KR7005930003"', 'stock_code=KR7000660001"'), isin), []);
});

// ---------------------------------------------------------------------------
// 2. feeds/public-trades.mjs: publicTrades fetch edge cases
// ---------------------------------------------------------------------------

test('publicTrades(kr) propagates catalog HTTP error before cache warm-up, then handles stock.mk.co.kr HTTP error, abort, and ETF tickSize', async t => {
  // Phase A: catalog('kr') HTTP 502 error before kr catalog is cached
  t.mock.method(globalThis, 'fetch', async () => new Response('bad gateway', { status: 502 }));
  await assert.rejects(
    publicTrades('kr', '005930'),
    err => /HTTP 502/.test(err.message),
  );

  // Phase B: warm kr catalog and test stock.mk.co.kr paths
  let mkHandler;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = String(url);
    const zipResponse = serveKrMasterZip(href);
    if (zipResponse) return zipResponse;
    if (href.startsWith('https://stock.mk.co.kr/price/home/')) {
      return mkHandler(href, init);
    }
    throw new Error('Unexpected fetch URL: ' + href);
  });

  // Unknown symbol returns [] without calling stock.mk.co.kr
  let mkCalls = 0;
  mkHandler = async () => {
    mkCalls += 1;
    return new Response('', { status: 200 });
  };
  assert.deepEqual(await publicTrades('kr', '999999'), []);
  assert.equal(mkCalls, 0);

  // HTTP non-2xx on stock.mk.co.kr throws
  mkHandler = async () => new Response('not found', { status: 404 });
  await assert.rejects(
    publicTrades('kr', '005930'),
    err => err.message === 'stock.mk.co.kr HTTP 404',
  );

  // ETF tickSize annotation (< 2000 => 1, >= 2000 => 5)
  mkHandler = async href => {
    assert.ok(href.endsWith('/KR7069500007'));
    const tableHtml = `<table class="table-stock time line"><tbody>
      ${mkMaekyungRow({ time: '09:05:00', price: '1,990', amount: '10', volume: '100' })}
      ${mkMaekyungRow({ time: '09:06:00', price: '35,200', amount: '20', volume: '200' })}
    </tbody></table>`;
    return new Response(mkMaekyungPage({ isin: 'KR7069500007', tableHtml }), { status: 200 });
  };
  const etfRows = await publicTrades('kr', '069500');
  assert.equal(etfRows.length, 2);
  assert.equal(etfRows[0].tickSize, 1);
  assert.equal(etfRows[1].tickSize, 5);

  // Regular stock does not get tickSize
  mkHandler = async () => {
    const tableHtml = `<table class="table-stock time line"><tbody>
      ${mkMaekyungRow({ time: '09:10:00', price: '71,000', amount: '5', volume: '50' })}
    </tbody></table>`;
    return new Response(mkMaekyungPage({ isin: 'KR7005930003', tableHtml }), { status: 200 });
  };
  const stockRows = await publicTrades('kr', '005930');
  assert.equal(stockRows.length, 1);
  assert.equal('tickSize' in stockRows[0], false);

  // Mid-flight AbortSignal abort on stock.mk.co.kr
  const ac = new AbortController();
  mkHandler = createAbortAwareRejectingFetch();
  const pending = publicTrades('kr', '005930', undefined, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, err => err.name === 'AbortError');
});

test('publicTrades rejects immediately on pre-aborted AbortSignal without calling fetch', async t => {
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1;
    return new Response('[]', { status: 200 });
  });

  const ac = new AbortController();
  ac.abort();

  for (const market of ['upbit', 'spot', 'crypto', 'kr', 'us']) {
    await assert.rejects(
      publicTrades(market, market === 'upbit' ? 'KRW-BTC' : 'BTCUSDT', undefined, { signal: ac.signal }),
      err => err.name === 'AbortError',
    );
  }
  assert.equal(fetchCalls, 0);
});

function upbitTicksJson(rows) {
  return '[' + rows.map(r =>
    `{"timestamp":${r.timestamp},"trade_price":${r.trade_price},"trade_volume":${r.trade_volume},"ask_bid":"${r.ask_bid}","sequential_id":${r.sequential_id}}`
  ).join(',') + ']';
}

test('publicTrades(upbit) handles HTTP non-2xx, cursor pagination, since stop, partial-page HTTP fallback, and mid-flight abort', async t => {
  // Initial page HTTP non-2xx throws
  t.mock.method(globalThis, 'fetch', async () => new Response('rate limit', { status: 429 }));
  await assert.rejects(
    publicTrades('upbit', 'KRW-BTC'),
    err => err.message === 'api.upbit.com HTTP 429',
  );

  // Multi-page pagination with 500-row pages and >53-bit sequential_id string cursor
  const seenUrls = [];
  let page2Behavior = 'ok';
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    seenUrls.push(href);
    const params = new URL(href).searchParams;
    const cursor = params.get('cursor');

    if (!cursor) {
      // Return 500 trades newest-first; oldest has sequential_id 9007199254741500
      const baseId = 9007199254741500n;
      const page1 = Array.from({ length: 500 }, (_, i) => ({
        timestamp: 1732550500000 - i * 100,
        trade_price: 135000000,
        trade_volume: 0.01,
        ask_bid: i % 2 === 0 ? 'BID' : 'ASK',
        sequential_id: (baseId + BigInt(499 - i)).toString(),
      }));
      return new Response(upbitTicksJson(page1), { status: 200 });
    }

    if (page2Behavior === 'http500') {
      return new Response('upstream error', { status: 500 });
    }

    // Older page 2 with < 500 rows so pagination finishes after page 2
    assert.equal(cursor, '9007199254741500');
    const page2 = [
      { timestamp: 1732550400000, trade_price: 134900000, trade_volume: 0.5, ask_bid: 'ASK', sequential_id: '9007199254741499' },
      { timestamp: 1732550399000, trade_price: 134800000, trade_volume: 0.25, ask_bid: 'BID', sequential_id: '9007199254741498' },
    ];
    return new Response(upbitTicksJson(page2), { status: 200 });
  });

  const twoPages = await publicTrades('upbit', 'KRW-BTC');
  assert.equal(seenUrls.length, 2);
  assert.equal(twoPages.length, 502);
  assert.equal(twoPages[0].id, '9007199254741498');
  assert.equal(twoPages[0].side, 'ask'); // BID maps to 'ask'
  assert.equal(twoPages[1].side, 'bid'); // ASK maps to 'bid'
  assert.equal(twoPages.at(-1).id, '9007199254741999');

  // Stop when since >= oldest ID from page 1 (only 1 fetch)
  seenUrls.length = 0;
  const stoppedAtSince = await publicTrades('upbit', 'KRW-BTC', '9007199254741500');
  assert.equal(seenUrls.length, 1);
  assert.equal(stoppedAtSince.length, 500);

  // If page 2 fails with HTTP 500 (not aborted), keep page 1 trades instead of failing
  seenUrls.length = 0;
  page2Behavior = 'http500';
  const resilient = await publicTrades('upbit', 'KRW-BTC');
  assert.equal(seenUrls.length, 2);
  assert.equal(resilient.length, 500);

  // If signal aborts during page 2, rethrow AbortError instead of swallowing it
  const ac = new AbortController();
  let callIndex = 0;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    callIndex += 1;
    if (callIndex === 1) {
      const baseId = 9007199254741500n;
      const page1 = Array.from({ length: 500 }, (_, i) => ({
        timestamp: 1732550500000 - i * 100,
        trade_price: 135000000,
        trade_volume: 0.01,
        ask_bid: 'BID',
        sequential_id: (baseId + BigInt(499 - i)).toString(),
      }));
      return Promise.resolve(new Response(upbitTicksJson(page1), { status: 200 }));
    }
    const p = createAbortAwareRejectingFetch()(url, init);
    ac.abort();
    return p;
  });
  await assert.rejects(
    publicTrades('upbit', 'KRW-BTC', undefined, { signal: ac.signal }),
    err => err.name === 'AbortError',
  );
});

test('publicTrades(spot/crypto) handles HTTP non-2xx, gap stopping, page-2 HTTP fallback, and mid-flight abort', async t => {
  // Initial page HTTP error
  t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }));
  await assert.rejects(
    publicTrades('spot', 'BTCUSDT'),
    err => err.message === 'api.binance.com HTTP 503',
  );
  await assert.rejects(
    publicTrades('crypto', 'BTCUSDT'),
    err => err.message === 'fapi.binance.com HTTP 500'.replace('500', '503'),
  );

  // Gap stopping on crypto (futures): page 2 ends at ID 4998 instead of 4999 -> stop after 2 requests
  const requestedFromIds = [];
  let mode = 'gap';
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url).searchParams;
    const fromId = params.get('fromId');
    requestedFromIds.push(fromId);
    if (!fromId) {
      return Response.json(
        Array.from({ length: 1000 }, (_, i) => ({ a: 5000 + i, T: 1732550500000, p: '95000', q: '0.1', m: false })),
      );
    }
    if (mode === 'http500') {
      return new Response('err', { status: 500 });
    }
    // Gap: expected contiguous last ID is 4999, return 4000..4998 (missing 4999)
    return Response.json(
      Array.from({ length: 999 }, (_, i) => ({ a: 4000 + i, T: 1732550400000, p: '94900', q: '0.2', m: true })),
    );
  });

  const gapped = await publicTrades('crypto', 'BTCUSDT');
  assert.deepEqual(requestedFromIds, [null, '4000']);
  assert.equal(gapped.length, 1000);
  assert.equal(gapped[0].id, 5000);

  // Non-aborted HTTP 500 on page 2 keeps page 1
  requestedFromIds.length = 0;
  mode = 'http500';
  const partial = await publicTrades('spot', 'BTCUSDT');
  assert.deepEqual(requestedFromIds, [null, '4000']);
  assert.equal(partial.length, 1000);

  // Mid-flight abort on initial Binance fetch
  const ac = new AbortController();
  t.mock.method(globalThis, 'fetch', createAbortAwareRejectingFetch());
  const pending = publicTrades('crypto', 'BTCUSDT', undefined, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, err => err.name === 'AbortError');
});

test('publicTrades(us) handles HTTP non-2xx, ETF 1001 fallback, and abort before ETF retry', async t => {
  // HTTP non-2xx
  t.mock.method(globalThis, 'fetch', async () => new Response('forbidden', { status: 403 }));
  await assert.rejects(
    publicTrades('us', 'SPY'),
    err => err.message === 'api.nasdaq.com HTTP 403',
  );

  // 1001 fallback from assetclass=stocks to assetclass=etf
  const seenAssetClasses = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url);
    const assetClass = u.searchParams.get('assetclass');
    seenAssetClasses.push(assetClass);
    if (assetClass === 'stocks') {
      return Response.json({ status: { bCodeMessage: [{ code: 1001 }] }, data: null });
    }
    return Response.json({
      status: { rCode: 200 },
      data: {
        message: ['Data last updated Nov 24, 2026 11:00 AM ET.'],
        rows: [{ time: '10:30:00 AM', price: '$590.25', shareVolume: '300' }],
        lastUpdateInfo: ['Data last updated Nov 24, 2026 06:30 PM ET.'],
        tradeDetailTable: { rows: [{ time: '18:29:00', price: '$590.25', shareVolume: '300' }] },
      },
    });
  });

  const etfTrades = await publicTrades('us', 'SPY');
  assert.deepEqual(seenAssetClasses, ['stocks', 'etf']);
  assert.equal(etfTrades.length, 1);
  assert.equal(etfTrades[0].price, 590.25);
  assert.equal(etfTrades[0].qty, 300);

  // Abort triggered while first response resolves prevents second (etf) fetch
  const ac = new AbortController();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    ac.abort();
    return Response.json({ status: { bCodeMessage: [{ code: 1001 }] }, data: null });
  });
  await assert.rejects(
    publicTrades('us', 'SPY', undefined, { signal: ac.signal }),
    err => err.name === 'AbortError',
  );
  assert.equal(calls, 1);
});

// ---------------------------------------------------------------------------
// 3. feeds/public-prices.mjs: stockBars, cryptoBars, publicBook edge cases
// ---------------------------------------------------------------------------

test('stockBars handles pre-aborted signal, suffix guard, HTTP fallback, empty payloads, and mid-flight abort', async t => {
  // Pre-aborted signal issues zero fetches
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json([]);
  });
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    stockBars('kr', '005930', 'D', 1700000000, 1700500000, { signal: preAborted.signal }),
    err => err.name === 'AbortError',
  );
  assert.equal(calls, 0);

  // Domestic exchange suffix guard
  await assert.rejects(
    stockBars('kr', '005930_NX', 'D', 1700000000, 1700500000),
    err => /기본 종목 코드/.test(err.message),
  );
  assert.equal(calls, 0);

  // KR: Npay HTTP 500 falls back to Yahoo Finance (.KQ for KOSDAQ)
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    const zipResponse = serveKrMasterZip(href);
    if (zipResponse) return zipResponse;
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/')) {
      return new Response('naver down', { status: 500 });
    }
    if (href.startsWith('https://query1.finance.yahoo.com/v8/finance/chart/035720.KQ')) {
      return Response.json({
        chart: {
          result: [{
            timestamp: [1732579200],
            indicators: { quote: [{ open: [40000], high: [41000], low: [39500], close: [40500], volume: [12000] }] },
          }],
        },
      });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const fallbackKr = await stockBars('kr', '035720', 'D', 1732492800, 1732665600);
  assert.equal(fallbackKr.source, 'Yahoo Finance');
  assert.equal(fallbackKr.bars.length, 1);
  assert.equal(fallbackKr.bars[0].close, 40500);

  // KR: both Npay and Yahoo fail -> throws first failure (Npay HTTP 500)
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/')) {
      return new Response('naver down', { status: 500 });
    }
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('yahoo down', { status: 502 });
    }
    throw new Error('Unexpected URL: ' + href);
  });
  await assert.rejects(
    stockBars('kr', '005930', 'D', 1732492800, 1732665600),
    err => err.message === 'api.stock.naver.com HTTP 500',
  );

  // KR: empty payloads from both Npay and Yahoo -> returns empty bars from first source
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://api.stock.naver.com/chart/domestic/')) {
      return Response.json([]);
    }
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return Response.json({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } });
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const emptyKr = await stockBars('kr', '005930', 'D', 1732492800, 1732665600);
  assert.deepEqual(emptyKr, { bars: [], source: 'Npay 증권' });

  // US: Yahoo HTTP 500 falls back to Npay US
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) {
      return new Response('yahoo error', { status: 500 });
    }
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({
        items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }],
      });
    }
    if (href.startsWith('https://api.stock.naver.com/chart/foreign/item/AAPL.O/day')) {
      return Response.json([
        { localDate: '20261125', openPrice: 230, highPrice: 233, lowPrice: 229, closePrice: 232, accumulatedTradingVolume: 5000000 },
      ]);
    }
    throw new Error('Unexpected URL: ' + href);
  });
  const fallbackUs = await stockBars('us', 'AAPL', 'D', 1763942400, 1764115200);
  assert.equal(fallbackUs.source, 'Npay 증권');
  assert.equal(fallbackUs.bars.length, 1);
  assert.equal(fallbackUs.bars[0].close, 232);

  // Mid-flight AbortSignal abort on first source does NOT fall back to second source
  const ac = new AbortController();
  const seenHosts = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    seenHosts.push(new URL(url).hostname);
    return createAbortAwareRejectingFetch()(url, init);
  });
  const pendingAbort = stockBars('us', 'AAPL', 'D', 1763942400, 1764115200, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pendingAbort, err => err.name === 'AbortError');
  assert.deepEqual(seenHosts, ['query1.finance.yahoo.com']);
});

test('cryptoBars handles HTTP errors, empty payloads, pagination, and AbortSignal', async t => {
  // Pre-aborted signal issues zero fetches
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json([]);
  });
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    cryptoBars('spot', 'BTCUSDT', '1m', 1700000000, 1700003600, null, { signal: preAborted.signal }),
    err => err.name === 'AbortError',
  );
  assert.equal(calls, 0);

  // HTTP non-2xx across upbit, spot, crypto
  t.mock.method(globalThis, 'fetch', async () => new Response('error', { status: 429 }));
  await assert.rejects(
    cryptoBars('upbit', 'KRW-BTC', '1m', 1700000000, 1700003600),
    err => err.message === 'api.upbit.com HTTP 429',
  );
  await assert.rejects(
    cryptoBars('spot', 'BTCUSDT', '1m', 1700000000, 1700003600),
    err => err.message === 'api.binance.com HTTP 429',
  );
  await assert.rejects(
    cryptoBars('crypto', 'BTCUSDT', '1m', 1700000000, 1700003600),
    err => err.message === 'fapi.binance.com HTTP 429',
  );

  // Empty payloads return []
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  assert.deepEqual(await cryptoBars('upbit', 'KRW-BTC', 'D', 1700000000, 1700500000), []);
  assert.deepEqual(await cryptoBars('spot', 'BTCUSDT', '1h', 1700000000, 1700500000), []);

  // Upbit valid bars mapped in ascending order and filtered by `from`
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { candle_date_time_utc: '2026-11-26T00:02:00', opening_price: 102, high_price: 105, low_price: 101, trade_price: 104, candle_acc_trade_volume: 3 },
    { candle_date_time_utc: '2026-11-26T00:01:00', opening_price: 100, high_price: 103, low_price: 99, trade_price: 102, candle_acc_trade_volume: 2 },
    { candle_date_time_utc: '2026-11-26T00:00:00', opening_price: 98, high_price: 101, low_price: 97, trade_price: 100, candle_acc_trade_volume: 1 },
  ]));
  const from = Date.parse('2026-11-26T00:01:00Z') / 1000;
  const to = Date.parse('2026-11-26T00:02:00Z') / 1000;
  const upbitCandles = await cryptoBars('upbit', 'KRW-BTC', '1m', from, to);
  assert.equal(upbitCandles.length, 2);
  assert.equal(upbitCandles[0].time, from);
  assert.equal(upbitCandles[1].close, 104);

  // Mid-flight AbortSignal abort
  const ac = new AbortController();
  t.mock.method(globalThis, 'fetch', createAbortAwareRejectingFetch());
  const pending = cryptoBars('crypto', 'BTCUSDT', '1m', 1700000000, 1700003600, null, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, err => err.name === 'AbortError');
});

test('publicBook handles HTTP errors, empty/stale payloads, sorting, and AbortSignal across markets', async t => {
  // Pre-aborted signal & KR suffix guard issue zero fetches
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return Response.json({});
  });
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    publicBook('us', 'AAPL', { signal: preAborted.signal }),
    err => err.name === 'AbortError',
  );
  await assert.rejects(
    publicBook('kr', '005930_AL'),
    err => /기본 종목 코드/.test(err.message),
  );
  assert.equal(calls, 0);

  // HTTP errors across all venues
  t.mock.method(globalThis, 'fetch', async () => new Response('server error', { status: 500 }));
  await assert.rejects(publicBook('us', 'AAPL'), err => err.message === 'cdn-api.cboe.com HTTP 500');
  await assert.rejects(publicBook('kr', '005930'), err => err.message === 'stock.naver.com HTTP 500');
  await assert.rejects(publicBook('upbit', 'KRW-BTC'), err => err.message === 'api.upbit.com HTTP 500');
  await assert.rejects(publicBook('spot', 'BTCUSDT'), err => err.message === 'api.binance.com HTTP 500');
  await assert.rejects(publicBook('crypto', 'BTCUSDT'), err => err.message === 'fapi.binance.com HTTP 500');

  // Empty / stale payloads
  const easternNow = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/New_York',
    dateStyle: 'short',
    timeStyle: 'medium',
  }).format(new Date());

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.includes('cdn-api.cboe.com') && href.endsWith('/STALE')) {
      return Response.json({ success: true, data: { symbol: 'STALE', timestamp: '2020-01-01 09:30:00', bids: [[10, 100]], asks: [[10, 101]] } });
    }
    if (href.includes('cdn-api.cboe.com') && href.endsWith('/EMPTY')) {
      return Response.json({ success: false, data: null });
    }
    if (href.includes('cdn-api.cboe.com') && href.endsWith('/AAPL')) {
      return Response.json({
        success: true,
        data: { symbol: 'AAPL', timestamp: easternNow, bids: [[5, '229.5'], [10, '230.0']], asks: [[4, '231.0'], [8, '230.5']] },
      });
    }
    if (href.includes('stock.naver.com')) {
      return Response.json({});
    }
    if (href.includes('api.upbit.com')) {
      return Response.json([{ orderbook_units: [] }]);
    }
    if (href.includes('binance.com')) {
      return Response.json({ bids: [], asks: [] });
    }
    throw new Error('Unexpected URL: ' + href);
  });

  const staleUs = await publicBook('us', 'STALE');
  assert.deepEqual(staleUs.bids, []);
  assert.deepEqual(staleUs.asks, []);
  assert.equal(staleUs.retryMs, 60000);
  assert.match(staleUs.message, /2020-01-01 09:30:00/);

  const emptyUs = await publicBook('us', 'EMPTY');
  assert.deepEqual(emptyUs.bids, []);
  assert.deepEqual(emptyUs.asks, []);
  assert.equal(emptyUs.retryMs, 60000);

  const liveUs = await publicBook('us', 'AAPL');
  assert.deepEqual(liveUs.bids, [[230, 10], [229.5, 5]]);
  assert.deepEqual(liveUs.asks, [[230.5, 8], [231, 4]]);
  assert.equal(liveUs.retryMs, 10000);

  const emptyKr = await publicBook('kr', '005930');
  assert.deepEqual(emptyKr, { bids: [], asks: [], source: 'Npay 증권 · 10호가 스냅샷' });

  const emptyUpbit = await publicBook('upbit', 'KRW-BTC');
  assert.deepEqual(emptyUpbit, { bids: [], asks: [], source: '업비트 호가' });

  const emptySpot = await publicBook('spot', 'BTCUSDT');
  assert.deepEqual(emptySpot.bids, []);
  assert.deepEqual(emptySpot.asks, []);

  // Upbit [] (missing object element) rejects cleanly
  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  await assert.rejects(publicBook('upbit', 'KRW-BTC'), TypeError);

  // Mid-flight AbortSignal abort
  const ac = new AbortController();
  t.mock.method(globalThis, 'fetch', createAbortAwareRejectingFetch());
  const pending = publicBook('crypto', 'BTCUSDT', { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, err => err.name === 'AbortError');
});
