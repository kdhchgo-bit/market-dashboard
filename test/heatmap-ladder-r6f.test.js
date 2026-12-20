import test from 'node:test';
import assert from 'node:assert/strict';
import { drawOrderbookLadder, groupOrderbookLevels } from '../src/heatmap-ladder.js';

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

test('groupOrderbookLevels aggregates bids with floor and asks with ceil', () => {
  const bids = [
    [103.8, 2],
    [101.2, 3],
    [99.9, 4],
    [NaN, 5],
    [95, 0],
  ];
  const groupedBids = groupOrderbookLevels(bids, 5, 'bid');
  assert.deepEqual(groupedBids, [
    [100, 5],
    [95, 4],
  ]);

  const asks = [
    [100.1, 2],
    [104.9, 3],
    [105.2, 4],
  ];
  const groupedAsks = groupOrderbookLevels(asks, 5, 'ask');
  assert.deepEqual(groupedAsks, [
    [105, 5],
    [110, 4],
  ]);
});

test('groupOrderbookLevels handles decimal ticks and auto grouping', () => {
  const decimalBids = [
    [100.3, 1.5],
    [100.29, 2.5],
    [100.21, 1.0],
  ];
  assert.deepEqual(groupOrderbookLevels(decimalBids, 0.1, 'bid'), [
    [100.3, 1.5],
    [100.2, 3.5],
  ]);

  const wideBids = [];
  for (let p = 58000; p <= 66000; p += 50) {
    wideBids.push([p, 10]);
  }
  const autoGrouped = groupOrderbookLevels(wideBids, 'auto', 'bid');
  assert.ok(autoGrouped.length > 10 && autoGrouped.length < wideBids.length);

  assert.deepEqual(groupOrderbookLevels([[100, 5]], 0, 'bid'), [[100, 5]]);
  assert.deepEqual(groupOrderbookLevels(null, 5, 'bid'), []);
});

test('drawOrderbookLadder renders COB | SVP headers and split columns when showHeader is true', () => {
  const ctx = makeFakeCtx();
  const priceToY = makeLinearPriceToY(100, 200, 400);
  const count = drawOrderbookLadder(
    ctx,
    { bids: [[140, 100]], asks: [[160, 200]] },
    {
      priceToY,
      plotWidth: 800,
      plotHeight: 400,
      ladderWidth: 120,
      svpBuckets: [{ price: 150, volume: 500 }],
      showHeader: true,
    },
  );

  // 2 headers + 1 SVP bar + 2 COB bars + 2 qty labels = 7
  assert.equal(count, 7);
  const headerTexts = ctx.texts.map((t) => t.text);
  assert.ok(headerTexts.includes('COB'));
  assert.ok(headerTexts.includes('SVP'));

  // COB bars should end at midX (800 - 120/2 = 740)
  const bidRect = ctx.rects.find((r) => r.fillStyle.includes('20, 184, 166'));
  assert.ok(bidRect);
  assert.equal(Math.round(bidRect.x + bidRect.w), 740);
});

test('drawOrderbookLadder respects showCob, showSvp, rangePct, priceGroup, and palette', () => {
  const ctx = makeFakeCtx();
  const priceToY = makeLinearPriceToY(100, 200, 400);

  // rangePct=5 around lastPrice=150 keeps [142.5, 157.5] and filters out 120 and 180
  const count = drawOrderbookLadder(
    ctx,
    {
      bids: [
        [146, 10],
        [147, 20],
        [120, 500],
      ],
      asks: [
        [154, 15],
        [180, 500],
      ],
    },
    {
      priceToY,
      plotWidth: 800,
      plotHeight: 400,
      lastPrice: 150,
      rangePct: 5,
      priceGroup: 5,
      showSvp: false,
      svpBuckets: [{ price: 150, volume: 900 }],
      palette: {
        bidBar: 'rgba(1, 2, 3, 0.5)',
        askBar: 'rgba(4, 5, 6, 0.5)',
      },
    },
  );

  // 1 grouped bid bar (145: 30) + 1 grouped ask bar (155: 15) + 2 labels + 1 lastPrice = 5
  assert.equal(count, 5);
  assert.equal(ctx.rects.filter((r) => r.fillStyle.includes('167, 139, 250')).length, 0);
  assert.equal(ctx.rects.filter((r) => r.fillStyle === 'rgba(1, 2, 3, 0.5)').length, 1);
  assert.equal(ctx.rects.filter((r) => r.fillStyle === 'rgba(4, 5, 6, 0.5)').length, 1);

  // showCob=false skips COB bars and labels
  const svpOnlyCtx = makeFakeCtx();
  const svpOnlyCount = drawOrderbookLadder(
    svpOnlyCtx,
    { bids: [[145, 10]], asks: [[155, 20]] },
    {
      priceToY,
      plotWidth: 800,
      plotHeight: 400,
      showCob: false,
      showSvp: true,
      svpBuckets: [{ price: 150, volume: 300 }],
    },
  );
  assert.equal(svpOnlyCount, 1);
});
