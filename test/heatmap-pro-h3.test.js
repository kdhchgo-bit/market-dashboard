import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HeatmapProRenderer,
  mountHeatmapPro,
  ViewportNormalizer,
  computeLayout,
  extractCobLevels,
} from '../src/heatmap-pro/index.js';
import { computeWidePriceBounds } from '../src/heatmap-pro/rasterizer.js';
import { getRecenterButtonRect } from '../src/heatmap-pro/overlay.js';
import { buildWideDepthColumn, createTradeBubbleAggregator } from '../feeds/heatmap-aggregator.mjs';

function createTestCanvas(width = 1200, height = 640) {
  const calls = [];
  const listeners = new Map();
  let lastImageData = null;
  const ctx2d = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect(...args) { if (calls.length < 8000) calls.push(['fillRect', ...args]); },
    strokeRect(...args) { if (calls.length < 8000) calls.push(['strokeRect', ...args]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc(...args) { if (calls.length < 8000) calls.push(['arc', ...args]); },
    fill() { if (calls.length < 8000) calls.push(['fill']); },
    stroke() { if (calls.length < 8000) calls.push(['stroke']); },
    setLineDash() {},
    strokeText(text, x, y) { if (calls.length < 8000) calls.push(['strokeText', String(text), x, y]); },
    fillText(text, x, y) { if (calls.length < 8000) calls.push(['fillText', String(text), x, y]); },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      lastImageData = imgData;
      calls.push(['putImageData', imgData.width, imgData.height]);
    },
    drawImage() { calls.push(['drawImage']); },
  };
  return {
    width,
    height,
    style: {},
    parentNode: null,
    _calls: calls,
    _getLastImageData: () => lastImageData,
    getBoundingClientRect() { return { left: 0, top: 0, width, height }; },
    getContext(kind) { return kind === '2d' ? ctx2d : null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(type, ev = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
  };
}

function createTestContainer(width = 1200, height = 640) {
  const children = [];
  const doc = { createElement: () => createTestCanvas(width, height) };
  return {
    clientWidth: width,
    clientHeight: height,
    style: {},
    ownerDocument: doc,
    children,
    appendChild(child) { child.parentNode = this; children.push(child); return child; },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
  };
}

test('H3-1: early live collection (15 snapshots, bucket=1) opens with wide price range and crisp time floor', () => {
  const container = createTestContainer(1200, 640);
  const handle = mountHeatmapPro(container, { preferWebGL2: false, bucket: 1, tickSize: 1 });

  const t0 = 1764810000000;
  const columns = [];
  for (let i = 0; i < 15; i++) {
    const mid = 52932 + (i % 3) - 1;
    const bids = [[mid - 1, 8], [mid - 15, 22], [mid - 120, 210], [mid - 250, 320]];
    const asks = [[mid + 1, 9], [mid + 18, 25], [mid + 130, 240], [mid + 260, 350]];
    columns.push(buildWideDepthColumn({
      bids,
      asks,
      t: t0 + i * 5000,
      seq: i + 1,
      bucket: 1,
      nearLevels: 100,
      farStepMult: 20,
      farDistanceRatio: 0.04,
      coverNearGap: true,
    }));
  }

  handle.ingestEvent({ kind: 'snapshot', bucket: 1, columns });
  const vs = handle.renderer.getViewState();
  const priceSpan = vs.priceTop - vs.priceBottom;
  const timeSpan = vs.tEnd - vs.tStart;

  assert.ok(priceSpan >= 400, `expected wide initial price span >= 400 USDT on BTC 52,932, got ${priceSpan.toFixed(1)}`);
  assert.ok(timeSpan >= 170_000, `expected crisp initial time window >= 170s for 15x5s snapshots, got ${timeSpan}`);

  // Also verify computeWidePriceBounds directly
  const direct = computeWidePriceBounds(handle.renderer.snapshots, { tStart: vs.tStart, tEnd: vs.tEnd, bucket: 1 });
  assert.ok(direct.priceTop - direct.priceBottom >= 400);

  handle.destroy();
});

test('H3-2: ViewportNormalizer adaptive auto-contrast returns wallThreshold and COB extracts wallQty', () => {
  const norm = new ViewportNormalizer();
  const grid = new Float32Array(300 * 2);
  for (let i = 0; i < 300; i++) {
    grid[i * 2] = i < 285 ? (6 + (i % 10)) : 420; // 15 heavy liquidity walls
  }
  const stats = norm.updateFromGrid(grid, 1.0);
  assert.ok(Number.isFinite(stats.wallThreshold) && stats.wallThreshold > stats.minVal);
  assert.ok(stats.wallThreshold <= stats.maxVal);

  const cob = extractCobLevels({
    kind: 'raw',
    bucket: 10,
    mid: 51600,
    bids: [[51590, 10], [51580, 12], [51570, 9], [51560, 11], [51550, 14], [51400, 260]],
    asks: [[51610, 11], [51620, 13], [51630, 8], [51640, 10], [51650, 12], [51740, 290]],
  }, { priceBottom: 51200, priceTop: 52000, step: 10 });
  assert.ok(cob.wallQty > 20 && cob.wallQty <= cob.maxQty);
});

test('H3-3: volume bars render from trades fallback and idle CVD gauge renders cleanly when CVD is empty', () => {
  const container = createTestContainer(1000, 560);
  const r = new HeatmapProRenderer(container, { preferWebGL2: false, bucket: 10 });
  const t0 = 1764810000000;
  r.setSnapshots([
    { t: t0, bids: [[51590, 20], [51400, 220]], asks: [[51610, 18], [51740, 260]], bucket: 10 },
    { t: t0 + 10_000, bids: [[51590, 22], [51400, 230]], asks: [[51610, 19], [51740, 255]], bucket: 10 },
  ]);
  // Explicitly clear CVD so idle gauge path is exercised while trades still exist
  r.trades = [{ t: t0 + 5000, price: 51600, buyVol: 45, sellVol: 12 }];
  r.cvdSeries = [];
  r.overlayCanvas._calls.length = 0;
  r.render();

  const texts = r.overlayCanvas._calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  assert.ok(texts.includes('CVD 데이터 대기 중'));
  assert.ok(texts.includes('--'), 'idle circular CVD gauge should render placeholder "--"');

  r.destroy();
});

test('H3-4: canvas recenter pill click restores auto-follow and autoPrice when DOM controls are absent', () => {
  const container = createTestContainer(1000, 560);
  const r = new HeatmapProRenderer(container, { preferWebGL2: false, bucket: 10, showControls: false });
  const t0 = 1764810000000;
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 10 });
  const cols = [];
  for (let i = 0; i < 40; i++) {
    const mid = 51600 + (i % 4) * 10;
    cols.push(buildWideDepthColumn({
      bids: [[mid - 10, 15], [mid - 80, 240]],
      asks: [[mid + 10, 15], [mid + 80, 260]],
      t: t0 + i * 5000,
      seq: i + 1,
      bucket: 10,
      nearLevels: 50,
    }));
    agg.addTrade({ t: t0 + i * 5000, price: mid, qty: 25, side: i % 2 === 0 ? 'buy' : 'sell' });
  }
  r.setSnapshots(cols, { bucket: 10 });
  r.setTrades(agg.getRecentBubbles());
  r.setCvdSeries(agg.getCvdSeries());

  // Pan away to disengage follow & autoPrice
  r.setFollow(false);
  r.setAutoPrice(false);
  r.overlayCanvas._calls.length = 0;
  r.render();

  const texts = r.overlayCanvas._calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  assert.ok(texts.includes('현재가 추적 복귀'), 'canvas recenter pill must render when panned away');

  const layout = computeLayout(1000, 560, r.options);
  const rect = getRecenterButtonRect(layout);
  r.overlayCanvas.dispatchEvent('mousedown', {
    clientX: rect.x + rect.width / 2,
    clientY: rect.y + rect.height / 2,
  });

  const restored = r.getViewState();
  assert.equal(restored.follow, true);
  assert.equal(restored.autoPrice, true);

  r.destroy();
});
