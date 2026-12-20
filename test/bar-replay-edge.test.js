import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const openAlgoChartsUrl = pathToFileURL(
  path.resolve(repoRoot, 'node_modules/openalgo-charts/dist/openalgo-charts.mjs'),
).href;

const mockState = {
  charts: [],
  replays: [],
};
globalThis.__barReplayEdgeMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-bar-replay-edge' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-bar-replay-edge') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { ReplayController as RealReplayController } from ${JSON.stringify(openAlgoChartsUrl)};
          const state = globalThis.__barReplayEdgeMocks;

          export function createChart(container, options = {}) {
            const listeners = new Map();
            const seriesList = [];
            const chart = {
              container,
              options,
              dataContext: null,
              resetScaleCalls: 0,
              destroyed: false,
              destroyCalls: 0,
              emittedEvents: [],
              timeScale: {
                barSpacing: 8,
                rightOffset: 0,
                setBarSpacing(v) { this.barSpacing = v; },
                setRightOffset(v) { this.rightOffset = v; },
              },
              on(event, fn) {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event).add(fn);
                return () => listeners.get(event)?.delete(fn);
              },
              emit(event, payload) {
                this.emittedEvents.push({ event, payload });
                for (const fn of [...(listeners.get(event) ?? [])]) fn(payload);
              },
              addSeries(type) {
                const s = {
                  type,
                  data: [],
                  setDataCalls: 0,
                  setData(next) {
                    this.setDataCalls += 1;
                    this.data = Array.isArray(next) ? [...next] : [];
                  },
                  getData() { return [...this.data]; },
                };
                seriesList.push(s);
                return s;
              },
              setDataContext(ctx) { this.dataContext = ctx; },
              resetScale() { this.resetScaleCalls += 1; },
              destroy() {
                this.destroyed = true;
                this.destroyCalls += 1;
                this.emit('destroy');
              },
              seriesList,
            };
            state.charts.push(chart);
            return chart;
          }

          export class ReplayController extends RealReplayController {
            constructor(chart, options) {
              super(chart, options);
              state.replays.push(this);
            }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { mountBarReplay } = await import('../src/bar-replay.js');
const { deskClient } = await import('../src/desk-client.js');

const VOID_TAGS = new Set(['INPUT', 'BR', 'HR', 'IMG', 'META', 'LINK']);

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
    if (rest.startsWith(':not(')) {
      let depth = 0;
      let end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === '(') depth += 1;
        else if (rest[i] === ')') {
          depth -= 1;
          if (depth === 0) { end = i; break; }
        }
      }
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
      const m = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]/.exec(rest);
      if (!m) return false;
      const attr = m[1];
      const expected = m[2] ?? m[3];
      if (!el.hasAttribute(attr)) return false;
      if (expected !== undefined && el.getAttribute(attr) !== expected) return false;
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
    if (!current || current.nodeType !== 1) return false;
    if (i === parts.length - 1) {
      if (!matchesSimpleSelector(current, parts[i])) return false;
      current = current.parentNode;
    } else {
      while (current && (current.nodeType !== 1 || !matchesSimpleSelector(current, parts[i]))) {
        current = current.parentNode;
      }
      if (!current) return false;
      current = current.parentNode;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  return splitTopLevelCommas(selector).some(sel => matchesSingleSelector(el, sel));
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
    } else if (text) {
      parent.appendChild(doc.createTextNode(text));
    }
  }
}

function createFakeDom() {
  const docListeners = new Map();
  const byId = new Map();

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const token of tokens) if (token) this._set.add(token);
    }
    remove(...tokens) {
      for (const token of tokens) this._set.delete(token);
    }
    contains(token) {
      return this._set.has(token);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles ?? true;
      this.cancelable = init.cancelable ?? true;
      this.defaultPrevented = false;
      this.propagationStopped = false;
      this.target = init.target ?? null;
      this.currentTarget = null;
      this.key = init.key ?? '';
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
    stopPropagation() {
      this.propagationStopped = true;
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
      this.classList = new FakeClassList();
      this.hidden = false;
      this.tabIndex = 0;
      this.disabled = false;
      this.value = '';
      this.max = '';
      this.type = '';
      this.focusCalls = [];
      this._text = '';
      this._listeners = new Map();
    }
    get id() {
      return this.getAttribute('id') ?? '';
    }
    set id(val) {
      this.setAttribute('id', String(val));
    }
    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._sync(val);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.nodeType === 3) return this._text;
      if (this.children.length === 0) return this._text;
      return this.children.map(ch => ch.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this._text = val == null ? '' : String(val);
    }
    get innerHTML() {
      return '';
    }
    set innerHTML(html) {
      this.replaceChildren();
      this._text = '';
      parseHtmlInto(this, String(html || ''), this.ownerDocument);
    }
    _syncDefaultValue() {
      if (this.tagName !== 'SELECT') return;
      const opt = this.querySelector('option');
      if (opt && !this.value) this.value = opt.getAttribute('value') ?? opt.textContent;
    }
    setAttribute(name, value) {
      const key = String(name);
      const val = String(value);
      if (key === 'id') {
        const prev = this.attributes.get('id');
        if (prev && byId.get(prev) === this) byId.delete(prev);
        byId.set(val, this);
      } else if (key === 'class') {
        this.classList._sync(val);
      } else if (key === 'hidden') {
        this.hidden = true;
      } else if (key === 'disabled') {
        this.disabled = true;
      } else if (key === 'value') {
        this.value = val;
      } else if (key === 'type') {
        this.type = val;
      }
      this.attributes.set(key, val);
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      if (name === 'id') {
        const prev = this.attributes.get('id');
        if (prev && byId.get(prev) === this) byId.delete(prev);
      } else if (name === 'hidden') {
        this.hidden = false;
      } else if (name === 'disabled') {
        this.disabled = false;
      }
      this.attributes.delete(name);
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node);
      }
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.parentNode = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    contains(other) {
      let cur = other;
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
    querySelector(selector) {
      for (const child of this.children) {
        if (child.nodeType !== 1) continue;
        if (matchesSelector(child, selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    focus(opts) {
      this.focusCalls.push(opts ?? null);
      this.ownerDocument.activeElement = this;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true, target: this }));
    }
    requestSubmit() {
      this.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true, target: this }));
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
    _invokeHandlers(event) {
      event.currentTarget = this;
      const propHandler = this[`on${event.type}`];
      if (typeof propHandler === 'function') {
        const result = propHandler.call(this, event);
        if (result === false) event.preventDefault();
      }
      for (const fn of [...(this._listeners.get(event.type) ?? [])]) {
        fn.call(this, event);
      }
    }
    dispatchEvent(eventOrInit) {
      const event = eventOrInit instanceof FakeEvent
        ? eventOrInit
        : new FakeEvent(eventOrInit.type, eventOrInit);
      if (!event.target) event.target = this;

      const chain = [];
      let cur = this;
      while (cur) {
        chain.push(cur);
        cur = cur.parentNode;
      }
      for (const node of chain) {
        if (event.propagationStopped) break;
        node._invokeHandlers(event);
        if (!event.bubbles) break;
      }
      if (event.bubbles && !event.propagationStopped) {
        this.ownerDocument._invokeHandlers(event);
      }
      return !event.defaultPrevented;
    }
  }

  const doc = {
    body: null,
    documentElement: null,
    activeElement: null,
    createElement(tagName) {
      return new FakeNode(tagName, doc, 1);
    },
    createTextNode(text) {
      const node = new FakeNode('#TEXT', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    getElementById(id) {
      return byId.get(String(id)) ?? null;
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
    _invokeHandlers(event) {
      event.currentTarget = doc;
      for (const fn of [...(docListeners.get(event.type) ?? [])]) {
        fn.call(doc, event);
      }
    },
    dispatchEvent(eventOrInit) {
      const event = eventOrInit instanceof FakeEvent
        ? eventOrInit
        : new FakeEvent(eventOrInit.type, eventOrInit);
      if (!event.target) event.target = doc.body;
      doc._invokeHandlers(event);
      return !event.defaultPrevented;
    },
  };

  doc.documentElement = new FakeNode('html', doc, 1);
  doc.body = new FakeNode('body', doc, 1);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  return { doc, FakeEvent };
}

function installGlobals(t, { doc, FakeEvent }) {
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;
  globalThis.document = doc;
  globalThis.Event = FakeEvent;
  const cleanups = [];
  t.after(() => {
    while (cleanups.length) {
      try { cleanups.pop()(); } catch {}
    }
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
  });
  return fn => cleanups.push(fn);
}

function stubDeskClient(t, impl) {
  const prevGetBars = deskClient.getBars;
  deskClient.getBars = impl;
  t.after(() => {
    deskClient.getBars = prevGetBars;
  });
}

function trackIntervals(t) {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const active = new Map();
  const created = [];
  const cleared = [];
  let seq = 0;

  globalThis.setInterval = (fn, ms, ...args) => {
    const id = ++seq;
    const entry = { id, ms, ticks: 0 };
    const handle = realSetInterval(() => {
      entry.ticks += 1;
      fn(...args);
    }, ms);
    active.set(handle, entry);
    created.push(entry);
    return handle;
  };

  globalThis.clearInterval = handle => {
    const entry = active.get(handle);
    if (entry) {
      cleared.push(entry);
      active.delete(handle);
    }
    return realClearInterval(handle);
  };

  t.after(() => {
    for (const handle of [...active.keys()]) realClearInterval(handle);
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  });

  return { active, created, cleared };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function makeBars(startSec, count, stepSec = 60, basePrice = 100) {
  return Array.from({ length: count }, (_, idx) => {
    const open = basePrice + idx;
    return {
      time: startSec + idx * stepSec,
      open,
      high: open + 2,
      low: open - 1,
      close: open + 1,
    };
  });
}

function toKstInput(seconds) {
  return new Date((seconds + 9 * 3600) * 1000).toISOString().slice(0, 16);
}

test('1. opening/closing non-modal panel, play/pause toggle, step, speed changes, and reset', async t => {
  const env = createFakeDom();
  const onCleanup = installGlobals(t, env);
  const { doc } = env;
  const timers = trackIntervals(t);
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  // Missing host returns inert no-op controller.
  const inert = mountBarReplay(() => null, { host: null, toggleButton: null });
  assert.equal(inert.isOpen(), false);
  inert.open();
  inert.toggle();
  inert.close();
  inert.destroy();
  assert.equal(inert.isOpen(), false);

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  const openerFocus = doc.createElement('button');
  doc.body.append(host, toggleBtn, openerFocus);

  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffBase = Math.floor((nowSec - 7200) / 60) * 60;
  const allBars = makeBars(cutoffBase - 60, 6, 60, 100);
  // allBars[0] = cutoffBase - 60 (before), allBars[1..5] = cutoffBase .. cutoffBase + 240 (after)

  stubDeskClient(t, async params => ({
    bars: allBars.filter(b => b.time >= params.from && b.time <= params.to),
  }));

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => allBars.slice(1, 5) },
  };

  let closeEvents = 0;
  const controller = mountBarReplay(() => widget, {
    host,
    toggleButton: toggleBtn,
    onClose: () => { closeEvents += 1; },
  });
  onCleanup(() => controller.destroy());

  const panel = host.querySelector('#bar-replay');
  assert.ok(panel);
  assert.equal(panel.hidden, true);
  assert.equal(host.hidden, true);
  assert.equal(panel.getAttribute('role'), null);
  assert.equal(panel.getAttribute('aria-modal'), null);
  assert.equal(panel.getAttribute('aria-labelledby'), 'replay-title');
  assert.equal(panel.tabIndex, -1);
  assert.equal(toggleBtn.getAttribute('aria-controls'), 'bar-replay');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(toggleBtn.hasAttribute('aria-haspopup'), false);
  assert.equal(controller.isOpen(), false);

  const form = panel.querySelector('form');
  const dateInput = panel.querySelector('input');
  const playBtn = panel.querySelector('.br-play');
  const stepBtn = panel.querySelector('.br-step');
  const speedSel = panel.querySelector('select');
  const moreBtn = panel.querySelector('.br-more');
  const clockEl = panel.querySelector('.br-clock');
  const ohlcEl = panel.querySelector('.br-ohlc');
  const statusEl = panel.querySelector('.br-status');
  const closeBtn = panel.querySelector('.br-close');

  // Toggle open via button while openerFocus has focus.
  openerFocus.focus();
  toggleBtn.click();
  await flushMicrotasks();

  assert.equal(controller.isOpen(), true);
  assert.equal(host.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, panel);
  assert.deepEqual(panel.focusCalls.at(-1), { preventScroll: true });
  assert.equal(mockState.charts.length, 1);
  assert.deepEqual(mockState.charts[0].dataContext, { symbol: 'BTCUSDT', exchange: 'crypto', interval: '1m' });
  assert.equal(mockState.charts[0].resetScaleCalls, 1);
  assert.equal(mockState.replays.length, 1);

  const replay = mockState.replays[0];
  // First bar in widget history was allBars[1] = cutoffBase -> before=[allBars[0]], so initial index is 0.
  assert.equal(replay.state().index, 0);
  assert.equal(replay.state().total, 6);
  assert.equal(playBtn.disabled, false);
  assert.equal(stepBtn.disabled, false);
  assert.equal(playBtn.textContent, '재생');
  assert.match(ohlcEl.textContent, /시 100/);

  // Changing speed while paused updates select value without starting playback timer.
  speedSel.value = '2';
  speedSel.dispatchEvent({ type: 'change', target: speedSel });
  assert.equal(replay.state().playing, false);
  assert.equal(timers.created.length, 0);

  // Play picks up selected speed (2x -> 500ms interval).
  playBtn.click();
  assert.equal(replay.state().playing, true);
  assert.equal(replay.state().speed, 2);
  assert.equal(playBtn.textContent, '일시정지');
  assert.equal(timers.active.size, 1);
  assert.equal(timers.created.at(-1).ms, 500);

  // Changing speed while playing swaps timer to new speed (8x -> 125ms interval).
  speedSel.value = '8';
  speedSel.dispatchEvent({ type: 'change', target: speedSel });
  assert.equal(replay.state().playing, true);
  assert.equal(replay.state().speed, 8);
  assert.equal(timers.active.size, 1);
  assert.equal(timers.cleared.length, 1);
  assert.equal(timers.created.at(-1).ms, 125);

  // Stepping while playing pauses first, clears timer, and advances 1 bar.
  stepBtn.click();
  assert.equal(replay.state().playing, false);
  assert.equal(replay.state().index, 1);
  assert.equal(timers.active.size, 0);
  assert.equal(playBtn.textContent, '재생');
  assert.match(clockEl.textContent, /봉 시작 .* KST/);
  assert.match(ohlcEl.textContent, /시 101/);

  // Play then pause via playBtn toggle.
  playBtn.click();
  assert.equal(replay.state().playing, true);
  assert.equal(timers.active.size, 1);
  playBtn.click();
  assert.equal(replay.state().playing, false);
  assert.equal(playBtn.textContent, '재생');
  assert.equal(timers.active.size, 0);

  // Editing date input resets replay state and transport controls.
  dateInput.value = toKstInput(cutoffBase + 60);
  dateInput.dispatchEvent({ type: 'input', target: dateInput });
  assert.equal(replay.state().playing, false);
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(moreBtn.hidden, true);
  assert.equal(clockEl.textContent, '');
  assert.equal(ohlcEl.textContent, '');
  assert.equal(statusEl.textContent, '시작 시각을 선택하고 불러오기를 누르세요.');

  // Re-submitting form resets to a newly loaded ReplayController at the new cutoff.
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(mockState.replays.length, 2);
  const replay2 = mockState.replays[1];
  assert.equal(replay2.state().bar.time, cutoffBase);

  // Close via close button restores focus and invokes onClose.
  closeBtn.click();
  assert.equal(controller.isOpen(), false);
  assert.equal(panel.hidden, true);
  assert.equal(host.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(mockState.charts[0].destroyed, true);
  assert.equal(closeEvents, 1);
  assert.equal(doc.activeElement, openerFocus);

  // toggle() reopens and closes cleanly.
  toggleBtn.click();
  await flushMicrotasks();
  assert.equal(controller.isOpen(), true);
  toggleBtn.click();
  assert.equal(controller.isOpen(), false);
  assert.equal(closeEvents, 2);
});

test('2. boundary clamping (start/end bars, empty/future bars, widget symbol/interval switch while open)', async t => {
  const env = createFakeDom();
  const onCleanup = installGlobals(t, env);
  const { doc } = env;
  const timers = trackIntervals(t);
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  const beforeBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn, beforeBtn);

  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffBase = Math.floor((nowSec - 14400) / 60) * 60;
  const cryptoBars = makeBars(cutoffBase, 3, 60, 200);
  const krBars = makeBars(cutoffBase - 300, 4, 300, 70000);

  let mode = 'two-bars-no-before';
  const requestedInstruments = [];
  stubDeskClient(t, async params => {
    requestedInstruments.push(`${params.market}:${params.symbol}:${params.interval}`);
    if (mode === 'empty') return { bars: [] };
    if (mode === 'missing-field') return {};
    if (params.symbol === '005930') {
      return { bars: krBars.filter(b => b.time >= params.from && b.time <= params.to) };
    }
    if (mode === 'two-bars-no-before') {
      // Only return bars >= cutoffBase (empty before, 2 bars after) -> starts at index -1.
      return { bars: cryptoBars.slice(0, 2).filter(b => b.time >= params.from && b.time <= params.to) };
    }
    if (mode === 'paginated') {
      return { bars: cryptoBars.filter(b => b.time >= params.from && b.time <= params.to) };
    }
    return { bars: [] };
  });

  let currentWidget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => [cryptoBars[0]] },
  };

  const controller = mountBarReplay(() => currentWidget, { host, toggleButton: toggleBtn });
  onCleanup(() => controller.destroy());

  const panel = host.querySelector('#bar-replay');
  const form = panel.querySelector('form');
  const dateInput = panel.querySelector('input');
  const playBtn = panel.querySelector('.br-play');
  const stepBtn = panel.querySelector('.br-step');
  const moreBtn = panel.querySelector('.br-more');
  const symbolEl = panel.querySelector('.br-symbol');
  const clockEl = panel.querySelector('.br-clock');
  const ohlcEl = panel.querySelector('.br-ohlc');
  const statusEl = panel.querySelector('.br-status');

  // 2a. Start boundary: no completed bar before cutoff -> index = -1, bar = null.
  beforeBtn.focus();
  controller.open();
  await flushMicrotasks();

  let replay = mockState.replays.at(-1);
  assert.equal(replay.state().index, -1);
  assert.equal(replay.state().bar, null);
  assert.equal(playBtn.disabled, false);
  assert.equal(stepBtn.disabled, false);
  assert.equal(clockEl.textContent, '');
  assert.equal(ohlcEl.textContent, '');
  assert.equal(statusEl.textContent, '다음 봉을 눌러 첫 봉을 확인하세요.');

  // Stepping back at start clamps cleanly without moving past start.
  replay.stepBack();
  assert.equal(replay.state().index, -1);
  assert.equal(replay.state().bar, null);

  // Step forward to first bar (index 0) and then last bar (index 1).
  stepBtn.click();
  assert.equal(replay.state().index, 0);
  assert.equal(statusEl.textContent, '');
  assert.match(ohlcEl.textContent, /시 200/);

  stepBtn.click();
  assert.equal(replay.state().index, 1);
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(playBtn.textContent, '재생');
  assert.equal(statusEl.textContent, '조회 구간 끝');
  // Since last bar ends well before live, "다음 구간" button becomes visible.
  assert.equal(moreBtn.hidden, false);

  // End boundary clamping: stepping/playing at end does not exceed total - 1 or start timer.
  stepBtn.click();
  playBtn.click();
  replay.step(5);
  replay.play({ speed: 4 });
  assert.equal(replay.state().index, 1);
  assert.equal(replay.state().playing, false);
  assert.equal(timers.active.size, 0);

  // Clicking "다음 구간" advances cutoff to end of last bar and loads next chunk.
  mode = 'paginated';
  moreBtn.click();
  await flushMicrotasks();
  replay = mockState.replays.at(-1);
  assert.equal(replay.state().total, 3);
  assert.equal(replay.state().bar.time, cryptoBars[1].time);

  // 2b. Empty bars (both { bars: [] } and {}) show empty-bars message and disable transport.
  mode = 'empty';
  dateInput.value = toKstInput(cutoffBase);
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(moreBtn.hidden, true);
  assert.equal(clockEl.textContent, '');
  assert.equal(ohlcEl.textContent, '');
  assert.equal(statusEl.textContent, '이 기간에 재생할 완성 봉이 없습니다. 거래일이나 다른 날짜를 선택하세요.');

  mode = 'missing-field';
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(statusEl.textContent, '이 기간에 재생할 완성 봉이 없습니다. 거래일이나 다른 날짜를 선택하세요.');
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);

  // Future cutoff >= live is clamped/rejected with validation message.
  dateInput.value = toKstInput(nowSec + 3600);
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(statusEl.textContent, '완성된 과거 봉이 있는 시각을 선택하세요.');
  assert.equal(playBtn.disabled, true);

  // 2c. Widget switches symbol/interval while replay is open:
  // Active form submit keeps using the open session's captured instrument until open() re-syncs.
  mode = 'paginated';
  currentWidget = {
    exchange: () => 'kr',
    symbol: () => '005930',
    interval: () => '5m',
    chart: { theme: () => 'light' },
    series: { getData: () => krBars.slice(1) },
  };
  requestedInstruments.length = 0;
  dateInput.value = toKstInput(cutoffBase);
  form.requestSubmit();
  await flushMicrotasks();
  assert.ok(requestedInstruments.every(key => key === 'crypto:BTCUSDT:1m'));
  assert.equal(symbolEl.textContent, 'BTCUSDT · Binance USDⓈ-M · 1m');

  // Re-invoking open() while already open switches cleanly to the widget's new symbol/interval
  // while destroying the previous chart and preserving the original returnFocusEl.
  const chartBeforeSwitch = mockState.charts.at(-1);
  requestedInstruments.length = 0;
  controller.open();
  await flushMicrotasks();
  assert.equal(chartBeforeSwitch.destroyed, true);
  assert.equal(symbolEl.textContent, '005930 · 국내 주식 · 5m');
  assert.deepEqual(mockState.charts.at(-1).dataContext, { symbol: '005930', exchange: 'kr', interval: '5m' });
  assert.ok(requestedInstruments.every(key => key === 'kr:005930:5m'));

  // Unsupported interval/market or null widget safely no-ops without closing or throwing.
  const prevWidget = currentWidget;
  currentWidget = { ...prevWidget, interval: () => 'INVALID_TF' };
  controller.open();
  assert.equal(controller.isOpen(), true);
  assert.equal(symbolEl.textContent, '005930 · 국내 주식 · 5m');
  currentWidget = null;
  controller.open();
  assert.equal(controller.isOpen(), true);

  // Closing still restores focus to the element focused before initial open().
  controller.close();
  assert.equal(doc.activeElement, beforeBtn);
});

test('3. text-input Escape guard ignores Escape inside external inputs/textarea/select/contenteditable and restores focus on close', async t => {
  const env = createFakeDom();
  const onCleanup = installGlobals(t, env);
  const { doc } = env;
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  const externalBtn = doc.createElement('button');
  const extTextInput = doc.createElement('input');
  extTextInput.setAttribute('type', 'text');
  const extDefaultInput = doc.createElement('input'); // no type attribute -> defaults to 'text'
  const extSearchInput = doc.createElement('input');
  extSearchInput.setAttribute('type', 'search');
  const extCheckbox = doc.createElement('input');
  extCheckbox.setAttribute('type', 'checkbox');
  const extTextarea = doc.createElement('textarea');
  const extSelect = doc.createElement('select');
  const extEditable = doc.createElement('div');
  extEditable.setAttribute('contenteditable', 'true');
  const extEditableChild = doc.createElement('span');
  extEditable.appendChild(extEditableChild);
  const extNonEditable = doc.createElement('div');
  extNonEditable.setAttribute('contenteditable', 'false');

  doc.body.append(
    host,
    toggleBtn,
    externalBtn,
    extTextInput,
    extDefaultInput,
    extSearchInput,
    extCheckbox,
    extTextarea,
    extSelect,
    extEditable,
    extNonEditable,
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const baseTime = Math.floor((nowSec - 7200) / 60) * 60;
  const bars = makeBars(baseTime - 60, 4, 60, 500);
  stubDeskClient(t, async params => ({
    bars: bars.filter(b => b.time >= params.from && b.time <= params.to),
  }));

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'ETHUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => bars.slice(1) },
  };

  const controller = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  onCleanup(() => controller.destroy());

  const panel = host.querySelector('#bar-replay');
  const panelDateInput = panel.querySelector('input');
  const panelSpeedSelect = panel.querySelector('select');

  externalBtn.focus();
  controller.open();
  await flushMicrotasks();
  assert.equal(controller.isOpen(), true);

  // External text inputs, textarea, select, and contenteditable (including child) must NOT close replay.
  for (const el of [extTextInput, extDefaultInput, extSearchInput, extTextarea, extSelect, extEditable, extEditableChild]) {
    const notCancelled = el.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(notCancelled, true, `Escape on ${el.tagName} should not be prevented`);
    assert.equal(controller.isOpen(), true, `Escape on external ${el.tagName} must keep replay open`);
  }

  // Already defaultPrevented Escape does NOT close replay.
  const preventedEv = new env.FakeEvent('keydown', { key: 'Escape', target: doc.body });
  preventedEv.preventDefault();
  doc.dispatchEvent(preventedEv);
  assert.equal(controller.isOpen(), true);

  // Non-text external checkbox DOES close replay and restores focus to externalBtn.
  extCheckbox.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, externalBtn);

  // Reopen, test contenteditable="false" outside panel DOES close replay.
  externalBtn.focus();
  controller.open();
  await flushMicrotasks();
  extNonEditable.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, externalBtn);

  // Reopen, Escape inside panel's own <input> and <select> DOES close replay and restore focus.
  externalBtn.focus();
  controller.open();
  await flushMicrotasks();
  panelDateInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, externalBtn);

  externalBtn.focus();
  controller.open();
  await flushMicrotasks();
  panelSpeedSelect.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, externalBtn);

  // If original returnFocusEl is disconnected before close, focus falls back to toggleBtn.
  const ephemeralBtn = doc.createElement('button');
  doc.body.appendChild(ephemeralBtn);
  ephemeralBtn.focus();
  controller.open();
  await flushMicrotasks();
  ephemeralBtn.remove();
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body });
  assert.equal(controller.isOpen(), false);
  assert.equal(doc.activeElement, toggleBtn);
});

test('4. destroy() stops active playback timer, aborts pending fetch, destroys chart, and removes listeners', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;
  const timers = trackIntervals(t);
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  const nowSec = Math.floor(Date.now() / 1000);
  const baseTime = Math.floor((nowSec - 7200) / 60) * 60;
  const bars = makeBars(baseTime - 60, 8, 60, 100);

  let mode = 'ready';
  let pendingSignal = null;
  stubDeskClient(t, (params, opts) => {
    if (mode === 'pending') {
      pendingSignal = opts?.signal ?? null;
      return new Promise(() => {});
    }
    return Promise.resolve({
      bars: bars.filter(b => b.time >= params.from && b.time <= params.to),
    });
  });

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => bars.slice(1) },
  };

  const controller = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  const panel = host.querySelector('#bar-replay');
  const playBtn = panel.querySelector('.br-play');
  const speedSel = panel.querySelector('select');

  assert.equal(doc.listenerCount('keydown'), 1);
  assert.equal(panel.listenerCount('keydown'), 1);
  assert.equal(toggleBtn.listenerCount('click'), 1);

  controller.open();
  await flushMicrotasks();

  // Start playback at 8x (125ms interval) and verify timer ticks advance bars.
  speedSel.value = '8';
  playBtn.click();
  assert.equal(timers.active.size, 1);
  const timerEntry = [...timers.active.values()][0];
  assert.equal(timerEntry.ms, 125);

  await new Promise(resolve => setTimeout(resolve, 160));
  const ticksBeforeDestroy = timerEntry.ticks;
  assert.ok(ticksBeforeDestroy >= 1, 'playback timer should tick while playing');
  assert.equal(mockState.replays[0].state().playing, true);

  // Trigger a pending reload while still keeping active chart, or verify destroy() stops timer directly.
  // First verify destroy() stops the active playback timer cleanly.
  const activeChart = mockState.charts[0];
  controller.destroy();

  assert.equal(timers.active.size, 0, 'destroy() must clear active ReplayController playback timer');
  assert.equal(timers.cleared.length, 1);
  assert.equal(activeChart.destroyed, true);
  assert.equal(controller.isOpen(), false);
  assert.equal(panel.hidden, true);
  assert.equal(host.hidden, true);
  assert.equal(host.children.length, 0);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(panel.listenerCount('keydown'), 0);
  assert.equal(toggleBtn.listenerCount('click'), 0);

  // Confirm no timer callbacks run after destroy().
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(timerEntry.ticks, ticksBeforeDestroy);

  // Subsequent operations are no-ops.
  controller.destroy();
  controller.open();
  controller.toggle();
  controller.close();
  toggleBtn.click();
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body });
  assert.equal(controller.isOpen(), false);

  // Also verify destroy() while a bar fetch is in-flight aborts its AbortSignal.
  mode = 'pending';
  const controller2 = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  controller2.open();
  assert.ok(pendingSignal);
  assert.equal(pendingSignal.aborted, false);
  controller2.destroy();
  assert.equal(pendingSignal.aborted, true);
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(toggleBtn.listenerCount('click'), 0);
});
