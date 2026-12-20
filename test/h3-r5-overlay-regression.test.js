import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

function makeImageDataCtx(width = 1280, height = 720) {
  let captured = null;
  const rects = [];
  const texts = [];
  const arcs = [];
  return {
    width,
    height,
    rects,
    texts,
    arcs,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get imageData() { return captured; },
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
    scale() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc(x, y, r, s, e) { arcs.push({ x, y, r, s, e }); },
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(text, x, y) { texts.push({ text: String(text), x, y, fillStyle: this.fillStyle }); },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      captured = imgData;
    },
    drawImage() {},
  };
}

function makeRc({
  bars,
  barSpacing = 6,
  rightOffset = 18,
  plotWidth = 1280,
  plotHeight = 720,
  minPrice = 89500,
  maxPrice = 95500,
  visibleRange = null,
}) {
  let curRightOffset = rightOffset;
  const writeHistory = [];
  return {
    plotWidth,
    plotHeight,
    dpr: 1,
    writeHistory,
    bars: () => bars,
    timeScale: {
      barSpacing,
      options: { rightOffset: curRightOffset },
      rightOffset: () => curRightOffset,
      setRightOffset(v) {
        curRightOffset = v;
        this.options.rightOffset = v;
        writeHistory.push(v);
      },
      indexToX(index) {
        const rightEdgeIdx = bars.length - 1 + curRightOffset;
        return plotWidth - (rightEdgeIdx - index) * barSpacing;
      },
      visibleRange: () => visibleRange || ({ from: 0, to: bars.length - 1 }),
    },
    priceScale: {
      priceToY: (p) => plotHeight - ((p - minPrice) / (maxPrice - minPrice)) * plotHeight,
      yToPrice: (y) => minPrice + ((plotHeight - y) / plotHeight) * (maxPrice - minPrice),
    },
  };
}

function sumBubbleVolume(bubbles) {
  let total = 0;
  for (const b of bubbles) {
    total += (Number(b.buyVol) || 0) + (Number(b.sellVol) || 0);
  }
  return total;
}

test('V05-C: cumulative bubble resends over 240 ticks deduplicate by (t, price) without 120x inflation', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1796340000000;
  const windowBubbles = [];

  for (let tick = 0; tick < 240; tick++) {
    windowBubbles.push({
      t: t0 + tick * 250,
      price: 92000 + (tick % 10) * 0.5,
      buyVol: tick % 2 === 0 ? 1 : 0,
      sellVol: tick % 2 === 1 ? 1 : 0,
    });
    // Simulate backend resending cumulative 5-minute window on every 250ms tick
    prim.pushBubbles(windowBubbles);
  }

  assert.equal(prim.getDebugStats().bubblesCount, 240, 'unique (t, price) count must stay 240');
  assert.equal(sumBubbleVolume(prim._bubbles), 240, 'total volume must equal 240, not 28,920');

  // Re-pushing the same payload 100 times must be completely idempotent
  for (let r = 0; r < 100; r++) {
    prim.pushBubbles(windowBubbles);
  }
  assert.equal(prim.getDebugStats().bubblesCount, 240);
  assert.equal(sumBubbleVolume(prim._bubbles), 240);

  // Updating an existing (t, price) bubble replaces in place with the latest volume
  prim.pushBubbles([{ t: t0, price: 92000, buyVol: 3.5, sellVol: 0 }]);
  assert.equal(prim.getDebugStats().bubblesCount, 240);
  assert.equal(sumBubbleVolume(prim._bubbles), 242.5);
});

test('V05-C: server-authoritative CVD series is accepted and preferred over bubble-derived CVD', () => {
  const ctrl = createLiquidityHeatmapController({ colMs: 250, bucket: 1 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 10 }, (_, i) => ({
    time: t0 + i * 60,
    open: 92000,
    high: 92100,
    low: 91900,
    close: 92050,
  }));
  ctrl.setCvd([
    { t: t0 * 1000, buyVol: 120, sellVol: 40, delta: 80, cvd: 80 },
    { t: (t0 + 60) * 1000, buyVol: 50, sellVol: 90, delta: -40, cvd: 40 },
  ]);
  // Re-pushing same timestamp updates in place
  ctrl.pushCvd([{ t: (t0 + 60) * 1000, buyVol: 60, sellVol: 90, delta: -30, cvd: 50 }]);

  const ctx = makeImageDataCtx(800, 400);
  const rc = makeRc({ bars, plotWidth: 800, plotHeight: 400, minPrice: 91800, maxPrice: 92200 });
  ctrl.primitive.draw(ctx, rc);

  assert.equal(ctrl.primitive._subpanelCache?.useServerCvd, true);
  assert.equal(ctrl.primitive._subpanelCache?.series.length, 2);
  assert.equal(ctrl.primitive._subpanelCache?.series[1].cvd, 50);
  assert.ok(ctrl.getSubpanelHeight() >= 48);
});

test('V05-D (Part 1): historical column (mid 90,000) is never painted with live snapshot prices (mid 95,000)', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 20 }, (_, i) => ({
    time: t0 + i * 60,
    open: i < 10 ? 90000 : 95000,
    high: i < 10 ? 90200 : 95200,
    low: i < 10 ? 89800 : 94800,
    close: i < 10 ? 90000 : 95000,
  }));

  const histV = new Float32Array(200); // 89900..90100
  histV.fill(15);
  histV[100] = 250; // wall at 90000
  const histCols = [];
  for (let i = 0; i < 10; i++) {
    histCols.push({
      observed: (t0 + i * 60 + 5) * 1000,
      seq: i + 1,
      kb: 89900,
      v: histV,
      mid: 90000,
    });
  }

  const liveSnapBids = [];
  const liveSnapAsks = [];
  for (let p = 94990; p >= 94200; p -= 10) liveSnapBids.push([p, 300]);
  for (let p = 95010; p <= 95800; p += 10) liveSnapAsks.push([p, 350]);

  prim.setHistory(histCols, 1, {
    snapshot: { bids: liveSnapBids, asks: liveSnapAsks, lastPrice: 95000 },
  });

  // Historical columns must not inherit live snapshot wide bands
  for (const c of prim._columns) {
    assert.equal(c.wide, undefined, 'historical column must not be backfilled with live wide');
  }

  const ctx = makeImageDataCtx(1000, 600);
  const rc = makeRc({ bars, barSpacing: 20, rightOffset: 10, plotWidth: 1000, plotHeight: 600, minPrice: 89500, maxPrice: 95500 });
  prim.draw(ctx, rc);
  const img = ctx.imageData;
  assert.ok(img);

  // Probe historical bar #5 at 95,000 (live price): must match base background (abgrLut[0]) with zero 95,000 liquidity
  const histX = Math.round(rc.timeScale.indexToX(5));
  const y95k = Math.round(rc.priceScale.priceToY(95000));
  const y90k = Math.round(rc.priceScale.priceToY(90000));
  const bgIdx = (5 * img.width + histX) * 4; // empty sky far from both 90k and 95k
  const bgA = img.data[bgIdx + 3];
  const bgR = img.data[bgIdx];
  const bgG = img.data[bgIdx + 1];
  const bgB = img.data[bgIdx + 2];
  let nonBgPixels95k = 0;
  for (let dy = -12; dy <= 12; dy++) {
    const idx = ((y95k + dy) * img.width + histX) * 4;
    if (img.data[idx] !== bgR || img.data[idx + 1] !== bgG || img.data[idx + 2] !== bgB || img.data[idx + 3] !== bgA) {
      nonBgPixels95k++;
    }
  }
  const idx90k = (y90k * img.width + histX) * 4;
  assert.equal(nonBgPixels95k, 0, `historical col must have zero 95,000 liquidity painted (non-bg pixels=${nonBgPixels95k})`);
  assert.ok(img.data[idx90k + 3] >= 120, `historical col must still render its own 90,000 wall, got a=${img.data[idx90k + 3]}`);
});

test('V05-D (Part 2): history->live and live->history arrival orders produce identical columns and alpha distribution', () => {
  const t0 = 1796340000;
  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: t0 + i * 60,
    open: 92000,
    high: 92200,
    low: 91800,
    close: 92000,
  }));

  const makeCol = (i, withSnap = false) => {
    const v = new Float32Array(120);
    for (let j = 0; j < v.length; j++) v[j] = 10 + ((j * 7 + i * 3) % 25);
    v[60] = 180;
    const col = {
      observed: (t0 + i * 60 + 5) * 1000,
      seq: i + 1,
      kb: 91940,
      v,
      mid: 92000,
    };
    if (withSnap) {
      col.snapshot = {
        bids: [[91950, 80], [91800, 140], [91600, 200]],
        asks: [[92050, 85], [92200, 150], [92400, 220]],
        lastPrice: 92000,
      };
    }
    return col;
  };

  const histCols = Array.from({ length: 30 }, (_, i) => makeCol(i, false));
  const liveCols = Array.from({ length: 5 }, (_, i) => makeCol(30 + i, true));
  const snap = liveCols[liveCols.length - 1].snapshot;

  // Order A: history -> live
  const primA = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  primA.setHistory(histCols.map((c) => ({ ...c, v: new Float32Array(c.v) })), 1, { snapshot: snap });
  for (const lc of liveCols) primA.pushColumn({ ...lc, v: new Float32Array(lc.v) }, 1);

  // Order B: live -> history
  const primB = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  for (const lc of liveCols) primB.pushColumn({ ...lc, v: new Float32Array(lc.v) }, 1);
  primB.setHistory(histCols.map((c) => ({ ...c, v: new Float32Array(c.v) })), 1, { snapshot: snap });

  assert.equal(primA.getColumnCount(), primB.getColumnCount());
  const wideCountA = primA._columns.filter((c) => Boolean(c.wide)).length;
  const wideCountB = primB._columns.filter((c) => Boolean(c.wide)).length;
  assert.equal(wideCountA, wideCountB, `wide count mismatch: A=${wideCountA}, B=${wideCountB}`);
  assert.equal(wideCountA, 5, 'only the 5 live columns with their own snapshot should carry wide');

  const ctxA = makeImageDataCtx(1000, 500);
  const ctxB = makeImageDataCtx(1000, 500);
  const rcA = makeRc({ bars, barSpacing: 16, rightOffset: 10, plotWidth: 1000, plotHeight: 500, minPrice: 91700, maxPrice: 92300 });
  const rcB = makeRc({ bars, barSpacing: 16, rightOffset: 10, plotWidth: 1000, plotHeight: 500, minPrice: 91700, maxPrice: 92300 });
  primA.draw(ctxA, rcA);
  primB.draw(ctxB, rcB);

  const histX = Math.round(rcA.timeScale.indexToX(15));
  let diffPixels = 0;
  for (let y = 0; y < 500; y++) {
    const idx = (y * 1000 + histX) * 4;
    if (ctxA.imageData.data[idx + 3] !== ctxB.imageData.data[idx + 3]) diffPixels++;
  }
  assert.equal(diffPixels, 0, 'rendered alpha distribution must be identical regardless of arrival order');
});

test('V05-E & V05-F: zoomed-in view suppresses giant wide blocks, keeps warm rows <= 15%, and caps right strip <= 24px', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 20 }, (_, i) => ({
    time: t0 + i * 60,
    open: 92000,
    high: 92040,
    low: 91960,
    close: 92000,
  }));

  const bids = [];
  const asks = [];
  for (let p = 91999; p >= 90000; p -= 1) {
    const qty = Math.abs(p - 91960) <= 2 ? 320 : 8 + (p % 12);
    bids.push([p, qty]);
  }
  for (let p = 92001; p <= 94000; p += 1) {
    const qty = Math.abs(p - 92040) <= 2 ? 350 : 8 + (p % 11);
    asks.push([p, qty]);
  }
  const snap = { bids, asks, lastPrice: 92000 };
  const cols = [];
  for (let i = 0; i < 20; i++) {
    const col = buildWideDepthColumn({
      bids,
      asks,
      t: (t0 + i * 60 + 5) * 1000,
      seq: i + 1,
      bucket: 1,
      nearLevels: 100,
      farDistanceRatio: 0.05,
      maxDistanceRatio: 0.15,
    });
    col.snapshot = snap;
    cols.push(col);
  }
  prim.setHistory(cols, 1, { snapshot: snap });

  // Extreme zoom-in: barSpacing = 110, visible price span = 150 USDT (91925..92075)
  const ctx = makeImageDataCtx(1280, 720);
  const rc = makeRc({
    bars,
    barSpacing: 110,
    rightOffset: 4,
    plotWidth: 1280,
    plotHeight: 720,
    minPrice: 91925,
    maxPrice: 92075,
  });
  prim.draw(ctx, rc);
  const img = ctx.imageData;
  assert.ok(img);

  const lastBarRight = rc.timeScale.indexToX(bars.length - 1) + 55;
  const lastBarCenter = Math.round(rc.timeScale.indexToX(bars.length - 1));

  // 1. Warm row ratio on last bar must be <= 15% (no wide-sum saturation!)
  let warmRows = 0;
  let totalRows = 0;
  for (let y = 20; y < 700; y++) {
    const idx = (y * img.width + lastBarCenter) * 4;
    if (img.data[idx + 3] > 0) {
      totalRows++;
      if (img.data[idx] > 200 && img.data[idx] > img.data[idx + 2] + 80) warmRows++;
    }
  }
  const warmRatio = totalRows > 0 ? warmRows / totalRows : 0;
  assert.ok(warmRatio <= 0.15, `expected zoomed-in warm row ratio <= 15%, got ${(warmRatio * 100).toFixed(1)}%`);

  // 2. Right-margin extension width must be <= 24px
  const probeY = Math.round(rc.priceScale.priceToY(92040)); // ask wall row
  let paintedRightPx = 0;
  for (let x = Math.ceil(lastBarRight); x < img.width - 70; x++) {
    const idx = (probeY * img.width + x) * 4;
    if (img.data[idx + 3] > 0) paintedRightPx++;
  }
  assert.ok(paintedRightPx <= 25, `expected right-margin extension <= 24px, got ${paintedRightPx}px`);

  // 3. Right-margin strip alpha at same price must never exceed last bar alpha (V05-E)
  const stripX = Math.min(img.width - 70, Math.round(lastBarRight + 8));
  for (const p of [91960, 92000, 92040]) {
    const y = Math.round(rc.priceScale.priceToY(p));
    const barAlpha = img.data[(y * img.width + lastBarCenter) * 4 + 3];
    const stripAlpha = img.data[(y * img.width + stripX) * 4 + 3];
    assert.ok(stripAlpha <= barAlpha, `strip alpha (${stripAlpha}) must not exceed last bar alpha (${barAlpha}) at price ${p}`);
  }
});

test('V05-G: COB recovers immediately after external rightOffset reset, defaults showSvp=false, and does not jump while panned', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 1 });
  assert.equal(prim.getSettings().showSvp, false, 'default showSvp should be false for narrow COB ladder');

  const t0 = 1796340000;
  const bars = Array.from({ length: 120 }, (_, i) => ({
    time: t0 + i * 60,
    open: 92000,
    high: 92100,
    low: 91900,
    close: 92000,
  }));
  const snap = {
    bids: [[91990, 50], [91950, 100]],
    asks: [[92010, 55], [92050, 120]],
    lastPrice: 92000,
  };
  prim.setSnapshot(snap);

  // 1. Initial draw sets rightOffset >= neededBars so last bar clears COB ladder
  const ctx = makeImageDataCtx(1280, 720);
  const rc = makeRc({ bars, barSpacing: 5, rightOffset: 4, plotWidth: 1280, plotHeight: 720, minPrice: 91800, maxPrice: 92200 });
  prim.draw(ctx, rc);
  const appliedOffset = rc.timeScale.rightOffset();
  assert.ok(appliedOffset >= 14, `expected rightOffset >= 14, got ${appliedOffset}`);

  // 2. External chart reset sets rightOffset back to 4 -> next draw MUST immediately recover!
  rc.timeScale.setRightOffset(4);
  assert.equal(rc.timeScale.rightOffset(), 4);
  prim.draw(ctx, rc);
  assert.equal(rc.timeScale.rightOffset(), appliedOffset, 'must recover rightOffset after external reset');

  // Verify last bar right edge stays strictly left of COB ladder
  const ladderW = Math.min(62, Math.max(52, Math.round(1280 * 0.055)));
  const lastBarRight = rc.timeScale.indexToX(bars.length - 1) + 2.5;
  assert.ok(lastBarRight <= 1280 - ladderW, `last bar (${lastBarRight}) must not overlap COB (${1280 - ladderW})`);

  // 3. While panned into history (endIdx < bars.length - 1), external reset must NOT cause a scroll jump
  const pannedRc = makeRc({
    bars,
    barSpacing: 5,
    rightOffset: 4,
    plotWidth: 1280,
    plotHeight: 720,
    minPrice: 91800,
    maxPrice: 92200,
    visibleRange: { from: 10, to: 60 },
  });
  prim.draw(ctx, pannedRc);
  assert.equal(pannedRc.timeScale.rightOffset(), 4, 'must not mutate rightOffset while user is panned into history');

  // 4. Detaching restores saved rightOffset (4)
  prim.draw(ctx, rc);
  prim.detached();
  assert.equal(rc.timeScale.rightOffset(), 4, 'detached() must restore original rightOffset');
});
