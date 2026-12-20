import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_RENDER_OPTIONS,
  TPO_PERIOD_COLORS,
  drawTpoProfiles,
  findNakedPocIndices,
} from '../src/tpo-renderer.js';

function createMockCanvas2D(width = 1000, height = 600) {
  const stateStack = [];
  const state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineDash: [],
  };

  let currentPath = [];
  const fillRects = [];
  const fillTexts = [];
  const strokes = [];
  const fills = [];
  const clips = [];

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

    save() {
      stateStack.push({ ...state, lineDash: [...state.lineDash] });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(state, prev);
    },
    setLineDash(dash) {
      state.lineDash = [...dash];
    },
    beginPath() {
      currentPath = [];
    },
    moveTo(x, y) {
      currentPath.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      currentPath.push({ op: 'lineTo', x, y });
    },
    rect(x, y, w, h) {
      currentPath.push({ op: 'rect', x, y, w, h });
    },
    closePath() {
      currentPath.push({ op: 'closePath' });
    },
    clip() {
      clips.push([...currentPath]);
    },
    fillRect(x, y, w, h) {
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
      });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text,
        x,
        y,
        fillStyle: state.fillStyle,
        font: state.font,
        textAlign: state.textAlign,
        textBaseline: state.textBaseline,
        globalAlpha: state.globalAlpha,
      });
    },
    stroke() {
      strokes.push({
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
        globalAlpha: state.globalAlpha,
        path: [...currentPath],
      });
    },
    fill() {
      fills.push({
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
        path: [...currentPath],
      });
    },
  };

  return { ctx, fillRects, fillTexts, strokes, fills, clips };
}

function makeSampleSession() {
  // Levels spanning inside VA [101, 103] and outside VA (100, 104), with 4 distinct 30m periods (0..3)
  return {
    startTime: 1000,
    endTime: 2000,
    high: 104,
    low: 100,
    poc: 102,
    vah: 103,
    val: 101,
    initialBalance: { high: 103, low: 100 },
    levels: [
      { price: 104, periods: [0, 3], count: 2 },
      { price: 103, periods: [0, 1, 2], count: 3 },
      { price: 102, periods: [0, 1, 2, 3], count: 4 },
      { price: 101, periods: [1, 2], count: 2 },
      { price: 100, periods: [0], count: 1 },
    ],
  };
}

test('drawTpoProfiles renders distinct period-colored blocks and differentiates VA inside/outside alpha', () => {
  const { ctx, fillRects } = createMockCanvas2D(1000, 600);
  const session = makeSampleSession();

  // 10px per price unit -> rowHeightPx = 10 (>= minBlockHeightForBlocks 2)
  const priceToY = (p) => 500 - (p - 90) * 10;
  const timeToX = (t) => (t - 1000) * 0.2 + 120; // startTime 1000 -> x=120, endTime 2000 -> x=320

  const stats = drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY,
    timeToX,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
  });

  assert.equal(stats.drawnSessions, 1);
  assert.equal(stats.skippedSessions, 0);
  assert.equal(stats.outlineSessions, 0);
  assert.equal(stats.drawnBlocks, 12); // 2 + 3 + 4 + 2 + 1

  // Filter out the IB vertical bar (x < 120) to inspect TPO period blocks (x >= 120)
  const blockRects = fillRects.filter((r) => r.x >= 120);
  assert.equal(blockRects.length, 12);

  // At least 3 distinct 30m period colors from TPO_PERIOD_COLORS
  const distinctColors = new Set(blockRects.map((r) => r.fillStyle));
  assert.ok(distinctColors.size >= 3, `expected >= 3 distinct block colors, got ${distinctColors.size}`);
  assert.ok(distinctColors.has(TPO_PERIOD_COLORS[0]));
  assert.ok(distinctColors.has(TPO_PERIOD_COLORS[1]));
  assert.ok(distinctColors.has(TPO_PERIOD_COLORS[2]));
  assert.ok(distinctColors.has(TPO_PERIOD_COLORS[3]));

  // Inside VA (prices 101..103 -> yTop = 500 - (price+1 - 90)*10):
  // price 103 -> yTop = 360, price 102 -> yTop = 370, price 101 -> yTop = 380
  // Outside VA: price 104 -> yTop = 350, price 100 -> yTop = 390
  const vaRects = blockRects.filter((r) => r.y >= 360 && r.y <= 380);
  const outsideVaRects = blockRects.filter((r) => r.y === 350 || r.y === 390);

  assert.equal(vaRects.length, 9);
  assert.equal(outsideVaRects.length, 3);
  for (const r of vaRects) {
    assert.equal(r.globalAlpha, DEFAULT_TPO_RENDER_OPTIONS.vaAlpha);
  }
  for (const r of outsideVaRects) {
    assert.equal(r.globalAlpha, DEFAULT_TPO_RENDER_OPTIONS.outsideVaAlpha);
  }
});

test('drawTpoProfiles draws POC/VAH/VAL/미드 labels, IB vertical bar, and Naked POC extension line', () => {
  const { ctx, fillRects, fillTexts, strokes } = createMockCanvas2D(1000, 600);

  // Session 0 has poc=102; Session 1 ranges [105, 108] so Session 0 POC is Naked.
  // Session 1 has poc=106, which is also Naked (no later session).
  const session0 = makeSampleSession();
  const session1 = {
    startTime: 2200,
    endTime: 3000,
    high: 108,
    low: 105,
    poc: 106,
    vah: 107,
    val: 105,
    initialBalance: { high: 107, low: 105 },
    levels: [
      { price: 108, periods: [0], count: 1 },
      { price: 107, periods: [0, 1], count: 2 },
      { price: 106, periods: [0, 1, 2], count: 3 },
      { price: 105, periods: [1], count: 1 },
    ],
  };

  const nakedIndices = findNakedPocIndices([session0, session1]);
  assert.deepEqual([...nakedIndices], [0, 1]);

  const priceToY = (p) => 500 - (p - 90) * 10;
  const timeToX = (t) => (t - 1000) * 0.2 + 120;

  const stats = drawTpoProfiles(ctx, {
    sessions: [session0, session1],
    priceToY,
    timeToX,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
  });

  assert.equal(stats.drawnSessions, 2);

  // Check all 4 required left labels
  const labels = fillTexts.map((t) => t.text);
  assert.ok(labels.includes('POC ▸'), 'expected POC ▸ label');
  assert.ok(labels.includes('VAH ▸'), 'expected VAH ▸ label');
  assert.ok(labels.includes('VAL ▸'), 'expected VAL ▸ label');
  assert.ok(labels.includes('미드 ▸'), 'expected 미드 ▸ label');

  // Check IB vertical bar (drawn to the left of xStart with ibColor and ibLineWidth)
  const ibBars = fillRects.filter(
    (r) => r.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.ibColor && r.w === DEFAULT_TPO_RENDER_OPTIONS.ibLineWidth,
  );
  assert.equal(ibBars.length, 2);
  // Session 0 starts at x=120, IB bar at x = 120 - 3 - 1 = 116
  assert.equal(ibBars[0].x, 120 - DEFAULT_TPO_RENDER_OPTIONS.ibLineWidth - 1);
  assert.ok(ibBars[0].h >= 2);

  // Check Naked POC extension lines reaching plotWidth (1000)
  const nakedPocLines = strokes.filter(
    (s) =>
      s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.nakedPocColor &&
      s.lineWidth === DEFAULT_TPO_RENDER_OPTIONS.nakedPocLineWidth,
  );
  assert.equal(nakedPocLines.length, 2);
  for (const line of nakedPocLines) {
    const lineTo = line.path.find((op) => op.op === 'lineTo');
    assert.ok(lineTo);
    assert.equal(lineTo.x, 1000);
  }
});

test('drawTpoProfiles performs viewport culling for off-screen sessions and outline fallback when rowHeightPx < 2', () => {
  const { ctx, fills, strokes } = createMockCanvas2D(800, 600);

  const offLeft = { ...makeSampleSession(), startTime: -5000, endTime: -4000 };
  const visible = { ...makeSampleSession(), startTime: 100, endTime: 300 };
  const offRight = { ...makeSampleSession(), startTime: 2000, endTime: 2500 };

  // 1px per price unit -> rowHeightPx = 1 (< minBlockHeightForBlocks 2) -> outline fallback
  const priceToY = (p) => 400 - (p - 100) * 1;
  const timeToX = (t) => t; // offLeft: [-5000, -4000], visible: [100, 300], offRight: [2000, 2500]

  const stats = drawTpoProfiles(ctx, {
    sessions: [offLeft, visible, offRight],
    priceToY,
    timeToX,
    plotWidth: 800,
    plotHeight: 600,
    rowSize: 1,
  });

  assert.equal(stats.skippedSessions, 2, 'off-left and off-right sessions should be culled');
  assert.equal(stats.drawnSessions, 1, 'only visible session should be drawn');
  assert.equal(stats.outlineSessions, 1, 'visible session should use outline fallback when rowHeightPx < 2');
  assert.equal(stats.drawnBlocks, 0, 'no individual blocks should be drawn in outline mode');

  // Verify outline fill & stroke occurred
  const outlineFill = fills.find((f) => f.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.outlineFillColor);
  const outlineStroke = strokes.find((s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.outlineColor);
  assert.ok(outlineFill, 'expected outline polygon fill');
  assert.ok(outlineStroke, 'expected outline polygon stroke');
  assert.ok(outlineStroke.path.some((op) => op.op === 'closePath'), 'outline path should be closed');
});
