import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { candleStart, intervals, markets, sourceInterval, timeframe, tradingDay } from './src/markets.js';
import { readNasdaqBook } from './feeds/nasdaq-book.mjs';
import { catalog, clearCatalogShutdownSignal, json, searchAll, searchSymbols, setCatalogShutdownSignal } from './feeds/catalog.mjs';
import { cryptoBars, publicBook, resample, stockBars } from './feeds/public-prices.mjs';
import { parseUpbit, publicTrades } from './feeds/public-trades.mjs';
import { createMonitor } from './feeds/alerts.mjs';
import { createScreener } from './feeds/screener.mjs';
import { createOrderHistory } from './feeds/order-history.mjs';
import { createFootprintProcessor, createHeatmapProcessor, footprintStep, priceStep } from './feeds/orderflow.mjs';
import { createTickRecorder } from './feeds/tick-recorder.mjs';
import { createRateLimiter, createTradeBackfill } from './feeds/trade-backfill.mjs';
import { createFootprintKlineSource } from './feeds/footprint-klines.mjs';
import { createWatchlistDepthRecorder } from './feeds/depth-recorder.mjs';
import { createHeatmapWatchlist } from './feeds/heatmap-watchlist.mjs';
import { buildWideDepthColumn, columnRecordToWideColumn, createTradeBubbleAggregator, DEFAULT_MIN_HALF_RANGE_PCT, resolveHeatmapBucket } from './feeds/heatmap-aggregator.mjs';
import { createLocalOrderbook } from './feeds/orderbook-local.mjs';
import { createStorageManager } from './feeds/storage-manager.mjs';

const kiwoom = 'https://api.kiwoom.com';
const seoulDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' });
const koreaDay = date => seoulDate.format(date).replaceAll('-', '');

const defaultErrorStatus = {
  INVALID_ARGUMENT: 400,
  CONFLICT: 409,
  UNAVAILABLE: 503,
  UPSTREAM_ERROR: 502,
  ABORTED: 499,
  INTERNAL: 500,
};

function koreaTime(date, clock) {
  return Date.parse(date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8)
    + 'T' + clock.slice(0, 2) + ':' + clock.slice(2, 4) + ':' + clock.slice(4, 6) + '+09:00') / 1000;
}

function engineError(code, message, { retryable = false, status, retryAfterMs } = {}) {
  const normalizedCode = Object.hasOwn(defaultErrorStatus, code) ? code : 'INTERNAL';
  const error = new Error(message);
  error.code = normalizedCode;
  error.retryable = Boolean(retryable);
  error.status = status ?? defaultErrorStatus[normalizedCode];
  if (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    error.retryAfterMs = retryAfterMs;
  }
  return error;
}

function dataQuality({ mode, sideInferred, stale, sourceTime, note, sampleOnly }) {
  const quality = { mode };
  if (sideInferred !== undefined) quality.sideInferred = Boolean(sideInferred);
  if (stale !== undefined) quality.stale = Boolean(stale);
  if (sampleOnly !== undefined) quality.sampleOnly = Boolean(sampleOnly);
  if (Number.isFinite(sourceTime)) quality.sourceTime = sourceTime;
  if (note) quality.note = String(note);
  return quality;
}

function normalizeBookLevels(rows) {
  return (rows ?? [])
    .map(([price, qty]) => [Number(price), Number(qty)])
    .filter(([price, qty]) => Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0);
}

async function runWithSignal(work, signal) {
  if (!signal) return work();
  if (signal.aborted) throw engineError('ABORTED', '요청이 취소되었습니다.');
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(engineError('ABORTED', '요청이 취소되었습니다.'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const task = Promise.resolve().then(work);
  // Prevent unhandled rejections if the caller aborts before the underlying work settles.
  task.catch(() => {});
  try {
    return await Promise.race([task, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

export function buildPartialTimes(fromMs, toMs, partialRanges = []) {
  const partialTimes = new Set();
  if (!partialRanges.length) return partialTimes;
  const sorted = partialRanges
    .filter(r => r && Number.isFinite(r.from) && Number.isFinite(r.to))
    .map(r => (r.from <= r.to ? { from: r.from, to: r.to } : { from: r.to, to: r.from }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (!sorted.length) return partialTimes;
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.from - prev.to <= 1) {
      if (curr.to > prev.to) prev.to = curr.to;
    } else {
      merged.push(curr);
    }
  }
  const fromSec = fromMs / 1000;
  const toSec = toMs / 1000;
  if (merged[0].from - fromSec > 1) {
    partialTimes.add(merged[0].from);
  }
  for (let i = 0; i < merged.length - 1; i++) {
    partialTimes.add(merged[i].to);
    partialTimes.add(merged[i + 1].from);
  }
  const last = merged[merged.length - 1];
  if (toSec - last.to > 1) {
    partialTimes.add(last.to);
  }
  return partialTimes;
}

const DEFAULT_HEATMAP_MAX_SYMBOLS = 5;
const DEFAULT_HEATMAP_KEEP_DAYS = 7;
const MAX_HEATMAP_COLUMNS = 5000;

function loadHeatmapConfig(dataDirectory) {
  const defaults = {
    maxSymbols: DEFAULT_HEATMAP_MAX_SYMBOLS,
    keepDays: DEFAULT_HEATMAP_KEEP_DAYS,
  };
  const configPath = join(dataDirectory, 'heatmap-config.json');
  if (!existsSync(configPath)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaults;
    }
    const maxSymbols = Number.isFinite(parsed.maxSymbols) && parsed.maxSymbols >= 1
      ? Math.floor(parsed.maxSymbols)
      : DEFAULT_HEATMAP_MAX_SYMBOLS;
    const keepDays = Number.isFinite(parsed.keepDays) && parsed.keepDays >= 0
      ? parsed.keepDays
      : DEFAULT_HEATMAP_KEEP_DAYS;
    return { maxSymbols, keepDays };
  } catch {
    return defaults;
  }
}

export function createMarketEngine({
  dataDirectory,
  alertFile,
  historyFile,
  ranksFile,
  bundledRanksFile,
  secrets,
  onAlertNotify,
  onLog,
  alertPollMs = 15000,
  historyPollMs = 15000,
  tickConfigFile,
  tickKeepDays,
  tickMaxBytes,
  heatmapMaxSymbols,
  enableWatchlistDepthRecorder = false,
  enableWatchlistPrefill = enableWatchlistDepthRecorder,
  enableLocalOrderbook = enableWatchlistDepthRecorder,
  depthRecorderStartDelayMs = 0,
  prefillDelayMs = 1500,
  prefillResumeDelayMs = 10_000,
  prefillWindowMs = 60 * 300 * 1000,
  prefillWeightRatio = 0.2,
  backfillMaxBars = null,
  restWeightLimitPerMin = 1200,
  WebSocket: WebSocketImpl = globalThis.WebSocket,
  connect: connectImpl = connect,
} = {}) {
  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) {
    throw new Error('dataDirectory가 필요합니다.');
  }
  alertFile ??= join(dataDirectory, 'alerts.local.json');
  historyFile ??= join(dataDirectory, 'order-history.local.sqlite');
  bundledRanksFile ??= fileURLToPath(new URL('./data/market-cap.json', import.meta.url));
  mkdirSync(dirname(alertFile), { recursive: true });

  const heatmapConfig = loadHeatmapConfig(dataDirectory);
  const resolvedHeatmapMaxSymbols = Number.isFinite(heatmapMaxSymbols) && heatmapMaxSymbols >= 1
    ? Math.floor(heatmapMaxSymbols)
    : heatmapConfig.maxSymbols;
  const resolvedTickKeepDays = Number.isFinite(tickKeepDays) && tickKeepDays >= 0
    ? tickKeepDays
    : heatmapConfig.keepDays;

  let storageManager = null;
  const onDiskFull = (err, ctx) => storageManager?.handleDiskFull?.(err, ctx);
  const tickRecorder = createTickRecorder({
    dataDirectory,
    configFile: tickConfigFile,
    keepDays: resolvedTickKeepDays,
    maxBytes: tickMaxBytes,
    storageLayout: 'hourly',
    onDiskFull,
  });
  const resolvedRestWeightLimit = Number.isFinite(restWeightLimitPerMin) && restWeightLimitPerMin > 0
    ? restWeightLimitPerMin
    : 1200;
  const backfillWeightLimit = Math.min(900, resolvedRestWeightLimit);
  const rateLimiter = createRateLimiter({ maxWeightPerMinute: backfillWeightLimit });
  const tradeBackfill = createTradeBackfill({ dataDirectory, tickRecorder, rateLimiter, onDiskFull });
  const footprintKlines = createFootprintKlineSource({ rateLimiter });
  const backfillControllers = new Map();
  const backfillJobs = new Map();
  const hubLoadedRanges = new WeakMap();
  const recentBackfillCache = new Map();
  const CHECKPOINT_MAX_AGE_MS = 24 * 60 * 60_000;
  const backfillCheckpointsPath = join(dataDirectory, 'backfill-cache', 'checkpoints.json');

  function readBackfillCheckpoints() {
    try {
      if (!existsSync(backfillCheckpointsPath)) return {};
      const parsed = JSON.parse(readFileSync(backfillCheckpointsPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const now = Date.now();
      const out = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (!v || typeof v !== 'object') continue;
        if (!Number.isFinite(v.fromMs) || !Number.isFinite(v.toMs) || v.fromMs > v.toMs) continue;
        if (Number.isFinite(v.updatedAt) && now - v.updatedAt > CHECKPOINT_MAX_AGE_MS) continue;
        out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }

  function writeBackfillCheckpoints(mapObj) {
    const dir = dirname(backfillCheckpointsPath);
    const payload = JSON.stringify(mapObj);
    const writeOnce = () => {
      const tmpPath = `${backfillCheckpointsPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(tmpPath, payload);
        renameSync(tmpPath, backfillCheckpointsPath);
      } catch (err) {
        try { if (existsSync(tmpPath)) unlinkSync(tmpPath); } catch {}
        throw err;
      }
    };
    try {
      writeOnce();
    } catch (err) {
      const code = String(err?.code ?? '').toUpperCase();
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        try { onDiskFull(err, 'backfill-checkpoints'); } catch {}
        try { writeOnce(); } catch {}
      }
    }
  }

  function saveBackfillCheckpoint(bfKey, entry) {
    const all = readBackfillCheckpoints();
    all[bfKey] = {
      market: entry.market,
      symbol: entry.symbol,
      interval: entry.interval ?? '1m',
      fromMs: entry.fromMs,
      toMs: entry.toMs,
      ...(Number.isFinite(entry.visibleFromMs) ? { visibleFromMs: entry.visibleFromMs } : {}),
      ...(Number.isFinite(entry.visibleToMs) ? { visibleToMs: entry.visibleToMs } : {}),
      updatedAt: Date.now(),
    };
    writeBackfillCheckpoints(all);
  }

  function removeBackfillCheckpoint(bfKey) {
    const all = readBackfillCheckpoints();
    if (!Object.hasOwn(all, bfKey)) return;
    delete all[bfKey];
    writeBackfillCheckpoints(all);
  }

  function mergeMsRanges(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return [];
    const sorted = ranges
      .filter(r => r && Number.isFinite(r.from) && Number.isFinite(r.to) && r.from <= r.to)
      .map(r => ({ from: r.from, to: r.to }))
      .sort((a, b) => a.from - b.from || a.to - b.to);
    if (!sorted.length) return [];
    const out = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const cur = sorted[i];
      const last = out[out.length - 1];
      if (cur.from <= last.to + 1000) {
        if (cur.to > last.to) last.to = cur.to;
      } else {
        out.push(cur);
      }
    }
    return out;
  }

  function intersectMsRanges(a, b) {
    if (!a.length || !b.length) return [];
    const out = [];
    let i = 0;
    let j = 0;
    while (i < a.length && j < b.length) {
      const f = Math.max(a[i].from, b[j].from);
      const t = Math.min(a[i].to, b[j].to);
      if (f <= t) out.push({ from: f, to: t });
      if (a[i].to < b[j].to) i += 1;
      else j += 1;
    }
    return out;
  }

  function recordHubLoadedRanges(hubs, partialRanges) {
    if (!Array.isArray(hubs) || !hubs.length || !Array.isArray(partialRanges) || !partialRanges.length) return;
    const msList = [];
    for (const r of partialRanges) {
      if (!r || !Number.isFinite(r.from) || !Number.isFinite(r.to) || r.from > r.to) continue;
      msList.push({ from: Math.floor(r.from * 1000), to: Math.ceil(r.to * 1000) });
    }
    if (!msList.length) return;
    for (const hub of hubs) {
      const prev = hubLoadedRanges.get(hub) ?? [];
      hubLoadedRanges.set(hub, mergeMsRanges(prev.concat(msList)));
    }
  }

  function getCommonHubLoadedRanges(market, symbol) {
    const hubs = findFootprintHubs(market, symbol);
    if (!hubs.length) return null;
    let common = hubLoadedRanges.get(hubs[0]) ?? [];
    if (!common.length) return null;
    for (let i = 1; i < hubs.length; i++) {
      const next = hubLoadedRanges.get(hubs[i]) ?? [];
      common = intersectMsRanges(common, next);
      if (!common.length) return null;
    }
    return common;
  }
  const RECENT_BACKFILL_TTL_MS = 60_000;
  const MAX_RECENT_BACKFILL_ENTRIES = 8;
  const MAX_RECENT_BACKFILL_TICKS = 50_000;

  function saveRecentBackfill(market, symbol, ticks, partialTimes) {
    if (!Array.isArray(ticks) || !ticks.length) return;
    const key = `${market}:${symbol}`;
    const trimmed = ticks.length > MAX_RECENT_BACKFILL_TICKS ? ticks.slice(-MAX_RECENT_BACKFILL_TICKS) : ticks.slice();
    recentBackfillCache.delete(key);
    recentBackfillCache.set(key, {
      ticks: trimmed,
      partialTimes: partialTimes ? new Set(partialTimes) : new Set(),
      at: Date.now(),
    });
    while (recentBackfillCache.size > MAX_RECENT_BACKFILL_ENTRIES) {
      const oldest = recentBackfillCache.keys().next().value;
      if (oldest === undefined) break;
      recentBackfillCache.delete(oldest);
    }
  }

  function readRecentBackfill(market, symbol) {
    const key = `${market}:${symbol}`;
    const entry = recentBackfillCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > RECENT_BACKFILL_TTL_MS) {
      recentBackfillCache.delete(key);
      return null;
    }
    return entry;
  }
  let interactiveInFlight = 0;
  let firstInteractiveServed = false;
  const heatmapWatchlist = createHeatmapWatchlist({
    dataDirectory,
    maxSymbols: resolvedHeatmapMaxSymbols,
    onChange: ev => {
      if ((ev?.evicted?.length || ev?.removed?.length) && !closed && typeof pruneIdleLocalOrderbooks === 'function') {
        pruneIdleLocalOrderbooks();
      }
    },
  });

  function isTickWatched(market, symbol) {
    try {
      return tickRecorder.getWatchlist().some(w => w.market === market && w.symbol === symbol)
        || heatmapWatchlist.hasSymbol(market, symbol);
    } catch {
      return false;
    }
  }

  const shutdownController = new AbortController();
  setCatalogShutdownSignal(shutdownController.signal);
  const activeSubs = new Set();
  const tradeHubs = new Map();
  const depthHubs = new Map();
  const footprintHubs = new Map();
  const heatmapHubs = new Map();
  const restCaches = [];
  let closed = false;
  let secretsSource = secrets;
  let currentKiwoomCredKey = '';
  let tokenEpoch = 0;
  let tokenCache;
  let tokenRequest;

  function combineSignals(callerSignal) {
    if (!callerSignal) return shutdownController.signal;
    return AbortSignal.any([callerSignal, shutdownController.signal]);
  }

  function createSharedRestCache(ttlMs, fetcher) {
    const entries = new Map();
    restCaches.push(entries);
    function pruneExpired(now) {
      for (const [k, entry] of entries) {
        if (!entry.pending && entry.until <= now) entries.delete(k);
      }
    }
    return async function get(key, args, callerSignal) {
      if (shutdownController.signal.aborted) throw engineError('ABORTED', '엔진이 종료되었습니다.');
      if (callerSignal?.aborted) throw engineError('ABORTED', '요청이 취소되었습니다.');
      const now = Date.now();
      const existing = entries.get(key);
      if (existing && !existing.pending && existing.until > now) {
        entries.delete(key);
        entries.set(key, existing);
        return existing.value;
      }
      if (existing?.pending) return runWithSignal(() => existing.pending, callerSignal);

      if (entries.size >= 64) {
        pruneExpired(now);
        while (entries.size >= 64) {
          const oldestKey = entries.keys().next().value;
          if (oldestKey === undefined) break;
          entries.delete(oldestKey);
        }
      }
      const entry = {};
      entry.pending = Promise.resolve()
        .then(() => fetcher(...args, { signal: shutdownController.signal }))
        .then(value => {
          entry.value = value;
          entry.until = Date.now() + ttlMs;
          return value;
        })
        .finally(() => {
          delete entry.pending;
          if (!entry.until && entries.get(key) === entry) entries.delete(key);
        });
      entries.set(key, entry);
      return runWithSignal(() => entry.pending, callerSignal);
    };
  }

  function log(level, scope, message) {
    if (typeof onLog !== 'function') return;
    try {
      onLog({ level, scope, message: String(message ?? ''), at: Date.now() });
    } catch {}
  }

  function getSecrets() {
    const raw = typeof secretsSource === 'function' ? secretsSource() : (secretsSource ?? {});
    const resolved = raw && typeof raw === 'object' ? raw : {};
    const normalized = {
      kiwoomAppKey: resolved.kiwoomAppKey ? String(resolved.kiwoomAppKey) : '',
      kiwoomSecretKey: resolved.kiwoomSecretKey ? String(resolved.kiwoomSecretKey) : '',
      alpacaKeyId: resolved.alpacaKeyId ? String(resolved.alpacaKeyId) : '',
      alpacaSecretKey: resolved.alpacaSecretKey ? String(resolved.alpacaSecretKey) : '',
      alpacaFeed: resolved.alpacaFeed === 'sip' ? 'sip' : 'iex',
      databentoApiKey: resolved.databentoApiKey ? String(resolved.databentoApiKey) : '',
    };
    const kiwoomCredKey = normalized.kiwoomAppKey + '\0' + normalized.kiwoomSecretKey;
    if (kiwoomCredKey !== currentKiwoomCredKey) {
      currentKiwoomCredKey = kiwoomCredKey;
      tokenCache = undefined;
      tokenRequest = undefined;
      tokenEpoch++;
    }
    return normalized;
  }

  function updateSecrets(nextSecrets) {
    secretsSource = nextSecrets;
    getSecrets();
  }

  function getAccess() {
    const s = getSecrets();
    return {
      kr: !!(s.kiwoomAppKey && s.kiwoomSecretKey),
      us: !!(s.alpacaKeyId && s.alpacaSecretKey),
      usDepth: !!s.databentoApiKey,
    };
  }

  function alpacaHeaders() {
    const s = getSecrets();
    if (!s.alpacaKeyId || !s.alpacaSecretKey) {
      throw engineError('UNAVAILABLE', 'Alpaca API 키를 설정하세요.');
    }
    return { 'APCA-API-KEY-ID': s.alpacaKeyId, 'APCA-API-SECRET-KEY': s.alpacaSecretKey };
  }

  const KIWOOM_RATE_LIMIT_RE = /호출\s*제한|초당|요청\s*한도|너무\s*많은|rate.?limit|too.?many|429|EGW00201|1700/i;
  const KIWOOM_EXPIRED_TOKEN_RE = /만료|expired|8005|EGW00123|유효하지\s*않.*토큰|invalid.*token/i;
  const KIWOOM_AUTH_RE = /인증|권한|appkey|secretkey|토큰|token|unauthoriz|forbidden|401|403|8001|8002|8003|8004|8005|EGW00121|EGW00122|EGW00123/i;

  function invalidateKiwoomToken(token) {
    if (token === undefined || tokenCache?.value === token) {
      tokenCache = undefined;
      tokenRequest = undefined;
      tokenEpoch += 1;
    }
  }

  function classifyKiwoomPayloadError(code, msg, fallbackLabel) {
    const codeText = code !== undefined && code !== null ? String(code) : '';
    const msgText = typeof msg === 'string' ? msg.trim() : '';
    const combined = `${codeText} ${msgText}`;
    if (KIWOOM_RATE_LIMIT_RE.test(combined)) {
      return {
        kind: 'rate_limit',
        retryable: true,
        status: 429,
        retryAfterMs: 10000,
        message: `키움 호출 제한 초과 (${codeText || '429'})${msgText ? ' · ' + msgText : ''}. 잠시 후 다시 시도하세요.`,
      };
    }
    if (KIWOOM_EXPIRED_TOKEN_RE.test(combined)) {
      return {
        kind: 'expired_token',
        retryable: false,
        status: 401,
        message: `키움 토큰이 만료되었거나 유효하지 않습니다 (${codeText || '401'})${msgText ? ' · ' + msgText : ''}.`,
      };
    }
    if (KIWOOM_AUTH_RE.test(combined)) {
      return {
        kind: 'auth',
        retryable: false,
        status: 401,
        message: `키움 인증·권한 오류 (${codeText || '401'})${msgText ? ' · ' + msgText : ''}. API 키와 권한을 확인하세요.`,
      };
    }
    return {
      kind: 'other',
      retryable: false,
      status: 502,
      message: `${fallbackLabel} (${codeText})${msgText ? ' · ' + msgText : ''}`,
    };
  }

  async function kiwoomToken(callerSignal) {
    if (shutdownController.signal.aborted) {
      throw engineError('ABORTED', '엔진이 종료되었습니다.');
    }
    if (callerSignal?.aborted) {
      throw engineError('ABORTED', '요청이 취소되었습니다.');
    }
    const s = getSecrets();
    if (!s.kiwoomAppKey || !s.kiwoomSecretKey) {
      throw engineError('UNAVAILABLE', '키움 API 키를 설정하세요.');
    }
    if (tokenCache && Date.now() < tokenCache.until) return tokenCache.value;
    if (!tokenRequest) {
      const epoch = tokenEpoch;
      tokenRequest = json(kiwoom + '/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'client_credentials', appkey: s.kiwoomAppKey, secretkey: s.kiwoomSecretKey }),
        signal: shutdownController.signal,
      }).then(result => {
        if (!result.token) {
          const info = classifyKiwoomPayloadError(result.return_code, result.return_msg, '키움 토큰 발급 실패');
          throw engineError('UPSTREAM_ERROR', info.message, {
            retryable: info.kind === 'rate_limit',
            status: info.kind === 'rate_limit' ? 429 : 401,
            retryAfterMs: info.retryAfterMs,
          });
        }
        const expires = String(result.expires_dt ?? '');
        const until = koreaTime(expires.slice(0, 8), expires.slice(8)) * 1000;
        if (epoch === tokenEpoch) {
          tokenCache = { value: result.token, until: Number.isFinite(until) ? until - 60000 : Date.now() + 22 * 3600 * 1000 };
        }
        return result.token;
      }, err => {
        if (err?.code && Object.hasOwn(defaultErrorStatus, err.code)) throw err;
        const httpStatus = extractHttpStatus(err);
        const retryAfterMs = Number.isFinite(err?.retryAfterMs) && err.retryAfterMs >= 0 ? err.retryAfterMs : undefined;
        if (httpStatus === 401 || httpStatus === 403) {
          throw engineError('UPSTREAM_ERROR', `키움 API 키 인증·권한 오류 (${httpStatus}). App Key와 Secret Key를 확인하세요.`, {
            retryable: false,
            status: httpStatus,
          });
        }
        if (httpStatus === 429) {
          const sec = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0;
          throw engineError(
            'UPSTREAM_ERROR',
            sec > 0 ? `키움 토큰 호출 제한 초과 (429). 약 ${sec}초 후 다시 시도하세요.` : '키움 토큰 호출 제한 초과 (429). 잠시 후 다시 시도하세요.',
            { retryable: true, status: 429, retryAfterMs: retryAfterMs ?? 10000 },
          );
        }
        throw err;
      }).finally(() => {
        if (epoch === tokenEpoch) tokenRequest = undefined;
      });
    }
    return runWithSignal(() => tokenRequest, callerSignal);
  }

  async function brokerBars(market, symbol, interval, from, to, { signal } = {}) {
    const effectiveSignal = combineSignals(signal);
    const s = getSecrets();
    if (market === 'us') {
      const frame = interval === 'D' ? '1Day' : intervals[interval] / 60 + 'Min';
      const params = new URLSearchParams({
        feed: s.alpacaFeed,
        timeframe: frame,
        start: new Date(from * 1000).toISOString(),
        end: new Date(to * 1000).toISOString(),
        sort: 'desc',
        limit: '1000',
        adjustment: 'raw',
      });
      let result;
      try {
        result = await json('https://data.alpaca.markets/v2/stocks/' + encodeURIComponent(symbol) + '/bars?' + params, {
          headers: alpacaHeaders(),
          signal: effectiveSignal,
        });
      } catch (err) {
        if (err?.code && Object.hasOwn(defaultErrorStatus, err.code)) throw err;
        const httpStatus = extractHttpStatus(err);
        const retryAfterMs = Number.isFinite(err?.retryAfterMs) && err.retryAfterMs >= 0 ? err.retryAfterMs : undefined;
        if (httpStatus === 401) {
          throw engineError('UPSTREAM_ERROR', 'Alpaca API 키 인증에 실패했습니다 (401). Key ID와 Secret Key를 확인하세요.', {
            retryable: false,
            status: 401,
          });
        }
        if (httpStatus === 403) {
          throw engineError('UPSTREAM_ERROR', `Alpaca ${s.alpacaFeed.toUpperCase()} 데이터 권한이 없습니다 (403). 구독 등급과 피드 설정을 확인하세요.`, {
            retryable: false,
            status: 403,
          });
        }
        if (httpStatus === 429) {
          const sec = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0;
          throw engineError(
            'UPSTREAM_ERROR',
            sec > 0 ? `Alpaca 호출 제한을 초과했습니다 (429). 약 ${sec}초 후 다시 시도하세요.` : 'Alpaca 호출 제한을 초과했습니다 (429). 잠시 후 다시 시도하세요.',
            { retryable: true, status: 429, retryAfterMs: retryAfterMs ?? 10000 },
          );
        }
        throw err;
      }
      return (result.bars ?? []).reverse().map(row => ({
        time: interval === 'D' ? tradingDay(Date.parse(row.t) / 1000, market) : Date.parse(row.t) / 1000,
        open: row.o, high: row.h, low: row.l, close: row.c, volume: row.v,
      }));
    }
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const hadCachedToken = Boolean(tokenCache && Date.now() < tokenCache.until);
      const token = await kiwoomToken(effectiveSignal);
      try {
        result = await json(kiwoom + '/api/dostk/chart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', authorization: 'Bearer ' + token, 'api-id': 'ka10080' },
          body: JSON.stringify({
            stk_cd: symbol,
            tic_scope: String(intervals[interval] / 60),
            upd_stkpc_tp: '0',
            base_dt: koreaDay(new Date(to * 1000)),
          }),
          signal: effectiveSignal,
        });
      } catch (err) {
        if (err?.code && Object.hasOwn(defaultErrorStatus, err.code)) throw err;
        const httpStatus = extractHttpStatus(err);
        const retryAfterMs = Number.isFinite(err?.retryAfterMs) && err.retryAfterMs >= 0 ? err.retryAfterMs : undefined;
        if (httpStatus === 401) {
          invalidateKiwoomToken(token);
          if (attempt === 0 && hadCachedToken) continue;
          throw engineError('UPSTREAM_ERROR', '키움 인증이 만료되었거나 유효하지 않습니다 (401). API 키를 확인하세요.', {
            retryable: false,
            status: 401,
          });
        }
        if (httpStatus === 403) {
          invalidateKiwoomToken(token);
          throw engineError('UPSTREAM_ERROR', '키움 시세 조회 권한이 없습니다 (403). API 권한을 확인하세요.', {
            retryable: false,
            status: 403,
          });
        }
        if (httpStatus === 429) {
          const sec = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0;
          throw engineError(
            'UPSTREAM_ERROR',
            sec > 0 ? `키움 호출 제한을 초과했습니다 (429). 약 ${sec}초 후 다시 시도하세요.` : '키움 호출 제한을 초과했습니다 (429). 잠시 후 다시 시도하세요.',
            { retryable: true, status: 429, retryAfterMs: retryAfterMs ?? 10000 },
          );
        }
        throw err;
      }
      if (result.return_code !== 0) {
        const info = classifyKiwoomPayloadError(result.return_code, result.return_msg, '키움 분봉 조회 실패');
        if (info.kind === 'expired_token') {
          invalidateKiwoomToken(token);
          if (attempt === 0 && hadCachedToken) continue;
        } else if (info.kind === 'auth') {
          invalidateKiwoomToken(token);
        }
        throw engineError('UPSTREAM_ERROR', info.message, {
          retryable: info.retryable,
          status: info.status,
          retryAfterMs: info.retryAfterMs,
        });
      }
      break;
    }
    return (result.stk_min_pole_chart_qry ?? []).map(row => ({
      time: koreaTime(row.cntr_tm.slice(0, 8), row.cntr_tm.slice(8)),
      open: Math.abs(+row.open_pric), high: Math.abs(+row.high_pric), low: Math.abs(+row.low_pric),
      close: Math.abs(+row.cur_prc), volume: Math.abs(+row.trde_qty),
    })).filter(row => row.time >= from && row.time <= to).sort((a, b) => a.time - b.time);
  }

  async function loadCandles(market, symbol, interval, from, to, { signal } = {}) {
    const effectiveSignal = combineSignals(signal);
    const frame = timeframe(interval);
    const raw = sourceInterval(frame, market);
    const start = Math.max(0, candleStart(frame, from, market, raw === 'D'));
    const access = getAccess();
    const s = getSecrets();
    let result;
    let fallbackReason;
    if (markets[market].group === 'crypto') {
      result = { source: markets[market].name, bars: await cryptoBars(market, symbol, raw, start, to, frame, { signal: effectiveSignal }) };
    } else if (access[market] && (market !== 'kr' || raw !== 'D')) {
      const brokerName = market === 'kr' ? '키움' : 'Alpaca ' + s.alpacaFeed.toUpperCase();
      try {
        result = {
          source: brokerName,
          bars: await brokerBars(market, symbol, raw, start, to, { signal: effectiveSignal }),
        };
      } catch (err) {
        if (effectiveSignal?.aborted || err?.name === 'AbortError') throw err;
        const publicSymbol = market === 'kr' ? symbol.replace(/_(?:NX|AL)$/, '') : symbol;
        result = await stockBars(market, publicSymbol, raw, start, to, { signal: effectiveSignal });
        fallbackReason = `${brokerName} 연결 실패(${err?.message || '오류'})로 ${result.source} 공개 시세로 대체했습니다.`;
        log('warn', 'bars.get', `${market}:${symbol} ${fallbackReason}`);
      }
    } else {
      result = await stockBars(market, symbol, raw, start, to, { signal: effectiveSignal });
    }
    return { source: result.source, bars: resample(result.bars, frame, market, from, to), ...(fallbackReason ? { fallbackReason } : {}) };
  }

  const bookCache = createSharedRestCache(1500, (market, symbol, levels, opts) =>
    publicBook(market, symbol, levels !== undefined ? { ...opts, levels, limit: levels } : opts));
  const tradesCache = createSharedRestCache(3000, (market, symbol, since, opts) => publicTrades(market, symbol, since, opts));
  const sharedPublicBook = (market, symbol, { signal, levels, limit } = {}) => {
    const resolvedLevels = levels ?? limit;
    const cacheKey = resolvedLevels !== undefined ? `${market}:${symbol}:${resolvedLevels}` : `${market}:${symbol}`;
    return bookCache(cacheKey, [market, symbol, resolvedLevels], signal);
  };
  const sharedPublicTrades = (market, symbol, since, { signal } = {}) => {
    const keySince = since ?? '';
    return tradesCache(`${market}:${symbol}:${keySince}`, [market, symbol, since], signal);
  };

  const PREFILL_WINDOW_MS = Number.isFinite(prefillWindowMs) && prefillWindowMs > 0 ? prefillWindowMs : 60 * 300 * 1000;
  const PREFILL_DELAY_MS = Number.isFinite(prefillDelayMs) && prefillDelayMs >= 0 ? prefillDelayMs : 1500;
  const PREFILL_RESUME_DELAY_MS = Number.isFinite(prefillResumeDelayMs) && prefillResumeDelayMs >= 0 ? prefillResumeDelayMs : 10_000;
  const PREFILL_WEIGHT_RATIO = Number.isFinite(prefillWeightRatio) && prefillWeightRatio > 0 && prefillWeightRatio <= 1 ? prefillWeightRatio : 0.2;
  const PREFILL_COMPLETED_TTL_MS = 60 * 60 * 1000;
  const MAX_PREFILL_COMPLETED_KEYS = 256;
  let depthRecorder = null;
  let prefillTimer = null;
  let prefillAbortController = null;
  const prefillCompletedKeys = new Map();

  function isPrefillCompleted(itemKey, now = Date.now()) {
    const completedAt = prefillCompletedKeys.get(itemKey);
    if (completedAt === undefined) return false;
    if (now - completedAt >= PREFILL_COMPLETED_TTL_MS) {
      prefillCompletedKeys.delete(itemKey);
      return false;
    }
    return true;
  }

  function markPrefillCompleted(itemKey, now = Date.now()) {
    prefillCompletedKeys.delete(itemKey);
    prefillCompletedKeys.set(itemKey, now);
    while (prefillCompletedKeys.size > MAX_PREFILL_COMPLETED_KEYS) {
      const oldestKey = prefillCompletedKeys.keys().next().value;
      if (oldestKey === undefined) break;
      prefillCompletedKeys.delete(oldestKey);
    }
  }

  function stopWatchlistPrefill() {
    if (prefillTimer) {
      clearTimeout(prefillTimer);
      prefillTimer = null;
    }
    if (prefillAbortController) {
      try { prefillAbortController.abort(); } catch {}
      prefillAbortController = null;
    }
  }

  function runWatchlistPrefill() {
    if (!enableWatchlistPrefill || !firstInteractiveServed || closed || shutdownController.signal.aborted) return;
    if (backfillControllers.size > 0 || prefillAbortController) return;
    const controller = new AbortController();
    prefillAbortController = controller;
    const signal = combineSignals(controller.signal);
    (async () => {
      let watchlist = [];
      try {
        watchlist = heatmapWatchlist.getWatchlist();
      } catch {
        watchlist = [];
      }
      const toMs = Date.now();
      const fromMs = toMs - PREFILL_WINDOW_MS;
      for (const item of watchlist) {
        if (closed || signal.aborted || backfillControllers.size > 0) break;
        while (interactiveInFlight > 0 && !closed && !signal.aborted && backfillControllers.size === 0) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (closed || signal.aborted || backfillControllers.size > 0) break;
        const market = item?.market;
        const symbol = item?.symbol;
        if (!market || !symbol) continue;
        const itemKey = `${market}:${symbol}`;
        if (isPrefillCompleted(itemKey)) continue;
        try {
          assertInstrument(market, symbol);
          const result = await tradeBackfill.backfill({
            market,
            symbol,
            from: fromMs,
            to: toMs,
            retainTicks: false,
            maxWeightCap: Math.max(20, Math.floor(backfillWeightLimit * PREFILL_WEIGHT_RATIO)),
            shouldPause: () => interactiveInFlight > 0 || backfillControllers.size > 0,
            signal,
          });
          if (!signal.aborted && result?.state !== 'cancelled' && result?.state !== 'error') {
            markPrefillCompleted(itemKey);
          }
        } catch (err) {
          if (signal.aborted || err?.name === 'AbortError') break;
          log('warn', 'watchlist-prefill', `${market}:${symbol} ${err?.message ?? err}`);
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (prefillAbortController === controller) {
          prefillAbortController = null;
        }
      });
  }

  function scheduleWatchlistPrefill(delayMs = PREFILL_DELAY_MS) {
    if (!enableWatchlistPrefill || !firstInteractiveServed || closed || shutdownController.signal.aborted) return;
    if (backfillControllers.size > 0 || prefillAbortController) return;
    let watchlist = [];
    try {
      watchlist = heatmapWatchlist.getWatchlist();
    } catch {
      return;
    }
    const hasRemaining = watchlist.some(item => {
      const market = item?.market;
      const symbol = item?.symbol;
      return Boolean(market && symbol && !isPrefillCompleted(`${market}:${symbol}`));
    });
    if (!hasRemaining) return;
    if (prefillTimer) {
      clearTimeout(prefillTimer);
    }
    prefillTimer = setTimeout(() => {
      prefillTimer = null;
      runWatchlistPrefill();
    }, delayMs);
    prefillTimer.unref?.();
  }

  const localOrderbooks = new Map();
  const MAX_LOCAL_ORDERBOOKS = 32;
  const isCryptoBookMarket = market => markets[market]?.group === 'crypto';

  function pruneIdleLocalOrderbooks() {
    for (const [key, entry] of [...localOrderbooks.entries()]) {
      if (entry.listeners.size > 0) continue;
      if (depthRecorder && heatmapWatchlist.hasSymbol(entry.market, entry.symbol)) continue;
      localOrderbooks.delete(key);
      try { entry.listeners.clear(); } catch {}
      try { entry.book.stop(); } catch {}
    }
    if (localOrderbooks.size > MAX_LOCAL_ORDERBOOKS) {
      for (const [key, entry] of [...localOrderbooks.entries()]) {
        if (localOrderbooks.size <= MAX_LOCAL_ORDERBOOKS) break;
        if (entry.listeners.size > 0) continue;
        localOrderbooks.delete(key);
        try { entry.listeners.clear(); } catch {}
        try { entry.book.stop(); } catch {}
      }
    }
  }

  function getOrCreateLocalOrderbook(market, symbol) {
    if (!enableLocalOrderbook || !isCryptoBookMarket(market) || closed || shutdownController.signal.aborted) return null;
    pruneIdleLocalOrderbooks();
    const key = `${market}:${symbol}`;
    let entry = localOrderbooks.get(key);
    if (entry) {
      localOrderbooks.delete(key);
      localOrderbooks.set(key, entry);
      return entry;
    }
    if (!entry) {
      const listeners = new Set();
      const isBinanceBook = market === 'crypto' || market === 'spot';
      const depthRestWeight = market === 'spot' ? 50 : 20;
      const rateLimitedFetch = isBinanceBook
        ? async (url, fetchOpts = {}) => {
            await rateLimiter.acquireWeight(depthRestWeight, fetchOpts.signal);
            const res = await fetch(url, fetchOpts);
            rateLimiter.updateServerWeight(res?.headers);
            if (res?.status === 429 || res?.status === 418) {
              const rawRetry = Number(res?.headers?.get?.('retry-after'));
              const backoffMs = Number.isFinite(rawRetry) && rawRetry > 0 ? rawRetry * 1000 : 15_000;
              rateLimiter.applyBackoff?.(Math.min(backoffMs, 120_000));
            }
            return res;
          }
        : undefined;
      const book = createLocalOrderbook({
        market,
        symbol,
        snapshotIntervalMs: 250,
        rangePct: 0.10,
        ...(rateLimitedFetch ? { fetchImpl: rateLimitedFetch } : {}),
        ...(typeof WebSocket === 'function' ? { WebSocketImpl: WebSocket } : {}),
        onSnapshot: snap => {
          for (const listener of listeners) {
            try { listener(snap); } catch {}
          }
        },
        onError: err => {
          log('warn', 'local-orderbook', `${market}:${symbol} ${err?.message || err}`);
        },
        logger: {
          info: msg => log('info', 'local-orderbook', msg),
          warn: (msg, err) => log('warn', 'local-orderbook', `${msg}${err?.message ? ': ' + err.message : ''}`),
        },
      });
      entry = { market, symbol, book, listeners };
      localOrderbooks.set(key, entry);
      book.start();
      pruneIdleLocalOrderbooks();
    }
    return entry;
  }

  if (enableWatchlistDepthRecorder) {
    depthRecorder = createWatchlistDepthRecorder({
      tickRecorder,
      watchlistManager: heatmapWatchlist,
      storageFormat: 'columnar',
      farRangePct: 0.15,
      initialDelayMs: depthRecorderStartDelayMs,
      shouldDeferRest: () => backfillControllers.size > 0,
      getLocalBook: (market, symbol) => {
        if (!isCryptoBookMarket(market)) return null;
        const key = `${market}:${symbol}`;
        // Foreground priority: avoid launching new background localOrderbook REST snapshots
        // while an active user footprint backfill is running; already-synced books keep recording at 0 REST weight.
        if (backfillControllers.size > 0 && !localOrderbooks.has(key)) return null;
        const entry = getOrCreateLocalOrderbook(market, symbol);
        if (!entry) return null;
        const snap = entry.book.getSnapshot({ rangePct: 0.10 });
        return snap?.synced && snap.bids?.length && snap.asks?.length ? snap : null;
      },
      fetchDepth: async (market, symbol, { signal, levels } = {}) => {
        assertInstrument(market, symbol);
        const book = await sharedPublicBook(market, symbol, { signal: combineSignals(signal), levels });
        return {
          bids: normalizeBookLevels(book?.bids),
          asks: normalizeBookLevels(book?.asks),
          t: Number.isFinite(book?.observedAt) ? book.observedAt : (Number.isFinite(book?.t) ? book.t : Date.now()),
        };
      },
      logger: { warn: (msg, err) => log('warn', 'depth-recorder', `${msg}${err?.message ? ': ' + err.message : ''}`) },
    });
    depthRecorder.start();
  }

  const resolveRanksFile = () => (ranksFile && existsSync(ranksFile) ? ranksFile : bundledRanksFile);
  const monitor = createMonitor(loadCandles, alertFile, alertPollMs, onAlertNotify !== undefined ? { notify: onAlertNotify } : undefined);
  const screenPage = createScreener(loadCandles, { ranksFile, bundledRanksFile, signal: shutdownController.signal });
  const orderHistory = createOrderHistory({
    file: historyFile,
    periodMs: historyPollMs,
    fetchBook: sharedPublicBook,
    fetchTrades: sharedPublicTrades,
    onDiskFull,
  });
  storageManager = createStorageManager({
    dataDirectory,
    tickRecorder,
    tradeBackfill,
    orderHistory,
    categories: {
      ticks: {
        keepDays: resolvedTickKeepDays,
        ...(Number.isFinite(tickMaxBytes) && tickMaxBytes >= 0 ? { maxBytes: tickMaxBytes } : {}),
      },
    },
    onLog,
  });
  storageManager.start();

  function assertMarket(market) {
    if (typeof market !== 'string' || !Object.hasOwn(markets, market)) {
      throw engineError('INVALID_ARGUMENT', '시장을 확인하세요.');
    }
  }

  function assertInstrument(market, symbol) {
    assertMarket(market);
    if (typeof symbol !== 'string' || !markets[market].format.test(symbol)) {
      throw engineError('INVALID_ARGUMENT', '종목 코드를 확인하세요.');
    }
  }

  const methods = Object.create(null);

  methods['access.get'] = async () => getAccess();

  methods['ranks.get'] = async (_params, ctx) => {
    const raw = await readFile(resolveRanksFile(), { encoding: 'utf8', signal: combineSignals(ctx?.signal) });
    return JSON.parse(raw);
  };

  methods['screener.page'] = async (params, ctx) => screenPage(params ?? {}, { signal: ctx?.signal });

  methods['search.all'] = async (params, ctx) => {
    const market = params?.market;
    assertMarket(market);
    return searchAll(market, String(params?.q ?? '').slice(0, 80), { signal: combineSignals(ctx?.signal) });
  };

  methods['search.symbols'] = async (params, ctx) => {
    const market = params?.market;
    assertMarket(market);
    return searchSymbols(market, String(params?.q ?? '').slice(0, 80), { signal: combineSignals(ctx?.signal) });
  };

  methods['bars.get'] = async (params, ctx) => {
    const { market, symbol, interval, from, to } = params ?? {};
    assertInstrument(market, symbol);
    const hasBoundary = v => v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '');
    const fromNum = Number(from);
    const toNum = Number(to);
    if (
      typeof interval !== 'string' || !timeframe(interval) ||
      !hasBoundary(from) || !hasBoundary(to) ||
      !Number.isSafeInteger(fromNum) || fromNum < 0 ||
      !Number.isSafeInteger(toNum) || toNum <= fromNum || toNum > 8640000000000
    ) {
      throw engineError('INVALID_ARGUMENT', '요청 범위를 확인하세요.');
    }
    const signal = combineSignals(ctx?.signal);
    const crypto = markets[market].group === 'crypto';
    let result;
    let instruments = [];
    try {
      [result, instruments] = await Promise.all([
        loadCandles(market, symbol, interval, fromNum, toNum, { signal }),
        crypto && market !== 'upbit' ? catalog(market, { signal }).catch(() => []) : [],
      ]);
    } catch (err) {
      if (!signal?.aborted && err?.name !== 'AbortError' && (market === 'crypto' || market === 'spot')) {
        const altMarket = market === 'crypto' ? 'spot' : 'crypto';
        const altList = await catalog(altMarket, { signal }).catch(() => []);
        if (altList.some(row => row.symbol === symbol)) {
          const hintErr = engineError(
            'UPSTREAM_ERROR',
            `${markets[market].name}에서 ${symbol} 시세를 불러오지 못했습니다. ${markets[altMarket].name}(${altMarket})에서 지원되는 종목입니다.`,
            { retryable: false, status: err?.status ?? 502 }
          );
          hintErr.suggestedMarket = altMarket;
          throw hintErr;
        }
      }
      throw err;
    }
    let suggestedMarket;
    if (!result.bars.length && (market === 'crypto' || market === 'spot')) {
      const altMarket = market === 'crypto' ? 'spot' : 'crypto';
      const altList = await catalog(altMarket, { signal }).catch(() => []);
      if (altList.some(row => row.symbol === symbol)) suggestedMarket = altMarket;
    }
    const tick = instruments.find(row => row.symbol === symbol)?.tickSize;
    const realtime = crypto || result.source === '키움' || result.source?.startsWith('Alpaca');
    const lastTime = result.bars.at(-1)?.time;
    const emptyNote = suggestedMarket
      ? `${markets[market].name}에 시세가 없습니다. ${markets[suggestedMarket].name}(${suggestedMarket})으로 전환해 조회하세요.`
      : '조회 구간에 시세가 없습니다.';
    const quality = dataQuality({
      mode: !result.bars.length ? 'unavailable' : (realtime ? 'realtime' : 'delayed'),
      sourceTime: lastTime,
      note: !result.bars.length
        ? emptyNote
        : (result.fallbackReason ?? (realtime ? undefined : result.source + ' 공개 시세')),
    });
    if (suggestedMarket) quality.suggestedMarket = suggestedMarket;
    return {
      bars: result.bars,
      source: result.source,
      ...(tick > 0 ? { tick } : {}),
      ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
      ...(suggestedMarket ? { suggestedMarket } : {}),
      quality,
    };
  };

  methods['depth.snapshot'] = async (params, ctx) => {
    const { market, symbol } = params ?? {};
    assertInstrument(market, symbol);
    const book = await sharedPublicBook(market, symbol, { signal: ctx?.signal });
    const bids = normalizeBookLevels(book.bids);
    const asks = normalizeBookLevels(book.asks);
    const crypto = markets[market].group === 'crypto';
    let quality;
    if (!bids.length && !asks.length) {
      quality = dataQuality({
        mode: 'unavailable',
        stale: market === 'us' ? true : undefined,
        note: book.message || '호가 데이터가 없습니다.',
      });
    } else if (crypto) {
      quality = dataQuality({ mode: 'realtime', note: book.source });
    } else if (market === 'us') {
      quality = dataQuality({
        mode: 'sample',
        stale: false,
        sourceTime: Number.isFinite(book.observedAt) ? book.observedAt : book.time,
        note: book.source,
      });
    } else {
      quality = dataQuality({ mode: 'delayed', note: book.source });
    }
    return { ...book, bids, asks, quality };
  };

  methods['prints.get'] = async (params, ctx) => {
    const { market, symbol, since } = params ?? {};
    assertInstrument(market, symbol);
    let normalizedSince = null;
    if (since !== undefined && since !== null) {
      if (typeof since !== 'string' && typeof since !== 'number') {
        throw engineError('INVALID_ARGUMENT', '체결 ID를 확인하세요.');
      }
      const text = String(since);
      if (!/^\d{1,20}$/.test(text)) {
        throw engineError('INVALID_ARGUMENT', '체결 ID를 확인하세요.');
      }
      normalizedSince = text;
    }
    const prints = await sharedPublicTrades(market, symbol, normalizedSince, { signal: ctx?.signal });
    const crypto = markets[market].group === 'crypto';
    const source = crypto ? markets[market].name : (market === 'kr' ? '매경 공개 체결' : 'Nasdaq 공개 체결');
    const quality = dataQuality({
      mode: !prints.length ? 'unavailable' : (crypto ? 'realtime' : 'delayed'),
      sideInferred: !crypto,
      sourceTime: prints.at(-1)?.time,
      note: !prints.length ? '체결 내역이 없습니다.' : (crypto ? undefined : source + ' · 매수/매도 방향 추정'),
    });
    return { prints, source, quality };
  };

  methods['alerts.get'] = async () => monitor.snapshot();

  methods['alerts.change'] = async (command) => {
    if (!command || typeof command !== 'object' || Array.isArray(command)) {
      throw engineError('INVALID_ARGUMENT', '알림 또는 변경 항목을 확인하세요.');
    }
    const bulkResult = monitor.change(command);
    return { snapshot: monitor.snapshot(), ...(bulkResult ? { bulkResult } : {}) };
  };

  methods['orderHistory.read'] = async (params) => orderHistory.read(params ?? {});

  methods['orderHistory.setRecording'] = async (params) => orderHistory.setRecording(params ?? {});

  methods['storage.status'] = async () => storageManager.getStatus();

  methods['storage.setConfig'] = async (params) => storageManager.setConfig(params ?? {});

  methods['storage.cleanup'] = async (params) => {
    const result = storageManager.enforceQuota({ emergency: Boolean(params?.emergency) });
    return { ...result, status: storageManager.getStatus() };
  };

  function toEpochMs(value) {
    if (value === undefined || value === null) return undefined;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return NaN;
      return value < 1e12 ? value * 1000 : value;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return NaN;
      const asNum = Number(trimmed);
      if (Number.isFinite(asNum)) return asNum < 1e12 ? asNum * 1000 : asNum;
      return Date.parse(trimmed);
    }
    return NaN;
  }

  function findFootprintHubs(market, symbol, interval) {
    const exactKey = interval ? `footprint:${market}:${symbol}:${interval}` : null;
    const exact = exactKey ? footprintHubs.get(exactKey) : null;
    if (exact && !exact.closed) return [exact];
    const matches = [];
    for (const hub of footprintHubs.values()) {
      if (!hub.closed && hub.market === market && hub.symbol === symbol) {
        matches.push(hub);
      }
    }
    return matches;
  }

  methods['footprint.backfill'] = async (params, ctx) => {
    const {
      market,
      symbol,
      interval = '1m',
      from,
      to,
      priorityFrom,
      visibleFrom,
      visibleTo,
    } = params ?? {};
    assertInstrument(market, symbol);
    if (typeof interval !== 'string' || !timeframe(interval)) {
      throw engineError('INVALID_ARGUMENT', '시간 간격을 확인하세요.');
    }
    let fromMs = toEpochMs(from);
    const toMs = toEpochMs(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      throw engineError('INVALID_ARGUMENT', '요청 범위를 확인하세요.');
    }
    if (Number.isFinite(backfillMaxBars) && backfillMaxBars > 0) {
      fromMs = Math.max(fromMs, toMs - backfillMaxBars * timeframe(interval).seconds * 1000);
    }
    const priorityFromMs = toEpochMs(priorityFrom);
    const visibleFromMs = toEpochMs(visibleFrom);
    const visibleToMs = toEpochMs(visibleTo);
    if ((priorityFrom !== undefined && priorityFrom !== null && !Number.isFinite(priorityFromMs))
        || (visibleFrom !== undefined && visibleFrom !== null && !Number.isFinite(visibleFromMs))
        || (visibleTo !== undefined && visibleTo !== null && !Number.isFinite(visibleToMs))) {
      throw engineError('INVALID_ARGUMENT', '우선 구간 범위를 확인하세요.');
    }

    stopWatchlistPrefill();

    const bfKey = `${market}:${symbol}`;

    function attachCallerToJob(job, requestedInterval, callerSig) {
      if (callerSig?.aborted) {
        return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
      }
      const token = Symbol('backfillCaller');
      job.callers.add(token);
      return new Promise((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          job.callers.delete(token);
          if (job.callers.size === 0 && backfillJobs.get(job.bfKey) === job) {
            try { job.controller.abort(); } catch {}
          }
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (callerSig) {
          callerSig.addEventListener('abort', onAbort, { once: true });
        }
        job.promise.then(
          shared => {
            if (settled) return;
            settled = true;
            job.callers.delete(token);
            if (callerSig) callerSig.removeEventListener('abort', onAbort);
            const exactHub = findFootprintHubs(market, symbol, requestedInterval)[0];
            const outBars = exactHub?.getBars?.() ?? shared.bars;
            resolve({
              ...shared.finalMeta,
              bars: outBars,
            });
          },
          err => {
            if (settled) return;
            settled = true;
            job.callers.delete(token);
            if (callerSig) callerSig.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
    }

    const enqueuePriorityWindow = (targetJob, pFrom, pTo) => {
      if (!Number.isFinite(pFrom) || !Number.isFinite(pTo) || pFrom > pTo) return;
      if (targetJob.activePriority && targetJob.activePriority.from === pFrom && targetJob.activePriority.to === pTo) {
        return;
      }
      const head = targetJob.priorityQueue[0];
      if (head && head.from === pFrom && head.to === pTo) return;
      for (let i = targetJob.priorityQueue.length - 1; i >= 0; i--) {
        const item = targetJob.priorityQueue[i];
        if (item.from === pFrom && item.to === pTo) targetJob.priorityQueue.splice(i, 1);
      }
      targetJob.priorityQueue.unshift({ from: pFrom, to: pTo });
    };

    const existingJob = backfillJobs.get(bfKey);
    if (existingJob && !existingJob.controller.signal.aborted) {
      let rangeChanged = false;
      if (fromMs < existingJob.fromMs) { existingJob.fromMs = fromMs; rangeChanged = true; }
      if (toMs > existingJob.toMs) { existingJob.toMs = toMs; rangeChanged = true; }
      if (Number.isFinite(visibleFromMs) && Number.isFinite(visibleToMs) && visibleFromMs <= visibleToMs) {
        enqueuePriorityWindow(existingJob, visibleFromMs, visibleToMs);
        existingJob.visibleFromMs = visibleFromMs;
        existingJob.visibleToMs = visibleToMs;
        rangeChanged = true;
      } else if (Number.isFinite(priorityFromMs)) {
        enqueuePriorityWindow(existingJob, priorityFromMs, toMs);
      }
      if (rangeChanged) {
        saveBackfillCheckpoint(bfKey, existingJob);
      }
      return attachCallerToJob(existingJob, interval, ctx?.signal);
    }

    const controller = new AbortController();
    const job = {
      bfKey,
      market,
      symbol,
      interval,
      controller,
      fromMs,
      toMs,
      visibleFromMs,
      visibleToMs,
      activePriority: (Number.isFinite(visibleFromMs) && Number.isFinite(visibleToMs) && visibleFromMs <= visibleToMs)
        ? { from: visibleFromMs, to: visibleToMs }
        : null,
      priorityQueue: [],
      callers: new Set(),
      promise: null,
    };
    backfillJobs.set(bfKey, job);
    backfillControllers.set(bfKey, controller);
    if (market === 'crypto' || market === 'spot' || market === 'upbit') {
      saveBackfillCheckpoint(bfKey, job);
    }

    const priorityController = {
      hasPendingPriority: () => job.priorityQueue.length > 0,
      drainPriority: () => {
        const drained = job.priorityQueue.splice(0, job.priorityQueue.length);
        if (drained.length > 0) job.activePriority = drained[0];
        return drained;
      },
      getExpandedRange: () => ({ from: job.fromMs, to: job.toMs }),
    };
    const skipCachedRanges = getCommonHubLoadedRanges(market, symbol);
    const signal = combineSignals(controller.signal);

    job.promise = (async () => {
      try {
        const pendingTicks = [];
        let orphanTicks = [];
        let orphanProcessor = null;
        let lastFlushAt = Date.now();
        let flushChain = Promise.resolve();
        let lastFlushedBars = [];
        let currentPartialRanges = [];
        const computeBatchPartialTimes = batch => {
          let minTime = Infinity;
          let maxTime = -Infinity;
          for (let i = 0; i < batch.length; i++) {
            const t = Number(batch[i]?.time);
            if (Number.isFinite(t)) {
              if (t < minTime) minTime = t;
              if (t > maxTime) maxTime = t;
            }
          }
          const ranges = Number.isFinite(minTime) && Number.isFinite(maxTime)
            ? [...currentPartialRanges, { from: minTime, to: maxTime }]
            : currentPartialRanges;
          return buildPartialTimes(job.fromMs, job.toMs, ranges);
        };
        const enqueueFlush = (explicitPartialTimes = null) => {
          if (!pendingTicks.length) return flushChain;
          const batch = pendingTicks.splice(0, pendingTicks.length);
          const partialTimes = explicitPartialTimes ?? computeBatchPartialTimes(batch);
          lastFlushAt = Date.now();
          flushChain = flushChain.then(async () => {
            const hubs = findFootprintHubs(market, symbol);
            if (hubs.length > 0) {
              const toMerge = orphanTicks.length ? orphanTicks.concat(batch) : batch;
              orphanTicks = [];
              for (const hub of hubs) {
                const flushed = await hub.mergeBackfillTicksAsync(toMerge, {
                  partialTimes,
                  preservePartialTimes: false,
                });
                if (hub.interval === interval) lastFlushedBars = flushed;
              }
            } else {
              for (let i = 0; i < batch.length; i++) orphanTicks.push(batch[i]);
              if (orphanTicks.length > MAX_RECENT_BACKFILL_TICKS) {
                orphanTicks = orphanTicks.slice(-MAX_RECENT_BACKFILL_TICKS);
              }
              orphanProcessor ??= createFootprintProcessor({ market, interval, stepFn: footprintStep, maxTicks: MAX_RECENT_BACKFILL_TICKS });
              lastFlushedBars = await orphanProcessor.mergeHistoricalTicksAsync(batch, {
                partialTimes,
                preservePartialTimes: false,
              });
            }
          }).catch(() => {});
          return flushChain;
        };

        const result = await tradeBackfill.backfill({
          market,
          symbol,
          from: fromMs,
          to: toMs,
          retainTicks: false,
          shouldPause: () => interactiveInFlight > 0,
          ...(Number.isFinite(priorityFromMs) ? { priorityFrom: priorityFromMs } : {}),
          ...(Number.isFinite(visibleFromMs) ? { visibleFrom: visibleFromMs } : {}),
          ...(Number.isFinite(visibleToMs) ? { visibleTo: visibleToMs } : {}),
          ...(skipCachedRanges ? { skipCachedRanges } : {}),
          priorityController,
          signal,
          onTicks: chunkTicks => {
            if (!Array.isArray(chunkTicks) || !chunkTicks.length) return;
            for (let i = 0; i < chunkTicks.length; i++) pendingTicks.push(chunkTicks[i]);
            if (pendingTicks.length >= 500 || Date.now() - lastFlushAt >= 300) {
              enqueueFlush();
            }
          },
          onProgress: status => {
            if (Array.isArray(status?.partialRanges)) {
              currentPartialRanges = status.partialRanges;
            }
            const curFromMs = job.fromMs;
            const curToMs = job.toMs;
            const tfSec = timeframe(interval)?.seconds ?? 60;
            const fromSec = Math.floor(curFromMs / 1000);
            const toSec = Math.ceil(curToMs / 1000);
            const hubsNow = findFootprintHubs(market, symbol);
            for (const hub of hubsNow) {
              const hubTfSec = timeframe(hub.interval)?.seconds ?? tfSec;
              const expectedBars = Math.max(1, Math.round((curToMs - curFromMs) / (hubTfSec * 1000)));
              const hubBars = hub.getBars?.() ?? (hub.interval === interval ? lastFlushedBars : []);
              const barsWithData = Array.isArray(hubBars)
                ? hubBars.filter(b => b && b.time >= fromSec && b.time <= toSec && !b.zeroTrade).length
                : 0;
              const missingBars = Math.max(0, expectedBars - barsWithData);
              // 화면에 보이는 구간(visibleFrom~visibleTo)을 먼저 채우므로 그 구간의 진행도도 함께 알린다.
              let visibleInfo = null;
              if (Number.isFinite(job.visibleFromMs) && Number.isFinite(job.visibleToMs) && job.visibleFromMs <= job.visibleToMs && Array.isArray(hubBars)) {
                const vFromSec = Math.floor(job.visibleFromMs / 1000) - hubTfSec + 1;
                const vToSec = job.visibleToMs > job.visibleFromMs
                  ? Math.ceil(job.visibleToMs / 1000) - 1
                  : Math.ceil(job.visibleToMs / 1000);
                const visibleBars = Math.max(1, Math.round((job.visibleToMs - job.visibleFromMs) / (hubTfSec * 1000)));
                const visibleBarsWithData = Math.min(
                  visibleBars,
                  hubBars.filter(b => b && b.time >= vFromSec && b.time <= vToSec && !b.zeroTrade).length,
                );
                visibleInfo = { visibleBars, visibleBarsWithData };
              }
              hub.broadcastBackfill({
                ...status,
                barsWithData,
                expectedBars,
                missingBars,
                ...(visibleInfo ?? {}),
              });
            }
          },
        });
        const curFromMs = job.fromMs;
        const curToMs = job.toMs;
        const partialTimes = buildPartialTimes(curFromMs, curToMs, result.partialRanges);
        const hadPending = pendingTicks.length > 0;
        await enqueueFlush(partialTimes);
        await flushChain;
        const hubs = findFootprintHubs(market, symbol);
        let bars = lastFlushedBars;
        if (hubs.length === 0) {
          if (orphanProcessor) {
            bars = await orphanProcessor.mergeHistoricalTicksAsync([], {
              partialTimes,
              preservePartialTimes: false,
            });
          }
          if (orphanTicks.length) {
            saveRecentBackfill(market, symbol, orphanTicks, partialTimes);
          }
        }
        for (const hub of hubs) {
          if (!hadPending || orphanTicks.length > 0) {
            const merged = await hub.mergeBackfillTicksAsync(orphanTicks, {
              partialTimes,
              preservePartialTimes: false,
            });
            if (hub.interval === interval) bars = merged;
          }
        }
        recordHubLoadedRanges(hubs, result.partialRanges);
        const tfSec = timeframe(interval)?.seconds ?? 60;
        const expectedBars = Math.max(1, Math.round((curToMs - curFromMs) / (tfSec * 1000)));
        const fromSec = Math.floor(curFromMs / 1000);
        const toSec = Math.ceil(curToMs / 1000);
        const barsWithData = Array.isArray(bars)
          ? bars.filter(b => b && b.time >= fromSec && b.time <= toSec && !b.zeroTrade).length
          : 0;
        const missingBars = Math.max(0, expectedBars - barsWithData);
        let finalReason = result.reason;
        if (!finalReason && result.error) {
          finalReason = result.error;
        } else if (!finalReason && result.state === 'completed' && missingBars > 0) {
          finalReason = partialTimes.size > 0
            ? `일부 구간 미수신 (${missingBars}/${expectedBars}봉 비어 있음)`
            : `체결 없음 또는 거래소 미제공 구간 (${missingBars}/${expectedBars}봉)`;
        }
        const finalMeta = {
          state: result.state,
          phase: result.phase ?? (result.state === 'completed' ? 'done' : 'rest'),
          progress: result.progress ?? 1,
          fetchedTicks: result.fetchedTicks ?? 0,
          coveredFrom: result.coveredFrom ?? null,
          coveredTo: result.coveredTo ?? null,
          partialRanges: result.partialRanges ?? [],
          barsWithData,
          expectedBars,
          missingBars,
          rateLimited: false,
          retryAfterMs: 0,
          ...(Number.isFinite(result.weightLimitPerMin) ? { weightLimitPerMin: result.weightLimitPerMin } : {}),
          ...(Number.isFinite(result.etaMs) ? { etaMs: result.etaMs, remainingMs: result.etaMs } : {}),
          ...(result.sampleOnly ? { sampleOnly: true } : {}),
          ...(finalReason ? { reason: finalReason } : {}),
          ...(result.error ? { error: result.error } : {}),
        };
        if (result.state === 'completed') {
          removeBackfillCheckpoint(bfKey);
        }
        for (const hub of hubs) {
          hub.broadcastBackfill(finalMeta);
        }
        return { finalMeta, bars };
      } finally {
        if (backfillJobs.get(bfKey) === job) {
          backfillJobs.delete(bfKey);
        }
        if (backfillControllers.get(bfKey) === controller) {
          backfillControllers.delete(bfKey);
        }
        if (enableWatchlistPrefill && firstInteractiveServed && !prefillTimer && !prefillAbortController && backfillControllers.size === 0) {
          scheduleWatchlistPrefill(PREFILL_RESUME_DELAY_MS);
        }
      }
    })();

    return attachCallerToJob(job, interval, ctx?.signal);
  };

  // Lower-timeframe klines for the on-screen estimated footprint. Pass-through only: never cached with ticks.
  methods['footprint.klines'] = async (params, ctx) => {
    const { market, symbol, from, to, step } = params ?? {};
    assertInstrument(market, symbol);
    const fromSec = Number(from);
    const toSec = Number(to);
    if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || fromSec < 0 || fromSec >= toSec) {
      throw engineError('INVALID_ARGUMENT', '요청 범위를 확인하세요.');
    }
    return footprintKlines.fetchKlines({ market, symbol, from: fromSec, to: toSec, step, signal: combineSignals(ctx?.signal) });
  };

  methods['footprint.reaggregate'] = async (params) => {
    const {
      market,
      symbol,
      interval = '1m',
      nextInterval = interval,
      rowSize,
      tickSize,
      rowTicks,
      targetRows,
    } = params ?? {};
    assertInstrument(market, symbol);
    if (typeof interval !== 'string' || !timeframe(interval)) {
      throw engineError('INVALID_ARGUMENT', '시간 간격을 확인하세요.');
    }
    if (typeof nextInterval !== 'string' || !timeframe(nextInterval)) {
      throw engineError('INVALID_ARGUMENT', '변경할 시간 간격을 확인하세요.');
    }
    const hubs = findFootprintHubs(market, symbol, interval);
    if (!hubs.length) {
      throw engineError('INVALID_ARGUMENT', '활성화된 풋프린트 허브가 없습니다.');
    }
    const rowOpts = {};
    if (Number.isFinite(Number(rowSize)) && Number(rowSize) > 0) rowOpts.rowSize = Number(rowSize);
    if (Number.isFinite(Number(tickSize)) && Number(tickSize) > 0) rowOpts.tickSize = Number(tickSize);
    if (Number.isFinite(Number(rowTicks)) && Number(rowTicks) >= 1) rowOpts.rowTicks = Number(rowTicks);
    if (Number.isFinite(Number(targetRows)) && Number(targetRows) >= 1) rowOpts.targetRows = Number(targetRows);

    const hub = hubs[0];
    if (Object.keys(rowOpts).length > 0 && hub.hasTrimmedTicks?.() && typeof tradeBackfill.readCachedTicks === 'function') {
      const existingBars = hub.getBars?.() ?? [];
      if (existingBars.length > 0) {
        const tfSec = timeframe(interval)?.seconds ?? 60;
        const cFromMs = existingBars[0].time * 1000;
        const cToMs = (existingBars.at(-1).time + tfSec) * 1000;
        try {
          const cached = await tradeBackfill.readCachedTicks({ market, symbol, from: cFromMs, to: cToMs, retainTicks: true });
          if (Array.isArray(cached?.ticks) && cached.ticks.length > 0) {
            await hub.mergeBackfillTicksAsync(cached.ticks, { preservePartialTimes: true });
          }
        } catch {}
      }
    }

    const bars = hub.reaggregate(nextInterval, rowOpts);
    return {
      bars,
      interval: nextInterval,
      ...(bars.length ? { coverage: { from: bars[0].time, to: bars.at(-1).time, count: bars.length } } : {}),
    };
  };

  methods['backfill.cancel'] = async (params) => {
    const { market, symbol } = params ?? {};
    assertInstrument(market, symbol);
    const bfKey = `${market}:${symbol}`;
    removeBackfillCheckpoint(bfKey);
    const controller = backfillControllers.get(bfKey);
    if (controller) {
      backfillJobs.delete(bfKey);
      backfillControllers.delete(bfKey);
      controller.abort();
      for (const hub of findFootprintHubs(market, symbol)) {
        hub.broadcastBackfill({
          state: 'cancelled',
          phase: 'cancelled',
          rateLimited: false,
          retryAfterMs: 0,
          etaMs: 0,
          remainingMs: 0,
          reason: '',
        });
      }
      return { cancelled: true };
    }
    return { cancelled: false };
  };

  methods['backfill.checkpoints'] = async () => {
    const all = readBackfillCheckpoints();
    return { checkpoints: Object.values(all) };
  };

  methods['backfill.resume'] = async (params, ctx) => {
    const { market, symbol } = params ?? {};
    const all = readBackfillCheckpoints();
    if (market && symbol) {
      assertInstrument(market, symbol);
      const cp = all[`${market}:${symbol}`];
      if (!cp) return { resumed: false, checkpoints: [] };
      const res = await methods['footprint.backfill']({
        market: cp.market,
        symbol: cp.symbol,
        interval: cp.interval ?? '1m',
        from: cp.fromMs,
        to: cp.toMs,
        ...(Number.isFinite(cp.visibleFromMs) ? { visibleFrom: cp.visibleFromMs } : {}),
        ...(Number.isFinite(cp.visibleToMs) ? { visibleTo: cp.visibleToMs } : {}),
      }, ctx);
      return { resumed: true, result: res };
    }
    const entries = Object.values(all);
    if (!entries.length) return { resumed: false, count: 0 };
    const results = [];
    for (const cp of entries) {
      const res = await methods['footprint.backfill']({
        market: cp.market,
        symbol: cp.symbol,
        interval: cp.interval ?? '1m',
        from: cp.fromMs,
        to: cp.toMs,
        ...(Number.isFinite(cp.visibleFromMs) ? { visibleFrom: cp.visibleFromMs } : {}),
        ...(Number.isFinite(cp.visibleToMs) ? { visibleTo: cp.visibleToMs } : {}),
      }, ctx);
      results.push({ market: cp.market, symbol: cp.symbol, state: res?.state ?? 'completed' });
    }
    return { resumed: true, count: results.length, results };
  };

  function resolveTradeTimeMs(tick, fallback = Date.now()) {
    if (Number.isFinite(tick?.t)) return tick.t;
    if (Number.isFinite(Number(tick?.time))) {
      const num = Number(tick.time);
      return num < 1e12 ? num * 1000 : num;
    }
    return fallback;
  }

  methods['heatmap.history'] = async (params, ctx) => {
    const { market, symbol, from, to, maxColumns = 1600, bucket: requestedBucket, maxDurationMs } = params ?? {};
    assertInstrument(market, symbol);
    const fromMs = toEpochMs(from);
    const toMs = toEpochMs(to);
    if ((from !== undefined && from !== null && !Number.isFinite(fromMs))
        || (to !== undefined && to !== null && !Number.isFinite(toMs))
        || (fromMs !== undefined && toMs !== undefined && fromMs > toMs)) {
      throw engineError('INVALID_ARGUMENT', '요청 범위를 확인하세요.');
    }
    const limit = Number(maxColumns);
    if (!Number.isFinite(limit) || limit < 1) {
      throw engineError('INVALID_ARGUMENT', '최대 컬럼 수를 확인하세요.');
    }
    const maxCols = Math.min(MAX_HEATMAP_COLUMNS, Math.floor(limit));
    let bucket;
    if (requestedBucket !== undefined && requestedBucket !== null) {
      bucket = Number(requestedBucket);
      if (!Number.isFinite(bucket) || bucket <= 0) {
        throw engineError('INVALID_ARGUMENT', '호가 단위를 확인하세요.');
      }
    }

    heatmapWatchlist.touchSymbol(market, symbol);

    const bubbleAgg = createTradeBubbleAggregator({
      priceStepFn: px => priceStep(market, px),
    });

    const hasBoundedRange = fromMs !== undefined && toMs !== undefined && toMs > fromMs;
    const slotMs = hasBoundedRange
      ? Math.max(1000, Math.floor((toMs - fromMs) / maxCols))
      : 0;
    const slottedDepth = slotMs > 0 ? new Map() : null;
    const unslottedDepth = slotMs > 0 ? null : [];
    const historyBudgetMs = Number.isFinite(Number(maxDurationMs)) && Number(maxDurationMs) > 0
      ? Number(maxDurationMs)
      : 4500;

    const pushDepthCandidate = rec => {
      if (rec.kind === 'column' && Number(rec.bucket) > 0 && Number.isFinite(Number(rec.kb)) && rec.v) {
        const entry = {
          kind: 'column',
          t: rec.t,
          bucket: Number(rec.bucket),
          kb: Number(rec.kb),
          v: rec.v,
          mid: rec.mid,
          bestBid: rec.bestBid,
          bestAsk: rec.bestAsk,
          ...(rec.far !== undefined ? { far: rec.far } : {}),
        };
        if (slottedDepth) {
          const slot = Math.floor(rec.t / slotMs);
          const prev = slottedDepth.get(slot);
          if (!prev || entry.t >= prev.t) slottedDepth.set(slot, entry);
        } else {
          unslottedDepth.push(entry);
        }
        return;
      }
      const bids = normalizeBookLevels(rec.bids);
      const asks = normalizeBookLevels(rec.asks);
      if (!(bids[0]?.[0] > 0 && asks[0]?.[0] > 0)) return;
      const entry = {
        kind: 'snapshot',
        t: rec.t,
        bids,
        asks,
        ...(rec.far !== undefined ? { far: rec.far } : {}),
      };
      if (slottedDepth) {
        const slot = Math.floor(rec.t / slotMs);
        const prev = slottedDepth.get(slot);
        if (!prev || entry.t >= prev.t) slottedDepth.set(slot, entry);
      } else {
        unslottedDepth.push(entry);
      }
    };

    const streamRes = typeof tickRecorder.streamRecords === 'function'
      ? await tickRecorder.streamRecords({
          market,
          symbol,
          ...(fromMs !== undefined ? { from: fromMs } : {}),
          ...(toMs !== undefined ? { to: toMs } : {}),
          signal: combineSignals(ctx?.signal),
          maxDurationMs: historyBudgetMs,
          // 시간 예산이 모자라면 오래된 쪽이 빠지도록 최신 파일부터 읽는다.
          // depthSlotMs 는 칸당 마지막 호가(최대 t)만 JSON.parse 해 시간 예산 안에 더 긴 이력을 불러온다.
          newestFirst: true,
          depthSlotMs: slotMs,
          onRecord: rec => {
            if (!rec) return;
            if (rec.type === 'trade') {
              bubbleAgg.addTrade({
                t: resolveTradeTimeMs(rec),
                price: rec.px ?? rec.price,
                qty: rec.qty ?? rec.size ?? rec.ltq,
                side: rec.side,
              });
              return;
            }
            if (rec.type === 'depth') {
              pushDepthCandidate(rec);
            }
          },
        })
      : (() => {
          const records = tickRecorder.readRecords({
            market,
            symbol,
            ...(fromMs !== undefined ? { from: fromMs } : {}),
            ...(toMs !== undefined ? { to: toMs } : {}),
          });
          for (const rec of records) {
            if (!rec) continue;
            if (rec.type === 'trade') {
              bubbleAgg.addTrade({
                t: resolveTradeTimeMs(rec),
                price: rec.px ?? rec.price,
                qty: rec.qty ?? rec.size ?? rec.ltq,
                side: rec.side,
              });
            } else if (rec.type === 'depth') {
              pushDepthCandidate(rec);
            }
          }
          return { partial: false, partialReason: null, errors: [] };
        })();

    const validRecords = slottedDepth
      ? [...slottedDepth.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r)
      : unslottedDepth.sort((a, b) => a.t - b.t);

    if (!validRecords.length && !streamRes.partial) {
      try {
        const localEntry = localOrderbooks.get(`${market}:${symbol}`);
        const localSnap = localEntry?.book.getSnapshot({ rangePct: 0.10 });
        const localBids = normalizeBookLevels(localSnap?.bids);
        const localAsks = normalizeBookLevels(localSnap?.asks);
        if (localSnap?.synced && localBids[0]?.[0] > 0 && localAsks[0]?.[0] > 0) {
          const t = Number.isFinite(localSnap?.t) ? localSnap.t : Date.now();
          tickRecorder.recordDepth(market, symbol, {
            kind: 'snapshot',
            bids: localBids,
            asks: localAsks,
            t,
          });
          validRecords.push({ kind: 'snapshot', t, bids: localBids, asks: localAsks });
        } else if (depthRecorder) {
          const snap = await depthRecorder.touchAndSnapshot(market, symbol, { signal: shutdownController.signal });
          if (snap?.kind === 'column' && snap.v && snap.bucket > 0) {
            validRecords.push(snap);
          } else {
            const bids = normalizeBookLevels(snap?.bids);
            const asks = normalizeBookLevels(snap?.asks);
            const t = Number.isFinite(snap?.t) ? snap.t : Date.now();
            if (bids[0]?.[0] > 0 && asks[0]?.[0] > 0) {
              validRecords.push({ kind: 'snapshot', t, bids, asks, ...(snap?.far ? { far: snap.far } : {}) });
            }
          }
        } else {
          const book = await sharedPublicBook(market, symbol, {
            signal: shutdownController.signal,
            levels: 1000,
          });
          const bids = normalizeBookLevels(book?.bids);
          const asks = normalizeBookLevels(book?.asks);
          const t = Number.isFinite(book?.observedAt)
            ? book.observedAt
            : (Number.isFinite(book?.t) ? book.t : Date.now());
          if (bids[0]?.[0] > 0 && asks[0]?.[0] > 0) {
            tickRecorder.recordDepth(market, symbol, {
              kind: 'snapshot',
              bids,
              asks,
              t,
            });
            validRecords.push({ kind: 'snapshot', t, bids, asks });
          }
        }
      } catch (err) {
        log('warn', 'heatmap-history', `${market}:${symbol} ${err?.message ?? err}`);
      }
    }

    const bubbles = bubbleAgg.getRecentBubbles();
    const cvd = bubbleAgg.getCvdSeries();
    const partialMeta = streamRes.partial
      ? {
          partial: true,
          partialReason: streamRes.partialReason || '이력 읽기 실패',
          ...(Array.isArray(streamRes.errors) && streamRes.errors.length > 0 ? { readErrors: streamRes.errors } : {}),
        }
      : {};

    if (!validRecords.length) {
      return {
        market,
        symbol,
        columns: [],
        bucket: bucket ?? null,
        coverage: { from: null, to: null, count: 0 },
        bubbles,
        cvd,
        snapshot: null,
        ...partialMeta,
      };
    }

    if (!bucket) {
      const first = validRecords[0];
      if (first.kind === 'column' && Number(first.bucket) > 0) {
        bucket = Number(first.bucket);
      } else {
        const firstMid = (first.bids[0][0] + first.asks[0][0]) / 2;
        const steps = [first.bids, first.asks]
          .flatMap(side => side.slice(1, 10).map(([p], i) => Math.abs(p - side[i][0])))
          .filter(p => p > 0);
        const rawStep = steps.length
          ? Number(Math.min(...steps).toPrecision(8))
          : priceStep(market, firstMid);
        bucket = resolveHeatmapBucket(firstMid, rawStep, {
          minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
          nearLevels: 140,
        });
      }
    }

    let sampled = validRecords;
    if (validRecords.length > maxCols) {
      if (maxCols === 1) {
        sampled = [validRecords[validRecords.length - 1]];
      } else {
        sampled = [];
        const step = (validRecords.length - 1) / (maxCols - 1);
        for (let i = 0; i < maxCols; i++) {
          sampled.push(validRecords[Math.round(i * step)]);
        }
      }
    }

    const columns = sampled.map((rec, seq) => {
      if (rec.kind === 'column') {
        return columnRecordToWideColumn(rec, seq);
      }
      return buildWideDepthColumn({
        bids: rec.bids,
        asks: rec.asks,
        far: rec.far ?? null,
        t: rec.t,
        seq,
        bucket,
        nearLevels: 140,
        minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
        farStepMult: 5,
        farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
        maxDistanceRatio: 0.15,
        coverNearGap: true,
      });
    }).filter(Boolean);

    const latest = validRecords[validRecords.length - 1];
    const snapshot = latest.kind === 'column'
      ? (depthRecorder?.getLatestRawSnapshot?.(market, symbol) ?? null)
      : {
          bids: latest.bids,
          asks: latest.asks,
          t: latest.t,
        };
    if (columns.length > 0) {
      if (snapshot) columns[columns.length - 1].snapshot = snapshot;
      if (bubbles.length > 0) columns[columns.length - 1].bubbles = bubbles;
    }

    return {
      market,
      symbol,
      columns,
      bucket,
      coverage: {
        from: columns[0].observed,
        to: columns.at(-1).observed,
        count: columns.length,
      },
      bubbles,
      cvd,
      snapshot,
      ...partialMeta,
    };
  };

  function extractHttpStatus(error) {
    if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) {
      return error.status;
    }
    const msg = typeof error?.message === 'string' ? error.message : '';
    const httpMatch = msg.match(/\bHTTP\s+(\d{3})\b/i) || msg.match(/\((429|418|5\d{2})\)/);
    if (httpMatch) {
      const code = Number(httpMatch[1]);
      if (Number.isInteger(code) && code >= 100 && code <= 599) return code;
    }
    return undefined;
  }

  function normalizeError(error, method, signal) {
    if (signal?.aborted || error?.name === 'AbortError') {
      return engineError('ABORTED', '요청이 취소되었습니다.');
    }
    if (error?.code && Object.hasOwn(defaultErrorStatus, error.code)) return error;
    const httpStatus = extractHttpStatus(error);
    const retryAfterMs = Number.isFinite(error?.retryAfterMs) && error.retryAfterMs >= 0
      ? error.retryAfterMs
      : undefined;
    if (httpStatus === 400) return engineError('INVALID_ARGUMENT', error.message, { status: 400 });
    if (httpStatus === 401) {
      return engineError('UPSTREAM_ERROR', 'API 키 인증에 실패했습니다 (401). 키와 시크릿을 확인하세요.', { retryable: false, status: 401 });
    }
    if (httpStatus === 403) {
      return engineError('UPSTREAM_ERROR', 'API 접근 권한이 없습니다 (403). 구독 등급과 권한을 확인하세요.', { retryable: false, status: 403 });
    }
    if (httpStatus === 409) return engineError('CONFLICT', error.message, { status: 409 });
    if (method.startsWith('alerts.') || method.startsWith('orderHistory.') || method.startsWith('storage.')) {
      return engineError('INVALID_ARGUMENT', error?.message || '요청을 확인하세요.', { status: httpStatus ?? 400 });
    }
    if (method === 'ranks.get') {
      return engineError('INTERNAL', error?.message || '시가총액 순위를 읽지 못했습니다.', { status: httpStatus ?? 500 });
    }
    if (httpStatus === 429) {
      const sec = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0;
      const msg = sec > 0
        ? `거래소 요청 한도를 초과했습니다 (429). 약 ${sec}초 후 다시 시도하세요.`
        : '거래소 요청 한도를 초과했습니다 (429). 잠시 후 다시 시도하세요.';
      return engineError('UPSTREAM_ERROR', msg, { retryable: true, status: 429, retryAfterMs });
    }
    if (httpStatus === 418) {
      const sec = retryAfterMs > 0 ? Math.max(1, Math.ceil(retryAfterMs / 1000)) : 0;
      const msg = sec > 0
        ? `거래소 요청 제한으로 일시 차단되었습니다 (418). 약 ${sec}초 후 다시 시도하세요.`
        : '거래소 요청 제한으로 일시 차단되었습니다 (418). 잠시 후 다시 시도하세요.';
      return engineError('UPSTREAM_ERROR', msg, { retryable: false, status: 418, retryAfterMs });
    }
    if (httpStatus >= 500 && httpStatus <= 599) {
      return engineError(
        'UPSTREAM_ERROR',
        `거래소 서버에 일시적인 오류가 발생했습니다 (${httpStatus}). 잠시 후 다시 시도하세요.`,
        { retryable: true, status: httpStatus },
      );
    }
    const rawMsg = typeof error?.message === 'string'
      ? error.message.replace(/\r?\n\s*at\s+[\s\S]*$/, '').trim()
      : '';
    const errCode = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
    if (
      errCode === 'ENOSPC'
      || errCode === 'EDQUOT'
      || errCode === 'SQLITE_FULL'
      || /\b(?:ENOSPC|EDQUOT|SQLITE_FULL)\b|no space left on device|database or disk is full/i.test(rawMsg)
    ) {
      return engineError(
        'INTERNAL',
        '저장 공간이 부족합니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하거나 디스크 공간을 확보하세요.',
        { retryable: false, status: 507 },
      );
    }
    if (error?.name === 'TimeoutError' || /timeout|timed out|ETIMEDOUT/i.test(rawMsg)) {
      return engineError(
        'UPSTREAM_ERROR',
        '거래소 응답 시간이 초과되었습니다. 네트워크 상태를 확인하고 잠시 후 다시 시도하세요.',
        { retryable: true, status: 504 },
      );
    }
    if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network/i.test(rawMsg)) {
      return engineError(
        'UPSTREAM_ERROR',
        '네트워크 연결이 끊어졌거나 불안정합니다. 연결 상태를 확인하세요.',
        { retryable: true, status: 503 },
      );
    }
    return engineError('UPSTREAM_ERROR', rawMsg || '시세 조회 중 오류가 발생했습니다.', {
      retryable: true,
      status: httpStatus ?? 502,
    });
  }

  const INTERACTIVE_METHODS = new Set([
    'bars.get',
    'prints.get',
    'depth.snapshot',
    'screener.page',
    'heatmap.history',
    'ranks.get',
    'search.all',
    'search.symbols',
    'search.screener',
  ]);

  async function call(method, params = {}, ctx = {}) {
    if (closed) throw engineError('UNAVAILABLE', '엔진이 종료되었습니다.');
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) {
      throw engineError('INVALID_ARGUMENT', '지원하지 않는 요청입니다.');
    }
    const signal = ctx?.signal;
    if (signal?.aborted) throw engineError('ABORTED', '요청이 취소되었습니다.');
    const isInteractive = INTERACTIVE_METHODS.has(method);
    if (isInteractive) {
      interactiveInFlight += 1;
    }
    try {
      return await runWithSignal(() => methods[method](params ?? {}, ctx), signal);
    } catch (error) {
      const normalized = normalizeError(error, method, signal);
      if (normalized.code === 'INTERNAL' || normalized.code === 'UPSTREAM_ERROR') {
        log('warn', method, normalized.message);
      }
      throw normalized;
    } finally {
      if (isInteractive) {
        interactiveInFlight = Math.max(0, interactiveInFlight - 1);
        firstInteractiveServed = true;
        if (enableWatchlistPrefill && !prefillTimer && !prefillAbortController && backfillControllers.size === 0) {
          scheduleWatchlistPrefill(PREFILL_DELAY_MS);
        }
      }
    }
  }

  const channels = Object.create(null);
  const tradeBatchMs = 50;
  const maxInFlight = 4;
  const maxQueuedTrades = 2000;
  const depthThrottleMs = 250;
  const wsClosingState = WebSocketImpl?.CLOSING ?? 2;

  function createTradesHub(hubKey, market, symbol) {
    const crypto = markets[market].group === 'crypto';
    const s = getSecrets();
    const alpacaFeed = s.alpacaFeed;
    const endpoint = {
      crypto: 'wss://fstream.binance.com/market/ws/' + encodeURIComponent(symbol.toLowerCase()) + '@aggTrade',
      spot: 'wss://stream.binance.com:9443/ws/' + encodeURIComponent(symbol.toLowerCase()) + '@aggTrade',
      upbit: 'wss://api.upbit.com/websocket/v1',
      kr: 'wss://api.kiwoom.com:10000/api/dostk/websocket',
      us: 'wss://stream.data.alpaca.markets/v2/' + alpacaFeed,
    }[market];

    const hub = {
      subscribers: new Set(),
      closed: false,
      isOpen: false,
      lastStatus: null,
      lastDepth: null,
    };
    const hubController = new AbortController();
    let socket;
    let detachSocketListeners = null;
    let tradeBatch = [];
    let batchTimer = null;
    let depthPending = null;
    let depthTimer = null;
    let lastDepthSentAt = 0;

    function cleanup() {
      if (batchTimer) {
        clearTimeout(batchTimer);
        batchTimer = null;
      }
      if (depthTimer) {
        clearTimeout(depthTimer);
        depthTimer = null;
      }
      tradeBatch = [];
      depthPending = null;
      if (detachSocketListeners) {
        try { detachSocketListeners(); } catch {}
        detachSocketListeners = null;
      }
      if (tradeHubs.get(hubKey) === hub) tradeHubs.delete(hubKey);
      hubController.abort();
      if (socket && socket.readyState < wsClosingState) {
        try { socket.close(); } catch {}
      }
    }

    function broadcast(event) {
      if (hub.closed) return;
      for (const sub of [...hub.subscribers]) sub.deliver(event);
    }

    function flushTradeBatch() {
      batchTimer = null;
      if (hub.closed || !tradeBatch.length) return;
      const items = tradeBatch;
      tradeBatch = [];
      if (isTickWatched(market, symbol)) {
        try {
          for (const tick of items) {
            tickRecorder.recordTrade(market, symbol, { ...tick, sideSrc: tick.side ? 'exchange' : 'inferred' });
          }
        } catch {}
      }
      for (const sub of [...hub.subscribers]) sub.enqueueTrades(items);
    }

    hub.destroy = () => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
    };

    hub.emitClose = (reason, recoverable, { retryAfterMs } = {}) => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
      const closeEvent = {
        type: 'close',
        reason,
        recoverable,
        ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}),
      };
      for (const sub of [...hub.subscribers]) {
        sub.deliver(closeEvent);
        sub.dispose();
      }
    };

    hub.addSubscriber = listener => {
      const sub = {
        closed: false,
        seq: 0,
        unackedTradeSeqs: [],
        queuedTrades: [],
        droppedCount: 0,
        resyncRequired: false,
        deliver(event) {
          if (sub.closed) return;
          sub.seq += 1;
          if (event.type === 'trades') sub.unackedTradeSeqs.push(sub.seq);
          try { listener(event); } catch {}
        },
        flushTrades() {
          if (sub.closed || !sub.queuedTrades.length) return;
          if (sub.unackedTradeSeqs.length >= maxInFlight) return;
          const items = sub.queuedTrades;
          sub.queuedTrades = [];
          const event = { type: 'trades', items };
          if (sub.resyncRequired) {
            event.dropped = sub.droppedCount;
            event.resyncRequired = true;
            sub.droppedCount = 0;
            sub.resyncRequired = false;
          }
          sub.deliver(event);
        },
        enqueueTrades(items) {
          if (sub.closed) return;
          if (sub.unackedTradeSeqs.length < maxInFlight && !sub.queuedTrades.length) {
            sub.deliver({ type: 'trades', items });
            return;
          }
          for (const item of items) sub.queuedTrades.push(item);
          if (sub.queuedTrades.length > maxQueuedTrades) {
            const overflow = sub.queuedTrades.length - maxQueuedTrades;
            sub.queuedTrades.splice(0, overflow);
            sub.droppedCount += overflow;
            sub.resyncRequired = true;
          }
          sub.flushTrades();
        },
        dispose() {
          if (sub.closed) return;
          sub.closed = true;
          sub.queuedTrades = [];
          sub.unackedTradeSeqs = [];
          activeSubs.delete(sub.handle);
          hub.subscribers.delete(sub);
        },
      };
      sub.handle = {
        ack(seq) {
          if (sub.closed) return;
          if (seq === undefined || seq === null) {
            if (sub.unackedTradeSeqs.length) sub.unackedTradeSeqs.shift();
          } else {
            const num = Number(seq);
            if (!Number.isFinite(num)) return;
            while (sub.unackedTradeSeqs.length && sub.unackedTradeSeqs[0] <= num) {
              sub.unackedTradeSeqs.shift();
            }
          }
          sub.flushTrades();
        },
        close() {
          if (sub.closed) return;
          sub.dispose();
          if (hub.subscribers.size === 0) hub.destroy();
        },
      };
      hub.subscribers.add(sub);
      activeSubs.add(sub.handle);
      if (hub.isOpen) {
        queueMicrotask(() => {
          if (sub.closed || hub.closed) return;
          sub.deliver({ type: 'open' });
          if (hub.lastStatus && !sub.closed) sub.deliver(hub.lastStatus);
          if (hub.lastDepth && !sub.closed) sub.deliver(hub.lastDepth);
        });
      }
      return sub.handle;
    };

    void (async () => {
      let credentials = null;
      const hadCachedToken = market === 'kr' && Boolean(tokenCache && Date.now() < tokenCache.until);
      try {
        if (market === 'kr') credentials = await kiwoomToken(combineSignals(hubController.signal));
        else if (market === 'us') credentials = alpacaHeaders();
      } catch (error) {
        if (!hub.closed) {
          const retryable = Boolean(error?.retryable);
          const status = { type: 'status', message: error.message, level: retryable ? 'warn' : 'error' };
          hub.lastStatus = status;
          broadcast(status);
          hub.emitClose(error.message, retryable, { retryAfterMs: error?.retryAfterMs });
        }
        return;
      }
      if (hub.closed || shutdownController.signal.aborted) return;

      socket = new WebSocketImpl(endpoint);
      socket.binaryType = 'arraybuffer';
      let bid;
      let ask;
      const sendSocket = value => socket.send(JSON.stringify(value));
      const emitStatus = (message, level) => {
        const status = { type: 'status', message, level };
        hub.lastStatus = status;
        broadcast(status);
      };
      const ready = () => {
        if (!hub.isOpen) {
          hub.isOpen = true;
          broadcast({ type: 'open' });
        }
        emitStatus(
          market === 'us'
            ? 'Alpaca ' + alpacaFeed.toUpperCase() + ' · 매수·매도 방향 추정'
            : (crypto ? markets[market].name : '키움') + ' · 실시간 체결',
          'info'
        );
      };
      const trade = ({ time, price, qty, side, id }) => {
        if (hub.closed) return;
        if (Number.isFinite(time) && Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0) {
          tradeBatch.push({ time, price, qty, side, bid, ask, id });
          if (!batchTimer) {
            batchTimer = setTimeout(flushTradeBatch, tradeBatchMs);
          }
        }
      };
      const pushDepth = (bids, asks) => {
        if (hub.closed) return;
        const event = { type: 'depth', bids, asks };
        hub.lastDepth = event;
        const now = Date.now();
        const elapsed = now - lastDepthSentAt;
        if (!depthTimer && elapsed >= depthThrottleMs) {
          lastDepthSentAt = now;
          broadcast(event);
        } else {
          depthPending = event;
          if (!depthTimer) {
            depthTimer = setTimeout(() => {
              depthTimer = null;
              if (hub.closed || !depthPending) return;
              const pending = depthPending;
              depthPending = null;
              lastDepthSentAt = Date.now();
              broadcast(pending);
            }, Math.max(0, depthThrottleMs - elapsed));
          }
        }
      };

      const onSocketOpen = () => {
        if (hub.closed) {
          if (socket.readyState < wsClosingState) {
            try { socket.close(); } catch {}
          }
          return;
        }
        if (crypto) {
          hub.isOpen = true;
          broadcast({ type: 'open' });
        }
        if (market === 'kr') sendSocket({ trnm: 'LOGIN', token: credentials });
        if (market === 'us') sendSocket({ action: 'auth', key: credentials['APCA-API-KEY-ID'], secret: credentials['APCA-API-SECRET-KEY'] });
        if (market === 'upbit') sendSocket([{ ticket: 'market-desk-' + Date.now() }, { type: 'trade', codes: [symbol], isOnlyRealtime: true }]);
        if (crypto) ready();
      };
      const onSocketMessage = ({ data }) => {
        if (hub.closed) return;
        let message;
        try {
          const raw = typeof data === 'string' ? data : Buffer.from(data).toString();
          message = market === 'upbit' ? parseUpbit(raw) : JSON.parse(raw);
        } catch { return; }
        if (crypto) {
          if (message.e === 'aggTrade') trade({ time: message.T / 1000, price: +message.p, qty: +message.q, side: message.m ? 'bid' : 'ask', id: message.a });
          if (message.type === 'trade') trade({ time: message.trade_timestamp / 1000, price: message.trade_price, qty: message.trade_volume, side: message.ask_bid === 'BID' ? 'ask' : 'bid', id: message.sequential_id });
          return;
        }
        if (market === 'kr') {
          if (message.trnm === 'PING') sendSocket(message);
          if (message.trnm === 'LOGIN' && message.return_code === 0) {
            sendSocket({ trnm: 'REG', grp_no: '1', refresh: '1', data: [{ item: [symbol], type: ['0B', '0D'] }] });
          }
          if (message.trnm === 'REG' && message.return_code === 0) ready();
          if (message.return_code && message.return_code !== 0) {
            const info = classifyKiwoomPayloadError(message.return_code, message.return_msg, '키움 연결 오류');
            if (info.kind === 'rate_limit') {
              emitStatus(info.message, 'warn');
              hub.emitClose(info.message, true, { retryAfterMs: info.retryAfterMs });
              return;
            }
            if (info.kind === 'expired_token') {
              invalidateKiwoomToken(credentials);
              if (hadCachedToken) {
                const retryMsg = '키움 토큰이 만료되어 재발급 후 다시 연결합니다.';
                emitStatus(retryMsg, 'warn');
                hub.emitClose(retryMsg, true, { retryAfterMs: 1000 });
                return;
              }
              emitStatus(info.message, 'error');
              hub.emitClose(info.message, false);
              return;
            }
            if (info.kind === 'auth' || message.trnm === 'LOGIN') {
              invalidateKiwoomToken(credentials);
            }
            emitStatus(info.message, 'error');
            hub.emitClose(info.message, false);
            return;
          }
          for (const event of message.data ?? []) {
            const fields = event.values;
            if (event.type === '0D' && fields) {
              const levels = (priceId, quantityId) => Array.from({ length: 10 }, (_, index) =>
                [Math.abs(+fields[priceId + index]), Math.abs(+fields[quantityId + index])])
                .filter(([price, qty]) => price > 0 && qty > 0);
              const bids = levels(51, 71);
              const asks = levels(41, 61);
              pushDepth(bids, asks);
              if (isTickWatched(market, symbol)) {
                try {
                  tickRecorder.recordDepth(market, symbol, { bids, asks, kind: 'snapshot' });
                } catch {}
              }
            }
            if (event.type !== '0B' || !fields?.['20']) continue;
            const rawSize = String(fields['15'] ?? '').trim();
            const size = +rawSize;
            const side = rawSize.startsWith('-') ? 'bid' : rawSize.startsWith('+') ? 'ask' : undefined;
            trade({ time: koreaTime(koreaDay(new Date()), fields['20']), price: Math.abs(+fields['10']), qty: Math.abs(size), side });
          }
          return;
        }
        for (const event of Array.isArray(message) ? message : []) {
          if (event.T === 'success' && event.msg === 'authenticated') sendSocket({ action: 'subscribe', trades: [symbol], quotes: [symbol] });
          if (event.T === 'subscription') ready();
          if (event.T === 'error') {
            const code = Number(event.code);
            const detail = typeof event.msg === 'string' ? event.msg.trim() : '';
            if (code === 403 && /already authenticated/i.test(detail)) continue;
            if (code === 401 || code === 402 || /auth failed|not authenticated|unauthorized|invalid.*key/i.test(detail)) {
              const msg = `Alpaca 인증 실패 (${event.code ?? '402'}) · API 키와 시크릿을 확인하세요.`;
              emitStatus(msg, 'error');
              hub.emitClose(msg, false);
              return;
            }
            if (code === 408 || code === 409 || code === 410 || code === 403 || /subscription|entitlement|permission|forbidden|sip/i.test(detail)) {
              const msg = `Alpaca ${alpacaFeed.toUpperCase()} 권한 오류 (${event.code ?? '409'}) · 구독 등급과 피드 설정을 확인하세요.`;
              emitStatus(msg, 'error');
              hub.emitClose(msg, false);
              return;
            }
            if (code === 405 || code === 406 || /connection limit|symbol limit/i.test(detail)) {
              const msg = `Alpaca 연결·종목 한도 초과 (${event.code ?? '406'}) · 다른 연결을 닫고 다시 시도하세요.`;
              emitStatus(msg, 'error');
              hub.emitClose(msg, false);
              return;
            }
            if (code === 429 || /rate.?limit|too.?many/i.test(detail)) {
              const msg = `Alpaca 호출 제한 초과 (${event.code ?? '429'}) · 잠시 후 다시 연결합니다.`;
              emitStatus(msg, 'warn');
              hub.emitClose(msg, true, { retryAfterMs: 10000 });
              return;
            }
            const msg = `Alpaca 연결 오류 (${event.code ?? 'error'})${detail ? ' · ' + detail : ''}`;
            emitStatus(msg, 'error');
            if (!hub.isOpen) {
              hub.emitClose(msg, false);
              return;
            }
          }
          if (event.T === 'q') { bid = event.bp; ask = event.ap; }
          if (event.T === 't') trade({ time: Date.parse(event.t) / 1000, price: event.p, qty: event.s });
        }
      };
      const onSocketError = errEv => {
        if (hub.closed) return;
        const errText = String(errEv?.message ?? errEv?.error?.message ?? '');
        if (!crypto && /401|403|unauthoriz|forbidden/i.test(errText)) {
          const provider = market === 'kr' ? '키움' : 'Alpaca';
          const msg = `${provider} 인증·권한 오류 · API 키와 권한을 확인하세요.`;
          emitStatus(msg, 'error');
          hub.emitClose(msg, false);
          return;
        }
        if (!crypto && /429|rate.?limit|too.?many/i.test(errText)) {
          const provider = market === 'kr' ? '키움' : 'Alpaca';
          const msg = `${provider} 호출 제한 초과 (429) · 잠시 후 다시 연결합니다.`;
          emitStatus(msg, 'warn');
          hub.emitClose(msg, true, { retryAfterMs: 10000 });
          return;
        }
        emitStatus(`${markets[market].name} (${symbol}) 연결 오류 · 재연결 대기`, 'error');
      };
      const onSocketClose = ev => {
        if (hub.closed) return;
        flushTradeBatch();
        const reason = ev?.reason || (ev?.code && ev.code !== 1000 ? `closed:${ev.code}` : 'closed');
        hub.emitClose(reason, true);
      };
      socket.addEventListener('open', onSocketOpen);
      socket.addEventListener('message', onSocketMessage);
      socket.addEventListener('error', onSocketError);
      socket.addEventListener('close', onSocketClose);
      detachSocketListeners = () => {
        socket.removeEventListener?.('open', onSocketOpen);
        socket.removeEventListener?.('message', onSocketMessage);
        socket.removeEventListener?.('error', onSocketError);
        socket.removeEventListener?.('close', onSocketClose);
      };
    })();

    return hub;
  }

  function createDepthHub(hubKey, symbol, key) {
    const hub = {
      subscribers: new Set(),
      closed: false,
      isOpen: false,
      lastSent: null,
    };
    const hubController = new AbortController();
    const socket = connectImpl(13000, 'xnas-itch.lsg.databento.com');
    let latest;
    let timer = null;

    function cleanup() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      latest = undefined;
      if (depthHubs.get(hubKey) === hub) depthHubs.delete(hubKey);
      hubController.abort();
      if (socket && !socket.destroyed) {
        try { socket.destroy(); } catch {}
      }
    }

    function broadcast(event) {
      if (hub.closed) return;
      for (const sub of [...hub.subscribers]) sub.deliver(event);
    }

    hub.destroy = () => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
    };

    hub.emitClose = (reason, recoverable, { retryAfterMs } = {}) => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
      const closeEvent = {
        type: 'close',
        reason,
        recoverable,
        ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}),
      };
      for (const sub of [...hub.subscribers]) {
        sub.deliver(closeEvent);
        sub.dispose();
      }
    };

    const fail = message => {
      if (hub.closed) return;
      const text = String(message || '');
      const isRateOrLimit = /호출.*제한|연결.*제한|429|rate.?limit|too.?many|quota|concurrent|max.*connection|connection.*limit/i.test(text);
      if (isRateOrLimit) {
        broadcast({ type: 'status', message: text, level: 'warn' });
        hub.emitClose(text, true, { retryAfterMs: 10000 });
        return;
      }
      const isAuthOrPermission = /인증 실패|권한|만료|auth|unauthoriz|forbidden|license|entitle|permission|subscription|invalid.*key|expired|api.?key/i.test(text);
      if (isAuthOrPermission) {
        broadcast({ type: 'unavailable', message: text });
        hub.emitClose(text, false);
        return;
      }
      broadcast({ type: 'status', message: text, level: 'error' });
      hub.emitClose(text, true);
    };

    const cloneLevels = levels => (Array.isArray(levels) ? levels.map(level => (Array.isArray(level) ? [...level] : level)) : []);

    readNasdaqBook(socket, symbol, key, book => {
      latest = book;
      if (isTickWatched('us', symbol)) {
        try {
          tickRecorder.recordDepth('us', symbol, { ...book, kind: 'snapshot' });
        } catch {}
      }
    }, fail, {
      signal: combineSignals(hubController.signal),
      onAuthenticated: () => {
        if (hub.closed || hub.isOpen) return;
        hub.isOpen = true;
        broadcast({ type: 'open' });
      },
    });
    timer = setInterval(() => {
      if (hub.closed || !latest) return;
      const bids = cloneLevels(latest.bids);
      const asks = cloneLevels(latest.asks);
      const observedAt = Date.now();
      latest = undefined;
      hub.lastSent = { type: 'depth', bids, asks, observedAt };
      broadcast({ type: 'depth', bids: cloneLevels(bids), asks: cloneLevels(asks), observedAt });
    }, 1500);
    timer.unref?.();
    // 연결 시점에 open 을 알린다(기존 동작). 인증·권한 실패는 뒤이어 unavailable/close 로 전달된다.
    socket.on('connect', () => {
      if (hub.closed || hub.isOpen) return;
      hub.isOpen = true;
      broadcast({ type: 'open' });
    });
    socket.setTimeout?.(35000, () => socket.destroy());
    socket.on('error', () => {
      if (!socket.destroyed) socket.destroy();
    });
    socket.on('close', () => {
      hub.emitClose('closed', true);
    });

    hub.addSubscriber = listener => {
      const sub = {
        closed: false,
        deliver(event) {
          if (sub.closed) return;
          try { listener(event); } catch {}
        },
        dispose() {
          if (sub.closed) return;
          sub.closed = true;
          activeSubs.delete(sub.handle);
          hub.subscribers.delete(sub);
        },
      };
      sub.handle = {
        ack() {},
        close() {
          if (sub.closed) return;
          sub.dispose();
          if (hub.subscribers.size === 0) hub.destroy();
        },
      };
      hub.subscribers.add(sub);
      activeSubs.add(sub.handle);
      if (hub.isOpen) {
        queueMicrotask(() => {
          if (sub.closed || hub.closed) return;
          sub.deliver({ type: 'open' });
          if (hub.lastSent && !sub.closed) sub.deliver(hub.lastSent);
        });
      }
      return sub.handle;
    };

    return hub;
  }

  channels.trades = ({ market, symbol }, listener) => {
    assertInstrument(market, symbol);
    const crypto = markets[market].group === 'crypto';
    if (!crypto && !getAccess()[market]) {
      throw engineError('UNAVAILABLE', '실시간 체결 권한이 없습니다.');
    }
    const hubKey = `trades:${market}:${symbol}`;
    let hub = tradeHubs.get(hubKey);
    if (!hub || hub.closed) {
      hub = createTradesHub(hubKey, market, symbol);
      tradeHubs.set(hubKey, hub);
    }
    return hub.addSubscriber(listener);
  };

  channels.depth = ({ market, symbol }, listener) => {
    assertInstrument(market, symbol);
    if (market !== 'us') {
      throw engineError('INVALID_ARGUMENT', '미국 주식 종목만 실시간 호가 구독을 지원합니다.');
    }
    const key = getSecrets().databentoApiKey;
    if (!key) {
      let subClosed = false;
      const handle = {
        ack() {},
        close() {
          if (subClosed) return;
          subClosed = true;
          activeSubs.delete(handle);
        },
      };
      activeSubs.add(handle);
      queueMicrotask(() => {
        if (subClosed) return;
        try { listener({ type: 'unavailable', message: '미장 10호가 · DATABENTO_API_KEY와 Nasdaq TotalView 실시간 권한이 필요합니다.' }); } catch {}
        if (!subClosed) {
          try { listener({ type: 'close', reason: 'unavailable', recoverable: false }); } catch {}
          handle.close();
        }
      });
      return handle;
    }

    const hubKey = `depth:${market}:${symbol}`;
    let hub = depthHubs.get(hubKey);
    if (!hub || hub.closed) {
      hub = createDepthHub(hubKey, symbol, key);
      depthHubs.set(hubKey, hub);
    }
    return hub.addSubscriber(listener);
  };

  const maxFootprintHubs = 16;
  const publicFootprintPollMs = 30000;

  function pruneFootprintHubs() {
    if (footprintHubs.size <= maxFootprintHubs) return;
    for (const candidate of [...footprintHubs.values()]) {
      if (footprintHubs.size <= maxFootprintHubs) break;
      if (candidate.subscribers.size === 0) candidate.destroy();
    }
  }

  function createFootprintHub(hubKey, market, symbol, interval) {
    const crypto = markets[market].group === 'crypto';
    const access = getAccess();
    const isLive = crypto || Boolean(access[market]);
    const isSampleOnly = !isLive;
    const hubController = new AbortController();
    let gapRecoveryInFlight = false;
    const onLiveIdGap = (market === 'crypto' || market === 'spot')
      ? ({ prevTime, nextTime }) => {
          if (hub.closed || hubController.signal.aborted || gapRecoveryInFlight) return;
          if (!Number.isFinite(prevTime) || !Number.isFinite(nextTime) || nextTime < prevTime) return;
          gapRecoveryInFlight = true;
          const gapFromMs = Math.max(0, Math.floor(prevTime * 1000) - 1000);
          const gapToMs = Math.ceil(nextTime * 1000) + 1000;
          void tradeBackfill.backfill({
            market,
            symbol,
            from: gapFromMs,
            to: gapToMs,
            retainTicks: true,
            signal: combineSignals(hubController.signal),
          }).then(res => {
            if (hub.closed || hubController.signal.aborted) return;
            if (Array.isArray(res?.ticks) && res.ticks.length > 0) {
              const recoveredBars = processor.mergeHistoricalTicks(res.ticks, {
                partialTimes: buildPartialTimes(gapFromMs, gapToMs, res.partialRanges),
                preservePartialTimes: false,
              });
              deliverFootprintUpdate(recoveredBars);
            }
          }).catch(() => {}).finally(() => {
            gapRecoveryInFlight = false;
          });
        }
      : null;
    const processor = createFootprintProcessor({
      market,
      interval,
      stepFn: footprintStep,
      maxTicks: 250_000,
      idGapPolicy: 'markPartial',
      onIdGap: onLiveIdGap,
    });
    const hub = {
      market,
      symbol,
      interval,
      sampleOnly: isSampleOnly,
      getTicks: () => processor.getTicks(),
      getBars: () => processor.getFootprints?.() ?? [],
      hasTrimmedTicks: () => processor.hasTrimmedTicks?.() ?? false,
      getPartialTimes: () => processor.getStoredPartialTimes?.() ?? new Set(),
      subscribers: new Set(),
      closed: false,
      isOpen: false,
      lastStatus: null,
      lastQuality: null,
      lastDepth: null,
    };
    let bestSibling = null;
    let bestSiblingTicks = null;
    for (const sibling of findFootprintHubs(market, symbol)) {
      const siblingTicks = sibling.getTicks?.();
      if (Array.isArray(siblingTicks) && siblingTicks.length > (bestSiblingTicks?.length ?? 0)) {
        bestSibling = sibling;
        bestSiblingTicks = siblingTicks;
      }
    }
    if (bestSiblingTicks && bestSiblingTicks.length > 0) {
      const inheritedPartials = bestSibling.getPartialTimes?.();
      processor.mergeHistoricalTicks(bestSiblingTicks, inheritedPartials?.size ? { partialTimes: inheritedPartials } : undefined);
      const siblingLoaded = hubLoadedRanges.get(bestSibling);
      if (siblingLoaded?.length) {
        hubLoadedRanges.set(hub, siblingLoaded.map(r => ({ ...r })));
      }
    } else {
      const cachedBf = readRecentBackfill(market, symbol);
      if (cachedBf?.ticks?.length) {
        processor.mergeHistoricalTicks(cachedBf.ticks, cachedBf.partialTimes?.size ? { partialTimes: cachedBf.partialTimes } : undefined);
      } else if (crypto && typeof tradeBackfill.readCachedTicks === 'function' && !backfillJobs.has(`${market}:${symbol}`)) {
        const tfSec = timeframe(interval)?.seconds ?? 60;
        const nowSeedMs = Date.now();
        const seedFromMs = Math.max(0, nowSeedMs - tfSec * 260 * 1000);
        void tradeBackfill.readCachedTicks({
          market,
          symbol,
          from: seedFromMs,
          to: nowSeedMs,
          signal: combineSignals(hubController.signal),
          retainTicks: true,
        }).then(async cached => {
          if (hub.closed || hubController.signal.aborted) return;
          if (Array.isArray(cached?.partialRanges) && cached.partialRanges.length > 0) {
            recordHubLoadedRanges([hub], cached.partialRanges);
          }
          if (Array.isArray(cached?.ticks) && cached.ticks.length > 0) {
            const seededBars = await processor.mergeHistoricalTicksAsync(cached.ticks, {
              preservePartialTimes: true,
              signal: hubController.signal,
            });
            if (!hub.closed && seededBars.length > 0) {
              deliverFootprintUpdate(seededBars);
            }
          }
        }).catch(() => {});
      }
    }
    let internalSub = null;
    let pollTimer = null;

    function cleanup() {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (internalSub) {
        try { internalSub.close(); } catch {}
        internalSub = null;
      }
      if (footprintHubs.get(hubKey) === hub) footprintHubs.delete(hubKey);
      hubController.abort();
      try { processor.clear?.(); } catch {}
    }

    function broadcast(event) {
      if (hub.closed) return;
      for (const sub of [...hub.subscribers]) sub.deliver(event);
    }

    function coverageFromBars(bars) {
      return bars.length ? { from: bars[0].time, to: bars.at(-1).time, count: bars.length } : undefined;
    }

    function extractChangedBars(bars, updates) {
      if (!Array.isArray(bars) || !bars.length) return [];
      const times = new Set();
      if (Array.isArray(updates)) {
        for (let i = 0; i < updates.length; i++) {
          const u = updates[i];
          const t = u?.bar?.time ?? u?.candle?.time ?? u?.time;
          if (Number.isFinite(t)) times.add(t);
        }
      }
      if (!times.size) {
        const lastBar = bars[bars.length - 1];
        return lastBar ? [lastBar] : [];
      }
      const changed = [];
      for (let i = bars.length - 1; i >= 0 && times.size > 0; i--) {
        const b = bars[i];
        if (b && times.has(b.time)) {
          changed.push(b);
          times.delete(b.time);
        }
      }
      if (!changed.length) {
        const lastBar = bars[bars.length - 1];
        return lastBar ? [lastBar] : [];
      }
      changed.reverse();
      return changed;
    }

    function deliverFootprintUpdate(bars, barUpdate, onAllDelivered, { full = true, changedBars = null } = {}) {
      if (hub.closed) {
        onAllDelivered?.();
        return;
      }
      const subs = [...hub.subscribers];
      if (!subs.length) {
        onAllDelivered?.();
        return;
      }
      const coverage = coverageFromBars(bars);
      const canDelta = !full && Array.isArray(changedBars) && changedBars.length > 0 && changedBars.length < bars.length;
      let fullEvent = null;
      let deltaEvent = null;
      const getFullEvent = () => {
        if (!fullEvent) {
          fullEvent = {
            type: 'footprint',
            kind: 'snapshot',
            bars,
            ...(isSampleOnly ? { sampleOnly: true } : {}),
            ...(barUpdate !== undefined ? { barUpdate } : {}),
            ...(coverage ? { coverage } : {}),
          };
        }
        return fullEvent;
      };
      const getDeltaEvent = () => {
        if (!deltaEvent) {
          deltaEvent = {
            type: 'footprint',
            kind: 'delta',
            changedBars,
            ...(isSampleOnly ? { sampleOnly: true } : {}),
            ...(barUpdate !== undefined ? { barUpdate } : {}),
            ...(coverage ? { coverage } : {}),
          };
        }
        return deltaEvent;
      };
      let remaining = subs.length;
      const done = () => {
        remaining -= 1;
        if (remaining === 0) onAllDelivered?.();
      };
      for (const sub of subs) {
        if (full || sub.needsSnapshot || !canDelta) {
          sub.needsSnapshot = false;
          sub.enqueueFootprint(getFullEvent(), done);
        } else {
          sub.enqueueFootprint(getDeltaEvent(), done);
        }
      }
    }

    hub.destroy = () => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
    };

    hub.broadcastBackfill = status => {
      if (hub.closed) return;
      broadcast({
        type: 'backfill',
        market,
        symbol,
        interval: hub.interval,
        ...status,
      });
    };

    hub.mergeBackfillTicks = (ticks, opts) => {
      if (hub.closed) return [];
      const bars = processor.mergeHistoricalTicks(ticks, opts);
      deliverFootprintUpdate(bars);
      return bars;
    };

    hub.mergeBackfillTicksAsync = async (ticks, opts) => {
      if (hub.closed) return [];
      const bars = typeof processor.mergeHistoricalTicksAsync === 'function'
        ? await processor.mergeHistoricalTicksAsync(ticks, opts)
        : processor.mergeHistoricalTicks(ticks, opts);
      if (hub.closed) return [];
      deliverFootprintUpdate(bars);
      return bars;
    };

    hub.reaggregate = (nextInterval, opts) => {
      if (hub.closed) return [];
      const bars = processor.reaggregate(nextInterval, opts);
      hub.interval = nextInterval;
      const nextHubKey = `footprint:${market}:${symbol}:${nextInterval}`;
      if (hubKey !== nextHubKey) {
        if (footprintHubs.get(hubKey) === hub) footprintHubs.delete(hubKey);
        const existing = footprintHubs.get(nextHubKey);
        if (!existing || existing === hub) {
          hubKey = nextHubKey;
          footprintHubs.set(hubKey, hub);
        } else if (existing.subscribers.size === 0) {
          existing.destroy();
          hubKey = nextHubKey;
          footprintHubs.set(hubKey, hub);
        } else {
          // Keep active existing hub indexed so engine.close() never orphans it.
          footprintHubs.set(hubKey, hub);
        }
        pruneFootprintHubs();
      }
      deliverFootprintUpdate(bars);
      return bars;
    };

    hub.emitClose = (reason, recoverable, { retryAfterMs } = {}) => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
      const closeEvent = {
        type: 'close',
        reason,
        recoverable,
        ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}),
      };
      for (const sub of [...hub.subscribers]) {
        sub.deliver(closeEvent);
        sub.dispose();
      }
    };

    hub.addSubscriber = listener => {
      const sub = {
        closed: false,
        needsSnapshot: true,
        seq: 0,
        unackedSeqs: [],
        queuedEvents: [],
        deliver(event) {
          if (sub.closed) return;
          sub.seq += 1;
          if (event.type === 'footprint') sub.unackedSeqs.push(sub.seq);
          try { listener(event); } catch {}
        },
        flush() {
          if (sub.closed || !sub.queuedEvents.length) return;
          while (sub.queuedEvents.length && sub.unackedSeqs.length < maxInFlight) {
            const next = sub.queuedEvents.shift();
            sub.deliver(next.event);
            next.onDeliver?.();
          }
        },
        enqueueFootprint(event, onDeliver) {
          if (sub.closed) {
            onDeliver?.();
            return;
          }
          if (sub.unackedSeqs.length < maxInFlight && !sub.queuedEvents.length) {
            sub.deliver(event);
            onDeliver?.();
            return;
          }
          if (sub.queuedEvents.length >= 64) {
            const dropped = sub.queuedEvents.shift();
            dropped.onDeliver?.();
          }
          sub.queuedEvents.push({ event, onDeliver });
          sub.flush();
        },
        dispose() {
          if (sub.closed) return;
          sub.closed = true;
          const pending = sub.queuedEvents;
          sub.queuedEvents = [];
          sub.unackedSeqs = [];
          for (const entry of pending) entry.onDeliver?.();
          activeSubs.delete(sub.handle);
          hub.subscribers.delete(sub);
        },
      };
      sub.handle = {
        ack(seq) {
          if (sub.closed) return;
          if (seq === undefined || seq === null) {
            if (sub.unackedSeqs.length) sub.unackedSeqs.shift();
          } else {
            const num = Number(seq);
            if (!Number.isFinite(num)) return;
            while (sub.unackedSeqs.length && sub.unackedSeqs[0] <= num) {
              sub.unackedSeqs.shift();
            }
          }
          sub.flush();
        },
        close() {
          if (sub.closed) return;
          sub.dispose();
          if (hub.subscribers.size === 0) {
            if (closed) {
              hub.destroy();
            } else {
              footprintHubs.delete(hubKey);
              footprintHubs.set(hubKey, hub);
              pruneFootprintHubs();
            }
          }
        },
      };
      hub.subscribers.add(sub);
      activeSubs.add(sub.handle);
      if (hub.isOpen) {
        queueMicrotask(() => {
          if (sub.closed || hub.closed) return;
          sub.deliver({ type: 'open' });
          if (hub.lastQuality && !sub.closed) sub.deliver(hub.lastQuality);
          if (hub.lastStatus && !sub.closed) sub.deliver(hub.lastStatus);
          if (hub.lastDepth && !sub.closed) sub.deliver(hub.lastDepth);
          const bars = processor.getFootprints();
          if (!sub.closed) {
            sub.needsSnapshot = false;
            const coverage = coverageFromBars(bars);
            sub.enqueueFootprint({
              type: 'footprint',
              kind: 'snapshot',
              bars,
              ...(isSampleOnly ? { sampleOnly: true } : {}),
              ...(coverage ? { coverage } : {}),
            });
          }
        });
      }
      return sub.handle;
    };

    if (isLive) {
      const liveQuality = {
        type: 'quality',
        quality: dataQuality({
          mode: 'realtime',
          sideInferred: market === 'us',
          note: market === 'us'
            ? '실시간 체결 · 매수·매도 방향 추정'
            : (crypto ? markets[market].name : '키움') + ' · 실시간 체결',
        }),
      };
      hub.lastQuality = liveQuality;
      try {
        internalSub = channels.trades({ market, symbol }, event => {
          if (hub.closed) return;
          if (event.type === 'open') {
            if (!hub.isOpen) {
              hub.isOpen = true;
              broadcast({ type: 'open' });
              broadcast(liveQuality);
              const existingBars = processor.getFootprints();
              if (existingBars.length > 0) {
                deliverFootprintUpdate(existingBars);
              }
            }
            return;
          }
          if (event.type === 'trades') {
            const { footprints, updates } = processor.processLiveTrades(event.items, { resyncRequired: event.resyncRequired });
            if (updates.length > 0 || event.resyncRequired) {
              const isFull = Boolean(event.resyncRequired);
              const changedBars = isFull ? null : extractChangedBars(footprints, updates);
              deliverFootprintUpdate(footprints, updates.at(-1), () => internalSub?.ack(), { full: isFull, changedBars });
            } else {
              internalSub?.ack();
            }
            return;
          }
          if (event.type === 'depth') {
            const depthEvent = { type: 'depth', bids: event.bids, asks: event.asks };
            hub.lastDepth = depthEvent;
            broadcast(depthEvent);
            return;
          }
          if (event.type === 'status') {
            hub.lastStatus = event;
            broadcast(event);
            return;
          }
          if (event.type === 'close') {
            if (!event.recoverable || (Number.isFinite(event.retryAfterMs) && event.retryAfterMs > 0)) {
              const failQuality = {
                type: 'quality',
                quality: dataQuality({
                  mode: 'unavailable',
                  note: event.reason || '실시간 체결 연결 불가',
                }),
              };
              hub.lastQuality = failQuality;
              broadcast(failQuality);
            }
            hub.emitClose(event.reason, event.recoverable, { retryAfterMs: event.retryAfterMs });
          }
        });
      } catch (error) {
        hub.closed = true;
        cleanup();
        throw error;
      }
    } else {
      queueMicrotask(() => {
        if (hub.closed || hub.isOpen) return;
        hub.isOpen = true;
        broadcast({ type: 'open' });
      });
      const poll = async () => {
        if (hub.closed || hubController.signal.aborted) return;
        try {
          const prints = await sharedPublicTrades(market, symbol, undefined, { signal: combineSignals(hubController.signal) });
          if (hub.closed || hubController.signal.aborted) return;
          const { footprints, updates } = processor.processPublicPrints(prints);
          const sourceNote = prints.length
            ? (market === 'kr' ? '매경 공개 체결 · 30초 폴링' : 'Nasdaq 공개 체결 · 30초 폴링')
            : '체결 내역이 없습니다.';
          const qualityEvent = {
            type: 'quality',
            quality: dataQuality({
              mode: prints.length ? 'delayed' : 'unavailable',
              sideInferred: true,
              sampleOnly: true,
              sourceTime: prints.at(-1)?.time,
              note: sourceNote,
            }),
          };
          hub.lastQuality = qualityEvent;
          broadcast(qualityEvent);
          const statusEvent = { type: 'status', message: sourceNote, level: 'info' };
          hub.lastStatus = statusEvent;
          broadcast(statusEvent);
          if (updates.length > 0) {
            const lastUpdate = updates.at(-1);
            const changedBars = extractChangedBars(footprints, updates);
            deliverFootprintUpdate(footprints, lastUpdate?.candle ?? lastUpdate?.bar, undefined, { full: false, changedBars });
          }
        } catch (error) {
          if (hub.closed || hubController.signal.aborted) return;
          const msg = error?.message || '공개 체결 조회 오류';
          const qualityEvent = {
            type: 'quality',
            quality: dataQuality({
              mode: 'unavailable',
              sideInferred: true,
              sampleOnly: true,
              note: msg,
            }),
          };
          hub.lastQuality = qualityEvent;
          broadcast(qualityEvent);
          const statusEvent = { type: 'status', message: msg, level: 'warn' };
          hub.lastStatus = statusEvent;
          broadcast(statusEvent);
        } finally {
          if (!hub.closed && !hubController.signal.aborted) {
            pollTimer = setTimeout(poll, publicFootprintPollMs);
          }
        }
      };
      void poll();
    }

    return hub;
  }

  let heatmapEpochSeq = 0;
  const HEATMAP_INITIAL_SNAPSHOT_MAX_BYTES = 2_800_000;
  const HEATMAP_INITIAL_SNAPSHOT_MAX_COLS = 160;
  const HEATMAP_DELTA_SNAPSHOT_INTERVAL_MS = 1000;
  const HEATMAP_SNAPSHOT_NEAR_RAW_LEVELS = 40;

  function compactVolumesForWire(v) {
    const arr = new Array(v.length);
    for (let i = 0; i < v.length; i++) {
      const x = v[i];
      arr[i] = x > 0 ? Math.round(x * 1e4) / 1e4 : 0;
    }
    return arr;
  }

  function compactHeatmapColumnForWire(col) {
    if (!col || typeof col !== 'object') return col;
    let out = col;
    if (col.v && (col.v instanceof Float32Array || ArrayBuffer.isView(col.v))) {
      out = { ...out, v: compactVolumesForWire(col.v) };
    }
    if (col.grid?.v && ArrayBuffer.isView(col.grid.v)) {
      out = { ...out, grid: { ...col.grid, v: compactVolumesForWire(col.grid.v) } };
    }
    return out;
  }

  function compactBookSideForDelta(levels, isAsk, nearCount, farStep) {
    if (!Array.isArray(levels) || levels.length <= nearCount) return levels;
    const out = levels.slice(0, nearCount);
    const step = Number.isFinite(farStep) && farStep > 0 ? farStep : 1;
    const buckets = new Map();
    const eps = 1e-9;
    for (let i = nearCount; i < levels.length; i++) {
      const entry = levels[i];
      if (!entry) continue;
      const p = entry[0];
      const q = entry[1];
      if (!(p > 0) || !(q > 0)) continue;
      const raw = isAsk
        ? Math.ceil(p / step - eps) * step
        : Math.floor(p / step + eps) * step;
      const price = Number(raw.toPrecision(12));
      buckets.set(price, (buckets.get(price) ?? 0) + q);
    }
    const grouped = [...buckets.entries()].sort((a, b) => (isAsk ? a[0] - b[0] : b[0] - a[0]));
    for (let i = 0; i < grouped.length; i++) {
      const g = grouped[i];
      out.push([g[0], Math.round(g[1] * 1e4) / 1e4]);
    }
    return out;
  }

  function compactSnapshotForDelta(bids, asks, t, bucket) {
    const safeBids = Array.isArray(bids) ? bids : [];
    const safeAsks = Array.isArray(asks) ? asks : [];
    const bestBid = safeBids[0]?.[0] ?? 0;
    const bestAsk = safeAsks[0]?.[0] ?? 0;
    const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : (bestBid || bestAsk || 0);
    const farStep = Math.max(
      Number.isFinite(bucket) && bucket > 0 ? bucket * 10 : 0,
      mid > 0 ? mid * 0.001 : 1,
    );
    return {
      bids: compactBookSideForDelta(safeBids, false, HEATMAP_SNAPSHOT_NEAR_RAW_LEVELS, farStep),
      asks: compactBookSideForDelta(safeAsks, true, HEATMAP_SNAPSHOT_NEAR_RAW_LEVELS, farStep),
      t,
    };
  }

  function buildCappedInitialSnapshotPayload({
    market,
    symbol,
    epoch,
    lastSeq,
    allColumns,
    newColumns,
    bucket,
    period,
    snapshot,
    bubbles,
    cvd,
    quality,
    source,
  }) {
    const total = Array.isArray(allColumns) ? allColumns.length : 0;
    let sliceCount = Math.min(total, HEATMAP_INITIAL_SNAPSHOT_MAX_COLS);
    let wireCols = sliceCount > 0
      ? allColumns.slice(total - sliceCount).map(compactHeatmapColumnForWire)
      : [];
    const basePayload = {
      type: 'heatmap',
      kind: 'snapshot',
      ...(market ? { market } : {}),
      ...(symbol ? { symbol } : {}),
      epoch,
      lastSeq,
      columns: wireCols,
      ...(Array.isArray(newColumns) ? { newColumns } : {}),
      bucket,
      period,
      snapshot,
      bubbles,
      cvd,
      ...(quality ? { quality } : {}),
      ...(source ? { source } : {}),
    };
    if (wireCols.length > 1) {
      let bytes = Buffer.byteLength(JSON.stringify(basePayload), 'utf8');
      while (bytes > HEATMAP_INITIAL_SNAPSHOT_MAX_BYTES && wireCols.length > 1) {
        const keep = Math.max(1, Math.floor(wireCols.length * (HEATMAP_INITIAL_SNAPSHOT_MAX_BYTES / bytes) * 0.9));
        wireCols = wireCols.slice(wireCols.length - Math.min(keep, wireCols.length - 1));
        basePayload.columns = wireCols;
        bytes = Buffer.byteLength(JSON.stringify(basePayload), 'utf8');
      }
    }
    return basePayload;
  }

  function createHeatmapHub(hubKey, market, symbol) {
    heatmapWatchlist.touchSymbol(market, symbol);
    const crypto = markets[market].group === 'crypto';
    const access = getAccess();
    const useUsDepth = market === 'us' && access.usDepth;
    const useKrDepth = market === 'kr' && access.kr;
    const useLocalOrderbook = crypto && Boolean(enableLocalOrderbook);
    const period = (useUsDepth || useKrDepth) ? 1500 : (useLocalOrderbook ? 250 : crypto ? 1500 : market === 'kr' ? 5000 : 10000);
    const processor = createHeatmapProcessor({ market, period });
    const bubbleAgg = createTradeBubbleAggregator({
      priceStepFn: px => priceStep(market, px),
    });
    const BUBBLE_WINDOW_MS = 5 * 60 * 1000;
    const hubController = new AbortController();
    const seedTradesPromise = typeof tickRecorder.streamRecords === 'function'
      ? tickRecorder.streamRecords({
          market,
          symbol,
          from: Date.now() - BUBBLE_WINDOW_MS,
          to: Date.now(),
          types: ['trade'],
          maxDurationMs: 500,
          signal: hubController.signal,
          onRecord: rec => {
            if (!rec || rec.type !== 'trade') return;
            bubbleAgg.addTrade({
              t: resolveTradeTimeMs(rec),
              price: rec.px ?? rec.price,
              qty: rec.qty ?? rec.size ?? rec.ltq,
              side: rec.side,
            });
          },
        }).catch(() => {})
      : Promise.resolve();

    const epoch = ++heatmapEpochSeq;
    const hub = {
      epoch,
      lastSeq: -1,
      subscribers: new Set(),
      closed: false,
      isOpen: false,
      lastQuality: null,
      lastSource: null,
      lastSnapshot: null,
      lastSnapshotSentAt: 0,
      lastRecordedAt: 0,
      dirtyBubbleSeconds: new Set(),
    };
    const HUB_RECORD_INTERVAL_MS = 1000;
    let internalSub = null;
    let tradeSub = null;
    let localBookUnsub = null;
    let pollTimer = null;

    function cleanup() {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (localBookUnsub) {
        try { localBookUnsub(); } catch {}
        localBookUnsub = null;
      }
      if (tradeSub) {
        try { tradeSub.close(); } catch {}
        tradeSub = null;
      }
      if (internalSub) {
        try { internalSub.close(); } catch {}
        internalSub = null;
      }
      if (heatmapHubs.get(hubKey) === hub) heatmapHubs.delete(hubKey);
      hubController.abort();
      try { processor.reset?.(); } catch {}
      hub.lastSnapshot = null;
      hub.lastEmptyPayload = null;
      hub.dirtyBubbleSeconds.clear();
    }

    function broadcast(event) {
      if (hub.closed) return;
      for (const sub of [...hub.subscribers]) sub.deliver(event);
    }

    hub.pushTrades = trades => {
      if (hub.closed || !Array.isArray(trades)) return;
      for (const tick of trades) {
        if (!tick) continue;
        const added = bubbleAgg.addTrade({
          t: resolveTradeTimeMs(tick),
          price: tick.price ?? tick.px,
          qty: tick.qty ?? tick.size ?? tick.ltq,
          side: tick.side,
        });
        if (added && Number.isFinite(added.t)) {
          hub.dirtyBubbleSeconds.add(added.t);
        }
      }
    };

    function collectDeltaBubblesAndCvd() {
      if (hub.dirtyBubbleSeconds.size === 0) {
        return { bubbles: null, cvd: null };
      }
      const dirtySecs = new Set(hub.dirtyBubbleSeconds);
      hub.dirtyBubbleSeconds.clear();
      let minSec = Infinity;
      let maxSec = -Infinity;
      for (const sec of dirtySecs) {
        if (sec < minSec) minSec = sec;
        if (sec > maxSec) maxSec = sec;
      }
      if (!Number.isFinite(minSec) || !Number.isFinite(maxSec)) {
        return { bubbles: null, cvd: null };
      }
      const deltaBubbles = bubbleAgg
        .getRecentBubbles({ fromMs: minSec, toMs: maxSec })
        .filter(b => dirtySecs.has(b.t));
      const deltaCvd = bubbleAgg
        .getCvdSeries({ fromMs: minSec, toMs: maxSec })
        .filter(pt => dirtySecs.has(pt.t));
      if (deltaBubbles.length === 0 && deltaCvd.length === 0) {
        return { bubbles: null, cvd: null };
      }
      return { bubbles: deltaBubbles, cvd: deltaCvd };
    }

    function pushBook(bids, asks, observedAt, quality, source) {
      if (hub.closed) return;
      hub.lastQuality = quality;
      hub.lastSource = source;
      const newColumns = processor.push({ bids, asks }, observedAt);
      if (newColumns.length) {
        hub.lastEmptyPayload = null;
        const bucket = processor.getBucket();
        const wide = buildWideDepthColumn({
          bids,
          asks,
          t: observedAt,
          bucket,
          nearLevels: 140,
          minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
          farStepMult: 5,
          farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
          maxDistanceRatio: 0.15,
          coverNearGap: true,
        });
        const lastCol = newColumns[newColumns.length - 1];
        if (lastCol && lastCol.v && wide.far) {
          lastCol.far = wide.far;
        }
        // lastCol.v 는 틱 단위라 중간가 주변 수십 틱만 덮는다. far 는 wide 격자 바깥부터이므로
        // 그 사이가 비지 않도록 차트 배경용 넓은 격자(±2% 이상)를 앞뒤 0을 잘라 메모리·전송량을 줄여 보낸다.
        if (lastCol && lastCol.v && wide.v && wide.bucket > bucket) {
          let firstNz = 0;
          while (firstNz < wide.v.length && !(wide.v[firstNz] > 0)) firstNz++;
          let lastNz = wide.v.length - 1;
          while (lastNz >= firstNz && !(wide.v[lastNz] > 0)) lastNz--;
          if (lastNz >= firstNz) {
            const trimmedV = firstNz === 0 && lastNz === wide.v.length - 1
              ? wide.v
              : wide.v.slice(firstNz, lastNz + 1);
            lastCol.grid = { bucket: wide.bucket, kb: wide.kb + firstNz, v: trimmedV };
          }
        }
        if (lastCol && Number.isInteger(lastCol.seq)) {
          hub.lastSeq = lastCol.seq;
        }
        hub.lastSnapshot = { bids, asks, t: observedAt };
        // Persist live heatmap columns to disk (throttled to 1s, skipping if depthRecorder just wrote)
        // so off/on, symbol switch, reload, and server restart never lose observed history.
        if (
          tickRecorder
          && typeof tickRecorder.recordDepth === 'function'
          && wide
          && wide.v
          && wide.bucket > 0
          && (observedAt - hub.lastRecordedAt) >= HUB_RECORD_INTERVAL_MS
        ) {
          const recorderSnapT = depthRecorder?.getLatestRawSnapshot?.(market, symbol)?.t ?? 0;
          if ((observedAt - recorderSnapT) >= HUB_RECORD_INTERVAL_MS) {
            hub.lastRecordedAt = observedAt;
            const compactV = Array.from(wide.v, x => (x > 0 ? Math.round(x * 1e4) / 1e4 : 0));
            tickRecorder.recordDepth(market, symbol, {
              kind: 'column',
              t: observedAt,
              bucket: wide.bucket,
              kb: wide.kb,
              v: compactV,
              mid: wide.mid,
              bestBid: wide.bestBid,
              bestAsk: wide.bestAsk,
              ...(wide.far ? { far: wide.far } : {}),
            });
          }
        }
        bubbleAgg.flushSecond(observedAt - BUBBLE_WINDOW_MS);

        const wireNewCols = newColumns.map(compactHeatmapColumnForWire);
        const subs = [...hub.subscribers];
        const snapshotSubs = [];
        const deltaSubs = [];
        for (const sub of subs) {
          if (sub.closed) continue;
          if (sub.needsSnapshot) snapshotSubs.push(sub);
          else deltaSubs.push(sub);
        }

        if (snapshotSubs.length > 0) {
          const snapshotPayload = buildCappedInitialSnapshotPayload({
            market,
            symbol,
            epoch: hub.epoch,
            lastSeq: hub.lastSeq,
            allColumns: processor.getColumns(),
            newColumns: wireNewCols,
            bucket,
            period,
            snapshot: hub.lastSnapshot,
            bubbles: bubbleAgg.getRecentBubbles(),
            cvd: bubbleAgg.getCvdSeries(),
            quality,
            source,
          });
          for (const sub of snapshotSubs) {
            if (sub.closed) continue;
            sub.needsSnapshot = false;
            sub.deliver(snapshotPayload);
          }
        }

        if (deltaSubs.length > 0) {
          const { bubbles: deltaBubbles, cvd: deltaCvd } = collectDeltaBubblesAndCvd();
          const includeSnapshot = hub.lastSnapshotSentAt === 0
            || (observedAt - hub.lastSnapshotSentAt) >= HEATMAP_DELTA_SNAPSHOT_INTERVAL_MS;
          let deltaSnapshot;
          if (includeSnapshot) {
            hub.lastSnapshotSentAt = observedAt;
            deltaSnapshot = compactSnapshotForDelta(bids, asks, observedAt, bucket);
          }
          const deltaPayload = {
            type: 'heatmap',
            kind: 'delta',
            market,
            symbol,
            epoch: hub.epoch,
            lastSeq: hub.lastSeq,
            newColumns: wireNewCols,
            bucket,
            period,
            ...(deltaSnapshot ? { snapshot: deltaSnapshot } : {}),
            ...(deltaBubbles ? { bubbles: deltaBubbles, cvd: deltaCvd ?? [] } : {}),
            quality,
            source,
          };
          for (const sub of deltaSubs) {
            if (sub.closed) continue;
            sub.deliver(deltaPayload);
          }
        } else if (snapshotSubs.length > 0) {
          hub.dirtyBubbleSeconds.clear();
        }
      } else if (!bids.length || !asks.length) {
        const isEmpty = !bids.length && !asks.length;
        const sideLabel = bids.length ? '매수' : '매도';
        const sideCount = bids.length || asks.length;
        const emptyStatus = isEmpty
          ? (quality?.note || `${source} · 호가 데이터가 없습니다.`)
          : `${source} · 한쪽 호가만 수신됨 (${sideLabel} ${sideCount}단계)`;
        const emptyPayload = {
          type: 'heatmap',
          kind: 'status',
          empty: true,
          oneSided: !isEmpty,
          epoch: hub.epoch,
          lastSeq: hub.lastSeq,
          columns: [],
          newColumns: [],
          period,
          snapshot: { bids, asks, t: observedAt },
          quality,
          source,
          status: emptyStatus,
        };
        hub.lastEmptyPayload = emptyPayload;
        for (const sub of [...hub.subscribers]) {
          if (sub.closed) continue;
          sub.deliver(emptyPayload);
        }
      }
    }

    hub.destroy = () => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
    };

    hub.emitClose = (reason, recoverable, { retryAfterMs } = {}) => {
      if (hub.closed) return;
      hub.closed = true;
      cleanup();
      const closeEvent = {
        type: 'close',
        reason,
        recoverable,
        ...(Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? { retryAfterMs } : {}),
      };
      for (const sub of [...hub.subscribers]) {
        sub.deliver(closeEvent);
        sub.dispose();
      }
    };

    hub.addSubscriber = listener => {
      const sub = {
        closed: false,
        needsSnapshot: true,
        deliver(event) {
          if (sub.closed) return;
          try { listener(event); } catch {}
        },
        dispose() {
          if (sub.closed) return;
          sub.closed = true;
          activeSubs.delete(sub.handle);
          hub.subscribers.delete(sub);
        },
      };
      sub.handle = {
        ack() {},
        close() {
          if (sub.closed) return;
          sub.dispose();
          if (hub.subscribers.size === 0) hub.destroy();
        },
      };
      hub.subscribers.add(sub);
      activeSubs.add(sub.handle);
      if (hub.isOpen) {
        queueMicrotask(() => {
          if (sub.closed || hub.closed) return;
          sub.deliver({ type: 'open' });
          if (!sub.closed && sub.needsSnapshot) {
            const cols = processor.getColumns();
            if (cols.length > 0) {
              const snapshotPayload = buildCappedInitialSnapshotPayload({
                market,
                symbol,
                epoch: hub.epoch,
                lastSeq: hub.lastSeq,
                allColumns: cols,
                bucket: processor.getBucket(),
                period,
                snapshot: hub.lastSnapshot,
                bubbles: bubbleAgg.getRecentBubbles(),
                cvd: bubbleAgg.getCvdSeries(),
                quality: hub.lastQuality,
                source: hub.lastSource,
              });
              sub.needsSnapshot = false;
              sub.deliver(snapshotPayload);
            } else if (hub.lastEmptyPayload) {
              sub.deliver(hub.lastEmptyPayload);
            }
          }
        });
      }
      return sub.handle;
    };

    if (useUsDepth) {
      const source = 'Nasdaq TotalView';
      const quality = dataQuality({ mode: 'realtime', note: source });
      hub.lastQuality = quality;
      hub.lastSource = source;
      try {
        internalSub = channels.depth({ market, symbol }, event => {
          if (hub.closed) return;
          if (event.type === 'open') {
            if (!hub.isOpen) {
              hub.isOpen = true;
              broadcast({ type: 'open' });
            }
            return;
          }
          if (event.type === 'depth') {
            pushBook(
              normalizeBookLevels(event.bids),
              normalizeBookLevels(event.asks),
              event.observedAt ?? Date.now(),
              quality,
              source
            );
            return;
          }
          if (event.type === 'unavailable') {
            hub.lastQuality = dataQuality({ mode: 'unavailable', note: event.message });
            broadcast({ type: 'unavailable', message: event.message });
            return;
          }
          if (event.type === 'status') {
            broadcast(event);
            return;
          }
          if (event.type === 'close') {
            if (!event.recoverable || (Number.isFinite(event.retryAfterMs) && event.retryAfterMs > 0)) {
              hub.lastQuality = dataQuality({ mode: 'unavailable', note: event.reason });
            }
            hub.emitClose(event.reason, event.recoverable, { retryAfterMs: event.retryAfterMs });
          }
        });
      } catch (error) {
        hub.closed = true;
        cleanup();
        throw error;
      }
    } else if (useKrDepth) {
      const source = '키움 실시간 호가';
      const quality = dataQuality({ mode: 'realtime', note: source });
      hub.lastQuality = quality;
      hub.lastSource = source;
      try {
        internalSub = channels.trades({ market, symbol }, event => {
          if (hub.closed) return;
          if (event.type === 'open') {
            if (!hub.isOpen) {
              hub.isOpen = true;
              broadcast({ type: 'open' });
            }
            return;
          }
          if (event.type === 'trades') {
            hub.pushTrades(event.items ?? event.trades);
            internalSub?.ack();
            return;
          }
          if (event.type === 'depth') {
            pushBook(
              normalizeBookLevels(event.bids),
              normalizeBookLevels(event.asks),
              Date.now(),
              quality,
              source
            );
            return;
          }
          if (event.type === 'status') {
            broadcast(event);
            return;
          }
          if (event.type === 'close') {
            if (!event.recoverable || (Number.isFinite(event.retryAfterMs) && event.retryAfterMs > 0)) {
              hub.lastQuality = dataQuality({ mode: 'unavailable', note: event.reason });
            }
            hub.emitClose(event.reason, event.recoverable, { retryAfterMs: event.retryAfterMs });
          }
        });
      } catch (error) {
        hub.closed = true;
        cleanup();
        throw error;
      }
    } else if (useLocalOrderbook) {
      queueMicrotask(() => {
        if (hub.closed || hub.isOpen) return;
        hub.isOpen = true;
        broadcast({ type: 'open' });
      });
      const localEntry = getOrCreateLocalOrderbook(market, symbol);
      if (localEntry) {
        const onLocalSnapshot = snap => {
          if (hub.closed || hubController.signal.aborted || !snap) return;
          const bids = normalizeBookLevels(snap.bids);
          const asks = normalizeBookLevels(snap.asks);
          const status = localEntry.book.getStatus();
          const source = markets[market].name;
          const quality = (!bids.length && !asks.length)
            ? dataQuality({ mode: 'unavailable', note: status?.last418At ? 'IP 제한(418) 상태입니다.' : '호가 데이터가 없습니다.' })
            : dataQuality({ mode: 'realtime', note: source });
          const observed = Number.isFinite(snap.t) ? snap.t : Date.now();
          pushBook(bids, asks, observed, quality, source);
        };
        localEntry.listeners.add(onLocalSnapshot);
        localBookUnsub = () => {
          localEntry.listeners.delete(onLocalSnapshot);
          pruneIdleLocalOrderbooks();
        };
        const initialSnap = localEntry.book.getSnapshot({ rangePct: 0.10 });
        if (initialSnap?.synced && (initialSnap.bids?.length || initialSnap.asks?.length)) {
          queueMicrotask(() => onLocalSnapshot(initialSnap));
        }
      }
    } else {
      queueMicrotask(() => {
        if (hub.closed || hub.isOpen) return;
        hub.isOpen = true;
        broadcast({ type: 'open' });
      });
      const poll = async () => {
        let nextDelay = period;
        if (hub.closed || hubController.signal.aborted) return;
        try {
          const [book] = await Promise.all([
            sharedPublicBook(market, symbol, { signal: combineSignals(hubController.signal), levels: 1000 }),
            seedTradesPromise,
          ]);
          if (hub.closed || hubController.signal.aborted) return;
          const retryMs = Number(book?.retryMs);
          if (Number.isFinite(retryMs) && retryMs > 0) nextDelay = retryMs;
          const bids = normalizeBookLevels(book.bids);
          const asks = normalizeBookLevels(book.asks);
          const source = book.source || markets[market].name;
          let quality;
          if (!bids.length && !asks.length) {
            quality = dataQuality({
              mode: 'unavailable',
              stale: market === 'us' ? true : undefined,
              note: book.message || '호가 데이터가 없습니다.',
            });
          } else if (crypto) {
            quality = dataQuality({ mode: 'realtime', note: source });
          } else if (market === 'us') {
            quality = dataQuality({
              mode: 'sample',
              stale: false,
              sourceTime: Number.isFinite(book.observedAt) ? book.observedAt : book.time,
              note: source,
            });
          } else {
            quality = dataQuality({ mode: 'delayed', note: source });
          }
          const observed = Number.isFinite(book.observedAt) ? book.observedAt : Date.now();
          pushBook(bids, asks, observed, quality, source);
        } catch (error) {
          if (hub.closed || hubController.signal.aborted) return;
          broadcast({ type: 'status', message: error?.message || '공개 호가 조회 오류', level: 'warn' });
        } finally {
          if (!hub.closed && !hubController.signal.aborted) {
            pollTimer = setTimeout(poll, nextDelay);
          }
        }
      };
      void poll();
    }

    // Subscribe directly to channels.trades for non-KR markets so heatmapHub is the single
    // authoritative source of trade bubbles and CVD (KR already subscribes via internalSub above).
    if (!useKrDepth && !hub.closed) {
      try {
        tradeSub = channels.trades({ market, symbol }, event => {
          if (hub.closed || !event) return;
          if (event.type === 'trades') {
            hub.pushTrades(event.items ?? event.trades);
            tradeSub?.ack?.();
          }
        });
      } catch {}
    }

    return hub;
  }

  channels.footprint = (params, listener) => {
    const { market, symbol } = params ?? {};
    assertInstrument(market, symbol);
    const interval = params?.interval || '1m';
    if (typeof interval !== 'string' || !timeframe(interval)) {
      throw engineError('INVALID_ARGUMENT', '시간 간격을 확인하세요.');
    }
    const hubKey = `footprint:${market}:${symbol}:${interval}`;
    let hub = footprintHubs.get(hubKey);
    if (hub && !hub.closed) {
      footprintHubs.delete(hubKey);
      footprintHubs.set(hubKey, hub);
    } else {
      hub = createFootprintHub(hubKey, market, symbol, interval);
      footprintHubs.set(hubKey, hub);
      pruneFootprintHubs();
    }
    return hub.addSubscriber(listener);
  };

  channels.heatmap = (params, listener) => {
    const { market, symbol } = params ?? {};
    assertInstrument(market, symbol);
    heatmapWatchlist.touchSymbol(market, symbol);
    const hubKey = `heatmap:${market}:${symbol}`;
    let hub = heatmapHubs.get(hubKey);
    if (!hub || hub.closed) {
      hub = createHeatmapHub(hubKey, market, symbol);
      heatmapHubs.set(hubKey, hub);
    }
    return hub.addSubscriber(listener);
  };

  function subscribe(channel, params = {}, listener) {
    if (closed) throw engineError('UNAVAILABLE', '엔진이 종료되었습니다.');
    if (typeof channel !== 'string' || !Object.hasOwn(channels, channel)) {
      throw engineError('INVALID_ARGUMENT', '지원하지 않는 구독 채널입니다.');
    }
    if (typeof listener !== 'function') {
      throw engineError('INVALID_ARGUMENT', '구독 수신 함수가 필요합니다.');
    }
    return channels[channel](params ?? {}, listener);
  }

  async function close() {
    if (closed) return;
    closed = true;
    for (const handle of [...activeSubs]) {
      try { handle.close(); } catch {}
    }
    activeSubs.clear();
    for (const hub of [...tradeHubs.values()]) {
      try { hub.destroy(); } catch {}
    }
    tradeHubs.clear();
    for (const hub of [...depthHubs.values()]) {
      try { hub.destroy(); } catch {}
    }
    depthHubs.clear();
    for (const hub of [...footprintHubs.values()]) {
      try { hub.destroy(); } catch {}
    }
    footprintHubs.clear();
    for (const hub of [...heatmapHubs.values()]) {
      try { hub.destroy(); } catch {}
    }
    heatmapHubs.clear();
    for (const entries of restCaches) entries.clear();
    stopWatchlistPrefill();
    for (const controller of [...backfillControllers.values()]) {
      try { controller.abort(); } catch {}
    }
    backfillJobs.clear();
    backfillControllers.clear();
    if (depthRecorder) {
      try { depthRecorder.stop(); } catch {}
    }
    for (const entry of localOrderbooks.values()) {
      try { entry.listeners.clear(); } catch {}
      try { entry.book.stop(); } catch {}
    }
    localOrderbooks.clear();
    shutdownController.abort();
    clearCatalogShutdownSignal(shutdownController.signal);
    storageManager.stop();
    monitor.close();
    orderHistory.close();
    tickRecorder.close();
  }

  return { call, subscribe, updateSecrets, close, tickRecorder, storageManager, getTickStatus: () => tickRecorder.getStatus(), getDepthRecorderStatus: () => depthRecorder?.getStatus?.() ?? null, heatmapWatchlist };
}
