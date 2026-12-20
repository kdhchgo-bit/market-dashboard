import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBubbleRefVolume, drawTradeBubbles } from '../src/heatmap-bubbles.js';

function createMockCtx() {
  const calls = [];
  let saved = 0;
  let restored = 0;
  return {
    calls,
    get savedCount() { return saved; },
    get restoredCount() { return restored; },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    save() { saved += 1; },
    restore() { restored += 1; },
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

test('computeBubbleRefVolume handles empty, invalid, and mixed bubble formats', () => {
  assert.equal(computeBubbleRefVolume([]), 0);
  assert.equal(computeBubbleRefVolume(null), 0);
  assert.equal(computeBubbleRefVolume([{ t: 1, price: 100, buyVol: 0, sellVol: 0 }]), 0);

  assert.equal(
    computeBubbleRefVolume([{ t: 1000, price: 100, buyVol: 40, sellVol: 60 }]),
    100,
  );

  const bubbles = [
    { t: 1, price: 100, buyVol: 5, sellVol: 5 },      // 10
    { t: 2, price: 100, vol: 20, side: 'buy' },       // 20
    { t: 3, price: 100, vol: 30, side: 'sell' },      // 30
    { t: 4, price: 100, buyVol: 40, sellVol: 0 },     // 40
    { t: 5, price: 100, buyVol: 25, sellVol: 25 },    // 50
  ];
  assert.equal(computeBubbleRefVolume(bubbles, 0.5), 30);
  assert.equal(computeBubbleRefVolume(bubbles, 0), 10);
  assert.equal(computeBubbleRefVolume(bubbles, 1), 50);
  // 0.9 * 4 = 3.6 -> 40 + 0.6 * (50 - 40) = 46
  assert.ok(Math.abs(computeBubbleRefVolume(bubbles, 0.9) - 46) < 1e-9);
});

test('drawTradeBubbles returns 0 for missing context, mappers, or empty bubbles', () => {
  const ctx = createMockCtx();
  const timeToX = (t) => t;
  const priceToY = (p) => p;

  assert.equal(drawTradeBubbles(null, [{ t: 10, price: 10, vol: 5, side: 'buy' }], { timeToX, priceToY }), 0);
  assert.equal(drawTradeBubbles(ctx, [{ t: 10, price: 10, vol: 5, side: 'buy' }], {}), 0);
  assert.equal(drawTradeBubbles(ctx, [], { timeToX, priceToY }), 0);
  assert.equal(ctx.calls.length, 0);
});

test('drawTradeBubbles filters by minVolume and renders correct buy/sell colors', () => {
  const ctx = createMockCtx();
  const bubbles = [
    { t: 10, price: 20, buyVol: 4, sellVol: 5 },     // total 9 < 10 -> hidden
    { t: 20, price: 20, buyVol: 10, sellVol: 10 },   // tie -> buy green
    { t: 40, price: 20, buyVol: 5, sellVol: 20 },    // sell > buy -> red
    { t: 60, price: 20, vol: 15, side: 'sell' },     // vol/side sell -> red
    { t: 80, price: 20, vol: 15, side: 'buy' },      // vol/side buy -> green
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => t * 5,
    priceToY: (p) => p * 5,
    plotWidth: 800,
    plotHeight: 400,
    minVolume: 10,
    refVolume: 25,
  });

  assert.equal(drawn, 4);
  assert.equal(ctx.calls.length, 4);
  assert.equal(ctx.savedCount, 1);
  assert.equal(ctx.restoredCount, 1);

  const byX = new Map(ctx.calls.map((c) => [c.x, c]));
  assert.equal(byX.has(50), false); // filtered out
  assert.equal(byX.get(100).fillStyle, 'rgba(34, 197, 94, 0.65)');
  assert.equal(byX.get(100).strokeStyle, '#4ade80');
  assert.equal(byX.get(200).fillStyle, 'rgba(239, 68, 68, 0.65)');
  assert.equal(byX.get(200).strokeStyle, '#f87171');
  assert.equal(byX.get(300).fillStyle, 'rgba(239, 68, 68, 0.65)');
  assert.equal(byX.get(400).fillStyle, 'rgba(34, 197, 94, 0.65)');
});

test('drawTradeBubbles scales radius by sqrt(totalVol / refVol) and clamps to [minRadius, maxRadius]', () => {
  const ctx = createMockCtx();
  const bubbles = [
    { t: 10, price: 10, vol: 1, side: 'buy' },      // tiny -> minRadius (3)
    { t: 30, price: 10, vol: 25, side: 'buy' },     // mid
    { t: 50, price: 10, vol: 100, side: 'buy' },    // 4x vol -> 2x radius of vol=25
    { t: 70, price: 10, vol: 10000, side: 'buy' },  // huge -> maxRadius (26)
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => t * 10,
    priceToY: (p) => p * 10,
    plotWidth: 1000,
    plotHeight: 400,
    minRadius: 3,
    maxRadius: 26,
    refVolume: 100,
  });

  assert.equal(drawn, 4);
  const byX = new Map(ctx.calls.map((c) => [c.x, c]));
  assert.equal(byX.get(100).radius, 3);
  assert.equal(byX.get(700).radius, 26);

  const r25 = byX.get(300).radius;
  const r100 = byX.get(500).radius;
  assert.ok(r25 > 3 && r25 < 26);
  assert.ok(r100 > r25 && r100 < 26);
  assert.ok(Math.abs(r100 / r25 - 2) < 1e-9);
});

test('drawTradeBubbles deduplicates overlapping bubbles in same 4x4px cell keeping largest', () => {
  const ctx = createMockCtx();
  // (101, 51) and (102, 50) both fall into cell (25, 12) for 4x4px grid
  const bubbles = [
    { t: 1, price: 1, buyVol: 10, sellVol: 0 },
    { t: 2, price: 2, buyVol: 0, sellVol: 80 },  // larger -> wins cell
    { t: 3, price: 3, buyVol: 40, sellVol: 0 },  // different cell
  ];

  const coords = {
    1: [101, 51],
    2: [102, 50],
    3: [120, 50],
  };

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => coords[t][0],
    priceToY: (p) => coords[p][1],
    plotWidth: 500,
    plotHeight: 500,
    refVolume: 80,
  });

  assert.equal(drawn, 2);
  assert.equal(ctx.calls.length, 2);
  // Smaller bubble (40) drawn first, larger winner (80, red) drawn last on top
  assert.equal(ctx.calls[0].x, 120);
  assert.equal(ctx.calls[0].fillStyle, 'rgba(34, 197, 94, 0.65)');
  assert.equal(ctx.calls[1].x, 102);
  assert.equal(ctx.calls[1].fillStyle, 'rgba(239, 68, 68, 0.65)');
});

test('drawTradeBubbles culls offscreen bubbles outside plotWidth and plotHeight', () => {
  const ctx = createMockCtx();
  const bubbles = [
    { t: -100, price: 50, vol: 10, side: 'buy' },  // offscreen left
    { t: 500, price: 50, vol: 10, side: 'buy' },   // offscreen right
    { t: 100, price: -100, vol: 10, side: 'buy' }, // offscreen top
    { t: 100, price: 500, vol: 10, side: 'buy' },  // offscreen bottom
    { t: 100, price: 100, vol: 10, side: 'buy' },  // inside
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => t,
    priceToY: (p) => p,
    plotWidth: 200,
    plotHeight: 200,
    maxRadius: 26,
    refVolume: 10,
  });

  assert.equal(drawn, 1);
  assert.equal(ctx.calls[0].x, 100);
  assert.equal(ctx.calls[0].y, 100);
});
