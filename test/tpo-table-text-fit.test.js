import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TPO_TABLE_ROWS,
  DEFAULT_TPO_TABLE_OPTIONS,
  drawTpoSummaryTable,
} from '../src/tpo-table.js';

const EXPECTED_LABELS = [
  'VA 레인지',
  'VAH',
  'VAL',
  'POC',
  'POC 위 TPO',
  'POC 아래 TPO',
  '로테이션 팩터',
];

/**
 * Deterministic text width estimator for Inter / Malgun Gothic at given px size.
 * Hangul/CJK glyphs are treated as full em-width; ASCII digits/letters as ~0.6em.
 */
function estimateTextWidth(text, fontStr = '11px Inter') {
  const match = String(fontStr).match(/(\d+(?:\.\d+)?)px/);
  const fontSize = match ? Number(match[1]) : 11;
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0x3130 && code <= 0x318f) ||
      (code >= 0x1100 && code <= 0x11ff)
    ) {
      width += fontSize * 1.0;
    } else if (ch === ' ') {
      width += fontSize * 0.3;
    } else {
      width += fontSize * 0.6;
    }
  }
  return width;
}

function createMeasuringMockCtx(width, height) {
  const texts = [];
  const fillRects = [];
  const clipRects = [];
  const stack = [];
  let pendingRect = null;
  let activeClip = null;

  const state = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '11px Inter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };

  return {
    canvas: { width, height },
    texts,
    fillRects,
    clipRects,
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    save() {
      stack.push({ ...state, activeClip });
    },
    restore() {
      const prev = stack.pop();
      if (prev) {
        state.fillStyle = prev.fillStyle;
        state.strokeStyle = prev.strokeStyle;
        state.lineWidth = prev.lineWidth;
        state.font = prev.font;
        state.textAlign = prev.textAlign;
        state.textBaseline = prev.textBaseline;
        activeClip = prev.activeClip;
      }
    },
    beginPath() {
      pendingRect = null;
    },
    rect(x, y, w, h) {
      pendingRect = { x, y, w, h };
    },
    clip() {
      if (pendingRect) {
        activeClip = { ...pendingRect };
        clipRects.push(activeClip);
      }
    },
    fillRect(x, y, w, h) {
      fillRects.push({ x, y, w, h, fillStyle: state.fillStyle });
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    measureText(text) {
      return { width: estimateTextWidth(text, state.font) };
    },
    fillText(text, x, y) {
      const str = String(text);
      const w = estimateTextWidth(str, state.font);
      let leftX = x;
      let rightX = x + w;
      if (state.textAlign === 'center') {
        leftX = x - w / 2;
        rightX = x + w / 2;
      } else if (state.textAlign === 'right') {
        leftX = x - w;
        rightX = x;
      }
      texts.push({
        text: str,
        x,
        y,
        width: w,
        leftX,
        rightX,
        textAlign: state.textAlign,
        textBaseline: state.textBaseline,
        font: state.font,
        clip: activeClip ? { ...activeClip } : null,
      });
    },
  };
}

function buildSampleSessions() {
  const base = Date.UTC(2026, 10, 24, 0, 0, 0) / 1000;
  return [
    {
      startTime: base,
      endTime: base + 86400,
      vah: 96450.5,
      val: 94120.0,
      poc: 95300.0,
      tpoAbovePoc: 48,
      tpoBelowPoc: 132,
      rotationFactor: 9,
    },
    {
      startTime: base + 86400,
      endTime: base + 2 * 86400,
      vah: 97800.0,
      val: 95600.5,
      poc: 96950.0,
      tpoAbovePoc: 74,
      tpoBelowPoc: 118,
      rotationFactor: -4,
    },
    {
      startTime: base + 2 * 86400,
      endTime: base + 3 * 86400,
      vah: 98120.0,
      val: 96200.0,
      poc: 97400.0,
      tpoAbovePoc: 63,
      tpoBelowPoc: 95,
      rotationFactor: 0,
    },
    {
      startTime: base + 3 * 86400,
      endTime: base + 4 * 86400,
      vah: 99200.0,
      val: 97150.0,
      poc: 98400.0,
      tpoAbovePoc: 81,
      tpoBelowPoc: 109,
      rotationFactor: 6,
    },
  ];
}

function assertViewportTableFit(viewportWidth, viewportHeight, extraOpts = {}) {
  const sessions = buildSampleSessions();
  const labelColWidth = extraOpts.labelColumnWidth ?? DEFAULT_TPO_TABLE_OPTIONS.labelColumnWidth;
  const labelPosition = extraOpts.labelPosition ?? DEFAULT_TPO_TABLE_OPTIONS.labelPosition;
  const isRightLabel = labelPosition !== 'left';
  const dataLeft = isRightLabel ? 0 : labelColWidth;
  const dataRight = isRightLabel ? viewportWidth - labelColWidth : viewportWidth;
  const dataSpan = dataRight - dataLeft;

  // Build 3 wide columns + 1 narrow compact column inside the data area
  const sessionBoxes = [
    { startX: dataLeft + 20, endX: dataLeft + Math.min(180, dataSpan * 0.22) },
    { startX: dataLeft + Math.min(200, dataSpan * 0.25), endX: dataLeft + Math.min(360, dataSpan * 0.45) },
    { startX: dataLeft + Math.min(380, dataSpan * 0.48), endX: dataLeft + Math.min(540, dataSpan * 0.68) },
    { startX: dataRight - 100, endX: dataRight - 55 }, // 45px wide -> compact mode (< 56)
  ];

  const ctx = createMeasuringMockCtx(viewportWidth, viewportHeight);
  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    sessionBoxes,
    tickSize: 0.1,
    timeframe: '1d',
    ...extraOpts,
  });

  assert.equal(layout.rowCount, 7);
  assert.equal(layout.visibleColumns, 4);
  assert.ok(layout.topY >= 0, `topY (${layout.topY}) must be >= 0`);
  assert.ok(layout.bottomY <= viewportHeight, `bottomY (${layout.bottomY}) must be <= ${viewportHeight}`);
  assert.equal(
    layout.totalHeight,
    DEFAULT_TPO_TABLE_OPTIONS.paddingTop +
      7 * DEFAULT_TPO_TABLE_OPTIONS.rowHeight +
      DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight +
      DEFAULT_TPO_TABLE_OPTIONS.paddingBottom,
  );

  // Verify data clip rect exactly matches data area
  assert.equal(ctx.clipRects.length, 1);
  assert.deepEqual(ctx.clipRects[0], {
    x: dataLeft,
    y: layout.topY,
    w: dataSpan,
    h: layout.totalHeight,
  });

  // 1) Verify all 7 Korean row labels fit cleanly inside the fixed label column
  const labelLeft = isRightLabel ? viewportWidth - labelColWidth : 0;
  const labelRight = isRightLabel ? viewportWidth : labelColWidth;
  const labelTexts = ctx.texts.filter((t) => EXPECTED_LABELS.includes(t.text));
  assert.equal(labelTexts.length, 7, 'all 7 Korean row labels must be rendered once');
  assert.deepEqual(
    labelTexts.map((t) => t.text),
    EXPECTED_LABELS,
  );

  for (let i = 0; i < labelTexts.length; i++) {
    const item = labelTexts[i];
    assert.ok(
      item.leftX >= labelLeft && item.rightX <= labelRight,
      `label "${item.text}" [${item.leftX.toFixed(1)}, ${item.rightX.toFixed(1)}] overflows label column [${labelLeft}, ${labelRight}] at ${viewportWidth}x${viewportHeight}`,
    );
    assert.ok(
      item.y > layout.topY && item.y < layout.bottomY - DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight,
      `label "${item.text}" y=${item.y} outside metric rows`,
    );
    if (i > 0) {
      assert.ok(item.y > labelTexts[i - 1].y, 'labels must be strictly ordered top-to-bottom');
    }
  }

  // 2) Verify all session column cell texts + session labels fit inside data area and their column bounds
  const dataTexts = ctx.texts.filter((t) => !EXPECTED_LABELS.includes(t.text));
  // 4 columns * (7 metric rows + 1 session label) = 32 text draw calls
  assert.equal(dataTexts.length, 32);

  for (const item of dataTexts) {
    assert.ok(item.clip, 'data cell must be drawn under data clip rect');
    assert.ok(
      item.leftX >= dataLeft && item.rightX <= dataRight,
      `cell "${item.text}" [${item.leftX.toFixed(1)}, ${item.rightX.toFixed(1)}] overflows data area [${dataLeft}, ${dataRight}] at ${viewportWidth}x${viewportHeight}`,
    );
    assert.ok(
      item.y > layout.topY && item.y < layout.bottomY,
      `cell "${item.text}" y=${item.y} overflows table vertical bounds [${layout.topY}, ${layout.bottomY}]`,
    );
    // Find matching column box and ensure text center & bounds stay inside the column
    const colBox = sessionBoxes.find((b) => item.x >= b.startX && item.x <= b.endX);
    assert.ok(colBox, `cell "${item.text}" at x=${item.x} must belong to a visible sessionBox`);
    assert.ok(
      item.leftX >= colBox.startX - 4 && item.rightX <= colBox.endX + 4,
      `cell "${item.text}" [${item.leftX.toFixed(1)}, ${item.rightX.toFixed(1)}] exceeds column [${colBox.startX}, ${colBox.endX}]`,
    );
  }

  return { ctx, layout };
}

test('TPO_TABLE_ROWS matches the 7 required Korean labels', () => {
  assert.deepEqual(
    TPO_TABLE_ROWS.map((r) => r.label),
    EXPECTED_LABELS,
  );
});

test('1700x1000 viewport: 7 Korean labels and session columns fit within table bounds (right & left labels)', () => {
  const rightRes = assertViewportTableFit(1700, 1000, { labelPosition: 'right' });
  assert.equal(rightRes.layout.topY, 850);
  assert.equal(rightRes.layout.bottomY, 1000);

  const leftRes = assertViewportTableFit(1700, 1000, { labelPosition: 'left' });
  assert.equal(leftRes.layout.topY, 850);
  assert.equal(leftRes.layout.bottomY, 1000);
});

test('1280x720 viewport: 7 Korean labels and session columns fit within table bounds (default & stacked)', () => {
  const defaultRes = assertViewportTableFit(1280, 720, { labelPosition: 'right' });
  assert.equal(defaultRes.layout.topY, 570);
  assert.equal(defaultRes.layout.bottomY, 720);

  const stackedRes = assertViewportTableFit(1280, 720, {
    labelPosition: 'right',
    footprintBottomOffset: 120,
  });
  assert.equal(stackedRes.layout.bottomY, 600);
  assert.equal(stackedRes.layout.topY, 450);

  const leftRes = assertViewportTableFit(1280, 720, { labelPosition: 'left' });
  assert.equal(leftRes.layout.topY, 570);
  assert.equal(leftRes.layout.bottomY, 720);
});

test('1280x720 viewport: out-of-bounds and sub-minColWidth sessions are skipped without bleeding into label column', () => {
  const sessions = buildSampleSessions();
  const ctx = createMeasuringMockCtx(1280, 720);
  const labelColWidth = 96;
  const dataRight = 1280 - labelColWidth;

  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    tickSize: 0.1,
    timeframe: '1d',
    sessionBoxes: [
      { startX: -120, endX: -10 }, // offscreen left -> skipped
      { startX: 100, endX: 115 }, // width 15 < minColWidth (22) -> skipped
      { startX: 200, endX: 340 }, // valid
      { startX: dataRight + 10, endX: dataRight + 120 }, // inside label column -> skipped
    ],
  });

  assert.equal(layout.visibleColumns, 1);
  const labelTexts = ctx.texts.filter((t) => EXPECTED_LABELS.includes(t.text));
  assert.equal(labelTexts.length, 7);

  const dataTexts = ctx.texts.filter((t) => !EXPECTED_LABELS.includes(t.text));
  assert.equal(dataTexts.length, 8);
  for (const item of dataTexts) {
    assert.ok(item.leftX >= 200 && item.rightX <= 340);
    assert.ok(item.rightX <= dataRight);
  }
});
