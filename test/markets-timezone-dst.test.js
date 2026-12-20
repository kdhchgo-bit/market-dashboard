import assert from 'node:assert/strict';
import test from 'node:test';
import { candleEnd, candleStart, timeframe, tradingDay } from '../src/markets.js';

const DAY = 86400;
const ts = iso => Date.parse(iso) / 1000;

test('timeframe parses valid intervals, computes seconds, and distinguishes intraday vs daily+', () => {
  const cases = [
    ['1m', { seconds: 60, months: 0, weekly: false }, true],
    ['3m', { seconds: 180, months: 0, weekly: false }, true],
    ['45m', { seconds: 2700, months: 0, weekly: false }, true],
    ['1h', { seconds: 3600, months: 0, weekly: false }, true],
    ['4h', { seconds: 14400, months: 0, weekly: false }, true],
    ['23h', { seconds: 23 * 3600, months: 0, weekly: false }, true],
    ['1440m', { seconds: DAY, months: 0, weekly: false }, false],
    ['24h', { seconds: DAY, months: 0, weekly: false }, false],
    ['D', { seconds: DAY, months: 0, weekly: false }, false],
    ['d', { seconds: DAY, months: 0, weekly: false }, false],
    ['1D', { seconds: DAY, months: 0, weekly: false }, false],
    ['5D', { seconds: 5 * DAY, months: 0, weekly: false }, false],
    ['366D', { seconds: 366 * DAY, months: 0, weekly: false }, false],
    ['W', { seconds: 7 * DAY, months: 0, weekly: true }, false],
    ['w', { seconds: 7 * DAY, months: 0, weekly: true }, false],
    ['2W', { seconds: 14 * DAY, months: 0, weekly: true }, false],
    ['52W', { seconds: 52 * 7 * DAY, months: 0, weekly: true }, false],
    ['M', { seconds: 30 * DAY, months: 1, weekly: false }, false],
    ['3M', { seconds: 90 * DAY, months: 3, weekly: false }, false],
    ['12M', { seconds: 360 * DAY, months: 12, weekly: false }, false],
    ['Q', { seconds: 90 * DAY, months: 3, weekly: false }, false],
    ['4Q', { seconds: 360 * DAY, months: 12, weekly: false }, false],
    ['Y', { seconds: 360 * DAY, months: 12, weekly: false }, false],
    ['1Y', { seconds: 360 * DAY, months: 12, weekly: false }, false],
  ];

  for (const [code, expected, isIntraday] of cases) {
    const frame = timeframe(code);
    assert.deepEqual(frame, expected, code);
    assert.equal(frame.seconds < DAY, isIntraday, `${code} intraday flag`);
  }
});

test('timeframe rejects out-of-range, malformed, and unsupported codes', () => {
  const invalid = [
    '',
    'm',
    'h',
    '0m',
    '01m',
    '0D',
    '-1h',
    '1441m',
    '25h',
    '367D',
    '53W',
    '13M',
    '5Q',
    '2Y',
    '10000m',
    '1s',
    '1y',
    '1q',
    'y',
    'q',
    'abc',
    null,
    undefined,
  ];
  for (const code of invalid) {
    assert.equal(timeframe(code), null, String(code));
  }
});

test('candleStart aligns crypto candles to UTC boundaries across intraday, daily, weekly, and monthly frames', () => {
  const f15m = timeframe('15m');
  const f1h = timeframe('1h');
  const f4h = timeframe('4h');
  const fD = timeframe('D');
  const fW = timeframe('W');
  const fM = timeframe('M');

  assert.equal(candleStart(f15m, ts('2026-03-08T07:37:45Z'), 'crypto'), ts('2026-03-08T07:30:00Z'));
  assert.equal(candleStart(f4h, ts('2026-03-08T07:37:45Z'), 'crypto'), ts('2026-03-08T04:00:00Z'));
  const lastHourStart = candleStart(f1h, ts('2026-03-08T23:59:59Z'), 'crypto');
  assert.equal(lastHourStart, ts('2026-03-08T23:00:00Z'));
  assert.equal(candleEnd(f1h, lastHourStart, 'crypto'), ts('2026-03-09T00:00:00Z'));

  assert.equal(candleStart(fD, ts('2026-03-08T23:59:59Z'), 'crypto'), ts('2026-03-08T00:00:00Z'));
  // 2026-03-08 is Sunday -> Monday anchor is 2026-03-02
  assert.equal(candleStart(fW, ts('2026-03-08T12:00:00Z'), 'crypto'), ts('2026-03-02T00:00:00Z'));
  assert.equal(candleStart(fW, ts('2026-03-09T00:00:00Z'), 'crypto'), ts('2026-03-09T00:00:00Z'));

  const marStart = candleStart(fM, ts('2026-03-31T23:59:59Z'), 'crypto');
  assert.equal(marStart, ts('2026-03-01T00:00:00Z'));
  assert.equal(candleEnd(fM, marStart, 'crypto'), ts('2026-04-01T00:00:00Z'));
});

test('candleStart aligns kr candles to KST 09:00 regular session and KST trading days', () => {
  const f30m = timeframe('30m');
  const f1h = timeframe('1h');
  const f4h = timeframe('4h');
  const fD = timeframe('D');
  const fW = timeframe('W');

  // 09:00 KST = 00:00 UTC
  assert.equal(candleStart(f30m, ts('2026-03-10T00:20:00Z'), 'kr'), ts('2026-03-10T00:00:00Z'));
  assert.equal(candleStart(f1h, ts('2026-03-10T00:45:00Z'), 'kr'), ts('2026-03-10T00:00:00Z'));
  // 13:30 KST (04:30Z) on 4h anchors to 09:00 KST + 4h = 13:00 KST (04:00Z) and clamps at 15:30 KST (06:30Z)
  const kr4hStart = candleStart(f4h, ts('2026-03-10T04:30:00Z'), 'kr');
  assert.equal(kr4hStart, ts('2026-03-10T04:00:00Z'));
  assert.equal(candleEnd(f4h, kr4hStart, 'kr'), ts('2026-03-10T06:30:00Z'));

  // KST daily boundary at 15:00Z (00:00 KST)
  assert.equal(candleStart(fD, ts('2026-03-10T14:59:59Z'), 'kr'), ts('2026-03-10T00:00:00Z'));
  assert.equal(candleStart(fD, ts('2026-03-10T15:00:00Z'), 'kr'), ts('2026-03-11T00:00:00Z'));
  assert.equal(candleStart(fD, ts('2026-03-10T15:00:00Z'), 'kr', true), ts('2026-03-10T00:00:00Z'));

  // Weekly rollover at Monday 00:00 KST (Sunday 15:00Z)
  assert.equal(candleStart(fW, ts('2026-03-08T14:59:59Z'), 'kr'), ts('2026-03-02T00:00:00Z'));
  assert.equal(candleStart(fW, ts('2026-03-08T15:00:00Z'), 'kr'), ts('2026-03-09T00:00:00Z'));
});

test('candleStart aligns us New York EST/EDT candles across 2026 spring-forward (Mar 8) and fall-back (Nov 1) DST transitions', () => {
  const f1h = timeframe('1h');
  const f30m = timeframe('30m');

  // Spring forward: 2nd Sunday of March 2026 is 2026-03-08 (02:00 EST -> 03:00 EDT at 07:00Z)
  // Friday 2026-03-06 (EST, UTC-5): 09:30 EST = 14:30Z, 16:00 EST = 21:00Z
  const friOpen = candleStart(f1h, ts('2026-03-06T14:45:00Z'), 'us');
  assert.equal(friOpen, ts('2026-03-06T14:30:00Z'));
  assert.equal(candleEnd(f1h, friOpen, 'us'), ts('2026-03-06T15:30:00Z'));

  // Exact transition hour on 2026-03-08: 01:59:59 EST (06:59:59Z) -> 03:00:00 EDT (07:00:00Z)
  assert.equal(candleStart(f1h, ts('2026-03-08T06:59:59Z'), 'us'), ts('2026-03-08T06:00:00Z'));
  const postSpringStart = candleStart(f1h, ts('2026-03-08T07:00:00Z'), 'us');
  assert.equal(postSpringStart, ts('2026-03-08T07:00:00Z'));
  assert.equal(candleEnd(f1h, postSpringStart, 'us'), ts('2026-03-08T08:00:00Z'));

  // Monday 2026-03-09 (EDT, UTC-4): 04:00 EDT = 08:00Z, 09:30 EDT = 13:30Z, 16:00 EDT = 20:00Z
  assert.equal(candleStart(f1h, ts('2026-03-09T08:20:00Z'), 'us'), ts('2026-03-09T08:00:00Z'));
  const monSpringOpen = candleStart(f1h, ts('2026-03-09T13:45:00Z'), 'us');
  assert.equal(monSpringOpen, ts('2026-03-09T13:30:00Z'));
  assert.equal(candleEnd(f1h, monSpringOpen, 'us'), ts('2026-03-09T14:30:00Z'));

  // Fall back: 1st Sunday of November 2026 is 2026-11-01 (02:00 EDT -> 01:00 EST at 06:00Z)
  // Friday 2026-10-30 (EDT, UTC-4): 09:30 EDT = 13:30Z
  assert.equal(candleStart(f30m, ts('2026-10-30T13:45:00Z'), 'us'), ts('2026-10-30T13:30:00Z'));

  // Exact transition hour on 2026-11-01: 01:30 EDT (05:30Z) vs 01:30 EST (06:30Z)
  const edtAmbiguous = candleStart(f1h, ts('2026-11-01T05:30:00Z'), 'us');
  assert.equal(edtAmbiguous, ts('2026-11-01T05:00:00Z'));
  assert.equal(candleEnd(f1h, edtAmbiguous, 'us'), ts('2026-11-01T06:00:00Z'));

  const estAmbiguous = candleStart(f1h, ts('2026-11-01T06:30:00Z'), 'us');
  assert.equal(estAmbiguous, ts('2026-11-01T06:00:00Z'));
  assert.equal(candleEnd(f1h, estAmbiguous, 'us'), ts('2026-11-01T07:00:00Z'));

  // Monday 2026-11-02 (EST, UTC-5): 04:00 EST = 09:00Z, 09:30 EST = 14:30Z
  assert.equal(candleStart(f1h, ts('2026-11-02T09:20:00Z'), 'us'), ts('2026-11-02T09:00:00Z'));
  const monFallOpen = candleStart(f1h, ts('2026-11-02T14:45:00Z'), 'us');
  assert.equal(monFallOpen, ts('2026-11-02T14:30:00Z'));
  assert.equal(candleEnd(f1h, monFallOpen, 'us'), ts('2026-11-02T15:30:00Z'));
});

test('tradingDay rolls over accurately at KST and NY EST/EDT midnight boundaries', () => {
  // KST (+09:00): rollover at 15:00:00Z
  assert.equal(tradingDay(ts('2026-03-08T14:59:59Z'), 'kr'), ts('2026-03-08T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-03-08T15:00:00Z'), 'kr'), ts('2026-03-09T00:00:00Z'));

  // NY EST (-05:00): rollover at 05:00:00Z
  assert.equal(tradingDay(ts('2026-03-07T04:59:59Z'), 'us'), ts('2026-03-06T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-03-07T05:00:00Z'), 'us'), ts('2026-03-07T00:00:00Z'));

  // NY EDT (-04:00): rollover at 04:00:00Z
  assert.equal(tradingDay(ts('2026-03-09T03:59:59Z'), 'us'), ts('2026-03-08T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-03-09T04:00:00Z'), 'us'), ts('2026-03-09T00:00:00Z'));

  // NY Fall-back day: Nov 1 starts at 04:00Z (EDT) and ends at Nov 2 05:00Z (EST)
  assert.equal(tradingDay(ts('2026-11-01T03:59:59Z'), 'us'), ts('2026-10-31T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-11-01T04:00:00Z'), 'us'), ts('2026-11-01T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-11-02T04:59:59Z'), 'us'), ts('2026-11-01T00:00:00Z'));
  assert.equal(tradingDay(ts('2026-11-02T05:00:00Z'), 'us'), ts('2026-11-02T00:00:00Z'));
});

test('sessions cutoffs clamp extended-hours and regular candles for kr and us (EST/EDT)', () => {
  const f1h = timeframe('1h');

  // KR cutoffs: 08:00 KST (23:00Z prev), 09:00 KST (00:00Z), 15:30 KST (06:30Z), 24:00 KST (15:00Z)
  const krPre = candleStart(f1h, ts('2026-03-09T23:30:00Z'), 'kr'); // 08:30 KST
  assert.equal(krPre, ts('2026-03-09T23:00:00Z'));
  assert.equal(candleEnd(f1h, krPre, 'kr'), ts('2026-03-10T00:00:00Z'));

  const krClose = candleStart(f1h, ts('2026-03-10T06:15:00Z'), 'kr'); // 15:15 KST
  assert.equal(krClose, ts('2026-03-10T06:00:00Z'));
  assert.equal(candleEnd(f1h, krClose, 'kr'), ts('2026-03-10T06:30:00Z'));

  const krAfterStart = candleStart(f1h, ts('2026-03-10T06:30:00Z'), 'kr'); // 15:30 KST
  assert.equal(krAfterStart, ts('2026-03-10T06:30:00Z'));
  assert.equal(candleEnd(f1h, krAfterStart, 'kr'), ts('2026-03-10T07:30:00Z'));

  const krDayEnd = candleStart(f1h, ts('2026-03-10T14:45:00Z'), 'kr'); // 23:45 KST -> 23:30..24:00 KST
  assert.equal(krDayEnd, ts('2026-03-10T14:30:00Z'));
  assert.equal(candleEnd(f1h, krDayEnd, 'kr'), ts('2026-03-10T15:00:00Z'));

  // US EDT cutoffs (2026-03-09): 04:00 (08:00Z), 09:30 (13:30Z), 16:00 (20:00Z), 24:00 (next 04:00Z)
  const usEdtPreEnd = candleStart(f1h, ts('2026-03-09T13:15:00Z'), 'us'); // 09:15 EDT -> 09:00..09:30 EDT
  assert.equal(usEdtPreEnd, ts('2026-03-09T13:00:00Z'));
  assert.equal(candleEnd(f1h, usEdtPreEnd, 'us'), ts('2026-03-09T13:30:00Z'));

  const usEdtRegEnd = candleStart(f1h, ts('2026-03-09T19:45:00Z'), 'us'); // 15:45 EDT -> 15:30..16:00 EDT
  assert.equal(usEdtRegEnd, ts('2026-03-09T19:30:00Z'));
  assert.equal(candleEnd(f1h, usEdtRegEnd, 'us'), ts('2026-03-09T20:00:00Z'));

  const usEdtAfter = candleStart(f1h, ts('2026-03-09T20:00:00Z'), 'us'); // 16:00 EDT -> 16:00..17:00 EDT
  assert.equal(usEdtAfter, ts('2026-03-09T20:00:00Z'));
  assert.equal(candleEnd(f1h, usEdtAfter, 'us'), ts('2026-03-09T21:00:00Z'));

  const usEdtDayEnd = candleStart(f1h, ts('2026-03-10T03:45:00Z'), 'us'); // 23:45 EDT -> 23:00..24:00 EDT
  assert.equal(usEdtDayEnd, ts('2026-03-10T03:00:00Z'));
  assert.equal(candleEnd(f1h, usEdtDayEnd, 'us'), ts('2026-03-10T04:00:00Z'));

  // US EST cutoffs (2026-11-02): 04:00 (09:00Z), 09:30 (14:30Z), 16:00 (21:00Z), 24:00 (next 05:00Z)
  const usEstPreEnd = candleStart(f1h, ts('2026-11-02T14:15:00Z'), 'us'); // 09:15 EST -> 09:00..09:30 EST
  assert.equal(usEstPreEnd, ts('2026-11-02T14:00:00Z'));
  assert.equal(candleEnd(f1h, usEstPreEnd, 'us'), ts('2026-11-02T14:30:00Z'));

  const usEstRegEnd = candleStart(f1h, ts('2026-11-02T20:45:00Z'), 'us'); // 15:45 EST -> 15:30..16:00 EST
  assert.equal(usEstRegEnd, ts('2026-11-02T20:30:00Z'));
  assert.equal(candleEnd(f1h, usEstRegEnd, 'us'), ts('2026-11-02T21:00:00Z'));

  const usEstDayEnd = candleStart(f1h, ts('2026-11-03T04:45:00Z'), 'us'); // 23:45 EST -> 23:00..24:00 EST
  assert.equal(usEstDayEnd, ts('2026-11-03T04:00:00Z'));
  assert.equal(candleEnd(f1h, usEstDayEnd, 'us'), ts('2026-11-03T05:00:00Z'));
});
