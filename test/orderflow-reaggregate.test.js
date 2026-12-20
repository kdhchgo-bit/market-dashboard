import assert from 'node:assert/strict';
import test from 'node:test';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';

test('createFootprintProcessor buffers normalized ticks and enforces maxTicks', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 3,
  });

  proc.processLiveTrades([
    { time: 1680, id: 1, price: 50000, qty: 1, side: 'ask' },
    { time: 1685, id: 2, price: 50005, qty: 2 },
    { time: 1690, id: 3, price: 50002, qty: 3, side: 'bid' },
    { time: 1695, id: 4, price: 50008, qty: 4, side: 'ask' },
  ]);

  const ticks = proc.getTicks();
  assert.equal(ticks.length, 3);
  assert.deepEqual(
    ticks.map(t => t.id),
    [2, 3, 4],
  );
  for (const t of ticks) {
    assert.deepEqual(Object.keys(t).sort(), ['id', 'price', 'qty', 'side', 'time']);
    assert.ok(t.side === 'ask' || t.side === 'bid');
  }
});

test('mergeHistoricalTicks bypasses lastTime guard, deduplicates by (time, id), and marks partial bars', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  // Live ticks arrive first at 1740s..1750s
  proc.processLiveTrades([
    { time: 1740, id: 10, price: 50010, qty: 2, side: 'ask' },
    { time: 1750, id: 11, price: 50012, qty: 1, side: 'bid' },
  ]);
  assert.equal(proc.getLastTime(), 1750);
  assert.equal(proc.getFootprints().length, 1);

  // Backfill older ticks (1620s, 1680s) plus an overlapping tick (1740s, id: 10)
  const bars = proc.mergeHistoricalTicks(
    [
      { time: 1685, id: 6, price: 50005, qty: 3, side: 'bid' },
      { time: 1620, id: 1, price: 50000, qty: 4, side: 'ask' },
      { time: 1680, id: 5, price: 50002, qty: 2, side: 'ask' },
      { time: 1740, id: 10, price: 50010, qty: 2, side: 'ask' }, // duplicate of live tick
      { time: 1620, id: 1, price: 50000, qty: 4, side: 'ask' }, // duplicate within batch
    ],
    { partialTimes: new Set([1680]) },
  );

  assert.equal(bars.length, 3);
  assert.deepEqual(bars.map(b => b.time), [1620, 1680, 1740]);

  // Complete bars do not have partial=true
  assert.equal(bars[0].partial, undefined);
  assert.equal(bars[0].tradeCount, 1);
  assert.equal(bars[0].delta, 4);

  // Partial bar is marked partial=true
  assert.equal(bars[1].partial, true);
  assert.equal(bars[1].tradeCount, 2);
  assert.equal(bars[1].delta, -1); // +2 - 3

  // Live bar was not double-counted
  assert.equal(bars[2].partial, undefined);
  assert.equal(bars[2].tradeCount, 2);
  assert.equal(bars[2].delta, 1); // +2 - 1
});

test('mergeHistoricalTicks retains >= 260 backfilled bars by default and respects maxFootprints', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  const ticks = [];
  const start = 1700000040; // aligned to 60s
  for (let i = 0; i < 320; i++) {
    ticks.push({
      time: start + i * 60,
      id: i + 1,
      price: 50000 + (i % 5),
      qty: 1,
      side: i % 2 === 0 ? 'ask' : 'bid',
    });
  }

  const bars = proc.mergeHistoricalTicks(ticks);
  assert.equal(bars.length, 320);

  const capped = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxFootprints: 100,
  });
  const cappedBars = capped.mergeHistoricalTicks(ticks);
  assert.equal(cappedBars.length, 100);
  assert.equal(cappedBars[0].time, start + 220 * 60);
});

test('reaggregate recalculates footprints for new interval without re-downloading and preserves partial status', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  // 1500 is aligned to both 1m and 5m (300s)
  proc.mergeHistoricalTicks(
    [
      { time: 1500, id: 1, price: 50000, qty: 2, side: 'ask' },
      { time: 1560, id: 2, price: 50010, qty: 1, side: 'bid' },
      { time: 1620, id: 3, price: 50020, qty: 3, side: 'ask' },
      { time: 1800, id: 4, price: 50030, qty: 5, side: 'bid' },
    ],
    { partialTimes: new Set([1560]) },
  );

  assert.equal(proc.getFootprints().length, 4);

  // Reaggregate 1m -> 5m
  const bars5m = proc.reaggregate('5m');
  assert.equal(bars5m.length, 2);
  assert.deepEqual(bars5m.map(b => b.time), [1500, 1800]);
  assert.equal(bars5m[0].tradeCount, 3);
  assert.equal(bars5m[0].delta, 4); // +2 - 1 + 3
  assert.equal(bars5m[0].partial, true); // 1560 is inside 1500..1799
  assert.equal(bars5m[1].tradeCount, 1);
  assert.equal(bars5m[1].delta, -5);
  assert.equal(bars5m[1].partial, undefined);

  // Subsequent live trade at 1860s aggregates into the 1800s 5m bar
  proc.processLiveTrades([
    { time: 1860, id: 5, price: 50035, qty: 2, side: 'ask' },
  ]);
  const afterLive = proc.getFootprints();
  assert.equal(afterLive.length, 2);
  assert.equal(afterLive[1].time, 1800);
  assert.equal(afterLive[1].tradeCount, 2);
  assert.equal(afterLive[1].delta, -3);

  // Reaggregate 5m -> 1m
  const bars1m = proc.reaggregate('1m');
  assert.equal(bars1m.length, 5);
  assert.deepEqual(bars1m.map(b => b.time), [1500, 1560, 1620, 1800, 1860]);
  assert.equal(bars1m[1].partial, true);
  assert.equal(bars1m[4].delta, 2);
});

test('restartFootprint clears buffered ticks', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  proc.processLiveTrades([
    { time: 1680, id: 1, price: 50000, qty: 1, side: 'ask' },
  ]);
  assert.equal(proc.getTicks().length, 1);

  proc.restartFootprint();
  assert.equal(proc.getTicks().length, 0);
  assert.equal(proc.reaggregate('5m').length, 0);
});
