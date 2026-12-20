import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWideDepthColumn, createTradeBubbleAggregator } from '../feeds/heatmap-aggregator.mjs';

test('buildWideDepthColumn builds near Float32Array column and far ±5% depth buckets', () => {
  const bids = [
    [999, 5],     // near best bid
    [960, 10],    // -4%: inside ±5%, excluded from far
    [950, 12],    // -5%: included in far (kb = Math.floor(950 / 20) = 47)
    [945, 8],     // same far bucket kb = 47 -> summed to 20
    [900, 30],    // kb = 45
  ];
  const asks = [
    [1001, 4],    // near best ask
    [1040, 9],    // +4%: inside ±5%, excluded from far
    [1050, 7],    // +5%: included in far (kb = Math.ceil(1050 / 20) = 53)
    [1055, 3],    // kb = Math.ceil(1055 / 20) = 53 -> summed to 10
    [1100, 25],   // kb = Math.ceil(1100 / 20) = 55
  ];

  const col = buildWideDepthColumn({
    bids,
    asks,
    t: 1_700_000_000_123,
    seq: 42,
    bucket: 1,
    nearLevels: 50,
    farStepMult: 20,
  });

  assert.equal(col.observed, 1_700_000_000_123);
  assert.equal(col.seq, 42);
  assert.equal(col.mid, 1000);
  assert.equal(col.kb, 950);
  assert.ok(col.v instanceof Float32Array);
  assert.equal(col.v.length, 101);
  assert.equal(col.v[999 - col.kb], 5);
  assert.equal(col.v[1001 - col.kb], 4);

  assert.deepEqual(col.far, {
    step: 20,
    bids: [
      [47, 20],
      [45, 30],
    ],
    asks: [
      [53, 10],
      [55, 25],
    ],
  });
});

test('buildWideDepthColumn accepts Map/Object books and handles empty/one-sided books', () => {
  const mapCol = buildWideDepthColumn({
    bids: new Map([[100, 2], [90, 5]]),
    asks: { 102: 3, 110: 6 },
    t: 5000,
    seq: 1,
    bucket: 1,
    nearLevels: 10,
    farStepMult: 5,
  });
  assert.equal(mapCol.mid, 101);
  assert.equal(mapCol.far.step, 5);
  assert.deepEqual(mapCol.far.bids, [[18, 5]]);
  assert.deepEqual(mapCol.far.asks, [[22, 6]]);

  const emptyCol = buildWideDepthColumn({
    bids: [[100, 2]],
    asks: [],
    t: 6000,
    seq: 2,
    bucket: 1,
  });
  assert.deepEqual(emptyCol, {
    observed: 6000,
    seq: 2,
    kb: 0,
    v: null,
    mid: NaN,
    far: null,
  });
});

test('createTradeBubbleAggregator aggregates 1s price-bucketed bubbles and CVD series', () => {
  const agg = createTradeBubbleAggregator({
    priceStepFn: () => 10,
  });

  agg.addTrade({ t: 1000.2, price: 1004, qty: 2, side: 'buy' });
  agg.addTrade({ t: 1450, price: 1008, qty: 3, side: 'ask' });
  agg.addTrade({ t: 1999, price: 1002, qty: 1.5, side: 'sell' });
  agg.addTrade({ t: 2100, price: 1015, qty: 4, side: 'bid' });
  agg.addTrade({ t: 3200, price: 1021, qty: 6, side: 'buy' });

  // Invalid trades are ignored
  assert.equal(agg.addTrade({ t: NaN, price: 1000, qty: 1, side: 'buy' }), null);
  assert.equal(agg.addTrade({ t: 3500, price: 1000, qty: 0, side: 'buy' }), null);
  assert.equal(agg.addTrade({ t: 3500, price: 1000, qty: 1, side: 'unknown' }), null);

  assert.deepEqual(agg.getRecentBubbles(), [
    { t: 1000, price: 1000, buyVol: 5, sellVol: 1.5 },
    { t: 2000, price: 1010, buyVol: 0, sellVol: 4 },
    { t: 3000, price: 1020, buyVol: 6, sellVol: 0 },
  ]);

  assert.deepEqual(agg.getRecentBubbles({ fromMs: 1500, toMs: 3000 }), [
    { t: 2000, price: 1010, buyVol: 0, sellVol: 4 },
    { t: 3000, price: 1020, buyVol: 6, sellVol: 0 },
  ]);

  assert.deepEqual(agg.getCvdSeries(), [
    { t: 1000, buyVol: 5, sellVol: 1.5, delta: 3.5, cvd: 3.5 },
    { t: 2000, buyVol: 0, sellVol: 4, delta: -4, cvd: -0.5 },
    { t: 3000, buyVol: 6, sellVol: 0, delta: 6, cvd: 5.5 },
  ]);
});

test('createTradeBubbleAggregator.flushSecond removes old seconds and preserves CVD continuity', () => {
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 5 });

  agg.addTrade({ t: 1000, price: 101, qty: 10, side: 'buy' });
  agg.addTrade({ t: 2000, price: 106, qty: 3, side: 'sell' });
  agg.addTrade({ t: 3000, price: 111, qty: 5, side: 'buy' });

  const flushed = agg.flushSecond(2000);
  assert.deepEqual(flushed, [
    { t: 1000, price: 100, buyVol: 10, sellVol: 0 },
  ]);

  assert.deepEqual(agg.getRecentBubbles(), [
    { t: 2000, price: 105, buyVol: 0, sellVol: 3 },
    { t: 3000, price: 110, buyVol: 5, sellVol: 0 },
  ]);

  assert.deepEqual(agg.getCvdSeries(), [
    { t: 2000, buyVol: 0, sellVol: 3, delta: -3, cvd: 7 },
    { t: 3000, buyVol: 5, sellVol: 0, delta: 5, cvd: 12 },
  ]);

  assert.deepEqual(agg.getCvdSeries({ fromMs: 3000 }), [
    { t: 3000, buyVol: 5, sellVol: 0, delta: 5, cvd: 12 },
  ]);
});
