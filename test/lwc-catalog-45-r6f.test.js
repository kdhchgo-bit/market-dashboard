import test from 'node:test';
import assert from 'node:assert/strict';
import { INDICATOR_CATALOG, loadIndicator } from '../vendor/lwc-indicators/loader.mjs';
import { runCatalogIndicator } from '../src/pine-catalog.js';

function makeDeterministicBars(count = 120) {
  const bars = [];
  let price = 100;
  const startTime = 1700000000;
  for (let i = 0; i < count; i += 1) {
    const wave = Math.sin(i * 0.35) * 3.2 + Math.cos(i * 0.13) * 1.8;
    const open = Number(price.toFixed(4));
    const close = Number(Math.max(10, price + wave).toFixed(4));
    const high = Number((Math.max(open, close) + 1.5 + (i % 3) * 0.4).toFixed(4));
    const low = Number((Math.min(open, close) - 1.5 - (i % 4) * 0.3).toFixed(4));
    const volume = 1000 + ((i * 137) % 1500);
    bars.push({
      time: startTime + i * 86400,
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

test('INDICATOR_CATALOG contains 45 indicators and all load and execute via runCatalogIndicator', async () => {
  assert.equal(INDICATOR_CATALOG.length, 45, `Expected 45 indicators, got ${INDICATOR_CATALOG.length}`);
  const bars = makeDeterministicBars(120);

  for (const entry of INDICATOR_CATALOG) {
    const loaded = await loadIndicator(entry.id);
    assert.ok(loaded && typeof loaded.calculate === 'function', `Failed to load indicator: ${entry.id}`);

    const out = await runCatalogIndicator(entry.id, bars);
    assert.ok(out && typeof out === 'object', `Expected object output for ${entry.id}`);
    assert.ok(Array.isArray(out.richPlots), `Expected richPlots array for ${entry.id}`);
    assert.ok(out.indicatorMeta && typeof out.indicatorMeta === 'object', `Expected indicatorMeta object for ${entry.id}`);
    assert.equal(typeof out.indicatorMeta.title, 'string', `Expected string indicatorMeta.title for ${entry.id}`);
    assert.ok(out.indicatorMeta.title.length > 0, `Expected non-empty indicatorMeta.title for ${entry.id}`);
    assert.equal(typeof out.indicatorMeta.overlay, 'boolean', `Expected boolean indicatorMeta.overlay for ${entry.id}`);
    assert.ok(Array.isArray(out.inputsMeta), `Expected inputsMeta array for ${entry.id}`);
  }
});
