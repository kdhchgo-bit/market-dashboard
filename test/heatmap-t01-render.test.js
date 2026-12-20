import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeVisibleScaleRange,
  normalizeVolumeToStep,
} from '../src/heatmap-colormap.js';
import {
  computeGlTransferParams,
  resolveLinearScaleCeiling,
} from '../src/heatmap-gl-adapter.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import {
  BOOKMAP_DENSITY_STOPS,
  RAMP_THEME,
  LUT_SIZE,
  buildLUTAtlas,
} from '../vendor/flowmap-gl/lut.mjs';

function makeImageDataCtx(width = 800, height = 400) {
  let captured = null;
  return {
    width,
    height,
    get imageData() { return captured; },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      captured = imgData;
    },
  };
}

function makeRc({
  bars,
  barSpacing = 12,
  panOffsetPx = 0,
  plotWidth = 800,
  plotHeight = 400,
  minPrice = 58000,
  maxPrice = 66000,
  dpr = 1,
}) {
  return {
    plotWidth,
    plotHeight,
    dpr,
    bars: () => bars,
    timeScale: {
      barSpacing,
      indexToX(index) {
        return 40 + index * barSpacing + panOffsetPx;
      },
      visibleRange() {
        return { from: 0, to: Math.max(0, bars.length - 1) };
      },
    },
    priceScale: {
      priceToY(price) {
        const ratio = (price - minPrice) / (maxPrice - minPrice);
        return plotHeight - ratio * plotHeight;
      },
      yToPrice(y) {
        return minPrice + ((plotHeight - y) / plotHeight) * (maxPrice - minPrice);
      },
    },
  };
}

function readPixel(imgData, x, y) {
  const idx = (y * imgData.width + x) * 4;
  return {
    r: imgData.data[idx],
    g: imgData.data[idx + 1],
    b: imgData.data[idx + 2],
    a: imgData.data[idx + 3],
  };
}

test('T01: high-lot-scale orderbook does not collapse into dark blue smear and reaches red/white on walls', () => {
  // Simulate SOXLUSDT/XRPUSDT-like large lot counts where median is ~1,200 and wall is ~45,000.
  // Previously `medLog * 3` pushed logMax to ~21.3 (linear ~1.8e9), crushing even the 45,000 wall.
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 10 });
  const t0 = 1700000000;
  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: t0 + i * 60,
    open: 61500,
    high: 62000,
    low: 61000,
    close: 61600,
  }));

  const cols = [];
  for (let i = 0; i < 40; i++) {
    const v = new Float32Array(200); // 60500..62500
    for (let j = 0; j < v.length; j++) {
      v[j] = 900 + ((j * 37 + i * 13) % 600); // typical resting depth: 900..1500
    }
    v[50] = 45000;  // major bid wall at 61000
    v[150] = 52000; // major ask wall at 62000
    cols.push({
      observed: (t0 + i * 60 + 5) * 1000,
      seq: i + 1,
      kb: 6050,
      v,
      mid: 61500,
      far: {
        step: 200,
        bids: [[290, 48000]], // 58000..58200 (-5.7% from mid)
        asks: [[325, 50000]], // 65000..65200 (+5.7% from mid)
      },
    });
  }
  prim.setHistory(cols, 10);

  const ctx = makeImageDataCtx(800, 400);
  const rc = makeRc({ bars, barSpacing: 16, minPrice: 57500, maxPrice: 66000 });
  prim.draw(ctx, rc);

  const img = ctx.imageData;
  assert.ok(img, 'expected ImageData render');

  // Check wall at 62000: y = 400 - (62000-57500)/8500*400 ≈ 188
  const wallY = Math.round(rc.priceScale.priceToY(62000));
  const sampleX = Math.round(rc.timeScale.indexToX(15));
  let maxWallR = 0;
  for (let dy = -3; dy <= 3; dy++) {
    const px = readPixel(img, sampleX, wallY + dy);
    if (px.r > maxWallR) maxWallR = px.r;
  }
  assert.ok(maxWallR >= 220, `expected near wall at 62000 to render bright red/white (r=${maxWallR})`);

  // Check far ask wall (+5.7% away at 65000..65200) renders bright red/white and thick (>= 3px)
  const farWallY = Math.round(rc.priceScale.priceToY(65100));
  let brightFarRows = 0;
  for (let dy = -6; dy <= 6; dy++) {
    const px = readPixel(img, sampleX, farWallY + dy);
    if (px.r >= 220) brightFarRows++;
  }
  assert.ok(brightFarRows >= 3, `expected far wall (+5.7%) to render >= 3px bright band, got ${brightFarRows}`);

  // Check background/normal level stays in cool blue/cyan (not washed out to white)
  const normalY = Math.round(rc.priceScale.priceToY(61500));
  const normalPx = readPixel(img, sampleX, normalY);
  assert.ok(normalPx.b > normalPx.r, `expected typical resting depth to stay cool blue/cyan, got rgb(${normalPx.r},${normalPx.g},${normalPx.b})`);
});

test('T01: pixel-level max-pooling prevents zoomed-out weak neighbors from overwriting large walls', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1700000000;
  const bars = [
    { time: t0, open: 1000, high: 1100, low: 900, close: 1000 },
    { time: t0 + 60, open: 1000, high: 1100, low: 900, close: 1000 },
  ];

  // 400 buckets compressed into 100px plotHeight -> 4 buckets per pixel.
  // Place a huge wall at bucket 200, followed immediately by tiny depth at 201..205.
  const v = new Float32Array(400);
  v.fill(5);
  v[200] = 50000;
  prim.setHistory([{ observed: t0 * 1000, seq: 1, kb: 800, v, mid: 1000 }], 1);

  const ctx = makeImageDataCtx(400, 100);
  const rc = makeRc({
    bars,
    barSpacing: 20,
    plotWidth: 400,
    plotHeight: 100,
    minPrice: 800,
    maxPrice: 1200,
  });
  prim.draw(ctx, rc);

  const wallY = Math.round(rc.priceScale.priceToY(1000));
  const sampleX = Math.round(rc.timeScale.indexToX(0));
  let peakR = 0;
  for (let dy = -2; dy <= 2; dy++) {
    const px = readPixel(ctx.imageData, sampleX, wallY + dy);
    if (px.r > peakR) peakR = px.r;
  }
  assert.ok(peakR >= 220, `expected max-pooling to preserve wall pixel under compression (r=${peakR})`);
});

test('T01: zero horizontal gaps across columns and zoom/pan alignment preserved', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1700000000;
  const bars = Array.from({ length: 30 }, (_, i) => ({
    time: t0 + i * 60,
    open: 105,
    high: 115,
    low: 95,
    close: 108,
  }));
  const cols = [];
  for (let i = 0; i < 30; i++) {
    // 3 sub-columns per bar with fractional barSpacing (13.33px) to stress rounding
    for (let s = 0; s < 3; s++) {
      const v = new Float32Array(20);
      v.fill(20);
      v[10] = 2000;
      cols.push({ observed: (t0 + i * 60 + s * 18) * 1000, seq: i * 3 + s + 1, kb: 95, v, mid: 105 });
    }
  }
  prim.setHistory(cols, 1);

  const ctx = makeImageDataCtx(800, 300);
  const rc = makeRc({ bars, barSpacing: 13.33, plotWidth: 800, plotHeight: 300, minPrice: 90, maxPrice: 120 });
  prim.draw(ctx, rc);

  const xStart = Math.ceil(rc.timeScale.indexToX(0) - 13.33 / 2);
  const xEnd = Math.floor(rc.timeScale.indexToX(29) + 13.33 / 2);
  const midY = Math.round(rc.priceScale.priceToY(105));
  let emptyCols = 0;
  for (let x = xStart; x < xEnd; x++) {
    const px = readPixel(ctx.imageData, x, midY);
    if (px.a === 0) emptyCols++;
  }
  assert.equal(emptyCols, 0, `expected 0 horizontal gap columns, found ${emptyCols}`);

  // Pan by +60px and verify wall X band shifts cleanly by +60px
  const ctxPanned = makeImageDataCtx(800, 300);
  const rcPanned = makeRc({
    bars,
    barSpacing: 13.33,
    panOffsetPx: 60,
    plotWidth: 800,
    plotHeight: 300,
    minPrice: 90,
    maxPrice: 120,
  });
  prim.draw(ctxPanned, rcPanned);
  const pannedXStart = Math.ceil(rcPanned.timeScale.indexToX(0) - 13.33 / 2);
  const pannedXEnd = Math.min(799, Math.floor(rcPanned.timeScale.indexToX(29) + 13.33 / 2));
  let pannedEmpty = 0;
  for (let x = pannedXStart; x < pannedXEnd; x++) {
    if (readPixel(ctxPanned.imageData, x, midY).a === 0) pannedEmpty++;
  }
  assert.equal(pannedEmpty, 0, 'expected 0 horizontal gaps after pan');
});

test('T01: logScale=false with large volumes does not overflow expm1 and cutoffs respond cleanly', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1700000000;
  const bars = [
    { time: t0, open: 100, high: 110, low: 90, close: 105 },
    { time: t0 + 60, open: 105, high: 115, low: 95, close: 108 },
  ];
  const v = new Float32Array(20);
  v.fill(500);
  v[10] = 25000; // Previously Math.expm1(25000) -> Infinity -> invScaleGain = 0 -> black screen!
  prim.setHistory([{ observed: t0 * 1000, seq: 1, kb: 95, v, mid: 105 }], 1);
  prim.setSettings({ logScale: false, lowCutoffPct: 10, highCutoffPct: 90 });

  const ctx = makeImageDataCtx(400, 200);
  const rc = makeRc({ bars, barSpacing: 20, plotWidth: 400, plotHeight: 200, minPrice: 90, maxPrice: 120 });
  prim.draw(ctx, rc);

  const wallY = Math.round(rc.priceScale.priceToY(105));
  const sampleX = Math.round(rc.timeScale.indexToX(0));
  let peakR = 0;
  for (let dy = -3; dy <= 3; dy++) {
    const px = readPixel(ctx.imageData, sampleX, wallY + dy);
    if (px.r > peakR) peakR = px.r;
  }
  assert.ok(peakR >= 230, `expected linear mode large volume wall to stay bright (r=${peakR})`);
});

test('T01: computeVisibleScaleRange, WebGL transfer params, and flowmap-gl Bookmap LUT', () => {
  const range = computeVisibleScaleRange([
    { v: Float32Array.from([1000, 1100, 1200, 1300, 1400, 1500, 40000]) },
  ]);
  assert.ok(range.high > range.low && range.low > 0);
  const stepLow = normalizeVolumeToStep(1000, range.high, { logMin: range.low });
  const stepWall = normalizeVolumeToStep(40000, range.high, { logMin: range.low });
  assert.ok(stepLow < 80, `expected low volume step < 80, got ${stepLow}`);
  assert.ok(stepWall >= 245, `expected wall step >= 245, got ${stepWall}`);

  // WebGL transfer params: linear mode with 25,000 must never overflow to Infinity
  assert.equal(resolveLinearScaleCeiling(25000, false), 25000);
  const glParams = computeGlTransferParams({
    logMax: 25000,
    logMin: 500,
    logScale: false,
    gain: 1.0,
    gamma: 0.8,
    lowCutoffPct: 15,
    highCutoffPct: 80,
  });
  assert.ok(Number.isFinite(glParams.norm) && glParams.norm > 0);
  assert.equal(glParams.norm, 20000);
  assert.ok(glParams.floor >= 0.15);

  // flowmap-gl RAMP_THEME atlas matches Bookmap navy -> ... -> red -> white
  const atlas = buildLUTAtlas({ density: BOOKMAP_DENSITY_STOPS });
  const rowOff = RAMP_THEME * LUT_SIZE * 4;
  assert.deepEqual([atlas[rowOff], atlas[rowOff + 1], atlas[rowOff + 2]], [7, 13, 38]);
  const topOff = rowOff + 255 * 4;
  assert.deepEqual([atlas[topOff], atlas[topOff + 1], atlas[topOff + 2]], [255, 255, 255]);
});
