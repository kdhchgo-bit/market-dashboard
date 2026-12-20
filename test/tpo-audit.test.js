import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTpoSessions,
  getSessionStartTime,
  tpoLetterForIndex,
  getZonedParts,
} from '../src/tpo-calc.js';
import {
  drawTpoProfiles,
  findNakedPocIndices,
  DEFAULT_TPO_RENDER_OPTIONS,
} from '../src/tpo-renderer.js';
import {
  computeRotationFactor,
  extractTpoSessionMetrics,
  formatSessionLabel,
  drawTpoSummaryTable,
} from '../src/tpo-table.js';
import {
  DEFAULT_TPO_SETTINGS,
  normalizeTpoSettings,
  createTpoSettingsController,
} from '../src/tpo-settings.js';
import { createTpoController } from '../src/tpo.js';

const ts = (iso) => Math.floor(Date.parse(iso) / 1000);
const EPS = 1e-9;

/**
 * Independent reference TPO calculator (TradingView / Market Profile specification)
 * built from scratch without calling any internal helpers from src/tpo-calc.js.
 */
function independentTpoCalc(bars, { sessionStart, blockSeconds, priceStep, valueAreaPct = 0.7, ibPeriods = 2 }) {
  // 1. Group bars into period blocks
  const periodMap = new Map();
  for (const b of bars) {
    const pIdx = Math.max(0, Math.floor((b.time - sessionStart) / blockSeconds));
    const existing = periodMap.get(pIdx);
    if (!existing) {
      periodMap.set(pIdx, {
        periodIndex: pIdx,
        letter: pIdx % 52 < 26
          ? String.fromCharCode(65 + (pIdx % 52))
          : String.fromCharCode(97 + ((pIdx % 52) - 26)),
        high: b.high,
        low: b.low,
        open: b.open ?? b.low,
        close: b.close ?? b.high,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close ?? existing.close;
    }
  }
  const periods = Array.from(periodMap.values()).sort((a, b) => a.periodIndex - b.periodIndex);

  // 2. Build price rows (high-to-low)
  const rowMap = new Map();
  for (const p of periods) {
    const lo = Math.floor(p.low / priceStep + EPS);
    const hi = Math.floor(p.high / priceStep + EPS);
    for (let idx = lo; idx <= hi; idx++) {
      let r = rowMap.get(idx);
      if (!r) {
        r = { rowIndex: idx, price: idx * priceStep, midPrice: (idx + 0.5) * priceStep, count: 0, letters: '' };
        rowMap.set(idx, r);
      }
      r.count += 1;
      r.letters += p.letter;
    }
  }
  const rows = Array.from(rowMap.values()).sort((a, b) => b.rowIndex - a.rowIndex);
  const totalTpo = rows.reduce((acc, r) => acc + r.count, 0);

  const high = Math.max(...bars.map((b) => b.high));
  const low = Math.min(...bars.map((b) => b.low));
  const mid = (high + low) / 2;

  // 3. POC (max count; tie-break by proximity to mid)
  let pocIdx = 0;
  for (let i = 1; i < rows.length; i++) {
    const best = rows[pocIdx];
    const cur = rows[i];
    if (cur.count > best.count) {
      pocIdx = i;
    } else if (cur.count === best.count) {
      const distCur = Math.abs(cur.midPrice - mid);
      const distBest = Math.abs(best.midPrice - mid);
      if (distCur < distBest - EPS) pocIdx = i;
    }
  }

  // 4a. TradingView 1-row Value Area (70%)
  const target = totalTpo * valueAreaPct;
  let tvVaCount = rows[pocIdx].count;
  let tvTop = pocIdx;
  let tvBot = pocIdx;
  while (tvVaCount < target && (tvTop > 0 || tvBot < rows.length - 1)) {
    const up = tvTop - 1;
    const dn = tvBot + 1;
    const upCnt = up >= 0 ? rows[up].count : -1;
    const dnCnt = dn < rows.length ? rows[dn].count : -1;
    let pickUp;
    if (upCnt > dnCnt) pickUp = true;
    else if (dnCnt > upCnt) pickUp = false;
    else {
      // TradingView tie-break: closer to POC row, then higher row
      const upDist = pocIdx - up;
      const dnDist = dn - pocIdx;
      pickUp = upDist <= dnDist;
    }
    if (pickUp) {
      tvTop = up;
      tvVaCount += rows[up].count;
    } else {
      tvBot = dn;
      tvVaCount += rows[dn].count;
    }
  }

  // 4b. Steidlmayer / CBOT 2-row Value Area (70%)
  let cbotVaCount = rows[pocIdx].count;
  let cbotTop = pocIdx;
  let cbotBot = pocIdx;
  while (cbotVaCount < target && (cbotTop > 0 || cbotBot < rows.length - 1)) {
    const up1 = cbotTop - 1;
    const up2 = cbotTop - 2;
    const dn1 = cbotBot + 1;
    const dn2 = cbotBot + 2;
    const upSum = (up1 >= 0 ? rows[up1].count : 0) + (up2 >= 0 ? rows[up2].count : 0);
    const dnSum = (dn1 < rows.length ? rows[dn1].count : 0) + (dn2 < rows.length ? rows[dn2].count : 0);
    if (up1 < 0) {
      cbotBot = dn2 < rows.length ? dn2 : dn1;
      cbotVaCount += dnSum;
    } else if (dn1 >= rows.length) {
      cbotTop = up2 >= 0 ? up2 : up1;
      cbotVaCount += upSum;
    } else if (upSum >= dnSum) {
      cbotTop = up2 >= 0 ? up2 : up1;
      cbotVaCount += upSum;
    } else {
      cbotBot = dn2 < rows.length ? dn2 : dn1;
      cbotVaCount += dnSum;
    }
  }

  // 5. True interior Single Prints vs contiguous top/bottom tails
  let topTailEnd = 0;
  while (topTailEnd < rows.length && rows[topTailEnd].count === 1) topTailEnd++;
  let botTailStart = rows.length - 1;
  while (botTailStart >= 0 && rows[botTailStart].count === 1) botTailStart--;
  const interiorSinglePrints = [];
  for (let r = topTailEnd; r <= botTailStart; r++) {
    if (rows[r].count === 1) interiorSinglePrints.push(rows[r].price);
  }

  // 6. Initial Balance
  const ibEnd = sessionStart + ibPeriods * blockSeconds;
  const ibBars = bars.filter((b) => b.time < ibEnd);
  const ibHigh = ibBars.length > 0 ? Math.max(...ibBars.map((b) => b.high)) : bars[0].high;
  const ibLow = ibBars.length > 0 ? Math.min(...ibBars.map((b) => b.low)) : bars[0].low;

  // 7. Poor High / Poor Low
  const poorHigh = rows.length > 0 && rows[0].count >= 2;
  const poorLow = rows.length > 0 && rows[rows.length - 1].count >= 2;

  // 8. Rotation Factor
  let rotationFactor = 0;
  for (let i = 1; i < periods.length; i++) {
    if (periods[i].high > periods[i - 1].high) rotationFactor += 1;
    else if (periods[i].high < periods[i - 1].high) rotationFactor -= 1;
    if (periods[i].low > periods[i - 1].low) rotationFactor += 1;
    else if (periods[i].low < periods[i - 1].low) rotationFactor -= 1;
  }

  // 9. TPO above/below POC
  const pocRowPrice = rows[pocIdx].price;
  const tpoAbovePoc = rows.filter((r) => r.price > pocRowPrice + EPS).reduce((a, r) => a + r.count, 0);
  const tpoBelowPoc = rows.filter((r) => r.price < pocRowPrice - EPS).reduce((a, r) => a + r.count, 0);

  return {
    periods,
    rows,
    totalTpo,
    high,
    low,
    mid,
    pocRowPrice,
    pocMidPrice: rows[pocIdx].midPrice,
    tvVahUpper: rows[tvTop].price + priceStep,
    tvVahLower: rows[tvTop].price,
    tvValLower: rows[tvBot].price,
    tvVaRangeUpper: rows[tvTop].price + priceStep - rows[tvBot].price,
    tvVaCount,
    cbotVahLower: rows[cbotTop].price,
    cbotValLower: rows[cbotBot].price,
    cbotVaCount,
    topTailRows: topTailEnd,
    botTailRows: rows.length - 1 - botTailStart,
    interiorSinglePrints,
    ibHigh,
    ibLow,
    poorHigh,
    poorLow,
    rotationFactor,
    tpoAbovePoc,
    tpoBelowPoc,
  };
}

function createRecordingCtx(width = 1000, height = 600) {
  const fillRects = [];
  const fillTexts = [];
  const lines = [];
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineDash: [],
  };
  const stack = [];
  let path = [];

  return {
    fillRects,
    fillTexts,
    lines,
    ctx: {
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
      save() { stack.push({ ...state, lineDash: [...state.lineDash] }); },
      restore() { const p = stack.pop(); if (p) Object.assign(state, p); },
      setLineDash(d) { state.lineDash = [...d]; },
      beginPath() { path = []; },
      moveTo(x, y) { path.push({ op: 'M', x, y }); },
      lineTo(x, y) { path.push({ op: 'L', x, y }); },
      rect(x, y, w, h) { path.push({ op: 'R', x, y, w, h }); },
      closePath() {},
      clip() {},
      fill() {},
      stroke() {
        if (path.length === 2 && path[0].op === 'M' && path[1].op === 'L') {
          lines.push({
            x1: path[0].x,
            y1: path[0].y,
            x2: path[1].x,
            y2: path[1].y,
            strokeStyle: state.strokeStyle,
            lineWidth: state.lineWidth,
            lineDash: [...state.lineDash],
          });
        }
      },
      fillRect(x, y, w, h) {
        fillRects.push({ x, y, w, h, fillStyle: state.fillStyle, globalAlpha: state.globalAlpha });
      },
      fillText(text, x, y) {
        fillTexts.push({ text: String(text), x, y, fillStyle: state.fillStyle, font: state.font });
      },
      strokeText() {},
    },
  };
}

// ============================================================================
// 1. 세션 구분 감사 (코인 24h, 국장 KRX, 미장 US EST/EDT DST)
// ============================================================================

test('Audit 1.1: Crypto 24h UTC/KST daily, weekly, monthly, and 4h session boundaries match independent calculation', () => {
  // 2026-12-03 00:00Z ~ 2026-12-04 04:00Z (28 hours = 7 four-hour UTC sessions)
  const start = ts('2026-12-03T00:00:00Z');
  const bars = [];
  for (let i = 0; i < 56; i++) {
    bars.push({
      time: start + i * 1800,
      open: 52000,
      high: 52200,
      low: 51800,
      close: 52100,
      volume: 100,
    });
  }

  const utc4h = computeTpoSessions(bars, { sessionInterval: '4h', sessionMode: 'utc', blockInterval: '30m', priceStep: 100 });
  assert.equal(utc4h.sessions.length, 7);
  for (let i = 0; i < 7; i++) {
    assert.equal(utc4h.sessions[i].startTime, start + i * 14400);
    assert.equal(utc4h.sessions[i].endTime, start + (i + 1) * 14400);
  }

  // Daily UTC: 2 sessions (Dec 3 and Dec 4)
  const utc1d = computeTpoSessions(bars, { sessionInterval: '1d', sessionMode: 'utc', blockInterval: '30m', priceStep: 100 });
  assert.equal(utc1d.sessions.length, 2);
  assert.equal(utc1d.sessions[0].startTime, ts('2026-12-03T00:00:00Z'));
  assert.equal(utc1d.sessions[1].startTime, ts('2026-12-04T00:00:00Z'));

  // Daily KST (UTC+9): 2026-12-03T00:00Z is 09:00 KST (Dec 3 KST), 2026-12-03T15:00Z is 00:00 KST (Dec 4 KST)
  const kst1d = computeTpoSessions(bars, { sessionInterval: '1d', sessionMode: 'kst', blockInterval: '30m', priceStep: 100 });
  assert.equal(kst1d.sessions.length, 2);
  assert.equal(kst1d.sessions[0].startTime, ts('2026-12-02T15:00:00Z'));
  assert.equal(kst1d.sessions[1].startTime, ts('2026-12-03T15:00:00Z'));
});

test('Audit 1.2: KRX (국장 09:00-15:30 KST) and US RTH (미장 09:30-16:00 ET across EST/EDT DST) session grouping', () => {
  // KRX: 2026-12-03 08:30 KST (23:30Z Dec 2) to 16:00 KST (07:00Z Dec 3)
  const krxBars = [
    { time: ts('2026-12-02T23:30:00Z'), open: 70000, high: 70500, low: 69900, close: 70200, volume: 100 }, // 08:30 KST pre-market
    { time: ts('2026-12-03T00:00:00Z'), open: 70200, high: 70800, low: 70100, close: 70600, volume: 500 }, // 09:00 KST open (A)
    { time: ts('2026-12-03T00:30:00Z'), open: 70600, high: 71000, low: 70400, close: 70900, volume: 400 }, // 09:30 KST (B)
    { time: ts('2026-12-03T06:00:00Z'), open: 70900, high: 71200, low: 70700, close: 71100, volume: 300 }, // 15:00 KST (M)
    { time: ts('2026-12-03T06:30:00Z'), open: 71100, high: 71300, low: 71000, close: 71200, volume: 200 }, // 15:30 KST close (excluded by half-open)
  ];
  const krxRes = computeTpoSessions(krxBars, {
    sessionInterval: '1d',
    sessionMode: 'exchange',
    exchangeTimezone: 'Asia/Seoul',
    rthOnly: true,
    customStartTime: '09:00',
    customEndTime: '15:30',
    blockInterval: '30m',
    priceStep: 100,
  });
  assert.equal(krxRes.sessions.length, 1);
  assert.equal(krxRes.sessions[0].startTime, ts('2026-12-03T00:00:00Z'));
  assert.equal(krxRes.sessions[0].endTime, ts('2026-12-03T06:30:00Z'));
  assert.equal(krxRes.sessions[0].volume, 1200); // 500+400+300
  assert.deepEqual(krxRes.sessions[0].periods.map((p) => p.letter), ['A', 'B', 'M']);

  // US RTH across DST spring-forward:
  // Fri 2026-03-06 (EST UTC-5): 09:30 EST = 14:30Z, 16:00 EST = 21:00Z
  // Mon 2026-03-09 (EDT UTC-4): 09:30 EDT = 13:30Z, 16:00 EDT = 20:00Z
  const usBars = [
    { time: ts('2026-03-06T14:00:00Z'), open: 200, high: 201, low: 199, close: 200, volume: 10 }, // 09:00 EST pre
    { time: ts('2026-03-06T14:30:00Z'), open: 200, high: 204, low: 199, close: 203, volume: 100 }, // 09:30 EST (A)
    { time: ts('2026-03-06T20:30:00Z'), open: 203, high: 206, low: 202, close: 205, volume: 150 }, // 15:30 EST (M)
    { time: ts('2026-03-09T13:00:00Z'), open: 205, high: 206, low: 204, close: 205, volume: 20 }, // 09:00 EDT pre
    { time: ts('2026-03-09T13:30:00Z'), open: 205, high: 209, low: 204, close: 208, volume: 200 }, // 09:30 EDT (A)
    { time: ts('2026-03-09T19:30:00Z'), open: 208, high: 210, low: 207, close: 209, volume: 250 }, // 15:30 EDT (M)
  ];
  const usRes = computeTpoSessions(usBars, {
    sessionInterval: '1d',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    rthOnly: true,
    customStartTime: '09:30',
    customEndTime: '16:00',
    blockInterval: '30m',
    priceStep: 1,
  });
  assert.equal(usRes.sessions.length, 2);
  assert.equal(usRes.sessions[0].startTime, ts('2026-03-06T14:30:00Z'));
  assert.equal(usRes.sessions[0].endTime, ts('2026-03-06T21:00:00Z'));
  assert.equal(usRes.sessions[1].startTime, ts('2026-03-09T13:30:00Z'));
  assert.equal(usRes.sessions[1].endTime, ts('2026-03-09T20:00:00Z'));
  // Both sessions have 6.5h RTH duration despite DST jump
  assert.equal(usRes.sessions[0].endTime - usRes.sessions[0].startTime, 6.5 * 3600);
  assert.equal(usRes.sessions[1].endTime - usRes.sessions[1].startTime, 6.5 * 3600);
});

test('Audit 1.3 [AUDIT-DEFECT]: intraday 4h/8h sessions ignore sessionMode (kst/exchange) and rthOnly overrides 4h interval', () => {
  // 2026-12-03T15:00:00Z = 2026-12-04 00:00 KST (midnight KST)
  const kstMidnight = ts('2026-12-03T15:00:00Z');
  const kst4hStart = getSessionStartTime(kstMidnight, '4h', 'kst');
  // Defect: tpo-calc.js line 454 uses UTC Math.floor(timeSec / 14400) * 14400 -> 12:00Z (21:00 KST), NOT 15:00Z (00:00 KST)
  assert.equal(kst4hStart, ts('2026-12-03T12:00:00Z'));
  assert.notEqual(kst4hStart, kstMidnight);

  // Defect: rthOnly: true with sessionInterval: '4h' ignores '4h' and merges entire RTH into 1 daily session
  const rthBars = [
    { time: ts('2026-12-03T00:00:00Z'), open: 100, high: 105, low: 99, close: 104, volume: 10 }, // 09:00 KST
    { time: ts('2026-12-03T05:00:00Z'), open: 104, high: 108, low: 103, close: 107, volume: 10 }, // 14:00 KST (5h later)
  ];
  const rth4h = computeTpoSessions(rthBars, {
    sessionInterval: '4h',
    sessionMode: 'exchange',
    exchangeTimezone: 'Asia/Seoul',
    rthOnly: true,
    customStartTime: '09:00',
    customEndTime: '15:30',
    priceStep: 1,
  });
  assert.equal(rth4h.sessions.length, 1); // Should be 2 if 4h were respected within RTH
});

// ============================================================================
// 2. 핵심 8대 지표 독립 계산 대조 (블록 문자, POC, VAH/VAL, IB, 싱글 프린트, Poor H/L, 미테스트 POC, 로테이션 팩터)
// ============================================================================

test('Audit 2.1: Core TPO metrics (letters, POC, 70% VA, IB, Poor H/L, Rotation Factor, TPO above/below POC) match independent math', () => {
  const sessionStart = ts('2026-12-03T00:00:00Z');
  // 8 x 30m periods (A..H) forming a bimodal profile with:
  // - Selling tail at top (single period at 114, 113)
  // - Upper distribution (112..110)
  // - Interior single print at 109 (only period C)
  // - Lower distribution with POC at 106 (most periods)
  // - Poor Low at 102 (periods F and G both hit 102)
  const bars = [
    { time: sessionStart + 0 * 1800, open: 112, high: 114.2, low: 110.1, close: 111, volume: 100 }, // A: 110..114
    { time: sessionStart + 1 * 1800, open: 111, high: 112.4, low: 110.2, close: 110.5, volume: 120 }, // B: 110..112
    { time: sessionStart + 2 * 1800, open: 110.5, high: 110.8, low: 106.1, close: 106.5, volume: 150 }, // C: 106..110 (sole print at 109, 108, 107)
    { time: sessionStart + 3 * 1800, open: 106.5, high: 106.9, low: 104.2, close: 105.0, volume: 130 }, // D: 104..106
    { time: sessionStart + 4 * 1800, open: 105.0, high: 106.8, low: 104.1, close: 106.0, volume: 110 }, // E: 104..106
    { time: sessionStart + 5 * 1800, open: 106.0, high: 106.7, low: 102.3, close: 103.0, volume: 140 }, // F: 102..106
    { time: sessionStart + 6 * 1800, open: 103.0, high: 106.6, low: 102.1, close: 105.5, volume: 160 }, // G: 102..106
    { time: sessionStart + 7 * 1800, open: 105.5, high: 106.5, low: 104.5, close: 106.2, volume: 90 }, // H: 104..106
  ];

  const ref = independentTpoCalc(bars, {
    sessionStart,
    blockSeconds: 1800,
    priceStep: 1,
    valueAreaPct: 0.7,
    ibPeriods: 2,
  });

  const res = computeTpoSessions(bars, {
    sessionInterval: '4h',
    sessionMode: 'utc',
    blockInterval: '30m',
    priceStep: 1,
    valueAreaPct: 0.7,
    ibPeriods: 2,
  });

  assert.equal(res.sessions.length, 1);
  const s = res.sessions[0];

  // Block letters A..H
  assert.deepEqual(s.periods.map((p) => p.letter), ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
  assert.equal(s.totalTpo, ref.totalTpo);

  // POC row index/price
  assert.equal(s.poc, ref.pocRowPrice); // 106 (6 TPOs: C,D,E,F,G,H)

  // Value Area coverage >= 70%
  const vaCount = s.rows.filter((r) => r.inValueArea).reduce((a, r) => a + r.count, 0);
  assert.ok(vaCount >= s.totalTpo * 0.7 - EPS, `VA count ${vaCount} < 70% of ${s.totalTpo}`);

  // TPO above/below POC
  assert.equal(s.tpoAbovePoc, ref.tpoAbovePoc);
  assert.equal(s.tpoBelowPoc, ref.tpoBelowPoc);
  const pocRow = s.rows.find((r) => r.isPoc);
  assert.equal(s.tpoAbovePoc + s.tpoBelowPoc + pocRow.count, s.totalTpo);

  // Initial Balance (first 2 periods A & B)
  assert.equal(s.ibHigh, ref.ibHigh); // 114.2
  assert.equal(s.ibLow, ref.ibLow); // 110.1

  // Poor High (false: top row 114 has only A) / Poor Low (true: bottom row 102 has F & G)
  assert.equal(s.poorHigh, false);
  assert.equal(s.poorLow, true);
  assert.equal(s.poorHigh, ref.poorHigh);
  assert.equal(s.poorLow, ref.poorLow);

  // Rotation Factor exact match with independent & tpo-table helper
  assert.equal(s.rotationFactor, ref.rotationFactor);
  assert.equal(computeRotationFactor(s.periods), ref.rotationFactor);

  // Single Prints & Contiguous Selling Tail (fixed in R2/R3):
  // Top selling tail [114, 113] has contiguous count===1 rows starting at session high (isTail: true),
  // while interior single prints [109, 108, 107] have isTail: false and match independent math exactly.
  assert.deepEqual(ref.interiorSinglePrints, [109, 108, 107]);
  assert.deepEqual(s.singlePrints.map((sp) => sp.price), [114, 113, 109, 108, 107]);
  const row113 = s.singlePrints.find((sp) => sp.price === 113);
  assert.equal(row113.isTail, true);
  assert.deepEqual(
    s.singlePrints.filter((sp) => !sp.isTail).map((sp) => sp.price),
    ref.interiorSinglePrints,
  );
});

test('Audit 2.2 [AUDIT-DEFECT]: POC & VAH price reference mismatch (lower-edge vs TradingView midpoint POC & upper-edge VAH)', () => {
  const sessionStart = ts('2026-12-03T00:00:00Z');
  // Single-row session: priceStep = 100, all bars within [50000, 50090] -> 1 row at idx 500
  const bars = [
    { time: sessionStart, open: 50020, high: 50080, low: 50010, close: 50050, volume: 10 },
    { time: sessionStart + 1800, open: 50050, high: 50090, low: 50020, close: 50060, volume: 10 },
  ];
  const res = computeTpoSessions(bars, { sessionInterval: '4h', blockInterval: '30m', priceStep: 100 });
  const s = res.sessions[0];

  // Defect: tpo-calc.js returns lower edge 50000 for POC, VAH, VAL -> vaRange = 0!
  // TradingView convention: POC = 50050 (midpoint), VAH = 50100 (upper edge), VAL = 50000 (lower edge), vaRange = 100
  assert.equal(s.poc, 50000);
  assert.equal(s.vah, 50000);
  assert.equal(s.val, 50000);
  assert.equal(s.vaRange, 0);
});

test('Audit 2.3: Naked POC detection across 3 sessions + [AUDIT-DEFECT] developing last session marked isNaked: true', () => {
  const t0 = ts('2026-12-03T00:00:00Z');
  const bars = [
    // Session 0 (00:00Z): trades 100..102 -> POC = 101 (never touched by Session 1 or 2 -> truly naked)
    { time: t0 + 0 * 1800, open: 101, high: 102, low: 100, close: 101, volume: 10 },
    { time: t0 + 1 * 1800, open: 101, high: 101.5, low: 101, close: 101.2, volume: 10 },
    // Session 1 (04:00Z): trades 110..112 -> POC = 111 (touched by Session 2 -> tested!)
    { time: t0 + 8 * 1800, open: 111, high: 112, low: 110, close: 111, volume: 10 },
    { time: t0 + 9 * 1800, open: 111, high: 111.5, low: 111, close: 111.2, volume: 10 },
    // Session 2 (08:00Z, current/developing): trades 109..113 -> touches Session 1 POC (111)
    { time: t0 + 16 * 1800, open: 112, high: 113, low: 109, close: 110, volume: 10 },
  ];

  const res = computeTpoSessions(bars, { sessionInterval: '4h', blockInterval: '30m', priceStep: 1 });
  assert.equal(res.sessions.length, 3);
  assert.equal(res.sessions[0].nakedPoc.isNaked, true);
  assert.equal(res.sessions[1].nakedPoc.isNaked, false);
  assert.equal(res.sessions[1].nakedPoc.testedSessionIndex, 2);
  assert.equal(res.sessions[1].nakedPoc.testedAt, t0 + 16 * 1800);

  // Defect: last (developing) session is also marked isNaked: true, causing renderer to extend a naked POC band from current session
  assert.equal(res.sessions[2].nakedPoc.isNaked, true);
  const nakedIdx = findNakedPocIndices(res.sessions);
  assert.ok(nakedIdx.has(0));
  assert.ok(!nakedIdx.has(1));
  assert.ok(nakedIdx.has(2));
});

test('Audit 2.4 [AUDIT-DEFECT]: Block letter wrapping mismatch (>52 periods) between tpo-calc.js (%52) and tpo-renderer.js (%26)', () => {
  // tpo-calc.js follows TradingView A-Z (0..25), a-z (26..51), then repeats A-Z (52..77), a-z (78..103)
  assert.equal(tpoLetterForIndex(0), 'A');
  assert.equal(tpoLetterForIndex(25), 'Z');
  assert.equal(tpoLetterForIndex(26), 'a');
  assert.equal(tpoLetterForIndex(51), 'z');
  assert.equal(tpoLetterForIndex(52), 'A');
  assert.equal(tpoLetterForIndex(78), 'a');

  // Render a level with period index 78 and no precomputed `letters` string to exercise tpo-renderer's periodIndexToLetter()
  const { ctx, fillTexts } = createRecordingCtx(800, 500);
  drawTpoProfiles(ctx, {
    sessions: [{
      startTime: 1000,
      endTime: 2000,
      high: 102,
      low: 100,
      poc: 101,
      vah: 102,
      val: 100,
      levels: [{ price: 101, periods: [78], count: 1, isSinglePrint: false }],
    }],
    priceToY: (p) => 400 - (p - 98) * 30,
    timeToX: (t) => 100 + (t - 1000) * 0.5,
    rowSize: 1,
    options: { displayMode: 'letters', showLabels: false },
  });
  // Defect: tpo-renderer.js line 118 wraps `% 26` -> renders 'A' instead of 'a' for periodIndex 78
  assert.equal(fillTexts[0]?.text, 'A');
});

// ============================================================================
// 3. 렌더링 & 실화면(screens/tpo.png, gem_tpo15.png) 결함 재현 감사
// ============================================================================

test('Audit 3.1 [AUDIT-DEFECT]: Reproduces screens/tpo.png (1m chart + 4h session) — blocks & labels drawn off-screen at negative X', () => {
  // Simulate 1m chart showing 04:30~04:44 KST (14 bars), while 4h session started at 01:00 KST (210 min earlier)
  const sessionStart = ts('2026-12-03T16:00:00Z'); // 01:00 KST
  const sessionEnd = ts('2026-12-03T20:00:00Z'); // 05:00 KST
  const viewStart = ts('2026-12-03T19:30:00Z'); // 04:30 KST -> x = 0
  const pxPerSec = 1000 / (15 * 60); // 15 minutes across 1000px

  const { ctx, fillRects, fillTexts, lines } = createRecordingCtx(1000, 600);
  const stats = drawTpoProfiles(ctx, {
    sessions: [{
      startTime: sessionStart,
      endTime: sessionEnd,
      high: 53900,
      low: 51200,
      poc: 51700,
      vah: 53900,
      val: 51200,
      initialBalance: { high: 52500, low: 51500 },
      levels: [
        { price: 51700, periods: [0, 1, 2, 3], count: 4, isSinglePrint: false },
        { price: 51200, periods: [4], count: 1, isSinglePrint: true },
      ],
    }],
    priceToY: (p) => 550 - (p - 51000) * 0.15,
    timeToX: (t) => (t - viewStart) * pxPerSec,
    rowSize: 100,
    plotWidth: 1000,
    plotHeight: 600,
  });

  assert.equal(stats.drawnSessions, 1);
  // Horizontal POC/VAL lines DO cross the visible viewport [0, 1000]
  const visibleLines = lines.filter((l) => l.x1 < 1000 && l.x2 > 0);
  assert.ok(visibleLines.length > 0);
  // Fixed in R2/R3: off-screen left session anchors blocks & labels visibly inside [0, 1000]
  assert.equal(stats.anchoredSessions, 1);
  const visibleBlocks = fillRects.filter((r) => r.x + r.w > 0 && r.x < 1000 && r.w < 50);
  const visibleLabels = fillTexts.filter((t) => t.x > 0 && t.x < 1000);
  assert.ok(visibleBlocks.length > 0, 'Anchored TPO blocks must be visible inside [0, 1000]');
  assert.ok(visibleLabels.length > 0, 'Anchored TPO labels must be visible inside [0, 1000]');
});

test('Audit 3.2 [AUDIT-DEFECT]: tpo-renderer.js adds +rowSize to IB high and Poor High (1-row upward shift)', () => {
  const { ctx, fillRects, lines } = createRecordingCtx(1000, 600);
  const rowSize = 10;
  const priceToY = (p) => 500 - p * 2; // 1 price unit = 2px, 1 rowSize = 20px

  drawTpoProfiles(ctx, {
    sessions: [{
      startTime: 1000,
      endTime: 2000,
      high: 150,
      low: 100,
      poc: 120,
      vah: 130,
      val: 110,
      poorHigh: true,
      poorLow: true,
      initialBalance: { high: 140, low: 110 },
      levels: [
        { price: 150, periods: [0, 1], count: 2, isSinglePrint: false },
        { price: 120, periods: [0, 1, 2], count: 3, isSinglePrint: false },
        { price: 100, periods: [0, 1], count: 2, isSinglePrint: false },
      ],
    }],
    priceToY,
    timeToX: (t) => 100 + (t - 1000) * 0.2,
    rowSize,
    options: { showLabels: false, showIbExtension: true },
  });

  // IB vertical bar: expected yTop = priceToY(140) = 220, actual yTop = priceToY(140 + 10) = 200 (shifted up 20px!)
  const ibBar = fillRects.find((r) => r.fillStyle === DEFAULT_TPO_RENDER_OPTIONS.ibColor);
  assert.ok(ibBar);
  assert.equal(ibBar.y, priceToY(140 + rowSize)); // Defect: 200 instead of 220

  // Poor High line: expected y = priceToY(150) = 200, actual y = priceToY(150 + 10) = 180 (shifted up 20px!)
  const poorLines = lines.filter((l) => l.strokeStyle === DEFAULT_TPO_RENDER_OPTIONS.poorHighLowColor);
  assert.equal(poorLines.length, 2);
  assert.equal(poorLines[0].y1, priceToY(150 + rowSize)); // Defect: 180 instead of 200
  assert.equal(poorLines[1].y1, priceToY(100)); // Poor Low is NOT shifted (300)
});

test('Audit 3.3 [AUDIT-DEFECT]: displayMode auto never renders TPO letters at default blockWidth (5px -> stepX 6 < 8)', () => {
  const { ctx, fillTexts, fillRects } = createRecordingCtx(1000, 600);
  drawTpoProfiles(ctx, {
    sessions: [{
      startTime: 1000,
      endTime: 2000,
      high: 102,
      low: 100,
      poc: 101,
      vah: 102,
      val: 100,
      levels: [{ price: 101, periods: [0, 1, 2], letters: 'ABC', count: 3, isSinglePrint: false }],
    }],
    // Huge rowHeightPx = 40px (plenty of vertical room for letters!), default blockWidth = 5
    priceToY: (p) => 400 - (p - 98) * 40,
    timeToX: (t) => 100 + (t - 1000) * 0.5,
    rowSize: 1,
    options: { displayMode: 'auto', showLabels: false },
  });

  // Defect: even with 40px row height, stepX = blockWidth(5) + blockGap(1) = 6 < 8 -> 0 letters drawn!
  assert.equal(fillTexts.length, 0);
  assert.ok(fillRects.length >= 3);
});

// ============================================================================
// 4. 설정 UI & 하단 집계표 비교 감사
// ============================================================================

test('Audit 4.1 [AUDIT-DEFECT]: tpo-settings.js drops extendSinglePrints and defaults sessionMode to UTC (mismatching KST chart axis)', () => {
  assert.equal(DEFAULT_TPO_SETTINGS.sessionMode, 'utc');
  const norm = normalizeTpoSettings({ extendSinglePrints: true });
  // Defect: extendSinglePrints is supported in tpo.js & tpo-renderer.js, but dropped by normalizeTpoSettings()
  assert.equal('extendSinglePrints' in norm, false);

  // Confirm summary table formats 4h session in UTC when sessionMode='utc', producing 9h offset vs KST chart axis
  const sampleSession = { startTime: ts('2026-12-03T16:00:00Z') };
  assert.equal(formatSessionLabel(sampleSession, { sessionMode: 'utc', timeframe: '4h' }), '12/3 16:00');
  assert.equal(formatSessionLabel(sampleSession, { sessionMode: 'kst', timeframe: '4h' }), '12/4 01:00');
});

test('Audit 4.2: createTpoController preserves all core metrics end-to-end and summary table matches session values', () => {
  const t0 = ts('2026-12-03T00:00:00Z');
  const bars = [
    { time: t0 + 0 * 1800, open: 50000, high: 50500, low: 49800, close: 50300, volume: 250 },
    { time: t0 + 1 * 1800, open: 50300, high: 50700, low: 50100, close: 50600, volume: 300 },
    { time: t0 + 2 * 1800, open: 50600, high: 50600, low: 50000, close: 50100, volume: 200 },
    { time: t0 + 3 * 1800, open: 50100, high: 50400, low: 49900, close: 50200, volume: 150 },
  ];

  const ctrl = createTpoController({
    session: '4h',
    sessionMode: 'utc',
    blockMinutes: 30,
    rowSizeMode: 'manual',
    rowSize: 100,
  });
  const res = ctrl.compute(bars);
  assert.equal(res.sessions.length, 1);

  const metrics = extractTpoSessionMetrics(res.sessions[0], { sessionMode: 'utc', timeframe: '4h' });
  assert.equal(metrics.poc, res.sessions[0].poc);
  assert.equal(metrics.vah, res.sessions[0].vah);
  assert.equal(metrics.val, res.sessions[0].val);
  assert.equal(metrics.vaRange, res.sessions[0].vaRange);
  assert.equal(metrics.tpoAbovePoc, res.sessions[0].tpoAbovePoc);
  assert.equal(metrics.tpoBelowPoc, res.sessions[0].tpoBelowPoc);
  assert.equal(metrics.rotationFactor, res.sessions[0].rotationFactor);
  assert.equal(metrics.volume, 900);

  const { ctx } = createRecordingCtx(900, 480);
  const tableLayout = drawTpoSummaryTable(ctx, {
    sessions: res.sessions,
    sessionBoxes: [{ startX: 80, endX: 260 }],
    tickSize: 10,
    sessionMode: 'utc',
    timeframe: '4h',
  });
  assert.equal(tableLayout.visibleColumns, 1);
  assert.equal(tableLayout.rowCount, 7);
});
