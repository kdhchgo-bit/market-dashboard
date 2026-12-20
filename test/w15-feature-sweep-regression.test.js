import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createChartWorkspace } from '../src/chart-workspace.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

function createStrictOpenAlgoGridFactory({
  restoredAsFunction = true,
  initialRestored = null,
} = {}) {
  let applyWorkspaceCalls = 0;
  let invalidateCalls = 0;
  let globalInvalidateLevels = [];

  function createGrid(_container, opts) {
    const scaleOptions = { marginBottom: 0.1 };
    const priceScale = {
      options: scaleOptions,
      setOptions(next) {
        Object.assign(scaleOptions, next);
      },
    };
    const chartListeners = new Map();
    const chart = {
      // Real openalgo-charts Aa.invalidate(e) invokes e(pending) unconditionally.
      invalidate(fn) {
        if (typeof fn !== 'function') {
          throw new TypeError('e is not a function');
        }
        invalidateCalls += 1;
        fn({
          invalidateGlobal(level) {
            globalInvalidateLevels.push(level);
          },
          invalidatePane() {},
        });
      },
      on(ev, cb) {
        if (!chartListeners.has(ev)) chartListeners.set(ev, new Set());
        chartListeners.get(ev).add(cb);
        return () => chartListeners.get(ev)?.delete(cb);
      },
      getVisibleLogicalRange() {
        return { from: 0, to: 100 };
      },
      timeScale() {
        return {
          getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
          timeToCoordinate: () => 100,
          coordinateToTime: () => 1700000000,
        };
      },
      priceToCoordinate: () => 100,
      coordinateToPrice: () => 100,
      destroy() {},
    };

    const series = {
      priceScale: () => priceScale,
      style: () => ({}),
      setStyle() {},
      data: () => [],
      setData() {},
    };

    let sym = opts.symbol || 'BTCUSDT';
    let ex = opts.exchange || 'crypto';
    let iv = opts.interval || '5m';
    const widgetListeners = new Map();
    const widget = {
      chart,
      series,
      isDestroyed: false,
      symbol: () => sym,
      exchange: () => ex,
      interval: () => iv,
      setSymbol(nextSym, nextEx) {
        sym = nextSym;
        if (nextEx) ex = nextEx;
      },
      setInterval(nextIv) {
        iv = nextIv;
      },
      on(ev, cb) {
        if (!widgetListeners.has(ev)) widgetListeners.set(ev, new Set());
        widgetListeners.get(ev).add(cb);
        return () => widgetListeners.get(ev)?.delete(cb);
      },
      getState: () => ({
        version: 1,
        symbol: sym,
        exchange: ex,
        interval: iv,
        chartType: 'candlestick',
        chart: { version: 1, drawings: { version: 2, drawings: [] } },
      }),
      destroy() {
        widget.isDestroyed = true;
      },
    };

    const cell = { id: 'p0', widget, element: null };
    const gridListeners = new Map();

    const grid = {
      ready: Promise.resolve(),
      isDestroyed: false,
      restored: restoredAsFunction ? () => initialRestored : initialRestored,
      cells: () => [cell],
      active: () => cell,
      on(ev, cb) {
        if (!gridListeners.has(ev)) gridListeners.set(ev, new Set());
        gridListeners.get(ev).add(cb);
        return () => gridListeners.get(ev)?.delete(cb);
      },
      getWorkspace: () => ({
        layout: {
          rows: 1,
          columns: 1,
          slots: [{ paneId: 'p0', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }],
          preset: '1x1',
          rowWeights: [1],
          columnWeights: [1],
        },
        panes: [
          {
            id: 'p0',
            symbol: sym,
            exchange: ex,
            interval: iv,
            chartType: 'candlestick',
            chart: { version: 1, drawings: { version: 2, drawings: [] } },
          },
        ],
        activePaneId: 'p0',
        sync: { crosshair: true, viewport: true, symbol: false, interval: false },
      }),
      applyWorkspace() {
        applyWorkspaceCalls += 1;
        return { applied: true };
      },
      setPreset() {},
      destroy() {
        grid.isDestroyed = true;
      },
    };
    return grid;
  }

  return {
    createGrid,
    getApplyWorkspaceCalls: () => applyWorkspaceCalls,
    getInvalidateCalls: () => invalidateCalls,
    getGlobalInvalidateLevels: () => globalInvalidateLevels.slice(),
  };
}

test('W15-1: toggling footprint, heatmap, and TPO passes callback to openalgo-charts chart.invalidate(fn)', async () => {
  const storage = createMemoryStorage();
  const factory = createStrictOpenAlgoGridFactory();
  const workspace = createChartWorkspace({
    container: null,
    storage,
    workspaceStorage: storage,
    createGrid: factory.createGrid,
    client: { call: async () => ({}), subscribe: () => () => {} },
  });

  await workspace.ready;

  assert.doesNotThrow(() => workspace.toggleFootprint());
  assert.doesNotThrow(() => workspace.toggleFootprint());

  assert.doesNotThrow(() => workspace.toggleHeatmapOverlay());
  assert.doesNotThrow(() => workspace.toggleHeatmapOverlay());

  assert.doesNotThrow(() => workspace.toggleTpo());
  assert.doesNotThrow(() => workspace.toggleTpo());

  assert.ok(factory.getInvalidateCalls() >= 6, `expected >= 6 invalidate(fn) calls, got ${factory.getInvalidateCalls()}`);
  assert.ok(
    factory.getGlobalInvalidateLevels().every((lvl) => lvl === 3),
    'every invalidate callback should request INVALIDATE_FULL (3)',
  );

  workspace.destroy();
});

test('W15-2: src/chart-workspace.js has no bare widget.chart.invalidate() call without callback', async () => {
  const src = await readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.equal(
    /\.invalidate\?\.\(\s*\)/.test(src),
    false,
    'widget.chart?.invalidate?.() without a callback crashes openalgo-charts in the browser',
  );
  assert.equal(
    /\.invalidate\(\s*\)/.test(src),
    false,
    'chart.invalidate() without a callback crashes openalgo-charts in the browser',
  );
});

test('W15-3: restoreLast() calls grid.restored() when openalgo-charts exposes restored as a function', async () => {
  const storage = createMemoryStorage();
  storage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({
      version: 1,
      activeId: null,
      panelStates: {},
      cellStates: {},
      lastAutosave: {
        grid: {
          layout: {
            rows: 1,
            columns: 1,
            slots: [{ paneId: 'p0', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }],
            preset: '1x1',
            rowWeights: [1],
            columnWeights: [1],
          },
          panes: [
            {
              id: 'p0',
              symbol: '005930',
              exchange: 'kr',
              interval: '5m',
              chartType: 'candlestick',
              chart: { version: 1, drawings: { version: 2, drawings: [] } },
            },
          ],
          activePaneId: 'p0',
          sync: { crosshair: true, viewport: true, symbol: false, interval: false },
        },
        savedAt: Date.now(),
      },
    }),
  );

  const restoredReport = { applied: true };
  const factory = createStrictOpenAlgoGridFactory({
    restoredAsFunction: true,
    initialRestored: restoredReport,
  });

  const workspace = createChartWorkspace({
    container: null,
    storage,
    workspaceStorage: storage,
    createGrid: factory.createGrid,
    client: { call: async () => ({}), subscribe: () => () => {} },
  });

  const result = await workspace.restoreLast();
  assert.equal(result.restored, true);
  assert.equal(result.source, 'autosave');
  assert.equal(result.report?.applied, true);
  assert.equal(
    factory.getApplyWorkspaceCalls(),
    0,
    'restoreLast() must NOT call grid.applyWorkspace() when grid.restored().applied is true',
  );

  workspace.destroy();
});

test('W15-4: restoreLast() remains compatible when grid.restored is a plain object', async () => {
  const storage = createMemoryStorage();
  const factory = createStrictOpenAlgoGridFactory({
    restoredAsFunction: false,
    initialRestored: { applied: true },
  });

  const workspace = createChartWorkspace({
    container: null,
    storage,
    workspaceStorage: storage,
    createGrid: factory.createGrid,
    client: { call: async () => ({}), subscribe: () => () => {} },
  });

  const result = await workspace.restoreLast();
  assert.equal(result.restored, true);
  assert.equal(result.report?.applied, true);
  assert.equal(factory.getApplyWorkspaceCalls(), 0);

  workspace.destroy();
});
