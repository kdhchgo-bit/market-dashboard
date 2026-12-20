import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAlertsDocument } from 'openalgo-charts';
import 'openalgo-charts/indicators';

import { mountIndicatorLegend } from '../src/indicator-legend.js';
import {
  attachIndicatorSettingsVisibilityTab,
  mountTimeframeVisibilityModal,
  applyIndicatorVisibility,
} from '../src/indicator-visibility.js';
import { openAlertDialog, buildAlertInput } from '../src/indicator-alert-dialog.js';

function createE2eMockDom() {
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

  function matchesSimpleSelector(el, part) {
    if (!el || !part) return false;
    let remaining = part.trim();
    if (!remaining) return false;

    const attrMatches = [];
    remaining = remaining.replace(/\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g, (_, name, v1, v2, v3) => {
      attrMatches.push({ name: name.trim(), value: v1 ?? v2 ?? v3 ?? null });
      return '';
    });

    const classMatches = [];
    remaining = remaining.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls) => {
      classMatches.push(cls);
      return '';
    });

    const idMatches = [];
    remaining = remaining.replace(/#([a-zA-Z0-9_-]+)/g, (_, id) => {
      idMatches.push(id);
      return '';
    });

    if (remaining && el.tagName !== remaining.toUpperCase()) {
      return false;
    }
    for (const id of idMatches) {
      if (el.id !== id) return false;
    }
    for (const cls of classMatches) {
      if (!el.classList.contains(cls)) return false;
    }
    for (const { name, value } of attrMatches) {
      if (!el.hasAttribute(name)) return false;
      if (value !== null && el.getAttribute(name) !== value) return false;
    }
    return true;
  }

  function queryAllInSubtree(root, selector) {
    const parts = String(selector).trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return [];
    const results = [];

    function walk(node, depth) {
      for (const child of node.children || []) {
        if (matchesSimpleSelector(child, parts[depth])) {
          if (depth === parts.length - 1) {
            results.push(child);
          } else {
            walk(child, depth + 1);
          }
        }
        walk(child, depth);
      }
    }

    walk(root, 0);
    return results;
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
      style: {},
      dataset: {},
      disabled: false,
      hidden: false,
      checked: false,
      selected: false,
      value: '',
      tabIndex: 0,
      focused: false,
      get ownerDocument() {
        return doc;
      },
      get id() {
        return attrs.get('id') || '';
      },
      set id(val) {
        attrs.set('id', String(val));
      },
      get className() {
        return el._className;
      },
      set className(val) {
        el._className = String(val || '');
        el.classList._sync(el._className);
      },
      get textContent() {
        return el._textContent + el.children.map((c) => c.textContent).join('');
      },
      set textContent(val) {
        el._textContent = String(val ?? '');
        el.children = [];
      },
      set innerHTML(_val) {
        throw new Error('innerHTML must not be used');
      },
      setAttribute(name, value) {
        const str = String(value);
        attrs.set(name, str);
        if (name === 'class') el.className = str;
        if (name === 'value') el.value = str;
        if (name === 'tabindex') el.tabIndex = Number(str);
        if (name.startsWith('data-')) {
          const camel = name
            .slice(5)
            .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = str;
        }
      },
      getAttribute(name) {
        if (name === 'class') return el._className;
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) {
        if (name === 'class') return el._className.length > 0;
        return attrs.has(name);
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        if (el.tagName === 'SELECT' && child.selected) {
          el.value = child.value;
        }
        return child;
      },
      insertBefore(child, refNode) {
        child.parentNode = el;
        const idx = el.children.indexOf(refNode);
        if (idx === -1) {
          el.children.push(child);
        } else {
          el.children.splice(idx, 0, child);
        }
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
        const evt = {
          type: event?.type || 'click',
          target: el,
          currentTarget: el,
          preventDefault() {},
          stopPropagation() {},
          ...event,
        };
        for (const fn of [...(listeners.get(evt.type) ?? [])]) {
          fn(evt);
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
        return queryAllInSubtree(el, selector)[0] || null;
      },
      querySelectorAll(selector) {
        return queryAllInSubtree(el, selector);
      },
    };
    el.classList = makeClassList(el);
    return el;
  }

  const head = createElement('head');
  const body = createElement('body');
  const documentElement = createElement('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const doc = {
    head,
    body,
    documentElement,
    activeElement: null,
    defaultView: { MutationObserver: MockMutationObserver },
    createElement,
    querySelector(selector) {
      return documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return documentElement.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) {
        fn(event);
      }
    },
  };

  return {
    doc,
    MutationObserver: MockMutationObserver,
    triggerObservers() {
      for (const obs of observerInstances) {
        obs.trigger();
      }
    },
  };
}

function createEmitter() {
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
      for (const fn of [...(map.get(event) ?? [])]) {
        fn(payload);
      }
    },
  };
}

function createMockIndicator({
  id = 'rsi_1',
  indicatorId = 'rsi',
  title = 'RSI',
  settings = { length: 14 },
  values = { rsi: [42.1, 61.85] },
} = {}) {
  let visible = true;
  return {
    id,
    indicatorId,
    title,
    settings,
    values() {
      return values;
    },
    setVisible(next) {
      visible = Boolean(next);
    },
    isVisible() {
      return visible;
    },
  };
}

function createMockWidget(doc, { initialInterval = '1h' } = {}) {
  const widgetEmitter = createEmitter();
  const chartEmitter = createEmitter();
  const indicatorList = [];
  const addedAlerts = [];
  let currentInterval = initialInterval;

  const root = doc.createElement('div');
  root.className = 'oac-root';
  const topbar = doc.createElement('div');
  topbar.className = 'oac-topbar';
  const chartArea = doc.createElement('div');
  chartArea.className = 'oac-chart';
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';

  root.appendChild(topbar);
  root.appendChild(chartArea);
  root.appendChild(layer);
  doc.body.appendChild(root);

  const chart = {
    indicators() {
      return [...indicatorList];
    },
    addIndicatorInstance(inst) {
      indicatorList.push(inst);
      chartEmitter.emit('objects:change');
      return inst;
    },
    on: chartEmitter.on,
    off: chartEmitter.off,
    emit: chartEmitter.emit,
  };

  const widget = {
    root,
    chart,
    interval() {
      return currentInterval;
    },
    setInterval(next) {
      currentInterval = next;
      widgetEmitter.emit('interval', next);
    },
    on: widgetEmitter.on,
    off: widgetEmitter.off,
    alerts: {
      add(alertInput) {
        addedAlerts.push(alertInput);
        return { id: `alert-${addedAlerts.length}`, ...alertInput };
      },
      list() {
        return [...addedAlerts];
      },
    },
    openIndicatorSettings(instanceId) {
      const dialog = doc.createElement('div');
      dialog.className = 'oac-dialog oac-indset';
      dialog.setAttribute('data-instance-id', instanceId);

      const body = doc.createElement('div');
      body.className = 'oac-dialog__body';

      const pane = doc.createElement('div');
      pane.className = 'oac-indset__pane';
      pane.textContent = `Settings for ${instanceId}`;

      const okBtn = doc.createElement('button');
      okBtn.className = 'oac-btn oac-btn--primary';
      okBtn.textContent = 'OK';

      body.appendChild(pane);
      body.appendChild(okBtn);
      dialog.appendChild(body);
      layer.appendChild(dialog);
      return dialog;
    },
  };

  return { widget, chart, layer, addedAlerts };
}

test('E2E 1: Adding an indicator renders it in legend with Eye/Gear/More buttons and aria-labels', () => {
  const { doc } = createE2eMockDom();
  const { widget, chart } = createMockWidget(doc);

  const legend = mountIndicatorLegend(widget, { doc, modalContainer: doc.body });
  assert.equal(legend.element.getAttribute('role'), 'region');
  assert.equal(legend.element.getAttribute('aria-label'), '지표 범례');
  assert.equal(legend.element.querySelectorAll('.il-row').length, 0);

  const rsi = createMockIndicator({
    id: 'rsi_1',
    indicatorId: 'rsi',
    title: 'RSI',
    settings: { length: 14 },
    values: { rsi: [50.0, 61.85] },
  });
  chart.addIndicatorInstance(rsi);

  const rows = legend.element.querySelectorAll('.il-row');
  assert.equal(rows.length, 1);

  const row = rows[0];
  assert.equal(row.querySelector('.il-title').textContent, 'RSI');
  assert.equal(row.querySelector('.il-inputs').textContent, '14');
  assert.equal(row.querySelector('.il-value').textContent, '61.85');

  const eyeBtn = row.querySelector('.il-btn-eye');
  const gearBtn = row.querySelector('.il-btn-settings');
  const moreBtn = row.querySelector('.il-btn-more');

  assert.ok(eyeBtn);
  assert.ok(gearBtn);
  assert.ok(moreBtn);
  assert.equal(eyeBtn.getAttribute('aria-label'), 'RSI 숨기기');
  assert.equal(eyeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(gearBtn.getAttribute('aria-label'), 'RSI 설정');
  assert.equal(moreBtn.getAttribute('aria-label'), 'RSI 더보기');
  assert.equal(moreBtn.getAttribute('aria-haspopup'), 'menu');
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');

  legend.destroy();
});

test('E2E 2: Eye hides/shows without removing indicator, and exportVisibilityState/importVisibilityState round-trips it', () => {
  const { doc } = createE2eMockDom();
  const { widget, chart } = createMockWidget(doc);
  const rsi = createMockIndicator({ id: 'rsi_1', title: 'RSI' });
  chart.addIndicatorInstance(rsi);

  const legend = mountIndicatorLegend(widget, { doc, modalContainer: doc.body });
  const getEyeBtn = () => legend.element.querySelector('.il-btn-eye');
  const getRow = () => legend.element.querySelector('.il-row');

  // Hide via Eye button
  getEyeBtn().click();
  assert.equal(chart.indicators().length, 1);
  assert.equal(legend.element.querySelectorAll('.il-row').length, 1);
  assert.equal(rsi.isVisible(), false);
  assert.equal(getRow().classList.contains('il-row--hidden'), true);
  assert.equal(getEyeBtn().getAttribute('aria-label'), 'RSI 표시');
  assert.equal(getEyeBtn().getAttribute('aria-pressed'), 'true');

  const exported = legend.exportVisibilityState();
  assert.deepEqual(exported.manualHidden, ['rsi_1']);

  // Show via Eye button
  getEyeBtn().click();
  assert.equal(rsi.isVisible(), true);
  assert.equal(getRow().classList.contains('il-row--hidden'), false);
  assert.equal(getEyeBtn().getAttribute('aria-label'), 'RSI 숨기기');
  assert.equal(getEyeBtn().getAttribute('aria-pressed'), 'false');

  // Round-trip via importVisibilityState
  legend.importVisibilityState(exported);
  assert.equal(rsi.isVisible(), false);
  assert.equal(getRow().classList.contains('il-row--hidden'), true);
  assert.equal(getEyeBtn().getAttribute('aria-pressed'), 'true');
  assert.deepEqual(legend.exportVisibilityState(), exported);

  legend.destroy();
});

test('E2E 3: Gear opens settings, attachIndicatorSettingsVisibilityTab injects "표시" tab, and updates interval visibility', () => {
  const { doc, triggerObservers } = createE2eMockDom();
  const { widget, chart, layer } = createMockWidget(doc, { initialInterval: '1h' });
  const rsi = createMockIndicator({ id: 'rsi_1', title: 'RSI' });
  chart.addIndicatorInstance(rsi);

  const legend = mountIndicatorLegend(widget, { doc, modalContainer: doc.body });

  // Click Gear button to open settings dialog in .oac-layer
  const gearBtn = legend.element.querySelector('.il-btn-settings');
  gearBtn.click();

  const dialog = layer.querySelector('.oac-dialog.oac-indset');
  assert.ok(dialog);

  // MutationObserver fires -> attachIndicatorSettingsVisibilityTab injects "표시" tab
  triggerObservers();

  const visTab = dialog.querySelector('button[data-tab="visibility"]');
  assert.ok(visTab);
  assert.equal(visTab.textContent, '표시');
  assert.equal(visTab.getAttribute('aria-selected'), 'false');

  // Switch to "표시" tab
  visTab.click();
  assert.equal(visTab.getAttribute('aria-selected'), 'true');
  const settingsPane = dialog.querySelector('.oac-indset__pane');
  const visPane = dialog.querySelector('.iv-indset-pane');
  assert.equal(settingsPane.hidden, true);
  assert.equal(visPane.hidden, false);

  // Uncheck '1h' interval -> current interval is '1h' so indicator becomes hidden
  const cb1h = visPane.querySelector('input[data-interval="1h"]');
  assert.ok(cb1h);
  cb1h.checked = false;
  cb1h.dispatchEvent({ type: 'change' });

  assert.equal(rsi.isVisible(), false);
  const state = legend.exportVisibilityState();
  assert.equal(state.rules.rsi_1.mode, 'intervals');
  assert.equal(state.rules.rsi_1.intervals.includes('1h'), false);
  assert.equal(state.rules.rsi_1.intervals.includes('1d'), true);

  // Switching chart interval to '1d' makes indicator visible again
  widget.setInterval('1d');
  assert.equal(rsi.isVisible(), true);

  // Switching back to '1h' hides it again
  widget.setInterval('1h');
  assert.equal(rsi.isVisible(), false);

  // Verify standalone attachIndicatorSettingsVisibilityTab + applyIndicatorVisibility + mountTimeframeVisibilityModal
  const rulesMap = new Map();
  const manualHidden = new Set();
  const visHandle = attachIndicatorSettingsVisibilityTab(widget, {
    getRule: (id) => rulesMap.get(id),
    setRule: (id, r) => rulesMap.set(id, r),
    onApply: () => applyIndicatorVisibility(chart, rulesMap, manualHidden, '1h'),
  });
  assert.equal(typeof visHandle.destroy, 'function');

  let savedModalRule = null;
  const modal = mountTimeframeVisibilityModal({
    title: 'RSI - 주기별 표시 설정',
    rule: state.rules.rsi_1,
    doc,
    container: doc.body,
    onSave(nextRule) {
      savedModalRule = nextRule;
    },
  });
  assert.ok(modal.element);
  modal.element.querySelector('.iv-btn-save').click();
  assert.equal(savedModalRule.mode, 'intervals');
  assert.equal(savedModalRule.intervals.includes('1h'), false);

  visHandle.destroy();
  legend.destroy();
});

test('E2E 4: More -> "알림 추가..." -> openAlertDialog pre-selects indicator source and produces valid AlertInput for parseAlertsDocument', () => {
  const { doc } = createE2eMockDom();
  const { widget, chart, addedAlerts } = createMockWidget(doc, { initialInterval: '1h' });
  const rsi = createMockIndicator({
    id: 'rsi_1',
    indicatorId: 'rsi',
    title: 'RSI',
    values: { rsi: [49.5, 61.85] },
  });
  chart.addIndicatorInstance(rsi);

  const legend = mountIndicatorLegend(widget, { doc, modalContainer: doc.body });

  // Open More menu
  const moreBtn = legend.element.querySelector('.il-btn-more');
  moreBtn.click();
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'true');

  const menuItems = legend.element.querySelectorAll('.il-menu-item');
  const addAlertItem = menuItems.find((btn) => btn.textContent === '알림 추가...');
  assert.ok(addAlertItem);

  // Click "알림 추가..." -> opens openAlertDialog
  addAlertItem.click();

  const alertDialog = doc.body.querySelector('.iad-dialog');
  assert.ok(alertDialog);
  assert.equal(alertDialog.querySelector('.iad-source-kind').textContent, '지표: RSI');

  // Verify pre-selected value from indicator's last plot value
  const valueInput = alertDialog.querySelector('input[type="number"]');
  assert.ok(valueInput);
  assert.equal(valueInput.value, '61.85');

  // Save alert -> triggers widget.alerts.add(alertInput)
  const saveBtn = alertDialog.querySelector('.iad-btn--primary');
  saveBtn.click();

  assert.equal(addedAlerts.length, 1);
  const alertInput = addedAlerts[0];
  assert.deepEqual(alertInput.source, {
    kind: 'indicator',
    instanceId: 'rsi_1',
    plotKey: 'rsi',
    value: 61.85,
  });

  // Verify openalgo-charts parseAlertsDocument accepts the AlertInput
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1h' };
  const parsed = parseAlertsDocument([{ id: 'alert-1', scope, ...alertInput }]);
  assert.equal(parsed.alerts.length, 1);
  assert.deepEqual(parsed.alerts[0].source, {
    kind: 'indicator',
    instanceId: 'rsi_1',
    plotKey: 'rsi',
    value: 61.85,
  });

  // Also verify direct openAlertDialog + buildAlertInput exports work together
  const directDialog = openAlertDialog({
    source: { kind: 'indicator', instanceId: 'rsi_1', plotKey: 'rsi', value: 70, title: 'RSI' },
    doc,
    container: doc.body,
    autoSave: false,
  });
  const directValues = directDialog.getValues();
  const built = buildAlertInput(
    { condition: 'crossingUp', value: 70, trigger: 'once', title: 'RSI 70 돌파' },
    { kind: 'indicator', instanceId: 'rsi_1', plotKey: 'rsi', value: 70 }
  );
  assert.equal(directValues.source.kind, 'indicator');
  assert.equal(built.source.value, 70);
  const parsedDirect = parseAlertsDocument([{ id: 'alert-2', scope, ...built }]);
  assert.equal(parsedDirect.alerts.length, 1);

  directDialog.destroy();
  legend.destroy();
});
