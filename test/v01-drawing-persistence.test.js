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

/**
 * Faithful mock of openalgo-charts' createChartGrid persistence behavior:
 * - Persists `grid` (active layout/panes) and `grid-drawings` (per-cell, per-instrument map)
 *   into `storage` when `persist` is enabled.
 * - On creation, restores `grid` + `grid-drawings` and exposes `grid.restored = { applied: true }`.
 * - `grid.applyWorkspace(payload)` mimics openalgo-charts `Fd(e, t, new Map())`: it replaces
 *   `drawingsByCell` with a fresh Map containing ONLY the active instrument's drawings from `payload`,
 *   then persists that wiped map back to `storage`.
 */
function createPersistentGridFactory({ enableGridPersist = true } = {}) {
  let applyWorkspaceCalls = 0;

  function createGrid(_container, opts) {
    const storage = opts.storage;
    const ns = typeof opts.persist === 'string' ? opts.persist : 'default';
    const gridKey = `oac:${ns}:grid`;
    const drawKey = `oac:${ns}:grid-drawings`;

    let cells = [];
    let activeId = 'p0';
    let layout = { rows: 1, columns: 1, preset: opts.preset || '1x1', slots: [] };
    let drawingsByCell = new Map();
    let restored = null;
    const gridListeners = new Map();

    const emitGrid = (ev, payload) => {
      for (const fn of gridListeners.get(ev) || []) fn(payload);
    };

    const instKey = (ex, sym) => `${ex}:${sym}`;

    function persistNow() {
      if (!enableGridPersist || !opts.persist || !storage) return;
      storage.setItem(gridKey, JSON.stringify(getWorkspace()));
      const charts = {};
      for (const c of cells) {
        const m = drawingsByCell.get(c.id);
        if (m && m.size > 0) charts[c.id] = Object.fromEntries(m);
      }
      storage.setItem(drawKey, JSON.stringify({ version: 1, charts }));
    }

    function makeCell(id, { symbol, exchange, interval, initialDrawings }) {
      let curSym = symbol;
      let curEx = exchange;
      let curInt = interval;
      const chartListeners = new Map();
      const widgetListeners = new Map();
      let undoStack = [];
      let redoStack = [];

      if (!drawingsByCell.has(id)) drawingsByCell.set(id, new Map());
      const cellMap = drawingsByCell.get(id);
      if (initialDrawings) {
        cellMap.set(instKey(curEx, curSym), JSON.parse(JSON.stringify(initialDrawings)));
      }
      const getDoc = () => {
        const k = instKey(curEx, curSym);
        if (!cellMap.has(k)) cellMap.set(k, { version: 2, drawings: [] });
        return cellMap.get(k);
      };
      const emitChart = (ev, p) => {
        for (const fn of chartListeners.get(ev) || []) fn(p);
      };
      const emitWidget = (ev, p) => {
        for (const fn of widgetListeners.get(ev) || []) fn(p);
      };

      const draw = {
        toJSON: () => JSON.parse(JSON.stringify(getDoc())),
        list: () => JSON.parse(JSON.stringify(getDoc().drawings)),
        add(d) {
          undoStack.push(JSON.parse(JSON.stringify(getDoc().drawings)));
          redoStack = [];
          getDoc().drawings.push(JSON.parse(JSON.stringify(d)));
          persistNow();
          emitChart('drawing:change', { ids: [d.id], kind: 'add' });
        },
        update(idToUpd, patch) {
          undoStack.push(JSON.parse(JSON.stringify(getDoc().drawings)));
          redoStack = [];
          const target = getDoc().drawings.find(x => x.id === idToUpd);
          if (target) Object.assign(target, patch);
          persistNow();
          emitChart('drawing:change', { ids: [idToUpd], kind: 'update' });
        },
        remove(idToDel) {
          undoStack.push(JSON.parse(JSON.stringify(getDoc().drawings)));
          redoStack = [];
          const doc = getDoc();
          doc.drawings = doc.drawings.filter(x => x.id !== idToDel);
          persistNow();
          emitChart('drawing:change', { ids: [idToDel], kind: 'remove' });
        },
        undo() {
          if (!undoStack.length) return false;
          redoStack.push(JSON.parse(JSON.stringify(getDoc().drawings)));
          getDoc().drawings = undoStack.pop();
          persistNow();
          emitChart('drawing:change', { ids: [], kind: 'undo' });
          return true;
        },
        redo() {
          if (!redoStack.length) return false;
          undoStack.push(JSON.parse(JSON.stringify(getDoc().drawings)));
          getDoc().drawings = redoStack.pop();
          persistNow();
          emitChart('drawing:change', { ids: [], kind: 'redo' });
          return true;
        },
      };

      const chart = {
        isDestroyed: false,
        on(ev, fn) {
          if (!chartListeners.has(ev)) chartListeners.set(ev, new Set());
          chartListeners.get(ev).add(fn);
          return () => chartListeners.get(ev)?.delete(fn);
        },
        emit: emitChart,
        panes: () => [{ addPrimitive() {}, removePrimitive() {} }],
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        setVisibleLogicalRange() {},
        getDataContext: () => ({ symbol: curSym, exchange: curEx, interval: curInt }),
      };

      const widget = {
        isDestroyed: false,
        chart,
        draw,
        series: { getData: () => [] },
        symbol: () => curSym,
        exchange: () => curEx,
        interval: () => curInt,
        chartType: () => 'candlestick',
        setSymbol(sym, ex = curEx) {
          curSym = sym;
          curEx = ex;
          persistNow();
          emitWidget('symbol', { symbol: curSym, exchange: curEx });
        },
        setInterval(intv) {
          curInt = intv;
          persistNow();
          emitWidget('interval', { interval: curInt });
        },
        on(ev, fn) {
          if (!widgetListeners.has(ev)) widgetListeners.set(ev, new Set());
          widgetListeners.get(ev).add(fn);
          return () => widgetListeners.get(ev)?.delete(fn);
        },
      };

      return { id, widget, element: null };
    }

    function getWorkspace() {
      const cols = layout.columns || 1;
      return {
        layout: {
          rows: layout.rows,
          columns: layout.columns,
          preset: layout.preset,
          slots: cells.map((c, idx) => ({
            paneId: c.id,
            row: Math.floor(idx / cols),
            column: idx % cols,
            rowSpan: 1,
            columnSpan: 1,
          })),
        },
        panes: cells.map(c => ({
          id: c.id,
          symbol: c.widget.symbol(),
          exchange: c.widget.exchange(),
          interval: c.widget.interval(),
          chartType: 'candlestick',
          chart: { version: 1, drawings: c.widget.draw.toJSON() },
          settings: {},
        })),
        activePaneId: activeId,
        sync: { crosshair: true, viewport: true, symbol: false, interval: false },
      };
    }

    function applyInternal(payload, restoredDrawingsMap) {
      drawingsByCell = restoredDrawingsMap;
      cells = payload.panes.map(p =>
        makeCell(p.id, {
          symbol: p.symbol,
          exchange: p.exchange,
          interval: p.interval,
          initialDrawings: p.chart?.drawings,
        }),
      );
      layout = { ...payload.layout };
      activeId = payload.activePaneId;
      persistNow();
      emitGrid('layout', { reason: 'workspace' });
      return { applied: true };
    }

    function setPreset(nextPreset) {
      const dims = {
        '1x1': [1, 1],
        '1x2': [1, 2],
        '2x1': [2, 1],
        '2x2': [2, 2],
      }[nextPreset] || [1, 1];
      const [rows, columns] = dims;
      const needed = rows * columns;
      while (cells.length < needed) {
        const idx = cells.length;
        cells.push(
          makeCell(`p${idx}`, {
            symbol: opts.symbol,
            exchange: opts.exchange,
            interval: opts.interval,
          }),
        );
      }
      if (cells.length > needed) {
        cells = cells.slice(0, needed);
      }
      layout = { rows, columns, preset: nextPreset, slots: [] };
      if (!cells.some(c => c.id === activeId)) activeId = cells[0].id;
      persistNow();
      emitGrid('layout', { reason: 'preset' });
    }

    if (enableGridPersist && opts.persist && storage) {
      const rawGrid = storage.getItem(gridKey);
      if (rawGrid) {
        const parsedGrid = JSON.parse(rawGrid);
        const rawDraw = storage.getItem(drawKey);
        const dMap = new Map();
        if (rawDraw) {
          const parsedDraw = JSON.parse(rawDraw);
          for (const [cid, entries] of Object.entries(parsedDraw.charts || {})) {
            dMap.set(cid, new Map(Object.entries(entries)));
          }
        }
        restored = applyInternal(parsedGrid, dMap);
      }
    }

    if (!cells.length) {
      cells = [
        makeCell('p0', {
          symbol: opts.symbol,
          exchange: opts.exchange,
          interval: opts.interval,
        }),
      ];
      persistNow();
    }

    return {
      isDestroyed: false,
      ready: Promise.resolve(),
      get restored() {
        return restored;
      },
      cells: () => cells,
      active: () => cells.find(c => c.id === activeId) || cells[0],
      setActive(id) {
        if (cells.some(c => c.id === id)) {
          activeId = id;
          persistNow();
          emitGrid('active', { id });
        }
      },
      setPreset,
      getWorkspace,
      applyWorkspace(payload) {
        applyWorkspaceCalls += 1;
        return applyInternal(payload, new Map());
      },
      on(ev, fn) {
        if (!gridListeners.has(ev)) gridListeners.set(ev, new Set());
        gridListeners.get(ev).add(fn);
        return () => gridListeners.get(ev)?.delete(fn);
      },
      destroy() {
        persistNow();
      },
    };
  }

  return {
    createGrid,
    getApplyWorkspaceCalls: () => applyWorkspaceCalls,
  };
}

const dummyClient = { fetchBars: async () => ({ bars: [] }), subscribe: () => () => {} };

test('V01-(1): BTC rect -> ETH rect -> BTC return -> reload preserves BOTH BTC and ETH drawings', async () => {
  const storage = createMemoryStorage();
  const factory1 = createPersistentGridFactory();
  const ws1 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory1.createGrid,
  });
  await ws1.ready;
  await ws1.restoreLast();

  const w1 = ws1.activeWidget();
  w1.draw.add({ id: 'btc-rect-1', tool: 'rectangle', points: [{ time: 100, price: 60000 }] });
  w1.setSymbol('ETHUSDT', 'crypto');
  await ws1.autoSave({ rightOpen: true, bottomOpen: false });
  w1.draw.add({ id: 'eth-rect-1', tool: 'rectangle', points: [{ time: 100, price: 3000 }] });
  w1.setSymbol('BTCUSDT', 'crypto');
  await ws1.autoSave({ rightOpen: true, bottomOpen: false });
  ws1.destroy();

  const factory2 = createPersistentGridFactory();
  const ws2 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;
  const res = await ws2.restoreLast();
  assert.equal(res.restored, true);
  assert.equal(res.source, 'autosave');
  assert.deepEqual(res.panelState, { rightOpen: true, bottomOpen: false });
  assert.equal(factory2.getApplyWorkspaceCalls(), 0, 'restoreLast must not clobber grid.restored via applyWorkspace');

  const w2 = ws2.activeWidget();
  assert.deepEqual(w2.draw.list().map(d => d.id), ['btc-rect-1']);
  w2.setSymbol('ETHUSDT', 'crypto');
  assert.deepEqual(w2.draw.list().map(d => d.id), ['eth-rect-1']);
  ws2.destroy();
});

test('V01-(2): rect1 -> bottom panel toggle x2 -> rect2 -> reload keeps BOTH rectangles', async () => {
  const storage = createMemoryStorage();
  let autoSavePanelState = { rightOpen: true, bottomOpen: false };
  const factory1 = createPersistentGridFactory();
  const ws1 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory1.createGrid,
    onDrawingChange: () => {
      void ws1.autoSave(autoSavePanelState);
    },
  });
  await ws1.ready;
  await ws1.restoreLast();

  const w1 = ws1.activeWidget();
  w1.draw.add({ id: 'rect-1', tool: 'rectangle' });
  autoSavePanelState = { rightOpen: true, bottomOpen: true };
  await ws1.autoSave(autoSavePanelState);
  autoSavePanelState = { rightOpen: true, bottomOpen: false };
  await ws1.autoSave(autoSavePanelState);
  w1.draw.add({ id: 'rect-2', tool: 'rectangle' });
  ws1.destroy();

  const factory2 = createPersistentGridFactory();
  const ws2 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;
  const res = await ws2.restoreLast();
  assert.equal(res.restored, true);
  assert.deepEqual(ws2.activeWidget().draw.list().map(d => d.id), ['rect-1', 'rect-2']);
  ws2.destroy();
});

test('V01-(3): deleting remaining drawing does NOT resurrect after reload', async () => {
  const storage = createMemoryStorage();
  const factory1 = createPersistentGridFactory();
  const ws1 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory1.createGrid,
  });
  await ws1.ready;
  await ws1.restoreLast();

  const w1 = ws1.activeWidget();
  w1.draw.add({ id: 'rect-del', tool: 'rectangle' });
  await ws1.autoSave({ rightOpen: true, bottomOpen: false });
  w1.draw.remove('rect-del');
  ws1.destroy();

  const factory2 = createPersistentGridFactory();
  const ws2 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;
  await ws2.restoreLast();
  assert.deepEqual(ws2.activeWidget().draw.list(), []);
  ws2.destroy();
});

test('V01-(4): add, move/update, delete, undo, redo all refresh lastAutosave even without grid-level persist', async () => {
  const storage = createMemoryStorage();
  const drawingEvents = [];
  const factory1 = createPersistentGridFactory({ enableGridPersist: false });
  const ws1 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory1.createGrid,
    onDrawingChange(info) {
      drawingEvents.push(info.event?.kind);
      void ws1.autoSave({ rightOpen: true, bottomOpen: false });
    },
  });
  await ws1.ready;
  await ws1.restoreLast();

  const w1 = ws1.activeWidget();
  w1.draw.add({ id: 'd1', tool: 'rectangle', price: 100 });
  w1.draw.update('d1', { price: 150 });
  w1.draw.add({ id: 'd2', tool: 'trend-line', price: 200 });
  w1.draw.remove('d2');
  assert.equal(w1.draw.undo(), true); // restores d2
  assert.equal(w1.draw.redo(), true); // removes d2 again
  assert.deepEqual(drawingEvents, ['add', 'update', 'add', 'remove', 'undo', 'redo']);
  ws1.destroy();

  // Reload with non-persisted grid -> falls back to meta.lastAutosave.grid
  const factory2 = createPersistentGridFactory({ enableGridPersist: false });
  const ws2 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;
  const res = await ws2.restoreLast();
  assert.equal(res.restored, true);
  assert.equal(factory2.getApplyWorkspaceCalls(), 1);
  assert.deepEqual(ws2.activeWidget().draw.list(), [{ id: 'd1', tool: 'rectangle', price: 150 }]);
  ws2.destroy();
});

test('V01-(5): split-screen (2x1 & 2x2), multiple symbols, and multiple intervals preserve all drawings across reload', async () => {
  const storage = createMemoryStorage();
  const factory1 = createPersistentGridFactory();
  const ws1 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory1.createGrid,
  });
  await ws1.ready;
  await ws1.restoreLast();

  ws1.setPreset('1x2');
  const [cell0, cell1] = ws1.cells();

  // Cell 0: BTC 5m -> draw -> switch to SOL 15m -> draw -> switch back to BTC 1h
  cell0.widget.setSymbol('BTCUSDT', 'crypto');
  cell0.widget.setInterval('5m');
  cell0.widget.draw.add({ id: 'p0-btc-1', tool: 'rectangle' });
  cell0.widget.setSymbol('SOLUSDT', 'crypto');
  cell0.widget.setInterval('15m');
  cell0.widget.draw.add({ id: 'p0-sol-1', tool: 'horizontal-line' });
  cell0.widget.setSymbol('BTCUSDT', 'crypto');
  cell0.widget.setInterval('1h');

  // Cell 1: ETH 4h -> draw two -> move second -> delete first
  cell1.widget.setSymbol('ETHUSDT', 'crypto');
  cell1.widget.setInterval('4h');
  cell1.widget.draw.add({ id: 'p1-eth-1', tool: 'rectangle', price: 3000 });
  cell1.widget.draw.add({ id: 'p1-eth-2', tool: 'trend-line', price: 3100 });
  cell1.widget.draw.update('p1-eth-2', { price: 3250 });
  cell1.widget.draw.remove('p1-eth-1');
  await ws1.autoSave({ rightOpen: false, bottomOpen: true });
  ws1.destroy();

  // Reload
  const factory2 = createPersistentGridFactory();
  const ws2 = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;
  const res = await ws2.restoreLast();
  assert.equal(res.restored, true);
  assert.deepEqual(res.panelState, { rightOpen: false, bottomOpen: true });

  const restoredCells = ws2.cells();
  assert.equal(restoredCells.length, 2);
  const [r0, r1] = restoredCells;
  assert.equal(r0.widget.symbol(), 'BTCUSDT');
  assert.equal(r0.widget.interval(), '1h');
  assert.deepEqual(r0.widget.draw.list().map(d => d.id), ['p0-btc-1']);

  // Switching Cell 0 back to SOL preserves its drawing across reload
  r0.widget.setSymbol('SOLUSDT', 'crypto');
  assert.deepEqual(r0.widget.draw.list().map(d => d.id), ['p0-sol-1']);

  // Cell 1 keeps ETH 4h moved drawing and does not resurrect deleted p1-eth-1
  assert.equal(r1.widget.symbol(), 'ETHUSDT');
  assert.equal(r1.widget.interval(), '4h');
  assert.deepEqual(r1.widget.draw.list(), [{ id: 'p1-eth-2', tool: 'trend-line', price: 3250 }]);
  ws2.destroy();
});

test('V01-(6): legacy saved user drawings in lastAutosave.grid are still restored when grid has no prior persisted state', async () => {
  const storage = createMemoryStorage();
  const legacyMeta = {
    version: 1,
    activeId: null,
    panelStates: {},
    cellStates: {},
    lastAutosave: {
      grid: {
        layout: {
          rows: 1,
          columns: 1,
          preset: '1x1',
          slots: [{ paneId: 'p0', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }],
        },
        panes: [
          {
            id: 'p0',
            symbol: 'BTCUSDT',
            exchange: 'crypto',
            interval: '15m',
            chartType: 'candlestick',
            chart: {
              version: 1,
              drawings: {
                version: 2,
                drawings: [{ id: 'legacy-rect', tool: 'rectangle', points: [] }],
              },
            },
            settings: {},
          },
        ],
        activePaneId: 'p0',
        sync: { crosshair: true, viewport: true, symbol: false, interval: false },
      },
      panelState: { rightOpen: true, bottomOpen: true },
      cellStates: {},
      activeWorkspaceId: null,
      savedAt: Date.now() - 1000,
    },
  };
  storage.setItem('market-desk-workspaces-meta-v1', JSON.stringify(legacyMeta));

  const factory = createPersistentGridFactory();
  const ws = createChartWorkspace({
    container: {},
    storage,
    client: dummyClient,
    createGrid: factory.createGrid,
  });
  await ws.ready;
  const res = await ws.restoreLast();
  assert.equal(res.restored, true);
  assert.equal(res.source, 'autosave');
  assert.equal(factory.getApplyWorkspaceCalls(), 1);
  assert.equal(ws.activeWidget().interval(), '15m');
  assert.deepEqual(ws.activeWidget().draw.list().map(d => d.id), ['legacy-rect']);
  ws.destroy();
});

test('V01-(7): src/main.js wires onDrawingChange to workspace.autoSave guarded by !isRestoring', async () => {
  const mainSource = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSource, /onDrawingChange\s*\(\s*\)\s*\{[\s\S]*?if\s*\(\s*!isRestoring\s*\)[\s\S]*?autoSave/);
});
