import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
  createStorageManager,
  isDiskFullError,
  isProtectedUserPath,
  classifyRelativePath,
  DEFAULT_GLOBAL_MAX_BYTES,
} from '../feeds/storage-manager.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { createOrderHistory } from '../feeds/order-history.mjs';
import { createMarketEngine } from '../market-service.mjs';
import {
  safeStorageSet,
  measureBrowserStorage,
  isQuotaExceededError,
} from '../src/storage-quota.js';
import { mountSettingsPanel } from '../src/settings-panel.js';

function makeTempDir(t, prefix = 'u16-storage-') {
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

test('U16-1: user data protection and path classification', () => {
  const protectedPaths = [
    'alerts.local.json',
    'alerts.local.json.bak',
    'journal/2026-12-01.jsonl',
    'settings.json',
    'web-settings.json',
    'storage-quota.json',
    'heatmap-config.json',
    'heatmap-watchlist.json',
    'window-state.json',
    'secrets.enc.json',
    'service-token.json',
    'watchlist.json',
  ];
  for (const p of protectedPaths) {
    assert.equal(isProtectedUserPath(p), true, `${p} must be protected`);
    assert.equal(classifyRelativePath(p), 'userData', `${p} must classify as userData`);
  }

  assert.equal(classifyRelativePath('ticks/crypto/BTCUSDT/2026-12-01/00.depth.jsonl.gz'), 'ticks');
  assert.equal(classifyRelativePath('trade-cache/crypto/BTCUSDT/2026-12-01.jsonl.gz'), 'tradeCache');
  assert.equal(classifyRelativePath('summaries/2026-12-01.jsonl'), 'summaries');
  assert.equal(classifyRelativePath('logs/market-desk.log.1'), 'logs');
  assert.equal(classifyRelativePath('order-history.local.sqlite'), 'orderHistory');
});

test('U16-2: global cap evicts oldest cache files first and NEVER deletes user data', (t) => {
  const dir = makeTempDir(t, 'u16-evict-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  // Protected user data (must survive extreme eviction)
  const userFiles = [
    path.join(dir, 'alerts.local.json'),
    path.join(dir, 'journal', '2026-11-01.jsonl'),
    path.join(dir, 'settings.json'),
    path.join(dir, 'secrets.enc.json'),
    path.join(dir, 'window-state.json'),
  ];
  for (const uf of userFiles) {
    writeSizedFile(uf, 4096, nowMs - 60 * 86_400_000);
  }

  // Cache files spanning multiple dates
  const oldTick = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-12-01', '00.depth.jsonl.gz');
  const midCache = path.join(dir, 'trade-cache', 'crypto', 'BTCUSDT', '2026-12-02.jsonl.gz');
  const newTick = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-12-05', '11.depth.jsonl.gz');
  const orphanTmp = path.join(dir, 'trade-cache', 'crypto', 'BTCUSDT', '2026-12-04.jsonl.gz.123.tmp');
  const rotatedLog = path.join(dir, 'logs', 'market-desk.log.1');
  const activeLog = path.join(dir, 'logs', 'market-desk.log');

  writeSizedFile(oldTick, 50_000, nowMs - 4 * 86_400_000);
  writeSizedFile(midCache, 50_000, nowMs - 3 * 86_400_000);
  writeSizedFile(newTick, 30_000, nowMs - 3_600_000);
  writeSizedFile(orphanTmp, 20_000, nowMs - 600_000);
  writeSizedFile(rotatedLog, 15_000, nowMs - 2 * 86_400_000);
  writeSizedFile(activeLog, 5_000, nowMs);

  // Set globalMaxBytes to 60 KB (minGlobalMaxBytes overridden for fast unit test)
  const mgr = createStorageManager({
    dataDirectory: dir,
    now: () => nowMs,
    globalMaxBytes: 60_000,
    minGlobalMaxBytes: 10_000,
    checkIntervalMs: 0,
  });

  const before = mgr.getStatus();
  assert.equal(before.overQuota, true);
  assert.equal(before.userDataBytes, userFiles.length * 4096);

  const res = mgr.enforceQuota();
  assert.ok(res.deletedFiles >= 3, `expected >= 3 deleted cache files, got ${res.deletedFiles}`);
  assert.equal(fs.existsSync(orphanTmp), false, 'orphaned .tmp must be cleaned');
  assert.equal(fs.existsSync(oldTick), false, 'oldest tick cache must be evicted first');
  assert.equal(fs.existsSync(midCache), false, 'second oldest cache must be evicted to fit cap');
  assert.equal(fs.existsSync(newTick), true, 'newest cache within cap must remain');
  assert.equal(fs.existsSync(activeLog), true, 'active log must remain');

  const after = mgr.getStatus();
  assert.ok(after.cacheBytes <= 60_000, `cacheBytes ${after.cacheBytes} must be <= 60000`);

  // Every single user file must still exist untouched
  for (const uf of userFiles) {
    assert.equal(fs.existsSync(uf), true, `user file must NEVER be deleted: ${uf}`);
  }
  mgr.stop();
});

test('U16-3: summary-journal compresses past-day summaries (.jsonl -> .jsonl.gz), enforces retention/cap, and protects journal/', (t) => {
  const dir = makeTempDir(t, 'u16-summary-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');
  const summariesDir = path.join(dir, 'summaries');
  const journalDir = path.join(dir, 'journal');
  fs.mkdirSync(summariesDir, { recursive: true });
  fs.mkdirSync(journalDir, { recursive: true });

  // Expired summary (> 30 days), past-day summary (compressible), today summary (kept uncompressed)
  const expiredPath = path.join(summariesDir, '2026-10-01.jsonl');
  const pastPath = path.join(summariesDir, '2026-12-03.jsonl');
  const todayPath = path.join(summariesDir, '2026-12-05.jsonl');
  const sampleRow = (barEnd) => JSON.stringify({
    market: 'crypto',
    symbol: 'BTCUSDT',
    barStart: barEnd - 300,
    barEnd,
    t: new Date(barEnd * 1000).toISOString(),
    lastPrice: 95000,
    note: 'x'.repeat(200),
  }) + '\n';

  fs.writeFileSync(expiredPath, sampleRow(Math.floor(Date.parse('2026-10-01T00:05:00Z') / 1000)).repeat(5));
  fs.writeFileSync(pastPath, sampleRow(Math.floor(Date.parse('2026-12-03T00:05:00Z') / 1000)).repeat(20));
  fs.writeFileSync(todayPath, sampleRow(Math.floor(Date.parse('2026-12-05T00:05:00Z') / 1000)));

  // Old user journal entry (> 60 days old) MUST NOT be deleted
  const oldJournal = path.join(journalDir, '2026-09-01.jsonl');
  fs.writeFileSync(oldJournal, JSON.stringify({ symbol: 'BTCUSDT', view: '관망' }) + '\n');

  const sj = createSummaryJournal({
    dataDirectory: dir,
    now: () => nowMs,
    keepDays: 30,
  });
  const res = sj.prune();
  assert.equal(res.deletedFiles, 1, 'expired summary file should be deleted');
  assert.equal(res.compressedFiles, 1, 'past-day summary should be gzipped');
  assert.equal(fs.existsSync(expiredPath), false);
  assert.equal(fs.existsSync(pastPath), false);
  assert.equal(fs.existsSync(`${pastPath}.gz`), true);
  assert.equal(fs.existsSync(todayPath), true);
  assert.equal(fs.existsSync(oldJournal), true, 'user trading journal must NEVER be deleted');

  // Re-opening SummaryJournal reads compressed .jsonl.gz seamlessly
  const sj2 = createSummaryJournal({ dataDirectory: dir, now: () => nowMs });
  const listed = sj2.listSummaries({ limit: 50 });
  assert.ok(listed.summaries.some(s => s.t.startsWith('2026-12-03')), 'compressed summary must remain readable');
});

test('U16-4: disk-full (ENOSPC) triggers emergency cache cleanup and tick-recorder retries gracefully without crashing', (t) => {
  const dir = makeTempDir(t, 'u16-enospc-');
  const nowMs = Date.parse('2026-12-05T12:00:00.000Z');

  const userAlerts = path.join(dir, 'alerts.local.json');
  writeSizedFile(userAlerts, 2048, nowMs - 90 * 86_400_000);
  const oldCache = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-12-01', '00.depth.jsonl.gz');
  writeSizedFile(oldCache, 80_000, nowMs - 4 * 86_400_000);

  const logs = [];
  const mgr = createStorageManager({
    dataDirectory: dir,
    now: () => nowMs,
    globalMaxBytes: 50_000,
    minGlobalMaxBytes: 10_000,
    checkIntervalMs: 0,
    onLog: (entry) => logs.push(entry),
  });

  // Simulate ENOSPC on first write, succeed on retry after emergency eviction
  let writeAttempts = 0;
  const recorder = createTickRecorder({
    dataDirectory: dir,
    now: () => nowMs,
    onDiskFull: (err, ctx) => mgr.handleDiskFull(err, ctx),
    writeFn: (filePath, line) => {
      writeAttempts += 1;
      if (writeAttempts === 1) {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, line, 'utf8');
    },
  });

  assert.equal(isDiskFullError(Object.assign(new Error('disk full'), { code: 'ENOSPC' })), true);
  assert.equal(isDiskFullError(new Error('SQLITE_FULL: database or disk is full')), true);

  const ok = recorder.recordTrade('crypto', 'BTCUSDT', { t: nowMs, px: 95000, qty: 1, side: 'buy' });
  assert.equal(ok, true, 'recordTrade must succeed after ENOSPC emergency cleanup retry');
  assert.equal(writeAttempts, 2);
  assert.equal(fs.existsSync(oldCache), false, 'emergency cleanup must evict old cache');
  assert.equal(fs.existsSync(userAlerts), true, 'emergency cleanup must NEVER delete user alerts');
  assert.equal(mgr.getStatus().diskFullEvents, 1);
  assert.ok(logs.some(l => l.level === 'warn' && l.message.includes('디스크 공간 부족')));

  recorder.close();
  mgr.stop();
});

test('U16-5: browser QuotaExceededError evicts only cache keys and protects user localStorage/sessionStorage', async () => {
  const store = new Map([
    ['market-desk.screener.watchlist.v1', '["BTCUSDT","ETHUSDT"]'],
    ['market-desk.tpo.settings.v1', '{"showPoc":true}'],
    ['market-desk:depth-history:BTCUSDT', 'x'.repeat(5000)],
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

  assert.equal(isQuotaExceededError({ name: 'QuotaExceededError' }), true);
  assert.equal(isQuotaExceededError({ code: 22 }), true);

  const res = safeStorageSet(fakeStorage, 'market-desk.watchlist.sort.v1', '{"col":"chg"}');
  assert.equal(res.ok, true);
  assert.equal(res.quotaExceeded, true);
  assert.deepEqual(res.evicted, ['market-desk:depth-history:BTCUSDT']);
  assert.equal(store.has('market-desk.screener.watchlist.v1'), true, 'watchlist must NOT be evicted');
  assert.equal(store.has('market-desk.tpo.settings.v1'), true, 'TPO settings must NOT be evicted');
  assert.equal(store.get('market-desk.watchlist.sort.v1'), '{"col":"chg"}');

  const measured = await measureBrowserStorage({ localStorage: fakeStorage, sessionStorage: null, navigatorObj: null });
  assert.ok(measured.localStorage.userBytes > 0);
  assert.equal(measured.localStorage.cacheBytes, 0);
});

test('U16-6: orderHistory.pruneToMaxBytes trims oldest rows safely', async (t) => {
  const dir = makeTempDir(t, 'u16-oh-');
  const dbFile = path.join(dir, 'order-history.local.sqlite');
  let nowMs = Date.parse('2026-12-05T10:00:00.000Z');
  const oh = createOrderHistory({
    file: dbFile,
    periodMs: 60_000,
    now: () => nowMs,
    fetchBook: async () => ({ bids: [[95000, 1]], asks: [[95001, 1]], source: 'test' }),
    fetchTrades: async () => [],
  });
  t.after(() => oh.close());
  oh.setRecording({ market: 'crypto', symbol: 'BTCUSDT', enabled: true });
  await new Promise(r => setTimeout(r, 30));
  const res = oh.pruneToMaxBytes(1024);
  assert.equal(typeof res.totalBytes, 'number');
  assert.equal(typeof res.freedBytes, 'number');
});

test('U16-7: market-service RPC (storage.status / storage.setConfig / storage.cleanup) & settings-panel UI integration', async (t) => {
  const dir = makeTempDir(t, 'u16-rpc-ui-');
  const ranksFile = path.join(dir, 'ranks.json');
  fs.writeFileSync(ranksFile, JSON.stringify({ kr: [], us: [], crypto: [] }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: false,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  t.after(() => engine.close());

  const status0 = await engine.call('storage.status', {});
  assert.equal(status0.globalMaxBytes, DEFAULT_GLOBAL_MAX_BYTES);
  assert.ok(status0.categories.ticks && status0.categories.userData);

  const twoGb = 2 * 1024 * 1024 * 1024;
  const status1 = await engine.call('storage.setConfig', { globalMaxBytes: twoGb });
  assert.equal(status1.globalMaxBytes, twoGb);
  assert.equal(fs.existsSync(path.join(dir, 'storage-quota.json')), true);

  const cleanupRes = await engine.call('storage.cleanup', { emergency: false });
  assert.equal(typeof cleanupRes.deletedFiles, 'number');
  assert.equal(cleanupRes.status.globalMaxBytes, twoGb);

  // Verify mountSettingsPanel renders storage usage, saves cap, and runs cleanup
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
  const host = makeNode('div', doc);
  doc.body.append(host);

  const engineCalls = [];
  const panel = mountSettingsPanel(host, {
    callApp: async (action) => {
      if (action === 'settings.get') return { userDataDir: dir, closeToTray: true, desktopNotifications: true, autoStart: false };
      if (action === 'secrets.status') return { encryptionAvailable: true, alpacaFeed: 'iex' };
      return {};
    },
    callEngine: async (method, params) => {
      engineCalls.push({ method, params });
      return engine.call(method, params);
    },
  });
  t.after(() => panel.destroy());

  await panel.refresh();
  const summaryEl = host.querySelector('[data-storage-summary]');
  const capInput = host.querySelector('[data-storage-max-gb]');
  assert.ok(summaryEl && summaryEl.textContent.includes('상한 2.00 GB'), `unexpected summary: ${summaryEl?.textContent}`);
  assert.equal(capInput.value, '2');

  // Trigger cleanup button
  const cleanupBtn = host.querySelector('[data-storage-cleanup]');
  cleanupBtn.dispatchEvent({ type: 'click', preventDefault() {} });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(engineCalls.some(c => c.method === 'storage.cleanup'));
});

test('U16-8: all U16 created/modified files use LF line endings', () => {
  const files = [
    'feeds/storage-manager.mjs',
    'feeds/tick-recorder.mjs',
    'feeds/trade-backfill.mjs',
    'feeds/summary-journal.mjs',
    'feeds/order-history.mjs',
    'market-service.mjs',
    'server/server.mjs',
    'electron/engine.mjs',
    'src/storage-quota.js',
    'src/depth.js',
    'src/settings-panel.js',
    'src/main.js',
    'test/u16-storage-quota.test.js',
  ];
  for (const rel of files) {
    const raw = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF`);
  }
});
