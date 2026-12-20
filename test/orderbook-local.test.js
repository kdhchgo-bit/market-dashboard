import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';

function createMockWebSocketClass() {
  const instances = [];

  class MockWebSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      this.closeCalls = 0;
      this.sent = [];
      instances.push(this);
    }

    send(payload) {
      this.sent.push(payload);
    }

    close() {
      this.closed = true;
      this.closeCalls += 1;
    }

    emitOpen() {
      this.emit('open');
    }

    emitMessage(data) {
      this.emit('message', typeof data === 'string' ? data : JSON.stringify(data));
    }

    emitClose() {
      this.emit('close');
    }
  }

  MockWebSocket.instances = instances;
  return MockWebSocket;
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

function makeJsonResponse(body, { status = 200, headers = {} } = {}) {
  const normalized = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get(name) {
        return normalized.get(String(name).toLowerCase()) ?? null;
      },
    },
    async json() {
      return body;
    },
  };
}

async function flushAsync(ms = 0) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

test('Binance USDⓈ-M Futures sync buffers pre-snapshot events, drops stale, aligns first, applies pu chain, and deletes qty=0', async () => {
  const MockWebSocket = createMockWebSocketClass();
  const snapshotDeferred = createDeferred();
  const fetchCalls = [];

  const fetchImpl = async (url) => {
    fetchCalls.push(url);
    return snapshotDeferred.promise;
  };

  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 0,
    fetchImpl,
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  assert.equal(MockWebSocket.instances.length, 1);
  const ws = MockWebSocket.instances[0];
  assert.equal(ws.url, 'wss://fstream.binance.com/ws/btcusdt@depth@100ms');

  ws.emitOpen();
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0], 'https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000');

  // Buffer events before REST snapshot resolves:
  // 1) Stale event (u < lastUpdateId=100) -> should be dropped
  ws.emitMessage({
    e: 'depthUpdate',
    U: 90,
    u: 99,
    pu: 89,
    b: [['100', '999']],
    a: [['102', '999']],
  });

  // 2) First aligned event (U <= 100 && u >= 100) -> should be applied
  ws.emitMessage({
    e: 'depthUpdate',
    U: 98,
    u: 105,
    pu: 97,
    b: [['100', '2.5'], ['99', '0']],
    a: [['102', '1.5'], ['103', '0']],
  });

  // 3) Chained event (pu === 105) -> should be applied
  ws.emitMessage({
    e: 'depthUpdate',
    U: 106,
    u: 108,
    pu: 105,
    b: [['98', '4.0']],
    a: [['104', '3.0']],
  });

  // Still not synced before REST snapshot resolves
  assert.equal(ob.getStatus().synced, false);

  snapshotDeferred.resolve(makeJsonResponse({
    lastUpdateId: 100,
    bids: [['100', '1.0'], ['99', '5.0']],
    asks: [['102', '2.0'], ['103', '6.0']],
  }));

  await flushAsync();

  const status = ob.getStatus();
  assert.equal(status.synced, true);
  assert.equal(status.resyncCount, 0);

  const snap = ob.getSnapshot();
  assert.equal(snap.synced, true);
  assert.equal(snap.lastUpdateId, 108);
  assert.deepEqual(snap.bids, [[100, 2.5], [98, 4.0]]);
  assert.deepEqual(snap.asks, [[102, 1.5], [104, 3.0]]);

  ob.stop();
});

test('Sequence gap (pu !== prevU) increments resyncCount and automatically re-fetches snapshot', async () => {
  const MockWebSocket = createMockWebSocketClass();
  const fetchCalls = [];
  let snapshotIndex = 0;

  const snapshots = [
    {
      lastUpdateId: 200,
      bids: [['100', '1.0']],
      asks: [['101', '1.0']],
    },
    {
      lastUpdateId: 300,
      bids: [['100', '10.0']],
      asks: [['101', '12.0']],
    },
  ];

  const fetchImpl = async (url) => {
    fetchCalls.push(url);
    const body = snapshots[snapshotIndex++];
    return makeJsonResponse(body);
  };

  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'ETHUSDT',
    snapshotIntervalMs: 0,
    fetchImpl,
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  await flushAsync();

  // First aligned event for snapshot #1 (lastUpdateId=200)
  ws.emitMessage({
    U: 199,
    u: 205,
    pu: 198,
    b: [['100', '2.0']],
    a: [['101', '2.0']],
  });
  assert.equal(ob.getStatus().synced, true);
  assert.equal(ob.getStatus().resyncCount, 0);

  // Trigger sequence gap: pu (206) !== prevU (205)
  ws.emitMessage({
    U: 207,
    u: 210,
    pu: 206,
    b: [['100', '99.0']],
    a: [['101', '99.0']],
  });

  await flushAsync();

  assert.equal(fetchCalls.length, 2);
  assert.equal(ob.getStatus().resyncCount, 1);
  assert.equal(ob.getStatus().synced, false);

  // Align with snapshot #2 (lastUpdateId=300)
  ws.emitMessage({
    U: 299,
    u: 305,
    pu: 298,
    b: [['100', '11.0']],
    a: [['101', '13.0']],
  });

  const snap = ob.getSnapshot();
  assert.equal(snap.synced, true);
  assert.equal(snap.resyncCount, 1);
  assert.equal(snap.lastUpdateId, 305);
  assert.deepEqual(snap.bids, [[100, 11.0]]);
  assert.deepEqual(snap.asks, [[101, 13.0]]);

  ob.stop();
});

test('Binance Spot sync enforces U <= lastUpdateId + 1 && u >= lastUpdateId + 1 and U === prevU + 1', async () => {
  const MockWebSocket = createMockWebSocketClass();
  const fetchCalls = [];
  let snapshotIndex = 0;

  const fetchImpl = async (url) => {
    fetchCalls.push(url);
    if (snapshotIndex++ === 0) {
      return makeJsonResponse({
        lastUpdateId: 500,
        bids: [['50', '1.0'], ['49', '2.0']],
        asks: [['51', '1.5'], ['52', '3.0']],
      });
    }
    return makeJsonResponse({
      lastUpdateId: 600,
      bids: [['50', '8.0']],
      asks: [['51', '8.0']],
    });
  };

  const ob = createLocalOrderbook({
    market: 'spot',
    symbol: 'SOLUSDT',
    snapshotIntervalMs: 0,
    fetchImpl,
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  assert.equal(ws.url, 'wss://stream.binance.com:9443/ws/solusdt@depth@100ms');

  ws.emitOpen();
  await flushAsync();

  assert.equal(fetchCalls[0], 'https://api.binance.com/api/v3/depth?symbol=SOLUSDT&limit=1000');

  // u <= lastUpdateId (500 <= 500) -> dropped
  ws.emitMessage({
    U: 495,
    u: 500,
    b: [['50', '999']],
    a: [['51', '999']],
  });
  assert.equal(ob.getStatus().synced, false);

  // First aligned event: U <= 501 && u >= 501
  ws.emitMessage({
    U: 501,
    u: 503,
    b: [['50', '3.5'], ['49', '0']],
    a: [['51', '2.5']],
  });
  assert.equal(ob.getStatus().synced, true);

  // Next event: U === prevU + 1 (504 === 503 + 1)
  ws.emitMessage({
    U: 504,
    u: 506,
    b: [['48', '5.0']],
    a: [['52', '0']],
  });

  let snap = ob.getSnapshot();
  assert.equal(snap.lastUpdateId, 506);
  assert.deepEqual(snap.bids, [[50, 3.5], [48, 5.0]]);
  assert.deepEqual(snap.asks, [[51, 2.5]]);

  // Gap event: U !== prevU + 1 (508 !== 507) -> triggers resync
  ws.emitMessage({
    U: 508,
    u: 510,
    b: [['50', '100']],
    a: [],
  });

  await flushAsync();
  assert.equal(fetchCalls.length, 2);
  assert.equal(ob.getStatus().resyncCount, 1);

  ob.stop();
});

test('getSnapshot({ rangePct: 0.10 }) returns sorted bids/asks within ±10% of mid', async () => {
  const MockWebSocket = createMockWebSocketClass();

  const fetchImpl = async () => makeJsonResponse({
    lastUpdateId: 10,
    bids: [
      ['95', '2'],   // bestBid = 95
      ['100', '1'],  // will be deleted by first event -> bestBid=95, bestAsk=105 => mid=100
      ['90', '3'],   // exactly 100 * 0.90 = 90 (included)
      ['89.99', '4'], // outside -10% (excluded)
      ['92', '5'],   // inside (included)
    ],
    asks: [
      ['105', '2'],   // bestAsk = 105
      ['110', '3'],   // exactly 100 * 1.10 = 110 (included)
      ['110.01', '4'], // outside +10% (excluded)
      ['107', '5'],   // inside (included)
    ],
  });

  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 0,
    fetchImpl,
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  await flushAsync();

  // Align first event and delete 100 bid so bestBid=95, bestAsk=105, mid=100
  ws.emitMessage({
    U: 10,
    u: 11,
    pu: 9,
    b: [['100', '0']],
    a: [],
  });

  const snap = ob.getSnapshot({ rangePct: 0.10 });
  assert.equal(snap.mid, 100);
  // Bids sorted descending, >= 90
  assert.deepEqual(snap.bids, [
    [95, 2],
    [92, 5],
    [90, 3],
  ]);
  // Asks sorted ascending, <= 110
  assert.deepEqual(snap.asks, [
    [105, 2],
    [107, 5],
    [110, 3],
  ]);

  ob.stop();
});

test('429 and 418 REST responses are recorded in getStatus() and trigger backoff/stop without crashing', async () => {
  // Part A: 429 rate limit -> records last429At, calls onError, schedules retry via Retry-After
  {
    const MockWebSocket = createMockWebSocketClass();
    const errors = [];
    let attempt = 0;

    const fetchImpl = async () => {
      attempt += 1;
      if (attempt === 1) {
        return makeJsonResponse(
          { msg: 'Too many requests' },
          { status: 429, headers: { 'retry-after': '0.02' } },
        );
      }
      return makeJsonResponse({
        lastUpdateId: 10,
        bids: [['100', '1']],
        asks: [['101', '1']],
      });
    };

    const ob = createLocalOrderbook({
      market: 'crypto',
      symbol: 'BTCUSDT',
      snapshotIntervalMs: 0,
      fetchImpl,
      WebSocketImpl: MockWebSocket,
      onError: err => errors.push(err),
    });

    ob.start();
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    await flushAsync(5);

    const status429 = ob.getStatus();
    assert.equal(typeof status429.last429At, 'number');
    assert.equal(status429.last418At, null);
    assert.equal(status429.synced, false);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].status, 429);
    assert.equal(errors[0].retryAfterMs, 20);

    // Wait for Retry-After backoff retry to succeed
    await flushAsync(45);
    assert.equal(attempt, 2);

    ws.emitMessage({ U: 10, u: 10, pu: 9, b: [], a: [] });
    assert.equal(ob.getStatus().synced, true);

    ob.stop();
  }

  // Part B: 418 IP ban -> records last418At, calls onError, stops instance & closes WS
  {
    const MockWebSocket = createMockWebSocketClass();
    const errors = [];
    let fetchCalls = 0;

    const fetchImpl = async () => {
      fetchCalls += 1;
      return makeJsonResponse({ msg: 'IP banned' }, { status: 418 });
    };

    const ob = createLocalOrderbook({
      market: 'crypto',
      symbol: 'BTCUSDT',
      snapshotIntervalMs: 0,
      fetchImpl,
      WebSocketImpl: MockWebSocket,
      onError: err => errors.push(err),
    });

    ob.start();
    const ws = MockWebSocket.instances[0];
    ws.emitOpen();
    await flushAsync(10);

    const status418 = ob.getStatus();
    assert.equal(typeof status418.last418At, 'number');
    assert.equal(status418.synced, false);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].status, 418);
    assert.equal(ws.closed, true);
    assert.equal(fetchCalls, 1);

    // Late WS messages after 418 auto-stop must be ignored
    ws.emitMessage({ U: 10, u: 11, pu: 9, b: [['100', '5']], a: [] });
    assert.equal(ob.getStatus().levelsCount, 0);
  }
});

test('stop() closes WS, clears timers, and prevents late writes from WS or in-flight REST', async () => {
  const MockWebSocket = createMockWebSocketClass();
  const snapshotDeferred = createDeferred();
  let snapshotEmissions = 0;

  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 15,
    fetchImpl: () => snapshotDeferred.promise,
    WebSocketImpl: MockWebSocket,
    onSnapshot: () => {
      snapshotEmissions += 1;
    },
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();

  // Stop while REST snapshot is still in flight and interval timer is active
  ob.stop();
  assert.equal(ws.closed, true);
  assert.equal(ws.closeCalls >= 1, true);

  // Late REST snapshot resolves after stop() -> must not populate book
  snapshotDeferred.resolve(makeJsonResponse({
    lastUpdateId: 50,
    bids: [['100', '5']],
    asks: [['101', '5']],
  }));
  await flushAsync();

  // Late WS message emitted after stop() -> must not populate book
  ws.emitMessage({
    U: 50,
    u: 51,
    pu: 49,
    b: [['100', '99']],
    a: [['101', '99']],
  });

  // Wait past snapshotIntervalMs to ensure interval timer was cleared
  await flushAsync(40);

  const status = ob.getStatus();
  assert.equal(status.synced, false);
  assert.equal(status.levelsCount, 0);
  assert.equal(snapshotEmissions, 0);

  const snap = ob.getSnapshot();
  assert.deepEqual(snap.bids, []);
  assert.deepEqual(snap.asks, []);
});
