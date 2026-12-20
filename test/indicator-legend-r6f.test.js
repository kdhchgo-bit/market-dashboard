import test from 'node:test';
import assert from 'node:assert/strict';

import { mountIndicatorLegend } from '../src/indicator-legend.js';

function createMockDom({ withMutationObserver = false } = {}) {
  const docListeners = new Map();
  const observerInstances = [];

  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this.disconnected = false;
      this.observed = [];
      observerInstances.push(this);
    }
    observe(target, opts) {
      this.observed.push({ target, opts });
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this._cb([], this);
    }
  }

  function makeClassList(el) {
    const set = new Set();
    return {
      add(...tokens) {
        for (const t of tokens) {
          if (t) set.add(t);
        }
        el._className = Array.from(set).join(' ');
      },
      remove(...tokens) {
        for (const t of tokens) set.delete(t);
        el._className = Array.from(set).join(' ');
      },
      contains(t) {
        return set.has(t);
      },
      _sync(str) {
        set.clear();
        for (const part of String(str || '').split(/\s+/).filter(Boolean)) {
          set.add(part);
        }
      },
    };
  }

  function createElement(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      parentNode: null,
      ownerDocument: null,
      _textContent: '',
      _className: '',
      style: {},
      disabled: false,
      checked: false,
      value: '',
      focused: false,
      get className() {
        return el._className;
      },
      set className(val) {
        el._className = String(val || '');
        el.classList._sync(el._className);
      },
      get textContent() {
        return el._textContent;
      },
      set textContent(val) {
        el._textContent = String(val ?? '');
      },
      set innerHTML(_val) {
        throw new Error('innerHTML must not be used');
      },
      setAttribute(name, value) {
        attrs.set(name, String(value));
        if (name === 'value') el.value = String(value);
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) {
        return attrs.has(name);
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx !== -1) {
          el.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (el.parentNode) {
          el.parentNode.removeChild(el);
        }
      },
      contains(target) {
        if (!target) return false;
        if (target === el) return true;
        return el.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(event) {
        const ev = event || {};
        if (!ev.target) ev.target = el;
        if (!ev.currentTarget) ev.currentTarget = el;
        if (!ev.preventDefault) ev.preventDefault = () => {};
        if (!ev.stopPropagation) ev.stopPropagation = () => {};
        for (const fn of Array.from(listeners.get(ev.type) || [])) {
          fn(ev);
        }
      },
      click() {
        el.dispatchEvent({ type: 'click', target: el, currentTarget: el });
      },
      focus() {
        el.focused = true;
        doc.activeElement = el;
      },
      querySelector(selector) {
        return findFirst(el, selector);
      },
      querySelectorAll(selector) {
        return findAll(el, selector);
      },
    };
    el.classList = makeClassList(el);
    el.ownerDocument = doc;
    return el;
  }

  function matchesSelector(el, selector) {
    if (!el || typeof selector !== 'string') return false;
    if (selector.startsWith('.')) {
      const classes = selector.slice(1).split('.').filter(Boolean);
      return classes.every((c) => el.classList.contains(c));
    }
    const attrMatch = selector.match(/^([a-z0-9*]+)?\[([^\]]+)\]$/i);
    if (attrMatch) {
      const tag = attrMatch[1];
      const attrExpr = attrMatch[2];
      if (tag && tag !== '*' && el.tagName !== tag.toUpperCase()) return false;
      const eqIdx = attrExpr.indexOf('=');
      if (eqIdx === -1) return el.hasAttribute(attrExpr);
      const name = attrExpr.slice(0, eqIdx).trim();
      const val = attrExpr.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      return el.getAttribute(name) === val;
    }
    return el.tagName === selector.toUpperCase();
  }

  function findAll(root, selector, out = []) {
    for (const child of root.children) {
      if (matchesSelector(child, selector)) out.push(child);
      findAll(child, selector, out);
    }
    return out;
  }

  function findFirst(root, selector) {
    for (const child of root.children) {
      if (matchesSelector(child, selector)) return child;
      const nested = findFirst(child, selector);
      if (nested) return nested;
    }
    return null;
  }

  const doc = {
    activeElement: null,
    head: null,
    body: null,
    defaultView: withMutationObserver ? { MutationObserver: MockMutationObserver } : {},
    createElement,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const ev = event || {};
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      for (const fn of Array.from(docListeners.get(ev.type) || [])) {
        fn(ev);
      }
    },
    docListenerCount(type) {
      return docListeners.get(type)?.size || 0;
    },
    _observers: observerInstances,
  };

  doc.head = createElement('head');
  doc.body = createElement('body');
  return doc;
}

function createEventEmitter() {
  const map = new Map();
  return {
    on(event, fn) {
      if (!map.has(event)) map.set(event, new Set());
      map.get(event).add(fn);
      return () => map.get(event)?.delete(fn);
    },
    off(event, fn) {
      map.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of Array.from(map.get(event) || [])) {
        fn(payload);
      }
    },
    listenerCount(event) {
      return map.get(event)?.size || 0;
    },
  };
}

function createMockWidget({ indicators = [], interval = '15m', root = null } = {}) {
  const chartEmitter = createEventEmitter();
  const widgetEmitter = createEventEmitter();
  let currentInterval = interval;
  const addedAlerts = [];

  return {
    root,
    alerts: {
      add(input) {
        addedAlerts.push(input);
        return { id: `alert-${addedAlerts.length}`, ...input };
      },
    },
    addedAlerts,
    interval(next) {
      if (next !== undefined) {
        currentInterval = next;
        widgetEmitter.emit('interval', next);
      }
      return currentInterval;
    },
    on: widgetEmitter.on,
    off: widgetEmitter.off,
    listenerCount: widgetEmitter.listenerCount,
    chart: {
      indicators: () => [...indicators],
      on: chartEmitter.on,
      off: chartEmitter.off,
      listenerCount: chartEmitter.listenerCount,
    },
  };
}

function makeIndicator({ id = 'rsi-1', title = 'RSI', plots = [{ key: 'rsi', values: [42.5] }] } = {}) {
  let visible = true;
  return {
    id,
    title,
    plots,
    setVisible(v) {
      visible = Boolean(v);
    },
    isVisible() {
      return visible;
    },
  };
}

test('More menu: 알림 추가... falls back to openAlertDialog when widget.openAlertEditor is absent', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const modalContainer = doc.createElement('div');
  const rsi = makeIndicator({
    id: 'rsi-99',
    title: 'RSI (14)',
    plots: [{ key: 'rsi_line', values: [31.2, 68.4] }],
  });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend = mountIndicatorLegend(widget, { doc, container, modalContainer });
  legend.element.querySelector('.il-btn-more').click();

  const addAlertBtn = legend.element
    .querySelectorAll('[role="menuitem"]')
    .find((b) => b.textContent === '알림 추가...');
  assert.ok(addAlertBtn);
  addAlertBtn.click();

  const dialog = modalContainer.querySelector('.iad-dialog');
  assert.ok(dialog, 'openAlertDialog should mount .iad-dialog inside modalContainer');
  const badge = dialog.querySelector('.iad-source-badge');
  assert.ok(badge, 'source badge should be rendered');
  assert.match(badge.querySelector('.iad-source-kind')?.textContent || '', /RSI \(14\)/);

  const saveBtn = dialog.querySelector('.iad-btn-primary');
  assert.ok(saveBtn);
  saveBtn.click();

  assert.equal(widget.addedAlerts.length, 1);
  assert.equal(widget.addedAlerts[0].source.kind, 'indicator');
  assert.equal(widget.addedAlerts[0].source.instanceId, 'rsi-99');
  assert.equal(widget.addedAlerts[0].source.plotKey, 'rsi_line');

  // Re-open and verify legend.destroy() cleans up active alert dialog
  legend.element.querySelector('.il-btn-more').click();
  legend.element
    .querySelectorAll('[role="menuitem"]')
    .find((b) => b.textContent === '알림 추가...')
    .click();
  assert.ok(modalContainer.querySelector('.iad-dialog'));

  legend.destroy();
  assert.equal(modalContainer.querySelector('.iad-dialog'), null);
});

test('attaches indicator settings visibility tab via MutationObserver and cleans up on destroy', () => {
  const doc = createMockDom({ withMutationObserver: true });
  const root = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  root.appendChild(layer);

  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi], interval: '15m', root });

  const visChanges = [];
  const legend = mountIndicatorLegend(widget, {
    doc,
    container: root,
    onVisibilityChange: (state) => visChanges.push(state),
  });

  assert.equal(doc._observers.length, 1);
  assert.equal(doc._observers[0].disconnected, false);

  // Simulate openalgo-charts indicator settings dialog appearing in .oac-layer
  const dialog = doc.createElement('div');
  dialog.className = 'oac-dialog oac-indset';
  dialog.setAttribute('data-instance-id', 'rsi-1');
  const body = doc.createElement('div');
  body.className = 'oac-dialog__body';
  const pane = doc.createElement('div');
  pane.className = 'oac-indset__pane';
  body.appendChild(pane);
  dialog.appendChild(body);
  layer.appendChild(dialog);

  doc._observers[0].trigger();

  const tabs = dialog.querySelector('.oac-tabs');
  assert.ok(tabs, 'visibility tab bar should be injected into .oac-indset');
  const visTabBtn = tabs
    .querySelectorAll('button')
    .find((b) => b.textContent === '표시');
  assert.ok(visTabBtn, '표시 tab button should exist');
  visTabBtn.click();

  const allCb = dialog.querySelector('input[data-iv-all="true"]');
  assert.ok(allCb);
  allCb.checked = false;
  allCb.dispatchEvent({ type: 'change' });

  for (const cb of dialog.querySelectorAll('input[data-interval]')) {
    cb.checked = cb.getAttribute('data-interval') === '1h';
    cb.dispatchEvent({ type: 'change' });
  }

  assert.equal(rsi.isVisible(), false, 'indicator should hide on 15m when rule is 1h only');
  assert.ok(visChanges.length >= 1);
  assert.deepEqual(legend.exportVisibilityState().rules['rsi-1'], {
    mode: 'intervals',
    intervals: ['1h'],
  });

  legend.destroy();
  assert.equal(doc._observers[0].disconnected, true);
  assert.equal(widget.chart.listenerCount('objects:change'), 0);
  assert.equal(widget.chart.listenerCount('indicatorRemoved'), 0);
  assert.equal(widget.chart.listenerCount('state:restore:end'), 0);
  assert.equal(widget.listenerCount('interval'), 0);
  assert.equal(doc.docListenerCount('click'), 0);
  assert.equal(doc.docListenerCount('keydown'), 0);
});

test('prevents .il-legend from overlapping .oac-topbar by mounting inside .oac-chart or offsetting top', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const topbar = doc.createElement('div');
  topbar.className = 'oac-topbar';
  const chartArea = doc.createElement('div');
  chartArea.className = 'oac-chart';
  container.appendChild(topbar);
  container.appendChild(chartArea);

  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend1 = mountIndicatorLegend(widget, { doc, container });
  assert.equal(legend1.element.parentNode, chartArea, 'mounts inside .oac-chart when .oac-topbar exists');
  assert.equal(legend1.element.classList.contains('il-legend--below-topbar'), false);
  legend1.destroy();

  // Without .oac-chart, but with .oac-topbar -> adds .il-legend--below-topbar (top: 46px)
  const containerNoChart = doc.createElement('div');
  const topbarOnly = doc.createElement('div');
  topbarOnly.className = 'oac-topbar';
  containerNoChart.appendChild(topbarOnly);

  const legend2 = mountIndicatorLegend(widget, { doc, container: containerNoChart });
  assert.equal(legend2.element.parentNode, containerNoChart);
  assert.equal(legend2.element.classList.contains('il-legend--below-topbar'), true);
  const styleEl = doc.head.querySelector('style[data-indicator-legend-style="1"]');
  assert.match(styleEl.textContent, /\.il-legend\.il-legend--below-topbar\s*\{\s*top:\s*46px;/);
  legend2.destroy();
});
