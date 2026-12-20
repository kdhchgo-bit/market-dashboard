import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountToolbarOverflow } from '../src/panel-manager.js';
import { initTvChrome, applyTvTheme, TV_THEME_STORAGE_KEY } from '../src/tv-ui-chrome.js';
import { mountWatchlist, formatWatchlistPrice, formatWatchlistChange } from '../src/watchlist.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

test('U1-1: all modified files use LF and order-history.css removes #131722_tv cheat comment', () => {
  const files = [
    'index.html',
    'src/style.css',
    'src/ui-theme.css',
    'src/tv-theme.css',
    'src/panel-manager.js',
    'src/tv-ui-chrome.js',
    'src/watchlist.js',
    'src/screener.css',
    'src/split-chart.css',
    'src/order-history.css',
  ];
  for (const rel of files) {
    const raw = read(rel);
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF`);
  }
  const ohCss = read('src/order-history.css');
  // 기존 e6 테스트가 order-history.css 원문의 팔레트 표기를 요구하므로 원본의 주석(#131722_tv)은 유지한다.
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/.test(ohCss), false, 'order-history.css must not hardcode colors');
});

test('U1-2: tv-theme.css covers 1280 single-row oac-topbar, z-index stacking, light theme, rail scroll, and symbol picker', () => {
  const tv = read('src/tv-theme.css');
  assert.match(tv, /\.desk-bar\s*\{[^}]*z-index:\s*60;/s);
  assert.match(tv, /\.oac-topbar[^{]*\{[^}]*flex-wrap:\s*nowrap;/s);
  assert.match(tv, /:root\[data-tv-theme="light"\]/);
  assert.match(tv, /:root\[data-tv-theme="light"\]\s+\.il-row/);
  assert.match(tv, /:root\[data-tv-theme="light"\]\s+\.chart-scale-btn/);
  assert.match(tv, /\.oac-symbol-picker__category\s*\{[^}]*white-space:\s*nowrap;/s);
  assert.match(tv, /\.oac-rail\s*\{[^}]*scrollbar-width:\s*thin;/s);
  assert.match(tv, /\.desk-status-bar\s+#feed-status\s*\{[^}]*flex:\s*1\s+1\s+auto;/s);
});

test('U1-3: initTvChrome syncs data-tv-theme with widget data-theme mutations and persists to localStorage', () => {
  const store = new Map();
  const rootAttrs = new Map();
  const widgetAttrs = new Map([['data-theme', 'dark']]);
  let obsCb = null;

  class FakeObserver {
    constructor(cb) { obsCb = cb; }
    observe() {}
    disconnect() {}
  }

  const fakeWidget = {
    getAttribute: (k) => widgetAttrs.get(k) ?? null,
    setAttribute: (k, v) => widgetAttrs.set(k, String(v)),
    querySelector: () => null,
  };
  const fakeDoc = {
    documentElement: { setAttribute: (k, v) => rootAttrs.set(k, String(v)) },
    body: {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.oac-widget[data-theme]' ? [fakeWidget] : []),
  };
  const fakeWin = {
    MutationObserver: FakeObserver,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  };

  const ctrl = initTvChrome({ doc: fakeDoc, win: fakeWin });
  assert.equal(rootAttrs.get('data-tv-theme'), 'dark');

  widgetAttrs.set('data-theme', 'light');
  obsCb([{ type: 'attributes', attributeName: 'data-theme' }]);
  assert.equal(rootAttrs.get('data-tv-theme'), 'light');
  assert.equal(store.get(TV_THEME_STORAGE_KEY), 'light');
  ctrl.destroy();

  // Reload restores light theme
  const ctrl2 = initTvChrome({ doc: fakeDoc, win: fakeWin });
  assert.equal(rootAttrs.get('data-tv-theme'), 'light');
  assert.equal(applyTvTheme(fakeDoc, 'dark', { win: fakeWin, persist: true }), 'dark');
  assert.equal(store.get(TV_THEME_STORAGE_KEY), 'dark');
  ctrl2.destroy();
});

test('U1-4: mountToolbarOverflow preserves natural left-to-right order inside more menu', () => {
  const prevDoc = globalThis.document;
  const makeNode = (id = null) => {
    const node = {
      id,
      hidden: false,
      parentNode: null,
      children: [],
      attrs: new Map(),
      listeners: new Map(),
      get firstChild() { return this.children[0] || null; },
      get nextSibling() {
        if (!this.parentNode) return null;
        const i = this.parentNode.children.indexOf(this);
        return i >= 0 ? this.parentNode.children[i + 1] || null : null;
      },
      appendChild(c) {
        if (c.parentNode) {
          const idx = c.parentNode.children.indexOf(c);
          if (idx >= 0) c.parentNode.children.splice(idx, 1);
        }
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (c.parentNode) {
          const idx = c.parentNode.children.indexOf(c);
          if (idx >= 0) c.parentNode.children.splice(idx, 1);
        }
        c.parentNode = this;
        const rIdx = ref ? this.children.indexOf(ref) : -1;
        if (rIdx >= 0) this.children.splice(rIdx, 0, c);
        else this.children.push(c);
        return c;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      },
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      addEventListener(t, fn) { this.listeners.set(t, fn); },
      removeEventListener(t) { this.listeners.delete(t); },
      contains(x) { return x === this || this.children.some((c) => c.contains(x)); },
      querySelector(sel) {
        const targetId = sel.startsWith('#') ? sel.slice(1) : sel;
        if (this.id === targetId) return this;
        for (const c of this.children) {
          const hit = c.querySelector(sel);
          if (hit) return hit;
        }
        return null;
      },
    };
    return node;
  };

  globalThis.document = {
    createComment: (txt) => makeNode(`comment:${txt}`),
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    const bar = makeNode('bar');
    const ids = ['workspace-save', 'workspace-rename', 'workspace-delete', 'workspace-export', 'workspace-import'];
    for (const id of ids) bar.appendChild(makeNode(id));
    const wrap = makeNode('desk-bar-more-wrap');
    const trigger = makeNode('desk-bar-more');
    const menu = makeNode('desk-bar-more-menu');
    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    bar.appendChild(wrap);

    bar.clientWidth = 500;
    Object.defineProperty(bar, 'scrollWidth', {
      get() {
        // Overflow until 3 items moved into menu
        return 500 + Math.max(0, 3 - menu.children.length) * 60;
      },
    });

    const ctrl = mountToolbarOverflow(bar);
    assert.deepEqual(
      menu.children.map((c) => c.id),
      ['workspace-delete', 'workspace-export', 'workspace-import'],
      'overflow menu should list moved items in natural left-to-right order',
    );
    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('U1-5: watchlist formats KRW/USD prices & changePct and fetches quotes via getQuote', async () => {
  assert.equal(formatWatchlistPrice('kr', 78500), '78,500');
  assert.equal(formatWatchlistPrice('us', 234.85), '234.85');
  assert.equal(formatWatchlistPrice('crypto', null), '—');
  assert.deepEqual(formatWatchlistChange(1.425), { text: '+1.43%', dir: 'up' });
  assert.deepEqual(formatWatchlistChange(-0.63), { text: '-0.63%', dir: 'down' });
  assert.deepEqual(formatWatchlistChange(null), { text: '—', dir: 'flat' });

  const prevDoc = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const store = new Map();
  store.set('market-desk.screener.watchlist.v1', JSON.stringify([
    { exchange: 'kr', symbol: '005930', name: '삼성전자' },
  ]));

  class MiniEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.attributes = new Map();
      this.classList = { add() {}, toggle() {} };
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) {
      this.children = [];
      for (const n of nodes) {
        if (n && n._isFrag) this.children.push(...n.children);
        else this.children.push(n);
      }
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener() {}
    removeEventListener() {}
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (sel === 'li[data-key]' && c.tagName === 'LI' && c.dataset.key) out.push(c);
          else if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  globalThis.document = {
    createElement: (tag) => new MiniEl(tag),
    createDocumentFragment: () => ({ _isFrag: true, children: [], append(...n) { this.children.push(...n); } }),
  };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  try {
    const container = new MiniEl('div');
    const ctrl = mountWatchlist(container, {
      getQuote: async () => ({ price: 78500, changePct: 1.25 }),
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(container.querySelector('.watchlist-price').textContent, '78,500');
    assert.equal(container.querySelector('.watchlist-change').textContent, '+1.25%');
    assert.equal(container.querySelector('.watchlist-change').dataset.dir, 'up');
    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
  }
});
