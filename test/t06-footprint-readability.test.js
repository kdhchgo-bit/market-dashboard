import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  TradingViewFootprint,
  applyFootprintVerticalFit,
  computeAdaptiveFootprintLayout,
  computeReadableRowTicks,
  createFootprintRowBar,
} from '../src/footprint-view.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  createFootprintSettingsController,
  normalizeFootprintFontSize,
  normalizeFootprintSettings,
  stepFootprintFontSize,
} from '../src/footprint-settings.js';
import { enhanceStatusToolbars } from '../src/tv-ui-chrome.js';

function createMockCtx(charWidthPx = 6.0) {
  const ops = [];
  return {
    ops,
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
    setLineDash() {},
    fillRect(x, y, w, h) {
      ops.push({ type: 'fillRect', x, y, w, h, fillStyle: this.fillStyle });
    },
    fill() {
      ops.push({ type: 'fill', fillStyle: this.fillStyle });
    },
    measureText(t) {
      const m = String(this.font).match(/(\d+(?:\.\d+)?)px/);
      const px = m ? Number(m[1]) : 11;
      return { width: String(t).length * charWidthPx * (px / 11) };
    },
    fillText(t, x, y, maxWidth) {
      ops.push({ type: 'fillText', text: String(t), x, y, maxWidth, font: this.font, fillStyle: this.fillStyle });
    },
  };
}

function createFakeDom() {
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
      this.classList = {
        _set: new Set(),
        add: (...cls) => cls.forEach((c) => this.classList._set.add(c)),
        remove: (...cls) => cls.forEach((c) => this.classList._set.delete(c)),
        contains: (c) => this.classList._set.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this.classList._set.has(c) : Boolean(force);
          if (next) this.classList._set.add(c);
          else this.classList._set.delete(c);
          return next;
        },
      };
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    prepend(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.unshift(child);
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
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel.startsWith('.') && cur.className.split(/\s+/).includes(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    click() {
      for (const fn of [...(this.listeners.get('click') ?? [])]) fn({ preventDefault() {}, stopPropagation() {} });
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
  const doc = new FakeEl('#document', null);
  doc.ownerDocument = doc;
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  doc.documentElement = doc;
  doc.appendChild(doc.head);
  doc.appendChild(doc.body);
  doc.createElement = (tag) => new FakeEl(tag, doc);
  return { doc };
}

test('T06-1: Auto row width adapts to 1m BTC bar volatility (~7-10 rows/bar) instead of 50 USDT / 3 rows while staying readable', () => {
  // Mirrors 16_fp_on.png: 1m BTCUSDT bars with ~125-145 USDT range, visible priceSpan ~450-550 over ~460px plot
  const btc1mBars = Array.from({ length: 12 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 48000,
    high: 48070 + (i % 3) * 15,
    low: 47940 - (i % 2) * 10,
    close: 48030,
    rowSize: 1,
  }));

  const step450 = computeReadableRowTicks({
    priceSpan: 450,
    plotHeightPx: 480,
    baseTickSize: 1,
    bars: btc1mBars,
    minTextHeight: 14,
  });
  // Previously snapped to 50 USDT (~3 rows/bar); now picks 15 or 20 USDT (~7-10 rows/bar)
  assert.ok(step450 >= 10 && step450 <= 20, `Expected 10..20 USDT step on 1m BTC, got ${step450}`);
  const rowHeight450 = (step450 / 450) * 480;
  assert.ok(rowHeight450 >= 14, `Expected readable row height >= 14px, got ${rowHeight450.toFixed(1)}`);
  const rowsPerBar = 140 / step450;
  assert.ok(rowsPerBar >= 6, `Expected >= 6 rows per 1m BTC bar (vs ~3 previously), got ${rowsPerBar.toFixed(1)}`);

  // Even on wider 550 USDT span over 440px plot, must not jump straight to 50 USDT
  const step550 = computeReadableRowTicks({
    priceSpan: 550,
    plotHeightPx: 440,
    baseTickSize: 1,
    bars: btc1mBars,
    minTextHeight: 14,
  });
  assert.ok(step550 <= 25, `Expected <= 25 USDT step on 550 span, got ${step550}`);
  assert.ok((step550 / 550) * 440 >= 14, 'Row height must remain >= 14px');
});

test('T06-2: ~20 rows per bar stays readable via adaptive font, explicit fontSize setting, and forced vertical zoom', () => {
  // 1) Auto layout at 20 rows with 9px row height keeps numbers visible instead of collapsing to bars-only
  const layout20 = computeAdaptiveFootprintLayout({ avgRowsPerBar: 20, rowHeightPx: 9 });
  assert.equal(layout20.colorBarMode, false, '20 rows at 9px should keep numbers visible');
  assert.ok(layout20.font <= 8.5, `Expected compact font <= 8.5px, got ${layout20.font}`);
  assert.ok(layout20.minTextHeight <= 9, `Expected minTextHeight <= 9px, got ${layout20.minTextHeight}`);

  // 2) Explicit fontSize setting normalizes, steps cleanly, and renders numbers at 7.5px row height
  assert.equal(DEFAULT_FOOTPRINT_SETTINGS.fontSize, undefined); // 값이 없으면 자동
  assert.equal(normalizeFootprintFontSize(8), 8);
  assert.equal(normalizeFootprintFontSize(4), 7);
  assert.equal(normalizeFootprintFontSize(22), 14);
  assert.equal(normalizeFootprintSettings({ fontSize: 7 }).fontSize, 7);
  assert.equal(stepFootprintFontSize('auto', 'smaller', { currentAutoFont: 10 }), 9);
  assert.equal(stepFootprintFontSize(9, 'smaller'), 8);
  assert.equal(stepFootprintFontSize(8, 'larger'), 9);
  assert.equal(stepFootprintFontSize(8, 'auto'), 'auto');

  const layout7 = computeAdaptiveFootprintLayout({ avgRowsPerBar: 24, rowHeightPx: 7.5, fontSize: 7 });
  assert.equal(layout7.font, 7);
  assert.equal(layout7.colorBarMode, false);

  const fp = new TradingViewFootprint({
    cellStyle: 'profile',
    displayMode: 'bidask',
    font: layout7.font,
    minTextHeight: layout7.minTextHeight,
    textFade: 4,
    tableRows: [],
    showDeltaLabels: false,
  });
  const cells = Array.from({ length: 20 }, (_, i) => ({
    price: 49400 + i * 10,
    bidVol: 12 + i,
    askVol: 15 + i,
  }));
  fp.setBars([{ time: 1700000000, open: 49450, high: 49590, low: 49400, close: 49520, rowSize: 10, cells }]);

  const ctx = createMockCtx(6.0);
  fp.draw(ctx, {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 400,
    theme: { upColor: '#1b8a7a', downColor: '#b5495d', background: '#131722', axisText: '#9aa4b2', text: '#e2e8f0', grid: '#1e293b' },
    timeScale: { barSpacing: 96, indexToX: () => 240, timeToX: () => 240, visibleRange: () => ({ from: 0, to: 4 }) },
    priceScale: { priceToY: (p) => 360 - ((p - 49400) / 10) * 8 },
    dataLayer: { timeToIndex: () => 0 },
  });
  const drawnTexts = ctx.ops.filter((op) => op.type === 'fillText');
  assert.ok(drawnTexts.length >= 30, `Expected numeric labels on dense 20-row bar at 8px/row, got ${drawnTexts.length}`);

  // 3) Row bar font-size stepper and vertical zoom button work and emit callbacks
  const { doc } = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const fontSteps = [];
  let zoomClicks = 0;
  const bar = createFootprintRowBar({
    container,
    docked: true,
    onFontStep: (dir) => fontSteps.push(dir),
    onVerticalZoom: () => { zoomClicks += 1; },
  });
  bar.setVisible(true);
  bar.sync({ rowSizeMode: 'count', targetRows: 20, fontSize: 8 }, { rowStep: 9, avgRowsPerBar: 20, colorBarMode: true });
  assert.equal(bar.element.querySelector('[data-footprint-font-value]').textContent, '글자 8px');
  const vZoomBtn = bar.element.querySelector('[data-footprint-vertical-zoom]');
  assert.equal(vZoomBtn.hidden, false, 'Vertical zoom button must appear in colorBarMode');
  vZoomBtn.click();
  bar.element.querySelector('[data-footprint-font-step="smaller"]').click();
  bar.element.querySelector('[data-footprint-font-step="larger"]').click();
  bar.element.querySelector('[data-footprint-font-value]').click();
  assert.equal(zoomClicks, 1);
  assert.deepEqual(fontSteps, ['smaller', 'larger', 'auto']);
  bar.destroy();

  // 4) applyFootprintVerticalFit with force=true zooms even when autoScale=false
  let forcedRange = null;
  const manualScale = {
    options: { autoScale: false },
    setOptions() {},
    setRange(lo, hi) { forcedRange = { lo, hi }; },
  };
  const state = { footprintAdjustedVerticalScale: false };
  const didForce = applyFootprintVerticalFit(
    { series: { priceScale: () => manualScale } },
    state,
    {
      bars: [{ time: 1700000000, open: 49450, high: 49900, low: 49000, close: 49520, cells }],
      rowStep: 9,
      plotHeightPx: 400,
      minRowHeightPx: 10.5,
      force: true,
    },
  );
  assert.equal(didForce, true);
  assert.ok(forcedRange && forcedRange.hi > forcedRange.lo);

  // 5) Settings controller includes fontSize select
  const settingsHost = doc.createElement('div');
  doc.body.appendChild(settingsHost);
  const ctrl = createFootprintSettingsController({ container: settingsHost, storage: null, locale: 'ko' });
  const fontSelect = settingsHost.querySelector('[name="fontSize"]');
  assert.ok(fontSelect, 'Footprint settings dialog must expose fontSize selector');
  ctrl.destroy();
});

test('T06-3: Footprint display controls are moved out of footer status bar while preserving all existing settings buttons', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const footerMatch = html.match(/<footer class="desk-status-bar">[\s\S]*?<\/footer>/);
  assert.ok(footerMatch, 'footer.desk-status-bar must exist');
  assert.equal(footerMatch[0].includes('id="rows-control"'), false, '#rows-control must not be inside footer.desk-status-bar');
  assert.equal(footerMatch[0].includes('id="footprint-style"'), false, '#footprint-style must not be inside footer.desk-status-bar');

  const chartStackMatch = html.match(/<div class="chart-stack">[\s\S]*?<div id="chart-grid"/);
  assert.ok(chartStackMatch, '.chart-stack must contain #chart-grid');
  assert.equal(chartStackMatch[0].includes('id="rows-control"'), true, '#rows-control must be placed in .chart-stack');
  assert.equal(chartStackMatch[0].includes('id="footprint-style"'), true, '#footprint-style must be preserved');
  assert.equal(chartStackMatch[0].includes('id="footprint-settings"'), true, '#footprint-settings button must be preserved');
  assert.equal(html.includes('id="footprint-options"'), true, 'Top-bar #footprint-options button must be preserved');

  // enhanceStatusToolbars must NOT prepend collapse toggle to #rows-control when it is inside .chart-stack
  const { doc } = createFakeDom();
  const stack = doc.createElement('div');
  stack.className = 'chart-stack';
  const rowsControl = doc.createElement('div');
  rowsControl.className = 'footprint-controls';
  stack.appendChild(rowsControl);
  doc.body.appendChild(stack);
  doc.getElementById = (id) => (id === 'rows-control' ? rowsControl : null);
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];

  enhanceStatusToolbars(doc, { innerWidth: 1440 });
  assert.equal(rowsControl.querySelector('.tv-tool-collapse-btn'), null, 'No status-bar collapse button on chart-area #rows-control');
});

test('T06-4: TradingViewFootprint._drawUnder paints opaque background backdrops behind delta and volume labels to mask current-price dashed line', () => {
  const fp = new TradingViewFootprint({
    cellStyle: 'profile',
    displayMode: 'bidask',
    font: 11,
    minTextHeight: 12,
    showDeltaLabels: true,
    tableRows: [],
  });
  fp.setBars([
    {
      time: 1700000000,
      open: 48060,
      high: 48150,
      low: 48020,
      close: 48040,
      delta: -57,
      rowSize: 20,
      cells: [
        { price: 48120, bidVol: 45, askVol: 30 },
        { price: 48100, bidVol: 80, askVol: 50 },
        { price: 48060, bidVol: 60, askVol: 48 },
      ],
    },
  ]);

  const ctx = createMockCtx(6.0);
  const chartBg = '#131722';
  fp.draw(ctx, {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 500,
    theme: {
      upColor: '#1b8a7a',
      downColor: '#b5495d',
      background: chartBg,
      axisText: '#9aa4b2',
      text: '#e2e8f0',
      grid: '#1e293b',
    },
    timeScale: {
      barSpacing: 110,
      indexToX: () => 240,
      timeToX: () => 240,
      visibleRange: () => ({ from: 0, to: 5 }),
    },
    priceScale: {
      priceToY: (p) => 360 - ((p - 48020) / 20) * 20,
    },
    dataLayer: { timeToIndex: () => 0 },
  });

  // Delta = (30+50+48) - (45+80+60) = 128 - 185 = -57; Total Vol = 313
  const deltaTextIdx = ctx.ops.findIndex((op) => op.type === 'fillText' && op.text.includes('-57'));
  const volTextIdx = ctx.ops.findIndex((op) => op.type === 'fillText' && op.text === '313');
  assert.ok(deltaTextIdx >= 0, 'Expected -57 delta label to be drawn');
  assert.ok(volTextIdx > deltaTextIdx, 'Expected 313 total volume label to be drawn after delta label');

  const deltaTextOp = ctx.ops[deltaTextIdx];
  const deltaBackdrop = ctx.ops
    .slice(0, deltaTextIdx)
    .reverse()
    .find((op) => op.type === 'fillRect' && op.fillStyle === chartBg && op.x <= deltaTextOp.x && op.x + op.w >= deltaTextOp.x && op.y <= deltaTextOp.y && op.y + op.h >= deltaTextOp.y);
  assert.ok(deltaBackdrop, 'Opaque chart-background backdrop rect must be drawn behind delta label before delta text');

  const volTextOp = ctx.ops[volTextIdx];
  const volBackdrop = ctx.ops
    .slice(deltaTextIdx, volTextIdx)
    .reverse()
    .find((op) => op.type === 'fillRect' && op.fillStyle === chartBg && op.x <= volTextOp.x && op.x + op.w >= volTextOp.x && op.y <= volTextOp.y && op.y + op.h >= volTextOp.y);
  assert.ok(volBackdrop, 'Opaque chart-background backdrop rect must be drawn behind total volume label before volume text');
});
