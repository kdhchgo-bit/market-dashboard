import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import { createChartWorkspace } from '../src/chart-workspace.js';

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }
    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
    }
    contains(token) {
      return this._set.has(token);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || '').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new FakeClassList();
      this.title = '';
      this._text = '';
    }
    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._sync(val);
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
      this._text = String(val ?? '');
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'title') this.title = str;
      if (name.startsWith('data-')) {
        const dsKey = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[dsKey] = str;
      }
    }
    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const dsKey = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.hasOwn(this.dataset, dsKey)) return String(this.dataset[dsKey]);
      }
      return null;
    }
    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        node.parentNode = null;
      }
      return node;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    querySelector(selector) {
      if (selector === '.cell-quality-badge') {
        for (const child of this.children) {
          if (child.classList.contains('cell-quality-badge')) return child;
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
      }
      return null;
    }
  }

  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function createMemorySyncStorage(initial = {}) {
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
    _dump() {
      return Object.fromEntries(map);
    },
  };
}

function createStubClient() {
  return {
    async search() {
      return [];
    },
    async getBars() {
      return { bars: [], source: 'stub', tick: 0, quality: { mode: 'realtime' } };
    },
    async getPrints() {
      return { prints: [] };
    },
    subscribeTrades() {
      return { close() {} };
    },
    subscribeDepth() {
      return { close() {} };
    },
  };
}

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createStubGridFactory(doc) {
  let latestGrid = null;
  let forceRejectNextApply = null;
  const layoutEvents = [];

  function createGrid(container, opts = {}) {
    let preset = opts.preset ?? '1x1';
    let gridDestroyed = false;
    let seq = 0;
    let activeId = null;
    let links = { crosshair: true, viewport: true, symbol: false, interval: false };
    let rowWeights = [...(CHART_GRID_LAYOUTS[preset]?.rowWeights ?? [1])];
    let columnWeights = [...(CHART_GRID_LAYOUTS[preset]?.columnWeights ?? [1])];
    const gridListeners = new Map();
    const cells = [];

    function emitGrid(type, payload) {
      if (type === 'layout') {
        layoutEvents.push({ ...payload, preset });
      }
      const set = gridListeners.get(type);
      if (!set) return;
      for (const fn of [...set]) fn(payload);
    }

    function createCell(id, paneSpec = {}) {
      const element = doc.createElement('div');
      element.className = 'oac-grid__cell';
      element.dataset.cellId = id;
      container.appendChild(element);

      if (typeof opts.feed === 'function') {
        opts.feed({ id });
      }

      const widgetListeners = new Map();
      const chartListeners = new Map();
      let symbol = paneSpec.symbol ?? opts.symbol ?? 'BTCUSDT';
      let exchange = paneSpec.exchange ?? opts.exchange ?? 'crypto';
      let interval = paneSpec.interval ?? opts.interval ?? '5m';
      let chartType = paneSpec.chartType ?? 'candles';
      let chartState = paneSpec.chart
        ? cloneJson(paneSpec.chart)
        : { version: 2, indicators: [], drawings: [] };
      let tz = chartState.timezone ?? opts.timezone ?? 'Asia/Seoul';
      let minMove = 0;
      let marginBottom = 0.1;

      function emit(map, type, payload) {
        const set = map.get(type);
        if (!set) return;
        for (const fn of [...set]) fn(payload);
      }

      const widget = {
        id,
        container: element,
        isDestroyed: false,
        symbol: () => symbol,
        exchange: () => exchange,
        interval: () => interval,
        chartType: () => chartType,
        setSymbol(nextSymbol, nextExchange) {
          symbol = nextSymbol;
          if (nextExchange !== undefined) exchange = nextExchange;
          emit(widgetListeners, 'symbol', { symbol, exchange });
        },
        setInterval(nextInterval) {
          interval = nextInterval;
          emit(widgetListeners, 'interval', { interval });
        },
        setChartType(nextType) {
          chartType = nextType;
        },
        on(type, fn) {
          if (!widgetListeners.has(type)) widgetListeners.set(type, new Set());
          widgetListeners.get(type).add(fn);
          return () => widgetListeners.get(type)?.delete(fn);
        },
        chart: {
          isDestroyed: false,
          timezone: () => tz,
          setTimezone(nextTz) {
            tz = nextTz;
            chartState.timezone = nextTz;
          },
          on(type, fn) {
            if (!chartListeners.has(type)) chartListeners.set(type, new Set());
            chartListeners.get(type).add(fn);
            return () => chartListeners.get(type)?.delete(fn);
          },
          addPrimitive() {},
          removePrimitive() {},
          setVisibleLogicalRange() {},
        },
        series: {
          getData: () => [],
          priceScale: () => ({
            options: { minMove, marginBottom },
            setOptions(next) {
              if (next.minMove !== undefined) minMove = next.minMove;
              if (next.marginBottom !== undefined) marginBottom = next.marginBottom;
            },
          }),
        },
        destroy() {
          if (widget.isDestroyed) return;
          widget.isDestroyed = true;
          widget.chart.isDestroyed = true;
          emit(chartListeners, 'destroy');
        },
      };

      return { id, element, widget, row: 0, column: 0, rowSpan: 1, columnSpan: 1, linkGroup: null };
    }

    function destroyCell(cell) {
      cell.widget.destroy();
      cell.element.remove();
    }

    function applyLayoutPreset(nextPreset) {
      const spec = CHART_GRID_LAYOUTS[nextPreset];
      if (!spec) throw new RangeError(`Unknown preset: ${nextPreset}`);
      preset = nextPreset;
      rowWeights = [...spec.rowWeights];
      columnWeights = [...spec.columnWeights];
      while (cells.length > spec.slots.length) {
        destroyCell(cells.pop());
      }
      while (cells.length < spec.slots.length) {
        cells.push(createCell(`cell-${++seq}`));
      }
      for (let i = 0; i < cells.length; i++) {
        Object.assign(cells[i], spec.slots[i]);
      }
      if (!cells.some(c => c.id === activeId)) {
        activeId = cells[0]?.id ?? null;
      }
    }

    applyLayoutPreset(preset);

    const grid = {
      root: container,
      ready: Promise.resolve(),
      get isDestroyed() {
        return gridDestroyed;
      },
      cells: () => [...cells],
      active: () => cells.find(c => c.id === activeId) ?? cells[0] ?? null,
      setActive(id) {
        if (!cells.some(c => c.id === id)) return false;
        activeId = id;
        emitGrid('active', { id });
        return true;
      },
      layout() {
        const spec = CHART_GRID_LAYOUTS[preset] ?? CHART_GRID_LAYOUTS['1x1'];
        return {
          rows: spec.rows,
          columns: spec.columns,
          preset,
          rowWeights: [...rowWeights],
          columnWeights: [...columnWeights],
        };
      },
      setPreset(nextPreset) {
        applyLayoutPreset(nextPreset);
        emitGrid('layout', { reason: 'preset' });
      },
      setTrackWeights(nextRows, nextCols) {
        rowWeights = [...nextRows];
        columnWeights = [...nextCols];
      },
      linkOptions: () => ({ ...links }),
      setLinks(patch) {
        links = { ...links, ...patch };
      },
      on(type, fn) {
        if (!gridListeners.has(type)) gridListeners.set(type, new Set());
        gridListeners.get(type).add(fn);
        return () => gridListeners.get(type)?.delete(fn);
      },
      getWorkspace() {
        const spec = CHART_GRID_LAYOUTS[preset] ?? CHART_GRID_LAYOUTS['1x1'];
        return {
          layout: {
            rows: spec.rows,
            columns: spec.columns,
            preset,
            rowWeights: [...rowWeights],
            columnWeights: [...columnWeights],
            slots: cells.map((cell, idx) => ({
              paneId: cell.id,
              row: spec.slots[idx]?.row ?? cell.row ?? 0,
              column: spec.slots[idx]?.column ?? cell.column ?? idx,
              rowSpan: spec.slots[idx]?.rowSpan ?? 1,
              columnSpan: spec.slots[idx]?.columnSpan ?? 1,
            })),
          },
          panes: cells.map(cell => ({
            id: cell.id,
            symbol: cell.widget.symbol(),
            exchange: cell.widget.exchange(),
            interval: cell.widget.interval(),
            chartType: cell.widget.chartType(),
            chart: { version: 2, timezone: cell.widget.chart.timezone(), indicators: [], drawings: [] },
          })),
          activePaneId: activeId || cells[0]?.id || 'cell-1',
          sync: { ...links },
        };
      },
      applyWorkspace(wsDoc) {
        if (forceRejectNextApply) {
          const reason = forceRejectNextApply;
          forceRejectNextApply = null;
          return { applied: false, reason };
        }
        if (!wsDoc || !Array.isArray(wsDoc.panes) || wsDoc.panes.length === 0) {
          return { applied: false, reason: 'invalid workspace' };
        }
        preset = wsDoc.layout?.preset || `${wsDoc.layout?.rows ?? 1}x${wsDoc.layout?.columns ?? 1}`;
        rowWeights = Array.isArray(wsDoc.layout?.rowWeights)
          ? [...wsDoc.layout.rowWeights]
          : [...(CHART_GRID_LAYOUTS[preset]?.rowWeights ?? [1])];
        columnWeights = Array.isArray(wsDoc.layout?.columnWeights)
          ? [...wsDoc.layout.columnWeights]
          : [...(CHART_GRID_LAYOUTS[preset]?.columnWeights ?? [1])];
        while (cells.length > 0) {
          destroyCell(cells.pop());
        }
        for (let i = 0; i < wsDoc.panes.length; i++) {
          const pane = wsDoc.panes[i];
          const slot = wsDoc.layout?.slots?.find(s => s.paneId === pane.id) ?? {
            row: 0,
            column: i,
            rowSpan: 1,
            columnSpan: 1,
          };
          const cell = createCell(pane.id, pane);
          cell.row = slot.row;
          cell.column = slot.column;
          cell.rowSpan = slot.rowSpan ?? 1;
          cell.columnSpan = slot.columnSpan ?? 1;
          cells.push(cell);
        }
        activeId = wsDoc.activePaneId && cells.some(c => c.id === wsDoc.activePaneId)
          ? wsDoc.activePaneId
          : (cells[0]?.id ?? null);
        if (wsDoc.sync) {
          links = { ...wsDoc.sync };
        }
        emitGrid('layout', { reason: 'workspace' });
        return { applied: true };
      },
      destroy() {
        if (gridDestroyed) return;
        gridDestroyed = true;
        while (cells.length > 0) {
          destroyCell(cells.pop());
        }
        gridListeners.clear();
      },
    };

    latestGrid = grid;
    return grid;
  }

  return {
    createGrid,
    getGrid: () => latestGrid,
    layoutEvents,
    rejectNextApply(reason) {
      forceRejectNextApply = reason;
    },
  };
}

function createWorkspaceHarness({
  storage = createMemorySyncStorage(),
  workspaceStorage = createMemoryWorkspaceStorage(),
  onActiveChange,
  onQualityChange,
  onToast,
} = {}) {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const stub = createStubGridFactory(doc);
  const ws = createChartWorkspace({
    container,
    client: createStubClient(),
    storage,
    workspaceStorage,
    createGrid: stub.createGrid,
    onActiveChange,
    onQualityChange,
    onToast,
  });
  return { doc, container, stub, ws, storage, workspaceStorage };
}

test('autoSave(panelState) persists 2x2 multi-cell layout and full panelState; restoreLast() restores and applies them cleanly', async () => {
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const h1 = createWorkspaceHarness({ storage: syncStorage, workspaceStorage: wsStorage });
  await h1.ws.ready;

  h1.ws.setPreset('2x2');
  h1.stub.getGrid().setTrackWeights([1.3, 0.7], [0.8, 1.2]);
  const cells = h1.ws.cells();
  assert.equal(cells.length, 4);

  cells[0].widget.setSymbol('BTCUSDT', 'crypto');
  cells[0].widget.setInterval('5m');
  cells[1].widget.setSymbol('005930', 'kr');
  cells[1].widget.setInterval('15m');
  cells[2].widget.setSymbol('AAPL', 'us');
  cells[2].widget.setInterval('1h');
  cells[3].widget.setSymbol('KRW-BTC', 'upbit');
  cells[3].widget.setInterval('D');
  h1.stub.getGrid().setActive(cells[2].id);

  const panelState = {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 360,
    bottomOpen: true,
    bottomTab: 'alerts',
    bottomHeight: 240,
  };
  const savedAuto = await h1.ws.autoSave(panelState);
  assert.ok(savedAuto);
  assert.equal(savedAuto.activeWorkspaceId, null);
  assert.deepEqual(savedAuto.panelState, panelState);
  assert.equal(savedAuto.grid.layout.preset, '2x2');
  assert.equal(savedAuto.grid.panes.length, 4);
  assert.equal(typeof savedAuto.savedAt, 'number');

  // Mutating caller object after autoSave must not alter persisted metadata.
  panelState.rightWidth = 999;
  panelState.bottomOpen = false;

  // Calling autoSave() without panelState preserves the previously autosaved panelState.
  const followUpAuto = await h1.ws.autoSave();
  assert.deepEqual(followUpAuto.panelState, {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 360,
    bottomOpen: true,
    bottomTab: 'alerts',
    bottomHeight: 240,
  });

  h1.ws.destroy();
  // autoSave after destroy is a clean no-op returning null.
  assert.equal(await h1.ws.autoSave({ rightOpen: false }), null);

  // Restore into a fresh workspace instance sharing the same storage backends.
  const activeEvents = [];
  const qualityEvents = [];
  const h2 = createWorkspaceHarness({
    storage: syncStorage,
    workspaceStorage: wsStorage,
    onActiveChange: evt => activeEvents.push(evt),
    onQualityChange: evt => qualityEvents.push(evt),
  });
  await h2.ws.ready;
  activeEvents.length = 0;
  qualityEvents.length = 0;
  h2.stub.layoutEvents.length = 0;

  const restored = await h2.ws.restoreLast();
  assert.equal(restored.restored, true);
  assert.equal(restored.source, 'autosave');
  assert.equal(restored.id, null);
  assert.equal(restored.report?.applied, true);
  assert.deepEqual(restored.panelState, {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 360,
    bottomOpen: true,
    bottomTab: 'alerts',
    bottomHeight: 240,
  });

  const restoredLayout = h2.ws.getLayout();
  assert.equal(restoredLayout.preset, '2x2');
  assert.equal(restoredLayout.rows, 2);
  assert.equal(restoredLayout.columns, 2);
  assert.equal(restoredLayout.cellCount, 4);
  assert.deepEqual(restoredLayout.rowWeights, [1.3, 0.7]);
  assert.deepEqual(restoredLayout.columnWeights, [0.8, 1.2]);
  assert.equal(restoredLayout.activeId, cells[2].id);

  const restoredCells = h2.ws.cells();
  assert.deepEqual(
    restoredCells.map(c => `${c.widget.exchange()}:${c.widget.symbol()}:${c.widget.interval()}`),
    ['crypto:BTCUSDT:5m', 'kr:005930:15m', 'us:AAPL:1h', 'upbit:KRW-BTC:D'],
  );

  // Applying autosaved workspace emits grid 'layout' and workspace active/quality updates.
  assert.deepEqual(h2.stub.layoutEvents, [{ reason: 'workspace', preset: '2x2' }]);
  assert.ok(activeEvents.length >= 1);
  assert.equal(activeEvents.at(-1).id, cells[2].id);
  assert.equal(activeEvents.at(-1).symbol, 'AAPL');
  assert.ok(qualityEvents.length >= 1);

  h2.ws.destroy();
});

test('saveWorkspace + layout switch + loadWorkspace restores saved panelState and emits layout/active updates', async () => {
  // Note: src/chart-workspace.js returns `panelState` directly from `loadWorkspace(id)` and emits
  // grid 'layout' + `onActiveChange`/`onQualityChange` (it does not take `onPanelState` or `onLayoutChange` options).
  const activeEvents = [];
  const qualityEvents = [];
  const toasts = [];
  const { ws, stub, storage } = createWorkspaceHarness({
    onActiveChange: evt => activeEvents.push(evt),
    onQualityChange: evt => qualityEvents.push(evt),
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  await ws.ready;

  // Save workspace A (2x2) with full panelState
  ws.setPreset('2x2');
  const aCells = ws.cells();
  aCells[0].widget.setSymbol('BTCUSDT', 'crypto');
  aCells[1].widget.setSymbol('005930', 'kr');
  aCells[2].widget.setSymbol('NVDA', 'us');
  aCells[3].widget.setSymbol('KRW-ETH', 'upbit');
  stub.getGrid().setActive(aCells[1].id);

  const panelStateA = {
    rightOpen: true,
    rightTab: 'depth',
    rightWidth: 420,
    bottomOpen: false,
    bottomTab: 'screener',
    bottomHeight: 180,
  };
  const savedA = await ws.saveWorkspace('4분할 트레이딩', panelStateA);
  assert.deepEqual(savedA.panelState, panelStateA);

  // Switch layout to 1x2 and save workspace B with different panelState
  ws.setPreset('1x2');
  const bCells = ws.cells();
  bCells[0].widget.setSymbol('ETHUSDT', 'crypto');
  bCells[1].widget.setSymbol('AAPL', 'us');
  const panelStateB = {
    rightOpen: false,
    rightTab: 'watchlist',
    rightWidth: 300,
    bottomOpen: true,
    bottomTab: 'strategy',
    bottomHeight: 260,
  };
  const savedB = await ws.saveWorkspace('2분할 전략', panelStateB);
  assert.deepEqual(savedB.panelState, panelStateB);

  // Switch to 1x1 before loading workspace A
  ws.setPreset('1x1');
  assert.equal(ws.getLayout().preset, '1x1');

  activeEvents.length = 0;
  qualityEvents.length = 0;
  stub.layoutEvents.length = 0;

  const loadedA = await ws.loadWorkspace(savedA.id);
  assert.equal(loadedA.applied, true);
  assert.equal(loadedA.id, savedA.id);
  assert.equal(loadedA.name, '4분할 트레이딩');
  assert.deepEqual(loadedA.panelState, panelStateA);
  assert.equal(ws.getLayout().preset, '2x2');
  assert.equal(ws.cells().length, 4);
  assert.equal(ws.activeCell().id, aCells[1].id);
  assert.deepEqual(stub.layoutEvents, [{ reason: 'workspace', preset: '2x2' }]);
  assert.ok(activeEvents.length >= 1);
  assert.equal(activeEvents.at(-1).id, aCells[1].id);
  assert.equal(activeEvents.at(-1).symbol, '005930');
  assert.ok(qualityEvents.length >= 1);

  // Loading workspace B switches back to 1x2 and restores panelStateB
  activeEvents.length = 0;
  stub.layoutEvents.length = 0;
  const loadedB = await ws.loadWorkspace(savedB.id);
  assert.equal(loadedB.applied, true);
  assert.deepEqual(loadedB.panelState, panelStateB);
  assert.equal(ws.getLayout().preset, '1x2');
  assert.equal(ws.cells().length, 2);
  assert.deepEqual(stub.layoutEvents, [{ reason: 'workspace', preset: '1x2' }]);
  assert.ok(activeEvents.length >= 1);

  const list = await ws.listWorkspaces();
  const entryA = list.find(item => item.id === savedA.id);
  const entryB = list.find(item => item.id === savedB.id);
  assert.equal(entryA.active, false);
  assert.deepEqual(entryA.panelState, panelStateA);
  assert.equal(entryB.active, true);
  assert.deepEqual(entryB.panelState, panelStateB);

  // Meta store lastAutosave tracks the most recently loaded workspace & panelState
  const meta = JSON.parse(storage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(meta.activeId, savedB.id);
  assert.equal(meta.lastAutosave.activeWorkspaceId, savedB.id);
  assert.deepEqual(meta.lastAutosave.panelState, panelStateB);

  // If grid rejects applyWorkspace, loadWorkspace reports applied:false + toast without changing activeId
  stub.rejectNextApply('레이아웃 적용 실패 테스트');
  const failedLoad = await ws.loadWorkspace(savedA.id);
  assert.equal(failedLoad.applied, false);
  assert.equal(failedLoad.reason, '레이아웃 적용 실패 테스트');
  assert.deepEqual(failedLoad.panelState, panelStateA);
  assert.ok(toasts.some(t => t.kind === 'error' && t.msg.includes('레이아웃 적용 실패 테스트')));

  ws.destroy();
});

test('renameWorkspace rejects blank names cleanly and preserves ID, layout, and panelState', async () => {
  const { ws } = createWorkspaceHarness();
  await ws.ready;

  ws.setPreset('2x2');
  ws.cells()[0].widget.setSymbol('005930', 'kr');
  const panelState = {
    rightOpen: true,
    rightTab: 'alerts',
    rightWidth: 340,
    bottomOpen: true,
    bottomTab: 'heatmap',
    bottomHeight: 210,
  };
  const saved = await ws.saveWorkspace('원본 작업공간', panelState);

  for (const blankName of ['', ' ', '   \t\n  ', null, undefined, 123]) {
    await assert.rejects(
      () => ws.renameWorkspace(saved.id, blankName),
      /새 작업공간 이름을 입력하세요/,
    );
  }

  // ID, name, preset, paneCount, active status, and panelState remain completely intact
  const listAfterReject = await ws.listWorkspaces();
  assert.equal(listAfterReject.length, 1);
  assert.equal(listAfterReject[0].id, saved.id);
  assert.equal(listAfterReject[0].name, '원본 작업공간');
  assert.equal(listAfterReject[0].preset, '2x2');
  assert.equal(listAfterReject[0].paneCount, 4);
  assert.equal(listAfterReject[0].active, true);
  assert.deepEqual(listAfterReject[0].panelState, panelState);

  // Valid rename trims whitespace and preserves ID & panelState
  const renamed = await ws.renameWorkspace(saved.id, '  변경된 이름  ');
  assert.equal(renamed.id, saved.id);
  assert.equal(renamed.name, '변경된 이름');

  const listAfterRename = await ws.listWorkspaces();
  assert.equal(listAfterRename.length, 1);
  assert.equal(listAfterRename[0].id, saved.id);
  assert.equal(listAfterRename[0].name, '변경된 이름');
  assert.deepEqual(listAfterRename[0].panelState, panelState);

  ws.destroy();
});

test('deleteWorkspace switches activeId safely when active workspace is deleted and preserves fallback panelState', async () => {
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const h1 = createWorkspaceHarness({ storage: syncStorage, workspaceStorage: wsStorage });
  await h1.ws.ready;

  const panelA = { rightOpen: true, rightTab: 'watchlist', rightWidth: 320, bottomOpen: false, bottomTab: 'alerts', bottomHeight: 160 };
  const panelB = { rightOpen: false, rightTab: 'depth', rightWidth: 350, bottomOpen: true, bottomTab: 'screener', bottomHeight: 220 };
  const panelC = { rightOpen: true, rightTab: 'orders', rightWidth: 400, bottomOpen: true, bottomTab: 'strategy', bottomHeight: 280 };

  h1.ws.setPreset('1x1');
  const wsA = await h1.ws.saveWorkspace('작업공간 A', panelA);

  h1.ws.setPreset('1x2');
  const wsB = await h1.ws.saveWorkspace('작업공간 B', panelB);

  h1.ws.setPreset('2x2');
  const wsC = await h1.ws.saveWorkspace('작업공간 C', panelC);

  // Deleting a non-active workspace (wsA) keeps wsC as activeId
  const delNonActive = await h1.ws.deleteWorkspace(wsA.id);
  assert.deepEqual(delNonActive, { id: wsA.id, deleted: true, activeId: wsC.id });

  // Deleting the active workspace (wsC) cleans its panelState, clears lastAutosave.activeWorkspaceId,
  // and switches activeId safely to remaining workspace (wsB).
  const delActive = await h1.ws.deleteWorkspace(wsC.id);
  assert.equal(delActive.id, wsC.id);
  assert.equal(delActive.deleted, true);
  assert.equal(delActive.activeId, wsB.id);

  const metaAfterDelC = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(metaAfterDelC.activeId, wsB.id);
  assert.equal(Object.hasOwn(metaAfterDelC.panelStates, wsA.id), false);
  assert.equal(Object.hasOwn(metaAfterDelC.panelStates, wsC.id), false);
  assert.deepEqual(metaAfterDelC.panelStates[wsB.id], panelB);
  assert.equal(metaAfterDelC.lastAutosave.activeWorkspaceId, null);

  const listAfterDelC = await h1.ws.listWorkspaces();
  assert.equal(listAfterDelC.length, 1);
  assert.equal(listAfterDelC[0].id, wsB.id);
  assert.equal(listAfterDelC[0].active, true);
  assert.deepEqual(listAfterDelC[0].panelState, panelB);

  // Clear autosave grid to verify restoreLast falls back cleanly to wsB and its panelB
  syncStorage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({ ...metaAfterDelC, lastAutosave: null }),
  );
  h1.ws.destroy();

  const h2 = createWorkspaceHarness({ storage: syncStorage, workspaceStorage: wsStorage });
  await h2.ws.ready;
  const restored = await h2.ws.restoreLast();
  assert.equal(restored.restored, true);
  assert.equal(restored.source, 'workspace');
  assert.equal(restored.id, wsB.id);
  assert.equal(restored.name, '작업공간 B');
  assert.deepEqual(restored.panelState, panelB);
  assert.equal(h2.ws.getLayout().preset, '1x2');

  // Deleting the last remaining active workspace clears activeId to null cleanly
  const delLast = await h2.ws.deleteWorkspace(wsB.id);
  assert.deepEqual(delLast, { id: wsB.id, deleted: true, activeId: null });
  assert.deepEqual(await h2.ws.listWorkspaces(), []);

  const metaEmpty = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  syncStorage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({ ...metaEmpty, lastAutosave: null }),
  );
  const restoredEmpty = await h2.ws.restoreLast();
  assert.deepEqual(restoredEmpty, { restored: false, source: null, id: null, panelState: null });

  h2.ws.destroy();
});
