import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeskDebug, installDeskDebug } from '../src/desk-debug.js';

function assertConsistentSchema(state) {
  assert.deepEqual(
    Object.keys(state).sort(),
    ['barCount', 'footprint', 'heatmap', 'interval', 'symbol', 'tpo'],
  );
  assert.equal(typeof state.symbol, 'string');
  assert.equal(typeof state.interval, 'string');
  assert.equal(Number.isInteger(state.barCount), true);
  assert.equal(state.barCount >= 0, true);

  assert.deepEqual(
    Object.keys(state.footprint).sort(),
    ['backfill', 'barsWithData', 'expectedBars', 'partialBars', 'ratio'],
  );
  assert.equal(Number.isInteger(state.footprint.barsWithData), true);
  assert.equal(state.footprint.barsWithData >= 0, true);
  assert.equal(Number.isInteger(state.footprint.expectedBars), true);
  assert.equal(state.footprint.expectedBars >= 0, true);
  assert.equal(Number.isInteger(state.footprint.partialBars), true);
  assert.equal(state.footprint.partialBars >= 0, true);
  assert.equal(typeof state.footprint.ratio, 'number');
  assert.equal(Number.isFinite(state.footprint.ratio), true);
  assert.equal(state.footprint.ratio >= 0 && state.footprint.ratio <= 1, true);

  assert.deepEqual(
    Object.keys(state.footprint.backfill).sort(),
    ['progress', 'state'],
  );
  assert.equal(typeof state.footprint.backfill.state, 'string');
  assert.equal(typeof state.footprint.backfill.progress, 'number');
  assert.equal(Number.isFinite(state.footprint.backfill.progress), true);
  assert.equal(
    state.footprint.backfill.progress >= 0 && state.footprint.backfill.progress <= 1,
    true,
  );

  assert.deepEqual(Object.keys(state.tpo).sort(), ['enabled', 'sessions']);
  assert.equal(typeof state.tpo.enabled, 'boolean');
  assert.equal(Number.isInteger(state.tpo.sessions), true);
  assert.equal(state.tpo.sessions >= 0, true);

  assert.deepEqual(
    Object.keys(state.heatmap).sort(),
    ['collectedSince', 'columns', 'enabled'],
  );
  assert.equal(typeof state.heatmap.enabled, 'boolean');
  assert.equal(Number.isInteger(state.heatmap.columns), true);
  assert.equal(state.heatmap.columns >= 0, true);
  assert.equal(
    state.heatmap.collectedSince === null
      || (Number.isInteger(state.heatmap.collectedSince) && state.heatmap.collectedSince >= 0),
    true,
  );
}

test('createDeskDebug returns frozen accessor with expected summary schema', () => {
  const debug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '5m',
      barCount: 500,
      footprint: {
        barsWithData: 250,
        expectedBars: 500,
        partialBars: 3,
        backfill: { state: 'running', progress: 0.5 },
      },
      tpo: { enabled: true, sessions: 4 },
    }),
    getHeatmapState: () => ({
      enabled: true,
      columns: 120,
      collectedSince: 1730000000123.9,
    }),
  });

  assert.equal(Object.isFrozen(debug), true);
  assert.deepEqual(Object.keys(debug), ['getState']);

  const state = debug.getState();
  assertConsistentSchema(state);
  assert.deepEqual(state, {
    symbol: 'BTCUSDT',
    interval: '5m',
    barCount: 500,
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
      enabled: true,
      sessions: 4,
    },
    heatmap: {
      enabled: true,
      columns: 120,
      collectedSince: 1730000000123,
    },
  });

  assert.equal(Object.isFrozen(state), true);
  assert.equal(Object.isFrozen(state.footprint), true);
  assert.equal(Object.isFrozen(state.footprint.backfill), true);
  assert.equal(Object.isFrozen(state.tpo), true);
  assert.equal(Object.isFrozen(state.heatmap), true);
  assert.throws(() => {
    state.symbol = 'ETHUSDT';
  }, TypeError);
});

test('createDeskDebug handles uninitialized, undefined, NaN, out-of-range, and throwing getters', () => {
  const empty = createDeskDebug();
  const emptyState = empty.getState();
  assertConsistentSchema(emptyState);
  assert.deepEqual(emptyState, {
    symbol: '',
    interval: '',
    barCount: 0,
    footprint: {
      barsWithData: 0,
      expectedBars: 0,
      ratio: 0,
      partialBars: 0,
      backfill: {
        state: 'idle',
        progress: 0,
      },
    },
    tpo: {
      enabled: false,
      sessions: 0,
    },
    heatmap: {
      enabled: false,
      columns: 0,
      collectedSince: null,
    },
  });

  const broken = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 123,
      interval: null,
      barCount: Number.NaN,
      footprint: {
        barsWithData: -10,
        expectedBars: Number.POSITIVE_INFINITY,
        ratio: Number.NaN,
        partialBars: 2.8,
        backfill: {
          state: '',
          progress: 1.7,
        },
      },
      tpo: {
        enabled: 1,
        sessions: -3,
      },
    }),
    getHeatmapState: () => ({
      enabled: undefined,
      columns: Number.NaN,
      collectedSince: Number.NaN,
    }),
  });

  const brokenState = broken.getState();
  assertConsistentSchema(brokenState);
  assert.deepEqual(brokenState, {
    symbol: '',
    interval: '',
    barCount: 0,
    footprint: {
      barsWithData: 0,
      expectedBars: 0,
      ratio: 0,
      partialBars: 2,
      backfill: {
        state: 'idle',
        progress: 1,
      },
    },
    tpo: {
      enabled: true,
      sessions: 0,
    },
    heatmap: {
      enabled: false,
      columns: 0,
      collectedSince: null,
    },
  });

  const throwing = createDeskDebug({
    getWorkspaceState: () => {
      throw new Error('workspace not ready');
    },
    getHeatmapState: () => {
      throw new Error('heatmap not ready');
    },
  });
  const throwingState = throwing.getState();
  assertConsistentSchema(throwingState);
  assert.equal(throwingState.heatmap.collectedSince, null);
});

test('createDeskDebug never exposes write methods, orders, keys, tokens, or internal controllers', () => {
  const debug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'ETHUSDT',
      interval: '15m',
      barCount: 100,
      apiKey: 'dummy-key-value',
      token: 'dummy-token-value',
      secret: 'dummy-secret-value',
      workspace: { internal: true },
      orderController: { placeOrder() {} },
      setSymbol() {},
      footprint: {
        barsWithData: 50,
        expectedBars: 100,
        ratio: 2.5,
        partialBars: 1,
        internalCache: { secret: true },
        backfill: { state: 'done', progress: -0.4, retryFn() {} },
      },
      tpo: { enabled: false, sessions: 0, engine: {} },
    }),
    getHeatmapState: () => ({
      enabled: false,
      columns: 0,
      collectedSince: -5,
      controller: {},
      token: 'dummy-hm-token',
    }),
  });

  const state = debug.getState();
  assertConsistentSchema(state);
  assert.equal(state.footprint.ratio, 1);
  assert.equal(state.footprint.backfill.progress, 0);
  assert.equal(state.heatmap.collectedSince, null);

  const serialized = JSON.stringify(state);
  assert.equal(serialized.includes('dummy-key-value'), false);
  assert.equal(serialized.includes('dummy-token-value'), false);
  assert.equal(serialized.includes('dummy-secret-value'), false);
  assert.equal(serialized.includes('dummy-hm-token'), false);
  assert.equal('orderController' in state, false);
  assert.equal('workspace' in state, false);
  assert.equal('setSymbol' in state, false);
  assert.equal('controller' in state.heatmap, false);
});

test('installDeskDebug registers non-writable deskDebug on target and handles missing target', () => {
  const fakeWindow = {};
  const installed = installDeskDebug(
    {
      getWorkspaceState: () => ({ symbol: 'SOLUSDT', interval: '1m', barCount: 10 }),
      getHeatmapState: () => ({ enabled: true, columns: 5, collectedSince: 0 }),
    },
    fakeWindow,
  );

  assert.equal(fakeWindow.deskDebug, installed);
  assert.equal(Object.isFrozen(fakeWindow.deskDebug), true);

  const desc = Object.getOwnPropertyDescriptor(fakeWindow, 'deskDebug');
  assert.equal(desc?.writable, false);
  assert.equal(desc?.configurable, false);
  assert.equal(desc?.enumerable, true);

  assert.throws(() => {
    fakeWindow.deskDebug = { hacked: true };
  }, TypeError);
  assert.throws(() => {
    fakeWindow.deskDebug.getState = () => null;
  }, TypeError);
  assert.throws(() => {
    delete fakeWindow.deskDebug;
  }, TypeError);

  assert.equal(fakeWindow.deskDebug.getState().symbol, 'SOLUSDT');
  assert.equal(fakeWindow.deskDebug.getState().heatmap.collectedSince, 0);

  // Re-installing on locked target does not throw and keeps original accessor.
  const second = installDeskDebug({ getWorkspaceState: () => ({ symbol: 'XRPUSDT' }) }, fakeWindow);
  assert.equal(second, installed);

  // Missing target (e.g. Node without window) returns accessor without throwing.
  const headless = installDeskDebug({}, undefined);
  assertConsistentSchema(headless.getState());
});
