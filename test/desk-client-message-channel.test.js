import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import { createMarketEngine } from '../market-service.mjs';
import { createDeskClient } from '../src/desk-client.js';

const VALID_ERROR_CODES = new Set([
  'INVALID_ARGUMENT',
  'UNAVAILABLE',
  'CONFLICT',
  'UPSTREAM_ERROR',
  'ABORTED',
  'INTERNAL',
]);

function createMockWindow() {
  const listeners = new Map();
  const posted = [];

  return {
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
      const event = { source: this, origin: '*', data, ports };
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
}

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
      this.dispatchEvent(new Event('close'));
    }

    emitTrade(payload) {
      if (this.readyState !== MockWebSocket.OPEN) return;
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function formatError(error, aborted) {
  const code = VALID_ERROR_CODES.has(error?.code) ? error.code : (aborted ? 'ABORTED' : 'INTERNAL');
  return {
    code,
    message: error?.message || '요청 처리 중 오류가 발생했습니다.',
    retryable: Boolean(error?.retryable),
  };
}

/**
 * Wires a Node worker_threads MessagePort to createMarketEngine using the exact
 * electron/engine.mjs message protocol while recording wire traffic for assertions.
 */
function attachEngineWirePort(engine, port) {
  const state = { controllers: new Map(), subs: new Map(), closed: false };
  const wireLog = [];
  const waiters = [];

  function record(direction, msg) {
    const entry = { direction, msg };
    wireLog.push(entry);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter.predicate(entry)) {
        waiters.splice(i, 1);
        waiter.resolve(entry);
      }
    }
  }

  function safePost(message) {
    if (state.closed) return;
    record('out', message);
    try {
      port.postMessage(message);
    } catch {}
  }

  function cleanup() {
    if (state.closed) return;
    state.closed = true;
    for (const controller of state.controllers.values()) {
      try { controller.abort(); } catch {}
    }
    state.controllers.clear();
    for (const handle of state.subs.values()) {
      try { handle.close(); } catch {}
    }
    state.subs.clear();
  }

  const closePromise = new Promise(resolve => {
    port.once('close', () => {
      cleanup();
      resolve();
    });
  });

  port.onmessage = async ({ data }) => {
    if (state.closed || !data || typeof data !== 'object') return;
    record('in', data);
    const { kind, id } = data;
    if (id === undefined || id === null) return;

    if (kind === 'call') {
      if (state.controllers.has(id)) {
        safePost({
          kind: 'res',
          id,
          ok: false,
          error: { code: 'CONFLICT', message: '중복된 요청 ID입니다.', retryable: false },
        });
        return;
      }
      const controller = new AbortController();
      state.controllers.set(id, controller);
      try {
        const result = await engine.call(data.method, data.params ?? {}, { signal: controller.signal });
        if (!state.closed) safePost({ kind: 'res', id, ok: true, data: result });
      } catch (error) {
        if (!state.closed) {
          safePost({ kind: 'res', id, ok: false, error: formatError(error, controller.signal.aborted) });
        }
      } finally {
        state.controllers.delete(id);
      }
      return;
    }

    if (kind === 'cancel') {
      state.controllers.get(id)?.abort();
      return;
    }

    if (kind === 'sub') {
      if (state.subs.has(id)) {
        safePost({
          kind: 'res',
          id,
          ok: false,
          error: { code: 'CONFLICT', message: '이미 사용 중인 구독 ID입니다.', retryable: false },
        });
        return;
      }
      let seq = 0;
      let closedSync = false;
      let handle;
      try {
        handle = engine.subscribe(data.channel, data.params ?? {}, event => {
          if (state.closed) return;
          if (handle && state.subs.get(id) !== handle) return;
          seq += 1;
          safePost({ kind: 'event', id, seq, event });
          if (event?.type === 'close') {
            closedSync = true;
            state.subs.delete(id);
            try { handle?.close(); } catch {}
          }
        });
        if (closedSync || state.closed) {
          try { handle.close(); } catch {}
        } else {
          state.subs.set(id, handle);
        }
      } catch (error) {
        safePost({ kind: 'res', id, ok: false, error: formatError(error, false) });
      }
      return;
    }

    if (kind === 'unsub') {
      const handle = state.subs.get(id);
      if (handle) {
        state.subs.delete(id);
        try { handle.close(); } catch {}
      }
      return;
    }

    if (kind === 'ack') {
      const handle = state.subs.get(id);
      if (handle && typeof handle.ack === 'function' && Number.isSafeInteger(data.seq) && data.seq > 0) {
        try { handle.ack(data.seq); } catch {}
      }
    }
  };
  port.start?.();

  function waitForWire(predicate, timeoutMs = 3000) {
    const existing = wireLog.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for wire message`));
      }, timeoutMs);
      const entry = {
        predicate,
        resolve(item) {
          clearTimeout(timer);
          resolve(item);
        },
      };
      waiters.push(entry);
    });
  }

  return {
    wireLog,
    waitForWire,
    waitClosed: () => closePromise,
    close() {
      cleanup();
      port.onmessage = null;
      try { port.close(); } catch {}
    },
  };
}

function createOfflineHarness(t, { onKlinesFetch } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-mc-'));
  const ranksData = {
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  };
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify(ranksData));

  const originalFetch = globalThis.fetch;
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
    if (u.includes('/klines')) {
      const signal = init?.signal;
      onKlinesFetch?.(u, signal);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return await new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('Offline klines request timed out')), 10000);
        timer.unref?.();
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      });
    }
    throw new Error(`Unexpected offline fetch URL: ${u}`);
  };

  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });

  const win = createMockWindow();
  const deskClient = createDeskClient({ win, connectTimeoutMs: 5000 });
  const { port1, port2 } = new MessageChannel();
  const wire = attachEngineWirePort(engine, port1);

  t.after(async () => {
    win.emitEvent('pagehide');
    wire.close();
    try { port2.close(); } catch {}
    await engine.close();
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  });

  return { dir, ranksData, sockets, engine, win, deskClient, port1, port2, wire };
}

function waitForCondition(check, timeoutMs = 2000) {
  if (check()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
      }
    }, 10);
  });
}

test('1. deskClient receives engine-port with MessagePort port2 and resolves getAccess, getAlerts, getRanks over MessageChannel', async t => {
  const { win, deskClient, port2, ranksData, wire } = createOfflineHarness(t);

  const states = [];
  deskClient.onEngineState(state => states.push(state));

  assert.deepEqual(win.posted, [{ data: { type: 'request-engine-port' }, targetOrigin: '*' }]);

  win.emitMessage('engine-port', [port2]);
  assert.deepEqual(states.at(-1), { status: 'ready' });

  const [access, alerts, ranks] = await Promise.all([
    deskClient.getAccess(),
    deskClient.getAlerts(),
    deskClient.getRanks(),
  ]);

  assert.deepEqual(access, { kr: false, us: false, usDepth: false });
  assert.deepEqual(alerts, {
    enabled: true,
    desktop: process.platform === 'win32',
    history: [],
    rules: [],
  });
  assert.deepEqual(ranks, ranksData);

  const inboundCalls = wire.wireLog.filter(e => e.direction === 'in' && e.msg.kind === 'call').map(e => e.msg.method);
  const outboundOk = wire.wireLog.filter(e => e.direction === 'out' && e.msg.kind === 'res' && e.msg.ok === true);
  assert.deepEqual(inboundCalls.sort(), ['access.get', 'alerts.get', 'ranks.get']);
  assert.equal(outboundOk.length, 3);
});

test('2. cancelling an in-flight RPC via AbortController transmits { kind: "cancel" } over real MessagePort and aborts cleanly', async t => {
  let klinesStartedResolve;
  const klinesStarted = new Promise(resolve => {
    klinesStartedResolve = resolve;
  });

  const { win, deskClient, port2, wire } = createOfflineHarness(t, {
    onKlinesFetch: () => klinesStartedResolve(),
  });

  win.emitMessage('engine-port', [port2]);

  const controller = new AbortController();
  const barsPromise = deskClient.getBars(
    { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: 1700000000, to: 1700003600 },
    { signal: controller.signal },
  );

  const callEntry = await wire.waitForWire(e => e.direction === 'in' && e.msg.kind === 'call' && e.msg.method === 'bars.get');
  await klinesStarted;

  controller.abort();

  await assert.rejects(
    barsPromise,
    err => err?.name === 'AbortError',
  );

  const cancelEntry = await wire.waitForWire(
    e => e.direction === 'in' && e.msg.kind === 'cancel' && e.msg.id === callEntry.msg.id,
  );
  assert.deepEqual(cancelEntry.msg, { kind: 'cancel', id: callEntry.msg.id });

  const abortedRes = await wire.waitForWire(
    e => e.direction === 'out' && e.msg.kind === 'res' && e.msg.id === callEntry.msg.id,
  );
  assert.equal(abortedRes.msg.ok, false);
  assert.equal(abortedRes.msg.error.code, 'ABORTED');

  // Verify the MessageChannel remains healthy for subsequent RPC calls after cancellation.
  const accessAfterAbort = await deskClient.getAccess();
  assert.deepEqual(accessAfterAbort, { kr: false, us: false, usDepth: false });
});

test('3. subscribeTrades / unsub + ack sequence flows over real MessagePort and closes ports without dangling handles', async t => {
  const { win, deskClient, port1, port2, sockets, engine, wire } = createOfflineHarness(t);

  win.emitMessage('engine-port', [port2]);

  let opened = 0;
  const statuses = [];
  const tradeBatches = [];
  const errors = [];
  const closes = [];

  const sub = deskClient.subscribeTrades(
    { market: 'spot', symbol: 'BTCUSDT' },
    {
      onOpen() { opened += 1; },
      onStatus(ev) { statuses.push(ev); },
      onTrades(items, meta) { tradeBatches.push({ items, meta }); },
      onError(err) { errors.push(err); },
      onClose(ev) { closes.push(ev); },
    },
  );

  const subWire = await wire.waitForWire(e => e.direction === 'in' && e.msg.kind === 'sub' && e.msg.channel === 'trades');
  const subId = subWire.msg.id;
  assert.deepEqual(subWire.msg.params, { market: 'spot', symbol: 'BTCUSDT' });

  await waitForCondition(() => opened === 1 && statuses.length === 1 && sockets.length === 1);
  const ws = sockets[0];

  // Emit 5 trade batches (exceeding maxInFlight=4) so later deliveries require ack flow control over MessagePort.
  for (let i = 1; i <= 5; i += 1) {
    ws.emitTrade({
      e: 'aggTrade',
      T: (1700000000 + i) * 1000,
      p: String(50000 + i),
      q: '0.25',
      m: i % 2 === 0,
      a: i,
    });
    await waitForCondition(() => tradeBatches.length >= i);
  }

  assert.equal(tradeBatches.length, 5);
  assert.deepEqual(
    tradeBatches.map(b => b.items[0].id),
    [1, 2, 3, 4, 5],
  );
  assert.equal(errors.length, 0);
  assert.equal(closes.length, 0);

  // Verify outbound event seq numbers (open, status, 5 trade batches => seq 1..7) and matching inbound acks.
  await wire.waitForWire(e => e.direction === 'in' && e.msg.kind === 'ack' && e.msg.id === subId && e.msg.seq === 7);
  const outEvents = wire.wireLog.filter(e => e.direction === 'out' && e.msg.kind === 'event' && e.msg.id === subId);
  const inAcks = wire.wireLog.filter(e => e.direction === 'in' && e.msg.kind === 'ack' && e.msg.id === subId);

  assert.deepEqual(outEvents.map(e => e.msg.seq), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(inAcks.map(e => e.msg.seq), [1, 2, 3, 4, 5, 6, 7]);

  // Unsubscribe and confirm unsub wire message + upstream WebSocket shutdown.
  sub.close();
  const unsubWire = await wire.waitForWire(e => e.direction === 'in' && e.msg.kind === 'unsub' && e.msg.id === subId);
  assert.deepEqual(unsubWire.msg, { kind: 'unsub', id: subId });
  await waitForCondition(() => ws.closeCalls === 1);

  // Explicitly close both MessagePorts and engine, ensuring clean close without dangling handles.
  const port2Closed = new Promise(resolve => {
    port2.once('close', resolve);
  });
  win.emitEvent('pagehide');
  port2.onmessage = null;
  port2.close();
  port1.close();
  await Promise.all([wire.waitClosed(), port2Closed, engine.close()]);
});
