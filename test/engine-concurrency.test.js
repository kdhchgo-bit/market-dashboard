import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { createMarketEngine } from '../market-service.mjs';

const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function makeTempRanks(dir, data) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify(data ?? {
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  return file;
}

function makeDailyKlines(count, endSec) {
  const dayStart = Math.floor(endSec / 86400) * 86400;
  return Array.from({ length: count }, (_, i) => [
    (dayStart - (count - i) * 86400) * 1000,
    '100',
    '105',
    '95',
    String(100 + i),
    String(50 + i),
  ]);
}

function countResources(list) {
  const counts = Object.create(null);
  for (const name of list) {
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

test('AbortSignal on slow/shared search.all aborts caller wait immediately without cancelling sibling caller', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-conc-search-'));
  const ranksFile = makeTempRanks(dir);
  const catalogDeferred = createDeferred();
  let fetchCount = 0;
  let fetchSignal;

  t.mock.method(globalThis, 'fetch', (url, init) => {
    const u = String(url);
    if (u.includes('/market/all')) {
      fetchCount += 1;
      fetchSignal = init?.signal;
      return catalogDeferred.promise;
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = engine.call('search.all', { market: 'upbit', q: 'UPBIT:BTC' }, { signal: c1.signal });
  const p2 = engine.call('search.all', { market: 'upbit', q: 'UPBIT:ETH' }, { signal: c2.signal });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCount, 1);
  assert.ok(fetchSignal);
  assert.equal(fetchSignal.aborted, false);

  let p2Settled = false;
  p2.then(() => { p2Settled = true; }, () => { p2Settled = true; });

  // Abort caller 1 while the underlying fetch is still unresolved.
  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED' });

  // Shared in-flight catalog fetch and sibling caller must remain intact.
  assert.equal(fetchCount, 1);
  assert.equal(fetchSignal.aborted, false);
  assert.equal(p2Settled, false);

  catalogDeferred.resolve(Response.json([
    { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
    { market: 'KRW-ETH', korean_name: '이더리움', english_name: 'Ethereum' },
  ]));

  const rows = await p2;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].symbol, 'KRW-ETH');
  assert.equal(rows[0].exchange, 'upbit');
});

test('AbortSignal on slow/shared bars.get (shared kiwoomToken & shared catalog) aborts caller immediately without cancelling sibling', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-conc-bars-'));
  const ranksFile = makeTempRanks(dir);
  const tokenDeferred = createDeferred();
  const exchangeInfoDeferred = createDeferred();
  let tokenFetchCount = 0;
  let tokenFetchSignal;
  let exchangeInfoFetchCount = 0;
  let exchangeInfoSignal;
  const chartRequestedSymbols = [];

  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  const spotKlines = Array.from({ length: 10 }, (_, i) => [
    (baseMin - (9 - i) * 60) * 1000,
    '100', '105', '95', String(100 + i), String(10 + i),
  ]);

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = String(url);
    if (u.endsWith('/oauth2/token')) {
      tokenFetchCount += 1;
      tokenFetchSignal = init?.signal;
      return tokenDeferred.promise;
    }
    if (u.endsWith('/api/dostk/chart')) {
      const body = JSON.parse(init.body);
      chartRequestedSymbols.push(body.stk_cd);
      const now = new Date((baseMin - 60) * 1000);
      const seoulStamp = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(now).replaceAll(/[-: ]/g, '');
      return Response.json({
        return_code: 0,
        stk_min_pole_chart_qry: [{
          cntr_tm: seoulStamp,
          open_pric: '70000',
          high_pric: '71000',
          low_pric: '69500',
          cur_prc: '70500',
          trde_qty: '100',
        }],
      });
    }
    if (u.includes('/exchangeInfo')) {
      exchangeInfoFetchCount += 1;
      exchangeInfoSignal = init?.signal;
      return exchangeInfoDeferred.promise;
    }
    if (u.includes('/klines')) {
      return Response.json(spotKlines);
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({ kiwoomAppKey: 'test-key', kiwoomSecretKey: 'test-secret' }),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. kr bars.get shares in-flight kiwoomToken across concurrent callers.
  const kc1 = new AbortController();
  const kc2 = new AbortController();
  const kp1 = engine.call('bars.get', {
    market: 'kr',
    symbol: '005930',
    interval: '15m',
    from: baseMin - 3600,
    to: baseMin + 60,
  }, { signal: kc1.signal });
  const kp2 = engine.call('bars.get', {
    market: 'kr',
    symbol: '000660',
    interval: '15m',
    from: baseMin - 3600,
    to: baseMin + 60,
  }, { signal: kc2.signal });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tokenFetchCount, 1);
  assert.ok(tokenFetchSignal);
  assert.equal(tokenFetchSignal.aborted, false);

  let kp2Settled = false;
  kp2.then(() => { kp2Settled = true; }, () => { kp2Settled = true; });

  kc1.abort();
  await assert.rejects(kp1, { code: 'ABORTED' });
  assert.equal(tokenFetchSignal.aborted, false);
  assert.equal(kp2Settled, false);

  tokenDeferred.resolve(Response.json({
    token: 'mock-kiwoom-token',
    expires_dt: '20991231235959',
  }));

  const krRes = await kp2;
  assert.equal(krRes.source, '키움');
  assert.equal(krRes.quality.mode, 'realtime');
  assert.deepEqual(chartRequestedSymbols, ['000660']);

  // 2. spot bars.get shares in-flight catalog('spot') for tickSize without cancelling sibling.
  const sc1 = new AbortController();
  const sc2 = new AbortController();
  const sp1 = engine.call('bars.get', {
    market: 'spot',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: baseMin - 600,
    to: baseMin + 60,
  }, { signal: sc1.signal });
  const sp2 = engine.call('bars.get', {
    market: 'spot',
    symbol: 'ETHUSDT',
    interval: '1m',
    from: baseMin - 600,
    to: baseMin + 60,
  }, { signal: sc2.signal });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(exchangeInfoFetchCount, 1);
  assert.ok(exchangeInfoSignal);
  assert.equal(exchangeInfoSignal.aborted, false);

  let sp2Settled = false;
  sp2.then(() => { sp2Settled = true; }, () => { sp2Settled = true; });

  sc1.abort();
  await assert.rejects(sp1, { code: 'ABORTED' });
  assert.equal(exchangeInfoSignal.aborted, false);
  assert.equal(sp2Settled, false);

  exchangeInfoDeferred.resolve(Response.json({
    symbols: [
      {
        symbol: 'BTCUSDT',
        status: 'TRADING',
        isSpotTradingAllowed: true,
        baseAsset: 'BTC',
        quoteAsset: 'USDT',
        filters: [
          { filterType: 'PRICE_FILTER', tickSize: '0.01' },
          { filterType: 'LOT_SIZE', stepSize: '0.001' },
        ],
      },
      {
        symbol: 'ETHUSDT',
        status: 'TRADING',
        isSpotTradingAllowed: true,
        baseAsset: 'ETH',
        quoteAsset: 'USDT',
        filters: [
          { filterType: 'PRICE_FILTER', tickSize: '0.05' },
          { filterType: 'LOT_SIZE', stepSize: '0.001' },
        ],
      },
    ],
  }));

  const spotRes = await sp2;
  assert.equal(spotRes.source, 'Binance 현물');
  assert.equal(spotRes.tick, 0.05);
  assert.ok(spotRes.bars.length > 0);
});

test('AbortSignal on slow/shared screener.page aborts caller immediately without cancelling sibling shared work', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-conc-screener-'));
  const ranksFile = makeTempRanks(dir, {
    fetchedAt: '2026-11-25T00:00:00.000Z',
    crypto: [
      { rank: 1, symbol: 'COIN0USDT', name: 'Coin 0', exchange: 'spot', instrument: 'COIN0USDT' },
      { rank: 2, symbol: 'COIN1USDT', name: 'Coin 1', exchange: 'spot', instrument: 'COIN1USDT' },
    ],
  });

  const deferredBySymbol = new Map();
  const signalBySymbol = new Map();
  let klineFetchCount = 0;
  const asOf = Math.floor(Date.now() / 1000);
  const validKlines = makeDailyKlines(30, asOf);

  t.mock.method(globalThis, 'fetch', (url, init) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/klines')) {
      const symbol = u.searchParams.get('symbol');
      klineFetchCount += 1;
      signalBySymbol.set(symbol, init?.signal);
      if (!deferredBySymbol.has(symbol)) {
        deferredBySymbol.set(symbol, createDeferred());
      }
      return deferredBySymbol.get(symbol).promise;
    }
    throw new Error('Unexpected fetch URL: ' + u.toString());
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf }, { signal: c1.signal });

  // Wait until caller 1's shared lane jobs have reached fetch().
  for (let i = 0; i < 40 && klineFetchCount < 2; i++) {
    await sleep(5);
  }
  assert.equal(klineFetchCount, 2);

  // Start sibling caller 2 and give its async ranks readFile a moment to join waitEntry (activeWaiters=2).
  const p2 = engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf }, { signal: c2.signal });
  await sleep(25);
  assert.equal(klineFetchCount, 2);
  assert.equal(signalBySymbol.get('COIN0USDT')?.aborted, false);
  assert.equal(signalBySymbol.get('COIN1USDT')?.aborted, false);

  let p2Settled = false;
  p2.then(() => { p2Settled = true; }, () => { p2Settled = true; });

  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED' });

  // Sibling waiter keeps activeWaiters > 0, so shared tasks are not aborted and not duplicated.
  assert.equal(klineFetchCount, 2);
  assert.equal(signalBySymbol.get('COIN0USDT')?.aborted, false);
  assert.equal(signalBySymbol.get('COIN1USDT')?.aborted, false);
  assert.equal(p2Settled, false);

  deferredBySymbol.get('COIN0USDT').resolve(Response.json(validKlines));
  deferredBySymbol.get('COIN1USDT').resolve(Response.json(validKlines));

  const page = await p2;
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].error, undefined);
  assert.equal(page.items[1].error, undefined);
  assert.ok(Number.isFinite(page.items[0].rsi));
  assert.ok(Number.isFinite(page.items[0].relativeVolume));
});

test('trades shared hub: 50ms batching, maxInFlight=4 ACK flow control, queue cap overflow resyncRequired, and unsub refcount cleanup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-conc-trades-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];
  const MockWebSocket = createMockWebSocketClass(sockets);

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events1 = [];
  const events2 = [];
  const events3 = [];
  const sub1 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => events1.push(ev));
  const sub2 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => {
    events2.push(ev);
    if (ev.type === 'trades') sub2.ack();
  });
  const sub3 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => {
    events3.push(ev);
    if (ev.type === 'trades') sub3.ack();
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);
  const [ws1] = sockets;
  ws1.emitOpen();

  assert.equal(events1[0].type, 'open');
  assert.equal(events1[1].type, 'status');

  // 1. 50ms batching window: rapid ticks must not flush before 50ms, then arrive as 1 batch.
  for (let i = 1; i <= 4; i++) {
    ws1.emitMessage({ e: 'aggTrade', T: 1700000000000 + i * 10, p: String(100 + i), q: '1', m: false, a: i });
  }
  assert.equal(events1.filter(e => e.type === 'trades').length, 0);
  await sleep(75);
  const batch1 = events1.filter(e => e.type === 'trades');
  assert.equal(batch1.length, 1);
  assert.equal(batch1[0].items.length, 4);

  // 2. maxInFlight=4 ACK flow control: send 3 more batches so sub1 reaches 4 unacked deliveries.
  for (let b = 2; b <= 4; b++) {
    ws1.emitMessage({ e: 'aggTrade', T: 1700000001000 + b * 100, p: String(110 + b), q: '1', m: true, a: 10 + b });
    await sleep(75);
  }
  assert.equal(events1.filter(e => e.type === 'trades').length, 4);

  // 5th batch while sub1 has 4 unacked batches is held in queue (sub2/sub3 still receive it).
  ws1.emitMessage({ e: 'aggTrade', T: 1700000002000, p: '120', q: '2', m: false, a: 50 });
  await sleep(75);
  assert.equal(events1.filter(e => e.type === 'trades').length, 4);
  assert.equal(events2.filter(e => e.type === 'trades').length, 5);
  assert.equal(events3.filter(e => e.type === 'trades').length, 5);

  // Explicit seq ACK (seq=3 is first trades batch after open=1, status=2) releases 1 slot and flushes queued batch.
  sub1.ack(3);
  assert.equal(events1.filter(e => e.type === 'trades').length, 5);
  assert.equal(events1.filter(e => e.type === 'trades')[4].items[0].id, 50);

  // 3. Queue cap overflow (maxQueuedTrades=2000): sub1 is back at maxInFlight=4 (seqs 4,5,6,7).
  // Push 2250 ticks -> oldest 250 must be dropped with resyncRequired=true when flushed.
  for (let i = 0; i < 2250; i++) {
    ws1.emitMessage({ e: 'aggTrade', T: 1700000010000 + i, p: '130', q: '1', m: false, a: 1000 + i });
  }
  await sleep(75);
  assert.equal(events1.filter(e => e.type === 'trades').length, 5);
  assert.equal(events2.filter(e => e.type === 'trades')[5].items.length, 2250);

  sub1.ack(4);
  const sub1Batches = events1.filter(e => e.type === 'trades');
  assert.equal(sub1Batches.length, 6);
  const overflowBatch = sub1Batches[5];
  assert.equal(overflowBatch.items.length, 2000);
  assert.equal(overflowBatch.dropped, 250);
  assert.equal(overflowBatch.resyncRequired, true);
  assert.equal(overflowBatch.items[0].id, 1250);
  assert.equal(overflowBatch.items.at(-1).id, 3249);

  // Cumulative ACK clears remaining in-flight seqs and next batch has no resyncRequired flag.
  sub1.ack(8);
  ws1.emitMessage({ e: 'aggTrade', T: 1700000020000, p: '135', q: '1', m: false, a: 4000 });
  await sleep(75);
  const cleanBatch = events1.filter(e => e.type === 'trades')[6];
  assert.equal(cleanBatch.items[0].id, 4000);
  assert.equal(cleanBatch.resyncRequired, undefined);
  assert.equal(cleanBatch.dropped, undefined);

  // 4. unsub refcount cleanup: socket stays open until the last subscriber closes.
  sub1.close();
  sub1.close(); // idempotent double-close
  assert.equal(ws1.closeCalls, 0);

  sub2.close();
  assert.equal(ws1.closeCalls, 0);

  // sub3 still receives live trades after sub1 & sub2 unsubscribed.
  ws1.emitMessage({ e: 'aggTrade', T: 1700000030000, p: '140', q: '1', m: false, a: 4001 });
  await sleep(75);
  assert.equal(events3.filter(e => e.type === 'trades').at(-1).items[0].id, 4001);

  sub3.close();
  assert.equal(ws1.closeCalls, 1);
  assert.equal(ws1.readyState, MockWebSocket.CLOSED);

  // Resubscribing after refcount hit 0 creates a fresh WebSocket hub.
  const sub4 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 2);
  sub4.close();
  assert.equal(sockets[1].closeCalls, 1);
});

test('engine.close() (shutdown) cleans up all timers, sockets, in-flight RPCs, and SQLite handles with 0 lingering handles', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-conc-shutdown-'));
  const ranksFile = makeTempRanks(dir);
  const historyFile = join(dir, 'order-history.sqlite');
  const wsSockets = [];
  const MockWebSocket = createMockWebSocketClass(wsSockets);
  const tcpSockets = [];

  function mockConnect() {
    const sock = new Duplex({
      read() {},
      write(_chunk, _enc, done) { done(); },
    });
    sock.setTimeout = () => sock;
    tcpSockets.push(sock);
    return sock;
  }

  let fetchCallsAfterClose = 0;
  let closedDone = false;
  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  const klines = Array.from({ length: 25 }, (_, i) => [
    (baseMin - (24 - i) * 60) * 1000,
    '100', '105', '95', String(100 + i), String(10 + i),
  ]);

  let pendingFetchSignal;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (closedDone) fetchCallsAfterClose += 1;
    const u = String(url);
    if (u.includes('/klines')) return Promise.resolve(Response.json(klines));
    if (u.includes('/depth')) {
      return Promise.resolve(Response.json({ bids: [['100', '2']], asks: [['101', '3']] }));
    }
    if (u.includes('/aggTrades')) {
      return Promise.resolve(Response.json([
        { a: 1, T: (nowSec + 1) * 1000, p: '100.5', q: '1', m: false },
      ]));
    }
    if (u.includes('nasdaqtraded.txt')) {
      pendingFetchSignal = init?.signal;
      return new Promise(() => {}); // intentionally slow pending RPC
    }
    return Promise.resolve(Response.json([]));
  });

  const baselineResources = countResources(process.getActiveResourcesInfo());

  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({ databentoApiKey: 'db-shutdown-test-key' }),
    alertPollMs: 40,
    historyPollMs: 40,
    WebSocket: MockWebSocket,
    connect: mockConnect,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. Arm alert monitor & dirty state so monitor poll interval & flush-on-close are exercised.
  await engine.call('alerts.change', {
    action: 'bulk',
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingUp',
    value: 50,
    instruments: [{ exchange: 'spot', symbol: 'BTCUSDT' }],
  });

  // 2. Enable orderHistory SQLite recording and wait for initial SQLite write + active poll timer.
  const rec = await engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: true });
  assert.equal(rec.enabled, true);
  for (let i = 0; i < 20; i++) {
    await sleep(20);
    const snap = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: baseMin - 60,
      to: baseMin + 120,
    });
    if (snap.books.length && snap.bars.length) break;
  }
  assert.equal(existsSync(historyFile), true);

  // 3. Start trades hub with pending 50ms batchTimer and depth hub with 1500ms interval timer.
  const tradeEvents = [];
  engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => tradeEvents.push(ev));
  engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(wsSockets.length, 1);
  assert.equal(tcpSockets.length, 1);
  wsSockets[0].emitOpen();
  wsSockets[0].emitMessage({ e: 'aggTrade', T: 1700000000000, p: '100', q: '1', m: false, a: 99 });

  // 4. Start a slow in-flight RPC on an uncached market ('us') and confirm timers/resources exist before close.
  const pendingRpc = engine.call('search.all', { market: 'us', q: 'US:AAPL' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(pendingFetchSignal);
  assert.equal(pendingFetchSignal.aborted, false);

  const beforeCloseResources = countResources(process.getActiveResourcesInfo());
  assert.ok((beforeCloseResources.Timeout ?? 0) > (baselineResources.Timeout ?? 0));

  // Shutdown (engine.close) and verify idempotency.
  await engine.close();
  closedDone = true;
  await engine.close();

  // In-flight RPC, sockets, and timers cleaned up immediately; pending 50ms trade batch did not fire.
  await assert.rejects(pendingRpc, { code: 'ABORTED' });
  assert.equal(pendingFetchSignal.aborted, true);
  assert.equal(wsSockets[0].closeCalls, 1);
  assert.equal(tcpSockets[0].destroyed, true);

  await sleep(90);
  assert.equal(tradeEvents.filter(e => e.type === 'trades').length, 0);
  assert.equal(fetchCallsAfterClose, 0);

  // SQLite WAL truncated & database lock released.
  const walFile = historyFile + '-wal';
  assert.ok(!existsSync(walFile) || statSync(walFile).size === 0);
  const { DatabaseSync } = require('node:sqlite');
  const probeDb = new DatabaseSync(historyFile, { timeout: 100 });
  try {
    probeDb.exec('BEGIN IMMEDIATE; ROLLBACK;');
  } finally {
    probeDb.close();
  }

  // Post-close RPC/subscribe calls are rejected cleanly.
  await assert.rejects(engine.call('access.get'), { code: 'UNAVAILABLE' });
  assert.throws(() => engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, () => {}), { code: 'UNAVAILABLE' });

  // Verify 0 lingering Timeout handles compared to baseline.
  await new Promise(resolve => setImmediate(resolve));
  const afterCloseResources = countResources(process.getActiveResourcesInfo());
  assert.ok(
    (afterCloseResources.Timeout ?? 0) <= (baselineResources.Timeout ?? 0),
    `Expected no lingering Timeout handles (baseline=${baselineResources.Timeout ?? 0}, afterClose=${afterCloseResources.Timeout ?? 0})`
  );

  // On Windows, rmSync confirms no open SQLite/file handles block directory removal.
  rmSync(dir, { recursive: true, force: true });
  assert.equal(existsSync(dir), false);
});
