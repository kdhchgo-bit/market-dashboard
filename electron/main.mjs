// No HTTP server, no listening port. UI loads from app://desk, data runs in a utility process.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeImage,
  Notification,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
} from 'electron';
import { createSecretsStore } from './secrets-store.mjs';
import { createRotatingLogger, createTrayIconPng, createTrayManager, redactSecrets, syncAutoStart } from './tray-log.mjs';
import { createWindowStateStore } from './window-state.mjs';
import {
  CONTENT_TYPES,
  STUDY_WORKER_CSP,
  SVG_CSP,
  createRouteLocator,
  buildDocumentCsp as buildSharedDocumentCsp,
} from '../shared/app-routes.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { sanitizeJournalEntry } from '../shared/journal-entry.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..');
const APP_PRODUCT_NAME = 'Market Desk';
const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.0.0';
  } catch {
    return app.getVersion?.() || '1.0.0';
  }
})();
try {
  app.setName?.(APP_PRODUCT_NAME);
} catch {
  // Ignore if app.setName is unavailable.
}
const checkDir = app.commandLine.getSwitchValue('selfcheck');
const protoMode = !app.isPackaged && app.commandLine.hasSwitch('proto');
const verifyAction = app.commandLine.getSwitchValue('verify-action').trim();

function parsePositiveIntSwitch(name) {
  const raw = app.commandLine.getSwitchValue(name);
  if (!raw) return null;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 200 ? Math.round(num) : null;
}

const widthSwitch = parsePositiveIntSwitch('width');
const heightSwitch = parsePositiveIntSwitch('height');

if (checkDir) app.setPath('userData', join(checkDir, 'user-data'));
app.setAppUserModelId('com.marketdesk.app');

const scaleSwitch = app.commandLine.getSwitchValue('scale');
if (scaleSwitch) {
  const scaleValue = Number(scaleSwitch);
  if (Number.isFinite(scaleValue) && scaleValue > 0) {
    app.commandLine.appendSwitch('force-device-scale-factor', String(scaleValue));
  }
}

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const ALLOWED_EXTERNAL_PATHS = new Set(['/markets/us/equities/market-statistics/book-viewer/']);
const ALLOWED_CBOE_BOOK_PATH = /^\/us\/equities\/market_statistics\/book\/[A-Za-z][A-Za-z0-9.-]{0,19}\/?$/;

function isAllowedExternalUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'www.cboe.com') return false;
  if (parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  if (parsed.pathname.includes('..')) return false;
  return ALLOWED_EXTERNAL_PATHS.has(parsed.pathname) || ALLOWED_CBOE_BOOK_PATH.test(parsed.pathname);
}
const ALLOWED_DETACH_PANELS = new Set(['watchlist', 'screener', 'alerts', 'depth', 'order-history', 'logs']);
const MARKET_DEFAULTS = Object.freeze({
  crypto: 'BTCUSDT',
  spot: 'BTCUSDT',
  upbit: 'KRW-BTC',
  kr: '005930',
  us: 'AAPL',
});
const SYMBOL_PATTERN = /^[^\s\x00-\x1f]{1,40}$/;
const CRYPTO_PAIR_PATTERN = /^[\p{L}\p{N}_]{2,40}$/u;
const MARKET_SYMBOL_PATTERNS = Object.freeze({
  crypto: CRYPTO_PAIR_PATTERN,
  spot: CRYPTO_PAIR_PATTERN,
  upbit: /^[A-Z0-9]+-[A-Z0-9]{1,30}$/,
  kr: /^[A-Z0-9]{6}(?:_(?:NX|AL))?$/,
  us: /^[A-Z][A-Z0-9.\-$^+]{0,19}$/,
});

function isValidMarketSymbol(market, symbol) {
  if (typeof market !== 'string' || !Object.hasOwn(MARKET_SYMBOL_PATTERNS, market)) return false;
  if (typeof symbol !== 'string' || !SYMBOL_PATTERN.test(symbol)) return false;
  return MARKET_SYMBOL_PATTERNS[market].test(symbol);
}

function locate(path) {
  if (typeof createRouteLocator === 'function') {
    return (locate._shared ??= createRouteLocator({ root, here, protoMode }))(path);
  }
  if (typeof path !== 'string' || path.includes('\0') || path.includes('\\') || path.includes('..') || /(?:%2e|%2f|%5c|%00)/i.test(path)) {
    return undefined;
  }
  if (path === '/') return protoMode ? join(here, 'proto', 'index.html') : join(root, 'index.html');
  if (path === '/detached' || path === '/detached.html') return join(root, 'detached.html');
  if (protoMode && path === '/proto.js') return join(here, 'proto', 'proto.js');
  if (/^\/src\/[a-z][a-z\d-]*\.(js|css)$/.test(path)) return join(root, path);
  if (/^\/src\/heatmap-pro\/[a-z][a-z\d-]*\.(js|css|html)$/.test(path)) return join(root, path);
  if (path === '/vendor/pinets.mjs') return join(root, 'node_modules/pinets/dist/pinets.min.browser.es.js');
  const chart = path.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
  if (chart) return join(root, 'node_modules/openalgo-charts/dist', chart[1]);
  const dom = path.match(/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/);
  if (dom) return join(root, 'vendor/open-dom-heatmap', dom[1]);
  const flowmapGl = path.match(/^\/vendor\/flowmap-gl\/((?:shaders\/)?[A-Za-z0-9_-]+\.mjs)$/);
  if (flowmapGl) return join(root, 'vendor/flowmap-gl', flowmapGl[1]);
  const oakscript = path.match(/^\/vendor\/oakscript\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs)$/);
  if (oakscript) return join(root, 'vendor/oakscript', oakscript[1]);
  const lwcIndicators = path.match(/^\/vendor\/lwc-indicators\/((?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs)$/);
  if (lwcIndicators) return join(root, 'vendor/lwc-indicators', lwcIndicators[1]);
}

const pageCsp = new Map();
function buildDocumentCsp(body) {
  if (typeof buildSharedDocumentCsp === 'function') {
    return buildSharedDocumentCsp(body);
  }
  const match = body.toString().match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const hashSource = match
    ? `'sha256-${createHash('sha256').update(match[1].replace(/\r\n/g, '\n')).digest('base64')}'`
    : '';
  const scriptSrc = hashSource ? `'self' ${hashSource}` : "'self'";
  return `default-src 'none'; script-src ${scriptSrc}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

async function serve(request) {
  const url = new URL(request.url);
  const file = url.host === 'desk' && request.method === 'GET' ? locate(url.pathname) : undefined;
  if (!file) return new Response('Not found', { status: 404 });
  let body;
  try {
    body = await readFile(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return new Response('Not found', { status: 404 });
    throw error;
  }
  const contentTypes = typeof CONTENT_TYPES === 'object' ? CONTENT_TYPES : types;
  const fileExt = extname(file);
  const rawContentType = contentTypes[fileExt] || 'application/octet-stream';
  const headers = {
    'Content-Type': rawContentType.includes('charset=') ? rawContentType : `${rawContentType}; charset=utf-8`,
    'X-Content-Type-Options': 'nosniff',
  };
  if (url.pathname === '/' || url.pathname === '/detached' || url.pathname === '/detached.html' || extname(file) === '.html') {
    let csp = pageCsp.get(url.pathname);
    if (!csp) {
      csp = buildDocumentCsp(body);
      pageCsp.set(url.pathname, csp);
    }
    headers['Content-Security-Policy'] = csp;
    headers['Referrer-Policy'] = 'no-referrer';
  }
  // User studies evaluate code, so only this worker may use eval and it gets no network.
  if (url.pathname === '/src/study-worker.js') {
    headers['Content-Security-Policy'] = typeof STUDY_WORKER_CSP === 'string'
      ? STUDY_WORKER_CSP
      : "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none'; worker-src 'none'; child-src 'none'";
  } else if (fileExt === '.svg') {
    headers['Content-Security-Policy'] = typeof SVG_CSP === 'string' ? SVG_CSP : "default-src 'none'; frame-ancestors 'none'";
    headers['Referrer-Policy'] = 'no-referrer';
  }
  return new Response(body, { headers });
}

let window, engine, appIcon, trayManager;
let engineExited = false;
let stopPromise = null;
let stopComplete = false;
let quitting = false;
let forceQuit = false;
let cleanupComplete = false;
let cleanupPromise = null;
let restarting = false;
let externalNetworkRequests = 0;
let currentSettings = { closeToTray: true, desktopNotifications: true, autoStart: false, alpacaFeed: 'iex' };
const detachedWindows = new Map();

const secretsStore = createSecretsStore({ userDataDir: app.getPath('userData'), safeStorage });
const windowStateStore = createWindowStateStore({
  filePath: join(app.getPath('userData'), 'window-state.json'),
  getDisplays: () => screen.getAllDisplays(),
});
const logger = createRotatingLogger({
  logDir: join(app.getPath('userData'), 'logs'),
  onEntry: entry => broadcastAppEvent('desk-log', entry),
});
const summaryJournal = createSummaryJournal({
  dataDirectory: app.getPath('userData'),
});

function getAllWindows() {
  const targets = [];
  if (window && !window.isDestroyed()) targets.push(window);
  for (const win of detachedWindows.values()) {
    if (win && !win.isDestroyed()) targets.push(win);
  }
  return targets;
}

function broadcastAppEvent(eventName, payload) {
  for (const win of getAllWindows()) {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send('desk-app-event', { event: eventName, payload });
    }
  }
}

function sendEngineState(payload) {
  for (const win of getAllWindows()) {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send('engine-state', payload);
    }
  }
}

function showMainWindow() {
  if (!window || window.isDestroyed()) return;
  if (!window.isVisible()) window.show();
  if (window.isMinimized()) window.restore();
  window.focus();
}

function saveBoundsFor(win, stateKey) {
  if (!win || win.isDestroyed()) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    const display = screen.getDisplayMatching(bounds);
    windowStateStore.save(stateKey, {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized,
      displayId: display?.id,
    });
  } catch {
    // Ignore bounds queries on closing windows.
  }
}

function saveAllWindowStates() {
  if (window && !window.isDestroyed()) saveBoundsFor(window, 'main');
  for (const [panel, win] of detachedWindows.entries()) {
    if (win && !win.isDestroyed()) saveBoundsFor(win, `detach:${panel}`);
  }
}

function bindWindowState(win, stateKey, { onClose } = {}) {
  win.on('resize', () => saveBoundsFor(win, stateKey));
  win.on('move', () => saveBoundsFor(win, stateKey));
  win.on('maximize', () => saveBoundsFor(win, stateKey));
  win.on('unmaximize', () => saveBoundsFor(win, stateKey));
  win.on('close', event => {
    saveBoundsFor(win, stateKey);
    onClose?.(event);
  });
}

function hardenWebContents(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
}

function handleEngineMessage(msg) {
  if (msg?.type === 'notify') {
    if (currentSettings.desktopNotifications === false) return;
    if (!Notification.isSupported()) return;
    const payload = msg.payload ?? {};
    const title = [payload.symbol, payload.title].filter(Boolean).join(' · ') || 'Market Desk 알림';
    const body = String(payload.message ?? payload.body ?? '');
    const note = new Notification({ title, body, icon: appIcon });
    note.on('click', () => showMainWindow());
    note.show();
    return;
  }
  if (msg?.type === 'log' && msg.entry) {
    logger.log(msg.entry.level, msg.entry.scope, msg.entry.message);
  }
}

async function startEngine() {
  engineExited = false;
  stopPromise = null;
  stopComplete = false;
  const bundledRanksPath = app.isPackaged ? join(process.resourcesPath, 'data', 'market-cap.json') : join(root, 'data', 'market-cap.json');
  const currentEngine = utilityProcess.fork(
    join(here, 'engine.mjs'),
    [app.getPath('userData'), bundledRanksPath],
    { serviceName: 'Market Desk engine', stdio: 'inherit' },
  );
  engine = currentEngine;
  currentEngine.on('message', handleEngineMessage);
  currentEngine.on('exit', code => {
    if (engine === currentEngine) engineExited = true;
    logger.log('error', 'engine', `engine exit ${code}`);
    if (!quitting && !restarting && engine === currentEngine) {
      sendEngineState({ status: 'crashed', code, message: '시세 엔진이 예기치 않게 종료되었습니다.' });
    }
  });
  try {
    const secrets = await secretsStore.loadSecrets();
    if (engine === currentEngine && !engineExited && !quitting) {
      currentEngine.postMessage({ type: 'secrets', secrets });
    }
  } catch (error) {
    logger.log('warn', 'secrets', `초기 API 키 로드 실패: ${error?.message || '오류'}`);
  }
}

function stopEngine() {
  const target = engine;
  if (!target || engineExited || stopComplete) {
    stopComplete = true;
    return Promise.resolve();
  }
  if (stopPromise) return stopPromise;
  stopPromise = new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      target.off('exit', onExit);
      stopComplete = true;
      resolve();
    };
    const onExit = () => {
      if (engine === target) engineExited = true;
      finish();
    };
    const timer = setTimeout(() => {
      if (engine === target && !engineExited) target.kill();
      finish();
    }, 3000);
    target.on('exit', onExit);
    try {
      target.postMessage({ type: 'shutdown' });
    } catch {
      if (engine === target && !engineExited) target.kill();
      finish();
    }
  });
  return stopPromise;
}

function connectWindow(targetWin) {
  if (!engine || engineExited || !targetWin || targetWin.isDestroyed()) return;
  const { port1, port2 } = new MessageChannelMain();
  engine.postMessage({ type: 'client' }, [port1]);
  targetWin.webContents.postMessage('engine-port', null, [port2]);
  targetWin.webContents.send('engine-state', { status: 'ready' });
}

function connectAllWindows() {
  for (const win of getAllWindows()) {
    connectWindow(win);
  }
}

function validateDetachParams(params) {
  const panel = typeof params.panel === 'string' ? params.panel.trim() : '';
  if (!ALLOWED_DETACH_PANELS.has(panel)) {
    throw new Error('지원하지 않는 분리 패널입니다.');
  }
  const rawMarket = params.market ?? params.exchange ?? 'crypto';
  if (typeof rawMarket !== 'string' || !Object.hasOwn(MARKET_DEFAULTS, rawMarket)) {
    throw new Error('유효하지 않은 시장입니다.');
  }
  const rawSymbol = typeof params.symbol === 'string' ? params.symbol.trim() : '';
  if (rawSymbol && !isValidMarketSymbol(rawMarket, rawSymbol)) {
    throw new Error('유효하지 않은 종목 코드입니다.');
  }
  const symbol = rawSymbol || MARKET_DEFAULTS[rawMarket];
  return { panel, market: rawMarket, symbol };
}

async function openDetachedWindow(params) {
  const { panel, market, symbol } = validateDetachParams(params);
  const existing = detachedWindows.get(panel);
  if (existing && !existing.isDestroyed()) {
    if (!existing.isVisible()) existing.show();
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    // 이미 열린 창도 지금 요청한 종목으로 바꾼다.
    existing.webContents?.send?.('desk-app-event', { event: 'select-symbol', payload: { exchange: market, market, symbol } });
    return { panel, market, symbol, focused: true };
  }

  const bounds = await windowStateStore.load(`detach:${panel}`, { width: 760, height: 560 });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 420,
    minHeight: 320,
    backgroundColor: '#11151c',
    autoHideMenuBar: true,
    icon: appIcon,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  detachedWindows.set(panel, win);
  if (bounds.maximized) win.maximize();

  hardenWebContents(win);
  bindWindowState(win, `detach:${panel}`);
  win.webContents.on('did-finish-load', () => connectWindow(win));
  win.on('closed', () => {
    if (detachedWindows.get(panel) === win) detachedWindows.delete(panel);
  });

  const qs = new URLSearchParams({ panel, market, symbol }).toString();
  await win.loadURL(`app://desk/detached?${qs}`);
  return { panel, market, symbol, opened: true };
}

function isManagedSender(webContents) {
  if (!webContents || webContents.isDestroyed()) return false;
  const senderUrl = webContents.getURL?.() || '';
  if (!senderUrl.startsWith('app://desk/')) return false;
  return getAllWindows().some(win => win.webContents === webContents);
}

const APP_HANDLERS = Object.freeze({
  'settings.get': async () => {
    const loaded = await secretsStore.loadSettings();
    currentSettings = loaded;
    return {
      ...loaded,
      userDataDir: app.getPath('userData'),
      appInfo: {
        productName: APP_PRODUCT_NAME,
        version: APP_VERSION,
        signed: false,
        runtime: 'electron',
        electronVersion: process.versions.electron || '',
        nodeVersion: process.versions.node || '',
        licensePath: '/THIRD_PARTY_LICENSES.txt',
      },
    };
  },
  'app.licenses': async () => {
    try {
      return { text: await readFile(join(root, 'THIRD_PARTY_LICENSES.txt'), 'utf8') };
    } catch (primaryErr) {
      if (process.resourcesPath) {
        try {
          return { text: await readFile(join(process.resourcesPath, 'THIRD_PARTY_LICENSES.txt'), 'utf8') };
        } catch {}
      }
      throw primaryErr;
    }
  },
  'settings.save': async params => {
    const prevAutoStart = currentSettings.autoStart;
    const next = await secretsStore.saveSettings(params);
    currentSettings = next;
    if (next.autoStart !== prevAutoStart) {
      syncAutoStart(app, next.autoStart, { disabled: Boolean(checkDir) });
    }
    return { ...next, userDataDir: app.getPath('userData') };
  },
  'secrets.status': async () => secretsStore.getSecretStatus(),
  'secrets.save': async params => {
    const status = await secretsStore.saveSecretUpdates(params ?? {});
    currentSettings = { ...currentSettings, alpacaFeed: status.alpacaFeed };
    const secrets = await secretsStore.loadSecrets();
    if (engine && !engineExited) {
      engine.postMessage({ type: 'secrets', secrets });
    }
    broadcastAppEvent('access-changed', status);
    return status;
  },
  'window.detach': async params => openDetachedWindow(params),
  'window.fullscreen': async (params, event) => {
    const targetWin = BrowserWindow.fromWebContents(event.sender);
    if (!targetWin || targetWin.isDestroyed()) {
      throw new Error('대상 창을 찾을 수 없습니다.');
    }
    const next = typeof params.fullScreen === 'boolean' ? params.fullScreen : !targetWin.isFullScreen();
    targetWin.setFullScreen(next);
    return { fullScreen: targetWin.isFullScreen() };
  },
  'app.openDataDir': async () => {
    const dir = app.getPath('userData');
    await mkdir(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
    return { ok: true, path: dir };
  },
  'logs.recent': async params => {
    const rawLimit = Number(params.limit);
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(0, Math.floor(rawLimit))) : 500;
    return logger.getRecentLogs(limit);
  },
  'symbol.broadcast': async params => {
    const exchange = params.exchange ?? params.market;
    const symbol = typeof params.symbol === 'string' ? params.symbol.trim() : '';
    if (typeof exchange !== 'string' || !Object.hasOwn(MARKET_DEFAULTS, exchange)) {
      throw new Error('유효하지 않은 거래소입니다.');
    }
    if (!symbol || !isValidMarketSymbol(exchange, symbol)) {
      throw new Error('유효하지 않은 종목 코드입니다.');
    }
    const payload = { exchange, market: exchange, symbol };
    broadcastAppEvent('select-symbol', payload);
    return payload;
  },
  'journal.read': async params => summaryJournal.readJournal(params ?? {}),
  'journal.append': async params => summaryJournal.appendJournal(sanitizeJournalEntry(params?.entry ?? params)),
});

const expectedProbeUrls = ['api.binance.com/api/v3/time', 'stream.binance.com:9443/ws/btcusdt@aggTrade'];
const isExpectedCspBlock = message =>
  /Content Security Policy/i.test(message) && expectedProbeUrls.some(url => message.includes(url));

async function runVerifyAction(action, problems) {
  if (!action) return null;

  if (action === 'save-state') {
    const uiState = await window.webContents.executeJavaScript(`(async () => {
      const dbg = globalThis.__deskDebug;
      const layoutSelect = document.getElementById('chart-layout');
      if (dbg?.workspace) {
        dbg.workspace.setPreset('2x2');
      } else if (layoutSelect) {
        const opt2x2 = [...layoutSelect.options].find(o => o.value === '2x2' || o.value === '4');
        if (opt2x2) {
          layoutSelect.value = opt2x2.value;
          layoutSelect.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      if (dbg?.panelManager) {
        dbg.panelManager.openBottomTab('logs');
      } else {
        const bottomToggle = document.getElementById('bottom-dock-toggle');
        if (bottomToggle && bottomToggle.getAttribute('aria-expanded') !== 'true') bottomToggle.click();
      }

      const w = dbg?.workspace?.activeWidget?.();
      const bars = w?.series?.getData?.() ?? [];
      const lastBar = bars.at(-1) ?? { time: Math.floor(Date.now() / 1000), close: 60000 };
      let addedDrawingId = null;
      if (w?.draw?.add) {
        const added = w.draw.add({
          tool: 'horizontal-line',
          paneIndex: w.chart?.primaryPaneIndex?.() ?? 0,
          points: [{ time: lastBar.time, price: lastBar.close }],
        });
        addedDrawingId = added?.id ?? null;
      }

      if (dbg?.workspace && dbg?.panelManager) {
        await dbg.workspace.autoSave(dbg.panelManager.getState());
      }
      await new Promise(resolve => setTimeout(resolve, 1200));

      const canvases = document.querySelectorAll('#chart-grid canvas, .oac-grid canvas').length;
      const gridCells = document.querySelectorAll('.oac-grid__cell').length;
      const bottomToggle = document.getElementById('bottom-dock-toggle');
      const drawingsCount = w?.draw?.drawings?.()?.length ?? w?.draw?.toJSON?.()?.drawings?.length ?? 0;
      const storageKeys = Object.keys(localStorage).filter(k => k.startsWith('market-desk'));
      return {
        layoutValue: layoutSelect?.value ?? null,
        gridCells,
        canvases,
        bottomExpanded: bottomToggle?.getAttribute('aria-expanded') ?? null,
        addedDrawingId,
        drawingsCount,
        storageKeys,
      };
    })()`);

    saveBoundsFor(window, 'main');
    await windowStateStore.flush();
    const storedWindowState = await windowStateStore.load('main');
    const ok = Boolean(
      uiState
      && uiState.gridCells >= 4
      && uiState.canvases >= 4
      && uiState.bottomExpanded === 'true'
      && uiState.drawingsCount >= 1,
    );
    return { action, ok, uiState, storedWindowState };
  }

  if (action === 'check-restored') {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const uiState = await window.webContents.executeJavaScript(`(() => {
      const dbg = globalThis.__deskDebug;
      const w = dbg?.workspace?.activeWidget?.();
      const layoutSelect = document.getElementById('chart-layout');
      const bottomToggle = document.getElementById('bottom-dock-toggle');
      const canvases = document.querySelectorAll('#chart-grid canvas, .oac-grid canvas').length;
      const gridCells = document.querySelectorAll('.oac-grid__cell').length;
      const drawingsCount = w?.draw?.drawings?.()?.length ?? w?.draw?.toJSON?.()?.drawings?.length ?? 0;
      const pmState = dbg?.panelManager?.getState?.() ?? null;
      const storageKeys = Object.keys(localStorage).filter(k => k.startsWith('market-desk'));
      return {
        layoutValue: layoutSelect?.value ?? null,
        gridCells,
        canvases,
        bottomExpanded: bottomToggle?.getAttribute('aria-expanded') ?? null,
        pmState,
        drawingsCount,
        storageKeys,
      };
    })()`);
    const currentBounds = window.getBounds();
    const storedWindowState = await windowStateStore.load('main');
    const ok = Boolean(
      uiState
      && uiState.gridCells >= 4
      && uiState.canvases >= 4
      && uiState.bottomExpanded === 'true'
      && uiState.pmState?.bottomTab === 'logs'
      && uiState.drawingsCount >= 1,
    );
    return { action, ok, uiState, currentBounds, storedWindowState };
  }

  if (action === 'study-test') {
    const studyState = await window.webContents.executeJavaScript(`(async () => {
      const editor = document.getElementById('editor');
      const editorToggle = document.getElementById('editor-toggle');
      const editorTab = document.querySelector('[role="tab"][data-tab="editor"]');
      if (editorTab) editorTab.click();
      else if (editor && editor.hidden && editorToggle) editorToggle.click();

      const lang = document.getElementById('language');
      const code = document.getElementById('code');
      const runBtn = document.getElementById('run');
      const statusEl = document.getElementById('script-status');
      const visibleBtn = document.getElementById('study-visible');
      if (!lang || !code || !runBtn || !statusEl) {
        return { ok: false, error: '코드 지표 UI 요소를 찾을 수 없습니다.' };
      }
      lang.value = 'js';
      lang.dispatchEvent(new Event('change', { bubbles: true }));
      if (!code.value.trim()) {
        code.value = 'return bars.map(b => b.close);';
      }
      runBtn.click();

      const deadline = Date.now() + 10000;
      let statusText = '';
      while (Date.now() < deadline) {
        statusText = statusEl.textContent?.trim() ?? '';
        if (statusText.startsWith('적용됨') || (statusText && statusText !== '계산 중')) break;
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      if (statusText.startsWith('적용됨')) {
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))));
      }
      return {
        ok: statusText.startsWith('적용됨'),
        scriptStatus: statusText,
        studyVisible: visibleBtn?.getAttribute('aria-pressed') ?? null,
      };
    })()`);
    return { action, ...studyState };
  }

  if (action === 'detach-test') {
    const detachCall = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const id = 'selfcheck-detach-' + Date.now();
      const timer = setTimeout(() => {
        window.removeEventListener('message', onMsg);
        reject(new Error('window.detach 응답 시간 초과'));
      }, 10000);
      function onMsg(event) {
        if (event.source !== window || event.data?.type !== 'desk-app-res' || event.data?.id !== id) return;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(event.data);
      }
      window.addEventListener('message', onMsg);
      window.postMessage({
        type: 'desk-app-call',
        id,
        action: 'window.detach',
        params: { panel: 'watchlist', market: 'crypto', symbol: 'BTCUSDT' },
      }, location.origin);
    })`);

    const detachedWin = detachedWindows.get('watchlist');
    if (detachedWin && !detachedWin.isDestroyed()) {
      detachedWin.webContents.on('console-message', event => {
        if (!['warning', 'error'].includes(event.level)) return;
        if (isExpectedCspBlock(event.message)) return;
        problems.push(`[detached] ${event.message}`);
      });
    }

    let detachedHealth = null;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && detachedWin && !detachedWin.isDestroyed()) {
      detachedHealth = await detachedWin.webContents.executeJavaScript('globalThis.__deskHealth ?? null').catch(() => null);
      if (detachedHealth?.ready === true) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }

    const detachedCount = detachedWindows.size;
    const detachedBounds = detachedWin && !detachedWin.isDestroyed() ? detachedWin.getBounds() : null;
    if (detachedWin && !detachedWin.isDestroyed()) {
      await mkdir(checkDir, { recursive: true });
      await writeFile(join(checkDir, 'detached.png'), (await detachedWin.webContents.capturePage()).toPNG());
      detachedWin.close();
      await windowStateStore.flush();
    }

    return {
      action,
      ok: Boolean(detachCall?.ok && detachedHealth?.ready === true && detachedCount >= 1),
      detachCall,
      detachedCount,
      detachedBounds,
      detachedHealth,
    };
  }

  return { action, ok: false, error: `지원하지 않는 verify-action입니다: ${action}` };
}

async function selfcheck() {
  const problems = [];
  const expectedCspBlocks = [];
  window.webContents.on('console-message', event => {
    if (!['warning', 'error'].includes(event.level)) return;
    if (isExpectedCspBlock(event.message)) expectedCspBlocks.push(event.message);
    else problems.push(event.message);
  });
  const deadline = Date.now() + 45000;
  let result;
  while (Date.now() < deadline && !result) {
    await new Promise(resolve => setTimeout(resolve, 500));
    result = await window.webContents.executeJavaScript(`(() => {
      const health = globalThis.__deskHealth ?? globalThis.protoResult ?? null;
      if (health && (health.ready === true || !('ready' in health))) return health;
      const quote = document.getElementById('quote-status')?.textContent ?? '';
      const feed = document.getElementById('feed-status')?.textContent ?? '';
      const hasCanvas = Boolean(document.querySelector('#chart canvas'));
      if (hasCanvas && quote.includes('최근 봉')) {
        return { ready: true, origin: location.origin, quoteStatus: quote, feedStatus: feed };
      }
      return null;
    })()`).catch(() => null);
  }
  await new Promise(resolve => setTimeout(resolve, 1500));

  let actionResult = null;
  if (verifyAction) {
    try {
      actionResult = await runVerifyAction(verifyAction, problems);
    } catch (error) {
      actionResult = { action: verifyAction, ok: false, error: error?.message || String(error) };
      problems.push(`verify-action(${verifyAction}): ${actionResult.error}`);
    }
  }

  await mkdir(checkDir, { recursive: true });
  await writeFile(join(checkDir, 'window.png'), (await window.webContents.capturePage()).toPNG());
  await writeFile(join(checkDir, 'result.json'), JSON.stringify({
    result,
    verifyAction: verifyAction || null,
    actionResult,
    windowBounds: window && !window.isDestroyed() ? window.getBounds() : null,
    problems,
    expectedCspBlocks,
    externalNetworkRequests,
    versions: process.versions,
    processes: app.getAppMetrics().map(({ pid, type, serviceName, memory }) => ({ pid, type, serviceName, workingSetMB: Math.round(memory.workingSetSize / 1024) })),
  }, null, 2));
  await performQuitCleanup();
  forceQuit = true;
  app.quit();
}

function performQuitCleanup() {
  if (cleanupPromise) return cleanupPromise;
  saveAllWindowStates();
  cleanupPromise = Promise.allSettled([
    windowStateStore.flush(),
    stopEngine(),
  ]).then(() => {
    trayManager?.destroy();
    cleanupComplete = true;
  });
  return cleanupPromise;
}

async function start() {
  const customIconPath = join(root, 'build', 'icon.png');
  const loadedIcon = existsSync(customIconPath) ? nativeImage.createFromPath(customIconPath) : null;
  appIcon = loadedIcon && !loadedIcon.isEmpty()
    ? loadedIcon
    : nativeImage.createFromBuffer(createTrayIconPng(32));
  currentSettings = await secretsStore.loadSettings();
  if (!checkDir && currentSettings.autoStart) {
    try {
      syncAutoStart(app, true, { disabled: false });
    } catch (error) {
      logger.log('warn', 'autostart', error?.message || '자동 시작 동기화 실패');
    }
  }

  protocol.handle('app', serve);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (/^(https?|wss?|file):/i.test(details.url) || !/^(app|data|blob|devtools):/i.test(details.url)) {
      externalNetworkRequests += 1;
      callback({ cancel: true });
      return;
    }
    callback({});
  });

  ipcMain.handle('desk-app-call', async (event, req) => {
    if (!isManagedSender(event.sender)) {
      throw new Error('허용되지 않은 창에서의 요청입니다.');
    }
    const action = req?.action;
    if (typeof action !== 'string' || !Object.hasOwn(APP_HANDLERS, action)) {
      throw new Error('허용되지 않은 앱 요청입니다.');
    }
    const params = req?.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {};
    return APP_HANDLERS[action](params, event);
  });

  ipcMain.on('restart-engine', async event => {
    if (event.sender !== window?.webContents || restarting || quitting) return;
    restarting = true;
    try {
      sendEngineState({ status: 'restarting' });
      await stopEngine();
      if (!quitting) {
        await startEngine();
        connectAllWindows();
      }
    } catch (error) {
      const cleanMsg = String(error?.message ?? '').replace(/\r?\n\s*at\s+[\s\S]*$/, '').trim();
      sendEngineState({ status: 'error', message: (/[가-힣]/.test(cleanMsg) ? cleanMsg : '') || '시세 엔진을 다시 시작하지 못했습니다.' });
    } finally {
      restarting = false;
    }
  });

  await startEngine();

  powerMonitor?.on?.('resume', () => {
    if (quitting) return;
    logger.log('info', 'power', '절전 모드에서 복귀하여 연결 상태를 점검합니다.');
    if (engineExited && !restarting) {
      restarting = true;
      sendEngineState({ status: 'restarting', message: '절전 모드에서 복귀하여 시세 엔진을 다시 연결하는 중입니다…' });
      void startEngine()
        .then(() => {
          if (!quitting) {
            connectAllWindows();
            broadcastAppEvent('system-resume', { resumedAt: Date.now(), restartedEngine: true });
          }
        })
        .catch(error => {
          const cleanMsg = String(error?.message ?? '').replace(/\r?\n\s*at\s+[\s\S]*$/, '').trim();
          sendEngineState({ status: 'error', message: (/[가-힣]/.test(cleanMsg) ? cleanMsg : '') || '절전 복귀 후 시세 엔진을 다시 시작하지 못했습니다.' });
        })
        .finally(() => {
          restarting = false;
        });
      return;
    }
    broadcastAppEvent('system-resume', { resumedAt: Date.now(), restartedEngine: false });
  });

  if (!checkDir) {
    trayManager = createTrayManager({
      Tray,
      Menu,
      nativeImage,
      iconSize: 32,
      tooltip: 'Market Desk',
      onOpen: () => showMainWindow(),
      onOpenDataDir: () => { const dir = app.getPath('userData'); void mkdir(dir, { recursive: true }).catch(() => {}).finally(() => { void shell.openPath(dir); }); },
      onQuit: () => {
        forceQuit = true;
        app.quit();
      },
      onFirstHide: () => {
        if (currentSettings.desktopNotifications === false || !Notification.isSupported()) return;
        const note = new Notification({
          title: 'Market Desk',
          body: '창을 닫아도 시스템 트레이에서 백그라운드로 계속 실행됩니다.',
          icon: appIcon,
        });
        note.on('click', () => showMainWindow());
        note.show();
      },
    });
  }

  const mainBounds = await windowStateStore.load('main', { width: 1360, height: 860 });
  if (widthSwitch !== null) {
    mainBounds.width = widthSwitch;
    mainBounds.maximized = false;
  }
  if (heightSwitch !== null) {
    mainBounds.height = heightSwitch;
    mainBounds.maximized = false;
  }

  window = new BrowserWindow({
    ...mainBounds,
    minWidth: Math.min(720, widthSwitch ?? 720),
    minHeight: Math.min(500, heightSwitch ?? 500),
    backgroundColor: '#11151c',
    autoHideMenuBar: true,
    icon: appIcon,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  if (mainBounds.maximized) window.maximize();

  hardenWebContents(window);
  bindWindowState(window, 'main', {
    onClose: event => {
      if (!forceQuit && !quitting && !checkDir && currentSettings.closeToTray) {
        event.preventDefault();
        window.hide();
        trayManager?.notifyHiddenOnce();
      }
    },
  });
  window.on('closed', () => {
    window = null;
    if (!quitting) {
      for (const win of [...detachedWindows.values()]) {
        if (!win.isDestroyed()) win.close();
      }
    }
  });
  window.webContents.on('did-finish-load', () => connectWindow(window));

  if (checkDir) void selfcheck().catch(error => { console.error(redactSecrets(error?.stack || error?.message || error)); app.exit(1); });
  await window.loadURL('app://desk/');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window) {
      if (!window.isVisible()) window.show();
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    forceQuit = true;
    if (cleanupComplete) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void performQuitCleanup().finally(() => app.quit());
  });
  // Electron fires ready only after this module settles, so never await it at the top level.
  app.whenReady().then(start).catch(error => { console.error(redactSecrets(error?.stack || error?.message || error)); app.exit(1); });
}
