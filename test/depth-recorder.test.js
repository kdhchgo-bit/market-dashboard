import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-depth-'));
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

test('records depth snapshots for all default watchlist symbols, slices to levels, and restores via readRecords', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const basePrices = {
    BTCUSDT: 95000,
    ETHUSDT: 3400,
    SOLUSDT: 220,
  };
  let seq = 0;

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    intervalMs: 25,
    levels: 5,
    pruneIntervalMs: 60_000,
    fetchDepth: async (market, symbol, { signal }) => {
      assert.equal(market, 'crypto');
      assert.ok(signal instanceof AbortSignal);
      seq += 1;
      const base = basePrices[symbol];
      return {
        bids: makeLevels(base, 12, -1),
        asks: makeLevels(base + 1, 12, 1),
        t: Date.UTC(2026, 10, 27, 2, 0, 0) + seq * 10,
      };
    },
  });
  t.after(() => recorder.stop());

  recorder.start();
  await waitFor(() => recorder.getStatus().polls >= 2 && recorder.getStatus().recorded >= 6);
  recorder.stop();

  const status = recorder.getStatus();
  assert.equal(status.running, false);
  assert.equal(status.errors, 0);
  assert.equal(status.pruneCount, 1);
  assert.ok(status.recorded >= 6);

  for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
    const records = tickRecorder.readRecords({ market: 'crypto', symbol });
    assert.ok(records.length >= 2, `expected >= 2 records for ${symbol}, got ${records.length}`);
    for (const rec of records) {
      assert.equal(rec.type, 'depth');
      assert.equal(rec.kind, 'snapshot');
      assert.equal(rec.bids.length, 5);
      assert.equal(rec.asks.length, 5);
      assert.deepEqual(rec.bids, makeLevels(basePrices[symbol], 5, -1));
      assert.deepEqual(rec.asks, makeLevels(basePrices[symbol] + 1, 5, 1));
    }
    assert.equal(status.symbols[`crypto/${symbol}`].ok, true);
    assert.ok(status.symbols[`crypto/${symbol}`].records >= 2);
  }
});

test('calls tickRecorder.prune() once on start and periodically at pruneIntervalMs', async t => {
  const dir = makeTempDir(t);
  const baseRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => baseRecorder.close());

  let pruneCalls = 0;
  const wrappedTickRecorder = {
    ...baseRecorder,
    prune() {
      pruneCalls += 1;
      return baseRecorder.prune();
    },
  };

  const recorder = createWatchlistDepthRecorder({
    tickRecorder: wrappedTickRecorder,
    intervalMs: 500,
    pruneIntervalMs: 30,
    fetchDepth: async () => ({ bids: [[100, 1]], asks: [[101, 1]] }),
  });
  t.after(() => recorder.stop());

  recorder.start();
  assert.equal(pruneCalls, 1);

  await waitFor(() => pruneCalls >= 3);
  recorder.stop();

  const countAtStop = pruneCalls;
  await delay(60);
  assert.equal(pruneCalls, countAtStop);
  assert.equal(recorder.getStatus().pruneCount, countAtStop);
});

test('isolates per-symbol fetch failures without stopping other symbols or the polling loop', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const logged = [];
  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    intervalMs: 25,
    pruneIntervalMs: 60_000,
    logger: { warn: msg => logged.push(msg) },
    fetchDepth: async (market, symbol) => {
      if (symbol === 'ETHUSDT') {
        throw new Error('upstream 503 for ETHUSDT');
      }
      return {
        bids: [[100, 2]],
        asks: [[101, 3]],
      };
    },
  });
  t.after(() => recorder.stop());

  recorder.start();
  await waitFor(() => recorder.getStatus().polls >= 2 && recorder.getStatus().recorded >= 4);
  recorder.stop();

  const status = recorder.getStatus();
  assert.ok(status.errors >= 2);
  assert.equal(status.lastError?.market, 'crypto');
  assert.equal(status.lastError?.symbol, 'ETHUSDT');
  assert.match(status.lastError?.message ?? '', /503/);
  assert.equal(status.symbols['crypto/ETHUSDT'].ok, false);
  assert.ok(status.symbols['crypto/ETHUSDT'].errors >= 2);
  assert.equal(status.symbols['crypto/ETHUSDT'].records, 0);

  assert.equal(status.symbols['crypto/BTCUSDT'].ok, true);
  assert.equal(status.symbols['crypto/SOLUSDT'].ok, true);
  assert.ok(logged.length >= 2);

  assert.ok(tickRecorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' }).length >= 2);
  assert.equal(tickRecorder.readRecords({ market: 'crypto', symbol: 'ETHUSDT' }).length, 0);
  assert.ok(tickRecorder.readRecords({ market: 'crypto', symbol: 'SOLUSDT' }).length >= 2);
});

test('stop() aborts in-flight requests, clears timers, and prevents late writes', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const signals = [];
  let fetchCalls = 0;

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    intervalMs: 20,
    pruneIntervalMs: 20,
    fetchDepth: (market, symbol, { signal }) => {
      fetchCalls += 1;
      signals.push(signal);
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        signal.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    },
  });

  recorder.start();
  // Calling start() again while running is a safe no-op.
  recorder.start();

  await waitFor(() => fetchCalls >= 3);
  recorder.stop();
  // Calling stop() multiple times is safe.
  recorder.stop();

  assert.equal(recorder.getStatus().running, false);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(s => s.aborted === true));

  const callsAtStop = fetchCalls;
  await delay(60);
  assert.equal(fetchCalls, callsAtStop);
  assert.equal(recorder.getStatus().errors, 0);
  assert.equal(recorder.getStatus().recorded, 0);
});
