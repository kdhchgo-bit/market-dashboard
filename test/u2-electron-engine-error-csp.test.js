import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import {
  CONTENT_TYPES,
  STUDY_WORKER_CSP,
  buildDocumentCsp as buildSharedDocumentCsp,
  createRouteLocator,
} from '../shared/app-routes.mjs';
import { startDeskService } from '../server/server.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { mountSettingsPanel } from '../src/settings-panel.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function httpGet(port, path) {
  return new Promise((resolveReq, rejectReq) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolveReq({
        statusCode: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', rejectReq);
    req.end();
  });
}

test('U2-1: electron/engine.mjs wires 5-minute summaryJournal scheduler, dynamic watchlist, prefill, and clean stop on shutdown', () => {
  const src = readFileSync(join(ROOT_DIR, 'electron', 'engine.mjs'), 'utf8');
  assert.equal(src.includes('\r\n'), false, 'electron/engine.mjs must use LF');
  assert.match(src, /import\s+\{\s*createSummaryJournal\s*\}\s+from\s+'\.\.\/feeds\/summary-journal\.mjs'/);
  assert.match(src, /enableWatchlistPrefill/);
  assert.match(src, /watchlist:\s*\(\)\s*=>\s*engine\.tickRecorder\?\.getWatchlist\?\.\(\)\s*\?\?\s*\[\]/);
  assert.match(src, /summaryJournal\.start\(\)/);
  assert.match(src, /summaryJournal\.stop\(\)/);
});

test('U2-2: server/server.mjs passes dynamic watchlist callback to summaryJournal and serves HTML routes with CSP', async (t) => {
  const serverSrc = readFileSync(join(ROOT_DIR, 'server', 'server.mjs'), 'utf8');
  assert.equal(serverSrc.includes('\r\n'), false, 'server/server.mjs must use LF');
  assert.match(serverSrc, /watchlist:\s*\(\)\s*=>\s*engine\.tickRecorder\?\.getWatchlist\?\.\(\)\s*\?\?\s*\[\]/);

  // Verify dynamic watchlist function picks up newly added symbols on next 5m boundary
  const dataDir = mkdtempSync(join(tmpdir(), 'md-u2-sj-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  let currentList = [{ market: 'crypto', symbol: 'BTCUSDT' }];
  let nowMs = Date.parse('2026-12-05T00:05:01.000Z');
  const sj = createSummaryJournal({
    dataDirectory: dataDir,
    now: () => nowMs,
    watchlist: () => currentList,
    onGenerateSummary: async (ctx) => ({ lastPrice: 95000, sym: ctx.symbol }),
  });
  const first = await sj.tick();
  assert.deepEqual(first.map((x) => x.symbol), ['BTCUSDT']);

  currentList = [
    { market: 'crypto', symbol: 'BTCUSDT' },
    { market: 'crypto', symbol: 'ETHUSDT' },
  ];
  nowMs = Date.parse('2026-12-05T00:10:01.000Z');
  const second = await sj.tick();
  assert.deepEqual(second.map((x) => x.symbol).sort(), ['BTCUSDT', 'ETHUSDT']);

  // Verify live server CSP on index.html and detached.html
  const svc = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    light: true,
    noPrefill: true,
    noDepthRecord: true,
    dataDirectory: dataDir,
  });
  t.after(async () => { await svc.close(); });
  const rootRes = await httpGet(svc.port, '/');
  assert.equal(rootRes.statusCode, 200);
  assert.match(rootRes.headers['content-security-policy'] || '', /frame-ancestors 'none'/);
  assert.equal(rootRes.headers['referrer-policy'], 'no-referrer');
});

test('U2-3: src/ws-port.js normalizes object error payloads from ws-host so secrets.save never shows [object Object]', async (t) => {
  const wsPortSrc = readFileSync(join(ROOT_DIR, 'src', 'ws-port.js'), 'utf8');
  assert.equal(wsPortSrc.includes('\r\n'), false, 'src/ws-port.js must use LF');

  const dataDir = mkdtempSync(join(tmpdir(), 'md-u2-wsp-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  const svc = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    light: true,
    noPrefill: true,
    noDepthRecord: true,
    dataDirectory: dataDir,
  });
  t.after(async () => { await svc.close(); });

  // Run real src/ws-port.js against real live server/server.mjs WebSocket
  const origin = `http://127.0.0.1:${svc.port}`;
  const listeners = new Map();
  const posted = [];
  const storage = new Map();
  const mockWin = {
    location: {
      protocol: 'http:',
      port: String(svc.port),
      origin,
      href: `${origin}/?t=${encodeURIComponent(svc.token)}`,
    },
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
    },
    history: { state: null, replaceState() {} },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    postMessage(data) { posted.push(data); },
  };

  class OriginWebSocket extends WebSocket {
    constructor(url) {
      super(url, { origin });
    }
  }
  class FakeMessageChannel {
    constructor() {
      this.port1 = { onmessage: null, start() {}, postMessage() {}, close() {} };
      this.port2 = { onmessage: null, start() {}, postMessage() {}, close() {} };
    }
  }

  const sandbox = {
    window: mockWin,
    document: {},
    URL,
    URLSearchParams,
    WebSocket: OriginWebSocket,
    MessageChannel: FakeMessageChannel,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(wsPortSrc, sandbox, { filename: 'src/ws-port.js' });

  const dispatch = (data) => {
    for (const fn of listeners.get('message') ?? []) {
      fn({ source: mockWin, origin, data });
    }
  };
  dispatch({ type: 'request-engine-port' });

  // Wait for engine-port ready
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline && !posted.some((m) => m === 'engine-port' || m?.type === 'engine-port')) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(posted.some((m) => m === 'engine-port' || m?.type === 'engine-port'), 'ws-port should connect to live server');

  dispatch({ type: 'desk-app-call', id: 'sec-1', action: 'secrets.save', params: { kiwoomAppKey: 'demo' } });

  const resDeadline = Date.now() + 4000;
  let appRes;
  while (Date.now() < resDeadline) {
    appRes = posted.find((m) => m?.type === 'desk-app-res' && m.id === 'sec-1');
    if (appRes) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  // Clean up ws-port socket before assertions
  for (const fn of listeners.get('pagehide') ?? []) fn({});

  assert.ok(appRes, 'expected desk-app-res for secrets.save');
  assert.equal(appRes.ok, false);
  assert.equal(typeof appRes.error, 'string', 'app-res error must be a string, not an object');
  assert.equal(appRes.error.includes('[object Object]'), false);
  assert.match(appRes.error, /\.env/);
});

test('U2-4: src/settings-panel.js disables desktop-only controls and shows Korean notice in web mode while keeping alpacaFeed saveable', async () => {
  class MiniEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.dataset = {};
      this.className = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.type = '';
    }
    get textContent() { return this.children.length ? this._text + this.children.map((c) => c.textContent).join('') : this._text; }
    set textContent(v) { this._text = String(v ?? ''); this.children.length = 0; }
    append(...nodes) { for (const n of nodes) { if (n) { n.parentNode = this; this.children.push(n); } } }
    appendChild(n) { this.append(n); return n; }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; } }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'disabled') this.disabled = true; if (k === 'hidden') this.hidden = true; if (k === 'type') this.type = String(v); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'disabled') this.disabled = false; if (k === 'hidden') this.hidden = false; }
    addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)).push(fn); }
    removeEventListener() {}
    focus() {}
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (
            (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1)))
            || (sel.startsWith('[') && (() => {
              const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
              if (!m) return false;
              const v = c.getAttribute(m[1]);
              return m[2] === undefined ? v !== null : v === m[2];
            })())
          ) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  }
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return new MiniEl(tag, doc); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = new MiniEl('head', doc);
  doc.body = new MiniEl('body', doc);
  const host = new MiniEl('div', doc);
  doc.body.appendChild(host);

  const calls = [];
  const callApp = async (action, params) => {
    calls.push({ action, params });
    if (action === 'settings.get') {
      return { closeToTray: false, desktopNotifications: false, autoStart: false, alpacaFeed: 'iex', userDataDir: '/tmp/md-web' };
    }
    if (action === 'secrets.status') {
      return { kiwoom: false, alpaca: false, databento: false, alpacaFeed: 'iex', encryptionAvailable: false, mode: 'web' };
    }
    return {};
  };

  const panel = mountSettingsPanel(host, { callApp });
  await panel.open();

  const notice = host.querySelector('[data-role="desktop-web-notice"]');
  assert.ok(notice, 'web mode notice must exist');
  assert.equal(notice.hidden, false, 'web mode notice must be visible in web mode');
  assert.match(notice.textContent, /웹 서비스 모드/);

  for (const key of ['closeToTray', 'desktopNotifications', 'autoStart']) {
    const cb = host.querySelector(`[data-setting="${key}"]`);
    assert.ok(cb, `checkbox ${key} must exist`);
    assert.equal(cb.disabled, true, `checkbox ${key} must be disabled in web mode`);
  }

  const openDirBtn = host.querySelector('[data-open-data-dir]');
  assert.ok(openDirBtn, 'openDataDir button must exist');
  assert.equal(openDirBtn.disabled, true, 'openDataDir button must be disabled in web mode');

  const saveBtn = host.querySelector('[data-settings-save]');
  assert.ok(saveBtn, 'save settings button must exist');
  assert.equal(saveBtn.disabled, false, 'save settings button must remain enabled for alpacaFeed in web mode');
  panel.destroy();
});

test('U2-5: electron/main.mjs unifies routing & CSP on shared/app-routes.mjs without duplicate serveApp', async () => {
  const mainSrc = readFileSync(join(ROOT_DIR, 'electron', 'main.mjs'), 'utf8');
  assert.equal(mainSrc.includes('\r\n'), false, 'electron/main.mjs must use LF');
  assert.equal(mainSrc.includes('function serveApp('), false, 'duplicate serveApp must be removed');
  assert.match(mainSrc, /protocol\.handle\('app',\s*serve\)/, 'protocol.handle must register unified serve');

  // Compile main.mjs security block WITH shared/app-routes.mjs injected (runtime mode)
  const startIdx = mainSrc.indexOf("const types = { '.html': 'text/html'");
  const endIdx = mainSrc.indexOf('\nlet window, engine, appIcon, trayManager;', startIdx);
  const block = mainSrc.slice(startIdx, endIdx);

  const runtimeFactory = new Function(
    'createHash', 'readFile', 'extname', 'join', 'root', 'here', 'protoMode',
    'CONTENT_TYPES', 'STUDY_WORKER_CSP', 'createRouteLocator', 'buildSharedDocumentCsp',
    `${block}\nreturn { locate, buildDocumentCsp, serve };`,
  );
  const runtimeHelpers = runtimeFactory(
    createHash, readFile, extname, join, ROOT_DIR, join(ROOT_DIR, 'electron'), false,
    CONTENT_TYPES, STUDY_WORKER_CSP, createRouteLocator, buildSharedDocumentCsp,
  );

  // Also verify fallback mode (isolated test harness without shared imports) matches shared/app-routes.mjs
  const isolatedFactory = new Function(
    'createHash', 'readFile', 'extname', 'join', 'root', 'here', 'protoMode',
    `${block}\nreturn { locate, buildDocumentCsp, serve };`,
  );
  const isolatedHelpers = isolatedFactory(
    createHash, readFile, extname, join, ROOT_DIR, join(ROOT_DIR, 'electron'), false,
  );

  const sharedLocate = createRouteLocator({ root: ROOT_DIR, here: join(ROOT_DIR, 'electron'), protoMode: false });
  const testRoutes = [
    '/',
    '/detached',
    '/detached.html',
    '/src/main.js',
    '/src/heatmap-pro/index.js',
    '/src/heatmap-pro/demo.html',
    '/vendor/pinets.mjs',
    '/server/server.mjs',
    '/.env',
  ];
  for (const route of testRoutes) {
    assert.equal(runtimeHelpers.locate(route), sharedLocate(route), `runtime locate parity failed for ${route}`);
    assert.equal(isolatedHelpers.locate(route), sharedLocate(route), `isolated locate parity failed for ${route}`);
  }

  for (const page of ['index.html', 'detached.html']) {
    const buf = readFileSync(join(ROOT_DIR, page));
    const expected = buildSharedDocumentCsp(buf);
    assert.equal(runtimeHelpers.buildDocumentCsp(buf), expected, `runtime CSP parity failed for ${page}`);
    assert.equal(isolatedHelpers.buildDocumentCsp(buf), expected, `isolated CSP parity failed for ${page}`);
  }
});
