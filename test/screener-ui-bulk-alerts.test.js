import test from 'node:test';
import assert from 'node:assert/strict';
import { deskClient } from '../src/desk-client.js';
import { mountScreener } from '../src/screener.js';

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

function matchesSelector(el, selector) {
  return selector.split(',').some(group => {
    const parts = group.trim().split(/\s+/);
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
  });
}

function parseAttributes(attrText, el) {
  const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrText)) !== null) {
    const [, rawName, dq, sq, bare] = match;
    el.setAttribute(rawName, dq ?? sq ?? bare ?? '');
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
    } else if (text && text.trim() !== '') {
      parent.appendChild(doc.createTextNode(text));
    }
  }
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
      this.classList._sync(val);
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
        for (const opt of this.children.filter(c => c.tagName === 'OPTION')) {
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
      if (this.nodeType === 3 || this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const child of this.children) child.parentNode = null;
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
      for (const child of [...this.children]) this.removeChild(child);
      this._text = '';
      this.append(...nodes);
    }

    insertCell() {
      const td = this.ownerDocument.createElement('td');
      this.appendChild(td);
      return td;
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
          for (const handler of [...handlers]) handler(evt);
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
          if (child.nodeType === 1 && child.matches(selector)) result.push(child);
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
  const origGetScreener = deskClient.getScreener;

  const doc = createFakeDom();
  const winListeners = new Map();
  const dispatchedEvents = [];
  const storageMap = new Map();
  let setItemCalls = 0;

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
      for (const fn of [...(winListeners.get(event.type) ?? [])]) {
        fn(event);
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
      setItemCalls += 1;
      storageMap.set(key, String(val));
    },
    removeItem(key) {
      storageMap.delete(key);
    },
    getSetItemCalls() {
      return setItemCalls;
    },
  };

  globalThis.document = doc;
  globalThis.window = fakeWindow;
  globalThis.localStorage = fakeStorage;
  globalThis.CustomEvent = FakeCustomEvent;

  t.after(() => {
    deskClient.getScreener = origGetScreener;
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
    globalThis.CustomEvent = prevCustomEvent;
  });

  return { doc, fakeWindow, fakeStorage, dispatchedEvents, storageMap };
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('bulk alert button validation (incomplete scan, price <= 0, rsi < 0 or > 100) and submission (results vs watch)', async t => {
  const { doc, fakeStorage } = setupBrowserEnv(t);

  // Seed watchlist with 1 kr item and 1 us item to verify market-scoped 'watch' target
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([
    { exchange: 'kr', symbol: '035420', name: 'NAVER' },
    { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
  ]));

  const page1 = createDeferred();
  const page2 = createDeferred();
  deskClient.getScreener = async params => {
    if (params.offset === 0) return page1.promise;
    if (params.offset === 1) return page2.promise;
    throw new Error(`Unexpected offset ${params.offset}`);
  };

  const panel = doc.createElement('div');
  panel.id = 'screener';
  doc.body.appendChild(panel);

  const createCalls = [];
  let pendingCreate = null;
  const screener = mountScreener({
    getMarket: () => 'kr',
    createAlerts: async payload => {
      createCalls.push(structuredClone(payload));
      if (pendingCreate) return pendingCreate.promise;
      return { created: payload.instruments.length, existing: 0 };
    },
    container: panel,
  });

  const targetSelect = panel.querySelector('select[name="target"]');
  const metricSelect = panel.querySelector('select[name="metric"]');
  const conditionSelect = panel.querySelector('select[name="condition"]');
  const valueInput = panel.querySelector('input[name="value"]');
  const alertBtn = panel.querySelector('[data-alert]');
  const alertStatus = panel.querySelector('[data-alert-status]');

  // Start refresh (page 1 pending -> incomplete, 0 rows)
  screener.setActive(true);
  assert.equal(alertBtn.disabled, true);
  assert.equal(alertBtn.textContent, '0개 알림 등록');

  // Resolve page 1 with next: 1 (scan still incomplete!) and 1 row with finite close
  page1.resolve({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 3,
    withinTop100: 3,
    next: 1,
    items: [
      {
        exchange: 'kr',
        symbol: '005930',
        name: '삼성전자',
        rank: 1,
        close: 58000,
        rsi: 42.1,
        relativeVolume: 1.5,
        barTime: 1732492800,
        source: 'kis',
      },
    ],
  });
  await flushMicrotasks();

  // target === 'results' && !complete -> disabled even though 1 valid row is visible
  assert.equal(targetSelect.value, 'results');
  assert.equal(alertBtn.textContent, '1개 알림 등록');
  assert.equal(alertBtn.disabled, true, 'must stay disabled while target=results and scan is incomplete');
  alertBtn.dispatchEvent({ type: 'click' });
  assert.equal(createCalls.length, 0, 'disabled button click must not call createAlerts');

  // Switching to target === 'watch' while scan is incomplete enables button for valid RSI
  targetSelect.value = 'watch';
  targetSelect.dispatchEvent({ type: 'change' });
  assert.equal(alertBtn.textContent, '1개 알림 등록');
  assert.equal(alertBtn.disabled, false, 'target=watch does not depend on scan completion');

  // Switch back to results and complete page 2 (includes 1 valid row + 1 row with close: null)
  targetSelect.value = 'results';
  targetSelect.dispatchEvent({ type: 'change' });
  assert.equal(alertBtn.disabled, true);

  page2.resolve({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 3,
    withinTop100: 3,
    next: null,
    items: [
      {
        exchange: 'kr',
        symbol: '000660',
        name: 'SK하이닉스',
        rank: 2,
        close: 182000,
        rsi: 61.5,
        relativeVolume: 2.0,
        barTime: 1732492800,
        source: 'kis',
      },
      {
        exchange: 'kr',
        symbol: '035720',
        name: '카카오',
        rank: 3,
        close: null,
        rsi: null,
        relativeVolume: null,
        error: '데이터 부족',
      },
    ],
  });
  await flushMicrotasks();

  // Only 2 rows have finite close, scan is now complete, default rsi=50 -> enabled
  assert.equal(alertBtn.textContent, '2개 알림 등록');
  assert.equal(alertBtn.disabled, false);

  // RSI boundary validation: rsi < 0 or rsi > 100 disables; 0 and 100 enable
  valueInput.value = '-0.1';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, true, 'rsi < 0 must disable bulk alert button');

  valueInput.value = '100.1';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, true, 'rsi > 100 must disable bulk alert button');

  valueInput.value = '0';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, false, 'rsi === 0 is valid');

  valueInput.value = '100';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, false, 'rsi === 100 is valid');

  // Price validation: metric change clears value -> NaN (disabled), price <= 0 -> disabled, > 0 -> enabled
  metricSelect.value = 'price';
  metricSelect.dispatchEvent({ type: 'change' });
  assert.equal(valueInput.value, '');
  assert.equal(alertBtn.disabled, true, 'empty price must disable bulk alert button');

  valueInput.value = '0';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, true, 'price === 0 must disable bulk alert button');

  valueInput.value = '-500';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, true, 'price < 0 must disable bulk alert button');

  valueInput.value = '60000';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, false, 'price > 0 must enable bulk alert button');

  // Valid submission for target === 'results' (also checks in-flight submitting state)
  conditionSelect.value = 'greaterThan';
  const submit1 = createDeferred();
  pendingCreate = submit1;

  alertBtn.dispatchEvent({ type: 'click' });
  assert.equal(alertBtn.disabled, true, 'button must disable while submitting');
  assert.equal(alertBtn.textContent, '등록 중');
  assert.equal(createCalls.length, 1);
  assert.deepEqual(createCalls[0], {
    instruments: [
      { exchange: 'kr', symbol: '005930' },
      { exchange: 'kr', symbol: '000660' },
    ],
    interval: 'D',
    metric: 'price',
    condition: 'greaterThan',
    value: 60000,
  });

  submit1.resolve({ created: 1, existing: 1 });
  await flushMicrotasks();
  assert.equal(alertBtn.disabled, false);
  assert.equal(alertBtn.textContent, '2개 알림 등록');
  assert.equal(alertStatus.textContent, '새로 등록 1개 · 기존 알림 1개');

  // Valid submission for target === 'watch' (only current market 'kr' watchlist item)
  pendingCreate = null;
  targetSelect.value = 'watch';
  targetSelect.dispatchEvent({ type: 'change' });
  metricSelect.value = 'rsi';
  metricSelect.dispatchEvent({ type: 'change' });
  conditionSelect.value = 'crossingDown';
  valueInput.value = '30';
  valueInput.dispatchEvent({ type: 'input' });

  assert.equal(alertBtn.disabled, false);
  assert.equal(alertBtn.textContent, '1개 알림 등록');

  alertBtn.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.equal(createCalls.length, 2);
  assert.deepEqual(createCalls[1], {
    instruments: [{ exchange: 'kr', symbol: '035420' }],
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingDown',
    value: 30,
  });
  assert.equal(alertStatus.textContent, '새로 등록 1개 · 기존 알림 0개');

  screener.destroy();
});

test('watchlist 100-item per-market cap shows cap message without mutating localStorage', async t => {
  const { doc, fakeStorage, dispatchedEvents } = setupBrowserEnv(t);

  // Seed 100 kr items + 1 us item (total 101 across markets, 100 in kr)
  const seededWatchlist = [];
  for (let i = 1; i <= 100; i++) {
    seededWatchlist.push({
      exchange: 'kr',
      symbol: String(i).padStart(6, '0'),
      name: `종목${i}`,
    });
  }
  seededWatchlist.push({ exchange: 'us', symbol: 'MSFT', name: 'Microsoft' });
  const initialRaw = JSON.stringify(seededWatchlist);
  fakeStorage.setItem(WATCH_KEY, initialRaw);
  const callsAfterSeed = fakeStorage.getSetItemCalls();

  deskClient.getScreener = async params => {
    if (params.group === 'us') {
      return {
        asOf: 1732500000,
        rankedAt: '2026-11-25T00:00:00Z',
        total: 1,
        withinTop100: 1,
        next: null,
        items: [
          {
            exchange: 'us',
            symbol: 'AAPL',
            name: 'Apple',
            rank: 1,
            close: 230,
            rsi: 55,
            relativeVolume: 1.2,
            barTime: 1732492800,
            source: 'nasdaq',
          },
        ],
      };
    }
    return {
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
          rsi: 45,
          relativeVolume: 1.4,
          barTime: 1732492800,
          source: 'kis',
        },
        {
          exchange: 'kr',
          symbol: '000001',
          name: '종목1',
          rank: 2,
          close: 10000,
          rsi: 50,
          relativeVolume: 1.0,
          barTime: 1732492800,
          source: 'kis',
        },
      ],
    };
  };

  const panel = doc.createElement('div');
  panel.id = 'screener';
  doc.body.appendChild(panel);

  const screener = mountScreener({
    getMarket: () => 'kr',
    createAlerts: async () => ({ created: 0, existing: 0 }),
    container: panel,
  });

  screener.setActive(true);
  await flushMicrotasks();

  // Attempt to add 101st kr item -> blocked with exact message, localStorage untouched
  const starNewKr = panel.querySelector('tr[data-key="kr/005930"] .scan-star');
  assert.equal(starNewKr.textContent, '☆');
  starNewKr.dispatchEvent({ type: 'click' });

  assert.equal(panel.querySelector('[data-progress]').textContent, '시장별 관심종목은 최대 100개입니다.');
  assert.equal(fakeStorage.getItem(WATCH_KEY), initialRaw, 'localStorage must not be mutated when cap is hit');
  assert.equal(fakeStorage.getSetItemCalls(), callsAfterSeed, 'setItem must not be called when cap is hit');
  assert.equal(dispatchedEvents.length, 0, 'desk:watchlist-changed must not be dispatched when cap is hit');
  assert.equal(panel.querySelector('tr[data-key="kr/005930"] .scan-star').textContent, '☆');

  // Switch to us market -> cap is per-market (us only has 1 item), so adding AAPL succeeds
  const marketSelect = panel.querySelector('select[name="market"]');
  marketSelect.value = 'us';
  marketSelect.dispatchEvent({ type: 'change' });
  await flushMicrotasks();

  const starUs = panel.querySelector('tr[data-key="us/AAPL"] .scan-star');
  starUs.dispatchEvent({ type: 'click' });
  assert.equal(fakeStorage.getSetItemCalls(), callsAfterSeed + 1);
  const afterUsAdd = JSON.parse(fakeStorage.getItem(WATCH_KEY));
  assert.equal(afterUsAdd.length, 102);
  assert.ok(afterUsAdd.some(item => item.exchange === 'us' && item.symbol === 'AAPL'));

  // Switch back to kr: removing 1 existing kr item works, then adding kr/005930 works
  marketSelect.value = 'kr';
  marketSelect.dispatchEvent({ type: 'change' });
  await flushMicrotasks();

  panel.querySelector('tr[data-key="kr/000001"] .scan-star').dispatchEvent({ type: 'click' });
  panel.querySelector('tr[data-key="kr/005930"] .scan-star').dispatchEvent({ type: 'click' });
  const afterKrSwap = JSON.parse(fakeStorage.getItem(WATCH_KEY));
  assert.equal(afterKrSwap.filter(i => i.exchange === 'kr').length, 100);
  assert.ok(afterKrSwap.some(i => i.exchange === 'kr' && i.symbol === '005930'));
  assert.ok(!afterKrSwap.some(i => i.exchange === 'kr' && i.symbol === '000001'));

  screener.destroy();
});

test('destroy() aborts in-flight screener.page pagination, removes window listeners, and ignores subsequent calls', async t => {
  const { doc, fakeWindow, fakeStorage } = setupBrowserEnv(t);

  const page1 = createDeferred();
  const page2 = createDeferred();
  const calls = [];

  deskClient.getScreener = (params, opts) => {
    calls.push({ params: structuredClone(params), signal: opts?.signal });
    if (params.offset === 0) return page1.promise;
    if (params.offset === 1) return page2.promise;
    return Promise.reject(new Error(`Unexpected offset ${params.offset}`));
  };

  const toggle = doc.createElement('button');
  toggle.id = 'screener-toggle';
  const panel = doc.createElement('div');
  panel.id = 'screener';
  panel.hidden = true;
  doc.body.append(toggle, panel);

  const screener = mountScreener({
    getMarket: () => 'kr',
    createAlerts: async () => ({ created: 0, existing: 0 }),
    container: panel,
  });

  assert.equal(fakeWindow.listenerCount('desk:watchlist-changed'), 1);
  assert.equal(fakeWindow.listenerCount('storage'), 1);
  assert.equal(toggle.listenerCount('click'), 1);
  assert.equal(panel.listenerCount('keydown'), 1);

  // Open via toggle -> triggers page 1
  toggle.dispatchEvent({ type: 'click' });
  assert.equal(panel.hidden, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);

  // Resolve page 1 with next: 1 -> page 2 starts and is in-flight
  page1.resolve({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 3,
    withinTop100: 3,
    next: 1,
    items: [
      {
        exchange: 'kr',
        symbol: '005930',
        name: '삼성전자',
        rank: 1,
        close: 58000,
        rsi: 45,
        relativeVolume: 1.4,
        barTime: 1732492800,
        source: 'kis',
      },
    ],
  });
  await flushMicrotasks();

  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.offset, 1);
  assert.equal(calls[1].signal.aborted, false);

  let abortEventCount = 0;
  calls[1].signal.addEventListener('abort', () => {
    abortEventCount += 1;
  });

  // Destroy while page 2 is still in-flight
  screener.destroy();

  assert.equal(calls[1].signal.aborted, true, 'destroy() must abort in-flight screener.page signal');
  assert.equal(abortEventCount, 1);
  assert.equal(fakeWindow.listenerCount('desk:watchlist-changed'), 0);
  assert.equal(fakeWindow.listenerCount('storage'), 0);
  assert.equal(toggle.listenerCount('click'), 0);
  assert.equal(panel.listenerCount('keydown'), 0);
  assert.equal(panel.children.length, 0);

  // Resolving in-flight page 2 after destroy must not request page 3 or re-render DOM
  page2.resolve({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 3,
    withinTop100: 3,
    next: 2,
    items: [
      {
        exchange: 'kr',
        symbol: '000660',
        name: 'SK하이닉스',
        rank: 2,
        close: 182000,
        rsi: 60,
        relativeVolume: 1.9,
        barTime: 1732492800,
        source: 'kis',
      },
    ],
  });
  await flushMicrotasks();
  assert.equal(calls.length, 2, 'must not paginate further after destroy()');
  assert.equal(panel.children.length, 0);

  // Subsequent window events and API calls must be ignored
  fakeStorage.setItem(WATCH_KEY, JSON.stringify([{ exchange: 'kr', symbol: '005930', name: '삼성전자' }]));
  fakeWindow.dispatchEvent({ type: 'desk:watchlist-changed' });
  fakeWindow.dispatchEvent({ type: 'storage', key: WATCH_KEY });
  screener.setActive(true);
  screener.setActive(false);
  await screener.refresh();
  screener.destroy();
  await flushMicrotasks();

  assert.equal(calls.length, 2, 'subsequent setActive/refresh calls must be ignored after destroy()');
  assert.equal(panel.children.length, 0);
});
