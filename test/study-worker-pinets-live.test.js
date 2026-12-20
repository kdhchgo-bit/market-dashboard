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

// Redirect browser-only '/vendor/pinets.mjs' dynamic imports inside study-worker.js to the real browser PineTS bundle.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { shortCircuit: true, url: pinetsBrowserUrl };
    }
    return nextResolve(specifier, context);
  },
});

const WORKER_APIS = [
  'fetch',
  'WebSocket',
  'EventSource',
  'XMLHttpRequest',
  'importScripts',
];

const originalProto = Object.getPrototypeOf(globalThis);
class WorkerGlobalScope {}
Object.setPrototypeOf(WorkerGlobalScope.prototype, originalProto);

for (const name of WORKER_APIS) {
  const stub = function stubApi() {};
  Object.defineProperty(WorkerGlobalScope.prototype, name, {
    value: stub,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, name, {
    value: stub,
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

const postedReplies = [];
globalThis.self = globalThis;
Object.defineProperty(globalThis.self, 'postMessage', {
  value: (message) => {
    postedReplies.push(message);
  },
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function dispatchWorkerMessage(data) {
  const index = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, index + 1, 'expected exactly one reply per worker message');
  return postedReplies[index];
}

const baseStart = Date.UTC(2026, 9, 1) / 1000;

function makeBars(count, priceFn, stepSeconds = 60) {
  return Array.from({ length: count }, (_, i) => {
    const close = priceFn(i);
    const open = i === 0 ? close - 0.5 : priceFn(i - 1);
    const high = Math.max(open, close) + 2;
    const low = Math.min(open, close) - 2;
    return {
      time: baseStart + i * stepSeconds,
      open,
      high,
      low,
      close,
      volume: 1000 + i * 10,
    };
  });
}

// Flat baseline, sharp rally (EMA5 > EMA20 crossover), then sharp decline (EMA5 < EMA20 crossunder + drawdown).
const cyclePrices = (i) => {
  if (i < 22) return 100 - (i % 2) * 0.5;
  if (i < 38) return 100 + (i - 21) * 4;
  return 164 - (i - 37) * 5;
};

const indicatorBars = makeBars(45, cyclePrices, 60);
const strategyBars = makeBars(60, cyclePrices, 86400);

test("1. language: 'js' executes study code and returns series matching bars", async () => {
  const reply = await dispatchWorkerMessage({
    language: 'js',
    bars: indicatorBars,
    code: 'return bars.map((bar) => (bar.high + bar.low) / 2);',
  });

  assert.equal(reply.error, undefined);
  assert.ok(Array.isArray(reply.plots));
  assert.equal(reply.plots.length, 1);
  assert.equal(reply.plots[0].name, 'JavaScript');
  assert.equal(reply.plots[0].points.length, indicatorBars.length);

  reply.plots[0].points.forEach((pt, idx) => {
    assert.equal(pt.time, indicatorBars[idx].time);
    assert.equal(pt.value, (indicatorBars[idx].high + indicatorBars[idx].low) / 2);
  });

  const mismatchReply = await dispatchWorkerMessage({
    language: 'js',
    bars: indicatorBars,
    code: 'return [1, 2, 3];',
  });
  assert.match(mismatchReply.error ?? '', /캔들 수와 같은 길이/);
  assert.equal(mismatchReply.plots, undefined);
});

test("2. language: 'pine' runs //@version=6 and //@version=5 via real PineTS and rejects v4, missing version, and plain JS", async () => {
  const v6Reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1m',
    market: 'spot',
    bars: indicatorBars,
    code: `//@version=6
indicator("LiveSMA5")
plot(ta.sma(close, 5), title="sma5")`,
  });

  assert.equal(v6Reply.error, undefined);
  assert.ok(Array.isArray(v6Reply.plots) && v6Reply.plots.length >= 1);
  const v6Plot = v6Reply.plots[0];
  assert.equal(v6Plot.points.length, indicatorBars.length);
  const finiteV6Points = v6Plot.points.filter((pt) => Number.isFinite(pt.value));
  assert.ok(finiteV6Points.length >= indicatorBars.length - 4);
  const expectedLastSma5 =
    indicatorBars.slice(-5).reduce((sum, b) => sum + b.close, 0) / 5;
  assert.ok(Math.abs(v6Plot.points.at(-1).value - expectedLastSma5) < 1e-6);

  const v5Reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1m',
    market: 'spot',
    bars: indicatorBars,
    code: `//@version=5
indicator("LiveEMA5")
plot(ta.ema(close, 5), title="ema5")`,
  });

  assert.equal(v5Reply.error, undefined);
  assert.ok(Array.isArray(v5Reply.plots) && v5Reply.plots.length >= 1);
  const finiteV5Points = v5Reply.plots[0].points.filter((pt) => Number.isFinite(pt.value));
  assert.ok(finiteV5Points.length >= indicatorBars.length - 4);

  const rejectedInputs = [
    {
      label: 'Pine v4',
      code: `//@version=4
study("LegacyV4")
plot(close)`,
    },
    {
      label: 'Missing version header',
      code: `indicator("MissingVersion")
plot(close)`,
    },
    {
      label: 'Plain JS return statement (Bug #10 regression)',
      code: `return bars.map((b) => b.close);`,
    },
    {
      label: 'Plain JS expression without //@version=5+ (Bug #10 regression)',
      code: `const out = bars.map((b) => (b.high + b.low) / 2); out;`,
    },
  ];

  for (const { label, code } of rejectedInputs) {
    const reply = await dispatchWorkerMessage({
      language: 'pine',
      symbol: 'BTCUSDT',
      interval: '1m',
      market: 'spot',
      bars: indicatorBars,
      code,
    });
    assert.match(
      reply.error ?? '',
      /\/\/@version=5 이상의 Pine Script 코드를 입력하세요\./,
      `expected version error for ${label}`
    );
    assert.equal(reply.plots, undefined, `expected no plots for ${label}`);
  }
});

test("3. language: 'strategy' runs strategyExample via real PineTS and outputs trades, realized, and drawdown", async () => {
  const payload = {
    language: 'strategy',
    symbol: '005930',
    interval: 'D',
    market: 'kr',
    now: baseStart + (strategyBars.length + 5) * 86400,
    metadata: {
      type: 'stock',
      timezone: 'Asia/Seoul',
      currency: 'USD',
      mintick: 100,
      mincontract: 1,
    },
    bars: strategyBars,
    code: strategyExample,
  };

  const reply = await dispatchWorkerMessage(payload);
  assert.equal(reply.error, undefined);
  assert.ok(reply.backtest, 'expected backtest summary');

  const { backtest } = reply;
  assert.equal(backtest.title, '이동평균 교차');
  assert.equal(backtest.capital, 10000000);
  assert.equal(backtest.bars, strategyBars.length);
  assert.ok(Array.isArray(backtest.trades) && backtest.trades.length >= 1, 'expected at least one closed trade');

  for (const trade of backtest.trades) {
    assert.ok(Number.isFinite(trade.entry) && Number.isFinite(trade.exit));
    assert.ok(trade.exit > trade.entry);
    assert.ok(Number.isFinite(trade.size) && trade.size > 0);
    assert.ok(Number.isFinite(trade.entryPrice) && trade.entryPrice > 0);
    assert.ok(Number.isFinite(trade.exitPrice) && trade.exitPrice > 0);
    assert.ok(Number.isFinite(trade.profit));
  }

  assert.ok(Number.isFinite(backtest.realized) && backtest.realized !== 0, 'expected non-zero realized P&L');
  assert.ok(Number.isFinite(backtest.drawdown) && backtest.drawdown > 0, 'expected positive max drawdown');
  assert.ok(
    Number.isFinite(backtest.drawdownPercent) && backtest.drawdownPercent > 0,
    'expected positive max drawdown percent'
  );

  // Also confirm plain JS without //@version=5+ is rejected in strategy mode.
  const plainJsStrategy = await dispatchWorkerMessage({
    ...payload,
    code: 'return bars.map((b) => b.close);',
  });
  assert.match(
    plainJsStrategy.error ?? '',
    /\/\/@version=5 이상의 Pine 전략 코드를 입력하세요\./
  );
  assert.equal(plainJsStrategy.backtest, undefined);
});

test('4. blocked network/worker globals, postMessage, and onmessage remain non-configurable locked after execution', async () => {
  // Verify user JS cannot see or restore any locked API during execution.
  const probeReply = await dispatchWorkerMessage({
    language: 'js',
    bars: indicatorBars.slice(0, 4),
    code: `
      const names = ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'importScripts'];
      for (const name of names) {
        if (typeof globalThis[name] !== 'undefined') {
          throw new Error(name + ' leaked inside study execution');
        }
      }
      if (typeof self.postMessage !== 'undefined') {
        throw new Error('self.postMessage leaked inside study execution');
      }
      return bars.map((b) => b.close);
    `,
  });
  assert.equal(probeReply.error, undefined);
  assert.equal(probeReply.plots[0].points.length, 4);

  const undefinedLockedNames = [...WORKER_APIS, 'postMessage'];
  for (const name of undefinedLockedNames) {
    assert.equal(globalThis[name], undefined, `${name} must remain undefined on globalThis`);
    assert.equal(self[name], undefined, `${name} must remain undefined on self`);

    const rootDesc = Object.getOwnPropertyDescriptor(globalThis, name);
    assert.ok(rootDesc, `${name} own descriptor must exist on globalThis`);
    assert.equal(rootDesc.value, undefined);
    assert.equal(rootDesc.writable, false, `${name} must not be writable`);
    assert.equal(rootDesc.configurable, false, `${name} must not be configurable`);

    const protoDesc = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, name);
    assert.ok(protoDesc, `${name} descriptor must exist on WorkerGlobalScope.prototype`);
    assert.equal(protoDesc.value, undefined);
    assert.equal(protoDesc.writable, false);
    assert.equal(protoDesc.configurable, false);

    assert.throws(() => {
      globalThis[name] = () => {};
    }, TypeError);
    assert.throws(() => {
      Object.defineProperty(globalThis, name, { value: () => {} });
    }, TypeError);
    assert.throws(() => {
      delete globalThis[name];
    }, TypeError);
  }

  const onMsgDesc = Object.getOwnPropertyDescriptor(self, 'onmessage');
  assert.ok(onMsgDesc, 'self.onmessage descriptor must exist');
  assert.equal(typeof onMsgDesc.value, 'function');
  assert.equal(onMsgDesc.writable, false, 'self.onmessage must not be writable');
  assert.equal(onMsgDesc.configurable, false, 'self.onmessage must not be configurable');

  const protoOnMsgDesc = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'onmessage');
  assert.ok(protoOnMsgDesc, 'WorkerGlobalScope.prototype.onmessage descriptor must exist');
  assert.equal(protoOnMsgDesc.value, undefined);
  assert.equal(protoOnMsgDesc.writable, false);
  assert.equal(protoOnMsgDesc.configurable, false);

  assert.throws(() => {
    self.onmessage = () => {};
  }, TypeError);
  assert.throws(() => {
    Object.defineProperty(self, 'onmessage', { value: () => {} });
  }, TypeError);
  assert.throws(() => {
    delete self.onmessage;
  }, TypeError);
});
