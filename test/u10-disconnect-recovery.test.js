import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { request as catalogRequest } from '../feeds/catalog.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { createStatusBar } from '../src/status-ui.js';
import { createMarketFeed } from '../src/market-data.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function makeMockElement() {
  const classes = new Set();
  return {
    textContent: '',
    title: '',
    classList: {
      add(...names) { for (const n of names) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      contains(name) { return classes.has(name); },
    },
  };
}

function makeTempEngineDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-u10-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return { dir, ranksFile };
}

test('U10-1: feeds/catalog.mjs request() attaches HTTP status and Retry-After milliseconds', async t => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  globalThis.fetch = async () => new Response('rate limited', {
    status: 429,
    headers: { 'Retry-After': '12' },
  });

  await assert.rejects(
    () => catalogRequest('https://api.binance.com/api/v3/klines'),
    err => {
      assert.equal(err.status, 429);
      assert.equal(err.retryAfterMs, 12000);
      assert.match(err.message, /api\.binance\.com HTTP 429/);
      return true;
    },
  );

  const futureDate = new Date(Date.now() + 25_000).toUTCString();
  globalThis.fetch = async () => new Response('banned', {
    status: 418,
    headers: { 'Retry-After': futureDate },
  });

  await assert.rejects(
    () => catalogRequest('https://fapi.binance.com/fapi/v1/klines'),
    err => {
      assert.equal(err.status, 418);
      assert.ok(err.retryAfterMs >= 15_000 && err.retryAfterMs <= 30_000);
      return true;
    },
  );
});

test('U10-2: market-service.mjs normalizes REST 429, 418, 5xx, timeout, and network errors into Korean guidance', async t => {
  const { dir, ranksFile } = makeTempEngineDir(t);
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  const engine = createMarketEngine({
    dataDirectory: dir,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    enableLocalOrderbook: false,
  });
  t.after(() => engine.close());

  const params = { market: 'crypto', symbol: 'BTCUSDT', interval: '1m', from: 1700000000, to: 1700003600 };

  // 429 with Retry-After
  globalThis.fetch = async () => new Response('too many', { status: 429, headers: { 'Retry-After': '15' } });
  await assert.rejects(
    () => engine.call('bars.get', params),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assert.equal(err.status, 429);
      assert.equal(err.retryable, true);
      assert.equal(err.retryAfterMs, 15000);
      assert.match(err.message, /요청 한도를 초과.*429.*15초/);
      return true;
    },
  );

  // 418 IP ban (non-retryable)
  globalThis.fetch = async () => new Response('banned', { status: 418, headers: { 'Retry-After': '60' } });
  await assert.rejects(
    () => engine.call('bars.get', params),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assert.equal(err.status, 418);
      assert.equal(err.retryable, false);
      assert.equal(err.retryAfterMs, 60000);
      assert.match(err.message, /일시 차단.*418.*60초/);
      return true;
    },
  );

  // 503 server error (retryable)
  globalThis.fetch = async () => new Response('bad gateway', { status: 503 });
  await assert.rejects(
    () => engine.call('bars.get', params),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assert.equal(err.status, 503);
      assert.equal(err.retryable, true);
      assert.match(err.message, /거래소 서버.*503/);
      return true;
    },
  );

  // TimeoutError -> 504 Korean guidance
  globalThis.fetch = async () => {
    const e = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    throw e;
  };
  await assert.rejects(
    () => engine.call('bars.get', params),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assert.equal(err.status, 504);
      assert.equal(err.retryable, true);
      assert.match(err.message, /응답 시간이 초과/);
      return true;
    },
  );

  // Network disconnect error -> 503 Korean guidance
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(
    () => engine.call('bars.get', params),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assert.equal(err.status, 503);
      assert.equal(err.retryable, true);
      assert.match(err.message, /네트워크 연결이 끊어졌거나 불안정/);
      return true;
    },
  );
});

test('U10-3: feeds/trade-backfill.mjs retries transient 5xx and network errors and recovers cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-u10-bf-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });

  const now = Date.UTC(2026, 11, 4, 12, 5, 0);
  const fromMs = now - 2 * 60_000;
  const toMs = now;
  let calls = 0;
  const sleepWaits = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    sleepImpl: async ms => { sleepWaits.push(ms); },
    enableVision: false,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return new Response('gateway error', { status: 502, headers: new Headers() });
      if (calls === 2) throw new TypeError('fetch failed');
      return new Response(JSON.stringify([
        { a: 101, T: fromMs + 1000, p: '100.0', q: '0.5', m: false },
        { a: 102, T: fromMs + 2000, p: '100.5', q: '0.25', m: true },
      ]), { status: 200, headers: new Headers({ 'x-mbx-used-weight-1m': '20' }) });
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: Math.floor(fromMs / 1000),
    to: Math.floor(toMs / 1000),
  });

  assert.equal(calls, 3, 'should retry 502 and network error then succeed on 3rd attempt');
  assert.deepEqual(sleepWaits, [1000, 1000]);
  assert.ok(res.fetchedTicks >= 2, 'should recover trades after 502 and network failure');
});

test('U10-4: src/ws-port.js reconnects immediately on window online and document visibilitychange without waiting for backoff', async () => {
  const source = readFileSync(join(repoRoot, 'src/ws-port.js'), 'utf8');
  const sockets = [];
  const windowListeners = new Map();
  const docListeners = new Map();
  const posted = [];
  let timerSeq = 1;
  const activeTimers = new Map();

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      sockets.push(this);
    }
    send() {}
    close() {
      this.readyState = FakeWebSocket.CLOSED;
    }
    triggerOpen() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.({});
    }
    triggerClose() {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({});
    }
  }

  class FakePort {
    start() {}
    close() {}
    postMessage() {}
  }

  const fakeDoc = {
    visibilityState: 'hidden',
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type) {
      for (const fn of docListeners.get(type) ?? []) fn({});
    },
  };

  const fakeWindow = {
    location: { protocol: 'http:', origin: 'http://127.0.0.1:4173', port: '4173', href: 'http://127.0.0.1:4173/?t=abc' },
    sessionStorage: { getItem: () => 'abc', setItem: () => {} },
    history: { state: null, replaceState: () => {} },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    postMessage(msg) {
      posted.push(msg);
    },
    dispatch(type, evt = {}) {
      for (const fn of windowListeners.get(type) ?? []) fn(evt);
    },
  };

  const sandbox = {
    window: fakeWindow,
    document: fakeDoc,
    WebSocket: FakeWebSocket,
    MessageChannel: class { constructor() { this.port1 = new FakePort(); this.port2 = new FakePort(); } },
    URL,
    encodeURIComponent,
    setTimeout(fn, ms) {
      const id = timerSeq++;
      activeTimers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      activeTimers.delete(id);
    },
  };

  vm.runInNewContext(source, sandbox, { filename: 'src/ws-port.js' });
  assert.equal(sockets.length, 1);
  sockets[0].triggerOpen();
  fakeWindow.dispatch('message', { source: fakeWindow, origin: 'http://127.0.0.1:4173', data: { type: 'request-engine-port', token: 'pt1', stateToken: 'st1' } });

  // Simulate disconnect -> enters backoff timer
  sockets[0].triggerClose();
  assert.equal(activeTimers.size, 1, 'should schedule reconnect timer on close');
  assert.equal(sockets.length, 1);

  // Fire window online -> clears backoff timer and reconnects immediately
  fakeWindow.dispatch('online');
  assert.equal(activeTimers.size, 0, 'online should cancel pending backoff timer');
  assert.equal(sockets.length, 2, 'online should open new WebSocket immediately');

  // Disconnect again and test visibilitychange -> visible fast reconnect
  sockets[1].triggerClose();
  assert.equal(activeTimers.size, 1);
  fakeDoc.visibilityState = 'visible';
  fakeDoc.dispatch('visibilitychange');
  assert.equal(activeTimers.size, 0, 'visibilitychange visible should cancel pending backoff timer');
  assert.equal(sockets.length, 3, 'visibilitychange visible should reconnect immediately');

  sockets[2].triggerOpen();
  const readyStates = posted.filter(m => m && m.type === 'engine-state' && m.status === 'ready');
  assert.ok(readyStates.length >= 2, 'should emit ready state after reconnection');
});

test('U10-5: src/status-ui.js supports offline state with Korean label and tooltip', () => {
  const engineEl = makeMockElement();
  const bar = createStatusBar({ engineEl });
  bar.setEngineState('offline');
  assert.equal(engineEl.textContent, '○ 오프라인');
  assert.equal(engineEl.title, '네트워크 연결이 끊어졌습니다.');
  assert.equal(engineEl.classList.contains('dot-off'), true);
  bar.destroy();
});

test('U10-6: src/market-data.js triggers both resync and footprint backfill on WS reconnect', async () => {
  let openCb = null;
  let backfillCalls = 0;
  let resyncCalls = 0;

  const client = {
    subscribeFootprint(_params, handlers) {
      openCb = handlers.onOpen;
      return { close() {} };
    },
    async backfillFootprint() {
      backfillCalls += 1;
      return { bars: [] };
    },
    async getBars() {
      return { bars: [] };
    },
    async search() {
      return [];
    },
  };

  const md = createMarketFeed({
    client,
    useEngineFootprint: true,
    shouldBackfill: () => true,
  });

  const release = md.subscribeBars(
    { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
    () => {},
    { onResync: () => { resyncCalls += 1; } },
  );

  // Initial select() triggers 1 backfill; let it settle before reconnect
  assert.equal(backfillCalls, 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  // First open is initial connection -> no resync/extra backfill
  openCb();
  assert.equal(resyncCalls, 0);
  assert.equal(backfillCalls, 1);
  // Second open is reconnect -> triggers both resync and footprint backfill
  openCb();
  assert.equal(resyncCalls, 1);
  assert.equal(backfillCalls, 2);

  release();
});

test('U10-7: electron/main.mjs, preload.cjs, and src/main.js wire sleep/resume, offline/online, and full restart recovery', () => {
  const electronMain = readFileSync(join(repoRoot, 'electron/main.mjs'), 'utf8');
  const preload = readFileSync(join(repoRoot, 'electron/preload.cjs'), 'utf8');
  const rendererMain = readFileSync(join(repoRoot, 'src/main.js'), 'utf8');

  // Electron sleep/resume wiring
  assert.match(electronMain, /\bpowerMonitor\b/);
  assert.match(electronMain, /powerMonitor\?\.on\?\.\('resume'/);
  assert.match(electronMain, /broadcastAppEvent\('system-resume'/);

  // Preload allows system-resume event
  assert.match(preload, /'system-resume':\s*true/);

  // Renderer handles offline/online, system-resume, visibilitychange, wake drift, and engine restart recovery
  assert.match(rendererMain, /window\.addEventListener\('offline'/);
  assert.match(rendererMain, /window\.addEventListener\('online'/);
  assert.match(rendererMain, /onAppEvent\('system-resume'/);
  assert.match(rendererMain, /document\.addEventListener\('visibilitychange'/);
  assert.match(rendererMain, /depthCtrl\.reset\?\.\(\)/);
  assert.match(rendererMain, /workspace\.refreshAll\(\)/);
  assert.match(rendererMain, /alertsCtrl\.refresh\?\.\(\)/);
  assert.match(rendererMain, /state\?\.message \|\| '시세 엔진을 다시 시작하는 중입니다…'/);
});

test('U10-8: feeds/trade-backfill.mjs retries Upbit 5xx and surfaces status on exhausted 5xx retries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-u10-upbit-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });

  const now = Date.UTC(2026, 11, 4, 12, 5, 0);
  const fromMs = now - 2 * 60_000;
  const toMs = now;
  let calls = 0;
  const waits = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    sleepImpl: async ms => { waits.push(ms); },
    enableVision: false,
    fetchImpl: async () => {
      calls += 1;
      if (calls <= 2) {
        return new Response('service unavailable', { status: 503, headers: new Headers() });
      }
      return new Response(JSON.stringify([
        {
          sequential_id: 9001,
          timestamp: fromMs + 1000,
          trade_price: 100000000,
          trade_volume: 0.01,
          ask_bid: 'BID',
        },
      ]), { status: 200, headers: new Headers() });
    },
  });

  const res = await bf.backfill({
    market: 'upbit',
    symbol: 'KRW-BTC',
    from: Math.floor(fromMs / 1000),
    to: Math.floor(toMs / 1000),
  });

  assert.equal(calls, 3, 'Upbit backfill should retry 503 twice and succeed on 3rd attempt');
  assert.deepEqual(waits, [1000, 2000]);
  assert.ok(res.fetchedTicks >= 1);

  // Exhausted 503 retries should reject with err.status === 503
  const dir2 = mkdtempSync(join(tmpdir(), 'market-desk-u10-503-'));
  t.after(() => { try { rmSync(dir2, { recursive: true, force: true }); } catch {} });
  let failCalls = 0;
  const bfFail = createTradeBackfill({
    dataDirectory: dir2,
    nowMs: () => now,
    sleepImpl: async () => {},
    enableVision: false,
    fetchImpl: async () => {
      failCalls += 1;
      return new Response('unavailable', { status: 503, headers: new Headers() });
    },
  });

  await assert.rejects(
    () => bfFail.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: Math.floor(fromMs / 1000),
      to: Math.floor(toMs / 1000),
    }),
    err => {
      assert.equal(err.status, 503);
      assert.match(err.message, /HTTP 503/);
      return true;
    },
  );
  assert.equal(failCalls, 5, 'should try once plus 4 retries before throwing 503');
});
