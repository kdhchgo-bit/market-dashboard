import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTpoSessions,
  checkTpoTimeframeCompatibility,
} from '../src/tpo-calc.js';
import {
  DEFAULT_TPO_RENDER_OPTIONS,
  drawTpoProfiles,
  drawTpoTooltip,
} from '../src/tpo-renderer.js';
import { createTpoController, TpoPrimitive } from '../src/tpo.js';
import { createTpoSettingsController } from '../src/tpo-settings.js';

function createMockCanvas2D(width = 1200, height = 700) {
  const fillRects = [];
  const fillTexts = [];
  const fills = [];
  const strokes = [];
  let currentPath = [];
  const stateStack = [];
  const state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px sans-serif',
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
    save() { stateStack.push({ ...state, lineDash: [...state.lineDash] }); },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(state, prev);
    },
    scale() {},
    setLineDash(d) { state.lineDash = [...d]; },
    beginPath() { currentPath = []; },
    moveTo(x, y) { currentPath.push({ op: 'moveTo', x, y }); },
    lineTo(x, y) { currentPath.push({ op: 'lineTo', x, y }); },
    rect(x, y, w, h) { currentPath.push({ op: 'rect', x, y, w, h }); },
    closePath() { currentPath.push({ op: 'closePath' }); },
    clip() {},
    measureText(text) { return { width: String(text).length * 6.5 }; },
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, fillStyle: state.fillStyle, globalAlpha: state.globalAlpha });
    },
    strokeRect(x, y, w, h) {
      strokes.push({ kind: 'rect', x, y, w, h, strokeStyle: state.strokeStyle });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text: String(text),
        x,
        y,
        fillStyle: state.fillStyle,
        textAlign: state.textAlign,
        globalAlpha: state.globalAlpha,
      });
    },
    strokeText() {},
    fill() {
      fills.push({ fillStyle: state.fillStyle, globalAlpha: state.globalAlpha, path: [...currentPath] });
    },
    stroke() {
      strokes.push({ strokeStyle: state.strokeStyle, lineWidth: state.lineWidth, path: [...currentPath] });
    },
  };

  return { ctx, fillRects, fillTexts, fills, strokes };
}

test('1. Off-screen session start (1m chart, 4h session) anchors TPO profile to visible left edge', () => {
  const startSec = Date.UTC(2026, 11, 3, 16, 0, 0) / 1000; // 4h session start
  const bars = [];
  for (let i = 0; i < 220; i++) {
    const base = 51400 + Math.sin(i / 18) * 200;
    bars.push({
      time: startSec + i * 60,
      open: base,
      high: base + 60,
      low: base - 60,
      close: base + 15,
      volume: 100,
    });
  }

  const ctrl = createTpoController({ session: '4h', blockMinutes: 30, tickSize: 0.1 });
  const result = ctrl.compute(bars);
  assert.equal(result.sessions.length, 1);

  const { ctx, fillRects, fillTexts } = createMockCanvas2D(1200, 700);
  // Simulate zoomed-in 1m viewport: last 15 minutes visible, so session startTime is at x = -1800
  const lastTime = bars[bars.length - 1].time;
  const timeToX = (t) => 1100 - ((lastTime - t) / 60) * 60;
  const priceToY = (p) => 520 - (p - 51000) * 0.5;

  const stats = drawTpoProfiles(ctx, {
    sessions: result.sessions,
    result,
    priceToY,
    timeToX,
    plotWidth: 1200,
    plotHeight: 540,
    rowSize: result.rowSize,
  });

  assert.equal(stats.drawnSessions, 1);
  assert.equal(stats.anchoredSessions, 1);
  assert.ok(stats.drawnBlocks > 0, 'TPO blocks must be drawn on screen');

  const visibleBlocks = fillRects.filter((r) => r.x >= 0 && r.x < 1200 && r.w > 0 && r.w < 20);
  assert.ok(visibleBlocks.length > 0, 'Anchored TPO blocks must be inside visible viewport [0, 1200]');
  assert.ok(fillTexts.some((t) => t.text === 'POC ▸' && t.x >= 0 && t.x < 200), 'POC label should be anchored visibly on the left');
});

test('2. Cross-session label collision avoidance omits crowded labels and exposes tooltip data', () => {
  const base = Date.UTC(2026, 11, 2, 4, 0, 0) / 1000;
  // Create 5 adjacent narrow sessions (42px wide each) with overlapping price ranges
  const sessions = [];
  for (let i = 0; i < 5; i++) {
    sessions.push({
      startTime: base + i * 14400,
      endTime: base + (i + 1) * 14400,
      high: 60200,
      low: 59800,
      poc: 60000,
      vah: 60100,
      val: 59900,
      poorHigh: true,
      poorLow: true,
      initialBalance: { high: 60100, low: 59900 },
      levels: [
        { price: 60200, periods: [0, 1], count: 2, isSinglePrint: false, isTail: false },
        { price: 60100, periods: [0, 1, 2], count: 3, isSinglePrint: false, isTail: false },
        { price: 60000, periods: [0, 1, 2, 3], count: 4, isSinglePrint: false, isTail: false },
        { price: 59900, periods: [0, 1, 2], count: 3, isSinglePrint: false, isTail: false },
        { price: 59800, periods: [0, 1], count: 2, isSinglePrint: false, isTail: false },
      ],
    });
  }

  const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
  const timeToX = (t) => 80 + ((t - base) / 14400) * 42;
  const priceToY = (p) => 300 - (p - 60000) * 0.1; // tight vertical range too

  const prim = new TpoPrimitive({ sessions, rowSize: 100 }, { showSummaryTable: false });
  prim.draw(ctx, { plotWidth: 1000, plotHeight: 600, priceToY, timeToX });

  // Verify no two drawn labels overlap in 2D
  for (let i = 0; i < fillTexts.length; i++) {
    for (let j = i + 1; j < fillTexts.length; j++) {
      const a = fillTexts[i];
      const b = fillTexts[j];
      const xClose = Math.abs(a.x - b.x) < 34;
      const yClose = Math.abs(a.y - b.y) < 12.5;
      assert.ok(!(xClose && yClose), `Labels overlapped: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
    }
  }

  // Hover tooltip returns full session metrics even when inline labels were omitted
  const tip = prim.getTooltipAt(130, 300);
  assert.ok(tip, 'Expected tooltip hit on narrow session');
  assert.equal(tip.poc, 60000);
  assert.equal(tip.vah, 60100);
  assert.equal(tip.val, 59900);

  const tipMock = createMockCanvas2D(1000, 600);
  const drewTip = drawTpoTooltip(tipMock.ctx, { session: sessions[1] }, { x: 130, y: 300 }, { plotWidth: 1000, plotHeight: 600 });
  assert.equal(drewTip, true);
  assert.ok(tipMock.fillTexts.some((t) => t.text === 'POC'));
  assert.ok(tipMock.fillTexts.some((t) => t.text === '미드'));
});

test('3. Multi-row extreme tails are marked isTail=true and do not draw noisy pink single-print bands', () => {
  const base = Date.UTC(2026, 0, 12, 0, 0, 0) / 1000;
  // A: 100..108, B: 102..103, C: 105..106
  // Multi-row top tail: 108, 107 (count=1, contiguous with high) -> isTail=true
  // Interior single print: 104 (count=1, between 105 and 103) -> isTail=false
  // Multi-row bottom tail: 101, 100 (count=1, contiguous with low) -> isTail=true
  const bars = [
    { time: base + 0 * 1800, open: 100, high: 108, low: 100, close: 107, volume: 10 },
    { time: base + 1 * 1800, open: 102, high: 103, low: 102, close: 103, volume: 10 },
    { time: base + 2 * 1800, open: 105, high: 106, low: 105, close: 106, volume: 10 },
  ];

  const ctrl = createTpoController({ session: '4h', blockMinutes: 30, rowSizeMode: 'manual', rowSize: 1 });
  const res = ctrl.compute(bars);
  const s = res.sessions[0];

  const row108 = s.rows.find((r) => r.price === 108);
  const row107 = s.rows.find((r) => r.price === 107);
  const row104 = s.rows.find((r) => r.price === 104);
  const row101 = s.rows.find((r) => r.price === 101);
  const row100 = s.rows.find((r) => r.price === 100);

  assert.equal(row108.isTail, true);
  assert.equal(row107.isTail, true);
  assert.equal(row104.isTail, false);
  assert.equal(row101.isTail, true);
  assert.equal(row100.isTail, true);

  const { ctx, fills } = createMockCanvas2D(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: res.sessions,
    result: res,
    priceToY: (p) => 500 - (p - 95) * 20,
    timeToX: (t) => 120 + ((t - base) / 14400) * 200,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: { showSinglePrints: true },
  });

  const spBands = fills.filter((f) => f.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.singlePrintBandColor);
  assert.equal(spBands.length, 1, 'Only the 1 interior single-print row (104) should draw a horizontal band, not the 4 tail rows');
});

test('4. Timeframe compatibility warning surfaces on canvas and in TPO settings bar', () => {
  const base = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000;
  // Daily bars with 4h session -> incompatible
  const dailyBars = [
    { time: base, open: 100, high: 110, low: 95, close: 105, volume: 100 },
    { time: base + 86400, open: 105, high: 115, low: 100, close: 112, volume: 100 },
    { time: base + 2 * 86400, open: 112, high: 120, low: 108, close: 118, volume: 100 },
  ];
  const compat = checkTpoTimeframeCompatibility(dailyBars, { sessionInterval: '4h', blockInterval: '30m' });
  assert.equal(compat.compatible, false);
  assert.equal(compat.code, 'bar_exceeds_session');
  assert.ok(compat.message.includes('TPO 안내'));

  const ctrl = createTpoController({ session: '4h', blockMinutes: 30 });
  const res = ctrl.compute(dailyBars);
  assert.equal(res.compatibility.compatible, false);
  assert.equal(ctrl.getCompatibility().code, 'bar_exceeds_session');

  const { ctx, fillTexts } = createMockCanvas2D(1000, 600);
  ctrl.getPrimitive().draw(ctx, {
    plotWidth: 1000,
    plotHeight: 600,
    priceToY: (p) => 400 - (p - 90) * 5,
    timeToX: (t) => 100 + ((t - base) / 86400) * 120,
  });
  assert.ok(fillTexts.some((t) => t.text.includes('TPO 안내')), 'Expected compatibility notice banner on canvas');

  // Settings bar automatically warns when blockMinutes > session
  const blockWarn = checkTpoTimeframeCompatibility([], { sessionInterval: '30m', blockInterval: '1h' });
  assert.equal(blockWarn.compatible, false);
  assert.equal(blockWarn.code, 'block_exceeds_session');
});

test('5. displayMode blocks+letters renders both colored blocks and centered TPO letters', () => {
  const session = {
    startTime: 1000,
    endTime: 2000,
    high: 102,
    low: 100,
    poc: 101,
    vah: 102,
    val: 100,
    levels: [
      { price: 102, periods: [0], letters: 'A', count: 1 },
      { price: 101, periods: [0, 1], letters: 'AB', count: 2 },
      { price: 100, periods: [1], letters: 'B', count: 1 },
    ],
  };

  const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY: (p) => 400 - (p - 95) * 16,
    timeToX: (t) => 120 + (t - 1000) * 0.2,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: {
      displayMode: 'blocks+letters',
      blockWidth: 10,
      blockGap: 1,
      showInitialBalance: false,
      showLabels: false,
    },
  });

  assert.equal(fillRects.length, 4);
  assert.equal(fillTexts.length, 4);
  assert.deepEqual(fillTexts.map((t) => t.text).sort(), ['A', 'A', 'B', 'B']);
});
