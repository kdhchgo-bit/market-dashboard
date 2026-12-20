import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeskDebug, installDeskDebug } from '../src/desk-debug.js';

function assertExtendedSchema(state) {
  assert.deepEqual(
    Object.keys(state).sort(),
    [
      'barCount',
      'candlesInView',
      'footprint',
      'heatmap',
      'interval',
      'lastPrice',
      'priceRange',
      'scale',
      'symbol',
      'toggles',
      'tpo',
      'visibleTimeRange',
    ],
  );

  assert.equal(typeof state.symbol, 'string');
  assert.equal(typeof state.interval, 'string');
  assert.equal(Number.isInteger(state.barCount) && state.barCount >= 0, true);

  assert.deepEqual(Object.keys(state.priceRange).sort(), ['max', 'min']);
  assert.equal(
    state.priceRange.min === null
      || (typeof state.priceRange.min === 'number' && Number.isFinite(state.priceRange.min)),
    true,
  );
  assert.equal(
    state.priceRange.max === null
      || (typeof state.priceRange.max === 'number' && Number.isFinite(state.priceRange.max)),
    true,
  );
  if (state.priceRange.min !== null && state.priceRange.max !== null) {
    assert.equal(state.priceRange.min <= state.priceRange.max, true);
  }

  assert.equal(
    state.lastPrice === null
      || (typeof state.lastPrice === 'number' && Number.isFinite(state.lastPrice)),
    true,
  );

  assert.equal(Number.isInteger(state.candlesInView) && state.candlesInView >= 0, true);

  assert.deepEqual(Object.keys(state.visibleTimeRange).sort(), ['from', 'to']);
  assert.equal(
    state.visibleTimeRange.from === null
      || (Number.isInteger(state.visibleTimeRange.from) && state.visibleTimeRange.from >= 0),
    true,
  );
  assert.equal(
    state.visibleTimeRange.to === null
      || (Number.isInteger(state.visibleTimeRange.to) && state.visibleTimeRange.to >= 0),
    true,
  );
  if (state.visibleTimeRange.from !== null && state.visibleTimeRange.to !== null) {
    assert.equal(state.visibleTimeRange.from <= state.visibleTimeRange.to, true);
  }

  assert.deepEqual(Object.keys(state.scale).sort(), ['auto', 'invert', 'log', 'percent']);
  assert.equal(typeof state.scale.auto, 'boolean');
  assert.equal(typeof state.scale.log, 'boolean');
  assert.equal(typeof state.scale.percent, 'boolean');
  assert.equal(typeof state.scale.invert, 'boolean');

  assert.deepEqual(Object.keys(state.toggles).sort(), ['footprint', 'heatmap', 'tpo']);
  assert.equal(typeof state.toggles.footprint, 'boolean');
  assert.equal(typeof state.toggles.tpo, 'boolean');
  assert.equal(typeof state.toggles.heatmap, 'boolean');
}

test('createDeskDebug R5 exposes extended fields while preserving existing schema and deepFreeze', () => {
  const debug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '5m',
      barCount: 500,
      priceRange: { min: 64120.5, max: 65890.25 },
      lastPrice: 65432.1,
      candlesInView: 84,
      visibleTimeRange: { from: 1730000000, to: 1730025200 },
      scale: { auto: true, log: false, percent: false, invert: true },
      toggles: { footprint: true, tpo: false, heatmap: true },
      footprint: {
        barsWithData: 250,
        expectedBars: 500,
        partialBars: 3,
        backfill: { state: 'running', progress: 0.5 },
      },
      tpo: { enabled: false, sessions: 2 },
    }),
    getHeatmapState: () => ({
      enabled: true,
      columns: 120,
      collectedSince: 1730000000123.9,
    }),
  });

  const state = debug.getState();
  assertExtendedSchema(state);
  assert.deepEqual(state, {
    symbol: 'BTCUSDT',
    interval: '5m',
    barCount: 500,
    priceRange: { min: 64120.5, max: 65890.25 },
    lastPrice: 65432.1,
    candlesInView: 84,
    visibleTimeRange: { from: 1730000000, to: 1730025200 },
    scale: { auto: true, log: false, percent: false, invert: true },
    toggles: { footprint: true, tpo: false, heatmap: true },
    footprint: {
      barsWithData: 250,
      expectedBars: 500,
      ratio: 0.5,
      partialBars: 3,
      backfill: {
        state: 'running',
        progress: 0.5,
      },
    },
    tpo: {
      enabled: false,
      sessions: 2,
    },
    heatmap: {
      enabled: true,
      columns: 120,
      collectedSince: 1730000000123,
    },
  });

  assert.equal(Object.isFrozen(state), true);
  assert.equal(Object.isFrozen(state.priceRange), true);
  assert.equal(Object.isFrozen(state.visibleTimeRange), true);
  assert.equal(Object.isFrozen(state.scale), true);
  assert.equal(Object.isFrozen(state.toggles), true);
  assert.equal(Object.isFrozen(state.footprint), true);
  assert.equal(Object.isFrozen(state.footprint.backfill), true);
  assert.equal(Object.isFrozen(state.tpo), true);
  assert.equal(Object.isFrozen(state.heatmap), true);

  assert.throws(() => {
    state.priceRange.min = 0;
  }, TypeError);
  assert.throws(() => {
    state.visibleTimeRange.to = 0;
  }, TypeError);
  assert.throws(() => {
    state.scale.auto = false;
  }, TypeError);
  assert.throws(() => {
    state.toggles.heatmap = false;
  }, TypeError);
  assert.throws(() => {
    state.lastPrice = 1;
  }, TypeError);
});

test('createDeskDebug R5 normalizes missing, NaN, Infinity, reversed ranges, and throwing getters', () => {
  const empty = createDeskDebug({ extended: true });
  const emptyState = empty.getState();
  assertExtendedSchema(emptyState);
  assert.deepEqual(emptyState.priceRange, { min: null, max: null });
  assert.equal(emptyState.lastPrice, null);
  assert.equal(emptyState.candlesInView, 0);
  assert.deepEqual(emptyState.visibleTimeRange, { from: null, to: null });
  assert.deepEqual(emptyState.scale, { auto: false, log: false, percent: false, invert: false });
  assert.deepEqual(emptyState.toggles, { footprint: false, tpo: false, heatmap: false });

  const broken = createDeskDebug({
    getWorkspaceState: () => ({
      priceRange: { min: Number.POSITIVE_INFINITY, max: '65000' },
      lastPrice: Number.NaN,
      candlesInView: 42.9,
      visibleTimeRange: { from: 1730000500.8, to: 1730000100.2 },
      scale: { auto: 1, log: '', percent: 0, invert: 'yes' },
      toggles: null,
      footprint: { enabled: true },
      tpo: { enabled: 1 },
    }),
    getHeatmapState: () => ({
      enabled: true,
    }),
  });

  const brokenState = broken.getState();
  assertExtendedSchema(brokenState);
  assert.deepEqual(brokenState.priceRange, { min: null, max: null });
  assert.equal(brokenState.lastPrice, null);
  assert.equal(brokenState.candlesInView, 42);
  assert.deepEqual(brokenState.visibleTimeRange, { from: 1730000100, to: 1730000500 });
  assert.deepEqual(brokenState.scale, { auto: true, log: false, percent: false, invert: true });
  assert.deepEqual(brokenState.toggles, { footprint: true, tpo: true, heatmap: true });

  const reversedPrice = createDeskDebug({
    getWorkspaceState: () => ({
      priceRange: { min: 70000, max: 68000 },
      lastPrice: -0,
      candlesInView: -5,
      visibleTimeRange: { from: -10, to: Number.NaN },
      scale: 'invalid',
    }),
  });
  const reversedState = reversedPrice.getState();
  assertExtendedSchema(reversedState);
  assert.deepEqual(reversedState.priceRange, { min: 68000, max: 70000 });
  assert.equal(Object.is(reversedState.lastPrice, 0), true);
  assert.equal(reversedState.candlesInView, 0);
  assert.deepEqual(reversedState.visibleTimeRange, { from: null, to: null });
  assert.deepEqual(reversedState.scale, { auto: false, log: false, percent: false, invert: false });

  const throwing = createDeskDebug({
    extended: true,
    getWorkspaceState: () => {
      throw new Error('not ready');
    },
    getHeatmapState: () => {
      throw new Error('not ready');
    },
    getInteractionState: () => {
      throw new Error('not ready');
    },
  });
  const throwingState = throwing.getState();
  assertExtendedSchema(throwingState);
  assert.deepEqual(throwingState.priceRange, { min: null, max: null });
  assert.equal(throwingState.lastPrice, null);
  assert.equal(throwingState.candlesInView, 0);
});

test('createDeskDebug R5 never exposes write methods, keys, tokens, or internal controllers', () => {
  const fakeWindow = {};
  installDeskDebug(
    {
      getWorkspaceState: () => ({
        symbol: 'ETHUSDT',
        interval: '15m',
        barCount: 100,
        apiKey: 'dummy-key-value',
        token: 'dummy-token-value',
        secret: 'dummy-secret-value',
        priceRange: { min: 3000, max: 3200, internalScale: {} },
        lastPrice: 3150,
        candlesInView: 50,
        visibleTimeRange: { from: 1730000000, to: 1730003600, extra: 'x' },
        scale: { auto: true, log: false, percent: false, invert: false, setScale() {} },
        toggles: { footprint: false, tpo: true, heatmap: false, toggleFn() {} },
      }),
    },
    fakeWindow,
  );

  const state = fakeWindow.deskDebug.getState();
  assertExtendedSchema(state);

  const serialized = JSON.stringify(state);
  assert.equal(serialized.includes('dummy-key-value'), false);
  assert.equal(serialized.includes('dummy-token-value'), false);
  assert.equal(serialized.includes('dummy-secret-value'), false);
  assert.equal('internalScale' in state.priceRange, false);
  assert.equal('extra' in state.visibleTimeRange, false);
  assert.equal('setScale' in state.scale, false);
  assert.equal('toggleFn' in state.toggles, false);
});

test('createDeskDebug R5 merges getInteractionState and enables extended schema', () => {
  const debug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '1m',
      barCount: 200,
      scale: { auto: true, log: false, percent: false, invert: false },
      footprint: { enabled: true },
    }),
    getInteractionState: () => ({
      priceRange: { min: 60000, max: 62000 },
      lastPrice: 61234.5,
      candlesInView: 60,
      visibleTimeRange: { from: 1730000000, to: 1730003600 },
      scale: { log: true, invert: true },
      toggles: { heatmap: true },
    }),
  });

  const state = debug.getState();
  assertExtendedSchema(state);
  assert.deepEqual(state.priceRange, { min: 60000, max: 62000 });
  assert.equal(state.lastPrice, 61234.5);
  assert.equal(state.candlesInView, 60);
  assert.deepEqual(state.visibleTimeRange, { from: 1730000000, to: 1730003600 });
  assert.deepEqual(state.scale, { auto: true, log: true, percent: false, invert: true });
  assert.deepEqual(state.toggles, { footprint: true, tpo: false, heatmap: true });
});

test('createDeskDebug R5 normalizes priceRange { from, to } shape to { min, max }', () => {
  const debug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '1m',
      barCount: 10,
      priceRange: { from: 100, to: 200 },
    }),
  });

  const state = debug.getState();
  assertExtendedSchema(state);
  assert.deepEqual(state.priceRange, { min: 100, max: 200 });
});
