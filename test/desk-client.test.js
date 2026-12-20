import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { createDeskClient } from '../src/desk-client.js';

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
    emitEvent(type) {
      const event = { type };
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
    },
  };

  return win;
}

function createPortHarness(t) {
  const { port1, port2 } = new MessageChannel();
  const received = [];
  const waiters = [];

  port2.onmessage = event => {
    const msg = event.data;
    received.push(msg);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter.predicate(msg)) {
        waiters.splice(i, 1);
        waiter.resolve(msg);
      }
    }
  };
  port2.start?.();

  t.after(() => {
    port2.onmessage = null;
    try { port1.close(); } catch {}
    try { port2.close(); } catch {}
  });

  function waitForMessage(predicate, timeoutMs = 2000) {
    const existing = received.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for port message after ${timeoutMs}ms`));
      }, timeoutMs);

      const entry = {
        predicate,
        resolve(msg) {
          clearTimeout(timer);
          resolve(msg);
        },
      };
      waiters.push(entry);
    });
  }

  return { port1, port2, received, waitForMessage };
}

test('queues RPC calls before engine-port arrives and resolves once connected', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const states = [];
  client.onEngineState(state => states.push(state));

  assert.deepEqual(win.posted, [{ data: { type: 'request-engine-port' }, targetOrigin: '*' }]);

  const ranksPromise = client.getRanks();
  const barsPromise = client.getBars({ market: 'us', symbol: 'AAPL', timeframe: '1m' });

  const { port1, port2, waitForMessage } = createPortHarness(t);

  win.emitMessage('engine-port', [port1]);

  const ranksCall = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'ranks.get');
  const barsCall = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'bars.get');

  assert.deepEqual(ranksCall.params, {});
  assert.deepEqual(barsCall.params, { market: 'us', symbol: 'AAPL', timeframe: '1m' });

  port2.postMessage({ kind: 'res', id: ranksCall.id, ok: true, data: { kr: [], us: ['AAPL'], crypto: [] } });
  port2.postMessage({ kind: 'res', id: barsCall.id, ok: true, data: { bars: [{ close: 210 }] } });

  const [ranksRes, barsRes] = await Promise.all([ranksPromise, barsPromise]);
  assert.deepEqual(ranksRes, { kr: [], us: ['AAPL'], crypto: [] });
  assert.deepEqual(barsRes, { bars: [{ close: 210 }] });
  assert.deepEqual(states.at(-1), { status: 'ready' });
});

test('sends cancel message and rejects with AbortError when RPC is aborted via AbortController', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const { port1, port2, waitForMessage } = createPortHarness(t);
  win.emitMessage('engine-port', [port1]);

  const controller = new AbortController();
  const rpcPromise = client.getScreener({ market: 'us', page: 1 }, { signal: controller.signal });

  const callMsg = await waitForMessage(msg => msg.kind === 'call' && msg.method === 'screener.page');
  assert.deepEqual(callMsg.params, { market: 'us', page: 1 });

  controller.abort();

  await assert.rejects(
    rpcPromise,
    err => err?.name === 'AbortError',
  );

  const cancelMsg = await waitForMessage(msg => msg.kind === 'cancel' && msg.id === callMsg.id);
  assert.deepEqual(cancelMsg, { kind: 'cancel', id: callMsg.id });

  // Late response for the cancelled call should be safely ignored
  port2.postMessage({ kind: 'res', id: callMsg.id, ok: true, data: { rows: [] } });
});

test('sends ack with seq on subscribeTrades events and auto-resubscribes active subscriptions after engine crash and reconnect', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const states = [];
  client.onEngineState(state => states.push(state));

  const ch1 = createPortHarness(t);
  win.emitMessage('engine-port', [ch1.port1]);

  let openCount = 0;
  const receivedTrades = [];
  const errors = [];
  const closes = [];

  const sub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    {
      onOpen() { openCount += 1; },
      onTrades(items, meta) { receivedTrades.push({ items, meta }); },
      onError(err) { errors.push(err); },
      onClose(ev) { closes.push(ev); },
    },
  );

  const subMsg1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  assert.deepEqual(subMsg1.params, { market: 'kr', symbol: '005930' });

  ch1.port2.postMessage({ kind: 'event', id: subMsg1.id, seq: 1, event: { type: 'open' } });
  const ack1 = await ch1.waitForMessage(msg => msg.kind === 'ack' && msg.id === subMsg1.id && msg.seq === 1);
  assert.deepEqual(ack1, { kind: 'ack', id: subMsg1.id, seq: 1 });
  assert.equal(openCount, 1);

  const firstItems = [{ price: 70000, size: 10, side: 'buy' }];
  ch1.port2.postMessage({
    kind: 'event',
    id: subMsg1.id,
    seq: 2,
    event: { type: 'trades', items: firstItems, dropped: 1, resyncRequired: true },
  });

  const ack2 = await ch1.waitForMessage(msg => msg.kind === 'ack' && msg.id === subMsg1.id && msg.seq === 2);
  assert.deepEqual(ack2, { kind: 'ack', id: subMsg1.id, seq: 2 });
  assert.deepEqual(receivedTrades, [
    { items: firstItems, meta: { dropped: 1, resyncRequired: true } },
  ]);

  // Simulate engine crash followed by reconnection with a new engine-port
  win.emitMessage({ type: 'engine-state', status: 'crashed', message: 'engine process exited' });
  assert.deepEqual(states.at(-1), { status: 'crashed', message: 'engine process exited' });
  assert.equal(errors.length, 0);
  assert.equal(closes.length, 0);

  const ch2 = createPortHarness(t);
  win.emitMessage('engine-port', [ch2.port1]);

  const subMsg2 = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  assert.notEqual(subMsg2.id, subMsg1.id);
  assert.deepEqual(subMsg2.params, { market: 'kr', symbol: '005930' });
  assert.deepEqual(states.at(-1), { status: 'ready' });

  const secondItems = [{ price: 70100, size: 5, side: 'sell' }];
  ch2.port2.postMessage({
    kind: 'event',
    id: subMsg2.id,
    seq: 1,
    event: { type: 'trades', items: secondItems, dropped: 0, resyncRequired: false },
  });

  const ack3 = await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === subMsg2.id && msg.seq === 1);
  assert.deepEqual(ack3, { kind: 'ack', id: subMsg2.id, seq: 1 });
  assert.deepEqual(receivedTrades, [
    { items: firstItems, meta: { dropped: 1, resyncRequired: true } },
    { items: secondItems, meta: { dropped: 0, resyncRequired: false } },
  ]);

  sub.close();
  const unsubMsg = await ch2.waitForMessage(msg => msg.kind === 'unsub' && msg.id === subMsg2.id);
  assert.deepEqual(unsubMsg, { kind: 'unsub', id: subMsg2.id });
});
