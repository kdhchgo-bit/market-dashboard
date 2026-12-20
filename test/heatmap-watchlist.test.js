import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createHeatmapWatchlist,
  DEFAULT_HEATMAP_WATCHLIST,
  HEATMAP_WATCH_FILENAME,
} from '../feeds/heatmap-watchlist.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-heatmap-watch-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('initializes with default symbols and returns cloned watchlist', t => {
  const dir = makeTempDir(t);
  const watchlist = createHeatmapWatchlist({ dataDirectory: dir });

  assert.deepEqual(watchlist.getWatchlist(), [
    { market: 'crypto', symbol: 'BTCUSDT' },
    { market: 'crypto', symbol: 'ETHUSDT' },
    { market: 'crypto', symbol: 'SOLUSDT' },
  ]);
  assert.equal(DEFAULT_HEATMAP_WATCHLIST.length, 3);
  assert.equal(watchlist.hasSymbol('crypto', 'BTCUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'ETHUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'SOLUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'SOXLUSDT'), false);

  const list = watchlist.getWatchlist();
  list[0].symbol = 'MUTATED';
  assert.equal(watchlist.getWatchlist()[0].symbol, 'BTCUSDT');
});

test('touchSymbol adds symbol immediately and persists atomically to heatmap-watch.json', t => {
  const dir = makeTempDir(t);
  let clock = 1_700_000_000_000;
  const watchlist = createHeatmapWatchlist({
    dataDirectory: dir,
    now: () => ++clock,
  });

  watchlist.touchSymbol('crypto', 'SOXLUSDT');

  assert.equal(watchlist.hasSymbol('crypto', 'SOXLUSDT'), true);
  assert.equal(watchlist.getWatchlist().length, 4);

  const watchFile = path.join(dir, HEATMAP_WATCH_FILENAME);
  assert.equal(fs.existsSync(watchFile), true);

  const files = fs.readdirSync(dir);
  assert.deepEqual(files, [HEATMAP_WATCH_FILENAME]);

  const saved = JSON.parse(fs.readFileSync(watchFile, 'utf8'));
  assert.equal(saved.version, 1);
  assert.ok(saved.symbols.some(s => s.market === 'crypto' && s.symbol === 'SOXLUSDT'));

  const reloaded = createHeatmapWatchlist({ dataDirectory: dir });
  assert.equal(reloaded.hasSymbol('crypto', 'SOXLUSDT'), true);
  assert.equal(reloaded.getWatchlist().length, 4);
});

test('preserves defaults and evicts least-recently-touched non-default symbol when exceeding maxSymbols', t => {
  const dir = makeTempDir(t);
  let clock = 1_000;
  const watchlist = createHeatmapWatchlist({
    dataDirectory: dir,
    maxSymbols: 8,
    now: () => (clock += 100),
  });

  const extras = ['SOXLUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT', 'ADAUSDT'];
  for (const sym of extras) {
    watchlist.touchSymbol('crypto', sym);
  }
  assert.equal(watchlist.getWatchlist().length, 8);

  // Refresh SOXLUSDT so XRPUSDT becomes the oldest non-default symbol.
  watchlist.touchSymbol('crypto', 'SOXLUSDT');

  // Adding a 6th non-default symbol should evict XRPUSDT while keeping all 3 defaults and SOXLUSDT.
  watchlist.touchSymbol('crypto', 'LINKUSDT');

  const current = watchlist.getWatchlist();
  assert.equal(current.length, 8);
  assert.equal(watchlist.hasSymbol('crypto', 'BTCUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'ETHUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'SOLUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'SOXLUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'LINKUSDT'), true);
  assert.equal(watchlist.hasSymbol('crypto', 'XRPUSDT'), false);

  // Verify persisted state matches after reload.
  const reloaded = createHeatmapWatchlist({ dataDirectory: dir, maxSymbols: 8 });
  assert.equal(reloaded.hasSymbol('crypto', 'XRPUSDT'), false);
  assert.equal(reloaded.hasSymbol('crypto', 'LINKUSDT'), true);
  assert.equal(reloaded.hasSymbol('crypto', 'SOXLUSDT'), true);
  assert.equal(reloaded.getWatchlist().length, 8);
});

test('recovers gracefully from corrupt heatmap-watch.json and handles invalid inputs', t => {
  const dir = makeTempDir(t);
  const watchFile = path.join(dir, HEATMAP_WATCH_FILENAME);
  fs.writeFileSync(watchFile, '{broken-json', 'utf8');

  const watchlist = createHeatmapWatchlist({ dataDirectory: dir });
  assert.deepEqual(watchlist.getWatchlist(), [
    { market: 'crypto', symbol: 'BTCUSDT' },
    { market: 'crypto', symbol: 'ETHUSDT' },
    { market: 'crypto', symbol: 'SOLUSDT' },
  ]);

  assert.equal(watchlist.touchSymbol('', 'BTCUSDT'), null);
  assert.equal(watchlist.touchSymbol('crypto', '   '), null);
  assert.equal(watchlist.hasSymbol(null, 'BTCUSDT'), false);
  assert.throws(() => createHeatmapWatchlist({}), TypeError);
});
