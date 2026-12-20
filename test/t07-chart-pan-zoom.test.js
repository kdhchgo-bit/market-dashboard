import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createChartInteractions } from '../src/chart-interactions.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

function createMiniDom() {
  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.defaultPrevented = false;
      this.propagationStopped = false;
      this.clientX = init.clientX ?? 0;
      this.clientY = init.clientY ?? 0;
      this.deltaX = init.deltaX ?? 0;
      this.deltaY = init.deltaY ?? 0;
      this.button = init.button ?? 0;
      this.buttons = init.buttons ?? 0;
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? 'mouse';
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.shiftKey = Boolean(init.shiftKey);
      this.altKey = Boolean(init.altKey);
      this.target = init.target ?? null;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.propagationStopped = true; }
  }

  class MiniElement {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.className = '';
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.hidden = false;
      this.clientWidth = 800;
      this.clientHeight = 500;
      this._listeners = new Map();
      this._captured = new Set();
      this._textContent = '';
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.className = [...set].join(' ');
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this.className = [...set].join(' ');
        },
        toggle: (name, force) => {
          const has = this.classList.contains(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(name);
          else this.classList.remove(name);
          return next;
        },
        contains: (name) => this.className.split(/\s+/).filter(Boolean).includes(name),
      };
    }
    set textContent(v) { this._textContent = String(v ?? ''); }
    get textContent() { return this._textContent; }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n);
    }
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    }
    contains(node) {
      if (node === this) return true;
      return this.children.some(c => c.contains?.(node));
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight };
    }
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        for (const c of this.children) {
          if (c.classList.contains(cls)) return c;
          const found = c.querySelector(sel);
          if (found) return found;
        }
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (el) => {
        for (const c of el.children) {
          if (cls && c.classList.contains(cls)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, capture });
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      const list = [...(this._listeners.get(event.type) ?? [])];
      for (const item of list.filter(x => x.capture)) {
        item.fn(event);
        if (event.propagationStopped) return !event.defaultPrevented;
      }
      for (const item of list.filter(x => !x.capture)) {
        item.fn(event);
        if (event.propagationStopped) return !event.defaultPrevented;
      }
      return !event.defaultPrevented;
    }
    setPointerCapture(id) { this._captured.add(id); }
    releasePointerCapture(id) { this._captured.delete(id); }
    hasPointerCapture(id) { return this._captured.has(id); }
  }

  const doc = {
    head: null,
    body: null,
    defaultView: null,
    _listeners: new Map(),
    createElement(tag) { return new MiniElement(tag, doc); },
    getElementById() { return null; },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push({ fn, capture });
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const list = this._listeners.get(type);
      if (!list) return;
      this._listeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
    },
  };
  doc.head = new MiniElement('head', doc);
  doc.body = new MiniElement('body', doc);
  doc.defaultView = {
    PointerEvent: MiniEvent,
    MouseEvent: MiniEvent,
    getComputedStyle: () => ({ position: 'relative' }),
    addEventListener() {},
    removeEventListener() {},
  };

  return { doc, MiniEvent, MiniElement };
}

function createMockChart({ zoomAnchor = 'right', initialFrom = 5, initialTo = 65 } = {}) {
  let range = { from: initialFrom, to: initialTo };
  let barSpacing = 10;
  let rightOffset = 0;
  const listeners = new Map();
  const historyCalls = [];
  const viewportEmits = [];
  const zoomAtXCalls = [];
  const scrollByPixelsCalls = [];

  const priceScale = {
    autoScale: true,
    options: { mode: 'linear', inverted: false, autoScale: true, minMove: 0.1 },
    _range: { min: 100, max: 200 },
    getPriceRange() { return { ...this._range }; },
    setPriceRange(r) { this._range = { ...r }; },
    setAutoScale(v) { this.autoScale = Boolean(v); this.options.autoScale = Boolean(v); },
    setOptions(patch) { Object.assign(this.options, patch); },
    scaleAroundCenter(f) {
      const mid = (this._range.min + this._range.max) / 2;
      const half = ((this._range.max - this._range.min) / 2) * f;
      this._range = { min: mid - half, max: mid + half };
    },
  };

  const timeScale = {
    width: 720,
    get barSpacing() { return barSpacing; },
    get rightOffset() { return rightOffset; },
    setBarSpacing(v) { barSpacing = v; },
    setRightOffset(v) {
      const delta = v - rightOffset;
      rightOffset = v;
      range = { from: range.from + delta, to: range.to + delta };
    },
    getVisibleLogicalRange() { return { ...range }; },
    setVisibleLogicalRange(r) {
      range = { from: r.from, to: r.to };
    },
    zoomAtX(focusX, factor) {
      zoomAtXCalls.push({ focusX, factor });
      const span = range.to - range.from;
      const nextSpan = span / factor;
      const anchorRatio = focusX / this.width;
      const anchorIdx = range.from + span * anchorRatio;
      range = {
        from: anchorIdx - nextSpan * anchorRatio,
        to: anchorIdx + nextSpan * (1 - anchorRatio),
      };
      barSpacing *= factor;
    },
    scrollByPixels(dx) {
      scrollByPixelsCalls.push(dx);
      const deltaBars = -dx / barSpacing;
      range = { from: range.from + deltaBars, to: range.to + deltaBars };
      rightOffset += deltaBars;
    },
  };

  const series = {
    priceScale: () => priceScale,
    getData: () => Array.from({ length: 100 }, (_, i) => ({
      time: 1_700_000_000 + i * 60,
      open: 150,
      high: 155,
      low: 145,
      close: 152,
    })),
  };

  const chart = {
    _zoomAnchor: zoomAnchor,
    _nav: { mousePan: 'horizontal', panEnabled: true, zoomEnabled: true },
    timeScale,
    primarySeries: () => series,
    plotRect: () => ({ left: 0, top: 0, width: 720, height: 460 }),
    navigationOptions: () => ({ ...chart._nav }),
    setNavigationOptions: (patch) => Object.assign(chart._nav, patch),
    invalidate: () => {},
    getVisibleLogicalRange: () => timeScale.getVisibleLogicalRange(),
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    _maybeLoadHistory() {
      historyCalls.push({ ...range });
    },
    _emitViewport(kind) {
      viewportEmits.push({ kind, range: { ...range } });
      for (const fn of listeners.get(kind) ?? []) fn({ ...range });
    },
  };

  return { chart, timeScale, priceScale, series, historyCalls, viewportEmits, zoomAtXCalls, scrollByPixelsCalls };
}

test('T07-1: panBars, zoomTime, Shift+wheel, scrollToLatest trigger _maybeLoadHistory and _emitViewport', () => {
  const { doc, MiniEvent } = createMiniDom();
  const container = doc.createElement('div');
  const { chart, historyCalls, viewportEmits, zoomAtXCalls } = createMockChart({
    zoomAnchor: 'right',
    initialFrom: 12,
    initialTo: 72,
  });

  const ci = createChartInteractions({ chart, container });

  // ArrowLeft equivalent: panBars(-10) crosses from <= 10
  ci.panBars(-10);
  assert.equal(historyCalls.length, 1);
  assert.ok(historyCalls[0].from < 10);
  assert.equal(viewportEmits.length, 1);
  assert.equal(viewportEmits[0].kind, 'pan');

  // '-' key equivalent: zoomTime(0.8) anchors at right edge (chart._zoomAnchor === 'right') and triggers history + zoom emit
  ci.zoomTime(0.8);
  assert.equal(zoomAtXCalls.length, 1);
  assert.equal(zoomAtXCalls[0].focusX, 720);
  assert.equal(historyCalls.length, 2);
  assert.equal(viewportEmits.length, 2);
  assert.equal(viewportEmits[1].kind, 'zoom');

  // Shift+wheel panning left into history triggers _maybeLoadHistory + pan emit
  container.dispatchEvent(new MiniEvent('wheel', { shiftKey: true, deltaY: -120 }));
  assert.equal(historyCalls.length, 3);
  assert.equal(viewportEmits.length, 3);
  assert.equal(viewportEmits[2].kind, 'pan');

  // scrollToLatest emits pan for split-chart sync and overlays
  ci.scrollToLatest();
  assert.equal(viewportEmits.length, 4);
  assert.equal(viewportEmits[3].kind, 'pan');

  ci.destroy();
});

test('T07-2: fallback widget.dataController.loadMore runs when _maybeLoadHistory is absent and from < 10', () => {
  const { doc } = createMiniDom();
  const container = doc.createElement('div');
  const { chart } = createMockChart({ initialFrom: 12, initialTo: 72 });
  delete chart._maybeLoadHistory;
  delete chart._emitViewport;

  let loadMoreCalls = 0;
  let viewportCallbackCalls = 0;
  const widget = {
    chart,
    dataController: {
      loadMore() { loadMoreCalls += 1; },
    },
  };

  const ci = createChartInteractions({
    widget,
    container,
    onViewportChange: () => { viewportCallbackCalls += 1; },
  });

  ci.panBars(-5);
  assert.equal(loadMoreCalls, 1);
  assert.equal(viewportCallbackCalls, 1);

  ci.destroy();
});

test('T07-3: post-drag pointerup dispatches pointermove at release point to sync crosshair', async () => {
  const { doc, MiniEvent } = createMiniDom();
  const container = doc.createElement('div');
  const { chart } = createMockChart();

  const receivedMoves = [];
  container.addEventListener('pointermove', (ev) => {
    receivedMoves.push({ clientX: ev.clientX, clientY: ev.clientY, buttons: ev.buttons });
  }, false);

  const ci = createChartInteractions({ chart, container });

  // Simulate plot drag from (200, 200) -> (380, 210)
  container.dispatchEvent(new MiniEvent('pointerdown', { button: 0, buttons: 1, clientX: 200, clientY: 200, pointerId: 7 }));
  container.dispatchEvent(new MiniEvent('pointermove', { button: 0, buttons: 1, clientX: 380, clientY: 210, pointerId: 7 }));
  container.dispatchEvent(new MiniEvent('pointerup', { button: 0, buttons: 0, clientX: 380, clientY: 210, pointerId: 7 }));

  await Promise.resolve();

  const synced = receivedMoves.filter(m => m.buttons === 0 && m.clientX === 380 && m.clientY === 210);
  assert.equal(synced.length, 1, 'should dispatch one post-drag pointermove at release coordinates');

  // Simple click without drag should NOT dispatch a synthetic post-drag pointermove
  receivedMoves.length = 0;
  container.dispatchEvent(new MiniEvent('pointerdown', { button: 0, buttons: 1, clientX: 250, clientY: 250, pointerId: 8 }));
  container.dispatchEvent(new MiniEvent('pointerup', { button: 0, buttons: 0, clientX: 251, clientY: 250, pointerId: 8 }));
  await Promise.resolve();
  assert.equal(receivedMoves.length, 0, 'click without drag must not dispatch synthetic pointermove');

  ci.destroy();
});

test('T07-4: chart-workspace.js removes non-existent subscribeVisibleLogicalRangeChange, sets zoomAnchor: right, and uses pan/zoom events', () => {
  const src = readFileSync(resolve('src/chart-workspace.js'), 'utf8');
  assert.equal(
    src.includes('subscribeVisibleLogicalRangeChange'),
    false,
    'chart-workspace.js should not reference non-existent subscribeVisibleLogicalRangeChange',
  );

  let capturedGridOptions = null;
  const { doc } = createMiniDom();
  const container = doc.createElement('div');
  const { chart, series } = createMockChart({ initialFrom: 4, initialTo: 40 });
  const cellEl = doc.createElement('div');
  const widgetListeners = new Map();
  const widget = {
    chart,
    series,
    root: cellEl,
    isDestroyed: false,
    symbol: () => 'BTCUSDT',
    exchange: () => 'crypto',
    interval: () => '5m',
    chartType: () => 'candles',
    on(ev, fn) {
      if (!widgetListeners.has(ev)) widgetListeners.set(ev, new Set());
      widgetListeners.get(ev).add(fn);
      return () => widgetListeners.get(ev)?.delete(fn);
    },
  };

  let backfillRequests = 0;
  const client = {
    requestTradeBackfill() {
      backfillRequests += 1;
      return Promise.resolve({ ok: true });
    },
  };

  const ws = createChartWorkspace({
    container,
    client,
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
    createGrid: (_container, opts) => {
      capturedGridOptions = opts;
      return {
        isDestroyed: false,
        ready: Promise.resolve(),
        cells: () => [{ id: 'c1', widget, element: cellEl, chartHost: cellEl }],
        active: () => ({ id: 'c1', widget, element: cellEl }),
        layout: () => ({ preset: '1x1' }),
        linkOptions: () => ({ viewport: true, crosshair: true, symbol: false, interval: false }),
        on: () => () => {},
        destroy() {},
      };
    },
  });

  assert.equal(capturedGridOptions?.zoomAnchor, 'right');

  // Emitting 'pan' on chart when range.from <= 10 invokes the workspace viewport handler cleanly
  assert.doesNotThrow(() => {
    chart._emitViewport('pan');
    chart._emitViewport('zoom');
  });

  ws.destroy();
});
