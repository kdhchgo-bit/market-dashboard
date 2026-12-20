import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeRowTicksForTargetRows,
  computeRowTicksForPriceStep,
  estimateFootprintRowMetrics,
  resolveFootprintRowTicks,
  reaggregateFootprintBars,
  reaggregateFootprint,
  computeFootprintSummary,
  computeBarPocAndValueArea,
  createRawTickCache,
} from '../src/footprint-calc.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  normalizeFootprintSettings,
  resolveFootprintRowConfig,
  stepFootprintRowConfig,
  loadSymbolFootprintRowSettings,
  saveSymbolFootprintRowSettings,
  needsFootprintReaggregation,
} from '../src/footprint-settings.js';
import {
  TradingViewFootprint,
  computeAdaptiveFootprintLayout,
  formatFootprintRowSummary,
  createFootprintRowBar,
} from '../src/footprint-view.js';
import {
  createChartWorkspace,
  FOOTPRINT_TABLE_LABELS_KO,
  CandleFootprint,
} from '../src/chart-workspace.js';

function createFakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function createFakeDom() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      type: '',
      min: '',
      max: '',
      step: '',
      title: '',
      hidden: false,
      disabled: false,
      style: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(evt) {
        for (const fn of listeners.get(evt.type) ?? []) fn(evt);
      },
      click() {
        node.dispatchEvent({ type: 'click', target: node });
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (el) => {
          const attrMatch = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrMatch) {
            const val = el.getAttribute(attrMatch[1]);
            return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
          }
          if (sel.startsWith('.')) {
            return String(el.className).split(/\s+/).includes(sel.slice(1));
          }
          if (sel.startsWith('style[')) {
            const inner = sel.slice(6, -1);
            return el.tagName === 'STYLE' && el.getAttribute(inner) !== null;
          }
          return el.tagName === sel.toUpperCase();
        };
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (match(ch)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
    };
    return node;
  };
  const doc = {
    head: makeNode('head'),
    body: makeNode('body'),
    documentElement: makeNode('html'),
    createElement(tag) {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    querySelector(sel) {
      return doc.head.querySelector(sel) || doc.body.querySelector(sel);
    },
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  return doc;
}

test('S05-1: count (개수별) and price (가격대별) row tick calculations follow TradingView rules', () => {
  const sampleBars = [
    { time: 1700000000, open: 53000, high: 53400, low: 53000, close: 53250, rowSize: 1 },
    { time: 1700000060, open: 53250, high: 53650, low: 53250, close: 53400, rowSize: 1 },
  ];
  // Bar span = 400, tickSize = 1 -> targetRows 5 => 80, 10 => 40, 20 => 20, 40 => 10
  assert.equal(computeRowTicksForTargetRows(sampleBars, 1, 5), 80);
  assert.equal(computeRowTicksForTargetRows(sampleBars, 1, 10), 40);
  assert.equal(computeRowTicksForTargetRows(sampleBars, 1, 20), 20);
  assert.equal(computeRowTicksForTargetRows(sampleBars, 1, 40), 10);

  // Price step (금액) conversion
  assert.equal(computeRowTicksForPriceStep(50, 0.1), 500);
  assert.equal(computeRowTicksForPriceStep(25, 0.5), 50);
  assert.equal(computeRowTicksForPriceStep(10, 1), 10);

  // Unified resolveFootprintRowTicks
  assert.equal(
    resolveFootprintRowTicks(sampleBars, 1, { rowSizeMode: 'count', targetRows: 20 }),
    20,
  );
  assert.equal(
    resolveFootprintRowTicks(sampleBars, 0.5, { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 }),
    100,
  );
  assert.equal(
    resolveFootprintRowTicks(sampleBars, 0.5, { rowSizeMode: 'price', priceStepUnit: 'ticks', rowTicks: 25 }),
    25,
  );

  // Metrics & Korean summary formatting
  const metrics = estimateFootprintRowMetrics(sampleBars, 1, 50);
  assert.equal(metrics.rowStep, 50);
  assert.equal(metrics.avgRowsPerBar, 9);
  assert.equal(formatFootprintRowSummary(metrics), '행 폭 50.0 · 봉당 약 9행');
  assert.equal(
    formatFootprintRowSummary({ rowStep: 5, avgRowsPerBar: 45, colorBarMode: true }),
    '행 폭 5.0 · 봉당 약 45행 · 막대',
  );
});

test('S05-2: changing row grouping preserves total volume, ask/bid volume, delta, CVD, and POC bucket', () => {
  // Build raw ticks across 2 bars with a dominant POC at 105 (bar 1) and 112 (bar 2)
  const rawTicks = [
    // Bar 1 (t=60..119): range 100..110, dominant POC at 105 (total 500)
    { time: 61, price: 100, qty: 10, side: 'bid' },
    { time: 62, price: 101, qty: 15, side: 'ask' },
    { time: 63, price: 102, qty: 12, side: 'bid' },
    { time: 64, price: 103, qty: 20, side: 'ask' },
    { time: 65, price: 105, qty: 200, side: 'bid' },
    { time: 66, price: 105, qty: 300, side: 'ask' },
    { time: 67, price: 107, qty: 18, side: 'bid' },
    { time: 68, price: 109, qty: 25, side: 'ask' },
    { time: 69, price: 110, qty: 8, side: 'bid' },
    // Bar 2 (t=120..179): range 108..118, dominant POC at 112 (total 600)
    { time: 121, price: 108, qty: 14, side: 'bid' },
    { time: 122, price: 110, qty: 16, side: 'ask' },
    { time: 123, price: 112, qty: 350, side: 'bid' },
    { time: 124, price: 112, qty: 250, side: 'ask' },
    { time: 125, price: 115, qty: 22, side: 'ask' },
    { time: 126, price: 118, qty: 11, side: 'bid' },
  ];

  const cache = createRawTickCache();
  cache.append(rawTicks);

  const baseRes = reaggregateFootprint(
    { rawTickCache: cache },
    { rowSizeMode: 'manual', rowTicks: 1 },
    { chartIntervalSec: 60, tickSize: 1 },
  );
  const baseSummary = computeFootprintSummary(baseRes.bars);
  assert.equal(baseSummary.length, 2);
  assert.equal(baseSummary[0].poc, 105);
  assert.equal(baseSummary[1].poc, 112);

  const configs = [
    { rowSizeMode: 'manual', rowTicks: 2 },
    { rowSizeMode: 'manual', rowTicks: 5 },
    { rowSizeMode: 'count', targetRows: 5 },
    { rowSizeMode: 'count', targetRows: 10 },
    { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 4 },
  ];

  for (const cfg of configs) {
    // Test both raw-tick reaggregation and bar-level reaggregation
    const fromTicks = reaggregateFootprint(
      { rawTickCache: cache },
      cfg,
      { chartIntervalSec: 60, tickSize: 1 },
    );
    const fromBars = reaggregateFootprintBars(baseRes.bars, {
      ...cfg,
      tickSize: 1,
    });

    for (const res of [fromTicks, fromBars]) {
      const sum = computeFootprintSummary(res.bars);
      assert.equal(sum.length, baseSummary.length);
      for (let i = 0; i < baseSummary.length; i++) {
        assert.equal(sum[i].volume, baseSummary[i].volume, `volume mismatch for ${JSON.stringify(cfg)}`);
        assert.equal(sum[i].askVolume, baseSummary[i].askVolume, `askVolume mismatch for ${JSON.stringify(cfg)}`);
        assert.equal(sum[i].bidVolume, baseSummary[i].bidVolume, `bidVolume mismatch for ${JSON.stringify(cfg)}`);
        assert.equal(sum[i].delta, baseSummary[i].delta, `delta mismatch for ${JSON.stringify(cfg)}`);
        assert.ok(Math.abs(sum[i].deltaPct - baseSummary[i].deltaPct) < 1e-9);
        assert.equal(sum[i].cvd, baseSummary[i].cvd, `cvd mismatch for ${JSON.stringify(cfg)}`);

        // POC remains anchored to the bucket containing the true raw POC price
        const barRowSize = res.bars[i].rowSize;
        const pocInfo = computeBarPocAndValueArea(res.bars[i]);
        assert.ok(
          Math.abs(pocInfo.pocPrice - baseSummary[i].poc) <= barRowSize + 1e-9,
          `POC ${pocInfo.pocPrice} drifted from raw POC ${baseSummary[i].poc} (rowSize=${barRowSize})`,
        );
      }
    }
  }
});

test('S05-3: stepper (-/+) and per-symbol row persistence work across all modes', () => {
  // Count mode stepping
  const finerCount = stepFootprintRowConfig({ rowSizeMode: 'count', targetRows: 10 }, 'finer');
  assert.equal(finerCount.rowSizeMode, 'count');
  assert.ok(finerCount.targetRows > 10);

  const coarserCount = stepFootprintRowConfig({ rowSizeMode: 'count', targetRows: 10 }, 'coarser');
  assert.equal(coarserCount.rowSizeMode, 'count');
  assert.ok(coarserCount.targetRows < 10);

  // Price mode (금액) stepping: finer => smaller price step, coarser => larger price step
  const finerPrice = stepFootprintRowConfig(
    { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 },
    'finer',
    { tickSize: 0.1 },
  );
  assert.equal(finerPrice.rowSizeMode, 'price');
  assert.equal(finerPrice.priceStepUnit, 'price');
  assert.ok(finerPrice.rowPriceStep < 50);

  const coarserPrice = stepFootprintRowConfig(
    { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 },
    'coarser',
    { tickSize: 0.1 },
  );
  assert.ok(coarserPrice.rowPriceStep > 50);

  // Auto mode stepping transitions smoothly from currentEffectiveRowTicks
  const fromAuto = stepFootprintRowConfig(DEFAULT_FOOTPRINT_SETTINGS, 'finer', { currentEffectiveRowTicks: 50 });
  assert.equal(fromAuto.rowSizeMode, 'price');
  assert.ok(fromAuto.rowTicks < 50);

  // Reaggregation detection
  assert.equal(
    needsFootprintReaggregation({ rowSizeMode: 'count', targetRows: 10 }, { rowSizeMode: 'count', targetRows: 20 }),
    true,
  );
  assert.equal(
    needsFootprintReaggregation(
      { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 25 },
      { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 },
    ),
    true,
  );

  // Per-symbol storage persistence
  const store = createFakeStorage();
  saveSymbolFootprintRowSettings('crypto:BTCUSDT', { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 50 }, store);
  saveSymbolFootprintRowSettings('crypto:ETHUSDT', { rowSizeMode: 'count', targetRows: 20 }, store);

  const btc = loadSymbolFootprintRowSettings('crypto:BTCUSDT', store);
  const eth = loadSymbolFootprintRowSettings('crypto:ETHUSDT', store);
  assert.equal(btc.rowSizeMode, 'price');
  assert.equal(btc.priceStepUnit, 'price');
  assert.equal(btc.rowPriceStep, 50);
  assert.equal(eth.rowSizeMode, 'count');
  assert.equal(eth.targetRows, 20);
  assert.equal(loadSymbolFootprintRowSettings('crypto:SOLUSDT', store), null);
});

test('S05-4: TradingViewFootprint boosts dim cell contrast and collapses ultra-dense rows to color bars', () => {
  const fp = new TradingViewFootprint({
    minTextHeight: 12,
    textFade: 2,
    font: 10,
    tableRows: [],
    showDeltaLabels: false,
  });
  fp.setBars([
    {
      time: 1700000000,
      open: 100,
      high: 102,
      low: 100,
      close: 101,
      rowSize: 1,
      cells: [
        { price: 102, bidVol: 1, askVol: 2 },     // dim cell
        { price: 101, bidVol: 500, askVol: 480 }, // peak cell
        { price: 100, bidVol: 3, askVol: 1 },     // dim cell
      ],
    },
  ]);

  const makeMockCtx = () => {
    const texts = [];
    const fills = [];
    return {
      texts,
      fills,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '',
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
      measureText(t) { return { width: String(t).length * 5 }; },
      fillText(t) { texts.push({ text: String(t), fillStyle: this.fillStyle }); },
    };
  };

  // Case A: readable row height (24px per row) -> texts drawn with high contrast on dim cells
  const ctxReadable = makeMockCtx();
  fp.draw(ctxReadable, {
    dpr: 1,
    plotWidth: 600,
    plotHeight: 400,
    theme: { upColor: '#1b8a7a', downColor: '#b5495d', background: '#11151c', axisText: '#64748b', text: '#e2e8f0', grid: '#1e293b' },
    timeScale: { barSpacing: 120, indexToX: () => 200, timeToX: () => 200, visibleRange: () => ({ from: 0, to: 5 }) },
    priceScale: { priceToY: (p) => 300 - (p - 100) * 24 },
    dataLayer: { timeToIndex: () => 0 },
  });
  assert.ok(ctxReadable.texts.length >= 4, 'Readable rows should draw cell volume numbers');
  // Dim cell numbers should be boosted to bright high-contrast color instead of dim gray
  const hasBrightText = ctxReadable.texts.some((item) => item.fillStyle.includes('238, 242, 248') || item.fillStyle === '#eef2f8');
  assert.equal(hasBrightText, true, `Expected high-contrast boosted text fill, got ${JSON.stringify(ctxReadable.texts)}`);

  // Case B: ultra-dense row height (5px per row < minTextHeight 12) -> collapses cleanly to color bars only
  const ctxDense = makeMockCtx();
  fp.draw(ctxDense, {
    dpr: 1,
    plotWidth: 600,
    plotHeight: 400,
    theme: { upColor: '#1b8a7a', downColor: '#b5495d', background: '#11151c', axisText: '#64748b', text: '#e2e8f0', grid: '#1e293b' },
    timeScale: { barSpacing: 120, indexToX: () => 200, timeToX: () => 200, visibleRange: () => ({ from: 0, to: 5 }) },
    priceScale: { priceToY: (p) => 300 - (p - 100) * 5 },
    dataLayer: { timeToIndex: () => 0 },
  });
  assert.ok(ctxDense.fills.length > 0, 'Dense rows must still render colored bars');
  assert.equal(ctxDense.texts.length, 0, 'Dense rows below minTextHeight must omit overlapping text');

  // Adaptive layout verification
  const denseLayout = computeAdaptiveFootprintLayout({ avgRowsPerBar: 35, rowHeightPx: 8 });
  assert.equal(denseLayout.font, 9);
  assert.equal(denseLayout.colorBarMode, true);
  assert.ok(denseLayout.targetBarSpacing >= 44);
});

test('S05-5: createFootprintRowBar renders Korean controls, emits mode/preset/step changes, and updates summary', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const changes = [];
  const steps = [];
  let settingsOpened = 0;

  const bar = createFootprintRowBar({
    container,
    onChange: (patch) => changes.push(patch),
    onStep: (dir) => steps.push(dir),
    onOpenSettings: () => { settingsOpened += 1; },
  });

  bar.setVisible(true);
  assert.equal(bar.element.hidden, false);

  bar.sync({ rowSizeMode: 'count', targetRows: 20 }, { rowStep: 50, avgRowsPerBar: 8 });
  const summaryEl = bar.element.querySelector('[data-footprint-row-summary]');
  assert.equal(summaryEl.textContent, '행 폭 50.0 · 봉당 약 8행');

  // Click preset 40
  const preset40 = bar.element.querySelector('[data-target-rows="40"]');
  preset40.click();
  assert.deepEqual(changes.at(-1), { rowSizeMode: 'count', targetRows: 40 });

  // Switch to price mode
  const priceModeBtn = bar.element.querySelector('[data-row-mode="price"]');
  priceModeBtn.click();
  assert.equal(changes.at(-1).rowSizeMode, 'price');

  // Click - / + steppers
  bar.element.querySelector('[data-row-step="coarser"]').click();
  bar.element.querySelector('[data-row-step="finer"]').click();
  assert.deepEqual(steps, ['coarser', 'finer']);

  // Click settings button
  bar.element.querySelector('.fp-row-bar-settings').click();
  assert.equal(settingsOpened, 1);

  bar.destroy();
});

test('S05-6: FOOTPRINT_TABLE_LABELS_KO matches CandleFootprint footer labels (R06+R08 unified)', () => {
  assert.equal(FOOTPRINT_TABLE_LABELS_KO['Cumulative Delta'], '누적 델타');
  assert.equal(FOOTPRINT_TABLE_LABELS_KO['Total Volume'], '총 거래량');
  assert.ok(CandleFootprint.prototype instanceof TradingViewFootprint);
});
