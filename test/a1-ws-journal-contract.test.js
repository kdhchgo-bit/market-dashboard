import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { WebSocketServer, WebSocket as WsClient } from 'ws';

import { createLocalOrderbook } from '../feeds/orderbook-local.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { sanitizeJournalEntry } from '../shared/journal-entry.mjs';
import { startDeskService } from '../server/server.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function collectStaticImportSpecifiers(entryFiles) {
  const visited = new Set();
  const barePackages = new Set();
  const queue = [...entryFiles];
  const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;

  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file) || !existsSync(file)) continue;
    visited.add(file);
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(importRe)) {
      const spec = match[1];
      if (spec.startsWith('node:')) continue;
      if (spec.startsWith('.') || spec.startsWith('/')) {
        const resolved = resolve(dirname(file), spec);
        if (existsSync(resolved)) queue.push(resolved);
      } else {
        const pkg = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        barePackages.add(pkg);
      }
    }
  }
  return { visited, barePackages };
}

test('A1-1: feeds/orderbook-local.mjs has no ws import and works with built-in globalThis.WebSocket (text & binary frames)', async (t) => {
  const src = readFileSync(join(ROOT_DIR, 'feeds/orderbook-local.mjs'), 'utf8');
  assert.equal(/\bfrom\s+['"]ws['"]/.test(src), false, 'orderbook-local.mjs must not statically import ws');
  assert.equal(/import\s*\(\s*['"]ws['"]\s*\)/.test(src), false, 'orderbook-local.mjs must not dynamically import ws');
  assert.equal(typeof globalThis.WebSocket, 'function', 'Node 22+ must expose globalThis.WebSocket');

  // Spin up a local WS server and verify native globalThis.WebSocket connects and receives binary Upbit orderbook frames
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => new Promise(resolveClose => { for (const c of wss.clients) c.terminate(); wss.close(() => resolveClose()); }));
  await new Promise(r => wss.once('listening', r));
  const port = wss.address().port;

  let receivedSub = null;
  wss.on('connection', socket => {
    socket.on('message', raw => {
      receivedSub = JSON.parse(raw.toString('utf8'));
      const payload = Buffer.from(JSON.stringify({
        type: 'orderbook',
        code: 'KRW-BTC',
        timestamp: 1764810000000,
        orderbook_units: [
          { ask_price: 135100000, bid_price: 135000000, ask_size: 1.25, bid_size: 2.5 },
        ],
      }), 'utf8');
      socket.send(payload, { binary: true });
    });
  });

  // Subclass native globalThis.WebSocket only to redirect the Upbit endpoint to local test server
  class LocalNativeWebSocket extends globalThis.WebSocket {
    constructor() {
      super(`ws://127.0.0.1:${port}`);
    }
  }

  let initialSnap = null;
  const ob = createLocalOrderbook({
    market: 'upbit',
    symbol: 'KRW-BTC',
    snapshotIntervalMs: 0,
    WebSocketImpl: LocalNativeWebSocket,
    onSnapshot: snap => { initialSnap = snap; },
  });
  t.after(() => ob.stop());

  ob.start();
  const deadline = Date.now() + 3000;
  while (!ob.getStatus().synced && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 20));
  }

  assert.ok(Array.isArray(receivedSub), 'Upbit subscription payload should be sent over native WebSocket');
  assert.equal(ob.getStatus().synced, true, 'orderbook-local should sync from binary frame over native WebSocket');
  const snap = ob.getSnapshot();
  assert.deepEqual(snap.bids, [[135000000, 2.5]]);
  assert.deepEqual(snap.asks, [[135100000, 1.25]]);
});

test('A1-2: Electron engine import closure has zero bare packages excluded by electron-builder.json', () => {
  const builder = JSON.parse(readFileSync(join(ROOT_DIR, 'electron/electron-builder.json'), 'utf8'));
  const excludedPkgs = new Set();
  for (const rule of builder.files) {
    const m = /^!node_modules\/(@[^/]+\/[^/]+|[^/]+)\/\*\*\/\*$/.exec(rule);
    if (m) excludedPkgs.add(m[1]);
  }
  assert.equal(excludedPkgs.has('ws'), true, 'ws remains excluded per web-service.test.js contract');

  const { barePackages } = collectStaticImportSpecifiers([
    join(ROOT_DIR, 'electron/engine.mjs'),
    join(ROOT_DIR, 'market-service.mjs'),
    join(ROOT_DIR, 'feeds/orderbook-local.mjs'),
    join(ROOT_DIR, 'feeds/summary-journal.mjs'),
    join(ROOT_DIR, 'shared/journal-entry.mjs'),
  ]);

  for (const pkg of barePackages) {
    if (pkg === 'electron') continue;
    assert.equal(
      excludedPkgs.has(pkg),
      false,
      `Packaged Electron engine closure imports excluded package: ${pkg}`,
    );
  }
});

test('A1-3: Out-of-repo packaged copy (without node_modules/ws and server/) loads market-service.mjs and creates engine', async (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'md-a1-pkg-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'md-a1-pkg-data-'));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  // Replicate electron-builder.json packaged layout outside repo (no ws, no server, no ws-port.js)
  mkdirSync(join(outDir, 'node_modules'), { recursive: true });
  cpSync(join(ROOT_DIR, 'package.json'), join(outDir, 'package.json'));
  cpSync(join(ROOT_DIR, 'market-service.mjs'), join(outDir, 'market-service.mjs'));
  cpSync(join(ROOT_DIR, 'feeds'), join(outDir, 'feeds'), { recursive: true });
  cpSync(join(ROOT_DIR, 'shared'), join(outDir, 'shared'), { recursive: true });
  cpSync(join(ROOT_DIR, 'src'), join(outDir, 'src'), { recursive: true });
  cpSync(join(ROOT_DIR, 'vendor'), join(outDir, 'vendor'), { recursive: true });
  cpSync(join(ROOT_DIR, 'data'), join(outDir, 'data'), { recursive: true });
  rmSync(join(outDir, 'src/ws-port.js'), { force: true });
  for (const pkg of ['fflate', 'openalgo-charts', 'pinets']) {
    cpSync(join(ROOT_DIR, 'node_modules', pkg), join(outDir, 'node_modules', pkg), { recursive: true });
  }
  assert.equal(existsSync(join(outDir, 'node_modules/ws')), false);
  assert.equal(existsSync(join(outDir, 'server')), false);

  const mod = await import(pathToFileURL(join(outDir, 'market-service.mjs')).href);
  assert.equal(typeof mod.createMarketEngine, 'function');
  const engine = mod.createMarketEngine({
    dataDirectory: dataDir,
    bundledRanksFile: join(outDir, 'data/market-cap.json'),
  });
  t.after(() => engine.close?.());
  const access = await engine.call('access.get', {});
  assert.equal(typeof access, 'object');
});

test('A1-4: Web ws-port.js forwards journal.read/append, persists across restart, and normalizes error objects to Korean strings', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'md-a1-web-journal-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  async function runWithWsPort(service) {
    const origin = `http://127.0.0.1:${service.port}`;
    const wsPortSrc = readFileSync(join(ROOT_DIR, 'src/ws-port.js'), 'utf8');
    const winListeners = new Map();
    const posted = [];
    const sessionStore = new Map();

    const mockWindow = {
      location: {
        protocol: 'http:',
        port: String(service.port),
        origin,
        href: `${origin}/?t=${encodeURIComponent(service.token)}`,
      },
      sessionStorage: {
        getItem: k => sessionStore.get(k) ?? null,
        setItem: (k, v) => sessionStore.set(k, String(v)),
      },
      history: { state: null, replaceState() {} },
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        winListeners.get(type)?.delete(fn);
      },
      postMessage(data, targetOrigin) {
        posted.push({ data, targetOrigin });
      },
      dispatch(data) {
        const ev = { source: mockWindow, origin, data };
        for (const fn of [...(winListeners.get('message') ?? [])]) fn(ev);
      },
    };

    class OriginBoundWebSocket extends WsClient {
      constructor(url) {
        super(url, { origin });
      }
    }

    const sandbox = {
      window: mockWindow,
      document: {},
      WebSocket: OriginBoundWebSocket,
      MessageChannel,
      URL,
      URLSearchParams,
      setTimeout,
      clearTimeout,
      encodeURIComponent,
    };
    vm.runInNewContext(wsPortSrc, sandbox, { filename: 'src/ws-port.js' });

    // Trigger pageReady and wait for engine-port delivery
    mockWindow.dispatch({ type: 'request-engine-port' });
    const deadline = Date.now() + 3000;
    while (!posted.some(p => p.data === 'engine-port' || p.data?.type === 'engine-port') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 15));
    }
    assert.ok(posted.some(p => p.data === 'engine-port' || p.data?.type === 'engine-port'), 'ws-port should connect and deliver engine-port');

    async function callViaWsPort(id, action, params) {
      mockWindow.dispatch({ type: 'desk-app-call', id, action, params });
      const end = Date.now() + 3000;
      while (Date.now() < end) {
        const hit = posted.find(p => p.data?.type === 'desk-app-res' && p.data?.id === id);
        if (hit) return hit.data;
        await new Promise(r => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for desk-app-res id=${id}`);
    }

    return {
      callViaWsPort,
      close() {
        for (const fn of [...(winListeners.get('pagehide') ?? [])]) fn({});
      },
    };
  }

  // First server lifecycle: append valid entry, read it, and verify Korean error on invalid entry & secrets.save
  const svc1 = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    light: true,
    noPrefill: true,
    noDepthRecord: true,
    dataDirectory: dataDir,
    envFile: join(dataDir, '.env.nonexistent'),
  });
  try {
    const client1 = await runWithWsPort(svc1);
    try {
      const appendRes = await client1.callViaWsPort('j1', 'journal.append', {
        symbol: 'BTCUSDT',
        view: '진입 후보',
        side: 'long',
        reasons: ['지지선 반등', '매수 체결 유입'],
        invalidation: '90000 이탈 시 무효',
        confidence: 0.8,
        data_quality: 'realtime',
        t: '2026-12-04T12:00:00.000Z',
      });
      assert.equal(appendRes.ok, true, `journal.append failed: ${JSON.stringify(appendRes)}`);
      assert.equal(appendRes.data.symbol, 'BTCUSDT');

      const readRes = await client1.callViaWsPort('j2', 'journal.read', { date: '2026-12-04', limit: 20 });
      assert.equal(readRes.ok, true);
      assert.equal(readRes.data.length, 1);
      assert.equal(readRes.data[0].symbol, 'BTCUSDT');

      // Invalid journal entry -> must be a Korean string, NOT "[object Object]"
      const badRes = await client1.callViaWsPort('j3', 'journal.append', {
        symbol: 'BTCUSDT',
        view: '잘못된상태',
        side: 'long',
        reasons: ['테스트'],
        invalidation: '',
        confidence: 0.5,
        data_quality: 'realtime',
      });
      assert.equal(badRes.ok, false);
      assert.equal(typeof badRes.error, 'string');
      assert.equal(badRes.error.includes('[object Object]'), false);
      assert.match(badRes.error, /관망|진입 후보|청산 후보/);

      // secrets.save in web mode -> must be Korean .env string, NOT "[object Object]"
      const secRes = await client1.callViaWsPort('s1', 'secrets.save', {});
      assert.equal(secRes.ok, false);
      assert.equal(typeof secRes.error, 'string');
      assert.equal(secRes.error.includes('[object Object]'), false);
      assert.match(secRes.error, /\.env/);
    } finally {
      client1.close();
    }
  } finally {
    await svc1.close();
  }

  // Second server lifecycle (restart): journal entry must persist on disk
  const svc2 = await startDeskService({
    port: 0,
    open: false,
    silent: true,
    light: true,
    noPrefill: true,
    noDepthRecord: true,
    dataDirectory: dataDir,
    envFile: join(dataDir, '.env.nonexistent'),
  });
  try {
    const client2 = await runWithWsPort(svc2);
    try {
      const readAfterRestart = await client2.callViaWsPort('j4', 'journal.read', { date: '2026-12-04', limit: 20 });
      assert.equal(readAfterRestart.ok, true);
      assert.equal(readAfterRestart.data.length, 1);
      assert.equal(readAfterRestart.data[0].symbol, 'BTCUSDT');
      assert.deepEqual(Array.from(readAfterRestart.data[0].reasons), ['지지선 반등', '매수 체결 유입']);
    } finally {
      client2.close();
    }
  } finally {
    await svc2.close();
  }
});

test('A1-5: Electron preload.cjs and main.mjs wire journal.read/append cleanly without importing server/', async (t) => {
  const preloadSrc = readFileSync(join(ROOT_DIR, 'electron/preload.cjs'), 'utf8');
  const mainSrc = readFileSync(join(ROOT_DIR, 'electron/main.mjs'), 'utf8');

  // Verify electron/main.mjs never imports from server/
  assert.equal(/['"]\.\.\/server\//.test(mainSrc), false, 'electron/main.mjs must not import from server/');
  assert.match(mainSrc, /'journal\.read'\s*:/);
  assert.match(mainSrc, /'journal\.append'\s*:/);

  // Execute preload.cjs in VM sandbox to verify journal.read and journal.append are allowlisted & forwarded
  const winListeners = new Map();
  const posted = [];
  const invoked = [];
  const mockWin = {
    location: { origin: 'app://desk' },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    postMessage(data, targetOrigin) { posted.push({ data, targetOrigin }); },
  };

  const dataDir = mkdtempSync(join(tmpdir(), 'md-a1-elec-journal-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const sj = createSummaryJournal({ dataDirectory: dataDir });

  const mockIpcRenderer = {
    on() { return this; },
    send() {},
    async invoke(channel, req) {
      invoked.push({ channel, req });
      if (req.action === 'journal.append') {
        return sj.appendJournal(sanitizeJournalEntry(req.params?.entry ?? req.params));
      }
      if (req.action === 'journal.read') {
        return sj.readJournal(req.params ?? {});
      }
      throw new Error('unexpected');
    },
  };

  const ctx = vm.createContext({ window: mockWin, location: mockWin.location });
  const wrapper = vm.runInContext(`(function(exports, require, module){\n${preloadSrc}\n})`, ctx);
  wrapper({}, spec => (spec === 'electron' ? { ipcRenderer: mockIpcRenderer } : null), { exports: {} });

  const dispatch = data => {
    for (const fn of [...(winListeners.get('message') ?? [])]) {
      fn({ source: mockWin, origin: 'app://desk', data });
    }
  };

  dispatch({
    type: 'desk-app-call',
    id: 'e1',
    action: 'journal.append',
    params: {
      symbol: 'ETHUSDT',
      view: '관망',
      side: '-',
      reasons: ['박스권 횡보'],
      invalidation: '상단 돌파 시 재검토',
      confidence: 0.6,
      data_quality: 'realtime',
      t: '2026-12-04T13:00:00.000Z',
    },
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(posted.at(-1).data.ok, true);
  assert.equal(posted.at(-1).data.data.symbol, 'ETHUSDT');

  dispatch({ type: 'desk-app-call', id: 'e2', action: 'journal.read', params: { date: '2026-12-04' } });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(posted.at(-1).data.ok, true);
  assert.equal(posted.at(-1).data.data.length, 1);
  assert.equal(posted.at(-1).data.data[0].symbol, 'ETHUSDT');

  // Verify persistence across new createSummaryJournal instance (simulating Electron restart)
  const sj2 = createSummaryJournal({ dataDirectory: dataDir });
  const persisted = sj2.readJournal({ date: '2026-12-04' });
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].symbol, 'ETHUSDT');

  // Verify invalid entry returns Korean validation error via preload
  dispatch({
    type: 'desk-app-call',
    id: 'e3',
    action: 'journal.append',
    params: { symbol: '', view: '관망', side: '-', reasons: ['a'], invalidation: '', confidence: 0.5, data_quality: 'realtime' },
  });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(posted.at(-1).data.ok, false);
  assert.match(posted.at(-1).data.error, /symbol/);
});

test('A1-6: All journal/app callApp actions used by renderer are wired in ws-port.js, preload.cjs, and electron/main.mjs', () => {
  const wsPortSrc = readFileSync(join(ROOT_DIR, 'src/ws-port.js'), 'utf8');
  const preloadSrc = readFileSync(join(ROOT_DIR, 'electron/preload.cjs'), 'utf8');
  const mainSrc = readFileSync(join(ROOT_DIR, 'electron/main.mjs'), 'utf8');

  const requiredActions = [
    'settings.get',
    'settings.save',
    'secrets.status',
    'secrets.save',
    'logs.recent',
    'window.detach',
    'window.fullscreen',
    'symbol.broadcast',
    'app.openDataDir',
    'journal.read',
    'journal.append',
  ];

  for (const action of requiredActions) {
    assert.ok(wsPortSrc.includes(`'${action}'`), `src/ws-port.js missing action: ${action}`);
    assert.ok(preloadSrc.includes(`'${action}'`), `electron/preload.cjs missing action: ${action}`);
    assert.ok(mainSrc.includes(`'${action}'`), `electron/main.mjs missing action: ${action}`);
  }
});
