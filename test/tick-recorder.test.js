import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createTickRecorder,
  DEFAULT_WATCHLIST,
  DEFAULT_KEEP_DAYS,
  DEFAULT_MAX_BYTES,
} from '../feeds/tick-recorder.mjs';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-tick-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('recordTrade and replayOrderflow match live createFootprintProcessor 100%', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const baseMs = Date.UTC(2026, 10, 27, 1, 0, 0);
  const fixture = [
    { t: baseMs + 2_000, px: 95000, qty: 1.5, side: 'ask', id: 't1' },
    { t: baseMs + 10_000, px: 95000, qty: 0.8, side: 'bid', id: 't2' },
    { t: baseMs + 25_000, px: 95010, qty: 2.2, side: 'ask', id: 't3' },
    { t: baseMs + 65_000, px: 95020, qty: 1.1, side: 'ask', id: 't4' },
    { t: baseMs + 75_000, px: 95010, qty: 3.0, side: 'bid', id: 't5' },
    { t: baseMs + 95_000, px: 95015, qty: 0.5, side: 'ask', id: 't6' },
  ];

  const liveFp = createFootprintProcessor({
    market: 'crypto',
    interval: '1m',
    tickSize: 5,
  });

  for (const trade of fixture) {
    assert.equal(recorder.recordTrade('crypto', 'BTCUSDT', trade), true);
    liveFp.addPrint({
      time: Math.floor(trade.t / 1000),
      price: trade.px,
      qty: trade.qty,
      side: trade.side,
      id: trade.id,
      tickSize: 5,
    });
  }

  const replayed = recorder.replayOrderflow({
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    tickSize: 5,
  });

  assert.equal(replayed.footprintBars.length, 2);
  assert.deepEqual(replayed.footprintBars, liveFp.getFootprints());
});

test('daily rotation (.jsonl -> .jsonl.gz), keepDays pruning, and maxBytes eviction', t => {
  const dir = makeTempDir(t);
  let clockMs = Date.UTC(2026, 10, 27, 12, 0, 0);
  const recorder = createTickRecorder({
    dataDirectory: dir,
    keepDays: 3,
    maxBytes: 500,
    now: () => clockMs,
  });
  t.after(() => recorder.close());

  const day20 = Date.UTC(2026, 10, 20, 10, 0, 0);
  const day22 = Date.UTC(2026, 10, 22, 10, 0, 0);
  const day24 = Date.UTC(2026, 10, 24, 10, 0, 0);
  const day25 = Date.UTC(2026, 10, 25, 10, 0, 0);
  const day26 = Date.UTC(2026, 10, 26, 10, 0, 0);
  const day27 = Date.UTC(2026, 10, 27, 10, 0, 0);

  // Write across consecutive days to trigger daily rotation.
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day20, px: 3100, qty: 1, side: 'ask', id: 'd20' }), true);
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day22, px: 3110, qty: 1, side: 'bid', id: 'd22' }), true);
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day24, px: 3120, qty: 1, side: 'ask', id: 'd24' }), true);
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day25, px: 3130, qty: 1, side: 'bid', id: 'd25' }), true);
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day26, px: 3140, qty: 1, side: 'ask', id: 'd26' }), true);
  // Write multiple trades on day27 so totalBytes exceeds maxBytes (350).
  for (let i = 0; i < 4; i++) {
    assert.equal(
      recorder.recordTrade('crypto', 'ETHUSDT', {
        t: day27 + i * 1000,
        px: 3150 + i,
        qty: 1 + i,
        side: 'ask',
        id: `d27-${i}`,
      }),
      true,
    );
  }

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'ETHUSDT');
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-20.jsonl')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-20.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-27.jsonl')), true);
  assert.equal(recorder.getStatus().counts.rotations, 5);

  const pruneResult = recorder.prune();
  assert.ok(pruneResult.deletedFiles >= 3);
  assert.ok(pruneResult.totalBytes <= 500);

  // keepDays=3 with now=2026-11-27 removes dates < 2026-11-24.
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-20.jsonl.gz')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-22.jsonl.gz')), false);

  // maxBytes=350 evicts oldest remaining dates (2026-11-24, ...) while keeping newest (2026-11-27).
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-24.jsonl.gz')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-27.jsonl')), true);
});

test('crash recovery: skips truncated/malformed .jsonl lines and truncated .jsonl.gz tail', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'SOLUSDT');
  fs.mkdirSync(symbolDir, { recursive: true });

  // 1) Corrupted .jsonl with malformed middle line and truncated last line.
  const t1 = Date.UTC(2026, 10, 27, 0, 0, 1);
  const t2 = Date.UTC(2026, 10, 27, 0, 0, 2);
  const valid1 = JSON.stringify({ type: 'trade', t: t1, px: 200, qty: 5, side: 'ask', sideSrc: 'exchange', id: 'ok-1' });
  const valid2 = JSON.stringify({ type: 'trade', t: t2, px: 201, qty: 3, side: 'bid', sideSrc: 'exchange', id: 'ok-2' });
  fs.writeFileSync(
    path.join(symbolDir, '2026-11-27.jsonl'),
    `${valid1}\n{bad-json-line\n${valid2}\n{"type":"trade","t":179`,
    'utf8',
  );

  // 2) Truncated .jsonl.gz simulating crash before gzip trailer flush.
  const gzLines = [];
  const gzBase = Date.UTC(2026, 10, 26, 0, 0, 0);
  for (let i = 0; i < 40; i++) {
    gzLines.push(JSON.stringify({
      type: 'trade',
      t: gzBase + i * 1000,
      px: 190 + (i % 7) * 0.25,
      qty: 1 + (i % 5),
      side: i % 2 === 0 ? 'ask' : 'bid',
      sideSrc: 'exchange',
      id: `gz-${i}`,
    }));
  }
  const gzFull = zlib.gzipSync(`${gzLines.join('\n')}\n`);
  const gzTruncated = gzFull.subarray(0, gzFull.length - 12);
  fs.writeFileSync(path.join(symbolDir, '2026-11-26.jsonl.gz'), gzTruncated);

  const records = recorder.readRecords({ market: 'crypto', symbol: 'SOLUSDT' });
  const ids = new Set(records.map(r => r.id));

  assert.equal(ids.has('ok-1'), true);
  assert.equal(ids.has('ok-2'), true);
  assert.equal(ids.has('gz-0'), true);
  assert.ok(records.length >= 3);
  for (const rec of records) {
    assert.equal(rec.type, 'trade');
    assert.equal(typeof rec.t, 'number');
    assert.equal(typeof rec.px, 'number');
  }
});

test('default watchlist, config file loading, and ENOSPC write error reporting', t => {
  assert.deepEqual(DEFAULT_WATCHLIST, [
    { market: 'crypto', symbol: 'BTCUSDT' },
    { market: 'crypto', symbol: 'ETHUSDT' },
    { market: 'crypto', symbol: 'SOLUSDT' },
  ]);
  assert.equal(DEFAULT_KEEP_DAYS, 14);
  assert.equal(DEFAULT_MAX_BYTES, 20 * 1024 * 1024 * 1024);

  const dir = makeTempDir(t);

  // Default watchlist when config file is absent.
  const defaultRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => defaultRecorder.close());
  assert.deepEqual(defaultRecorder.getWatchlist(), DEFAULT_WATCHLIST);

  // Custom watchlist loaded from config file.
  const configFile = path.join(dir, 'tick-watch.json');
  const customWatchlist = [
    { market: 'kr', symbol: '005930' },
    { market: 'us', symbol: 'NVDA' },
  ];
  fs.writeFileSync(configFile, JSON.stringify({ watchlist: customWatchlist }), 'utf8');
  const configuredRecorder = createTickRecorder({ dataDirectory: dir, configFile });
  t.after(() => configuredRecorder.close());
  assert.deepEqual(configuredRecorder.getWatchlist(), customWatchlist);

  // Write failure (ENOSPC) does not throw and surfaces via getStatus().lastError.
  const failingRecorder = createTickRecorder({
    dataDirectory: dir,
    writeFn: () => {
      const err = new Error('No space left on device');
      err.code = 'ENOSPC';
      throw err;
    },
  });
  t.after(() => failingRecorder.close());

  const ok = failingRecorder.recordTrade('crypto', 'BTCUSDT', {
    t: Date.UTC(2026, 10, 27, 0, 0, 0),
    px: 95000,
    qty: 1,
    side: 'ask',
    id: 'err-1',
  });
  assert.equal(ok, false);

  const status = failingRecorder.getStatus();
  assert.equal(status.counts.trades, 0);
  assert.equal(status.counts.errors, 1);
  assert.equal(status.lastError?.op, 'write');
  assert.equal(status.lastError?.code, 'ENOSPC');
  assert.match(status.lastError?.message ?? '', /No space left on device/);
});

test('rotateFile merges existing .jsonl.gz instead of overwriting on restart', t => {
  const dir = makeTempDir(t);
  const day25 = Date.UTC(2026, 10, 25, 10, 0, 0);
  const day26 = Date.UTC(2026, 10, 26, 10, 0, 0);

  const recorder1 = createTickRecorder({ dataDirectory: dir });
  assert.equal(recorder1.recordTrade('crypto', 'BTCUSDT', { t: day25, px: 95000, qty: 1, side: 'ask', id: 'old-1' }), true);
  assert.equal(recorder1.recordTrade('crypto', 'BTCUSDT', { t: day26, px: 95100, qty: 1, side: 'ask', id: 'day26-1' }), true);
  recorder1.close();

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'BTCUSDT');
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl')), false);

  // Restart recorder and write another record for 2026-11-25, then rotate again.
  const recorder2 = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder2.close());
  assert.equal(recorder2.recordTrade('crypto', 'BTCUSDT', { t: day25 + 5000, px: 95050, qty: 2, side: 'bid', id: 'new-1' }), true);
  assert.equal(recorder2.recordTrade('crypto', 'BTCUSDT', { t: day26 + 5000, px: 95150, qty: 2, side: 'bid', id: 'day26-2' }), true);

  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl.gz.tmp')), false);

  const records = recorder2.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  const ids = records.map(r => r.id);
  assert.equal(ids.includes('old-1'), true);
  assert.equal(ids.includes('new-1'), true);
  assert.equal(ids.includes('day26-1'), true);
  assert.equal(ids.includes('day26-2'), true);
});

test('replayOrderflow skips delta depth records before the first snapshot', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const t0 = Date.UTC(2026, 10, 27, 2, 0, 0);

  // Deltas before any snapshot must be skipped.
  assert.equal(recorder.recordDepth('crypto', 'BTCUSDT', {
    t: t0 + 1000,
    kind: 'delta',
    bids: [[94000, 10]],
    asks: [[94010, 10]],
  }), true);
  assert.equal(recorder.recordDepth('crypto', 'BTCUSDT', {
    t: t0 + 2000,
    kind: 'delta',
    bids: [[94005, 5]],
    asks: [[94015, 5]],
  }), true);

  const beforeSnapshot = recorder.replayOrderflow({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(beforeSnapshot.heatmapColumns.length, 0);

  // First snapshot and subsequent delta should be replayed.
  assert.equal(recorder.recordDepth('crypto', 'BTCUSDT', {
    t: t0 + 3000,
    kind: 'snapshot',
    bids: [[95000, 2]],
    asks: [[95010, 3]],
  }), true);
  assert.equal(recorder.recordDepth('crypto', 'BTCUSDT', {
    t: t0 + 4000,
    kind: 'delta',
    bids: [[95000, 4]],
    asks: [[95010, 0], [95020, 6]],
  }), true);

  const replayed = recorder.replayOrderflow({ market: 'crypto', symbol: 'BTCUSDT' });
  const observed = replayed.heatmapColumns
    .filter(c => c.observed != null)
    .map(c => c.observed);
  assert.deepEqual(observed, [t0 + 3000, t0 + 4000]);
});
