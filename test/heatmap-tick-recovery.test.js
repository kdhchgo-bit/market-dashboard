import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  createTickRecorder,
  DEFAULT_KEEP_DAYS,
} from '../feeds/tick-recorder.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-heatmap-rec-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('recordDepth preserves Bookmap far summary field and readRecords restores it', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const t1 = Date.UTC(2026, 10, 27, 1, 0, 0);
  const t2 = Date.UTC(2026, 10, 27, 1, 0, 5);
  const t3 = Date.UTC(2026, 10, 27, 1, 0, 10);

  const farSnap = {
    bidQty: 142.5,
    askQty: 118.75,
    bands: [
      { side: 'bid', minPx: 94000, maxPx: 94500, qty: 80.5 },
      { side: 'ask', minPx: 95500, maxPx: 96000, qty: 65.25 },
    ],
  };
  const farDelta = {
    bidQty: 145.0,
    askQty: 115.0,
  };

  assert.equal(
    recorder.recordDepth('crypto', 'BTCUSDT', {
      t: t1,
      kind: 'snapshot',
      bids: [[95000, 1.2], [94990, 2.5]],
      asks: [[95010, 0.9], [95020, 3.1]],
      far: farSnap,
    }),
    true,
  );
  assert.equal(
    recorder.recordDepth('crypto', 'BTCUSDT', {
      t: t2,
      kind: 'delta',
      bids: [[95000, 1.8]],
      asks: [[95010, 0]],
      far: farDelta,
    }),
    true,
  );
  assert.equal(
    recorder.recordDepth('crypto', 'BTCUSDT', {
      t: t3,
      kind: 'delta',
      bids: [[94995, 0.7]],
      asks: [],
    }),
    true,
  );

  const jsonlPath = path.join(dir, 'ticks', 'crypto', 'BTCUSDT', '2026-11-27.jsonl');
  const rawLines = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rawLines.length, 3);
  assert.deepEqual(rawLines[0].far, farSnap);
  assert.deepEqual(rawLines[1].far, farDelta);
  assert.equal('far' in rawLines[2], false);

  const records = recorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(records.length, 3);
  assert.equal(records[0].type, 'depth');
  assert.equal(records[0].kind, 'snapshot');
  assert.deepEqual(records[0].far, farSnap);
  assert.equal(records[1].kind, 'delta');
  assert.deepEqual(records[1].far, farDelta);
  assert.equal('far' in records[2], false);

  const replayed = recorder.replayOrderflow({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.ok(replayed.heatmapColumns.length >= 1);
});

test('crash recovery skips truncated last JSONL line and truncated .jsonl.gz tail while preserving far depth records', t => {
  const dir = makeTempDir(t);
  const recorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => recorder.close());

  const t1 = Date.UTC(2026, 10, 27, 2, 0, 0);
  const t2 = Date.UTC(2026, 10, 27, 2, 0, 1);

  assert.equal(
    recorder.recordDepth('crypto', 'ETHUSDT', {
      t: t1,
      kind: 'snapshot',
      bids: [[3100, 4.0]],
      asks: [[3101, 5.0]],
      far: { bidQty: 50, askQty: 60 },
    }),
    true,
  );
  assert.equal(
    recorder.recordDepth('crypto', 'ETHUSDT', {
      t: t2,
      kind: 'delta',
      bids: [[3100, 4.5]],
      asks: [[3101, 4.2]],
      far: { bidQty: 52, askQty: 58 },
    }),
    true,
  );

  // Simulate abrupt crash leaving a truncated last line without trailing newline.
  const symbolDir = path.join(dir, 'ticks', 'crypto', 'ETHUSDT');
  const jsonlPath = path.join(symbolDir, '2026-11-27.jsonl');
  fs.appendFileSync(jsonlPath, '{"type":"depth","t":1795831202000,"kind":"delta","bids":[[3100,', 'utf8');

  // Also simulate a truncated .jsonl.gz file from the previous day.
  const gzBase = Date.UTC(2026, 10, 26, 10, 0, 0);
  const gzLines = [];
  for (let i = 0; i < 30; i++) {
    gzLines.push(JSON.stringify({
      type: 'depth',
      t: gzBase + i * 1000,
      kind: i === 0 ? 'snapshot' : 'delta',
      bids: [[3090 + i * 0.1, 2.0]],
      asks: [[3091 + i * 0.1, 2.5]],
      far: { bidQty: 40 + i, askQty: 45 + i },
    }));
  }
  const gzFull = zlib.gzipSync(`${gzLines.join('\n')}\n`);
  fs.writeFileSync(path.join(symbolDir, '2026-11-26.jsonl.gz'), gzFull.subarray(0, gzFull.length - 10));

  const records = recorder.readRecords({ market: 'crypto', symbol: 'ETHUSDT' });
  const recoveredToday = records.filter(r => r.t >= t1);
  assert.equal(recoveredToday.length, 2);
  assert.deepEqual(recoveredToday[0].far, { bidQty: 50, askQty: 60 });
  assert.deepEqual(recoveredToday[1].far, { bidQty: 52, askQty: 58 });

  const recoveredYesterday = records.filter(r => r.t < t1);
  assert.ok(recoveredYesterday.length >= 1);
  assert.deepEqual(recoveredYesterday[0].far, { bidQty: 40, askQty: 45 });
});

test('prune removes files older than 14 days and evicts oldest files when maxBytes is exceeded', t => {
  const dir = makeTempDir(t);
  const nowMs = Date.UTC(2026, 10, 27, 12, 0, 0);
  const maxBytes = 650;
  const recorder = createTickRecorder({
    dataDirectory: dir,
    keepDays: DEFAULT_KEEP_DAYS,
    maxBytes,
    now: () => nowMs,
  });
  t.after(() => recorder.close());

  const symbolDir = path.join(dir, 'ticks', 'crypto', 'SOLUSDT');
  fs.mkdirSync(symbolDir, { recursive: true });

  // Older than 14 days (cutoff is 2026-11-13 for now=2026-11-27).
  const day10 = Date.UTC(2026, 10, 10, 10, 0, 0); // 17 days ago -> deleted by keepDays
  const day12 = Date.UTC(2026, 10, 12, 10, 0, 0); // 15 days ago -> deleted by keepDays
  // Within 14 days.
  const day13 = Date.UTC(2026, 10, 13, 10, 0, 0); // 14 days ago -> kept by keepDays, evicted by maxBytes
  const day25 = Date.UTC(2026, 10, 25, 10, 0, 0); // 2 days ago
  const day26 = Date.UTC(2026, 10, 26, 10, 0, 0); // 1 day ago
  const day27 = Date.UTC(2026, 10, 27, 10, 0, 0); // today

  for (const ts of [day10, day12, day13, day25, day26]) {
    assert.equal(
      recorder.recordDepth('crypto', 'SOLUSDT', {
        t: ts,
        kind: 'snapshot',
        bids: [[200, 10], [199, 20]],
        asks: [[201, 12], [202, 18]],
        far: { bidQty: 300, askQty: 280 },
      }),
      true,
    );
  }

  for (let i = 0; i < 3; i++) {
    assert.equal(
      recorder.recordDepth('crypto', 'SOLUSDT', {
        t: day27 + i * 1000,
        kind: i === 0 ? 'snapshot' : 'delta',
        bids: [[200 + i, 10]],
        asks: [[201 + i, 12]],
        far: { bidQty: 310 + i, askQty: 290 + i },
      }),
      true,
    );
  }

  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-10.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-12.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-13.jsonl.gz')), true);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-27.jsonl')), true);

  const pruneResult = recorder.prune();
  assert.ok(pruneResult.deletedFiles >= 3);
  assert.ok(pruneResult.freedBytes > 0);
  assert.ok(pruneResult.totalBytes <= maxBytes);

  // >14 days old files must be deleted.
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-10.jsonl.gz')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-12.jsonl.gz')), false);
  // Oldest within-window file evicted for maxBytes; newest file kept.
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-13.jsonl.gz')), false);
  assert.equal(fs.existsSync(path.join(symbolDir, '2026-11-27.jsonl')), true);
});
