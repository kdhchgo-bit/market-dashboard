import test from 'node:test';
import assert from 'node:assert/strict';
import { deskClient } from '../src/desk-client.js';
import { mountScreener } from '../src/screener.js';
import { mountAlerts } from '../src/desk-alerts.js';

const WATCH_KEY = 'market-desk.screener.watchlist.v1';
const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);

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
  return selector
    .split(',')
    .some(sel => matchesSingleSelector(el, sel));
}

function parseAttributes(attrText, el) {
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    const [, rawName, dq, sq, bare] = match;
    const val = dq ?? sq ?? bare ?? '';
    el.setAttribute(rawName, val);
  }
}

function parseHtmlInto(root, html, doc) {
  const stack = [root];
  const tokenRegex = /<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*)>|([^<]+)/g;
  let match;
  while ((match = tokenRegex.exec(html)) !== null) {
    const [, closeTag, openTag, attrText, text] = match;
    const parent = stack[stack.length - 1];
    if (closeTag) {
      const target = closeTag.toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tagName === target) {
          stack.length = i;
          break;
        }
      }
    } else if (openTag) {
      const node = doc.createElement(openTag);
      if (attrText && attrText.trim()) {
        parseAttributes(attrText, node);
      }
      parent.appendChild(node);
      if (!VOID_TAGS.has(node.tagName)) {
        stack.push(node);
      }
    } else if (text) {
      if (text.trim() !== '') {
        parent.appendChild(doc.createTextNode(text));
      }
    }
  }
}

function createFakeDom() {
  const docListeners = new Map();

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
      this.colSpan = 1;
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

    get valueAsNumber() {
      if (this._value === '' || this._value == null) return NaN;
      const n = Number(this._value);
      return Number.isFinite(n) ? n : NaN;
    }

    get validity() {
      if (this.type === 'number' && this._value !== '') {
        const n = Number(this._value);
        if (!Number.isFinite(n)) return { valid: false };
        const min = this.getAttribute('min');
        const max = this.getAttribute('max');
        if (min !== null && min !== '' && n < Number(min)) return { valid: false };
        if (max !== null && max !== '' && n > Number(max)) return { valid: false };
      }
      return { valid: true };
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

    get innerHTML() {
      return '';
    }

    set innerHTML(html) {
      this.replaceChildren();
      parseHtmlInto(this, String(html ?? ''), this.ownerDocument);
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

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'title') this.title = '';
      if (name === 'selected') this.selected = false;
      if (name === 'disabled') this.disabled = false;
      if (name === 'hidden') this.hidden = false;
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

    insertCell() {
      const td = this.ownerDocument.createElement('td');
      this.appendChild(td);
      return td;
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
        key: event.key,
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
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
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

function createMockWidget({ exchange = 'kr', symbol = '005930', interval = 'D', initialAlerts = [] } = {}) {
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
    listenerCount(event) {
      return chartListeners.get(event)?.size ?? 0;
    },
    totalListeners() {
      let sum = 0;
      for (const set of chartListeners.values()) sum += set.size;
      return sum;
    },
    indicators() {
      return [];
    },
    seriesTransform() {
      return null;
    },
    primaryPaneIndex() {
      return 0;
    },
  };

  return {
    exchange: () => exchange,
    symbol: () => symbol,
    interval: () => interval,
    chart,
    series: { getData: () => [] },
    draw: { get: () => null },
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

test('mountScreener keeps panel open after row selection, preserves star focus, dispatches desk:watchlist-changed, and handles storage error', async t => {
  const { doc, fakeWindow, fakeStorage, dispatchedEvents } = setupBrowserEnv(t);

  const origGetScreener = deskClient.getScreener;
  t.after(() => {
    deskClient.getScreener = origGetScreener;
  });

  deskClient.getScreener = async () => ({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 2,
    withinTop100: 2,
    next: null,
    items: [
      {
        exchange: 'kr',
        symbol: '005930',
        name: '삼성전자',
        rank: 1,
        close: 58000,
        rsi: 44.5,
        relativeVolume: 1.45,
        barTime: 1732492800,
        source: 'kis',
      },
      {
        exchange: 'kr',
        symbol: '000660',
        name: 'SK하이닉스',
        rank: 2,
        close: 182000,
        rsi: 61.2,
        relativeVolume: 2.1,
        barTime: 1732492800,
        source: 'kis',
      },
    ],
  });

  const toggle = doc.createElement('button');
  toggle.id = 'screener-toggle';
  const panel = doc.createElement('div');
  panel.id = 'screener';
  panel.hidden = true;
  doc.body.append(toggle, panel);

  const selected = [];
  const screener = mountScreener({
    getMarket: () => 'kr',
    selectSymbol: (exchange, symbol) => selected.push({ exchange, symbol }),
    createAlerts: async () => ({ created: 0, existing: 0 }),
    container: panel,
  });

  // Open via toggle button -> panel opens and loads rows
  toggle.dispatchEvent({ type: 'click' });
  assert.equal(panel.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await flushMicrotasks();

  const row1 = panel.querySelector('tr[data-key="kr/005930"]');
  assert.ok(row1, 'first screener row should render');

  // 1. Clicking row symbol invokes selectSymbol and keeps panel.hidden === false
  row1.querySelector('.scan-symbol').dispatchEvent({ type: 'click' });
  assert.deepEqual(selected, [{ exchange: 'kr', symbol: '005930' }]);
  assert.equal(panel.hidden, false, 'panel.hidden must stay false after row click');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');

  // 2. Clicking star toggles watchlist, dispatches desk:watchlist-changed, and preserves focus on re-rendered star
  const star1Before = row1.querySelector('.scan-star');
  star1Before.dispatchEvent({ type: 'click' });

  assert.equal(selected.length, 1, 'star click must not trigger selectSymbol');
  assert.equal(dispatchedEvents.length, 1);
  assert.equal(dispatchedEvents[0].type, 'desk:watchlist-changed');
  assert.equal(dispatchedEvents[0].constructor.name, 'FakeCustomEvent');

  const star1After = panel.querySelector('tr[data-key="kr/005930"] .scan-star');
  assert.notEqual(star1After, star1Before, 'row is re-rendered with a new star button');
  assert.equal(star1After.textContent, '★');
  assert.equal(star1After.getAttribute('aria-pressed'), 'true');
  assert.equal(doc.activeElement, star1After, 'focus must stay on the re-rendered star button');

  // 3. Add second item, switch to saved view, remove first item -> focus moves to remaining star
  panel.querySelector('tr[data-key="kr/000660"] .scan-star').dispatchEvent({ type: 'click' });
  assert.equal(dispatchedEvents.length, 2);

  const viewSelect = panel.querySelector('select[name="view"]');
  viewSelect.value = 'saved';
  viewSelect.dispatchEvent({ type: 'change' });
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 2);

  panel.querySelector('tr[data-key="kr/005930"] .scan-star').dispatchEvent({ type: 'click' });
  assert.equal(dispatchedEvents.length, 3);
  assert.equal(dispatchedEvents[2].type, 'desk:watchlist-changed');
  const remainingStar = panel.querySelector('tr[data-key="kr/000660"] .scan-star');
  assert.equal(doc.activeElement, remainingStar, 'focus must move to remaining star in saved view');

  // 4. localStorage.setItem failure shows '이 PC에 저장하지 못했습니다.' and aborts toggle
  const origSetItem = fakeStorage.setItem;
  fakeStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  const countBeforeError = dispatchedEvents.length;
  remainingStar.dispatchEvent({ type: 'click' });
  assert.match(panel.querySelector('[data-progress]').textContent, /이 PC에 저장하지 못했습니다\./);
  assert.equal(dispatchedEvents.length, countBeforeError, 'failed storage write must not dispatch watchlist event');
  assert.equal(panel.querySelector('tr[data-key="kr/000660"] .scan-star').textContent, '★');
  fakeStorage.setItem = origSetItem;

  // Cleanup check
  screener.destroy();
  assert.equal(fakeWindow.listenerCount('desk:watchlist-changed'), 0);
  assert.equal(fakeWindow.listenerCount('storage'), 0);
  assert.equal(panel.children.length, 0);
});

test('mountAlerts handles attachWidget transitions, setActive(true/false), and destroy() cleanup', async t => {
  const { doc } = setupBrowserEnv(t);

  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const intervals = [];
  const clearedIntervals = [];
  globalThis.setInterval = (fn, ms) => {
    const handle = { id: intervals.length + 1, fn, ms };
    intervals.push(handle);
    return handle;
  };
  globalThis.clearInterval = handle => {
    clearedIntervals.push(handle);
  };

  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  const snapshot = {
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'kr/005930/D/a1',
        alert: {
          id: 'a1',
          title: '삼성전자 돌파',
          state: 'armed',
          scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
          source: { kind: 'price', price: 60000 },
        },
        status: { checked: true, time: 1732492800 },
      },
      {
        key: 'us/AAPL/D/a2',
        alert: {
          id: 'a2',
          title: 'Apple 돌파',
          state: 'armed',
          scope: { exchange: 'us', symbol: 'AAPL', interval: 'D' },
          source: { kind: 'price', price: 230 },
        },
        status: { checked: true, time: 1732492800 },
      },
    ],
    history: [],
  };

  let getAlertsCalls = 0;
  const mutatedCommands = [];
  deskClient.getAlerts = async () => {
    getAlertsCalls += 1;
    return structuredClone(snapshot);
  };
  deskClient.mutateAlerts = async cmd => {
    mutatedCommands.push(structuredClone(cmd));
    return { snapshot: structuredClone(snapshot) };
  };

  const toggle = doc.createElement('button');
  toggle.id = 'alerts-toggle';
  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  panel.hidden = true;
  doc.body.append(toggle, panel);

  const widget1 = createMockWidget({ exchange: 'kr', symbol: '005930', interval: 'D' });
  const widget2 = createMockWidget({
    exchange: 'us',
    symbol: 'AAPL',
    interval: 'D',
    initialAlerts: [
      {
        id: 'a1',
        title: '삼성전자 돌파',
        state: 'armed',
        scope: { exchange: 'kr', symbol: '005930', interval: 'D' },
        source: { kind: 'price', price: 60000 },
      },
    ],
  });

  let activeWidget = widget1;
  const alerts = mountAlerts(() => activeWidget, { container: panel });

  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, 5000);
  assert.equal(widget1.chart.totalListeners(), 3);
  assert.deepEqual(widget1.calls.setPaused, [true]);

  await flushMicrotasks();
  assert.equal(getAlertsCalls, 1);
  assert.deepEqual(widget1.calls.add.map(a => a.id), ['a1']);

  // 1. attachWidget(widget2) cleans up widget1 listeners and syncs widget2
  activeWidget = widget2;
  alerts.attachWidget(widget2);

  assert.equal(widget1.chart.totalListeners(), 0, 'previous widget chart listeners must be removed');
  assert.equal(widget2.chart.totalListeners(), 3, 'next widget chart listeners must be registered');
  assert.deepEqual(widget2.calls.setPaused, [true]);
  assert.deepEqual(widget2.calls.remove, [], 'alert still present in snapshot rules should not be removed on sync');
  assert.deepEqual(widget2.calls.add.map(a => a.id), ['a2'], 'matching alert for widget2 scope should be added on sync');

  // Emitting chart event on detached widget1 does nothing
  widget1.chart.emit('alert:removed', {
    alert: snapshot.rules[0].alert,
    reason: 'removed',
  });
  await flushMicrotasks();
  assert.equal(mutatedCommands.length, 0);

  // Emitting chart event on attached widget2 forwards mutation
  widget2.chart.emit('alert:removed', {
    alert: snapshot.rules[1].alert,
    reason: 'removed',
  });
  await flushMicrotasks();
  assert.deepEqual(mutatedCommands, [{ action: 'remove', key: 'us/AAPL/D/a2' }]);

  // 2. setActive(true / false) transitions (and removing an acknowledged rule from snapshot removes it on sync)
  snapshot.rules.shift();
  const callsBeforeActive = getAlertsCalls;
  alerts.setActive(true);
  assert.equal(panel.hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await flushMicrotasks();
  assert.equal(getAlertsCalls, callsBeforeActive + 1, 'setActive(true) triggers refresh');
  assert.deepEqual(widget2.calls.remove, ['a1'], 'acknowledged alert deleted from snapshot should be removed on sync');

  alerts.setActive(false);
  assert.equal(panel.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  await flushMicrotasks();
  assert.equal(getAlertsCalls, callsBeforeActive + 1, 'setActive(false) must not refresh');

  // 3. destroy() clears interval, detaches widget, removes DOM/control listeners, and blocks further calls
  const enabledCheckbox = panel.querySelector('[data-alerts-enabled]');
  const desktopCheckbox = panel.querySelector('[data-alerts-desktop]');
  const createBtn = panel.querySelector('[data-alerts-create]');
  assert.equal(enabledCheckbox.listenerCount('change'), 1);
  assert.equal(desktopCheckbox.listenerCount('change'), 1);
  assert.equal(toggle.listenerCount('click'), 1);
  assert.equal(createBtn.listenerCount('click'), 1);

  alerts.destroy();

  assert.deepEqual(clearedIntervals, [intervals[0]], 'destroy() must clear polling interval');
  assert.equal(widget2.chart.totalListeners(), 0, 'destroy() must detach active widget listeners');
  assert.equal(enabledCheckbox.listenerCount('change'), 0);
  assert.equal(desktopCheckbox.listenerCount('change'), 0);
  assert.equal(toggle.listenerCount('click'), 0);
  assert.equal(createBtn.listenerCount('click'), 0);
  assert.equal(panel.children.length, 0, 'destroy() must clear owned panel DOM');

  // Post-destroy operations are no-ops
  const callsAfterDestroy = getAlertsCalls;
  const mutationsAfterDestroy = mutatedCommands.length;
  alerts.setActive(true);
  alerts.attachWidget(widget1);
  await alerts.refresh();
  intervals[0].fn();
  enabledCheckbox.dispatchEvent({ type: 'change' });
  createBtn.dispatchEvent({ type: 'click' });
  await flushMicrotasks();

  assert.equal(panel.hidden, true);
  assert.equal(widget1.chart.totalListeners(), 0);
  assert.equal(widget2.calls.openAlerts, 0);
  assert.equal(getAlertsCalls, callsAfterDestroy);
  assert.equal(mutatedCommands.length, mutationsAfterDestroy);
});
