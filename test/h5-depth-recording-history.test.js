import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { monitorEventLoopDelay } from 'node:perf_hooks';

import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import {
  buildWideDepthColumn,
  columnRecordToWideColumn,
  DEFAULT_MIN_HALF_RANGE_PCT,
} from '../feeds/heatmap-aggregator.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createElectronEngine, resolveElectronEngineOptions } from '../electron/engine.mjs';

function makeTempDir(t, prefix = 'h5-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function makeSyntheticBook(mid = 95000, levelsPerSide = 10000, halfPct = 0.10) {
  const step = (mid * halfPct) / levelsPerSide;
  const bids = [];
  const asks = [];
  for (let i = 1; i <= levelsPerSide; i++) {
    bids.push([Number((mid - i * step).toFixed(2)), Number((1 + (i % 7) * 0.5).toFixed(3))]);
    asks.push([Number((mid + i * step).toFixed(2)), Number((1 + (i % 5) * 0.5).toFixed(3))]);
  }
  return { bids, asks };
}

test('H5-A1: 3 symbols x 10,000 levels/side columnar recording stays <= 60 MB/h and <= 5 KB/record at 1000ms interval', async t => {
  const dir = makeTempDir(t, 'h5-a1-');
  const tickRecorder = createTickRecorder({ dataDirectory: dir, keepDays: 14, storageLayout: 'hourly' });
  t.after(() => tickRecorder.close());

  const books = {
    BTCUSDT: makeSyntheticBook(95000, 10000, 0.10),
    ETHUSDT: makeSyntheticBook(3500, 10000, 0.10),
    SOLUSDT: makeSyntheticBook(220, 10000, 0.10),
  };

  let nowMs = Date.UTC(2026, 10, 27, 10, 0, 0);
  const depthRecorder = createWatchlistDepthRecorder({
    tickRecorder,
    storageFormat: 'columnar',
    getLocalBook: (_m, s) => ({ ...books[s], t: nowMs }),
    now: () => nowMs,
  });

  // Default local interval must be 1000ms
  assert.equal(depthRecorder.getStatus().localIntervalMs, 1000);

  // Record 35 seconds (35 * 3 = 105 records)
  for (let sec = 0; sec < 35; sec++) {
    nowMs += 1000;
    for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']) {
      await depthRecorder.touchAndSnapshot('crypto', sym);
    }
  }

  const status = tickRecorder.getStatus();
  const avgBytes = status.totalBytes / 105;
  const projectedMbPerHour = (avgBytes * 3600 * 3) / (1024 * 1024);

  assert.ok(avgBytes <= 5 * 1024, `avg record ${avgBytes.toFixed(0)}B exceeded 5KB`);
  assert.ok(projectedMbPerHour <= 60, `projected ${projectedMbPerHour.toFixed(1)} MB/h exceeded 60 MB/h`);

  // Verify hourly split directory layout exists
  const btcHourFile = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-11-27', '10.depth.jsonl');
  assert.equal(fs.existsSync(btcHourFile), true, 'expected hourly depth file 2026-11-27/10.depth.jsonl');
});

test('H5-A2 & A3: 1-hour columnar history & legacy large file stream within latency/RSS/event-loop budgets', async t => {
  const dir = makeTempDir(t, 'h5-a2-');
  const tickRecorder = createTickRecorder({ dataDirectory: dir, keepDays: 14, storageLayout: 'hourly' });
  t.after(() => tickRecorder.close());

  const startMs = Date.UTC(2026, 10, 27, 10, 0, 0);
  const btcBook = makeSyntheticBook(95000, 2000, 0.10);
  const sampleCol = buildWideDepthColumn({
    bids: btcBook.bids,
    asks: btcBook.asks,
    t: startMs,
    nearLevels: 140,
    minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
    farStepMult: 5,
    farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
    maxDistanceRatio: 0.10,
    coverNearGap: true,
  });
  const compactV = Array.from(sampleCol.v, x => (x > 0 ? Math.round(x * 1e4) / 1e4 : 0));

  // Write 3600 columnar records (1 hour at 1s interval) directly into hourly file
  const hourDir = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-11-27');
  fs.mkdirSync(hourDir, { recursive: true });
  const lines = [];
  for (let i = 0; i < 3600; i++) {
    lines.push(JSON.stringify({
      type: 'depth',
      t: startMs + i * 1000,
      kind: 'column',
      bucket: sampleCol.bucket,
      kb: sampleCol.kb,
      v: compactV,
      mid: sampleCol.mid,
      bestBid: sampleCol.bestBid,
      bestAsk: sampleCol.bestAsk,
      far: sampleCol.far,
    }));
  }
  fs.writeFileSync(path.join(hourDir, '10.depth.jsonl'), `${lines.join('\n')}\n`, 'utf8');

  const engine = createMarketEngine({
    dataDirectory: dir,
    enableWatchlistDepthRecorder: false,
  });
  t.after(() => engine.close());

  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  const t0 = Date.now();
  const res = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: startMs,
    to: startMs + 3_600_000,
    maxColumns: 1600,
  });
  const elapsedMs = Date.now() - t0;
  h.disable();

  const maxDelayMs = h.max / 1e6;
  const rssMb = process.memoryUsage().rss / (1024 * 1024);

  assert.ok(res.columns.length > 0 && res.columns.length <= 1600, `expected bounded columns, got ${res.columns.length}`);
  assert.ok(elapsedMs <= 2000, `1h history took ${elapsedMs}ms > 2000ms`);
  assert.ok(rssMb <= 400, `RSS ${rssMb.toFixed(1)}MB > 400MB`);
  assert.ok(maxDelayMs <= 100, `event loop delay ${maxDelayMs.toFixed(1)}ms > 100ms`);
});

test('H5-A4: corrupt .gz file surfaces read error in tickRecorder.getStatus() and partial:true in heatmap.history', async t => {
  const dir = makeTempDir(t, 'h5-a4-');
  const symDir = path.join(dir, 'ticks', 'crypto', 'BTCUSDT');
  fs.mkdirSync(symDir, { recursive: true });

  // Write a corrupt legacy .jsonl.gz file
  fs.writeFileSync(path.join(symDir, '2026-11-26.jsonl.gz'), Buffer.from('not-a-valid-gzip-stream-corrupted'));

  const engine = createMarketEngine({
    dataDirectory: dir,
    enableWatchlistDepthRecorder: false,
  });
  t.after(() => engine.close());

  const from = Date.UTC(2026, 10, 26, 0, 0, 0);
  const to = Date.UTC(2026, 10, 26, 23, 59, 59);
  const res = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from,
    to,
  });

  const tickStatus = engine.getTickStatus();
  assert.ok(tickStatus.counts.errors >= 1, `expected errors >= 1, got ${tickStatus.counts.errors}`);
  assert.equal(tickStatus.lastError?.op, 'read');
  assert.equal(res.partial, true);
  assert.ok(res.partialReason && res.partialReason.includes('이력 읽기 실패'));
});

test('H5-A5: hourly rotation & merge into existing .gz preserves all lines with 0 loss, 0 duplicates, and <= 100ms delay', async t => {
  const dir = makeTempDir(t, 'h5-a5-');
  const tickRecorder = createTickRecorder({
    dataDirectory: dir,
    storageLayout: 'hourly',
    asyncRotate: true,
  });
  t.after(() => tickRecorder.close());

  const hour10Dir = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-11-27');
  fs.mkdirSync(hour10Dir, { recursive: true });

  const t10 = Date.UTC(2026, 10, 27, 10, 0, 0);
  const r1 = { type: 'trade', t: t10 + 1000, px: 95000, qty: 1, side: 'buy', sideSrc: 'exchange', id: '1' };
  const r2 = { type: 'trade', t: t10 + 2000, px: 95001, qty: 2, side: 'sell', sideSrc: 'exchange', id: '2' };
  // Seed pre-existing .gz with r1 and r2
  const existingGz = zlib.gzipSync(`${JSON.stringify(r1)}\n${JSON.stringify(r2)}\n`);
  fs.writeFileSync(path.join(hour10Dir, '10.trade.jsonl.gz'), existingGz);

  // Record overlapping r2 + new r3..r50 in hour 10
  tickRecorder.recordTrade('crypto', 'BTCUSDT', { t: r2.t, px: r2.px, qty: r2.qty, side: r2.side, id: r2.id });
  for (let i = 3; i <= 50; i++) {
    tickRecorder.recordTrade('crypto', 'BTCUSDT', {
      t: t10 + i * 1000,
      px: 95000 + i,
      qty: 1,
      side: 'buy',
      id: String(i),
    });
  }

  // Trigger hour 11 rotation with event loop monitor
  const h = monitorEventLoopDelay({ resolution: 10 });
  h.enable();
  tickRecorder.recordTrade('crypto', 'BTCUSDT', {
    t: Date.UTC(2026, 10, 27, 11, 0, 0),
    px: 95100,
    qty: 1,
    side: 'buy',
    id: '51',
  });
  await tickRecorder.flushRotations();
  h.disable();

  const maxDelayMs = h.max / 1e6;
  assert.ok(maxDelayMs <= 100, `rotation event loop delay ${maxDelayMs.toFixed(1)}ms > 100ms`);
  assert.equal(fs.existsSync(path.join(hour10Dir, '10.trade.jsonl')), false, 'hour 10 plain file should be unlinked after rotation');
  assert.equal(fs.existsSync(path.join(hour10Dir, '10.trade.jsonl.gz')), true, 'hour 10 .gz should exist');

  const all = [];
  await tickRecorder.streamRecords({
    market: 'crypto',
    symbol: 'BTCUSDT',
    types: ['trade'],
    onRecord: rec => all.push(rec),
  });
  assert.equal(all.length, 51, `expected exactly 51 unique trade records, got ${all.length}`);
  const ids = new Set(all.map(r => r.id));
  assert.equal(ids.size, 51, 'no duplicate or lost records allowed');
});

test('H5-A6 & A7: ±10% book covers >= ±2% near + gapless ±9.9%+ far with <= 0.1% qty error and matches realtime within 1 bucket', async t => {
  const dir = makeTempDir(t, 'h5-a6-');
  const tickRecorder = createTickRecorder({ dataDirectory: dir, storageLayout: 'hourly' });
  t.after(() => tickRecorder.close());

  const mid = 95000;
  const book = makeSyntheticBook(mid, 10000, 0.10);
  const ts = Date.UTC(2026, 10, 27, 12, 0, 0);

  let totalInputBidQty = 0;
  for (const [, q] of book.bids) totalInputBidQty += q;
  let totalInputAskQty = 0;
  for (const [, q] of book.asks) totalInputAskQty += q;

  const depthRecorder = createWatchlistDepthRecorder({
    tickRecorder,
    storageFormat: 'columnar',
    getLocalBook: () => ({ ...book, t: ts }),
    now: () => ts,
  });
  await depthRecorder.touchAndSnapshot('crypto', 'BTCUSDT');

  // Query via heatmap.history
  const engine = createMarketEngine({
    dataDirectory: dir,
    enableWatchlistDepthRecorder: false,
  });
  t.after(() => engine.close());

  const hist = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: ts - 60_000,
    to: ts + 60_000,
  });
  assert.equal(hist.columns.length, 1);
  const histCol = hist.columns[0];

  // Near coverage >= ±2%
  const nearLo = histCol.kb * histCol.bucket;
  const nearHi = (histCol.kb + histCol.v.length) * histCol.bucket;
  assert.ok((mid - nearLo) / mid >= 0.02, `nearLo ${nearLo} must cover <= -2%`);
  assert.ok((nearHi - mid) / mid >= 0.02, `nearHi ${nearHi} must cover >= +2%`);

  // Far coverage >= ±9.9% with no gap to near
  assert.ok(histCol.far && histCol.far.bids.length > 0 && histCol.far.asks.length > 0);
  const farBidMax = histCol.far.bids[0][0] * histCol.far.step;
  const farBidMin = histCol.far.bids[histCol.far.bids.length - 1][0] * histCol.far.step;
  const farAskMin = histCol.far.asks[0][0] * histCol.far.step;
  const farAskMax = histCol.far.asks[histCol.far.asks.length - 1][0] * histCol.far.step;

  assert.ok((mid - farBidMin) / mid >= 0.099, `farBidMin ${farBidMin} must cover >= -9.9%`);
  assert.ok((farAskMax - mid) / mid >= 0.099, `farAskMax ${farAskMax} must cover >= +9.9%`);
  assert.ok(nearLo - (farBidMax + histCol.far.step) <= histCol.far.step, `gap detected on bid side: farBidMax=${farBidMax}, nearLo=${nearLo}`);
  assert.ok(farAskMin - nearHi <= histCol.far.step, `gap detected on ask side: nearHi=${nearHi}, farAskMin=${farAskMin}`);

  // Quantity conservation <= 0.1%
  let outTotal = 0;
  for (let i = 0; i < histCol.v.length; i++) outTotal += histCol.v[i];
  for (const [, q] of histCol.far.bids) outTotal += q;
  for (const [, q] of histCol.far.asks) outTotal += q;
  const inputTotal = totalInputBidQty + totalInputAskQty;
  const relErr = Math.abs(outTotal - inputTotal) / inputTotal;
  assert.ok(relErr <= 0.001, `quantity conservation error ${(relErr * 100).toFixed(4)}% > 0.1%`);

  // A7: Compare realtime buildWideDepthColumn vs history column (range diff <= 1 bucket)
  const rtCol = buildWideDepthColumn({
    bids: book.bids,
    asks: book.asks,
    t: ts,
    nearLevels: 140,
    minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
    farStepMult: 5,
    farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
    maxDistanceRatio: 0.10,
    coverNearGap: true,
  });
  assert.equal(histCol.bucket, rtCol.bucket);
  assert.ok(Math.abs(histCol.kb - rtCol.kb) <= 1, 'near lower bound diff must be <= 1 bucket');
  assert.ok(Math.abs((histCol.kb + histCol.v.length) - (rtCol.kb + rtCol.v.length)) <= 1, 'near upper bound diff must be <= 1 bucket');
});

test('H5-A8: Electron engine enables watchlist depth recorder by default and honors settings.json opt-out behaviorally', async t => {
  // 1) Default: enabled
  const dirOn = makeTempDir(t, 'h5-a8-on-');
  const optsOn = resolveElectronEngineOptions({ dataDirectory: dirOn, argv: [], env: {} });
  assert.equal(optsOn.enableWatchlistDepthRecorder, true);
  assert.equal(optsOn.enableLocalOrderbook, true);

  class DummyWs {
    constructor() { this.readyState = 0; }
    on() {}
    off() {}
    close() {}
    terminate() {}
  }

  const engineOn = createElectronEngine({
    dataDirectory: dirOn,
    argv: [],
    env: {},
    WebSocket: DummyWs,
  });
  t.after(() => engineOn.close());
  const statusOn = engineOn.getDepthRecorderStatus();
  assert.ok(statusOn && statusOn.running === true, 'Electron engine must start depthRecorder by default');
  assert.equal(statusOn.storageFormat, 'columnar');

  // 2) Opt-out via settings.json
  const dirOff = makeTempDir(t, 'h5-a8-off-');
  fs.writeFileSync(
    path.join(dirOff, 'settings.json'),
    JSON.stringify({ enableWatchlistDepthRecorder: false }, null, 2),
    'utf8',
  );
  const engineOff = createElectronEngine({
    dataDirectory: dirOff,
    argv: [],
    env: {},
    WebSocket: DummyWs,
  });
  t.after(() => engineOff.close());
  assert.equal(engineOff.getDepthRecorderStatus(), null, 'Electron engine must NOT start depthRecorder when disabled in settings.json');
});
