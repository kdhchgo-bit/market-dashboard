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

test('pre-port queued RPC cancelled via AbortController never sends call or cancel after engine-port arrives', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });

  const preAbortedCtrl = new AbortController();
  preAbortedCtrl.abort();
  const preAbortedPromise = client.getRanks({ signal: preAbortedCtrl.signal });

  const queuedCtrl = new AbortController();
  const cancelledBarsPromise = client.getBars(
    { market: 'us', symbol: 'TSLA', timeframe: '5m' },
    { signal: queuedCtrl.signal },
  );
  const keptDepthPromise = client.getDepth({ market: 'us', symbol: 'NVDA' });

  // Abort queued RPC before engine-port arrives
  queuedCtrl.abort();

  await assert.rejects(preAbortedPromise, err => err?.name === 'AbortError');
  await assert.rejects(cancelledBarsPromise, err => err?.name === 'AbortError');

  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const depthCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'depth.snapshot');
  ch.port2.postMessage({ kind: 'res', id: depthCall.id, ok: true, data: { bids: [], asks: [] } });
  assert.deepEqual(await keptDepthPromise, { bids: [], asks: [] });

  // Flush the port message queue with one more RPC to prove aborted calls were never posted
  const accessPromise = client.getAccess();
  const accessCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'access.get');
  ch.port2.postMessage({ kind: 'res', id: accessCall.id, ok: true, data: { ok: true } });
  assert.deepEqual(await accessPromise, { ok: true });

  assert.deepEqual(
    ch.received.map(m => ({ kind: m.kind, method: m.method })),
    [
      { kind: 'call', method: 'depth.snapshot' },
      { kind: 'call', method: 'access.get' },
    ],
  );
});

test('engine crash rejects in-flight RPCs with structured error and auto-resubscribes trades and depth on new engine-port', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const states = [];
  client.onEngineState(state => states.push(state));

  const ch1 = createPortHarness(t);
  win.emitMessage('engine-port', [ch1.port1]);

  const tradesEvents = [];
  const depthEvents = [];
  const subErrors = [];
  const subCloses = [];

  const tradesSub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    {
      onTrades(items, meta) { tradesEvents.push({ items, meta }); },
      onError(err) { subErrors.push(err); },
      onClose(ev) { subCloses.push(ev); },
    },
  );
  const depthSub = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    {
      onDepth(ev) { depthEvents.push(ev); },
      onError(err) { subErrors.push(err); },
      onClose(ev) { subCloses.push(ev); },
    },
  );
  t.after(() => {
    tradesSub.close();
    depthSub.close();
  });

  const tradesSub1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  const depthSub1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth');

  const barsPromise = client.getBars({ market: 'kr', symbol: '005930', timeframe: '1m' });
  const printsPromise = client.getPrints({ market: 'us', symbol: 'AAPL' });
  await ch1.waitForMessage(msg => msg.kind === 'call' && msg.method === 'bars.get');
  await ch1.waitForMessage(msg => msg.kind === 'call' && msg.method === 'prints.get');

  // Crash engine while RPCs are in-flight and subscriptions are active
  win.emitMessage({ type: 'engine-state', status: 'crashed', message: 'engine worker crashed' });

  for (const p of [barsPromise, printsPromise]) {
    await assert.rejects(p, err => (
      err instanceof Error
      && err.code === 'UNAVAILABLE'
      && err.retryable === false
      && err.message === 'engine worker crashed'
    ));
  }

  // Subsequent RPC while crashed and disconnected rejects immediately with structured UNAVAILABLE error
  await assert.rejects(
    client.getRanks(),
    err => err instanceof Error && err.code === 'UNAVAILABLE' && err.retryable === false,
  );

  assert.deepEqual(states.at(-1), { status: 'crashed', message: 'engine worker crashed' });
  assert.equal(subErrors.length, 0);
  assert.equal(subCloses.length, 0);

  // Reconnect with a fresh engine-port; both subscriptions must auto-resubscribe with original specs
  const ch2 = createPortHarness(t);
  win.emitMessage('engine-port', [ch2.port1]);

  const tradesSub2 = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  const depthSub2 = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth');

  assert.notEqual(tradesSub2.id, tradesSub1.id);
  assert.notEqual(depthSub2.id, depthSub1.id);
  assert.deepEqual(tradesSub2.params, { market: 'kr', symbol: '005930' });
  assert.deepEqual(depthSub2.params, { market: 'us', symbol: 'AAPL' });
  assert.deepEqual(states.at(-1), { status: 'ready' });

  ch2.port2.postMessage({
    kind: 'event',
    id: tradesSub2.id,
    seq: 1,
    event: { type: 'trades', items: [{ price: 70200, size: 3 }], dropped: 0, resyncRequired: false },
  });
  ch2.port2.postMessage({
    kind: 'event',
    id: depthSub2.id,
    seq: 1,
    event: { type: 'depth', bids: [[210, 10]], asks: [[211, 5]] },
  });

  await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === tradesSub2.id && msg.seq === 1);
  await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === depthSub2.id && msg.seq === 1);

  assert.equal(tradesEvents.length, 1);
  assert.deepEqual(depthEvents, [{ type: 'depth', bids: [[210, 10]], asks: [[211, 5]] }]);
});

test('port close / postMessage failure and engine-state error reject RPCs cleanly and recover on new port', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const waitingPromise = client.getAccess();

  // Closed/broken port whose postMessage throws
  const brokenPort = {
    onmessage: null,
    start() {},
    close() {},
    postMessage() {
      throw new Error('port closed');
    },
  };

  const tradesSub = client.subscribeTrades({ market: 'us', symbol: 'MSFT' }, {});
  t.after(() => tradesSub.close());

  // Attaching broken port rejects waiting RPC that failed to post, while preserving subscription spec
  win.emitMessage('engine-port', [brokenPort]);
  await assert.rejects(waitingPromise, err => err instanceof Error && err.message === 'port closed');

  // Next working port should receive the preserved subscription
  const ch1 = createPortHarness(t);
  win.emitMessage('engine-port', [ch1.port1]);
  const subMsg = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  assert.deepEqual(subMsg.params, { market: 'us', symbol: 'MSFT' });

  // Calling RPC on a working port followed by engine-state error rejects pending call cleanly
  const inFlight = client.getRanks();
  await ch1.waitForMessage(msg => msg.kind === 'call' && msg.method === 'ranks.get');

  win.emitMessage({ type: 'engine-state', status: 'error', message: 'fatal engine error' });
  await assert.rejects(
    inFlight,
    err => err instanceof Error && err.code === 'UNAVAILABLE' && err.retryable === false && err.message === 'fatal engine error',
  );
});

test('unsubscribing trades and depth before first port prevents subscribing after connect', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });

  const tradesSub = client.subscribeTrades({ market: 'kr', symbol: '005930' }, {});
  const depthSub = client.subscribeDepth({ market: 'us', symbol: 'AAPL' }, {});
  const keptSub = client.subscribeTrades({ market: 'crypto', symbol: 'BTC' }, {});
  t.after(() => keptSub.close());

  tradesSub.close();
  tradesSub.close(); // idempotent second close
  depthSub.close();

  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const keptMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'BTC');
  assert.equal(keptMsg.channel, 'trades');

  // Flush message queue with an RPC round-trip
  const ranksPromise = client.getRanks();
  const ranksCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'ranks.get');
  ch.port2.postMessage({ kind: 'res', id: ranksCall.id, ok: true, data: {} });
  await ranksPromise;

  assert.deepEqual(
    ch.received.map(m => ({ kind: m.kind, channel: m.channel, symbol: m.params?.symbol })),
    [
      { kind: 'sub', channel: 'trades', symbol: 'BTC' },
      { kind: 'call', channel: undefined, symbol: undefined },
    ],
  );
});

test('unsubscribing trades and depth during crash reconnect stops resubscription on new port', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch1 = createPortHarness(t);
  win.emitMessage('engine-port', [ch1.port1]);

  const tradesSub = client.subscribeTrades({ market: 'kr', symbol: '005930' }, {});
  const depthSub = client.subscribeDepth({ market: 'us', symbol: 'NVDA' }, {});
  const keptSub = client.subscribeDepth({ market: 'us', symbol: 'AAPL' }, {});
  t.after(() => keptSub.close());

  await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === '005930');
  await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'NVDA');
  await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'AAPL');

  // Crash engine, then unsubscribe two of the three while disconnected
  win.emitMessage({ type: 'engine-state', status: 'crashed', message: 'restarting' });
  tradesSub.close();
  depthSub.close();

  const ch2 = createPortHarness(t);
  win.emitMessage('engine-port', [ch2.port1]);

  const keptResub = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'AAPL');
  assert.equal(keptResub.channel, 'depth');

  const accessPromise = client.getAccess();
  const accessCall = await ch2.waitForMessage(msg => msg.kind === 'call' && msg.method === 'access.get');
  ch2.port2.postMessage({ kind: 'res', id: accessCall.id, ok: true, data: {} });
  await accessPromise;

  assert.deepEqual(
    ch2.received.map(m => ({ kind: m.kind, channel: m.channel, symbol: m.params?.symbol })),
    [
      { kind: 'sub', channel: 'depth', symbol: 'AAPL' },
      { kind: 'call', channel: undefined, symbol: undefined },
    ],
  );
});

test('unsubscribing trades and depth during backoff retryTimer cancels scheduled resubscription', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  let resolveTradesClosed;
  const tradesClosedPromise = new Promise(resolve => { resolveTradesClosed = resolve; });
  let resolveDepthErrored;
  const depthErroredPromise = new Promise(resolve => { resolveDepthErrored = resolve; });

  const tradesSub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    { onClose: () => resolveTradesClosed() },
  );
  const depthSub = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    { onError: () => resolveDepthErrored() },
  );

  const tradesSubMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  const depthSubMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth');

  // Mock setTimeout before triggering reconnect timers
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  // Trigger recoverable close on trades and retryable error on depth
  ch.port2.postMessage({
    kind: 'event',
    id: tradesSubMsg.id,
    event: { type: 'close', recoverable: true, reason: 'socket drop' },
  });
  ch.port2.postMessage({
    kind: 'res',
    id: depthSubMsg.id,
    ok: false,
    error: { code: 'TEMP', message: 'busy', retryable: true },
  });

  // Wait until handlePortMessage processes both messages and schedules retryTimers
  await Promise.all([tradesClosedPromise, depthErroredPromise]);

  tradesSub.close();
  depthSub.close();

  // Advance past all RECONNECT_DELAYS_MS (1000, 2000, 5000, 10000)
  t.mock.timers.tick(15000);
  t.mock.timers.reset();

  // Flush MessageChannel via RPC round-trip
  const ranksPromise = client.getRanks();
  const ranksCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'ranks.get');
  ch.port2.postMessage({ kind: 'res', id: ranksCall.id, ok: true, data: {} });
  await ranksPromise;

  assert.equal(ch.received.filter(m => m.kind === 'sub').length, 2);
  assert.equal(ch.received.filter(m => m.kind === 'unsub').length, 0);
});

test('malformed event and res payloads do not crash client and leave RPC and subscriptions working', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const tradesReceived = [];
  const depthReceived = [];
  const subErrors = [];
  const subCloses = [];

  const tradesSub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    {
      onTrades(items, meta) { tradesReceived.push({ items, meta }); },
    },
  );
  const depthSub = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    {
      onDepth(ev) { depthReceived.push(ev); },
    },
  );
  const doomedSub = client.subscribeTrades(
    { market: 'us', symbol: 'MSFT' },
    {
      onError(err) { subErrors.push(err); },
      onClose(ev) { subCloses.push(ev); },
    },
  );
  t.after(() => {
    tradesSub.close();
    depthSub.close();
    doomedSub.close();
  });

  const tradesMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === '005930');
  const depthMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'AAPL');
  const doomedMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'MSFT');

  const goodRpc = client.getRanks();
  const goodRpcCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'ranks.get');

  const badRpc = client.getAccess();
  const badRpcCall = await ch.waitForMessage(msg => msg.kind === 'call' && msg.method === 'access.get');

  // Send malformed top-level, res, and event payloads
  const malformedPayloads = [
    null,
    undefined,
    'not-an-object',
    42,
    [],
    {},
    { kind: 'unknown-kind', id: 1 },
    { kind: 'res' },
    { kind: 'res', id: 'unknown-id', ok: true, data: {} },
    { kind: 'res', id: 999999, ok: false, error: null },
    { kind: 'event' },
    { kind: 'event', id: 999999, seq: 1, event: { type: 'open' } },
    { kind: 'event', id: tradesMsg.id, seq: 0, event: null },
    { kind: 'event', id: tradesMsg.id, seq: -1, event: 'bad-event' },
    { kind: 'event', id: tradesMsg.id, seq: '1', event: { type: 'not-a-real-type' } },
    { kind: 'event', id: depthMsg.id, seq: 1.5, event: { type: 'depth' } },
    { kind: 'event', id: tradesMsg.id, seq: Number.NaN, event: { type: 'trades' } },
  ];

  for (const payload of malformedPayloads) {
    ch.port2.postMessage(payload);
  }

  // Malformed res with null error for active call and active subscription
  ch.port2.postMessage({ kind: 'res', id: badRpcCall.id, ok: false, error: null });
  ch.port2.postMessage({ kind: 'res', id: doomedMsg.id, ok: false, error: null });

  await assert.rejects(
    badRpc,
    err => err instanceof Error && err.message === '요청 처리 중 오류가 발생했습니다.' && err.retryable === false,
  );

  // Client must still process valid responses and events afterward
  ch.port2.postMessage({ kind: 'res', id: goodRpcCall.id, ok: true, data: { kr: ['005930'] } });
  ch.port2.postMessage({
    kind: 'event',
    id: tradesMsg.id,
    seq: 1,
    event: { type: 'trades', items: [{ price: 71000, size: 2 }], dropped: 0, resyncRequired: false },
  });
  ch.port2.postMessage({
    kind: 'event',
    id: depthMsg.id,
    seq: 1,
    event: { type: 'depth', bids: [[220, 4]], asks: [[221, 8]] },
  });

  assert.deepEqual(await goodRpc, { kr: ['005930'] });
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === tradesMsg.id && msg.seq === 1);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === depthMsg.id && msg.seq === 1);

  // Confirm acks were ONLY sent for valid positive safe integer seqs
  const acks = ch.received.filter(m => m.kind === 'ack');
  assert.deepEqual(acks, [
    { kind: 'ack', id: tradesMsg.id, seq: 1 },
    { kind: 'ack', id: depthMsg.id, seq: 1 },
  ]);

  assert.equal(subErrors.length, 1);
  assert.equal(subErrors[0].message, '요청 처리 중 오류가 발생했습니다.');
  assert.equal(subCloses.length, 1);
  assert.equal(subCloses[0].recoverable, false);

  assert.deepEqual(tradesReceived, [
    { items: [], meta: { dropped: undefined, resyncRequired: false } },
    { items: [{ price: 71000, size: 2 }], meta: { dropped: 0, resyncRequired: false } },
  ]);
  assert.deepEqual(depthReceived, [
    { type: 'depth' },
    { type: 'depth', bids: [[220, 4]], asks: [[221, 8]] },
  ]);
});
