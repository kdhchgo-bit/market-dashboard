import test from 'node:test';
import assert from 'node:assert/strict';
import { createChartInteractions } from '../src/chart-interactions.js';

function createMockElement(tagName = 'div', { clientWidth = 800, clientHeight = 500, className = '' } = {}) {
  const listeners = new Map();
  const children = [];
  const attributes = new Map();
  const createdBySelector = new Map();

  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children,
    style: {},
    dataset: {},
    clientWidth,
    clientHeight,
    offsetHeight: 0,
    className,
    textContent: '',
    hidden: false,
    classList: {
      toggle() {},
      contains(cls) {
        return el.className.split(/\s+/).includes(cls);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    appendChild(child) {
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
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    contains(target) {
      if (target === el) return true;
      return children.some((c) => c === target || (typeof c.contains === 'function' && c.contains(target)));
    },
    closest(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : selector;
      let cur = el;
      while (cur) {
        if (cur.classList?.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(selector) {
      const list = el.querySelectorAll(selector);
      return list[0] ?? null;
    },
    querySelectorAll(selector) {
      if (createdBySelector.has(selector)) return createdBySelector.get(selector);
      const cls = selector.startsWith('.') ? selector.slice(1) : selector;
      const out = [];
      const visit = (node) => {
        for (const child of node.children || []) {
          if (child.classList?.contains(cls)) out.push(child);
          visit(child);
        }
      };
      visit(el);
      return out;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, right: el.clientWidth, bottom: el.clientHeight, width: el.clientWidth, height: el.clientHeight };
    },
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return el;
}

function withMockDocument(fn) {
  const prevDocument = globalThis.document;
  globalThis.document = {
    head: createMockElement('head'),
    getElementById() {
      return null;
    },
    createElement(tag) {
      return createMockElement(tag);
    },
  };
  try {
    return fn();
  } finally {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  }
}

function createMockChart() {
  const priceScale = {
    options: () => ({ autoScale: true, mode: 0, invertScale: false }),
    getVisibleRange: () => ({ from: 90, to: 110 }),
  };
  const timeScale = {
    rightOffset: 4,
    getVisibleLogicalRange: () => ({ from: 0, to: 99 }),
  };
  const series = {
    getData: () => [{ time: 1700000000, close: 100 }],
    priceScale: () => priceScale,
  };
  return {
    chart: {
      plotRect: () => ({ left: 0, top: 0, width: 736, height: 460 }),
      primaryPaneIndex: () => 0,
      panes: () => [{ priceScale: () => priceScale }],
      timeScale: () => timeScale,
      primarySeries: () => series,
    },
    series,
  };
}

test('bottom overlay controls lift by Math.max(callbackOffset, .tpo-table height) and clamp safely', () => {
  withMockDocument(() => {
    const cell = createMockElement('div', { className: 'oac-grid__cell', clientWidth: 800, clientHeight: 500 });
    const stage = createMockElement('div', { className: 'oac-stage', clientWidth: 800, clientHeight: 500 });
    stage.ownerDocument = globalThis.document;
    const tpoTable = createMockElement('table', { className: 'tpo-table', clientWidth: 800, clientHeight: 90 });
    tpoTable.offsetHeight = 90;
    cell.appendChild(stage);
    cell.appendChild(tpoTable);

    const { chart, series } = createMockChart();
    let callbackOffset = 0;

    const interactions = createChartInteractions({
      chart,
      series,
      container: stage,
      getBottomOverlayOffset: () => callbackOffset,
    });

    assert.equal(Object.keys(interactions).length, 12);
    assert.equal(typeof interactions.refreshOverlay, 'function');

    const scalesEl = stage.querySelector('.chart-scale-controls');
    const btnLatest = stage.querySelector('.chart-latest-btn');
    const btnReturn = stage.querySelector('.chart-return-btn');

    // DOM .tpo-table height (90) > callbackOffset (0) => 32 + 90 = 122px
    assert.equal(scalesEl.style.bottom, '122px');
    assert.equal(btnLatest.style.bottom, '122px');
    assert.equal(btnReturn.style.bottom, '122px');

    // Callback offset (140) > DOM .tpo-table height (90) => 32 + 140 = 172px
    callbackOffset = 140;
    interactions.refreshOverlay();
    assert.equal(scalesEl.style.bottom, '172px');
    assert.equal(btnLatest.style.bottom, '172px');
    assert.equal(btnReturn.style.bottom, '172px');

    // Clamped to Math.max(32, containerHeight - 44) = 456px
    callbackOffset = 900;
    interactions.refreshOverlay();
    assert.equal(scalesEl.style.bottom, '456px');
    assert.equal(btnLatest.style.bottom, '456px');
    assert.equal(btnReturn.style.bottom, '456px');

    interactions.destroy();
  });
});

test('defaults to 32px bottom when no table or callback offset is active', () => {
  withMockDocument(() => {
    const stage = createMockElement('div', { className: 'oac-stage', clientWidth: 800, clientHeight: 500 });
    stage.ownerDocument = globalThis.document;
    const { chart, series } = createMockChart();

    const interactions = createChartInteractions({ chart, series, container: stage });
    const scalesEl = stage.querySelector('.chart-scale-controls');
    const btnLatest = stage.querySelector('.chart-latest-btn');
    const btnReturn = stage.querySelector('.chart-return-btn');

    assert.equal(scalesEl.style.bottom, '32px');
    assert.equal(btnLatest.style.bottom, '32px');
    assert.equal(btnReturn.style.bottom, '32px');

    interactions.destroy();
  });
});
