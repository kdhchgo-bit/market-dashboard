import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  drawingSettingsSchema,
  getDrawingTool,
  hasDrawingTool,
} from 'openalgo-charts/draw';
import {
  attachDrawingTextEditor,
  isTextContentTool,
  patchFilledDrawingHitTest,
} from '../src/drawing-usability.js';
import {
  CHART_LABELS,
  translateChartLabel,
} from '../src/chart-workspace.js';

function createFakeElement(tag, ownerDocument) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    attributes: new Map(),
    tabIndex: -1,
    textContent: '',
    innerText: '',
    isContentEditable: true,
    ownerDocument,
    parentNode: null,
    focused: false,
    removed: false,
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    },
    getAttribute(k) {
      return this.attributes.get(k) ?? null;
    },
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    remove() {
      this.removed = true;
      if (ownerDocument.activeElement === this) {
        ownerDocument.activeElement = null;
      }
      if (this.parentNode && Array.isArray(this.parentNode._children)) {
        const idx = this.parentNode._children.indexOf(this);
        if (idx >= 0) this.parentNode._children.splice(idx, 1);
      }
    },
    focus() {
      this.focused = true;
      ownerDocument.activeElement = this;
    },
    querySelector(sel) {
      if (sel === '.oac-layer' || sel === '.oac-chart') return this;
      if (sel === '.oac-textedit') {
        return children.find((c) => c.className === 'oac-textedit' && !c.removed) ?? null;
      }
      return null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 500 };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const fns = listeners.get(type) ?? [];
      for (const fn of [...fns]) fn(event);
    },
    _children: children,
  };
  return el;
}

function createMockWidget() {
  let activeTool = null;
  let selectedId = null;
  const drawings = new Map();
  const handlers = new Map();
  const historyStack = [];
  let historyIndex = -1;

  const doc = {
    activeElement: null,
    defaultView: null,
    createElement(tag) {
      return createFakeElement(tag, doc);
    },
  };
  const root = createFakeElement('div', doc);

  function emit(event, payload) {
    const list = handlers.get(event) ?? [];
    for (const fn of [...list]) fn(payload);
  }

  function snapshot() {
    return [...drawings.values()].map((d) => structuredClone(d));
  }

  function restoreSnapshot(list) {
    drawings.clear();
    for (const d of list) drawings.set(d.id, structuredClone(d));
  }

  const history = {
    isDestroyed: false,
    transact(fn, label) {
      const before = snapshot();
      fn();
      const after = snapshot();
      historyStack.splice(historyIndex + 1);
      historyStack.push({ label, before, after });
      historyIndex = historyStack.length - 1;
    },
    undo() {
      if (historyIndex < 0) return false;
      const entry = historyStack[historyIndex--];
      restoreSnapshot(entry.before);
      return true;
    },
    redo() {
      if (historyIndex + 1 >= historyStack.length) return false;
      const entry = historyStack[++historyIndex];
      restoreSnapshot(entry.after);
      return true;
    },
    stack() {
      return historyStack;
    },
  };

  const chart = {
    _container: root,
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
      return () => {
        const arr = handlers.get(event);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
    emit,
    plotRect() {
      return { left: 0, top: 0, width: 800, height: 500 };
    },
    panes() {
      return [{ priceScale: { format: (v) => String(v) } }];
    },
    timeToCoordinate(t) {
      return Number(t);
    },
    priceToCoordinate(p) {
      return Number(p);
    },
  };

  const draw = {
    setTool(t) {
      activeTool = t;
    },
    activeTool() {
      return activeTool;
    },
    erasing() {
      return false;
    },
    add(d, { simulateUserPlace = false } = {}) {
      const copy = structuredClone(d);
      drawings.set(copy.id, copy);
      if (simulateUserPlace) activeTool = copy.tool;
      emit('draw:add', { drawing: copy });
      if (simulateUserPlace) activeTool = null;
      return copy;
    },
    get(id) {
      return drawings.get(id) ?? null;
    },
    drawings() {
      return [...drawings.values()];
    },
    update(id, patch) {
      const prev = drawings.get(id);
      if (!prev) return null;
      const next = { ...prev, ...patch };
      drawings.set(id, next);
      return next;
    },
    select(id) {
      selectedId = id;
    },
    selected() {
      return selectedId;
    },
    screenPoints(id) {
      const d = drawings.get(id);
      if (!d) return [];
      return (d.points ?? []).map((p) => ({ x: p.time, y: p.price }));
    },
  };

  return { root, chart, draw, history, _rail: { refreshed: 0, refresh() { this.refreshed += 1; } } };
}

test('V02-1: text tool opens inline editor immediately after placement and commits on Enter with Undo/Redo', async () => {
  const widget = createMockWidget();
  const controller = attachDrawingTextEditor(widget);

  assert.equal(isTextContentTool('text'), true);
  assert.equal(isTextContentTool('callout'), true);
  assert.equal(isTextContentTool('note'), true);
  assert.equal(isTextContentTool('trend-line'), false);

  widget.draw.add(
    {
      id: 'txt-1',
      tool: 'text',
      paneIndex: 0,
      points: [{ time: 180, price: 200 }],
      text: { value: 'Text', fontSize: 14 },
      style: { color: '#ffffff' },
    },
    { simulateUserPlace: true },
  );

  await Promise.resolve();
  assert.equal(controller.isOpen(), true);
  const editorEl = widget.root.querySelector('.oac-textedit');
  assert.ok(editorEl, 'inline editor .oac-textedit should be mounted');
  assert.equal(editorEl.focused, true);
  assert.equal(editorEl.textContent, 'Text');

  // Type and commit with Enter
  editorEl.innerText = '지지선 메모';
  let stopped = false;
  let prevented = false;
  editorEl.dispatch('keydown', {
    key: 'Enter',
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    stopPropagation() { stopped = true; },
    preventDefault() { prevented = true; },
  });

  assert.equal(stopped, true);
  assert.equal(prevented, true);
  assert.equal(controller.isOpen(), false);
  assert.equal(widget.draw.get('txt-1').text.value, '지지선 메모');

  // Undo reverts text edit; Redo reapplies it
  assert.equal(widget.history.undo(), true);
  assert.equal(widget.draw.get('txt-1').text.value, 'Text');
  assert.equal(widget.history.redo(), true);
  assert.equal(widget.draw.get('txt-1').text.value, '지지선 메모');

  controller.destroy();
});

test('V02-1: double-clicking a text drawing opens inline editor without resetting scale, and Escape cancels', () => {
  const widget = createMockWidget();
  const controller = attachDrawingTextEditor(widget);

  // External add (not user placement) should NOT auto-open editor
  widget.draw.add({
    id: 'txt-2',
    tool: 'text',
    paneIndex: 0,
    points: [{ time: 200, price: 220 }],
    text: { value: '기존 텍스트', fontSize: 14 },
    style: { color: '#ffffff' },
  });
  assert.equal(controller.isOpen(), false);

  // Double-click near the text drawing
  const dblEvent = { paneIndex: 0, x: 210, y: 226, handled: false };
  widget.chart.emit('dblclick', dblEvent);
  assert.equal(dblEvent.handled, true, 'dblclick should mark event.handled=true to prevent resetScale');
  assert.equal(widget.draw.selected(), 'txt-2');
  assert.equal(controller.isOpen(), true);

  const editorEl = widget.root.querySelector('.oac-textedit');
  assert.ok(editorEl);
  assert.equal(editorEl.textContent, '기존 텍스트');

  // Shift+Enter should NOT close editor (allows multiline)
  editorEl.dispatch('keydown', {
    key: 'Enter',
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    isComposing: false,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(controller.isOpen(), true);

  // IME composing Enter should NOT close editor
  editorEl.dispatch('keydown', {
    key: 'Enter',
    shiftKey: false,
    isComposing: true,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(controller.isOpen(), true);

  // Escape cancels without modifying drawing value
  editorEl.innerText = '취소될 변경';
  editorEl.dispatch('keydown', {
    key: 'Escape',
    isComposing: false,
    stopPropagation() {},
    preventDefault() {},
  });
  assert.equal(controller.isOpen(), false);
  assert.equal(widget.draw.get('txt-2').text.value, '기존 텍스트');

  controller.destroy();
});

test('V02-2: Fibonacci tools and Text Properties dialog labels are translated to Korean', () => {
  const fibTools = [
    ['schema.drawing.fib-retracement.name', 'Fib Retracement'],
    ['schema.drawing.fib-extension.name', 'Trend-Based Fib Extension'],
    ['schema.drawing.fib-extension-two-point.name', 'Fib Extension (Two Point)'],
    ['schema.drawing.fib-time-zone.name', 'Fib Time Zone'],
    ['schema.drawing.fib-fan.name', 'Fib Fan'],
    ['schema.drawing.fib-speed-resistance-fan.name', 'Fib Speed Resistance Fan'],
    ['schema.drawing.trend-fib-time.name', 'Trend Fib Time'],
    ['schema.drawing.fib-circles.name', 'Fib Circles'],
    ['schema.drawing.fib-speed-resistance-arcs.name', 'Fib Speed Resistance Arcs'],
    ['schema.drawing.fib-wedge.name', 'Fib Wedge'],
    ['schema.drawing.fib-spiral.name', 'Fib Spiral'],
  ];

  for (const [schemaKey, fallback] of fibTools) {
    const ko = translateChartLabel(schemaKey, fallback);
    assert.ok(ko && /[가-힣]/.test(ko), `Expected Korean label for ${schemaKey}, got ${ko}`);
  }

  const textPropsKeys = [
    'Style',
    'Coordinates',
    'Edit text',
    'Text color',
    'Font size',
    'Font',
    'Sans',
    'Serif',
    'Mono',
    'Bold',
    'Italic',
    'Align',
    'Left',
    'Center',
    'Right',
    'Vertical align',
    'Top',
    'Middle',
    'Bottom',
    'Wrap',
    'Wrap width',
    'Background',
    'Background color',
    'Background opacity',
    'Border',
    'Border color',
    'Border width',
    'Anchor',
    'Time and price',
    'Screen',
    'Custom',
    'Palette',
    'Point {number}',
    'Times are on the chart clock, {zone}.',
  ];

  for (const key of textPropsKeys) {
    const ko = translateChartLabel(key, key);
    assert.ok(ko && /[가-힣]/.test(ko), `Expected Korean translation for "${key}", got "${ko}"`);
    assert.ok(Object.hasOwn(CHART_LABELS, key), `CHART_LABELS should define "${key}"`);
  }
});

test('V02-3: triangle and parallel-channel interior hit-testing succeeds when filled', () => {
  patchFilledDrawingHitTest();

  assert.equal(hasDrawingTool('triangle'), true);
  const tri = getDrawingTool('triangle');
  const triPts = [
    { x: 100, y: 200 },
    { x: 260, y: 200 },
    { x: 180, y: 80 },
  ];
  const triFilledDist = tri.distance(180, 160, {
    pts: triPts,
    drawing: { tool: 'triangle', style: { fill: true } },
    rc: { plotWidth: 800, plotHeight: 500, dpr: 1 },
  });
  assert.equal(triFilledDist, 0, 'click inside filled triangle should hit with distance 0');

  const triUnfilledDist = tri.distance(180, 160, {
    pts: triPts,
    drawing: { tool: 'triangle', style: { fill: false } },
    rc: { plotWidth: 800, plotHeight: 500, dpr: 1 },
  });
  assert.ok(triUnfilledDist > 10, 'click inside unfilled triangle should still miss');

  assert.equal(hasDrawingTool('parallel-channel'), true);
  const ch = getDrawingTool('parallel-channel');
  const chPts = [
    { x: 100, y: 200 },
    { x: 300, y: 200 },
    { x: 200, y: 120 },
  ];
  const chFilledDist = ch.distance(200, 160, {
    pts: chPts,
    drawing: { tool: 'parallel-channel', style: { fill: true } },
    rc: { plotWidth: 800, plotHeight: 500, dpr: 1 },
  });
  assert.equal(chFilledDist, 0, 'click inside filled parallel-channel should hit with distance 0');

  const chOutsideDist = ch.distance(200, 50, {
    pts: chPts,
    drawing: { tool: 'parallel-channel', style: { fill: true } },
    rc: { plotWidth: 800, plotHeight: 500, dpr: 1 },
  });
  assert.ok(chOutsideDist > 10, 'click outside parallel-channel should miss');
});

test('V02 wiring: chart-workspace and main.js integrate drawing-usability and .oac-textedit modal guard', async () => {
  const [wsSrc, mainSrc] = await Promise.all([
    readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/main.js', import.meta.url), 'utf8'),
  ]);
  assert.match(wsSrc, /attachDrawingTextEditor/);
  assert.match(wsSrc, /patchFilledDrawingHitTest/);
  assert.match(mainSrc, /\.oac-textedit:not\(\[hidden\]\)/);
  assert.equal(drawingSettingsSchema('text')?.textIsContent, true);
});
