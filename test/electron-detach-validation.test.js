import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PATH = join(ROOT_DIR, 'electron', 'main.mjs');
const PRELOAD_PATH = join(ROOT_DIR, 'electron', 'preload.cjs');

/**
 * Extracts validation constants, validateDetachParams, and APP_HANDLERS
 * directly from electron/main.mjs without launching Electron.
 */
function loadMainValidationHarness() {
  const source = readFileSync(MAIN_PATH, 'utf8');

  const constStart = source.indexOf('const ALLOWED_DETACH_PANELS = new Set(');
  const constEnd = source.indexOf('\nfunction locate(', constStart);
  assert.notEqual(constStart, -1, 'Could not find ALLOWED_DETACH_PANELS in electron/main.mjs');
  assert.notEqual(constEnd, -1, 'Could not find end of detach/market constants in electron/main.mjs');

  const validateStart = source.indexOf('function validateDetachParams(params) {');
  const validateEnd = source.indexOf('\nasync function openDetachedWindow(', validateStart);
  assert.notEqual(validateStart, -1, 'Could not find validateDetachParams in electron/main.mjs');
  assert.notEqual(validateEnd, -1, 'Could not find end of validateDetachParams in electron/main.mjs');

  const handlersStart = source.indexOf('const APP_HANDLERS = Object.freeze({');
  const handlersEnd = source.indexOf('\nconst expectedProbeUrls =', handlersStart);
  assert.notEqual(handlersStart, -1, 'Could not find APP_HANDLERS in electron/main.mjs');
  assert.notEqual(handlersEnd, -1, 'Could not find end of APP_HANDLERS in electron/main.mjs');

  const constBlock = source.slice(constStart, constEnd);
  const validateBlock = source.slice(validateStart, validateEnd);
  const handlersBlock = source.slice(handlersStart, handlersEnd);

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
    `${constBlock}\n${validateBlock}\n${handlersBlock}\nreturn { ALLOWED_DETACH_PANELS, MARKET_DEFAULTS, SYMBOL_PATTERN, validateDetachParams, APP_HANDLERS };`
  );

  const exported = factory(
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
  );

  return { ...exported, broadcasts };
}

function toHostRealm(value) {
  if (Array.isArray(value)) return value.map(toHostRealm);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === null || proto?.constructor?.name === 'Object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = toHostRealm(v);
      }
      return out;
    }
  }
  return value;
}

/**
 * Evaluates electron/preload.cjs inside a vm context with mocked electron & window.
 */
function loadPreloadHarness({ origin = 'app://desk', invokeImpl } = {}) {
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
      sent.push({ channel, args: args.map(toHostRealm) });
    },
    invoke(channel, ...args) {
      const hostArgs = args.map(toHostRealm);
      invoked.push({ channel, args: hostArgs });
      if (invokeImpl) return invokeImpl(channel, ...hostArgs);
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
      posted.push({
        data: toHostRealm(data),
        targetOrigin,
        ports: transfer ? [...transfer] : undefined,
      });
    },
    dispatchMessage(data, opts = {}) {
      const source = 'source' in opts ? opts.source : mockWin;
      const eventOrigin = 'origin' in opts ? opts.origin : origin;
      const ports = 'ports' in opts ? opts.ports : [];
      const event = { source, origin: eventOrigin, data, ports };
      for (const fn of [...(winListeners.get('message') ?? [])]) {
        fn(event);
      }
    },
  };

  const context = vm.createContext({
    window: mockWin,
    location: mockWin.location,
  });

  const cjsWrapper = vm.runInContext(
    `(function (exports, require, module) {\n${preloadSource}\n})`,
    context,
    { filename: PRELOAD_PATH }
  );

  const mod = { exports: {} };
  cjsWrapper(
    mod.exports,
    specifier => {
      if (specifier === 'electron') {
        return { ipcRenderer: mockIpcRenderer };
      }
      throw new Error(`Unexpected module require in preload: ${specifier}`);
    },
    mod
  );

  return { ipcRenderer: mockIpcRenderer, win: mockWin, posted, sent, invoked };
}

function flushMicrotasks() {
  return new Promise(resolvePromise => setTimeout(resolvePromise, 0));
}

test('main.mjs constants expose exact 6 ALLOWED_DETACH_PANELS, frozen MARKET_DEFAULTS, and SYMBOL_PATTERN', () => {
  const { ALLOWED_DETACH_PANELS, MARKET_DEFAULTS, SYMBOL_PATTERN } = loadMainValidationHarness();

  assert.deepEqual(
    [...ALLOWED_DETACH_PANELS],
    ['watchlist', 'screener', 'alerts', 'depth', 'order-history', 'logs']
  );
  assert.equal(ALLOWED_DETACH_PANELS.size, 6);

  assert.equal(Object.isFrozen(MARKET_DEFAULTS), true);
  assert.deepEqual(MARKET_DEFAULTS, {
    crypto: 'BTCUSDT',
    spot: 'BTCUSDT',
    upbit: 'KRW-BTC',
    kr: '005930',
    us: 'AAPL',
  });

  assert.equal(SYMBOL_PATTERN.test('BTCUSDT'), true);
  assert.equal(SYMBOL_PATTERN.test('KRW-BTC'), true);
  assert.equal(SYMBOL_PATTERN.test('A'.repeat(40)), true);
  assert.equal(SYMBOL_PATTERN.test('A'.repeat(41)), false);
  assert.equal(SYMBOL_PATTERN.test(''), false);
  assert.equal(SYMBOL_PATTERN.test('BTC USDT'), false);
  assert.equal(SYMBOL_PATTERN.test('BTC\x00USDT'), false);
  assert.equal(SYMBOL_PATTERN.test('BTC\x1fUSDT'), false);
});

test('validateDetachParams accepts all 6 panels, trims values, and defaults empty symbol to MARKET_DEFAULTS', () => {
  const { ALLOWED_DETACH_PANELS, MARKET_DEFAULTS, validateDetachParams } = loadMainValidationHarness();

  for (const panel of ALLOWED_DETACH_PANELS) {
    assert.deepEqual(validateDetachParams({ panel }), {
      panel,
      market: 'crypto',
      symbol: MARKET_DEFAULTS.crypto,
    });
    assert.deepEqual(validateDetachParams({ panel: `  ${panel}  `, market: 'us', symbol: '   ' }), {
      panel,
      market: 'us',
      symbol: MARKET_DEFAULTS.us,
    });
  }

  for (const [market, defaultSymbol] of Object.entries(MARKET_DEFAULTS)) {
    assert.deepEqual(validateDetachParams({ panel: 'watchlist', market }), {
      panel: 'watchlist',
      market,
      symbol: defaultSymbol,
    });
    assert.deepEqual(validateDetachParams({ panel: 'depth', exchange: market, symbol: '' }), {
      panel: 'depth',
      market,
      symbol: defaultSymbol,
    });
  }

  assert.deepEqual(
    validateDetachParams({ panel: 'alerts', market: 'upbit', symbol: '  KRW-ETH  ' }),
    { panel: 'alerts', market: 'upbit', symbol: 'KRW-ETH' }
  );
  assert.deepEqual(
    validateDetachParams({ panel: 'screener', market: 'kr', symbol: '000660' }),
    { panel: 'screener', market: 'kr', symbol: '000660' }
  );
});

test('validateDetachParams rejects unknown panels, prototype keys, invalid markets, and invalid symbols', () => {
  const { validateDetachParams } = loadMainValidationHarness();

  const invalidPanels = ['', '   ', 'chart', 'settings', 'unknown', null, undefined, 123, {}];
  for (const panel of invalidPanels) {
    assert.throws(
      () => validateDetachParams({ panel }),
      /지원하지 않는 분리 패널입니다\./,
      `Expected panel rejection for ${String(panel)}`
    );
  }

  const protoKeys = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'];
  for (const key of protoKeys) {
    assert.throws(
      () => validateDetachParams({ panel: key }),
      /지원하지 않는 분리 패널입니다\./,
      `Expected prototype panel rejection for ${key}`
    );
    assert.throws(
      () => validateDetachParams({ panel: 'watchlist', market: key }),
      /유효하지 않은 시장입니다\./,
      `Expected prototype market rejection for ${key}`
    );
    assert.throws(
      () => validateDetachParams({ panel: 'watchlist', exchange: key }),
      /유효하지 않은 시장입니다\./,
      `Expected prototype exchange rejection for ${key}`
    );
  }

  const invalidMarkets = ['', 'forex', 'CRYPTO', 'stocks', 123, true, {}];
  for (const market of invalidMarkets) {
    assert.throws(
      () => validateDetachParams({ panel: 'watchlist', market }),
      /유효하지 않은 시장입니다\./,
      `Expected market rejection for ${String(market)}`
    );
  }

  const invalidSymbols = [
    'BTC USDT',
    'BTC\tUSDT',
    'BTC\nUSDT',
    'BTC\rUSDT',
    'BTC\x00USDT',
    'BTC\x07USDT',
    'BTC\x1fUSDT',
    'A'.repeat(41),
  ];
  for (const symbol of invalidSymbols) {
    assert.throws(
      () => validateDetachParams({ panel: 'watchlist', market: 'crypto', symbol }),
      /유효하지 않은 종목 코드입니다\./,
      `Expected symbol rejection for ${JSON.stringify(symbol)}`
    );
  }
});

test('symbol.broadcast accepts normalized { market, symbol } and rejects prototype keys or invalid symbols', async () => {
  const { APP_HANDLERS, MARKET_DEFAULTS, broadcasts } = loadMainValidationHarness();
  const broadcastHandler = APP_HANDLERS['symbol.broadcast'];

  for (const [market, defaultSymbol] of Object.entries(MARKET_DEFAULTS)) {
    const res = await broadcastHandler({ market, symbol: `  ${defaultSymbol}  ` });
    assert.deepEqual(res, {
      exchange: market,
      market,
      symbol: defaultSymbol,
    });
  }

  const viaExchange = await broadcastHandler({ exchange: 'us', symbol: '  BRK.B  ' });
  assert.deepEqual(viaExchange, {
    exchange: 'us',
    market: 'us',
    symbol: 'BRK.B',
  });

  assert.equal(broadcasts.length, Object.keys(MARKET_DEFAULTS).length + 1);
  assert.deepEqual(broadcasts[0], {
    event: 'select-symbol',
    payload: { exchange: 'crypto', market: 'crypto', symbol: 'BTCUSDT' },
  });

  const countBeforeFailures = broadcasts.length;

  const protoKeys = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'];
  for (const key of protoKeys) {
    await assert.rejects(
      () => broadcastHandler({ market: key, symbol: 'AAPL' }),
      /유효하지 않은 거래소입니다\./
    );
    await assert.rejects(
      () => broadcastHandler({ exchange: key, symbol: 'AAPL' }),
      /유효하지 않은 거래소입니다\./
    );
  }

  for (const badMarket of [undefined, null, '', 'forex', 'US', 42]) {
    await assert.rejects(
      () => broadcastHandler({ market: badMarket, symbol: 'AAPL' }),
      /유효하지 않은 거래소입니다\./
    );
  }

  const badSymbols = [
    undefined,
    null,
    123,
    '',
    '   ',
    '\t\n',
    'BTC USDT',
    'AA\tPL',
    'AA\nPL',
    'BTC\x00USDT',
    'BTC\x1fUSDT',
    'S'.repeat(41),
  ];
  for (const symbol of badSymbols) {
    await assert.rejects(
      () => broadcastHandler({ market: 'us', symbol }),
      /유효하지 않은 종목 코드입니다\./,
      `Expected symbol rejection for ${JSON.stringify(symbol)}`
    );
  }

  assert.equal(broadcasts.length, countBeforeFailures, 'Rejected calls must never emit select-symbol');
});

test('electron/preload.cjs rejects unknown and prototype-key actions without calling ipcRenderer.invoke', async () => {
  const { win, posted, invoked } = loadPreloadHarness({
    origin: 'app://desk',
    invokeImpl: async (_channel, req) => ({ echoed: req }),
  });

  const rejectedActions = [
    'unknown.action',
    'shell.exec',
    'app.quit',
    '',
    null,
    undefined,
    123,
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
  ];

  for (let i = 0; i < rejectedActions.length; i += 1) {
    const id = `bad-${i}`;
    win.dispatchMessage({
      type: 'desk-app-call',
      id,
      action: rejectedActions[i],
      params: { x: 1 },
    });
  }

  await flushMicrotasks();

  assert.equal(invoked.length, 0);
  assert.equal(posted.length, rejectedActions.length);
  for (let i = 0; i < rejectedActions.length; i += 1) {
    assert.deepEqual(posted[i], {
      data: {
        type: 'desk-app-res',
        id: `bad-${i}`,
        ok: false,
        error: '허용되지 않은 앱 요청입니다.',
      },
      targetOrigin: 'app://desk',
      ports: undefined,
    });
  }

  win.dispatchMessage({
    type: 'desk-app-call',
    id: 'good-1',
    action: 'window.detach',
    params: { panel: 'watchlist', market: 'us', symbol: 'AAPL' },
  });
  await flushMicrotasks();

  assert.equal(invoked.length, 1);
  assert.deepEqual(invoked[0], {
    channel: 'desk-app-call',
    args: [{ action: 'window.detach', params: { panel: 'watchlist', market: 'us', symbol: 'AAPL' } }],
  });
  assert.deepEqual(posted.at(-1), {
    data: {
      type: 'desk-app-res',
      id: 'good-1',
      ok: true,
      data: { echoed: { action: 'window.detach', params: { panel: 'watchlist', market: 'us', symbol: 'AAPL' } } },
    },
    targetOrigin: 'app://desk',
    ports: undefined,
  });
});

test('electron/preload.cjs ignores message events from untrusted event.source or invalid origins', async () => {
  const { ipcRenderer, win, posted, sent, invoked } = loadPreloadHarness({ origin: 'app://desk' });

  const port = { label: 'engine-port', closed: false, close() { this.closed = true; } };
  ipcRenderer.emit('engine-port', { ports: [port] });

  const untrustedSources = [null, undefined, {}, { location: { origin: 'app://desk' } }];
  for (const source of untrustedSources) {
    win.dispatchMessage({ type: 'request-engine-port' }, { source, origin: 'app://desk' });
    win.dispatchMessage({ type: 'restart-engine' }, { source, origin: 'app://desk' });
    win.dispatchMessage(
      { type: 'desk-app-call', id: 'src-bad', action: 'window.detach', params: { panel: 'logs' } },
      { source, origin: 'app://desk' }
    );
    win.dispatchMessage(
      { type: 'desk-app-call', id: 'src-bad-act', action: 'evil.action' },
      { source, origin: 'app://desk' }
    );
  }

  const invalidOrigins = ['https://evil.example', 'http://localhost:3000', 'app://other', 'file://', 'null'];
  for (const badOrigin of invalidOrigins) {
    win.dispatchMessage({ type: 'request-engine-port' }, { source: win, origin: badOrigin });
    win.dispatchMessage({ type: 'restart-engine' }, { source: win, origin: badOrigin });
    win.dispatchMessage(
      { type: 'desk-app-call', id: 'ori-bad', action: 'symbol.broadcast', params: { market: 'us', symbol: 'AAPL' } },
      { source: win, origin: badOrigin }
    );
    win.dispatchMessage(
      { type: 'desk-app-call', id: 'ori-bad-act', action: 'evil.action' },
      { source: win, origin: badOrigin }
    );
  }

  await flushMicrotasks();

  assert.equal(posted.length, 0, 'Untrusted source/origin must never trigger postMessage responses or port delivery');
  assert.equal(sent.length, 0, 'Untrusted source/origin must never trigger restart-engine');
  assert.equal(invoked.length, 0, 'Untrusted source/origin must never trigger ipcRenderer.invoke');
  assert.equal(port.closed, false);

  // Confirm pending port is still preserved and delivered once a trusted message arrives.
  win.dispatchMessage({ type: 'request-engine-port' }, { source: win, origin: 'app://desk' });
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0], {
    data: 'engine-port',
    targetOrigin: 'app://desk',
    ports: [port],
  });
});
