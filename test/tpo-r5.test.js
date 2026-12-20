import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTpoController,
  TpoPrimitive,
} from '../src/tpo.js';
import {
  DEFAULT_TPO_TABLE_OPTIONS,
  TPO_TABLE_ROWS,
} from '../src/tpo-table.js';

function make5mBars(startSec, count, basePrice = 67000) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const time = startSec + i * 300;
    const wave = Math.sin(i / 6) * 120;
    const open = basePrice + wave;
    const close = open + ((i % 2 === 0 ? 1 : -1) * 35);
    const high = Math.max(open, close) + 60;
    const low = Math.min(open, close) - 60;
    bars.push({ time, open, high, low, close, volume: 10 + (i % 5) });
  }
  return bars;
}

function createMockCtx(width = 1200, height = 600) {
  const calls = {
    rects: [],
    clips: [],
    fillRects: [],
    fillTexts: [],
    strokes: [],
    saves: 0,
    restores: 0,
  };
  let currentPathRects = [];
  const stateStack = [];
  let activeClip = null;

  const ctx = {
    canvas: { width, height },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      calls.saves += 1;
      stateStack.push({
        activeClip,
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        font: this.font,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
      });
    },
    restore() {
      calls.restores += 1;
      const prev = stateStack.pop();
      if (prev) {
        activeClip = prev.activeClip;
        this.fillStyle = prev.fillStyle;
        this.strokeStyle = prev.strokeStyle;
        this.lineWidth = prev.lineWidth;
        this.globalAlpha = prev.globalAlpha;
        this.font = prev.font;
        this.textAlign = prev.textAlign;
        this.textBaseline = prev.textBaseline;
      }
    },
    scale() {},
    beginPath() {
      currentPathRects = [];
    },
    rect(x, y, w, h) {
      const r = { x, y, w, h };
      currentPathRects.push(r);
      calls.rects.push(r);
    },
    clip() {
      const last = currentPathRects[currentPathRects.length - 1] ?? null;
      if (last) {
        activeClip = last;
        calls.clips.push(last);
      }
    },
    setLineDash() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {
      calls.strokes.push({
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        clip: activeClip,
      });
    },
    fill() {},
    fillRect(x, y, w, h) {
      calls.fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: this.fillStyle,
        globalAlpha: this.globalAlpha,
        clip: activeClip,
      });
    },
    fillText(text, x, y) {
      calls.fillTexts.push({
        text: String(text),
        x,
        y,
        fillStyle: this.fillStyle,
        clip: activeClip,
      });
    },
  };

  return { ctx, calls };
}

test('createTpoController() defaults to session === "4h" and produces 6 sessions for 24h of 5m bars', () => {
  const startUtc = Date.UTC(2026, 0, 15, 0, 0, 0) / 1000;
  const bars24h = make5mBars(startUtc, 288, 67000);

  const controller = createTpoController();
  assert.equal(controller.getPrimitive().options().sessionInterval, '4h');

  const result = controller.compute(bars24h);
  assert.equal(result.sessionInterval, '4h');
  assert.equal(result.options.session, '4h');
  assert.equal(result.sessions.length, 6);
  assert.equal(controller.getSessionCount(), 6);
});

test('setOptions() supports 1h, 2h, 8h, 1d, 1w with kst, blockMinutes: 15, rowSizeMode: manual, rowSize: 50, footprintBottomOffset: 96', () => {
  const utcMidnight = Date.UTC(2026, 0, 15, 0, 0, 0) / 1000;
  const bars24hUtc = make5mBars(utcMidnight, 288, 67000);
  // 2026-01-14 15:00:00 UTC === 2026-01-15 00:00:00 KST (clean KST day boundary)
  const kstMidnightUtc = Date.UTC(2026, 0, 14, 15, 0, 0) / 1000;
  const bars24hKst = make5mBars(kstMidnightUtc, 288, 67000);

  const expectedCounts = [
    ['1h', 24, bars24hUtc],
    ['2h', 12, bars24hUtc],
    ['8h', 3, bars24hUtc],
    ['1d', 1, bars24hKst],
    ['1w', 1, bars24hKst],
  ];

  const controller = createTpoController();
  for (const [session, expectedCount, bars] of expectedCounts) {
    controller.setOptions({
      session,
      sessionMode: 'kst',
      blockMinutes: 15,
      rowSizeMode: 'manual',
      rowSize: 50,
      footprintBottomOffset: 96,
    });

    const result = controller.compute(bars);
    assert.equal(result.sessionInterval, session);
    assert.equal(result.sessionMode, 'kst');
    assert.equal(result.options.timezone, 'Asia/Seoul');
    assert.equal(result.options.blockMinutes, 15);
    assert.equal(result.priceStep, 50);
    assert.equal(result.rowSize, 50);
    assert.equal(result.sessions.length, expectedCount);

    const primOpts = controller.getPrimitive().options();
    assert.equal(primOpts.footprintBottomOffset, 96);
    assert.equal(primOpts.sessionMode, 'kst');
    assert.equal(primOpts.sessionInterval, session);

    for (const row of result.sessions[0].levels) {
      assert.equal(row.price % 50, 0);
    }
  }

  // Verify '1w' splits across multiple weeks when given 10 days of bars
  const twoWeekBars = [];
  for (let d = 0; d < 10; d++) {
    const t = kstMidnightUtc + d * 86400;
    twoWeekBars.push({ time: t, open: 67000, high: 67250, low: 66950, close: 67100, volume: 20 });
  }
  controller.setOptions({
    session: '1w',
    sessionMode: 'kst',
    blockMinutes: 15,
    rowSizeMode: 'manual',
    rowSize: 50,
    footprintBottomOffset: 96,
  });
  const weeklyResult = controller.compute(twoWeekBars);
  assert.equal(weeklyResult.sessionInterval, '1w');
  assert.equal(weeklyResult.sessions.length, 2);
});

test('TpoPrimitive.draw(ctx, rc) renders color blocks + 7-row summary table via priceScale.priceToY, dataLayer.timeToIndexFloat, timeScale.indexToX without overlapping footprintBottomOffset: 96, and autoscaleInfo() is always null', () => {
  const startUtc = Date.UTC(2026, 0, 15, 0, 0, 0) / 1000;
  // 8 hours of 5m bars -> 2 x 4h sessions
  const bars = make5mBars(startUtc, 96, 67000);

  const controller = createTpoController();
  const primitive = controller.getPrimitive();
  assert.ok(primitive instanceof TpoPrimitive);
  assert.equal(primitive.autoscaleInfo(), null);

  controller.setOptions({
    session: '4h',
    sessionMode: 'kst',
    blockMinutes: 15,
    rowSizeMode: 'manual',
    rowSize: 50,
    footprintBottomOffset: 96,
    showSummaryTable: true,
  });
  controller.compute(bars);
  assert.equal(primitive.autoscaleInfo(), null);

  const plotWidth = 1200;
  const plotHeight = 600;
  const footprintBottomOffset = 96;
  const tableHeight = DEFAULT_TPO_TABLE_OPTIONS.paddingTop
    + TPO_TABLE_ROWS.length * DEFAULT_TPO_TABLE_OPTIONS.rowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.paddingBottom;
  const expectedTableTopY = plotHeight - footprintBottomOffset - tableHeight; // 600 - 96 - 150 = 354
  const expectedTableBottomY = plotHeight - footprintBottomOffset; // 504

  let priceToYCalls = 0;
  let timeToIndexFloatCalls = 0;
  let indexToXCalls = 0;

  const rc = {
    dpr: 1,
    plotWidth,
    plotHeight,
    priceScale: {
      priceToY(price) {
        priceToYCalls += 1;
        // Map 66500..67500 -> 330..30 (inside profile area above table)
        return 330 - ((price - 66500) / 1000) * 300;
      },
    },
    dataLayer: {
      timeToIndexFloat(timeSec) {
        timeToIndexFloatCalls += 1;
        return (timeSec - startUtc) / 300;
      },
    },
    timeScale: {
      indexToX(idx) {
        indexToXCalls += 1;
        return 80 + idx * 10;
      },
    },
  };

  const { ctx, calls } = createMockCtx(plotWidth, plotHeight);
  primitive.draw(ctx, rc);

  // Coordinate converters from rc were used
  assert.ok(priceToYCalls > 0, 'expected rc.priceScale.priceToY to be called');
  assert.ok(timeToIndexFloatCalls > 0, 'expected rc.dataLayer.timeToIndexFloat to be called');
  assert.ok(indexToXCalls > 0, 'expected rc.timeScale.indexToX to be called');

  // Profile region was clipped above the summary table
  const profileClip = calls.clips.find(
    (c) => c.x === 0 && c.y === 0 && c.w === plotWidth && c.h === expectedTableTopY,
  );
  assert.ok(profileClip, `expected profile clip rect (0, 0, ${plotWidth}, ${expectedTableTopY})`);

  // Colored TPO blocks were drawn inside the profile clip
  const isProfileClip = (c) => c && c.x === 0 && c.y === 0 && c.w === plotWidth && c.h === expectedTableTopY;
  const profileBlockRects = calls.fillRects.filter((r) => isProfileClip(r.clip) && r.w > 0 && r.h > 0);
  assert.ok(profileBlockRects.length > 0, 'expected colored block fillRect calls inside profile clip');
  for (const r of profileBlockRects) {
    assert.ok(r.y < expectedTableTopY, `profile block y=${r.y} should be above tableTopY=${expectedTableTopY}`);
  }

  // Bottom 7-row summary table labels were all drawn inside [expectedTableTopY, expectedTableBottomY]
  const renderedTexts = calls.fillTexts.map((t) => t.text);
  for (const row of TPO_TABLE_ROWS) {
    const labelCall = calls.fillTexts.find((t) => t.text === row.label);
    assert.ok(labelCall, `expected 7-row table label "${row.label}" to be drawn (got: ${renderedTexts.join(', ')})`);
    assert.ok(
      labelCall.y >= expectedTableTopY && labelCall.y <= expectedTableBottomY,
      `label "${row.label}" y=${labelCall.y} must be within [${expectedTableTopY}, ${expectedTableBottomY}]`,
    );
  }

  // Table background starts at expectedTableTopY and leaves 96px at bottom for footprint
  const tableBg = calls.fillRects.find(
    (r) => r.clip === null && r.x === 0 && r.y === expectedTableTopY && r.w === plotWidth && r.h === tableHeight,
  );
  assert.ok(tableBg, `expected summary table background at y=${expectedTableTopY}, h=${tableHeight}`);

  // No table fillTexts or table fillRects intrude into the bottom 96px footprint offset zone
  const tableRects = calls.fillRects.filter((r) => r.clip === null && r.y >= expectedTableTopY);
  for (const r of tableRects) {
    assert.ok(
      r.y + r.h <= expectedTableBottomY + 0.001,
      `table rect bottom (${r.y + r.h}) must not exceed ${expectedTableBottomY}`,
    );
  }

  assert.equal(primitive.autoscaleInfo(), null);
});
