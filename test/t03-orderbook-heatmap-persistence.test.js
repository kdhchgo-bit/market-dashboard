import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createWatchlistDepthRecorder } from '../feeds/depth-recorder.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createHeatmapWatchlist } from '../feeds/heatmap-watchlist.mjs';
import { buildWideDepthColumn, reconstructDepthRecords } from '../feeds/heatmap-aggregator.mjs';

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketdesk-t03-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createMockWebSocketClass() {
  const instances = [];
  class MockWebSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      instances.push(this);
    }
    send() {}
    close() { this.closed = true; }
    emitOpen() { this.emit('open'); }
    emitMessage(data) { this.emit('message', typeof data === 'string' ? data : JSON.stringify(data)); }
  }
  MockWebSocket.instances = instances;
  return MockWebSocket;
}

function makeJsonResponse(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: () => null },
    async json() { return body; },
  };
}

async function flushAsync(ms = 0) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

test('T03-1: Binance Futures aligns quiet-pair first event when pu === lastUpdateId without resync loop', async () => {
  const MockWebSocket = createMockWebSocketClass();
  let fetches = 0;
  const ob = createLocalOrderbook({
    market: 'crypto',
    symbol: 'SOXLUSDT',
    snapshotIntervalMs: 0,
    fetchImpl: async () => {
      fetches += 1;
      return makeJsonResponse({
        lastUpdateId: 1000,
        bids: [['36.80', '100']],
        asks: [['36.85', '120']],
      });
    },
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  await flushAsync();

  // First event arrives with U > lastUpdateId, but pu === lastUpdateId (contiguous!)
  ws.emitMessage({
    U: 1001,
    u: 1003,
    pu: 1000,
    b: [['36.80', '150']],
    a: [],
  });

  const status = ob.getStatus();
  assert.equal(status.synced, true);
  assert.equal(status.resyncCount, 0);
  assert.equal(fetches, 1);
  assert.deepEqual(ob.getSnapshot().bids, [[36.8, 150]]);
  ob.stop();
});

test('T03-2: Binance Spot & Futures drop duplicate/stale subsequent events (u <= prevU) without resync', async () => {
  const MockWebSocket = createMockWebSocketClass();
  const ob = createLocalOrderbook({
    market: 'spot',
    symbol: 'BTCUSDT',
    depthLimit: 5000,
    snapshotIntervalMs: 0,
    fetchImpl: async (url) => {
      assert.equal(url, 'https://api.binance.com/api/v3/depth?symbol=BTCUSDT&limit=5000');
      return makeJsonResponse({
        lastUpdateId: 500,
        bids: [['60000', '10']],
        asks: [['60010', '12']],
      });
    },
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  await flushAsync();

  ws.emitMessage({ U: 501, u: 505, b: [['60000', '15']], a: [] });
  assert.equal(ob.getStatus().synced, true);

  // Stale/duplicate event (u <= prevU=505) must be ignored, not treated as gap
  ws.emitMessage({ U: 502, u: 505, b: [['60000', '999']], a: [] });
  assert.equal(ob.getStatus().synced, true);
  assert.equal(ob.getStatus().resyncCount, 0);
  assert.deepEqual(ob.getSnapshot().bids, [[60000, 15]]);

  // Normal next event continues seamlessly
  ws.emitMessage({ U: 506, u: 508, b: [['59990', '20']], a: [] });
  assert.equal(ob.getStatus().lastUpdateId, 508);
  assert.equal(ob.getStatus().resyncCount, 0);
  ob.stop();
});

test('T03-3: Buffered WS event is preserved when initial REST snapshot is behind buffer', async () => {
  const MockWebSocket = createMockWebSocketClass();
  let call = 0;
  const ob = createLocalOrderbook({
    market: 'spot',
    symbol: 'ETHUSDT',
    snapshotIntervalMs: 0,
    fetchImpl: async () => {
      call += 1;
      if (call === 1) {
        // Stale snapshot behind buffered event U=200
        return makeJsonResponse({ lastUpdateId: 100, bids: [['3000', '1']], asks: [['3001', '1']] });
      }
      // Fresh snapshot aligns with the preserved buffered event [200..210]
      return makeJsonResponse({ lastUpdateId: 205, bids: [['3000', '5']], asks: [['3001', '5']] });
    },
    WebSocketImpl: MockWebSocket,
  });

  ob.start();
  const ws = MockWebSocket.instances[0];
  ws.emitOpen();
  await flushAsync();

  // Arrives while awaiting first event; snapshot 100 is behind U=200 -> triggers resync keeping event
  ws.emitMessage({ U: 200, u: 210, b: [['3000', '9']], a: [] });
  await flushAsync(20);

  assert.equal(call, 2);
  assert.equal(ob.getStatus().synced, true);
  assert.equal(ob.getStatus().lastUpdateId, 210);
  assert.deepEqual(ob.getSnapshot().bids, [[3000, 9]]);
  ob.stop();
});

test('T03-4: depth-recorder writes self-contained snapshots by default for localBook and preserves ±10% far depth', async t => {
  const dir = makeTempDir(t);
  const tickRecorder = createTickRecorder({ dataDirectory: dir });
  t.after(() => tickRecorder.close());

  const watchlistManager = createHeatmapWatchlist({ dataDirectory: dir });
  // Build 1200 bid/ask levels spanning ±10% around mid=10000
  const bids = [];
  const asks = [];
  for (let i = 0; i < 1100; i++) {
    bids.push([9999 - i * 0.5, 1 + (i % 5)]);
    asks.push([10001 + i * 0.5, 1 + (i % 5)]);
  }
  // Add explicit ±10% resting walls beyond the 1000-level slice
  bids.push([9050, 500]); // -9.5%
  asks.push([10950, 600]); // +9.5%

  let tick = 0;
  const recorder = createWatchlistDepthRecorder({
    tickRecorder,
    watchlistManager,
    levels: 1000,
    getLocalBook: (market, symbol) => {
      if (symbol !== 'BTCUSDT') return null;
      tick += 1;
      return { bids, asks, t: 1_700_000_000_000 + tick * 1000, synced: true };
    },
  });

  await recorder.touchAndSnapshot('crypto', 'BTCUSDT');
  await recorder.touchAndSnapshot('crypto', 'BTCUSDT');

  const records = tickRecorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(records.length, 2);
  // Both records must be self-contained snapshots (not delta) so heatmap.history never drops them
  assert.equal(records[0].kind, 'snapshot');
  assert.equal(records[1].kind, 'snapshot');
  assert.equal(records[0].bids.length, 1000);
  assert.equal(records[0].asks.length, 1000);
  // Far depth must preserve the ±9.5% walls even though raw bids/asks were sliced to 1000
  assert.ok(records[0].far, 'expected far summary on recorded snapshot');
  assert.ok(records[0].far.bids.some(([, q]) => q >= 500), 'expected -9.5% bid wall preserved in far');
  assert.ok(records[0].far.asks.some(([, q]) => q >= 600), 'expected +9.5% ask wall preserved in far');

  // Reconstruct and build wide column -> far depth survives full record->save->reload path
  const reconstructed = reconstructDepthRecords(records);
  assert.equal(reconstructed.length, 2);
  const col = buildWideDepthColumn({
    bids: reconstructed[0].bids,
    asks: reconstructed[0].asks,
    far: reconstructed[0].far,
    t: reconstructed[0].t,
    seq: 0,
  });
  assert.equal(col.observed, 1_700_000_001_000);
  assert.ok(col.far.bids.some(([, q]) => q >= 500));
  assert.ok(col.far.asks.some(([, q]) => q >= 600));
});

test('T03-5: reconstructDepthRecords accurately rebuilds snapshot + delta stream and handles deletions', () => {
  const records = [
    // Orphan delta before first snapshot -> skipped
    { type: 'depth', kind: 'delta', t: 900, bids: [[99, 1]], asks: [[101, 1]] },
    // Anchor snapshot
    { type: 'depth', kind: 'snapshot', t: 1000, bids: [[100, 10], [95, 50]], asks: [[101, 8], [105, 40]] },
    // Single-sided delta (only bid updated, ask unchanged) -> must NOT drop asks!
    { type: 'depth', kind: 'delta', t: 2000, bids: [[100, 12], [95, 0]], asks: [] },
    // Ask update + new far bid
    { type: 'depth', kind: 'delta', t: 3000, bids: [[90, 80]], asks: [[101, 0], [102, 15]] },
  ];

  const out = reconstructDepthRecords(records);
  assert.equal(out.length, 3);
  assert.deepEqual(out[1], {
    t: 2000,
    bids: [[100, 12]],
    asks: [[101, 8], [105, 40]],
  });
  assert.deepEqual(out[2], {
    t: 3000,
    bids: [[100, 12], [90, 80]],
    asks: [[102, 15], [105, 40]],
  });
});

test('T03-6: heatmap-watchlist does not evict newly touched symbol on same-ms tie with disk entry', t => {
  const dir = makeTempDir(t);
  let clock = 5000;
  const wl = createHeatmapWatchlist({
    dataDirectory: dir,
    defaults: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    maxSymbols: 2,
    now: () => clock,
  });

  wl.touchSymbol('crypto', 'AAAUSDT');
  // Same millisecond touch for a new symbol must evict AAAUSDT, never BBBUSDT
  wl.touchSymbol('crypto', 'BBBUSDT');

  assert.equal(wl.hasSymbol('crypto', 'BTCUSDT'), true);
  assert.equal(wl.hasSymbol('crypto', 'BBBUSDT'), true);
  assert.equal(wl.hasSymbol('crypto', 'AAAUSDT'), false);
});
