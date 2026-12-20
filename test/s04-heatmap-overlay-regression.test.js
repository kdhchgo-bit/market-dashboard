import test from 'node:test';
import assert from 'node:assert/strict';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import { drawOrderbookLadder } from '../src/heatmap-ladder.js';
import { drawTradeBubbles } from '../src/heatmap-bubbles.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

function makeImageDataCtx(width = 1280, height = 800, { scaleLog = null } = {}) {
  let captured = null;
  const rects = [];
  const texts = [];
  const arcs = [];
  let transformA = 1;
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
    getTransform() { return { a: transformA, b: 0, c: 0, d: transformA, e: 0, f: 0 }; },
    scale(sx, sy) {
      transformA *= sx;
      if (scaleLog) scaleLog.push([sx, sy]);
    },
    save() {},
    restore() { transformA = 1; },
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
  };
}

function makeRc({ bars, barSpacing = 5, rightOffset = 18, plotWidth = 1280, plotHeight = 800, minPrice = 51800, maxPrice = 54800, dpr = 1 }) {
  let curRightOffset = rightOffset;
  return {
    plotWidth,
    plotHeight,
    dpr,
    bars: () => bars,
    timeScale: {
      barSpacing,
      options: { rightOffset: curRightOffset },
      rightOffset: () => curRightOffset,
      setRightOffset(v) { curRightOffset = v; this.options.rightOffset = v; },
      indexToX(index) {
        const rightEdgeIdx = bars.length - 1 + curRightOffset;
        return plotWidth - (rightEdgeIdx - index) * barSpacing;
      },
      visibleRange: () => ({ from: 0, to: bars.length - 1 }),
    },
    priceScale: {
      priceToY: (p) => plotHeight - ((p - minPrice) / (maxPrice - minPrice)) * plotHeight,
      yToPrice: (y) => minPrice + ((plotHeight - y) / plotHeight) * (maxPrice - minPrice),
    },
  };
}

test('S04: BTCUSDT tiny-tick bucket=0.1 (near +/-$7) enriches from snapshot to paint full-height Bookmap walls across 51800..54800', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 0.1 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 260 }, (_, i) => ({
    time: t0 + i * 60,
    open: 53000,
    high: 53600,
    low: 52400,
    close: 52966,
  }));

  // Build realistic Binance snapshot spanning 52000..54600 with major walls at 53700 (ask 1200) and 52200 (bid 1000)
  const bids = [];
  const asks = [];
  for (let p = 52966; p >= 52000; p -= 5) {
    const qty = Math.abs(p - 52200) <= 10 ? 450 : Math.abs(p - 52500) <= 10 ? 220 : 12 + (p % 15);
    bids.push([p, qty]);
  }
  for (let p = 52966.1; p <= 54600; p += 5) {
    const qty = Math.abs(p - 53700) <= 10 ? 520 : Math.abs(p - 53400) <= 10 ? 240 : 10 + (Math.round(p) % 14);
    asks.push([Number(p.toFixed(1)), qty]);
  }

  // Simulate feeds/orderflow.mjs + market-service.mjs live stream: bucket=0.1, nearLevels=140, farDistanceRatio=0.05
  const firstObs = bars[257].time * 1000;
  const cols = [];
  for (let i = 0; i < 60; i++) {
    const col = buildWideDepthColumn({
      bids,
      asks,
      t: firstObs + i * 3000,
      seq: i + 1,
      bucket: 0.1,
      nearLevels: 140,
      farDistanceRatio: 0.05,
      maxDistanceRatio: 0.15,
    });
    cols.push(col);
  }

  prim.setHistory(cols, 0.1, {
    snapshot: { bids, asks, lastPrice: 52966 },
  });

  const ctx = makeImageDataCtx(1280, 800);
  const rc = makeRc({ bars, barSpacing: 4.6, rightOffset: 10, plotWidth: 1280, plotHeight: 800 });
  prim.draw(ctx, rc);

  const img = ctx.imageData;
  assert.ok(img, 'expected ImageData output');
  const stats = prim.getDebugStats();
  assert.equal(stats.hasWideLayer, true, 'expected snapshot wide layer to be active');

  // Probe right margin (between last bar and COB) at 53700 (ask wall) and 52200 (bid wall)
  const lastBarRight = rc.timeScale.indexToX(bars.length - 1) + 2.3;
  const probeX = Math.round(lastBarRight + 15);
  const readMaxR = (price) => {
    const y0 = Math.round(rc.priceScale.priceToY(price));
    let maxR = 0;
    let maxA = 0;
    for (let dy = -6; dy <= 6; dy++) {
      const cy = Math.max(0, Math.min(img.height - 1, y0 + dy));
      const idx = (cy * img.width + probeX) * 4;
      if (img.data[idx] > maxR) maxR = img.data[idx];
      if (img.data[idx + 3] > maxA) maxA = img.data[idx + 3];
    }
    return { maxR, maxA };
  };

  const askWall = readMaxR(53700);
  const bidWall = readMaxR(52200);
  assert.ok(askWall.maxA >= 200 && askWall.maxR >= 200, `expected bright ask wall at 53700, got ${JSON.stringify(askWall)}`);
  assert.ok(bidWall.maxA >= 200 && bidWall.maxR >= 200, `expected bright bid wall at 52200, got ${JSON.stringify(bidWall)}`);
});

test('S04: DPR physical-pixel canvas applies ctx.scale(dpr, dpr) once', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 10 });
  const scaleLog = [];
  const ctx = makeImageDataCtx(1000, 500, { scaleLog });
  const bars = [{ time: 1700000000, open: 100, high: 110, low: 90, close: 105 }];
  const rc = makeRc({ bars, barSpacing: 10, plotWidth: 500, plotHeight: 250, minPrice: 80, maxPrice: 120, dpr: 2 });
  prim.setSnapshot({ bids: [[100, 50]], asks: [[105, 60]], lastPrice: 102 });
  prim.draw(ctx, rc);
  assert.deepEqual(scaleLog, [[2, 2]], 'expected ctx.scale(2, 2) for openalgo-charts physical-pixel canvas');
});

test('S04: chart-mode bubbles cap radius to <= 11px so candles are never occluded', () => {
  const arcs = [];
  const ctx = {
    lineWidth: 1,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    save() {},
    restore() {},
    beginPath() {},
    arc(x, y, r) { arcs.push(r); },
    fill() {},
    stroke() {},
  };
  const bubbles = [
    { t: 1000, price: 53000, buyVol: 50000, sellVol: 0 },
    { t: 2000, price: 52900, buyVol: 0, sellVol: 80000 },
  ];
  drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => (t === 1000 ? 100 : 200),
    priceToY: (p) => (p === 53000 ? 100 : 200),
    plotWidth: 800,
    plotHeight: 500,
    barSpacing: 5,
    bubbleScale: 1.0,
    maxRadius: 14,
  });
  assert.equal(arcs.length, 2);
  assert.ok(Math.max(...arcs) <= 11, `expected max bubble radius <= 11, got ${Math.max(...arcs)}`);
});

test('S04: COB ladder respects topInset (실시간 badge), bottomInset (A/L/%), rightInset (price axis), and >=14px label spacing', () => {
  const ctx = makeImageDataCtx(1000, 600);
  const bids = Array.from({ length: 40 }, (_, i) => [52900 - i * 20, 100 + i * 25]);
  const asks = Array.from({ length: 40 }, (_, i) => [53000 + i * 20, 110 + i * 20]);
  const priceToY = (p) => 600 - ((p - 52000) / 2000) * 600;
  drawOrderbookLadder(ctx, { bids, asks }, {
    priceToY,
    plotWidth: 1000,
    plotHeight: 600,
    ladderWidth: 100,
    lastPrice: 52950,
    midPrice: 52950,
    showHeader: true,
    showSvp: true,
    svpBuckets: Array.from({ length: 20 }, (_, i) => ({ price: 52200 + i * 80, volume: 300 + i * 100 })),
    compact: true,
    topInset: 28,
    bottomInset: 44,
    rightInset: 6,
    showLastPriceBadge: true,
  });

  // Backdrop starts at y=28 and ends at y=556 (600 - 44), right edge at 994 (1000 - 6)
  const backdrop = ctx.rects[0];
  assert.equal(backdrop.y, 28, 'ladder backdrop must start below topInset=28');
  assert.equal(backdrop.y + backdrop.h, 556, 'ladder backdrop must end above bottomInset=44');
  assert.equal(backdrop.x + backdrop.w, 994, 'ladder right edge must leave rightInset=6');

  // Numeric COB labels (left column, x < 944) must have >= 14px vertical separation
  const cobNums = ctx.texts
    .filter((t) => t.text !== 'COB' && t.text !== 'SVP' && t.x < 944)
    .map((t) => t.y)
    .sort((a, b) => a - b);
  for (let i = 1; i < cobNums.length; i++) {
    assert.ok(cobNums[i] - cobNums[i - 1] >= 13.9, `COB label overlap detected: gap=${cobNums[i] - cobNums[i - 1]}`);
  }
});
