import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createHeatmapWatchlist } from '../feeds/heatmap-watchlist.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-depth-r5-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000, stepMs = 10) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(stepMs);
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function makeLevels(basePrice, count, step) {
  return Array.from({ length: count }, (_, i) => [basePrice + i * step, Number((1 + i * 0.1).toFixed(2))]);
}

test('watchlistManager dynamic symbols (e.g. SOXLUSDT) are immediately included in polling', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });
  const polledSymbols = new Set();

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    intervalMs: 25,
    levels: 10,
    pruneIntervalMs: 60_000,
    fetchDepth: async (market, symbol) => {
      polledSymbols.add(`${market}/${symbol}`);
      return {
        bids: [[100, 1]],
        asks: [[101, 1]],
      };
    },
  });
  t.after(() => recorder.stop());

  recorder.start();
  await waitFor(() => recorder.getStatus().polls >= 1 && polledSymbols.has('crypto/BTCUSDT'));
  assert.equal(polledSymbols.has('crypto/SOXLUSDT'), false);

  watchlistManager.touchSymbol('crypto', 'SOXLUSDT');
  await waitFor(() => polledSymbols.has('crypto/SOXLUSDT') && tickRecorder.readRecords({ market: 'crypto', symbol: 'SOXLUSDT' }).length >= 1);
  recorder.stop();

  const soxlRecords = tickRecorder.readRecords({ market: 'crypto', symbol: 'SOXLUSDT' });
  assert.ok(soxlRecords.length >= 1);
  assert.equal(soxlRecords[0].type, 'depth');
  assert.equal(soxlRecords[0].kind, 'snapshot');
});

test('tickRecorder.getWatchlist() dynamic additions are also polled without watchlistManager', async t => {
  const dir = makeTempDir(t);
  const baseRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => baseRecorder.close());

  const dynamicList = [{ market: 'crypto', symbol: 'BTCUSDT' }];
  const wrappedTickRecorder = {
    ...baseRecorder,
    getWatchlist: () => dynamicList,
  };

  const polled = new Set();
  const recorder = createWatchlistDepthRecorder({
    tickRecorder: wrappedTickRecorder,
    intervalMs: 25,
    pruneIntervalMs: 60_000,
    fetchDepth: async (market, symbol) => {
      polled.add(symbol);
      return { bids: [[50, 2]], asks: [[51, 2]] };
    },
  });
  t.after(() => recorder.stop());

  recorder.start();
  await waitFor(() => polled.has('BTCUSDT'));
  assert.equal(polled.has('SOXLUSDT'), false);

  dynamicList.push({ market: 'crypto', symbol: 'SOXLUSDT' });
  await waitFor(() => polled.has('SOXLUSDT'));
  recorder.stop();
});

test('touchAndSnapshot() touches watchlistManager, fetches once, records depth, and returns { t, bids, asks }', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });
  let fetchCount = 0;
  const fixedTs = Date.UTC(2026, 10, 27, 12, 0, 0);

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    levels: 5,
    fetchDepth: async (market, symbol, { signal, levels }) => {
      fetchCount += 1;
      assert.equal(market, 'crypto');
      assert.equal(symbol, 'SOXLUSDT');
      assert.ok(signal instanceof AbortSignal);
      assert.equal(levels, 5);
      return {
        t: fixedTs,
        bids: makeLevels(30, 8, -0.1),
        asks: makeLevels(30.1, 8, 0.1),
      };
    },
  });

  // Works even before start() is called.
  const snap = await recorder.touchAndSnapshot('crypto', 'SOXLUSDT');
  assert.equal(fetchCount, 1);
  assert.equal(watchlistManager.hasSymbol('crypto', 'SOXLUSDT'), true);
  assert.equal(snap.t, fixedTs);
  assert.equal(snap.bids.length, 5);
  assert.equal(snap.asks.length, 5);
  assert.deepEqual(snap.bids, makeLevels(30, 5, -0.1));
  assert.deepEqual(snap.asks, makeLevels(30.1, 5, 0.1));

  const records = tickRecorder.readRecords({ market: 'crypto', symbol: 'SOXLUSDT' });
  assert.equal(records.length, 1);
  assert.equal(records[0].type, 'depth');
  assert.equal(records[0].kind, 'snapshot');
  assert.equal(records[0].t, fixedTs);
  assert.deepEqual(records[0].bids, snap.bids);
  assert.deepEqual(records[0].asks, snap.asks);

  const status = recorder.getStatus();
  assert.equal(status.recorded, 1);
  assert.equal(status.symbols['crypto/SOXLUSDT'].ok, true);
  assert.equal(status.symbols['crypto/SOXLUSDT'].records, 1);
});

test('touchAndSnapshot() rejects invalid inputs and surfaces fetch errors', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    fetchDepth: async () => {
      throw new Error('upstream timeout');
    },
  });

  await assert.rejects(() => recorder.touchAndSnapshot('', 'SOXLUSDT'), TypeError);
  await assert.rejects(() => recorder.touchAndSnapshot('crypto', '  '), TypeError);
  await assert.rejects(() => recorder.touchAndSnapshot('crypto', 'SOXLUSDT'), /upstream timeout/);

  const status = recorder.getStatus();
  assert.equal(status.errors, 1);
  assert.equal(status.symbols['crypto/SOXLUSDT'].ok, false);
});

test('supports default levels up to 1000 and scales rate-limit-safe intervalMs dynamically unless explicitly set', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });

  // 1. Default levels = 1000, default intervalMs = 5000, dynamic scaling with symbol count
  const defaultRecorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    fetchDepth: async (_m, _s, { levels }) => ({
      bids: makeLevels(100, levels, -0.01),
      asks: makeLevels(101, levels, 0.01),
    }),
  });
  const s1 = defaultRecorder.getStatus();
  assert.equal(s1.levels, 1000);
  assert.equal(s1.intervalMs, 5000);
  assert.equal(s1.effectiveIntervalMs, 5000); // 3 default symbols -> max(5000, 3000) = 5000

  // Add 3 more symbols (total 6) -> max(5000, 6000) = 6000
  watchlistManager.touchSymbol('crypto', 'SOXLUSDT');
  watchlistManager.touchSymbol('crypto', 'XRPUSDT');
  watchlistManager.touchSymbol('crypto', 'DOGEUSDT');
  assert.equal(defaultRecorder.getStatus().effectiveIntervalMs, 6000);

  // 2. levels > 1000 is clamped to 1000
  const clampedRecorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    levels: 2500,
    fetchDepth: async () => ({ bids: [], asks: [] }),
  });
  assert.equal(clampedRecorder.getStatus().levels, 1000);

  // 3. Explicit intervalMs is always respected even with many symbols or 1000 levels
  const explicitRecorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    levels: 1000,
    intervalMs: 40,
    fetchDepth: async () => ({ bids: [], asks: [] }),
  });
  assert.equal(explicitRecorder.getStatus().intervalMs, 40);
  assert.equal(explicitRecorder.getStatus().effectiveIntervalMs, 40);
});

test('records up to 1000 levels per snapshot when levels=1000', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    intervalMs: 50,
    fetchDepth: async (_m, _s, { levels }) => {
      assert.equal(levels, 1000);
      return {
        bids: makeLevels(10000, 1200, -1),
        asks: makeLevels(10001, 1200, 1),
      };
    },
  });

  const snap = await recorder.touchAndSnapshot('crypto', 'BTCUSDT');
  assert.equal(snap.bids.length, 1000);
  assert.equal(snap.asks.length, 1000);

  const records = tickRecorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(records.length, 1);
  assert.equal(records[0].bids.length, 1000);
  assert.equal(records[0].asks.length, 1000);
});
