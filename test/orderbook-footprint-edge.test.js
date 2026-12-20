import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';
import { createMarketFeed, priceStep, unseenPrints } from '../src/market-data.js';

const BASE_TIME = 1800000000;
const settled = () => new Promise(resolve => setImmediate(resolve));

function createTempStore(t, { fetchBook, fetchTrades = async () => [], now = () => BASE_TIME * 1000 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-ob-fp-'));
  const file = join(dir, 'order-history.sqlite');
  const history = createOrderHistory({
    file,
    now,
    periodMs: 3600000,
    fetchBook,
    fetchTrades,
  });
  t.after(() => {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file, history };
}

async function recordBookSnapshot(t, bookResult, { market = 'us', symbol = 'AAPL' } = {}) {
  const rejections = [];
  const onRejection = err => rejections.push(err);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  const { history } = createTempStore(t, {
    fetchBook: async () => bookResult,
  });
  history.setRecording({ market, symbol, enabled: true });
  await settled();
  assert.equal(rejections.length, 0);
  return history.read({ market, symbol, from: BASE_TIME - 60, to: BASE_TIME + 60 });
}

// ---------------------------------------------------------------------------
// 1. normalizeBook (module-private in feeds/order-history.mjs, tested via createOrderHistory)
// ---------------------------------------------------------------------------

test('normalizeBook coerces valid numeric strings/numbers and filters non-positive or non-finite rows', async t => {
  const data = await recordBookSnapshot(t, {
    bids: [
      ['100.5', '2.25'],
      [' 99.5 ', ' 4 '],
      ['1e2', '1.5'],
      [98, 3],
      [0, 5],
      [-10, 2],
      ['0', '1'],
      ['-5.5', '1'],
      ['', '2'],
      [null, 3],
      [97, 0],
      [96, -3],
      [95, '0'],
      [94, ''],
      [93, null],
      [NaN, 1],
      [92, NaN],
      ['abc', '1'],
      ['91', 'xyz'],
      [undefined, 1],
      [90, undefined],
      [Infinity, 1],
      [89, -Infinity],
      ['Infinity', '1'],
    ],
    asks: [
      ['101.25', '0.5'],
      [102, '3'],
      ['103', 4.5],
      [0, 1],
      [104, -1],
      ['bad', '1'],
    ],
    source: 'coercion-test',
  });

  assert.equal(data.books.length, 1);
  assert.deepEqual(data.books[0].bids, [
    [100.5, 2.25],
    [99.5, 4],
    [100, 1.5],
    [98, 3],
  ]);
  assert.deepEqual(data.books[0].asks, [
    [101.25, 0.5],
    [102, 3],
    [103, 4.5],
  ]);
});

test('normalizeBook preserves input order/duplicates and slices to 20 rows before filtering', async t => {
  const twentyBids = Array.from({ length: 19 }, (_, i) => [100 - i, i + 1]);
  // Row index 19 is invalid; rows 20..24 are valid but past the slice(0, 20) cap.
  twentyBids.push([0, 10]);
  twentyBids.push([80, 1], [79, 2], [78, 3], [77, 4], [76, 5]);

  // Unsorted and duplicate price levels in asks, plus 25 valid rows.
  const asks = [
    [105, 1],
    [101, 2],
    [101, 4],
    [103, 1],
    ...Array.from({ length: 21 }, (_, i) => [110 + i, 1]),
  ];

  const data = await recordBookSnapshot(t, {
    bids: [
      [99, 1],
      [101, 2],
      [99, 3],
      ...twentyBids.slice(3),
    ],
    asks,
    source: 'order-cap-test',
  });

  assert.equal(data.books.length, 1);
  // Preserves unsorted order and duplicate 99 price level; capped at 19 because row 19 was invalid.
  assert.equal(data.books[0].bids.length, 19);
  assert.deepEqual(data.books[0].bids.slice(0, 4), [
    [99, 1],
    [101, 2],
    [99, 3],
    [97, 4],
  ]);
  assert.equal(data.books[0].bids.some(([p]) => p <= 80), false);

  // Preserves unsorted order and duplicate 101 ask level; capped at 20 rows.
  assert.equal(data.books[0].asks.length, 20);
  assert.deepEqual(data.books[0].asks.slice(0, 4), [
    [105, 1],
    [101, 2],
    [101, 4],
    [103, 1],
  ]);
});

test('normalizeBook returns null (stores nothing) on empty, one-sided, all-invalid, or null books', async t => {
  const cases = [
    { book: { bids: [], asks: [[101, 1]], source: 'empty-bids' }, expectedStatus: 'empty-bids' },
    { book: { bids: [[99, 1]], asks: [], source: 'empty-asks' }, expectedStatus: 'empty-asks' },
    { book: { bids: [], asks: [], source: 'empty-both' }, expectedStatus: 'empty-both' },
    { book: { source: 'missing-sides' }, expectedStatus: 'missing-sides' },
    { book: { bids: [[0, 1], ['bad', 2]], asks: [[101, 1]], source: 'all-invalid-bids' }, expectedStatus: 'all-invalid-bids' },
    { book: { bids: [[99, 1]], asks: [[101, 0], [NaN, 1]], source: 'all-invalid-asks' }, expectedStatus: 'all-invalid-asks' },
  ];

  for (const { book, expectedStatus } of cases) {
    const data = await recordBookSnapshot(t, book);
    assert.equal(data.books.length, 0);
    assert.equal(data.bookStatus, expectedStatus);
  }

  const nullBookData = await recordBookSnapshot(t, null);
  assert.equal(nullBookData.books.length, 0);
  assert.match(nullBookData.bookStatus, /^호가 조회 실패 · /);
});

// ---------------------------------------------------------------------------
// 2. instrument (module-private in feeds/order-history.mjs, tested via read/setRecording)
// ---------------------------------------------------------------------------

test('instrument accepts valid symbols and rejects invalid market/symbol inputs across all 5 markets without opening SQLite', t => {
  const { file, history } = createTempStore(t, {
    fetchBook: async () => ({ bids: [[99, 1]], asks: [[101, 1]], source: 'test' }),
  });

  const validByMarket = {
    crypto: ['BTCUSDT', 'ETH_USDT', '1000PEPEUSDT', 'AB', 'A'.repeat(40), '가나다1'],
    spot: ['BTCUSDT', 'SOL_USDT', 'ab', 'X'.repeat(40), '币安12'],
    upbit: ['KRW-BTC', 'USDT-ETH', 'BTC-1', `KRW-${'A'.repeat(30)}`],
    kr: ['005930', '000660', 'A12345', '005930_NX', '005930_AL'],
    us: ['A', 'AAPL', 'BRK.B', 'BF-B', 'SPX$A', 'VIX^1', 'BAC+A', `A${'0'.repeat(19)}`],
  };

  for (const [market, symbols] of Object.entries(validByMarket)) {
    for (const symbol of symbols) {
      const res = history.read({ market, symbol });
      assert.equal(res.market, market);
      assert.equal(res.symbol, symbol);
      assert.equal(res.enabled, false);
    }
  }

  // Secondary guard in setRecording rejects KR exchange suffixes after instrument() passes.
  assert.throws(
    () => history.setRecording({ market: 'kr', symbol: '005930_NX', enabled: true }),
    /공개 이력은 거래소 접미사가 없는 종목 코드를 선택하세요\./,
  );
  assert.throws(
    () => history.setRecording({ market: 'kr', symbol: '005930_AL', enabled: true }),
    /공개 이력은 거래소 접미사가 없는 종목 코드를 선택하세요\./,
  );

  const invalidByMarket = {
    crypto: ['', 'A', 'A'.repeat(41), 'BTC-USDT', 'BTC/USDT', 'BTC USDT', 'BTC.USDT'],
    spot: ['', 'Z', 'Z'.repeat(41), 'ETH-USDT', 'ETH/USDT', 'ETH USDT'],
    upbit: ['', 'krw-btc', 'KRWBTC', '-BTC', 'KRW-', `KRW-${'A'.repeat(31)}`, 'KRW-BTC-ETH', 'KRW_BTC', 'KRW-btc'],
    kr: ['', '00593', '0059300', '00593a', '005930_KR', '005930_', '005930.KS', '005930-NX'],
    us: ['', 'aapl', '1AAPL', '.AAPL', '-AAPL', `A${'0'.repeat(20)}`, 'AAPL/US', '../../bad', 'AAPL '],
  };

  for (const [market, symbols] of Object.entries(invalidByMarket)) {
    for (const symbol of symbols) {
      assert.throws(() => history.read({ market, symbol }), /시장과 종목 코드를 확인하세요\./);
      assert.throws(() => history.setRecording({ market, symbol, enabled: true }), /시장과 종목 코드를 확인하세요\./);
    }
  }

  const invalidMarkets = ['', 'unknown', 'binance', 'toString', 'constructor', '__proto__', null, undefined, 123];
  for (const market of invalidMarkets) {
    assert.throws(() => history.read({ market, symbol: 'AAPL' }), /시장과 종목 코드를 확인하세요\./);
  }

  const nonStringSymbols = [null, undefined, 123, {}, ['AAPL'], true];
  for (const symbol of nonStringSymbols) {
    assert.throws(() => history.read({ market: 'us', symbol }), /시장과 종목 코드를 확인하세요\./);
  }

  // None of the validation-only reads/rejections should create the SQLite file.
  assert.equal(existsSync(file), false);
});

// ---------------------------------------------------------------------------
// 3. footprintBatch & unseenPrints / DataQuality / priceStep
// ---------------------------------------------------------------------------

test('footprintBatch handles empty trades and filters invalid/out-of-window rows across markets', () => {
  const since = BASE_TIME;
  const cutoff = BASE_TIME - 3600;

  for (const market of ['crypto', 'spot', 'upbit', 'kr', 'us']) {
    const emptyCursor = {};
    const emptyRes = footprintBatch(market, [], emptyCursor, since, cutoff);
    assert.equal(emptyRes.buckets.size, 0);
    assert.equal(Boolean(emptyRes.gap), false);
    assert.deepEqual(emptyCursor, {});

    const existingCursor = { id: '50', time: since + 5, price: 100, side: 'ask', counts: [['100/1', 1]] };
    const snapshot = structuredClone(existingCursor);
    const noopRes = footprintBatch(market, [], existingCursor, since, cutoff);
    assert.equal(noopRes.buckets.size, 0);
    assert.equal(Boolean(noopRes.gap), false);
    assert.deepEqual(existingCursor, snapshot);
  }

  const dirtyRows = [
    { id: '1', time: NaN, price: 100, qty: 1 },
    { id: '2', time: Infinity, price: 100, qty: 1 },
    { id: '3', time: String(since), price: 100, qty: 1 },
    { id: '4', time: since, price: 0, qty: 1 },
    { id: '5', time: since, price: -5, qty: 1 },
    { id: '6', time: since, price: NaN, qty: 1 },
    { id: '7', time: since, price: 100, qty: 0 },
    { id: '8', time: since, price: 100, qty: -2 },
    { id: '9', time: since, price: 100, qty: Infinity },
    { id: '10', time: since - 1, price: 100, qty: 1 }, // before since
    { id: '11', time: since + 10, price: 100, qty: 1 }, // filtered when cutoff > since + 10
  ];

  // When cutoff > since, cutoff is the stricter lower bound.
  const usFiltered = footprintBatch('us', dirtyRows, {}, since, since + 20);
  assert.equal(usFiltered.buckets.size, 0);
  assert.equal(Boolean(usFiltered.gap), false);

  // Non-US markets also ignore valid-looking rows that lack an id.
  const cryptoNoId = footprintBatch('crypto', [{ time: since + 5, price: 100, qty: 1, side: 'ask' }], {}, since, cutoff);
  assert.equal(cryptoNoId.buckets.size, 0);
  assert.equal(Boolean(cryptoNoId.gap), false);
});

test('footprintBatch out-of-order timestamps: US drops < cursor.time while ID-based markets bucket by trade time', () => {
  const since = BASE_TIME;
  const cutoff = since - 86400;

  // US market relies on unseenPrints: once t=since+10 advances cursor.time, earlier timestamps in the same or next batch drop.
  const usCursor = {};
  const usOutOfOrder = footprintBatch('us', [
    { time: since + 10, price: 100, qty: 2 },
    { time: since + 5, price: 99, qty: 5 }, // out-of-order: < stamp.time (since+10) -> dropped
    { time: since + 10, price: 100, qty: 2 }, // duplicate multiplicity at since+10 -> kept
  ], usCursor, since, cutoff);
  assert.equal(Boolean(usOutOfOrder.gap), false);
  assert.deepEqual([...usOutOfOrder.buckets.values()], [
    { minute: since, price: 100, buy: 0, sell: 0, unknown: 4, fills: 2 },
  ]);

  const usLateBatch = footprintBatch('us', [
    { time: since + 10, price: 100, qty: 2 },
    { time: since + 9, price: 101, qty: 3 }, // older than cursor.time -> ignored
  ], usCursor, since, cutoff);
  assert.equal(usLateBatch.buckets.size, 0);

  // Crypto / Upbit / KR filter by ID, so a newer ID with an earlier timestamp (still >= since/cutoff) buckets into its earlier minute.
  const cryptoCursor = {};
  const c1 = footprintBatch('crypto', [
    { id: '100', time: since + 65, price: 90000, qty: 1, side: 'ask' },
  ], cryptoCursor, since, cutoff);
  assert.equal(c1.buckets.has(`${since + 60}/90000`), true);

  const c2 = footprintBatch('crypto', [
    { id: '101', time: since + 15, price: 90000, qty: 2, side: 'bid' }, // newer id, earlier minute
    { id: '99', time: since + 120, price: 90100, qty: 5, side: 'ask' }, // older id, newer time -> filtered out
  ], cryptoCursor, since, cutoff);
  assert.equal(Boolean(c2.gap), false);
  assert.deepEqual([...c2.buckets.values()], [
    { minute: since, price: 90000, buy: 0, sell: 2, unknown: 0, fills: 1 },
  ]);

  // Out-of-order IDs inside one crypto batch: both > initial cursor.id so both bucket, but backward ID step sets gap=true.
  const oooIdCursor = { id: '100', side: 'ask', price: 90000 };
  const oooIdRes = footprintBatch('spot', [
    { id: '102', time: since + 2, price: 90010, qty: 1, side: 'ask' },
    { id: '101', time: since + 1, price: 90005, qty: 2, side: 'bid' },
  ], oooIdCursor, since, cutoff);
  assert.equal(Boolean(oooIdRes.gap), true);
  assert.equal(oooIdRes.buckets.size, 2);
});

test('footprintBatch minute boundaries and price tick binning edge cases across crypto, spot, upbit, kr, us', () => {
  const since = BASE_TIME;
  const cutoff = since - 86400;

  // 1) Minute boundary + fractional ticks + equal numeric prices in crypto/spot.
  const spotCursor = {};
  const spotRes = footprintBatch('spot', [
    { id: '1', time: since, price: 0.00012345, qty: 10, side: 'ask' },
    { id: '2', time: since + 59.999, price: 0.00012345, qty: 5, side: 'bid' },
    { id: '3', time: since + 59.999, price: 0.00012346, qty: 2, side: 'ask' },
    { id: '4', time: since + 60, price: 0.00012345, qty: 3, side: 'ask' },
    { id: '5', time: since + 61, price: 100, qty: 0.1, side: 'ask' },
    { id: '6', time: since + 62, price: 100.0, qty: 0.2, side: 'ask' },
  ], spotCursor, since, cutoff);
  assert.equal(Boolean(spotRes.gap), false);
  assert.deepEqual(spotRes.buckets.get(`${since}/0.00012345`), {
    minute: since, price: 0.00012345, buy: 10, sell: 5, unknown: 0, fills: 2,
  });
  assert.deepEqual(spotRes.buckets.get(`${since}/0.00012346`), {
    minute: since, price: 0.00012346, buy: 2, sell: 0, unknown: 0, fills: 1,
  });
  assert.deepEqual(spotRes.buckets.get(`${since + 60}/0.00012345`), {
    minute: since + 60, price: 0.00012345, buy: 3, sell: 0, unknown: 0, fills: 1,
  });
  const sumBucket = spotRes.buckets.get(`${since + 60}/100`);
  assert.equal(sumBucket.fills, 2);
  assert.ok(Math.abs(sumBucket.buy - 0.3) < 1e-12);

  // Spot gap on skipped BigInt ID flags gap=true (note: unlike upbit/kr/us, spot/crypto preserves cursor.side).
  const spotGap = footprintBatch('spot', [
    { id: '8', time: since + 63, price: 100, qty: 1 },
  ], spotCursor, since, cutoff);
  assert.equal(Boolean(spotGap.gap), true);
  assert.equal(spotGap.buckets.get(`${since + 60}/100`).buy, 1);

  // 2) Upbit >53-bit BigInt IDs, fractional KRW altcoin prices, and snapshot overlap vs gap.
  const upbitCursor = {};
  const idA = '9007199254740993';
  const idB = '9007199254740999';
  const idC = '9007199254741005';
  footprintBatch('upbit', [
    { id: idA, time: since, price: 12.5, qty: 4, side: 'ask' },
  ], upbitCursor, since, cutoff);
  const upbitContiguousSnapshot = footprintBatch('upbit', [
    { id: idA, time: since, price: 12.5, qty: 4, side: 'ask' },
    { id: idB, time: since + 1, price: 12.6, qty: 2, side: 'bid' },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(upbitContiguousSnapshot.gap), false);
  assert.equal(upbitCursor.id, idB);
  assert.deepEqual(upbitContiguousSnapshot.buckets.get(`${since}/12.6`), {
    minute: since, price: 12.6, buy: 0, sell: 2, unknown: 0, fills: 1,
  });

  // Missing cursor.id in Upbit rows triggers gap and clears cursor.side before bucketing.
  const upbitGap = footprintBatch('upbit', [
    { id: idC, time: since + 2, price: 12.6, qty: 3 },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(upbitGap.gap), true);
  assert.deepEqual(upbitGap.buckets.get(`${since}/12.6`), {
    minute: since, price: 12.6, buy: 0, sell: 0, unknown: 3, fills: 1,
  });

  // 3) KR tick-rule inference, equal-price side persistence, and prefix-change gap detection.
  const krCursor = {};
  const kr1 = footprintBatch('kr', [
    { id: '2026112609-100', time: since, price: 70000, qty: 2 }, // initial -> unknown
    { id: '2026112609-105', time: since + 1, price: 70100, qty: 5 }, // uptick -> ask/buy
    { id: '2026112609-108', time: since + 2, price: 70100, qty: 3 }, // unchanged -> keeps ask/buy
    { id: '2026112609-110', time: since + 3, price: 70000, qty: 2 }, // downtick -> bid/sell
  ], krCursor, since, cutoff);
  assert.equal(Boolean(kr1.gap), false);
  assert.deepEqual(kr1.buckets.get(`${since}/70000`), {
    minute: since, price: 70000, buy: 0, sell: 2, unknown: 2, fills: 2,
  });
  assert.deepEqual(kr1.buckets.get(`${since}/70100`), {
    minute: since, price: 70100, buy: 8, sell: 0, unknown: 0, fills: 2,
  });

  // Changing YYYYMMDDHH prefix triggers gap even when cumulative volume delta equals qty.
  const krHourRoll = footprintBatch('kr', [
    { id: '2026112610-114', time: since + 4, price: 70200, qty: 4 },
  ], krCursor, since, cutoff);
  assert.equal(Boolean(krHourRoll.gap), true);
  assert.deepEqual(krHourRoll.buckets.get(`${since}/70200`), {
    minute: since, price: 70200, buy: 0, sell: 0, unknown: 4, fills: 1,
  });

  // 4) US sub-dollar / cent ticks and JSON-serialized cursor multiplicity.
  let usCursor = {};
  const us1 = footprintBatch('us', [
    { time: since, price: 0.9999, qty: 10 },
    { time: since, price: 0.9999, qty: 10 }, // identical same-second multiplicity -> 2 fills
    { time: since, price: 0.9999, qty: 15 }, // distinct qty at same price/second
    { time: since, price: 1.01, qty: 5 }, // uptick -> ask/buy
  ], usCursor, since, cutoff);
  assert.equal(Boolean(us1.gap), false);
  assert.deepEqual(us1.buckets.get(`${since}/0.9999`), {
    minute: since, price: 0.9999, buy: 0, sell: 0, unknown: 35, fills: 3,
  });
  assert.deepEqual(us1.buckets.get(`${since}/1.01`), {
    minute: since, price: 1.01, buy: 5, sell: 0, unknown: 0, fills: 1,
  });

  usCursor = JSON.parse(JSON.stringify(usCursor));
  const us2 = footprintBatch('us', [
    { time: since, price: 0.9999, qty: 10 },
    { time: since, price: 0.9999, qty: 10 },
    { time: since, price: 0.9999, qty: 15 },
    { time: since, price: 1.01, qty: 5 },
    { time: since, price: 1.01, qty: 5 }, // one extra fill at same second
  ], usCursor, since, cutoff);
  assert.equal(Boolean(us2.gap), false);
  assert.deepEqual([...us2.buckets.values()], [
    { minute: since, price: 1.01, buy: 5, sell: 0, unknown: 0, fills: 1 },
  ]);
});

test('unseenPrints, priceStep, and DataQuality forwarding behave consistently across markets', async t => {
  // unseenPrints edge cases
  const cursor = { time: -Infinity, counts: new Map() };
  assert.deepEqual(unseenPrints([], cursor), []);
  assert.equal(cursor.time, -Infinity);

  const first = unseenPrints([
    { time: 200, price: 50, qty: 1 },
    { time: 199, price: 50, qty: 2 }, // older than 200 -> skipped
    { time: 200, price: 50, qty: 2 }, // distinct price/qty key '50/2'
  ], cursor);
  assert.deepEqual(first, [
    { time: 200, price: 50, qty: 1 },
    { time: 200, price: 50, qty: 2 },
  ]);
  assert.equal(cursor.counts.get('50/1'), 1);
  assert.equal(cursor.counts.get('50/2'), 1);

  // priceStep brackets across KR, crypto, and US
  assert.equal(priceStep('kr', 1999), 1);
  assert.equal(priceStep('kr', 2000), 5);
  assert.equal(priceStep('kr', 5000), 10);
  assert.equal(priceStep('kr', 20000), 50);
  assert.equal(priceStep('kr', 50000), 100);
  assert.equal(priceStep('kr', 200000), 500);
  assert.equal(priceStep('kr', 500000), 1000);
  assert.ok(Math.abs(priceStep('crypto', 10000) - 10) < 1e-12);
  assert.ok(Math.abs(priceStep('spot', 0.5) - 0.0001) < 1e-12);
  assert.equal(priceStep('upbit', 1000), 1);
  assert.equal(priceStep('us', 1), 0.01);
  assert.equal(priceStep('us', 0.9999), 0.0001);

  // DataQuality forwarded through public US polling (which uses unseenPrints internally)
  const expectedQuality = {
    mode: 'sample',
    stale: false,
    sideInferred: true,
    sourceTime: BASE_TIME,
    note: 'Nasdaq 최근 체결 표본',
  };
  const receivedQuality = [];
  const feed = createMarketFeed({
    access: { us: false },
    client: {
      async getPrints() {
        return {
          prints: [
            { time: BASE_TIME, price: 100, qty: 1 },
            { time: BASE_TIME, price: 100.05, qty: 2 },
          ],
          source: 'Nasdaq 최근 체결 표본',
          quality: expectedQuality,
        };
      },
    },
    onFootprints() {},
    onStatus() {},
    onQuality: q => receivedQuality.push(q),
  });

  const release = feed.subscribeBars({ exchange: 'us', symbol: 'AAPL', interval: '1m' }, () => {});
  t.after(release);
  await settled();
  assert.deepEqual(receivedQuality, [expectedQuality]);
});
