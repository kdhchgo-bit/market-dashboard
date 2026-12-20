import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { formatUserError, stripErrorNoise } from '../src/error-format.js';
import { formatWorkspaceStorageError } from '../src/workspace-storage-error.js';
import {
  createStatusBar,
  describeQualityHelp,
  formatQualityBadge,
  formatUserError as statusUiFormatUserError,
} from '../src/status-ui.js';
import { resolveMissingBarStatusLabel } from '../src/footprint-missing-overlay.js';
import { createStorageManager } from '../feeds/storage-manager.mjs';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { createEngineHost } from '../shared/engine-host.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(t, prefix = 'r11-err-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function makeMiniDom() {
  const makeNode = (tag, doc) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag).toUpperCase(),
      ownerDocument: doc,
      children: [],
      parentNode: null,
      get className() { return [...classes].join(' '); },
      set className(val) {
        classes.clear();
        for (const t of String(val || '').split(/\s+/).filter(Boolean)) classes.add(t);
      },
      classList: {
        add(...names) { for (const n of names) classes.add(n); },
        remove(...names) { for (const n of names) classes.delete(n); },
        contains(n) { return classes.has(n); },
      },
      dataset: {},
      textContent: '',
      title: '',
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
      scrollIntoView() {},
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(ev) {
        for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
      querySelectorAll(sel) {
        const out = [];
        const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
        const walk = (el) => {
          for (const c of el.children) {
            if (attrM) {
              const v = c.getAttribute(attrM[1]);
              if (attrM[2] === undefined ? v !== null : v === attrM[2]) out.push(c);
            }
            walk(c);
          }
        };
        walk(this);
        return out;
      },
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

test('R11-1: formatUserError strips raw stack traces, JS prefixes, and translates technical/English codes into Korean + next action', () => {
  assert.equal(statusUiFormatUserError, formatUserError);

  // Stack trace + file path must never survive
  const stacked = new Error('TypeError: fetch failed (file:///C:/app/src/market-data.js:42:5)\n    at loadCandles (file:///C:/app/src/main.js:10:3)\n    at processTicksAndRejections');
  const netMsg = formatUserError(stacked, '실패');
  assert.doesNotMatch(netMsg, /\bat\s+loadCandles/);
  assert.doesNotMatch(netMsg, /file:\/\//);
  assert.doesNotMatch(netMsg, /TypeError:/);
  assert.match(netMsg, /네트워크|연결/);
  assert.match(netMsg, /확인|다시 시도/);

  // [object Object] falls back cleanly
  assert.equal(formatUserError('[object Object]', '기본 오류 안내'), '기본 오류 안내');
  assert.equal(stripErrorNoise('Error: foo\n    at bar (C:\\x.js:1:2)'), 'foo');

  // Network / socket disconnect codes
  for (const raw of ['ECONNREFUSED', 'ENOTFOUND', 'closed:1006', 'unavailable']) {
    const out = formatUserError(raw, '실패');
    assert.match(out, /연결.*끊어|네트워크/);
    assert.match(out, /확인|다시 시도/);
  }

  // Timeout
  const timeoutOut = formatUserError(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }));
  assert.match(timeoutOut, /응답 시간이 초과/);
  assert.match(timeoutOut, /확인|다시 시도/);

  // Rate limit 429 + 418 ban
  const rlOut = formatUserError('Binance REST rate limit exceeded (429) after 8 retries');
  assert.match(rlOut, /요청 한도/);
  assert.match(rlOut, /자동|다시 시도/);
  assert.doesNotMatch(rlOut, /rate limit exceeded/i);

  const banOut = formatUserError('Binance REST IP ban (418), retryAfterMs=120000');
  assert.match(banOut, /일시 차단/);
  assert.match(banOut, /2분/);
  assert.doesNotMatch(banOut, /retryAfterMs=/);

  // Disk / storage quota
  const enospcOut = formatUserError(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
  assert.match(enospcOut, /저장 공간이 부족/);
  assert.match(enospcOut, /저장 용량 관리/);

  // Auth / safeStorage
  const authOut = formatUserError({ status: 401, message: 'Unauthorized' });
  assert.match(authOut, /인증|권한/);
  assert.match(authOut, /API 키/);

  // Untranslated pure English falls back to Korean fallback
  const unknownEn = formatUserError('Cannot frobnicate widget internals');
  assert.equal(unknownEn, '요청을 처리하지 못했습니다.');

  // Preserves valid Korean messages while stripping any trailing stack frame
  const koWithStack = '이미 등록된 알림입니다.\n    at Object.check (C:\\app\\feeds\\alerts.mjs:12:3)';
  assert.equal(formatUserError(koWithStack), '이미 등록된 알림입니다.');
});

test('R11-2: formatWorkspaceStorageError guides next action for quota/ENOSPC and strips stacks', () => {
  const quotaErr = new Error('QuotaExceededError: storage full\n    at saveWorkspace (file:///C:/app/src/chart-workspace.js:99:1)');
  const msg = formatWorkspaceStorageError(quotaErr);
  assert.match(msg, /저장 공간이 부족/);
  assert.match(msg, /저장 용량 관리/);
  assert.doesNotMatch(msg, /saveWorkspace/);

  const rawEn = formatWorkspaceStorageError(new Error('IDB transaction aborted\n    at openDb (x.js:1:1)'), '작업공간을 열지 못했습니다.');
  assert.equal(rawEn, 'IDB transaction aborted');
  assert.doesNotMatch(rawEn, /openDb/);
  assert.equal(formatWorkspaceStorageError(new Error(''), '작업공간을 열지 못했습니다.'), '작업공간을 열지 못했습니다.');
});

test('R11-3: Rate-limit wait and raw errors in footprint overlay, status-ui quality badges, and main.js feed formatter stay Korean', () => {
  const banOverlay = resolveMissingBarStatusLabel({
    state: 'error',
    reason: 'Binance REST IP ban (418), retryAfterMs=90000',
  }, 5);
  assert.equal(banOverlay.kind, 'no-data');
  assert.doesNotMatch(banOverlay.detailLabel, /IP ban|retryAfterMs/i);
  assert.match(banOverlay.detailLabel, /일시 차단/);

  const badge = formatQualityBadge({ mode: 'unavailable', note: 'Too Many Requests (429)' }, 'crypto');
  assert.equal(badge.items[0].label, '호출 제한');
  assert.doesNotMatch(badge.title, /Too Many Requests/i);
  const help = describeQualityHelp({ mode: 'unavailable', note: 'fetch failed' }, 'crypto');
  assert.match(help, /네트워크|연결/);
  assert.doesNotMatch(help, /fetch failed/);

  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  const feedFnMatch = mainSrc.match(/function formatCompactFeedStatus\(message\)\s*\{[\s\S]*?\n\}/);
  assert.ok(feedFnMatch);
  const formatCompactFeedStatus = new Function(`return (${feedFnMatch[0]})`)();
  assert.equal(
    formatCompactFeedStatus('거래소 요청 한도를 초과했습니다 (429). 약 15초 후 다시 시도하세요.'),
    '속도 제한(15초 대기)',
  );
  assert.equal(formatCompactFeedStatus('Too Many Requests'), '속도 제한 대기');
});

test('R11-4: storageManager reports diskLow / lowSpaceReason and statusBar + settingsPanel show low-storage indicator & action', async (t) => {
  const dir = makeTempDir(t, 'r11-storage-');
  const mgr = createStorageManager({
    dataDirectory: dir,
    checkIntervalMs: 0,
    lowDiskBytes: 500 * 1024 * 1024,
    statfs: () => ({ bsize: 4096, blocks: 100_000_000, bavail: 10_000 }), // ~40 MB free (< 500 MB)
  });
  t.after(() => mgr.stop());

  const status = mgr.getStatus();
  assert.equal(status.diskLow, true);
  assert.equal(status.lowSpace, true);
  assert.ok(status.diskFreeBytes > 0 && status.diskFreeBytes < 500 * 1024 * 1024);
  assert.match(status.lowSpaceReason, /디스크 여유 공간이 부족/);
  assert.match(status.lowSpaceReason, /저장 용량 관리/);

  const doc = makeMiniDom();
  const storageEl = doc.createElement('button');
  storageEl.hidden = true;
  const bar = createStatusBar({ storageEl });
  t.after(() => bar.destroy());

  bar.setStorageStatus(status);
  assert.equal(storageEl.hidden, false);
  assert.equal(storageEl.textContent, '⚠ 저장 공간 부족');
  assert.equal(storageEl.dataset.state, 'disk-low');
  assert.equal(storageEl.classList.contains('is-error'), true);
  assert.match(storageEl.title, /저장 용량 관리/);

  bar.setStorageStatus({ overQuota: true, usageRatio: 1.2, diskLow: false, diskFullEvents: 0 });
  assert.equal(storageEl.hidden, false);
  assert.equal(storageEl.textContent, '⚠ 캐시 한도 초과');
  assert.equal(storageEl.dataset.state, 'over-quota');
  assert.equal(storageEl.classList.contains('is-warn'), true);

  bar.setStorageStatus({ overQuota: false, usageRatio: 0.9, diskLow: false, diskFullEvents: 0 });
  assert.equal(storageEl.hidden, false);
  assert.equal(storageEl.textContent, '◐ 저장 공간 주의');

  bar.setStorageStatus({ overQuota: false, usageRatio: 0.3, diskLow: false, diskFullEvents: 0 });
  assert.equal(storageEl.hidden, true);
  assert.equal(storageEl.textContent, '');

  // Settings panel renders [data-storage-warning] on diskLow and jumps to storage section
  const host = doc.createElement('div');
  doc.body.append(host);
  const panel = mountSettingsPanel(host, {
    callApp: async (action) => (action === 'settings.get' ? { userDataDir: dir } : {}),
    callEngine: async (method) => (method === 'storage.status' ? status : {}),
  });
  t.after(() => panel.destroy());
  await panel.open('storage');

  const warnEl = host.querySelector('[data-storage-warning]');
  assert.ok(warnEl, 'settings panel must include data-storage-warning element');
  assert.equal(warnEl.hidden, false);
  assert.equal(warnEl.getAttribute('data-level'), 'error');
  assert.match(warnEl.textContent, /디스크 여유 공간이 부족/);
  assert.match(warnEl.textContent, /오래된 캐시 정리/);

  const storageNavBtn = host.querySelector('[data-settings-tab="storage"]');
  assert.equal(storageNavBtn?.getAttribute('aria-current'), 'true');
});

test('R11-5: shared/engine-host.mjs strips stack traces from RPC error messages and main.js/index.html wire offline retry & engine restart', () => {
  const host = createEngineHost({
    engine: {
      async call() {},
      subscribe() { return { close() {} }; },
    },
  });
  const stacked = new Error('요청 실패\n    at handler (C:\\app\\market-service.mjs:1:1)');
  const formatted = host.formatError(stacked);
  assert.equal(formatted.message, '요청 실패');
  assert.doesNotMatch(formatted.message, /market-service\.mjs/);

  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, /id="network-retry"/);
  assert.match(indexHtml, /id="engine-restart"/);
  assert.match(indexHtml, /id="status-storage"/);

  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/main.js'), 'utf8');
  assert.match(mainSrc, /if \(isNetworkOffline\)\s*\{\s*showOfflineBanner\(\);/);
  assert.match(mainSrc, /networkRetry\?\.addEventListener\('click'/);
  assert.match(mainSrc, /refreshStorageIndicator/);
});

test('R11-6: all files created or modified by b11 use LF line endings', () => {
  const checked = [
    'index.html',
    'market-service.mjs',
    'feeds/storage-manager.mjs',
    'shared/engine-host.mjs',
    'electron/main.mjs',
    'electron/preload.cjs',
    'src/error-format.js',
    'src/workspace-storage-error.js',
    'src/status-ui.js',
    'src/settings-panel.js',
    'src/style.css',
    'src/tv-theme.css',
    'src/main.js',
    'src/chart-workspace.js',
    'src/footprint-missing-overlay.js',
    'src/market-data.js',
    'test/r11-error-states.test.js',
  ];
  for (const rel of checked) {
    const raw = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }
});
