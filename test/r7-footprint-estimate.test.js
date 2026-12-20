import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEstimateBar, classifySubBars, selectEstimateBars } from '../src/footprint-estimate.js';

const rows = [
  [0, 100, 102, 99, 101, 4], // close > open: buy
  [60, 101, 101, 100, 100, 3], // close < open: sell
  [120, 101, 101, 101, 101, 2], // flat, above previous close: buy
  [180, 101, 101, 101, 101, 1], // flat, same close: carry buy
];

test('R7: tick rule classifies sub-bars and keeps the kline total', () => {
  const sides = classifySubBars(rows);
  assert.deepEqual(sides, ['buy', 'sell', 'buy', 'buy']);
  const bar = buildEstimateBar(0, rows, sides, 1);
  assert.equal(bar.volume, 10);
  assert.equal(bar.buyVolume, 7);
  assert.equal(bar.sellVolume, 3);
  const spread = bar.cells.reduce((sum, c) => sum + c.bidVol + c.askVol, 0);
  assert.ok(Math.abs(spread - 10) < 1e-9);
  assert.ok(bar.cells.every(c => c.price >= 99 && c.price <= 102));
});

test('R7: real trades replace the estimate only once they cover the kline volume', () => {
  const est = { ...buildEstimateBar(0, rows, classifySubBars(rows), 1), final: true };
  const real = volume => [{ time: 0, cells: [{ price: 100, bidVol: 0, askVol: volume }] }];
  assert.equal(selectEstimateBars([est], real(4))[0].realCoverage, 0.4);
  assert.equal(selectEstimateBars([est], real(10)).length, 0);
});
