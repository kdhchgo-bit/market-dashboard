import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ChartTable,
  IndicatorBackground,
  IndicatorDrawings,
  IndicatorFill,
} from 'openalgo-charts';
import { createPineRenderer } from '../src/pine-renderer.js';
import { createPineInputsController } from '../src/pine-inputs.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pinetsBrowserUrl = pathToFileURL(
  path.resolve(repoRoot, 'node_modules/pinets/dist/pinets.min.browser.es.js')
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { shortCircuit: true, url: pinetsBrowserUrl };
    }
    return nextResolve(specifier, context);
  },
});

const WORKER_APIS = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'importScripts'];
const originalProto = Object.getPrototypeOf(globalThis);
class WorkerGlobalScope {}
Object.setPrototypeOf(WorkerGlobalScope.prototype, originalProto);
for (const name of WORKER_APIS) {
  const stub = function stubApi() {};
  Object.defineProperty(WorkerGlobalScope.prototype, name, { value: stub, writable: true, configurable: true });
  Object.defineProperty(globalThis, name, { value: stub, writable: true, configurable: true });
}
Object.defineProperty(WorkerGlobalScope.prototype, 'postMessage', { value: () => {}, writable: true, configurable: true });
Object.defineProperty(WorkerGlobalScope.prototype, 'onmessage', { value: null, writable: true, configurable: true });
Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype);
globalThis.WorkerGlobalScope = WorkerGlobalScope;

const postedReplies = [];
globalThis.self = globalThis;
Object.defineProperty(globalThis.self, 'postMessage', {
  value: (message) => postedReplies.push(message),
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function runWorker(data) {
  const idx = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, idx + 1);
  return postedReplies[idx];
}

const baseStart = Date.UTC(2026, 9, 1) / 1000;
const bars = Array.from({ length: 100 }, (_, i) => {
  const wave = Math.sin(i / 6) * 5 + Math.cos(i / 11) * 3;
  const open = i === 0 ? 100 : Number((100 + Math.sin((i - 1) / 6) * 5 + Math.cos((i - 1) / 11) * 3).toFixed(2));
  const close = Number((100 + wave).toFixed(2));
  const high = Number((Math.max(open, close) + 1.4).toFixed(2));
  const low = Number((Math.min(open, close) - 1.2).toFixed(2));
  const volume = 1000 + (i % 8) * 200;
  return { time: baseStart + i * 900, open, high, low, close, volume };
});

function createMockChart(sourceBars) {
  const panes = [{ id: 'primary' }];
  const seriesCalls = [];
  const priceLineCalls = [];
  const primitiveCalls = [];
  const removedPrimitives = [];
  const timeToIndexMap = new Map(sourceBars.map((b, i) => [b.time, i]));

  function makeSeries(type, options) {
    const record = {
      type,
      options,
      data: sourceBars.map((b) => ({ ...b })),
      visible: options?.style?.visible ?? true,
      removed: false,
      markerLayers: [],
    };
    const api = {
      setData(d) {
        record.data = d;
      },
      applyOptions(patch) {
        if ('visible' in patch) record.visible = patch.visible;
      },
      remove() {
        record.removed = true;
      },
      createMarkers(fallbackBars) {
        const layer = {
          fallbackBars,
          markers: [],
          setMarkers(m) {
            layer.markers = m;
          },
        };
        record.markerLayers.push(layer);
        return layer;
      },
    };
    record.api = api;
    return record;
  }

  const primarySeriesRecord = makeSeries('candlestick', { paneIndex: 0 });
  const chart = {
    primaryPaneIndex: () => 0,
    primarySeries: () => primarySeriesRecord.api,
    primaryBars: () => sourceBars,
    panes: () => panes,
    dataLayer: { timeToIndex: (t) => timeToIndexMap.get(t) },
    addSeries(type, options = {}) {
      const paneIndex = options.paneIndex ?? 0;
      while (panes.length <= paneIndex) panes.push({ id: `pane-${panes.length}` });
      const rec = makeSeries(type, options);
      seriesCalls.push(rec);
      return rec.api;
    },
    addPriceLine(opts, paneIndex = 0) {
      const instance = { opts, paneIndex };
      priceLineCalls.push(instance);
      return instance;
    },
    addPrimitive(primitive, paneIndex = 0) {
      primitiveCalls.push({ primitive, paneIndex });
    },
    removePrimitive(primitive) {
      removedPrimitives.push(primitive);
    },
    removePane(idx) {
      if (idx > 0 && idx < panes.length) panes.splice(idx, 1);
    },
  };
  return { chart, panes, primarySeriesRecord, seriesCalls, priceLineCalls, primitiveCalls, removedPrimitives };
}

function createFakeDom() {
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = '';
      this.id = '';
      this.type = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.rows = 0;
      this.htmlFor = '';
      this._textContent = '';
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
    }
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.parentNode = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(type) {
      const set = this.listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) fn({ type, target: this, currentTarget: this });
    }
    querySelectorAll(predicate) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (predicate(child)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    }
  }
  const doc = {
    head: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    querySelector(selector) {
      if (selector === 'style[data-pine-inputs-style]') {
        return doc.head.children.find(
          (el) => el.tagName === 'STYLE' && el.getAttribute('data-pine-inputs-style') !== null
        ) || null;
      }
      return null;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.appendChild(doc.head);
  return doc;
}

test('1. Drawings-only & Table Pine v5 script (line/label/box/polyline/linefill/table+merge) executes and renders without numeric plots', async () => {
  const code = `//@version=5
indicator("SMC Drawings & Dashboard", overlay=true)
if barstate.islast
    l1 = line.new(bar_index - 10, high[10], bar_index, high, color=color.yellow, width=2, style=line.style_dashed, extend=extend.right)
    l2 = line.new(time[10], low[10], time, low, xloc=xloc.bar_time, color=color.lime, width=1)
    linefill.new(l1, l2, color.new(color.blue, 85))
    label.new(bar_index, high, text="SWING HIGH", style=label.style_label_down, color=color.red, textcolor=color.white, tooltip="Pivot")
    label.new(bar_index - 3, na, text="BUY", yloc=yloc.belowbar, style=label.style_label_up, color=color.green, textcolor=color.white)
    box.new(bar_index - 12, high[5], bar_index - 2, low[5], border_color=color.aqua, bgcolor=color.new(color.aqua, 80), text="OB")
    pts = array.from(chart.point.from_index(bar_index - 5, low[5]), chart.point.from_index(bar_index, high))
    polyline.new(pts, line_color=color.orange, line_width=2)
    var t = table.new(position.top_right, 2, 2, bgcolor=color.new(color.black, 30), border_color=color.gray, border_width=1)
    table.cell(t, 0, 0, "Summary", text_color=color.white, bgcolor=color.blue)
    table.merge_cells(t, 0, 0, 1, 0)
    table.cell(t, 0, 1, "Close", text_color=color.white)
    table.cell(t, 1, 1, str.tostring(close), text_color=color.lime)
`;
  const reply = await runWorker({ language: 'pine', code, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.equal(reply.error, undefined);
  assert.equal(reply.warnings, undefined);

  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  const rendered = renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  const drawingPrims = mock.primitiveCalls.filter(c => c.primitive instanceof IndicatorDrawings);
  const tablePrims = mock.primitiveCalls.filter(c => c.primitive instanceof ChartTable);
  assert.equal(drawingPrims.length, 1, 'should attach one IndicatorDrawings primitive on primary pane');
  assert.equal(tablePrims.length, 1, 'should attach one ChartTable primitive');

  const tableRows = tablePrims[0].primitive.rows();
  assert.equal(tableRows.length, 2);
  assert.equal(tableRows[0][0].text, 'Summary');
  assert.equal(tableRows[0][0].colSpan, 2, 'merged header cell should have colSpan=2');
  assert.equal(tableRows[1][0].text, 'Close');

  assert.ok(rendered.names.some(n => n.includes('라인(2)')));
  assert.ok(rendered.names.some(n => n.includes('라벨(2)')));
  assert.ok(rendered.names.some(n => n.includes('박스(1)')));
  assert.ok(rendered.names.some(n => n.includes('폴리라인(1)')));
  assert.ok(rendered.names.some(n => n.includes('라인필(1)')));
  assert.ok(rendered.names.some(n => n.includes('테이블(1)')));

  // Visibility toggle removes and re-attaches ChartTable cleanly
  renderer.setVisible(false);
  assert.ok(mock.removedPrimitives.includes(tablePrims[0].primitive));
  renderer.setVisible(true);
  assert.equal(mock.primitiveCalls.filter(c => c.primitive === tablePrims[0].primitive).length, 2);

  renderer.destroy();
});

test('2. plotcandle (Heikin Ashi) and plotbar render OHLC candlestick/bar series in dedicated pane', async () => {
  const code = `//@version=5
indicator("HA & Bar", overlay=false)
haClose = (open + high + low + close) / 4
var float haOpen = na
haOpen := na(haOpen[1]) ? (open + close) / 2 : (haOpen[1] + haClose[1]) / 2
haHigh = math.max(high, math.max(haOpen, haClose))
haLow = math.min(low, math.min(haOpen, haClose))
plotcandle(haOpen, haHigh, haLow, haClose, title="HA", color=haClose >= haOpen ? color.green : color.red)
plotbar(open, high, low, close, title="RawBar", color=color.blue)
`;
  const reply = await runWorker({ language: 'pine', code, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.equal(reply.error, undefined);

  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  const candleSeries = mock.seriesCalls.find(s => s.type === 'candlestick');
  const barSeries = mock.seriesCalls.find(s => s.type === 'bar');
  assert.ok(candleSeries, 'plotcandle should create candlestick series');
  assert.ok(barSeries, 'plotbar should create bar series');
  assert.equal(candleSeries.options.paneIndex, 1, 'overlay=false should place in dedicated pane');

  const validCandle = candleSeries.data.find(pt => Number.isFinite(pt.open) && Number.isFinite(pt.close));
  assert.ok(validCandle, 'candlestick data should contain finite OHLC values');
  assert.ok(Number.isFinite(validCandle.high) && Number.isFinite(validCandle.low));
  renderer.destroy();
});

test('3. display=display.none hides plot series while preserving fill(p1, p2) band', async () => {
  const code = `//@version=5
indicator("Hidden Anchor Fill", overlay=false)
r = ta.rsi(close, 14)
p1 = plot(r, "RSI", color=color.purple)
p2 = plot(50, "MidHidden", display=display.none)
fill(p1, p2, top_value=70, bottom_value=50, top_color=color.new(color.green, 0), bottom_color=color.new(color.green, 100))
`;
  const reply = await runWorker({ language: 'pine', code, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.equal(reply.error, undefined);

  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  const rendered = renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  assert.equal(mock.seriesCalls.length, 1, 'display.none plot should not create a visible line series');
  assert.deepEqual(rendered.names, ['RSI']);
  const fills = mock.primitiveCalls.filter(c => c.primitive instanceof IndicatorFill);
  assert.equal(fills.length, 1, 'fill referencing display.none plot must still render');
  renderer.destroy();
});

test('4. request.security same-symbol HTF tuple succeeds cleanly without warnings', async () => {
  const code = `//@version=5
indicator("MTF Channels", overlay=true)
tf = input.timeframe("60", "HTF")
[h, l] = request.security(syminfo.tickerid, tf, [high, low])
plot(h, "HTF High", color=color.green)
plot(l, "HTF Low", color=color.red)
`;
  const reply = await runWorker({ language: 'pine', code, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.equal(reply.error, undefined);
  assert.equal(reply.warnings, undefined);
  assert.equal(reply.plots.length, 2);
  assert.ok(reply.plots[0].points.some(pt => Number.isFinite(pt.value)));
});

test('5. Unsupported/restricted features (cross-symbol security, lower_tf, dividends, strategy mode) surface visible on-chart & status warnings', async () => {
  const crossSymCode = `//@version=5
indicator("Cross Symbol", overlay=false)
eth = request.security("BINANCE:ETHUSDT", "60", close)
ltf = request.security_lower_tf(syminfo.tickerid, "5", close)
div = request.dividends(syminfo.tickerid, dividends.gross)
plot(eth, "ETH")
plot(array.size(ltf), "LTF")
plot(div, "Div")
`;
  const reply = await runWorker({ language: 'pine', code: crossSymCode, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.equal(reply.error, undefined);
  assert.ok(Array.isArray(reply.warnings) && reply.warnings.length >= 3);
  assert.ok(reply.warnings.some(w => w.code === 'cross_symbol_security'));
  assert.ok(reply.warnings.some(w => w.code === 'lower_tf_security'));
  assert.ok(reply.warnings.some(w => w.code === 'unsupported_request' && w.feature === 'request.dividends'));

  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  const rendered = renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  const noticeTables = mock.primitiveCalls.filter(c => c.primitive instanceof ChartTable);
  assert.equal(noticeTables.length, 1, 'should render on-chart ChartTable warning notice');
  const rows = noticeTables[0].primitive.rows();
  assert.match(rows[0][0].text, /Pine 지원 제한/);
  assert.ok(rendered.names.some(n => n.includes('지원 제한')));
  renderer.destroy();
});

test('6. External import library returns friendly Korean error with line number', async () => {
  const code = `//@version=5
indicator("Lib Test", overlay=true)
import TradingView/ta/7 as tvta
plot(close)
`;
  const reply = await runWorker({ language: 'pine', code, bars, symbol: 'BTCUSDT', interval: '15m', market: 'crypto' });
  assert.ok(reply.error);
  assert.match(reply.error, /외부 라이브러리 import\("TradingView\/ta\/7"\)/);
  assert.equal(reply.line, 3);
});

test('7. Pine v6 input.* types (enum, int/float options, timeframe, text_area, time, active=false, setWarnings) render and coerce properly', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const changes = [];
  const ctrl = createPineInputsController({ container, onChange: (v) => changes.push(v) });

  const meta = [
    { id: 'in_0', name: 'Mode', title: 'Mode', type: 'enum', defval: 'Fast', options: ['Fast', 'Slow'] },
    { id: 'in_1', name: 'Mult', title: 'Mult', type: 'float', defval: 1.5, options: [1.0, 1.5, 2.0] },
    { id: 'in_2', name: 'HTF', title: 'HTF', type: 'timeframe', defval: '60' },
    { id: 'in_3', name: 'Notes', title: 'Notes', type: 'text_area', defval: 'hello' },
    { id: 'in_4', name: 'Start', title: 'Start', type: 'time', defval: 1704067200000 },
    { id: 'in_5', name: 'Locked', title: 'Locked', type: 'int', defval: 10, active: false },
  ];

  ctrl.setInputsMeta(meta);
  const controls = container.querySelectorAll((el) => el.getAttribute('data-pine-input-key') !== null);
  const byKey = Object.fromEntries(controls.map((el) => [el.getAttribute('data-pine-input-key'), el]));

  assert.equal(byKey['Mode'].tagName, 'SELECT');
  assert.equal(byKey['Mode'].value, 'Fast');

  assert.equal(byKey['Mult'].tagName, 'SELECT');
  assert.equal(ctrl.getValues()['Mult'], 1.5);
  byKey['Mult'].value = '2';
  byKey['Mult'].dispatchEvent('change');
  assert.equal(ctrl.getValues()['Mult'], 2);

  assert.equal(byKey['HTF'].tagName, 'SELECT');
  assert.equal(byKey['HTF'].value, '60');

  assert.equal(byKey['Notes'].tagName, 'TEXTAREA');
  assert.equal(byKey['Notes'].value, 'hello');

  assert.equal(byKey['Start'].tagName, 'INPUT');
  assert.equal(byKey['Start'].type, 'datetime-local');
  assert.equal(byKey['Start'].value, '2024-01-01T00:00');
  assert.equal(ctrl.getValues()['Start'], 1704067200000);
  byKey['Start'].value = '2024-02-01T12:30';
  byKey['Start'].dispatchEvent('change');
  assert.equal(ctrl.getValues()['Start'], Date.UTC(2024, 1, 1, 12, 30));

  assert.equal(byKey['Locked'].disabled, true);

  ctrl.setWarnings([{ line: 3, message: '다른 종목 조회 불가' }]);
  const warnBoxes = container.querySelectorAll((el) => el.className === 'pine-inputs-warnings');
  assert.equal(warnBoxes.length, 1);
  assert.match(warnBoxes[0].textContent, /\[L3\] 다른 종목 조회 불가/);

  ctrl.destroy();
});
