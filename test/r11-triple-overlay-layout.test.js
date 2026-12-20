import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TRIPLE_TABLES_PREF_KEY,
  computeTripleOverlayBottomLayout,
  loadTripleOverlayTablesPref,
  saveTripleOverlayTablesPref,
  pickCompactRows,
} from '../src/triple-overlay-layout.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
}

function createMockElement(tagName, doc, initialHeight = 648) {
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const classes = new Set();
  const style = {};
  const dataset = {};
  let _hidden = false;
  let _textContent = '';

  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    style,
    dataset,
    children,
    clientWidth: 960,
    clientHeight: initialHeight,
    get hidden() { return _hidden; },
    set hidden(v) { _hidden = Boolean(v); },
    get textContent() { return _textContent; },
    set textContent(v) { _textContent = String(v ?? ''); },
    className: '',
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (n) => classes.has(n) || el.className.split(/\s+/).includes(n),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'hidden') _hidden = true;
    },
    getAttribute(k) {
      if (k === 'hidden') return _hidden ? '' : null;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') _hidden = false;
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = listeners.get(ev.type) ?? [];
      for (const fn of [...list]) fn(ev);
    },
    click() {
      el.dispatchEvent({ type: 'click', stopPropagation() {} });
    },
    querySelector(sel) {
      for (const child of children) {
        if (sel === '[data-triple-tables-toggle]' && child.getAttribute('data-triple-tables-toggle') !== null) {
          return child;
        }
        if (sel === '.cell-quality-badge' && child.className.includes('cell-quality-badge')) {
          return child;
        }
        if (sel === '.oac-chart' && child.className.includes('oac-chart')) {
          return child;
        }
        const nested = child.querySelector?.(sel);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getBoundingClientRect: () => ({ width: el.clientWidth, height: el.clientHeight, top: 0, left: 0, bottom: el.clientHeight, right: el.clientWidth }),
  };
  return el;
}

function createWorkspaceHarness({ cellHeight = 648, storage = createMemoryStorage() } = {}) {
  const resizeCallbacks = [];
  const doc = {
    body: null,
    head: null,
    documentElement: null,
    defaultView: null,
    createElement(tag) {
      return createMockElement(tag, doc, cellHeight);
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  doc.body = createMockElement('body', doc, cellHeight);
  doc.head = createMockElement('head', doc, 0);
  doc.documentElement = createMockElement('html', doc, cellHeight);

  const PrevResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb) {
      this._cb = cb;
      resizeCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  const scale = {
    options: { marginBottom: 0.1, minMove: 0.1 },
    setOptions(patch) {
      if (patch && Number.isFinite(patch.marginBottom)) {
        scale.options.marginBottom = patch.marginBottom;
      }
      if (patch && Number.isFinite(patch.minMove)) {
        scale.options.minMove = patch.minMove;
      }
    },
  };

  const container = createMockElement('div', doc, cellHeight);
  const cellEl = createMockElement('div', doc, cellHeight);
  const oacChartEl = createMockElement('div', doc, cellHeight);
  oacChartEl.className = 'oac-chart';
  cellEl.appendChild(oacChartEl);
  container.appendChild(cellEl);

  const primitives = [];
  const tpoOptionsLog = [];
  let currentHeight = cellHeight;

  const widget = {
    isDestroyed: false,
    container: {
      get clientHeight() { return currentHeight; },
      clientWidth: 960,
    },
    exchange: () => 'crypto',
    symbol: () => 'BTCUSDT',
    interval: () => '5m',
    series: {
      priceScale: () => scale,
      getData: () => [],
      setStyle: () => {},
      style: () => ({}),
    },
    chart: {
      _container: oacChartEl,
      _paneLayout: () => ({ panes: [{ height: currentHeight }] }),
      primaryPaneIndex: () => 0,
      addPrimitive: (p) => primitives.push(p),
      removePrimitive: (p) => {
        const idx = primitives.indexOf(p);
        if (idx >= 0) primitives.splice(idx, 1);
      },
      invalidate: (cb) => { cb?.({ invalidateGlobal() {} }); },
      timeScale: () => ({ getVisibleRange: () => null, barSpacing: 12 }),
      on: () => () => {},
    },
    on: () => () => {},
  };

  const cell = { id: 'c1', element: cellEl, widget };
  const grid = {
    isDestroyed: false,
    cells: () => [cell],
    active: () => cell,
    layout: () => '1x1',
    getWorkspace: () => ({ preset: '1x1', cells: [{ id: 'c1', symbol: 'BTCUSDT', exchange: 'crypto', interval: '5m' }] }),
    applyWorkspace: () => ({ applied: true }),
    restored: () => ({ applied: false }),
    on: () => () => {},
    onLayoutChange: () => () => {},
    onActiveChange: () => () => {},
    destroy: () => { grid.isDestroyed = true; },
  };

  const workspace = createChartWorkspace({
    container,
    storage,
    createGrid: () => grid,
    createFeed: () => ({ select: () => {}, destroy: () => {}, onStatus: () => () => {}, stop: () => {} }),
    createHeatmapController: () => ({
      getPrimitive: () => ({}),
      setSettings: (s) => s,
      getSettings: () => ({ showSubpanel: true, showVolume: true, showCvd: true }),
      getSubpanelHeight: () => 0,
      setFootprintActive: () => {},
      destroy: () => {},
    }),
  });

  // Track latest tpoOptions applied on cell if tpoController gets created
  const origSetTpoOptions = workspace.setTpoOptions;

  return {
    workspace,
    storage,
    scale,
    oacChartEl,
    primitives,
    tpoOptionsLog,
    setCellHeight(nextH) {
      currentHeight = nextH;
      cellEl.clientHeight = nextH;
      oacChartEl.clientHeight = nextH;
      container.clientHeight = nextH;
    },
    triggerResize() {
      for (const cb of resizeCallbacks) cb();
    },
    cleanup() {
      workspace.destroy();
      globalThis.ResizeObserver = PrevResizeObserver;
    },
    origSetTpoOptions,
  };
}

test('R11-B5-1: computeTripleOverlayBottomLayout keeps wide windows untouched and keeps >= 45% chart height when tight', () => {
  const fpRows = ['volume', 'askVolume', 'bidVolume', 'delta', 'deltaPct', 'cvd'];
  const tpoRows = ['vaRange', 'vah', 'val', 'poc', 'tpoAbovePoc', 'tpoBelowPoc', 'rotationFactor'];

  // 1) Wide/tall enough (plotHeight = 622): untouched full layout (100 + 127 = 227px)
  const wide = computeTripleOverlayBottomLayout({
    activeFootprint: true,
    activeTpo: true,
    activeHeatmap: true,
    plotHeight: 622,
    rawFpPx: 100,
    rawFpRows: fpRows,
    rawTpoShowTable: true,
    rawTpoPx: 127,
    rawTpoRows: tpoRows,
    pref: 'auto',
  });
  assert.equal(wide.mode, 'full');
  assert.equal(wide.constrained, false);
  assert.equal(wide.fpPx, 100);
  assert.equal(wide.tpoPx, 127);
  assert.equal(wide.tablesHeightPx, 227);
  assert.ok(wide.chartHeightRatio >= 0.63);
  assert.ok(wide.usableChartRatio >= 0.45);

  // 2) Constrained medium viewport (plotHeight = 360; raw 227px would leave only 36.9% uncovered!)
  const medium = computeTripleOverlayBottomLayout({
    activeFootprint: true,
    activeTpo: true,
    activeHeatmap: true,
    plotHeight: 360,
    rawFpPx: 100,
    rawFpRows: fpRows,
    rawTpoShowTable: true,
    rawTpoPx: 127,
    rawTpoRows: tpoRows,
    pref: 'auto',
  });
  assert.equal(medium.mode, 'compact');
  assert.equal(medium.constrained, true);
  assert.ok(medium.tablesHeightPx < 227, `compact tables (${medium.tablesHeightPx}) must shrink below 227`);
  assert.ok(medium.chartHeightRatio >= 0.45, `chart ratio ${medium.chartHeightRatio} must be >= 0.45`);
  assert.ok(medium.usableChartRatio >= 0.45, `usable chart ratio ${medium.usableChartRatio} must be >= 0.45`);

  // 3) Very tight 2x2 cell (plotHeight = 190): auto-collapses to 0px so chart keeps 100% height
  const tight = computeTripleOverlayBottomLayout({
    activeFootprint: true,
    activeTpo: true,
    activeHeatmap: true,
    plotHeight: 190,
    rawFpPx: 100,
    rawFpRows: fpRows,
    rawTpoShowTable: true,
    rawTpoPx: 127,
    rawTpoRows: tpoRows,
    pref: 'auto',
  });
  assert.equal(tight.mode, 'collapsed');
  assert.equal(tight.autoCollapsed, true);
  assert.equal(tight.tablesHeightPx, 0);
  assert.equal(tight.chartHeightRatio, 1);

  // 4) Explicitly expanded on tight 2x2 cell (plotHeight = 200): uses 2-row compact while STILL keeping >= 45%
  const tightExpanded = computeTripleOverlayBottomLayout({
    activeFootprint: true,
    activeTpo: true,
    activeHeatmap: true,
    plotHeight: 200,
    rawFpPx: 100,
    rawFpRows: fpRows,
    rawTpoShowTable: true,
    rawTpoPx: 127,
    rawTpoRows: tpoRows,
    pref: 'expanded',
  });
  assert.equal(tightExpanded.mode, 'compact');
  assert.equal(tightExpanded.fpTableRows.length, 2);
  assert.equal(tightExpanded.tpoTableRows.length, 2);
  assert.ok(tightExpanded.usableChartRatio >= 0.45, `usable ratio ${tightExpanded.usableChartRatio} >= 0.45`);

  // 5) Only 2 overlays active (Footprint + TPO, no Heatmap): untouched
  const twoOnly = computeTripleOverlayBottomLayout({
    activeFootprint: true,
    activeTpo: true,
    activeHeatmap: false,
    plotHeight: 360,
    rawFpPx: 100,
    rawFpRows: fpRows,
    rawTpoShowTable: true,
    rawTpoPx: 127,
    rawTpoRows: tpoRows,
    pref: 'auto',
  });
  assert.equal(twoOnly.allThreeActive, false);
  assert.equal(twoOnly.mode, 'full');
  assert.equal(twoOnly.tablesHeightPx, 227);
});

test('R11-B5-2: persistence helpers and pickCompactRows preserve user row order and store state', () => {
  const storage = createMemoryStorage();
  assert.equal(loadTripleOverlayTablesPref(storage), 'auto');

  saveTripleOverlayTablesPref('collapsed', storage);
  assert.equal(storage.getItem(TRIPLE_TABLES_PREF_KEY), 'collapsed');
  assert.equal(loadTripleOverlayTablesPref(storage), 'collapsed');

  saveTripleOverlayTablesPref('expanded', storage);
  assert.equal(loadTripleOverlayTablesPref(storage), 'expanded');

  const picked = pickCompactRows(
    ['askVolume', 'volume', 'bidVolume', 'delta', 'cvd'],
    ['volume', 'delta', 'cvd'],
    3,
  );
  assert.deepEqual(picked, ['volume', 'delta', 'cvd']);
});

test('R11-B5-3: chart-workspace auto-shrinks/collapses on tight cells, toggles cleanly, and persists state', async () => {
  const storage = createMemoryStorage();
  const h = createWorkspaceHarness({ cellHeight: 380, storage });
  try {
    await h.workspace.ready;

    // Only 2 overlays -> toggle stays hidden
    h.workspace.toggleFootprint(true);
    h.workspace.toggleTpo(true);
    const toggleBtn = h.oacChartEl.querySelector('[data-triple-tables-toggle]');
    assert.ok(toggleBtn, 'toggle button should be mounted in chart host');
    assert.equal(toggleBtn.hidden, true, 'toggle button hidden until all 3 overlays are active');

    // Enable 3rd overlay (Heatmap) on tight 380px cell (plotHeight = 354)
    h.workspace.toggleHeatmapOverlay(true);
    const layoutTight = h.workspace.getTripleOverlayLayout();
    assert.equal(layoutTight.allThreeActive, true);
    assert.equal(layoutTight.mode, 'compact');
    assert.ok(layoutTight.tablesHeightPx < 227, `tables shrunk from 227px to ${layoutTight.tablesHeightPx}px`);
    assert.ok(layoutTight.chartHeightRatio >= 0.45, `chart ratio ${layoutTight.chartHeightRatio} >= 0.45`);
    assert.ok(1 - h.scale.options.marginBottom >= 0.45, `scale usable ratio ${1 - h.scale.options.marginBottom} >= 0.45`);
    assert.equal(toggleBtn.hidden, false);
    assert.equal(toggleBtn.textContent, '요약표 접기');
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');

    // Click toggle -> collapses both tables and persists 'collapsed'
    toggleBtn.click();
    const layoutCollapsed = h.workspace.getTripleOverlayLayout();
    assert.equal(layoutCollapsed.mode, 'collapsed');
    assert.equal(layoutCollapsed.tablesHeightPx, 0);
    assert.equal(h.scale.options.marginBottom, 0.1);
    assert.equal(toggleBtn.textContent, '요약표 펼치기');
    assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(storage.getItem(TRIPLE_TABLES_PREF_KEY), 'collapsed');

    // Verify Footprint primitive got empty tableRows and TPO primitive got showSummaryTable: false
    const fpPrim = h.primitives.find((p) => typeof p?.setBars === 'function');
    const tpoPrim = h.primitives.find((p) => typeof p?.getTableHeight === 'function');
    assert.ok(fpPrim && tpoPrim);
    assert.deepEqual(fpPrim.options().tableRows, []);
    assert.equal(tpoPrim.getTableHeight(), 0);

    // Click toggle again -> expands back to compact (still >= 45% chart height) and persists 'expanded'
    toggleBtn.click();
    const layoutReexpanded = h.workspace.getTripleOverlayLayout();
    assert.equal(layoutReexpanded.mode, 'compact');
    assert.ok(layoutReexpanded.tablesHeightPx > 0);
    assert.ok(layoutReexpanded.usableChartRatio >= 0.45);
    assert.equal(storage.getItem(TRIPLE_TABLES_PREF_KEY), 'expanded');
    assert.ok(fpPrim.options().tableRows.length > 0);
    assert.ok(tpoPrim.getTableHeight() > 0);

    // Collapse again and verify persistence across workspace recreation
    toggleBtn.click();
    assert.equal(storage.getItem(TRIPLE_TABLES_PREF_KEY), 'collapsed');
  } finally {
    h.cleanup();
  }

  // Recreate workspace with same persisted storage on a wide window: remembers 'collapsed'
  const h2 = createWorkspaceHarness({ cellHeight: 648, storage });
  try {
    await h2.workspace.ready;
    h2.workspace.toggleFootprint(true);
    h2.workspace.toggleTpo(true);
    h2.workspace.toggleHeatmapOverlay(true);
    const restored = h2.workspace.getTripleOverlayLayout();
    assert.equal(restored.preference, 'collapsed');
    assert.equal(restored.mode, 'collapsed');
    assert.equal(restored.tablesHeightPx, 0);

    // Expanding on wide window restores full untouched layout
    const btn2 = h2.oacChartEl.querySelector('[data-triple-tables-toggle]');
    btn2.click();
    const expandedWide = h2.workspace.getTripleOverlayLayout();
    assert.equal(expandedWide.mode, 'full');
    assert.equal(expandedWide.fpPx, 100);
    assert.equal(expandedWide.tpoPx, 127);
  } finally {
    h2.cleanup();
  }
});

test('R11-B5-4: ResizeObserver adapts between wide untouched layout, compact, and auto-collapsed', async () => {
  const h = createWorkspaceHarness({ cellHeight: 648 });
  try {
    await h.workspace.ready;
    h.workspace.toggleFootprint(true);
    h.workspace.toggleTpo(true);
    h.workspace.toggleHeatmapOverlay(true);

    // Wide: untouched
    assert.equal(h.workspace.getTripleOverlayLayout().mode, 'full');
    assert.equal(h.workspace.getTripleOverlayLayout().tablesHeightPx, 227);

    // Shrink to 380px -> compact
    h.setCellHeight(380);
    h.triggerResize();
    const mid = h.workspace.getTripleOverlayLayout();
    assert.equal(mid.mode, 'compact');
    assert.ok(mid.usableChartRatio >= 0.45);

    // Shrink to 210px (plotHeight = 184) -> auto-collapsed
    h.setCellHeight(210);
    h.triggerResize();
    const tiny = h.workspace.getTripleOverlayLayout();
    assert.equal(tiny.mode, 'collapsed');
    assert.equal(tiny.autoCollapsed, true);
    assert.equal(tiny.tablesHeightPx, 0);

    // Resize back to wide 648px -> restores full untouched layout
    h.setCellHeight(648);
    h.triggerResize();
    const wideAgain = h.workspace.getTripleOverlayLayout();
    assert.equal(wideAgain.mode, 'full');
    assert.equal(wideAgain.tablesHeightPx, 227);
  } finally {
    h.cleanup();
  }
});

test('R11-B5-5: CSS/JS files use LF line endings and support dark & light themes via CSS variables', () => {
  for (const rel of ['src/triple-overlay-layout.js', 'src/chart-workspace.js', 'src/split-chart.css', 'src/tv-theme.css']) {
    const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }
  const splitCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'split-chart.css'), 'utf8');
  const tvCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'tv-theme.css'), 'utf8');
  assert.match(splitCss, /\.triple-tables-toggle\s*\{/);
  assert.match(splitCss, /var\(--border\)/);
  assert.match(tvCss, /:root\[data-tv-theme="light"\]\s+\.triple-tables-toggle/);
});
