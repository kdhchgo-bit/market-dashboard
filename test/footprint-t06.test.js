import assert from 'node:assert/strict';
import test from 'node:test';
import { Footprint } from 'openalgo-charts/profile';
import {
  computeAutoRowTicks,
  computeBarImbalances,
  computeBarPocAndValueArea,
  computeFootprintSummary,
  createRawTickCache,
  reaggregateFootprint,
  reaggregateFootprintBars,
  reaggregateFromRawTicks,
} from '../src/footprint-calc.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_KEY,
  FOOTPRINT_SETTINGS_LABELS,
  createFootprintSettingsController,
  estimateFootprintTableHeight,
  loadFootprintSettings,
  needsFootprintReaggregation,
  toFootprintPrimitiveOptions,
} from '../src/footprint-settings.js';

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeDom() {
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.focused = false;
    }

    get className() {
      return this.attributes.get('class') ?? '';
    }

    set className(val) {
      this.attributes.set('class', String(val || ''));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'hidden') this.hidden = true;
      if (name === 'value') this.value = str;
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    focus() {
      this.focused = true;
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    addEventListener(type, handler) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(handler);
    }

    removeEventListener(type, handler) {
      this.listeners.get(type)?.delete(handler);
    }

    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      evt.target ??= this;
      const handlers = this.listeners.get(evt.type);
      if (handlers) {
        for (const fn of [...handlers]) fn(evt);
      }
      return true;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el, selector) {
    const attrMatch = selector.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      if (val !== undefined && el.getAttribute(attr) !== val) return false;
      return true;
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return el.className.split(/\s+/).includes(cls);
    }
    return el.tagName === selector.toUpperCase();
  }

  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    addEventListener(type, handler) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      docListeners.get(type)?.delete(handler);
    },
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      const handlers = docListeners.get(evt.type);
      if (handlers) {
        for (const fn of [...handlers]) fn(evt);
      }
      return true;
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

test('T06: computeBarPocAndValueArea accurately computes POC, VAH, VAL for 70% and custom VA%', () => {
  const bar = {
    time: 1700000000,
    rowSize: 1,
    cells: [
      { price: 100, bidVol: 5, askVol: 5 },   // vol 10
      { price: 101, bidVol: 15, askVol: 10 }, // vol 25
      { price: 102, bidVol: 20, askVol: 30 }, // vol 50 (POC)
      { price: 103, bidVol: 10, askVol: 20 }, // vol 30
      { price: 104, bidVol: 5, askVol: 5 },   // vol 10
    ],
  };
  // Total = 125.
  // 70% target = 87.5:
  // Start at POC 102 (50). Compare up(103:30) vs down(101:25) -> add 103 -> acc=80 (<87.5).
  // Compare up(104:10) vs down(101:25) -> add 101 -> acc=105 (>=87.5).
  // => POC=102, VAH=103, VAL=101.
  const va70 = computeBarPocAndValueArea(bar, { valueAreaPercent: 0.7 });
  assert.equal(va70.pocPrice, 102);
  assert.equal(va70.pocVolume, 50);
  assert.equal(va70.vah, 103);
  assert.equal(va70.val, 101);
  assert.equal(va70.totalVolume, 125);
  assert.equal(va70.valueAreaVolume, 105);

  // Integer percentage (60 -> 0.6): target = 75 -> POC(50) + 103(30) = 80 >= 75 -> VAH=103, VAL=102
  const va60 = computeBarPocAndValueArea(bar, { valueAreaPercent: 60 });
  assert.equal(va60.vah, 103);
  assert.equal(va60.val, 102);
  assert.equal(va60.valueAreaVolume, 80);

  // Empty bar returns nulls safely
  const empty = computeBarPocAndValueArea({ cells: [] });
  assert.equal(empty.pocPrice, null);
  assert.equal(empty.vah, null);
  assert.equal(empty.val, null);
  assert.equal(empty.totalVolume, 0);
});

test('T06: computeBarImbalances detects diagonal buy/sell imbalances, stacked runs, and handles stackedImbalances=0', () => {
  // Diagonal buy imbalance at price P checks: askVol(P) >= ratio * bidVol(P - rowSize)
  // Diagonal sell imbalance at price P checks: bidVol(P) >= ratio * askVol(P + rowSize)
  const bar = {
    time: 1700000000,
    rowSize: 1,
    cells: [
      { price: 104, bidVol: 10, askVol: 40 }, // ask(40) vs bid@103(10) => 4x >= 3 -> buy
      { price: 103, bidVol: 10, askVol: 35 }, // ask(35) vs bid@102(10) => 3.5x >= 3 -> buy
      { price: 102, bidVol: 10, askVol: 30 }, // ask(30) vs bid@101(10) => 3x >= 3 -> buy (3-row stacked buy: 104..102)
      { price: 101, bidVol: 10, askVol: 5 },
      { price: 100, bidVol: 25, askVol: 5 },  // bid(25) vs ask@101(5) => 5x >= 3 -> sell
    ],
  };

  const res = computeBarImbalances(bar, { imbalanceRatio: 3, stackedImbalances: 3 });
  assert.deepEqual(res.buyImbalances.map((x) => x.price), [104, 103, 102]);
  assert.deepEqual(res.sellImbalances.map((x) => x.price), [100]);
  assert.equal(res.stackedBuy.length, 1);
  assert.equal(res.stackedBuy[0].startPrice, 104);
  assert.equal(res.stackedBuy[0].endPrice, 102);
  assert.equal(res.stackedBuy[0].count, 3);
  assert.equal(res.stackedSell.length, 0);

  // Higher ratio (4x) filters out 103 (3.5x) and 102 (3x) -> no stacked buy run of 3
  const strict = computeBarImbalances(bar, { imbalanceRatio: 4, stackedImbalances: 3 });
  assert.deepEqual(strict.buyImbalances.map((x) => x.price), [104]);
  assert.equal(strict.stacked.length, 0);

  // stackedImbalances = 0 disables stacked detection without throwing
  const disabledStack = computeBarImbalances(bar, { imbalanceRatio: 3, stackedImbalances: 0 });
  assert.equal(disabledStack.buyImbalances.length, 3);
  assert.deepEqual(disabledStack.stacked, []);
});

test('T06: computeFootprintSummary calculates Total/Ask/Bid/Delta/Delta%/CVD and session CVD reset accurately', () => {
  const day1 = Date.parse('2026-11-26T23:55:00Z') / 1000;
  const day2 = Date.parse('2026-11-27T00:00:00Z') / 1000;
  const day2Next = Date.parse('2026-11-27T00:05:00Z') / 1000;

  const bars = [
    {
      time: day1,
      rowSize: 1,
      delta: 20,
      minDelta: -5,
      maxDelta: 25,
      tradeCount: 12,
      cells: [
        { price: 100, bidVol: 40, askVol: 60 },
      ],
    },
    {
      time: day2,
      rowSize: 1,
      delta: -10,
      minDelta: -15,
      maxDelta: 5,
      tradeCount: 8,
      cells: [
        { price: 101, bidVol: 30, askVol: 20 },
      ],
    },
    {
      time: day2Next,
      rowSize: 1,
      delta: 30,
      minDelta: 0,
      maxDelta: 30,
      tradeCount: 10,
      cells: [
        { price: 102, bidVol: 10, askVol: 40 },
      ],
    },
  ];

  // Continuous CVD (cvdReset: 'none')
  const cont = computeFootprintSummary(bars, { cvdReset: 'none' });
  assert.equal(cont.length, 3);
  assert.equal(cont[0].volume, 100);
  assert.equal(cont[0].askVolume, 60);
  assert.equal(cont[0].bidVolume, 40);
  assert.equal(cont[0].delta, 20);
  assert.equal(cont[0].deltaPct, 20);
  assert.equal(cont[0].cvd, 20);
  assert.equal(cont[1].cvd, 10);
  assert.equal(cont[2].cvd, 40);
  assert.equal(cont[2].cumVolume, 200);
  assert.equal(cont[2].cvdRatio, 40 / 200);

  // Session reset CVD (cvdReset: 'session', UTC day boundary)
  const sess = computeFootprintSummary(bars, { cvdReset: 'session', timezone: 'UTC' });
  assert.equal(sess[0].cvd, 20);
  assert.equal(sess[1].cvd, -10); // reset on new UTC day
  assert.equal(sess[1].cumVolume, 50);
  assert.equal(sess[2].cvd, 20);  // -10 + 30
  assert.equal(sess[2].cumVolume, 100);
});

test('T06: reaggregateFootprint and bar-based aggPeriodSec re-aggregate locally with zero network calls', async (t) => {
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error('Network call forbidden during client-side re-aggregation');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const baseTime = 1700001000; // divisible by 300 and 900
  const cache = createRawTickCache({ maxTicks: 1000, dedupeById: true });
  cache.append([
    { id: 't1', time: baseTime + 10, price: 100.0, qty: 10, side: 'bid' },
    { id: 't2', time: baseTime + 60, price: 105.0, qty: 20, side: 'ask' },
    { id: 't2', time: baseTime + 60, price: 105.0, qty: 20, side: 'ask' }, // duplicate ID ignored
    { id: 't3', time: baseTime + 320, price: 104.0, qty: 15, side: 'ask' },
    { id: 't4', time: baseTime + 380, price: 99.0, qty: 5, side: 'bid' },
  ]);
  assert.equal(cache.size(), 4);
  assert.equal(cache.getRange(baseTime, baseTime + 299).length, 2);

  // 1. Auto ATR mode via reaggregateFootprint using rawTickCache
  const autoRes = reaggregateFootprint(
    { rawTickCache: cache },
    { rowSizeMode: 'auto', aggPeriodSec: 0, minTradeSize: 0 },
    { chartIntervalSec: 300, tickSize: 0.5 },
  );
  assert.equal(autoRes.usedRawTicks, true);
  assert.equal(autoRes.effectiveIntervalSec, 300);
  // Bar 0 TR=5, Bar 1 TR=max(5, |104-105|=1, |99-105|=6)=6 -> Avg TR=5.5 -> round(5.5*0.2/0.5)=2
  assert.equal(autoRes.effectiveRowTicks, 2);
  assert.equal(autoRes.bars.length, 2);
  assert.equal(autoRes.bars[0].rowSize, 1);

  // 2. Switch to 15m (900s) + manual rowTicks=4 without network call
  const mergedRaw = reaggregateFootprint(
    { rawTickCache: cache },
    { rowSizeMode: 'manual', rowTicks: 4, aggPeriodSec: 900, minTradeSize: 0 },
    { chartIntervalSec: 300, tickSize: 0.5 },
  );
  assert.equal(mergedRaw.bars.length, 1);
  assert.equal(mergedRaw.effectiveRowTicks, 4);
  assert.equal(mergedRaw.bars[0].rowSize, 2);
  assert.equal(mergedRaw.bars[0].delta, 20); // (20+15) - (10+5) = 20

  // 3. Pre-aggregated bar fallback with aggPeriodSec=900 (no raw ticks)
  const preAggBars = reaggregateFromRawTicks(cache, { intervalSec: 300, tickSize: 0.5, rowTicks: 1 });
  const mergedFromBars = reaggregateFootprintBars(preAggBars, {
    rowSizeMode: 'manual',
    rowTicks: 2,
    tickSize: 0.5,
    aggPeriodSec: 900,
  });
  assert.equal(mergedFromBars.bars.length, 1);
  assert.equal(mergedFromBars.bars[0].delta, 20);
  assert.equal(mergedFromBars.bars[0].tradeCount, 4);
  assert.equal(mergedFromBars.bars[0].open, 100);
  assert.equal(mergedFromBars.bars[0].high, 105);
  assert.equal(mergedFromBars.bars[0].low, 99);
  assert.equal(mergedFromBars.bars[0].close, 99);

  // Verify openalgo-charts Footprint primitive accepts all display modes cleanly
  const fp = new Footprint();
  for (const displayMode of ['bidask', 'volume', 'delta', 'imbalance', 'deltaPct', 'deltaShadedVolume']) {
    fp.setOptions(toFootprintPrimitiveOptions({ ...DEFAULT_FOOTPRINT_SETTINGS, displayMode }));
    assert.equal(fp.options().displayMode, displayMode);
  }
  assert.equal(fetchCount, 0);
});

test('T06: footprint-settings supports locale="ko", Escape close, dependent control disabling, storage auto-save, and helpers', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();

  let closeCount = 0;
  const ctrl = createFootprintSettingsController({
    container,
    storage,
    locale: 'ko',
    onClose: () => { closeCount += 1; },
  });

  // Korean labels rendered when locale: 'ko'
  assert.equal(ctrl.element.querySelector('.fp-settings-title').textContent, FOOTPRINT_SETTINGS_LABELS.ko.title);
  assert.deepEqual(
    ctrl.element.querySelectorAll('.fp-settings-section-title').map((el) => el.textContent),
    ['입력', '스타일', '하단 요약 행'],
  );

  // Escape key closes open dialog
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  assert.equal(ctrl.element.focused, true);
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closeCount, 1);

  // Disabling showPoc / showValueArea disables dependent inputs
  const showPoc = ctrl.element.querySelector('input[name="showPoc"]');
  const pocStyle = ctrl.element.querySelector('select[name="pocStyle"]');
  const pocColor = ctrl.element.querySelector('input[name="pocColor"]');
  assert.equal(pocStyle.disabled, false);
  showPoc.checked = false;
  showPoc.dispatchEvent('change');
  assert.equal(pocStyle.disabled, true);
  assert.equal(pocColor.disabled, true);

  const showVa = ctrl.element.querySelector('input[name="showValueArea"]');
  const vaPct = ctrl.element.querySelector('input[name="valueAreaPercent"]');
  const vaColor = ctrl.element.querySelector('input[name="valueAreaColor"]');
  showVa.checked = false;
  showVa.dispatchEvent('change');
  assert.equal(vaPct.disabled, true);
  assert.equal(vaColor.disabled, true);

  // Persisted to storage and restored
  const restored = loadFootprintSettings(storage);
  assert.equal(restored.showPoc, false);
  assert.equal(restored.showValueArea, false);

  // Helper checks
  assert.equal(needsFootprintReaggregation(DEFAULT_FOOTPRINT_SETTINGS, { ...DEFAULT_FOOTPRINT_SETTINGS, displayMode: 'delta' }), false);
  assert.equal(needsFootprintReaggregation(DEFAULT_FOOTPRINT_SETTINGS, { ...DEFAULT_FOOTPRINT_SETTINGS, rowSizeMode: 'manual', rowTicks: 3 }), true);
  assert.equal(needsFootprintReaggregation(DEFAULT_FOOTPRINT_SETTINGS, { ...DEFAULT_FOOTPRINT_SETTINGS, aggPeriodSec: 300 }), true);
  assert.equal(needsFootprintReaggregation(DEFAULT_FOOTPRINT_SETTINGS, { ...DEFAULT_FOOTPRINT_SETTINGS, minTradeSize: 10 }), true);
  assert.equal(estimateFootprintTableHeight({ summaryRows: ['volume', 'delta', 'cvd'] }, 16), 48);
  assert.equal(estimateFootprintTableHeight({ summaryRows: [] }, 16), 0);

  ctrl.destroy();
});

test('T06: omitting storage uses globalThis.localStorage automatically when present, while storage=null opts out', (t) => {
  const prevLocalStorage = globalThis.localStorage;
  const fakeLs = createFakeStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: fakeLs,
    configurable: true,
    writable: true,
  });
  t.after(() => {
    if (prevLocalStorage === undefined) {
      delete globalThis.localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', {
        value: prevLocalStorage,
        configurable: true,
        writable: true,
      });
    }
  });

  const ctrl = createFootprintSettingsController({});
  ctrl.setSettings({ displayMode: 'delta', imbalanceRatio: 4 });
  assert.ok(fakeLs.getItem(FOOTPRINT_SETTINGS_KEY));
  assert.equal(loadFootprintSettings().displayMode, 'delta');
  assert.equal(loadFootprintSettings().imbalanceRatio, 4);
  ctrl.destroy();

  // storage: null explicitly skips persistence
  const ctrlNoStore = createFootprintSettingsController({ storage: null });
  ctrlNoStore.setSettings({ displayMode: 'volume' });
  assert.equal(loadFootprintSettings().displayMode, 'delta'); // unchanged
  ctrlNoStore.destroy();
});
