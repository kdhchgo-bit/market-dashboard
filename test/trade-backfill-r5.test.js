import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';

function makeTempDir(prefix = 'trade-backfill-r5-test-') {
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

test('R5-1. completed UTC day with partial .ranges.json prefers Vision ZIP and cleans chunk files', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-26';
  const dayFrom = Date.parse('2026-11-26T00:00:00.000Z');
  const dayTo = Date.parse('2026-11-26T23:59:59.999Z');
  const partialFrom = Date.parse('2026-11-26T23:00:00.000Z');

  // Seed partial chunk cache for 23:00..23:59:59.999
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.chunks.jsonl`),
    JSON.stringify({ time: (partialFrom + 1000) / 1000, price: 95000, qty: 0.1, side: 'ask', id: 2 }) + '\n'
  );
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.ranges.json`),
    JSON.stringify({ ranges: [{ from: partialFrom, to: dayTo, source: 'rest' }] })
  );

  const visionCsv = [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `1,94900,0.5,1,1,${dayFrom + 60_000},false`,
    `2,95000,0.1,2,2,${partialFrom + 1000},false`,
  ].join('\n');

  let visionCalls = 0;
  let restCalls = 0;
  const clock = makeFakeClock(Date.parse('2026-11-27T02:00:00.000Z'));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      if (url.startsWith('https://data.binance.vision/')) {
        visionCalls += 1;
        return makeZipResponse(visionCsv, `BTCUSDT-aggTrades-${dayStr}.csv`);
      }
      restCalls += 1;
      throw new Error(`Unexpected REST call: ${url}`);
    },
  });

  const res = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: dayFrom, to: dayTo });
  assert.equal(res.state, 'completed');
  assert.equal(visionCalls, 1);
  assert.equal(restCalls, 0);
  assert.deepEqual(res.ticks.map(t => t.id), [1, 2]);
  assert.ok(fs.existsSync(path.join(cacheDir, `${dayStr}.jsonl.gz`)), '.jsonl.gz should be created');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.chunks.jsonl`)), false, '.chunks.jsonl should be cleaned');
  assert.equal(fs.existsSync(path.join(cacheDir, `${dayStr}.ranges.json`)), false, '.ranges.json should be cleaned');

  // Second request hits .jsonl.gz directly with 0 network calls
  const res2 = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: dayFrom, to: dayTo });
  assert.equal(visionCalls, 1);
  assert.equal(restCalls, 0);
  assert.deepEqual(res2.ticks.map(t => t.id), [1, 2]);
});

test('R5-2. completed UTC day with partial .ranges.json falls back to REST on Vision 404 only for uncovered gap', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dayStr = '2026-11-26';
  const dayFrom = Date.parse('2026-11-26T22:00:00.000Z');
  const partialFrom = Date.parse('2026-11-26T23:00:00.000Z');
  const dayTo = Date.parse('2026-11-26T23:59:59.999Z');

  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.chunks.jsonl`),
    JSON.stringify({ time: (partialFrom + 1000) / 1000, price: 95100, qty: 0.2, side: 'bid', id: 20 }) + '\n'
  );
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.ranges.json`),
    JSON.stringify({ ranges: [{ from: partialFrom, to: dayTo, source: 'rest' }] })
  );

  let visionCalls = 0;
  const restRanges = [];
  const clock = makeFakeClock(Date.parse('2026-11-27T01:00:00.000Z'));

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      if (url.startsWith('https://data.binance.vision/')) {
        visionCalls += 1;
        return makeJsonResponse({}, { status: 404 });
      }
      const u = new URL(url);
      const s = Number(u.searchParams.get('startTime'));
      const e = Number(u.searchParams.get('endTime'));
      restRanges.push([s, e]);
      return makeJsonResponse([
        { a: 10, p: '95000', q: '0.1', T: dayFrom + 1000, m: false },
      ]);
    },
  });

  const res = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: dayFrom, to: dayTo });
  assert.equal(res.state, 'completed');
  assert.equal(visionCalls, 1);
  assert.ok(restRanges.length >= 1);
  for (const [, e] of restRanges) {
    assert.ok(e < partialFrom, 'REST must only fetch uncovered gap before partialFrom');
  }
  assert.deepEqual(res.ticks.map(t => t.id), [10, 20]);
});

test('R5-3. adaptive window expands in low-liquidity segments (<= 60m) and shrinks on high-liquidity', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const fromMs = Date.parse('2026-11-27T00:00:00.000Z');
  const toMs = Date.parse('2026-11-27T03:59:59.999Z'); // 4 hours = 240 minutes
  const clock = makeFakeClock(Date.parse('2026-11-27T05:00:00.000Z'));

  const windows = [];
  let seqId = 1;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const s = Number(u.searchParams.get('startTime'));
      const e = Number(u.searchParams.get('endTime'));
      windows.push({ s, e, spanMs: e - s + 1 });
      seqId += 1;
      return makeJsonResponse([
        { a: seqId, p: '95000', q: '0.01', T: Math.floor((s + e) / 2), m: false },
      ]);
    },
  });

  const res = await bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: fromMs, to: toMs });
  assert.equal(res.state, 'completed');
  // Without adaptive expansion, 240m / 10m = 24 windows. With 10 -> 10 -> 20 -> 40 -> 60 -> 60 -> 40 -> 7 windows.
  assert.ok(windows.length <= 10, `expected <= 10 windows for 4h low-liquidity, got ${windows.length}`);
  assert.equal(windows[0].spanMs, 10 * 60_000);
  assert.equal(windows[1].spanMs, 10 * 60_000);
  assert.equal(windows[2].spanMs, 20 * 60_000);
  assert.equal(windows[3].spanMs, 40 * 60_000);
  assert.equal(windows[4].spanMs, 60 * 60_000);
  for (const w of windows) {
    assert.ok(w.e - w.s < 60 * 60_000, 'endTime - startTime must stay strictly under 1 hour');
  }
  for (let i = 1; i < windows.length; i++) {
    assert.equal(windows[i].e + 1, windows[i - 1].s, 'windows must remain contiguous backwards');
  }

  // Verify shrink on high-liquidity (5+ pages resets window back to 10m)
  const dir2 = makeTempDir();
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  const clock2 = makeFakeClock(Date.parse('2026-11-27T05:00:00.000Z'));
  const highWindowStartTimes = [];
  let pageInBurst = 0;
  let burstDone = false;

  const bf2 = createTradeBackfill({
    dataDirectory: dir2,
    nowMs: clock2.nowMs,
    sleepImpl: clock2.sleepImpl,
    fetchImpl: async (url) => {
      const u = new URL(url);
      const startTime = u.searchParams.get('startTime');
      const endTime = u.searchParams.get('endTime');
      if (startTime != null && endTime != null) {
        const s = Number(startTime);
        const e = Number(endTime);
        highWindowStartTimes.push({ s, e, spanMs: e - s + 1 });
        // On the 4th window (expanded to 40m), trigger a 5-page burst
        if (highWindowStartTimes.length === 4 && !burstDone) {
          pageInBurst = 1;
          return makeJsonResponse(
            Array.from({ length: 1000 }, (_, i) => ({
              a: 10000 + i,
              p: '95000',
              q: '0.01',
              T: s + i,
              m: false,
            }))
          );
        }
        return makeJsonResponse([{ a: highWindowStartTimes.length, p: '95000', q: '0.01', T: s + 100, m: false }]);
      }
      // fromId pagination for the burst window
      pageInBurst += 1;
      if (pageInBurst < 5) {
        return makeJsonResponse(
          Array.from({ length: 1000 }, (_, i) => ({
            a: pageInBurst * 10000 + i,
            p: '95000',
            q: '0.01',
            T: fromMs + 1000 + i,
            m: false,
          }))
        );
      }
      burstDone = true;
      return makeJsonResponse([{ a: 999999, p: '95000', q: '0.01', T: fromMs + 2000, m: false }]);
    },
  });

  await bf2.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-11-27T00:00:00.000Z'),
    to: Date.parse('2026-11-27T01:49:59.999Z'),
  });
  assert.equal(highWindowStartTimes[3].spanMs, 40 * 60_000, '4th window expanded to 40m');
  assert.equal(highWindowStartTimes[4].spanMs, 10 * 60_000, '5th window shrank back to 10m after 5-page burst');
});
