import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getSessionStartTime,
  computeTpoSessions,
} from '../src/tpo-calc.js';

// 2026-01-12 00:00:00 UTC (Monday)
const MON_00_UTC = Date.UTC(2026, 0, 12, 0, 0, 0) / 1000;
const SUN_00_UTC = Date.UTC(2026, 0, 11, 0, 0, 0) / 1000;

test('1. 세션 분할 경계: 4시간(기본)·1일(UTC/KST)·1주', () => {
  // 1-1) 4시간(기본) 경계: 00:00~03:59:59 -> 00:00, 04:00:00 -> 04:00
  assert.equal(getSessionStartTime(MON_00_UTC), MON_00_UTC);
  assert.equal(getSessionStartTime(MON_00_UTC + 4 * 3600 - 1), MON_00_UTC);
  assert.equal(getSessionStartTime(MON_00_UTC + 4 * 3600), MON_00_UTC + 14400);

  const defaultResult = computeTpoSessions(
    [
      { time: MON_00_UTC + 3 * 3600 + 3599, open: 100, high: 102, low: 100, close: 101 },
      { time: MON_00_UTC + 4 * 3600, open: 101, high: 103, low: 101, close: 102 },
    ],
    { priceStep: 1 },
  );
  assert.equal(defaultResult.sessionInterval, '4h');
  assert.equal(defaultResult.sessions.length, 2);
  assert.equal(defaultResult.sessions[0].startTime, MON_00_UTC);
  assert.equal(defaultResult.sessions[0].endTime, MON_00_UTC + 14400);
  assert.equal(defaultResult.sessions[1].startTime, MON_00_UTC + 14400);
  assert.equal(defaultResult.sessions[1].endTime, MON_00_UTC + 28800);

  // 1-2) 1일 UTC 경계: 23:59:59 vs 00:00:00
  const jan12_235959 = Date.UTC(2026, 0, 12, 23, 59, 59) / 1000;
  const jan13_000000 = Date.UTC(2026, 0, 13, 0, 0, 0) / 1000;
  assert.equal(getSessionStartTime(jan12_235959, '1d', 'utc'), MON_00_UTC);
  assert.equal(getSessionStartTime(jan13_000000, '1d', 'utc'), jan13_000000);

  // 1-3) 1일 KST 경계: KST 00:00 = UTC 전날 15:00
  const jan12_145959 = Date.UTC(2026, 0, 12, 14, 59, 59) / 1000; // KST 2026-01-12 23:59:59
  const jan12_150000 = Date.UTC(2026, 0, 12, 15, 0, 0) / 1000; // KST 2026-01-13 00:00:00
  const jan11_150000 = Date.UTC(2026, 0, 11, 15, 0, 0) / 1000; // KST 2026-01-12 00:00:00
  assert.equal(getSessionStartTime(jan12_145959, '1d', 'kst'), jan11_150000);
  assert.equal(getSessionStartTime(jan12_150000, '1d', 'kst'), jan12_150000);

  const kstBoundaryBars = [
    { time: jan12_145959, open: 100, high: 101, low: 100, close: 101 },
    { time: jan12_150000, open: 101, high: 102, low: 101, close: 102 },
  ];
  const utcDay = computeTpoSessions(kstBoundaryBars, { sessionInterval: '1d', sessionMode: 'utc', priceStep: 1 });
  const kstDay = computeTpoSessions(kstBoundaryBars, { sessionInterval: '1d', sessionMode: 'kst', priceStep: 1 });
  assert.equal(utcDay.sessions.length, 1);
  assert.equal(kstDay.sessions.length, 2);
  assert.equal(kstDay.sessions[0].startTime, jan11_150000);
  assert.equal(kstDay.sessions[1].startTime, jan12_150000);

  // 1-4) 1주 경계: UTC(월요일 00:00 UTC) / KST(일요일 15:00 UTC = 월요일 00:00 KST)
  const prevMonUtc = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;
  const prevSun15Utc = Date.UTC(2026, 0, 4, 15, 0, 0) / 1000;
  const sun235959Utc = Date.UTC(2026, 0, 11, 23, 59, 59) / 1000;
  const sun145959Utc = Date.UTC(2026, 0, 11, 14, 59, 59) / 1000;
  const sun150000Utc = Date.UTC(2026, 0, 11, 15, 0, 0) / 1000;

  assert.equal(new Date(MON_00_UTC * 1000).getUTCDay(), 1); // Monday check
  assert.equal(getSessionStartTime(sun235959Utc, '1w', 'utc'), prevMonUtc);
  assert.equal(getSessionStartTime(MON_00_UTC, '1w', 'utc'), MON_00_UTC);

  assert.equal(getSessionStartTime(sun145959Utc, '1w', 'kst'), prevSun15Utc);
  assert.equal(getSessionStartTime(sun150000Utc, '1w', 'kst'), sun150000Utc);
  assert.equal(SUN_00_UTC + 15 * 3600, sun150000Utc);
});

test('2. POC 동률 시 세션 중심(mid)에 가까운 쪽 선택', () => {
  // High=106, Low=100 -> mid=103
  // 105: count 3 (A,C,D), |105 - 103| = 2
  // 102: count 3 (A,B,C), |102 - 103| = 1  -> POC는 102
  const bars = [
    { time: MON_00_UTC + 0 * 1800, open: 100, high: 106, low: 100, close: 105 }, // A
    { time: MON_00_UTC + 1 * 1800, open: 101, high: 102, low: 101, close: 102 }, // B
    { time: MON_00_UTC + 2 * 1800, open: 102, high: 105, low: 102, close: 104 }, // C
    { time: MON_00_UTC + 3 * 1800, open: 105, high: 105, low: 105, close: 105 }, // D
  ];

  const res = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
  });

  assert.equal(res.sessions.length, 1);
  const s = res.sessions[0];
  assert.equal(s.mid, 103);
  assert.equal(s.poc, 102);

  const row105 = s.rows.find((r) => r.price === 105);
  const row102 = s.rows.find((r) => r.price === 102);
  assert.equal(row105.count, 3);
  assert.equal(row102.count, 3);
  assert.equal(row105.isPoc, false);
  assert.equal(row102.isPoc, true);
});

test('3. VAH / VAL (70% 값영역), VA 레인지, POC 위/아래 TPO 수, 로테이션 팩터 손계산 검증', () => {
  // A(00:00): 100..105
  // B(00:30): 101..104
  // C(01:00): 102..103
  // D(01:30): 102..102
  // Row counts: 105(1), 104(2), 103(3), 102(4, POC), 101(2), 100(1) -> totalTpo = 13
  // 70% target = 13 * 0.7 = 9.1
  // 확장: 102(4) -> +103(3)=7 -> (104:2 vs 101:2, 2-row lookahead 105:1 vs 100:1, mid=102.5 동일거리 -> up 우선 104)=9 -> +101(2)=11 >= 9.1
  // => VAH = 104, VAL = 101, vaRange = 3
  // tpoAbovePoc = 1 + 2 + 3 = 6, tpoBelowPoc = 2 + 1 = 3
  // Rotation factor: A->B (H:-1, L:+1 = 0), B->C (H:-1, L:+1 = 0), C->D (H:-1, L:0 = -1) => -1
  const bars = [
    { time: MON_00_UTC + 0 * 1800, open: 100, high: 105, low: 100, close: 104 },
    { time: MON_00_UTC + 1 * 1800, open: 104, high: 104, low: 101, close: 102 },
    { time: MON_00_UTC + 2 * 1800, open: 102, high: 103, low: 102, close: 103 },
    { time: MON_00_UTC + 3 * 1800, open: 102, high: 102, low: 102, close: 102 },
  ];

  const res = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
    valueAreaPct: 0.7,
  });

  const s = res.sessions[0];
  assert.equal(s.totalTpo, 13);
  assert.equal(s.poc, 102);
  assert.equal(s.vah, 104);
  assert.equal(s.val, 101);
  assert.equal(s.vaRange, 3);
  assert.equal(s.tpoAbovePoc, 6);
  assert.equal(s.tpoBelowPoc, 3);
  assert.equal(s.rotationFactor, -1);

  const vaPrices = s.rows.filter((r) => r.inValueArea).map((r) => r.price);
  assert.deepEqual(vaPrices, [104, 103, 102, 101]);
});

test('4. IB (세션 첫 1시간 고저) 및 세션 미드(mid) 손계산 검증', () => {
  // 첫 1시간 (t < MON_00_UTC + 3600): 00:00 (101..104), 00:30 (100..105) -> ibHigh=105, ibLow=100
  // 정확히 1시간 시점 (01:00 = MON_00_UTC + 3600) 봉(95..110)은 IB 제외, 세션 전체 고저에는 반영
  // 세션 high=110, low=95 -> mid = (110 + 95) / 2 = 102.5
  const bars = [
    { time: MON_00_UTC + 0, open: 102, high: 104, low: 101, close: 103 },
    { time: MON_00_UTC + 1800, open: 103, high: 105, low: 100, close: 102 },
    { time: MON_00_UTC + 3600, open: 102, high: 110, low: 95, close: 108 },
    { time: MON_00_UTC + 5400, open: 108, high: 108, low: 98, close: 101 },
  ];

  const res = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
  });

  const s = res.sessions[0];
  assert.equal(s.ibHigh, 105);
  assert.equal(s.ibLow, 100);
  assert.equal(s.high, 110);
  assert.equal(s.low, 95);
  assert.equal(s.mid, 102.5);
});

test('5. 로테이션 팩터 양/음/보합 혼합 및 동일 블록 병합 손계산 검증', () => {
  // blockInterval=30m:
  // A(00:00, 00:15 2개 봉 병합): (100..101) + (101..102) => Period A = 100..102
  // B(00:30): 101..104 => H:+1, L:+1 (+2)
  // C(01:00): 102..105 => H:+1, L:+1 (+2)
  // D(01:30): 102..105 => H:0,  L:0  (0)
  // E(02:00): 100..103 => H:-1, L:-1 (-2)
  // 합계 = +2 + 2 + 0 - 2 = +2
  const bars = [
    { time: MON_00_UTC + 0, open: 100, high: 101, low: 100, close: 101 },
    { time: MON_00_UTC + 900, open: 101, high: 102, low: 101, close: 102 },
    { time: MON_00_UTC + 1800, open: 102, high: 104, low: 101, close: 103 },
    { time: MON_00_UTC + 3600, open: 103, high: 105, low: 102, close: 104 },
    { time: MON_00_UTC + 5400, open: 104, high: 105, low: 102, close: 103 },
    { time: MON_00_UTC + 7200, open: 103, high: 103, low: 100, close: 101 },
  ];

  const res = computeTpoSessions(bars, {
    sessionInterval: '4h',
    blockInterval: '30m',
    priceStep: 1,
  });

  const s = res.sessions[0];
  assert.equal(s.periods.length, 5);
  assert.equal(s.periods[0].high, 102);
  assert.equal(s.periods[0].low, 100);
  assert.equal(s.rotationFactor, 2);
});

test('6. Poor High / Poor Low, Single Prints, Naked POC (이후 세션 터치 시 isNaked: false 전환)', () => {
  // 6-1) Poor High (최고가 count>=2), Poor Low (최저가 count>=2), Single Prints (내부 + 꼬리)
  // A(00:00): 100..106
  // B(00:30): 100..102
  // C(01:00): 104..105
  // counts: 106(1, A), 105(2, AC), 104(2, AC), 103(1, A), 102(2, AB), 101(2, AB), 100(2, AB)
  // -> poorHigh: false, poorLow: true, singlePrints: [106(tail), 103(non-tail)]
  const spBars = [
    { time: MON_00_UTC + 0 * 1800, open: 100, high: 106, low: 100, close: 105 },
    { time: MON_00_UTC + 1 * 1800, open: 101, high: 102, low: 100, close: 102 },
    { time: MON_00_UTC + 2 * 1800, open: 104, high: 105, low: 104, close: 105 },
  ];
  const spRes = computeTpoSessions(spBars, { sessionInterval: '4h', blockInterval: '30m', priceStep: 1 });
  const spSession = spRes.sessions[0];
  assert.equal(spSession.poorHigh, false);
  assert.equal(spSession.poorLow, true);
  assert.deepEqual(
    spSession.singlePrints.map((sp) => ({ price: sp.price, letter: sp.letter, isTail: sp.isTail })),
    [
      { price: 106, letter: 'A', isTail: true },
      { price: 103, letter: 'A', isTail: false },
    ],
  );

  // 양쪽 모두 count >= 2 인 경우 poorHigh: true, poorLow: true, singlePrints: []
  const poorBothRes = computeTpoSessions(
    [
      { time: MON_00_UTC + 0, open: 100, high: 105, low: 100, close: 104 },
      { time: MON_00_UTC + 1800, open: 104, high: 105, low: 100, close: 101 },
    ],
    { sessionInterval: '4h', blockInterval: '30m', priceStep: 1 },
  );
  assert.equal(poorBothRes.sessions[0].poorHigh, true);
  assert.equal(poorBothRes.sessions[0].poorLow, true);
  assert.equal(poorBothRes.sessions[0].singlePrints.length, 0);

  // 6-2) Naked POC:
  // Session 0 (00:00): POC = 105
  // Session 1 (04:00): 110..112 (POC = 111), Session 0 POC(105) 미터치
  // Session 2 (08:00): 첫 봉 108..110 (105 미터치), 둘째 봉(08:30) 104..107 (105 터치!)
  const S0 = MON_00_UTC;
  const S1 = MON_00_UTC + 14400;
  const S2 = MON_00_UTC + 28800;
  const touchTime = S2 + 1800;

  const npRes = computeTpoSessions(
    [
      // Session 0 -> 105가 count 2로 유일한 POC
      { time: S0 + 0, open: 104, high: 106, low: 104, close: 105 },
      { time: S0 + 1800, open: 105, high: 105, low: 105, close: 105 },
      // Session 1 -> 111이 count 2로 유일한 POC
      { time: S1 + 0, open: 110, high: 112, low: 110, close: 111 },
      { time: S1 + 1800, open: 111, high: 111, low: 111, close: 111 },
      // Session 2 -> 첫 봉은 105 미터치, 둘째 봉이 105 터치 (111은 계속 미터치)
      { time: S2 + 0, open: 109, high: 110, low: 108, close: 108 },
      { time: touchTime, open: 107, high: 107, low: 104, close: 105 },
    ],
    { sessionInterval: '4h', blockInterval: '30m', priceStep: 1 },
  );

  assert.equal(npRes.sessions.length, 3);
  assert.equal(npRes.sessions[0].poc, 105);
  assert.equal(npRes.sessions[1].poc, 111);

  assert.deepEqual(npRes.sessions[0].nakedPoc, {
    price: 105,
    isNaked: false,
    startTime: S0,
    endTime: touchTime,
    testedAt: touchTime,
    testedSessionIndex: 2,
  });

  assert.deepEqual(npRes.sessions[1].nakedPoc, {
    price: 111,
    isNaked: true,
    startTime: S1,
    endTime: touchTime,
    testedAt: null,
    testedSessionIndex: null,
  });

  assert.equal(npRes.sessions[2].nakedPoc.isNaked, true);
  assert.equal(npRes.sessions[2].nakedPoc.testedAt, null);
});
