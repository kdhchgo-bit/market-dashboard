import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';

import {
  createRateLimiter,
  createTradeBackfill,
} from '../feeds/trade-backfill.mjs';
import { createMarketEngine } from '../market-service.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeZipResponse(csvText, fileName) {
  const zipped = zipSync({ [fileName]: strToU8(csvText) });
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    async arrayBuffer() {
      return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
    },
  };
}

test('U7-1: dynamic viewport pan yields mid-window immediately and resumes without re-fetching persisted pages', async t => {
  const dir = makeTempDir('u7-preempt-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T12:00:00.000Z');
  const winStart = now - 10 * 60_000; // 11:50
  const winEnd = now;                 // 12:00
  const visFrom = now - 40 * 60_000;  // 11:20
  const visTo = now - 38 * 60_000;    // 11:22

  let priorityPending = false;
  let pagesBeforeYield = 0;
  let firstVisibleCallIdx = null;
  let totalCalls = 0;
  const requestedStartTimes = [];
  const emittedVisTicks = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    sleepImpl: async () => {},
    adaptiveWindow: false,
    chunkWindowMs: 10 * 60_000,
    fetchImpl: async url => {
      totalCalls += 1;
      const u = new URL(String(url));
      const st = Number(u.searchParams.get('startTime') || 0);
      const fromId = u.searchParams.get('fromId');
      if (st) requestedStartTimes.push(st);

      if (st === visFrom && firstVisibleCallIdx === null) {
        firstVisibleCallIdx = totalCalls;
      }
      if (priorityPending && firstVisibleCallIdx === null) {
        pagesBeforeYield += 1;
      }
      if (totalCalls === 1) {
        priorityPending = true;
      }
      if (st === visFrom) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => [{ a: 500, p: '50000', q: '1.5', T: visFrom + 5000, m: false }],
        };
      }

      // Generate 5 pages of 1000 trades across [11:50, 12:00] (2 min per page)
      let startMs = st || winStart;
      if (fromId) {
        const idx = Number(fromId) - 1_000_000;
        startMs = winStart + Math.floor(idx * 120);
      }
      const rows = [];
      const baseIdx = Math.max(0, Math.floor((startMs - winStart) / 120));
      for (let i = 0; i < 1000; i++) {
        const idx = baseIdx + i;
        const tMs = winStart + idx * 120;
        if (tMs > winEnd) break;
        rows.push({ a: 1_000_000 + idx, p: '50000', q: '0.1', T: tMs, m: false });
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => rows };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: winStart,
    to: winEnd,
    retainTicks: false,
    onTicks: batch => {
      for (const tk of batch) {
        if (tk.time * 1000 >= visFrom && tk.time * 1000 <= visTo) emittedVisTicks.push(tk);
      }
    },
    priorityController: {
      hasPendingPriority: () => priorityPending,
      drainPriority: () => {
        priorityPending = false;
        return [{ from: visFrom, to: visTo }];
      },
      getExpandedRange: () => ({ from: winStart, to: winEnd }),
    },
  });

  assert.equal(res.state, 'completed');
  assert.equal(pagesBeforeYield, 0, `Must yield immediately after current page, got ${pagesBeforeYield} wasted pages`);
  assert.equal(firstVisibleCallIdx, 2, `Visible viewport must be fetched on call #2, got #${firstVisibleCallIdx}`);
  assert.equal(emittedVisTicks.length, 1, 'Visible viewport tick must be emitted');
  // Resumed startTime for [winStart, winEnd] must be strictly > winStart (page 1 already persisted)
  const resumedStarts = requestedStartTimes.filter(s => s > winStart && s < winEnd);
  assert.ok(resumedStarts.length >= 1, 'Resumed gap must start after page 1 persisted timestamp instead of re-fetching winStart');
});

test('U7-2: transient network errors, HTTP 503, and 429 shared backoff recover cleanly while keeping weight <= 900/min', async t => {
  const dir = makeTempDir('u7-retry-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const startNow = Date.parse('2026-12-04T12:00:00.000Z');
  let now = startNow;
  const limiter = createRateLimiter({
    nowMs: () => now,
    sleepImpl: async ms => { now += ms; },
    maxWeightPerMinute: 900,
  });

  let calls = 0;
  let sawRetryPhase = false;
  let sawRateLimitPhase = false;
  const weightTimestamps = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    rateLimiter: limiter,
    nowMs: () => now,
    sleepImpl: async ms => { now += ms; },
    fetchImpl: async () => {
      calls += 1;
      weightTimestamps.push(now);
      if (calls === 1) throw new TypeError('fetch failed');
      if (calls === 2) return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
      if (calls === 3) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'retry-after': '4' }),
          json: async () => ({}),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-mbx-used-weight-1m': '80' }),
        json: async () => [
          { a: 1, p: '50000', q: '1', T: startNow - 10_000, m: false },
          { a: 2, p: '50001', q: '2', T: startNow - 5_000, m: true },
        ],
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: now - 60_000,
    to: now,
    retainTicks: true,
    onProgress: status => {
      if (status?.phase === 'retry') sawRetryPhase = true;
      if (status?.phase === 'rate_limit') sawRateLimitPhase = true;
    },
  });

  assert.equal(res.state, 'completed');
  assert.equal(res.ticks.length, 2);
  assert.equal(calls, 4);
  assert.ok(sawRetryPhase, 'Must emit retry progress on transient network/503 errors');
  assert.ok(sawRateLimitPhase, 'Must emit rate_limit progress on 429');
  assert.equal(limiter.maxWeightPerMinute, 900);

  // Verify applyBackoff coordinates concurrent callers on the shared limiter
  const beforeBackoff = now;
  limiter.applyBackoff(3000);
  await limiter.acquireWeight(20);
  assert.ok(now - beforeBackoff >= 3000, `Shared rateLimiter must honor applyBackoff(3000), elapsed=${now - beforeBackoff}`);
});

test('U7-3: Vision ZIP retries transient 503 (0 REST weight) and expanded/dynamic completed days reuse disk cache & Vision', async t => {
  const dir = makeTempDir('u7-vision-cache-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T12:00:00.000Z');
  const yStart = Date.parse('2026-12-03T00:00:00.000Z');
  const d2Start = Date.parse('2026-12-02T00:00:00.000Z');

  // Seed 2026-12-02.jsonl.gz on disk
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  const gzLines = [
    JSON.stringify({ time: (d2Start + 3600_000) / 1000, price: 48000, qty: 1, side: 'ask', id: 10 }),
    JSON.stringify({ time: (d2Start + 3605_000) / 1000, price: 48005, qty: 2, side: 'bid', id: 11 }),
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(cacheDir, '2026-12-02.jsonl.gz'), zlib.gzipSync(gzLines));

  const yCsv = `agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker\n20,49000,1,20,20,${yStart + 60_000},false\n`;
  let visionCalls = 0;
  let completedDayRestCalls = 0;

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    sleepImpl: async () => {},
    enableMonthlyVision: false,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('data.binance.vision')) {
        visionCalls += 1;
        if (visionCalls === 1) return { ok: false, status: 503, headers: new Headers() };
        return makeZipResponse(yCsv, 'BTCUSDT-aggTrades-2026-12-03.csv');
      }
      const u = new URL(href);
      const st = Number(u.searchParams.get('startTime') || now);
      if (st < Date.parse('2026-12-04T00:00:00.000Z')) completedDayRestCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => [{ a: 99, p: '50000', q: '1', T: now - 5000, m: false }],
      };
    },
  });

  // Dynamic priority points to 2026-12-03 (uncached completed day -> should use Vision ZIP with retry, 0 REST)
  // Expanded range includes 2026-12-02 (already cached .jsonl.gz -> should emit cached ticks with 0 network)
  let prioSent = false;
  let expanded = false;
  const emittedIds = new Set();

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: now - 60_000,
    to: now,
    retainTicks: false,
    onTicks: batch => {
      for (const tk of batch) emittedIds.add(tk.id);
    },
    priorityController: {
      hasPendingPriority: () => !prioSent,
      drainPriority: () => {
        prioSent = true;
        expanded = true;
        return [{ from: yStart, to: yStart + 3600_000 }];
      },
      getExpandedRange: () => expanded
        ? { from: d2Start + 3500_000, to: now }
        : { from: now - 60_000, to: now },
    },
  });

  assert.equal(res.state, 'completed');
  assert.equal(visionCalls, 2, 'Vision 503 must retry once and succeed at 0 REST weight');
  assert.equal(completedDayRestCalls, 0, 'Completed days (2026-12-03 & 2026-12-02) must use 0 REST calls (Vision/cache only)');
  assert.ok(emittedIds.has(10) && emittedIds.has(11), 'Expanded range must emit cached .jsonl.gz ticks');
  assert.ok(emittedIds.has(20), 'Dynamic priority completed day must emit Vision ZIP ticks');
});

test('U7-4: app restart resumes unfinished backfill from checkpoint & disk cache without re-fetching cached pages, and cleans stale .tmp files', async t => {
  const dir = makeTempDir('u7-restart-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.now();
  const todayUtc = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(`${todayUtc}T00:00:00.000Z`);
  const toMs = Math.min(now - 60_000, dayStart + 3 * 3600_000);
  const fromMs = Math.max(dayStart, toMs - 30 * 60_000);

  let phase = 'before_restart';
  let engineACalls = 0;
  let engineBCalls = 0;
  const fetchedWindowsB = [];

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    const st = Number(u.searchParams.get('startTime') || fromMs);
    const et = Number(u.searchParams.get('endTime') || toMs);
    if (phase === 'before_restart') {
      engineACalls += 1;
      if (engineACalls === 2) {
        // Stall long enough for engineA.close() to simulate app crash/restart mid-backfill
        await new Promise((_, rej) => {
          const timer = setTimeout(() => rej(new Error('timeout')), 5000);
          opts?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            rej(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        });
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-mbx-used-weight-1m': '20' }),
        json: async () => [{ a: Math.floor(st / 1000), p: '50000', q: '0.5', T: Math.floor((st + et) / 2), m: false }],
      };
    }
    engineBCalls += 1;
    fetchedWindowsB.push([st, et]);
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'x-mbx-used-weight-1m': '20' }),
      json: async () => [{ a: Math.floor(st / 1000), p: '50000', q: '0.5', T: Math.floor((st + et) / 2), m: false }],
    };
  };
  t.after(() => { globalThis.fetch = origFetch; });

  // Engine A starts backfill, persists window 1, then closes mid-backfill
  const engineA = createMarketEngine({ dataDirectory: dir, enableWatchlistPrefill: false, depthRecorderStartDelayMs: 60_000_000 });
  const bfPromiseA = engineA.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: Math.floor(fromMs / 1000),
    to: Math.floor(toMs / 1000),
  }).catch(() => null);

  // Wait until call #2 is in-flight (window 1 already persisted to .chunks.jsonl + .ranges.json)
  for (let i = 0; i < 100 && engineACalls < 2; i++) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(engineACalls, 2);
  await engineA.close();
  await bfPromiseA;

  // Simulate an orphaned stale .tmp file left behind by a crash
  const symCacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  const staleTmp = path.join(symCacheDir, `${todayUtc}.ranges.json.99999.tmp`);
  fs.writeFileSync(staleTmp, '{"ranges":[]}');
  const past = new Date(Date.now() - 10 * 60_000);
  fs.utimesSync(staleTmp, past, past);

  // Engine B boots on same dataDirectory (app restart)
  phase = 'after_restart';
  const engineB = createMarketEngine({ dataDirectory: dir, enableWatchlistPrefill: false, depthRecorderStartDelayMs: 60_000_000 });
  t.after(async () => { await engineB.close(); });

  const cpList = await engineB.call('backfill.checkpoints', {});
  assert.equal(cpList.checkpoints.length, 1, 'Unfinished backfill checkpoint must survive app restart');
  assert.equal(cpList.checkpoints[0].symbol, 'BTCUSDT');

  const resumed = await engineB.call('backfill.resume', { market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.result?.state, 'completed');
  assert.ok(engineBCalls >= 1, 'Engine B must fetch remaining uncovered windows');
  // Window 1 (closest to toMs) was already persisted by Engine A and must NOT be re-fetched
  assert.ok(
    fetchedWindowsB.every(([, et]) => et < toMs - 5 * 60_000),
    `Already-cached latest window must not be re-fetched after restart: ${JSON.stringify(fetchedWindowsB)}`,
  );

  const cpAfter = await engineB.call('backfill.checkpoints', {});
  assert.equal(cpAfter.checkpoints.length, 0, 'Completed checkpoint must be cleared');
  assert.equal(fs.existsSync(staleTmp), false, 'Stale .tmp file must be pruned after restart');
});

test('U7-5: timeframe switch inherits sibling hubLoadedRanges without TDZ ReferenceError', async t => {
  const dir = makeTempDir('u7-tf-switch-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.now();
  const toMs = now - 60_000;
  const fromMs = toMs - 5 * 60_000;

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'x-mbx-used-weight-1m': '20' }),
    json: async () => [
      { a: 1, p: '50000', q: '1', T: fromMs + 10_000, m: false },
      { a: 2, p: '50001', q: '1', T: toMs - 10_000, m: true },
    ],
  });
  t.after(() => { globalThis.fetch = origFetch; });

  const engine = createMarketEngine({ dataDirectory: dir, enableWatchlistPrefill: false, depthRecorderStartDelayMs: 60_000_000 });
  t.after(async () => { await engine.close(); });

  const sub1 = await engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  const res = await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: Math.floor(fromMs / 1000),
    to: Math.floor(toMs / 1000),
  });
  assert.equal(res.state, 'completed');

  // Switching to 5m creates a sibling hub inheriting bestSiblingTicks + hubLoadedRanges (previously threw TDZ ReferenceError!)
  const sub5 = await engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '5m' }, () => {});
  assert.ok(sub5, 'Sibling hub creation on timeframe switch must succeed without TDZ ReferenceError');

  sub1?.unsubscribe?.();
  sub5?.unsubscribe?.();
});
