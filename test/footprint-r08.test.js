import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TradingViewFootprint,
  FOOTPRINT_KOREAN_TABLE_LABELS,
  FOOTPRINT_AUTO_MIN_BAR_SPACING,
  snapToNiceRowMultiplier,
  computeReadableRowTicks,
  computeFootprintVisibleRange,
  computeFootprintBarSpacing,
  hideBaseSeriesForFootprint,
  restoreBaseSeriesForFootprint,
  enrichFootprintBarsWithOhlc,
} from '../src/footprint-view.js';
import { createChartWorkspace } from '../src/chart-workspace.js';
import { DEFAULT_FOOTPRINT_SETTINGS, toFootprintPrimitiveOptions } from '../src/footprint-settings.js';

function createRecordingCtx() {
  const texts = [];
  const rects = [];
  const strokes = [];
  return {
    texts,
    rects,
    strokes,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '10px monospace',
    textAlign: 'left',
    textBaseline: 'middle',
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    roundRect(x, y, w, h) {
      rects.push({ x, y, w, h, fill: this.fillStyle });
    },
    clip() {},
    setLineDash() {},
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fill: this.fillStyle });
    },
    strokeRect(x, y, w, h) {
      strokes.push({ x, y, w, h, stroke: this.strokeStyle });
    },
    measureText(str) {
      return { width: String(str).length * 6 };
    },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fill: this.fillStyle, font: this.font });
    },
  };
}

function makeRenderContext({
  bars,
  barSpacing = 112,
  plotWidth = 1000,
  plotHeight = 620,
  priceMin = 51000,
  priceMax = 51800,
  dpr = 1,
}) {
  const timeToIndexMap = new Map(bars.map((b, i) => [b.time, i]));
  const span = priceMax - priceMin;
  return {
    dpr,
    plotWidth,
    plotHeight,
    theme: {
      background: '#0d1117',
      axisText: '#aeb9c8',
      upColor: '#22b8a3',
      downColor: '#e66c81',
    },
    timeScale: {
      barSpacing,
      visibleRange: () => ({ from: 0, to: bars.length }),
      indexToX: (idx) => 120 + idx * barSpacing,
    },
    dataLayer: {
      timeToIndex: (t) => (timeToIndexMap.has(t) ? timeToIndexMap.get(t) : -1),
    },
    priceScale: {
      priceToY: (p) => ((priceMax - p) / span) * (plotHeight - 100),
    },
  };
}

test('R08: snapToNiceRowMultiplier snaps cleanly to 1-2-5 progression', () => {
  assert.equal(snapToNiceRowMultiplier(0.4), 1);
  assert.equal(snapToNiceRowMultiplier(1), 1);
  assert.equal(snapToNiceRowMultiplier(1.1), 2);
  assert.equal(snapToNiceRowMultiplier(2.0), 2);
  assert.equal(snapToNiceRowMultiplier(2.3), 5);
  assert.equal(snapToNiceRowMultiplier(5.1), 10);
  assert.equal(snapToNiceRowMultiplier(12), 20);
  assert.equal(snapToNiceRowMultiplier(35), 50);
  assert.equal(snapToNiceRowMultiplier(75), 100);
});

test('R08: computeReadableRowTicks selects multiplier guaranteeing rowHeight >= minTextHeight', () => {
  // Mirrors fp.png: BTCUSDT range 750 over ~524px plot, baseTickSize 10
  // At 1x -> 7px/row (text hidden); auto picks 5x -> 35px/row (>= 14px)
  const mult = computeReadableRowTicks({
    priceSpan: 750,
    plotHeightPx: 524,
    baseTickSize: 10,
    minTextHeight: 14,
  });
  assert.equal(mult, 5);
  const rowHeightPx = (10 * mult) / (750 / 524);
  assert.ok(rowHeightPx >= 14, `Expected row height >= 14px, got ${rowHeightPx}`);

  // When zoomed in vertically (priceSpan 200 over 524px), 1x gives 26.2px -> returns 1
  const zoomedIn = computeReadableRowTicks({
    priceSpan: 200,
    plotHeightPx: 524,
    baseTickSize: 10,
    minTextHeight: 14,
  });
  assert.equal(zoomedIn, 1);
});

test('R08: computeFootprintBarSpacing and computeFootprintVisibleRange widen bars for readable Bid x Ask text', () => {
  assert.equal(computeFootprintBarSpacing(12), FOOTPRINT_AUTO_MIN_BAR_SPACING);
  assert.equal(computeFootprintBarSpacing(150), 150);
  assert.equal(computeFootprintBarSpacing(300), 220);

  const range = computeFootprintVisibleRange({ endIndex: 100, plotWidthPx: 1000 });
  assert.ok(range.to > 100);
  const visibleBars = range.to - range.from;
  assert.ok(1000 / visibleBars >= 95, `Expected wide bar spacing, got ${1000 / visibleBars}`);
});

test('R08: hideBaseSeriesForFootprint hides candle body/border/wick and restores exact colors & chartType on off', () => {
  // 1) Candlestick series preserves upColor/downColor (for last-price tag) and hides body/border/wick
  const applied = [];
  const candleStyle = {
    upColor: '#11cc99',
    downColor: '#ee3355',
    bodyVisible: true,
    borderVisible: true,
    wickVisible: true,
  };
  const candleWidget = {
    chartType: () => 'candlestick',
    chart: {
      primarySeriesInfo: () => ({ type: 'candlestick', style: { ...candleStyle } }),
    },
    series: {
      applyOptions(patch) {
        applied.push(patch);
        Object.assign(candleStyle, patch);
      },
    },
  };
  const state = { footprintSavedSeriesStyle: null, footprintHiddenSeries: null };

  assert.equal(hideBaseSeriesForFootprint(candleWidget, state), true);
  assert.equal(candleStyle.bodyVisible, false);
  assert.equal(candleStyle.borderVisible, false);
  assert.equal(candleStyle.wickVisible, false);
  assert.equal(candleStyle.upColor, '#11cc99');
  assert.equal(candleStyle.downColor, '#ee3355');

  assert.equal(restoreBaseSeriesForFootprint(candleWidget, state), true);
  assert.equal(candleStyle.bodyVisible, true);
  assert.equal(candleStyle.borderVisible, true);
  assert.equal(candleStyle.wickVisible, true);
  assert.equal(candleStyle.upColor, '#11cc99');
  assert.equal(candleStyle.downColor, '#ee3355');

  // 2) Non-candlestick (line/hollow-candle) hides custom colors and restores them verbatim
  const lineStyle = { color: '#3b82f6', bodyVisible: true, borderVisible: true, wickVisible: true };
  const lineWidget = {
    chartType: () => 'line',
    chart: {
      primarySeriesInfo: () => ({ type: 'line', style: { ...lineStyle } }),
    },
    series: {
      applyOptions(patch) {
        Object.assign(lineStyle, patch);
      },
    },
  };
  const lineState = { footprintSavedSeriesStyle: null, footprintHiddenSeries: null };
  assert.equal(hideBaseSeriesForFootprint(lineWidget, lineState), true);
  assert.equal(lineStyle.color, 'rgba(0, 0, 0, 0)');
  assert.equal(restoreBaseSeriesForFootprint(lineWidget, lineState), true);
  assert.equal(lineStyle.color, '#3b82f6');
});

test('R08: enrichFootprintBarsWithOhlc fills missing OHLC from candle series for left-side thin candle', () => {
  const fpBars = [
    { time: 1000, cells: [{ price: 100, bidVol: 5, askVol: 8 }], delta: 3 },
    { time: 1060, open: 101, high: 105, low: 99, close: 104, cells: [{ price: 102, bidVol: 4, askVol: 9 }], delta: 5 },
  ];
  const candles = [
    { time: 1000, open: 99, high: 103, low: 98, close: 102 },
    { time: 1060, open: 999, high: 999, low: 999, close: 999 },
  ];
  const enriched = enrichFootprintBarsWithOhlc(fpBars, candles);
  assert.equal(enriched[0].open, 99);
  assert.equal(enriched[0].high, 103);
  assert.equal(enriched[0].low, 98);
  assert.equal(enriched[0].close, 102);
  // Existing OHLC preserved
  assert.equal(enriched[1].open, 101);
  assert.equal(enriched[1].close, 104);
});

test('R08: TradingViewFootprint renders numeric Bid/Ask cells, Korean footer labels, and bar delta+total volume', () => {
  const fp = new TradingViewFootprint({
    ...toFootprintPrimitiveOptions(DEFAULT_FOOTPRINT_SETTINGS),
    showCandle: true,
    minTextHeight: 14,
    textFade: 4,
    font: 10,
    compactNumbers: true,
    tableLabelWidth: 112,
    statsRowHeight: 16,
  });

  const bars = [
    {
      time: 1700000000,
      rowSize: 50,
      open: 51200,
      high: 51500,
      low: 51150,
      close: 51450,
      delta: 120,
      cells: [
        { price: 51450, bidVol: 12, askVol: 65 },
        { price: 51400, bidVol: 25, askVol: 98 },
        { price: 51350, bidVol: 80, askVol: 40 },
        { price: 51300, bidVol: 30, askVol: 70 },
        { price: 51250, bidVol: 15, askVol: 9 },
      ],
    },
    {
      time: 1700000060,
      rowSize: 50,
      open: 51450,
      high: 51600,
      low: 51350,
      close: 51400,
      delta: -45,
      cells: [
        { price: 51550, bidVol: 45, askVol: 10 },
        { price: 51500, bidVol: 90, askVol: 20 },
        { price: 51450, bidVol: 35, askVol: 60 },
        { price: 51400, bidVol: 25, askVol: 60 },
      ],
    },
  ];
  fp.setBars(bars);

  // 1) Normal readable zoom: cell numbers + Korean footer labels + delta & total volume under bar
  const ctx = createRecordingCtx();
  const rc = makeRenderContext({ bars, barSpacing: 112, plotHeight: 620, priceMin: 51000, priceMax: 51800 });
  fp.draw(ctx, rc);

  const drawnStrings = ctx.texts.map(t => t.text);
  // Every Korean table label rendered, no English table labels leaked
  for (const koLabel of ['총 거래량', '매수 거래량', '매도 거래량', '델타', '델타 %', '누적 델타']) {
    assert.ok(drawnStrings.includes(koLabel), `Missing Korean footer label: ${koLabel}`);
  }
  for (const enLabel of Object.keys(FOOTPRINT_KOREAN_TABLE_LABELS)) {
    assert.equal(drawnStrings.includes(enLabel), false, `English footer label leaked: ${enLabel}`);
  }
  // Numeric Bid/Ask cell values drawn
  assert.ok(drawnStrings.includes('65'), 'Expected ask cell value 65 to be drawn');
  assert.ok(drawnStrings.includes('98'), 'Expected ask cell value 98 to be drawn');
  assert.ok(drawnStrings.includes('80'), 'Expected bid cell value 80 to be drawn');
  // Delta and total volume under bar (bar 0 total = 12+65+25+98+80+40+30+70+15+9 = 444)
  assert.ok(drawnStrings.includes('+120'), 'Expected +120 delta label under bar');
  assert.ok(drawnStrings.includes('444'), 'Expected total volume 444 under bar');

  // 2) Zoomed out far (narrow barSpacing=18): gracefully falls back to color bars without cell text
  const ctxZoomedOut = createRecordingCtx();
  const rcZoomedOut = makeRenderContext({ bars, barSpacing: 18, plotHeight: 620, priceMin: 51000, priceMax: 51800 });
  fp.draw(ctxZoomedOut, rcZoomedOut);
  const zoomedOutStrings = ctxZoomedOut.texts.map(t => t.text);
  assert.equal(zoomedOutStrings.includes('98'), false, 'Cell text should be omitted when zoomed out too far');
  assert.ok(ctxZoomedOut.rects.length > 0, 'Color bars should still be drawn when zoomed out');
});

test('R08: chart-workspace hides/restores base series and barSpacing across toggle, symbol change, and split cells', async () => {
  const createStyleSeries = (upColor, downColor) => {
    const style = { upColor, downColor, bodyVisible: true, borderVisible: true, wickVisible: true };
    const bars = Array.from({ length: 30 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 51200 + i * 10,
      high: 51260 + i * 10,
      low: 51180 + i * 10,
      close: 51240 + i * 10,
      volume: 100,
    }));
    const scaleOptions = { autoScale: true, mode: 'linear', invertScale: false, minMove: 10, marginBottom: 0.1 };
    const priceScale = {
      options: scaleOptions,
      range: () => ({ min: 51050, max: 51800 }),
      setOptions(p) { Object.assign(scaleOptions, p); },
    };
    return {
      style,
      priceScale,
      series: {
        getData: () => bars,
        priceScale: () => priceScale,
        applyOptions(patch) { Object.assign(style, patch); },
      },
    };
  };

  const makeCell = (id, sym, upColor, downColor) => {
    const { style, priceScale, series } = createStyleSeries(upColor, downColor);
    const added = [];
    const removed = [];
    const listeners = new Map();
    const timeScale = {
      barSpacing: 14,
      setBarSpacing(v) { this.barSpacing = v; },
      subscribeVisibleLogicalRangeChange() { return () => {}; },
    };
    const widget = {
      isDestroyed: false,
      series,
      chartType: () => 'candlestick',
      symbol: () => sym,
      exchange: () => 'crypto',
      interval: () => '1m',
      setSymbol() {},
      setInterval() {},
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
        return () => listeners.get(ev).delete(fn);
      },
      emit(ev, payload) {
        for (const fn of listeners.get(ev) ?? []) fn(payload);
      },
      chart: {
        isDestroyed: false,
        paneSize: () => ({ width: 1100, height: 640 }),
        primarySeriesInfo: () => ({ type: 'candlestick', style: { ...style } }),
        timeScale: () => timeScale,
        addPrimitive: (p) => added.push(p),
        removePrimitive: (p) => removed.push(p),
        setVisibleLogicalRange() {},
        getVisibleLogicalRange: () => ({ from: 15, to: 30 }),
        on: () => () => {},
        setTimezone() {},
      },
    };
    const el = {
      style: {},
      dataset: {},
      clientWidth: 1100,
      clientHeight: 640,
      children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      querySelector: () => null,
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1100, bottom: 640, width: 1100, height: 640 }),
    };
    return { cell: { id, element: el, widget }, style, timeScale, added, removed };
  };

  const c1 = makeCell('cell-1', 'BTCUSDT', '#00cc88', '#ff4466');
  const c2 = makeCell('cell-2', 'ETHUSDT', '#22aaee', '#dd5577');
  let activeId = 'cell-1';
  const grid = {
    isDestroyed: false,
    ready: Promise.resolve(),
    cells: () => [c1.cell, c2.cell],
    active: () => (activeId === 'cell-1' ? c1.cell : c2.cell),
    on: () => () => {},
    layout: () => ({ rows: 1, columns: 2, preset: '1x2', rowWeights: [1], columnWeights: [0.5, 0.5] }),
    linkOptions: () => ({ viewport: false, crosshair: false, symbol: false, interval: false }),
    setPreset() {},
    setLinks() {},
    getWorkspace: () => ({ kind: 'workspace', version: 1, layout: { rows: 1, columns: 2, preset: '1x2' }, panes: [] }),
    applyWorkspace: () => ({ applied: true }),
    destroy() { this.isDestroyed = true; },
  };

  const ws = createChartWorkspace({
    container: c1.cell.element,
    storage: null,
    createGrid: () => grid,
  });

  try {
    await ws.ready;
    // Enable footprint on cell-1 only
    assert.equal(ws.toggleFootprint(true), true);
    assert.equal(c1.style.bodyVisible, false);
    assert.equal(c1.style.wickVisible, false);
    assert.equal(c1.style.upColor, '#00cc88');
    assert.ok(c1.timeScale.barSpacing >= FOOTPRINT_AUTO_MIN_BAR_SPACING);
    // Cell-2 in split screen remains unaffected
    assert.equal(c2.style.bodyVisible, true);
    assert.equal(c2.timeScale.barSpacing, 14);

    // Primitive has showCandle: true (thin left-side OHLC) while keeping R5 options
    const opts = c1.added[0].options();
    assert.equal(opts.showCandle, true);
    assert.equal(opts.minTextHeight, 14);

    // Symbol change while footprint ON keeps base series hidden
    c1.cell.widget.emit('symbol', {});
    assert.equal(c1.style.bodyVisible, false);

    // Disable footprint on cell-1 -> restores original candle visibility, colors, and barSpacing
    assert.equal(ws.toggleFootprint(false), false);
    assert.equal(c1.style.bodyVisible, true);
    assert.equal(c1.style.borderVisible, true);
    assert.equal(c1.style.wickVisible, true);
    assert.equal(c1.style.upColor, '#00cc88');
    assert.equal(c1.style.downColor, '#ff4466');
    assert.equal(c1.timeScale.barSpacing, 14);
  } finally {
    ws.destroy();
  }
});
