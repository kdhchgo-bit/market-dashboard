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

/**
 * MessageChannel test harness that does not use global setTimeout so it stays
 * deterministic when `t.mock.timers.enable({ apis: ['setTimeout'] })` is active.
 */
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

  function waitForMessage(predicate) {
    const existing = received.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise(resolve => {
      waiters.push({ predicate, resolve });
    });
  }

  return { port1, port2, received, waitForMessage };
}

/**
 * Flushes pending port1 -> port2 messages by executing an RPC round-trip.
 */
async function flushPortMessages(client, ch) {
  const promise = client.getAccess();
  const callMsg = await ch.waitForMessage(
    msg => msg.kind === 'call' && msg.method === 'access.get' && !msg._flushed,
  );
  callMsg._flushed = true;
  ch.port2.postMessage({ kind: 'res', id: callMsg.id, ok: true, data: {} });
  await promise;
}

function createSignalQueue() {
  const waiters = [];
  const items = [];
  return {
    push(value) {
      if (waiters.length > 0) {
        waiters.shift()(value);
      } else {
        items.push(value);
      }
    },
    next() {
      if (items.length > 0) return Promise.resolve(items.shift());
      return new Promise(resolve => waiters.push(resolve));
    },
  };
}

test('subscribeTrades applies exponential backoff (1s, 2s, 5s, 10s, 10s cap) on recoverable close and resets after open', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const opens = createSignalQueue();
  const closes = createSignalQueue();
  const errors = [];

  const sub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    {
      onOpen() { opens.push(true); },
      onClose(ev) { closes.push(ev); },
      onError(err) { errors.push(err); },
    },
  );
  t.after(() => sub.close());

  let currentSub = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  const seenIds = [currentSub.id];

  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const expectedDelays = [1000, 2000, 5000, 10000, 10000];
  for (const delay of expectedDelays) {
    ch.port2.postMessage({
      kind: 'event',
      id: currentSub.id,
      seq: 1,
      event: { type: 'close', recoverable: true, reason: `drop-${delay}` },
    });
    const closedEv = await closes.next();
    assert.equal(closedEv.recoverable, true);

    t.mock.timers.tick(delay - 1);
    await flushPortMessages(client, ch);
    assert.equal(
      ch.received.filter(m => m.kind === 'sub').length,
      seenIds.length,
      `must not resubscribe before ${delay}ms`,
    );

    t.mock.timers.tick(1);
    const nextSub = await ch.waitForMessage(
      msg => msg.kind === 'sub' && !seenIds.includes(msg.id),
    );
    seenIds.push(nextSub.id);
    assert.deepEqual(nextSub.params, { market: 'kr', symbol: '005930' });
    currentSub = nextSub;
  }

  // Successful open must reset attempt counter back to 0 (next delay = 1000ms)
  ch.port2.postMessage({
    kind: 'event',
    id: currentSub.id,
    seq: 1,
    event: { type: 'open' },
  });
  await opens.next();
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === currentSub.id && msg.seq === 1);

  ch.port2.postMessage({
    kind: 'event',
    id: currentSub.id,
    seq: 2,
    event: { type: 'close', recoverable: true, reason: 'post-open-drop' },
  });
  await closes.next();

  t.mock.timers.tick(999);
  await flushPortMessages(client, ch);
  assert.equal(ch.received.filter(m => m.kind === 'sub').length, seenIds.length);

  t.mock.timers.tick(1);
  const resetSub = await ch.waitForMessage(
    msg => msg.kind === 'sub' && !seenIds.includes(msg.id),
  );
  assert.notEqual(resetSub.id, currentSub.id);
  assert.equal(errors.length, 0);
});

test('subscribeDepth applies exponential backoff and capping on retryable res errors and resets after open', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const opens = createSignalQueue();
  const errors = createSignalQueue();
  const closes = [];

  const sub = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    {
      onOpen() { opens.push(true); },
      onError(err) { errors.push(err); },
      onClose(ev) { closes.push(ev); },
    },
  );
  t.after(() => sub.close());

  let currentSub = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth');
  const seenIds = [currentSub.id];

  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  const expectedDelays = [1000, 2000, 5000, 10000, 10000];
  for (const delay of expectedDelays) {
    ch.port2.postMessage({
      kind: 'res',
      id: currentSub.id,
      ok: false,
      error: { code: 'RATE_LIMITED', message: `retry-${delay}`, retryable: true },
    });
    const err = await errors.next();
    assert.equal(err.code, 'RATE_LIMITED');
    assert.equal(err.retryable, true);

    t.mock.timers.tick(delay - 1);
    await flushPortMessages(client, ch);
    assert.equal(
      ch.received.filter(m => m.kind === 'sub').length,
      seenIds.length,
      `must not resubscribe depth before ${delay}ms`,
    );

    t.mock.timers.tick(1);
    const nextSub = await ch.waitForMessage(
      msg => msg.kind === 'sub' && !seenIds.includes(msg.id),
    );
    seenIds.push(nextSub.id);
    assert.deepEqual(nextSub.params, { market: 'us', symbol: 'AAPL' });
    currentSub = nextSub;
  }

  // Successful open resets backoff delay back to 1000ms
  ch.port2.postMessage({
    kind: 'event',
    id: currentSub.id,
    seq: 1,
    event: { type: 'open' },
  });
  await opens.next();

  ch.port2.postMessage({
    kind: 'res',
    id: currentSub.id,
    ok: false,
    error: { code: 'TEMP_ERR', message: 'retry-after-open', retryable: true },
  });
  const resetErr = await errors.next();
  assert.equal(resetErr.message, 'retry-after-open');

  t.mock.timers.tick(999);
  await flushPortMessages(client, ch);
  assert.equal(ch.received.filter(m => m.kind === 'sub').length, seenIds.length);

  t.mock.timers.tick(1);
  const resetSub = await ch.waitForMessage(
    msg => msg.kind === 'sub' && !seenIds.includes(msg.id),
  );
  seenIds.push(resetSub.id);
  assert.equal(closes.length, 0);

  // Non-retryable error stops further reconnect attempts and closes subscription
  ch.port2.postMessage({
    kind: 'res',
    id: resetSub.id,
    ok: false,
    error: { code: 'INVALID_SYMBOL', message: 'unknown symbol', retryable: false },
  });
  const fatalErr = await errors.next();
  assert.equal(fatalErr.code, 'INVALID_SYMBOL');
  assert.equal(fatalErr.retryable, false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].recoverable, false);

  t.mock.timers.tick(20000);
  await flushPortMessages(client, ch);
  assert.equal(ch.received.filter(m => m.kind === 'sub').length, seenIds.length);
});

test('subscribeTrades and subscribeDepth maintain independent backoff attempts across mixed close and retryable res errors', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const tradesOpens = createSignalQueue();
  const tradesCloses = createSignalQueue();
  const tradesErrors = createSignalQueue();
  const depthErrors = createSignalQueue();

  const tradesSub = client.subscribeTrades(
    { market: 'crypto', symbol: 'BTC' },
    {
      onOpen() { tradesOpens.push(true); },
      onClose(ev) { tradesCloses.push(ev); },
      onError(err) { tradesErrors.push(err); },
    },
  );
  const depthSub = client.subscribeDepth(
    { market: 'crypto', symbol: 'BTC' },
    {
      onError(err) { depthErrors.push(err); },
    },
  );
  t.after(() => {
    tradesSub.close();
    depthSub.close();
  });

  let tradesMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades');
  let depthMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth');
  const tradesIds = [tradesMsg.id];
  const depthIds = [depthMsg.id];

  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  // Advance both to attempt 1 (1000ms): trades via retryable res, depth via retryable res
  ch.port2.postMessage({
    kind: 'res',
    id: tradesMsg.id,
    ok: false,
    error: { code: 'BUSY', message: 't1', retryable: true },
  });
  ch.port2.postMessage({
    kind: 'res',
    id: depthMsg.id,
    ok: false,
    error: { code: 'BUSY', message: 'd1', retryable: true },
  });
  await Promise.all([tradesErrors.next(), depthErrors.next()]);

  t.mock.timers.tick(1000);
  tradesMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades' && !tradesIds.includes(msg.id));
  depthMsg = await ch.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth' && !depthIds.includes(msg.id));
  tradesIds.push(tradesMsg.id);
  depthIds.push(depthMsg.id);

  // Open only tradesSub (resets trades attempt to 0); fail depthSub again (advances depth to 2000ms)
  ch.port2.postMessage({ kind: 'event', id: tradesMsg.id, seq: 1, event: { type: 'open' } });
  await tradesOpens.next();

  ch.port2.postMessage({
    kind: 'event',
    id: tradesMsg.id,
    seq: 2,
    event: { type: 'close', recoverable: true, reason: 't2-drop' },
  });
  ch.port2.postMessage({
    kind: 'res',
    id: depthMsg.id,
    ok: false,
    error: { code: 'BUSY', message: 'd2', retryable: true },
  });
  await Promise.all([tradesCloses.next(), depthErrors.next()]);

  // At 1000ms only trades should resubscribe; depth is waiting for 2000ms
  t.mock.timers.tick(1000);
  const tradesResub = await ch.waitForMessage(
    msg => msg.kind === 'sub' && msg.channel === 'trades' && !tradesIds.includes(msg.id),
  );
  tradesIds.push(tradesResub.id);
  await flushPortMessages(client, ch);
  assert.equal(ch.received.filter(m => m.kind === 'sub' && m.channel === 'depth').length, 2);

  // At +1000ms (total 2000ms since depth failure), depth resubscribes
  t.mock.timers.tick(1000);
  const depthResub = await ch.waitForMessage(
    msg => msg.kind === 'sub' && msg.channel === 'depth' && !depthIds.includes(msg.id),
  );
  depthIds.push(depthResub.id);
  assert.equal(tradesIds.length, 3);
  assert.equal(depthIds.length, 3);
});

test('multiplexed subscribeTrades and subscribeDepth track seq ACKs per id and handle independent unsub cleanly', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const ch = createPortHarness(t);
  win.emitMessage('engine-port', [ch.port1]);

  const tradesAItems = [];
  const tradesBItems = [];
  const depthAEvents = [];
  const depthBEvents = [];

  // Deliberately multiplex two trades subscribers on the same symbol plus two depth subscribers
  const subTradesA = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    { onTrades(items, meta) { tradesAItems.push({ items, meta }); } },
  );
  const subTradesB = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    { onTrades(items, meta) { tradesBItems.push({ items, meta }); } },
  );
  const subDepthA = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    { onDepth(ev) { depthAEvents.push(ev); } },
  );
  const subDepthB = client.subscribeDepth(
    { market: 'us', symbol: 'NVDA' },
    { onDepth(ev) { depthBEvents.push(ev); } },
  );

  t.after(() => {
    subTradesA.close();
    subTradesB.close();
    subDepthA.close();
    subDepthB.close();
  });

  const subMsgs = [];
  for (let i = 0; i < 4; i += 1) {
    subMsgs.push(await ch.waitForMessage(
      msg => msg.kind === 'sub' && !subMsgs.some(seen => seen.id === msg.id),
    ));
  }
  const [tAMsg, tBMsg, dAMsg, dBMsg] = subMsgs;
  assert.equal(new Set(subMsgs.map(m => m.id)).size, 4);

  // Interleave events with distinct seq numbers + invalid seq values (must not ACK invalid seq)
  ch.port2.postMessage({ kind: 'event', id: tAMsg.id, seq: 1, event: { type: 'trades', items: [{ price: 70000 }], dropped: 0, resyncRequired: false } });
  ch.port2.postMessage({ kind: 'event', id: dAMsg.id, seq: 1, event: { type: 'depth', bids: [[200, 1]], asks: [[201, 2]] } });
  ch.port2.postMessage({ kind: 'event', id: tBMsg.id, seq: 1, event: { type: 'trades', items: [{ price: 70050 }], dropped: 1, resyncRequired: true } });
  ch.port2.postMessage({ kind: 'event', id: dBMsg.id, seq: 0, event: { type: 'depth', bids: [[120, 3]], asks: [[121, 4]] } });
  ch.port2.postMessage({ kind: 'event', id: tAMsg.id, seq: 2, event: { type: 'trades', items: [{ price: 70100 }], dropped: 0, resyncRequired: false } });
  ch.port2.postMessage({ kind: 'event', id: dBMsg.id, seq: 1, event: { type: 'depth', bids: [[122, 5]], asks: [[123, 6]] } });

  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === tAMsg.id && msg.seq === 1);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === dAMsg.id && msg.seq === 1);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === tBMsg.id && msg.seq === 1);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === tAMsg.id && msg.seq === 2);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === dBMsg.id && msg.seq === 1);

  assert.equal(
    ch.received.some(msg => msg.kind === 'ack' && msg.id === dBMsg.id && msg.seq === 0),
    false,
  );

  // Independently unsubscribe subTradesA and subDepthA (and verify idempotent second close)
  subTradesA.close();
  subTradesA.close();
  subDepthA.close();

  await ch.waitForMessage(msg => msg.kind === 'unsub' && msg.id === tAMsg.id);
  await ch.waitForMessage(msg => msg.kind === 'unsub' && msg.id === dAMsg.id);

  // Late events for unsubscribed ids must not trigger callbacks or ACKs; remaining siblings continue normally
  ch.port2.postMessage({ kind: 'event', id: tAMsg.id, seq: 3, event: { type: 'trades', items: [{ price: 99999 }] } });
  ch.port2.postMessage({ kind: 'event', id: dAMsg.id, seq: 2, event: { type: 'depth', bids: [[999, 1]], asks: [] } });
  ch.port2.postMessage({ kind: 'event', id: tBMsg.id, seq: 2, event: { type: 'trades', items: [{ price: 70200 }], dropped: 0, resyncRequired: false } });
  ch.port2.postMessage({ kind: 'event', id: dBMsg.id, seq: 2, event: { type: 'depth', bids: [[124, 7]], asks: [[125, 8]] } });

  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === tBMsg.id && msg.seq === 2);
  await ch.waitForMessage(msg => msg.kind === 'ack' && msg.id === dBMsg.id && msg.seq === 2);
  await flushPortMessages(client, ch);

  assert.equal(ch.received.filter(m => m.kind === 'unsub').length, 2);
  assert.equal(ch.received.some(m => m.kind === 'ack' && m.id === tAMsg.id && m.seq === 3), false);
  assert.equal(ch.received.some(m => m.kind === 'ack' && m.id === dAMsg.id && m.seq === 2), false);

  assert.deepEqual(tradesAItems, [
    { items: [{ price: 70000 }], meta: { dropped: 0, resyncRequired: false } },
    { items: [{ price: 70100 }], meta: { dropped: 0, resyncRequired: false } },
  ]);
  assert.deepEqual(tradesBItems, [
    { items: [{ price: 70050 }], meta: { dropped: 1, resyncRequired: true } },
    { items: [{ price: 70200 }], meta: { dropped: 0, resyncRequired: false } },
  ]);
  assert.deepEqual(depthAEvents, [
    { type: 'depth', bids: [[200, 1]], asks: [[201, 2]] },
  ]);
  assert.deepEqual(depthBEvents, [
    { type: 'depth', bids: [[120, 3]], asks: [[121, 4]] },
    { type: 'depth', bids: [[122, 5]], asks: [[123, 6]] },
    { type: 'depth', bids: [[124, 7]], asks: [[125, 8]] },
  ]);
});

test('restartEngine recovery (restart-engine / engine-state restarting -> ready -> new engine-port) preserves active subscriptions and clears backoff state', async t => {
  const win = createMockWindow();
  t.after(() => win.emitEvent('pagehide'));

  const client = createDeskClient({ win, connectTimeoutMs: 5000 });
  const states = [];
  client.onEngineState(state => states.push(state));

  const ch1 = createPortHarness(t);
  win.emitMessage('engine-port', [ch1.port1]);

  const tradesOpens = createSignalQueue();
  const tradesCloses = createSignalQueue();
  const tradesEvents = [];
  const depthEvents = [];
  const closedEvents = [];

  const tradesSub = client.subscribeTrades(
    { market: 'kr', symbol: '005930' },
    {
      onOpen() { tradesOpens.push(true); },
      onClose(ev) { tradesCloses.push(ev); },
      onTrades(items, meta) { tradesEvents.push({ items, meta }); },
    },
  );
  const depthSub = client.subscribeDepth(
    { market: 'us', symbol: 'AAPL' },
    {
      onDepth(ev) { depthEvents.push(ev); },
    },
  );
  const droppedSub = client.subscribeTrades(
    { market: 'us', symbol: 'MSFT' },
    {
      onTrades(items) { closedEvents.push(items); },
    },
  );
  t.after(() => {
    tradesSub.close();
    depthSub.close();
    droppedSub.close();
  });

  const t1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === '005930');
  const d1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'AAPL');
  const m1 = await ch1.waitForMessage(msg => msg.kind === 'sub' && msg.params.symbol === 'MSFT');

  // Close droppedSub cleanly before restart
  droppedSub.close();
  await ch1.waitForMessage(msg => msg.kind === 'unsub' && msg.id === m1.id);

  // Put tradesSub into an active backoff timer (1000ms) prior to engine restart
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());

  ch1.port2.postMessage({
    kind: 'event',
    id: t1.id,
    seq: 1,
    event: { type: 'close', recoverable: true, reason: 'pre-restart-drop' },
  });
  await tradesCloses.next();

  // Trigger restartEngine() and walk through restarting -> ready -> new engine-port
  client.restartEngine();
  assert.deepEqual(win.posted.at(-1), { data: { type: 'restart-engine' }, targetOrigin: '*' });
  assert.deepEqual(states.at(-1), { status: 'restarting' });

  win.emitMessage({ type: 'engine-state', status: 'restarting' });
  win.emitMessage({ type: 'engine-state', status: 'ready' });
  assert.deepEqual(states.at(-1), { status: 'ready' });

  const ch2 = createPortHarness(t);
  win.emitMessage('engine-port', [ch2.port1]);

  // Active subscriptions are immediately re-subscribed on ch2 without waiting for old backoff timer
  const t2 = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'trades' && msg.params.symbol === '005930');
  const d2 = await ch2.waitForMessage(msg => msg.kind === 'sub' && msg.channel === 'depth' && msg.params.symbol === 'AAPL');
  assert.notEqual(t2.id, t1.id);
  assert.notEqual(d2.id, d1.id);

  // Advancing timers must not trigger any leftover backoff resubscription from ch1
  t.mock.timers.tick(15000);
  await flushPortMessages(client, ch2);
  assert.equal(ch2.received.filter(m => m.kind === 'sub').length, 2);

  // Deliver events on new port and confirm ACKs + preserved callbacks (and no MSFT resubscription)
  ch2.port2.postMessage({ kind: 'event', id: t2.id, seq: 1, event: { type: 'open' } });
  ch2.port2.postMessage({
    kind: 'event',
    id: t2.id,
    seq: 2,
    event: { type: 'trades', items: [{ price: 71500, size: 4 }], dropped: 0, resyncRequired: false },
  });
  ch2.port2.postMessage({
    kind: 'event',
    id: d2.id,
    seq: 1,
    event: { type: 'depth', bids: [[230, 10]], asks: [[231, 5]] },
  });

  await tradesOpens.next();
  await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === t2.id && msg.seq === 1);
  await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === t2.id && msg.seq === 2);
  await ch2.waitForMessage(msg => msg.kind === 'ack' && msg.id === d2.id && msg.seq === 1);

  assert.deepEqual(tradesEvents, [
    { items: [{ price: 71500, size: 4 }], meta: { dropped: 0, resyncRequired: false } },
  ]);
  assert.deepEqual(depthEvents, [
    { type: 'depth', bids: [[230, 10]], asks: [[231, 5]] },
  ]);
  assert.equal(closedEvents.length, 0);

  // Verify attempt counter was reset by attachPort/open (next recoverable close waits 1000ms)
  ch2.port2.postMessage({
    kind: 'event',
    id: t2.id,
    seq: 3,
    event: { type: 'close', recoverable: true, reason: 'post-restart-drop' },
  });
  await tradesCloses.next();

  t.mock.timers.tick(999);
  await flushPortMessages(client, ch2);
  assert.equal(ch2.received.filter(m => m.kind === 'sub').length, 2);

  t.mock.timers.tick(1);
  const t3 = await ch2.waitForMessage(
    msg => msg.kind === 'sub' && msg.channel === 'trades' && msg.id !== t2.id,
  );
  assert.deepEqual(t3.params, { market: 'kr', symbol: '005930' });
});
