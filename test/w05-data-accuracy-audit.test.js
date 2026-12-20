import test from 'node:test';
import assert from 'node:assert/strict';

import { bucketPrice } from 'openalgo-charts/profile';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';
import {
  computeBarPocAndValueArea,
  computeFootprintSummary,
  reaggregateFootprint,
  reaggregateFootprintBars,
} from '../src/footprint-calc.js';
import { computeTpoSessions } from '../src/tpo-calc.js';
import {
  buildWideDepthColumn,
  createTradeBubbleAggregator,
  reconstructDepthRecords,
} from '../feeds/heatmap-aggregator.mjs';
import { bookToColumn } from '../vendor/open-dom-heatmap/book.js';
import { aggregateTradesToBubbles, deriveCvdFromBubbles } from '../src/heatmap-pro/adapter.js';
import { candleStart, candleEnd, timeframe } from '../src/markets.js';

const EPS = 1e-9;

function independentFootprintFromRaw(rawTrades, barSec, rowSize) {
  const byBar = new Map();
  const sorted = [...rawTrades].sort((a, b) => a.time - b.time || Number(a.id) - Number(b.id));
  for (const t of sorted) {
    const barTime = Math.floor(t.time / barSec) * barSec;
    let bar = byBar.get(barTime);
    if (!bar) {
      bar = {
        time: barTime,
        open: t.price,
        high: t.price,
        low: t.price,
        close: t.price,
        volume: 0,
        bidVol: 0,
        askVol: 0,
        delta: 0,
        minDelta: 0,
        maxDelta: 0,
        tradeCount: 0,
        cells: new Map(),
      };
      byBar.set(barTime, bar);
    }
    if (t.price > bar.high) bar.high = t.price;
    if (t.price < bar.low) bar.low = t.price;
    bar.close = t.price;
    bar.volume += t.qty;
    bar.tradeCount += 1;

    const px = bucketPrice(t.price, rowSize);
    let cell = bar.cells.get(px);
    if (!cell) {
      cell = { price: px, bidVol: 0, askVol: 0 };
      bar.cells.set(px, cell);
    }
    if (t.side === 'ask') {
      cell.askVol += t.qty;
      bar.askVol += t.qty;
      bar.delta += t.qty;
    } else if (t.side === 'bid') {
      cell.bidVol += t.qty;
      bar.bidVol += t.qty;
      bar.delta -= t.qty;
    }
    if (bar.delta < bar.minDelta) bar.minDelta = bar.delta;
    if (bar.delta > bar.maxDelta) bar.maxDelta = bar.delta;
  }

  for (const bar of byBar.values()) {
    const sortedCells = [...bar.cells.values()].sort((a, b) => b.price - a.price);
    let pocPrice = null;
    let pocVol = -1;
    for (const c of sortedCells) {
      const v = c.bidVol + c.askVol;
      if (v > pocVol) {
        pocVol = v;
        pocPrice = c.price;
      }
    }
    bar.pocPrice = pocPrice;
    bar.pocVol = pocVol;
  }
  return byBar;
}

function independentTpoSingleSession(bars, sessionStart, blockSec, priceStep, valueAreaPct = 0.7, ibPeriods = 2) {
  const periods = new Map();
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  for (const b of bars) {
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
    volume += b.volume;
    const pIdx = Math.max(0, Math.floor((b.time - sessionStart) / blockSec));
    const cur = periods.get(pIdx);
    if (!cur) periods.set(pIdx, { high: b.high, low: b.low });
    else {
      if (b.high > cur.high) cur.high = b.high;
      if (b.low < cur.low) cur.low = b.low;
    }
  }
  const rowCounts = new Map();
  for (const p of periods.values()) {
    const lo = Math.floor(p.low / priceStep + EPS);
    const hi = Math.floor(p.high / priceStep + EPS);
    for (let idx = lo; idx <= hi; idx++) {
      rowCounts.set(idx, (rowCounts.get(idx) ?? 0) + 1);
    }
  }
  const rows = [...rowCounts.entries()]
    .map(([idx, count]) => ({ idx, price: Number((idx * priceStep).toPrecision(12)), count }))
    .sort((a, b) => b.idx - a.idx);

  const mid = (high + low) / 2;
  let pocIdx = 0;
  let bestCount = -1;
  let bestDist = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const dist = Math.abs(rows[i].price - mid);
    if (rows[i].count > bestCount || (rows[i].count === bestCount && dist < bestDist - EPS)) {
      pocIdx = i;
      bestCount = rows[i].count;
      bestDist = dist;
    }
  }
  const totalTpo = rows.reduce((s, r) => s + r.count, 0);
  const target = totalTpo * valueAreaPct;
  let vaCount = rows[pocIdx].count;
  let top = pocIdx;
  let bottom = pocIdx;
  let up = pocIdx - 1;
  let down = pocIdx + 1;
  while (vaCount < target && (up >= 0 || down < rows.length)) {
    const uC = up >= 0 ? rows[up].count : -1;
    const dC = down < rows.length ? rows[down].count : -1;
    let pickUp;
    if (uC > dC) pickUp = true;
    else if (dC > uC) pickUp = false;
    else {
      const uNext = up - 1 >= 0 ? rows[up - 1].count : 0;
      const dNext = down + 1 < rows.length ? rows[down + 1].count : 0;
      pickUp = uNext !== dNext
        ? uNext > dNext
        : Math.abs(rows[up].price - mid) <= Math.abs(rows[down].price - mid);
    }
    if (pickUp) {
      vaCount += rows[up].count;
      top = up--;
    } else {
      vaCount += rows[down].count;
      bottom = down++;
    }
  }
  const ibEnd = sessionStart + ibPeriods * blockSec;
  let ibHigh = -Infinity;
  let ibLow = Infinity;
  for (const b of bars) {
    if (b.time < ibEnd) {
      if (b.high > ibHigh) ibHigh = b.high;
      if (b.low < ibLow) ibLow = b.low;
    }
  }
  return {
    totalTpo,
    volume,
    poc: rows[pocIdx].price,
    vah: rows[top].price,
    val: rows[bottom].price,
    ibHigh,
    ibLow,
  };
}

test('W05-1: Footprint cell totals, delta, min/max delta, POC, volume, and candle match independent raw-trade calculation', () => {
  const rawTrades = [
    { time: 600, price: 100.2, qty: 4.5, side: 'ask', id: 1 },
    { time: 610, price: 100.8, qty: 7.0, side: 'bid', id: 2 },
    { time: 620, price: 101.1, qty: 12.0, side: 'ask', id: 3 },
    { time: 635, price: 101.4, qty: 3.5, side: 'bid', id: 4 },
    { time: 650, price: 99.6, qty: 2.0, side: 'bid', id: 5 },
    { time: 660, price: 102.2, qty: 8.0, side: 'ask', id: 6 },
    { time: 680, price: 102.4, qty: 5.0, side: 'ask', id: 7 },
    { time: 700, price: 101.9, qty: 6.0, side: 'bid', id: 8 },
  ];

  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1 });
  proc.mergeHistoricalTicks(rawTrades);

  const expected = independentFootprintFromRaw(rawTrades, 60, 1);
  const fps = proc.getFootprints();
  const candles = proc.getCandles();
  const summary = computeFootprintSummary(fps, { cvdReset: 'none' });

  assert.equal(fps.length, expected.size);
  assert.equal(candles.length, expected.size);

  let runningCvd = 0;
  for (let i = 0; i < fps.length; i++) {
    const fp = fps[i];
    const exp = expected.get(fp.time);
    const candle = candles[i];
    const sumRow = summary[i];
    const pocInfo = computeBarPocAndValueArea(fp);

    const cellBid = fp.cells.reduce((s, c) => s + c.bidVol, 0);
    const cellAsk = fp.cells.reduce((s, c) => s + c.askVol, 0);
    const cellTotal = cellBid + cellAsk;

    assert.ok(Math.abs(cellBid - exp.bidVol) < EPS);
    assert.ok(Math.abs(cellAsk - exp.askVol) < EPS);
    assert.ok(Math.abs(cellTotal - exp.volume) < EPS);
    assert.ok(Math.abs(fp.delta - exp.delta) < EPS);
    assert.ok(Math.abs(fp.minDelta - exp.minDelta) < EPS);
    assert.ok(Math.abs(fp.maxDelta - exp.maxDelta) < EPS);
    assert.equal(fp.tradeCount, exp.tradeCount);
    assert.equal(fp.open, exp.open);
    assert.equal(fp.high, exp.high);
    assert.equal(fp.low, exp.low);
    assert.equal(fp.close, exp.close);
    assert.equal(pocInfo.pocPrice, exp.pocPrice);
    assert.ok(Math.abs(pocInfo.pocVolume - exp.pocVol) < EPS);

    assert.equal(candle.open, exp.open);
    assert.equal(candle.high, exp.high);
    assert.equal(candle.low, exp.low);
    assert.equal(candle.close, exp.close);
    assert.ok(Math.abs(candle.volume - exp.volume) < EPS);

    runningCvd += exp.delta;
    assert.ok(Math.abs(sumRow.volume - exp.volume) < EPS);
    assert.ok(Math.abs(sumRow.delta - exp.delta) < EPS);
    assert.ok(Math.abs(sumRow.cvd - runningCvd) < EPS);
    assert.equal(sumRow.poc, exp.pocPrice);
  }
});

test('W05-2: Backfill + live overlap deduplicates exact and sub-second-skewed IDs and keeps candle OHLC/volume synchronized', () => {
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1 });

  // Live ticks arrive first for bar 600
  proc.processLiveTrades([
    { time: 630.25, price: 105, qty: 2, side: 'ask', id: 105 },
    { time: 640.75, price: 108, qty: 3, side: 'bid', id: 106 },
  ]);

  // Backfill arrives with earlier ticks AND overlapping id 105 (integer-second timestamp)
  proc.mergeHistoricalTicks([
    { time: 610, price: 100, qty: 5, side: 'ask', id: 103 },
    { time: 620, price: 102, qty: 4, side: 'bid', id: 104 },
    { time: 630, price: 105, qty: 2, side: 'ask', id: 105 }, // duplicate of live id 105
  ]);

  const fp = proc.getFootprints()[0];
  const candle = proc.getCandles()[0];
  const cellVol = fp.cells.reduce((s, c) => s + c.bidVol + c.askVol, 0);

  // Chronological unique trades: 103(+5), 104(-4), 105(+2), 106(-3) -> vol=14, delta=0, minDelta=0, maxDelta=5
  assert.equal(fp.open, 100);
  assert.equal(fp.high, 108);
  assert.equal(fp.low, 100);
  assert.equal(fp.close, 108);
  assert.equal(fp.tradeCount, 4);
  assert.equal(cellVol, 14);
  assert.equal(fp.delta, 0);
  assert.equal(fp.minDelta, 0);
  assert.equal(fp.maxDelta, 5);

  // Candle must match the chronologically rebuilt footprint bar
  assert.equal(candle.open, 100);
  assert.equal(candle.high, 108);
  assert.equal(candle.low, 100);
  assert.equal(candle.close, 108);
  assert.equal(candle.volume, 14);

  // Reverse order: backfill first, then live overlap
  const proc2 = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1 });
  proc2.mergeHistoricalTicks([
    { time: 610, price: 100, qty: 5, side: 'ask', id: 103 },
    { time: 620, price: 102, qty: 4, side: 'bid', id: 104 },
    { time: 630, price: 105, qty: 2, side: 'ask', id: 105 },
  ]);
  proc2.processLiveTrades([
    { time: 620, price: 102, qty: 4, side: 'bid', id: 104 },
    { time: 630.5, price: 105, qty: 2, side: 'ask', id: 105 },
    { time: 640, price: 108, qty: 3, side: 'bid', id: 106 },
  ]);
  const fp2 = proc2.getFootprints()[0];
  assert.equal(fp2.tradeCount, 4);
  assert.equal(fp2.cells.reduce((s, c) => s + c.bidVol + c.askVol, 0), 14);
  assert.equal(fp2.delta, 0);
});

test('W05-3: Tick size changes conserve volume/delta and keep orderflow, rawTickCache, and bars fallback consistent', () => {
  const rawTicks = [
    { time: 600, price: 101, qty: 2, side: 'ask', id: 1 },
    { time: 610, price: 103, qty: 3, side: 'bid', id: 2 },
    { time: 620, price: 106, qty: 4, side: 'ask', id: 3 },
    { time: 630, price: 107, qty: 5, side: 'ask', id: 4 },
  ];

  // 1) orderflow processor tickSize change via reaggregate(undefined, { tickSize })
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 1 });
  proc.mergeHistoricalTicks(rawTicks);
  const before = proc.getFootprints()[0];
  assert.equal(before.rowSize, 1);

  const after = proc.reaggregate(undefined, { tickSize: 5 })[0];
  const expected5 = independentFootprintFromRaw(rawTicks, 60, 5).get(600);
  assert.equal(after.rowSize, 5);
  assert.equal(after.cells.reduce((s, c) => s + c.bidVol + c.askVol, 0), expected5.volume);
  assert.equal(after.delta, expected5.delta);
  assert.equal(computeBarPocAndValueArea(after).pocPrice, expected5.pocPrice);

  // 2) footprint-calc parity between rawTickCache and bars fallback when tickSize changes 1 -> 5
  const fromRaw = reaggregateFootprint(
    { rawTickCache: rawTicks },
    { rowSizeMode: 'manual', rowTicks: 1 },
    { chartIntervalSec: 60, tickSize: 5 },
  );
  const baseBars = reaggregateFootprint(
    { rawTickCache: rawTicks },
    { rowSizeMode: 'manual', rowTicks: 1 },
    { chartIntervalSec: 60, tickSize: 1 },
  ).bars;
  const fromBars = reaggregateFootprintBars(baseBars, {
    rowSizeMode: 'manual',
    rowTicks: 1,
    tickSize: 5,
  });

  assert.equal(fromRaw.bars[0].rowSize, 5);
  assert.equal(fromBars.bars[0].rowSize, 5);
  assert.deepEqual(fromBars.bars[0].cells, fromRaw.bars[0].cells);
  assert.equal(fromBars.bars[0].delta, fromRaw.bars[0].delta);
  assert.equal(
    computeBarPocAndValueArea(fromBars.bars[0]).pocPrice,
    computeBarPocAndValueArea(fromRaw.bars[0]).pocPrice,
  );
});

test('W05-4: CVD and volume cross-check across UTC/KST/NY session resets and out-of-order bubble eviction', () => {
  // 2026-06-01 14:55 UTC = 23:55 KST, 2026-06-01 15:05 UTC = 00:05 KST next day
  const t1 = Math.floor(Date.UTC(2026, 5, 1, 14, 55, 0) / 1000);
  const t2 = Math.floor(Date.UTC(2026, 5, 1, 15, 5, 0) / 1000);
  const bars = [
    { time: t1, delta: 10, cells: [{ price: 100, bidVol: 5, askVol: 15 }] },
    { time: t2, delta: -4, cells: [{ price: 100, bidVol: 10, askVol: 6 }] },
  ];

  const utcSummary = computeFootprintSummary(bars, { cvdReset: 'session', timezone: 'UTC' });
  const kstSummary = computeFootprintSummary(bars, { cvdReset: 'session', timezone: 'Asia/Seoul' });
  assert.equal(utcSummary[1].cvd, 6);
  assert.equal(utcSummary[1].cumVolume, 36);
  assert.equal(kstSummary[1].cvd, -4);
  assert.equal(kstSummary[1].cumVolume, 16);

  // Trade bubble aggregator CVD conservation including out-of-order eviction at capacity
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 1, maxSeconds: 2, bucketMs: 1000 });
  agg.addTrade({ t: 2000, price: 101, qty: 5, side: 'buy' });   // +5
  agg.addTrade({ t: 3000, price: 102, qty: 8, side: 'sell' });  // -8
  agg.addTrade({ t: 1000, price: 100, qty: 10, side: 'buy' });  // +10 (evicted immediately, must enter baseCvd)
  const cvdSeries = agg.getCvdSeries();
  assert.equal(cvdSeries.length, 2);
  assert.equal(cvdSeries[0].cvd, 15); // baseCvd(10) + 5
  assert.equal(cvdSeries[1].cvd, 7);  // baseCvd(10) + 5 - 8

  // Adapter bubble + CVD deduplication with realistic epoch-ms timestamps
  const seen = new Set();
  const tMsBase = 1700000001000;
  const bubbles = aggregateTradesToBubbles([
    { t: tMsBase + 100, price: 100, qty: 5, side: 'buy', id: 'tr-1' },
    { t: tMsBase + 400, price: 100, qty: 3, side: 'sell', id: 'tr-2' },
    { t: tMsBase + 400, price: 100, qty: 3, side: 'sell', id: 'tr-2' }, // duplicate
  ], { bucket: 1, seenTradeIds: seen });
  const adapterCvd = deriveCvdFromBubbles(bubbles);
  assert.equal(bubbles.length, 1);
  assert.equal(bubbles[0].buyVol, 5);
  assert.equal(bubbles[0].sellVol, 3);
  assert.equal(adapterCvd.length, 1);
  assert.equal(adapterCvd[0].cvd, 2);
});

test('W05-5: TPO POC, VAH, VAL, IB match independent calculation across UTC, KST, NY DST transitions, and tick sizes', () => {
  const base = Math.floor(Date.UTC(2026, 5, 1, 0, 0, 0) / 1000);
  const bars = [
    { time: base + 0, open: 101, high: 104, low: 100, close: 103, volume: 10 },
    { time: base + 1800, open: 103, high: 105, low: 101, close: 104, volume: 20 },
    { time: base + 3600, open: 104, high: 104, low: 102, close: 103, volume: 30 },
    { time: base + 5400, open: 103, high: 103, low: 102, close: 102, volume: 40 },
  ];

  for (const step of [0.5, 1, 2]) {
    const exp = independentTpoSingleSession(bars, base, 1800, step, 0.7, 2);
    const res = computeTpoSessions(bars, {
      sessionInterval: '4h',
      sessionMode: 'utc',
      blockInterval: '30m',
      priceStep: step,
      valueAreaPct: 0.7,
      ibPeriods: 2,
    });
    assert.equal(res.sessions.length, 1);
    const s = res.sessions[0];
    assert.equal(s.totalTpo, exp.totalTpo);
    assert.equal(s.poc, exp.poc);
    assert.equal(s.vah, exp.vah);
    assert.equal(s.val, exp.val);
    assert.equal(s.ibHigh, exp.ibHigh);
    assert.equal(s.ibLow, exp.ibLow);
    assert.equal(s.volume, exp.volume);
  }

  // US DST Spring Forward (2026-03-08: 23h day) & Fall Back (2026-11-01: 25h day)
  const springRes = computeTpoSessions([
    { time: Math.floor(Date.UTC(2026, 2, 8, 14, 0, 0) / 1000), open: 100, high: 105, low: 98, close: 102, volume: 100 },
    { time: Math.floor(Date.UTC(2026, 2, 9, 4, 0, 0) / 1000), open: 102, high: 108, low: 101, close: 106, volume: 200 },
  ], { sessionInterval: '1d', sessionMode: 'exchange', exchangeTimezone: 'America/New_York', blockInterval: '30m', priceStep: 1 });
  assert.equal(springRes.sessions.length, 2);
  assert.equal(springRes.sessions[0].endTime - springRes.sessions[0].startTime, 23 * 3600);

  const fallRes = computeTpoSessions([
    { time: Math.floor(Date.UTC(2026, 10, 1, 5, 30, 0) / 1000), open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { time: Math.floor(Date.UTC(2026, 10, 1, 6, 30, 0) / 1000), open: 101, high: 103, low: 100, close: 102, volume: 20 },
    { time: Math.floor(Date.UTC(2026, 10, 2, 4, 30, 0) / 1000), open: 102, high: 104, low: 101, close: 103, volume: 30 },
    { time: Math.floor(Date.UTC(2026, 10, 2, 5, 0, 0) / 1000), open: 103, high: 105, low: 102, close: 104, volume: 40 },
  ], { sessionInterval: '1d', sessionMode: 'exchange', exchangeTimezone: 'America/New_York', blockInterval: '30m', priceStep: 1 });
  assert.equal(fallRes.sessions.length, 2);
  assert.equal(fallRes.sessions[0].endTime - fallRes.sessions[0].startTime, 25 * 3600);
  assert.equal(fallRes.sessions[0].volume, 60);
  assert.equal(fallRes.sessions[1].volume, 40);

  // Market session boundaries (US DST RTH open + KR KST regular open)
  const f1h = timeframe('1h');
  const usSpringOpen = Math.floor(Date.UTC(2026, 2, 8, 13, 30, 0) / 1000); // 09:30 EDT
  const usFallOpen = Math.floor(Date.UTC(2026, 10, 1, 14, 30, 0) / 1000);  // 09:30 EST
  const krRegOpen = Math.floor(Date.UTC(2026, 5, 1, 0, 0, 0) / 1000);      // 09:00 KST
  assert.equal(candleStart(f1h, usSpringOpen, 'us'), usSpringOpen);
  assert.equal(candleStart(f1h, usFallOpen, 'us'), usFallOpen);
  assert.equal(candleStart(f1h, krRegOpen, 'kr'), krRegOpen);
  assert.equal(candleEnd(f1h, krRegOpen, 'kr'), krRegOpen + 3600);
});

test('W05-6: Heatmap orderbook quantities conserve total resting size across near/far boundaries and delta reconstruction', () => {
  const bids = [[99.5, 10], [98.0, 20], [97.9, 30], [95.0, 40]];
  const asks = [[100.5, 11], [102.0, 21], [102.1, 31], [105.0, 41]];
  const rawTotal = bids.reduce((s, [, q]) => s + q, 0) + asks.reduce((s, [, q]) => s + q, 0);

  // Independent near bucketing (bids floor, asks ceil)
  const col = buildWideDepthColumn({
    bids,
    asks,
    t: 1000,
    seq: 1,
    bucket: 1,
    nearLevels: 2,
    farStepMult: 5,
    farDistanceRatio: 0.05,
    maxDistanceRatio: 0.10,
    coverNearGap: true,
  });
  let nearTotal = 0;
  for (let i = 0; i < col.v.length; i++) nearTotal += col.v[i];
  const farBidTotal = col.far.bids.reduce((s, [, q]) => s + q, 0);
  const farAskTotal = col.far.asks.reduce((s, [, q]) => s + q, 0);

  assert.ok(Math.abs(nearTotal - (10 + 20 + 11 + 21)) < 1e-4);
  assert.ok(Math.abs(farBidTotal - (30 + 40)) < 1e-4);
  assert.ok(Math.abs(farAskTotal - (31 + 41)) < 1e-4);
  assert.ok(Math.abs(nearTotal + farBidTotal + farAskTotal - rawTotal) < 1e-4);

  // Direct bookToColumn check across tick/bucket sizes
  for (const bucket of [0.5, 1, 2]) {
    const direct = bookToColumn(bids, asks, { seq: 1, bucket, rows: 20 });
    let directSum = 0;
    for (let i = 0; i < direct.v.length; i++) directSum += direct.v[i];
    assert.ok(Math.abs(directSum - rawTotal) < 1e-4);
  }

  // Depth snapshot + delta reconstruction vs independent Map
  const records = [
    { type: 'depth', kind: 'snapshot', t: 1000, bids: [[100, 5], [99, 10]], asks: [[101, 6], [102, 12]] },
    { type: 'depth', kind: 'delta', t: 2000, bids: [[100, 8], [99, 0], [98, 4]], asks: [[101, 0], [103, 7]] },
  ];
  const recon = reconstructDepthRecords(records);
  assert.equal(recon.length, 2);
  const finalBidSum = recon[1].bids.reduce((s, [, q]) => s + q, 0);
  const finalAskSum = recon[1].asks.reduce((s, [, q]) => s + q, 0);
  assert.equal(finalBidSum, 12); // 8 + 4
  assert.equal(finalAskSum, 19); // 12 + 7
});
