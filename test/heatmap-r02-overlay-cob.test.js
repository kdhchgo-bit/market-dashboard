import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';
import { drawOrderbookLadder } from '../src/heatmap-ladder.js';

function makeImageDataCtx(width = 1000, height = 500) {
  let captured = null;
  const rects = [];
  const texts = [];
  const lines = [];
  const arcs = [];
  const images = [];
  return {
    width,
    height,
    rects,
    texts,
    lines,
    arcs,
    images,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get imageData() { return captured; },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    moveTo(x, y) { this._m = { x, y }; },
    lineTo(x, y) { if (this._m) lines.push({ x1: this._m.x, y1: this._m.y, x2: x, y2: y }); },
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
  };
}

function makeRc({
  bars,
  barSpacing = 5,
  rightOffset = 18,
  plotWidth = 1000,
  plotHeight = 500,
  minPrice = 51000,
  maxPrice = 54500,
  dpr = 1,
}) {
  let curRightOffset = rightOffset;
  const timeScale = {
    barSpacing,
    options: { rightOffset: curRightOffset },
    rightOffset() { return curRightOffset; },
    setRightOffset(v) {
      curRightOffset = v;
      this.options.rightOffset = v;
    },
    indexToX(index) {
      const rightEdgeIdx = bars.length - 1 + curRightOffset;
      return plotWidth - (rightEdgeIdx - index) * barSpacing;
    },
    visibleRange() {
      return { from: 0, to: Math.max(0, bars.length - 1) };
    },
  };
  return {
    plotWidth,
    plotHeight,
    dpr,
    bars: () => bars,
    timeScale,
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
  const cx = Math.max(0, Math.min(imgData.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(imgData.height - 1, Math.round(y)));
  const idx = (cy * imgData.width + cx) * 4;
  return {
    r: imgData.data[idx],
    g: imgData.data[idx + 1],
    b: imgData.data[idx + 2],
    a: imgData.data[idx + 3],
  };
}

test('R02: short live capture (last 3 bars, 500 cols) paints right-margin resting depth bands and "HH:MM부터 수집" marker', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 10 });
  const t0 = 1796320020; // 1m bars
  const bars = [];
  for (let i = 0; i < 150; i++) {
    bars.push({
      time: t0 + i * 60,
      open: 51600,
      high: 51800,
      low: 51400,
      close: 51650,
    });
  }

  // 500 columns concentrated in the last 3 bars (~2.1 min)
  const firstColMs = (bars[147].time + 5) * 1000;
  const cols = [];
  for (let i = 0; i < 500; i++) {
    const v = new Float32Array(200); // 51000..53000 (kb=5100, bucket=10)
    for (let j = 0; j < v.length; j++) {
      v[j] = 15 + ((j * 17 + i) % 10);
    }
    v[120] = 1800; // major ask wall at 52200
    v[40] = 1600;  // major bid wall at 51400
    cols.push({
      observed: firstColMs + i * 250,
      seq: i + 1,
      kb: 5100,
      v,
      mid: 51650,
    });
  }

  const snapshot = {
    bids: [[51400, 1600], [51500, 300], [51600, 180]],
    asks: [[51700, 210], [52200, 1800], [53000, 420]],
    lastPrice: 51650,
  };
  prim.setHistory(cols, 10, { snapshot });

  const ctx = makeImageDataCtx(1000, 500);
  const rc = makeRc({ bars, barSpacing: 5, rightOffset: 4, plotWidth: 1000, plotHeight: 500 });
  prim.draw(ctx, rc);

  // 1. Right margin should have been reserved via setRightOffset so candles are not covered by COB
  assert.ok(rc.timeScale.rightOffset() >= 12, `expected rightOffset >= 12, got ${rc.timeScale.rightOffset()}`);

  // 2. Pixels in the right margin (between last bar and COB ladder) must be painted with bright liquidity wall
  const img = ctx.imageData;
  assert.ok(img, 'expected ImageData to be rendered');
  const lastBarRight = rc.timeScale.indexToX(bars.length - 1) + 2.5;
  const probeX = Math.round(lastBarRight + 15);
  const wallY = Math.round(rc.priceScale.priceToY(52200));
  let maxWallR = 0;
  let maxWallA = 0;
  for (let dy = -3; dy <= 3; dy++) {
    const px = readPixel(img, probeX, wallY + dy);
    if (px.r > maxWallR) maxWallR = px.r;
    if (px.a > maxWallA) maxWallA = px.a;
  }
  assert.ok(maxWallA > 150, `expected opaque heatmap pixels in right margin, got alpha=${maxWallA}`);
  assert.ok(maxWallR >= 200, `expected bright wall band in right margin at 52200, got r=${maxWallR}`);

  // 3. "HH:MM부터 수집" label must be drawn on the chart for uncollected left region
  assert.ok(
    ctx.texts.some((t) => /^\d{2}:\d{2}부터 수집$/.test(t.text)),
    `expected "HH:MM부터 수집" boundary label, got: ${ctx.texts.map((t) => t.text).join(', ')}`,
  );

  // 4. Compact COB ladder without SVP should be narrow (<= 64px, not 136px!)
  const backdropRect = ctx.rects.find((r) => r.fillStyle.includes('rgba(11, 16, 24'));
  assert.ok(backdropRect, 'expected compact COB backdrop rect');
  assert.ok(backdropRect.w <= 64, `expected compact single COB width <= 64px, got ${backdropRect.w}`);
  assert.ok(backdropRect.h <= 500 - 30, `expected COB height to leave 30px bottomInset for A/L/%, got ${backdropRect.h}`);
});

test('R02: ladder collapse shrinks COB to 20px tab and restores chart rightOffset', () => {
  const ctrl = createLiquidityHeatmapController({ colMs: 250, bucket: 10 });
  const t0 = 1796320020;
  const bars = Array.from({ length: 20 }, (_, i) => ({
    time: t0 + i * 60,
    open: 51600,
    high: 51700,
    low: 51500,
    close: 51650,
  }));
  ctrl.setHistory([], 10, {
    snapshot: {
      bids: [[51500, 100]],
      asks: [[51800, 120]],
      lastPrice: 51650,
    },
  });

  const rc = makeRc({ bars, barSpacing: 6, rightOffset: 4, plotWidth: 900, plotHeight: 400 });
  const ctx1 = makeImageDataCtx(900, 400);
  ctrl.primitive.draw(ctx1, rc);
  const expandedOffset = rc.timeScale.rightOffset();
  assert.ok(expandedOffset > 4, 'expanded ladder reserves extra right margin');
  assert.equal(ctrl.isLadderCollapsed(), false);

  // Collapse ladder -> should restore rightOffset to 4 and draw narrow 20px tab
  ctrl.setLadderCollapsed(true);
  assert.equal(ctrl.isLadderCollapsed(), true);
  const ctx2 = makeImageDataCtx(900, 400);
  ctrl.primitive.draw(ctx2, rc);
  assert.equal(rc.timeScale.rightOffset(), 4, 'collapsing ladder restores original rightOffset');
  assert.ok(ctx2.texts.some((t) => t.text === '‹'), 'collapsed tab renders expand chevron');

  ctrl.destroy();
});

test('R02: drawOrderbookLadder bottomInset prevents lastPrice badge from overlapping A/L/% controls', () => {
  const ctx = makeImageDataCtx(800, 400);
  const priceToY = (p) => 400 - ((p - 100) / 100) * 400; // price 101 -> y = 396 (bottom edge!)
  drawOrderbookLadder(
    ctx,
    { bids: [[101, 50]], asks: [[105, 80]] },
    {
      priceToY,
      plotWidth: 800,
      plotHeight: 400,
      ladderWidth: 58,
      lastPrice: 102, // y = 392 -> without bottomInset would overlap A/L/%
      showHeader: true,
      showSvp: false,
      compact: true,
      bottomInset: 30,
    },
  );
  // Effective bottom is 370; price 102 (y=392) is clipped cleanly above bottomInset
  const badgeRects = ctx.rects.filter((r) => r.fillStyle.includes('250, 204, 21'));
  for (const r of badgeRects) {
    assert.ok(r.y + r.h <= 370, `lastPrice badge bottom ${r.y + r.h} must stay <= 370`);
  }
});
