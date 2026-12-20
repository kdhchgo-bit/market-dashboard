import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { buildPartialTimes, createMarketEngine } from '../market-service.mjs';

class MockWebSocket {
  static OPEN = 1;
  constructor() {
    this.readyState = 0;
    this.listeners = new Map();
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN;
      this.emit('open', {});
    });
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type, event) {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
  send() {}
  close() {
    this.readyState = 3;
    this.emit('close', { code: 1000, reason: 'closed' });
  }
}

test('buildPartialTimes merges overlapping and nested partialRanges across sources', () => {
  assert.equal(buildPartialTimes(100_000, 200_000, []).size, 0);

  // Overlapping tickRecorder + rest ranges should produce no false partial bars.
  const overlapping = buildPartialTimes(100_000, 250_000, [
    { from: 150, to: 250 },
    { from: 100, to: 200 },
  ]);
  assert.equal(overlapping.size, 0);

  // Nested + overlapping ranges should merge cleanly into [100, 350].
  const nested = buildPartialTimes(100_000, 350_000, [
    { from: 100, to: 300 },
    { from: 120, to: 180 },
    { from: 250, to: 350 },
  ]);
  assert.equal(nested.size, 0);

  // Disjoint ranges should mark uncovered boundaries.
  const disjoint = buildPartialTimes(90_000, 260_000, [
    { from: 100, to: 150 },
    { from: 200, to: 250 },
  ]);
  assert.deepEqual([...disjoint].sort((a, b) => a - b), [100, 150, 200, 250]);
});

test('heatmap.history clamps maxColumns to MAX_HEATMAP_COLUMNS (5000)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-hm-'));
  const engine = createMarketEngine({
    dataDirectory: dir,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const baseT = 1_700_000_000_000;
  for (let i = 0; i < 5200; i++) {
    engine.tickRecorder.recordDepth('crypto', 'BTCUSDT', {
      kind: 'snapshot',
      bids: [[50000, 1]],
      asks: [[50001, 1]],
      t: baseT + i * 1000,
    });
  }

  const res = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    maxColumns: 10000,
  });
  assert.equal(res.columns.length, 5000);
});

test('footprint.reaggregate updates hub map key and broadcasts to subscribers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-fp-'));
  const engine = createMarketEngine({
    dataDirectory: dir,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events5m = [];
  const events15m = [];
  const sub1 = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, (event) => {
    events5m.push(event);
    if (event?.seq != null) sub1.ack(event.seq);
  });
  const sub2 = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '15m' }, (event) => {
    events15m.push(event);
    if (event?.seq != null) sub2.ack(event.seq);
  });

  // Allow microtask open events to flush.
  await new Promise(resolve => setTimeout(resolve, 20));

  const res1 = await engine.call('footprint.reaggregate', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    nextInterval: '5m',
  });
  assert.equal(res1.interval, '5m');
  assert.ok(events5m.some(e => e.type === 'footprint'), 'expected footprint broadcast on reaggregate');
  assert.ok(!events15m.some(e => e.type === 'footprint'), 'sibling 15m hub should not receive 1m->5m broadcast');

  // Calling footprint.reaggregate with interval='5m' should now find the updated hub (not the 15m sibling).
  const countBefore = events5m.filter(e => e.type === 'footprint').length;
  const res2 = await engine.call('footprint.reaggregate', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '5m',
    nextInterval: '30m',
  });
  assert.equal(res2.interval, '30m');
  assert.ok(events5m.filter(e => e.type === 'footprint').length > countBefore, 'updated 5m hub should broadcast on 5m->30m');
  assert.ok(!events15m.some(e => e.type === 'footprint'), '15m sibling should still be untouched');

  sub1.close();
  sub2.close();
});

test('Kiwoom 0B trade leaves unsigned qty side undefined while mapping - to bid and + to ask', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-kr-0b-'));
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/oauth2/token')) {
      const payload = { token: 'mock-kr-token', expires_dt: '20991231235959' };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
        json: async () => payload,
      };
    }
    return origFetch(url, opts);
  };

  const sockets = [];
  class CapturingWebSocket extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  }

  const engine = createMarketEngine({
    dataDirectory: dir,
    secrets: { kiwoomAppKey: 'test-app-key', kiwoomSecretKey: 'test-secret-key' },
    WebSocket: CapturingWebSocket,
  });
  t.after(async () => {
    globalThis.fetch = origFetch;
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const receivedTrades = [];
  const sub = engine.subscribe('trades', { market: 'kr', symbol: '005930' }, (event) => {
    if (event?.seq != null) sub.ack(event.seq);
    if (event?.type === 'trades') receivedTrades.push(...event.items);
  });

  for (let i = 0; i < 40 && (sockets.length === 0 || sockets[0].readyState !== MockWebSocket.OPEN); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(sockets.length, 1);

  sockets[0].emit('message', {
    data: JSON.stringify({
      trnm: 'REAL',
      data: [
        { type: '0B', values: { '20': '090001', '10': '70000', '15': '25' } },
        { type: '0B', values: { '20': '090002', '10': '70000', '15': '-10' } },
        { type: '0B', values: { '20': '090003', '10': '70000', '15': '+15' } },
      ],
    }),
  });

  for (let i = 0; i < 40 && receivedTrades.length < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 15));
  }

  assert.equal(receivedTrades.length, 3);
  assert.equal(receivedTrades[0].qty, 25);
  assert.equal(receivedTrades[0].side, undefined);
  assert.equal(receivedTrades[1].qty, 10);
  assert.equal(receivedTrades[1].side, 'bid');
  assert.equal(receivedTrades[2].qty, 15);
  assert.equal(receivedTrades[2].side, 'ask');

  sub.close();
});

test('createDepthHub isolates subscriber mutations from lastSent via cloneLevels and calls timer.unref()', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-depth-'));
  const origSetInterval = globalThis.setInterval;
  let unrefCalled = false;
  globalThis.setInterval = (fn, ms, ...args) => {
    const delay = ms === 1500 ? 20 : ms;
    const handle = origSetInterval(fn, delay, ...args);
    if (ms === 1500 && handle && typeof handle.unref === 'function') {
      const origUnref = handle.unref.bind(handle);
      handle.unref = () => {
        unrefCalled = true;
        return origUnref();
      };
    }
    return handle;
  };

  let depthSocket = null;
  const connectImpl = () => {
    const s = new PassThrough();
    s.setTimeout = () => {};
    depthSocket = s;
    queueMicrotask(() => s.emit('connect'));
    return s;
  };

  const engine = createMarketEngine({
    dataDirectory: dir,
    secrets: { databentoApiKey: 'test-databento-key-12345' },
    WebSocket: MockWebSocket,
    connect: connectImpl,
  });
  t.after(async () => {
    globalThis.setInterval = origSetInterval;
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let sub1Depth = null;
  const sub1 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, (event) => {
    if (event?.type === 'depth') {
      sub1Depth = event;
      event.bids[0][0] = 999999;
      event.bids.push([1, 1]);
      event.asks[0][1] = 888888;
    }
  });

  for (let i = 0; i < 20 && !depthSocket; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(depthSocket, 'expected depth socket to be created');

  depthSocket.push(JSON.stringify({
    levels: [{ bid_px: '150.25', bid_sz: '100', ask_px: '150.30', ask_sz: '200' }],
  }) + '\n');

  for (let i = 0; i < 40 && !sub1Depth; i++) {
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(sub1Depth, 'expected sub1 to receive depth event');
  assert.equal(unrefCalled, true);

  let sub2Depth = null;
  const sub2 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, (event) => {
    if (event?.type === 'depth') sub2Depth = event;
  });

  for (let i = 0; i < 20 && !sub2Depth; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(sub2Depth, 'expected sub2 to receive replayed lastSent depth event');
  assert.deepEqual(sub2Depth.bids, [[150.25, 100]]);
  assert.deepEqual(sub2Depth.asks, [[150.3, 200]]);

  sub1.close();
  sub2.close();
});

test('createFootprintHub retains >20,000 ticks via maxTicks: 120_000', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-fp-maxticks-'));
  const sockets = [];
  class CapturingWebSocket extends MockWebSocket {
    constructor(url) {
      super(url);
      sockets.push(this);
    }
  }

  const engine = createMarketEngine({
    dataDirectory: dir,
    WebSocket: CapturingWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, (event) => {
    if (event?.seq != null) sub.ack(event.seq);
  });

  for (let i = 0; i < 40 && (sockets.length === 0 || sockets[0].readyState !== MockWebSocket.OPEN); i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(sockets.length, 1);

  const baseT = 1_700_000_040_000;
  for (let i = 0; i < 21_000; i++) {
    sockets[0].emit('message', {
      data: JSON.stringify({
        e: 'aggTrade',
        T: baseT + i * 1000,
        p: '50000',
        q: '1',
        m: i % 2 === 0,
        a: i + 1,
      }),
    });
  }

  await new Promise(resolve => setTimeout(resolve, 120));

  const res = await engine.call('footprint.reaggregate', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    nextInterval: '5m',
  });
  const totalTrades = res.bars.reduce((sum, bar) => sum + bar.tradeCount, 0);
  assert.equal(totalTrades, 21_000);

  sub.close();
});
