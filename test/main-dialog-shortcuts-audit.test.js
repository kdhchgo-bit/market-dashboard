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

const HARNESS_KEY = Symbol.for('market-desk.main-audit-harness');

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
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ',' && depth === 0) {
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
      const inner = rest.slice(5, endIdx);
      if (matchesSimpleSelector(el, inner)) return false;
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
      this.tabIndex = 0;
      this._type = '';
      this._value = '';
      this.selected = false;
      this.checked = false;
      this.maxLength = -1;
      this.required = false;
      this.files = [];
      this._id = '';
      this._text = '';
      this._listeners = new Map();
      this.focusCalls = 0;
      this.selectCalls = 0;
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

    get type() {
      return this._type;
    }
    set type(val) {
      this._type = String(val ?? '');
      this.attributes.set('type', this._type);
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
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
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
      else if (name === 'class') this.className = str;
      else if (name === 'type') this._type = str;
      else if (name === 'value') this._value = str;
      else if (name === 'hidden') this.hidden = true;
      else if (name === 'disabled') this.disabled = true;
      else if (name === 'selected') this.selected = true;
      else if (name === 'tabindex') this.tabIndex = Number(str);
      else if (name.startsWith('data-')) this.dataset[toDatasetKey(name)] = str;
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
      if (name === 'hidden') return this._hidden;
      if (name === 'disabled') return this._disabled;
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) return Object.hasOwn(this.dataset, toDatasetKey(name));
      return false;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this._hidden = false;
      if (name === 'disabled') this._disabled = false;
      if (name === 'type') this._type = '';
      if (name.startsWith('data-')) delete this.dataset[toDatasetKey(name)];
    }

    appendChild(node) {
      if (!node) return node;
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
      for (const n of nodes) {
        if (typeof n === 'string') {
          this.appendChild(this.ownerDocument.createTextNode(n));
        } else if (n) {
          this.appendChild(n);
        }
      }
    }

    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      this._text = '';
      this.append(...nodes);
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

    select() {
      this.selectCalls += 1;
    }

    requestSubmit() {
      return this.dispatchEvent({ type: 'submit', target: this, cancelable: true });
    }

    addEventListener(type, fn, options) {
      addListener(this._listeners, type, fn, options);
    }

    removeEventListener(type, fn, options) {
      removeListener(this._listeners, type, fn, options);
    }

    listenerCount(type, capture) {
      const list = this._listeners.get(type) ?? [];
      if (capture === undefined) return list.length;
      return list.filter(entry => entry.capture === capture).length;
    }

    dispatchEvent(event) {
      return dispatchDomEvent(this, event);
    }

    click() {
      if (this.disabled) return;
      const evt = this.dispatchEvent({ type: 'click', target: this });
      if (!evt.defaultPrevented && this.tagName === 'BUTTON' && (this.type || 'submit') === 'submit') {
        const form = this.closest('form');
        if (form) form.requestSubmit();
      }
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
      const out = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.matches(selector)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  function invokeNodeListeners(node, evt, captureFilter) {
    const map = node === doc ? docListeners : node._listeners;
    const list = [...(map.get(evt.type) ?? [])];
    if (node !== doc && (captureFilter === null || captureFilter === false)) {
      const propHandler = node[`on${evt.type}`];
      if (typeof propHandler === 'function') {
        propHandler.call(node, evt);
        if (evt.stopImmediatePropagationCalled) return;
      }
    }
    for (const entry of list) {
      if (captureFilter !== null && entry.capture !== captureFilter) continue;
      entry.fn.call(node, evt);
      if (evt.stopImmediatePropagationCalled) break;
    }
  }

  function dispatchDomEvent(origin, event) {
    const evt = {
      type: event.type,
      target: event.target ?? (origin === doc ? doc.body : origin),
      currentTarget: null,
      eventPhase: 0,
      bubbles: event.bubbles !== false,
      defaultPrevented: false,
      stopPropagationCalled: false,
      stopImmediatePropagationCalled: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopPropagationCalled = true;
      },
      stopImmediatePropagation() {
        this.stopImmediatePropagationCalled = true;
        this.stopPropagationCalled = true;
      },
      ...event,
    };
    if (!evt.target) evt.target = doc.body;

    const path = [];
    let cur = origin === doc ? doc.body : origin;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode;
    }
    path.push(doc);

    if (evt.bubbles) {
      for (let i = path.length - 1; i > 0; i--) {
        if (evt.stopPropagationCalled) break;
        evt.eventPhase = 1;
        evt.currentTarget = path[i];
        invokeNodeListeners(path[i], evt, true);
      }
      if (!evt.stopPropagationCalled) {
        evt.eventPhase = 2;
        evt.currentTarget = path[0];
        invokeNodeListeners(path[0], evt, null);
      }
      for (let i = 1; i < path.length; i++) {
        if (evt.stopPropagationCalled) break;
        evt.eventPhase = 3;
        evt.currentTarget = path[i];
        invokeNodeListeners(path[i], evt, false);
      }
    } else {
      evt.eventPhase = 2;
      evt.currentTarget = origin;
      invokeNodeListeners(origin, evt, null);
    }

    return evt;
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const n = new FakeNode('#text', doc, 3);
      n._text = String(text ?? '');
      return n;
    },
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
    addEventListener(type, fn, options) {
      addListener(docListeners, type, fn, options);
    },
    removeEventListener(type, fn, options) {
      removeListener(docListeners, type, fn, options);
    },
    listenerCount(type, capture) {
      const list = docListeners.get(type) ?? [];
      if (capture === undefined) return list.length;
      return list.filter(entry => entry.capture === capture).length;
    },
    dispatchEvent(event) {
      return dispatchDomEvent(doc, event);
    },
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

function createFakeStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(String(key)) ? store.get(String(key)) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

function createFakeWindow() {
  const listeners = new Map();
  const win = {
    location: { origin: 'app://market-desk' },
    addEventListener(type, fn, options) {
      addListener(listeners, type, fn, options);
    },
    removeEventListener(type, fn, options) {
      removeListener(listeners, type, fn, options);
    },
    dispatchMessage(data, source = win, origin = win.location.origin) {
      const list = [...(listeners.get('message') ?? [])];
      const evt = { type: 'message', data, source, origin };
      for (const entry of list) {
        entry.fn.call(win, evt);
      }
    },
    postMessage(msg) {
      const harness = globalThis[HARNESS_KEY];
      if (!msg || typeof msg !== 'object' || msg.type !== 'desk-app-call') return;
      harness.appCalls.push({ action: msg.action, params: msg.params });
      queueMicrotask(() => {
        const handler = harness.appCallHandler;
        try {
          const result = handler ? handler(msg.action, msg.params) : null;
          if (result && typeof result.then === 'function') {
            result.then(
              data => win.dispatchMessage({ type: 'desk-app-res', id: msg.id, ok: true, data }),
              err => win.dispatchMessage({ type: 'desk-app-res', id: msg.id, ok: false, error: err?.message || String(err) }),
            );
          } else {
            win.dispatchMessage({ type: 'desk-app-res', id: msg.id, ok: true, data: result });
          }
        } catch (err) {
          win.dispatchMessage({ type: 'desk-app-res', id: msg.id, ok: false, error: err?.message || String(err) });
        }
      });
    },
  };
  return win;
}

const mockModules = {
  'openalgo-charts/widget': `
    export function customTimeframeCode() { return '1M'; }
  `,
  './desk-indicators.js': `
    export {};
  `,
  './chart-workspace.js': `
    const H = Symbol.for('market-desk.main-audit-harness');
    export function createChartWorkspace() {
      const h = globalThis[H];
      return {
        ready: Promise.resolve(),
        restoreLast: async () => h.restoredWorkspace ?? null,
        activeWidget: () => h.activeWidget,
        getActiveData: () => ({
          exchange: h.activeWidget.exchange(),
          bars: [],
          quality: 'live',
          source: 'Binance',
        }),
        getLayout: () => ({
          preset: h.preset,
          cellCount: h.preset === '1x1' ? 1 : h.preset === '1x2' ? 2 : 4,
          links: { viewport: false, crosshair: false },
        }),
        setPreset(preset) {
          h.preset = preset;
          h.setPresetCalls.push(preset);
        },
        setTimeLink() {},
        toggleFootprint() { return false; },
        setFootprintOptions() {},
        cells: () => [{}],
        autoSave: async state => { h.autoSaveCalls.push(state); },
        listWorkspaces: async () => h.workspaces.map(w => ({ ...w })),
        saveWorkspace: async (name, panelState) => {
          h.saveWorkspaceCalls.push({ name, panelState });
          return { id: 'ws-saved', name, preset: h.preset, active: true };
        },
        loadWorkspace: async id => {
          h.loadWorkspaceCalls.push(id);
          if (h.loadWorkspaceHandler) return h.loadWorkspaceHandler(id);
          const item = h.workspaces.find(w => w.id === id);
          return item ? { applied: true, id: item.id, name: item.name, panelState: item.panelState } : { applied: false };
        },
        renameWorkspace: async (id, name) => {
          h.renameWorkspaceCalls.push({ id, name });
          const item = h.workspaces.find(w => w.id === id);
          if (item) item.name = name;
          return { id, name };
        },
        deleteWorkspace: async id => { h.deleteWorkspaceCalls.push(id); },
        exportWorkspaceJson: async () => '{}',
        importWorkspaceJson: async () => h.importedWorkspace ?? { id: 'ws-imported', name: '가져온 공간' },
        refreshAll: async () => {},
        updateAccess() {},
      };
    }
  `,
  './status-ui.js': `
    const H = Symbol.for('market-desk.main-audit-harness');
    export function createLogView() {
      return { push() {}, pushMany() {} };
    }
    export function createStatusBar() {
      return { setEngineState() {}, setVenueSummary() {} };
    }
    export function createToaster() {
      return {
        toast(msg, kind) {
          globalThis[H].toasts.push({ msg, kind });
        },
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
        isOpen() {
          return globalThis[H].shortcutsOpen;
        },
      };
    }
  `,
  './settings-panel.js': `
    const H = Symbol.for('market-desk.main-audit-harness');
    export function mountSettingsPanel() {
      return {
        toggle() {
          const h = globalThis[H];
          h.settingsOpen = !h.settingsOpen;
          return h.settingsOpen;
        },
        isOpen() {
          return globalThis[H].settingsOpen;
        },
      };
    }
  `,
  './watchlist.js': `export function mountWatchlist() { return { refresh() {} }; }`,
  './desk-alerts.js': `export function mountAlerts() { return { setActive() {}, attachWidget() {} }; }`,
  './desk-client.js': `
    export const deskClient = {
      getAccess: async () => ({ kr: false, us: false, usDepth: false }),
      getRanks: async () => ({ crypto: [], kr: [], us: [], fetchedAt: Date.now() }),
      onEngineState: () => () => {},
      restartEngine() {},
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
      return { shortCircuit: true, url: `mock://main-audit/${encodeURIComponent(specifier)}` };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('mock://main-audit/')) {
      const specifier = decodeURIComponent(url.slice('mock://main-audit/'.length));
      return {
        shortCircuit: true,
        format: 'module',
        source: mockModules[specifier],
      };
    }
    return nextLoad(url, context);
  },
});

const doc = createFakeDomFromHtml(indexHtml);
const win = createFakeWindow();

const harness = {
  doc,
  win,
  preset: '1x1',
  shortcutsOpen: false,
  settingsOpen: false,
  shortcutsToggleCalls: 0,
  toasts: [],
  appCalls: [],
  appCallHandler: null,
  setPresetCalls: [],
  autoSaveCalls: [],
  saveWorkspaceCalls: [],
  loadWorkspaceCalls: [],
  renameWorkspaceCalls: [],
  deleteWorkspaceCalls: [],
  symbolSearchCalls: 0,
  restoredWorkspace: null,
  loadWorkspaceHandler: null,
  importedWorkspace: {
    id: 'ws-imported',
    name: '가져온 공간',
    panelState: {
      rightOpen: true,
      rightTab: 'editor',
      bottomOpen: true,
      bottomTab: 'strategy-results',
    },
  },
  workspaces: [
    {
      id: 'ws-1',
      name: '기본 내 공간',
      preset: '1x1',
      active: true,
      panelState: {
        rightOpen: true,
        rightTab: 'watchlist',
        bottomOpen: false,
        bottomTab: 'depth',
      },
    },
    {
      id: 'ws-2',
      name: '편집기 작업공간',
      preset: '1x2',
      active: false,
      panelState: {
        rightOpen: true,
        rightTab: 'editor',
        bottomOpen: true,
        bottomTab: 'strategy-results',
      },
    },
    {
      id: 'ws-3',
      name: '알림 로그 공간',
      preset: '2x2',
      active: false,
      panelState: {
        rightOpen: true,
        rightTab: 'alerts',
        bottomOpen: true,
        bottomTab: 'logs',
      },
    },
  ],
  activeWidget: {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '5m',
    setSymbol() {},
    setInterval() {},
    openSymbolSearch() {
      harness.symbolSearchCalls += 1;
    },
    series: { getData: () => [] },
    chart: { addSeries: () => ({ applyOptions() {}, setData() {}, remove() {} }) },
    draw: { toJSON: () => ({ drawings: [] }) },
  },
  resetCounters() {
    this.shortcutsToggleCalls = 0;
    this.toasts.length = 0;
    this.appCalls.length = 0;
    this.appCallHandler = null;
    this.setPresetCalls.length = 0;
    this.autoSaveCalls.length = 0;
    this.saveWorkspaceCalls.length = 0;
    this.loadWorkspaceCalls.length = 0;
    this.renameWorkspaceCalls.length = 0;
    this.deleteWorkspaceCalls.length = 0;
    this.symbolSearchCalls = 0;
  },
};

globalThis[HARNESS_KEY] = harness;
globalThis.document = doc;
globalThis.window = win;
globalThis.localStorage = createFakeStorage();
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

const flushMicrotasks = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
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

function resetUiState() {
  harness.shortcutsOpen = false;
  harness.settingsOpen = false;
  harness.loadWorkspaceHandler = null;
  harness.resetCounters();
  const pm = globalThis.__deskDebug.panelManager;
  pm.applyState({
    rightOpen: true,
    rightTab: 'watchlist',
    bottomOpen: false,
    bottomTab: 'depth',
  }, { silent: true });
  // Trigger syncDetachButtons by selecting default or syncing via tabs
  doc.getElementById('workspace-select').value = 'ws-1';
  doc.body.focus();
}

test('createRenameDialog: guards empty selection, validates blank input, submits trimmed name, and restores focus', async () => {
  resetUiState();
  const select = doc.getElementById('workspace-select');
  const renameBtn = doc.getElementById('workspace-rename');

  // No workspace selected -> info toast, no modal opened
  select.value = '';
  renameBtn.focus();
  renameBtn.click();
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.deepEqual(harness.toasts, [
    { msg: '이름을 변경할 작업공간을 먼저 선택하세요.', kind: 'info' },
  ]);

  // Select workspace ws-1 and open dialog
  harness.resetCounters();
  select.value = 'ws-1';
  renameBtn.focus();
  renameBtn.click();

  const backdrop = doc.querySelector('.shortcuts-backdrop');
  assert.ok(backdrop, 'rename dialog backdrop should be mounted');
  const dialog = backdrop.querySelector('form.shortcuts-modal');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(dialog.getAttribute('aria-label'), '작업공간 이름 변경');
  assert.equal(dialog.tabIndex, -1);

  const input = dialog.querySelector('input');
  assert.equal(input.type, 'text');
  assert.equal(input.maxLength, 120);
  assert.equal(input.required, true);
  assert.equal(input.value, '기본 내 공간');
  assert.equal(doc.activeElement, input);
  assert.equal(input.selectCalls, 1);

  // Whitespace-only submit shows error toast, keeps dialog open, refocuses input
  input.value = '   ';
  dialog.requestSubmit();
  await flushMicrotasks();
  assert.ok(doc.querySelector('.shortcuts-backdrop'), 'dialog must remain open on blank submit');
  assert.equal(doc.activeElement, input);
  assert.deepEqual(harness.toasts, [
    { msg: '새 작업공간 이름을 입력하세요.', kind: 'error' },
  ]);
  assert.equal(harness.renameWorkspaceCalls.length, 0);

  // Valid trimmed submit resolves, closes dialog, restores focus, renames workspace
  input.value = '  새 작업공간 이름  ';
  const submitBtn = dialog.querySelector('button[type="submit"]');
  submitBtn.click();
  await flushMicrotasks();

  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(doc.activeElement, renameBtn);
  assert.deepEqual(harness.renameWorkspaceCalls, [
    { id: 'ws-1', name: '새 작업공간 이름' },
  ]);
  assert.equal(harness.toasts.at(-1)?.kind, 'success');

  // Same-name submit closes cleanly without calling renameWorkspace
  harness.resetCounters();
  renameBtn.focus();
  renameBtn.click();
  const dialog2 = doc.querySelector('form.shortcuts-modal');
  assert.equal(dialog2.querySelector('input').value, '새 작업공간 이름');
  dialog2.requestSubmit();
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(doc.activeElement, renameBtn);
  assert.equal(harness.renameWorkspaceCalls.length, 0);
});

test('createRenameDialog: cancel, backdrop click, Escape capture isolation, focus trap, disconnected focus guard, and re-open', async () => {
  resetUiState();
  const select = doc.getElementById('workspace-select');
  const renameBtn = doc.getElementById('workspace-rename');
  select.value = 'ws-1';

  const baseCaptureCount = doc.listenerCount('keydown', true);

  // 1. Clicking inside dialog does NOT close; clicking backdrop DOES close
  renameBtn.focus();
  renameBtn.click();
  let backdrop = doc.querySelector('.shortcuts-backdrop');
  let dialog = backdrop.querySelector('form.shortcuts-modal');
  dialog.dispatchEvent({ type: 'click', target: dialog, bubbles: true });
  assert.ok(doc.querySelector('.shortcuts-backdrop'), 'clicking dialog itself must not close');
  backdrop.click();
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(doc.activeElement, renameBtn);
  assert.equal(doc.listenerCount('keydown', true), baseCaptureCount);

  // 2. Close button (.shortcuts-close) and Cancel button
  renameBtn.focus();
  renameBtn.click();
  doc.querySelector('.shortcuts-close').click();
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(doc.activeElement, renameBtn);

  renameBtn.focus();
  renameBtn.click();
  const buttons = doc.querySelectorAll('.shortcuts-modal button');
  const cancelBtn = buttons.find(b => b.textContent === '취소');
  assert.ok(cancelBtn);
  cancelBtn.click();
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(doc.activeElement, renameBtn);

  // 3. Tab & Shift+Tab focus trap (including disabled control skipping & outside/dialog fallback)
  renameBtn.click();
  backdrop = doc.querySelector('.shortcuts-backdrop');
  dialog = backdrop.querySelector('form.shortcuts-modal');
  const closeBtn = dialog.querySelector('.shortcuts-close');
  const input = dialog.querySelector('input');
  const submitBtn = dialog.querySelector('button[type="submit"]');
  const cancel = dialog.querySelectorAll('button').find(b => b.textContent === '취소');

  // Middle control: native Tab / Shift+Tab not prevented
  input.focus();
  let tabEvt = dispatchKey('Tab', {}, input);
  assert.equal(tabEvt.defaultPrevented, false);

  // Last control + Tab -> wraps to first (closeBtn)
  submitBtn.focus();
  tabEvt = dispatchKey('Tab', {}, submitBtn);
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);

  // First control + Shift+Tab -> wraps to last (submitBtn)
  tabEvt = dispatchKey('Tab', { shiftKey: true }, closeBtn);
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, submitBtn);

  // Disabled last control is excluded from trap
  submitBtn.disabled = true;
  cancel.focus();
  tabEvt = dispatchKey('Tab', {}, cancel);
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);
  submitBtn.disabled = false;

  // Focus outside dialog (e.g. body) -> Tab moves to first, Shift+Tab moves to last
  doc.body.focus();
  tabEvt = dispatchKey('Tab', {}, doc.body);
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);
  doc.body.focus();
  tabEvt = dispatchKey('Tab', { shiftKey: true }, doc.body);
  assert.equal(tabEvt.defaultPrevented, true);
  assert.equal(doc.activeElement, submitBtn);

  // 4. Escape capture closes dialog and stops propagation so right-dock stays open
  const rightTabWatchlist = doc.getElementById('tab-watchlist');
  // Close current dialog first, focus rightTabWatchlist inside open right dock, then open rename dialog
  dispatchKey('Escape', {}, submitBtn);
  await flushMicrotasks();
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);

  rightTabWatchlist.focus();
  renameBtn.click();
  assert.equal(globalThis.__deskDebug.panelManager.getState().rightOpen, true);
  const escEvt = dispatchKey('Escape', {}, doc.querySelector('.shortcuts-modal input'));
  await flushMicrotasks();
  assert.equal(escEvt.defaultPrevented, true);
  assert.equal(escEvt.stopPropagationCalled, true);
  assert.equal(doc.querySelector('.shortcuts-backdrop'), null);
  assert.equal(globalThis.__deskDebug.panelManager.getState().rightOpen, true, 'Escape on rename dialog must not close dock underneath');
  assert.equal(doc.activeElement, rightTabWatchlist);
  assert.equal(doc.listenerCount('keydown', true), baseCaptureCount);

  // 5. Re-opening while already open closes previous dialog cleanly without leaking listeners
  renameBtn.click();
  const firstInput = doc.querySelector('.shortcuts-modal input');
  firstInput.value = 'First Draft';
  renameBtn.click();
  await flushMicrotasks();
  assert.equal(doc.querySelectorAll('.shortcuts-backdrop').length, 1);
  assert.equal(doc.listenerCount('keydown', true), baseCaptureCount + 1);
  assert.equal(harness.renameWorkspaceCalls.length, 0);
  dispatchKey('Escape', {}, doc.querySelector('.shortcuts-modal input'));
  await flushMicrotasks();
  assert.equal(doc.listenerCount('keydown', true), baseCaptureCount);

  // 6. Disconnected previouslyFocused element is NOT focused on finish
  const tempBtn = doc.createElement('button');
  doc.body.appendChild(tempBtn);
  tempBtn.focus();
  tempBtn.focusCalls = 0;
  renameBtn.click();
  tempBtn.remove();
  dispatchKey('Escape', {}, doc.querySelector('.shortcuts-modal input'));
  await flushMicrotasks();
  assert.equal(tempBtn.focusCalls, 0);
});

test('global keydown: modal guard blocks Ctrl/F11/? appropriately and respects isTextInput', async () => {
  resetUiState();
  const pm = globalThis.__deskDebug.panelManager;

  // Baseline active shortcuts when no modal is open
  let evt = dispatchKey('k', { ctrlKey: true });
  assert.equal(evt.defaultPrevented, true);
  assert.equal(harness.symbolSearchCalls, 1);

  evt = dispatchKey('2', { ctrlKey: true });
  assert.equal(evt.defaultPrevented, true);
  assert.deepEqual(harness.setPresetCalls, ['1x2']);

  evt = dispatchKey('4', { metaKey: true });
  assert.equal(evt.defaultPrevented, true);
  assert.deepEqual(harness.setPresetCalls, ['1x2', '2x2']);

  evt = dispatchKey('1', { ctrlKey: true });
  assert.equal(evt.defaultPrevented, true);
  assert.deepEqual(harness.setPresetCalls, ['1x2', '2x2', '1x1']);

  evt = dispatchKey('s', { ctrlKey: true });
  await flushMicrotasks();
  assert.equal(evt.defaultPrevented, true);
  assert.equal(harness.saveWorkspaceCalls.length, 1);

  evt = dispatchKey('F11');
  await flushMicrotasks();
  assert.equal(evt.defaultPrevented, true);
  assert.deepEqual(harness.appCalls, [{ action: 'window.fullscreen', params: {} }]);

  // Modifier rejections (Ctrl+Shift+K, Ctrl+Alt+K, Alt+F11, Ctrl+?)
  harness.resetCounters();
  assert.equal(dispatchKey('k', { ctrlKey: true, shiftKey: true }).defaultPrevented, false);
  assert.equal(dispatchKey('k', { ctrlKey: true, altKey: true }).defaultPrevented, false);
  assert.equal(dispatchKey('F11', { altKey: true }).defaultPrevented, false);
  assert.equal(dispatchKey('?', { ctrlKey: true }).defaultPrevented, false);
  assert.equal(dispatchKey('?', { altKey: true }).defaultPrevented, false);
  assert.equal(harness.symbolSearchCalls, 0);
  assert.equal(harness.appCalls.length, 0);
  assert.equal(harness.shortcutsToggleCalls, 0);

  // defaultPrevented early return
  evt = dispatchKey('k', { ctrlKey: true, defaultPrevented: true });
  assert.equal(harness.symbolSearchCalls, 0);

  // ? and Shift+/ open shortcutsModal on non-text targets, blocked on text inputs
  const codeTextarea = doc.getElementById('code');
  const venueSelect = doc.getElementById('venue');
  const textInput = doc.createElement('input');
  textInput.type = 'text';
  doc.body.appendChild(textInput);

  const editableHost = doc.createElement('div');
  editableHost.setAttribute('contenteditable', 'true');
  const editableChild = doc.createElement('span');
  editableHost.appendChild(editableChild);
  doc.body.appendChild(editableHost);

  const nonEditableHost = doc.createElement('div');
  nonEditableHost.setAttribute('contenteditable', 'false');
  doc.body.appendChild(nonEditableHost);

  const checkboxInput = doc.getElementById('alerts-enabled');

  assert.equal(dispatchKey('?', {}, codeTextarea).defaultPrevented, false);
  assert.equal(dispatchKey('?', {}, venueSelect).defaultPrevented, false);
  assert.equal(dispatchKey('?', {}, textInput).defaultPrevented, false);
  assert.equal(dispatchKey('?', {}, editableChild).defaultPrevented, false);
  assert.equal(harness.shortcutsToggleCalls, 0);

  // Non-text input (checkbox) and contenteditable="false" allow '?' and Shift+'/'
  evt = dispatchKey('?', {}, checkboxInput);
  assert.equal(evt.defaultPrevented, true);
  assert.equal(harness.shortcutsOpen, true);

  // When shortcutsModal IS open: '?' / Shift+'/' STILL toggles it closed, while Ctrl+K/1/2/4/B/J/S and F11 are blocked!
  harness.resetCounters();
  const rightBefore = pm.getState().rightOpen;
  const bottomBefore = pm.getState().bottomOpen;
  for (const [key, opts] of [
    ['k', { ctrlKey: true }],
    ['1', { ctrlKey: true }],
    ['2', { ctrlKey: true }],
    ['4', { ctrlKey: true }],
    ['b', { ctrlKey: true }],
    ['j', { ctrlKey: true }],
    ['s', { ctrlKey: true }],
    ['F11', {}],
  ]) {
    const blocked = dispatchKey(key, opts);
    assert.equal(blocked.defaultPrevented, false, `shortcut ${key} should be blocked when shortcutsModal is open`);
  }
  assert.equal(harness.symbolSearchCalls, 0);
  assert.equal(harness.setPresetCalls.length, 0);
  assert.equal(harness.saveWorkspaceCalls.length, 0);
  assert.equal(harness.appCalls.length, 0);
  assert.equal(pm.getState().rightOpen, rightBefore);
  assert.equal(pm.getState().bottomOpen, bottomBefore);

  evt = dispatchKey('/', { shiftKey: true }, nonEditableHost);
  assert.equal(evt.defaultPrevented, true);
  assert.equal(harness.shortcutsOpen, false);

  // When settingsPanel is open: ALL shortcuts including '?' are blocked
  harness.settingsOpen = true;
  harness.resetCounters();
  for (const [key, opts] of [
    ['k', { ctrlKey: true }],
    ['1', { ctrlKey: true }],
    ['b', { ctrlKey: true }],
    ['j', { ctrlKey: true }],
    ['s', { ctrlKey: true }],
    ['F11', {}],
    ['?', {}],
  ]) {
    const blocked = dispatchKey(key, opts);
    assert.equal(blocked.defaultPrevented, false, `shortcut ${key} should be blocked when settingsPanel is open`);
  }
  assert.equal(harness.shortcutsToggleCalls, 0);
  harness.settingsOpen = false;

  // When renameDialog is open: ALL shortcuts including '?' are blocked
  doc.getElementById('workspace-select').value = 'ws-1';
  doc.getElementById('workspace-rename').click();
  harness.resetCounters();
  for (const [key, opts] of [
    ['k', { ctrlKey: true }],
    ['1', { ctrlKey: true }],
    ['b', { ctrlKey: true }],
    ['j', { ctrlKey: true }],
    ['s', { ctrlKey: true }],
    ['F11', {}],
    ['?', {}],
  ]) {
    const blocked = dispatchKey(key, opts, doc.body);
    assert.equal(blocked.defaultPrevented, false, `shortcut ${key} should be blocked when renameDialog is open`);
  }
  assert.equal(harness.shortcutsToggleCalls, 0);
  dispatchKey('Escape', {}, doc.querySelector('.shortcuts-modal input'));
  await flushMicrotasks();

  textInput.remove();
  editableHost.remove();
  nonEditableHost.remove();
});

test('toggleDockWithFocus: restores focus to dock toggle only when closing while dock or resizer held focus', () => {
  resetUiState();
  const pm = globalThis.__deskDebug.panelManager;
  const rightDockToggle = doc.getElementById('right-dock-toggle');
  const rightResizer = doc.getElementById('right-resizer');
  const rightTab = doc.getElementById('tab-watchlist');
  const bottomDockToggle = doc.getElementById('bottom-dock-toggle');
  const bottomResizer = doc.getElementById('bottom-resizer');
  const bottomTab = doc.getElementById('tab-depth');
  const outsideBtn = doc.getElementById('footprint');

  // 1. Right dock open + focus inside #right-dock -> Ctrl+B closes and focuses #right-dock-toggle
  rightTab.focus();
  dispatchKey('b', { ctrlKey: true });
  assert.equal(pm.getState().rightOpen, false);
  assert.equal(doc.activeElement, rightDockToggle);

  // 2. Right dock closed -> Ctrl+B opens, keeps focus on outsideBtn (does not force focus to toggle)
  outsideBtn.focus();
  dispatchKey('b', { ctrlKey: true });
  assert.equal(pm.getState().rightOpen, true);
  assert.equal(doc.activeElement, outsideBtn);

  // 3. Right dock open + focus on #right-resizer -> Ctrl+B closes and focuses #right-dock-toggle
  rightResizer.focus();
  dispatchKey('b', { ctrlKey: true });
  assert.equal(pm.getState().rightOpen, false);
  assert.equal(doc.activeElement, rightDockToggle);

  // 4. Right dock open + focus outside -> Ctrl+B closes without stealing focus
  dispatchKey('b', { ctrlKey: true });
  assert.equal(pm.getState().rightOpen, true);
  outsideBtn.focus();
  dispatchKey('b', { ctrlKey: true });
  assert.equal(pm.getState().rightOpen, false);
  assert.equal(doc.activeElement, outsideBtn);

  // 5. Bottom dock closed -> Ctrl+J opens, focus remains on outsideBtn
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, true);
  assert.equal(doc.activeElement, outsideBtn);

  // 6. Bottom dock open + focus inside #bottom-dock -> Ctrl+J closes and focuses #bottom-dock-toggle
  bottomTab.focus();
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, false);
  assert.equal(doc.activeElement, bottomDockToggle);

  // 7. Bottom dock open + focus on #bottom-resizer -> Ctrl+J closes and focuses #bottom-dock-toggle
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, true);
  bottomResizer.focus();
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, false);
  assert.equal(doc.activeElement, bottomDockToggle);

  // 8. Bottom dock open + focus outside -> Ctrl+J closes without stealing focus
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, true);
  outsideBtn.focus();
  dispatchKey('j', { ctrlKey: true });
  assert.equal(pm.getState().bottomOpen, false);
  assert.equal(doc.activeElement, outsideBtn);
});

test('detach button visibility and click rules follow ALLOWED_DETACH_PANELS across tabs, workspace load/import, and errors', async () => {
  resetUiState();
  const pm = globalThis.__deskDebug.panelManager;
  const rightDetach = doc.querySelector('[data-detach="right"]');
  const bottomDetach = doc.querySelector('[data-detach="bottom"]');
  assert.ok(rightDetach && bottomDetach);

  // Default tabs: watchlist (allowed) & depth (allowed)
  assert.equal(rightDetach.hidden, false);
  assert.equal(rightDetach.disabled, false);
  assert.equal(bottomDetach.hidden, false);
  assert.equal(bottomDetach.disabled, false);

  // Right dock tabs
  for (const [tab, allowed] of [
    ['watchlist', true],
    ['screener', true],
    ['alerts', true],
    ['editor', false],
    ['watchlist', true],
  ]) {
    pm.openRightTab(tab);
    assert.equal(rightDetach.hidden, !allowed, `right tab ${tab} hidden`);
    assert.equal(rightDetach.disabled, !allowed, `right tab ${tab} disabled`);
  }

  // Bottom dock tabs
  for (const [tab, allowed] of [
    ['depth', true],
    ['order-history', true],
    ['strategy-results', false],
    ['logs', true],
    ['depth', true],
  ]) {
    pm.openBottomTab(tab);
    assert.equal(bottomDetach.hidden, !allowed, `bottom tab ${tab} hidden`);
    assert.equal(bottomDetach.disabled, !allowed, `bottom tab ${tab} disabled`);
  }

  // Workspace select change applies panelState silently and calls syncDetachButtons()
  const wsSelect = doc.getElementById('workspace-select');
  wsSelect.value = 'ws-2'; // rightTab: 'editor', bottomTab: 'strategy-results'
  wsSelect.dispatchEvent({ type: 'change', target: wsSelect, bubbles: true });
  await flushMicrotasks();
  assert.equal(rightDetach.hidden, true);
  assert.equal(rightDetach.disabled, true);
  assert.equal(bottomDetach.hidden, true);
  assert.equal(bottomDetach.disabled, true);

  // Direct click handler guard while on disallowed panels (even if someone dispatches click directly)
  harness.resetCounters();
  rightDetach.dispatchEvent({ type: 'click', target: rightDetach, bubbles: true });
  bottomDetach.dispatchEvent({ type: 'click', target: bottomDetach, bubbles: true });
  await flushMicrotasks();
  assert.equal(harness.appCalls.length, 0);

  // Switching to workspace with allowed tabs ('alerts', 'logs') re-enables detach buttons
  wsSelect.value = 'ws-3';
  wsSelect.dispatchEvent({ type: 'change', target: wsSelect, bubbles: true });
  await flushMicrotasks();
  assert.equal(rightDetach.hidden, false);
  assert.equal(rightDetach.disabled, false);
  assert.equal(bottomDetach.hidden, false);
  assert.equal(bottomDetach.disabled, false);

  // Clicking allowed detach buttons invokes callApp('window.detach', { panel, market, symbol })
  harness.resetCounters();
  rightDetach.click();
  bottomDetach.click();
  await flushMicrotasks();
  assert.deepEqual(harness.appCalls, [
    { action: 'window.detach', params: { panel: 'alerts', market: 'crypto', symbol: 'BTCUSDT' } },
    { action: 'window.detach', params: { panel: 'logs', market: 'crypto', symbol: 'BTCUSDT' } },
  ]);

  // Rejected window.detach triggers error toast
  harness.resetCounters();
  harness.appCallHandler = () => {
    throw new Error('분리 창 한도 초과');
  };
  rightDetach.click();
  await flushMicrotasks();
  assert.deepEqual(harness.toasts, [
    { msg: '분리 창 한도 초과', kind: 'error' },
  ]);

  // Workspace import also syncs detach buttons after silent applyState
  harness.resetCounters();
  harness.loadWorkspaceHandler = async id => ({
    applied: true,
    id,
    name: '가져온 공간',
    panelState: {
      rightOpen: true,
      rightTab: 'editor',
      bottomOpen: true,
      bottomTab: 'strategy-results',
    },
  });
  const wsFile = doc.getElementById('workspace-file');
  wsFile.files = [{ text: async () => '{}' }];
  wsFile.dispatchEvent({ type: 'change', target: wsFile, bubbles: true });
  await flushMicrotasks();
  assert.equal(rightDetach.hidden, true);
  assert.equal(rightDetach.disabled, true);
  assert.equal(bottomDetach.hidden, true);
  assert.equal(bottomDetach.disabled, true);
});
