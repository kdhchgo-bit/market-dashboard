import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeskClient } from '../src/desk-client.js';

function createFakePort() {
  const posted = [];
  let started = false;
  let closed = false;
  const port = {
    onmessage: null,
    start() {
      started = true;
    },
    close() {
      closed = true;
    },
    postMessage(msg) {
      posted.push(msg);
    },
    emit(data) {
      if (typeof port.onmessage === 'function') {
        port.onmessage({ data });
      }
    },
    get posted() {
      return posted;
    },
    get started() {
      return started;
    },
    get closed() {
      return closed;
    },
  };
  return port;
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockWindow() {
  const listeners = new Map();
  const posted = [];

  const win = {
    location: { origin: 'null' },
    posted,
    addEventListener(type, fn) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    postMessage(data, targetOrigin) {
      posted.push({ data, targetOrigin });
    },
    emitMessage(data, ports = []) {
      const event = { source: win, origin: '*', data, ports };
      for (const fn of [...(listeners.get('message') ?? [])]) {
        fn(event);
      }
    },
  };

  return win;
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('synchronous connect() attaches fake MessagePort, emits ready, and handles call() + subscribeTrades()', async () => {
  const fakePort = createFakePort();
  const client = createDeskClient({
    win: null,
    connect: () => fakePort,
  });

  const states = [];
  client.onEngineState(state => states.push(state));

  assert.equal(fakePort.started, true);
  assert.equal(typeof fakePort.onmessage, 'function');
  assert.deepEqual(states, [{ status: 'ready' }]);

  const callPromise = client.call('ranks.get', { market: 'KR' });
  assert.equal(fakePort.posted.length, 1);
  const callMsg = fakePort.posted[0];
  assert.equal(callMsg.kind, 'call');
  assert.equal(callMsg.method, 'ranks.get');
  assert.deepEqual(callMsg.params, { market: 'KR' });

  fakePort.emit({ kind: 'res', id: callMsg.id, ok: true, data: { items: [1, 2] } });
  const callResult = await callPromise;
  assert.deepEqual(callResult, { items: [1, 2] });

  let opened = false;
  const receivedTrades = [];
  const sub = client.subscribeTrades(
    { market: 'KR', symbol: '005930' },
    {
      onOpen: () => { opened = true; },
      onTrades: (items, meta) => receivedTrades.push({ items, meta }),
    },
  );

  const subMsg = fakePort.posted.find(m => m.kind === 'sub');
  assert.ok(subMsg);
  assert.equal(subMsg.channel, 'trades');
  assert.deepEqual(subMsg.params, { market: 'KR', symbol: '005930' });

  fakePort.emit({ kind: 'event', id: subMsg.id, seq: 1, event: { type: 'open' } });
  fakePort.emit({
    kind: 'event',
    id: subMsg.id,
    seq: 2,
    event: { type: 'trades', items: [{ price: 70000 }], dropped: 0, resyncRequired: false },
  });

  assert.equal(opened, true);
  assert.deepEqual(receivedTrades, [
    { items: [{ price: 70000 }], meta: { dropped: 0, resyncRequired: false } },
  ]);
  const acks = fakePort.posted.filter(m => m.kind === 'ack');
  assert.equal(acks.length, 2);

  sub.close();
  const unsubMsg = fakePort.posted.find(m => m.kind === 'unsub');
  assert.deepEqual(unsubMsg, { kind: 'unsub', id: subMsg.id });
});

test('async connect() queues call() in waitingCalls until connected and then resolves', async () => {
  const deferred = createDeferred();
  const fakePort = createFakePort();
  const client = createDeskClient({
    win: null,
    connect: () => deferred.promise,
  });

  const states = [];
  client.onEngineState(state => states.push(state));
  assert.deepEqual(states, []);

  const callPromise = client.call('bars.get', { symbol: 'BTCUSDT' });
  assert.equal(fakePort.posted.length, 0);

  deferred.resolve(fakePort);
  await tick();

  assert.deepEqual(states, [{ status: 'ready' }]);
  assert.equal(fakePort.posted.length, 1);
  const callMsg = fakePort.posted[0];
  assert.equal(callMsg.kind, 'call');
  assert.equal(callMsg.method, 'bars.get');

  fakePort.emit({ kind: 'res', id: callMsg.id, ok: true, data: { bars: [100] } });
  const result = await callPromise;
  assert.deepEqual(result, { bars: [100] });
});

test('connect() synchronous throw sets engineState to error and rejects subsequent call() with UNAVAILABLE', async () => {
  const client = createDeskClient({
    win: null,
    connect: () => {
      throw new Error('sync connect boom');
    },
  });

  const states = [];
  client.onEngineState(state => states.push(state));
  assert.deepEqual(states, [{ status: 'error', message: 'sync connect boom' }]);

  await assert.rejects(
    () => client.call('access.get'),
    err => err.code === 'UNAVAILABLE' && err.message === 'sync connect boom',
  );
});

test('connect() async rejection sets engineState to error and rejects waitingCalls with UNAVAILABLE', async () => {
  const deferred = createDeferred();
  const client = createDeskClient({
    win: null,
    connect: () => deferred.promise,
  });

  const states = [];
  client.onEngineState(state => states.push(state));

  const waitingCall = client.call('access.get');
  deferred.reject(new Error('async dial failed'));

  await assert.rejects(
    () => waitingCall,
    err => err.code === 'UNAVAILABLE' && err.message === 'async dial failed',
  );
  assert.deepEqual(states, [{ status: 'error', message: 'async dial failed' }]);
});

test('connectTimeoutMs expiration emits error, rejects waitingCalls, and ignores delayed port resolution', async () => {
  const deferred = createDeferred();
  const delayedPort = createFakePort();

  const client = createDeskClient({
    win: null,
    connectTimeoutMs: 25,
    connect: () => deferred.promise,
  });

  const states = [];
  client.onEngineState(state => states.push(state));

  const waitingCall = client.call('ranks.get');

  await assert.rejects(
    () => waitingCall,
    err => err.code === 'UNAVAILABLE' && err.message === '엔진 연결 시간 초과',
  );
  assert.deepEqual(states, [{ status: 'error', message: '엔진 연결 시간 초과' }]);

  deferred.resolve(delayedPort);
  await tick();

  assert.equal(delayedPort.closed, true);
  assert.equal(delayedPort.started, false);
  assert.equal(delayedPort.onmessage, null);
  assert.deepEqual(states, [{ status: 'error', message: '엔진 연결 시간 초과' }]);
});

test('restartEngine() closes old port, rejects pending calls, re-invokes connect(), and reconnects', async () => {
  const port1 = createFakePort();
  const port2 = createFakePort();
  let connectCount = 0;

  const client = createDeskClient({
    win: null,
    connect: () => {
      connectCount += 1;
      return connectCount === 1 ? port1 : port2;
    },
  });

  const states = [];
  client.onEngineState(state => states.push(state));

  const inflight = client.call('ranks.get');
  const sub = client.subscribeTrades({ market: 'US', symbol: 'AAPL' }, {});

  client.restartEngine();

  await assert.rejects(
    () => inflight,
    err => err.code === 'UNAVAILABLE',
  );

  assert.equal(connectCount, 2);
  assert.equal(port1.closed, true);
  assert.equal(port1.onmessage, null);
  assert.equal(port2.started, true);
  assert.deepEqual(states, [
    { status: 'ready' },
    { status: 'restarting' },
    { status: 'ready' },
  ]);

  const resubMsg = port2.posted.find(m => m.kind === 'sub');
  assert.ok(resubMsg);
  assert.deepEqual(resubMsg.params, { market: 'US', symbol: 'AAPL' });

  const nextCall = client.call('access.get');
  const callMsg = port2.posted.find(m => m.kind === 'call');
  assert.ok(callMsg);
  port2.emit({ kind: 'res', id: callMsg.id, ok: true, data: { ok: true } });
  assert.deepEqual(await nextCall, { ok: true });

  sub.close();
});

test('omitting connect preserves Electron request-engine-port window handshake', async () => {
  const win = createMockWindow();
  const fakePort = createFakePort();
  const client = createDeskClient({ win });

  assert.deepEqual(win.posted, [
    { data: { type: 'request-engine-port' }, targetOrigin: '*' },
  ]);

  const states = [];
  client.onEngineState(state => states.push(state));
  assert.deepEqual(states, []);

  const waitingCall = client.call('access.get');
  win.emitMessage('engine-port', [fakePort]);

  assert.equal(fakePort.started, true);
  assert.deepEqual(states, [{ status: 'ready' }]);

  const callMsg = fakePort.posted.find(m => m.kind === 'call');
  assert.ok(callMsg);
  fakePort.emit({ kind: 'res', id: callMsg.id, ok: true, data: { tier: 'pro' } });
  assert.deepEqual(await waitingCall, { tier: 'pro' });
});
