import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { markets } from '../src/markets.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX_HTML_PATH = join(ROOT_DIR, 'index.html');
const DETACHED_HTML_PATH = join(ROOT_DIR, 'detached.html');
const MAIN_PATH = join(ROOT_DIR, 'electron', 'main.mjs');
const PRELOAD_PATH = join(ROOT_DIR, 'electron', 'preload.cjs');

function loadPreloadHarness(origin) {
  const preloadSource = readFileSync(PRELOAD_PATH, 'utf8');
  const ipcListeners = new Map();
  const winListeners = new Map();
  const posted = [];
  const sent = [];
  const invoked = [];

  const mockIpcRenderer = {
    on(channel, fn) {
      let set = ipcListeners.get(channel);
      if (!set) {
        set = new Set();
        ipcListeners.set(channel, set);
      }
      set.add(fn);
      return this;
    },
    send(channel, ...args) {
      sent.push({ channel, args });
    },
    invoke(channel, ...args) {
      invoked.push({ channel, args: JSON.parse(JSON.stringify(args)) });
      return Promise.resolve({ ok: true });
    },
    emit(channel, event, ...args) {
      for (const fn of [...(ipcListeners.get(channel) ?? [])]) {
        fn(event, ...args);
      }
    },
  };

  const mockWin = {
    location: { origin },
    addEventListener(type, fn) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    postMessage(data, targetOrigin, transfer) {
      posted.push({ data, targetOrigin, ports: transfer ? [...transfer] : undefined });
    },
    dispatchMessage(data, opts = {}) {
      const source = 'source' in opts ? opts.source : mockWin;
      const eventOrigin = 'origin' in opts ? opts.origin : origin;
      const event = { source, origin: eventOrigin, data, ports: opts.ports ?? [] };
      for (const fn of [...(winListeners.get('message') ?? [])]) {
        fn(event);
      }
    },
  };

  const context = vm.createContext({ window: mockWin, location: mockWin.location });
  const wrapper = vm.runInContext(`(function(exports, require, module) {\n${preloadSource}\n})`, context);
  const mod = { exports: {} };
  wrapper(
    mod.exports,
    specifier => {
      if (specifier === 'electron') return { ipcRenderer: mockIpcRenderer };
      throw new Error(`Unexpected require: ${specifier}`);
    },
    mod
  );

  return { ipcRenderer: mockIpcRenderer, win: mockWin, posted, sent, invoked };
}

function loadMainSymbolHarness() {
  const source = readFileSync(MAIN_PATH, 'utf8');
  const constStart = source.indexOf('const ALLOWED_DETACH_PANELS = new Set(');
  const constEnd = source.indexOf('\nfunction locate(', constStart);
  const validateStart = source.indexOf('function validateDetachParams(params) {');
  const validateEnd = source.indexOf('\nasync function openDetachedWindow(', validateStart);
  const handlersStart = source.indexOf('const APP_HANDLERS = Object.freeze({');
  const handlersEnd = source.indexOf('\nconst expectedProbeUrls =', handlersStart);

  assert.notEqual(constStart, -1);
  assert.notEqual(constEnd, -1);
  assert.notEqual(validateStart, -1);
  assert.notEqual(validateEnd, -1);
  assert.notEqual(handlersStart, -1);
  assert.notEqual(handlersEnd, -1);

  const broadcasts = [];
  const factory = new Function(
    'secretsStore',
    'currentSettings',
    'app',
    'syncAutoStart',
    'checkDir',
    'engine',
    'engineExited',
    'broadcastAppEvent',
    'openDetachedWindow',
    'BrowserWindow',
    'shell',
    'logger',
    `${source.slice(constStart, constEnd)}\n${source.slice(validateStart, validateEnd)}\n${source.slice(handlersStart, handlersEnd)}\nreturn { MARKET_SYMBOL_PATTERNS, isValidMarketSymbol, validateDetachParams, APP_HANDLERS };`
  );

  return {
    ...factory(
      {},
      {},
      { getPath: () => '' },
      () => {},
      '',
      null,
      true,
      (event, payload) => broadcasts.push({ event, payload }),
      async () => ({}),
      { fromWebContents: () => null },
      { openPath: async () => '' },
      { getRecentLogs: () => [] }
    ),
    broadcasts,
  };
}

test('M2: index.html external links include rel="noopener noreferrer" and referrerpolicy="no-referrer"', () => {
  const indexHtml = readFileSync(INDEX_HTML_PATH, 'utf8');
  const anchors = [...indexHtml.matchAll(/<a\b[^>]*>/gi)].map(m => m[0]);
  assert.ok(anchors.length >= 1, 'Expected at least one <a> tag in index.html');
  for (const tag of anchors) {
    if (/href="https?:/i.test(tag) || /target="_blank"/i.test(tag)) {
      assert.match(tag, /\brel="[^"]*\bnoopener\b[^"]*"/i);
      assert.match(tag, /\brel="[^"]*\bnoreferrer\b[^"]*"/i);
      assert.match(tag, /\breferrerpolicy="no-referrer"/i);
    }
  }

  const detachedHtml = readFileSync(DETACHED_HTML_PATH, 'utf8');
  const detachedAnchors = [...detachedHtml.matchAll(/<a\b[^>]*>/gi)].map(m => m[0]);
  assert.equal(detachedAnchors.length, 0);
});

test('M6: electron/preload.cjs enforces strict location.origin matching and rejects empty or cross-origin messages', async () => {
  const { win, posted, sent, invoked } = loadPreloadHarness('app://desk');
  for (const badOrigin of ['', undefined, null, 'null', 'https://evil.example']) {
    win.dispatchMessage({ type: 'request-engine-port' }, { source: win, origin: badOrigin });
    win.dispatchMessage({ type: 'restart-engine' }, { source: win, origin: badOrigin });
    win.dispatchMessage(
      { type: 'desk-app-call', id: 'bad-1', action: 'settings.get' },
      { source: win, origin: badOrigin }
    );
  }

  // Invalid id values are rejected
  for (const badId of ['', null, undefined, NaN, {}]) {
    win.dispatchMessage({ type: 'desk-app-call', id: badId, action: 'settings.get' }, { source: win, origin: 'app://desk' });
  }
  assert.equal(posted.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(invoked.length, 0);

  // Finite numeric id and non-empty string id are accepted; array params are sanitized to {}
  win.dispatchMessage(
    { type: 'desk-app-call', id: 123, action: 'settings.get' },
    { source: win, origin: 'app://desk' }
  );
  win.dispatchMessage(
    { type: 'desk-app-call', id: 'ok-1', action: 'settings.get', params: ['evil'] },
    { source: win, origin: 'app://desk' }
  );
  assert.equal(invoked.length, 2);
  assert.deepEqual(invoked[0].args, [{ action: 'settings.get', params: {} }]);
  assert.deepEqual(invoked[1].args, [{ action: 'settings.get', params: {} }]);

  // Opaque 'null' location.origin falls back to '*' for targetOrigin()
  const opaque = loadPreloadHarness('null');
  const port = { close() {} };
  opaque.ipcRenderer.emit('engine-port', { ports: [port] });
  opaque.ipcRenderer.emit('engine-state', {}, { status: 'ready' });
  opaque.win.dispatchMessage({ type: 'request-engine-port' }, { source: opaque.win, origin: 'null' });
  assert.ok(opaque.posted.length >= 2);
  assert.ok(opaque.posted.every(msg => msg.targetOrigin === '*'));
});

test('M7: electron/main.mjs symbol.broadcast and validateDetachParams enforce market format regexes', async () => {
  const { MARKET_SYMBOL_PATTERNS, validateDetachParams, APP_HANDLERS, broadcasts } = loadMainSymbolHarness();

  for (const [market, spec] of Object.entries(markets)) {
    assert.equal(
      MARKET_SYMBOL_PATTERNS[market].source,
      spec.format.source,
      `Pattern source mismatch for ${market}`
    );
    assert.equal(
      MARKET_SYMBOL_PATTERNS[market].flags,
      spec.format.flags,
      `Pattern flags mismatch for ${market}`
    );
  }

  const broadcast = APP_HANDLERS['symbol.broadcast'];
  const invalidCases = [
    ['us', '<img/src=x>'],
    ['crypto', '<script>'],
    ['crypto', 'BTC-USDT'],
    ['upbit', 'BTCUSDT'],
    ['kr', 'AAPL'],
    ['kr', '00593'],
    ['us', '005930'],
    ['us', 'aapl'],
  ];

  for (const [market, symbol] of invalidCases) {
    await assert.rejects(
      () => broadcast({ market, symbol }),
      /유효하지 않은 종목 코드입니다\./,
      `Expected symbol.broadcast rejection for ${market}:${symbol}`
    );
    assert.throws(
      () => validateDetachParams({ panel: 'watchlist', market, symbol }),
      /유효하지 않은 종목 코드입니다\./,
      `Expected validateDetachParams rejection for ${market}:${symbol}`
    );
  }
  assert.equal(broadcasts.length, 0);

  const validCases = [
    ['crypto', 'BTCUSDT'],
    ['spot', 'ETHUSDT'],
    ['upbit', 'KRW-BTC'],
    ['kr', '005930'],
    ['kr', '005930_NX'],
    ['us', 'AAPL'],
    ['us', 'BRK.B'],
  ];
  for (const [market, symbol] of validCases) {
    const res = await broadcast({ market, symbol });
    assert.deepEqual(res, { exchange: market, market, symbol });
    const detached = validateDetachParams({ panel: 'watchlist', market, symbol });
    assert.deepEqual(detached, { panel: 'watchlist', market, symbol });
  }
});
