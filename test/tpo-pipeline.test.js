import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { DEFAULT_TPO_RENDER_OPTIONS, TPO_PERIOD_COLORS, drawTpoProfiles } from '../src/tpo-renderer.js';
import { TPO_TABLE_ROWS, drawTpoSummaryTable } from '../src/tpo-table.js';

/**
 * Adapter converting computeTpoSessions() output into the structure expected by drawTpoProfiles().
 * Preserves all original fields so the result remains compatible with drawTpoSummaryTable().
 *
 * Mismatches bridged:
 * 1. session.rows -> session.levels (with level.periods derived from row.blocks[].periodIndex)
 * 2. session.ibHigh / session.ibLow -> session.initialBalance: { high, low }
 * 3. result.priceStep -> rowSize (passed to drawTpoProfiles params.rowSize)
 */
export function adaptTpoResultForRenderer(calcResult) {
  if (!calcResult || !Array.isArray(calcResult.sessions)) {
    return { sessions: [], priceStep: 1 };
  }

  const sessions = calcResult.sessions.map((session) => {
    const levels = Array.isArray(session.rows)
      ? session.rows.map((row) => ({
          price: row.price,
          count: row.count,
          periods: Array.isArray(row.blocks)
            ? row.blocks.map((b) => b.periodIndex)
            : [],
        }))
      : [];

    const initialBalance =
      Number.isFinite(session.ibHigh) && Number.isFinite(session.ibLow)
        ? { high: session.ibHigh, low: session.ibLow }
        : undefined;

    return {
      ...session,
      levels,
      initialBalance,
    };
  });

  return {
    ...calcResult,
    sessions,
  };
}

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
        text: String(text),
        x,
        y,
        fillStyle: state.fillStyle,
        textAlign: state.textAlign,
      });
    },
    stroke() {
      strokes.push({
        path: [...currentPath],
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
      });
    },
    fill() {
      fills.push({
        path: [...currentPath],
        fillStyle: state.fillStyle,
      });
    },
  };

  return { ctx, fillRects, fillTexts, strokes, fills };
}

function buildSampleBars() {
  // Base UTC: 2026-11-27T00:00:00Z (aligned to 4h session boundary)
  const base = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const bars = [];

  // Session 0 (00:00 - 04:00): 4x 30m bars around 95000-95600 (Naked POC since Session 1 moves higher)
  const s0 = [
    { open: 95100, high: 95400, low: 95000, close: 95300 },
    { open: 95300, high: 95500, low: 95100, close: 95400 },
    { open: 95400, high: 95600, low: 95200, close: 95300 },
    { open: 95300, high: 95400, low: 95100, close: 95200 },
  ];
  for (let i = 0; i < s0.length; i++) {
    bars.push({ time: base + i * 1800, ...s0[i], volume: 100 + i * 10 });
  }

  // Session 1 (04:00 - 08:00): 4x 30m bars around 96000-96700 (does not touch Session 0 POC)
  const s1Start = base + 4 * 3600;
  const s1 = [
    { open: 96000, high: 96300, low: 96000, close: 96200 },
    { open: 96200, high: 96500, low: 96100, close: 96400 },
    { open: 96400, high: 96700, low: 96300, close: 96600 },
    { open: 96600, high: 96600, low: 96200, close: 96300 },
  ];
  for (let i = 0; i < s1.length; i++) {
    bars.push({ time: s1Start + i * 1800, ...s1[i], volume: 120 + i * 15 });
  }

  return { base, bars };
}

test('direct computeTpoSessions -> drawTpoProfiles reveals schema mismatch without adapter', () => {
  const { base, bars } = buildSampleBars();
  const calcResult = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 100,
  });

  assert.equal(calcResult.sessions.length, 2);
  assert.ok(calcResult.sessions[0].rows.length > 0);
  assert.equal(calcResult.sessions[0].levels, undefined);
  assert.equal(calcResult.sessions[0].initialBalance, undefined);

  const { ctx, fillRects } = createMockCanvas2D(1200, 700);
  const timeToX = (t) => 120 + ((t - base) / 14400) * 260;
  const priceToY = (p) => 600 - ((p - 94800) / 2200) * 500;

  const stats = drawTpoProfiles(ctx, {
    result: calcResult,
    timeToX,
    priceToY,
    plotWidth: 1200,
    plotHeight: 700,
  });

  // Without adapter, sessions are visited but 0 TPO blocks and 0 IB bars are drawn
  assert.equal(stats.drawnSessions, 2);
  assert.equal(stats.drawnBlocks, 0);
  assert.equal(stats.outlineSessions, 0);
  assert.equal(
    fillRects.filter((r) => r.w === DEFAULT_TPO_RENDER_OPTIONS.ibLineWidth).length,
    0,
  );
});

test('computeTpoSessions -> adaptTpoResultForRenderer -> drawTpoProfiles renders all blocks, IB, VA, POC, Mid, Naked POC', () => {
  const { base, bars } = buildSampleBars();
  const calcResult = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 100,
  });
  const adapted = adaptTpoResultForRenderer(calcResult);

  const { ctx, fillRects, fillTexts, strokes } = createMockCanvas2D(1200, 700);
  const timeToX = (t) => 120 + ((t - base) / 14400) * 260;
  const priceToY = (p) => 600 - ((p - 94800) / 2200) * 500;

  const stats = drawTpoProfiles(ctx, {
    result: adapted,
    rowSize: adapted.priceStep,
    timeToX,
    priceToY,
    plotWidth: 1200,
    plotHeight: 700,
  });

  const expectedTotalBlocks = calcResult.sessions.reduce((sum, s) => sum + s.totalTpo, 0);
  assert.equal(stats.drawnSessions, 2);
  assert.equal(stats.skippedSessions, 0);
  assert.equal(stats.outlineSessions, 0);
  assert.equal(stats.drawnBlocks, expectedTotalBlocks);

  // Verify period colors from TPO_PERIOD_COLORS are used
  const blockColors = new Set(fillRects.map((r) => r.fillStyle));
  assert.ok(blockColors.has(TPO_PERIOD_COLORS[0]));
  assert.ok(blockColors.has(TPO_PERIOD_COLORS[1]));

  // Verify IB vertical bars are drawn (one per session)
  const ibRects = fillRects.filter(
    (r) => r.w === DEFAULT_TPO_RENDER_OPTIONS.ibLineWidth && r.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.ibColor,
  );
  assert.equal(ibRects.length, 2);

  // Verify VA vs outside-VA alpha distinction
  const alphas = new Set(fillRects.map((r) => r.globalAlpha));
  assert.ok(alphas.has(DEFAULT_TPO_RENDER_OPTIONS.vaAlpha));

  // Verify labels (POC, VAH, VAL, 미드)
  const labelTexts = fillTexts.map((t) => t.text);
  assert.equal(labelTexts.filter((t) => t === 'POC ▸').length, 2);
  assert.equal(labelTexts.filter((t) => t === 'VAH ▸').length, 2);
  assert.equal(labelTexts.filter((t) => t === 'VAL ▸').length, 2);
  assert.equal(labelTexts.filter((t) => t === '미드 ▸').length, 2);

  // Verify Naked POC lines (both sessions are untouched by subsequent sessions)
  const nakedLines = strokes.filter(
    (s) => s.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.nakedPocColor && s.lineWidth === DEFAULT_TPO_RENDER_OPTIONS.nakedPocLineWidth,
  );
  assert.equal(nakedLines.length, 2);
});

test('adapted result renders zoomed-out outline mode when rowHeightPx < minBlockHeightForBlocks', () => {
  const { base, bars } = buildSampleBars();
  const calcResult = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 100,
  });
  const adapted = adaptTpoResultForRenderer(calcResult);

  const { ctx, fills } = createMockCanvas2D(1200, 700);
  const timeToX = (t) => 120 + ((t - base) / 14400) * 260;
  // Compress Y-axis so 100 priceStep < 2px
  const priceToY = (p) => 300 - ((p - 94800) / 100) * 1.2;

  const stats = drawTpoProfiles(ctx, {
    result: adapted,
    rowSize: adapted.priceStep,
    timeToX,
    priceToY,
    plotWidth: 1200,
    plotHeight: 700,
  });

  assert.equal(stats.drawnSessions, 2);
  assert.equal(stats.outlineSessions, 2);
  assert.equal(stats.drawnBlocks, 0);
  assert.equal(fills.length, 2);
});

test('computeTpoSessions -> drawTpoSummaryTable is directly compatible and renders 7 rows per session', () => {
  const { base, bars } = buildSampleBars();
  const calcResult = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 100,
  });

  const { ctx, fillTexts } = createMockCanvas2D(1200, 700);
  const timeToCoordinate = (t) => 120 + ((t - base) / 14400) * 260;

  const tableStats = drawTpoSummaryTable(ctx, {
    result: calcResult,
    width: 1200,
    height: 700,
    timeToCoordinate,
    tickSize: 0.1,
  });

  assert.equal(tableStats.visibleColumns, 2);
  assert.equal(tableStats.rowCount, TPO_TABLE_ROWS.length);
  assert.equal(tableStats.rowCount, 7);

  const renderedTexts = fillTexts.map((t) => t.text);
  for (const row of TPO_TABLE_ROWS) {
    assert.ok(renderedTexts.includes(row.label), `Missing row label: ${row.label}`);
  }

  // Verify adapted result also works identically with drawTpoSummaryTable
  const adapted = adaptTpoResultForRenderer(calcResult);
  const mock2 = createMockCanvas2D(1200, 700);
  const tableStats2 = drawTpoSummaryTable(mock2.ctx, {
    result: adapted,
    width: 1200,
    height: 700,
    timeToCoordinate,
    tickSize: 0.1,
  });

  assert.equal(tableStats2.visibleColumns, 2);
  assert.equal(tableStats2.rowCount, 7);
});
