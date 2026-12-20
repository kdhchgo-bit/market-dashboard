import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMarketEngine } from '../market-service.mjs';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';

function makeTempDir(prefix = 'heavy-interactive-priority-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeJsonResponse(data, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() {
      return data;
    },
  };
}

class MockWebSocket extends EventTarget {
  static CLOSING = 2;

  constructor() {
    super();
    this.readyState = 1;
    this.binaryType = 'arraybuffer';
    queueMicrotask(() => {
      if (this.readyState === 1) {
        this.dispatchEvent(new Event('open'));
      }
    });
  }

  send() {}

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

function computeP95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('1. enableWatchlistPrefill does NOT start prefill before first interactive bars.get completes', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const originalFetch = globalThis.fetch;
  let prefillBackfillCalls = 0;
  let releaseBarsFetch;
  const barsFetchStarted = new Promise(resolve => {
    t._onBarsStarted = resolve;
  });
  const barsFetchGate = new Promise(resolve => {
    releaseBarsFetch = resolve;
  });

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('data.binance.vision') || u.includes('/fapi/v1/aggTrades')) {
      prefillBackfillCalls += 1;
      if (u.includes('data.binance.vision')) {
        return makeJsonResponse({}, { status: 404 });
      }
      return makeJsonResponse([]);
    }
    if (u.includes('/fapi/v1/exchangeInfo')) {
      return makeJsonResponse({
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            contractType: 'PERPETUAL',
            quoteAsset: 'USDT',
            baseAsset: 'BTC',
            filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }],
          },
        ],
      });
    }
    if (u.includes('/fapi/v1/klines')) {
      t._onBarsStarted();
      await barsFetchGate;
      const nowSec = Math.floor(Date.now() / 1000);
      const barTimeMs = (nowSec - 120) * 1000;
      return makeJsonResponse([
        [barTimeMs, '95000', '95100', '94900', '95050', '12.5', barTimeMs + 59999],
      ]);
    }
    throw new Error(`Unexpected fetch URL in test 1: ${u}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    enableWatchlistPrefill: true,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
  });

  // Before any interactive request, prefill must stay idle.
  await sleep(200);
  assert.equal(prefillBackfillCalls, 0, 'prefill must not start before first bars.get');

  const nowSec = Math.floor(Date.now() / 1000);
  const barsPromise = engine.call('bars.get', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: nowSec - 300,
    to: nowSec - 60,
  });

  await barsFetchStarted;
  await sleep(150);
  assert.equal(prefillBackfillCalls, 0, 'prefill must not start while first bars.get is in flight');

  releaseBarsFetch();
  const barsRes = await barsPromise;
  assert.ok(Array.isArray(barsRes.bars) && barsRes.bars.length > 0, 'bars.get should return bars');

  // After first interactive bars.get completes, prefill is scheduled (~1500ms delay).
  const deadline = Date.now() + 3500;
  while (prefillBackfillCalls === 0 && Date.now() < deadline) {
    await sleep(50);
  }
  assert.ok(prefillBackfillCalls > 0, 'prefill should start after first interactive bars.get completes');
});

test('2. 4 concurrent bars.get calls complete with p95 <= 2000ms while footprint.backfill streams thousands of ticks', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const originalFetch = globalThis.fetch;
  const now = new Date();
  const todayMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = todayMidnightMs + 60_000;
  const toMs = fromMs + 30 * 60_000; // 30 minutes within today UTC -> REST aggTrades path

  let interactiveInFlight = 0;
  let aggTradesCalls = 0;
  let aggTradesStartedDuringInteractive = 0;
  let firstAggTradesDone = false;
  let nextTradeId = 1;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/fapi/v1/exchangeInfo')) {
      return makeJsonResponse({
        symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'].map(symbol => ({
          symbol,
          status: 'TRADING',
          contractType: 'PERPETUAL',
          quoteAsset: 'USDT',
          baseAsset: symbol.replace('USDT', ''),
          filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }],
        })),
      });
    }
    if (u.includes('/fapi/v1/klines')) {
      interactiveInFlight += 1;
      try {
        await sleep(30);
        const barTimeMs = fromMs;
        return makeJsonResponse([
          [barTimeMs, '95000', '95100', '94900', '95050', '25', barTimeMs + 59999],
        ]);
      } finally {
        interactiveInFlight -= 1;
      }
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      if (interactiveInFlight > 0) {
        aggTradesStartedDuringInteractive += 1;
      }
      aggTradesCalls += 1;
      const parsed = new URL(u);
      const hasFromId = parsed.searchParams.has('fromId');
      const startTime = Number(parsed.searchParams.get('startTime') ?? fromMs);
      const endTime = Number(parsed.searchParams.get('endTime') ?? toMs);

      await sleep(15);

      if (!hasFromId) {
        // First page of a 10-minute window: return 1000 ticks so pagination continues via fromId.
        const span = Math.max(1, Math.floor((endTime - startTime) / 2));
        const rows = [];
        for (let i = 0; i < 1000; i++) {
          const ts = startTime + Math.floor((i * span) / 1000);
          rows.push({
            a: nextTradeId++,
            p: (95000 + (i % 10) * 0.5).toFixed(2),
            q: '0.1',
            T: ts,
            m: i % 2 === 0,
          });
        }
        firstAggTradesDone = true;
        return makeJsonResponse(rows);
      }

      // Second page of the window: return 800 ticks (< 1000) to finish this window.
      const rows = [];
      const baseTs = fromMs + (aggTradesCalls % 3) * 600_000 + 300_000;
      for (let i = 0; i < 800; i++) {
        rows.push({
          a: nextTradeId++,
          p: (95000 + (i % 10) * 0.5).toFixed(2),
          q: '0.1',
          T: Math.min(toMs, baseTs + i * 200),
          m: i % 2 === 1,
        });
      }
      return makeJsonResponse(rows);
    }
    throw new Error(`Unexpected fetch URL in test 2: ${u}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    enableWatchlistPrefill: false,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
  });

  let footprintEvents = 0;
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, (ev) => {
    if (ev.type === 'footprint') {
      footprintEvents += 1;
    }
  });
  t.after(() => {
    try { sub.close(); } catch {}
  });

  const backfillPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  // Wait until backfill is actively streaming ticks.
  const startWaitDeadline = Date.now() + 2000;
  while (!firstAggTradesDone && Date.now() < startWaitDeadline) {
    await sleep(10);
  }
  assert.ok(firstAggTradesDone, 'backfill should be actively streaming ticks');

  // Verify event loop yields during backfill / mergeHistoricalTicksAsync.
  let yieldProbeRan = false;
  setImmediate(() => {
    yieldProbeRan = true;
  });

  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'];
  const fromSec = Math.floor(fromMs / 1000);
  const toSec = Math.floor(toMs / 1000);
  const latencies = await Promise.all(
    symbols.map(async symbol => {
      const t0 = performance.now();
      const res = await engine.call('bars.get', {
        market: 'crypto',
        symbol,
        interval: '1m',
        from: fromSec,
        to: toSec,
      });
      const elapsed = performance.now() - t0;
      assert.ok(Array.isArray(res.bars) && res.bars.length > 0, `${symbol} bars.get should return bars`);
      return elapsed;
    })
  );

  const p95 = computeP95(latencies);
  assert.ok(p95 <= 2000, `expected 4 concurrent bars.get p95 <= 2000ms, got ${p95.toFixed(1)}ms`);
  assert.equal(
    aggTradesStartedDuringInteractive,
    0,
    'interactiveInFlight should pause backfill REST pages while bars.get is active'
  );

  const bfResult = await backfillPromise;
  assert.equal(bfResult.state, 'completed');
  assert.ok(bfResult.fetchedTicks >= 5000, `expected thousands of ticks, got ${bfResult.fetchedTicks}`);
  assert.ok(Array.isArray(bfResult.bars) && bfResult.bars.length > 0, 'backfill should produce footprint bars');
  assert.ok(footprintEvents > 0, 'footprint hub should receive streamed footprint updates');
  assert.equal(yieldProbeRan, true, 'event loop should yield during streaming backfill & mergeHistoricalTicksAsync');
});

test('3. createFootprintProcessor mergeHistoricalTicksAsync over 25,000 ticks caps getTicks() <= 10,000 and builds valid bars', async () => {
  const baseSec = 1_700_000_040; // aligned to 60s
  const totalTicks = 25_000;
  const ticks = new Array(totalTicks);
  for (let i = 0; i < totalTicks; i++) {
    const barIdx = Math.floor(i / 1000); // 25 bars * 1000 ticks
    ticks[i] = {
      time: baseSec + barIdx * 60 + (i % 60),
      price: 95000 + (i % 5) * 0.5,
      qty: 0.25,
      side: i % 2 === 0 ? 'ask' : 'bid',
      id: i + 1,
    };
  }

  // Case A: maxTicks = 10_000
  const processorCapped = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 10_000,
  });

  let eventLoopYielded = false;
  setImmediate(() => {
    eventLoopYielded = true;
  });

  const cappedBars = await processorCapped.mergeHistoricalTicksAsync(ticks, { chunkSize: 500 });
  assert.equal(eventLoopYielded, true, 'mergeHistoricalTicksAsync should yield to event loop');
  assert.ok(
    processorCapped.getTicks().length <= 10_000,
    `expected getTicks().length <= 10000, got ${processorCapped.getTicks().length}`
  );
  assert.equal(cappedBars.length, 25, 'expected 25 footprint bars');
  let cappedTotalTrades = 0;
  for (const bar of cappedBars) {
    assert.ok(Number.isFinite(bar.time), 'bar.time must be finite');
    assert.ok(Number.isFinite(bar.open) && Number.isFinite(bar.high) && Number.isFinite(bar.low) && Number.isFinite(bar.close));
    assert.ok(Array.isArray(bar.cells) && bar.cells.length > 0, 'bar.cells must be non-empty');
    assert.equal(bar.tradeCount, 1000);
    cappedTotalTrades += bar.tradeCount;
  }
  assert.equal(cappedTotalTrades, totalTicks);

  // Case B: maxTicks = 0 (without retaining raw ticks in memory)
  const processorZero = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    maxTicks: 0,
  });

  const zeroBars = await processorZero.mergeHistoricalTicksAsync(ticks, { chunkSize: 500 });
  assert.equal(processorZero.getTicks().length, 0, 'maxTicks: 0 should retain 0 raw ticks in memory');
  assert.equal(zeroBars.length, 25, 'expected 25 footprint bars even with maxTicks: 0');
  const zeroTotalTrades = zeroBars.reduce((acc, bar) => acc + (bar.tradeCount ?? 0), 0);
  assert.equal(zeroTotalTrades, totalTicks);
});
