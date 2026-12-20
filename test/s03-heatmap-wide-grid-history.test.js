import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

import {
  buildWideDepthColumn,
  buildWideHeatmapBatch,
  resolveHeatmapBucket,
  snapNicePriceStep,
} from '../feeds/heatmap-aggregator.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createHeatmapWatchlist } from '../feeds/heatmap-watchlist.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { mountHeatmapPro } from '../src/heatmap-pro/index.js';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-s03-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeBinanceFuturesBook(mid = 52775) {
  const bids = [];
  const asks = [];
  // Dense near-mid levels at $0.10 tick (realistic Binance USDⓈ-M Futures)
  for (let i = 1; i <= 400; i++) {
    bids.push([Number((mid - i * 0.1).toFixed(1)), Number((0.4 + (i % 7) * 0.3).toFixed(2))]);
    asks.push([Number((mid + i * 0.1).toFixed(1)), Number((0.4 + (i % 6) * 0.35).toFixed(2))]);
  }
  // Wide levels across ±0.1% .. ±8% including clear liquidity walls at ±0.5%, ±1.2%, ±2.0%, ±5.5%
  for (let d = 50; d <= 4200; d += 20) {
    const isWall = d === 250 || d === 650 || d === 1050 || d === 2910;
    const qty = isWall ? 180 + (d % 40) : 8 + (d % 15);
    bids.push([Number((mid - d).toFixed(1)), qty]);
    asks.push([Number((mid + d).toFixed(1)), qty * 1.05]);
  }
  return { bids, asks };
}

test('S03-1: resolveHeatmapBucket guarantees >= ±2% near coverage with clean nice steps', () => {
  // BTCUSDT @ 52,775 with 0.1 exchange tick -> widens to $10 bucket (±1,400 = ±2.65%)
  const btcBucket = resolveHeatmapBucket(52775, 0.1, { minHalfRangePct: 0.02, nearLevels: 140 });
  assert.equal(btcBucket, 10);
  assert.ok((btcBucket * 140) / 52775 >= 0.02);

  // ETHUSDT @ 2,850 with 0.01 exchange tick -> widens to $0.5 bucket (±70 = ±2.46%)
  const ethBucket = resolveHeatmapBucket(2850, 0.01, { minHalfRangePct: 0.02, nearLevels: 140 });
  assert.equal(ethBucket, 0.5);
  assert.ok((ethBucket * 140) / 2850 >= 0.02);

  // SOXLUSDT @ 36.8 with 0.01 tick already covers ±1.40 (±3.80%) -> keeps 0.01
  const soxlBucket = resolveHeatmapBucket(36.8, 0.01, { minHalfRangePct: 0.02, nearLevels: 140 });
  assert.equal(soxlBucket, 0.01);

  assert.equal(snapNicePriceStep(7.54), 10);
  assert.equal(snapNicePriceStep(2.1), 2.5);
  assert.equal(snapNicePriceStep(0.38), 0.5);
});

test('S03-2: buildWideDepthColumn autoWide covers ±2% near + gapless ±10% far and guards legacy micro-tick dead zone', () => {
  const { bids, asks } = makeBinanceFuturesBook(52775);

  // 1) autoWide preset: wide $10 near grid covering ±2.65% + gapless far out to ±10%
  const wideCol = buildWideDepthColumn({
    bids,
    asks,
    t: 1_764_810_000_000,
    seq: 1,
    bucket: 0.1,
    autoWide: true,
  });
  assert.equal(wideCol.bucket, 10);
  assert.ok(wideCol.v instanceof Float32Array);
  assert.equal(wideCol.v.length, 281); // ±140 rows + center
  const nearSpanPct = ((wideCol.v.length * wideCol.bucket) / 2) / wideCol.mid;
  assert.ok(nearSpanPct >= 0.02, `expected >= 2% near half-span, got ${(nearSpanPct * 100).toFixed(2)}%`);
  assert.ok(wideCol.bestBid < wideCol.bestAsk);
  // Wall at mid - 650 (52,125 -> bucket 5212) must be inside near `v`
  const wallIdx = Math.floor(52125 / 10) - wideCol.kb;
  assert.ok(wideCol.v[wallIdx] >= 180, `expected near wall >= 180, got ${wideCol.v[wallIdx]}`);
  // Wall at mid + 2910 (55,685, +5.5%) must be inside `far.asks`
  assert.ok(wideCol.far.asks.some(([, q]) => q >= 180), 'expected +5.5% wall in far.asks');

  // 2) Legacy caller passing micro-tick 0.1 without coverNearGap: dead-zone guard preserves ±0.5%~±2% walls in far!
  const legacyCol = buildWideDepthColumn({
    bids,
    asks,
    t: 1_764_810_000_000,
    seq: 2,
    bucket: 0.1,
    nearLevels: 140,
  });
  assert.equal(legacyCol.bucket, 0.1);
  assert.ok(
    legacyCol.far.bids.some(([k, q]) => k * legacyCol.far.step > 52000 && q >= 180),
    'legacy micro-tick call must not drop ±1.2% liquidity wall in the dead zone',
  );
});

test('S03-3: depth-recorder autoGrid + warm ring buffer fills newly opened panel immediately & prunes on byte threshold', async t => {
  const dir = makeTempDir(t);
  let pruneCalls = 0;
  const baseRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => baseRecorder.close());
  const tickRecorder = {
    ...baseRecorder,
    prune() {
      pruneCalls += 1;
      return baseRecorder.prune();
    },
  };

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });
  let step = 0;
  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    autoGrid: true,
    minHalfRangePct: 0.02,
    maxCachedColumnsPerSymbol: 4,
    pruneBytesInterval: 4000, // low threshold to verify proactive byte-triggered pruning
    getLocalBook: (_market, symbol) => {
      if (symbol !== 'BTCUSDT') return null;
      step += 1;
      const { bids, asks } = makeBinanceFuturesBook(52775 + step * 5);
      return { bids, asks, t: 1_764_810_000_000 + step * 1000, synced: true };
    },
  });

  // Record 6 snapshots -> cache caps at 4 per symbol, byte-threshold prune fires
  let lastSnap = null;
  for (let i = 0; i < 6; i++) {
    lastSnap = await recorder.touchAndSnapshot('crypto', 'BTCUSDT');
  }

  assert.ok(lastSnap.far, 'touchAndSnapshot must preserve far summary');
  assert.ok(lastSnap.bids.length < 400, `autoGrid should compact raw 400+ levels, got ${lastSnap.bids.length}`);
  assert.ok(pruneCalls >= 1, `expected proactive byte-threshold prune, got ${pruneCalls}`);

  const status = recorder.getStatus();
  assert.equal(status.cachedSymbols, 1);
  assert.equal(status.cachedSnapshots, 4);
  assert.ok(status.writtenBytes > 0);

  // Instant panel fill from warm ring buffer (even with includeDisk: false)
  const warmHistory = recorder.getRecentHistory('crypto', 'BTCUSDT', { includeDisk: false });
  assert.equal(warmHistory.fromHistory, true);
  assert.equal(warmHistory.columns.length, 4);
  assert.equal(warmHistory.bucket, 10);
  assert.ok(warmHistory.columns[0].v.length === 281);

  // After clearing warm cache (simulating cold restart), falls back to disk immediately
  recorder.clearHistoryCache('crypto', 'BTCUSDT');
  const diskHistory = recorder.getRecentHistory('crypto', 'BTCUSDT');
  assert.equal(diskHistory.columns.length, 6);
  assert.equal(diskHistory.bucket, 10);
});

test('S03-4: orderbook-local enforces maxStoredLevels & maxStoredRangePct memory bounds and reports range coverage', async () => {
  const instances = [];
  class MockWs extends EventEmitter {
    constructor(url) { super(); this.url = url; instances.push(this); }
    send() {}
    close() {}
  }

  const bids = [];
  const asks = [];
  for (let i = 1; i <= 50; i++) {
    bids.push([String(10000 - i * 50), '2']);
    asks.push([String(10000 + i * 50), '2']);
  }

  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    snapshotIntervalMs: 0,
    maxStoredRangePct: 0.15,
    maxStoredLevels: 20,
    fetchImpl: async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      async json() { return { lastUpdateId: 100, bids, asks }; },
    }),
    WebSocketImpl: MockWs,
  });

  ob.start();
  instances[0].emit('open');
  await new Promise(r => setTimeout(r, 10));
  instances[0].emit('message', JSON.stringify({ U: 100, u: 101, pu: 99, b: [], a: [] }));

  const status = ob.getStatus();
  assert.equal(status.synced, true);
  assert.ok(status.bidCount <= 20, `expected bidCount <= 20, got ${status.bidCount}`);
  assert.ok(status.askCount <= 20, `expected askCount <= 20, got ${status.askCount}`);
  assert.ok(status.prunedLevels >= 60, `expected prunedLevels >= 60, got ${status.prunedLevels}`);
  assert.ok(status.bidRangePct <= 0.15 + 1e-6);
  assert.ok(status.askRangePct <= 0.15 + 1e-6);
  assert.equal(status.bestBid, 9950);
  assert.equal(status.bestAsk, 10050);
  assert.equal(status.spread, 100);
  ob.stop();
});

test('S03-5: heatmap-watchlist prunes stale dynamic symbols while preserving defaults and fires onChange', t => {
  const dir = makeTempDir(t);
  let clock = 10_000;
  const events = [];
  const wl = createHeatmapWatchlist({
    dataDirectory: dir,
    maxSymbols: 6,
    now: () => clock,
    onChange: ev => events.push(ev),
  });

  wl.touchSymbol('crypto', 'OLDUSDT');
  clock = 50_000;
  wl.touchSymbol('crypto', 'FRESHUSDT');

  clock = 60_000;
  const removed = wl.pruneStale(30_000);
  assert.deepEqual(removed, [{ market: 'crypto', symbol: 'OLDUSDT' }]);
  assert.equal(wl.hasSymbol('crypto', 'OLDUSDT'), false);
  assert.equal(wl.hasSymbol('crypto', 'FRESHUSDT'), true);
  assert.equal(wl.hasSymbol('crypto', 'BTCUSDT'), true);
  assert.equal(wl.getStats().dynamicCount, 1);
  assert.ok(events.some(e => e.type === 'touch' && e.added?.symbol === 'OLDUSDT'));
  assert.ok(events.some(e => e.type === 'prune' && e.removed.length === 1));
});

test('S03-6: buildWideHeatmapBatch output ingests cleanly into src/heatmap-pro mountHeatmapPro', () => {
  const records = [];
  const t0 = 1_764_810_000_000;
  for (let i = 0; i < 20; i++) {
    const mid = 52775 + Math.round(Math.sin(i / 4) * 35);
    const { bids, asks } = makeBinanceFuturesBook(mid);
    records.push({ type: 'depth', kind: 'snapshot', t: t0 + i * 2000, bids, asks });
    records.push({ type: 'trade', t: t0 + i * 2000 + 500, px: mid, qty: 12 + i, side: i % 2 === 0 ? 'buy' : 'sell' });
  }

  const batch = buildWideHeatmapBatch({
    records,
    nearLevels: 140,
    minHalfRangePct: 0.02,
    farRangePct: 0.10,
  });

  assert.equal(batch.bucket, 10);
  assert.equal(batch.columns.length, 20);
  assert.ok(batch.bubbles.length >= 10);
  assert.ok(batch.cvd.length >= 10);

  // Verify compatibility with S01's heatmap-pro adapter via minimal mock container
  const noop = () => {};
  const ctx2d = {
    save: noop, restore: noop, clearRect: noop, fillRect: noop, strokeRect: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop,
    fill: noop, stroke: noop, fillText: noop, setLineDash: noop, clip: noop, rect: noop,
    scale: noop, setTransform: noop, drawImage: noop, putImageData: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    measureText: txt => ({ width: String(txt).length * 7 }),
  };
  const makeCanvas = () => ({
    width: 900, height: 420, style: {},
    getContext: type => (type === '2d' ? ctx2d : null),
    addEventListener: noop, removeEventListener: noop,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 420 }),
  });
  const container = {
    clientWidth: 900, clientHeight: 420, style: {},
    appendChild: noop, removeChild: noop,
    ownerDocument: { createElement: () => makeCanvas() },
  };

  const mounted = mountHeatmapPro(container, { preferWebGL: false, bucket: batch.bucket });
  mounted.ingestEvent(batch);
  const metrics = mounted.getMetrics();
  assert.equal(metrics.snapshotCount, 20);
  assert.ok(metrics.nonZeroCells > 0, 'expected non-zero rasterized heatmap cells');
  mounted.destroy();
});
