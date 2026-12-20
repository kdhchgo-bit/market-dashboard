import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_KEY,
  createFootprintSettingsController,
  loadFootprintSettings,
  saveFootprintSettings,
  saveSymbolFootprintRowSettings,
} from '../src/footprint-settings.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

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
    _map: map,
  };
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
      for (const token of tokens) if (token) this._set.add(token);
    }
    remove(...tokens) {
      for (const token of tokens) this._set.delete(token);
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
      this.listeners = new Map();
      this.dataset = {};
      this.style = {};
      this.classList = new FakeClassList();
      this._text = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.title = '';
    }
    get parentElement() {
      return this.parentNode;
    }
    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._sync(val);
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      this._text = val == null ? '' : String(val);
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'hidden') this.hidden = true;
      if (name === 'value') this.value = str;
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
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      evt.target ??= this;
      for (const fn of [...(this.listeners.get(evt.type) ?? [])]) fn(evt);
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    querySelectorAll(selector) {
      const out = [];
      const match = (el) => {
        const attrMatch = selector.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && el.tagName !== tag.toUpperCase()) return false;
          const got = el.getAttribute(attr);
          if (got === null) return false;
          return val === undefined ? true : got === val;
        }
        if (selector.startsWith('.')) {
          return el.classList.contains(selector.slice(1));
        }
        return el.tagName === selector.toUpperCase();
      };
      const walk = (node) => {
        for (const child of node.children) {
          if (match(child)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  const doc = {
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function createStubClient() {
  return {
    async search() { return []; },
    async getBars() { return { bars: [], source: 'stub', tick: 0, quality: { mode: 'realtime' } }; },
    async getPrints() { return { prints: [] }; },
    subscribeTrades() { return { close() {} }; },
    subscribeDepth() { return { close() {} }; },
  };
}

function createStubGridFactory(doc) {
  let latestGrid = null;
  const capturedOpts = [];

  function createGrid(container, opts = {}) {
    capturedOpts.push(opts);
    let preset = opts.preset ?? '1x1';
    let gridDestroyed = false;
    let seq = 0;
    let activeId = null;
    let links = { crosshair: true, viewport: true, symbol: false, interval: false };
    let rowWeights = [...(CHART_GRID_LAYOUTS[preset]?.rowWeights ?? [1])];
    let columnWeights = [...(CHART_GRID_LAYOUTS[preset]?.columnWeights ?? [1])];
    const gridListeners = new Map();
    const cells = [];

    const sampleBars = Array.from({ length: 12 }, (_, i) => ({
      time: 1700000000 + i * 60,
      open: 51000,
      high: 51100,
      low: 51000,
      close: 51060,
      volume: 100,
    }));

    function emitGrid(type, payload) {
      for (const fn of [...(gridListeners.get(type) ?? [])]) fn(payload);
    }

    function createCell(id, paneSpec = {}) {
      const element = doc.createElement('div');
      element.className = 'oac-grid__cell';
      element.dataset.cellId = id;
      container.appendChild(element);
      if (typeof opts.feed === 'function') opts.feed({ id });

      const widgetListeners = new Map();
      const chartListeners = new Map();
      let symbol = paneSpec.symbol ?? opts.symbol ?? 'BTCUSDT';
      let exchange = paneSpec.exchange ?? opts.exchange ?? 'crypto';
      let interval = paneSpec.interval ?? opts.interval ?? '5m';
      let chartType = paneSpec.chartType ?? 'candles';
      let tz = paneSpec.chart?.timezone ?? opts.timezone ?? 'Asia/Seoul';
      let minMove = 0.1;

      const emit = (map, type, payload) => {
        for (const fn of [...(map.get(type) ?? [])]) fn(payload);
      };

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
          setTimezone(nextTz) { tz = nextTz; },
          on(type, fn) {
            if (!chartListeners.has(type)) chartListeners.set(type, new Set());
            chartListeners.get(type).add(fn);
            return () => chartListeners.get(type)?.delete(fn);
          },
          paneSize: () => ({ width: 1200, height: 600 }),
          addPrimitive() {},
          removePrimitive() {},
          setVisibleLogicalRange() {},
          timeScale: () => ({
            barSpacing: 90,
            setBarSpacing() {},
            subscribeVisibleLogicalRangeChange: () => () => {},
          }),
        },
        series: {
          getData: () => sampleBars,
          priceScale: () => ({
            options: { minMove },
            visibleRange: () => ({ min: 50900, max: 51200 }),
            setOptions(next) { if (next.minMove !== undefined) minMove = next.minMove; },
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
      preset = nextPreset;
      rowWeights = [...spec.rowWeights];
      columnWeights = [...spec.columnWeights];
      while (cells.length > spec.slots.length) destroyCell(cells.pop());
      while (cells.length < spec.slots.length) cells.push(createCell(`cell-${++seq}`));
      for (let i = 0; i < cells.length; i++) Object.assign(cells[i], spec.slots[i]);
      if (!cells.some((c) => c.id === activeId)) activeId = cells[0]?.id ?? null;
    }

    applyLayoutPreset(preset);

    const grid = {
      root: container,
      ready: Promise.resolve(),
      get isDestroyed() { return gridDestroyed; },
      cells: () => [...cells],
      active: () => cells.find((c) => c.id === activeId) ?? cells[0] ?? null,
      setActive(id) {
        if (!cells.some((c) => c.id === id)) return false;
        activeId = id;
        emitGrid('active', { id });
        return true;
      },
      layout() {
        const spec = CHART_GRID_LAYOUTS[preset] ?? CHART_GRID_LAYOUTS['1x1'];
        return { rows: spec.rows, columns: spec.columns, preset, rowWeights: [...rowWeights], columnWeights: [...columnWeights] };
      },
      setPreset(nextPreset) {
        applyLayoutPreset(nextPreset);
        emitGrid('layout', { reason: 'preset' });
      },
      linkOptions: () => ({ ...links }),
      setLinks(patch) { links = { ...links, ...patch }; },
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
          panes: cells.map((cell) => ({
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
        if (!wsDoc || !Array.isArray(wsDoc.panes) || wsDoc.panes.length === 0) {
          return { applied: false, reason: 'invalid workspace' };
        }
        preset = wsDoc.layout?.preset || `${wsDoc.layout?.rows ?? 1}x${wsDoc.layout?.columns ?? 1}`;
        rowWeights = [...(wsDoc.layout?.rowWeights ?? CHART_GRID_LAYOUTS[preset]?.rowWeights ?? [1])];
        columnWeights = [...(wsDoc.layout?.columnWeights ?? CHART_GRID_LAYOUTS[preset]?.columnWeights ?? [1])];
        while (cells.length > 0) destroyCell(cells.pop());
        for (let i = 0; i < wsDoc.panes.length; i++) {
          const pane = wsDoc.panes[i];
          const slot = wsDoc.layout?.slots?.find((s) => s.paneId === pane.id) ?? { row: 0, column: i, rowSpan: 1, columnSpan: 1 };
          const cell = createCell(pane.id, pane);
          Object.assign(cell, slot);
          cells.push(cell);
        }
        activeId = wsDoc.activePaneId && cells.some((c) => c.id === wsDoc.activePaneId)
          ? wsDoc.activePaneId
          : (cells[0]?.id ?? null);
        if (wsDoc.sync) links = { ...wsDoc.sync };
        emitGrid('layout', { reason: 'workspace' });
        return { applied: true };
      },
      destroy() {
        if (gridDestroyed) return;
        gridDestroyed = true;
        while (cells.length > 0) destroyCell(cells.pop());
        gridListeners.clear();
      },
    };
    latestGrid = grid;
    return grid;
  }

  return { createGrid, getGrid: () => latestGrid, capturedOpts };
}

function createHarness({
  storage = createFakeStorage(),
  workspaceStorage = createMemoryWorkspaceStorage(),
  onActiveChange,
  passStorage = true,
} = {}) {
  const doc = createFakeDom();
  const stack = doc.createElement('div');
  stack.className = 'chart-stack';
  const container = doc.createElement('div');
  container.id = 'chart-grid';
  stack.appendChild(container);
  doc.body.appendChild(stack);
  const stub = createStubGridFactory(doc);
  const ws = createChartWorkspace({
    container,
    client: createStubClient(),
    ...(passStorage ? { storage } : {}),
    workspaceStorage,
    createGrid: stub.createGrid,
    onActiveChange,
  });
  return { doc, stack, container, stub, ws, storage, workspaceStorage };
}

test('U6-1: footprint settings controller reset restores fontSize=auto, showEstimate=true, and row config cleanly', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const changes = [];

  const ctrl = createFootprintSettingsController({
    container,
    storage,
    initialSettings: {
      rowSizeMode: 'price',
      priceStepUnit: 'price',
      rowPriceStep: 25,
      fontSize: 12,
      displayMode: 'delta',
      cellStyle: 'ladder',
      summaryRows: ['volume', 'delta'],
      showEstimate: false,
    },
    onChange: (next) => changes.push(next),
  });

  assert.equal(ctrl.getSettings().fontSize, 12);
  assert.equal(ctrl.getSettings().showEstimate, false);
  assert.equal(ctrl.getSettings().rowSizeMode, 'price');
  assert.equal(ctrl.getSettings().rowPriceStep, 25);

  // Reset button must clear fontSize back to auto, showEstimate back to true, and extended row fields
  ctrl.element.querySelector('button[data-action="reset"]').click();

  const afterReset = ctrl.getSettings();
  assert.deepEqual(afterReset, DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal('fontSize' in afterReset, false);
  assert.equal('showEstimate' in afterReset, false);
  assert.equal(ctrl.element.querySelector('select[name="fontSize"]').value, 'auto');
  assert.equal(ctrl.element.querySelector('input[name="showEstimate"]').checked, true);
  assert.deepEqual(loadFootprintSettings(storage), DEFAULT_FOOTPRINT_SETTINGS);
  assert.deepEqual(changes.at(-1), DEFAULT_FOOTPRINT_SETTINGS);

  // setSettings with replace:true & persist:false replaces omitted keys without writing storage
  saveFootprintSettings({ displayMode: 'imbalance', fontSize: 11, showEstimate: false }, storage);
  ctrl.setSettings({ displayMode: 'bidask' }, { emit: false, replace: true, persist: false });
  assert.equal('fontSize' in ctrl.getSettings(), false);
  assert.equal('showEstimate' in ctrl.getSettings(), false);
  assert.equal(loadFootprintSettings(storage).displayMode, 'imbalance');
  assert.equal(loadFootprintSettings(storage).fontSize, 11);

  ctrl.destroy();
});

test('U6-2: modal reverts fontSize to auto and showEstimate to true on cell, and row bar font step triggers onActiveChange', async () => {
  const activeEvents = [];
  const h = createHarness({ onActiveChange: (p) => activeEvents.push(p) });
  await h.ws.ready;

  h.ws.toggleFootprint(true);
  h.ws.setFootprintOptions({
    rowSizeMode: 'price',
    priceStepUnit: 'price',
    rowPriceStep: 25,
    fontSize: 13,
    displayMode: 'deltaShadedVolume',
    cellStyle: 'heatmap',
    summaryRows: ['delta', 'cvd'],
    showEstimate: false,
  });

  const modal = h.ws.openFootprintSettings();
  assert.ok(modal);
  assert.equal(modal.element.querySelector('select[name="fontSize"]').value, '13');
  assert.equal(modal.element.querySelector('input[name="showEstimate"]').checked, false);

  // Revert fontSize -> auto via modal
  const fontSelect = modal.element.querySelector('select[name="fontSize"]');
  fontSelect.value = 'auto';
  fontSelect.dispatchEvent('change');
  assert.equal('fontSize' in h.ws.activeCell().state.footprintOptions, false);

  // Revert showEstimate -> true via modal
  const estCheck = modal.element.querySelector('input[name="showEstimate"]');
  estCheck.checked = true;
  estCheck.dispatchEvent('change');
  assert.equal('showEstimate' in h.ws.activeCell().state.footprintOptions, false);

  // Clicking row bar font-larger button must emit onActiveChange (so main.js autoSave runs)
  activeEvents.length = 0;
  const largerBtn = h.stack.querySelector('[data-footprint-font-step="larger"]');
  assert.ok(largerBtn);
  largerBtn.click();
  assert.ok(activeEvents.length >= 1, 'onFontStep must emit onActiveChange for workspace autosave');
  assert.equal(typeof activeEvents.at(-1).footprintOptions.fontSize, 'number');

  h.ws.destroy();
});

test('U6-3: all 5 footprint settings persist and restore cleanly across autoSave/restoreLast and saveWorkspace/loadWorkspace without leaking omitted defaults', async () => {
  const storage = createFakeStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  const h1 = createHarness({ storage, workspaceStorage: wsStorage });
  await h1.ws.ready;

  h1.ws.setPreset('1x2');
  const cells = h1.ws.cells();
  cells[0].widget.setSymbol('BTCUSDT', 'crypto');
  cells[1].widget.setSymbol('ETHUSDT', 'crypto');

  // Configure cell 0 with custom price-step, fontSize=12, displayMode=delta, cellStyle=ladder, summaryRows subset, showEstimate=false
  h1.stub.getGrid().setActive(cells[0].id);
  h1.ws.toggleFootprint(true);
  h1.ws.setFootprintOptions({
    rowSizeMode: 'price',
    priceStepUnit: 'price',
    rowPriceStep: 25,
    fontSize: 12,
    displayMode: 'delta',
    cellStyle: 'ladder',
    summaryRows: ['volume', 'delta', 'cvd'],
    showEstimate: false,
  });

  // Configure cell 1 with count mode, fontSize=auto (omitted), displayMode=bidask, cellStyle=profile, empty summaryRows, showEstimate=true (omitted)
  h1.stub.getGrid().setActive(cells[1].id);
  h1.ws.toggleFootprint(true);
  h1.ws.setFootprintOptions({
    rowSizeMode: 'count',
    targetRows: 15,
    fontSize: 'auto',
    displayMode: 'bidask',
    cellStyle: 'profile',
    summaryRows: [],
    showEstimate: true,
  });

  const savedWs = await h1.ws.saveWorkspace('U6 분할 테스트');
  await h1.ws.autoSave();

  // Overwrite cell 1 with sticky non-default fontSize & showEstimate=false, then reload savedWs
  h1.ws.setFootprintOptions({ fontSize: 14, showEstimate: false, rowSizeMode: 'price', rowPriceStep: 100 });
  assert.equal(h1.ws.activeCell().state.footprintOptions.fontSize, 14);
  assert.equal(h1.ws.activeCell().state.footprintOptions.showEstimate, false);

  const loaded = await h1.ws.loadWorkspace(savedWs.id);
  assert.equal(loaded.applied, true);

  const reloadedCells = h1.ws.cells();
  const c0Opts = reloadedCells[0].state.footprintOptions;
  const c1Opts = reloadedCells[1].state.footprintOptions;

  assert.equal(c0Opts.rowSizeMode, 'price');
  assert.equal(c0Opts.priceStepUnit, 'price');
  assert.equal(c0Opts.rowPriceStep, 25);
  assert.equal(c0Opts.fontSize, 12);
  assert.equal(c0Opts.displayMode, 'delta');
  assert.equal(c0Opts.cellStyle, 'ladder');
  assert.deepEqual(c0Opts.summaryRows, ['volume', 'delta', 'cvd']);
  assert.equal(c0Opts.showEstimate, false);

  assert.equal(c1Opts.rowSizeMode, 'count');
  assert.equal(c1Opts.targetRows, 15);
  assert.equal('fontSize' in c1Opts, false, 'omitted fontSize=auto must not leak prior cell value');
  assert.equal(c1Opts.displayMode, 'bidask');
  assert.equal(c1Opts.cellStyle, 'profile');
  assert.deepEqual(c1Opts.summaryRows, []);
  assert.equal('showEstimate' in c1Opts, false, 'omitted showEstimate=true must not leak prior false');

  h1.ws.destroy();

  // Restore into brand-new workspace instance via restoreLast()
  const h2 = createHarness({ storage, workspaceStorage: wsStorage });
  await h2.ws.ready;
  const restored = await h2.ws.restoreLast();
  assert.equal(restored.restored, true);
  const rCells = h2.ws.cells();
  assert.equal(rCells.length, 2);
  assert.equal(rCells[0].state.footprintOptions.rowSizeMode, 'price');
  assert.equal(rCells[0].state.footprintOptions.rowPriceStep, 25);
  assert.equal(rCells[0].state.footprintOptions.fontSize, 12);
  assert.equal(rCells[0].state.footprintOptions.showEstimate, false);
  assert.equal(rCells[1].state.footprintOptions.rowSizeMode, 'count');
  assert.equal(rCells[1].state.footprintOptions.targetRows, 15);
  assert.deepEqual(rCells[1].state.footprintOptions.summaryRows, []);
  assert.equal('fontSize' in rCells[1].state.footprintOptions, false);
  assert.equal('showEstimate' in rCells[1].state.footprintOptions, false);
  h2.ws.destroy();
});

test('U6-4: split-cell active switch syncs payload, row bar, and open settings modal without leaking defaults or clobbering storage', async () => {
  const activePayloads = [];
  const h = createHarness({ onActiveChange: (p) => activePayloads.push(p) });
  await h.ws.ready;

  h.ws.setPreset('1x2');
  const [cellA, cellB] = h.ws.cells();

  // Cell A: ladder + manual ticks=4 + fontSize=11 + showEstimate=false
  h.stub.getGrid().setActive(cellA.id);
  h.ws.toggleFootprint(true);
  h.ws.setFootprintOptions({
    rowSizeMode: 'manual',
    rowTicks: 4,
    fontSize: 11,
    displayMode: 'delta',
    cellStyle: 'ladder',
    showEstimate: false,
  });

  // Cell B: heatmap + count=12 + fontSize=auto + showEstimate=true
  h.stub.getGrid().setActive(cellB.id);
  h.ws.toggleFootprint(true);
  h.ws.setFootprintOptions({
    rowSizeMode: 'count',
    targetRows: 12,
    fontSize: 'auto',
    displayMode: 'volume',
    cellStyle: 'heatmap',
    showEstimate: true,
  });

  // Open modal on Cell A
  h.stub.getGrid().setActive(cellA.id);
  const modal = h.ws.openFootprintSettings();
  assert.equal(modal.getSettings().fontSize, 11);
  assert.equal(modal.getSettings().showEstimate, false);
  assert.equal(activePayloads.at(-1).footprintStyle, 'ladder');
  assert.equal(activePayloads.at(-1).footprintRows, 4);

  // Switch active cell to Cell B -> modal, payload, and row bar must reflect Cell B cleanly
  const storedBeforeSwitch = h.storage.getItem(FOOTPRINT_SETTINGS_KEY);
  h.stub.getGrid().setActive(cellB.id);

  assert.equal(activePayloads.at(-1).footprintStyle, 'heatmap');
  assert.equal(activePayloads.at(-1).footprintRows, 1);
  assert.equal(modal.getSettings().cellStyle, 'heatmap');
  assert.equal(modal.getSettings().rowSizeMode, 'count');
  assert.equal(modal.getSettings().targetRows, 12);
  assert.equal('fontSize' in modal.getSettings(), false, 'Cell A fontSize must not leak into modal on Cell B');
  assert.equal('showEstimate' in modal.getSettings(), false, 'Cell A showEstimate=false must not leak into modal on Cell B');
  assert.equal(h.storage.getItem(FOOTPRINT_SETTINGS_KEY), storedBeforeSwitch, 'switching split cells must not overwrite global storage');

  // Inactive cell symbol switch must not clobber active cell row bar
  saveSymbolFootprintRowSettings('crypto:SOLUSDT', { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 5 }, h.storage);
  cellA.widget.setSymbol('SOLUSDT', 'crypto');
  assert.equal(cellA.state.footprintOptions.rowSizeMode, 'price');
  assert.equal(cellA.state.footprintOptions.rowPriceStep, 5);
  assert.equal(cellB.state.footprintOptions.rowSizeMode, 'count');
  assert.equal(h.stack.querySelector('[data-row-mode="count"]').getAttribute('aria-pressed'), 'true');

  h.ws.destroy();
});

test('U6-5: symbol switch restores per-symbol row config while preserving fontSize, displayMode, summaryRows, and showEstimate', async () => {
  const h = createHarness();
  await h.ws.ready;

  saveSymbolFootprintRowSettings('crypto:BTCUSDT', { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 }, h.storage);
  saveSymbolFootprintRowSettings('crypto:ETHUSDT', { rowSizeMode: 'count', targetRows: 20 }, h.storage);

  h.ws.toggleFootprint(true);
  h.ws.setFootprintOptions({
    rowSizeMode: 'price',
    priceStepUnit: 'price',
    rowPriceStep: 50,
    fontSize: 11,
    displayMode: 'volume',
    cellStyle: 'heatmap',
    summaryRows: ['delta', 'cvd'],
    showEstimate: false,
  });

  const modal = h.ws.openFootprintSettings();
  const widget = h.ws.activeWidget();

  // Switch BTCUSDT -> ETHUSDT
  widget.setSymbol('ETHUSDT', 'crypto');
  const ethOpts = h.ws.activeCell().state.footprintOptions;
  assert.equal(ethOpts.rowSizeMode, 'count');
  assert.equal(ethOpts.targetRows, 20);
  assert.equal(ethOpts.fontSize, 11);
  assert.equal(ethOpts.displayMode, 'volume');
  assert.equal(ethOpts.cellStyle, 'heatmap');
  assert.deepEqual(ethOpts.summaryRows, ['delta', 'cvd']);
  assert.equal(ethOpts.showEstimate, false);
  assert.equal(modal.getSettings().rowSizeMode, 'count');
  assert.equal(modal.getSettings().targetRows, 20);

  // Switch back ETHUSDT -> BTCUSDT
  widget.setSymbol('BTCUSDT', 'crypto');
  const btcOpts = h.ws.activeCell().state.footprintOptions;
  assert.equal(btcOpts.rowSizeMode, 'price');
  assert.equal(btcOpts.rowPriceStep, 50);
  assert.equal(btcOpts.fontSize, 11);
  assert.equal(btcOpts.showEstimate, false);
  assert.deepEqual(btcOpts.summaryRows, ['delta', 'cvd']);

  h.ws.destroy();
});

test('U6-6: createChartWorkspace always passes non-undefined sync storage to createGrid so 4000ms IndexedDB timeout never triggers', async () => {
  // Even when storage option is omitted (undefined), createGrid must receive localStorage or null, NEVER undefined
  const h = createHarness({ passStorage: false });
  await h.ws.ready;

  assert.equal(h.stub.capturedOpts.length, 1);
  assert.notEqual(
    h.stub.capturedOpts[0].storage,
    undefined,
    'storage must never be undefined (which would make openalgo-charts fall back to async IndexedDB with 4000ms timeout)',
  );
  // Translate helper also maps the openalgo-charts write error string to Korean
  const translated = h.stub.capturedOpts[0].translate(
    'Saved chart settings could not be written: {error}',
    'Saved chart settings could not be written: {error}',
  );
  assert.equal(translated, '차트 설정을 저장하지 못했습니다: {error}');

  h.ws.destroy();
});
