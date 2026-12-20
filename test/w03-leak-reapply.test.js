import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { createDeskClient } from '../src/desk-client.js';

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

test('W03-1: heatmap.history one-shot RPC does not spawn subscriber-less localOrderbook WebSockets or interval timers', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'w03-heatmap-history-'));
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
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    lastUpdateId: 10,
    bids: [['50000.0', '2.0']],
    asks: [['50001.0', '2.5']],
  }));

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
  const now = Date.now();
  for (let i = 0; i < 15; i++) {
    await engine.call('heatmap.history', {
      market: 'crypto',
      symbol: `W03H${String(i).padStart(2, '0')}USDT`,
      from: now - 3600_000,
      to: now,
    });
  }

  await new Promise(r => setTimeout(r, 20));
  assert.equal(wsInstances.filter(ws => !ws.closed).length, 0, 'heatmap.history must not leave open WebSockets');
  assert.equal(liveIntervals.size - baselineIntervals, 0, 'heatmap.history must not leak 250ms snapshot interval timers');
});

test('W03-2: feeds/trade-backfill.mjs Vision 404 negative cache enforces bounded LRU cap (2048 daily)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'w03-vision404-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  let now = Date.UTC(2026, 5, 1, 0, 0, 0);
  let s1VisionHits = 0;
  let totalVisionHits = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    sleepImpl: async ms => { now += ms; },
    vision404TtlMs: 86400_000 * 365,
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('data.binance.vision')) {
        totalVisionHits++;
        if (u.includes('S0001USDT')) s1VisionHits++;
        return new Response('Not Found', { status: 404 });
      }
      return Response.json([]);
    },
  });

  const dayStart = Math.floor(Date.UTC(2026, 4, 15, 0, 0, 0) / 1000);
  const dayEnd = dayStart + 3600;
  for (let i = 0; i < 2065; i++) {
    const sym = `S${String(i).padStart(4, '0')}USDT`;
    await bf.backfill({ market: 'crypto', symbol: sym, from: dayStart, to: dayEnd });
  }
  const before = s1VisionHits;
  assert.equal(before, 1, 'S0001USDT should have been fetched once initially');
  assert.ok(totalVisionHits >= 2050, 'should have exercised >2048 distinct daily Vision 404 entries');

  // Re-requesting S0001USDT on the same day must re-fetch because it was evicted from the bounded 2048-entry cache.
  await bf.backfill({ market: 'crypto', symbol: 'S0001USDT', from: dayStart + 7200, to: dayStart + 10800 });
  assert.equal(s1VisionHits, 2, 'oldest Vision 404 entry must be evicted once cache exceeds 2048 entries');
});

test('W03-3: createDeskClient.destroy() removes all window listeners, closes port, and unsubscribes active streams', () => {
  const winListeners = new Map();
  const postedToWin = [];
  const win = {
    location: { origin: 'http://127.0.0.1:4173' },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    postMessage(msg) {
      postedToWin.push(msg);
    },
  };
  const countWinListeners = () => [...winListeners.values()].reduce((sum, s) => sum + s.size, 0);

  const client = createDeskClient({ win, connectTimeoutMs: 60_000 });
  assert.equal(typeof client.destroy, 'function', 'createDeskClient must expose destroy()');
  assert.equal(countWinListeners(), 3, 'message, pagehide, and beforeunload listeners should be registered');

  const reqMsg = postedToWin.find(m => m?.type === 'request-engine-port');
  assert.ok(reqMsg?.token, 'client should request an engine port');

  const portMessages = [];
  let portClosed = false;
  const mockPort = {
    onmessage: null,
    start() {},
    postMessage(msg) { portMessages.push(msg); },
    close() { portClosed = true; },
  };
  for (const fn of [...(winListeners.get('message') ?? [])]) {
    fn({
      source: win,
      origin: 'http://127.0.0.1:4173',
      data: { type: 'engine-port', token: reqMsg.token },
      ports: [mockPort],
    });
  }

  let stateCallbacks = 0;
  client.onEngineState(() => { stateCallbacks++; });
  const initialCallbacks = stateCallbacks;

  for (let i = 0; i < 10; i++) {
    client.subscribeTrades({ market: 'crypto', symbol: `SYM${i}USDT` }, { onTrades() {} });
  }
  const subCount = portMessages.filter(m => m.kind === 'sub').length;
  assert.equal(subCount, 10);

  client.destroy();
  // Idempotent second destroy call
  client.destroy();

  const unsubCount = portMessages.filter(m => m.kind === 'unsub').length;
  assert.equal(unsubCount, 10, 'destroy() must send unsub for all active subscriptions');
  assert.equal(portClosed, true, 'destroy() must close the MessagePort');
  assert.equal(mockPort.onmessage, null, 'destroy() must detach port.onmessage');
  assert.equal(countWinListeners(), 0, 'destroy() must remove all window listeners');
  assert.equal(stateCallbacks, initialCallbacks, 'stateListeners should be cleared without spurious emissions');
});

test('W03-4: chart-workspace OFF/cleanup, market-data stop(), and server cspCache cap invariants hold', () => {
  const wsSrc = readFileSync(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.match(wsSrc, /state\.rawTickCacheDirty = true;/, 'footprint OFF must mark rawTickCacheDirty after clear');
  assert.match(wsSrc, /state\.footprint\.setBars\?\.\(\[\]\);/, 'footprint OFF must clear footprint primitive bars');
  assert.match(wsSrc, /primitive\?\.detached\?\.\(\);/, 'deactivateCellHeatmap must ensure primitive.detached()');
  assert.match(wsSrc, /if \(settingsTargetWidget === widget\)\s*\{\s*settingsTargetWidget = null;\s*\}/, 'cleanupCell must release settingsTargetWidget');
  assert.match(wsSrc, /state\.feed\?\.stop\?\.\(\);/, 'cleanupCell must call state.feed.stop()');

  const mdSrc = readFileSync(new URL('../src/market-data.js', import.meta.url), 'utf8');
  assert.match(mdSrc, /session = receiver = resync = candles = aggregator = classify = frame = undefined;/, 'market-data stop() must clear resync/classify/frame');

  const srvSrc = readFileSync(new URL('../server/server.mjs', import.meta.url), 'utf8');
  assert.match(srvSrc, /const CSP_CACHE_MAX = 64;/, 'server.mjs must bound cspCache to 64 entries');
  assert.match(srvSrc, /cspCache\.size >= CSP_CACHE_MAX/, 'server.mjs must evict oldest cspCache entry at cap');
});
