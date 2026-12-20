import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createMarketFeed } from '../src/market-data.js';
import { createDeskClient } from '../src/desk-client.js';
import { createRateLimiter } from '../feeds/trade-backfill.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createMonitor } from '../feeds/alerts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('W13-1: src/market-data.js merges reconnect backfill bars even when length <= existing footprints (gap-fill + dedup)', async () => {
  let footprintCb = null;
  let backfillCalls = 0;
  let capturedFootprints = [];

  const client = {
    getBars: async () => ({
      bars: [
        { time: 60, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
        { time: 120, open: 100.5, high: 102, low: 100, close: 101, volume: 12 },
        { time: 180, open: 101, high: 103, low: 100.5, close: 102, volume: 15 },
      ],
      quality: { mode: 'realtime' },
    }),
    backfillFootprint: async () => {
      backfillCalls += 1;
      if (backfillCalls === 1) {
        return {
          bars: [
            { time: 60, cells: [{ price: 100, bidVol: 2, askVol: 3 }], delta: 1, tradeCount: 5, partial: true },
            { time: 180, cells: [{ price: 102, bidVol: 4, askVol: 6 }], delta: 2, tradeCount: 10 },
          ],
          state: 'done',
        };
      }
      return {
        bars: [
          { time: 60, cells: [{ price: 100, bidVol: 10, askVol: 15 }], delta: 5, tradeCount: 25 },
          { time: 120, cells: [{ price: 101, bidVol: 8, askVol: 10 }], delta: 2, tradeCount: 18 },
        ],
        state: 'done',
      };
    },
    subscribeFootprint: (_params, callbacks) => {
      footprintCb = callbacks;
      return { close() {} };
    },
    subscribeTrades: () => ({ close() {} }),
    cancelBackfill: async () => {},
  };

  const md = createMarketFeed({
    client,
    useEngineFootprint: true,
    shouldBackfill: () => true,
    onFootprints: (bars) => { capturedFootprints = bars; },
    onStatus: () => {},
    onQuality: () => {},
  });

  const req = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
  await md.getBars(req);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(capturedFootprints.length, 2);
  assert.equal(capturedFootprints[0].partial, true);

  let resyncCount = 0;
  const unsub = md.subscribeBars(req, () => {}, { onResync: () => { resyncCount += 1; } });
  footprintCb.onOpen();
  footprintCb.onOpen();
  await new Promise(r => setTimeout(r, 20));

  assert.equal(resyncCount, 1);
  assert.equal(backfillCalls, 2);
  assert.deepEqual(capturedFootprints.map(b => b.time), [60, 120, 180]);
  assert.equal(capturedFootprints[0].tradeCount, 25);
  assert.equal(Boolean(capturedFootprints[0].partial), false);
  assert.equal(capturedFootprints[1].tradeCount, 18);
  assert.equal(capturedFootprints[2].tradeCount, 10);

  unsub();
  md.stop();
});

test('W13-2: src/desk-client.js requestHeatmapResync does not freeze on backward clock jump', async () => {
  const realNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;

  try {
    const sent = [];
    let portHandler = null;
    const mockPort = {
      postMessage(msg) { sent.push(msg); },
      set onmessage(fn) { portHandler = fn; },
      get onmessage() { return portHandler; },
      start() {},
      close() {},
    };

    const client = createDeskClient({
      connect: async () => mockPort,
    });
    await new Promise(r => setTimeout(r, 10));

    const events = [];
    const sub = client.subscribeHeatmap(
      { market: 'crypto', symbol: 'BTCUSDT' },
      { onHeatmap: ev => events.push(ev) },
    );

    const firstSub = sent.find(m => m.kind === 'sub' && m.channel === 'heatmap');
    assert.ok(firstSub, 'initial heatmap sub sent');

    portHandler({ data: { kind: 'event', id: firstSub.id, event: { type: 'heatmap', kind: 'snapshot', epoch: 1, lastSeq: 10, columns: [{ observed: 1000, seq: 10 }] } } });
    assert.equal(events.length, 1);

    portHandler({ data: { kind: 'event', id: firstSub.id, event: { type: 'heatmap', kind: 'delta', epoch: 1, newColumns: [{ observed: 2000, seq: 15 }] } } });
    const secondSub = sent.filter(m => m.kind === 'sub').at(-1);
    assert.notEqual(secondSub.id, firstSub.id, 'first resync should resubscribe immediately');

    portHandler({ data: { kind: 'event', id: secondSub.id, event: { type: 'heatmap', kind: 'snapshot', epoch: 1, lastSeq: 20, columns: [{ observed: 2000, seq: 20 }] } } });

    fakeNow -= 3_600_000;

    portHandler({ data: { kind: 'event', id: secondSub.id, event: { type: 'heatmap', kind: 'delta', epoch: 1, newColumns: [{ observed: 3000, seq: 25 }] } } });
    const thirdSub = sent.filter(m => m.kind === 'sub').at(-1);
    assert.notEqual(thirdSub.id, secondSub.id, 'backward clock jump must not freeze heatmap resync');

    sub.close();
  } finally {
    Date.now = realNow;
  }
});

test('W13-3: src/ws-port.js replaces half-open zombie socket on offline->online and applies reconnect jitter', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/ws-port.js'), 'utf8');
  const listeners = new Map();
  const sockets = [];
  const timeouts = [];

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.closed = false;
      sockets.push(this);
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = FakeWebSocket.CLOSED;
    }
  }

  const fakeWindow = {
    location: { protocol: 'http:', host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173', search: '?token=testtok', pathname: '/', hash: '' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => 'testtok', setItem() {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    postMessage() {},
  };

  const sandbox = {
    window: fakeWindow,
    document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
    WebSocket: FakeWebSocket,
    MessageChannel: class { constructor() { this.port1 = { postMessage() {}, close() {}, start() {} }; this.port2 = {}; } },
    URLSearchParams,
    setTimeout: (fn, delay) => {
      const id = timeouts.length + 1;
      timeouts.push({ id, fn, delay, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const entry = timeouts.find(t => t.id === id);
      if (entry) entry.cleared = true;
    },
    Math: Object.assign(Object.create(Math), { random: () => 0.5 }),
    console,
  };

  vm.runInNewContext(src, sandbox);
  assert.equal(sockets.length, 1);

  sockets[0].readyState = FakeWebSocket.OPEN;
  sockets[0].onopen();

  for (const fn of listeners.get('offline') ?? []) fn();
  for (const fn of listeners.get('online') ?? []) fn();

  assert.equal(sockets.length, 2, 'offline->online must replace half-open zombie socket immediately');
  assert.equal(sockets[0].closed, true, 'old zombie socket should be closed');

  sockets[1].onclose();
  assert.equal(timeouts[0].delay, 1000);
  timeouts[0].fn();
  sockets[2].onclose();
  assert.equal(timeouts[1].delay, 2200, 'subsequent reconnect attempts should include bounded jitter');
});

test('W13-4: feeds/trade-backfill.mjs createRateLimiter preserves 900/min cap and never freezes on backward clock jump', async () => {
  let fakeNow = 1_700_000_000_000;
  const sleeps = [];
  const limiter = createRateLimiter({
    maxWeightPerMinute: 900,
    nowMs: () => fakeNow,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
      fakeNow += ms;
    },
  });

  for (let i = 0; i < 44; i++) {
    await limiter.acquireWeight(20);
  }
  assert.equal(sleeps.length, 0);

  await limiter.acquireWeight(20);
  assert.equal(sleeps.length, 0);

  fakeNow -= 3_600_000;

  await limiter.acquireWeight(20);
  assert.equal(sleeps.length, 1);
  assert.ok(sleeps[0] > 0 && sleeps[0] <= 60_000, `expected bounded wait <= 60000ms, got ${sleeps[0]}`);
});

test('W13-5: feeds/depth-recorder.mjs restCooldownMs does not freeze on backward clock jump', async () => {
  let fakeNow = 1_700_000_000_000;
  let fetches = 0;
  let recorded = 0;

  const recorder = createWatchlistDepthRecorder({
    tickRecorder: {
      recordDepth: () => { recorded += 1; return true; },
      getWatchlist: () => [{ market: 'kr', symbol: '005930' }],
    },
    fetchDepth: async () => {
      fetches += 1;
      return { bids: [[70000, 10]], asks: [[70100, 10]], t: fakeNow };
    },
    getLocalBook: () => null,
    now: () => fakeNow,
    intervalMs: 1000,
  });

  await recorder.touchAndSnapshot('kr', '005930');
  assert.equal(fetches, 1);
  assert.equal(recorded, 1);

  fakeNow -= 3_600_000;
  await recorder.touchAndSnapshot('kr', '005930');
  assert.equal(fetches, 2, 'backward clock jump must not freeze REST depth fetch');
});

test('W13-6: feeds/orderbook-local.mjs spreads reconnect storms with jitter and market-service routes Binance depth through rateLimiter', () => {
  const timeouts = [];
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms) => {
    const entry = { fn, ms, unref() {} };
    timeouts.push(entry);
    return entry;
  };
  globalThis.clearTimeout = () => {};

  try {
    const sockets = [];
    class MockWs {
      constructor(url) {
        this.url = url;
        this.readyState = 1;
        this.handlers = new Map();
        sockets.push(this);
      }
      on(ev, fn) { this.handlers.set(ev, fn); }
      off(ev) { this.handlers.delete(ev); }
      close() {}
      emit(ev, arg) { this.handlers.get(ev)?.(arg); }
    }

    const bookA = createLocalOrderbook({
      market: 'crypto',
      symbol: 'BTCUSDT',
      snapshotIntervalMs: 0,
      connectTimeoutMs: 0,
      WebSocketImpl: MockWs,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ lastUpdateId: 1, bids: [], asks: [] }) }),
      randomImpl: () => 0.0,
    });
    const bookB = createLocalOrderbook({
      market: 'crypto',
      symbol: 'ETHUSDT',
      snapshotIntervalMs: 0,
      connectTimeoutMs: 0,
      WebSocketImpl: MockWs,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ lastUpdateId: 1, bids: [], asks: [] }) }),
      randomImpl: () => 1.0,
    });

    bookA.start();
    bookB.start();
    sockets[0].emit('close');
    sockets[1].emit('close');
    timeouts[0].fn();
    timeouts[1].fn();
    sockets[2].emit('close');
    sockets[3].emit('close');

    assert.equal(timeouts[2].ms, 2000, 'randomImpl=0 -> base 2000ms');
    assert.equal(timeouts[3].ms, 2500, 'randomImpl=1 -> base 2000ms + 500ms jitter');

    bookA.stop();
    bookB.stop();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }

  const svcSrc = fs.readFileSync(path.join(ROOT, 'market-service.mjs'), 'utf8');
  assert.match(svcSrc, /rateLimiter\.acquireWeight\(depthRestWeight/);
  assert.match(svcSrc, /rateLimiter\.updateServerWeight\(res\?\.headers\)/);
});

test('W13-7: feeds/alerts.mjs deduplicates history and notifications on reconnect/restart for same bar time', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'w13-alerts-'));
  const filePath = path.join(tmpDir, 'alerts.json');

  const persisted = {
    enabled: true,
    desktop: true,
    rules: [
      {
        key: 'crypto/BTCUSDT/1m/a1',
        alert: {
          id: 'a1',
          title: 'BTC 100 돌파',
          scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
          source: { kind: 'price', price: 100 },
          condition: 'crossingUp',
          policy: 'onBarClose',
          repeat: 'everyTime',
          state: 'armed',
        },
      },
    ],
    history: [
      { symbol: 'BTCUSDT', exchange: 'crypto', interval: '1m', title: 'BTC 100 돌파', message: '', value: 105, time: 200, at: 1700000000000 },
    ],
  };
  fs.writeFileSync(filePath, JSON.stringify(persisted));

  let notified = 0;
  const load = async () => ({
    bars: [
      { time: 140, open: 95, high: 98, low: 94, close: 96, volume: 10 },
      { time: 200, open: 96, high: 106, low: 95, close: 105, volume: 20 },
    ],
  });
  const service = createMonitor(load, filePath, 60_000, { notify: () => { notified += 1; } });

  await service.poll();
  await service.poll();
  const snap = service.snapshot();
  assert.equal(snap.history.filter(h => h.time === 200 && h.title === 'BTC 100 돌파').length, 1, 'must not duplicate alert history for same bar time');
  assert.equal(notified, 0, 'must not send duplicate desktop notification for already-recorded bar time');
  service.close();
});

test('W13-8: src/main.js and src/chart-workspace.js handle clock jumps and refresh heatmap/TPO on session recovery', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/main.js'), 'utf8');
  assert.match(mainSrc, /if \(now >= lastRecoveryAt && now - lastRecoveryAt < 1500\) return;/);
  assert.match(mainSrc, /Math\.abs\(Date\.now\(\) - hiddenSince\) >= 60_000/);
  assert.match(mainSrc, /Math\.abs\(gap\) >= 60_000/);

  const wsSrc = fs.readFileSync(path.join(ROOT, 'src/chart-workspace.js'), 'utf8');
  const refreshBlock = wsSrc.slice(wsSrc.indexOf('async function refreshAll()'), wsSrc.indexOf('function getActiveData()'));
  assert.match(refreshBlock, /getHeatmapHistory/);
  assert.match(refreshBlock, /mergeHistory/);
  assert.match(refreshBlock, /refreshCellTpo/);
});
