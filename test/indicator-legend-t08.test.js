import assert from 'node:assert/strict';
import test from 'node:test';

import { getIndicator } from 'openalgo-charts';
import '../src/desk-indicators.js';
import { mountIndicatorLegend } from '../src/indicator-legend.js';
import {
  applyIndicatorVisibility,
  attachIndicatorSettingsVisibilityTab,
  mountTimeframeVisibilityModal,
} from '../src/indicator-visibility.js';

function createMockDom() {
  const docListeners = new Map();

  function makeClassList(el) {
    const tokens = () => String(el._className || '').trim().split(/\s+/).filter(Boolean);
    return {
      add(...cls) {
        const set = new Set(tokens());
        for (const c of cls) set.add(c);
        el._className = Array.from(set).join(' ');
      },
      remove(...cls) {
        const set = new Set(tokens());
        for (const c of cls) set.delete(c);
        el._className = Array.from(set).join(' ');
      },
      contains(c) {
        return tokens().includes(c);
      },
    };
  }

  function matchesSelector(el, sel) {
    if (!el || !sel) return false;
    const trimmed = sel.trim();
    if (trimmed === '[id]') return Boolean(el._attrs.get('id') || el.id);
    if (trimmed === '[data-instance-id]') {
      return el._attrs.has('data-instance-id') || Boolean(el.dataset?.instanceId);
    }
    const attrEq = /^([a-z0-9_-]*)\[([a-z0-9_-]+)="([^"]*)"\]$/i.exec(trimmed);
    if (attrEq) {
      const [, tag, attr, val] = attrEq;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      return el.getAttribute(attr) === val;
    }
    const attrPresence = /^([a-z0-9_-]*)\[([a-z0-9_-]+)\]$/i.exec(trimmed);
    if (attrPresence) {
      const [, tag, attr] = attrPresence;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      return el.hasAttribute(attr);
    }
    if (trimmed.startsWith('.')) {
      const classes = trimmed.slice(1).split('.');
      return classes.every((c) => el.classList.contains(c));
    }
    return el.tagName.toLowerCase() === trimmed.toLowerCase();
  }

  function collectAll(root, sel, out = []) {
    for (const child of root.children) {
      if (matchesSelector(child, sel)) out.push(child);
      collectAll(child, sel, out);
    }
    return out;
  }

  const doc = {
    activeElement: null,
    defaultView: null,
    head: null,
    body: null,
    createElement(tag) {
      const listeners = new Map();
      const attrs = new Map();
      const el = {
        tagName: String(tag).toUpperCase(),
        ownerDocument: doc,
        parentNode: null,
        children: [],
        _className: '',
        _attrs: attrs,
        style: {},
        dataset: {},
        textContent: '',
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        tabIndex: 0,
        get id() {
          return attrs.get('id') || '';
        },
        set id(v) {
          attrs.set('id', String(v));
        },
        get className() {
          return el._className;
        },
        set className(v) {
          el._className = String(v || '');
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'class') el._className = String(v);
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            el.dataset[camel] = String(v);
          }
        },
        getAttribute(k) {
          return attrs.has(k) ? attrs.get(k) : null;
        },
        hasAttribute(k) {
          return attrs.has(k);
        },
        appendChild(child) {
          if (child.parentNode) child.parentNode.removeChild(child);
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        insertBefore(child, ref) {
          if (child.parentNode) child.parentNode.removeChild(child);
          const idx = el.children.indexOf(ref);
          child.parentNode = el;
          if (idx === -1) el.children.push(child);
          else el.children.splice(idx, 0, child);
          return child;
        },
        removeChild(child) {
          const idx = el.children.indexOf(child);
          if (idx !== -1) el.children.splice(idx, 1);
          child.parentNode = null;
          return child;
        },
        remove() {
          el.parentNode?.removeChild(el);
        },
        contains(target) {
          if (target === el) return true;
          return el.children.some((c) => c.contains(target));
        },
        querySelector(sel) {
          return collectAll(el, sel)[0] || null;
        },
        querySelectorAll(sel) {
          return collectAll(el, sel);
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(evt) {
          const set = listeners.get(evt.type);
          if (set) {
            for (const fn of [...set]) fn(evt);
          }
        },
        click() {
          el.dispatchEvent({ type: 'click', target: el, stopPropagation() {}, preventDefault() {} });
        },
        focus() {
          doc.activeElement = el;
        },
      };
      el.classList = makeClassList(el);
      return el;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const set = docListeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) fn(evt);
      }
    },
  };
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  return doc;
}

function createEmitter() {
  const map = new Map();
  return {
    on(ev, fn) {
      if (!map.has(ev)) map.set(ev, new Set());
      map.get(ev).add(fn);
      return () => map.get(ev)?.delete(fn);
    },
    off(ev, fn) {
      map.get(ev)?.delete(fn);
    },
    emit(ev, payload) {
      for (const fn of [...(map.get(ev) || [])]) fn(payload);
    },
  };
}

test('applyIndicatorVisibility handles real openalgo-charts Chart.indicators() method', () => {
  const calls = [];
  const chart = {
    indicators: () => [
      { id: 'ind-1', setVisible: (v) => calls.push(['ind-1', v]) },
      { id: 'ind-2', setVisible: (v) => calls.push(['ind-2', v]) },
    ],
  };

  const results = applyIndicatorVisibility(
    chart,
    new Map([['ind-2', { mode: 'intervals', intervals: ['15m'] }]]),
    new Set(['ind-1']),
    '5m'
  );

  assert.equal(results.length, 2);
  assert.deepEqual(calls, [
    ['ind-1', false],
    ['ind-2', false],
  ]);
});

test('sync objects:change during setVisible does not revert 2nd indicator hide or importVisibilityState', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const emitter = createEmitter();

  function makeLiveInst(id, name, initialVisible = true) {
    let vis = initialVisible;
    const legendSuppressed = [];
    return {
      id,
      indicatorId: 'rsi',
      name,
      paneIndex: 0,
      visible: () => vis,
      setVisible(next) {
        vis = Boolean(next);
        // Real openalgo-charts synchronously emits objects:change inside setVisible()
        emitter.emit('objects:change', {});
      },
      settings: () => ({ length: 14 }),
      values: () => ({ rsi: [42.5, 55.25] }),
      legend: () => ({ setSuppressed: (s) => legendSuppressed.push(s) }),
      _legendSuppressed: legendSuppressed,
    };
  }

  const ind1 = makeLiveInst('ind-1', 'RSI 1');
  const ind2 = makeLiveInst('ind-2', 'RSI 2');
  const list = [ind1, ind2];

  const widget = {
    interval: () => '5m',
    on: emitter.on,
    off: emitter.off,
    chart: {
      indicators: () => list,
      on: emitter.on,
      off: emitter.off,
      removeIndicator(id) {
        const idx = list.findIndex((i) => i.id === id);
        if (idx !== -1) list.splice(idx, 1);
      },
    },
  };

  const legend = mountIndicatorLegend(widget, { doc, container });

  // Canvas PaneLegend rows are suppressed to prevent overlapping .il-legend
  assert.equal(ind1._legendSuppressed.at(-1), true);
  assert.equal(ind2._legendSuppressed.at(-1), true);

  // Click eye button on the 2nd indicator -> must stay hidden despite sync objects:change from ind1.setVisible(true)
  const rows = legend.element.querySelectorAll('.il-row');
  assert.equal(rows.length, 2);
  rows[1].querySelector('.il-btn-eye').click();

  assert.equal(ind1.visible(), true);
  assert.equal(ind2.visible(), false);
  assert.deepEqual(legend.exportVisibilityState().manualHidden, ['ind-2']);

  // Restore saved state hiding BOTH indicators -> both must stay hidden
  legend.importVisibilityState({ manualHidden: ['ind-1', 'ind-2'], rules: {} });
  assert.equal(ind1.visible(), false);
  assert.equal(ind2.visible(), false);
  assert.deepEqual(legend.exportVisibilityState().manualHidden.sort(), ['ind-1', 'ind-2']);

  // Destroy restores canvas PaneLegend suppression
  legend.destroy();
  assert.equal(ind1._legendSuppressed.at(-1), false);
  assert.equal(ind2._legendSuppressed.at(-1), false);
});

test('importVisibilityState preserves hidden state for indicators added later via objects:change', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const emitter = createEmitter();
  const list = [];

  const widget = {
    interval: () => '5m',
    on: emitter.on,
    off: emitter.off,
    chart: {
      indicators: () => list,
      on: emitter.on,
      off: emitter.off,
    },
  };

  const legend = mountIndicatorLegend(widget, { doc, container });
  legend.importVisibilityState({
    manualHidden: ['late-1'],
    rules: {},
  });

  let vis = true;
  list.push({
    id: 'late-1',
    indicatorId: 'ewo',
    name: 'EWO',
    paneIndex: 1,
    visible: () => vis,
    setVisible(v) {
      vis = Boolean(v);
      emitter.emit('objects:change', {});
    },
    settings: () => ({ fast: 5, slow: 35 }),
  });

  emitter.emit('objects:change', {});
  assert.equal(vis, false, 'late-added indicator should inherit stored manualHidden state');
  assert.deepEqual(legend.exportVisibilityState().manualHidden, ['late-1']);
  legend.destroy();
});

test('mounts inside .oac-chart even in ChartGrid cells without .oac-topbar (avoids .oac-rail overlap)', () => {
  const doc = createMockDom();
  const cellEl = doc.createElement('div');
  cellEl.className = 'oac-grid__cell';
  const rail = doc.createElement('div');
  rail.className = 'oac-rail';
  const chartArea = doc.createElement('div');
  chartArea.className = 'oac-chart';
  cellEl.appendChild(rail);
  cellEl.appendChild(chartArea);

  const widget = {
    chart: { indicators: () => [] },
  };
  const legend = mountIndicatorLegend(widget, { doc, container: cellEl });
  assert.equal(legend.element.parentNode, chartArea);
  assert.equal(legend.element.classList.contains('il-legend--below-topbar'), false);
  legend.destroy();
});

test('attachIndicatorSettingsVisibilityTab resolves multi-hyphen oac-ind IDs and ignores stale widget.root data-instance-id', () => {
  const doc = createMockDom();
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {}
    trigger() {
      this.cb([]);
    }
  }
  doc.defaultView = { MutationObserver: FakeMutationObserver };

  const root = doc.createElement('div');
  const staleChartEl = doc.createElement('div');
  staleChartEl.setAttribute('data-instance-id', 'ind-1'); // stale from an earlier canvas-legend click
  root.appendChild(staleChartEl);

  const overlayLayer = doc.createElement('div');
  overlayLayer.className = 'oac-layer';

  const widget = {
    root,
    context: { overlays: { layer: overlayLayer } },
    chart: {
      indicators: () => [
        { id: 'ind-1', indicatorId: 'rsi', name: 'RSI' },
        { id: 'ind-2', indicatorId: 'ewo', name: 'EWO' },
      ],
    },
  };

  const savedRules = new Map();
  const handle = attachIndicatorSettingsVisibilityTab(widget, {
    getRule: (id) => savedRules.get(id),
    setRule: (id, r) => savedRules.set(id, r),
    onApply: () => {},
  });

  // Real openalgo-charts .oac-panel.oac-indset with multi-hyphen style input id
  const dialog = doc.createElement('div');
  dialog.className = 'oac-panel oac-indset';
  const tabs = doc.createElement('div');
  tabs.className = 'oac-tabs oac-tabs--row';
  const inputsTab = doc.createElement('button');
  inputsTab.className = 'oac-tab';
  inputsTab.textContent = 'Inputs';
  tabs.appendChild(inputsTab);
  const pane = doc.createElement('div');
  pane.className = 'oac-indset__pane';
  const styleInput = doc.createElement('input');
  styleInput.id = 'oac-ind-ind-2-plot-ewo-color';
  pane.appendChild(styleInput);
  dialog.appendChild(tabs);
  dialog.appendChild(pane);
  overlayLayer.appendChild(dialog);

  observers[0].trigger();

  assert.equal(dialog.getAttribute('data-iv-instance-id'), 'ind-2');
  const visTab = dialog.querySelector('[data-tab="visibility"]');
  assert.ok(visTab);
  assert.equal(visTab.textContent, '표시');

  // Toggle 5m checkbox -> saves under ind-2 (NOT stale ind-1)
  const cb5m = dialog.querySelector('input[data-interval="5m"]');
  cb5m.checked = false;
  cb5m.dispatchEvent({ type: 'change', target: cb5m });

  assert.equal(savedRules.has('ind-1'), false);
  assert.equal(savedRules.has('ind-2'), true);
  assert.equal(savedRules.get('ind-2').intervals.includes('5m'), false);

  handle.destroy();
});

test('crosshair:readout updates .il-value in place and policy disables restricted actions', () => {
  const doc = createMockDom();
  const container = doc.createElement('div');
  const emitter = createEmitter();

  const inst = {
    id: 'locked-1',
    indicatorId: 'ewo',
    name: 'Locked EWO',
    paneIndex: 1,
    policy: () => ({ configurable: false, movable: false, removable: false }),
    settings: () => ({ fast: 5, slow: 35 }),
    values: () => ({ ewo: [1.25, 2.5, 3.75] }),
  };

  const widget = {
    interval: () => '5m',
    on: emitter.on,
    off: emitter.off,
    chart: {
      indicators: () => [inst],
      moveIndicator: () => true,
      removeIndicator: () => true,
      on: emitter.on,
      off: emitter.off,
    },
  };

  const legend = mountIndicatorLegend(widget, { doc, container });
  const row = legend.element.querySelector('.il-row');
  assert.equal(row.querySelector('.il-value').textContent, '3.75');
  assert.equal(row.querySelector('.il-btn-settings').disabled, true);

  // Open more menu and check restricted items are disabled
  row.querySelector('.il-btn-more').click();
  const menuItems = row.querySelectorAll('.il-menu-item');
  const deleteBtn = menuItems.find((b) => b.textContent === '삭제');
  const moveDownBtn = menuItems.find((b) => b.textContent === '아래 창으로 이동');
  assert.equal(deleteBtn.disabled, true);
  assert.equal(moveDownBtn.disabled, true);

  // crosshair:readout updates value in place without closing menu
  emitter.emit('crosshair:readout', { index: 1 });
  assert.equal(row.querySelector('.il-value').textContent, '2.50');
  assert.ok(row.querySelector('.il-menu'), 'menu stays open during crosshair value update');

  legend.destroy();
});

test('mountTimeframeVisibilityModal uses unified Korean labels', () => {
  const doc = createMockDom();
  const modal = mountTimeframeVisibilityModal({ doc });
  assert.equal(modal.element.querySelector('.iv-modal-title').textContent, '주기별 표시 설정');
  assert.equal(modal.element.querySelector('.iv-all-label').textContent, '모든 주기');
  assert.equal(modal.element.querySelector('.iv-btn-cancel').textContent, '취소');
  assert.equal(modal.element.querySelector('.iv-btn-save').textContent, '저장');
  assert.equal(modal.element.querySelector('.iv-modal-close').getAttribute('aria-label'), '닫기');
  modal.destroy();
});

test('desk-indicators registers EWO with zero level and safe calculation on empty/valid bars', () => {
  const ewo = getIndicator('ewo');
  assert.ok(ewo, 'ewo indicator should be registered');
  assert.equal(ewo.placement, 'pane');
  assert.ok(Array.isArray(ewo.levels) && ewo.levels.some((l) => l.price === 0));
  assert.deepEqual(ewo.calc([], { fast: 5, slow: 35 }), { ewo: [] });

  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 100 + i,
    high: 102 + i,
    low: 98 + i,
    close: 101 + i,
    volume: 1000,
  }));
  const out = ewo.calc(bars, { fast: 5, slow: 35 });
  assert.equal(out.ewo.length, 40);
  assert.equal(out.ewo[0], null);
  assert.ok(Number.isFinite(out.ewo[39]));
});
