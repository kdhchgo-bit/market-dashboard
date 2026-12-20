import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { zipSync, strToU8 } from 'fflate';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';

function makeTempDir(prefix = 'trade-backfill-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeClock(initialMs) {
  let current = initialMs;
  const sleeps = [];
  return {
    nowMs: () => current,
    sleepImpl: async (ms) => {
      sleeps.push(ms);
      current += ms;
    },
    advance(ms) {
      current += ms;
    },
    sleeps,
  };
}

function makeChunkedZipResponse(csvText, fileName = 'BTCUSDT-aggTrades-2026-11-25.csv', chunkSize = 17) {
  const zipped = zipSync({ [fileName]: strToU8(csvText) });
  let offset = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= zipped.length) {
        controller.close();
        return;
      }
      const end = Math.min(offset + chunkSize, zipped.length);
      controller.enqueue(zipped.subarray(offset, end));
      offset = end;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body,
    wasCancelled: () => cancelled,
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

test('1. priority: tickRecorder and local daily cache skip network fetch', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const baseMs = Date.parse('2026-11-26T12:00:00.000Z');
  const recorder = createTickRecorder({ dataDirectory: dir, now: () => baseMs });
  recorder.recordTrade('crypto', 'BTCUSDT', { t: baseMs, px: 95000, qty: 0.5, side: 'buy', id: 101 });
  recorder.recordTrade('crypto', 'BTCUSDT', { t: baseMs + 30_000, px: 95010, qty: 0.25, side: 'sell', id: 102 });

  let fetchCalls = 0;
  const clock = makeFakeClock(Date.parse('2026-11-27T01:00:00.000Z'));
  const bf = createTradeBackfill({
    dataDirectory: dir,
    tickRecorder: recorder,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('fetchImpl should not be called');
    },
  });

  // 1a. Covered by tickRecorder
  const res1 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: baseMs,
    to: baseMs + 30_000,
  });
  assert.equal(fetchCalls, 0);
  assert.equal(res1.state, 'completed');
  assert.equal(res1.ticks.length, 2);
  assert.deepEqual(res1.ticks[0], { time: baseMs / 1000, price: 95000, qty: 0.5, side: 'ask', id: 101 });
  assert.deepEqual(res1.ticks[1], { time: (baseMs + 30_000) / 1000, price: 95010, qty: 0.25, side: 'bid', id: 102 });

  // 1b. Covered by daily .jsonl.gz cache for completed UTC day 2026-11-24
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cachedDayMs = Date.parse('2026-11-24T10:00:00.000Z');
  const cachedLines = [
    JSON.stringify({ time: cachedDayMs / 1000, price: 94000, qty: 1.0, side: 'ask', id: 1 }),
    JSON.stringify({ time: (cachedDayMs + 5000) / 1000, price: 94050, qty: 2.0, side: 'bid', id: 2 }),
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(cacheDir, '2026-11-24.jsonl.gz'), zlib.gzipSync(Buffer.from(cachedLines, 'utf8')));

  const res2 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-24T00:00:00.000Z'),
    to: Date.parse('2026-11-24T23:59:59.999Z'),
  });
  assert.equal(fetchCalls, 0);
  assert.equal(res2.ticks.length, 2);
  assert.equal(res2.ticks[0].id, 1);
  assert.equal(res2.ticks[1].id, 2);

  recorder.close();
});

test('2. fflate streaming zip parsing: header/no-header, ms/us timestamps, caching', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));
  const seenUrls = [];

  const dayFrom = Date.parse('2026-11-25T00:00:00.000Z');
  const dayTo = Date.parse('2026-11-25T23:59:59.999Z');

  // Futures CSV with header & millisecond timestamps
  const futuresCsv = [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `1001,95100.5,0.1,1,1,${dayFrom + 123},false`,
    `1002,95101.0,0.2,2,2,${dayFrom + 5456},true`,
  ].join('\n');

  // Spot CSV without header & microsecond timestamps
  const spotCsv = [
    `2001,3200.25,1.5,10,10,${dayFrom * 1000 + 123456},true,true`,
    `2002,3201.00,0.5,11,11,${(dayFrom + 5000) * 1000},false,true`,
  ].join('\n');

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes('/futures/um/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-11-25.zip')) {
        return makeChunkedZipResponse(futuresCsv, 'BTCUSDT-aggTrades-2026-11-25.csv', 13);
      }
      if (url.includes('/spot/daily/aggTrades/ETHUSDT/ETHUSDT-aggTrades-2026-11-25.zip')) {
        return makeChunkedZipResponse(spotCsv, 'ETHUSDT-aggTrades-2026-11-25.csv', 11);
      }
      return makeJsonResponse([], { status: 404 });
    },
  });

  const resFutures = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: dayFrom, to: dayTo });
  assert.equal(resFutures.ticks.length, 2);
  assert.deepEqual(resFutures.ticks[0], { time: (dayFrom + 123) / 1000, price: 95100.5, qty: 0.1, side: 'ask', id: 1001 });
  assert.deepEqual(resFutures.ticks[1], { time: (dayFrom + 5456) / 1000, price: 95101.0, qty: 0.2, side: 'bid', id: 1002 });

  // Second call for same completed day must hit local .jsonl.gz cache instead of Vision
  const callsBeforeSecond = seenUrls.length;
  const resFuturesCached = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: dayFrom, to: dayTo });
  assert.equal(seenUrls.length, callsBeforeSecond);
  assert.equal(resFuturesCached.ticks.length, 2);

  // Spot with microsecond timestamps and no header
  const resSpot = await bf.backfill({ market: 'spot', symbol: 'ETHUSDT', from: dayFrom, to: dayTo });
  assert.equal(resSpot.ticks.length, 2);
  assert.deepEqual(resSpot.ticks[0], { time: (dayFrom * 1000 + 123456) / 1_000_000, price: 3200.25, qty: 1.5, side: 'bid', id: 2001 });
  assert.deepEqual(resSpot.ticks[1], { time: (dayFrom + 5000) / 1000, price: 3201.0, qty: 0.5, side: 'ask', id: 2002 });
});

test('3. REST aggTrades: 1800/min weight limit, x-mbx-used-weight-1m, 429 Retry-After, 418 ban abort', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const todayStart = Date.parse('2026-11-27T00:00:00.000Z');
  const clock = makeFakeClock(Date.parse('2026-11-27T03:00:00.000Z'));

  let restCalls = 0;
  let saw429 = false;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async () => {
      restCalls += 1;
      // Trigger a 429 on call #2 with Retry-After: 2
      if (restCalls === 2 && !saw429) {
        saw429 = true;
        return makeJsonResponse({ code: -1003, msg: 'Too many requests' }, {
          status: 429,
          headers: { 'Retry-After': '2' },
        });
      }

      // Return 1000 rows for the first 92 calls so we exceed 90 * 20 = 1800 weight
      if (restCalls <= 92) {
        const baseId = restCalls * 1000;
        const rows = [];
        for (let i = 0; i < 1000; i++) {
          rows.push({
            a: baseId + i,
            p: '96000',
            q: '0.01',
            T: todayStart + restCalls * 1000 + i,
            m: i % 2 === 0,
          });
        }
        return makeJsonResponse(rows, {
          status: 200,
          headers: { 'x-mbx-used-weight-1m': String(Math.min(1800, restCalls * 20)) },
        });
      }

      return makeJsonResponse([{ a: 999999, p: '96001', q: '0.02', T: todayStart + 120_000, m: false }]);
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: todayStart,
    to: todayStart + 120_000,
  });

  assert.equal(res.state, 'completed');
  assert.equal(saw429, true);
  assert.ok(clock.sleeps.includes(2000), 'should sleep 2000ms for 429 Retry-After');
  assert.ok(clock.sleeps.some(ms => ms >= 50_000), 'should sleep for 1m weight window reset after 1800 weight');
  assert.ok(res.ticks.length > 60_000);

  // 418 long-term ban should safely abort without waiting hours
  const banDir = makeTempDir();
  t.after(() => fs.rmSync(banDir, { recursive: true, force: true }));
  const banClock = makeFakeClock(Date.parse('2026-11-27T04:00:00.000Z'));
  const progressEvents = [];
  const bfBan = createTradeBackfill({
    dataDirectory: banDir,
    nowMs: banClock.nowMs,
    sleepImpl: banClock.sleepImpl,
    fetchImpl: async () => makeJsonResponse({ msg: 'IP banned' }, {
      status: 418,
      headers: { 'Retry-After': '3600' },
    }),
  });

  const banRes = await bfBan.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-27T00:00:00.000Z'),
    to: Date.parse('2026-11-27T01:00:00.000Z'),
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(banRes.state, 'error');
  assert.match(banRes.error, /418/);
  assert.equal(banClock.sleeps.length, 0, 'must not sleep 3600s on long-term 418 ban');
  assert.equal(progressEvents.at(-1)?.state, 'error');
});

test('4. 404 fallback: Vision 404 falls back to REST aggTrades and emits progress', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T00:05:00.000Z'));
  const urls = [];
  const progressEvents = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      urls.push(url);
      if (url.startsWith('https://data.binance.vision/')) {
        return makeJsonResponse({}, { status: 404 });
      }
      if (url.startsWith('https://fapi.binance.com/fapi/v1/aggTrades')) {
        return makeJsonResponse([
          { a: 5001, p: '95500', q: '0.3', T: Date.parse('2026-11-26T23:50:00.000Z'), m: false },
          { a: 5002, p: '95510', q: '0.4', T: Date.parse('2026-11-26T23:55:00.000Z'), m: true },
        ]);
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-26T23:00:00.000Z'),
    to: Date.parse('2026-11-26T23:59:59.000Z'),
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.ok(urls.some(u => u.includes('data.binance.vision') && u.includes('2026-11-26.zip')));
  assert.ok(urls.some(u => u.includes('fapi.binance.com/fapi/v1/aggTrades')));
  assert.equal(res.state, 'completed');
  assert.equal(res.ticks.length, 2);
  assert.equal(progressEvents[0].state, 'running');
  assert.equal(progressEvents.at(-1).state, 'completed');
  assert.equal(progressEvents.at(-1).progress, 1);
  assert.equal(progressEvents.at(-1).fetchedTicks, 2);
});

test('5. AbortSignal cancels streaming zip and sleep immediately without leaks', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T05:00:00.000Z'));
  const ac = new AbortController();
  let streamCancelled = false;
  const progressStates = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    fetchImpl: async () => {
      const zipped = zipSync({
        'BTCUSDT-aggTrades-2026-11-25.csv': strToU8('1,95000,1,1,1,1764028800000,false\n'),
      });
      let sentFirst = false;
      const body = new ReadableStream({
        pull(controller) {
          if (!sentFirst) {
            sentFirst = true;
            controller.enqueue(zipped.subarray(0, 10));
            return;
          }
          // Hang until aborted
          return new Promise(() => {});
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return { ok: true, status: 200, headers: new Headers(), body };
    },
  });

  setTimeout(() => ac.abort(), 20);

  await assert.rejects(
    bf.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: Date.parse('2026-11-25T00:00:00.000Z'),
      to: Date.parse('2026-11-25T23:59:59.000Z'),
      signal: ac.signal,
      onProgress: (ev) => progressStates.push(ev.state),
    }),
    (err) => err?.name === 'AbortError'
  );

  assert.equal(streamCancelled, true);
  assert.equal(progressStates.at(-1), 'aborted');

  // Also test AbortSignal during real timer sleep (429 backoff)
  const ac2 = new AbortController();
  const bf2 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    fetchImpl: async () => makeJsonResponse({}, { status: 429, headers: { 'Retry-After': '60' } }),
  });

  setTimeout(() => ac2.abort(), 20);
  const startWall = Date.now();
  await assert.rejects(
    bf2.backfill({
      market: 'spot',
      symbol: 'BTCUSDT',
      from: Date.parse('2026-11-27T00:00:00.000Z'),
      to: Date.parse('2026-11-27T01:00:00.000Z'),
      signal: ac2.signal,
    }),
    (err) => err?.name === 'AbortError'
  );
  assert.ok(Date.now() - startWall < 2000, 'abort during sleep must resolve immediately');
});

test('6. reverse backfill order (newest->oldest) and page boundary (no gaps, no overlaps)', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T01:00:00.000Z'));
  const day1End = Date.parse('2026-11-26T23:59:59.999Z');
  const fromMs = Date.parse('2026-11-26T23:45:00.000Z');
  const toMs = Date.parse('2026-11-27T00:15:00.000Z');

  // Generate 1,500 trades in the newest window [00:05:00.001 .. 00:15:00.000]
  // and boundary trades across 2026-11-26 and 2026-11-27
  const allRows = [];
  let idSeq = 1;
  // 2026-11-26 23:45:00.000 .. 23:59:59.999 (3 trades, including exact boundaries)
  for (const tMs of [fromMs, Date.parse('2026-11-26T23:50:00.000Z'), day1End]) {
    allRows.push({ a: idSeq++, p: '95000', q: '0.1', T: tMs, m: false });
  }
  // 2026-11-27 00:00:00.000 .. 00:05:00.000 (2 trades)
  allRows.push({ a: idSeq++, p: '95100', q: '0.1', T: Date.parse('2026-11-27T00:00:00.000Z'), m: true });
  allRows.push({ a: idSeq++, p: '95101', q: '0.1', T: Date.parse('2026-11-27T00:05:00.000Z'), m: false });
  // 2026-11-27 00:05:00.001 .. 00:15:00.000 (1,500 trades -> forces fromId pagination within reverse window)
  const wStart = Date.parse('2026-11-27T00:05:00.001Z');
  for (let i = 0; i < 1500; i++) {
    allRows.push({
      a: idSeq++,
      p: '95200',
      q: '0.01',
      T: wStart + Math.floor((i * 599_000) / 1500),
      m: i % 2 === 0,
    });
  }

  const restRequests = [];
  const emittedBatches = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    chunkWindowMs: 10 * 60_000,
    fetchImpl: async (url) => {
      if (url.startsWith('https://data.binance.vision/')) {
        return makeJsonResponse({}, { status: 404 });
      }
      const u = new URL(url);
      const fromIdParam = u.searchParams.get('fromId');
      const startTime = u.searchParams.get('startTime');
      const endTime = u.searchParams.get('endTime');
      restRequests.push({ fromId: fromIdParam, startTime: startTime ? Number(startTime) : null, endTime: endTime ? Number(endTime) : null });

      if (fromIdParam != null) {
        const minId = Number(fromIdParam);
        return makeJsonResponse(allRows.filter(r => r.a >= minId).slice(0, 1000));
      }
      const s = Number(startTime);
      const e = Number(endTime);
      return makeJsonResponse(allRows.filter(r => r.T >= s && r.T <= e).slice(0, 1000));
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    onTicks: (batch) => emittedBatches.push(batch),
  });

  assert.equal(res.state, 'completed');
  // Exact total: 3 + 2 + 1500 = 1505 ticks, zero duplicates, zero missing
  assert.equal(res.ticks.length, 1505);
  assert.equal(res.ticks[0].id, 1);
  assert.equal(res.ticks.at(-1).id, 1505);

  // Verify newest day (2026-11-27) windows were requested before older day (2026-11-26)
  const startTimeReqs = restRequests.filter(r => r.startTime != null);
  assert.ok(startTimeReqs.length >= 3);
  for (let i = 1; i < startTimeReqs.length; i++) {
    assert.ok(startTimeReqs[i].endTime < startTimeReqs[i - 1].startTime, 'windows must move strictly backwards without overlap');
    assert.equal(startTimeReqs[i].endTime + 1, startTimeReqs[i - 1].startTime, 'windows must be contiguous without gaps');
  }
  // Verify newest ticks were emitted before oldest ticks
  assert.ok(emittedBatches[0][0].time > emittedBatches.at(-1)[0].time, 'onTicks must emit newest chunks first');
});

test('7. chunked cache persistence and resume after abort/restart', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));
  const fromMs = Date.parse('2026-11-27T00:00:00.000Z');
  const toMs = Date.parse('2026-11-27T00:29:59.999Z');

  // 3 windows of 10 minutes each:
  // W1 (newest): 00:20..00:30, W2: 00:10..00:20, W3 (oldest): 00:00..00:10
  const rows = [
    { a: 1, p: '95000', q: '0.1', T: Date.parse('2026-11-27T00:05:00.000Z'), m: false },
    { a: 2, p: '95100', q: '0.2', T: Date.parse('2026-11-27T00:15:00.000Z'), m: true },
    { a: 3, p: '95200', q: '0.3', T: Date.parse('2026-11-27T00:25:00.000Z'), m: false },
  ];

  const ac = new AbortController();
  let phase1Calls = 0;
  const bf1 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    chunkWindowMs: 10 * 60_000,
    fetchImpl: async (url) => {
      phase1Calls += 1;
      if (phase1Calls === 3) {
        // Abort on 3rd window (oldest: 00:00..00:10) after first 2 windows were saved
        ac.abort();
        throw new DOMException('Aborted', 'AbortError');
      }
      const u = new URL(url);
      const s = Number(u.searchParams.get('startTime'));
      const e = Number(u.searchParams.get('endTime'));
      return makeJsonResponse(rows.filter(r => r.T >= s && r.T <= e));
    },
  });

  await assert.rejects(
    bf1.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs, signal: ac.signal }),
    (err) => err?.name === 'AbortError'
  );

  // Verify chunked files exist on disk
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  assert.ok(fs.existsSync(path.join(cacheDir, '2026-11-27.chunks.jsonl')));
  assert.ok(fs.existsSync(path.join(cacheDir, '2026-11-27.ranges.json')));

  // Phase 2: fresh instance (restart) resumes and only fetches the uncovered 00:00..00:10 window
  const phase2Windows = [];
  const phase2Emitted = [];
  const bf2 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    chunkWindowMs: 10 * 60_000,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const s = Number(u.searchParams.get('startTime'));
      const e = Number(u.searchParams.get('endTime'));
      phase2Windows.push([s, e]);
      return makeJsonResponse(rows.filter(r => r.T >= s && r.T <= e));
    },
  });

  const res2 = await bf2.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    onTicks: (batch) => phase2Emitted.push(...batch),
  });

  assert.equal(res2.state, 'completed');
  assert.equal(res2.ticks.length, 3);
  assert.deepEqual(res2.ticks.map(t => t.id), [1, 2, 3]);
  // Only 1 REST request for the missing oldest window [00:00:00.000 .. 00:09:59.999]
  assert.equal(phase2Windows.length, 1);
  assert.equal(phase2Windows[0][0], fromMs);
  assert.ok(phase2Windows[0][1] < Date.parse('2026-11-27T00:10:00.000Z'));
  // Saved ticks from windows 1 & 2 were emitted immediately on resume
  assert.ok(phase2Emitted.some(t => t.id === 2) && phase2Emitted.some(t => t.id === 3));
});

test('8. shared rateLimiter across concurrent symbols (<=1800/min, no unnecessary 60s wait)', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Start 50s into the minute (03:00:50.000Z) -> next minute boundary is only 10s away
  const clock = makeFakeClock(Date.parse('2026-11-27T03:00:50.000Z'));
  const sharedLimiter = createRateLimiter({ nowMs: clock.nowMs, sleepImpl: clock.sleepImpl });

  const todayStart = Date.parse('2026-11-27T00:00:00.000Z');
  const requestTimestamps = [];
  const perSymbolCalls = { BTCUSDT: 0, ETHUSDT: 0 };

  function makeSymbolBackfill() {
    return createTradeBackfill({
      dataDirectory: dir,
      rateLimiter: sharedLimiter,
      nowMs: clock.nowMs,
      sleepImpl: clock.sleepImpl,
      fetchImpl: async (url) => {
        const u = new URL(url);
        const sym = u.searchParams.get('symbol');
        perSymbolCalls[sym] += 1;
        requestTimestamps.push(clock.nowMs());

        // Each symbol makes 50 requests (total 100 requests * 20 weight = 2000 > 1800)
        if (perSymbolCalls[sym] <= 49) {
          const baseId = perSymbolCalls[sym] * 1000;
          const rows = Array.from({ length: 1000 }, (_, i) => ({
            a: baseId + i,
            p: sym === 'BTCUSDT' ? '96000' : '3200',
            q: '0.01',
            T: todayStart + perSymbolCalls[sym] * 1000 + i,
            m: false,
          }));
          const totalCalls = perSymbolCalls.BTCUSDT + perSymbolCalls.ETHUSDT;
          return makeJsonResponse(rows, {
            headers: { 'x-mbx-used-weight-1m': String(Math.min(1800, totalCalls * 20)) },
          });
        }
        return makeJsonResponse([{ a: 99999, p: '96001', q: '0.01', T: todayStart + 60_000, m: false }]);
      },
    });
  }

  const bf1 = makeSymbolBackfill();
  const bf2 = makeSymbolBackfill();

  const [res1, res2] = await Promise.all([
    bf1.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: todayStart, to: todayStart + 60_000 }),
    bf2.backfill({ market: 'crypto', symbol: 'ETHUSDT', from: todayStart, to: todayStart + 60_000 }),
  ]);

  assert.equal(res1.state, 'completed');
  assert.equal(res2.state, 'completed');
  assert.equal(requestTimestamps.length, 100);

  // Verify no 60s window ever exceeded 90 requests (1,800 weight)
  for (let i = 0; i < requestTimestamps.length; i++) {
    const winStart = requestTimestamps[i];
    const inWindow = requestTimestamps.filter(ts => ts >= winStart && ts < winStart + 60_000);
    assert.ok(inWindow.length <= 90, `weight exceeded 1800/min: ${inWindow.length * 20}`);
  }

  // Verify it waited 10,000ms to the next minute boundary when hitting 1800
  assert.ok(clock.sleeps.includes(10_000), 'should wait 10s to next minute boundary');

  // Also verify: when x-mbx-used-weight-1m reports 1800 at 03:00:50 (external weight),
  // it only waits 10,000ms to 03:01:00 and does NOT sleep ~60s.
  const dir2 = makeTempDir();
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  const clock2 = makeFakeClock(Date.parse('2026-11-27T03:00:50.000Z'));
  const limiter2 = createRateLimiter({ nowMs: clock2.nowMs, sleepImpl: clock2.sleepImpl });
  let calls2 = 0;
  const bfExt = createTradeBackfill({
    dataDirectory: dir2,
    rateLimiter: limiter2,
    nowMs: clock2.nowMs,
    sleepImpl: clock2.sleepImpl,
    chunkWindowMs: 30_000,
    fetchImpl: async () => {
      calls2 += 1;
      return makeJsonResponse(
        [{ a: calls2, p: '96000', q: '0.01', T: todayStart + calls2 * 1000, m: false }],
        { headers: { 'x-mbx-used-weight-1m': calls2 === 1 ? '1800' : '20' } }
      );
    },
  });
  await bfExt.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: todayStart, to: todayStart + 59_000 });
  assert.deepEqual(clock2.sleeps, [10_000], 'must wait only 10s to next minute boundary, not ~60s');
});

test('9. Vision 404 negative cache falls back to REST immediately without retry wait', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const clock = makeFakeClock(Date.parse('2026-11-27T01:00:00.000Z'));
  let visionCalls = 0;
  let restCalls = 0;

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    vision404TtlMs: 15 * 60_000,
    fetchImpl: async (url) => {
      if (url.startsWith('https://data.binance.vision/')) {
        visionCalls += 1;
        return makeJsonResponse({}, { status: 404 });
      }
      restCalls += 1;
      const u = new URL(url);
      const s = Number(u.searchParams.get('startTime'));
      return makeJsonResponse([
        { a: restCalls, p: '95000', q: '0.1', T: s + 1000, m: false },
      ]);
    },
  });

  // 1st call: hits Vision -> 404 -> caches negative entry -> immediate REST fallback (0 sleeps)
  const r1 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-25T10:00:00.000Z'),
    to: Date.parse('2026-11-25T10:05:00.000Z'),
  });
  assert.equal(r1.state, 'completed');
  assert.equal(visionCalls, 1);
  assert.equal(restCalls, 1);
  assert.equal(clock.sleeps.length, 0);

  // Clear disk cache so 2nd call exercises Vision 404 in-memory negative cache directly
  fs.rmSync(path.join(dir, 'backfill-cache'), { recursive: true, force: true });

  // 2nd call within 15 min TTL: skips Vision completely and goes straight to REST
  clock.advance(5 * 60_000);
  const r2 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-25T08:00:00.000Z'),
    to: Date.parse('2026-11-25T08:05:00.000Z'),
  });
  assert.equal(r2.state, 'completed');
  assert.equal(visionCalls, 1, 'Vision must not be called while 404 negative cache is active');
  assert.equal(restCalls, 2);

  // Clear disk cache and advance past 15 min TTL: Vision is tried again
  fs.rmSync(path.join(dir, 'backfill-cache'), { recursive: true, force: true });
  clock.advance(11 * 60_000);
  const r3 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-25T06:00:00.000Z'),
    to: Date.parse('2026-11-25T06:05:00.000Z'),
  });
  assert.equal(r3.state, 'completed');
  assert.equal(visionCalls, 2, 'Vision should be retried after negative cache TTL expires');
  assert.equal(restCalls, 3);
});
