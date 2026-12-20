import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import { createChartWorkspace } from '../src/chart-workspace.js';
import { openHeatmapSettingsDialog } from '../src/heatmap-settings.js';

function createMemorySyncStorage() {
  const map = new Map();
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
    clear() {
      map.clear();
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor() { this._set = new Set(); }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    add(...tokens) { for (const t of tokens) if (t) this._set.add(t); }
    remove(...tokens) { for (const t of tokens) this._set.delete(t); }
    toggle(t, force) {
      if (force === true) { this._set.add(t); return true; }
      if (force === false) { this._set.delete(t); return false; }
      if (this._set.has(t)) { this._set.delete(t); return false; }
      this._set.add(t); return true;
    }
    contains(t) { return this._set.has(t); }
    toString() { return [...this._set].join(' '); }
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
      this.style = {};
      this.listeners = new Map();
      this.title = '';
      this._text = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.type = '';
      this.id = '';
    }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._sync(val); }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      for (const child of this.children) child.parentNode = null;
      this.children.length = 0;
      this._text = String(val ?? '');
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'title') this.title = str;
      if (name === 'type') this.type = str;
      if (name.startsWith('data-')) {
        const dsKey = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[dsKey] = str;
      }
    }
    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      return null;
    }
    removeAttribute(name) { this.attributes.delete(name); }
    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.children.push(node);
      return node;
    }
    append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n); }
    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        node.parentNode = null;
      }
      return node;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    focus() {}
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    querySelectorAll(selector) {
      const out = [];
      const match = (el) => {
        if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
        if (selector.startsWith('#')) return el.id === selector.slice(1);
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
    body: null,
    head: null,
    documentElement: null,
    listeners: new Map(),
    createElement(tag) { return new FakeElement(tag, doc); },
    getElementById(id) { return doc.body?.querySelector(`#${id}`) ?? doc.head?.querySelector(`#${id}`) ?? null; },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, new Set());
      doc.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { doc.listeners.get(type)?.delete(fn); },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement = doc.body;
  return { doc, container: new FakeElement('div', doc) };
}

function createFakeGridFactory({ reuseExistingCells = false } = {}) {
  let latestGrid = null;

  function createFakeWidget(doc, initial = {}) {
    const widgetListeners = new Map();
    const chartListeners = new Map();
    const primitives = [];
    let symbol = initial.symbol ?? 'BTCUSDT';
    let exchange = initial.exchange ?? 'crypto';
    let interval = initial.interval ?? '5m';
    let indicators = Array.isArray(initial.indicators) ? structuredClone(initial.indicators) : [];

    const emitMap = (map, event, payload) => {
      for (const fn of [...(map.get(event) ?? [])]) fn(payload);
    };
    const onMap = (map, event, fn) => {
      if (!map.has(event)) map.set(event, new Set());
      map.get(event).add(fn);
      return () => map.get(event)?.delete(fn);
    };

    const chart = {
      _container: doc.createElement('div'),
      on: (event, fn) => onMap(chartListeners, event, fn),
      off: (event, fn) => chartListeners.get(event)?.delete(fn),
      emit: (event, payload) => emitMap(chartListeners, event, payload),
      indicators: () => indicators.map(ind => ({ ...ind })),
      addIndicator(ind) {
        indicators.push({ ...ind });
        emitMap(chartListeners, 'objects:change', {});
        return ind;
      },
      removeIndicator(id) {
        indicators = indicators.filter(ind => ind.id !== id);
        emitMap(chartListeners, 'indicatorRemoved', { id });
        emitMap(chartListeners, 'objects:change', {});
      },
      addPrimitive(p) { primitives.push(p); },
      removePrimitive(p) {
        const idx = primitives.indexOf(p);
        if (idx >= 0) primitives.splice(idx, 1);
      },
      getPrimitives: () => [...primitives],
      timeScale: () => ({
        getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
        subscribeVisibleLogicalRangeChange: () => () => {},
        options: () => ({ barSpacing: 6 }),
        applyOptions: () => {},
      }),
      priceScale: () => ({
        options: () => ({ scaleMargins: { top: 0.1, bottom: 0.1 } }),
        applyOptions: () => {},
      }),
    };

    const series = {
      getData: () => [],
      options: () => ({}),
      applyOptions: () => {},
      attachPrimitive(p) { primitives.push(p); },
      detachPrimitive(p) {
        const idx = primitives.indexOf(p);
        if (idx >= 0) primitives.splice(idx, 1);
      },
    };

    const widget = {
      isDestroyed: false,
      chart,
      series,
      root: doc.createElement('div'),
      symbol: () => symbol,
      exchange: () => exchange,
      interval: () => interval,
      setSymbol(nextSym, nextEx) {
        symbol = nextSym;
        if (nextEx) exchange = nextEx;
        emitMap(widgetListeners, 'symbol', { symbol, exchange });
      },
      setInterval(nextInt) {
        interval = nextInt;
        emitMap(widgetListeners, 'interval', { interval });
      },
      on: (event, fn) => onMap(widgetListeners, event, fn),
      off: (event, fn) => widgetListeners.get(event)?.delete(fn),
      getState: () => ({ version: 1, symbol, exchange, interval, indicators: structuredClone(indicators) }),
      destroy() {
        if (widget.isDestroyed) return;
        widget.isDestroyed = true;
        emitMap(chartListeners, 'destroy', {});
      },
    };

    return widget;
  }

  function createGrid(container, opts) {
    const doc = container.ownerDocument;
    const listeners = new Map();
    let currentPreset = opts.preset ?? '1x1';
    let cells = [];
    let activeIdx = 0;
    let timeLink = false;

    const emit = (event, payload) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(payload);
    };

    const makeCell = (id, init) => {
      const el = doc.createElement('div');
      el.className = 'oac-grid__cell';
      container.appendChild(el);
      return {
        id,
        element: el,
        widget: createFakeWidget(doc, init),
      };
    };

    const countFor = (preset) => CHART_GRID_LAYOUTS[preset]?.cells ?? 1;

    const rebuildCells = (preset, savedPanes = null) => {
      const count = countFor(preset);
      const next = [];
      for (let i = 0; i < count; i++) {
        const id = savedPanes?.[i]?.id ?? `cell-${i + 1}`;
        const existing = reuseExistingCells ? cells.find(c => c.id === id) : null;
        if (existing) {
          if (savedPanes?.[i]?.chart) {
            const c = savedPanes[i].chart;
            if (c.symbol) existing.widget.setSymbol(c.symbol, c.exchange);
            if (c.interval) existing.widget.setInterval(c.interval);
          }
          next.push(existing);
        } else {
          const paneChart = savedPanes?.[i]?.chart ?? {};
          next.push(makeCell(id, {
            symbol: paneChart.symbol ?? opts.symbol ?? 'BTCUSDT',
            exchange: paneChart.exchange ?? opts.exchange ?? 'crypto',
            interval: paneChart.interval ?? opts.interval ?? '5m',
            indicators: paneChart.indicators ?? [],
          }));
        }
      }
      for (const old of cells) {
        if (!next.includes(old)) {
          old.widget.destroy();
          old.element.remove();
        }
      }
      cells = next;
      currentPreset = preset;
      activeIdx = Math.min(activeIdx, Math.max(0, cells.length - 1));
    };

    rebuildCells(currentPreset);

    const grid = {
      isDestroyed: false,
      cells: () => [...cells],
      active: () => cells[activeIdx] ?? null,
      setActive(id) {
        const idx = cells.findIndex(c => c.id === id);
        if (idx >= 0) {
          activeIdx = idx;
          emit('active', cells[activeIdx]);
        }
      },
      layout: () => ({ preset: currentPreset, rows: CHART_GRID_LAYOUTS[currentPreset]?.rows ?? 1, cols: CHART_GRID_LAYOUTS[currentPreset]?.cols ?? 1 }),
      setPreset(preset) {
        rebuildCells(preset);
        emit('layout', grid.layout());
      },
      setLayout(preset) {
        rebuildCells(preset);
        emit('layout', grid.layout());
      },
      timeLink: () => timeLink,
      setTimeLink(next) { timeLink = Boolean(next); },
      getWorkspace: () => {
        const spec = CHART_GRID_LAYOUTS[currentPreset] ?? CHART_GRID_LAYOUTS['1x1'];
        return {
          layout: {
            rows: spec.rows,
            columns: spec.columns,
            preset: currentPreset,
            rowWeights: Array.from({ length: spec.rows }, () => 1),
            columnWeights: Array.from({ length: spec.columns }, () => 1),
            slots: cells.map((c, idx) => ({
              paneId: c.id,
              row: spec.slots?.[idx]?.row ?? 0,
              column: spec.slots?.[idx]?.column ?? idx,
              rowSpan: spec.slots?.[idx]?.rowSpan ?? 1,
              columnSpan: spec.slots?.[idx]?.columnSpan ?? 1,
            })),
          },
          panes: cells.map(c => ({
            id: c.id,
            symbol: c.widget.symbol(),
            exchange: c.widget.exchange(),
            interval: c.widget.interval(),
            chartType: 'candlestick',
            chart: { version: 2, timezone: 'Asia/Seoul', ...c.widget.getState(), version: 2 },
          })),
          activePaneId: cells[activeIdx]?.id ?? cells[0]?.id ?? 'cell-1',
          timeLink,
        };
      },
      applyWorkspace(docPayload) {
        const preset = docPayload?.layout?.preset ?? '1x1';
        const panes = Array.isArray(docPayload?.panes) ? docPayload.panes : null;
        rebuildCells(preset, panes);
        if (typeof docPayload?.timeLink === 'boolean') timeLink = docPayload.timeLink;
        if (docPayload?.activePaneId) {
          const idx = cells.findIndex(c => c.id === docPayload.activePaneId);
          if (idx >= 0) activeIdx = idx;
        }
        return { applied: true, preset };
      },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(fn);
        return () => listeners.get(event)?.delete(fn);
      },
      destroy() {
        if (grid.isDestroyed) return;
        grid.isDestroyed = true;
        for (const c of cells) c.widget.destroy();
        cells = [];
      },
    };
    latestGrid = grid;
    return grid;
  }

  return { createGrid, getGrid: () => latestGrid };
}

function createFakeClient() {
  return {
    getCandles: async () => ({ bars: [] }),
    getFootprint: async () => ({ bars: [] }),
    getHeatmapHistory: async () => ({ columns: [] }),
    subscribeTrades: () => ({ close() {} }),
    subscribeDepth: () => ({ close() {} }),
    subscribeFootprint: () => ({ close() {} }),
    subscribeHeatmap: () => ({ close() {} }),
  };
}

test('V12: indicator add/remove in split view triggers debounced autoSave while preserving panelState', async () => {
  const { container } = createFakeDom();
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  const { createGrid } = createFakeGridFactory();

  const ws = createChartWorkspace({
    container,
    client: createFakeClient(),
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid,
  });
  await ws.ready;

  const panelState = { rightOpen: true, rightTab: 'watchlist', bottomOpen: false };
  ws.setPreset('1x2');
  await ws.autoSave(panelState);

  const cell0 = ws.cells()[0];
  cell0.widget.chart.addIndicator({ id: 'sma-1', name: 'SMA', period: 9 });

  // Wait for debounced autoSave (80ms)
  await new Promise(resolve => setTimeout(resolve, 150));

  const metaAfterAdd = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(metaAfterAdd.lastAutosave.grid.panes[0].chart.indicators.length, 1);
  assert.equal(metaAfterAdd.lastAutosave.grid.panes[0].chart.indicators[0].id, 'sma-1');
  assert.deepEqual(metaAfterAdd.lastAutosave.panelState, panelState);

  // Removing indicator also triggers debounced autoSave
  cell0.widget.chart.removeIndicator('sma-1');
  await new Promise(resolve => setTimeout(resolve, 150));

  const metaAfterRemove = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  assert.equal(metaAfterRemove.lastAutosave.grid.panes[0].chart.indicators.length, 0);
  assert.deepEqual(metaAfterRemove.lastAutosave.panelState, panelState);

  ws.destroy();
});

test('V12: restoreLast does not misattribute detached autosave (activeWorkspaceId: null) to fallback meta.activeId', async () => {
  const { container } = createFakeDom();
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  const factory1 = createFakeGridFactory();

  const ws1 = createChartWorkspace({
    container,
    client: createFakeClient(),
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: factory1.createGrid,
  });
  await ws1.ready;

  ws1.setPreset('1x2');
  const wsA = await ws1.saveWorkspace('분할 A', { rightOpen: true });

  ws1.setPreset('2x2');
  const wsB = await ws1.saveWorkspace('분할 B', { bottomOpen: true });

  // Delete active wsB without clearing lastAutosave: lastAutosave still holds 2x2 with activeWorkspaceId: null
  const del = await ws1.deleteWorkspace(wsB.id);
  assert.equal(del.activeId, wsA.id);
  ws1.destroy();

  const factory2 = createFakeGridFactory();
  const ws2 = createChartWorkspace({
    container: createFakeDom().container,
    client: createFakeClient(),
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid: factory2.createGrid,
  });
  await ws2.ready;

  const restored = await ws2.restoreLast();
  assert.equal(restored.restored, true);
  assert.equal(restored.source, 'autosave');
  // Must remain null (detached from deleted wsB), NOT falsely claim wsA.id while displaying 2x2!
  assert.equal(restored.id, null);
  assert.equal(ws2.getLayout().preset, '2x2');

  ws2.destroy();
});

test('V12: loading a workspace without cellStates resets active Footprint/TPO/Heatmap on reused cells', async () => {
  const { container } = createFakeDom();
  const syncStorage = createMemorySyncStorage();
  const wsStorage = createMemoryWorkspaceStorage();
  const { createGrid } = createFakeGridFactory({ reuseExistingCells: true });
  let lastActive = null;

  const ws = createChartWorkspace({
    container,
    client: createFakeClient(),
    storage: syncStorage,
    workspaceStorage: wsStorage,
    createGrid,
    onActiveChange: (payload) => { lastActive = payload; },
  });
  await ws.ready;

  ws.setPreset('1x2');
  const plainWs = await ws.saveWorkspace('일반 작업공간');

  // Simulate an imported/legacy workspace with no cellStates entry in meta
  const metaBefore = JSON.parse(syncStorage.getItem('market-desk-workspaces-meta-v1'));
  delete metaBefore.cellStates[plainWs.id];
  syncStorage.setItem('market-desk-workspaces-meta-v1', JSON.stringify(metaBefore));

  // Turn ON overlays on Cell 0
  ws.toggleFootprint(true);
  ws.toggleTpo(true);
  ws.toggleHeatmapOverlay(true);
  assert.equal(lastActive?.activeFootprint, true);
  assert.equal(lastActive?.activeTpo, true);
  assert.equal(lastActive?.activeHeatmap, true);

  // Load the plain workspace (reusing cell-1 widget) -> all overlays must cleanly reset to OFF
  const loaded = await ws.loadWorkspace(plainWs.id);
  assert.equal(loaded.applied, true);
  assert.equal(lastActive?.activeFootprint, false);
  assert.equal(lastActive?.activeTpo, false);
  assert.equal(lastActive?.activeHeatmap, false);

  ws.destroy();
});

test('V12: openHeatmapSettingsDialog.setSettings with { emit: false } syncs UI without invoking onChange or persisting', () => {
  const { doc } = createFakeDom();
  const storage = createMemorySyncStorage();
  let changeCalls = 0;

  const dlg = openHeatmapSettingsDialog({
    doc,
    storage,
    settings: { rangePct: 20, showBubbles: true },
    onChange: () => { changeCalls += 1; },
  });

  assert.ok(dlg);
  assert.equal(dlg.isOpen(), true);
  assert.equal(changeCalls, 0);

  // Sync to another cell's settings with emit: false
  dlg.setSettings({ rangePct: 8, showBubbles: false }, { emit: false });
  assert.equal(changeCalls, 0);
  assert.equal(dlg.getSettings().rangePct, 8);
  assert.equal(dlg.getSettings().showBubbles, false);
  assert.equal(storage.getItem('marketdesk.heatmap.settings.v1'), null);

  // Normal setSettings (default emit: true) still invokes onChange
  dlg.setSettings({ rangePct: 15, showBubbles: true });
  assert.equal(changeCalls, 1);
  assert.equal(dlg.getSettings().rangePct, 15);
  assert.equal(dlg.getSettings().showBubbles, true);
  assert.notEqual(storage.getItem('marketdesk.heatmap.settings.v1'), null);

  dlg.close();
});

test('V12: main.js wires active-workspace delete fallback load, heatmap dialog sync, and pagehide autoSave', async () => {
  const src = await fs.readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(src, /const deleted = await workspace\.deleteWorkspace\(id\);/);
  assert.match(src, /if \(deleted\?\.activeId\)\s*\{\s*const loaded = await workspace\.loadWorkspace\(deleted\.activeId\);/s);
  assert.match(src, /heatmapSettingsDialog\.setSettings\?\.\([\s\S]*?\{\s*emit:\s*false\s*\}/);
  assert.match(src, /window\.addEventListener\('pagehide'/);
});
