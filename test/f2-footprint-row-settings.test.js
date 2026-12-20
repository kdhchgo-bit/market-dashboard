import test from 'node:test';
import assert from 'node:assert/strict';

import {
  priceStep,
  footprintStep,
  createFootprintProcessor,
} from '../feeds/orderflow.mjs';
import {
  computeRowTicksForTargetRows,
  computeRowTicksForPriceStep,
  resolveFootprintRowTicks,
  estimateFootprintRowMetrics,
} from '../src/footprint-calc.js';
import {
  DEFAULT_FOOTPRINT_ROW_CONFIG,
  FOOTPRINT_PRICE_STEP_PRESETS,
  FOOTPRINT_SYMBOL_ROWS_KEY,
  FOOTPRINT_SYMBOL_ROWS_LEGACY_KEY,
  FOOTPRINT_BUCKET_SCHEMA_VERSION,
  loadSymbolFootprintRowSettings,
  saveSymbolFootprintRowSettings,
  migrateLegacyCryptoFootprintRowSettings,
  resolveFootprintRowConfig,
} from '../src/footprint-settings.js';
import {
  createFootprintRowBar,
  formatFootprintRowSummary,
} from '../src/footprint-view.js';
import { createChartWorkspace } from '../src/chart-workspace.js';

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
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
      dataset: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      classList: {
        contains: (c) => String(node.className).split(/\s+/).includes(c),
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = node;
        const idx = node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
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

function createStubGridFactory(capturedOpts) {
  let activeWidget;
  const listeners = new Map();
  const primitives = new Set();
  const sampleBars = Array.from({ length: 20 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 51000,
    high: 51100,
    low: 51000,
    close: 51060,
    volume: 100,
  }));

  return (container, opts) => {
    capturedOpts.push(opts);
    const widget = {
      container,
      exchange: () => 'crypto',
      symbol: () => 'BTCUSDT',
      interval: () => '1m',
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
        return () => listeners.get(ev)?.delete(fn);
      },
      series: {
        getData: () => sampleBars,
        priceScale: () => ({
          options: { minMove: 0.1 },
          visibleRange: () => ({ min: 50900, max: 51200 }),
          setOptions() {},
        }),
      },
      chart: {
        on: () => () => {},
        paneSize: () => ({ width: 1200, height: 600 }),
        addPrimitive: (p) => primitives.add(p),
        removePrimitive: (p) => primitives.delete(p),
        setVisibleLogicalRange() {},
        timeScale: () => ({
          barSpacing: 90,
          setBarSpacing() {},
          subscribeVisibleLogicalRangeChange: () => () => {},
        }),
      },
    };
    activeWidget = widget;
    const cell = { id: 'cell-1', widget, element: container };
    return {
      isDestroyed: false,
      active: () => cell,
      cells: () => [cell],
      on: () => () => {},
      setLinks() {},
      destroy() {},
      _emitFeed(feedCb) {
        return feedCb;
      },
    };
  };
}

test('F2-1: footprintStep gives BTC 1 USDT raw bucket while priceStep stays 10 USDT for heatmap', () => {
  assert.equal(priceStep('crypto', 51000), 10);
  assert.equal(priceStep('spot', 51000), 10);
  assert.equal(footprintStep('crypto', 51000), 1);
  assert.equal(footprintStep('spot', 51000), 1);
  assert.equal(footprintStep('crypto', 3200), 0.1);
  assert.equal(footprintStep('kr', 50000), 100);
  assert.equal(footprintStep('us', 150), 0.01);

  const proc = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    stepFn: footprintStep,
  });
  proc.mergeHistoricalTicks([
    { time: 1700000040, id: 1, price: 51000, qty: 2, side: 'ask' },
    { time: 1700000050, id: 2, price: 51025, qty: 3, side: 'bid' },
    { time: 1700000060, id: 3, price: 51100, qty: 4, side: 'ask' },
  ]);
  const bars = proc.getFootprints();
  assert.equal(bars.length, 1);
  assert.equal(bars[0].rowSize, 1);
});

test('F2-2: count mode (5/10/20/40) produces 4 distinct row widths within ±30% of targetRows on BTC 1 USDT bucket', () => {
  const btcBars = Array.from({ length: 10 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 51000,
    high: 51100, // span R = 100 USDT
    low: 51000,
    close: 51050,
    rowSize: 1,
  }));

  const presets = [5, 10, 20, 40];
  const widths = presets.map((n) => computeRowTicksForTargetRows(btcBars, 1, n));
  assert.equal(new Set(widths).size, 4, `Expected 4 distinct widths for 5/10/20/40, got ${widths}`);
  assert.deepEqual(widths, [20, 10, 5, 3]);

  for (let i = 0; i < presets.length; i++) {
    const target = presets[i];
    const expectedRows = 100 / widths[i];
    const relErr = Math.abs(expectedRows - target) / target;
    assert.ok(relErr <= 0.3, `target=${target}, expectedRows=${expectedRows.toFixed(1)}, relErr=${relErr}`);
  }
});

test('F2-3: price mode defaults to price unit (금액), applies 5/10/25/30/50/100 verbatim, and annotates non-multiple rounding', () => {
  assert.equal(DEFAULT_FOOTPRINT_ROW_CONFIG.priceStepUnit, 'price');
  assert.deepEqual(FOOTPRINT_PRICE_STEP_PRESETS, [5, 10, 25, 50, 100]);
  assert.equal(resolveFootprintRowConfig({ rowSizeMode: 'price' }).priceStepUnit, 'price');

  const btcBars = [{ time: 1700000000, open: 51000, high: 51100, low: 51000, close: 51050, rowSize: 1 }];
  for (const step of [5, 10, 25, 30, 50, 100]) {
    const ticks = resolveFootprintRowTicks(btcBars, 1, { rowSizeMode: 'price', rowPriceStep: step });
    assert.equal(ticks * 1, step, `price step ${step} must apply verbatim as ${step}`);
    const metrics = estimateFootprintRowMetrics(btcBars, 1, ticks);
    assert.equal(metrics.rowStep, step);
  }

  // Non-multiple input (e.g. 2.5 on 1 USDT bucket -> applied 3.0, shows requested 2.5)
  const ticksNonMult = computeRowTicksForPriceStep(2.5, 1);
  assert.equal(ticksNonMult, 3);
  const summary = formatFootprintRowSummary({
    rowStep: 3,
    avgRowsPerBar: 34,
    requestedPriceStep: 2.5,
  });
  assert.equal(summary, '행 폭 3.0 (요청 2.5) · 봉당 약 34행');
});

test('F2-4: v1 -> v2 symbol row migration scales crypto tick multipliers x10 without deleting v1', () => {
  const store = createFakeStorage({
    [FOOTPRINT_SYMBOL_ROWS_LEGACY_KEY]: JSON.stringify({
      'CRYPTO:BTCUSDT': { rowSizeMode: 'price', priceStepUnit: 'ticks', rowTicks: 5, rowPriceStep: 50, targetRows: 10 },
      'CRYPTO:ETHUSDT': { rowSizeMode: 'count', targetRows: 20, priceStepUnit: 'ticks', rowTicks: 2, rowPriceStep: 50 },
      'KR:005930': { rowSizeMode: 'manual', priceStepUnit: 'ticks', rowTicks: 4, rowPriceStep: 50, targetRows: 10 },
    }),
  });

  const btc = loadSymbolFootprintRowSettings('crypto:BTCUSDT', store);
  assert.equal(btc.rowSizeMode, 'price');
  assert.equal(btc.priceStepUnit, 'ticks');
  assert.equal(btc.rowTicks, 50, 'legacy crypto rowTicks=5 (50 USDT on 10 USDT bucket) must migrate to 50 (50 USDT on 1 USDT bucket)');

  const eth = loadSymbolFootprintRowSettings('crypto:ETHUSDT', store);
  assert.equal(eth.rowSizeMode, 'count');
  assert.equal(eth.targetRows, 20);

  const kr = loadSymbolFootprintRowSettings('kr:005930', store);
  assert.equal(kr.rowTicks, 4, 'KR non-crypto rowTicks must not be scaled');

  // v1 preserved, v2 written
  assert.ok(store.getItem(FOOTPRINT_SYMBOL_ROWS_LEGACY_KEY) !== null);
  const v2Map = JSON.parse(store.getItem(FOOTPRINT_SYMBOL_ROWS_KEY));
  assert.equal(v2Map['CRYPTO:BTCUSDT'].bucketVersion, FOOTPRINT_BUCKET_SCHEMA_VERSION);
  assert.equal(v2Map['CRYPTO:BTCUSDT'].rowTicks, 50);

  // Cell meta migration helper
  const migratedCell = migrateLegacyCryptoFootprintRowSettings({ rowSizeMode: 'manual', rowTicks: 3 }, 'crypto');
  assert.equal(migratedCell.rowTicks, 30);
  const alreadyV2 = migrateLegacyCryptoFootprintRowSettings({ rowSizeMode: 'manual', rowTicks: 3, bucketVersion: 2 }, 'crypto');
  assert.equal(alreadyV2.rowTicks, 3);
});

test('F2-5: auto mode always returns to initial viewport-fit width after manual/count/price/step changes, and createGrid receives syncStorage', async () => {
  const doc = createFakeDom();
  const stack = doc.createElement('div');
  stack.className = 'chart-stack';
  const container = doc.createElement('div');
  container.id = 'chart-grid';
  stack.appendChild(container);
  doc.body.appendChild(stack);

  const store = createFakeStorage();
  const capturedOpts = [];
  let lastActive = null;
  const ws = createChartWorkspace({
    container,
    storage: store,
    createGrid: createStubGridFactory(capturedOpts),
    onActiveChange: (payload) => { lastActive = payload; },
    client: {},
  });

  // Verify createGrid receives synchronous storage to avoid IndexedDB 4000ms timeout
  assert.equal(capturedOpts.length, 1);
  assert.equal(capturedOpts[0].storage, store);

  ws.toggleFootprint(true);
  const initialSummary = stack.querySelector('[data-footprint-row-summary]').textContent;

  // Step coarser 5 times, switch to price 100, switch to count 5, then return to auto
  const coarserBtn = stack.querySelector('[data-row-step="coarser"]');
  for (let i = 0; i < 5; i++) coarserBtn.click();

  ws.setFootprintOptions({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 100 });
  ws.setFootprintOptions({ rowSizeMode: 'count', targetRows: 5 });
  ws.setFootprintOptions({ rows: 20 });

  // Return to auto via row bar button
  stack.querySelector('[data-row-mode="auto"]').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(lastActive.footprintOptions.rowSizeMode, 'auto');
  assert.equal(lastActive.footprintRows, 1);
  assert.equal(stack.querySelector('[data-footprint-row-summary]').textContent, initialSummary);

  // Save & restore persistence across reload (new workspace instance with same storage)
  ws.setFootprintOptions({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: 25 });
  ws.destroy();

  const stack2 = doc.createElement('div');
  stack2.className = 'chart-stack';
  const container2 = doc.createElement('div');
  stack2.appendChild(container2);
  doc.body.appendChild(stack2);

  let lastActive2 = null;
  const ws2 = createChartWorkspace({
    container: container2,
    storage: store,
    createGrid: createStubGridFactory([]),
    onActiveChange: (payload) => { lastActive2 = payload; },
    client: {},
  });
  ws2.toggleFootprint(true);
  const restored = lastActive2.footprintOptions;
  assert.equal(restored.rowSizeMode, 'price');
  assert.equal(restored.priceStepUnit, 'price');
  assert.equal(restored.rowPriceStep, 25);

  // Auto button in restored workspace returns to auto cleanly with exact initial summary
  stack2.querySelector('[data-row-mode="auto"]').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(lastActive2.footprintOptions.rowSizeMode, 'auto');
  assert.equal(lastActive2.footprintRows, 1);
  assert.equal(stack2.querySelector('[data-footprint-row-summary]').textContent, initialSummary);
  ws2.destroy();
});

test('F2-6: -/+ stepper buttons stay fixed right after mode segmented buttons before dynamic count/price groups', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const bar = createFootprintRowBar({ container });
  bar.setVisible(true);

  const children = bar.element.children;
  const modeIdx = children.findIndex((c) => c.className.includes('fp-row-bar-seg'));
  const stepperIdx = children.findIndex((c) => c.className.includes('fp-row-bar-stepper'));
  const countIdx = children.findIndex((c) => c.getAttribute('data-row-group') === 'count');
  const priceIdx = children.findIndex((c) => c.getAttribute('data-row-group') === 'price');

  assert.ok(modeIdx >= 0 && stepperIdx >= 0 && countIdx >= 0 && priceIdx >= 0);
  assert.equal(stepperIdx, modeIdx + 1, 'stepper (-/+) must be placed directly after mode selector');
  assert.ok(stepperIdx < countIdx && stepperIdx < priceIdx, 'stepper (-/+) must precede dynamic count/price groups so coordinates never shift');

  bar.destroy();
});
