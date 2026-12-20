import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import zlib from 'node:zlib';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';

const gzipAsync = util.promisify(zlib.gzip);

function createGzipLineWriter(filePath, { batchLines = 2000 } = {}) {
  const dir = path.dirname(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  let gzip = null;
  let ws = null;
  let streamErr = null;
  let opened = false;
  let closed = false;
  let pendingLines = [];

  async function ensureOpen() {
    if (opened) return;
    await fs.promises.mkdir(dir, { recursive: true });
    gzip = zlib.createGzip();
    ws = fs.createWriteStream(tmpPath);
    const onErr = (err) => {
      if (!streamErr) streamErr = err;
    };
    gzip.on('error', onErr);
    ws.on('error', onErr);
    gzip.pipe(ws);
    opened = true;
  }

  async function writeChunk(text) {
    if (!text) return;
    await ensureOpen();
    if (streamErr) throw streamErr;
    if (!gzip.write(text, 'utf8')) {
      await new Promise((resolve, reject) => {
        const cleanup = () => {
          gzip.off('drain', onDrain);
          gzip.off('error', onFail);
          ws.off('error', onFail);
          ws.off('close', onDrain);
        };
        const onDrain = () => { cleanup(); resolve(); };
        const onFail = (err) => { cleanup(); reject(err); };
        gzip.once('drain', onDrain);
        gzip.once('error', onFail);
        ws.once('error', onFail);
        ws.once('close', onDrain);
      });
    }
    if (streamErr) throw streamErr;
  }

  function pushLine(line) {
    pendingLines.push(line);
  }

  async function flushIfNeeded(force = false) {
    if (!pendingLines.length) return;
    if (!force && pendingLines.length < batchLines) return;
    const chunk = pendingLines.join('\n') + '\n';
    pendingLines = [];
    await writeChunk(chunk);
  }

  async function finish() {
    if (closed) return;
    closed = true;
    await ensureOpen();
    await flushIfNeeded(true);
    if (streamErr) throw streamErr;
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        ws.off('finish', onFinish);
        ws.off('error', onFail);
        gzip.off('error', onFail);
      };
      const onFinish = () => { cleanup(); resolve(); };
      const onFail = (err) => { cleanup(); reject(err); };
      ws.once('finish', onFinish);
      ws.once('error', onFail);
      gzip.once('error', onFail);
      gzip.end();
    });
    if (streamErr) throw streamErr;
    await fs.promises.rename(tmpPath, filePath);
  }

  async function abort() {
    if (closed) return;
    closed = true;
    pendingLines = [];
    try { gzip?.destroy(); } catch {}
    try { ws?.destroy(); } catch {}
    try {
      if (fs.existsSync(tmpPath)) await fs.promises.unlink(tmpPath);
    } catch {}
  }

  return { pushLine, flushIfNeeded, finish, abort };
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const CACHE_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.(?:jsonl\.gz|chunks\.jsonl|ranges\.json)$/;

export const DEFAULT_KEEP_DAYS = 14;
export const DEFAULT_MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
export const DEFAULT_CHUNK_WINDOW_MS = 10 * MINUTE_MS;
export const DEFAULT_MAX_CHUNK_WINDOW_MS = 60 * MINUTE_MS;
export const DEFAULT_VISION_404_TTL_MS = 15 * MINUTE_MS;
export const WEIGHT_PER_REQUEST = 20;
export const SPOT_WEIGHT_PER_REQUEST = 4;
export const MAX_WEIGHT_PER_MINUTE = 1800;
export const DEFAULT_MONTHLY_VISION_MIN_DAYS = 3;

const LOW_LIQUIDITY_TICK_THRESHOLD = 300;
const LOW_LIQUIDITY_STREAK_FOR_EXPAND = 2;

const MAX_429_RETRIES = 5;
const MAX_418_RETRIES = 2;
const MAX_418_WAIT_MS = 120_000;
const MAX_NETWORK_RETRIES = 4;
const MAX_VISION_NETWORK_RETRIES = 2;
const MAX_NETWORK_BACKOFF_MS = 15_000;
const STALE_TMP_MS = 5 * MINUTE_MS;
const EDGE_TOLERANCE_MS = 1000;
const TICK_RECORDER_GAP_MS = 5 * MINUTE_MS;

function isRetryableHttpStatus(status) {
  return status === 408 || (status >= 500 && status <= 599);
}

function isRetryableNetworkError(err, signal) {
  if (signal?.aborted || err?.name === 'AbortError') return false;
  if (err instanceof RateLimitBanError) return false;
  return true;
}

const VISION_BASE = 'https://data.binance.vision/data';
const REST_BASE = {
  crypto: 'https://fapi.binance.com/fapi/v1/aggTrades',
  spot: 'https://api.binance.com/api/v3/aggTrades',
};
const UPBIT_REST_URL = 'https://api.upbit.com/v1/trades/ticks';
const UPBIT_MAX_DAYS_AGO = 7;
const UPBIT_PAGE_COUNT = 500;
const UPBIT_MAX_REQ_PER_SEC = 8;
const UPBIT_MAX_REQ_PER_MIN = 500;

function parseUpbitJson(text) {
  const safeText = typeof text === 'string'
    ? text.replace(/("sequential_id"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
    : text;
  return JSON.parse(safeText, (key, value, context) => (
    key === 'sequential_id' && typeof value === 'number' ? (context?.source ?? String(value)) : value
  ));
}

function safeSegment(value) {
  const cleaned = String(value ?? '').replace(/[\x00-\x1f\x7f]/g, '').replace(/[\\/:*?"<>|]/g, '_').trim();
  if (!cleaned || /^\.+$/.test(cleaned) || cleaned.includes('..')) return '_invalid_';
  return cleaned;
}

function toUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcDayStartMs(dateStr) {
  return Date.parse(`${dateStr}T00:00:00.000Z`);
}

function toTimestampMs(value) {
  if (value == null) return NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) {
      return asNum < 1e12 ? asNum * 1000 : asNum;
    }
    return Date.parse(trimmed);
  }
  return NaN;
}

function normalizeSide(side) {
  if (side === 'buy' || side === 'ask') return 'ask';
  if (side === 'sell' || side === 'bid') return 'bid';
  return undefined;
}

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal);
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return null;
}

function parseRawTimestampToSec(rawTs) {
  if (rawTs >= 1e14) return rawTs / 1_000_000; // microseconds
  if (rawTs >= 1e11) return rawTs / 1000;      // milliseconds
  return rawTs;                                // seconds
}

function compareIds(a, b) {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function dedupeAndSortTicks(ticks) {
  const seen = new Set();
  const out = [];
  for (const t of ticks) {
    if (!t || !Number.isFinite(t.time) || !(t.price > 0) || !(t.qty >= 0)) continue;
    const key = t.id != null
      ? `id:${t.id}`
      : `t:${t.time}|${t.price}|${t.qty}|${t.side ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  out.sort((a, b) => (a.time - b.time) || compareIds(a.id, b.id));
  return out;
}

function mergeRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = ranges
    .map(r => ({ from: r.from, to: r.to, source: r.source }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.from <= prev.to + 1 && curr.source === prev.source) {
      prev.to = Math.max(prev.to, curr.to);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function mergeCoveredMsRanges(ranges) {
  if (!ranges.length) return [];
  const sorted = ranges
    .filter(r => r && Number.isFinite(r.from) && Number.isFinite(r.to) && r.from <= r.to)
    .map(r => ({ from: Math.floor(r.from), to: Math.floor(r.to), source: r.source ?? 'rest' }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (!sorted.length) return [];
  const merged = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.from <= prev.to + 1) {
      prev.to = Math.max(prev.to, curr.to);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function subtractRanges(fromMs, toMs, coveredRanges) {
  const gaps = [];
  let cursor = Math.floor(fromMs);
  const end = Math.floor(toMs);
  for (const r of coveredRanges) {
    if (r.to < cursor) continue;
    if (r.from > end) break;
    if (r.from > cursor) {
      gaps.push([cursor, Math.min(end, r.from - 1)]);
    }
    cursor = Math.max(cursor, r.to + 1);
    if (cursor > end) break;
  }
  if (cursor <= end) {
    gaps.push([cursor, end]);
  }
  return gaps;
}

function enumerateUtcDays(fromMs, toMs) {
  const days = [];
  let cursorDate = toUtcDate(fromMs);
  const endDate = toUtcDate(toMs);
  while (cursorDate <= endDate) {
    const startMs = utcDayStartMs(cursorDate);
    const endMs = startMs + DAY_MS - 1;
    days.push({
      date: cursorDate,
      fromMs: Math.max(fromMs, startMs),
      toMs: Math.min(toMs, endMs),
    });
    cursorDate = toUtcDate(startMs + DAY_MS);
  }
  return days;
}

function listCacheFiles(cacheRoot) {
  const files = [];
  if (!fs.existsSync(cacheRoot)) return files;
  let markets;
  try {
    markets = fs.readdirSync(cacheRoot, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const mEntry of markets) {
    if (!mEntry.isDirectory()) continue;
    const marketDir = path.join(cacheRoot, mEntry.name);
    let symbols;
    try {
      symbols = fs.readdirSync(marketDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const sEntry of symbols) {
      if (!sEntry.isDirectory()) continue;
      const symbolDir = path.join(marketDir, sEntry.name);
      let entries;
      try {
        entries = fs.readdirSync(symbolDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const fEntry of entries) {
        if (!fEntry.isFile()) continue;
        const match = CACHE_FILE_RE.exec(fEntry.name);
        if (!match) continue;
        const filePath = path.join(symbolDir, fEntry.name);
        try {
          const stat = fs.statSync(filePath);
          files.push({
            market: mEntry.name,
            symbol: sEntry.name,
            date: match[1],
            filePath,
            size: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        } catch {
          // Ignore files removed concurrently.
        }
      }
    }
  }
  return files;
}

class RateLimitBanError extends Error {
  constructor(message, retryAfterMs) {
    super(message);
    this.name = 'RateLimitBanError';
    this.status = 418;
    this.retryAfterMs = retryAfterMs;
  }
}

async function sleepWithAbortHelper(ms, signal, customSleepImpl) {
  throwIfAborted(signal);
  if (!(ms > 0)) return;
  if (customSleepImpl) {
    let onAbort;
    const abortPromise = signal
      ? new Promise((_, reject) => {
          onAbort = () => reject(abortError(signal));
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;
    try {
      const pending = Promise.resolve(customSleepImpl(ms, signal));
      if (abortPromise) await Promise.race([pending, abortPromise]);
      else await pending;
    } finally {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
    throwIfAborted(signal);
    return;
  }
  await new Promise((resolve, reject) => {
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError(signal));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const PAUSE_POLL_MS = 25;
const YIELD_LINES = 250;
const YIELD_BUDGET_MS = 8;
const TICK_BATCH_SIZE = 2000;

function yieldImmediate(signal) {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    let onAbort;
    const imm = setImmediate(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      resolve();
    });
    if (signal) {
      onAbort = () => {
        clearImmediate(imm);
        reject(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function waitIfPaused(signal, shouldPause, customSleepImpl = null) {
  throwIfAborted(signal);
  if (typeof shouldPause !== 'function') return;
  while (true) {
    throwIfAborted(signal);
    const paused = await shouldPause();
    if (!paused) break;
    await sleepWithAbortHelper(PAUSE_POLL_MS, signal, customSleepImpl);
  }
}

async function yieldAndPause(signal, shouldPause, customSleepImpl = null) {
  await yieldImmediate(signal);
  await waitIfPaused(signal, shouldPause, customSleepImpl);
}

function parseJsonlTickLine(line) {
  try {
    const item = JSON.parse(line);
    if (item && Number.isFinite(item.time) && item.price > 0 && item.qty >= 0) {
      return {
        time: item.time,
        price: item.price,
        qty: item.qty,
        side: normalizeSide(item.side) ?? 'ask',
        id: item.id ?? null,
      };
    }
  } catch {
    // Skip malformed cache line.
  }
  return null;
}

async function parseJsonlStream(stream, {
  signal,
  shouldPause,
  customSleepImpl,
  batchSize = TICK_BATCH_SIZE,
  yieldEveryLines = YIELD_LINES,
  onBatch,
  retain = true,
} = {}) {
  const ticks = retain ? [] : null;
  let batch = [];
  let lineCount = 0;
  let remainder = '';
  const decoder = new TextDecoder('utf-8');

  async function flushBatch() {
    if (!batch.length) return;
    const toEmit = batch;
    batch = [];
    if (typeof onBatch === 'function') {
      await onBatch(toEmit);
    }
  }

  let sliceStart = performance.now();
  async function maybeYield(force = false) {
    if (force || (performance.now() - sliceStart) >= YIELD_BUDGET_MS) {
      await yieldAndPause(signal, shouldPause, customSleepImpl);
      sliceStart = performance.now();
    }
  }

  async function processTextChunk(text, isFinal) {
    const combined = remainder ? remainder + text : text;
    let start = 0;
    const len = combined.length;
    while (start <= len) {
      const nl = combined.indexOf('\n', start);
      if (nl === -1) {
        if (!isFinal) {
          remainder = combined.slice(start);
        } else {
          const tail = combined.slice(start).trim();
          remainder = '';
          if (tail) {
            const tick = parseJsonlTickLine(tail);
            if (tick) {
              if (ticks) ticks.push(tick);
              if (onBatch) {
                batch.push(tick);
                if (batch.length >= batchSize) {
                  await flushBatch();
                  await maybeYield(false);
                }
              }
            }
          }
        }
        break;
      }

      const line = combined.slice(start, nl).trim();
      start = nl + 1;
      if (line) {
        const tick = parseJsonlTickLine(line);
        if (tick) {
          if (ticks) ticks.push(tick);
          if (onBatch) {
            batch.push(tick);
            if (batch.length >= batchSize) {
              await flushBatch();
              await maybeYield(false);
            }
          }
        }
      }

      lineCount += 1;
      if (lineCount >= yieldEveryLines) {
        lineCount = 0;
        await maybeYield(true);
      } else if ((lineCount & 63) === 0 && (performance.now() - sliceStart) >= YIELD_BUDGET_MS) {
        lineCount = 0;
        await maybeYield(true);
      }
    }
  }

  for await (const chunk of stream) {
    throwIfAborted(signal);
    const text = typeof chunk === 'string'
      ? chunk
      : decoder.decode(chunk, { stream: true });
    if (text) {
      await processTextChunk(text, false);
    }
  }
  const finalTail = decoder.decode();
  await processTextChunk(finalTail, true);
  await flushBatch();
  return ticks ?? [];
}

/**
 * Create a process-wide or isolated Binance weight rate limiter (<= 1,200/min).
 */
const PRIORITY_RESERVE_WEIGHT = 40;
const PRIORITY_IDLE_MS = 120_000;

export function createRateLimiter(options = {}) {
  const nowMs = typeof options.nowMs === 'function' ? options.nowMs : () => Date.now();
  const customSleepImpl = typeof options.sleepImpl === 'function' ? options.sleepImpl : null;
  const maxWeightPerMinute = Number.isFinite(options.maxWeightPerMinute) && options.maxWeightPerMinute > 0
    ? options.maxWeightPerMinute
    : MAX_WEIGHT_PER_MINUTE;

  const weightLog = [];
  let serverUsedWeight = 0;
  let serverWeightTs = 0;
  let blockedUntilMs = 0;
  let queueTail = Promise.resolve();
  // Headroom kept free of queued (aggTrades) requests while small priority requests are in use.
  let priorityUsedAt = -Infinity;
  let lastObservedNow = nowMs();

  function syncClock(now) {
    if (now < lastObservedNow) {
      const shift = lastObservedNow - now;
      for (let i = 0; i < weightLog.length; i++) {
        weightLog[i].ts -= shift;
      }
      if (serverWeightTs > 0) serverWeightTs = Math.max(0, serverWeightTs - shift);
      if (blockedUntilMs > 0) blockedUntilMs = Math.max(now, blockedUntilMs - shift);
      if (Number.isFinite(priorityUsedAt)) priorityUsedAt -= shift;
    }
    lastObservedNow = now;
  }

  function pruneWeightLog(now) {
    syncClock(now);
    while (weightLog.length > 0 && (now - weightLog[0].ts) >= MINUTE_MS) {
      weightLog.shift();
    }
  }

  async function acquireWeightLocked(weight, signal, shouldPause, onWait, opts = null) {
    const baseCap = Number.isFinite(opts?.maxWeightCap) && opts.maxWeightCap > 0
      ? Math.min(maxWeightPerMinute, Math.max(weight, opts.maxWeightCap))
      : maxWeightPerMinute;
    while (true) {
      const reserve = !opts?.priority && nowMs() - priorityUsedAt < PRIORITY_IDLE_MS ? PRIORITY_RESERVE_WEIGHT : 0;
      const cap = Math.max(weight, Math.min(baseCap, maxWeightPerMinute - reserve));
      throwIfAborted(signal);
      if (typeof shouldPause === 'function') {
        const paused = await shouldPause();
        if (paused) {
          await sleepWithAbortHelper(PAUSE_POLL_MS, signal, customSleepImpl);
          continue;
        }
      }
      const now = nowMs();
      syncClock(now);
      if (blockedUntilMs > now) {
        const blockWaitMs = blockedUntilMs - now;
        if (!customSleepImpl && blockWaitMs > 1000 && typeof onWait === 'function') {
          const wakeAt = blockedUntilMs;
          while (true) {
            throwIfAborted(signal);
            const rem = wakeAt - nowMs();
            if (rem <= 0) break;
            try { onWait({ waitMs: rem, usedWeight: serverUsedWeight, maxWeight: maxWeightPerMinute }); } catch {}
            await sleepWithAbortHelper(Math.min(1000, rem), signal, null);
          }
        } else {
          if (typeof onWait === 'function') {
            try { onWait({ waitMs: blockWaitMs, usedWeight: serverUsedWeight, maxWeight: maxWeightPerMinute }); } catch {}
          }
          await sleepWithAbortHelper(blockWaitMs, signal, customSleepImpl);
        }
        continue;
      }
      pruneWeightLog(now);

      let localUsed = 0;
      for (const entry of weightLog) localUsed += entry.weight;

      const sameMinute = serverWeightTs > 0 && Math.floor(now / MINUTE_MS) === Math.floor(serverWeightTs / MINUTE_MS);
      const serverActive = sameMinute && (now - serverWeightTs) < MINUTE_MS;
      const effectiveUsed = serverActive ? Math.max(localUsed, serverUsedWeight) : localUsed;

      if (effectiveUsed + weight <= cap) {
        weightLog.push({ ts: now, weight });
        if (serverActive) serverUsedWeight += weight;
        return;
      }

      let waitMs = 1000;
      if (serverActive && serverUsedWeight + weight > cap) {
        const nextMinuteMs = MINUTE_MS - (now % MINUTE_MS);
        waitMs = Math.max(1, nextMinuteMs === 0 ? MINUTE_MS : nextMinuteMs);
      } else if (weightLog.length > 0) {
        let toFree = effectiveUsed + weight - cap;
        let expireTs = weightLog[0].ts;
        for (const entry of weightLog) {
          toFree -= entry.weight;
          expireTs = entry.ts;
          if (toFree <= 0) break;
        }
        waitMs = Math.min(MINUTE_MS, Math.max(1, (expireTs + MINUTE_MS) - now));
      }

      if (!customSleepImpl && waitMs > 1000 && typeof onWait === 'function') {
        const wakeAt = now + waitMs;
        while (true) {
          throwIfAborted(signal);
          const rem = wakeAt - nowMs();
          if (rem <= 0) break;
          try { onWait({ waitMs: rem, usedWeight: effectiveUsed, maxWeight: maxWeightPerMinute }); } catch {}
          await sleepWithAbortHelper(Math.min(1000, rem), signal, null);
        }
      } else {
        if (typeof onWait === 'function') {
          try { onWait({ waitMs, usedWeight: effectiveUsed, maxWeight: maxWeightPerMinute }); } catch {}
        }
        await sleepWithAbortHelper(waitMs, signal, customSleepImpl);
      }
    }
  }

  function acquireWeight(weight, signal, shouldPause, onWait, opts = null) {
    throwIfAborted(signal);
    let onAbort;
    const waitTurn = signal
      ? new Promise((_, reject) => {
          onAbort = () => reject(abortError(signal));
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    const turnPromise = queueTail.then(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      return acquireWeightLocked(weight, signal, shouldPause, onWait, opts);
    });
    queueTail = turnPromise.catch(() => {});

    if (waitTurn) {
      return Promise.race([turnPromise, waitTurn]);
    }
    return turnPromise;
  }

  /**
   * Same per-minute budget, but does not wait behind the queued aggTrades requests.
   * Used for the light kline requests that fill the screen while the backfill is still running.
   */
  function acquirePriority(weight, signal) {
    priorityUsedAt = nowMs();
    return acquireWeightLocked(weight, signal, undefined, undefined, { priority: true });
  }

  function updateServerWeight(headers) {
    const raw = getHeader(headers, 'x-mbx-used-weight-1m');
    if (raw == null) return;
    const val = Number(raw);
    if (Number.isFinite(val) && val >= 0) {
      serverUsedWeight = val;
      serverWeightTs = nowMs();
    }
  }

  function applyBackoff(waitMs) {
    const ms = Number(waitMs);
    if (Number.isFinite(ms) && ms > 0) {
      blockedUntilMs = Math.max(blockedUntilMs, nowMs() + ms);
    }
  }

  return {
    acquireWeight,
    acquire: acquireWeight,
    acquirePriority,
    updateServerWeight,
    applyBackoff,
    maxWeightPerMinute,
  };
}

const defaultRateLimiter = createRateLimiter();

export function createUpbitRateLimiter(options = {}) {
  const nowMs = typeof options.nowMs === 'function' ? options.nowMs : () => Date.now();
  const customSleepImpl = typeof options.sleepImpl === 'function' ? options.sleepImpl : null;
  const maxPerSecond = Number.isFinite(options.maxPerSecond) && options.maxPerSecond > 0
    ? options.maxPerSecond
    : UPBIT_MAX_REQ_PER_SEC;
  const maxPerMinute = Number.isFinite(options.maxPerMinute) && options.maxPerMinute > 0
    ? options.maxPerMinute
    : UPBIT_MAX_REQ_PER_MIN;

  const secLog = [];
  const minLog = [];
  let blockedUntilMs = 0;
  let queueTail = Promise.resolve();

  function pruneLogs(now) {
    while (secLog.length > 0 && (now - secLog[0]) >= 1000) {
      secLog.shift();
    }
    while (minLog.length > 0 && (now - minLog[0]) >= MINUTE_MS) {
      minLog.shift();
    }
  }

  async function acquireLocked(signal, shouldPause) {
    while (true) {
      throwIfAborted(signal);
      if (typeof shouldPause === 'function') {
        const paused = await shouldPause();
        if (paused) {
          await sleepWithAbortHelper(PAUSE_POLL_MS, signal, customSleepImpl);
          continue;
        }
      }

      const now = nowMs();
      if (blockedUntilMs > now) {
        await sleepWithAbortHelper(blockedUntilMs - now, signal, customSleepImpl);
        continue;
      }

      pruneLogs(now);
      if (secLog.length < maxPerSecond && minLog.length < maxPerMinute) {
        secLog.push(now);
        minLog.push(now);
        return;
      }

      let waitMs = 100;
      if (secLog.length >= maxPerSecond) {
        waitMs = Math.max(waitMs, (secLog[0] + 1000) - now);
      }
      if (minLog.length >= maxPerMinute) {
        waitMs = Math.max(waitMs, (minLog[0] + MINUTE_MS) - now);
      }
      await sleepWithAbortHelper(Math.max(1, waitMs), signal, customSleepImpl);
    }
  }

  function acquire(signal, shouldPause) {
    throwIfAborted(signal);
    let onAbort;
    const waitTurn = signal
      ? new Promise((_, reject) => {
          onAbort = () => reject(abortError(signal));
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    const turnPromise = queueTail.then(() => {
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      return acquireLocked(signal, shouldPause);
    });
    queueTail = turnPromise.catch(() => {});

    if (waitTurn) {
      return Promise.race([turnPromise, waitTurn]);
    }
    return turnPromise;
  }

  function updateRemainingReq(headers) {
    const raw = getHeader(headers, 'remaining-req');
    if (typeof raw !== 'string' || !raw) return;
    const now = nowMs();
    const minMatch = raw.match(/\bmin=(\d+)/i);
    const secMatch = raw.match(/\bsec=(\d+)/i);
    if (minMatch && Number(minMatch[1]) === 0) {
      const nextMinWait = Math.max(1000, MINUTE_MS - (now % MINUTE_MS));
      blockedUntilMs = Math.max(blockedUntilMs, now + nextMinWait);
    } else if (secMatch && Number(secMatch[1]) === 0) {
      blockedUntilMs = Math.max(blockedUntilMs, now + 1000);
    }
  }

  return {
    acquire,
    updateRemainingReq,
  };
}

const defaultUpbitRateLimiter = createUpbitRateLimiter();

// Per-(cacheRoot, market, symbol, date) in-process mutex to serialize read-modify-write cache operations.
const dateMutexQueues = new Map();

async function withDateMutex(lockKey, signal, fn) {
  throwIfAborted(signal);
  const prev = dateMutexQueues.get(lockKey) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current, () => current);
  dateMutexQueues.set(lockKey, tail);

  try {
    if (signal) {
      await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError(signal));
          return;
        }
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          reject(abortError(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        prev.then(
          () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            resolve();
          },
          () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            resolve();
          }
        );
      });
    } else {
      await prev;
    }

    throwIfAborted(signal);
    return await fn();
  } finally {
    release();
    if (dateMutexQueues.get(lockKey) === tail) {
      dateMutexQueues.delete(lockKey);
    }
  }
}

/**
 * Create a Binance (USD-M futures & spot) historical trade backfill engine.
 */
export function createTradeBackfill(options = {}) {
  const dataDirectory = path.resolve(options.dataDirectory ?? path.join(process.cwd(), 'data'));
  const cacheRoot = path.join(dataDirectory, 'backfill-cache');
  const tickRecorder = options.tickRecorder ?? null;
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
  const nowMs = typeof options.nowMs === 'function' ? options.nowMs : () => Date.now();
  const customSleepImpl = typeof options.sleepImpl === 'function' ? options.sleepImpl : null;
  let keepDays = Number.isFinite(options.keepDays) && options.keepDays >= 0
    ? options.keepDays
    : DEFAULT_KEEP_DAYS;
  let maxCacheBytes = Number.isFinite(options.maxCacheBytes) && options.maxCacheBytes >= 0
    ? options.maxCacheBytes
    : DEFAULT_MAX_CACHE_BYTES;
  const onDiskFull = typeof options.onDiskFull === 'function' ? options.onDiskFull : null;
  const chunkWindowMs = Number.isFinite(options.chunkWindowMs) && options.chunkWindowMs > 0
    ? Math.floor(options.chunkWindowMs)
    : DEFAULT_CHUNK_WINDOW_MS;
  const maxChunkWindowMs = Number.isFinite(options.maxChunkWindowMs) && options.maxChunkWindowMs > 0
    ? Math.max(chunkWindowMs, Math.floor(options.maxChunkWindowMs))
    : Math.max(chunkWindowMs, DEFAULT_MAX_CHUNK_WINDOW_MS);
  const adaptiveWindow = options.adaptiveWindow !== false;
  const vision404TtlMs = Number.isFinite(options.vision404TtlMs) && options.vision404TtlMs >= 0
    ? options.vision404TtlMs
    : DEFAULT_VISION_404_TTL_MS;
  const enableMonthlyVision = options.enableMonthlyVision !== false;
  const monthlyVisionMinDays = Number.isFinite(options.monthlyVisionMinDays) && options.monthlyVisionMinDays >= 1
    ? Math.floor(options.monthlyVisionMinDays)
    : DEFAULT_MONTHLY_VISION_MIN_DAYS;

  const rateLimiter = options.rateLimiter
    ?? ((options.nowMs || options.sleepImpl)
      ? createRateLimiter({ nowMs, sleepImpl: customSleepImpl })
      : defaultRateLimiter);

  const upbitRateLimiter = options.upbitRateLimiter
    ?? ((options.nowMs || options.sleepImpl)
      ? createUpbitRateLimiter({ nowMs, sleepImpl: customSleepImpl })
      : defaultUpbitRateLimiter);

  const VISION_DAILY_404_CACHE_MAX = 2048;
  const VISION_MONTHLY_404_CACHE_MAX = 512;
  const vision404Cache = new Map();
  const visionMonthly404Cache = new Map();

  function setBoundedExpiryCache(cache, key, expiresAt, maxEntries, now) {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, expiresAt);
    if (cache.size <= maxEntries) return;
    for (const [k, exp] of cache) {
      if (exp <= now) cache.delete(k);
    }
    while (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function sleepWithAbort(ms, signal) {
    return sleepWithAbortHelper(ms, signal, customSleepImpl);
  }

  function acquireWeight(weight, signal, shouldPause, onWait, opts = null) {
    return rateLimiter.acquireWeight(weight, signal, shouldPause, onWait, opts);
  }

  function updateServerWeight(headers) {
    return rateLimiter.updateServerWeight(headers);
  }

  function parseRetryAfterMs(headers, now, attempt) {
    const raw = getHeader(headers, 'retry-after');
    if (raw != null) {
      const secs = Number(raw);
      if (Number.isFinite(secs) && secs >= 0) return Math.ceil(secs * 1000);
      const dateMs = Date.parse(raw);
      if (Number.isFinite(dateMs)) return Math.max(0, dateMs - now);
    }
    return Math.min(MINUTE_MS, 1000 * (2 ** attempt));
  }

  function cacheFilePath(market, symbol, dateStr) {
    return path.join(cacheRoot, safeSegment(market), safeSegment(symbol), `${dateStr}.jsonl.gz`);
  }

  function chunkFilePath(market, symbol, dateStr) {
    return path.join(cacheRoot, safeSegment(market), safeSegment(symbol), `${dateStr}.chunks.jsonl`);
  }

  function rangesFilePath(market, symbol, dateStr) {
    return path.join(cacheRoot, safeSegment(market), safeSegment(symbol), `${dateStr}.ranges.json`);
  }

  async function parseJsonlTicksAsync(text, opts = {}) {
    async function* textChunks() {
      const CHUNK = 65536;
      for (let i = 0; i < text.length; i += CHUNK) {
        yield text.slice(i, i + CHUNK);
      }
    }
    return parseJsonlStream(textChunks(), { customSleepImpl, ...opts });
  }

  async function readDailyCacheAsync(market, symbol, dateStr, opts = {}) {
    const filePath = cacheFilePath(market, symbol, dateStr);
    if (!fs.existsSync(filePath)) return null;
    const rs = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    const gunzip = zlib.createGunzip();
    rs.on('error', (err) => gunzip.destroy(err));
    rs.pipe(gunzip);
    try {
      return await parseJsonlStream(gunzip, { customSleepImpl, ...opts });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      return null;
    } finally {
      rs.destroy();
      gunzip.destroy();
    }
  }

  function readCoveredRanges(market, symbol, dateStr) {
    const filePath = rangesFilePath(market, symbol, dateStr);
    if (!fs.existsSync(filePath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed) ? parsed : parsed?.ranges;
      if (!Array.isArray(list)) return [];
      return mergeCoveredMsRanges(list);
    } catch {
      return null;
    }
  }

  function writeCoveredRanges(market, symbol, dateStr, ranges) {
    const filePath = rangesFilePath(market, symbol, dateStr);
    const dir = path.dirname(filePath);
    const merged = mergeCoveredMsRanges(ranges);
    const payload = JSON.stringify({ ranges: merged });
    const attemptWrite = () => {
      const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(tmpPath, payload);
        fs.renameSync(tmpPath, filePath);
      } catch (err) {
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
        throw err;
      }
    };
    try {
      attemptWrite();
    } catch (err) {
      const code = String(err?.code ?? '').toUpperCase();
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        try {
          if (onDiskFull) onDiskFull(err, 'trade-backfill');
          else pruneCache();
        } catch {}
        try { attemptWrite(); } catch {}
      }
    }
  }

  async function readChunkTicksAsync(market, symbol, dateStr, opts = {}) {
    const filePath = chunkFilePath(market, symbol, dateStr);
    if (!fs.existsSync(filePath)) return [];
    const rs = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    try {
      return await parseJsonlStream(rs, { customSleepImpl, ...opts });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      return [];
    } finally {
      rs.destroy();
    }
  }

  function appendChunkCache(market, symbol, dateStr, chunkTicks, rangeFromMs, rangeToMs, source = 'rest') {
    const chunksPath = chunkFilePath(market, symbol, dateStr);
    const dir = path.dirname(chunksPath);
    const doAppend = () => {
      fs.mkdirSync(dir, { recursive: true });
      if (chunkTicks && chunkTicks.length) {
        const CHUNK_LINES = 5000;
        if (chunkTicks.length <= CHUNK_LINES) {
          const payload = chunkTicks.map(t => JSON.stringify(t)).join('\n') + '\n';
          fs.appendFileSync(chunksPath, payload, 'utf8');
        } else {
          const fd = fs.openSync(chunksPath, 'a');
          try {
            for (let i = 0; i < chunkTicks.length; i += CHUNK_LINES) {
              const end = Math.min(i + CHUNK_LINES, chunkTicks.length);
              const lines = [];
              for (let j = i; j < end; j++) lines.push(JSON.stringify(chunkTicks[j]));
              fs.writeSync(fd, lines.join('\n') + '\n', undefined, 'utf8');
            }
          } finally {
            fs.closeSync(fd);
          }
        }
      }
    };
    try {
      doAppend();
    } catch (err) {
      const code = String(err?.code ?? '').toUpperCase();
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        try {
          if (onDiskFull) onDiskFull(err, 'trade-backfill');
          else pruneCache();
        } catch {}
        try {
          doAppend();
        } catch {
          return;
        }
      } else {
        return;
      }
    }
    const existingRanges = readCoveredRanges(market, symbol, dateStr) ?? [];
    existingRanges.push({ from: rangeFromMs, to: rangeToMs, source });
    writeCoveredRanges(market, symbol, dateStr, existingRanges);
  }

  function removeChunkFiles(market, symbol, dateStr) {
    try {
      const cPath = chunkFilePath(market, symbol, dateStr);
      if (fs.existsSync(cPath)) fs.unlinkSync(cPath);
    } catch {}
    try {
      const rPath = rangesFilePath(market, symbol, dateStr);
      if (fs.existsSync(rPath)) fs.unlinkSync(rPath);
    } catch {}
  }

  async function dedupeAndSortTicksAsync(ticks, signal, shouldPause) {
    const seen = new Set();
    const out = [];
    let isSorted = true;
    let prev = null;
    let sliceStart = performance.now();
    for (let i = 0; i < ticks.length; i++) {
      const t = ticks[i];
      if (t && Number.isFinite(t.time) && t.price > 0 && t.qty >= 0) {
        const key = t.id != null
          ? `id:${t.id}`
          : `t:${t.time}|${t.price}|${t.qty}|${t.side ?? ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          if (isSorted && prev && ((t.time < prev.time) || (t.time === prev.time && compareIds(t.id, prev.id) < 0))) {
            isSorted = false;
          }
          prev = t;
          out.push(t);
        }
      }
      if (((i + 1) % YIELD_LINES === 0) || (((i + 1) & 127) === 0 && (performance.now() - sliceStart) >= YIELD_BUDGET_MS)) {
        await yieldAndPause(signal, shouldPause, customSleepImpl);
        sliceStart = performance.now();
      }
    }
    await yieldAndPause(signal, shouldPause, customSleepImpl);
    if (!isSorted) {
      if (out.length <= 4000) {
        out.sort((a, b) => (a.time - b.time) || compareIds(a.id, b.id));
      } else {
        // Chunked async bottom-up merge sort to avoid >50ms event loop stalls on large unsorted caches.
        const n = out.length;
        const cmp = (a, b) => (a.time - b.time) || compareIds(a.id, b.id);
        let src = out;
        let dst = new Array(n);
        const RUN = 1024;
        sliceStart = performance.now();
        for (let start = 0; start < n; start += RUN) {
          const end = Math.min(start + RUN, n);
          const slice = src.slice(start, end);
          slice.sort(cmp);
          for (let j = 0; j < slice.length; j++) src[start + j] = slice[j];
          if ((performance.now() - sliceStart) >= YIELD_BUDGET_MS) {
            await yieldAndPause(signal, shouldPause, customSleepImpl);
            sliceStart = performance.now();
          }
        }
        for (let width = RUN; width < n; width *= 2) {
          for (let left = 0; left < n; left += 2 * width) {
            const mid = Math.min(left + width, n);
            const right = Math.min(left + 2 * width, n);
            let i = left;
            let j = mid;
            let k = left;
            while (i < mid && j < right) {
              if (cmp(src[i], src[j]) <= 0) dst[k++] = src[i++];
              else dst[k++] = src[j++];
            }
            while (i < mid) dst[k++] = src[i++];
            while (j < right) dst[k++] = src[j++];
            if ((performance.now() - sliceStart) >= YIELD_BUDGET_MS) {
              await yieldAndPause(signal, shouldPause, customSleepImpl);
              sliceStart = performance.now();
            }
          }
          const tmp = src;
          src = dst;
          dst = tmp;
        }
        if (src !== out) {
          for (let i = 0; i < n; i++) out[i] = src[i];
        }
      }
    }
    await yieldAndPause(signal, shouldPause, customSleepImpl);
    return out;
  }

  async function compactDayCacheIfComplete(market, symbol, dateStr, signal, shouldPause) {
    const dayStartMs = utcDayStartMs(dateStr);
    const dayEndMs = dayStartMs + DAY_MS - 1;
    const ranges = readCoveredRanges(market, symbol, dateStr);
    if (!ranges || ranges.length !== 1) return;
    if (ranges[0].from > dayStartMs || ranges[0].to < dayEndMs) return;

    const existingGz = (await readDailyCacheAsync(market, symbol, dateStr, { signal, shouldPause, retain: true })) ?? [];
    const chunkTicks = await readChunkTicksAsync(market, symbol, dateStr, { signal, shouldPause, retain: true });
    const merged = await dedupeAndSortTicksAsync(existingGz.concat(chunkTicks), signal, shouldPause);
    await writeDailyCacheAsync(market, symbol, dateStr, merged, signal, shouldPause, true, true);
    removeChunkFiles(market, symbol, dateStr);
  }

  async function writeDailyCacheAsync(market, symbol, dateStr, newTicks, signal, shouldPause, alreadyMerged = false, allowEmpty = false) {
    if (!newTicks.length && !allowEmpty) return;
    const filePath = cacheFilePath(market, symbol, dateStr);
    const dir = path.dirname(filePath);
    let merged;
    if (alreadyMerged) {
      merged = newTicks;
    } else {
      const existing = (await readDailyCacheAsync(market, symbol, dateStr, { signal, shouldPause, retain: true })) ?? [];
      merged = await dedupeAndSortTicksAsync(existing.length ? existing.concat(newTicks) : newTicks, signal, shouldPause);
    }
    if (!merged.length && !allowEmpty) return;

    const writeOnce = async () => {
      const writer = createGzipLineWriter(filePath);
      let sliceStart = performance.now();
      try {
        for (let i = 0; i < merged.length; i++) {
          writer.pushLine(JSON.stringify(merged[i]));
          if (((i + 1) % YIELD_LINES === 0) || (((i + 1) & 127) === 0 && (performance.now() - sliceStart) >= YIELD_BUDGET_MS)) {
            await writer.flushIfNeeded(false);
            await yieldAndPause(signal, shouldPause, customSleepImpl);
            sliceStart = performance.now();
          }
        }
        await writer.finish();
      } catch (err) {
        await writer.abort();
        throw err;
      }
    };
    try {
      await writeOnce();
    } catch (err) {
      const code = String(err?.code ?? '').toUpperCase();
      if (code === 'ENOSPC' || code === 'EDQUOT') {
        try {
          if (onDiskFull) onDiskFull(err, 'trade-backfill');
          else pruneCache();
        } catch {}
        if (!signal?.aborted) {
          try { await writeOnce(); } catch (retryErr) {
            if (retryErr?.name === 'AbortError' || signal?.aborted) throw retryErr;
          }
        }
      } else if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
    }
  }

  function pruneOrphanTmpFiles(dir) {
    let removed = 0;
    let freed = 0;
    const cutoffMs = nowMs() - 5 * MINUTE_MS;
    const walk = (cur) => {
      let entries;
      try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        const full = path.join(cur, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && entry.name.endsWith('.tmp')) {
          try {
            const st = fs.statSync(full);
            if (st.mtimeMs <= cutoffMs) {
              fs.unlinkSync(full);
              removed += 1;
              freed += st.size;
            }
          } catch {}
        }
      }
    };
    walk(dir);
    return { removed, freed };
  }

  function pruneCache() {
    const orphan = pruneOrphanTmpFiles(cacheRoot);
    let deletedFiles = orphan.removed;
    let freedBytes = orphan.freed;
    const files = listCacheFiles(cacheRoot);
    const cutoffDate = toUtcDate(nowMs() - keepDays * DAY_MS);

    // Group files by (market, symbol, date) so chunks/ranges/gz for a date are pruned atomically.
    const groupsMap = new Map();
    for (const file of files) {
      const key = `${file.market}\0${file.symbol}\0${file.date}`;
      let group = groupsMap.get(key);
      if (!group) {
        group = {
          market: file.market,
          symbol: file.symbol,
          date: file.date,
          files: [],
          totalSize: 0,
          mtimeMs: file.mtimeMs,
        };
        groupsMap.set(key, group);
      }
      group.files.push(file);
      group.totalSize += file.size;
      if (file.mtimeMs < group.mtimeMs) {
        group.mtimeMs = file.mtimeMs;
      }
    }

    const keptGroups = [];
    let totalBytes = 0;

    function deleteGroupFiles(group) {
      // Unlink .ranges.json first so a partial failure never leaves phantom coverage.
      const ordered = [...group.files].sort((a, b) => {
        const aIsRanges = a.filePath.endsWith('.ranges.json') ? 0 : 1;
        const bIsRanges = b.filePath.endsWith('.ranges.json') ? 0 : 1;
        return aIsRanges - bIsRanges;
      });
      const remaining = [];
      for (const file of ordered) {
        try {
          fs.unlinkSync(file.filePath);
          deletedFiles += 1;
          freedBytes += file.size;
        } catch {
          remaining.push(file);
        }
      }
      return remaining;
    }

    for (const group of groupsMap.values()) {
      if (group.date < cutoffDate) {
        const remaining = deleteGroupFiles(group);
        if (remaining.length) {
          const remSize = remaining.reduce((acc, f) => acc + f.size, 0);
          totalBytes += remSize;
          keptGroups.push({
            ...group,
            files: remaining,
            totalSize: remSize,
          });
        }
      } else {
        keptGroups.push(group);
        totalBytes += group.totalSize;
      }
    }

    if (totalBytes > maxCacheBytes) {
      keptGroups.sort((a, b) => {
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        return a.mtimeMs - b.mtimeMs;
      });
      for (const group of keptGroups) {
        if (totalBytes <= maxCacheBytes) break;
        const remaining = deleteGroupFiles(group);
        const removedSize = group.totalSize - remaining.reduce((acc, f) => acc + f.size, 0);
        totalBytes -= removedSize;
      }
    }

    // Clean up orphaned .tmp files left by interrupted writes/crashes.
    if (fs.existsSync(cacheRoot)) {
      const staleBefore = nowMs() - STALE_TMP_MS;
      try {
        for (const mEntry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
          if (!mEntry.isDirectory()) continue;
          const mDir = path.join(cacheRoot, mEntry.name);
          for (const sEntry of fs.readdirSync(mDir, { withFileTypes: true })) {
            if (!sEntry.isDirectory()) continue;
            const sDir = path.join(mDir, sEntry.name);
            for (const fEntry of fs.readdirSync(sDir, { withFileTypes: true })) {
              if (!fEntry.isFile() || !fEntry.name.endsWith('.tmp')) continue;
              const tmpFull = path.join(sDir, fEntry.name);
              try {
                const st = fs.statSync(tmpFull);
                if (st.mtimeMs <= staleBefore) {
                  fs.unlinkSync(tmpFull);
                  deletedFiles += 1;
                  freedBytes += st.size;
                }
              } catch {}
            }
          }
        }
      } catch {}
    }

    return { deletedFiles, freedBytes, totalBytes };
  }

  async function fetchVisionDailyZip(market, symbol, dateStr, signal, shouldPause, streamOpts = null) {
    throwIfAborted(signal);
    const cacheKey = `${market}:${symbol}:${dateStr}`;
    const negativeExpiresAt = vision404Cache.get(cacheKey);
    if (negativeExpiresAt != null) {
      if (nowMs() < negativeExpiresAt) {
        return { notFound: true, ticks: [], cached404: true };
      }
      vision404Cache.delete(cacheKey);
    }

    const scope = market === 'spot' ? 'spot' : 'futures/um';
    const url = `${VISION_BASE}/${scope}/daily/aggTrades/${encodeURIComponent(symbol)}/${encodeURIComponent(symbol)}-aggTrades-${dateStr}.zip`;
    let response = null;
    for (let vAttempt = 0; ; vAttempt++) {
      throwIfAborted(signal);
      try {
        response = await fetchImpl(url, { signal });
      } catch (err) {
        if (isRetryableNetworkError(err, signal) && vAttempt < MAX_VISION_NETWORK_RETRIES) {
          await sleepWithAbort(500 * (3 ** vAttempt), signal);
          continue;
        }
        throw err;
      }
      throwIfAborted(signal);
      if (response.status === 404) {
        if (vision404TtlMs > 0) {
          const now = nowMs();
          setBoundedExpiryCache(vision404Cache, cacheKey, now + vision404TtlMs, VISION_DAILY_404_CACHE_MAX, now);
        }
        return { notFound: true, ticks: [] };
      }
      if (isRetryableHttpStatus(response.status) && vAttempt < MAX_VISION_NETWORK_RETRIES) {
        await sleepWithAbort(500 * (3 ** vAttempt), signal);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Binance Vision HTTP ${response.status} for ${dateStr}`);
      }
      break;
    }

    const streamToCachePath = typeof streamOpts?.streamToCachePath === 'string' && streamOpts.streamToCachePath
      ? streamOpts.streamToCachePath
      : null;
    const collectTicks = !streamToCachePath;
    const ticks = [];
    const cacheWriter = streamToCachePath ? createGzipLineWriter(streamToCachePath) : null;
    const onTickBatch = typeof streamOpts?.onTickBatch === 'function' ? streamOpts.onTickBatch : null;
    const streamRanges = Array.isArray(streamOpts?.ranges) && streamOpts.ranges.length ? streamOpts.ranges : null;
    let streamBatch = onTickBatch ? [] : null;
    let lineRemainder = '';
    let headerChecked = false;
    let csvSeen = false;
    let unzipError = null;
    let csvLineCount = 0;
    const decodedChunks = [];
    const decoder = new TextDecoder('utf-8');

    function parseCsvLine(line) {
      if (!line) return;
      const parts = line.split(',');
      if (!headerChecked) {
        headerChecked = true;
        const first = parts[0]?.trim() ?? '';
        if (!first || !/^-?\d+$/.test(first)) {
          return; // Skip CSV header row.
        }
      }
      if (parts.length < 7) return;
      const rawId = parts[0].trim();
      const idNum = Number(rawId);
      const id = Number.isSafeInteger(idNum) ? idNum : rawId;
      const price = Number(parts[1]);
      const qty = Number(parts[2]);
      const rawTs = Number(parts[5]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(rawTs)) return;
      if (!(price > 0) || !(qty >= 0)) return;
      const time = parseRawTimestampToSec(rawTs);
      const side = parts[6].trim().toLowerCase() === 'true' ? 'bid' : 'ask';
      const tick = { time, price, qty, side, id };
      if (collectTicks) ticks.push(tick);
      if (cacheWriter) cacheWriter.pushLine(JSON.stringify(tick));
      if (streamBatch) {
        let matched = !streamRanges;
        if (streamRanges) {
          for (let r = 0; r < streamRanges.length; r++) {
            if (time >= streamRanges[r][0] && time < streamRanges[r][1]) {
              matched = true;
              break;
            }
          }
        }
        if (matched) {
          streamBatch.push(tick);
          if (streamBatch.length >= TICK_BATCH_SIZE) {
            const toEmit = streamBatch;
            streamBatch = [];
            onTickBatch(toEmit);
          }
        }
      }
    }

    let csvSliceStart = performance.now();
    async function drainCsvQueue() {
      while (decodedChunks.length > 0) {
        const { text, isFinal } = decodedChunks.shift();
        const combined = lineRemainder ? lineRemainder + text : text;
        let start = 0;
        const len = combined.length;
        while (start <= len) {
          const nl = combined.indexOf('\n', start);
          if (nl === -1) {
            if (!isFinal) {
              lineRemainder = combined.slice(start);
            } else {
              const tail = combined.slice(start).trim();
              lineRemainder = '';
              parseCsvLine(tail);
            }
            break;
          }
          parseCsvLine(combined.slice(start, nl).trim());
          start = nl + 1;
          csvLineCount += 1;
          if (csvLineCount >= YIELD_LINES || ((csvLineCount & 63) === 0 && (performance.now() - csvSliceStart) >= YIELD_BUDGET_MS)) {
            csvLineCount = 0;
            if (cacheWriter) await cacheWriter.flushIfNeeded(false);
            await yieldAndPause(signal, shouldPause, customSleepImpl);
            csvSliceStart = performance.now();
          }
        }
      }
    }

    const unzipper = new Unzip();
    unzipper.register(UnzipInflate);
    unzipper.register(UnzipPassThrough);
    unzipper.onfile = (file) => {
      if (csvSeen || (file.name.includes('.') && !file.name.toLowerCase().endsWith('.csv'))) {
        return;
      }
      csvSeen = true;
      file.ondata = (err, chunk, final) => {
        if (err) {
          unzipError = err;
          return;
        }
        if (chunk && chunk.length) {
          decodedChunks.push({ text: decoder.decode(chunk, { stream: !final }), isFinal: final });
        } else if (final) {
          decodedChunks.push({ text: decoder.decode(), isFinal: true });
        }
      };
      file.start();
    };

    try {
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const onAbort = () => {
        reader.cancel().catch(() => {});
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        while (true) {
          throwIfAborted(signal);
          const { done, value } = await reader.read();
          if (done) {
            unzipper.push(new Uint8Array(0), true);
            if (unzipError) throw unzipError;
            await drainCsvQueue();
            break;
          }
          if (value && value.length) {
            unzipper.push(value, false);
          }
          if (unzipError) throw unzipError;
          await drainCsvQueue();
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    } else {
      const buf = new Uint8Array(await response.arrayBuffer());
      const CHUNK = 16384;
      if (buf.length === 0) {
        unzipper.push(new Uint8Array(0), true);
        if (unzipError) throw unzipError;
        await drainCsvQueue();
      } else {
        for (let i = 0; i < buf.length; i += CHUNK) {
          throwIfAborted(signal);
          const end = Math.min(i + CHUNK, buf.length);
          unzipper.push(buf.subarray(i, end), end >= buf.length);
          if (unzipError) throw unzipError;
          await drainCsvQueue();
          if (end < buf.length) {
            await yieldAndPause(signal, shouldPause, customSleepImpl);
          }
        }
      }
    }

    } catch (err) {
      if (cacheWriter) await cacheWriter.abort();
      throw err;
    }

    if (unzipError) {
      if (cacheWriter) await cacheWriter.abort();
      throw unzipError;
    }
    try {
      throwIfAborted(signal);
      if (streamBatch && streamBatch.length > 0) {
        const toEmit = streamBatch;
        streamBatch = [];
        onTickBatch(toEmit);
      }
      if (cacheWriter) {
        await cacheWriter.finish();
      }
    } catch (err) {
      if (cacheWriter) await cacheWriter.abort();
      throw err;
    }
    return { notFound: false, ticks, streamedToCache: Boolean(cacheWriter) };
  }

  async function fetchVisionMonthlyZip(market, symbol, monthStr, signal, shouldPause) {
    throwIfAborted(signal);
    const cacheKey = `${market}:${symbol}:${monthStr}`;
    const negativeExpiresAt = visionMonthly404Cache.get(cacheKey);
    if (negativeExpiresAt != null) {
      if (nowMs() < negativeExpiresAt) {
        return { notFound: true, byDay: new Map(), cached404: true };
      }
      visionMonthly404Cache.delete(cacheKey);
    }

    const scope = market === 'spot' ? 'spot' : 'futures/um';
    const url = `${VISION_BASE}/${scope}/monthly/aggTrades/${encodeURIComponent(symbol)}/${encodeURIComponent(symbol)}-aggTrades-${monthStr}.zip`;
    const response = await fetchImpl(url, { signal });
    throwIfAborted(signal);

    if (response.status === 404) {
      if (vision404TtlMs > 0) {
        const now = nowMs();
        setBoundedExpiryCache(visionMonthly404Cache, cacheKey, now + vision404TtlMs, VISION_MONTHLY_404_CACHE_MAX, now);
      }
      return { notFound: true, byDay: new Map() };
    }
    if (!response.ok) {
      throw new Error(`Binance Vision monthly HTTP ${response.status} for ${monthStr}`);
    }

    const byDay = new Map();
    let lineRemainder = '';
    let headerChecked = false;
    let csvSeen = false;
    let unzipError = null;
    let csvLineCount = 0;
    const decodedChunks = [];
    const decoder = new TextDecoder('utf-8');

    function parseCsvLine(line) {
      if (!line) return;
      const parts = line.split(',');
      if (!headerChecked) {
        headerChecked = true;
        const first = parts[0]?.trim() ?? '';
        if (!first || !/^-?\d+$/.test(first)) {
          return;
        }
      }
      if (parts.length < 7) return;
      const rawId = parts[0].trim();
      const idNum = Number(rawId);
      const id = Number.isSafeInteger(idNum) ? idNum : rawId;
      const price = Number(parts[1]);
      const qty = Number(parts[2]);
      const rawTs = Number(parts[5]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(rawTs)) return;
      if (!(price > 0) || !(qty >= 0)) return;
      const time = parseRawTimestampToSec(rawTs);
      const side = parts[6].trim().toLowerCase() === 'true' ? 'bid' : 'ask';
      const dateStr = toUtcDate(Math.floor(time * 1000));
      let arr = byDay.get(dateStr);
      if (!arr) {
        arr = [];
        byDay.set(dateStr, arr);
      }
      arr.push({ time, price, qty, side, id });
    }

    let csvSliceStart = performance.now();
    async function drainCsvQueue() {
      while (decodedChunks.length > 0) {
        const { text, isFinal } = decodedChunks.shift();
        const combined = lineRemainder ? lineRemainder + text : text;
        let start = 0;
        const len = combined.length;
        while (start <= len) {
          const nl = combined.indexOf('\n', start);
          if (nl === -1) {
            if (!isFinal) {
              lineRemainder = combined.slice(start);
            } else {
              const tail = combined.slice(start).trim();
              lineRemainder = '';
              parseCsvLine(tail);
            }
            break;
          }
          parseCsvLine(combined.slice(start, nl).trim());
          start = nl + 1;
          csvLineCount += 1;
          if (csvLineCount >= YIELD_LINES || ((csvLineCount & 63) === 0 && (performance.now() - csvSliceStart) >= YIELD_BUDGET_MS)) {
            csvLineCount = 0;
            await yieldAndPause(signal, shouldPause, customSleepImpl);
            csvSliceStart = performance.now();
          }
        }
      }
    }

    const unzipper = new Unzip();
    unzipper.register(UnzipInflate);
    unzipper.register(UnzipPassThrough);
    unzipper.onfile = (file) => {
      if (csvSeen || (file.name.includes('.') && !file.name.toLowerCase().endsWith('.csv'))) {
        return;
      }
      csvSeen = true;
      file.ondata = (err, chunk, final) => {
        if (err) {
          unzipError = err;
          return;
        }
        if (chunk && chunk.length) {
          decodedChunks.push({ text: decoder.decode(chunk, { stream: !final }), isFinal: final });
        } else if (final) {
          decodedChunks.push({ text: decoder.decode(), isFinal: true });
        }
      };
      file.start();
    };

    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const onAbort = () => { reader.cancel().catch(() => {}); };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        while (true) {
          throwIfAborted(signal);
          const { done, value } = await reader.read();
          if (done) {
            unzipper.push(new Uint8Array(0), true);
            if (unzipError) throw unzipError;
            await drainCsvQueue();
            break;
          }
          if (value && value.length) {
            unzipper.push(value, false);
          }
          if (unzipError) throw unzipError;
          await drainCsvQueue();
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
      }
    } else {
      const buf = new Uint8Array(await response.arrayBuffer());
      const CHUNK = 16384;
      if (buf.length === 0) {
        unzipper.push(new Uint8Array(0), true);
        if (unzipError) throw unzipError;
        await drainCsvQueue();
      } else {
        for (let i = 0; i < buf.length; i += CHUNK) {
          throwIfAborted(signal);
          const end = Math.min(i + CHUNK, buf.length);
          unzipper.push(buf.subarray(i, end), end >= buf.length);
          if (unzipError) throw unzipError;
          await drainCsvQueue();
          if (end < buf.length) {
            await yieldAndPause(signal, shouldPause, customSleepImpl);
          }
        }
      }
    }

    if (unzipError) throw unzipError;
    throwIfAborted(signal);
    return { notFound: false, byDay };
  }

  function weightForMarket(market) {
    return market === 'spot' ? SPOT_WEIGHT_PER_REQUEST : WEIGHT_PER_REQUEST;
  }

  async function fetchRestPage(url, signal, shouldPause, onRateLimitWait, requestWeight = WEIGHT_PER_REQUEST, weightOpts = null) {
    let attempt429 = 0;
    let attempt418 = 0;
    let attemptNet = 0;

    while (true) {
      throwIfAborted(signal);
      await acquireWeight(requestWeight, signal, shouldPause, onRateLimitWait, weightOpts);
      throwIfAborted(signal);

      let response;
      try {
        response = await fetchImpl(url, { signal });
      } catch (err) {
        if (isRetryableNetworkError(err, signal) && attemptNet < MAX_NETWORK_RETRIES) {
          const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, 500 * (2 ** attemptNet));
          try { onRateLimitWait?.({ waitMs, status: 0, networkError: true }); } catch {}
          attemptNet += 1;
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw err;
      }
      updateServerWeight(response.headers);
      throwIfAborted(signal);

      if (response.status === 429) {
        if (attempt429 >= MAX_429_RETRIES) {
          const err = new Error(`Binance REST rate limit exceeded (429) after ${attempt429} retries`);
          err.status = 429;
          throw err;
        }
        const waitMs = parseRetryAfterMs(response.headers, nowMs(), attempt429);
        rateLimiter.applyBackoff?.(waitMs);
        try { onRateLimitWait?.({ waitMs, status: 429 }); } catch {}
        attempt429 += 1;
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (response.status === 418) {
        const waitMs = parseRetryAfterMs(response.headers, nowMs(), attempt418);
        rateLimiter.applyBackoff?.(Math.min(waitMs, MAX_418_WAIT_MS));
        if (waitMs > MAX_418_WAIT_MS || attempt418 >= MAX_418_RETRIES) {
          throw new RateLimitBanError(
            `Binance REST IP ban (418), retryAfterMs=${waitMs}`,
            waitMs
          );
        }
        try { onRateLimitWait?.({ waitMs, status: 418 }); } catch {}
        attempt418 += 1;
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (isRetryableHttpStatus(response.status)) {
        if (attemptNet < MAX_NETWORK_RETRIES) {
          const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, parseRetryAfterMs(response.headers, nowMs(), attemptNet));
          try { onRateLimitWait?.({ waitMs, status: response.status, networkError: true }); } catch {}
          attemptNet += 1;
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw Object.assign(new Error(`Binance REST HTTP ${response.status}`), { status: response.status });
      }

      if (!response.ok) {
        const err = new Error(`Binance REST HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }

      try {
        return await response.json();
      } catch (err) {
        if (isRetryableNetworkError(err, signal) && attemptNet < MAX_NETWORK_RETRIES) {
          const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, 500 * (2 ** attemptNet));
          try { onRateLimitWait?.({ waitMs, status: 0, networkError: true }); } catch {}
          attemptNet += 1;
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw err;
      }
    }
  }

  async function fetchUpbitPage(url, signal, shouldPause) {
    let attempt429 = 0;
    let attemptNet = 0;

    while (true) {
      throwIfAborted(signal);
      await upbitRateLimiter.acquire(signal, shouldPause);
      throwIfAborted(signal);

      let response;
      try {
        response = await fetchImpl(url, { signal });
      } catch (err) {
        if (isRetryableNetworkError(err, signal) && attemptNet < MAX_NETWORK_RETRIES) {
          const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, 500 * (2 ** attemptNet));
          attemptNet += 1;
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw err;
      }
      upbitRateLimiter.updateRemainingReq(response.headers);
      throwIfAborted(signal);

      if (response.status === 429) {
        if (attempt429 >= MAX_429_RETRIES) {
          const err = new Error(`Upbit REST rate limit exceeded (429) after ${attempt429} retries`);
          err.status = 429;
          throw err;
        }
        const waitMs = parseRetryAfterMs(response.headers, nowMs(), attempt429);
        attempt429 += 1;
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (isRetryableHttpStatus(response.status) && attemptNet < MAX_NETWORK_RETRIES) {
        const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, parseRetryAfterMs(response.headers, nowMs(), attemptNet));
        attemptNet += 1;
        await sleepWithAbort(waitMs, signal);
        continue;
      }

      if (!response.ok) {
        const err = new Error(`Upbit REST HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }

      try {
        if (typeof response.text === 'function') {
          return parseUpbitJson(await response.text());
        }
        return await response.json();
      } catch (err) {
        if (isRetryableNetworkError(err, signal) && attemptNet < MAX_NETWORK_RETRIES) {
          const waitMs = Math.min(MAX_NETWORK_BACKOFF_MS, 500 * (2 ** attemptNet));
          attemptNet += 1;
          await sleepWithAbort(waitMs, signal);
          continue;
        }
        throw err;
      }
    }
  }

  async function fetchUpbitRange(symbol, fromMs, toMs, signal, { onPage, onWindowComplete, shouldPause, shouldYield } = {}) {
    const minFrom = Math.floor(fromMs);
    let winEnd = Math.floor(toMs);
    const todayStartMs = utcDayStartMs(toUtcDate(nowMs()));
    const dayStartMs = utcDayStartMs(toUtcDate(winEnd));
    const daysAgo = Math.round((todayStartMs - dayStartMs) / DAY_MS);
    if (daysAgo < 0 || daysAgo > UPBIT_MAX_DAYS_AGO) {
      return;
    }

    let cursor = null;
    let prevCursor = null;
    let pendingCacheTicks = [];

    while (winEnd >= minFrom) {
      throwIfAborted(signal);
      if (typeof shouldYield === 'function' && shouldYield()) {
        return { yielded: true, remainingFrom: minFrom, remainingTo: winEnd };
      }
      await waitIfPaused(signal, shouldPause, customSleepImpl);

      const params = new URLSearchParams({
        market: symbol,
        count: String(UPBIT_PAGE_COUNT),
        to: new Date(winEnd).toISOString().slice(11, 19),
      });
      if (daysAgo > 0) {
        params.set('daysAgo', String(daysAgo));
      }
      if (cursor != null) {
        params.set('cursor', cursor);
      }

      const rows = await fetchUpbitPage(`${UPBIT_REST_URL}?${params.toString()}`, signal, shouldPause);
      if (!Array.isArray(rows) || rows.length === 0) {
        if (onWindowComplete) {
          onWindowComplete({ winStart: minFrom, winEnd, ticks: [] });
        }
        break;
      }

      const pageTicks = [];
      let oldestTimeMs = Infinity;
      let oldestId = null;
      let passedMinFrom = false;

      // Upbit returns newest -> oldest; iterate in reverse to emit chronological order.
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        if (!r || typeof r !== 'object') continue;
        const tMs = Number(r.timestamp);
        const price = Number(r.trade_price);
        const qty = Number(r.trade_volume);
        if (!Number.isFinite(tMs) || !(price > 0) || !(qty >= 0)) continue;
        if (tMs < oldestTimeMs) oldestTimeMs = tMs;
        if (i === rows.length - 1 && r.sequential_id != null) {
          oldestId = String(r.sequential_id);
        }
        if (tMs < minFrom) {
          passedMinFrom = true;
          continue;
        }
        if (tMs <= winEnd) {
          const side = r.ask_bid === 'BID' ? 'ask' : r.ask_bid === 'ASK' ? 'bid' : undefined;
          const id = r.sequential_id != null ? String(r.sequential_id) : null;
          pageTicks.push({
            time: tMs / 1000,
            price,
            qty,
            side,
            id,
          });
        }
      }

      if (pageTicks.length && onPage) {
        onPage(pageTicks, { winStart: Math.max(minFrom, Number.isFinite(oldestTimeMs) ? oldestTimeMs : minFrom), winEnd });
      }

      const done = passedMinFrom
        || rows.length < UPBIT_PAGE_COUNT
        || oldestId == null
        || oldestId === prevCursor
        || !Number.isFinite(oldestTimeMs);

      const flushTicks = pendingCacheTicks.length ? pendingCacheTicks.concat(pageTicks) : pageTicks;
      if (done) {
        pendingCacheTicks = [];
        if (onWindowComplete) {
          onWindowComplete({ winStart: minFrom, winEnd, ticks: flushTicks });
        }
        break;
      }

      // Leave oldestTimeMs uncovered (+1ms) so any same-ms trades on the next page are not skipped on resume.
      const coveredStart = Math.max(minFrom, oldestTimeMs + 1);
      if (coveredStart <= winEnd) {
        pendingCacheTicks = [];
        if (onWindowComplete) {
          onWindowComplete({ winStart: coveredStart, winEnd, ticks: flushTicks });
        }
      } else {
        // Entire 500-trade page fell within the same millisecond; retain for next flush so cache never loses ticks.
        pendingCacheTicks = flushTicks;
      }

      prevCursor = cursor;
      cursor = oldestId;
      winEnd = Math.min(winEnd, oldestTimeMs);
      await yieldAndPause(signal, shouldPause, customSleepImpl);
    }
  }

  async function fetchRestRange(market, symbol, fromMs, toMs, signal, { onPage, onPagePersist, onWindowComplete, shouldPause, onRateLimitWait, windowMs, maxWeightCap, shouldYield } = {}) {
    if (market === 'upbit') {
      return fetchUpbitRange(symbol, fromMs, toMs, signal, { onPage, onWindowComplete, shouldPause, shouldYield });
    }
    const baseUrl = REST_BASE[market];
    const minFrom = Math.floor(fromMs);
    let winEnd = Math.floor(toMs);
    const baseWindowMs = Number.isFinite(windowMs) && windowMs >= 30_000 ? Math.floor(windowMs) : chunkWindowMs;
    let currentWindowMs = baseWindowMs;
    let lowLiquidityStreak = 0;
    let expandedFromLowLiq = false;
    let prevWindowFirstId = null;

    while (winEnd >= minFrom) {
      throwIfAborted(signal);
      if (typeof shouldYield === 'function' && shouldYield()) {
        return { yielded: true, remainingFrom: minFrom, remainingTo: winEnd };
      }
      await waitIfPaused(signal, shouldPause, customSleepImpl);
      const winStart = Math.max(minFrom, winEnd - currentWindowMs + 1);
      let unsavedTicks = [];
      let windowTickCount = 0;
      let persistFrom = winStart;
      let nextFromId = null;
      let pageCount = 0;
      let windowFirstId = null;

      while (true) {
        throwIfAborted(signal);
        const params = new URLSearchParams({ symbol, limit: '1000' });
        if (nextFromId != null) {
          params.set('fromId', String(nextFromId));
        } else {
          params.set('startTime', String(winStart));
          params.set('endTime', String(winEnd));
        }

        const rows = await fetchRestPage(`${baseUrl}?${params.toString()}`, signal, shouldPause, onRateLimitWait, weightForMarket(market), maxWeightCap ? { maxWeightCap } : null);
        pageCount += 1;
        if (!Array.isArray(rows) || rows.length === 0) {
          break;
        }

        const pageTicks = [];
        let lastId = null;
        let lastTimeMs = winStart;
        let passedWinEnd = false;

        for (const r of rows) {
          const tMs = Number(r.T);
          const price = Number(r.p);
          const qty = Number(r.q);
          if (!Number.isFinite(tMs) || !(price > 0) || !(qty >= 0)) continue;
          lastId = r.a;
          lastTimeMs = tMs;
          const idReachedPrev = nextFromId != null
            && prevWindowFirstId != null
            && windowFirstId != null
            && windowFirstId < prevWindowFirstId
            && r.a != null
            && BigInt(r.a) >= prevWindowFirstId;
          if (tMs > winEnd || idReachedPrev) {
            passedWinEnd = true;
            continue;
          }
          if (tMs >= winStart && tMs <= winEnd) {
            if (windowFirstId === null && r.a != null) {
              try { windowFirstId = BigInt(r.a); } catch {}
            }
            pageTicks.push({
              time: tMs / 1000,
              price,
              qty,
              side: r.m ? 'bid' : 'ask',
              id: r.a,
            });
          }
        }

        if (pageTicks.length) {
          windowTickCount += pageTicks.length;
          for (let i = 0; i < pageTicks.length; i++) unsavedTicks.push(pageTicks[i]);
          if (onPage) onPage(pageTicks, { winStart, winEnd, lastTimeMs });
        }

        let reachedPrevWindow = false;
        if (prevWindowFirstId != null && windowFirstId != null && windowFirstId < prevWindowFirstId && lastId != null) {
          try { reachedPrevWindow = (BigInt(lastId) + 1n) >= prevWindowFirstId; } catch {}
        }
        const isLastPage = passedWinEnd || reachedPrevWindow || lastTimeMs > winEnd || rows.length < 1000;
        if (!isLastPage && onPagePersist && lastTimeMs > persistFrom) {
          // Binance aggTrades paginate ascending by fromId: [persistFrom, lastTimeMs - 1] is complete.
          const safeEndMs = lastTimeMs - 1;
          const toFlush = [];
          const keepTail = [];
          for (let i = 0; i < unsavedTicks.length; i++) {
            const tk = unsavedTicks[i];
            if (tk.time * 1000 <= safeEndMs) toFlush.push(tk);
            else keepTail.push(tk);
          }
          onPagePersist({ winStart: persistFrom, winEnd: safeEndMs, ticks: toFlush });
          persistFrom = lastTimeMs;
          unsavedTicks = keepTail;
        }

        if (isLastPage) {
          break;
        }

        if (typeof shouldYield === 'function' && shouldYield()) {
          return { yielded: true, remainingFrom: minFrom, remainingTo: winEnd };
        }

        if (lastId != null) {
          nextFromId = typeof lastId === 'number' ? lastId + 1 : String(BigInt(lastId) + 1n);
        } else {
          break;
        }

        await yieldAndPause(signal, shouldPause, customSleepImpl);
      }

      if (onWindowComplete) {
        onWindowComplete({ winStart: persistFrom, winEnd, ticks: unsavedTicks, fullWinStart: winStart });
      }

      if (windowFirstId !== null) {
        prevWindowFirstId = windowFirstId;
      }

      if (adaptiveWindow) {
        if (pageCount <= 1 && windowTickCount <= LOW_LIQUIDITY_TICK_THRESHOLD) {
          lowLiquidityStreak += 1;
          if (lowLiquidityStreak >= LOW_LIQUIDITY_STREAK_FOR_EXPAND) {
            currentWindowMs = Math.min(maxChunkWindowMs, currentWindowMs * 2);
            expandedFromLowLiq = true;
          }
        } else {
          lowLiquidityStreak = 0;
          const baseHighTargetMs = Math.min(maxChunkWindowMs, chunkWindowMs);
          if (expandedFromLowLiq && currentWindowMs > baseHighTargetMs && pageCount >= 5) {
            currentWindowMs = baseHighTargetMs;
            expandedFromLowLiq = false;
          } else if (pageCount >= 2 && currentWindowMs < baseHighTargetMs) {
            // High-volume window: expand from 2-min live-adjacent window up to chunkWindowMs after Window 1.
            currentWindowMs = Math.min(baseHighTargetMs, Math.max(chunkWindowMs, currentWindowMs * 2));
          } else if (!expandedFromLowLiq && chunkWindowMs >= DEFAULT_CHUNK_WINDOW_MS && pageCount >= 10) {
            // Sustained high-volume (>10 pages/window): widen up to 30m to cut boundary overshoot waste,
            // since onPagePersist already streams and persists every 1,000-trade page incrementally.
            const sustainedTargetMs = Math.min(maxChunkWindowMs, Math.max(chunkWindowMs, 30 * MINUTE_MS));
            if (currentWindowMs < sustainedTargetMs) {
              currentWindowMs = Math.min(sustainedTargetMs, currentWindowMs * 2);
            }
          } else if (currentWindowMs > baseHighTargetMs && pageCount >= 5 && pageCount < 10) {
            currentWindowMs = baseHighTargetMs;
          }
        }
      }

      winEnd = winStart - 1;
      await yieldAndPause(signal, shouldPause, customSleepImpl);
    }
  }

  async function readFromTickRecorder(market, symbol, fromMs, toMs, signal) {
    if (!tickRecorder || (typeof tickRecorder.streamRecords !== 'function' && typeof tickRecorder.readRecords !== 'function')) {
      return { ticks: [], uncoveredRanges: [[fromMs, toMs]], coveredRanges: [] };
    }
    const ticks = [];
    const pushTradeRec = rec => {
      if (rec?.type !== 'trade') return;
      const tMs = toTimestampMs(rec.t);
      const price = Number(rec.px);
      const qty = Number(rec.qty);
      if (!Number.isFinite(tMs) || !(price > 0) || !(qty >= 0)) return;
      ticks.push({
        time: tMs / 1000,
        price,
        qty,
        side: normalizeSide(rec.side) ?? 'ask',
        id: rec.id ?? null,
      });
    };
    if (typeof tickRecorder.streamRecords === 'function') {
      await tickRecorder.streamRecords({
        market,
        symbol,
        from: fromMs,
        to: toMs,
        types: ['trade'],
        signal,
        onRecord: pushTradeRec,
      });
    } else {
      const records = tickRecorder.readRecords({ market, symbol, from: fromMs, to: toMs });
      for (const rec of records) pushTradeRec(rec);
    }
    if (!ticks.length) {
      return { ticks: [], uncoveredRanges: [[fromMs, toMs]], coveredRanges: [] };
    }
    ticks.sort((a, b) => (a.time - b.time) || compareIds(a.id, b.id));
    const segments = [];
    let segStartMs = Math.floor(ticks[0].time * 1000);
    let segEndMs = Math.ceil(ticks[0].time * 1000);
    for (let i = 1; i < ticks.length; i++) {
      const tFloorMs = Math.floor(ticks[i].time * 1000);
      const tCeilMs = Math.ceil(ticks[i].time * 1000);
      if (tFloorMs - segEndMs > TICK_RECORDER_GAP_MS) {
        segments.push([segStartMs, segEndMs]);
        segStartMs = tFloorMs;
        segEndMs = tCeilMs;
      } else if (tCeilMs > segEndMs) {
        segEndMs = tCeilMs;
      }
    }
    segments.push([segStartMs, segEndMs]);

    const uncoveredRanges = [];
    if (segments[0][0] - fromMs > EDGE_TOLERANCE_MS) {
      uncoveredRanges.push([fromMs, segments[0][0] - 1]);
    }
    for (let i = 0; i < segments.length - 1; i++) {
      uncoveredRanges.push([segments[i][1] + 1, segments[i + 1][0] - 1]);
    }
    const lastSegEndMs = segments[segments.length - 1][1];
    if (toMs - lastSegEndMs > EDGE_TOLERANCE_MS) {
      uncoveredRanges.push([lastSegEndMs + 1, toMs]);
    }
    const coveredRanges = [];
    for (const [s, e] of segments) {
      const cFrom = Math.max(fromMs, s);
      const cTo = Math.min(toMs, e);
      if (cFrom <= cTo) {
        coveredRanges.push({ from: cFrom / 1000, to: cTo / 1000, source: 'tickRecorder' });
      }
    }
    return {
      ticks,
      uncoveredRanges,
      coveredRanges,
    };
  }

  async function backfill({ market, symbol, from, to, priorityFrom, visibleFrom, visibleTo, signal, onProgress, onTicks, retainTicks = true, shouldPause, maxWeightCap, skipCachedRanges = null, priorityController = null } = {}) {
    throwIfAborted(signal);
    if (!symbol || (market !== 'crypto' && market !== 'spot' && market !== 'upbit')) {
      const isEquity = market === 'kr' || market === 'us';
      return {
        state: 'completed',
        ticks: [],
        fetchedTicks: 0,
        coveredFrom: null,
        coveredTo: null,
        partialRanges: [],
        ...(isEquity ? {
          sampleOnly: true,
          reason: '주식 종목은 과거 틱 백필을 지원하지 않아 실시간·공개 체결 표본으로만 집계됩니다.',
        } : {}),
      };
    }

    const todayUtc = toUtcDate(nowMs());
    const rawFromMs = toTimestampMs(from);
    const toMs = toTimestampMs(to);
    const minUpbitFromMs = utcDayStartMs(todayUtc) - UPBIT_MAX_DAYS_AGO * DAY_MS;
    const upbitClamped = market === 'upbit' && Number.isFinite(rawFromMs) && rawFromMs < minUpbitFromMs;
    const fromMs = upbitClamped ? minUpbitFromMs : rawFromMs;
    const backfillReason = upbitClamped ? '업비트는 최근 7일 이내 체결만 백필할 수 있습니다.' : undefined;
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      return {
        state: 'completed',
        ticks: [],
        fetchedTicks: 0,
        coveredFrom: null,
        coveredTo: null,
        partialRanges: [],
        ...(backfillReason ? { reason: backfillReason } : {}),
      };
    }

    const visFromMs = toTimestampMs(visibleFrom);
    const visToMs = toTimestampMs(visibleTo);
    const prioFromMs = toTimestampMs(priorityFrom);
    const hasPriorityWindow = (Number.isFinite(visFromMs) && Number.isFinite(visToMs) && visFromMs <= visToMs)
      || Number.isFinite(prioFromMs);
    const pStart = Number.isFinite(visFromMs) && Number.isFinite(visToMs)
      ? Math.max(fromMs, visFromMs)
      : (Number.isFinite(prioFromMs) ? Math.max(fromMs, prioFromMs) : fromMs);
    const pEnd = Number.isFinite(visFromMs) && Number.isFinite(visToMs)
      ? Math.min(toMs, visToMs)
      : toMs;

    const totalMs = Math.max(1, toMs - fromMs);
    const backfillStartedAt = nowMs();
    let completedMs = 0;
    let inProgressMs = 0;
    let currentPhase = 'cache';
    const allTicks = [];
    let fetchedTicksCount = 0;
    const partialRanges = [];
    const normalizedSkipRanges = Array.isArray(skipCachedRanges) && skipCachedRanges.length > 0
      ? skipCachedRanges
          .filter(r => r && Number.isFinite(r.from) && Number.isFinite(r.to) && r.from <= r.to)
          .map(r => ({ from: r.from, to: r.to }))
      : null;

    function isCoveredBySkipRanges(fMs, tMs) {
      if (!normalizedSkipRanges || !(fMs <= tMs)) return false;
      return subtractRanges(fMs, tMs, normalizedSkipRanges).length === 0;
    }

    function pushAll(dst, src) {
      if (!Array.isArray(src) || !src.length) return;
      for (let i = 0; i < src.length; i++) dst.push(src[i]);
    }

    function emitTicks(batch) {
      if (typeof onTicks !== 'function' || !Array.isArray(batch) || !batch.length) return;
      try {
        onTicks(batch);
      } catch {
        // Never let tick listener break backfill.
      }
    }

    function recordAndEmitTicks(batch) {
      if (!Array.isArray(batch) || !batch.length) return;
      if (retainTicks) {
        pushAll(allTicks, batch);
      } else {
        fetchedTicksCount += batch.length;
      }
      if (batch.length <= TICK_BATCH_SIZE) {
        emitTicks(batch);
      } else {
        for (let i = 0; i < batch.length; i += TICK_BATCH_SIZE) {
          emitTicks(batch.slice(i, i + TICK_BATCH_SIZE));
        }
      }
    }

    function buildStatus(state, extra = {}) {
      const merged = mergeRanges(partialRanges);
      const coveredFrom = merged.length ? Math.min(...merged.map(r => r.from)) : null;
      const coveredTo = merged.length ? Math.max(...merged.map(r => r.to)) : null;
      const progress = state === 'completed'
        ? 1
        : Math.min(0.99, Math.max(0, (completedMs + inProgressMs) / totalMs));
      const elapsedMs = Math.max(0, nowMs() - backfillStartedAt);
      let etaMs = extra.etaMs;
      if (etaMs === undefined) {
        if (state === 'completed') {
          etaMs = 0;
        } else if (progress >= 0.003 && progress < 1 && elapsedMs > 0) {
          etaMs = Math.max(0, Math.round((elapsedMs * (1 - progress)) / progress));
        }
      }
      if (Number.isFinite(extra.retryAfterMs) && extra.retryAfterMs > 0) {
        etaMs = Number.isFinite(etaMs) ? Math.max(etaMs, extra.retryAfterMs) : extra.retryAfterMs;
      }
      const phase = extra.phase ?? (state === 'completed' ? 'done' : currentPhase);
      const weightLimitPerMin = Number.isFinite(rateLimiter?.maxWeightPerMinute)
        ? rateLimiter.maxWeightPerMinute
        : MAX_WEIGHT_PER_MINUTE;
      return {
        state,
        phase,
        progress,
        fetchedTicks: retainTicks ? allTicks.length : fetchedTicksCount,
        coveredFrom,
        coveredTo,
        partialRanges: merged,
        weightLimitPerMin,
        ...(Number.isFinite(etaMs) ? { etaMs, remainingMs: etaMs } : {}),
        ...(backfillReason ? { reason: backfillReason } : {}),
        ...extra,
      };
    }

    function emitProgress(state, extra) {
      if (typeof onProgress !== 'function') return;
      try {
        onProgress(buildStatus(state, extra));
      } catch {
        // Never let progress listener break backfill.
      }
    }

    emitProgress('running');

    try {
      // 1. Local tickRecorder
      const recResult = await readFromTickRecorder(market, symbol, fromMs, toMs, signal);
      if (recResult.ticks.length) {
        recordAndEmitTicks(recResult.ticks);
        pushAll(partialRanges, recResult.coveredRanges);
        const recCoveredMs = recResult.coveredRanges.reduce((acc, r) => acc + Math.max(0, (r.to - r.from) * 1000), 0);
        completedMs += recCoveredMs;
        emitProgress('running');
      }

      // 2-4. Process each uncovered range day-by-day (newest -> oldest)
      let orderedUncovered = [...recResult.uncoveredRanges].reverse();
      if (hasPriorityWindow && pStart <= pEnd) {
        const prioRanges = [];
        const restRanges = [];
        for (const [gFrom, gTo] of orderedUncovered) {
          if (gTo < pStart || gFrom > pEnd) {
            restRanges.push([gFrom, gTo]);
          } else {
            if (gTo > pEnd) restRanges.push([pEnd + 1, gTo]);
            prioRanges.push([Math.max(gFrom, pStart), Math.min(gTo, pEnd)]);
            if (gFrom < pStart) restRanges.push([gFrom, pStart - 1]);
          }
        }
        orderedUncovered = prioRanges.concat(restRanges);
      }
      const reversedUncovered = orderedUncovered;
      const preloadedCompleteDays = new Set();
      const preEmittedPartialDays = new Set();
      const emittedCacheByDate = new Map();

      function recordEmittedCache(dateStr, fMs, tMs) {
        if (!(fMs <= tMs)) return;
        const prev = emittedCacheByDate.get(dateStr) ?? [];
        prev.push({ from: Math.floor(fMs), to: Math.floor(tMs), source: 'cache' });
        emittedCacheByDate.set(dateStr, mergeCoveredMsRanges(prev));
      }

      function getUnemittedCacheGaps(dateStr, fMs, tMs) {
        const emitted = emittedCacheByDate.get(dateStr);
        if (!emitted || !emitted.length) return [[Math.floor(fMs), Math.floor(tMs)]];
        return subtractRanges(fMs, tMs, emitted);
      }

      // 1b. Fast Cache-First Pre-pass: immediately emit already-cached disk days across the full range
      // Group split segments by UTC date so today's .chunks.jsonl / .jsonl.gz is read at most once per date.
      if (reversedUncovered.length > 0) {
        currentPhase = 'cache';
        const seenPreloadDates = new Set();
        const preloadByDate = new Map();
        for (const [gapFromMs, gapToMs] of reversedUncovered) {
          for (const day of enumerateUtcDays(gapFromMs, gapToMs).reverse()) {
            const dayKey = `${day.date}:${day.fromMs}:${day.toMs}`;
            if (seenPreloadDates.has(dayKey)) continue;
            seenPreloadDates.add(dayKey);
            let group = preloadByDate.get(day.date);
            if (!group) {
              group = [];
              preloadByDate.set(day.date, group);
            }
            group.push({
              day,
              dayKey,
              dayFromSec: day.fromMs / 1000,
              dayToSec: day.toMs / 1000,
              dayNextSec: (day.toMs + 1) / 1000,
            });
          }
        }

        for (const [dateStr, entries] of preloadByDate) {
          throwIfAborted(signal);
          const isCompletedDay = dateStr < todayUtc;
          const savedRanges = readCoveredRanges(market, symbol, dateStr);
          if (savedRanges === null && isCompletedDay && fs.existsSync(cacheFilePath(market, symbol, dateStr))) {
            const needRead = [];
            for (const e of entries) {
              if (!retainTicks && isCoveredBySkipRanges(e.day.fromMs, e.day.toMs)) {
                partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'cache' });
                completedMs += Math.max(1, e.day.toMs - e.day.fromMs);
                preloadedCompleteDays.add(e.dayKey);
                recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
              } else {
                needRead.push(e);
              }
            }
            if (!needRead.length) {
              emitProgress('running', { phase: 'cache' });
              continue;
            }
            await waitIfPaused(signal, shouldPause, customSleepImpl);
            const secRanges = needRead.map(e => [e.dayFromSec, e.dayNextSec]);
            if (!retainTicks) {
              const gzRes = await readDailyCacheAsync(market, symbol, dateStr, {
                signal,
                shouldPause,
                retain: false,
                onBatch: (batch) => {
                  const inRange = batch.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                  if (inRange.length) recordAndEmitTicks(inRange);
                },
              });
              if (gzRes !== null) {
                for (const e of needRead) {
                  partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'cache' });
                  completedMs += Math.max(1, e.day.toMs - e.day.fromMs);
                  preloadedCompleteDays.add(e.dayKey);
                  recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
                }
                emitProgress('running', { phase: 'cache' });
              }
            } else {
              const gzCached = await readDailyCacheAsync(market, symbol, dateStr, {
                signal,
                shouldPause,
                retain: true,
              });
              if (gzCached !== null) {
                const inRange = gzCached.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                if (inRange.length) recordAndEmitTicks(inRange);
                for (const e of needRead) {
                  partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'cache' });
                  completedMs += Math.max(1, e.day.toMs - e.day.fromMs);
                  preloadedCompleteDays.add(e.dayKey);
                  recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
                }
                emitProgress('running', { phase: 'cache' });
              }
            }
          } else if (savedRanges !== null && savedRanges.length > 0) {
            const needRead = [];
            const completeEntries = [];
            const partialTodayEntries = [];
            for (const e of entries) {
              const subGaps = subtractRanges(e.day.fromMs, e.day.toMs, savedRanges);
              const cachedOverlaps = [];
              for (const r of savedRanges) {
                const ovF = Math.max(e.day.fromMs, r.from);
                const ovT = Math.min(e.day.toMs, r.to);
                if (ovF <= ovT) cachedOverlaps.push([ovF, ovT]);
              }
              const allCachedAlreadyLoaded = !retainTicks && cachedOverlaps.length > 0
                && cachedOverlaps.every(([ovF, ovT]) => isCoveredBySkipRanges(ovF, ovT));
              if (subGaps.length === 0) {
                completeEntries.push({ e, cachedOverlaps, allCachedAlreadyLoaded });
                if (!allCachedAlreadyLoaded) needRead.push(e);
              } else if (!isCompletedDay) {
                partialTodayEntries.push({ e, cachedOverlaps, allCachedAlreadyLoaded });
                if (!allCachedAlreadyLoaded) needRead.push(e);
              }
            }
            if (!completeEntries.length && !partialTodayEntries.length) continue;

            if (needRead.length > 0) {
              await waitIfPaused(signal, shouldPause, customSleepImpl);
              const secRanges = needRead.map(e => [e.dayFromSec, e.dayNextSec]);
              if (!retainTicks) {
                const seenIds = new Set();
                let hadGz = false;
                await readDailyCacheAsync(market, symbol, dateStr, {
                  signal,
                  shouldPause,
                  retain: false,
                  onBatch: (batch) => {
                    const inRange = [];
                    for (let i = 0; i < batch.length; i++) {
                      const t = batch[i];
                      if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                        hadGz = true;
                        if (t.id != null) seenIds.add(String(t.id));
                        inRange.push(t);
                      }
                    }
                    if (inRange.length) recordAndEmitTicks(inRange);
                  },
                });
                await readChunkTicksAsync(market, symbol, dateStr, {
                  signal,
                  shouldPause,
                  retain: false,
                  onBatch: (batch) => {
                    const inRange = [];
                    for (let i = 0; i < batch.length; i++) {
                      const t = batch[i];
                      if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                        if (hadGz && t.id != null && seenIds.has(String(t.id))) continue;
                        inRange.push(t);
                      }
                    }
                    if (inRange.length) recordAndEmitTicks(inRange);
                  },
                });
              } else {
                const gzCached = await readDailyCacheAsync(market, symbol, dateStr, { signal, shouldPause, retain: true });
                const chunkTicks = await readChunkTicksAsync(market, symbol, dateStr, { signal, shouldPause, retain: true });
                const combined = await dedupeAndSortTicksAsync((gzCached ?? []).concat(chunkTicks), signal, shouldPause);
                const inRange = combined.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                if (inRange.length) recordAndEmitTicks(inRange);
              }
            }

            for (const { e, cachedOverlaps } of completeEntries) {
              for (const [ovF, ovT] of cachedOverlaps) {
                partialRanges.push({ from: ovF / 1000, to: ovT / 1000, source: 'cache' });
                completedMs += Math.max(0, ovT - ovF + 1);
                recordEmittedCache(dateStr, ovF, ovT);
              }
              preloadedCompleteDays.add(e.dayKey);
            }
            if (completeEntries.length && isCompletedDay) {
              await compactDayCacheIfComplete(market, symbol, dateStr, signal, shouldPause);
            }
            for (const { e, cachedOverlaps } of partialTodayEntries) {
              for (const [ovF, ovT] of cachedOverlaps) {
                partialRanges.push({ from: ovF / 1000, to: ovT / 1000, source: 'cache' });
                completedMs += Math.max(0, ovT - ovF + 1);
                recordEmittedCache(dateStr, ovF, ovT);
              }
              preEmittedPartialDays.add(e.dayKey);
            }
            emitProgress('running', { phase: 'cache' });
          }
        }
      }

      const hasExplicitVisibleWindow = Number.isFinite(visFromMs) && Number.isFinite(visToMs) && visFromMs <= visToMs;
      const priorityWindowMs = adaptiveWindow ? Math.min(chunkWindowMs, 2 * 60_000) : chunkWindowMs;

      let visionPassPromise = null;
      let visionPassError = null;
      const visionAttemptedDates = new Set();

      async function runRestGap(day, subFrom, subTo, { isPriority = false, onRateLimitTriggerVision = false, allowYield = true } = {}) {
        currentPhase = 'rest';
        let windowCompletedSpan = 0;
        let savedAny = false;
        const restRes = await fetchRestRange(market, symbol, subFrom, subTo, signal, {
          shouldPause,
          windowMs: isPriority ? priorityWindowMs : chunkWindowMs,
          maxWeightCap,
          shouldYield: (allowYield && priorityController && typeof priorityController.hasPendingPriority === 'function')
            ? () => Boolean(priorityController.hasPendingPriority())
            : null,
          onRateLimitWait: ({ waitMs, status, networkError }) => {
            if (!networkError && onRateLimitTriggerVision && !visionPassPromise && market !== 'upbit') {
              visionPassPromise = runZeroWeightVisionPass().catch(err => {
                if (err?.name !== 'AbortError' && !signal?.aborted) {
                  visionPassError = err;
                }
              });
            }
            const sec = Math.max(1, Math.ceil((waitMs || 1000) / 1000));
            if (networkError) {
              const prefix = status >= 400
                ? `Binance HTTP ${status} 일시 오류 재시도 대기 중`
                : '네트워크 일시 오류 재시도 대기 중';
              emitProgress('running', {
                phase: 'retry',
                rateLimited: false,
                retryAfterMs: waitMs,
                reason: `${prefix} (약 ${sec}초 후 자동 재개)`,
              });
              return;
            }
            const prefix = status === 429 || status === 418
              ? `Binance HTTP ${status} 속도 제한 대기 중`
              : 'Binance 속도 제한 대기 중';
            emitProgress('running', {
              phase: 'rate_limit',
              rateLimited: true,
              retryAfterMs: waitMs,
              reason: `${prefix} (약 ${sec}초 후 자동 재개)`,
            });
          },
          onPage: (pageTicks, meta) => {
            currentPhase = 'rest';
            recordAndEmitTicks(pageTicks);
            if (meta && Number.isFinite(meta.lastTimeMs) && Number.isFinite(meta.winStart)) {
              inProgressMs = Math.max(0, Math.min(Math.max(1, meta.winEnd - meta.winStart + 1), meta.lastTimeMs - meta.winStart));
            }
            emitProgress('running', { phase: 'rest', rateLimited: false, reason: '' });
          },
          onPagePersist: ({ winStart: pStartMs, winEnd: pEndMs, ticks: pTicks }) => {
            currentPhase = 'rest';
            appendChunkCache(market, symbol, day.date, pTicks, pStartMs, pEndMs, 'rest');
            if (pTicks.length) savedAny = true;
            const span = Math.max(0, pEndMs - pStartMs + 1);
            windowCompletedSpan += span;
            completedMs += span;
            inProgressMs = 0;
            partialRanges.push({ from: pStartMs / 1000, to: pEndMs / 1000, source: 'rest' });
            recordEmittedCache(day.date, pStartMs, pEndMs);
            emitProgress('running', { phase: 'rest', rateLimited: false, reason: '' });
          },
          onWindowComplete: ({ winStart, winEnd, ticks: winTicks }) => {
            currentPhase = 'rest';
            if (winStart <= winEnd) {
              appendChunkCache(market, symbol, day.date, winTicks, winStart, winEnd, 'rest');
              if (winTicks.length) savedAny = true;
              const span = Math.max(0, winEnd - winStart + 1);
              windowCompletedSpan += span;
              completedMs += span;
              partialRanges.push({ from: winStart / 1000, to: winEnd / 1000, source: 'rest' });
              recordEmittedCache(day.date, winStart, winEnd);
            }
            inProgressMs = 0;
            emitProgress('running', { phase: 'rest', rateLimited: false, reason: '' });
          },
        });
        return {
          savedAny,
          windowCompletedSpan,
          yielded: Boolean(restRes?.yielded),
          remainingFrom: restRes?.remainingFrom,
          remainingTo: restRes?.remainingTo,
        };
      }

      async function emitCachedDayForDynamic(day, isCompletedDay, savedNow) {
        const dayFromSec = day.fromMs / 1000;
        const dayToSec = day.toMs / 1000;
        const dayNextSec = (day.toMs + 1) / 1000;
        if (savedNow === null && isCompletedDay && fs.existsSync(cacheFilePath(market, symbol, day.date))) {
          const unemitted = getUnemittedCacheGaps(day.date, day.fromMs, day.toMs);
          const needEmit = unemitted.filter(([f, t]) => retainTicks || !isCoveredBySkipRanges(f, t));
          if (needEmit.length > 0) {
            const secRanges = needEmit.map(([f, t]) => [f / 1000, (t + 1) / 1000]);
            if (!retainTicks) {
              await readDailyCacheAsync(market, symbol, day.date, {
                signal,
                shouldPause,
                retain: false,
                onBatch: (batch) => {
                  const inRange = batch.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                  if (inRange.length) recordAndEmitTicks(inRange);
                },
              });
            } else {
              const gzCached = await readDailyCacheAsync(market, symbol, day.date, { signal, shouldPause, retain: true });
              if (gzCached) {
                const inRange = gzCached.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                if (inRange.length) recordAndEmitTicks(inRange);
              }
            }
            for (const [f, t] of needEmit) {
              partialRanges.push({ from: f / 1000, to: t / 1000, source: 'cache' });
              recordEmittedCache(day.date, f, t);
            }
            emitProgress('running', { phase: 'cache' });
          }
          return true;
        }
        if (savedNow !== null && savedNow.length > 0) {
          const unemittedOverlaps = [];
          for (const r of savedNow) {
            const ovF = Math.max(day.fromMs, r.from);
            const ovT = Math.min(day.toMs, r.to);
            if (ovF > ovT) continue;
            for (const [uf, ut] of getUnemittedCacheGaps(day.date, ovF, ovT)) {
              if (retainTicks || !isCoveredBySkipRanges(uf, ut)) {
                unemittedOverlaps.push([uf, ut]);
              }
            }
          }
          if (unemittedOverlaps.length > 0) {
            const secRanges = unemittedOverlaps.map(([f, t]) => [f / 1000, (t + 1) / 1000]);
            const seenIds = new Set();
            let hadGz = false;
            await readDailyCacheAsync(market, symbol, day.date, {
              signal,
              shouldPause,
              retain: false,
              onBatch: (batch) => {
                const inRange = [];
                for (let i = 0; i < batch.length; i++) {
                  const t = batch[i];
                  if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                    hadGz = true;
                    if (t.id != null) seenIds.add(String(t.id));
                    inRange.push(t);
                  }
                }
                if (inRange.length) recordAndEmitTicks(inRange);
              },
            });
            await readChunkTicksAsync(market, symbol, day.date, {
              signal,
              shouldPause,
              retain: false,
              onBatch: (batch) => {
                const inRange = [];
                for (let i = 0; i < batch.length; i++) {
                  const t = batch[i];
                  if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                    if (hadGz && t.id != null && seenIds.has(String(t.id))) continue;
                    inRange.push(t);
                  }
                }
                if (inRange.length) recordAndEmitTicks(inRange);
              },
            });
            for (const [f, t] of unemittedOverlaps) {
              partialRanges.push({ from: f / 1000, to: t / 1000, source: 'cache' });
              recordEmittedCache(day.date, f, t);
            }
            emitProgress('running', { phase: 'cache' });
          }
        }
        return false;
      }

      async function tryVisionForDynamicDay(day) {
        if (market === 'upbit' || day.date >= todayUtc || visionAttemptedDates.has(day.date)) {
          return false;
        }
        visionAttemptedDates.add(day.date);
        const dayFromSec = day.fromMs / 1000;
        const dayToSec = day.toMs / 1000;
        const dayNextSec = (day.toMs + 1) / 1000;
        currentPhase = 'vision';
        emitProgress('running', { phase: 'vision', reason: `Binance Vision 일별 파일 수신 중 (${day.date})` });
        let vision = null;
        const targetCachePath = cacheFilePath(market, symbol, day.date);
        const streamToCachePath = !fs.existsSync(targetCachePath) ? targetCachePath : null;
        try {
          vision = await fetchVisionDailyZip(market, symbol, day.date, signal, shouldPause, {
            ranges: [[dayFromSec, dayNextSec]],
            streamToCachePath,
            onTickBatch: (batch) => recordAndEmitTicks(batch),
          });
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
          vision = { notFound: true };
        }
        if (vision && !vision.notFound) {
          if (!vision.streamedToCache) {
            await writeDailyCacheAsync(market, symbol, day.date, vision.ticks, signal, shouldPause, false, true);
          }
          removeChunkFiles(market, symbol, day.date);
          pruneCache();
          partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'vision' });
          recordEmittedCache(day.date, day.fromMs, day.toMs);
          emitProgress('running', { phase: 'vision' });
          return true;
        }
        return false;
      }

      async function runRestGapWithYield(day, subFrom, subTo, lockKey, { isPriority = false, onRateLimitTriggerVision = false, allowYield = true } = {}) {
        let savedAny = false;
        let pending = [[subFrom, subTo]];
        while (pending.length > 0) {
          throwIfAborted(signal);
          if (allowYield) {
            await drainDynamicPriorityPass(lockKey);
          }
          const [curFrom, curTo] = pending.shift();
          const savedNow = readCoveredRanges(market, symbol, day.date);
          const freshGaps = savedNow !== null ? subtractRanges(curFrom, curTo, savedNow) : [[curFrom, curTo]];
          if (!freshGaps.length) continue;
          for (let i = freshGaps.length - 1; i >= 0; i--) {
            const [gFrom, gTo] = freshGaps[i];
            const res = await runRestGap(day, gFrom, gTo, { isPriority, onRateLimitTriggerVision, allowYield });
            if (res.savedAny) savedAny = true;
            if (res.yielded) {
              const nextPending = [];
              if (res.remainingFrom <= res.remainingTo) {
                nextPending.push([res.remainingFrom, res.remainingTo]);
              }
              for (let j = i - 1; j >= 0; j--) {
                nextPending.push(freshGaps[j]);
              }
              pending = nextPending.concat(pending);
              break;
            }
          }
        }
        return { savedAny };
      }

      async function drainDynamicPriorityPass(heldLockKey = null) {
        if (!priorityController || typeof priorityController.hasPendingPriority !== 'function' || typeof priorityController.drainPriority !== 'function') {
          return;
        }
        while (priorityController.hasPendingPriority()) {
          throwIfAborted(signal);
          const windows = priorityController.drainPriority();
          if (!Array.isArray(windows) || !windows.length) break;
          for (const win of windows) {
            if (!win || !Number.isFinite(win.from) || !Number.isFinite(win.to) || win.from > win.to) continue;
            for (const day of enumerateUtcDays(win.from, win.to).reverse()) {
              throwIfAborted(signal);
              if (priorityController.hasPendingPriority()) break;
              const isCompletedDay = day.date < todayUtc;
              const dayLockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${day.date}`;
              const runDay = async () => {
                await waitIfPaused(signal, shouldPause, customSleepImpl);
                const savedNow = readCoveredRanges(market, symbol, day.date);
                if (await emitCachedDayForDynamic(day, isCompletedDay, savedNow)) {
                  return;
                }
                const subGaps = savedNow !== null ? subtractRanges(day.fromMs, day.toMs, savedNow) : [[day.fromMs, day.toMs]];
                if (!subGaps.length) return;
                if (isCompletedDay && await tryVisionForDynamicDay(day)) {
                  return;
                }
                let savedAny = false;
                for (const [subFrom, subTo] of subGaps.reverse()) {
                  if (priorityController.hasPendingPriority()) break;
                  const res = await runRestGap(day, subFrom, subTo, {
                    isPriority: true,
                    onRateLimitTriggerVision: day.date === todayUtc,
                    allowYield: true,
                  });
                  if (res.savedAny) savedAny = true;
                  if (res.yielded) break;
                }
                if (savedAny) pruneCache();
                emitProgress('running');
              };
              if (dayLockKey === heldLockKey) {
                await runDay();
              } else {
                await withDateMutex(dayLockKey, signal, runDay);
              }
            }
          }
        }
      }

      // 1b-2. Visible Today-UTC Priority Pass: when the caller explicitly passes visibleFrom/visibleTo
      // overlapping today UTC, fill the visible today portion (newest -> oldest in 2-min windows touching live)
      // BEFORE downloading older days via Binance Vision so the screen fills immediately with zero gap next to live.
      if (hasExplicitVisibleWindow && market !== 'upbit' && reversedUncovered.length > 0) {
        for (const [gapFromMs, gapToMs] of reversedUncovered) {
          if (gapToMs < pStart || gapFromMs > pEnd) continue;
          for (const day of enumerateUtcDays(gapFromMs, gapToMs).reverse()) {
            if (day.date !== todayUtc) continue;
            const dayKey = `${day.date}:${day.fromMs}:${day.toMs}`;
            if (preloadedCompleteDays.has(dayKey)) continue;
            throwIfAborted(signal);
            const lockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${day.date}`;
            await withDateMutex(lockKey, signal, async () => {
              await waitIfPaused(signal, shouldPause, customSleepImpl);
              const savedNow = readCoveredRanges(market, symbol, day.date);
              const subGaps = savedNow !== null ? subtractRanges(day.fromMs, day.toMs, savedNow) : [[day.fromMs, day.toMs]];
              let savedAny = false;
              for (const [subFrom, subTo] of subGaps.reverse()) {
                const res = await runRestGapWithYield(day, subFrom, subTo, lockKey, { isPriority: true, onRateLimitTriggerVision: true });
                if (res.savedAny) savedAny = true;
              }
              if (savedAny) pruneCache();
              preloadedCompleteDays.add(dayKey);
              emitProgress('running');
            });
          }
        }
      }

      async function runZeroWeightVisionPass() {
      if (market === 'upbit' || reversedUncovered.length === 0) return;
      const runDailyVisionGroup = async (dateStr, entries) => {
        throwIfAborted(signal);
        const lockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${dateStr}`;
        await withDateMutex(lockKey, signal, async () => {
          await waitIfPaused(signal, shouldPause, customSleepImpl);
          const savedNow = readCoveredRanges(market, symbol, dateStr);
          if (savedNow === null && fs.existsSync(cacheFilePath(market, symbol, dateStr))) {
            // Populated by 1c monthly prefetch or concurrent backfill -> stream from disk cache.
            currentPhase = 'cache';
            const ranges = entries.map(e => [e.dayFromSec, e.dayNextSec]);
            if (!retainTicks) {
              const gzRes = await readDailyCacheAsync(market, symbol, dateStr, {
                signal,
                shouldPause,
                retain: false,
                onBatch: (batch) => {
                  const inRange = [];
                  for (let i = 0; i < batch.length; i++) {
                    const t = batch[i];
                    for (let r = 0; r < ranges.length; r++) {
                      if (t.time >= ranges[r][0] && t.time < ranges[r][1]) {
                        inRange.push(t);
                        break;
                      }
                    }
                  }
                  if (inRange.length) recordAndEmitTicks(inRange);
                },
              });
              if (gzRes !== null) {
                for (const e of entries) {
                  partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'cache' });
                  completedMs += e.daySpanMs;
                  preloadedCompleteDays.add(e.dayKey);
                  recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
                }
                emitProgress('running', { phase: 'cache' });
                return;
              }
            } else {
              const gzCached = await readDailyCacheAsync(market, symbol, dateStr, { signal, shouldPause, retain: true });
              if (gzCached !== null) {
                const inRange = gzCached.filter(t => ranges.some(([f, n]) => t.time >= f && t.time < n));
                if (inRange.length) recordAndEmitTicks(inRange);
                for (const e of entries) {
                  partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'cache' });
                  completedMs += e.daySpanMs;
                  preloadedCompleteDays.add(e.dayKey);
                  recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
                }
                emitProgress('running', { phase: 'cache' });
                return;
              }
            }
          }

          visionAttemptedDates.add(dateStr);
          currentPhase = 'vision';
          emitProgress('running', { phase: 'vision', reason: `Binance Vision 일별 파일 수신 중 (${dateStr})` });
          let vision = null;
          const streamRanges = entries.map(e => [e.dayFromSec, e.dayNextSec]);
          const targetCachePath = cacheFilePath(market, symbol, dateStr);
          const streamToCachePath = !fs.existsSync(targetCachePath) ? targetCachePath : null;
          try {
            vision = await fetchVisionDailyZip(market, symbol, dateStr, signal, shouldPause, {
              ranges: streamRanges,
              streamToCachePath,
              onTickBatch: (batch) => {
                recordAndEmitTicks(batch);
              },
            });
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            vision = { notFound: true };
          }
          if (vision && !vision.notFound) {
            for (const e of entries) {
              partialRanges.push({ from: e.dayFromSec, to: e.dayToSec, source: 'vision' });
              completedMs += e.daySpanMs;
              preloadedCompleteDays.add(e.dayKey);
              recordEmittedCache(dateStr, e.day.fromMs, e.day.toMs);
            }
            emitProgress('running', { phase: 'vision', reason: '' });
            if (!vision.streamedToCache) {
              await writeDailyCacheAsync(market, symbol, dateStr, vision.ticks, signal, shouldPause, false, true);
            }
            removeChunkFiles(market, symbol, dateStr);
            pruneCache();
          }
        });
      };

      // Build ordered completed-day groups once; if explicit visible window overlaps completed days,
      // deliver those small daily Vision files before fetching any large monthly archive.
      const visionDayGroups = new Map();
      const visibleCompletedDates = new Set();
      for (const [gapFromMs, gapToMs] of reversedUncovered) {
        for (const day of enumerateUtcDays(gapFromMs, gapToMs).reverse()) {
          const dayKey = `${day.date}:${day.fromMs}:${day.toMs}`;
          if (preloadedCompleteDays.has(dayKey)) continue;
          if (day.date >= todayUtc) continue;
          const savedRanges = readCoveredRanges(market, symbol, day.date);
          const hasFullGz = savedRanges === null && fs.existsSync(cacheFilePath(market, symbol, day.date));
          if (hasFullGz) continue;
          if (hasExplicitVisibleWindow && day.toMs >= pStart && day.fromMs <= pEnd) {
            visibleCompletedDates.add(day.date);
          }
          let group = visionDayGroups.get(day.date);
          if (!group) {
            group = [];
            visionDayGroups.set(day.date, group);
          }
          if (!group.some(item => item.dayKey === dayKey)) {
            group.push({
              day,
              dayKey,
              dayFromSec: day.fromMs / 1000,
              dayToSec: day.toMs / 1000,
              dayNextSec: (day.toMs + 1) / 1000,
              daySpanMs: Math.max(1, day.toMs - day.fromMs),
            });
          }
        }
      }

      const completedVisionDates = new Set();
      for (const dateStr of visibleCompletedDates) {
        const entries = visionDayGroups.get(dateStr);
        if (!entries) continue;
        await runDailyVisionGroup(dateStr, entries);
        completedVisionDates.add(dateStr);
      }

      // 1c. Monthly Vision Archive Prefetch: for completed prior months with >= monthlyVisionMinDays uncovered days,
      // download the monthly ZIP once (weight 0) and split into daily .jsonl.gz cache files.
      if (enableMonthlyVision) {
        const currentMonth = todayUtc.slice(0, 7);
        const monthMissingDays = new Map();
        for (const dateStr of visionDayGroups.keys()) {
          if (completedVisionDates.has(dateStr)) continue;
          const monthStr = dateStr.slice(0, 7);
          if (monthStr >= currentMonth) continue;
          let set = monthMissingDays.get(monthStr);
          if (!set) {
            set = new Set();
            monthMissingDays.set(monthStr, set);
          }
          set.add(dateStr);
        }
        for (const [monthStr, missingSet] of monthMissingDays) {
          if (missingSet.size < monthlyVisionMinDays) continue;
          currentPhase = 'vision';
          emitProgress('running', { phase: 'vision', reason: `Binance Vision 월별 아카이브 수신 중 (${monthStr})` });
          try {
            const monthly = await fetchVisionMonthlyZip(market, symbol, monthStr, signal, shouldPause);
            if (monthly && !monthly.notFound && monthly.byDay.size > 0) {
              for (const [dStr, dTicks] of monthly.byDay) {
                const lockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${dStr}`;
                await withDateMutex(lockKey, signal, async () => {
                  await writeDailyCacheAsync(market, symbol, dStr, dTicks, signal, shouldPause, false, true);
                  removeChunkFiles(market, symbol, dStr);
                });
              }
            }
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) throw err;
            // Fall through to daily Vision ZIP / REST on monthly failure
          }
        }
      }

      // 1d. Zero-Weight Daily Vision Pre-pass: download remaining completed UTC days (day.date < todayUtc)
      // from data.binance.vision (weight 0) before today's rate-limited REST loop can stall on 900/min.
      for (const [dateStr, entries] of visionDayGroups) {
        if (completedVisionDates.has(dateStr)) continue;
        await runDailyVisionGroup(dateStr, entries);
      }
      } // end runZeroWeightVisionPass

      if (visionPassPromise) {
        await visionPassPromise;
        if (visionPassError) throw visionPassError;
      } else {
        await runZeroWeightVisionPass();
      }

      for (const [gapFromMs, gapToMs] of reversedUncovered) {
        throwIfAborted(signal);
        const isPriorityGap = hasPriorityWindow && gapFromMs >= pStart && gapToMs <= pEnd;
        const days = enumerateUtcDays(gapFromMs, gapToMs).reverse();

        for (const day of days) {
          throwIfAborted(signal);
          const dayKey = `${day.date}:${day.fromMs}:${day.toMs}`;
          if (preloadedCompleteDays.has(dayKey)) continue;
          const lockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${day.date}`;
          await withDateMutex(lockKey, signal, async () => {
            await waitIfPaused(signal, shouldPause, customSleepImpl);
            const daySpanMs = Math.max(1, day.toMs - day.fromMs);
            const dayFromSec = day.fromMs / 1000;
            const dayToSec = day.toMs / 1000;
            const dayNextSec = (day.toMs + 1) / 1000;
            const isCompletedDay = day.date < todayUtc;

            // 2. Daily local cache (.jsonl.gz and/or .chunks.jsonl + .ranges.json)
            const savedRanges = readCoveredRanges(market, symbol, day.date);

            if (savedRanges === null) {
              if (!retainTicks) {
                let firstCachedTime = Infinity;
                let lastCachedTime = -Infinity;
                let anyInRange = false;
                const gzRes = await readDailyCacheAsync(market, symbol, day.date, {
                  signal,
                  shouldPause,
                  retain: false,
                  onBatch: (batch) => {
                    const inRange = batch.filter(t => t.time >= dayFromSec && t.time < dayNextSec);
                    if (inRange.length) {
                      anyInRange = true;
                      for (let i = 0; i < inRange.length; i++) {
                        const t = inRange[i].time;
                        if (t < firstCachedTime) firstCachedTime = t;
                        if (t > lastCachedTime) lastCachedTime = t;
                      }
                      recordAndEmitTicks(inRange);
                    }
                  },
                });

                if (gzRes !== null) {
                  if (isCompletedDay) {
                    partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'cache' });
                    completedMs += daySpanMs;
                    emitProgress('running');
                    return;
                  }

                  const cachedSubRanges = [];
                  if (!anyInRange) {
                    cachedSubRanges.push([day.fromMs, day.toMs]);
                  } else {
                    const firstCachedMs = Math.floor(firstCachedTime * 1000);
                    const lastCachedMs = Math.ceil(lastCachedTime * 1000);
                    partialRanges.push({ from: firstCachedMs / 1000, to: lastCachedMs / 1000, source: 'cache' });
                    completedMs += Math.max(0, Math.min(day.toMs, lastCachedMs) - Math.max(day.fromMs, firstCachedMs));
                    if (firstCachedMs - day.fromMs > EDGE_TOLERANCE_MS) {
                      cachedSubRanges.push([day.fromMs, firstCachedMs - 1]);
                    }
                    if (day.toMs - lastCachedMs > EDGE_TOLERANCE_MS) {
                      cachedSubRanges.push([lastCachedMs + 1, day.toMs]);
                    }
                  }

                  if (anyInRange && cachedSubRanges.length > 0) {
                    const existingRanges = readCoveredRanges(market, symbol, day.date) ?? [];
                    existingRanges.push({
                      from: Math.floor(firstCachedTime * 1000),
                      to: Math.ceil(lastCachedTime * 1000),
                      source: 'cache',
                    });
                    writeCoveredRanges(market, symbol, day.date, existingRanges);
                  }
                  let savedAny = false;
                  for (const [subFrom, subTo] of cachedSubRanges.reverse()) {
                    const res = await runRestGap(day, subFrom, subTo, { isPriority: isPriorityGap });
                    if (res.savedAny) savedAny = true;
                  }
                  if (savedAny) {
                    pruneCache();
                  }
                  emitProgress('running');
                  return;
                }
              } else {
                const gzCached = await readDailyCacheAsync(market, symbol, day.date, {
                  signal,
                  shouldPause,
                  retain: true,
                });
                if (gzCached !== null) {
                  const inRange = gzCached.filter(t => t.time >= dayFromSec && t.time < dayNextSec);
                  if (inRange.length) {
                    recordAndEmitTicks(inRange);
                  }

                  if (isCompletedDay) {
                    partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'cache' });
                    completedMs += daySpanMs;
                    emitProgress('running');
                    return;
                  }

                  // Today UTC: fill gaps around cached ticks via REST (newest -> oldest)
                  const cachedSubRanges = [];
                  if (!inRange.length) {
                    cachedSubRanges.push([day.fromMs, day.toMs]);
                  } else {
                    const firstCachedMs = Math.floor(inRange[0].time * 1000);
                    const lastCachedMs = Math.ceil(inRange[inRange.length - 1].time * 1000);
                    partialRanges.push({ from: firstCachedMs / 1000, to: lastCachedMs / 1000, source: 'cache' });
                    completedMs += Math.max(0, Math.min(day.toMs, lastCachedMs) - Math.max(day.fromMs, firstCachedMs));
                    if (firstCachedMs - day.fromMs > EDGE_TOLERANCE_MS) {
                      cachedSubRanges.push([day.fromMs, firstCachedMs - 1]);
                    }
                    if (day.toMs - lastCachedMs > EDGE_TOLERANCE_MS) {
                      cachedSubRanges.push([lastCachedMs + 1, day.toMs]);
                    }
                  }

                  if (inRange.length && cachedSubRanges.length > 0) {
                    const existingRanges = readCoveredRanges(market, symbol, day.date) ?? [];
                    existingRanges.push({
                      from: Math.floor(inRange[0].time * 1000),
                      to: Math.ceil(inRange[inRange.length - 1].time * 1000),
                      source: 'cache',
                    });
                    writeCoveredRanges(market, symbol, day.date, existingRanges);
                  }
                  let savedAny = false;
                  for (const [subFrom, subTo] of cachedSubRanges.reverse()) {
                    const res = await runRestGap(day, subFrom, subTo, { isPriority: isPriorityGap });
                    if (res.savedAny) savedAny = true;
                  }
                  if (savedAny) {
                    pruneCache();
                  }
                  emitProgress('running');
                  return;
                }
              }
            }

            if (savedRanges !== null) {
              const subGaps = subtractRanges(day.fromMs, day.toMs, savedRanges);

              // Completed UTC day with uncovered gaps: prefer Binance Vision daily zip
              // over filling gaps via 10-minute REST calls (404 negative cache still falls back to REST).
              if (market !== 'upbit' && isCompletedDay && subGaps.length > 0 && !visionAttemptedDates.has(day.date)) {
                const vision = await fetchVisionDailyZip(market, symbol, day.date, signal, shouldPause);
                if (!vision.notFound) {
                  await writeDailyCacheAsync(market, symbol, day.date, vision.ticks, signal, shouldPause, false, true);
                  pruneCache();
                  if (vision.ticks.length) {
                    const inRange = vision.ticks.filter(t => t.time >= dayFromSec && t.time < dayNextSec);
                    recordAndEmitTicks(inRange);
                  }
                  removeChunkFiles(market, symbol, day.date);
                  partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'vision' });
                  completedMs += daySpanMs;
                  emitProgress('running');
                  return;
                }
              }

              if (preEmittedPartialDays.has(dayKey)) {
                // Already emitted cached chunks & recorded coverage in 1b pre-pass.
              } else {
                const unemittedOverlaps = [];
                for (const r of savedRanges) {
                  const overlapFrom = Math.max(day.fromMs, r.from);
                  const overlapTo = Math.min(day.toMs, r.to);
                  if (overlapFrom > overlapTo) continue;
                  for (const [uf, ut] of getUnemittedCacheGaps(day.date, overlapFrom, overlapTo)) {
                    if (retainTicks || !isCoveredBySkipRanges(uf, ut)) {
                      unemittedOverlaps.push([uf, ut]);
                    }
                  }
                }
                if (unemittedOverlaps.length > 0) {
                  const secRanges = unemittedOverlaps.map(([f, t]) => [f / 1000, (t + 1) / 1000]);
                  if (!retainTicks) {
                    const seenCacheIds = new Set();
                    let hadGzTicks = false;
                    await readDailyCacheAsync(market, symbol, day.date, {
                      signal,
                      shouldPause,
                      retain: false,
                      onBatch: (batch) => {
                        const inRange = [];
                        for (let i = 0; i < batch.length; i++) {
                          const t = batch[i];
                          if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                            hadGzTicks = true;
                            if (t.id != null) seenCacheIds.add(String(t.id));
                            inRange.push(t);
                          }
                        }
                        if (inRange.length) recordAndEmitTicks(inRange);
                      },
                    });
                    await readChunkTicksAsync(market, symbol, day.date, {
                      signal,
                      shouldPause,
                      retain: false,
                      onBatch: (batch) => {
                        const inRange = [];
                        for (let i = 0; i < batch.length; i++) {
                          const t = batch[i];
                          if (secRanges.some(([f, n]) => t.time >= f && t.time < n)) {
                            if (hadGzTicks && t.id != null && seenCacheIds.has(String(t.id))) continue;
                            inRange.push(t);
                          }
                        }
                        if (inRange.length) recordAndEmitTicks(inRange);
                      },
                    });
                  } else {
                    const gzCached = await readDailyCacheAsync(market, symbol, day.date, {
                      signal,
                      shouldPause,
                      retain: true,
                    });
                    const chunkTicks = await readChunkTicksAsync(market, symbol, day.date, {
                      signal,
                      shouldPause,
                      retain: true,
                    });
                    const combined = dedupeAndSortTicks((gzCached ?? []).concat(chunkTicks));
                    const inRange = combined.filter(t => secRanges.some(([f, n]) => t.time >= f && t.time < n));
                    if (inRange.length) {
                      recordAndEmitTicks(inRange);
                    }
                  }
                  for (const [uf, ut] of unemittedOverlaps) {
                    partialRanges.push({ from: uf / 1000, to: ut / 1000, source: 'cache' });
                    completedMs += Math.max(0, ut - uf + 1);
                    recordEmittedCache(day.date, uf, ut);
                  }
                }
              }
              emitProgress('running');

              if (!subGaps.length) {
                if (isCompletedDay) await compactDayCacheIfComplete(market, symbol, day.date, signal, shouldPause);
                return;
              }

              let savedAny = false;
              for (const [subFrom, subTo] of subGaps.reverse()) {
                const res = await runRestGapWithYield(day, subFrom, subTo, lockKey, { isPriority: isPriorityGap });
                if (res.savedAny) savedAny = true;
              }
              if (isCompletedDay) {
                await compactDayCacheIfComplete(market, symbol, day.date, signal, shouldPause);
              }
              if (savedAny) {
                pruneCache();
              }
              emitProgress('running');
              return;
            }

            // 3. Completed UTC day -> Binance Vision daily zip
            if (market !== 'upbit' && isCompletedDay && !visionAttemptedDates.has(day.date)) {
              let vision = null;
              const targetCachePath = cacheFilePath(market, symbol, day.date);
              const streamToCachePath = !fs.existsSync(targetCachePath) ? targetCachePath : null;
              try {
                vision = await fetchVisionDailyZip(market, symbol, day.date, signal, shouldPause, {
                  ranges: [[dayFromSec, dayNextSec]],
                  streamToCachePath,
                  onTickBatch: (batch) => {
                    recordAndEmitTicks(batch);
                  },
                });
              } catch (err) {
                if (err?.name === 'AbortError' || signal?.aborted) throw err;
                vision = { notFound: true };
              }
              if (vision && !vision.notFound) {
                if (!vision.streamedToCache) {
                  await writeDailyCacheAsync(market, symbol, day.date, vision.ticks, signal, shouldPause, false, true);
                }
                removeChunkFiles(market, symbol, day.date);
                pruneCache();
                partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'vision' });
                completedMs += daySpanMs;
                emitProgress('running');
                return;
              }
            }

            // 4. REST fallback (today UTC, or 404 on Vision)
            const res = await runRestGapWithYield(day, day.fromMs, day.toMs, lockKey, { isPriority: isPriorityGap });
            if (isCompletedDay) {
              await compactDayCacheIfComplete(market, symbol, day.date, signal, shouldPause);
            }
            if (res.savedAny) {
              pruneCache();
            }
            inProgressMs = 0;
            emitProgress('running');
          });
        }
      }

      await drainDynamicPriorityPass();
      if (priorityController && typeof priorityController.getExpandedRange === 'function') {
        let coveredExpandedFrom = fromMs;
        let coveredExpandedTo = toMs;
        while (true) {
          const exp = priorityController.getExpandedRange();
          const extraSegs = [];
          if (exp && Number.isFinite(exp.from) && exp.from < coveredExpandedFrom) {
            extraSegs.push([exp.from, coveredExpandedFrom - 1]);
            coveredExpandedFrom = exp.from;
          }
          if (exp && Number.isFinite(exp.to) && exp.to > coveredExpandedTo) {
            extraSegs.push([coveredExpandedTo + 1, exp.to]);
            coveredExpandedTo = exp.to;
          }
          if (!extraSegs.length) break;
          for (const [segFrom, segTo] of extraSegs) {
            for (const day of enumerateUtcDays(segFrom, segTo).reverse()) {
              throwIfAborted(signal);
              await drainDynamicPriorityPass();
              const isCompletedDay = day.date < todayUtc;
              const lockKey = `${cacheRoot}\0${safeSegment(market)}\0${safeSegment(symbol)}\0${day.date}`;
              await withDateMutex(lockKey, signal, async () => {
                await waitIfPaused(signal, shouldPause, customSleepImpl);
                const savedNow = readCoveredRanges(market, symbol, day.date);
                if (await emitCachedDayForDynamic(day, isCompletedDay, savedNow)) {
                  return;
                }
                const subGaps = savedNow !== null ? subtractRanges(day.fromMs, day.toMs, savedNow) : [[day.fromMs, day.toMs]];
                if (!subGaps.length) {
                  if (isCompletedDay) await compactDayCacheIfComplete(market, symbol, day.date, signal, shouldPause);
                  return;
                }
                if (isCompletedDay && await tryVisionForDynamicDay(day)) {
                  return;
                }
                let savedAny = false;
                for (const [subFrom, subTo] of subGaps.reverse()) {
                  const r = await runRestGapWithYield(day, subFrom, subTo, lockKey, { isPriority: false });
                  if (r.savedAny) savedAny = true;
                }
                if (isCompletedDay) await compactDayCacheIfComplete(market, symbol, day.date, signal, shouldPause);
                if (savedAny) pruneCache();
                emitProgress('running');
              });
            }
          }
          await drainDynamicPriorityPass();
        }
      }

      const finalTicks = retainTicks ? dedupeAndSortTicks(allTicks) : [];
      const status = buildStatus('completed');
      status.fetchedTicks = retainTicks ? finalTicks.length : fetchedTicksCount;
      if (typeof onProgress === 'function') {
        try { onProgress(status); } catch {}
      }
      return {
        ...status,
        ticks: finalTicks,
      };
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        emitProgress('aborted');
        throw err?.name === 'AbortError' ? err : abortError(signal);
      }
      if (err instanceof RateLimitBanError) {
        const partialTicks = retainTicks ? dedupeAndSortTicks(allTicks) : [];
        const status = buildStatus('error', { error: err.message });
        status.fetchedTicks = retainTicks ? partialTicks.length : fetchedTicksCount;
        if (typeof onProgress === 'function') {
          try { onProgress(status); } catch {}
        }
        return {
          ...status,
          ticks: partialTicks,
        };
      }
      emitProgress('error', { error: err?.message ?? String(err) });
      throw err;
    }
  }

  async function readCachedTicks({ market, symbol, from, to, signal, shouldPause, onTicks, retainTicks = true } = {}) {
    throwIfAborted(signal);
    if (!symbol || (market !== 'crypto' && market !== 'spot' && market !== 'upbit')) {
      return { ticks: [], fetchedTicks: 0, partialRanges: [] };
    }
    const fromMs = toTimestampMs(from);
    const toMs = toTimestampMs(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      return { ticks: [], fetchedTicks: 0, partialRanges: [] };
    }
    const collected = [];
    let count = 0;
    const partialRanges = [];
    const emit = (batch) => {
      if (!batch || !batch.length) return;
      if (retainTicks) {
        for (let i = 0; i < batch.length; i++) collected.push(batch[i]);
      } else {
        count += batch.length;
      }
      if (typeof onTicks === 'function') {
        try { onTicks(batch); } catch {}
      }
    };

    const rec = await readFromTickRecorder(market, symbol, fromMs, toMs, signal);
    if (rec.ticks.length) {
      emit(rec.ticks);
      for (const r of rec.coveredRanges) partialRanges.push(r);
    }

    const days = enumerateUtcDays(fromMs, toMs);
    for (const day of days) {
      throwIfAborted(signal);
      const dayFromSec = day.fromMs / 1000;
      const dayToSec = day.toMs / 1000;
      const dayNextSec = (day.toMs + 1) / 1000;
      const seenIds = new Set();
      let hadGz = false;
      const gzRes = await readDailyCacheAsync(market, symbol, day.date, {
        signal,
        shouldPause,
        retain: false,
        onBatch: (batch) => {
          const inRange = [];
          for (let i = 0; i < batch.length; i++) {
            const t = batch[i];
            if (t.time >= dayFromSec && t.time < dayNextSec) {
              hadGz = true;
              if (t.id != null) seenIds.add(String(t.id));
              inRange.push(t);
            }
          }
          if (inRange.length) emit(inRange);
        },
      });
      await readChunkTicksAsync(market, symbol, day.date, {
        signal,
        shouldPause,
        retain: false,
        onBatch: (batch) => {
          const inRange = [];
          for (let i = 0; i < batch.length; i++) {
            const t = batch[i];
            if (t.time >= dayFromSec && t.time < dayNextSec) {
              if (hadGz && t.id != null && seenIds.has(String(t.id))) continue;
              inRange.push(t);
            }
          }
          if (inRange.length) emit(inRange);
        },
      });
      const savedRanges = readCoveredRanges(market, symbol, day.date);
      if (savedRanges && savedRanges.length) {
        for (const r of savedRanges) {
          const ovF = Math.max(day.fromMs, r.from);
          const ovT = Math.min(day.toMs, r.to);
          if (ovF <= ovT) partialRanges.push({ from: ovF / 1000, to: ovT / 1000, source: 'cache' });
        }
      } else if (gzRes !== null) {
        partialRanges.push({ from: dayFromSec, to: dayToSec, source: 'cache' });
      }
    }
    const finalTicks = retainTicks ? dedupeAndSortTicks(collected) : [];
    return {
      ticks: finalTicks,
      fetchedTicks: retainTicks ? finalTicks.length : count,
      partialRanges: mergeRanges(partialRanges),
    };
  }

  function setLimits(next = {}) {
    if (Number.isFinite(Number(next.keepDays)) && Number(next.keepDays) >= 0) {
      keepDays = Math.floor(Number(next.keepDays));
    }
    if (Number.isFinite(Number(next.maxCacheBytes)) && Number(next.maxCacheBytes) >= 0) {
      maxCacheBytes = Math.floor(Number(next.maxCacheBytes));
    }
    return { keepDays, maxCacheBytes };
  }

  return {
    backfill,
    readCachedTicks,
    pruneCache,
    setLimits,
  };
}
