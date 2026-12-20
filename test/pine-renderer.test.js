import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IndicatorFill } from 'openalgo-charts';
import { createPineRenderer } from '../src/pine-renderer.js';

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
  value: (message) => {
    postedReplies.push(message);
  },
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function dispatchWorkerMessage(data) {
  const index = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, index + 1);
  return postedReplies[index];
}

const baseStart = Date.UTC(2026, 9, 1) / 1000;
const sampleBars = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + Math.sin(i / 5) * 6 + i * 0.2;
  return {
    time: baseStart + i * 3600,
    open: close - 0.5,
    high: close + 1.2,
    low: close - 1.2,
    close,
    volume: 1000 + i * 10,
  };
});

function createMockChart(bars) {
  const panes = [{ id: 'primary' }];
  const seriesCalls = [];
  const priceLineCalls = [];
  const primitiveCalls = [];
  const removedPrimitives = [];
  const removedPanes = [];
  const timeToIndexMap = new Map(bars.map((b, i) => [b.time, i]));

  function makeSeries(type, options) {
    const record = {
      type,
      options,
      data: [],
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
    panes: () => panes,
    dataLayer: {
      timeToIndex: (t) => timeToIndexMap.get(t),
    },
    addSeries(type, options = {}) {
      const paneIndex = options.paneIndex ?? 0;
      while (panes.length <= paneIndex) {
        panes.push({ id: `pane-${panes.length}` });
      }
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
    removePane(index, opts) {
      removedPanes.push({ index, opts });
      if (index > 0 && index < panes.length) {
        panes.splice(index, 1);
      }
    },
  };

  return {
    chart,
    panes,
    primarySeriesRecord,
    seriesCalls,
    priceLineCalls,
    primitiveCalls,
    removedPrimitives,
    removedPanes,
  };
}

test('study-worker richPlots normalizes fill plot1/plot2, preserves [v1, v2], plotshape text/textcolor, and offset', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    code: `//@version=5
indicator("RichTest", overlay=true)
a = ta.ema(close, 5)
b = ta.ema(close, 15)
p1 = plot(a, "Fast", offset=2, color=color.green)
p2 = plot(b, "Slow", offset=2, color=color.red)
fill(p1, p2, color=a > b ? color.new(color.green, 80) : color.new(color.red, 80))
plotshape(ta.crossover(a, b), "CrossUp", style=shape.triangleup, location=location.belowbar, color=color.green, text="BUY", textcolor=color.white)`,
    bars: sampleBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });

  assert.equal(reply.error, undefined);
  assert.doesNotThrow(() => structuredClone(reply));

  const fastPlot = reply.richPlots.find(p => p.title === 'Fast');
  assert.equal(fastPlot?.options?.offset, 2);

  const fillPlot = reply.richPlots.find(p => p.options?.style === 'fill');
  assert.ok(fillPlot, 'expected fill plot in richPlots');
  assert.equal(typeof fillPlot.options.plot1, 'string');
  assert.equal(typeof fillPlot.options.plot2, 'string');
  const finiteFill = fillPlot.points.find(pt => Array.isArray(pt.value) && pt.value.every(Number.isFinite));
  assert.ok(finiteFill, 'expected [v1, v2] array on fill point');
  assert.ok(finiteFill.color || finiteFill.options?.color, 'expected dynamic color on fill point');

  const shapePlot = reply.richPlots.find(p => p.options?.style === 'shape');
  assert.ok(shapePlot, 'expected shape plot in richPlots');
  assert.equal(shapePlot.options.text, 'BUY');
  assert.ok(shapePlot.options.textcolor != null);
});

test('pine-renderer supports overlay=false dedicated pane, force_overlay, and removePane cleanup', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: false },
    bars: sampleBars,
    richPlots: [
      {
        name: 'RSI',
        title: 'RSI',
        options: { color: '#a855f7' },
        points: sampleBars.map((b, i) => ({ time: b.time, value: 40 + (i % 30) })),
      },
      {
        name: 'PriceOverlay',
        title: 'PriceOverlay',
        options: { color: '#38bdf8', force_overlay: true },
        points: sampleBars.map(b => ({ time: b.time, value: b.close })),
      },
    ],
  });

  assert.equal(mock.panes.length, 2);
  assert.equal(mock.seriesCalls[0].options.paneIndex, 1);
  assert.equal(mock.seriesCalls[1].options.paneIndex, 0);

  renderer.clear();
  assert.equal(mock.removedPanes.length, 1);
  assert.equal(mock.removedPanes[0].index, 1);
  assert.equal(mock.panes.length, 1);
});

test('pine-renderer supports hline via addPriceLine and visibility toggle', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: false },
    bars: sampleBars,
    richPlots: [
      {
        name: 'RSI',
        title: 'RSI',
        options: { color: '#a855f7' },
        points: sampleBars.map(b => ({ time: b.time, value: 50 })),
      },
      {
        name: 'OB',
        title: 'Overbought',
        options: { style: 'hline', price: 70, color: '#ef4444', linestyle: 'dashed', linewidth: 1 },
        points: [],
      },
    ],
  });

  assert.equal(mock.priceLineCalls.length, 1);
  assert.equal(mock.priceLineCalls[0].paneIndex, 1);
  assert.equal(mock.priceLineCalls[0].opts.price, 70);
  assert.equal(mock.priceLineCalls[0].opts.lineStyle, 'dashed');

  renderer.setVisible(false);
  assert.equal(mock.removedPrimitives.length, 1);

  renderer.setVisible(true);
  assert.equal(mock.priceLineCalls.length, 2);
});

test('pine-renderer supports style_columns, style_circles, dynamic_color, and barOffset', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'Hist',
        title: 'Histogram',
        options: { style: 'style_columns', color: '#64748b', histbase: 0 },
        points: sampleBars.map((b, i) => ({
          time: b.time,
          value: i % 2 === 0 ? 2 : -2,
          color: i % 2 === 0 ? '#22c55e' : '#ef4444',
        })),
      },
      {
        name: 'Pivots',
        title: 'Pivot High',
        options: { style: 'style_circles', offset: -5, color: '#f97316', linewidth: 2 },
        points: sampleBars.map((b, i) => (i === 10 ? { time: b.time, value: b.high } : { time: b.time })),
      },
    ],
  });

  assert.equal(mock.seriesCalls[0].type, 'column');
  assert.equal(mock.seriesCalls[0].data[0].color, '#22c55e');
  assert.equal(mock.seriesCalls[0].data[1].color, '#ef4444');

  assert.equal(mock.seriesCalls[1].type, 'line-markers');
  assert.equal(mock.seriesCalls[1].options.style.markersOnly, true);
  assert.equal(mock.seriesCalls[1].options.style.barOffset, -5);
});

test('pine-renderer supports fill via IndicatorFill + addPrimitive with FillPoint.index offset', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'Senkou A',
        title: 'Senkou A',
        options: { offset: 25, color: '#22c55e' },
        points: sampleBars.map(b => ({ time: b.time, value: b.close + 2 })),
      },
      {
        name: 'Senkou B',
        title: 'Senkou B',
        options: { offset: 25, color: '#ef4444' },
        points: sampleBars.map(b => ({ time: b.time, value: b.close - 2 })),
      },
      {
        name: 'Cloud',
        title: 'Cloud',
        options: { style: 'fill', plot1: 'Senkou A', plot2: 'Senkou B', color: 'rgba(34, 197, 94, 0.2)' },
        points: sampleBars.slice(0, 5).map(b => ({
          time: b.time,
          value: [b.close + 2, b.close - 2],
          color: 'rgba(34, 197, 94, 0.25)',
        })),
      },
    ],
  });

  assert.equal(mock.primitiveCalls.length, 1);
  const { primitive, paneIndex } = mock.primitiveCalls[0];
  assert.equal(paneIndex, 0);
  assert.ok(primitive instanceof IndicatorFill);

  renderer.setVisible(false);
  renderer.setVisible(true);
  renderer.destroy();
  assert.ok(mock.removedPrimitives.includes(primitive));
});

test('pine-renderer supports plotshape via series.createMarkers + setMarkers and visibility', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart, { primarySeries: mock.primarySeriesRecord.api });

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'Buy',
        title: 'Buy',
        options: {
          style: 'shape',
          shape: 'triangleup',
          location: 'belowbar',
          color: '#22c55e',
          text: 'BUY',
          textcolor: '#ffffff',
          size: 'small',
        },
        points: sampleBars.map((b, i) => ({
          time: b.time,
          value: i === 5 || i === 15,
        })),
      },
    ],
  });

  assert.equal(mock.primarySeriesRecord.markerLayers.length, 1);
  const layer = mock.primarySeriesRecord.markerLayers[0];
  assert.equal(layer.markers.length, 2);
  assert.equal(layer.markers[0].position, 'belowBar');
  assert.equal(layer.markers[0].shape, 'triangleUp');
  assert.equal(layer.markers[0].text, 'BUY');
  assert.equal(layer.markers[0].textColor, '#ffffff');

  renderer.setVisible(false);
  assert.equal(layer.markers.length, 0);

  renderer.setVisible(true);
  assert.equal(layer.markers.length, 2);

  renderer.destroy();
  assert.equal(layer.markers.length, 0);
  assert.ok(mock.removedPrimitives.includes(layer));
});
