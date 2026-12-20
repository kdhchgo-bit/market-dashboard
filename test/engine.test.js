import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { catalog, request } from '../feeds/catalog.mjs';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';
import { createOrderHistory } from '../feeds/order-history.mjs';
import { stockBars } from '../feeds/public-prices.mjs';
import { publicTrades } from '../feeds/public-trades.mjs';
import { createScreener } from '../feeds/screener.mjs';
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

    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  return file;
}

test('createMarketEngine runs standalone without HTTP, handles 12 RPC methods, prototype guard and WAL checkpoint on close', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-engine-'));
  const ranksFile = makeTempRanks(dir);
  const historyFile = join(dir, 'order-history.sqlite');
  let secrets = {};

  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  const klines = Array.from({ length: 30 }, (_, i) => [
    (baseMin - (29 - i) * 60) * 1000,
    '100', '105', '95', String(100 + i), String(10 + i),
  ]);

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/exchangeInfo')) {
      return Response.json({
        symbols: [{
          symbol: 'BTCUSDT',
          status: 'TRADING',
          isSpotTradingAllowed: true,
          baseAsset: 'BTC',
          quoteAsset: 'USDT',
          filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.01' },
            { filterType: 'LOT_SIZE', stepSize: '0.001' },
          ],
        }],
      });
    }
    if (u.includes('/klines')) return Response.json(klines);
    if (u.includes('/depth')) {
      return Response.json({
        bids: [['99.5', '2.5'], ['99.0', '5']],
        asks: [['100.5', '1.25'], ['101.0', '3']],
      });
    }
    if (u.includes('/aggTrades')) {
      return Response.json([
        { a: 101, T: (nowSec + 2) * 1000, p: '100.5', q: '2', m: false },
        { a: 102, T: (nowSec + 5) * 1000, p: '100.0', q: '1.5', m: true },
      ]);
    }
    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => secrets,
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Prototype access must be blocked via Object.hasOwn.
  await assert.rejects(engine.call('toString'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(engine.call('__proto__'), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => engine.subscribe('toString', {}, () => {}), { code: 'INVALID_ARGUMENT' });

  // 1. access.get (dynamic secrets)
  assert.deepEqual(await engine.call('access.get'), { kr: false, us: false, usDepth: false });
  secrets = { kiwoomAppKey: 'k', kiwoomSecretKey: 's', alpacaKeyId: 'a', alpacaSecretKey: 'b', databentoApiKey: 'd' };
  engine.updateSecrets(() => secrets);
  assert.deepEqual(await engine.call('access.get'), { kr: true, us: true, usDepth: true });

  // 2. ranks.get
  const ranks = await engine.call('ranks.get');
  assert.equal(ranks.crypto[0].instrument, 'BTCUSDT');

  // 3. screener.page
  const screen = await engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0 });
  assert.equal(screen.items.length, 1);
  assert.equal(screen.items[0].symbol, 'BTCUSDT');

  // 4. search.all & 5. search.symbols
  const allMatches = await engine.call('search.all', { market: 'spot', q: 'BINANCE:BTC' });
  assert.equal(allMatches[0].symbol, 'BTCUSDT');
  const symMatches = await engine.call('search.symbols', { market: 'spot', q: 'BTC' });
  assert.equal(symMatches[0].symbol, 'BTCUSDT');

  // 6. bars.get
  const barsRes = await engine.call('bars.get', {
    market: 'spot',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: baseMin - 30 * 60,
    to: baseMin + 60,
  });
  assert.ok(barsRes.bars.length > 0);
  assert.equal(barsRes.source, 'Binance 현물');
  assert.equal(barsRes.tick, 0.01);
  assert.equal(barsRes.quality.mode, 'realtime');

  // 7. depth.snapshot (normalizes string levels to [number, number])
  const depth = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(depth.bids, [[99.5, 2.5], [99, 5]]);
  assert.deepEqual(depth.asks, [[100.5, 1.25], [101, 3]]);
  assert.equal(depth.quality.mode, 'realtime');

  // 8. prints.get
  await assert.rejects(engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: 'abc' }), { code: 'INVALID_ARGUMENT' });
  const prints = await engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT' });
  assert.equal(prints.prints.length, 2);
  assert.equal(prints.quality.mode, 'realtime');

  // 9. alerts.get & 10. alerts.change
  await engine.call('alerts.change', { action: 'settings', enabled: false });
  const bulkChange = await engine.call('alerts.change', {
    action: 'bulk',
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingUp',
    value: 50,
    instruments: [{ exchange: 'us', symbol: 'AAPL' }, { exchange: 'kr', symbol: '005930' }],
  });
  assert.deepEqual(bulkChange.bulkResult, { created: 2, existing: 0 });
  assert.equal(bulkChange.snapshot.rules.length, 2);
  const alertsSnap = await engine.call('alerts.get');
  assert.equal(alertsSnap.rules.length, 2);

  // 11. orderHistory.setRecording & 12. orderHistory.read
  const rec = await engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: true });
  assert.equal(rec.enabled, true);
  let hist;
  for (let i = 0; i < 20; i++) {
    await sleep(25);
    hist = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: baseMin - 60,
      to: baseMin + 120,
    });
    if (hist.books.length && hist.bars.length) break;
  }
  assert.equal(hist.books.length, 1);
  assert.equal(hist.bars.length, 1);
  assert.equal(existsSync(historyFile), true);

  // Close engine and verify WAL checkpoint truncated & closed engine rejects calls.
  await engine.close();
  const walFile = historyFile + '-wal';
  assert.ok(!existsSync(walFile) || statSync(walFile).size === 0);
  await assert.rejects(engine.call('access.get'), { code: 'UNAVAILABLE' });
});

test('cancellation propagation isolates shared in-flight catalog, composes timeout, avoids screener error cache pollution, and stops fallbacks', async t => {
  let fetchHandler;
  t.mock.method(globalThis, 'fetch', (...args) => fetchHandler(...args));

  // 1. request() composes caller signal with 10s timeout instead of dropping timeout
  let seenFetchSignal;
  const reqController = new AbortController();
  fetchHandler = async (_url, init) => {
    seenFetchSignal = init.signal;
    return Response.json({ ok: true });
  };
  await request('https://api.binance.com/api/v3/ping', { signal: reqController.signal });
  assert.ok(seenFetchSignal);
  assert.notEqual(seenFetchSignal, reqController.signal);
  assert.equal(seenFetchSignal.aborted, false);
  reqController.abort();
  assert.equal(seenFetchSignal.aborted, true);

  // 2. catalog() shared in-flight: aborting caller 1 rejects caller 1 only; caller 2 completes
  let resolveUpbit;
  let upbitFetchCalls = 0;
  let upbitFetchSignal;
  fetchHandler = (_url, init) => {
    upbitFetchCalls += 1;
    upbitFetchSignal = init.signal;
    return new Promise(resolve => {
      resolveUpbit = () => resolve(Response.json([{ market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' }]));
    });
  };
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = catalog('upbit', { signal: c1.signal });
  const p2 = catalog('upbit', { signal: c2.signal });
  c1.abort();
  await assert.rejects(p1, err => err.name === 'AbortError');
  assert.equal(upbitFetchCalls, 1);
  assert.equal(upbitFetchSignal.aborted, false);
  resolveUpbit();
  const rows = await p2;
  assert.equal(rows[0].symbol, 'KRW-BTC');

  // 3. screener: aborting while queued skips remaining loadCandles and does not pollute 15s error cache
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-screener-cancel-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    crypto: Array.from({ length: 6 }, (_, i) => ({
      rank: i + 1,
      symbol: `COIN${i}USDT`,
      name: `Coin ${i}`,
      exchange: 'spot',
      instrument: `COIN${i}USDT`,
    })),
  }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const loadCalls = [];
  let notifyFirstStarted;
  const firstStarted = new Promise(resolve => { notifyFirstStarted = resolve; });
  const screenController = new AbortController();
  const screenPage = createScreener(async (_exchange, symbol, _interval, _from, _to, { signal } = {}) => {
    loadCalls.push(symbol);
    if (loadCalls.length === 1 && signal) {
      notifyFirstStarted();
      await new Promise((_resolve, reject) => {
        if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    return { source: 'spot', bars: [{ time: 0, close: 10, volume: 1 }] };
  }, { ranksFile });

  const abortedRun = screenPage({ group: 'crypto', interval: 'D', offset: 0 }, { signal: screenController.signal });
  await firstStarted;
  screenController.abort();
  await assert.rejects(abortedRun, err => err.name === 'AbortError');
  const callsAtAbort = loadCalls.length;
  assert.ok(callsAtAbort <= 3);

  // Subsequent non-aborted call must re-fetch (no 15s error cache entry left behind)
  const cleanRun = await screenPage({ group: 'crypto', interval: 'D', offset: 0 });
  assert.equal(cleanRun.items.length, 6);
  assert.equal(cleanRun.items[0].close, 10);
  assert.equal(cleanRun.items[0].error, undefined);

  // 4. stockBars fallback catch must not query secondary source when aborted
  const stockCtrl = new AbortController();
  let stockFetchCount = 0;
  fetchHandler = async () => {
    stockFetchCount += 1;
    stockCtrl.abort();
    throw new DOMException('Aborted', 'AbortError');
  };
  await assert.rejects(stockBars('us', 'AAPL', 'D', 1700000000, 1700086400, { signal: stockCtrl.signal }), err => err.name === 'AbortError');
  assert.equal(stockFetchCount, 1);

  // 5. publicTrades Upbit BigInt comparison & pagination abort rethrow
  const upbitCtrl = new AbortController();
  let pageNo = 0;
  fetchHandler = async () => {
    pageNo += 1;
    if (pageNo === 1) {
      const batch = Array.from({ length: 500 }, (_, i) => ({
        timestamp: 1700000000000 + i,
        trade_price: 100,
        trade_volume: 1,
        ask_bid: 'BID',
        sequential_id: 1000 - i,
      }));
      return Response.json(batch);
    }
    upbitCtrl.abort();
    throw new DOMException('Aborted', 'AbortError');
  };
  await assert.rejects(publicTrades('upbit', 'KRW-BTC', '1', { signal: upbitCtrl.signal }), err => err.name === 'AbortError');

  // Verify Upbit numeric string ordering ('99' < '100' fails lexicographically, works with BigInt)
  let upbitBigIntPage = 0;
  fetchHandler = async () => {
    upbitBigIntPage += 1;
    if (upbitBigIntPage === 1) {
      const rows = Array.from({ length: 500 }, (_, i) => ({
        timestamp: 1700000000000 + i,
        trade_price: 100,
        trade_volume: 1,
        ask_bid: 'BID',
        sequential_id: 599 - i,
      }));
      return Response.json(rows);
    }
    return Response.json([
      { timestamp: 1700000000000, trade_price: 100, trade_volume: 1, ask_bid: 'BID', sequential_id: 99 },
    ]);
  };
  const upbitRows = await publicTrades('upbit', 'KRW-BTC');
  assert.equal(upbitRows.length, 501);
  assert.equal(upbitRows[0].id, '99');

  // 6. readNasdaqBook aborts socket on signal abort
  const nasdaqSock = new Duplex({ read() {}, write(_c, _e, d) { d(); } });
  const nasdaqCtrl = new AbortController();
  readNasdaqBook(nasdaqSock, 'AAPL', 'db-key', () => {}, () => {}, { signal: nasdaqCtrl.signal });
  assert.equal(nasdaqSock.destroyed, false);
  nasdaqCtrl.abort();
  assert.equal(nasdaqSock.destroyed, true);

  // 7. orderHistory aborts job signal on setRecording(false)
  const ohDir = mkdtempSync(join(tmpdir(), 'market-desk-oh-abort-'));
  let bookAbortSignal;
  let tradeAbortSignal;
  const oh = createOrderHistory({
    file: join(ohDir, 'history.sqlite'),
    fetchBook: (_m, _s, { signal }) => {
      bookAbortSignal = signal;
      return new Promise(() => {});
    },
    fetchTrades: (_m, _s, _since, { signal }) => {
      tradeAbortSignal = signal;
      return new Promise(() => {});
    },
  });
  t.after(() => {
    oh.close();
    rmSync(ohDir, { recursive: true, force: true });
  });
  oh.setRecording({ market: 'us', symbol: 'AAPL', enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(bookAbortSignal.aborted, false);
  assert.equal(tradeAbortSignal.aborted, false);
  oh.setRecording({ market: 'us', symbol: 'AAPL', enabled: false });
  assert.equal(bookAbortSignal.aborted, true);
  assert.equal(tradeAbortSignal.aborted, true);
});

test('shared REST cache isolates caller abort from orderHistory and concurrent callers', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-rest-share-'));
  const ranksFile = makeTempRanks(dir);
  let fetchCount = 0;
  let resolveBook;
  t.mock.method(globalThis, 'fetch', url => {
    if (String(url).includes('/depth')) {
      fetchCount += 1;
      return new Promise(resolve => {
        resolveBook = () => resolve(Response.json({ bids: [['100', '2']], asks: [['101', '3']] }));
      });
    }
    return Response.json([]);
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
  const p1 = engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' }, { signal: c1.signal });
  const p2 = engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  await new Promise(resolve => setImmediate(resolve));
  c1.abort();
  await assert.rejects(p1, { code: 'ABORTED' });
  assert.equal(fetchCount, 1);

  resolveBook();
  const book2 = await p2;
  assert.deepEqual(book2.bids, [[100, 2]]);

  // Within 1500ms TTL, a third call reuses cached value without another fetch
  const book3 = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(book3.bids, [[100, 2]]);
  assert.equal(fetchCount, 1);
});

test('shared trades hub shares 1 WebSocket, batches at 50ms, enforces maxInFlight=4 & maxQueuedTrades=2000 drop+resync, and closes on last unsub', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-trades-hub-'));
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
  const sub1 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => events1.push(ev));
  const sub2 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => {
    events2.push(ev);
    if (ev.type === 'trades') sub2.ack();
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);
  const [ws] = sockets;
  ws.emitOpen();

  assert.equal(events1[0].type, 'open');
  assert.equal(events1[1].type, 'status');
  assert.equal(events2[0].type, 'open');
  assert.equal(events2[1].type, 'status');

  // Late subscriber receives immediate open + status replay without creating a 2nd socket
  const events3 = [];
  const sub3 = engine.subscribe('trades', { market: 'spot', symbol: 'BTCUSDT' }, ev => {
    events3.push(ev);
    if (ev.type === 'trades') sub3.ack();
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);
  assert.equal(events3[0].type, 'open');
  assert.equal(events3[1].type, 'status');

  // 50ms batching: 3 rapid messages arrive as 1 trades batch
  ws.emitMessage({ e: 'aggTrade', T: 1700000000000, p: '100', q: '1', m: false, a: 1 });
  ws.emitMessage({ e: 'aggTrade', T: 1700000000100, p: '101', q: '2', m: true, a: 2 });
  ws.emitMessage({ e: 'aggTrade', T: 1700000000200, p: '102', q: '3', m: false, a: 3 });
  assert.equal(events1.filter(e => e.type === 'trades').length, 0);
  await sleep(75);

  const sub1BatchesAfterFirst = events1.filter(e => e.type === 'trades');
  assert.equal(sub1BatchesAfterFirst.length, 1);
  assert.equal(sub1BatchesAfterFirst[0].items.length, 3);

  // Send 3 more 50ms batches so sub1 reaches maxInFlight=4 (without acking)
  for (let b = 2; b <= 4; b++) {
    ws.emitMessage({ e: 'aggTrade', T: 1700000000000 + b * 1000, p: String(100 + b), q: '1', m: false, a: b + 10 });
    await sleep(75);
  }
  assert.equal(events1.filter(e => e.type === 'trades').length, 4);

  // Now sub1 is at maxInFlight=4. Send 2200 trades -> overflow drops 200 oldest ticks!
  for (let i = 0; i < 2200; i++) {
    ws.emitMessage({ e: 'aggTrade', T: 1700000010000 + i, p: '105', q: '1', m: false, a: 1000 + i });
  }
  await sleep(75);

  // sub1 is still paused at 4 in-flight, while sub2 (which acks) received all 2200 trades
  assert.equal(events1.filter(e => e.type === 'trades').length, 4);
  const sub2TotalItems = events2.filter(e => e.type === 'trades').reduce((sum, e) => sum + e.items.length, 0);
  assert.equal(sub2TotalItems, 2206);

  // sub1 acks one credit (seq = 3 corresponds to first trades event after open=1, status=2)
  sub1.ack(3);
  const sub1Batches = events1.filter(e => e.type === 'trades');
  assert.equal(sub1Batches.length, 5);
  assert.equal(sub1Batches[4].items.length, 2000);
  assert.equal(sub1Batches[4].dropped, 200);
  assert.equal(sub1Batches[4].resyncRequired, true);
  assert.equal(sub1Batches[4].items[0].id, 1200);

  // Unsubscribing sub1 and sub2 keeps socket open; last unsub (sub3) closes socket
  sub1.close();
  sub2.close();
  assert.equal(ws.closeCalls, 0);
  sub3.close();
  assert.equal(ws.closeCalls, 1);
});

test('shared depth hub merges latest-wins on 1500ms interval and cleans timers/socket on last unsub and socket close', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-depth-hub-'));
  const ranksFile = makeTempRanks(dir);
  const sockets = [];

  function mockConnect() {
    const sock = new Duplex({
      read() {},
      write(_chunk, _enc, done) { done(); },
    });
    sock.setTimeout = () => sock;
    sockets.push(sock);
    return sock;
  }

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({ databentoApiKey: 'db-test-secret-12345' }),
    alertPollMs: 60000,
    historyPollMs: 60000,
    connect: mockConnect,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const ev1 = [];
  const ev2 = [];
  const s1 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, e => ev1.push(e));
  const s2 = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, e => ev2.push(e));
  assert.equal(sockets.length, 1);
  const [sock] = sockets;

  sock.emit('connect');
  assert.equal(ev1[0].type, 'open');
  assert.equal(ev2[0].type, 'open');

  // Push two depth snapshots before 1500ms tick -> latest-wins
  sock.push('cram=challenge\nsuccess=1|session_id=1\n');
  sock.push(JSON.stringify({ levels: [{ bid_px: '100', ask_px: '101', bid_sz: 5, ask_sz: 5 }] }) + '\n');
  sock.push(JSON.stringify({ levels: [{ bid_px: '102', ask_px: '103', bid_sz: 8, ask_sz: 9 }] }) + '\n');

  await sleep(1600);
  assert.equal(ev1.length, 2);
  assert.equal(ev2.length, 2);
  assert.deepEqual(ev1[1].bids, [[102, 8]]);
  assert.deepEqual(ev2[1].asks, [[103, 9]]);
  assert.ok(Number.isFinite(ev1[1].observedAt));

  // Unsubscribing first keeps socket alive; unsubscribing second destroys socket & timer
  s1.close();
  assert.equal(sock.destroyed, false);
  s2.close();
  assert.equal(sock.destroyed, true);

  // Second subscription verifies upstream socket close cleans up and notifies subscriber
  const ev3 = [];
  engine.subscribe('depth', { market: 'us', symbol: 'MSFT' }, e => ev3.push(e));
  assert.equal(sockets.length, 2);
  const sock2 = sockets[1];
  sock2.emit('connect');
  sock2.destroy();
  await sleep(20);
  assert.equal(ev3.at(-1).type, 'close');
  assert.equal(ev3.at(-1).recoverable, true);
});
