import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inferBarIntervalSec,
  resolveAdaptiveSessionConfig,
  computeViewportAutoPriceStep,
} from '../src/tpo-calc.js';
import { createTpoController } from '../src/tpo.js';

function makeBars(stepSec, count, startPrice, amp, vol) {
  const endSec = Math.floor(Date.UTC(2026, 11, 4, 1, 27, 0) / 1000);
  const startSec = endSec - (count - 1) * stepSec;
  const bars = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const target = startPrice + Math.sin(i / 20) * amp;
    const open = p;
    const close = open + (target - open) * 0.15 + ((i % 3) - 1) * vol * 0.35;
    const high = Math.max(open, close) + vol * 0.5;
    const low = Math.min(open, close) - vol * 0.5;
    bars.push({ time: startSec + i * stepSec, open, high, low, close, volume: 100 });
    p = close;
  }
  return bars;
}

function createRecordingCtx(width = 1400, height = 780) {
  const fillRects = [];
  const fillTexts = [];
  const stateStack = [];
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px Inter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const ctx = {
    canvas: { width, height },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    save() { stateStack.push({ ...state }); },
    restore() { const prev = stateStack.pop(); if (prev) Object.assign(state, prev); },
    scale() {},
    setLineDash() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    closePath() {},
    clip() {},
    fill() {},
    stroke() {},
    strokeRect() {},
    strokeText() {},
    measureText(t) { return { width: String(t).length * 6.5 }; },
    fillRect(x, y, w, h) { fillRects.push({ x, y, w, h, fillStyle: state.fillStyle }); },
    fillText(text, x, y) { fillTexts.push({ text: String(text), x, y, fillStyle: state.fillStyle }); },
  };
  return { ctx, fillRects, fillTexts };
}

test('E2-1: resolveAdaptiveSessionConfig adapts 1m/5m/15m to legible sessions & blocks', () => {
  const bars1m = makeBars(60, 260, 53200, 400, 40);
  const bars5m = makeBars(300, 260, 53200, 900, 90);
  const bars15m = makeBars(900, 260, 56000, 2500, 180);

  assert.equal(inferBarIntervalSec(bars1m), 60);
  assert.equal(inferBarIntervalSec(bars5m), 300);
  assert.equal(inferBarIntervalSec(bars15m), 900);

  const cfg1m = resolveAdaptiveSessionConfig(bars1m);
  assert.equal(cfg1m.sessionInterval, '1h');
  assert.equal(cfg1m.blockInterval, '5m');

  const cfg5m = resolveAdaptiveSessionConfig(bars5m);
  assert.equal(cfg5m.sessionInterval, '4h');
  assert.equal(cfg5m.blockInterval, '15m');

  const cfg15m = resolveAdaptiveSessionConfig(bars15m);
  assert.equal(cfg15m.sessionInterval, '4h');
  assert.equal(cfg15m.blockInterval, '30m');
});

test('E2-2: computeViewportAutoPriceStep produces readable row height on 1m instead of giant 200-USDT blocks', () => {
  // 1m viewport: 1,300 USDT across 520px -> pxPerPrice = 0.4
  const step1m = computeViewportAutoPriceStep({
    pxPerPrice: 0.4,
    visiblePriceSpan: 1300,
    sessionPriceSpan: 500,
    plotHeight: 520,
    tickSize: 0.1,
    targetRowHeightPx: 12,
  });
  const rowH = step1m * 0.4;
  assert.ok(step1m <= 50, `Expected 1m step <= 50, got ${step1m}`);
  assert.ok(rowH >= 8 && rowH <= 22, `Expected 1m rowHeightPx in [8, 22], got ${rowH}`);
});

test('E2-3: TpoPrimitive.draw auto-adapts 1m/5m/15m with multiple sessions and renders TPO letters', () => {
  for (const [label, stepSec, amp, vol, minSessions] of [
    ['1m', 60, 400, 45, 4],
    ['5m', 300, 850, 95, 5],
    ['15m', 900, 2200, 180, 10],
  ]) {
    const bars = makeBars(stepSec, 260, 53200, amp, vol);
    const ctrl = createTpoController({
      session: '4h',
      blockMinutes: 30,
      rowSizeMode: 'auto',
      displayMode: 'auto',
      tickSize: 0.1,
    });
    ctrl.compute(bars);
    const prim = ctrl.getPrimitive();

    const t0 = bars[0].time;
    const t1 = bars[bars.length - 1].time;
    const lo = Math.min(...bars.map((b) => b.low)) - 100;
    const hi = Math.max(...bars.map((b) => b.high)) + 100;
    const { ctx, fillTexts } = createRecordingCtx(1400, 780);

    prim.draw(ctx, {
      dpr: 1,
      plotWidth: 1400,
      plotHeight: 780,
      bars: () => bars,
      timeToX: (t) => 20 + ((t - t0) / Math.max(1, t1 - t0)) * 1340,
      priceToY: (p) => 560 - ((p - lo) / Math.max(1, hi - lo)) * 520,
    });

    const stats = prim._lastDrawStats;
    assert.ok(stats.drawnSessions >= minSessions, `${label}: expected >= ${minSessions} sessions, got ${stats.drawnSessions}`);
    const tpoLetters = fillTexts.filter((t) => /^[A-Za-z]$/.test(t.text));
    assert.ok(tpoLetters.length >= 20, `${label}: expected >= 20 TPO letter glyphs, got ${tpoLetters.length}`);
  }
});
