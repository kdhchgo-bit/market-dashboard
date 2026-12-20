import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';

function createMockCanvas2D(width = 1200, height = 700) {
  let fillRectCount = 0;
  let fillTextCount = 0;
  let strokeCount = 0;
  let fillCount = 0;
  const nonFiniteErrors = [];

  function checkFinite(label, ...nums) {
    for (let i = 0; i < nums.length; i++) {
      if (!Number.isFinite(nums[i])) {
        nonFiniteErrors.push(`${label}[${i}]=${nums[i]}`);
      }
    }
  }

  return {
    canvas: { width, height },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setLineDash() {},
    beginPath() {},
    moveTo(x, y) {
      checkFinite('moveTo', x, y);
    },
    lineTo(x, y) {
      checkFinite('lineTo', x, y);
    },
    rect(x, y, w, h) {
      checkFinite('rect', x, y, w, h);
    },
    closePath() {},
    clip() {},
    fill() {
      fillCount++;
    },
    fillRect(x, y, w, h) {
      checkFinite('fillRect', x, y, w, h);
      fillRectCount++;
    },
    fillText(_text, x, y) {
      checkFinite('fillText', x, y);
      fillTextCount++;
    },
    stroke() {
      strokeCount++;
    },
    getStats() {
      return {
        fillRectCount,
        fillTextCount,
        strokeCount,
        fillCount,
        nonFiniteErrors,
      };
    },
  };
}

/**
 * Generate 500 intraday 15m bars spanning 2026-03-05 to 2026-03-10 UTC,
 * crossing the 2026-03-08 America/New_York DST spring-forward boundary.
 */
function generateIntraday15mBars(count = 500) {
  const startSec = Date.UTC(2026, 2, 5, 14, 0, 0) / 1000;
  const bars = new Array(count);
  let price = 5200;

  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.09) * 18 + Math.cos(i * 0.035) * 9;
    const open = price;
    const close = 5200 + wave;
    const high = Math.max(open, close) + 3.5 + (i % 4) * 0.75;
    const low = Math.min(open, close) - 3.5 - ((i + 1) % 4) * 0.75;
    bars[i] = {
      time: startSec + i * 900,
      open,
      high,
      low,
      close,
      volume: 250 + (i % 75) * 10,
    };
    price = close;
  }

  return bars;
}

function assertCleanCalcResult(result, label) {
  assert.ok(result && Array.isArray(result.sessions), `${label}: sessions array missing`);
  assert.ok(result.sessions.length > 0, `${label}: expected > 0 sessions`);
  assert.ok(Number.isFinite(result.priceStep) && result.priceStep > 0, `${label}: invalid priceStep ${result.priceStep}`);

  for (let i = 0; i < result.sessions.length; i++) {
    const s = result.sessions[i];
    const numericFields = [
      ['startTime', s.startTime],
      ['endTime', s.endTime],
      ['high', s.high],
      ['low', s.low],
      ['mid', s.mid],
      ['volume', s.volume],
      ['priceStep', s.priceStep],
      ['poc', s.poc],
      ['vah', s.vah],
      ['val', s.val],
      ['vaRange', s.vaRange],
      ['totalTpo', s.totalTpo],
      ['tpoAbovePoc', s.tpoAbovePoc],
      ['tpoBelowPoc', s.tpoBelowPoc],
      ['rotationFactor', s.rotationFactor],
    ];
    for (const [name, val] of numericFields) {
      assert.ok(Number.isFinite(val), `${label} session[${i}].${name} is not finite: ${val}`);
    }
    assert.ok(s.volume > 0, `${label} session[${i}].volume should be > 0, got ${s.volume}`);
    if (s.ibHigh !== null) assert.ok(Number.isFinite(s.ibHigh), `${label} session[${i}].ibHigh not finite`);
    if (s.ibLow !== null) assert.ok(Number.isFinite(s.ibLow), `${label} session[${i}].ibLow not finite`);

    for (let r = 0; r < s.rows.length; r++) {
      const row = s.rows[r];
      assert.ok(Number.isFinite(row.price), `${label} session[${i}].rows[${r}].price not finite`);
      assert.ok(Number.isFinite(row.count) && row.count > 0, `${label} session[${i}].rows[${r}].count invalid`);
    }
  }
}

function toRenderSessions(calcResult) {
  return calcResult.sessions.map((s) => ({
    startTime: s.startTime,
    endTime: s.endTime,
    high: s.high,
    low: s.low,
    poc: s.poc,
    vah: s.vah,
    val: s.val,
    poorHigh: s.poorHigh,
    poorLow: s.poorLow,
    nakedPoc: s.nakedPoc,
    initialBalance: { high: s.ibHigh, low: s.ibLow },
    levels: s.rows.map((r) => ({
      price: r.price,
      count: r.count,
      isSinglePrint: r.isSinglePrint,
      periods: r.blocks.map((b) => b.periodIndex),
      letters: r.blocks.map((b) => b.letter).join(''),
    })),
  }));
}

test('TPO R6F perf: 500 intraday bars calc (1m, custom, exchange DST, ticks/rows, ibPeriods, volume) & mock-canvas render < 200ms', (t) => {
  const bars = generateIntraday15mBars(500);
  assert.equal(bars.length, 500);

  // 1. 1m + exchange DST ('America/New_York') + rowSizeMode: 'ticks' + ibPeriods
  const t1Start = performance.now();
  const res1m = computeTpoSessions(bars, {
    sessionInterval: '1m',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    blockInterval: '30m',
    rowSizeMode: 'ticks',
    tickSize: 0.25,
    rowTicks: 8,
    ibPeriods: 2,
  });
  const t1Ms = performance.now() - t1Start;
  assertCleanCalcResult(res1m, '1m-ticks-NY');
  assert.ok(t1Ms < 200, `1m ticks calc took ${t1Ms.toFixed(2)}ms (expected < 200ms)`);

  // 2. custom + exchange DST ('America/New_York') + rowSizeMode: 'rows' + ibPeriods
  const t2Start = performance.now();
  const resCustom = computeTpoSessions(bars, {
    sessionInterval: 'custom',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    customStartTime: '09:30',
    customEndTime: '16:00',
    blockInterval: '30m',
    rowSizeMode: 'rows',
    rowCount: 35,
    ibPeriods: 3,
  });
  const t2Ms = performance.now() - t2Start;
  assertCleanCalcResult(resCustom, 'custom-rows-NY');
  assert.ok(t2Ms < 200, `custom rows calc took ${t2Ms.toFixed(2)}ms (expected < 200ms)`);

  // 3. 4h + exchange DST ('America/New_York') + rowSizeMode: 'ticks' + ibPeriods (multi-session for extendPoc/extendVa)
  const t3Start = performance.now();
  const res4h = computeTpoSessions(bars, {
    sessionInterval: '4h',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    blockInterval: '30m',
    rowSizeMode: 'ticks',
    tickSize: 0.25,
    rowTicks: 10,
    ibPeriods: 2,
  });
  const t3Ms = performance.now() - t3Start;
  assertCleanCalcResult(res4h, '4h-ticks-NY');
  assert.ok(res4h.sessions.length >= 10, `Expected >= 10 4h sessions, got ${res4h.sessions.length}`);
  assert.ok(t3Ms < 200, `4h ticks calc took ${t3Ms.toFixed(2)}ms (expected < 200ms)`);

  // 4. Mock-canvas render with letters, splitProfile, singlePrintBand, extendPoc, extendVa
  const renderSessions = toRenderSessions(resCustom);
  const plotWidth = 1200;
  const plotHeight = 700;
  const firstStart = renderSessions[0].startTime;
  const lastEnd = renderSessions[renderSessions.length - 1].endTime;
  const totalSpan = Math.max(1, lastEnd - firstStart);
  const timeToX = (ts) => 40 + ((ts - firstStart) / totalSpan) * (plotWidth - 80);

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  for (const s of renderSessions) {
    if (s.low < minPrice) minPrice = s.low;
    if (s.high > maxPrice) maxPrice = s.high;
  }
  const priceSpan = Math.max(1, maxPrice - minPrice);
  const priceToY = (p) => plotHeight - 40 - ((p - minPrice) / priceSpan) * (plotHeight - 80);

  const ctx = createMockCanvas2D(plotWidth, plotHeight);
  const tRenderStart = performance.now();
  const drawStats = drawTpoProfiles(ctx, {
    sessions: renderSessions,
    plotWidth,
    plotHeight,
    rowSize: resCustom.priceStep,
    timeToX,
    priceToY,
    options: {
      displayMode: 'letters',
      splitProfile: true,
      showSinglePrints: true,
      singlePrintBandColor: 'rgba(235, 130, 195, 0.20)',
      extendPoc: true,
      extendVa: true,
    },
  });
  const tRenderMs = performance.now() - tRenderStart;

  const canvasStats = ctx.getStats();
  assert.equal(canvasStats.nonFiniteErrors.length, 0, `Non-finite canvas coords: ${canvasStats.nonFiniteErrors.join(', ')}`);
  assert.ok(drawStats.drawnSessions > 0, 'Expected drawnSessions > 0');
  assert.ok(drawStats.drawnBlocks > 0, 'Expected drawnBlocks > 0');
  assert.ok(canvasStats.fillTextCount > 0, 'Expected fillTextCount > 0 for letters mode');
  assert.ok(canvasStats.strokeCount > 0, 'Expected strokeCount > 0 for POC/VA/extended lines');
  assert.ok(tRenderMs < 200, `drawTpoProfiles (custom+letters+split+singlePrintBand+extendPoc+extendVa) took ${tRenderMs.toFixed(2)}ms (expected < 200ms)`);

  // 5. Render 4h multi-session with same R6F options
  const render4h = toRenderSessions(res4h);
  const first4h = render4h[0].startTime;
  const last4h = render4h[render4h.length - 1].endTime;
  const span4h = Math.max(1, last4h - first4h);
  const timeToX4h = (ts) => 40 + ((ts - first4h) / span4h) * (plotWidth - 80);
  const ctx4h = createMockCanvas2D(plotWidth, plotHeight);
  const tRender4hStart = performance.now();
  const drawStats4h = drawTpoProfiles(ctx4h, {
    sessions: render4h,
    plotWidth,
    plotHeight,
    rowSize: res4h.priceStep,
    timeToX: timeToX4h,
    priceToY,
    options: {
      displayMode: 'letters',
      splitProfile: true,
      showSinglePrints: true,
      singlePrintBandColor: 'rgba(235, 130, 195, 0.20)',
      extendPoc: true,
      extendVa: true,
    },
  });
  const tRender4hMs = performance.now() - tRender4hStart;
  const canvasStats4h = ctx4h.getStats();
  assert.equal(canvasStats4h.nonFiniteErrors.length, 0, `Non-finite 4h canvas coords: ${canvasStats4h.nonFiniteErrors.join(', ')}`);
  assert.ok(drawStats4h.drawnSessions > 0, 'Expected 4h drawnSessions > 0');
  assert.ok(drawStats4h.drawnBlocks > 0, 'Expected 4h drawnBlocks > 0');
  assert.ok(tRender4hMs < 200, `drawTpoProfiles (4h multi-session) took ${tRender4hMs.toFixed(2)}ms (expected < 200ms)`);

  t.diagnostic(
    `Timings: 1m-ticks=${t1Ms.toFixed(2)}ms (${res1m.sessions.length}s), custom-rows=${t2Ms.toFixed(2)}ms (${resCustom.sessions.length}s), 4h-ticks=${t3Ms.toFixed(2)}ms (${res4h.sessions.length}s), render-custom=${tRenderMs.toFixed(2)}ms (${drawStats.drawnBlocks} blocks), render-4h=${tRender4hMs.toFixed(2)}ms (${drawStats4h.drawnBlocks} blocks)`,
  );
});
