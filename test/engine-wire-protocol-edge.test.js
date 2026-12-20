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

// ---- Wire-protocol edge cases (complements electron-engine-protocol / engine-concurrent-clients) ----

const resCount = c => c.received().filter(m => m.kind === 'res').length;
const slowBars = { market: 'crypto', symbol: 'BTCUSDT', interval: '1m', from: 1700000000, to: 1700003600 };

async function boot(t) {
  const { dir, ranksFile } = makeTempWorkspace(t);
  const harness = spawnEngine(t, dir, ranksFile);
  const client = harness.attachClient('c1');
  client.send({ kind: 'call', id: 'warmup', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'warmup' && m.ok === true);
  return { harness, client };
}

test('falsy-but-defined ids (0, empty string) are valid; undefined/null ids are silently dropped', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'call', id: 0, method: 'access.get', params: {} });
  client.send({ kind: 'call', id: '', method: 'access.get', params: {} });
  const r0 = await client.waitMessage(m => m.id === 0 && m.kind === 'res');
  const rEmpty = await client.waitMessage(m => m.id === '' && m.kind === 'res');
  assert.equal(r0.ok, true);
  assert.equal(rEmpty.ok, true);

  const before = client.received().length;
  client.send({ kind: 'call', method: 'access.get' });
  client.send({ kind: 'call', id: null, method: 'access.get' });
  client.send({ kind: 'sub', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  client.send({ kind: 'sub', id: null, channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  client.send({ kind: 'call', id: 'fence', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence');
  assert.equal(client.received().length, before + 1, 'no responses for id-less messages');
  assert.equal(harness.messages.some(e => e.channel === 'ws-created'), false, 'id-less sub must not open a socket');
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('unknown / non-string / prototype-named kinds produce no reply and do not break the port', async t => {
  const { harness, client } = await boot(t);
  const before = client.received().length;
  for (const kind of ['', 'CALL', 'Call', 'toString', '__proto__', 'constructor', 123, null, undefined, {}, ['call']]) {
    client.send({ kind, id: 'k-x', method: 'access.get', params: {} });
  }
  client.send({ id: 'k-none', method: 'access.get' });
  client.send({ kind: 'call', id: 'fence', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence');
  assert.equal(client.received().length, before + 1);
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('call with missing method or non-object params fails cleanly; params null/undefined default to {}', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'call', id: 'nomethod' });
  const a = await client.waitMessage(m => m.id === 'nomethod');
  assert.equal(a.ok, false);
  assert.equal(a.error.code, 'INVALID_ARGUMENT');

  for (const [id, params] of [['p-null', null], ['p-undef', undefined]]) {
    client.send({ kind: 'call', id, method: 'access.get', params });
    const r = await client.waitMessage(m => m.id === id);
    assert.equal(r.ok, true);
  }
  for (const [id, params] of [['p-str', 'oops'], ['p-num', 7], ['p-arr', [1]]]) {
    client.send({ kind: 'call', id, method: 'bars.get', params });
    const r = await client.waitMessage(m => m.id === id);
    assert.equal(r.kind, 'res');
    assert.equal(r.ok, false);
    assert.ok(['INVALID_ARGUMENT', 'INTERNAL'].includes(r.error.code), r.error.code);
  }
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('duplicate in-flight id: only the original settles with ok, conflict reply is separate, id reusable after settle', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'call', id: 'dup', method: 'bars.get', params: slowBars });
  await harness.waitForEnvelope(e => e.channel === 'fetch-started');
  for (let i = 0; i < 3; i += 1) client.send({ kind: 'call', id: 'dup', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'dup' && m.error?.code === 'CONFLICT');
  await sleep(100);
  const conflicts = client.received().filter(m => m.id === 'dup' && m.error?.code === 'CONFLICT');
  assert.equal(conflicts.length, 3);
  assert.equal(conflicts.every(m => m.error.retryable === false), true);

  // A conflicting duplicate must not have cancelled or removed the original controller.
  client.send({ kind: 'cancel', id: 'dup' });
  const aborted = await client.waitMessage(m => m.id === 'dup' && m.error?.code === 'ABORTED');
  assert.equal(aborted.ok, false);

  // Double-cancel after settle is a no-op.
  const before = client.received().length;
  client.send({ kind: 'cancel', id: 'dup' });
  client.send({ kind: 'call', id: 'dup', method: 'access.get', params: {} });
  const again = await client.waitMessage(m => m.id === 'dup' && m.ok === true);
  assert.equal(again.ok, true);
  assert.equal(client.received().length, before + 1);
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('same id may be used by a call and independently by other clients without CONFLICT', async t => {
  const { harness, client } = await boot(t);
  const other = harness.attachClient('c2');
  client.send({ kind: 'call', id: 'shared', method: 'bars.get', params: slowBars });
  await harness.waitForEnvelope(e => e.channel === 'fetch-started');
  other.send({ kind: 'call', id: 'shared', method: 'access.get', params: {} });
  const r = await other.waitMessage(m => m.id === 'shared');
  assert.equal(r.ok, true);
  client.send({ kind: 'cancel', id: 'shared' });
  await client.waitMessage(m => m.id === 'shared' && m.error?.code === 'ABORTED');
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('unsub of nonexistent/already-removed sub is a silent no-op and leaves live subs untouched', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'sub', id: 's1', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await harness.waitForEnvelope(e => e.channel === 'ws-created');

  const before = resCount(client);
  client.send({ kind: 'unsub', id: 'ghost' });
  client.send({ kind: 'unsub', id: 0 });
  client.send({ kind: 'unsub', id: null });
  client.send({ kind: 'unsub' });
  client.send({ kind: 'call', id: 'fence', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence');
  assert.equal(resCount(client), before + 1);
  assert.equal(harness.messages.some(e => e.channel === 'ws-closed'), false, 'live sub must not be closed');

  client.send({ kind: 'unsub', id: 's1' });
  await harness.waitForEnvelope(e => e.channel === 'ws-closed');
  // Second unsub of the same id: no-op, no reply, no crash.
  const n = resCount(client);
  client.send({ kind: 'unsub', id: 's1' });
  client.send({ kind: 'call', id: 'fence2', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence2');
  assert.equal(resCount(client), n + 1);

  // The id is free again for a new sub (no CONFLICT).
  client.send({ kind: 'sub', id: 's1', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await sleep(100);
  assert.equal(client.received().some(m => m.id === 's1' && m.error?.code === 'CONFLICT'), false);
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('unsub from one client cannot close another client\'s subscription with the same id', async t => {
  const { harness, client } = await boot(t);
  const other = harness.attachClient('c2');
  client.send({ kind: 'sub', id: 'same', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await harness.waitForEnvelope(e => e.channel === 'ws-created');
  other.send({ kind: 'unsub', id: 'same' });
  other.send({ kind: 'ack', id: 'same', seq: 1 });
  other.send({ kind: 'call', id: 'fence', method: 'access.get', params: {} });
  await other.waitMessage(m => m.id === 'fence');
  assert.equal(harness.messages.some(e => e.channel === 'ws-closed'), false);
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('invalid sub requests reply with a res error and do not occupy the sub id', async t => {
  const { harness, client } = await boot(t);
  const cases = [
    ['bad-chan-1', undefined, {}],
    ['bad-chan-2', 'toString', {}],
    ['bad-chan-3', '__proto__', {}],
    ['bad-chan-4', 42, {}],
    ['bad-params', 'trades', null],
    ['bad-symbol', 'trades', { market: 'crypto', symbol: '../etc' }],
  ];
  for (const [id, channel, params] of cases) {
    client.send({ kind: 'sub', id, channel, params });
    const r = await client.waitMessage(m => m.id === id);
    assert.equal(r.kind, 'res');
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'INVALID_ARGUMENT', id);
    // Same id can be re-used for a valid subscription (not stuck as CONFLICT).
  }
  client.send({ kind: 'sub', id: 'bad-chan-1', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await harness.waitForEnvelope(e => e.channel === 'ws-created');
  assert.equal(client.received().filter(m => m.id === 'bad-chan-1').length, 1, 'only the earlier error reply');
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('ack edge cases on a live sub never reply, never close, and never crash', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'sub', id: 'a1', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await harness.waitForEnvelope(e => e.channel === 'ws-created');
  const before = resCount(client);
  const seqs = [undefined, null, 0, -1, -0, 1.5, NaN, Infinity, '1', '', true, {}, [], Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2, 999999, 1];
  for (const seq of seqs) client.send({ kind: 'ack', id: 'a1', seq });
  client.send({ kind: 'ack', id: 'a1' });
  client.send({ kind: 'ack', seq: 1 });
  client.send({ kind: 'ack', id: null, seq: 1 });
  client.send({ kind: 'ack', id: 'a1-nonexistent', seq: 1 });
  client.send({ kind: 'call', id: 'fence', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence');
  assert.equal(resCount(client), before + 1);
  assert.equal(harness.messages.some(e => e.channel === 'ws-closed'), false);
  assert.equal(harness.child.exitCode, null);

  // Ack after unsub is ignored too.
  client.send({ kind: 'unsub', id: 'a1' });
  await harness.waitForEnvelope(e => e.channel === 'ws-closed');
  client.send({ kind: 'ack', id: 'a1', seq: 1 });
  client.send({ kind: 'call', id: 'fence2', method: 'access.get', params: {} });
  await client.waitMessage(m => m.id === 'fence2');
  harness.sendParent({ type: 'shutdown' });
  assert.equal((await harness.waitExit()).code, 0);
});

test('post-shutdown: in-flight calls get no reply, new messages and clients are ignored, repeated shutdown is harmless', async t => {
  const { harness, client } = await boot(t);
  client.send({ kind: 'call', id: 'inflight', method: 'bars.get', params: slowBars });
  client.send({ kind: 'sub', id: 'live', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
  await harness.waitForEnvelope(e => e.channel === 'fetch-started');
  await harness.waitForEnvelope(e => e.channel === 'ws-created');

  harness.sendParent({ type: 'shutdown' });
  harness.sendParent({ type: 'shutdown' });
  const late = harness.attachClient('late');
  for (const c of [client, late]) {
    try {
      c.send({ kind: 'call', id: 'post-call', method: 'access.get', params: {} });
      c.send({ kind: 'sub', id: 'post-sub', channel: 'trades', params: { market: 'crypto', symbol: 'BTCUSDT' } });
      c.send({ kind: 'unsub', id: 'live' });
      c.send({ kind: 'ack', id: 'live', seq: 1 });
      c.send({ kind: 'cancel', id: 'inflight' });
    } catch {
      // IPC channel may already be closed because the child exited; that is acceptable.
    }
  }
  const exit = await harness.waitExit();
  assert.equal(exit.code, 0);

  const all = harness.messages.filter(e => e.channel === 'port-out');
  assert.equal(all.some(e => e.msg?.id === 'inflight'), false, 'aborted in-flight call must not reply after shutdown');
  assert.equal(all.some(e => ['post-call', 'post-sub'].includes(e.msg?.id)), false);
  assert.equal(all.some(e => e.clientId === 'late'), false);
  assert.equal(harness.messages.some(e => e.channel === 'ws-closed'), true, 'socket closed during shutdown');
  const report = harness.getExitReport();
  assert.ok(report && report.code === 0);
});
