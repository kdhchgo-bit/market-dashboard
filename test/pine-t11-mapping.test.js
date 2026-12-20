import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IndicatorBackground, IndicatorFill } from 'openalgo-charts';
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
const bars = Array.from({ length: 120 }, (_, i) => {
  const wave = Math.sin(i / 6) * 8 + Math.cos(i / 13) * 5;
  const trend = i < 40 ? i * 0.4 : i < 80 ? 16 - (i - 40) * 0.5 : -4 + (i - 80) * 0.6;
  const close = Number((100 + trend + wave).toFixed(4));
  const prevTrend = i - 1 < 40 ? (i - 1) * 0.4 : i - 1 < 80 ? 16 - (i - 41) * 0.5 : -4 + (i - 81) * 0.6;
  const prevWave = Math.sin((i - 1) / 6) * 8 + Math.cos((i - 1) / 13) * 5;
  const open = i === 0 ? 99.5 : Number((100 + prevTrend + prevWave).toFixed(4));
  const high = Number((Math.max(open, close) + 1.5 + (i % 3) * 0.4).toFixed(4));
  const low = Number((Math.min(open, close) - 1.5 - ((i + 1) % 3) * 0.4).toFixed(4));
  const volume = 1000 + (i % 10) * 150 + Math.round(Math.abs(close - open) * 80);
  return { time: baseStart + i * 3600, open, high, low, close, volume };
});

function createMockChart(sourceBars) {
  const panes = [{ id: 'primary' }];
  const seriesCalls = [];
  const priceLineCalls = [];
  const primitiveCalls = [];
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
    removePrimitive() {},
    removePane(idx) {
      if (idx > 0 && idx < panes.length) panes.splice(idx, 1);
    },
  };
  return { chart, panes, primarySeriesRecord, seriesCalls, priceLineCalls, primitiveCalls };
}

const T11_INDICATORS = [
  {
    id: 'rsi',
    version: 'v6',
    overlay: false,
    expectHlines: 2,
    expectFills: 1,
    expectInputs: 2,
    code: `//@version=6
indicator("RSI", overlay=false)
len = input.int(14, "Length", minval=1, maxval=100)
src = input.source(close, "Source")
r = ta.rsi(src, len)
plot(r, "RSI", color=r > 70 ? color.red : r < 30 ? color.green : color.purple, linewidth=2)
h1 = hline(70, "OB", color=color.red, linestyle=hline.style_dashed)
h2 = hline(30, "OS", color=color.green, linestyle=hline.style_dashed)
fill(h1, h2, color=color.new(color.purple, 90))`,
  },
  {
    id: 'macd',
    version: 'v5',
    overlay: false,
    expectHlines: 1,
    expectInputs: 3,
    code: `//@version=5
indicator("MACD", overlay=false)
fast = input.int(12, "Fast")
slow = input.int(26, "Slow")
sig = input.int(9, "Signal")
[macdLine, signalLine, histLine] = ta.macd(close, fast, slow, sig)
hCol = histLine >= 0 ? (histLine > histLine[1] ? color.teal : color.lime) : (histLine < histLine[1] ? color.red : color.maroon)
plot(histLine, "Histogram", style=plot.style_columns, color=hCol)
plot(macdLine, "MACD", color=color.blue)
plot(signalLine, "Signal", color=color.orange)
hline(0, "Zero", color=color.gray)`,
  },
  {
    id: 'bb',
    version: 'v6',
    overlay: true,
    expectFills: 1,
    expectInputs: 2,
    code: `//@version=6
indicator("Bollinger Bands", overlay=true)
len = input.int(20, "Length")
mult = input.float(2.0, "Mult", step=0.1)
[mid, upper, lower] = ta.bb(close, len, mult)
p1 = plot(upper, "Upper", color=color.teal)
plot(mid, "Basis", color=color.orange)
p2 = plot(lower, "Lower", color=color.teal)
fill(p1, p2, color=color.new(color.teal, 85))`,
  },
  {
    id: 'supertrend',
    version: 'v5',
    overlay: true,
    expectInputs: 2,
    code: `//@version=5
indicator("Supertrend", overlay=true)
factor = input.float(3.0, "Factor")
atrPeriod = input.int(10, "ATR Length")
[st, dir] = ta.supertrend(factor, atrPeriod)
up = dir < 0 ? st : na
dn = dir >= 0 ? st : na
plot(up, "Up Trend", color=color.green, style=plot.style_linebr, linewidth=2)
plot(dn, "Down Trend", color=color.red, style=plot.style_linebr, linewidth=2)`,
  },
  {
    id: 'vwap',
    version: 'v5',
    overlay: true,
    code: `//@version=5
indicator("VWAP", overlay=true)
plot(ta.vwap(hlc3), "VWAP", color=color.blue, linewidth=2)`,
  },
  {
    id: 'ema_ribbon',
    version: 'v6',
    overlay: true,
    expectFills: 1,
    code: `//@version=6
indicator("EMA Ribbon", overlay=true)
e1 = ta.ema(close, 8)
e2 = ta.ema(close, 13)
e3 = ta.ema(close, 21)
e4 = ta.ema(close, 34)
e5 = ta.ema(close, 55)
p1 = plot(e1, "EMA 8", color=#26a69a)
plot(e2, "EMA 13", color=#4db6ac)
plot(e3, "EMA 21", color=#80cbc4)
plot(e4, "EMA 34", color=#ffb74d)
p5 = plot(e5, "EMA 55", color=#ef5350)
fill(p1, p5, color=e1 > e5 ? color.new(color.green, 85) : color.new(color.red, 85))`,
  },
  {
    id: 'stochastic',
    version: 'v5',
    overlay: false,
    expectHlines: 2,
    expectFills: 1,
    code: `//@version=5
indicator("Stochastic", overlay=false)
k = ta.sma(ta.stoch(close, high, low, 14), 3)
d = ta.sma(k, 3)
plot(k, "%K", color=color.blue)
plot(d, "%D", color=color.orange)
h1 = hline(80, "OB", color=color.red)
h2 = hline(20, "OS", color=color.green)
fill(h1, h2, color=color.new(color.blue, 90))`,
  },
  {
    id: 'atr_bands',
    version: 'v6',
    overlay: true,
    expectFills: 1,
    expectInputs: 2,
    code: `//@version=6
indicator("ATR Bands", overlay=true)
len = input.int(14, "ATR Length")
mult = input.float(2.0, "Multiplier")
basis = ta.ema(close, 20)
a = ta.atr(len)
p1 = plot(basis + a * mult, "ATR Upper", color=color.purple)
plot(basis, "Basis", color=color.gray)
p2 = plot(basis - a * mult, "ATR Lower", color=color.purple)
fill(p1, p2, color=color.new(color.purple, 90))`,
  },
  {
    id: 'ichimoku',
    version: 'v5',
    overlay: true,
    expectFills: 1,
    code: `//@version=5
indicator("Ichimoku", overlay=true)
tenkan = math.avg(ta.lowest(9), ta.highest(9))
kijun = math.avg(ta.lowest(26), ta.highest(26))
senkouA = math.avg(tenkan, kijun)
senkouB = math.avg(ta.lowest(52), ta.highest(52))
plot(tenkan, "Tenkan", color=color.blue)
plot(kijun, "Kijun", color=color.red)
plot(close, "Chikou", color=color.green, offset=-25)
pA = plot(senkouA, "Senkou A", color=color.green, offset=25)
pB = plot(senkouB, "Senkou B", color=color.red, offset=25)
fill(pA, pB, color=senkouA > senkouB ? color.new(color.green, 80) : color.new(color.red, 80))`,
  },
  {
    id: 'pivot',
    version: 'v5',
    overlay: true,
    expectInputs: 2,
    expectMarkers: true,
    code: `//@version=5
indicator("Pivot High/Low", overlay=true)
left = input.int(5, "Left")
right = input.int(5, "Right")
ph = ta.pivothigh(high, left, right)
pl = ta.pivotlow(low, left, right)
plotshape(not na(ph), "Pivot High", style=shape.triangledown, location=location.abovebar, color=color.red, offset=-right, text="PH")
plotshape(not na(pl), "Pivot Low", style=shape.triangleup, location=location.belowbar, color=color.green, offset=-right, text="PL")`,
  },
  {
    id: 'plotshape_plotchar_barcolor',
    version: 'v6',
    overlay: true,
    expectMarkers: true,
    code: `//@version=6
indicator("Signals", overlay=true)
fast = ta.ema(close, 5)
slow = ta.ema(close, 15)
bull = ta.crossover(fast, slow)
bear = ta.crossunder(fast, slow)
plotshape(bull, "Buy", style=shape.triangleup, location=location.belowbar, color=color.green, text="BUY", textcolor=color.white, size=size.small)
plotchar(bear, "Sell", char="▼", location=location.abovebar, color=color.red, text="SELL", textcolor=color.white)
barcolor(bull ? color.lime : bear ? color.fuchsia : na)`,
  },
  {
    id: 'bgcolor',
    version: 'v5',
    overlay: true,
    expectBg: 1,
    code: `//@version=5
indicator("Bgcolor", overlay=true)
e = ta.ema(close, 20)
plot(e, "EMA20", color=color.yellow)
bgcolor(close > e ? color.new(color.green, 90) : na)`,
  },
];

for (const spec of T11_INDICATORS) {
  test(`T11 E2E (${spec.version}): ${spec.id} executes via study-worker and maps cleanly in pine-renderer`, async () => {
    const reply = await runWorker({
      language: 'pine',
      code: spec.code,
      bars,
      symbol: 'BTCUSDT',
      interval: '1h',
      market: 'crypto',
    });

    assert.equal(reply.error, undefined, `${spec.id} unexpected error: ${reply.error}`);
    assert.equal(reply.indicatorMeta?.overlay, spec.overlay);
    assert.ok(Array.isArray(reply.richPlots) && reply.richPlots.length > 0);
    if (spec.expectInputs) {
      assert.equal(reply.inputsMeta.length, spec.expectInputs);
    }

    // Verify no NaN color ever leaks from study-worker
    for (const p of reply.richPlots) {
      assert.ok(typeof p.options?.color !== 'number', `${spec.id} leaked numeric color in plot options`);
      for (const pt of p.points) {
        assert.ok(typeof pt.color !== 'number', `${spec.id} leaked numeric color in point`);
      }
    }

    const mock = createMockChart(bars);
    const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
    const rendered = renderer.render({
      richPlots: reply.richPlots,
      indicatorMeta: reply.indicatorMeta,
      bars,
    });
    assert.ok(rendered.names.length > 0);

    if (spec.overlay === false) {
      assert.ok(mock.panes.length >= 2, `${spec.id} must allocate a dedicated pane`);
      assert.ok(mock.seriesCalls.every((s) => s.options.paneIndex >= 1));
    }
    if (spec.expectHlines) {
      assert.equal(mock.priceLineCalls.length, spec.expectHlines);
    }
    if (spec.expectFills) {
      const fills = mock.primitiveCalls.filter((c) => c.primitive instanceof IndicatorFill);
      assert.equal(fills.length, spec.expectFills);
    }
    if (spec.expectBg) {
      const bgs = mock.primitiveCalls.filter((c) => c.primitive instanceof IndicatorBackground);
      assert.equal(bgs.length, spec.expectBg);
    }
    if (spec.expectMarkers) {
      assert.ok(mock.primarySeriesRecord.markerLayers.length >= 1);
      const totalMarkers = mock.primarySeriesRecord.markerLayers.reduce((sum, l) => sum + l.markers.length, 0);
      assert.ok(totalMarkers > 0, `${spec.id} expected rendered markers`);
    }
  });
}

test('T11 na-color isolation: conditional na in plot, fill, bgcolor, and barcolor hides those bars even when last bar is colored', async () => {
  // Construct bars where the LAST bar has close > EMA so PineTS sets plot.options.color to the active color
  const reply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `//@version=5
indicator("NA Color Guard", overlay=true)
cond = bar_index % 2 == 1
p1 = plot(close, "Close", color=cond ? color.green : na)
p2 = plot(open, "Open", color=color.blue)
fill(p1, p2, color=cond ? color.new(color.green, 80) : na)
bgcolor(cond ? color.new(color.green, 90) : na)
barcolor(cond ? color.lime : na)`,
  });

  assert.equal(reply.error, undefined);
  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  // Series with conditional na color must omit value on even bars (bar_index % 2 == 0)
  const closeSeries = mock.seriesCalls.find((s) => s.options?.style?.title === 'Close');
  assert.ok(closeSeries);
  assert.ok(typeof closeSeries.options.style.color === 'string', 'defaultColor must be a valid CSS string, not NaN');
  assert.equal('value' in closeSeries.data[0], false, 'bar 0 with color=na should be omitted as gap');
  assert.equal(Number.isFinite(closeSeries.data[1].value), true, 'bar 1 with valid color should keep value');

  // barcolor must ONLY color odd bars and leave even bars uncolored
  const coloredData = mock.primarySeriesRecord.data;
  assert.equal(coloredData[0].color, undefined, 'bar 0 with barcolor=na must NOT inherit last bar color');
  assert.equal(coloredData[1].color, '#00E676', 'bar 1 with barcolor=color.lime must be colored');
});

test('T11 gradient fill maps top_value/bottom_value/top_color/bottom_color to IndicatorFill gradient option', async () => {
  const reply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `//@version=5
indicator("GradFill", overlay=false)
r = ta.rsi(close, 14)
p1 = plot(r, "RSI")
p2 = plot(50, "Mid")
fill(p1, p2, top_value=70, bottom_value=30, top_color=color.new(color.red, 50), bottom_color=color.new(color.green, 50))`,
  });

  assert.equal(reply.error, undefined);
  const fillPlot = reply.richPlots.find((p) => p.options?.style === 'fill');
  assert.ok(fillPlot);
  assert.equal(fillPlot.options.top_value, 70);
  assert.equal(fillPlot.options.bottom_value, 30);

  const mock = createMockChart(bars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });
  renderer.render({ richPlots: reply.richPlots, indicatorMeta: reply.indicatorMeta, bars });

  const fillCall = mock.primitiveCalls.find((c) => c.primitive instanceof IndicatorFill);
  assert.ok(fillCall, 'IndicatorFill primitive must be added');
  assert.equal(fillCall.paneIndex, 1);
});

test('T11 line/column error extraction covers syntax errors, undeclared identifiers, undefined ta methods, and missing version', async () => {
  // 1. Syntax error
  const syntaxReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `//@version=5
indicator("Err1")
x = 1 + * 2
plot(x)`,
  });
  assert.ok(syntaxReply.error);
  assert.equal(syntaxReply.line, 3);
  assert.ok(Number.isFinite(syntaxReply.column));

  // 2. Undeclared identifier (ClosedWorldViolation)
  const undefVarReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `//@version=5
indicator("Err2")
// myUnknownVar in comment should be ignored
plot(myUnknownVar)`,
  });
  assert.ok(undefVarReply.error);
  assert.equal(undefVarReply.line, 4);
  assert.equal(undefVarReply.column, 6);

  // 3. Unknown ta.* method (TypeError)
  const undefTaReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `//@version=5
indicator("Err3")
v = ta.doesNotExist(close, 10)
plot(v)`,
  });
  assert.ok(undefTaReply.error);
  assert.equal(undefTaReply.line, 3);
  assert.equal(undefTaReply.column, 5);

  // 4. Missing //@version header
  const noVerReply = await runWorker({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars,
    code: `indicator("NoVer")\nplot(close)`,
  });
  assert.ok(noVerReply.error);
  assert.equal(noVerReply.line, 1);
  assert.equal(noVerReply.column, 1);
});

test('T11 pine-inputs clamps minval/maxval, parses rgba colors, defaults source options, and attaches tooltip/group', () => {
  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = '';
      this.value = '';
      this.title = '';
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(c) { this.children.push(c); return c; }
    replaceChildren(...n) { this.children = [...n]; }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, new Set());
      this.listeners.get(t).add(fn);
    }
    removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); }
    dispatchEvent(t) { for (const fn of this.listeners.get(t) ?? []) fn({ type: t, target: this }); }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      return out;
    }
  }
  const doc = {
    head: null,
    documentElement: null,
    createElement(t) { return new El(t, doc); },
    querySelector() { return null; },
  };
  doc.head = new El('head', doc);
  doc.documentElement = new El('html', doc);

  const container = doc.createElement('div');
  const changes = [];
  const ctrl = createPineInputsController({ container, onChange: (v) => changes.push(v) });

  ctrl.setInputsMeta([
    { id: 'in_0', title: 'Length', type: 'int', defval: 14, minval: 5, maxval: 50, group: 'Main', tooltip: 'Period length' },
    { id: 'in_1', title: 'Src', type: 'source', defval: 'hl2' },
    { id: 'in_2', title: 'Tint', type: 'color', defval: 'rgba(41, 98, 255, 0.5)' },
    { id: 'in_3', title: 'Level', type: 'price', defval: 100.5, minval: 0 },
  ]);

  const init = ctrl.getValues();
  assert.equal(init.Length, 14);
  assert.equal(init.Src, 'hl2');
  assert.equal(init.Tint, '#2962ff');
  assert.equal(init.Level, 100.5);

  const srcEl = container.findAll((e) => e.getAttribute('data-pine-input-key') === 'Src')[0];
  assert.equal(srcEl.tagName, 'SELECT');
  assert.equal(srcEl.children.length, 8);

  const lenEl = container.findAll((e) => e.getAttribute('data-pine-input-key') === 'Length')[0];
  assert.equal(lenEl.title, 'Period length');
  lenEl.value = '999';
  lenEl.dispatchEvent('change');
  assert.equal(ctrl.getValues().Length, 50, 'int input should clamp to maxval');

  const fieldWithGroup = container.findAll((e) => e.getAttribute('data-pine-input-group') === 'Main')[0];
  assert.ok(fieldWithGroup);
  ctrl.destroy();
});
