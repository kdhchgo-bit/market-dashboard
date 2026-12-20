import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountWatchlist } from '../src/watchlist.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WATCH_KEY = 'market-desk.screener.watchlist.v1';

function toDatasetKey(attr) {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createFakeDom() {
  class MiniNode {
    constructor(tag = 'div', ownerDocument = null) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.draggable = false;
      this.value = '';
      this.type = '';
      this.title = '';
      this._text = '';
      this._classes = new Set();
      this._listeners = new Map();
      this.classList = {
        add: (...cs) => cs.forEach(c => c && this._classes.add(c)),
        remove: (...cs) => cs.forEach(c => this._classes.delete(c)),
        contains: c => this._classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (next) this._classes.add(c);
          else this._classes.delete(c);
          return next;
        },
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = String(v ?? '');
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === 'class') this.className = str;
      else if (k === 'type') this.type = str;
      else if (k === 'title') this.title = str;
      else if (k === 'disabled') this.disabled = true;
      else if (k === 'hidden') this.hidden = true;
      else if (k.startsWith('data-')) this.dataset[toDatasetKey(k)] = str;
    }
    getAttribute(k) {
      if (this.attributes.has(k)) return this.attributes.get(k);
      if (k.startsWith('data-')) {
        const key = toDatasetKey(k);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'disabled') this.disabled = false;
      if (k === 'hidden') this.hidden = false;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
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
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains(target));
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    listenerCount(type) {
      return this._listeners.get(type)?.size ?? 0;
    }
    dispatchEvent(ev) {
      const evt = typeof ev === 'string' ? { type: ev } : { ...ev };
      evt.target ??= this;
      evt.preventDefault ??= () => { evt.defaultPrevented = true; };
      let cur = this;
      while (cur) {
        for (const fn of [...(cur._listeners.get(evt.type) ?? [])]) fn.call(cur, evt);
        cur = cur.parentNode;
      }
      return !evt.defaultPrevented;
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
    matches(selector) {
      const matchPart = (el, part) => {
        let rest = part.trim();
        const tag = /^([a-zA-Z0-9_-]+)/.exec(rest);
        if (tag) {
          if (el.tagName !== tag[1].toUpperCase()) return false;
          rest = rest.slice(tag[1].length);
        }
        while (rest.length > 0) {
          if (rest[0] === '.') {
            const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
            if (!m || !el.classList.contains(m[1])) return false;
            rest = rest.slice(m[0].length);
          } else if (rest[0] === '[') {
            const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
            if (!m) return false;
            const [, attr, expected] = m;
            const actual = el.getAttribute(attr);
            if (actual === null) return false;
            if (expected !== undefined && actual !== expected) return false;
            rest = rest.slice(m[0].length);
          } else {
            return false;
          }
        }
        return true;
      };
      return selector.split(',').some(group => {
        const parts = group.trim().split(/\s+/).filter(Boolean);
        if (!parts.length || !matchPart(this, parts[parts.length - 1])) return false;
        let cur = this.parentNode;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !matchPart(cur, parts[i])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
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
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  const doc = {
    hidden: false,
    activeElement: null,
    createElement: tag => new MiniNode(tag, doc),
    createDocumentFragment: () => new MiniNode('#FRAGMENT', doc),
  };
  return doc;
}

function installEnv(t) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
  };
  const doc = createFakeDom();
  const store = new Map();
  const winListeners = new Map();
  const win = {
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
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail ?? null; }
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.localStorage = prev.localStorage;
    globalThis.CustomEvent = prev.CustomEvent;
  });
  return { doc, win, storage };
}

test('R12-c6-1: empty watchlist disables refresh with Korean reason and removing last item focuses search input', t => {
  const { doc, storage } = installEnv(t);
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, { getQuote: async () => null });
  t.after(() => wl.destroy());

  const refreshBtn = host.querySelector('.watchlist-refresh');
  assert.equal(refreshBtn.disabled, true);
  assert.match(refreshBtn.title, /등록된 관심종목이 없어/);

  // Add one item -> refresh button becomes enabled
  storage.setItem(WATCH_KEY, JSON.stringify([{ exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' }]));
  wl.refresh();
  assert.equal(refreshBtn.disabled, false);
  assert.equal(refreshBtn.title, '관심종목 시세 새로고침');

  // Remove the sole item -> focus moves to search input instead of getting lost
  host.querySelector('.watchlist-remove').click();
  assert.equal(refreshBtn.disabled, true);
  assert.equal(doc.activeElement, host.querySelector('.watchlist-search'));
});

test('R12-c6-2: missing quote displays explicit Korean "시세 없음" and stale quote keeps last price with reason', async t => {
  const { doc, storage } = installEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' },
    { exchange: 'kr', symbol: '005930', name: '삼성전자' },
  ]));

  let failBtc = false;
  let releasePending = null;
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, {
    getQuote: async (_ex, sym) => {
      if (sym === 'BTCUSDT') {
        if (releasePending) await releasePending;
        return failBtc ? null : { price: 90000, changePct: 2.5 };
      }
      return null;
    },
  });
  t.after(() => wl.destroy());

  await new Promise(r => setTimeout(r, 25));

  const krRow = host.querySelector('li[data-key="kr/005930"]');
  assert.equal(krRow.dataset.quote, 'error');
  assert.equal(krRow.querySelector('.watchlist-price').textContent, '—');
  assert.equal(krRow.querySelector('.watchlist-change').textContent, '시세 없음');
  assert.equal(krRow.querySelector('.watchlist-change').dataset.dir, 'none');
  assert.match(krRow.querySelector('.watchlist-quote').title, /새로고침/);

  const btcRow = host.querySelector('li[data-key="crypto/BTCUSDT"]');
  assert.equal(btcRow.dataset.quote, 'ok');
  assert.equal(btcRow.querySelector('.watchlist-price').textContent, '90,000.00');

  // Now fail BTC refresh while verifying aria-busy/loading state
  let resolveGate;
  releasePending = new Promise(r => { resolveGate = r; });
  failBtc = true;
  const refreshPromise = wl.refresh();
  const refreshBtn = host.querySelector('.watchlist-refresh');
  assert.equal(refreshBtn.getAttribute('aria-busy'), 'true');
  assert.equal(refreshBtn.dataset.loading, 'true');
  resolveGate();
  await refreshPromise;

  assert.equal(refreshBtn.getAttribute('aria-busy'), null);
  assert.equal(refreshBtn.dataset.loading, undefined);
  const btcRowAfter = host.querySelector('li[data-key="crypto/BTCUSDT"]');
  assert.equal(btcRowAfter.dataset.quote, 'error');
  assert.equal(btcRowAfter.querySelector('.watchlist-price').textContent, '90,000.00');
  assert.match(btcRowAfter.querySelector('.watchlist-quote').title, /마지막으로 받은 값/);
});

test('R12-c6-3: search results explain disabled items, support Arrow/Esc keyboard nav, and clean up listeners', async t => {
  const { doc, storage } = installEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'crypto', symbol: 'BTCUSDT', name: 'BTC/USDT' },
  ]));
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, {
    getQuote: async () => ({ price: 100, changePct: 0 }),
    searchSymbols: async () => [
      { exchange: 'crypto', symbol: 'BTCUSDT', name: 'BTC/USDT' },
      { exchange: 'crypto', symbol: 'ETHUSDT', name: 'ETH/USDT' },
    ],
  });

  const searchInput = host.querySelector('.watchlist-search');
  const searchResults = host.querySelector('.watchlist-search-results');
  searchInput.value = 'USDT';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await new Promise(r => setTimeout(r, 20));

  const addBtns = searchResults.querySelectorAll('.watchlist-search-add');
  assert.equal(addBtns.length, 2);
  assert.equal(addBtns[0].disabled, true);
  assert.match(addBtns[0].title, /이미 관심종목에 등록/);
  assert.equal(addBtns[1].disabled, false);
  assert.match(addBtns[1].title, /관심종목에 추가/);

  // ArrowDown from searchInput moves focus into results, ArrowDown moves to second button
  searchInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(doc.activeElement, addBtns[0]);
  addBtns[0].dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(doc.activeElement, addBtns[1]);

  // Escape inside search results clears results and returns focus to searchInput
  addBtns[1].dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(searchResults.hidden, true);
  assert.equal(searchInput.value, '');
  assert.equal(doc.activeElement, searchInput);

  assert.equal(searchResults.listenerCount('keydown'), 1);
  wl.destroy();
  assert.equal(searchResults.listenerCount('keydown'), 0);
});

test('R12-c6-4: sort buttons show next-action Korean tooltips and drag-and-drop toggles visual classes', t => {
  const { doc, storage } = installEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' },
    { exchange: 'crypto', symbol: 'ETHUSDT', name: '이더리움' },
  ]));
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, { getQuote: async () => ({ price: 100, changePct: 1 }) });
  t.after(() => wl.destroy());

  const nameSortBtn = host.querySelector('.watchlist-sort[data-sort="name"]');
  const sortBar = host.querySelector('.watchlist-sortbar');
  assert.match(nameSortBtn.title, /오름차순 정렬/);

  sortBar.dispatchEvent({ type: 'click', target: nameSortBtn });
  assert.equal(nameSortBtn.dataset.dir, 'asc');
  assert.match(nameSortBtn.title, /내림차순으로 전환/);

  sortBar.dispatchEvent({ type: 'click', target: nameSortBtn });
  assert.equal(nameSortBtn.dataset.dir, 'desc');
  assert.match(nameSortBtn.title, /직접 정한 순서로 복원/);

  const list = host.querySelector('.watchlist-items');
  const rows = list.querySelectorAll('li[data-key]');
  list.dispatchEvent({ type: 'dragstart', target: rows[0], dataTransfer: { setData() {} } });
  assert.equal(rows[0].classList.contains('is-dragging'), true);
  list.dispatchEvent({ type: 'dragover', target: rows[1] });
  assert.equal(rows[1].classList.contains('is-drag-over'), true);
  list.dispatchEvent({ type: 'dragend', target: rows[0] });
  assert.equal(rows[0].classList.contains('is-dragging'), false);
  assert.equal(rows[1].classList.contains('is-drag-over'), false);
});

test('R12-c6-5: watchlist.js and tv-theme.css use LF and R12-c6 CSS block uses theme variables only', () => {
  const js = readFileSync(join(ROOT, 'src/watchlist.js'), 'utf8');
  const css = readFileSync(join(ROOT, 'src/tv-theme.css'), 'utf8');
  assert.equal(js.includes('\r\n'), false, 'src/watchlist.js must use LF');
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must use LF');

  const blockMatch = css.match(/\/\* R12-c6 시작 \*\/([\s\S]*?)\/\* R12-c6 끝 \*\//);
  assert.ok(blockMatch, 'tv-theme.css must contain R12-c6 block');
  const block = blockMatch[1];
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block), false, 'R12-c6 CSS block must use CSS variables only');
  assert.match(block, /\.watchlist-row\.is-active/);
  assert.match(block, /:root\[data-tv-theme="light"\]\s+\.watchlist-row/);
  assert.match(block, /\.watchlist-change\[data-dir="none"\]/);
  assert.match(block, /:focus-visible/);
});
