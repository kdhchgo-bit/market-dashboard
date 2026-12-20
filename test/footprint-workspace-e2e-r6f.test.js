import assert from 'node:assert/strict';
import test from 'node:test';
import { Footprint } from 'openalgo-charts/profile';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_KEY,
  createFootprintSettingsController,
  loadFootprintSettings,
  saveFootprintSettings,
  toFootprintPrimitiveOptions,
} from '../src/footprint-settings.js';
import {
  computeAutoRowTicks,
  createRawTickCache,
  reaggregateFromRawTicks,
} from '../src/footprint-calc.js';

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function sumBarsTotals(bars) {
  let buyVol = 0;
  let sellVol = 0;
  let delta = 0;
  let tradeCount = 0;
  for (const bar of bars) {
    delta += bar.delta ?? 0;
    tradeCount += bar.tradeCount ?? 0;
    for (const cell of bar.cells ?? []) {
      sellVol += cell.bidVol ?? 0;
      buyVol += cell.askVol ?? 0;
    }
  }
  return { buyVol, sellVol, totalVol: buyVol + sellVol, delta, tradeCount };
}

function resolveRowTicks(settings, baseBars, tickSize) {
  if (settings.rowSizeMode === 'manual') {
    return settings.rowTicks;
  }
  return computeAutoRowTicks(baseBars, tickSize);
}

function resolveIntervalSec(settings, chartIntervalSec) {
  return settings.aggPeriodSec > 0 ? settings.aggPeriodSec : chartIntervalSec;
}

test('FP-WORKSPACE-E2E: integrated client-side Footprint pipeline (cache -> reaggregate -> Footprint primitive -> persistence)', async (t) => {
  // Guard against any network calls during client-side re-aggregation and settings updates.
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('Unexpected network call during client-side Footprint re-aggregation');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const storage = createFakeStorage();
  const chartIntervalSec = 300; // 5m chart interval
  const tickSize = 0.5;
  const baseTime = 1700001000; // aligned to both 300s and 900s (1700001000 % 900 === 0)

  // Raw classified ticks spanning two 15m buckets (four 5m buckets) with ~5.0 price range per bar
  // so auto rowTicks = round((5.0 * 0.2) / 0.5) = 2 (distinct from manual rowTicks = 4).
  const rawTicks = [
    // 5m Bar 0: [baseTime, baseTime + 300) -> 15m Bucket 0
    { time: baseTime + 10, price: 100.0, qty: 2, side: 'bid' },
    { time: baseTime + 45, price: 101.0, qty: 10, side: 'ask' },
    { time: baseTime + 90, price: 102.0, qty: 12, side: 'ask' },
    { time: baseTime + 150, price: 103.0, qty: 15, side: 'ask' },
    { time: baseTime + 220, price: 105.0, qty: 3, side: 'bid' },

    // 5m Bar 1: [baseTime + 300, baseTime + 600) -> 15m Bucket 0
    { time: baseTime + 320, price: 104.5, qty: 14, side: 'bid' },
    { time: baseTime + 400, price: 102.5, qty: 2, side: 'ask' },
    { time: baseTime + 480, price: 101.0, qty: 11, side: 'bid' },
    { time: baseTime + 550, price: 99.5, qty: 8, side: 'bid' },

    // 5m Bar 2: [baseTime + 900, baseTime + 1200) -> 15m Bucket 1
    { time: baseTime + 915, price: 100.0, qty: 1, side: 'bid' },
    { time: baseTime + 980, price: 101.5, qty: 9, side: 'ask' },
    { time: baseTime + 1050, price: 103.5, qty: 12, side: 'ask' },
    { time: baseTime + 1140, price: 105.0, qty: 6, side: 'ask' },

    // 5m Bar 3: [baseTime + 1200, baseTime + 1500) -> 15m Bucket 1
    { time: baseTime + 1230, price: 104.0, qty: 5, side: 'bid' },
    { time: baseTime + 1310, price: 102.0, qty: 7, side: 'ask' },
    { time: baseTime + 1410, price: 99.0, qty: 4, side: 'bid' },
  ];

  // 1. Start with raw ticks in createRawTickCache()
  const tickCache = createRawTickCache({ maxTicks: 5000 });
  tickCache.append(rawTicks);
  assert.equal(tickCache.hasTicks(), true);
  assert.equal(tickCache.size(), rawTicks.length);

  const changeEvents = [];
  const controller = createFootprintSettingsController({
    storage,
    onChange: (next) => changeEvents.push(next),
  });

  let settings = controller.getSettings();
  assert.deepEqual(settings, DEFAULT_FOOTPRINT_SETTINGS);

  // Initial aggregation (aggPeriodSec: 0 -> 300s chart interval, rowSizeMode: 'auto')
  const initialInterval = resolveIntervalSec(settings, chartIntervalSec);
  assert.equal(initialInterval, 300);

  const baseBars = reaggregateFromRawTicks(tickCache, {
    intervalSec: initialInterval,
    tickSize,
    rowTicks: 1,
    minTradeSize: settings.minTradeSize,
  });
  assert.equal(baseBars.length, 4);

  const autoRowTicks = resolveRowTicks(settings, baseBars, tickSize);
  assert.equal(autoRowTicks, 2);

  const initialBars = reaggregateFromRawTicks(tickCache, {
    intervalSec: initialInterval,
    tickSize,
    rowTicks: autoRowTicks,
    minTradeSize: settings.minTradeSize,
  });
  assert.equal(initialBars.length, 4);
  assert.equal(initialBars[0].rowSize, autoRowTicks * tickSize); // 1.0

  // Apply toFootprintPrimitiveOptions(settings) to new Footprint(...) and setBars
  const primitive = new Footprint(toFootprintPrimitiveOptions(settings));
  primitive.setBars(initialBars);

  assert.equal(primitive.options().displayMode, 'bidask');
  assert.equal(primitive.options().imbalanceRatio, 3);
  assert.equal(primitive.options().stackedImbalances, 3);
  assert.deepEqual(primitive.options().tableRows, DEFAULT_FOOTPRINT_SETTINGS.summaryRows);
  assert.equal(primitive.stats().length, 4);
  assert.ok(Array.isArray(primitive.signals().bars));

  const expectedTotals = sumBarsTotals(initialBars);
  assert.equal(expectedTotals.buyVol, 73);
  assert.equal(expectedTotals.sellVol, 48);
  assert.equal(expectedTotals.delta, 25);
  assert.equal(expectedTotals.tradeCount, rawTicks.length);

  // 2a. Change rowSizeMode 'auto' -> 'manual' with rowTicks: 4
  settings = controller.setSettings({ rowSizeMode: 'manual', rowTicks: 4 }, { emit: true });
  const manualRowTicks = resolveRowTicks(settings, baseBars, tickSize);
  assert.equal(manualRowTicks, 4);

  const manualBars = reaggregateFromRawTicks(tickCache, {
    intervalSec: resolveIntervalSec(settings, chartIntervalSec),
    tickSize,
    rowTicks: manualRowTicks,
    minTradeSize: settings.minTradeSize,
  });
  assert.equal(manualBars.length, 4);
  assert.equal(manualBars[0].rowSize, 4 * tickSize); // 2.0
  assert.deepEqual(sumBarsTotals(manualBars), expectedTotals);
  primitive.setBars(manualBars);
  assert.equal(primitive.stats().length, 4);

  // 2b. Change displayMode: 'delta', then 'volume'
  settings = controller.setSettings({ displayMode: 'delta' }, { emit: true });
  primitive.setOptions(toFootprintPrimitiveOptions(settings));
  assert.equal(primitive.options().displayMode, 'delta');

  settings = controller.setSettings({ displayMode: 'volume' }, { emit: true });
  primitive.setOptions(toFootprintPrimitiveOptions(settings));
  assert.equal(primitive.options().displayMode, 'volume');

  // 2c. Change imbalanceRatio: 4 & stackedImbalances: 2
  settings = controller.setSettings({ imbalanceRatio: 4, stackedImbalances: 2 }, { emit: true });
  primitive.setOptions(toFootprintPrimitiveOptions(settings));
  assert.equal(primitive.options().imbalanceRatio, 4);
  assert.equal(primitive.options().stackedImbalances, 2);
  assert.ok(Array.isArray(primitive.signals().bars));

  // 2d. Change aggPeriodSec: 900 (15m) -> re-aggregate from raw ticks without network calls
  settings = controller.setSettings({ aggPeriodSec: 900 }, { emit: true });
  const aggInterval = resolveIntervalSec(settings, chartIntervalSec);
  assert.equal(aggInterval, 900);

  const bars15m = reaggregateFromRawTicks(tickCache, {
    intervalSec: aggInterval,
    tickSize,
    rowTicks: resolveRowTicks(settings, baseBars, tickSize),
    minTradeSize: settings.minTradeSize,
  });
  assert.equal(bars15m.length, 2);
  assert.equal(bars15m[0].time, baseTime);
  assert.equal(bars15m[1].time, baseTime + 900);
  assert.equal(bars15m[0].rowSize, 2.0);
  assert.deepEqual(sumBarsTotals(bars15m), expectedTotals);

  primitive.setBars(bars15m);
  assert.equal(primitive.stats().length, 2);

  // 2e. Toggle summaryRows
  const toggledSummaryRows = ['volume', 'delta', 'cvd', 'trades', 'minDelta', 'maxDelta'];
  settings = controller.setSettings({ summaryRows: toggledSummaryRows }, { emit: true });
  primitive.setOptions(toFootprintPrimitiveOptions(settings));
  assert.deepEqual(primitive.options().tableRows, toggledSummaryRows);

  // Also verify saveFootprintSettings / loadFootprintSettings persistence round-trip
  const saved = saveFootprintSettings(settings, storage);
  assert.ok(storage.getItem(FOOTPRINT_SETTINGS_KEY));

  const reloaded = loadFootprintSettings(storage);
  assert.deepEqual(reloaded, saved);
  assert.equal(reloaded.rowSizeMode, 'manual');
  assert.equal(reloaded.rowTicks, 4);
  assert.equal(reloaded.displayMode, 'volume');
  assert.equal(reloaded.imbalanceRatio, 4);
  assert.equal(reloaded.stackedImbalances, 2);
  assert.equal(reloaded.aggPeriodSec, 900);
  assert.deepEqual(reloaded.summaryRows, toggledSummaryRows);

  // Fresh controller initialized from storage picks up persisted settings
  const reloadedController = createFootprintSettingsController({ storage });
  assert.deepEqual(reloadedController.getSettings(), reloaded);

  // Verify onChange fired for every controller update and zero network calls occurred
  assert.equal(changeEvents.length, 6);
  assert.equal(fetchCalls, 0);

  controller.destroy();
  reloadedController.destroy();
});
