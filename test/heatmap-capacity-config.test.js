import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const DAY_MS = 86_400_000;

function utcDateDaysAgo(daysAgo, baseMs = Date.now()) {
  return new Date(baseMs - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

function setupTempEngineDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'marketdesk-hm-cap-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({ kr: [], us: [], crypto: [] }));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, ranksFile };
}

function createTickFile(dataDirectory, market, symbol, dateStr) {
  const symbolDir = join(dataDirectory, 'ticks', market, symbol);
  mkdirSync(symbolDir, { recursive: true });
  const filePath = join(symbolDir, `${dateStr}.jsonl`);
  writeFileSync(filePath, `${JSON.stringify({ t: Date.now(), p: 100, q: 1, s: 'buy', k: 'trade' })}\n`);
  return filePath;
}

function createTestEngine(t, dir, ranksFile, extraOptions = {}) {
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    ...extraOptions,
  });
  t.after(async () => {
    await engine.close();
  });
  return engine;
}

test('applies conservative defaults (maxSymbols=5, keepDays=7) when heatmap-config.json is absent', t => {
  const { dir, ranksFile } = setupTempEngineDir(t);
  const nowMs = Date.now();
  const expiredFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(8, nowMs));
  const keptFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(6, nowMs));

  const engine = createTestEngine(t, dir, ranksFile);

  // 3 defaults + 3 touched => capped at 5 (oldest non-default XRPUSDT evicted)
  engine.heatmapWatchlist.touchSymbol('crypto', 'XRPUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'DOGEUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'AVAXUSDT');

  const watchlist = engine.heatmapWatchlist.getWatchlist();
  assert.equal(watchlist.length, 5);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'BTCUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'ETHUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'SOLUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'XRPUSDT'), false);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'DOGEUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'AVAXUSDT'), true);

  const pruneResult = engine.tickRecorder.prune();
  assert.equal(pruneResult.deletedFiles, 1);
  assert.equal(existsSync(expiredFile), false);
  assert.equal(existsSync(keptFile), true);
});

test('applies custom maxSymbols and keepDays from heatmap-config.json', t => {
  const { dir, ranksFile } = setupTempEngineDir(t);
  writeFileSync(
    join(dir, 'heatmap-config.json'),
    JSON.stringify({ maxSymbols: 6, keepDays: 10 }),
  );

  const nowMs = Date.now();
  const expiredFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(11, nowMs));
  const keptFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(9, nowMs));

  const engine = createTestEngine(t, dir, ranksFile);

  // 3 defaults + 4 touched => capped at 6 (oldest non-default XRPUSDT evicted)
  engine.heatmapWatchlist.touchSymbol('crypto', 'XRPUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'DOGEUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'AVAXUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'ADAUSDT');

  const watchlist = engine.heatmapWatchlist.getWatchlist();
  assert.equal(watchlist.length, 6);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'XRPUSDT'), false);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'DOGEUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'AVAXUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'ADAUSDT'), true);

  const pruneResult = engine.tickRecorder.prune();
  assert.equal(pruneResult.deletedFiles, 1);
  assert.equal(existsSync(expiredFile), false);
  assert.equal(existsSync(keptFile), true);
});

test('falls back to conservative defaults (maxSymbols=5, keepDays=7) when heatmap-config.json is corrupt', t => {
  const { dir, ranksFile } = setupTempEngineDir(t);
  writeFileSync(join(dir, 'heatmap-config.json'), '{not-valid-json');

  const nowMs = Date.now();
  const expiredFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(8, nowMs));
  const keptFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(6, nowMs));

  const engine = createTestEngine(t, dir, ranksFile);

  engine.heatmapWatchlist.touchSymbol('crypto', 'XRPUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'DOGEUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'AVAXUSDT');

  const watchlist = engine.heatmapWatchlist.getWatchlist();
  assert.equal(watchlist.length, 5);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'XRPUSDT'), false);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'DOGEUSDT'), true);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'AVAXUSDT'), true);

  const pruneResult = engine.tickRecorder.prune();
  assert.equal(pruneResult.deletedFiles, 1);
  assert.equal(existsSync(expiredFile), false);
  assert.equal(existsSync(keptFile), true);
});

test('explicit heatmapMaxSymbols and tickKeepDays options override heatmap-config.json', t => {
  const { dir, ranksFile } = setupTempEngineDir(t);
  writeFileSync(
    join(dir, 'heatmap-config.json'),
    JSON.stringify({ maxSymbols: 6, keepDays: 10 }),
  );

  const nowMs = Date.now();
  const expiredFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(4, nowMs));
  const keptFile = createTickFile(dir, 'crypto', 'BTCUSDT', utcDateDaysAgo(2, nowMs));

  const engine = createTestEngine(t, dir, ranksFile, {
    heatmapMaxSymbols: 4,
    tickKeepDays: 3,
  });

  engine.heatmapWatchlist.touchSymbol('crypto', 'XRPUSDT');
  engine.heatmapWatchlist.touchSymbol('crypto', 'DOGEUSDT');

  const watchlist = engine.heatmapWatchlist.getWatchlist();
  assert.equal(watchlist.length, 4);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'XRPUSDT'), false);
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'DOGEUSDT'), true);

  const pruneResult = engine.tickRecorder.prune();
  assert.equal(pruneResult.deletedFiles, 1);
  assert.equal(existsSync(expiredFile), false);
  assert.equal(existsSync(keptFile), true);
});
