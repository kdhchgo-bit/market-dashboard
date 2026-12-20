import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  buildWideDepthColumn,
  buildWideHeatmapBatch,
  buildHeatmapEventPayload,
  createTradeBubbleAggregator,
  serializeHeatmapEvent,
} from '../feeds/heatmap-aggregator.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createHeatmapWatchlist } from '../feeds/heatmap-watchlist.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-h1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeWideBinanceBook(mid = 52930) {
  const bids = [];
  const asks = [];
  // Near $0.10 tick levels
  for (let i = 1; i <= 250; i++) {
    bids.push([Number((mid - i * 0.1).toFixed(1)), Number((0.5 + (i % 7) * 0.3).toFixed(2))]);
    asks.push([Number((mid + i * 0.1).toFixed(1)), Number((0.5 + (i % 6) * 0.35).toFixed(2))]);
  }
  // Wide levels spanning ±0.1% .. ±8% with major walls at ±0.6%, ±1.5%, ±2.2%, ±5.5%
  for (let d = 30; d <= 4200; d += 15) {
    const isWall = d === 315 || d === 795 || d === 1170 || d === 2910;
    const qty = isWall ? 220 + (d % 50) : 10 + (d % 18);
    bids.push([Number((mid - d).toFixed(1)), qty]);
    asks.push([Number((mid + d).toFixed(1)), Number((qty * 1.08).toFixed(2))]);
  }
  return { bids, asks };
}

test('H1-1: depth-recorder runs at sub-second localIntervalMs even when fetchDepth fallback is also provided', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({
    dataDirectory: dir,
    defaults: [
      { market: 'crypto', symbol: 'BTCUSDT' },
      { market: 'us', symbol: 'AAPL' },
    ],
  });

  let restCalls = 0;
  let localCalls = 0;
  let ts = 1_764_810_000_000;
  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    autoGrid: true,
    localIntervalMs: 120,
    pruneIntervalMs: 60_000,
    getLocalBook: (market, symbol) => {
      if (market !== 'crypto') return null;
      localCalls += 1;
      ts += 250;
      const { bids, asks } = makeWideBinanceBook(52930 + (localCalls % 5) * 2);
      return { bids, asks, t: ts, synced: true };
    },
    fetchDepth: async () => {
      restCalls += 1;
      return { bids: [[220, 10]], asks: [[220.5, 12]], t: ts };
    },
  });
  t.after(() => recorder.stop());

  recorder.start();
  await new Promise(r => setTimeout(r, 420));
  recorder.stop();

  const status = recorder.getStatus();
  assert.equal(status.localIntervalMs, 120);
  assert.equal(status.effectiveIntervalMs, 120, 'effectiveIntervalMs must switch to sub-second localIntervalMs');
  assert.ok(localCalls >= 3, `expected >= 3 sub-second local polls, got ${localCalls}`);
  assert.equal(restCalls, 1, `REST fallback must stay rate-limit gated (expected 1 call, got ${restCalls})`);
});

test('H1-2: getRecentHistory merges earlier disk depth + warm RAM ring buffer + disk trades/CVD immediately', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });
  const t0 = 1_764_810_000_000;

  // Pre-seed 10 earlier depth snapshots + trades on disk (simulating prior collection before panel open)
  for (let i = 0; i < 10; i++) {
    const mid = 52900 + i * 3;
    const { bids, asks } = makeWideBinanceBook(mid);
    tickRecorder.recordDepth('crypto', 'BTCUSDT', {
      kind: 'snapshot',
      t: t0 + i * 500,
      bids,
      asks,
    });
    tickRecorder.recordTrade('crypto', 'BTCUSDT', {
      t: t0 + i * 500 + 100,
      px: mid,
      qty: 12 + i,
      side: i % 2 === 0 ? 'buy' : 'sell',
    });
  }

  // Now record 4 newer snapshots via depthRecorder with small RAM cap (3)
  let step = 0;
  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    autoGrid: true,
    maxCachedColumnsPerSymbol: 3,
    getLocalBook: () => {
      const idx = 10 + step;
      step += 1;
      const { bids, asks } = makeWideBinanceBook(52900 + idx * 3);
      return { bids, asks, t: t0 + idx * 500, synced: true };
    },
  });

  for (let i = 0; i < 4; i++) {
    await recorder.touchAndSnapshot('crypto', 'BTCUSDT');
  }

  // Warm-only cache is capped at 3
  const warmOnly = recorder.getRecentHistory('crypto', 'BTCUSDT', { includeDisk: false });
  assert.equal(warmOnly.columns.length, 3);

  // Full history merges all 10 disk + 4 newer = 14 snapshots AND includes trades/CVD
  const fullHistory = recorder.getRecentHistory('crypto', 'BTCUSDT', {
    includeDisk: true,
    resolutionMs: 500,
    bubbleBucketMs: 500,
  });
  assert.equal(fullHistory.columns.length, 14);
  assert.equal(fullHistory.bucket, 10);
  assert.ok(fullHistory.coverage.halfRangePct >= 0.02, `expected >= 2% half range, got ${fullHistory.coverage.halfRangePct}`);
  assert.equal(fullHistory.coverage.medianIntervalMs, 500);
  assert.ok(fullHistory.bubbles.length >= 10, `expected >= 10 trade bubbles, got ${fullHistory.bubbles.length}`);
  assert.ok(fullHistory.cvd.length >= 10, `expected >= 10 CVD points, got ${fullHistory.cvd.length}`);
});

test('H1-3: depth-recorder enforces maxCacheBytes memory cap and watchlist stale pruning on prune()', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  let clock = 10_000;
  const watchlistManager = createHeatmapWatchlist({
    dataDirectory: dir,
    maxIdleMs: 30_000,
    now: () => clock,
  });
  watchlistManager.touchSymbol('crypto', 'STALEUSDT');

  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    autoGrid: true,
    maxCacheBytes: 3000, // tight byte cap
    getLocalBook: (_m, s) => {
      const { bids, asks } = makeWideBinanceBook(52930);
      return { bids, asks, t: clock, synced: true, symbol: s };
    },
  });

  for (let i = 0; i < 6; i++) {
    clock += 1000;
    await recorder.touchAndSnapshot('crypto', 'BTCUSDT');
  }
  const st = recorder.getStatus();
  assert.ok(st.cachedBytes <= 3000 || st.cachedSnapshots === 1, `expected cachedBytes <= 3000, got ${st.cachedBytes}`);

  // Advance clock past maxIdleMs and verify start() prune cleans stale dynamic symbol
  clock += 40_000;
  recorder.start();
  recorder.stop();
  assert.equal(watchlistManager.hasSymbol('crypto', 'STALEUSDT'), false);
  assert.equal(watchlistManager.hasSymbol('crypto', 'BTCUSDT'), true);

  // removeSymbol removes dynamic symbol but protects default
  watchlistManager.touchSymbol('crypto', 'TEMPUSDT');
  assert.equal(watchlistManager.removeSymbol('crypto', 'TEMPUSDT'), true);
  assert.equal(watchlistManager.hasSymbol('crypto', 'TEMPUSDT'), false);
  assert.equal(watchlistManager.removeSymbol('crypto', 'BTCUSDT'), false);
});

test('H1-4: sub-second trade bubbles/CVD + buildHeatmapEventPayload + serializeHeatmapEvent produce clean JSON', () => {
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 10, bucketMs: 250 });
  agg.addTrade({ t: 1000, price: 52931, qty: 2.5, side: 'buy' });
  agg.addTrade({ t: 1120, price: 52934, qty: 1.5, side: 'buy' });
  agg.addTrade({ t: 1260, price: 52925, qty: 3.0, side: 'sell' });

  const bubbles = agg.getRecentBubbles();
  assert.equal(bubbles.length, 2);
  assert.equal(bubbles[0].t, 1000);
  assert.equal(bubbles[0].buyVol, 4.0);
  assert.equal(bubbles[1].t, 1250);
  assert.equal(bubbles[1].sellVol, 3.0);

  const t0 = 1_764_810_000_000;
  const { bids, asks } = makeWideBinanceBook(52930);
  const batch = buildWideHeatmapBatch({
    records: [
      { type: 'depth', kind: 'snapshot', t: t0, bids, asks },
      { type: 'depth', kind: 'snapshot', t: t0 + 500, bids, asks },
    ],
    trades: [
      { t: t0 + 100, px: 52931, qty: 5, side: 'buy' },
      { t: t0 + 600, px: 52928, qty: 3, side: 'sell' },
    ],
    resolutionMs: 500,
    bubbleBucketMs: 500,
  });

  const event = buildHeatmapEventPayload(batch, {
    market: 'crypto',
    symbol: 'BTCUSDT',
    period: 500,
    source: 'Binance USDⓈ-M',
  });
  const serialized = serializeHeatmapEvent(event);
  assert.equal(serialized.type, 'heatmap');
  assert.equal(serialized.fromHistory, true);
  assert.equal(serialized.bucket, 10);
  assert.ok(Array.isArray(serialized.columns[0].v));
  assert.equal(serialized.columns[0].v.length, 281);
  // Ensure JSON roundtrip has no NaN/object-wrapped TypedArray
  const parsed = JSON.parse(JSON.stringify(serialized));
  assert.ok(Array.isArray(parsed.columns[0].v));
});

test('H1-5: orderbook-local supports grouped getSnapshot({ bucket }) and emits immediate snapshot on sync', async () => {
  const instances = [];
  class MockWs extends EventEmitter {
    constructor(url) { super(); this.url = url; instances.push(this); }
    send() {}
    close() {}
  }

  const emitted = [];
  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 5000, // long interval to prove initial sync emits immediately
    onSnapshot: snap => emitted.push(snap),
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      async json() {
        return {
          lastUpdateId: 100,
          bids: [['52929.9', '2'], ['52925.1', '3'], ['52915.0', '4']],
          asks: [['52930.1', '5'], ['52934.9', '6'], ['52945.0', '7']],
        };
      },
    }),
    WebSocketImpl: MockWs,
  });

  ob.start();
  instances[0].emit('open');
  await new Promise(r => setTimeout(r, 15));
  instances[0].emit('message', JSON.stringify({ U: 100, u: 101, pu: 99, b: [], a: [] }));
  await new Promise(r => setTimeout(r, 15));

  assert.equal(ob.getStatus().maxStoredLevels, 10000);
  assert.ok(emitted.length >= 1, 'expected immediate snapshot emission on initial sync');

  const grouped = ob.getSnapshot({ bucket: 10 });
  assert.equal(grouped.bucket, 10);
  assert.deepEqual(grouped.bids, [[52920, 5], [52910, 4]]);
  assert.deepEqual(grouped.asks, [[52940, 11], [52950, 7]]);
  ob.stop();
});
