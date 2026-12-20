import assert from 'node:assert/strict';
import test from 'node:test';
import { bucketPrice } from 'openalgo-charts/profile';
import { createFootprintProcessor, createHeatmapProcessor } from '../feeds/orderflow.mjs';

test('#10 mergeBarsForTimeframe looks up bucketed high/low cells and sorts cells descending', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    tickSize: 10,
    maxTicks: 2,
  });

  // 1500 and 1560 are in the same 5m bar (1500). 1800 is in the next 5m bar and evicts 1500/1560 from tickBuffer.
  proc.mergeHistoricalTicks([
    { time: 1500, id: 1, price: 50004, qty: 2, side: 'ask' },
    { time: 1501, id: 2, price: 49991, qty: 3, side: 'bid' },
    { time: 1560, id: 3, price: 50003, qty: 5, side: 'bid' }, // same bucket (50000) as 50004
    { time: 1561, id: 4, price: 49992, qty: 4, side: 'ask' }, // same bucket (49990) as 49991
    { time: 1800, id: 5, price: 50010, qty: 1, side: 'ask' },
    { time: 1801, id: 6, price: 50020, qty: 1, side: 'ask' },
  ]);

  const bars5m = proc.reaggregate('5m');
  assert.equal(bars5m.length, 2);

  const merged = bars5m[0];
  assert.equal(merged.time, 1500);
  // Descending cell price order (matches materializeBucket)
  assert.ok(merged.cells.length >= 2);
  for (let i = 1; i < merged.cells.length; i++) {
    assert.ok(merged.cells[i - 1].price > merged.cells[i].price, 'cells must be sorted descending by price');
  }

  const highBucket = bucketPrice(merged.high, merged.rowSize);
  const lowBucket = bucketPrice(merged.low, merged.rowSize);
  const expectedHighCell = merged.cells.find(c => c.price === highBucket);
  const expectedLowCell = merged.cells.find(c => c.price === lowBucket);

  assert.deepEqual(merged.auction, {
    highBid: expectedHighCell.bidVol,
    highAsk: expectedHighCell.askVol,
    lowBid: expectedLowCell.bidVol,
    lowAsk: expectedLowCell.askVol,
  });
  // Specifically, highBucket aggregated both 1500 (ask 2) and 1560 (bid 5)
  assert.equal(merged.auction.highBid, 5);
  assert.equal(merged.auction.highAsk, 2);
  // lowBucket aggregated both 1500 (bid 3) and 1560 (ask 4)
  assert.equal(merged.auction.lowBid, 3);
  assert.equal(merged.auction.lowAsk, 4);
});

test('#11 unclassified (side missing) ticks in mergeHistoricalTicks do not bias askVol or delta', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  const bars = proc.mergeHistoricalTicks([
    { time: 1680, id: 1, price: 50000, qty: 10 },
    { time: 1681, id: 2, price: 50005, qty: 4, side: 'unknown' },
    { time: 1682, id: 3, price: 50000, qty: 2, side: 'ask' },
    { time: 1683, id: 4, price: 50000, qty: 5, side: 'bid' },
  ]);

  assert.equal(bars.length, 1);
  assert.equal(bars[0].delta, -3); // +2 ask - 5 bid; unclassified 10 and 4 excluded
  const totalAsk = bars[0].cells.reduce((s, c) => s + c.askVol, 0);
  const totalBid = bars[0].cells.reduce((s, c) => s + c.bidVol, 0);
  assert.equal(totalAsk, 2);
  assert.equal(totalBid, 5);
});

test('#12 KR numeric id does not crash .slice and mixed numeric vs KR-string ids compare consistently', () => {
  const proc = createFootprintProcessor({
    market: 'kr',
    interval: '1m',
  });

  // Numeric ids in KR market must not throw TypeError: tick.id.slice is not a function
  assert.doesNotThrow(() => {
    proc.processPublicPrints([
      { time: 1700, price: 100, qty: 1, id: 12345 },
      { time: 1701, price: 105, qty: 1, id: 12346 },
    ]);
  });

  // Mixed numeric -> KR-string ids must not drop the KR-string ticks
  proc.processPublicPrints([
    { time: 1702, price: 105, qty: 1, id: '2026-11-25-0000000000000001' },
    { time: 1703, price: 110, qty: 1, id: '2026-11-25-0000000000000002' },
    { time: 1704, price: 115, qty: 2, id: '2026-11-25-0000000000000004' },
  ]);

  const bars = proc.getFootprints();
  assert.equal(bars.length, 1);
  assert.equal(bars[0].tradeCount, 2);
  assert.equal(bars[0].delta, 3);
});

test('#13 resyncRequired resets cursors and rebuilds candleBuckets for lower-time/id new stream', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  proc.processLiveTrades([
    { time: 2040, id: 100, price: 50000, qty: 5, side: 'ask' },
  ]);
  assert.equal(proc.getFootprints().length, 1);
  assert.equal(proc.getCandles().length, 1);
  assert.equal(proc.getLastTime(), 2040);

  // Resync with an earlier time and smaller id
  proc.processLiveTrades(
    [
      { time: 1800, id: 1, price: 49500, qty: 3, side: 'bid' },
    ],
    { resyncRequired: true },
  );

  assert.equal(proc.getLastTime(), 1800);
  assert.equal(proc.getLastPrintId(), 1);
  assert.deepEqual(proc.getFootprints().map(b => b.time), [1800]);
  assert.equal(proc.getFootprints()[0].delta, -3);

  const candles = proc.getCandles();
  assert.equal(candles.length, 1);
  const candleBar = candles[0].bar ?? candles[0];
  assert.equal(candleBar.time, 1800);
  assert.equal(candleBar.volume, 3);
});

test('FP-ORDERFLOW-SEAM #1: processLiveTrades ingests unseen tick with tick.time < lastTime into footprint and deduplicates merged ticks', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  // Backfill merges up to time=1860 (id=100)
  proc.mergeHistoricalTicks([
    { time: 1800, id: 90, price: 50000, qty: 2, side: 'ask' },
    { time: 1860, id: 100, price: 50010, qty: 3, side: 'ask' },
  ]);
  assert.equal(proc.getLastTime(), 1860);

  // Live ticks arrive around the merge boundary (time < lastTime=1860):
  // - id=90 at 1800 is a duplicate of backfill -> must NOT double-count
  // - id=95 at 1810 is unseen -> MUST be ingested into bar 1800 footprint & candles
  proc.processLiveTrades([
    { time: 1800, id: 90, price: 50000, qty: 2, side: 'ask' },
    { time: 1810, id: 95, price: 50005, qty: 4, side: 'bid' },
  ]);

  const bars = proc.getFootprints();
  assert.equal(bars.length, 2);
  assert.equal(bars[0].time, 1800);
  assert.equal(bars[0].tradeCount, 2);
  assert.equal(bars[0].delta, -2); // +2 ask - 4 bid
  assert.equal(proc.getLastTime(), 1860);

  const bar1800Vol = bars[0].cells.reduce((s, c) => s + c.askVol + c.bidVol, 0);
  assert.equal(bar1800Vol, 6); // 2 + 4, not 8
  const candle1800 = proc.getCandles().find(c => (c.bar ?? c).time === 1800);
  assert.ok(candle1800);
});

test('FP-ORDERFLOW-SEAM #2: DEFAULT_MAX_TICKS is 20_000 and maxTicks: 120_000 retains >20k ticks', () => {
  const makeTicks = (count) => Array.from({ length: count }, (_, i) => ({
    time: 1_700_000_000 + Math.floor(i / 50) * 60 + (i % 50),
    id: i + 1,
    price: 50000 + (i % 10),
    qty: 1,
    side: i % 2 === 0 ? 'ask' : 'bid',
  }));
  const ticks = makeTicks(25_000);

  const defaultProc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });
  defaultProc.mergeHistoricalTicks(ticks);
  assert.equal(defaultProc.getTicks().length, 20_000);

  const expandedProc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 120_000,
  });
  expandedProc.mergeHistoricalTicks(ticks);
  assert.equal(expandedProc.getTicks().length, 25_000);
});

test('FP-ORDERFLOW-SEAM #3: empty partialTimes during intermediate streaming flushes preserves storedPartialTimes', () => {
  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
  });

  // First chunk marks bar 1800 as partial
  proc.mergeHistoricalTicks(
    [{ time: 1800, id: 1, price: 50000, qty: 1, side: 'ask' }],
    { partialTimes: new Set([1800]) },
  );
  assert.equal(proc.getFootprints()[0].partial, true);

  // Intermediate streaming flush with omitted or empty partialTimes must NOT wipe bar 1800 partial flag
  proc.mergeHistoricalTicks([{ time: 1860, id: 2, price: 50010, qty: 2, side: 'bid' }]);
  proc.mergeHistoricalTicks([{ time: 1865, id: 3, price: 50012, qty: 1, side: 'ask' }], { partialTimes: new Set() });
  assert.equal(proc.getFootprints()[0].partial, true);

  // preservePartialTimes: true accumulates partialTimes
  proc.mergeHistoricalTicks(
    [{ time: 1920, id: 4, price: 50020, qty: 1, side: 'ask' }],
    { partialTimes: new Set([1920]), preservePartialTimes: true },
  );
  assert.equal(proc.getFootprints()[0].partial, true);
  assert.equal(proc.getFootprints()[2].partial, true);

  // preservePartialTimes: false with empty partialTimes explicitly clears
  proc.mergeHistoricalTicks([], { partialTimes: new Set(), preservePartialTimes: false });
  assert.equal(proc.getFootprints()[0].partial, undefined);
  assert.equal(proc.getFootprints()[2].partial, undefined);
});

test('ENG-M9-ORDERFLOW-M9: createHeatmapProcessor uses toPrecision(12) for bucket step matching heatmap-aggregator', () => {
  const proc = createHeatmapProcessor({ market: 'crypto' });
  proc.push({
    bids: [[100.123456789, 2], [100, 3]],
    asks: [[101, 2], [102, 3]],
  }, 1_700_000_000_000);

  assert.equal(proc.getBucket(), 0.123456789);
});
