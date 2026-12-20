import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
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
 * - Storage keys: `oac-widget:<ns>:grid` and `oac-widget:<ns>:grid-drawings`.
 * - `draw:add` / `draw:remove` / `symbol` / `interval` / `setPreset` -> microtask persist.
 * - `draw:update` / `objects:change` -> 250ms debounced persist (Dc).
 * - `indicatorRemoved` -> NOT persisted by openalgo-charts Md(e, t).
 * - `applyWorkspace(doc)` -> mimics Fd(e, t, new Map()): resets per-instrument drawings Map.
 */
function createFaithfulOpenAlgoGridFactory() {
  function createGrid(_container, opts) {
    const storage = opts.storage;
    const ns = typeof opts.persist === 'string' ? opts.persist : 'default';
    const gridKey = `oac-widget:${ns}:grid`;
    const drawKey = `oac-widget:${ns}:grid-drawings`;

    let cells = [];
    let activeId = 'p0';
    let layout = { rows: 1, columns: 1, preset: opts.preset || '1x1', slots: [] };
    let drawingsByCell = new Map();
    let restored = null;
    let saveTimer = 0;
    let saveQueued = false;
    let destroyed = false;
    const gridListeners = new Map();

    const emitGrid = (ev, payload) => {
      for (const fn of gridListeners.get(ev) || []) fn(payload);
    };
    const instKey = (ex, sym) => `${encodeURIComponent(ex)}:${encodeURIComponent(sym)}`;

    function persistNow() {
      if (!opts.persist || !storage || destroyed) return;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = 0;
      }
      saveQueued = false;
      storage.setItem(gridKey, JSON.stringify(getWorkspace()));
      const charts = {};
      for (const c of cells) {
        const m = drawingsByCell.get(c.id);
        if (m && m.size > 0) charts[c.id] = Object.fromEntries(m);
      }
      storage.setItem(drawKey, JSON.stringify({ version: 1, charts }));
    }

    function scheduleMicro() {
      if (!saveQueued) {
        saveQueued = true;
        queueMicrotask(() => {
          if (saveQueued) persistNow();
        });
      }
    }

    function scheduleDebounced() {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = 0;
        persistNow();
      }, 250);
    }

    function makeCell(id, {
      symbol = opts.symbol || 'BTCUSDT',
      exchange = opts.exchange || 'crypto',
      interval = opts.interval || '5m',
      drawings = [],
      indicators = [],
    } = {}) {
      const widgetListeners = new Map();
      const chartListeners = new Map();
      let curSym = symbol;
      let curEx = exchange;
      let curInt = interval;
      let curDrawings = JSON.parse(JSON.stringify(drawings));
      let curIndicators = JSON.parse(JSON.stringify(indicators));
      const undoStack = [];
      const redoStack = [];

      const emitW = (ev, payload) => {
        for (const fn of widgetListeners.get(ev) || []) fn(payload);
      };
      const emitC = (ev, payload) => {
        for (const fn of chartListeners.get(ev) || []) fn(payload);
      };

      function saveCellDrawings() {
        let m = drawingsByCell.get(id);
        if (!m) {
          m = new Map();
          drawingsByCell.set(id, m);
        }
        m.set(instKey(curEx, curSym), { version: 2, drawings: JSON.parse(JSON.stringify(curDrawings)) });
      }

      if (!drawingsByCell.has(id)) drawingsByCell.set(id, new Map());
      if (curDrawings.length > 0) saveCellDrawings();

      const chart = {
        on(ev, fn) {
          if (!chartListeners.has(ev)) chartListeners.set(ev, new Set());
          chartListeners.get(ev).add(fn);
          return () => chartListeners.get(ev)?.delete(fn);
        },
        emit: emitC,
        indicators: () => JSON.parse(JSON.stringify(curIndicators)),
        addIndicator(ind) {
          curIndicators.push(JSON.parse(JSON.stringify(ind)));
          emitC('objects:change', {});
          scheduleDebounced();
        },
        removeIndicator(indId) {
          curIndicators = curIndicators.filter(i => i.id !== indId);
          // Matches openalgo-charts core _forgetIndicator: emits indicatorRemoved, not objects:change.
          emitC('indicatorRemoved', { instanceId: indId });
        },
      };

      const draw = {
        toJSON: () => ({ version: 2, drawings: JSON.parse(JSON.stringify(curDrawings)) }),
        fromJSON(doc) {
          curDrawings = JSON.parse(JSON.stringify(doc?.drawings || []));
          saveCellDrawings();
        },
        add(d) {
          undoStack.push(JSON.parse(JSON.stringify(curDrawings)));
          redoStack.length = 0;
          curDrawings.push(JSON.parse(JSON.stringify(d)));
          saveCellDrawings();
          emitC('draw:add', { drawing: d });
          emitC('drawing:change', { kind: 'add', ids: [d.id] });
          scheduleMicro();
        },
        update(dId, patch) {
          undoStack.push(JSON.parse(JSON.stringify(curDrawings)));
          redoStack.length = 0;
          curDrawings = curDrawings.map(d => (d.id === dId ? { ...d, ...patch } : d));
          saveCellDrawings();
          emitC('draw:update', { drawing: curDrawings.find(d => d.id === dId) });
          emitC('drawing:change', { kind: 'update', ids: [dId] });
          scheduleDebounced();
        },
        remove(dId) {
          undoStack.push(JSON.parse(JSON.stringify(curDrawings)));
          redoStack.length = 0;
          const prev = curDrawings.find(d => d.id === dId);
          curDrawings = curDrawings.filter(d => d.id !== dId);
          saveCellDrawings();
          emitC('draw:remove', { drawing: prev });
          emitC('drawing:change', { kind: 'remove', ids: [dId] });
          scheduleMicro();
        },
        undo() {
          if (!undoStack.length) return false;
          redoStack.push(JSON.parse(JSON.stringify(curDrawings)));
          curDrawings = undoStack.pop();
          saveCellDrawings();
          emitC('draw:update', { history: true });
          emitC('drawing:change', { kind: 'undo', ids: curDrawings.map(d => d.id) });
          scheduleDebounced();
          return true;
        },
        redo() {
          if (!redoStack.length) return false;
          undoStack.push(JSON.parse(JSON.stringify(curDrawings)));
          curDrawings = redoStack.pop();
          saveCellDrawings();
          emitC('draw:update', { history: true });
          emitC('drawing:change', { kind: 'redo', ids: curDrawings.map(d => d.id) });
          scheduleDebounced();
          return true;
        },
      };

      const instrumentDrawings = {
        key: () => instKey(curEx, curSym),
        document: ({ symbol: s, exchange: e }) => drawingsByCell.get(id)?.get(instKey(e, s)) ?? null,
        setDocument({ symbol: s, exchange: e }, doc) {
          const k = instKey(e, s);
          if (k === instKey(curEx, curSym)) {
            curDrawings = JSON.parse(JSON.stringify(doc?.drawings || []));
            saveCellDrawings();
          } else {
            let m = drawingsByCell.get(id);
            if (!m) {
              m = new Map();
              drawingsByCell.set(id, m);
            }
            m.set(k, JSON.parse(JSON.stringify(doc)));
          }
        },
      };

      const widget = {
        chart,
        draw,
        instrumentDrawings,
        symbol: () => curSym,
        exchange: () => curEx,
        interval: () => curInt,
        chartType: () => 'candlestick',
        setSymbol(s, e = curEx) {
          saveCellDrawings();
          curSym = s;
          curEx = e;
          const stored = drawingsByCell.get(id)?.get(instKey(curEx, curSym));
          curDrawings = stored ? JSON.parse(JSON.stringify(stored.drawings || [])) : [];
          emitW('symbol', { symbol: curSym, exchange: curEx });
          scheduleMicro();
        },
        setInterval(iv) {
          curInt = iv;
          emitW('interval', { interval: curInt });
          scheduleMicro();
        },
        on(ev, fn) {
          if (!widgetListeners.has(ev)) widgetListeners.set(ev, new Set());
          widgetListeners.get(ev).add(fn);
          return () => widgetListeners.get(ev)?.delete(fn);
        },
        destroy() {
          widget.isDestroyed = true;
        },
        isDestroyed: false,
      };

      return { id, widget, element: null };
    }

    function getWorkspace() {
      return {
        version: 1,
        layout: {
          ...layout,
          slots: cells.map((c, i) => ({ paneId: c.id, row: Math.floor(i / (layout.columns || 1)), column: i % (layout.columns || 1), rowSpan: 1, columnSpan: 1 })),
        },
        panes: cells.map(c => ({
          id: c.id,
          symbol: c.widget.symbol(),
          exchange: c.widget.exchange(),
          interval: c.widget.interval(),
          chartType: 'candlestick',
          drawings: c.widget.draw.toJSON(),
          chart: { version: 2, indicators: c.widget.chart.indicators() },
        })),
        activePaneId: activeId,
        sync: { viewport: false, crosshair: false, symbol: false, interval: false },
      };
    }

    function applyDoc(doc, drawingsMap) {
      drawingsByCell = drawingsMap;
      cells = doc.panes.map(p => makeCell(p.id, {
        symbol: p.symbol,
        exchange: p.exchange,
        interval: p.interval,
        drawings: p.drawings?.drawings || [],
        indicators: p.chart?.indicators || [],
      }));
      layout = { ...doc.layout };
      activeId = doc.activePaneId || cells[0]?.id || 'p0';
      return { applied: true };
    }

    if (opts.persist && storage) {
      const rawGrid = storage.getItem(gridKey);
      if (rawGrid) {
        const parsedGrid = JSON.parse(rawGrid);
        const rawDraw = storage.getItem(drawKey);
        const parsedDraw = rawDraw ? JSON.parse(rawDraw) : { version: 1, charts: {} };
        const dMap = new Map();
        for (const [cid, entries] of Object.entries(parsedDraw.charts || {})) {
          dMap.set(cid, new Map(Object.entries(entries)));
        }
        restored = applyDoc(parsedGrid, dMap);
      }
    }

    if (!cells.length) {
      cells = [makeCell('p0')];
      layout = { rows: 1, columns: 1, preset: '1x1', slots: [{ paneId: 'p0', row: 0, column: 0, rowSpan: 1, columnSpan: 1 }] };
    }

    return {
      get restored() { return restored; },
      get isDestroyed() { return destroyed; },
      cells: () => cells,
      active: () => cells.find(c => c.id === activeId) || cells[0],
      layout: () => ({ ...layout }),
      getWorkspace,
      setPreset(preset) {
        const count = preset === '2x2' ? 4 : preset === '1x2' || preset === '2x1' ? 2 : 1;
        while (cells.length < count) cells.push(makeCell(`p${cells.length}`));
        while (cells.length > count) {
          const rem = cells.pop();
          drawingsByCell.delete(rem.id);
        }
        layout = {
          rows: preset === '2x2' ? 2 : preset === '2x1' ? 2 : 1,
          columns: preset === '2x2' ? 2 : preset === '1x2' ? 2 : 1,
          preset,
          slots: cells.map((c, i) => ({ paneId: c.id, row: Math.floor(i / (layout.columns || 1)), column: i % (layout.columns || 1), rowSpan: 1, columnSpan: 1 })),
        };
        scheduleMicro();
        emitGrid('layout', { reason: 'preset' });
      },
      applyWorkspace(doc) {
        const res = applyDoc(doc, new Map());
        scheduleMicro();
        emitGrid('layout', { reason: 'workspace' });
        return res;
      },
      on(ev, fn) {
        if (!gridListeners.has(ev)) gridListeners.set(ev, new Set());
        gridListeners.get(ev).add(fn);
        return () => gridListeners.get(ev)?.delete(fn);
      },
      destroy({ flushPending = false } = {}) {
        if (flushPending && (saveTimer || saveQueued)) persistNow();
        if (saveTimer) {
          clearTimeout(saveTimer);
          saveTimer = 0;
        }
        saveQueued = false;
        destroyed = true;
      },
    };
  }
  return { createGrid };
}

const fakeClient = {
  subscribe: () => () => {},
  getHistory: async () => ({ bars: [] }),
};

test('W01-1: deleting active workspace keeps detached autosave unattributed across autoSave and persisted reload', async () => {
  const syncStorage = createMemoryStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const ws1 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws1.ready;

  ws1.setPreset('1x2');
  const wsA = await ws1.saveWorkspace('분할 A', { rightOpen: true });

  ws1.setPreset('2x2');
  const wsB = await ws1.saveWorkspace('분할 B', { bottomOpen: true });
  await new Promise(r => setTimeout(r, 20));

  const del = await ws1.deleteWorkspace(wsB.id);
  assert.equal(del.activeId, wsA.id);

  // Subsequent autoSave (e.g. drawing edit or pagehide before reload) must NOT overwrite null with wsA.id
  await ws1.autoSave();
  const listBeforeReload = await ws1.listWorkspaces();
  assert.equal(listBeforeReload.find(w => w.id === wsA.id)?.active, true);
  ws1.destroy();

  // Reload with grid.restored.applied === true
  const ws2 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws2.ready;
  const restored = await ws2.restoreLast();
  assert.equal(restored.restored, true);
  assert.equal(restored.id, null);
  assert.equal(ws2.getLayout().preset, '2x2');

  const listAfterReload = await ws2.listWorkspaces();
  assert.equal(listAfterReload.find(w => w.id === wsA.id)?.active, true);

  // Explicitly loading wsA re-attaches active workspace cleanly
  const loadedA = await ws2.loadWorkspace(wsA.id);
  assert.equal(loadedA.applied, true);
  const listAfterLoadA = await ws2.listWorkspaces();
  assert.equal(listAfterLoadA.find(w => w.id === wsA.id)?.active, true);
  ws2.destroy();
});

test('W01-2: removed indicator does NOT resurrect after reload with grid persist enabled (debounced & immediate pagehide)', async () => {
  const syncStorage = createMemoryStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const ws1 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws1.ready;

  ws1.setPreset('1x2');
  ws1.cells()[0].widget.chart.addIndicator({ id: 'sma-1', name: 'SMA', period: 9 });
  ws1.cells()[1].widget.chart.addIndicator({ id: 'ema-1', name: 'EMA', period: 21 });
  // Wait >250ms so openalgo-charts Dc persists both indicators to oac-widget:md-grid-v1:grid
  await new Promise(r => setTimeout(r, 300));

  // Remove sma-1 on cell 0 and wait for 80ms scheduleIndicatorAutoSave
  ws1.cells()[0].widget.chart.removeIndicator('sma-1');
  await new Promise(r => setTimeout(r, 140));
  ws1.destroy();

  const ws2 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws2.ready;
  await ws2.restoreLast();
  assert.equal(ws2.cells()[0].widget.chart.indicators().length, 0);
  assert.equal(ws2.cells()[1].widget.chart.indicators().length, 1);

  // Remove ema-1 and simulate immediate pagehide autoSave (<80ms) before reload
  ws2.cells()[1].widget.chart.removeIndicator('ema-1');
  await ws2.autoSave();
  ws2.destroy();

  const ws3 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws3.ready;
  await ws3.restoreLast();
  assert.equal(ws3.cells()[0].widget.chart.indicators().length, 0);
  assert.equal(ws3.cells()[1].widget.chart.indicators().length, 0);
  ws3.destroy();
});

test('W01-3: drawing add/move/delete/undo/redo survive immediate reload before 250ms grid debounce', async () => {
  const syncStorage = createMemoryStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const ws1 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws1.ready;

  const w1 = ws1.cells()[0].widget;
  w1.draw.add({ id: 'd1', tool: 'horizontal-line', price: 100 });
  w1.draw.add({ id: 'd2', tool: 'horizontal-line', price: 200 });
  await new Promise(r => setTimeout(r, 20));

  // Move d1 and reload immediately without waiting 250ms
  w1.draw.update('d1', { price: 275 });
  ws1.destroy();

  const ws2 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws2.ready;
  await ws2.restoreLast();
  const w2 = ws2.cells()[0].widget;
  assert.equal(w2.draw.toJSON().drawings.find(d => d.id === 'd1')?.price, 275);

  // Delete d2, undo, redo, then immediate reload -> d2 must stay deleted
  w2.draw.remove('d2');
  assert.equal(w2.draw.toJSON().drawings.length, 1);
  w2.draw.undo();
  assert.equal(w2.draw.toJSON().drawings.length, 2);
  w2.draw.redo();
  assert.equal(w2.draw.toJSON().drawings.length, 1);
  ws2.destroy();

  const ws3 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws3.ready;
  await ws3.restoreLast();
  const ids = ws3.cells()[0].widget.draw.toJSON().drawings.map(d => d.id);
  assert.deepEqual(ids, ['d1']);
  ws3.destroy();
});

test('W01-4: workspace save/export/import/load preserves active and non-active instruments drawings without resurrecting deleted ones', async () => {
  const syncStorage = createMemoryStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const ws1 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws1.ready;

  // Draw on BTCUSDT, switch to ETHUSDT, draw on ETHUSDT, delete one ETH drawing
  const w1 = ws1.cells()[0].widget;
  w1.draw.add({ id: 'btc-1', tool: 'horizontal-line', price: 90000 });
  w1.setSymbol('ETHUSDT', 'crypto');
  w1.draw.add({ id: 'eth-1', tool: 'horizontal-line', price: 3000 });
  w1.draw.add({ id: 'eth-del', tool: 'horizontal-line', price: 3100 });
  w1.draw.remove('eth-del');
  await new Promise(r => setTimeout(r, 20));

  const savedA = await ws1.saveWorkspace('작업공간 A');
  const exportedJson = await ws1.exportWorkspaceJson(savedA.id);
  const imported = await ws1.importWorkspaceJson(exportedJson);

  // Loading imported workspace (calls grid.applyWorkspace which wipes e.drawings in openalgo-charts)
  const loaded = await ws1.loadWorkspace(imported.id);
  assert.equal(loaded.applied, true);
  await new Promise(r => setTimeout(r, 20));

  // Active ETHUSDT keeps eth-1 and does NOT resurrect eth-del
  assert.deepEqual(ws1.cells()[0].widget.draw.toJSON().drawings.map(d => d.id), ['eth-1']);

  // Switching back to BTCUSDT preserves btc-1
  ws1.cells()[0].widget.setSymbol('BTCUSDT', 'crypto');
  assert.deepEqual(ws1.cells()[0].widget.draw.toJSON().drawings.map(d => d.id), ['btc-1']);
  await ws1.autoSave();
  ws1.destroy();

  // Reload confirms both BTCUSDT and ETHUSDT drawings persist cleanly
  const ws2 = createChartWorkspace({
    container: {},
    client: fakeClient,
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
  });
  await ws2.ready;
  await ws2.restoreLast();
  assert.deepEqual(ws2.cells()[0].widget.draw.toJSON().drawings.map(d => d.id), ['btc-1']);
  ws2.cells()[0].widget.setSymbol('ETHUSDT', 'crypto');
  assert.deepEqual(ws2.cells()[0].widget.draw.toJSON().drawings.map(d => d.id), ['eth-1']);
  ws2.destroy();
});

test('W01-5: server restart cycle + mixed drawing/split/indicator/workspace reload keeps state intact', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-w01-srv-'));
  const port = 18895;

  async function startServer() {
    const child = spawn(process.execPath, ['server/server.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        MARKETDESK_DATA_DIR: dataDir,
        MARKETDESK_NO_BROWSER: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`);
        if (res.ok) return child;
      } catch {
        // retry until listening
      }
      await new Promise(r => setTimeout(r, 150));
    }
    child.kill();
    throw new Error('server failed to start');
  }

  async function stopServer(child) {
    if (!child || child.exitCode !== null) return;
    await new Promise(resolve => {
      child.once('exit', resolve);
      child.kill('SIGTERM');
      setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
        resolve();
      }, 2000);
    });
  }

  const syncStorage = createMemoryStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  let srv = await startServer();

  try {
    const ws1 = createChartWorkspace({
      container: {},
      client: fakeClient,
      storage: syncStorage,
      workspaceStorage: wsStorage,
      createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
    });
    await ws1.ready;

    ws1.setPreset('2x1');
    ws1.cells()[0].widget.draw.add({ id: 'p0-btc', tool: 'trend-line', price: 91000 });
    ws1.cells()[1].widget.setSymbol('SOLUSDT', 'crypto');
    ws1.cells()[1].widget.setInterval('15m');
    ws1.cells()[1].widget.draw.add({ id: 'p1-sol', tool: 'horizontal-line', price: 180 });
    ws1.cells()[0].widget.chart.addIndicator({ id: 'rsi-1', name: 'RSI' });
    await new Promise(r => setTimeout(r, 300));
    ws1.cells()[0].widget.chart.removeIndicator('rsi-1');
    ws1.cells()[1].widget.draw.update('p1-sol', { price: 195 });
    const saved = await ws1.saveWorkspace('재시작 전');
    ws1.destroy();

    // Restart real server on same port and dataDir
    await stopServer(srv);
    srv = await startServer();
    const healthRes = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(healthRes.status, 200);

    // Reload workspace after server restart
    const ws2 = createChartWorkspace({
      container: {},
      client: fakeClient,
      storage: syncStorage,
      workspaceStorage: wsStorage,
      createGrid: createFaithfulOpenAlgoGridFactory().createGrid,
    });
    await ws2.ready;
    const restored = await ws2.restoreLast();
    assert.equal(restored.restored, true);
    assert.equal(restored.id, saved.id);
    assert.equal(ws2.getLayout().preset, '2x1');
    assert.equal(ws2.cells()[0].widget.chart.indicators().length, 0);
    assert.deepEqual(ws2.cells()[0].widget.draw.toJSON().drawings.map(d => d.id), ['p0-btc']);
    assert.equal(ws2.cells()[1].widget.symbol(), 'SOLUSDT');
    assert.equal(ws2.cells()[1].widget.interval(), '15m');
    assert.equal(ws2.cells()[1].widget.draw.toJSON().drawings[0]?.price, 195);
    ws2.destroy();
  } finally {
    await stopServer(srv);
  }
});
