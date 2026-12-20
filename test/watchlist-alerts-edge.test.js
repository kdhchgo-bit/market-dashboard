import test from 'node:test';
import assert from 'node:assert/strict';
import { deskClient } from '../src/desk-client.js';
import { mountWatchlist } from '../src/watchlist.js';
import { mountAlerts } from '../src/desk-alerts.js';

const WATCH_KEY = 'market-desk.screener.watchlist.v1';

function toDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimpleSelector(el, part) {
  let rest = part.trim();
  if (!rest) return false;

  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  while (rest.length > 0) {
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
      if (!m) return false;
      const [, attr, expected] = m;
      let hasAttr = el.hasAttribute(attr);
      let actual = el.getAttribute(attr);
      if (!hasAttr && attr.startsWith('data-')) {
        const dsKey = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, dsKey)) {
          hasAttr = true;
          actual = String(el.dataset[dsKey]);
        }
      }
      if (!hasAttr) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSingleSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  let current = el;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!current) return false;
    if (i === parts.length - 1) {
      if (!matchesSimpleSelector(current, parts[i])) return false;
      current = current.parentNode;
    } else {
      while (current && !matchesSimpleSelector(current, parts[i])) {
        current = current.parentNode;
      }
      if (!current) return false;
      current = current.parentNode;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  return selector.split(',').some(sel => matchesSingleSelector(el, sel));
}

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }
    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
    }
    contains(token) {
      return this._set.has(token);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeNode {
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
      this.disabled = false;
      this.selected = false;
      this.checked = false;
      this.type = '';
      this.name = '';
      this.title = '';
      this.id = '';
      this._value = '';
      this._text = '';
      this._listeners = new Map();
    }

    get className() {
      return this.classList.toString();
    }

    set className(val) {
      this.classList._syncFromString(val);
    }

    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.children.filter(c => c.tagName === 'OPTION');
        const sel = opts.find(o => o.selected);
        return sel ? sel.value : (opts[0]?.value ?? '');
      }
      return this._value;
    }

    set value(val) {
      const str = String(val ?? '');
      if (this.tagName === 'SELECT') {
        const opts = this.children.filter(c => c.tagName === 'OPTION');
        for (const opt of opts) {
          opt.selected = opt.value === str;
        }
      }
      this._value = str;
    }

    get textContent() {
      if (this.nodeType === 3) return this._text;
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }

    set textContent(val) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
      this._text = String(val ?? '');
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.className = str;
      else if (name === 'id') this.id = str;
      else if (name === 'name') this.name = str;
      else if (name === 'type') this.type = str;
      else if (name === 'title') this.title = str;
      else if (name === 'value') this._value = str;
      else if (name === 'selected') this.selected = true;
      else if (name === 'disabled') this.disabled = true;
      else if (name === 'hidden') this.hidden = true;
      else if (name.startsWith('data-')) {
        this.dataset[toDatasetKey(name)] = str;
      }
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
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    }

    appendChild(node) {
      if (!node) return node;
      if (node.nodeType === 11) {
        const moved = [...node.children];
        node.children.length = 0;
        for (const child of moved) {
          this.appendChild(child);
        }
        return node;
      }
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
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

    remove() {
      this.parentNode?.removeChild(this);
    }

    append(...nodes) {
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        this.appendChild(node);
      }
    }

    after(...nodes) {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      const idx = siblings.indexOf(this);
      if (idx === -1) return;
      let insertAt = idx + 1;
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        if (!node) continue;
        if (node.parentNode) node.parentNode.removeChild(node);
        node.parentNode = this.parentNode;
        siblings.splice(insertAt++, 0, node);
      }
    }

    replaceChildren(...nodes) {
      for (const child of [...this.children]) {
        this.removeChild(child);
      }
      this._text = '';
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        this.appendChild(node);
      }
    }

    add(option) {
      if (this.tagName === 'SELECT' && option) {
        this.appendChild(option);
      }
    }

    focus() {
      this.ownerDocument.activeElement = this;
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

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopPropagationCalled = true;
        },
        ...event,
      };
      if (!evt.target) evt.target = this;

      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const propHandler = node[`on${evt.type}`];
        if (typeof propHandler === 'function') {
          propHandler(evt);
        }
        const handlers = node._listeners.get(evt.type);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(evt);
          }
        }
        if (evt.stopPropagationCalled) break;
        node = node.parentNode;
      }
      return !evt.defaultPrevented;
    }

    matches(selector) {
      return matchesSelector(this, selector);
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const result = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.matches(selector)) {
            result.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return result;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    activeElement: null,
    hidden: false,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const node = new FakeNode('#text', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    createDocumentFragment() {
      return new FakeNode('#fragment', doc, 11);
    },
    getElementById(id) {
      const findIn = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.id === id) return child;
          const nested = findIn(child);
          if (nested) return nested;
        }
        return null;
      };
      return findIn(doc.documentElement);
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  return doc;
}

function setupBrowserEnv(t) {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevOption = globalThis.Option;

  const doc = createFakeDom();
  const winListeners = new Map();
  const dispatchedEvents = [];
  const storageMap = new Map();

  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const fakeWindow = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      dispatchedEvents.push(event);
      const listeners = winListeners.get(event.type);
      if (listeners) {
        for (const fn of [...listeners]) {
          fn(event);
        }
      }
      return true;
    },
    listenerCount(type) {
      return winListeners.get(type)?.size ?? 0;
    },
  };

  const fakeStorage = {
    getItem(key) {
      return storageMap.has(key) ? storageMap.get(key) : null;
    },
    setItem(key, val) {
      storageMap.set(key, String(val));
    },
    removeItem(key) {
      storageMap.delete(key);
    },
  };

  globalThis.document = doc;
  globalThis.window = fakeWindow;
  globalThis.localStorage = fakeStorage;
  globalThis.CustomEvent = FakeCustomEvent;
  globalThis.Option = function Option(text = '', value = '', defaultSelected = false, selected = false) {
    const opt = doc.createElement('option');
    opt.textContent = String(text);
    opt._value = String(value);
    opt.selected = Boolean(defaultSelected || selected);
    return opt;
  };

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.Option = prevOption;
  });

  return { doc, fakeWindow, fakeStorage, dispatchedEvents, storageMap };
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function createMockWidget({
  exchange = 'kr',
  symbol = '005930',
  interval = 'D',
  initialAlerts = [],
  indicators = [],
  drawings = new Map(),
  bars = [],
  seriesTransform = null,
  priceScaleMode = 'normal',
} = {}) {
  const chartListeners = new Map();
  const items = new Map(initialAlerts.map(a => [a.id, structuredClone(a)]));
  const calls = {
    setPaused: [],
    add: [],
    update: [],
    remove: [],
    openAlerts: 0,
  };

  const chart = {
    on(event, handler) {
      if (!chartListeners.has(event)) chartListeners.set(event, new Set());
      chartListeners.get(event).add(handler);
      return () => {
        chartListeners.get(event)?.delete(handler);
      };
    },
    off(event, handler) {
      chartListeners.get(event)?.delete(handler);
    },
    emit(event, payload) {
      for (const fn of [...(chartListeners.get(event) ?? [])]) {
        fn(payload);
      }
    },
    totalListeners() {
      let sum = 0;
      for (const set of chartListeners.values()) sum += set.size;
      return sum;
    },
    indicators: () => indicators,
    seriesTransform: () => seriesTransform,
    primaryPaneIndex: () => 0,
    timeToCoordinate: time => Number(time) / 60,
  };

  return {
    exchange: () => exchange,
    symbol: () => symbol,
    interval: () => interval,
    chart,
    series: {
      getData: () => bars,
      priceScale: () => ({ options: { mode: priceScaleMode } }),
    },
    draw: {
      get: id => drawings.get(id) ?? null,
    },
    openAlerts() {
      calls.openAlerts += 1;
    },
    alerts: {
      setPaused(v) {
        calls.setPaused.push(v);
      },
      list() {
        return [...items.values()].map(a => structuredClone(a));
      },
      add(alert) {
        calls.add.push(structuredClone(alert));
        items.set(alert.id, structuredClone(alert));
      },
      update(id, patch) {
        calls.update.push({ id, patch: structuredClone(patch) });
        const prev = items.get(id) ?? {};
        items.set(id, { ...prev, ...structuredClone(patch) });
      },
      remove(id) {
        calls.remove.push(id);
        items.delete(id);
      },
    },
    calls,
  };
}

test('watchlist: add/remove/dedupe symbols, quick select callback, and storage write failure', t => {
  const { doc, fakeWindow, fakeStorage, dispatchedEvents } = setupBrowserEnv(t);

  // Null container guard returns safe no-op handle
  const noop = mountWatchlist(null);
  assert.doesNotThrow(() => {
    noop.refresh();
    noop.destroy();
  });

  // Seed duplicate kr/005930 and distinct exchange same-symbol crypto/BTCUSDT vs spot/BTCUSDT
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'kr', symbol: '005930', name: '삼성전자(구)' },
    { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인 선물' },
    { exchange: 'spot', symbol: 'BTCUSDT', name: '비트코인 현물' },
  ]));

  const container = doc.createElement('div');
  const selected = [];
  const statuses = [];
  const wl = mountWatchlist(container, {
    selectSymbol: (exchange, symbol) => selected.push({ exchange, symbol }),
    onStatus: msg => statuses.push(msg),
  });

  assert.equal(container.classList.contains('watchlist-panel'), true);
  assert.equal(container.querySelector('.watchlist-count').textContent, '3개');
  assert.equal(container.querySelector('.watchlist-items').hidden, false);
  assert.equal(container.querySelector('.watchlist-empty').hidden, true);

  let rows = container.querySelectorAll('li[data-key]');
  assert.deepEqual(rows.map(r => r.dataset.key), ['kr/005930', 'crypto/BTCUSDT', 'spot/BTCUSDT']);
  // Map dedupe keeps latest entry for duplicate exchange/symbol
  assert.equal(rows[0].querySelector('.watchlist-name').textContent, '삼성전자');

  // Quick select works when clicking nested child elements inside .watchlist-select
  rows[1].querySelector('.watchlist-symbol').dispatchEvent({ type: 'click' });
  rows[2].querySelector('.watchlist-name').dispatchEvent({ type: 'click' });
  assert.deepEqual(selected, [
    { exchange: 'crypto', symbol: 'BTCUSDT' },
    { exchange: 'spot', symbol: 'BTCUSDT' },
  ]);

  // Clicking on the <li> outside .watchlist-select/.watchlist-remove does not select
  rows[0].dispatchEvent({ type: 'click' });
  assert.equal(selected.length, 2);

  // Adding a symbol externally via localStorage + desk:watchlist-changed event updates DOM
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    { exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인 선물' },
    { exchange: 'spot', symbol: 'BTCUSDT', name: '비트코인 현물' },
    { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
  ]));
  fakeWindow.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
  assert.equal(container.querySelector('.watchlist-count').textContent, '4개');

  // Unrelated storage key does not re-render; matching key (or null key) does
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
  ]));
  fakeWindow.dispatchEvent({ type: 'storage', key: 'unrelated-key' });
  assert.equal(container.querySelector('.watchlist-count').textContent, '4개');
  fakeWindow.dispatchEvent({ type: 'storage', key: WATCH_KEY });
  assert.equal(container.querySelector('.watchlist-count').textContent, '2개');

  // Remove first item -> updates localStorage, dispatches event, focuses next remaining remove button
  dispatchedEvents.length = 0;
  rows = container.querySelectorAll('li[data-key]');
  rows[0].querySelector('.watchlist-remove').dispatchEvent({ type: 'click' });
  assert.equal(container.querySelector('.watchlist-count').textContent, '1개');
  assert.equal(dispatchedEvents.some(e => e.type === 'desk:watchlist-changed'), true);
  assert.equal(JSON.parse(fakeStorage.getItem(WATCH_KEY)).length, 1);
  const remainingRemoveBtn = container.querySelector('li[data-key="us/AAPL"] .watchlist-remove');
  assert.equal(doc.activeElement, remainingRemoveBtn);

  // Storage write error during remove triggers onStatus and keeps item intact
  const origSetItem = fakeStorage.setItem;
  fakeStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  const eventsBeforeFail = dispatchedEvents.length;
  remainingRemoveBtn.dispatchEvent({ type: 'click' });
  assert.deepEqual(statuses, ['관심종목을 이 PC에 저장하지 못했습니다.']);
  assert.equal(container.querySelector('.watchlist-count').textContent, '1개');
  assert.equal(dispatchedEvents.length, eventsBeforeFail);
  fakeStorage.setItem = origSetItem;

  // Removing last item shows empty state
  container.querySelector('li[data-key="us/AAPL"] .watchlist-remove').dispatchEvent({ type: 'click' });
  assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
  assert.equal(container.querySelector('.watchlist-items').hidden, true);
  assert.equal(container.querySelector('.watchlist-empty').hidden, false);

  wl.destroy();
});

test('watchlist: recovers from corrupt/invalid localStorage and cleans up all listeners on destroy()', t => {
  const { doc, fakeWindow, fakeStorage } = setupBrowserEnv(t);
  const container = doc.createElement('div');
  const selected = [];

  // 1. Corrupt JSON string
  fakeStorage.setItem(WATCH_KEY, '{corrupt-json[');
  const wl = mountWatchlist(container, {
    selectSymbol: (exchange, symbol) => selected.push({ exchange, symbol }),
  });
  assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
  assert.equal(container.querySelector('.watchlist-empty').hidden, false);

  // 2. Valid JSON but non-array object
  fakeStorage.setItem(WATCH_KEY, JSON.stringify({ exchange: 'kr', symbol: '005930', name: '삼성전자' }));
  wl.refresh();
  assert.equal(container.querySelector('.watchlist-count').textContent, '0개');

  // 3. Mixed array with prototype keys, bad symbol formats, null, non-string name, and valid rows
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([
    null,
    'bad-string',
    { exchange: 'toString', symbol: '005930', name: 'proto-attack' },
    { exchange: 'unknown_venue', symbol: 'AAPL', name: 'bad-exchange' },
    { exchange: 'kr', symbol: '12345', name: 'short-kr' },
    { exchange: 'us', symbol: '123INVALID', name: 'bad-us' },
    { exchange: 'upbit', symbol: 'BTC', name: 'missing-hyphen' },
    { exchange: 'kr', symbol: '005930', name: 999 },
    { exchange: 'kr', symbol: 5930, name: 'numeric-symbol' },
    { exchange: 'upbit', symbol: 'KRW-BTC', name: '업비트 비트코인' },
    { exchange: 'kr', symbol: '005930_NX', name: '삼성전자 대체' },
  ]));
  wl.refresh();
  assert.equal(container.querySelector('.watchlist-count').textContent, '2개');
  assert.deepEqual(
    container.querySelectorAll('li[data-key]').map(li => li.dataset.key),
    ['upbit/KRW-BTC', 'kr/005930_NX'],
  );

  // 4. localStorage.getItem throwing exception recovers gracefully to empty list
  const origGetItem = fakeStorage.getItem;
  fakeStorage.getItem = () => {
    throw new Error('SecurityError');
  };
  wl.refresh();
  assert.equal(container.querySelector('.watchlist-count').textContent, '0개');
  assert.equal(container.querySelector('.watchlist-empty').hidden, false);
  fakeStorage.getItem = origGetItem;

  // 5. destroy() removes window and list listeners and clears container
  const listEl = container.querySelector('.watchlist-items');
  assert.equal(listEl.listenerCount('click'), 1);
  assert.equal(fakeWindow.listenerCount('desk:watchlist-changed'), 1);
  assert.equal(fakeWindow.listenerCount('storage'), 1);

  wl.destroy();
  assert.equal(listEl.listenerCount('click'), 0);
  assert.equal(fakeWindow.listenerCount('desk:watchlist-changed'), 0);
  assert.equal(fakeWindow.listenerCount('storage'), 0);
  assert.equal(container.children.length, 0);

  // Post-destroy window events and clicks on detached list do not re-render or invoke callbacks
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([{ exchange: 'us', symbol: 'MSFT', name: 'Microsoft' }]));
  fakeWindow.dispatchEvent(new globalThis.CustomEvent('desk:watchlist-changed'));
  fakeWindow.dispatchEvent({ type: 'storage', key: WATCH_KEY });
  assert.equal(container.children.length, 0);
  assert.equal(selected.length, 0);
});

test('desk-alerts: rule creation (chart, indicator, drawing, compound), toggle, delete, and history rendering', async t => {
  const { doc } = setupBrowserEnv(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const intervals = [];
  globalThis.setInterval = (fn, ms) => {
    const handle = { id: intervals.length + 1, fn, ms };
    intervals.push(handle);
    return handle;
  };
  globalThis.clearInterval = () => {};

  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  const snapshot = {
    enabled: true,
    desktop: true,
    rules: [],
    history: [
      { symbol: '005930', interval: 'D', title: '초기 시드', value: 58000, at: 1732490000000, message: '기존 알림' },
    ],
  };

  const mutated = [];
  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = async cmd => {
    mutated.push(structuredClone(cmd));
    if (cmd.action === 'create') {
      const key = [cmd.alert.scope.exchange, cmd.alert.scope.symbol, cmd.alert.scope.interval, cmd.alert.id].join('/');
      snapshot.rules.push({
        key,
        alert: structuredClone(cmd.alert),
        status: { checked: true, time: 1732492800 },
      });
    } else if (cmd.action === 'toggle') {
      const row = snapshot.rules.find(r => r.key === cmd.key);
      if (row) row.alert.state = cmd.enabled ? 'armed' : 'disabled';
    } else if (cmd.action === 'remove') {
      snapshot.rules = snapshot.rules.filter(r => r.key !== cmd.key);
    } else if (cmd.action === 'combine') {
      snapshot.rules.push({
        key: 'kr/005930/D/combo1',
        managed: 'compound',
        alert: {
          id: 'combo1',
          title: '가격 + RSI 조합',
          state: 'armed',
          repeat: cmd.repeat,
          scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
          source: { kind: 'compound' },
        },
        status: { checked: false },
      });
    } else if (cmd.action === 'settings') {
      if (Object.hasOwn(cmd, 'enabled')) snapshot.enabled = cmd.enabled;
      if (Object.hasOwn(cmd, 'desktop')) snapshot.desktop = cmd.desktop;
    }
    return { snapshot: structuredClone(snapshot) };
  };

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  panel.hidden = false;
  doc.body.appendChild(panel);

  const notifications = [];
  const widget = createMockWidget({
    exchange: 'kr',
    symbol: '005930',
    interval: 'D',
    indicators: [{ id: 'ind-rsi', indicatorId: 'rsi', settings: () => ({ length: 14 }) }],
    drawings: new Map([
      ['draw-1', { id: 'draw-1', paneIndex: 0, points: [{ time: 1000, price: 59000 }, { time: 2000, price: 61000 }] }],
    ]),
    bars: [{ time: 1000, close: 59000 }, { time: 2000, close: 60000 }],
    priceScaleMode: 'logarithmic',
  });

  const alerts = mountAlerts(() => widget, {
    container: panel,
    onNotify: (msg, level) => notifications.push({ msg, level }),
  });

  await flushMicrotasks();

  const rulesList = panel.querySelector('[data-alerts-list]');
  const historyList = panel.querySelector('[data-alerts-history]');
  const note = panel.querySelector('[data-alerts-status]');

  // Initial empty rules & seeded history without notification spam
  assert.equal(rulesList.children[0].textContent, '등록한 조건이 없습니다.');
  assert.equal(historyList.children.length, 1);
  assert.match(historyList.children[0].textContent, /005930 · 초기 시드/);
  assert.match(historyList.children[0].textContent, /발생값 58000/);
  assert.match(historyList.children[0].textContent, /기존 알림/);
  assert.equal(notifications.length, 0, 'initial history seeding must not trigger onNotify');

  // 1. Price alert creation from chart event
  const priceAlert = {
    id: 'p1',
    title: '60000 돌파',
    state: 'armed',
    scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
    source: { kind: 'price', price: 60000 },
  };
  widget.chart.emit('alert:created', { alert: priceAlert });
  await flushMicrotasks();
  assert.equal(mutated[0].action, 'create');
  assert.equal(note.textContent, '이 PC에 저장했습니다.');

  // 2. Indicator alert creation captures study config
  const indAlert = {
    id: 'i1',
    title: 'RSI 과매수',
    state: 'armed',
    scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
    source: { kind: 'indicator', instanceId: 'ind-rsi', plotKey: 'rsi' },
  };
  widget.chart.emit('alert:created', { alert: indAlert });
  await flushMicrotasks();
  assert.deepEqual(mutated[1].study, { id: 'rsi', settings: { length: 14 } });

  // 3. Drawing alert creation captures geometry
  const drawAlert = {
    id: 'd1',
    title: '추세선 돌파',
    state: 'armed',
    scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
    source: { kind: 'drawing', drawingId: 'draw-1' },
  };
  widget.chart.emit('alert:created', { alert: drawAlert });
  await flushMicrotasks();
  assert.equal(mutated[2].geometry.log, true);
  assert.equal(mutated[2].geometry.refTime, 2000);
  assert.equal(mutated[2].geometry.xs.length, 2);

  // 4. Compound editor now has >= 2 compatible rules and creates compound rule
  const compoundSelects = panel.querySelectorAll('.compound-alert select');
  const compoundSubmit = panel.querySelector('.compound-alert button');
  assert.equal(compoundSelects.length, 3);
  assert.equal(compoundSubmit.disabled, false);
  compoundSelects[2].value = 'once';
  compoundSubmit.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.equal(mutated[3].action, 'combine');
  assert.equal(mutated[3].repeat, 'once');
  assert.equal(mutated[3].keys.length, 2);

  // Compound rule renders compound metadata and waiting state ('연결 대기')
  assert.equal(rulesList.children.length, 4);
  assert.match(rulesList.children[3].textContent, /가격 \+ RSI 조합/);
  assert.match(rulesList.children[3].textContent, /연결 대기/);
  assert.match(rulesList.children[3].textContent, /AND · 봉 마감 · 처음 한 번/);

  // 5. Toggle rule off via button click -> state updates to '꺼짐'
  const firstRowToggleBtn = rulesList.children[0].querySelectorAll('button')[0];
  assert.equal(firstRowToggleBtn.textContent, '끄기');
  firstRowToggleBtn.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.deepEqual(mutated[4], { action: 'toggle', key: 'kr/005930/D/p1', enabled: false });
  assert.match(rulesList.children[0].textContent, /꺼짐/);
  assert.equal(rulesList.children[0].querySelectorAll('button')[0].textContent, '다시 켜기');

  // Toggle global enabled checkbox off -> armed rules show '전체 감시 꺼짐'
  const enabledCheckbox = panel.querySelector('[data-alerts-enabled]');
  enabledCheckbox.checked = false;
  enabledCheckbox.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.deepEqual(mutated[5], { action: 'settings', enabled: false });
  assert.match(rulesList.children[1].textContent, /전체 감시 꺼짐/);

  // 6. Delete all rules via row delete button & chart alert:removed
  for (let i = 0; i < 4; i++) {
    const deleteBtn = rulesList.children[0].querySelectorAll('button')[1];
    deleteBtn.dispatchEvent({ type: 'click' });
    await flushMicrotasks();
  }
  assert.equal(rulesList.children[0].textContent, '등록한 조건이 없습니다.');

  // 7. Subsequent history update triggers onNotify only for unseen events
  snapshot.history.push(
    { symbol: '005930', interval: 'D', title: '신규 돌파', value: 60500, at: 1732493000000 },
  );
  await alerts.refresh();
  assert.equal(historyList.children.length, 2);
  assert.deepEqual(notifications, [{ msg: '005930 · 신규 돌파 (60500)', level: 'info' }]);

  // Repeat refresh with same history does not duplicate notifications
  await alerts.refresh();
  assert.equal(notifications.length, 1);

  alerts.destroy();
});

test('desk-alerts: offline/error handling on deskClient.getAlerts and deskClient.mutateAlerts (alerts.change)', async t => {
  const { doc } = setupBrowserEnv(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  globalThis.setInterval = () => ({ id: 1 });
  globalThis.clearInterval = () => {};

  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  panel.hidden = true;
  const toggle = doc.createElement('button');
  toggle.id = 'alerts-toggle';
  doc.body.append(toggle, panel);

  const notifications = [];
  const widget = createMockWidget({
    exchange: 'kr',
    symbol: '005930',
    interval: 'D',
    initialAlerts: [
      {
        id: 'existing-1',
        title: '기존 조건',
        state: 'armed',
        scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
        source: { kind: 'price', price: 59000 },
      },
    ],
  });

  // 1. Background getAlerts failure while panel is hidden stays quiet and leaves panel hidden
  let failGet = true;
  deskClient.getAlerts = async () => {
    if (failGet) throw new Error('엔진 연결 시간 초과');
    return {
      enabled: true,
      desktop: false,
      rules: [
        {
          key: 'kr/005930/D/existing-1',
          alert: {
            id: 'existing-1',
            title: '기존 조건',
            state: 'armed',
            scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
            source: { kind: 'price', price: 59000 },
          },
          status: { checked: true, error: '시세 지연' },
        },
      ],
      history: [],
    };
  };

  let failMutateWith = null;
  const mutateCalls = [];
  deskClient.mutateAlerts = async cmd => {
    mutateCalls.push(cmd);
    if (failMutateWith) throw failMutateWith;
    return {
      snapshot: {
        enabled: true,
        desktop: false,
        rules: [],
        history: [],
      },
    };
  };

  const alerts = mountAlerts(() => widget, {
    container: panel,
    onNotify: (msg, level) => notifications.push({ msg, level }),
  });

  await flushMicrotasks();
  const note = panel.querySelector('[data-alerts-status]');
  assert.equal(panel.hidden, true, 'hidden panel must remain hidden on initial getAlerts error');
  assert.equal(note.textContent, '');
  assert.equal(notifications.length, 0);

  // 2. Opening panel when getAlerts fails displays error status and calls onNotify
  alerts.setActive(true);
  await flushMicrotasks();
  assert.equal(panel.hidden, false);
  assert.equal(note.textContent, '저장 또는 조회 실패 · 엔진 연결 시간 초과');
  assert.deepEqual(notifications.at(-1), {
    msg: '저장 또는 조회 실패 · 엔진 연결 시간 초과',
    level: 'error',
  });

  // 3. Recover getAlerts and verify error rule status renders '시세 확인 필요'
  failGet = false;
  await alerts.refresh();
  const rulesList = panel.querySelector('[data-alerts-list]');
  assert.match(rulesList.children[0].textContent, /시세 확인 필요/);
  assert.match(rulesList.children[0].textContent, /시세 지연/);

  // 4. Offline error on mutateAlerts(create) rolls back newly added chart alert & opens panel
  alerts.setActive(false);
  assert.equal(panel.hidden, true);
  failMutateWith = new Error('');
  const newAlert = {
    id: 'new-failed',
    title: '실패 테스트',
    state: 'armed',
    scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
    source: { kind: 'price', price: 61000 },
  };
  widget.alerts.add(newAlert);
  widget.chart.emit('alert:created', { alert: newAlert });
  await flushMicrotasks();

  assert.equal(panel.hidden, false, 'mutateAlerts failure should open alerts panel');
  // Empty error.message uses fallback '알림 엔진 연결 실패'
  assert.equal(note.textContent, '저장 또는 조회 실패 · 알림 엔진 연결 실패');
  assert.equal(widget.calls.remove.includes('new-failed'), true, 'failed create must roll back local widget alert');
  assert.equal(
    mutateCalls.some(c => c.action === 'remove' && c.key === 'kr/005930/D/new-failed'),
    false,
    'rollback removal must not trigger alert:removed mutation loop',
  );

  // 5. Offline error on mutateAlerts(toggle) reports error and recovers pending queue for next command
  failMutateWith = new Error('네트워크 오프라인');
  rulesList.children[0].querySelectorAll('button')[0].dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.equal(note.textContent, '저장 또는 조회 실패 · 네트워크 오프라인');
  assert.equal(notifications.at(-1).level, 'error');

  // Subsequent mutation succeeds cleanly after prior failure
  failMutateWith = null;
  rulesList.children[0].querySelectorAll('button')[1].dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.equal(note.textContent, '이 PC에 저장했습니다.');
  assert.equal(rulesList.children[0].textContent, '등록한 조건이 없습니다.');

  alerts.destroy();
});

test('desk-alerts: destroy() clears timer, DOM/widget/compound listeners, and ignores late responses', async t => {
  const { doc } = setupBrowserEnv(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const intervals = [];
  const cleared = [];
  globalThis.setInterval = (fn, ms) => {
    const handle = { id: intervals.length + 1, fn, ms };
    intervals.push(handle);
    return handle;
  };
  globalThis.clearInterval = handle => cleared.push(handle);

  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  let resolvePendingGet;
  deskClient.getAlerts = () => new Promise(resolve => {
    resolvePendingGet = resolve;
  });
  let mutateCount = 0;
  deskClient.mutateAlerts = async () => {
    mutateCount += 1;
    return { snapshot: { enabled: true, desktop: false, rules: [], history: [] } };
  };

  // Pre-existing DOM structure (ownsDom = false) preserves container children on destroy,
  // while still cleaning up compound editor and all listeners
  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  const enabledInput = doc.createElement('input');
  enabledInput.type = 'checkbox';
  enabledInput.dataset.alertsEnabled = '';
  const desktopInput = doc.createElement('input');
  desktopInput.type = 'checkbox';
  desktopInput.dataset.alertsDesktop = '';
  const createBtn = doc.createElement('button');
  createBtn.dataset.alertsCreate = '';
  const closeBtn = doc.createElement('button');
  closeBtn.dataset.alertsClose = '';
  const statusOut = doc.createElement('output');
  statusOut.dataset.alertsStatus = '';
  const listEl = doc.createElement('ul');
  listEl.dataset.alertsList = '';
  const historyEl = doc.createElement('ol');
  historyEl.dataset.alertsHistory = '';
  panel.append(enabledInput, desktopInput, createBtn, closeBtn, statusOut, listEl, historyEl);

  const toggle = doc.createElement('button');
  toggle.id = 'alerts-toggle';
  doc.body.append(toggle, panel);

  const widget = createMockWidget();
  const notifications = [];
  const alerts = mountAlerts(() => widget, {
    container: panel,
    onNotify: msg => notifications.push(msg),
  });

  assert.equal(intervals.length, 1);
  assert.equal(widget.chart.totalListeners(), 3);
  assert.ok(panel.querySelector('.compound-alert'));
  assert.equal(enabledInput.listenerCount('change'), 1);
  assert.equal(desktopInput.listenerCount('change'), 1);
  assert.equal(toggle.listenerCount('click'), 1);
  assert.equal(closeBtn.listenerCount('click'), 1);
  assert.equal(createBtn.listenerCount('click'), 1);

  alerts.destroy();

  // Interval cleared, widget detached, listeners removed, compound section removed, owned DOM preserved
  assert.deepEqual(cleared, [intervals[0]]);
  assert.equal(widget.chart.totalListeners(), 0);
  assert.equal(panel.querySelector('.compound-alert'), null);
  assert.equal(enabledInput.listenerCount('change'), 0);
  assert.equal(desktopInput.listenerCount('change'), 0);
  assert.equal(toggle.listenerCount('click'), 0);
  assert.equal(closeBtn.listenerCount('click'), 0);
  assert.equal(createBtn.listenerCount('click'), 0);
  assert.equal(panel.children.includes(listEl), true, 'non-owned DOM stays intact on destroy()');

  // Late getAlerts resolution after destroy() does not render or notify
  resolvePendingGet({
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'kr/005930/D/late',
        alert: { id: 'late', title: '늦은 응답', state: 'armed', scope: { exchange: 'kr', symbol: '005930', interval: 'D' }, source: { kind: 'price', price: 60000 } },
      },
    ],
    history: [{ symbol: '005930', interval: 'D', title: '늦은 알림', value: 60000, at: 1732493000000 }],
  });
  await flushMicrotasks();

  assert.equal(listEl.children.length, 0);
  assert.equal(historyEl.children.length, 0);
  assert.equal(notifications.length, 0);
  assert.equal(mutateCount, 0);
});
