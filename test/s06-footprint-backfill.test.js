import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';
import {
  createRateLimiter,
  createTradeBackfill,
  SPOT_WEIGHT_PER_REQUEST,
  WEIGHT_PER_REQUEST,
} from '../feeds/trade-backfill.mjs';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createMarketFeed } from '../src/market-data.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 's06-backfill-'));
}

function makeZipResponse(csvText, fileName) {
  const zipped = zipSync({ [fileName]: Buffer.from(csvText, 'utf8') });
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    async arrayBuffer() {
      return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
    },
  };
}

test('S06-1: Binance Vision monthly ZIP prefetches completed prior month (>=3 days) into daily disk caches', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T00:30:00.000Z');
  const fromMs = Date.parse('2026-11-10T00:00:00.000Z');
  const toMs = Date.parse('2026-11-12T23:59:59.000Z');

  const csvRows = [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `1,90000,1.2,1,1,${Date.parse('2026-11-10T10:00:00.000Z')},false`,
    `2,90100,0.8,2,2,${Date.parse('2026-11-11T11:00:00.000Z')},true`,
    `3,90200,1.5,3,3,${Date.parse('2026-11-12T12:00:00.000Z')},false`,
  ].join('\n');

  const urls = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    fetchImpl: async (url) => {
      const href = String(url);
      urls.push(href);
      if (href.includes('/monthly/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-11.zip')) {
        return makeZipResponse(csvRows, 'BTCUSDT-aggTrades-2026-11.csv');
      }
      return { ok: false, status: 404, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0); } };
    },
  });

  const res1 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
  });

  assert.equal(res1.state, 'completed');
  assert.equal(res1.ticks.length, 3);
  assert.equal(urls.length, 1, 'monthly Vision ZIP should fulfill all 3 days in 1 HTTP call');
  assert.ok(urls[0].includes('/monthly/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-11.zip'));

  // Second run (simulated restart) must hit disk cache with 0 network calls
  const res2 = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
  });
  assert.equal(res2.state, 'completed');
  assert.equal(res2.ticks.length, 3);
  assert.equal(urls.length, 1, 'cached daily files from monthly ZIP must prevent any further HTTP requests');
});

test('S06-2: Cache-first pre-pass emits cached days immediately before today REST rate limit, and readCachedTicks seeds restart', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T00:30:00.000Z');
  const yDayFrom = Date.parse('2026-12-03T23:50:00.000Z');
  const todayTo = Date.parse('2026-12-04T00:10:00.000Z');

  // Seed yesterday's daily cache via Vision first
  const yCsv = `10,95000,2.0,10,10,${Date.parse('2026-12-03T23:55:00.000Z')},false\n`;
  const bfSeed = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    fetchImpl: async (url) => {
      if (String(url).includes('2026-12-03.zip')) {
        return makeZipResponse(yCsv, 'BTCUSDT-aggTrades-2026-12-03.csv');
      }
      return { ok: true, status: 200, headers: new Headers(), async json() { return []; } };
    },
  });
  await bfSeed.backfill({ market: 'crypto', symbol: 'BTCUSDT', from: yDayFrom, to: Date.parse('2026-12-03T23:59:59.000Z') });

  // Now simulate restart: readCachedTicks returns yesterday's cached ticks with 0 network calls
  const bfRestart = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    fetchImpl: async () => { throw new Error('network should not be called by readCachedTicks'); },
  });
  const cached = await bfRestart.readCachedTicks({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: yDayFrom,
    to: todayTo,
  });
  assert.equal(cached.ticks.length, 1);
  assert.equal(cached.ticks[0].price, 95000);

  // During full backfill spanning yesterday (cached) + today (REST), cached ticks must be emitted BEFORE first REST call
  const eventsOrder = [];
  const bf2 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    fetchImpl: async () => {
      eventsOrder.push('rest_fetch');
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: 20, p: '95100', q: '1.0', T: Date.parse('2026-12-04T00:05:00.000Z'), m: true }];
        },
      };
    },
  });
  await bf2.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: yDayFrom,
    to: todayTo,
    retainTicks: false,
    onTicks: (batch) => {
      for (const tk of batch) eventsOrder.push(`tick:${tk.id}`);
    },
  });
  assert.ok(eventsOrder.indexOf('tick:10') >= 0, 'cached tick must be emitted');
  assert.ok(eventsOrder.indexOf('rest_fetch') >= 0, 'REST fetch must run for today');
  assert.ok(eventsOrder.indexOf('tick:10') < eventsOrder.indexOf('rest_fetch'), 'cached tick must be emitted BEFORE REST fetch');
});

test('S06-3: Spot uses lower request weight (4 vs 20) and status reports phase, etaMs, and retryAfterMs', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(WEIGHT_PER_REQUEST, 20);
  assert.equal(SPOT_WEIGHT_PER_REQUEST, 4);

  let now = Date.parse('2026-12-04T01:00:00.000Z');
  const acquiredWeights = [];
  const baseLimiter = createRateLimiter({
    nowMs: () => now,
    sleepImpl: async (ms) => { now += ms; },
    maxWeightPerMinute: 1800,
  });
  const spyLimiter = {
    acquireWeight: (w, sig, pause, onWait) => {
      acquiredWeights.push(w);
      return baseLimiter.acquireWeight(w, sig, pause, onWait);
    },
    updateServerWeight: (h) => baseLimiter.updateServerWeight(h),
  };

  const progressEvents = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    rateLimiter: spyLimiter,
    nowMs: () => now,
    sleepImpl: async (ms) => { now += ms; },
    fetchImpl: async () => {
      now += 150;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: 1, p: '95000', q: '0.5', T: now - 5000, m: false }];
        },
      };
    },
  });

  await bf.backfill({
    market: 'spot',
    symbol: 'BTCUSDT',
    from: Date.parse('2026-12-04T00:00:00.000Z'),
    to: Date.parse('2026-12-04T00:25:00.000Z'),
    onProgress: (st) => progressEvents.push(st),
  });

  assert.ok(acquiredWeights.length > 0 && acquiredWeights.every(w => w === 4), 'spot REST calls must use weight 4');
  assert.ok(progressEvents.some(e => e.phase === 'rest'), 'progress must include phase');
  assert.equal(progressEvents.at(-1).phase, 'done');
  assert.equal(progressEvents.at(-1).etaMs, 0);
});

test('S06-4: Row setting changes reaggregate from raw tick resolution without re-fetching network data and preserve totals/delta', async (t) => {
  const proc = createFootprintProcessor({ market: 'crypto', interval: '1m', tickSize: 0.1 });
  const baseTime = 1_764_000_000;
  const ticks = [
    { time: baseTime + 1, price: 53000.1, qty: 2, side: 'ask', id: 1 },
    { time: baseTime + 2, price: 53005.4, qty: 3, side: 'bid', id: 2 },
    { time: baseTime + 3, price: 53012.8, qty: 5, side: 'ask', id: 3 },
    { time: baseTime + 4, price: 53024.9, qty: 1, side: 'bid', id: 4 },
    { time: baseTime + 5, price: 53048.2, qty: 4, side: 'ask', id: 5 },
  ];
  const initialBars = proc.mergeHistoricalTicks(ticks);
  assert.equal(initialBars.length, 1);
  const totalVol0 = initialBars[0].cells.reduce((s, c) => s + c.bidVol + c.askVol, 0);
  const delta0 = initialBars[0].delta;

  // Coarse rowSize = 25
  const coarse = proc.reaggregateRows({ rowSize: 25 });
  assert.equal(coarse.length, 1);
  assert.equal(coarse[0].rowSize, 25);
  assert.equal(coarse[0].cells.reduce((s, c) => s + c.bidVol + c.askVol, 0), totalVol0);
  assert.equal(coarse[0].delta, delta0);

  // Fine rowSize = 5 (finer than coarse 25 — requires raw tick preservation!)
  const fine = proc.reaggregateRows({ rowSize: 5 });
  assert.equal(fine.length, 1);
  assert.equal(fine[0].rowSize, 5);
  assert.ok(fine[0].cells.length > coarse[0].cells.length, 'finer rowSize must restore more price levels from raw ticks');
  assert.equal(fine[0].cells.reduce((s, c) => s + c.bidVol + c.askVol, 0), totalVol0);
  assert.equal(fine[0].delta, delta0);

  // Engine footprint.reaggregate with rowSize + market-data reaggregateFootprint
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = createMarketEngine({ dataDirectory: dir });
  t.after(() => engine.close());

  let lastFootprints = [];
  const statuses = [];
  const feed = createMarketFeed({
    useEngineFootprint: true,
    client: {
      call: (m, p) => engine.call(m, p),
      backfillFootprint: async () => ({ state: 'completed', progress: 1, etaMs: 0, bars: fine }),
    },
    onFootprints: (bars) => { lastFootprints = bars; },
    onStatus: (s) => statuses.push(s),
  });
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(lastFootprints.length, 1);
  feed.stop();
});
