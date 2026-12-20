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
globalThis.__strategyReplayEdgeMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-strategy-replay-edge' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-strategy-replay-edge') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { ReplayController as RealReplayController } from ${JSON.stringify(openAlgoChartsUrl)};
          const state = globalThis.__strategyReplayEdgeMocks;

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
                for (const fn of [...(listeners.get(event) ?? [])]) fn(payload);
              },
              addSeries(type) {
                const s = {
                  type,
                  data: [],
                  history: [],
                  setDataCalls: 0,
                  setData(next) {
                    this.setDataCalls += 1;
                    const copy = Array.isArray(next) ? [...next] : [];
                    this.data = copy;
                    this.history.push(copy);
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

const { mountStrategyTester } = await import('../src/strategy-test.js');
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
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end === -1) return false;
      if (matchesSimpleSelector(el, rest.slice(5, end))) return false;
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
      const [, attr, dq, sq] = m;
      const expected = dq ?? sq;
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
        if (!node) continue;
        this.appendChild(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node);
      }
    }
    after(...nodes) {
      const parent = this.parentNode;
      if (!parent) return;
      let insertAt = parent.children.indexOf(this);
      if (insertAt === -1) return;
      insertAt += 1;
      for (const node of nodes) {
        if (!node) continue;
        const resolved = typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node;
        if (resolved.parentNode) resolved.parentNode.removeChild(resolved);
        resolved.parentNode = parent;
        parent.children.splice(insertAt, 0, resolved);
        insertAt += 1;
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
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
  });
}

function installFakeWorkers(t) {
  const prevWorker = globalThis.Worker;
  const workers = [];
  class FakeWorker {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.terminated = false;
      this.terminateCalls = 0;
      this.posted = [];
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
    }
    postMessage(message) {
      this.posted.push(message);
    }
    terminate() {
      this.terminated = true;
      this.terminateCalls += 1;
    }
  }
  globalThis.Worker = FakeWorker;
  t.after(() => {
    globalThis.Worker = prevWorker;
  });
  return workers;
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

function stubDeskClient(t, overrides) {
  const prevGetBars = deskClient.getBars;
  const prevGetSymbols = deskClient.getSymbols;
  if (overrides.getBars) deskClient.getBars = overrides.getBars;
  if (overrides.getSymbols) deskClient.getSymbols = overrides.getSymbols;
  t.after(() => {
    deskClient.getBars = prevGetBars;
    deskClient.getSymbols = prevGetSymbols;
  });
}

function createEditorDom(doc, { languageValue = 'js', codeValue = 'plot(close);' } = {}) {
  const editor = doc.createElement('section');
  editor.id = 'editor';

  const langRow = doc.createElement('div');
  const language = doc.createElement('select');
  language.id = 'language';
  language.value = languageValue;
  langRow.append(language);

  const code = doc.createElement('textarea');
  code.id = 'code';
  code.value = codeValue;

  const tools = doc.createElement('div');
  const run = doc.createElement('button');
  run.id = 'run';
  run.textContent = '차트에 적용';
  const studyVisible = doc.createElement('button');
  studyVisible.id = 'study-visible';
  studyVisible.setAttribute('aria-pressed', 'true');
  studyVisible.disabled = false;
  const clear = doc.createElement('button');
  clear.id = 'clear';
  clear.textContent = '지표 제거';
  tools.append(run, studyVisible, clear);

  const scriptStatus = doc.createElement('output');
  scriptStatus.id = 'script-status';
  scriptStatus.textContent = '지표 준비됨';

  editor.append(langRow, code, tools, scriptStatus);
  doc.body.append(editor);

  return { editor, language, code, tools, run, studyVisible, clear, scriptStatus };
}

function createStrategyWidget({
  symbol = '005930',
  exchange = 'kr',
  interval = 'D',
  bars = [
    { time: 1700000000, open: 70000, high: 71000, low: 69500, close: 70500, volume: 1000 },
    { time: 1700086400, open: 70500, high: 72000, low: 70000, close: 71500, volume: 1200 },
  ],
  status = 'ready',
  requestOverride = null,
} = {}) {
  let sym = symbol;
  let ex = exchange;
  let tf = interval;
  let currentBars = bars;
  let currentStatus = status;
  const listeners = new Map();

  return {
    symbol: () => sym,
    exchange: () => ex,
    interval: () => tf,
    dataController: {
      getState: () => ({
        status: currentStatus,
        bars: currentBars,
        request: requestOverride ?? { symbol: sym, exchange: ex, interval: tf },
      }),
    },
    setInstrument(next) {
      if (next.symbol !== undefined) sym = next.symbol;
      if (next.exchange !== undefined) ex = next.exchange;
      if (next.interval !== undefined) tf = next.interval;
      if (next.bars !== undefined) currentBars = next.bars;
      if (next.status !== undefined) currentStatus = next.status;
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    off(event, fn) {
      listeners.get(event)?.delete(fn);
    },
    emit(event) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn();
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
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

const flush = (rounds = 8) => (async () => {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
})();

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('1a. mountStrategyTester preserves #editor controls cleanly across strategy, pine, and js switches', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const workers = installFakeWorkers(t);
  const dom = createEditorDom(env.doc, { languageValue: 'js', codeValue: 'plot(close);' });

  const widget = createStrategyWidget();
  const tester = mountStrategyTester(() => widget);
  t.after(() => tester.destroy());

  const strategyRun = env.doc.getElementById('strategy-run');
  const panel = dom.editor.querySelector('.strategy-results');
  assert.ok(strategyRun);
  assert.ok(panel);
  assert.equal(dom.tools.children[0], dom.run);
  assert.equal(dom.tools.children[1], strategyRun);
  assert.equal(dom.tools.children[2], dom.studyVisible);
  assert.equal(dom.tools.children[3], dom.clear);

  // Initial js mode: #editor indicator controls visible, strategy controls hidden.
  assert.equal(dom.run.hidden, false);
  assert.equal(dom.studyVisible.hidden, false);
  assert.equal(dom.clear.hidden, false);
  assert.equal(dom.scriptStatus.hidden, false);
  assert.equal(strategyRun.hidden, true);
  assert.equal(panel.hidden, true);

  // Switch js -> pine: #editor indicator controls stay visible and properties remain untouched.
  dom.language.value = 'pine';
  dom.language.dispatchEvent({ type: 'change', target: dom.language });
  assert.equal(dom.run.hidden, false);
  assert.equal(dom.studyVisible.hidden, false);
  assert.equal(dom.clear.hidden, false);
  assert.equal(dom.scriptStatus.hidden, false);
  assert.equal(dom.studyVisible.getAttribute('aria-pressed'), 'true');
  assert.equal(dom.scriptStatus.textContent, '지표 준비됨');
  assert.equal(strategyRun.hidden, true);
  assert.equal(panel.hidden, true);

  // Switch pine -> strategy: indicator controls hide cleanly, strategy controls appear, #editor intact.
  dom.code.value = '//@version=6\nstrategy("Edge")\n';
  dom.language.value = 'strategy';
  dom.language.dispatchEvent({ type: 'change', target: dom.language });
  assert.equal(dom.run.hidden, true);
  assert.equal(dom.studyVisible.hidden, true);
  assert.equal(dom.clear.hidden, true);
  assert.equal(dom.scriptStatus.hidden, true);
  assert.equal(strategyRun.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(dom.code.value, '//@version=6\nstrategy("Edge")\n');

  // Start a strategy run, then switch strategy -> pine while worker is in-flight.
  tester.run();
  await flush();
  assert.equal(workers.length, 1);
  assert.equal(strategyRun.disabled, true);

  dom.language.value = 'pine';
  dom.language.dispatchEvent({ type: 'change', target: dom.language });
  assert.equal(workers[0].terminated, true);
  assert.equal(strategyRun.disabled, false);
  assert.equal(strategyRun.hidden, true);
  assert.equal(panel.hidden, true);
  assert.equal(dom.run.hidden, false);
  assert.equal(dom.studyVisible.hidden, false);
  assert.equal(dom.clear.hidden, false);
  assert.equal(dom.scriptStatus.hidden, false);

  // Late message from terminated worker must be ignored and not alter #editor or panel.
  workers[0].onmessage({
    data: {
      backtest: {
        title: 'Stale',
        market: 'kr',
        symbol: '005930',
        interval: 'D',
        bars: 2,
        from: 1700000000,
        to: 1700086400,
        daily: true,
        currency: 'KRW',
        capital: 1000000,
        realized: 5000,
        drawdown: 0,
        drawdownPercent: 0,
        trades: [],
        openTrades: 0,
      },
    },
  });
  assert.equal(panel.children.length, 1);
  assert.match(panel.children[0].textContent, /마감 OHLC 봉으로 모의 계산/);

  // Switch pine -> js -> strategy: no duplicate controls created, all #editor controls preserved.
  dom.language.value = 'js';
  dom.language.dispatchEvent({ type: 'change', target: dom.language });
  assert.equal(dom.run.hidden, false);
  assert.equal(strategyRun.hidden, true);

  dom.language.value = 'strategy';
  dom.language.dispatchEvent({ type: 'change', target: dom.language });
  assert.equal(dom.run.hidden, true);
  assert.equal(dom.studyVisible.hidden, true);
  assert.equal(dom.clear.hidden, true);
  assert.equal(dom.scriptStatus.hidden, true);
  assert.equal(strategyRun.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(dom.editor.children.filter(ch => ch.className === 'strategy-results').length, 1);
  assert.equal(dom.tools.children.filter(ch => ch.id === 'strategy-run').length, 1);
});

test('1b. mountStrategyTester handles missing activeWidget, optional controls, and stale widget unbind', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const workers = installFakeWorkers(t);
  const dom = createEditorDom(env.doc, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("MissingWidget")\n',
  });
  // Remove optional #study-visible and #script-status to verify null-safe control handling.
  dom.studyVisible.remove();
  dom.scriptStatus.remove();
  dom.studyVisible.id = '';
  dom.scriptStatus.id = '';

  let activeWidget = null;
  let resultCount = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    onResult: () => {
      resultCount += 1;
    },
  });
  t.after(() => tester.destroy());

  const strategyRun = env.doc.getElementById('strategy-run');
  const panel = dom.editor.querySelector('.strategy-results');

  // Missing widget -> error shown, no Worker created, button stays enabled.
  tester.run();
  await flush();
  assert.equal(workers.length, 0);
  assert.equal(resultCount, 1);
  assert.equal(strategyRun.disabled, false);
  assert.equal(panel.children[0].textContent, '선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');

  // Widget without dataController / with empty bars / mismatched request also fails cleanly.
  activeWidget = { symbol: () => '005930', exchange: () => 'kr', interval: () => 'D' };
  tester.run();
  await flush();
  assert.equal(workers.length, 0);
  assert.equal(resultCount, 2);

  activeWidget = createStrategyWidget({ status: 'loading' });
  tester.run();
  await flush();
  assert.equal(workers.length, 0);
  assert.equal(resultCount, 3);
  // Valid widget listeners were bound on run; now switch activeWidget back to null and run again.
  const previousWidget = activeWidget;
  assert.equal(previousWidget.listenerCount('symbol'), 1);
  assert.equal(previousWidget.listenerCount('interval'), 1);

  activeWidget = undefined;
  tester.run();
  await flush();
  assert.equal(workers.length, 0);
  assert.equal(resultCount, 4);
  assert.equal(previousWidget.listenerCount('symbol'), 0);
  assert.equal(previousWidget.listenerCount('interval'), 0);
  assert.equal(panel.children[0].textContent, '선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');
});

test('1c. mountStrategyTester cancels/terminates stale Worker on new run, pending metadata, and widget switch', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const workers = installFakeWorkers(t);
  const dom = createEditorDom(env.doc, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("WorkerCancel")\n',
  });

  const pendingSymbols = deferred();
  stubDeskClient(t, {
    getSymbols: () => pendingSymbols.promise,
  });

  const widget1 = createStrategyWidget({ symbol: '005930', exchange: 'kr', interval: 'D' });
  const widget2 = createStrategyWidget({ symbol: 'AAPL', exchange: 'us', interval: '15m' });
  const widgetCrypto = createStrategyWidget({ symbol: 'BTCUSDT', exchange: 'crypto', interval: '1h' });
  let activeWidget = widget1;

  const tester = mountStrategyTester(() => activeWidget);
  t.after(() => tester.destroy());

  const strategyRun = env.doc.getElementById('strategy-run');
  const panel = dom.editor.querySelector('.strategy-results');

  // 1) Start Run 1 on widget1 -> Worker #0 active.
  tester.run();
  await flush();
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
  assert.equal(strategyRun.disabled, true);

  // Trigger a new run directly via onclick while Worker #0 is still running.
  strategyRun.onclick();
  await flush();
  assert.equal(workers[0].terminated, true);
  assert.equal(workers.length, 2);
  assert.equal(workers[1].terminated, false);

  // Stale callback from terminated Worker #0 must not clobber Run 2.
  workers[0].onerror();
  assert.equal(strategyRun.disabled, true);
  assert.equal(panel.children[0].textContent, '마감 봉으로 전략 계산 중…');

  // 2) Switch activeWidget to widget2 while Worker #1 is running, then run on widget2.
  activeWidget = widget2;
  widget1.emit('symbol');
  assert.equal(workers[1].terminated, true);
  assert.equal(strategyRun.disabled, false);

  tester.run();
  await flush();
  assert.equal(workers.length, 3);
  assert.equal(workers[2].posted[0].symbol, 'AAPL');
  assert.equal(workers[2].posted[0].interval, '15m');
  assert.equal(widget1.listenerCount('symbol'), 0);
  assert.equal(widget1.listenerCount('interval'), 0);
  assert.equal(widget2.listenerCount('symbol'), 1);
  assert.equal(widget2.listenerCount('interval'), 1);

  // Old widget1 emitting symbol/interval must NOT terminate widget2's Worker #2.
  widget1.emit('symbol');
  widget1.emit('interval');
  assert.equal(workers[2].terminated, false);

  // Stale message from Worker #1 must be ignored.
  workers[1].onmessage({ data: { error: 'stale error' } });
  assert.equal(strategyRun.disabled, true);
  assert.equal(panel.children[0].textContent, '마감 봉으로 전략 계산 중…');

  // Complete Worker #2 cleanly.
  workers[2].onmessage({
    data: {
      backtest: {
        title: 'AAPL Strategy',
        market: 'us',
        symbol: 'AAPL',
        interval: '15m',
        bars: 2,
        from: 1700000000,
        to: 1700000900,
        daily: false,
        currency: 'USD',
        capital: 10000,
        realized: 250,
        drawdown: 50,
        drawdownPercent: 0.5,
        trades: [],
        openTrades: 0,
      },
    },
  });
  assert.equal(strategyRun.disabled, false);
  assert.equal(panel.children[0].textContent, 'AAPL Strategy');
  assert.match(panel.children[1].textContent, /AAPL · 15m/);

  // 3) Pending async symbolInfo for crypto widget cancelled when widget switches before Worker spawns.
  activeWidget = widgetCrypto;
  tester.run();
  await flush();
  assert.equal(workers.length, 3, 'Worker must not spawn while symbolInfo is still pending');
  assert.equal(strategyRun.disabled, true);

  activeWidget = widget1;
  widgetCrypto.emit('interval');
  assert.equal(strategyRun.disabled, false);

  // Start Run 4 on widget1 before pending crypto symbolInfo resolves.
  tester.run();
  await flush();
  assert.equal(workers.length, 4);
  assert.equal(workers[3].posted[0].symbol, '005930');

  // Now resolve the stale crypto symbolInfo promise: must NOT spawn a Worker for BTCUSDT!
  pendingSymbols.resolve([{ symbol: 'BTCUSDT', quoteCurrency: 'USDT', tickSize: 0.1, minContract: 0.001 }]);
  await flush();
  assert.equal(workers.length, 4, 'stale symbolInfo resolution must not spawn a stale Worker');
  assert.equal(workers[3].terminated, false);
});

test('2a. mountBarReplay stops/resets cleanly on symbol/interval switch while playing without applying stale bars', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;
  const timers = trackIntervals(t);
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  host.id = 'bar-replay-host';
  const toggleBtn = doc.createElement('button');
  toggleBtn.id = 'bar-replay-open';
  doc.body.append(host, toggleBtn);

  const nowSec = Math.floor(Date.now() / 1000);
  const btcBase = Math.floor((nowSec - 7200) / 60) * 60;
  const btcBars = makeBars(btcBase - 60, 10, 60, 90000);
  const krBase = Math.floor((nowSec - 14400) / 300) * 300;
  const krBars = makeBars(krBase - 300, 8, 300, 70000);
  const ethBase = Math.floor((nowSec - 18000) / 900) * 900;
  const ethBars = makeBars(ethBase - 900, 6, 900, 3000);

  let deferredBtcFetches = [];
  let failStaleBtc = false;
  stubDeskClient(t, {
    getBars: async (params, opts) => {
      if (params.symbol === 'BTCUSDT' && deferredBtcFetches.length > 0 && deferredBtcFetches[0].armed) {
        const entry = deferredBtcFetches.shift();
        entry.signals.push(opts?.signal ?? null);
        return entry.promise;
      }
      if (params.symbol === 'BTCUSDT') {
        return { bars: btcBars.filter(b => b.time >= params.from && b.time <= params.to) };
      }
      if (params.symbol === '005930') {
        return { bars: krBars.filter(b => b.time >= params.from && b.time <= params.to) };
      }
      if (params.symbol === 'ETHUSDT') {
        return { bars: ethBars.filter(b => b.time >= params.from && b.time <= params.to) };
      }
      return { bars: [] };
    },
  });

  const primarySeriesA = { data: btcBars.slice(1, 5), getData() { return this.data; } };
  const primarySeriesB = { data: krBars.slice(1, 5), getData() { return this.data; } };
  const primarySeriesC = { data: ethBars.slice(1, 4), getData() { return this.data; } };

  let currentWidget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: primarySeriesA,
  };

  const controller = mountBarReplay(() => currentWidget, { host, toggleButton: toggleBtn });
  t.after(() => controller.destroy());

  const panel = host.querySelector('#bar-replay');
  const form = panel.querySelector('form');
  const playBtn = panel.querySelector('.br-play');
  const speedSel = panel.querySelector('select');
  const symbolEl = panel.querySelector('.br-symbol');
  const statusEl = panel.querySelector('.br-status');

  // 1) Open BTCUSDT 1m and start active playback at 8x (125ms).
  controller.open();
  await flush();
  assert.equal(mockState.charts.length, 1);
  assert.equal(mockState.replays.length, 1);
  const chart1 = mockState.charts[0];
  const series1 = chart1.seriesList[0];
  const replay1 = mockState.replays[0];

  speedSel.value = '8';
  playBtn.click();
  assert.equal(replay1.state().playing, true);
  assert.equal(timers.active.size, 1);
  const timer1 = [...timers.active.values()][0];

  await new Promise(resolve => setTimeout(resolve, 160));
  assert.ok(timer1.ticks >= 1, 'replay1 should tick while playing');
  const ticksAtSwitch = timer1.ticks;
  const indexAtSwitch = replay1.state().index;
  assert.ok(series1.getData().every(b => b.open >= 90000));

  // 2) Switch chart widget symbol/interval to kr 005930 5m while replay1 is actively playing.
  currentWidget = {
    exchange: () => 'kr',
    symbol: () => '005930',
    interval: () => '5m',
    chart: { theme: () => 'light' },
    series: primarySeriesB,
  };
  controller.open();
  await flush();

  // Previous replay must be stopped/reset immediately and its chart destroyed/cleared.
  assert.equal(replay1.state().playing, false);
  assert.equal(timers.active.size, 0, 'switching symbol/interval while playing must clear playback timer');
  assert.equal(chart1.destroyed, true);
  assert.deepEqual(series1.getData(), []);
  assert.equal(mockState.charts.length, 2);
  assert.equal(mockState.replays.length, 2);

  const chart2 = mockState.charts[1];
  const series2 = chart2.seriesList[0];
  const replay2 = mockState.replays[1];
  assert.equal(replay2.state().playing, false);
  assert.equal(playBtn.textContent, '재생');
  assert.equal(symbolEl.textContent, '005930 · 국내 주식 · 5m');
  assert.deepEqual(chart2.dataContext, { symbol: '005930', exchange: 'kr', interval: '5m' });
  assert.ok(series2.getData().length > 0);
  assert.ok(series2.getData().every(b => b.open >= 70000 && b.open < 71000), 'new symbol series must only have 005930 bars');

  // Wait beyond another tick interval to confirm old timer never fires or mutates series.
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(timer1.ticks, ticksAtSwitch);
  assert.equal(replay1.state().index, indexAtSwitch);
  assert.deepEqual(series1.getData(), []);

  // 3) In-flight fetch race: switch back to BTCUSDT, start playback, trigger pending reload, then switch to ETHUSDT 15m.
  currentWidget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: primarySeriesA,
  };
  controller.open();
  await flush();
  const replay3 = mockState.replays[2];
  speedSel.value = '8';
  playBtn.click();
  assert.equal(replay3.state().playing, true);
  assert.equal(timers.active.size, 1);

  const pendingReq = { ...deferred(), armed: true, signals: [] };
  deferredBtcFetches = [pendingReq, { ...deferred(), armed: true, signals: [] }];
  form.requestSubmit();
  // load() calls clear() synchronously, stopping replay3 and starting in-flight BTCUSDT requests.
  assert.equal(replay3.state().playing, false);
  assert.equal(timers.active.size, 0);
  assert.ok(pendingReq.signals.length >= 1);
  assert.equal(pendingReq.signals[0].aborted, false);

  // Switch widget to ETHUSDT 15m before BTCUSDT in-flight fetch completes.
  currentWidget = {
    exchange: () => 'crypto',
    symbol: () => 'ETHUSDT',
    interval: () => '15m',
    chart: { theme: () => 'dark' },
    series: primarySeriesC,
  };
  controller.open();
  await flush();

  assert.ok(pendingReq.signals.every(s => s.aborted === true), 'in-flight BTCUSDT signals must abort on switch');
  const chart4 = mockState.charts[3];
  const series4 = chart4.seriesList[0];
  const replayCountBeforeStale = mockState.replays.length;
  const ethSnapshot = series4.getData();
  assert.ok(ethSnapshot.length > 0);
  assert.ok(ethSnapshot.every(b => b.open >= 3000 && b.open < 4000));
  assert.equal(symbolEl.textContent, 'ETHUSDT · Binance USDⓈ-M · 15m');

  // Resolve stale BTCUSDT fetch late (both resolution and rejection paths): must NOT apply stale bars or overwrite status.
  pendingReq.resolve({ bars: btcBars });
  deferredBtcFetches[1]?.reject(new Error('stale BTC error'));
  await flush();

  assert.equal(mockState.replays.length, replayCountBeforeStale, 'stale bars must not instantiate a ReplayController');
  assert.deepEqual(series4.getData(), ethSnapshot);
  assert.equal(symbolEl.textContent, 'ETHUSDT · Binance USDⓈ-M · 15m');
  assert.notEqual(statusEl.textContent, 'stale BTC error');

  // 4) Close while playing stops playback cleanly before switching again.
  playBtn.click();
  assert.equal(mockState.replays.at(-1).state().playing, true);
  assert.equal(timers.active.size, 1);
  controller.close();
  assert.equal(timers.active.size, 0);
  assert.equal(chart4.destroyed, true);
  assert.deepEqual(series4.getData(), []);
  assert.equal(primarySeriesA.data.length, 4);
  assert.equal(primarySeriesB.data.length, 4);
  assert.equal(primarySeriesC.data.length, 3);
  assert.equal(failStaleBtc, false);
});

test('2b. mountBarReplay uses non-modal inline layout that keeps background #chart-grid accessible', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  // Build workspace shell matching index.html structure: .desk-bar + .chart-stack (#chart-grid + #bar-replay-host) + #right-dock.
  const deskBar = doc.createElement('header');
  deskBar.className = 'desk-bar';
  const toggleBtn = doc.createElement('button');
  toggleBtn.id = 'bar-replay-open';
  toggleBtn.setAttribute('aria-expanded', 'false');
  deskBar.append(toggleBtn);

  const main = doc.createElement('main');
  main.className = 'workspace';
  const chartStack = doc.createElement('div');
  chartStack.className = 'chart-stack';

  const chartGrid = doc.createElement('div');
  chartGrid.id = 'chart-grid';
  chartGrid.setAttribute('aria-label', '차트 작업공간');
  const gridSymbolBtn = doc.createElement('button');
  gridSymbolBtn.id = 'grid-symbol-btn';
  let gridClicks = 0;
  gridSymbolBtn.onclick = () => {
    gridClicks += 1;
  };
  const gridSearchInput = doc.createElement('input');
  gridSearchInput.setAttribute('type', 'search');
  const gridIntervalSelect = doc.createElement('select');
  chartGrid.append(gridSymbolBtn, gridSearchInput, gridIntervalSelect);

  const replayHost = doc.createElement('div');
  replayHost.id = 'bar-replay-host';
  replayHost.hidden = true;

  const rightDock = doc.createElement('aside');
  rightDock.id = 'right-dock';
  const codeTextarea = doc.createElement('textarea');
  codeTextarea.id = 'code';
  rightDock.append(codeTextarea);

  chartStack.append(chartGrid, replayHost);
  main.append(chartStack, rightDock);
  doc.body.append(deskBar, main);

  const nowSec = Math.floor(Date.now() / 1000);
  const baseTime = Math.floor((nowSec - 7200) / 60) * 60;
  const bars = makeBars(baseTime - 60, 5, 60, 200);
  stubDeskClient(t, {
    getBars: async params => ({ bars: bars.filter(b => b.time >= params.from && b.time <= params.to) }),
  });

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => 'dark' },
    series: { getData: () => bars.slice(1) },
  };

  const controller = mountBarReplay(() => widget, { host: replayHost, toggleButton: toggleBtn });
  t.after(() => controller.destroy());

  const panel = replayHost.querySelector('#bar-replay');
  assert.ok(panel);
  assert.equal(panel.parentNode, replayHost);
  assert.equal(chartGrid.parentNode, chartStack);
  assert.equal(panel.tagName, 'SECTION');
  assert.equal(panel.getAttribute('role'), null);
  assert.equal(panel.getAttribute('aria-modal'), null);
  assert.equal(toggleBtn.hasAttribute('aria-haspopup'), false);
  assert.equal(toggleBtn.getAttribute('aria-controls'), 'bar-replay');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  // Open replay via toggle button.
  toggleBtn.focus();
  toggleBtn.click();
  await flush();

  assert.equal(controller.isOpen(), true);
  assert.equal(replayHost.hidden, false);
  assert.equal(panel.hidden, false);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, panel);

  // Background #chart-grid must remain non-inert, visible, enabled, and outside #bar-replay.
  assert.equal(chartGrid.hidden, false);
  assert.equal(chartGrid.hasAttribute('inert'), false);
  assert.equal(chartGrid.getAttribute('aria-hidden'), null);
  assert.equal(panel.contains(chartGrid), false);
  assert.equal(gridSymbolBtn.disabled, false);

  // Background #chart-grid button can receive focus and click interactions while replay is open.
  gridSymbolBtn.focus();
  assert.equal(doc.activeElement, gridSymbolBtn);
  gridSymbolBtn.click();
  assert.equal(gridClicks, 1);
  assert.equal(controller.isOpen(), true, 'clicking #chart-grid must stay possible without closing or blocking');

  // Background #chart-grid text inputs/selects and #code textarea stay editable and keep Escape local.
  for (const bgInput of [gridSearchInput, gridIntervalSelect, codeTextarea]) {
    bgInput.focus();
    assert.equal(doc.activeElement, bgInput);
    const notPrevented = bgInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(notPrevented, true);
    assert.equal(controller.isOpen(), true);
  }

  // Non-text Escape on #chart-grid button closes replay and restores focus to toggleBtn.
  gridSymbolBtn.focus();
  gridSymbolBtn.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(controller.isOpen(), false);
  assert.equal(panel.hidden, true);
  assert.equal(replayHost.hidden, true);
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, toggleBtn);
});
