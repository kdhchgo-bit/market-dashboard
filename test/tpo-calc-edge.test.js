import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAutoPriceStep,
  computeTpoSessions,
  getSessionStartTime,
} from '../src/tpo-calc.js';

// 2026-01-12 00:00:00 UTC (Monday)
const MON_00_UTC = Date.UTC(2026, 0, 12, 0, 0, 0) / 1000;

test('1. 빈 배열, 1개 봉, 도지 봉(high === low), 정렬되지 않은 입력', () => {
  // 1-1) 빈 배열([])
  const emptyRes = computeTpoSessions([]);
  assert.deepEqual(emptyRes.sessions, []);
  assert.deepEqual(emptyRes.nakedPocs, []);
  assert.equal(emptyRes.priceStep, 1);

  const emptyWithTick = computeTpoSessions([], { tickSize: 0.25 });
  assert.deepEqual(emptyWithTick.sessions, []);
  assert.equal(emptyWithTick.priceStep, 0.25);
  assert.equal(computeAutoPriceStep([]), 1);

  // 1-2) 1개 봉
  const singleBar = [
    { time: MON_00_UTC + 120, open: 100, high: 105, low: 100, close: 104 },
  ];
  const singleRes = computeTpoSessions(singleBar, { priceStep: 1 });
  assert.equal(singleRes.sessions.length, 1);
  const s1 = singleRes.sessions[0];
  assert.equal(s1.periods.length, 1);
  assert.equal(s1.periods[0].letter, 'A');
  assert.equal(s1.rotationFactor, 0);
  assert.equal(s1.ibHigh, 105);
  assert.equal(s1.ibLow, 100);
  assert.ok(s1.val <= s1.poc && s1.poc <= s1.vah);
  assert.equal(s1.nakedPoc.isNaked, true);

  // 1-3) 도지 봉(high === low) - 단일 봉 & 다중 기간 동일 가격
  const singleDoji = [
    { time: MON_00_UTC, open: 100, high: 100, low: 100, close: 100 },
  ];
  const dojiManual = computeTpoSessions(singleDoji, { priceStep: 1 });
  assert.equal(dojiManual.sessions.length, 1);
  const ds = dojiManual.sessions[0];
  assert.equal(ds.rows.length, 1);
  assert.equal(ds.rows[0].price, 100);
  assert.equal(ds.rows[0].count, 1);
  assert.equal(ds.poc, 100);
  assert.equal(ds.vah, 100);
  assert.equal(ds.val, 100);
  assert.equal(ds.vaRange, 0);
  assert.equal(ds.singlePrints.length, 1);
  assert.equal(ds.poorHigh, false);
  assert.equal(ds.poorLow, false);

  const dojiAuto = computeTpoSessions(singleDoji, { priceStep: 'auto' });
  assert.ok(Number.isFinite(dojiAuto.priceStep) && dojiAuto.priceStep > 0);
  assert.equal(dojiAuto.sessions[0].poc, 100);

  const multiDoji = [
    { time: MON_00_UTC + 0 * 1800, open: 100, high: 100, low: 100, close: 100 },
    { time: MON_00_UTC + 1 * 1800, open: 100, high: 100, low: 100, close: 100 },
    { time: MON_00_UTC + 2 * 1800, open: 100, high: 100, low: 100, close: 100 },
  ];
  const multiDojiRes = computeTpoSessions(multiDoji, { priceStep: 1 });
  assert.equal(multiDojiRes.sessions[0].rows.length, 1);
  assert.equal(multiDojiRes.sessions[0].rows[0].count, 3);
  assert.equal(multiDojiRes.sessions[0].poorHigh, true);
  assert.equal(multiDojiRes.sessions[0].poorLow, true);
  assert.equal(multiDojiRes.sessions[0].singlePrints.length, 0);

  // 1-4) 정렬되지 않은 입력 (원본 배열 비변이 + 정렬 입력과 동일 결과)
  const sortedBars = [
    { time: MON_00_UTC + 0 * 1800, open: 100, high: 104, low: 100, close: 103 },
    { time: MON_00_UTC + 1 * 1800, open: 103, high: 106, low: 102, close: 105 },
    { time: MON_00_UTC + 2 * 1800, open: 105, high: 105, low: 101, close: 102 },
    { time: MON_00_UTC + 8 * 1800, open: 102, high: 104, low: 101, close: 103 },
  ];
  const scrambledBars = [sortedBars[3], sortedBars[1], sortedBars[0], sortedBars[2]];
  const originalOrderTimes = scrambledBars.map((b) => b.time);

  const expectedFromSorted = computeTpoSessions(sortedBars, { priceStep: 1 });
  const actualFromScrambled = computeTpoSessions(scrambledBars, { priceStep: 1 });

  assert.deepEqual(
    scrambledBars.map((b) => b.time),
    originalOrderTimes,
    '입력 배열 순서를 변경하지 않아야 한다',
  );
  assert.deepEqual(actualFromScrambled, expectedFromSorted);
});

test('2. 30m 세션 + 5m 블록, 2h / 8h 세션, 1w 주간 경계', () => {
  // 2-1) 30m 세션 + 5m 블록
  const bars30m5m = [
    { time: MON_00_UTC + 0 * 300, open: 100, high: 102, low: 100, close: 101 }, // A
    { time: MON_00_UTC + 1 * 300, open: 101, high: 103, low: 101, close: 102 }, // B
    { time: MON_00_UTC + 2 * 300, open: 102, high: 104, low: 102, close: 103 }, // C
    { time: MON_00_UTC + 3 * 300, open: 103, high: 104, low: 101, close: 102 }, // D
    { time: MON_00_UTC + 4 * 300, open: 102, high: 103, low: 100, close: 101 }, // E
    { time: MON_00_UTC + 5 * 300, open: 101, high: 102, low: 100, close: 101 }, // F
    { time: MON_00_UTC + 6 * 300, open: 101, high: 105, low: 101, close: 104 }, // 다음 30m 세션 A
  ];
  const res30m = computeTpoSessions(bars30m5m, {
    sessionInterval: '30m',
    blockInterval: '5m',
    priceStep: 1,
  });
  assert.equal(res30m.sessions.length, 2);
  assert.equal(res30m.sessions[0].startTime, MON_00_UTC);
  assert.equal(res30m.sessions[0].endTime, MON_00_UTC + 1800);
  assert.deepEqual(
    res30m.sessions[0].periods.map((p) => p.letter),
    ['A', 'B', 'C', 'D', 'E', 'F'],
  );
  assert.equal(res30m.sessions[1].startTime, MON_00_UTC + 1800);
  assert.equal(res30m.sessions[1].endTime, MON_00_UTC + 3600);
  assert.deepEqual(
    res30m.sessions[1].periods.map((p) => p.letter),
    ['A'],
  );

  // 2-2) 2h 세션 경계
  assert.equal(getSessionStartTime(MON_00_UTC + 2 * 3600 - 1, '2h'), MON_00_UTC);
  assert.equal(getSessionStartTime(MON_00_UTC + 2 * 3600, '2h'), MON_00_UTC + 7200);
  const res2h = computeTpoSessions(
    [
      { time: MON_00_UTC + 2 * 3600 - 1, open: 100, high: 101, low: 100, close: 101 },
      { time: MON_00_UTC + 2 * 3600, open: 101, high: 102, low: 101, close: 102 },
    ],
    { sessionInterval: '2h', blockInterval: '30m', priceStep: 1 },
  );
  assert.equal(res2h.sessions.length, 2);
  assert.equal(res2h.sessions[0].endTime - res2h.sessions[0].startTime, 7200);
  assert.equal(res2h.sessions[1].startTime, MON_00_UTC + 7200);

  // 2-3) 8h 세션 경계
  assert.equal(getSessionStartTime(MON_00_UTC + 8 * 3600 - 1, '8h'), MON_00_UTC);
  assert.equal(getSessionStartTime(MON_00_UTC + 8 * 3600, '8h'), MON_00_UTC + 28800);
  assert.equal(getSessionStartTime(MON_00_UTC + 16 * 3600 - 1, '8h'), MON_00_UTC + 28800);
  assert.equal(getSessionStartTime(MON_00_UTC + 16 * 3600, '8h'), MON_00_UTC + 57600);
  const res8h = computeTpoSessions(
    [
      { time: MON_00_UTC + 8 * 3600 - 60, open: 100, high: 102, low: 100, close: 101 },
      { time: MON_00_UTC + 8 * 3600, open: 101, high: 103, low: 101, close: 102 },
    ],
    { sessionInterval: '8h', blockInterval: '1h', priceStep: 1 },
  );
  assert.equal(res8h.sessions.length, 2);
  assert.equal(res8h.sessions[0].endTime - res8h.sessions[0].startTime, 28800);
  assert.equal(res8h.sessions[1].startTime, MON_00_UTC + 28800);

  // 2-4) 1w 주간 경계 (UTC & KST)
  const prevMonUtc = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;
  const sun235959Utc = Date.UTC(2026, 0, 11, 23, 59, 59) / 1000;
  const prevSun15Utc = Date.UTC(2026, 0, 4, 15, 0, 0) / 1000;
  const sun145959Utc = Date.UTC(2026, 0, 11, 14, 59, 59) / 1000;
  const sun150000Utc = Date.UTC(2026, 0, 11, 15, 0, 0) / 1000;

  assert.equal(getSessionStartTime(sun235959Utc, '1w', 'utc'), prevMonUtc);
  assert.equal(getSessionStartTime(MON_00_UTC, '1w', 'utc'), MON_00_UTC);
  assert.equal(getSessionStartTime(sun145959Utc, '1w', 'kst'), prevSun15Utc);
  assert.equal(getSessionStartTime(sun150000Utc, '1w', 'kst'), sun150000Utc);

  const weekBoundaryBars = [
    { time: sun145959Utc, open: 100, high: 102, low: 100, close: 101 },
    { time: sun150000Utc, open: 101, high: 103, low: 101, close: 102 },
    { time: MON_00_UTC, open: 102, high: 104, low: 102, close: 103 },
  ];
  const weekUtc = computeTpoSessions(weekBoundaryBars, {
    sessionInterval: '1w',
    sessionMode: 'utc',
    blockInterval: '1h',
    priceStep: 1,
  });
  const weekKst = computeTpoSessions(weekBoundaryBars, {
    sessionInterval: '1w',
    sessionMode: 'kst',
    blockInterval: '1h',
    priceStep: 1,
  });
  assert.equal(weekUtc.sessions.length, 2);
  assert.equal(weekUtc.sessions[0].startTime, prevMonUtc);
  assert.equal(weekUtc.sessions[1].startTime, MON_00_UTC);
  assert.equal(weekUtc.sessions[1].endTime - weekUtc.sessions[1].startTime, 604800);

  assert.equal(weekKst.sessions.length, 2);
  assert.equal(weekKst.sessions[0].startTime, prevSun15Utc);
  assert.equal(weekKst.sessions[1].startTime, sun150000Utc);
  assert.equal(weekKst.sessions[1].endTime - weekKst.sessions[1].startTime, 604800);
});

test('3. computeAutoPriceStep 스케일별 적정 스텝 및 수동 priceStep 우선 적용', () => {
  function makeBars(basePrice, barRange, count = 24) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const low = basePrice + (i % 6) * barRange * 0.5;
      const high = low + barRange;
      out.push({
        time: MON_00_UTC + i * 1800,
        open: low,
        high,
        low,
        close: high,
      });
    }
    return out;
  }

  // 고가 코인: BTC ~60,000
  const btcBars = makeBars(60000, 200);
  const btcStep = computeAutoPriceStep(btcBars);
  assert.ok(Number.isFinite(btcStep) && btcStep >= 5 && btcStep <= 200, `BTC step=${btcStep}`);

  // tickSize 지정 시 배수 정렬
  const btcStepTick = computeAutoPriceStep(btcBars, { tickSize: 10 });
  assert.equal(btcStepTick % 10, 0);

  // 중가 코인: ETH ~3,000
  const ethBars = makeBars(3000, 15);
  const ethStep = computeAutoPriceStep(ethBars);
  assert.ok(Number.isFinite(ethStep) && ethStep >= 0.2 && ethStep <= 20, `ETH step=${ethStep}`);
  assert.ok(ethStep < btcStep, `ETH step(${ethStep}) < BTC step(${btcStep})`);

  // 저가 코인: ~0.05
  const lowCoinBars = makeBars(0.05, 0.0005);
  const lowCoinStep = computeAutoPriceStep(lowCoinBars);
  assert.ok(
    Number.isFinite(lowCoinStep) && lowCoinStep > 0 && lowCoinStep < 0.005,
    `0.05 coin step=${lowCoinStep}`,
  );

  // 저가 코인 auto priceStep으로 실제 TPO 세션 계산 시 여러 행으로 분할되는지 확인
  const lowAutoRes = computeTpoSessions(lowCoinBars, { priceStep: 'auto' });
  assert.equal(lowAutoRes.priceStep, lowCoinStep);
  assert.ok(lowAutoRes.sessions[0].rows.length > 3);

  // 수동 priceStep 지정 시 auto 및 tickSize보다 우선 적용
  const manualBtc = computeTpoSessions(btcBars, { priceStep: 50, tickSize: 10 });
  assert.equal(manualBtc.priceStep, 50);
  assert.equal(manualBtc.sessions[0].priceStep, 50);

  const manualLow = computeTpoSessions(lowCoinBars, { priceStep: 0.0002, tickSize: 0.0001 });
  assert.equal(manualLow.priceStep, 0.0002);
  assert.equal(manualLow.sessions[0].priceStep, 0.0002);
});
