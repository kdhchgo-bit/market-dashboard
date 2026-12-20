import assert from 'node:assert/strict';
import test from 'node:test';
import { FootprintAggregator, computeFootprint } from 'openalgo-charts/profile';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';

function summarizeBar(bar) {
  let buyVol = 0;
  let sellVol = 0;
  let poc = null;
  let maxCellVol = -1;

  for (const cell of bar.cells ?? []) {
    const bid = cell.bidVol ?? 0;
    const ask = cell.askVol ?? 0;
    const cellTotal = bid + ask;
    sellVol += bid;
    buyVol += ask;
    if (cellTotal > maxCellVol) {
      maxCellVol = cellTotal;
      poc = cell.price;
    }
  }

  return {
    time: bar.time,
    buyVol,
    sellVol,
    totalVol: buyVol + sellVol,
    delta: bar.delta,
    poc: maxCellVol > 0 ? poc : null,
  };
}

function assertApproxEqual(actual, expected, label) {
  if (expected === null || actual === null) {
    assert.equal(actual, expected, `${label}: null mismatch`);
    return;
  }
  if (expected === 0) {
    assert.ok(Math.abs(actual) <= 1e-9, `${label}: expected 0, got ${actual}`);
    return;
  }
  const relErr = Math.abs(actual - expected) / Math.abs(expected);
  assert.ok(
    relErr <= 0.0001,
    `${label}: actual=${actual}, expected=${expected}, relErr=${(relErr * 100).toFixed(6)}% > 0.01%`,
  );
}

function assertBarsParity(actualBars, expectedBars, label) {
  assert.equal(actualBars.length, expectedBars.length, `${label}: bar count mismatch`);
  for (let i = 0; i < expectedBars.length; i++) {
    const a = summarizeBar(actualBars[i]);
    const e = summarizeBar(expectedBars[i]);
    assert.equal(a.time, e.time, `${label}[${i}].time`);
    assertApproxEqual(a.buyVol, e.buyVol, `${label}[${i}].buyVol`);
    assertApproxEqual(a.sellVol, e.sellVol, `${label}[${i}].sellVol`);
    assertApproxEqual(a.totalVol, e.totalVol, `${label}[${i}].totalVol`);
    assertApproxEqual(a.delta, e.delta, `${label}[${i}].delta`);
    assertApproxEqual(a.poc, e.poc, `${label}[${i}].poc`);
  }
}

function runFootprintAggregator(ticks, seconds, tickSize) {
  const agg = new FootprintAggregator({ mode: 'interval', seconds }, tickSize, 1);
  const bars = [];
  let current = null;
  for (const t of ticks) {
    const { bar, isNew } = agg.onTick({
      time: t.time,
      price: t.price,
      qty: t.qty,
      side: t.side,
    });
    if (isNew && current) {
      bars.push(current);
    }
    current = bar;
  }
  if (current) bars.push(current);
  return bars;
}

function runComputeFootprintByBar(ticks, seconds, tickSize) {
  const grouped = new Map();
  for (const t of ticks) {
    const barTime = Math.floor(t.time / seconds) * seconds;
    let list = grouped.get(barTime);
    if (!list) {
      list = [];
      grouped.set(barTime, list);
    }
    list.push({ price: t.price, qty: t.qty, side: t.side });
  }
  const sortedTimes = Array.from(grouped.keys()).sort((a, b) => a - b);
  return sortedTimes.map(barTime => computeFootprint(barTime, grouped.get(barTime), tickSize, 1));
}

test('FP-OPENALGO-PARITY: multi-bar 5m sequence matches computeFootprint and FootprintAggregator', () => {
  const tickSize = 10;
  const base = 1700000100; // aligned to 300s (1700000100 % 300 === 0)
  const ticks = [
    // Bar 0 (base + 0)
    { time: base + 5, id: 1, price: 50000, qty: 2.5, side: 'ask' },
    { time: base + 30, id: 2, price: 50010, qty: 1.5, side: 'bid' },
    { time: base + 90, id: 3, price: 50010, qty: 4.0, side: 'ask' },
    { time: base + 299, id: 4, price: 50020, qty: 1.0, side: 'bid' },
    // Bar 1 (base + 300)
    { time: base + 300, id: 5, price: 50020, qty: 3.0, side: 'bid' },
    { time: base + 350, id: 6, price: 50030, qty: 6.0, side: 'ask' },
    { time: base + 420, id: 7, price: 50020, qty: 2.0, side: 'bid' },
    // Bar 2 (base + 600)
    { time: base + 610, id: 8, price: 50010, qty: 5.5, side: 'bid' },
    { time: base + 700, id: 9, price: 50000, qty: 3.5, side: 'ask' },
    // Bar 3 (base + 900)
    { time: base + 905, id: 10, price: 49990, qty: 7.0, side: 'bid' },
    { time: base + 1000, id: 11, price: 50000, qty: 8.5, side: 'ask' },
    { time: base + 1150, id: 12, price: 50000, qty: 2.5, side: 'ask' },
    // Bar 4 (base + 1200)
    { time: base + 1250, id: 13, price: 50040, qty: 10.0, side: 'ask' },
    { time: base + 1400, id: 14, price: 50050, qty: 4.0, side: 'bid' },
  ];

  const aggBars = runFootprintAggregator(ticks, 300, tickSize);
  const compBars = runComputeFootprintByBar(ticks, 300, tickSize);

  const liveProc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize });
  for (const t of ticks) liveProc.addPrint(t);
  const liveBars = liveProc.getFootprints();

  const histProc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize });
  const histBars = histProc.mergeHistoricalTicks(ticks);

  assertBarsParity(aggBars, compBars, 'agg vs computeFootprint (5m)');
  assertBarsParity(liveBars, compBars, 'orderflow.addPrint vs computeFootprint (5m)');
  assertBarsParity(histBars, compBars, 'orderflow.mergeHistoricalTicks vs computeFootprint (5m)');
});

test('FP-OPENALGO-PARITY: UTC day boundary (23:55 -> 00:00 -> 00:05) parity', () => {
  const tickSize = 5;
  const dayBoundary = Date.UTC(2026, 0, 16, 0, 0, 0) / 1000; // 2026-01-16T00:00:00Z
  const ticks = [
    // 23:50:00Z bar
    { time: dayBoundary - 600, id: 101, price: 90100, qty: 1.2, side: 'ask' },
    { time: dayBoundary - 450, id: 102, price: 90105, qty: 3.4, side: 'bid' },
    // 23:55:00Z bar
    { time: dayBoundary - 300, id: 103, price: 90110, qty: 2.0, side: 'ask' },
    { time: dayBoundary - 1, id: 104, price: 90110, qty: 5.0, side: 'ask' },
    // Exact UTC midnight 00:00:00Z opens new bar
    { time: dayBoundary, id: 105, price: 90115, qty: 4.5, side: 'bid' },
    { time: dayBoundary + 120, id: 106, price: 90120, qty: 2.5, side: 'ask' },
    // 00:05:00Z bar
    { time: dayBoundary + 300, id: 107, price: 90125, qty: 6.0, side: 'ask' },
    { time: dayBoundary + 400, id: 108, price: 90120, qty: 1.5, side: 'bid' },
  ];

  const aggBars = runFootprintAggregator(ticks, 300, tickSize);
  const compBars = runComputeFootprintByBar(ticks, 300, tickSize);

  const proc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize });
  proc.processLiveTrades(ticks);
  const procBars = proc.getFootprints();

  assert.equal(procBars.length, 4);
  assert.equal(procBars[2].time, dayBoundary);
  assertBarsParity(aggBars, compBars, 'UTC boundary agg vs computeFootprint');
  assertBarsParity(procBars, compBars, 'UTC boundary orderflow vs computeFootprint');
});

test('FP-OPENALGO-PARITY: fractional prices and sub-unit quantities parity', () => {
  const cases = [
    {
      name: 'tickSize=0.01',
      tickSize: 0.01,
      ticks: [
        { time: 1700000105, id: 1, price: 123.45, qty: 0.125, side: 'ask' },
        { time: 1700000110, id: 2, price: 123.46, qty: 0.375, side: 'bid' },
        { time: 1700000120, id: 3, price: 123.46, qty: 1.25, side: 'ask' },
        { time: 1700000405, id: 4, price: 123.47, qty: 2.5, side: 'bid' },
        { time: 1700000410, id: 5, price: 123.44, qty: 0.75, side: 'ask' },
      ],
    },
    {
      name: 'tickSize=0.25',
      tickSize: 0.25,
      ticks: [
        { time: 1700000100, id: 1, price: 4500.25, qty: 1.5, side: 'bid' },
        { time: 1700000150, id: 2, price: 4500.5, qty: 3.25, side: 'ask' },
        { time: 1700000200, id: 3, price: 4500.75, qty: 2.0, side: 'bid' },
        { time: 1700000450, id: 4, price: 4501.0, qty: 4.75, side: 'ask' },
      ],
    },
    {
      name: 'tickSize=0.0001',
      tickSize: 0.0001,
      ticks: [
        { time: 1700000101, id: 1, price: 0.5432, qty: 100.5, side: 'ask' },
        { time: 1700000102, id: 2, price: 0.5433, qty: 250.25, side: 'bid' },
        { time: 1700000103, id: 3, price: 0.5433, qty: 300.75, side: 'ask' },
        { time: 1700000401, id: 4, price: 0.5431, qty: 500.0, side: 'bid' },
      ],
    },
  ];

  for (const tc of cases) {
    const aggBars = runFootprintAggregator(tc.ticks, 300, tc.tickSize);
    const compBars = runComputeFootprintByBar(tc.ticks, 300, tc.tickSize);
    const proc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize: tc.tickSize });
    const procBars = proc.mergeHistoricalTicks(tc.ticks);

    assertBarsParity(aggBars, compBars, `${tc.name} agg vs computeFootprint`);
    assertBarsParity(procBars, compBars, `${tc.name} orderflow vs computeFootprint`);
  }
});

test('FP-OPENALGO-PARITY: high-frequency burst (2,400 ticks across 4 x 5m bars)', () => {
  const tickSize = 0.5;
  const start = 1700000100;
  const ticks = [];
  let id = 1;

  for (let barIdx = 0; barIdx < 4; barIdx++) {
    const barStart = start + barIdx * 300;
    for (let j = 0; j < 600; j++) {
      // Multiple ticks per second to simulate HFT burst
      const time = barStart + Math.floor(j / 10);
      const level = (j % 7) - 3;
      const price = 3000 + barIdx * 2 + level * tickSize;
      const qty = ((j % 5) + 1) * 0.25;
      const side = (j + barIdx) % 3 === 0 ? 'bid' : 'ask';
      ticks.push({ time, id: id++, price, qty, side });
    }
  }

  const aggBars = runFootprintAggregator(ticks, 300, tickSize);
  const compBars = runComputeFootprintByBar(ticks, 300, tickSize);

  const proc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize });
  proc.processLiveTrades(ticks);
  const procBars = proc.getFootprints();

  assert.equal(procBars.length, 4);
  assertBarsParity(aggBars, compBars, 'HFT burst agg vs computeFootprint');
  assertBarsParity(procBars, compBars, 'HFT burst orderflow vs computeFootprint');
});

test('FP-OPENALGO-PARITY: 5m -> 15m upscaling (both full buffer and truncated buffer paths)', () => {
  const tickSize = 10;
  const base = 1700000100; // aligned to 900s (1700000100 % 900 === 0)
  const ticks = [];
  let id = 1;

  // 9 consecutive 5m bars -> 3 consecutive 15m bars
  for (let i = 0; i < 9; i++) {
    const t0 = base + i * 300;
    ticks.push(
      { time: t0 + 10, id: id++, price: 60000 + (i % 3) * 10, qty: 2 + i * 0.5, side: 'ask' },
      { time: t0 + 60, id: id++, price: 60010 + (i % 2) * 10, qty: 1.5 + i * 0.25, side: 'bid' },
      { time: t0 + 120, id: id++, price: 60020, qty: 3.0, side: i % 2 === 0 ? 'ask' : 'bid' },
    );
  }

  const agg15m = runFootprintAggregator(ticks, 900, tickSize);
  const comp15m = runComputeFootprintByBar(ticks, 900, tickSize);

  // Path 1: full tickBuffer rebuild
  const fullProc = createFootprintProcessor({ market: 'crypto', interval: '5m', tickSize });
  fullProc.mergeHistoricalTicks(ticks);
  const full15m = fullProc.reaggregate('15m');

  // Path 2: truncated tickBuffer (forces mergeBarsForTimeframe for older bars)
  const trimmedProc = createFootprintProcessor({
    market: 'crypto',
    interval: '5m',
    tickSize,
    maxTicks: 6,
  });
  trimmedProc.mergeHistoricalTicks(ticks);
  const trimmed15m = trimmedProc.reaggregate('15m');

  assert.equal(comp15m.length, 3);
  assertBarsParity(agg15m, comp15m, '5m->15m agg vs computeFootprint');
  assertBarsParity(full15m, comp15m, '5m->15m full-buffer orderflow vs computeFootprint');
  assertBarsParity(trimmed15m, comp15m, '5m->15m trimmed-buffer orderflow vs computeFootprint');
});
