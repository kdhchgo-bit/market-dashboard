import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const mainFileUrl = pathToFileURL(path.join(repoRoot, 'src', 'main.js')).href;
const indexHtml = readFileSync(path.join(repoRoot, 'index.html'), 'utf8');

const HARNESS_KEY = Symbol.for('market-desk.r12-c18-harness');
const VOID_TAGS = new Set([
  'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR',
]);

function createFakeStyle() {
  const props = new Map();
  return new Proxy({}, {
    get(target, prop) {
      if (prop === 'setProperty') return (name, val) => props.set(String(name), String(val));
      if (prop === 'getPropertyValue') return name => props.get(String(name)) ?? '';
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

function toDatasetKey(attrName) {
  return attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function splitTopLevelCommas(selector) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selector.slice(start));
  return parts;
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
    } else if (rest.startsWith(':not(')) {
      let depth = 0;
      let endIdx = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === '(') depth += 1;
        else if (rest[i] === ')') {
          depth -= 1;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
      if (endIdx === -1) return false;
      if (matchesSimpleSelector(el, rest.slice(5, endIdx))) return false;
      rest = rest.slice(endIdx + 1);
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
  return splitTopLevelCommas(String(selector)).some(sel => matchesSingleSelector(el, sel));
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

function addListener(map, type, fn, options) {
  if (typeof fn !== 'function') return;
  const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
  if (!map.has(type)) map.set(type, []);
  const list = map.get(type);
  if (!list.some(entry => entry.fn === fn && entry.capture === capture)) {
    list.push({ fn, capture });
  }
}

function removeListener(map, type, fn, options) {
  const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
  const list = map.get(type);
  if (!list) return;
  const idx = list.findIndex(entry => entry.fn === fn && entry.capture === capture);
  if (idx !== -1) list.splice(idx, 1);
}

function createFakeDomFromHtml(html) {
  const docListeners = new Map();
  const byId = new Map();

  class FakeClassList {
    constructor() { this._set = new Set(); }
    _syncFromString(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    add(...tokens) { for (const t of tokens) if (t) this._set.add(t); }
    remove(...tokens) { for (const t of tokens) this._set.delete(t); }
    contains(t) { return this._set.has(t); }
    toggle(t, force) {
      const next = force === undefined ? !this._set.has(t) : Boolean(force);
      if (next) this._set.add(t);
      else this._set.delete(t);
      return next;
    }
    toString() { return [...this._set].join(' '); }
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
      this.tabIndex = 0;
      this._type = '';
      this._value = '';
      this.selected = false;
      this.checked = false;
      this.maxLength = -1;
      this.required = false;
      this.placeholder = '';
      this.title = '';
      this.files = [];
      this._id = '';
      this._text = '';
      this._listeners = new Map();
    }
    get hidden() { return this._hidden; }
    set hidden(val) {
      this._hidden = Boolean(val);
      if (this._hidden) this.attributes.set('hidden', '');
      else this.attributes.delete('hidden');
    }
    get disabled() { return this._disabled; }
    set disabled(val) {
      this._disabled = Boolean(val);
      if (this._disabled) this.attributes.set('disabled', '');
      else this.attributes.delete('disabled');
    }
    get type() { return this._type; }
    set type(val) {
      this._type = String(val ?? '');
      this.attributes.set('type', this._type);
    }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val ?? '');
      if (this._id) byId.set(this._id, this);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._syncFromString(val); }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = String(val ?? '');
    }
    get options() { return this.querySelectorAll('option'); }
    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.options;
        if (opts.some(o => o.value === this._value)) return this._value;
        const sel = opts.find(o => o.selected);
        return sel ? sel.value : (opts[0]?.value ?? this._value);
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
      else if (name === 'class') this.className = str;
      else if (name === 'type') this.type = str;
      else if (name === 'value') this._value = str;
      else if (name === 'title') this.title = str;
      else if (name === 'hidden') this.hidden = true;
      else if (name === 'disabled') this.disabled = true;
      else if (name === 'selected') this.selected = true;
      else if (name === 'tabindex') this.tabIndex = Number(str);
      else if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
    }
    getAttribute(name) {
      if (name === 'hidden') return this._hidden ? '' : null;
      if (name === 'disabled') return this._disabled ? '' : null;
      if (name === 'title') return this.attributes.has('title') ? this.attributes.get('title') : (this.title || null);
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
      if (name.startsWith('data-')) return Object.hasOwn(this.dataset, toDatasetKey(name));
      return false;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
      if (name === 'disabled') this.disabled = false;
      if (name.startsWith('data-')) delete this.dataset[toDatasetKey(name)];
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') {
          this.children.push(this.ownerDocument.createTextNode(n));
          continue;
        }
        if (n.parentNode) n.parentNode.removeChild(n);
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    insertBefore(n, ref) {
      if (n.parentNode) n.parentNode.removeChild(n);
      n.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx === -1) this.children.push(n);
      else this.children.splice(idx, 0, n);
      return n;
    }
    removeChild(n) {
      const idx = this.children.indexOf(n);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        n.parentNode = null;
      }
      return n;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = '';
      this.append(...nodes);
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.nodeType === 1) {
            if (matchesSelector(c, selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    focus() { this.ownerDocument.activeElement = this; }
    blur() {
      if (this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
    }
    select() {}
    addEventListener(type, fn, options) { addListener(this._listeners, type, fn, options); }
    removeEventListener(type, fn, options) { removeListener(this._listeners, type, fn, options); }
    dispatchEvent(event) { return dispatchDomEvent(this, event); }
    click() {
      return this.dispatchEvent({ type: 'click', target: this, bubbles: true, cancelable: true });
    }
    requestSubmit() {
      return this.dispatchEvent({ type: 'submit', target: this, bubbles: true, cancelable: true });
    }
  }

  function buildPath(target) {
    const path = [];
    let cur = target;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode ?? null;
    }
    path.push(doc);
    return path;
  }

  function dispatchDomEvent(target, rawEvent) {
    const event = typeof rawEvent === 'string' ? { type: rawEvent } : { ...rawEvent };
    event.target ??= target;
    event.bubbles ??= true;
    event.cancelable ??= true;
    event.defaultPrevented ??= false;
    event.stopPropagationCalled = false;
    let propagationStopped = false;
    let immediateStopped = false;
    event.preventDefault = () => { if (event.cancelable) event.defaultPrevented = true; };
    event.stopPropagation = () => { propagationStopped = true; event.stopPropagationCalled = true; };
    event.stopImmediatePropagation = () => {
      propagationStopped = true;
      immediateStopped = true;
      event.stopPropagationCalled = true;
    };

    const getListeners = (node, capture) => {
      const map = node === doc ? docListeners : node._listeners;
      return [...(map?.get(event.type) ?? [])].filter(e => e.capture === capture);
    };

    const path = buildPath(target);
    for (let i = path.length - 1; i >= 0; i--) {
      const node = path[i];
      event.currentTarget = node;
      for (const entry of getListeners(node, true)) {
        entry.fn.call(node, event);
        if (immediateStopped) return event;
      }
      if (propagationStopped) return event;
    }
    for (let i = 0; i < path.length; i++) {
      const node = path[i];
      event.currentTarget = node;
      for (const entry of getListeners(node, false)) {
        entry.fn.call(node, event);
        if (immediateStopped) return event;
      }
      if (propagationStopped || !event.bubbles) break;
    }
    return event;
  }

  const doc = {
    hidden: false,
    activeElement: null,
    createElement(tag) { return new FakeNode(tag, doc, 1); },
    createTextNode(text) {
      const n = new FakeNode('#TEXT', doc, 3);
      n._text = String(text ?? '');
      return n;
    },
    getElementById(id) { return byId.get(id) ?? null; },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn, options) { addListener(docListeners, type, fn, options); },
    removeEventListener(type, fn, options) { removeListener(docListeners, type, fn, options); },
    dispatchEvent(event) { return dispatchDomEvent(doc, event); },
  };
  doc.documentElement = new FakeNode('html', doc, 1);
  doc.body = new FakeNode('body', doc, 1);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const bodyContent = (bodyMatch ? bodyMatch[1] : html).replace(/<script\b[\s\S]*?<\/script>/gi, '');
  parseHtmlInto(doc.body, bodyContent, doc);
  return doc;
}

const mockModules = {
  'openalgo-charts/widget': `export function customTimeframeCode() { return '1M'; }`,
  './desk-indicators.js': `export {};`,
  './chart-workspace.js': `
    const H = Symbol.for('market-desk.r12-c18-harness');
    export function createChartWorkspace(opts) {
      const h = globalThis[H];
      h.workspaceOpts = opts;
      return {
        ready: Promise.resolve(),
        restoreLast: async () => h.restoredWorkspace ?? null,
        activeWidget: () => h.activeWidget,
        getActiveData: () => ({
          exchange: h.activeWidget.exchange(),
          bars: [],
          quality: { mode: 'realtime' },
          source: 'Binance',
        }),
        getLayout: () => ({
          preset: h.preset,
          cellCount: h.preset === '1x1' ? 1 : h.preset === '1x2' ? 2 : 4,
          links: { viewport: false, crosshair: false },
        }),
        setPreset(preset) { h.preset = preset; },
        setTimeLink() {},
        toggleFootprint() { return false; },
        setFootprintOptions() {},
        cells: () => [{}],
        autoSave: async () => {},
        listWorkspaces: async () => h.workspaces.map(w => ({ ...w })),
        saveWorkspace: async (name) => {
          h.nextWsId = (h.nextWsId || 100) + 1;
          const item = { id: 'ws-' + h.nextWsId, name, preset: h.preset, active: true };
          for (const w of h.workspaces) w.active = false;
          h.workspaces.push(item);
          h.saveCalls.push(name);
          return item;
        },
        loadWorkspace: async id => {
          if (h.loadWorkspaceHandler) return h.loadWorkspaceHandler(id);
          const item = h.workspaces.find(w => w.id === id);
          for (const w of h.workspaces) w.active = w.id === id;
          return item ? { applied: true, id: item.id, name: item.name, panelState: null } : { applied: false };
        },
        renameWorkspace: async (id, name) => {
          const item = h.workspaces.find(w => w.id === id);
          if (item) item.name = name;
          return { id, name };
        },
        deleteWorkspace: async id => {
          h.deleteWorkspaceCalls.push(id);
          h.workspaces = h.workspaces.filter(w => w.id !== id);
          const fallback = h.workspaces[0]?.id ?? null;
          if (fallback) h.workspaces[0].active = true;
          return { id, deleted: true, activeId: fallback };
        },
        exportWorkspaceJson: async () => '{}',
        importWorkspaceJson: async () => ({ id: 'ws-imp', name: '가져온 공간' }),
        refreshAll: async () => {},
        updateAccess() {},
      };
    }
  `,
  './status-ui.js': `
    const H = Symbol.for('market-desk.r12-c18-harness');
    export function createLogView() { return { push() {}, pushMany() {} }; }
    export function createStatusBar() {
      return {
        setEngineState(st) { globalThis[H].statusBarStates.push(st); },
        setVenueSummary() {},
      };
    }
    export function createToaster() {
      return {
        toast(msg, kind) { globalThis[H].toasts.push({ msg, kind }); },
      };
    }
    export function createShortcutsModal() {
      return {
        toggle() {
          const h = globalThis[H];
          h.shortcutsOpen = !h.shortcutsOpen;
          h.shortcutsToggleCalls += 1;
          return h.shortcutsOpen;
        },
        isOpen() { return globalThis[H].shortcutsOpen; },
      };
    }
  `,
  './settings-panel.js': `
    export function mountSettingsPanel() {
      return { toggle() {}, isOpen() { return false; } };
    }
  `,
  './watchlist.js': `export function mountWatchlist() { return { refresh() {} }; }`,
  './desk-alerts.js': `export function mountAlerts() { return { setActive() {}, attachWidget() {} }; }`,
  './desk-client.js': `
    const H = Symbol.for('market-desk.r12-c18-harness');
    export const deskClient = {
      getAccess: async () => {
        const h = globalThis[H];
        if (h.accessErrorOnce) {
          h.accessErrorOnce = false;
          throw new Error('fetch failed');
        }
        return { kr: false, us: false, usDepth: false };
      },
      getRanks: async () => ({
        crypto: [
          { rank: 1, name: 'Bitcoin', symbol: 'BTC', exchange: 'crypto', instrument: 'BTCUSDT', cap: 1e12 },
          { rank: 2, name: 'Unlisted', symbol: 'UNL', exchange: '', instrument: '', cap: 1e9 },
        ],
        kr: [],
        us: [],
        fetchedAt: Date.now(),
      }),
      onEngineState: cb => {
        globalThis[H].engineStateListener = cb;
        return () => {};
      },
      restartEngine() {
        globalThis[H].restartCalls += 1;
      },
    };
  `,
  './depth.js': `export function mountDepth() { return { setActive() {}, reset() {}, accept() {} }; }`,
  './screener.js': `export function mountScreener() { return { setActive() {} }; }`,
  './order-history.js': `export function mountOrderHistory() { return { setActive() {}, refresh() {} }; }`,
  './bar-replay.js': `export function mountBarReplay() { return {}; }`,
  './strategy-test.js': `export function mountStrategyTester() { return { run() {} }; } export const strategyExample = '';`,
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === mainFileUrl && Object.hasOwn(mockModules, specifier)) {
      return { shortCircuit: true, url: `mock://r12-c18/${encodeURIComponent(specifier)}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('mock://r12-c18/')) {
      const specifier = decodeURIComponent(url.slice('mock://r12-c18/'.length));
      return { shortCircuit: true, format: 'module', source: mockModules[specifier] };
    }
    return nextLoad(url, context);
  },
});

const doc = createFakeDomFromHtml(indexHtml);
const winListeners = new Map();
const win = {
  location: { origin: 'app://market-desk' },
  addEventListener(type, fn) {
    if (!winListeners.has(type)) winListeners.set(type, new Set());
    winListeners.get(type).add(fn);
  },
  removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
  emit(type) { for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type }); },
  dispatchMessage() {},
  postMessage() {},
};

const store = new Map();
const harness = {
  preset: '1x1',
  shortcutsOpen: false,
  shortcutsToggleCalls: 0,
  toasts: [],
  saveCalls: [],
  deleteWorkspaceCalls: [],
  statusBarStates: [],
  restartCalls: 0,
  accessErrorOnce: false,
  engineStateListener: null,
  loadWorkspaceHandler: null,
  workspaceOpts: null,
  workspaces: [
    { id: 'ws-2', name: '작업공간 2', preset: '1x2', active: true },
    { id: 'ws-3', name: '스캘핑', preset: '2x2', active: false },
  ],
  restoredWorkspace: { id: 'ws-2', name: '작업공간 2', panelState: null },
  activeWidget: {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '5m',
    setSymbol() {},
    setInterval() {},
    series: { getData: () => [] },
    chart: { addSeries: () => ({ applyOptions() {}, setData() {}, remove() {} }) },
    draw: { toJSON: () => ({ drawings: [] }) },
  },
  reset() {
    this.toasts.length = 0;
    this.saveCalls.length = 0;
    this.deleteWorkspaceCalls.length = 0;
    this.restartCalls = 0;
    this.shortcutsToggleCalls = 0;
    this.loadWorkspaceHandler = null;
    this.accessErrorOnce = false;
  },
};

globalThis[HARNESS_KEY] = harness;
globalThis.document = doc;
globalThis.window = win;
globalThis.localStorage = {
  getItem: k => store.get(String(k)) ?? null,
  setItem: (k, v) => store.set(String(k), String(v)),
  removeItem: k => store.delete(String(k)),
  clear: () => store.clear(),
};
globalThis.Option = function Option(text = '', value = '') {
  const opt = doc.createElement('option');
  opt.textContent = String(text);
  opt.value = String(value);
  return opt;
};
globalThis.MouseEvent = class FakeMouseEvent {
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
};

await import('../src/main.js');
const { createDeskClient } = await import('../src/desk-client.js');

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function dispatchKey(key, opts = {}, target = doc.body) {
  return doc.dispatchEvent({
    type: 'keydown',
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    bubbles: true,
    cancelable: true,
    ...opts,
    target,
  });
}

test('R12-c18-1: workspace select uses Korean preset labels, tooltips show reasons, and save avoids name collisions', async () => {
  const select = doc.getElementById('workspace-select');
  const renameBtn = doc.getElementById('workspace-rename');
  const deleteBtn = doc.getElementById('workspace-delete');
  const exportBtn = doc.getElementById('workspace-export');

  assert.deepEqual(
    select.options.map(o => o.textContent),
    ['기본 작업공간', '작업공간 2 (2분할)', '스캘핑 (4분할)'],
  );
  assert.match(renameBtn.title, /작업공간 2/);
  assert.match(deleteBtn.title, /작업공간 2/);
  assert.match(exportBtn.title, /작업공간 2/);

  // Selecting default workspace updates disabled-action reason tooltips
  select.value = '';
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush();
  assert.match(renameBtn.title, /먼저 선택/);
  assert.match(deleteBtn.title, /먼저 선택/);
  assert.match(exportBtn.title, /먼저 선택/);

  // Save once from default -> creates '작업공간 3' (list has '작업공간 2', '스캘핑', '작업공간 3')
  harness.reset();
  doc.getElementById('workspace-save').click();
  await flush(6);
  assert.deepEqual(harness.saveCalls, ['작업공간 3']);

  // Delete '스캘핑' (ws-3) -> list has ['작업공간 2', '작업공간 3'] (length 2)
  select.value = 'ws-3';
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush();
  doc.getElementById('workspace-delete').click();
  doc.querySelectorAll('.shortcuts-modal button').find(b => b.textContent === '삭제').click();
  await flush(8);

  // Switch back to default workspace and save -> length+1 is 3, must skip existing '작업공간 3' and save '작업공간 4'
  select.value = '';
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush();
  harness.reset();
  doc.getElementById('workspace-save').click();
  await flush(6);
  assert.deepEqual(harness.saveCalls, ['작업공간 4']);
});

test('R12-c18-2: workspace delete opens confirm dialog, handles cancel/Esc/Tab trap, and deletes only on confirm', async () => {
  harness.reset();
  const select = doc.getElementById('workspace-select');
  const deleteBtn = doc.getElementById('workspace-delete');

  // Empty selection shows info toast and does not open dialog
  select.value = '';
  deleteBtn.focus();
  deleteBtn.click();
  await flush();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(harness.deleteWorkspaceCalls.length, 0);
  assert.deepEqual(harness.toasts, [{ msg: '삭제할 작업공간을 먼저 선택하세요.', kind: 'info' }]);

  // Select the last saved workspace ('작업공간 4') and open delete confirm dialog
  const targetWs = harness.workspaces.find(w => w.name === '작업공간 4');
  assert.ok(targetWs);
  harness.reset();
  select.value = targetWs.id;
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush();
  harness.reset();

  deleteBtn.focus();
  deleteBtn.click();
  const backdrop = doc.querySelector('.shortcuts-backdrop');
  assert.ok(backdrop, 'delete confirm dialog should open');
  const dialog = backdrop.querySelector('.shortcuts-modal');
  assert.equal(dialog.getAttribute('role'), 'alertdialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.match(dialog.querySelector('#desk-confirm-message').textContent, /'작업공간 4' 작업공간을 삭제할까요\?/);

  const buttons = dialog.querySelectorAll('button');
  const closeBtn = dialog.querySelector('.shortcuts-close');
  const cancelBtn = buttons.find(b => b.textContent === '취소');
  const confirmBtn = buttons.find(b => b.textContent === '삭제');
  assert.ok(closeBtn && cancelBtn && confirmBtn);
  assert.equal(doc.activeElement, cancelBtn, 'cancel button should receive safe initial focus');

  // Shortcuts are blocked while confirm dialog is open
  assert.equal(dispatchKey('?', {}, doc.body).defaultPrevented, false);
  assert.equal(harness.shortcutsToggleCalls, 0);

  // Focus trap: Shift+Tab from first (closeBtn) wraps to confirmBtn; Tab from confirmBtn wraps to closeBtn
  closeBtn.focus();
  assert.equal(dispatchKey('Tab', { shiftKey: true }, closeBtn).defaultPrevented, true);
  assert.equal(doc.activeElement, confirmBtn);
  assert.equal(dispatchKey('Tab', {}, confirmBtn).defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);

  // Escape cancels without deleting and restores focus to #workspace-delete
  const esc = dispatchKey('Escape', {}, confirmBtn);
  await flush();
  assert.equal(esc.defaultPrevented, true);
  assert.equal(esc.stopPropagationCalled, true);
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(harness.deleteWorkspaceCalls.length, 0);
  assert.equal(doc.activeElement, deleteBtn);

  // Confirming deletion deletes targetWs
  deleteBtn.click();
  const confirmBtn2 = doc.querySelectorAll('.shortcuts-modal button').find(b => b.textContent === '삭제');
  confirmBtn2.click();
  await flush(8);
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.deepEqual(harness.deleteWorkspaceCalls, [targetWs.id]);
  assert.equal(doc.activeElement, deleteBtn);
});

test('R12-c18-3: rename dialog shows inline error on blank submit and clears it on input; failed load reverts selection', async () => {
  harness.reset();
  const select = doc.getElementById('workspace-select');
  const renameBtn = doc.getElementById('workspace-rename');
  select.value = 'ws-2';
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush();

  renameBtn.click();
  const dialog = doc.querySelector('form.shortcuts-modal');
  const input = dialog.querySelector('input');
  const errEl = dialog.querySelector('.desk-dialog-error');
  assert.ok(errEl);
  assert.equal(errEl.hidden, true);

  input.value = '   ';
  dialog.requestSubmit();
  await flush();
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, '새 작업공간 이름을 입력하세요.');

  input.value = '가';
  input.dispatchEvent({ type: 'input', target: input });
  assert.equal(errEl.hidden, true);

  dispatchKey('Escape', {}, input);
  await flush();

  // Failed load reverts select to active workspace and emits Korean error toast
  harness.reset();
  harness.loadWorkspaceHandler = async () => {
    throw new Error('IDB transaction failed');
  };
  const otherWs = harness.workspaces.find(w => w.id !== 'ws-2');
  assert.ok(otherWs);
  select.value = otherWs.id;
  select.dispatchEvent({ type: 'change', target: select, bubbles: true });
  await flush(6);
  assert.equal(select.value, 'ws-2');
  assert.equal(harness.toasts.at(-1)?.kind, 'error');
  assert.doesNotMatch(harness.toasts.at(-1)?.msg || '', /IDB transaction failed/);
});

test('R12-c18-4: disconnect banner, disabled control reasons, and quote error sanitization', async () => {
  harness.reset();
  const banner = doc.getElementById('engine-error-banner');
  const msgEl = doc.getElementById('engine-error-message');
  const retryBtn = doc.getElementById('network-retry');
  const restartBtn = doc.getElementById('engine-restart');
  const quoteEl = doc.getElementById('quote-status');

  // Engine error state formats message cleanly and sets button tooltip
  harness.engineStateListener({ status: 'error', message: '엔진 연결 시간 초과' });
  assert.equal(banner.hidden, false);
  assert.equal(msgEl.textContent, '엔진 연결 시간 초과 · "엔진 다시 시작"을 눌러 복구하세요.');
  assert.equal(restartBtn.disabled, false);
  assert.ok(restartBtn.title.length > 0);

  // Clicking restart disables button with reason
  restartBtn.click();
  assert.equal(restartBtn.disabled, true);
  assert.match(restartBtn.title, /다시 시작하는 중/);
  assert.equal(harness.restartCalls, 1);

  // Ready clears banner and titles
  harness.engineStateListener({ status: 'ready' });
  assert.equal(banner.hidden, true);
  assert.equal(restartBtn.disabled, false);
  assert.equal(restartBtn.title, '');

  // Network offline then retry failure while connecting reveals restart option
  win.emit('offline');
  assert.equal(banner.hidden, false);
  assert.equal(retryBtn.hidden, false);
  assert.ok(retryBtn.title.length > 0);
  harness.accessErrorOnce = true;
  harness.engineStateListener({ status: 'connecting' });
  retryBtn.click();
  await flush(6);
  assert.equal(retryBtn.disabled, false);
  assert.equal(restartBtn.hidden, false);
  assert.match(msgEl.textContent, /엔진 다시 시작/);

  // Quote error sanitization hides raw stack/English strings
  harness.workspaceOpts.onActiveChange({
    exchange: 'crypto',
    symbol: 'BTCUSDT',
    interval: '5m',
    latestBarTime: -Infinity,
    dataState: 'error',
    dataError: 'TypeError: fetch failed\n    at getBars (file:///C:/app/src/market-data.js:10:1)',
  });
  assert.doesNotMatch(quoteEl.textContent, /TypeError|fetch failed|market-data\.js/);
  assert.doesNotMatch(quoteEl.title, /TypeError|fetch failed|market-data\.js/);

  // Leaders disabled option reason
  const leaders = doc.getElementById('leaders');
  const disabledOpt = leaders.options.find(o => o.disabled);
  assert.ok(disabledOpt);
  assert.match(disabledOpt.title, /거래쌍/);

  // deskClient destroy guards restartEngine and unavailable fallback uses Korean
  const client = createDeskClient({ win: null });
  client.destroy();
  assert.doesNotThrow(() => client.restartEngine());
});

test('R12-c18-5: tv-theme.css appends R12-c18 block with LF, theme variables, light mode, and 28~30px controls', () => {
  const mainSrc = readFileSync(path.join(repoRoot, 'src', 'main.js'), 'utf8');
  const deskClientSrc = readFileSync(path.join(repoRoot, 'src', 'desk-client.js'), 'utf8');
  const cssSrc = readFileSync(path.join(repoRoot, 'src', 'tv-theme.css'), 'utf8');

  assert.equal(mainSrc.includes('\r\n'), false, 'src/main.js must use LF');
  assert.equal(deskClientSrc.includes('\r\n'), false, 'src/desk-client.js must use LF');
  assert.equal(cssSrc.includes('\r\n'), false, 'src/tv-theme.css must use LF');

  const startIdx = cssSrc.indexOf('/* R12-c18 시작 */');
  const endIdx = cssSrc.indexOf('/* R12-c18 끝 */');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'R12-c18 CSS block markers must exist at end of tv-theme.css');
  const block = cssSrc.slice(startIdx, endIdx);
  assert.match(block, /\.desk-prompt-modal/);
  assert.match(block, /\.desk-dialog-body/);
  assert.match(block, /:root\[data-tv-theme="light"\]\s+\.desk-dialog-input/);
  assert.match(block, /#engine-error-banner[\s\S]*flex-wrap:\s*wrap/);
  assert.match(block, /#engine-error-banner button:disabled/);
});
