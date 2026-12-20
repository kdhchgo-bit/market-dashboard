import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const enginePath = fileURLToPath(new URL('../electron/engine.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const preloadSource = `
import { EventEmitter } from 'node:events';
import { writeSync } from 'node:fs';
import net from 'node:net';
import { MessageChannel } from 'node:worker_threads';

const enginePortsById = new Map();
const clientPortsById = new Map();
const closedEnginePorts = new Set();
const closedClientPorts = new Set();
const socketsById = new Map();
const closedSockets = new Set();
const netSocketsById = new Map();
const closedNetSockets = new Set();
const abortedFetches = [];
let nextWsId = 1;
let nextNetId = 1;

// Adapt a Node worker_threads MessagePort to Electron's MessagePortMain contract
// while preserving real two-way MessageChannel delivery and close propagation.
class ElectronPortAdapter extends EventEmitter {
  #port;
  #clientId;
  #started = false;
  #closed = false;
  #queue = [];

  constructor(port, clientId) {
    super();
    this.#port = port;
    this.#clientId = clientId;
    this.#port.addEventListener('message', event => {
      if (this.#closed) return;
      if (!this.#started) {
        this.#queue.push(event.data);
        return;
      }
      this.emit('message', { data: event.data });
    });
    this.#port.addEventListener('close', () => {
      if (this.#closed) return;
      this.#closed = true;
      this.#queue.length = 0;
      this.emit('close');
    });
  }

  start() {
    if (this.#started) return;
    this.#started = true;
    this.#port.start();
    const queued = this.#queue.splice(0);
    queueMicrotask(() => {
      for (const data of queued) {
        if (this.#closed) return;
        this.emit('message', { data });
      }
    });
  }

  postMessage(msg) {
    if (this.#closed) return;
    try {
      this.#port.postMessage(msg);
    } catch {}
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue.length = 0;
    closedEnginePorts.add(this.#clientId);
    try {
      this.#port.close();
    } catch {}
    this.emit('close');
  }
}

class MockWebSocket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.id = nextWsId++;
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
    socketsById.set(this.id, this);
    process.send?.({ channel: 'ws-created', wsId: this.id, url });
    queueMicrotask(() => {
      if (this.readyState !== MockWebSocket.CONNECTING) return;
      this.readyState = MockWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    });
  }

  send(data) {
    this.sent.push(data);
  }

  close() {
    if (this.readyState >= MockWebSocket.CLOSING) return;
    this.readyState = MockWebSocket.CLOSED;
    closedSockets.add(this.id);
    process.send?.({ channel: 'ws-closed', wsId: this.id });
    this.dispatchEvent(new Event('close'));
  }

  emitTrade(payload) {
    if (this.readyState !== MockWebSocket.OPEN) return;
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

globalThis.WebSocket = MockWebSocket;

// Intercept all net.Socket connections so depth subscriptions stay strictly offline.
net.Socket.prototype.connect = function mockOfflineConnect(...args) {
  const netId = nextNetId++;
  const target = args[0] && typeof args[0] === 'object' ? args[0] : {};
  netSocketsById.set(netId, this);
  this.write = () => true;
  this.setTimeout = () => this;
  const originalDestroy = this.destroy.bind(this);
  this.destroy = err => {
    if (!closedNetSockets.has(netId)) {
      closedNetSockets.add(netId);
      process.send?.({ channel: 'net-closed', netId });
    }
    return originalDestroy(err);
  };
  process.send?.({ channel: 'net-created', netId, host: target.host ?? '', port: target.port ?? 0 });
  queueMicrotask(() => {
    if (!this.destroyed) this.emit('connect');
  });
  return this;
};

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/exchangeInfo')) {
    return Response.json({
      symbols: [{
        symbol: 'BTCUSDT',
        status: 'TRADING',
        isSpotTradingAllowed: true,
        baseAsset: 'BTC',
        quoteAsset: 'USDT',
        filters: [
          { filterType: 'PRICE_FILTER', tickSize: '0.01' },
          { filterType: 'LOT_SIZE', stepSize: '0.001' },
        ],
      }],
    });
  }
  if (u.includes('/depth')) {
    return Response.json({ bids: [['100.0', '2.0']], asks: [['101.0', '1.5']] });
  }
  if (u.includes('/aggTrades')) {
    const nowMs = Date.now();
    return Response.json([
      { a: 1001, T: nowMs - 2000, p: '100.5', q: '0.25', m: false },
      { a: 1002, T: nowMs - 1000, p: '100.0', q: '0.50', m: true },
    ]);
  }
  if (u.includes('/klines')) {
    const signal = init?.signal;
    process.send?.({ channel: 'fetch-started', url: u });
    if (signal?.aborted) {
      abortedFetches.push(u);
      process.send?.({ channel: 'fetch-aborted', url: u });
      throw new DOMException('Aborted', 'AbortError');
    }
    return await new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Offline slow klines timed out')), 10000);
      timer.unref?.();
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        abortedFetches.push(u);
        process.send?.({ channel: 'fetch-aborted', url: u });
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
  }
  throw new Error('Unexpected offline fetch URL: ' + u);
};

const parentPort = new EventEmitter();
parentPort.postMessage = msg => process.send?.({ channel: 'parent-out', msg });
process.parentPort = parentPort;

process.on('message', envelope => {
  if (!envelope || typeof envelope !== 'object') return;
  if (envelope.channel === 'parent-in') {
    if (envelope.data?.type === 'client') {
      const { port1, port2 } = new MessageChannel();
      const enginePort = new ElectronPortAdapter(port1, envelope.clientId);
      port2.on('message', msg => {
        process.send?.({ channel: 'port-out', clientId: envelope.clientId, msg });
      });
      port2.on('close', () => {
        closedClientPorts.add(envelope.clientId);
        process.send?.({ channel: 'port-closed-peer', clientId: envelope.clientId });
      });
      port2.start();
      enginePortsById.set(envelope.clientId, enginePort);
      clientPortsById.set(envelope.clientId, port2);
      parentPort.emit('message', { data: { type: 'client' }, ports: [enginePort] });
      return;
    }
    parentPort.emit('message', { data: envelope.data, ports: [] });
    return;
  }
  if (envelope.channel === 'port-in') {
    clientPortsById.get(envelope.clientId)?.postMessage(envelope.data);
    return;
  }
  if (envelope.channel === 'port-close') {
    clientPortsById.get(envelope.clientId)?.close();
    return;
  }
  if (envelope.channel === 'ws-emit-trade') {
    socketsById.get(envelope.wsId)?.emitTrade(envelope.payload);
  }
});

const realExit = process.exit.bind(process);
process.exit = (code = 0) => {
  const report = {
    code,
    resources: process.getActiveResourcesInfo(),
    closedEnginePorts: [...closedEnginePorts],
    closedClientPorts: [...closedClientPorts],
    closedSockets: [...closedSockets],
    closedNetSockets: [...closedNetSockets],
    abortedFetches,
  };
  writeSync(2, '__ENGINE_EXIT_REPORT__' + JSON.stringify(report) + '\\n');
  realExit(code);
};
`;

const preloadDataUrl = 'data:text/javascript;base64,' + Buffer.from(preloadSource, 'utf8').toString('base64');

function makeTempWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-shutdown-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [
      { rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' },
      { rank: 2, symbol: 'ETHUSDT', name: 'Ethereum', exchange: 'spot', instrument: 'ETHUSDT' },
    ],
  }));
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return { dir, ranksFile };
}

function spawnEngine(t, dir, ranksFile) {
  const child = spawn(
    process.execPath,
    ['--import', preloadDataUrl, enginePath, dir, ranksFile],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );

  const messages = [];
  const waiters = [];
  let stderr = '';
  let exitReport = null;

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    stderr += chunk;
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith('__ENGINE_EXIT_REPORT__')) {
        exitReport = JSON.parse(line.slice('__ENGINE_EXIT_REPORT__'.length));
      }
    }
  });

  child.on('message', envelope => {
    messages.push(envelope);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter.predicate(envelope)) {
        waiters.splice(i, 1);
        waiter.resolve(envelope);
      }
    }
  });

  const exitPromise = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill(); } catch {}
      await Promise.race([exitPromise, sleep(1000)]);
    }
  });

  function waitForEnvelope(predicate, timeoutMs = 3000) {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for engine message; stderr=${stderr}`));
      }, timeoutMs);
      const entry = {
        predicate,
        resolve(envelope) {
          clearTimeout(timer);
          resolve(envelope);
        },
      };
      waiters.push(entry);
    });
  }

  function attachClient(clientId) {
    child.send({ channel: 'parent-in', clientId, data: { type: 'client' } });
    return {
      send(data) {
        child.send({ channel: 'port-in', clientId, data });
      },
      closePort() {
        child.send({ channel: 'port-close', clientId });
      },
      waitMessage(predicate, timeoutMs = 3000) {
        return waitForEnvelope(
          env => env.channel === 'port-out' && env.clientId === clientId && predicate(env.msg),
          timeoutMs,
        ).then(env => env.msg);
      },
      received() {
        return messages
          .filter(env => env.channel === 'port-out' && env.clientId === clientId)
          .map(env => env.msg);
      },
    };
  }

  return {
    messages,
    attachClient,
    sendParent(data) {
      child.send({ channel: 'parent-in', data });
    },
    emitTrade(wsId, payload) {
      child.send({ channel: 'ws-emit-trade', wsId, payload });
    },
    waitForEnvelope,
    waitExit: () => exitPromise,
    getExitReport: () => exitReport,
  };
}

test('disconnecting one client MessagePort cleans up its controllers and trades/depth subs while client 2 continues working', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);

  harness.sendParent({ type: 'secrets', secrets: { databentoApiKey: 'test-databento-key-12345' } });
  const c1 = harness.attachClient('c1');
  const c2 = harness.attachClient('c2');

  // Client 1 starts an in-flight RPC call whose mocked fetch stays pending until aborted.
  c1.send({
    kind: 'call',
    id: 'c1-bars',
    method: 'bars.get',
    params: { market: 'crypto', symbol: 'ETHUSDT', interval: '1m', from: 1700000000, to: 1700003600 },
  });
  await harness.waitForEnvelope(env => env.channel === 'fetch-started' && env.url.includes('ETHUSDT'));

  // Client 1 opens unique trades (ETHUSDT), shared trades (BTCUSDT), and US depth (AAPL) subscriptions.
  c1.send({ kind: 'sub', id: 'c1-eth', channel: 'trades', params: { market: 'crypto', symbol: 'ETHUSDT' } });
  const ethWs = await harness.waitForEnvelope(env => env.channel === 'ws-created' && env.url.includes('ethusdt'));
  await c1.waitMessage(m => m.kind === 'event' && m.id === 'c1-eth' && m.event?.type === 'open');

  c1.send({ kind: 'sub', id: 'c1-btc', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  const btcWs = await harness.waitForEnvelope(env => env.channel === 'ws-created' && env.url.includes('btcusdt'));
  await c1.waitMessage(m => m.kind === 'event' && m.id === 'c1-btc' && m.event?.type === 'open');

  c1.send({ kind: 'sub', id: 'c1-depth', channel: 'depth', params: { market: 'us', symbol: 'AAPL' } });
  const depthNet = await harness.waitForEnvelope(env => env.channel === 'net-created');
  await c1.waitMessage(m => m.kind === 'event' && m.id === 'c1-depth' && m.event?.type === 'open');

  // Client 2 shares the BTCUSDT trades hub and verifies normal RPC operation.
  c2.send({ kind: 'sub', id: 'c2-btc', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await c2.waitMessage(m => m.kind === 'event' && m.id === 'c2-btc' && m.event?.type === 'open');

  c2.send({ kind: 'call', id: 'c2-access-1', method: 'access.get', params: {} });
  const c2Access1 = await c2.waitMessage(m => m.id === 'c2-access-1');
  assert.deepEqual(c2Access1, {
    kind: 'res',
    id: 'c2-access-1',
    ok: true,
    data: { kr: false, us: false, usDepth: true },
  });

  // Disconnect client 1 via MessagePort.close().
  const c1CountAtClose = c1.received().length;
  c1.closePort();

  // Client 1's controller aborts and its exclusive trades & depth hubs clean up immediately.
  await harness.waitForEnvelope(env => env.channel === 'fetch-aborted' && env.url.includes('ETHUSDT'));
  await harness.waitForEnvelope(env => env.channel === 'ws-closed' && env.wsId === ethWs.wsId);
  await harness.waitForEnvelope(env => env.channel === 'net-closed' && env.netId === depthNet.netId);

  // Shared BTCUSDT WebSocket must stay open because client 2 is still subscribed.
  const btcClosedEarly = harness.messages.some(env => env.channel === 'ws-closed' && env.wsId === btcWs.wsId);
  assert.equal(btcClosedEarly, false);

  // Client 2 still receives live trades and completes RPC calls while client 1 receives nothing more.
  harness.emitTrade(btcWs.wsId, {
    e: 'aggTrade',
    T: 1700000010 * 1000,
    p: '50100',
    q: '0.4',
    m: false,
    a: 77,
  });
  const c2Trade = await c2.waitMessage(
    m => m.kind === 'event' && m.id === 'c2-btc' && m.event?.type === 'trades',
  );
  assert.equal(c2Trade.event.items[0].price, 50100);
  assert.equal(c1.received().length, c1CountAtClose);

  c2.send({ kind: 'call', id: 'c2-snap', method: 'depth.snapshot', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  const c2Snap = await c2.waitMessage(m => m.id === 'c2-snap');
  assert.equal(c2Snap.ok, true);
  assert.deepEqual(c2Snap.data.bids, [[100, 2]]);

  // Shutdown cleans up remaining client 2 and exits 0 in <2s.
  const shutdownStart = performance.now();
  harness.sendParent({ type: 'shutdown' });
  const exit = await harness.waitExit();
  const elapsedMs = performance.now() - shutdownStart;

  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
  assert.ok(elapsedMs < 2000, `Expected shutdown < 2000ms, took ${elapsedMs.toFixed(1)}ms`);

  const report = harness.getExitReport();
  assert.ok(report);
  assert.ok(report.closedEnginePorts.includes('c2'));
  assert.ok(report.closedSockets.includes(btcWs.wsId));
  assert.equal(report.resources.includes('Timeout'), false);
  assert.equal(report.resources.includes('Immediate'), false);
});

test('parentPort shutdown completes engine.close(), closes client ports, truncates SQLite WAL, and exits 0 in <2s', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);
  const c1 = harness.attachClient('c1');
  const c2 = harness.attachClient('c2');

  // Enable orderHistory recording so SQLite opens in WAL mode and commits rows to the WAL file.
  c1.send({
    kind: 'call',
    id: 'rec-start',
    method: 'orderHistory.setRecording',
    params: { market: 'crypto', symbol: 'BTCUSDT', enabled: true },
  });
  const recRes = await c1.waitMessage(m => m.id === 'rec-start');
  assert.equal(recRes.ok, true);

  // Wait until the initial offline recording cycle has written a snapshot/footprint to SQLite WAL.
  let checked = null;
  for (let i = 0; i < 20; i += 1) {
    const readId = `rec-read-${i}`;
    c1.send({ kind: 'call', id: readId, method: 'orderHistory.read', params: { market: 'crypto', symbol: 'BTCUSDT' } });
    const readRes = await c1.waitMessage(m => m.id === readId);
    assert.equal(readRes.ok, true);
    if (readRes.data.checked != null) {
      checked = readRes.data.checked;
      break;
    }
    await sleep(25);
  }
  assert.notEqual(checked, null);

  const sqliteFile = join(dir, 'order-history.local.sqlite');
  const walFile = sqliteFile + '-wal';
  assert.equal(existsSync(sqliteFile), true);
  assert.equal(existsSync(walFile), true);
  assert.ok(statSync(walFile).size > 0, 'Expected non-empty SQLite WAL before shutdown');

  // Open an active subscription on c1 and an active in-flight RPC on c2.
  c1.send({ kind: 'sub', id: 'c1-sub', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  const wsCreated = await harness.waitForEnvelope(env => env.channel === 'ws-created');
  await c1.waitMessage(m => m.kind === 'event' && m.id === 'c1-sub' && m.event?.type === 'open');

  c2.send({
    kind: 'call',
    id: 'c2-slow',
    method: 'bars.get',
    params: { market: 'crypto', symbol: 'ETHUSDT', interval: '1m', from: 1700000000, to: 1700003600 },
  });
  await harness.waitForEnvelope(env => env.channel === 'fetch-started' && env.url.includes('ETHUSDT'));

  const shutdownStart = performance.now();
  harness.sendParent({ type: 'shutdown' });
  const exit = await harness.waitExit();
  const elapsedMs = performance.now() - shutdownStart;

  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
  assert.ok(elapsedMs < 2000, `Expected graceful shutdown < 2000ms, took ${elapsedMs.toFixed(1)}ms`);

  const report = harness.getExitReport();
  assert.ok(report, 'Expected pre-exit report before process.exit(0)');
  assert.equal(report.code, 0);
  assert.ok(report.closedEnginePorts.includes('c1'));
  assert.ok(report.closedEnginePorts.includes('c2'));
  assert.ok(report.closedSockets.includes(wsCreated.wsId));
  assert.ok(report.abortedFetches.some(u => u.includes('ETHUSDT')));
  assert.equal(report.resources.includes('Timeout'), false);
  assert.equal(report.resources.includes('Immediate'), false);

  // Verify SQLite WAL was checkpointed/truncated and file locks are released.
  if (existsSync(walFile)) {
    assert.equal(statSync(walFile).size, 0);
  }
  rmSync(dir, { recursive: true, force: false });
  assert.equal(existsSync(dir), false);
});
