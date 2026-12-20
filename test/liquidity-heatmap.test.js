import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';

function makeColumn(observedMs, seq, kb = 100, mid = 105, wallOffset = 5) {
  const v = new Float32Array(20);
  for (let i = 0; i < v.length; i++) {
    v[i] = i === wallOffset ? 1000 : 10 + (i % 4);
  }
  return { observed: observedMs, seq, kb, v, mid };
}

function makeFakeCtx() {
  const rects = [];
  let fillStyle = '#000000';
  return {
    rects,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val) {
      fillStyle = val;
    },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle });
    },
  };
}

function makeFakeRc({
  bars,
  barSpacing = 12,
  panOffsetPx = 0,
  plotWidth = 800,
  plotHeight = 400,
  minPrice = 95,
  maxPrice = 125,
}) {
  const stepX = barSpacing;
  return {
    plotWidth,
    plotHeight,
    dpr: 1,
    bars: () => bars,
    timeScale: {
      barSpacing,
      indexToX(index) {
        return 60 + index * stepX + panOffsetPx;
      },
      visibleRange() {
        return { from: 0, to: Math.max(0, bars.length - 1) };
      },
    },
    priceScale: {
      priceToCoordinate(price) {
        const ratio = (price - minPrice) / (maxPrice - minPrice);
        return plotHeight - ratio * plotHeight;
      },
    },
  };
}

test('primitive contract: zOrder, autoscaleInfo, attached/detached, lifecycle methods', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
  assert.equal(prim.zOrder(), 'bottom');
  assert.equal(prim.autoscaleInfo(), null);
  assert.equal(prim.getColumnCount(), 0);
  assert.equal(prim.getCollectedSince(), null);

  let updates = 0;
  prim.attached({ requestUpdate: () => { updates++; } });

  const t0 = 1700000000000;
  prim.setHistory([
    makeColumn(t0 + 500, 2),
    makeColumn(t0, 1),
  ], 1);

  assert.equal(prim.getColumnCount(), 2);
  assert.equal(prim.getCollectedSince(), t0);
  assert.equal(updates, 1);

  prim.pushColumn(makeColumn(t0 + 1000, 3), 1);
  assert.equal(prim.getColumnCount(), 3);
  assert.equal(prim.getCollectedSince(), t0);
  assert.equal(updates, 2);

  prim.clear();
  assert.equal(prim.getColumnCount(), 0);
  assert.equal(prim.getCollectedSince(), null);
  assert.equal(updates, 3);

  prim.detached();
  prim.pushColumn(makeColumn(t0 + 2000, 4), 1);
  assert.equal(updates, 3);
});

test('createLiquidityHeatmapController exposes primitive and state helpers', () => {
  const ctrl = createLiquidityHeatmapController({ bucket: 2 });
  assert.equal(ctrl.primitive.zOrder(), 'bottom');
  assert.equal(ctrl.getColumnCount(), 0);
  assert.equal(ctrl.getCollectedSince(), null);

  const t0 = 1700000060000;
  ctrl.pushColumn(makeColumn(t0, 1), 2);
  assert.equal(ctrl.getColumnCount(), 1);
  assert.equal(ctrl.getCollectedSince(), t0);

  ctrl.destroy();
  assert.equal(ctrl.getColumnCount(), 0);
  assert.equal(ctrl.getCollectedSince(), null);
});

test('draw() aligns columns to candle time intervals, splits sub-columns, and respects zoom/pan', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
  const bar0Time = 1700000000; // UTC sec
  const bar1Time = 1700000060;
  const bar2Time = 1700000120;
  const bars = [
    { time: bar0Time, open: 104, high: 112, low: 100, close: 108 },
    { time: bar1Time, open: 108, high: 115, low: 103, close: 110 },
    { time: bar2Time, open: 110, high: 118, low: 105, close: 114 },
  ];

  // Warm up 10 columns so StableProcessor cut-offs settle, with 2 columns inside bar1
  const cols = [];
  for (let i = 0; i < 8; i++) {
    cols.push(makeColumn((bar0Time + i * 5) * 1000, i + 1, 100, 106, 6));
  }
  // Exactly 2 columns inside bar1 [bar1Time, bar2Time)
  cols.push(makeColumn((bar1Time + 10) * 1000, 9, 100, 108, 8));
  cols.push(makeColumn((bar1Time + 35) * 1000, 10, 100, 108, 8));
  prim.setHistory(cols, 1);

  // 1. Zoomed in (barSpacing = 20 >= 4): bar1's 2 columns split into 2 sub-columns of width 10
  const ctxZoomIn = makeFakeCtx();
  const rcZoomIn = makeFakeRc({ bars, barSpacing: 20, panOffsetPx: 0 });
  prim.draw(ctxZoomIn, rcZoomIn);

  assert.ok(ctxZoomIn.rects.length > 0, 'expected non-background fillRect calls');
  for (const r of ctxZoomIn.rects) {
    assert.match(r.fillStyle, /^rgba\(\d+,\d+,\d+,0\.\d+\)$/);
  }

  const bar1Center = rcZoomIn.timeScale.indexToX(1);
  const bar1Left = bar1Center - 10;
  const bar1Rects = ctxZoomIn.rects.filter((r) => r.x >= bar1Left - 1e-6 && r.x < bar1Left + 20);
  const uniqueSubXs = [...new Set(bar1Rects.map((r) => Math.round(r.x * 100) / 100))].sort((a, b) => a - b);
  assert.deepEqual(uniqueSubXs, [bar1Left, bar1Left + 10]);
  assert.ok(bar1Rects.every((r) => Math.abs(r.w - 10) < 1e-6));

  // 2. Pan right by +45 px: bar1 rectangles shift by exact +45 px
  const ctxPanned = makeFakeCtx();
  const rcPanned = makeFakeRc({ bars, barSpacing: 20, panOffsetPx: 45 });
  prim.draw(ctxPanned, rcPanned);
  const pannedBar1Left = rcPanned.timeScale.indexToX(1) - 10;
  const pannedBar1Rects = ctxPanned.rects.filter((r) => r.x >= pannedBar1Left - 1e-6 && r.x < pannedBar1Left + 20);
  const pannedXs = [...new Set(pannedBar1Rects.map((r) => Math.round(r.x * 100) / 100))].sort((a, b) => a - b);
  assert.deepEqual(pannedXs, [bar1Left + 45, bar1Left + 10 + 45]);

  // 3. Zoomed out (barSpacing = 3 < 4): multiple columns inside bar1 merge into one representative column
  const ctxZoomOut = makeFakeCtx();
  const rcZoomOut = makeFakeRc({ bars, barSpacing: 3, panOffsetPx: 0 });
  prim.draw(ctxZoomOut, rcZoomOut);
  const zoomOutBar1Left = rcZoomOut.timeScale.indexToX(1) - 1.5;
  const zoomOutBar1Rects = ctxZoomOut.rects.filter((r) => r.x >= zoomOutBar1Left - 1e-6 && r.x < zoomOutBar1Left + 3);
  const zoomOutXs = [...new Set(zoomOutBar1Rects.map((r) => Math.round(r.x * 100) / 100))];
  assert.deepEqual(zoomOutXs, [zoomOutBar1Left]);
  assert.ok(zoomOutBar1Rects.every((r) => Math.abs(r.w - 3) < 1e-6));
});

test('draw() supports openalgo-charts PriceScale.priceToY, enforces min hPx >= 2, and updates getDebugStats()', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
  const bar0Time = 1700000000;
  const bar1Time = 1700000060;
  const bars = [
    { time: bar0Time, open: 104, high: 112, low: 100, close: 108 },
    { time: bar1Time, open: 108, high: 115, low: 103, close: 110 },
  ];

  const cols = [];
  for (let i = 0; i < 8; i++) {
    cols.push(makeColumn((bar0Time + i * 5) * 1000, i + 1, 100, 106, 6));
  }
  prim.setHistory(cols, 1);

  class MockOpenAlgoPriceScale {
    constructor(minPrice, maxPrice, plotHeight) {
      this._min = minPrice;
      this._max = maxPrice;
      this._h = plotHeight;
    }
    priceToY(price) {
      const ratio = (price - this._min) / (this._max - this._min);
      return this._h - ratio * this._h;
    }
  }

  const ctx = makeFakeCtx();
  const plotHeight = 40; // compressed height so |yB - yA| < 2 per bucket (range 400 -> 0.1px/bucket)
  const rc = {
    plotWidth: 800,
    plotHeight,
    dpr: 1,
    bars: () => bars,
    timeScale: {
      barSpacing: 12,
      indexToX: (index) => 60 + index * 12,
      visibleRange: () => ({ from: 0, to: 1 }),
    },
    priceScale: new MockOpenAlgoPriceScale(0, 400, plotHeight),
  };

  prim.draw(ctx, rc);
  const stats = prim.getDebugStats();
  assert.ok(ctx.rects.length > 0, 'expected draw() to render using priceToY');
  assert.ok(stats.drawRectCount > 0, 'expected getDebugStats().drawRectCount > 0');
  assert.equal(stats.drawRectCount, ctx.rects.length);
  assert.equal(stats.columns, 8);
  assert.equal(stats.bucket, 1);
  assert.equal(stats.collectedSince, bar0Time * 1000);
  assert.ok(ctx.rects.every((r) => r.h >= 2), 'expected minimum cell height hPx >= 2');
});

test('setHistory() and pushColumn() normalize Array and JSON-serialized object col.v to Float32Array', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
  const bar0Time = 1700000000;
  const bar1Time = 1700000060;
  const bars = [
    { time: bar0Time, open: 104, high: 112, low: 100, close: 108 },
    { time: bar1Time, open: 108, high: 115, low: 103, close: 110 },
  ];

  // Simulate JSON-serialized Float32Array ({ "0": ..., "1": ... }) and plain Array
  const historyCols = [];
  for (let i = 0; i < 6; i++) {
    const raw = makeColumn((bar0Time + i * 5) * 1000, i + 1, 100, 106, 6);
    if (i % 2 === 0) {
      historyCols.push(JSON.parse(JSON.stringify(raw)));
    } else {
      historyCols.push({ ...raw, v: Array.from(raw.v) });
    }
  }
  prim.setHistory(historyCols, 1);

  const liveObjCol = JSON.parse(JSON.stringify(makeColumn((bar1Time + 10) * 1000, 7, 100, 108, 8)));
  const liveArrCol = { ...makeColumn((bar1Time + 20) * 1000, 8, 100, 108, 8), v: Array.from(makeColumn(0, 0).v) };
  prim.pushColumn(liveObjCol, 1);
  prim.pushColumn(liveArrCol, 1);

  const ctx = makeFakeCtx();
  const rc = makeFakeRc({ bars, barSpacing: 16 });
  // Replace priceToCoordinate with priceToY to mirror openalgo-charts runtime
  rc.priceScale = {
    priceToY(price) {
      const ratio = (price - 95) / (125 - 95);
      return 400 - ratio * 400;
    },
  };

  prim.draw(ctx, rc);
  const stats = prim.getDebugStats();
  assert.equal(stats.columns, 8);
  assert.ok(stats.drawRectCount > 0, 'expected normalized columns to draw rectangles');
  assert.equal(stats.drawRectCount, ctx.rects.length);
});
