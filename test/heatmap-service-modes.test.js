import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';
import { parseCliArgs, resolveServiceMode } from '../server/server.mjs';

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
      { rank: 3, symbol: 'SOLUSDT', name: 'Solana', exchange: 'crypto', instrument: 'SOLUSDT' },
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

async function ensureNotAtMinuteBoundary(minRemainingMs = 250) {
  const remaining = 60_000 - (Date.now() % 60_000);
  if (remaining < minRemainingMs) {
    await sleep(remaining + 30);
  }
}

test('--light: parseCliArgs + backfillMaxBars(40) clamping + restWeightLimitPerMin(250) + prefill/depthRecorder OFF', async t => {
  const cli = parseCliArgs(['--light']);
  assert.equal(cli.light, true);
  assert.equal(cli.noPrefill, false);
  assert.equal(cli.noDepthRecord, false);

  const mode = resolveServiceMode(cli);
  assert.deepEqual(mode, {
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    backfillMaxBars: 40,
    restWeightLimitPerMin: 250,
  });

  const dir = mkdtempSync(join(tmpdir(), 'market-desk-mode-light-'));
  const ranksFile = makeTempRanks(dir);
  const depthCalls = [];
  const aggTradeStartTimes = [];
  const visionCalls = [];

  let usedWeightHeader = '20';
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/klines')) {
      return Response.json([]);
    }
    if (u.includes('/depth')) {
      depthCalls.push(u);
      return Response.json({ bids: [['100', '1']], asks: [['101', '1']] });
    }
    if (u.includes('data.binance.vision')) {
      visionCalls.push(u);
      return new Response('not found', { status: 404 });
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      const parsed = new URL(u);
      const startTime = Number(parsed.searchParams.get('startTime'));
      aggTradeStartTimes.push(startTime);
      return Response.json(
        [{ a: aggTradeStartTimes.length, p: '100', q: '1', T: startTime + 1000, m: false }],
        { headers: { 'x-mbx-used-weight-1m': usedWeightHeader } },
      );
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
    WebSocket: createMockWebSocketClass(),
    ...mode,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Wait past PREFILL_DELAY_MS (500ms) to ensure neither depthRecorder nor prefillTimer runs.
  await sleep(600);
  assert.equal(depthCalls.length, 0, 'depthRecorder must be OFF in --light mode');
  assert.equal(visionCalls.length, 0, 'prefillTimer must be OFF in --light mode');
  assert.equal(aggTradeStartTimes.length, 0, 'prefillTimer must not call aggTrades in --light mode');

  // 1) Verify backfillMaxBars: 40 clamping (120m request -> clamped to 40m).
  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 5 * 60_000;
  const toMs = fromMs + 120 * 60_000; // 120 bars at 1m -> clamped to 40 bars (40 * 60_000)
  const expectedClampedFromMs = toMs - 40 * 60_000;

  await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  assert.ok(aggTradeStartTimes.length >= 1, 'clamped backfill should fetch at least 1 chunk');
  assert.equal(Math.min(...aggTradeStartTimes), expectedClampedFromMs, 'fromMs must be clamped to 40 bars before toMs');

  // 2) Verify restWeightLimitPerMin: 250 throttling on a fresh uncached symbol/range.
  await ensureNotAtMinuteBoundary(250);
  aggTradeStartTimes.length = 0;
  usedWeightHeader = '240';
  const backfillPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'ETHUSDT',
    interval: '1m',
    from: fromMs,
    to: fromMs + 25 * 60_000,
  });
  backfillPromise.catch(() => {});

  // 1st chunk fires immediately (weight 20) and returns x-mbx-used-weight-1m: 240.
  // 2nd chunk needs 20 (240 + 20 = 260 > 250) so it must wait until next minute.
  await sleep(120);
  assert.equal(aggTradeStartTimes.length, 1, 'restWeightLimitPerMin=250 must throttle 2nd chunk when used weight is 240');

  await engine.close();
  await assert.rejects(backfillPromise, err => err?.name === 'AbortError' || err?.code === 'ABORTED');
});

test('--no-prefill: depthRecorder ON + prefill OFF + restWeightLimitPerMin(250)', async t => {
  const cli = parseCliArgs(['--no-prefill']);
  assert.equal(cli.light, false);
  assert.equal(cli.noPrefill, true);
  assert.equal(cli.noDepthRecord, false);

  const mode = resolveServiceMode(cli);
  assert.deepEqual(mode, {
    enableWatchlistDepthRecorder: true,
    enableWatchlistPrefill: false,
    backfillMaxBars: undefined,
    restWeightLimitPerMin: 250,
  });

  const dir = mkdtempSync(join(tmpdir(), 'market-desk-mode-noprefill-'));
  const ranksFile = makeTempRanks(dir);
  const depthCalls = [];
  const aggTradeCalls = [];
  const visionCalls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/klines')) {
      return Response.json([]);
    }
    if (u.includes('/depth')) {
      depthCalls.push(u);
      return Response.json({
        bids: [['100.0', '2.0'], ['99.5', '3.0']],
        asks: [['100.5', '1.5'], ['101.0', '2.5']],
      });
    }
    if (u.includes('data.binance.vision')) {
      visionCalls.push(u);
      return new Response('not found', { status: 404 });
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      aggTradeCalls.push(u);
      const parsed = new URL(u);
      const startTime = Number(parsed.searchParams.get('startTime'));
      return Response.json(
        [{ a: aggTradeCalls.length, p: '100', q: '1', T: startTime + 1000, m: false }],
        { headers: { 'x-mbx-used-weight-1m': '240' } },
      );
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
    WebSocket: createMockWebSocketClass(),
    ...mode,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Wait past PREFILL_DELAY_MS (500ms): depthRecorder should have polled, prefill must NOT run.
  await sleep(600);
  assert.ok(depthCalls.length >= 1, 'depthRecorder must be ON in --no-prefill mode');
  const recordedDepths = engine.tickRecorder
    .readRecords({ market: 'crypto', symbol: 'BTCUSDT' })
    .filter(r => r.type === 'depth');
  assert.ok(recordedDepths.length >= 1, 'depthRecorder must record depth snapshots');
  assert.equal(visionCalls.length, 0, 'prefillTimer must be OFF in --no-prefill mode');
  assert.equal(aggTradeCalls.length, 0, 'prefillTimer must not call aggTrades in --no-prefill mode');

  // Verify restWeightLimitPerMin: 250 throttling on explicit footprint.backfill.
  await ensureNotAtMinuteBoundary(250);
  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 25 * 60_000; // >10m chunk -> 2+ chunks

  const backfillPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  await sleep(120);
  assert.equal(aggTradeCalls.length, 1, 'restWeightLimitPerMin=250 must throttle 2nd chunk in --no-prefill mode');

  await engine.close();
  await assert.rejects(backfillPromise, err => err?.name === 'AbortError' || err?.code === 'ABORTED');
});

test('--no-depth-record: depthRecorder OFF + prefill ON', async t => {
  const cli = parseCliArgs(['--no-depth-record']);
  assert.equal(cli.light, false);
  assert.equal(cli.noPrefill, false);
  assert.equal(cli.noDepthRecord, true);

  const mode = resolveServiceMode(cli);
  assert.deepEqual(mode, {
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: true,
    backfillMaxBars: undefined,
    restWeightLimitPerMin: undefined,
  });

  const dir = mkdtempSync(join(tmpdir(), 'market-desk-mode-nodepth-'));
  const ranksFile = makeTempRanks(dir);
  const depthCalls = [];
  const prefillFetchCalls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/klines')) {
      return Response.json([]);
    }
    if (u.includes('/depth')) {
      depthCalls.push(u);
      return Response.json({ bids: [['100', '1']], asks: [['101', '1']] });
    }
    if (u.includes('data.binance.vision')) {
      prefillFetchCalls.push(u);
      return new Response('not found', { status: 404 });
    }
    if (u.includes('/fapi/v1/aggTrades')) {
      prefillFetchCalls.push(u);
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
    WebSocket: createMockWebSocketClass(),
    ...mode,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Prefill starts after the first interactive request completes (1500ms delay).
  await engine.call('bars.get', { market: 'crypto', symbol: 'BTCUSDT', interval: '5m', from: 1700000000, to: 1700000300 });
  await sleep(1700);
  assert.equal(depthCalls.length, 0, 'depthRecorder must be OFF in --no-depth-record mode');
  const recordedDepths = engine.tickRecorder
    .readRecords({ market: 'crypto', symbol: 'BTCUSDT' })
    .filter(r => r.type === 'depth');
  assert.equal(recordedDepths.length, 0, 'no depth snapshots should be recorded');
  assert.ok(prefillFetchCalls.length >= 1, 'prefillTimer must be ON in --no-depth-record mode');
});
