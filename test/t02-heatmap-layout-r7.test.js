import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountHeatmapControls } from '../src/heatmap-controls.js';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';
import { computeCvdSeries, drawVolumeCvdSubpanel } from '../src/heatmap-subpanel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockElement(tagName = 'div', doc = null) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children: [],
    style: {},
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    textContent: '',
    get className() { return Array.from(classes).join(' '); },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add(...names) { for (const n of names) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      contains(name) { return classes.has(name); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  return el;
}

function createMockDoc() {
  const doc = {
    head: null,
    body: null,
    _queryMap: new Map(),
    createElement(tag) {
      return createMockElement(tag, doc);
    },
    querySelector(sel) {
      return doc._queryMap.get(sel) ?? null;
    },
  };
  doc.head = createMockElement('head', doc);
  doc.body = createMockElement('body', doc);
  return doc;
}

function makeSubpanelCtx() {
  const rects = [];
  const lines = [];
  const texts = [];
  const arcs = [];
  let cur = null;
  return {
    rects,
    lines,
    texts,
    arcs,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() { cur = null; },
    rect() {},
    clip() {},
    moveTo(x, y) { cur = { x, y }; },
    lineTo(x, y) {
      if (cur) lines.push({ x1: cur.x, y1: cur.y, x2: x, y2: y });
      cur = { x, y };
    },
    stroke() {},
    fill() {},
    arc(cx, cy, r, s, e) { arcs.push({ cx, cy, r, s, e }); },
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(text, x, y) { texts.push({ text: String(text), x, y }); },
  };
}

function makeMainCanvasCtx(width = 1200, height = 600) {
  const rects = [];
  const texts = [];
  const images = [];
  return {
    width,
    height,
    rects,
    texts,
    images,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    scale() {},
    beginPath() {},
    rect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc() {},
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(text, x, y) { texts.push({ text: String(text), x, y }); },
    drawImage(surface, dx, dy, dw, dh) { images.push({ surface, dx, dy, dw, dh }); },
  };
}

/**
 * OpenAlgo-Charts TimeScale stub with a numeric getter `rightOffset` (not a function!)
 * matching node_modules/openalgo-charts/dist/index.d.ts.
 */
function makeOpenAlgoTimeScale({ bars, barSpacing = 8, rightOffset = 4, plotWidth = 1200 }) {
  let _bars = bars;
  let _barSpacing = barSpacing;
  let _rightOffset = rightOffset;
  let _setCount = 0;

  return {
    get barSpacing() { return _barSpacing; },
    setBarSpacing(v) { _barSpacing = v; },
    get rightOffset() { return _rightOffset; },
    setRightOffset(v) {
      _rightOffset = v;
      _setCount++;
    },
    get setCount() { return _setCount; },
    resetForIntervalSwitch(nextBars, fitRightOffset = 4) {
      _bars = nextBars;
      _rightOffset = fitRightOffset;
    },
    indexToX(index) {
      const rightEdgeIndex = (_bars.length - 1) + _rightOffset;
      return plotWidth - (rightEdgeIndex - index) * _barSpacing;
    },
    visibleRange() {
      const rightEdgeIndex = (_bars.length - 1) + _rightOffset;
      return { from: rightEdgeIndex - plotWidth / _barSpacing, to: rightEdgeIndex };
    },
  };
}

test('T02-P1: heatmap-controls CSS and mount toggle keep bar inside .oac-grid__cell without clipping', () => {
  const cssText = fs.readFileSync(path.join(repoRoot, 'src/heatmap-controls.css'), 'utf8');
  assert.match(cssText, /\.oac-grid__cell\.has-heatmap-controls[\s\S]*?display:\s*flex;\s*flex-direction:\s*column;/);
  assert.match(cssText, /\.oac-grid__cell\.has-heatmap-controls\s*>\s*\.oac-widget[\s\S]*?flex:\s*1 1 0%;\s*min-height:\s*0;\s*height:\s*auto;/);
  assert.match(cssText, /\.oac-grid__cell\s*>\s*\.heatmap-controls[\s\S]*?flex:\s*0 0 auto;/);

  const doc = createMockDoc();
  const cell = createMockElement('div', doc);
  cell.className = 'oac-grid__cell';

  const handle = mountHeatmapControls(cell, {
    initialSettings: { gain: 1.0, gamma: 0.85, showBubbles: true, showLadder: true },
  });
  assert.equal(cell.classList.contains('has-heatmap-controls'), true, 'mounting adds flex-layout class to cell');
  assert.equal(cell.children.includes(handle.element), true, 'controls mounted in cell');

  handle.hide();
  assert.equal(cell.classList.contains('has-heatmap-controls'), false, 'hide removes flex-layout class');

  handle.show();
  assert.equal(cell.classList.contains('has-heatmap-controls'), true, 'show restores flex-layout class');

  handle.destroy();
  assert.equal(cell.classList.contains('has-heatmap-controls'), false, 'destroy cleans up flex-layout class');
  assert.equal(cell.children.includes(handle.element), false, 'destroy removes element');
});

test('T02-P1: LiquidityHeatmapPrimitive.attached() resolves active openalgo cell [data-active="true"]', () => {
  const prevDoc = globalThis.document;
  try {
    const doc = createMockDoc();
    const activeCell = createMockElement('div', doc);
    activeCell.className = 'oac-grid__cell';
    activeCell.setAttribute('data-active', 'true');
    doc._queryMap.set('.oac-grid__cell[data-active="true"]', activeCell);
    globalThis.document = doc;

    const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 10 });
    prim.attached({ requestUpdate() {} });
    assert.equal(activeCell.classList.contains('has-heatmap-controls'), true);
    assert.ok(activeCell.children.some((c) => c.className.includes('heatmap-controls')));

    prim.detached();
    assert.equal(activeCell.classList.contains('has-heatmap-controls'), false);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('T02-P3: numeric getter timeScale.rightOffset re-reserves margin after 5m -> 1m interval switch so latest candle is not under COB/SVP', () => {
  const ctrl = createLiquidityHeatmapController({ colMs: 250, bucket: 10 });
  let updateCalls = 0;
  ctrl.primitive.attached({ requestUpdate() { updateCalls++; } });

  const nowSec = 1796340000;
  const bars5m = Array.from({ length: 60 }, (_, i) => ({
    time: nowSec - (59 - i) * 300,
    open: 92000,
    high: 92200,
    low: 91800,
    close: 92100,
  }));
  const bars1m = Array.from({ length: 60 }, (_, i) => ({
    time: nowSec - (59 - i) * 60,
    open: 92050,
    high: 92150,
    low: 91950,
    close: 92100,
  }));

  ctrl.setSettings({ showSvp: true });
  ctrl.setHistory([], 10, {
    snapshot: {
      bids: [[92000, 120], [91950, 200]],
      asks: [[92150, 140], [92200, 220]],
      lastPrice: 92100,
    },
    bubbles: [
      { t: (nowSec - 120) * 1000, price: 92050, vol: 12, side: 'buy' },
      { t: nowSec * 1000, price: 92100, vol: 18, side: 'buy' },
    ],
  });

  const plotWidth = 1200;
  const plotHeight = 600;
  const ts = makeOpenAlgoTimeScale({ bars: bars5m, barSpacing: 8, rightOffset: 4, plotWidth });
  let currentBars = bars5m;

  const makeRc = () => ({
    plotWidth,
    plotHeight,
    dpr: 1,
    bars: () => currentBars,
    timeScale: ts,
    priceScale: {
      priceToY: (p) => plotHeight - ((p - 91500) / 1000) * plotHeight,
      yToPrice: (y) => 91500 + ((plotHeight - y) / plotHeight) * 1000,
    },
  });

  // 1. Initial 5m draw reserves space for COB+SVP ladder (~112px)
  ctrl.primitive.draw(makeMainCanvasCtx(plotWidth, plotHeight), makeRc());
  const offset5m = ts.rightOffset;
  assert.ok(offset5m >= 16, `expected 5m rightOffset >= 16, got ${offset5m}`);
  const ladderW = Math.min(112, Math.max(92, Math.round(plotWidth * 0.095)));
  const lastCandleRight5m = ts.indexToX(bars5m.length - 1) + ts.barSpacing / 2;
  assert.ok(
    lastCandleRight5m <= plotWidth - ladderW - 14,
    `5m latest candle right (${lastCandleRight5m}) must stay left of COB/SVP (${plotWidth - ladderW})`,
  );

  // 2. Simulate interval switch 5m -> 1m: openalgo-charts resets rightOffset back to 4
  const updatesBeforeSwitch = updateCalls;
  currentBars = bars1m;
  ts.resetForIntervalSwitch(bars1m, 4);
  assert.equal(ts.rightOffset, 4);

  // 3. Next draw must detect cur=4 < targetOffset and re-apply margin immediately!
  ctrl.primitive.draw(makeMainCanvasCtx(plotWidth, plotHeight), makeRc());
  assert.ok(ts.rightOffset >= 16, `1m rightOffset must be restored after interval switch, got ${ts.rightOffset}`);
  assert.ok(updateCalls > updatesBeforeSwitch, 'must request repaint when rightOffset is restored');
  const lastCandleRight1m = ts.indexToX(bars1m.length - 1) + ts.barSpacing / 2;
  assert.ok(
    lastCandleRight1m <= plotWidth - ladderW - 14,
    `1m latest candle right (${lastCandleRight1m}) must stay left of COB/SVP (${plotWidth - ladderW})`,
  );

  // 4. Subsequent draw with same rightOffset must not loop requestUpdate
  const updatesAfterRestore = updateCalls;
  ctrl.primitive.draw(makeMainCanvasCtx(plotWidth, plotHeight), makeRc());
  assert.equal(updateCalls, updatesAfterRestore, 'stable rightOffset must not trigger extra requestUpdate');

  // 5. Collapsing ladder restores saved original rightOffset (4)
  ctrl.setLadderCollapsed(true);
  ctrl.primitive.draw(makeMainCanvasCtx(plotWidth, plotHeight), makeRc());
  assert.equal(ts.rightOffset, 4, 'collapsing ladder restores original rightOffset');

  ctrl.destroy();
});

test('T02-P5: drawVolumeCvdSubpanel aligns bars and CVD through latest candle without 70px gauge cutoff or stale CVD value', () => {
  const ctx = makeSubpanelCtx();
  // Simulate 07:31..07:36 where 07:34..07:36 sit in the rightmost 70px of effWidth (plotWidth=500, ladder=100 -> effWidth=400)
  const series = computeCvdSeries([
    { t: 1000, buyVol: 20, sellVol: 5 },    // cvd = +15,  x = 260
    { t: 2000, buyVol: 30, sellVol: 5.64 }, // cvd = +39.36, x = 310 (old plotRight cutoff ~330)
    { t: 3000, buyVol: 50, sellVol: 10 },   // cvd = +79.36, x = 355 (previously dropped!)
    { t: 4000, buyVol: 50, sellVol: 10.14 },// cvd = +119.22, x = 390 (previously dropped!)
  ]);
  const xMap = new Map([[1000, 260], [2000, 310], [3000, 355], [4000, 390]]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => xMap.get(t),
    x: 0,
    y: 0,
    width: 500,
    height: 76,
    rightReservedWidth: 100,
    reserveGaugeSpace: true,
    stepLine: true,
    splitLayout: true,
    showBorder: true,
    showAxis: true,
    showLegend: true,
    showGauge: true,
  });

  // All 4 points (including x=355 and x=390) must be drawn!
  assert.equal(res.barsDrawn, 4, 'must draw volume bars all the way to latest candle x=390');
  assert.equal(res.pointsDrawn, 4, 'must draw CVD line all the way to latest candle x=390');

  // CVD line must reach x=390 (not stop at 310)
  const maxLineX = Math.max(...ctx.lines.map((l) => Math.max(l.x1, l.x2)));
  assert.equal(maxLineX, 390, 'CVD line must extend to latest candle x-coordinate');

  // Legend & gauge must reflect latest value 119.22 (not stale 39.36)
  const texts = ctx.texts.map((t) => t.text);
  assert.ok(texts.some((s) => s.includes('119.22')), `expected latest CVD 119.22 in labels, got: ${texts.join(', ')}`);
  assert.ok(!texts.some((s) => s.includes('39.36')), `must not show stale CVD 39.36 when 119.22 is visible`);

  // Gauge itself still stays within effWidth (<= 400)
  assert.ok(ctx.arcs.length >= 2);
  for (const a of ctx.arcs) {
    assert.ok(a.cx + a.r <= 400, `gauge right edge ${a.cx + a.r} must stay <= effWidth 400`);
  }
});

test('T02-P5: zoomed-in viewport spanning between two CVD points draws continuous line instead of empty dark band', () => {
  const ctx = makeSubpanelCtx();
  const series = computeCvdSeries([
    { t: 1000, buyVol: 40, sellVol: 10 }, // cvd = 30, px = -40 (left of viewport)
    { t: 2000, buyVol: 60, sellVol: 10 }, // cvd = 80, px = 540 (right of effWidth=400)
  ]);
  const xMap = new Map([[1000, -40], [2000, 540]]);

  const res = drawVolumeCvdSubpanel(ctx, series, {
    timeToX: (t) => xMap.get(t),
    x: 0,
    y: 0,
    width: 500,
    height: 70,
    rightReservedWidth: 100,
    stepLine: true,
    showLegend: true,
    showGauge: true,
  });

  assert.ok(res.pointsDrawn >= 2, 'must draw spanning CVD line across zoomed-in viewport');
  assert.ok(ctx.lines.length >= 1, 'must emit line segments across viewport');
});
