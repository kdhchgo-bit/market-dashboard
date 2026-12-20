import {
  buildWideDepthColumn,
  buildWideHeatmapBatch,
  DEFAULT_MIN_HALF_RANGE_PCT,
  resolveHeatmapBucket,
} from './heatmap-aggregator.mjs';

const DEFAULT_INTERVAL_MS = 1500;
const DEFAULT_LOCAL_INTERVAL_MS = 1000;
const DEFAULT_HIGH_LEVELS_INTERVAL_MS = 5000;
const HIGH_LEVELS_THRESHOLD = 500;
const DEFAULT_LEVELS = 1000;
const MAX_LEVELS = 1000;
const MIN_PER_SYMBOL_INTERVAL_MS = 1000;
const DEFAULT_PRUNE_INTERVAL_MS = 3_600_000;
const DEFAULT_MAX_TRACKED_SYMBOLS = 500;
const DEFAULT_MAX_SYMBOLS = 500;
const DEFAULT_CHUNK_SIZE = 10;
const DEFAULT_SNAPSHOT_EVERY = 60;
const DEFAULT_MAX_CACHED_PER_SYMBOL = 2400;
const DEFAULT_MAX_TOTAL_CACHED = 12000;
const DEFAULT_MAX_CACHE_BYTES = 64 * 1024 * 1024;
const DEFAULT_PRUNE_BYTES_INTERVAL = 50 * 1024 * 1024;

function symbolKey(market, symbol) {
  return `${market}/${symbol}`;
}

function normalizeBookSide(side, descending) {
  const entries = [];
  if (!side) return entries;
  if (side instanceof Map) {
    for (const [p, q] of side) {
      const price = Number(p);
      const qty = Number(q);
      if (price > 0 && Number.isFinite(price) && qty > 0 && Number.isFinite(qty)) {
        entries.push([price, qty]);
      }
    }
  } else if (Array.isArray(side)) {
    for (const level of side) {
      const price = Number(level?.[0]);
      const qty = Number(level?.[1]);
      if (price > 0 && Number.isFinite(price) && qty > 0 && Number.isFinite(qty)) {
        entries.push([price, qty]);
      }
    }
  } else if (typeof side === 'object') {
    for (const p of Object.keys(side)) {
      const price = Number(p);
      const qty = Number(side[p]);
      if (price > 0 && Number.isFinite(price) && qty > 0 && Number.isFinite(qty)) {
        entries.push([price, qty]);
      }
    }
  }
  entries.sort((a, b) => (descending ? b[0] - a[0] : a[0] - b[0]));
  return entries;
}

function resolveMidPrice(bids, asks) {
  const bestBid = bids[0]?.[0];
  const bestAsk = asks[0]?.[0];
  if (bestBid > 0 && bestAsk > 0) return (bestBid + bestAsk) / 2;
  if (bestBid > 0) return bestBid;
  if (bestAsk > 0) return bestAsk;
  return 0;
}

function filterByRange(bids, asks, rangePct, mid) {
  if (!(rangePct > 0) || !(mid > 0)) return { bids, asks };
  const minBid = mid * (1 - rangePct);
  const maxAsk = mid * (1 + rangePct);
  return {
    bids: bids.filter(([p]) => p >= minBid),
    asks: asks.filter(([p]) => p <= maxAsk),
  };
}

function computeWideStep(mid, explicitStep, minHalfRangePct = DEFAULT_MIN_HALF_RANGE_PCT, gridNearLevels = 140) {
  if (Number.isFinite(explicitStep) && explicitStep > 0) return explicitStep;
  if (!(mid > 0)) return 1;
  return resolveHeatmapBucket(mid, undefined, { minHalfRangePct, nearLevels: gridNearLevels });
}

function groupBookSide(levelsList, step, isAsk) {
  const buckets = new Map();
  const eps = 1e-9;
  for (const [p, q] of levelsList) {
    const rawBucket = isAsk
      ? Math.ceil(p / step - eps) * step
      : Math.floor(p / step + eps) * step;
    const price = Number(rawBucket.toPrecision(12));
    if (!(price > 0)) continue;
    buckets.set(price, (buckets.get(price) ?? 0) + q);
  }
  const out = [...buckets.entries()];
  out.sort((a, b) => (isAsk ? a[0] - b[0] : b[0] - a[0]));
  return out;
}

function buildDiffLevels(prevMap, nextLevels) {
  const nextMap = new Map();
  const delta = [];
  for (const [p, q] of nextLevels) {
    nextMap.set(p, q);
    if (prevMap.get(p) !== q) {
      delta.push([p, q]);
    }
  }
  for (const p of prevMap.keys()) {
    if (!nextMap.has(p)) {
      delta.push([p, 0]);
    }
  }
  return { delta, nextMap };
}

function roundCompactQty(q) {
  const n = Number(q);
  if (!(n > 0) || !Number.isFinite(n)) return 0;
  return Math.round(n * 1e4) / 1e4;
}

function compactFarSummary(far) {
  if (!far || !(Number(far.step) > 0)) return undefined;
  const bids = Array.isArray(far.bids)
    ? far.bids.map(([k, q]) => [Number(k), roundCompactQty(q)]).filter(([, q]) => q > 0)
    : [];
  const asks = Array.isArray(far.asks)
    ? far.asks.map(([k, q]) => [Number(k), roundCompactQty(q)]).filter(([, q]) => q > 0)
    : [];
  if (bids.length === 0 && asks.length === 0) return undefined;
  return { step: Number(far.step), bids, asks };
}

function estimatePayloadBytes(payload) {
  const farBidLen = Array.isArray(payload.far?.bids) ? payload.far.bids.length : 0;
  const farAskLen = Array.isArray(payload.far?.asks) ? payload.far.asks.length : 0;
  if (payload.kind === 'column') {
    const vLen = payload.v ? payload.v.length : 0;
    return 128 + vLen * 6 + (farBidLen + farAskLen) * 14;
  }
  const bidLen = Array.isArray(payload.bids) ? payload.bids.length : 0;
  const askLen = Array.isArray(payload.asks) ? payload.asks.length : 0;
  return 96 + (bidLen + askLen + farBidLen + farAskLen) * 20;
}

function logError(logger, message, err) {
  if (!logger) return;
  try {
    if (typeof logger.warn === 'function') {
      logger.warn(message, err);
    } else if (typeof logger.error === 'function') {
      logger.error(message, err);
    } else if (typeof logger === 'function') {
      logger(message, err);
    }
  } catch {
    // Ignore logger failures so recording never crashes.
  }
}

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
}

/**
 * Create a continuous watchlist orderbook-depth recorder backed by tickRecorder.
 *
 * Supports:
 * - Wide ±2%+ grid quantization (`useWideGrouping` / `autoGrid`) + ±10% far summary preservation
 * - Bounded in-memory ring buffer (`getRecentHistory`) so newly opened panels fill immediately
 * - Byte-threshold + interval disk pruning policy (`pruneBytesInterval`, `pruneIntervalMs`)
 */
export function createWatchlistDepthRecorder(options = {}) {
  const {
    tickRecorder,
    watchlistManager = null,
    fetchDepth = null,
    getLocalBook = null,
    shouldDeferRest = null,
    intervalMs: rawIntervalMs,
    initialDelayMs: rawInitialDelayMs = 0,
    localIntervalMs: rawLocalIntervalMs = DEFAULT_LOCAL_INTERVAL_MS,
    levels: rawLevels = DEFAULT_LEVELS,
    pruneIntervalMs: rawPruneIntervalMs = DEFAULT_PRUNE_INTERVAL_MS,
    pruneBytesInterval: rawPruneBytesInterval = DEFAULT_PRUNE_BYTES_INTERVAL,
    rangePct: rawRangePct = null,
    useWideGrouping: rawUseWideGrouping = false,
    autoGrid = false,
    minHalfRangePct: rawMinHalfRangePct = DEFAULT_MIN_HALF_RANGE_PCT,
    gridNearLevels: rawGridNearLevels = 140,
    groupStep: rawGroupStep = null,
    recordMode: rawRecordMode = 'snapshot',
    storageFormat: rawStorageFormat = 'raw',
    preserveFarDepth: rawPreserveFarDepth = undefined,
    farRangePct: rawFarRangePct = 0.10,
    snapshotEvery: rawSnapshotEvery = DEFAULT_SNAPSHOT_EVERY,
    maxTrackedSymbols: rawMaxTrackedSymbols = DEFAULT_MAX_TRACKED_SYMBOLS,
    maxSymbols: rawMaxSymbols = DEFAULT_MAX_SYMBOLS,
    maxCachedColumnsPerSymbol: rawMaxCachedPerSymbol = DEFAULT_MAX_CACHED_PER_SYMBOL,
    maxTotalCachedColumns: rawMaxTotalCached = DEFAULT_MAX_TOTAL_CACHED,
    maxCacheBytes: rawMaxCacheBytes = DEFAULT_MAX_CACHE_BYTES,
    chunkSize: rawChunkSize = DEFAULT_CHUNK_SIZE,
    logger = null,
    now: rawNow = () => Date.now(),
  } = options;

  if (!tickRecorder || typeof tickRecorder.recordDepth !== 'function') {
    throw new TypeError('tickRecorder with recordDepth() is required');
  }
  const hasWatchlistSource = (watchlistManager && typeof watchlistManager.getWatchlist === 'function')
    || typeof tickRecorder.getWatchlist === 'function';
  if (!hasWatchlistSource) {
    throw new TypeError('watchlistManager or tickRecorder with getWatchlist() is required');
  }
  const hasLocalBook = typeof getLocalBook === 'function';
  const hasFetchDepth = typeof fetchDepth === 'function';
  if (!hasFetchDepth && !hasLocalBook) {
    throw new TypeError('fetchDepth(market, symbol, { signal }) or getLocalBook(market, symbol) function is required');
  }

  const levels = Number.isFinite(rawLevels) && rawLevels > 0
    ? Math.min(MAX_LEVELS, Math.floor(rawLevels))
    : DEFAULT_LEVELS;
  const hasExplicitIntervalMs = Number.isFinite(rawIntervalMs) && rawIntervalMs > 0;
  const initialDelayMs = Number.isFinite(rawInitialDelayMs) && rawInitialDelayMs > 0
    ? Math.floor(rawInitialDelayMs)
    : 0;
  const localIntervalMs = Number.isFinite(rawLocalIntervalMs) && rawLocalIntervalMs >= 100
    ? Math.floor(rawLocalIntervalMs)
    : DEFAULT_LOCAL_INTERVAL_MS;
  const defaultIntervalMs = hasLocalBook && !hasFetchDepth
    ? localIntervalMs
    : (levels >= HIGH_LEVELS_THRESHOLD ? DEFAULT_HIGH_LEVELS_INTERVAL_MS : DEFAULT_INTERVAL_MS);
  const intervalMs = hasExplicitIntervalMs ? rawIntervalMs : defaultIntervalMs;
  const pruneIntervalMs = Number.isFinite(rawPruneIntervalMs) && rawPruneIntervalMs > 0
    ? rawPruneIntervalMs
    : DEFAULT_PRUNE_INTERVAL_MS;
  const pruneBytesInterval = Number.isFinite(rawPruneBytesInterval) && rawPruneBytesInterval > 0
    ? rawPruneBytesInterval
    : DEFAULT_PRUNE_BYTES_INTERVAL;
  const rangePct = Number.isFinite(rawRangePct) && rawRangePct > 0
    ? (rawRangePct > 1 ? rawRangePct / 100 : rawRangePct)
    : null;
  const useWideGrouping = Boolean(rawUseWideGrouping || autoGrid);
  const minHalfRangePct = Number.isFinite(rawMinHalfRangePct) && rawMinHalfRangePct > 0
    ? (rawMinHalfRangePct > 1 ? rawMinHalfRangePct / 100 : rawMinHalfRangePct)
    : DEFAULT_MIN_HALF_RANGE_PCT;
  const gridNearLevels = Number.isFinite(rawGridNearLevels) && rawGridNearLevels >= 10
    ? Math.floor(rawGridNearLevels)
    : 140;
  const groupStep = Number.isFinite(rawGroupStep) && rawGroupStep > 0 ? rawGroupStep : null;
  const recordMode = rawRecordMode === 'delta' ? 'delta' : 'snapshot';
  const storageFormat = rawStorageFormat === 'columnar' ? 'columnar' : 'raw';
  const farRangePct = Number.isFinite(rawFarRangePct) && rawFarRangePct > 0
    ? (rawFarRangePct > 1 ? rawFarRangePct / 100 : rawFarRangePct)
    : 0.10;
  const snapshotEvery = Number.isFinite(rawSnapshotEvery) && rawSnapshotEvery > 0
    ? Math.floor(rawSnapshotEvery)
    : DEFAULT_SNAPSHOT_EVERY;
  const maxTrackedSymbols = Number.isFinite(rawMaxTrackedSymbols) && rawMaxTrackedSymbols > 0
    ? Math.floor(rawMaxTrackedSymbols)
    : DEFAULT_MAX_TRACKED_SYMBOLS;
  const maxSymbols = Number.isFinite(rawMaxSymbols) && rawMaxSymbols > 0
    ? Math.floor(rawMaxSymbols)
    : DEFAULT_MAX_SYMBOLS;
  const maxCachedPerSymbol = Number.isFinite(rawMaxCachedPerSymbol) && rawMaxCachedPerSymbol >= 0
    ? Math.floor(rawMaxCachedPerSymbol)
    : DEFAULT_MAX_CACHED_PER_SYMBOL;
  const maxTotalCached = Number.isFinite(rawMaxTotalCached) && rawMaxTotalCached >= 0
    ? Math.floor(rawMaxTotalCached)
    : DEFAULT_MAX_TOTAL_CACHED;
  const maxCacheBytes = Number.isFinite(rawMaxCacheBytes) && rawMaxCacheBytes >= 0
    ? Math.floor(rawMaxCacheBytes)
    : DEFAULT_MAX_CACHE_BYTES;
  const chunkSize = Number.isFinite(rawChunkSize) && rawChunkSize > 0
    ? Math.floor(rawChunkSize)
    : DEFAULT_CHUNK_SIZE;
  const now = typeof rawNow === 'function' ? rawNow : () => Date.now();

  function resolveWatchlist() {
    const rawList = watchlistManager && typeof watchlistManager.getWatchlist === 'function'
      ? watchlistManager.getWatchlist()
      : tickRecorder.getWatchlist();
    return Array.isArray(rawList) ? rawList : [];
  }

  function getRestCooldownMs(symbolCount = resolveWatchlist().length) {
    const count = Number.isFinite(symbolCount) && symbolCount > 0 ? Math.min(symbolCount, maxSymbols) : 0;
    return Math.max(intervalMs, count * MIN_PER_SYMBOL_INTERVAL_MS);
  }

  function getEffectiveIntervalMs(symbolCount = resolveWatchlist().length) {
    if (hasExplicitIntervalMs) return intervalMs;
    if (hasLocalBook && !hasFetchDepth) return localIntervalMs;
    // When local WebSocket orderbooks are actively feeding symbols, poll at sub-second
    // resolution (250~500ms) while REST fallback symbols stay gated by per-symbol cooldown.
    if (hasLocalBook && lastPollLocalCount > 0) return localIntervalMs;
    return getRestCooldownMs(symbolCount);
  }

  let running = false;
  let pollTimer = null;
  let pruneTimer = null;
  let activeController = null;
  let polling = false;

  let polls = 0;
  let skippedPolls = 0;
  let recorded = 0;
  let errors = 0;
  let pruneCount = 0;
  let writtenBytes = 0;
  let bytesSincePrune = 0;
  let lastPollAt = null;
  let lastPruneAt = null;
  let lastPruneResult = null;
  let lastError = null;
  let lastPollLocalCount = 0;
  let lastPollRestCount = 0;
  const lastRestFetchAt = new Map();
  const symbolStats = new Map();
  const lastBooks = new Map();
  const latestRawSnapshots = new Map();
  // Bounded per-symbol ring buffer of full snapshots for instant panel fill.
  const historyCache = new Map(); // key -> Array<{ record, bytes }>
  let totalCachedCount = 0;
  let totalCachedBytes = 0;

  function deleteSymbolTracking(key) {
    symbolStats.delete(key);
    lastBooks.delete(key);
    latestRawSnapshots.delete(key);
    lastRestFetchAt.delete(key);
    const cached = historyCache.get(key);
    if (cached) {
      for (const entry of cached) {
        totalCachedBytes = Math.max(0, totalCachedBytes - entry.bytes);
      }
      totalCachedCount = Math.max(0, totalCachedCount - cached.length);
      historyCache.delete(key);
    }
  }

  function pushHistoryCache(key, snapshotRecord) {
    if (maxCachedPerSymbol <= 0 || maxTotalCached <= 0 || maxCacheBytes <= 0) return;
    let list = historyCache.get(key);
    if (list) {
      // Refresh LRU order.
      historyCache.delete(key);
      historyCache.set(key, list);
    } else {
      list = [];
      historyCache.set(key, list);
    }
    const entryBytes = estimatePayloadBytes(snapshotRecord);
    list.push({ record: snapshotRecord, bytes: entryBytes });
    totalCachedCount += 1;
    totalCachedBytes += entryBytes;

    if (list.length > maxCachedPerSymbol) {
      const drop = list.length - maxCachedPerSymbol;
      const removed = list.splice(0, drop);
      for (const r of removed) {
        totalCachedBytes = Math.max(0, totalCachedBytes - r.bytes);
      }
      totalCachedCount = Math.max(0, totalCachedCount - drop);
    }

    while ((totalCachedCount > maxTotalCached || totalCachedBytes > maxCacheBytes) && historyCache.size > 0) {
      const oldestKey = historyCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestList = historyCache.get(oldestKey);
      if (oldestKey === key) {
        if (oldestList.length <= 1) break;
        const removed = oldestList.shift();
        totalCachedCount = Math.max(0, totalCachedCount - 1);
        totalCachedBytes = Math.max(0, totalCachedBytes - (removed?.bytes ?? 0));
      } else {
        for (const r of oldestList) {
          totalCachedBytes = Math.max(0, totalCachedBytes - r.bytes);
        }
        totalCachedCount = Math.max(0, totalCachedCount - oldestList.length);
        historyCache.delete(oldestKey);
      }
    }
  }

  function getOrCreateSymbolStat(market, symbol) {
    const key = symbolKey(market, symbol);
    let stat = symbolStats.get(key);
    if (stat) {
      // Refresh LRU position on access.
      symbolStats.delete(key);
      symbolStats.set(key, stat);
      return stat;
    }
    stat = {
      market,
      symbol,
      ok: null,
      records: 0,
      errors: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null,
    };
    symbolStats.set(key, stat);
    while (symbolStats.size > maxTrackedSymbols) {
      const oldestKey = symbolStats.keys().next().value;
      if (oldestKey === undefined) break;
      deleteSymbolTracking(oldestKey);
    }
    return stat;
  }

  function pruneEvictedWatchlistKeys(watchlist) {
    const activeKeys = new Set();
    for (const item of watchlist) {
      if (item?.market && item?.symbol) {
        activeKeys.add(symbolKey(item.market, item.symbol));
      }
    }
    for (const key of symbolStats.keys()) {
      if (!activeKeys.has(key)) {
        deleteSymbolTracking(key);
      }
    }
  }

  function prepareDepthPayload(market, symbol, book, fromLocal) {
    const key = symbolKey(market, symbol);
    const t = Number.isFinite(book.t) ? book.t : now();

    if (storageFormat === 'columnar') {
      let fullBids = normalizeBookSide(book.bids, true);
      let fullAsks = normalizeBookSide(book.asks, false);
      const mid = resolveMidPrice(fullBids, fullAsks);
      if (rangePct && mid > 0) {
        ({ bids: fullBids, asks: fullAsks } = filterByRange(fullBids, fullAsks, rangePct, mid));
      }
      latestRawSnapshots.set(key, {
        bids: fullBids.slice(0, Math.min(levels, 200)),
        asks: fullAsks.slice(0, Math.min(levels, 200)),
        t,
      });

      if (mid > 0) {
        const wide = buildWideDepthColumn({
          bids: fullBids,
          asks: fullAsks,
          t,
          bucket: groupStep ?? undefined,
          nearLevels: gridNearLevels,
          minHalfRangePct,
          farStepMult: 5,
          farDistanceRatio: minHalfRangePct,
          maxDistanceRatio: Math.max(farRangePct, rangePct ?? 0),
          coverNearGap: true,
        });
        if (wide.v && wide.bucket > 0) {
          const compactV = Array.from(wide.v, roundCompactQty);
          const farSummary = compactFarSummary(wide.far);
          const payload = {
            kind: 'column',
            t,
            bucket: wide.bucket,
            kb: wide.kb,
            v: compactV,
            mid: wide.mid,
            bestBid: wide.bestBid,
            bestAsk: wide.bestAsk,
            ...(farSummary !== undefined ? { far: farSummary } : {}),
          };
          const fullSnapshot = { type: 'depth', ...payload };
          return { payload, fullSnapshot };
        }
      }
      const emptyPayload = { kind: 'snapshot', bids: fullBids.slice(0, levels), asks: fullAsks.slice(0, levels), t };
      return { payload: emptyPayload, fullSnapshot: { type: 'depth', ...emptyPayload } };
    }

    const allowDiff = Boolean(fromLocal && recordMode === 'delta');
    const shouldPreserveFar = rawPreserveFarDepth === true || (rawPreserveFarDepth !== false && Boolean(fromLocal || autoGrid));
    const shouldTransform = Boolean(allowDiff || fromLocal || shouldPreserveFar || rangePct || useWideGrouping);
    let bids = shouldTransform
      ? normalizeBookSide(book.bids, true)
      : (Array.isArray(book.bids) ? book.bids.slice(0, levels) : []);
    let asks = shouldTransform
      ? normalizeBookSide(book.asks, false)
      : (Array.isArray(book.asks) ? book.asks.slice(0, levels) : []);

    let farSummary;

    if (shouldTransform) {
      const mid = resolveMidPrice(bids, asks);
      if (rangePct) {
        ({ bids, asks } = filterByRange(bids, asks, rangePct, mid));
      }
      const fullBidsForFar = bids;
      const fullAsksForFar = asks;
      if (useWideGrouping && mid > 0) {
        const step = computeWideStep(mid, groupStep, minHalfRangePct, gridNearLevels);
        bids = groupBookSide(bids, step, false);
        asks = groupBookSide(asks, step, true);
      }
      bids = bids.slice(0, levels);
      asks = asks.slice(0, levels);
      if (shouldPreserveFar && mid > 0) {
        const bidTruncated = !autoGrid && !useWideGrouping && fullBidsForFar.length > bids.length && bids.length > 0;
        const askTruncated = !autoGrid && !useWideGrouping && fullAsksForFar.length > asks.length && asks.length > 0;
        const slicedMinBid = bidTruncated ? bids[bids.length - 1][0] : null;
        const slicedMaxAsk = askTruncated ? asks[asks.length - 1][0] : null;
        const wide = buildWideDepthColumn({
          bids: fullBidsForFar,
          asks: fullAsksForFar,
          t,
          nearLevels: gridNearLevels,
          minHalfRangePct: autoGrid ? minHalfRangePct : 0,
          farDistanceRatio: autoGrid ? minHalfRangePct : 0.05,
          maxDistanceRatio: Math.max(farRangePct, rangePct ?? 0),
          coverNearGap: true,
          ...(slicedMinBid > 0 ? { farBidMaxOverride: slicedMinBid - 1e-9 } : {}),
          ...(slicedMaxAsk > 0 ? { farAskMinOverride: slicedMaxAsk + 1e-9 } : {}),
        });
        if (wide.far && (wide.far.bids.length > 0 || wide.far.asks.length > 0)) {
          farSummary = wide.far;
        }
      }
    }

    const fullSnapshot = farSummary !== undefined
      ? { type: 'depth', kind: 'snapshot', bids, asks, t, far: farSummary }
      : { type: 'depth', kind: 'snapshot', bids, asks, t };

    if (!allowDiff) {
      const payload = farSummary !== undefined
        ? { kind: 'snapshot', bids, asks, t, far: farSummary }
        : { kind: 'snapshot', bids, asks, t };
      return { payload, fullSnapshot };
    }

    const prev = lastBooks.get(key);
    const needSnapshot = !prev || (prev.sinceSnapshot >= snapshotEvery);
    if (needSnapshot) {
      const bidsMap = new Map(bids);
      const asksMap = new Map(asks);
      lastBooks.set(key, { bids: bidsMap, asks: asksMap, sinceSnapshot: 1 });
      const payload = farSummary !== undefined
        ? { kind: 'snapshot', bids, asks, t, far: farSummary }
        : { kind: 'snapshot', bids, asks, t };
      return { payload, fullSnapshot };
    }

    const bidDiff = buildDiffLevels(prev.bids, bids);
    const askDiff = buildDiffLevels(prev.asks, asks);
    lastBooks.set(key, {
      bids: bidDiff.nextMap,
      asks: askDiff.nextMap,
      sinceSnapshot: prev.sinceSnapshot + 1,
    });
    const payload = farSummary !== undefined
      ? { kind: 'delta', bids: bidDiff.delta, asks: askDiff.delta, t, far: farSummary }
      : { kind: 'delta', bids: bidDiff.delta, asks: askDiff.delta, t };
    return { payload, fullSnapshot };
  }

  function runPrune() {
    if (watchlistManager && typeof watchlistManager.pruneStale === 'function') {
      try {
        watchlistManager.pruneStale();
      } catch {
        // Ignore stale watchlist pruning errors.
      }
    }
    if (typeof tickRecorder.prune !== 'function') return null;
    try {
      const result = tickRecorder.prune();
      pruneCount += 1;
      bytesSincePrune = 0;
      lastPruneAt = now();
      lastPruneResult = result ?? null;
      return result;
    } catch (err) {
      errors += 1;
      lastError = {
        market: null,
        symbol: null,
        code: err?.code ?? null,
        message: err?.message ?? String(err),
        time: now(),
      };
      logError(logger, '[depth-recorder] prune failed', err);
      return null;
    }
  }

  async function fetchAndRecordDepth(market, symbol, signal, { abortIfStopped = false, restCooldownMs = 0, pollStats = null } = {}) {
    if ((abortIfStopped && !running) || signal?.aborted) return null;
    const key = symbolKey(market, symbol);
    const stat = getOrCreateSymbolStat(market, symbol);
    try {
      let book = null;
      let fromLocal = false;
      if (hasLocalBook) {
        book = getLocalBook(market, symbol);
        if (book && typeof book === 'object') {
          fromLocal = true;
          if (pollStats) pollStats.localCount += 1;
        }
      }
      if (!fromLocal) {
        if (!hasFetchDepth) {
          return null;
        }
        if (abortIfStopped && typeof shouldDeferRest === 'function' && shouldDeferRest(market, symbol)) {
          return null;
        }
        if (restCooldownMs > 0) {
          const prevRest = lastRestFetchAt.get(key) ?? -Infinity;
          const elapsed = now() - prevRest;
          if (elapsed >= 0 && elapsed < restCooldownMs) {
            return null;
          }
        }
        lastRestFetchAt.set(key, now());
        if (pollStats) pollStats.restCount += 1;
        book = await fetchDepth(market, symbol, { signal, levels });
      }

      if ((abortIfStopped && !running) || signal?.aborted) return null;
      if (!book || typeof book !== 'object') {
        throw new Error(`Invalid depth response for ${market}/${symbol}`);
      }

      const { payload, fullSnapshot } = prepareDepthPayload(market, symbol, book, fromLocal);
      if ((abortIfStopped && !running) || signal?.aborted) return null;

      const ok = tickRecorder.recordDepth(market, symbol, payload);

      if (ok !== false) {
        recorded += 1;
        stat.records += 1;
        stat.ok = true;
        stat.lastSuccessAt = now();
        pushHistoryCache(key, fullSnapshot);

        const estBytes = estimatePayloadBytes(payload);
        writtenBytes += estBytes;
        bytesSincePrune += estBytes;
        if (bytesSincePrune >= pruneBytesInterval) {
          runPrune();
        }
      }

      if (payload.kind === 'column') {
        return { ...payload };
      }
      return payload.far !== undefined
        ? { t: payload.t, kind: payload.kind, bids: payload.bids, asks: payload.asks, far: payload.far }
        : { t: payload.t, kind: payload.kind, bids: payload.bids, asks: payload.asks };
    } catch (err) {
      if ((signal?.aborted || (abortIfStopped && !running)) && isAbortError(err)) {
        return null;
      }
      if (abortIfStopped && !running) {
        return null;
      }

      const errTime = now();
      const message = err?.message ?? String(err);
      errors += 1;
      stat.errors += 1;
      stat.ok = false;
      stat.lastErrorAt = errTime;
      stat.lastError = message;
      lastError = {
        market,
        symbol,
        code: err?.code ?? null,
        message,
        time: errTime,
      };
      logError(logger, `[depth-recorder] fetch failed for ${market}/${symbol}: ${message}`, err);
      if (!abortIfStopped) {
        throw err;
      }
      return null;
    }
  }

  async function pollSymbol(item, signal, restCooldownMs, pollStats) {
    const market = item?.market;
    const symbol = item?.symbol;
    if (!market || !symbol || signal.aborted || !running) return;
    await fetchAndRecordDepth(market, symbol, signal, {
      abortIfStopped: true,
      restCooldownMs,
      pollStats,
    });
  }

  function scheduleNextPoll(symbolCount) {
    if (!running || hasExplicitIntervalMs) return;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const delayMs = getEffectiveIntervalMs(symbolCount);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!running) return;
      void pollOnce();
    }, delayMs);
    pollTimer.unref?.();
  }

  async function pollOnce() {
    if (!running || !activeController) return;
    if (polling) {
      skippedPolls += 1;
      return;
    }
    const signal = activeController.signal;
    if (signal.aborted) return;

    polling = true;
    polls += 1;
    lastPollAt = now();

    let symbolCount = 0;
    const pollStats = { localCount: 0, restCount: 0 };
    try {
      const rawWatchlist = resolveWatchlist();
      const watchlist = rawWatchlist.slice(0, maxSymbols);
      symbolCount = watchlist.length;
      pruneEvictedWatchlistKeys(watchlist);

      const restCooldownMs = (!hasExplicitIntervalMs && hasLocalBook && lastPollLocalCount > 0)
        ? getRestCooldownMs(symbolCount)
        : 0;

      for (let i = 0; i < watchlist.length; i += chunkSize) {
        if (!running || signal.aborted) break;
        const chunk = watchlist.slice(i, i + chunkSize);
        await Promise.allSettled(chunk.map(item => pollSymbol(item, signal, restCooldownMs, pollStats)));
      }
      lastPollLocalCount = pollStats.localCount;
      lastPollRestCount = pollStats.restCount;
    } finally {
      polling = false;
      if (running && !hasExplicitIntervalMs) {
        scheduleNextPoll(symbolCount);
      }
    }
  }

  async function touchAndSnapshot(market, symbol, opts = {}) {
    const m = typeof market === 'string' ? market.trim() : '';
    const s = typeof symbol === 'string' ? symbol.trim() : '';
    if (!m || !s) {
      throw new TypeError('market and symbol must be non-empty strings');
    }

    if (watchlistManager && typeof watchlistManager.touchSymbol === 'function') {
      watchlistManager.touchSymbol(m, s);
    }

    const signal = opts?.signal ?? activeController?.signal ?? new AbortController().signal;
    return fetchAndRecordDepth(m, s, signal, { abortIfStopped: false });
  }

  /**
   * Returns a Bookmap-ready wide heatmap history batch immediately from the
   * in-memory ring buffer (falling back to tickRecorder disk records if cold).
   */
  function getRecentHistory(market, symbol, opts = {}) {
    const m = typeof market === 'string' ? market.trim() : '';
    const s = typeof symbol === 'string' ? symbol.trim() : '';
    if (!m || !s) {
      return buildWideHeatmapBatch({ records: [], ...opts });
    }
    const key = symbolKey(m, s);
    const { from, to, includeDisk = true, ...batchOpts } = opts;
    const fromMs = Number.isFinite(Number(from)) ? Number(from) : -Infinity;
    const toMs = Number.isFinite(Number(to)) ? Number(to) : Infinity;

    const cached = historyCache.get(key);
    const warmDepth = cached && cached.length > 0
      ? cached.map(e => e.record).filter(r => r.t >= fromMs && r.t <= toMs)
      : [];

    let records = warmDepth;
    if (includeDisk && typeof tickRecorder.readRecords === 'function') {
      const diskRecords = tickRecorder.readRecords({
        market: m,
        symbol: s,
        ...(Number.isFinite(fromMs) ? { from: fromMs } : {}),
        ...(Number.isFinite(toMs) ? { to: toMs } : {}),
      });
      if (warmDepth.length === 0) {
        records = diskRecords;
      } else if (Array.isArray(diskRecords) && diskRecords.length > 0) {
        // Merge earlier disk depth + all disk trades with warm RAM snapshots
        // so opening the panel fills the full recorded history immediately.
        const earliestWarmT = warmDepth[0].t;
        const warmTimes = new Set(warmDepth.map(r => r.t));
        const merged = [];
        for (const rec of diskRecords) {
          if (!rec) continue;
          if (rec.type === 'trade') {
            merged.push(rec);
          } else if (rec.type === 'depth' && (rec.t < earliestWarmT || !warmTimes.has(rec.t))) {
            merged.push(rec);
          }
        }
        for (const rec of warmDepth) {
          merged.push(rec);
        }
        merged.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
        records = merged;
      }
    }

    return buildWideHeatmapBatch({
      records,
      nearLevels: batchOpts.nearLevels ?? gridNearLevels,
      minHalfRangePct: batchOpts.minHalfRangePct ?? minHalfRangePct,
      farRangePct: batchOpts.farRangePct ?? farRangePct,
      ...batchOpts,
    });
  }

  function getLatestRawSnapshot(market, symbol) {
    const m = typeof market === 'string' ? market.trim() : '';
    const s = typeof symbol === 'string' ? symbol.trim() : '';
    if (!m || !s) return null;
    return latestRawSnapshots.get(symbolKey(m, s)) ?? null;
  }

  function clearHistoryCache(market, symbol) {
    if (market && symbol) {
      const key = symbolKey(market, symbol);
      const cached = historyCache.get(key);
      if (cached) {
        for (const entry of cached) {
          totalCachedBytes = Math.max(0, totalCachedBytes - entry.bytes);
        }
        totalCachedCount = Math.max(0, totalCachedCount - cached.length);
        historyCache.delete(key);
      }
      return;
    }
    historyCache.clear();
    totalCachedCount = 0;
    totalCachedBytes = 0;
  }

  function start() {
    if (running) return;
    running = true;
    activeController = new AbortController();

    runPrune();
    pruneTimer = setInterval(runPrune, pruneIntervalMs);
    pruneTimer.unref?.();

    if (initialDelayMs > 0) {
      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (!running) return;
        void pollOnce();
        if (hasExplicitIntervalMs) {
          pollTimer = setInterval(() => {
            void pollOnce();
          }, intervalMs);
          pollTimer.unref?.();
        }
      }, initialDelayMs);
      pollTimer.unref?.();
    } else {
      void pollOnce();
      if (hasExplicitIntervalMs) {
        pollTimer = setInterval(() => {
          void pollOnce();
        }, intervalMs);
        pollTimer.unref?.();
      }
    }
  }

  function stop() {
    running = false;
    if (pollTimer) {
      clearTimeout(pollTimer);
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    polling = false;
  }

  function getStatus() {
    const symbols = {};
    for (const [key, stat] of symbolStats.entries()) {
      symbols[key] = { ...stat };
    }
    const watchlist = resolveWatchlist();
    return {
      running,
      storageFormat,
      intervalMs,
      localIntervalMs,
      effectiveIntervalMs: getEffectiveIntervalMs(watchlist.length),
      lastPollLocalCount,
      lastPollRestCount,
      levels,
      pruneIntervalMs,
      pruneBytesInterval,
      polls,
      skippedPolls,
      recorded,
      errors,
      pruneCount,
      writtenBytes,
      cachedSymbols: historyCache.size,
      cachedSnapshots: totalCachedCount,
      cachedBytes: totalCachedBytes,
      maxCacheBytes,
      maxCachedColumnsPerSymbol: maxCachedPerSymbol,
      lastPollAt,
      lastPruneAt,
      lastPruneResult: lastPruneResult ? { ...lastPruneResult } : null,
      lastError: lastError ? { ...lastError } : null,
      symbols,
    };
  }

  return {
    start,
    stop,
    getStatus,
    touchAndSnapshot,
    getRecentHistory,
    getLatestRawSnapshot,
    clearHistoryCache,
  };
}
