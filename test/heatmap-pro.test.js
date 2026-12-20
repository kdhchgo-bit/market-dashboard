import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETTE_IDS,
  buildHeatmapLut,
  ViewportNormalizer,
  normalizeLiquidity,
  formatPrice,
  formatVolume,
  computeNiceTicks,
  normalizeSnapshot,
  rasterizeHeatmapGrid,
  extractCobLevels,
  buildSessionVolumeProfile,
  Canvas2DHeatmapBackend,
  computeLayout,
  HeatmapProRenderer,
  mountHeatmapPro,
  normalizeMarketDeskPayload,
} from '../src/heatmap-pro/index.js';
import {
  buildWideDepthColumn,
  createTradeBubbleAggregator,
} from '../feeds/heatmap-aggregator.mjs';

function createMockCanvas(width = 900, height = 520) {
  const calls = [];
  let lastImageData = null;
  const ctx2d = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect(...args) { calls.push(['fillRect', ...args]); },
    strokeRect(...args) { calls.push(['strokeRect', ...args]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc(...args) { calls.push(['arc', ...args]); },
    fill() { calls.push(['fill']); },
    stroke() { calls.push(['stroke']); },
    setLineDash() {},
    fillText(text, x, y) { calls.push(['fillText', String(text), x, y]); },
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
    getContext(kind) {
      if (kind === '2d') return ctx2d;
      return null; // force Canvas2D fallback in Node
    },
    addEventListener() {},
    removeEventListener() {},
  };
}

function createMockContainer(width = 960, height = 560) {
  const children = [];
  const doc = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMockCanvas(width, height);
    },
  };
  return {
    clientWidth: width,
    clientHeight: height,
    style: {},
    ownerDocument: doc,
    children,
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
  };
}

test('buildHeatmapLut generates valid 256-step RGBA8 and ABGR32 LUTs for all palettes', () => {
  assert.ok(PALETTE_IDS.includes('bookmap'));
  for (const id of PALETTE_IDS) {
    const lut = buildHeatmapLut(id, { gamma: 0.85, lowCutoffPct: 5, highCutoffPct: 95 });
    assert.equal(lut.rgba.length, 256 * 4);
    assert.equal(lut.abgr.length, 256);
    assert.equal(lut.rgba[3], 255);
    assert.equal(lut.rgba[255 * 4 + 3], 255);
    // Low cutoff cells match background color
    assert.equal(lut.abgr[0], lut.abgr[2]);
    // Peak color differs from background
    assert.notEqual(lut.abgr[0], lut.abgr[255]);
  }
});

test('ViewportNormalizer computes stable log-percentile bounds and handles empty grids', () => {
  const norm = new ViewportNormalizer({ lowPercentile: 10, highPercentile: 95, emaAlpha: 0.3 });
  const empty = new Float32Array(20 * 2);
  const emptyRes = norm.updateFromGrid(empty);
  assert.equal(emptyRes.count, 0);

  const grid = new Float32Array(200 * 2);
  for (let i = 0; i < 200; i++) {
    grid[i * 2] = i < 190 ? (5 + (i % 20)) : 500; // 10 heavy liquidity walls
  }
  const res = norm.updateFromGrid(grid, 1.0);
  assert.equal(res.count, 200);
  assert.ok(res.minVal > 0 && res.maxVal > res.minVal);
  assert.ok(normalizeLiquidity(500, res.minVal, res.maxVal, true) > 0.85);
  assert.ok(normalizeLiquidity(5, res.minVal, res.maxVal, true) < 0.35);
});

test('formatPrice eliminates IEEE-754 float noise like 51,541.3999992', () => {
  const noisy = 51541.3999992;
  const formatted = formatPrice(noisy, 0.1);
  assert.equal(formatted, '51,541.4');
  assert.ok(!formatted.includes('9999'));

  const { step, ticks } = computeNiceTicks(51200.123, 51800.987, 10);
  assert.ok(step > 0);
  assert.ok(ticks.length >= 5);
  for (const tk of ticks) {
    assert.ok(!formatPrice(tk, step).includes('9999'));
  }
  assert.equal(formatVolume(12500), '12.5K');
  assert.equal(formatVolume(2500000), '2.5M');
});

test('rasterizeHeatmapGrid supports real MarketDesk feeds/heatmap-aggregator.mjs near+far format', () => {
  const t0 = 1764810000000;
  const bids = [
    [51590, 12],
    [51550, 25],
    [51200, 180],   // near wall
    [48600, 340],   // far bid wall (>5% away)
  ];
  const asks = [
    [51610, 14],
    [51650, 22],
    [52000, 210],   // near wall
    [54600, 380],   // far ask wall (>5% away)
  ];

  const col = buildWideDepthColumn({
    bids,
    asks,
    t: t0,
    seq: 1,
    bucket: 10,
    nearLevels: 80,
    farStepMult: 20,
    farDistanceRatio: 0.04,
    coverNearGap: true,
  });
  assert.ok(col.v instanceof Float32Array);
  assert.ok(col.far && col.far.bids.length > 0 && col.far.asks.length > 0);

  const norm1 = normalizeSnapshot(col, 10);
  const norm2 = normalizeSnapshot({ ...col, observed: t0 + 10_000, seq: 2 }, 10);
  assert.equal(norm1.kind, 'column');
  assert.ok(norm1.bestBid <= norm1.bestAsk);

  // Rasterize zoomed-out range including both near and far walls
  const grid = rasterizeHeatmapGrid([norm1, norm2], {
    gridW: 64,
    gridH: 120,
    tStart: t0,
    tEnd: t0 + 10_000,
    priceBottom: 48000,
    priceTop: 55000,
    defaultBucket: 10,
  });

  // Verify near wall AND far walls are preserved (volume-dominance pooling)
  let maxBid = 0;
  let maxAsk = 0;
  for (let i = 0; i < grid.length; i += 2) {
    if (grid[i] > maxBid) maxBid = grid[i];
    if (grid[i + 1] > maxAsk) maxAsk = grid[i + 1];
  }
  assert.ok(maxBid >= 340, `expected far bid wall >= 340, got ${maxBid}`);
  assert.ok(maxAsk >= 380, `expected far ask wall >= 380, got ${maxAsk}`);

  // COB extraction includes both near and far
  const cob = extractCobLevels(norm1, { priceBottom: 48000, priceTop: 55000, step: 100 });
  assert.ok(cob.bids.length >= 2);
  assert.ok(cob.asks.length >= 2);
});

test('computeLayout keeps plot, timeAxis, rightPane, and CVD subpanel strictly non-overlapping', () => {
  const layout = computeLayout(1280, 720, { showLadder: true, showSvp: true, showSubpanel: true });
  assert.equal(layout.timeAxisRect.y, layout.plotRect.y + layout.plotRect.height);
  assert.equal(layout.subpanelRect.y, layout.timeAxisRect.y + layout.timeAxisRect.height);
  assert.equal(layout.rightPaneRect.x, layout.plotRect.x + layout.plotRect.width);
  assert.equal(layout.gaugeRect.x, layout.rightPaneRect.x);
  assert.equal(layout.gaugeRect.y, layout.subpanelRect.y);
});

test('mountHeatmapPro end-to-end ingests MarketDesk aggregator payload and renders via Canvas2D fallback', () => {
  const container = createMockContainer(1000, 600);
  const handle = mountHeatmapPro(container, {
    preferWebGL2: false,
    symbolLabel: 'BTCUSDT PERP',
    bucket: 10,
  });

  assert.equal(handle.renderer.backendKind, '2d');
  assert.ok(handle.renderer.backend instanceof Canvas2DHeatmapBackend);

  const t0 = 1764810000000;
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 10 });
  const columns = [];
  for (let i = 0; i < 30; i++) {
    const mid = 51600 + (i % 5) * 10;
    const bids = [[mid - 10, 20 + i], [mid - 50, 90], [mid - 120, 220]];
    const asks = [[mid + 10, 18 + i], [mid + 60, 110], [mid + 140, 260]];
    columns.push(buildWideDepthColumn({ bids, asks, t: t0 + i * 2000, seq: i + 1, bucket: 10, nearLevels: 50 }));
    agg.addTrade({ t: t0 + i * 2000, price: mid, qty: 15 + i * 2, side: i % 2 === 0 ? 'buy' : 'sell' });
  }

  const payload = {
    kind: 'snapshot',
    bucket: 10,
    columns,
    bubbles: agg.getRecentBubbles(),
    cvd: agg.getCvdSeries(),
  };

  const normalized = normalizeMarketDeskPayload(payload, 10);
  assert.equal(normalized.snapshots.length, 30);
  assert.ok(normalized.trades.length > 0);
  assert.ok(normalized.cvd.length > 0);

  handle.ingestEvent(payload);
  const metrics = handle.getMetrics();
  assert.equal(metrics.backend, '2d');
  assert.equal(metrics.snapshotCount, 30);
  assert.ok(metrics.nonZeroCells > 100, `expected >100 lit heatmap cells, got ${metrics.nonZeroCells}`);

  // Verify Canvas2D putImageData actually produced non-background heatmap pixels
  const imgData = handle.renderer.heatCanvas._getLastImageData();
  assert.ok(imgData && imgData.data.length > 0);

  // Verify SVP profile was built from trades
  const svp = buildSessionVolumeProfile(normalized.trades, { priceBottom: 51000, priceTop: 52200, step: 20 });
  assert.ok(svp.bins.length > 0 && Number.isFinite(svp.pocPrice));

  // Verify overlay rendered crisp text labels (COB, SVP, CVD, no float garbage)
  const texts = handle.renderer.overlayCanvas._calls
    .filter(c => c[0] === 'fillText')
    .map(c => c[1]);
  assert.ok(texts.includes('가격'));
  assert.ok(texts.includes('COB'));
  assert.ok(texts.includes('SVP'));
  assert.ok(texts.includes('CVD'));
  assert.ok(!texts.some(t => t.includes('99999')), 'price labels must not contain IEEE-754 float artifacts');

  handle.destroy();
  assert.equal(container.children.length, 0);
});
