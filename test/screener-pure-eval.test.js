import test from 'node:test';
import assert from 'node:assert/strict';
import { screenValues } from '../feeds/screener.mjs';

function makeBars(count, {
  startTime = 1000,
  step = 60,
  closeAt = i => 100 + i,
  volumeAt = () => 10,
} = {}) {
  return Array.from({ length: count }, (_, i) => ({
    time: startTime + i * step,
    close: closeAt(i),
    volume: volumeAt(i),
  }));
}

test('empty bars or only forming bars at or after bucket return completed-bar error', () => {
  assert.deepEqual(screenValues([], 1000), { error: '완료된 봉 없음' });

  const formingOnly = [
    { time: 1000, close: 105, volume: 50 },
    { time: 1060, close: 108, volume: 90 },
  ];
  assert.deepEqual(screenValues(formingOnly, 1000), { error: '완료된 봉 없음' });
});

test('fewer than 15 completed bars report RSI unavailable and 15..20 completed bars report finite RSI with null relativeVolume', () => {
  const single = makeBars(1, { closeAt: () => 50, volumeAt: () => 25 });
  assert.deepEqual(screenValues(single, 1060), {
    barTime: 1000,
    close: 50,
    rsi: null,
    relativeVolume: null,
    detail: '확정 1봉 · RSI에 15봉 필요, 거래량 배수에 21봉 필요',
  });

  const fourteenWithForming = makeBars(15, { closeAt: i => 10 + i, volumeAt: () => 20 });
  const bucket14 = fourteenWithForming[14].time;
  assert.deepEqual(screenValues(fourteenWithForming, bucket14), {
    barTime: bucket14 - 60,
    close: 23,
    rsi: null,
    relativeVolume: null,
    detail: '확정 14봉 · RSI에 15봉 필요, 거래량 배수에 21봉 필요',
  });

  for (const completedCount of [15, 20]) {
    const bars = makeBars(completedCount + 1, { closeAt: i => 100 + i * 2, volumeAt: () => 30 });
    const bucket = bars[completedCount].time;
    const result = screenValues(bars, bucket);
    assert.equal(result.barTime, bucket - 60);
    assert.equal(result.close, 100 + (completedCount - 1) * 2);
    assert.equal(Number.isFinite(result.rsi), true);
    assert.equal(result.rsi, 100);
    assert.equal(result.relativeVolume, null);
    assert.equal(result.detail, `확정 ${completedCount}봉 · 거래량 배수에 21봉 필요`);
  }
});

test('prior 20 bars with zero total or invalid volume yield null relativeVolume and volume detail', () => {
  const zeroPrior = makeBars(21, {
    volumeAt: i => (i === 20 ? 50 : 0),
  });
  const zeroResult = screenValues(zeroPrior, zeroPrior[20].time + 60);
  assert.equal(zeroResult.relativeVolume, null);
  assert.equal(Number.isFinite(zeroResult.rsi), true);
  assert.equal(zeroResult.detail, '확정 21봉 · 거래량 누락 또는 평균 0');

  for (const invalidVolume of [Number.NaN, -1, null, undefined, Number.POSITIVE_INFINITY]) {
    const invalidPrior = makeBars(21, {
      volumeAt: i => (i === 5 ? invalidVolume : 10),
    });
    const res = screenValues(invalidPrior, invalidPrior[20].time + 60);
    assert.equal(res.relativeVolume, null);
    assert.equal(Number.isFinite(res.rsi), true);
    assert.equal(res.detail, '확정 21봉 · 거래량 누락 또는 평균 0');
  }

  for (const invalidLastVolume of [Number.NaN, -5]) {
    const invalidLast = makeBars(21, {
      volumeAt: i => (i === 20 ? invalidLastVolume : 10),
    });
    const res = screenValues(invalidLast, invalidLast[20].time + 60);
    assert.equal(res.relativeVolume, null);
    assert.equal(res.detail, '확정 21봉 · 거래량 누락 또는 평균 0');
  }
});

test('21 or more completed bars ignore forming bars at or after bucket and compute exact values without detail', () => {
  const risingWithForming = makeBars(23, {
    closeAt: i => (i >= 21 ? 1 : 50 + i),
    volumeAt: i => (i >= 21 ? 99999 : i === 20 ? 35 : 10),
  });
  const bucket = risingWithForming[21].time;
  const risingResult = screenValues(risingWithForming, bucket);
  assert.deepEqual(risingResult, {
    barTime: risingWithForming[20].time,
    close: 70,
    rsi: 100,
    relativeVolume: 3.5,
  });
  assert.equal('detail' in risingResult, false);

  const fallingWithExtraPrior = makeBars(26, {
    closeAt: i => (i >= 24 ? 9999 : 200 - i * 3),
    volumeAt: i => (i >= 24 ? 50000 : i === 23 ? 15 : i >= 3 ? 20 : 1000),
  });
  const fallingBucket = fallingWithExtraPrior[24].time;
  const fallingResult = screenValues(fallingWithExtraPrior, fallingBucket);
  assert.deepEqual(fallingResult, {
    barTime: fallingWithExtraPrior[23].time,
    close: 200 - 23 * 3,
    rsi: 0,
    relativeVolume: 0.75,
  });
  assert.equal('detail' in fallingResult, false);
});
