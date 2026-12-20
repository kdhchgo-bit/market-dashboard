import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const enginePath = fileURLToPath(new URL('../electron/engine.mjs', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Preload injected into the spawned electron/engine.mjs child process to provide
// real MessageChannel pairs, offline fetch/WebSocket/net mocks, and exit diagnostics.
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
const pendingKlines = new Map();
const abortedFetches = [];
let nextWsId = 1;

/** Adapts a Node worker_threads MessagePort to Electron's MessagePortMain contract. */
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

net.Socket.prototype.connect = function mockOfflineConnect() {
  this.write = () => true;
  this.setTimeout = () => this;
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
    return await new Promise((resolve, reject) => {
      const entry = {
        resolve: bars => resolve(Response.json(bars)),
      };
      const timer = setTimeout(() => {
        pendingKlines.delete(u);
        reject(new Error('Offline slow klines timed out'));
      }, 10000);
      timer.unref?.();
      entry.timer = timer;
      pendingKlines.set(u, entry);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        pendingKlines.delete(u);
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
      // Keep port1 as the window/client port so port1.close() exercises real cross-port teardown.
      const { port1, port2 } = new MessageChannel();
      const enginePort = new ElectronPortAdapter(port2, envelope.clientId);
      port1.on('message', msg => {
        process.send?.({ channel: 'port-out', clientId: envelope.clientId, msg });
      });
      port1.on('close', () => {
        closedClientPorts.add(envelope.clientId);
        process.send?.({ channel: 'port-closed-peer', clientId: envelope.clientId });
      });
      port1.start();
      enginePortsById.set(envelope.clientId, enginePort);
      clientPortsById.set(envelope.clientId, port1);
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
    return;
  }
  if (envelope.channel === 'resolve-klines') {
    for (const [u, entry] of [...pendingKlines.entries()]) {
      if (!envelope.match || u.includes(envelope.match)) {
        clearTimeout(entry.timer);
        pendingKlines.delete(u);
        entry.resolve(envelope.bars ?? []);
      }
    }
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
    abortedFetches,
  };
  writeSync(2, '__ENGINE_EXIT_REPORT__' + JSON.stringify(report) + '\\n');
  realExit(code);
};
`;

const preloadDataUrl = 'data:text/javascript;base64,' + Buffer.from(preloadSource, 'utf8').toString('base64');

function makeTempWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-concurrent-'));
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
      call(id, method, params = {}) {
        const responsePromise = waitForEnvelope(
          env => env.channel === 'port-out' && env.clientId === clientId && env.msg?.kind === 'res' && env.msg?.id === id,
        ).then(env => env.msg);
        child.send({ channel: 'port-in', clientId, data: { kind: 'call', id, method, params } });
        return responsePromise;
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
    resolveKlines(match, bars) {
      child.send({ channel: 'resolve-klines', match, bars });
    },
    waitForEnvelope,
    waitExit: () => exitPromise,
    getExitReport: () => exitReport,
  };
}

test('3 concurrent MessageChannel clients run isolated RPCs, share trades hub across port1.close(), and truncate SQLite WAL on shutdown', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);

  harness.sendParent({ type: 'secrets', secrets: { databentoApiKey: 'test-databento-key-12345' } });

  // Simulate main window (c1) and 2 detached windows (c2, c3) connected concurrently.
  const c1 = harness.attachClient('c1');
  const c2 = harness.attachClient('c2');
  const c3 = harness.attachClient('c3');

  // Seed one alert rule via c1 so alerts.get returns non-empty verifiable state.
  const seedAlertRes = await c1.call('seed-alert', 'alerts.change', {
    action: 'create',
    alert: {
      id: 'p1',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 60000 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      title: 'BTC > 60000',
    },
  });
  assert.equal(seedAlertRes.ok, true);
  assert.equal(seedAlertRes.data.snapshot.rules.length, 1);

  // 1) All 3 clients call access.get, ranks.get, and alerts.get concurrently with identical
  // numeric IDs (1, 2, 3) rotated across methods so any cross-port ID collision is caught.
  const [
    c1Access, c1Ranks, c1Alerts,
    c2Ranks, c2Alerts, c2Access,
    c3Alerts, c3Access, c3Ranks,
  ] = await Promise.all([
    c1.call(1, 'access.get', {}),
    c1.call(2, 'ranks.get', {}),
    c1.call(3, 'alerts.get', {}),
    c2.call(1, 'ranks.get', {}),
    c2.call(2, 'alerts.get', {}),
    c2.call(3, 'access.get', {}),
    c3.call(1, 'alerts.get', {}),
    c3.call(2, 'access.get', {}),
    c3.call(3, 'ranks.get', {}),
  ]);

  for (const res of [c1Access, c2Access, c3Access]) {
    assert.equal(res.ok, true);
    assert.deepEqual(res.data, { kr: false, us: false, usDepth: true });
  }
  for (const res of [c1Ranks, c2Ranks, c3Ranks]) {
    assert.equal(res.ok, true);
    assert.equal(res.data.crypto[0].symbol, 'BTCUSDT');
    assert.equal(res.data.kr[0].symbol, '005930');
  }
  for (const res of [c1Alerts, c2Alerts, c3Alerts]) {
    assert.equal(res.ok, true);
    assert.equal(res.data.rules.length, 1);
    assert.equal(res.data.rules[0].key, 'spot/BTCUSDT/1m/p1');
  }

  // Verify response IDs stayed strictly bound to each client's own request method.
  assert.equal(c1Access.id, 1);
  assert.equal(c2Ranks.id, 1);
  assert.equal(c3Alerts.id, 1);

  // 2) Verify in-flight same-ID isolation: c1 holds id: 10 pending on slow /klines fetch while
  // c2 and c3 concurrently reuse id: 10 for access.get / alerts.get, and duplicate id: 10 on c1 fails with CONFLICT.
  const c1SlowBars = c1.waitMessage(m => m.kind === 'res' && m.id === 10 && m.ok === true);
  c1.send({
    kind: 'call',
    id: 10,
    method: 'bars.get',
    params: {
      market: 'crypto',
      symbol: 'ETHUSDT',
      interval: '1m',
      from: 1700000000,
      to: 1700003600,
    },
  });
  await harness.waitForEnvelope(env => env.channel === 'fetch-started' && env.url.includes('ETHUSDT'));

  const c1DupPromise = c1.waitMessage(m => m.kind === 'res' && m.id === 10 && m.ok === false);
  c1.send({ kind: 'call', id: 10, method: 'access.get', params: {} });

  const [c1Dup, c2SameId, c3SameId] = await Promise.all([
    c1DupPromise,
    c2.call(10, 'access.get', {}),
    c3.call(10, 'alerts.get', {}),
  ]);
  assert.equal(c1Dup.ok, false);
  assert.equal(c1Dup.error.code, 'CONFLICT');
  assert.equal(c2SameId.ok, true);
  assert.deepEqual(c2SameId.data, { kr: false, us: false, usDepth: true });
  assert.equal(c3SameId.ok, true);
  assert.equal(c3SameId.data.rules.length, 1);
  assert.equal(c3SameId.data.rules[0].key, 'spot/BTCUSDT/1m/p1');

  harness.resolveKlines('ETHUSDT', [[1700000040000, '2000', '2010', '1990', '2005', '12']]);
  const c1BarsRes = await c1SlowBars;
  assert.equal(c1BarsRes.ok, true);
  assert.equal(c1BarsRes.id, 10);
  assert.equal(c1BarsRes.data.bars.length, 1);
  assert.equal(c1.received().filter(m => m.kind === 'res' && m.id === 10).length, 2);

  // 3) c1 and c2 subscribe concurrently to the same trades hub (sharing one WebSocket).
  c1.send({ kind: 'sub', id: 'shared-sub', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  c2.send({ kind: 'sub', id: 'shared-sub', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });

  const btcWs = await harness.waitForEnvelope(env => env.channel === 'ws-created' && env.url.includes('btcusdt'));
  await Promise.all([
    c1.waitMessage(m => m.kind === 'event' && m.id === 'shared-sub' && m.event?.type === 'open'),
    c2.waitMessage(m => m.kind === 'event' && m.id === 'shared-sub' && m.event?.type === 'open'),
  ]);
  const wsCreatedCount = harness.messages.filter(env => env.channel === 'ws-created').length;
  assert.equal(wsCreatedCount, 1, 'c1 and c2 must share a single WebSocket trades hub');

  // Both c1 and c2 receive the initial trade batch.
  harness.emitTrade(btcWs.wsId, {
    e: 'aggTrade',
    T: 1700000005 * 1000,
    p: '50000',
    q: '0.3',
    m: false,
    a: 501,
  });
  const [c1Trade1, c2Trade1] = await Promise.all([
    c1.waitMessage(m => m.kind === 'event' && m.id === 'shared-sub' && m.event?.type === 'trades'),
    c2.waitMessage(m => m.kind === 'event' && m.id === 'shared-sub' && m.event?.type === 'trades'),
  ]);
  assert.equal(c1Trade1.event.items[0].price, 50000);
  assert.equal(c2Trade1.event.items[0].price, 50000);

  // Close c1's port (port1.close()); c1 must be cleaned up while c2 keeps receiving trades.
  const c1CountAtClose = c1.received().length;
  c1.closePort();
  await harness.waitForEnvelope(env => env.channel === 'port-closed-peer' && env.clientId === 'c1');

  const closedBeforeSecondTrade = harness.messages.some(env => env.channel === 'ws-closed' && env.wsId === btcWs.wsId);
  assert.equal(closedBeforeSecondTrade, false, 'Shared trades WebSocket must stay open for c2');

  harness.emitTrade(btcWs.wsId, {
    e: 'aggTrade',
    T: 1700000010 * 1000,
    p: '50250',
    q: '0.5',
    m: true,
    a: 502,
  });
  const c2Trade2 = await c2.waitMessage(
    m => m.kind === 'event' && m.id === 'shared-sub' && m.event?.type === 'trades' && m.event.items[0].price === 50250,
  );
  assert.equal(c2Trade2.event.items[0].price, 50250);
  assert.equal(c1.received().length, c1CountAtClose);

  // c2 and c3 remain operational for RPC calls after c1 disconnects.
  const [c2StillOk, c3StillOk] = await Promise.all([
    c2.call(20, 'ranks.get', {}),
    c3.call(20, 'access.get', {}),
  ]);
  assert.equal(c2StillOk.ok, true);
  assert.equal(c3StillOk.ok, true);

  // Enable orderHistory recording so SQLite opens in WAL mode with non-empty WAL bytes.
  const recRes = await c3.call('rec-start', 'orderHistory.setRecording', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(recRes.ok, true);

  let checked = null;
  for (let i = 0; i < 20; i += 1) {
    const readRes = await c3.call(`rec-read-${i}`, 'orderHistory.read', { market: 'crypto', symbol: 'BTCUSDT' });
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

  // 4) { type: 'shutdown' } closes remaining clients (c2, c3), closes WS, and truncates SQLite WAL cleanly.
  const shutdownStart = performance.now();
  harness.sendParent({ type: 'shutdown' });
  const exit = await harness.waitExit();
  const elapsedMs = performance.now() - shutdownStart;

  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
  assert.ok(elapsedMs < 2000, `Expected graceful shutdown < 2000ms, took ${elapsedMs.toFixed(1)}ms`);

  const report = harness.getExitReport();
  assert.ok(report);
  assert.equal(report.code, 0);
  assert.ok(report.closedEnginePorts.includes('c2'));
  assert.ok(report.closedEnginePorts.includes('c3'));
  assert.ok(report.closedSockets.includes(btcWs.wsId));
  assert.equal(report.resources.includes('Timeout'), false);
  assert.equal(report.resources.includes('Immediate'), false);

  if (existsSync(walFile)) {
    assert.equal(statSync(walFile).size, 0);
  }
  rmSync(dir, { recursive: true, force: false });
  assert.equal(existsSync(dir), false);
});
