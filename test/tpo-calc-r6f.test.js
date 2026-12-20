import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SESSION_INTERVALS,
  getZonedParts,
  getSessionStartTime,
  computeTpoSessions,
} from '../src/tpo-calc.js';

const ts = (iso) => Math.floor(Date.parse(iso) / 1000);

test('1. SESSION_INTERVALS includes 1m and custom; getZonedParts handles UTC, KST, and NY DST', () => {
  assert.ok(SESSION_INTERVALS['1m'] > 0);
  assert.ok(SESSION_INTERVALS.custom > 0);

  // UTC fast-path
  const utcP = getZonedParts(ts('2026-03-08T12:34:56Z'), 'UTC');
  assert.deepEqual(utcP, {
    year: 2026,
    month: 3,
    day: 8,
    hour: 12,
    minute: 34,
    second: 56,
    weekday: 0,
  });

  // Asia/Seoul fast-path (UTC+9)
  const kstP = getZonedParts(ts('2026-02-28T15:00:00Z'), 'Asia/Seoul');
  assert.deepEqual(kstP, {
    year: 2026,
    month: 3,
    day: 1,
    hour: 0,
    minute: 0,
    second: 0,
    weekday: 0,
  });

  // America/New_York DST transition (2026-03-08 02:00 EST -> 03:00 EDT)
  // 06:59Z = 01:59 EST (UTC-5)
  const beforeDst = getZonedParts(ts('2026-03-08T06:59:00Z'), 'America/New_York');
  assert.equal(beforeDst.hour, 1);
  assert.equal(beforeDst.minute, 59);
  // 07:00Z = 03:00 EDT (UTC-4)
  const afterDst = getZonedParts(ts('2026-03-08T07:00:00Z'), 'America/New_York');
  assert.equal(afterDst.hour, 3);
  assert.equal(afterDst.minute, 0);
});

test('2. 1m monthly boundary & exchange timezone 1d/1w boundaries', () => {
  // UTC monthly
  assert.equal(
    getSessionStartTime(ts('2026-03-15T12:00:00Z'), '1m', 'utc'),
    ts('2026-03-01T00:00:00Z'),
  );

  // KST monthly: 2026-02-28T15:00:00Z is 2026-03-01 00:00 KST
  assert.equal(
    getSessionStartTime(ts('2026-02-28T15:00:00Z'), '1m', 'kst'),
    ts('2026-02-28T15:00:00Z'),
  );
  assert.equal(
    getSessionStartTime(ts('2026-02-28T14:59:59Z'), '1m', 'kst'),
    ts('2026-01-31T15:00:00Z'),
  );

  // NY exchange monthly (EST = UTC-5 in Feb/early Mar)
  assert.equal(
    getSessionStartTime(ts('2026-03-01T04:59:59Z'), '1m', 'exchange', { exchangeTimezone: 'America/New_York' }),
    ts('2026-02-01T05:00:00Z'),
  );
  assert.equal(
    getSessionStartTime(ts('2026-03-01T05:00:00Z'), '1m', 'exchange', { exchangeTimezone: 'America/New_York' }),
    ts('2026-03-01T05:00:00Z'),
  );

  // NY exchange 1d across DST (2026-03-09 is EDT = UTC-4, midnight NY = 04:00Z)
  assert.equal(
    getSessionStartTime(ts('2026-03-09T14:00:00Z'), '1d', 'exchange', { exchangeTimezone: 'America/New_York' }),
    ts('2026-03-09T04:00:00Z'),
  );

  // NY exchange 1w (2026-03-11 Wed -> Monday 2026-03-09 00:00 EDT = 04:00Z)
  assert.equal(
    getSessionStartTime(ts('2026-03-11T14:00:00Z'), '1w', 'exchange', { exchangeTimezone: 'America/New_York' }),
    ts('2026-03-09T04:00:00Z'),
  );

  // computeTpoSessions with 1m computes exact month endTime
  const res = computeTpoSessions(
    [
      { time: ts('2026-02-10T10:00:00Z'), open: 100, high: 105, low: 95, close: 102, volume: 10 },
      { time: ts('2026-03-10T10:00:00Z'), open: 102, high: 108, low: 98, close: 106, volume: 20 },
    ],
    { sessionInterval: '1m', sessionMode: 'utc', priceStep: 1 },
  );
  assert.equal(res.sessions.length, 2);
  assert.equal(res.sessions[0].startTime, ts('2026-02-01T00:00:00Z'));
  assert.equal(res.sessions[0].endTime, ts('2026-03-01T00:00:00Z'));
  assert.equal(res.sessions[1].startTime, ts('2026-03-01T00:00:00Z'));
  assert.equal(res.sessions[1].endTime, ts('2026-04-01T00:00:00Z'));
});

test('3. rthOnly and custom window filtering in exchange timezone (intraday and overnight)', () => {
  // 2026-03-10 in NY (EDT = UTC-4): 09:30 EDT = 13:30Z, 16:00 EDT = 20:00Z
  const nyBars = [
    { time: ts('2026-03-10T13:00:00Z'), open: 500, high: 502, low: 499, close: 501, volume: 100 }, // 09:00 EDT (excluded)
    { time: ts('2026-03-10T13:30:00Z'), open: 501, high: 505, low: 500, close: 504, volume: 200 }, // 09:30 EDT (included)
    { time: ts('2026-03-10T14:00:00Z'), open: 504, high: 508, low: 503, close: 507, volume: 300 }, // 10:00 EDT (included)
    { time: ts('2026-03-10T20:00:00Z'), open: 507, high: 510, low: 506, close: 509, volume: 400 }, // 16:00 EDT (excluded, half-open)
  ];

  const rthRes = computeTpoSessions(nyBars, {
    sessionInterval: '1d',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    rthOnly: true,
    customStartTime: '09:30',
    customEndTime: '16:00',
    priceStep: 1,
  });

  assert.equal(rthRes.sessions.length, 1);
  assert.equal(rthRes.sessions[0].startTime, ts('2026-03-10T13:30:00Z'));
  assert.equal(rthRes.sessions[0].endTime, ts('2026-03-10T20:00:00Z'));
  assert.equal(rthRes.sessions[0].periods[0].letter, 'A');
  assert.equal(rthRes.sessions[0].volume, 500);

  // Overnight custom window: 18:00 - 08:00 UTC
  const overnightBars = [
    { time: ts('2026-03-10T17:30:00Z'), open: 100, high: 101, low: 99, close: 100, volume: 10 }, // excluded
    { time: ts('2026-03-10T18:00:00Z'), open: 100, high: 104, low: 99, close: 103, volume: 50 }, // Day 1 session
    { time: ts('2026-03-11T02:00:00Z'), open: 103, high: 106, low: 102, close: 105, volume: 60 }, // Day 1 session (after midnight)
    { time: ts('2026-03-11T08:00:00Z'), open: 105, high: 107, low: 104, close: 106, volume: 20 }, // excluded (end)
    { time: ts('2026-03-11T19:00:00Z'), open: 106, high: 109, low: 105, close: 108, volume: 70 }, // Day 2 session
  ];

  const customRes = computeTpoSessions(overnightBars, {
    sessionInterval: 'custom',
    sessionMode: 'utc',
    customStartTime: '18:00',
    customEndTime: '08:00',
    priceStep: 1,
  });

  assert.equal(customRes.sessions.length, 2);
  assert.equal(customRes.sessions[0].startTime, ts('2026-03-10T18:00:00Z'));
  assert.equal(customRes.sessions[0].endTime, ts('2026-03-11T08:00:00Z'));
  assert.equal(customRes.sessions[0].volume, 110);
  assert.equal(customRes.sessions[1].startTime, ts('2026-03-11T18:00:00Z'));
  assert.equal(customRes.sessions[1].endTime, ts('2026-03-12T08:00:00Z'));
  assert.equal(customRes.sessions[1].volume, 70);
});

test('4. rowSizeMode: ticks, rows, manual, and auto', () => {
  const bars = [
    { time: ts('2026-01-12T00:00:00Z'), open: 100, high: 200, low: 100, close: 150, volume: 10 },
    { time: ts('2026-01-12T00:30:00Z'), open: 150, high: 180, low: 120, close: 160, volume: 20 },
  ];

  const ticksRes = computeTpoSessions(bars, {
    rowSizeMode: 'ticks',
    tickSize: 0.25,
    rowTicks: 8,
  });
  assert.equal(ticksRes.priceStep, 2);

  const rowsRes = computeTpoSessions(bars, {
    rowSizeMode: 'rows',
    rowCount: 25,
  });
  assert.equal(rowsRes.priceStep, 4);

  const rowsSnappedRes = computeTpoSessions(bars, {
    rowSizeMode: 'rows',
    rowCount: 30, // 100 / 30 = 3.333... -> snaps to nearest multiple of 1.5 = 3
    tickSize: 1.5,
  });
  assert.equal(rowsSnappedRes.priceStep, 3);

  const manualRes = computeTpoSessions(bars, {
    rowSizeMode: 'manual',
    priceStep: 5,
  });
  assert.equal(manualRes.priceStep, 5);
});

test('5. valueAreaPct normalization (0.01..0.99 and 1..99), ibPeriods, and session volume', () => {
  const start = ts('2026-01-12T00:00:00Z');
  const bars = [
    { time: start + 0 * 1800, open: 100, high: 104, low: 100, close: 103, volume: 120 }, // period 0 (0-30m)
    { time: start + 1 * 1800, open: 103, high: 107, low: 101, close: 106, volume: 230 }, // period 1 (30-60m)
    { time: start + 2 * 1800, open: 106, high: 112, low: 102, close: 110, volume: 350 }, // period 2 (60-90m)
    { time: start + 3 * 1800, open: 110, high: 111, low: 98, close: 99, volume: 400 },   // period 3 (90-120m)
  ];

  const resDecimal = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
    valueAreaPct: 0.7,
    ibPeriods: 2,
  });
  const resPercent = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
    valueAreaPct: 70,
    ibPeriods: 2,
  });

  assert.equal(resDecimal.sessions[0].vah, resPercent.sessions[0].vah);
  assert.equal(resDecimal.sessions[0].val, resPercent.sessions[0].val);
  assert.equal(resDecimal.sessions[0].volume, 1100);
  assert.equal(resDecimal.sessions[0].ibHigh, 107);
  assert.equal(resDecimal.sessions[0].ibLow, 100);

  // ibPeriods: 1 -> only first 30m block (high 104, low 100)
  const resIb1 = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
    ibPeriods: 1,
  });
  assert.equal(resIb1.sessions[0].ibHigh, 104);
  assert.equal(resIb1.sessions[0].ibLow, 100);

  // ibPeriods: 3 -> first 90m (high 112, low 100)
  const resIb3 = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
    ibPeriods: 3,
  });
  assert.equal(resIb3.sessions[0].ibHigh, 112);
  assert.equal(resIb3.sessions[0].ibLow, 100);

  // Wider valueAreaPct (90 vs 50)
  const resVa50 = computeTpoSessions(bars, { priceStep: 1, valueAreaPct: 50 });
  const resVa90 = computeTpoSessions(bars, { priceStep: 1, valueAreaPct: 90 });
  assert.ok(resVa90.sessions[0].vaRange >= resVa50.sessions[0].vaRange);
});
