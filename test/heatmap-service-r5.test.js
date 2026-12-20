import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({ kr: [], us: [], crypto: [] }));
  return file;
}

test('heatmap.history touches unwatched symbol, takes immediate 1st snapshot via depthRecorder, records depth, and returns col+far+snapshot', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-hm-imm-'));
  const ranksFile = makeTempRanks(dir);
  const fetchedSymbols = [];

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      const parsed = new URL(u);
      const sym = parsed.searchParams.get('symbol');
      fetchedSymbols.push(sym);
      return Response.json({
        bids: [
          ['100.0', '2.5'],
          ['99.5', '5.0'],
          ['90.0', '12.0'], // far bid (>5% below mid)
        ],
        asks: [
          ['100.5', '1.25'],
          ['101.0', '3.0'],
          ['110.0', '15.0'], // far ask (>5% above mid)
        ],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: true,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // SOXLUSDT is not in the default watchlist
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'SOXLUSDT'), false);

  const res = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'SOXLUSDT',
  });

  // Symbol is now in dynamic watchlist and persisted to heatmap-watch.json
  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'SOXLUSDT'), true);
  const watchPath = join(dir, 'heatmap-watch.json');
  assert.equal(existsSync(watchPath), true);
  const watchJson = JSON.parse(readFileSync(watchPath, 'utf8'));
  assert.ok(watchJson.symbols.some(s => s.market === 'crypto' && s.symbol === 'SOXLUSDT'));

  // Immediate 1st snapshot recorded to tickRecorder and returned
  assert.ok(fetchedSymbols.includes('SOXLUSDT'));
  const recordedDepths = engine.tickRecorder
    .readRecords({ market: 'crypto', symbol: 'SOXLUSDT' })
    .filter(r => r.type === 'depth');
  assert.ok(recordedDepths.length >= 1);

  assert.equal(res.columns.length, 1);
  assert.ok(res.columns[0].v instanceof Float32Array);
  assert.ok(res.columns[0].far);
  assert.ok(res.columns[0].far.bids.length >= 1);
  assert.ok(res.columns[0].far.asks.length >= 1);

  assert.ok(res.snapshot);
  assert.ok(Array.isArray(res.snapshot.bids) && res.snapshot.bids.length === 3);
  assert.ok(Array.isArray(res.snapshot.asks) && res.snapshot.asks.length === 3);
  assert.ok(Number.isFinite(res.snapshot.t));
  assert.ok(Array.isArray(res.bubbles));
  assert.ok(Array.isArray(res.cvd));
});

test('heatmap.history without depthRecorder falls back to sharedPublicBook, computes far, trade bubbles, and cvd series', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-hm-hist-'));
  const ranksFile = makeTempRanks(dir);

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      return Response.json({
        bids: [['100.0', '2.0'], ['99.5', '3.0'], ['92.0', '8.0']],
        asks: [['100.5', '1.5'], ['101.0', '2.5'], ['108.0', '9.0']],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: false,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1) Empty depth -> immediate sharedPublicBook fallback
  const imm = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'DOGEUSDT',
  });
  assert.equal(imm.columns.length, 1);
  assert.ok(imm.columns[0].far);
  assert.ok(imm.snapshot);

  // 2) Recorded depth + trades -> far + bubbles + cvd
  const t0 = 1700000000000;
  engine.tickRecorder.recordDepth('crypto', 'BTCUSDT', {
    kind: 'snapshot',
    t: t0,
    bids: [[100.0, 2.0], [99.5, 4.0], [90.0, 10.0]],
    asks: [[100.5, 1.5], [101.0, 3.0], [110.0, 12.0]],
  });
  engine.tickRecorder.recordTrade('crypto', 'BTCUSDT', {
    t: t0 + 100,
    px: 100.2,
    qty: 3.0,
    side: 'buy',
  });
  engine.tickRecorder.recordTrade('crypto', 'BTCUSDT', {
    t: t0 + 1200,
    px: 100.1,
    qty: 1.0,
    side: 'sell',
  });

  const hist = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: t0,
    to: t0 + 2000,
  });

  assert.equal(hist.columns.length, 1);
  assert.ok(hist.columns[0].far);
  assert.ok(hist.columns[0].far.step > 0);
  assert.ok(hist.columns[0].far.bids.length >= 1);
  assert.ok(hist.columns[0].far.asks.length >= 1);

  assert.equal(hist.bubbles.length, 2);
  assert.equal(hist.bubbles[0].buyVol, 3.0);
  assert.equal(hist.bubbles[1].sellVol, 1.0);

  assert.equal(hist.cvd.length, 2);
  assert.equal(hist.cvd[0].cvd, 3.0);
  assert.equal(hist.cvd[1].cvd, 2.0);

  assert.ok(hist.snapshot);
  assert.equal(hist.snapshot.t, t0);
});

test('createHeatmapHub touches symbol and broadcasts far column, snapshot, bubbles, and cvd', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r5-hm-hub-'));
  const ranksFile = makeTempRanks(dir);

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      return Response.json({
        bids: [['100.0', '2.5'], ['99.5', '5.0'], ['91.0', '14.0']],
        asks: [['100.5', '1.25'], ['101.0', '3.0'], ['109.0', '16.0']],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: false,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Seed a recent trade so hub picks it up for bubbles/cvd without external WS
  const nowMs = Date.now();
  engine.tickRecorder.recordTrade('crypto', 'SOXLUSDT', {
    t: nowMs - 2000,
    px: 100.2,
    qty: 4.5,
    side: 'buy',
  });

  const events = [];
  const sub = engine.subscribe('heatmap', { market: 'crypto', symbol: 'SOXLUSDT' }, ev => events.push(ev));

  for (let i = 0; i < 30; i++) {
    if (events.some(e => e.type === 'heatmap')) break;
    await sleep(20);
  }

  assert.equal(engine.heatmapWatchlist.hasSymbol('crypto', 'SOXLUSDT'), true);
  const hmEvent = events.find(e => e.type === 'heatmap');
  assert.ok(hmEvent);
  assert.ok(hmEvent.columns[0].far);
  assert.ok(hmEvent.newColumns[0].far);
  assert.ok(hmEvent.newColumns[0].far.bids.length >= 1);
  assert.ok(hmEvent.newColumns[0].far.asks.length >= 1);

  assert.ok(hmEvent.snapshot);
  assert.ok(Array.isArray(hmEvent.snapshot.bids) && hmEvent.snapshot.bids.length === 3);
  assert.ok(Array.isArray(hmEvent.snapshot.asks) && hmEvent.snapshot.asks.length === 3);
  assert.ok(Number.isFinite(hmEvent.snapshot.t));

  assert.ok(Array.isArray(hmEvent.bubbles) && hmEvent.bubbles.length >= 1);
  assert.equal(hmEvent.bubbles[0].buyVol, 4.5);
  assert.ok(Array.isArray(hmEvent.cvd) && hmEvent.cvd.length >= 1);
  assert.equal(hmEvent.cvd[0].cvd, 4.5);

  sub.close();
});
