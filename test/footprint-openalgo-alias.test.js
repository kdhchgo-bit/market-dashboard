import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_KEY,
  normalizeFootprintSettings,
  loadFootprintSettings,
  saveFootprintSettings,
} from '../src/footprint-settings.js';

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

test('normalizeFootprintSettings accepts tableRows and valueAreaPct aliases', () => {
  const normalized = normalizeFootprintSettings({
    tableRows: ['volume', 'delta', 'bogus', 'volume', 'cvd'],
    valueAreaPct: 68,
  });

  assert.deepEqual(normalized.summaryRows, ['volume', 'delta', 'cvd']);
  assert.equal(normalized.valueAreaPercent, 0.68);

  // Decimal valueAreaPct also works
  assert.equal(
    normalizeFootprintSettings({ valueAreaPct: 0.75 }).valueAreaPercent,
    0.75,
  );

  // Empty tableRows array is respected instead of falling back to summaryRows
  const emptyRows = normalizeFootprintSettings({
    tableRows: [],
    summaryRows: ['volume', 'delta'],
  });
  assert.deepEqual(emptyRows.summaryRows, []);
});

test('normalizeFootprintSettings alias precedence for tableRows vs summaryRows and valueAreaPercent vs valueAreaPct', () => {
  const normalized = normalizeFootprintSettings({
    tableRows: ['askVolume', 'bidVolume'],
    summaryRows: ['volume', 'delta'],
    valueAreaPercent: 0.8,
    valueAreaPct: 65,
  });

  assert.deepEqual(normalized.summaryRows, ['askVolume', 'bidVolume']);
  assert.equal(normalized.valueAreaPercent, 0.8);

  // Invalid alias values fall back to base/default
  const fallback = normalizeFootprintSettings({
    tableRows: 'not-an-array',
    valueAreaPct: -5,
  });
  assert.deepEqual(fallback.summaryRows, DEFAULT_FOOTPRINT_SETTINGS.summaryRows);
  assert.equal(fallback.valueAreaPercent, DEFAULT_FOOTPRINT_SETTINGS.valueAreaPercent);
});

test('loadFootprintSettings / saveFootprintSettings support openalgo-charts/profile alias fields in storage', () => {
  const storage = createFakeStorage({
    [FOOTPRINT_SETTINGS_KEY]: JSON.stringify({
      tableRows: ['volume', 'trades'],
      valueAreaPct: 72,
    }),
  });

  const loaded = loadFootprintSettings(storage);
  assert.deepEqual(loaded.summaryRows, ['volume', 'trades']);
  assert.equal(loaded.valueAreaPercent, 0.72);

  const saved = saveFootprintSettings({ tableRows: ['delta'], valueAreaPct: 0.65 }, storage);
  assert.deepEqual(saved.summaryRows, ['delta']);
  assert.equal(saved.valueAreaPercent, 0.65);

  const reloaded = loadFootprintSettings(storage);
  assert.deepEqual(reloaded, saved);
});
