import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(TEST_DIR, '..');
const DETACHED_HTML_PATH = resolve(PROJECT_ROOT, 'detached.html');
const DETACHED_JS_PATH = resolve(PROJECT_ROOT, 'src', 'detached.js');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/vendor/')) {
      const targetUrl = pathToFileURL(resolve(PROJECT_ROOT, specifier.slice(1))).href;
      return { shortCircuit: true, url: targetUrl };
    }
    return nextResolve(specifier, context);
  },
});

const VOID_TAGS = new Set(['AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);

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
      const event = { type: 'message', data, source, origin: msgOrigin, ports };
      win.dispatchEvent(event);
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
  if (method === 'screener.page') return { items: [], total: 0, withinTop100: 0, rankedAt: '2026-11-26', asOf: 1764115200, complete: true };
  if (method === 'alerts.get') return { enabled: true, desktop: false, rules: [], history: [] };
  if (method === 'depth.snapshot') return { bids: [], asks: [], source: 'test' };
  if (method === 'orderHistory.read') return { enabled: false, from: 0, to: 3600, books: [], bars: [], levels: [], instruments: [] };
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

function installGlobals() {
  const doc = createFakeDom();
  const shell = populateDetachedShellDom(doc);
  globalThis.window = winHarness;
  globalThis.location = winHarness.location;
  globalThis.document = doc;
  globalThis.localStorage = createFakeStorage();
  globalThis.sessionStorage = createFakeStorage();
  globalThis.Option = FakeOption;
  globalThis.ResizeObserver = FakeResizeObserver;
  return { doc, shell };
}

let deskClientAttached = false;
let importCounter = 0;

async function mountDetachedWithQuery(search, t, { onRpc } = {}) {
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
      if (method === 'screener.page') return { items: [], total: 0, withinTop100: 0, rankedAt: '2026-11-26', asOf: 1764115200, complete: true };
      if (method === 'alerts.get') return { enabled: true, desktop: false, rules: [], history: [] };
      if (method === 'depth.snapshot') return { bids: [], asks: [], source: 'test' };
      if (method === 'orderHistory.read') return { enabled: false, from: 0, to: 3600, books: [], bars: [], levels: [], instruments: [] };
      return {};
    };
  }

  const { doc, shell } = installGlobals();
  winHarness.location.search = search;
  winHarness.clearPostedMessages();

  if (!deskClientAttached) {
    await import('../src/desk-client.js');
    winHarness.emitMessage('engine-port', { ports: [mockEnginePort] });
    winHarness.clearPostedMessages();
    deskClientAttached = true;
  }

  await import(`../src/detached.js?case=${++importCounter}`);

  t.after(async () => {
    winHarness.emitPageHide();
    await new Promise(resolve => setImmediate(resolve));
    tornDown = true;
    for (const id of activeIntervals) realClearInterval(id);
    activeIntervals.clear();
    for (const id of activeTimeouts) realClearTimeout(id);
    activeTimeouts.clear();
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  });

  return { doc, shell };
}

test('detached.html contains no inline script (except importmap), no inline style, no /api/, and no "서버"', () => {
  const html = readFileSync(DETACHED_HTML_PATH, 'utf8');

  assert.equal(html.includes('/api/'), false, 'detached.html must not contain /api/');
  assert.equal(html.includes('서버'), false, 'detached.html must not contain "서버"');
  assert.equal(/<style\b/i.test(html), false, 'detached.html must not contain <style>');
  assert.equal(/\sstyle\s*=/i.test(html), false, 'detached.html must not contain inline style=');
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'detached.html must not contain inline on* event handlers');
  assert.equal(/javascript:/i.test(html), false, 'detached.html must not contain javascript: URIs');

  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const openScripts = html.match(/<script\b/gi) ?? [];
  assert.equal(scriptTags.length, openScripts.length, 'all <script> tags must be properly closed');
  assert.ok(scriptTags.length >= 2, 'expected importmap and module script tags');

  for (const [, attrs, body] of scriptTags) {
    const isImportmap = /\btype\s*=\s*["']importmap["']/i.test(attrs);
    if (isImportmap) continue;
    assert.match(attrs, /\bsrc\s*=\s*["'][^"']+["']/i, 'non-importmap <script> must have src attribute');
    assert.equal(body.trim(), '', 'non-importmap <script> must not have inline body');
  }

  assert.match(html, /id=["']detached-title["']/);
  assert.match(html, /id=["']detached-symbol["']/);
  assert.match(html, /id=["']detached-status["']/);
  assert.match(html, /id=["']detached-root["']/);
  assert.match(html, /<script\s+type=["']module["']\s+src=["']\/src\/detached\.js["']\s*><\/script>/);
});

test('src/detached.js contains zero "서버" strings and no /api/ references', () => {
  const src = readFileSync(DETACHED_JS_PATH, 'utf8');
  const serverMatches = src.match(/서버/g) ?? [];
  assert.equal(serverMatches.length, 0, 'src/detached.js must have 0 occurrences of "서버"');
  assert.equal(src.includes('/api/'), false, 'src/detached.js must not reference /api/');
});

test('panel query parsing falls back safely for missing/invalid params and supports all 6 panels', async t => {
  await t.test('missing query defaults to watchlist / crypto / BTCUSDT', async t => {
    const { doc, shell } = await mountDetachedWithQuery('', t);
    assert.equal(doc.title, '관심종목 · Market Desk');
    assert.equal(shell.titleEl.textContent, '관심종목');
    assert.equal(shell.symbolEl.textContent, 'Binance USDⓈ-M · BTCUSDT');
    assert.equal(globalThis.__deskHealth.panel, 'watchlist');
    assert.equal(globalThis.__deskHealth.market, 'crypto');
    assert.equal(globalThis.__deskHealth.symbol, 'BTCUSDT');
    assert.equal(globalThis.__deskHealth.ready, true);
    assert.ok(shell.rootEl.querySelector('.detached-watchlist'));
  });

  await t.test('invalid panel/market/symbol falls back to defaults', async t => {
    const { shell } = await mountDetachedWithQuery('?panel=unknown&market=invalid&symbol=BAD!SYM', t);
    assert.equal(globalThis.__deskHealth.panel, 'watchlist');
    assert.equal(globalThis.__deskHealth.market, 'crypto');
    assert.equal(globalThis.__deskHealth.symbol, 'BTCUSDT');
    assert.equal(shell.titleEl.textContent, '관심종목');
  });

  await t.test('screener panel normalizes symbol and mounts #screener', async t => {
    const { doc, shell } = await mountDetachedWithQuery('?panel=screener&market=us&symbol=aapl', t);
    assert.equal(doc.title, '종목 스크리너 · Market Desk');
    assert.equal(shell.symbolEl.textContent, '미국 주식 · AAPL');
    assert.equal(globalThis.__deskHealth.panel, 'screener');
    assert.equal(globalThis.__deskHealth.symbol, 'AAPL');
    const screenerEl = shell.rootEl.querySelector('#screener');
    assert.ok(screenerEl);
    assert.equal(screenerEl.hidden, false);
    assert.equal(screenerEl.querySelector('[data-close]').hidden, true);
  });

  await t.test('alerts panel mounts read-only #desk-alerts', async t => {
    const { doc, shell } = await mountDetachedWithQuery('?panel=alerts&market=upbit&symbol=krw-btc', t);
    assert.equal(doc.title, '백그라운드 알림 · Market Desk');
    assert.equal(shell.symbolEl.textContent, '업비트 · KRW-BTC');
    assert.ok(shell.rootEl.querySelector('#desk-alerts'));
    assert.ok(shell.rootEl.querySelector('#alerts-list'));
    assert.ok(shell.rootEl.querySelector('#alerts-history'));
  });

  await t.test('depth panel mounts #depth and #depth-canvas', async t => {
    const { doc, shell } = await mountDetachedWithQuery('?panel=depth&market=us&symbol=MSFT', t);
    assert.equal(doc.title, '오더북 히트맵 · Market Desk');
    assert.equal(shell.symbolEl.textContent, '미국 주식 · MSFT');
    assert.ok(shell.rootEl.querySelector('#depth'));
    assert.ok(shell.rootEl.querySelector('#depth-canvas'));
  });

  await t.test('order-history panel mounts #order-history', async t => {
    const { doc, shell } = await mountDetachedWithQuery('?panel=order-history&market=kr&symbol=000660', t);
    assert.equal(doc.title, '체결·호가 이력 · Market Desk');
    assert.equal(shell.symbolEl.textContent, '국내 주식 · 000660');
    assert.ok(shell.rootEl.querySelector('#order-history'));
  });

  await t.test('logs panel mounts .detached-logs', async t => {
    const { doc, shell } = await mountDetachedWithQuery('?panel=logs', t);
    assert.equal(doc.title, '로그 · Market Desk');
    assert.ok(shell.rootEl.querySelector('.detached-logs'));
    assert.ok(shell.rootEl.querySelector('.log-list'));
  });
});

test('desk-app-call contract: symbol.broadcast from watchlist emits desk-app-call and updates state', async t => {
  const { shell } = await mountDetachedWithQuery('?panel=watchlist&market=crypto&symbol=BTCUSDT', t);

  globalThis.localStorage.setItem(
    'market-desk.screener.watchlist.v1',
    JSON.stringify([{ exchange: 'kr', symbol: '005930', name: '삼성전자' }]),
  );
  winHarness.dispatchEvent({ type: 'storage', key: 'market-desk.screener.watchlist.v1' });

  const selectBtn = shell.rootEl.querySelector('.watchlist-select');
  assert.ok(selectBtn, 'watchlist row button must render');
  winHarness.clearPostedMessages();
  selectBtn.click();

  assert.equal(globalThis.__deskHealth.market, 'kr');
  assert.equal(globalThis.__deskHealth.symbol, '005930');
  assert.equal(shell.symbolEl.textContent, '국내 주식 · 005930');

  const callMsg = winHarness.getPostedMessages().find(m => m.data?.type === 'desk-app-call');
  assert.ok(callMsg, 'must post desk-app-call message');
  assert.equal(callMsg.targetOrigin, 'app://market-desk');
  assert.match(callMsg.data.id, /^detached-\d+$/);
  assert.equal(callMsg.data.action, 'symbol.broadcast');
  assert.deepEqual(callMsg.data.params, { market: 'kr', symbol: '005930' });

  winHarness.emitMessage({ type: 'desk-app-res', id: callMsg.data.id, ok: true, data: { delivered: true } });
});

test('desk-app-event contract: select-symbol updates header, health, and ignores invalid or untrusted messages', async t => {
  const { shell } = await mountDetachedWithQuery('?panel=depth&market=crypto&symbol=BTCUSDT', t);

  // Untrusted source or mismatched origin must be ignored
  winHarness.emitMessage(
    { type: 'desk-app-event', event: 'select-symbol', payload: { market: 'us', symbol: 'AAPL' } },
    { source: {} },
  );
  winHarness.emitMessage(
    { type: 'desk-app-event', event: 'select-symbol', payload: { market: 'us', symbol: 'AAPL' } },
    { origin: 'https://evil.example' },
  );
  assert.equal(globalThis.__deskHealth.market, 'crypto');
  assert.equal(globalThis.__deskHealth.symbol, 'BTCUSDT');

  // Invalid market or symbol must be ignored
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: { market: 'unknown', symbol: 'AAPL' },
  });
  assert.equal(globalThis.__deskHealth.market, 'crypto');

  // Valid select-symbol with lowercase ticker normalizes and updates header
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: { market: 'us', symbol: 'nvda' },
  });
  assert.equal(globalThis.__deskHealth.market, 'us');
  assert.equal(globalThis.__deskHealth.symbol, 'NVDA');
  assert.equal(shell.symbolEl.textContent, '미국 주식 · NVDA');

  // Valid select-symbol supporting legacy `exchange` property
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'select-symbol',
    payload: { exchange: 'kr', symbol: '005930' },
  });
  assert.equal(globalThis.__deskHealth.market, 'kr');
  assert.equal(globalThis.__deskHealth.symbol, '005930');
  assert.equal(shell.symbolEl.textContent, '국내 주식 · 005930');
});

test('desk-app-call & desk-app-event contract: logs.recent and desk-log stream populate log view', async t => {
  const { shell } = await mountDetachedWithQuery('?panel=logs', t);

  const callMsg = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'logs.recent',
  );
  assert.ok(callMsg, 'logs panel must call logs.recent via desk-app-call');
  assert.deepEqual(callMsg.data.params, { limit: 500 });

  winHarness.emitMessage({
    type: 'desk-app-res',
    id: callMsg.data.id,
    ok: true,
    data: {
      entries: [{ level: 'info', scope: 'main', message: '초기 로그 1', at: 1764115200000 }],
    },
  });
  await new Promise(resolve => setImmediate(resolve));

  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { level: 'warn', scope: 'engine', message: '단일 객체 로그', at: 1764115201000 },
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: { entry: { level: 'error', scope: 'feed', message: '래핑 엔트리 로그', at: 1764115202000 } },
  });
  winHarness.emitMessage({
    type: 'desk-app-event',
    event: 'desk-log',
    payload: [{ level: 'info', scope: 'tray', message: '배열 로그', at: 1764115203000 }],
  });

  const rowsText = shell.rootEl
    .querySelectorAll('.log-entry')
    .map(row => row.textContent)
    .join('\n');

  assert.match(rowsText, /초기 로그 1/);
  assert.match(rowsText, /단일 객체 로그/);
  assert.match(rowsText, /래핑 엔트리 로그/);
  assert.match(rowsText, /배열 로그/);
});

test('engine state and logs.recent rejection handle error badges gracefully', async t => {
  const { shell } = await mountDetachedWithQuery('?panel=logs', t);

  const callMsg = winHarness.getPostedMessages().find(
    m => m.data?.type === 'desk-app-call' && m.data?.action === 'logs.recent',
  );
  assert.ok(callMsg);
  winHarness.emitMessage({
    type: 'desk-app-res',
    id: callMsg.data.id,
    ok: false,
    error: '로그 조회 실패',
  });
  await new Promise(resolve => setImmediate(resolve));

  const logText = shell.rootEl.querySelector('.log-list')?.textContent ?? '';
  assert.match(logText, /최근 로그를 불러오지 못했습니다 \(로그 조회 실패\)/);

  winHarness.emitMessage({ type: 'engine-state', status: 'crashed', message: '엔진 비정상 종료' });
  assert.equal(shell.statusEl.classList.contains('dot-off'), true);
  assert.equal(shell.statusEl.textContent, '○ 엔진 비정상 종료');
  assert.equal(globalThis.__deskHealth.engineStatus, 'crashed');

  winHarness.emitMessage({ type: 'engine-state', status: 'ready' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(shell.statusEl.classList.contains('dot-ok'), true);
  assert.equal(shell.statusEl.textContent, '● 엔진 정상');
  assert.equal(globalThis.__deskHealth.engineStatus, 'ready');
});
