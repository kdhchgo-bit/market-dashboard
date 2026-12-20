import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChartInteractions } from '../src/chart-interactions.js';
import { formatRunningIndicatorLabel } from '../src/desk-indicators.js';
import { buildAlertInput } from '../src/indicator-alert-dialog.js';

function createFakeElement(tag = 'div', doc = null) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    hidden: false,
    style: {},
    dataset: {},
    attributes: new Map(),
    parentNode: null,
    ownerDocument: doc,
    children,
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    removeAttribute(k) { this.attributes.delete(k); },
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    contains(node) {
      if (node === this) return true;
      return children.some(c => c.contains?.(node));
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500 }; },
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this.set.has(c)) this.set.delete(c);
          else this.set.add(c);
        } else if (force) {
          this.set.add(c);
        } else {
          this.set.delete(c);
        }
      },
      contains(c) { return this.set.has(c); },
    },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const arr = listeners.get(key);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatch(type, event, capture = true) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const arr = [...(listeners.get(key) ?? [])];
      for (const fn of arr) {
        fn(event);
        if (event.immediateStopped) break;
      }
    },
  };
  return el;
}

function createMockDoc() {
  const doc = {
    head: null,
    defaultView: {
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle() { return { position: 'relative' }; },
    },
    createElement(tag) { return createFakeElement(tag, doc); },
    getElementById() { return null; },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = createFakeElement('head', doc);
  return doc;
}

function createFakeChart() {
  return {
    on() { return () => {}; },
    panes() { return [{ element: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 740, height: 470 }) } }]; },
    navigationOptions() { return { mousePan: 'horizontal' }; },
    setNavigationOptions() {},
    priceAxisState() { return { autoFit: true, mode: 'linear', inverted: false }; },
    getVisibleLogicalRange() { return { from: 0, to: 100 }; },
    dataLayer: { length: 100 },
  };
}

test('U3-1: right-click on chart cancels active drawing tool and blocks context menu', () => {
  const doc = createMockDoc();
  const container = createFakeElement('div', doc);
  let activeTool = 'trend-line';
  let cancelCount = 0;
  let setToolCalls = [];

  const widget = {
    chart: createFakeChart(),
    draw: {
      activeTool: () => activeTool,
      erasing: () => false,
      cancel: () => { cancelCount += 1; },
      setTool: tool => { setToolCalls.push(tool); activeTool = tool; },
    },
  };

  const controller = createChartInteractions({
    widget,
    chart: widget.chart,
    container,
    document: doc,
  });

  const evt = {
    target: container,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
  };

  container.dispatch('contextmenu', evt, true);

  assert.equal(cancelCount, 1);
  assert.deepEqual(setToolCalls, [null]);
  assert.equal(activeTool, null);
  assert.equal(evt.defaultPrevented, true);
  assert.equal(evt.immediateStopped, true);

  // Subsequent right-click when in cursor mode should NOT be intercepted.
  const evt2 = {
    target: container,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
  };
  container.dispatch('contextmenu', evt2, true);
  assert.equal(evt2.defaultPrevented, false);
  assert.equal(evt2.immediateStopped, false);

  controller.destroy();
});

test('U3-2: right-click exits drawing eraser mode cleanly and blocks context menu', () => {
  const doc = createMockDoc();
  const container = createFakeElement('div', doc);
  let erasing = true;
  let cancelCount = 0;

  const widget = {
    chart: createFakeChart(),
    draw: {
      activeTool: () => null,
      erasing: () => erasing,
      setErasing: v => { erasing = Boolean(v); },
      cancel: () => { cancelCount += 1; },
    },
  };

  const controller = createChartInteractions({
    widget,
    chart: widget.chart,
    container,
    document: doc,
  });

  const evt = {
    target: container,
    defaultPrevented: false,
    immediateStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopImmediatePropagation() { this.immediateStopped = true; },
  };
  container.dispatch('contextmenu', evt, true);

  assert.equal(cancelCount, 1);
  assert.equal(erasing, false);
  assert.equal(evt.defaultPrevented, true);
  assert.equal(evt.immediateStopped, true);

  controller.destroy();
});

test('U3-3: formatRunningIndicatorLabel omits duplicate acronym parentheses in indicator picker', () => {
  assert.equal(
    formatRunningIndicatorLabel({ ko: '상대강도지수 (RSI)', en: 'Relative Strength Index (RSI)' }, 'RSI'),
    '상대강도지수 (RSI)',
  );
  assert.equal(
    formatRunningIndicatorLabel({ ko: '이동평균 수렴확산 (MACD)', en: 'MACD' }, 'MACD'),
    '이동평균 수렴확산 (MACD)',
  );
  assert.equal(
    formatRunningIndicatorLabel({ ko: '단순이동평균', en: 'Simple Moving Average (SMA)' }, 'SMA'),
    '단순이동평균 (SMA)',
  );
  assert.equal(
    formatRunningIndicatorLabel({ ko: 'VWAP', en: 'VWAP' }, 'VWAP'),
    'VWAP',
  );
});

test('U3-4: drawing properties and objects panel Korean labels are present in chart-workspace', () => {
  const src = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  for (const key of [
    "Custom: '사용자 지정'",
    "Width: '굵기'",
    "Behavior: '동작'",
    "'Extend left': '왼쪽 연장'",
    "'Extend right': '오른쪽 연장'",
    "'Show stats': '통계 표시'",
    "Selected: '선택됨'",
    "Focus: '초점'",
    "Deselect: '선택 해제'",
    "Earlier: '뒤로'",
    "Later: '앞으로'",
    "'Group selected': '선택 항목 그룹화'",
  ]) {
    assert.ok(src.includes(key), `Missing Korean translation entry: ${key}`);
  }
});

test('U3-5: indicator and drawing alert input builder validates required numeric inputs and builds payloads', () => {
  const indPayload = buildAlertInput(
    { condition: 'crossingUp', value: '95500', trigger: 'once', title: 'SMA 상향 돌파', message: '' },
    { kind: 'indicator', instanceId: 'sma-1', plotKey: 'ma', indicatorTitle: 'SMA', symbol: 'BTCUSDT', interval: '5m' },
  );
  assert.equal(indPayload.source.kind, 'indicator');
  assert.equal(indPayload.source.value, 95500);
  assert.equal(indPayload.condition, 'crossingUp');
  assert.equal(indPayload.title, 'SMA 상향 돌파');

  assert.throws(
    () => buildAlertInput(
      { condition: 'crossing', value: '', trigger: 'once', title: '' },
      { kind: 'price', symbol: 'BTCUSDT', interval: '5m' },
    ),
    /숫자/,
  );

  const drawPayload = buildAlertInput(
    { condition: 'crossing', trigger: 'onBarClose', title: '추세선 돌파', message: '' },
    { kind: 'drawing', drawingId: 'd-1', tool: 'trend-line', label: '추세선', symbol: 'BTCUSDT', interval: '5m' },
  );
  assert.equal(drawPayload.source.kind, 'drawing');
  assert.equal(drawPayload.source.drawingId, 'd-1');
  assert.equal(drawPayload.policy, 'onBarClose');
});
