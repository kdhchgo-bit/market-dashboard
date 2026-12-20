import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [],
    us: [],
    crypto: [
      { rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'crypto', instrument: 'BTCUSDT' },
      { rank: 2, symbol: 'ETHUSDT', name: 'Ethereum', exchange: 'crypto', instrument: 'ETHUSDT' },
    ],
  }));
  return file;
}

function createMockWebSocketClass() {
  return class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
    }
    send() {}
    close() {
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  };
}

async function ensureNotAtMinuteBoundary(minRemainingMs = 400) {
  const remaining = 60_000 - (Date.now() % 60_000);
  if (remaining < minRemainingMs) {
    await sleep(remaining + 30);
  }
}

test('1) 백필 진행 중 bars.get 4건 동시 호출 시 p95 < 2초 및 백필 레이트리밋 900/min 예약', async t => {
  await ensureNotAtMinuteBoundary(500);
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-prio-'));
  const ranksFile = makeTempRanks(dir);
  const aggTradeCalls = [];
  const klineCalls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('data.binance.vision')) {
      return new Response('not found', { status: 404 });
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      aggTradeCalls.push(u);
      const parsed = new URL(u);
      const startTime = Number(parsed.searchParams.get('startTime'));
      await sleep(40);
      // 910 > 900 (heavy mode backfill reservation limit), so 2nd chunk must wait while bars.get stays unblocked
      return Response.json(
        [{ a: aggTradeCalls.length, p: '100', q: '1', T: startTime + 1000, m: false }],
        { headers: { 'x-mbx-used-weight-1m': '910' } },
      );
    }
    if (u.includes('/fapi/v1/klines')) {
      klineCalls.push(u);
      await sleep(20);
      const parsed = new URL(u);
      const endTime = Number(parsed.searchParams.get('endTime')) || Date.now();
      const barTime = endTime - 60_000;
      return Response.json([
        [barTime, '100', '105', '99', '104', '10', barTime + 59999],
      ]);
    }
    if (u.includes('/fapi/v1/exchangeInfo')) {
      return Response.json({
        symbols: [
          { symbol: 'BTCUSDT', pricePrecision: 2, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }] },
          { symbol: 'ETHUSDT', pricePrecision: 2, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }] },
        ],
      });
    }
    if (u.includes('/depth')) {
      return Response.json({ bids: [['100', '1']], asks: [['101', '1']] });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    restWeightLimitPerMin: 1200,
    WebSocket: createMockWebSocketClass(),
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 25 * 60_000; // >10m -> 2+ chunks

  const backfillPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });
  backfillPromise.catch(() => {});

  // Let 1st backfill chunk fire and hit 910/900 reservation limit
  await sleep(100);
  assert.equal(aggTradeCalls.length, 1, 'restWeightLimitPerMin=1200 must cap backfill at 900/min');

  const baseSec = Math.floor(fromMs / 1000);
  const requests = [
    { symbol: 'BTCUSDT', interval: '1m', from: baseSec, to: baseSec + 300 },
    { symbol: 'ETHUSDT', interval: '1m', from: baseSec, to: baseSec + 300 },
    { symbol: 'BTCUSDT', interval: '5m', from: baseSec, to: baseSec + 1500 },
    { symbol: 'ETHUSDT', interval: '5m', from: baseSec, to: baseSec + 1500 },
  ];

  const durations = await Promise.all(
    requests.map(async req => {
      const startedAt = performance.now();
      const res = await engine.call('bars.get', { market: 'crypto', ...req });
      assert.ok(Array.isArray(res.bars) && res.bars.length >= 1, 'bars.get must return bars');
      return performance.now() - startedAt;
    }),
  );

  durations.sort((a, b) => a - b);
  const p95 = durations[Math.ceil(0.95 * durations.length) - 1];
  assert.ok(p95 < 2000, `bars.get p95 (${p95.toFixed(1)}ms) must be < 2000ms while backfill is running`);
  assert.equal(klineCalls.length, 4, 'all 4 concurrent bars.get calls must complete');

  await engine.close();
  await assert.rejects(backfillPromise, err => err?.name === 'AbortError' || err?.code === 'ABORTED');
});

test('2) 첫 대화형 요청 전에는 선채움이 시작되지 않고 완료 후 1500ms 뒤에 시작됨', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-prefill-delay-'));
  const ranksFile = makeTempRanks(dir);
  const prefillFetchCalls = [];
  const depthCalls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      depthCalls.push(u);
      return Response.json({ bids: [['100', '1']], asks: [['101', '1']] });
    }
    if (u.includes('data.binance.vision') || u.includes('/fapi/v1/aggTrades')) {
      prefillFetchCalls.push(u);
      return u.includes('data.binance.vision')
        ? new Response('not found', { status: 404 })
        : Response.json([]);
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: true,
    WebSocket: createMockWebSocketClass(),
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Wait past old 500ms delay without any interactive request -> prefill must NOT start
  await sleep(750);
  assert.equal(prefillFetchCalls.length, 0, 'prefill must not start before first interactive request');

  // Complete first interactive request (depth.snapshot)
  const snap = await engine.call('depth.snapshot', { market: 'crypto', symbol: 'BTCUSDT' });
  assert.ok(depthCalls.length >= 1);
  assert.equal(snap.bids.length, 1);

  // Immediately / before 1500ms -> still not started
  await sleep(300);
  assert.equal(prefillFetchCalls.length, 0, 'prefill must wait 1500ms after interactive request');

  // Wait past 1500ms -> prefill starts
  await sleep(1400);
  assert.ok(prefillFetchCalls.length >= 1, 'prefill must start after first interactive request + 1500ms');
});

test('3) retainTicks: false 및 비동기 증분 병합으로 footprint.backfill 완료 후 누락 없이 bars 반환', async t => {
  await ensureNotAtMinuteBoundary(500);
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-async-merge-'));
  const ranksFile = makeTempRanks(dir);
  let tradeSeq = 0;

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('data.binance.vision')) {
      return new Response('not found', { status: 404 });
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      const parsed = new URL(u);
      const startTime = Number(parsed.searchParams.get('startTime'));
      tradeSeq += 1;
      return Response.json([
        { a: tradeSeq * 10 + 1, p: '100', q: '1.5', T: startTime + 1000, m: false },
        { a: tradeSeq * 10 + 2, p: '100.5', q: '2.0', T: startTime + 2000, m: true },
      ]);
    }
    if (u.includes('/depth')) {
      return Response.json({ bids: [['100', '1']], asks: [['101', '1']] });
    }
    if (u.includes('/fapi/v1/klines')) {
      return Response.json([]);
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    WebSocket: createMockWebSocketClass(),
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe(
    'footprint',
    { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
    ev => events.push(ev),
  );
  t.after(() => sub.close());

  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 15 * 60_000; // 2 chunks

  const result = await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  assert.equal(result.state, 'completed');
  assert.ok(result.fetchedTicks >= 4, 'must fetch all chunk ticks');
  assert.ok(Array.isArray(result.bars) && result.bars.length >= 2, 'trailing buffered ticks must be flushed via mergeBackfillTicksAsync');
  assert.ok(events.some(e => e.type === 'footprint' && Array.isArray(e.bars) && e.bars.length >= 2), 'subscriber must receive merged footprint bars');
});
