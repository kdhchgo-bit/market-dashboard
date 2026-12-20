import test from 'node:test';
import assert from 'node:assert/strict';
import { compactStatText, mergeEstimateStats } from '../src/footprint-estimate-table.js';
import { TradingViewFootprint } from '../src/footprint-view.js';

const est = (time, buy, sell) => ({ time, estimated: true, rowSize: 1, volume: buy + sell, buyVolume: buy, sellVolume: sell, delta: buy - sell,
  open: 100, high: 101, low: 100, close: 101, cells: [{ price: 101, bidVol: sell, askVol: buy }] });

test('추정 봉 집계는 시간순 누적에 이어지고 실체결 통계 원본은 바꾸지 않는다', () => {
  const real = [
    { time: 60, delta: 2, volume: 10, cvd: 2, cumVolume: 10, cvdRatio: 0.2 },
    { time: 180, delta: 1, volume: 5, cvd: 3, cumVolume: 15, cvdRatio: 0.2 },
  ];
  const { real: shown, estimated } = mergeEstimateStats(real, [est(120, 8, 2), est(240, 1, 4)]);
  assert.deepEqual(estimated.map(s => [s.time, s.volume, s.delta, s.cvd, s.cumVolume]), [[120, 10, 6, 8, 20], [240, 5, -3, 6, 30]]);
  assert.deepEqual([shown[0].cvd, shown[1].cvd, shown[1].cumVolume], [2, 9, 25]);
  assert.deepEqual([real[1].cvd, real[1].cumVolume], [3, 15]);
});

test('하단 표에 추정 봉 열의 거래량·델타가 그려지고 stats() 에는 남지 않는다', () => {
  const texts = [];
  const ctx = new Proxy({}, { get: (target, key) => {
    if (key in target) return target[key];
    if (key === 'measureText') return value => ({ width: String(value).length * 5 });
    if (key === 'fillText') return value => texts.push(String(value));
    return () => {};
  }, set: (target, key, value) => { target[key] = value; return true; } });
  const times = [60, 120];
  const rc = { dpr: 1, plotWidth: 600, plotHeight: 400, theme: { background: '#131722', axisText: '#cccccc', upColor: '#26a69a', downColor: '#ef5350' },
    dataLayer: { timeToIndex: t => { const i = times.indexOf(t); return i < 0 ? undefined : i; } },
    timeScale: { barSpacing: 120, visibleRange: () => ({ from: 0, to: 1 }), indexToX: i => 220 + i * 140 },
    priceScale: { priceToY: p => 200 - (p - 100) * 20 } };
  const view = new TradingViewFootprint({ tableRows: ['volume', 'delta'], statsRowHeight: 16, volumeDivisor: 1 });
  view.setBars([]);
  view.setEstimateState({ bars: [est(120, 700, 77)], footerHeight: 32 });
  view.draw(ctx, rc);
  assert.ok(texts.includes('777'), texts.join(' | '));
  assert.ok(texts.includes('+623'), texts.join(' | '));
  assert.equal(view.stats().length, 0);
});

test('좁은 칸의 집계 글자는 자릿수를 줄여 표시한다', () => {
  assert.deepEqual(['+3.69K', '-12.4%', '-213K', '784', '+36.7', '-'].map(compactStatText), ['+3.7K', '-12%', '-213K', '784', '+37', '-']);
});
