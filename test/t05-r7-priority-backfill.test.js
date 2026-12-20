import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createMarketFeed } from '../src/market-data.js';
import { createChartInteractions } from '../src/chart-interactions.js';

function createFakeChartBus() {
  const listeners = new Map();
  return {
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    emit(event, payload) {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    timeScale() {
      return {
        getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
        getVisibleRange: () => ({ from: 0, to: 10 }),
      };
    },
    priceScale() {
      return { options: () => ({ mode: 'linear', autoScale: true }) };
    },
  };
}

test('T05-R7-1: chart pan/zoom triggers onViewportChange and after 400ms settle re-requests visibleFrom/visibleTo', async () => {
  const chart = createFakeChartBus();
  const bars = Array.from({ length: 120 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 50000,
    high: 50010,
    low: 49990,
    close: 50005,
    volume: 10,
  }));

  // Simulate viewport moving from [100..119] (already complete) to [20..35] (lacking footprints)
  let currentVis = { from: 100, to: 119 };
  const completeTimes = new Set(bars.slice(100).map(b => b.time));
  const requestedPayloads = [];
  let settleTimer = null;

  // Wire createChartInteractions -> 400ms settle -> visibleFrom/visibleTo request via createMarketFeed
  const feed = createMarketFeed({
    client: {
      backfillFootprint(params) {
        requestedPayloads.push(params);
        return Promise.resolve({ state: 'completed', progress: 1, bars: [] });
      },
      cancelBackfill() {
        return Promise.resolve({ cancelled: true });
      },
    },
    useEngineFootprint: true,
    shouldBackfill: () => false,
  });
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });

  const interactions = createChartInteractions({
    chart,
    getChart: () => chart,
    onViewportChange: () => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        const lacking = bars
          .slice(Math.max(0, Math.floor(currentVis.from)), Math.max(0, Math.ceil(currentVis.to) + 1))
          .filter(b => !completeTimes.has(b.time));
        if (!lacking.length) return;
        const fromIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(currentVis.from)));
        const toIdx = Math.max(0, Math.min(bars.length - 1, Math.ceil(currentVis.to)));
        void feed.requestBackfill({
          from: bars[0].time,
          to: bars.at(-1).time + 60,
          visibleFrom: bars[fromIdx].time,
          visibleTo: bars[toIdx].time + 60,
        });
      }, 400);
    },
  });

  // Pan within already-complete bars: should NOT trigger backfill
  chart.emit('pan');
  await new Promise(r => setTimeout(r, 450));
  assert.equal(requestedPayloads.length, 0, 'Complete visible range must not trigger backfill');

  // Pan to past bars [20..35] lacking footprint: rapid pan events coalesce into one request after 400ms
  currentVis = { from: 50, to: 65 };
  chart.emit('pan');
  await new Promise(r => setTimeout(r, 150));
  currentVis = { from: 20, to: 35 };
  chart.emit('pan');
  await new Promise(r => setTimeout(r, 150));
  assert.equal(requestedPayloads.length, 0, 'Must wait for 400ms settle before requesting');

  await new Promise(r => setTimeout(r, 320));
  assert.equal(requestedPayloads.length, 1, 'Must issue exactly one backfill request after 400ms settle');
  assert.equal(requestedPayloads[0].visibleFrom, bars[20].time);
  assert.equal(requestedPayloads[0].visibleTo, bars[35].time + 60);

  // Zoom to [10..25]: triggers a second request with updated visibleFrom/visibleTo
  currentVis = { from: 10, to: 25 };
  chart.emit('zoom');
  await new Promise(r => setTimeout(r, 450));
  assert.equal(requestedPayloads.length, 2, 'Zoom to new lacking range must re-request visibleFrom/visibleTo');
  assert.equal(requestedPayloads[1].visibleFrom, bars[10].time);
  assert.equal(requestedPayloads[1].visibleTo, bars[25].time + 60);

  interactions.destroy();
  feed.stop();
});

test('T05-R7-2: chart-workspace requestViewportBackfill supports visibleLogicalRange and pan/zoom wiring', () => {
  const src = fs.readFileSync(path.resolve('src/chart-workspace.js'), 'utf8');
  assert.match(
    src,
    /function requestViewportBackfill[\s\S]*?visibleLogicalRange\?\.\(\)\s*\?\?\s*ts\?\.visibleRange\?\.\(\)/,
    'requestViewportBackfill must check visibleLogicalRange() before visibleRange()',
  );
  assert.match(
    src,
    /shouldCancelEngineBackfill:\s*\(\{\s*market,\s*symbol\s*\}\s*=\s*\{\}\)\s*=>\s*!hasOtherFootprintCell/,
    'createMarketFeed must guard engine backfill cancellation against sibling footprint cells',
  );
});

test('T05-R7-3: repeated pans during backfill reprioritize in place without aborting or re-reading today .chunks.jsonl', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-r7-cache-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const now = Date.now();
  const todayUtc = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(`${todayUtc}T00:00:00.000Z`);
  const toMs = Math.min(now - 60_000, dayStart + 6 * 3600_000);
  const fromMs = Math.max(dayStart, toMs - 3 * 3600_000);

  // Seed today UTC partial chunk cache in the middle [fromMs + 60m, fromMs + 120m]
  const cachedFrom = fromMs + 60 * 60_000;
  const cachedTo = fromMs + 120 * 60_000;
  const cacheDir = path.join(tmpDir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    const tMs = cachedFrom + Math.floor((i / 2000) * (cachedTo - cachedFrom));
    lines.push(JSON.stringify({ time: tMs / 1000, price: 50000 + (i % 10), qty: 0.2, side: i % 2 ? 'ask' : 'bid', id: 500000 + i }));
  }
  fs.writeFileSync(path.join(cacheDir, `${todayUtc}.chunks.jsonl`), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(cacheDir, `${todayUtc}.ranges.json`), JSON.stringify([{ from: cachedFrom, to: cachedTo, source: 'rest' }]));

  let chunkReadCount = 0;
  const origCreateReadStream = fs.createReadStream;
  fs.createReadStream = function(p, ...args) {
    if (String(p).endsWith('.chunks.jsonl')) chunkReadCount += 1;
    return origCreateReadStream.call(this, p, ...args);
  };
  t.after(() => { fs.createReadStream = origCreateReadStream; });

  const restWindows = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    const st = Number(u.searchParams.get('startTime') || fromMs);
    const et = Number(u.searchParams.get('endTime') || (st + 60_000));
    restWindows.push([st, et]);
    await new Promise((r, rej) => {
      const timer = setTimeout(r, 15);
      opts?.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        rej(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'x-mbx-used-weight-1m': '20' }),
      json: async () => [{ a: Math.floor(st / 1000), p: '50000', q: '0.5', T: Math.floor((st + et) / 2), m: false }],
    };
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const engine = createMarketEngine({ dataDirectory: tmpDir, enableWatchlistPrefill: false, depthRecorderStartDelayMs: 60_000_000 });
  t.after(async () => { await engine.close(); });

  // Pan 4 times while backfill is in flight (including a window splitting today into 3 parts)
  const panPromises = [];
  let abortErrors = 0;
  for (let p = 0; p < 4; p++) {
    const vFrom = fromMs + p * 10 * 60_000;
    const vTo = vFrom + 10 * 60_000;
    const pr = engine.call('footprint.backfill', {
      market: 'crypto',
      symbol: 'BTCUSDT',
      interval: '1m',
      from: Math.floor(fromMs / 1000),
      to: Math.floor(toMs / 1000),
      visibleFrom: Math.floor(vFrom / 1000),
      visibleTo: Math.floor(vTo / 1000),
    }).catch(err => {
      if (err?.name === 'AbortError' || err?.code === 'ABORTED') abortErrors += 1;
      else throw err;
    });
    panPromises.push(pr);
    await new Promise(r => setTimeout(r, 20));
  }

  const results = await Promise.all(panPromises);
  assert.equal(abortErrors, 0, 'Coalesced pan reprioritizations must not abort in-flight backfill');
  assert.equal(chunkReadCount, 1, `Today .chunks.jsonl must be read at most once across coalesced pans, got ${chunkReadCount}`);
  for (const res of results) {
    assert.equal(res?.state, 'completed');
  }

  // Verify skipCachedRanges on tradeBackfill.backfill directly when cache is already loaded
  const tb = createTradeBackfill({
    dataDirectory: tmpDir,
    fetchImpl: globalThis.fetch,
    nowMs: () => now,
  });
  chunkReadCount = 0;
  const skippedRes = await tb.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: cachedFrom,
    to: cachedTo,
    retainTicks: false,
    skipCachedRanges: [{ from: cachedFrom, to: cachedTo }],
  });
  assert.equal(skippedRes.state, 'completed');
  assert.equal(chunkReadCount, 0, 'skipCachedRanges must skip re-reading today .chunks.jsonl from disk');
});

test('T05-R7-4: split-screen same-symbol cells coalesce without cancelling each other and guard engine cancel', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't05-r7-split-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const now = Date.now();
  const todayUtc = new Date(now).toISOString().slice(0, 10);
  const dayStart = Date.parse(`${todayUtc}T00:00:00.000Z`);
  const toMs = Math.min(now - 60_000, dayStart + 4 * 3600_000);
  const cellBFrom = Math.max(dayStart, toMs - 20 * 60_000);
  const cellAFrom = Math.max(dayStart, toMs - 60 * 60_000);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = new URL(String(url));
    const st = Number(u.searchParams.get('startTime') || cellAFrom);
    const et = Number(u.searchParams.get('endTime') || (st + 60_000));
    await new Promise((r, rej) => {
      const timer = setTimeout(r, 20);
      opts?.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        rej(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'x-mbx-used-weight-1m': '20' }),
      json: async () => [{ a: Math.floor(st / 1000), p: '50000', q: '0.5', T: Math.floor((st + et) / 2), m: false }],
    };
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const engine = createMarketEngine({ dataDirectory: tmpDir, enableWatchlistPrefill: false, depthRecorderStartDelayMs: 60_000_000 });
  t.after(async () => { await engine.close(); });

  // Cell A (5m, wider range) and Cell B (1m, narrower range) on same symbol BTCUSDT
  const ctrlA = new AbortController();
  const ctrlB = new AbortController();
  let cellBAborted = false;

  const pB = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: Math.floor(cellBFrom / 1000),
    to: Math.floor(toMs / 1000),
    visibleFrom: Math.floor(cellBFrom / 1000),
    visibleTo: Math.floor(toMs / 1000),
  }, { signal: ctrlB.signal }).catch(err => {
    if (err?.name === 'AbortError' || err?.code === 'ABORTED') cellBAborted = true;
    else throw err;
  });

  await new Promise(r => setTimeout(r, 15));

  const pA = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '5m',
    from: Math.floor(cellAFrom / 1000),
    to: Math.floor(toMs / 1000),
    visibleFrom: Math.floor(cellAFrom / 1000),
    visibleTo: Math.floor((cellAFrom + 15 * 60_000) / 1000),
  }, { signal: ctrlA.signal });

  // Now Cell A aborts its own signal (e.g. switched symbol in split screen) while Cell B is still active!
  await new Promise(r => setTimeout(r, 15));
  ctrlA.abort();
  await assert.rejects(pA, err => err?.name === 'AbortError' || err?.code === 'ABORTED');

  // Cell B must NOT be aborted and must complete cleanly!
  const resB = await pB;
  assert.equal(cellBAborted, false, 'Aborting Cell A must NOT abort Cell B on the same symbol');
  assert.equal(resB?.state, 'completed', 'Cell B backfill must complete cleanly');

  // Client-level createMarketFeed guard: shouldCancelEngineBackfill returning false skips client.cancelBackfill
  const cancelCalls = [];
  let siblingActive = true;
  const feedA = createMarketFeed({
    client: {
      backfillFootprint: () => new Promise(() => {}),
      cancelBackfill: params => { cancelCalls.push(params); return Promise.resolve({ cancelled: true }); },
    },
    useEngineFootprint: true,
    shouldBackfill: () => false,
    shouldCancelEngineBackfill: () => !siblingActive,
  });
  feedA.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  void feedA.requestBackfill({ from: Math.floor(cellBFrom / 1000), to: Math.floor(toMs / 1000) }).catch(() => {});
  feedA.select({ exchange: 'crypto', symbol: 'ETHUSDT', interval: '1m' });
  assert.equal(cancelCalls.length, 0, 'Switching Cell A symbol while Cell B uses BTCUSDT must not call client.cancelBackfill');

  siblingActive = false;
  feedA.stop();
  assert.equal(cancelCalls.length, 1, 'Stopping last cell using symbol must call client.cancelBackfill');
});

test('T05-R7-5: createMarketFeed starts reprioritized RPC before aborting previous scope', async () => {
  const events = [];
  const feed = createMarketFeed({
    client: {
      backfillFootprint(params, { signal }) {
        const tag = `rpc:${params.visibleFrom}`;
        events.push(`start:${tag}`);
        signal?.addEventListener('abort', () => events.push(`abort:${tag}`), { once: true });
        return new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
          if (params.visibleFrom === 1700001000) {
            setTimeout(() => resolve({ state: 'completed', progress: 1, bars: [] }), 10);
          }
        });
      },
      cancelBackfill: () => Promise.resolve({ cancelled: true }),
    },
    useEngineFootprint: true,
    shouldBackfill: () => false,
  });

  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  const p1 = feed.requestBackfill({ from: 1700000000, to: 1700003600, visibleFrom: 1700002000, visibleTo: 1700003600 }).catch(() => {});
  const p2 = feed.requestBackfill({ from: 1700000000, to: 1700003600, visibleFrom: 1700001000, visibleTo: 1700002000 });
  await Promise.all([p1, p2]);

  const idxStart2 = events.indexOf('start:rpc:1700001000');
  const idxAbort1 = events.indexOf('abort:rpc:1700002000');
  assert.ok(idxStart2 !== -1 && idxAbort1 !== -1, `Expected both start2 and abort1 in ${JSON.stringify(events)}`);
  assert.ok(idxStart2 < idxAbort1, `New RPC must start before previous scope aborts; got ${JSON.stringify(events)}`);
  feed.stop();
});
