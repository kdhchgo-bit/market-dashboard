import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIndicator, INDICATOR_CATALOG } from '../vendor/lwc-indicators/loader.mjs';
import { createRouteLocator } from '../shared/app-routes.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeSampleBars(count = 60) {
  const bars = [];
  let price = 100;
  const startTime = 1700000000;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i * 0.35) * 2.5 + Math.cos(i * 0.15) * 1.2;
    const open = price;
    const close = Number((price + wave).toFixed(4));
    const high = Number((Math.max(open, close) + 1.5).toFixed(4));
    const low = Number((Math.min(open, close) - 1.5).toFixed(4));
    const volume = 1000 + (i % 7) * 250;
    bars.push({
      time: startTime + i * 3600,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return bars;
}

test('INDICATOR_CATALOG exposes 45 selected indicators (40 standard + 5 community)', () => {
  assert.equal(INDICATOR_CATALOG.length, 45);
  const standardCount = INDICATOR_CATALOG.filter((item) => item.category === 'standard').length;
  const communityCount = INDICATOR_CATALOG.filter((item) => item.category === 'community').length;
  assert.equal(standardCount, 40);
  assert.equal(communityCount, 5);
});

test('loadIndicator("rsi") calculates valid RSI plots on sample OHLCV bars', async () => {
  const rsi = await loadIndicator('rsi');
  assert.ok(rsi, 'Expected rsi indicator to load');
  assert.equal(typeof rsi.calculate, 'function');

  const bars = makeSampleBars(60);
  const result = rsi.calculate(bars);
  assert.ok(result && result.plots && result.plots.plot0, 'Expected plot0 in RSI result');
  const points = result.plots.plot0;
  assert.ok(points.length > 0, 'Expected non-empty RSI plot0');
  const last = points[points.length - 1];
  assert.ok(Number.isFinite(last.value), 'Expected finite RSI value');
  assert.ok(last.value >= 0 && last.value <= 100, `Expected RSI in [0, 100], got ${last.value}`);
});

test('loadIndicator("supertrend") calculates valid Supertrend plots on sample OHLCV bars', async () => {
  const supertrend = await loadIndicator('supertrend');
  assert.ok(supertrend, 'Expected supertrend indicator to load');
  assert.equal(typeof supertrend.calculate, 'function');

  const bars = makeSampleBars(60);
  const result = supertrend.calculate(bars);
  assert.ok(result && result.plots, 'Expected plots in Supertrend result');
  const plotKeys = Object.keys(result.plots);
  assert.ok(plotKeys.length > 0, 'Expected at least one plot series in Supertrend');
  const hasFiniteValue = plotKeys.some((key) =>
    result.plots[key].some((pt) => Number.isFinite(pt.value)),
  );
  assert.ok(hasFiniteValue, 'Expected finite values in Supertrend output');
});

test('loadIndicator("squeeze-momentum") calculates valid Squeeze Momentum plots on sample OHLCV bars', async () => {
  const sqz = await loadIndicator('squeeze-momentum');
  assert.ok(sqz, 'Expected squeeze-momentum indicator to load');
  assert.equal(typeof sqz.calculate, 'function');

  const bars = makeSampleBars(60);
  const result = sqz.calculate(bars);
  assert.ok(result && result.plots && result.plots.plot0 && result.plots.plot1, 'Expected plot0 & plot1 in Squeeze Momentum');
  assert.ok(result.plots.plot0.length > 0, 'Expected non-empty momentum histogram');
  assert.ok(result.plots.plot1.length > 0, 'Expected non-empty squeeze dots');
  const lastMom = result.plots.plot0[result.plots.plot0.length - 1];
  assert.ok(Number.isFinite(lastMom.value), 'Expected finite momentum value');
});

test('loadIndicator returns null for unknown indicator id', async () => {
  const missing = await loadIndicator('non-existent-indicator');
  assert.equal(missing, null);
});

test('app-routes serves /vendor/oakscript/*.mjs and /vendor/lwc-indicators/*.mjs and blocks traversal', () => {
  const locate = createRouteLocator({ root: ROOT_DIR });

  assert.equal(locate('/vendor/oakscript/index.mjs'), join(ROOT_DIR, 'vendor/oakscript', 'index.mjs'));
  assert.equal(
    locate('/vendor/oakscript/runtime/adapters/LightweightChartsAdapter.mjs'),
    join(ROOT_DIR, 'vendor/oakscript', 'runtime/adapters/LightweightChartsAdapter.mjs'),
  );
  assert.equal(locate('/vendor/lwc-indicators/loader.mjs'), join(ROOT_DIR, 'vendor/lwc-indicators', 'loader.mjs'));
  assert.equal(
    locate('/vendor/lwc-indicators/standard/rsi.mjs'),
    join(ROOT_DIR, 'vendor/lwc-indicators', 'standard/rsi.mjs'),
  );
  assert.equal(
    locate('/vendor/lwc-indicators/community/squeeze-momentum.mjs'),
    join(ROOT_DIR, 'vendor/lwc-indicators', 'community/squeeze-momentum.mjs'),
  );

  assert.equal(locate('/vendor/oakscript/../package.json'), undefined);
  assert.equal(locate('/vendor/oakscript/../../electron/main.mjs'), undefined);
  assert.equal(locate('/vendor/lwc-indicators/../package.json'), undefined);
  assert.equal(locate('/vendor/lwc-indicators/standard/../../index.html'), undefined);
  assert.equal(locate('/vendor/lwc-indicators/loader.js'), undefined);
});
