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

function createFakeDom({ canvasWidth = 420, canvasHeight = 220, dpr = 1 } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const byId = new Map();
  const resizeObservers = [];

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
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
      this.clientWidth = this.tagName === 'CANVAS' ? canvasWidth : 420;
      this.clientHeight = this.tagName === 'CANVAS' ? canvasHeight : 220;
      this.width = 0;
      this.height = 0;
      this._ctx = null;
      this._noContext = false;
      this._rect = {
        left: 0,
        top: 0,
        width: this.clientWidth,
        height: this.clientHeight,
      };
    }

    get id() {
      return this._id;
    }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val ?? '');
      if (this._id) byId.set(this._id, this);
    }
    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._syncFromString(val);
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
    get text() {
      return this.textContent;
    }
    set text(val) {
      this.textContent = val;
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
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
      if (name === 'disabled') this.disabled = false;
      if (name.startsWith('data-')) delete this.dataset[toDatasetKey(name)];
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
      if (kind !== '2d' || this._noContext) return null;
      if (!this._ctx) {
        const ops = [];
        this._ctx = {
          ops,
          fillStyle: '',
          strokeStyle: '',
          font: '',
          scale(x, y) { ops.push(['scale', x, y]); },
          fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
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
    activeElement: null,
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
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    querySelector(selector) {
      return doc.body.querySelector(selector);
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

  const win = {
    devicePixelRatio: dpr,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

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

// ---------------------------------------------------------------------------
// 1. mountOrderHistory: empty/null books & fills, 0x0/resized canvas, setActive
// ---------------------------------------------------------------------------

test('mountOrderHistory returns safe no-op controller when panel is missing', t => {
  const env = createFakeDom();
  installGlobals(t, env);

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }));
  assert.doesNotThrow(() => {
    ctrl.setActive(true);
    ctrl.refresh();
    ctrl.setActive(false);
    ctrl.destroy();
  });
});

test('mountOrderHistory renders empty books & fills cleanly and handles null books/bars without stuck state', async t => {
  const env = createFakeDom({ canvasWidth: 420, canvasHeight: 220 });
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc } = env;

  const container = doc.createElement('section');
  doc.body.append(container);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  const requests = [];
  let mode = 'empty';

  stubDeskClient(t, {
    async getOrderHistory(params, opts) {
      requests.push({ params, signal: opts?.signal });
      if (mode === 'null-arrays') {
        return {
          enabled: false,
          from: fromSec,
          to: nowMin,
          instruments: [],
          books: null,
          bars: null,
        };
      }
      return {
        enabled: false,
        from: fromSec,
        to: nowMin,
        bookStatus: null,
        tradeStatus: null,
        gapAt: null,
        error: null,
        instruments: [],
        books: [],
        bars: [],
      };
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), container);
  const recordBtn = container.querySelector('[data-record]');
  const statusEl = container.querySelector('[data-status]');
  const summaryEl = container.querySelector('[data-summary]');
  const quoteEl = container.querySelector('[data-quote]');
  const canvas = container.querySelector('canvas');
  const details = container.querySelector('details');
  const tbody = container.querySelector('tbody');

  ctrl.setActive(true);
  await flushMicrotasks();

  assert.equal(requests.length, 1);
  assert.equal(statusEl.textContent, '기록 꺼짐 · 조회한 호가 0개');
  assert.match(summaryEl.textContent, /기록된 체결 없음/);
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');

  const ctx = canvas.getContext('2d');
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '이 구간에 저장된 호가가 없습니다.'));
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '체결 델타'));

  // Opening details when bars are empty must not issue a minute detail query
  details.open = true;
  details.dispatchEvent({ type: 'toggle', target: details });
  await flushMicrotasks();
  assert.equal(requests.length, 1);
  assert.equal(tbody.children.length, 0);

  // Pointer move over empty-book canvas preserves default quote hint
  canvas.dispatchEvent({ type: 'pointermove', clientX: 50, clientY: 40, target: canvas });
  assert.match(quoteEl.textContent, /초록은 매수/);

  // Null books/bars payload is caught inside query() without unhandled rejection or stuck listing lock
  mode = 'null-arrays';
  ctrl.refresh();
  await flushMicrotasks();
  assert.equal(requests.length, 2);
  assert.ok(statusEl.textContent.length > 0);
  assert.equal(recordBtn.disabled, false);

  // Subsequent valid empty refresh succeeds cleanly
  mode = 'empty';
  ctrl.refresh();
  await flushMicrotasks();
  assert.equal(requests.length, 3);
  assert.equal(statusEl.textContent, '기록 꺼짐 · 조회한 호가 0개');

  ctrl.destroy();
});

test('mountOrderHistory guards 0x0 / null-context canvas bounds and re-draws accurately on ResizeObserver resize', async t => {
  const env = createFakeDom({ canvasWidth: 0, canvasHeight: 0, dpr: 2 });
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc, win, resizeObservers } = env;

  const container = doc.createElement('section');
  doc.body.append(container);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;

  stubDeskClient(t, {
    async getOrderHistory() {
      return {
        enabled: true,
        from: fromSec,
        to: nowMin,
        instruments: [{ market: 'kr', symbol: '005930' }],
        books: [
          { time: fromSec + 120, bids: [[100, 10], [99, 5]], asks: [[102, 8], [103, 4]] },
        ],
        bars: [
          { time: fromSec + 120, buy: 12, sell: 4, unknown: 0 },
        ],
      };
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), container);
  const canvas = container.querySelector('canvas');
  const quoteEl = container.querySelector('[data-quote]');
  const summaryEl = container.querySelector('[data-summary]');
  const observer = resizeObservers.at(-1);

  // Initial mount with 0x0 canvas skips draw() without errors
  ctrl.setActive(true);
  await flushMicrotasks();

  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
  const ctx = canvas.getContext('2d');
  assert.equal(ctx.ops.some(op => op[0] === 'scale'), false);
  assert.equal(ctx.ops.some(op => op[0] === 'fillRect'), false);

  // Pointer & click events before chartAxis exists are safe no-ops
  const summaryBefore = summaryEl.textContent;
  canvas.dispatchEvent({ type: 'click', clientX: 50, clientY: 40, target: canvas });
  canvas.dispatchEvent({ type: 'pointermove', clientX: 50, clientY: 40, target: canvas });
  assert.equal(summaryEl.textContent, summaryBefore);
  assert.match(quoteEl.textContent, /초록은 매수/);

  // Width > 0, height = 0 also returns early
  canvas.clientWidth = 300;
  canvas.clientHeight = 0;
  observer.trigger();
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);

  // Missing 2d context exits cleanly
  canvas.clientWidth = 300;
  canvas.clientHeight = 200;
  canvas._noContext = true;
  assert.doesNotThrow(() => observer.trigger());
  canvas._noContext = false;

  // Resize from 0x0 to 480x260 with dpr=2 renders scaled canvas and enables chartAxis
  ctx.ops.length = 0;
  canvas.clientWidth = 480;
  canvas.clientHeight = 260;
  canvas._rect = { left: 0, top: 0, width: 480, height: 260 };
  observer.trigger();

  assert.equal(canvas.width, 960);
  assert.equal(canvas.height, 520);
  assert.deepEqual(ctx.ops.find(op => op[0] === 'scale'), ['scale', 2, 2]);
  const bgRect = ctx.ops.find(op => op[0] === 'fillRect');
  assert.deepEqual(bgRect, ['fillRect', 0, 0, 480, 260]);
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '호가 잔량'));
  assert.ok(ctx.ops.some(op => op[0] === 'strokeRect'), 'selected minute outline should be drawn');

  // Verify bookAt bounds: left=10, right=480-76=404 -> out-of-bounds falls back to hint
  canvas.dispatchEvent({ type: 'pointermove', clientX: 5, clientY: 50, target: canvas });
  assert.match(quoteEl.textContent, /초록은 매수/);
  canvas.dispatchEvent({ type: 'pointermove', clientX: 405, clientY: 50, target: canvas });
  assert.match(quoteEl.textContent, /초록은 매수/);

  // In-bounds pointermove at book timestamp x shows quote info or "no saved quote"
  const bookX = 10 + (120 / 3600) * (404 - 10) + 1;
  canvas.dispatchEvent({ type: 'pointermove', clientX: bookX, clientY: 80, target: canvas });
  assert.match(quoteEl.textContent, /수신 ·/);

  // Narrow width clamping (width=40 -> right = max(11, -36) = 11) does not throw
  ctx.ops.length = 0;
  win.devicePixelRatio = 1;
  canvas.clientWidth = 40;
  canvas.clientHeight = 100;
  canvas._rect = { left: 0, top: 0, width: 40, height: 100 };
  observer.trigger();
  assert.equal(canvas.width, 40);
  assert.equal(canvas.height, 100);
  assert.deepEqual(ctx.ops.find(op => op[0] === 'fillRect'), ['fillRect', 0, 0, 40, 100]);

  ctrl.destroy();
});

test('mountOrderHistory setActive(true/false) controls refresh, polling timer, and in-flight request suppression', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const timers = installFakeIntervals(t);
  const { doc } = env;

  const container = doc.createElement('section');
  container.id = 'order-history';
  const legacyToggle = doc.createElement('button');
  legacyToggle.id = 'order-history-toggle';
  doc.body.append(container, legacyToggle);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  const calls = [];
  let nextEnabled = true;
  let deferredNext = null;

  stubDeskClient(t, {
    getOrderHistory(params, opts) {
      const entry = { params, signal: opts?.signal };
      calls.push(entry);
      if (deferredNext) {
        const d = deferredNext;
        deferredNext = null;
        return d.promise;
      }
      return Promise.resolve({
        enabled: nextEnabled,
        from: fromSec,
        to: nowMin,
        instruments: [{ market: 'kr', symbol: '005930' }],
        books: [],
        bars: [{ time: fromSec + 60, buy: 5, sell: 2, unknown: 0 }],
      });
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }));
  const statusEl = container.querySelector('[data-status]');
  const form = container.querySelector('form');
  const endInput = container.querySelector('[data-end]');
  const latestBtn = container.querySelector('[data-latest]');
  const scope = container.querySelector('[data-scope]');

  // While inactive: refresh(), form submit, and setActive(false) are suppressed
  ctrl.refresh();
  form.dispatchEvent({ type: 'submit', target: form });
  ctrl.setActive(false);
  await flushMicrotasks();
  assert.equal(calls.length, 0);
  assert.equal(timers.active.size, 0);

  // First activation starts one 15s polling interval and issues initial query
  ctrl.setActive(true);
  await flushMicrotasks();
  assert.equal(calls.length, 1);
  assert.equal(legacyToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(timers.active.size, 1);
  const [firstTimer] = [...timers.active.values()];
  assert.equal(firstTimer.ms, 15000);

  // Redundant setActive(true) is a no-op
  ctrl.setActive(true);
  await flushMicrotasks();
  assert.equal(calls.length, 1);
  assert.equal(timers.active.size, 1);

  // Polling tick fires when active && follow && dataset.enabled && !document.hidden
  timers.tickAll();
  await flushMicrotasks();
  assert.equal(calls.length, 2);

  // Polling suppressed when document.hidden is true
  doc.hidden = true;
  timers.tickAll();
  await flushMicrotasks();
  assert.equal(calls.length, 2);
  doc.hidden = false;

  // Polling suppressed when follow=false (manual end input edit)
  endInput.dispatchEvent({ type: 'input', target: endInput });
  timers.tickAll();
  await flushMicrotasks();
  assert.equal(calls.length, 2);

  // Clicking [data-latest] re-enables follow and triggers immediate query
  latestBtn.click();
  await flushMicrotasks();
  assert.equal(calls.length, 3);

  // Polling suppressed when dataset.enabled is false
  nextEnabled = false;
  ctrl.refresh();
  await flushMicrotasks();
  assert.equal(calls.length, 4);
  timers.tickAll();
  await flushMicrotasks();
  assert.equal(calls.length, 4);

  // Start an in-flight request, then deactivate via setActive(false)
  const deactivatedDeferred = createDeferred();
  deferredNext = deactivatedDeferred;
  ctrl.refresh();
  assert.equal(calls.length, 5);
  const abortedSignal = calls[4].signal;
  assert.equal(abortedSignal.aborted, false);

  const statusBeforeDeactivate = statusEl.textContent;
  ctrl.setActive(false);
  assert.equal(legacyToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(abortedSignal.aborted, true);
  assert.equal(timers.active.size, 0);
  assert.ok(timers.cleared.includes(firstTimer.id));

  // Even if late response resolves ignoring AbortSignal, UI must not be updated
  deactivatedDeferred.resolve({
    enabled: true,
    from: fromSec,
    to: nowMin,
    instruments: [{ market: 'kr', symbol: '005930' }],
    books: [],
    bars: [],
    bookStatus: 'STALE_AFTER_DEACTIVATE',
  });
  await flushMicrotasks();
  assert.equal(statusEl.textContent, statusBeforeDeactivate);

  // Requests via refresh / scope change remain suppressed while inactive
  ctrl.refresh();
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  assert.equal(calls.length, 5);

  // Re-activating restarts polling and refreshes
  nextEnabled = true;
  ctrl.setActive(true);
  await flushMicrotasks();
  assert.equal(calls.length, 6);
  assert.equal(timers.active.size, 1);

  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 2. Recording toggle ([data-record]): per-symbol on/off, concurrent click, errors
// ---------------------------------------------------------------------------

test('recording toggle switches on/off per symbol, prevents concurrent clicks, and restores on errors', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc } = env;

  const container = doc.createElement('section');
  doc.body.append(container);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  const enabledBySymbol = new Map([
    ['kr/005930', false],
    ['us/AAPL', false],
  ]);
  const recordCalls = [];
  let pendingRead = null;
  let pendingRecord = null;
  let nextRecordError = null;

  stubDeskClient(t, {
    getOrderHistory(params) {
      if (pendingRead) {
        const d = pendingRead;
        pendingRead = null;
        return d.promise;
      }
      const key = `${params.market}/${params.symbol}`;
      return Promise.resolve({
        enabled: Boolean(enabledBySymbol.get(key)),
        from: fromSec,
        to: nowMin,
        instruments: [
          { market: 'kr', symbol: '005930' },
          { market: 'us', symbol: 'AAPL' },
        ],
        books: [],
        bars: [],
      });
    },
    setOrderHistoryRecording(params) {
      recordCalls.push(params);
      if (pendingRecord) {
        const d = pendingRecord;
        pendingRecord = null;
        return d.promise;
      }
      if (nextRecordError) {
        const err = nextRecordError;
        nextRecordError = null;
        return Promise.reject(err);
      }
      enabledBySymbol.set(`${params.market}/${params.symbol}`, params.enabled);
      return Promise.resolve({ ok: true });
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), container);
  const scope = container.querySelector('[data-scope]');
  const recordBtn = container.querySelector('[data-record]');
  const statusEl = container.querySelector('[data-status]');

  ctrl.setActive(true);
  await flushMicrotasks();
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(recordBtn.textContent, '기록 켜기');
  assert.equal(recordBtn.disabled, false);

  // Concurrent click guard while setOrderHistoryRecording is in-flight
  const firstRecordDeferred = createDeferred();
  pendingRecord = firstRecordDeferred;
  recordBtn.click();
  assert.equal(recordBtn.disabled, true);
  assert.equal(recordCalls.length, 1);

  // Second click while disabled must not dispatch a concurrent toggle
  recordBtn.click();
  assert.equal(recordCalls.length, 1);

  enabledBySymbol.set('kr/005930', true);
  firstRecordDeferred.resolve({ ok: true });
  await flushMicrotasks();

  assert.deepEqual(recordCalls[0], { market: 'kr', symbol: '005930', enabled: true });
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(recordBtn.textContent, '기록 끄기');
  assert.match(statusEl.textContent, /백그라운드 기록 중/);

  // Switch to us/AAPL: recording state is independent per symbol
  scope.value = 'us/AAPL';
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(recordBtn.textContent, '기록 켜기');

  // Toggle us/AAPL ON
  recordBtn.click();
  await flushMicrotasks();
  assert.deepEqual(recordCalls[1], { market: 'us', symbol: 'AAPL', enabled: true });
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(recordBtn.textContent, '기록 끄기');

  // Switch back to kr/005930 and toggle OFF
  scope.value = 'kr/005930';
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');

  recordBtn.click();
  await flushMicrotasks();
  assert.deepEqual(recordCalls[2], { market: 'kr', symbol: '005930', enabled: false });
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(recordBtn.textContent, '기록 켜기');
  assert.match(statusEl.textContent, /기록 꺼짐/);

  // Error restoration (both message and fallback message, preserving pressed state)
  nextRecordError = new Error('최대 4종목 제한');
  recordBtn.click();
  await flushMicrotasks();
  assert.equal(statusEl.textContent, '최대 4종목 제한');
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(recordBtn.textContent, '기록 켜기');

  // Switch to us/AAPL (currently enabled=true) and fail toggling OFF -> stays pressed='true'
  scope.value = 'us/AAPL';
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');

  nextRecordError = {};
  recordBtn.click();
  await flushMicrotasks();
  assert.equal(statusEl.textContent, '이력 저장소 응답 오류');
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(recordBtn.textContent, '기록 끄기');

  // While query() is in-flight (listing=true), recordBtn is disabled and onclick guards against calls
  const inFlightReadDeferred = createDeferred();
  pendingRead = inFlightReadDeferred;
  ctrl.refresh();
  assert.equal(recordBtn.disabled, true);
  await recordBtn.onclick();
  assert.equal(recordCalls.length, 5);
  inFlightReadDeferred.resolve({
    enabled: true,
    from: fromSec,
    to: nowMin,
    instruments: [{ market: 'kr', symbol: '005930' }, { market: 'us', symbol: 'AAPL' }],
    books: [],
    bars: [],
  });
  await flushMicrotasks();
  assert.equal(recordBtn.disabled, false);

  // Stale recording error from previous symbol after symbol change does not overwrite new symbol status
  const staleRecordDeferred = createDeferred();
  pendingRecord = staleRecordDeferred;
  recordBtn.click();
  scope.value = 'kr/005930';
  scope.dispatchEvent({ type: 'change', target: scope });
  await flushMicrotasks();
  const statusOnNewSymbol = statusEl.textContent;
  staleRecordDeferred.reject(new Error('STALE_RECORD_ERROR'));
  await flushMicrotasks();
  assert.equal(statusEl.textContent, statusOnNewSymbol);

  ctrl.destroy();
});

// ---------------------------------------------------------------------------
// 3. setSymbol / instrument change stale abort & destroy() full cleanup
// ---------------------------------------------------------------------------

test('instrument / symbol change aborts stale orderHistory.read responses without overwriting newer symbol data', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  installFakeIntervals(t);
  const { doc } = env;

  const container = doc.createElement('section');
  doc.body.append(container);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;

  let activeWidget = { market: 'kr', symbol: '005930' };
  const widget = {
    exchange: () => activeWidget.market,
    symbol: () => activeWidget.symbol,
    setSymbol(market, symbol) {
      activeWidget = { market, symbol };
    },
  };

  const pendingReads = [];
  stubDeskClient(t, {
    getOrderHistory(params, opts) {
      const d = createDeferred();
      pendingReads.push({ params, signal: opts?.signal, ...d });
      return d.promise;
    },
  });

  const ctrl = mountOrderHistory(() => widget, container);
  const scope = container.querySelector('[data-scope]');
  const statusEl = container.querySelector('[data-status]');
  const sourceEl = container.querySelector('[data-source]');
  const summaryEl = container.querySelector('[data-summary]');
  const recordBtn = container.querySelector('[data-record]');
  const details = container.querySelector('details');
  const tbody = container.querySelector('tbody');

  // 1. Initial load for kr/005930 completes with a selectable bar so detail query can also run
  ctrl.setActive(true);
  assert.equal(pendingReads.length, 1);
  assert.equal(pendingReads[0].params.market, 'kr');
  assert.equal(pendingReads[0].params.symbol, '005930');
  pendingReads[0].resolve({
    enabled: false,
    from: fromSec,
    to: nowMin,
    instruments: [
      { market: 'kr', symbol: '005930' },
      { market: 'us', symbol: 'AAPL' },
    ],
    books: [{ time: fromSec + 60, bids: [[70000, 10]], asks: [[70100, 8]] }],
    bars: [{ time: fromSec + 60, buy: 50, sell: 10, unknown: 0 }],
  });
  await flushMicrotasks();

  // Open details so an in-flight detail read exists for kr/005930
  details.open = true;
  details.dispatchEvent({ type: 'toggle', target: details });
  assert.equal(pendingReads.length, 2);
  const staleDetailRead = pendingReads[1];
  assert.equal(staleDetailRead.params.minute, fromSec + 60);
  assert.equal(staleDetailRead.signal.aborted, false);

  // 2. Start a main read for kr/005930, then switch to us/AAPL before it finishes
  ctrl.refresh();
  assert.equal(pendingReads.length, 3);
  const staleMainRead = pendingReads[2];
  assert.equal(staleMainRead.params.symbol, '005930');
  assert.equal(staleMainRead.signal.aborted, false);

  // Change symbol via widget.setSymbol + scope change
  widget.setSymbol('us', 'AAPL');
  scope.value = 'us/AAPL';
  scope.dispatchEvent({ type: 'change', target: scope });

  // Previous main & detail requests must be aborted immediately
  assert.equal(staleMainRead.signal.aborted, true);
  assert.equal(staleDetailRead.signal.aborted, true);
  assert.equal(pendingReads.length, 4);
  const newerRead = pendingReads[3];
  assert.equal(newerRead.params.market, 'us');
  assert.equal(newerRead.params.symbol, 'AAPL');
  assert.equal(newerRead.signal.aborted, false);

  // Newer symbol us/AAPL resolves first (including its detail read)
  newerRead.resolve({
    enabled: true,
    from: fromSec,
    to: nowMin,
    bookStatus: 'AAPL_OK',
    instruments: [
      { market: 'kr', symbol: '005930' },
      { market: 'us', symbol: 'AAPL' },
    ],
    books: [{ time: fromSec + 120, bids: [[200, 5]], asks: [[201, 6]] }],
    bars: [{ time: fromSec + 120, buy: 9, sell: 1, unknown: 0 }],
  });
  await flushMicrotasks();

  // Detail read for us/AAPL is issued automatically because details.open is true
  assert.equal(pendingReads.length, 5);
  const newerDetailRead = pendingReads[4];
  assert.equal(newerDetailRead.params.symbol, 'AAPL');
  newerDetailRead.resolve({
    levels: [{ price: 200.5, sell: 1, buy: 9, unknown: 0 }],
  });
  await flushMicrotasks();

  assert.match(sourceEl.textContent, /Cboe EDGX/);
  assert.match(statusEl.textContent, /AAPL_OK/);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.match(summaryEl.textContent, /매수 9/);
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].textContent, '200.5');

  // Stale kr/005930 responses resolving late (even ignoring AbortSignal) must NOT overwrite us/AAPL
  staleMainRead.resolve({
    enabled: false,
    from: fromSec,
    to: nowMin,
    bookStatus: 'STALE_005930',
    instruments: [{ market: 'kr', symbol: '005930' }],
    books: [],
    bars: [{ time: fromSec + 60, buy: 999, sell: 0, unknown: 0 }],
  });
  staleDetailRead.resolve({
    levels: [{ price: 70000, sell: 99, buy: 99, unknown: 0 }],
  });
  await flushMicrotasks();

  assert.match(sourceEl.textContent, /Cboe EDGX/);
  assert.match(statusEl.textContent, /AAPL_OK/);
  assert.doesNotMatch(statusEl.textContent, /STALE_005930/);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'true');
  assert.match(summaryEl.textContent, /매수 9/);
  assert.equal(tbody.children.length, 1);
  assert.equal(tbody.children[0].children[0].textContent, '200.5');

  // Stale rejection (both AbortError and non-AbortError) must not overwrite newer symbol status
  widget.setSymbol('crypto', 'BTCUSDT');
  scope.append(new env.FakeOption('Binance BTCUSDT', 'crypto/BTCUSDT'));
  scope.value = 'crypto/BTCUSDT';
  scope.dispatchEvent({ type: 'change', target: scope });
  assert.equal(pendingReads.length, 6);
  const btcRead = pendingReads[5];

  widget.setSymbol('upbit', 'KRW-BTC');
  scope.append(new env.FakeOption('업비트 KRW-BTC', 'upbit/KRW-BTC'));
  scope.value = 'upbit/KRW-BTC';
  scope.dispatchEvent({ type: 'change', target: scope });
  assert.equal(btcRead.signal.aborted, true);
  assert.equal(pendingReads.length, 7);
  const upbitRead = pendingReads[6];

  upbitRead.resolve({
    enabled: false,
    from: fromSec,
    to: nowMin,
    bookStatus: 'UPBIT_READY',
    instruments: [{ market: 'upbit', symbol: 'KRW-BTC' }],
    books: [],
    bars: [],
  });
  await flushMicrotasks();

  btcRead.reject(new Error('STALE_BTC_FAILURE'));
  await flushMicrotasks();

  assert.match(sourceEl.textContent, /업비트/);
  assert.match(statusEl.textContent, /UPBIT_READY/);
  assert.doesNotMatch(statusEl.textContent, /STALE_BTC_FAILURE/);

  ctrl.destroy();
});

test('destroy() performs full cleanup of timers, AbortControllers, observers, listeners, and DOM', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const timers = installFakeIntervals(t);
  const { doc, resizeObservers } = env;

  const container = doc.createElement('section');
  container.id = 'order-history';
  const legacyToggle = doc.createElement('button');
  legacyToggle.id = 'order-history-toggle';
  doc.body.append(container, legacyToggle);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  const reads = [];
  const pendingRecords = [];

  stubDeskClient(t, {
    getOrderHistory(params, opts) {
      const d = createDeferred();
      reads.push({ params, signal: opts?.signal, ...d });
      return d.promise;
    },
    setOrderHistoryRecording(params) {
      const d = createDeferred();
      pendingRecords.push({ params, ...d });
      return d.promise;
    },
  });

  const ctrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }));
  const details = container.querySelector('details');
  const recordBtn = container.querySelector('[data-record]');
  const observer = resizeObservers.at(-1);

  assert.equal(legacyToggle.listenerCount('click'), 1);

  // Activate and resolve initial read
  ctrl.setActive(true);
  assert.equal(timers.active.size, 1);
  const [intervalId] = [...timers.active.keys()];
  assert.equal(reads.length, 1);
  reads[0].resolve({
    enabled: false,
    from: fromSec,
    to: nowMin,
    instruments: [{ market: 'kr', symbol: '005930' }],
    books: [{ time: fromSec + 60, bids: [[100, 1]], asks: [[101, 1]] }],
    bars: [{ time: fromSec + 60, buy: 2, sell: 1, unknown: 0 }],
  });
  await flushMicrotasks();

  // Trigger in-flight recording toggle and in-flight refresh read, then destroy()
  recordBtn.click();
  assert.equal(pendingRecords.length, 1);

  ctrl.refresh();
  assert.equal(reads.length, 2);
  const inFlightMain = reads[1];

  assert.equal(inFlightMain.signal.aborted, false);
  assert.equal(observer.disconnected, false);

  ctrl.destroy();

  assert.equal(inFlightMain.signal.aborted, true);
  assert.equal(timers.active.size, 0);
  assert.ok(timers.cleared.includes(intervalId));
  assert.equal(observer.disconnected, true);
  assert.equal(legacyToggle.listenerCount('click'), 0);
  assert.equal(container.children.length, 0);

  // Post-destroy interactions and late promise settlements do not trigger queries or DOM mutations
  legacyToggle.click();
  observer.trigger();
  ctrl.refresh();
  pendingRecords[0].resolve({ ok: true });
  inFlightMain.resolve({
    enabled: true,
    from: fromSec,
    to: nowMin,
    instruments: [],
    books: [],
    bars: [],
  });
  await flushMicrotasks();

  assert.equal(reads.length, 2);
  assert.equal(container.children.length, 0);

  // Verify destroy() also aborts an in-flight detail query (detailFetching)
  const container2 = doc.createElement('section');
  doc.body.append(container2);
  const ctrl2 = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }), container2);
  const details2 = container2.querySelector('details');
  const observer2 = resizeObservers.at(-1);

  ctrl2.setActive(true);
  assert.equal(reads.length, 3);
  reads[2].resolve({
    enabled: true,
    from: fromSec,
    to: nowMin,
    instruments: [{ market: 'kr', symbol: '005930' }],
    books: [{ time: fromSec + 60, bids: [[100, 1]], asks: [[101, 1]] }],
    bars: [{ time: fromSec + 60, buy: 2, sell: 1, unknown: 0 }],
  });
  await flushMicrotasks();

  details2.open = true;
  details2.dispatchEvent({ type: 'toggle', target: details2 });
  assert.equal(reads.length, 4);
  const inFlightDetail = reads[3];
  assert.equal(inFlightDetail.signal.aborted, false);

  ctrl2.destroy();
  assert.equal(inFlightDetail.signal.aborted, true);
  assert.equal(timers.active.size, 0);
  assert.equal(observer2.disconnected, true);
  assert.equal(container2.children.length, 0);

  inFlightDetail.resolve({ levels: [{ price: 100, sell: 1, buy: 1, unknown: 0 }] });
  await flushMicrotasks();
  assert.equal(container2.children.length, 0);
});
