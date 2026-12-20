import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const pinetsUrl = pathToFileURL(resolve('node_modules/pinets/dist/pinets.min.browser.es.js')).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { url: pinetsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createPineRenderer } = await import('../src/pine-renderer.js');
const { createPineInputsController } = await import('../src/pine-inputs.js');

const SAMPLE_BARS = Array.from({ length: 60 }, (_, i) => ({
  time: 1700000000 + i * 300,
  open: 100 + i * 0.5,
  high: 102 + i * 0.5,
  low: 99 + i * 0.5,
  close: 101 + i * 0.5,
  volume: 120 + i,
}));

const replies = [];
const mockSelf = {
  postMessage(msg) { replies.push(msg); },
  onmessage: null,
};
Object.defineProperty(globalThis, 'self', { value: mockSelf, configurable: true, writable: true });
await import('../src/study-worker.js');

async function runWorker(code) {
  const before = replies.length;
  await mockSelf.onmessage({
    data: { code, language: 'pine', bars: SAMPLE_BARS, symbol: 'BTCUSDT', interval: '5m', market: 'binance' },
  });
  return replies.length > before ? replies[replies.length - 1] : null;
}

test('E5-1: study-worker reports Korean errors with line numbers for trailing comma, unexpected char, unterminated string, redeclaration, and empty plots', async () => {
  const trailing = await runWorker('//@version=6\nindicator("t")\nplot(ta.ema(close, ))');
  assert.ok(trailing?.error && /[가-힣]/.test(trailing.error), `expected Korean error, got: ${trailing?.error}`);
  assert.equal(trailing.line, 3);

  const badChar = await runWorker('//@version=6\nindicator("t")\nx = close @ 2\nplot(x)');
  assert.ok(badChar?.error && /[가-힣]/.test(badChar.error), `expected Korean error, got: ${badChar?.error}`);
  assert.equal(badChar.line, 3);
  assert.doesNotMatch(badChar.error, /Unexpected character/);

  const unterm = await runWorker('//@version=6\nindicator("t)\nplot(close)');
  assert.ok(unterm?.error && /[가-힣]/.test(unterm.error), `expected Korean error, got: ${unterm?.error}`);
  assert.equal(unterm.line, 2);
  assert.doesNotMatch(unterm.error, /Unterminated string/);

  const redecl = await runWorker('//@version=6\nindicator("t")\nx = 1\nx = 2\nplot(x)');
  assert.ok(redecl?.error && /[가-힣]/.test(redecl.error), `expected Korean error, got: ${redecl?.error}`);
  assert.ok(Number.isFinite(redecl.line) && redecl.line >= 1);
  assert.doesNotMatch(redecl.error, /has already been declared/);

  const empty = await runWorker('//@version=6\nindicator("t")');
  assert.ok(empty?.error && /[가-힣]/.test(empty.error), `expected Korean error, got: ${empty?.error}`);
});

test('E5-2: pine-renderer adds bottom-right table clearance and formats internal PineTS names in Korean', () => {
  const primitives = [];
  const mockChart = {
    primaryPaneIndex: () => 0,
    panes: () => [{}],
    primarySeries: () => ({ setData() {}, createMarkers: () => ({ setMarkers() {} }) }),
    primaryBars: () => SAMPLE_BARS,
    addSeries: () => ({ setData() {}, applyOptions() {}, remove() {}, createMarkers: () => ({ setMarkers() {} }) }),
    addPriceLine: () => ({}),
    addPrimitive(prim, paneIndex) { primitives.push({ prim, paneIndex }); },
    removePrimitive() {},
  };

  const renderer = createPineRenderer(mockChart);
  const res = renderer.render({
    bars: SAMPLE_BARS,
    indicatorMeta: { overlay: true },
    richPlots: [
      { name: 'bgcolor#0', title: 'bgcolor#0', options: { style: 'background', color: '#26a69a' }, points: [{ time: SAMPLE_BARS[0].time, value: true }] },
      { name: 'barcolor#0', title: 'barcolor#0', options: { style: 'barcolor', color: '#ef5350' }, points: [{ time: SAMPLE_BARS[0].time, value: true }] },
      {
        name: '__tables__',
        title: '테이블',
        options: { style: 'table' },
        items: [{ position: 'bottom_right', cells: [[{ text: '고가' }, { text: '95000' }]] }],
        points: [],
      },
    ],
  });

  assert.ok(res.names.includes('배경색'), `expected 배경색 in ${JSON.stringify(res.names)}`);
  assert.ok(res.names.includes('캔들색'), `expected 캔들색 in ${JSON.stringify(res.names)}`);
  const tbl = primitives.find(p => typeof p.prim?.setRows === 'function');
  assert.ok(tbl, 'expected ChartTable primitive');
  assert.ok(tbl.prim.options().margin >= 40, `expected bottom-right margin >= 40, got ${tbl.prim.options().margin}`);
});

test('E5-3: pine-inputs setWarnings works with HTMLCollection-like children (no .find method) and clamps live string input', () => {
  function makeEl(tag) {
    const _children = [];
    const _listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      value: '',
      textContent: '',
      attrs: new Map(),
      parentNode: null,
      get children() {
        const col = { length: _children.length, [Symbol.iterator]: () => _children[Symbol.iterator]() };
        _children.forEach((c, i) => { col[i] = c; });
        return col;
      },
      appendChild(child) { child.parentNode = el; _children.push(child); return child; },
      removeChild(child) { const idx = _children.indexOf(child); if (idx >= 0) _children.splice(idx, 1); child.parentNode = null; },
      replaceChildren() { _children.length = 0; },
      setAttribute(k, v) { el.attrs.set(k, v); },
      getAttribute(k) { return el.attrs.has(k) ? el.attrs.get(k) : null; },
      addEventListener(ev, fn) { _listeners.set(ev, fn); },
      removeEventListener(ev) { _listeners.delete(ev); },
      dispatch(ev) { _listeners.get(ev)?.(); },
    };
    return el;
  }

  const head = makeEl('head');
  const container = makeEl('div');
  const doc = { head, createElement: makeEl, querySelector: () => null };
  container.ownerDocument = doc;

  let latest = null;
  const ctrl = createPineInputsController({ container, onChange: v => { latest = v; } });
  ctrl.setInputsMeta([{ type: 'string', title: '메모', defval: '초기값' }]);
  ctrl.setWarnings([{ line: 3, message: '테스트 경고' }]);

  const form = Array.from(container.children).find(c => c.className === 'pine-inputs-form');
  assert.ok(form, 'form should exist');
  const warnBox = Array.from(form.children).find(c => c.className === 'pine-inputs-warnings');
  assert.ok(warnBox, 'warnings box should be appended inside .pine-inputs-form even with HTMLCollection');

  const field = Array.from(form.children).find(c => c.className === 'pine-inputs-field');
  const input = Array.from(field.children).find(c => c.tagName === 'INPUT');
  input.value = 'A'.repeat(12000);
  input.dispatch('input');
  assert.equal(latest['메모'].length, 10000);
});
