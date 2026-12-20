import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createLogView,
  createStatusBar,
  renderQualityBadge,
} from '../src/status-ui.js';
import { formatUserError, stripErrorNoise } from '../src/error-format.js';
import { formatWorkspaceStorageError } from '../src/workspace-storage-error.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeInteractiveDom({ innerWidth = 1000, innerHeight = 640 } = {}) {
  const docListeners = new Map();

  class El {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.title = '';
      this._text = '';
      this._cls = new Set();
      this._listeners = new Map();
      this._rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
      this.classList = {
        add: (...names) => names.forEach(n => this._cls.add(n)),
        remove: (...names) => names.forEach(n => this._cls.delete(n)),
        contains: n => this._cls.has(n),
      };
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get firstChild() { return this.children[0] ?? null; }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = String(v ?? '');
    }

    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); if (k === 'title') this.title = ''; }
    getBoundingClientRect() { return this._rect; }

    appendChild(n) {
      if (!n) return n;
      if (n.parentNode) n.parentNode.removeChild(n);
      n.parentNode = this;
      this.children.push(n);
      return n;
    }

    removeChild(n) {
      const i = this.children.indexOf(n);
      if (i >= 0) {
        this.children.splice(i, 1);
        n.parentNode = null;
      }
      return n;
    }

    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    contains(target) { return target === this || this.children.some(c => c.contains(target)); }
    focus() { this.ownerDocument.activeElement = this; }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }

    dispatchEvent(ev) {
      const evt = {
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopPropagationCalled = true; },
        target: this,
        ...ev,
      };
      for (const fn of [...(this._listeners.get(evt.type) ?? [])]) fn(evt);
      return evt;
    }

    querySelectorAll(cls) {
      const target = cls.replace(/^\./, '');
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.classList.contains(target) || c.tagName === cls.toUpperCase()) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }

    querySelector(cls) { return this.querySelectorAll(cls)[0] ?? null; }
  }

  const doc = {
    activeElement: null,
    defaultView: { innerWidth, innerHeight },
    createElement: tag => new El(tag, doc),
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!docListeners.has(key)) docListeners.set(key, new Set());
      docListeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      docListeners.get(`${type}:${Boolean(capture)}`)?.delete(fn);
    },
    listenerCount(type) {
      return (docListeners.get(`${type}:true`)?.size ?? 0) + (docListeners.get(`${type}:false`)?.size ?? 0);
    },
    dispatchEvent(ev) {
      const evt = {
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopPropagationCalled = true; },
        target: doc.body,
        ...ev,
      };
      for (const key of [`${evt.type}:true`, `${evt.type}:false`]) {
        for (const fn of [...(docListeners.get(key) ?? [])]) fn(evt);
        if (evt.stopPropagationCalled) break;
      }
      return evt;
    },
  };
  doc.body = doc.createElement('body');
  return doc;
}

test('R12-c17: quality badge help popover supports keyboard Enter/Space, Escape close + focus restore, listener cleanup, and 1000x640 viewport clamping', () => {
  const doc = makeInteractiveDom({ innerWidth: 1000, innerHeight: 640 });
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  renderQualityBadge(host, { mode: 'delayed' }, 'kr');
  const badge = host.children[0];
  assert.equal(badge.getAttribute('role'), 'button');
  assert.equal(badge.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(badge.getAttribute('aria-expanded'), 'false');
  assert.equal(badge.tabIndex, 0);

  // Place badge near bottom-left edge of 1000x640 viewport to verify clamping
  badge._rect = { top: 600, bottom: 622, left: 10, right: 60, width: 50, height: 22 };

  // Open via Enter key
  const enterEv = badge.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(badge.getAttribute('aria-expanded'), 'true');
  const pop = doc.body.querySelector('.quality-help-pop');
  assert.ok(pop, 'popover should mount on Enter');
  assert.equal(doc.listenerCount('pointerdown'), 1);
  assert.equal(doc.listenerCount('keydown'), 1);

  // Clamped inside 1000x640 viewport (flipped above bottom edge, not overflowing left edge)
  const topPx = Number.parseInt(pop.style.top, 10);
  const rightPx = Number.parseInt(pop.style.right, 10);
  assert.ok(topPx >= 8 && topPx < 600, `expected flipped top within viewport, got ${topPx}`);
  assert.ok(rightPx >= 8 && rightPx <= 1000 - 320 - 8, `expected right clamped so left >= 8, got ${rightPx}`);

  // Escape closes popover, removes listeners, resets aria-expanded, restores focus to badge
  const escEv = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(escEv.stopPropagationCalled, true);
  assert.equal(doc.body.querySelector('.quality-help-pop'), null);
  assert.equal(badge.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, badge);
  assert.equal(doc.listenerCount('pointerdown'), 0);
  assert.equal(doc.listenerCount('keydown'), 0);

  // Open via Space key, then re-render badge -> cleans up open popover and listeners
  badge.dispatchEvent({ type: 'keydown', key: ' ' });
  assert.ok(doc.body.querySelector('.quality-help-pop'));
  renderQualityBadge(host, { mode: 'realtime' }, 'kr');
  assert.equal(doc.body.querySelector('.quality-help-pop'), null);
  assert.equal(doc.listenerCount('pointerdown'), 0);
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('R12-c17: status bar replaces raw DATABENTO_API_KEY env name, guides recovery on engine error, and sanitizes storage lowSpaceReason', () => {
  const doc = makeInteractiveDom();
  const engineEl = doc.createElement('span');
  const venuesEl = doc.createElement('div');
  const storageEl = doc.createElement('button');
  const bar = createStatusBar({ engineEl, venuesEl, storageEl });

  bar.setEngineState('error');
  assert.match(engineEl.title, /엔진 다시 시작/);
  bar.setEngineState('crashed');
  assert.match(engineEl.title, /엔진 다시 시작/);

  bar.setVenueSummary({ market: 'us', access: { kr: false, usDepth: false }, depthQuality: { mode: 'unavailable' } });
  assert.doesNotMatch(venuesEl.children[2].title, /DATABENTO_API_KEY/);
  assert.match(venuesEl.children[2].title, /Databento 키/);
  assert.match(venuesEl.children[2].title, /Cboe EDGX/);

  bar.setStorageStatus({ diskLow: true, lowSpaceReason: 'ENOSPC: no space left on device' });
  assert.match(storageEl.title, /저장 공간이 부족/);
  assert.doesNotMatch(storageEl.title, /ENOSPC/);

  bar.destroy();
});

test('R12-c17: log view disables empty actions with explicit reasons and guides next action on filtered empty state', () => {
  const doc = makeInteractiveDom();
  const container = doc.createElement('div');
  const logView = createLogView(container);

  const buttons = container.querySelectorAll('button');
  const copyBtn = buttons.find(b => b.textContent === '복사');
  const clearBtn = buttons.find(b => b.textContent === '지우기');
  const emptyEl = container.querySelector('.log-empty');

  assert.equal(copyBtn.disabled, true);
  assert.match(copyBtn.title, /복사할 로그가 없습니다/);
  assert.equal(clearBtn.disabled, true);
  assert.match(clearBtn.title, /지울 로그가 없습니다/);

  logView.push({ level: 'info', scope: 'app', message: '정상 동작' });
  assert.equal(copyBtn.disabled, false);
  assert.equal(clearBtn.disabled, false);

  logView.setFilter('error');
  assert.equal(copyBtn.disabled, true);
  assert.equal(clearBtn.disabled, false);
  assert.equal(emptyEl.hidden, false);
  assert.match(emptyEl.textContent, /필터를 "전체"로 바꾸면/);

  logView.destroy();
});

test('R12-c17: error-format and workspace-storage-error normalize nested prefixes, [object Event], 404/408, socket hang up, and Chromium QuotaExceededError', () => {
  assert.equal(stripErrorNoise('[object ProgressEvent]'), '');
  assert.equal(stripErrorNoise('Error: TypeError: fetch failed'), 'fetch failed');

  assert.match(formatUserError({ reason: 'socket hang up' }), /네트워크|연결/);
  assert.match(formatUserError({ error: 'ERR_NAME_NOT_RESOLVED' }), /네트워크|연결/);
  assert.match(formatUserError({ status: 408, message: 'Request Timeout' }), /응답 시간이 초과/);
  assert.match(formatUserError({ status: 404, message: 'Symbol not found' }), /찾을 수 없습니다/);

  // Chromium real QuotaExceededError phrasing ("exceeded the quota")
  const chromeQuota = Object.assign(
    new Error("Failed to execute 'setItem' on 'Storage': Setting the value of 'ws' exceeded the quota."),
    { name: 'QuotaExceededError', code: 22 },
  );
  assert.match(formatWorkspaceStorageError(chromeQuota), /저장 공간이 부족/);
  assert.match(formatWorkspaceStorageError(chromeQuota), /저장 용량 관리/);

  // Empty-message QuotaExceededError DOMException
  const emptyQuota = { name: 'QuotaExceededError', message: '' };
  assert.match(formatWorkspaceStorageError(emptyQuota), /저장 공간이 부족/);

  // Permission / readonly error
  assert.match(formatWorkspaceStorageError(new Error('EACCES: permission denied')), /권한을 확인/);
});

test('R12-c17: tv-theme.css appends R12-c17 block using CSS variables only and all modified files use LF', () => {
  const tvCss = fs.readFileSync(path.join(ROOT_DIR, 'src/tv-theme.css'), 'utf8');
  const startIdx = tvCss.indexOf('/* R12-c17 시작 */');
  const endIdx = tvCss.indexOf('/* R12-c17 끝 */');
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'R12-c17 CSS block must exist at end of tv-theme.css');
  const block = tvCss.slice(startIdx, endIdx);
  assert.match(block, /--accent/);
  assert.match(block, /--panel/);
  assert.match(block, /--text/);
  assert.match(block, /--border/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}/, 'R12-c17 CSS block must use CSS variables, not hex literals');

  for (const rel of [
    'src/status-ui.js',
    'src/storage-quota.js',
    'src/error-format.js',
    'src/workspace-storage-error.js',
    'src/tv-theme.css',
    'test/r12-c17-status-storage-errors.test.js',
  ]) {
    const raw = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }
});
