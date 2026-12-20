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
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';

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

test('X5-1: 130s BTCUSDT 5m simulation fills visible bar first, triggers 0-weight Vision during rate-limit wait, and stays <= 900/min', async t => {
  const dir = makeTempDir('x5-speed-sim-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const START_NOW = Date.parse('2026-12-04T19:03:00.000Z');
  const FROM_MS = Date.parse('2026-12-03T21:30:00.000Z');
  const TO_MS = START_NOW;
  const VISIBLE_FROM = Date.parse('2026-12-04T18:05:00.000Z');
  const VISIBLE_TO = START_NOW;
  const BUDGET_MS = 130_000;
  const TRADES_PER_SEC = 50; // 15,000 aggTrades per 5m bar
  const dayStart = Date.parse('2026-12-04T00:00:00.000Z');
  const msPerTrade = 1000 / TRADES_PER_SEC;

  const yLines = ['agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker'];
  let yId = 1;
  for (let ms = FROM_MS; ms < dayStart; ms += 300_000) {
    yLines.push(`${yId++},49500,1.0,${yId},${yId},${ms + 10000},false`);
  }
  const yCsv = yLines.join('\n');

  let now = START_NOW;
  const endAt = START_NOW + BUDGET_MS;
  const ctrl = new AbortController();
  let serverMin = Math.floor(now / 60_000);
  let serverWeight = 0;
  const weightLog = [];
  let visionCalls = 0;
  let restReqs = 0;
  let keptTrades = 0;
  let firstVisibleBarAt = null;
  let sawRateLimitProgress = false;
  const barCounts = new Map();

  function advanceTime(ms) {
    now += ms;
    const m = Math.floor(now / 60_000);
    if (m !== serverMin) {
      serverMin = m;
      serverWeight = 0;
    }
    if (now >= endAt && !ctrl.signal.aborted) {
      ctrl.abort();
    }
  }

  const limiter = createRateLimiter({
    nowMs: () => now,
    sleepImpl: async ms => advanceTime(ms),
    maxWeightPerMinute: 900,
  });

  const bf = createTradeBackfill({
    dataDirectory: dir,
    rateLimiter: limiter,
    nowMs: () => now,
    sleepImpl: async ms => advanceTime(ms),
    enableMonthlyVision: false,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('data.binance.vision')) {
        visionCalls += 1;
        return makeZipResponse(yCsv, 'BTCUSDT-aggTrades-2026-12-03.csv');
      }
      restReqs += 1;
      serverWeight += 20;
      weightLog.push({ ts: now, weight: 20 });
      advanceTime(120);
      const u = new URL(href);
      const fromIdParam = u.searchParams.get('fromId');
      let startIdx;
      let endIdxCap = Infinity;
      if (fromIdParam != null) {
        startIdx = Number(fromIdParam) - 1_000_000;
      } else {
        const st = Number(u.searchParams.get('startTime'));
        const et = Number(u.searchParams.get('endTime'));
        startIdx = Math.max(0, Math.ceil((st - dayStart) / msPerTrade));
        endIdxCap = Math.floor((et - dayStart) / msPerTrade);
      }
      const rows = [];
      for (let i = 0; i < 1000; i++) {
        const idx = startIdx + i;
        if (idx > endIdxCap) break;
        const tMs = dayStart + Math.floor(idx * msPerTrade);
        if (tMs > TO_MS) break;
        rows.push({ a: 1_000_000 + idx, p: '49500', q: '0.1', T: tMs, m: (idx & 1) === 0 });
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-mbx-used-weight-1m': String(serverWeight) }),
        async json() { return rows; },
      };
    },
  });

  try {
    await bf.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: FROM_MS,
      to: TO_MS,
      visibleFrom: VISIBLE_FROM,
      visibleTo: VISIBLE_TO,
      retainTicks: false,
      signal: ctrl.signal,
      onProgress: status => {
        if (status?.rateLimited) sawRateLimitProgress = true;
      },
      onTicks: batch => {
        for (const tk of batch) {
          keptTrades += 1;
          const barSec = Math.floor(tk.time / 300) * 300;
          barCounts.set(barSec, (barCounts.get(barSec) ?? 0) + 1);
          if (barSec * 1000 >= VISIBLE_FROM && barSec * 1000 <= VISIBLE_TO && firstVisibleBarAt === null) {
            firstVisibleBarAt = now - START_NOW;
          }
        }
      },
    });
  } catch (err) {
    if (err?.name !== 'AbortError') throw err;
  }

  let completeBars = 0;
  for (const [barSec, cnt] of barCounts) {
    if (barSec * 1000 < dayStart || cnt >= 9000) completeBars += 1;
  }

  assert.ok(firstVisibleBarAt !== null && firstVisibleBarAt <= 500, `Visible bar must fill immediately (got ${firstVisibleBarAt}ms)`);
  assert.equal(visionCalls, 1, '0-weight daily Vision ZIP must run during rate-limit wait');
  assert.ok(sawRateLimitProgress, 'Rate-limit progress event must still be emitted');
  assert.ok(completeBars >= 38, `Expected >= 38 completed bars at 130s (got ${completeBars})`);
  assert.ok(keptTrades >= 133_000, `High-volume adaptive window + prevWindowFirstId must keep >= 133,000 trades (got ${keptTrades} across ${restReqs} reqs)`);

  // Verify sliding 60s weight ceiling <= 900
  for (let i = 0; i < weightLog.length; i++) {
    const t0 = weightLog[i].ts;
    let sum = 0;
    for (let j = i; j < weightLog.length && weightLog[j].ts - t0 < 60_000; j++) {
      sum += weightLog[j].weight;
    }
    assert.ok(sum <= 900, `Sliding 60s REST weight exceeded 900: ${sum}`);
  }
});

test('X5-2: Vision daily ZIP streams directly to gzip cache without building giant strings and survives large datasets', async t => {
  const dir = makeTempDir('x5-stream-cache-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T02:00:00.000Z');
  const dayStart = Date.parse('2026-12-03T00:00:00.000Z');
  const rowCount = 25_000;
  const lines = ['agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker'];
  for (let i = 0; i < rowCount; i++) {
    lines.push(`${10_000 + i},50000.5,0.25,${10_000 + i},${10_000 + i},${dayStart + i * 1000},${i % 2 === 0}`);
  }
  const csv = lines.join('\n');

  let emittedCount = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    enableMonthlyVision: false,
    fetchImpl: async url => {
      assert.ok(String(url).includes('2026-12-03.zip'));
      return makeZipResponse(csv, 'BTCUSDT-aggTrades-2026-12-03.csv');
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayStart,
    to: dayStart + (rowCount - 1) * 1000,
    retainTicks: false,
    onTicks: batch => {
      emittedCount += batch.length;
    },
  });

  assert.equal(res.state, 'completed');
  assert.equal(emittedCount, rowCount);

  const cachePath = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-03.jsonl.gz');
  assert.ok(fs.existsSync(cachePath), 'Streamed daily .jsonl.gz cache must exist');
  const files = fs.readdirSync(path.dirname(cachePath));
  assert.ok(!files.some(f => f.endsWith('.tmp')), 'No leftover .tmp files after streaming finish');

  // Verify gzip content integrity and line count
  const decompressed = zlib.gunzipSync(fs.readFileSync(cachePath)).toString('utf8').trim().split('\n');
  assert.equal(decompressed.length, rowCount);
  const first = JSON.parse(decompressed[0]);
  const last = JSON.parse(decompressed[decompressed.length - 1]);
  assert.equal(first.id, 10_000);
  assert.equal(last.id, 10_000 + rowCount - 1);
});

test('X5-3: Foreground priority defers background depthRecorder REST fallback and caps background rateLimiter weight', async t => {
  const dir = makeTempDir('x5-fg-prio-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const tickRecorder = createTickRecorder({ dataDirectory: dir, storageLayout: 'hourly' });
  let restCalls = 0;
  let backfillActive = true;

  const dr = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager: {
      getWatchlist: () => [
        { market: 'crypto', symbol: 'BTCUSDT' },
        { market: 'crypto', symbol: 'ETHUSDT' },
      ],
    },
    intervalMs: 50,
    shouldDeferRest: () => backfillActive,
    getLocalBook: (_m, sym) => (sym === 'BTCUSDT'
      ? { bids: [[50000, 5]], asks: [[50001, 4]], t: Date.now() }
      : null),
    fetchDepth: async () => {
      restCalls += 1;
      return { bids: [[3000, 10]], asks: [[3001, 10]], t: Date.now() };
    },
  });

  dr.start();
  await new Promise(r => setTimeout(r, 120));
  assert.equal(restCalls, 0, 'Background REST fallback must be deferred while foreground backfill is active');
  assert.ok(dr.getStatus().recorded >= 1, 'Synced local book must still record at 0 REST weight');

  // Explicit user touchAndSnapshot must NOT be blocked
  const snap = await dr.touchAndSnapshot('crypto', 'ETHUSDT');
  assert.ok(snap, 'Explicit touchAndSnapshot must still succeed');
  assert.equal(restCalls, 1);

  // Once foreground backfill finishes, background REST resumes
  backfillActive = false;
  await new Promise(r => setTimeout(r, 120));
  assert.ok(restCalls >= 2, 'Background REST must resume once foreground backfill finishes');
  dr.stop();
  tickRecorder.close?.();

  // Verify rateLimiter maxWeightCap reserves foreground quota
  let fakeNow = Date.parse('2026-12-04T10:00:00.000Z');
  const limiter = createRateLimiter({
    nowMs: () => fakeNow,
    sleepImpl: async ms => { fakeNow += ms; },
    maxWeightPerMinute: 900,
  });

  const bgCap = 300;
  for (let i = 0; i < 15; i++) {
    await limiter.acquireWeight(20, null, null, null, { maxWeightCap: bgCap });
  }
  const beforeBgSleep = fakeNow;
  // Next background acquire must wait for next minute because 300 cap is reached,
  // while a foreground acquire (no cap, up to 900) can proceed immediately!
  await limiter.acquireWeight(20, null, null, null);
  assert.equal(fakeNow, beforeBgSleep, 'Foreground acquire must proceed immediately using reserved quota');
});
