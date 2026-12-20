import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { WebSocket } from 'ws';
import { parseCliArgs, redactSecrets, startDeskService } from '../server/server.mjs';
import { attachSymbolInputEnterGuard } from '../src/chart-workspace.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WS_PORT_PATH = join(ROOT_DIR, 'src', 'ws-port.js');

function httpGetRaw(port, path, headers = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolveReq({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', rejectReq);
    req.end();
  });
}

function attemptWsUpgrade(url, headers = {}) {
  return new Promise((resolveWs) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolveWs(result);
    };
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.close();
      finish({ opened: true, statusCode: 101 });
    });
    ws.once('unexpected-response', (_req, res) => {
      ws.terminate();
      finish({ opened: false, statusCode: res.statusCode });
    });
    ws.once('error', (err) => {
      finish({ opened: false, error: err?.message || String(err) });
    });
  });
}

function runWsPortSandbox({ href, port = 5173, initialSessionToken = null }) {
  const source = readFileSync(WS_PORT_PATH, 'utf8');
  const origin = `http://127.0.0.1:${port}`;
  const sessionMap = new Map();
  if (initialSessionToken) sessionMap.set('market-desk-ws-token', initialSessionToken);

  const wsAttempts = [];
  const posted = [];
  const replacedUrls = [];
  const winListeners = new Map();
  let timerCount = 0;

  class MockWS {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      wsAttempts.push(url);
      this.url = url;
      this.readyState = MockWS.OPEN;
    }
    send() {}
    close() {
      this.readyState = MockWS.CLOSED;
    }
  }

  const sandbox = {
    URL,
    WebSocket: MockWS,
    MessageChannel: class {
      constructor() {
        this.port1 = { start() {}, close() {}, postMessage() {} };
        this.port2 = {};
      }
    },
    setTimeout: () => {
      timerCount += 1;
      return timerCount;
    },
    clearTimeout: () => {},
    window: {
      location: {
        protocol: 'http:',
        origin,
        href,
        port: String(port),
      },
      sessionStorage: {
        getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
        setItem: (k, v) => { sessionMap.set(k, String(v)); },
      },
      history: {
        state: null,
        replaceState: (_state, _title, nextUrl) => {
          replacedUrls.push(nextUrl);
        },
      },
      addEventListener: (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      removeEventListener: () => {},
      postMessage: (msg) => {
        posted.push(msg);
      },
    },
  };

  vm.runInNewContext(source, sandbox);

  const dispatchMessage = (data) => {
    for (const fn of winListeners.get('message') ?? []) {
      fn({ source: sandbox.window, origin, data });
    }
  };

  return {
    wsAttempts,
    posted,
    replacedUrls,
    sessionMap,
    getTimerCount: () => timerCount,
    dispatchMessage,
  };
}

test('V11-1: --open uses single-use /launch?code=... redirect without logging tokens or weakening WS auth', async () => {
  assert.equal(parseCliArgs(['--open']).open, true);
  assert.equal(parseCliArgs(['--no-open']).open, false);
  assert.equal(
    redactSecrets('http://127.0.0.1:5173/launch?code=abcdef123456'),
    'http://127.0.0.1:5173/launch?code=[REDACTED]',
  );

  const tmpDir = mkdtempSync(join(tmpdir(), 'md-v11-launch-'));
  const openedUrls = [];
  const logged = [];
  const origLog = console.log;
  console.log = (...args) => {
    logged.push(args.map(String).join(' '));
  };

  let service;
  try {
    service = await startDeskService({
      port: 0,
      dataDirectory: tmpDir,
      silent: false,
      open: true,
      openBrowser: (u) => openedUrls.push(u),
      summaryIntervalMs: 0,
      envFile: join(tmpDir, '.env.nonexistent'),
    });

    // stdout must still log only tokenless baseUrl
    assert.equal(logged.length, 1);
    assert.equal(logged[0], `http://127.0.0.1:${service.port}/`);
    assert.equal(logged[0].includes('?t='), false);
    assert.equal(logged[0].includes('code='), false);
    assert.equal(logged[0].includes(service.token), false);

    // --open receives one-time /launch?code=... URL without exposing raw service.token
    assert.equal(openedUrls.length, 1);
    const launchParsed = new URL(openedUrls[0]);
    assert.equal(launchParsed.pathname, '/launch');
    assert.ok(launchParsed.searchParams.get('code'));
    assert.equal(openedUrls[0].includes(service.token), false);

    // Cross-origin request to /launch must be rejected with 403
    const evilOriginRes = await httpGetRaw(service.port, `${launchParsed.pathname}${launchParsed.search}`, {
      Origin: 'https://evil.example',
    });
    assert.equal(evilOriginRes.statusCode, 403);

    // Wrong or duplicate code must be rejected with 401
    const wrongCodeRes = await httpGetRaw(service.port, '/launch?code=wrong-code');
    assert.equal(wrongCodeRes.statusCode, 401);
    const dupCodeRes = await httpGetRaw(
      service.port,
      `/launch?code=${encodeURIComponent(launchParsed.searchParams.get('code'))}&code=extra`,
    );
    assert.equal(dupCodeRes.statusCode, 401);

    // Valid first hit redirects 302 to /?t=<token> with strict headers
    const okLaunch = await httpGetRaw(service.port, `${launchParsed.pathname}${launchParsed.search}`);
    assert.equal(okLaunch.statusCode, 302);
    assert.equal(okLaunch.headers.location, `/?t=${encodeURIComponent(service.token)}`);
    assert.equal(okLaunch.headers['cache-control'], 'no-store');
    assert.equal(okLaunch.headers['referrer-policy'], 'no-referrer');
    assert.equal(okLaunch.headers['x-frame-options'], 'DENY');

    // Second hit with the same launch code must be rejected with 401 (single-use)
    const reuseRes = await httpGetRaw(service.port, `${launchParsed.pathname}${launchParsed.search}`);
    assert.equal(reuseRes.statusCode, 401);

    // WS auth with redirected token succeeds, while tokenless WS still fails with 401
    const validOrigin = `http://127.0.0.1:${service.port}`;
    const wsOk = await attemptWsUpgrade(`ws://127.0.0.1:${service.port}${okLaunch.headers.location}`, {
      Origin: validOrigin,
    });
    assert.equal(wsOk.opened, true);

    const wsNoToken = await attemptWsUpgrade(`ws://127.0.0.1:${service.port}/?t=`, {
      Origin: validOrigin,
    });
    assert.equal(wsNoToken.opened, false);
    assert.equal(wsNoToken.statusCode, 401);
  } finally {
    console.log = origLog;
    await service?.close?.();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V11-1b: expired launch code is rejected with 401', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'md-v11-launch-exp-'));
  const openedUrls = [];
  let service;
  try {
    service = await startDeskService({
      port: 0,
      dataDirectory: tmpDir,
      silent: true,
      open: true,
      launchCodeTtlMs: 1,
      openBrowser: (u) => openedUrls.push(u),
      summaryIntervalMs: 0,
      envFile: join(tmpDir, '.env.nonexistent'),
    });
    assert.equal(openedUrls.length, 1);
    const launchParsed = new URL(openedUrls[0]);
    await new Promise((r) => setTimeout(r, 20));
    const res = await httpGetRaw(service.port, `${launchParsed.pathname}${launchParsed.search}`);
    assert.equal(res.statusCode, 401);
  } finally {
    await service?.close?.();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('V11-2: ws-port surfaces clear first-access guidance without doomed WS reconnect loop on tokenless URL', () => {
  const noToken = runWsPortSandbox({ href: 'http://127.0.0.1:5173/', port: 5173 });
  assert.equal(noToken.wsAttempts.length, 0);
  assert.equal(noToken.getTimerCount(), 0);

  noToken.dispatchMessage({ type: 'request-engine-port', token: 'pt-1', stateToken: 'st-1' });
  const stateMsgs = noToken.posted.filter((m) => m?.type === 'engine-state');
  assert.ok(stateMsgs.length >= 1);
  assert.equal(stateMsgs[0].status, 'error');
  assert.match(stateMsgs[0].message, /인증 토큰/);
  assert.match(stateMsgs[0].message, /service-token\.json/);
  assert.equal(noToken.wsAttempts.length, 0);

  // Restart while still missing token re-emits guidance instead of opening WS with empty ?t=
  noToken.dispatchMessage({ type: 'restart-engine' });
  assert.equal(noToken.wsAttempts.length, 0);

  // Opening with ?t=<token> stores token, strips query param, and connects WS cleanly
  const withToken = runWsPortSandbox({
    href: 'http://127.0.0.1:5173/?t=valid-session-token-123456',
    port: 5173,
  });
  assert.equal(withToken.wsAttempts.length, 1);
  assert.equal(withToken.wsAttempts[0], 'ws://127.0.0.1:5173/?t=valid-session-token-123456');
  assert.equal(withToken.sessionMap.get('market-desk-ws-token'), 'valid-session-token-123456');
  assert.deepEqual(withToken.replacedUrls, ['/']);
});

test('V11-3: attachSymbolInputEnterGuard commits immediately when Enter is pressed before picker results render', async () => {
  function makeMockInput(initialValue = '') {
    const listeners = new Map();
    let blurred = 0;
    return {
      value: initialValue,
      blur() { blurred += 1; },
      getBlurCount() { return blurred; },
      addEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        if (!listeners.has(key)) listeners.set(key, []);
        listeners.get(key).push(fn);
      },
      removeEventListener(type, fn, capture = false) {
        const key = `${type}:${Boolean(capture)}`;
        const arr = listeners.get(key) ?? [];
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchKeyDown(event) {
        for (const fn of [...(listeners.get('keydown:true') ?? [])]) {
          fn(event);
        }
      },
      dispatchInput() {
        for (const fn of [...(listeners.get('input:false') ?? [])]) {
          fn({ type: 'input' });
        }
      },
    };
  }

  let hasRenderedRows = false;
  const mockDoc = {
    querySelector(sel) {
      if (sel === '.oac-symbol-picker') {
        return {
          querySelector(sub) {
            if (sub === '.oac-symbol-picker__row') return hasRenderedRows ? { tagName: 'BUTTON' } : null;
            return null;
          },
        };
      }
      return null;
    },
  };

  const committed = [];
  let currentExchange = 'crypto';
  const widget = {
    isDestroyed: false,
    exchange: () => currentExchange,
    setSymbol(sym, ex) {
      committed.push({ sym, ex });
      if (ex) currentExchange = ex;
    },
  };

  const searchCalls = [];
  const feed = {
    async search(q) {
      searchCalls.push(q);
      if (q.toUpperCase() === 'NVDA') return [{ symbol: 'NVDA', exchange: 'us', name: 'NVIDIA' }];
      if (q === '삼성전자') return [{ symbol: '005930', exchange: 'kr', name: '삼성전자' }];
      return [];
    },
  };

  const input = makeMockInput('nvda');
  const detach = attachSymbolInputEnterGuard({ input, widget, feed, doc: mockDoc });

  // 1. Immediate Enter while picker is still searching (no rows rendered) -> resolves NVDA -> us:NVDA
  let prevented = false;
  let stopped = false;
  input.dispatchKeyDown({
    key: 'Enter',
    isComposing: false,
    keyCode: 13,
    preventDefault() { prevented = true; },
    stopImmediatePropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(committed, [{ sym: 'NVDA', ex: 'us' }]);
  assert.equal(input.getBlurCount(), 1);

  // 2. Immediate Enter with Korean symbol name '삼성전자' -> resolves to kr:005930
  input.value = '삼성전자';
  input.dispatchInput();
  input.dispatchKeyDown({
    key: 'Enter',
    isComposing: false,
    keyCode: 13,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(committed[1], { sym: '005930', ex: 'kr' });

  // 3. Explicit exchange prefix 'US:AAPL' commits synchronously without waiting for search
  input.value = 'US:AAPL';
  input.dispatchInput();
  input.dispatchKeyDown({
    key: 'Enter',
    isComposing: false,
    keyCode: 13,
    preventDefault() {},
    stopImmediatePropagation() {},
  });
  assert.deepEqual(committed[2], { sym: 'AAPL', ex: 'us' });

  // 4. When picker rows ARE already rendered, guard yields to openalgo-charts' own Enter handler
  hasRenderedRows = true;
  let rowPrevented = false;
  input.value = 'BTCUSDT';
  input.dispatchKeyDown({
    key: 'Enter',
    isComposing: false,
    keyCode: 13,
    preventDefault() { rowPrevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(rowPrevented, false);
  assert.equal(committed.length, 3);

  // 5. IME composing Enter is ignored safely
  hasRenderedRows = false;
  let imePrevented = false;
  input.dispatchKeyDown({
    key: 'Enter',
    isComposing: true,
    keyCode: 229,
    preventDefault() { imePrevented = true; },
    stopImmediatePropagation() {},
  });
  assert.equal(imePrevented, false);
  assert.equal(committed.length, 3);

  detach();
});
