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
    clip() {},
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

  return { ctx, fillRects, fillTexts, strokes, fills };
}

function makeSession(overrides = {}) {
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
      { price: 104, periods: [3], letters: 'D', count: 1, isSinglePrint: true },
      { price: 103, periods: [0, 2, 3], letters: 'ACD', count: 3, isSinglePrint: false },
      { price: 102, periods: [0, 1, 2, 3], letters: 'ABCD', count: 4, isSinglePrint: false },
      { price: 101, periods: [1], letters: 'B', count: 1, isSinglePrint: true },
      { price: 100, periods: [0], letters: 'A', count: 1, isSinglePrint: false },
    ],
    ...overrides,
  };
}

const priceToY = (p) => 500 - (p - 90) * 12; // rowHeightPx = 12 for rowSize = 1
const timeToX = (t) => (t - 1000) * 0.2 + 100; // startTime 1000 -> xStart=100, endTime 2000 -> xEnd=300

test('DEFAULT_TPO_RENDER_OPTIONS includes R6F defaults while keeping existing defaults', () => {
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.displayMode, 'auto');
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.splitProfile, false);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.profilePosition, 'left');
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.showIbExtension, false);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.ibExtensionColor, 'rgba(130, 170, 255, 0.45)');
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.extendPoc, false);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.extendVa, false);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.singlePrintBandColor, 'rgba(235, 130, 195, 0.20)');
  // Existing defaults unchanged
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.showSinglePrints, true);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.blockWidth, 5);
  assert.equal(DEFAULT_TPO_RENDER_OPTIONS.blockGap, 1);
});

test('profilePosition: right aligns blocks to xEnd - maxCols * stepX', () => {
  const { ctx, fillRects } = createMockCanvas2D(1000, 600);
  const session = makeSession();
  // maxCols = 4, blockWidth = 5, blockGap = 1 -> stepX = 6, maxCols*stepX = 24
  // xStart = 100, xEnd = 300 -> xOrigin = 300 - 24 = 276
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY,
    timeToX,
    rowSize: 1,
    options: {
      profilePosition: 'right',
      showInitialBalance: false,
      fillValueArea: false,
    },
  });

  const yPocTop = Math.min(priceToY(103), priceToY(102));
  const pocBlocks = fillRects.filter((r) => r.y === yPocTop);
  assert.equal(pocBlocks.length, 4);
  assert.deepEqual(
    pocBlocks.map((r) => r.x),
    [276, 282, 288, 294],
  );
});

test('splitProfile: true places period pIdx at column pIdx and uses maxPeriodIndex + 1', () => {
  const { ctx, fillRects } = createMockCanvas2D(1000, 600);
  const session = makeSession();
  // Level 103 has periods [0, 2, 3], maxPeriodIndex = 3 -> maxCols = 4
  // Level 104 has periods [3] -> colIdx = 3 -> x = 100 + 3 * 6 = 118
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY,
    timeToX,
    rowSize: 1,
    options: {
      splitProfile: true,
      displayMode: 'blocks',
      showInitialBalance: false,
      fillValueArea: false,
    },
  });

  const y104Top = Math.min(priceToY(105), priceToY(104));
  const y103Top = Math.min(priceToY(104), priceToY(103));
  const blocks104 = fillRects.filter((r) => r.y === y104Top);
  const blocks103 = fillRects.filter((r) => r.y === y103Top);

  assert.equal(blocks104.length, 1);
  assert.equal(blocks104[0].x, 100 + 3 * 6);
  assert.deepEqual(
    blocks103.map((r) => r.x),
    [100 + 0 * 6, 100 + 2 * 6, 100 + 3 * 6],
  );
});

test('displayMode: letters, blocks, and auto switch between fillText and fillRect', () => {
  const session = makeSession();

  // 1. displayMode: 'letters' draws lv.letters[b] via fillText in period color
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        displayMode: 'letters',
        showInitialBalance: false,
        showLabels: false,
      },
    });

    assert.equal(fillRects.length, 0, 'no block fillRects in letters mode');
    assert.equal(fillTexts.length, 10, '1+3+4+1+1 = 10 letters drawn');
    const pocLetters = fillTexts.filter((t) => t.text === 'A' || t.text === 'B' || t.text === 'C' || t.text === 'D');
    assert.equal(pocLetters.length, 10);
    const letterD104 = fillTexts.find((t) => t.text === 'D' && t.y < 340);
    assert.ok(letterD104);
    assert.equal(letterD104.fillStyle, TPO_PERIOD_COLORS[3]);
  }

  // 2. displayMode: 'blocks' forces fillRect even when rowHeightPx >= 10 && stepX >= 8
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        displayMode: 'blocks',
        blockWidth: 9,
        blockGap: 1, // stepX = 10 >= 8, rowHeightPx = 12 >= 10
        showInitialBalance: false,
        showLabels: false,
      },
    });
    assert.equal(fillRects.length, 10);
    assert.equal(fillTexts.length, 0);
  }

  // 3. displayMode: 'auto' uses letters when rowHeightPx >= 10 && stepX >= 8
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        displayMode: 'auto',
        blockWidth: 9,
        blockGap: 1,
        showInitialBalance: false,
        showLabels: false,
      },
    });
    assert.equal(fillRects.length, 0);
    assert.equal(fillTexts.length, 10);
  }

  // 4. displayMode: 'auto' uses blocks when stepX < 8
  {
    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        displayMode: 'auto',
        blockWidth: 5,
        blockGap: 1, // stepX = 6 < 8
        showInitialBalance: false,
        showLabels: false,
      },
    });
    assert.equal(fillRects.length, 10);
    assert.equal(fillTexts.length, 0);
  }
});

test('showSinglePrints draws singlePrintBandColor highlight band across [xOrigin, profileLineEnd]', () => {
  const session = makeSession();

  // showSinglePrints: true -> 2 single-print rows (104 and 101) get band fills
  {
    const { ctx, fills } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        showSinglePrints: true,
        profilePosition: 'right',
      },
    });
    const bands = fills.filter((f) => f.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.singlePrintBandColor);
    assert.equal(bands.length, 2);
    // profilePosition: 'right' -> xOrigin = 300 - 4*6 = 276, profileLineEnd = 300 -> width = 24
    const rectOp = bands[0].path.find((op) => op.op === 'rect');
    assert.ok(rectOp);
    assert.equal(rectOp.x, 276);
    assert.equal(rectOp.w, 24);
  }

  // showSinglePrints: false -> no band fills
  {
    const { ctx, fills } = createMockCanvas2D(1000, 600);
    drawTpoProfiles(ctx, {
      sessions: [session],
      priceToY,
      timeToX,
      rowSize: 1,
      options: {
        showSinglePrints: false,
      },
    });
    const bands = fills.filter((f) => f.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.singlePrintBandColor);
    assert.equal(bands.length, 0);
  }
});

test('showIbExtension draws dashed lines at ibH and ibL across [xStart, profileLineEnd]', () => {
  const session = makeSession();

  const { ctx, strokes } = createMockCanvas2D(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY,
    timeToX,
    rowSize: 1,
    options: {
      showInitialBalance: true,
      showIbExtension: true,
    },
  });

  const ibExtLines = strokes.filter((s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.ibExtensionColor);
  assert.equal(ibExtLines.length, 2);
  for (const line of ibExtLines) {
    assert.ok(line.lineDash.length > 0, 'IB extension line should be dashed');
    const move = line.path.find((op) => op.op === 'moveTo');
    const to = line.path.find((op) => op.op === 'lineTo');
    assert.equal(move.x, 100);
    assert.equal(to.x, 300);
  }
});

test('extendPoc and extendVa extend rays to testedAt X or plotW', () => {
  // Session 0: poc=102, vah=103, val=101
  // Session 1: range [102, 105] starting at t=2500 (x=400) -> tests POC (102) and VAH (103), does NOT test VAL (101)
  const s0 = makeSession({
    startTime: 1000,
    endTime: 2000,
    nakedPoc: { price: 102, isNaked: false, testedAt: 2600 }, // timeToX(2600) = 420
  });
  const s1 = makeSession({
    startTime: 2500,
    endTime: 3500,
    firstBarTime: 2500,
    high: 105,
    low: 102,
    poc: 104,
    vah: 105,
    val: 103,
    nakedPoc: { price: 104, isNaked: true, testedAt: null },
  });

  const { ctx, strokes } = createMockCanvas2D(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [s0, s1],
    priceToY,
    timeToX,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: {
      extendPoc: true,
      extendVa: true,
      showNakedPoc: false,
    },
  });

  const pocLines = strokes.filter((s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.pocColor);
  assert.equal(pocLines.length, 2);
  // s0 POC testedAt=2600 -> x = 420
  assert.equal(pocLines[0].path.find((op) => op.op === 'lineTo').x, 420);
  // s1 POC is naked -> plotW = 1000
  assert.equal(pocLines[1].path.find((op) => op.op === 'lineTo').x, 1000);

  const vaLines = strokes.filter((s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.vaLineColor);
  // s0 VAH (103) tested by s1 at startTime=2500 -> x = 400
  // s0 VAL (101) untested -> x = 1000
  const s0VaEndXs = vaLines.slice(0, 2).map((l) => l.path.find((op) => op.op === 'lineTo').x);
  assert.deepEqual(s0VaEndXs, [400, 1000]);
});

test('M14: findNakedPocIndices and drawTpoProfiles respect s.nakedPoc.isNaked when provided', () => {
  // s0 POC = 102; s1 has low=100, high=105 (would look touched by range),
  // but calc annotated s0.nakedPoc.isNaked = true (e.g. bars didn't touch).
  const s0 = makeSession({
    startTime: 1000,
    endTime: 2000,
    poc: 102,
    nakedPoc: { price: 102, isNaked: true, testedAt: null },
  });
  const s1 = makeSession({
    startTime: 2500,
    endTime: 3500,
    high: 105,
    low: 100,
    poc: 104,
    nakedPoc: { price: 104, isNaked: false, testedAt: 3600 },
  });

  const nakedSet = findNakedPocIndices([s0, s1]);
  assert.deepEqual([...nakedSet], [0]);

  const { ctx, strokes } = createMockCanvas2D(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [s0, s1],
    priceToY,
    timeToX,
    plotWidth: 1000,
    plotHeight: 600,
    rowSize: 1,
    options: { showNakedPoc: true },
  });

  const nakedPocLines = strokes.filter(
    (s) =>
      s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.nakedPocColor &&
      s.lineWidth === DEFAULT_TPO_RENDER_OPTIONS.nakedPocLineWidth,
  );
  assert.equal(nakedPocLines.length, 1);
  assert.equal(nakedPocLines[0].path.find((op) => op.op === 'lineTo').x, 1000);
});
