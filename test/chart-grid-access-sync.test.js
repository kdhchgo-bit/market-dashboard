import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryWorkspaceStorage } from 'openalgo-charts/workspace';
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
  };
}

function createStubClient() {
  const printsRequests = [];
  const tradeSubscriptions = [];
  const depthSubscriptions = [];

  const client = {
    async search() {
      return [];
    },
    async getBars(req) {
      return {
        bars: [{ time: 1700000100, open: 100, high: 105, low: 99, close: 103, volume: 12 }],
        source: req.market,
        tick: req.market === 'kr' ? 100 : 0.01,
        quality: req.market === 'upbit' ? { mode: 'sample', sourceTime: 1700000100 } : undefined,
      };
    },
    async getPrints(req) {
      printsRequests.push(req);
      const baseTime = 1700000100;
      return {
        prints: req.market === 'kr'
          ? [
              { id: '2026-11-26-10', time: baseTime, price: 70000, qty: 10 },
              { id: '2026-11-26-15', time: baseTime + 1, price: 70100, qty: 5 },
            ]
          : [
              { time: baseTime, price: 180.0, qty: 10 },
              { time: baseTime + 1, price: 180.25, qty: 4 },
            ],
        source: req.market === 'kr' ? '매일경제 지연 체결 표본' : 'Nasdaq 최근 체결 표본',
      };
    },
    subscribeTrades(req, handlers) {
      const entry = {
        req: { ...req },
        handlers,
        closed: false,
        close() {
          entry.closed = true;
        },
      };
      tradeSubscriptions.push(entry);
      return entry;
    },
    subscribeDepth(req, cb) {
      const entry = {
        req: { ...req },
        cb,
        closed: false,
        close() {
          entry.closed = true;
        },
      };
      depthSubscriptions.push(entry);
      return entry;
    },
  };

  return {
    client,
    printsRequests,
    tradeSubscriptions,
    depthSubscriptions,
    openTradeSubs: () => tradeSubscriptions.filter(s => !s.closed),
  };
}

function createStubWidgetFactory() {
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
    let bars = Array.isArray(initial.bars)
      ? [...initial.bars]
      : [{ time: 1700000100, open: 100, high: 105, low: 99, close: 103, volume: 12 }];
    let exchangeCallsAfterDestroy = 0;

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
      exchange() {
        if (widget.isDestroyed) exchangeCallsAfterDestroy++;
        return exchange;
      },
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
      _primitives: () => [...primitives],
      _exchangeCallsAfterDestroy: () => exchangeCallsAfterDestroy,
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
        setVisibleLogicalRange() {},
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
        primitives.clear(); // 실제 차트는 destroy 시 primitive를 함께 정리한다
        emit(chartListeners, 'destroy');
      },
    };

    createdWidgets.push(widget);
    return widget;
  }

  return { createWidget, createdWidgets };
}

function createStubGridFactory(doc, { feedSelections = [] } = {}) {
  const widgetFactory = createStubWidgetFactory();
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

    function createCell(id) {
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

      const widget = widgetFactory.createWidget(element, opts, { id });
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

function getBadgeText(cell) {
  const badge = cell.element.querySelector('.cell-quality-badge');
  return badge ? badge.children.map(n => n.textContent) : [];
}

function getBadgeClasses(cell) {
  const badge = cell.element.querySelector('.cell-quality-badge');
  return badge ? badge.children.map(n => n.className) : [];
}

function getBadgeTitle(cell) {
  return cell.element.querySelector('.cell-quality-badge')?.title ?? '';
}

function flushMicrotasks() {
  return new Promise(resolve => setTimeout(resolve, 15));
}

test('createChartWorkspace: 1x1 -> 1x2 -> 2x2 syncs updateAccess across all active cells (DataQuality badge + Footprint availability)', async t => {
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
  const activeEvents = [];
  const statusEvents = [];
  const depthEvents = [];

  const ws = createChartWorkspace({
    container,
    access: { kr: false, us: false, usDepth: false },
    client: stubClient.client,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
    onQualityChange: evt => qualityEvents.push(evt),
    onActiveChange: evt => activeEvents.push(evt),
    onStatus: evt => statusEvents.push(evt),
    onDepth: book => depthEvents.push(book),
  });
  await ws.ready;
  t.after(() => ws.destroy());

  // Step 1: 1x1 initial state with KR stock and access { kr: false, us: false, usDepth: false }
  assert.equal(ws.getLayout().preset, '1x1');
  assert.equal(ws.cells().length, 1);
  const [cell1] = ws.cells();
  cell1.widget.setSymbol('005930', 'kr');

  assert.deepEqual(getBadgeText(cell1), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeClasses(cell1), ['quality-badge q-delayed', 'quality-badge q-delayed']);
  assert.ok(getBadgeTitle(cell1).includes('국장 · 지연 · 방향 추정'));

  // Step 2: Expand 1x1 -> 1x2 and assign US stock to cell2
  assert.equal(ws.setPreset('1x2'), true);
  assert.equal(ws.getLayout().preset, '1x2');
  assert.equal(ws.cells().length, 2);
  const [, cell2] = ws.cells();
  cell2.widget.setSymbol('AAPL', 'us');

  assert.deepEqual(getBadgeText(cell1), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeText(cell2), ['지연', '방향 추정']);
  assert.ok(getBadgeTitle(cell2).includes('미장 · 지연 · 방향 추정'));

  // Subscribe cell1 (kr) & cell2 (us) without realtime access -> delayed public-prints polling (no live trade stream)
  const unsub1Delayed = cell1.widget._feed.subscribeBars(
    { exchange: 'kr', symbol: '005930', interval: '5m' },
    () => {},
  );
  const unsub2Delayed = cell2.widget._feed.subscribeBars(
    { exchange: 'us', symbol: 'AAPL', interval: '5m' },
    () => {},
  );
  await flushMicrotasks();

  assert.equal(stubClient.openTradeSubs().length, 0, 'no live trade subscriptions while kr/us access is false');
  assert.ok(stubClient.printsRequests.some(r => r.market === 'kr' && r.symbol === '005930'));
  assert.ok(stubClient.printsRequests.some(r => r.market === 'us' && r.symbol === 'AAPL'));

  // Footprint overlay is available with delayed inferred prints when active
  assert.equal(ws.toggleFootprint(true), true);
  assert.equal(cell1.widget._primitiveCount(), 1);
  await flushMicrotasks();
  assert.ok(ws.getActiveData().footprintBars.length >= 1, 'delayed footprint bars populate active primitive');

  unsub1Delayed();
  unsub2Delayed();

  // Flip access: kr=true, us=false, usDepth=false across 1x2
  qualityEvents.length = 0;
  const acc1 = ws.updateAccess({ kr: true, us: false, usDepth: false });
  assert.deepEqual(acc1, { kr: true, us: false, usDepth: false });
  assert.deepEqual(getBadgeText(cell1), ['실시간']);
  assert.deepEqual(getBadgeClasses(cell1), ['quality-badge q-realtime']);
  assert.deepEqual(getBadgeText(cell2), ['지연', '방향 추정']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, cell1.id);
  assert.equal(qualityEvents[0].quality.mode, 'realtime');

  // Step 3: Expand 1x2 -> 2x2; newly added cells inherit current safeAccess (kr=true, us=false)
  assert.equal(ws.setPreset('2x2'), true);
  assert.equal(ws.getLayout().preset, '2x2');
  assert.equal(ws.cells().length, 4);
  const allCells = ws.cells();
  const [c1, c2, c3, c4] = allCells;
  assert.equal(c1.id, cell1.id);
  assert.equal(c2.id, cell2.id);

  c3.widget.setSymbol('000660', 'kr');
  c4.widget.setSymbol('BTCUSDT', 'crypto');

  assert.deepEqual(getBadgeText(c1), ['실시간']);
  assert.deepEqual(getBadgeText(c2), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeText(c3), ['실시간']);
  assert.deepEqual(getBadgeText(c4), ['실시간']);

  // Grant full access { kr: true, us: true, usDepth: true } across all 4 active cells
  stub.getGrid().setActive(c2.id);
  qualityEvents.length = 0;
  const acc2 = ws.updateAccess({ kr: true, us: true, usDepth: true });
  assert.deepEqual(acc2, { kr: true, us: true, usDepth: true });
  assert.deepEqual(getBadgeText(c1), ['실시간']);
  assert.deepEqual(getBadgeText(c2), ['실시간']);
  assert.deepEqual(getBadgeClasses(c2), ['quality-badge q-realtime']);
  assert.deepEqual(getBadgeText(c3), ['실시간']);
  assert.deepEqual(getBadgeText(c4), ['실시간']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, c2.id);
  assert.equal(qualityEvents[0].active, true);
  assert.equal(qualityEvents[0].quality.mode, 'realtime');

  // With us=true & usDepth=true, re-subscribing c2 switches footprint feed to realtime trade + depth stream
  assert.equal(ws.toggleFootprint(true), true);
  assert.equal(c2.widget._primitiveCount(), 1);
  c2.widget._feed.select({ exchange: 'us', symbol: 'AAPL', interval: '1m' });
  const unsubC2Live = c2.widget._feed.subscribeBars(
    { exchange: 'us', symbol: 'AAPL', interval: '1m' },
    () => {},
  );
  assert.equal(stubClient.openTradeSubs().length, 1);
  assert.equal(stubClient.openTradeSubs()[0].req.market, 'us');
  assert.equal(stubClient.openTradeSubs()[0].req.symbol, 'AAPL');

  stubClient.openTradeSubs()[0].handlers.onTrades([
    { id: 101, time: 1700000200, price: 181.5, qty: 20, side: 'ask' },
  ]);
  stubClient.openTradeSubs()[0].handlers.onDepth({ bids: [[181.4, 5]], asks: [[181.5, 8]] });
  await flushMicrotasks();

  assert.equal(ws.getActiveData().activeFootprint, true);
  assert.ok(ws.getActiveData().footprintBars.length >= 1, 'live trades aggregate into active footprint bars');
  assert.equal(depthEvents.length, 1, 'active cell depth forwards through onDepth');

  // Flip access again: revoke KR while keeping US & usDepth enabled
  qualityEvents.length = 0;
  const acc3 = ws.updateAccess({ kr: false, us: true, usDepth: false });
  assert.deepEqual(acc3, { kr: false, us: true, usDepth: false });
  assert.deepEqual(getBadgeText(c1), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeText(c2), ['실시간']);
  assert.deepEqual(getBadgeText(c3), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeText(c4), ['실시간']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, c2.id);

  // Flip KR back on and US off -> c2 (active US cell) degrades to delayed+inferred while c1/c3 become realtime
  qualityEvents.length = 0;
  const acc4 = ws.updateAccess({ kr: true, us: false, usDepth: false });
  assert.deepEqual(acc4, { kr: true, us: false, usDepth: false });
  assert.deepEqual(getBadgeText(c1), ['실시간']);
  assert.deepEqual(getBadgeText(c2), ['지연', '방향 추정']);
  assert.deepEqual(getBadgeText(c3), ['실시간']);
  assert.deepEqual(getBadgeText(c4), ['실시간']);
  assert.equal(qualityEvents[0].quality.mode, 'delayed');
  assert.equal(qualityEvents[0].quality.sideInferred, true);

  // When c2 re-subscribes after access.us flipped back to false, it drops back to delayed polling (no live trade sub)
  unsubC2Live();
  c2.widget._feed.select({ exchange: 'us', symbol: 'AAPL', interval: '5m' });
  const printsBefore = stubClient.printsRequests.length;
  const unsubC2Fallback = c2.widget._feed.subscribeBars(
    { exchange: 'us', symbol: 'AAPL', interval: '5m' },
    () => {},
  );
  await flushMicrotasks();
  assert.equal(stubClient.openTradeSubs().length, 0);
  assert.ok(stubClient.printsRequests.length > printsBefore);

  unsubC2Fallback();
  ws.destroy();
});

test('createChartWorkspace: 2x2 -> 1x1 destroys removed cells cleanly and subsequent updateAccess does not touch destroyed cells', async t => {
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
  const qualityEvents = [];

  const ws = createChartWorkspace({
    container,
    access: { kr: false, us: false, usDepth: false },
    client: stubClient.client,
    storage: createMemorySyncStorage(),
    workspaceStorage: createMemoryWorkspaceStorage(),
    createGrid: stub.createGrid,
    onQualityChange: evt => qualityEvents.push(evt),
  });
  await ws.ready;
  t.after(() => ws.destroy());

  // Expand to 2x2 and assign kr/us/upbit across cells
  assert.equal(ws.setPreset('2x2'), true);
  const cells2x2 = ws.cells();
  assert.equal(cells2x2.length, 4);

  const [survivingCell, removedKr, removedUs, removedUpbit] = cells2x2;
  survivingCell.widget.setSymbol('005930', 'kr');
  removedKr.widget.setSymbol('000660', 'kr');
  removedUs.widget.setSymbol('AAPL', 'us');
  removedUpbit.widget.setSymbol('KRW-BTC', 'upbit');

  // Toggle footprint on one of the soon-to-be-removed cells to verify primitive teardown too
  stub.getGrid().setActive(removedUs.id);
  assert.equal(ws.toggleFootprint(true), true);
  assert.equal(removedUs.widget._primitiveCount(), 1);

  const removedBadges = [removedKr, removedUs, removedUpbit].map(c =>
    c.element.querySelector('.cell-quality-badge'),
  );
  const badgeTextSnapshots = removedBadges.map(b => b.children.map(n => n.textContent));
  assert.deepEqual(badgeTextSnapshots, [
    ['지연', '방향 추정'],
    ['지연', '방향 추정'],
    ['실시간'],
  ]);

  // Shrink 2x2 -> 1x1
  assert.equal(ws.setPreset('1x1'), true);
  assert.equal(ws.getLayout().preset, '1x1');
  assert.equal(ws.cells().length, 1);
  assert.equal(ws.activeCell().id, survivingCell.id);

  for (let i = 0; i < 3; i++) {
    const removed = cells2x2[i + 1];
    assert.equal(removed.widget.isDestroyed, true);
    assert.equal(removed.widget.chart.isDestroyed, true);
    assert.equal(removed.widget._listenerCount(), 0);
    assert.equal(removed.widget._primitiveCount(), 0);
    assert.equal(removedBadges[i].parentNode, null);
    assert.ok(
      feedSelections.some(s => s.id === removed.id && s.req.exchange === '__destroyed__'),
      `expected __destroyed__ feed teardown for ${removed.id}`,
    );
  }

  // Subsequent updateAccess calls must only affect surviving cell and never touch destroyed cells
  const callsBeforeUpdate = [removedKr, removedUs, removedUpbit].map(c =>
    c.widget._exchangeCallsAfterDestroy(),
  );
  assert.deepEqual(callsBeforeUpdate, [0, 0, 0]);

  qualityEvents.length = 0;
  ws.updateAccess({ kr: true, us: true, usDepth: true });

  assert.deepEqual(getBadgeText(survivingCell), ['실시간']);
  assert.deepEqual(getBadgeClasses(survivingCell), ['quality-badge q-realtime']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, survivingCell.id);

  for (let i = 0; i < 3; i++) {
    const removed = cells2x2[i + 1];
    assert.equal(
      removed.widget._exchangeCallsAfterDestroy(),
      0,
      `destroyed widget ${removed.id} must not be queried by updateAccess`,
    );
    assert.deepEqual(
      removedBadges[i].children.map(n => n.textContent),
      badgeTextSnapshots[i],
      `detached badge for ${removed.id} must not be mutated after destruction`,
    );
  }

  // Flip access back to false -> surviving cell reverts, destroyed cells stay untouched
  qualityEvents.length = 0;
  ws.updateAccess({ kr: false, us: false, usDepth: false });
  assert.deepEqual(getBadgeText(survivingCell), ['지연', '방향 추정']);
  assert.equal(qualityEvents.length, 1);
  assert.equal(qualityEvents[0].id, survivingCell.id);
  for (const removed of [removedKr, removedUs, removedUpbit]) {
    assert.equal(removed.widget._exchangeCallsAfterDestroy(), 0);
  }

  // Destroy workspace and confirm updateAccess also ignores remaining destroyed cell
  ws.destroy();
  qualityEvents.length = 0;
  assert.deepEqual(ws.updateAccess({ kr: true, us: true, usDepth: true }), {
    kr: true,
    us: true,
    usDepth: true,
  });
  assert.equal(survivingCell.widget._exchangeCallsAfterDestroy(), 0);
  assert.equal(qualityEvents.length, 0);
});
