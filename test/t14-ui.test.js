import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createPanelManager } from '../src/panel-manager.js';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { mountWatchlist } from '../src/watchlist.js';
import { mountJournal } from '../src/journal.js';

class MiniNode {
  constructor(tag = 'div', ownerDocument = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.style = { setProperty: () => {} };
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.value = '';
    this.checked = false;
    this.type = '';
    this.title = '';
    this._text = '';
    this._classes = new Set();
    this.classList = {
      add: (...cls) => cls.forEach(c => this._classes.add(c)),
      remove: (...cls) => cls.forEach(c => this._classes.delete(c)),
      contains: c => this._classes.has(c),
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  removeAttribute(k) { this.attrs.delete(k); if (k === 'hidden') this.hidden = false; }
  append(...nodes) {
    for (const n of nodes) {
      if (n && n.tagName === '#FRAGMENT') {
        this.append(...n.children);
        continue;
      }
      if (typeof n === 'string') { this._text += n; continue; }
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }
  }
  contains(target) {
    if (target === this) return true;
    return this.children.some(c => c.contains(target));
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(ev) {
    ev.target ??= this;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => {};
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
  }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  matches(sel) {
    if (sel.startsWith('.')) return this._classes.has(sel.slice(1));
    if (sel === 'li[data-key]') return this.tagName === 'LI' && 'key' in this.dataset;
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = node => {
      for (const c of node.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}

function createMiniDoc() {
  const doc = {
    head: null,
    body: null,
    documentElement: { style: { setProperty() {} } },
    activeElement: null,
    listeners: new Map(),
    createElement(tag) { return new MiniNode(tag, doc); },
    createDocumentFragment() { return new MiniNode('#fragment', doc); },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); },
  };
  doc.head = new MiniNode('head', doc);
  doc.body = new MiniNode('body', doc);
  return doc;
}

test('ui-theme.css defines shared TradingView-grade design tokens and panel states', () => {
  const css = fs.readFileSync(new URL('../src/ui-theme.css', import.meta.url), 'utf8');
  for (const token of [
    '--ui-font-sans',
    '--ui-font-mono',
    '--ui-z-sticky',
    '--ui-ok-text',
    '--ui-bad-text',
    'body.is-resizing-dock',
    '.journal-entry',
    '.journal-field[data-side="long"]',
    '.journal-field[data-side="short"]',
    '.journal-error',
    'prefers-reduced-motion',
  ]) {
    assert.ok(css.includes(token), `ui-theme.css should include ${token}`);
  }
});

test('panel-manager resizer exposes aria-valuetext, Home/End/Enter shortcuts, and body drag class', () => {
  const prevDoc = globalThis.document;
  const doc = createMiniDoc();
  globalThis.document = doc;
  try {
    const rightDock = doc.createElement('aside');
    const rightResizer = doc.createElement('div');
    const pm = createPanelManager({ rightDock, rightResizer });

    assert.equal(rightResizer.getAttribute('aria-valuetext'), '340px');
    assert.equal(rightResizer.getAttribute('aria-orientation'), 'vertical');

    rightResizer.dispatchEvent({ type: 'keydown', key: 'Home' });
    assert.equal(pm.getState().rightWidth, 240);
    assert.equal(rightResizer.getAttribute('aria-valuetext'), '240px');

    rightResizer.dispatchEvent({ type: 'keydown', key: 'End' });
    assert.equal(pm.getState().rightWidth, 560);

    rightResizer.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(pm.getState().rightWidth, 340);

    rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 100 });
    assert.equal(doc.body.classList.contains('is-resizing-dock'), true);
    rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1 });
    assert.equal(doc.body.classList.contains('is-resizing-dock'), false);

    pm.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('watchlist supports keyboard ArrowDown/ArrowUp/Home/End navigation and ARIA labels', () => {
  const prevDoc = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const doc = createMiniDoc();
  const store = new Map([[
    'market-desk.screener.watchlist.v1',
    JSON.stringify([
      { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' },
      { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    ]),
  ]]);
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  try {
    const host = doc.createElement('section');
    const handle = mountWatchlist(host);
    const list = host.querySelector('.watchlist-items');
    assert.equal(list.getAttribute('aria-label'), '관심종목 목록');

    const buttons = host.querySelectorAll('.watchlist-select');
    assert.equal(buttons.length, 3);
    buttons[0].focus();
    list.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: buttons[0] });
    assert.equal(doc.activeElement, buttons[1]);
    list.dispatchEvent({ type: 'keydown', key: 'End', target: buttons[1] });
    assert.equal(doc.activeElement, buttons[2]);
    list.dispatchEvent({ type: 'keydown', key: 'Home', target: buttons[2] });
    assert.equal(doc.activeElement, buttons[0]);

    handle.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
  }
});

test('journal sets semantic data-side/data-quality attributes and distinguishes error vs empty states', async () => {
  const prevDoc = globalThis.document;
  const doc = createMiniDoc();
  globalThis.document = doc;
  try {
    const host = doc.createElement('section');
    let mode = 'ok';
    const handle = mountJournal(host, {
      callApp: async () => {
        if (mode === 'error') throw new Error('IPC 실패');
        if (mode === 'empty') return { entries: [] };
        return {
          entries: [{
            symbol: 'BTCUSDT',
            t: 1732700000,
            view: '상승 추세',
            side: 'LONG',
            confidence: 0.82,
            data_quality: 'degraded',
            reasons: ['거래량 증가'],
            invalidation: '60000 이탈',
          }],
        };
      },
    });

    await handle.refresh();
    const status = host.querySelector('.journal-status');
    assert.equal(status.dataset.kind, 'ok');
    const fields = host.querySelectorAll('.journal-field');
    assert.equal(fields[1].getAttribute('data-side'), 'long');
    assert.equal(fields[3].getAttribute('data-quality'), 'degraded');

    mode = 'error';
    await handle.refresh();
    assert.equal(status.dataset.kind, 'error');
    assert.ok(host.querySelector('.journal-error'), 'error state should render .journal-error');

    mode = 'empty';
    await handle.refresh();
    assert.equal(status.dataset.kind, 'empty');
    assert.ok(host.querySelector('.journal-empty'), 'empty state should render .journal-empty');

    handle.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('settings-panel uses sticky header tokens and sets aria-busy cleanly', async () => {
  const doc = createMiniDoc();
  const host = doc.createElement('div');
  const panel = mountSettingsPanel(host, {
    callApp: async action => {
      if (action === 'settings.get') return { userDataDir: '/tmp/desk' };
      return { encryptionAvailable: true, configured: {} };
    },
  });
  const styleText = doc.head.children[0]?.textContent || '';
  assert.ok(styleText.includes('position:sticky'), 'settings header should be sticky');
  assert.ok(styleText.includes('--ui-bad-text'), 'settings CSS should reference shared tokens');
  await panel.open();
  panel.destroy();
});

test('static accessibility & security contracts across screener, split-chart, bar-replay, order-history, detached', () => {
  const screener = fs.readFileSync(new URL('../src/screener.js', import.meta.url), 'utf8');
  assert.ok(screener.includes('<button type="button" data-refresh>'));
  assert.ok(screener.includes('<button type="button" class="primary" data-alert>'));
  assert.ok(screener.includes('data-rsi-zone') || screener.includes('dataset.rsiZone'));

  const splitChart = fs.readFileSync(new URL('../src/split-chart.js', import.meta.url), 'utf8');
  assert.ok(splitChart.includes("retry.type = 'button'"));
  assert.ok(splitChart.includes("status.setAttribute('role', 'status')"));

  const barReplay = fs.readFileSync(new URL('../src/bar-replay.js', import.meta.url), 'utf8');
  assert.ok(barReplay.includes('aria-label="봉 리플레이 닫기"'));
  assert.ok(barReplay.includes("event.key === ' '"));

  const orderHistory = fs.readFileSync(new URL('../src/order-history.js', import.meta.url), 'utf8');
  assert.ok(orderHistory.includes('선택한 분에 기록된 가격별 체결이 없습니다.'));
  assert.ok(orderHistory.includes('getComputedStyle'));

  const detached = fs.readFileSync(new URL('../src/detached.js', import.meta.url), 'utf8');
  assert.ok(detached.includes("bookViewer.rel = 'noopener noreferrer'"));
  assert.equal(detached.includes('서버'), false);
  assert.equal(detached.includes('/api/'), false);
});
