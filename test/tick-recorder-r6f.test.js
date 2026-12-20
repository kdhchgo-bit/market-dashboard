import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createTickRecorder,
  DEFAULT_MAX_STREAM_STATE,
} from '../feeds/tick-recorder.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-tick-r6f-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('#7: readRecords deduplicates overlapping .gz + .jsonl pair while keeping non-overlapping late records', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'BTCUSDT');
  fs.mkdirSync(symbolDir, { recursive: true });

  const t1 = Date.UTC(2026, 10, 26, 1, 0, 0);
  const t2 = Date.UTC(2026, 10, 26, 2, 0, 0);
  const t3 = Date.UTC(2026, 10, 26, 3, 0, 0);

  const r1 = { type: 'trade', t: t1, px: 95000, qty: 1, side: 'ask', sideSrc: 'exchange', id: 'a1' };
  const r2 = { type: 'trade', t: t2, px: 95010, qty: 2, side: 'bid', sideSrc: 'exchange', id: 'a2' };
  const r3 = { type: 'trade', t: t3, px: 95020, qty: 3, side: 'ask', sideSrc: 'exchange', id: 'a3-late' };

  // Simulate crash between rename(.gz.tmp -> .gz) and unlink(.jsonl):
  // .gz has r1 and r2; .jsonl still has r1 and r2 PLUS a late r3.
  const gzBuf = zlib.gzipSync(`${JSON.stringify(r1)}\n${JSON.stringify(r2)}\n`);
  fs.writeFileSync(path.join(symbolDir, '2026-11-26.jsonl.gz'), gzBuf);
  fs.writeFileSync(
    path.join(symbolDir, '2026-11-26.jsonl'),
    `${JSON.stringify(r1)}\n${JSON.stringify(r2)}\n${JSON.stringify(r3)}\n`,
    'utf8',
  );

  const records = recorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(records.length, 3);
  assert.deepEqual(records.map(r => r.id), ['a1', 'a2', 'a3-late']);
});

test('#8: only rotates on forward date change, appends late records directly, and prune excludes active .jsonl', t => {
  const dir = makeTempDir(t);
  let clockMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const recorder = createTickRecorder({
    dataDirectory: dir,
    keepDays: 1,
    maxBytes: 1,
    now: () => clockMs,
  });
  t.after(() => recorder.close());

  const day25 = Date.UTC(2026, 10, 25, 10, 0, 0);
  const day26 = Date.UTC(2026, 10, 26, 10, 0, 0);
  const day27 = Date.UTC(2026, 10, 27, 10, 0, 0);

  // Write day26 first -> active file is 2026-11-26.jsonl
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day26, px: 3100, qty: 1, side: 'ask', id: 'd26' }), true);

  // Late out-of-order record for day25 must NOT rotate day26.jsonl
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day25, px: 3090, qty: 1, side: 'bid', id: 'd25-late' }), true);

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'ETHUSDT');
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl.gz')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl')), true);
  assert.equal(recorder.getStatus().counts.rotations, 0);

  // Prune with keepDays=1 and maxBytes=1 (cutoff 2026-11-27):
  // 2026-11-25.jsonl is inactive and old -> pruned.
  // 2026-11-26.jsonl is active in streamState -> MUST be excluded from prune!
  const prune1 = recorder.prune();
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-25.jsonl')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl')), true);
  assert.equal(prune1.deletedFiles, 1);
  assert.equal(prune1.skippedFiles, 1);

  // Forward date day27 rotates 2026-11-26.jsonl -> 2026-11-26.jsonl.gz
  assert.equal(recorder.recordTrade('crypto', 'ETHUSDT', { t: day27, px: 3120, qty: 1, side: 'ask', id: 'd27' }), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-26.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-27.jsonl')), true);
  assert.equal(recorder.getStatus().counts.rotations, 1);
});

test('#9: streamState enforces LRU cap', t => {
  assert.ok(DEFAULT_MAX_STREAM_STATE >= 500 && DEFAULT_MAX_STREAM_STATE <= 1000);

  const dir = makeTempDir(t);
  const recorder = createTickRecorder({
    dataDirectory: dir,
    maxBytes: 1,
    keepDays: 30,
    maxStreamState: 3,
  });
  t.after(() => recorder.close());

  const t0 = Date.UTC(2026, 10, 27, 1, 0, 0);
  // Insert SYM0, SYM1, SYM2 -> LRU order: [SYM0, SYM1, SYM2]
  recorder.recordTrade('crypto', 'SYM0', { t: t0, px: 10, qty: 1, side: 'ask', id: '0' });
  recorder.recordTrade('crypto', 'SYM1', { t: t0, px: 10, qty: 1, side: 'ask', id: '1' });
  recorder.recordTrade('crypto', 'SYM2', { t: t0, px: 10, qty: 1, side: 'ask', id: '2' });
  assert.equal(recorder.getStatus().streamStateSize, 3);

  // Refresh SYM0 -> LRU order: [SYM1, SYM2, SYM0]
  recorder.recordTrade('crypto', 'SYM0', { t: t0 + 1000, px: 11, qty: 1, side: 'ask', id: '0b' });
  // Insert SYM3 -> evicts SYM1 -> active: [SYM2, SYM0, SYM3]
  recorder.recordTrade('crypto', 'SYM3', { t: t0, px: 10, qty: 1, side: 'ask', id: '3' });
  assert.equal(recorder.getStatus().streamStateSize, 3);

  // Prune with maxBytes=1: SYM1 was evicted from streamState so it gets deleted,
  // while SYM0, SYM2, SYM3 remain protected as active.
  recorder.prune();
  assert.equal(fs.existsSync(path.join(dir, 'ticks', 'crypto', 'SYM1', '2026-11-27.jsonl')), false);
  assert.equal(fs.existsSync(path.join(dir, 'ticks', 'crypto', 'SYM0', '2026-11-27.jsonl')), true);
  assert.equal(fs.existsSync(path.join(dir, 'ticks', 'crypto', 'SYM2', '2026-11-27.jsonl')), true);
  assert.equal(fs.existsSync(path.join(dir, 'ticks', 'crypto', 'SYM3', '2026-11-27.jsonl')), true);
});

test('#28: getStatus() exposes skip and prune counters', t => {
  const dir = makeTempDir(t);
  let clockMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const recorder = createTickRecorder({
    dataDirectory: dir,
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    watchlistOnly: true,
    keepDays: 1,
    maxBytes: 1,
    now: () => clockMs,
  });

  const day25 = Date.UTC(2026, 10, 25, 10, 0, 0);
  const day26 = Date.UTC(2026, 10, 26, 10, 0, 0);

  // Non-watchlist symbol -> skipped
  assert.equal(recorder.recordTrade('crypto', 'DOGEUSDT', { t: day26, px: 0.2, qty: 10, side: 'ask', id: 'skip-1' }), false);

  // Watchlist symbol: day25 then day26 (rotates day25 -> .gz, day26 remains active .jsonl)
  assert.equal(recorder.recordTrade('crypto', 'BTCUSDT', { t: day25, px: 95000, qty: 1, side: 'ask', id: 'w1' }), true);
  assert.equal(recorder.recordTrade('crypto', 'BTCUSDT', { t: day26, px: 95100, qty: 1, side: 'ask', id: 'w2' }), true);

  recorder.prune();

  let status = recorder.getStatus();
  assert.equal(status.counts.skipped, 1);
  assert.equal(status.counts.prunedFiles, 1);
  assert.ok(status.counts.prunedBytes > 0);
  assert.equal(status.counts.pruneSkipped, 1);

  // Writes after close() also increment counts.skipped
  recorder.close();
  assert.equal(recorder.recordTrade('crypto', 'BTCUSDT', { t: day26 + 1000, px: 95200, qty: 1, side: 'ask', id: 'skip-2' }), false);
  status = recorder.getStatus();
  assert.equal(status.counts.skipped, 2);
});
