import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STANDARD_INTERVALS,
  normalizeVisibilityRule,
  isIntervalVisible,
  getIndicatorVisibilityState,
  applyIndicatorVisibility,
  mountTimeframeVisibilityModal,
  attachIndicatorSettingsVisibilityTab,
} from '../src/indicator-visibility.js';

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
      checked: false,
      hidden: false,
      value: '',
      focused: false,
      style: {},
      dataset: {},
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
      focus() {
        el.focused = true;
        doc.activeElement = el;
      },
      querySelector(selector) {
        return findFirst(el, selector);
      },
      querySelectorAll(selector) {
        const out = [];
        collectMatches(el, selector, out);
        return out;
      },
    };
    el.classList = makeClassList(el);
    return el;
  }

  function matchesSelector(el, selector) {
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
    }
    const attrMatch = /^([a-z0-9_-]+)?\[([^\]]+)\]$/i.exec(selector);
    if (attrMatch) {
      const [, tag, attr] = attrMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      const eqIdx = attr.indexOf('=');
      if (eqIdx === -1) return el.hasAttribute(attr);
      const name = attr.slice(0, eqIdx);
      const val = attr.slice(eqIdx + 1).replace(/^["']|["']$/g, '');
      return el.getAttribute(name) === val;
    }
    return el.tagName === selector.toUpperCase();
  }

  function findFirst(root, selector) {
    for (const child of root.children) {
      if (matchesSelector(child, selector)) return child;
      const nested = findFirst(child, selector);
      if (nested) return nested;
    }
    return null;
  }

  function collectMatches(root, selector, out) {
    for (const child of root.children) {
      if (matchesSelector(child, selector)) out.push(child);
      collectMatches(child, selector, out);
    }
  }

  const head = createElement('head');
  const body = createElement('body');
  const triggerBtn = createElement('button');
  body.appendChild(triggerBtn);

  const doc = {
    head,
    body,
    activeElement: triggerBtn,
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
    getListenerCount(type) {
      return docListeners.get(type)?.size || 0;
    },
  };

  return { doc, head, body, triggerBtn };
}

test('STANDARD_INTERVALS includes expected standard timeframes', () => {
  assert.deepEqual(STANDARD_INTERVALS, [
    '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '1d', '1w',
  ]);
});

test('normalizeVisibilityRule handles defaults, arrays, sets, objects, and case sensitivity', () => {
  assert.deepEqual(normalizeVisibilityRule(undefined), { mode: 'all', intervals: [] });
  assert.deepEqual(normalizeVisibilityRule(null), { mode: 'all', intervals: [] });
  assert.deepEqual(normalizeVisibilityRule('all'), { mode: 'all', intervals: [] });
  assert.deepEqual(normalizeVisibilityRule(true), { mode: 'all', intervals: [] });

  assert.deepEqual(
    normalizeVisibilityRule(['1m', ' 5m ', '1m', '', null]),
    { mode: 'intervals', intervals: ['1m', '5m'] },
  );

  assert.deepEqual(
    normalizeVisibilityRule(new Set(['1h', '4h'])),
    { mode: 'intervals', intervals: ['1h', '4h'] },
  );

  assert.deepEqual(
    normalizeVisibilityRule({ all: false, intervals: ['1m', '1M'] }),
    { mode: 'intervals', intervals: ['1m', '1M'] },
  );

  assert.deepEqual(
    normalizeVisibilityRule({ mode: 'all', intervals: ['15m'] }),
    { mode: 'all', intervals: ['15m'] },
  );
});

test('isIntervalVisible checks all vs explicit interval list', () => {
  assert.equal(isIntervalVisible(undefined, '5m'), true);
  assert.equal(isIntervalVisible({ mode: 'all' }, '1d'), true);
  assert.equal(isIntervalVisible({ mode: 'all' }, null), true);

  const rule = { mode: 'intervals', intervals: ['1m', '5m', '15m'] };
  assert.equal(isIntervalVisible(rule, '1m'), true);
  assert.equal(isIntervalVisible(rule, ' 5m '), true);
  assert.equal(isIntervalVisible(rule, '1h'), false);
  assert.equal(isIntervalVisible(rule, '1M'), false);
  assert.equal(isIntervalVisible(rule, ''), false);
  assert.equal(isIntervalVisible(rule, null), false);

  assert.equal(isIntervalVisible({ mode: 'intervals', intervals: [] }, '1m'), false);
});

test('getIndicatorVisibilityState keeps manualHidden separate from intervalHidden', () => {
  const rule = { mode: 'intervals', intervals: ['1m', '5m'] };

  assert.deepEqual(getIndicatorVisibilityState(rule, false, '1m'), {
    visible: true,
    manualHidden: false,
    intervalHidden: false,
  });

  assert.deepEqual(getIndicatorVisibilityState(rule, true, '1m'), {
    visible: false,
    manualHidden: true,
    intervalHidden: false,
  });

  assert.deepEqual(getIndicatorVisibilityState(rule, false, '4h'), {
    visible: false,
    manualHidden: false,
    intervalHidden: true,
  });

  assert.deepEqual(getIndicatorVisibilityState(rule, true, '4h'), {
    visible: false,
    manualHidden: true,
    intervalHidden: true,
  });
});

test('applyIndicatorVisibility respects both rulesMap and manualHiddenSet across interval switches', () => {
  const calls = { ema: [], rsi: [], vwap: [] };
  const indicators = new Map([
    ['ema', { setVisible: (v) => calls.ema.push(v) }],
    ['rsi', { setVisible: (v) => calls.rsi.push(v) }],
    ['vwap', { setVisible: (v) => calls.vwap.push(v) }],
  ]);
  const chart = { getIndicators: () => indicators };

  const rulesMap = new Map([
    ['ema', { mode: 'intervals', intervals: ['1m', '5m'] }],
    ['rsi', { mode: 'intervals', intervals: ['1h', '4h', '1d'] }],
    // vwap omitted -> defaults to 'all'
  ]);
  // User manually hid 'ema' with the eye button
  const manualHiddenSet = new Set(['ema']);

  // On 1m: ema is interval-allowed BUT manually hidden -> false; rsi is interval-hidden -> false; vwap -> true
  applyIndicatorVisibility(chart, rulesMap, manualHiddenSet, '1m');
  assert.deepEqual(calls.ema, [false]);
  assert.deepEqual(calls.rsi, [false]);
  assert.deepEqual(calls.vwap, [true]);

  // Switch to 1h: ema still manually hidden -> false; rsi now allowed -> true; vwap -> true
  applyIndicatorVisibility(chart, rulesMap, manualHiddenSet, '1h');
  assert.deepEqual(calls.ema, [false, false]);
  assert.deepEqual(calls.rsi, [false, true]);
  assert.deepEqual(calls.vwap, [true, true]);

  // Switch back to 5m: ema STILL manually hidden (not clobbered by interval switch!); rsi -> false
  applyIndicatorVisibility(chart, rulesMap, manualHiddenSet, '5m');
  assert.deepEqual(calls.ema, [false, false, false]);
  assert.deepEqual(calls.rsi, [false, true, false]);
  assert.deepEqual(calls.vwap, [true, true, true]);

  // User un-hides ema with the eye button -> now visible on 5m
  manualHiddenSet.delete('ema');
  applyIndicatorVisibility(chart, rulesMap, manualHiddenSet, '5m');
  assert.deepEqual(calls.ema, [false, false, false, true]);
});

test('applyIndicatorVisibility handles array/object chart collections and null safety', () => {
  assert.deepEqual(applyIndicatorVisibility(null, null, null, '1m'), []);

  const seen = [];
  const chart = {
    indicators: [
      { id: 'ind-1', setVisible: (v) => seen.push(['ind-1', v]) },
      { id: 'ind-2' }, // no setVisible -> safely skipped
    ],
  };

  const res = applyIndicatorVisibility(
    chart,
    { 'ind-1': ['15m'] },
    ['ind-1'],
    '15m',
  );
  assert.deepEqual(seen, [['ind-1', false]]);
  assert.equal(res.length, 1);
  assert.equal(res[0].visible, false);
  assert.equal(res[0].manualHidden, true);
  assert.equal(res[0].intervalHidden, false);
});

test('mountTimeframeVisibilityModal injects style once, renders safely without innerHTML, and saves rule', () => {
  const { doc, head, body, triggerBtn } = createMockDom();
  triggerBtn.focus();

  let savedRule = null;
  let closedCount = 0;

  const xssTitle = '<img src=x onerror=alert(1)> EMA(20)';
  const modal = mountTimeframeVisibilityModal({
    title: xssTitle,
    rule: { mode: 'all' },
    onSave: (r) => { savedRule = r; },
    onClose: () => { closedCount += 1; },
    doc,
  });

  // Style injected once
  assert.equal(head.querySelectorAll('style[data-indicator-visibility-style]').length, 1);

  // Dialog accessibility & XSS-safe textContent
  const dialog = body.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const titleEl = dialog.querySelector('.iv-modal-title');
  assert.equal(titleEl.textContent, xssTitle);
  assert.equal(dialog.getAttribute('aria-labelledby'), titleEl.getAttribute('id'));

  // All standard intervals rendered
  const intervalCbs = dialog.querySelectorAll('input[data-interval]');
  assert.equal(intervalCbs.length, STANDARD_INTERVALS.length);

  // Toggling an interval checkbox automatically unchecks "All timeframes"
  const allCb = dialog.querySelector('input[data-iv-all]');
  assert.equal(allCb.checked, true);

  const cb1m = dialog.querySelector('input[data-interval="1m"]');
  cb1m.checked = false;
  cb1m.dispatchEvent({ type: 'change' });
  assert.equal(allCb.checked, false);

  // Save emits intervals rule excluding 1m, cleans up DOM and listeners, restores focus
  const saveBtn = dialog.querySelector('.iv-btn-save');
  saveBtn.dispatchEvent({ type: 'click' });

  assert.equal(closedCount, 0);
  assert.equal(savedRule.mode, 'intervals');
  assert.equal(savedRule.intervals.includes('1m'), false);
  assert.equal(savedRule.intervals.includes('5m'), true);
  assert.equal(body.querySelector('.iv-modal-backdrop'), null);
  assert.equal(doc.getListenerCount('keydown'), 0);
  assert.equal(doc.activeElement, triggerBtn);

  // Second mount reuses existing <style>
  const modal2 = mountTimeframeVisibilityModal({
    title: 'Second',
    rule: { mode: 'intervals', intervals: ['1h', '4h'] },
    doc,
  });
  assert.equal(head.querySelectorAll('style[data-indicator-visibility-style]').length, 1);
  modal2.destroy();
});

test('mountTimeframeVisibilityModal closes on Escape and Cancel without calling onSave', () => {
  const { doc, body } = createMockDom();
  let saved = 0;
  let closed = 0;

  mountTimeframeVisibilityModal({
    title: 'RSI',
    rule: { mode: 'intervals', intervals: ['1h'] },
    onSave: () => { saved += 1; },
    onClose: () => { closed += 1; },
    doc,
  });

  assert.equal(doc.getListenerCount('keydown'), 1);
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });

  assert.equal(saved, 0);
  assert.equal(closed, 1);
  assert.equal(body.querySelector('.iv-modal-backdrop'), null);
  assert.equal(doc.getListenerCount('keydown'), 0);

  // Cancel button
  mountTimeframeVisibilityModal({
    title: 'RSI',
    rule: { mode: 'intervals', intervals: ['1h'] },
    onSave: () => { saved += 1; },
    onClose: () => { closed += 1; },
    doc,
  });
  const cancelBtn = body.querySelector('.iv-btn-cancel');
  cancelBtn.dispatchEvent({ type: 'click' });
  assert.equal(saved, 0);
  assert.equal(closed, 2);
  assert.equal(body.querySelector('.iv-modal-backdrop'), null);
});

test('mountTimeframeVisibilityModal is safe when document is unavailable', () => {
  const noop = mountTimeframeVisibilityModal({ title: 'No DOM', doc: null });
  assert.equal(noop.element, null);
  assert.deepEqual(noop.getRule(), { mode: 'all', intervals: [] });
  noop.close();
  noop.destroy();
});

function createMockObserverEnv(doc) {
  const observers = [];
  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target) {
      this.target = target;
      this.disconnected = false;
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  doc.defaultView = { MutationObserver: MockMutationObserver };
  return {
    observers,
    triggerMutations() {
      for (const obs of observers) {
        if (!obs.disconnected) obs.cb([], obs);
      }
    },
  };
}

test('attachIndicatorSettingsVisibilityTab is a safe no-op when widget, layer, or MutationObserver is missing', () => {
  const h1 = attachIndicatorSettingsVisibilityTab(null);
  h1.destroy();

  const { doc } = createMockDom();
  const rootWithoutLayer = doc.createElement('div');
  const h2 = attachIndicatorSettingsVisibilityTab({ root: rootWithoutLayer });
  h2.destroy();

  const rootWithLayer = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  rootWithLayer.appendChild(layer);
  const h3 = attachIndicatorSettingsVisibilityTab({ root: rootWithLayer });
  h3.destroy();
});

test('attachIndicatorSettingsVisibilityTab appends 표시 tab to existing .oac-tabs, resolves data-instance-id, and syncs rule on toggle and OK', () => {
  const { doc } = createMockDom();
  const env = createMockObserverEnv(doc);

  const root = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  root.appendChild(layer);

  const rules = new Map([['ema-1', { mode: 'intervals', intervals: ['1m', '5m'] }]]);
  const applied = [];

  const handle = attachIndicatorSettingsVisibilityTab(
    { root },
    {
      getRule: (id) => rules.get(id),
      setRule: (id, rule) => rules.set(id, rule),
      onApply: (id, rule) => applied.push([id, rule]),
    },
  );

  // Mount .oac-dialog.oac-indset with existing .oac-tabs.oac-tabs--row
  const dialog = doc.createElement('div');
  dialog.className = 'oac-dialog oac-indset';
  dialog.setAttribute('data-instance-id', 'ema-1');
  dialog.dataset.instanceId = 'ema-1';

  const body = doc.createElement('div');
  body.className = 'oac-dialog__body';

  const tabs = doc.createElement('div');
  tabs.className = 'oac-tabs oac-tabs--row';
  const inputsTab = doc.createElement('button');
  inputsTab.className = 'oac-tab';
  inputsTab.textContent = 'Inputs';
  inputsTab.setAttribute('aria-selected', 'true');
  const styleTab = doc.createElement('button');
  styleTab.className = 'oac-tab';
  styleTab.textContent = 'Style';
  styleTab.setAttribute('aria-selected', 'false');
  tabs.appendChild(inputsTab);
  tabs.appendChild(styleTab);

  const pane = doc.createElement('div');
  pane.className = 'oac-indset__pane';

  body.appendChild(tabs);
  body.appendChild(pane);

  const actions = doc.createElement('div');
  actions.className = 'oac-dialog__actions';
  const okBtn = doc.createElement('button');
  okBtn.className = 'oac-btn oac-btn--primary';
  okBtn.textContent = 'OK';
  actions.appendChild(okBtn);

  dialog.appendChild(body);
  dialog.appendChild(actions);
  layer.appendChild(dialog);
  env.triggerMutations();

  const allTabs = tabs.querySelectorAll('.oac-tab');
  assert.equal(allTabs.length, 3);
  const visTab = allTabs[2];
  assert.equal(visTab.textContent, '표시');
  assert.equal(visTab.getAttribute('role'), 'tab');
  assert.equal(visTab.getAttribute('type'), 'button');

  const visPane = dialog.querySelector('.iv-indset-pane');
  assert.ok(visPane);
  assert.equal(visPane.hidden, true);
  assert.equal(pane.hidden, false);

  // Click 표시 tab -> hides .oac-indset__pane, shows visibility checkboxes
  visTab.dispatchEvent({ type: 'click' });
  assert.equal(pane.hidden, true);
  assert.equal(pane.style.display, 'none');
  assert.equal(visPane.hidden, false);
  assert.equal(visTab.getAttribute('aria-selected'), 'true');
  assert.equal(inputsTab.getAttribute('aria-selected'), 'false');

  const allCb = visPane.querySelector('input[data-iv-all]');
  assert.equal(allCb.checked, false);
  const cb1m = visPane.querySelector('input[data-interval="1m"]');
  const cb1h = visPane.querySelector('input[data-interval="1h"]');
  assert.equal(cb1m.checked, true);
  assert.equal(cb1h.checked, false);

  // Toggle 1h -> calls setRule and onApply
  cb1h.checked = true;
  cb1h.dispatchEvent({ type: 'change' });
  assert.deepEqual(rules.get('ema-1'), { mode: 'intervals', intervals: ['1m', '5m', '1h'] });
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0], ['ema-1', { mode: 'intervals', intervals: ['1m', '5m', '1h'] }]);

  // Click OK -> calls setRule and onApply
  okBtn.dispatchEvent({ type: 'click' });
  assert.equal(applied.length, 2);

  // Click Inputs tab -> restores .oac-indset__pane and hides visibility pane
  inputsTab.dispatchEvent({ type: 'click' });
  assert.equal(pane.hidden, false);
  assert.equal(visPane.hidden, true);
  assert.equal(visTab.getAttribute('aria-selected'), 'false');

  handle.destroy();
  assert.equal(env.observers[0].disconnected, true);
});

test('attachIndicatorSettingsVisibilityTab creates .oac-tabs.oac-tabs--row with [설정, 표시] when omitted and resolves oac-ind-<id>- prefix', () => {
  const { doc } = createMockDom();
  const env = createMockObserverEnv(doc);

  const root = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  root.appendChild(layer);

  const saved = [];
  const handle = attachIndicatorSettingsVisibilityTab(
    { root },
    {
      getRule: () => ({ mode: 'all', intervals: [] }),
      setRule: (id, rule) => saved.push([id, rule]),
    },
  );

  const dialog = doc.createElement('div');
  dialog.className = 'oac-dialog oac-indset';
  const body = doc.createElement('div');
  body.className = 'oac-dialog__body';
  const pane = doc.createElement('div');
  pane.className = 'oac-indset__pane';
  const input = doc.createElement('input');
  input.id = 'oac-ind-rsi-14-length';
  pane.appendChild(input);
  body.appendChild(pane);
  dialog.appendChild(body);
  layer.appendChild(dialog);
  env.triggerMutations();

  const tabsRow = dialog.querySelector('.oac-tabs');
  assert.ok(tabsRow);
  assert.equal(tabsRow.classList.contains('oac-tabs--row'), true);
  const tabBtns = tabsRow.querySelectorAll('.oac-tab');
  assert.deepEqual(tabBtns.map((b) => b.textContent), ['설정', '표시']);

  // Switch to 표시 and toggle All off by unchecking 5m
  tabBtns[1].dispatchEvent({ type: 'click' });
  assert.equal(pane.hidden, true);

  const cb5m = dialog.querySelector('input[data-interval="5m"]');
  cb5m.checked = false;
  cb5m.dispatchEvent({ type: 'change' });
  assert.equal(saved.length, 1);
  assert.equal(saved[0][0], 'rsi-14');
  assert.equal(saved[0][1].mode, 'intervals');
  assert.equal(saved[0][1].intervals.includes('5m'), false);

  // Switch back to 설정
  tabBtns[0].dispatchEvent({ type: 'click' });
  assert.equal(pane.hidden, false);

  handle.destroy();
});

test('attachIndicatorSettingsVisibilityTab falls back to single indicator from widget.chart.indicators() and stops after destroy()', () => {
  const { doc } = createMockDom();
  const env = createMockObserverEnv(doc);

  const root = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.className = 'oac-layer';
  root.appendChild(layer);

  const calls = [];
  const widget = {
    root,
    chart: {
      indicators: () => [{ id: 'only-ind' }],
    },
  };

  const handle = attachIndicatorSettingsVisibilityTab(widget, {
    setRule: (id, rule) => calls.push([id, rule]),
  });

  const dialog1 = doc.createElement('div');
  dialog1.className = 'oac-dialog oac-indset';
  const pane1 = doc.createElement('div');
  pane1.className = 'oac-indset__pane';
  dialog1.appendChild(pane1);
  layer.appendChild(dialog1);
  env.triggerMutations();

  const visTab1 = dialog1.querySelectorAll('.oac-tab')[1];
  visTab1.dispatchEvent({ type: 'click' });
  const cb1m = dialog1.querySelector('input[data-interval="1m"]');
  cb1m.checked = false;
  cb1m.dispatchEvent({ type: 'change' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'only-ind');

  handle.destroy();

  // After destroy(), new dialogs are not touched
  const dialog2 = doc.createElement('div');
  dialog2.className = 'oac-dialog oac-indset';
  const pane2 = doc.createElement('div');
  pane2.className = 'oac-indset__pane';
  dialog2.appendChild(pane2);
  layer.appendChild(dialog2);
  env.triggerMutations();

  assert.equal(dialog2.querySelector('.oac-tabs'), null);
});
