import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';
import { createChartWorkspace } from '../src/chart-workspace.js';
import { createLiquidityHeatmapController } from '../src/liquidity-heatmap.js';
import { createMarketFeed } from '../src/market-data.js';
import { footprintBatch } from '../feeds/order-history.mjs';

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
  };
}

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

test('R11-1: createChartWorkspace symbol switch clears rawTickCache, cancels viewportTimer/estimator, and aborts in-flight getHeatmapHistory', async t => {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const liveTimeouts = new Map();
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const id = origSetTimeout((...cbArgs) => {
      liveTimeouts.delete(id);
      return fn(...cbArgs);
    }, ms, ...args);
    liveTimeouts.set(id, ms);
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => {
    liveTimeouts.delete(id);
    return origClearTimeout(id);
  });

  const widgetListeners = new Map();
  const chartListeners = new Map();
  const on = (map, evt, fn) => {
    if (!map.has(evt)) map.set(evt, new Set());
    map.get(evt).add(fn);
    return () => map.get(evt)?.delete(fn);
  };
  let curEx = 'crypto';
  let curSym = 'BTCUSDT';
  const curInt = '5m';
  let curBars = [];

  const chart = {
    isDestroyed: false,
    on: (e, fn) => on(chartListeners, e, fn),
    off: (e, fn) => chartListeners.get(e)?.delete(fn),
    addPrimitive: p => p?.attached?.({ requestUpdate() {} }),
    removePrimitive: p => p?.detached?.(),
    indicators: () => [],
    panes: () => [{ height: 500 }],
    primaryPaneIndex: () => 0,
    paneSize: () => ({ width: 1000, height: 500 }),
    timezone: () => 'Asia/Seoul',
    setTimezone() {},
    timeScale: () => ({
      barSpacing: 12,
      setBarSpacing() {},
      visibleLogicalRange: () => ({ from: 0, to: 100 }),
      visibleRange: () => ({ from: 1700000000, to: 1700003000 }),
    }),
    getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
    setVisibleLogicalRange() {},
    invalidate() {},
  };

  const widget = {
    isDestroyed: false,
    chart,
    series: {
      priceScale: () => ({
        options: { minMove: 0.1, marginBottom: 0.1 },
        setOptions() {},
        range: () => ({ min: 90, max: 110 }),
      }),
      getData: () => curBars,
      style: () => ({}),
      setStyle() {},
    },
    exchange: () => curEx,
    symbol: () => curSym,
    interval: () => curInt,
    setSymbol(sym, ex) {
      curSym = sym;
      if (ex) curEx = ex;
      for (const fn of [...(widgetListeners.get('symbol') ?? [])]) fn();
    },
    on: (e, fn) => on(widgetListeners, e, fn),
    emitData(nextBars) {
      curBars = nextBars;
      for (const fn of [...(widgetListeners.get('data') ?? [])]) fn({ bars: nextBars });
    },
  };

  let hmHistCalls = 0;
  let hmHistAborted = 0;
  let hmSubsOpen = 0;
  let fpSubsOpen = 0;

  const ws = createChartWorkspace({
    container: {},
    storage: makeMemoryStorage(),
    workspaceStorage: {
      load: async () => ({ workspaces: [] }),
      save: async () => {},
      remove: async () => {},
      openWorkspace: async () => null,
      rename: async () => {},
      exportDocument: async () => '{}',
      importDocument: async () => ({}),
    },
    createGrid: (_c, opts) => {
      opts.feed({ id: 'c1' });
      return {
        isDestroyed: false,
        ready: Promise.resolve(),
        cells: () => [{ id: 'c1', widget, element: null }],
        active: () => ({ id: 'c1', widget, element: null }),
        layout: () => ({ rows: 1, columns: 1, preset: '1x1', rowWeights: [1], columnWeights: [1] }),
        linkOptions: () => ({}),
        getWorkspace: () => ({ cells: [] }),
        on: () => () => {},
        destroy() {},
      };
    },
    client: {
      async getBars() {
        return { bars: [], source: 'mock', tick: 0.1 };
      },
      async footprintKlines() {
        throw new Error('429');
      },
      async backfillFootprint() {
        return { state: 'completed', bars: [] };
      },
      cancelBackfill() {},
      async getHeatmapHistory(_params, opts) {
        hmHistCalls += 1;
        opts?.signal?.addEventListener('abort', () => { hmHistAborted += 1; }, { once: true });
        await new Promise(r => origSetTimeout(r, 25));
        return { columns: [] };
      },
      subscribeHeatmap() {
        hmSubsOpen += 1;
        return { close() { hmSubsOpen -= 1; } };
      },
      subscribeFootprint() {
        fpSubsOpen += 1;
        return { close() { fpSubsOpen -= 1; } };
      },
    },
  });
  t.after(() => ws.destroy());

  await ws.ready;
  ws.toggleFootprint(true);
  ws.toggleHeatmapOverlay(true);

  const bars = Array.from({ length: 50 }, (_, i) => ({
    time: 1700000000 + i * 300,
    open: 100,
    high: 102,
    low: 98,
    close: 101,
    volume: 50,
    rawTicks: [{ time: 1700000000 + i * 300, price: 100, qty: 1, side: 'ask' }],
  }));

  ws.setFootprintOptions({ aggPeriodSec: 60 });
  widget.setSymbol('SYM00USDT', 'crypto');
  widget.emitData(bars);
  await new Promise(r => origSetTimeout(r, 5));
  const st = ws.activeCell().state;
  st.rawTickCache.setBars(bars);
  assert.equal(st.rawTickCache.size(), 50);

  ws.setFootprintOptions({ aggPeriodSec: 0 });
  for (let i = 1; i <= 15; i += 1) {
    widget.setSymbol(`SYM${String(i).padStart(2, '0')}USDT`, 'crypto');
    widget.emitData(bars);
    for (const fn of [...(chartListeners.get('pan') ?? [])]) fn();
    await new Promise(r => origSetTimeout(r, 2));
  }

  // Switch to US symbol before any new data arrives
  widget.setSymbol('AAPL', 'us');

  assert.equal(st.rawTickCache.size(), 0, 'rawTickCache must be cleared on symbol switch');
  assert.equal(st.estimator, null, 'estimator (and its retryTimer) must be destroyed on symbol switch');
  assert.equal(st.viewportTimer, null, 'viewportTimer must be cancelled on symbol switch');
  assert.equal(hmSubsOpen, 1, 'exactly 1 active heatmap subscription should remain open');
  assert.equal(fpSubsOpen, 0, 'no leaked footprint subscriptions');
  assert.ok(hmHistAborted >= hmHistCalls - 2, `stale getHeatmapHistory calls must be aborted (${hmHistAborted}/${hmHistCalls})`);

  const remainingNonImmediateTimers = [...liveTimeouts.values()].filter(ms => ms > 50);
  assert.deepEqual(remainingNonImmediateTimers, [], 'no orphaned 400ms viewportTimer or 15050ms retryTimer may remain');
});

test('R11-2: LiquidityHeatmapPrimitive clear() and detached() release offscreen/field/imageData surfaces', () => {
  const hm = createLiquidityHeatmapController({ field: true });
  hm.primitive._offscreenSurface = { width: 1000, height: 600 };
  hm.primitive._fieldSurface = { width: 1000, height: 600 };
  hm.primitive._imageDataCache = { width: 1000, height: 600 };
  hm.primitive._subpanelSurface = { width: 1000, height: 100 };

  hm.clear();
  assert.equal(hm.primitive._offscreenSurface, null);
  assert.equal(hm.primitive._fieldSurface, null);
  assert.equal(hm.primitive._imageDataCache, null);
  assert.equal(hm.primitive._subpanelSurface, null);

  hm.primitive._offscreenSurface = { width: 1000, height: 600 };
  hm.primitive._fieldSurface = { width: 1000, height: 600 };
  hm.primitive._imageDataCache = { width: 1000, height: 600 };
  hm.primitive._subpanelSurface = { width: 1000, height: 100 };

  hm.primitive.detached();
  assert.equal(hm.primitive._offscreenSurface, null);
  assert.equal(hm.primitive._fieldSurface, null);
  assert.equal(hm.primitive._imageDataCache, null);
  assert.equal(hm.primitive._subpanelSurface, null);
});

test('R11-3: engine heatmapWatchlist eviction prunes idle localOrderbooks/WebSockets/timers and tradesHub detaches listeners', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'r11-engine-prune-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({ fetchedAt: '2026-12-05T00:00:00.000Z', kr: [], us: [], crypto: [] }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const wsInstances = [];
  const MockWs = createMockWsClass(wsInstances);
  const origGlobalWs = globalThis.WebSocket;
  globalThis.WebSocket = MockWs;
  t.after(() => {
    globalThis.WebSocket = origGlobalWs;
  });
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
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    lastUpdateId: 10,
    bids: [['100.0', '1.0']],
    asks: [['101.0', '1.0']],
  }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 600000,
    historyPollMs: 600000,
    enableLocalOrderbook: true,
    enableWatchlistDepthRecorder: true,
    depthRecorderStartDelayMs: 600000,
    enableWatchlistPrefill: false,
    heatmapMaxSymbols: 5,
    WebSocket: MockWs,
  });
  t.after(async () => {
    await engine.close();
  });

  // 3 base intervals: alertPoll, historyPoll, depthRecorder.pruneTimer
  const baseIntervals = liveIntervals.size;

  for (let i = 0; i < 6; i += 1) {
    const sym = `R11S${String(i).padStart(2, '0')}USDT`;
    const sub = engine.subscribe('heatmap', { market: 'crypto', symbol: sym }, () => {});
    await new Promise(r => setTimeout(r, 15));
    sub.close();
  }
  await new Promise(r => setTimeout(r, 25));

  // Verify all 6 symbols opened trade + depth WebSockets (6 trade WS + 6 depth WS = 12)
  assert.equal(wsInstances.length, 12, 'expected 6 trade + 6 depth WebSocket instances');
  assert.equal(wsInstances.filter(w => !w.closed).length, 2, '2 non-default watchlist symbols remain active');
  assert.equal(liveIntervals.size - baseIntervals, 2, '2 active localOrderbook 250ms timers');

  // Verify tradesHub detached all socket listeners on closed sockets
  for (const ws of wsInstances.filter(w => w.closed)) {
    const listenerCount = [...ws._listeners.values()].reduce((sum, s) => sum + s.size, 0);
    if (ws.url.includes('@aggTrade')) {
      assert.equal(listenerCount, 0, 'closed tradesHub socket must detach all event listeners');
    }
  }

  // Prune stale watchlist symbols and verify idle localOrderbooks & 250ms timers stop immediately
  const pruned = engine.heatmapWatchlist.pruneStale(1);
  assert.equal(pruned.length, 2);
  await new Promise(r => setTimeout(r, 20));

  assert.equal(wsInstances.filter(w => !w.closed).length, 0, 'pruned localOrderbook WebSockets must close immediately');
  assert.equal(liveIntervals.size - baseIntervals, 0, 'pruned localOrderbook 250ms timers must stop immediately');
});

test('R11-4: createMarketFeed.select resets resync and depth.js requestEpochGapHistory forwards abort signal', () => {
  const depthSrc = readFileSync(new URL('../src/depth.js', import.meta.url), 'utf8');
  assert.match(
    depthSrc,
    /deskClient\.getHeatmapHistory\(\{\s*market:\s*context\.market,\s*symbol:\s*context\.symbol,\s*from,\s*to,\s*maxColumns:\s*1600\s*\},\s*\{\s*signal\s*\}\)/,
    'requestEpochGapHistory must pass { signal } so symbol switch aborts stale RPCs',
  );

  let resyncCalls = 0;
  let handlers = null;
  const feed = createMarketFeed({
    client: {
      subscribeTrades: (_req, cbs) => {
        handlers = cbs;
        return { close() {} };
      },
      async getPrints() { return { prints: [] }; },
    },
    useEngineFootprint: false,
    onFootprints() {},
  });

  feed.subscribeBars({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' }, () => {}, {
    onResync: () => { resyncCalls += 1; },
  });
  const oldHandlers = handlers;
  feed.select({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' });
  oldHandlers.onOpen();
  oldHandlers.onOpen();
  assert.equal(resyncCalls, 0, 'stale onOpen after select() must not trigger previous onResync');
  feed.stop();
});

test('R11-5: engine.test.js line 209 (2 !== 1) is caused by minute-boundary wall-clock dependency (nowSec % 60 in 55..57)', () => {
  const baseMin = 1700000100; // divisible by 60
  for (let secOffset = 0; secOffset < 60; secOffset += 1) {
    const nowSec = baseMin + secOffset;
    const rows = [
      { id: '101', time: nowSec + 2, price: 100.5, qty: 2, side: 'ask' },
      { id: '102', time: nowSec + 5, price: 100.0, qty: 1.5, side: 'bid' },
    ];
    const { buckets } = footprintBatch('spot', rows, {}, nowSec, nowSec - 86400);
    const distinctMinutes = new Set([...buckets.values()].map(b => b.minute));
    if (secOffset >= 55 && secOffset <= 57) {
      assert.equal(distinctMinutes.size, 2, `secOffset=${secOffset} splits into 2 minute bars`);
    } else {
      assert.equal(distinctMinutes.size, 1, `secOffset=${secOffset} stays in 1 minute bar`);
    }
  }
});
