import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_RENDER_OPTIONS,
  drawTpoProfiles,
} from '../src/tpo-renderer.js';
import { drawTpoSummaryTable } from '../src/tpo-table.js';
import { createTpoController } from '../src/tpo.js';

function createMockCtx(width = 1400, height = 800) {
  const fillRects = [];
  const fillTexts = [];
  const fills = [];
  const strokes = [];
  let path = [];
  const stack = [];
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px Inter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineDash: [],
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
    save() { stack.push({ ...state, lineDash: [...state.lineDash] }); },
    restore() { const p = stack.pop(); if (p) Object.assign(state, p); },
    scale() {},
    setLineDash(d) { state.lineDash = [...d]; },
    beginPath() { path = []; },
    moveTo(x, y) { path.push({ op: 'moveTo', x, y }); },
    lineTo(x, y) { path.push({ op: 'lineTo', x, y }); },
    rect(x, y, w, h) { path.push({ op: 'rect', x, y, w, h }); },
    closePath() { path.push({ op: 'closePath' }); },
    clip() {},
    measureText(text) { return { width: String(text).length * 6.5 }; },
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, fillStyle: state.fillStyle, globalAlpha: state.globalAlpha });
    },
    strokeRect(x, y, w, h) {
      strokes.push({ kind: 'rect', x, y, w, h, strokeStyle: state.strokeStyle });
    },
    fillText(text, x, y) {
      fillTexts.push({ text: String(text), x, y, fillStyle: state.fillStyle, font: state.font, textAlign: state.textAlign });
    },
    strokeText() {},
    fill() {
      fills.push({ fillStyle: state.fillStyle, globalAlpha: state.globalAlpha, path: [...path] });
    },
    stroke() {
      strokes.push({ strokeStyle: state.strokeStyle, lineWidth: state.lineWidth, path: [...path] });
    },
  };
  return { ctx, fillRects, fillTexts, fills, strokes };
}

test('S09-1: 1m wide single session auto-scales blockWidth for legible profile width (<20px cap)', () => {
  const startSec = Date.UTC(2026, 11, 3, 20, 0, 0) / 1000;
  const bars = [];
  for (let i = 0; i < 200; i++) {
    const p = 53200 + Math.sin(i / 22) * 800;
    bars.push({ time: startSec + i * 60, open: p, high: p + 120, low: p - 120, close: p + 30, volume: 50 });
  }
  const ctrl = createTpoController({ session: '4h', blockMinutes: 30, tickSize: 0.1 });
  const res = ctrl.compute(bars);
  assert.equal(res.sessions.length, 1);

  const { ctx, fillRects } = createMockCtx(1400, 700);
  const lastTime = bars[bars.length - 1].time;
  const timeToX = (t) => 1320 - ((lastTime - t) / 60) * 9; // ~145 1m bars visible -> ~1300px wide
  const priceToY = (p) => 560 - (p - 52000) * 0.2;

  const stats = drawTpoProfiles(ctx, {
    sessions: res.sessions,
    result: res,
    priceToY,
    timeToX,
    plotWidth: 1400,
    plotHeight: 580,
    rowSize: res.rowSize,
  });

  assert.equal(stats.drawnSessions, 1);
  const blockRects = fillRects.filter((r) => r.w >= 10 && r.w < 20);
  assert.ok(blockRects.length > 0, 'Expected wide 1m session blocks to auto-scale >= 10px and < 20px');
  const box = stats.sessionBoxes[0];
  assert.ok(box.profileRight - box.xOrigin >= 80, `Expected profile width >= 80px on 1m, got ${box.profileRight - box.xOrigin}`);
});

test('S09-2: 1m wide single session bottom summary table expands into structured multi-column strip', () => {
  const session = {
    startTime: Date.UTC(2026, 11, 3, 20, 0, 0) / 1000,
    endTime: Date.UTC(2026, 11, 4, 0, 0, 0) / 1000,
    high: 54600,
    low: 52000,
    vah: 54200,
    val: 52400,
    poc: 53400,
    vaRange: 1800,
    tpoAbovePoc: 20,
    tpoBelowPoc: 30,
    rotationFactor: 2,
    totalTpo: 57,
    volume: 14820,
    ibHigh: 53800,
    ibLow: 52100,
    poorHigh: true,
    poorLow: false,
    periods: [{ letter: 'A' }, { letter: 'B' }, { letter: 'C' }, { letter: 'D' }, { letter: 'E' }, { letter: 'F' }, { letter: 'G' }],
    singlePrints: [{ price: 54500, isTail: true }, { price: 52900, isTail: false }],
    nakedPoc: { isNaked: true },
  };

  const { ctx, fillTexts } = createMockCtx(1400, 760);
  const layout = drawTpoSummaryTable(ctx, {
    sessions: [session],
    sessionBoxes: [{ startX: 0, endX: 1300 }],
    width: 1400,
    height: 760,
    tickSize: 0.1,
    timeframe: '4h',
  });

  assert.equal(layout.visibleColumns, 1);
  assert.equal(layout.expandedSingleSession, true);
  const texts = fillTexts.map((t) => t.text);
  assert.ok(texts.includes('세션 범위 · IB'), 'Expected IB/range panel footer');
  assert.ok(texts.includes('프로필 구조'), 'Expected profile structure panel footer');
  assert.ok(texts.includes('세션 고가'), 'Expected session high row');
  assert.ok(texts.includes('전체 TPO'), 'Expected total TPO row');
  assert.ok(texts.includes('7 (A~G)'), 'Expected period range summary');
  assert.ok(texts.includes('1개'), 'Expected interior single print count');
  assert.ok(texts.includes('12/3 20:00'), 'Expected session label in primary column');
});

test('S09-3: Single print band uses subtle translucent alpha on dark theme and distinct Naked POC line', () => {
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 104,
    low: 100,
    poc: 102,
    vah: 103,
    val: 101,
    levels: [
      { price: 104, periods: [0, 1], count: 2, isSinglePrint: false, isTail: false },
      { price: 103, periods: [0], count: 1, isSinglePrint: true, isTail: false },
      { price: 102, periods: [0, 1, 2], count: 3, isSinglePrint: false, isTail: false },
      { price: 101, periods: [0, 1], count: 2, isSinglePrint: false, isTail: false },
      { price: 100, periods: [0, 1], count: 2, isSinglePrint: false, isTail: false },
    ],
  };

  const { ctx, fills, strokes } = createMockCtx(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY: (p) => 450 - (p - 98) * 30,
    timeToX: (t) => 120 + (t - 1000) * 0.15,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: { showSinglePrints: true, showNakedPoc: true, theme: 'dark' },
  });

  const spBand = fills.find((f) => f.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.singlePrintBandColor);
  assert.ok(spBand, 'Expected interior single print band');
  assert.ok(spBand.globalAlpha <= 0.55, `Expected subtle single print band alpha <= 0.55, got ${spBand.globalAlpha}`);

  const nakedStroke = strokes.find((s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.nakedPocColor);
  assert.ok(nakedStroke, 'Expected naked POC ray');
  assert.equal(nakedStroke.lineWidth, 2);
});
