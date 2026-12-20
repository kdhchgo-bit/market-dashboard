import test from 'node:test';
import assert from 'node:assert/strict';

import {
  INDICATOR_TEMPLATES_STORAGE_KEY,
  mountIndicatorLegend,
} from '../src/indicator-legend.js';

function createMockDom() {
  const docListeners = new Map();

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
      _textContent: '',
      _className: '',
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
        if (!ev.preventDefault) ev.preventDefault = () => {};
        if (!ev.stopPropagation) ev.stopPropagation = () => {};
        for (const fn of Array.from(listeners.get(ev.type) || [])) {
          fn(ev);
        }
      },
      click() {
        el.dispatchEvent({ type: 'click', target: el });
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
      listenerCount(type) {
        return listeners.get(type)?.size || 0;
      },
    };
    el.classList = makeClassList(el);
    return el;
  }

  function matchesSelector(el, selector) {
    if (!el || typeof selector !== 'string') return false;
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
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

function createMockStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    _raw: store,
  };
}

function createMockWidget({ indicators = [], interval = '15m' } = {}) {
  const chartEmitter = createEventEmitter();
  const widgetEmitter = createEventEmitter();
  let currentInterval = interval;
  let items = [...indicators];

  const calls = {
    openIndicatorSettings: [],
    openAlertEditor: [],
    moveIndicator: [],
    addIndicator: [],
    removeIndicator: [],
  };

  const chart = {
    indicators: () => items,
    setIndicators(next) {
      items = next;
    },
    on: chartEmitter.on,
    off: chartEmitter.off,
    emit: chartEmitter.emit,
    listenerCount: chartEmitter.listenerCount,
    moveIndicator(id, targetPane) {
      calls.moveIndicator.push({ id, targetPane });
    },
    addIndicator(indicatorId, settings) {
      calls.addIndicator.push({ indicatorId, settings });
    },
    removeIndicator(id) {
      calls.removeIndicator.push(id);
      items = items.filter((i) => i.id !== id);
    },
  };

  const widget = {
    chart,
    context: { name: 'mock-context' },
    interval: () => currentInterval,
    setInterval(next) {
      currentInterval = next;
      widgetEmitter.emit('interval', next);
    },
    on: widgetEmitter.on,
    off: widgetEmitter.off,
    emit: widgetEmitter.emit,
    listenerCount: widgetEmitter.listenerCount,
    openIndicatorSettings(id) {
      calls.openIndicatorSettings.push(id);
    },
    openAlertEditor(payload) {
      calls.openAlertEditor.push(payload);
    },
    calls,
  };

  return widget;
}

function makeIndicator({
  id = 'ind-1',
  indicatorId = 'rsi',
  title = 'RSI',
  settings = { length: 14 },
  paneIndex = 1,
  plots = [{ key: 'rsi', values: [{ value: 42.5 }, { value: 68.3 }] }],
} = {}) {
  let visible = true;
  let currentSettings = { ...settings };
  const visibilityCalls = [];
  return {
    id,
    indicatorId,
    title,
    paneIndex,
    plots,
    settings: () => ({ ...currentSettings }),
    setSettings(next) {
      currentSettings = { ...next };
    },
    setVisible(v) {
      visible = Boolean(v);
      visibilityCalls.push(visible);
    },
    isVisible: () => visible,
    visibilityCalls,
  };
}

test('injects style with textContent (zero innerHTML) and renders indicator rows with aria-labels', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const rsi = makeIndicator({ id: 'rsi-1', indicatorId: 'rsi', title: 'RSI', settings: { length: 14 } });
  const macd = makeIndicator({
    id: 'macd-1',
    indicatorId: 'macd',
    title: 'MACD',
    settings: { fast: 12, slow: 26, signal: 9 },
  });
  const widget = createMockWidget({ indicators: [rsi, macd] });

  const legend = mountIndicatorLegend(widget, { doc, container });

  const styleEl = doc.head.querySelector('style[data-indicator-legend-style="1"]');
  assert.ok(styleEl, 'style tag injected into head');
  assert.ok(styleEl.textContent.includes('.il-legend'));

  const rows = legend.element.querySelectorAll('.il-row');
  assert.equal(rows.length, 2);

  assert.equal(rows[0].querySelector('.il-title').textContent, 'RSI');
  assert.equal(rows[0].querySelector('.il-inputs').textContent, '14');
  assert.equal(rows[1].querySelector('.il-title').textContent, 'MACD');
  assert.equal(rows[1].querySelector('.il-inputs').textContent, '12, 26, 9');

  const eyeBtn = rows[0].querySelector('.il-btn-eye');
  const settingsBtn = rows[0].querySelector('.il-btn-settings');
  const moreBtn = rows[0].querySelector('.il-btn-more');

  assert.equal(eyeBtn.getAttribute('aria-label'), 'RSI 숨기기');
  assert.equal(eyeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(settingsBtn.getAttribute('aria-label'), 'RSI 설정');
  assert.equal(moreBtn.getAttribute('aria-label'), 'RSI 더보기');
  assert.equal(moreBtn.getAttribute('aria-haspopup'), 'menu');
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');

  legend.destroy();
});

test('eye button toggles manualHidden, updates visibility via applyIndicatorVisibility, and reflects aria-pressed', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend = mountIndicatorLegend(widget, { doc, container });

  let eyeBtn = legend.element.querySelector('.il-btn-eye');
  assert.equal(eyeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(rsi.isVisible(), true);

  eyeBtn.click();
  assert.equal(rsi.isVisible(), false);
  eyeBtn = legend.element.querySelector('.il-btn-eye');
  assert.equal(eyeBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(eyeBtn.getAttribute('aria-label'), 'RSI 표시');
  assert.ok(legend.element.querySelector('.il-row').classList.contains('il-row--hidden'));

  eyeBtn.click();
  assert.equal(rsi.isVisible(), true);
  eyeBtn = legend.element.querySelector('.il-btn-eye');
  assert.equal(eyeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(eyeBtn.getAttribute('aria-label'), 'RSI 숨기기');

  legend.destroy();
});

test('settings button calls widget.openIndicatorSettings or mountIndicatorSettings fallback', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend = mountIndicatorLegend(widget, { doc, container });
  legend.element.querySelector('.il-btn-settings').click();
  assert.deepEqual(widget.calls.openIndicatorSettings, ['rsi-1']);
  legend.destroy();

  // Fallback to mountIndicatorSettings when widget.openIndicatorSettings is absent
  const widgetNoOpen = createMockWidget({ indicators: [rsi] });
  delete widgetNoOpen.openIndicatorSettings;
  const fallbackCalls = [];
  const legend2 = mountIndicatorLegend(widgetNoOpen, {
    doc,
    container,
    mountIndicatorSettings(ctx, anchor, opts) {
      fallbackCalls.push({ ctx, anchor, opts });
    },
  });
  const btn = legend2.element.querySelector('.il-btn-settings');
  btn.click();
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackCalls[0].ctx, widgetNoOpen.context);
  assert.equal(fallbackCalls[0].anchor, btn);
  assert.deepEqual(fallbackCalls[0].opts, { instanceId: 'rsi-1' });
  legend2.destroy();
});

test('More menu: 알림 추가... prefills alert editor with indicator id, firstPlotKey, and lastValue', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const rsi = makeIndicator({
    id: 'rsi-42',
    title: 'RSI',
    plots: [{ key: 'rsi_line', values: [30.1, 71.4] }],
  });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend = mountIndicatorLegend(widget, { doc, container });
  legend.element.querySelector('.il-btn-more').click();

  const menu = legend.element.querySelector('[role="menu"]');
  assert.ok(menu, 'menu should open');
  const items = menu.querySelectorAll('[role="menuitem"]');
  const addAlertBtn = items.find((b) => b.textContent === '알림 추가...');
  assert.ok(addAlertBtn);
  addAlertBtn.click();

  assert.deepEqual(widget.calls.openAlertEditor, [
    { kind: 'indicator', instanceId: 'rsi-42', plotKey: 'rsi_line', value: 71.4 },
  ]);

  // Also test options.onAddAlert override
  const customAlerts = [];
  const legend2 = mountIndicatorLegend(widget, {
    doc,
    container,
    onAddAlert: (payload) => customAlerts.push(payload),
  });
  legend2.element.querySelector('.il-btn-more').click();
  legend2.element
    .querySelectorAll('[role="menuitem"]')
    .find((b) => b.textContent === '알림 추가...')
    .click();
  assert.equal(customAlerts.length, 1);
  assert.equal(customAlerts[0].instanceId, 'rsi-42');

  legend.destroy();
  legend2.destroy();
});

test('More menu: 주기별 표시 설정... opens timeframe modal and updates interval visibility', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const modalContainer = doc.createElement('div');
  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi], interval: '15m' });

  const legend = mountIndicatorLegend(widget, { doc, container, modalContainer });
  legend.element.querySelector('.il-btn-more').click();
  legend.element
    .querySelectorAll('[role="menuitem"]')
    .find((b) => b.textContent === '주기별 표시 설정...')
    .click();

  const dialog = modalContainer.querySelector('[role="dialog"]');
  assert.ok(dialog, 'timeframe visibility modal should open');

  const allCb = dialog.querySelector('input[data-iv-all="true"]');
  allCb.checked = false;
  allCb.dispatchEvent({ type: 'change' });

  for (const cb of dialog.querySelectorAll('input[data-interval]')) {
    cb.checked = cb.getAttribute('data-interval') === '1h';
  }
  dialog.querySelector('.iv-btn-save').click();

  // Current interval is 15m -> hidden by rule
  assert.equal(rsi.isVisible(), false);

  // Switch interval to 1h -> becomes visible
  widget.setInterval('1h');
  assert.equal(rsi.isVisible(), true);

  legend.destroy();
});

test('More menu: move pane, duplicate, template save/apply, and remove actions', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const storage = createMockStorage();
  const rsi = makeIndicator({
    id: 'rsi-1',
    indicatorId: 'rsi',
    title: 'RSI',
    paneIndex: 1,
    settings: { length: 14 },
  });
  const widget = createMockWidget({ indicators: [rsi] });

  const legend = mountIndicatorLegend(widget, { doc, container, storage });

  function clickMenuItem(label) {
    legend.element.querySelector('.il-btn-more').click();
    const btn = legend.element
      .querySelectorAll('[role="menuitem"]')
      .find((b) => b.textContent === label);
    assert.ok(btn, `menu item "${label}" should exist`);
    btn.click();
  }

  clickMenuItem('위 창으로 이동');
  clickMenuItem('아래 창으로 이동');
  clickMenuItem('새 창으로 이동');
  assert.deepEqual(widget.calls.moveIndicator, [
    { id: 'rsi-1', targetPane: 0 },
    { id: 'rsi-1', targetPane: 2 },
    { id: 'rsi-1', targetPane: 'new' },
  ]);

  clickMenuItem('복제');
  assert.deepEqual(widget.calls.addIndicator, [
    { indicatorId: 'rsi', settings: { length: 14 } },
  ]);

  // Save template, mutate settings, then apply template
  clickMenuItem('템플릿 저장');
  const saved = JSON.parse(storage.getItem(INDICATOR_TEMPLATES_STORAGE_KEY));
  assert.deepEqual(saved.rsi.settings, { length: 14 });

  rsi.setSettings({ length: 21 });
  assert.deepEqual(rsi.settings(), { length: 21 });

  clickMenuItem('템플릿 적용');
  assert.deepEqual(rsi.settings(), { length: 14 });

  clickMenuItem('삭제');
  assert.deepEqual(widget.calls.removeIndicator, ['rsi-1']);
  assert.equal(legend.element.querySelectorAll('.il-row').length, 0);

  legend.destroy();
});

test('More menu disables 위 창으로 이동 on pane 0 and supports keyboard navigation', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const ema = makeIndicator({ id: 'ema-1', title: 'EMA', paneIndex: 0 });
  const widget = createMockWidget({ indicators: [ema] });

  const legend = mountIndicatorLegend(widget, { doc, container });
  const moreBtn = legend.element.querySelector('.il-btn-more');
  moreBtn.click();

  const menu = legend.element.querySelector('[role="menu"]');
  const moveUpBtn = menu
    .querySelectorAll('[role="menuitem"]')
    .find((b) => b.textContent === '위 창으로 이동');
  assert.equal(moveUpBtn.disabled, true);
  assert.equal(moveUpBtn.getAttribute('aria-disabled'), 'true');

  // Escape closes menu and restores focus to More button
  menu.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(legend.element.querySelector('[role="menu"]'), null);
  assert.equal(doc.activeElement, moreBtn);

  legend.destroy();
});

test('exportVisibilityState / importVisibilityState and chart event sync + destroy cleanup', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const rsi = makeIndicator({ id: 'rsi-1', title: 'RSI' });
  const widget = createMockWidget({ indicators: [rsi], interval: '15m' });

  const legend = mountIndicatorLegend(widget, { doc, container });
  legend.importVisibilityState({
    manualHidden: ['rsi-1'],
    rules: { 'rsi-1': { mode: 'intervals', intervals: ['15m', '1h'] } },
  });

  assert.equal(rsi.isVisible(), false);
  const exported = legend.exportVisibilityState();
  assert.deepEqual(exported.manualHidden, ['rsi-1']);
  assert.deepEqual(exported.rules['rsi-1'], { mode: 'intervals', intervals: ['15m', '1h'] });

  // Chart objects:change updates rows
  const sma = makeIndicator({ id: 'sma-1', title: 'SMA', settings: { length: 50 } });
  widget.chart.setIndicators([rsi, sma]);
  widget.chart.emit('objects:change');
  assert.equal(legend.element.querySelectorAll('.il-row').length, 2);

  // Chart indicatorRemoved updates rows
  widget.chart.setIndicators([rsi]);
  widget.chart.emit('indicatorRemoved', { id: 'sma-1' });
  assert.equal(legend.element.querySelectorAll('.il-row').length, 1);

  legend.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(widget.chart.listenerCount('objects:change'), 0);
  assert.equal(widget.chart.listenerCount('indicatorRemoved'), 0);
  assert.equal(widget.chart.listenerCount('state:restore:end'), 0);
  assert.equal(widget.listenerCount('interval'), 0);
  assert.equal(doc.docListenerCount('click'), 0);
  assert.equal(doc.docListenerCount('keydown'), 0);
});
