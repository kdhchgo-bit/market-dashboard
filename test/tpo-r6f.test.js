import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TPO_PRIMITIVE_OPTIONS,
  TPO_COLOR_PALETTES,
  TpoPrimitive,
  normalizeSessionMode,
  resolveSessionTimezone,
  createTpoController,
} from '../src/tpo.js';
import {
  DEFAULT_TPO_TABLE_OPTIONS,
  DEFAULT_TPO_TABLE_ROW_KEYS,
} from '../src/tpo-table.js';
import { TPO_PERIOD_COLORS } from '../src/tpo-renderer.js';

function makeMockBars(count = 48, startSec = 1704067200, stepSec = 1800) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const base = 100 + (i % 12) * 2;
    bars.push({
      time: startSec + i * stepSec,
      open: base,
      high: base + 3,
      low: base - 2,
      close: base + 1,
      volume: 1000 + i * 10,
    });
  }
  return bars;
}

function makeMockCtx() {
  const fills = [];
  const texts = [];
  const strokes = [];
  let fillStyle = '#000';
  let strokeStyle = '#000';
  let globalAlpha = 1;
  let lineWidth = 1;
  let font = '11px sans-serif';
  let textAlign = 'left';
  let textBaseline = 'alphabetic';

  return {
    fills,
    texts,
    strokes,
    canvas: { width: 1000, height: 600 },
    get fillStyle() { return fillStyle; },
    set fillStyle(v) { fillStyle = v; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v) { strokeStyle = v; },
    get globalAlpha() { return globalAlpha; },
    set globalAlpha(v) { globalAlpha = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v) { lineWidth = v; },
    get font() { return font; },
    set font(v) { font = v; },
    get textAlign() { return textAlign; },
    set textAlign(v) { textAlign = v; },
    get textBaseline() { return textBaseline; },
    set textBaseline(v) { textBaseline = v; },
    save() {},
    restore() {},
    scale() {},
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    setLineDash() {},
    stroke() { strokes.push({ strokeStyle, lineWidth }); },
    fill() {},
    fillRect(x, y, w, h) { fills.push({ x, y, w, h, fillStyle, globalAlpha }); },
    fillText(text, x, y) { texts.push({ text: String(text), x, y, fillStyle, globalAlpha }); },
    strokeText() {},
    measureText(t) { return { width: String(t).length * 6 }; },
  };
}

function makeRc(bars) {
  const start = bars[0].time;
  const end = bars[bars.length - 1].time;
  return {
    dpr: 1,
    plotWidth: 1000,
    plotHeight: 600,
    priceToY: (p) => 500 - (p - 90) * 8,
    timeToX: (t) => 50 + ((t - start) / Math.max(1, end - start)) * 800,
  };
}

test('1. normalizeSessionInterval supports 1m, month alias, and custom; rejects 15m and invalid', () => {
  const c1 = createTpoController({ session: '1m' });
  assert.equal(c1.getPrimitive().options().sessionInterval, '1m');

  const c2 = createTpoController({ session: 'month' });
  assert.equal(c2.getPrimitive().options().sessionInterval, '1m');

  const c3 = createTpoController({ session: 'custom' });
  assert.equal(c3.getPrimitive().options().sessionInterval, 'custom');

  assert.throws(() => createTpoController({ session: '15m' }), RangeError);
  assert.throws(() => createTpoController({ session: 'invalid' }), RangeError);
  assert.throws(() => c1.setOptions({ session: '15m' }), RangeError);
});

test('2. normalizeSessionMode allows utc, kst, exchange; rejects est, pst, invalid', () => {
  assert.equal(normalizeSessionMode('utc'), 'utc');
  assert.equal(normalizeSessionMode('KST'), 'kst');
  assert.equal(normalizeSessionMode('Exchange'), 'exchange');

  assert.throws(() => normalizeSessionMode('est'), RangeError);
  assert.throws(() => normalizeSessionMode('pst'), RangeError);
  assert.throws(() => normalizeSessionMode('invalid'), RangeError);
});

test('3. normalizeRowSizeMode allows auto, ticks, rows, manual; rejects fixed and invalid', () => {
  const ctrl = createTpoController({ rowSizeMode: 'ticks' });
  ctrl.setOptions({ rowSizeMode: 'rows' });
  ctrl.setOptions({ rowSizeMode: 'manual' });
  ctrl.setOptions({ rowSizeMode: 'auto' });

  assert.throws(() => createTpoController({ rowSizeMode: 'fixed' }), RangeError);
  assert.throws(() => createTpoController({ rowSizeMode: 'invalid' }), RangeError);
  assert.throws(() => ctrl.setOptions({ rowSizeMode: 'fixed' }), RangeError);
});

test('4. Legacy computeMarketProfile guard routes explicit rowSizeMode: ticks through computeTpoSessions()', () => {
  const bars = makeMockBars(48);

  const legacyCtrl = createTpoController({ rowTicks: 5, tickSize: 10 });
  const legacyRes = legacyCtrl.compute(bars);
  assert.equal(legacyRes.options?.session, 'day');
  assert.equal(legacyRes.sessionInterval, undefined);

  const r6fCtrl = createTpoController({ rowSizeMode: 'ticks', rowTicks: 5, tickSize: 10 });
  const r6fRes = r6fCtrl.compute(bars);
  assert.equal(r6fRes.sessionInterval, '4h');
  assert.equal(r6fRes.priceStep, 50);
  assert.ok(Array.isArray(r6fRes.sessions) && r6fRes.sessions.length > 0);
});

test('5. getState() returns exact 3 keys: { enabled, sessions, sessionMode }', () => {
  const ctrl = createTpoController({ sessionMode: 'exchange' });
  const state = ctrl.getState();
  assert.deepEqual(Object.keys(state).sort(), ['enabled', 'sessionMode', 'sessions']);
  assert.equal(state.enabled, true);
  assert.equal(state.sessions, 0);
  assert.equal(state.sessionMode, 'exchange');
});

test('6. computeTpoTableHeight(tableRows) and TpoPrimitive.getTableHeight() scale with tableRows', () => {
  const rowH = DEFAULT_TPO_TABLE_OPTIONS.rowHeight;
  const overhead = DEFAULT_TPO_TABLE_OPTIONS.paddingTop
    + DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.paddingBottom;

  const p = new TpoPrimitive();
  assert.equal(p.getTableHeight(), overhead + DEFAULT_TPO_TABLE_ROW_KEYS.length * rowH);

  p.setOptions({ tableRows: [...DEFAULT_TPO_TABLE_ROW_KEYS, 'volume'] });
  assert.equal(p.getTableHeight(), overhead + 8 * rowH);

  p.setOptions({ tableRows: ['poc', 'volume'] });
  assert.equal(p.getTableHeight(), overhead + 2 * rowH);

  p.setOptions({ showSummaryTable: false });
  assert.equal(p.getTableHeight(), 0);
});

test('7. resolveSessionTimezone() & colorScheme -> periodColors mapping in TpoPrimitive.draw()', () => {
  assert.equal(resolveSessionTimezone('utc'), 'UTC');
  assert.equal(resolveSessionTimezone('kst'), 'Asia/Seoul');
  assert.equal(resolveSessionTimezone('exchange', 'America/New_York'), 'America/New_York');
  assert.equal(resolveSessionTimezone('exchange'), 'UTC');
  assert.throws(() => resolveSessionTimezone('est'), RangeError);

  const bars = makeMockBars(24);
  const ctrl = createTpoController({ session: '4h', colorScheme: 'mono' });
  ctrl.compute(bars);

  const monoCtx = makeMockCtx();
  ctrl.getPrimitive().draw(monoCtx, makeRc(bars));
  const monoColors = new Set(monoCtx.fills.map((f) => f.fillStyle));
  assert.ok(monoColors.has(TPO_COLOR_PALETTES.mono[0]));

  ctrl.setOptions({ colorScheme: 'warm' });
  const warmCtx = makeMockCtx();
  ctrl.getPrimitive().draw(warmCtx, makeRc(bars));
  const warmColors = new Set(warmCtx.fills.map((f) => f.fillStyle));
  assert.ok(warmColors.has(TPO_COLOR_PALETTES.warm[0]));

  ctrl.setOptions({ colorScheme: 'cool' });
  const coolCtx = makeMockCtx();
  ctrl.getPrimitive().draw(coolCtx, makeRc(bars));
  const coolColors = new Set(coolCtx.fills.map((f) => f.fillStyle));
  assert.ok(coolColors.has(TPO_COLOR_PALETTES.cool[0]));

  // Explicit periodColors overrides colorScheme
  const customColor = '#123456';
  ctrl.setOptions({ colorScheme: 'warm', periodColors: [customColor] });
  const customCtx = makeMockCtx();
  ctrl.getPrimitive().draw(customCtx, makeRc(bars));
  assert.ok(customCtx.fills.some((f) => f.fillStyle === customColor));

  assert.deepEqual(TPO_COLOR_PALETTES.gradient, TPO_PERIOD_COLORS);
});

test('8. DEFAULT_TPO_PRIMITIVE_OPTIONS, TpoPrimitive.draw(), and createTpoController() forward all R6F options', () => {
  assert.equal(DEFAULT_TPO_PRIMITIVE_OPTIONS.displayMode, 'auto');
  assert.equal(DEFAULT_TPO_PRIMITIVE_OPTIONS.colorScheme, 'gradient');
  assert.deepEqual(DEFAULT_TPO_PRIMITIVE_OPTIONS.tableRows, DEFAULT_TPO_TABLE_ROW_KEYS);

  const bars = makeMockBars(48);
  const ctrl = createTpoController({
    session: '4h',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    rowSizeMode: 'rows',
    rowCount: 10,
    valueAreaPct: 80,
    ibPeriods: 1,
    displayMode: 'letters',
    splitProfile: true,
    profilePosition: 'right',
    showMid: false,
    showIbExtension: true,
    extendPoc: true,
    extendVa: true,
    blockWidth: 8,
    colorScheme: 'cool',
    tableRows: ['poc', 'volume'],
    labelPosition: 'left',
  });

  const res = ctrl.compute(bars);
  assert.equal(res.sessionMode, 'exchange');
  assert.equal(res.options.timezone, 'America/New_York');
  assert.ok(res.sessions.length > 0);

  const ctx = makeMockCtx();
  ctrl.getPrimitive().draw(ctx, makeRc(bars));
  // displayMode: 'letters' draws TPO period letters via fillText
  assert.ok(ctx.texts.some((t) => t.text === 'A'));
  // tableRows: ['poc', 'volume'] renders POC and 거래량 labels
  assert.ok(ctx.texts.some((t) => t.text === 'POC'));
  assert.ok(ctx.texts.some((t) => t.text === '거래량'));

  // setOptions() updates both calc and render/table options
  ctrl.setOptions({
    session: 'custom',
    customStartTime: '00:00',
    customEndTime: '12:00',
    rthOnly: true,
    displayMode: 'blocks',
    tableRows: ['vah', 'val'],
  });
  const res2 = ctrl.compute(bars);
  assert.equal(res2.sessionInterval, 'custom');
  assert.equal(ctrl.getTableHeight(), DEFAULT_TPO_TABLE_OPTIONS.paddingTop
    + 2 * DEFAULT_TPO_TABLE_OPTIONS.rowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.paddingBottom);
});
