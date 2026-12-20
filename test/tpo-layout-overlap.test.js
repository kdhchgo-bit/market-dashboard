import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMarketProfile } from '../src/tpo.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';
import {
  DEFAULT_TPO_TABLE_OPTIONS,
  TPO_TABLE_ROWS,
  drawTpoSummaryTable,
  createTpoSummaryTablePrimitive,
} from '../src/tpo-table.js';

/**
 * Mock Canvas 2D context that tracks state stack, clip rects, fillRects,
 * strokes, and fillTexts so layout overlap & clipping invariants can be verified.
 */
function createLayoutMockCanvas2D(width = 1000, height = 700) {
  const stateStack = [];
  let state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineDash: [],
    clipRect: { x: 0, y: 0, w: width, h: height },
  };

  let currentPath = [];
  const clips = [];
  const fillRects = [];
  const strokes = [];
  const fillTexts = [];

  function intersectClip(a, b) {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    return {
      x: x1,
      y: y1,
      w: Math.max(0, x2 - x1),
      h: Math.max(0, y2 - y1),
    };
  }

  function clipYRange(clip) {
    return { minY: clip.y, maxY: clip.y + clip.h };
  }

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
      stateStack.push({
        ...state,
        lineDash: [...state.lineDash],
        clipRect: { ...state.clipRect },
      });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) state = prev;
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
      const rectOp = currentPath.find((op) => op.op === 'rect');
      if (rectOp) {
        const nextClip = { x: rectOp.x, y: rectOp.y, w: rectOp.w, h: rectOp.h };
        state.clipRect = intersectClip(state.clipRect, nextClip);
        clips.push({ ...nextClip, effective: { ...state.clipRect } });
      }
    },
    fillRect(x, y, w, h) {
      const c = state.clipRect;
      const clippedTop = Math.max(y, c.y);
      const clippedBottom = Math.min(y + h, c.y + c.h);
      fillRects.push({
        x,
        y,
        w,
        h,
        clippedTop,
        clippedBottom,
        clip: { ...c },
        ...clipYRange(c),
      });
    },
    fill() {},
    stroke() {
      const ys = currentPath.filter((p) => Number.isFinite(p.y)).map((p) => p.y);
      strokes.push({
        ys,
        clip: { ...state.clipRect },
        ...clipYRange(state.clipRect),
      });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text: String(text),
        x,
        y,
        clip: { ...state.clipRect },
        ...clipYRange(state.clipRect),
      });
    },
  };

  return { ctx, clips, fillRects, strokes, fillTexts };
}

function buildSampleMarketProfile() {
  const base = Date.UTC(2026, 10, 27, 12, 0, 0) / 1000;
  const bars = [
    { time: base + 0 * 1800, open: 60000, high: 60400, low: 59800, close: 60250, volume: 12 },
    { time: base + 1 * 1800, open: 60250, high: 60500, low: 59900, close: 60150, volume: 15 },
    { time: base + 2 * 1800, open: 60150, high: 60350, low: 59750, close: 60050, volume: 10 },
    { time: base + 3 * 1800, open: 60050, high: 60300, low: 59700, close: 60200, volume: 14 },
  ];
  return computeMarketProfile(bars, {
    tickSize: 10,
    rowTicks: 5, // rowSize = 50
    blockMinutes: 30,
    timezone: 'UTC',
  });
}

function expectedTableHeight(opts = DEFAULT_TPO_TABLE_OPTIONS) {
  return opts.paddingTop + TPO_TABLE_ROWS.length * opts.rowHeight + opts.sessionRowHeight + opts.paddingBottom;
}

test('TPO profile clips strictly above summary table + footprintBottomOffset and never intrudes into table area', () => {
  const width = 1000;
  const height = 700;
  const footprintBottomOffset = 96;
  const tableHeight = expectedTableHeight();
  const profilePlotHeight = height - tableHeight - footprintBottomOffset; // 700 - 150 - 96 = 454

  const mp = buildSampleMarketProfile();
  const mock = createLayoutMockCanvas2D(width, height);

  // Price mapping intentionally extends below profilePlotHeight (into y = 500..650)
  // to verify clipping prevents profile drawing from intruding into the summary table area.
  const priceToY = (price) => {
    const topPrice = 60600;
    const bottomPrice = 59600;
    return ((topPrice - price) / (topPrice - bottomPrice)) * (height - 40);
  };
  const timeToX = (t) => {
    const start = mp.sessions[0].startTime;
    return 180 + ((t - start) / 1800) * 60;
  };

  const stats = drawTpoProfiles(mock.ctx, {
    result: mp,
    priceToY,
    timeToX,
    plotWidth: width,
    plotHeight: profilePlotHeight,
  });

  assert.equal(stats.drawnSessions, 1);
  assert.ok(stats.drawnBlocks > 0, 'expected TPO blocks to be drawn');
  assert.ok(mock.clips.length >= 1, 'drawTpoProfiles must establish a clip rect');

  const profileClip = mock.clips[0];
  assert.deepEqual(
    { x: profileClip.x, y: profileClip.y, w: profileClip.w, h: profileClip.h },
    { x: 0, y: 0, w: width, h: profilePlotHeight },
  );

  // Every fillRect drawn by TPO profile must be clipped to [0, profilePlotHeight]
  assert.ok(mock.fillRects.length > 0);
  for (const r of mock.fillRects) {
    assert.ok(r.clip.y >= 0, `clip.y (${r.clip.y}) should be >= 0`);
    assert.ok(
      r.clip.y + r.clip.h <= profilePlotHeight,
      `clip bottom (${r.clip.y + r.clip.h}) must not exceed profilePlotHeight (${profilePlotHeight})`,
    );
    assert.ok(
      r.clippedBottom <= profilePlotHeight,
      `clipped rect bottom (${r.clippedBottom}) must not intrude into table area (${profilePlotHeight})`,
    );
  }

  for (const s of mock.strokes) {
    assert.ok(
      s.maxY <= profilePlotHeight,
      `stroke clip maxY (${s.maxY}) must not exceed profilePlotHeight (${profilePlotHeight})`,
    );
  }

  for (const t of mock.fillTexts) {
    assert.ok(
      t.maxY <= profilePlotHeight,
      `text clip maxY (${t.maxY}) must not exceed profilePlotHeight (${profilePlotHeight})`,
    );
  }
});

test('TPO summary table sits at [height - 96 - tableHeight, height - 96] when footprintBottomOffset is 96 and does not overlap profile or footprint table', () => {
  const width = 1000;
  const height = 700;
  const footprintBottomOffset = 96;
  const tableHeight = expectedTableHeight();
  const expectedTopY = height - footprintBottomOffset - tableHeight; // 454
  const expectedBottomY = height - footprintBottomOffset; // 604

  const mp = buildSampleMarketProfile();
  const mock = createLayoutMockCanvas2D(width, height);

  const timeToCoordinate = (t) => {
    const start = mp.sessions[0].startTime;
    return 180 + ((t - start) / 1800) * 60;
  };
  const priceToY = (price) => ((60600 - price) / (60600 - 59600)) * (height - 40);

  // 1. Render TPO profile clipped above the summary table
  drawTpoProfiles(mock.ctx, {
    result: mp,
    priceToY,
    timeToX: timeToCoordinate,
    plotWidth: width,
    plotHeight: expectedTopY,
  });

  const profileRectCount = mock.fillRects.length;

  // 2. Render TPO summary table with footprintBottomOffset: 96
  const layout = drawTpoSummaryTable(mock.ctx, {
    result: mp,
    width,
    height,
    footprintBottomOffset,
    timeToCoordinate,
    timeframe: '30m',
  });

  assert.equal(layout.totalHeight, tableHeight);
  assert.equal(layout.topY, expectedTopY);
  assert.equal(layout.bottomY, expectedBottomY);
  assert.equal(layout.visibleColumns, 1);

  // Verify no overlap between:
  // - Profile zone: [0, expectedTopY]
  // - TPO summary table zone: [expectedTopY, expectedBottomY]
  // - Footprint bottom table zone: [height - 96, height]
  assert.equal(expectedTopY, height - 96 - tableHeight);
  assert.equal(expectedBottomY, height - 96);
  assert.ok(expectedBottomY <= height - 96);

  const tableRects = mock.fillRects.slice(profileRectCount);
  assert.ok(tableRects.length >= 2, 'expected table background and label column rects');
  for (const r of tableRects) {
    assert.ok(
      r.y >= expectedTopY,
      `table rect y (${r.y}) must be >= expectedTopY (${expectedTopY})`,
    );
    assert.ok(
      r.y + r.h <= expectedBottomY,
      `table rect bottom (${r.y + r.h}) must be <= expectedBottomY (${expectedBottomY})`,
    );
  }

  // Verify table strokes and texts stay strictly within [expectedTopY, expectedBottomY]
  const tableTexts = mock.fillTexts.filter((t) => t.y >= expectedTopY - 1);
  assert.ok(tableTexts.length > 0, 'expected summary table text cells to be drawn');
  for (const t of mock.fillTexts) {
    // Either drawn inside profile (clipped <= expectedTopY) or inside table [expectedTopY, expectedBottomY]
    const inProfile = t.maxY <= expectedTopY;
    const inTable = t.y >= expectedTopY && t.y <= expectedBottomY;
    assert.ok(
      inProfile || inTable,
      `text "${t.text}" at y=${t.y} (clip maxY=${t.maxY}) must not overlap footprint zone [${expectedBottomY}, ${height}]`,
    );
  }

  for (const s of mock.strokes) {
    const inProfile = s.maxY <= expectedTopY;
    const inTable = s.ys.every((y) => y >= expectedTopY && y <= expectedBottomY);
    assert.ok(
      inProfile || inTable,
      `stroke ys=${JSON.stringify(s.ys)} must not overlap footprint zone [${expectedBottomY}, ${height}]`,
    );
  }
});

test('TpoSummaryTablePrimitive respects footprintBottomOffset: 96 vs 0', () => {
  const width = 900;
  const height = 600;
  const tableHeight = expectedTableHeight();
  const mp = buildSampleMarketProfile();
  const timeToCoordinate = (t) => 150 + ((t - mp.sessions[0].startTime) / 1800) * 50;

  const mock0 = createLayoutMockCanvas2D(width, height);
  const prim0 = createTpoSummaryTablePrimitive(mp, { footprintBottomOffset: 0, timeToCoordinate });
  prim0.draw(mock0.ctx, { mediaSize: { width, height }, timeToCoordinate });

  const mock96 = createLayoutMockCanvas2D(width, height);
  const prim96 = createTpoSummaryTablePrimitive(mp, { footprintBottomOffset: 96, timeToCoordinate });
  prim96.draw(mock96.ctx, { mediaSize: { width, height }, timeToCoordinate });

  // Background fillRect is the first rect drawn by drawTpoSummaryTable
  const bg0 = mock0.fillRects[0];
  const bg96 = mock96.fillRects[0];

  assert.equal(bg0.y, height - tableHeight);
  assert.equal(bg0.y + bg0.h, height);

  assert.equal(bg96.y, height - 96 - tableHeight);
  assert.equal(bg96.y + bg96.h, height - 96);
});
