import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildEstimateBar, classifySubBars, createFootprintEstimator } from '../src/footprint-estimate.js';
import { createFootprintEstimateOverlay } from '../src/footprint-estimate-overlay.js';

const build = (rows, rowSize = 1) => buildEstimateBar(0, rows, classifySubBars(rows), rowSize);

function draw(bar) {
  const texts = [];
  let fills = 0;
  let frames = 0;
  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'fillText') return value => texts.push(String(value));
      if (key === 'fillRect') return () => { fills += 1; };
      if (key === 'strokeRect') return () => { frames += 1; };
      return () => {};
    },
  });
  const overlay = createFootprintEstimateOverlay();
  overlay.setState({ bars: [bar], footerHeight: 0 });
  overlay.draw(ctx, {
    plotWidth: 600,
    plotHeight: 600,
    timeScale: { visibleRange: () => ({ from: 0, to: 1 }), barSpacing: 100, indexToX: () => 300 },
    priceScale: { priceToY: price => (120 - price) * 20 },
    dataLayer: { timeToIndex: () => 0 },
  });
  return { texts, fills, frames };
}

test('R9: one sub-bar spread over several rows draws frame and totals but no per-price figures', () => {
  const bar = build([[0, 100, 104, 99, 103, 12]]);
  assert.equal(bar.profileUnknown, true);
  assert.ok(bar.cells.length > 1);
  assert.ok(Math.abs(bar.cells.reduce((s, c) => s + c.bidVol + c.askVol, 0) - 12) < 1e-9);
  const { texts, fills, frames } = draw(bar);
  assert.deepEqual(texts.map(t => t.split(' ')[0]), ['≈Δ', '≈V', 'B']);
  assert.equal(frames, 1);
  assert.equal(fills, 1, 'only the thin candle body is filled, no row histogram');
});

test('R9: identical or zero-volume extra sub-bars are still an even spread', () => {
  assert.equal(build([[0, 100, 104, 99, 103, 5], [60, 103, 104, 99, 100, 5]]).profileUnknown, true);
  assert.equal(build([[0, 100, 104, 99, 103, 5], [60, 103, 110, 103, 108, 0]]).profileUnknown, true);
});

test('R9: differing sub-bars and single-row bars keep their per-price figures', () => {
  const multi = build([[0, 100, 104, 99, 103, 10], [60, 103, 104, 102, 102, 8]]);
  assert.equal(multi.profileUnknown, false);
  assert.equal(draw(multi).texts.length, multi.cells.length * 2 + 3);
  const single = build([[0, 100, 100.2, 99.8, 100.1, 7]]);
  assert.equal(single.cells.length, 1);
  assert.equal(single.profileUnknown, false);
  assert.equal(draw(single).texts.length, 5);
});

test('R9: the synthetic live remainder does not turn a one-sub-bar 1m estimate into row figures', async () => {
  const estimator = createFootprintEstimator({
    nowSec: () => 90,
    fetchKlines: async () => ({ from: 0, to: 90, rows: [[60, 100, 104, 99, 103, 10]] }),
  });
  const args = { market: 'crypto', symbol: 'BTCUSDT', periodSec: 60 };
  const candles = [{ time: 60, open: 100, high: 107, low: 99, close: 106, volume: 15 }];
  await estimator.ensure({ ...args, candles });
  const [live] = estimator.estimates({ ...args, candles, rowSize: 1 });
  assert.equal(live.volume, 15);
  assert.equal(live.profileUnknown, true);
  estimator.destroy();
});

test('R9: the footprint row bar keeps a single settings opener next to the top-bar button', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const tag = id => html.match(new RegExp(`<button[^>]*id="${id}"[^>]*>`))[0];
  assert.match(tag('footprint-settings'), / hidden[ >]/);
  assert.ok(tag('footprint-options'));
  const view = readFileSync(new URL('../src/footprint-view.js', import.meta.url), 'utf8');
  assert.match(view, /settingsBtn\.className = 'fp-row-bar-settings'/);
});
