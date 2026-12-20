import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_RENDER_OPTIONS,
  TPO_PERIOD_COLORS,
  drawTpoProfiles,
} from '../src/tpo-renderer.js';

function createMockCanvas2D(width = 1200, height = 700) {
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

  const fillRects = [];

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
    beginPath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    closePath() {},
    clip() {},
    fillText() {},
    stroke() {},
    fill() {},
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
  };

  return { ctx, fillRects };
}

function make4HourSession() {
  // 4 hours = 8 x 30m periods (0..7)
  // VA = [102, 105], outside VA = {100, 101, 106, 107}
  return {
    startTime: 1_700_000_000,
    endTime: 1_700_000_000 + 4 * 3600,
    high: 107,
    low: 100,
    poc: 104,
    vah: 105,
    val: 102,
    initialBalance: { high: 105, low: 101 },
    levels: [
      { price: 107, periods: [6, 7], count: 2 },
      { price: 106, periods: [5, 6, 7], count: 3 },
      { price: 105, periods: [1, 3, 5, 6], count: 4 },
      { price: 104, periods: [0, 1, 2, 3, 4, 5, 6, 7], count: 8 },
      { price: 103, periods: [0, 1, 2, 4, 5], count: 5 },
      { price: 102, periods: [0, 2, 3, 4], count: 4 },
      { price: 101, periods: [0, 1], count: 2 },
      { price: 100, periods: [0], count: 1 },
    ],
  };
}

function make8HourSession() {
  // 8 hours = 16 x 30m periods (0..15)
  // VA = [202, 206], outside VA = {200, 201, 207, 208}
  return {
    startTime: 1_700_014_400,
    endTime: 1_700_014_400 + 8 * 3600,
    high: 208,
    low: 200,
    poc: 204,
    vah: 206,
    val: 202,
    initialBalance: { high: 205, low: 201 },
    levels: [
      { price: 208, periods: [12, 14, 15], count: 3 },
      { price: 207, periods: [10, 11, 13, 15], count: 4 },
      { price: 206, periods: [2, 5, 8, 11, 14], count: 5 },
      { price: 205, periods: [1, 3, 4, 7, 9, 12, 13], count: 7 },
      { price: 204, periods: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], count: 12 },
      { price: 203, periods: [0, 2, 4, 6, 8, 10], count: 6 },
      { price: 202, periods: [0, 1, 3, 5, 7], count: 5 },
      { price: 201, periods: [0, 1, 2], count: 3 },
      { price: 200, periods: [0], count: 1 },
    ],
  };
}

function assertSessionColorOrderAndVaAlpha(session, label) {
  const { ctx, fillRects } = createMockCanvas2D(1200, 700);
  const xStartExpected = 140;
  const pxPerSecond = 0.012; // 4h -> ~172.8px, 8h -> ~345.6px
  const timeToX = (t) => xStartExpected + (t - session.startTime) * pxPerSecond;
  const priceToY = (p) => 600 - (p - (session.low - 5)) * 20;

  const stats = drawTpoProfiles(ctx, {
    sessions: [session],
    priceToY,
    timeToX,
    rowSize: 1,
    plotWidth: 1200,
    plotHeight: 700,
  });

  assert.equal(stats.drawnSessions, 1, `${label}: should draw 1 session`);
  const expectedTotalBlocks = session.levels.reduce((acc, lv) => acc + lv.periods.length, 0);
  assert.equal(stats.drawnBlocks, expectedTotalBlocks, `${label}: drawnBlocks mismatch`);

  // IB bar is drawn at x < xStartExpected; TPO blocks are all at x >= xStartExpected
  const blockRects = fillRects.filter((r) => r.x >= xStartExpected - 1e-6);
  assert.equal(blockRects.length, expectedTotalBlocks, `${label}: block fillRect count mismatch`);

  // 1. At least 3 distinct fillStyle colors used across blocks
  const distinctColors = new Set(blockRects.map((r) => r.fillStyle));
  assert.ok(
    distinctColors.size >= 3,
    `${label}: expected >= 3 distinct block colors, got ${distinctColors.size}`,
  );
  for (const color of distinctColors) {
    assert.ok(
      TPO_PERIOD_COLORS.includes(color),
      `${label}: unexpected block color ${color}`,
    );
  }

  // 2. Blocks stack left-to-right starting from session start x for every price level
  for (const lv of session.levels) {
    const expectedY = Math.min(priceToY(lv.price + 1), priceToY(lv.price));
    const rowBlocks = blockRects.filter((r) => Math.abs(r.y - expectedY) < 1e-6);
    assert.equal(
      rowBlocks.length,
      lv.periods.length,
      `${label}: price ${lv.price} block count mismatch`,
    );

    assert.ok(
      Math.abs(rowBlocks[0].x - xStartExpected) < 1e-6,
      `${label}: price ${lv.price} first block should start at x=${xStartExpected}, got ${rowBlocks[0].x}`,
    );

    for (let i = 1; i < rowBlocks.length; i++) {
      assert.ok(
        rowBlocks[i].x > rowBlocks[i - 1].x,
        `${label}: price ${lv.price} block ${i} x=${rowBlocks[i].x} should be > prev x=${rowBlocks[i - 1].x}`,
      );
    }

    // Also verify block colors match period indices in order
    for (let i = 0; i < rowBlocks.length; i++) {
      const pIdx = lv.periods[i];
      const expectedColor = TPO_PERIOD_COLORS[pIdx % TPO_PERIOD_COLORS.length];
      assert.equal(
        rowBlocks[i].fillStyle,
        expectedColor,
        `${label}: price ${lv.price} block ${i} color mismatch`,
      );
    }
  }

  // 3. VA inside vs outside globalAlpha is clearly differentiated
  const vaAlphas = new Set();
  const outsideAlphas = new Set();

  for (const lv of session.levels) {
    const expectedY = Math.min(priceToY(lv.price + 1), priceToY(lv.price));
    const rowBlocks = blockRects.filter((r) => Math.abs(r.y - expectedY) < 1e-6);
    const inVa = lv.price >= session.val && lv.price <= session.vah;

    for (const b of rowBlocks) {
      if (inVa) {
        vaAlphas.add(b.globalAlpha);
        assert.equal(
          b.globalAlpha,
          DEFAULT_TPO_RENDER_OPTIONS.vaAlpha,
          `${label}: inside VA price ${lv.price} should use vaAlpha`,
        );
      } else {
        outsideAlphas.add(b.globalAlpha);
        assert.equal(
          b.globalAlpha,
          DEFAULT_TPO_RENDER_OPTIONS.outsideVaAlpha,
          `${label}: outside VA price ${lv.price} should use outsideVaAlpha`,
        );
      }
    }
  }

  assert.equal(vaAlphas.size, 1, `${label}: expected single vaAlpha`);
  assert.equal(outsideAlphas.size, 1, `${label}: expected single outsideVaAlpha`);
  const [vaAlpha] = [...vaAlphas];
  const [outsideAlpha] = [...outsideAlphas];
  assert.ok(
    vaAlpha - outsideAlpha >= 0.3,
    `${label}: VA alpha (${vaAlpha}) and outside VA alpha (${outsideAlpha}) should be clearly distinct`,
  );
}

test('4-hour TPO session: >=3 colors, left-to-right stacking from session xStart, VA alpha distinction', () => {
  assertSessionColorOrderAndVaAlpha(make4HourSession(), '4h');
});

test('8-hour TPO session: >=3 colors, left-to-right stacking from session xStart, VA alpha distinction', () => {
  assertSessionColorOrderAndVaAlpha(make8HourSession(), '8h');
});
