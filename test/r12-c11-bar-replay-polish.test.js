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

const mockState = { charts: [], replays: [] };
globalThis.__r12c11BarReplayMocks = mockState;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts' && context.parentURL?.endsWith('/src/bar-replay.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-r12-c11' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-r12-c11') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          import { ReplayController as RealReplayController } from ${JSON.stringify(openAlgoChartsUrl)};
          const state = globalThis.__r12c11BarReplayMocks;

          export function createChart(container, options = {}) {
            const listeners = new Map();
            const seriesList = [];
            const chart = {
              container,
              options,
              dataContext: null,
              destroyed: false,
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
                  setData(next) { this.data = Array.isArray(next) ? [...next] : []; },
                  getData() { return [...this.data]; },
                };
                seriesList.push(s);
                return s;
              },
              setDataContext(ctx) { this.dataContext = ctx; },
              resetScale() {},
              destroy() { this.destroyed = true; this.emit('destroy'); },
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
    }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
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
      this.title = '';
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
      else if (key === 'title') this.title = val;
      this.attributes.set(key, val);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    removeAttribute(name) {
      if (name === 'hidden') this.hidden = false;
      else if (name === 'disabled') this.disabled = false;
      this.attributes.delete(name);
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
      if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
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
      while (cur) { if (cur === this) return true; cur = cur.parentNode; }
      return false;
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
  }));
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => queueMicrotask(resolve));
  }
}

test('R12-c11: Korean error formatting, disabled-reason tooltips, and latest-bar end guidance', async t => {
  const { doc } = createFakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = prevDoc; });

  const origGetBars = deskClient.getBars;
  t.after(() => { deskClient.getBars = origGetBars; });

  const nowSec = Math.floor(Date.now() / 1000);
  const live = Math.floor(nowSec / 60) * 60;
  const cutoff = live - 120; // 2 completed bars right up to live -> nextCutoff will be null
  const bars = makeBars(cutoff, 2, 60, 200);

  let mode = 'network-error';
  deskClient.getBars = async params => {
    if (mode === 'network-error') throw new Error('ECONNREFUSED 127.0.0.1:4123\n    at TCPConnectWrap');
    return { bars: bars.filter(b => b.time >= params.from && b.time <= params.to) };
  };

  const host = doc.createElement('div');
  const toggleBtn = doc.createElement('button');
  doc.body.append(host, toggleBtn);

  const widget = {
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: { theme: () => ({ background: '#131722' }) },
    series: { getData: () => [bars[0]] },
  };

  const ctrl = mountBarReplay(() => widget, { host, toggleButton: toggleBtn });
  t.after(() => ctrl.destroy());

  const panel = host.querySelector('#bar-replay');
  const form = panel.querySelector('form');
  const dateInput = panel.querySelector('input');
  const loadBtn = panel.querySelector('.br-load');
  const playBtn = panel.querySelector('.br-play');
  const stepBtn = panel.querySelector('.br-step');
  const speedSel = panel.querySelector('select');
  const moreBtn = panel.querySelector('.br-more');
  const symbolEl = panel.querySelector('.br-symbol');
  const statusEl = panel.querySelector('.br-status');
  const shortcutHint = panel.querySelector('.br-shortcut-hint');

  // Initial tooltips and shortcut hint present
  assert.ok(dateInput.title.includes('시작'));
  assert.ok(loadBtn.title.includes('불러오기'));
  assert.ok(speedSel.title.includes('배속'));
  assert.ok(playBtn.title.includes('먼저 불러오면'));
  assert.ok(stepBtn.title.includes('먼저 불러오면'));
  assert.ok(shortcutHint && shortcutHint.textContent.includes('Esc 종료'));

  // Raw network error is normalized to user-friendly Korean with next action
  ctrl.open();
  await flushMicrotasks();
  assert.equal(statusEl.dataset.kind, 'error');
  assert.doesNotMatch(statusEl.textContent, /ECONNREFUSED|TCPConnectWrap/);
  assert.match(statusEl.textContent, /네트워크|연결/);
  assert.equal(symbolEl.title, symbolEl.textContent);
  assert.equal(playBtn.disabled, true);
  assert.match(playBtn.title, /먼저 불러오면/);

  // Load up to latest completed bar (nextCutoff === null)
  mode = 'ok';
  form.requestSubmit();
  await flushMicrotasks();
  assert.equal(playBtn.disabled, false);
  assert.equal(playBtn.title, '재생 (Space)');
  assert.equal(stepBtn.title, '다음 봉으로 이동 (→)');

  // Playing switches play button tooltip to pause
  playBtn.click();
  assert.equal(playBtn.title, '일시정지 (Space)');

  // Stepping to the latest completed bar disables transport with clear reason & exit guidance
  stepBtn.click();
  stepBtn.click();
  assert.equal(playBtn.disabled, true);
  assert.equal(stepBtn.disabled, true);
  assert.equal(moreBtn.hidden, true);
  assert.match(playBtn.title, /최신 완성 봉/);
  assert.match(stepBtn.title, /최신 완성 봉/);
  assert.match(statusEl.textContent, /조회 구간 끝.*Esc/);
});

test('R12-c11: bar-replay CSS enforces 28px controls, light theme parity, narrow-width wrapping, and LF endings', () => {
  const js = readFileSync(path.resolve(repoRoot, 'src/bar-replay.js'), 'utf8');
  const css = readFileSync(path.resolve(repoRoot, 'src/bar-replay.css'), 'utf8');

  assert.equal(js.includes('\r\n'), false, 'src/bar-replay.js must use LF line endings');
  assert.equal(css.includes('\r\n'), false, 'src/bar-replay.css must use LF line endings');

  assert.match(css, /height:\s*28px/, 'controls should use 28px height');
  assert.doesNotMatch(css, /height:\s*2[46]px/, 'legacy 24px/26px control heights should be upgraded');
  assert.match(css, /box-sizing:\s*border-box/);
  assert.match(css, /text-overflow:\s*ellipsis/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /:root\[data-tv-theme="light"\]/);
  assert.match(css, /color-scheme:\s*light/);
  assert.match(css, /var\(--ui-warn-text/);
  assert.match(css, /var\(--ui-bad-text/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /button:disabled/);
  assert.match(css, /@media \(max-width:\s*960px\)/);
});
