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

const portsById = new Map();
const closedPorts = new Set();
const socketsById = new Map();
const closedSockets = new Set();
let nextWsId = 1;

class MockMessagePortMain extends EventEmitter {
  #clientId;
  #started = false;
  #closed = false;
  #queue = [];

  constructor(clientId) {
    super();
    this.#clientId = clientId;
  }

  start() {
    if (this.#started) return;
    this.#started = true;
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
    process.send?.({ channel: 'port-out', clientId: this.#clientId, msg });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#queue.length = 0;
    closedPorts.add(this.#clientId);
    process.send?.({ channel: 'port-closed', clientId: this.#clientId });
    this.emit('close');
  }

  deliverFromHost(data) {
    if (this.#closed) return;
    if (!this.#started) {
      this.#queue.push(data);
      return;
    }
    this.emit('message', { data });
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
    this.closeCalls = 0;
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
    this.closeCalls += 1;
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
    return Response.json({ bids: [['100.0', '1.0']], asks: [['101.0', '1.0']] });
  }
  if (u.includes('/aggTrades')) {
    return Response.json([]);
  }
  if (u.includes('/klines')) {
    const signal = init?.signal;
    process.send?.({ channel: 'fetch-started', url: u });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return await new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Offline slow klines timed out')), 10000);
      timer.unref?.();
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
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
      const port = new MockMessagePortMain(envelope.clientId);
      portsById.set(envelope.clientId, port);
      parentPort.emit('message', { data: { type: 'client' }, ports: [port] });
      return;
    }
    parentPort.emit('message', { data: envelope.data, ports: [] });
    return;
  }
  if (envelope.channel === 'port-in') {
    portsById.get(envelope.clientId)?.deliverFromHost(envelope.data);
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
    closedPorts: [...closedPorts],
    closedSockets: [...closedSockets],
  };
  writeSync(2, '__ENGINE_EXIT_REPORT__' + JSON.stringify(report) + '\\n');
  realExit(code);
};
`;

const preloadDataUrl = 'data:text/javascript;base64,' + Buffer.from(preloadSource, 'utf8').toString('base64');

function makeTempWorkspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-proto-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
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

  function waitForNextEnvelope(predicate, startIndex, timeoutMs = 3000) {
    const existing = messages.slice(startIndex).find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for next engine message`));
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

  function sendParent(data) {
    child.send({ channel: 'parent-in', data });
  }

  function emitTrade(wsId, payload) {
    child.send({ channel: 'ws-emit-trade', wsId, payload });
  }

  return {
    child,
    messages,
    attachClient,
    sendParent,
    emitTrade,
    waitForEnvelope,
    waitForNextEnvelope,
    waitExit: () => exitPromise,
    getExitReport: () => exitReport,
    getStderr: () => stderr,
  };
}

test('engine.mjs guards unknown/prototype RPC methods, ignores malformed messages, enforces CONFLICT and ABORTED', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);
  const client = harness.attachClient('c1');

  client.send({ kind: 'call', id: 'init-access', method: 'access.get', params: {} });
  const initRes = await client.waitMessage(m => m.id === 'init-access');
  assert.deepEqual(initRes, {
    kind: 'res',
    id: 'init-access',
    ok: true,
    data: { kr: false, us: false, usDepth: false },
  });

  harness.sendParent({ type: 'secrets', secrets: { kiwoomAppKey: 'demo-key', kiwoomSecretKey: 'demo-secret' } });
  client.send({ kind: 'call', id: 'sec-access', method: 'access.get', params: {} });
  const secRes = await client.waitMessage(m => m.id === 'sec-access');
  assert.deepEqual(secRes, {
    kind: 'res',
    id: 'sec-access',
    ok: true,
    data: { kr: true, us: false, usDepth: false },
  });

  // Unknown and prototype-property RPC method names must fail cleanly with INVALID_ARGUMENT.
  const badMethods = ['toString', '__proto__', 'constructor', 'valueOf', 'hasOwnProperty', 'does.not.exist', 123, null];
  for (let i = 0; i < badMethods.length; i += 1) {
    const id = `bad-method-${i}`;
    client.send({ kind: 'call', id, method: badMethods[i], params: {} });
    const res = await client.waitMessage(m => m.id === id);
    assert.equal(res.kind, 'res');
    assert.equal(res.id, id);
    assert.equal(res.ok, false);
    assert.equal(res.error?.code, 'INVALID_ARGUMENT');
    assert.equal(typeof res.error?.message, 'string');
    assert.equal(res.error?.retryable, false);
  }

  // Malformed messages (null, non-object, missing/null id, unknown kind, orphan cancel/unsub/ack).
  client.send(null);
  client.send(undefined);
  client.send('not-an-object');
  client.send(42);
  client.send({ kind: 'call', method: 'access.get' });
  client.send({ kind: 'call', id: null, method: 'access.get' });
  client.send({ kind: 'bogus', id: 'bogus-1' });
  client.send({ kind: 'cancel', id: 'never-started' });
  client.send({ kind: 'unsub', id: 'never-subscribed' });
  client.send({ kind: 'ack', id: 'never-subscribed', seq: 1 });

  client.send({ kind: 'call', id: 'after-malformed', method: 'ranks.get', params: {} });
  const ranksRes = await client.waitMessage(m => m.id === 'after-malformed');
  assert.equal(ranksRes.ok, true);
  assert.equal(ranksRes.data.crypto[0].symbol, 'BTCUSDT');

  // Duplicate in-flight request ID -> CONFLICT; cancel -> ABORTED; ID freed afterwards.
  const slowFrom = 1700000000;
  const slowTo = 1700003600;
  client.send({
    kind: 'call',
    id: 'slow-1',
    method: 'bars.get',
    params: { market: 'crypto', symbol: 'BTCUSDT', interval: '1m', from: slowFrom, to: slowTo },
  });
  await harness.waitForEnvelope(env => env.channel === 'fetch-started' && env.url.includes('/klines'));

  client.send({ kind: 'call', id: 'slow-1', method: 'access.get', params: {} });
  const conflictRes = await client.waitMessage(
    m => m.id === 'slow-1' && m.error?.code === 'CONFLICT',
  );
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.error.code, 'CONFLICT');

  client.send({ kind: 'cancel', id: 'slow-1' });
  const abortedRes = await client.waitMessage(
    m => m.id === 'slow-1' && m.error?.code === 'ABORTED',
  );
  assert.equal(abortedRes.ok, false);
  assert.equal(abortedRes.error.code, 'ABORTED');

  // Request ID is reusable once aborted/settled.
  client.send({ kind: 'call', id: 'slow-1', method: 'access.get', params: {} });
  const reuseRes = await client.waitMessage(m => m.id === 'slow-1' && m.ok === true);
  assert.equal(reuseRes.ok, true);

  harness.sendParent({ type: 'shutdown' });
  const exit = await harness.waitExit();
  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
});

test('engine.mjs handles subscription flow control ack, duplicate sub CONFLICT, prototype channel guard, and unsub', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);
  const client = harness.attachClient('sub-client');

  for (const [idx, channel] of ['toString', '__proto__', 'unknown'].entries()) {
    const id = `bad-sub-${idx}`;
    client.send({ kind: 'sub', id, channel, params: {} });
    const res = await client.waitMessage(m => m.id === id);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'INVALID_ARGUMENT');
  }

  client.send({
    kind: 'sub',
    id: 'sub-1',
    channel: 'trades',
    params: { market: 'crypto', symbol: 'BTCUSDT' },
  });

  const wsCreated = await harness.waitForEnvelope(env => env.channel === 'ws-created');
  await client.waitMessage(m => m.kind === 'event' && m.id === 'sub-1' && m.event?.type === 'open');
  await client.waitMessage(m => m.kind === 'event' && m.id === 'sub-1' && m.event?.type === 'status');

  // Duplicate active subscription ID -> CONFLICT.
  client.send({
    kind: 'sub',
    id: 'sub-1',
    channel: 'trades',
    params: { market: 'crypto', symbol: 'BTCUSDT' },
  });
  const dupSubRes = await client.waitMessage(m => m.kind === 'res' && m.id === 'sub-1');
  assert.equal(dupSubRes.ok, false);
  assert.equal(dupSubRes.error.code, 'CONFLICT');

  // Emit 4 trade batches (maxInFlight = 4), waiting for each 50ms flush.
  const tradeSeqs = [];
  for (let i = 1; i <= 4; i += 1) {
    const startIdx = harness.messages.length;
    harness.emitTrade(wsCreated.wsId, {
      e: 'aggTrade',
      T: (1700000000 + i) * 1000,
      p: String(50000 + i),
      q: '0.1',
      m: false,
      a: i,
    });
    const env = await harness.waitForNextEnvelope(
      e => e.channel === 'port-out' && e.clientId === 'sub-client'
        && e.msg.kind === 'event' && e.msg.id === 'sub-1' && e.msg.event?.type === 'trades',
      startIdx,
    );
    tradeSeqs.push(env.msg.seq);
  }
  assert.equal(tradeSeqs.length, 4);

  // 5th trade batch must remain buffered while 4 trade events are unacknowledged.
  harness.emitTrade(wsCreated.wsId, {
    e: 'aggTrade',
    T: 1700000005 * 1000,
    p: '50005',
    q: '0.2',
    m: true,
    a: 5,
  });
  await sleep(110);
  const beforeAckTrades = client.received().filter(
    m => m.kind === 'event' && m.id === 'sub-1' && m.event?.type === 'trades',
  );
  assert.equal(beforeAckTrades.length, 4);

  // Invalid acks must be ignored without releasing backpressure.
  client.send({ kind: 'ack', id: 'sub-1', seq: 0 });
  client.send({ kind: 'ack', id: 'sub-1', seq: -1 });
  client.send({ kind: 'ack', id: 'sub-1', seq: 'bad' });
  client.send({ kind: 'ack', id: 'sub-1', seq: 1.5 });
  await sleep(40);
  assert.equal(
    client.received().filter(m => m.kind === 'event' && m.id === 'sub-1' && m.event?.type === 'trades').length,
    4,
  );

  // Valid ack releases the buffered 5th batch immediately.
  const preAckCount = harness.messages.length;
  client.send({ kind: 'ack', id: 'sub-1', seq: tradeSeqs[0] });
  const fifthEnv = await harness.waitForNextEnvelope(
    e => e.channel === 'port-out' && e.clientId === 'sub-client'
      && e.msg.kind === 'event' && e.msg.id === 'sub-1' && e.msg.event?.type === 'trades',
    preAckCount,
  );
  assert.equal(fifthEnv.msg.event.items[0].id, 5);
  assert.equal(fifthEnv.msg.seq, tradeSeqs[3] + 1);

  // Unsub closes the hub WebSocket and prevents further deliveries.
  client.send({ kind: 'unsub', id: 'sub-1' });
  await harness.waitForEnvelope(env => env.channel === 'ws-closed' && env.wsId === wsCreated.wsId);
  const countAfterUnsub = client.received().length;
  harness.emitTrade(wsCreated.wsId, {
    e: 'aggTrade',
    T: 1700000006 * 1000,
    p: '50006',
    q: '0.3',
    m: false,
    a: 6,
  });
  await sleep(80);
  assert.equal(client.received().length, countAfterUnsub);

  // Same subscription ID can be re-subscribed cleanly after unsub.
  client.send({
    kind: 'sub',
    id: 'sub-1',
    channel: 'trades',
    params: { market: 'crypto', symbol: 'BTCUSDT' },
  });
  await harness.waitForEnvelope(env => env.channel === 'ws-created' && env.wsId !== wsCreated.wsId);
  client.send({ kind: 'unsub', id: 'sub-1' });

  harness.sendParent({ type: 'shutdown' });
  const exit = await harness.waitExit();
  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);
});

test('engine.mjs shutdown cleanly closes ports, subscriptions, timers, and SQLite WAL locks', async t => {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);
  const c1 = harness.attachClient('c1');
  const c2 = harness.attachClient('c2');

  // Open SQLite and start background recording timer via orderHistory.setRecording.
  c1.send({
    kind: 'call',
    id: 'rec-on',
    method: 'orderHistory.setRecording',
    params: { market: 'crypto', symbol: 'BTCUSDT', enabled: true },
  });
  const recRes = await c1.waitMessage(m => m.id === 'rec-on');
  assert.equal(recRes.ok, true);

  const sqliteFile = join(dir, 'order-history.local.sqlite');
  assert.equal(existsSync(sqliteFile), true);

  // Start an active subscription on c2 so shutdown must clean up both port and socket.
  c2.send({
    kind: 'sub',
    id: 'c2-sub',
    channel: 'trades',
    params: { market: 'crypto', symbol: 'BTCUSDT' },
  });
  const wsCreated = await harness.waitForEnvelope(env => env.channel === 'ws-created');
  await c2.waitMessage(m => m.kind === 'event' && m.id === 'c2-sub' && m.event?.type === 'open');

  // Idempotent shutdown: sending twice should cleanly close once and exit 0.
  harness.sendParent({ type: 'shutdown' });
  harness.sendParent({ type: 'shutdown' });

  const exit = await harness.waitExit();
  assert.equal(exit.code, 0);
  assert.equal(exit.signal, null);

  const report = harness.getExitReport();
  assert.ok(report, 'Expected pre-exit report from engine process');
  assert.equal(report.code, 0);
  assert.ok(report.closedPorts.includes('c1'));
  assert.ok(report.closedPorts.includes('c2'));
  assert.ok(report.closedSockets.includes(wsCreated.wsId));
  assert.equal(report.resources.includes('Timeout'), false);
  assert.equal(report.resources.includes('Immediate'), false);

  // Verify SQLite WAL was checkpointed/truncated and no OS file lock prevents removal.
  const walFile = sqliteFile + '-wal';
  if (existsSync(walFile)) {
    assert.equal(statSync(walFile).size, 0);
  }
  rmSync(dir, { recursive: true, force: false });
  assert.equal(existsSync(dir), false);
});
