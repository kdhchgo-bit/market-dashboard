import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/book.js') {
      return { shortCircuit: true, url: bookUrl };
    }
    return nextResolve(specifier, context);
  },
});

const { mountOrderHistory } = await import('../src/order-history.js');
const { deskClient } = await import('../src/desk-client.js');

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);
const fmt = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 8 });
const pad = n => String(n).padStart(2, '0');

function toLocalInput(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toDatasetKey(attrName) {
  return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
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
        const key = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, key)) {
          hasAttr = true;
          actual = String(el.dataset[key]);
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
  return selector.split(',').some(sel => {
    const parts = sel.trim().split(/\s+/);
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
          if (stack[i].tagName === 'SELECT') stack[i]._syncDefaultValue();
          stack.length = i;
          break;
        }
      }
    } else if (openTag) {
      const node = doc.createElement(openTag);
      if (attrText && attrText.trim()) parseAttributes(attrText, node);
      parent.appendChild(node);
      if (!VOID_TAGS.has(node.tagName)) stack.push(node);
    } else if (text && text.trim() !== '') {
      parent.appendChild(doc.createTextNode(text));
    }
  }
}

function createFakeDom({ canvasWidth = 480, canvasHeight = 240, dpr = 1 } = {}) {
  const resizeObservers = [];

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    add(...tokens) {
      for (const t of tokens) if (t) this._set.add(t);
    }
    remove(...tokens) {
      for (const t of tokens) this._set.delete(t);
    }
    contains(t) {
      return this._set.has(t);
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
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
      this.open = false;
      this.type = '';
      this._value = '';
      this.selected = false;
      this._id = '';
      this._text = '';
      this._listeners = new Map();
      this.clientWidth = this.tagName === 'CANVAS' ? canvasWidth : 480;
      this.clientHeight = this.tagName === 'CANVAS' ? canvasHeight : 240;
      this.width = 0;
      this.height = 0;
      this._ctx = null;
      this._rect = { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    }

    get id() {
      return this._id;
    }
    set id(val) {
      this._id = String(val ?? '');
    }
    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._sync(val);
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = String(val ?? '');
    }
    get innerHTML() {
      return '';
    }
    set innerHTML(val) {
      this.replaceChildren();
      if (val) parseHtmlInto(this, String(val), this.ownerDocument);
    }
    get options() {
      return this.children.filter(c => c.tagName === 'OPTION');
    }
    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.options;
        if (opts.some(o => o.value === this._value)) return this._value;
        const selected = opts.find(o => o.selected);
        return selected ? selected.value : (opts[0]?.value ?? this._value);
      }
      return this._value;
    }
    set value(val) {
      this._value = String(val ?? '');
      if (this.tagName === 'SELECT') {
        for (const o of this.options) o.selected = o.value === this._value;
      }
    }
    _syncDefaultValue() {
      const opts = this.options;
      const sel = opts.find(o => o.selected) ?? opts[0];
      if (sel) this._value = sel.value;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'class') this.className = str;
      if (name === 'type') this.type = str;
      if (name === 'value') this._value = str;
      if (name === 'hidden') this.hidden = true;
      if (name === 'disabled') this.disabled = true;
      if (name === 'selected') this.selected = true;
      if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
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
      for (const n of nodes) this.appendChild(n);
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      this._text = '';
      for (const n of nodes) this.appendChild(n);
      if (this.tagName === 'SELECT') this._syncDefaultValue();
    }
    getBoundingClientRect() {
      return { ...this._rect };
    }
    getContext(kind) {
      if (kind !== '2d') return null;
      if (!this._ctx) {
        const ops = [];
        this._ctx = {
          ops,
          fillStyle: '',
          strokeStyle: '',
          font: '',
          scale(x, y) { ops.push(['scale', x, y]); },
          fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, this.fillStyle]); },
          fillText(text, x, y) { ops.push(['fillText', String(text), x, y]); },
          strokeRect(x, y, w, h) { ops.push(['strokeRect', x, y, w, h]); },
          clearRect(x, y, w, h) { ops.push(['clearRect', x, y, w, h]); },
        };
      }
      return this._ctx;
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
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopPropagationCalled = true; },
        ...event,
      };
      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const propHandler = node[`on${evt.type}`];
        if (typeof propHandler === 'function') propHandler(evt);
        const handlers = node._listeners.get(evt.type);
        if (handlers) {
          for (const fn of [...handlers]) fn(evt);
        }
        if (evt.stopPropagationCalled) break;
        node = node.parentNode;
      }
      return !evt.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    matches(selector) {
      return matchesSelector(this, selector);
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
    hidden: false,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const n = new FakeNode('#text', doc, 3);
      n._text = text;
      return n;
    },
    createDocumentFragment() {
      return new FakeNode('#fragment', doc, 11);
    },
    querySelector(selector) {
      return doc.body.querySelector(selector);
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = { devicePixelRatio: dpr };

  class FakeOption extends FakeNode {
    constructor(text = '', value = '', defaultSelected = false, selected = false) {
      super('option', doc, 1);
      this.textContent = text;
      this._value = String(value);
      this.selected = Boolean(defaultSelected || selected);
    }
  }

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = new Set();
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.observed.add(target);
    }
    disconnect() {
      this.disconnected = true;
      this.observed.clear();
    }
    trigger() {
      if (!this.disconnected) this.cb([]);
    }
  }

  return { doc, win, FakeOption, FakeResizeObserver, resizeObservers };
}

function installGlobals(t, env) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.document = env.doc;
  globalThis.window = env.win;
  globalThis.Option = env.FakeOption;
  globalThis.ResizeObserver = env.FakeResizeObserver;
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.Option = prev.Option;
    globalThis.ResizeObserver = prev.ResizeObserver;
  });
}

function installFakeIntervals(t) {
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  let nextId = 1;
  const active = new Map();
  const cleared = [];

  globalThis.setInterval = (fn, ms, ...args) => {
    const id = nextId++;
    active.set(id, { id, fn, ms, args });
    return id;
  };
  globalThis.clearInterval = id => {
    if (id !== undefined) cleared.push(id);
    active.delete(id);
  };
  t.after(() => {
    active.clear();
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  });

  return {
    active,
    cleared,
    tickAll() {
      for (const entry of [...active.values()]) {
        entry.fn(...entry.args);
      }
    },
  };
}

function stubDeskClient(t, overrides) {
  const originals = {};
  for (const [key, fn] of Object.entries(overrides)) {
    originals[key] = deskClient[key];
    deskClient[key] = fn;
  }
  t.after(() => {
    for (const [key, fn] of Object.entries(originals)) {
      deskClient[key] = fn;
    }
  });
}

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));

test('dock mode mounts inside host container, shows recording status, and surfaces 4-symbol cap error on setOrderHistoryRecording reject', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc } = env;

  const legacyPanel = doc.createElement('section');
  legacyPanel.id = 'order-history';
  const legacyToggle = doc.createElement('button');
  legacyToggle.id = 'order-history-toggle';
  const dockHost = doc.createElement('section');
  dockHost.id = 'dock-order-history';
  doc.body.append(legacyPanel, legacyToggle, dockHost);

  let enabledState = false;
  const recordingCalls = [];
  const baseMin = Math.floor(Date.now() / 60000) * 60;

  stubDeskClient(t, {
    async getOrderHistory(params) {
      return {
        enabled: enabledState,
        from: params.from,
        to: params.to,
        bookStatus: '호가 정상',
        tradeStatus: '체결 지연 표본',
        gapAt: null,
        error: null,
        instruments: [{ market: 'kr', symbol: '005930' }],
        books: [{ time: baseMin - 30, bids: [[71000, 120]], asks: [[71100, 90]] }],
        bars: [{ time: baseMin - 60, buy: 40, sell: 15, unknown: 5 }],
      };
    },
    async setOrderHistoryRecording(params) {
      recordingCalls.push(params);
      if (recordingCalls.length === 1) {
        enabledState = params.enabled;
        return { ok: true, enabled: enabledState };
      }
      throw new Error('최대 4종목까지만 동시에 기록할 수 있습니다.');
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), dockHost);
  assert.equal(dockHost.classList.contains('order-history-panel'), true);
  assert.equal(legacyPanel.children.length, 0);
  assert.equal(legacyToggle.listenerCount('click'), 0);

  const recordBtn = dockHost.querySelector('[data-record]');
  const statusEl = dockHost.querySelector('[data-status]');
  const sourceEl = dockHost.querySelector('[data-source]');
  assert.ok(recordBtn);
  assert.ok(statusEl);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');

  ctrl.setActive(true);
  await flushMicrotasks();

  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(recordBtn.textContent, '기록 켜기');
  assert.equal(statusEl.textContent, '기록 꺼짐 · 호가 정상 · 체결 지연 표본 · 조회한 호가 1개');
  assert.match(sourceEl.textContent, /Npay 10호가 수신 시각/);

  // Enable recording succeeds and refreshes status
  recordBtn.click();
  await flushMicrotasks();
  assert.deepEqual(recordingCalls[0], { market: 'kr', symbol: '005930', enabled: true });
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(recordBtn.textContent, '기록 끄기');
  assert.equal(statusEl.textContent, '백그라운드 기록 중 · 호가 정상 · 체결 지연 표본 · 조회한 호가 1개');

  // Next toggle rejects with 4-symbol cap error: displays error and keeps state intact
  recordBtn.click();
  await flushMicrotasks();
  assert.equal(recordingCalls.length, 2);
  assert.equal(statusEl.textContent, '최대 4종목까지만 동시에 기록할 수 있습니다.');
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(recordBtn.textContent, '기록 끄기');

  ctrl.destroy();
});

test('minute selection & time-range query use minute-aligned bounds and render book/bar/level tables via textContent', async t => {
  const env = createFakeDom({ canvasWidth: 500, canvasHeight: 240 });
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc } = env;

  const dockHost = doc.createElement('div');
  doc.body.append(dockHost);

  const readCalls = [];
  const fixedToMin = Math.floor(new Date('2026-11-26T10:30:00').getTime() / 60000) * 60;

  stubDeskClient(t, {
    async getOrderHistory(params) {
      readCalls.push(params);
      if (params.minute !== undefined) {
        const isFirstMin = params.minute === params.to - 60 && params.minute === fixedToMin - 120;
        return {
          levels: isFirstMin
            ? [
                { price: 185.5, sell: 12, buy: 30, unknown: 4 },
                { price: 185.0, sell: 0, buy: 0, unknown: 7 },
              ]
            : [{ price: 186.25, sell: 25, buy: 10, unknown: 2 }],
        };
      }
      return {
        enabled: true,
        from: params.from,
        to: params.to,
        bookStatus: '정상',
        tradeStatus: '정상',
        gapAt: null,
        error: null,
        instruments: [
          { market: 'kr', symbol: '005930' },
          { market: 'us', symbol: 'AAPL' },
        ],
        books: [
          { time: params.from + 60, bids: [[185.0, 200], [184.5, 100]], asks: [[185.5, 150], [186.0, 80]] },
          { time: params.to - 60, bids: [[185.2, 310]], asks: [[185.6, 120]] },
        ],
        bars: [
          { time: params.to - 120, buy: 30, sell: 12, unknown: 4 },
          { time: params.to - 60, buy: 10, sell: 25, unknown: 2 },
        ],
      };
    },
  });

  const ctrl = mountOrderHistory({ exchange: () => 'kr', symbol: () => '005930' }, dockHost);
  const scope = dockHost.querySelector('[data-scope]');
  const endInput = dockHost.querySelector('[data-end]');
  const rangeSelect = dockHost.querySelector('[data-range]');
  const form = dockHost.querySelector('form');
  const latestBtn = dockHost.querySelector('[data-latest]');
  const canvas = dockHost.querySelector('canvas');
  const quoteEl = dockHost.querySelector('[data-quote]');
  const summaryEl = dockHost.querySelector('[data-summary]');
  const statusEl = dockHost.querySelector('[data-status]');
  const sourceEl = dockHost.querySelector('[data-source]');
  const details = dockHost.querySelector('details');
  const tbody = dockHost.querySelector('tbody');

  ctrl.setActive(true);
  await flushMicrotasks();

  // Initial query has minute-aligned bounds for default 60m range
  assert.equal(readCalls.length, 1);
  assert.equal(readCalls[0].from % 60, 0);
  assert.equal(readCalls[0].to % 60, 0);
  assert.equal(readCalls[0].to - readCalls[0].from, 3600);

  // Switch instrument to us/AAPL and submit custom minute + 30m range
  scope.value = 'us/AAPL';
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  assert.equal(readCalls.at(-1).market, 'us');
  assert.equal(readCalls.at(-1).symbol, 'AAPL');
  assert.match(sourceEl.textContent, /Cboe EDGX 호가 수신 시각/);

  endInput.value = toLocalInput(fixedToMin * 1000);
  endInput.dispatchEvent({ type: 'input', target: endInput });
  rangeSelect.value = '30';
  form.dispatchEvent({ type: 'submit', target: form });
  await flushMicrotasks();

  const rangeQuery = readCalls.at(-1);
  assert.equal(rangeQuery.market, 'us');
  assert.equal(rangeQuery.symbol, 'AAPL');
  assert.equal(rangeQuery.to, fixedToMin);
  assert.equal(rangeQuery.from, fixedToMin - 1800);
  assert.equal(rangeQuery.from % 60, 0);
  assert.equal(rangeQuery.to % 60, 0);

  // Book count & canvas rendering
  assert.match(statusEl.textContent, /조회한 호가 2개/);
  const ctx = canvas.getContext('2d');
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '호가 잔량'));
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '체결 델타'));
  assert.ok(ctx.ops.some(op => op[0] === 'fillRect'));

  // Pointermove over second book column renders bid/ask quote via textContent; pointerleave restores hint
  const secondBookX = 10 + ((fixedToMin - 55) - rangeQuery.from) / (rangeQuery.to - rangeQuery.from) * (500 - 76 - 10);
  canvas.dispatchEvent({ type: 'pointermove', clientX: secondBookX, clientY: 120, target: canvas });
  assert.match(quoteEl.textContent, /수신 ·/);
  assert.match(quoteEl.textContent, /잔량/);
  canvas.dispatchEvent({ type: 'pointerleave', target: canvas });
  assert.match(quoteEl.textContent, /초록은 매수/);

  // Initial selected bar is the last bar (fixedToMin - 60)
  assert.match(summaryEl.textContent, /체결량 37 · 매수 10 · 매도 25 · 미분류 2 · 델타 -15/);

  // Open details -> loads minute level table via textContent
  details.open = true;
  details.dispatchEvent({ type: 'toggle', target: details });
  await flushMicrotasks();

  const detailCall1 = readCalls.at(-1);
  assert.deepEqual(detailCall1, {
    market: 'us',
    symbol: 'AAPL',
    from: fixedToMin - 60,
    to: fixedToMin,
    minute: fixedToMin - 60,
  });
  assert.equal(tbody.children.length, 1);
  assert.deepEqual(
    tbody.children[0].children.map(td => td.textContent),
    [fmt.format(186.25), '25', '10', '2', '-15'],
  );
  assert.equal(tbody.children[0].children[0].children.length, 0);

  // ArrowLeft moves selection to fixedToMin - 120 and updates summary + level table
  canvas.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', target: canvas });
  await flushMicrotasks();

  assert.match(summaryEl.textContent, /체결량 46 · 매수 30 · 매도 12 · 미분류 4 · 델타 18/);
  const detailCall2 = readCalls.at(-1);
  assert.equal(detailCall2.minute, fixedToMin - 120);
  assert.equal(detailCall2.from, fixedToMin - 120);
  assert.equal(detailCall2.to, fixedToMin - 60);
  assert.equal(tbody.children.length, 2);
  assert.deepEqual(
    tbody.children[0].children.map(td => td.textContent),
    [fmt.format(185.5), '12', '30', '4', '18'],
  );
  assert.deepEqual(
    tbody.children[1].children.map(td => td.textContent),
    [fmt.format(185.0), '0', '0', '7', '—'],
  );

  // Click on canvas selects another minute (e.g., earlier minute with no bar)
  canvas.dispatchEvent({ type: 'click', clientX: 20, clientY: 100, target: canvas });
  await flushMicrotasks();
  assert.match(summaryEl.textContent, /기록된 체결 없음/);
  assert.equal(tbody.children.length, 0);

  // Latest button returns to minute-aligned current window (and reloads detail because details.open is true)
  const callsBeforeLatest = readCalls.length;
  latestBtn.click();
  await flushMicrotasks();
  const latestRangeQuery = readCalls.slice(callsBeforeLatest).find(c => c.minute === undefined);
  assert.ok(latestRangeQuery);
  assert.equal(latestRangeQuery.from % 60, 0);
  assert.equal(latestRangeQuery.to % 60, 0);
  assert.equal(latestRangeQuery.to - latestRangeQuery.from, 1800);

  ctrl.destroy();
});

test('setActive(false) and destroy() stop polling timers, abort in-flight requests, and clean up listeners/observers', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const intervals = installFakeIntervals(t);
  const { doc, resizeObservers } = env;

  const dockHost = doc.createElement('section');
  doc.body.append(dockHost);

  const pending = [];
  let resolveNextImmediately = true;

  stubDeskClient(t, {
    getOrderHistory(params, opts) {
      if (resolveNextImmediately) {
        return Promise.resolve({
          enabled: true,
          from: params.from,
          to: params.to,
          instruments: [{ market: 'kr', symbol: '005930' }],
          books: [],
          bars: [{ time: params.to - 60, buy: 5, sell: 2, unknown: 0 }],
        });
      }
      const d = createDeferred();
      const entry = { params, signal: opts?.signal, deferred: d, aborted: false };
      opts?.signal?.addEventListener('abort', () => {
        entry.aborted = true;
      });
      pending.push(entry);
      return d.promise;
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), dockHost);
  const statusEl = dockHost.querySelector('[data-status]');

  assert.equal(resizeObservers.length, 1);
  assert.equal(resizeObservers[0].observed.size, 1);

  ctrl.setActive(true);
  await flushMicrotasks();
  assert.equal(intervals.active.size, 1);
  assert.equal([...intervals.active.values()][0].ms, 15000);

  // Polling tick triggers another query when enabled & active
  resolveNextImmediately = false;
  intervals.tickAll();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].aborted, false);

  // setActive(false) clears interval and aborts in-flight request
  ctrl.setActive(false);
  assert.equal(intervals.active.size, 0);
  assert.equal(intervals.cleared.length >= 1, true);
  assert.equal(pending[0].aborted, true);

  // Stale response resolving after setActive(false) must not overwrite status
  const statusBeforeStale = statusEl.textContent;
  pending[0].deferred.resolve({
    enabled: false,
    from: 0,
    to: 60,
    instruments: [],
    books: [],
    bars: [],
  });
  await flushMicrotasks();
  assert.equal(statusEl.textContent, statusBeforeStale);

  // refresh() while inactive must not issue requests
  ctrl.refresh();
  assert.equal(pending.length, 1);

  // Re-activate, start another pending request, then destroy()
  ctrl.setActive(true);
  assert.equal(intervals.active.size, 1);
  assert.equal(pending.length, 2);
  assert.equal(pending[1].aborted, false);

  ctrl.destroy();
  assert.equal(intervals.active.size, 0);
  assert.equal(pending[1].aborted, true);
  assert.equal(resizeObservers[0].disconnected, true);
  assert.equal(resizeObservers[0].observed.size, 0);
  assert.equal(dockHost.children.length, 0);

  // ResizeObserver trigger & late resolution after destroy must be safe no-ops
  assert.doesNotThrow(() => {
    resizeObservers[0].trigger();
    ctrl.refresh();
    ctrl.setActive(false);
  });
  pending[1].deferred.resolve({
    enabled: false,
    from: 0,
    to: 60,
    instruments: [],
    books: [],
    bars: [],
  });
  await flushMicrotasks();
  assert.equal(dockHost.children.length, 0);
});
