import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(TEST_DIR, '..');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/vendor/')) {
      const targetUrl = pathToFileURL(resolve(PROJECT_ROOT, specifier.slice(1))).href;
      return { shortCircuit: true, url: targetUrl };
    }
    return nextResolve(specifier, context);
  },
});

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
const flushMicrotasks = () => new Promise(resolvePromise => realSetTimeout(resolvePromise, 5));

const VOID_TAGS = new Set([
  'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT',
  'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR',
]);

function toDatasetKey(attrName) {
  return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createFakeStyle() {
  const props = new Map();
  return new Proxy({}, {
    get(target, prop) {
      if (prop === 'setProperty') return (name, val) => props.set(name, String(val));
      if (prop === 'getPropertyValue') return name => props.get(name) ?? '';
      if (prop in target) return target[prop];
      return props.get(String(prop)) ?? '';
    },
    set(target, prop, value) {
      props.set(String(prop), String(value));
      target[prop] = String(value);
      return true;
    },
  });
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
  return String(selector).split(',').some(sel => matchesSingleSelector(el, sel));
}

function createFake2dContext() {
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '11px system-ui',
    lineWidth: 1,
    imageSmoothingEnabled: false,
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    putImageData() {},
    drawImage() {},
    setTransform() {},
    scale() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    measureText(text) {
      return { width: String(text ?? '').length * 6 };
    },
  };
}

function createFakeStorage() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(String(key)) ? map.get(String(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
  };
}

function parseAttributes(attrText, el) {
  const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrText)) !== null) {
    const [, name, dVal, sVal, uVal] = match;
    const value = dVal ?? sVal ?? uVal ?? '';
    el.setAttribute(name, value);
    if (name === 'selected') el.selected = true;
    if (name === 'disabled') el.disabled = true;
    if (name === 'hidden') el.hidden = true;
  }
}

function parseHtmlInto(parent, html, doc) {
  const tokenRe = /(<\/?[a-zA-Z0-9-]+(?:\s+[^<>]*)?>)|([^<]+)/g;
  const stack = [parent];
  let match;
  while ((match = tokenRe.exec(html)) !== null) {
    const [, tagToken, textToken] = match;
    if (textToken !== undefined) {
      if (textToken) {
        stack[stack.length - 1].appendChild(doc.createTextNode(textToken));
      }
      continue;
    }
    if (tagToken.startsWith('</')) {
      const closeTag = tagToken.slice(2, -1).trim().toUpperCase();
      while (stack.length > 1) {
        const top = stack.pop();
        if (top.tagName === closeTag) break;
      }
      continue;
    }
    const inner = tagToken.slice(1, -1).trim();
    const spaceIdx = inner.search(/\s/);
    const tagName = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toUpperCase();
    const attrText = spaceIdx === -1 ? '' : inner.slice(spaceIdx + 1);
    const el = doc.createElement(tagName.toLowerCase());
    if (attrText) parseAttributes(attrText, el);
    stack[stack.length - 1].appendChild(el);
    if (!VOID_TAGS.has(tagName) && !inner.endsWith('/')) {
      stack.push(el);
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
      this.style = createFakeStyle();
      this.classList = new FakeClassList();
      this._hidden = false;
      this._disabled = false;
      this._value = '';
      this._selected = false;
      this.checked = false;
      this.open = false;
      this.type = '';
      this.name = '';
      this.title = '';
      this.id = '';
      this.href = '';
      this.target = '';
      this.rel = '';
      this.colSpan = 1;
      this.clientWidth = 640;
      this.clientHeight = 320;
      this.width = 640;
      this.height = 320;
      this.scrollHeight = 120;
      this.scrollTop = 0;
      this.validity = { valid: true };
      this._text = '';
      this._listeners = new Map();
    }

    get hidden() {
      return this._hidden;
    }
    set hidden(val) {
      this._hidden = Boolean(val);
      if (this._hidden) this.attributes.set('hidden', '');
      else this.attributes.delete('hidden');
    }

    get disabled() {
      return this._disabled;
    }
    set disabled(val) {
      this._disabled = Boolean(val);
      if (this._disabled) this.attributes.set('disabled', '');
      else this.attributes.delete('disabled');
    }

    get value() {
      if (this.tagName === 'SELECT' && !this._value) {
        const opts = this.options;
        const selected = opts.find(o => o.selected) ?? opts[0];
        return selected ? selected.value : '';
      }
      return this._value;
    }
    set value(val) {
      this._value = String(val ?? '');
    }

    get valueAsNumber() {
      if (this._value === '' || this._value == null) return Number.NaN;
      return Number(this._value);
    }

    get selected() {
      return this._selected;
    }
    set selected(val) {
      this._selected = Boolean(val);
    }

    get options() {
      return this.children.filter(c => c.tagName === 'OPTION');
    }

    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._syncFromString(val);
    }

    get firstChild() {
      return this.children[0] ?? null;
    }

    get childNodes() {
      return this.children;
    }

    get textContent() {
      if (this.nodeType === 3) return this._text;
      if (this.children.length === 0) return this._text;
      return this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this._text = String(val ?? '');
    }

    get innerHTML() {
      return this.children.map(c => c.textContent).join('');
    }
    set innerHTML(html) {
      this.children = [];
      this._text = '';
      parseHtmlInto(this, String(html ?? ''), this.ownerDocument);
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      else if (name === 'class') this.className = str;
      else if (name === 'type') this.type = str;
      else if (name === 'name') this.name = str;
      else if (name === 'value') this._value = str;
      else if (name === 'title') this.title = str;
      else if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
    }

    getAttribute(name) {
      if (name === 'id' && this.id) return this.id;
      if (name === 'class' && this.className) return this.className;
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }

    hasAttribute(name) {
      if (name === 'hidden') return this._hidden;
      if (name === 'disabled') return this._disabled;
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this._hidden = false;
      if (name === 'disabled') this._disabled = false;
      if (name.startsWith('data-')) delete this.dataset[toDatasetKey(name)];
    }

    appendChild(child) {
      if (!child) return null;
      if (child.nodeType === 11) {
        const list = [...child.children];
        for (const item of list) this.appendChild(item);
        return child;
      }
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          this.appendChild(this.ownerDocument.createTextNode(n));
        } else if (n) {
          this.appendChild(n);
        }
      }
    }

    add(optionEl) {
      this.appendChild(optionEl);
    }

    after(...nodes) {
      if (!this.parentNode) return;
      const parent = this.parentNode;
      let idx = parent.children.indexOf(this);
      if (idx < 0) return;
      for (const n of nodes) {
        const node = typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n;
        if (!node) continue;
        if (node.parentNode) {
          const oldIdx = node.parentNode.children.indexOf(node);
          if (oldIdx >= 0) node.parentNode.children.splice(oldIdx, 1);
          idx = parent.children.indexOf(this);
        }
        node.parentNode = parent;
        parent.children.splice(idx + 1, 0, node);
        idx += 1;
      }
    }

    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }

    insertCell() {
      const td = this.ownerDocument.createElement('td');
      this.appendChild(td);
      return td;
    }

    getContext(kind) {
      return kind === '2d' ? createFake2dContext() : null;
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    }

    focus() {}

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      event.target ??= this;
      event.currentTarget = this;
      event.preventDefault ??= () => {};
      event.stopPropagation ??= () => {};
      const set = this._listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      const inlineProp = this[`on${event.type}`];
      if (typeof inlineProp === 'function') inlineProp(event);
      let node = this.parentNode;
      while (node) {
        const parentSet = node._listeners?.get(event.type);
        if (parentSet) {
          event.currentTarget = node;
          for (const fn of [...parentSet]) fn(event);
        }
        const parentInline = node[`on${event.type}`];
        if (typeof parentInline === 'function') {
          event.currentTarget = node;
          parentInline(event);
        }
        node = node.parentNode;
      }
      return true;
    }

    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }

    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1) {
            if (matchesSelector(child, selector)) out.push(child);
            visit(child);
          }
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    title: '',
    hidden: false,
    body: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const node = new FakeNode('#TEXT', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    createDocumentFragment() {
      return new FakeNode('#FRAGMENT', doc, 11);
    },
    getElementById(id) {
      return doc.body?.querySelector(`#${id}`) ?? null;
    },
    querySelector(selector) {
      return doc.body?.querySelector(selector) ?? null;
    },
    querySelectorAll(selector) {
      return doc.body?.querySelectorAll(selector) ?? [];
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
      const set = docListeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
    },
  };

  doc.body = new FakeNode('BODY', doc, 1);
  return doc;
}

function populateDetachedShellDom(doc) {
  doc.title = 'Market Desk';
  doc.body.replaceChildren();

  const header = doc.createElement('header');
  header.className = 'desk-bar detached-bar';
  const titleEl = doc.createElement('strong');
  titleEl.id = 'detached-title';
  titleEl.textContent = 'Market Desk';
  const symbolEl = doc.createElement('span');
  symbolEl.id = 'detached-symbol';
  const statusEl = doc.createElement('span');
  statusEl.id = 'detached-status';
  statusEl.className = 'detached-status dot-warn';
  statusEl.textContent = '◐ 엔진 연결 중';
  header.append(titleEl, symbolEl, statusEl);

  const rootEl = doc.createElement('main');
  rootEl.id = 'detached-root';
  rootEl.className = 'detached-root';

  doc.body.append(header, rootEl);
  return { titleEl, symbolEl, statusEl, rootEl };
}

class FakeOption {
  constructor(text = '', value = '', defaultSelected = false, selected = false) {
    const opt = globalThis.document.createElement('option');
    opt.textContent = text;
    opt.value = value;
    opt.selected = Boolean(defaultSelected || selected);
    return opt;
  }
}

class FakeResizeObserver {
  static instances = [];
  constructor(cb) {
    this.cb = cb;
    this.disconnected = false;
    FakeResizeObserver.instances.push(this);
  }
  observe() {}
  disconnect() {
    this.disconnected = true;
  }
}

class FakeImageData {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
}

function createWindowHarness() {
  const listeners = new Map();
  const postedMessages = [];
  let search = '';
  const origin = 'app://market-desk';

  const win = {
    devicePixelRatio: 1,
    location: {
      origin,
      get search() {
        return search;
      },
      set search(next) {
        search = String(next ?? '');
      },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return true;
    },
    postMessage(data, targetOrigin) {
      postedMessages.push({ data, targetOrigin });
    },
    emitMessage(data, { source = win, origin: msgOrigin = origin, ports } = {}) {
      win.dispatchEvent({ type: 'message', data, source, origin: msgOrigin, ports });
    },
    emitPageHide() {
      win.dispatchEvent({ type: 'pagehide' });
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    getPostedMessages() {
      return postedMessages;
    },
    clearPostedMessages() {
      postedMessages.length = 0;
    },
  };

  return win;
}

function installTimerAndRafSpies() {
  const activeTimeouts = new Map();
  const activeIntervals = new Map();
  const activeRafs = new Set();
  let nextRafId = 0;
  let tornDown = false;

  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    if (tornDown) return 0;
    const id = realSetTimeout((...cbArgs) => {
      activeTimeouts.delete(id);
      return fn(...cbArgs);
    }, ms, ...args);
    id.unref?.();
    activeTimeouts.set(id, { ms });
    return id;
  };
  globalThis.clearTimeout = id => {
    activeTimeouts.delete(id);
    return realClearTimeout(id);
  };
  globalThis.setInterval = (fn, ms = 0, ...args) => {
    if (tornDown) return 0;
    const id = realSetInterval(fn, ms, ...args);
    id.unref?.();
    activeIntervals.set(id, { ms });
    return id;
  };
  globalThis.clearInterval = id => {
    activeIntervals.delete(id);
    return realClearInterval(id);
  };
  globalThis.requestAnimationFrame = () => {
    const id = ++nextRafId;
    activeRafs.add(id);
    return id;
  };
  globalThis.cancelAnimationFrame = id => {
    activeRafs.delete(id);
  };

  return {
    activeTimeouts,
    activeIntervals,
    activeRafs,
    restore() {
      tornDown = true;
      for (const id of activeTimeouts.keys()) realClearTimeout(id);
      activeTimeouts.clear();
      for (const id of activeIntervals.keys()) realClearInterval(id);
      activeIntervals.clear();
      activeRafs.clear();
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      delete globalThis.requestAnimationFrame;
      delete globalThis.cancelAnimationFrame;
    },
  };
}

const winHarness = createWindowHarness();
let rpcCalls = [];
let subEvents = [];
let rpcHandler = null;
let deskClientLoaded = false;
let importCounter = 0;

function defaultRpcResponder(method, params = {}) {
  if (method === 'access.get') return { kr: true, us: true, usDepth: false };
  if (method === 'screener.page') {
    return {
      items: [
        {
          exchange: params.group === 'us' ? 'us' : params.group === 'kr' ? 'kr' : 'crypto',
          symbol: params.group === 'us' ? 'AAPL' : params.group === 'kr' ? '005930' : 'BTCUSDT',
          name: params.group === 'us' ? 'Apple' : params.group === 'kr' ? '삼성전자' : '비트코인',
          rank: 1,
          close: 100,
          rsi: 55.5,
          relativeVolume: 1.5,
          barTime: 1764115200,
          source: 'test',
        },
      ],
      total: 1,
      withinTop100: 1,
      rankedAt: '2026-11-26',
      asOf: 1764115200,
      next: null,
      complete: true,
    };
  }
  if (method === 'alerts.get') {
    return {
      enabled: true,
      desktop: false,
      rules: [
        {
          key: 'kr/005930/5m/rule-1',
          alert: {
            id: 'rule-1',
            scope: { exchange: 'kr', symbol: '005930', interval: '5m' },
            source: { kind: 'price' },
            condition: 'crossingUp',
            value: 70000,
            state: 'armed',
            title: '삼성전자 70,000 돌파',
          },
          status: { checked: true },
        },
      ],
      history: [],
    };
  }
  if (method === 'alerts.change') return { bulkResult: { created: 1, existing: 0 } };
  if (method === 'depth.snapshot') {
    return {
      bids: [[50000, 1.5], [49990, 2.0]],
      asks: [[50010, 1.2], [50020, 3.0]],
      source: 'test-depth',
      retryMs: 60,
    };
  }
  if (method === 'orderHistory.read') {
    const to = params.to ?? 1764115200;
    const from = params.from ?? to - 3600;
    return {
      enabled: true,
      from,
      to,
      books: [],
      bars: [{ time: to - 60, buy: 10, sell: 4, unknown: 1 }],
      levels: [],
      instruments: [{ market: params.market || 'kr', symbol: params.symbol || '005930' }],
    };
  }
  return {};
}

function createMockEnginePort() {
  const port = {
    onmessage: null,
    start() {},
    close() {},
    postMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.kind === 'call') {
        rpcCalls.push({ id: msg.id, method: msg.method, params: msg.params });
        queueMicrotask(() => {
          try {
            const handler = rpcHandler ?? defaultRpcResponder;
            const result = handler(msg.method, msg.params, msg.id);
            if (result && typeof result.then === 'function') {
              result.then(
                data => port.onmessage?.({ data: { kind: 'res', id: msg.id, ok: true, data } }),
                error => port.onmessage?.({ data: { kind: 'res', id: msg.id, ok: false, error: { message: error?.message || String(error) } } }),
              );
              return;
            }
            port.onmessage?.({ data: { kind: 'res', id: msg.id, ok: true, data: result } });
          } catch (error) {
            port.onmessage?.({ data: { kind: 'res', id: msg.id, ok: false, error: { message: error.message } } });
          }
        });
      } else if (msg.kind === 'sub') {
        subEvents.push({ op: 'sub', id: msg.id, channel: msg.channel, params: msg.params });
        queueMicrotask(() => {
          port.onmessage?.({
            data: { kind: 'event', id: msg.id, seq: 1, event: { type: 'open' } },
          });
        });
      } else if (msg.kind === 'unsub') {
        subEvents.push({ op: 'unsub', id: msg.id });
      }
    },
  };
  return port;
}

function respondAppCalls(responder) {
  for (const posted of winHarness.getPostedMessages()) {
    const msg = posted?.data;
    if (!msg || msg.type !== 'desk-app-call') continue;
    const result = responder(msg.action, msg.params);
    if (result !== undefined) {
      winHarness.emitMessage({ type: 'desk-app-res', id: msg.id, ok: true, data: result });
    }
  }
  winHarness.clearPostedMessages();
}

async function mountDetached(search, t, { onRpc, localWatchlist } = {}) {
  const timers = installTimerAndRafSpies();
  rpcCalls = [];
  subEvents = [];
  rpcHandler = onRpc ?? null;
  FakeResizeObserver.instances.length = 0;

  const doc = createFakeDom();
  const shell = populateDetachedShellDom(doc);
  const localStorage = createFakeStorage();
  const sessionStorage = createFakeStorage();
  if (localWatchlist) {
    localStorage.setItem('market-desk.screener.watchlist.v1', JSON.stringify(localWatchlist));
  }

  globalThis.window = winHarness;
  globalThis.addEventListener = winHarness.addEventListener;
  globalThis.removeEventListener = winHarness.removeEventListener;
  globalThis.location = winHarness.location;
  globalThis.document = doc;
  globalThis.localStorage = localStorage;
  globalThis.sessionStorage = sessionStorage;
  globalThis.Option = FakeOption;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.ImageData = FakeImageData;

  winHarness.location.search = search;
  winHarness.clearPostedMessages();

  if (!deskClientLoaded) {
    await import('../src/desk-client.js');
    deskClientLoaded = true;
  }
  winHarness.emitMessage('engine-port', { ports: [createMockEnginePort()] });
  winHarness.clearPostedMessages();

  const baseline = {
    message: winHarness.listenerCount('message'),
    storage: winHarness.listenerCount('storage'),
    watchlistChanged: winHarness.listenerCount('desk:watchlist-changed'),
  };

  let closed = false;
  const closeAndAssertClean = async () => {
    if (closed) return;
    closed = true;
    winHarness.emitPageHide();
    await flushMicrotasks();

    assert.equal(timers.activeTimeouts.size, 0, 'active setTimeout timers must be 0 after pagehide');
    assert.equal(timers.activeIntervals.size, 0, 'active setInterval timers must be 0 after pagehide');
    assert.equal(timers.activeRafs.size, 0, 'active requestAnimationFrame callbacks must be 0 after pagehide');
    assert.equal(winHarness.listenerCount('message'), baseline.message, 'appBridge message listener must be removed');
    assert.equal(winHarness.listenerCount('storage'), baseline.storage, 'storage listeners must be removed');
    assert.equal(winHarness.listenerCount('desk:watchlist-changed'), baseline.watchlistChanged, 'watchlist listeners must be removed');
    assert.equal(doc.listenerCount('visibilitychange'), 0, 'document visibilitychange listeners must be removed');
    for (const ro of FakeResizeObserver.instances) {
      assert.equal(ro.disconnected, true, 'ResizeObserver must be disconnected on pagehide');
    }
    const openedSubs = subEvents.filter(e => e.op === 'sub');
    const closedSubs = subEvents.filter(e => e.op === 'unsub');
    assert.equal(closedSubs.length, openedSubs.length, 'all subscriptions must be unsubscribed on pagehide');
  };

  t.after(async () => {
    try {
      await closeAndAssertClean();
    } finally {
      timers.restore();
    }
  });

  await import(`../src/detached.js?all_panels=${++importCounter}`);
  await flushMicrotasks();

  return { doc, shell, timers, localStorage, baseline, closeAndAssertClean };
}

async function verifySharedBridgeAndLifecycle(t, ctx, { nextSymbol, expectedSymbolText }) {
  const { shell, doc, closeAndAssertClean } = ctx;

  // 1. select-symbol event updates header & __deskHealth
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: nextSymbol,
  });
  await flushMicrotasks();
  assert.equal(globalThis.__deskHealth.market, nextSymbol.market);
  assert.equal(globalThis.__deskHealth.symbol, nextSymbol.symbol);
  assert.equal(shell.symbolEl.textContent, expectedSymbolText);

  // 2. access-changed direct payload + payload-less fallback RPC
  const accessCallsBefore = rpcCalls.filter(c => c.method === 'access.get').length;
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'access-changed',
    payload: { kr: false, us: true, usDepth: false },
  });
  await flushMicrotasks();
  assert.equal(globalThis.__deskHealth.accessError, '');

  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'access-changed',
    payload: null,
  });
  await flushMicrotasks();
  const accessCallsAfter = rpcCalls.filter(c => c.method === 'access.get').length;
  assert.equal(accessCallsAfter, accessCallsBefore + 1, 'payload-less access-changed must reload access.get');

  // 3. engine-state transitions: crashed -> restarting -> ready (via engine-port)
  winHarness.emitMessage({
    type: 'engine-state',
    status: 'crashed',
    message: '엔진 비정상 종료',
  });
  assert.equal(globalThis.__deskHealth.engineStatus, 'crashed');
  assert.equal(shell.statusEl.dataset.state, 'crashed');
  assert.equal(shell.statusEl.classList.contains('dot-off'), true);
  assert.equal(shell.statusEl.textContent, '○ 엔진 비정상 종료');

  winHarness.emitMessage({
    type: 'engine-state',
    status: 'restarting',
  });
  assert.equal(globalThis.__deskHealth.engineStatus, 'restarting');
  assert.equal(shell.statusEl.dataset.state, 'restarting');
  assert.equal(shell.statusEl.classList.contains('dot-warn'), true);
  assert.equal(shell.statusEl.textContent, '◐ 엔진 재시작 중');

  const accessBeforeRecovery = rpcCalls.filter(c => c.method === 'access.get').length;
  winHarness.emitMessage('engine-port', { ports: [createMockEnginePort()] });
  await flushMicrotasks();
  assert.equal(globalThis.__deskHealth.engineStatus, 'ready');
  assert.equal(shell.statusEl.dataset.state, 'ready');
  assert.equal(shell.statusEl.classList.contains('dot-ok'), true);
  assert.equal(shell.statusEl.textContent, '● 엔진 정상');
  assert.equal(
    rpcCalls.filter(c => c.method === 'access.get').length,
    accessBeforeRecovery + 1,
    'ready after engine down must reload access.get',
  );

  // 4. Clean teardown & post-pagehide isolation
  await closeAndAssertClean();

  const callsAtClose = rpcCalls.length;
  const healthAtClose = { ...globalThis.__deskHealth };
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: { market: 'kr', symbol: '000660' },
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'access-changed',
    payload: null,
  });
  winHarness.emitMessage({
    type: 'engine-state',
    status: 'error',
    message: '무시되어야 하는 오류',
  });
  await flushMicrotasks();

  assert.equal(rpcCalls.length, callsAtClose, 'post-pagehide events must not trigger RPC calls');
  assert.deepEqual(globalThis.__deskHealth, healthAtClose, 'post-pagehide events must not mutate __deskHealth');
  assert.equal(doc.body.querySelector('#detached-root').children.length >= 0, true);
}

test('detached watchlist panel mounts, renders, handles symbol.broadcast/access-changed/engine-state, and destroys without leaks', async t => {
  const ctx = await mountDetached('?panel=watchlist&market=crypto&symbol=BTCUSDT', t, {
    localWatchlist: [
      { exchange: 'us', symbol: 'NVDA', name: 'NVIDIA' },
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    ],
  });
  const { shell } = ctx;

  assert.equal(ctx.doc.title, '관심종목 · Market Desk');
  assert.equal(shell.titleEl.textContent, '관심종목');
  assert.equal(shell.symbolEl.textContent, 'Binance USDⓈ-M · BTCUSDT');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'watchlist');

  const rows = shell.rootEl.querySelectorAll('.watchlist-row');
  assert.equal(rows.length, 2);
  assert.equal(shell.rootEl.querySelector('.watchlist-count').textContent, '2개');

  // Outgoing symbol.broadcast on click
  winHarness.clearPostedMessages();
  rows[0].querySelector('.watchlist-select').click();
  assert.equal(globalThis.__deskHealth.market, 'us');
  assert.equal(globalThis.__deskHealth.symbol, 'NVDA');
  const broadcastMsg = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'symbol.broadcast',
  );
  assert.ok(broadcastMsg, 'clicking watchlist item must invoke symbol.broadcast');
  assert.deepEqual(broadcastMsg.data.params, { market: 'us', symbol: 'NVDA' });
  respondAppCalls(action => (action === 'symbol.broadcast' ? { ok: true } : undefined));

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'kr', symbol: '005930' },
    expectedSymbolText: '국내 주식 · 005930',
  });
  assert.equal(shell.rootEl.querySelector('.detached-watchlist').children.length, 0);
});

test('detached screener panel mounts, renders (screener.page next: null), handles symbol.broadcast/access-changed/engine-state, and destroys without leaks', async t => {
  const ctx = await mountDetached('?panel=screener&market=us&symbol=AAPL', t);
  const { shell } = ctx;

  assert.equal(ctx.doc.title, '종목 스크리너 · Market Desk');
  assert.equal(shell.titleEl.textContent, '종목 스크리너');
  assert.equal(shell.symbolEl.textContent, '미국 주식 · AAPL');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'screener');

  const panelEl = shell.rootEl.querySelector('#screener');
  assert.ok(panelEl);
  assert.equal(panelEl.hidden, false);
  assert.equal(panelEl.querySelector('[data-close]').hidden, true);
  const rows = panelEl.querySelectorAll('tbody tr[data-key]');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dataset.key, 'us/AAPL');

  // Outgoing symbol.broadcast on click keeps screener open
  winHarness.clearPostedMessages();
  rows[0].querySelector('.scan-symbol').click();
  await flushMicrotasks();
  assert.equal(panelEl.hidden, false);
  const broadcastMsg = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'symbol.broadcast',
  );
  assert.ok(broadcastMsg, 'clicking screener row must invoke symbol.broadcast');
  assert.deepEqual(broadcastMsg.data.params, { market: 'us', symbol: 'AAPL' });
  respondAppCalls(action => (action === 'symbol.broadcast' ? { ok: true } : undefined));

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'crypto', symbol: 'ETHUSDT' },
    expectedSymbolText: 'Binance USDⓈ-M · ETHUSDT',
  });
  assert.equal(shell.rootEl.children.length, 0);
});

test('detached alerts panel mounts, renders, handles select-symbol/access-changed/engine-state, and destroys 5000ms timer without leaks', async t => {
  const ctx = await mountDetached('?panel=alerts&market=kr&symbol=005930', t);
  const { shell, timers } = ctx;

  assert.equal(ctx.doc.title, '백그라운드 알림 · Market Desk');
  assert.equal(shell.titleEl.textContent, '백그라운드 알림');
  assert.equal(shell.symbolEl.textContent, '국내 주식 · 005930');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'alerts');

  assert.equal(timers.activeIntervals.size, 1, 'alerts panel must have 1 active 5000ms interval');
  assert.equal(shell.rootEl.querySelector('#desk-alerts').hidden, false);
  assert.equal(shell.rootEl.querySelector('#alerts-enabled').checked, true);
  assert.equal(shell.rootEl.querySelectorAll('#alerts-list li').length, 1);

  shell.rootEl.querySelector('#alerts-create').click();
  assert.match(shell.rootEl.querySelector('#alerts-status').textContent, /메인 차트 창/);

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'us', symbol: 'MSFT' },
    expectedSymbolText: '미국 주식 · MSFT',
  });
  assert.equal(shell.rootEl.children.length, 0);
});

test('detached depth panel mounts, renders, refreshes on select-symbol/access-changed/engine-state, and destroys without leaks', async t => {
  const ctx = await mountDetached('?panel=depth&market=us&symbol=AAPL', t, {
    onRpc(method) {
      if (method === 'access.get') return { kr: true, us: true, usDepth: false };
      return defaultRpcResponder(method);
    },
  });
  const { shell } = ctx;

  assert.equal(ctx.doc.title, '오더북 히트맵 · Market Desk');
  assert.equal(shell.titleEl.textContent, '오더북 히트맵');
  assert.equal(shell.symbolEl.textContent, '미국 주식 · AAPL');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'depth');

  assert.ok(shell.rootEl.querySelector('#depth-canvas'));
  assert.equal(shell.rootEl.querySelector('#book-viewer').hidden, false);
  assert.ok(rpcCalls.some(c => c.method === 'depth.snapshot' && c.params?.symbol === 'AAPL'));

  // access-changed enabling usDepth switches depth panel from polling to subscribeDepth
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'access-changed',
    payload: { kr: true, us: true, usDepth: true },
  });
  await flushMicrotasks();
  assert.equal(shell.rootEl.querySelector('#book-viewer').hidden, true);
  assert.equal(subEvents.filter(e => e.op === 'sub' && e.channel === 'depth').length, 1);

  // select-symbol refreshes depth for the newly selected symbol
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: { market: 'crypto', symbol: 'BTCUSDT' },
  });
  await flushMicrotasks();
  assert.ok(rpcCalls.some(c => c.method === 'depth.snapshot' && c.params?.market === 'crypto' && c.params?.symbol === 'BTCUSDT'));

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'crypto', symbol: 'ETHUSDT' },
    expectedSymbolText: 'Binance USDⓈ-M · ETHUSDT',
  });
  assert.equal(shell.rootEl.children.length, 0);
});

test('detached order-history panel mounts, renders, refreshes on select-symbol/access-changed/engine-state, and destroys without leaks', async t => {
  const ctx = await mountDetached('?panel=order-history&market=kr&symbol=005930', t);
  const { shell, timers } = ctx;

  assert.equal(ctx.doc.title, '체결·호가 이력 · Market Desk');
  assert.equal(shell.titleEl.textContent, '체결·호가 이력');
  assert.equal(shell.symbolEl.textContent, '국내 주식 · 005930');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'order-history');

  assert.equal(timers.activeIntervals.size, 1, 'order-history must start 15000ms polling interval');
  assert.equal(FakeResizeObserver.instances.length, 1);
  assert.equal(rpcCalls.filter(c => c.method === 'orderHistory.read').length, 1);
  assert.match(shell.rootEl.querySelector('[data-summary]').textContent, /체결량/);

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'us', symbol: 'NVDA' },
    expectedSymbolText: '미국 주식 · NVDA',
  });
  assert.ok(rpcCalls.filter(c => c.method === 'orderHistory.read').length >= 2);
  assert.equal(shell.rootEl.querySelector('#order-history').children.length, 0);
});

test('detached logs panel mounts, renders recent/live logs, handles select-symbol/access-changed/engine-state, and destroys without leaks', async t => {
  const ctx = await mountDetached('?panel=logs', t);
  const { shell } = ctx;

  assert.equal(ctx.doc.title, '로그 · Market Desk');
  assert.equal(shell.titleEl.textContent, '로그');
  assert.equal(shell.symbolEl.textContent, 'Binance USDⓈ-M · BTCUSDT');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'logs');

  const logsCall = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'logs.recent',
  );
  assert.ok(logsCall, 'logs panel must call logs.recent on mount');
  assert.deepEqual(logsCall.data.params, { limit: 500 });

  respondAppCalls(action => (
    action === 'logs.recent'
      ? { entries: [{ level: 'info', scope: 'boot', message: '초기 로그', at: 1764115200000 }] }
      : undefined
  ));
  await flushMicrotasks();

  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { level: 'warn', scope: 'feed', message: '실시간 로그', at: 1764115201000 },
  });

  const messages = shell.rootEl.querySelectorAll('.log-entry .log-message').map(el => el.textContent);
  assert.deepEqual(messages, ['초기 로그', '실시간 로그']);

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'kr', symbol: '005930' },
    expectedSymbolText: '국내 주식 · 005930',
  });
  assert.equal(shell.rootEl.children.length, 0);
});

test('invalid ?panel=unknown falls back to watchlist and supports full bridge + leak-free teardown', async t => {
  const ctx = await mountDetached('?panel=unknown&market=us&symbol=MSFT', t, {
    localWatchlist: [{ exchange: 'us', symbol: 'MSFT', name: 'Microsoft' }],
  });
  const { shell } = ctx;

  assert.equal(ctx.doc.title, '관심종목 · Market Desk');
  assert.equal(shell.titleEl.textContent, '관심종목');
  assert.equal(shell.symbolEl.textContent, '미국 주식 · MSFT');
  assert.equal(globalThis.__deskHealth.ready, true);
  assert.equal(globalThis.__deskHealth.panel, 'watchlist');
  assert.equal(globalThis.__deskHealth.market, 'us');
  assert.equal(globalThis.__deskHealth.symbol, 'MSFT');

  const watchHost = shell.rootEl.querySelector('.detached-watchlist');
  assert.ok(watchHost, 'invalid panel query must fall back to mounting watchlist');
  const rows = watchHost.querySelectorAll('.watchlist-row');
  assert.equal(rows.length, 1);

  winHarness.clearPostedMessages();
  rows[0].querySelector('.watchlist-select').click();
  const broadcastMsg = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'symbol.broadcast',
  );
  assert.ok(broadcastMsg);
  assert.deepEqual(broadcastMsg.data.params, { market: 'us', symbol: 'MSFT' });
  respondAppCalls(action => (action === 'symbol.broadcast' ? { ok: true } : undefined));

  await verifySharedBridgeAndLifecycle(t, ctx, {
    nextSymbol: { market: 'crypto', symbol: 'BTCUSDT' },
    expectedSymbolText: 'Binance USDⓈ-M · BTCUSDT',
  });
  assert.equal(watchHost.children.length, 0);
});
