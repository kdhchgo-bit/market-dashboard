import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createOrderHistory } from '../feeds/order-history.mjs';
import { createMarketEngine } from '../market-service.mjs';

const KEEP_SECONDS = 7 * 86400;
const BASE_TIME = 1800000000; // divisible by 60 (30,000,000 * 60)
const settled = () => new Promise(resolve => setImmediate(resolve));

function makeTempDir(prefix = 'market-desk-sqlite-wal-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, file: join(dir, 'order-history.local.sqlite') };
}

function makeBook(mid = 100, count = 2) {
  const bids = [];
  const asks = [];
  for (let i = 0; i < count; i++) {
    bids.push([mid - 1 - i, i + 1]);
    asks.push([mid + 1 + i, i + 1]);
  }
  return { bids, asks, source: 'offline-test' };
}

function createOfflineMarketEngine(t, { dataDirectory, historyFile, fetchHandler } = {}) {
  const ranksFile = join(dataDirectory, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (fetchHandler) return fetchHandler(u);
    if (u.startsWith('https://api.binance.com/api/v3/depth?')) {
      return new Response(JSON.stringify({
        lastUpdateId: 1,
        bids: [['95000', '1.5'], ['94990', '2.0']],
        asks: [['95010', '1.2'], ['95020', '3.0']],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.startsWith('https://api.binance.com/api/v3/aggTrades?')) {
      // Must be >= the fractional `since` recorded at setRecording(), so round up.
      const tsMs = (Math.ceil(Date.now() / 1000) + 1) * 1000;
      return new Response(JSON.stringify([
        { a: 1, T: tsMs, p: '95010', q: '0.5', m: false },
        { a: 2, T: tsMs, p: '95000', q: '0.25', m: true },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected offline fetch URL: ' + u);
  });

  return createMarketEngine({
    dataDirectory,
    ...(historyFile ? { historyFile } : {}),
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: class UnusedWebSocket {},
    connect: () => {
      throw new Error('Unexpected TCP connect in offline test');
    },
  });
}

test('order-history.local.sqlite initializes lazily with WAL pragmas, schema, indexes, and restarts active instruments', async t => {
  const { dir, file } = makeTempDir();
  t.after(() => {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  let nowSec = BASE_TIME;
  let polls = 0;
  const history = createOrderHistory({
    file,
    now: () => nowSec * 1000,
    periodMs: 3600000,
    fetchBook: async () => makeBook(100, 25), // 25 levels -> normalized/truncated to top 20
    fetchTrades: async () => {
      polls += 1;
      return [
        { time: nowSec, price: 100, qty: 2 },
        { time: nowSec, price: 101, qty: 3 },
      ];
    },
  });
  t.after(() => history.close());

  // Lazy open: read() before any enabled recording must not create order-history.local.sqlite
  const preOpen = history.read({ market: 'us', symbol: 'AAPL', from: BASE_TIME, to: BASE_TIME + 60 });
  assert.equal(preOpen.enabled, false);
  assert.deepEqual(preOpen.instruments, []);
  assert.equal(existsSync(file), false);

  const started = history.setRecording({ market: 'us', symbol: 'AAPL', enabled: true });
  assert.equal(started.enabled, true);
  await settled();
  assert.equal(polls, 1);
  assert.equal(existsSync(file), true);

  // Verify book level normalization cap (max 20 levels)
  const snap = history.read({ market: 'us', symbol: 'AAPL', from: BASE_TIME, to: BASE_TIME + 60 });
  assert.equal(snap.books.length, 1);
  assert.equal(snap.books[0].bids.length, 20);
  assert.equal(snap.books[0].asks.length, 20);

  history.close();

  // Inspect SQLite WAL configuration, WITHOUT ROWID tables, and expiry indexes
  const probe = new DatabaseSync(file);
  try {
    assert.equal(probe.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    // journal_size_limit is per-connection (not persisted), so only journal_mode persists in the file.
    assert.equal(probe.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');

    const tables = probe.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('instruments','books','footprints') ORDER BY name"
    ).all();
    assert.deepEqual(tables.map(r => r.name), ['books', 'footprints', 'instruments']);
    assert.match(tables[0].sql, /WITHOUT ROWID/i);
    assert.match(tables[1].sql, /WITHOUT ROWID/i);

    const indexes = probe.prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('book_expiry','footprint_expiry') ORDER BY name"
    ).all();
    assert.deepEqual(indexes.map(r => r.name), ['book_expiry', 'footprint_expiry']);

    // Add a disabled instrument row directly so we can verify startup only resumes enabled=1
    probe.prepare(
      "INSERT INTO instruments(market,symbol,enabled,since,cursor) VALUES('us','MSFT',0,?,'{}')"
    ).run(BASE_TIME);
  } finally {
    probe.close();
  }

  // Reconstructing createOrderHistory on an existing order-history.local.sqlite auto-opens and resumes only enabled=1
  nowSec += 10;
  let resumedPolls = [];
  const reopened = createOrderHistory({
    file,
    now: () => nowSec * 1000,
    periodMs: 3600000,
    fetchBook: async (market, symbol) => {
      resumedPolls.push(`${market}/${symbol}`);
      return makeBook(100, 2);
    },
    fetchTrades: async () => [{ time: nowSec, price: 102, qty: 1 }],
  });
  t.after(() => reopened.close());
  await settled();

  assert.deepEqual(resumedPolls, ['us/AAPL']);
  const afterReopen = reopened.read({ market: 'us', symbol: 'AAPL', from: BASE_TIME, to: BASE_TIME + 60 });
  assert.equal(afterReopen.enabled, true);
  assert.equal(afterReopen.instruments.length, 2);
  assert.deepEqual(
    afterReopen.instruments.map(r => ({ ...r })),
    [
      { market: 'us', symbol: 'AAPL', enabled: 1 },
      { market: 'us', symbol: 'MSFT', enabled: 0 },
    ],
  );
  reopened.close();
});

test('large batch inserts, multi-market/symbol query isolation, and query/retention/limit boundaries', async t => {
  const { dir, file } = makeTempDir();
  t.after(() => {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  let nowSec = BASE_TIME + 300; // 5 minutes past BASE_TIME
  const tradesByKey = new Map();
  const booksByKey = new Map();

  const history = createOrderHistory({
    file,
    now: () => nowSec * 1000,
    periodMs: 3600000,
    fetchBook: async (market, symbol) => booksByKey.get(`${market}/${symbol}`) ?? makeBook(100, 2),
    fetchTrades: async (market, symbol) => tradesByKey.get(`${market}/${symbol}`) ?? [],
  });
  t.after(() => history.close());

  // Build a 1,500-trade batch for spot/BTCUSDT across 10 minutes and 5 price levels
  const largeBatch = [];
  for (let i = 0; i < 1500; i++) {
    const minuteOffset = Math.floor(i / 150) * 60; // 10 minutes: BASE_TIME .. BASE_TIME + 540
    const time = BASE_TIME + minuteOffset + (i % 55);
    const price = 95000 + (i % 5) * 10;
    const side = i % 3 === 0 ? 'ask' : i % 3 === 1 ? 'bid' : undefined;
    largeBatch.push({
      id: String(10000 + i),
      time,
      price,
      qty: 1 + (i % 4),
      ...(side ? { side } : {}),
    });
  }
  tradesByKey.set('spot/BTCUSDT', largeBatch);
  booksByKey.set('spot/BTCUSDT', makeBook(95020, 3));

  // Same symbol 'BTCUSDT' in 'crypto' market must remain strictly isolated from 'spot'
  tradesByKey.set('crypto/BTCUSDT', [
    { id: '5001', time: BASE_TIME + 120, price: 96000, qty: 10, side: 'ask' },
  ]);
  booksByKey.set('crypto/BTCUSDT', makeBook(96000, 1));

  // Upbit and US instruments up to maxRecording = 4
  tradesByKey.set('upbit/KRW-BTC', [
    { id: '8001', time: BASE_TIME + 60, price: 130000000, qty: 0.5, side: 'bid' },
  ]);
  tradesByKey.set('us/AAPL', [
    { time: BASE_TIME + 300, price: 220, qty: 7 },
  ]);

  // Set nowSec to BASE_TIME so prior.since = BASE_TIME allows all 10 minutes (>= since)
  nowSec = BASE_TIME;
  history.setRecording({ market: 'spot', symbol: 'BTCUSDT', enabled: true });
  history.setRecording({ market: 'crypto', symbol: 'BTCUSDT', enabled: true });
  history.setRecording({ market: 'upbit', symbol: 'KRW-BTC', enabled: true });
  history.setRecording({ market: 'us', symbol: 'AAPL', enabled: true });
  await settled();

  // 5th concurrent recording must throw maxRecording (4) limit
  assert.throws(
    () => history.setRecording({ market: 'kr', symbol: '005930', enabled: true }),
    /네 종목/,
  );
  // Disabling one slot frees capacity for kr/005930
  history.setRecording({ market: 'us', symbol: 'AAPL', enabled: false });
  assert.throws(
    () => history.setRecording({ market: 'kr', symbol: '005930_NX', enabled: true }),
    /접미사/,
  );
  tradesByKey.set('kr/005930', [
    { id: '2026112601-10', time: BASE_TIME, price: 70000, qty: 10 },
  ]);
  history.setRecording({ market: 'kr', symbol: '005930', enabled: true });
  await settled();

  // Verify large batch aggregation across 10 minutes (150 fills per minute)
  const spotRead = history.read({
    market: 'spot',
    symbol: 'BTCUSDT',
    from: BASE_TIME,
    to: BASE_TIME + 600,
    minute: BASE_TIME + 120,
  });
  assert.equal(spotRead.bars.length, 10);
  const totalFills = spotRead.bars.reduce((acc, bar) => acc + bar.fills, 0);
  assert.equal(totalFills, 1500);
  assert.equal(spotRead.bars[0].fills, 150);
  // readLevels ordered DESC by price
  assert.deepEqual(spotRead.levels.map(l => l.price), [95040, 95030, 95020, 95010, 95000]);

  // Verify market isolation between spot/BTCUSDT and crypto/BTCUSDT
  const cryptoRead = history.read({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: BASE_TIME,
    to: BASE_TIME + 600,
    minute: BASE_TIME + 120,
  });
  assert.equal(cryptoRead.bars.length, 1);
  assert.deepEqual({ ...cryptoRead.bars[0] }, {
    time: BASE_TIME + 120,
    buy: 10,
    sell: 0,
    unknown: 0,
    fills: 1,
  });

  // Query range & minute-snapping boundaries
  // 2h max window (7200s) allowed, 7201s rejected
  const twoHour = history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 7200 });
  assert.equal(twoHour.from, BASE_TIME);
  assert.equal(twoHour.to, BASE_TIME + 7200);
  assert.throws(
    () => history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 7201 }),
    /두 시간/,
  );
  assert.throws(
    () => history.read({ market: 'spot', symbol: 'BTCUSDT', from: -1, to: 60 }),
    /두 시간/,
  );
  assert.throws(
    () => history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME }),
    /두 시간/,
  );

  // Half-open [from, to) snapping and minute boundary checks
  const snapped = history.read({
    market: 'spot',
    symbol: 'BTCUSDT',
    from: BASE_TIME + 17,
    to: BASE_TIME + 61,
    minute: BASE_TIME,
  });
  assert.equal(snapped.from, BASE_TIME);
  assert.equal(snapped.to, BASE_TIME + 120);
  assert.equal(snapped.bars.length, 2);

  // minute === to is excluded by half-open [from, to)
  assert.throws(
    () => history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 120, minute: BASE_TIME + 120 }),
    /분을 선택/,
  );
  // minute not aligned to 60s is rejected
  assert.throws(
    () => history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 120, minute: BASE_TIME + 30 }),
    /분을 선택/,
  );

  // Retention boundary & prune() 3600s throttle verification:
  // Advance clock by 7 days + 60s. Because lastPrune was BASE_TIME,
  // (nowSec - lastPrune) >= 3600 triggers prune() with cutoff = nowSec - KEEP_SECONDS = BASE_TIME + 60.
  // Therefore BASE_TIME (< cutoff) must be pruned, while BASE_TIME + 60 (=== cutoff) must be retained!
  nowSec = BASE_TIME + KEEP_SECONDS + 60;
  const afterPrune = history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 600 });
  assert.equal(afterPrune.bars.length, 9);
  assert.equal(afterPrune.bars[0].time, BASE_TIME + 60);
  assert.equal(afterPrune.books.length, 0); // book recorded at BASE_TIME (< BASE_TIME + 60) was pruned

  // Advance clock by only 1800s (< 3600s prune throttle): BASE_TIME + 60..1800 stay unpruned until 3600s elapses
  nowSec += 1800;
  const throttled = history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 600 });
  assert.equal(throttled.bars.length, 9);
  assert.equal(throttled.bars[0].time, BASE_TIME + 60);

  // Advance another 1800s (total 3600s since last prune): cutoff becomes BASE_TIME + 3660, pruning all 10 minutes
  nowSec += 1800;
  const prunedAll = history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 600 });
  assert.equal(prunedAll.bars.length, 0);

  history.close();
});

test('close() checkpoints WAL, releases all Windows file handles for immediate rmSync, and rejects post-close writes', async t => {
  const rejections = [];
  const onRejection = reason => rejections.push(reason);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));

  const { dir, file } = makeTempDir();
  t.after(() => {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  let releaseInFlight;
  let pollIndex = 0;
  const history = createOrderHistory({
    file,
    now: () => BASE_TIME * 1000,
    periodMs: 3600000,
    fetchBook: async () => makeBook(500, 10),
    fetchTrades: async () => {
      pollIndex += 1;
      if (pollIndex === 1) {
        const batch = [];
        for (let i = 0; i < 500; i++) {
          batch.push({ id: String(i + 1), time: BASE_TIME + (i % 50), price: 500 + (i % 10), qty: 2, side: 'ask' });
        }
        return batch;
      }
      return new Promise(resolve => {
        releaseInFlight = resolve;
      });
    },
  });

  history.setRecording({ market: 'spot', symbol: 'BTCUSDT', enabled: true });
  await settled();

  // Trigger a second in-flight fetch on another instrument, then close while it is pending
  history.setRecording({ market: 'crypto', symbol: 'ETHUSDT', enabled: true });

  const walFile = `${file}-wal`;
  const shmFile = `${file}-shm`;
  assert.equal(existsSync(file), true);
  assert.equal(existsSync(walFile), true);
  assert.ok(statSync(walFile).size > 0, 'Expected non-empty WAL frames before close()');

  // Explicit close() checkpoints WAL (TRUNCATE) and closes SQLite handle synchronously
  history.close();
  history.close(); // idempotent

  // Resolve the in-flight promise AFTER close(); must not write, reopen, or reject
  releaseInFlight?.([{ id: '999', time: BASE_TIME, price: 3000, qty: 1, side: 'bid' }]);
  await settled();

  assert.equal(!existsSync(walFile) || statSync(walFile).size === 0, true, 'WAL should be absent or truncated to 0 bytes');
  assert.equal(existsSync(shmFile), false, 'SHM sidecar should be removed once all handles are closed');

  // Post-close mutations must reject cleanly
  assert.throws(() => history.setRecording({ market: 'spot', symbol: 'BTCUSDT', enabled: true }), /종료/);
  assert.throws(() => history.setRecording({ market: 'spot', symbol: 'BTCUSDT', enabled: false }), /종료/);

  // Post-close read() must not reopen SQLite or recreate WAL/SHM handles, and returns empty state cleanly
  const afterCloseRead = history.read({ market: 'spot', symbol: 'BTCUSDT', from: BASE_TIME, to: BASE_TIME + 60 });
  assert.equal(afterCloseRead.enabled, false);
  assert.deepEqual(afterCloseRead.books, []);
  assert.deepEqual(afterCloseRead.bars, []);
  assert.deepEqual(afterCloseRead.instruments, []);
  assert.equal(existsSync(shmFile), false);

  // Probe main DB with integrity_check, then close probe so zero handles remain
  const probe = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(probe.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(probe.prepare('SELECT count(*) AS c FROM footprints WHERE market=? AND symbol=?').get('spot', 'BTCUSDT').c, 10);
    assert.equal(probe.prepare('SELECT count(*) AS c FROM footprints WHERE market=? AND symbol=?').get('crypto', 'ETHUSDT').c, 0);
  } finally {
    probe.close();
  }

  // Immediate synchronous removal without retry/force: would throw EBUSY/EPERM on Windows if any handle remained open
  rmSync(dir, { recursive: true, force: false });
  assert.equal(existsSync(dir), false);
  assert.equal(rejections.length, 0);
});

test('market-service createMarketEngine initializes dataDirectory/order-history.local.sqlite, releases handles on close(), and rejects post-close calls', async t => {
  const { dir, file } = makeTempDir('market-desk-svc-wal-');
  t.after(() => {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  const engine = createOfflineMarketEngine(t, { dataDirectory: dir });
  t.after(async () => {
    await engine.close();
  });

  // Before recording: default historyFile does not exist yet
  assert.equal(existsSync(file), false);

  const started = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(started.enabled, true);

  // Wait for initial offline collect() to commit to order-history.local.sqlite
  const nowMin = Math.floor(Date.now() / 1000 / 60) * 60;
  let committed = false;
  for (let i = 0; i < 40; i++) {
    const snap = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: nowMin - 60,
      to: nowMin + 120,
    });
    if (snap.books.length > 0 && snap.bars.length > 0) {
      committed = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(committed, true);
  assert.equal(existsSync(file), true);

  // Close engine and verify idempotence + WAL truncation
  await engine.close();
  await engine.close();

  const walFile = `${file}-wal`;
  const shmFile = `${file}-shm`;
  assert.equal(!existsSync(walFile) || statSync(walFile).size === 0, true);
  assert.equal(existsSync(shmFile), false);

  // Both orderHistory.setRecording and orderHistory.read must reject cleanly with UNAVAILABLE (503) after close()
  for (const [method, params] of [
    ['orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: true }],
    ['orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: false }],
    ['orderHistory.read', { market: 'spot', symbol: 'BTCUSDT' }],
  ]) {
    await assert.rejects(
      engine.call(method, params),
      err => err?.code === 'UNAVAILABLE' && err?.status === 503 && /종료/.test(err?.message),
    );
  }

  // Verify immediate Windows cleanup without force/retries succeeds cleanly
  rmSync(dir, { recursive: true, force: false });
  assert.equal(existsSync(dir), false);
});
