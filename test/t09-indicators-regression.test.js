import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import 'openalgo-charts/indicators';
import { registeredIndicators } from 'openalgo-charts';
import {
  getIndicatorI18n,
  scoreIndicatorSearch,
} from '../src/indicator-i18n-catalog.js';
import { mountKoreanIndicatorPicker } from '../src/desk-indicators.js';
import { mountIndicatorLegend } from '../src/indicator-legend.js';
import {
  binanceFuturesOpenInterest,
  mergeOpenInterestIntoBars,
} from '../feeds/public-prices.mjs';
import { createMarketFeed } from '../src/market-data.js';

function createMockElement(tag, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  let text = '';
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children,
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    value: '',
    title: '',
    tabIndex: 0,
    _classSet: new Set(),
    get className() {
      return Array.from(this._classSet).join(' ');
    },
    set className(val) {
      this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
    },
    classList: {
      add(...cls) { cls.forEach((c) => el._classSet.add(c)); },
      remove(...cls) { cls.forEach((c) => el._classSet.delete(c)); },
      toggle(c, force) {
        const on = force === undefined ? !el._classSet.has(c) : Boolean(force);
        if (on) el._classSet.add(c); else el._classSet.delete(c);
        return on;
      },
      contains(c) { return el._classSet.has(c); },
    },
    get textContent() {
      if (children.length === 0) return text;
      return text + children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      children.length = 0;
      text = String(val ?? '');
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'class') el.className = String(v);
      if (k === 'hidden') el.hidden = true;
      if (k.startsWith('data-')) {
        const dk = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        el.dataset[dk] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') el.hidden = false;
    },
    hasAttribute(k) { return attrs.has(k); },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== el) {
        child.parentNode.removeChild(child);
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
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    contains(node) {
      if (node === el) return true;
      return children.some((c) => c.contains?.(node));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, ev = {}) {
      const event = {
        type,
        target: el,
        preventDefault() {},
        stopPropagation() {},
        ...ev,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
      return event;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (matchesSimpleSelector(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    focus() {},
    scrollIntoView() {},
  };
  return el;
}

function matchesSimpleSelector(el, sel) {
  if (!sel) return false;
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('style[')) {
    const attr = sel.slice(6, -1);
    return el.tagName === 'STYLE' && el.hasAttribute(attr);
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function createMockDoc() {
  const doc = {
    head: null,
    body: null,
    listeners: new Map(),
    createElement(tag) {
      return createMockElement(tag, doc);
    },
    addEventListener(type, fn) {
      if (!doc.listeners.has(type)) doc.listeners.set(type, new Set());
      doc.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      doc.listeners.get(type)?.delete(fn);
    },
  };
  doc.head = createMockElement('head', doc);
  doc.body = createMockElement('body', doc);
  return doc;
}

describe('T09-1: 지표 검색 결과 일치도 순 정렬 (desk-indicators.js)', () => {
  it('rsi, macd, ema, volume 검색 시 정확히 일치하는 지표가 첫 줄에 온다', () => {
    const doc = createMockDoc();
    const chart = {
      indicators: () => [],
      addIndicator: (id) => ({ id: `${id}-1`, indicatorId: id, name: id }),
      removeIndicator: () => {},
      on: () => () => {},
    };
    const handle = mountKoreanIndicatorPicker({ chart, document: doc });
    const search = handle.el.querySelector('.md-ind-picker__search');
    assert.ok(search, 'search input should exist');

    const cases = [
      { query: 'rsi', expectedFirst: 'rsi', forbiddenFirst: 'alphatrend' },
      { query: 'macd', expectedFirst: 'macd', forbiddenFirst: 'ppo' },
      { query: 'ema', expectedFirst: 'ema', forbiddenFirst: 'tema' },
      { query: 'volume', expectedFirst: 'volume', forbiddenFirst: 'pvt' },
    ];

    for (const { query, expectedFirst, forbiddenFirst } of cases) {
      search.value = query;
      search.dispatchEvent('input');
      const rows = handle.el.querySelectorAll('.md-ind-picker__row');
      assert.ok(rows.length > 0, `expected rows for "${query}"`);
      const firstId = rows[0].getAttribute('data-id');
      assert.notEqual(firstId, forbiddenFirst, `"${query}" first row must not be ${forbiddenFirst}`);
      assert.equal(firstId, expectedFirst, `"${query}" first row should be ${expectedFirst}, got ${firstId}`);
    }

    // Korean & Choseong search remain accurate
    search.value = '볼린저';
    search.dispatchEvent('input');
    assert.equal(handle.el.querySelectorAll('.md-ind-picker__row')[0].getAttribute('data-id'), 'bollinger');

    search.value = 'ㅇㅁㄱㅎㅍ';
    search.dispatchEvent('input');
    const ichimokuRows = handle.el.querySelectorAll('.md-ind-picker__row');
    assert.ok(ichimokuRows.some((r) => r.getAttribute('data-id') === 'ichimoku'));

    // Empty query restores category grouping
    search.value = '';
    search.dispatchEvent('input');
    const heads = handle.el.querySelectorAll('.oac-head').map((h) => h.textContent);
    assert.ok(heads.some((h) => h.startsWith('추세')));
    assert.ok(heads.some((h) => h.startsWith('모멘텀')));

    handle.close();
  });

  it('scoreIndicatorSearch는 정확 일치 > 접두 일치 > 설명 일치 순으로 점수를 매긴다', () => {
    const all = registeredIndicators().map((ind) => ({
      raw: ind,
      id: ind.id,
      ...getIndicatorI18n(ind.id, ind.name, ind.category),
    }));
    const rsi = all.find((x) => x.id === 'rsi');
    const alpha = all.find((x) => x.id === 'alphatrend');
    assert.ok(rsi && alpha);
    const sRsi = scoreIndicatorSearch(rsi, 'rsi', [rsi.raw.name, rsi.raw.category]);
    const sAlpha = scoreIndicatorSearch(alpha, 'rsi', [alpha.raw.name, alpha.raw.category]);
    assert.ok(sRsi > sAlpha, `expected rsi (${sRsi}) > alphatrend (${sAlpha})`);
  });
});

describe('T09-2 & T09-3: 별도 pane 범례 배치 및 4분할 전환 시 캔버스 범례 영구 억제', () => {
  function makeChartWithPanes(doc, { usePaneElement = true } = {}) {
    const listeners = new Map();
    const pane0El = createMockElement('div', doc);
    const pane1El = createMockElement('div', doc);
    const pane2El = createMockElement('div', doc);

    const makeCanvasLegend = () => {
      let suppressed = false;
      let opts = { visible: true };
      return {
        setSuppressed(v) { suppressed = Boolean(v); },
        isSuppressed() { return suppressed; },
        setOptions(patch) { opts = { ...opts, ...patch }; },
        options() { return { ...opts }; },
        // Simulates openalgo-charts PaneLegend.draw() check:
        wouldDraw() { return !suppressed && opts.visible !== false; },
      };
    };

    const emaLegend = makeCanvasLegend();
    const rsiLegend = makeCanvasLegend();
    const macdLegend = makeCanvasLegend();

    const instances = [
      {
        id: 'ind-ema',
        indicatorId: 'ema',
        name: 'EMA',
        paneIndex: () => 0,
        visible: () => true,
        settings: () => ({ length: 20 }),
        legend: () => emaLegend,
        policy: () => ({ configurable: true, removable: true }),
      },
      {
        id: 'ind-rsi',
        indicatorId: 'rsi',
        name: 'RSI',
        paneIndex: () => 1,
        visible: () => true,
        settings: () => ({ length: 14 }),
        legend: () => rsiLegend,
        policy: () => ({ configurable: true, removable: true }),
      },
      {
        id: 'ind-macd',
        indicatorId: 'macd',
        name: 'MACD',
        paneIndex: () => 2,
        visible: () => true,
        settings: () => ({ fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 }),
        legend: () => macdLegend,
        policy: () => ({ configurable: true, removable: true }),
      },
    ];

    const chart = {
      indicators: () => instances,
      primaryPaneIndex: () => 0,
      paneCount: () => 3,
      panes: () => (usePaneElement
        ? [{ element: pane0El }, { element: pane1El }, { element: pane2El }]
        : [{}, {}, {}]),
      plotRect: (idx) => ({ left: 0, top: idx * 200, width: 800, height: 180 }),
      on(evt, fn) {
        if (!listeners.has(evt)) listeners.set(evt, new Set());
        listeners.get(evt).add(fn);
        return () => listeners.get(evt)?.delete(fn);
      },
      emit(evt, payload) {
        for (const fn of [...(listeners.get(evt) || [])]) fn(payload);
      },
    };

    return { chart, pane0El, pane1El, pane2El, legends: { emaLegend, rsiLegend, macdLegend } };
  }

  it('T09-2a: 별도 pane 지표(RSI, MACD) 범례는 가격 창(pane 0)이 아니라 각 pane.element에 배치된다', () => {
    const doc = createMockDoc();
    const container = createMockElement('div', doc);
    const { chart, pane1El, pane2El } = makeChartWithPanes(doc, { usePaneElement: true });

    const handle = mountIndicatorLegend({ chart, interval: () => '5m' }, { container, doc });

    const priceRows = handle.element.querySelectorAll('.il-row');
    assert.equal(priceRows.length, 1, 'price pane legend should only contain pane 0 indicator');
    assert.equal(priceRows[0].getAttribute('data-indicator-id'), 'ind-ema');

    const pane1Rows = pane1El.querySelectorAll('.il-row');
    assert.equal(pane1Rows.length, 1, 'pane 1 should contain RSI legend row');
    assert.equal(pane1Rows[0].getAttribute('data-indicator-id'), 'ind-rsi');

    const pane2Rows = pane2El.querySelectorAll('.il-row');
    assert.equal(pane2Rows.length, 1, 'pane 2 should contain MACD legend row');
    assert.equal(pane2Rows[0].getAttribute('data-indicator-id'), 'ind-macd');

    handle.destroy();
    assert.equal(pane1El.children.length, 0, 'destroy should clean up pane 1 legend container');
    assert.equal(pane2El.children.length, 0, 'destroy should clean up pane 2 legend container');
  });

  it('T09-2b: pane.element가 없을 때 plotRect(paneIndex) 좌표로 별도 범례를 배치한다', () => {
    const doc = createMockDoc();
    const container = createMockElement('div', doc);
    const { chart } = makeChartWithPanes(doc, { usePaneElement: false });

    const handle = mountIndicatorLegend({ chart, interval: () => '5m' }, { container, doc });

    const priceRows = handle.element.querySelectorAll('.il-row');
    assert.equal(priceRows.length, 1);
    assert.equal(priceRows[0].getAttribute('data-indicator-id'), 'ind-ema');

    const subpanes = container.querySelectorAll('.il-legend--pane');
    assert.equal(subpanes.length, 2);
    assert.equal(subpanes[0].style.top, '206px');
    assert.equal(subpanes[1].style.top, '406px');

    handle.destroy();
    assert.equal(container.querySelectorAll('.il-legend--pane').length, 0);
  });

  it('T09-3: 4분할/리사이즈 중 _restackLegends가 setSuppressed(false)로 덮어써도 기본 캔버스 범례가 다시 그려지지 않는다', () => {
    const doc = createMockDoc();
    const container = createMockElement('div', doc);
    const { chart, legends } = makeChartWithPanes(doc, { usePaneElement: true });

    const handle = mountIndicatorLegend({ chart, interval: () => '5m' }, { container, doc });

    for (const lg of Object.values(legends)) {
      assert.equal(lg.options().visible, false);
      assert.equal(lg.isSuppressed(), true);
      assert.equal(lg.wouldDraw(), false);
    }

    // Simulate openalgo-charts _restackLegends() resetting setSuppressed(false) during 4-split layout change
    for (const lg of Object.values(legends)) {
      lg.setSuppressed(false);
      assert.equal(lg.wouldDraw(), false, 'visible:false must keep canvas legend hidden even after setSuppressed(false)');
    }

    // Resize re-asserts suppression as well
    chart.emit('resize', {});
    for (const lg of Object.values(legends)) {
      assert.equal(lg.isSuppressed(), true);
      assert.equal(lg.options().visible, false);
    }

    // Destroy restores canvas legend visibility
    handle.destroy();
    for (const lg of Object.values(legends)) {
      assert.equal(lg.options().visible, true);
      assert.equal(lg.isSuppressed(), false);
    }
  });
});

describe('T09-4: OI 페이지네이션 및 실시간 봉 갱신 시 oi 보존', () => {
  it('binanceFuturesOpenInterest는 500건 초과 구간을 여러 페이지로 조회해 공백 없이 병합한다', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const alignedEnd = Math.floor(nowSec / 300) * 300;
    const totalBars = 1200; // 1200 * 5m = 100 hours > 500 limit
    const alignedStart = alignedEnd - (totalBars - 1) * 300;

    // Build mock 1200 OI rows on the server
    const allServerRows = [];
    for (let i = 0; i < totalBars; i++) {
      const tSec = alignedStart + i * 300;
      allServerRows.push({
        timestamp: tSec * 1000,
        sumOpenInterest: String(50000 + i),
      });
    }

    const calls = [];
    const fetchJson = async (url) => {
      const u = new URL(url);
      const st = Number(u.searchParams.get('startTime'));
      const et = Number(u.searchParams.get('endTime'));
      const lim = Number(u.searchParams.get('limit'));
      calls.push({ st, et, lim });
      return allServerRows.filter((r) => r.timestamp >= st && r.timestamp <= et).slice(0, lim);
    };

    const rows = await binanceFuturesOpenInterest('BTCUSDT', '5m', alignedStart, alignedEnd, { fetchJson });
    assert.ok(calls.length >= 3, `expected >=3 paginated requests for 1200 bars, got ${calls.length}`);
    assert.ok(calls.length <= 8, `requests must be capped to stay within Binance weight limit, got ${calls.length}`);
    assert.equal(rows.length, totalBars, `expected all ${totalBars} OI rows without gaps, got ${rows.length}`);

    const bars = allServerRows.map((r, i) => ({
      time: r.timestamp / 1000,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
      volume: 10 + i,
    }));
    mergeOpenInterestIntoBars(bars, rows, 300);
    const missing = bars.filter((b) => !Number.isFinite(b.oi));
    assert.equal(missing.length, 0, 'all 1200 bars should have finite oi');
    assert.equal(bars[0].oi, 50000);
    assert.equal(bars[bars.length - 1].oi, 50000 + totalBars - 1);
  });

  it('createMarketFeed 실시간 봉 갱신(barUpdate/tick)이 기존 봉의 oi를 지우지 않는다', async () => {
    let footprintHandler = null;
    const barTime = 1_700_000_100; // aligned to 300s
    const mockClient = {
      async getBars() {
        return {
          bars: [
            { time: barTime - 300, open: 100, high: 102, low: 99, close: 101, volume: 10, oi: 77000 },
            { time: barTime, open: 101, high: 103, low: 100, close: 102, volume: 12, oi: 78500 },
          ],
          source: 'binance-futures',
          tick: 0.1,
        };
      },
      subscribeFootprint(_req, handlers) {
        footprintHandler = handlers;
        return { close() {} };
      },
      cancelBackfill() {},
    };

    const published = [];
    const feed = createMarketFeed({
      client: mockClient,
      useEngineFootprint: true,
      shouldBackfill: () => false,
    });

    const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' };
    const bars = await feed.getBars({ ...req, from: barTime - 600, to: barTime + 300 });
    assert.equal(bars[1].oi, 78500);

    const unsub = feed.subscribeBars(req, (bar) => published.push(bar), { seedFrom: bars[1] });
    assert.ok(footprintHandler, 'footprint stream should be subscribed');

    // Realtime barUpdate on the same bar WITHOUT oi field must preserve oi = 78500
    footprintHandler.onFootprint({
      barUpdate: {
        bar: { time: barTime, open: 101, high: 105, low: 100, close: 104, volume: 25 },
        provisional: true,
      },
    });
    assert.equal(published.length, 1);
    assert.equal(published[0].close, 104);
    assert.equal(published[0].oi, 78500, 'live barUpdate must preserve existing oi on the same bar');

    // Realtime barUpdate for a brand-new bar without oi must NOT fabricate fake oi
    footprintHandler.onFootprint({
      barUpdate: {
        bar: { time: barTime + 300, open: 104, high: 106, low: 104, close: 105, volume: 5 },
        provisional: true,
      },
    });
    assert.equal(published.length, 2);
    assert.equal(published[1].oi, undefined, 'new bar without fetched oi must not fabricate oi');

    unsub();
  });

  it('createMarketFeed 틱 기반 실시간 봉 갱신(candles.onTick)도 기존 봉의 oi를 지우지 않는다', async () => {
    let tradeHandler = null;
    const barTime = 1_700_000_400; // aligned to 300s
    const mockClient = {
      async getBars() {
        return {
          bars: [
            { time: barTime, open: 200, high: 202, low: 199, close: 201, volume: 15, oi: 91234 },
          ],
          source: 'binance-futures',
          tick: 0.1,
        };
      },
      subscribeTrades(_req, handlers) {
        tradeHandler = handlers;
        return { close() {} };
      },
      async getTrades() {
        return { trades: [] };
      },
    };

    const published = [];
    const feed = createMarketFeed({
      client: mockClient,
      useEngineFootprint: false,
      onFootprints() {},
      shouldBackfill: () => false,
    });

    const req = { exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' };
    const bars = await feed.getBars({ ...req, from: barTime - 300, to: barTime + 300 });
    const unsub = feed.subscribeBars(req, (bar) => published.push(bar), { seedFrom: bars[0] });
    assert.ok(tradeHandler, 'trade stream should be subscribed');

    tradeHandler.onTrades([{ time: barTime + 10, price: 205, qty: 2, id: 1 }]);
    assert.ok(published.length >= 1, 'tick should publish updated bar');
    assert.equal(published[0].close, 205);
    assert.equal(published[0].oi, 91234, 'tick update must preserve existing oi on the same bar');

    unsub();
  });
});

describe('T09-5: 설정창 Overbought/Oversold/Background 한국어 번역', () => {
  it('src/chart-workspace.js CHART_LABELS에 Overbought/Oversold/Background 및 주요 지표 설정 한글 라벨이 정의되어 있다', () => {
    const src = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
    const required = [
      ["Overbought", "과매수"],
      ["Oversold", "과매도"],
      ["Background", "배경"],
      ["Overbought 1", "과매수 1"],
      ["Oversold 1", "과매도 1"],
      ["Overbought Line", "과매수선"],
      ["Oversold Line", "과매도선"],
      ["Middle Background", "중앙 배경"],
      ["Length", "기간"],
      ["Timeframe", "시간프레임"],
      ["Opacity", "투명도"],
      ["Thickness", "굵기"],
      ["Plot style", "표시 스타일"],
    ];
    for (const [en, ko] of required) {
      const re = new RegExp(`(?:'${en}'|${en}):\\s*'${ko}'`);
      assert.match(src, re, `CHART_LABELS should map "${en}" -> "${ko}"`);
    }
    // Also confirm layout handler refreshes indicatorLegend for 4-split suppression
    assert.match(src, /state\.indicatorLegend\?\.refresh\?\.\(\)/);
  });
});
