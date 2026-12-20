import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WorkspaceDocumentError,
  WorkspaceRepository,
  createMemoryWorkspaceStorage,
  parseWorkspaceCatalog,
  parseWorkspaceDocument,
  parseWorkspacePayload,
} from 'openalgo-charts/workspace';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import { createChartWorkspace } from '../src/chart-workspace.js';

function toDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimpleSelector(el, part) {
  let rest = part.trim();
  if (!rest) return false;
  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }
  while (rest.length > 0) {
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
      if (!m) return false;
      const [, attr, expected] = m;
      let hasAttr = el.hasAttribute(attr);
      let actual = el.getAttribute(attr);
      if (!hasAttr && attr.startsWith('data-')) {
        const dsKey = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, dsKey)) {
          hasAttr = true;
          actual = String(el.dataset[dsKey]);
        }
      }
      if (!hasAttr) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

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
    get firstChild() {
      return this.children[0] ?? null;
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
        this.dataset[toDatasetKey(name)] = str;
      }
    }
    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }
    hasAttribute(name) {
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'title') this.title = '';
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
      for (const child of this.children) {
        if (matchesSimpleSelector(child, selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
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
  const tradeHandles = [];
  const depthHandles = [];
  const barsRequests = [];

  const client = {
    async search() {
      return [];
    },
    async getBars(req) {
      barsRequests.push(req);
      return { bars: [], source: 'stub', tick: 0, quality: { mode: 'realtime' } };
    },
    async getPrints() {
      return { prints: [] };
    },
    subscribeTrades() {
      const handle = {
        closed: false,
        close() {
          handle.closed = true;
        },
      };
      tradeHandles.push(handle);
      return handle;
    },
    subscribeDepth() {
      const handle = {
        closed: false,
        close() {
          handle.closed = true;
        },
      };
      depthHandles.push(handle);
      return handle;
    },
  };

  return {
    client,
    barsRequests,
    openTradeCount: () => tradeHandles.filter(h => !h.closed).length,
    openDepthCount: () => depthHandles.filter(h => !h.closed).length,
    totalHandles: () => tradeHandles.length + depthHandles.length,
  };
}

/**
 * Stub widget factory + lightweight ChartGrid test double mirroring openalgo-charts'
 * createChartGrid contract and tracking listener/primitive/destruction counts.
 */
function createStubWidgetFactory(doc) {
  const createdWidgets = [];

  function createWidget(container, opts = {}, initial = {}) {
    const widgetListeners = new Map();
    const chartListeners = new Map();
    const primitives = new Set();
    let symbol = initial.symbol ?? opts.symbol ?? 'BTCUSDT';
    let exchange = initial.exchange ?? opts.exchange ?? 'crypto';
    let interval = initial.interval ?? opts.interval ?? '5m';
    let chartType = initial.chartType ?? 'candles';
    let tz = opts.timezone ?? 'Asia/Seoul';
    let minMove = 0;
    let marginBottom = 0.1;
    let bars = Array.isArray(initial.bars) ? [...initial.bars] : [];
    let visibleRange = null;

    function emit(map, type, payload) {
      const set = map.get(type);
      if (!set) return;
      for (const fn of [...set]) fn(payload);
    }

    function countListeners(map) {
      let total = 0;
      for (const set of map.values()) total += set.size;
      return total;
    }

    const widget = {
      id: initial.id ?? `w-${createdWidgets.length + 1}`,
      container,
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
      on(type, fn) {
        if (!widgetListeners.has(type)) widgetListeners.set(type, new Set());
        widgetListeners.get(type).add(fn);
        return () => widgetListeners.get(type)?.delete(fn);
      },
      _emitData(event) {
        if (event?.bars) bars = event.bars;
        emit(widgetListeners, 'data', event);
      },
      _listenerCount: () => countListeners(widgetListeners) + countListeners(chartListeners),
      _primitiveCount: () => primitives.size,
      chart: {
        isDestroyed: false,
        timezone: () => tz,
        setTimezone(nextTz) {
          tz = nextTz;
        },
        on(type, fn) {
          if (!chartListeners.has(type)) chartListeners.set(type, new Set());
          chartListeners.get(type).add(fn);
          return () => chartListeners.get(type)?.delete(fn);
        },
        addPrimitive(p) {
          primitives.add(p);
        },
        removePrimitive(p) {
          primitives.delete(p);
        },
        setVisibleLogicalRange(range) {
          visibleRange = range;
        },
        _visibleRange: () => visibleRange,
      },
      series: {
        getData: () => bars,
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

    createdWidgets.push(widget);
    return widget;
  }

  return { createWidget, createdWidgets };
}

function createStubGridFactory(doc, { feedSelections = [], defaultCellOverrides = {} } = {}) {
  const widgetFactory = createStubWidgetFactory(doc);
  let latestGrid = null;

  function createGrid(container, opts = {}) {
    let preset = opts.preset ?? '1x1';
    let gridDestroyed = false;
    let seq = 0;
    let activeId = null;
    let links = { crosshair: true, viewport: true, symbol: false, interval: false };
    const gridListeners = new Map();
    const cells = [];

    function emitGrid(type, payload) {
      const set = gridListeners.get(type);
      if (!set) return;
      for (const fn of [...set]) fn(payload);
    }

    function createCell(id, paneSpec = {}) {
      const element = doc.createElement('div');
      element.className = 'oac-grid__cell';
      element.dataset.cellId = id;
      container.appendChild(element);

      const feed = typeof opts.feed === 'function' ? opts.feed({ id }) : opts.feed;
      if (feed && typeof feed.select === 'function') {
        const origSelect = feed.select.bind(feed);
        feed.select = req => {
          feedSelections.push({ id, req: { ...req } });
          return origSelect(req);
        };
      }

      const override = defaultCellOverrides[id] ?? {};
      const widget = widgetFactory.createWidget(element, opts, {
        id,
        ...override,
        ...paneSpec,
      });
      widget._feed = feed;

      return { id, element, widget, row: 0, column: 0, rowSpan: 1, columnSpan: 1, linkGroup: null };
    }

    function destroyCell(cell) {
      cell.widget.destroy();
      cell.element.remove();
    }

    function applyLayoutPreset(nextPreset) {
      if (!Object.hasOwn(CHART_GRID_LAYOUTS, nextPreset)) {
        throw new RangeError(`Unknown preset: ${nextPreset}`);
      }
      preset = nextPreset;
      const spec = CHART_GRID_LAYOUTS[nextPreset];
      const targetCount = spec.slots.length;
      while (cells.length > targetCount) {
        destroyCell(cells.pop());
      }
      while (cells.length < targetCount) {
        const cellId = `cell-${++seq}`;
        cells.push(createCell(cellId));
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
          rowWeights: [...spec.rowWeights],
          columnWeights: [...spec.columnWeights],
        };
      },
      setPreset(nextPreset) {
        applyLayoutPreset(nextPreset);
        emitGrid('layout', { reason: 'preset', preset });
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
      _listenerCount() {
        let total = 0;
        for (const set of gridListeners.values()) total += set.size;
        return total;
      },
      getWorkspace() {
        const spec = CHART_GRID_LAYOUTS[preset] ?? CHART_GRID_LAYOUTS['1x1'];
        return {
          layout: {
            rows: spec.rows,
            columns: spec.columns,
            preset,
            slots: cells.map((cell, idx) => ({
              paneId: cell.id,
              row: spec.slots[idx]?.row ?? 0,
              column: spec.slots[idx]?.column ?? idx,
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
            chart: { version: 2, indicators: [], drawings: [] },
            settings: {},
            volume: true,
            magnet: 'off',
            stay: false,
            comparisons: [],
            comparisonMode: 'price',
          })),
          activePaneId: activeId || cells[0]?.id || 'cell-1',
          sync: { ...links },
        };
      },
      applyWorkspace(wsDoc) {
        if (!wsDoc || !Array.isArray(wsDoc.panes) || wsDoc.panes.length === 0) {
          return { applied: false, reason: 'invalid workspace' };
        }
        preset = wsDoc.layout?.preset || `${wsDoc.layout?.rows ?? 1}x${wsDoc.layout?.columns ?? 1}`;
        while (cells.length > 0) {
          destroyCell(cells.pop());
        }
        for (const pane of wsDoc.panes) {
          cells.push(createCell(pane.id, pane));
        }
        activeId = wsDoc.activePaneId && cells.some(c => c.id === wsDoc.activePaneId)
          ? wsDoc.activePaneId
          : (cells[0]?.id ?? null);
        if (wsDoc.sync) {
          links = {
            viewport: Boolean(wsDoc.sync.viewport),
            crosshair: Boolean(wsDoc.sync.crosshair),
            symbol: Boolean(wsDoc.sync.symbol),
            interval: Boolean(wsDoc.sync.interval),
          };
        }
        emitGrid('layout', { reason: 'workspace', preset });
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
    createdWidgets: widgetFactory.createdWidgets,
  };
}

function makeMinimalWorkspacePayload({
  rows = 1,
  columns = 1,
  preset = '1x1',
  panes = [{ id: 'p0', symbol: 'BTCUSDT', exchange: 'crypto', interval: '5m', chartType: 'candles', chart: { version: 2 } }],
  slots,
  activePaneId,
  sync,
} = {}) {
  return {
    layout: {
      rows,
      columns,
      preset,
      slots: slots ?? panes.map((p, idx) => ({
        paneId: p.id,
        row: Math.floor(idx / columns),
        column: idx % columns,
      })),
    },
    panes,
    activePaneId: activePaneId ?? panes[0].id,
    ...(sync !== undefined ? { sync } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. WorkspaceRepository tests
// ---------------------------------------------------------------------------

test('WorkspaceRepository: corrupt JSON/catalog rejection without clobbering storage and createChartWorkspace recovery', async () => {
  const ns = 'market-desk-workspaces-v1';
  const corruptSeed = { [ns]: { version: 1, revision: 'corrupt', workspaces: 'bad' } };
  const storage = createMemoryWorkspaceStorage(corruptSeed);
  const repo = new WorkspaceRepository(storage, ns);

  await assert.rejects(() => repo.load(), WorkspaceDocumentError);
  await assert.rejects(() => repo.importDocument('{not valid json'), WorkspaceDocumentError);
  assert.throws(() => parseWorkspaceCatalog('{bad json'), WorkspaceDocumentError);

  // Corrupt catalog must remain untouched rather than silently overwritten
  const rawStored = await storage.read(ns);
  assert.deepEqual(rawStored, corruptSeed[ns]);

  // createChartWorkspace recovers from corrupt meta JSON in syncStorage & corrupt autosave payload
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const stub = createStubGridFactory(doc);
  const { client } = createStubClient();
  const toasts = [];
  const syncStorage = createMemorySyncStorage({
    'market-desk-workspaces-meta-v1': '{corrupt-meta-json',
  });

  const ws = createChartWorkspace({
    container,
    client,
    storage: syncStorage,
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });

  await ws.ready;
  const saved = await ws.saveWorkspace('복구 기준');

  // Inject corrupt lastAutosave.grid into syncStorage while keeping valid named workspace in repo
  syncStorage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({
      version: 1,
      activeId: saved.id,
      panelStates: { [saved.id]: { rightOpen: true } },
      lastAutosave: { grid: { broken: true }, activeWorkspaceId: saved.id, savedAt: Date.now() },
    }),
  );

  const restored = await ws.restoreLast();
  assert.equal(restored.restored, true);
  assert.equal(restored.source, 'workspace');
  assert.equal(restored.id, saved.id);
  assert.deepEqual(restored.panelState, { rightOpen: true });

  // Corrupt syncStorage meta again and verify restoreLast degrades gracefully when no valid target exists
  syncStorage.setItem('market-desk-workspaces-meta-v1', '{broken');
  await ws.deleteWorkspace(saved.id);
  const fallback = await ws.restoreLast();
  assert.deepEqual(fallback, { restored: false, source: null, id: null, panelState: null });
  ws.destroy();

  // IndexedDB failure recovery: falls back to in-memory WorkspaceRepository and notifies toast
  const failingIdbFactory = {
    open() {
      const req = {
        error: new Error('IDB blocked'),
        onupgradeneeded: null,
        onblocked: null,
        onerror: null,
        onsuccess: null,
      };
      queueMicrotask(() => req.onerror?.());
      return req;
    },
  };
  const idbToasts = [];
  const wsIdb = createChartWorkspace({
    container: doc.createElement('div'),
    client,
    storage: createMemorySyncStorage(),
    indexedDB: failingIdbFactory,
    createGrid: stub.createGrid,
    onToast: (msg, kind) => idbToasts.push({ msg, kind }),
  });
  await wsIdb.ready;
  assert.ok(idbToasts.some(t => t.kind === 'error' && t.msg.includes('임시 메모리 저장소')));
  const memSaved = await wsIdb.saveWorkspace('메모리 폴백');
  assert.equal(memSaved.name, '메모리 폴백');
  assert.equal((await wsIdb.listWorkspaces()).length, 1);
  wsIdb.destroy();
});

test('WorkspaceRepository: schema version checks across catalog, workspace document, and chart state', async () => {
  const ns = 'schema-check';
  const badCatalogRepo = new WorkspaceRepository(
    createMemoryWorkspaceStorage({
      [ns]: {
        version: 2,
        revision: 0,
        workspaces: [],
        templates: [],
        recentWorkspaceIds: [],
        activeWorkspaceId: null,
        autosave: false,
      },
    }),
    ns,
  );
  await assert.rejects(
    () => badCatalogRepo.load(),
    err => err instanceof WorkspaceDocumentError && /version/i.test(err.message),
  );

  const repo = new WorkspaceRepository(createMemoryWorkspaceStorage(), ns);
  const validPayload = makeMinimalWorkspacePayload();
  const doc = await repo.createWorkspace('v1-desk', validPayload);
  assert.equal(doc.version, 1);
  assert.equal(doc.kind, 'workspace');

  // Unsupported document version & kind
  await assert.rejects(
    () => repo.importDocument({ ...doc, version: 2 }),
    err => err instanceof WorkspaceDocumentError && /version/i.test(err.message),
  );
  await assert.rejects(
    () => repo.importDocument({ ...doc, kind: 'unknown-kind' }),
    err => err instanceof WorkspaceDocumentError && /kind/i.test(err.message),
  );

  // Unsupported chart version inside pane (only 1 or 2 allowed)
  await assert.rejects(
    () =>
      repo.createWorkspace(
        'bad-chart-ver',
        makeMinimalWorkspacePayload({
          panes: [{ id: 'p0', symbol: 'BTCUSDT', exchange: 'crypto', interval: '5m', chartType: 'candles', chart: { version: 3 } }],
        }),
      ),
    err => err instanceof WorkspaceDocumentError && /chart version/i.test(err.message),
  );

  // Moved primaryPane requires chart version 2
  assert.throws(
    () =>
      parseWorkspacePayload(
        makeMinimalWorkspacePayload({
          panes: [
            {
              id: 'p0',
              symbol: 'BTCUSDT',
              exchange: 'crypto',
              interval: '5m',
              chartType: 'candles',
              chart: {
                version: 1,
                panes: [
                  {
                    weight: 1,
                    priceScale: {
                      marginTop: 0.1,
                      marginBottom: 0.1,
                      minMove: 0,
                      minPrecision: 0,
                      mode: 'linear',
                      inverted: false,
                      autoScale: true,
                    },
                  },
                ],
                primaryPane: 0,
              },
            },
          ],
        }),
      ),
    err => err instanceof WorkspaceDocumentError && /version 2/i.test(err.message),
  );

  // createChartWorkspace.importWorkspaceJson rejects non-workspace documents
  const fakeDom = createFakeDom();
  const stub = createStubGridFactory(fakeDom);
  const { client } = createStubClient();
  const ws = createChartWorkspace({
    container: fakeDom.createElement('div'),
    client,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
  });
  await ws.ready;
  await assert.rejects(() => ws.importWorkspaceJson(JSON.stringify({ kind: 'indicator-template', version: 1 })));
  await assert.rejects(() => ws.importWorkspaceJson('[]'));
  ws.destroy();
});

test('WorkspaceRepository & createChartWorkspace: default cell normalization and policy/secret stripping', async () => {
  let seq = 0;
  const repo = new WorkspaceRepository(createMemoryWorkspaceStorage(), 'norm-ns', {
    now: () => 1700000000000 + seq,
    id: () => `doc-${++seq}`,
  });

  // Minimal payload omits settings, volume, magnet, stay, comparisons, comparisonMode, spans, and sync
  const created = await repo.createWorkspace('normalized', makeMinimalWorkspacePayload({
    panes: [
      {
        id: 'p0',
        symbol: '005930',
        exchange: 'kr',
        interval: '15m',
        chartType: 'candles',
        chart: {
          version: 2,
          indicators: [{ indicatorId: 'ema', settings: { length: 20 }, paneIndex: 0, policy: { removable: false } }],
          drawings: [{ id: 'd1', tool: 'line', policy: { removable: false } }],
        },
        comparisons: [{ id: 'c1', symbol: 'AAPL', exchange: 'us' }],
      },
    ],
  }));

  assert.deepEqual(created.layout.slots[0], {
    paneId: 'p0',
    row: 0,
    column: 0,
    rowSpan: 1,
    columnSpan: 1,
  });
  assert.deepEqual(created.sync, {
    crosshair: true,
    viewport: true,
    symbol: false,
    interval: false,
  });
  assert.deepEqual(created.panes[0].settings, {});
  assert.equal(created.panes[0].volume, true);
  assert.equal(created.panes[0].magnet, 'off');
  assert.equal(created.panes[0].stay, false);
  assert.equal(created.panes[0].comparisonMode, 'percent');
  assert.deepEqual(created.panes[0].comparisons, [
    { id: 'c1', symbol: 'AAPL', exchange: 'us', visible: true },
  ]);
  // createWorkspace keeps policy; importDocument strips policy & private fields
  assert.deepEqual(created.panes[0].chart.indicators[0].policy, { removable: false });

  const imported = await repo.importDocument({
    ...created,
    apiKey: 'should-be-stripped',
    token: 'secret-token',
  });
  assert.equal('apiKey' in imported, false);
  assert.equal('token' in imported, false);
  assert.equal('policy' in imported.panes[0].chart.indicators[0], false);
  assert.equal('policy' in imported.panes[0].chart.drawings[0], false);
  assert.equal(parseWorkspaceDocument(imported).kind, 'workspace');

  // createChartWorkspace ready() normalizes invalid cell interval, unknown exchange, and Asia/Kolkata timezone
  const dom = createFakeDom();
  const stub = createStubGridFactory(dom, {
    defaultCellOverrides: {
      'cell-1': {
        symbol: '',
        exchange: 'invalid-venue',
        interval: 'bad-interval',
        timezone: 'Asia/Kolkata',
      },
    },
  });
  const { client } = createStubClient();
  const ws = createChartWorkspace({
    container: dom.createElement('div'),
    client,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
  });
  await ws.ready;

  const w = ws.activeWidget();
  assert.equal(w.symbol(), 'BTCUSDT');
  assert.equal(w.exchange(), 'crypto');
  assert.equal(w.interval(), '5m');
  assert.equal(w.chart.timezone(), 'Asia/Seoul');
  ws.destroy();
});

test('WorkspaceRepository: layout save, load, rename, export, import roundtrip with revision and subscriptions', async () => {
  let seq = 0;
  let clock = 1000;
  const repo = new WorkspaceRepository(createMemoryWorkspaceStorage(), 'roundtrip-ns', {
    now: () => (clock += 100),
    id: () => `ws-${++seq}`,
  });

  const observedRevisions = [];
  const unsub = repo.subscribe(cat => observedRevisions.push(cat.revision));

  const payload1x1 = makeMinimalWorkspacePayload({
    rows: 1,
    columns: 1,
    preset: '1x1',
    panes: [{ id: 'p1', symbol: 'BTCUSDT', exchange: 'crypto', interval: '5m', chartType: 'candles', chart: { version: 2 } }],
  });
  const created = await repo.createWorkspace('기본 1분할', payload1x1);
  assert.equal(created.id, 'ws-1');
  assert.equal(created.name, '기본 1분할');

  await repo.openWorkspace(created.id);

  // Save updated 2x2 layout into the same workspace ID
  const payload2x2 = makeMinimalWorkspacePayload({
    rows: 2,
    columns: 2,
    preset: '2x2',
    panes: [
      { id: 'p1', symbol: 'BTCUSDT', exchange: 'crypto', interval: '5m', chartType: 'candles', chart: { version: 2 } },
      { id: 'p2', symbol: '005930', exchange: 'kr', interval: '15m', chartType: 'candles', chart: { version: 2 } },
      { id: 'p3', symbol: 'AAPL', exchange: 'us', interval: '1h', chartType: 'candles', chart: { version: 2 } },
      { id: 'p4', symbol: 'KRW-BTC', exchange: 'upbit', interval: 'D', chartType: 'candles', chart: { version: 2 } },
    ],
    activePaneId: 'p2',
    sync: { crosshair: true, viewport: true, symbol: false, interval: true },
  });
  const updated = await repo.saveWorkspace(created.id, payload2x2);
  assert.equal(updated.layout.preset, '2x2');
  assert.equal(updated.panes.length, 4);
  assert.equal(updated.activePaneId, 'p2');

  // Rename and verify catalog load
  await repo.rename('workspace', created.id, '멀티 4분할');
  const loadedCatalog = await repo.load();
  assert.equal(loadedCatalog.activeWorkspaceId, created.id);
  assert.deepEqual(loadedCatalog.recentWorkspaceIds, [created.id]);
  assert.equal(loadedCatalog.workspaces[0].name, '멀티 4분할');
  assert.equal(loadedCatalog.revision, 4);
  assert.deepEqual(observedRevisions, [1, 2, 3, 4]);

  // Export and import roundtrip
  const exportedJson = await repo.exportDocument('workspace', created.id);
  const imported = await repo.importDocument(exportedJson);
  assert.notEqual(imported.id, created.id);
  assert.equal(imported.name, '멀티 4분할');
  assert.equal(imported.layout.preset, '2x2');
  assert.equal(imported.layout.rows, 2);
  assert.equal(imported.layout.columns, 2);
  assert.equal(imported.panes.length, 4);
  assert.deepEqual(
    imported.panes.map(p => `${p.exchange}:${p.symbol}:${p.interval}`),
    ['crypto:BTCUSDT:5m', 'kr:005930:15m', 'us:AAPL:1h', 'upbit:KRW-BTC:D'],
  );
  assert.equal(imported.activePaneId, 'p2');
  assert.equal(imported.sync.interval, true);

  // Remove original and confirm catalog keeps imported doc and clears activeWorkspaceId
  await repo.remove('workspace', created.id);
  const afterRemove = await repo.load();
  assert.equal(afterRemove.workspaces.length, 1);
  assert.equal(afterRemove.workspaces[0].id, imported.id);
  assert.equal(afterRemove.activeWorkspaceId, null);

  unsub();
});

// ---------------------------------------------------------------------------
// 2. createChartGrid / createChartWorkspace tests
// ---------------------------------------------------------------------------

test('createChartWorkspace: 1x1 -> 1x2 -> 2x2 -> 1x1 transitions, active cell switching, and clean destroy without leaks', async t => {
  const prevDoc = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDoc;
  });

  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const feedSelections = [];
  const stub = createStubGridFactory(doc, { feedSelections });
  const stubClient = createStubClient();
  const activeEvents = [];
  const qualityEvents = [];
  const depthEvents = [];
  const statusEvents = [];
  const cellDataEvents = [];

  const ws = createChartWorkspace({
    container,
    access: { kr: false, us: true, usDepth: true },
    client: stubClient.client,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
    onActiveChange: evt => activeEvents.push(evt),
    onQualityChange: evt => qualityEvents.push(evt),
    onDepth: book => depthEvents.push(book),
    onStatus: evt => statusEvents.push(evt),
    onCellData: evt => cellDataEvents.push(evt),
  });
  await ws.ready;

  // Initial 1x1
  assert.deepEqual(
    {
      preset: ws.getLayout().preset,
      rows: ws.getLayout().rows,
      columns: ws.getLayout().columns,
      cellCount: ws.getLayout().cellCount,
    },
    { preset: '1x1', rows: 1, columns: 1, cellCount: 1 },
  );
  assert.equal(ws.cells().length, 1);

  // Transition 1x1 -> 1x2
  assert.equal(ws.setPreset('1x2'), true);
  assert.equal(ws.getLayout().preset, '1x2');
  assert.equal(ws.getLayout().rows, 1);
  assert.equal(ws.getLayout().columns, 2);
  assert.equal(ws.cells().length, 2);

  // Transition 1x2 -> 2x2
  assert.equal(ws.setPreset('2x2'), true);
  assert.equal(ws.getLayout().preset, '2x2');
  assert.equal(ws.getLayout().rows, 2);
  assert.equal(ws.getLayout().columns, 2);
  assert.equal(ws.cells().length, 4);

  // Invalid preset throws RangeError
  assert.throws(() => ws.setPreset('9x9'), RangeError);

  const grid = stub.getGrid();
  const cells2x2 = ws.cells();
  assert.equal(cells2x2.length, 4);
  for (const cell of cells2x2) {
    assert.ok(cell.element.querySelector('.cell-quality-badge'));
    assert.equal(cell.widget._listenerCount(), 10); // 4 workspace (destroy, symbol, interval, data) + 6 chart-interactions (pan, zoom, resize, drag:start/end/cancel)
  }
  assert.equal(grid._listenerCount(), 2); // layout, active

  // Configure distinct instruments and open realtime subscriptions on cells
  const unsubBars = [];
  cells2x2[0].widget.setSymbol('BTCUSDT', 'crypto');
  cells2x2[1].widget.setSymbol('005930', 'kr');
  cells2x2[2].widget.setSymbol('AAPL', 'us');
  cells2x2[3].widget.setSymbol('KRW-BTC', 'upbit');

  for (const cell of cells2x2) {
    unsubBars.push(
      cell.widget._feed.subscribeBars(
        {
          exchange: cell.widget.exchange(),
          symbol: cell.widget.symbol(),
          interval: cell.widget.interval(),
        },
        () => {},
      ),
    );
  }
  assert.ok(stubClient.openTradeCount() >= 3);

  // Active cell switching: switch to cell-3 (AAPL on us)
  activeEvents.length = 0;
  qualityEvents.length = 0;
  assert.equal(grid.setActive(cells2x2[2].id), true);
  assert.equal(ws.activeCell().id, cells2x2[2].id);
  assert.equal(ws.activeWidget(), cells2x2[2].widget);
  assert.equal(ws.getActiveData().symbol, 'AAPL');
  assert.equal(ws.getActiveData().exchange, 'us');
  assert.equal(ws.getLayout().activeId, cells2x2[2].id);
  assert.equal(activeEvents.at(-1).id, cells2x2[2].id);
  assert.equal(qualityEvents.at(-1).id, cells2x2[2].id);

  // Enable footprint on cell-3 (will be removed on 2x2 -> 1x1) and also schedule a footprint RAF on cell-4
  assert.equal(ws.toggleFootprint(true), true);
  assert.equal(cells2x2[2].widget._primitiveCount(), 1);
  assert.ok(cells2x2[2].widget.series.priceScale().options.marginBottom >= 0.28);

  // Keep references to badges and widgets of cells 2..4 before shrinking 2x2 -> 1x1
  const removedCells = cells2x2.slice(1);
  const removedBadges = removedCells.map(c => c.element.querySelector('.cell-quality-badge'));

  // Transition 2x2 -> 1x1: removed cells must cleanly destroy without leaking listeners or widgets
  assert.equal(ws.setPreset('1x1'), true);
  assert.equal(ws.getLayout().preset, '1x1');
  assert.equal(ws.cells().length, 1);
  assert.equal(ws.activeCell().id, cells2x2[0].id);

  for (let i = 0; i < removedCells.length; i++) {
    const removed = removedCells[i];
    assert.equal(removed.widget.isDestroyed, true);
    assert.equal(removed.widget.chart.isDestroyed, true);
    assert.equal(removed.widget._listenerCount(), 0, 'removed widget must leak zero listeners');
    assert.equal(removedBadges[i].parentNode, null, 'removed cell badge must be detached from DOM');
    assert.ok(
      feedSelections.some(s => s.id === removed.id && s.req.exchange === '__destroyed__'),
      'removed cell feed must be torn down with __destroyed__',
    );
  }

  // Firing stale events on removed widgets must not emit cellData or qualityChange
  const dataCountBefore = cellDataEvents.length;
  const qualityCountBefore = qualityEvents.length;
  removedCells[0].widget._emitData({ bars: [{ time: 100, close: 1 }] });
  removedCells[0].widget.setSymbol('000660', 'kr');
  assert.equal(cellDataEvents.length, dataCountBefore);
  assert.equal(qualityEvents.length, qualityCountBefore);

  // Only cell-1's subscription remains open
  assert.equal(stubClient.openTradeCount(), 1);
  assert.equal(stubClient.openDepthCount(), 0);

  // Time link toggle checks
  assert.equal(ws.setTimeLink(true), true);
  assert.deepEqual(ws.getLayout().links, {
    viewport: true,
    crosshair: true,
    symbol: false,
    interval: false,
  });

  // Clean workspace destroy tears down remaining cell, grid listeners, and subscriptions
  const remainingBadge = ws.activeCell().element.querySelector('.cell-quality-badge');
  ws.destroy();
  assert.equal(grid.isDestroyed, true);
  assert.equal(grid._listenerCount(), 0);
  assert.equal(cells2x2[0].widget.isDestroyed, true);
  assert.equal(cells2x2[0].widget._listenerCount(), 0);
  assert.equal(remainingBadge.parentNode, null);
  assert.equal(stubClient.openTradeCount(), 0);
  assert.equal(stubClient.openDepthCount(), 0);
  assert.equal(ws.activeWidget(), null);
  assert.equal(ws.activeCell(), null);
  assert.deepEqual(ws.cells(), []);
  assert.equal(ws.getLayout().cellCount, 0);
});

test('createChartWorkspace: per-cell DataQuality status badge updates and updateAccess() behavior', async t => {
  const prevDoc = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDoc;
  });

  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const stub = createStubGridFactory(doc);
  const stubClient = createStubClient();
  const qualityEvents = [];
  const depthEvents = [];
  const statusEvents = [];

  // Custom client returning distinct DataQuality per market
  const qualityClient = {
    ...stubClient.client,
    async getBars(req) {
      if (req.market === 'upbit') {
        return {
          bars: [{ time: 1700000000, open: 1, high: 2, low: 1, close: 2, volume: 10 }],
          source: '업비트 샘플',
          tick: 1,
          quality: { mode: 'sample', sourceTime: 1700000000 },
        };
      }
      return {
        bars: [{ time: 1700000000, open: 100, high: 105, low: 99, close: 102, volume: 50 }],
        source: req.market,
        tick: 0.01,
        quality: { mode: 'realtime' },
      };
    },
    subscribeDepth(req, cb) {
      const h = stubClient.client.subscribeDepth(req, cb);
      h._emit = cb;
      return h;
    },
  };

  const ws = createChartWorkspace({
    container,
    access: { kr: false, us: false, usDepth: false },
    client: qualityClient,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
    onQualityChange: evt => qualityEvents.push(evt),
    onDepth: book => depthEvents.push(book),
    onStatus: evt => statusEvents.push(evt),
  });
  await ws.ready;

  ws.setPreset('2x2');
  const [cKr, cUs, cCrypto, cUpbit] = ws.cells();

  cKr.widget.setSymbol('005930', 'kr');
  cUs.widget.setSymbol('AAPL', 'us');
  cCrypto.widget.setSymbol('BTCUSDT', 'crypto');
  cUpbit.widget.setSymbol('KRW-BTC', 'upbit');

  const badgeText = cell =>
    cell.element.querySelector('.cell-quality-badge').children.map(n => n.textContent);
  const badgeClasses = cell =>
    cell.element.querySelector('.cell-quality-badge').children.map(n => n.className);

  // Initial per-cell quality badges
  assert.deepEqual(badgeText(cKr), ['지연', '방향 추정']);
  assert.deepEqual(badgeText(cUs), ['지연', '방향 추정']);
  assert.deepEqual(badgeText(cCrypto), ['실시간']);
  assert.deepEqual(badgeText(cUpbit), ['실시간']);

  // History load on cUpbit sets sample badge ONLY on cUpbit + updates priceScale minMove
  await cUpbit.widget._feed.getBars({ exchange: 'upbit', symbol: 'KRW-BTC', interval: '5m' });
  assert.deepEqual(badgeText(cUpbit), ['표본']);
  assert.deepEqual(badgeClasses(cUpbit), ['quality-badge q-sample']);
  assert.equal(cUpbit.widget.series.priceScale().options.minMove, 1);
  assert.deepEqual(badgeText(cCrypto), ['실시간']);

  // Widget data error on cUs transitions ONLY cUs to unavailable badge ('호가 없음')
  cUs.widget._emitData({ error: 'feed timeout' });
  assert.deepEqual(badgeText(cUs), ['호가 없음']);
  assert.deepEqual(badgeClasses(cUs), ['quality-badge q-unavailable']);
  assert.ok(cUs.element.querySelector('.cell-quality-badge').title.includes('오래된 스냅샷'));

  // updateAccess({ kr: true, us: false }): updates kr cell to realtime, restores us to delayed+inferred,
  // leaves crypto/upbit untouched, and emits onQualityChange for the active cell (cKr)
  qualityEvents.length = 0;
  const access1 = ws.updateAccess({ kr: true, us: false, usDepth: false });
  assert.deepEqual(access1, { kr: true, us: false, usDepth: false });
  assert.deepEqual(badgeText(cKr), ['실시간']);
  assert.deepEqual(badgeClasses(cKr), ['quality-badge q-realtime']);
  assert.deepEqual(badgeText(cUs), ['지연', '방향 추정']);
  assert.deepEqual(badgeText(cUpbit), ['표본']);
  assert.deepEqual(badgeText(cCrypto), ['실시간']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, cKr.id);
  assert.equal(qualityEvents[0].active, true);
  assert.equal(qualityEvents[0].quality.mode, 'realtime');

  // Switch active cell to cUs, then grant US realtime access
  stub.getGrid().setActive(cUs.id);
  qualityEvents.length = 0;
  const access2 = ws.updateAccess({ kr: true, us: true, usDepth: true });
  assert.deepEqual(access2, { kr: true, us: true, usDepth: true });
  assert.deepEqual(badgeText(cUs), ['실시간']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, cUs.id);
  assert.equal(qualityEvents[0].active, true);

  // Revoke access -> both KR and US revert to delayed + direction inferred
  ws.updateAccess({ kr: false, us: false, usDepth: false });
  assert.deepEqual(badgeText(cKr), ['지연', '방향 추정']);
  assert.deepEqual(badgeText(cUs), ['지연', '방향 추정']);

  // Empty-bar note produces '없음' badge via feed quality path (simulated via subscribeBars error/empty)
  // Triggered by onWidgetInstrumentChanged -> onHistory with empty bar note on custom client
  cCrypto.widget._feed.getBars = async () => [];
  cCrypto.widget._emitData({ error: '봉 없음' });
  assert.deepEqual(badgeText(cCrypto), ['없음']);

  // Destroyed workspace ignores updateAccess mutations gracefully
  ws.destroy();
  qualityEvents.length = 0;
  assert.deepEqual(ws.updateAccess({ kr: true, us: true, usDepth: true }), {
    kr: true,
    us: true,
    usDepth: true,
  });
  assert.equal(qualityEvents.length, 0);
});
