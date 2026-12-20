import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';

function makeTempDir(prefix = 'trade-backfill-perf-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function measureTimerLag(intervalMs = 10) {
  let maxLagMs = 0;
  let lastExpected = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    const lag = Math.max(0, now - lastExpected);
    if (lag > maxLagMs) maxLagMs = lag;
    lastExpected = now + intervalMs;
  }, intervalMs);
  return {
    stop() {
      clearInterval(timer);
      return maxLagMs;
    },
  };
}

test('1. retainTicks: false does not retain ticks in result and emits in <=2000 batches', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dateStr = '2026-11-25';
  const dayStart = Date.parse(`${dateStr}T00:00:00.000Z`);
  const dayEnd = dayStart + 86_400_000 - 1;

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  const totalTicks = 12_500;
  const lines = [];
  for (let i = 0; i < totalTicks; i++) {
    lines.push(JSON.stringify({
      time: (dayStart + i * 1000) / 1000,
      price: 95000 + (i % 100),
      qty: 0.1,
      side: i % 2 === 0 ? 'ask' : 'bid',
      id: i + 1,
    }));
  }
  fs.writeFileSync(path.join(cacheDir, `${dateStr}.chunks.jsonl`), lines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(cacheDir, `${dateStr}.ranges.json`), JSON.stringify({
    ranges: [{ from: dayStart, to: dayEnd, source: 'rest' }],
  }));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => Date.parse('2026-11-27T01:00:00.000Z'),
    fetchImpl: async () => {
      throw new Error('fetchImpl should not be called');
    },
  });

  const batchSizes = [];
  let emittedCount = 0;
  let lastProgressFetched = 0;
  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayEnd,
    retainTicks: false,
    onTicks: (batch) => {
      batchSizes.push(batch.length);
      emittedCount += batch.length;
    },
    onProgress: (p) => {
      lastProgressFetched = p.fetchedTicks;
    },
  });

  assert.equal(res.state, 'completed');
  assert.deepEqual(res.ticks, []);
  assert.equal(res.fetchedTicks, totalTicks);
  assert.equal(lastProgressFetched, totalTicks);
  assert.equal(emittedCount, totalTicks);
  assert.ok(batchSizes.length >= 7, `expected batched emission, got ${batchSizes.length} batches`);
  assert.ok(batchSizes.every(len => len > 0 && len <= 2000), `batch sizes exceeded 2000: ${batchSizes}`);
});

test('2. retainTicks: false with REST pagination does not retain ticks', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const todayStart = Date.parse('2026-11-27T00:00:00.000Z');
  let page = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => todayStart + 120_000,
    fetchImpl: async () => {
      page += 1;
      if (page === 1) {
        const rows = Array.from({ length: 1000 }, (_, i) => ({
          a: i + 1,
          p: '96000',
          q: '0.01',
          T: todayStart + i,
          m: false,
        }));
        return { ok: true, status: 200, headers: new Headers(), json: async () => rows };
      }
      if (page === 2) {
        const rows = Array.from({ length: 250 }, (_, i) => ({
          a: 1001 + i,
          p: '96001',
          q: '0.02',
          T: todayStart + 1000 + i,
          m: true,
        }));
        return { ok: true, status: 200, headers: new Headers(), json: async () => rows };
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => [] };
    },
  });

  let emitted = 0;
  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: todayStart,
    to: todayStart + 60_000,
    retainTicks: false,
    onTicks: (batch) => {
      emitted += batch.length;
    },
  });

  assert.equal(res.state, 'completed');
  assert.deepEqual(res.ticks, []);
  assert.equal(res.fetchedTicks, 1250);
  assert.equal(emitted, 1250);
});

test('3. large .chunks.jsonl async streaming yields via setImmediate (timer lag < 50ms)', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dateStr = '2026-11-25';
  const dayStart = Date.parse(`${dateStr}T00:00:00.000Z`);
  const dayEnd = dayStart + 86_400_000 - 1;

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  const totalTicks = 80_000;
  const ws = fs.createWriteStream(path.join(cacheDir, `${dateStr}.chunks.jsonl`), 'utf8');
  for (let i = 0; i < totalTicks; i++) {
    ws.write(`{"time":${(dayStart + i * 500) / 1000},"price":95000.5,"qty":0.125,"side":"ask","id":${i + 1}}\n`);
  }
  await new Promise((resolve) => ws.end(resolve));
  fs.writeFileSync(path.join(cacheDir, `${dateStr}.ranges.json`), JSON.stringify({
    ranges: [{ from: dayStart, to: dayEnd, source: 'rest' }],
  }));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => Date.parse('2026-11-27T01:00:00.000Z'),
    fetchImpl: async () => {
      throw new Error('fetchImpl should not be called');
    },
  });

  let emitted = 0;
  const lagMonitor = measureTimerLag(10);
  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayEnd,
    retainTicks: false,
    onTicks: (batch) => {
      emitted += batch.length;
    },
  });
  const maxLagMs = lagMonitor.stop();

  assert.equal(res.state, 'completed');
  assert.deepEqual(res.ticks, []);
  assert.equal(res.fetchedTicks, totalTicks);
  assert.equal(emitted, totalTicks);
  assert.ok(maxLagMs < 50, `expected max timer lag < 50ms during .chunks.jsonl read, got ${maxLagMs.toFixed(2)}ms`);
});

test('4. large .jsonl.gz and Vision zip CSV async streaming keep timer lag < 50ms', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 4a. Large .jsonl.gz
  const dateGz = '2026-11-24';
  const gzStart = Date.parse(`${dateGz}T00:00:00.000Z`);
  const gzEnd = gzStart + 86_400_000 - 1;
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  const gzCount = 60_000;
  const gzLines = new Array(gzCount);
  for (let i = 0; i < gzCount; i++) {
    gzLines[i] = `{"time":${(gzStart + i * 1000) / 1000},"price":94000,"qty":0.2,"side":"bid","id":${i + 1}}`;
  }
  fs.writeFileSync(path.join(cacheDir, `${dateGz}.jsonl.gz`), zlib.gzipSync(Buffer.from(gzLines.join('\n') + '\n', 'utf8')));

  // 4b. Large Vision zip CSV
  const dateZip = '2026-11-25';
  const zipStart = Date.parse(`${dateZip}T00:00:00.000Z`);
  const zipEnd = zipStart + 86_400_000 - 1;
  const zipCount = 30_000;
  const csvRows = ['agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker'];
  for (let i = 0; i < zipCount; i++) {
    csvRows.push(`${i + 1},95000,0.1,${i + 1},${i + 1},${zipStart + i * 1000},false`);
  }
  const zipped = zipSync({ [`BTCUSDT-aggTrades-${dateZip}.csv`]: strToU8(csvRows.join('\n') + '\n') });

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => Date.parse('2026-11-27T01:00:00.000Z'),
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      arrayBuffer: async () => zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength),
    }),
  });

  let emitted = 0;
  const lagMonitor = measureTimerLag(10);
  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: gzStart,
    to: zipEnd,
    retainTicks: false,
    onTicks: (batch) => {
      emitted += batch.length;
    },
  });
  const maxLagMs = lagMonitor.stop();

  assert.equal(res.state, 'completed');
  assert.deepEqual(res.ticks, []);
  assert.equal(res.fetchedTicks, gzCount + zipCount);
  assert.equal(emitted, gzCount + zipCount);
  assert.ok(maxLagMs < 50, `expected max timer lag < 50ms during .jsonl.gz + zip, got ${maxLagMs.toFixed(2)}ms`);
});

test('5. shouldPause yields rateLimiter.acquire and backfill loop to interactive requests', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // 5a. rateLimiter.acquire / acquireWeight pauses while shouldPause() is true
  const limiter = createRateLimiter();
  let paused = true;
  let acquiredAt = 0;
  const startMs = Date.now();
  setTimeout(() => {
    paused = false;
  }, 60);

  await limiter.acquire(20, undefined, () => paused);
  acquiredAt = Date.now() - startMs;
  assert.ok(acquiredAt >= 45, `expected rateLimiter.acquire to wait while paused, took ${acquiredAt}ms`);

  // 5b. backfill pauses REST loop while shouldPause() is true, then resumes
  const todayStart = Date.parse('2026-11-27T00:00:00.000Z');
  let fetchCalls = 0;
  let pausedBackfill = true;
  const fetchTimes = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => todayStart + 60_000,
    fetchImpl: async () => {
      fetchCalls += 1;
      fetchTimes.push(Date.now());
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => (fetchCalls === 1
          ? [{ a: 1, p: '96000', q: '0.1', T: todayStart + 1000, m: false }]
          : []),
      };
    },
  });

  const bfStart = Date.now();
  setTimeout(() => {
    pausedBackfill = false;
  }, 75);

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: todayStart,
    to: todayStart + 30_000,
    retainTicks: false,
    shouldPause: () => pausedBackfill,
  });

  assert.equal(res.state, 'completed');
  assert.equal(res.fetchedTicks, 1);
  assert.ok(fetchTimes.length >= 1);
  assert.ok(fetchTimes[0] - bfStart >= 55, `expected backfill to pause before fetching, elapsed=${fetchTimes[0] - bfStart}ms`);

  // 5c. AbortSignal aborts immediately even while shouldPause() is true
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(
    bf.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: todayStart,
      to: todayStart + 30_000,
      signal: ac.signal,
      shouldPause: () => true,
    }),
    (err) => err?.name === 'AbortError'
  );
});
