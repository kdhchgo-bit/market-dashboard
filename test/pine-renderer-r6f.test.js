import test from 'node:test';
import assert from 'node:assert/strict';
import { IndicatorBackground } from 'openalgo-charts';
import { createPineRenderer } from '../src/pine-renderer.js';

const baseStart = Date.UTC(2026, 9, 1) / 1000;
const sampleBars = Array.from({ length: 12 }, (_, i) => {
  const close = 100 + i;
  return {
    time: baseStart + i * 3600,
    open: close - 0.5,
    high: close + 1,
    low: close - 1,
    close,
    volume: 1000 + i * 10,
  };
});

function createMockChart(bars) {
  const panes = [{ id: 'primary' }];
  const seriesCalls = [];
  const primitiveCalls = [];
  const removedPrimitives = [];
  const timeToIndexMap = new Map(bars.map((b, i) => [b.time, i]));

  function makeSeries(type, options) {
    const record = {
      type,
      options,
      data: bars.map(b => ({ ...b })),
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
    primaryBars: () => bars,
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
    addPriceLine() {
      return null;
    },
    addPrimitive(primitive, paneIndex = 0) {
      primitiveCalls.push({ primitive, paneIndex });
    },
    removePrimitive(primitive) {
      removedPrimitives.push(primitive);
    },
    removePane() {},
  };

  return {
    chart,
    primarySeriesRecord,
    seriesCalls,
    primitiveCalls,
    removedPrimitives,
  };
}

test('pine-renderer renders plotchar as markers with char/text, textcolor, and visibility', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'CharUp',
        title: 'CharUp',
        options: {
          style: 'char',
          char: '★',
          location: 'AboveBar',
          color: '#FDD835',
          textcolor: '#FFFFFF',
          text: 'SIG',
        },
        points: [
          { time: sampleBars[2].time, value: true },
          { time: sampleBars[3].time, value: false },
          { time: sampleBars[5].time, value: true, options: { char: '▲', text: '' } },
        ],
      },
    ],
  });

  assert.equal(mock.seriesCalls.length, 0);
  assert.equal(mock.primarySeriesRecord.markerLayers.length, 1);
  const layer = mock.primarySeriesRecord.markerLayers[0];
  assert.equal(layer.markers.length, 2);
  assert.deepEqual(layer.markers[0], {
    time: sampleBars[2].time,
    position: 'aboveBar',
    shape: 'circle',
    size: 'small',
    color: '#FDD835',
    text: '★ SIG',
    textColor: '#FFFFFF',
  });
  assert.equal(layer.markers[1].time, sampleBars[5].time);
  assert.equal(layer.markers[1].text, '▲');

  renderer.setVisible(false);
  assert.equal(layer.markers.length, 0);
  renderer.setVisible(true);
  assert.equal(layer.markers.length, 2);
});

test('pine-renderer renders plotarrow for style=arrow and colorup/colordown numeric values', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'ArrowStyle',
        title: 'ArrowStyle',
        options: {
          style: 'arrow',
          colorup: '#4CAF50',
          colordown: '#F23645',
        },
        points: [
          { time: sampleBars[1].time, value: 2 },
          { time: sampleBars[2].time, value: 0 },
          { time: sampleBars[3].time, value: -1.5 },
        ],
      },
      {
        name: 'ArrowPinets',
        title: 'ArrowPinets',
        options: {
          style: 'shape',
          colorup: '#00E676',
          colordown: '#FF5252',
        },
        points: [
          { time: sampleBars[4].time, value: 1 },
          { time: sampleBars[5].time, value: -3 },
        ],
      },
    ],
  });

  assert.equal(mock.seriesCalls.length, 0);
  assert.equal(mock.primarySeriesRecord.markerLayers.length, 2);

  const first = mock.primarySeriesRecord.markerLayers[0].markers;
  assert.equal(first.length, 2);
  assert.equal(first[0].time, sampleBars[1].time);
  assert.equal(first[0].shape, 'arrowUp');
  assert.equal(first[0].position, 'belowBar');
  assert.equal(first[0].color, '#4CAF50');
  assert.equal(first[1].time, sampleBars[3].time);
  assert.equal(first[1].shape, 'arrowDown');
  assert.equal(first[1].position, 'aboveBar');
  assert.equal(first[1].color, '#F23645');

  const second = mock.primarySeriesRecord.markerLayers[1].markers;
  assert.equal(second.length, 2);
  assert.equal(second[0].shape, 'arrowUp');
  assert.equal(second[0].color, '#00E676');
  assert.equal(second[1].shape, 'arrowDown');
  assert.equal(second[1].color, '#FF5252');
});

test('pine-renderer applies plot.options.offset and pt.offset on shapePlots', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'ShiftedShape',
        title: 'ShiftedShape',
        options: {
          style: 'shape',
          shape: 'shape_triangle_up',
          location: 'BelowBar',
          offset: 2,
        },
        points: [
          { time: sampleBars[1].time, value: true },
          { time: sampleBars[4].time, value: true, offset: -1 },
          { time: sampleBars[11].time, value: true },
        ],
      },
    ],
  });

  const markers = mock.primarySeriesRecord.markerLayers[0].markers;
  assert.equal(markers.length, 2);
  assert.equal(markers[0].time, sampleBars[3].time);
  assert.equal(markers[1].time, sampleBars[3].time);
});

test('pine-renderer renders bgcolor via IndicatorBackground without creating a line series', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'BG',
        title: 'BG',
        options: { style: 'background', color: '#4CAF5026', offset: 1 },
        points: [
          { time: sampleBars[2].time, value: true },
          { time: sampleBars[3].time, value: false },
          { time: sampleBars[5].time, value: true, color: '#F2364533' },
        ],
      },
    ],
  });

  assert.equal(mock.seriesCalls.length, 0);
  assert.equal(mock.primitiveCalls.length, 1);
  const bg = mock.primitiveCalls[0].primitive;
  assert.ok(bg instanceof IndicatorBackground);
  assert.equal(bg._colors[3], '#4CAF5026');
  assert.equal(bg._colors[4], null);
  assert.equal(bg._colors[6], '#F2364533');

  renderer.setVisible(false);
  assert.equal(bg._visible, false);
  renderer.setVisible(true);
  assert.equal(bg._visible, true);

  renderer.clear();
  assert.ok(mock.removedPrimitives.includes(bg));
});

test('pine-renderer renders barcolor on primarySeries without creating a line series and restores on hide/clear', () => {
  const mock = createMockChart(sampleBars);
  const renderer = createPineRenderer(mock.chart);

  renderer.render({
    indicatorMeta: { overlay: true },
    bars: sampleBars,
    richPlots: [
      {
        name: 'BarC',
        title: 'BarC',
        options: { style: 'barcolor', offset: 0 },
        points: [
          { time: sampleBars[1].time, value: true, color: '#00E676' },
          { time: sampleBars[2].time, value: false, color: '#FF0000' },
          { time: sampleBars[4].time, value: true, color: '#FF5252' },
        ],
      },
    ],
  });

  assert.equal(mock.seriesCalls.length, 0);
  assert.equal(mock.primarySeriesRecord.data[1].color, '#00E676');
  assert.equal(mock.primarySeriesRecord.data[2].color, undefined);
  assert.equal(mock.primarySeriesRecord.data[4].color, '#FF5252');

  renderer.setVisible(false);
  assert.equal(mock.primarySeriesRecord.data[1].color, undefined);
  assert.equal(mock.primarySeriesRecord.data[4].color, undefined);

  renderer.setVisible(true);
  assert.equal(mock.primarySeriesRecord.data[1].color, '#00E676');
  assert.equal(mock.primarySeriesRecord.data[4].color, '#FF5252');

  renderer.clear();
  assert.equal(mock.primarySeriesRecord.data[1].color, undefined);
  assert.equal(mock.primarySeriesRecord.data[4].color, undefined);
});
