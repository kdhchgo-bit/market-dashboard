import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTpoSessions } from '../src/tpo-calc.js';

const EPS = 1e-9;
const START_UTC = Date.UTC(2026, 0, 15, 0, 0, 0) / 1000; // 2026-01-15 00:00:00 UTC

/**
 * Generate 288 deterministic 5m BTC bars (~60,000 USD) covering 24 hours (6 x 4h sessions).
 * Session ranges are structured so some POCs are revisited (isNaked=false) and others remain naked (isNaked=true).
 */
function build24hBtc5mBars() {
  // 6 sessions x 48 bars (5m each) = 288 bars
  const sessionSpecs = [
    // S0 (00:00-04:00): 59,850 - 60,150 -> POC ~60,000 (revisited in S2)
    { base: 60000, amp: 120, wick: 35, drift: 0 },
    // S1 (04:00-08:00): 60,450 - 60,750 -> POC ~60,600 (never revisited in S2..S5)
    { base: 60600, amp: 110, wick: 30, drift: 10 },
    // S2 (08:00-12:00): 59,900 - 60,250 -> dips through 60,000, POC ~60,080 (never revisited in S3..S5)
    { base: 60080, amp: 120, wick: 35, drift: -15 },
    // S3 (12:00-16:00): 61,300 - 61,700 -> POC ~61,500 (revisited in S4)
    { base: 61500, amp: 140, wick: 40, drift: 25 },
    // S4 (16:00-20:00): 61,400 - 61,850 -> overlaps S3 POC, POC ~61,650 (never revisited in S5)
    { base: 61650, amp: 150, wick: 40, drift: 20 },
    // S5 (20:00-24:00): 62,100 - 62,500 -> stays above S4, last session always naked
    { base: 62300, amp: 130, wick: 35, drift: 15 },
  ];

  const bars = [];
  for (let s = 0; s < sessionSpecs.length; s++) {
    const spec = sessionSpecs[s];
    for (let k = 0; k < 48; k++) {
      const idx = s * 48 + k;
      const time = START_UTC + idx * 300;
      const wave = Math.sin((k / 48) * Math.PI * 4);
      const nextWave = Math.sin(((k + 1) / 48) * Math.PI * 4);
      const progress = (k / 47 - 0.5) * spec.drift;
      const open = Math.round((spec.base + wave * spec.amp + progress) * 100) / 100;
      const close = Math.round((spec.base + nextWave * spec.amp + progress) * 100) / 100;
      const high = Math.round((Math.max(open, close) + spec.wick + (k % 5) * 3) * 100) / 100;
      const low = Math.round((Math.min(open, close) - spec.wick - ((k + 2) % 5) * 3) * 100) / 100;
      const volume = 12 + ((idx * 7) % 25);
      bars.push({ time, open, high, low, close, volume });
    }
  }
  return bars;
}

test('24h BTC 5m 데이터(288개) 기본 4h 세션 + 30m 블록 검증', () => {
  const bars = build24hBtc5mBars();
  assert.equal(bars.length, 288);

  // 기본 옵션(4h 세션 + 30m 블록 + auto priceStep)으로 실행
  const result = computeTpoSessions(bars);

  assert.equal(result.sessionInterval, '4h');
  assert.equal(result.blockInterval, '30m');
  assert.ok(Number.isFinite(result.priceStep) && result.priceStep > 0);

  // 1. 정확히 6개의 4시간 세션이 생성되는지
  assert.equal(result.sessions.length, 6);
  for (let i = 0; i < result.sessions.length; i++) {
    const s = result.sessions[i];
    assert.equal(s.index, i);
    assert.equal(s.startTime, START_UTC + i * 14400);
    assert.equal(s.endTime, START_UTC + (i + 1) * 14400);
    assert.equal(s.periods.length, 8); // 4h / 30m = 8 blocks (A~H)
  }

  // 2. 각 세션에 지정된 메트릭들이 유한 숫자로 계산되는지
  const requiredFiniteFields = [
    'poc',
    'vah',
    'val',
    'vaRange',
    'ibHigh',
    'ibLow',
    'mid',
    'tpoAbovePoc',
    'tpoBelowPoc',
    'rotationFactor',
  ];

  for (const s of result.sessions) {
    for (const field of requiredFiniteFields) {
      assert.equal(
        typeof s[field],
        'number',
        `session ${s.index} ${field} should be a number`,
      );
      assert.ok(
        Number.isFinite(s[field]),
        `session ${s.index} ${field} should be finite (got ${s[field]})`,
      );
    }

    assert.ok(s.low <= s.val + EPS, `session ${s.index}: low <= val`);
    assert.ok(s.val <= s.poc + EPS, `session ${s.index}: val <= poc`);
    assert.ok(s.poc <= s.vah + EPS, `session ${s.index}: poc <= vah`);
    assert.ok(s.vah <= s.high + EPS, `session ${s.index}: vah <= high`);
    assert.ok(
      Math.abs(s.vaRange - (s.vah - s.val)) < 1e-4,
      `session ${s.index}: vaRange matches vah - val`,
    );
    assert.ok(s.low <= s.ibLow + EPS && s.ibLow <= s.ibHigh + EPS && s.ibHigh <= s.high + EPS);
    assert.ok(s.tpoAbovePoc >= 0 && Number.isInteger(s.tpoAbovePoc));
    assert.ok(s.tpoBelowPoc >= 0 && Number.isInteger(s.tpoBelowPoc));
    assert.ok(Number.isInteger(s.rotationFactor));
  }

  // 3. 세션 간 nakedPoc 추적(isNaked true/false) 일관성 검증
  assert.equal(result.nakedPocs.length, result.sessions.length);

  const lastGlobalTime = bars[bars.length - 1].time;
  let nakedCount = 0;
  let testedCount = 0;

  for (let i = 0; i < result.sessions.length; i++) {
    const s = result.sessions[i];
    assert.deepEqual(result.nakedPocs[i], s.nakedPoc);
    assert.equal(typeof s.nakedPoc.isNaked, 'boolean');
    assert.equal(s.nakedPoc.price, s.poc);
    assert.equal(s.nakedPoc.startTime, s.startTime);

    // 이후 세션 바들에서 s.poc 가격을 실제로 통과했는지 독립적으로 판정
    let expectedTestedAt = null;
    let expectedSessionIdx = null;
    for (let j = i + 1; j < result.sessions.length; j++) {
      const laterBars = bars.slice(j * 48, (j + 1) * 48);
      for (const b of laterBars) {
        if (b.low <= s.poc + EPS && s.poc - EPS <= b.high) {
          expectedTestedAt = b.time;
          expectedSessionIdx = j;
          break;
        }
      }
      if (expectedTestedAt !== null) break;
    }

    if (expectedTestedAt === null) {
      nakedCount++;
      assert.equal(s.nakedPoc.isNaked, true, `session ${i} POC should be naked`);
      assert.equal(s.nakedPoc.testedAt, null);
      assert.equal(s.nakedPoc.testedSessionIndex, null);
      assert.equal(s.nakedPoc.endTime, lastGlobalTime);
    } else {
      testedCount++;
      assert.equal(s.nakedPoc.isNaked, false, `session ${i} POC should be tested`);
      assert.equal(s.nakedPoc.testedAt, expectedTestedAt);
      assert.equal(s.nakedPoc.testedSessionIndex, expectedSessionIdx);
      assert.equal(s.nakedPoc.endTime, expectedTestedAt);
    }
  }

  // 데이터셋이 naked(true)와 tested(false) 케이스를 모두 포함하는지 확인
  assert.ok(nakedCount >= 2, `expected at least 2 naked POCs, got ${nakedCount}`);
  assert.ok(testedCount >= 2, `expected at least 2 tested POCs, got ${testedCount}`);
  assert.equal(result.sessions[result.sessions.length - 1].nakedPoc.isNaked, true);
});
