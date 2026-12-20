import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createMarketFeed } from '../src/market-data.js';
import { createTpoController } from '../src/tpo.js';
import { createLiquidityHeatmapController } from '../src/liquidity-heatmap.js';
import { mountHeatmapPro } from '../src/heatmap-pro/adapter.js';
import { mountSplitChart } from '../src/split-chart.js';

function createMockWsClass(instances) {
  return class MockWs {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWs.OPEN;
      this.closed = false;
      this._listeners = new Map();
      instances.push(this);
      queueMicrotask(() => {
        if (!this.closed) this._emit('open', {});
      });
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    _emit(type, ev) {
      const handler = this['on' + type];
      if (typeof handler === 'function') handler(ev);
      for (const cb of [...(this._listeners.get(type) ?? [])]) cb(ev);
    }
    send() {}
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = MockWs.CLOSED;
      this._emit('close', { code: 1000 });
    }
  };
}

test('V04-1: repeated crypto symbol switching with heatmap on/off leaks 0 localOrderbook WebSockets and 0 interval timers', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'v04-localbook-leak-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-12-05T00:00:00.000Z',
    kr: [],
    us: [],
    crypto: [],
  }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const wsInstances = [];
  const MockWs = createMockWsClass(wsInstances);
  const liveIntervals = new Set();
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  t.mock.method(globalThis, 'setInterval', (...args) => {
    const id = realSetInterval(...args);
    liveIntervals.add(id);
    return id;
  });
  t.mock.method(globalThis, 'clearInterval', id => {
    liveIntervals.delete(id);
    return realClearInterval(id);
  });
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/depth')) {
      return Response.json({
        lastUpdateId: 10,
        bids: [['50000.0', '2.0'], ['49999.0', '3.0']],
        asks: [['50001.0', '2.5'], ['50002.0', '4.0']],
      });
    }
    return Response.json([]);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 600000,
    historyPollMs: 600000,
    enableLocalOrderbook: true,
    enableWatchlistDepthRecorder: false,
    WebSocket: MockWs,
  });
  t.after(async () => {
    await engine.close();
  });

  const baselineIntervals = liveIntervals.size;
  const symbols = Array.from({ length: 20 }, (_, i) => `V04S${String(i).padStart(2, '0')}USDT`);

  for (const sym of symbols) {
    const sub = engine.subscribe('heatmap', { market: 'crypto', symbol: sym }, () => {});
    await new Promise(r => setTimeout(r, 10));
    sub.close();
  }

  await new Promise(r => setTimeout(r, 20));
  const openWsCount = wsInstances.filter(ws => !ws.closed).length;
  assert.equal(openWsCount, 0, 'all unsubscribed localOrderbook and tradeHub WebSockets must be closed');
  assert.equal(liveIntervals.size - baselineIntervals, 0, 'all 250ms localOrderbook snapshot timers must be cleared');
});

test('V04-2: createLocalOrderbook.stop() clears internal bids/asks Maps', async t => {
  const wsInstances = [];
  const MockWs = createMockWsClass(wsInstances);
  const book = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 0,
    WebSocketImpl: MockWs,
    fetchImpl: async () => Response.json({
      lastUpdateId: 100,
      bids: [['50000', '1.5'], ['49990', '2.5']],
      asks: [['50010', '1.2'], ['50020', '3.1']],
    }),
  });
  t.after(() => book.stop());

  book.start();
  await new Promise(r => setTimeout(r, 25));
  wsInstances[0]?._emit('message', {
    data: JSON.stringify({ U: 100, u: 101, pu: 100, b: [['50000', '2.0']], a: [['50010', '1.0']] }),
  });
  await new Promise(r => setTimeout(r, 25));
  const snapBefore = book.getSnapshot();
  assert.ok(snapBefore.bids.length > 0 && snapBefore.asks.length > 0);

  book.stop();
  const snapAfter = book.getSnapshot();
  assert.equal(snapAfter.bids.length, 0);
  assert.equal(snapAfter.asks.length, 0);
});

test('V04-3: mountSplitChart destroy() removes all primary/chart/document listeners, cancels rAF, and clears onchange', () => {
  const makeEl = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    hidden: false,
    value: '1x1',
    checked: false,
    options: [{ value: '1x1' }, { value: '1x2' }, { value: '2x2' }],
    children: [],
    setAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    after() {},
    remove() {},
    querySelector() { return this._input; },
  });

  const layoutEl = makeEl('select');
  const gridEl = makeEl('div');
  const timeLabelEl = makeEl('label');
  timeLabelEl._input = makeEl('input');

  const docListeners = new Map();
  const prevDoc = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const prevOption = globalThis.Option;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const store = new Map();
  const pendingRafs = new Map();
  let nextRafId = 1;

  globalThis.document = {
    hidden: false,
    getElementById(id) {
      if (id === 'chart-layout') return layoutEl;
      if (id === 'chart-grid') return gridEl;
      if (id === 'chart-time-link') return timeLabelEl;
      return null;
    },
    createElement(tag) { return makeEl(tag); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  globalThis.requestAnimationFrame = cb => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = id => {
    pendingRafs.delete(id);
  };

  try {
    const primaryListeners = new Map();
    const chartListeners = new Map();
    const addListener = (map, evt, fn) => {
      if (!map.has(evt)) map.set(evt, new Set());
      map.get(evt).add(fn);
      return () => map.get(evt)?.delete(fn);
    };
    const countListeners = map => [...map.values()].reduce((sum, s) => sum + s.size, 0);

    const primary = {
      exchange: () => 'crypto',
      symbol: () => 'BTCUSDT',
      interval: () => '5m',
      on: (evt, fn) => addListener(primaryListeners, evt, fn),
      chart: {
        timezone: () => 'Asia/Seoul',
        theme: () => ({}),
        dataLayer: {},
        panes: () => [],
        getVisibleLogicalRange: () => null,
        setVisibleLogicalRange() {},
        resize() {},
        on: (evt, fn) => addListener(chartListeners, evt, fn),
      },
    };

    for (let i = 0; i < 15; i++) {
      layoutEl.value = '1x1';
      const sc = mountSplitChart(primary);
      sc.setLayout();
      sc.destroy();
    }

    assert.equal(countListeners(primaryListeners), 0, 'primary listeners must not leak');
    assert.equal(countListeners(chartListeners), 0, 'chart listeners must not leak');
    assert.equal(countListeners(docListeners), 0, 'document listeners must not leak');
    assert.equal(pendingRafs.size, 0, 'pending resize rAF must be cancelled on destroy');
    assert.equal(layoutEl.onchange, null, 'layout.onchange must be cleared');
    assert.equal(timeLabelEl._input.onchange, null, 'timeLink.onchange must be cleared');
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
    globalThis.Option = prevOption;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});

test('V04-4: createMarketFeed.stop(), createTpoController.clear(), LiquidityHeatmapPrimitive.destroy(), and mountHeatmapPro.destroy() release retained memory', async () => {
  // 1. createMarketFeed.stop() releases rawTicks
  const mockClient = {
    async getBars() { return { bars: [], source: 'mock', tick: 0.1 }; },
    subscribeTrades(_req, cbs) {
      queueMicrotask(() => {
        const items = Array.from({ length: 1000 }, (_, i) => ({
          id: i + 1,
          time: 1700000000 + Math.floor(i / 5),
          price: 50000 + (i % 20) * 0.1,
          qty: 1,
          side: i % 2 === 0 ? 'bid' : 'ask',
        }));
        cbs.onTrades?.(items, {});
      });
      return { close() {} };
    },
  };
  const feed = createMarketFeed({ client: mockClient, useEngineFootprint: false, onFootprints() {} });
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' });
  const unsub = feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' }, () => {});
  await new Promise(r => setTimeout(r, 20));
  assert.equal(feed.getRawTicks().length, 1000);
  unsub();
  feed.stop();
  assert.equal(feed.getRawTicks().length, 0);

  // 2. createTpoController.clear() frees _lastResult and _primitive._calcMeta while setEnabled(false) preserves session count
  const tpo = createTpoController({ session: '4h', blockMinutes: 30, enabled: true });
  const bars = Array.from({ length: 200 }, (_, i) => ({
    time: 1700000000 + i * 300,
    open: 50000 + (i % 10),
    high: 50020 + (i % 10),
    low: 49990 + (i % 10),
    close: 50005 + (i % 10),
    volume: 10,
  }));
  tpo.compute(bars);
  assert.ok(tpo.getSessionCount() > 0);
  tpo.setEnabled(false);
  assert.ok(tpo.getSessionCount() > 0, 'setEnabled(false) preserves existing contract');
  tpo.clear();
  assert.equal(tpo.getResult(), null);
  assert.equal(tpo.getSessionCount(), 0);
  assert.equal(tpo.getPrimitive()._calcMeta, null);

  // 3. LiquidityHeatmapPrimitive.clear() / destroy() releases _subpanelSurface
  const hm = createLiquidityHeatmapController({ field: true });
  hm.primitive._subpanelSurface = { width: 800, height: 100 };
  hm.clear();
  assert.equal(hm.primitive._subpanelSurface, null);
  hm.primitive._subpanelSurface = { width: 800, height: 100 };
  hm.destroy();
  assert.equal(hm.primitive._subpanelSurface, null);

  // 4. mountHeatmapPro.destroy() clears closure Maps/Sets and renderer buffers
  const makeMockCanvas = () => ({
    width: 800,
    height: 400,
    style: {},
    getContext: type => (type === '2d' ? {
      save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, fill() {},
      setTransform() {}, scale() {}, clip() {}, rect() {}, arc() {}, fillText() {},
      measureText: () => ({ width: 20 }), setLineDash() {},
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData() {}, drawImage() {},
    } : null),
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 400 }),
  });
  const pro = mountHeatmapPro({
    clientWidth: 800,
    clientHeight: 400,
    style: {},
    ownerDocument: { createElement: () => makeMockCanvas() },
    appendChild() {},
    removeChild() {},
  }, { bucket: 1, showControls: false });
  pro.ingestTrades(
    Array.from({ length: 500 }, (_, i) => ({
      id: `tr-${i}`,
      t: 1700000000000 + i * 100,
      price: 50000 + (i % 50),
      qty: 1,
      side: i % 2 === 0 ? 'buy' : 'sell',
    })),
    { bucket: 1 },
  );
  assert.ok(pro.getTradeCount() > 0);
  pro.destroy();
  assert.equal(pro.getTradeCount(), 0);
  assert.equal(pro.getCvdCount(), 0);
});

test('V04-5: chart-workspace toggle OFF and destroy paths cancel timers/rAF and release TPO/footprint buffers', () => {
  const src = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.match(src, /let layoutRafHandle = null;/);
  assert.match(src, /cancelScheduledFrame\(layoutRafHandle\)/);
  assert.match(src, /state\.tpoController\?\.clear\?\.\(\)/);
  assert.match(src, /state\.tpoSourceBars = \[\];/);
  assert.match(src, /state\.estimator\?\.destroy\?\.\(\)/);
});
