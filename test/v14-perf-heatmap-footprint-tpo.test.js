import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  buildFieldPalette,
  computeFieldScale,
  createXToTime,
  renderHeatmapField,
} from '../src/heatmap-field.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import { TradingViewFootprint } from '../src/footprint-view.js';
import { DEFAULT_FOOTPRINT_SETTINGS, normalizeFootprintSettings, toFootprintPrimitiveOptions } from '../src/footprint-settings.js';
import { createTpoPrimitive } from '../src/tpo.js';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

function makeMock2dContext({ withCanvas = false, trackOps = false } = {}) {
  const ops = [];
  let measureCalls = 0;
  let saveCalls = 0;
  let fillRectCalls = 0;
  let fillTextCalls = 0;
  let drawImageCalls = 0;
  const ctx = {
    font: '10px sans-serif',
    fillStyle: '#ffffff',
    strokeStyle: '#ffffff',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    canvas: withCanvas ? { width: 1200, height: 700 } : undefined,
    save() { saveCalls++; if (trackOps) ops.push({ type: 'save' }); },
    restore() { if (trackOps) ops.push({ type: 'restore' }); },
    scale() {},
    setTransform() {},
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
    clearRect() {},
    beginPath() {},
    rect() {},
    roundRect() {},
    clip() {},
    fill() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    setLineDash() {},
    fillRect(x, y, w, h) {
      fillRectCalls++;
      if (trackOps) ops.push({ type: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, alpha: this.globalAlpha });
    },
    strokeRect() {},
    fillText(text, x, y, maxWidth) {
      fillTextCalls++;
      if (trackOps) ops.push({ type: 'fillText', text: String(text), x, y, maxWidth, font: this.font, fillStyle: this.fillStyle, alpha: this.globalAlpha });
    },
    strokeText() {},
    measureText(text) {
      measureCalls++;
      const str = String(text ?? '');
      const m = /(\d+(?:\.\d+)?)px/.exec(String(this.font || ''));
      const px = m ? Number(m[1]) : 10;
      return { width: str.length * px * 0.6 };
    },
    drawImage() { drawImageCalls++; },
    getCounts() {
      return { measureCalls, saveCalls, fillRectCalls, fillTextCalls, drawImageCalls };
    },
    resetCounts() {
      measureCalls = 0;
      saveCalls = 0;
      fillRectCalls = 0;
      fillTextCalls = 0;
      drawImageCalls = 0;
      ops.length = 0;
    },
    ops,
  };
  return ctx;
}

test('V14-1: renderHeatmapField linear fast path matches incremental output bit-for-bit and stays under budget', () => {
  const mid = 95000;
  const bids = [];
  const asks = [];
  for (let i = 1; i <= 200; i++) {
    bids.push([Number((mid - i * 1).toFixed(2)), 1.5 + (i % 11) * 0.6]);
    asks.push([Number((mid + i * 1).toFixed(2)), 1.5 + (i % 9) * 0.7]);
  }
  const wide = buildWideDepthColumn({
    bids, asks, t: 1700000000000, bucket: 0.5, nearLevels: 120,
    minHalfRangePct: 0.02, farStepMult: 5, farDistanceRatio: 0.02, maxDistanceRatio: 0.15, coverNearGap: true,
  });

  const t0 = 1700000000000;
  const cols = [];
  for (let i = 0; i < 400; i++) {
    cols.push({ observed: t0 + i * 1000, bucket: wide.bucket, kb: wide.kb, v: wide.v, far: wide.far, mid });
  }
  const bars = [];
  for (let i = 0; i < 60; i++) {
    bars.push({ time: Math.floor(t0 / 1000) - 300 + i * 60 });
  }

  const imgW = 500;
  const imgH = 600;
  const imgFull = { width: imgW, height: imgH, data: new Uint8ClampedArray(imgW * imgH * 4) };
  const imgInc = { width: imgW, height: imgH, data: new Uint8ClampedArray(imgW * imgH * 4) };
  const stepsBuffer = new Uint8Array(imgH);
  const timeScale = { indexToX: (idx) => idx * 16 };
  const priceToY = (p) => (1 - (p - 92000) / 6000) * 600;
  const xToTime = createXToTime(bars, timeScale, 16, 60, 0);
  const scale = computeFieldScale(cols, { startIdx: 0, endIdx: cols.length - 1, bucket: wide.bucket, priceMin: 92000, priceMax: 98000 });
  const palette = buildFieldPalette();
  const currentPalette = buildFieldPalette(undefined, 0.4);

  const opts = {
    bucket: wide.bucket, xToTime, priceToY, priceMin: 92000, priceMax: 98000,
    dpr: 1, scale, palette, currentPalette,
    mapping: { gain: 1, gamma: 0.85, lowT: 0, highT: 1 },
    showCurrentBook: true,
    lastBarStartMs: bars[bars.length - 1].time * 1000,
    stepsBuffer,
  };

  const initStats = renderHeatmapField(imgInc, { ...opts, columns: cols });
  const newCol = {
    observed: t0 + 400 * 1000,
    bucket: wide.bucket,
    kb: wide.kb,
    v: wide.v.map((x, idx) => (idx % 4 === 0 ? x * 1.4 : x)),
    far: wide.far,
    mid,
  };
  const nextCols = [...cols, newCol];
  renderHeatmapField(imgFull, { ...opts, columns: nextCols });

  const prevLast = cols[cols.length - 1].observed;
  let lo = 0;
  let hi = imgW;
  while (lo < hi) {
    const midBin = (lo + hi) >>> 1;
    if (xToTime((midBin + 1) * 2) <= prevLast) lo = midBin + 1;
    else hi = midBin;
  }
  const tailStart = Math.max(0, lo - 1);
  const dirtyRanges = initStats.currentBins > 0
    ? [[0, initStats.currentBins], [tailStart, imgW]]
    : [[tailStart, imgW]];

  const tStart = performance.now();
  renderHeatmapField(imgInc, { ...opts, columns: nextCols, dirtyRanges });
  const elapsedMs = performance.now() - tStart;

  assert.deepEqual(imgInc.data, imgFull.data, 'incremental fast-path pixels must match full repaint bit-for-bit');
  assert.ok(elapsedMs < 16.67, `incremental repaint must stay under 60fps budget (got ${elapsedMs.toFixed(2)}ms)`);
});

test('V14-2: LiquidityHeatmapPrimitive._drawField uses dirty-rect putImageData on incremental ticks', () => {
  const putCalls = [];
  const origOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return {
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (...args) => putCalls.push(args),
      };
    }
  };

  try {
    const hm = new LiquidityHeatmapPrimitive({ field: true, bucket: 1, showLadder: false, showBubbles: false });
    const t0 = 1700000000000;
    const bars = [];
    for (let i = 0; i < 30; i++) bars.push({ time: Math.floor(t0 / 1000) + i * 60 });
    for (let i = 0; i < 25; i++) {
      hm.pushColumn({
        observed: t0 + i * 60000,
        bucket: 1,
        kb: 94980,
        v: new Float32Array(40).fill(5 + (i % 5)),
        mid: 95000,
      }, 1);
    }

    const ctx = makeMock2dContext({ withCanvas: true });
    const rc = {
      dpr: 1,
      plotWidth: 600,
      plotHeight: 400,
      bars: () => bars,
      timeScale: {
        barSpacing: 20,
        visibleRange: () => ({ from: 0, to: 29 }),
        indexToX: (idx) => idx * 20 + 10,
      },
      priceScale: {
        priceToY: (p) => (1 - (p - 94900) / 200) * 400,
        coordinateToPrice: (y) => 94900 + (1 - y / 400) * 200,
      },
    };

    // First draw: full putImageData (3 args)
    hm.draw(ctx, rc);
    assert.equal(putCalls.length, 1);
    assert.equal(putCalls[0].length, 3, 'initial full draw should upload entire imageData');

    // Incremental tick: dirty-rect putImageData (7 args)
    putCalls.length = 0;
    hm.pushColumn({
      observed: t0 + 25 * 60000,
      bucket: 1,
      kb: 94980,
      v: new Float32Array(40).fill(5.01),
      mid: 95000,
    }, 1);
    hm.draw(ctx, rc);
    assert.ok(putCalls.length >= 1, 'incremental tick should call putImageData');
    assert.ok(putCalls.every((args) => args.length === 7), 'incremental tick must upload only dirty rects');
    const totalDirtyW = putCalls.reduce((sum, args) => sum + args[5], 0);
    assert.ok(totalDirtyW < 300, `dirty upload width (${totalDirtyW}) must be smaller than full image width (300)`);
  } finally {
    globalThis.OffscreenCanvas = origOffscreen;
  }
});

test('V14-3: TradingViewFootprint caches measureText widths and uses offscreen bitmap cache on unchanged frames', () => {
  const fpSettings = normalizeFootprintSettings({ cellStyle: 'profile', displayMode: 'bidask', showTable: true }, DEFAULT_FOOTPRINT_SETTINGS);
  const fp = new TradingViewFootprint({
    showCandle: true,
    font: 10,
    minTextHeight: 10,
    textColor: '#eef2f8',
    buyColor: '#1b8a7a',
    sellColor: '#b5495d',
    ...toFootprintPrimitiveOptions(fpSettings),
  });

  const baseTime = 1700000000;
  const bars = [];
  const fpBars = [];
  for (let i = 0; i < 12; i++) {
    const t = baseTime + i * 300;
    const cells = [];
    for (let k = 0; k < 12; k++) {
      cells.push({ price: 95000 + k * 10, bidVol: 12 + (k % 4) * 5, askVol: 15 + (k % 3) * 6 });
    }
    bars.push({ time: t, open: 95010, high: 95110, low: 95000, close: 95080, volume: 300 });
    fpBars.push({ time: t, open: 95010, high: 95110, low: 95000, close: 95080, delta: 24, rowSize: 10, cells });
  }
  fp.setBars(fpBars);

  const rc = {
    dpr: 1,
    plotWidth: 1000,
    plotHeight: 600,
    theme: { background: '#131722', axisText: '#d1d4dc', grid: '#2a2e39' },
    bars: () => bars,
    dataLayer: { timeToIndex: (t) => Math.round((t - baseTime) / 300) },
    timeScale: {
      barSpacing: 80,
      visibleRange: () => ({ from: 0, to: 11 }),
      indexToX: (idx) => idx * 80 + 40,
    },
    priceScale: {
      priceToY: (p) => (1 - (p - 94980) / 160) * 500,
    },
  };

  // Part A: Direct mock ctx (no canvas) verifies measureText caching across frames
  const directCtx = makeMock2dContext({ withCanvas: false });
  fp.draw(directCtx, rc);
  const firstCounts = directCtx.getCounts();
  assert.ok(firstCounts.fillTextCalls > 0, 'footprint must draw cell text');

  directCtx.resetCounts();
  fp.draw(directCtx, rc);
  const secondCounts = directCtx.getCounts();
  assert.equal(secondCounts.fillTextCalls, firstCounts.fillTextCalls, 'second frame must draw identical cell count');
  assert.ok(secondCounts.measureCalls < firstCounts.measureCalls, `cached measureText calls (${secondCounts.measureCalls}) must be lower than first frame (${firstCounts.measureCalls})`);

  // Part B: Browser-like ctx with OffscreenCanvas hits bitmap cache on unchanged redraws (e.g. pointerMove)
  let offscreenDrawCalls = 0;
  const origOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this._ctx = makeMock2dContext({ withCanvas: false });
      const origFill = this._ctx.fillText.bind(this._ctx);
      this._ctx.fillText = (...args) => { offscreenDrawCalls++; return origFill(...args); };
    }
    getContext() { return this._ctx; }
  };

  try {
    const browserCtx = makeMock2dContext({ withCanvas: true });
    fp.draw(browserCtx, rc);
    const firstOffscreen = offscreenDrawCalls;
    assert.ok(firstOffscreen > 0, 'cache miss must populate offscreen surface');
    assert.equal(browserCtx.getCounts().drawImageCalls, 1);

    // Unchanged frame (like pointerMove): must blit from offscreen with 0 cell redraws
    offscreenDrawCalls = 0;
    fp.draw(browserCtx, rc);
    assert.equal(offscreenDrawCalls, 0, 'unchanged frame must hit offscreen bitmap cache without redrawing cells');
    assert.equal(browserCtx.getCounts().drawImageCalls, 2);

    // Updating bars must invalidate bitmap cache immediately
    const nextFpBars = fpBars.slice();
    nextFpBars[nextFpBars.length - 1] = { ...nextFpBars[nextFpBars.length - 1], delta: 42 };
    fp.setBars(nextFpBars);
    fp.draw(browserCtx, rc);
    assert.ok(offscreenDrawCalls > 0, 'setBars must invalidate offscreen bitmap cache');
  } finally {
    globalThis.OffscreenCanvas = origOffscreen;
  }
});

test('V14-4: TPO renderer avoids per-block save/restore and TpoPrimitive caches static bitmap across hover moves', () => {
  const baseTime = 1700000000 - (1700000000 % 14400);
  const bars = [];
  let p = 95000;
  for (let i = 0; i < 120; i++) {
    const o = p;
    const c = o + ((i % 7) - 3) * 15;
    bars.push({ time: baseTime + i * 300, open: o, high: Math.max(o, c) + 30, low: Math.min(o, c) - 30, close: c, volume: 100 });
    p = c;
  }
  const rawTpo = computeTpoSessions(bars, { sessionInterval: '4h', periodInterval: '30m', rowMode: 'auto', tickSize: 10 });
  const tpoRes = { ...rawTpo, sessions: rawTpo.sessions.map((s) => ({ ...s, levels: s.rows || [] })) };

  // Part A: drawTpoProfiles in blocks+letters mode should not call ctx.save() per block
  const ctx = makeMock2dContext({ withCanvas: false });
  const stats = drawTpoProfiles(ctx, {
    sessions: tpoRes.sessions,
    result: tpoRes,
    priceToY: (price) => (1 - (price - 94850) / 300) * 600,
    timeToX: (t) => ((t - baseTime) / 300) * 10,
    plotWidth: 1200,
    plotHeight: 600,
    options: { displayMode: 'blocks+letters', blockWidth: 10 },
  });
  const counts = ctx.getCounts();
  assert.ok(stats.drawnBlocks > 50, `expected >50 drawn TPO blocks (got ${stats.drawnBlocks})`);
  assert.ok(counts.saveCalls < stats.drawnBlocks * 0.5, `save() calls (${counts.saveCalls}) must not scale 1:1 with drawnBlocks (${stats.drawnBlocks})`);

  // Part B: TpoPrimitive offscreen cache hits on hoverPoint changes
  let offscreenRectCalls = 0;
  const origOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this._ctx = makeMock2dContext({ withCanvas: false });
      const origRect = this._ctx.fillRect.bind(this._ctx);
      this._ctx.fillRect = (...args) => { offscreenRectCalls++; return origRect(...args); };
    }
    getContext() { return this._ctx; }
  };

  try {
    const prim = createTpoPrimitive(tpoRes, { displayMode: 'auto', showSummaryTable: true });
    const browserCtx = makeMock2dContext({ withCanvas: true });
    const rc = {
      dpr: 1,
      plotWidth: 1200,
      plotHeight: 650,
      bars: () => bars,
      dataLayer: { timeToIndex: (t) => Math.round((t - baseTime) / 300) },
      timeScale: {
        barSpacing: 10,
        visibleRange: () => ({ from: 0, to: 119 }),
        indexToX: (idx) => idx * 10,
      },
      priceScale: {
        priceToY: (price) => (1 - (price - 94850) / 300) * 550,
      },
    };

    prim.draw(browserCtx, rc);
    assert.ok(offscreenRectCalls > 0, 'initial TPO draw must populate offscreen surface');
    assert.equal(browserCtx.getCounts().drawImageCalls, 1);

    // Moving hover point should blit cached bitmap without re-rendering TPO blocks
    offscreenRectCalls = 0;
    prim.setHoverPoint({ x: 120, y: 200 });
    prim.draw(browserCtx, rc);
    assert.equal(offscreenRectCalls, 0, 'hoverPoint change must hit TPO offscreen bitmap cache');
    assert.equal(browserCtx.getCounts().drawImageCalls, 2);

    // Updating options must invalidate offscreen cache
    prim.setOptions({ showSinglePrints: false });
    prim.draw(browserCtx, rc);
    assert.ok(offscreenRectCalls > 0, 'setOptions must invalidate TPO offscreen bitmap cache');
  } finally {
    globalThis.OffscreenCanvas = origOffscreen;
  }
});
