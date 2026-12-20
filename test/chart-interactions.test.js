import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartInteractions } from '../src/chart-interactions.js';

function createMockElement(tagName = 'div') {
  const listeners = new Map();
  const children = [];
  const attributes = new Map();

  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children,
    style: {},
    dataset: {},
    clientWidth: 800,
    clientHeight: 500,
    className: '',
    textContent: '',
    innerHTML: '',
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() {
        return false;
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
      return children.some((child) => child === target || (typeof child.contains === 'function' && child.contains(target)));
    },
    querySelector() {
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
  if (!globalThis.document) {
    globalThis.document = {
      createElement(tag) {
        const el = createMockElement(tag);
        createdElements.push(el);
        return el;
      },
      addEventListener() {},
      removeEventListener() {},
      body: createMockElement('body'),
    };
  }
  try {
    return fn({ createdElements });
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
}

function createMockChartSetup({ barCount = 100, lastPrice = 100 } = {}) {
  const container = createMockElement('div');
  const bars = Array.from({ length: barCount }, (_, i) => {
    const base = lastPrice - (barCount - 1 - i) * 0.05;
    return {
      time: 1700000000 + i * 60,
      open: base - 0.5,
      high: base + 1.5,
      low: base - 1.5,
      close: base,
    };
  });

  const priceState = {
    autoScale: true,
    mode: 0, // 0 = Normal, 1 = Logarithmic, 2 = Percentage
    invertScale: false,
    scaleMargins: { top: 0.1, bottom: 0.1 },
    visibleRange: { from: lastPrice - 10, to: lastPrice + 10 },
  };

  const plotHeight = 460;
  const plotWidth = 736;

  const priceScale = {
    options() {
      return {
        autoScale: priceState.autoScale,
        mode: priceState.mode,
        invertScale: priceState.invertScale,
        scaleMargins: { ...priceState.scaleMargins },
      };
    },
    applyOptions(opts = {}) {
      if (typeof opts.autoScale === 'boolean') priceState.autoScale = opts.autoScale;
      if (typeof opts.mode === 'number') priceState.mode = opts.mode;
      if (typeof opts.invertScale === 'boolean') priceState.invertScale = opts.invertScale;
      if (opts.scaleMargins && typeof opts.scaleMargins === 'object') {
        priceState.scaleMargins = { ...priceState.scaleMargins, ...opts.scaleMargins };
      }
    },
    getVisibleRange() {
      return priceState.visibleRange ? { ...priceState.visibleRange } : null;
    },
    setVisibleRange(range) {
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
      priceState.visibleRange = { from: range.from, to: range.to };
    },
    width() {
      return 64;
    },
    coordinateToPrice(y) {
      const { from, to } = priceState.visibleRange;
      const ratio = 1 - y / plotHeight;
      return from + ratio * (to - from);
    },
    priceToCoordinate(price) {
      const { from, to } = priceState.visibleRange;
      const span = to - from || 1;
      return (1 - (price - from) / span) * plotHeight;
    },
  };

  const timeState = {
    logicalRange: { from: 0, to: barCount - 1 },
    barSpacing: 8,
    rightOffset: 5,
    scrollPosition: 0,
  };
  const logicalListeners = new Set();

  function notifyLogicalChange() {
    for (const cb of [...logicalListeners]) {
      cb({ ...timeState.logicalRange });
    }
  }

  const timeScale = {
    getVisibleLogicalRange() {
      return { ...timeState.logicalRange };
    },
    setVisibleLogicalRange(range) {
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
      timeState.logicalRange = { from: range.from, to: range.to };
      notifyLogicalChange();
    },
    getVisibleRange() {
      const fromIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(timeState.logicalRange.from)));
      const toIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(timeState.logicalRange.to)));
      return {
        from: bars[fromIdx].time,
        to: bars[toIdx].time,
      };
    },
    setVisibleRange(range) {
      if (!range || !Number.isFinite(range.from) || !Number.isFinite(range.to)) return;
      const fromIdx = Math.max(0, Math.round((range.from - bars[0].time) / 60));
      const toIdx = Math.max(fromIdx + 1, Math.round((range.to - bars[0].time) / 60));
      timeState.logicalRange = { from: fromIdx, to: toIdx };
      notifyLogicalChange();
    },
    scrollToRealTime() {
      const span = Math.max(10, timeState.logicalRange.to - timeState.logicalRange.from);
      timeState.scrollPosition = 0;
      timeState.logicalRange = {
        from: barCount - 1 + timeState.rightOffset - span,
        to: barCount - 1 + timeState.rightOffset,
      };
      notifyLogicalChange();
    },
    scrollToPosition(pos) {
      if (!Number.isFinite(pos)) return;
      const delta = pos - timeState.scrollPosition;
      timeState.scrollPosition = pos;
      timeState.logicalRange = {
        from: timeState.logicalRange.from + delta,
        to: timeState.logicalRange.to + delta,
      };
      notifyLogicalChange();
    },
    scrollPosition() {
      return timeState.scrollPosition;
    },
    resetTimeScale() {
      timeState.barSpacing = 8;
      timeState.rightOffset = 5;
      timeState.scrollPosition = 0;
      timeState.logicalRange = { from: 0, to: barCount - 1 };
      notifyLogicalChange();
    },
    options() {
      return {
        barSpacing: timeState.barSpacing,
        rightOffset: timeState.rightOffset,
      };
    },
    applyOptions(opts = {}) {
      if (Number.isFinite(opts.barSpacing) && opts.barSpacing > 0) {
        timeState.barSpacing = opts.barSpacing;
      }
      if (Number.isFinite(opts.rightOffset)) {
        timeState.rightOffset = opts.rightOffset;
      }
    },
    width() {
      return plotWidth;
    },
    coordinateToLogical(x) {
      const { from, to } = timeState.logicalRange;
      return from + (x / plotWidth) * (to - from);
    },
    logicalToCoordinate(idx) {
      const { from, to } = timeState.logicalRange;
      const span = to - from || 1;
      return ((idx - from) / span) * plotWidth;
    },
    subscribeVisibleLogicalRangeChange(cb) {
      if (typeof cb === 'function') logicalListeners.add(cb);
    },
    unsubscribeVisibleLogicalRangeChange(cb) {
      logicalListeners.delete(cb);
    },
  };

  const series = {
    priceScale() {
      return priceScale;
    },
    options() {
      return {
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      };
    },
    data() {
      return bars;
    },
    dataByIndex(idx) {
      return bars[idx] ?? null;
    },
    barsInLogicalRange(range) {
      const from = Math.max(0, Math.floor(range?.from ?? 0));
      const to = Math.min(bars.length - 1, Math.ceil(range?.to ?? bars.length - 1));
      return {
        barsBefore: from,
        barsAfter: Math.max(0, bars.length - 1 - to),
        from: bars[from]?.time ?? null,
        to: bars[to]?.time ?? null,
      };
    },
    priceToCoordinate(price) {
      return priceScale.priceToCoordinate(price);
    },
    coordinateToPrice(y) {
      return priceScale.coordinateToPrice(y);
    },
    lastValueData() {
      return { noData: false, price: bars[bars.length - 1].close };
    },
  };

  const pane = {
    getHeight() {
      return plotHeight;
    },
    getWidth() {
      return plotWidth;
    },
    priceScale() {
      return priceScale;
    },
  };

  const chart = {
    timeScale() {
      return timeScale;
    },
    priceScale() {
      return priceScale;
    },
    panes() {
      return [pane];
    },
    options() {
      return {
        rightPriceScale: priceScale.options(),
        timeScale: timeScale.options(),
      };
    },
    applyOptions(opts = {}) {
      if (opts.rightPriceScale) priceScale.applyOptions(opts.rightPriceScale);
      if (opts.timeScale) timeScale.applyOptions(opts.timeScale);
    },
    subscribeCrosshairMove() {},
    unsubscribeCrosshairMove() {},
    subscribeClick() {},
    unsubscribeClick() {},
    chartElement() {
      return container;
    },
  };

  const plotRect = { x: 0, y: 0, width: plotWidth, height: plotHeight };
  const widget = {
    chart,
    series,
    timeScale,
    priceScale,
    panes: [pane],
    plotRect,
  };

  return { widget, chart, series, timeScale, priceScale, pane, plotRect, container, bars };
}

test('createChartInteractions exposes all 12 API methods', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const interactions = createChartInteractions({ widget, chart, series, container });

    const expectedMethods = [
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

    for (const method of expectedMethods) {
      assert.equal(typeof interactions[method], 'function', `Expected method ${method} to be a function`);
    }

    interactions.destroy();
  });
});

test('getScaleState() returns { auto, log, percent, inverted, priceRange, visibleTimeRange, candlesInView }', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const interactions = createChartInteractions({ widget, chart, series, container });

    const state = interactions.getScaleState();
    assert.equal(typeof state, 'object');
    assert.notEqual(state, null);

    assert.equal(typeof state.auto, 'boolean');
    assert.equal(typeof state.log, 'boolean');
    assert.equal(typeof state.percent, 'boolean');
    assert.equal(typeof (state.inverted ?? state.invert), 'boolean');
    assert.equal('inverted' in state, true);
    assert.equal('priceRange' in state, true);
    assert.equal('visibleTimeRange' in state, true);
    assert.equal('candlesInView' in state, true);

    assert.equal(state.auto, true);
    assert.equal(state.log, false);
    assert.equal(state.percent, false);
    assert.equal(state.inverted, false);

    // Snapshot should be a fresh object
    const state2 = interactions.getScaleState();
    assert.notEqual(state, state2);

    interactions.destroy();
  });
});

test('setAutoScale(false) + zoomPrice / panPrice clamps priceRange and never collapses to <= 0 or NaN', () => {
  withMockDocument(() => {
    const { widget, chart, series, priceScale, container, bars } = createMockChartSetup({ lastPrice: 100 });
    const lastPrice = bars[bars.length - 1].close;
    const interactions = createChartInteractions({ widget, chart, series, container });

    assert.equal(interactions.setAutoScale(false), false);
    assert.equal(interactions.getScaleState().auto, false);

    // Extreme zoom in should keep priceRange valid and positive span
    for (let i = 0; i < 40; i += 1) {
      interactions.zoomPrice(5);
    }

    const zoomedState = interactions.getScaleState();
    const rangeAfterZoom = zoomedState.priceRange ?? priceScale.getVisibleRange();
    assert.ok(rangeAfterZoom, 'priceRange should exist after zoomPrice');
    assert.equal(Number.isFinite(rangeAfterZoom.from), true);
    assert.equal(Number.isFinite(rangeAfterZoom.to), true);
    assert.equal(rangeAfterZoom.to > rangeAfterZoom.from, true, 'priceRange span must remain > 0');
    assert.equal(
      rangeAfterZoom.from <= lastPrice && lastPrice <= rangeAfterZoom.to,
      true,
      'lastPrice should remain clamped within visible priceRange on zoom in',
    );

    // Extreme pan down should not produce NaN or collapse span <= 0
    for (let i = 0; i < 20; i += 1) {
      interactions.panPrice(-2);
    }

    const pannedState = interactions.getScaleState();
    const rangeAfterPan = pannedState.priceRange ?? priceScale.getVisibleRange();
    assert.ok(rangeAfterPan, 'priceRange should exist after panPrice');
    assert.equal(Number.isFinite(rangeAfterPan.from), true);
    assert.equal(Number.isFinite(rangeAfterPan.to), true);
    assert.equal(rangeAfterPan.to > rangeAfterPan.from, true, 'priceRange span must remain > 0 after panPrice');

    // Zooming/panning from auto: true automatically disables auto scale
    interactions.setAutoScale(true);
    assert.equal(interactions.getScaleState().auto, true);
    interactions.zoomPrice(1.5);
    assert.equal(interactions.getScaleState().auto, false);

    interactions.destroy();
  });
});

test('setAutoScale(true) and resetScales() restore auto: true', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const scaleChanges = [];
    const interactions = createChartInteractions({
      widget,
      chart,
      series,
      container,
      onScaleChange: (s) => scaleChanges.push(s),
    });

    interactions.setAutoScale(false);
    assert.equal(interactions.getScaleState().auto, false);

    assert.equal(interactions.setAutoScale(true), true);
    assert.equal(interactions.getScaleState().auto, true);

    interactions.zoomPrice(1.4);
    assert.equal(interactions.getScaleState().auto, false);

    interactions.resetScales();
    assert.equal(interactions.getScaleState().auto, true);
    assert.equal(scaleChanges.length >= 3, true);

    interactions.destroy();
  });
});

test('setLog(true) / setPercent(true) / invert() toggle mutually exclusive scale modes and update getScaleState()', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const interactions = createChartInteractions({ widget, chart, series, container });

    assert.equal(interactions.setLog(true), true);
    let state = interactions.getScaleState();
    assert.equal(state.log, true);
    assert.equal(state.percent, false);

    // Enabling percent must disable log (mutually exclusive)
    assert.equal(interactions.setPercent(true), true);
    state = interactions.getScaleState();
    assert.equal(state.percent, true);
    assert.equal(state.log, false);

    // Enabling log must disable percent (mutually exclusive)
    assert.equal(interactions.setLog(true), true);
    state = interactions.getScaleState();
    assert.equal(state.log, true);
    assert.equal(state.percent, false);

    // invert() toggles without clearing log/percent/auto
    assert.equal(interactions.invert(), true);
    state = interactions.getScaleState();
    assert.equal(state.inverted ?? state.invert, true);
    assert.equal(state.log, true);

    assert.equal(interactions.invert(), false);
    state = interactions.getScaleState();
    assert.equal(state.inverted ?? state.invert, false);

    // resetScales preserves log/percent/invert while restoring auto: true
    interactions.setAutoScale(false);
    interactions.invert();
    interactions.resetScales();
    state = interactions.getScaleState();
    assert.equal(state.auto, true);
    assert.equal(state.log, true);
    assert.equal(state.inverted ?? state.invert, true);

    interactions.destroy();
  });
});

test('scrollToLatest(), zoomTime(factor), panBars(n) update timeScale logical range', () => {
  withMockDocument(() => {
    const { widget, chart, series, timeScale, container } = createMockChartSetup({ barCount: 100 });
    const interactions = createChartInteractions({ widget, chart, series, container });

    const initialRange = timeScale.getVisibleLogicalRange();

    // panBars(-10) shifts visible logical range left
    interactions.panBars(-10);
    const afterPanLeft = timeScale.getVisibleLogicalRange();
    assert.equal(afterPanLeft.from < initialRange.from, true);
    assert.equal(afterPanLeft.to < initialRange.to, true);

    // panBars(5) shifts visible logical range right
    interactions.panBars(5);
    const afterPanRight = timeScale.getVisibleLogicalRange();
    assert.equal(afterPanRight.from > afterPanLeft.from, true);
    assert.equal(afterPanRight.to > afterPanLeft.to, true);

    // zoomTime(> 1) narrows visible bar span (fewer candles in view)
    const spanBeforeZoom = afterPanRight.to - afterPanRight.from;
    interactions.zoomTime(2);
    const afterZoomIn = timeScale.getVisibleLogicalRange();
    const spanAfterZoomIn = afterZoomIn.to - afterZoomIn.from;
    assert.equal(spanAfterZoomIn < spanBeforeZoom || timeScale.options().barSpacing > 8, true);

    // scrollToLatest() moves range back to latest bars
    interactions.panBars(-25);
    const beforeScroll = timeScale.getVisibleLogicalRange();
    interactions.scrollToLatest();
    const afterScroll = timeScale.getVisibleLogicalRange();
    assert.equal(afterScroll.to > beforeScroll.to, true);

    interactions.destroy();
  });
});

test('destroy() cleans up event listeners and injected DOM elements without throwing', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const initialChildCount = container.children.length;

    const interactions = createChartInteractions({ widget, chart, series, container });
    assert.doesNotThrow(() => interactions.destroy());

    // All event listeners on container must be removed
    assert.equal(container.getListenerCount(), 0, 'Expected all container event listeners to be removed');

    // Any injected DOM elements inside container must be cleaned up
    assert.equal(
      container.children.length,
      initialChildCount,
      'Expected injected DOM elements to be removed on destroy()',
    );

    // Calling destroy() again and calling methods after destroy() should be safe no-ops
    assert.doesNotThrow(() => interactions.destroy());
    assert.doesNotThrow(() => {
      interactions.setAutoScale(false);
      interactions.setLog(true);
      interactions.setPercent(true);
      interactions.invert();
      interactions.resetScales();
      interactions.scrollToLatest();
      interactions.zoomTime(1.2);
      interactions.zoomPrice(1.2);
      interactions.panBars(3);
      interactions.panPrice(0.1);
      interactions.getScaleState();
    });
  });
});

test('handles invalid numeric arguments and missing chart/container safely without throwing', () => {
  withMockDocument(() => {
    const empty = createChartInteractions({});
    assert.doesNotThrow(() => {
      empty.setAutoScale(true);
      empty.setLog(true);
      empty.setPercent(true);
      empty.invert();
      empty.resetScales();
      empty.scrollToLatest();
      empty.zoomTime(NaN);
      empty.zoomTime(-1);
      empty.zoomPrice(Infinity);
      empty.zoomPrice(0);
      empty.panBars(NaN);
      empty.panPrice(Infinity);
      empty.getScaleState();
      empty.destroy();
    });
  });
});

test('init sets mousePan: "horizontal" on chart.setNavigationOptions and destroy() restores previous mousePan', () => {
  withMockDocument(() => {
    const { widget, chart, series, container } = createMockChartSetup();
    const navHistory = [];
    let currentMousePan = 'both';
    chart.navigationOptions = () => ({ mousePan: currentMousePan });
    chart.setNavigationOptions = (opts = {}) => {
      navHistory.push({ ...opts });
      if ('mousePan' in opts) {
        currentMousePan = opts.mousePan;
      }
    };

    const interactions = createChartInteractions({ widget, chart, series, container });
    assert.equal(navHistory.length, 1);
    assert.deepEqual(navHistory[0], { mousePan: 'horizontal' });
    assert.equal(currentMousePan, 'horizontal');

    interactions.destroy();
    assert.equal(navHistory.length, 2);
    assert.deepEqual(navHistory[1], { mousePan: 'both' });
    assert.equal(currentMousePan, 'both');
  });
});

test('lostpointercapture resets drag state and cursor cleanly', () => {
  withMockDocument(() => {
    const { widget, chart, series, priceScale, container } = createMockChartSetup();
    chart.plotRect = () => ({ left: 0, top: 0, width: 736, height: 460 });

    const interactions = createChartInteractions({ widget, chart, series, container });
    const initialRange = priceScale.getVisibleRange();

    container.dispatchEvent({
      type: 'pointerdown',
      button: 0,
      pointerId: 7,
      clientX: 760,
      clientY: 200,
      target: container,
      preventDefault() {},
      stopPropagation() {},
    });

    assert.equal(container.style.cursor, 'ns-resize');

    container.dispatchEvent({
      type: 'lostpointercapture',
      pointerId: 7,
    });

    assert.equal(container.style.cursor, '');

    // Subsequent pointermove with same pointerId must be ignored because dragState was cleared
    container.dispatchEvent({
      type: 'pointermove',
      pointerId: 7,
      clientX: 760,
      clientY: 100,
      preventDefault() {},
      stopPropagation() {},
    });

    assert.equal(interactions.getScaleState().auto, true);
    assert.deepEqual(priceScale.getVisibleRange(), initialRange);

    interactions.destroy();
  });
});

test('overlay DOM buttons (.chart-scale-btn, .chart-return-btn, .chart-latest-btn) handle clicks', () => {
  withMockDocument(({ createdElements }) => {
    const { widget, chart, series, timeScale, container } = createMockChartSetup({ barCount: 100 });
    container.ownerDocument = globalThis.document;

    const interactions = createChartInteractions({ widget, chart, series, container });

    const findByClass = (cls) => createdElements.filter((el) => el.className === cls);
    const scaleBtns = findByClass('chart-scale-btn');
    const returnBtns = findByClass('chart-return-btn');
    const latestBtns = findByClass('chart-latest-btn');

    assert.equal(scaleBtns.length, 3);
    assert.equal(returnBtns.length, 1);
    assert.equal(latestBtns.length, 1);

    const btnAuto = scaleBtns.find((el) => el.textContent === 'A');
    const btnLog = scaleBtns.find((el) => el.textContent === 'L');
    const btnPercent = scaleBtns.find((el) => el.textContent === '%');
    const btnReturn = returnBtns[0];
    const btnLatest = latestBtns[0];

    assert.ok(btnAuto && btnLog && btnPercent);

    // Toggle auto scale
    btnAuto.dispatchEvent({ type: 'click', target: btnAuto });
    assert.equal(interactions.getScaleState().auto, false);
    btnAuto.dispatchEvent({ type: 'click', target: btnAuto });
    assert.equal(interactions.getScaleState().auto, true);

    // Toggle log scale
    btnLog.dispatchEvent({ type: 'click', target: btnLog });
    assert.equal(interactions.getScaleState().log, true);
    btnLog.dispatchEvent({ type: 'click', target: btnLog });
    assert.equal(interactions.getScaleState().log, false);

    // Toggle percent scale
    btnPercent.dispatchEvent({ type: 'click', target: btnPercent });
    assert.equal(interactions.getScaleState().percent, true);
    btnPercent.dispatchEvent({ type: 'click', target: btnPercent });
    assert.equal(interactions.getScaleState().percent, false);

    // Latest button calls scrollToLatest()
    interactions.panBars(-25);
    const beforeLatest = timeScale.getVisibleLogicalRange();
    btnLatest.dispatchEvent({ type: 'click', target: btnLatest });
    const afterLatest = timeScale.getVisibleLogicalRange();
    assert.equal(afterLatest.to > beforeLatest.to, true);

    // Return button calls resetScales() and scrollToLatest()
    interactions.setAutoScale(false);
    interactions.panBars(-25);
    const beforeReturn = timeScale.getVisibleLogicalRange();
    btnReturn.dispatchEvent({ type: 'click', target: btnReturn });
    const afterReturn = timeScale.getVisibleLogicalRange();
    assert.equal(interactions.getScaleState().auto, true);
    assert.equal(afterReturn.to > beforeReturn.to, true);

    interactions.destroy();
  });
});

test('Ctrl+wheel calls zoomPrice and prevents default; Shift+wheel calls scrollByPixels and prevents default', () => {
  withMockDocument(() => {
    const { widget, chart, series, timeScale, priceScale, container } = createMockChartSetup();
    chart.plotRect = () => ({ left: 0, top: 0, width: 736, height: 460 });

    const scrollCalls = [];
    timeScale.scrollByPixels = (px) => {
      scrollCalls.push(px);
    };

    const interactions = createChartInteractions({ widget, chart, series, container });
    const beforeRange = priceScale.getVisibleRange();
    const beforeSpan = beforeRange.to - beforeRange.from;

    let ctrlPrevented = false;
    let ctrlStopped = false;
    container.dispatchEvent({
      type: 'wheel',
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      deltaY: -100,
      deltaX: 0,
      clientX: 400,
      clientY: 230,
      preventDefault() {
        ctrlPrevented = true;
      },
      stopPropagation() {
        ctrlStopped = true;
      },
    });

    assert.equal(ctrlPrevented, true);
    assert.equal(ctrlStopped, true);
    assert.equal(interactions.getScaleState().auto, false);
    const afterRange = priceScale.getVisibleRange();
    const afterSpan = afterRange.to - afterRange.from;
    assert.equal(afterSpan < beforeSpan, true, 'Ctrl+wheel up should zoom price in');

    let shiftPrevented = false;
    let shiftStopped = false;
    container.dispatchEvent({
      type: 'wheel',
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
      deltaY: 120,
      deltaX: 0,
      clientX: 400,
      clientY: 230,
      preventDefault() {
        shiftPrevented = true;
      },
      stopPropagation() {
        shiftStopped = true;
      },
    });

    assert.equal(shiftPrevented, true);
    assert.equal(shiftStopped, true);
    assert.deepEqual(scrollCalls, [-120]);

    interactions.destroy();
  });
});

test('dblclick on price axis restores auto: true and dblclick on time axis calls scrollToLatest()', () => {
  withMockDocument(() => {
    const { widget, chart, series, timeScale, container } = createMockChartSetup({ barCount: 100 });
    chart.plotRect = () => ({ left: 0, top: 0, width: 736, height: 460 });

    const interactions = createChartInteractions({ widget, chart, series, container });

    // dblclick on price axis restores auto: true
    interactions.setAutoScale(false);
    assert.equal(interactions.getScaleState().auto, false);

    let priceDblPrevented = false;
    container.dispatchEvent({
      type: 'dblclick',
      clientX: 760,
      clientY: 200,
      target: container,
      preventDefault() {
        priceDblPrevented = true;
      },
      stopPropagation() {},
    });

    assert.equal(priceDblPrevented, true);
    assert.equal(interactions.getScaleState().auto, true);

    // dblclick on time axis (y >= chartHeight - 24 = 476) calls scrollToLatest()
    interactions.panBars(-25);
    const beforeScroll = timeScale.getVisibleLogicalRange();

    let timeDblPrevented = false;
    container.dispatchEvent({
      type: 'dblclick',
      clientX: 400,
      clientY: 485,
      target: container,
      preventDefault() {
        timeDblPrevented = true;
      },
      stopPropagation() {},
    });

    assert.equal(timeDblPrevented, true);
    const afterScroll = timeScale.getVisibleLogicalRange();
    assert.equal(afterScroll.to > beforeScroll.to, true);

    interactions.destroy();
  });
});
