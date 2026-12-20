import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createFootprintKlineSource,
  footprintKlineWeight,
} from '../feeds/footprint-klines.mjs';
import {
  DEFAULT_FOOTPRINT_ESTIMATE_METHOD,
  FOOTPRINT_ESTIMATE_METHODS,
  buildEstimateBar,
  classifySubBars,
  createFootprintEstimator,
  normalizeEstimateMethod,
} from '../src/footprint-estimate.js';
import { mergeEstimateStats } from '../src/footprint-estimate-table.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_ESTIMATE_METHODS as SETTINGS_ESTIMATE_METHODS,
  DEFAULT_FOOTPRINT_ESTIMATE_METHOD as SETTINGS_DEFAULT_METHOD,
  createFootprintSettingsController,
  loadFootprintSettings,
  normalizeFootprintSettings,
  saveFootprintSettings,
} from '../src/footprint-settings.js';
import { TradingViewFootprint } from '../src/footprint-view.js';

function createFakeDom() {
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.textContent = '';
      this.className = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.style = {};
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event) {
      for (const fn of this.listeners.get(event.type) ?? []) fn(event);
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
    findAll(pred, acc = []) {
      if (pred(this)) acc.push(this);
      for (const c of this.children) c.findAll(pred, acc);
      return acc;
    }
    querySelector(sel) {
      const m = sel.match(/^([a-z0-9_-]*)\[([^\]=]+)="([^"]+)"\]$/i);
      if (m) {
        const [, tag, attr, val] = m;
        return this.findAll((el) => (!tag || el.tagName === tag.toUpperCase()) && el.getAttribute(attr) === val)[0] ?? null;
      }
      return null;
    }
  }
  const listeners = new Map();
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    querySelector() { return null; },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

function makeBinanceKline(timeSec, open, high, low, close, volume, takerBuyBase) {
  const row = [
    timeSec * 1000,
    String(open),
    String(high),
    String(low),
    String(close),
    String(volume),
    timeSec * 1000 + 59_999,
    String(volume * close),
    120,
  ];
  if (takerBuyBase !== undefined) {
    row.push(String(takerBuyBase), String(takerBuyBase * close), '0');
  }
  return row;
}

test('U1-1: fetchKlines parses Binance k[9] taker buy volume with 0 extra weight and stays backward compatible with 6-field rows', async () => {
  const weights = [];
  const urls = [];
  const rateLimiter = {
    async acquirePriority(weight) {
      weights.push(weight);
    },
    updateServerWeight() {},
  };
  const fetchImpl = async (url) => {
    urls.push(url);
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      async json() {
        return [
          makeBinanceKline(1700000040, 90000, 90050, 89980, 90040, 100, 62.5),
          // Clamps takerBuy > volume safely to volume
          makeBinanceKline(1700000100, 90040, 90060, 90000, 90010, 80, 95),
          // Legacy 6-element row without k[9]
          [1700000160 * 1000, '90010', '90030', '89990', '90020', '50'],
        ];
      },
    };
  };

  const source = createFootprintKlineSource({
    rateLimiter,
    fetchImpl,
    nowMs: () => 1700000300 * 1000,
  });
  const res = await source.fetchKlines({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: 1700000040,
    to: 1700000220,
    step: 60,
  });

  assert.equal(res.supported, true);
  assert.equal(res.step, 60);
  assert.equal(urls.length, 1, 'should not make extra API requests for taker buy volume');
  assert.match(urls[0], /fapi\.binance\.com\/fapi\/v1\/klines/);
  assert.deepEqual(weights, [footprintKlineWeight('crypto', 3)]);
  assert.ok(weights[0] <= 10, 'single kline fetch stays well within 900/min weight cap');
  assert.equal(res.rows.length, 3);
  assert.deepEqual(res.rows[0], [1700000040, 90000, 90050, 89980, 90040, 100, 62.5]);
  assert.deepEqual(res.rows[1], [1700000100, 90040, 90060, 90000, 90010, 80, 80]);
  assert.deepEqual(res.rows[2], [1700000160, 90010, 90030, 89990, 90020, 50]);
});

test('U1-2: Futures 1m default taker method resolves ±100% delta bias and matches cell totals, while tick method reproduces ±100%', () => {
  assert.deepEqual(FOOTPRINT_ESTIMATE_METHODS, ['taker', 'tick']);
  assert.equal(DEFAULT_FOOTPRINT_ESTIMATE_METHOD, 'taker');
  assert.equal(normalizeEstimateMethod('tick'), 'tick');
  assert.equal(normalizeEstimateMethod('taker'), 'taker');
  assert.equal(normalizeEstimateMethod('unknown'), 'taker');

  const rows = [
    [1700000040, 90000, 90050, 89980, 90040, 100, 62],
    [1700000100, 90040, 90060, 89990, 90010, 200, 86],
  ];
  const sides = classifySubBars(rows, 60);

  const bar0Taker = buildEstimateBar(1700000040, [rows[0]], [sides[0]], 10);
  assert.ok(bar0Taker);
  assert.equal(bar0Taker.volume, 100);
  assert.equal(bar0Taker.buyVolume, 62);
  assert.equal(bar0Taker.sellVolume, 38);
  assert.equal(bar0Taker.delta, 24);
  const deltaPct0 = (bar0Taker.delta / bar0Taker.volume) * 100;
  assert.ok(Math.abs(deltaPct0 - 24) < 1e-9, `expected +24% delta, got ${deltaPct0}`);
  assert.ok(Math.abs(deltaPct0) < 100, 'taker method should not collapse to ±100%');

  const askSum = bar0Taker.cells.reduce((s, c) => s + c.askVol, 0);
  const bidSum = bar0Taker.cells.reduce((s, c) => s + c.bidVol, 0);
  assert.ok(Math.abs(askSum - 62) < 1e-9);
  assert.ok(Math.abs(bidSum - 38) < 1e-9);

  const bar0Tick = buildEstimateBar(1700000040, [rows[0]], [sides[0]], 10, { method: 'tick' });
  assert.equal(bar0Tick.buyVolume, 100);
  assert.equal(bar0Tick.sellVolume, 0);
  assert.equal(bar0Tick.delta, 100);

  const bar1Taker = buildEstimateBar(1700000100, [rows[1]], [sides[1]], 10, { method: 'taker' });
  assert.equal(bar1Taker.buyVolume, 86);
  assert.equal(bar1Taker.sellVolume, 114);
  assert.equal(bar1Taker.delta, -28);

  const bar1Tick = buildEstimateBar(1700000100, [rows[1]], [sides[1]], 10, { method: 'tick' });
  assert.equal(bar1Tick.buyVolume, 0);
  assert.equal(bar1Tick.sellVolume, 200);
  assert.equal(bar1Tick.delta, -200);
});

test('U1-3: createFootprintEstimator switches between taker and tick with zero extra network calls and preserves taker split on live candle extension', async () => {
  let fetches = 0;
  const estimator = createFootprintEstimator({
    nowSec: () => 1700000190,
    fetchKlines: async ({ from, to, step }) => {
      fetches += 1;
      return {
        supported: true,
        step,
        from,
        to,
        rows: [
          [1700000040, 90000, 90050, 89980, 90040, 100, 58],
          [1700000100, 90040, 90060, 89990, 90000, 120, 42],
          [1700000160, 90000, 90030, 89990, 90020, 50, 30],
        ],
      };
    },
  });

  const candles = [
    { time: 1700000040, open: 90000, high: 90050, low: 89980, close: 90040, volume: 100 },
    { time: 1700000100, open: 90040, high: 90060, low: 89990, close: 90000, volume: 120 },
    { time: 1700000160, open: 90000, high: 90040, low: 89990, close: 90035, volume: 60 },
  ];

  await estimator.ensure({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles });
  assert.equal(fetches, 1);

  const takerBars = estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles, rowSize: 10 });
  assert.equal(takerBars.length, 3);
  assert.equal(takerBars[0].estimateMethod, 'taker');
  assert.equal(takerBars[0].delta, 16);
  assert.equal(takerBars[1].delta, -36);
  assert.equal(takerBars[2].volume, 60);
  assert.equal(takerBars[2].buyVolume, 40);
  assert.equal(takerBars[2].sellVolume, 20);
  assert.equal(takerBars[2].delta, 20);

  const tickBars = estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles, rowSize: 10, method: 'tick' });
  assert.equal(fetches, 1, 'switching estimate method must reuse cached klines');
  assert.equal(tickBars[0].estimateMethod, 'tick');
  assert.equal(tickBars[0].delta, 100);
  assert.equal(tickBars[1].delta, -120);
  assert.equal(tickBars[2].delta, 60);

  const takerAgain = estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles, rowSize: 10, method: 'taker' });
  assert.equal(takerAgain[0].delta, 16);
  assert.equal(takerAgain[1].delta, -36);
  estimator.destroy();
});

test('U1-4: Bottom summary table (mergeEstimateStats & TradingViewFootprint) reflects taker delta% accurately without polluting stats()', () => {
  const rows = [
    [1700000040, 90000, 90050, 89980, 90040, 100, 62],
    [1700000100, 90040, 90060, 89990, 90010, 200, 86],
  ];
  const sides = classifySubBars(rows, 60);
  const est0 = buildEstimateBar(1700000040, [rows[0]], [sides[0]], 10, { method: 'taker' });
  const est1 = buildEstimateBar(1700000100, [rows[1]], [sides[1]], 10, { method: 'taker' });

  const realStats = [
    { time: 1700000160, volume: 150, delta: 30, cvd: 30, cumVolume: 150, cvdRatio: 0.2 },
  ];
  const { real: shownReal, estimated } = mergeEstimateStats(realStats, [est0, est1]);
  assert.equal(estimated.length, 2);
  assert.equal(estimated[0].delta, 24);
  assert.ok(Math.abs(estimated[0].deltaPct - 24) < 1e-9);
  assert.equal(estimated[1].delta, -28);
  assert.ok(Math.abs(estimated[1].deltaPct - (-14)) < 1e-9);
  assert.equal(estimated[1].cvd, -4);
  assert.equal(shownReal[0].cvd, 26);
  assert.equal(realStats[0].cvd, 30, 'original real stats object must not be mutated');

  const drawnTexts = [];
  const ctx = new Proxy({}, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (key === 'measureText') return (v) => ({ width: String(v).length * 5 });
      if (key === 'fillText') return (v) => drawnTexts.push(String(v));
      return () => {};
    },
    set: (target, key, value) => { target[key] = value; return true; },
  });
  const times = [1700000040, 1700000100, 1700000160];
  const rc = {
    dpr: 1,
    plotWidth: 700,
    plotHeight: 400,
    theme: { background: '#131722', axisText: '#cccccc', upColor: '#26a69a', downColor: '#ef5350' },
    dataLayer: { timeToIndex: (t) => { const i = times.indexOf(t); return i < 0 ? undefined : i; } },
    timeScale: { barSpacing: 120, visibleRange: () => ({ from: 0, to: 2 }), indexToX: (i) => 180 + i * 140 },
    priceScale: { priceToY: (p) => 200 - (p - 90000) * 1.5 },
  };
  const view = new TradingViewFootprint({
    tableRows: ['volume', 'delta', 'deltaPct'],
    statsRowHeight: 16,
    volumeDivisor: 1,
  });
  view.setBars([
    { time: 1700000160, rowSize: 10, cells: [{ price: 90000, bidVol: 60, askVol: 90 }] },
  ]);
  view.setEstimateState({ bars: [est0, est1], footerHeight: 48 });
  view.draw(ctx, rc);

  assert.ok(drawnTexts.some((t) => t.includes('24')), `expected 24% deltaPct in table texts: ${drawnTexts.join(', ')}`);
  assert.ok(drawnTexts.some((t) => t.includes('-14')), `expected -14% deltaPct in table texts: ${drawnTexts.join(', ')}`);
  assert.ok(!drawnTexts.some((t) => t.includes('100%')), `should not render ±100% in taker mode: ${drawnTexts.join(', ')}`);
  assert.equal(view.stats().length, 1, 'estimate bars must not leak into footprint.stats()');
});

test('U1-5: footprint-settings normalizes, persists, renders estimateMethod selector, disables when showEstimate=false, and resets cleanly', () => {
  assert.deepEqual(SETTINGS_ESTIMATE_METHODS, ['taker', 'tick']);
  assert.equal(SETTINGS_DEFAULT_METHOD, 'taker');

  assert.deepEqual(normalizeFootprintSettings(null), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(normalizeFootprintSettings({ estimateMethod: 'taker' }).estimateMethod, undefined);
  assert.equal(normalizeFootprintSettings({ estimateMethod: 'tick' }).estimateMethod, 'tick');
  assert.equal(normalizeFootprintSettings({ estimateMethod: 'bogus' }).estimateMethod, undefined);

  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
  };
  saveFootprintSettings({ estimateMethod: 'tick' }, storage);
  assert.equal(loadFootprintSettings(storage).estimateMethod, 'tick');
  saveFootprintSettings({ estimateMethod: 'taker' }, storage);
  assert.equal(loadFootprintSettings(storage).estimateMethod, undefined);

  const doc = createFakeDom();
  const emitted = [];
  const ctrl = createFootprintSettingsController({
    container: doc.body,
    storage,
    locale: 'ko',
    onChange: (next) => emitted.push(next),
  });

  const select = ctrl.element.querySelector('select[name="estimateMethod"]');
  const checkbox = ctrl.element.querySelector('input[name="showEstimate"]');
  assert.ok(select, 'estimateMethod select should exist in settings dialog');
  assert.equal(select.value, 'taker');
  assert.equal(select.disabled, false);

  select.value = 'tick';
  select.dispatchEvent({ type: 'change', target: select });
  assert.equal(ctrl.getSettings().estimateMethod, 'tick');
  assert.equal(emitted.at(-1).estimateMethod, 'tick');

  checkbox.checked = false;
  checkbox.dispatchEvent({ type: 'change', target: checkbox });
  assert.equal(select.disabled, true);

  const resetBtn = ctrl.element.querySelector('button[data-action="reset"]');
  resetBtn.click();
  assert.deepEqual(ctrl.getSettings(), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(select.value, 'taker');
  assert.equal(select.disabled, false);

  ctrl.destroy();
});

test('U1-6: chart-workspace forwards estimateMethod into resolveEstimateContext and settings destroy() is idempotent', async () => {
  const { readFileSync } = await import('node:fs');
  const cw = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.match(cw, /DEFAULT_FOOTPRINT_ESTIMATE_METHOD/);
  assert.match(cw, /method:\s*fpSettings\.estimateMethod\s*\?\?\s*DEFAULT_FOOTPRINT_ESTIMATE_METHOD/);

  const overlay = readFileSync(new URL('../src/footprint-estimate-overlay.js', import.meta.url), 'utf8');
  for (const forbidden of ['추정(틱)', '점선·흐림', '업틱/다운틱', '현재 호가 연장']) {
    assert.equal(overlay.includes(forbidden), false, `overlay must not render banner text: ${forbidden}`);
  }

  const doc = createFakeDom();
  const ctrl = createFootprintSettingsController({ container: doc.body, storage: null, locale: 'ko' });
  ctrl.destroy();
  assert.doesNotThrow(() => ctrl.destroy());
});
