import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartWorkspace } from '../src/chart-workspace.js';

const INTERACTION_METHODS = [
  'setAutoScale',
  'setLog',
  'setPercent',
  'invert',
  'resetScales',
  'scrollToLatest',
  'zoomTime',
  'zoomPrice',
  'panBars',
  'panPrice',
  'getScaleState',
  'destroy',
];

function createMockElement(tagName = 'div', ownerDoc = null) {
  const listeners = new Map();
  const children = [];
  const attributes = new Map();
  const classSet = new Set();

  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument: ownerDoc,
    parentNode: null,
    children,
    style: {},
    dataset: {},
    clientWidth: 800,
    clientHeight: 500,
    className: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    id: '',
    classList: {
      add(...names) {
        for (const n of names) classSet.add(n);
      },
      remove(...names) {
        for (const n of names) classSet.delete(n);
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classSet.has(name)) {
            classSet.delete(name);
            return false;
          }
          classSet.add(name);
          return true;
        }
        if (force) {
          classSet.add(name);
          return true;
        }
        classSet.delete(name);
        return false;
      },
      contains(name) {
        return classSet.has(name);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      if (ownerDoc && !child.ownerDocument) {
        child.ownerDocument = ownerDoc;
      }
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
        el.parentNode.removeChild(el);
      }
    },
    contains(target) {
      if (target === el) return true;
      return children.some(
        child => child === target || (typeof child.contains === 'function' && child.contains(target)),
      );
    },
    querySelector(selector) {
      const cls = selector?.startsWith('.') ? selector.slice(1) : null;
      for (const child of children) {
        if (cls && (child.className.split(/\s+/).includes(cls) || child.classList.contains(cls))) {
          return child;
        }
        const nested = child.querySelector?.(selector);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 800, bottom: 500, width: 800, height: 500 };
    },
    addEventListener(type, listener, options) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add({ listener, options });
    },
    removeEventListener(type, listener) {
      const set = listeners.get(type);
      if (!set) return;
      for (const entry of [...set]) {
        if (entry.listener === listener) {
          set.delete(entry);
        }
      }
      if (set.size === 0) {
        listeners.delete(type);
      }
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const entry of [...set]) {
        entry.listener.call(el, event);
      }
      return true;
    },
    getListenerCount(type) {
      if (type) {
        return listeners.get(type)?.size ?? 0;
      }
      let total = 0;
      for (const set of listeners.values()) {
        total += set.size;
      }
      return total;
    },
  };

  return el;
}

function withMockDocument(fn) {
  const prevDocument = globalThis.document;
  const createdElements = [];
  const mockDoc = {
    head: null,
    body: null,
    createElement(tag) {
      const el = createMockElement(tag, mockDoc);
      createdElements.push(el);
      return el;
    },
    getElementById(id) {
      return createdElements.find(el => el.id === id) ?? null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  mockDoc.head = createMockElement('head', mockDoc);
  mockDoc.body = createMockElement('body', mockDoc);

  if (!globalThis.document) {
    globalThis.document = mockDoc;
  }
  try {
    return fn({ doc: globalThis.document, createdElements });
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
}

function createMockStorage() {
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

function createMockCell({
  id = 'cell-1',
  symbol = 'BTCUSDT',
  exchange = 'crypto',
  interval = '5m',
  barCount = 60,
  lastPrice = 100,
  doc = globalThis.document,
} = {}) {
  let currentSymbol = symbol;
  let currentExchange = exchange;
  let currentInterval = interval;
  let currentTimezone = 'Asia/Seoul';

  const bars = Array.from({ length: barCount }, (_, i) => {
    const close = lastPrice - (barCount - 1 - i) * 0.25;
    return {
      time: 1700000000 + i * 300,
      open: close - 0.5,
      high: close + 1.2,
      low: close - 1.2,
      close,
      volume: 100 + i,
    };
  });

  let priceRange = { min: lastPrice - 15, max: lastPrice + 5 };
  const scaleOptions = {
    autoScale: true,
    mode: 'linear',
    invertScale: false,
    minMove: 0,
    marginBottom: 0.1,
  };

  const priceScale = {
    options: scaleOptions,
    setOptions(opts = {}) {
      Object.assign(scaleOptions, opts);
    },
    priceRange() {
      return { ...priceRange };
    },
    setPriceRange(next) {
      if (next && Number.isFinite(next.min) && Number.isFinite(next.max)) {
        priceRange = { min: next.min, max: next.max };
      }
    },
    setAutoScale(value) {
      scaleOptions.autoScale = Boolean(value);
    },
  };

  const logicalListeners = new Set();
  let visibleLogicalRange = { from: Math.max(0, barCount - 30), to: barCount - 1 };
  let visibleTimeRange = {
    from: bars[visibleLogicalRange.from].time,
    to: bars[visibleLogicalRange.to].time,
  };

  const timeScale = {
    rightOffset: 0,
    barSpacing: 8,
    setRightOffset(value) {
      timeScale.rightOffset = value;
    },
    setBarSpacing(value) {
      timeScale.barSpacing = value;
    },
    getVisibleLogicalRange() {
      return { ...visibleLogicalRange };
    },
    setVisibleLogicalRange(range) {
      if (!range) return;
      visibleLogicalRange = { from: range.from, to: range.to };
      const fromIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(range.from)));
      const toIdx = Math.max(0, Math.min(bars.length - 1, Math.ceil(range.to)));
      visibleTimeRange = { from: bars[fromIdx].time, to: bars[toIdx].time };
    },
    getVisibleRange() {
      return { ...visibleTimeRange };
    },
    subscribeVisibleLogicalRangeChange(fn) {
      logicalListeners.add(fn);
      return () => logicalListeners.delete(fn);
    },
    unsubscribeVisibleLogicalRangeChange(fn) {
      logicalListeners.delete(fn);
    },
  };

  const chartListeners = new Map();
  const widgetListeners = new Map();
  const addedPrimitives = [];
  const removedPrimitives = [];

  const chart = {
    isDestroyed: false,
    timeScale,
    on(event, fn) {
      let set = chartListeners.get(event);
      if (!set) {
        set = new Set();
        chartListeners.set(event, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    emit(event, payload) {
      for (const fn of chartListeners.get(event) ?? []) {
        fn(payload);
      }
    },
    timezone() {
      return currentTimezone;
    },
    setTimezone(tz) {
      currentTimezone = tz;
    },
    addPrimitive(primitive) {
      addedPrimitives.push(primitive);
    },
    removePrimitive(primitive) {
      removedPrimitives.push(primitive);
    },
    setVisibleLogicalRange(range) {
      timeScale.setVisibleLogicalRange(range);
    },
    plotRect() {
      return { left: 0, top: 0, width: 736, height: 460 };
    },
    primaryBars() {
      return bars;
    },
    invalidate() {},
  };

  const series = {
    getData() {
      return bars;
    },
    priceScale() {
      return priceScale;
    },
  };

  const widget = {
    isDestroyed: false,
    chart,
    series,
    symbol() {
      return currentSymbol;
    },
    exchange() {
      return currentExchange;
    },
    interval() {
      return currentInterval;
    },
    chartType() {
      return 'candlestick';
    },
    setSymbol(nextSymbol, nextExchange) {
      currentSymbol = nextSymbol;
      if (nextExchange) currentExchange = nextExchange;
    },
    setInterval(nextInterval) {
      currentInterval = nextInterval;
    },
    on(event, fn) {
      let set = widgetListeners.get(event);
      if (!set) {
        set = new Set();
        widgetListeners.set(event, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
  };

  const element = createMockElement('div', doc);

  return {
    cell: { id, element, widget },
    addedPrimitives,
    removedPrimitives,
    bars,
    priceScale,
    timeScale,
  };
}

function createMockGridFactory(initialCells) {
  let cells = [...initialCells];
  let activeId = cells[0]?.id ?? null;
  const listeners = new Map();

  const grid = {
    isDestroyed: false,
    ready: Promise.resolve(),
    cells() {
      return [...cells];
    },
    active() {
      return cells.find(c => c.id === activeId) ?? cells[0] ?? null;
    },
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return () => set.delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) {
        fn(payload);
      }
    },
    setCells(nextCells, nextActiveId = nextCells[0]?.id ?? null) {
      cells = [...nextCells];
      activeId = nextActiveId;
    },
    layout() {
      return { rows: 1, columns: cells.length || 1, preset: '1x1', rowWeights: [1], columnWeights: [1] };
    },
    linkOptions() {
      return { viewport: false, crosshair: false, symbol: false, interval: false };
    },
    setPreset() {},
    setLinks() {},
    getWorkspace() {
      return { kind: 'workspace', version: 1, layout: { rows: 1, columns: 1, preset: '1x1' }, panes: [] };
    },
    applyWorkspace() {
      return { applied: true };
    },
    destroy() {
      grid.isDestroyed = true;
    },
  };

  return {
    grid,
    createGrid: () => grid,
  };
}

test('toggleFootprint(true) passes R5 readability options to Footprint primitive', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const mockCell = createMockCell({ doc });
    const { createGrid } = createMockGridFactory([mockCell.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;
      const enabled = workspace.toggleFootprint(true);
      assert.equal(enabled, true);
      assert.equal(mockCell.addedPrimitives.length, 1);

      const primitive = mockCell.addedPrimitives[0];
      const opts = typeof primitive.options === 'function' ? primitive.options() : primitive.options;
      assert.equal(opts.minTextHeight, 14);
      assert.equal(opts.textFade, 4);
      assert.equal(opts.font, 10);
      assert.equal(opts.compactNumbers, true);
    } finally {
      workspace.destroy();
    }
  });
});

test('getActiveInteractions() returns all 12 methods and cleans up on destroy() and cleanupCell', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const cell1 = createMockCell({ id: 'cell-1', doc });
    const cell2 = createMockCell({ id: 'cell-2', symbol: 'ETHUSDT', doc });
    const { grid, createGrid } = createMockGridFactory([cell1.cell, cell2.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;

      const interactions = workspace.getActiveInteractions();
      assert.ok(interactions && typeof interactions === 'object');
      for (const method of INTERACTION_METHODS) {
        assert.equal(typeof interactions[method], 'function', `Missing interactions.${method}`);
      }
      const scaleState = interactions.getScaleState();
      assert.strictEqual(scaleState.auto, true);
      assert.strictEqual(scaleState.log, false);
      assert.strictEqual(scaleState.percent, false);
      assert.strictEqual(scaleState.invert, false);

      // Remove cell1 via layout change -> cleanupCell should tear down cell1's interactions
      grid.setCells([cell2.cell], 'cell-2');
      grid.emit('layout');

      assert.equal(cell1.cell.element.getListenerCount(), 0);
      assert.equal(cell1.cell.element.querySelector('.md-ci-overlay'), null);

      const nextInteractions = workspace.getActiveInteractions();
      assert.ok(nextInteractions && nextInteractions !== interactions);

      // destroy() cleans up remaining interactions
      workspace.destroy();
      assert.equal(cell2.cell.element.getListenerCount(), 0);
      assert.equal(cell2.cell.element.querySelector('.md-ci-overlay'), null);
      assert.equal(workspace.getActiveInteractions(), null);
    } finally {
      workspace.destroy();
    }
  });
});

test('getDebugState() exposes scale, priceRange, lastPrice, candlesInView, visibleTimeRange', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const mockCell = createMockCell({ barCount: 50, lastPrice: 123.5, doc });
    const { createGrid } = createMockGridFactory([mockCell.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;
      const debug = workspace.getDebugState();

      assert.ok(debug && typeof debug === 'object');
      assert.deepEqual(debug.scale, {
        auto: true,
        log: false,
        percent: false,
        invert: false,
      });
      assert.ok(debug.priceRange && typeof debug.priceRange === 'object');
      assert.equal(Number.isFinite(debug.priceRange.min), true);
      assert.equal(Number.isFinite(debug.priceRange.max), true);
      assert.equal(debug.lastPrice, 123.5);
      assert.equal(typeof debug.candlesInView, 'number');
      assert.ok(debug.candlesInView > 0);
      assert.ok(debug.visibleTimeRange && typeof debug.visibleTimeRange === 'object');
      assert.equal(Number.isFinite(debug.visibleTimeRange.from), true);
      assert.equal(Number.isFinite(debug.visibleTimeRange.to), true);
    } finally {
      workspace.destroy();
    }
  });
});

test('toggleFootprint(false) removes the footprint primitive and restores marginBottom', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const mockCell = createMockCell({ doc });
    const { createGrid } = createMockGridFactory([mockCell.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;
      assert.equal(mockCell.priceScale.options.marginBottom, 0.1);

      assert.equal(workspace.toggleFootprint(true), true);
      assert.equal(mockCell.addedPrimitives.length, 1);
      assert.equal(mockCell.priceScale.options.marginBottom, 0.28);

      const disabled = workspace.toggleFootprint(false);
      assert.equal(disabled, false);
      assert.equal(mockCell.removedPrimitives.length, 1);
      assert.equal(mockCell.removedPrimitives[0], mockCell.addedPrimitives[0]);
      assert.equal(mockCell.priceScale.options.marginBottom, 0.1);
      assert.equal(workspace.getDebugState().toggles.footprint, false);
    } finally {
      workspace.destroy();
    }
  });
});

test('setFootprintOptions({ style: "heatmap", rows: 2 }) preserves R5 readability options', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const mockCell = createMockCell({ doc });
    const { createGrid } = createMockGridFactory([mockCell.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;
      assert.equal(workspace.toggleFootprint(true), true);

      const updated = workspace.setFootprintOptions({ style: 'heatmap', rows: 2 });
      assert.deepEqual(updated, { style: 'heatmap', rows: 2 });

      const primitive = mockCell.addedPrimitives[0];
      const opts = typeof primitive.options === 'function' ? primitive.options() : primitive.options;
      assert.equal(opts.cellStyle, 'heatmap');
      assert.equal(opts.displayMode, 'bidask');
      assert.equal(opts.minTextHeight, 14);
      assert.equal(opts.textFade, 4);
      assert.equal(opts.font, 10);
      assert.equal(opts.compactNumbers, true);
    } finally {
      workspace.destroy();
    }
  });
});

test('zoomPrice and panPrice via getActiveInteractions() update getDebugState().scale (auto: false)', async () => {
  await withMockDocument(async ({ doc }) => {
    const container = createMockElement('div', doc);
    const storage = createMockStorage();
    const mockCell = createMockCell({ barCount: 50, lastPrice: 100, doc });
    const { createGrid } = createMockGridFactory([mockCell.cell]);

    const workspace = createChartWorkspace({
      container,
      storage,
      createGrid,
    });

    try {
      await workspace.ready;
      const before = workspace.getDebugState();
      assert.equal(before.scale.auto, true);
      const beforeSpan = before.priceRange.max - before.priceRange.min;

      const interactions = workspace.getActiveInteractions();
      assert.ok(interactions);

      interactions.zoomPrice(1.5);
      const afterZoom = workspace.getDebugState();
      assert.equal(afterZoom.scale.auto, false);
      assert.ok(afterZoom.priceRange.max - afterZoom.priceRange.min < beforeSpan);

      interactions.panPrice(0.2);
      const afterPan = workspace.getDebugState();
      assert.equal(afterPan.scale.auto, false);
      assert.ok(afterPan.priceRange.min > afterZoom.priceRange.min);
      assert.ok(afterPan.priceRange.max > afterZoom.priceRange.max);
    } finally {
      workspace.destroy();
    }
  });
});
