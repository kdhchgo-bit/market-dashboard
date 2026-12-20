import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createOrderHistory, footprintBatch } from '../feeds/order-history.mjs';

const baseTime = 1800000000;
const sampleBook = { bids: [[99, 3]], asks: [[101, 4]], source: 'test' };
const settled = () => new Promise(resolve => setImmediate(resolve));

function makeTempFile(name = 'order-history-r6f.sqlite') {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-oh-r6f-'));
  return { dir, file: join(dir, name) };
}

test('footprintBatch safeBigId ignores non-numeric ids without throwing BigInt SyntaxError', () => {
  const cursor = { id: '100' };
  const rows = [
    { id: 'abc', time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: '', time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: '   ', time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: '12.34', time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: NaN, time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: {}, time: baseTime, price: 100, qty: 1, side: 'ask' },
    { id: '101', time: baseTime, price: 100, qty: 2, side: 'ask' },
    { id: 103, time: baseTime, price: 100, qty: 3, side: 'bid' },
  ];

  const batch = footprintBatch('crypto', rows, cursor, baseTime - 60, baseTime - 60);
  assert.equal(batch.gap, true);
  assert.equal(cursor.id, '103');
  const row = batch.buckets.get(`${Math.floor(baseTime / 60) * 60}/100`);
  assert.deepEqual(row, {
    minute: Math.floor(baseTime / 60) * 60,
    price: 100,
    buy: 2,
    sell: 3,
    unknown: 0,
    fills: 2,
  });

  // Also handles corrupt non-numeric cursor.id without throwing.
  const corruptCursor = { id: 'not-a-bigint' };
  const batch2 = footprintBatch('upbit', [{ id: '200', time: baseTime, price: 50, qty: 4 }], corruptCursor, baseTime - 60, baseTime - 60);
  assert.equal(corruptCursor.id, '200');
  assert.equal(batch2.buckets.size, 1);
});

test('collect updates checked timestamp on collection failure without advancing cursor', async t => {
  const { dir, file } = makeTempFile();
  let now = baseTime;
  let shouldThrow = true;
  let history2;
  const history = createOrderHistory({
    file,
    now: () => now * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => (shouldThrow ? null : [{ time: baseTime, price: 100, qty: 2 }]),
  });
  t.after(() => {
    history2?.close();
    history.close();
    rmSync(dir, { recursive: true, force: true });
  });

  history.setRecording({ market: 'us', symbol: 'AAPL', enabled: true });
  await settled();

  const failed = history.read({ market: 'us', symbol: 'AAPL', from: baseTime - 60, to: baseTime + 60 });
  assert.equal(failed.checked, baseTime);
  assert.ok(failed.error);
  assert.equal(failed.bars.length, 0);

  // Recover on next restart/poll: cursor was not corrupted or advanced.
  history.close();
  now += 10;
  shouldThrow = false;
  history2 = createOrderHistory({
    file,
    now: () => now * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => [{ time: baseTime, price: 100, qty: 2 }],
  });
  await settled();

  const ok = history2.read({ market: 'us', symbol: 'AAPL', from: baseTime - 60, to: baseTime + 60 });
  assert.equal(ok.checked, baseTime + 10);
  assert.equal(ok.error, undefined);
  assert.equal(ok.bars.length, 1);
  assert.equal(ok.bars[0].fills, 1);
});

test('prune and inserts are atomic inside BEGIN/COMMIT and rollback preserves old rows, lastPrune, and cursor while updating checked', async t => {
  const { dir, file } = makeTempFile();
  let now = baseTime;
  const oldTime = baseTime - 8 * 86400;

  // Seed DB with an enabled instrument and expired book/footprint rows, plus an ABORT trigger on footprints insert.
  {
    const h = createOrderHistory({
      file,
      now: () => now * 1000,
      periodMs: 3600000,
      fetchBook: async () => sampleBook,
      fetchTrades: async () => [],
    });
    h.setRecording({ market: 'us', symbol: 'AAPL', enabled: true });
    await settled();
    h.close();
  }

  const raw = new DatabaseSync(file);
  raw.exec(`CREATE TRIGGER abort_fp BEFORE INSERT ON footprints BEGIN SELECT RAISE(ABORT, 'forced tx failure'); END;`);
  raw.close();

  // Reopen at `now`: startup prune() runs at `now`, so `lastPrune` is `now`.
  // Advancing `now` inside `fetchTrades` by 4000s causes `prune()` to run inside `collect()`'s transaction.
  now += 4000;
  const h2 = createOrderHistory({
    file,
    now: () => now * 1000,
    periodMs: 3600000,
    fetchBook: async () => sampleBook,
    fetchTrades: async () => {
      now += 4000;
      return [{ time: baseTime, price: 100, qty: 5 }];
    },
  });
  t.after(() => {
    h2.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Insert old rows after startup prune() (bypassing abort_fp temporarily) so collect() has old rows to prune.
  const raw3 = new DatabaseSync(file);
  raw3.exec('DROP TRIGGER abort_fp;');
  raw3.prepare('INSERT OR REPLACE INTO books VALUES(?,?,?,?)').run('us', 'AAPL', oldTime, JSON.stringify(sampleBook));
  raw3.prepare('INSERT OR REPLACE INTO footprints VALUES(?,?,?,?,?,?,?,?)').run('us', 'AAPL', oldTime, 90, 1, 0, 0, 1);
  raw3.exec(`CREATE TRIGGER abort_fp BEFORE INSERT ON footprints BEGIN SELECT RAISE(ABORT, 'forced tx failure'); END;`);
  raw3.close();

  await settled();

  // Before read() triggers prune(), verify old rows are still intact because collect()'s prune() rolled back with the tx.
  const checkDb = new DatabaseSync(file, { readOnly: true });
  assert.equal(checkDb.prepare('SELECT count(*) c FROM books WHERE time=?').get(oldTime).c, 1);
  assert.equal(checkDb.prepare('SELECT count(*) c FROM footprints WHERE time=?').get(oldTime).c, 1);
  assert.equal(checkDb.prepare('SELECT cursor FROM instruments WHERE market=? AND symbol=?').get('us', 'AAPL').cursor, '{}');
  checkDb.close();

  // Drop trigger and call read() at same `now`: because lastPrune was NOT updated on rollback, read() prunes the old rows!
  const raw4 = new DatabaseSync(file);
  raw4.exec('DROP TRIGGER abort_fp;');
  raw4.close();

  const afterFail = h2.read({ market: 'us', symbol: 'AAPL', from: baseTime - 60, to: baseTime + 60 });
  assert.equal(afterFail.error, 'forced tx failure');
  assert.equal(afterFail.checked, now);
  assert.equal(afterFail.bars.length, 0);

  const checkDb2 = new DatabaseSync(file, { readOnly: true });
  assert.equal(checkDb2.prepare('SELECT count(*) c FROM books WHERE time=?').get(oldTime).c, 0);
  assert.equal(checkDb2.prepare('SELECT count(*) c FROM footprints WHERE time=?').get(oldTime).c, 0);
  checkDb2.close();
});
