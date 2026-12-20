import test from 'node:test';
import assert from 'node:assert/strict';
import { CHART_GRID_LAYOUTS } from 'openalgo-charts/widget';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
import { computeFootprint } from 'openalgo-charts/profile';

import {
  DEFAULT_FOOTPRINT_ESTIMATE_METHOD,
  ESTIMATE_REAL_RATIO_CLOSED,
  ESTIMATE_REAL_RATIO_OPEN,
  buildEstimateBar,
  classifySubBars,
  createFootprintEstimator,
  distributeOverRange,
  footprintBarVolume,
  selectEstimateBars,
} from '../src/footprint-estimate.js';
import { mergeEstimateStats } from '../src/footprint-estimate-table.js';
import {
  loadFootprintSettings,
  saveFootprintSettings,
} from '../src/footprint-settings.js';
import { TradingViewFootprint } from '../src/footprint-view.js';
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
    constructor() { this._set = new Set(); }
    _sync(str) { this._set = new Set(String(str || '').split(/\s+/).filter(Boolean)); }
    add(...tokens) { for (const t of tokens) if (t) this._set.add(t); }
    remove(...tokens) { for (const t of tokens) this._set.delete(t); }
    contains(token) { return this._set.has(token); }
    toString() { return [...this._set].join(' '); }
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
    get parentElement() { return this.parentNode; }
    get className() { return this.classList.toString(); }
    set className(val) { this.classList._sync(val); }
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
    hasAttribute(name) { return this.attributes.has(name); }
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
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      evt.target ??= this;
      for (const fn of [...(this.listeners.get(evt.type) ?? [])]) fn(evt);
      return true;
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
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
        if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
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
    createElement(tag) { return new FakeElement(tag, doc); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function flushMicrotasks(turns = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i++) p = p.then(() => new Promise((r) => setTimeout(r, 0)));
  return p;
}

function createWorkspaceHarness({ candles, klineRows, syncStorage }) {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const klineCalls = [];
  const addedPrimitives = [];
  let footprintCallbacks = null;
  let footprintClientResponse = null;

  const client = {
    async search() { return []; },
    async getBars() { return { bars: candles, source: 'stub', tick: 0.1, quality: { mode: 'realtime' } }; },
    async getPrints() { return { prints: [] }; },
    async getFootprint() {
      return footprintClientResponse ?? { bars: [] };
    },
    async footprintKlines(params) {
      klineCalls.push(params);
      const rows = klineRows.filter((r) => r[0] >= params.from && r[0] < params.to);
      return {
        supported: true,
        step: params.step ?? 60,
        from: params.from,
        to: params.to,
        rows,
      };
    },
    subscribeTrades() { return { close() {} }; },
    subscribeDepth() { return { close() {} }; },
    subscribeFootprint(_params, callbacks) {
      footprintCallbacks = callbacks;
      return { close() {} };
    },
  };

  function createGrid(el, opts = {}) {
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
      for (const fn of [...(gridListeners.get(type) ?? [])]) fn(payload);
    }

    function createCell(id, paneSpec = {}) {
      const element = doc.createElement('div');
      element.className = 'oac-grid__cell';
      element.dataset.cellId = id;
      el.appendChild(element);
      const feed = typeof opts.feed === 'function' ? opts.feed({ id }) : null;
      const widgetListeners = new Map();
      const chartListeners = new Map();
      let symbol = paneSpec.symbol ?? opts.symbol ?? 'BTCUSDT';
      let exchange = paneSpec.exchange ?? opts.exchange ?? 'crypto';
      let interval = paneSpec.interval ?? opts.interval ?? '1m';
      let chartType = paneSpec.chartType ?? 'candles';
      let tz = paneSpec.chart?.timezone ?? opts.timezone ?? 'Asia/Seoul';
      let minMove = 0.1;

      const emit = (map, type, payload) => {
        for (const fn of [...(map.get(type) ?? [])]) fn(payload);
      };

      const feedSub = feed?.subscribeBars?.({ exchange, symbol, interval }, () => {});

      const widget = {
        id,
        container: element,
        isDestroyed: false,
        _feed: feed,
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
        setChartType(nextType) { chartType = nextType; },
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
          addPrimitive(p) { addedPrimitives.push(p); },
          removePrimitive() {},
          setVisibleLogicalRange() {},
          timeScale: () => ({
            barSpacing: 90,
            visibleRange: () => ({ from: 0, to: Math.max(0, candles.length - 1) }),
            visibleLogicalRange: () => ({ from: 0, to: Math.max(0, candles.length - 1) }),
            setBarSpacing() {},
            subscribeVisibleLogicalRangeChange: () => () => {},
          }),
        },
        series: {
          getData: () => candles,
          priceScale: () => ({
            options: { minMove },
            visibleRange: () => ({ min: 89900, max: 90200 }),
            setOptions(next) { if (next.minMove !== undefined) minMove = next.minMove; },
          }),
        },
        destroy() {
          if (widget.isDestroyed) return;
          feedSub?.();
          widget.isDestroyed = true;
          widget.chart.isDestroyed = true;
          emit(chartListeners, 'destroy');
        },
      };
      return { id, element, widget, row: 0, column: 0, rowSpan: 1, columnSpan: 1, linkGroup: null };
    }

    function applyLayoutPreset(nextPreset) {
      const spec = CHART_GRID_LAYOUTS[nextPreset];
      preset = nextPreset;
      rowWeights = [...spec.rowWeights];
      columnWeights = [...spec.columnWeights];
      while (cells.length > spec.slots.length) {
        const removed = cells.pop();
        removed.widget.destroy();
        removed.element.remove();
      }
      while (cells.length < spec.slots.length) cells.push(createCell(`cell-${++seq}`));
      for (let i = 0; i < cells.length; i++) Object.assign(cells[i], spec.slots[i]);
      if (!cells.some((c) => c.id === activeId)) activeId = cells[0]?.id ?? null;
    }

    applyLayoutPreset(preset);

    const gridApi = {
      get isDestroyed() { return gridDestroyed; },
      cells: () => cells,
      active: () => cells.find((c) => c.id === activeId) ?? cells[0] ?? null,
      activeId: () => activeId,
      preset: () => preset,
      setPreset(next) { applyLayoutPreset(next); emitGrid('layout', { preset }); },
      links: () => ({ ...links }),
      setLinks(next) { links = { ...links, ...next }; },
      weights: () => ({ rows: [...rowWeights], columns: [...columnWeights] }),
      setWeights(next) {
        if (Array.isArray(next?.rows)) rowWeights = [...next.rows];
        if (Array.isArray(next?.columns)) columnWeights = [...next.columns];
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
            slots: cells.map((c, idx) => ({
              paneId: c.id,
              row: spec.slots[idx]?.row ?? 0,
              column: spec.slots[idx]?.column ?? idx,
              rowSpan: spec.slots[idx]?.rowSpan ?? 1,
              columnSpan: spec.slots[idx]?.columnSpan ?? 1,
            })),
          },
          panes: cells.map((c) => ({
            id: c.id,
            symbol: c.widget.symbol(),
            exchange: c.widget.exchange(),
            interval: c.widget.interval(),
            chartType: c.widget.chartType(),
            chart: { version: 2, timezone: 'Asia/Seoul', indicators: [], drawings: [] },
          })),
          activePaneId: activeId || cells[0]?.id || 'cell-1',
          sync: { ...links },
        };
      },
      applyWorkspace(snapshot) {
        if (snapshot?.preset && CHART_GRID_LAYOUTS[snapshot.preset]) {
          applyLayoutPreset(snapshot.preset);
        }
        if (Array.isArray(snapshot?.panes)) {
          snapshot.panes.forEach((p, idx) => {
            const c = cells[idx];
            if (!c) return;
            if (p.symbol) c.widget.setSymbol(p.symbol, p.exchange);
            if (p.interval) c.widget.setInterval(p.interval);
          });
        }
      },
      destroy() {
        gridDestroyed = true;
        for (const c of cells) c.widget.destroy();
      },
    };
    return gridApi;
  }

  const workspaceStorage = createMemoryWorkspaceStorage();
  const workspace = createChartWorkspace({
    container,
    client,
    storage: syncStorage,
    workspaceStorage,
    createGrid,
    initial: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
  });

  return {
    doc,
    container,
    workspace,
    klineCalls,
    addedPrimitives,
    getFootprintPrimitive: () => addedPrimitives.find((p) => typeof p?.getEstimateState === 'function') ?? null,
    pushRealFootprint(bars) {
      footprintClientResponse = { bars };
      footprintCallbacks?.onFootprint?.({ bars });
    },
  };
}

test('W06-1: estimated bar volume and cell sums strictly equal original candle volume across taker, tick, edge ranges, and live extension', async () => {
  const subRows = [
    [1700000100, 90000, 90050, 89980, 90040, 120.5, 72.3],
    [1700000160, 90040, 90060, 90010, 90020, 80.25, 0],
    [1700000220, 90020, 90020, 90020, 90020, 50.0, 50.0],
    [1700000280, 90020, 90040, 90000, 90030, 0, 0],
    [1700000340, 90030, 90070, 90020, 90065, 49.25, 99.0],
  ];
  const expectedTotalVol = subRows.reduce((s, r) => s + r[5], 0);
  const sides = classifySubBars(subRows, 60);

  for (const method of ['taker', 'tick']) {
    const bar = buildEstimateBar(1700000100, subRows, sides, 10, { method });
    assert.ok(bar);
    assert.ok(Math.abs(bar.volume - expectedTotalVol) < 1e-9, `${method}: bar.volume must match original candle volume`);
    assert.ok(Math.abs((bar.buyVolume + bar.sellVolume) - expectedTotalVol) < 1e-9, `${method}: buy+sell must equal volume`);
    assert.ok(Math.abs(bar.delta - (bar.buyVolume - bar.sellVolume)) < 1e-9, `${method}: delta must equal buy-sell`);

    const cellAsk = bar.cells.reduce((s, c) => s + c.askVol, 0);
    const cellBid = bar.cells.reduce((s, c) => s + c.bidVol, 0);
    assert.ok(Math.abs(cellAsk - bar.buyVolume) < 1e-9, `${method}: cell ask sum must equal buyVolume`);
    assert.ok(Math.abs(cellBid - bar.sellVolume) < 1e-9, `${method}: cell bid sum must equal sellVolume`);
    assert.ok(Math.abs(footprintBarVolume(bar) - expectedTotalVol) < 1e-9, `${method}: total cell volume must equal candle volume`);
  }

  for (const [low, high, qty, rowSize] of [
    [100, 100, 12.34, 1],
    [100.1, 100.2, 7.5, 1],
    [100.49, 100.51, 9.0, 1],
    [100, 5000, 42.5, 1],
  ]) {
    const parts = distributeOverRange(low, high, qty, rowSize);
    const sum = parts.reduce((s, [, q]) => s + q, 0);
    assert.ok(Math.abs(sum - qty) < 1e-9, `distributeOverRange(${low}, ${high}, ${qty}, ${rowSize}) sum=${sum}`);
  }

  const gapRows = [
    [1000, 100, 101, 99, 101, 10],
    [1180, 101, 101, 101, 101, 6],
  ];
  assert.deepEqual(classifySubBars(gapRows, 60), ['buy', 'split']);
  const gapBar = buildEstimateBar(1180, [gapRows[1]], ['split'], 1, { method: 'tick' });
  assert.equal(gapBar.volume, 6);
  assert.equal(gapBar.buyVolume, 3);
  assert.equal(gapBar.sellVolume, 3);
  assert.equal(gapBar.delta, 0);

  const estimator = createFootprintEstimator({
    nowSec: () => 1700000190,
    fetchKlines: async ({ from, to, step }) => ({
      supported: true,
      step,
      from,
      to,
      rows: [[1700000160, 90000, 90030, 89990, 90020, 50, 30]],
    }),
  });
  const liveCandles = [{ time: 1700000160, open: 90000, high: 90045, low: 89990, close: 90040, volume: 85 }];
  await estimator.ensure({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: liveCandles });
  const [liveEst] = estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: liveCandles, rowSize: 10 });
  assert.equal(liveEst.volume, 85);
  assert.ok(Math.abs(footprintBarVolume(liveEst) - 85) < 1e-9);
  assert.ok(Math.abs((liveEst.buyVolume + liveEst.sellVolume) - 85) < 1e-9);
  estimator.destroy();
});

test('W06-2: estimate bars never leak into real-trade stats, CVD (including session reset), signals, or zone alerts', () => {
  const real1 = computeFootprint(1700000040, [
    { price: 90000, qty: 10, side: 'ask' },
    { price: 90010, qty: 4, side: 'bid' },
  ], 10, 1);
  const real2 = computeFootprint(1700000220, [
    { price: 90010, qty: 2, side: 'ask' },
    { price: 90020, qty: 8, side: 'bid' },
  ], 10, 1);

  const estRows = [
    [1700000100, 90000, 90050, 89990, 90045, 500, 480],
    [1700000160, 90045, 90080, 90030, 90075, 600, 590],
  ];
  const estSides = classifySubBars(estRows, 60);
  const estBars = [
    { ...buildEstimateBar(1700000100, [estRows[0]], [estSides[0]], 10, { method: 'taker' }), final: true },
    { ...buildEstimateBar(1700000160, [estRows[1]], [estSides[1]], 10, { method: 'taker' }), final: true },
  ];

  const fp = new TradingViewFootprint({
    tableRows: ['volume', 'delta', 'cvd'],
    showZones: true,
    stackedImbalances: 1,
    cvdReset: 'session',
  });
  let zoneAlerts = 0;
  fp.onZoneAlert(() => { zoneAlerts += 1; });

  fp.setBars([real1, real2]);
  const statsBefore = JSON.parse(JSON.stringify(fp.stats()));
  const signalsBefore = JSON.parse(JSON.stringify(fp.signals()));

  fp.setEstimateState({ bars: estBars, footerHeight: 48 });

  const ctx = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return (v) => ({ width: String(v).length * 5 });
      return () => {};
    },
    set(target, key, val) { target[key] = val; return true; },
  });
  const times = [1700000040, 1700000100, 1700000160, 1700000220];
  const rc = {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 400,
    theme: { background: '#131722', axisText: '#cbd5e1', upColor: '#26a69a', downColor: '#ef5350' },
    dataLayer: { timeToIndex: (t) => { const i = times.indexOf(t); return i < 0 ? undefined : i; } },
    timeScale: { barSpacing: 100, visibleRange: () => ({ from: 0, to: 3 }), indexToX: (i) => 120 + i * 140 },
    priceScale: { priceToY: (p) => 200 - (p - 90000) * 1.2 },
  };
  fp.draw(ctx, rc);

  assert.deepEqual(fp.stats(), statsBefore);
  assert.deepEqual(fp.signals(), signalsBefore);
  assert.equal(zoneAlerts, 0);

  const realStatsCopy = statsBefore.map((s) => ({ ...s }));
  const merged = mergeEstimateStats(realStatsCopy, estBars, { cvdReset: 'session', timezone: 'UTC' });
  assert.equal(merged.estimated.length, 2);
  assert.deepEqual(realStatsCopy, statsBefore, 'mergeEstimateStats must not mutate realStats');
});

test('W06-3: estimate method and showEstimate settings apply immediately in chart-workspace and persist across reload & workspace restore', async () => {
  const base = Math.floor(Date.now() / 1000 / 60) * 60 - 600;
  const candles = [
    { time: base, open: 90000, high: 90050, low: 89980, close: 90040, volume: 100 },
    { time: base + 60, open: 90040, high: 90060, low: 89990, close: 90000, volume: 200 },
  ];
  const klineRows = [
    [base, 90000, 90050, 89980, 90040, 100, 62],
    [base + 60, 90040, 90060, 89990, 90000, 200, 86],
  ];
  const syncStorage = createFakeStorage();

  const h1 = createWorkspaceHarness({ candles, klineRows, syncStorage });
  h1.workspace.toggleFootprint(true);
  await flushMicrotasks();

  const fp1 = h1.getFootprintPrimitive();
  assert.ok(fp1, 'footprint primitive must be attached');
  assert.equal(h1.klineCalls.length, 1);

  let estBars = fp1.getEstimateState().bars;
  assert.equal(estBars.length, 2);
  assert.equal(estBars[0].estimateMethod, DEFAULT_FOOTPRINT_ESTIMATE_METHOD);
  assert.equal(estBars[0].delta, 24);
  assert.equal(estBars[1].delta, -28);

  const ctrl = h1.workspace.openFootprintSettings();
  const select = ctrl.element.querySelector('select[name="estimateMethod"]');
  assert.ok(select);
  assert.equal(select.value, 'taker');
  select.value = 'tick';
  select.dispatchEvent({ type: 'change', target: select });
  await flushMicrotasks();

  assert.equal(h1.klineCalls.length, 1, 'switching taker -> tick must reuse cached klines');
  estBars = fp1.getEstimateState().bars;
  assert.equal(estBars.length, 2);
  assert.equal(estBars[0].estimateMethod, 'tick');
  assert.equal(estBars[0].delta, 100);
  assert.equal(estBars[1].delta, -200);
  assert.equal(loadFootprintSettings(syncStorage).estimateMethod, 'tick');

  const checkbox = ctrl.element.querySelector('input[name="showEstimate"]');
  assert.ok(checkbox);
  checkbox.checked = false;
  checkbox.dispatchEvent({ type: 'change', target: checkbox });
  await flushMicrotasks();
  assert.equal(fp1.getEstimateState().bars.length, 0);
  assert.equal(loadFootprintSettings(syncStorage).showEstimate, false);

  checkbox.checked = true;
  checkbox.dispatchEvent({ type: 'change', target: checkbox });
  await flushMicrotasks();
  estBars = fp1.getEstimateState().bars;
  assert.equal(estBars.length, 2);
  assert.equal(estBars[0].estimateMethod, 'tick');
  assert.equal(estBars[0].delta, 100);

  await h1.workspace.saveWorkspace('w06-test');
  h1.workspace.destroy();

  const h2 = createWorkspaceHarness({ candles, klineRows, syncStorage });
  h2.workspace.toggleFootprint(true);
  await flushMicrotasks();
  const fp2 = h2.getFootprintPrimitive();
  const reloadedEst = fp2.getEstimateState().bars;
  assert.equal(reloadedEst.length, 2);
  assert.equal(reloadedEst[0].estimateMethod, 'tick', 'persisted tick method must survive reload');
  assert.equal(reloadedEst[0].delta, 100);
  assert.equal(reloadedEst[1].delta, -200);

  h2.workspace.setFootprintOptions({ estimateMethod: 'taker' });
  await flushMicrotasks();
  assert.equal(fp2.getEstimateState().bars[0].estimateMethod, 'taker');
  assert.equal(fp2.getEstimateState().bars[0].delta, 24);
  assert.equal(loadFootprintSettings(syncStorage).estimateMethod, undefined);

  saveFootprintSettings({ showEstimate: false }, syncStorage);
  h2.workspace.destroy();

  const h3 = createWorkspaceHarness({ candles, klineRows, syncStorage });
  h3.workspace.toggleFootprint(true);
  await flushMicrotasks();
  assert.equal(h3.klineCalls.length, 0, 'showEstimate=false must not request footprintKlines after reload');
  assert.equal(h3.getFootprintPrimitive().getEstimateState().bars.length, 0);
  h3.workspace.destroy();
});

test('W06-4: arriving real trades replace estimates cleanly at closed/open thresholds and never double-count partial bars', async () => {
  const closedEst = { time: 1000, volume: 100, final: true, cells: [{ price: 100, bidVol: 40, askVol: 60 }] };
  const openEst = { time: 1060, volume: 100, final: false, cells: [{ price: 100, bidVol: 40, askVol: 60 }] };
  const realBar = (time, vol, extra = {}) => ({ time, rowSize: 1, cells: [{ price: 100, bidVol: vol / 2, askVol: vol / 2 }], ...extra });

  assert.equal(selectEstimateBars([closedEst], [realBar(1000, 100 * ESTIMATE_REAL_RATIO_CLOSED - 0.1)]).length, 1);
  assert.equal(selectEstimateBars([closedEst], [realBar(1000, 100 * ESTIMATE_REAL_RATIO_CLOSED)]).length, 0);
  assert.equal(selectEstimateBars([openEst], [realBar(1060, 100 * ESTIMATE_REAL_RATIO_OPEN - 0.1)]).length, 1);
  assert.equal(selectEstimateBars([openEst], [realBar(1060, 100 * ESTIMATE_REAL_RATIO_OPEN)]).length, 0);
  assert.equal(selectEstimateBars([closedEst], [realBar(1000, 100, { zeroTrade: true })]).length, 1);

  const base = Math.floor(Date.now() / 1000 / 60) * 60 - 600;
  const candles = [
    { time: base, open: 90000, high: 90050, low: 89980, close: 90040, volume: 100 },
    { time: base + 60, open: 90040, high: 90060, low: 89990, close: 90010, volume: 100 },
    { time: base + 120, open: 90010, high: 90030, low: 89990, close: 90020, volume: 100 },
  ];
  const klineRows = [
    [base, 90000, 90050, 89980, 90040, 100, 60],
    [base + 60, 90040, 90060, 89990, 90010, 100, 45],
    [base + 120, 90010, 90030, 89990, 90020, 100, 55],
  ];

  const h = createWorkspaceHarness({ candles, klineRows, syncStorage: createFakeStorage() });
  h.workspace.toggleFootprint(true);
  await flushMicrotasks();

  const fp = h.getFootprintPrimitive();
  assert.equal(fp.getEstimateState().bars.length, 3);
  assert.equal(fp.stats().length, 0);

  const partialMid = {
    ...computeFootprint(base + 60, [
      { price: 90010, qty: 20, side: 'bid' },
      { price: 90010, qty: 30, side: 'ask' },
    ], 10, 1),
    partial: true,
  };
  h.pushRealFootprint([partialMid]);
  await flushMicrotasks();
  assert.equal(fp.getEstimateState().bars.length, 3, 'partial real bar (<98%) keeps estimate');
  assert.equal(fp.stats().length, 0, 'partial real bar hidden while estimate represents that bar');

  const fullMid = computeFootprint(base + 60, [
    { price: 90010, qty: 40, side: 'bid' },
    { price: 90010, qty: 60, side: 'ask' },
  ], 10, 1);
  h.pushRealFootprint([fullMid]);
  await flushMicrotasks();
  assert.deepEqual(
    fp.getEstimateState().bars.map((b) => b.time),
    [base, base + 120],
    'middle estimate must be removed once real trades cover volume',
  );
  assert.equal(fp.stats().length, 1);
  assert.equal(fp.stats()[0].time, base + 60);
  assert.equal(fp.stats()[0].volume, 100);
  assert.equal(fp.stats()[0].delta, 20);

  const fullAll = [
    computeFootprint(base, [
      { price: 90000, qty: 35, side: 'bid' },
      { price: 90000, qty: 65, side: 'ask' },
    ], 10, 1),
    fullMid,
    computeFootprint(base + 120, [
      { price: 90020, qty: 50, side: 'bid' },
      { price: 90020, qty: 50, side: 'ask' },
    ], 10, 1),
  ];
  h.pushRealFootprint(fullAll);
  await flushMicrotasks();
  assert.equal(fp.getEstimateState().bars.length, 0, 'all estimates must disappear once real bars arrive');
  assert.equal(fp.stats().length, 3);
  assert.equal(fp.stats()[2].cvd, 50, 'CVD reflects only real trades: (+30) + (+20) + (0) = 50');

  h.workspace.destroy();
});
