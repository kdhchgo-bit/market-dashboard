import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { drawTpoSummaryTable } from '../src/tpo-table.js';
import { createTpoController } from '../src/tpo.js';
import { bindTpoSettingsButton } from '../src/tpo-settings.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function makeMockCtx() {
  const ops = [];
  const state = {
    font: '11px sans-serif',
    fillStyle: '#fff',
    strokeStyle: '#fff',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
  };
  return {
    ops,
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    save() { ops.push({ op: 'save' }); },
    restore() { ops.push({ op: 'restore' }); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    rect(x, y, w, h) { ops.push({ op: 'rect', x, y, w, h }); },
    clip() { ops.push({ op: 'clip' }); },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', x, y, w, h, fillStyle: state.fillStyle }); },
    strokeRect(x, y, w, h) { ops.push({ op: 'strokeRect', x, y, w, h }); },
    fillText(text, x, y) { ops.push({ op: 'fillText', text: String(text), x, y, fillStyle: state.fillStyle }); },
    setLineDash() {},
    measureText(text) { return { width: String(text).length * 6 }; },
  };
}

test('V08-1: 5m TPO in-progress session occluded by right label column stays visible inside data area', () => {
  const ctx = makeMockCtx();
  const baseTs = Date.UTC(2026, 4, 10, 0, 0, 0) / 1000;
  const completedSession = {
    startTime: baseTs,
    endTime: baseTs + 86400,
    lastBarTime: baseTs + 86400,
    hlRange: 500,
    vaRange: 300,
    ibRange: 200,
    poc: 100500,
    vah: 100700,
    val: 100400,
    totalTpos: 48,
    tpoAbovePoc: 22,
    tpoBelowPoc: 24,
    rotationFactor: 2,
    volume: 1200,
  };
  const inProgressSession = {
    startTime: baseTs + 86400,
    endTime: baseTs + 172800,
    lastBarTime: baseTs + 86400 + 3600, // strictly < endTime => developing session
    hlRange: 180,
    vaRange: 120,
    ibRange: 110,
    poc: 100820,
    vah: 100890,
    val: 100770,
    totalTpos: 12,
    tpoAbovePoc: 5,
    tpoBelowPoc: 6,
    rotationFactor: 1,
    volume: 420,
  };

  const width = 1000;
  const height = 600;
  // Session 2 starts inside the right label column (dataRight = 1000 - 96 = 904)
  const sessionBoxes = [
    { startX: 100, endX: 700 },
    { startX: 912, endX: 990 },
  ];

  const res = drawTpoSummaryTable(ctx, {
    sessions: [completedSession, inProgressSession],
    width,
    height,
    sessionBoxes,
    options: {
      labelSide: 'right',
      rowOrder: ['hlRange', 'vaRange', 'poc', 'totalTpos'],
      compact: true,
    },
  });

  assert.equal(res.visibleColumns, 2, 'in-progress rightmost session must not be hidden behind label column');

  // Verify no value text bleeds into the right label column (x >= dataRight = 904)
  const dataRight = width - 96;
  const pocTexts = ctx.ops.filter((o) => o.op === 'fillText' && (o.text.includes('100.8K') || o.text.includes('100,820') || o.text === '120'));
  assert.ok(pocTexts.length >= 1, 'in-progress session POC value should be drawn');
  for (const t of pocTexts) {
    assert.ok(t.x <= dataRight, `value text x=${t.x} must stay left of dataRight=${dataRight}`);
  }
});

test('V08-2: TPO + Footprint mode switches auto TPO to translucent blocks without competing letters', () => {
  const baseTs = Date.UTC(2026, 4, 10, 0, 0, 0) / 1000;
  const bars = [];
  for (let i = 0; i < 16; i += 1) {
    bars.push({
      time: baseTs + i * 1800,
      open: 100000 + i * 10,
      high: 100060 + i * 10,
      low: 99980 + i * 10,
      close: 100030 + i * 10,
      volume: 100 + i,
    });
  }

  const ctrl = createTpoController({
    enabled: true,
    displayMode: 'auto',
    showSummaryTable: true,
    footprintActive: true,
    footprintBottomOffset: 68,
  });
  ctrl.compute(bars);

  const primitive = ctrl.getPrimitive();
  const ctx = makeMockCtx();
  const rc = {
    plotWidth: 1200,
    plotHeight: 640,
    timeToX: (t) => 100 + ((t - baseTs) / 1800) * 40,
    priceToY: (p) => 400 - (p - 99900) * 0.8,
  };

  primitive.draw(ctx, rc);

  // In footprintActive + auto mode, TPO letters (A, B, C...) should NOT be drawn over footprint numbers
  const singleLetters = ctx.ops.filter((o) => o.op === 'fillText' && /^[A-Za-z]$/.test(o.text));
  assert.equal(singleLetters.length, 0, 'TPO letters must not compete with Footprint numbers in auto mode');

  // Translucent blocks should still be drawn
  const blockRects = ctx.ops.filter((o) => o.op === 'fillRect' && o.w > 0 && o.h > 0);
  assert.ok(blockRects.length > 0, 'TPO profile blocks should still render');
});

test('V08-3: Heatmap + TPO stacks TPO table above Heatmap subpanel and 1280x720 all-3 stays usable', () => {
  let lastMarginBottom = 0.1;
  let invalidateCount = 0;

  const scale = {
    options: { marginBottom: 0.1 },
    setOptions(patch) {
      if (patch && Number.isFinite(patch.marginBottom)) {
        lastMarginBottom = patch.marginBottom;
        scale.options.marginBottom = patch.marginBottom;
      }
    },
  };

  const widget = {
    isDestroyed: false,
    container: { clientHeight: 648 },
    exchange: () => 'binance',
    symbol: () => 'BTCUSDT',
    interval: () => '5m',
    series: {
      priceScale: () => scale,
      getData: () => [],
      setStyle: () => {},
      style: () => ({}),
    },
    chart: {
      _paneLayout: () => ({ panes: [{ height: 648 }] }),
      primaryPaneIndex: () => 0,
      addPrimitive: () => {},
      removePrimitive: () => {},
      invalidate: () => { invalidateCount += 1; },
      timeScale: () => ({ getVisibleRange: () => null }),
    },
  };

  const cell = { id: 'c1', widget };
  const grid = {
    isDestroyed: false,
    cells: () => [cell],
    active: () => cell,
    layout: () => '1x1',
    onLayoutChange: () => () => {},
    onActiveChange: () => () => {},
    destroy: () => {},
  };

  const workspace = createChartWorkspace({
    container: null,
    createGrid: () => grid,
    createFeed: () => ({ select: () => {}, destroy: () => {}, onStatus: () => () => {} }),
    createHeatmapController: () => ({
      getPrimitive: () => ({}),
      setSettings: (s) => s,
      getSettings: () => ({ showSubpanel: true, showVolume: true, showCvd: true }),
      getSubpanelHeight: () => 76,
      destroy: () => {},
    }),
  });

  // 1) Turn on Heatmap + TPO (without Footprint): TPO table must sit above 76px Heatmap subpanel
  workspace.toggleHeatmapOverlay(true);
  workspace.toggleTpo(true);

  const tpoTableH = 98; // compact TPO summary table minimum height
  const plotH = 648 - 26; // 622
  const expectedMinMarginHmTpo = (76 + tpoTableH + 20) / plotH;
  assert.ok(
    lastMarginBottom >= expectedMinMarginHmTpo - 0.02,
    `Heatmap+TPO marginBottom (${lastMarginBottom.toFixed(3)}) must reserve subpanel + TPO table (>= ${expectedMinMarginHmTpo.toFixed(3)})`,
  );
  assert.ok(invalidateCount > 0, 'chart.invalidate() must be called when bottom margin changes');

  // 2) Turn on Footprint as well (all 3 active at 1280x720): must leave usable chart area (< 0.65)
  workspace.setFootprintOptions({ summaryRows: ['volume', 'delta', 'cumDelta', 'poc'] });
  workspace.toggleFootprint(true);

  assert.ok(
    lastMarginBottom > 0.2 && lastMarginBottom <= 0.65,
    `All-3 active marginBottom (${lastMarginBottom.toFixed(3)}) must reserve tables while keeping chart usable`,
  );
  const usablePlotPx = plotH * (1 - lastMarginBottom);
  assert.ok(usablePlotPx >= 300, `Usable chart height at 1280x720 should be >= 300px, got ${usablePlotPx.toFixed(1)}px`);

  workspace.destroy?.();
});

test('V08-4: #tpo-options sits next to #tpo in CSS and panel anchors near #tpo-options on open', () => {
  const tvCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'tv-theme.css'), 'utf8');
  // Preserve T15-3 rule verbatim while overriding #tpo-options to order: 0 right next to #tpo
  assert.ok(
    tvCss.includes('.desk-bar > #tpo-options {\n  order: 0;\n}'),
    'tv-theme.css must override #tpo-options to order: 0 next to #tpo',
  );

  // Verify bindTpoSettingsButton anchors .tpo-settings near button bounding rect
  const classes = new Set();
  const attrs = new Map();
  const panelStyle = {};
  const panel = {
    offsetWidth: 420,
    style: panelStyle,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, v),
    addEventListener: () => {},
    querySelector: () => null,
  };
  let visible = false;
  const controller = {
    element: panel,
    show: () => { visible = true; },
    hide: () => { visible = false; },
    isVisible: () => visible,
    closePopover: () => {},
  };
  const listeners = new Map();
  const button = {
    hidden: false,
    getBoundingClientRect: () => ({ left: 520, top: 8, right: 572, bottom: 36, width: 52, height: 28 }),
    setAttribute: (k, v) => attrs.set(`btn:${k}`, v),
    addEventListener: (ev, fn) => listeners.set(ev, fn),
  };

  const binding = bindTpoSettingsButton(button, controller);
  binding.sync(true);
  listeners.get('click')();

  assert.equal(binding.isOpen(), true);
  assert.equal(classes.has('tpo-settings--anchored'), true, 'panel should get anchored class');
  assert.equal(panelStyle.top, '42px', 'panel top should be anchored directly below #tpo-options (36 + 6)');
  assert.equal(panelStyle.left, '520px', 'panel left should align with #tpo-options');
});
