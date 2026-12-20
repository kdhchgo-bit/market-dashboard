import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { WebSocket } from 'ws';

import {
  CONTENT_TYPES,
  STUDY_WORKER_CSP,
  buildDocumentCsp,
  createRouteLocator,
} from '../shared/app-routes.mjs';
import { startDeskService } from '../server/server.mjs';
import { createWsHost } from '../server/ws-host.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PATH = join(ROOT_DIR, 'electron', 'main.mjs');
const WS_PORT_PATH = join(ROOT_DIR, 'src', 'ws-port.js');
const DETACHED_JS_PATH = join(ROOT_DIR, 'src', 'detached.js');
const DRAWING_ALERTS_PATH = join(ROOT_DIR, 'src', 'drawing-alerts.js');
const TICK_RECORDER_PATH = join(ROOT_DIR, 'feeds', 'tick-recorder.mjs');
const TRADE_BACKFILL_PATH = join(ROOT_DIR, 'feeds', 'trade-backfill.mjs');

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function loadElectronRouteHelpers() {
  const source = readFileSync(MAIN_PATH, 'utf8');
  const startMarker = "const types = { '.html': 'text/html'";
  const endMarker = '\nlet window, engine, appIcon, trayManager;';
  const startIdx = source.indexOf(startMarker);
  const endIdx = source.indexOf(endMarker, startIdx);
  assert.notEqual(startIdx, -1);
  assert.notEqual(endIdx, -1);

  const block = source.slice(startIdx, endIdx);
  const factory = new Function(
    'createHash',
    'readFile',
    'extname',
    'join',
    'root',
    'here',
    'protoMode',
    `${block}\nreturn { locate, buildDocumentCsp, serve };`,
  );
  return factory(createHash, readFile, extname, join, ROOT_DIR, join(ROOT_DIR, 'electron'), false);
}

function httpGetRaw(port, path, headers = {}) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path, method: 'GET', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolveReq({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectReq);
    req.end();
  });
}

function attemptWsUpgrade(url, headers = {}) {
  return new Promise((resolveAttempt) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolveAttempt(result);
    };
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => {
      ws.close();
      done({ opened: true, statusCode: 101 });
    });
    ws.once('unexpected-response', (_req, res) => {
      res.resume();
      done({ opened: false, statusCode: res.statusCode });
    });
    ws.once('error', (err) => {
      done({ opened: false, error: err?.message || String(err) });
    });
  });
}

function loadWsPortHarness({ origin = 'http://127.0.0.1:4173', href = 'http://127.0.0.1:4173/?t=test-token-12345678901234' } = {}) {
  const source = readFileSync(WS_PORT_PATH, 'utf8');
  const winListeners = new Map();
  const posted = [];
  const openedWindows = [];
  const sentWs = [];
  const broadcastPosted = [];
  const sockets = [];
  let bcInstance = null;

  class MockWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.OPEN;
      sockets.push(this);
    }
    send(data) {
      sentWs.push(JSON.parse(data));
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      bcInstance = this;
    }
    postMessage(payload) {
      broadcastPosted.push(payload);
    }
    close() {}
  }

  class MockMessageChannel {
    constructor() {
      this.port1 = { onmessage: null, start() {}, close() {}, postMessage() {} };
      this.port2 = { close() {} };
    }
  }

  const parsedHref = new URL(href);
  const mockWin = {
    location: {
      href,
      origin,
      protocol: parsedHref.protocol,
      port: parsedHref.port,
    },
    sessionStorage: {
      _map: new Map(),
      getItem(k) { return this._map.get(k) ?? null; },
      setItem(k, v) { this._map.set(k, String(v)); },
    },
    history: { state: null, replaceState() {} },
    addEventListener(type, fn) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    postMessage(data, targetOrigin, transfer) {
      posted.push({ data, targetOrigin, ports: transfer });
    },
    open(url, name, features) {
      openedWindows.push({ url, name, features });
      return { closed: false };
    },
    dispatchMessage(data, opts = {}) {
      const event = {
        source: 'source' in opts ? opts.source : mockWin,
        origin: 'origin' in opts ? opts.origin : origin,
        data,
      };
      for (const fn of [...(winListeners.get('message') ?? [])]) {
        fn(event);
      }
    },
  };

  const context = vm.createContext({
    window: mockWin,
    document: {},
    URL,
    URLSearchParams,
    WebSocket: MockWebSocket,
    BroadcastChannel: MockBroadcastChannel,
    MessageChannel: MockMessageChannel,
    setTimeout,
    clearTimeout,
  });

  vm.runInContext(source, context);
  const ws = sockets[0];
  ws?.onopen?.();

  return {
    win: mockWin,
    ws,
    bc: bcInstance,
    posted,
    openedWindows,
    sentWs,
    broadcastPosted,
  };
}

test('U12-1 (Token): ws-host rejects duplicate ?t= query params and refuses fallback when Authorization header is malformed', async () => {
  const token = 'u12-secret-token-abcdefghijklmnopqrstuvwxyz';
  const mockHost = { attachClient() {}, shutdown: async () => {} };
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const wsHost = createWsHost({ host: mockHost, token, allowedPorts: [port] });
  server.on('upgrade', wsHost.handleUpgrade);

  try {
    const validOrigin = `http://127.0.0.1:${port}`;

    // Duplicate t query parameter must be rejected with 401
    const dup1 = await attemptWsUpgrade(`ws://127.0.0.1:${port}/?t=${token}&t=extra`, { Origin: validOrigin });
    assert.equal(dup1.opened, false);
    assert.equal(dup1.statusCode, 401);

    const dup2 = await attemptWsUpgrade(`ws://127.0.0.1:${port}/?t=wrong&t=${token}`, { Origin: validOrigin });
    assert.equal(dup2.opened, false);
    assert.equal(dup2.statusCode, 401);

    // Malformed Authorization header must NOT silently fall back to valid ?t= query token
    const badAuth = await attemptWsUpgrade(`ws://127.0.0.1:${port}/?t=${token}`, {
      Origin: validOrigin,
      Authorization: 'Basic Zm9vOmJhcg==',
    });
    assert.equal(badAuth.opened, false);
    assert.equal(badAuth.statusCode, 401);

    // Single valid query token still succeeds
    const okQuery = await attemptWsUpgrade(`ws://127.0.0.1:${port}/?t=${token}`, { Origin: validOrigin });
    assert.equal(okQuery.opened, true);

    // Valid Bearer token still succeeds
    const okBearer = await attemptWsUpgrade(`ws://127.0.0.1:${port}/`, {
      Origin: validOrigin,
      Authorization: `Bearer ${token}`,
    });
    assert.equal(okBearer.opened, true);
  } finally {
    server.off('upgrade', wsHost.handleUpgrade);
    await wsHost.close();
    await new Promise((r) => server.close(() => r()));
  }
});

test('U12-2 (Origin/Host & Headers): local web server rejects cross-origin HTTP Origin headers and sends CORP + X-Frame-Options', async () => {
  const dataDir = makeTempDir('u12-web-origin-');
  const service = await startDeskService({
    port: 0,
    dataDirectory: dataDir,
    token: 'u12-origin-test-token-1234567890abcdef',
    summaryIntervalMs: 0,
  });

  try {
    // Cross-origin HTTP GET must be rejected with 403
    const evilHome = await httpGetRaw(service.port, '/', { Origin: 'https://evil.example' });
    assert.equal(evilHome.status, 403);

    const evilAsset = await httpGetRaw(service.port, '/src/main.js', { Origin: 'http://127.0.0.1:9999' });
    assert.equal(evilAsset.status, 403);

    // Same-origin HTTP GET and no-Origin GET succeed with CORP & framing headers
    const okHome = await httpGetRaw(service.port, '/', { Origin: `http://127.0.0.1:${service.port}` });
    assert.equal(okHome.status, 200);
    assert.equal(okHome.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(okHome.headers['x-frame-options'], 'DENY');
    assert.equal(okHome.headers['referrer-policy'], 'no-referrer');
    assert.match(okHome.headers['content-security-policy'], /frame-ancestors 'none'/);

    const okAsset = await httpGetRaw(service.port, '/src/main.js');
    assert.equal(okAsset.status, 200);
    assert.equal(okAsset.headers['cross-origin-resource-policy'], 'same-origin');
  } finally {
    await service.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('U12-3 (Path Traversal): app-routes, electron fallback, tick-recorder, and trade-backfill reject traversal and null-byte segments', () => {
  const sharedLocate = createRouteLocator({ root: ROOT_DIR, here: join(ROOT_DIR, 'electron'), protoMode: false });
  const { locate: electronLocate } = loadElectronRouteHelpers();

  const traversalPaths = [
    '/vendor/openalgo/..mjs',
    '/vendor/openalgo/foo..bar.mjs',
    '/src/../package.json',
    '/src/main.js\0.css',
    '/src\\main.js',
    '/vendor/oakscript/../../package.json',
    '/..',
    null,
    undefined,
  ];
  for (const p of traversalPaths) {
    assert.equal(sharedLocate(p), undefined, `shared locate must reject ${String(p)}`);
    assert.equal(electronLocate(p), undefined, `electron fallback locate must reject ${String(p)}`);
  }

  // Valid routes remain intact and identical
  for (const okPath of ['/', '/detached', '/detached.html', '/src/main.js', '/src/heatmap-pro/demo.html']) {
    assert.equal(electronLocate(okPath), sharedLocate(okPath));
    assert.ok(sharedLocate(okPath));
  }

  // Verify safeSegment in feeds/tick-recorder.mjs and feeds/trade-backfill.mjs
  for (const filePath of [TICK_RECORDER_PATH, TRADE_BACKFILL_PATH]) {
    const src = readFileSync(filePath, 'utf8');
    const match = src.match(/function safeSegment\(value\) \{[\s\S]*?\n\}/);
    assert.ok(match, `safeSegment must exist in ${filePath}`);
    const safeSegment = new Function(`${match[0]}\nreturn safeSegment;`)();

    assert.equal(safeSegment('..'), '_invalid_');
    assert.equal(safeSegment('..\0'), '_invalid_');
    assert.equal(safeSegment('...'), '_invalid_');
    assert.equal(safeSegment('../etc'), '_invalid_');
    assert.equal(safeSegment('BTC\0USDT'), 'BTCUSDT');
    assert.equal(safeSegment('BTCUSDT'), 'BTCUSDT');
  }
});

test('U12-4 (Renderer CSP): Electron serve() applies strict CSP with frame-ancestors none and Referrer-Policy to all HTML routes including demo.html', async () => {
  const { buildDocumentCsp: fallbackBuildCsp, serve } = loadElectronRouteHelpers();

  const sampleHtml = Buffer.from('<!doctype html><html><body></body></html>', 'utf8');
  assert.equal(fallbackBuildCsp(sampleHtml), buildDocumentCsp(sampleHtml));
  assert.match(buildDocumentCsp(sampleHtml), /frame-ancestors 'none'/);

  for (const route of ['/', '/detached', '/detached.html', '/src/heatmap-pro/demo.html']) {
    const res = await serve(new Request(`app://desk${route}`));
    assert.equal(res.status, 200, `${route} should return 200`);
    const csp = res.headers.get('Content-Security-Policy') || '';
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(csp.includes("'unsafe-eval'"), false);
    assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  }
});

test('U12-5 (IPC/postMessage): ws-port validates detach/broadcast params, allowlists app-events, and rejects opaque origins', () => {
  const h = loadWsPortHarness({ origin: 'http://127.0.0.1:4173' });

  // Disallowed panel or invalid market/symbol in window.detach must be rejected without calling window.open
  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'd-bad-panel',
    action: 'window.detach',
    params: { panel: 'evil', market: 'crypto', symbol: 'BTCUSDT' },
  });
  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'd-bad-sym',
    action: 'window.detach',
    params: { panel: 'watchlist', market: 'us', symbol: '<img/src=x>' },
  });
  assert.equal(h.openedWindows.length, 0);
  assert.equal(h.posted.filter((m) => m.data?.type === 'desk-app-res' && m.data?.ok === false).length, 2);

  // Valid window.detach opens detached.html
  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'd-ok',
    action: 'window.detach',
    params: { panel: 'watchlist', market: 'crypto', symbol: 'BTCUSDT' },
  });
  assert.equal(h.openedWindows.length, 1);
  assert.equal(h.openedWindows[0].url, '/detached.html?panel=watchlist&market=crypto&symbol=BTCUSDT');

  // Invalid symbol.broadcast is rejected; valid one is broadcast
  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'b-bad',
    action: 'symbol.broadcast',
    params: { market: 'crypto', symbol: '<script>' },
  });
  assert.equal(h.broadcastPosted.length, 0);

  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'b-ok',
    action: 'symbol.broadcast',
    params: { market: 'kr', symbol: '005930' },
  });
  assert.equal(h.broadcastPosted.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.broadcastPosted[0])), { exchange: 'kr', market: 'kr', symbol: '005930' });

  // Non-allowlisted app-event from WS must not be forwarded; allowlisted event is forwarded
  const beforeEvents = h.posted.length;
  h.ws.onmessage({ data: JSON.stringify({ kind: 'app-event', event: 'arbitrary-event', payload: { x: 1 } }) });
  assert.equal(h.posted.length, beforeEvents);

  h.ws.onmessage({ data: JSON.stringify({ kind: 'app-event', event: 'desk-log', payload: { msg: 'ok' } }) });
  assert.equal(h.posted.length, beforeEvents + 1);
  assert.equal(h.posted.at(-1).data.event, 'desk-log');

  // Array params in desk-app-call are normalized to {} before forwarding to WS
  h.win.dispatchMessage({
    type: 'desk-app-call',
    id: 'arr-1',
    action: 'settings.get',
    params: ['evil'],
  });
  const forwarded = h.sentWs.find((m) => m.id === 'arr-1');
  assert.deepEqual(forwarded.params, {});

  // Opaque 'null' origin must NOT post to '*' or process messages
  const opaque = loadWsPortHarness({ origin: 'null' });
  opaque.win.dispatchMessage({ type: 'request-engine-port' }, { source: opaque.win, origin: 'null' });
  opaque.win.dispatchMessage({ type: 'desk-app-call', id: 'o-1', action: 'settings.get' }, { source: opaque.win, origin: 'null' });
  assert.equal(opaque.posted.length, 0);
  assert.equal(opaque.sentWs.length, 0);

  // detached.js must also use null origin fallback instead of '*'
  const detachedSrc = readFileSync(DETACHED_JS_PATH, 'utf8');
  assert.equal(detachedSrc.includes(": '*';"), false, 'src/detached.js must not fall back to "*" targetOrigin');
});

test('U12-6 (HTML Injection): drawing-alerts sanitizes badge count as non-negative integer before innerHTML interpolation', () => {
  const src = readFileSync(DRAWING_ALERTS_PATH, 'utf8');
  assert.match(src, /const safeCount = Math\.max\(0, Math\.trunc\(Number\(stats\.count\) \|\| 0\)\);/);
  assert.match(src, /md-drawing-alert-badge__count">\$\{safeCount\}<\/span>/);
});
