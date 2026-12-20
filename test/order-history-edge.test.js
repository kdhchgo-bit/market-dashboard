import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';
import { unseenPrints } from '../src/market-data.js';

const us = { market: 'us', symbol: 'AAPL' };
const baseTime = 1800000000;
const sampleBook = { bids: [[99, 3]], asks: [[101, 4]], source: 'test' };
const settled = () => new Promise(resolve => setImmediate(resolve));

function makeTempFile(name = 'order-history.local.sqlite') {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-oh-edge-'));
  return { dir, file: join(dir, name) };
}

test('corrupt or non-SQLite order-history.local.sqlite fails cleanly without unhandled rejections and recovers when replaced', async t => {
  const rejections = [];
  const onRejection = reason => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  // 1a. Plain non-SQLite bytes present on disk at construction time.
  const { dir: dir1, file: textCorruptFile } = makeTempFile();
  t.after(() => rmSync(dir1, { recursive: true, force: true }));
  writeFileSync(textCorruptFile, 'not a sqlite database\n');
  assert.throws(
    () => createOrderHistory({ file: textCorruptFile, fetchBook: async () => sampleBook, fetchTrades: async () => [] }),
    err => err instanceof Error && /not a database|sqlite/i.test(err.message),
  );
  // Failed open() must close its handle so the corrupt file can be deleted on Windows.
  unlinkSync(textCorruptFile);

  // 1b. Truncated/corrupt SQLite header bytes present on disk at construction time.
  const { dir: dir2, file: headerCorruptFile } = makeTempFile();
  let recovered;
  let checkDb;
  t.after(() => {
    try { checkDb?.close(); } catch {}
    try { recovered?.close(); } catch {}
    rmSync(dir2, { recursive: true, force: true });
  });
  writeFileSync(headerCorruptFile, Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(64, 0xff)]));
  assert.throws(
    () => createOrderHistory({ file: headerCorruptFile, fetchBook: async () => sampleBook, fetchTrades: async () => [] }),
    err => err instanceof Error,
  );

  // 1c. Recovery after removing corrupt file.
  unlinkSync(headerCorruptFile);
  let now = baseTime;
  recovered = createOrderHistory({
    file: headerCorruptFile,
    now: () => now * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => [{ time: baseTime, price: 100, qty: 2 }],
  });
  recovered.setRecording({ ...us, enabled: true });
  await settled();
  const data = recovered.read({ ...us, from: baseTime - 60, to: baseTime + 60 });
  assert.equal(data.enabled, true);
  assert.equal(data.books.length, 1);
  assert.equal(data.bars.length, 1);
  recovered.close();

  checkDb = new DatabaseSync(headerCorruptFile, { readOnly: true });
  assert.equal(checkDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  checkDb.close();
  assert.equal(rejections.length, 0);
});

test('setRecording before/after open(), consecutive open() initError/retry, and same-second watermark preservation', async t => {
  const rejections = [];
  const onRejection = reason => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  const { dir, file } = makeTempFile();
  let now = baseTime;
  let trades = [{ time: baseTime, price: 100, qty: 2 }, { time: baseTime, price: 101, qty: 1 }];
  let polls = 0;

  const history = createOrderHistory({
    file,
    now: () => now * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => {
      polls += 1;
      return trades;
    },
  });
  t.after(() => {
    history.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Before open(): read() and setRecording(enabled: false) must not open or create the file.
  const initialRead = history.read({ ...us, from: baseTime - 60, to: baseTime + 60 });
  assert.equal(initialRead.enabled, false);
  assert.deepEqual(initialRead.books, []);
  assert.deepEqual(initialRead.bars, []);
  assert.deepEqual(initialRead.instruments, []);
  const offBeforeOpen = history.setRecording({ ...us, enabled: false });
  assert.equal(offBeforeOpen.enabled, false);
  assert.equal(existsSync(file), false);

  // Inject corrupt file before first open() via setRecording(enabled: true) -> initError, then retry after removing it.
  writeFileSync(file, 'corrupt-before-lazy-open');
  assert.throws(() => history.setRecording({ ...us, enabled: true }));
  assert.equal(polls, 0);
  unlinkSync(file);

  // Retry open() via setRecording(enabled: true) on the same instance succeeds.
  const started = history.setRecording({ ...us, enabled: true });
  assert.equal(started.enabled, true);
  await settled();
  assert.equal(polls, 1);

  // Idempotent enable does not restart or trigger extra open/poll.
  history.setRecording({ ...us, enabled: true });
  await settled();
  assert.equal(polls, 1);

  // Consecutive open() via adding another symbol reuses existing db cleanly.
  history.setRecording({ market: 'us', symbol: 'MSFT', enabled: true });
  await settled();
  assert.equal(polls, 2);

  // Guard checks after open(): KR exchange suffix rejected, max 4 concurrent instruments enforced.
  assert.throws(() => history.setRecording({ market: 'kr', symbol: '005930_NX', enabled: true }));
  history.setRecording({ market: 'kr', symbol: '005930', enabled: true });
  history.setRecording({ market: 'upbit', symbol: 'KRW-BTC', enabled: true });
  await settled();
  assert.throws(() => history.setRecording({ market: 'crypto', symbol: 'BTCUSDT', enabled: true }));

  // Toggle AAPL off and back on within the same second: keeps deduplication watermark, resets side/price.
  history.setRecording({ ...us, enabled: false });
  trades = [
    { time: baseTime, price: 100, qty: 2 },
    { time: baseTime, price: 101, qty: 1 },
    { time: baseTime, price: 99, qty: 4 },
  ];
  history.setRecording({ ...us, enabled: true });
  await settled();

  const afterToggle = history.read({ ...us, from: baseTime - 60, to: baseTime + 60 });
  // Only the new 99x4 trade (unknown because cursor.side was cleared on re-enable) should be added.
  assert.deepEqual({ ...afterToggle.bars[0] }, { time: baseTime, buy: 1, sell: 0, unknown: 6, fills: 3 });
  assert.equal(rejections.length, 0);
});

test('close() is idempotent before/after open(), truncates WAL on close, and passes PRAGMA integrity_check', async t => {
  // Before open(): repeated close() is safe and subsequent setRecording throws.
  const { dir: unopenedDir, file: unopenedFile } = makeTempFile();
  t.after(() => rmSync(unopenedDir, { recursive: true, force: true }));
  const unopened = createOrderHistory({ file: unopenedFile, fetchBook: async () => sampleBook, fetchTrades: async () => [] });
  unopened.close();
  unopened.close();
  assert.equal(existsSync(unopenedFile), false);
  assert.throws(() => unopened.setRecording({ ...us, enabled: true }), /종료/);

  // After open(): writes create WAL frames; close() checkpoints with TRUNCATE and is idempotent.
  const { dir, file } = makeTempFile();
  const walFile = `${file}-wal`;
  const history = createOrderHistory({
    file,
    now: () => baseTime * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => [
      { time: baseTime, price: 100, qty: 3 },
      { time: baseTime, price: 102, qty: 5 },
    ],
  });
  let verify;
  t.after(() => {
    try { verify?.close(); } catch {}
    history.close();
    rmSync(dir, { recursive: true, force: true });
  });

  history.setRecording({ ...us, enabled: true });
  await settled();

  assert.equal(existsSync(file), true);
  assert.equal(existsSync(walFile), true);
  assert.ok(statSync(walFile).size > 0);

  history.close();
  history.close();
  history.close();

  assert.equal(!existsSync(walFile) || statSync(walFile).size === 0, true);
  assert.throws(() => history.setRecording({ ...us, enabled: true }), /종료/);

  verify = new DatabaseSync(file, { readOnly: true });
  assert.equal(verify.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const levels = verify.prepare('SELECT price, buy, sell, unknown, fills FROM footprints ORDER BY price').all();
  assert.deepEqual(levels.map(r => ({ ...r })), [
    { price: 100, buy: 0, sell: 0, unknown: 3, fills: 1 },
    { price: 102, buy: 5, sell: 0, unknown: 0, fills: 1 },
  ]);
  verify.close();
});

test('unseenPrints deduplicates snapshots while preserving same-second multiplicity', () => {
  const cursor = { time: -Infinity, counts: new Map() };

  const batch1 = unseenPrints([
    { time: 100, price: 50, qty: 2 },
    { time: 100, price: 50, qty: 2 },
    { time: 100, price: 51, qty: 1 },
  ], cursor);
  assert.equal(batch1.length, 3);
  assert.equal(cursor.time, 100);
  assert.equal(cursor.counts.get('50/2'), 2);
  assert.equal(cursor.counts.get('51/1'), 1);

  // Overlapping snapshot with older prints (time 99), already-seen prints (time 100),
  // one additional identical print at time 100, and a newer print at time 101.
  const batch2 = unseenPrints([
    { time: 99, price: 49, qty: 5 },
    { time: 100, price: 50, qty: 2 },
    { time: 100, price: 50, qty: 2 },
    { time: 100, price: 51, qty: 1 },
    { time: 100, price: 50, qty: 2 },
    { time: 101, price: 52, qty: 3 },
  ], cursor);
  assert.deepEqual(batch2, [
    { time: 100, price: 50, qty: 2 },
    { time: 101, price: 52, qty: 3 },
  ]);
  assert.equal(cursor.time, 101);
  assert.equal(cursor.counts.size, 1);
  assert.equal(cursor.counts.get('52/3'), 1);
});

test('footprintBatch maintains cursor continuity across batches and resets direction on gaps', () => {
  // US market with JSON serialization round-trip between batches.
  let usCursor = {};
  const since = 1800000000;
  const cutoff = since - 7 * 86400;

  const usB1 = footprintBatch('us', [
    { time: since, price: 100, qty: 2 },
    { time: since, price: 101, qty: 1 },
    { time: since, price: 0, qty: 5 }, // filtered: invalid price
    { time: since - 1, price: 100, qty: 1 }, // filtered: before since
  ], usCursor, since, cutoff);
  assert.equal(Boolean(usB1.gap), false);
  assert.deepEqual([...usB1.buckets.values()], [
    { minute: since, price: 100, buy: 0, sell: 0, unknown: 2, fills: 1 },
    { minute: since, price: 101, buy: 1, sell: 0, unknown: 0, fills: 1 },
  ]);

  usCursor = JSON.parse(JSON.stringify(usCursor));
  const usB2 = footprintBatch('us', [
    { time: since, price: 100, qty: 2 },
    { time: since, price: 101, qty: 1 },
    { time: since + 1, price: 101, qty: 4 },
    { time: since + 1, price: 99, qty: 3 },
  ], usCursor, since, cutoff);
  assert.equal(Boolean(usB2.gap), false);
  assert.deepEqual([...usB2.buckets.values()], [
    { minute: since, price: 101, buy: 4, sell: 0, unknown: 0, fills: 1 },
    { minute: since, price: 99, buy: 0, sell: 3, unknown: 0, fills: 1 },
  ]);

  // Non-overlapping US snapshot triggers gap and clears cursor.side / cursor.price.
  usCursor = JSON.parse(JSON.stringify(usCursor));
  const usB3 = footprintBatch('us', [
    { time: since + 10, price: 105, qty: 2 },
  ], usCursor, since, cutoff);
  assert.equal(Boolean(usB3.gap), true);
  assert.deepEqual([...usB3.buckets.values()], [
    { minute: since, price: 105, buy: 0, sell: 0, unknown: 2, fills: 1 },
  ]);

  // KR market: contiguous cumulative volume ID vs gap on skipped volume or date change.
  const krCursor = {};
  const krB1 = footprintBatch('kr', [
    { id: '2026112601-100', time: since, price: 70000, qty: 2 },
    { id: '2026112601-103', time: since, price: 70100, qty: 3 },
  ], krCursor, since, cutoff);
  assert.equal(Boolean(krB1.gap), false);
  assert.equal(krCursor.side, 'ask');

  const krB2 = footprintBatch('kr', [
    { id: '2026112601-103', time: since, price: 70100, qty: 3 }, // duplicate <= cursor.id
    { id: '2026112601-108', time: since + 1, price: 70100, qty: 5 }, // contiguous: 108 - 103 === 5
  ], krCursor, since, cutoff);
  assert.equal(Boolean(krB2.gap), false);
  assert.deepEqual([...krB2.buckets.values()], [
    { minute: since, price: 70100, buy: 5, sell: 0, unknown: 0, fills: 1 },
  ]);

  const krB3 = footprintBatch('kr', [
    { id: '2026112601-120', time: since + 2, price: 70100, qty: 4 }, // gap: 120 - 108 !== 4
  ], krCursor, since, cutoff);
  assert.equal(Boolean(krB3.gap), true);
  assert.deepEqual([...krB3.buckets.values()], [
    { minute: since, price: 70100, buy: 0, sell: 0, unknown: 4, fills: 1 },
  ]);

  // Crypto & Upbit BigInt ID continuity and gap checks.
  const cryptoCursor = {};
  footprintBatch('crypto', [
    { id: '100', time: since, price: 90000, qty: 1, side: 'ask' },
  ], cryptoCursor, since, cutoff);
  const cryptoB2 = footprintBatch('crypto', [
    { id: '100', time: since, price: 90000, qty: 1, side: 'ask' },
    { id: '101', time: since + 1, price: 90000, qty: 2, side: 'ask' },
  ], cryptoCursor, since, cutoff);
  assert.equal(Boolean(cryptoB2.gap), false);
  assert.equal(cryptoB2.buckets.get(`${since}/90000`).buy, 2);

  const cryptoB3 = footprintBatch('crypto', [
    { id: '105', time: since + 2, price: 90000, qty: 1, side: 'bid' },
  ], cryptoCursor, since, cutoff);
  assert.equal(Boolean(cryptoB3.gap), true);

  const upbitCursor = {};
  footprintBatch('upbit', [
    { id: '1000', time: since, price: 120000000, qty: 0.5, side: 'bid' },
  ], upbitCursor, since, cutoff);
  const upbitB2 = footprintBatch('upbit', [
    { id: '1000', time: since, price: 120000000, qty: 0.5, side: 'bid' },
    { id: '1005', time: since + 1, price: 120000000, qty: 0.25, side: 'bid' },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(upbitB2.gap), false);
  assert.equal(upbitB2.buckets.get(`${since}/120000000`).sell, 0.25);

  const upbitB3 = footprintBatch('upbit', [
    { id: '1010', time: since + 2, price: 120000000, qty: 0.1, side: 'ask' },
  ], upbitCursor, since, cutoff);
  assert.equal(Boolean(upbitB3.gap), true);
});
