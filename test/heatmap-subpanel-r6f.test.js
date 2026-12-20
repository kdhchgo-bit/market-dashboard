import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCvdSeries,
  drawVolumeCvdSubpanel,
} from '../src/heatmap-subpanel.js';

function makeFullMockCtx() {
  const rects = [];
  const lineOps = [];
  const arcs = [];
  const fills = [];
  const texts = [];
  const strokes = [];
  let saved = 0;
  let restored = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap = 'butt';
  let font = '10px sans-serif';
  let textAlign = 'start';
  let textBaseline = 'alphabetic';

  return {
    rects,
    lineOps,
    arcs,
    fills,
    texts,
    strokes,
    get saved() { return saved; },
    get restored() { return restored; },
    get fillStyle() { return fillStyle; },
    set fillStyle(v) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v) { strokeStyle = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v) { lineWidth = v; },
    get lineCap() { return lineCap; },
    set lineCap(v) { lineCap = v; },
    get font() { return font; },
    set font(v) { font = v; },
    get textAlign() { return textAlign; },
    set textAlign(v) { textAlign = v; },
    get textBaseline() { return textBaseline; },
    set textBaseline(v) { textBaseline = v; },
    save() { saved++; },
    restore() { restored++; },
    beginPath() { lineOps.push({ op: 'beginPath' }); },
    rect() {},
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle });
    },
    moveTo(x, y) {
      lineOps.push({ op: 'moveTo', x, y, strokeStyle, lineWidth });
    },
    lineTo(x, y) {
      lineOps.push({ op: 'lineTo', x, y, strokeStyle, lineWidth });
    },
    arc(cx, cy, r, startAngle, endAngle) {
      arcs.push({ cx, cy, r, startAngle, endAngle });
    },
    fill() {
      fills.push({ fillStyle });
    },
    stroke() {
      strokes.push({ strokeStyle, lineWidth, lineCap });
    },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fillStyle, font, textAlign, textBaseline });
    },
  };
}

test('computeCvdSeries: aggregates buy/sell volumes, delta, and cumulative cvd', () => {
  assert.deepEqual(computeCvdSeries(), []);
  const series = computeCvdSeries([
    { t: 60_000, buyVol: 15, sellVol: 5 },
    { t: 120_000, buyVol: 4, sellVol: 14 },
    { t: 180_000, buyVol: 20.5, sellVol: 0.25 },
  ]);

  assert.equal(series.length, 3);
  assert.deepEqual(series[0], { t: 60_000, buyVol: 15, sellVol: 5, totalVol: 20, delta: 10, cvd: 10 });
  assert.deepEqual(series[1], { t: 120_000, buyVol: 4, sellVol: 14, totalVol: 18, delta: -10, cvd: 0 });
  assert.deepEqual(series[2], { t: 180_000, buyVol: 20.5, sellVol: 0.25, totalVol: 20.75, delta: 20.25, cvd: 20.25 });
});

test('drawVolumeCvdSubpanel: showVolume=false hides volume bars while keeping CVD line and gauge', () => {
  const ctx = makeFullMockCtx();
  const series = computeCvdSeries([
    { t: 10, buyVol: 10, sellVol: 2 },
    { t: 20, buyVol: 8, sellVol: 4 },
  ]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => t * 5,
    x: 0,
    y: 100,
    width: 300,
    height: 100,
    showVolume: false,
    showCvd: true,
    showGauge: true,
  });

  assert.deepEqual(res, { barsDrawn: 0, pointsDrawn: 2 });
  assert.equal(ctx.rects.length, 1); // background rect only
  assert.equal(ctx.lineOps.filter((o) => o.op === 'moveTo').length, 1);
  assert.equal(ctx.lineOps.filter((o) => o.op === 'lineTo').length, 1);
  assert.ok(ctx.arcs.length >= 2);
  assert.ok(ctx.texts.some((t) => t.text === 'CVD'));
});

test('drawVolumeCvdSubpanel: showCvd=false hides CVD line and gauge even when showGauge=true', () => {
  const ctx = makeFullMockCtx();
  const series = computeCvdSeries([
    { t: 10, buyVol: 10, sellVol: 5 },
    { t: 20, buyVol: 6, sellVol: 4 },
  ]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => t * 5,
    x: 0,
    y: 100,
    width: 300,
    height: 100,
    showVolume: true,
    showCvd: false,
    showGauge: true,
  });

  assert.deepEqual(res, { barsDrawn: 2, pointsDrawn: 0 });
  assert.equal(ctx.rects.length, 5); // 1 bg + 2 buy + 2 sell
  assert.equal(ctx.lineOps.filter((o) => o.op === 'moveTo').length, 0);
  assert.equal(ctx.arcs.length, 0);
  assert.equal(ctx.texts.length, 0);
});

test('drawVolumeCvdSubpanel: showGauge=true draws bottom-right circular CVD gauge and showGauge=false disables it', () => {
  const posSeries = computeCvdSeries([
    { t: 10, buyVol: 1100, sellVol: 18.54 },
  ]);

  const ctxWithGauge = makeFullMockCtx();
  drawVolumeCvdSubpanel(ctxWithGauge, posSeries, {
    timeToX: (t) => t * 5,
    x: 20,
    y: 200,
    width: 400,
    height: 120,
    showGauge: true,
  });

  // Gauge sits in bottom-right quadrant of [20..420, 200..320]
  assert.ok(ctxWithGauge.arcs.length >= 3);
  for (const a of ctxWithGauge.arcs) {
    assert.ok(a.cx > 220 && a.cx < 420, `gauge cx=${a.cx} in right half`);
    assert.ok(a.cy > 260 && a.cy < 320, `gauge cy=${a.cy} in bottom half`);
  }
  assert.equal(ctxWithGauge.texts[0].text, 'CVD');
  assert.equal(ctxWithGauge.texts[1].text, '1081.46');
  assert.ok(ctxWithGauge.strokes.some((s) => s.strokeStyle === '#22c55e'));

  // Negative CVD uses red progress arc
  const negSeries = computeCvdSeries([
    { t: 10, buyVol: 5, sellVol: 30 },
  ]);
  const ctxNeg = makeFullMockCtx();
  drawVolumeCvdSubpanel(ctxNeg, negSeries, {
    timeToX: (t) => t * 5,
    x: 0,
    y: 0,
    width: 400,
    height: 120,
    showGauge: true,
  });
  assert.equal(ctxNeg.texts[1].text, '-25');
  assert.ok(ctxNeg.strokes.some((s) => s.strokeStyle === '#ef4444'));

  // showGauge=false suppresses arcs and text
  const ctxNoGauge = makeFullMockCtx();
  drawVolumeCvdSubpanel(ctxNoGauge, posSeries, {
    timeToX: (t) => t * 5,
    x: 20,
    y: 200,
    width: 400,
    height: 120,
    showGauge: false,
  });
  assert.equal(ctxNoGauge.arcs.length, 0);
  assert.equal(ctxNoGauge.texts.length, 0);
});

test('drawVolumeCvdSubpanel: displayPeriodMin filters series to trailing minutes window', () => {
  const base = 1_700_000_000_000;
  const series = computeCvdSeries([
    { t: base - 10 * 60_000, buyVol: 10, sellVol: 2 }, // 10m ago
    { t: base - 6 * 60_000, buyVol: 12, sellVol: 3 },  // 6m ago
    { t: base - 4 * 60_000, buyVol: 8, sellVol: 1 },   // 4m ago
    { t: base - 1 * 60_000, buyVol: 5, sellVol: 2 },   // 1m ago
    { t: base, buyVol: 7, sellVol: 1 },                // latest
  ]);

  const timeToX = (t) => 100 + ((t - (base - 10 * 60_000)) / 60_000) * 20;

  // displayPeriodMin=5 -> only last 3 buckets (4m, 1m, 0m)
  const ctx5m = makeFullMockCtx();
  const res5m = drawVolumeCvdSubpanel(ctx5m, series, {
    timeToX,
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    displayPeriodMin: 5,
  });
  assert.deepEqual(res5m, { barsDrawn: 3, pointsDrawn: 3 });

  // displayPeriodMin=0 -> all 5 buckets
  const ctxAll = makeFullMockCtx();
  const resAll = drawVolumeCvdSubpanel(ctxAll, series, {
    timeToX,
    x: 0,
    y: 0,
    width: 400,
    height: 100,
    displayPeriodMin: 0,
  });
  assert.deepEqual(resAll, { barsDrawn: 5, pointsDrawn: 5 });
});
