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
      for (const token of tokens) if (token) this._set.add(token);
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

function setupEnv() {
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
  const window = createFakeWindow();

  globalThis.document = document;
  globalThis.localStorage = localStorage;
  globalThis.window = window;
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

test('mountWatchlist handles null container safely', () => {
  const handle = mountWatchlist(null);
  assert.equal(typeof handle.refresh, 'function');
  assert.equal(typeof handle.destroy, 'function');
  handle.refresh();
  handle.destroy();
});

test('mountWatchlist renders stored valid items, deduplicates, filters invalid rows, and survives corrupt JSON', () => {
  const env = setupEnv();
  try {
    // 1. Corrupt JSON in localStorage
    env.localStorage.setItem(WATCH_KEY, '{corrupt-json');
    const container = env.document.createElement('div');
    const handle = mountWatchlist(container);

    assert.equal(container.classList.contains('watchlist-panel'), true);
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
    assert.equal(container.querySelector('.watchlist-items').hidden, true);
    assert.equal(container.querySelector('.watchlist-empty').hidden, false);
    assert.equal(container.querySelectorAll('li[data-key]').length, 0);

    // 2. Non-array JSON in localStorage
    env.localStorage.setItem(WATCH_KEY, JSON.stringify({ exchange: 'us', symbol: 'AAPL', name: 'Apple' }));
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
    assert.equal(container.querySelector('.watchlist-items').hidden, true);

    // 3. Stored valid items + invalid entries + duplicate entries + prototype property check
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple Old' },
        { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
        { exchange: 'upbit', symbol: 'KRW-BTC', name: '비트코인' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple Inc.' }, // duplicate key overwrites value
        { exchange: 'toString', symbol: 'ANY', name: 'Proto' }, // prototype key rejected
        { exchange: 'unknown', symbol: 'XYZ', name: 'Unknown' }, // invalid exchange
        { exchange: 'kr', symbol: 'INVALID', name: 'Bad KR' }, // fails format regex
        { exchange: 'us', symbol: 'MSFT', name: 12345 }, // non-string name
        null,
      ]),
    );
    handle.refresh();

    const rows = container.querySelectorAll('li[data-key]');
    assert.equal(rows.length, 4);
    assert.equal(container.querySelector('.watchlist-count').textContent, '4개');
    assert.equal(container.querySelector('.watchlist-items').hidden, false);
    assert.equal(container.querySelector('.watchlist-empty').hidden, true);

    assert.deepEqual(
      rows.map(r => r.dataset.key),
      ['kr/005930', 'us/AAPL', 'crypto/BTCUSDT', 'upbit/KRW-BTC'],
    );
    assert.equal(rows[0].querySelector('.watchlist-name').textContent, '삼성전자');
    assert.equal(rows[0].querySelector('.watchlist-badge').textContent, '국내 주식');
    assert.equal(rows[0].querySelector('.watchlist-symbol').textContent, '005930');

    assert.equal(rows[1].querySelector('.watchlist-name').textContent, 'Apple Inc.');
    assert.equal(rows[1].querySelector('.watchlist-badge').textContent, '미국 주식');
    assert.equal(rows[2].querySelector('.watchlist-badge').textContent, 'Binance USDⓈ-M');
    assert.equal(rows[3].querySelector('.watchlist-badge').textContent, '업비트');

    // 4. localStorage.getItem throwing does not throw
    env.localStorage._setGetHook(() => {
      throw new Error('storage disabled');
    });
    handle.refresh();
    assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
    assert.equal(container.querySelector('.watchlist-items').hidden, true);

    handle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist selects, removes, adds via storage/broadcast, and handles QuotaExceededError via onStatus', () => {
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
        { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
      ]),
    );

    const selected = [];
    const statuses = [];
    const container = env.document.createElement('div');
    const handle = mountWatchlist(container, {
      selectSymbol: (exchange, symbol) => selected.push([exchange, symbol]),
      onStatus: msg => statuses.push(msg),
    });

    // Click nested element inside .watchlist-select -> calls selectSymbol without mutating storage
    const firstRowName = container.querySelector('li[data-key="kr/005930"] .watchlist-name');
    firstRowName.click();
    assert.deepEqual(selected, [['kr', '005930']]);
    assert.equal(env.window._dispatched().length, 0);

    // Click .watchlist-remove on middle row -> updates localStorage, re-renders, dispatches desk:watchlist-changed, moves focus
    const middleRemove = container.querySelector('li[data-key="us/AAPL"] .watchlist-remove');
    middleRemove.click();

    const storedAfterRemove = JSON.parse(env.localStorage.getItem(WATCH_KEY));
    assert.deepEqual(storedAfterRemove, [
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
      { exchange: 'crypto', symbol: 'BTCUSDT', name: 'Bitcoin' },
    ]);
    assert.equal(container.querySelector('.watchlist-count').textContent, '2개');
    assert.deepEqual(
      container.querySelectorAll('li[data-key]').map(r => r.dataset.key),
      ['kr/005930', 'crypto/BTCUSDT'],
    );
    assert.equal(env.window._dispatched().length, 1);
    assert.equal(env.window._dispatched()[0].type, 'desk:watchlist-changed');
    assert.equal(
      env.document.activeElement,
      container.querySelector('li[data-key="crypto/BTCUSDT"] .watchlist-remove'),
    );

    // Adding a symbol externally (localStorage + desk:watchlist-changed broadcast) updates UI
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        ...storedAfterRemove,
        { exchange: 'spot', symbol: 'ETHUSDT', name: 'Ethereum' },
      ]),
    );
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    assert.equal(container.querySelector('.watchlist-count').textContent, '3개');
    assert.deepEqual(
      container.querySelectorAll('li[data-key]').map(r => r.dataset.key),
      ['kr/005930', 'crypto/BTCUSDT', 'spot/ETHUSDT'],
    );

    // QuotaExceededError on setItem during remove -> reports via onStatus, does not throw, does not dispatch or mutate DOM
    const dispatchedBeforeQuota = env.window._dispatched().length;
    env.localStorage._setSetHook(() => {
      const err = new Error('QuotaExceededError: storage full');
      err.name = 'QuotaExceededError';
      throw err;
    });

    const removeSpotBtn = container.querySelector('li[data-key="spot/ETHUSDT"] .watchlist-remove');
    removeSpotBtn.click();

    assert.deepEqual(statuses, ['관심종목을 이 PC에 저장하지 못했습니다.']);
    assert.equal(env.window._dispatched().length, dispatchedBeforeQuota);
    assert.equal(container.querySelector('.watchlist-count').textContent, '3개');
    assert.ok(container.querySelector('li[data-key="spot/ETHUSDT"]'));

    handle.destroy();
  } finally {
    env.cleanup();
  }
});

test('mountWatchlist syncs across instances on desk:watchlist-changed and storage events, and destroy() removes all listeners', () => {
  const env = setupEnv();
  try {
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'kr', symbol: '005930', name: '삼성전자' },
        { exchange: 'us', symbol: 'NVDA', name: 'NVIDIA' },
      ]),
    );

    const containerA = env.document.createElement('div');
    const containerB = env.document.createElement('div');
    const selectedB = [];

    const handleA = mountWatchlist(containerA);
    const handleB = mountWatchlist(containerB, {
      selectSymbol: (ex, sym) => selectedB.push(`${ex}/${sym}`),
    });

    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 2);
    assert.equal(env.window._listenerCount('storage'), 2);

    // Removing in A broadcasts desk:watchlist-changed and updates B
    containerA.querySelector('li[data-key="kr/005930"] .watchlist-remove').click();
    assert.equal(containerA.querySelector('.watchlist-count').textContent, '1개');
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '1개');
    assert.deepEqual(
      containerB.querySelectorAll('li[data-key]').map(r => r.dataset.key),
      ['us/NVDA'],
    );

    // Unrelated storage key event should be ignored
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'us', symbol: 'NVDA', name: 'NVIDIA' },
        { exchange: 'us', symbol: 'MSFT', name: 'Microsoft' },
      ]),
    );
    const getsBeforeUnrelated = env.localStorage._stats().getCalls;
    env.window.dispatchEvent({ type: 'storage', key: 'some.other.key' });
    assert.equal(env.localStorage._stats().getCalls, getsBeforeUnrelated);
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '1개');

    // Matching WATCH_KEY storage event triggers render
    env.window.dispatchEvent({ type: 'storage', key: WATCH_KEY });
    assert.equal(containerA.querySelector('.watchlist-count').textContent, '2개');
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '2개');

    // storage event with null key (e.g. localStorage.clear()) also triggers render
    env.localStorage.removeItem(WATCH_KEY);
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.equal(containerA.querySelector('.watchlist-count').textContent, '0개');
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '0개');

    // Restore an item before destroying A to verify B keeps working and A stops responding
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([{ exchange: 'us', symbol: 'AAPL', name: 'Apple' }]),
    );
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    assert.equal(containerA.querySelector('.watchlist-count').textContent, '1개');
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '1개');

    // Grab reference to A's list element before destroy clears containerA
    const listA = containerA.querySelector('.watchlist-items');
    const selectBtnInListA = listA.querySelector('.watchlist-select');

    handleA.destroy();
    assert.equal(containerA.children.length, 0);
    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 1);
    assert.equal(env.window._listenerCount('storage'), 1);

    // Subsequent events must NOT update A (and listA click listener was removed)
    env.localStorage.setItem(
      WATCH_KEY,
      JSON.stringify([
        { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
        { exchange: 'kr', symbol: '000660', name: 'SK하이닉스' },
      ]),
    );
    const getsAfterDestroyA = env.localStorage._stats().getCalls;
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    // Only B called readWatchlist (1 getItem call)
    assert.equal(env.localStorage._stats().getCalls, getsAfterDestroyA + 1);
    assert.equal(containerB.querySelector('.watchlist-count').textContent, '2개');
    assert.equal(listA.querySelectorAll('li[data-key]').length, 1);

    // Clicking detached listA does nothing
    selectBtnInListA.click();
    listA.querySelector('.watchlist-remove').click();
    assert.equal(env.localStorage._stats().getCalls, getsAfterDestroyA + 1);

    // Destroy B as well -> zero listeners left
    handleB.destroy();
    assert.equal(containerB.children.length, 0);
    assert.equal(env.window._listenerCount('desk:watchlist-changed'), 0);
    assert.equal(env.window._listenerCount('storage'), 0);

    const getsAfterDestroyAll = env.localStorage._stats().getCalls;
    env.window.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
    env.window.dispatchEvent({ type: 'storage', key: WATCH_KEY });
    env.window.dispatchEvent({ type: 'storage', key: null });
    assert.equal(env.localStorage._stats().getCalls, getsAfterDestroyAll);
    assert.deepEqual(selectedB, []);
  } finally {
    env.cleanup();
  }
});
