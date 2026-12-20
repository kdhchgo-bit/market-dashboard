import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCvdSeries,
  drawVolumeCvdSubpanel,
} from '../src/heatmap-subpanel.js';

function makeMockCtx() {
  const rects = [];
  const lineOps = [];
  const clipRects = [];
  let saved = 0;
  let restored = 0;
  let stroked = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;

  return {
    rects,
    lineOps,
    clipRects,
    get saved() { return saved; },
    get restored() { return restored; },
    get stroked() { return stroked; },
    get fillStyle() { return fillStyle; },
    set fillStyle(v) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v) { strokeStyle = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v) { lineWidth = v; },
    save() { saved++; },
    restore() { restored++; },
    beginPath() { lineOps.push({ op: 'beginPath' }); },
    rect(x, y, w, h) { clipRects.push({ x, y, w, h }); },
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle });
    },
    moveTo(x, y) {
      lineOps.push({ op: 'moveTo', x, y, strokeStyle, lineWidth });
    },
    lineTo(x, y) {
      lineOps.push({ op: 'lineTo', x, y, strokeStyle, lineWidth });
    },
    stroke() {
      stroked++;
    },
  };
}

test('computeCvdSeries: computes totalVol, delta, and cumulative cvd', () => {
  assert.deepEqual(computeCvdSeries(), []);
  assert.deepEqual(computeCvdSeries([]), []);

  const series = computeCvdSeries([
    { t: 1000, buyVol: 12, sellVol: 5 },
    { t: 2000, buyVol: 3, sellVol: 10 },
    { t: 3000, buyVol: 7, sellVol: 7 },
    null,
    { t: 'bad', buyVol: 1, sellVol: 1 },
    { t: 4000, buyVol: -5, sellVol: 4 },
  ]);

  assert.deepEqual(series, [
    { t: 1000, buyVol: 12, sellVol: 5, totalVol: 17, delta: 7, cvd: 7 },
    { t: 2000, buyVol: 3, sellVol: 10, totalVol: 13, delta: -7, cvd: 0 },
    { t: 3000, buyVol: 7, sellVol: 7, totalVol: 14, delta: 0, cvd: 0 },
    { t: 4000, buyVol: 0, sellVol: 4, totalVol: 4, delta: -4, cvd: -4 },
  ]);
});

test('drawVolumeCvdSubpanel: guards invalid inputs and empty series', () => {
  const ctx = makeMockCtx();
  const timeToX = (t) => t;

  assert.deepEqual(drawVolumeCvdSubpanel(null, [], { timeToX, x: 0, y: 0, width: 100, height: 50 }), {
    barsDrawn: 0,
    pointsDrawn: 0,
  });
  assert.deepEqual(drawVolumeCvdSubpanel(ctx, [], { x: 0, y: 0, width: 100, height: 50 }), {
    barsDrawn: 0,
    pointsDrawn: 0,
  });
  assert.deepEqual(drawVolumeCvdSubpanel(ctx, [], { timeToX, x: 0, y: 0, width: 0, height: 50 }), {
    barsDrawn: 0,
    pointsDrawn: 0,
  });

  const emptyRes = drawVolumeCvdSubpanel(ctx, [], {
    timeToX,
    x: 10,
    y: 200,
    width: 300,
    height: 80,
  });
  assert.deepEqual(emptyRes, { barsDrawn: 0, pointsDrawn: 0 });
  assert.equal(ctx.rects.length, 1);
  assert.deepEqual(ctx.rects[0], {
    x: 10,
    y: 200,
    w: 300,
    h: 80,
    fillStyle: 'rgba(11, 15, 25, 0.72)',
  });
  assert.equal(ctx.saved, 1);
  assert.equal(ctx.restored, 1);
});

test('drawVolumeCvdSubpanel: renders background, buy/sell bars, and CVD line within bounds', () => {
  const ctx = makeMockCtx();
  const series = computeCvdSeries([
    { t: 0, buyVol: 10, sellVol: 5 },
    { t: 100, buyVol: 20, sellVol: 10 },
    { t: 200, buyVol: 5, sellVol: 25 },
    { t: 500, buyVol: 50, sellVol: 50 }, // outside [10, 310]
  ]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => 50 + t,
    x: 10,
    y: 300,
    width: 300,
    height: 100,
  });

  assert.deepEqual(res, { barsDrawn: 3, pointsDrawn: 3 });

  // 1 background rect + 3 buy rects + 3 sell rects = 7
  assert.equal(ctx.rects.length, 7);
  assert.equal(ctx.rects[0].x, 10);
  assert.equal(ctx.rects[0].y, 300);
  assert.equal(ctx.rects[0].w, 300);
  assert.equal(ctx.rects[0].h, 100);

  for (let i = 1; i < ctx.rects.length; i++) {
    const r = ctx.rects[i];
    assert.ok(r.y >= 300 && r.y + r.h <= 400, `bar ${i} within vertical bounds`);
    assert.ok(r.h > 0, `bar ${i} has positive height`);
  }

  // Buy bars use green, sell bars use red
  const buyRects = ctx.rects.slice(1).filter((r) => r.fillStyle.includes('34, 197, 94'));
  const sellRects = ctx.rects.slice(1).filter((r) => r.fillStyle.includes('239, 68, 68'));
  assert.equal(buyRects.length, 3);
  assert.equal(sellRects.length, 3);

  // CVD line drawn with moveTo + 2 lineTo + stroke
  const moves = ctx.lineOps.filter((op) => op.op === 'moveTo');
  const lines = ctx.lineOps.filter((op) => op.op === 'lineTo');
  assert.equal(moves.length, 1);
  assert.equal(lines.length, 2);
  assert.equal(ctx.stroked, 1);
  assert.equal(moves[0].x, 50);
  assert.equal(lines[0].x, 150);
  assert.equal(lines[1].x, 250);
  assert.ok(Number.isFinite(moves[0].y) && moves[0].y >= 300 && moves[0].y <= 400);
  assert.ok(Number.isFinite(lines[0].y) && lines[0].y >= 300 && lines[0].y <= 400);
  assert.ok(Number.isFinite(lines[1].y) && lines[1].y >= 300 && lines[1].y <= 400);
});

test('drawVolumeCvdSubpanel: handles zero-volume buckets and flat CVD safely', () => {
  const ctx = makeMockCtx();
  const series = computeCvdSeries([
    { t: 10, buyVol: 0, sellVol: 0 },
    { t: 20, buyVol: 0, sellVol: 0 },
  ]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => t * 5,
    x: 0,
    y: 100,
    width: 200,
    height: 60,
    cvdColor: '#ffffff',
  });

  assert.deepEqual(res, { barsDrawn: 0, pointsDrawn: 2 });
  assert.equal(ctx.rects.length, 1); // background only
  assert.equal(ctx.stroked, 1);

  const moves = ctx.lineOps.filter((op) => op.op === 'moveTo');
  const lines = ctx.lineOps.filter((op) => op.op === 'lineTo');
  assert.equal(moves[0].y, 130); // midpoint of [100, 160]
  assert.equal(lines[0].y, 130);
  assert.equal(moves[0].strokeStyle, '#ffffff');
});
