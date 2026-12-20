import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createMockWebSocketClass(instances) {
  return class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      super();
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      this.closeCalls = 0;
      instances.push(this);
    }

    send(data) {
      this.sent.push(data);
    }

    close() {
      this.closeCalls += 1;
      if (this.readyState >= MockWebSocket.CLOSING) return;
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }

    emitOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    }
  };
}

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'crypto', instrument: 'BTCUSDT' }],
  }));
  return file;
}

test('footprint.backfill and footprint.reaggregate wire tradeBackfill, progress events, and processor reaggregation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r3-backfill-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);

  // Align to today's UTC midnight + 5 minutes so REST aggTrades path is used
  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 4 * 60_000;

  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    fetchCalls += 1;
    if (u.includes('/fapi/v1/aggTrades')) {
      return Response.json([
        { a: 1, p: '100', q: '2', T: fromMs + 5000, m: false },
        { a: 2, p: '101', q: '1', T: fromMs + 65_000, m: true },
        { a: 3, p: '102', q: '3', T: fromMs + 125_000, m: false },
      ]);
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => events.push(ev));
  await new Promise(resolve => setImmediate(resolve));
  sockets[0].emitOpen();

  const bfResult = await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  assert.equal(bfResult.state, 'completed');
  assert.equal(bfResult.progress, 1);
  assert.equal(bfResult.fetchedTicks, 3);
  assert.equal(bfResult.bars.length, 3);

  const backfillEvents = events.filter(e => e.type === 'backfill');
  assert.ok(backfillEvents.some(e => e.state === 'running'));
  assert.ok(backfillEvents.some(e => e.state === 'completed' && e.progress === 1));

  const fpEvent = events.find(e => e.type === 'footprint' && e.bars.length === 3);
  assert.ok(fpEvent, 'subscriber should receive merged footprint bars');
  assert.equal(fpEvent.bars[0].delta, 2);
  assert.equal(fpEvent.bars[1].delta, -1);
  assert.equal(fpEvent.bars[2].delta, 3);

  // Reaggregate from 1m to 5m without any additional fetch calls
  const callsBeforeReagg = fetchCalls;
  const reagg = await engine.call('footprint.reaggregate', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    nextInterval: '5m',
  });
  assert.equal(fetchCalls, callsBeforeReagg);
  assert.equal(reagg.interval, '5m');
  assert.equal(reagg.bars.length, 1);
  assert.equal(reagg.bars[0].delta, 4);

  sub.close();
});

test('backfill.cancel aborts in-flight footprint.backfill and emits aborted status', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r3-cancel-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);

  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 120_000;

  let fetchStarted;
  const fetchStartedPromise = new Promise(resolve => { fetchStarted = resolve; });

  t.mock.method(globalThis, 'fetch', (_url, init) => {
    fetchStarted();
    return new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => events.push(ev));
  await new Promise(resolve => setImmediate(resolve));
  sockets[0].emitOpen();

  const backfillPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  await fetchStartedPromise;
  const cancelRes = await engine.call('backfill.cancel', { market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(cancelRes.cancelled, true);

  await assert.rejects(backfillPromise, err => err?.code === 'ABORTED');
  assert.ok(events.some(e => e.type === 'backfill' && e.state === 'aborted'));

  const idleCancel = await engine.call('backfill.cancel', { market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(idleCancel.cancelled, false);

  sub.close();
});

test('createFootprintHub marks us/kr public delayed sample market with sampleOnly: true', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r3-sample-'));
  const ranksFile = makeTempRanks(dir);

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('api.nasdaq.com/api/quote/AAPL/')) {
      const sampleRows = [
        { time: '10:00:01', price: '$150.10', shareVolume: '5' },
        { time: '10:00:00', price: '$150.00', shareVolume: '10' },
      ];
      return Response.json({
        data: {
          message: ['Last updated Nov 26, 2026'],
          lastUpdateInfo: ['Last updated Nov 26, 2026'],
          rows: sampleRows,
          tradeDetailTable: { rows: sampleRows },
        },
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe('footprint', { market: 'us', symbol: 'AAPL', interval: '1m' }, ev => events.push(ev));
  for (let i = 0; i < 30; i++) {
    if (events.some(e => e.type === 'footprint')) break;
    await sleep(20);
  }

  const qualityEv = events.find(e => e.type === 'quality');
  assert.ok(qualityEv);
  assert.equal(qualityEv.quality.sampleOnly, true);
  const fpEv = events.find(e => e.type === 'footprint');
  assert.ok(fpEv);
  assert.equal(fpEv.sampleOnly, true);

  sub.close();
});

test('enableWatchlistDepthRecorder starts watchlist depth recording and stops on engine.close()', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r3-depthrec-'));
  const ranksFile = makeTempRanks(dir);
  const tickConfigFile = join(dir, 'watchlist.json');
  writeFileSync(tickConfigFile, JSON.stringify({
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
  }));

  let depthFetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      depthFetchCalls += 1;
      return Response.json({
        bids: [['100.0', '2.5'], ['99.5', '5.0']],
        asks: [['100.5', '1.25'], ['101.0', '3.0']],
      });
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    tickConfigFile,
    enableWatchlistDepthRecorder: true,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  for (let i = 0; i < 30; i++) {
    if (engine.tickRecorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' }).some(r => r.type === 'depth')) break;
    await sleep(20);
  }

  const records = engine.tickRecorder.readRecords({ market: 'crypto', symbol: 'BTCUSDT' });
  assert.ok(records.some(r => r.type === 'depth'));

  await engine.close();
  const callsAfterClose = depthFetchCalls;
  await sleep(1600);
  assert.equal(depthFetchCalls, callsAfterClose);
});

test('heatmap.history builds columns from recorded depth snapshots and downsamples to maxColumns', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r3-hmhistory-'));
  const ranksFile = makeTempRanks(dir);

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const t0 = 1700000000000;
  for (let i = 0; i < 10; i++) {
    engine.tickRecorder.recordDepth('crypto', 'BTCUSDT', {
      kind: 'snapshot',
      t: t0 + i * 1500,
      bids: [[100 - i * 0.5, 2 + i], [99.5 - i * 0.5, 4]],
      asks: [[100.5 + i * 0.5, 1.5], [101 + i * 0.5, 3]],
    });
  }

  const res = await engine.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: t0,
    to: t0 + 9 * 1500,
    maxColumns: 4,
  });

  assert.equal(res.columns.length, 4);
  assert.equal(res.bucket, 0.5);
  assert.deepEqual(res.coverage, {
    from: t0,
    to: t0 + 9 * 1500,
    count: 4,
  });
  assert.equal(res.columns[0].observed, t0);
  assert.equal(res.columns[3].observed, t0 + 9 * 1500);
  assert.ok(res.columns[0].v instanceof Float32Array);
});
