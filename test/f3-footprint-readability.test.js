import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING,
  FOOTPRINT_DEFAULT_RIGHT_OFFSET,
  TradingViewFootprint,
  applyFootprintVerticalFit,
  computeFootprintVerticalRange,
  createFootprintRowBar,
  hideBaseSeriesForFootprint,
  restoreBaseSeriesForFootprint,
  restoreFootprintViewport,
  saveFootprintViewport,
} from '../src/footprint-view.js';
import { createFootprintSettingsController } from '../src/footprint-settings.js';

function createMockCanvasCtx(charWidthPx = 6.5) {
  const texts = [];
  const fills = [];
  return {
    texts,
    fills,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '11px ui-monospace, SFMono-Regular, Menlo, monospace',
    textAlign: 'left',
    textBaseline: 'middle',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    roundRect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeRect() {},
    fillRect() {},
    fill() { fills.push(this.fillStyle); },
    setLineDash() {},
    measureText(t) {
      const m = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 11;
      const scale = px / 11;
      return { width: String(t).length * charWidthPx * scale };
    },
    fillText(t, x, y, maxWidth) {
      texts.push({
        text: String(t),
        x,
        y,
        maxWidth,
        font: this.font,
        fillStyle: this.fillStyle,
      });
    },
  };
}

function createFakeDomWithWindow() {
  class FakeEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.hidden = false;
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.title = '';
      this.focused = false;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      const idx = this.children.indexOf(ref);
      child.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!this.listeners.has(key)) this.listeners.set(key, []);
      this.listeners.get(key).push(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const list = this.listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type, event, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      for (const fn of [...(this.listeners.get(key) ?? [])]) {
        fn(event);
      }
    }
    focus() {
      this.focused = true;
    }
    querySelector(sel) {
      const match = (el) => {
        if (sel.startsWith('.')) return el.className.split(/\s+/).includes(sel.slice(1));
        if (sel.startsWith('[')) {
          const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = el.getAttribute(m[1]);
          return m[2] !== undefined ? val === m[2] : val !== null;
        }
        return el.tagName.toLowerCase() === sel.toLowerCase();
      };
      for (const c of this.children) {
        if (match(c)) return c;
        const nested = c.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    }
  }

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!winListeners.has(key)) winListeners.set(key, []);
      winListeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const list = winListeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      for (const fn of [...(winListeners.get(key) ?? [])]) {
        fn(event);
      }
    },
  };

  const doc = new FakeEl('#document', null);
  doc.ownerDocument = doc;
  doc.defaultView = win;
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  doc.documentElement = doc;
  doc.appendChild(doc.head);
  doc.appendChild(doc.body);
  doc.createElement = (tag) => new FakeEl(tag, doc);
  return { doc, win };
}

test('F3-1: TradingViewFootprint renders sell (left) and buy (right) numbers on every row even when half-bar width is narrow', () => {
  const fp = new TradingViewFootprint({
    cellStyle: 'profile',
    displayMode: 'bidask',
    minTextHeight: 10,
    textFade: 4,
    font: 11,
    tableRows: [],
    showDeltaLabels: false,
  });

  // Realistic BTCUSDT 1m cells with 4-char decimals like 84.3, 60.6, 59.1 that previously vanished
  fp.setBars([
    {
      time: 1700000000,
      open: 50800,
      high: 50920,
      low: 50740,
      close: 50880,
      rowSize: 20,
      cells: [
        { price: 50900, bidVol: 84.3, askVol: 61.2 },
        { price: 50880, bidVol: 60.6, askVol: 81.5 },
        { price: 50860, bidVol: 124.5, askVol: 196.2 },
        { price: 50840, bidVol: 59.1, askVol: 49.4 },
        { price: 50820, bidVol: 27.8, askVol: 30.2 },
      ],
    },
  ]);

  // Bar spacing 64px -> column width ~54px -> half-bar width ~26px.
  // At 11px font (charWidth 6.5px), "84.3" is 26px + 4px = 30px > 26px (previously dropped!).
  // With F3 auto font scaling + compact fallback, all 10 cell numbers (5 bid + 5 ask) must render.
  const ctx = createMockCanvasCtx(6.5);
  fp.draw(ctx, {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 500,
    theme: {
      upColor: '#1b8a7a',
      downColor: '#b5495d',
      background: '#11151c',
      axisText: '#9aa4b2',
      text: '#e2e8f0',
      grid: '#1e293b',
    },
    timeScale: {
      barSpacing: 64,
      indexToX: () => 240,
      timeToX: () => 240,
      visibleRange: () => ({ from: 0, to: 5 }),
    },
    priceScale: {
      priceToY: (p) => 420 - ((p - 50740) / 20) * 20,
    },
    dataLayer: { timeToIndex: () => 0 },
  });

  assert.equal(ctx.texts.length, 10, `Expected all 10 sell/buy row numbers to render, got ${ctx.texts.length}: ${JSON.stringify(ctx.texts.map(t => t.text))}`);
  // Verify left (sell) texts are to the left of the bar midpoint and right (buy) texts are to the right
  const midX = (Math.min(...ctx.texts.map((t) => t.x)) + Math.max(...ctx.texts.map((t) => t.x))) / 2;
  const leftCount = ctx.texts.filter((t) => t.x < midX).length;
  const rightCount = ctx.texts.filter((t) => t.x > midX).length;
  assert.equal(leftCount, 5, 'Expected 5 sell numbers on the left side');
  assert.equal(rightCount, 5, 'Expected 5 buy numbers on the right side');
});

test('F3-2: computeFootprintVerticalRange and applyFootprintVerticalFit keep dense rows >= 10px tall while respecting manual autoScale=false', () => {
  const bars = [
    {
      time: 1700000000,
      open: 50000,
      high: 50400,
      low: 49600,
      close: 50100,
      cells: Array.from({ length: 40 }, (_, i) => ({
        price: 49600 + i * 20,
        bidVol: 10 + i,
        askVol: 12 + i,
      })),
    },
  ];

  // With 800 span on 300px height, 20-step row would be 7.5px (< 10px).
  // Vertical fit must tighten range so rowHeightPx >= 10.
  const fit = computeFootprintVerticalRange({
    bars,
    rowStep: 20,
    plotHeightPx: 300,
    minRowHeightPx: 10,
  });
  assert.ok(fit, 'Expected vertical range result');
  assert.equal(fit.tightened, true);
  assert.ok(fit.rowHeightPx >= 9.99, `Expected rowHeightPx >= 10, got ${fit.rowHeightPx}`);

  // When autoScale is true, applyFootprintVerticalFit adjusts priceScale
  let appliedRange = null;
  let appliedOpts = null;
  const priceScale = {
    options: { autoScale: true, marginTop: 0.08 },
    setOptions(p) { appliedOpts = { ...p }; Object.assign(this.options, p); },
    setRange(lo, hi) { appliedRange = { lo, hi }; },
  };
  const widget = { series: { priceScale: () => priceScale } };
  const state = { footprintAdjustedVerticalScale: false };

  const didApply = applyFootprintVerticalFit(widget, state, {
    bars,
    rowStep: 20,
    plotHeightPx: 300,
    minRowHeightPx: 10,
  });
  assert.equal(didApply, true);
  assert.equal(state.footprintAdjustedVerticalScale, true);
  assert.ok(appliedRange && appliedRange.hi > appliedRange.lo);
  assert.equal(appliedOpts.marginTop, 0.04);

  // When user manually disabled autoScale, do not override it
  const manualScale = {
    options: { autoScale: false },
    setOptions() { throw new Error('Should not override manual scale'); },
    setRange() { throw new Error('Should not override manual scale'); },
  };
  const manualState = { footprintAdjustedVerticalScale: false };
  const skipped = applyFootprintVerticalFit(
    { series: { priceScale: () => manualScale } },
    manualState,
    { bars, rowStep: 20, plotHeightPx: 300, minRowHeightPx: 10 },
  );
  assert.equal(skipped, false);
});

test('F3-3: saveFootprintViewport and restoreFootprintViewport restore barSpacing, rightOffset, and avoid trapping zoomed spacing', () => {
  // Case 1: Normal pre-footprint spacing (12) -> zoomed to 112 -> restored to 12
  const ts1 = {
    barSpacing: 12,
    rightOffset: 6,
    setBarSpacing(v) { this.barSpacing = v; },
    setRightOffset(v) { this.rightOffset = v; },
  };
  const ps1 = {
    options: { autoScale: false, marginTop: 0.04 },
    setOptions(p) { Object.assign(this.options, p); },
  };
  const w1 = { chart: { timeScale: () => ts1 }, series: { priceScale: () => ps1 } };
  const s1 = { footprintSavedBarSpacing: null, footprintSavedRightOffset: null, footprintAdjustedVerticalScale: true };

  saveFootprintViewport(w1, s1);
  assert.equal(s1.footprintSavedBarSpacing, 12);
  assert.equal(s1.footprintSavedRightOffset, 6);

  ts1.setBarSpacing(112);
  ts1.setRightOffset(0.8);
  restoreFootprintViewport(w1, s1);

  assert.equal(ts1.barSpacing, 12);
  assert.equal(ts1.rightOffset, 6);
  assert.equal(ps1.options.autoScale, true);
  assert.equal(s1.footprintSavedBarSpacing, null);

  // Case 2: Reload while footprint was already active (barSpacing already zoomed at 80)
  // Must fall back to default candle barSpacing (8) rather than keeping 80!
  const ts2 = {
    barSpacing: 80,
    rightOffset: 0.8,
    setBarSpacing(v) { this.barSpacing = v; },
    setRightOffset(v) { this.rightOffset = v; },
  };
  const w2 = { chart: { timeScale: () => ts2 } };
  const s2 = { footprintSavedBarSpacing: null, footprintSavedRightOffset: null, footprintAdjustedVerticalScale: false };

  saveFootprintViewport(w2, s2);
  assert.equal(s2.footprintSavedBarSpacing, FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING);
  restoreFootprintViewport(w2, s2);
  assert.equal(ts2.barSpacing, FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING);
  assert.ok(Number.isFinite(FOOTPRINT_DEFAULT_RIGHT_OFFSET));
});

test('F3-4: Footprint settings dialog closes on Escape in capture phase on document or window', () => {
  const { doc, win } = createFakeDomWithWindow();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  let closeCount = 0;
  const ctrl = createFootprintSettingsController({
    container,
    storage: null,
    locale: 'ko',
    onClose: () => { closeCount += 1; },
  });

  // Escape dispatched on document capture phase
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  let prevented = false;
  let stopped = false;
  doc.dispatch('keydown', {
    key: 'Escape',
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  }, true);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(closeCount, 1);

  // Escape dispatched on window capture phase (e.g. when focus is on chart canvas)
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  win.dispatch('keydown', {
    code: 'Escape',
    preventDefault() {},
    stopPropagation() {},
  }, true);
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closeCount, 2);

  ctrl.destroy();
});

test('F3-5: hideBaseSeriesForFootprint hides candle body and row bar summary shows zoom hint tooltip when in colorBarMode', () => {
  const style = { bodyVisible: true, borderVisible: true, wickVisible: true, upColor: '#26a69a', downColor: '#ef5350' };
  const widget = {
    chartType: () => 'candlestick',
    series: {
      options: style,
      applyOptions(p) { Object.assign(style, p); },
    },
    chart: {
      primarySeriesInfo: () => ({ type: 'candlestick', style: { ...style } }),
    },
  };
  const state = { footprintSavedSeriesStyle: null, footprintHiddenSeries: null };

  assert.equal(hideBaseSeriesForFootprint(widget, state), true);
  assert.equal(style.bodyVisible, false);
  assert.equal(style.borderVisible, false);
  assert.equal(style.wickVisible, false);

  assert.equal(restoreBaseSeriesForFootprint(widget, state), true);
  assert.equal(style.bodyVisible, true);

  const { doc } = createFakeDomWithWindow();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const bar = createFootprintRowBar({ container, docked: true });
  bar.setVisible(true);
  bar.sync({ rowSizeMode: 'count', targetRows: 40 }, { rowStep: 5, avgRowsPerBar: 45, colorBarMode: true });
  const summaryEl = bar.element.querySelector('[data-footprint-row-summary]');
  assert.equal(summaryEl.textContent, '행 폭 5.0 · 봉당 약 45행 · 막대');
  assert.ok(summaryEl.title.includes('확대'), 'Expected Korean zoom hint tooltip in colorBarMode');
  bar.destroy();
});
