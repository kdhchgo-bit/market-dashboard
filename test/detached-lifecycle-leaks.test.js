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
const waitMs = ms => new Promise(resolvePromise => realSetTimeout(resolvePromise, ms));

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
  const getCalls = [];
  return {
    getItem(key) {
      getCalls.push(String(key));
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
    getGetCalls() {
      return getCalls;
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
  observe() {}
  disconnect() {}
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
  const listenerOps = [];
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
      listenerOps.push({ op: 'add', type, fn });
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
      listenerOps.push({ op: 'remove', type, fn });
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) fn(event);
      }
      return true;
    },
    postMessage() {},
    emitMessage(data, { source = win, origin: msgOrigin = origin, ports } = {}) {
      win.dispatchEvent({ type: 'message', data, source, origin: msgOrigin, ports });
    },
    emitPageHide() {
      win.dispatchEvent({ type: 'pagehide' });
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    getListeners(type) {
      return [...(listeners.get(type) ?? [])];
    },
    getListenerOps() {
      return listenerOps;
    },
    clearListenerOps() {
      listenerOps.length = 0;
    },
  };

  return win;
}

const winHarness = createWindowHarness();
let rpcCalls = [];
let subEvents = [];
let rpcHandler = null;
let deskClientAttached = false;
let importCounter = 0;

function defaultRpcResponder(method) {
  if (method === 'access.get') return { kr: true, us: true, usDepth: true };
  if (method === 'screener.page') return { items: [], total: 0, withinTop100: 0, rankedAt: '2026-11-26', asOf: 1764115200, next: null, complete: true };
  if (method === 'alerts.get') return { enabled: true, desktop: false, rules: [], history: [] };
  if (method === 'depth.snapshot') return { bids: [], asks: [], source: 'test', retryMs: 25 };
  return {};
}

const mockEnginePort = {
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
              data => mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: true, data } }),
              error => mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: false, error: { message: error?.message || String(error) } } }),
            );
            return;
          }
          mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: true, data: result } });
        } catch (error) {
          mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: false, error: { message: error.message } } });
        }
      });
    } else if (msg.kind === 'sub') {
      subEvents.push({ op: 'sub', id: msg.id, channel: msg.channel, params: msg.params });
      queueMicrotask(() => {
        mockEnginePort.onmessage?.({
          data: { kind: 'event', id: msg.id, seq: 1, event: { type: 'open' } },
        });
      });
    } else if (msg.kind === 'unsub') {
      subEvents.push({ op: 'unsub', id: msg.id });
    }
  },
};

function installTimerAndRafSpies() {
  const activeTimeouts = new Map();
  const activeIntervals = new Map();
  const createdTimeouts = [];
  const clearedTimeoutIds = new Set();
  const createdIntervals = [];
  const clearedIntervalIds = new Set();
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
    createdTimeouts.push({ id, ms });
    return id;
  };
  globalThis.clearTimeout = id => {
    if (id != null) clearedTimeoutIds.add(id);
    activeTimeouts.delete(id);
    return realClearTimeout(id);
  };
  globalThis.setInterval = (fn, ms = 0, ...args) => {
    if (tornDown) return 0;
    const id = realSetInterval(fn, ms, ...args);
    id.unref?.();
    activeIntervals.set(id, { ms });
    createdIntervals.push({ id, ms });
    return id;
  };
  globalThis.clearInterval = id => {
    if (id != null) clearedIntervalIds.add(id);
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
    createdTimeouts,
    clearedTimeoutIds,
    createdIntervals,
    clearedIntervalIds,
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

async function mountDetachedForTest(search, t, { onRpc } = {}) {
  const timers = installTimerAndRafSpies();
  rpcCalls = [];
  subEvents = [];
  rpcHandler = onRpc ?? null;

  const doc = createFakeDom();
  const shell = populateDetachedShellDom(doc);
  const localStorage = createFakeStorage();
  const sessionStorage = createFakeStorage();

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
  winHarness.clearListenerOps();

  if (!deskClientAttached) {
    await import('../src/desk-client.js');
    winHarness.emitMessage('engine-port', { ports: [mockEnginePort] });
    deskClientAttached = true;
    winHarness.clearListenerOps();
  }

  t.after(() => {
    winHarness.emitPageHide();
    timers.restore();
  });

  await import(`../src/detached.js?leak_case=${++importCounter}`);
  await waitMs(5);

  return { doc, shell, timers, localStorage, sessionStorage };
}

test('detached depth window stops getDepth polling and leaves 0 active timers on pagehide', async t => {
  let depthCalls = 0;
  const { timers } = await mountDetachedForTest('?panel=depth&market=crypto&symbol=BTCUSDT', t, {
    onRpc(method) {
      if (method === 'access.get') return { kr: false, us: false, usDepth: false };
      if (method === 'depth.snapshot') {
        depthCalls += 1;
        return {
          bids: [[50000, 1.5], [49990, 2.0]],
          asks: [[50010, 1.2], [50020, 3.0]],
          source: 'binance',
          retryMs: 30,
        };
      }
      return defaultRpcResponder(method);
    },
  });

  assert.ok(depthCalls >= 1, 'depth panel must start polling getDepth on open');
  assert.ok(timers.activeTimeouts.size >= 1, 'depth polling must have an active setTimeout before pagehide');

  winHarness.emitPageHide();
  const callsAtPageHide = depthCalls;

  assert.equal(timers.activeTimeouts.size, 0, 'all setTimeout timers must be cleared immediately on pagehide');
  assert.equal(timers.activeIntervals.size, 0, 'all setInterval timers must be cleared immediately on pagehide');
  assert.equal(timers.activeRafs.size, 0, 'DomHeatmap requestAnimationFrame loop must be cancelled on pagehide');

  await waitMs(75);
  assert.equal(depthCalls, callsAtPageHide, 'getDepth must not be polled again after pagehide');
  assert.equal(timers.activeTimeouts.size, 0, '0 setTimeout timers may remain after waiting past retryMs');
  assert.equal(timers.activeIntervals.size, 0, '0 setInterval timers may remain after waiting past retryMs');
});

test('detached depth window aborts in-flight getDepth and closes subscribeDepth on pagehide with 0 active timers', async t => {
  await t.test('in-flight getDepth resolving after pagehide does not reschedule polling', async subT => {
    let resolveInFlight;
    let depthCalls = 0;
    const { timers } = await mountDetachedForTest('?panel=depth&market=crypto&symbol=ETHUSDT', subT, {
      onRpc(method) {
        if (method === 'access.get') return { kr: false, us: false, usDepth: false };
        if (method === 'depth.snapshot') {
          depthCalls += 1;
          return new Promise(resolvePromise => {
            resolveInFlight = resolvePromise;
          });
        }
        return defaultRpcResponder(method);
      },
    });

    assert.equal(depthCalls, 1, 'initial getDepth call should be in flight');
    winHarness.emitPageHide();

    resolveInFlight?.({ bids: [], asks: [], source: 'binance', retryMs: 20 });
    await waitMs(40);

    assert.equal(depthCalls, 1, 'no follow-up getDepth poll may occur after pagehide');
    assert.equal(timers.activeTimeouts.size, 0, '0 active setTimeout timers after in-flight depth settles');
    assert.equal(timers.activeIntervals.size, 0, '0 active setInterval timers after in-flight depth settles');
  });

  await t.test('US usDepth subscription unsubscribes cleanly on pagehide with 0 active timers', async subT => {
    const { timers } = await mountDetachedForTest('?panel=depth&market=us&symbol=AAPL', subT, {
      onRpc(method) {
        if (method === 'access.get') return { kr: true, us: true, usDepth: true };
        return defaultRpcResponder(method);
      },
    });

    const openedSubs = subEvents.filter(e => e.op === 'sub' && e.channel === 'depth');
    assert.equal(openedSubs.length, 1, 'usDepth must open one depth subscription');

    winHarness.emitPageHide();
    await waitMs(10);

    const closedSubs = subEvents.filter(e => e.op === 'unsub' && e.id === openedSubs[0].id);
    assert.equal(closedSubs.length, 1, 'pagehide must send unsub for the active depth subscription');
    assert.equal(timers.activeTimeouts.size, 0, '0 active setTimeout timers after depth subscription close');
    assert.equal(timers.activeIntervals.size, 0, '0 active setInterval timers after depth subscription close');
  });
});

test('detached alerts window clears its 5000ms setInterval timer cleanly on pagehide', async t => {
  const { timers } = await mountDetachedForTest('?panel=alerts&market=crypto&symbol=BTCUSDT', t);

  const alertsIntervals = timers.createdIntervals.filter(entry => entry.ms === 5000);
  assert.equal(alertsIntervals.length, 1, 'alerts panel must register one 5000ms setInterval');
  assert.equal(timers.activeIntervals.size, 1, '5000ms interval must be active before pagehide');

  const intervalId = alertsIntervals[0].id;
  assert.equal(timers.clearedIntervalIds.has(intervalId), false);

  winHarness.emitPageHide();

  assert.equal(timers.clearedIntervalIds.has(intervalId), true, 'pagehide must call clearInterval on the 5000ms timer');
  assert.equal(timers.activeIntervals.size, 0, '0 active setInterval timers must remain after pagehide');
  assert.equal(timers.activeTimeouts.size, 0, '0 active setTimeout timers must remain after pagehide');
});

test('detached screener window removes window desk:watchlist-changed and storage listeners cleanly on pagehide', async t => {
  assert.equal(winHarness.listenerCount('desk:watchlist-changed'), 0, 'precondition: no desk:watchlist-changed listeners');
  assert.equal(winHarness.listenerCount('storage'), 0, 'precondition: no storage listeners');

  const { localStorage, timers } = await mountDetachedForTest('?panel=screener&market=us&symbol=AAPL', t);

  assert.equal(winHarness.listenerCount('desk:watchlist-changed'), 1, 'screener must add desk:watchlist-changed listener on window');
  assert.equal(winHarness.listenerCount('storage'), 1, 'screener must add storage listener on window');

  const addedWatchlistFn = winHarness.getListeners('desk:watchlist-changed')[0];
  const addedStorageFn = winHarness.getListeners('storage')[0];
  assert.equal(typeof addedWatchlistFn, 'function');
  assert.equal(typeof addedStorageFn, 'function');

  winHarness.emitPageHide();

  assert.equal(winHarness.listenerCount('desk:watchlist-changed'), 0, 'pagehide must remove desk:watchlist-changed listener from window');
  assert.equal(winHarness.listenerCount('storage'), 0, 'pagehide must remove storage listener from window');
  assert.equal(timers.activeTimeouts.size, 0, '0 active setTimeout timers must remain after screener pagehide');
  assert.equal(timers.activeIntervals.size, 0, '0 active setInterval timers must remain after screener pagehide');

  const ops = winHarness.getListenerOps();
  assert.ok(
    ops.some(op => op.op === 'remove' && op.type === 'desk:watchlist-changed' && op.fn === addedWatchlistFn),
    'removeEventListener must be called with the exact desk:watchlist-changed handler',
  );
  assert.ok(
    ops.some(op => op.op === 'remove' && op.type === 'storage' && op.fn === addedStorageFn),
    'removeEventListener must be called with the exact storage handler',
  );

  const storageReadsBefore = localStorage.getGetCalls().length;
  winHarness.dispatchEvent({ type: 'desk:watchlist-changed' });
  winHarness.dispatchEvent({ type: 'storage', key: 'market-desk.screener.watchlist.v1' });
  assert.equal(
    localStorage.getGetCalls().length,
    storageReadsBefore,
    'dispatching watchlist/storage events after pagehide must not trigger stale screener reads',
  );
});
