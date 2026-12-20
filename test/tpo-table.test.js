import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMarketProfile } from '../src/tpo.js';
import {
  TPO_TABLE_ROWS,
  computeRotationFactor,
  extractTpoSessionMetrics,
  resolvePriceDecimals,
  formatTpoPrice,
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
      rects.push({ x, y, w, h });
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

test('TPO_TABLE_ROWS defines the 7 required Korean rows in order', () => {
  assert.deepEqual(
    TPO_TABLE_ROWS.map((r) => r.label),
    ['VA 레인지', 'VAH', 'VAL', 'POC', 'POC 위 TPO', 'POC 아래 TPO', '로테이션 팩터'],
  );
});

test('computeRotationFactor sums consecutive period high/low moves', () => {
  const rf = computeRotationFactor([
    { high: 100, low: 90 },
    { high: 102, low: 91 }, // +1, +1 => +2
    { high: 101, low: 91 }, // -1, 0  => -1
    { high: 101, low: 89 }, // 0, -1  => -1
  ]);
  assert.equal(rf, 0);
  assert.equal(computeRotationFactor([{ high: 100, low: 90 }]), 0);
});

test('extractTpoSessionMetrics derives VA range, TPO above/below POC, and rotation factor', () => {
  const base = Date.UTC(2026, 10, 27, 12, 0, 0) / 1000;
  const bars = [
    { time: base + 0 * 1800, open: 60000, high: 60200, low: 59900, close: 60100, volume: 10 },
    { time: base + 1 * 1800, open: 60100, high: 60300, low: 60000, close: 60250, volume: 10 },
    { time: base + 2 * 1800, open: 60250, high: 60350, low: 60100, close: 60150, volume: 10 },
  ];
  const mp = computeMarketProfile(bars, {
    tickSize: 10,
    rowTicks: 5,
    blockMinutes: 30,
    timezone: 'UTC',
  });
  const session = mp.sessions[0];
  const metrics = extractTpoSessionMetrics(session, { sessionMode: 'utc', timeframe: '30m' });

  assert.equal(metrics.vaRange, Math.abs(session.vah - session.val));
  assert.equal(metrics.vah, session.vah);
  assert.equal(metrics.val, session.val);
  assert.equal(metrics.poc, session.poc);
  assert.ok(metrics.tpoAbovePoc >= 0);
  assert.ok(metrics.tpoBelowPoc >= 0);
  assert.equal(metrics.rotationFactor, 4);
  assert.equal(metrics.sessionLabel, '11/27 12:00');
  assert.equal(formatSessionLabel(session, { sessionMode: 'utc', timeframe: '1d' }), '27');
});

test('resolvePriceDecimals and formatTpoPrice handle tick sizes and compact mode', () => {
  assert.equal(resolvePriceDecimals(0.1), 1);
  assert.equal(resolvePriceDecimals(0.01), 2);
  assert.equal(resolvePriceDecimals(1), 0);
  assert.equal(formatTpoPrice(67800, { tickSize: 0.1 }), '67,800.0');
  assert.equal(formatTpoPrice(1200, { compact: true }), '1.2K');
});

test('drawTpoSummaryTable renders 7 rows, session labels, compact/skip narrow cols, and stacks with footprintBottomOffset', () => {
  const t1 = Date.UTC(2026, 10, 26, 0, 0, 0) / 1000;
  const t2 = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const sessions = [
    {
      startTime: t1,
      endTime: t1 + 3600,
      vah: 67800,
      val: 65200,
      poc: 67250,
      tpoAbovePoc: 45,
      tpoBelowPoc: 235,
      rotationFactor: 11,
    },
    {
      startTime: t2,
      endTime: t2 + 3600,
      vah: 65600,
      val: 64400,
      poc: 64950,
      tpoAbovePoc: 91,
      tpoBelowPoc: 165,
      rotationFactor: -5,
    },
    {
      startTime: t2 + 7200,
      endTime: t2 + 7400,
      vah: 65000,
      val: 64000,
      poc: 64500,
      tpoAbovePoc: 10,
      tpoBelowPoc: 12,
      rotationFactor: 0,
    },
  ];

  const ctx = createMockCtx(800, 500);
  const layout = drawTpoSummaryTable(ctx, {
    sessions,
    tickSize: 0.1,
    timeframe: '1d',
    footprintBottomOffset: 120,
    sessionBoxes: [
      { startX: 40, endX: 160 }, // wide -> full
      { startX: 180, endX: 220 }, // narrow (< 56) -> compact
      { startX: 240, endX: 252 }, // too narrow (< 22) -> skipped
    ],
  });

  assert.equal(layout.bottomY, 380);
  assert.equal(layout.topY, 380 - layout.totalHeight);
  assert.equal(layout.visibleColumns, 2);
  assert.equal(layout.rowCount, 7);

  const renderedStrings = ctx.texts.map((t) => t.text);
  for (const row of TPO_TABLE_ROWS) {
    assert.ok(renderedStrings.includes(row.label), `missing label ${row.label}`);
  }
  assert.ok(renderedStrings.includes('2,600.0'));
  assert.ok(renderedStrings.includes('67,800.0'));
  assert.ok(renderedStrings.includes('1.2K'));
  assert.ok(renderedStrings.includes('26'));
  assert.ok(renderedStrings.includes('27'));
});

test('TpoSummaryTablePrimitive disables autoscale and renders via primitive draw context', () => {
  const ctx = createMockCtx(700, 420);
  const primitive = createTpoSummaryTablePrimitive([
    {
      startTime: Date.UTC(2026, 10, 27, 12, 0, 0) / 1000,
      endTime: Date.UTC(2026, 10, 27, 15, 0, 0) / 1000,
      vah: 105,
      val: 100,
      poc: 102,
      tpoAbovePoc: 3,
      tpoBelowPoc: 5,
      rotationFactor: 2,
    },
  ], { tickSize: 1 });

  assert.equal(primitive.autoscaleInfo(), null);
  primitive.draw(ctx, {
    mediaSize: { width: 700, height: 420 },
    timeToCoordinate: (t) => (t % 86400 === 12 * 3600 ? 100 : 200),
  });
  assert.ok(ctx.texts.some((t) => t.text === 'VA 레인지'));
  assert.ok(ctx.texts.some((t) => t.text === '11/27 12:00'));
});
