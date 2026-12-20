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
globalThis.__barReplayRegressionMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-bar-replay-regression' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-bar-replay-regression') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { ReplayController as RealReplayController } from ${JSON.stringify(openAlgoChartsUrl)};
          const state = globalThis.__barReplayRegressionMocks;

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
              this.pauseCalls = 0;
              this.stopCalls = 0;
              state.replays.push(this);
            }
            pause() {
              this.pauseCalls += 1;
              return super.pause();
            }
            stop() {
              this.stopCalls += 1;
              return super.stop();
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
    } else {
      return false;
    }
  }
  return true;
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
    constructor() { this._set = new Set(); }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    contains(token) { return this._set.has(token); }
    toString() { return [...this._set].join(' '); }
  }

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles ?? true;
      this.cancelable = init.cancelable ?? true;
      this.defaultPrevented = false;
      this.target = init.target ?? null;
      this.key = init.key ?? '';
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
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
      this._text = '';
      this._listeners = new Map();
    }
    get id() { return this.getAttribute('id') ?? ''; }
    set id(val) { this.setAttribute('id', String(val)); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.nodeType === 3 || this.children.length === 0) return this._text;
      return this.children.map(ch => ch.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this._text = val == null ? '' : String(val);
    }
    set innerHTML(html) {
      this.replaceChildren();
      this._text = '';
      parseHtmlInto(this, String(html || ''), this.ownerDocument);
    }
    _syncDefaultValue() {
      const opt = this.querySelector('option');
      if (opt && !this.value) this.value = opt.getAttribute('value') ?? opt.textContent;
    }
    setAttribute(name, value) {
      const key = String(name);
      const val = String(value);
      if (key === 'id') byId.set(val, this);
      else if (key === 'class') this.classList._sync(val);
      else if (key === 'hidden') this.hidden = true;
      else if (key === 'disabled') this.disabled = true;
      else if (key === 'value') this.value = val;
      else if (key === 'type') this.type = val;
      this.attributes.set(key, val);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) {
      if (name === 'hidden') this.hidden = false;
      else if (name === 'disabled') this.disabled = false;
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
    querySelector(selector) {
      for (const child of this.children) {
        if (child.nodeType !== 1) continue;
        if (matchesSimpleSelector(child, selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new FakeEvent('click', { target: this }));
    }
    requestSubmit() {
      this.dispatchEvent(new FakeEvent('submit', { target: this }));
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
      const propHandler = this[`on${event.type}`];
      if (typeof propHandler === 'function') propHandler.call(this, event);
      for (const fn of [...(this._listeners.get(event.type) ?? [])]) {
        fn.call(this, event);
      }
    }
    dispatchEvent(eventOrInit) {
      const event = eventOrInit instanceof FakeEvent ? eventOrInit : new FakeEvent(eventOrInit.type, eventOrInit);
      if (!event.target) event.target = this;
      let cur = this;
      while (cur) {
        cur._invokeHandlers(event);
        if (!event.bubbles) break;
        cur = cur.parentNode;
      }
      if (event.bubbles) this.ownerDocument._invokeHandlers(event);
      return !event.defaultPrevented;
    }
  }

  const doc = {
    body: null,
    documentElement: null,
    activeElement: null,
    createElement(tagName) { return new FakeNode(tagName, doc, 1); },
    createTextNode(text) {
      const node = new FakeNode('#TEXT', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    getElementById(id) { return byId.get(String(id)) ?? null; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    listenerCount(type) { return docListeners.get(type)?.size ?? 0; },
    _invokeHandlers(event) {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) fn.call(doc, event);
    },
    dispatchEvent(eventOrInit) {
      const event = eventOrInit instanceof FakeEvent ? eventOrInit : new FakeEvent(eventOrInit.type, eventOrInit);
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
  const hasPrevDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const prevDoc = globalThis.document;
  const hasPrevEvent = Object.prototype.hasOwnProperty.call(globalThis, 'Event');
  const prevEvent = globalThis.Event;
  globalThis.document = doc;
  globalThis.Event = FakeEvent;
  t.after(() => {
    if (hasPrevDoc) globalThis.document = prevDoc;
    else delete globalThis.document;
    if (hasPrevEvent) globalThis.Event = prevEvent;
    else delete globalThis.Event;
  });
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
  let seq = 0;

  globalThis.setInterval = (fn, ms, ...args) => {
    const id = ++seq;
    const handle = realSetInterval(() => fn(...args), ms);
    active.set(handle, { id, ms });
    return handle;
  };
  globalThis.clearInterval = handle => {
    active.delete(handle);
    return realClearInterval(handle);
  };

  t.after(() => {
    for (const handle of [...active.keys()]) realClearInterval(handle);
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  });

  return { active };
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

test('1. destroy() removes keydown listener from captured doc even when globalThis.document is deleted or undefined', async t => {
  const env = createFakeDom();
  installGlobals(t, env);
  const { doc } = env;
  const timers = trackIntervals(t);
  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffBase = Math.floor((nowSec - 7200) / 60) * 60;
  const allBars = makeBars(cutoffBase - 60, 6, 60, 100);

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

  // 1a. globalThis.document is present at mount time, then deleted before destroy().
  const hostA = doc.createElement('div');
  const toggleBtnA = doc.createElement('button');
  doc.body.append(hostA, toggleBtnA);

  const controllerA = mountBarReplay(() => widget, { host: hostA, toggleButton: toggleBtnA });
  const panelA = hostA.querySelector('#bar-replay');
  assert.equal(doc.listenerCount('keydown'), 1);
  assert.equal(panelA.listenerCount('keydown'), 1);
  assert.equal(toggleBtnA.listenerCount('click'), 1);

  controllerA.open();
  await flushMicrotasks();
  assert.equal(controllerA.isOpen(), true);
  panelA.querySelector('.br-play').click();
  assert.equal(timers.active.size, 1);

  delete globalThis.document;
  assert.equal(typeof globalThis.document, 'undefined');

  assert.doesNotThrow(() => controllerA.destroy());
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(panelA.listenerCount('keydown'), 0);
  assert.equal(toggleBtnA.listenerCount('click'), 0);
  assert.equal(timers.active.size, 0);
  assert.equal(mockState.charts[0].destroyed, true);
  assert.equal(controllerA.isOpen(), false);
  assert.doesNotThrow(() => doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.body }));

  // 1b. globalThis.document is explicitly undefined both when mounted (via host.ownerDocument) and when destroyed.
  globalThis.document = undefined;
  const hostB = doc.createElement('div');
  const toggleBtnB = doc.createElement('button');
  doc.body.append(hostB, toggleBtnB);

  const controllerB = mountBarReplay(() => widget, { host: hostB, toggleButton: toggleBtnB });
  const panelB = hostB.querySelector('#bar-replay');
  assert.equal(doc.listenerCount('keydown'), 1);

  controllerB.open();
  await flushMicrotasks();
  assert.equal(controllerB.isOpen(), true);

  globalThis.document = undefined;
  assert.doesNotThrow(() => controllerB.destroy());
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(panelB.listenerCount('keydown'), 0);
  assert.equal(toggleBtnB.listenerCount('click'), 0);
  assert.equal(mockState.charts[1].destroyed, true);
  assert.equal(controllerB.isOpen(), false);
});

test('2. open()/close()/destroy() pause and destroy chart without replay.stop() index reset, while date.oninput/reload stop cleanly on surviving chart', async t => {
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
  const cutoffBase = Math.floor((nowSec - 7200) / 60) * 60;
  const allBars = makeBars(cutoffBase - 60, 7, 60, 100);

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

  const controller = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  t.after(() => controller.destroy());

  const panel = host.querySelector('#bar-replay');
  const form = panel.querySelector('form');
  const dateInput = panel.querySelector('input');
  const playBtn = panel.querySelector('.br-play');
  const stepBtn = panel.querySelector('.br-step');
  const statusEl = panel.querySelector('.br-status');

  const advanceAndPlay = replay => {
    assert.equal(replay.state().index, 0);
    stepBtn.click();
    stepBtn.click();
    assert.equal(replay.state().index, 2);
    playBtn.click();
    assert.equal(replay.state().playing, true);
    assert.equal(timers.active.size, 1);
  };

  // 2a. close() pauses replay and destroys chart without calling stop() or resetting index back to 0.
  controller.open();
  await flushMicrotasks();
  const chart1 = mockState.charts[0];
  const replay1 = mockState.replays[0];
  advanceAndPlay(replay1);
  const pauseBeforeClose = replay1.pauseCalls;

  controller.close();
  assert.equal(controller.isOpen(), false);
  assert.equal(replay1.pauseCalls, pauseBeforeClose + 1);
  assert.equal(replay1.stopCalls, 0);
  assert.equal(replay1.state().playing, false);
  assert.equal(replay1.state().index, 2);
  assert.equal(timers.active.size, 0);
  assert.equal(chart1.destroyed, true);
  assert.equal(chart1.emittedEvents.some(e => e.event === 'replay:pause'), true);
  assert.equal(chart1.emittedEvents.some(e => e.event === 'replay:stop'), false);

  // 2b. open() while already open pauses previous replay and destroys previous chart without calling stop() or resetting index back to 0.
  controller.open();
  await flushMicrotasks();
  assert.equal(mockState.charts.length, 2);
  const chart2 = mockState.charts[1];
  const replay2 = mockState.replays[1];
  advanceAndPlay(replay2);
  const pauseBeforeOpen = replay2.pauseCalls;

  controller.open();
  assert.equal(replay2.pauseCalls, pauseBeforeOpen + 1);
  assert.equal(replay2.stopCalls, 0);
  assert.equal(replay2.state().playing, false);
  assert.equal(replay2.state().index, 2);
  assert.equal(timers.active.size, 0);
  assert.equal(chart2.destroyed, true);
  assert.equal(chart2.emittedEvents.some(e => e.event === 'replay:pause'), true);
  assert.equal(chart2.emittedEvents.some(e => e.event === 'replay:stop'), false);

  await flushMicrotasks();
  assert.equal(mockState.charts.length, 3);
  const chart3 = mockState.charts[2];
  const replay3 = mockState.replays[2];
  assert.equal(chart3.destroyed, false);
  assert.equal(replay3.state().index, 0);

  // 2c. date.oninput on surviving chart calls replay.stop() cleanly (resets index back to 0) without destroying chart.
  advanceAndPlay(replay3);
  const pauseBeforeInput = replay3.pauseCalls;
  dateInput.value = toKstInput(cutoffBase + 60);
  dateInput.dispatchEvent({ type: 'input', target: dateInput });

  assert.equal(replay3.stopCalls, 1);
  assert.equal(replay3.pauseCalls, pauseBeforeInput);
  assert.equal(replay3.state().playing, false);
  assert.equal(replay3.state().index, 0);
  assert.equal(timers.active.size, 0);
  assert.equal(chart3.destroyed, false);
  assert.equal(chart3.emittedEvents.some(e => e.event === 'replay:stop'), true);
  assert.deepEqual(chart3.seriesList[0].getData(), []);
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(statusEl.textContent, '시작 시각을 선택하고 불러오기를 누르세요.');

  // 2d. Reloading via form submit on surviving chart calls replay.stop() cleanly without destroying chart.
  dateInput.value = toKstInput(cutoffBase);
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(mockState.charts.length, 3);
  assert.equal(mockState.replays.length, 4);
  const replay4 = mockState.replays[3];
  advanceAndPlay(replay4);
  const pauseBeforeReload = replay4.pauseCalls;

  const stopEventsBeforeReload = chart3.emittedEvents.filter(e => e.event === 'replay:stop').length;
  form.requestSubmit();

  assert.equal(replay4.stopCalls, 1);
  assert.equal(replay4.pauseCalls, pauseBeforeReload);
  assert.equal(replay4.state().playing, false);
  assert.equal(replay4.state().index, 0);
  assert.equal(timers.active.size, 0);
  assert.equal(chart3.destroyed, false);
  assert.equal(chart3.emittedEvents.filter(e => e.event === 'replay:stop').length, stopEventsBeforeReload + 1);

  await flushMicrotasks();
  assert.equal(mockState.charts.length, 3);
  assert.equal(mockState.replays.length, 5);
  const replay5 = mockState.replays[4];
  assert.equal(chart3.destroyed, false);
  assert.equal(replay5.state().index, 0);

  // 2e. destroy() pauses active replay and destroys chart without calling stop() or resetting index back to 0.
  advanceAndPlay(replay5);
  const pauseBeforeDestroy = replay5.pauseCalls;
  controller.destroy();

  assert.equal(controller.isOpen(), false);
  assert.equal(replay5.pauseCalls, pauseBeforeDestroy + 1);
  assert.equal(replay5.stopCalls, 0);
  assert.equal(replay5.state().playing, false);
  assert.equal(replay5.state().index, 2);
  assert.equal(timers.active.size, 0);
  assert.equal(chart3.destroyed, true);
  assert.equal(chart3.emittedEvents.some(e => e.event === 'replay:pause'), true);
  assert.equal(chart3.emittedEvents.filter(e => e.event === 'replay:stop').length, stopEventsBeforeReload + 1);
});
