import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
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
globalThis.__v13BarReplayMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-v13-bar-replay' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-v13-bar-replay') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { ReplayController as RealReplayController, isReplaying } from ${JSON.stringify(openAlgoChartsUrl)};
          const state = globalThis.__v13BarReplayMocks;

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
              isReplayingNow() { return isReplaying(this); },
              seriesList,
            };
            state.charts.push(chart);
            return chart;
          }

          export class ReplayController extends RealReplayController {
            constructor(chart, options) {
              super(chart, options);
              this.playCalls = [];
              this.pauseCalls = 0;
              this.stopCalls = 0;
              state.replays.push(this);
            }
            play(opts) {
              this.playCalls.push(opts);
              return super.play(opts);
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
  }

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles ?? true;
      this.cancelable = init.cancelable ?? true;
      this.defaultPrevented = false;
      this.target = init.target ?? null;
      this.key = init.key ?? '';
      this.altKey = Boolean(init.altKey);
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.shiftKey = Boolean(init.shiftKey);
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
      this.dataset = {};
      this.style = {};
      this.hidden = false;
      this.tabIndex = 0;
      this.disabled = false;
      this.value = '';
      this.max = '';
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
      this.attributes.set(key, val);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) {
      const key = String(name);
      if (key === 'hidden') this.hidden = false;
      else if (key === 'disabled') this.disabled = false;
      this.attributes.delete(key);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const ch of [...this.children]) ch.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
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
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      for (const ch of this.children) {
        if (ch.nodeType !== 1) continue;
        if (matchesSimpleSelector(ch, selector)) return ch;
        const found = ch.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    focus() { this.ownerDocument.activeElement = this; }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this._listeners.get(type)?.delete(fn); }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      let cur = this;
      while (cur) {
        const prop = cur['on' + event.type];
        if (typeof prop === 'function') prop.call(cur, event);
        for (const fn of [...(cur._listeners?.get(event.type) ?? [])]) fn.call(cur, event);
        if (!event.bubbles) break;
        cur = cur.parentNode;
      }
      if (event.bubbles) {
        for (const fn of [...(docListeners.get(event.type) ?? [])]) fn.call(this.ownerDocument, event);
      }
      return !event.defaultPrevented;
    }
    requestSubmit() { this.dispatchEvent(new FakeEvent('submit', { bubbles: true, cancelable: true })); }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(new FakeEvent('click', { bubbles: true, cancelable: true }));
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) { return new FakeNode(tag, doc, 1); },
    createTextNode(text) {
      const n = new FakeNode('#text', doc, 3);
      n._text = String(text ?? '');
      return n;
    },
    getElementById(id) { return byId.get(id) ?? null; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) fn.call(doc, event);
      return !event.defaultPrevented;
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  return { doc, FakeEvent };
}

function makeBars(startSec, count, stepSec = 60, basePrice = 100) {
  return Array.from({ length: count }, (_, i) => ({
    time: startSec + i * stepSec,
    open: basePrice + i,
    high: basePrice + i + 2,
    low: basePrice + i - 1,
    close: basePrice + i + 1,
    volume: 10 + i,
  }));
}

function toKstInput(seconds) {
  return new Date((seconds + 9 * 3600) * 1000).toISOString().slice(0, 16);
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => queueMicrotask(resolve));
  }
}

test('V13-1: no future data leakage when provider returns overlapping/post-cutoff/live/unsorted bars', async t => {
  const { doc } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevEvent = globalThis.Event;
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.Event = prevEvent;
  });

  const origGetBars = deskClient.getBars;
  t.after(() => { deskClient.getBars = origGetBars; });

  const nowSec = Math.floor(Date.now() / 1000);
  const live = Math.floor(nowSec / 60) * 60;
  const cutoff = live - 300; // 5 completed 1m bars before live: live-300, -240, -180, -120, -60
  const preBars = makeBars(cutoff - 180, 3, 60, 100); // cutoff-180, cutoff-120, cutoff-60
  const postBars = makeBars(cutoff, 5, 60, 200);      // cutoff .. live-60
  const liveBar = { time: live, open: 999, high: 1005, low: 995, close: 1002, volume: 999 };
  const futureBar = { time: live + 60, open: 1100, high: 1110, low: 1090, close: 1105, volume: 888 };

  // Dirty provider: returns overlapping cutoff bar in "before", pre-cutoff bar in "after",
  // duplicate timestamps, unsorted order, AND forming live/future bars!
  deskClient.getBars = async params => {
    if (params.to < cutoff) {
      return { bars: [preBars[1], preBars[0], preBars[2], postBars[0], liveBar] };
    }
    return { bars: [preBars[2], postBars[2], postBars[0], postBars[1], postBars[0], postBars[3], postBars[4], liveBar, futureBar] };
  };

  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => ({ background: '#131722' }) },
    series: { getData: () => [postBars[0]] },
  };

  const ctrl = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  t.after(() => ctrl.destroy());

  ctrl.open();
  await flushMicrotasks();

  const replay = mockState.replays.at(-1);
  assert.ok(replay, 'ReplayController should initialize without throwing on overlapping/dirty provider bars');
  const replayChart = mockState.charts.at(-1);
  const series = replayChart.seriesList[0];

  // Initial state at cutoff: ONLY preBars (endOf <= cutoff) are visible; NO bar >= cutoff!
  assert.equal(replayChart.isReplayingNow(), true);
  assert.deepEqual(series.getData().map(b => b.time), preBars.map(b => b.time));
  assert.ok(series.getData().every(b => b.time + 60 <= cutoff), 'Initial frame must not leak any post-cutoff bar');

  // Step through every bar and verify NO live/future bar ever appears and timeline is strictly ordered
  const stepBtn = host.querySelector('.br-step');
  let safety = 0;
  while (!stepBtn.disabled && safety < 20) {
    stepBtn.click();
    safety += 1;
    const shown = series.getData();
    for (let i = 0; i < shown.length; i++) {
      assert.ok(shown[i].time + 60 <= live, `Bar at ${shown[i].time} must be closed before live (${live})`);
      assert.notEqual(shown[i].open, 999, 'Live forming bar must never leak into replay');
      assert.notEqual(shown[i].open, 1100, 'Future bar must never leak into replay');
      if (i > 0) assert.ok(shown[i].time > shown[i - 1].time, 'Shown bars must be strictly ordered');
    }
  }
  assert.equal(safety, 5, 'Should step through all 5 completed post-cutoff bars');
  assert.equal(series.getData().at(-1).time, live - 60);
});

test('V13-2: clear() resets stale nextCutoff and concurrent load() preserves loading button state', async t => {
  const { doc } = createFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = prevDoc; });

  const origGetBars = deskClient.getBars;
  t.after(() => { deskClient.getBars = origGetBars; });

  const nowSec = Math.floor(Date.now() / 1000);
  const live = Math.floor(nowSec / 60) * 60;
  const cutoff1 = live - 3600;
  const cutoff2 = live - 1800;
  const bars1 = makeBars(cutoff1, 2, 60, 100);
  const bars2 = makeBars(cutoff2, 2, 60, 300);

  let phase = 1;
  const resolveSecondList = [];
  let firstAborted = false;

  deskClient.getBars = async (params, opts) => {
    if (phase === 1) {
      return { bars: bars1.filter(b => b.time >= params.from && b.time <= params.to) };
    }
    if (phase === 2) {
      // First in-flight request that will be aborted by second request
      return new Promise((resolve, reject) => {
        opts?.signal?.addEventListener('abort', () => {
          firstAborted = true;
          reject(new Error('aborted'));
        });
      });
    }
    if (phase === 3) {
      // Second in-flight request stays pending until manually resolved
      return new Promise(resolve => {
        resolveSecondList.push(() => resolve({ bars: bars2.filter(b => b.time >= params.from && b.time <= params.to) }));
      });
    }
    return { bars: [] };
  };

  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => ({ background: '#131722' }) },
    series: { getData: () => [bars1[0]] },
  };

  const ctrl = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  t.after(() => ctrl.destroy());

  ctrl.open();
  await flushMicrotasks();

  const panel = host.querySelector('#bar-replay');
  const form = panel.querySelector('form');
  const dateInput = panel.querySelector('input');
  const loadBtn = panel.querySelector('.br-load');
  const moreBtn = panel.querySelector('.br-more');
  const stepBtn = panel.querySelector('.br-step');

  // Reach end so nextCutoff is populated and moreBtn is shown
  stepBtn.click();
  stepBtn.click();
  assert.equal(moreBtn.hidden, false);

  // Start slow load (phase 2), then immediately supersede with another load (phase 3)
  phase = 2;
  dateInput.value = toKstInput(cutoff1);
  form.requestSubmit();
  assert.equal(loadBtn.disabled, true);
  assert.equal(loadBtn.getAttribute('aria-busy'), 'true');

  phase = 3;
  dateInput.value = toKstInput(cutoff2);
  form.requestSubmit();
  await flushMicrotasks();

  // First request was aborted, but second request is STILL in flight: loadBtn must stay disabled & busy!
  assert.equal(firstAborted, true);
  assert.equal(loadBtn.disabled, true, 'Aborted older load() must not re-enable loadBtn while newer load() is in flight');
  assert.equal(loadBtn.getAttribute('aria-busy'), 'true');

  // Resolve second request
  for (const fn of resolveSecondList.splice(0)) fn();
  await flushMicrotasks();
  assert.equal(loadBtn.disabled, false);
  assert.equal(loadBtn.getAttribute('aria-busy'), 'false');

  // Now fail a load and verify moreBtn stays hidden and clicking it does NOT reload stale nextCutoff
  phase = 4;
  let callsAfterFail = 0;
  deskClient.getBars = async () => { callsAfterFail += 1; return { bars: [] }; };
  dateInput.value = toKstInput(cutoff2);
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(moreBtn.hidden, true);
  const prevCalls = callsAfterFail;
  moreBtn.onclick?.();
  await flushMicrotasks();
  assert.equal(callsAfterFail, prevCalls, 'Stale nextCutoff must be cleared by clear()');
});

test('V13-3: open() falls back cleanly when main chart only has live forming bar, and invalid date shows error', async t => {
  const { doc } = createFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = prevDoc; });

  const origGetBars = deskClient.getBars;
  t.after(() => { deskClient.getBars = origGetBars; });

  const nowSec = Math.floor(Date.now() / 1000);
  const live = Math.floor(nowSec / 60) * 60;
  const fallbackStart = live - 20 * 60;
  const historicalBars = makeBars(fallbackStart, 5, 60, 500);

  deskClient.getBars = async params => ({
    bars: historicalBars.filter(b => b.time >= params.from && b.time <= params.to),
  });

  mockState.charts.length = 0;
  mockState.replays.length = 0;

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  // Main chart only has the live forming bar (time === live)
  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => ({ background: '#131722' }) },
    series: { getData: () => [{ time: live, open: 500, high: 505, low: 498, close: 502 }] },
  };

  const ctrl = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  t.after(() => ctrl.destroy());

  ctrl.open();
  await flushMicrotasks();

  const statusEl = host.querySelector('.br-status');
  const playBtn = host.querySelector('.br-play');
  assert.equal(playBtn.disabled, false, 'open() should fall back before live instead of failing on single live bar');
  assert.notEqual(statusEl.dataset.kind, 'error');

  // Invalid date input displays an error instead of silently doing nothing
  const form = host.querySelector('form');
  const dateInput = host.querySelector('input');
  dateInput.value = 'invalid-date';
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(statusEl.dataset.kind, 'error');
  assert.match(statusEl.textContent, /유효한 시작 시각/);
});

test('V13-4: replay isolates main chart indicators, footprint, TPO, and alerts, and main.js guards replay keys', async t => {
  const { doc } = createFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = prevDoc; });

  const origGetBars = deskClient.getBars;
  t.after(() => { deskClient.getBars = origGetBars; });

  const nowSec = Math.floor(Date.now() / 1000);
  const live = Math.floor(nowSec / 60) * 60;
  const cutoff = live - 600;
  const mainBars = makeBars(cutoff - 300, 12, 60, 100);
  const replayBars = makeBars(cutoff, 4, 60, 150);

  deskClient.getBars = async params => ({
    bars: replayBars.filter(b => b.time >= params.from && b.time <= params.to),
  });

  mockState.charts.length = 0;
  mockState.replays.length = 0;

  let mainSetDataCalls = 0;
  let mainAlertFires = 0;
  const mainIndicators = [{ id: 'ema-20', visible: true }];
  const mainFootprintState = { active: true, rows: 2 };
  const mainTpoState = { active: true, sessionMode: 'utc' };

  const primaryWidget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: {
      theme: () => ({ background: '#131722' }),
      indicators: () => mainIndicators,
      on: () => () => {},
      emit: (ev) => { if (String(ev).includes('alert')) mainAlertFires += 1; },
    },
    series: {
      getData: () => [...mainBars],
      setData: () => { mainSetDataCalls += 1; },
    },
    footprint: mainFootprintState,
    tpo: mainTpoState,
  };

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  const ctrl = mountBarReplay(() => primaryWidget, { host, toggleButton: toggleBtn });
  t.after(() => ctrl.destroy());

  ctrl.open();
  await flushMicrotasks();

  const playBtn = host.querySelector('.br-play');
  const stepBtn = host.querySelector('.br-step');
  const speedSel = host.querySelector('select');

  // Play, change speed while playing, pause via step, then close
  playBtn.click();
  speedSel.value = '4';
  speedSel.onchange?.();
  stepBtn.click();
  assert.equal(playBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(playBtn.textContent, '재생');
  ctrl.close();

  // Main chart series, indicators, footprint, TPO, and alerts were completely unaffected
  assert.equal(mainSetDataCalls, 0, 'Replay must not mutate primary chart series');
  assert.equal(mainAlertFires, 0, 'Replay must not fire primary chart alerts');
  assert.equal(mainIndicators.length, 1);
  assert.equal(mainFootprintState.active, true);
  assert.equal(mainTpoState.active, true);

  // Verify src/main.js capture-phase keydown handler guards #bar-replay keys from shortcutManager
  const mainSrc = readFileSync(path.resolve(repoRoot, 'src/main.js'), 'utf8');
  assert.match(mainSrc, /function isBarReplayKey\(/, 'src/main.js should guard #bar-replay keys from global shortcutManager');
  assert.match(mainSrc, /if \(!anyModalOpen && isBarReplayKey\(event\)\) return;/);
});
