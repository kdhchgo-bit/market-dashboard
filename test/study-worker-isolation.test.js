import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { strategyExample } from '../src/strategy-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pinetsBrowserUrl = pathToFileURL(
  path.resolve(repoRoot, 'node_modules/pinets/dist/pinets.min.browser.es.js')
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { shortCircuit: true, url: pinetsBrowserUrl };
    }
    return nextResolve(specifier, context);
  },
});

const BLOCKED_GLOBALS = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'EventSource',
  'importScripts',
  'Worker',
  'SharedWorker',
  'indexedDB',
  'caches',
  'BroadcastChannel',
  'WebTransport',
  'RTCPeerConnection',
];

// Simulate a browser DedicatedWorkerGlobalScope / WorkerGlobalScope prototype chain
// with network/worker/messaging globals present before study-worker.js initializes.
const originalGlobalProto = Object.getPrototypeOf(globalThis);
class WorkerGlobalScope {}
Object.setPrototypeOf(WorkerGlobalScope.prototype, originalGlobalProto);

for (const name of BLOCKED_GLOBALS) {
  const dummy = function blockedStub() {};
  Object.defineProperty(WorkerGlobalScope.prototype, name, {
    value: dummy,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, name, {
    value: dummy,
    writable: true,
    configurable: true,
  });
}

Object.defineProperty(WorkerGlobalScope.prototype, 'postMessage', {
  value: function protoPostMessage() {},
  writable: true,
  configurable: true,
});
Object.defineProperty(WorkerGlobalScope.prototype, 'onmessage', {
  value: null,
  writable: true,
  configurable: true,
});

Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype);
globalThis.WorkerGlobalScope = WorkerGlobalScope;

const navProto = Object.getPrototypeOf(globalThis.navigator);
Object.defineProperty(navProto, 'sendBeacon', {
  value: () => true,
  writable: true,
  configurable: true,
});

const postedMessages = [];
globalThis.self = globalThis;
Object.defineProperty(globalThis.self, 'postMessage', {
  value: (message) => {
    postedMessages.push(message);
  },
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function dispatchWorkerMessage(data) {
  const startIndex = postedMessages.length;
  await self.onmessage({ data });
  assert.equal(
    postedMessages.length,
    startIndex + 1,
    'worker should post exactly one reply per message'
  );
  return postedMessages[startIndex];
}

const baseStart = Date.UTC(2026, 9, 12) / 1000;
const sampleBars = Array.from({ length: 30 }, (_, i) => {
  const base = 100 + Math.sin(i / 3) * 10 + i * 0.2;
  return {
    time: baseStart + i * 60,
    open: base,
    high: base + 2,
    low: base - 2,
    close: base + (i % 2 === 0 ? 1 : -0.5),
    volume: 100 + i,
  };
});

test('global lockdown blocks network/worker APIs, navigator.sendBeacon, WorkerGlobalScope.prototype tampering, and postMessage/onmessage mutation', async () => {
  const requiredBlocked = [
    'fetch',
    'XMLHttpRequest',
    'WebSocket',
    'WebSocketStream',
    'EventSource',
    'importScripts',
  ];

  for (const name of requiredBlocked) {
    assert.equal(globalThis[name], undefined, `${name} should be undefined on globalThis`);
    assert.equal(
      WorkerGlobalScope.prototype[name],
      undefined,
      `${name} should be undefined on WorkerGlobalScope.prototype`
    );

    const rootDesc = Object.getOwnPropertyDescriptor(globalThis, name);
    assert.ok(rootDesc, `${name} descriptor should exist on globalThis`);
    assert.equal(rootDesc.value, undefined);
    assert.equal(rootDesc.writable, false, `${name} on globalThis must not be writable`);
    assert.equal(rootDesc.configurable, false, `${name} on globalThis must not be configurable`);

    const protoDesc = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, name);
    assert.ok(protoDesc, `${name} descriptor should exist on WorkerGlobalScope.prototype`);
    assert.equal(protoDesc.value, undefined);
    assert.equal(protoDesc.writable, false, `${name} on WorkerGlobalScope.prototype must not be writable`);
    assert.equal(protoDesc.configurable, false, `${name} on WorkerGlobalScope.prototype must not be configurable`);

    assert.throws(() => {
      globalThis[name] = () => 'hijacked';
    }, TypeError);
    assert.throws(() => {
      Object.defineProperty(globalThis, name, { value: () => 'hijacked' });
    }, TypeError);
    assert.throws(() => {
      delete globalThis[name];
    }, TypeError);

    assert.throws(() => {
      WorkerGlobalScope.prototype[name] = () => 'hijacked';
    }, TypeError);
    assert.throws(() => {
      Object.defineProperty(WorkerGlobalScope.prototype, name, { value: () => 'hijacked' });
    }, TypeError);
  }

  assert.equal(navigator.sendBeacon, undefined);
  const sendBeaconDesc = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon');
  assert.ok(sendBeaconDesc);
  assert.equal(sendBeaconDesc.value, undefined);
  assert.equal(sendBeaconDesc.writable, false);
  assert.equal(sendBeaconDesc.configurable, false);

  const protoSendBeaconDesc = Object.getOwnPropertyDescriptor(navProto, 'sendBeacon');
  assert.ok(protoSendBeaconDesc);
  assert.equal(protoSendBeaconDesc.value, undefined);
  assert.equal(protoSendBeaconDesc.writable, false);
  assert.equal(protoSendBeaconDesc.configurable, false);

  assert.throws(() => {
    navigator.sendBeacon = () => true;
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(navProto, 'sendBeacon', { value: () => true });
  }, TypeError);

  const postMsgDesc = Object.getOwnPropertyDescriptor(self, 'postMessage');
  assert.ok(postMsgDesc);
  assert.equal(postMsgDesc.value, undefined);
  assert.equal(postMsgDesc.writable, false);
  assert.equal(postMsgDesc.configurable, false);

  const protoPostMsgDesc = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'postMessage');
  assert.ok(protoPostMsgDesc);
  assert.equal(protoPostMsgDesc.value, undefined);
  assert.equal(protoPostMsgDesc.writable, false);
  assert.equal(protoPostMsgDesc.configurable, false);

  const onMsgDesc = Object.getOwnPropertyDescriptor(self, 'onmessage');
  assert.ok(onMsgDesc);
  assert.equal(typeof onMsgDesc.value, 'function');
  assert.equal(onMsgDesc.writable, false);
  assert.equal(onMsgDesc.configurable, false);

  const protoOnMsgDesc = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'onmessage');
  assert.ok(protoOnMsgDesc);
  assert.equal(protoOnMsgDesc.value, undefined);
  assert.equal(protoOnMsgDesc.writable, false);
  assert.equal(protoOnMsgDesc.configurable, false);

  assert.throws(() => {
    self.postMessage = () => {};
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(self, 'postMessage', { value: () => {} });
  }, TypeError);
  assert.throws(() => {
    self.onmessage = () => {};
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(self, 'onmessage', { value: () => {} });
  }, TypeError);
  assert.throws(() => {
    WorkerGlobalScope.prototype.postMessage = () => {};
  }, TypeError);
  assert.throws(() => {
    WorkerGlobalScope.prototype.onmessage = () => {};
  }, TypeError);

  // Untrusted JS study code cannot access blocked APIs or restore them via WorkerGlobalScope.prototype.
  const jsAttempt = await dispatchWorkerMessage({
    language: 'js',
    bars: sampleBars.slice(0, 3),
    code: `
      const checks = [
        typeof fetch,
        typeof XMLHttpRequest,
        typeof WebSocket,
        typeof WebSocketStream,
        typeof EventSource,
        typeof importScripts,
        typeof navigator?.sendBeacon,
        typeof self.postMessage,
      ];
      if (checks.some((t) => t !== 'undefined')) {
        throw new Error('blocked global leaked: ' + checks.join(','));
      }
      try {
        WorkerGlobalScope.prototype.fetch = () => 'leak';
        throw new Error('WorkerGlobalScope.prototype.fetch was writable');
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
      }
      try {
        delete globalThis.fetch;
        throw new Error('globalThis.fetch was configurable');
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
      }
      return bars.map((b) => b.close);
    `,
  });
  assert.equal(jsAttempt.error, undefined);
  assert.equal(jsAttempt.plots.length, 1);
  assert.equal(jsAttempt.plots[0].points.length, 3);
});

test("language: 'pine' executes //@version=5 and //@version=6 via /vendor/pinets.mjs and rejects v4, missing version, or non-string code", async () => {
  const v5Reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1m',
    market: 'spot',
    bars: sampleBars,
    code: `//@version=5
indicator("EMA5")
plot(ta.ema(close, 5), title="ema5")`,
  });
  assert.equal(v5Reply.error, undefined);
  assert.ok(Array.isArray(v5Reply.plots) && v5Reply.plots.length > 0);
  assert.ok(v5Reply.plots.some((p) => p.points.some((pt) => Number.isFinite(pt.value))));

  const v6Reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1m',
    market: 'spot',
    bars: sampleBars,
    code: `//@version=6
indicator("SMA5")
plot(ta.sma(close, 5), title="sma5")`,
  });
  assert.equal(v6Reply.error, undefined);
  assert.ok(Array.isArray(v6Reply.plots) && v6Reply.plots.length > 0);
  assert.ok(v6Reply.plots.some((p) => p.points.some((pt) => Number.isFinite(pt.value))));

  for (const invalidCode of [
    `//@version=4
study("Legacy")
plot(close)`,
    `indicator("NoVersion")
plot(close)`,
    null,
    12345,
    undefined,
  ]) {
    const reply = await dispatchWorkerMessage({
      language: 'pine',
      symbol: 'BTCUSDT',
      interval: '1m',
      market: 'spot',
      bars: sampleBars,
      code: invalidCode,
    });
    assert.match(
      reply.error ?? '',
      /\/\/@version=5 이상의 Pine Script 코드를 입력하세요\./
    );
    assert.equal(reply.plots, undefined);
  }
});

test("language: 'strategy' executes strategyExample cleanly and rejects //@version=4 or plain JS without Pine version header", async () => {
  const baseStrategyPayload = {
    language: 'strategy',
    symbol: '005930',
    interval: 'D',
    market: 'kr',
    now: baseStart + 35 * 86400,
    metadata: {
      type: 'stock',
      timezone: 'Asia/Seoul',
      currency: 'KRW',
      mintick: 100,
      mincontract: 1,
    },
    bars: sampleBars.map((bar, i) => ({
      ...bar,
      time: baseStart + i * 86400,
    })),
  };

  // strategyExample uses initial_capital=10000000 in Pine (default account_currency is USD unless currency is set);
  // verify cleanly with matching currency metadata so runBacktest completes end-to-end.
  const okReply = await dispatchWorkerMessage({
    ...baseStrategyPayload,
    metadata: {
      ...baseStrategyPayload.metadata,
      currency: 'USD',
    },
    code: strategyExample,
  });
  assert.equal(okReply.error, undefined);
  assert.ok(okReply.backtest, 'expected backtest object');
  assert.equal(okReply.backtest.title, '이동평균 교차');
  assert.equal(okReply.backtest.capital, 10000000);
  assert.equal(okReply.backtest.bars, sampleBars.length);
  assert.ok(Array.isArray(okReply.backtest.trades));

  const v4Reply = await dispatchWorkerMessage({
    ...baseStrategyPayload,
    code: `//@version=4
strategy("OldStrategy")
if bar_index == 0
    strategy.entry("L", strategy.long)`,
  });
  assert.match(
    v4Reply.error ?? '',
    /\/\/@version=5 이상의 Pine 전략 코드를 입력하세요\./
  );
  assert.equal(v4Reply.backtest, undefined);

  const plainJsReply = await dispatchWorkerMessage({
    ...baseStrategyPayload,
    code: `return bars.map((b) => b.close);`,
  });
  assert.match(
    plainJsReply.error ?? '',
    /\/\/@version=5 이상의 Pine 전략 코드를 입력하세요\./
  );
  assert.equal(plainJsReply.backtest, undefined);
});
