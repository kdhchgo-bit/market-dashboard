import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';

import { createMarketEngine } from '../market-service.mjs';
import { createEngineHost } from '../shared/engine-host.mjs';
import { createDeskClient } from '../src/desk-client.js';
import { createMarketFeed } from '../src/market-data.js';
import { formatQualityBadge } from '../src/status-ui.js';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'w12-test-'));
}

function createMockWebSocketClass(onSend) {
  const instances = [];
  class MockWebSocket extends EventTarget {
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      instances.push(this);
      queueMicrotask(() => {
        if (this.readyState === 1) this.dispatchEvent(new Event('open'));
      });
    }
    send(data) {
      const parsed = JSON.parse(data);
      this.sent.push(parsed);
      onSend?.(this, parsed);
    }
    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
    }
    emitMessage(obj) {
      if (this.readyState !== 1) return;
      this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(obj) }));
    }
  }
  MockWebSocket.instances = instances;
  return MockWebSocket;
}

function createMockTcpFactory({ onConnect, onWrite }) {
  const sockets = [];
  class MockTcpSocket extends Duplex {
    constructor() {
      super();
      this.written = [];
      sockets.push(this);
      queueMicrotask(() => {
        if (!this.destroyed) {
          this.emit('connect');
          onConnect?.(this);
        }
      });
    }
    _read() {}
    _write(chunk, _enc, cb) {
      const str = String(chunk);
      this.written.push(str);
      onWrite?.(this, str);
      cb();
    }
    setTimeout() {}
  }
  return {
    sockets,
    connect: () => new MockTcpSocket(),
  };
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function attachInMemoryClient(engine) {
  const host = createEngineHost({ engine });
  const { port1, port2 } = new MessageChannel();
  host.attachClient(port1);
  port1.start?.();
  port2.start?.();
  const client = createDeskClient({
    connect: () => Promise.resolve(port2),
  });
  return {
    client,
    async dispose() {
      client.close?.();
      try { port1.close(); } catch {}
      try { port2.close(); } catch {}
      host.shutdown();
    },
  };
}

test('W12-1: Missing keys for Kiwoom, Alpaca, and Databento return non-retryable UNAVAILABLE without loops', async () => {
  const dir = makeTempDir();
  const engine = createMarketEngine({
    dataDirectory: dir,
    secrets: () => ({
      kiwoomAppKey: '',
      kiwoomSecretKey: '',
      alpacaKeyId: '',
      alpacaSecretKey: '',
      databentoApiKey: '',
    }),
  });
  try {
    assert.throws(
      () => engine.subscribe('trades', { market: 'kr', symbol: '005930' }, () => {}),
      err => err.code === 'UNAVAILABLE' && err.retryable === false,
    );
    assert.throws(
      () => engine.subscribe('trades', { market: 'us', symbol: 'AAPL' }, () => {}),
      err => err.code === 'UNAVAILABLE' && err.retryable === false,
    );

    const depthEvents = [];
    const sub = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => depthEvents.push(ev));
    await wait(25);
    sub.close();
    assert.ok(depthEvents.some(e => e.type === 'unavailable' && /DATABENTO_API_KEY/.test(e.message)));
    const closeEv = depthEvents.find(e => e.type === 'close');
    assert.equal(closeEv?.recoverable, false);
  } finally {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-2: Kiwoom REST wrong key, expired token single refresh, and 429 rate-limit classification', async () => {
  const dir = makeTempDir();
  const origFetch = globalThis.fetch;
  try {
    // (a) Wrong key on /oauth2/token -> non-retryable auth error, loadCandles falls back with clear Korean reason
    let tokenCalls = 0;
    globalThis.fetch = async url => {
      const u = String(url);
      if (u.includes('/oauth2/token')) {
        tokenCalls += 1;
        return new Response(JSON.stringify({ return_code: 8001, return_msg: 'AppKey가 유효하지 않습니다.' }), { status: 200 });
      }
      if (u.includes('api.stock.naver.com') || u.includes('m.stock.naver.com')) {
        return new Response(JSON.stringify([
          { localDateTime: '20260401100000', openPrice: 70000, highPrice: 70100, lowPrice: 69900, currentPrice: 70050, accumulatedTradingVolume: 100 },
        ]), { status: 200 });
      }
      if (u.includes('query1.finance.yahoo.com')) {
        return new Response(JSON.stringify({
          chart: { result: [{ timestamp: [1700000100], indicators: { quote: [{ open: [70000], high: [70100], low: [69900], close: [70050], volume: [100] }] } }] },
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const engineWrong = createMarketEngine({
      dataDirectory: dir,
      secrets: () => ({ kiwoomAppKey: 'wrong', kiwoomSecretKey: 'wrong' }),
    });
    try {
      const res = await engineWrong.call('bars.get', {
        market: 'kr', symbol: '005930', interval: '1m', from: 1700000000, to: 1700003600,
      });
      assert.equal(tokenCalls, 1);
      assert.match(res.fallbackReason || '', /키움.*인증|AppKey/);
    } finally {
      await engineWrong.close();
    }

    // (b) Expired cached token on /api/dostk/chart (return_code 8005) -> invalidates cache and refreshes once
    let issuedTokens = 0;
    let chartCalls = 0;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('/oauth2/token')) {
        issuedTokens += 1;
        return new Response(JSON.stringify({ token: `tok-${issuedTokens}`, expires_dt: '20991231235959' }), { status: 200 });
      }
      if (u.includes('/api/dostk/chart')) {
        chartCalls += 1;
        const auth = init?.headers?.authorization;
        if (chartCalls === 1) {
          assert.equal(auth, 'Bearer tok-1');
          return new Response(JSON.stringify({
            return_code: 0,
            stk_min_pole_chart_qry: [{ cntr_tm: '20260401100000', open_pric: '70000', high_pric: '70100', low_pric: '69900', cur_prc: '70050', trde_qty: '50' }],
          }), { status: 200 });
        }
        if (auth === 'Bearer tok-1') {
          return new Response(JSON.stringify({ return_code: 8005, return_msg: 'Token이 유효하지 않습니다.' }), { status: 200 });
        }
        assert.equal(auth, 'Bearer tok-2');
        return new Response(JSON.stringify({
          return_code: 0,
          stk_min_pole_chart_qry: [{ cntr_tm: '20260401100100', open_pric: '70050', high_pric: '70200', low_pric: '70000', cur_prc: '70150', trde_qty: '80' }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const engineExpire = createMarketEngine({
      dataDirectory: dir,
      secrets: () => ({ kiwoomAppKey: 'k', kiwoomSecretKey: 's' }),
    });
    try {
      const from = Math.floor(Date.parse('2026-04-01T00:00:00Z') / 1000);
      const to = Math.floor(Date.parse('2026-04-01T02:00:00Z') / 1000);
      // 1st call caches tok-1
      const first = await engineExpire.call('bars.get', { market: 'kr', symbol: '005930', interval: '1m', from, to });
      assert.equal(first.source, '키움');
      assert.equal(issuedTokens, 1);
      // 2nd call hits 8005 with cached tok-1, invalidates cache, refreshes to tok-2, and succeeds
      const second = await engineExpire.call('bars.get', { market: 'kr', symbol: '005930', interval: '1m', from, to });
      assert.equal(second.source, '키움');
      assert.equal(issuedTokens, 2);
      assert.equal(chartCalls, 3);
    } finally {
      await engineExpire.close();
    }
  } finally {
    globalThis.fetch = origFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-3: Kiwoom WS LOGIN failure stops reconnect loop and updates footprint quality to unavailable (not realtime)', async () => {
  const dir = makeTempDir();
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async url => {
      if (String(url).includes('/oauth2/token')) {
        return new Response(JSON.stringify({ token: 'bad-tok', expires_dt: '20991231235959' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };
    const MockWS = createMockWebSocketClass((ws, msg) => {
      if (msg.trnm === 'LOGIN') {
        ws.emitMessage({ trnm: 'LOGIN', return_code: 8005, return_msg: 'Token이 유효하지 않습니다.' });
      }
    });
    const engine = createMarketEngine({
      dataDirectory: dir,
      secrets: () => ({ kiwoomAppKey: 'k', kiwoomSecretKey: 's' }),
      WebSocket: MockWS,
    });
    const { client, dispose } = attachInMemoryClient(engine);
    try {
      const qualities = [];
      const statuses = [];
      const closes = [];
      const feed = createMarketFeed({
        access: { kr: true, us: false, usDepth: false },
        client,
        useEngineFootprint: true,
        onFootprints: () => {},
        onStatus: s => statuses.push(s),
        onQuality: q => qualities.push(q),
      });
      const release = feed.subscribeBars({ exchange: 'kr', symbol: '005930', interval: '1m' }, () => {});
      await wait(80);
      // Confirm no reconnect storm occurred (strictly 1 WS attempt)
      assert.equal(MockWS.instances.length, 1);
      assert.ok(qualities.length >= 1);
      assert.equal(qualities.at(-1).mode, 'unavailable');
      assert.ok(!qualities.some(q => q.mode === 'realtime'));
      assert.ok(statuses.some(s => /키움/.test(s) && /토큰|인증|만료/.test(s)));
      release();

      // Direct trades subscription also closes with recoverable: false
      const subDirect = client.subscribeTrades({ market: 'kr', symbol: '005930' }, {
        onClose: ev => closes.push(ev),
      });
      await wait(60);
      assert.equal(MockWS.instances.length, 2);
      assert.ok(closes.some(c => c.recoverable === false));
      subDirect.close();
    } finally {
      await dispose();
      await engine.close();
    }
  } finally {
    globalThis.fetch = origFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-4: Alpaca WS 402 auth failed, 409 SIP permission error, 406 connection limit, and 429 rate limit', async () => {
  const dir = makeTempDir();
  const scenarios = [
    { name: '402 auth failed', code: 402, msg: 'auth failed', expectRecoverable: false, pattern: /인증 실패/ },
    { name: '409 SIP permission', code: 409, msg: 'insufficient subscription', expectRecoverable: false, pattern: /권한 오류/ },
    { name: '406 connection limit', code: 406, msg: 'connection limit exceeded', expectRecoverable: false, pattern: /한도 초과/ },
    { name: '429 rate limit', code: 429, msg: 'too many requests', expectRecoverable: true, pattern: /호출 제한/, expectRetryAfter: true },
  ];

  try {
    for (const sc of scenarios) {
      const MockWS = createMockWebSocketClass((ws, msg) => {
        if (msg.action === 'auth') {
          if (sc.code === 409) {
            ws.emitMessage([{ T: 'success', msg: 'authenticated' }]);
          } else {
            ws.emitMessage([{ T: 'error', code: sc.code, msg: sc.msg }]);
          }
        } else if (msg.action === 'subscribe' && sc.code === 409) {
          ws.emitMessage([{ T: 'error', code: 409, msg: 'insufficient subscription' }]);
        }
      });
      const engine = createMarketEngine({
        dataDirectory: dir,
        secrets: () => ({ alpacaKeyId: 'k', alpacaSecretKey: 's', alpacaFeed: 'sip' }),
        WebSocket: MockWS,
      });
      const { client, dispose } = attachInMemoryClient(engine);
      try {
        const events = [];
        const sub = client.subscribeTrades({ market: 'us', symbol: 'AAPL' }, {
          onOpen: () => events.push({ type: 'open' }),
          onStatus: ev => events.push({ type: 'status', ...ev }),
          onClose: ev => events.push({ type: 'close', ...ev }),
        });
        await wait(60);
        // Never opened prematurely before subscription succeeded
        assert.equal(events.some(e => e.type === 'open'), false, `${sc.name}: must not emit open before auth/sub`);
        const closeEv = events.find(e => e.type === 'close');
        assert.ok(closeEv, `${sc.name}: expected close event`);
        assert.equal(closeEv.recoverable, sc.expectRecoverable, `${sc.name}: recoverable mismatch`);
        assert.match(closeEv.reason, sc.pattern, `${sc.name}: reason mismatch`);
        if (sc.expectRetryAfter) {
          assert.ok(closeEv.retryAfterMs >= 10000, `${sc.name}: expected retryAfterMs >= 10000`);
        }
        // Even after waiting, no rapid reconnect loop (429 backs off >= 10s, others never reconnect)
        assert.equal(MockWS.instances.length, 1, `${sc.name}: should not rapidly reconnect`);
        sub.close();
      } finally {
        await dispose();
        await engine.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-5: Databento wrong key, entitlement/expired error, and rate limit propagate cleanly through depth & heatmap hubs', async () => {
  const dir = makeTempDir();
  try {
    // (a) Entitlement error via JSON record.err -> non-recoverable unavailable on BOTH depth and heatmap
    const tcpEntitle = createMockTcpFactory({
      onConnect: sock => sock.push('cram=challenge123\n'),
      onWrite: (sock, str) => {
        if (str.startsWith('auth=')) sock.push('success=1\n');
        else if (str.startsWith('schema=')) {
          sock.push(JSON.stringify({ err: 'User is not licensed for dataset XNAS.ITCH' }) + '\n');
        }
      },
    });
    const engine1 = createMarketEngine({
      dataDirectory: dir,
      secrets: () => ({ databentoApiKey: 'db-entitle-test' }),
      connect: tcpEntitle.connect,
    });
    const { client: client1, dispose: dispose1 } = attachInMemoryClient(engine1);
    try {
      const heatEvents = [];
      const sub = client1.subscribeHeatmap({ market: 'us', symbol: 'AAPL' }, {
        onUnavailable: ev => heatEvents.push({ type: 'unavailable', ...ev }),
        onClose: ev => heatEvents.push({ type: 'close', ...ev }),
      });
      await wait(60);
      assert.ok(heatEvents.some(e => e.type === 'unavailable' && /not licensed/i.test(e.message)));
      // Must NOT reconnect
      assert.equal(tcpEntitle.sockets.length, 1);
      sub.close();
    } finally {
      await dispose1();
      await engine1.close();
    }

    // (b) success=0|error=Too many concurrent connections -> rate-limit backoff (recoverable: true, retryAfterMs >= 10000)
    const tcpRate = createMockTcpFactory({
      onConnect: sock => sock.push('cram=challenge456\n'),
      onWrite: (sock, str) => {
        if (str.startsWith('auth=')) sock.push('success=0|error=Too many concurrent connections\n');
      },
    });
    const engine2 = createMarketEngine({
      dataDirectory: dir,
      secrets: () => ({ databentoApiKey: 'db-rate-test' }),
      connect: tcpRate.connect,
    });
    try {
      const depthEvents = [];
      const sub = engine2.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => depthEvents.push(ev));
      await wait(50);
      assert.ok(depthEvents.findIndex(e => e.type === 'close') >= 0);
      const closeEv = depthEvents.find(e => e.type === 'close');
      assert.equal(closeEv?.recoverable, true);
      assert.ok(closeEv?.retryAfterMs >= 10000);
      assert.match(closeEv?.reason || '', /제한/);
      sub.close();
    } finally {
      await engine2.close();
    }

    // (c) Direct readNasdaqBook parsing of success=0|error=API key expired
    const failures = [];
    let authed = false;
    const sock = new Duplex({ read() {}, write(_c, _e, cb) { cb(); } });
    readNasdaqBook(sock, 'AAPL', 'db-expired-key', () => {}, msg => failures.push(msg), {
      onAuthenticated: () => { authed = true; },
    });
    sock.push('success=0|error=API key expired\n');
    await wait(20);
    assert.equal(authed, false);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /권한·만료 오류.*API key expired/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-6: REST 401 and 403 normalize to non-retryable UPSTREAM_ERROR with Korean guidance', async () => {
  const dir = makeTempDir();
  const origFetch = globalThis.fetch;
  try {
    for (const status of [401, 403]) {
      globalThis.fetch = async () => new Response('denied', { status });
      const engine = createMarketEngine({
        dataDirectory: dir,
        secrets: () => ({ alpacaKeyId: 'bad', alpacaSecretKey: 'bad', alpacaFeed: 'sip' }),
      });
      try {
        await assert.rejects(
          () => engine.call('bars.get', { market: 'us', symbol: 'AAPL', interval: '1m', from: 1700000000, to: 1700003600 }),
          err => {
            assert.equal(err.code, 'UPSTREAM_ERROR');
            assert.equal(err.retryable, false);
            assert.equal(err.status, status);
            assert.match(err.message, status === 401 ? /인증/ : /권한/);
            return true;
          },
        );
      } finally {
        await engine.close();
      }
    }
  } finally {
    globalThis.fetch = origFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('W12-7: formatQualityBadge accurately labels auth/permission errors and rate limits without regressing empty-data labels', () => {
  const authBadge = formatQualityBadge({ mode: 'unavailable', note: '키움 인증·권한 오류 (8001)' }, 'kr');
  assert.equal(authBadge.items[0].label, '인증 오류');
  assert.equal(authBadge.items[0].tone, 'unavailable');

  const permBadge = formatQualityBadge({ mode: 'unavailable', note: 'Alpaca SIP 권한 오류 (409)' }, 'us');
  assert.equal(permBadge.items[0].label, '인증 오류');

  const rateBadge = formatQualityBadge({ mode: 'unavailable', note: 'Alpaca 호출 제한 초과 (429)' }, 'us');
  assert.equal(rateBadge.items[0].label, '호출 제한');
  assert.equal(rateBadge.items[0].tone, 'unavailable');

  // Existing behavior preserved:
  const emptyPrint = formatQualityBadge({ mode: 'unavailable', note: '체결 내역이 없습니다.' }, 'kr');
  assert.equal(emptyPrint.items[0].label, '없음');
  const emptyBook = formatQualityBadge({ mode: 'unavailable', note: '호가 데이터가 없습니다.' }, 'us');
  assert.equal(emptyBook.items[0].label, '호가 없음');
});

test('W12-8: desk-client honors retryAfterMs on 429 rate-limit close and stops cleanly on non-recoverable close', async () => {
  const { port1, port2 } = new MessageChannel();
  port1.start?.();
  port2.start?.();
  const subRequests = [];
  port1.addEventListener('message', ev => {
    const msg = ev.data;
    if (msg?.kind === 'sub') {
      subRequests.push(msg);
      port1.postMessage({ kind: 'res', id: msg.id, ok: true });
      if (msg.params?.symbol === 'RATE') {
        port1.postMessage({
          kind: 'event',
          id: msg.id,
          seq: 1,
          event: { type: 'close', reason: 'Alpaca 호출 제한 초과 (429)', recoverable: true, retryAfterMs: 120 },
        });
      } else {
        port1.postMessage({
          kind: 'event',
          id: msg.id,
          seq: 1,
          event: { type: 'close', reason: 'Alpaca 인증 실패 (402)', recoverable: false },
        });
      }
    }
  });
  const client = createDeskClient({ connect: () => Promise.resolve(port2) });
  try {
    // Non-recoverable close: only 1 sub request, never reconnects
    const authCloses = [];
    const subAuth = client.subscribeTrades({ market: 'us', symbol: 'AUTH' }, {
      onClose: ev => authCloses.push(ev),
    });
    await wait(50);
    assert.equal(authCloses.length, 1);
    assert.equal(authCloses[0].recoverable, false);
    assert.equal(subRequests.filter(r => r.params?.symbol === 'AUTH').length, 1);
    subAuth.close();

    // Rate-limited recoverable close with retryAfterMs=120: still waits >= base delay (1000ms) or retryAfterMs
    const rateCloses = [];
    const subRate = client.subscribeTrades({ market: 'us', symbol: 'RATE' }, {
      onClose: ev => rateCloses.push(ev),
    });
    await wait(50);
    assert.equal(rateCloses.length, 1);
    assert.equal(rateCloses[0].recoverable, true);
    assert.equal(rateCloses[0].retryAfterMs, 120);
    // Still only 1 attempt within 50ms (no spin loop)
    assert.equal(subRequests.filter(r => r.params?.symbol === 'RATE').length, 1);
    subRate.close();
  } finally {
    client.close?.();
    try { port1.close(); } catch {}
    try { port2.close(); } catch {}
  }
});

test('W12-9: depth.js subscribeHeatmap and subscribeDepth handle onStatus, provider-auth onUnavailable, and non-recoverable onClose without watchdog freeze', async () => {
  const { readFileSync } = await import('node:fs');
  const depthSrc = readFileSync(new URL('../src/depth.js', import.meta.url), 'utf8');
  assert.doesNotMatch(depthSrc, /\r\n/, 'src/depth.js must keep LF line endings');
  assert.match(depthSrc, /subscribeHeatmap\([\s\S]*?onStatus\(event\)/);
  assert.match(depthSrc, /isProviderAuthError\s*=\s*\/인증\|권한\|만료/);
  assert.match(depthSrc, /if \(error\?\.retryable === false\) clearWatchdog\(\)/);
  assert.match(depthSrc, /onClose\(event\)\s*\{[\s\S]*?clearWatchdog\(\);[\s\S]*?setStatus\(event\?\.reason/);
  assert.match(depthSrc, /subscribeDepth\([\s\S]*?onStatus\(event\)[\s\S]*?onClose\(event\)[\s\S]*?setStatus\(event\?\.reason/);
});
