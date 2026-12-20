import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TPO_TABLE_ROWS,
  DEFAULT_TPO_TABLE_OPTIONS,
  resolvePriceDecimals,
  formatCompactNumber,
  formatTpoPrice,
  formatTpoCount,
  formatSessionLabel,
  drawTpoSummaryTable,
  createTpoSummaryTablePrimitive,
} from '../src/tpo-table.js';

function createMockCtx(width = 900, height = 500) {
  const texts = [];
  const rects = [];
  return {
    canvas: { width, height },
    texts,
    rects,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {},
    rect(x, y, w, h) {
      rects.push({ clip: true, x, y, w, h });
    },
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ fill: true, x, y, w, h });
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y });
    },
  };
}

test('footprintBottomOffset: 96 places TPO table directly above 96px footprint table without overlap', () => {
  const height = 500;
  const footprintHeight = 96;
  const ctx = createMockCtx(900, height);
  const ts = Date.UTC(2026, 10, 27, 12, 0, 0) / 1000;

  const layout = drawTpoSummaryTable(ctx, {
    sessions: [
      {
        startTime: ts,
        endTime: ts + 3600,
        vah: 67800,
        val: 65200,
        poc: 67250,
        tpoAbovePoc: 45,
        tpoBelowPoc: 235,
        rotationFactor: 3,
      },
    ],
    sessionBoxes: [{ startX: 80, endX: 180 }],
    footprintBottomOffset: footprintHeight,
    tickSize: 10,
  });

  const footprintTopY = height - footprintHeight; // 404
  assert.equal(layout.bottomY, footprintTopY);
  assert.equal(layout.topY, footprintTopY - layout.totalHeight);
  assert.ok(layout.bottomY <= footprintTopY, 'TPO bottomY must not overlap footprint table');

  for (const r of ctx.rects) {
    assert.ok(r.y >= layout.topY, `rect y=${r.y} should be >= topY=${layout.topY}`);
    assert.ok(
      r.y + r.h <= footprintTopY,
      `rect bottom=${r.y + r.h} must not enter footprint area (>= ${footprintTopY})`,
    );
  }
  for (const t of ctx.texts) {
    assert.ok(
      t.y >= layout.topY && t.y <= footprintTopY,
      `text "${t.text}" y=${t.y} must stay within [${layout.topY}, ${footprintTopY}]`,
    );
  }

  // Additional bottomOffset stacks cleanly on top of footprintBottomOffset
  const ctxStacked = createMockCtx(900, height);
  const stacked = drawTpoSummaryTable(ctxStacked, {
    sessions: [{ startTime: ts, endTime: ts + 3600, vah: 100, val: 90, poc: 95 }],
    sessionBoxes: [{ startX: 80, endX: 180 }],
    footprintBottomOffset: 96,
    bottomOffset: 12,
  });
  assert.equal(stacked.bottomY, height - 96 - 12);
});

test('TpoSummaryTablePrimitive forwards footprintBottomOffset: 96 during draw', () => {
  const ctx = createMockCtx(800, 480);
  const ts = Date.UTC(2026, 10, 27, 6, 0, 0) / 1000;
  const primitive = createTpoSummaryTablePrimitive(
    [
      {
        startTime: ts,
        endTime: ts + 3600,
        vah: 200,
        val: 180,
        poc: 190,
        tpoAbovePoc: 10,
        tpoBelowPoc: 12,
        rotationFactor: -2,
      },
    ],
    { footprintBottomOffset: 96, tickSize: 1 },
  );

  primitive.draw(ctx, {
    mediaSize: { width: 800, height: 480 },
    timeToCoordinate: (t) => (t === ts ? 100 : 200),
  });

  const footprintTopY = 480 - 96;
  const bgRect = ctx.rects.find((r) => r.fill && r.x === 0 && r.w === 800);
  assert.ok(bgRect, 'expected full-width table background rect');
  assert.equal(bgRect.y + bgRect.h, footprintTopY);
});

test('narrow columns use K compact formatting (1.2K) and ultra-narrow or overlapping columns are skipped', () => {
  assert.equal(DEFAULT_TPO_TABLE_OPTIONS.minColWidth, 22);
  assert.equal(DEFAULT_TPO_TABLE_OPTIONS.compactColWidth, 56);
  assert.equal(formatCompactNumber(1200), '1.2K');
  assert.equal(formatCompactNumber(-1200), '-1.2K');
  assert.equal(formatCompactNumber(1_200_000), '1.2M');
  assert.equal(formatTpoPrice(1200, { compact: true }), '1.2K');
  assert.equal(formatTpoCount(1500, { compact: true }), '1.5K');

  const ts = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const sessions = [
    // Col 0: width = 56 (exact compactColWidth) -> full formatting
    { startTime: ts, vah: 1200, val: 1100, poc: 1150, tpoAbovePoc: 1200, tpoBelowPoc: 30, rotationFactor: 1 },
    // Col 1: width = 55 (< compactColWidth) -> compact K formatting
    { startTime: ts + 3600, vah: 1200, val: 1000, poc: 1100, tpoAbovePoc: 1500, tpoBelowPoc: 20, rotationFactor: 2 },
    // Col 2: width = 22 (exact minColWidth) -> rendered in compact mode
    { startTime: ts + 7200, vah: 2400, val: 2100, poc: 2200, tpoAbovePoc: 10, tpoBelowPoc: 10, rotationFactor: 0 },
    // Col 3: width = 21 (< minColWidth) -> skipped
    { startTime: ts + 10800, vah: 9999, val: 9888, poc: 9950, tpoAbovePoc: 99, tpoBelowPoc: 88, rotationFactor: 5 },
    // Col 4: width = 30 but overlaps Col 2's center+minColWidth/2 -> skipped
    { startTime: ts + 14400, vah: 8888, val: 8777, poc: 8800, tpoAbovePoc: 77, tpoBelowPoc: 66, rotationFactor: -3 },
  ];

  const ctx = createMockCtx(900, 400);
  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    tickSize: 1,
    timeframe: '1h',
    sessionBoxes: [
      { startX: 10, endX: 66 }, // w=56 -> full
      { startX: 80, endX: 135 }, // w=55 -> compact
      { startX: 150, endX: 172 }, // w=22 -> compact (boundary)
      { startX: 190, endX: 211 }, // w=21 -> skipped
      { startX: 155, endX: 185 }, // overlaps col 2 (center=170, 170-11=159 < 161+11=172) -> skipped
    ],
  });

  assert.equal(layout.visibleColumns, 3);
  const rendered = ctx.texts.map((t) => t.text);

  // Full column (width=56)
  assert.ok(rendered.includes('1,200'), 'width=56 should render full 1,200');
  // Compact columns (width=55, width=22)
  assert.ok(rendered.includes('1.2K'), 'width=55 should render compact 1.2K');
  assert.ok(rendered.includes('1.5K'), 'width=55 count should render compact 1.5K');
  assert.ok(rendered.includes('2.4K'), 'width=22 should still render compact 2.4K');
  // Skipped columns (width=21 and overlapping)
  assert.ok(!rendered.includes('9.9K') && !rendered.includes('9,999'), 'width=21 column must be skipped');
  assert.ok(!rendered.includes('8.8K') && !rendered.includes('8,888'), 'overlapping column must be skipped');
});

test('resolvePriceDecimals and formatTpoPrice handle tickSize 0.0001 (4 decimals), 10 (0 decimals), and fallbacks', () => {
  assert.equal(resolvePriceDecimals(0.0001), 4);
  assert.equal(resolvePriceDecimals(0.001), 3);
  assert.equal(resolvePriceDecimals(0.01), 2);
  assert.equal(resolvePriceDecimals(0.1), 1);
  assert.equal(resolvePriceDecimals(1), 0);
  assert.equal(resolvePriceDecimals(10), 0);
  assert.equal(resolvePriceDecimals(1e-10), 8); // clamped to 8

  // Fallback to samplePrice when tickSize is absent/invalid
  assert.equal(resolvePriceDecimals(undefined, 65000), 1);
  assert.equal(resolvePriceDecimals(0, 50), 2);
  assert.equal(resolvePriceDecimals(Number.NaN, 5), 3);
  assert.equal(resolvePriceDecimals(undefined, 0.25), 4);

  assert.equal(formatTpoPrice(1.23456, { tickSize: 0.0001 }), '1.2346');
  assert.equal(formatTpoPrice(0.1234, { tickSize: 0.0001 }), '0.1234');
  assert.equal(formatTpoPrice(67890, { tickSize: 10 }), '67,890');
  assert.equal(formatTpoPrice(67890, { tickSize: undefined }), '67,890.0');
  assert.equal(formatTpoPrice(Number.NaN, { tickSize: 0.0001 }), '—');
});

test('formatSessionLabel and drawTpoSummaryTable format UTC and KST session labels across midnight', () => {
  // 2026-11-27 15:30 UTC === 2026-11-28 00:30 KST (date rollover in KST)
  const crossMidnightTs = Date.UTC(2026, 10, 27, 15, 30, 0) / 1000;
  // 2026-11-27 00:00 UTC === 2026-11-27 09:00 KST
  const utcMidnightTs = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;

  assert.equal(
    formatSessionLabel({ startTime: crossMidnightTs }, { sessionMode: 'utc', timeframe: '30m' }),
    '11/27 15:30',
  );
  assert.equal(
    formatSessionLabel({ startTime: crossMidnightTs }, { sessionMode: 'kst', timeframe: '30m' }),
    '11/28 00:30',
  );
  assert.equal(
    formatSessionLabel({ startTime: utcMidnightTs }, { sessionMode: 'utc', timeframe: '1h' }),
    '11/27 00:00',
  );
  assert.equal(
    formatSessionLabel({ startTime: utcMidnightTs }, { sessionMode: 'kst', timeframe: '1h' }),
    '11/27 09:00',
  );

  // Daily timeframe formats day-of-month in respective timezone
  assert.equal(
    formatSessionLabel({ startTime: crossMidnightTs }, { sessionMode: 'utc', timeframe: '1d' }),
    '27',
  );
  assert.equal(
    formatSessionLabel({ startTime: crossMidnightTs }, { sessionMode: 'kst', timeframe: '1d' }),
    '28',
  );

  // Explicit sessionLabel override
  assert.equal(
    formatSessionLabel({ startTime: crossMidnightTs, sessionLabel: 'ASIA' }, { sessionMode: 'kst' }),
    'ASIA',
  );

  // End-to-end canvas render check with tickSize: 0.0001 + KST mode
  const ctx = createMockCtx(800, 400);
  drawTpoSummaryTable(ctx, {
    sessions: [
      {
        startTime: crossMidnightTs,
        vah: 1.0855,
        val: 1.081,
        poc: 1.0835,
        tpoAbovePoc: 12,
        tpoBelowPoc: 15,
        rotationFactor: -1,
      },
    ],
    sessionBoxes: [{ startX: 60, endX: 160 }],
    tickSize: 0.0001,
    sessionMode: 'kst',
    timeframe: '30m',
  });

  const rendered = ctx.texts.map((t) => t.text);
  assert.equal(TPO_TABLE_ROWS.length, 7);
  assert.ok(rendered.includes('1.0855'));
  assert.ok(rendered.includes('1.0810'));
  assert.ok(rendered.includes('1.0835'));
  assert.ok(rendered.includes('0.0045'));
  assert.ok(rendered.includes('11/28 00:30'));
});

test('drawTpoSummaryTable renders partial edge sessions (null start/end coords) and abbreviates narrow session labels', () => {
  const base = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const sessions = [
    // Off-screen left startTime (null) with endTime at x=40 -> visStart=0, visEnd=40, visWidth=40
    { startTime: base, endTime: base + 3600, vah: 68000, val: 67000, poc: 67500, tpoAbovePoc: 12, tpoBelowPoc: 18, rotationFactor: 3 },
    // Narrow visible column [40..70] (visWidth=30 < 36) -> compact K + HH:mm session label
    { startTime: base + 3600, endTime: base + 7200, vah: 69000, val: 68000, poc: 68500, tpoAbovePoc: 20, tpoBelowPoc: 10, rotationFactor: -2 },
    // Normal visible column [70..170]
    { startTime: base + 7200, endTime: base + 10800, vah: 70000, val: 69000, poc: 69500, tpoAbovePoc: 15, tpoBelowPoc: 15, rotationFactor: 1 },
    // Off-screen right endTime (null) with startTime at x=370 (dataRight=404 for width=500, labelColWidth=96) -> visWidth=34 < 36
    { startTime: base + 10800, endTime: base + 14400, vah: 71000, val: 70000, poc: 70500, tpoAbovePoc: 8, tpoBelowPoc: 9, rotationFactor: 4 },
  ];

  const coordMap = new Map([
    [base, null],
    [base + 3600, 40],
    [base + 7200, 70],
    [base + 10800, 370],
    [base + 14400, null],
  ]);

  const ctx = createMockCtx(500, 400);
  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    tickSize: 1,
    sessionMode: 'utc',
    timeframe: '1h',
    timeToCoordinate: (t) => coordMap.get(t) ?? null,
  });

  assert.equal(layout.visibleColumns, 4);
  const rendered = ctx.texts.map((t) => t.text);
  assert.ok(rendered.includes('68K'), 'partial left session (visWidth=40) should render compact 68K');
  assert.ok(rendered.includes('01:00'), 'visWidth=30 session label should abbreviate 11/27 01:00 to 01:00');
  assert.ok(rendered.includes('11/27 02:00'), 'wide session label should remain 11/27 02:00');
  assert.ok(rendered.includes('03:00'), 'partial right session (visWidth=34) should abbreviate to 03:00');
});
