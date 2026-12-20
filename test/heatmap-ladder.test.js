import test from 'node:test';
import assert from 'node:assert/strict';
import { drawOrderbookLadder } from '../src/heatmap-ladder.js';

function makeFakeCtx() {
  const rects = [];
  const texts = [];
  const lines = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let font = '10px sans-serif';
  let textAlign = 'left';
  let textBaseline = 'alphabetic';
  let currentMove = null;

  return {
    rects,
    texts,
    lines,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val) {
      fillStyle = val;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(val) {
      strokeStyle = val;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(val) {
      lineWidth = val;
    },
    get font() {
      return font;
    },
    set font(val) {
      font = val;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(val) {
      textAlign = val;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(val) {
      textBaseline = val;
    },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo(x, y) {
      currentMove = { x, y };
    },
    lineTo(x, y) {
      if (currentMove) {
        lines.push({ x1: currentMove.x, y1: currentMove.y, x2: x, y2: y, strokeStyle });
      }
    },
    stroke() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle });
    },
    fillText(text, x, y) {
      texts.push({ text, x, y, fillStyle, font, textAlign, textBaseline });
    },
  };
}

function makeLinearPriceToY(minPrice = 100, maxPrice = 200, plotHeight = 400) {
  return (price) => {
    const ratio = (price - minPrice) / (maxPrice - minPrice);
    return plotHeight - ratio * plotHeight;
  };
}

test('drawOrderbookLadder renders backdrop, bid/ask bars, and qty labels', () => {
  const ctx = makeFakeCtx();
  const plotWidth = 800;
  const plotHeight = 400;
  const ladderWidth = 76;
  const priceToY = makeLinearPriceToY(100, 200, plotHeight);

  const snapshot = {
    bids: [
      [140, 1200],
      [130, 600],
    ],
    asks: [
      [160, 800],
      [170, 2400],
    ],
  };

  const count = drawOrderbookLadder(ctx, snapshot, {
    priceToY,
    plotWidth,
    plotHeight,
    ladderWidth,
  });

  // 4 bars + 4 qty labels = 8
  assert.equal(count, 8);

  // Backdrop at x = 800 - 76 = 724
  assert.equal(ctx.rects[0].x, 724);
  assert.equal(ctx.rects[0].y, 0);
  assert.equal(ctx.rects[0].w, 76);
  assert.equal(ctx.rects[0].h, 400);

  // Bid bars (teal/green) and Ask bars (orange/red)
  const bidRects = ctx.rects.filter((r) => r.fillStyle.includes('20, 184, 166'));
  const askRects = ctx.rects.filter((r) => r.fillStyle.includes('249, 115, 22'));
  assert.equal(bidRects.length, 2);
  assert.equal(askRects.length, 2);

  // Largest qty (2400) should have wider bar than smallest qty (600)
  const maxAskBar = Math.max(...askRects.map((r) => r.w));
  const minBidBar = Math.min(...bidRects.map((r) => r.w));
  assert.ok(maxAskBar > minBidBar);

  // Quantity labels formatted
  const labelStrings = ctx.texts.map((t) => t.text);
  assert.ok(labelStrings.includes('1.2K'));
  assert.ok(labelStrings.includes('600'));
  assert.ok(labelStrings.includes('800'));
  assert.ok(labelStrings.includes('2.4K'));
});

test('drawOrderbookLadder highlights lastPrice with line and badge', () => {
  const ctx = makeFakeCtx();
  const plotWidth = 600;
  const plotHeight = 300;
  const priceToY = makeLinearPriceToY(100, 200, plotHeight);

  const count = drawOrderbookLadder(
    ctx,
    { bids: [[145, 50]], asks: [[155, 75]] },
    { priceToY, plotWidth, plotHeight, ladderWidth: 80, lastPrice: 150.25 },
  );

  // 2 bars + 2 qty labels + 1 lastPrice marker = 5
  assert.equal(count, 5);
  assert.equal(ctx.lines.length, 1);
  assert.equal(ctx.lines[0].x1, 520);
  assert.equal(ctx.lines[0].x2, 600);
  assert.ok(ctx.texts.some((t) => t.text === '150.25'));
});

test('drawOrderbookLadder renders optional svpBuckets behind COB bars', () => {
  const ctx = makeFakeCtx();
  const plotWidth = 800;
  const plotHeight = 400;
  const priceToY = makeLinearPriceToY(100, 200, plotHeight);

  const svpBuckets = [
    { price: 120, volume: 500 },
    { price: 150, volume: 1500 },
    { price: 180, volume: 900 },
  ];

  const count = drawOrderbookLadder(
    ctx,
    { bids: [[140, 100]], asks: [[160, 200]] },
    { priceToY, plotWidth, plotHeight, svpBuckets },
  );

  // 3 SVP bars + 2 COB bars + 2 qty labels = 7
  assert.equal(count, 7);

  const svpRects = ctx.rects.filter((r) => r.fillStyle.includes('167, 139, 250'));
  assert.equal(svpRects.length, 3);
  // SVP bars should be drawn before COB bars
  const firstSvpIdx = ctx.rects.findIndex((r) => r.fillStyle.includes('167, 139, 250'));
  const firstCobIdx = ctx.rects.findIndex((r) => r.fillStyle.includes('20, 184, 166'));
  assert.ok(firstSvpIdx >= 0 && firstSvpIdx < firstCobIdx);
});

test('drawOrderbookLadder handles invalid inputs, empty snapshot, and dense levels safely', () => {
  const ctx = makeFakeCtx();
  const priceToY = makeLinearPriceToY(100, 200, 200);

  assert.equal(drawOrderbookLadder(null, { bids: [[150, 10]], asks: [] }, { priceToY, plotWidth: 400, plotHeight: 200 }), 0);
  assert.equal(drawOrderbookLadder(ctx, { bids: [[150, 10]], asks: [] }, { priceToY: null, plotWidth: 400, plotHeight: 200 }), 0);
  assert.equal(drawOrderbookLadder(ctx, { bids: [[150, 10]], asks: [] }, { priceToY, plotWidth: 0, plotHeight: 200 }), 0);
  assert.equal(drawOrderbookLadder(ctx, { bids: [[150, 10]], asks: [] }, { priceToY, plotWidth: 400, plotHeight: 200, ladderWidth: 0 }), 0);

  // Empty snapshot with out-of-range lastPrice and invalid entries
  const emptyCount = drawOrderbookLadder(
    ctx,
    { bids: [[NaN, 10], [150, 0], [50, 100]], asks: null },
    { priceToY, plotWidth: 400, plotHeight: 200, lastPrice: 999 },
  );
  assert.equal(emptyCount, 0);

  // Dense levels: all bars drawn, labels culled to avoid overlap
  const denseCtx = makeFakeCtx();
  const denseBids = [];
  for (let p = 101; p <= 150; p += 0.5) {
    denseBids.push([p, p * 10]);
  }
  const denseCount = drawOrderbookLadder(
    denseCtx,
    { bids: denseBids, asks: [] },
    { priceToY, plotWidth: 400, plotHeight: 200 },
  );
  const drawnBars = denseCtx.rects.filter((r) => r.fillStyle.includes('20, 184, 166')).length;
  assert.equal(drawnBars, denseBids.length);
  assert.ok(denseCtx.texts.length < denseBids.length);
  assert.equal(denseCount, drawnBars + denseCtx.texts.length);
});
