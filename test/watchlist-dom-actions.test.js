import test from 'node:test';
import assert from 'node:assert/strict';
import { mountWatchlist } from '../src/watchlist.js';

const WATCH_KEY = 'market-desk.screener.watchlist.v1';

function toDatasetKey(attr) {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimple(el, part) {
  let rest = part.trim();
  if (!rest) return false;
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
      let has = el.hasAttribute(attr);
      let actual = el.getAttribute(attr);
      if (!has && attr.startsWith('data-')) {
        const dsKey = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, dsKey)) {
          has = true;
          actual = String(el.dataset[dsKey]);
        }
      }
      if (!has) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  return selector.split(',').some(group => {
    const parts = group.trim().split(/\s+/);
    let cur = el;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (!cur) return false;
      if (i === parts.length - 1) {
        if (!matchesSimple(cur, parts[i])) return false;
        cur = cur.parentNode;
      } else {
        while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
    }
    return true;
  });
}

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }
    remove(...tokens) {
      for (const token of tokens) this._set.delete(token);
    }
    contains(token) {
      return this._set.has(token);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new FakeClassList();
      this.hidden = false;
      this.type = '';
      this.title = '';
      this._text = '';
      this._listeners = new Map();
    }

    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._sync(val);
    }

    get textContent() {
      if (this.nodeType === 3 || this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
      this._text = String(val ?? '');
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.className = str;
      else if (name === 'type') this.type = str;
      else if (name === 'title') this.title = str;
      else if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
    }

    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }

    hasAttribute(name) {
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) return Object.hasOwn(this.dataset, toDatasetKey(name));
      return false;
    }

    appendChild(node) {
      if (!node) return node;
      if (node.nodeType === 11) {
        const moved = [...node.children];
        node.children.length = 0;
        for (const child of moved) this.appendChild(child);
        return node;
      }
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }

    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx === -1) return node;
      this.children.splice(idx, 1);
      node.parentNode = null;
      return node;
    }

    append(...nodes) {
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        this.appendChild(node);
      }
    }

    replaceChildren(...nodes) {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
      this._text = '';
      this.append(...nodes);
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    _listenerCount(type) {
      return this._listeners.get(type)?.size ?? 0;
    }

    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      if (!evt.target) evt.target = this;
      let cur = this;
      while (cur) {
        const set = cur._listeners.get(evt.type);
        if (set) {
          for (const fn of [...set]) fn.call(cur, evt);
        }
        cur = cur.parentNode;
      }
      return true;
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.nodeType === 1) {
            if (matchesSelector(child, selector)) out.push(child);
            walk(child);
          }
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
  }

  const document = {
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, document, 1);
    },
    createDocumentFragment() {
      return new FakeElement('#fragment', document, 11);
    },
    createTextNode(text) {
      const node = new FakeElement('#text', document, 3);
      node._text = String(text ?? '');
      return node;
    },
  };

  return document;
}

function createFakeLocalStorage() {
  const store = new Map();
  let getCalls = 0;
  let setCalls = 0;
  let getHook = null;
  let setHook = null;

  return {
    getItem(key) {
      getCalls += 1;
      if (getHook) return getHook(key, store);
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      setCalls += 1;
      if (setHook) {
        setHook(key, value, store);
        return;
      }
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    _setGetHook(fn) {
      getHook = fn;
    },
    _setSetHook(fn) {
      setHook = fn;
    },
    _stats() {
      return { getCalls, setCalls };
    },
  };
}

function createFakeWindow() {
  const listeners = new Map();
  const dispatched = [];

  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      dispatched.push(event);
      const set = listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn.call(this, event);
      }
      return true;
    },
    _listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    _dispatched() {
      return dispatched;
    },
  };
}

function setupEnv({ withWindow = true } = {}) {
  const prev = {
    hasDocument: Object.hasOwn(globalThis, 'document'),
    document: globalThis.document,
    hasLocalStorage: Object.hasOwn(globalThis, 'localStorage'),
    localStorage: globalThis.localStorage,
    hasWindow: Object.hasOwn(globalThis, 'window'),
    window: globalThis.window,
    hasCustomEvent: Object.hasOwn(globalThis, 'CustomEvent'),
    CustomEvent: globalThis.CustomEvent,
  };

  const document = createFakeDom();
  const localStorage = createFakeLocalStorage();
  const window = withWindow ? createFakeWindow() : null;

  globalThis.document = document;
  globalThis.localStorage = localStorage;
  if (withWindow) {
    globalThis.window = window;
  } else {
    delete globalThis.window;
  }
  if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail ?? null;
      }
    };
  }

  return {
    document,
    localStorage,
    window,
    cleanup() {
      if (prev.hasDocument) globalThis.document = prev.document;
      else delete globalThis.document;

      if (prev.hasLocalStorage) globalThis.localStorage = prev.localStorage;
      else delete globalThis.localStorage;

      if (prev.hasWindow) globalThis.window = prev.window;
      else delete globalThis.window;

      if (prev.hasCustomEvent) globalThis.CustomEvent = prev.CustomEvent;
      else delete globalThis.CustomEvent;
    },
  };
}

test('mountWatchlist handles falsy containers without touching DOM or storage', () => {
  for (const container of [null, undefined]) {
    const handle = mountWatchlist(container);
    assert.equal(typeof handle.refresh, 'function');
    assert.equal(typeof handle.destroy, 'function');
    handle.refresh();
    handle.destroy();
  }
});

test('mountWatchlist renders panel structure, replaces stale children, and toggles empty state', () => {
  const env = setupEnv();
  try {
    const container = env.document.createElement('div');
    const stale = env.document.createElement('span');
    stale.textContent = 'stale-child';
    container.appendChild(stale);

    const handle = mountWatchlist(container);

    assert.equal(container.classList.contains('watchlist-panel'), true);
    assert.equal(container.children.length, 3);
    assert.equal(stale.parentNode, null);

    const head = container.querySelector('.watchlist-head');
    assert.ok(head);
    assert.equal(head.querySelector('strong').textContent, '관심종목');
    assert.equal(head.querySelector('.watchlist-count').textContent, '0개');

    const list = container.querySelector('ul.watchlist-items');
    assert.ok(list);
    assert.equal(list.hidden, true);
    assert.equal(list.querySelectorAll('li').length, 0);

    const empty = container.querySelector('p.watchlist-empty');
    assert.ok(empty);
    assert.equal(
      empty.textContent,
      '등록된 관심종목이 없습니다. 스크리너에서 ☆를 눌러 추가하세요.',
    );
    assert.equal(empty.hidden, false);

    handle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist renders all supported market formats, deduplicates keys, and filters invalid rows on read', () => {
  // Note: src/watchlist.js does not expose search or market-filter UI controls;
  // market/format filtering occurs during readWatchlist() validation.
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'kr', symbol: '000660_NX', name: 'SK하이닉스 NX' },
        { exchange: 'us', symbol: 'BRK.B', name: 'Berkshire Old' },
        { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Binance Futures BTC' },
        { exchange: 'spot', symbol: 'BTCUSDT', name: 'Binance Spot BTC' },
        { exchange: 'upbit', symbol: 'KRW-BTC', name: '업비트 비트코인' },
        // Duplicate exchange/symbol updates the earlier Map entry while preserving position
        { exchange: 'us', symbol: 'BRK.B', name: 'Berkshire Hathaway' },
        // Invalid exchange / prototype pollution keys / malformed symbols / non-string fields
        { exchange: '__proto__', symbol: 'ANY', name: 'Proto' },
        { exchange: 'constructor', symbol: 'ANY', name: 'Ctor' },
        { exchange: 'unknown', symbol: 'AAPL', name: 'Unknown' },
        { exchange: 'kr', symbol: '00593', name: 'TooShortKR' },
        { exchange: 'us', symbol: 'aapl', name: 'LowercaseUS' },
        { exchange: 'upbit', symbol: 'BTC', name: 'MissingDashUpbit' },
        { exchange: 'crypto', symbol: 'X', name: 'TooShortCrypto' },
        { exchange: 'us', symbol: 1234, name: 'NumericSymbol' },
        { exchange: 'us', symbol: 'MSFT', name: null },
        null,
        'bad-entry',
      ]),
    );

    const container = env.document.createElement('div');
    const handle = mountWatchlist(container);

    const rows = container.querySelectorAll('li.watchlist-row');
    assert.equal(rows.length, 6);
    assert.equal(container.querySelector('.watchlist-count').textContent, '6개');
    assert.equal(container.querySelector('.watchlist-items').hidden, false);
    assert.equal(container.querySelector('.watchlist-empty').hidden, true);

    assert.deepEqual(
      rows.map(r => r.dataset.key),
      [
        'kr/005930',
        'kr/000660_NX',
        'us/BRK.B',
        'crypto/BTCUSDT',
        'spot/BTCUSDT',
        'upbit/KRW-BTC',
      ],
    );

    const expected = [
      { name: '삼성전자', badge: '국내 주식', symbol: '005930' },
      { name: 'SK하이닉스 NX', badge: '국내 주식', symbol: '000660_NX' },
      { name: 'Berkshire Hathaway', badge: '미국 주식', symbol: 'BRK.B' },
      { name: 'Binance Futures BTC', badge: 'Binance USDⓈ-M', symbol: 'BTCUSDT' },
      { name: 'Binance Spot BTC', badge: 'Binance 현물', symbol: 'BTCUSDT' },
      { name: '업비트 비트코인', badge: '업비트', symbol: 'KRW-BTC' },
    ];

    rows.forEach((row, idx) => {
      const selectBtn = row.querySelector('button.watchlist-select');
      assert.ok(selectBtn);
      assert.equal(selectBtn.type, 'button');
      assert.equal(selectBtn.querySelector('.watchlist-name').textContent, expected[idx].name);
      assert.equal(
        selectBtn.querySelector('.watchlist-meta .watchlist-badge').textContent,
        expected[idx].badge,
      );
      assert.equal(
        selectBtn.querySelector('.watchlist-meta .watchlist-symbol').textContent,
        expected[idx].symbol,
      );

      const removeBtn = row.querySelector('button.watchlist-remove');
      assert.ok(removeBtn);
      assert.equal(removeBtn.type, 'button');
      assert.equal(removeBtn.textContent, '☆');
      assert.equal(removeBtn.title, `${expected[idx].name} 관심 해제`);
      assert.equal(removeBtn.getAttribute('aria-label'), `${expected[idx].name} 관심 해제`);
    });

    handle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist handles symbol selection callback and ignores non-action clicks', () => {
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'NVDA', name: 'NVIDIA' },
      ]),
    );

    const selected = [];
    const container = env.document.createElement('div');
    const handle = mountWatchlist(container, {
      selectSymbol: (exchange, symbol) => selected.push({ exchange, symbol }),
    });

    const statsBefore = env.localStorage._stats();

    // Direct click on .watchlist-select button
    container.querySelector('li[data-key="kr/005930"] .watchlist-select').click();
    // Click on nested .watchlist-badge / .watchlist-symbol / .watchlist-name inside .watchlist-select
    container.querySelector('li[data-key="us/NVDA"] .watchlist-badge').click();
    container.querySelector('li[data-key="us/NVDA"] .watchlist-symbol').click();
    container.querySelector('li[data-key="kr/005930"] .watchlist-name').click();

    assert.deepEqual(selected, [
      { exchange: 'kr', symbol: '005930' },
      { exchange: 'us', symbol: 'NVDA' },
      { exchange: 'us', symbol: 'NVDA' },
      { exchange: 'kr', symbol: '005930' },
    ]);

    // Click on <li> itself or <ul> list outside buttons does nothing
    container.querySelector('li[data-key="kr/005930"]').click();
    container.querySelector('.watchlist-items').click();

    // Stale/unrecognized data-key element does nothing
    const orphanLi = env.document.createElement('li');
    orphanLi.dataset.key = 'us/UNKNOWN';
    const orphanBtn = env.document.createElement('button');
    orphanBtn.className = 'watchlist-select';
    orphanLi.appendChild(orphanBtn);
    container.querySelector('.watchlist-items').appendChild(orphanLi);
    orphanBtn.click();

    assert.equal(selected.length, 4);
    assert.equal(env.localStorage._stats().setCalls, statsBefore.setCalls);
    assert.equal(env.window._dispatched().length, 0);

    handle.destroy();

    // Omitting selectSymbol option also remains safe on click
    const noCbContainer = env.document.createElement('div');
    const noCbHandle = mountWatchlist(noCbContainer);
    noCbContainer.querySelector('li[data-key="kr/005930"] .watchlist-select').click();
    noCbHandle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist adds symbols via storage + refresh/sync, removes items, persists storage, and restores focus', () => {
  const env = setupEnv();
  try {
    const container = env.document.createElement('div');
    const handle = mountWatchlist(container);
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');

    // External add persisted to localStorage + manual refresh()
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
        { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
      ]),
    );
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '3개');

    // Remove middle item (index 1) -> focuses next row now at index 1 (crypto/BTCUSDT)
    container.querySelector('li[data-key="us/AAPL"] .watchlist-remove').click();
    assert.deepEqual(JSON.parse(env.localStorage.getItem(WATCH_KEY)), [
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
      { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
    ]);
    assert.equal(
      env.document.activeElement,
      container.querySelector('li[data-key="crypto/BTCUSDT"] .watchlist-remove'),
    );
    assert.equal(env.window._dispatched().length, 1);
    assert.equal(env.window._dispatched()[0].type, 'desk:watchlist-changed');

    // Remove last item (index 1 of 2) -> focuses remaining previous item at index 0 (kr/005930)
    container.querySelector('li[data-key="crypto/BTCUSDT"] .watchlist-remove').click();
    assert.deepEqual(JSON.parse(env.localStorage.getItem(WATCH_KEY)), [
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    ]);
    assert.equal(
      env.document.activeElement,
      container.querySelector('li[data-key="kr/005930"] .watchlist-remove'),
    );

    // Remove sole remaining item -> transitions cleanly to empty state
    container.querySelector('li[data-key="kr/005930"] .watchlist-remove').click();
    assert.deepEqual(JSON.parse(env.localStorage.getItem(WATCH_KEY)), []);
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
    assert.equal(container.querySelector('.watchlist-items').hidden, true);
    assert.equal(container.querySelector('.watchlist-empty').hidden, false);
    assert.equal(env.window._dispatched().length, 3);

    handle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist handles storage read/write failures safely and calls onStatus on QuotaExceededError', () => {
  const env = setupEnv();
  try {
    // 1. Corrupt JSON & non-array JSON recover to empty list
    env.localStorage.setItem(WATCH_KEY, '{not-valid-json');
    const container = env.document.createElement('div');
    const statuses = [];
    const handle = mountWatchlist(container, {
      onStatus: msg => statuses.push(msg),
    });
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');

    env.localStorage.setItem(WATCH_KEY, JSON.stringify({ exchange: 'us', symbol: 'AAPL', name: 'Apple' }));
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');

    // 2. localStorage.getItem throwing recovers to empty list
    env.localStorage._setGetHook(() => {
      throw new Error('SecurityError');
    });
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');

    // 3. localStorage.setItem throwing during remove invokes onStatus and preserves DOM & storage
    env.localStorage._setGetHook(null);
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([{ exchange: 'us', symbol: 'AAPL', name: 'Apple' }]),
    );
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '1개');

    env.localStorage._setSetHook(() => {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    });

    container.querySelector('li[data-key="us/AAPL"] .watchlist-remove').click();

    assert.deepEqual(statuses, ['관심종목을 이 PC에 저장하지 못했습니다.']);
    assert.equal(container.querySelector('.watchlist-count').textContent, '1개');
    assert.ok(container.querySelector('li[data-key="us/AAPL"]'));
    assert.equal(env.window._dispatched().length, 0);

    handle.destroy();

    // 4. Write failure without onStatus callback does not throw
    const noStatusContainer = env.document.createElement('div');
    const noStatusHandle = mountWatchlist(noStatusContainer);
    noStatusContainer.querySelector('li[data-key="us/AAPL"] .watchlist-remove').click();
    assert.equal(noStatusContainer.querySelector('.watchlist-count').textContent, '1개');
    noStatusHandle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist syncs across instances via desk:watchlist-changed and storage hooks and works without window', () => {
  // Note: src/watchlist.js has no detach button hook (detach is managed by main.js/detached.js);
  // cross-panel synchronization uses desk:watchlist-changed and storage window events.
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
      ]),
    );

    const panelA = env.document.createElement('div');
    const panelB = env.document.createElement('div');
    const handleA = mountWatchlist(panelA);
    const handleB = mountWatchlist(panelB);

    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 2);
    assert.equal(env.window._listenerCount('storage'), 2);

    // Removing in A broadcasts desk:watchlist-changed and updates B
    panelA.querySelector('li[data-key="kr/005930"] .watchlist-remove').click();
    assert.deepEqual(
      panelB.querySelectorAll('li[data-key]').map(r => r.dataset.key),
      ['us/AAPL'],
    );

    // Unrelated storage key is ignored without reading localStorage
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
        { exchange: 'upbit', symbol: 'KRW-ETH', name: '이더리움' },
      ]),
    );
    const getCallsBefore = env.localStorage._stats().getCalls;
    env.window.dispatchEvent({ type: 'storage', key: 'other.key' });
    assert.equal(env.localStorage._stats().getCalls, getCallsBefore);
    assert.equal(panelA.querySelector('.watchlist-count').textContent, '1개');

    // Matching WATCH_KEY and empty/null storage keys trigger sync render
    env.window.dispatchEvent({ type: 'storage', key: WATCH_KEY });
    assert.equal(panelA.querySelector('.watchlist-count').textContent, '2개');
    assert.equal(panelB.querySelector('.watchlist-count').textContent, '2개');

    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([{ exchange: 'upbit', symbol: 'KRW-ETH', name: '이더리움' }]),
    );
    env.window.dispatchEvent({ type: 'storage', key: '' });
    assert.deepEqual(
      panelA.querySelectorAll('li[data-key]').map(r => r.dataset.key),
      ['upbit/KRW-ETH'],
    );

    env.localStorage.removeItem(WATCH_KEY);
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.equal(panelB.querySelector('.watchlist-count').textContent, '0개');

    handleA.destroy();
    handleB.destroy();
  } finally {
    env.cleanup();
  }

  // Also verify mountWatchlist works cleanly when globalThis.window is undefined
  const noWinEnv = setupEnv({ withWindow: false });
  try {
    noWinEnv.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([{ exchange: 'us', symbol: 'MSFT', name: 'Microsoft' }]),
    );
    const container = noWinEnv.document.createElement('div');
    const handle = mountWatchlist(container);
    assert.equal(container.querySelector('.watchlist-count').textContent, '1개');

    container.querySelector('li[data-key="us/MSFT"] .watchlist-remove').click();
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
    assert.deepEqual(JSON.parse(noWinEnv.localStorage.getItem(WATCH_KEY)), []);

    handle.destroy();
    assert.equal(container.children.length, 0);
  } finally {
    noWinEnv.cleanup();
  }
});

test('destroy() removes DOM children, list click listener, and window sync listeners cleanly', () => {
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
      ]),
    );

    const selectedA = [];
    const containerA = env.document.createElement('div');
    const containerB = env.document.createElement('div');

    const handleA = mountWatchlist(containerA, {
      selectSymbol: (ex, sym) => selectedA.push(`${ex}/${sym}`),
    });
    const handleB = mountWatchlist(containerB);

    const listA = containerA.querySelector('.watchlist-items');
    const selectInA = listA.querySelector('.watchlist-select');
    const removeInA = listA.querySelector('.watchlist-remove');
    assert.equal(listA._listenerCount('click'), 1);
    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 2);
    assert.equal(env.window._listenerCount('storage'), 2);

    handleA.destroy();

    assert.equal(containerA.children.length, 0);
    assert.equal(listA._listenerCount('click'), 0);
    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 1);
    assert.equal(env.window._listenerCount('storage'), 1);

    // Interactions on detached DOM from A must not trigger selectSymbol or storage writes
    const setsBefore = env.localStorage._stats().setCalls;
    selectInA.click();
    removeInA.click();
    assert.deepEqual(selectedA, []);
    assert.equal(env.localStorage._stats().setCalls, setsBefore);

    // Broadcast updates B only (1 getItem call) and leaves detached A untouched
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([{ exchange: 'kr', symbol: '005930', name: '삼성전자' }]),
    );
    const getsBeforeBroadcast = env.localStorage._stats().getCalls;
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    assert.equal(env.localStorage._stats().getCalls, getsBeforeBroadcast + 1);
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '1개');

    handleB.destroy();
    assert.equal(containerB.children.length, 0);
    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 0);
    assert.equal(env.window._listenerCount('storage'), 0);

    const getsAfterAllDestroyed = env.localStorage._stats().getCalls;
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    env.window.dispatchEvent({ type: 'storage', key: WATCH_KEY });
    assert.equal(env.localStorage._stats().getCalls, getsAfterAllDestroyed);
  } finally {
    env.cleanup();
  }
});
