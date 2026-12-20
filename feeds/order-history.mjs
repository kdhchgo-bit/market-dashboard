import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import { publicBook } from './public-prices.mjs';
import { publicTrades } from './public-trades.mjs';
import { markets } from '../src/markets.js';
import { unseenPrints } from '../src/market-data.js';

const require = createRequire(import.meta.url);
const DEFAULT_KEEP_DAYS = 7;
const maxRecording = 4;

function instrument(market, symbol) {
  if (!Object.hasOwn(markets, market) || typeof symbol !== 'string' || !markets[market].format.test(symbol))
    throw new Error('시장과 종목 코드를 확인하세요.');
  return [market, symbol];
}

function normalizeBook(book) {
  const clean = rows => (rows ?? []).slice(0, 20).map(([p, q]) => [+p, +q])
    .filter(([p, q]) => p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q));
  const bids = clean(book.bids), asks = clean(book.asks);
  return bids.length && asks.length ? { bids, asks } : null;
}

function safeBigId(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== 'string' || !/^-?\d+$/.test(value)) return null;
  try { return BigInt(value); } catch { return null; }
}

// Store price-level footprints, including unclassified quantity. Persist the cursor in
// the same transaction so a retry/restart can never count the same observed fills twice.
export function footprintBatch(market, rows, cursor, since, cutoff) {
  const valid = rows.filter(t => Number.isFinite(t.time) && Number.isFinite(t.price) && t.price > 0 &&
    Number.isFinite(t.qty) && t.qty > 0 && t.time >= since && t.time >= cutoff);
  let fresh, gap = false;
  if (market === 'us') {
    const stamp = { time: cursor.time ?? -Infinity, counts: new Map(cursor.counts) };
    fresh = unseenPrints(valid, stamp);
    gap = fresh.length && cursor.time !== undefined && !valid.some(t =>
      t.time === cursor.time && t.price === cursor.price && t.qty === cursor.qty);
    if (Number.isFinite(stamp.time)) Object.assign(cursor, { time: stamp.time, counts: [...stamp.counts] });
  } else {
    fresh = valid.filter(t => {
      if (t.id == null) return false;
      if (market === 'kr') return cursor.id == null || t.id > cursor.id;
      const tid = safeBigId(t.id);
      if (tid == null) return false;
      if (cursor.id == null) return true;
      const cid = safeBigId(cursor.id);
      return cid == null || tid > cid;
    });
    if (market === 'upbit' && fresh.length && cursor.id != null) gap = !rows.some(t => String(t.id) === cursor.id);
  }
  if (gap) { delete cursor.price; delete cursor.side; }
  const buckets = new Map();
  for (const t of fresh) {
    if (market === 'kr' && cursor.id && (cursor.id.slice(0, 10) !== t.id.slice(0, 10) ||
        Number(t.id.slice(11)) - Number(cursor.id.slice(11)) !== t.qty)) {
      delete cursor.price; delete cursor.side; gap = true;
    }
    if (market !== 'kr' && market !== 'us' && market !== 'upbit' && cursor.id) {
      const tid = safeBigId(t.id);
      const cid = safeBigId(cursor.id);
      if (tid == null || cid == null || tid !== cid + 1n) gap = true;
    }
    if (t.side) cursor.side = t.side;
    else if (cursor.price != null && t.price !== cursor.price) cursor.side = t.price > cursor.price ? 'ask' : 'bid';
    const minute = Math.floor(t.time / 60) * 60, key = minute + '/' + t.price;
    let row = buckets.get(key);
    if (!row) { row = { minute, price: t.price, buy: 0, sell: 0, unknown: 0, fills: 0 }; buckets.set(key, row); }
    row[cursor.side === 'ask' ? 'buy' : cursor.side === 'bid' ? 'sell' : 'unknown'] += t.qty;
    row.fills++;
    cursor.price = t.price; cursor.qty = t.qty; cursor.time = t.time;
    if (t.id != null) cursor.id = String(t.id);
  }
  return { buckets, gap };
}

export function createOrderHistory({ file, fetchBook = publicBook, fetchTrades = publicTrades, periodMs = 15000, now = Date.now, onDiskFull = null, maxBytes = 512 * 1024 * 1024, keepDays = DEFAULT_KEEP_DAYS }) {
  let keepSeconds = Number.isFinite(Number(keepDays)) && Number(keepDays) >= 0 ? Math.floor(Number(keepDays)) * 86400 : DEFAULT_KEEP_DAYS * 86400;
  let maxDbBytes = Number.isFinite(Number(maxBytes)) && Number(maxBytes) >= 0 ? Math.floor(Number(maxBytes)) : 512 * 1024 * 1024;
  let db, queries, lastPrune = -Infinity, closed = false;
  const instanceController = new AbortController();
  const active = new Map();
  function open() {
    if (db) return;
    const { DatabaseSync } = require('node:sqlite');
    mkdirSync(dirname(file), { recursive: true });
    const opened = new DatabaseSync(file, { timeout: 5000 });
    try {
      opened.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA busy_timeout=5000;
        PRAGMA journal_size_limit=16777216;
        CREATE TABLE IF NOT EXISTS instruments (
          market TEXT, symbol TEXT, enabled INTEGER, since REAL, cursor TEXT DEFAULT '{}',
          checked INTEGER, bookStatus TEXT, tradeStatus TEXT, gapAt INTEGER, PRIMARY KEY(market,symbol)
        );
        CREATE TABLE IF NOT EXISTS books (
          market TEXT, symbol TEXT, time REAL, levels TEXT, PRIMARY KEY(market,symbol,time)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS footprints (
          market TEXT, symbol TEXT, time INTEGER, price REAL, buy REAL, sell REAL, unknown REAL, fills INTEGER,
          PRIMARY KEY(market,symbol,time,price)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS book_expiry ON books(time);
        CREATE INDEX IF NOT EXISTS footprint_expiry ON footprints(time);
      `);
      const prepared = {
        scope: opened.prepare('SELECT * FROM instruments WHERE market=? AND symbol=?'),
        book: opened.prepare('INSERT OR REPLACE INTO books VALUES(?,?,?,?)'),
        volume: opened.prepare(`INSERT INTO footprints VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(market,symbol,time,price)
          DO UPDATE SET buy=buy+excluded.buy,sell=sell+excluded.sell,unknown=unknown+excluded.unknown,fills=fills+excluded.fills`),
        status: opened.prepare('UPDATE instruments SET checked=?,cursor=?,bookStatus=?,tradeStatus=?,gapAt=COALESCE(?,gapAt) WHERE market=? AND symbol=?'),
        checked: opened.prepare('UPDATE instruments SET checked=? WHERE market=? AND symbol=?'),
        pruneBooks: opened.prepare('DELETE FROM books WHERE time<?'),
        pruneFootprints: opened.prepare('DELETE FROM footprints WHERE time<?'),
        listInstruments: opened.prepare('SELECT market,symbol,enabled FROM instruments ORDER BY enabled DESC, market,symbol'),
        readBooks: opened.prepare('SELECT time,levels FROM books WHERE market=? AND symbol=? AND time>=? AND time<? ORDER BY time'),
        readBars: opened.prepare(`SELECT time,sum(buy) buy,sum(sell) sell,sum(unknown) unknown,sum(fills) fills
          FROM footprints WHERE market=? AND symbol=? AND time>=? AND time<? GROUP BY time ORDER BY time`),
        readLevels: opened.prepare('SELECT price,buy,sell,unknown FROM footprints WHERE market=? AND symbol=? AND time=? ORDER BY price DESC'),
        upsertInstrument: opened.prepare(`INSERT INTO instruments(market,symbol,enabled,since,cursor) VALUES(?,?,1,?,?)
          ON CONFLICT(market,symbol) DO UPDATE SET enabled=1,since=excluded.since,cursor=excluded.cursor,
            checked=NULL,bookStatus=NULL,tradeStatus=NULL,gapAt=NULL`),
        disableInstrument: opened.prepare('UPDATE instruments SET enabled=0 WHERE market=? AND symbol=?'),
        enabledInstruments: opened.prepare('SELECT market,symbol FROM instruments WHERE enabled=1'),
      };
      db = opened;
      queries = prepared;
    } catch (error) {
      try { opened.close(); } catch {}
      throw error;
    }
  }
  function prune() {
    const time = now() / 1000;
    if (time - lastPrune < 3600) return lastPrune;
    queries.pruneBooks.run(time - keepSeconds);
    queries.pruneFootprints.run(time - keepSeconds);
    return time;
  }
  function start(market, symbol) {
    const key = market + '/' + symbol, job = { controller: new AbortController() };
    active.set(key, job);
    async function collect() {
      const signal = AbortSignal.any([instanceController.signal, job.controller.signal]);
      if (signal.aborted || closed || active.get(key) !== job) return;
      const prior = queries.scope.get(market, symbol), cursor = JSON.parse(prior.cursor);
      try {
        const [book, tape] = await Promise.allSettled([
          now() < job.nextBook ? Promise.resolve({ message: prior.bookStatus }) :
            fetchBook(market, symbol, { signal }).then(result => ({ levels: normalizeBook(result), time: now() / 1000,
              message: result.message ?? result.source, retryMs: result.retryMs })),
          fetchTrades(market, symbol, cursor.id, { signal }),
        ]);
        if (signal.aborted || closed || active.get(key) !== job) return;
        const nextCursor = structuredClone(cursor);
        const time = Math.floor(now() / 1000);
        let batch, tradeStatus;
        if (tape.status === 'fulfilled') {
          batch = footprintBatch(market, tape.value, nextCursor, prior.since, time - keepSeconds);
          tradeStatus = nextCursor.time ? '최근 체결 ' + new Date(nextCursor.time * 1000).toISOString() : '기록 시작 이후 체결 대기';
        } else tradeStatus = '체결 조회 실패 · ' + tape.reason.message;
        const bookStatus = book.status === 'fulfilled' ? book.value.message : '호가 조회 실패 · ' + book.reason.message;
        db.exec('BEGIN IMMEDIATE');
        let prunedAt;
        try {
          prunedAt = prune();
          if (book.status === 'fulfilled' && book.value.levels) queries.book.run(market, symbol, book.value.time, JSON.stringify(book.value.levels));
          for (const r of batch?.buckets.values() ?? []) queries.volume.run(market, symbol, r.minute, r.price, r.buy, r.sell, r.unknown, r.fills);
          queries.status.run(time, JSON.stringify(nextCursor), bookStatus ?? '공개 호가', tradeStatus, batch?.gap ? time : null, market, symbol);
          db.exec('COMMIT');
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch {}
          throw error;
        }
        const didPrune = prunedAt !== lastPrune;
        lastPrune = prunedAt;
        if (didPrune && maxDbBytes > 0 && getDbBytes() > maxDbBytes) {
          try { pruneToMaxBytes(maxDbBytes); } catch {}
        }
        for (const k of Object.keys(cursor)) delete cursor[k];
        Object.assign(cursor, nextCursor);
        if (book.status === 'fulfilled' && book.value.retryMs) job.nextBook = now() + book.value.retryMs;
        delete job.error;
      } catch (error) {
        if (!signal.aborted) {
          const msg = String(error?.message ?? '').toLowerCase();
          const code = String(error?.code ?? error?.errstr ?? '').toUpperCase();
          if (code === 'ENOSPC' || code === 'SQLITE_FULL' || msg.includes('database or disk is full') || msg.includes('enospc')) {
            try { pruneToMaxBytes(Math.floor(maxDbBytes * 0.5)); } catch {}
            try { onDiskFull?.(error, 'order-history'); } catch {}
          }
          job.error = error.message;
          if (!closed && db) {
            try { queries.checked.run(Math.floor(now() / 1000), market, symbol); } catch {}
          }
        }
      }
      finally {
        if (!signal.aborted && !closed && active.get(key) === job) {
          job.timer = setTimeout(collect, periodMs);
          job.timer.unref();
        }
      }
    }
    void collect();
  }
  function read({ market, symbol, from, to, minute }) {
    const keys = instrument(market, symbol), scope = db && queries.scope.get(...keys);
    const result = { market, symbol, enabled: !!scope?.enabled, checked: scope?.checked, bookStatus: scope?.bookStatus,
      tradeStatus: scope?.tradeStatus, gapAt: scope?.gapAt, error: active.get(keys.join('/'))?.error,
      instruments: db ? queries.listInstruments.all() : [] };
    if (from === undefined && to === undefined) return result;
    from = Number(from); to = Number(to);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to - from > 7200) throw new Error('한 번에 최대 두 시간을 조회할 수 있습니다.');
    // Footprints are stored on minute boundaries. Label both axes with exactly that same range.
    from = Math.floor(from/60)*60; to = Math.ceil(to/60)*60;
    Object.assign(result, { from, to, books: [], bars: [] });
    if (db) {
      lastPrune = prune();
      result.books = queries.readBooks.all(...keys, from, to).map(r => ({ time: r.time, ...JSON.parse(r.levels) }));
      result.bars = queries.readBars.all(...keys, from, to);
    }
    if (minute !== undefined) {
      const time = Number(minute);
      if (!Number.isSafeInteger(time) || time % 60 !== 0 || time < from || time >= to) throw new Error('조회 범위의 분을 선택하세요.');
      result.levels = db ? queries.readLevels.all(...keys, time) : [];
    }
    return result;
  }
  function setRecording({ market, symbol, enabled }) {
    if (closed) throw Error('이력 저장소가 종료되었습니다.');
    const keys = instrument(market, symbol), key = keys.join('/');
    if (typeof enabled !== 'boolean') throw new Error('기록 여부를 확인하세요.');
    if (enabled === active.has(key)) return read({ market, symbol });
    if (enabled && active.size >= maxRecording) throw new Error('동시에 네 종목까지 기록할 수 있습니다.');
    if (enabled && market === 'kr' && symbol.includes('_')) throw new Error('공개 이력은 거래소 접미사가 없는 종목 코드를 선택하세요.');
    open();
    if (enabled) {
      // Keep the deduplication watermark if recording was toggled within the same second.
      const cursor=JSON.parse(queries.scope.get(...keys)?.cursor ?? '{}');
      delete cursor.side; delete cursor.price;
      queries.upsertInstrument.run(...keys, now()/1000, JSON.stringify(cursor));
      start(...keys);
    } else {
      queries.disableInstrument.run(...keys);
      const job = active.get(key);
      if (job) {
        clearTimeout(job.timer);
        job.controller.abort();
        active.delete(key);
      }
    }
    return read({ market, symbol });
  }
  if (existsSync(file)) {
    open(); lastPrune = prune();
    for (const r of queries.enabledInstruments.all()) start(r.market, r.symbol);
  }
  function getDbBytes() {
    let bytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      try { bytes += statSync(file + suffix).size; } catch {}
    }
    return bytes;
  }
  function setLimits(next = {}) {
    if (Number.isFinite(Number(next.keepDays)) && Number(next.keepDays) >= 0) {
      keepSeconds = Math.floor(Number(next.keepDays)) * 86400;
    }
    if (Number.isFinite(Number(next.maxBytes)) && Number(next.maxBytes) >= 0) {
      maxDbBytes = Math.floor(Number(next.maxBytes));
    }
    return { keepDays: Math.floor(keepSeconds / 86400), maxBytes: maxDbBytes };
  }
  function pruneToMaxBytes(targetBytes = maxDbBytes) {
    if (closed || !db || !(targetBytes > 0)) return { freedBytes: 0, totalBytes: getDbBytes() };
    const before = getDbBytes();
    if (before <= targetBytes) return { freedBytes: 0, totalBytes: before };
    let deletedAny = false;
    try {
      const cutoff = now() / 1000 - keepSeconds;
      const expBooks = queries.pruneBooks.run(cutoff);
      const expFp = queries.pruneFootprints.run(cutoff);
      if ((expBooks?.changes ?? 0) > 0 || (expFp?.changes ?? 0) > 0) {
        deletedAny = true;
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
      for (let pass = 0; pass < 12; pass += 1) {
        if (getDbBytes() <= targetBytes) break;
        const bookCount = db.prepare('SELECT COUNT(*) AS c FROM books').get()?.c ?? 0;
        const fpCount = db.prepare('SELECT COUNT(*) AS c FROM footprints').get()?.c ?? 0;
        if (bookCount === 0 && fpCount === 0) break;
        let passDeleted = false;
        if (bookCount > 0) {
          const dropCount = Math.max(1, Math.ceil(bookCount * 0.35));
          const cut = db.prepare('SELECT time FROM books ORDER BY time ASC LIMIT 1 OFFSET ?').get(Math.min(bookCount - 1, dropCount));
          const r = cut?.time != null ? queries.pruneBooks.run(cut.time) : db.prepare('DELETE FROM books').run();
          if ((r?.changes ?? 0) > 0) passDeleted = true;
          else if (bookCount <= dropCount) {
            const rAll = db.prepare('DELETE FROM books').run();
            if ((rAll?.changes ?? 0) > 0) passDeleted = true;
          }
        }
        if (fpCount > 0) {
          const dropCount = Math.max(1, Math.ceil(fpCount * 0.35));
          const cut = db.prepare('SELECT time FROM footprints ORDER BY time ASC LIMIT 1 OFFSET ?').get(Math.min(fpCount - 1, dropCount));
          const r = cut?.time != null ? queries.pruneFootprints.run(cut.time) : db.prepare('DELETE FROM footprints').run();
          if ((r?.changes ?? 0) > 0) passDeleted = true;
          else if (fpCount <= dropCount) {
            const rAll = db.prepare('DELETE FROM footprints').run();
            if ((rAll?.changes ?? 0) > 0) passDeleted = true;
          }
        }
        if (!passDeleted) break;
        deletedAny = true;
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        if (getDbBytes() > targetBytes) {
          try {
            db.exec('VACUUM');
            db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
          } catch {}
        }
      }
      if (deletedAny && getDbBytes() > targetBytes) {
        try {
          db.exec('VACUUM');
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        } catch {}
      }
    } catch {}
    const after = getDbBytes();
    return { freedBytes: Math.max(0, before - after), totalBytes: after };
  }
  return { read, setRecording, setLimits, pruneToMaxBytes, close() {
    if (closed) return;
    closed = true;
    instanceController.abort();
    for (const job of active.values()) {
      clearTimeout(job.timer);
      job.controller.abort();
    }
    active.clear();
    try { db?.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    db?.close();
    db = undefined;
    queries = undefined;
  } };
}
