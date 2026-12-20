import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { InstrumentDrawings, memoryDrawingStore } from 'openalgo-charts/draw';
import { createShortcutManager } from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';
import { createChartInteractions } from '../src/chart-interactions.js';
import { attachDrawingAlerts } from '../src/drawing-alerts.js';

function makeKeyEvent(overrides = {}) {
  const ev = {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    propagationStopped: false,
    immediatePropagationStopped: false,
    target: { tagName: 'DIV', isContentEditable: false, getAttribute: () => null },
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    stopImmediatePropagation() {
      this.immediatePropagationStopped = true;
      this.propagationStopped = true;
    },
    ...overrides,
  };
  return ev;
}

/**
 * Simulates main.js capture listener registered BEFORE openalgo-charts widget._keymap
 * (which also attaches a capture listener on document and does NOT check defaultPrevented).
 */
function createCapturePipeline({ shortcutManager, isAnyModalOpen = () => false, widgetKeymapHandle }) {
  const listeners = [];
  const doc = {
    addEventListener(type, fn, capture) {
      if (type === 'keydown' && capture) listeners.push(fn);
    },
    dispatchKeyDown(event) {
      for (const fn of [...listeners]) {
        if (event.immediatePropagationStopped) break;
        fn(event);
      }
    },
  };

  // main.js capture listener (registered first)
  doc.addEventListener('keydown', (event) => {
    if (event.defaultPrevented) return;
    const anyModalOpen = isAnyModalOpen();
    if (anyModalOpen && event.key === 'Escape') {
      return;
    }
    if (shortcutManager.handleKeyDown(event)) {
      event.stopImmediatePropagation?.();
      return;
    }
  }, true);

  // openalgo-charts widget keymap capture listener (registered second, ignores defaultPrevented)
  doc.addEventListener('keydown', (event) => {
    widgetKeymapHandle(event);
  }, true);

  return doc;
}

test('T08-(1): Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z execute exactly once when widget keymap is also attached', async () => {
  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(
    mainSrc.includes('if (shortcutManager?.handleKeyDown?.(event)) {\n    event.stopImmediatePropagation?.();\n    return;\n  }'),
    'main.js stops immediate propagation after shortcutManager handles keydown',
  );
  assert.ok(
    mainSrc.includes("if (anyModalOpen && event.key === 'Escape') {"),
    'main.js does not block Escape when a modal/dialog is open',
  );

  let undoCount = 0;
  let redoCount = 0;
  let railRefreshCount = 0;
  const widget = {
    history: {
      isDestroyed: false,
      undo() { undoCount += 1; return true; },
      redo() { redoCount += 1; return true; },
    },
    _rail: {
      refresh() { railRefreshCount += 1; },
    },
  };

  const actions = createShortcutActions({ getActiveWidget: () => widget });
  const mgr = createShortcutManager({ actions });
  const doc = createCapturePipeline({
    shortcutManager: mgr,
    widgetKeymapHandle(ev) {
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'z') widget.history.undo();
      if (mod && (ev.key.toLowerCase() === 'y' || (ev.shiftKey && ev.key.toLowerCase() === 'z'))) {
        widget.history.redo();
      }
    },
  });

  doc.dispatchKeyDown(makeKeyEvent({ key: 'z', code: 'KeyZ', ctrlKey: true }));
  assert.equal(undoCount, 1, 'Ctrl+Z must undo exactly 1 step, not 2');

  doc.dispatchKeyDown(makeKeyEvent({ key: 'y', code: 'KeyY', ctrlKey: true }));
  assert.equal(redoCount, 1, 'Ctrl+Y must redo exactly 1 step, not 2');

  doc.dispatchKeyDown(makeKeyEvent({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }));
  assert.equal(redoCount, 2, 'Ctrl+Shift+Z must redo exactly 1 step, not 2');
  assert.equal(railRefreshCount, 3, 'rail refreshes after each undo/redo');
});

test('T08-(2): Arrow keys nudge selected drawing without panning price or time axis, and pan normally when unselected', () => {
  let selectedIds = ['d1'];
  const nudges = [];
  const pans = [];

  const widget = {
    draw: {
      selection: () => selectedIds,
      selected: () => selectedIds[0] ?? null,
      nudge: (ids, dx, dy) => nudges.push({ ids: [...ids], dx, dy }),
    },
  };
  const ci = {
    panBars: (n) => pans.push(['bars', n]),
    panPrice: (r) => pans.push(['price', r]),
  };

  const actions = createShortcutActions({
    getActiveWidget: () => widget,
    getChartInteractions: () => ci,
  });
  const mgr = createShortcutManager({ actions });
  const doc = createCapturePipeline({
    shortcutManager: mgr,
    widgetKeymapHandle(ev) {
      if (selectedIds.length === 0) return;
      const step = ev.shiftKey ? 10 : 1;
      if (ev.key === 'ArrowUp') widget.draw.nudge(selectedIds, 0, -step);
      if (ev.key === 'ArrowDown') widget.draw.nudge(selectedIds, 0, step);
      if (ev.key === 'ArrowLeft') widget.draw.nudge(selectedIds, -step, 0);
      if (ev.key === 'ArrowRight') widget.draw.nudge(selectedIds, step, 0);
    },
  });

  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowUp', code: 'ArrowUp' }));
  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowDown', code: 'ArrowDown' }));
  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowLeft', code: 'ArrowLeft' }));
  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowRight', code: 'ArrowRight' }));

  assert.equal(pans.length, 0, 'chart price/time axis must NOT move while a drawing is selected');
  assert.deepEqual(nudges, [
    { ids: ['d1'], dx: 0, dy: -1 },
    { ids: ['d1'], dx: 0, dy: 1 },
    { ids: ['d1'], dx: -1, dy: 0 },
    { ids: ['d1'], dx: 1, dy: 0 },
  ]);

  // Clear selection: arrow keys should now pan the chart normally
  selectedIds = [];
  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowUp', code: 'ArrowUp' }));
  doc.dispatchKeyDown(makeKeyEvent({ key: 'ArrowLeft', code: 'ArrowLeft' }));
  assert.deepEqual(pans, [
    ['price', 0.1],
    ['bars', -5],
  ]);
});

test('T08-(3) & Backspace: tool.deleteSelected uses removeMany, preserves locked/read-only drawings, and yields Backspace while placing', () => {
  const drawings = new Map([
    ['d1', { id: 'd1', tool: 'trend-line', locked: false }],
    ['d2', { id: 'd2', tool: 'horizontal-line', locked: true }],
    ['d3', { id: 'd3', tool: 'rectangle', locked: false, policy: { editable: false } }],
    ['d4', { id: 'd4', tool: 'ray', locked: false }],
  ]);
  let selection = ['d1', 'd2', 'd3', 'd4'];
  let activeTool = null;
  let removeCalled = 0;
  const removeManyCalls = [];
  const txLabels = [];
  let popAnchorCalls = 0;

  const widget = {
    history: {
      transact(fn, label) {
        txLabels.push(label);
        return fn();
      },
    },
    draw: {
      activeTool: () => activeTool,
      selection: () => selection,
      get: (id) => drawings.get(id),
      remove() {
        removeCalled += 1;
        throw new Error('draw.remove() must not be called with array when removeMany exists');
      },
      removeMany(ids) {
        removeManyCalls.push([...ids]);
        for (const id of ids) drawings.delete(id);
        selection = selection.filter((id) => !ids.includes(id));
      },
      popAnchor() {
        popAnchorCalls += 1;
      },
    },
  };

  const actions = createShortcutActions({ getActiveWidget: () => widget });
  const mgr = createShortcutManager({ actions });
  const doc = createCapturePipeline({
    shortcutManager: mgr,
    widgetKeymapHandle(ev) {
      if (ev.key === 'Backspace' && activeTool != null) {
        widget.draw.popAnchor();
      }
    },
  });

  // Backspace while placing a drawing must drop last anchor, NOT delete selected drawings
  activeTool = 'trend-line';
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Backspace', code: 'Backspace' }));
  assert.equal(popAnchorCalls, 1, 'Backspace while placing drops last anchor');
  assert.equal(removeManyCalls.length, 0, 'Backspace while placing does not delete drawings');

  // Delete when not placing: deletes only unlocked & editable drawings via removeMany
  activeTool = null;
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Delete', code: 'Delete' }));
  assert.equal(removeCalled, 0, 'draw.remove() was never called');
  assert.deepEqual(removeManyCalls, [['d1', 'd4']]);
  assert.deepEqual(txLabels, ['delete']);
  assert.equal(drawings.has('d2'), true, 'locked drawing must remain');
  assert.equal(drawings.has('d3'), true, 'read-only drawing must remain');

  // Delete when only locked/read-only drawings remain selected: must do nothing
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Delete', code: 'Delete' }));
  assert.equal(removeManyCalls.length, 1, 'locked/read-only selection must not be deleted');

  // Backspace when not placing deletes unlocked drawing
  drawings.set('d5', { id: 'd5', tool: 'trend-line', locked: false });
  selection = ['d5'];
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Backspace', code: 'Backspace' }));
  assert.deepEqual(removeManyCalls, [['d1', 'd4'], ['d5']]);
  assert.equal(drawings.has('d5'), false);
});

test('T08 Esc & Property Dialog: Escape closes open oac-dialog without clearing selection, exits tool/eraser, and clears selection when idle', async () => {
  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  for (const sel of ['.oac-dialog:not([hidden])', '.oac-menu:not([hidden])', '.oac-color__popover:not([hidden])']) {
    assert.ok(mainSrc.includes(sel), `isAnyModalOpen includes ${sel}`);
  }

  let modalOpen = true;
  let dialogClosed = 0;
  let erasing = false;
  let activeTool = null;
  let selection = ['d1'];
  let cancelCalls = 0;
  let drawLock = true;

  const widget = {
    draw: {
      erasing: () => erasing,
      setEraser: (v) => { erasing = Boolean(v); },
      activeTool: () => activeTool,
      setTool: (t) => { activeTool = t; },
      cancel: () => { cancelCalls += 1; activeTool = null; },
      selection: () => selection,
      select: (id) => { selection = id ? [id] : []; },
      get: (id) => (id === 'd1' ? { id: 'd1', tool: 'trend-line', locked: false } : undefined),
      removeMany: () => { throw new Error('must not delete while dialog is open'); },
    },
    _rail: {
      setDrawLock: (v) => { drawLock = Boolean(v); },
      refresh: () => {},
    },
  };

  const actions = createShortcutActions({ getActiveWidget: () => widget });
  const mgr = createShortcutManager({ actions, isModalOpen: () => modalOpen });
  const doc = createCapturePipeline({
    shortcutManager: mgr,
    isAnyModalOpen: () => modalOpen,
    widgetKeymapHandle(ev) {
      if (modalOpen && ev.key === 'Escape') {
        modalOpen = false;
        dialogClosed += 1;
      }
    },
  });

  // 1. Delete while properties dialog is open must NOT delete the drawing
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Delete', code: 'Delete' }));
  assert.deepEqual(selection, ['d1'], 'drawing stays selected while dialog is open');

  // 2. Escape while properties dialog is open closes dialog and keeps selection intact
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Escape', code: 'Escape' }));
  assert.equal(dialogClosed, 1, 'Escape reaches openalgo-charts dialog close listener');
  assert.equal(modalOpen, false);
  assert.deepEqual(selection, ['d1'], 'closing dialog does not clear drawing selection');

  // 3. Escape while eraser is active turns off eraser only
  erasing = true;
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Escape', code: 'Escape' }));
  assert.equal(erasing, false, 'Escape disables eraser');
  assert.deepEqual(selection, ['d1'], 'disabling eraser does not clear selection');

  // 4. Escape while placing/tool active cancels tool and drawLock without clearing selection
  activeTool = 'trend-line';
  drawLock = true;
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Escape', code: 'Escape' }));
  assert.equal(cancelCalls, 1, 'Escape calls draw.cancel()');
  assert.equal(activeTool, null);
  assert.equal(drawLock, false, 'Escape clears rail drawLock');
  assert.deepEqual(selection, ['d1'], 'leaving tool does not also clear selection in the same keypress');

  // 5. Escape when idle with selection clears selection
  doc.dispatchKeyDown(makeKeyEvent({ key: 'Escape', code: 'Escape' }));
  assert.deepEqual(selection, [], 'Escape clears selection when no tool/dialog is active');

  // 6. Escape when completely idle returns false (does not block propagation)
  const idleEv = makeKeyEvent({ key: 'Escape', code: 'Escape' });
  doc.dispatchKeyDown(idleEv);
  assert.equal(idleEv.immediatePropagationStopped, false);
});

test('T08 Magnet / Lock / Hide: Alt+M cycles magnet modes and Ctrl hold restores previous magnet mode', () => {
  let magnet = 'off';
  const widget = {
    draw: {
      magnetMode: () => magnet,
      setOptions: (patch) => { if (patch.magnet) magnet = patch.magnet; },
    },
  };
  const actions = createShortcutActions({ getActiveWidget: () => widget });
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(magnet, 'weak');
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(magnet, 'strong');
  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(magnet, 'off');

  actions['hold.magnet'](true, ['Control']);
  assert.equal(magnet, 'weak');
  actions['hold.magnet'](false, []);
  assert.equal(magnet, 'off');
});

test('T08 Drag & Endpoint Editing: chart-interactions does not pan price scale while drawing tool/eraser or primitive drag is active', () => {
  const listeners = new Map();
  let panByPixelsCalls = 0;
  let activeTool = 'trend-line';
  let erasing = false;

  const chartHandlers = new Map();
  const priceScale = {
    options: () => ({ autoScale: false, mode: 'linear', invertScale: false }),
    getVisibleRange: () => ({ from: 100, to: 200 }),
    setVisibleRange: () => {},
    setAutoScale: () => {},
    panByPixels: () => { panByPixelsCalls += 1; },
  };
  const chart = {
    primaryPaneIndex: () => 0,
    plotRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
    panes: () => [{ priceScale: () => priceScale }],
    primarySeries: () => ({ id: 's1', getData: () => [{ time: 1, close: 150 }], priceScale: () => priceScale }),
    priceScale: () => priceScale,
    on(ev, fn) {
      if (!chartHandlers.has(ev)) chartHandlers.set(ev, new Set());
      chartHandlers.get(ev).add(fn);
      return () => chartHandlers.get(ev)?.delete(fn);
    },
    emit(ev, payload) {
      for (const fn of [...(chartHandlers.get(ev) ?? [])]) fn(payload);
    },
    invalidate: () => {},
  };
  const widget = {
    chart,
    draw: {
      activeTool: () => activeTool,
      erasing: () => erasing,
    },
  };

  const container = {
    clientWidth: 860,
    clientHeight: 440,
    style: {},
    ownerDocument: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 860, bottom: 440, width: 860, height: 440 }),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
  };

  const interactions = createChartInteractions({ widget, container });

  // 1. Drawing tool active: dragging on plot must NOT pan price scale
  container.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 200, clientY: 200, target: container });
  container.dispatch('pointermove', { button: 0, buttons: 1, pointerId: 1, clientX: 250, clientY: 240, target: container });
  container.dispatch('pointerup', { button: 0, pointerId: 1, clientX: 250, clientY: 240, target: container });
  assert.equal(panByPixelsCalls, 0, 'price scale must not pan while drawing tool is active');

  // 2. Eraser active: dragging on plot must NOT pan price scale
  activeTool = null;
  erasing = true;
  container.dispatch('pointerdown', { button: 0, pointerId: 2, clientX: 200, clientY: 200, target: container });
  container.dispatch('pointermove', { button: 0, buttons: 1, pointerId: 2, clientX: 240, clientY: 250, target: container });
  container.dispatch('pointerup', { button: 0, pointerId: 2, clientX: 240, clientY: 250, target: container });
  assert.equal(panByPixelsCalls, 0, 'price scale must not pan while eraser is active');

  // 3. Primitive/endpoint drag: pointerdown followed by drag:start cancels plot-pan
  erasing = false;
  container.dispatch('pointerdown', { button: 0, pointerId: 3, clientX: 200, clientY: 200, target: container });
  chart.emit('drag:start', { id: 'd1' });
  container.dispatch('pointermove', { button: 0, buttons: 1, pointerId: 3, clientX: 220, clientY: 240, target: container });
  chart.emit('drag:end', { id: 'd1' });
  container.dispatch('pointerup', { button: 0, pointerId: 3, clientX: 220, clientY: 240, target: container });
  assert.equal(panByPixelsCalls, 0, 'price scale must not pan during drawing/endpoint drag');

  // 4. Normal idle plot drag still pans price scale
  container.dispatch('pointerdown', { button: 0, pointerId: 4, clientX: 200, clientY: 200, target: container });
  container.dispatch('pointermove', { button: 0, buttons: 1, pointerId: 4, clientX: 200, clientY: 230, target: container });
  container.dispatch('pointerup', { button: 0, pointerId: 4, clientX: 200, clientY: 230, target: container });
  assert.equal(panByPixelsCalls, 1, 'normal plot drag continues to pan price scale');

  interactions.destroy();
});

test('T08 Symbol & Interval Switch Preservation: drawingScope instrument preserves drawings across symbol & interval switches', async () => {
  const wsSrc = await readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.ok(wsSrc.includes("drawingScope: 'instrument'"), 'chart-workspace configures instrument-scoped drawing persistence');

  // Verify openalgo-charts InstrumentDrawings preserves drawings per symbol and across interval switches
  const store = memoryDrawingStore();
  let currentDrawings = [];
  const handlers = new Map();
  const chart = {
    on(ev, fn) {
      if (!handlers.has(ev)) handlers.set(ev, new Set());
      handlers.get(ev).add(fn);
      return () => handlers.get(ev)?.delete(fn);
    },
    emit(ev, payload) {
      for (const fn of [...(handlers.get(ev) ?? [])]) fn(payload);
    },
    paneCount: () => 1,
  };
  const draw = {
    activeTool: () => null,
    activeToolSpace: () => 'data',
    setTool: () => {},
    cancelDrag: () => {},
    toJSON: () => ({ version: 1, drawings: currentDrawings.map((d) => ({ ...d })) }),
    fromJSON: (doc) => { currentDrawings = (doc?.drawings ?? []).map((d) => ({ ...d })); },
    clear: () => { currentDrawings = []; },
  };

  const inst = new InstrumentDrawings(chart, draw, {
    store,
    instrument: { symbol: 'BTCUSDT', exchange: 'crypto' },
  });

  currentDrawings.push({ id: 'btc-line-1', tool: 'trend-line', points: [{ time: 1000, price: 90000 }, { time: 2000, price: 91000 }] });
  chart.emit('drawing:change', { kind: 'add', ids: ['btc-line-1'] });

  // Interval switch on same instrument keeps BTC drawings
  inst.setInstrument({ symbol: 'BTCUSDT', exchange: 'crypto' });
  assert.equal(currentDrawings.length, 1);
  assert.equal(currentDrawings[0].id, 'btc-line-1');

  // Switch to ETHUSDT: BTC drawings are saved and ETH starts empty
  inst.setInstrument({ symbol: 'ETHUSDT', exchange: 'crypto' });
  assert.equal(currentDrawings.length, 0);

  // Switch back to BTCUSDT: BTC drawings are restored
  inst.setInstrument({ symbol: 'BTCUSDT', exchange: 'crypto' });
  assert.equal(currentDrawings.length, 1);
  assert.equal(currentDrawings[0].id, 'btc-line-1');

  inst.destroy();
});

test('T08 Drawing Alert Button: mounts in .oac-drawbar, toggles by supported selection, and opens alert dialog on click', async () => {
  const listeners = new Map();
  const drawbarChildren = [];
  const moreBtn = {
    dataset: { drawbar: 'more' },
    parentNode: null,
  };
  const drawbar = {
    children: drawbarChildren,
    ownerDocument: null,
    querySelector(sel) {
      if (sel === '[data-drawbar="more"]') return moreBtn;
      if (sel === '[data-drawbar="alert"]') return drawbarChildren.find((c) => c.dataset?.drawbar === 'alert') ?? null;
      return null;
    },
    insertBefore(el, ref) {
      const idx = drawbarChildren.indexOf(ref);
      if (idx >= 0) drawbarChildren.splice(idx, 0, el);
      else drawbarChildren.push(el);
      el.parentNode = drawbar;
      el.isConnected = true;
      return el;
    },
    appendChild(el) {
      drawbarChildren.push(el);
      el.parentNode = drawbar;
      el.isConnected = true;
      return el;
    },
  };
  moreBtn.parentNode = drawbar;
  drawbarChildren.push(moreBtn);

  const doc = {
    head: { appendChild() {} },
    getElementById: () => null,
    createElement(tag) {
      const elListeners = new Map();
      const attrs = new Map();
      return {
        tagName: tag.toUpperCase(),
        dataset: {},
        style: {},
        hidden: false,
        disabled: false,
        innerHTML: '',
        title: '',
        isConnected: false,
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener(type, fn) {
          if (!elListeners.has(type)) elListeners.set(type, new Set());
          elListeners.get(type).add(fn);
        },
        click() {
          for (const fn of [...(elListeners.get('click') ?? [])]) {
            fn({ stopPropagation() {}, preventDefault() {} });
          }
        },
        remove() {
          this.isConnected = false;
        },
      };
    },
  };
  drawbar.ownerDocument = doc;

  const drawings = new Map([
    ['t1', { id: 't1', tool: 'trend-line', space: 'data', points: [{ time: 1000, price: 100 }, { time: 2000, price: 110 }] }],
    ['txt1', { id: 'txt1', tool: 'text', space: 'data', points: [{ time: 1000, price: 100 }] }],
  ]);
  let selection = [];
  const chart = {
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    emit(ev, payload) {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn(payload);
    },
  };
  const widget = {
    chart,
    symbol: () => 'BTCUSDT',
    exchange: () => 'crypto',
    interval: () => '5m',
    root: {
      ownerDocument: doc,
      querySelector: (sel) => (sel === '.oac-drawbar' ? drawbar : null),
    },
    draw: {
      selection: () => selection,
      get: (id) => drawings.get(id),
      list: () => [...drawings.values()],
    },
  };

  let openedSeed = null;
  const handle = attachDrawingAlerts(widget, {
    doc,
    getRules: () => [],
    openDialog: async (opts) => {
      openedSeed = opts;
      return null;
    },
  });

  const btn = drawbar.querySelector('[data-drawbar="alert"]');
  assert.ok(btn, 'alert button mounted in .oac-drawbar');
  assert.equal(btn.hidden, true, 'hidden when no drawing is selected');

  // Select supported trend-line
  selection = ['t1'];
  chart.emit('draw:select', { selection });
  assert.equal(btn.hidden, false, 'visible for supported single-selected drawing');
  assert.equal(btn.disabled, false);

  // Click opens drawing alert dialog
  btn.click();
  await Promise.resolve();
  assert.ok(openedSeed, 'clicking alert button opens drawing alert dialog');

  // Select unsupported text drawing: hides alert button
  selection = ['txt1'];
  chart.emit('draw:select', { selection });
  assert.equal(btn.hidden, true, 'hidden for excluded drawing tools like text');

  handle.detach();
});
