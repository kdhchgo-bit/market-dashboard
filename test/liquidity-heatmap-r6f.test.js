import test from 'node:test';
import assert from 'node:assert/strict';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';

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

test('R3-M01: pushing a column with a changed bucket clears old _columns/_results and updates getDebugStats().bucket', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1700000000000;

  prim.pushColumn(makeColumn(t0, 1, 100, 105), 1);
  prim.pushColumn(makeColumn(t0 + 250, 2, 100, 105), 1);

  assert.equal(prim.getColumnCount(), 2);
  assert.equal(prim._columns.length, 2);
  assert.equal(prim._results.length, 2);
  assert.equal(prim.getDebugStats().bucket, 1);

  prim.pushColumn(makeColumn(t0 + 500, 3, 20, 105), 5);

  assert.equal(prim.getColumnCount(), 1);
  assert.equal(prim._columns.length, 1);
  assert.equal(prim._results.length, 1);
  assert.equal(prim._columns[0].observed, t0 + 500);
  assert.equal(prim.getDebugStats().bucket, 5);
});

test('R3-M03: setHistory and pushColumn accept DataView for col.v without throwing TypeError', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1700000000000;

  const buf1 = new ArrayBuffer(20 * 4);
  const dv1 = new DataView(buf1);
  for (let i = 0; i < 20; i++) {
    dv1.setFloat32(i * 4, i === 5 ? 1000 : 10 + i, true);
  }

  assert.doesNotThrow(() => {
    prim.setHistory([{ observed: t0, seq: 1, kb: 100, v: dv1, mid: 105 }], 1);
  });
  assert.equal(prim.getColumnCount(), 1);
  assert.ok(prim._columns[0].v instanceof Float32Array);

  const buf2 = new ArrayBuffer(20 * 4);
  const dv2 = new DataView(buf2);
  for (let i = 0; i < 20; i++) {
    dv2.setFloat32(i * 4, i === 6 ? 800 : 12 + i, true);
  }

  assert.doesNotThrow(() => {
    prim.pushColumn({ observed: t0 + 250, seq: 2, kb: 100, v: dv2, mid: 105 }, 1);
  });
  assert.equal(prim.getColumnCount(), 2);
  assert.ok(prim._columns[1].v instanceof Float32Array);
});

test('Temporal carry-forward: visible bar after firstColObserved with 0 columns carries forward previous non-empty column', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const tBaseSec = 1700000000;
  const bars = [
    { time: tBaseSec, open: 104, high: 106, low: 103, close: 105 },
    { time: tBaseSec + 60, open: 105, high: 107, low: 104, close: 106 },
    { time: tBaseSec + 120, open: 106, high: 108, low: 105, close: 107 },
  ];

  // Only bar 0 has a column; bars 1 and 2 are after firstColObserved and have 0 columns
  prim.setHistory([makeColumn(tBaseSec * 1000, 1, 100, 105, 5)], 1);

  const ctx = makeFakeCtx();
  const rc = makeFakeRc({ bars, barSpacing: 12, plotWidth: 800, plotHeight: 400 });
  prim.draw(ctx, rc);

  const stats = prim.getDebugStats();
  assert.ok(stats.drawRectCount > 0, 'drawRectCount should be > 0');

  // Bar 1 xLeft = 60 + 1*12 - 6 = 66, Bar 2 xLeft = 60 + 2*12 - 6 = 78
  const bar1CellRects = ctx.rects.filter((r) => Math.abs(r.x - 66) < 0.5 && r.h < 400);
  const bar2CellRects = ctx.rects.filter((r) => Math.abs(r.x - 78) < 0.5 && r.h < 400);
  assert.ok(bar1CellRects.length > 0, 'bar 1 should render carried-forward heatmap cells');
  assert.ok(bar2CellRects.length > 0, 'bar 2 should render carried-forward heatmap cells');
});

test('Settings: setSettings updates palette/cutoffs/logScale/displayPeriodMin and showHeatmap=false skips raster rects', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const tBaseSec = 1700000000;
  const bars = [
    { time: tBaseSec, open: 104, high: 106, low: 103, close: 105 },
    { time: tBaseSec + 60, open: 105, high: 107, low: 104, close: 106 },
  ];
  prim.setHistory([
    makeColumn(tBaseSec * 1000, 1, 100, 105, 5),
    makeColumn((tBaseSec + 60) * 1000, 2, 100, 106, 6),
  ], 1);

  const rc = makeFakeRc({ bars, barSpacing: 12, plotWidth: 800, plotHeight: 400 });

  // Apply non-default rendering settings with showHeatmap: true first
  const activeSettings = prim.setSettings({
    palette: 'mono',
    lowCutoffPct: 20,
    highCutoffPct: 90,
    logScale: false,
    displayPeriodMin: 15,
    showHeatmap: true,
  });
  assert.equal(activeSettings.palette, 'mono');
  assert.equal(activeSettings.lowCutoffPct, 20);
  assert.equal(activeSettings.highCutoffPct, 90);
  assert.equal(activeSettings.logScale, false);
  assert.equal(activeSettings.displayPeriodMin, 15);
  assert.equal(activeSettings.showHeatmap, true);

  const ctxVisible = makeFakeCtx();
  prim.draw(ctxVisible, rc);
  assert.ok(ctxVisible.rects.length > 0, 'showHeatmap=true should draw raster rects');
  assert.ok(prim.getDebugStats().drawRectCount > 0);

  // Now set showHeatmap: false and verify raster rects are skipped
  const hiddenSettings = prim.setSettings({
    palette: 'mono',
    lowCutoffPct: 20,
    highCutoffPct: 90,
    logScale: false,
    displayPeriodMin: 15,
    showHeatmap: false,
  });
  assert.equal(hiddenSettings.showHeatmap, false);

  const ctxHidden = makeFakeCtx();
  prim.draw(ctxHidden, rc);
  assert.equal(ctxHidden.rects.length, 0, 'showHeatmap=false should skip raster rects');
  assert.equal(prim.getDebugStats().drawRectCount, 0);
});
