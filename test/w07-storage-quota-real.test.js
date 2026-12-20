import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createStorageManager,
  isProtectedUserPath,
  classifyRelativePath,
  DEFAULT_CATEGORY_LIMITS,
} from '../feeds/storage-manager.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { createOrderHistory } from '../feeds/order-history.mjs';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import {
  safeStorageSet,
  measureBrowserStorage,
  isBrowserCacheKey,
} from '../src/storage-quota.js';
import { mountSettingsPanel } from '../src/settings-panel.js';

function makeTempDir(t, prefix = 'w07-storage-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function writeSizedFile(filePath, bytes, mtimeMs = null) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 0x61));
  if (mtimeMs != null) {
    const sec = mtimeMs / 1000;
    fs.utimesSync(filePath, sec, sec);
  }
}

function makeMiniDom() {
  const makeNode = (tag, doc) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      ownerDocument: doc,
      children: [],
      parentNode: null,
      className: '',
      textContent: '',
      value: '',
      checked: false,
      hidden: false,
      disabled: false,
      style: {},
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'value') this.value = String(v);
        if (k === 'hidden') this.hidden = true;
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); if (k === 'hidden') this.hidden = false; },
      append(...nodes) {
        for (const n of nodes) {
          if (!n || typeof n === 'string') continue;
          n.parentNode = this;
          this.children.push(n);
        }
      },
      appendChild(n) { this.append(n); return n; },
      remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      },
      contains(target) { return target === this || this.children.some(c => c.contains?.(target)); },
      focus() { if (doc) doc.activeElement = this; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(ev) {
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      },
      querySelector(sel) {
        const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
        const match = (el) => {
          if (attrM) {
            const v = el.getAttribute(attrM[1]);
            return attrM[2] === undefined ? v !== null : v === attrM[2];
          }
          return false;
        };
        for (const c of this.children) {
          if (match(c)) return c;
          const hit = c.querySelector(sel);
          if (hit) return hit;
        }
        return null;
      },
      querySelectorAll() { return []; },
    };
    return node;
  };
  const doc = {
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) { return makeNode(tag, doc); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = makeNode('head', doc);
  doc.body = makeNode('body', doc);
  return doc;
}

test('W07-1: backfill-cache is classified as tradeCache, enforced under quota, and matches settings UI', async (t) => {
  const dir = makeTempDir(t, 'w07-backfill-cache-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  assert.equal(classifyRelativePath('backfill-cache/crypto/BTCUSDT/2026-12-01.jsonl.gz'), 'tradeCache');
  assert.equal(classifyRelativePath('backfill-cache/checkpoints.json'), 'tradeCache');

  const userAlert = path.join(dir, 'alerts.local.json');
  writeSizedFile(userAlert, 2048, nowMs - 30 * 86_400_000);

  const oldBf = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-01.jsonl.gz');
  const newBf = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-05.jsonl.gz');
  const orphanTmp = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-04.jsonl.gz.999.tmp');
  writeSizedFile(oldBf, 60_000, nowMs - 4 * 86_400_000);
  writeSizedFile(newBf, 30_000, nowMs - 3_600_000);
  writeSizedFile(orphanTmp, 15_000, nowMs - 600_000);

  const mgr = createStorageManager({
    dataDirectory: dir,
    now: () => nowMs,
    globalMaxBytes: 50_000,
    minGlobalMaxBytes: 10_000,
    checkIntervalMs: 0,
  });
  t.after(() => mgr.stop());

  const before = mgr.getStatus();
  assert.equal(before.categories.tradeCache.bytes, 105_000, 'backfill-cache must be counted in tradeCache');
  assert.equal(before.categories.userData.bytes, 2048, 'backfill-cache must NOT inflate userData');
  assert.equal(before.cacheBytes, 105_000);
  assert.equal(before.overQuota, true);

  // Verify settings UI reflects real over-100% disk usage accurately
  const doc = makeMiniDom();
  const host = doc.createElement('div');
  doc.body.append(host);
  const panel = mountSettingsPanel(host, {
    callApp: async (action) => (action === 'settings.get' ? { userDataDir: dir } : {}),
    callEngine: async (method) => (method === 'storage.status' ? mgr.getStatus() : {}),
  });
  t.after(() => panel.destroy());
  await panel.refresh();
  const summaryEl = host.querySelector('[data-storage-summary]');
  assert.ok(summaryEl.textContent.includes('210.0%'), `expected real over-quota percentage (210.0%), got: ${summaryEl.textContent}`);

  mgr.enforceQuota();
  const after = mgr.getStatus();
  assert.equal(fs.existsSync(orphanTmp), false, 'orphan tmp in backfill-cache must be removed');
  assert.equal(fs.existsSync(oldBf), false, 'oldest backfill-cache file must be evicted');
  assert.equal(fs.existsSync(newBf), true, 'newest backfill-cache file within cap must remain');
  assert.equal(fs.existsSync(userAlert), true, 'user alerts must remain untouched');
  assert.ok(after.cacheBytes <= 50_000, `cacheBytes ${after.cacheBytes} must be <= 50000`);
});

test('W07-2: setConfig({ globalMaxBytes }) rescales category limits proportionally when shrinking and growing', (t) => {
  const dir = makeTempDir(t, 'w07-rescale-');
  const mgr = createStorageManager({
    dataDirectory: dir,
    checkIntervalMs: 0,
  });
  t.after(() => mgr.stop());

  const oneGb = 1 * 1024 * 1024 * 1024;
  const s1 = mgr.setConfig({ globalMaxBytes: oneGb });
  // ticks default is 3 GiB out of 5 GiB (60%), so at 1 GiB it should be ~614.4 MiB, not 1 GiB
  const expectedTicks1 = Math.floor(DEFAULT_CATEGORY_LIMITS.ticks.maxBytes * (1 / 5));
  assert.equal(s1.categories.ticks.maxBytes, expectedTicks1, 'shrinking globalMaxBytes must proportionally scale ticks.maxBytes');

  const tenGb = 10 * 1024 * 1024 * 1024;
  const s2 = mgr.setConfig({ globalMaxBytes: tenGb });
  const expectedTicks10 = Math.floor(DEFAULT_CATEGORY_LIMITS.ticks.maxBytes * 2);
  assert.equal(s2.categories.ticks.maxBytes, expectedTicks10, 'growing globalMaxBytes must proportionally scale ticks.maxBytes');
});

test('W07-3: orderHistory respects setLimits and pruneToMaxBytes shrinks actual SQLite disk size', async (t) => {
  const dir = makeTempDir(t, 'w07-oh-');
  const dbFile = path.join(dir, 'order-history.local.sqlite');
  let nowMs = Date.parse('2026-12-01T00:00:00.000Z');

  // Generate large orderbook snapshots so DB grows noticeably (> 150 KB)
  const bigLevels = Array.from({ length: 20 }, (_, i) => [95000 + i * 0.5, 1.23456789 + i]);
  const oh = createOrderHistory({
    file: dbFile,
    periodMs: 10,
    now: () => nowMs,
    fetchBook: async () => {
      nowMs += 60_000;
      return { bids: bigLevels, asks: bigLevels, source: 'test' };
    },
    fetchTrades: async () => [],
  });
  t.after(() => oh.close());

  assert.equal(typeof oh.setLimits, 'function', 'orderHistory must expose setLimits');
  oh.setRecording({ market: 'crypto', symbol: 'BTCUSDT', enabled: true });

  // Wait until DB grows past 120 KB
  const deadline = Date.now() + 5000;
  let beforeBytes = 0;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 25));
    beforeBytes = ['', '-wal', '-shm'].reduce((sum, suf) => {
      try { return sum + fs.statSync(dbFile + suf).size; } catch { return sum; }
    }, 0);
    if (beforeBytes >= 120_000) break;
  }
  oh.setRecording({ market: 'crypto', symbol: 'BTCUSDT', enabled: false });
  assert.ok(beforeBytes >= 120_000, `expected DB >= 120KB, got ${beforeBytes}`);

  const target = 65_536;
  const res = oh.pruneToMaxBytes(target);
  assert.ok(res.totalBytes <= target, `expected SQLite size <= ${target} after pruneToMaxBytes, got ${res.totalBytes}`);
  assert.ok(res.freedBytes > 0, `expected freedBytes > 0, got ${res.freedBytes}`);
});

test('W07-4: tick-recorder and summary-journal enforce limits during real writes without deleting user data', async (t) => {
  const dir = makeTempDir(t, 'w07-write-paths-');
  let nowMs = Date.parse('2026-12-05T10:00:00.000Z');

  // Pre-seed an old expired tick file
  const oldTick = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-11-01', '00.trade.jsonl.gz');
  writeSizedFile(oldTick, 20_000, nowMs - 34 * 86_400_000);

  const recorder = createTickRecorder({
    dataDirectory: dir,
    now: () => nowMs,
    keepDays: 7,
    maxBytes: 10_000,
    storageLayout: 'hourly',
  });
  t.after(() => recorder.close());

  // Record in hour 10, then advance to hour 11 to trigger rotation + automatic prune
  recorder.recordTrade('crypto', 'BTCUSDT', { t: nowMs, px: 95000, qty: 1, side: 'buy' });
  nowMs += 3_600_000;
  recorder.recordTrade('crypto', 'BTCUSDT', { t: nowMs, px: 95100, qty: 1, side: 'sell' });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(fs.existsSync(oldTick), false, 'tick-recorder must auto-prune expired/over-cap files on write rotation');

  // Summary journal auto-prune on runTick
  const expiredSummary = path.join(dir, 'summaries', '2026-10-01.jsonl');
  const userJournal = path.join(dir, 'journal', '2026-10-01.jsonl');
  writeSizedFile(expiredSummary, 4096, nowMs - 65 * 86_400_000);
  writeSizedFile(userJournal, 1024, nowMs - 65 * 86_400_000);

  const sj = createSummaryJournal({
    dataDirectory: dir,
    now: () => nowMs,
    keepDays: 30,
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    onGenerateSummary: async (ctx) => ({ ...ctx, lastPrice: 95100 }),
  });
  await sj.tick();
  assert.equal(fs.existsSync(expiredSummary), false, 'summary-journal must auto-prune expired summaries during tick');
  assert.equal(fs.existsSync(userJournal), true, 'summary-journal must NEVER delete user journal');
});

test('W07-5: user data protection (heatmap-watch.json, drawings, settings, alerts), corrupt config, and concurrent setConfig/enforceQuota', async (t) => {
  const dir = makeTempDir(t, 'w07-corrupt-conc-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  assert.equal(isProtectedUserPath('heatmap-watch.json'), true, 'heatmap-watch.json must be protected');
  assert.equal(isProtectedUserPath('drawings/BTCUSDT.json'), true, 'drawings must be protected');
  assert.equal(isProtectedUserPath('IndexedDB/https_localhost/0001.ldb'), true, 'IndexedDB must be protected');

  // Corrupt storage-quota.json must not crash or delete user files
  const quotaPath = path.join(dir, 'storage-quota.json');
  fs.writeFileSync(quotaPath, '{corrupted json', 'utf8');
  const userFiles = [
    path.join(dir, 'alerts.local.json'),
    path.join(dir, 'settings.json'),
    path.join(dir, 'heatmap-watch.json'),
    path.join(dir, 'drawings', 'trendline.json'),
    path.join(dir, 'journal', '2026-12-01.jsonl'),
  ];
  for (const uf of userFiles) writeSizedFile(uf, 1024, nowMs - 90 * 86_400_000);

  const mgr = createStorageManager({
    dataDirectory: dir,
    now: () => nowMs,
    minGlobalMaxBytes: 10_000,
    checkIntervalMs: 0,
  });
  t.after(() => mgr.stop());

  assert.ok(mgr.getStatus().globalMaxBytes > 0);

  // Concurrent setConfig & enforceQuota in the same tick must not throw ENOENT on tmp files
  for (let i = 0; i < 8; i += 1) {
    mgr.setConfig({ globalMaxBytes: 100_000 + i * 10_000 });
    mgr.enforceQuota({ emergency: i % 2 === 0 });
  }
  for (const uf of userFiles) {
    assert.equal(fs.existsSync(uf), true, `user file must survive corrupt config & concurrent ops: ${uf}`);
  }
});

test('W07-6: browser storage-quota recognizes market-desk-depth-v1 as evictable cache and protects user data', async () => {
  assert.equal(isBrowserCacheKey('market-desk-depth-v1'), true, 'market-desk-depth-v1 must be classified as cache key');
  const store = new Map([
    ['market-desk-depth-v1', 'x'.repeat(4000)],
    ['market-desk-study-pine', 'indicator("My Study")'],
    ['market-desk.screener.watchlist.v1', '["BTCUSDT"]'],
  ]);
  let failOnce = true;
  const fakeStorage = {
    get length() { return store.size; },
    key(i) { return [...store.keys()][i] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    removeItem(k) { store.delete(k); },
    setItem(k, v) {
      if (failOnce) {
        failOnce = false;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      store.set(k, String(v));
    },
  };

  const before = await measureBrowserStorage({ localStorage: fakeStorage, sessionStorage: null, navigatorObj: null });
  assert.ok(before.localStorage.cacheBytes > 0, 'market-desk-depth-v1 must be measured as cacheBytes');

  const res = safeStorageSet(fakeStorage, 'market-desk-editor-language', 'pine');
  assert.equal(res.ok, true);
  assert.deepEqual(res.evicted, ['market-desk-depth-v1']);
  assert.equal(store.get('market-desk-study-pine'), 'indicator("My Study")');
  assert.equal(store.get('market-desk.screener.watchlist.v1'), '["BTCUSDT"]');
});

test('W07-7: storageManager syncs orderHistory limits, prunes rotated logs while keeping active log, and evicts .ranges.json before .chunks.jsonl', (t) => {
  const dir = makeTempDir(t, 'w07-sync-logs-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  const activeLog = path.join(dir, 'logs', 'market-desk.log');
  const oldLog1 = path.join(dir, 'logs', 'market-desk.log.1');
  const oldLog2 = path.join(dir, 'logs', 'market-desk.log.2');
  writeSizedFile(activeLog, 2000, nowMs);
  writeSizedFile(oldLog1, 15_000, nowMs - 2 * 86_400_000);
  writeSizedFile(oldLog2, 15_000, nowMs - 3 * 86_400_000);

  const rangesFile = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-02.ranges.json');
  const chunksFile = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-02.chunks.jsonl');
  writeSizedFile(rangesFile, 10_000, nowMs - 3 * 86_400_000);
  writeSizedFile(chunksFile, 10_000, nowMs - 3 * 86_400_000);

  const syncedLimits = [];
  const fakeOrderHistory = {
    setLimits(lim) { syncedLimits.push(lim); },
    pruneToMaxBytes() { return { freedBytes: 0, totalBytes: 0 }; },
  };

  const mgr = createStorageManager({
    dataDirectory: dir,
    now: () => nowMs,
    orderHistory: fakeOrderHistory,
    globalMaxBytes: 15_000,
    minGlobalMaxBytes: 10_000,
    checkIntervalMs: 0,
  });
  t.after(() => mgr.stop());

  assert.ok(syncedLimits.length >= 1, 'initial syncSubsystems must call orderHistory.setLimits');
  mgr.setConfig({ globalMaxBytes: 12_000 });
  assert.ok(syncedLimits.length >= 2, 'setConfig must propagate updated limits to orderHistory');

  mgr.enforceQuota();
  assert.equal(fs.existsSync(activeLog), true, 'active log must never be deleted');
  assert.equal(fs.existsSync(oldLog2), false, 'rotated .log.2 backup must be evicted');
  assert.equal(fs.existsSync(rangesFile), false, 'ranges.json must be evicted before/with chunks');
});
