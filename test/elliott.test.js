import test from 'node:test';
import assert from 'node:assert/strict';
import { getIndicator, IndicatorDrawings } from 'openalgo-charts';
import '../src/desk-indicators.js';

const descriptor = getIndicator('elliott-auto');
function candles(turns) {
  const prices = [turns[0]];
  for (let i = 1; i < turns.length; i++) {
    for (let j = 1; j <= 6; j++) prices.push(turns[i-1] + (turns[i]-turns[i-1])*j/6);
  }
  return prices.map((price, i) => ({ time: 1700000000 + i*60, open: price, high: price, low: price, close: price }));
}
function count(bars, isConfirmed = true) {
  const values = descriptor.calc(bars, { periods: 2 }, {}, { barState: { isConfirmed } });
  return descriptor.draws({ bars, values });
}
const cycle = [104, 100, 112, 106, 128, 118, 132, 123, 127, 115, 122, 120];

test('automatic wave study draws bullish and bearish impulses and their ABC correction on the price pane', () => {
  for (const sign of [1, -1]) {
    const turns = cycle.map(price => sign > 0 ? price : 240 - price);
    const items = count(candles(turns));
    new IndicatorDrawings().setItems(items);
    const labels = items.filter(item => item.kind === 'label');
    assert.deepEqual(labels.map(l => l.text), ['0','1','2','3','4','5','A','B','C']);
    assert.deepEqual(labels.map(l => l.at.price), turns.slice(1, 10));
    assert.ok(items.every(item => item.overlay));
    assert.deepEqual(items.filter(item => item.kind === 'polyline').map(l => l.points.length), [6,4]);
  }
});

test('wave 4 overlap, retraced origin, and a shortest third leg do not form a standard impulse', () => {
  for (const turns of [
    [104,100,112,106,128,111,132,118,120],
    [104,100,112,99,128,118,132,118,120],
    [104,100,120,112,125,121,140,130,135],
  ]) assert.deepEqual(count(candles(turns)), []);
});

test('an open confirmation bar and unfinished correction do not create committed wave labels', () => {
  const bars = candles(cycle.slice(0, 9)).slice(0, -4);
  assert.deepEqual(count(bars, false), []);
  assert.deepEqual(count(bars).filter(item => item.kind === 'label').map(l => l.text), ['0','1','2','3','4','5']);
});
