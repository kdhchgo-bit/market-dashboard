import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Footprint } from 'openalgo-charts/profile';
import { createMarketFeed } from '../src/market-data.js';
import { enrichFootprintBarsWithOhlc, TradingViewFootprint } from '../src/footprint-view.js';
import { HeatmapProRenderer } from '../src/heatmap-pro/renderer.js';
import { rasterizeHeatmapGrid, inspectAtPoint } from '../src/heatmap-pro/rasterizer.js';
import { Canvas2DHeatmapBackend } from '../src/heatmap-pro/webgl-backend.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockCanvas(width = 1100, height = 520) {
  const calls = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect(...a) { calls.push(['fillRect', ...a]); },
    strokeRect(...a) { calls.push(['strokeRect', ...a]); },
    roundRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText(t, x, y) { calls.push(['fillText', String(t), x, y]); },
    measureText(t) { return { width: String(t).length * 6 }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData(img) { calls.push(['putImageData', img.width, img.height]); },
    drawImage() { calls.push(['drawImage']); },
  };
  return {
    tagName: 'CANVAS',
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    parentNode: null,
    _calls: calls,
    getContext(kind) { return kind === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
  };
}

function createHost(width = 1100, height = 520) {
  return {
    clientWidth: width,
    clientHeight: height,
    style: {},
    children: [],
    ownerDocument: { createElement: () => createMockCanvas(width, height) },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
  };
}

function makeBar(time, basePrice, deltaOffset = 0) {
  return {
    time,
    open: basePrice,
    high: basePrice + 20,
    low: basePrice - 20,
    close: basePrice + 5,
    delta: 12 + deltaOffset,
    minDelta: -5,
    maxDelta: 20 + deltaOffset,
    rowSize: 10,
    tradeCount: 14,
    cells: [
      { price: basePrice + 10, bidVol: 4, askVol: 10 + deltaOffset },
      { price: basePrice, bidVol: 8, askVol: 14 },
      { price: basePrice - 10, bidVol: 6, askVol: 6 },
    ],
  };
}

test('H2-1: market-data createMarketFeed merges incremental changedBars delta events identically to full bars', () => {
  let footprintCb = null;
  let latestBars = [];
  const client = {
    subscribeFootprint(_params, callbacks) {
      footprintCb = callbacks;
      return { close() {} };
    },
    backfillFootprint: async () => ({ state: 'done', progress: 1 }),
  };

  const feed = createMarketFeed({
    access: { crypto: true },
    client,
    useEngineFootprint: true,
    onFootprints(bars) { latestBars = bars; },
  });

  const stop = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  assert.ok(footprintCb, 'subscribeFootprint callback must be registered');

  const initialBars = [makeBar(1000, 51000), makeBar(1060, 51010), makeBar(1120, 51020)];
  footprintCb.onFootprint({ type: 'footprint', kind: 'snapshot', bars: initialBars });
  assert.equal(latestBars.length, 3);
  assert.equal(latestBars[2].delta, 12);

  // Delta update on last bar only
  const updatedLast = makeBar(1120, 51020, 9);
  footprintCb.onFootprint({ type: 'footprint', kind: 'delta', changedBars: [updatedLast] });
  assert.equal(latestBars.length, 3);
  assert.equal(latestBars[0], initialBars[0], 'unchanged bar reference should be preserved for WeakMap caching');
  assert.equal(latestBars[1], initialBars[1], 'unchanged bar reference should be preserved for WeakMap caching');
  assert.equal(latestBars[2].delta, 21);

  // Delta append of a new bar
  const appended = makeBar(1180, 51030, 5);
  footprintCb.onFootprint({ type: 'footprint', kind: 'delta', changedBars: [appended] });
  assert.equal(latestBars.length, 4);
  assert.equal(latestBars[3].time, 1180);
  assert.equal(latestBars[3].delta, 17);

  stop();
});

test('H2-2: TradingViewFootprint incremental tail setBars matches full Footprint.setBars stats exactly', () => {
  const baseBars = Array.from({ length: 40 }, (_, i) => makeBar(1000 + i * 60, 51000 + i * 5));
  const tvFp = new TradingViewFootprint({ showZones: false, showDeltaLabels: true });
  const refFp = new Footprint({ showZones: false, showDeltaLabels: true });

  tvFp.setBars(baseBars);
  refFp.setBars(baseBars);
  assert.deepEqual(tvFp.stats(), refFp.stats());

  // Mutate last bar and append a new bar (live tick scenario)
  const nextBars = baseBars.slice();
  nextBars[nextBars.length - 1] = makeBar(1000 + 39 * 60, 51000 + 39 * 5, 15);
  tvFp.setBars(nextBars);
  refFp.setBars(nextBars);
  assert.deepEqual(tvFp.stats(), refFp.stats(), 'in-place tail update stats must match full recompute');

  const appendedBars = nextBars.concat([makeBar(1000 + 40 * 60, 51200, 7)]);
  tvFp.setBars(appendedBars);
  refFp.setBars(appendedBars);
  assert.deepEqual(tvFp.stats(), refFp.stats(), 'appended tail bar stats must match full recompute');
});

test('H2-3: enrichFootprintBarsWithOhlc returns original array without allocation when all bars already have OHLC', () => {
  const bars = [makeBar(1000, 51000), makeBar(1060, 51010)];
  const candles = [
    { time: 1000, open: 51000, high: 51020, low: 50980, close: 51005 },
    { time: 1060, open: 51010, high: 51030, low: 50990, close: 51015 },
  ];
  const out = enrichFootprintBarsWithOhlc(bars, candles);
  assert.strictEqual(out, bars, 'fast-path should return input array directly when no OHLC is missing');

  const partial = [{ ...bars[0], open: undefined }, bars[1]];
  const enriched = enrichFootprintBarsWithOhlc(partial, candles);
  assert.equal(enriched[0].open, 51000);
  assert.equal(enriched[1], bars[1]);
});

test('H2-4: HeatmapProRenderer dirty-layer rendering skips heatmap re-rasterization on trades/CVD/crosshair updates and coalesces via rAF', () => {
  const t0 = 1_764_810_000_000;
  const snaps = Array.from({ length: 20 }, (_, i) => ({
    t: t0 + i * 1000,
    kb: 5100,
    bucket: 10,
    mid: 51050,
    bestBid: 51040,
    bestAsk: 51060,
    v: new Float32Array([5, 10, 20, 30, 15, 8, 12, 25, 18, 6]),
  }));
  const trades = [{ t: t0 + 5000, price: 51050, buyVol: 12, sellVol: 3 }];
  const cvd = [{ t: t0 + 5000, buyVol: 12, sellVol: 3, delta: 9, cvd: 9 }];

  const host = createHost(900, 480);
  const renderer = new HeatmapProRenderer(host, { preferWebGL2: false, showControls: false, persistSettings: false });
  renderer.resize(900, 480);
  renderer.setSnapshots(snaps, { bucket: 10 });

  const hmAfterSnap = renderer._heatmapRenderCount;
  const ovAfterSnap = renderer._overlayRenderCount;
  assert.ok(hmAfterSnap >= 1, 'initial snapshot must render heatmap layer');

  // Overlay-only updates must NOT re-rasterize heatmap layer
  renderer.setTrades(trades);
  renderer.setCvdSeries(cvd);
  renderer.crosshair = { x: 250, y: 200, insidePlot: true };
  renderer.render();

  assert.equal(renderer._heatmapRenderCount, hmAfterSnap, 'trades/CVD/crosshair must not trigger heatmap re-rasterization');
  assert.ok(renderer._overlayRenderCount >= ovAfterSnap + 3, 'overlay layer must still render on trades/CVD/crosshair');

  // rAF coalescing in browser environment: pushSnapshot + setTrades + setCvdSeries -> 1 render
  let queued = null;
  let rafCalls = 0;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = fn => { rafCalls += 1; queued = fn; return rafCalls; };
  globalThis.cancelAnimationFrame = () => { queued = null; };
  try {
    const hmBefore = renderer._heatmapRenderCount;
    const ovBefore = renderer._overlayRenderCount;
    renderer.pushSnapshot({ ...snaps[snaps.length - 1], t: t0 + 25_000 });
    renderer.setTrades(trades);
    renderer.setCvdSeries(cvd);
    assert.equal(rafCalls, 1, 'three updates in same tick should coalesce into a single rAF');
    assert.equal(renderer._heatmapRenderCount, hmBefore, 'render must wait for rAF');
    assert.ok(typeof queued === 'function');
    queued();
    assert.equal(renderer._heatmapRenderCount, hmBefore + 1, 'single rAF flushes heatmap once');
    assert.equal(renderer._overlayRenderCount, ovBefore + 1, 'single rAF flushes overlay once');
  } finally {
    if (origRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = origRaf;
    if (origCancel === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = origCancel;
    renderer.destroy();
  }
});

test('H2-5: rasterizeHeatmapGrid visible-price slicing + column dedup and inspectAtPoint binary search preserve exact results', () => {
  const t0 = 1_764_810_000_000;
  const snaps = [
    { t: t0, kind: 'column', kb: 5000, bucket: 1, mid: 5050, v: new Float32Array(100).fill(0) },
    { t: t0 + 10_000, kind: 'column', kb: 5000, bucket: 1, mid: 5050, v: new Float32Array(100).fill(0) },
  ];
  snaps[0].v[45] = 15; // price 5045 (bid)
  snaps[0].v[55] = 22; // price 5055 (ask)
  snaps[1].v[48] = 30; // price 5048 (bid)
  snaps[1].v[52] = 40; // price 5052 (ask)

  const grid = rasterizeHeatmapGrid(snaps, {
    gridW: 100,
    gridH: 60,
    tStart: t0,
    tEnd: t0 + 15_000,
    priceBottom: 5040,
    priceTop: 5060,
    defaultBucket: 1,
  });

  // Left half (snap 0) should have identical values across duplicate columns
  let nonZeroLeft = 0;
  for (let r = 0; r < 60; r++) {
    const c10 = grid[(r * 100 + 10) * 2] + grid[(r * 100 + 10) * 2 + 1];
    const c11 = grid[(r * 100 + 11) * 2] + grid[(r * 100 + 11) * 2 + 1];
    assert.equal(c10, c11, 'adjacent pixels referencing same snapshot must match identically');
    if (c10 > 0) nonZeroLeft += 1;
  }
  assert.ok(nonZeroLeft > 0, 'visible liquidity levels must be rasterized');

  // Canvas2D backend draws without errors
  const canvas = createMockCanvas(200, 120);
  const backend = new Canvas2DHeatmapBackend(canvas);
  backend.uploadGrid(grid, 100, 60);
  const ok = backend.draw({ minVal: 1, maxVal: 50, logScale: true, mode: 'size', opacity: 1, smoothBands: true });
  assert.equal(ok, true);

  // inspectAtPoint binary search over sorted trades
  const trades = Array.from({ length: 100 }, (_, i) => ({
    t: t0 + i * 1000,
    price: 5050,
    buyVol: i === 50 ? 25 : 1,
    sellVol: 0,
  }));
  const info = inspectAtPoint(snaps, trades, [], { t: t0 + 50_000, price: 5050, defaultBucket: 1, timeToleranceMs: 1500 });
  assert.equal(info.tradeCount, 3);
  assert.equal(info.tradeBuyVol, 27);
});

test('H2-6: market-service.mjs createFootprintHub emits delta changedBars and chart-workspace.js batches onHeatmap via rAF', () => {
  const msSrc = fs.readFileSync(path.join(repoRoot, 'market-service.mjs'), 'utf8');
  assert.match(msSrc, /function extractChangedBars\(/, 'createFootprintHub should extract only changed bars');
  assert.match(msSrc, /kind:\s*'delta',\s*\n\s*changedBars/, 'createFootprintHub should emit kind: delta with changedBars');

  const cwSrc = fs.readFileSync(path.join(repoRoot, 'src/chart-workspace.js'), 'utf8');
  assert.match(cwSrc, /pendingHeatmapCols/, 'chart-workspace.js should coalesce heatmap columns per frame');
  assert.match(cwSrc, /rawTickCacheDirty/, 'chart-workspace.js should defer rawTickCache rebuild when footprint is inactive');
});
