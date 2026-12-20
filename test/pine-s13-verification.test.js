import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ChartTable, IndicatorDrawings } from 'openalgo-charts';
import { createPineRenderer } from '../src/pine-renderer.js';
import { createPineInputsController } from '../src/pine-inputs.js';

const pinetsUrl = pathToFileURL(
  fileURLToPath(new URL('../node_modules/pinets/dist/pinets.min.browser.es.js', import.meta.url))
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { url: pinetsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

async function loadWorkerHandler() {
  const replies = [];
  const prevSelf = globalThis.self;
  const fakeSelf = {
    postMessage(msg) {
      replies.push(msg);
    },
  };
  globalThis.self = fakeSelf;
  const modUrl = new URL('../src/study-worker.js', import.meta.url).href + `?s13=${Date.now()}-${Math.random()}`;
  await import(modUrl);
  const handler = fakeSelf.onmessage;
  globalThis.self = prevSelf;
  return async (payload) => {
    replies.length = 0;
    await handler({ data: payload });
    return replies[replies.length - 1];
  };
}

function makeBars(count = 60) {
  const start = 1700000000;
  return Array.from({ length: count }, (_, i) => {
    const base = 50000 + Math.sin(i * 0.2) * 300;
    return {
      time: start + i * 300,
      open: base,
      high: base + 120,
      low: base - 120,
      close: base + ((i % 2) ? 50 : -40),
      volume: 100 + i,
    };
  });
}

test('S13-1: Pine syntax, undeclared identifier, and infinite loop return Korean errors with line numbers', async () => {
  const runWorker = await loadWorkerHandler();
  const bars = makeBars(40);

  const syntaxReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '5m',
    market: 'crypto',
    bars,
    code: '//@version=6\nindicator("Err")\nx = ta.sma(close, 10\nplot(x)',
  });
  assert.ok(syntaxReply.error);
  assert.match(syntaxReply.error, /[가-힣]/);
  assert.equal(syntaxReply.line, 4);

  const undefReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '5m',
    market: 'crypto',
    bars,
    code: '//@version=6\nindicator("Err")\ny = unknownSymbolName\nplot(y)',
  });
  assert.ok(undefReply.error);
  assert.match(undefReply.error, /선언되지 않은 식별자/);
  assert.equal(undefReply.line, 3);

  const loopReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '5m',
    market: 'crypto',
    bars,
    code: '//@version=6\nindicator("Loop")\ni = 0\nwhile true\n    i := i + 1\nplot(close)',
  });
  assert.ok(loopReply.error);
  assert.match(loopReply.error, /무한 루프|최대 허용 횟수/);
  assert.equal(loopReply.line, 4);
});

test('S13-2: Large code is rejected safely and oversized bar arrays are clamped with Korean warning', async () => {
  const runWorker = await loadWorkerHandler();
  const bars = makeBars(40);

  const hugeCode = '//@version=6\nindicator("Huge")\n' + '// aaaaaaaaaa\n'.repeat(25000) + 'plot(close)';
  const hugeReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '5m',
    market: 'crypto',
    bars,
    code: hugeCode,
  });
  assert.ok(hugeReply.error);
  assert.match(hugeReply.error, /너무 큽니다/);

  const bigBars = makeBars(10500);
  const bigBarsReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '5m',
    market: 'crypto',
    bars: bigBars,
    code: '//@version=6\nindicator("BigBars")\nplot(ta.sma(close, 5), title="SMA5")',
  });
  assert.equal(bigBarsReply.error, undefined);
  assert.ok(Array.isArray(bigBarsReply.warnings) && bigBarsReply.warnings.some(w => w.code === 'bars_clamped'));
  assert.ok(bigBarsReply.plots[0].points.length <= 10000);
});

test('S13-3: pine-renderer avoids top-right live badge overlap and caps oversized markers/drawings', () => {
  const bars = makeBars(30);
  const primitives = [];
  const markerSets = [];
  const mockChart = {
    primaryPaneIndex: () => 0,
    panes: () => [{}],
    addSeries: () => ({ setData() {}, applyOptions() {}, remove() {} }),
    addPrimitive: (prim, paneIndex) => primitives.push({ prim, paneIndex }),
    removePrimitive: () => {},
    dataLayer: { timeToIndex: (t) => bars.findIndex(b => b.time === t) },
  };
  const mockPrimary = {
    createMarkers: () => ({
      setMarkers(m) {
        markerSets.push(m);
      },
    }),
  };

  const renderer = createPineRenderer(mockChart, { primarySeries: mockPrimary });
  const manyLines = Array.from({ length: 1200 }, (_, i) => ({
    x1: 0, y1: 50000 + i, x2: 10, y2: 50000 + i, color: '#ff0000', width: 1,
  }));
  const manyMarkers = Array.from({ length: 2500 }, (_, i) => ({
    time: bars[i % bars.length].time,
    value: true,
  }));

  renderer.render({
    bars,
    indicatorMeta: { overlay: true },
    richPlots: [
      { name: 'Sig', options: { style: 'shape' }, points: manyMarkers },
      { name: '__lines__', options: { style: 'drawing_line' }, items: manyLines, points: [] },
      {
        name: '__tables__',
        options: { style: 'table' },
        items: [{
          position: 'top_right',
          cells: [[{ text: 'Header' }, { text: '', _merged: true, _merge_parent: [0, 0] }]],
          merges: [{ startCol: 0, startRow: 0, endCol: 1, endRow: 0 }],
        }],
        points: [],
      },
    ],
  });

  assert.equal(markerSets[0].length, 2000);
  const drawEntry = primitives.find(p => p.prim instanceof IndicatorDrawings);
  assert.ok(drawEntry);
  const tblEntry = primitives.find(p => p.prim instanceof ChartTable);
  assert.ok(tblEntry);
  assert.equal(tblEntry.prim.options().margin, 36);
});

test('S13-4: pine-inputs supports named colors, scrollable form CSS, and long string clamping', () => {
  const appended = [];
  const doc = {
    head: { children: appended, appendChild(el) { appended.push(el); } },
    querySelector: () => null,
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        children: [],
        attrs: {},
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return this.attrs[k] ?? null; },
        appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
        removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
        addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
        removeEventListener() {},
      };
      return el;
    },
  };
  const container = doc.createElement('div');
  container.ownerDocument = doc;

  const ctrl = createPineInputsController({ container });
  ctrl.setInputsMeta([
    { title: 'Color', type: 'color', defval: 'orange' },
    { title: 'Note', type: 'string', defval: 'x'.repeat(15000) },
  ]);

  const vals = ctrl.getValues();
  assert.equal(vals.Color, '#ff9800');
  assert.equal(vals.Note.length, 10000);
  const styleCss = appended[0].textContent;
  assert.match(styleCss, /max-height:\s*156px/);
  assert.match(styleCss, /overflow-y:\s*auto/);
});
