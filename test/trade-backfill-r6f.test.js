import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';

function makeTempDir(prefix = 'trade-backfill-r6f-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeClock(initialMs) {
  let current = initialMs;
  return {
    nowMs: () => current,
    sleepImpl: async (ms) => {
      current += ms;
    },
    advance(ms) {
      current += ms;
    },
  };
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

test('M12-1. maxCacheBytes prunes chunks and ranges atomically per date (no phantom coverage)', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-27';
  const fromMs = Date.parse('2026-11-27T01:00:00.000Z');
  const toMs = Date.parse('2026-11-27T01:05:00.000Z');
  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));

  let restCalls = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    // Larger than ranges.json (~60B) but smaller than chunks.jsonl + ranges.json.
    // Previously, deleting chunks.jsonl alone dropped totalBytes below maxCacheBytes and left ranges.json behind.
    maxCacheBytes: 100,
    fetchImpl: async () => {
      restCalls += 1;
      return makeJsonResponse([
        { a: 1, p: '95000', q: '0.1', T: fromMs + 1000, m: false },
        { a: 2, p: '95010', q: '0.2', T: fromMs + 2000, m: true },
        { a: 3, p: '95020', q: '0.3', T: fromMs + 3000, m: false },
      ]);
    },
  });

  const res1 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res1.state, 'completed');
  assert.equal(res1.ticks.length, 3);
  assert.equal(restCalls, 1);

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.chunks.jsonl`)), false, '.chunks.jsonl should be pruned');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.ranges.json`)), false, '.ranges.json must also be pruned (no phantom coverage)');

  // Second backfill must re-fetch instead of silently returning 0 ticks from phantom coverage.
  const res2 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res2.state, 'completed');
  assert.equal(res2.ticks.length, 3);
  assert.equal(restCalls, 2);
});

test('M12-2. maxCacheBytes prunes oldest date group completely while preserving newer date', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });

  const oldDay = '2026-11-26';
  const newDay = '2026-11-27';

  // Old day: ~300B chunks + ~60B ranges
  const oldChunkPath = path.join(cacheDir, `${oldDay}.chunks.jsonl`);
  const oldRangesPath = path.join(cacheDir, `${oldDay}.ranges.json`);
  fs.writeFileSync(oldChunkPath, '{"time":1,"price":100,"qty":1,"id":1}\n'.repeat(8));
  fs.writeFileSync(oldRangesPath, JSON.stringify({ ranges: [{ from: 1000, to: 2000, source: 'rest' }] }));

  // New day: ~80B chunks + ~60B ranges (~140B total)
  const newChunkPath = path.join(cacheDir, `${newDay}.chunks.jsonl`);
  const newRangesPath = path.join(cacheDir, `${newDay}.ranges.json`);
  fs.writeFileSync(newChunkPath, '{"time":2,"price":100,"qty":1,"id":2}\n'.repeat(2));
  fs.writeFileSync(newRangesPath, JSON.stringify({ ranges: [{ from: 3000, to: 4000, source: 'rest' }] }));

  const clock = makeFakeClock(Date.parse('2026-11-27T12:00:00.000Z'));
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    maxCacheBytes: 200,
  });

  bf.pruneCache();

  assert.equal(fs.existsSync(oldChunkPath), false, 'old chunks should be deleted');
  assert.equal(fs.existsSync(oldRangesPath), false, 'old ranges should be deleted');
  assert.equal(fs.existsSync(newChunkPath), true, 'new chunks should be kept');
  assert.equal(fs.existsSync(newRangesPath), true, 'new ranges should be kept');
});

test('M13-1. parallel same-date backfills serialize via per-date mutex without losing ranges or ticks', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-27';
  const r1From = Date.parse('2026-11-27T01:00:00.000Z');
  const r1To = Date.parse('2026-11-27T01:05:00.000Z');
  const r2From = Date.parse('2026-11-27T01:05:00.001Z');
  const r2To = Date.parse('2026-11-27T01:10:00.000Z');

  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));
  let fetchCalls = 0;

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      fetchCalls += 1;
      const u = new URL(url);
      const startTime = Number(u.searchParams.get('startTime'));
      // Yield asynchronously to force interleaving if mutex were absent
      await new Promise(resolve => setTimeout(resolve, startTime === r1From ? 30 : 10));
      if (startTime === r1From) {
        return makeJsonResponse([
          { a: 101, p: '95000', q: '0.1', T: r1From + 1000, m: false },
        ]);
      }
      return makeJsonResponse([
        { a: 102, p: '95100', q: '0.2', T: r2From + 1000, m: true },
      ]);
    },
  });

  const [res1, res2] = await Promise.all([
    bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: r1From, to: r1To }),
    bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: r2From, to: r2To }),
  ]);

  assert.equal(res1.state, 'completed');
  assert.equal(res2.state, 'completed');
  assert.deepEqual(res1.ticks.map(x => x.id), [101]);
  assert.deepEqual(res2.ticks.map(x => x.id), [102]);
  assert.equal(fetchCalls, 2);

  // Verify ranges.json has the full merged coverage [r1From, r2To]
  const rangesPath = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', `${dayStr}.ranges.json`);
  const saved = JSON.parse(fs.readFileSync(rangesPath, 'utf8'));
  assert.equal(saved.ranges.length, 1);
  assert.equal(saved.ranges[0].from, r1From);
  assert.equal(saved.ranges[0].to, r2To);

  // Subsequent combined backfill should hit local cache with 0 network calls
  const res3 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: r1From, to: r2To });
  assert.equal(fetchCalls, 2);
  assert.deepEqual(res3.ticks.map(x => x.id), [101, 102]);
});

test('M13-2. aborting a waiter on per-date mutex rejects immediately and does not deadlock subsequent callers', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fromMs = Date.parse('2026-11-27T01:00:00.000Z');
  const toMs = Date.parse('2026-11-27T01:05:00.000Z');
  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));

  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    let resolved = false;
    releaseFirst = {
      markStarted: () => { if (!resolved) { resolved = true; resolve(); } },
    };
  });
  let unblockFirst;
  const firstGate = new Promise(resolve => { unblockFirst = resolve; });

  let callCount = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async () => {
      callCount += 1;
      if (callCount === 1) {
        releaseFirst.markStarted();
        await firstGate;
      }
      return makeJsonResponse([
        { a: 201, p: '95000', q: '0.1', T: fromMs + 1000, m: false },
      ]);
    },
  });

  const p1 = bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  await firstStarted;

  const ac = new AbortController();
  const p2 = bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs, signal: ac.signal });
  ac.abort();

  await assert.rejects(p2, (err) => err?.name === 'AbortError');

  unblockFirst();
  const res1 = await p1;
  assert.equal(res1.state, 'completed');
  assert.deepEqual(res1.ticks.map(x => x.id), [201]);

  // Third caller must acquire the mutex cleanly and hit cache
  const res3 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res3.state, 'completed');
  assert.deepEqual(res3.ticks.map(x => x.id), [201]);
  assert.equal(callCount, 1);
});

test('FP-SEAM-1. spot microsecond trades in [23:59:59.999001Z, 23:59:59.999999Z] are not dropped at UTC day boundary', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-24';
  const fromMs = Date.parse('2026-11-24T00:00:00.000Z');
  const toMs = Date.parse('2026-11-24T23:59:59.999Z');
  const clock = makeFakeClock(Date.parse('2026-11-26T01:00:00.000Z'));

  const lastMsUs = toMs * 1000;
  const subMsUs = toMs * 1000 + 750; // 23:59:59.999750Z
  const csv = [
    `1,95000,0.1,1,1,${lastMsUs},false,true`,
    `2,95010,0.2,2,2,${subMsUs},true,true`,
  ].join('\n');
  const zipBytes = zipSync({ [`BTCUSDT-aggTrades-${dayStr}.csv`]: strToU8(csv) });

  let fetchCalls = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async arrayBuffer() {
          return zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength);
        },
      };
    },
  });

  const res1 = await bf.backfill({ market: 'spot', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(res1.ticks.map(x => x.id), [1, 2]);
  assert.equal(res1.ticks[1].time, subMsUs / 1_000_000);

  // Subsequent cache hit (retainTicks: true and retainTicks: false) must also include sub-ms trade
  const res2 = await bf.backfill({ market: 'spot', symbol: 'BTCUSDT', from: fromMs, to: toMs, retainTicks: true });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(res2.ticks.map(x => x.id), [1, 2]);

  const streamed = [];
  const res3 = await bf.backfill({
    market: 'spot',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    retainTicks: false,
    onTicks: (batch) => streamed.push(...batch),
  });
  assert.equal(fetchCalls, 1);
  assert.equal(res3.fetchedTicks, 2);
  assert.deepEqual(streamed.map(x => x.id), [1, 2]);
});

test('FP-SEAM-2. compactDayCacheIfComplete writes empty .jsonl.gz for completed 0-trade day so it is not re-fetched', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-24';
  const fromMs = Date.parse('2026-11-24T00:00:00.000Z');
  const toMs = Date.parse('2026-11-24T23:59:59.999Z');
  const clock = makeFakeClock(Date.parse('2026-11-26T01:00:00.000Z'));

  let visionCalls = 0;
  let restCalls = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    chunkWindowMs: 12 * 60 * 60_000,
    maxChunkWindowMs: 12 * 60 * 60_000,
    fetchImpl: async (url) => {
      if (String(url).includes('data.binance.vision')) {
        visionCalls += 1;
        return { ok: false, status: 404, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0); } };
      }
      restCalls += 1;
      return makeJsonResponse([]);
    },
  });

  const res1 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res1.state, 'completed');
  assert.equal(res1.ticks.length, 0);
  assert.equal(visionCalls, 1);
  assert.ok(restCalls >= 1);

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.jsonl.gz`)), true, 'empty .jsonl.gz must be created');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.chunks.jsonl`)), false, '.chunks.jsonl must be removed');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.ranges.json`)), false, '.ranges.json must be removed');

  const prevVision = visionCalls;
  const prevRest = restCalls;
  const res2 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res2.state, 'completed');
  assert.equal(res2.ticks.length, 0);
  assert.equal(visionCalls, prevVision, 'must not re-fetch Vision on completed 0-trade day');
  assert.equal(restCalls, prevRest, 'must not re-fetch REST on completed 0-trade day');
});

test('FP-SEAM-3. readFromTickRecorder splits on interior gaps > 5 minutes and backfills the missing middle segment', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const t1 = Date.parse('2026-11-27T10:00:00.000Z');
  const t2 = Date.parse('2026-11-27T10:01:00.000Z');
  const t3 = Date.parse('2026-11-27T10:09:00.000Z');
  const t4 = Date.parse('2026-11-27T10:10:00.000Z');

  const recorder = createTickRecorder({ dataDirectory: dir, now: () => t1 });
  t.after(() => recorder.close());
  recorder.recordTrade('crypto', 'BTCUSDT', { t: t1, px: 95000, qty: 0.1, side: 'buy', id: 1 });
  recorder.recordTrade('crypto', 'BTCUSDT', { t: t2, px: 95010, qty: 0.1, side: 'buy', id: 2 });
  recorder.recordTrade('crypto', 'BTCUSDT', { t: t3, px: 95030, qty: 0.1, side: 'sell', id: 4 });
  recorder.recordTrade('crypto', 'BTCUSDT', { t: t4, px: 95040, qty: 0.1, side: 'sell', id: 5 });

  const clock = makeFakeClock(Date.parse('2026-11-27T11:00:00.000Z'));
  const restRequests = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    tickRecorder: recorder,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      restRequests.push([startTime, endTime]);
      return makeJsonResponse([
        { a: 3, p: '95020', q: '0.5', T: Date.parse('2026-11-27T10:05:00.000Z'), m: false },
      ]);
    },
  });

  const res = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: t1, to: t4 });
  assert.equal(res.state, 'completed');
  assert.equal(restRequests.length, 1);
  assert.deepEqual(restRequests[0], [t2 + 1, t3 - 1]);
  assert.deepEqual(res.ticks.map(x => x.id), [1, 2, 3, 4, 5]);
});

test('UPBIT-1. upbit backfill skips Vision, parses 17-digit sequential_id, maps ask_bid & timestamp, and caches', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Today UTC: 2026-11-28, Yesterday UTC: 2026-11-27 (daysAgo=1)
  const clock = makeFakeClock(Date.parse('2026-11-28T01:00:00.000Z'));
  const fromMs = Date.parse('2026-11-27T23:55:00.000Z');
  const toMs = Date.parse('2026-11-28T00:05:00.000Z');

  const urls = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      urls.push(u);
      assert.equal(u.hostname, 'api.upbit.com');
      assert.equal(u.pathname, '/v1/trades/ticks');
      assert.equal(u.searchParams.get('market'), 'KRW-BTC');
      assert.equal(u.searchParams.get('count'), '500');

      const daysAgo = u.searchParams.get('daysAgo');
      if (daysAgo === null) {
        // Today UTC (2026-11-28)
        assert.equal(u.searchParams.get('to'), '00:05:00');
        const rawText = JSON.stringify([
          { timestamp: Date.parse('2026-11-28T00:02:00.000Z'), trade_price: 135000000, trade_volume: 0.05, ask_bid: 'ASK', sequential_id: 999 },
        ]).replace('999', '17642881200000002');
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'Remaining-Req': 'group=trade; min=599; sec=9' }),
          async text() { return rawText; },
        };
      }
      // Yesterday UTC (2026-11-27) -> daysAgo=1
      assert.equal(daysAgo, '1');
      assert.equal(u.searchParams.get('to'), '23:59:59');
      const rawText = JSON.stringify([
        { timestamp: Date.parse('2026-11-27T23:56:00.000Z'), trade_price: 134900000, trade_volume: 0.1, ask_bid: 'BID', sequential_id: 888 },
      ]).replace('888', '17642877600000001');
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Remaining-Req': 'group=trade; min=598; sec=8' }),
        async text() { return rawText; },
      };
    },
  });

  const res1 = await bf.backfill({ market: 'upbit', symbol: 'KRW-BTC', from: fromMs, to: toMs });
  assert.equal(res1.state, 'completed');
  assert.equal(urls.length, 2);
  assert.deepEqual(res1.ticks, [
    {
      time: Date.parse('2026-11-27T23:56:00.000Z') / 1000,
      price: 134900000,
      qty: 0.1,
      side: 'ask',
      id: '17642877600000001',
    },
    {
      time: Date.parse('2026-11-28T00:02:00.000Z') / 1000,
      price: 135000000,
      qty: 0.05,
      side: 'bid',
      id: '17642881200000002',
    },
  ]);

  // Second call hits local cache with 0 network calls
  const res2 = await bf.backfill({ market: 'upbit', symbol: 'KRW-BTC', from: fromMs, to: toMs });
  assert.equal(res2.state, 'completed');
  assert.equal(urls.length, 2);
  assert.deepEqual(res2.ticks.map(x => x.id), ['17642877600000001', '17642881200000002']);
});

test('UPBIT-2. upbit clamps fromMs to at most 7 UTC days ago and returns empty when entire range is older', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-28T12:00:00.000Z'));
  const seenDaysAgo = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      seenDaysAgo.push(Number(u.searchParams.get('daysAgo') ?? '0'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async text() { return '[]'; },
      };
    },
  });

  // Entirely older than 7 UTC days ago (2026-11-20 < 2026-11-21)
  const resOld = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-BTC',
    from: Date.parse('2026-11-19T00:00:00.000Z'),
    to: Date.parse('2026-11-20T23:59:59.000Z'),
  });
  assert.equal(resOld.state, 'completed');
  assert.equal(resOld.ticks.length, 0);
  assert.equal(seenDaysAgo.length, 0);

  // Spanning 10 days ago to 6 days ago -> clamped to 7 days ago (2026-11-21) and 6 days ago (2026-11-22)
  const resSpan = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-BTC',
    from: Date.parse('2026-11-18T00:00:00.000Z'),
    to: Date.parse('2026-11-22T01:00:00.000Z'),
  });
  assert.equal(resSpan.state, 'completed');
  assert.deepEqual(seenDaysAgo, [6, 7]);
});

test('UPBIT-3. upbit cursor pagination fetches multiple 500-row pages within a UTC day without gaps', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-28T05:00:00.000Z'));
  const fromMs = Date.parse('2026-11-28T01:00:00.000Z');
  const toMs = Date.parse('2026-11-28T02:00:00.000Z');

  const cursors = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const cursor = u.searchParams.get('cursor');
      cursors.push(cursor);
      if (cursor === null) {
        // Page 1: 500 trades descending from 02:00:00 down to 01:30:00
        const rows = [];
        for (let i = 0; i < 500; i++) {
          rows.push({
            timestamp: toMs - i * 3600,
            trade_price: 135000000 + i,
            trade_volume: 0.01,
            ask_bid: i % 2 === 0 ? 'BID' : 'ASK',
            sequential_id: `17642952000000${String(500 - i).padStart(3, '0')}`,
          });
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          async text() { return JSON.stringify(rows); },
        };
      }
      // Page 2: 2 older trades
      assert.equal(cursor, '17642952000000001');
      const rows = [
        { timestamp: fromMs + 10_000, trade_price: 134999000, trade_volume: 0.02, ask_bid: 'BID', sequential_id: '17642916100000002' },
        { timestamp: fromMs - 10_000, trade_price: 134998000, trade_volume: 0.03, ask_bid: 'ASK', sequential_id: '17642915900000001' }, // < fromMs, filtered out
      ];
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async text() { return JSON.stringify(rows); },
      };
    },
  });

  const res = await bf.backfill({ market: 'upbit', symbol: 'KRW-BTC', from: fromMs, to: toMs });
  assert.equal(res.state, 'completed');
  assert.deepEqual(cursors, [null, '17642952000000001']);
  assert.equal(res.ticks.length, 501);
  assert.equal(res.ticks[0].id, '17642916100000002');
  assert.equal(res.ticks[500].id, '17642952000000500');
});

test('UPBIT-4. upbit rate limiter caps at 8 req/s and honors 429 Retry-After & Remaining-Req sec=0 backoff', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const baseNow = Date.parse('2026-11-28T12:00:00.000Z');
  const clock = makeFakeClock(baseNow);
  const requestTimes = [];
  let callNum = 0;

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async () => {
      callNum += 1;
      requestTimes.push(clock.nowMs());
      if (callNum === 1) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '2' }),
          async text() { return '[]'; },
        };
      }
      if (callNum === 2) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'Remaining-Req': 'group=trade; min=590; sec=0' }),
          async text() {
            return JSON.stringify([
              { timestamp: baseNow - 1000, trade_price: 135000000, trade_volume: 0.1, ask_bid: 'BID', sequential_id: '17643311990000001' },
            ]);
          },
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Remaining-Req': 'group=trade; min=589; sec=8' }),
        async text() { return '[]'; },
      };
    },
  });

  // Backfill 1 day -> hits 429 (waits 2000ms), then succeeds with sec=0
  const res1 = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-BTC',
    from: baseNow - 60_000,
    to: baseNow,
  });
  assert.equal(res1.state, 'completed');
  assert.equal(requestTimes.length, 2);
  assert.equal(requestTimes[1] - requestTimes[0], 2000, '429 Retry-After: 2 must wait 2000ms');

  // Next request right away must wait >= 1000ms due to Remaining-Req sec=0
  const res2 = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-ETH',
    from: baseNow - 60_000,
    to: baseNow,
  });
  assert.equal(res2.state, 'completed');
  assert.equal(requestTimes.length, 3);
  assert.ok(requestTimes[2] - requestTimes[1] >= 1000, 'Remaining-Req sec=0 must back off >= 1000ms');

  // Burst 10 consecutive requests across 10 symbols -> 9th must wait >= 1000ms from 1st
  const burstStart = clock.nowMs();
  for (let i = 0; i < 10; i++) {
    await bf.backfill({
      market: 'upbit',
      symbol: `KRW-COIN${i}`,
      from: baseNow - 60_000,
      to: baseNow,
    });
  }
  const burstTimes = requestTimes.slice(3);
  assert.equal(burstTimes.length, 10);
  assert.ok(burstTimes[8] - burstStart >= 1000, `9th request must be delayed to next second (got delta=${burstTimes[8] - burstStart})`);
});
