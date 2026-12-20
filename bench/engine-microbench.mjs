import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createMarketEngine } from '../market-service.mjs';

const require = createRequire(import.meta.url);
const roundMs = value => Number(value.toFixed(3));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextTick = () => new Promise(resolve => setImmediate(resolve));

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
      instances.push(this);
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

    emitOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    }

    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function summarizeLatencies(name, samplesMs, totalElapsedMs, extra = {}) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const count = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Index = Math.min(count - 1, Math.floor(count * 0.95));
  return {
    name,
    iterations: count,
    elapsedMs: roundMs(totalElapsedMs),
    avgLatencyMs: roundMs(count ? sum / count : 0),
    p95LatencyMs: roundMs(count ? sorted[p95Index] : 0),
    maxLatencyMs: roundMs(count ? sorted[count - 1] : 0),
    opsPerSec: totalElapsedMs > 0 ? Number(((count * 1000) / totalElapsedMs).toFixed(1)) : 0,
    ...extra,
  };
}

async function benchRpcMethod(name, iterations, fn) {
  const samples = new Array(iterations);
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn(i);
    samples[i] = performance.now() - start;
  }
  const elapsedMs = performance.now() - t0;
  return summarizeLatencies(name, samples, elapsedMs);
}

async function benchTradesHub(engine, sockets) {
  const delivered = [];
  let sub1Trades = 0;
  let sub2Trades = 0;

  const sub1 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, event => {
    delivered.push(event.type);
    if (event.type === 'trades') {
      sub1Trades += event.items.length;
      sub1.ack();
    }
  });
  const sub2 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, event => {
    if (event.type === 'trades') {
      sub2Trades += event.items.length;
      sub2.ack();
    }
  });

  await nextTick();
  assert.equal(sockets.length, 1);
  const [ws] = sockets;
  ws.emitOpen();

  const totalMessages = 1000;
  const batches = 5;
  const perBatch = totalMessages / batches;
  const t0 = performance.now();

  for (let b = 0; b < batches; b++) {
    for (let i = 0; i < perBatch; i++) {
      const id = b * perBatch + i + 1;
      ws.emitMessage({
        e: 'aggTrade',
        T: 1795608000000 + id * 10,
        p: String(95000 + (id % 25)),
        q: '0.25',
        m: id % 2 === 0,
        a: id,
      });
    }
    await sleep(60);
  }

  const elapsedMs = roundMs(performance.now() - t0);
  sub1.close();
  sub2.close();
  assert.equal(ws.closeCalls, 1);
  assert.equal(sub1Trades, totalMessages);
  assert.equal(sub2Trades, totalMessages);

  const totalDelivered = sub1Trades + sub2Trades;
  return {
    name: 'trades_hub_fanout_2x1000',
    sharedSockets: sockets.length,
    subscribers: 2,
    inboundMessages: totalMessages,
    deliveredTrades: totalDelivered,
    elapsedMs,
    tradesPerSec: elapsedMs > 0 ? Number(((totalDelivered * 1000) / elapsedMs).toFixed(1)) : 0,
    socketClosedOnUnsub: ws.closeCalls === 1,
  };
}

async function main() {
  const originalFetch = globalThis.fetch;
  let blockedFetchAttempts = 0;
  globalThis.fetch = () => {
    blockedFetchAttempts++;
    throw new Error('Offline engine microbenchmark must not issue network requests.');
  };

  const tempDir = mkdtempSync(join(tmpdir(), 'market-desk-engine-bench-'));
  const historyFile = join(tempDir, 'order-history.local.sqlite');
  const alertFile = join(tempDir, 'alerts.local.json');
  const bundledRanksFile = fileURLToPath(new URL('../data/market-cap.json', import.meta.url));
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);

  let engine;
  let shutdownCheck = {};
  let rpcResults = [];
  let mixedRpc = {};
  let tradesHubResult = {};

  try {
    const baselineResources = process.getActiveResourcesInfo();
    const secrets = {
      kiwoomAppKey: 'bench-kw-key',
      kiwoomSecretKey: 'bench-kw-secret',
      alpacaKeyId: 'bench-alpaca-key',
      alpacaSecretKey: 'bench-alpaca-secret',
      databentoApiKey: 'bench-db-key',
    };

    engine = createMarketEngine({
      dataDirectory: tempDir,
      alertFile,
      historyFile,
      bundledRanksFile,
      secrets: () => secrets,
      alertPollMs: 60000,
      historyPollMs: 60000,
      WebSocket: MockWebSocket,
      connect: () => {
        throw new Error('Direct TCP connect is disabled in engine microbenchmark.');
      },
      onAlertNotify: () => {},
    });

    // Keep alert monitor idle (no fetch/powershell side effects) and seed 2 rules.
    await engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false });
    await engine.call('alerts.change', {
      action: 'bulk',
      interval: 'D',
      metric: 'rsi',
      condition: 'crossingUp',
      value: 50,
      instruments: [
        { exchange: 'us', symbol: 'AAPL' },
        { exchange: 'kr', symbol: '005930' },
      ],
    });

    // Initialize SQLite recording once and wait for initial collect() (blocked by fetch guard) to settle.
    const initialRec = await engine.call('orderHistory.setRecording', {
      market: 'spot',
      symbol: 'BTCUSDT',
      enabled: true,
    });
    assert.equal(initialRec.enabled, true);
    await nextTick();
    await nextTick();
    assert.equal(existsSync(historyFile), true);

    const nowSec = Math.floor(Date.now() / 1000);
    const baseMin = Math.floor(nowSec / 60) * 60;
    const readParams = {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: baseMin - 300,
      to: baseMin + 120,
      minute: baseMin,
    };

    const roundtripsPerMethod = 200;
    rpcResults = [
      await benchRpcMethod('access.get', roundtripsPerMethod, async () => {
        const res = await engine.call('access.get');
        assert.equal(res.kr, true);
      }),
      await benchRpcMethod('ranks.get', roundtripsPerMethod, async () => {
        const res = await engine.call('ranks.get');
        assert.ok(Array.isArray(res.kr) && res.kr.length > 0);
      }),
      await benchRpcMethod('orderHistory.setRecording', roundtripsPerMethod, async () => {
        const res = await engine.call('orderHistory.setRecording', {
          market: 'spot',
          symbol: 'BTCUSDT',
          enabled: true,
        });
        assert.equal(res.enabled, true);
      }),
      await benchRpcMethod('orderHistory.read', roundtripsPerMethod, async () => {
        const res = await engine.call('orderHistory.read', readParams);
        assert.equal(res.symbol, 'BTCUSDT');
      }),
      await benchRpcMethod('alerts.get', roundtripsPerMethod, async () => {
        const res = await engine.call('alerts.get');
        assert.equal(res.rules.length, 2);
      }),
      await benchRpcMethod('alerts.change', roundtripsPerMethod, async () => {
        const res = await engine.call('alerts.change', {
          action: 'settings',
          enabled: false,
          desktop: false,
        });
        assert.equal(res.snapshot.enabled, false);
      }),
    ];

    const mixedCalls = [
      () => engine.call('access.get'),
      () => engine.call('ranks.get'),
      () => engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: true }),
      () => engine.call('orderHistory.read', readParams),
      () => engine.call('alerts.get'),
      () => engine.call('alerts.change', { action: 'settings', enabled: false, desktop: false }),
    ];
    mixedRpc = await benchRpcMethod('mixed_6_methods_200', roundtripsPerMethod, async i => {
      await mixedCalls[i % mixedCalls.length]();
    });

    const disabledRec = await engine.call('orderHistory.setRecording', {
      market: 'spot',
      symbol: 'BTCUSDT',
      enabled: false,
    });
    assert.equal(disabledRec.enabled, false);

    tradesHubResult = await benchTradesHub(engine, sockets);

    const engineRef = engine;
    await engine.close();
    engine = undefined;

    const afterCloseResources = process.getActiveResourcesInfo();
    const residualTimeouts = afterCloseResources.filter(name => name === 'Timeout').length;
    const walFile = historyFile + '-wal';
    const walTruncated = !existsSync(walFile) || statSync(walFile).size === 0;

    // Verify SQLite lock is released by acquiring an immediate write lock on the file.
    const { DatabaseSync } = require('node:sqlite');
    let sqliteLockReleased = false;
    const probeDb = new DatabaseSync(historyFile, { timeout: 100 });
    try {
      probeDb.exec('BEGIN IMMEDIATE; ROLLBACK;');
      sqliteLockReleased = true;
    } finally {
      probeDb.close();
    }

    let postCloseRejected = false;
    try {
      await engineRef.call('access.get');
    } catch (error) {
      postCloseRejected = error?.code === 'UNAVAILABLE';
    }
    assert.equal(postCloseRejected, true);
    assert.equal(residualTimeouts, 0);
    assert.equal(walTruncated, true);
    assert.equal(sqliteLockReleased, true);

    shutdownCheck = {
      baselineResources,
      afterCloseResources,
      residualTimeouts,
      walTruncated,
      sqliteLockReleased,
      postCloseRejected,
    };
  } finally {
    try { await engine?.close(); } catch {}
    rmSync(tempDir, { recursive: true, force: true });
    globalThis.fetch = originalFetch;
  }

  const tempCleaned = !existsSync(tempDir);
  const report = {
    benchmark: 'market-desk-engine-microbench',
    nodeVersion: process.version,
    fetchBlocked: true,
    externalNetworkRequests: 0,
    blockedFetchAttempts,
    portless: true,
    rpcRoundtrips: rpcResults,
    mixedRpc,
    tradesHub: tradesHubResult,
    shutdown: {
      ...shutdownCheck,
      tempCleaned,
    },
  };

  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

await main();
