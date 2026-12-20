import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeAutoRowTicks,
  createRawTickCache,
  reaggregateFromRawTicks,
  reaggregateFootprintBars,
} from '../src/footprint-calc.js';

test('computeAutoRowTicks falls back to minTicks on empty bars or invalid tickSize', () => {
  assert.equal(computeAutoRowTicks([], 0.5), 1);
  assert.equal(computeAutoRowTicks(null, 0.5, { minTicks: 3 }), 3);
  assert.equal(computeAutoRowTicks([{ high: 105, low: 100, close: 102 }], 0), 1);
  assert.equal(computeAutoRowTicks([{ high: 105, low: 100, close: 102 }], -1, { minTicks: 2 }), 2);
  assert.equal(computeAutoRowTicks([{ high: 105, low: 100, close: 102 }], Number.NaN, { minTicks: 4 }), 4);
});

test('computeAutoRowTicks computes True Range / ATR and clamps to [minTicks, maxTicks]', () => {
  // Bar 0: TR = 110 - 100 = 10, close = 108
  // Bar 1: gap up -> high=120, low=115, prevClose=108 => TR = max(5, |120-108|=12, |115-108|=7) = 12
  // Avg TR = (10 + 12) / 2 = 11; (11 * 0.2) / 0.5 = 4.4 -> round = 4
  const bars = [
    { high: 110, low: 100, close: 108 },
    { high: 120, low: 115, close: 118 },
  ];
  assert.equal(computeAutoRowTicks(bars, 0.5), 4);

  // Clamping to maxTicks and minTicks
  assert.equal(computeAutoRowTicks(bars, 0.001, { maxTicks: 25 }), 25);
  assert.equal(computeAutoRowTicks(bars, 100, { minTicks: 2 }), 2);
});

test('computeAutoRowTicks uses Wilder smoothing when bars exceed atrPeriod and supports cell-only bars', () => {
  // 5 bars with constant TR = 10, then 1 bar with TR = 20, atrPeriod = 3
  // First 3 TRs: [10, 10, 10] -> initial ATR = 10
  // Bar 3 (TR=10): (10*2 + 10)/3 = 10
  // Bar 4 (TR=20): (10*2 + 20)/3 = 13.3333...
  // (13.3333 * 0.2) / 0.5 = 5.3333 -> round = 5
  const bars = [
    { high: 110, low: 100, close: 105 },
    { high: 110, low: 100, close: 105 },
    { high: 110, low: 100, close: 105 },
    { high: 110, low: 100, close: 105 },
    { high: 120, low: 100, close: 110 },
  ];
  assert.equal(computeAutoRowTicks(bars, 0.5, { atrPeriod: 3 }), 5);

  // Cell-only bars (no high/low)
  const cellBars = [
    { cells: [{ price: 100, bidVol: 1, askVol: 1 }, { price: 110, bidVol: 2, askVol: 3 }] },
  ];
  // TR = 10, (10 * 0.2) / 0.5 = 4
  assert.equal(computeAutoRowTicks(cellBars, 0.5), 4);
});

test('createRawTickCache maintains non-decreasing time and trims oldest beyond maxTicks', () => {
  const cache = createRawTickCache({ maxTicks: 4 });
  assert.equal(cache.size(), 0);

  cache.append([
    { time: 100, price: 10, qty: 1, side: 'ask' },
    { time: 120, price: 12, qty: 2, side: 'bid' },
  ]);
  assert.equal(cache.size(), 2);

  // Out-of-order / backfill batch + equal timestamp
  cache.append([
    { time: 110, price: 11, qty: 1, side: 'ask' },
    { time: 100, price: 10.5, qty: 3, side: 'bid' },
    { time: 130, price: 13, qty: 4, side: 'ask' },
  ]);

  assert.equal(cache.size(), 4);
  const all = cache.getAll();
  assert.deepEqual(
    all.map(t => t.time),
    [100, 110, 120, 130],
  );
  // First 100 was trimmed; remaining 100 is the second one (price 10.5)
  assert.equal(all[0].price, 10.5);

  // Mutating returned array does not affect internal cache
  all.pop();
  assert.equal(cache.size(), 4);

  cache.clear();
  assert.equal(cache.size(), 0);
  assert.deepEqual(cache.getAll(), []);
});

test('reaggregateFromRawTicks aggregates unsorted ticks into interval bars with rowTicks and minTradeSize', () => {
  assert.deepEqual(reaggregateFromRawTicks([], { intervalSec: 60, tickSize: 1 }), []);

  const rawTicks = [
    { time: 125, price: 103, qty: 5, side: 'ask' },
    { time: 60, price: 100, qty: 2, side: 'bid' },
    { time: 75, price: 101, qty: 1, side: 'ask' }, // below minTradeSize=2
    { time: 80, price: 101, qty: 4, side: 'ask' },
  ];

  const bars = reaggregateFromRawTicks(rawTicks, {
    intervalSec: 60,
    tickSize: 1,
    rowTicks: 2,
    minTradeSize: 2,
  });

  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, 60);
  assert.equal(bars[0].rowSize, 2);
  assert.equal(bars[0].delta, 2); // +4 (ask) - 2 (bid), qty=1 ignored
  assert.equal(bars[0].tradeCount, 2);
  assert.equal(bars[0].open, 100);
  assert.equal(bars[0].high, 101);
  assert.equal(bars[0].low, 100);
  assert.equal(bars[0].close, 101);

  assert.equal(bars[1].time, 120);
  assert.equal(bars[1].delta, 5);
  assert.equal(bars[1].tradeCount, 1);
});

test('reaggregateFromRawTicks validates intervalSec and tickSize', () => {
  const ticks = [{ time: 60, price: 100, qty: 1, side: 'ask' }];
  assert.throws(() => reaggregateFromRawTicks(ticks, { intervalSec: 0, tickSize: 1 }), RangeError);
  assert.throws(() => reaggregateFromRawTicks(ticks, { intervalSec: 60, tickSize: 0 }), RangeError);
});

test('reaggregateFootprintBars regroups rows, filters cells by minTradeSize, and preserves partial metadata', () => {
  const emptyRes = reaggregateFootprintBars([], { rowSizeMode: 'auto', tickSize: 1 });
  assert.deepEqual(emptyRes, { bars: [], effectiveRowTicks: 1 });

  const bars = [
    {
      time: 60,
      rowSize: 1,
      open: 100,
      high: 110,
      low: 100,
      close: 108,
      delta: 5,
      partial: true,
      cells: [
        { price: 100, bidVol: 3, askVol: 1 },
        { price: 101, bidVol: 1, askVol: 6 },
        { price: 102, bidVol: 1, askVol: 1 },
      ],
    },
    {
      time: 120,
      rowSize: 1,
      open: 108,
      high: 118,
      low: 108,
      close: 115,
      delta: 4,
      cells: [
        { price: 108, bidVol: 2, askVol: 6 },
      ],
    },
  ];

  // Auto mode: TRs are [10, 10], ATR=10, (10*0.2)/1 = 2 -> effectiveRowTicks = 2
  const autoRes = reaggregateFootprintBars(bars, {
    rowSizeMode: 'auto',
    tickSize: 1,
    minTradeSize: 3,
  });

  assert.equal(autoRes.effectiveRowTicks, 2);
  assert.equal(autoRes.bars.length, 2);

  // Bar 0: grouped to rowSize=2:
  // price 100 & 101 bucket together (bucket 100: bidVol=4, askVol=7), price 102 (bucket 102: bidVol=1, askVol=1)
  // After minTradeSize=3: bucket 102 dropped; bucket 100 has bidVol=4, askVol=7 -> delta = 3
  assert.equal(autoRes.bars[0].rowSize, 2);
  assert.equal(autoRes.bars[0].partial, true);
  assert.deepEqual(autoRes.bars[0].cells, [{ price: 100, bidVol: 4, askVol: 7 }]);
  assert.equal(autoRes.bars[0].delta, 3);

  // Bar 1: partial remains undefined
  assert.equal(autoRes.bars[1].partial, undefined);
  assert.deepEqual(autoRes.bars[1].cells, [{ price: 108, bidVol: 0, askVol: 6 }]);
  assert.equal(autoRes.bars[1].delta, 6);

  // Manual mode with rowTicks=1 and minTradeSize=0 keeps cells intact
  const manualRes = reaggregateFootprintBars(bars, {
    rowSizeMode: 'manual',
    rowTicks: 1,
    tickSize: 1,
    minTradeSize: 0,
  });
  assert.equal(manualRes.effectiveRowTicks, 1);
  assert.equal(manualRes.bars[0].cells.length, 3);
  assert.equal(manualRes.bars[0].delta, 5);
  assert.equal(manualRes.bars[0].partial, true);
});

test('createRawTickCache setBars/hasTicks and reaggregateFromRawTicks cache input alignment', () => {
  const cache = createRawTickCache();
  assert.equal(cache.hasTicks(), false);

  // Bars with embedded rawTicks / ticks populate the cache
  cache.setBars([
    {
      time: 60,
      rawTicks: [
        { time: 60, price: 100, qty: 2, side: 'bid' },
        { time: 75, price: 101, qty: 5, side: 'ask' },
      ],
    },
    {
      time: 120,
      ticks: [{ time: 125, price: 102, qty: 3, side: 'ask' }],
    },
  ]);
  assert.equal(cache.hasTicks(), true);
  assert.equal(cache.size(), 3);

  // reaggregateFromRawTicks accepts rawTickCache directly and aggPeriodSec alias
  const bars = reaggregateFromRawTicks(cache, {
    aggPeriodSec: 60,
    tickSize: 1,
    rowTicks: 1,
    minTradeSize: 0,
  });
  assert.equal(Array.isArray(bars), true);
  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, 60);
  assert.equal(bars[0].delta, 3);
  assert.equal(bars[1].time, 120);
  assert.equal(bars[1].delta, 3);

  // Pre-aggregated bars without rawTicks/ticks clear the cache cleanly
  cache.setBars([{ time: 60, cells: [{ price: 100, bidVol: 1, askVol: 2 }] }]);
  assert.equal(cache.hasTicks(), false);
  assert.equal(cache.size(), 0);
  assert.deepEqual(reaggregateFromRawTicks(cache, { intervalSec: 60, tickSize: 1 }), []);
});
