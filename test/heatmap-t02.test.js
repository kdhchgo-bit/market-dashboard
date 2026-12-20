import test from 'node:test';
import assert from 'node:assert/strict';
import { drawTradeBubbles } from '../src/heatmap-bubbles.js';
import { drawOrderbookLadder } from '../src/heatmap-ladder.js';
import { computeCvdSeries, drawVolumeCvdSubpanel } from '../src/heatmap-subpanel.js';

function createBubbleMockCtx() {
  const calls = [];
  const texts = [];
  return {
    calls,
    texts,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {
      this.globalAlpha = 1;
    },
    beginPath() {},
    arc(x, y, radius, startAngle, endAngle) {
      this._pending = { x, y, radius, startAngle, endAngle, globalAlphaFill: this.globalAlpha };
    },
    fill() {
      if (this._pending) {
        this._pending.fillStyle = this.fillStyle;
        this._pending.globalAlphaFill = this.globalAlpha;
      }
    },
    stroke() {
      if (this._pending) {
        this._pending.strokeStyle = this.strokeStyle;
        this._pending.globalAlphaStroke = this.globalAlpha;
        calls.push(this._pending);
        this._pending = null;
      }
    },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fillStyle: this.fillStyle });
    },
  };
}

function createLadderMockCtx() {
  const rects = [];
  const texts = [];
  const lines = [];
  return {
    rects,
    texts,
    lines,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo(x, y) {
      this._m = { x, y };
    },
    lineTo(x, y) {
      if (this._m) lines.push({ x1: this._m.x, y1: this._m.y, x2: x, y2: y });
    },
    stroke() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle: this.fillStyle });
    },
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fillStyle: this.fillStyle });
    },
  };
}

function createSubpanelMockCtx() {
  const rects = [];
  const lineOps = [];
  const arcs = [];
  const texts = [];
  return {
    rects,
    lineOps,
    arcs,
    texts,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {
      lineOps.push({ op: 'beginPath' });
    },
    rect() {},
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle: this.fillStyle });
    },
    moveTo(x, y) {
      lineOps.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      lineOps.push({ op: 'lineTo', x, y });
    },
    arc(cx, cy, r, s, e) {
      arcs.push({ cx, cy, r, s, e });
    },
    fill() {},
    stroke() {},
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y, fillStyle: this.fillStyle });
    },
  };
}

test('T02 Bubbles: caps max radius, adapts to barSpacing zoom, mitigates overlap, and applies translucent alpha', () => {
  const ctx = createBubbleMockCtx();
  const bubbles = [
    { t: 1000, price: 100, vol: 500, side: 'buy' },
    { t: 1002, price: 100.1, vol: 120, side: 'sell' },
    { t: 2000, price: 105, vol: 50000, side: 'buy' },
  ];

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => (t - 1000) * 0.2 + 50,
    priceToY: (p) => 300 - (p - 100) * 20,
    plotWidth: 800,
    plotHeight: 400,
    bubbleScale: 1.0,
    maxRadius: 26,
    barSpacing: 4,
    refVolume: 500,
  });

  assert.equal(drawn, 2);
  assert.equal(ctx.calls.length, 2);

  const maxDrawnR = Math.max(...ctx.calls.map((c) => c.radius));
  assert.ok(maxDrawnR <= 16, `Expected maxDrawnR <= 16, got ${maxDrawnR}`);

  assert.ok(ctx.calls.every((c) => c.globalAlphaFill < 0.85));
  assert.equal(ctx.texts.length, 1);
  assert.equal(ctx.texts[0].text, '50K');
});

test('T02 Bubbles: auto-filters tiny noise trades when dense in chart mode', () => {
  const ctx = createBubbleMockCtx();
  const bubbles = [];
  for (let i = 0; i < 140; i++) {
    bubbles.push({
      t: 1000 + i * 1000,
      price: 100 + (i % 5),
      vol: i < 10 ? 1000 : 1,
      side: i % 2 === 0 ? 'buy' : 'sell',
    });
  }

  const drawn = drawTradeBubbles(ctx, bubbles, {
    timeToX: (t) => (t - 1000) * 0.005 + 10,
    priceToY: (p) => 200 - (p - 100) * 30,
    plotWidth: 900,
    plotHeight: 400,
    bubbleScale: 1.0,
    maxRadius: 26,
    refVolume: 1000,
  });

  assert.ok(drawn <= 15, `Expected dense noise trades filtered out, got ${drawn}`);
});

test('T02 Ladder: split COB|SVP widens default width and renders heat-colored SVP with numeric labels', () => {
  const ctx = createLadderMockCtx();
  const priceToY = (p) => 400 - (p - 100) * 4;
  const count = drawOrderbookLadder(
    ctx,
    { bids: [[140, 120]], asks: [[160, 240]] },
    {
      priceToY,
      plotWidth: 800,
      plotHeight: 400,
      lastPrice: 150,
      midPrice: 150,
      showHeader: true,
      svpBuckets: [
        { price: 140, volume: 300 },
        { price: 150, volume: 1200 },
        { price: 160, volume: 600 },
      ],
    },
  );

  assert.equal(ctx.rects[0].x, 664);
  assert.equal(ctx.rects[0].w, 136);

  const textValues = ctx.texts.map((t) => t.text);
  assert.ok(textValues.includes('COB'));
  assert.ok(textValues.includes('SVP'));
  assert.ok(textValues.includes('1.2K'));
  assert.ok(textValues.includes('600'));
  assert.ok(textValues.includes('300'));
  assert.ok(count >= 10);
});

test('T02 Subpanel: respects rightReservedWidth, stepLine, showAxis, and showLegend without overlapping right controls', () => {
  const ctx = createSubpanelMockCtx();
  const series = computeCvdSeries([
    { t: 10, buyVol: 20, sellVol: 5 },
    { t: 20, buyVol: 5, sellVol: 30 },
    { t: 30, buyVol: 40, sellVol: 10 },
  ]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => t * 10,
    x: 0,
    y: 300,
    width: 500,
    height: 80,
    rightReservedWidth: 136,
    reserveGaugeSpace: true,
    stepLine: true,
    showBorder: true,
    showAxis: true,
    showLegend: true,
    showGauge: true,
  });

  assert.equal(ctx.rects[0].w, 364);
  assert.ok(ctx.arcs.length >= 2);
  for (const a of ctx.arcs) {
    assert.ok(a.cx + a.r <= 364, `Gauge right edge ${a.cx + a.r} must stay left of 364`);
  }

  const lineTos = ctx.lineOps.filter((o) => o.op === 'lineTo');
  assert.ok(lineTos.length >= 2);
  assert.ok(res.pointsDrawn >= 2);

  const labels = ctx.texts.map((t) => t.text);
  assert.ok(labels.some((s) => s.includes('거래량 / CVD')));
  assert.ok(labels.includes('CVD'));
});
