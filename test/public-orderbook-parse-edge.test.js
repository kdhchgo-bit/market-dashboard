import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import test from 'node:test';

import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';
import { publicBook } from '../feeds/public-prices.mjs';
import { maekyungTrades, nasdaqTrades, parseUpbit, publicTrades } from '../feeds/public-trades.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { bestPrices, bookToBuckets, bookToColumn, Columnizer } from '../vendor/open-dom-heatmap/book.js';

const settled = () => new Promise(resolve => setImmediate(resolve));

function makeMockFetchGuard(handler) {
  return async (url, init) => handler(String(url), init);
}

// ---------------------------------------------------------------------------
// 1. Pure parsing & 64-bit trade ID preservation (feeds/public-trades.mjs)
// ---------------------------------------------------------------------------

test('parseUpbit preserves exact 64-bit and >64-bit sequential_id strings and handles empty/malformed JSON', () => {
  const u64BoundaryA = '9007199254740993'; // 2^53 + 1 (loses precision as Number)
  const u64Max = '18446744073709551615';   // 2^64 - 1
  const overU64 = '99999999999999999999';  // 20-digit > u64

  assert.notEqual(String(Number(u64BoundaryA)), u64BoundaryA);
  assert.notEqual(String(Number(u64Max)), u64Max);

  const rawJson = `[
    {"market":"KRW-BTC","timestamp":1732550400123,"trade_price":135000000.5,"trade_volume":0.00000001,"ask_bid":"BID","sequential_id":${u64BoundaryA}},
    {"market":"KRW-BTC","timestamp":1732550400456,"trade_price":135000001,"trade_volume":1.25,"ask_bid":"ASK","sequential_id":${u64Max}},
    {"market":"KRW-BTC","timestamp":1732550400789,"trade_price":0,"trade_volume":0,"ask_bid":"ASK","sequential_id":${overU64}},
    {"market":"KRW-BTC","timestamp":1732550400999,"trade_price":100,"trade_volume":1,"ask_bid":"BID","sequential_id":0}
  ]`;

  const parsed = parseUpbit(rawJson);
  assert.equal(parsed.length, 4);
  assert.strictEqual(parsed[0].sequential_id, u64BoundaryA);
  assert.strictEqual(parsed[1].sequential_id, u64Max);
  assert.strictEqual(parsed[2].sequential_id, overU64);
  assert.strictEqual(parsed[3].sequential_id, '0');
  assert.strictEqual(parsed[0].trade_price, 135000000.5);
  assert.strictEqual(parsed[0].trade_volume, 1e-8);

  // Empty & whitespace payloads
  assert.deepEqual(parseUpbit('[]'), []);
  assert.deepEqual(parseUpbit('   \n\t[]  '), []);
  assert.deepEqual(parseUpbit('{}'), {});
  assert.strictEqual(parseUpbit('null'), null);

  // Malformed payloads
  for (const bad of ['', '   ', '{', '[1,', '{"sequential_id":18446744073709551615', '<html>502</html>']) {
    assert.throws(() => parseUpbit(bad), SyntaxError);
  }
});

test('nasdaqTrades handles 12h AM/PM boundaries, DST offsets, formatting, and malformed/empty payloads', () => {
  // Empty / missing / malformed inputs
  assert.deepEqual(nasdaqTrades(null, false), []);
  assert.deepEqual(nasdaqTrades(undefined, true), []);
  assert.deepEqual(nasdaqTrades({}, false), []);
  assert.deepEqual(nasdaqTrades({ message: 'not-an-array', rows: [] }, false), []);
  assert.deepEqual(nasdaqTrades({ lastUpdateInfo: ['No date here'], tradeDetailTable: { rows: [] } }, true), []);
  assert.deepEqual(nasdaqTrades({ message: ['Data last updated Nov 24, 2026'], rows: null }, false), []);

  // Winter EST (UTC-5): 12:00:00 AM -> 05:00:00Z, 12:30:00 PM -> 17:30:00Z, 11:59:59 PM -> next day 04:59:59Z
  const winterRegular = {
    message: ['Data last updated Nov 24, 2026 04:00 PM ET.'],
    rows: [
      { nlsTime: '11:59:59 PM', nlsPrice: '$1,234.50', nlsShareVolume: '100' },
      { nlsTime: '12:30:00 PM', nlsPrice: '$200.00', nlsShareVolume: '1,500' },
      { nlsTime: '12:00:00 AM', nlsPrice: '$199.99', nlsShareVolume: '25' },
      // Malformed / non-positive rows that must be dropped
      { nlsTime: '10:00', nlsPrice: '$100', nlsShareVolume: '10' },
      { nlsTime: 'not-a-time', nlsPrice: '$100', nlsShareVolume: '10' },
      { nlsTime: '10:00:00 AM', nlsPrice: '$0.00', nlsShareVolume: '10' },
      { nlsTime: '10:00:01 AM', nlsPrice: '$-5.00', nlsShareVolume: '10' },
      { nlsTime: '10:00:02 AM', nlsPrice: '$100.00', nlsShareVolume: '0' },
      { nlsTime: '10:00:03 AM', nlsPrice: 'N/A', nlsShareVolume: '10' },
      { nlsTime: '10:00:04 AM', nlsPrice: '$100.00', nlsShareVolume: '--' },
      {},
    ],
  };

  assert.deepEqual(nasdaqTrades(winterRegular, false), [
    { time: Date.parse('2026-11-24T05:00:00Z') / 1000, price: 199.99, qty: 25 },
    { time: Date.parse('2026-11-24T17:30:00Z') / 1000, price: 200, qty: 1500 },
    { time: Date.parse('2026-11-25T04:59:59Z') / 1000, price: 1234.5, qty: 100 },
  ]);

  // Summer EDT (UTC-4): 04:00:00 -> 08:00:00Z
  const summerExtended = {
    lastUpdateInfo: ['Data last updated Jul 08, 2026 07:00 PM ET.'],
    tradeDetailTable: {
      rows: [{ time: '04:00:00', price: '$50.25', shareVolume: '2,000' }],
    },
  };
  assert.deepEqual(nasdaqTrades(summerExtended, true), [
    { time: Date.parse('2026-07-08T08:00:00Z') / 1000, price: 50.25, qty: 2000 },
  ]);
});

test('maekyungTrades rejects malformed HTML, unsafe volumes, and sorts ties deterministically', () => {
  const isin = 'KR7005930003';
  assert.deepEqual(maekyungTrades('', isin), []);
  assert.deepEqual(maekyungTrades('<html><body>empty</body></html>', isin), []);

  const row = (t, p, q, v) =>
    `<tr><td><span class="time">${t}</span></td><td><span class="contract">${p}</span></td><td><span class="amount">${q}</span></td><td><span class="volume">${v}</span></td></tr>`;

  const html = `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">11.26 15:30</a>
    <iframe src="/price/hourly?day=2026-11-26&amp;stock_code=${isin}"></iframe>
    <table class="table-stock time line ">
      ${row('09:00:00', '70,100', '10', '200')}
      ${row('09:00:00', '70,000', '5', '100')}
      ${row('09:00:01', '70,200', '1', '9,007,199,254,740,992')}
      ${row('09:00:02', '70,200', '10', '9')}
      ${row('09:00:03', '0', '10', '100')}
      ${row('09:00:04', '70,200', '0', '100')}
      ${row('99:00:00', '70,200', '1', '100')}
    </table>
  `;

  assert.deepEqual(maekyungTrades(html, isin), [
    { time: Date.parse('2026-11-26T09:00:00+09:00') / 1000, price: 70000, qty: 5, id: '2026-11-26-0000000000000100' },
    { time: Date.parse('2026-11-26T09:00:00+09:00') / 1000, price: 70100, qty: 10, id: '2026-11-26-0000000000000200' },
  ]);
});

// ---------------------------------------------------------------------------
// 2. Orderbook snapshot & stream normalization (publicBook, readNasdaqBook, depth.snapshot)
// ---------------------------------------------------------------------------

test('publicBook normalizes snapshots, sorts bids/asks, and handles malformed/empty payloads offline', async t => {
  const fixedNow = Date.UTC(2026, 10, 26, 15, 0, 0); // 2026-11-26 10:00:00 EST
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  t.mock.method(globalThis, 'fetch', makeMockFetchGuard(async url => {
    if (url.endsWith('/edgx/NVDA')) {
      return Response.json({
        success: true,
        data: {
          symbol: 'NVDA',
          timestamp: '2026-11-26 09:59:00',
          bids: [[10, '135.10'], [0, '136.00'], [-5, '135.50'], ['bad', '135.20'], [25, '135.25'], [5, '0']],
          asks: [[8, '136.50'], ['NaN', '136.00'], [12, '135.75'], [3, '-1'], [4, 'bad']],
        },
      });
    }
    if (url.endsWith('/edgx/STALE')) {
      return Response.json({
        success: true,
        data: { symbol: 'STALE', timestamp: '2026-11-26 09:57:00', bids: [[10, '100']], asks: [[10, '101']] },
      });
    }
    if (url.includes('/domestic/005930/order-book')) {
      return Response.json({
        bidLevels: [
          { price: '70100', volume: '100' },
          { price: '70300', volume: '250' },
          { price: '0', volume: '50' },
          { price: '70200', volume: '0' },
          { price: 'bad', volume: '10' },
        ],
        askLevels: [
          { price: '70600', volume: '80' },
          { price: '70400', volume: '40' },
          { price: '70500', volume: '-5' },
        ],
      });
    }
    if (url.includes('/domestic/000660/order-book')) {
      return Response.json({});
    }
    if (url.includes('/v1/orderbook?markets=KRW-BTC')) {
      return Response.json([{
        orderbook_units: [
          { bid_price: 135000000, bid_size: 0.5, ask_price: 135001000, ask_size: 0.25 },
        ],
      }]);
    }
    if (url.includes('/v1/orderbook?markets=KRW-EMPTY')) {
      return Response.json([]);
    }
    if (url.includes('/api/v3/depth?symbol=BTCUSDT')) {
      return Response.json({
        bids: [['95000.12345678', '0.00010000']],
        asks: [['95000.22345678', '0.00020000']],
      });
    }
    throw new Error('Unexpected URL in offline test: ' + url);
  }));

  const us = await publicBook('us', 'NVDA');
  assert.deepEqual(us.bids, [[135.25, 25], [135.1, 10]]);
  assert.deepEqual(us.asks, [[135.75, 12], [136.5, 8]]);
  assert.equal(us.retryMs, 10000);

  const staleUs = await publicBook('us', 'STALE');
  assert.deepEqual(staleUs.bids, []);
  assert.deepEqual(staleUs.asks, []);
  assert.equal(staleUs.retryMs, 60000);

  const kr = await publicBook('kr', '005930');
  assert.deepEqual(kr.bids, [[70300, 250], [70100, 100]]);
  assert.deepEqual(kr.asks, [[70400, 40], [70600, 80]]);

  const krEmpty = await publicBook('kr', '000660');
  assert.deepEqual(krEmpty, { bids: [], asks: [], source: 'Npay 증권 · 10호가 스냅샷' });

  const upbitBook = await publicBook('upbit', 'KRW-BTC');
  assert.deepEqual(upbitBook, {
    bids: [[135000000, 0.5]],
    asks: [[135001000, 0.25]],
    source: '업비트 호가',
  });

  await assert.rejects(publicBook('upbit', 'KRW-EMPTY'), TypeError);

  const binanceRaw = await publicBook('spot', 'BTCUSDT');
  assert.deepEqual(binanceRaw.bids, [['95000.12345678', '0.00010000']]);
  assert.deepEqual(binanceRaw.asks, [['95000.22345678', '0.00020000']]);
});

test('readNasdaqBook normalizes mbp-10 JSON lines, rejects malformed/invalid levels, and handles CRAM & abort', async () => {
  const sent = [];
  const books = [];
  const errors = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _enc, done) {
      sent.push(chunk.toString());
      done();
    },
  });

  const apiKey = 'db-test-secret-98765';
  readNasdaqBook(socket, 'AAPL', apiKey, book => books.push(book), err => errors.push(err));

  socket.push('cram=challenge-01\n');
  socket.push('success=1|session_id=7\n');
  socket.push('not-json\n');
  socket.push('{"broken":\n');
  socket.push(JSON.stringify({ levels: 'not-an-array' }) + '\n');
  socket.push(JSON.stringify({
    levels: [
      { bid_px: '230.125', bid_sz: '100', ask_px: '230.250', ask_sz: '50' },
      { bid_px: '0', bid_sz: '10', ask_px: '230.30', ask_sz: '0' },
      { bid_px: '-1', bid_sz: '10', ask_px: 'NaN', ask_sz: '10' },
      { bid_px: 'Infinity', bid_sz: '10', ask_px: '230.40', ask_sz: '-2' },
    ],
  }) + '\n');
  socket.push(JSON.stringify({ levels: [] }) + '\n');
  socket.push(JSON.stringify({ err: 'quota exceeded' }) + '\n');
  socket.push(null);
  await once(socket, 'end');

  const expectedDigest = createHash('sha256').update('challenge-01|' + apiKey).digest('hex');
  assert.equal(sent[0], `auth=${expectedDigest}-98765|dataset=XNAS.ITCH|encoding=json|pretty_px=1|heartbeat_interval_s=15\n`);
  assert.equal(sent[1], 'schema=mbp-10|stype_in=raw_symbol|symbols=AAPL\nstart_session=0\n');
  assert.deepEqual(books, [
    { bids: [[230.125, 100]], asks: [[230.25, 50]] },
    { bids: [], asks: [] },
  ]);
  assert.deepEqual(errors, ['Databento · quota exceeded']);
});

test('createOrderHistory normalizes 20-level book snapshots and processes delta/ID footprint batches offline', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-parse-edge-'));
  const file = join(dir, 'history.sqlite');
  let mockBook = {
    bids: [
      ['100.5', '2'],
      ['0', '10'],
      ['-1', '5'],
      ['NaN', '3'],
      ...Array.from({ length: 18 }, (_, i) => [99 - i, i + 1]),
      [50, 99], // index 22: past slice(0, 20)
    ],
    asks: [['101.25', '1.5'], ['Infinity', '1'], ['102', '0']],
    source: 'snapshot-test',
  };

  const history = createOrderHistory({
    file,
    now: () => 1800000000 * 1000,
    periodMs: 60_000,
    fetchBook: async () => mockBook,
    fetchTrades: async () => [],
  });
  t.after(() => {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  });

  history.setRecording({ market: 'spot', symbol: 'BTCUSDT', enabled: true });
  await settled();

  const readBack = history.read({ market: 'spot', symbol: 'BTCUSDT', from: 1799999900, to: 1800000100 });
  assert.equal(readBack.books.length, 1);
  // First 4 rows had 3 invalid entries; 20 total sliced rows -> 17 valid bids remain; index 22 is excluded.
  assert.equal(readBack.books[0].bids.length, 17);
  assert.equal(readBack.books[0].bids.some(([p]) => p === 50), false);
  assert.deepEqual(readBack.books[0].asks, [[101.25, 1.5]]);

  // Delta / incremental footprint batches across Upbit (64-bit IDs), Spot (contiguous BigInt IDs), and US (timestamp+multiplicity)
  const since = 1800000000;
  const cutoff = since - 3600;

  const upbitCursor = {};
  const u1 = footprintBatch('upbit', [
    { id: '18446744073709551610', time: since, price: 100, qty: 2, side: 'ask' },
    { id: '18446744073709551611', time: since + 1, price: 100, qty: 3, side: 'bid' },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(u1.gap), false);
  assert.equal(upbitCursor.id, '18446744073709551611');

  // Overlapping delta containing prior cursor ID -> no gap
  const u2 = footprintBatch('upbit', [
    { id: '18446744073709551611', time: since + 1, price: 100, qty: 3, side: 'bid' },
    { id: '18446744073709551615', time: since + 2, price: 101, qty: 4, side: 'ask' },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(u2.gap), false);
  assert.equal(upbitCursor.id, '18446744073709551615');
  assert.deepEqual(u2.buckets.get(`${since}/101`), {
    minute: since, price: 101, buy: 4, sell: 0, unknown: 0, fills: 1,
  });

  // Spot gap when BigInt ID skips (100 -> 102)
  const spotCursor = { id: '100', side: 'bid', price: 50 };
  const sGap = footprintBatch('spot', [
    { id: '102', time: since, price: 50, qty: 1 },
  ], spotCursor, since, cutoff);
  assert.equal(Boolean(sGap.gap), true);
});

// ---------------------------------------------------------------------------
// 3. Precision & rounding edge cases (vendor/open-dom-heatmap/book.js)
// ---------------------------------------------------------------------------

test('bestPrices, bookToBuckets, bookToColumn, and Columnizer handle IEEE-754 float boundaries and spike deltas', () => {
  // IEEE-754 drift: 0.1 + 0.2 === 0.30000000000000004
  // With bucket = 0.1, bid at 0.3 stays in bucket 3 (floor(0.3/0.1 + 1e-9)=3) and ask at 0.30000000000000004
  // stays in bucket 3 if within eps, whereas ask at 0.4 stays in bucket 4 (ceil(0.4/0.1 - 1e-9)=4).
  const bucket = 0.1;
  const bids = [[0.1 + 0.2, 5], [0.2, 2], [0.1, 0], [0.15, -1], [0.25, NaN]];
  const asks = [[0.4, 7], [0.6 + 0.3, 3]]; // 0.6 + 0.3 === 0.8999999999999999 -> ceil(9 - eps) = 9
  assert.deepEqual(bestPrices(bids, asks), { bid: 0.30000000000000004, ask: 0.4 });

  const { kb, v } = bookToBuckets(bids, asks, { bucket, kLo: 1, kHi: 10 });
  assert.equal(kb, 1);
  assert.equal(v[1], 2); // k=2 (0.2)
  assert.equal(v[2], 5); // k=3 (0.30000000000000004)
  assert.equal(v[3], 7); // k=4 (0.4)
  assert.equal(v[8], 3); // k=9 (0.8999999999999999)

  // Empty or one-sided books return gap column (v: null, mid: NaN)
  assert.deepEqual(bookToColumn([], [[101, 1]], { seq: 1, bucket: 1 }), { seq: 1, kb: 0, v: null, mid: NaN });
  assert.deepEqual(bookToColumn([[99, 1]], [], { seq: 2, bucket: 1 }), { seq: 2, kb: 0, v: null, mid: NaN });

  // Columnizer delta / spike filter keeps min(prev, current) per aligned bucket
  let currentBook = { bids: [[100, 10], [99, 5]], asks: [[102, 8]] };
  const cols = [];
  const cz = new Columnizer(() => currentBook, { bucket: 1, rows: 3, colMs: 1000, spikeFilter: true }, c => cols.push(c));
  const c1 = cz.sample(10_000);
  assert.equal(c1.seq, 1);

  // Flash quote at 98 (qty 99) wasn't present in c1 -> filtered to 0; 100 drops from 10 to 6 -> 6
  currentBook = { bids: [[100, 6], [99, 12], [98, 99]], asks: [[102, 4]] };
  const c2 = cz.sample(11_000);
  assert.equal(c2.seq, 2);
  const idx = price => Math.floor(price / 1 + 1e-9) - c2.kb;
  assert.equal(c2.v[idx(98)], 0);
  assert.equal(c2.v[idx(99)], 5);
  assert.equal(c2.v[idx(100)], 6);
  assert.equal(c2.v[idx(102)], 4);
});

// ---------------------------------------------------------------------------
// 4. End-to-end 64-bit ID preservation & depth/prints normalization (publicTrades + market-service.mjs)
// ---------------------------------------------------------------------------

test('publicTrades(upbit) preserves 64-bit sequential_id across BigInt pagination without network', async t => {
  const seenCursors = [];
  const page1OldestId = 18446744073709551100n;
  const page2OldestId = 18446744073709551090n;

  t.mock.method(globalThis, 'fetch', makeMockFetchGuard(async url => {
    const cursor = new URL(url).searchParams.get('cursor');
    seenCursors.push(cursor);
    if (!cursor) {
      const page1 = Array.from({ length: 500 }, (_, i) => {
        const id = (page1OldestId + BigInt(499 - i)).toString();
        return `{"timestamp":${1732550500000 - i},"trade_price":135000000,"trade_volume":0.01,"ask_bid":"BID","sequential_id":${id}}`;
      });
      return new Response('[' + page1.join(',') + ']', { status: 200 });
    }
    const page2 = [
      `{"timestamp":1732550400002,"trade_price":134900000,"trade_volume":0.2,"ask_bid":"ASK","sequential_id":${(page1OldestId - 1n).toString()}}`,
      `{"timestamp":1732550400001,"trade_price":134800000,"trade_volume":0.3,"ask_bid":"BID","sequential_id":${page2OldestId.toString()}}`,
    ];
    return new Response('[' + page2.join(',') + ']', { status: 200 });
  }));

  const trades = await publicTrades('upbit', 'KRW-BTC');
  assert.deepEqual(seenCursors, [null, page1OldestId.toString()]);
  assert.equal(trades.length, 502);
  assert.strictEqual(trades[0].id, page2OldestId.toString());
  assert.strictEqual(trades[1].id, (page1OldestId - 1n).toString());
  assert.strictEqual(trades.at(-1).id, (page1OldestId + 499n).toString());
});

test('createMarketEngine depth.snapshot and prints.get validate/normalize edge payloads and 64-bit IDs offline', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-svc-edge-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [],
    us: [],
    crypto: [],
  }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  t.mock.method(globalThis, 'fetch', makeMockFetchGuard(async url => {
    if (url.includes('api.binance.com/api/v3/depth')) {
      return Response.json({
        bids: [['95000.125', '0.5'], ['bad', '1'], ['0', '2'], ['94999.5', '0']],
        asks: [['95001.25', '1.25'], ['-10', '1'], ['95002', 'Infinity']],
      });
    }
    if (url.includes('api.upbit.com/v1/trades/ticks')) {
      const id = '18446744073709551615';
      return new Response(
        `[{"timestamp":1732550400000,"trade_price":135000000,"trade_volume":0.1,"ask_bid":"ASK","sequential_id":${id}}]`,
        { status: 200 },
      );
    }
    throw new Error('Unexpected fetch URL: ' + url);
  }));

  const depth = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(depth.bids, [[95000.125, 0.5]]);
  assert.deepEqual(depth.asks, [[95001.25, 1.25]]);
  assert.deepEqual(depth.quality, { mode: 'realtime', note: 'Binance 현물 · 100호가' });

  const printsRes = await engine.call('prints.get', {
    market: 'upbit',
    symbol: 'KRW-BTC',
    since: '18446744073709551614',
  });
  assert.equal(printsRes.prints.length, 1);
  assert.strictEqual(printsRes.prints[0].id, '18446744073709551615');

  // Invalid `since` shapes (>20 digits, negative, non-digits) are rejected cleanly before fetching.
  for (const badSince of ['184467440737095516150', '-1', '123abc', '']) {
    await assert.rejects(
      engine.call('prints.get', { market: 'upbit', symbol: 'KRW-BTC', since: badSince }),
      err => err.code === 'INVALID_ARGUMENT',
    );
  }
});
