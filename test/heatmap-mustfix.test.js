import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildWideDepthColumn,
  createTradeBubbleAggregator,
  normalizeTradeSide,
} from '../feeds/heatmap-aggregator.mjs';
import { createHeatmapWatchlist } from '../feeds/heatmap-watchlist.mjs';

test('normalizeTradeSide normalizes buy/ask and sell/bid and returns null otherwise', () => {
  assert.equal(normalizeTradeSide('buy'), 'buy');
  assert.equal(normalizeTradeSide('ask'), 'buy');
  assert.equal(normalizeTradeSide(' BUY '), 'buy');
  assert.equal(normalizeTradeSide('sell'), 'sell');
  assert.equal(normalizeTradeSide('bid'), 'sell');
  assert.equal(normalizeTradeSide(' Bid '), 'sell');
  assert.equal(normalizeTradeSide('unknown'), null);
  assert.equal(normalizeTradeSide(''), null);
  assert.equal(normalizeTradeSide(null), null);
  assert.equal(normalizeTradeSide(123), null);
});

test('buildWideDepthColumn supports ±10% maxDistanceRatio and boundary epsilon', () => {
  const col = buildWideDepthColumn({
    bids: [
      [999, 5],
      [950, 10],   // -5% (exact boundary)
      [900, 15],   // -10% (exact maxDistanceRatio boundary)
      [880, 20],   // -12% (beyond maxDistanceRatio=0.10, excluded)
    ],
    asks: [
      [1001, 4],
      [1050, 8],   // +5% (exact boundary)
      [1100, 12],  // +10% (exact maxDistanceRatio boundary)
      [1120, 25],  // +12% (beyond maxDistanceRatio=0.10, excluded)
    ],
    t: 1000,
    seq: 1,
    bucket: 1,
    nearLevels: 50,
    farStepMult: 20,
    farDistanceRatio: 0.05,
    maxDistanceRatio: 0.10,
  });

  assert.equal(col.mid, 1000);
  assert.deepEqual(col.far.bids, [
    [47, 10], // floor(950/20)
    [45, 15], // floor(900/20)
  ]);
  assert.deepEqual(col.far.asks, [
    [53, 8],  // ceil(1050/20)
    [55, 12], // ceil(1100/20)
  ]);
});

test('createTradeBubbleAggregator caps seconds map at maxSeconds and preserves CVD', () => {
  const agg = createTradeBubbleAggregator({
    priceStepFn: () => 10,
    maxSeconds: 3,
  });

  agg.addTrade({ t: 1000, price: 100, qty: 5, side: 'buy' });
  agg.addTrade({ t: 2000, price: 100, qty: 2, side: 'sell' });
  agg.addTrade({ t: 3000, price: 100, qty: 4, side: 'buy' });
  agg.addTrade({ t: 4000, price: 100, qty: 1, side: 'sell' });

  // Second 1000 should have been evicted; delta(1000) = +5 preserved in baseCvd.
  assert.deepEqual(agg.getRecentBubbles(), [
    { t: 2000, price: 100, buyVol: 0, sellVol: 2 },
    { t: 3000, price: 100, buyVol: 4, sellVol: 0 },
    { t: 4000, price: 100, buyVol: 0, sellVol: 1 },
  ]);

  assert.deepEqual(agg.getCvdSeries(), [
    { t: 2000, buyVol: 0, sellVol: 2, delta: -2, cvd: 3 },
    { t: 3000, buyVol: 4, sellVol: 0, delta: 4, cvd: 7 },
    { t: 4000, buyVol: 0, sellVol: 1, delta: -1, cvd: 6 },
  ]);
});

test('heatmap-watchlist persistToDisk merges from disk so two instances do not clobber each other', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-watch-merge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let clockA = 1000;
  let clockB = 2000;
  const instA = createHeatmapWatchlist({ dataDirectory: dir, maxSymbols: 8, now: () => ++clockA });
  const instB = createHeatmapWatchlist({ dataDirectory: dir, maxSymbols: 8, now: () => ++clockB });

  instA.touchSymbol('crypto', 'XRPUSDT');
  instB.touchSymbol('crypto', 'DOGEUSDT');

  const reloaded = createHeatmapWatchlist({ dataDirectory: dir, maxSymbols: 8 });
  assert.equal(reloaded.hasSymbol('crypto', 'XRPUSDT'), true);
  assert.equal(reloaded.hasSymbol('crypto', 'DOGEUSDT'), true);
});
