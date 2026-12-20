import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const DEFAULT_HEATMAP_WATCHLIST = Object.freeze([
  Object.freeze({ market: 'crypto', symbol: 'BTCUSDT' }),
  Object.freeze({ market: 'crypto', symbol: 'ETHUSDT' }),
  Object.freeze({ market: 'crypto', symbol: 'SOLUSDT' }),
]);

export const DEFAULT_MAX_SYMBOLS = 8;
export const HEATMAP_WATCH_FILENAME = 'heatmap-watch.json';

function normalizeSymbolPair(market, symbol) {
  if (typeof market !== 'string' || typeof symbol !== 'string') return null;
  const m = market.trim();
  const s = symbol.trim();
  if (!m || !s) return null;
  return { market: m, symbol: s };
}

function entryKey(market, symbol) {
  return `${market}\0${symbol}`;
}

function normalizeDefaults(rawDefaults) {
  const source = rawDefaults === undefined ? DEFAULT_HEATMAP_WATCHLIST : rawDefaults;
  if (!Array.isArray(source)) {
    throw new TypeError('defaults must be an array of { market, symbol }');
  }
  const seen = new Set();
  const result = [];
  for (const item of source) {
    const pair = normalizeSymbolPair(item?.market, item?.symbol);
    if (!pair) continue;
    const key = entryKey(pair.market, pair.symbol);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(pair);
  }
  return result;
}

function atomicWriteJson(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = openSync(tmpPath, 'w');
    writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmpPath, filePath);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
    throw error;
  }
}

/**
 * Create a dynamic heatmap watchlist manager persisted to `<dataDirectory>/heatmap-watch.json`.
 *
 * Supports LRU capacity eviction (preserving defaults), optional TTL stale pruning
 * (`maxIdleMs` / `pruneStale`), and `onChange` notification for immediate collection startup.
 */
export function createHeatmapWatchlist(options = {}) {
  const {
    dataDirectory,
    defaults: rawDefaults,
    maxSymbols: rawMaxSymbols = DEFAULT_MAX_SYMBOLS,
    maxIdleMs: rawMaxIdleMs = Infinity,
    onChange = null,
    now: rawNow = () => Date.now(),
  } = options;

  if (typeof dataDirectory !== 'string' || !dataDirectory.trim()) {
    throw new TypeError('dataDirectory must be a non-empty string');
  }

  const defaults = normalizeDefaults(rawDefaults);
  const maxSymbols = Number.isFinite(rawMaxSymbols) && rawMaxSymbols >= 1
    ? Math.floor(rawMaxSymbols)
    : DEFAULT_MAX_SYMBOLS;
  const maxIdleMs = rawMaxIdleMs === Infinity
    ? Infinity
    : (Number.isFinite(Number(rawMaxIdleMs)) && Number(rawMaxIdleMs) > 0
      ? Number(rawMaxIdleMs)
      : Infinity);
  const now = typeof rawNow === 'function' ? rawNow : () => Date.now();
  const watchFile = path.join(dataDirectory, HEATMAP_WATCH_FILENAME);

  const defaultKeys = new Set(defaults.map(item => entryKey(item.market, item.symbol)));
  const entries = new Map();
  let seqCounter = 0;

  function notifyChange(event) {
    if (typeof onChange !== 'function') return;
    try {
      onChange(event);
    } catch {
      // Ignore listener errors so watchlist persistence never fails.
    }
  }

  function enforceCapacity() {
    const evicted = [];
    if (entries.size <= maxSymbols) return evicted;

    const nonDefaults = [];
    for (const [key, entry] of entries.entries()) {
      if (!entry.isDefault) nonDefaults.push([key, entry]);
    }
    nonDefaults.sort((a, b) => (
      a[1].lastTouchedAt - b[1].lastTouchedAt || a[1].seq - b[1].seq
    ));

    for (const [key, entry] of nonDefaults) {
      if (entries.size <= maxSymbols) break;
      entries.delete(key);
      evicted.push({ market: entry.market, symbol: entry.symbol });
    }

    if (entries.size > maxSymbols) {
      const remaining = Array.from(entries.entries()).sort((a, b) => (
        a[1].lastTouchedAt - b[1].lastTouchedAt || a[1].seq - b[1].seq
      ));
      for (const [key, entry] of remaining) {
        if (entries.size <= maxSymbols) break;
        entries.delete(key);
        evicted.push({ market: entry.market, symbol: entry.symbol });
      }
    }
    return evicted;
  }

  function seedDefaults() {
    for (const item of defaults) {
      const key = entryKey(item.market, item.symbol);
      entries.set(key, {
        market: item.market,
        symbol: item.symbol,
        isDefault: true,
        lastTouchedAt: 0,
        seq: ++seqCounter,
      });
    }
  }

  function mergeFromDisk() {
    if (!existsSync(watchFile)) return;

    try {
      const parsed = JSON.parse(readFileSync(watchFile, 'utf8'));
      const rawSymbols = Array.isArray(parsed)
        ? parsed
        : (Array.isArray(parsed?.symbols) ? parsed.symbols : []);

      for (const item of rawSymbols) {
        const pair = normalizeSymbolPair(item?.market, item?.symbol);
        if (!pair) continue;
        const key = entryKey(pair.market, pair.symbol);
        const touchedAt = Number.isFinite(item?.lastTouchedAt) ? item.lastTouchedAt : 0;
        const existing = entries.get(key);
        if (existing) {
          if (touchedAt > existing.lastTouchedAt) {
            existing.lastTouchedAt = touchedAt;
            existing.seq = ++seqCounter;
          }
        } else {
          entries.set(key, {
            market: pair.market,
            symbol: pair.symbol,
            isDefault: defaultKeys.has(key),
            lastTouchedAt: touchedAt,
            seq: 0,
          });
        }
      }
    } catch {
      // Ignore corrupt or unreadable watch file and fall back to in-memory/default state.
    }
  }

  function writeEntriesToDisk() {
    const symbols = Array.from(entries.values()).map(entry => ({
      market: entry.market,
      symbol: entry.symbol,
      lastTouchedAt: entry.lastTouchedAt,
    }));
    atomicWriteJson(watchFile, {
      version: 1,
      updatedAt: now(),
      symbols,
    });
  }

  function loadFromDisk() {
    seedDefaults();
    mergeFromDisk();
    enforceCapacity();
  }

  function persistToDisk() {
    mergeFromDisk();
    const evicted = enforceCapacity();
    writeEntriesToDisk();
    return evicted;
  }

  function getWatchlist() {
    return Array.from(entries.values()).map(entry => ({
      market: entry.market,
      symbol: entry.symbol,
    }));
  }

  function hasSymbol(market, symbol) {
    const pair = normalizeSymbolPair(market, symbol);
    if (!pair) return false;
    return entries.has(entryKey(pair.market, pair.symbol));
  }

  function pruneStale(overrideMaxIdleMs = maxIdleMs) {
    if (!Number.isFinite(overrideMaxIdleMs) || overrideMaxIdleMs <= 0) return [];
    const cutoff = now() - overrideMaxIdleMs;
    const removed = [];
    for (const [key, entry] of entries.entries()) {
      if (entry.isDefault) continue;
      if (entry.lastTouchedAt > 0 && entry.lastTouchedAt < cutoff) {
        entries.delete(key);
        removed.push({ market: entry.market, symbol: entry.symbol });
      }
    }
    if (removed.length > 0) {
      writeEntriesToDisk();
      notifyChange({ type: 'prune', removed, watchlist: getWatchlist() });
    }
    return removed;
  }

  function touchSymbol(market, symbol) {
    const pair = normalizeSymbolPair(market, symbol);
    if (!pair) return null;

    const key = entryKey(pair.market, pair.symbol);
    const touchedAt = now();
    const seq = ++seqCounter;
    const existing = entries.get(key);
    const isNew = !existing;

    if (existing) {
      existing.lastTouchedAt = touchedAt;
      existing.seq = seq;
    } else {
      entries.set(key, {
        market: pair.market,
        symbol: pair.symbol,
        isDefault: defaultKeys.has(key),
        lastTouchedAt: touchedAt,
        seq,
      });
    }

    const staleRemoved = Number.isFinite(maxIdleMs)
      ? (() => {
          const cutoff = touchedAt - maxIdleMs;
          const removed = [];
          for (const [k, entry] of entries.entries()) {
            if (entry.isDefault || k === key) continue;
            if (entry.lastTouchedAt > 0 && entry.lastTouchedAt < cutoff) {
              entries.delete(k);
              removed.push({ market: entry.market, symbol: entry.symbol });
            }
          }
          return removed;
        })()
      : [];
    const evictedBefore = enforceCapacity();
    const evictedDisk = persistToDisk();
    const evicted = [...staleRemoved, ...evictedBefore, ...evictedDisk];
    const watchlist = getWatchlist();
    if (isNew || evicted.length > 0) {
      notifyChange({
        type: 'touch',
        added: isNew ? pair : null,
        evicted,
        watchlist,
      });
    }
    return watchlist;
  }

  function getStats() {
    let defaultCount = 0;
    for (const entry of entries.values()) {
      if (entry.isDefault) defaultCount += 1;
    }
    return {
      count: entries.size,
      maxSymbols,
      defaultCount,
      dynamicCount: entries.size - defaultCount,
      maxIdleMs,
      filePath: watchFile,
    };
  }

  loadFromDisk();

  function removeSymbol(market, symbol, { force = false } = {}) {
    const pair = normalizeSymbolPair(market, symbol);
    if (!pair) return false;
    const key = entryKey(pair.market, pair.symbol);
    const existing = entries.get(key);
    if (!existing) return false;
    if (existing.isDefault && !force) return false;
    entries.delete(key);
    writeEntriesToDisk();
    notifyChange({ type: 'remove', removed: [pair], watchlist: getWatchlist() });
    return true;
  }

  return {
    getWatchlist,
    hasSymbol,
    touchSymbol,
    removeSymbol,
    pruneStale,
    getStats,
    filePath: watchFile,
  };
}
