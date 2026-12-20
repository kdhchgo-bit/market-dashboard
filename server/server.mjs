import { spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createMarketEngine } from '../market-service.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import {
  CONTENT_TYPES,
  STUDY_WORKER_CSP,
  SVG_CSP,
  buildDocumentCsp,
  createRouteLocator,
} from '../shared/app-routes.mjs';
import { createEngineHost } from '../shared/engine-host.mjs';
import { createWsHost } from './ws-host.mjs';

const DEFAULT_PORT = 5173;
const APP_PRODUCT_NAME = 'Market Desk';
const APP_VERSION = (() => {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : '1.0.0';
  } catch {
    return '1.0.0';
  }
})();
const MAX_PORT_ATTEMPTS = 20;
const MAX_LOG_ENTRIES = 500;
const MIN_SERVICE_TOKEN_LENGTH = 16;
const VALID_SERVICE_TOKEN_RE = /^[A-Za-z0-9._~-]+$/;
const MAX_JOURNAL_SYMBOL_LENGTH = 30;
const MAX_JOURNAL_REASONS_COUNT = 10;
const MAX_JOURNAL_REASON_LENGTH = 500;
const MAX_JOURNAL_INVALIDATION_LENGTH = 2000;
const MAX_JOURNAL_PAYLOAD_BYTES = 16 * 1024;
const LAUNCH_CODE_TTL_MS = 60_000;

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function journalValidationError(message) {
  const err = new Error(message);
  err.code = 'INVALID_ARGUMENT';
  err.status = 400;
  return err;
}

/**
 * Whitelist and enforce size/length bounds on a journal.append entry at the server boundary.
 * @param {unknown} rawEntry
 * @returns {Record<string, unknown>}
 */
export function sanitizeJournalEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    throw journalValidationError('저널 항목은 객체여야 합니다.');
  }

  let serialized;
  try {
    serialized = JSON.stringify(rawEntry);
  } catch {
    throw journalValidationError('저널 항목을 JSON으로 직렬화할 수 없습니다.');
  }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_JOURNAL_PAYLOAD_BYTES) {
    throw journalValidationError(`저널 항목 크기는 ${MAX_JOURNAL_PAYLOAD_BYTES}바이트 이하여야 합니다.`);
  }

  if (typeof rawEntry.symbol !== 'string') {
    throw journalValidationError('symbol은 비어 있지 않은 문자열이어야 합니다.');
  }
  const symbol = rawEntry.symbol.trim();
  if (!symbol || symbol.length > MAX_JOURNAL_SYMBOL_LENGTH) {
    throw journalValidationError(`symbol은 1~${MAX_JOURNAL_SYMBOL_LENGTH}자여야 합니다.`);
  }

  if (!Array.isArray(rawEntry.reasons) || rawEntry.reasons.length === 0 || rawEntry.reasons.length > MAX_JOURNAL_REASONS_COUNT) {
    throw journalValidationError(`reasons는 1~${MAX_JOURNAL_REASONS_COUNT}개의 문자열 배열이어야 합니다.`);
  }
  const reasons = [];
  for (const reason of rawEntry.reasons) {
    if (typeof reason !== 'string') {
      throw journalValidationError('reasons의 각 항목은 문자열이어야 합니다.');
    }
    const trimmed = reason.trim();
    if (!trimmed || trimmed.length > MAX_JOURNAL_REASON_LENGTH) {
      throw journalValidationError(`reasons의 각 항목은 1~${MAX_JOURNAL_REASON_LENGTH}자여야 합니다.`);
    }
    reasons.push(trimmed);
  }

  if (typeof rawEntry.invalidation !== 'string' || rawEntry.invalidation.length > MAX_JOURNAL_INVALIDATION_LENGTH) {
    throw journalValidationError(`invalidation은 ${MAX_JOURNAL_INVALIDATION_LENGTH}자 이하의 문자열이어야 합니다.`);
  }

  const dq = rawEntry.data_quality;
  const dataQuality = dq && typeof dq === 'object' && !Array.isArray(dq)
    ? { mode: dq.mode }
    : dq;

  const sanitized = {
    symbol,
    view: rawEntry.view,
    side: rawEntry.side,
    reasons,
    invalidation: rawEntry.invalidation,
    confidence: rawEntry.confidence,
    data_quality: dataQuality,
  };
  if (rawEntry.t !== undefined && rawEntry.t !== null) {
    sanitized.t = rawEntry.t;
  }

  if (Buffer.byteLength(JSON.stringify(sanitized), 'utf8') > MAX_JOURNAL_PAYLOAD_BYTES) {
    throw journalValidationError(`저널 항목 크기는 ${MAX_JOURNAL_PAYLOAD_BYTES}바이트 이하여야 합니다.`);
  }

  return sanitized;
}

function resolveServiceToken(rawToken) {
  if (rawToken === undefined || rawToken === null || rawToken === '') {
    return randomBytes(24).toString('hex');
  }
  if (
    typeof rawToken !== 'string'
    || rawToken.length < MIN_SERVICE_TOKEN_LENGTH
    || !VALID_SERVICE_TOKEN_RE.test(rawToken)
  ) {
    throw new Error(`Service token must be at least ${MIN_SERVICE_TOKEN_LENGTH} URL-safe characters.`);
  }
  return rawToken;
}

function clampPositiveInt(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && Math.trunc(num) > 0 ? Math.trunc(num) : fallback;
}

const DEFAULT_WEB_SETTINGS = Object.freeze({
  closeToTray: false,
  desktopNotifications: false,
  autoStart: false,
  alpacaFeed: 'iex',
});

const SECRET_KEYS = [
  'kiwoomAppKey',
  'kiwoomSecretKey',
  'alpacaKeyId',
  'alpacaSecretKey',
  'databentoApiKey',
  'APCA-API-SECRET-KEY',
  'APCA-API-KEY-ID',
  'KIWOOM_APP_KEY',
  'KIWOOM_SECRET_KEY',
  'ALPACA_KEY_ID',
  'ALPACA_SECRET_KEY',
  'DATABENTO_API_KEY',
  'appkey',
  'secretkey',
  'appSecret',
  'apiKey',
  'apiSecret',
  'accessToken',
  'refreshToken',
  'client_secret',
  'clientSecret',
  'secret_key',
  'api_key',
  'api-key',
  'x-api-key',
  'X-MBX-APIKEY',
  'app_key',
  'access_token',
  'refresh_token',
  'secret',
  'token',
  'password',
].join('|');

const QUOTED_SECRET_RE = new RegExp(`(["']?)\\b(${SECRET_KEYS})\\1(\\s*[:=]\\s*)(["'])([^"']+)\\4`, 'gi');
const UNQUOTED_SECRET_RE = new RegExp(`(["']?)\\b(${SECRET_KEYS})\\1(\\s*[:=]\\s*)([^\\s"',;&}\\]]+)`, 'gi');
const BEARER_RE = /\b(Bearer\s+)([^\s"',;&}\]]+)/gi;
const BASIC_AUTH_RE = /(["']?\bAuthorization["']?\s*[:=]\s*["']?Basic\s+)([^\s"',;&}\]]+)/gi;
const URL_CREDS_RE = /(https?:\/\/[^/\s:@"'#<>]+:)([^@\s/"'#<>]+)(@)/gi;
const QUERY_TOKEN_RE = /([?&](?:t|code)=)([^&\s"'#<>]+)/gi;

/**
 * Mask known API key, secret, query token (`?t=` / `&t=`), and Bearer token values in log text.
 * @param {unknown} text
 * @returns {string}
 */
export function redactSecrets(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(QUOTED_SECRET_RE, '$1$2$1$3$4[REDACTED]$4')
    .replace(UNQUOTED_SECRET_RE, '$1$2$1$3[REDACTED]')
    .replace(BASIC_AUTH_RE, '$1[REDACTED]')
    .replace(BEARER_RE, '$1[REDACTED]')
    .replace(URL_CREDS_RE, '$1[REDACTED]$3')
    .replace(QUERY_TOKEN_RE, '$1[REDACTED]');
}

/**
 * Parse a `.env` file into MarketDesk engine secrets without logging values.
 * @param {string} envPath
 * @returns {Promise<Record<string, string>>}
 */
export async function loadEnvSecrets(envPath) {
  let raw;
  try {
    raw = await readFile(envPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }

  const parsed = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }

  const secrets = {};
  if (parsed.KIWOOM_APP_KEY) secrets.kiwoomAppKey = parsed.KIWOOM_APP_KEY;
  if (parsed.KIWOOM_SECRET_KEY) secrets.kiwoomSecretKey = parsed.KIWOOM_SECRET_KEY;
  if (parsed.ALPACA_KEY_ID) secrets.alpacaKeyId = parsed.ALPACA_KEY_ID;
  if (parsed.ALPACA_SECRET_KEY) secrets.alpacaSecretKey = parsed.ALPACA_SECRET_KEY;
  if (parsed.ALPACA_FEED) secrets.alpacaFeed = parsed.ALPACA_FEED === 'sip' ? 'sip' : 'iex';
  if (parsed.DATABENTO_API_KEY) secrets.databentoApiKey = parsed.DATABENTO_API_KEY;
  return secrets;
}

function normalizeWebSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    closeToTray: typeof src.closeToTray === 'boolean' ? src.closeToTray : DEFAULT_WEB_SETTINGS.closeToTray,
    desktopNotifications:
      typeof src.desktopNotifications === 'boolean'
        ? src.desktopNotifications
        : DEFAULT_WEB_SETTINGS.desktopNotifications,
    autoStart: typeof src.autoStart === 'boolean' ? src.autoStart : DEFAULT_WEB_SETTINGS.autoStart,
    alpacaFeed: src.alpacaFeed === 'sip' ? 'sip' : DEFAULT_WEB_SETTINGS.alpacaFeed,
  };
}

async function writeAtomic(targetPath, data, options = {}) {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.tmp-${basename(targetPath)}-${process.pid}-${randomUUID()}`);
  try {
    const writeOptions = options.mode !== undefined
      ? { encoding: 'utf8', mode: options.mode }
      : 'utf8';
    await writeFile(tmpPath, data, writeOptions);
    await rename(tmpPath, targetPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }
}

function isAllowedHostHeader(hostHeader, port) {
  if (typeof hostHeader !== 'string') return false;
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

function isAllowedHttpOriginHeader(originHeader, port) {
  if (originHeader === undefined) return true;
  if (typeof originHeader !== 'string') return false;
  const normalized = originHeader.trim().toLowerCase();
  return normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`;
}

function listenWithRetry(server, startPort) {
  return new Promise((resolveListen, rejectListen) => {
    let attempt = 0;

    function tryBind() {
      const candidatePort = startPort === 0 ? 0 : startPort + attempt;
      const onError = (error) => {
        server.off('listening', onListening);
        if (error?.code === 'EADDRINUSE' && startPort !== 0 && attempt < MAX_PORT_ATTEMPTS && candidatePort < 65535) {
          attempt += 1;
          tryBind();
          return;
        }
        rejectListen(error);
      };
      const onListening = () => {
        server.off('error', onError);
        const addr = server.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : candidatePort;
        resolveListen(actualPort);
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(candidatePort, '127.0.0.1');
    }

    tryBind();
  });
}

function stripTokenQueryParam(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.delete('t');
    return parsed.toString();
  } catch {
    return String(rawUrl || '').replace(QUERY_TOKEN_RE, '$1[REDACTED]');
  }
}

function openBrowserUrl(url) {
  const safeUrl = stripTokenQueryParam(url);
  let command;
  let args;
  // --browser=<실행 파일> 을 주면 시스템 기본 브라우저 대신 그 브라우저로 연다.
  const chosen = process.argv.find(arg => arg.startsWith('--browser='))?.slice('--browser='.length);
  if (chosen && existsSync(chosen)) {
    command = chosen;
    args = [safeUrl];
  } else if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', safeUrl];
  } else if (process.platform === 'darwin') {
    command = 'open';
    args = [safeUrl];
  } else {
    command = 'xdg-open';
    args = [safeUrl];
  }

  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: command === 'cmd',
    });
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore browser launch errors in headless environments.
  }
}

/**
 * Start the local-only MarketDesk HTTP + WebSocket desk service.
 * @param {object} [options]
 * @returns {Promise<{ port: number, token: string, url: string, dataDirectory: string, close: () => Promise<void> }>}
 */
export async function startDeskService(options = {}) {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const root = options.root ? resolve(options.root) : resolve(here, '..');
  const dataDirectory = options.dataDirectory
    ? resolve(options.dataDirectory)
    : join(root, 'data', 'service-data');
  const settingsPath = join(dataDirectory, 'web-settings.json');
  const serviceTokenPath = join(dataDirectory, 'service-token.json');
  const envPath = options.envFile ? resolve(options.envFile) : join(root, '.env');
  const bundledRanksFile = options.bundledRanksFile
    ? resolve(options.bundledRanksFile)
    : join(root, 'data', 'market-cap.json');

  const rawPort = options.port !== undefined ? Number(options.port) : Number(process.env.PORT || DEFAULT_PORT);
  const startPort = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : DEFAULT_PORT;
  const token = resolveServiceToken(options.token);

  await mkdir(dataDirectory, { recursive: true });

  const envSecrets = await loadEnvSecrets(envPath);
  let settingsWriteQueue = Promise.resolve();

  async function readWebSettings() {
    try {
      const text = await readFile(settingsPath, 'utf8');
      return normalizeWebSettings(JSON.parse(text));
    } catch {
      return { ...DEFAULT_WEB_SETTINGS, alpacaFeed: envSecrets.alpacaFeed || DEFAULT_WEB_SETTINGS.alpacaFeed };
    }
  }

  let currentSettings = await readWebSettings();
  const currentSecrets = {
    ...envSecrets,
    alpacaFeed: currentSettings.alpacaFeed || envSecrets.alpacaFeed || 'iex',
  };

  function saveWebSettings(patch) {
    const task = settingsWriteQueue.then(async () => {
      const current = await readWebSettings();
      const updates = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
      const next = normalizeWebSettings({ ...current, ...updates });
      await writeAtomic(settingsPath, JSON.stringify(next, null, 2) + '\n');
      currentSettings = next;
      return next;
    });
    settingsWriteQueue = task.catch(() => {});
    return task;
  }

  const logBuffer = [];
  let wsHost = null;

  function pushLog(entry) {
    const normalized = {
      at: Number.isFinite(Number(entry?.at)) ? Number(entry.at) : Date.now(),
      level: String(entry?.level || 'info'),
      scope: String(entry?.scope || 'service'),
      message: redactSecrets(entry?.message),
    };
    if (logBuffer.length >= MAX_LOG_ENTRIES) {
      logBuffer.shift();
    }
    logBuffer.push(normalized);
    wsHost?.broadcastAppEvent?.('desk-log', normalized);
  }

  const serviceMode = resolveServiceMode(options);
  const engine = createMarketEngine({
    dataDirectory,
    bundledRanksFile,
    secrets: () => currentSecrets,
    onLog: pushLog,
    enableWatchlistDepthRecorder: serviceMode.enableWatchlistDepthRecorder,
    enableWatchlistPrefill: serviceMode.enableWatchlistPrefill,
    ...(serviceMode.backfillMaxBars !== undefined ? { backfillMaxBars: serviceMode.backfillMaxBars } : {}),
    ...(serviceMode.restWeightLimitPerMin !== undefined ? { restWeightLimitPerMin: serviceMode.restWeightLimitPerMin } : {}),
    ...(options.WebSocket ? { WebSocket: options.WebSocket } : {}),
    ...(options.connect ? { connect: options.connect } : {}),
  });

  const host = createEngineHost({ engine });
  const summaryJournal = createSummaryJournal({
    dataDirectory,
    engine,
    watchlist: () => engine.tickRecorder?.getWatchlist?.() ?? [],
    onDiskFull: (err, ctx) => engine.storageManager?.handleDiskFull?.(err, ctx),
  });
  engine.storageManager?.attachSummaryJournal?.(summaryJournal);
  summaryJournal.start();
  const locate = createRouteLocator({ root });
  const CSP_CACHE_MAX = 64;
  const cspCache = new Map();
  let actualPort = 0;

  async function handleAppCall(action, params = {}) {
    switch (action) {
      case 'settings.get': {
        const loaded = await readWebSettings();
        currentSettings = loaded;
        return {
          ...loaded,
          userDataDir: dataDirectory,
          appInfo: {
            productName: APP_PRODUCT_NAME,
            version: APP_VERSION,
            signed: false,
            runtime: 'web',
            nodeVersion: process.versions.node || '',
            licensePath: '/THIRD_PARTY_LICENSES.txt',
          },
        };
      }
      case 'app.licenses':
        return { text: await readFile(join(root, 'THIRD_PARTY_LICENSES.txt'), 'utf8') };
      case 'settings.save': {
        const next = await saveWebSettings(params);
        if (currentSecrets.alpacaFeed !== next.alpacaFeed) {
          currentSecrets.alpacaFeed = next.alpacaFeed;
          engine.updateSecrets({ ...currentSecrets });
        }
        return { ...next, userDataDir: dataDirectory };
      }
      case 'secrets.status':
        return {
          kiwoom: Boolean(currentSecrets.kiwoomAppKey && currentSecrets.kiwoomSecretKey),
          alpaca: Boolean(currentSecrets.alpacaKeyId && currentSecrets.alpacaSecretKey),
          databento: Boolean(currentSecrets.databentoApiKey),
          alpacaFeed: currentSecrets.alpacaFeed === 'sip' ? 'sip' : 'iex',
          encryptionAvailable: false,
          mode: 'web',
        };
      case 'secrets.save':
        throw new Error('웹 모드에서는 API 키 저장을 지원하지 않습니다. 프로젝트 루트의 .env 파일을 편집하세요.');
      case 'logs.recent': {
        const rawLimit = Number(params?.limit);
        const limit = Number.isFinite(rawLimit)
          ? Math.min(MAX_LOG_ENTRIES, Math.max(0, Math.floor(rawLimit)))
          : MAX_LOG_ENTRIES;
        return limit === 0 ? [] : logBuffer.slice(-limit);
      }
      case 'summary.list':
        return summaryJournal.listSummaries(params);
      case 'journal.append':
        return summaryJournal.appendJournal(sanitizeJournalEntry(params?.entry ?? params));
      case 'journal.read':
        return summaryJournal.readJournal(params);
      case 'app.openDataDir':
        throw new Error('웹 모드에서는 폴더 열기를 지원하지 않습니다.');
      default:
        throw new Error('지원하지 않는 앱 요청입니다.');
    }
  }

  /**
   * Static Asset Token Policy:
   * HTTP GET routes are intentionally unauthenticated on loopback (127.0.0.1) so that
   * static HTML/JS/CSS module and worker assets load normally in the browser without
   * embedding `?t=<token>` into asset URLs or `Referrer` headers.
   * Access is restricted by `127.0.0.1` binding, strict `Host` header allowlist,
   * `createRouteLocator` path allowlist, `Cache-Control: no-store`,
   * `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and
   * `frame-ancestors 'none'` on HTML documents. All market data, settings/secrets,
   * and RPC/subscription channels are authenticated exclusively over WebSocket.
   */
  const launchCodeTtlMs = clampPositiveInt(options.launchCodeTtlMs, LAUNCH_CODE_TTL_MS) ?? LAUNCH_CODE_TTL_MS;
  let pendingLaunch = null;

  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string'
        ? req.headers['sec-fetch-site'].trim().toLowerCase()
        : '';
      if (
        secFetchSite === 'cross-site'
        || !isAllowedHostHeader(req.headers.host, actualPort)
        || !isAllowedHttpOriginHeader(req.headers.origin, actualPort)
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let parsedUrl;
      let pathname;
      try {
        parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${actualPort}`);
        pathname = parsedUrl.pathname;
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      if (pathname === '/launch') {
        const codeValues = parsedUrl.searchParams.getAll('code');
        const suppliedCode = codeValues.length === 1 ? codeValues[0] : '';
        const valid = Boolean(
          pendingLaunch
          && !pendingLaunch.used
          && Date.now() <= pendingLaunch.expiresAt
          && suppliedCode
          && timingSafeEqualString(suppliedCode, pendingLaunch.code),
        );
        if (!valid) {
          res.writeHead(401, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end('Unauthorized');
          return;
        }
        pendingLaunch.used = true;
        res.writeHead(302, {
          Location: `/?t=${encodeURIComponent(token)}`,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Frame-Options': 'DENY',
        });
        res.end();
        return;
      }

      const filePath = locate(pathname);
      if (!filePath) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      let body;
      try {
        body = await readFile(filePath);
      } catch (error) {
        if (error?.code === 'ENOENT') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }
        throw error;
      }

      const fileExt = extname(filePath);
      const contentType = CONTENT_TYPES[fileExt] || 'application/octet-stream';
      const headers = {
        'Content-Type': contentType.includes('charset=') ? contentType : `${contentType}; charset=utf-8`,
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'Cache-Control': 'no-store',
      };

      if (pathname === '/' || pathname === '/detached' || pathname === '/detached.html' || extname(filePath) === '.html') {
        let csp = cspCache.get(pathname);
        if (!csp) {
          csp = buildDocumentCsp(body, {
            connectSrc: `ws://127.0.0.1:${actualPort} ws://localhost:${actualPort}`,
          });
          if (!/\bframe-ancestors\b/i.test(csp)) {
            csp = `${csp}; frame-ancestors 'none'`;
          }
          if (cspCache.size >= CSP_CACHE_MAX) {
            const oldestKey = cspCache.keys().next().value;
            if (oldestKey !== undefined) cspCache.delete(oldestKey);
          }
          cspCache.set(pathname, csp);
        }
        headers['Content-Security-Policy'] = csp;
        headers['Referrer-Policy'] = 'no-referrer';
        headers['X-Frame-Options'] = 'DENY';
      } else if (pathname === '/src/study-worker.js') {
        headers['Content-Security-Policy'] = STUDY_WORKER_CSP;
      } else if (fileExt === '.svg') {
        headers['Content-Security-Policy'] = SVG_CSP;
        headers['Referrer-Policy'] = 'no-referrer';
        headers['X-Frame-Options'] = 'DENY';
      }

      res.writeHead(200, headers);
      res.end(body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    }
  });

  try {
    actualPort = await listenWithRetry(server, startPort);
  } catch (error) {
    summaryJournal.stop();
    await host.shutdown().catch(() => {});
    throw error;
  }

  wsHost = createWsHost({
    host,
    token,
    allowedPorts: [actualPort],
    allowMissingOriginForTokenClients: options.allowMissingOriginForTokenClients === true,
    ...(Number.isInteger(options.maxPayloadBytes) ? { maxPayloadBytes: options.maxPayloadBytes } : {}),
    ...(Number.isFinite(options.maxBufferedBytes) ? { maxBufferedBytes: options.maxBufferedBytes } : {}),
    onAppCall: async (action, params) => {
      try {
        return await handleAppCall(action, params);
      } catch (error) {
        const safeError = new Error(redactSecrets(error?.message || '요청 처리 중 오류가 발생했습니다.'));
        if (typeof error?.code === 'string') safeError.code = error.code;
        if (error?.retryable) safeError.retryable = true;
        throw safeError;
      }
    },
  });
  server.on('upgrade', wsHost.handleUpgrade);

  const baseUrl = `http://127.0.0.1:${actualPort}/`;
  const url = `http://127.0.0.1:${actualPort}/?t=${encodeURIComponent(token)}`;
  const wsUrl = `ws://127.0.0.1:${actualPort}`;
  await writeAtomic(
    serviceTokenPath,
    JSON.stringify({ url, wsUrl, port: actualPort, token, pid: process.pid }, null, 2) + '\n',
    { mode: 0o600 },
  );
  let closePromise = null;

  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      await rm(serviceTokenPath, { force: true }).catch(() => {});
      summaryJournal.stop();
      if (wsHost?.handleUpgrade) {
        server.off('upgrade', wsHost.handleUpgrade);
      }
      try {
        await wsHost?.close?.();
      } catch {}
      server.closeAllConnections?.();
      await new Promise((resolveClose) => {
        server.close(() => resolveClose());
      });
      await host.shutdown();
    })();
    return closePromise;
  }

  const onSignal = () => {
    void close().finally(() => {
      process.exit(0);
    });
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  if (options.open) {
    pendingLaunch = {
      code: randomBytes(24).toString('hex'),
      expiresAt: Date.now() + launchCodeTtlMs,
      used: false,
    };
  }
  const launchUrl = pendingLaunch
    ? `http://127.0.0.1:${actualPort}/launch?code=${encodeURIComponent(pendingLaunch.code)}`
    : null;

  if (!options.silent) {
    console.log(baseUrl);
  }
  if (options.open && launchUrl) {
    const openFn = typeof options.openBrowser === 'function' ? options.openBrowser : openBrowserUrl;
    openFn(launchUrl);
  }

  return {
    port: actualPort,
    token,
    url,
    dataDirectory,
    close,
  };
}

/**
 * Resolve MarketDesk engine startup mode from CLI/service options.
 * @param {object} [options]
 * @returns {{
 *   enableWatchlistDepthRecorder: boolean,
 *   enableWatchlistPrefill: boolean,
 *   backfillMaxBars: number | undefined,
 *   restWeightLimitPerMin: number | undefined,
 * }}
 */
export function resolveServiceMode(options = {}) {
  const light = options?.light === true;
  const noPrefill = options?.noPrefill === true;
  const noDepthRecord = options?.noDepthRecord === true;

  let enableWatchlistDepthRecorder = !light && !noDepthRecord;
  if (typeof options?.enableWatchlistDepthRecorder === 'boolean') {
    enableWatchlistDepthRecorder = options.enableWatchlistDepthRecorder;
  }

  let enableWatchlistPrefill = !light && !noPrefill;
  if (typeof options?.enableWatchlistPrefill === 'boolean') {
    enableWatchlistPrefill = options.enableWatchlistPrefill;
  }

  const backfillMaxBars = clampPositiveInt(options?.backfillMaxBars, light ? 40 : undefined);
  const restWeightLimitPerMin = clampPositiveInt(
    options?.restWeightLimitPerMin,
    (light || noPrefill) ? 250 : undefined,
  );

  return {
    enableWatchlistDepthRecorder,
    enableWatchlistPrefill,
    backfillMaxBars,
    restWeightLimitPerMin,
  };
}

/**
 * Parse CLI arguments for the MarketDesk desk service.
 * @param {string[]} [argv]
 */
export function parseCliArgs(argv = []) {
  let open = true;
  let port;
  let dataDirectory;
  let light = false;
  let noPrefill = false;
  let noDepthRecord = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-open') {
      open = false;
    } else if (arg === '--open') {
      open = true;
    } else if (arg === '--light') {
      light = true;
    } else if (arg === '--no-prefill') {
      noPrefill = true;
    } else if (arg === '--no-depth-record') {
      noDepthRecord = true;
    } else if (arg === '--port' && i + 1 < argv.length) {
      port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice(7));
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      dataDirectory = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      dataDirectory = arg.slice(11);
    }
  }

  return { open, port, dataDirectory, light, noPrefill, noDepthRecord };
}

const isDirectExecution = Boolean(
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href,
);

if (isDirectExecution) {
  const cli = parseCliArgs(process.argv.slice(2));
  startDeskService(cli).then((service) => {
    if (!cli.open) {
      console.error(
        `[MarketDesk] 첫 접속 안내: 인증 토큰이 포함된 접속 주소는 ${join(service.dataDirectory, 'service-token.json')} 파일의 "url" 항목에서 확인하세요.`,
      );
    }
  }).catch((error) => {
    console.error(redactSecrets(error?.message || error));
    process.exit(1);
  });
}
