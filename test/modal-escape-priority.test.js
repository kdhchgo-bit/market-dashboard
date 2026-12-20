import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-escape-test' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-escape-test') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export function createChart(container, options = {}) {
            return {
              container,
              options,
              destroyed: false,
              addSeries() {
                return { setData() {}, getData() { return []; } };
              },
              setDataContext() {},
              resetScale() {},
              destroy() { this.destroyed = true; },
            };
          }
          export class ReplayController {
            constructor(_chart, options) {
              this.options = options;
            }
            state() {
              return { index: -1, total: 0, playing: false, speed: 1, bar: null };
            }
            play() {}
            pause() {}
            step() {}
            stop() {}
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { mountBarReplay } = await import('../src/bar-replay.js');
const { mountSettingsPanel } = await import('../src/settings-panel.js');
const { createShortcutsModal } = await import('../src/status-ui.js');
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

function createFakeDom() {
  const docListeners = new Map();
  const byId = new Map();

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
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
      this.tabIndex = 0;
      this.type = '';
      this._value = '';
      this.selected = false;
      this.checked = false;
      this._id = '';
      this._text = '';
      this._listeners = new Map();
      this.focusCalls = 0;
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
    requestSubmit() {
      this.dispatchEvent({ type: 'submit', target: this, cancelable: true });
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

    // Build DOM path from target up to document: [target, ..., body, html, doc]
    const path = [];
    let cur = evt.target;
    while (cur) {
      path.push(cur);
      cur = cur.parentNode ?? null;
    }
    if (path[path.length - 1] !== doc) {
      path.push(doc);
    }

    const ancestors = path.slice(1); // [parent, ..., doc]

    // 1. CAPTURING_PHASE (doc -> ... -> target.parentNode)
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (evt.stopPropagationCalled) break;
      const node = ancestors[i];
      evt.eventPhase = 1;
      evt.currentTarget = node;
      invokeNodeListeners(node, evt, true);
    }

    // 2. AT_TARGET
    if (!evt.stopPropagationCalled) {
      evt.eventPhase = 2;
      evt.currentTarget = evt.target;
      invokeNodeListeners(evt.target, evt, null);
    }

    // 3. BUBBLING_PHASE (target.parentNode -> ... -> doc)
    if (!evt.stopPropagationCalled && evt.bubbles) {
      for (let i = 0; i < ancestors.length; i++) {
        if (evt.stopPropagationCalled) break;
        const node = ancestors[i];
        evt.eventPhase = 3;
        evt.currentTarget = node;
        invokeNodeListeners(node, evt, false);
      }
    }

    return !evt.defaultPrevented;
  }

  const doc = {
    documentElement: null,
    head: null,
    body: null,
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
    addEventListener(type, fn, options) {
      addListener(docListeners, type, fn, options);
    },
    removeEventListener(type, fn, options) {
      removeListener(docListeners, type, fn, options);
    },
    listenerCount(type, capture) {
      if (type) {
        const list = docListeners.get(type) ?? [];
        if (capture === undefined) return list.length;
        return list.filter(entry => entry.capture === capture).length;
      }
      let total = 0;
      for (const list of docListeners.values()) {
        total += capture === undefined
          ? list.length
          : list.filter(entry => entry.capture === capture).length;
      }
      return total;
    },
    dispatchEvent(event) {
      return dispatchDomEvent(doc, event);
    },
  };

  doc.documentElement = new FakeNode('html', doc);
  doc.head = new FakeNode('head', doc);
  doc.body = new FakeNode('body', doc);
  doc.documentElement.append(doc.head, doc.body);
  doc.activeElement = doc.body;

  return doc;
}

function installGlobalDocument(t, doc) {
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDoc;
  });
}

function stubGetBars(t) {
  const orig = deskClient.getBars;
  deskClient.getBars = async () => ({ bars: [] });
  t.after(() => {
    deskClient.getBars = orig;
  });
}

function makeCallApp() {
  return async method => {
    if (method === 'secrets.status') {
      return {
        encryptionAvailable: true,
        configured: { kiwoomAppKey: true },
        alpacaFeed: 'iex',
      };
    }
    if (method === 'settings.get') {
      return {
        userDataDir: 'C:\\MarketDesk',
        closeToTray: false,
        desktopNotifications: false,
        autoStart: false,
      };
    }
    return { ok: true };
  };
}

function makeWidget() {
  return {
    exchange: () => 'kr',
    symbol: () => '005930',
    interval: () => '1D',
    chart: { theme: () => 'dark' },
    series: { getData: () => [{ time: 1700000000 }] },
  };
}

const flushMicrotasks = () => new Promise(resolve => setImmediate(resolve));

test('S13 Escape priority: settingsPanel capture-phase closes settingsPanel ONLY before barReplay, then second Escape closes barReplay', async t => {
  const doc = createFakeDom();
  installGlobalDocument(t, doc);
  stubGetBars(t);

  const replayHost = doc.createElement('div');
  replayHost.id = 'bar-replay-host';
  const replayToggle = doc.createElement('button');
  replayToggle.id = 'bar-replay-open';

  const settingsContainer = doc.createElement('div');
  settingsContainer.id = 'settings-drawer';
  settingsContainer.hidden = true;

  doc.body.append(replayHost, replayToggle, settingsContainer);

  let replayClosedCount = 0;
  let settingsClosedCount = 0;

  const barReplay = mountBarReplay(makeWidget, {
    host: replayHost,
    toggleButton: replayToggle,
    onClose: () => {
      replayClosedCount += 1;
    },
  });

  const settingsPanel = mountSettingsPanel(settingsContainer, {
    callApp: makeCallApp(),
    onClose: () => {
      settingsClosedCount += 1;
    },
  });

  // Open barReplay first, then settingsPanel on top
  barReplay.open();
  await flushMicrotasks();
  await settingsPanel.open();

  assert.equal(barReplay.isOpen(), true);
  assert.equal(settingsPanel.isOpen(), true);
  assert.equal(doc.listenerCount('keydown', true), 1, 'settingsPanel registers capture-phase keydown listener on document');
  assert.equal(doc.listenerCount('keydown', false), 1, 'barReplay registers bubble-phase keydown listener on document');

  // 1st Escape (dispatched on document): closes settingsPanel ONLY, barReplay stays open
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(settingsPanel.isOpen(), false);
  assert.equal(settingsClosedCount, 1);
  assert.equal(barReplay.isOpen(), true, 'barReplay must stay open when settingsPanel handles Escape');
  assert.equal(replayClosedCount, 0);
  assert.equal(doc.listenerCount('keydown', true), 0, 'settingsPanel capture listener is removed on close');

  // 2nd Escape: now barReplay closes
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(barReplay.isOpen(), false);
  assert.equal(replayClosedCount, 1);

  // Also verify when Escape originates from an element INSIDE barReplay while settingsPanel is open
  barReplay.open();
  await flushMicrotasks();
  await settingsPanel.open();
  assert.equal(barReplay.isOpen(), true);
  assert.equal(settingsPanel.isOpen(), true);

  const replayPanel = replayHost.querySelector('#bar-replay');
  assert.ok(replayPanel);
  replayPanel.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(settingsPanel.isOpen(), false, 'capture phase intercepts before target barReplay panel listener');
  assert.equal(barReplay.isOpen(), true, 'barReplay remains open after first Escape inside replay panel');

  replayPanel.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(barReplay.isOpen(), false, 'second Escape closes barReplay');

  // Verify pending delete confirmation inside settingsPanel takes priority over both closing
  barReplay.open();
  await flushMicrotasks();
  await settingsPanel.open();
  const deleteBtn = settingsContainer.querySelector('[data-secret-delete="kiwoomAppKey"]');
  assert.ok(deleteBtn);
  deleteBtn.click();

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(settingsPanel.isOpen(), true, 'first Escape cancels delete confirmation bar without closing settingsPanel');
  assert.equal(barReplay.isOpen(), true);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(settingsPanel.isOpen(), false, 'second Escape closes settingsPanel ONLY');
  assert.equal(barReplay.isOpen(), true);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(barReplay.isOpen(), false, 'third Escape closes barReplay');

  settingsPanel.destroy();
  barReplay.destroy();
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('S13 capture-phase / modal state: createShortcutsModal and mountSettingsPanel respect Escape cleanly', async t => {
  const doc = createFakeDom();
  installGlobalDocument(t, doc);
  stubGetBars(t);

  const shortcutsHost = doc.createElement('div');
  shortcutsHost.id = 'shortcuts-drawer';
  const settingsContainer = doc.createElement('div');
  settingsContainer.id = 'settings-drawer';
  settingsContainer.hidden = true;
  const replayHost = doc.createElement('div');
  replayHost.id = 'bar-replay-host';
  const replayToggle = doc.createElement('button');
  replayToggle.id = 'bar-replay-open';
  const triggerBtn = doc.createElement('button');
  triggerBtn.id = 'trigger-btn';

  doc.body.append(triggerBtn, shortcutsHost, settingsContainer, replayHost, replayToggle);
  doc.activeElement = triggerBtn;

  const shortcutsModal = createShortcutsModal(shortcutsHost, {
    getActiveWidget: () => null,
  });
  const settingsPanel = mountSettingsPanel(settingsContainer, {
    callApp: makeCallApp(),
  });
  const barReplay = mountBarReplay(makeWidget, {
    host: replayHost,
    toggleButton: replayToggle,
  });

  // Neither modal is open -> zero capture listeners on document
  assert.equal(doc.listenerCount('keydown', true), 0);

  // Open shortcutsModal while barReplay is open -> Escape closes shortcutsModal ONLY (capture phase)
  barReplay.open();
  await flushMicrotasks();
  triggerBtn.focus();
  shortcutsModal.open();
  assert.equal(shortcutsModal.isOpen(), true);
  assert.equal(settingsPanel.isOpen(), false);
  assert.equal(barReplay.isOpen(), true);
  assert.equal(doc.listenerCount('keydown', true), 1);

  const notDefaultPreventedFirst = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(notDefaultPreventedFirst, false, 'shortcutsModal capture handler calls preventDefault()');
  assert.equal(shortcutsModal.isOpen(), false);
  assert.equal(settingsPanel.isOpen(), false);
  assert.equal(barReplay.isOpen(), true, 'barReplay stays open when shortcutsModal captures Escape');
  assert.equal(doc.listenerCount('keydown', true), 0, 'shortcutsModal removes its capture listener on close');
  assert.equal(doc.activeElement === triggerBtn, true, 'shortcutsModal restores previous focus');

  // Switch to settingsPanel -> Escape closes settingsPanel ONLY and cleans up capture listener
  await settingsPanel.open();
  assert.equal(settingsPanel.isOpen(), true);
  assert.equal(shortcutsModal.isOpen(), false);
  assert.equal(doc.listenerCount('keydown', true), 1);

  const notDefaultPreventedSecond = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(notDefaultPreventedSecond, false, 'settingsPanel capture handler calls preventDefault()');
  assert.equal(settingsPanel.isOpen(), false);
  assert.equal(shortcutsModal.isOpen(), false);
  assert.equal(barReplay.isOpen(), true);
  assert.equal(doc.listenerCount('keydown', true), 0);

  // If both shortcutsModal and settingsPanel are simultaneously open, Escape cleanly closes modal state
  // while still blocking non-modal barReplay via capture-phase propagation control
  shortcutsModal.open();
  await settingsPanel.open();
  assert.equal(shortcutsModal.isOpen(), true);
  assert.equal(settingsPanel.isOpen(), true);
  assert.equal(doc.listenerCount('keydown', true), 2);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(shortcutsModal.isOpen(), false);
  assert.equal(settingsPanel.isOpen(), false);
  assert.equal(barReplay.isOpen(), true, 'barReplay remains open while capture-phase modals handle Escape');
  assert.equal(doc.listenerCount('keydown', true), 0, 'all capture-phase modal listeners are detached after close');

  const backdrop = shortcutsHost.querySelector('.shortcuts-backdrop');
  const overlay = settingsContainer.querySelector('.settings-overlay');
  assert.equal(backdrop?.hidden, true);
  assert.equal(overlay?.hidden, true);

  // Final Escape closes barReplay cleanly
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(barReplay.isOpen(), false);

  shortcutsModal.destroy();
  settingsPanel.destroy();
  barReplay.destroy();
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('S13 z-index rule: .settings-overlay CSS in src/settings-panel.js has z-index >= 95 (specifically 96)', t => {
  const doc = createFakeDom();
  installGlobalDocument(t, doc);

  const settingsContainer = doc.createElement('div');
  doc.body.appendChild(settingsContainer);

  const settingsPanel = mountSettingsPanel(settingsContainer, {
    callApp: makeCallApp(),
  });
  t.after(() => settingsPanel.destroy());

  const styleEl = doc.head.querySelector('style[data-settings-panel-style]');
  assert.ok(styleEl, 'mountSettingsPanel injects style[data-settings-panel-style] into document.head');

  const injectedMatch = /\.settings-overlay\{[^}]*z-index\s*:\s*(\d+)/.exec(styleEl.textContent);
  assert.ok(injectedMatch, 'injected stylesheet contains .settings-overlay z-index rule');
  const injectedZ = Number(injectedMatch[1]);
  assert.ok(injectedZ >= 95, `expected .settings-overlay z-index >= 95, got ${injectedZ}`);
  assert.equal(injectedZ, 96, 'expected .settings-overlay z-index to be specifically 96');

  const source = readFileSync(path.join(repoRoot, 'src', 'settings-panel.js'), 'utf8');
  const sourceMatch = /\.settings-overlay\{[^}]*z-index\s*:\s*(\d+)/.exec(source);
  assert.ok(sourceMatch, 'src/settings-panel.js contains .settings-overlay z-index rule');
  assert.equal(Number(sourceMatch[1]), 96);
});
