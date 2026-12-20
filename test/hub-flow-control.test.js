import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { createMarketEngine } from '../market-service.mjs';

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
      this.binaryType = 'blob';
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

function createMockDuplexConnector(connections) {
  return (port, host) => {
    const written = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    socket.setTimeout = () => socket;
    connections.push({ port, host, socket, written });
    return socket;
  };
}

function createTestEngine(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-hub-test-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
    ...options,
  });

  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return engine;
}

function installTimerRig(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  t.after(() => t.mock.timers.reset());

  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const activeIntervals = new Map();
  const clearedIntervals = [];

  t.mock.method(globalThis, 'setInterval', (fn, ms, ...args) => {
    const handle = realSetInterval(fn, ms, ...args);
    activeIntervals.set(handle, { ms });
    return handle;
  });

  t.mock.method(globalThis, 'clearInterval', handle => {
    if (activeIntervals.has(handle)) {
      clearedIntervals.push({ handle, ...activeIntervals.get(handle) });
      activeIntervals.delete(handle);
    }
    return realClearInterval(handle);
  });

  return {
    tick: ms => t.mock.timers.tick(ms),
    activeIntervalsByMs: ms => [...activeIntervals.entries()].filter(([, meta]) => meta.ms === ms),
    clearedIntervalsByMs: ms => clearedIntervals.filter(entry => entry.ms === ms),
  };
}

function aggTrade(id, price, qty = '1', timeMs = 1700000000000 + id) {
  return { e: 'aggTrade', T: timeMs, p: String(price), q: String(qty), m: false, a: id };
}

const flushStreams = () => new Promise(resolve => setImmediate(resolve));

test('shared trades:${market}:${symbol} hub shares 1 upstream socket and tears down only on last unsubscribe', async t => {
  const timers = installTimerRig(t);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);
  let secrets = {};

  const engine = createTestEngine(t, {
    secrets: () => secrets,
    WebSocket: MockWebSocket,
  });

  // Protected US trades requires credentials; crypto spot does not.
  assert.throws(
    () => engine.subscribe('trades', { market: 'us', symbol: 'AAPL' }, () => {}),
    { code: 'UNAVAILABLE' }
  );
  assert.equal(sockets.length, 0);

  const events1 = [];
  const events2 = [];
  const sub1 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => events1.push(ev));
  const sub2 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => events2.push(ev));

  assert.equal(sockets.length, 1);
  const wsSpot = sockets[0];
  assert.equal(wsSpot.url, 'wss://stream.binance.com:9443/ws/btcusdt@aggTrade');

  // Distinct (market, symbol) opens its own hub socket.
  secrets = { alpacaKeyId: 'alpaca-key', alpacaSecretKey: 'alpaca-secret', alpacaFeed: 'iex' };
  engine.updateSecrets(() => secrets);
  const usEvents = [];
  const subUs = engine.subscribe('trades', { market: 'us', symbol: 'AAPL' }, ev => usEvents.push(ev));
  assert.equal(sockets.length, 2);
  assert.equal(sockets[1].url, 'wss://stream.data.alpaca.markets/v2/iex');
  subUs.close();
  assert.equal(sockets[1].closeCalls, 1);

  wsSpot.emitOpen();
  assert.equal(events1[0].type, 'open');
  assert.equal(events1[1].type, 'status');
  assert.equal(events2[0].type, 'open');
  assert.equal(events2[1].type, 'status');

  // Unsubscribing subscriber 1 keeps upstream socket open for subscriber 2.
  sub1.close();
  sub1.close(); // idempotent
  assert.equal(wsSpot.closeCalls, 0);
  assert.equal(wsSpot.readyState, MockWebSocket.OPEN);

  wsSpot.emitMessage(aggTrade(1, 50000));
  timers.tick(50);

  assert.equal(events1.filter(e => e.type === 'trades').length, 0);
  const sub2Trades = events2.filter(e => e.type === 'trades');
  assert.equal(sub2Trades.length, 1);
  assert.equal(sub2Trades[0].items[0].price, 50000);

  // Unsubscribing subscriber 2 closes the shared upstream socket.
  sub2.close();
  assert.equal(wsSpot.closeCalls, 1);
  assert.equal(wsSpot.readyState, MockWebSocket.CLOSED);

  // New subscription after last unsub opens a fresh upstream socket.
  const sub3 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, () => {});
  assert.equal(sockets.length, 3);
  sub3.close();
  assert.equal(sockets[2].closeCalls, 1);
});

test('trade flow control enforces maxInFlight=4, ack(seq) drain, and maxQueuedTrades=2000 drop+resyncRequired', async t => {
  const timers = installTimerRig(t);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);
  const engine = createTestEngine(t, { WebSocket: MockWebSocket });

  const slowEvents = [];
  const fastEvents = [];
  const slowSub = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => slowEvents.push(ev));
  const fastSub = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => {
    fastEvents.push(ev);
    if (ev.type === 'trades') fastSub.ack();
  });

  const [ws] = sockets;
  ws.emitOpen();

  // seq 1 = open, seq 2 = status; next 4 batches take seqs 3, 4, 5, 6 (maxInFlight = 4).
  for (let b = 1; b <= 4; b++) {
    ws.emitMessage(aggTrade(b, 100 + b));
    timers.tick(50);
  }
  assert.equal(slowEvents.filter(e => e.type === 'trades').length, 4);

  // Pushing >4 unacked batches pauses delivery to slowSub while fastSub continues receiving.
  for (let i = 0; i < 10; i++) ws.emitMessage(aggTrade(100 + i, 200));
  timers.tick(50);
  for (let i = 0; i < 15; i++) ws.emitMessage(aggTrade(200 + i, 201));
  timers.tick(50);

  assert.equal(slowEvents.filter(e => e.type === 'trades').length, 4);
  assert.equal(fastEvents.filter(e => e.type === 'trades').length, 6);

  // Non-finite ack does not drain queued trades.
  slowSub.ack('invalid');
  slowSub.ack(NaN);
  assert.equal(slowEvents.filter(e => e.type === 'trades').length, 4);

  // Cumulative ack(4) clears seqs 3 and 4, freeing 2 slots and draining all 25 queued items in one batch (seq 7).
  slowSub.ack(4);
  const drainedBatches = slowEvents.filter(e => e.type === 'trades');
  assert.equal(drainedBatches.length, 5);
  assert.equal(drainedBatches[4].items.length, 25);
  assert.equal(drainedBatches[4].resyncRequired, undefined);
  assert.equal(drainedBatches[4].dropped, undefined);

  // Push 1 more batch (seq 8) so slowSub hits maxInFlight=4 again ([5, 6, 7, 8]).
  ws.emitMessage(aggTrade(300, 202));
  timers.tick(50);
  assert.equal(slowEvents.filter(e => e.type === 'trades').length, 6);

  // Overflow >2000 while paused: push 2350 trades across two batches -> drops oldest 350.
  for (let i = 0; i < 1200; i++) ws.emitMessage(aggTrade(1000 + i, 300));
  timers.tick(50);
  for (let i = 0; i < 1150; i++) ws.emitMessage(aggTrade(2200 + i, 301));
  timers.tick(50);

  assert.equal(slowEvents.filter(e => e.type === 'trades').length, 6);
  const fastTotal = fastEvents.filter(e => e.type === 'trades').reduce((sum, ev) => sum + ev.items.length, 0);
  assert.equal(fastTotal, 4 + 10 + 15 + 1 + 2350);

  // No-arg ack() frees 1 credit (seq 5) and drains the 2000 newest trades with resyncRequired + dropped=350.
  slowSub.ack();
  const afterOverflow = slowEvents.filter(e => e.type === 'trades');
  assert.equal(afterOverflow.length, 7);
  const resyncBatch = afterOverflow[6];
  assert.equal(resyncBatch.items.length, 2000);
  assert.equal(resyncBatch.resyncRequired, true);
  assert.equal(resyncBatch.dropped, 350);
  assert.equal(resyncBatch.items[0].id, 1350);
  assert.equal(resyncBatch.items.at(-1).id, 3349);

  // Subsequent batch after resync resets dropped/resync flags.
  slowSub.ack(100);
  ws.emitMessage(aggTrade(4000, 302));
  timers.tick(50);
  const finalBatch = slowEvents.filter(e => e.type === 'trades').at(-1);
  assert.equal(finalBatch.items.length, 1);
  assert.equal(finalBatch.resyncRequired, undefined);
  assert.equal(finalBatch.dropped, undefined);

  slowSub.close();
  fastSub.close();
});

test('depth hub (us) without databentoApiKey emits unavailable + close without connecting, and validates market', async t => {
  const connections = [];
  const engine = createTestEngine(t, {
    secrets: () => ({ databentoApiKey: '' }),
    connect: createMockDuplexConnector(connections),
  });

  assert.throws(
    () => engine.subscribe('depth', { market: 'kr', symbol: '005930' }, () => {}),
    { code: 'INVALID_ARGUMENT' }
  );

  const events = [];
  engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => events.push(ev));
  assert.equal(connections.length, 0);

  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'unavailable');
  assert.match(events[0].message, /DATABENTO_API_KEY/);
  assert.deepEqual(events[1], { type: 'close', reason: 'unavailable', recoverable: false });

  // Closing synchronously before microtask flush suppresses unavailable/close callbacks.
  const cancelledEvents = [];
  const cancelledSub = engine.subscribe('depth', { market: 'us', symbol: 'MSFT' }, ev => cancelledEvents.push(ev));
  cancelledSub.close();
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(cancelledEvents.length, 0);
});

test('depth hub (us) throttles latest-wins at 1500ms and tears down timer/socket on last unsub and engine.close()', async t => {
  const timers = installTimerRig(t);
  const connections = [];
  const engine = createTestEngine(t, {
    secrets: () => ({ databentoApiKey: 'db-test-secret-12345' }),
    connect: createMockDuplexConnector(connections),
  });

  const ev1 = [];
  const ev2 = [];
  const s1 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => ev1.push(ev));
  const s2 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => ev2.push(ev));

  assert.equal(connections.length, 1);
  assert.equal(connections[0].port, 13000);
  assert.equal(connections[0].host, 'xnas-itch.lsg.databento.com');
  assert.equal(timers.activeIntervalsByMs(1500).length, 1);

  const sock1 = connections[0].socket;
  sock1.emit('connect');
  assert.deepEqual(ev1[0], { type: 'open' });
  assert.deepEqual(ev2[0], { type: 'open' });

  // Complete Databento cram/success handshake and push 3 updates inside one 1500ms window.
  sock1.push('cram=challenge123\nsuccess=1|session_id=1\n');
  sock1.push(JSON.stringify({ levels: [{ bid_px: '100', ask_px: '101', bid_sz: 5, ask_sz: 5 }] }) + '\n');
  sock1.push(JSON.stringify({ levels: [{ bid_px: '101', ask_px: '102', bid_sz: 6, ask_sz: 7 }] }) + '\n');
  sock1.push(JSON.stringify({ levels: [{ bid_px: '102', ask_px: '103', bid_sz: 8, ask_sz: 9 }] }) + '\n');
  await flushStreams();
  assert.match(connections[0].written.join(''), /symbols=AAPL/);

  timers.tick(1499);
  assert.equal(ev1.filter(e => e.type === 'depth').length, 0);
  assert.equal(ev2.filter(e => e.type === 'depth').length, 0);

  timers.tick(1);
  const d1 = ev1.filter(e => e.type === 'depth');
  const d2 = ev2.filter(e => e.type === 'depth');
  assert.equal(d1.length, 1);
  assert.equal(d2.length, 1);
  assert.deepEqual(d1[0].bids, [[102, 8]]);
  assert.deepEqual(d1[0].asks, [[103, 9]]);
  assert.deepEqual(d2[0].bids, [[102, 8]]);
  assert.ok(Number.isFinite(d1[0].observedAt));

  // Idle 1500ms interval without new book snapshot does not re-emit stale depth.
  timers.tick(1500);
  assert.equal(ev1.filter(e => e.type === 'depth').length, 1);

  // Unsubscribing first subscriber keeps socket and 1500ms timer active for second subscriber.
  s1.close();
  assert.equal(sock1.destroyed, false);
  assert.equal(timers.activeIntervalsByMs(1500).length, 1);

  sock1.push(JSON.stringify({ levels: [{ bid_px: '104', ask_px: '105', bid_sz: 3, ask_sz: 4 }] }) + '\n');
  await flushStreams();
  timers.tick(1500);
  assert.equal(ev1.filter(e => e.type === 'depth').length, 1);
  assert.equal(ev2.filter(e => e.type === 'depth').length, 2);
  assert.deepEqual(ev2.at(-1).bids, [[104, 3]]);

  // Unsubscribing last subscriber clears 1500ms timer and destroys socket.
  s2.close();
  assert.equal(sock1.destroyed, true);
  assert.equal(timers.activeIntervalsByMs(1500).length, 0);
  assert.equal(timers.clearedIntervalsByMs(1500).length, 1);
  timers.tick(3000);
  assert.equal(ev2.filter(e => e.type === 'depth').length, 2);

  // Verify engine.close() tears down active depth hub timer and socket cleanly.
  const ev3 = [];
  engine.subscribe('depth', { market: 'us', symbol: 'MSFT' }, ev => ev3.push(ev));
  assert.equal(connections.length, 2);
  assert.equal(timers.activeIntervalsByMs(1500).length, 1);

  const sock2 = connections[1].socket;
  sock2.emit('connect');
  sock2.push('cram=challenge456\nsuccess=1|session_id=2\n');
  sock2.push(JSON.stringify({ levels: [{ bid_px: '400', ask_px: '401', bid_sz: 2, ask_sz: 2 }] }) + '\n');
  await flushStreams();

  await engine.close();
  assert.equal(sock2.destroyed, true);
  assert.equal(timers.activeIntervalsByMs(1500).length, 0);
  assert.equal(timers.clearedIntervalsByMs(1500).length, 2);

  timers.tick(3000);
  assert.equal(ev3.filter(e => e.type === 'depth').length, 0);
  assert.throws(() => engine.subscribe('depth', { market: 'us', symbol: 'NVDA' }, () => {}), { code: 'UNAVAILABLE' });
});
