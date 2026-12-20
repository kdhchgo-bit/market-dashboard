import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import {
  WorkspaceDocumentError,
  createMemoryWorkspaceStorage,
  parseWorkspaceDocument,
} from 'openalgo-charts/workspace';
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
      let settings = paneSpec.settings ? cloneJson(paneSpec.settings) : {};
      let comparisons = Array.isArray(paneSpec.comparisons) ? cloneJson(paneSpec.comparisons) : [];
      let comparisonMode = paneSpec.comparisonMode ?? 'percent';
      let volume = paneSpec.volume ?? true;
      let magnet = paneSpec.magnet ?? 'off';
      let stay = paneSpec.stay ?? false;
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
        _setChartState(nextChartState) {
          chartState = cloneJson(nextChartState);
        },
        _getChartState() {
          return cloneJson(chartState);
        },
        _setPaneProps(patch) {
          if (patch.settings !== undefined) settings = cloneJson(patch.settings);
          if (patch.comparisons !== undefined) comparisons = cloneJson(patch.comparisons);
          if (patch.comparisonMode !== undefined) comparisonMode = patch.comparisonMode;
          if (patch.volume !== undefined) volume = patch.volume;
          if (patch.magnet !== undefined) magnet = patch.magnet;
          if (patch.stay !== undefined) stay = patch.stay;
        },
        _getPaneProps() {
          return {
            settings: cloneJson(settings),
            comparisons: cloneJson(comparisons),
            comparisonMode,
            volume,
            magnet,
            stay,
          };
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
      linkOptions: () => ({ ...links }),
      setLinks(patch) {
        links = { ...links, ...patch };
      },
      on(type, fn) {
        if (!gridListeners.has(type)) gridListeners.set(type, new Set());
        gridListeners.get(type).add(fn);
        return () => gridListeners.get(type)?.delete(fn);
      },
      _emitLayout(reason = 'weights') {
        emitGrid('layout', { reason });
      },
      setTrackWeights(nextRows, nextCols) {
        rowWeights = [...nextRows];
        columnWeights = [...nextCols];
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
          panes: cells.map(cell => {
            const props = cell.widget._getPaneProps();
            return {
              id: cell.id,
              symbol: cell.widget.symbol(),
              exchange: cell.widget.exchange(),
              interval: cell.widget.interval(),
              chartType: cell.widget.chartType(),
              chart: cell.widget._getChartState(),
              settings: props.settings,
              volume: props.volume,
              magnet: props.magnet,
              stay: props.stay,
              comparisons: props.comparisons,
              comparisonMode: props.comparisonMode,
            };
          }),
          activePaneId: activeId || cells[0]?.id || 'cell-1',
          sync: { ...links },
        };
      },
      applyWorkspace(wsDoc) {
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
  };
}

function createWorkspaceHarness({
  storage = createMemorySyncStorage(),
  workspaceStorage,
  indexedDB,
  onActiveChange,
  onToast,
} = {}) {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const stub = createStubGridFactory(doc);
  const resolvedWorkspaceStorage =
    workspaceStorage !== undefined
      ? workspaceStorage
      : indexedDB !== undefined
        ? undefined
        : createMemoryWorkspaceStorage();
  const ws = createChartWorkspace({
    container,
    client: createStubClient(),
    storage,
    workspaceStorage: resolvedWorkspaceStorage,
    indexedDB,
    createGrid: stub.createGrid,
    onActiveChange,
    onToast,
  });
  return { doc, container, stub, ws };
}

test('exportWorkspaceJson & importWorkspaceJson: full 4-pane 2x2 roundtrip with drawings/indicators/studies/time-link flags', async () => {
  const { ws, stub } = createWorkspaceHarness();
  await ws.ready;

  ws.setPreset('2x2');
  ws.setTimeLink(true);

  const grid = stub.getGrid();
  grid.setTrackWeights([1.4, 0.6], [0.75, 1.25]);
  grid.setLinks({
    crosshair: true,
    viewport: true,
    symbol: false,
    interval: true,
    drawings: true,
    appearance: false,
    chartType: false,
    whenMissing: 'nearest',
  });

  const cells = ws.cells();
  assert.equal(cells.length, 4);

  cells[0].widget.setSymbol('BTCUSDT', 'crypto');
  cells[0].widget.setInterval('5m');
  cells[0].widget._setChartState({
    version: 2,
    timezone: 'Asia/Seoul',
    crosshairMode: 'magnet',
    indicators: [
      {
        indicatorId: 'ema',
        instanceId: 'ema-20',
        paneIndex: 0,
        visible: true,
        settings: { length: 20, source: 'close' },
        priceScaleId: 'right',
      },
      {
        indicatorId: 'rsi',
        instanceId: 'rsi-on-ema',
        paneIndex: 1,
        visible: true,
        studyInputs: ['source'],
        settings: {
          source: { kind: 'indicator', instanceId: 'ema-20', plotKey: 'ema' },
          length: 14,
        },
        plotPriceScaleIds: { rsi: 'right' },
      },
    ],
    drawings: [
      {
        id: 'draw-trend-1',
        tool: 'trendline',
        points: [
          { time: 1700000000, price: 35000 },
          { time: 1700010000, price: 36500 },
        ],
        style: { color: '#22b8a3', width: 2 },
      },
    ],
  });

  cells[1].widget.setSymbol('005930', 'kr');
  cells[1].widget.setInterval('15m');
  cells[1].widget._setChartState({
    version: 2,
    timezone: 'Asia/Seoul',
    indicators: [
      {
        indicatorId: 'macd',
        instanceId: 'macd-1',
        paneIndex: 1,
        settings: { fast: 12, slow: 26, signal: 9 },
      },
    ],
    drawings: {
      version: 1,
      drawings: [
        { id: 'draw-hline-1', tool: 'hline', price: 72000, text: '지지선' },
      ],
    },
  });
  cells[1].widget._setPaneProps({
    magnet: 'weak',
    stay: true,
    comparisons: [{ id: 'cmp-1', symbol: '000660', exchange: 'kr', color: '#f7cd8a', visible: true }],
    comparisonMode: 'percent',
    settings: { showSessionBreaks: true },
  });

  cells[2].widget.setSymbol('AAPL', 'us');
  cells[2].widget.setInterval('1h');
  cells[2].widget._setChartState({
    version: 2,
    timezone: 'America/New_York',
    indicators: [
      { indicatorId: 'bb', instanceId: 'bb-1', paneIndex: 0, settings: { length: 20, mult: 2 } },
    ],
    drawings: [{ id: 'draw-fib-1', tool: 'fib', points: [{ time: 1700000000, price: 185 }, { time: 1700020000, price: 192 }] }],
  });

  cells[3].widget.setSymbol('KRW-BTC', 'upbit');
  cells[3].widget.setInterval('D');
  cells[3].widget._setChartState({
    version: 2,
    timezone: 'Asia/Seoul',
    indicators: [
      { indicatorId: 'vwap', instanceId: 'vwap-1', paneIndex: 0, settings: { anchor: 'session' } },
    ],
    drawings: [{ id: 'draw-rect-1', tool: 'rect', label: '박스권' }],
  });

  grid.setActive(cells[2].id);

  const panelState = { rightOpen: true, rightTab: 'watchlist', bottomOpen: true, bottomTab: 'alerts' };
  const saved = await ws.saveWorkspace('4분할 풀셋', panelState);
  const exportedJson = await ws.exportWorkspaceJson(saved.id);
  const exportedObj = JSON.parse(exportedJson);

  assert.equal(exportedObj.kind, 'workspace');
  assert.equal(exportedObj.version, 1);
  assert.equal(exportedObj.layout.preset, '2x2');
  assert.equal(exportedObj.panes.length, 4);
  assert.deepEqual(exportedObj.panelState, panelState);

  // Import into a clean workspace instance to verify full roundtrip across instances
  const target = createWorkspaceHarness();
  await target.ws.ready;

  const imported = await target.ws.importWorkspaceJson(exportedJson);
  assert.notEqual(imported.id, saved.id);
  assert.equal(imported.name, '4분할 풀셋');
  assert.deepEqual(imported.panelState, panelState);

  const loaded = await target.ws.loadWorkspace(imported.id);
  assert.equal(loaded.applied, true);
  assert.deepEqual(loaded.panelState, panelState);

  const layout = target.ws.getLayout();
  assert.equal(layout.preset, '2x2');
  assert.equal(layout.rows, 2);
  assert.equal(layout.columns, 2);
  assert.equal(layout.cellCount, 4);
  assert.deepEqual(layout.rowWeights, [1.4, 0.6]);
  assert.deepEqual(layout.columnWeights, [0.75, 1.25]);
  assert.equal(layout.activeId, cells[2].id);
  assert.equal(layout.links.viewport, true);
  assert.equal(layout.links.crosshair, true);
  assert.equal(layout.links.interval, true);
  assert.equal(layout.links.drawings, true);
  assert.equal(layout.links.symbol, false);
  assert.equal(layout.links.whenMissing, 'nearest');

  const reExported = JSON.parse(await target.ws.exportWorkspaceJson(imported.id));
  assert.deepEqual(
    reExported.panes.map(p => `${p.exchange}:${p.symbol}:${p.interval}`),
    ['crypto:BTCUSDT:5m', 'kr:005930:15m', 'us:AAPL:1h', 'upbit:KRW-BTC:D'],
  );
  assert.deepEqual(reExported.panes[0].chart.indicators[1].studyInputs, ['source']);
  assert.deepEqual(reExported.panes[0].chart.indicators[1].settings.source, {
    kind: 'indicator',
    instanceId: 'ema-20',
    plotKey: 'ema',
  });
  assert.equal(reExported.panes[0].chart.drawings[0].id, 'draw-trend-1');
  assert.equal(reExported.panes[1].chart.drawings.drawings[0].id, 'draw-hline-1');
  assert.equal(reExported.panes[1].magnet, 'weak');
  assert.equal(reExported.panes[1].stay, true);
  assert.equal(reExported.panes[1].comparisons[0].symbol, '000660');
  assert.equal(reExported.panes[2].chart.drawings[0].id, 'draw-fib-1');
  assert.equal(reExported.panes[3].chart.drawings[0].id, 'draw-rect-1');

  ws.destroy();
  target.ws.destroy();
});

test('exportWorkspaceJson & importWorkspaceJson: strips private/unsafe keys, policies, and supports wrapped workspace payload', async () => {
  const { ws } = createWorkspaceHarness();
  await ws.ready;

  ws.setPreset('2x2');
  const cells = ws.cells();
  cells[0].widget._setChartState({
    version: 2,
    axisChrome: { clock: true, showBorder: true },
    indicators: [
      {
        indicatorId: 'ema',
        instanceId: 'ema-protected',
        paneIndex: 0,
        settings: { length: 12 },
        policy: { removable: false, listed: false },
      },
    ],
    drawings: [
      {
        id: 'd-locked',
        tool: 'hline',
        price: 100,
        policy: { removable: false },
      },
    ],
  });
  cells[1].widget._setChartState({
    version: 2,
    indicators: [],
    drawings: {
      version: 1,
      drawings: [{ id: 'd-doc-locked', tool: 'trendline', policy: { removable: false } }],
    },
  });

  const saved = await ws.saveWorkspace('보안 정제 테스트');
  const rawDoc = JSON.parse(await ws.exportWorkspaceJson(saved.id));

  // Inject top-level, nested, and prototype-pollution unsafe keys into raw JSON text
  const maliciousJson = `{
    "kind": "workspace",
    "version": 1,
    "id": ${JSON.stringify(rawDoc.id)},
    "name": "정제된 가져오기",
    "createdAt": ${rawDoc.createdAt},
    "updatedAt": ${rawDoc.updatedAt},
    "activePaneId": ${JSON.stringify(rawDoc.activePaneId)},
    "layout": ${JSON.stringify(rawDoc.layout)},
    "sync": ${JSON.stringify(rawDoc.sync)},
    "apiKey": "kiwoom-live-key",
    "secret": "super-secret",
    "access_token": "tok-123",
    "authorization": "Bearer xyz",
    "credentials": { "user": "alice" },
    "orders": [{ "qty": 10 }],
    "positions": [{ "sym": "AAPL" }],
    "balances": { "cash": 999999 },
    "accountId": "ACC-01",
    "__proto__": { "pollutedTop": true },
    "constructor": { "prototype": { "pollutedCtor": true } },
    "prototype": { "pollutedProto": true },
    "panes": ${JSON.stringify(rawDoc.panes.map((pane, idx) => (idx === 0
      ? {
          ...pane,
          token: 'nested-pane-token',
          passwordHash: 'hash',
          chart: {
            ...pane.chart,
            clientSecret: 'nested-chart-secret',
            oneClick: true,
          },
        }
      : pane)))},
    "panelState": { "rightOpen": true }
  }`;

  const imported = await ws.importWorkspaceJson(maliciousJson);
  assert.equal(imported.name, '정제된 가져오기');
  assert.deepEqual(imported.panelState, { rightOpen: true });

  // Prototype pollution must not have occurred
  assert.equal(({}).pollutedTop, undefined);
  assert.equal(({}).pollutedCtor, undefined);
  assert.equal(({}).pollutedProto, undefined);

  const reExportedText = await ws.exportWorkspaceJson(imported.id);
  const reExported = JSON.parse(reExportedText);

  for (const unsafeKey of [
    'apiKey',
    'secret',
    'access_token',
    'authorization',
    'credentials',
    'orders',
    'positions',
    'balances',
    'accountId',
    'prototype',
  ]) {
    assert.equal(Object.hasOwn(reExported, unsafeKey), false, `${unsafeKey} must be stripped`);
  }
  assert.equal(Object.hasOwn(reExported.panes[0], 'token'), false);
  assert.equal(Object.hasOwn(reExported.panes[0], 'passwordHash'), false);
  assert.equal(Object.hasOwn(reExported.panes[0].chart, 'clientSecret'), false);
  assert.equal(Object.hasOwn(reExported.panes[0].chart, 'oneClick'), false);
  assert.equal(Object.hasOwn(reExported.panes[0].chart.axisChrome ?? {}, 'clock'), false);
  assert.equal(Object.hasOwn(reExported.panes[0].chart.indicators[0], 'policy'), false);
  assert.equal(Object.hasOwn(reExported.panes[0].chart.drawings[0], 'policy'), false);
  assert.equal(Object.hasOwn(reExported.panes[1].chart.drawings.drawings[0], 'policy'), false);
  assert.equal(parseWorkspaceDocument(reExported).kind, 'workspace');

  // Wrapped { workspace: ..., panelState: ... } shape without top-level kind is also accepted
  const wrappedImported = await ws.importWorkspaceJson(
    JSON.stringify({
      workspace: { ...reExported, name: '래핑된 작업공간' },
      panelState: { bottomOpen: true },
    }),
  );
  assert.equal(wrappedImported.name, '래핑된 작업공간');
  assert.deepEqual(wrappedImported.panelState, { bottomOpen: true });

  ws.destroy();
});

test('importWorkspaceJson: rejects invalid JSON, wrong schema versions, and non-workspace payloads without mutating existing catalog', async () => {
  const { ws } = createWorkspaceHarness();
  await ws.ready;

  const baseline = await ws.saveWorkspace('기준 작업공간', { rightOpen: false });
  const baselineDoc = JSON.parse(await ws.exportWorkspaceJson(baseline.id));

  // Invalid / empty JSON inputs
  for (const badInput of ['', '   ', null, undefined, 42, {}, '{bad json', '[]', 'null', '"str"']) {
    await assert.rejects(() => ws.importWorkspaceJson(badInput));
  }

  // Wrong kind
  await assert.rejects(
    () => ws.importWorkspaceJson(JSON.stringify({ ...baselineDoc, kind: 'indicator-template' })),
    /작업공간 파일만/,
  );

  // Wrong document schema version
  for (const badVersion of [0, 2, 99, '1', null]) {
    await assert.rejects(
      () =>
        ws.importWorkspaceJson(
          JSON.stringify({
            ...baselineDoc,
            version: badVersion,
          }),
        ),
      err => err instanceof WorkspaceDocumentError,
    );
  }

  // Wrong chart schema version inside a pane (only 1 or 2 are valid)
  for (const badChartVersion of [0, 3, '2']) {
    const mutatedPanes = baselineDoc.panes.map((p, idx) => (idx === 0 ? { ...p, chart: { ...p.chart, version: badChartVersion } } : p));
    await assert.rejects(
      () =>
        ws.importWorkspaceJson(
          JSON.stringify({
            ...baselineDoc,
            panes: mutatedPanes,
          }),
        ),
      err => err instanceof WorkspaceDocumentError,
    );
  }

  // Existing catalog must remain completely unmodified after all rejections
  const list = await ws.listWorkspaces();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, baseline.id);
  assert.equal(list[0].name, '기준 작업공간');

  ws.destroy();
});

test('Storage failure resilience: QuotaExceededError on localStorage.setItem never crashes or corrupts state', async () => {
  const preExistingMeta = JSON.stringify({
    version: 1,
    activeId: null,
    panelStates: {},
    lastAutosave: null,
  });

  // Case 1: localStorage.setItem always throws QuotaExceededError; getItem works
  let setAttempts = 0;
  const quotaStorage = {
    getItem(key) {
      return key === 'market-desk-workspaces-meta-v1' ? preExistingMeta : null;
    },
    setItem() {
      setAttempts += 1;
      const err = new Error('QuotaExceededError: storage quota exceeded');
      err.name = 'QuotaExceededError';
      err.code = 22;
      throw err;
    },
    removeItem() {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    },
  };

  const toasts = [];
  const { ws, stub } = createWorkspaceHarness({
    storage: quotaStorage,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  await ws.ready;

  // Save, autosave, load, timezone persistence, and delete must all succeed without throwing
  const saved = await ws.saveWorkspace('쿼터 초과 복원력', { rightOpen: true });
  assert.ok(saved.id);
  const auto = await ws.autoSave({ bottomOpen: true });
  assert.ok(auto?.grid);
  assert.equal(auto.activeWorkspaceId, saved.id);

  // Trigger chart timezone callback path (writeStorageItem)
  stub.getGrid().cells()[0].widget.chart.setTimezone('America/New_York');

  const loaded = await ws.loadWorkspace(saved.id);
  assert.equal(loaded.applied, true);

  const list = await ws.listWorkspaces();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, saved.id);

  // preExistingMeta in syncStorage was untouched (not partially overwritten)
  assert.equal(quotaStorage.getItem('market-desk-workspaces-meta-v1'), preExistingMeta);
  assert.ok(setAttempts >= 1);

  const deleted = await ws.deleteWorkspace(saved.id);
  assert.equal(deleted.deleted, true);
  assert.equal((await ws.listWorkspaces()).length, 0);
  ws.destroy();

  // Case 2: localStorage.getItem AND setItem both throw SecurityError/QuotaExceededError
  const completelyBlockedStorage = {
    getItem() {
      throw new Error('SecurityError: storage denied');
    },
    setItem() {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    },
    removeItem() {
      throw new Error('SecurityError');
    },
  };

  const blocked = createWorkspaceHarness({ storage: completelyBlockedStorage });
  await blocked.ws.ready;
  const memOnlySaved = await blocked.ws.saveWorkspace('인메모리 메타 유지', { rightOpen: true });
  assert.deepEqual(memOnlySaved.panelState, { rightOpen: true });
  const memList = await blocked.ws.listWorkspaces();
  assert.equal(memList.length, 1);
  assert.deepEqual(memList[0].panelState, { rightOpen: true });
  blocked.ws.destroy();
});

test('Storage failure resilience: IndexedDB open/blocked/sync-throw/write failures recover without crash or partial corrupt state', async () => {
  // 1. IDB open fires onerror -> falls back to memory storage with error toast
  const errorIdb = {
    open() {
      const req = {
        error: new Error('IDB open failed'),
        onupgradeneeded: null,
        onblocked: null,
        onerror: null,
        onsuccess: null,
      };
      queueMicrotask(() => req.onerror?.());
      return req;
    },
  };
  const errorToasts = [];
  const h1 = createWorkspaceHarness({
    indexedDB: errorIdb,
    onToast: (msg, kind) => errorToasts.push({ msg, kind }),
  });
  await h1.ws.ready;
  assert.ok(errorToasts.some(t => t.kind === 'error' && t.msg.includes('임시 메모리 저장소')));
  const s1 = await h1.ws.saveWorkspace('IDB 에러 폴백');
  assert.equal(s1.name, 'IDB 에러 폴백');
  assert.equal((await h1.ws.listWorkspaces()).length, 1);
  h1.ws.destroy();

  // 2. IDB open fires onblocked -> falls back to memory storage without hanging
  const blockedIdb = {
    open() {
      const req = {
        error: null,
        onupgradeneeded: null,
        onblocked: null,
        onerror: null,
        onsuccess: null,
      };
      queueMicrotask(() => req.onblocked?.());
      return req;
    },
  };
  const blockedToasts = [];
  const h2 = createWorkspaceHarness({
    indexedDB: blockedIdb,
    onToast: (msg, kind) => blockedToasts.push({ msg, kind }),
  });
  await h2.ws.ready;
  assert.ok(blockedToasts.some(t => t.kind === 'error' && t.msg.includes('임시 메모리 저장소')));
  const s2 = await h2.ws.saveWorkspace('IDB 차단 폴백');
  assert.equal((await h2.ws.listWorkspaces())[0].id, s2.id);
  h2.ws.destroy();

  // 3. IDB factory throws synchronously on open -> falls back at creation time
  const throwingIdb = {
    open() {
      throw new Error('IDB unavailable in sandbox');
    },
  };
  const h3 = createWorkspaceHarness({ indexedDB: throwingIdb });
  await h3.ws.ready;
  const s3 = await h3.ws.saveWorkspace('동기 IDB 예외 폴백');
  assert.equal(s3.name, '동기 IDB 예외 폴백');
  h3.ws.destroy();

  // 4. Write rejection on workspaceStorage does not leave partial corrupt state in storage or metaStore
  const backing = createMemoryWorkspaceStorage();
  let failWrites = false;
  const flakyWorkspaceStorage = {
    read(ns) {
      return backing.read(ns);
    },
    async write(ns, catalog, expectedRevision, options) {
      if (failWrites) {
        throw new Error('IDB transaction aborted (simulated disk full)');
      }
      return backing.write(ns, catalog, expectedRevision, options);
    },
  };
  const syncStorage = createMemorySyncStorage();
  const h4 = createWorkspaceHarness({
    storage: syncStorage,
    workspaceStorage: flakyWorkspaceStorage,
  });
  await h4.ws.ready;

  const healthy = await h4.ws.saveWorkspace('정상 작업공간', { rightOpen: true });
  failWrites = true;
  await assert.rejects(() => h4.ws.saveWorkspace('실패할 작업공간', { rightOpen: false }), /aborted/);

  // Stored catalog & metaStore must still point cleanly to `healthy` with no orphan entries
  failWrites = false;
  const listAfterFailure = await h4.ws.listWorkspaces();
  assert.equal(listAfterFailure.length, 1);
  assert.equal(listAfterFailure[0].id, healthy.id);
  assert.equal(listAfterFailure[0].active, true);
  assert.deepEqual(listAfterFailure[0].panelState, { rightOpen: true });
  const storedMeta = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(storedMeta.activeId, healthy.id);
  assert.deepEqual(Object.keys(storedMeta.panelStates), [healthy.id]);
  h4.ws.destroy();
});

test('Duplicate workspace names: save, import, and rename disambiguate by unique ID without overwriting siblings', async () => {
  const { ws } = createWorkspaceHarness();
  await ws.ready;

  ws.setPreset('1x1');
  const first = await ws.saveWorkspace('동일 이름', { rightOpen: true });

  ws.setPreset('2x2');
  const second = await ws.saveWorkspace('동일 이름', { rightOpen: false });

  assert.notEqual(first.id, second.id);
  assert.equal(first.name, '동일 이름');
  assert.equal(second.name, '동일 이름');

  const exportedFirst = await ws.exportWorkspaceJson(first.id);
  const importedDup = await ws.importWorkspaceJson(exportedFirst);
  assert.notEqual(importedDup.id, first.id);
  assert.notEqual(importedDup.id, second.id);
  assert.equal(importedDup.name, '동일 이름');

  ws.setPreset('1x2');
  const third = await ws.saveWorkspace('다른 이름');
  await ws.renameWorkspace(third.id, '동일 이름');

  const list = await ws.listWorkspaces();
  assert.equal(list.length, 4);
  assert.equal(list.filter(w => w.name === '동일 이름').length, 4);
  assert.equal(new Set(list.map(w => w.id)).size, 4);
  assert.equal(list.filter(w => w.active).length, 1);
  assert.equal(list.find(w => w.active).id, third.id);

  // Deleting one duplicate-named workspace leaves the other 3 intact with exact presets
  await ws.deleteWorkspace(second.id);
  const remaining = await ws.listWorkspaces();
  assert.equal(remaining.length, 3);
  assert.equal(remaining.find(w => w.id === first.id)?.preset, '1x1');
  assert.equal(remaining.find(w => w.id === importedDup.id)?.preset, '1x1');
  assert.equal(remaining.find(w => w.id === third.id)?.preset, '1x2');

  ws.destroy();
});

test('Active workspace deletion: falls back to remaining recent workspace and then to default state when empty', async () => {
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();

  const h1 = createWorkspaceHarness({ storage: syncStorage, workspaceStorage: wsStorage });
  await h1.ws.ready;

  h1.ws.setPreset('1x1');
  h1.ws.cells()[0].widget.setSymbol('BTCUSDT', 'crypto');
  const wsA = await h1.ws.saveWorkspace('작업공간 A', { rightOpen: true });

  h1.ws.setPreset('2x2');
  h1.ws.cells()[0].widget.setSymbol('005930', 'kr');
  const wsB = await h1.ws.saveWorkspace('작업공간 B', { bottomOpen: true });

  // Active is wsB; deleting wsB must fall back activeId to wsA (most recent remaining workspace)
  const delB = await h1.ws.deleteWorkspace(wsB.id);
  assert.deepEqual(delB, { id: wsB.id, deleted: true, activeId: wsA.id });

  const listAfterDelB = await h1.ws.listWorkspaces();
  assert.equal(listAfterDelB.length, 1);
  assert.equal(listAfterDelB[0].id, wsA.id);
  assert.equal(listAfterDelB[0].active, true);

  // Clear lastAutosave.grid to simulate fresh session fallback via activeWorkspaceId -> wsA
  const metaAfterDelB = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(metaAfterDelB.activeId, wsA.id);
  assert.equal(Object.hasOwn(metaAfterDelB.panelStates, wsB.id), false);
  assert.equal(metaAfterDelB.lastAutosave.activeWorkspaceId, null);
  syncStorage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({ ...metaAfterDelB, lastAutosave: null }),
  );
  h1.ws.destroy();

  const h2 = createWorkspaceHarness({ storage: syncStorage, workspaceStorage: wsStorage });
  await h2.ws.ready;
  const restoredA = await h2.ws.restoreLast();
  assert.equal(restoredA.restored, true);
  assert.equal(restoredA.source, 'workspace');
  assert.equal(restoredA.id, wsA.id);
  assert.equal(restoredA.name, '작업공간 A');
  assert.deepEqual(restoredA.panelState, { rightOpen: true });
  assert.equal(h2.ws.getLayout().preset, '1x1');

  // Deleting the last remaining active workspace wsA clears activeId to null and falls back to default state
  const delA = await h2.ws.deleteWorkspace(wsA.id);
  assert.deepEqual(delA, { id: wsA.id, deleted: true, activeId: null });
  assert.deepEqual(await h2.ws.listWorkspaces(), []);

  const metaAfterDelA = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  syncStorage.setItem(
    'market-desk-workspaces-meta-v1',
    JSON.stringify({ ...metaAfterDelA, lastAutosave: null }),
  );

  const fallbackDefault = await h2.ws.restoreLast();
  assert.deepEqual(fallbackDefault, { restored: false, source: null, id: null, panelState: null });
  assert.equal(h2.ws.getLayout().preset, '1x1');
  h2.ws.destroy();
});

test('Layout change emission: grid layout events & onActiveChange emit across setPreset, loadWorkspace, restoreLast, and grid events', async () => {
  // Note: src/chart-workspace.js subscribes to `grid.on('layout', ...)` and emits `onActiveChange`;
  // it does not define a separate `onLayoutChange` option.
  const activeEvents = [];
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  const h1 = createWorkspaceHarness({
    storage: syncStorage,
    workspaceStorage: wsStorage,
    onActiveChange: evt => activeEvents.push(evt),
  });
  await h1.ws.ready;

  // Initial ready emits active state
  assert.ok(activeEvents.length >= 1);
  assert.equal(h1.ws.getLayout().preset, '1x1');

  // 1. setPreset emits grid 'layout' and triggers onActiveChange
  activeEvents.length = 0;
  h1.stub.layoutEvents.length = 0;
  h1.ws.setPreset('1x2');
  assert.equal(h1.stub.layoutEvents.length, 1);
  assert.deepEqual(h1.stub.layoutEvents[0], { reason: 'preset', preset: '1x2' });
  assert.ok(activeEvents.length >= 1);
  assert.equal(h1.ws.cells().length, 2);

  h1.ws.setPreset('2x2');
  assert.equal(h1.stub.layoutEvents.length, 2);
  assert.deepEqual(h1.stub.layoutEvents[1], { reason: 'preset', preset: '2x2' });
  assert.equal(h1.ws.cells().length, 4);

  const saved2x2 = await h1.ws.saveWorkspace('레이아웃 이벤트 테스트');

  // 2. loadWorkspace switches back from 1x1 -> 2x2 and emits grid 'layout' + onActiveChange
  h1.ws.setPreset('1x1');
  activeEvents.length = 0;
  h1.stub.layoutEvents.length = 0;
  const loaded = await h1.ws.loadWorkspace(saved2x2.id);
  assert.equal(loaded.applied, true);
  assert.deepEqual(h1.stub.layoutEvents, [{ reason: 'workspace', preset: '2x2' }]);
  assert.ok(activeEvents.length >= 1);
  assert.equal(h1.ws.getLayout().preset, '2x2');

  // 3. External grid 'layout' event (e.g. splitter/weights) triggers reconcileCells & onActiveChange
  activeEvents.length = 0;
  h1.stub.getGrid()._emitLayout('weights');
  assert.equal(h1.stub.layoutEvents.at(-1).reason, 'weights');
  assert.equal(activeEvents.length, 1);

  h1.ws.destroy();

  // 4. restoreLast on a fresh instance emits grid 'layout' and onActiveChange
  const restoredActiveEvents = [];
  const h2 = createWorkspaceHarness({
    storage: syncStorage,
    workspaceStorage: wsStorage,
    onActiveChange: evt => restoredActiveEvents.push(evt),
  });
  await h2.ws.ready;
  restoredActiveEvents.length = 0;
  h2.stub.layoutEvents.length = 0;

  const restored = await h2.ws.restoreLast();
  assert.equal(restored.restored, true);
  assert.deepEqual(h2.stub.layoutEvents, [{ reason: 'workspace', preset: '2x2' }]);
  assert.ok(restoredActiveEvents.length >= 1);
  assert.equal(h2.ws.getLayout().preset, '2x2');
  h2.ws.destroy();
});
