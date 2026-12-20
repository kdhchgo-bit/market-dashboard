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

const VOID_TAGS = new Set([
  'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT',
  'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR',
]);

function toDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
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
  return String(selector)
    .split(',')
    .some(sel => matchesSingleSelector(el, sel));
}

function createFake2dContext() {
  return {
    fillStyle: '#000',
    strokeStyle: '#000',
    font: '11px system-ui',
    lineWidth: 1,
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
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
      if (this.tagName === 'SELECT') {
        const opts = this.options;
        if (this._value && opts.some(o => o.value === this._value)) {
          return this._value;
        }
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
        event.currentTarget = node;
        const parentSet = node._listeners?.get(event.type);
        if (parentSet) {
          for (const fn of [...parentSet]) fn(event);
        }
        const parentInline = node[`on${event.type}`];
        if (typeof parentInline === 'function') parentInline(event);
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
    this.observed = [];
    this.disconnected = false;
    FakeResizeObserver.instances.push(this);
  }
  observe(el) {
    this.observed.push(el);
  }
  disconnect() {
    this.disconnected = true;
    this.observed.length = 0;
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
    getListenerCount(type) {
      return listeners.get(type)?.size ?? 0;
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
    getPostedMessages() {
      return postedMessages;
    },
    clearPostedMessages() {
      postedMessages.length = 0;
    },
  };

  return win;
}

const winHarness = createWindowHarness();

let rpcResponder = method => {
  if (method === 'access.get') return { kr: true, us: true, usDepth: true };
  if (method === 'screener.page') {
    return { items: [], total: 0, withinTop100: 0, rankedAt: '2026-11-26', asOf: 1764115200, next: null };
  }
  if (method === 'alerts.get') return { enabled: true, desktop: false, rules: [], history: [] };
  if (method === 'alerts.change') return { bulkResult: { created: 0, existing: 0 } };
  if (method === 'depth.snapshot') return { bids: [], asks: [], source: 'test' };
  if (method === 'orderHistory.read') {
    return { enabled: false, from: 1764111600, to: 1764115200, books: [], bars: [], levels: [], instruments: [] };
  }
  return {};
};

const mockEnginePort = {
  onmessage: null,
  start() {},
  close() {},
  postMessage(msg) {
    if (msg?.kind === 'call') {
      queueMicrotask(() => {
        try {
          const data = rpcResponder(msg.method, msg.params);
          mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: true, data } });
        } catch (error) {
          mockEnginePort.onmessage?.({ data: { kind: 'res', id: msg.id, ok: false, error: { message: error.message } } });
        }
      });
    }
  },
};

function installGlobals(storage) {
  const doc = createFakeDom();
  const shell = populateDetachedShellDom(doc);
  globalThis.window = winHarness;
  globalThis.location = winHarness.location;
  globalThis.document = doc;
  globalThis.localStorage = storage ?? createFakeStorage();
  globalThis.sessionStorage = createFakeStorage();
  globalThis.Option = FakeOption;
  globalThis.ResizeObserver = FakeResizeObserver;
  return { doc, shell };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

let deskClientAttached = false;
let importCounter = 0;

async function mountDetachedWithQuery(search, t, { onRpc, storage } = {}) {
  const activeIntervals = new Set();
  const activeTimeouts = new Set();
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let tornDown = false;

  globalThis.setInterval = (fn, ms, ...args) => {
    if (tornDown) return 0;
    const id = realSetInterval(fn, ms, ...args);
    id.unref?.();
    activeIntervals.add(id);
    return id;
  };
  globalThis.clearInterval = id => {
    activeIntervals.delete(id);
    return realClearInterval(id);
  };
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (tornDown) return 0;
    const id = realSetTimeout((...cbArgs) => {
      activeTimeouts.delete(id);
      return fn(...cbArgs);
    }, ms, ...args);
    activeTimeouts.add(id);
    return id;
  };
  globalThis.clearTimeout = id => {
    activeTimeouts.delete(id);
    return realClearTimeout(id);
  };

  if (onRpc) rpcResponder = onRpc;
  else {
    rpcResponder = method => {
      if (method === 'access.get') return { kr: true, us: true, usDepth: true };
      if (method === 'screener.page') {
        return { items: [], total: 0, withinTop100: 0, rankedAt: '2026-11-26', asOf: 1764115200, next: null };
      }
      if (method === 'alerts.get') return { enabled: true, desktop: false, rules: [], history: [] };
      if (method === 'alerts.change') return { bulkResult: { created: 0, existing: 0 } };
      if (method === 'depth.snapshot') return { bids: [], asks: [], source: 'test' };
      if (method === 'orderHistory.read') {
        return { enabled: false, from: 1764111600, to: 1764115200, books: [], bars: [], levels: [], instruments: [] };
      }
      return {};
    };
  }

  const { doc, shell } = installGlobals(storage);
  winHarness.location.search = search;
  winHarness.clearPostedMessages();
  FakeResizeObserver.instances.length = 0;

  if (!deskClientAttached) {
    await import('../src/desk-client.js');
    winHarness.emitMessage('engine-port', { ports: [mockEnginePort] });
    winHarness.clearPostedMessages();
    deskClientAttached = true;
  }

  const listenerBaseline = {
    message: winHarness.getListenerCount('message'),
    storage: winHarness.getListenerCount('storage'),
    watchlistChanged: winHarness.getListenerCount('desk:watchlist-changed'),
  };

  await import(`../src/detached.js?extra=${++importCounter}`);

  const teardownAndRestore = async () => {
    if (!tornDown) {
      winHarness.emitPageHide();
      await flush();
      tornDown = true;
      for (const id of activeIntervals) realClearInterval(id);
      activeIntervals.clear();
      for (const id of activeTimeouts) realClearTimeout(id);
      activeTimeouts.clear();
      globalThis.setInterval = realSetInterval;
      globalThis.clearInterval = realClearInterval;
      globalThis.setTimeout = realSetTimeout;
      globalThis.clearTimeout = realClearTimeout;
    }
  };

  t.after(teardownAndRestore);

  return {
    doc,
    shell,
    activeIntervals,
    activeTimeouts,
    listenerBaseline,
    emitPageHideAndWait: async () => {
      winHarness.emitPageHide();
      await flush();
    },
  };
}

test('cross-window sync: watchlist symbol.broadcast syncs to order-history via select-symbol and updates scope', async t => {
  const { shell: watchShell } = await mountDetachedWithQuery('?panel=watchlist&market=crypto&symbol=BTCUSDT', t);

  globalThis.localStorage.setItem(
    'market-desk.screener.watchlist.v1',
    JSON.stringify([
      { exchange: 'us', symbol: 'NVDA', name: 'NVIDIA' },
      { exchange: 'kr', symbol: '005930', name: '삼성전자' },
    ]),
  );
  winHarness.dispatchEvent({ type: 'storage', key: 'market-desk.screener.watchlist.v1' });

  const watchRows = watchShell.rootEl.querySelectorAll('.watchlist-row');
  assert.equal(watchRows.length, 2);
  assert.equal(watchShell.rootEl.querySelector('.watchlist-count')?.textContent, '2개');

  winHarness.clearPostedMessages();
  watchRows[0].querySelector('.watchlist-select').click();

  assert.equal(globalThis.__deskHealth.market, 'us');
  assert.equal(globalThis.__deskHealth.symbol, 'NVDA');
  assert.equal(watchShell.symbolEl.textContent, '미국 주식 · NVDA');

  const broadcastCall = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'symbol.broadcast',
  );
  assert.ok(broadcastCall, 'watchlist selection must emit symbol.broadcast');
  assert.deepEqual(broadcastCall.data.params, { market: 'us', symbol: 'NVDA' });
  winHarness.emitMessage({ type: 'desk-app-res', id: broadcastCall.data.id, ok: true, data: { ok: true } });

  // Tear down watchlist window before mounting order-history window
  winHarness.emitPageHide();
  await flush();

  const ohRequests = [];
  const { shell: ohShell } = await mountDetachedWithQuery('?panel=order-history&market=kr&symbol=000660', t, {
    onRpc(method, params) {
      if (method === 'access.get') return { kr: true, us: true, usDepth: true };
      if (method === 'orderHistory.read') {
        ohRequests.push(params);
        return {
          enabled: true,
          from: params.from,
          to: params.to,
          books: [],
          bars: [{ time: params.to - 60, buy: 12, sell: 5, unknown: 0 }],
          levels: [],
          instruments: [{ market: 'kr', symbol: '000660' }],
        };
      }
      return {};
    },
  });

  await flush();
  assert.equal(ohRequests.length, 1);
  assert.equal(ohRequests[0].market, 'kr');
  assert.equal(ohRequests[0].symbol, '000660');

  // Relay broadcasted symbol from watchlist as select-symbol event into order-history window
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: broadcastCall.data.params,
  });
  await flush();

  assert.equal(globalThis.__deskHealth.panel, 'order-history');
  assert.equal(globalThis.__deskHealth.market, 'us');
  assert.equal(globalThis.__deskHealth.symbol, 'NVDA');
  assert.equal(ohShell.symbolEl.textContent, '미국 주식 · NVDA');
  assert.equal(ohRequests.length, 2, 'select-symbol must trigger order-history refresh');

  const scopeSelect = ohShell.rootEl.querySelector('[data-scope]');
  assert.ok(scopeSelect, 'order-history scope select must exist');
  const optionValues = scopeSelect.options.map(o => o.value);
  assert.equal(optionValues.includes('us/NVDA'), true, 'scope options must include synced symbol');

  // Switch order-history scope to the synced symbol and confirm query targets us/NVDA
  scopeSelect.value = 'us/NVDA';
  scopeSelect.dispatchEvent({ type: 'change' });
  await flush();

  assert.equal(ohRequests.length, 3);
  assert.equal(ohRequests[2].market, 'us');
  assert.equal(ohRequests[2].symbol, 'NVDA');
});

test('cross-window sync & screener behaviors: screener filters, star watchlist sync, bulk alert, symbol.broadcast -> watchlist', async t => {
  const rpcCalls = [];
  const { shell: screenerShell } = await mountDetachedWithQuery('?panel=screener&market=crypto&symbol=BTCUSDT', t, {
    onRpc(method, params) {
      rpcCalls.push({ method, params });
      if (method === 'access.get') return { kr: true, us: true, usDepth: true };
      if (method === 'screener.page') {
        return {
          items: [
            {
              exchange: 'crypto',
              symbol: 'ETHUSDT',
              name: '이더리움',
              rank: 2,
              close: 3500,
              rsi: 68.4,
              relativeVolume: 2.1,
              barTime: 1764115200,
              source: 'Binance',
            },
            {
              exchange: 'crypto',
              symbol: 'SOLUSDT',
              name: '솔라나',
              rank: 5,
              close: 210,
              rsi: 41.2,
              relativeVolume: 0.9,
              barTime: 1764115200,
              source: 'Binance',
            },
          ],
          total: 2,
          withinTop100: 2,
          rankedAt: '2026-11-26',
          asOf: 1764115200,
          next: null,
        };
      }
      if (method === 'alerts.change') {
        return { bulkResult: { created: 1, existing: 0 } };
      }
      return {};
    },
  });

  await flush();

  const screenerEl = screenerShell.rootEl.querySelector('#screener');
  const toggleBtn = screenerShell.rootEl.querySelector('#screener-toggle');
  assert.ok(screenerEl);
  assert.equal(screenerEl.hidden, false);
  assert.equal(screenerEl.querySelector('[data-close]').hidden, true);

  let rows = screenerEl.querySelectorAll('tbody tr[data-key]');
  assert.equal(rows.length, 2);

  // Filter by RSI >= 50 so only ETHUSDT remains visible
  const rsiMin = screenerEl.querySelector('input[name="rsiMin"]');
  rsiMin.value = '50';
  rsiMin.dispatchEvent({ type: 'input' });

  rows = screenerEl.querySelectorAll('tbody tr[data-key]');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dataset.key, 'crypto/ETHUSDT');

  // Star ETHUSDT to add to shared watchlist storage
  rows[0].querySelector('.scan-star').click();
  const savedWatch = JSON.parse(globalThis.localStorage.getItem('market-desk.screener.watchlist.v1'));
  assert.deepEqual(savedWatch, [{ exchange: 'crypto', symbol: 'ETHUSDT', name: '이더리움' }]);

  // Submit bulk alert creation through detached screener createAlerts bridge
  const bulkBtn = screenerEl.querySelector('[data-alert]');
  assert.equal(bulkBtn.disabled, false);
  bulkBtn.click();
  await flush();
  const bulkCall = rpcCalls.find(c => c.method === 'alerts.change');
  assert.ok(bulkCall, 'screener bulk alert must call alerts.change');
  assert.equal(bulkCall.params.action, 'bulk');
  assert.deepEqual(bulkCall.params.instruments, [{ exchange: 'crypto', symbol: 'ETHUSDT' }]);
  assert.match(screenerEl.querySelector('[data-alert-status]').textContent, /새로 등록 1개/);

  // Click symbol in screener -> emits symbol.broadcast and keeps detached screener open after microtask
  winHarness.clearPostedMessages();
  rows = screenerEl.querySelectorAll('tbody tr[data-key]');
  rows[0].querySelector('.scan-symbol').click();
  await flush();

  assert.equal(screenerEl.hidden, false, 'detached screener must stay visible after symbol select');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(globalThis.__deskHealth.symbol, 'ETHUSDT');
  assert.equal(screenerShell.symbolEl.textContent, 'Binance USDⓈ-M · ETHUSDT');

  const screenerBroadcast = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'symbol.broadcast',
  );
  assert.ok(screenerBroadcast);
  assert.deepEqual(screenerBroadcast.data.params, { market: 'crypto', symbol: 'ETHUSDT' });
  winHarness.emitMessage({ type: 'desk-app-res', id: screenerBroadcast.data.id, ok: true, data: {} });

  // Tear down screener and mount watchlist window sharing localStorage, then relay select-symbol
  const sharedStorage = globalThis.localStorage;
  winHarness.emitPageHide();
  await flush();

  const { shell: watchShell } = await mountDetachedWithQuery('?panel=watchlist&market=kr&symbol=005930', t, {
    storage: sharedStorage,
  });
  assert.equal(watchShell.rootEl.querySelectorAll('.watchlist-row').length, 1);

  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: screenerBroadcast.data.params,
  });

  assert.equal(globalThis.__deskHealth.market, 'crypto');
  assert.equal(globalThis.__deskHealth.symbol, 'ETHUSDT');
  assert.equal(watchShell.symbolEl.textContent, 'Binance USDⓈ-M · ETHUSDT');
  assert.match(watchShell.rootEl.querySelector('.watchlist-symbol').textContent, /ETHUSDT/);

  // Removing from watchlist updates storage and renders empty message
  watchShell.rootEl.querySelector('.watchlist-remove').click();
  assert.equal(watchShell.rootEl.querySelectorAll('.watchlist-row').length, 0);
  assert.equal(watchShell.rootEl.querySelector('.watchlist-empty').hidden, false);
  assert.equal(globalThis.localStorage.getItem('market-desk.screener.watchlist.v1'), '[]');
});

test('logs panel: level filter, real-time desk-log append, clear, and 500-entry ring buffer cap', async t => {
  const { shell } = await mountDetachedWithQuery('?panel=logs', t);

  const logsCall = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'logs.recent',
  );
  assert.ok(logsCall);

  winHarness.emitMessage({
    type: 'desk-app-res',
    id: logsCall.data.id,
    ok: true,
    data: {
      entries: [
        { level: 'info', scope: 'boot', message: '초기 정보 로그', at: 1764115200000 },
        { level: 'warn', scope: 'feed', message: '초기 경고 로그', at: 1764115201000 },
        { level: 'error', scope: 'engine', message: '초기 오류 로그', at: 1764115202000 },
      ],
    },
  });
  await flush();

  const filterSelect = shell.rootEl.querySelector('.log-toolbar select');
  assert.ok(filterSelect, 'level filter select must exist');
  const getVisibleMessages = () => shell.rootEl
    .querySelectorAll('.log-entry .log-message')
    .map(el => el.textContent);

  assert.deepEqual(getVisibleMessages(), ['초기 정보 로그', '초기 경고 로그', '초기 오류 로그']);

  // Filter to warn (warn + error)
  filterSelect.value = 'warn';
  filterSelect.dispatchEvent({ type: 'change' });
  assert.deepEqual(getVisibleMessages(), ['초기 경고 로그', '초기 오류 로그']);

  // Real-time desk-log append while warn filter is active:
  // info is buffered but hidden, warn & error append immediately
  winHarness.emitMessage({
    type: 'desk-log',
    // also verify non-desk-app-event noise is ignored
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { level: 'info', scope: 'ws', message: '실시간 정보 로그', at: 1764115203000 },
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { entry: { level: 'warn', scope: 'ws', message: '실시간 경고 로그', at: 1764115204000 } },
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { level: 'error', scope: 'ws', message: '실시간 오류 로그', at: 1764115205000 },
  });

  assert.deepEqual(getVisibleMessages(), [
    '초기 경고 로그',
    '초기 오류 로그',
    '실시간 경고 로그',
    '실시간 오류 로그',
  ]);

  // Filter to error only
  filterSelect.value = 'error';
  filterSelect.dispatchEvent({ type: 'change' });
  assert.deepEqual(getVisibleMessages(), ['초기 오류 로그', '실시간 오류 로그']);

  // Switch back to all -> buffered info log appears in order
  filterSelect.value = 'all';
  filterSelect.dispatchEvent({ type: 'change' });
  assert.deepEqual(getVisibleMessages(), [
    '초기 정보 로그',
    '초기 경고 로그',
    '초기 오류 로그',
    '실시간 정보 로그',
    '실시간 경고 로그',
    '실시간 오류 로그',
  ]);

  // Clear button empties entries and DOM list
  const clearBtn = shell.rootEl.querySelectorAll('.log-toolbar button').find(b => b.textContent === '지우기');
  assert.ok(clearBtn, 'clear button must exist');
  clearBtn.click();
  assert.deepEqual(getVisibleMessages(), []);

  // Push 520 entries (batch of 500 + 20 real-time pushes) to verify 500-entry ring buffer cap
  const batch500 = Array.from({ length: 500 }, (_, i) => ({
    level: 'info',
    scope: 'ring',
    message: `entry-${i}`,
    at: 1764115300000 + i,
  }));
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: batch500,
  });
  for (let i = 500; i < 520; i++) {
    winHarness.emitMessage({
      type: 'desk-app-event',
      event: 'desk-log',
      payload: { level: 'warn', scope: 'ring', message: `entry-${i}`, at: 1764115300000 + i },
    });
  }

  const retained = getVisibleMessages();
  assert.equal(retained.length, 500, 'log ring buffer must cap rendered entries at 500');
  assert.equal(retained[0], 'entry-20', 'oldest 20 entries must be evicted');
  assert.equal(retained[499], 'entry-519', 'newest entry must be retained');

  // Re-filtering after overflow confirms internal buffer itself is capped at 500
  filterSelect.value = 'warn';
  filterSelect.dispatchEvent({ type: 'change' });
  assert.equal(getVisibleMessages().length, 20);
  filterSelect.value = 'all';
  filterSelect.dispatchEvent({ type: 'change' });
  assert.equal(getVisibleMessages().length, 500);
});

test('pagehide teardown leaves zero timers, zero panel/bridge listeners, and ignores post-close events', async t => {
  await t.test('watchlist clean pagehide teardown', async t => {
    const {
      shell,
      activeIntervals,
      activeTimeouts,
      listenerBaseline,
      emitPageHideAndWait,
    } = await mountDetachedWithQuery('?panel=watchlist&market=crypto&symbol=BTCUSDT', t);

    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message + 1);
    assert.equal(winHarness.getListenerCount('storage'), listenerBaseline.storage + 1);
    assert.equal(winHarness.getListenerCount('desk:watchlist-changed'), listenerBaseline.watchlistChanged + 1);

    await emitPageHideAndWait();

    assert.equal(activeIntervals.size, 0, 'watchlist must leave 0 intervals after pagehide');
    assert.equal(activeTimeouts.size, 0, 'watchlist must leave 0 timeouts after pagehide');
    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message);
    assert.equal(winHarness.getListenerCount('storage'), listenerBaseline.storage);
    assert.equal(winHarness.getListenerCount('desk:watchlist-changed'), listenerBaseline.watchlistChanged);
    const watchHost = shell.rootEl.querySelector('.detached-watchlist');
    assert.equal(watchHost.children.length, 0, 'watchlist host must be emptied on teardown');

    // Post-teardown events must have no effect
    globalThis.localStorage.setItem(
      'market-desk.screener.watchlist.v1',
      JSON.stringify([{ exchange: 'kr', symbol: '005930', name: '삼성전자' }]),
    );
    winHarness.dispatchEvent({ type: 'storage', key: 'market-desk.screener.watchlist.v1' });
    winHarness.dispatchEvent({ type: 'desk:watchlist-changed' });
    winHarness.emitMessage({
      type: 'desk-app-event',
      event: 'select-symbol',
      payload: { market: 'us', symbol: 'AAPL' },
    });
    assert.equal(watchHost.children.length, 0);
    assert.equal(globalThis.__deskHealth.symbol, 'BTCUSDT');
    assert.equal(shell.symbolEl.textContent, 'Binance USDⓈ-M · BTCUSDT');
  });

  await t.test('order-history clean pagehide teardown clears 15s polling interval and ResizeObserver', async t => {
    const {
      shell,
      activeIntervals,
      activeTimeouts,
      listenerBaseline,
      emitPageHideAndWait,
    } = await mountDetachedWithQuery('?panel=order-history&market=kr&symbol=000660', t);

    await flush();
    assert.equal(activeIntervals.size, 1, 'order-history must start its 15s polling interval while active');
    assert.equal(FakeResizeObserver.instances.length, 1);
    assert.equal(FakeResizeObserver.instances[0].disconnected, false);
    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message + 1);

    await emitPageHideAndWait();

    assert.equal(activeIntervals.size, 0, 'order-history polling interval must be cleared on pagehide');
    assert.equal(activeTimeouts.size, 0, 'order-history must leave 0 timeouts after pagehide');
    assert.equal(FakeResizeObserver.instances[0].disconnected, true, 'ResizeObserver must disconnect on pagehide');
    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message);
    const ohHost = shell.rootEl.querySelector('#order-history');
    assert.equal(ohHost.children.length, 0, 'order-history host must be emptied on teardown');

    winHarness.emitMessage({
      type: 'desk-app-event',
      event: 'select-symbol',
      payload: { market: 'us', symbol: 'MSFT' },
    });
    await flush();
    assert.equal(activeIntervals.size, 0);
    assert.equal(ohHost.children.length, 0);
    assert.equal(globalThis.__deskHealth.symbol, '000660');
  });

  await t.test('logs clean pagehide teardown clears pending appBridge timeout and ignores late logs', async t => {
    const {
      shell,
      activeIntervals,
      activeTimeouts,
      listenerBaseline,
      emitPageHideAndWait,
    } = await mountDetachedWithQuery('?panel=logs', t);

    // logs.recent was requested and intentionally left unanswered so appBridge timeout is pending
    assert.equal(activeTimeouts.size, 1, 'pending logs.recent call must have 1 timeout before pagehide');
    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message + 1);

    const logsCall = winHarness.getPostedMessages().find(
      m => m.data?.type === 'desk-app-call' && m.data?.action === 'logs.recent',
    );
    assert.ok(logsCall);

    await emitPageHideAndWait();

    assert.equal(activeIntervals.size, 0);
    assert.equal(activeTimeouts.size, 0, 'pending appBridge timeout must be cleared on pagehide');
    assert.equal(winHarness.getListenerCount('message'), listenerBaseline.message);
    assert.equal(shell.rootEl.children.length, 0);

    // Late desk-log or logs.recent response after pagehide must not repopulate DOM
    winHarness.emitMessage({
      type: 'desk-app-res',
      id: logsCall.data.id,
      ok: true,
      data: { entries: [{ level: 'error', scope: 'late', message: 'late-res', at: Date.now() }] },
    });
    winHarness.emitMessage({
      type: 'desk-app-event',
      event: 'desk-log',
      payload: { level: 'error', scope: 'late', message: 'late-push', at: Date.now() },
    });
    await flush();
    assert.equal(shell.rootEl.children.length, 0);
  });
});
