import test from 'node:test';
import assert from 'node:assert/strict';
import { getIndicator, registerIndicator } from 'openalgo-charts';
import { registerBuiltinIndicators } from 'openalgo-charts/indicators';
import { mountKoreanIndicatorPicker } from '../src/desk-indicators.js';
import { mountIndicatorLegend } from '../src/indicator-legend.js';

registerBuiltinIndicators();

function createMockDoc() {
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      children: [],
      parentNode: null,
      style: {},
      dataset: {},
      attributes: new Map(),
      listeners: new Map(),
      hidden: false,
      disabled: false,
      value: '',
      _text: '',
      get textContent() {
        return this._text || this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      classList: {
        add(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.add(c));
          node.className = [...s].join(' ');
        },
        remove(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.delete(c));
          node.className = [...s].join(' ');
        },
        toggle(c, force) {
          const has = node.className.split(/\s+/).includes(c);
          const on = force === undefined ? !has : Boolean(force);
          if (on) this.add(c);
          else this.remove(c);
          return on;
        },
        contains(c) {
          return node.className.split(/\s+/).includes(c);
        },
      },
      setAttribute(k, v) { node.attributes.set(k, String(v)); },
      getAttribute(k) { return node.attributes.has(k) ? node.attributes.get(k) : null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      remove() { node.parentNode?.removeChild(node); },
      addEventListener(ev, fn) {
        if (!node.listeners.has(ev)) node.listeners.set(ev, new Set());
        node.listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) { node.listeners.get(ev)?.delete(fn); },
      click() {
        if (node.disabled) return;
        for (const fn of [...(node.listeners.get('click') || [])]) {
          fn({ target: node, stopPropagation() {}, preventDefault() {} });
        }
      },
      contains(el) {
        if (el === node) return true;
        return node.children.some((c) => c.contains(el));
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => sel.startsWith('.')
          ? n.className.split(/\s+/).includes(sel.slice(1))
          : n.tagName.toLowerCase() === sel.toLowerCase();
        const walk = (n) => {
          for (const c of n.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };
  const doc = {
    head: makeNode('head'),
    body: makeNode('body'),
    createElement: (tag) => makeNode(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  return doc;
}

test('E3-1: mountKoreanIndicatorPicker hides empty 기타 tab and marks runningBox is-empty when 0 applied', () => {
  const doc = createMockDoc();
  const active = [];
  const chart = {
    indicators: () => active,
    addIndicator(id) {
      const inst = { id: `i_${active.length + 1}`, indicatorId: id, name: id, policy: () => ({ listed: true, removable: true }) };
      active.push(inst);
      return inst;
    },
    removeIndicator(id) {
      const idx = active.findIndex((x) => x.id === id);
      if (idx >= 0) active.splice(idx, 1);
    },
    on: () => () => {},
  };
  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast() {},
    openOverlay: (el, o) => () => o?.onClose?.(),
  });
  const tabs = handle.el.querySelectorAll('.md-ind-picker__tab');
  const otherTab = tabs.find((t) => t.getAttribute('data-category') === '기타');
  assert.ok(otherTab, '기타 tab element exists');
  assert.equal(otherTab.hidden, true, 'empty 기타 tab should be hidden to avoid orphan 2nd-line wrap');

  const runningBox = handle.el.querySelector('.md-ind-picker__running-box');
  assert.equal(runningBox.classList.contains('is-empty'), true, 'runningBox has is-empty when 0 indicators applied');

  // Add an indicator -> runningBox should expand (not is-empty)
  const firstRow = handle.el.querySelector('.md-ind-picker__row');
  firstRow.click();
  assert.equal(runningBox.classList.contains('is-empty'), false, 'runningBox removes is-empty once indicator is applied');

  handle.close();
});

test('E3-2: mountIndicatorLegend guards chart.addIndicator so static-array levels (e.g. ewo) become callable without crashing', () => {
  const testId = 'e3-test-static-levels-ind';
  registerIndicator({
    id: testId,
    name: 'E3 Test Static Levels',
    category: 'Momentum',
    placement: 'pane',
    inputs: [],
    plots: [{ key: 'v', type: 'line', title: 'V' }],
    levels: [{ price: 0, color: '#888', dashed: true }],
    calc(bars) { return { v: bars.map(() => 0) }; },
  });

  const beforeDef = getIndicator(testId);
  assert.equal(Array.isArray(beforeDef.levels), true, 'initially registered as array');

  const doc = createMockDoc();
  const container = doc.createElement('div');
  const active = [];
  const chart = {
    indicators: () => active,
    addIndicator(id) {
      const def = getIndicator(id);
      assert.equal(typeof def.levels, 'function', 'levels must be callable when openalgo-charts invokes it');
      const lv = def.levels({});
      assert.equal(lv[0].price, 0);
      const inst = { id: `inst_${id}`, indicatorId: id, name: def.name, setVisible() {}, settings: () => ({}), policy: () => ({ listed: true }) };
      active.push(inst);
      return inst;
    },
    removeIndicator() {},
    on: () => () => {},
  };

  const legend = mountIndicatorLegend({ chart, root: container }, { container, doc });
  const inst = chart.addIndicator(testId);
  assert.equal(inst.indicatorId, testId);
  legend.destroy();
});

test('E3-3: indicator-legend CSS elevates .il-row.il-row--menu-open z-index above sibling rows', () => {
  const doc = createMockDoc();
  const container = doc.createElement('div');
  const chart = { indicators: () => [], on: () => () => {} };
  const legend = mountIndicatorLegend({ chart, root: container }, { container, doc });
  const styleText = doc.head.children.map((c) => c.textContent).join('\n');
  assert.match(styleText, /\.il-row\.il-row--menu-open\s*\{[^}]*z-index\s*:\s*\d+/);
  legend.destroy();
});
