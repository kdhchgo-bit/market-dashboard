import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getOpenInterestEmptyNotice,
  mountIndicatorLegend,
} from '../src/indicator-legend.js';
import {
  attachIndicatorExchangeTimezone,
  patchIndicatorInstanceTimezone,
  resolveIndicatorExchangeTimezone,
} from '../src/indicator-timezone.js';
import {
  aggregate,
  binanceFuturesOpenInterest,
  cryptoBars,
  mergeOpenInterestIntoBars,
  resolveBinanceOpenInterestPeriod,
} from '../feeds/public-prices.mjs';
import {
  OPEN_INTEREST as openInterest,
  OPEN_INTEREST_BUILDUP as openInterestBuildup,
  OPEN_INTEREST_CHANGE as openInterestChange,
  VWAP as vwap,
} from 'openalgo-charts/indicators';

class FakeEvent {
  constructor(type, { bubbles = true, cancelable = true, target = null } = {}) {
    this.type = type;
    this.bubbles = bubbles;
    this.cancelable = cancelable;
    this.target = target;
    this.currentTarget = null;
    this.defaultPrevented = false;
    this.propagationStopped = false;
  }
  stopPropagation() {
    this.propagationStopped = true;
  }
  preventDefault() {
    this.defaultPrevented = true;
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'DIV').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.className = '';
    this.textContent = '';
    this.title = '';
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'hidden') this.hidden = true;
  }
  getAttribute(k) {
    return this.attrs.has(k) ? this.attrs.get(k) : null;
  }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k === 'hidden') this.hidden = false;
  }
  appendChild(child) {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev) {
    const event = ev instanceof FakeEvent ? ev : new FakeEvent(ev.type || ev, ev);
    if (!event.target) event.target = this;
    let node = this;
    while (node) {
      event.currentTarget = node;
      const set = node.listeners.get(event.type);
      if (set) {
        for (const fn of [...set]) {
          fn(event);
        }
      }
      if (!event.bubbles || event.propagationStopped) break;
      node = node.parentNode;
    }
    return !event.defaultPrevented;
  }
  matches(sel) {
    if (!sel) return false;
    if (sel.startsWith('.')) {
      const cls = sel.slice(1);
      return this.className.split(/\s+/).includes(cls);
    }
    const attrMatch = /^([a-zA-Z0-9_-]*)\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      if (!this.attrs.has(attr)) return false;
      return val === undefined ? true : this.attrs.get(attr) === val;
    }
    return this.tagName === sel.toUpperCase();
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  focus() {}
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

function createFakeDom() {
  const doc = {
    head: null,
    body: null,
    listeners: new Map(),
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  const wrap = new FakeElement('div', doc);
  const oacChart = new FakeElement('div', doc);
  oacChart.className = 'oac-chart';
  wrap.appendChild(oacChart);
  doc.body.appendChild(wrap);
  return { doc, wrap, oacChart };
}

function createEmitter() {
  const map = new Map();
  return {
    on(event, fn) {
      if (!map.has(event)) map.set(event, new Set());
      map.get(event).add(fn);
      return () => map.get(event)?.delete(fn);
    },
    off(event, fn) {
      map.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of [...(map.get(event) ?? [])]) fn(payload);
    },
  };
}

test('A2-1: legend buttons stop pointerdown/mousedown/dblclick/contextmenu from reaching .oac-chart', () => {
  const { doc, wrap, oacChart } = createFakeDom();
  const chartEmitter = createEmitter();
  const widgetEmitter = createEmitter();

  let visible = true;
  let removedId = null;
  const inst = {
    id: 'ema-1',
    indicatorId: 'ema',
    title: 'EMA',
    paneIndex: 0,
    visible: () => visible,
    setVisible: (v) => { visible = Boolean(v); },
    values: () => ({ ema: [100, 101.25] }),
    settings: () => ({ period: 20 }),
  };

  const chart = {
    ...chartEmitter,
    indicators: () => [inst],
    removeIndicator: (id) => { removedId = id; },
  };
  const widget = {
    ...widgetEmitter,
    chart,
    exchange: () => 'crypto',
    interval: () => '5m',
  };

  let containerPointerDowns = 0;
  let containerMouseDowns = 0;
  let containerDblClicks = 0;
  let containerContextMenus = 0;
  oacChart.addEventListener('pointerdown', () => { containerPointerDowns += 1; });
  oacChart.addEventListener('mousedown', () => { containerMouseDowns += 1; });
  oacChart.addEventListener('dblclick', () => { containerDblClicks += 1; });
  oacChart.addEventListener('contextmenu', () => { containerContextMenus += 1; });

  const handle = mountIndicatorLegend(widget, { container: wrap, doc, modalContainer: doc.body });

  const eyeBtn = handle.element.querySelector('.il-btn-eye');
  const moreBtn = handle.element.querySelector('.il-btn-more');
  const removeBtn = handle.element.querySelector('.il-btn-remove');
  assert.ok(eyeBtn && moreBtn && removeBtn);

  // Pointer/mouse events on legend buttons must NOT reach .oac-chart
  eyeBtn.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  eyeBtn.dispatchEvent(new FakeEvent('mousedown', { bubbles: true }));
  eyeBtn.dispatchEvent(new FakeEvent('dblclick', { bubbles: true }));
  eyeBtn.dispatchEvent(new FakeEvent('contextmenu', { bubbles: true }));
  assert.equal(containerPointerDowns, 0);
  assert.equal(containerMouseDowns, 0);
  assert.equal(containerDblClicks, 0);
  assert.equal(containerContextMenus, 0);

  // Click on eye button toggles visibility
  eyeBtn.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  assert.equal(visible, false);

  // Open More menu and verify menu item pointerdown also does not reach .oac-chart
  const freshMoreBtn = handle.element.querySelector('.il-btn-more');
  freshMoreBtn.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  freshMoreBtn.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  const menuItem = handle.element.querySelector('.il-menu-item');
  assert.ok(menuItem, 'More menu should open');
  menuItem.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  assert.equal(containerPointerDowns, 0);

  // Pointerdown directly on .oac-chart outside legend still works normally
  oacChart.dispatchEvent(new FakeEvent('pointerdown', { bubbles: true }));
  assert.equal(containerPointerDowns, 1);

  // Remove button works via click
  const freshRemoveBtn = handle.element.querySelector('.il-btn-remove');
  freshRemoveBtn.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  assert.equal(removedId, 'ema-1');

  handle.destroy();
});

test('A2-2: legend values recover automatically after symbol change without mouse move and never leave stale numbers', () => {
  const { doc, wrap } = createFakeDom();
  const chartEmitter = createEmitter();
  const widgetEmitter = createEmitter();

  let currentValues = [1, 3];
  const inst = {
    id: 'ema-1',
    indicatorId: 'ema',
    title: 'EMA',
    plots: [{ key: 'ema' }],
    paneIndex: 0,
    visible: () => true,
    setVisible: () => {},
    values: () => ({ ema: currentValues }),
    settings: () => ({ period: 20 }),
  };

  const chart = {
    ...chartEmitter,
    indicators: () => [inst],
  };
  const widget = {
    ...widgetEmitter,
    chart,
    exchange: () => 'crypto',
    interval: () => '5m',
  };

  const handle = mountIndicatorLegend(widget, { container: wrap, doc, modalContainer: doc.body });
  assert.equal(handle.element.querySelector('.il-value')?.textContent, '3');

  // Step 1: Symbol change clears data -> objects:change fires while values are empty/null
  currentValues = [null, null];
  chartEmitter.emit('objects:change', {});
  const valElAfterClear = handle.element.querySelector('.il-value');
  assert.ok(valElAfterClear, '.il-value element must still be mounted and registered when empty');
  assert.equal(valElAfterClear.textContent, '', 'stale previous symbol value must be cleared');

  // Step 2: New symbol data arrives -> widget emits data (NO mouse movement, NO manual refresh)
  currentValues = [25, 30];
  widgetEmitter.emit('data', {});
  assert.equal(handle.element.querySelector('.il-value')?.textContent, '30');

  // Step 3: Crosshair moves to an index with NaN -> stale value cleared
  currentValues = [NaN, NaN];
  chartEmitter.emit('crosshair:readout', { index: 0 });
  assert.equal(handle.element.querySelector('.il-value')?.textContent, '');

  // Step 4: chart 'data' event also updates values
  currentValues = [28, 42.5];
  chartEmitter.emit('data', {});
  assert.equal(handle.element.querySelector('.il-value')?.textContent, '42.50');

  handle.destroy();
});

test('A2-3: session VWAP resets on exchange timezone (crypto=UTC 00:00, us=NY, kr=Seoul) regardless of display timezone', () => {
  assert.equal(resolveIndicatorExchangeTimezone('crypto'), 'Etc/UTC');
  assert.equal(resolveIndicatorExchangeTimezone('spot'), 'Etc/UTC');
  assert.equal(resolveIndicatorExchangeTimezone('upbit'), 'Etc/UTC');
  assert.equal(resolveIndicatorExchangeTimezone('kr'), 'Asia/Seoul');
  assert.equal(resolveIndicatorExchangeTimezone('us'), 'America/New_York');

  // Build 48 hours of 15m bars starting 2026-01-10T00:00:00Z (192 bars)
  const startSec = Date.UTC(2026, 0, 10, 0, 0, 0) / 1000;
  const bars = [];
  for (let i = 0; i < 192; i += 1) {
    const p = 100 + i * 2;
    bars.push({
      time: startSec + i * 900,
      open: p,
      high: p + 1,
      low: p - 1,
      close: p,
      volume: 10,
    });
  }

  function findResetHoursUtc(vwapArr) {
    const resets = [];
    for (let i = 1; i < bars.length; i += 1) {
      const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
      if (Math.abs(vwapArr[i] - tp) < 1e-9) {
        resets.push(new Date(bars[i].time * 1000).toISOString());
      }
    }
    return resets;
  }

  // Baseline proof: raw openalgo-charts vwap with Asia/Seoul resets at 15:00 UTC (wrong for crypto!)
  const rawSeoul = vwap.calc(bars, { anchor: 'session', source: 'hlc3', timezone: 'Asia/Seoul' }).vwap;
  const rawSeoulResets = findResetHoursUtc(rawSeoul);
  assert.ok(rawSeoulResets.every((iso) => iso.endsWith('T15:00:00.000Z')), `expected 15:00Z resets for Seoul, got ${rawSeoulResets}`);

  // Simulate openalgo-charts IndicatorInstance with display timezone = Asia/Seoul
  const chartEmitter = createEmitter();
  const widgetEmitter = createEmitter();
  let displayTimezone = 'Asia/Seoul';
  let currentExchange = 'crypto';
  let invalidations = 0;

  const instances = [];
  const chart = {
    ...chartEmitter,
    timezone: () => displayTimezone,
    setTimezone(tz) {
      displayTimezone = tz;
      invalidations += 1;
    },
    _studies: {
      _invalidateIndicators() {
        invalidations += 1;
      },
    },
    indicators: () => instances,
    addIndicator(id, settings = {}) {
      const inst = {
        id: `${id}-${instances.length + 1}`,
        indicatorId: id,
        _settings: { anchor: 'session', source: 'hlc3', ...settings },
        _zoned: null,
        _descriptorSettings() {
          const e = displayTimezone || 'Asia/Kolkata';
          if (e === 'Asia/Kolkata') return this._settings;
          return { ...this._settings, timezone: e };
        },
      };
      instances.push(inst);
      return inst;
    },
  };

  const widget = {
    ...widgetEmitter,
    chart,
    exchange: () => currentExchange,
  };

  const tzCtrl = attachIndicatorExchangeTimezone(widget);
  const vwapInst = chart.addIndicator('vwap', { anchor: 'session', source: 'hlc3' });

  // 1. Crypto with displayTimezone = Asia/Seoul -> resets ONLY at 00:00 UTC
  const cryptoInSeoul = vwap.calc(bars, vwapInst._descriptorSettings()).vwap;
  assert.deepEqual(findResetHoursUtc(cryptoInSeoul), ['2026-01-11T00:00:00.000Z']);

  // 2. Changing display timezone to America/New_York, Etc/UTC, Asia/Kolkata keeps VWAP bit-for-bit identical
  for (const tz of ['America/New_York', 'Etc/UTC', 'Asia/Kolkata', 'Asia/Seoul']) {
    chart.setTimezone(tz);
    const computed = vwap.calc(bars, vwapInst._descriptorSettings()).vwap;
    assert.deepEqual(computed, cryptoInSeoul, `crypto VWAP must not change when display tz=${tz}`);
  }

  // 3. Switch market to US (America/New_York) -> resets at 05:00 UTC (EST midnight)
  const prevInv = invalidations;
  currentExchange = 'us';
  widgetEmitter.emit('symbol', { exchange: 'us', symbol: 'AAPL' });
  assert.ok(invalidations > prevInv, 'switching market must invalidate indicators');
  const usVwap = vwap.calc(bars, vwapInst._descriptorSettings()).vwap;
  assert.deepEqual(findResetHoursUtc(usVwap), [
    '2026-01-10T05:00:00.000Z',
    '2026-01-11T05:00:00.000Z',
  ]);

  // 4. Switch market to KR (Asia/Seoul) -> resets at 15:00 UTC (KST midnight)
  currentExchange = 'kr';
  widgetEmitter.emit('symbol', { exchange: 'kr', symbol: '005930' });
  const krVwap = vwap.calc(bars, vwapInst._descriptorSettings()).vwap;
  assert.deepEqual(findResetHoursUtc(krVwap), [
    '2026-01-10T15:00:00.000Z',
    '2026-01-11T15:00:00.000Z',
  ]);

  tzCtrl.destroy();
});

test('A2-4a: Binance USD-M futures OI attaches to cryptoBars, survives aggregate, and feeds all 3 OI indicators', async () => {
  assert.equal(resolveBinanceOpenInterestPeriod('5m'), '5m');
  assert.equal(resolveBinanceOpenInterestPeriod('D'), '1d');
  assert.equal(resolveBinanceOpenInterestPeriod('1m'), null);

  const nowSec = Math.floor(Date.now() / 900000) * 900;
  const t0 = nowSec - 900;
  const t1 = nowSec - 600;
  const t2 = nowSec - 300;

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/klines')) {
      return new Response(JSON.stringify([
        [t0 * 1000, '100', '105', '99', '104', '50'],
        [t1 * 1000, '104', '108', '103', '107', '60'],
        [t2 * 1000, '107', '110', '106', '109', '70'],
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (s.includes('/futures/data/openInterestHist')) {
      return new Response(JSON.stringify([
        { symbol: 'BTCUSDT', sumOpenInterest: '12000.5', timestamp: t0 * 1000 },
        { symbol: 'BTCUSDT', sumOpenInterest: '12500.0', timestamp: t1 * 1000 },
        { symbol: 'BTCUSDT', sumOpenInterest: '12300.25', timestamp: t2 * 1000 },
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error('Unexpected URL: ' + s);
  };

  try {
    const bars = await cryptoBars('crypto', 'BTCUSDT', '5m', t0, nowSec);
    assert.equal(bars.length, 3);
    assert.deepEqual(bars.map((b) => b.oi), [12000.5, 12500, 12300.25]);

    // Verify all 3 openalgo-charts OI indicators compute non-null values
    const oiOut = openInterest.calc(bars, {});
    assert.deepEqual(oiOut.oi, [12000.5, 12500, 12300.25]);

    const oiChgOut = openInterestChange.calc(bars, {});
    assert.deepEqual(oiChgOut.change, [null, 499.5, -199.75]);

    const oiBuildOut = openInterestBuildup.calc(bars, { unchanged: 'neutral' });
    assert.deepEqual(oiBuildOut.state, [null, 1, 3]); // price up + OI up = 1 (long buildup); price up + OI down = 3 (short covering)

    // Verify aggregate() preserves latest bar oi
    const agg = aggregate(bars, 900);
    assert.equal(agg.length, 1);
    assert.equal(agg[0].oi, 12300.25);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('A2-4b: OI fetch failure is non-fatal for cryptoBars and legend shows clear Korean notice when OI is empty', async () => {
  const nowSec = Math.floor(Date.now() / 300000) * 300;
  const t0 = nowSec - 600;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/klines')) {
      return new Response(JSON.stringify([
        [t0 * 1000, '100', '105', '99', '104', '50'],
      ]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{"code":0,"msg":"Service unavailable"}', { status: 451 });
  };
  try {
    const bars = await cryptoBars('crypto', 'ETHUSDT', '5m', t0, nowSec);
    assert.equal(bars.length, 1);
    assert.equal(bars[0].close, 104);
    assert.equal(bars[0].oi, undefined);
  } finally {
    globalThis.fetch = origFetch;
  }

  // UI notice tests
  assert.match(getOpenInterestEmptyNotice('spot', '5m').short, /선물 전용/);
  assert.match(getOpenInterestEmptyNotice('kr', '5m').short, /선물 전용/);
  assert.match(getOpenInterestEmptyNotice('crypto', '1m').short, /5분봉 이상/);
  assert.match(getOpenInterestEmptyNotice('crypto', '5m').short, /데이터 없음/);

  const { doc, wrap } = createFakeDom();
  const chartEmitter = createEmitter();
  const widgetEmitter = createEmitter();
  let market = 'spot';
  let interval = '5m';
  let oiVals = [null, null];

  const oiInst = {
    id: 'oi-1',
    indicatorId: 'open-interest',
    title: '미결제약정',
    paneIndex: 1,
    visible: () => true,
    setVisible: () => {},
    values: () => ({ oi: oiVals }),
    settings: () => ({}),
  };
  const chart = { ...chartEmitter, indicators: () => [oiInst] };
  const widget = {
    ...widgetEmitter,
    chart,
    exchange: () => market,
    interval: () => interval,
  };

  const handle = mountIndicatorLegend(widget, { container: wrap, doc, modalContainer: doc.body });
  const note = handle.element.querySelector('.il-status-note');
  assert.ok(note, 'OI indicator must show .il-status-note when empty');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /선물 전용/);

  // Switch to crypto 1m -> notice updates to 5분봉 이상 지원
  market = 'crypto';
  interval = '1m';
  widgetEmitter.emit('interval', '1m');
  assert.match(handle.element.querySelector('.il-status-note')?.textContent ?? '', /5분봉 이상/);

  // Switch to crypto 5m with real OI values -> notice hides and value displays
  interval = '5m';
  oiVals = [12000, 12500];
  widgetEmitter.emit('data', {});
  assert.equal(handle.element.querySelector('.il-status-note')?.hidden, true);
  assert.equal(handle.element.querySelector('.il-value')?.textContent, '12500');

  handle.destroy();
});
