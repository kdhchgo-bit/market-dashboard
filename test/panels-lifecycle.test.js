import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const mockState = {
  charts: [],
  replays: [],
  heatmaps: [],
};
globalThis.__panelsLifecycleMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/book.js') {
      return { shortCircuit: true, url: bookUrl };
    }
    if (specifier === '/vendor/open-dom-heatmap/index.js') {
      return { shortCircuit: true, url: 'mock://vendor/open-dom-heatmap/index.js' };
    }
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://vendor/open-dom-heatmap/index.js') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { bookToColumn } from ${JSON.stringify(bookUrl)};
          const state = globalThis.__panelsLifecycleMocks;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this.destroyed = false;
              this.resizeCalls = 0;
              this.drawCalls = 0;
              this.pushes = [];
              state.heatmaps.push(this);
            }
            push(col) {
              this.pushes.push(col);
              this.cols.push(col);
            }
            resize() {
              this.resizeCalls += 1;
            }
            draw() {
              this.drawCalls += 1;
              if (typeof this.options?.onDraw === 'function') {
                const ctx = this.canvas.getContext('2d');
                this.options.onDraw(ctx, {
                  width: this.canvas.clientWidth || 400,
                  height: this.canvas.clientHeight || 200,
                  xEnd: (this.canvas.clientWidth || 400) - (this.options.rightPad ?? 84),
                  colW: this.options.colW ?? 4,
                  end: this.cols.length - 1,
                  cols: this.cols,
                  priceOfY: y => 100 + y,
                  xOfIndex: i => i * 4,
                });
              }
            }
            destroy() {
              this.destroyed = true;
            }
          }
        `,
      };
    }
    if (url === 'mock://openalgo-charts') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          const state = globalThis.__panelsLifecycleMocks;
          export function createChart(container, options = {}) {
            const seriesList = [];
            const chart = {
              container,
              options,
              dataContext: null,
              resetScaleCalls: 0,
              destroyed: false,
              addSeries(type) {
                const s = {
                  type,
                  data: [],
                  setData(next) { this.data = [...next]; },
                  getData() { return [...this.data]; },
                };
                seriesList.push(s);
                return s;
              },
              setDataContext(ctx) { this.dataContext = ctx; },
              resetScale() { this.resetScaleCalls += 1; },
              destroy() { this.destroyed = true; },
              seriesList,
            };
            state.charts.push(chart);
            return chart;
          }
          export class ReplayController {
            constructor(chart, options) {
              this.chart = chart;
              this.options = options;
              this.bars = options.bars ?? [];
              const startTime = options.startTime ?? (this.bars[0]?.time ?? 0);
              const foundIdx = this.bars.findIndex(b => b.time >= startTime);
              this._index = foundIdx > 0 ? foundIdx - 1 : -1;
              this._playing = false;
              this._speed = 1;
              this.stopped = false;
              this.playCalls = [];
              this.pauseCalls = 0;
              this.stepCalls = 0;
              state.replays.push(this);
              this._emit();
            }
            state() {
              return {
                index: this._index,
                total: this.bars.length,
                playing: this._playing,
                speed: this._speed,
                bar: this._index >= 0 ? this.bars[this._index] : null,
              };
            }
            _emit() {
              this.options?.onFrame?.(this.state());
            }
            play(opts = {}) {
              if (opts.speed != null) this._speed = opts.speed;
              this._playing = true;
              this.playCalls.push({ speed: this._speed });
            }
            pause() {
              this._playing = false;
              this.pauseCalls += 1;
            }
            step(n = 1) {
              this.stepCalls += 1;
              if (this._index < this.bars.length - 1) {
                this._index = Math.min(this.bars.length - 1, this._index + n);
              }
              this._emit();
            }
            stop() {
              this._playing = false;
              this.stopped = true;
            }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { createPanelManager } = await import('../src/panel-manager.js');
const { mountBarReplay } = await import('../src/bar-replay.js');
const { mountOrderHistory } = await import('../src/order-history.js');
const { mountDepth } = await import('../src/depth.js');
const { deskClient } = await import('../src/desk-client.js');

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);

function toDatasetKey(attrName) {
  return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createFakeStyle() {
  const props = new Map();
  return {
    setProperty(name, value) {
      props.set(name, String(value));
    },
    getPropertyValue(name) {
      return props.get(name) ?? '';
    },
  };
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
    if (rest.startsWith(':not(')) {
      const end = rest.indexOf(')');
      if (end === -1) return false;
      const inner = rest.slice(5, end);
      if (matchesSimpleSelector(el, inner)) return false;
      rest = rest.slice(end + 1);
    } else if (rest[0] === '.') {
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
      this.style = createFakeStyle();
      this.classList = new FakeClassList();
      this.hidden = false;
      this.tabIndex = 0;
      this.disabled = false;
      this.open = false;
      this.isContentEditable = false;
      this.type = '';
      this._value = '';
      this.selected = false;
      this._id = '';
      this._text = '';
      this._listeners = new Map();
      this._pointerCaptures = new Set();
      this.focusCalls = 0;
      this.clientWidth = 420;
      this.clientHeight = 220;
      this.width = 0;
      this.height = 0;
      this._ctx = null;
      this._rect = { left: 0, top: 0, width: 420, height: 220 };
    }

    get id() {
      return this._id;
    }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val ?? '');
      if (this._id) byId.set(this._id, this);
    }
    get isConnected() {
      return Boolean(this.parentNode || this === doc.body || this === doc.documentElement);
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
      if (name === 'contenteditable') this.isContentEditable = str !== 'false';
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
      if (name === 'contenteditable') this.isContentEditable = false;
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
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    focus() {
      this.focusCalls += 1;
      doc.activeElement = this;
    }
    setPointerCapture(id) {
      this._pointerCaptures.add(id);
    }
    hasPointerCapture(id) {
      return this._pointerCaptures.has(id);
    }
    releasePointerCapture(id) {
      this._pointerCaptures.delete(id);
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
      if (!evt.target) evt.target = this;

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

      if (evt.target.ownerDocument === doc && evt.bubbles !== false && !evt.stopPropagationCalled) {
        const dHandlers = docListeners.get(evt.type);
        if (dHandlers) {
          for (const fn of [...dHandlers]) fn(evt);
        }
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
    listenerCount(type) {
      return docListeners.get(type)?.size ?? 0;
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? doc.body,
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopPropagationCalled = true; },
        ...event,
      };
      for (const fn of [...(docListeners.get(evt.type) ?? [])]) fn(evt);
      return !evt.defaultPrevented;
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = {
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return winListeners.get(type)?.size ?? 0;
    },
    dispatchEvent(event) {
      const evt = { type: event.type, target: win, ...event };
      for (const fn of [...(winListeners.get(evt.type) ?? [])]) fn(evt);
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

  const storageMap = new Map();
  const storage = {
    getItem(key) { return storageMap.has(key) ? storageMap.get(key) : null; },
    setItem(key, val) { storageMap.set(key, String(val)); },
    clear() { storageMap.clear(); },
  };

  return { doc, win, FakeOption, FakeResizeObserver, storage, resizeObservers };
}

function installGlobals(t, env) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    ResizeObserver: globalThis.ResizeObserver,
    sessionStorage: globalThis.sessionStorage,
  };
  globalThis.document = env.doc;
  globalThis.window = env.win;
  globalThis.Option = env.FakeOption;
  globalThis.ResizeObserver = env.FakeResizeObserver;
  globalThis.sessionStorage = env.storage;
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.Option = prev.Option;
    globalThis.ResizeObserver = prev.ResizeObserver;
    globalThis.sessionStorage = prev.sessionStorage;
  });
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

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));

// 1. createPanelManager
test('createPanelManager handles dock open/close/tab switching, size clamping, and destroy() listener cleanup', t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;

  const rightDock = doc.createElement('aside');
  const rightClose = doc.createElement('button');
  rightClose.setAttribute('data-dock-close', '');
  const rightTabWatch = doc.createElement('button');
  rightTabWatch.setAttribute('role', 'tab');
  rightTabWatch.dataset.tab = 'watchlist';
  const rightTabAlerts = doc.createElement('button');
  rightTabAlerts.setAttribute('role', 'tab');
  rightTabAlerts.dataset.tab = 'alerts';
  const rightPanelWatch = doc.createElement('div');
  rightPanelWatch.setAttribute('role', 'tabpanel');
  rightPanelWatch.dataset.panel = 'watchlist';
  const rightPanelAlerts = doc.createElement('div');
  rightPanelAlerts.setAttribute('role', 'tabpanel');
  rightPanelAlerts.dataset.panel = 'alerts';
  const rightInput = doc.createElement('input');
  const rightButton = doc.createElement('button');
  rightDock.append(rightClose, rightTabWatch, rightTabAlerts, rightPanelWatch, rightPanelAlerts, rightInput, rightButton);

  const bottomDock = doc.createElement('section');
  const bottomHead = doc.createElement('div');
  bottomHead.className = 'dock-head';
  const bottomClose = doc.createElement('button');
  bottomClose.setAttribute('data-close', '');
  bottomHead.appendChild(bottomClose);
  const bottomTabDepth = doc.createElement('button');
  bottomTabDepth.setAttribute('role', 'tab');
  bottomTabDepth.dataset.tab = 'depth';
  const bottomTabLogs = doc.createElement('button');
  bottomTabLogs.setAttribute('role', 'tab');
  bottomTabLogs.dataset.tab = 'logs';
  const bottomPanelDepth = doc.createElement('div');
  bottomPanelDepth.setAttribute('role', 'tabpanel');
  bottomPanelDepth.dataset.panel = 'depth';
  const bottomPanelLogs = doc.createElement('div');
  bottomPanelLogs.setAttribute('role', 'tabpanel');
  bottomPanelLogs.dataset.panel = 'logs';
  bottomDock.append(bottomHead, bottomTabDepth, bottomTabLogs, bottomPanelDepth, bottomPanelLogs);

  const rightResizer = doc.createElement('div');
  const bottomResizer = doc.createElement('div');
  const rightToggle = doc.createElement('button');
  const bottomToggle = doc.createElement('button');

  const tabEvents = [];
  const stateChanges = [];

  const pm = createPanelManager({
    rightDock,
    bottomDock,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    onTabActive: evt => tabEvents.push(evt),
    onStateChange: next => stateChanges.push(next),
  });

  // Initial state: right open on watchlist, bottom closed on depth
  assert.deepEqual(pm.getState(), {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 340,
    bottomOpen: false,
    bottomTab: 'depth',
    bottomHeight: 220,
  });
  assert.equal(rightDock.hidden, false);
  assert.equal(bottomDock.hidden, true);
  assert.equal(rightResizer.hidden, false);
  assert.equal(bottomResizer.hidden, true);
  assert.equal(rightToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(bottomToggle.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(tabEvents, [{ dock: 'right', tab: 'watchlist', active: true }]);

  // Tab switching via click & API, invalid tabs ignored
  rightTabAlerts.click();
  assert.equal(pm.getState().rightTab, 'alerts');
  assert.equal(rightTabAlerts.getAttribute('aria-selected'), 'true');
  assert.equal(rightTabWatch.getAttribute('aria-selected'), 'false');
  assert.equal(rightTabAlerts.tabIndex, 0);
  assert.equal(rightTabWatch.tabIndex, -1);
  assert.equal(rightPanelAlerts.hidden, false);
  assert.equal(rightPanelWatch.hidden, true);
  assert.deepEqual(tabEvents.slice(-2), [
    { dock: 'right', tab: 'watchlist', active: false },
    { dock: 'right', tab: 'alerts', active: true },
  ]);

  pm.openRightTab('nonexistent');
  assert.equal(pm.getState().rightTab, 'alerts');

  pm.openBottomTab('logs');
  assert.equal(pm.getState().bottomOpen, true);
  assert.equal(pm.getState().bottomTab, 'logs');
  assert.equal(bottomDock.hidden, false);
  assert.deepEqual(tabEvents.at(-1), { dock: 'bottom', tab: 'logs', active: true });

  // Close via close button restores focus to toggle; Escape inside text input is ignored
  rightInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pm.getState().rightOpen, true);
  rightButton.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pm.getState().rightOpen, false);
  assert.equal(rightToggle.focusCalls, 1);

  bottomClose.click();
  assert.equal(pm.getState().bottomOpen, false);
  assert.equal(bottomToggle.focusCalls, 1);

  // Toggle buttons open/close docks
  rightToggle.click();
  assert.equal(pm.getState().rightOpen, true);
  bottomToggle.click();
  assert.equal(pm.getState().bottomOpen, true);

  // Size clamping: right 240..560, bottom 140..460 via applyState, pointer drag, and keyboard
  const minState = pm.applyState({ rightWidth: 50, bottomHeight: 10 });
  assert.equal(minState.rightWidth, 240);
  assert.equal(minState.bottomHeight, 140);
  assert.equal(rightDock.style.width, '240px');
  assert.equal(bottomDock.style.height, '140px');
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '240px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '140px');

  const maxState = pm.applyState({ rightWidth: 1200, bottomHeight: 900 });
  assert.equal(maxState.rightWidth, 560);
  assert.equal(maxState.bottomHeight, 460);
  assert.equal(rightResizer.getAttribute('aria-valuenow'), '560');
  assert.equal(bottomResizer.getAttribute('aria-valuenow'), '460');

  // Pointer drag clamping on rightResizer and bottomResizer
  rightResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 500, clientY: 0 });
  assert.equal(rightResizer.dataset.dragging, 'true');
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 900, clientY: 0 }); // delta -400 -> clamp to 240
  assert.equal(pm.getState().rightWidth, 240);
  rightResizer.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 0, clientY: 0 }); // delta +500 -> clamp to 560
  assert.equal(pm.getState().rightWidth, 560);
  rightResizer.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  assert.equal(rightResizer.dataset.dragging, undefined);

  bottomResizer.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 2, clientX: 0, clientY: 300 });
  bottomResizer.dispatchEvent({ type: 'pointermove', pointerId: 2, clientX: 0, clientY: 900 }); // clamp to 140
  assert.equal(pm.getState().bottomHeight, 140);
  bottomResizer.dispatchEvent({ type: 'pointerup', pointerId: 2 });

  // Keyboard resizer step (12px / 32px with shift) + clamping
  rightResizer.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', shiftKey: true });
  assert.equal(pm.getState().rightWidth, 560);
  rightResizer.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(pm.getState().rightWidth, 548);
  bottomResizer.dispatchEvent({ type: 'keydown', key: 'ArrowUp', shiftKey: true });
  assert.equal(pm.getState().bottomHeight, 172);

  // destroy() removes all attached listeners
  const countChangesBeforeDestroy = stateChanges.length;
  const countTabsBeforeDestroy = tabEvents.length;
  pm.destroy();

  assert.equal(rightDock.listenerCount('click'), 0);
  assert.equal(rightDock.listenerCount('keydown'), 0);
  assert.equal(bottomDock.listenerCount('click'), 0);
  assert.equal(bottomDock.listenerCount('keydown'), 0);
  assert.equal(rightResizer.listenerCount('pointerdown'), 0);
  assert.equal(rightResizer.listenerCount('keydown'), 0);
  assert.equal(bottomResizer.listenerCount('pointerdown'), 0);
  assert.equal(bottomResizer.listenerCount('keydown'), 0);
  assert.equal(rightToggle.listenerCount('click'), 0);
  assert.equal(bottomToggle.listenerCount('click'), 0);

  rightToggle.click();
  bottomTabDepth.click();
  rightResizer.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(stateChanges.length, countChangesBeforeDestroy);
  assert.equal(tabEvents.length, countTabsBeforeDestroy);
});

// 2. mountBarReplay (bar-replay.js)
test('mountBarReplay supports non-modal mount, play/pause/step/speed/reset/close, text-input Escape protection, and destroy() cleanup', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  const externalInput = doc.createElement('input');
  externalInput.setAttribute('type', 'text');
  const externalTextarea = doc.createElement('textarea');
  const externalEditable = doc.createElement('div');
  externalEditable.setAttribute('contenteditable', 'true');
  const externalButton = doc.createElement('button');
  doc.body.append(host, toggleBtn, externalInput, externalTextarea, externalEditable, externalButton);

  const nowSec = Math.floor(Date.now() / 1000);
  const baseBarTime = Math.floor((nowSec - 7200) / 60) * 60;
  const sampleBars = [
    { time: baseBarTime - 60, open: 99, high: 101, low: 98, close: 100 },
    { time: baseBarTime, open: 100, high: 103, low: 99, close: 102 },
    { time: baseBarTime + 60, open: 102, high: 105, low: 101, close: 104 },
  ];

  const barRequests = [];
  stubDeskClient(t, {
    async getBars(params, opts) {
      barRequests.push({ params, signal: opts?.signal });
      if (params.to < baseBarTime) {
        return { bars: [sampleBars[0]] };
      }
      return { bars: [sampleBars[1], sampleBars[2]] };
    },
  });

  const fakeWidget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => sampleBars },
  };

  let closeCallbacks = 0;
  const controller = mountBarReplay(() => fakeWidget, {
    host,
    toggleButton: toggleBtn,
    onClose: () => { closeCallbacks += 1; },
  });

  const panel = host.querySelector('#bar-replay');
  assert.ok(panel, 'bar-replay section should be mounted inside host');
  assert.equal(host.hidden, true);
  assert.equal(panel.hidden, true);
  assert.equal(panel.getAttribute('aria-modal'), null);
  assert.equal(panel.getAttribute('role'), null);
  assert.equal(toggleBtn.getAttribute('aria-controls'), 'bar-replay');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(controller.isOpen(), false);

  // Open non-modal replay panel via toggle button
  externalButton.focus();
  toggleBtn.click();
  await flushMicrotasks();

  assert.equal(controller.isOpen(), true);
  assert.equal(host.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(mockState.charts.length, 1);
  assert.equal(mockState.charts[0].resetScaleCalls, 1);
  assert.equal(mockState.replays.length, 1);

  const replay = mockState.replays[0];
  const playBtn = panel.querySelector('.br-play');
  const stepBtn = panel.querySelector('.br-step');
  const speedSel = panel.querySelector('select');
  const dateInput = panel.querySelector('input');
  const clockEl = panel.querySelector('.br-clock');
  const ohlcEl = panel.querySelector('.br-ohlc');
  const statusEl = panel.querySelector('.br-status');
  const closeBtn = panel.querySelector('.br-close');

  // Step / Play / Speed / Pause
  assert.equal(playBtn.disabled, false);
  assert.equal(stepBtn.disabled, false);

  stepBtn.click();
  assert.equal(replay.pauseCalls, 1);
  assert.equal(replay.stepCalls, 1);
  assert.match(clockEl.textContent, /봉 시작 .* KST/);
  assert.match(ohlcEl.textContent, /시 99/);

  speedSel.value = '4';
  playBtn.click();
  assert.deepEqual(replay.playCalls.at(-1), { speed: 4 });
  assert.equal(playBtn.textContent, '일시정지');

  // Changing speed while playing updates playback speed
  speedSel.value = '8';
  speedSel.dispatchEvent({ type: 'change', target: speedSel });
  assert.deepEqual(replay.playCalls.at(-1), { speed: 8 });

  // Pause
  playBtn.click();
  assert.equal(playBtn.textContent, '재생');
  assert.equal(replay.pauseCalls, 2);

  // Reset via editing date input (clears transport, clock, ohlc, and stops replay)
  dateInput.dispatchEvent({ type: 'input', target: dateInput });
  assert.equal(replay.stopped, true);
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(clockEl.textContent, '');
  assert.equal(ohlcEl.textContent, '');
  assert.equal(statusEl.textContent, '시작 시각을 선택하고 불러오기를 누르세요.');

  // Text-input Escape protection: Escape on external input/textarea/contenteditable does NOT close
  externalInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  externalTextarea.dispatchEvent({ type: 'keydown', key: 'Escape' });
  externalEditable.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), true);
  assert.equal(closeCallbacks, 0);

  // Escape on text input INSIDE replay panel DOES close the panel
  dateInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(panel.hidden, true);
  assert.equal(host.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(mockState.charts[0].destroyed, true);
  assert.equal(closeCallbacks, 1);
  assert.equal(externalButton.focusCalls >= 2, true);

  // Reopen and close via close button
  controller.open();
  await flushMicrotasks();
  assert.equal(controller.isOpen(), true);
  closeBtn.click();
  assert.equal(controller.isOpen(), false);
  assert.equal(closeCallbacks, 2);

  // destroy() aborts in-flight requests, destroys chart, removes listeners and DOM
  let releasePendingBars;
  stubDeskClient(t, {
    getBars(_params, opts) {
      return new Promise((resolve, reject) => {
        releasePendingBars = { resolve, reject, signal: opts?.signal };
      });
    },
  });
  controller.open();
  assert.equal(controller.isOpen(), true);
  const activeChart = mockState.charts.at(-1);
  const docEscBefore = doc.listenerCount('keydown');
  assert.ok(docEscBefore >= 1);

  controller.destroy();
  assert.equal(releasePendingBars.signal.aborted, true);
  assert.equal(activeChart.destroyed, true);
  assert.equal(controller.isOpen(), false);
  assert.equal(host.children.length, 0);
  assert.equal(toggleBtn.listenerCount('click'), 0);
  assert.equal(panel.listenerCount('keydown'), 0);
  assert.equal(doc.listenerCount('keydown'), 0);

  // Subsequent open() / toggle button click / Escape are no-ops
  controller.open();
  toggleBtn.click();
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body });
  assert.equal(controller.isOpen(), false);
  assert.equal(closeCallbacks, 2);
});

// 3. mountOrderHistory (order-history.js)
test('mountOrderHistory renders books and fills, handles recording toggle errors, and cleans up on destroy()', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;

  const container = doc.createElement('section');
  container.id = 'order-history';
  const legacyToggle = doc.createElement('button');
  legacyToggle.id = 'order-history-toggle';
  doc.body.append(container, legacyToggle);

  const nowMin = Math.floor(Date.now() / 60000) * 60;
  const fromSec = nowMin - 3600;
  const calls = [];
  let recordShouldFail = true;
  let recordCalls = 0;

  stubDeskClient(t, {
    async getOrderHistory(params, opts) {
      calls.push({ params, signal: opts?.signal });
      if (params.minute != null) {
        return {
          levels: [
            { price: 100, sell: 3, buy: 7, unknown: 1 },
            { price: 101, sell: 2, buy: 0, unknown: 0 },
          ],
        };
      }
      return {
        enabled: false,
        from: fromSec,
        to: nowMin,
        bookStatus: '수집 정상',
        tradeStatus: '체결 정상',
        instruments: [{ market: 'kr', symbol: '005930' }],
        books: [
          { time: fromSec + 300, bids: [[99, 5], [98, 2]], asks: [[101, 4], [102, 3]] },
          { time: fromSec + 315, bids: [[100, 6]], asks: [[102, 2]] },
        ],
        bars: [
          { time: fromSec + 300, buy: 7, sell: 5, unknown: 1 },
        ],
      };
    },
    async setOrderHistoryRecording(params) {
      recordCalls += 1;
      if (recordShouldFail) throw new Error('저장소 잠금 오류');
      return { ok: true, ...params };
    },
  });

  const panelCtrl = mountOrderHistory(() => ({ exchange: () => 'kr', symbol: () => '005930' }));
  assert.equal(container.classList.contains('order-history-panel'), true);

  const recordBtn = container.querySelector('[data-record]');
  const statusEl = container.querySelector('[data-status]');
  const summaryEl = container.querySelector('[data-summary]');
  const sourceEl = container.querySelector('[data-source]');
  const canvas = container.querySelector('canvas');
  const details = container.querySelector('details');
  const tbody = container.querySelector('tbody');
  const quoteEl = container.querySelector('[data-quote]');

  // Activate panel and verify initial query renders books, fills, and canvas
  panelCtrl.setActive(true);
  await flushMicrotasks();

  assert.equal(legacyToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(calls.length, 1);
  assert.match(statusEl.textContent, /기록 꺼짐/);
  assert.match(statusEl.textContent, /조회한 호가 2개/);
  assert.match(sourceEl.textContent, /Npay 10호가/);
  assert.match(summaryEl.textContent, /체결량 13/);
  assert.match(summaryEl.textContent, /매수 7/);
  assert.match(summaryEl.textContent, /매도 5/);
  assert.match(summaryEl.textContent, /델타 2/);
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');

  const ctx = canvas.getContext('2d');
  assert.ok(ctx.ops.some(op => op[0] === 'fillRect'), 'canvas should render book/delta rects');
  assert.ok(ctx.ops.some(op => op[0] === 'fillText' && op[1] === '호가 잔량'), 'canvas should draw header');

  // Open <details> to render per-price footprint levels
  details.open = true;
  details.dispatchEvent({ type: 'toggle', target: details });
  await flushMicrotasks();
  assert.equal(tbody.children.length, 2);
  assert.equal(tbody.children[0].children[0].textContent, '100');
  assert.equal(tbody.children[0].children[4].textContent, '4');

  // Pointer leave restores default quote hint
  canvas.dispatchEvent({ type: 'pointermove', clientX: 20, clientY: 30, target: canvas });
  canvas.dispatchEvent({ type: 'pointerleave', target: canvas });
  assert.match(quoteEl.textContent, /초록은 매수/);

  // Toggle recording error handling: displays error message and re-enables button
  recordBtn.click();
  await flushMicrotasks();
  assert.equal(recordCalls, 1);
  assert.equal(statusEl.textContent, '저장소 잠금 오류');
  assert.equal(recordBtn.disabled, false);
  assert.equal(recordBtn.getAttribute('aria-pressed'), 'false');

  // Retry succeeds when storage recovers
  recordShouldFail = false;
  recordBtn.click();
  await flushMicrotasks();
  assert.equal(recordCalls, 2);

  // Trigger an in-flight request, then destroy() and verify cleanup
  let pendingSignal;
  stubDeskClient(t, {
    getOrderHistory(_params, opts) {
      pendingSignal = opts?.signal;
      return new Promise(() => {});
    },
  });
  panelCtrl.refresh();
  assert.ok(pendingSignal && !pendingSignal.aborted);

  const observer = env.resizeObservers.at(-1);
  assert.equal(observer.disconnected, false);

  panelCtrl.destroy();
  assert.equal(pendingSignal.aborted, true);
  assert.equal(observer.disconnected, true);
  assert.equal(legacyToggle.listenerCount('click'), 0);
  assert.equal(container.children.length, 0);
});

// 4. mountDepth (depth.js)
test('mountDepth handles mount, snapshot & stream updates, unavailable state, and destroy() cleanup', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc, win } = env;
  mockState.heatmaps.length = 0;

  const container = doc.createElement('section');
  const statusEl = doc.createElement('p');
  const canvasEl = doc.createElement('canvas');
  const linkEl = doc.createElement('a');
  const toggleButton = doc.createElement('button');
  doc.body.append(container, statusEl, canvasEl, linkEl, toggleButton);

  let mode = { market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false };
  let streamHandlers = null;
  let streamClosed = 0;

  stubDeskClient(t, {
    async getDepth(params) {
      if (params.symbol === 'EMPTY') {
        return { bids: [], asks: [], source: 'Binance', message: '호가 대기 중', retryMs: 60000 };
      }
      return {
        bids: [[50000, 1.5], [49990, 2.0]],
        asks: [[50010, 1.2], [50020, 3.0]],
        source: 'Binance',
        retryMs: 60000,
      };
    },
    subscribeDepth(_params, handlers) {
      streamHandlers = handlers;
      return {
        close() { streamClosed += 1; },
      };
    },
  });

  const depth = mountDepth(() => mode, { container, statusEl, canvasEl, linkEl, toggleButton });
  assert.equal(toggleButton.listenerCount('click'), 1);
  assert.equal(win.listenerCount('pagehide'), 1);
  assert.equal(doc.listenerCount('visibilitychange'), 1);

  // Snapshot update via toggle button
  container.hidden = true;
  toggleButton.click();
  await flushMicrotasks();

  assert.equal(container.hidden, false);
  assert.equal(toggleButton.getAttribute('aria-expanded'), 'true');
  assert.equal(mockState.heatmaps.length, 1);
  assert.equal(mockState.heatmaps[0].pushes.length, 1);
  assert.equal(statusEl.textContent, 'Binance · 실행 중 축적');
  assert.equal(linkEl.hidden, true);

  // Empty snapshot status path
  mode = { market: 'crypto', symbol: 'EMPTY', broker: false, usDepth: false };
  depth.reset();
  await flushMicrotasks();
  assert.equal(statusEl.textContent, '호가 대기 중');

  // Switch to US Nasdaq TotalView stream mode + unavailable state
  mode = { market: 'us', symbol: 'AAPL', broker: false, usDepth: true };
  depth.reset();
  assert.ok(streamHandlers, 'subscribeDepth should receive stream callbacks');

  streamHandlers.onDepth({
    bids: [[189.5, 100], [189.4, 200]],
    asks: [[189.6, 150], [189.7, 300]],
  });
  const streamHeatmap = mockState.heatmaps.at(-1);
  assert.equal(streamHeatmap.pushes.length, 1);
  assert.equal(statusEl.textContent, 'Nasdaq TotalView 10호가 · 실행 중 축적');

  streamHandlers.onUnavailable({ message: 'TotalView 권한 없음' });
  assert.equal(streamClosed, 1);
  assert.equal(statusEl.textContent, 'TotalView 권한 없음');

  // ResizeObserver triggers chart.resize()
  const observer = env.resizeObservers.at(-1);
  observer.trigger();
  assert.equal(streamHeatmap.resizeCalls, 1);

  // destroy() stops chart, closes stream/abort controller, removes observers & listeners
  depth.destroy();
  assert.equal(streamHeatmap.destroyed, true);
  assert.equal(streamClosed, 2);
  assert.equal(observer.disconnected, true);
  assert.equal(toggleButton.listenerCount('click'), 0);
  assert.equal(win.listenerCount('pagehide'), 0);
  assert.equal(doc.listenerCount('visibilitychange'), 0);
  assert.ok(canvasEl.getContext('2d').ops.some(op => op[0] === 'clearRect'));
});
