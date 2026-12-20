import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createMockWebSocketClass(instances) {
  return class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      super();
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      this.closeCalls = 0;
      instances.push(this);
    }

    send(data) {
      this.sent.push(data);
    }

    close() {
      this.closeCalls += 1;
      if (this.readyState >= MockWebSocket.CLOSING) return;
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }

    emitOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    }

    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'crypto', instrument: 'BTCUSDT' }],
  }));
  return file;
}

test('footprint subscription ingests aggTrade, preserves bars across sub.close() and enforces ack(seq) maxInFlight=4', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-footprint-engine-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);

  t.mock.method(globalThis, 'fetch', async url => {
    throw new Error('Unexpected fetch URL: ' + url);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events1 = [];
  const sub1 = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => events1.push(ev));

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);
  const [ws] = sockets;
  ws.emitOpen();

  assert.equal(events1[0].type, 'open');
  assert.equal(events1[1].type, 'quality');
  assert.equal(events1[2].type, 'status');

  // 1. Live aggTrade ingestion produces footprint event with bars, delta, cells
  const baseMinMs = 1700000040000; // 2023-11-14T22:14:00Z (aligned to 1m)
  ws.emitMessage({ e: 'aggTrade', T: baseMinMs + 1000, p: '100', q: '2', m: false, a: 1 });
  ws.emitMessage({ e: 'aggTrade', T: baseMinMs + 2000, p: '100', q: '0.5', m: true, a: 2 });
  await sleep(75);

  const fpEventsAfterFirst = events1.filter(e => e.type === 'footprint');
  assert.equal(fpEventsAfterFirst.length, 1);
  assert.equal(fpEventsAfterFirst[0].bars.length, 1);
  assert.equal(fpEventsAfterFirst[0].bars[0].delta, 1.5);
  assert.ok(Array.isArray(fpEventsAfterFirst[0].bars[0].cells));
  assert.ok(fpEventsAfterFirst[0].bars[0].cells.length > 0);

  // Ack first footprint event (seq=4 after open=1, quality=2, status=3)
  sub1.ack(4);

  // 2. ack(seq) flow control: maxInFlight=4 buffers 5th unacked footprint batch until ack()
  for (let b = 1; b <= 5; b++) {
    ws.emitMessage({ e: 'aggTrade', T: baseMinMs + (2 + b) * 1000, p: String(100 + b), q: '1', m: false, a: 10 + b });
    await sleep(75);
  }
  assert.equal(events1.filter(e => e.type === 'footprint').length, 5);

  // Acking seq=5 (2nd footprint event) frees one slot and flushes the buffered 5th batch
  sub1.ack(5);
  const fpEventsAfterAck = events1.filter(e => e.type === 'footprint');
  assert.equal(fpEventsAfterAck.length, 6);

  // 3. After sub1.close(), hub keeps aggregating new trades and replays accumulated bars to new subscriber
  sub1.close();
  assert.equal(ws.closeCalls, 0);

  const nextMinMs = baseMinMs + 60000;
  ws.emitMessage({ e: 'aggTrade', T: nextMinMs + 1000, p: '110', q: '3', m: false, a: 100 });
  await sleep(75);

  const events2 = [];
  const sub2 = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => events2.push(ev));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(sockets.length, 1);
  assert.equal(events2[0].type, 'open');
  const replay = events2.find(e => e.type === 'footprint');
  assert.ok(replay);
  assert.equal(replay.bars.length, 2);
  assert.equal(replay.bars[1].time, nextMinMs / 1000);
  assert.equal(replay.bars[1].delta, 3);

  sub2.close();
});

test('heatmap subscription emits columns, bucket, period and stops polling on sub.close()', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-heatmap-engine-'));
  const ranksFile = makeTempRanks(dir);
  let depthFetchCalls = 0;

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      depthFetchCalls += 1;
      return Response.json({
        bids: [['100.0', '2.5'], ['99.5', '5.0']],
        asks: [['100.5', '1.25'], ['101.0', '3.0']],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe('heatmap', { market: 'crypto', symbol: 'BTCUSDT' }, ev => events.push(ev));

  for (let i = 0; i < 20; i++) {
    if (events.some(e => e.type === 'heatmap')) break;
    await sleep(20);
  }

  assert.equal(events[0].type, 'open');
  const hmEvent = events.find(e => e.type === 'heatmap');
  assert.ok(hmEvent);
  assert.ok(Array.isArray(hmEvent.columns));
  assert.equal(hmEvent.columns.length, 1);
  assert.ok(Number.isFinite(hmEvent.bucket) && hmEvent.bucket > 0);
  assert.equal(hmEvent.period, 1500);

  sub.close();
  const callsAtClose = depthFetchCalls;
  await sleep(1600);
  assert.equal(depthFetchCalls, callsAtClose);
});

test('engine.close() cleanly destroys all footprintHubs and heatmapHubs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-orderflow-close-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);
  let depthFetchCalls = 0;

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      depthFetchCalls += 1;
      return Response.json({
        bids: [['100.0', '2.0']],
        asks: [['101.0', '2.0']],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // Create footprint hub and close subscriber so hub remains cached in footprintHubs
  const fpSub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);
  const [ws] = sockets;
  ws.emitOpen();
  fpSub.close();
  assert.equal(ws.closeCalls, 0);

  // Create active heatmap hub
  const hmEvents = [];
  engine.subscribe('heatmap', { market: 'crypto', symbol: 'BTCUSDT' }, ev => hmEvents.push(ev));
  for (let i = 0; i < 20; i++) {
    if (hmEvents.some(e => e.type === 'heatmap')) break;
    await sleep(20);
  }
  assert.ok(hmEvents.some(e => e.type === 'heatmap'));

  // engine.close() must destroy cached footprintHubs (closing underlying WebSocket) and active heatmapHubs
  await engine.close();
  assert.equal(ws.closeCalls, 1);

  const callsAtEngineClose = depthFetchCalls;
  await sleep(1600);
  assert.equal(depthFetchCalls, callsAtEngineClose);

  assert.throws(() => engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {}), { code: 'UNAVAILABLE' });
  assert.throws(() => engine.subscribe('heatmap', { market: 'crypto', symbol: 'BTCUSDT' }, () => {}), { code: 'UNAVAILABLE' });
});
