import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateBubblesByBucket,
  drawTradeBubbles,
  normalizeTradeSide,
} from '../src/heatmap-bubbles.js';

function createMockCtx() {
  const calls = [];
  return {
    calls,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    save() {},
    restore() {},
    beginPath() {},
    arc(x, y, radius, startAngle, endAngle) {
      this._pending = { x, y, radius, startAngle, endAngle };
    },
    fill() {
      if (this._pending) this._pending.fillStyle = this.fillStyle;
    },
    stroke() {
      if (this._pending) {
        this._pending.strokeStyle = this.strokeStyle;
        this._pending.lineWidth = this.lineWidth;
        calls.push(this._pending);
        this._pending = null;
      }
    },
  };
}

test('M15: normalizeTradeSide maps buy/ask/b to buy and sell/bid/s to sell', () => {
  assert.equal(normalizeTradeSide('buy'), 'buy');
  assert.equal(normalizeTradeSide(' ASK '), 'buy');
  assert.equal(normalizeTradeSide('b'), 'buy');
  assert.equal(normalizeTradeSide('sell'), 'sell');
  assert.equal(normalizeTradeSide(' Bid '), 'sell');
  assert.equal(normalizeTradeSide('S'), 'sell');
  assert.equal(normalizeTradeSide('unknown'), null);
  assert.equal(normalizeTradeSide(null), null);
});

test('M15: drawTradeBubbles renders ask as buy (green) and bid as sell (red)', () => {
  const ctx = createMockCtx();
  const bubbles = [
    { t: 10, price: 100, vol: 20, side: 'ask' },
    { t: 30, price: 100, vol: 25, side: 'bid' },
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => t * 10,
    priceToY: (p) => p,
    plotWidth: 500,
    plotHeight: 300,
    refVolume: 25,
  });

  assert.equal(drawn, 2);
  const byX = new Map(ctx.calls.map((c) => [c.x, c]));
  assert.equal(byX.get(100).fillStyle, 'rgba(34, 197, 94, 0.65)');
  assert.equal(byX.get(300).fillStyle, 'rgba(239, 68, 68, 0.65)');
});

test('aggregateBubblesByBucket aggregates by clamped aggMs (100-5000ms) and optional priceStep', () => {
  const bubbles = [
    { t: 1010, price: 100.12, vol: 5, side: 'ask' },
    { t: 1080, price: 100.18, vol: 3, side: 'bid' },
    { t: 1250, price: 100.15, vol: 4, side: 'buy' },
  ];

  // Clamp below 100ms -> 100ms
  const agg100 = aggregateBubblesByBucket(bubbles, { aggMs: 20, priceStep: 0.1 });
  assert.equal(agg100.length, 2);
  assert.deepEqual(agg100[0], {
    t: 1000,
    price: 100.1,
    buyVol: 5,
    sellVol: 3,
    totalVol: 8,
  });
  assert.deepEqual(agg100[1], {
    t: 1200,
    price: 100.1,
    buyVol: 4,
    sellVol: 0,
    totalVol: 4,
  });

  // Clamp above 5000ms -> 5000ms
  const agg5000 = aggregateBubblesByBucket(bubbles, { aggMs: 10000, priceStep: 1 });
  assert.equal(agg5000.length, 1);
  assert.deepEqual(agg5000[0], {
    t: 0,
    price: 100,
    buyVol: 9,
    sellVol: 3,
    totalVol: 12,
  });

  // aggMs: 0 -> passthrough normalized
  const passthrough = aggregateBubblesByBucket(bubbles, { aggMs: 0 });
  assert.equal(passthrough.length, 3);
});

test('drawTradeBubbles supports aggMs, scaleMultiplier, midPrice/rangePct filtering, and cellSize=0', () => {
  const ctx = createMockCtx();
  const bubbles = [
    { t: 1010, price: 100, vol: 10, side: 'buy' },
    { t: 1050, price: 100, vol: 15, side: 'ask' },   // merges with t=1010 under aggMs=200 -> total 25
    { t: 1020, price: 102, vol: 25, side: 'sell' },  // within ±5% of 100
    { t: 1030, price: 120, vol: 50, side: 'buy' },   // outside ±5% of 100 -> filtered
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => (t - 1000) + 50,
    priceToY: (p) => p,
    plotWidth: 500,
    plotHeight: 300,
    aggMs: 200,
    midPrice: 100,
    rangePct: 5,
    scaleMultiplier: 1.5,
    refVolume: 25,
    cellSize: 0,
  });

  // Both t=1000/p=100 and t=1000/p=102 map to x=50, y=100 & 102 (same 4x4 cell),
  // but cellSize=0 relaxes overlap so both draw.
  assert.equal(drawn, 2);
  assert.equal(ctx.calls.length, 2);

  // maxRadius(26) * RADIUS_SCALE(0.65) * 1.5 * sqrt(25/25) = 25.35
  const expectedR = 26 * 0.65 * 1.5;
  assert.ok(Math.abs(ctx.calls[0].radius - expectedR) < 1e-9);
});
