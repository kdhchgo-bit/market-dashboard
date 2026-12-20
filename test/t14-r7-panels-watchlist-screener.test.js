import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  fetchWatchlistQuote,
  searchWatchlistSymbols,
  mountWatchlist,
} from '../src/watchlist.js';
import { createPanelManager } from '../src/panel-manager.js';
import { mountScreener } from '../src/screener.js';
import { deskClient } from '../src/desk-client.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WATCH_KEY = 'market-desk.screener.watchlist.v1';
const WATCH_SORT_KEY = 'market-desk.watchlist.sort.v1';
const SCREENER_PREFS_KEY = 'market-desk.screener.prefs.v1';

class MiniNode {
  constructor(tag = 'div', ownerDocument = null) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {
      width: '',
      height: '',
      _props: new Map(),
      setProperty(k, v) { this._props.set(k, String(v)); },
      getPropertyValue(k) { return this._props.get(k) ?? ''; },
    };
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.draggable = false;
    this.tabIndex = 0;
    this.value = '';
    this.type = '';
    this.name = '';
    this.title = '';
    this.id = '';
    this.colSpan = 1;
    this.scrollTop = 0;
    this.clientWidth = 0;
    this.offsetWidth = 0;
    this.clientHeight = 0;
    this.offsetHeight = 0;
    this.ondblclick = null;
    this.onclick = null;
    this.oninput = null;
    this.onchange = null;
    this._text = '';
    this._classes = new Set();
    this._captured = new Set();
    this.classList = {
      add: (...cls) => cls.forEach(c => c && this._classes.add(c)),
      remove: (...cls) => cls.forEach(c => this._classes.delete(c)),
      toggle: (c, force) => {
        const next = force === undefined ? !this._classes.has(c) : Boolean(force);
        if (next) this._classes.add(c);
        else this._classes.delete(c);
        return next;
      },
      contains: c => this._classes.has(c),
    };
  }
  get parentElement() { return this.parentNode; }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get valueAsNumber() {
    if (this.value === '' || this.value == null) return Number.NaN;
    return Number(this.value);
  }
  get validity() {
    if (this.type !== 'number' || this.value === '') return { valid: true };
    const num = Number(this.value);
    if (!Number.isFinite(num)) return { valid: false };
    const min = this.getAttribute('min');
    const max = this.getAttribute('max');
    if (min != null && num < Number(min)) return { valid: false };
    if (max != null && num > Number(max)) return { valid: false };
    return { valid: true };
  }
  setAttribute(k, v) {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === 'id') this.id = str;
    if (k === 'name') this.name = str;
    if (k === 'type') this.type = str;
    if (k === 'value') this.value = str;
    if (k === 'class') this.className = str;
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k) {
    if (this.attributes.has(k)) return this.attributes.get(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (Object.hasOwn(this.dataset, camel)) return String(this.dataset[camel]);
    }
    return null;
  }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) {
    this.attributes.delete(k);
    if (k === 'hidden') this.hidden = false;
    if (k === 'disabled') this.disabled = false;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null) continue;
      if (n.tagName === '#FRAGMENT') {
        this.append(...n.children);
        n.children = [];
        continue;
      }
      if (typeof n === 'string') {
        this._text += n;
        continue;
      }
      if (n.parentNode) n.parentNode.children = n.parentNode.children.filter(c => c !== n);
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  insertCell() {
    const td = new MiniNode('td', this.ownerDocument);
    this.append(td);
    return td;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  contains(target) {
    if (target === this) return true;
    return this.children.some(c => c.contains(target));
  }
  setPointerCapture(id) { this._captured.add(id); }
  hasPointerCapture(id) { return this._captured.has(id); }
  releasePointerCapture(id) { this._captured.delete(id); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) this.listeners.delete(type);
  }
  listenerCount() {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
  dispatchEvent(ev) {
    ev.target ??= this;
    ev.currentTarget = this;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => {};
    const list = [...(this.listeners.get(ev.type) ?? [])];
    for (const fn of list) fn(ev);
    if (ev.type === 'click' && typeof this.onclick === 'function') this.onclick(ev);
    if (ev.type === 'dblclick' && typeof this.ondblclick === 'function') this.ondblclick(ev);
    if (ev.type === 'input' && typeof this.oninput === 'function') this.oninput(ev);
    if (ev.type === 'change' && typeof this.onchange === 'function') this.onchange(ev);
    return !ev.defaultPrevented;
  }
  matches(selector) {
    return selector.split(',').some(sel => {
      const part = sel.trim();
      if (!part) return false;
      let rest = part;
      const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
      if (tagMatch) {
        if (this.tagName !== tagMatch[1].toUpperCase()) return false;
        rest = rest.slice(tagMatch[1].length);
      }
      while (rest.length) {
        if (rest[0] === '#') {
          const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
          if (!m || this.id !== m[1]) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '.') {
          const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
          if (!m || !this.classList.contains(m[1])) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '[') {
          const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
          if (!m) return false;
          const [, attr, expected] = m;
          const actual = this.getAttribute(attr);
          if (actual == null) return false;
          if (expected !== undefined && actual !== expected) return false;
          rest = rest.slice(m[0].length);
        } else {
          return false;
        }
      }
      return true;
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  set innerHTML(html) {
    this.replaceChildren();
    // Minimal HTML parser sufficient for mountScreener template
    const stack = [this];
    const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    const voidTags = new Set(['input', 'br', 'hr', 'img']);
    let m;
    while ((m = tokenRe.exec(html))) {
      const [, closing, tag, attrs, text] = m;
      const parent = stack[stack.length - 1];
      if (text !== undefined) {
        if (text.trim()) parent._text += text;
        continue;
      }
      if (closing) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = new MiniNode(tag, this.ownerDocument);
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(attrs))) {
        const [, k, v] = am;
        if (v === undefined) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      }
      if (tag.toLowerCase() === 'option' && el.hasAttribute('selected') && parent.tagName === 'SELECT') {
        parent.value = el.value;
      }
      parent.append(el);
      if (tag.toLowerCase() === 'select' && !el.value) {
        // default to first option once parsed
      }
      if (!voidTags.has(tag.toLowerCase()) && !attrs.trim().endsWith('/')) {
        stack.push(el);
      }
    }
    for (const sel of this.querySelectorAll('select')) {
      if (!sel.value) {
        const selectedOpt = sel.children.find(c => c.hasAttribute('selected')) ?? sel.children[0];
        if (selectedOpt) sel.value = selectedOpt.value;
      }
    }
  }
}

function installFakeEnv(t, { innerWidth = 0 } = {}) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
  };
  const store = new Map();
  const winListeners = new Map();
  const doc = {
    hidden: false,
    activeElement: null,
    documentElement: new MiniNode('html'),
    body: new MiniNode('body'),
    createElement(tag) { return new MiniNode(tag, doc); },
    createDocumentFragment() { return new MiniNode('#FRAGMENT', doc); },
    getElementById() { return null; },
    querySelector() { return null; },
  };
  const win = {
    innerWidth,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  const storage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
  };
  globalThis.Event = class Event {
    constructor(type) { this.type = type; }
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.localStorage = prev.localStorage;
    globalThis.CustomEvent = prev.CustomEvent;
    globalThis.Event = prev.Event;
  });
  return { doc, win, storage, store };
}

// ============================================================================
// 1. src/watchlist.js: fetchWatchlistQuote, searchWatchlistSymbols, sort, poll
// ============================================================================

test('T14-W1: fetchWatchlistQuote uses engine getBars contract and computes price & changePct', async () => {
  const calls = [];
  const ac = new AbortController();
  const client = {
    async getBars(params, opts) {
      calls.push({ params, opts });
      return {
        bars: [
          { time: 1700000000, open: 95, close: 100 },
          { time: 1700086400, open: 100, close: 105 },
        ],
      };
    },
  };
  const now = 1700100000000;
  const quote = await fetchWatchlistQuote(client, 'crypto', 'BTCUSDT', { signal: ac.signal, now });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.market, 'crypto');
  assert.equal(calls[0].params.symbol, 'BTCUSDT');
  assert.equal(calls[0].params.interval, 'D');
  assert.equal(calls[0].params.to, Math.floor(now / 1000));
  assert.equal(calls[0].params.from, Math.floor(now / 1000) - 20 * 86400);
  assert.equal(calls[0].opts.signal, ac.signal);
  assert.deepEqual(quote, { price: 105, changePct: 5 });

  // Single-bar fallback uses latest.open as base
  const single = await fetchWatchlistQuote(
    { async getBars() { return [{ open: 200, close: 190 }]; } },
    'us',
    'AAPL',
  );
  assert.deepEqual(single, { price: 190, changePct: -5 });

  // Empty or non-positive close returns null
  assert.equal(await fetchWatchlistQuote({ async getBars() { return { bars: [] }; } }, 'kr', '005930'), null);
  assert.equal(await fetchWatchlistQuote({ async getBars() { return { bars: [{ close: 0 }] }; } }, 'kr', '005930'), null);
});

test('T14-W2: searchWatchlistSymbols uses engine search contract, strips venue suffix, validates & caps at 20', async () => {
  const calls = [];
  const ac = new AbortController();
  const manyItems = Array.from({ length: 25 }, (_, i) => ({
    market: 'crypto',
    symbol: `SYM${i}USDT`,
    name: `코인${i} · Binance`,
  }));
  manyItems.unshift(
    { exchange: 'kr', symbol: '005930', name: '삼성전자 · KRX' },
    { exchange: 'invalid-ex', symbol: 'FOO', name: 'Bad' },
    { exchange: 'kr', symbol: 'BAD_SYM', name: 'Bad format' },
  );
  const client = {
    async search(params, opts) {
      calls.push({ params, opts });
      return { items: manyItems };
    },
  };
  const results = await searchWatchlistSymbols(client, '삼성', { signal: ac.signal, market: 'kr' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, { market: 'kr', q: '삼성' });
  assert.equal(calls[0].opts.signal, ac.signal);
  assert.equal(results.length, 20);
  assert.deepEqual(results[0], { exchange: 'kr', symbol: '005930', name: '삼성전자' });
  assert.deepEqual(results[1], { exchange: 'crypto', symbol: 'SYM0USDT', name: '코인0' });
});

test('T14-W3: mountWatchlist sorting cycles first->second->manual, persists sort, reorders rows on quote arrival, and Alt+Arrow/drag resets to manual', async t => {
  const { doc, storage } = installFakeEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' },
    { exchange: 'crypto', symbol: 'ETHUSDT', name: '이더리움' },
    { exchange: 'crypto', symbol: 'SOLUSDT', name: '솔라나' },
  ]));
  const quotes = {
    BTCUSDT: { price: 100, changePct: 2.0 },
    ETHUSDT: { price: 300, changePct: -1.5 },
    SOLUSDT: null,
  };
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, {
    getQuote: async (_ex, sym) => quotes[sym] ?? null,
  });
  await new Promise(r => setTimeout(r, 20));

  const rowKeys = () => host.querySelectorAll('li[data-key]').map(li => li.dataset.key);
  assert.deepEqual(rowKeys(), ['crypto/BTCUSDT', 'crypto/ETHUSDT', 'crypto/SOLUSDT']);

  // Click price sort: first click = desc (ETH 300, BTC 100, SOL null last)
  const priceSortBtn = host.querySelector('.watchlist-sort[data-sort="price"]');
  const sortBar = host.querySelector('.watchlist-sortbar');
  sortBar.dispatchEvent({ type: 'click', target: priceSortBtn });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(rowKeys(), ['crypto/ETHUSDT', 'crypto/BTCUSDT', 'crypto/SOLUSDT']);
  assert.equal(priceSortBtn.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(JSON.parse(storage.getItem(WATCH_SORT_KEY)), { key: 'price', dir: 'desc' });

  // Second click = asc (BTC 100, ETH 300, SOL null still last)
  sortBar.dispatchEvent({ type: 'click', target: priceSortBtn });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(rowKeys(), ['crypto/BTCUSDT', 'crypto/ETHUSDT', 'crypto/SOLUSDT']);
  assert.deepEqual(JSON.parse(storage.getItem(WATCH_SORT_KEY)), { key: 'price', dir: 'asc' });

  // When SOL quote arrives as 50 (lowest), refresh reorders rows in place
  quotes.SOLUSDT = { price: 50, changePct: 10.0 };
  await wl.refresh();
  assert.deepEqual(rowKeys(), ['crypto/SOLUSDT', 'crypto/BTCUSDT', 'crypto/ETHUSDT']);

  // Alt+ArrowDown on first row moves it down and switches sort back to manual
  const list = host.querySelector('.watchlist-items');
  const firstRow = list.querySelectorAll('li[data-key]')[0];
  list.dispatchEvent({
    type: 'keydown',
    key: 'ArrowDown',
    altKey: true,
    target: firstRow.querySelector('.watchlist-select'),
  });
  assert.deepEqual(rowKeys(), ['crypto/BTCUSDT', 'crypto/SOLUSDT', 'crypto/ETHUSDT']);
  assert.deepEqual(JSON.parse(storage.getItem(WATCH_SORT_KEY)), { key: 'manual', dir: 'asc' });

  // Drag and drop third row onto first row
  const rowsBeforeDrop = list.querySelectorAll('li[data-key]');
  list.dispatchEvent({ type: 'dragstart', target: rowsBeforeDrop[2], dataTransfer: { setData() {} } });
  list.dispatchEvent({ type: 'dragover', target: rowsBeforeDrop[0] });
  list.dispatchEvent({ type: 'drop', target: rowsBeforeDrop[0] });
  list.dispatchEvent({ type: 'dragend', target: rowsBeforeDrop[2] });
  assert.deepEqual(rowKeys(), ['crypto/ETHUSDT', 'crypto/BTCUSDT', 'crypto/SOLUSDT']);

  wl.destroy();
});

test('T14-W4: mountWatchlist polling refreshes while visible, pauses when document.hidden, and stops on setVisible(false)/destroy', async t => {
  const { doc, storage } = installFakeEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' },
  ]));
  let quoteCalls = 0;
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, {
    pollIntervalMs: 25,
    getQuote: async () => {
      quoteCalls += 1;
      return { price: 50000 + quoteCalls, changePct: 1.2 };
    },
  });
  await new Promise(r => setTimeout(r, 15));
  const initialCalls = quoteCalls;
  assert.ok(initialCalls >= 1);

  // Start polling
  wl.setVisible(true);
  await new Promise(r => setTimeout(r, 75));
  const afterVisibleCalls = quoteCalls;
  assert.ok(afterVisibleCalls > initialCalls, `expected polling calls > ${initialCalls}, got ${afterVisibleCalls}`);

  // When document.hidden is true, polling skips refresh
  doc.hidden = true;
  const callsWhileHiddenStart = quoteCalls;
  await new Promise(r => setTimeout(r, 70));
  assert.equal(quoteCalls, callsWhileHiddenStart);

  // Stop polling via setVisible(false)
  doc.hidden = false;
  wl.setVisible(false);
  const callsAfterHide = quoteCalls;
  await new Promise(r => setTimeout(r, 70));
  assert.equal(quoteCalls, callsAfterHide);

  wl.destroy();
});

// ============================================================================
// 2. src/main.js: isDockNavigationKey & symbol.broadcast sync
// ============================================================================

test('T14-M1: src/main.js isDockNavigationKey protects dock navigation keys without blocking ctrl/meta or chart keys', () => {
  const mainSrc = readFileSync(join(ROOT, 'src/main.js'), 'utf8');
  const match = mainSrc.match(/function isDockNavigationKey\(event\)\s*\{[\s\S]*?\n\}/);
  assert.ok(match, 'isDockNavigationKey must exist in src/main.js');
  const isDockNavigationKey = new Function(`return (${match[0]});`)();

  const makeTarget = matched => ({ closest: sel => (matched ? { sel } : null) });
  const navKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete', 'Backspace'];
  for (const key of navKeys) {
    assert.equal(isDockNavigationKey({ key, target: makeTarget(true) }), true, `${key} inside dock`);
    assert.equal(isDockNavigationKey({ key, altKey: true, target: makeTarget(true) }), true, `Alt+${key} inside dock`);
    assert.equal(isDockNavigationKey({ key, ctrlKey: true, target: makeTarget(true) }), false, `Ctrl+${key} bypasses`);
    assert.equal(isDockNavigationKey({ key, metaKey: true, target: makeTarget(true) }), false, `Meta+${key} bypasses`);
    assert.equal(isDockNavigationKey({ key, target: makeTarget(false) }), false, `${key} outside dock`);
  }
  assert.equal(isDockNavigationKey({ key: 'Escape', target: makeTarget(true) }), false);
  assert.equal(isDockNavigationKey({ key: 'a', target: makeTarget(true) }), false);
  assert.equal(isDockNavigationKey({ key: 'ArrowDown', target: null }), false);
});

test('T14-M2: src/main.js broadcasts main chart symbol changes to detached windows without echo loop', () => {
  const mainSrc = readFileSync(join(ROOT, 'src/main.js'), 'utf8');
  assert.match(mainSrc, /callApp\('symbol\.broadcast'/);
  assert.match(mainSrc, /lastSyncedInstrument/);
  assert.match(mainSrc, /widget\.exchange\?\.\(\) === nextExchange && widget\.symbol\?\.\(\) === nextSymbol/);
});

// ============================================================================
// 3. src/panel-manager.js: double-click reset, lostpointercapture, narrow drag
// ============================================================================

function makePanelManagerRig(t, { shellWidth = 0, innerWidth = 0 } = {}) {
  const { doc, win } = installFakeEnv(t, { innerWidth });
  const shell = doc.createElement('div');
  shell.clientWidth = shellWidth;
  const rightDock = doc.createElement('aside');
  const bottomDock = doc.createElement('section');
  const rightResizer = doc.createElement('div');
  const bottomResizer = doc.createElement('div');
  const rightToggle = doc.createElement('button');
  const bottomToggle = doc.createElement('button');
  shell.append(rightDock, rightResizer);
  const stateChanges = [];
  const manager = createPanelManager({
    rightDock,
    bottomDock,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    onStateChange: s => stateChanges.push(s),
  });
  t.after(() => manager.destroy());
  return { doc, win, shell, rightDock, bottomDock, rightResizer, bottomResizer, manager, stateChanges };
}

test('T14-P1: resizer double-click resets dock size and lostpointercapture ends drag while keeping listenerCount fixed at 5', t => {
  const { doc, rightResizer, bottomResizer, manager, stateChanges } = makePanelManagerRig(t);

  assert.equal(rightResizer.listenerCount(), 5);
  assert.equal(bottomResizer.listenerCount(), 5);

  manager.applyState({ rightWidth: 480, bottomOpen: true, bottomHeight: 360 }, { silent: true });
  assert.equal(manager.getState().rightWidth, 480);
  assert.equal(manager.getState().bottomHeight, 360);

  // Double-click via pointerdown detail: 2 resets right width to 340
  stateChanges.length = 0;
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, detail: 2, pointerId: 1, clientX: 500, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 340);
  assert.equal(rightResizer.dataset.dragging, undefined);
  assert.equal(stateChanges.length, 1);
  // Immediately following dblclick is deduplicated (does not fire second state change)
  rightResizer.dispatchEvent({ type: 'dblclick' });
  assert.equal(stateChanges.length, 1);

  // Direct ondblclick resets bottom height to 220
  bottomResizer.dispatchEvent({ type: 'dblclick' });
  assert.equal(manager.getState().bottomHeight, 220);

  // Start drag on rightResizer and terminate via lostpointercapture
  stateChanges.length = 0;
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, detail: 1, pointerId: 7, clientX: 600, clientY: 100 });
  assert.equal(rightResizer.dataset.dragging, 'true');
  assert.equal(doc.body.classList.contains('is-resizing-dock'), true);
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 550, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 390);

  rightResizer.dispatchEvent({ type: 'lostpointercapture', pointerId: 7 });
  assert.equal(rightResizer.dataset.dragging, undefined);
  assert.equal(doc.body.classList.contains('is-resizing-dock'), false);
  assert.equal(stateChanges.length, 1);
  // Listener count returns to 5 after lostpointercapture
  assert.equal(rightResizer.listenerCount(), 5);

  // Subsequent pointermove after lostpointercapture does nothing
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 7, clientX: 400, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 390);
});

test('T14-P2: narrow window clamps rightWidth to effective cap so dragging right has no dead zone', t => {
  const { win, shell, rightDock, rightResizer, manager } = makePanelManagerRig(t, { shellWidth: 800, innerWidth: 800 });
  // 800px <= 900px -> 44vw = 352px
  assert.equal(rightResizer.getAttribute('aria-valuemax'), '352');

  // Dragging far left clamps at 352 (not 560)
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, detail: 1, pointerId: 1, clientX: 460, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 100, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 352);

  // Dragging right by 20px immediately shrinks from 352 -> 332 (zero dead zone!)
  rightDock.offsetWidth = 352;
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, detail: 1, pointerId: 2, clientX: 448, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 468, clientY: 100 });
  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 2, clientX: 468, clientY: 100 });
  assert.equal(manager.getState().rightWidth, 332);

  // Wide window -> shrink via resize clamps rightWidth automatically
  shell.clientWidth = 1440;
  win.innerWidth = 1440;
  win.dispatchEvent({ type: 'resize' });
  manager.applyState({ rightWidth: 500 }, { silent: true });
  assert.equal(manager.getState().rightWidth, 500);

  shell.clientWidth = 960; // <= 1366 -> 42vw = 403px
  win.innerWidth = 960;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(manager.getState().rightWidth, 403);
  assert.equal(rightResizer.getAttribute('aria-valuemax'), '403');
});

// ============================================================================
// 4. src/screener.js: filter & sort persistence
// ============================================================================

test('T14-S1: mountScreener persists filters & sort to localStorage, restores on remount, resets filters, and survives corrupt JSON', async t => {
  const { doc, storage } = installFakeEnv(t);
  const origGetScreener = deskClient.getScreener;
  deskClient.getScreener = async () => ({
    asOf: 1700000000,
    rankedAt: '2026-12-01T00:00:00Z',
    total: 3,
    withinTop100: 3,
    next: null,
    items: [
      { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인', rank: 1, close: 100, rsi: 65, relativeVolume: 1.5, barTime: 1700000000, source: 'Binance' },
      { exchange: 'crypto', symbol: 'ETHUSDT', name: '이더리움', rank: 2, close: 200, rsi: 45, relativeVolume: 2.5, barTime: 1700000000, source: 'Binance' },
      { exchange: 'crypto', symbol: 'SOLUSDT', name: '솔라나', rank: 3, close: 50, rsi: 80, relativeVolume: 3.0, barTime: 1700000000, source: 'Binance' },
    ],
  });
  t.after(() => { deskClient.getScreener = origGetScreener; });

  const panel1 = doc.createElement('aside');
  const s1 = mountScreener({ getMarket: () => 'crypto', container: panel1 });
  s1.setActive(true);
  await new Promise(r => setTimeout(r, 10));

  // Set filters + sort by rsi descending
  const rsiMin = panel1.querySelector('input[name="rsiMin"]');
  const rsiMax = panel1.querySelector('input[name="rsiMax"]');
  const volMin = panel1.querySelector('input[name="volumeMin"]');
  const search = panel1.querySelector('[data-search]');
  rsiMin.value = '50';
  rsiMin.dispatchEvent({ type: 'input' });
  rsiMax.value = '85';
  rsiMax.dispatchEvent({ type: 'input' });
  volMin.value = '1.2';
  volMin.dispatchEvent({ type: 'input' });
  search.value = '솔';
  search.dispatchEvent({ type: 'input' });

  const rsiSortBtn = panel1.querySelector('.scan-sort[data-sort="rsi"]');
  panel1.querySelector('thead').dispatchEvent({ type: 'click', target: rsiSortBtn });

  const persisted = JSON.parse(storage.getItem(SCREENER_PREFS_KEY));
  assert.deepEqual(persisted, {
    rsiMin: '50',
    rsiMax: '85',
    volumeMin: '1.2',
    search: '솔',
    sortKey: 'rsi',
    sortDir: 'desc',
  });
  assert.equal(panel1.querySelector('tbody').querySelectorAll('tr[data-key]').length, 1);
  assert.equal(panel1.querySelector('tbody').querySelector('tr[data-key]').dataset.key, 'crypto/SOLUSDT');
  s1.destroy();

  // Remount restores persisted filters & sort
  const panel2 = doc.createElement('aside');
  const s2 = mountScreener({ getMarket: () => 'crypto', container: panel2 });
  assert.equal(panel2.querySelector('input[name="rsiMin"]').value, '50');
  assert.equal(panel2.querySelector('input[name="rsiMax"]').value, '85');
  assert.equal(panel2.querySelector('input[name="volumeMin"]').value, '1.2');
  assert.equal(panel2.querySelector('[data-search]').value, '솔');
  assert.equal(panel2.querySelector('.scan-sort[data-sort="rsi"]').closest('th').getAttribute('aria-sort'), 'descending');
  assert.equal(panel2.querySelector('[data-reset-filters]').disabled, false);

  s2.setActive(true);
  await new Promise(r => setTimeout(r, 10));
  assert.equal(panel2.querySelector('tbody').querySelectorAll('tr[data-key]').length, 1);

  // Reset filters clears inputs & persisted filters, while preserving sortKey/sortDir
  panel2.querySelector('[data-reset-filters]').dispatchEvent({ type: 'click' });
  const afterReset = JSON.parse(storage.getItem(SCREENER_PREFS_KEY));
  assert.deepEqual(afterReset, {
    rsiMin: '',
    rsiMax: '',
    volumeMin: '',
    search: '',
    sortKey: 'rsi',
    sortDir: 'desc',
  });
  const keysAfterReset = panel2.querySelector('tbody').querySelectorAll('tr[data-key]').map(tr => tr.dataset.key);
  assert.deepEqual(keysAfterReset, ['crypto/SOLUSDT', 'crypto/BTCUSDT', 'crypto/ETHUSDT']);
  s2.destroy();

  // Corrupt JSON in localStorage is handled safely
  storage.setItem(SCREENER_PREFS_KEY, '{bad-json');
  const panel3 = doc.createElement('aside');
  const s3 = mountScreener({ getMarket: () => 'crypto', container: panel3 });
  assert.equal(panel3.querySelector('input[name="rsiMin"]').value, '');
  assert.equal(panel3.querySelector('[data-reset-filters]').disabled, true);
  s3.destroy();
});
