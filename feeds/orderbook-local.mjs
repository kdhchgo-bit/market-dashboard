const SUPPORTED_MARKETS = new Set(['crypto', 'spot', 'upbit']);
const MAX_BUFFER_EVENTS = 5000;
const FETCH_TIMEOUT_MS = 10000;
const GAP_RETRY_BASE_MS = 250;
const GAP_RETRY_MAX_MS = 5000;
const DEFAULT_CONNECT_TIMEOUT_MS = 12000;
const DEFAULT_MAX_STORED_LEVELS = 10000;

function buildWsUrl(market, symbol) {
  if (market === 'crypto') {
    return `wss://fstream.binance.com/ws/${symbol.toLowerCase()}@depth@100ms`;
  }
  if (market === 'spot') {
    return `wss://stream.binance.com:9443/ws/${symbol.toLowerCase()}@depth@100ms`;
  }
  if (market === 'upbit') {
    return 'wss://api.upbit.com/websocket/v1';
  }
  throw new Error(`Unsupported market: ${market}`);
}

function resolveDepthLimit(market, depthLimit) {
  const maxLimit = market === 'spot' ? 5000 : 1000;
  if (Number.isFinite(depthLimit) && depthLimit >= 1) {
    return Math.min(maxLimit, Math.floor(depthLimit));
  }
  return 1000;
}

function buildRestUrl(market, symbol, depthLimit) {
  const limit = resolveDepthLimit(market, depthLimit);
  if (market === 'crypto') {
    return `https://fapi.binance.com/fapi/v1/depth?symbol=${symbol}&limit=${limit}`;
  }
  if (market === 'spot') {
    return `https://api.binance.com/api/v3/depth?symbol=${symbol}&limit=${limit}`;
  }
  if (market === 'upbit') {
    return `https://api.upbit.com/v1/orderbook?markets=${symbol}`;
  }
  throw new Error(`Unsupported market: ${market}`);
}

function decodeWsMessage(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return JSON.parse(raw);
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) {
    return JSON.parse(raw.toString('utf8'));
  }
  if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
    const view = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    return JSON.parse(new TextDecoder().decode(view));
  }
  if (typeof raw === 'object' && typeof raw.data !== 'undefined') {
    return decodeWsMessage(raw.data);
  }
  if (typeof raw === 'object') return raw;
  return null;
}

function attachWsListeners(ws, { onOpen, onMessage, onError, onClose }) {
  if (typeof ws.on === 'function') {
    ws.on('open', onOpen);
    ws.on('message', onMessage);
    ws.on('error', onError);
    ws.on('close', onClose);
    return () => {
      if (typeof ws.off === 'function') {
        ws.off('open', onOpen);
        ws.off('message', onMessage);
        ws.off('error', onError);
        ws.off('close', onClose);
      } else if (typeof ws.removeListener === 'function') {
        ws.removeListener('open', onOpen);
        ws.removeListener('message', onMessage);
        ws.removeListener('error', onError);
        ws.removeListener('close', onClose);
      }
    };
  }
  if (typeof ws.addEventListener === 'function') {
    const handleMsg = ev => onMessage(ev?.data ?? ev);
    ws.addEventListener('open', onOpen);
    ws.addEventListener('message', handleMsg);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);
    return () => {
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('message', handleMsg);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    };
  }
  ws.onopen = onOpen;
  ws.onmessage = ev => onMessage(ev?.data ?? ev);
  ws.onerror = onError;
  ws.onclose = onClose;
  return () => {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
  };
}

function applyLevelUpdates(map, levels) {
  if (!Array.isArray(levels)) return;
  for (const level of levels) {
    if (!Array.isArray(level) || level.length < 2) continue;
    const price = Number(level[0]);
    const qty = Number(level[1]);
    if (!Number.isFinite(price) || price <= 0) continue;
    if (!Number.isFinite(qty) || qty <= 0) {
      map.delete(price);
    } else {
      map.set(price, qty);
    }
  }
}

function getBookBounds(bidsMap, asksMap) {
  let bestBid = null;
  let minBid = null;
  for (const price of bidsMap.keys()) {
    if (bestBid === null || price > bestBid) bestBid = price;
    if (minBid === null || price < minBid) minBid = price;
  }
  let bestAsk = null;
  let maxAsk = null;
  for (const price of asksMap.keys()) {
    if (bestAsk === null || price < bestAsk) bestAsk = price;
    if (maxAsk === null || price > maxAsk) maxAsk = price;
  }
  let mid = null;
  if (bestBid !== null && bestAsk !== null) mid = (bestBid + bestAsk) / 2;
  else if (bestBid !== null) mid = bestBid;
  else if (bestAsk !== null) mid = bestAsk;
  return { bestBid, minBid, bestAsk, maxAsk, mid };
}

export function createLocalOrderbook({
  market,
  symbol,
  snapshotIntervalMs = 250,
  rangePct = 0.10,
  maxStoredRangePct = null,
  maxStoredLevels = DEFAULT_MAX_STORED_LEVELS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  depthLimit,
  fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket,
  randomImpl = Math.random,
  onSnapshot,
  onError,
  logger,
} = {}) {
  if (!SUPPORTED_MARKETS.has(market)) {
    throw new Error(`Unsupported orderbook market: ${market}`);
  }
  if (!symbol || typeof symbol !== 'string') {
    throw new Error('symbol is required');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetchImpl is required');
  }
  if (typeof WebSocketImpl !== 'function') {
    throw new Error('WebSocketImpl is required');
  }

  const resolvedMaxStoredLevels = Number.isFinite(maxStoredLevels) && maxStoredLevels >= 1
    ? Math.floor(maxStoredLevels)
    : DEFAULT_MAX_STORED_LEVELS;
  const resolvedMaxStoredRangePct = Number.isFinite(maxStoredRangePct) && maxStoredRangePct > 0
    ? (maxStoredRangePct > 1 ? maxStoredRangePct / 100 : maxStoredRangePct)
    : null;

  const bidsMap = new Map();
  const asksMap = new Map();

  let started = false;
  let stopped = false;
  let synced = false;
  let lastUpdateId = null;
  let prevU = null;
  let resyncCount = 0;
  let prunedLevels = 0;
  let last429At = null;
  let last418At = null;

  let ws = null;
  let detachWs = null;
  let buffer = [];
  let bufferHead = 0;
  let syncInFlight = false;
  let syncPending = false;
  let pendingGapResync = false;
  let gapRetries = 0;
  let activeFetchController = null;
  let awaitingFirstEvent = false;
  let emittedInitialSnapshot = false;
  let backoffAttempt = 0;

  let snapshotTimer = null;
  let retryTimer = null;
  let reconnectTimer = null;
  let upbitFallbackTimer = null;
  let connectTimer = null;

  function emitInitialSnapshotIfNeeded() {
    if (emittedInitialSnapshot || stopped || !synced) return;
    if (!(snapshotIntervalMs > 0) || typeof onSnapshot !== 'function') return;
    emittedInitialSnapshot = true;
    queueMicrotask(() => {
      if (!stopped && synced) {
        try {
          onSnapshot(getSnapshot());
        } catch {
          // ignore listener errors
        }
      }
    });
  }

  function reportError(err) {
    logger?.warn?.(`[orderbook-local] ${market}:${symbol} ${err?.message ?? err}`);
    if (typeof onError === 'function') {
      try {
        onError(err);
      } catch {
        // ignore listener errors
      }
    }
  }

  function pruneOutOfRange(overrideMaxRangePct = resolvedMaxStoredRangePct) {
    let removed = 0;
    const { mid } = getBookBounds(bidsMap, asksMap);

    if (mid !== null && Number.isFinite(overrideMaxRangePct) && overrideMaxRangePct > 0) {
      const minBid = mid * (1 - overrideMaxRangePct);
      const maxAsk = mid * (1 + overrideMaxRangePct);
      for (const price of bidsMap.keys()) {
        if (price < minBid) {
          bidsMap.delete(price);
          removed += 1;
        }
      }
      for (const price of asksMap.keys()) {
        if (price > maxAsk) {
          asksMap.delete(price);
          removed += 1;
        }
      }
    }

    if (bidsMap.size > resolvedMaxStoredLevels) {
      const sortedBids = [...bidsMap.keys()].sort((a, b) => b - a);
      for (let i = resolvedMaxStoredLevels; i < sortedBids.length; i++) {
        bidsMap.delete(sortedBids[i]);
        removed += 1;
      }
    }

    if (asksMap.size > resolvedMaxStoredLevels) {
      const sortedAsks = [...asksMap.keys()].sort((a, b) => a - b);
      for (let i = resolvedMaxStoredLevels; i < sortedAsks.length; i++) {
        asksMap.delete(sortedAsks[i]);
        removed += 1;
      }
    }

    prunedLevels += removed;
    return removed;
  }

  function enforceMemoryBounds() {
    if (resolvedMaxStoredRangePct !== null
        || bidsMap.size > resolvedMaxStoredLevels
        || asksMap.size > resolvedMaxStoredLevels) {
      pruneOutOfRange(resolvedMaxStoredRangePct);
    }
  }

  function clearBuffer() {
    buffer = [];
    bufferHead = 0;
  }

  function pushBuffer(ev) {
    if (buffer.length - bufferHead >= MAX_BUFFER_EVENTS) {
      bufferHead += 1;
    }
    buffer.push(ev);
    if (bufferHead >= 1024 && bufferHead * 2 >= buffer.length) {
      buffer = buffer.slice(bufferHead);
      bufferHead = 0;
    }
  }

  function clearTimers() {
    if (snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (upbitFallbackTimer) {
      clearTimeout(upbitFallbackTimer);
      upbitFallbackTimer = null;
    }
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  }

  function closeWs() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (upbitFallbackTimer) {
      clearTimeout(upbitFallbackTimer);
      upbitFallbackTimer = null;
    }
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (detachWs) {
      detachWs();
      detachWs = null;
    }
    if (ws) {
      const target = ws;
      ws = null;
      const ignoreError = () => {};
      try {
        if (typeof target.on === 'function') target.on('error', ignoreError);
        else if (typeof target.addEventListener === 'function') target.addEventListener('error', ignoreError);
      } catch {
        // ignore listener errors
      }
      try {
        if (target.readyState === 0 && typeof target.terminate === 'function') target.terminate();
        else if (typeof target.close === 'function') target.close();
        else if (typeof target.terminate === 'function') target.terminate();
      } catch {
        // ignore close errors
      }
    }
  }

  function applyUpbitUnits(units, timestamp) {
    bidsMap.clear();
    asksMap.clear();
    if (Array.isArray(units)) {
      for (const u of units) {
        const bidPrice = Number(u?.bid_price);
        const bidSize = Number(u?.bid_size);
        if (Number.isFinite(bidPrice) && bidPrice > 0 && Number.isFinite(bidSize) && bidSize > 0) {
          bidsMap.set(bidPrice, bidSize);
        }
        const askPrice = Number(u?.ask_price);
        const askSize = Number(u?.ask_size);
        if (Number.isFinite(askPrice) && askPrice > 0 && Number.isFinite(askSize) && askSize > 0) {
          asksMap.set(askPrice, askSize);
        }
      }
    }
    lastUpdateId = timestamp != null ? Number(timestamp) : Date.now();
    synced = true;
    backoffAttempt = 0;
    emitInitialSnapshotIfNeeded();
  }

  function parseRetryAfterMs(res) {
    const raw = res?.headers?.get?.('retry-after');
    if (raw != null) {
      const sec = Number(raw);
      if (Number.isFinite(sec) && sec > 0) return sec * 1000;
    }
    return Math.min(60000, 1000 * (2 ** Math.min(backoffAttempt, 6)));
  }

  function scheduleRetry(delayMs) {
    if (stopped || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!stopped) {
        void syncSnapshot();
      }
    }, delayMs);
    retryTimer.unref?.();
  }

  function triggerResync(reason) {
    if (stopped) return;
    synced = false;
    awaitingFirstEvent = false;
    emittedInitialSnapshot = false;
    prevU = null;
    resyncCount += 1;
    logger?.info?.(`[orderbook-local] resync #${resyncCount} for ${market}:${symbol} (${reason})`);
    if (syncInFlight) {
      syncPending = true;
      if (reason === 'sequence gap') {
        pendingGapResync = true;
      }
      return;
    }
    void syncSnapshot();
  }

  function applyBinanceEvent(ev, isFirst) {
    const U = Number(ev.U);
    const u = Number(ev.u);
    if (!Number.isFinite(U) || !Number.isFinite(u)) return 'drop';
    const pu = ev.pu != null ? Number(ev.pu) : null;

    if (market === 'crypto') {
      if (isFirst) {
        if (u < lastUpdateId) return 'drop';
        const spansSnapshot = U <= lastUpdateId && u >= lastUpdateId;
        const chainsSnapshot = pu !== null && Number.isFinite(pu) && pu === lastUpdateId && u >= lastUpdateId;
        if (!spansSnapshot && !chainsSnapshot) {
          return 'gap';
        }
      } else {
        if (u <= prevU) return 'drop';
        if (pu !== prevU) {
          return 'gap';
        }
      }
    } else {
      // spot
      if (isFirst) {
        if (u <= lastUpdateId) return 'drop';
        if (!(U <= lastUpdateId + 1 && u >= lastUpdateId + 1)) {
          return 'gap';
        }
      } else {
        if (u <= prevU) return 'drop';
        if (U !== prevU + 1) {
          return 'gap';
        }
      }
    }

    applyLevelUpdates(bidsMap, ev.b);
    applyLevelUpdates(asksMap, ev.a);
    enforceMemoryBounds();
    prevU = u;
    lastUpdateId = u;
    return 'applied';
  }

  function drainBuffer() {
    while (bufferHead < buffer.length) {
      const ev = buffer[bufferHead];
      buffer[bufferHead] = undefined;
      bufferHead += 1;
      const status = applyBinanceEvent(ev, awaitingFirstEvent);
      if (status === 'drop') {
        continue;
      }
      if (status === 'gap') {
        // Keep the triggering event in buffer so the next snapshot can align against it.
        bufferHead -= 1;
        buffer[bufferHead] = ev;
        triggerResync('sequence gap');
        return 'gap';
      }
      if (awaitingFirstEvent) {
        awaitingFirstEvent = false;
        synced = true;
        emitInitialSnapshotIfNeeded();
      }
      gapRetries = 0;
    }
    clearBuffer();
    return 'ok';
  }

  async function syncSnapshot() {
    if (stopped) return;
    if (syncInFlight) {
      syncPending = true;
      return;
    }
    syncInFlight = true;
    syncPending = false;
    pendingGapResync = false;

    const controller = new AbortController();
    activeFetchController = controller;
    const timeoutId = setTimeout(() => {
      controller.abort(new Error(`Snapshot fetch timeout after ${FETCH_TIMEOUT_MS}ms for ${market}:${symbol}`));
    }, FETCH_TIMEOUT_MS);
    timeoutId.unref?.();

    try {
      const url = buildRestUrl(market, symbol, depthLimit);
      const res = await fetchImpl(url, { signal: controller.signal });
      if (stopped) return;

      if (res.status === 418) {
        last418At = Date.now();
        synced = false;
        const err = new Error(`HTTP 418 IP banned for ${market}:${symbol}`);
        err.status = 418;
        reportError(err);
        stop();
        return;
      }

      if (res.status === 429) {
        last429At = Date.now();
        synced = false;
        const delayMs = parseRetryAfterMs(res);
        backoffAttempt += 1;
        const err = new Error(`HTTP 429 rate limited for ${market}:${symbol} (retry in ${delayMs}ms)`);
        err.status = 429;
        err.retryAfterMs = delayMs;
        reportError(err);
        scheduleRetry(delayMs);
        return;
      }

      if (!res.ok) {
        const delayMs = Math.min(30000, 1000 * (2 ** Math.min(backoffAttempt, 5)));
        backoffAttempt += 1;
        const err = new Error(`HTTP ${res.status} fetching snapshot for ${market}:${symbol}`);
        err.status = res.status;
        reportError(err);
        scheduleRetry(delayMs);
        return;
      }

      const data = await res.json();
      if (stopped) return;

      backoffAttempt = 0;

      if (market === 'upbit') {
        const row = Array.isArray(data) ? data[0] : data;
        if (row?.orderbook_units) {
          applyUpbitUnits(row.orderbook_units, row.timestamp);
        }
        return;
      }

      bidsMap.clear();
      asksMap.clear();
      applyLevelUpdates(bidsMap, data?.bids);
      applyLevelUpdates(asksMap, data?.asks);
      enforceMemoryBounds();
      lastUpdateId = Number(data?.lastUpdateId ?? 0);
      prevU = null;
      synced = false;
      awaitingFirstEvent = true;

      drainBuffer();
    } catch (err) {
      if (!stopped) {
        const delayMs = Math.min(30000, 1000 * (2 ** Math.min(backoffAttempt, 5)));
        backoffAttempt += 1;
        reportError(err instanceof Error ? err : new Error(String(err)));
        scheduleRetry(delayMs);
      }
    } finally {
      clearTimeout(timeoutId);
      if (activeFetchController === controller) {
        activeFetchController = null;
      }
      syncInFlight = false;
      if (!stopped && syncPending && !retryTimer) {
        const isGap = pendingGapResync;
        syncPending = false;
        pendingGapResync = false;
        if (isGap) {
          const delayMs = Math.min(GAP_RETRY_MAX_MS, GAP_RETRY_BASE_MS * (2 ** Math.min(gapRetries, 5)));
          gapRetries += 1;
          scheduleRetry(delayMs);
        } else {
          void syncSnapshot();
        }
      }
    }
  }

  function handleWsMessage(raw) {
    if (stopped) return;
    if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      raw.arrayBuffer().then(
        buf => { if (!stopped) handleWsMessage(buf); },
        err => { if (!stopped) reportError(err instanceof Error ? err : new Error(String(err))); },
      );
      return;
    }
    let data;
    try {
      data = decodeWsMessage(raw);
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    if (!data || typeof data !== 'object') return;

    if (market === 'upbit') {
      if (Array.isArray(data.orderbook_units)) {
        if (upbitFallbackTimer) {
          clearTimeout(upbitFallbackTimer);
          upbitFallbackTimer = null;
        }
        applyUpbitUnits(data.orderbook_units, data.timestamp);
      }
      return;
    }

    // Binance depthUpdate check
    if (!Array.isArray(data.b) && !Array.isArray(data.a)) return;

    if (!synced && !awaitingFirstEvent) {
      pushBuffer(data);
      return;
    }

    if (syncInFlight) {
      pushBuffer(data);
      return;
    }

    pushBuffer(data);
    drainBuffer();
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const baseDelayMs = Math.min(30000, 1000 * (2 ** Math.min(backoffAttempt, 5)));
    const jitterRatio = backoffAttempt > 0 && typeof randomImpl === 'function' ? Math.max(0, Math.min(1, Number(randomImpl()) || 0)) : 0;
    const delayMs = Math.min(30000, baseDelayMs + Math.floor(jitterRatio * Math.min(2500, baseDelayMs * 0.25)));
    backoffAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!stopped) connectWs();
    }, delayMs);
    reconnectTimer.unref?.();
  }

  function connectWs() {
    if (stopped) return;
    closeWs();
    clearBuffer();
    synced = false;
    awaitingFirstEvent = false;
    emittedInitialSnapshot = false;
    prevU = null;
    gapRetries = 0;
    pendingGapResync = false;

    if (typeof WebSocketImpl !== 'function') {
      throw new Error('WebSocket implementation is not available.');
    }
    const url = buildWsUrl(market, symbol);
    ws = new WebSocketImpl(url);
    if (ws && typeof ws === 'object' && 'binaryType' in ws) {
      try {
        ws.binaryType = 'arraybuffer';
      } catch {
        // ignore read-only binaryType on custom mocks
      }
    }
    const currentWs = ws;
    if (Number.isFinite(connectTimeoutMs) && connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        connectTimer = null;
        if (stopped || ws !== currentWs) return;
        reportError(new Error(`WebSocket connect timeout after ${connectTimeoutMs}ms for ${market}:${symbol}`));
        closeWs();
        scheduleReconnect();
      }, connectTimeoutMs);
      connectTimer.unref?.();
    }

    detachWs = attachWsListeners(ws, {
      onOpen: () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        if (stopped) return;
        backoffAttempt = 0;
        if (market === 'upbit') {
          try {
            const sub = JSON.stringify([
              { ticket: `marketdesk-${symbol}-${Date.now()}` },
              { type: 'orderbook', codes: [symbol] },
            ]);
            ws.send(sub);
          } catch (err) {
            reportError(err instanceof Error ? err : new Error(String(err)));
          }
          if (!upbitFallbackTimer) {
            upbitFallbackTimer = setTimeout(() => {
              upbitFallbackTimer = null;
              if (!stopped && !synced) {
                void syncSnapshot();
              }
            }, 1500);
            upbitFallbackTimer.unref?.();
          }
        } else {
          void syncSnapshot();
        }
      },
      onMessage: handleWsMessage,
      onError: err => {
        if (stopped) return;
        const errorObj = err instanceof Error ? err : (err?.error instanceof Error ? err.error : new Error(err?.message ?? 'WebSocket error'));
        reportError(errorObj);
        if (market === 'upbit' && !synced) {
          void syncSnapshot();
        }
      },
      onClose: () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        if (stopped) return;
        synced = false;
        if (market === 'upbit') {
          void syncSnapshot();
        }
        scheduleReconnect();
      },
    });
  }

  function start() {
    if (started && !stopped) return;
    stopped = false;
    started = true;
    connectWs();

    if (snapshotIntervalMs > 0 && typeof onSnapshot === 'function') {
      snapshotTimer = setInterval(() => {
        if (!stopped && synced) {
          try {
            onSnapshot(getSnapshot());
          } catch {
            // ignore listener errors
          }
        }
      }, snapshotIntervalMs);
      snapshotTimer.unref?.();
    }
  }

  function stop() {
    stopped = true;
    started = false;
    synced = false;
    awaitingFirstEvent = false;
    emittedInitialSnapshot = false;
    syncPending = false;
    pendingGapResync = false;
    gapRetries = 0;
    clearBuffer();
    if (activeFetchController) {
      try {
        activeFetchController.abort(new Error('Stopped'));
      } catch {
        // ignore abort errors
      }
      activeFetchController = null;
    }
    clearTimers();
    closeWs();
    bidsMap.clear();
    asksMap.clear();
  }

  function groupSideLevels(levels, step, isAsk) {
    const buckets = new Map();
    const eps = 1e-9;
    for (const [p, q] of levels) {
      const raw = isAsk
        ? Math.ceil(p / step - eps) * step
        : Math.floor(p / step + eps) * step;
      const price = Number(raw.toPrecision(12));
      if (!(price > 0)) continue;
      buckets.set(price, (buckets.get(price) ?? 0) + q);
    }
    const out = [...buckets.entries()];
    out.sort((a, b) => (isAsk ? a[0] - b[0] : b[0] - a[0]));
    return out;
  }

  function getSnapshot({ rangePct: overrideRangePct, maxLevels, bucket } = {}) {
    const effectiveRangePct = overrideRangePct ?? rangePct;
    const { bestBid, bestAsk, mid } = getBookBounds(bidsMap, asksMap);

    const useRange = mid !== null && Number.isFinite(effectiveRangePct) && effectiveRangePct > 0;
    const minBid = useRange ? mid * (1 - effectiveRangePct) : -Infinity;
    const maxAsk = useRange ? mid * (1 + effectiveRangePct) : Infinity;

    let bids = [];
    for (const [price, qty] of bidsMap.entries()) {
      if (!useRange || price >= minBid) {
        bids.push([price, qty]);
      }
    }
    bids.sort((a, b) => b[0] - a[0]);

    let asks = [];
    for (const [price, qty] of asksMap.entries()) {
      if (!useRange || price <= maxAsk) {
        asks.push([price, qty]);
      }
    }
    asks.sort((a, b) => a[0] - b[0]);

    const useBucket = Number.isFinite(Number(bucket)) && Number(bucket) > 0 ? Number(bucket) : null;
    if (useBucket) {
      bids = groupSideLevels(bids, useBucket, false);
      asks = groupSideLevels(asks, useBucket, true);
    }

    if (Number.isFinite(maxLevels) && maxLevels > 0) {
      bids = bids.slice(0, maxLevels);
      asks = asks.slice(0, maxLevels);
    }

    return {
      bids,
      asks,
      mid,
      bestBid,
      bestAsk,
      ...(useBucket ? { bucket: useBucket } : {}),
      lastUpdateId,
      synced,
      t: Date.now(),
      resyncCount,
    };
  }

  function getStatus() {
    const { bestBid, minBid, bestAsk, maxAsk, mid } = getBookBounds(bidsMap, asksMap);
    const bidRangePct = mid && minBid !== null ? Math.max(0, (mid - minBid) / mid) : 0;
    const askRangePct = mid && maxAsk !== null ? Math.max(0, (maxAsk - mid) / mid) : 0;
    return {
      market,
      symbol,
      synced,
      lastUpdateId,
      resyncCount,
      last429At,
      last418At,
      levelsCount: bidsMap.size + asksMap.size,
      bidCount: bidsMap.size,
      askCount: asksMap.size,
      bestBid,
      bestAsk,
      spread: bestBid !== null && bestAsk !== null ? Number((bestAsk - bestBid).toPrecision(12)) : null,
      bidRangePct,
      askRangePct,
      prunedLevels,
      maxStoredLevels: resolvedMaxStoredLevels,
    };
  }

  return {
    start,
    stop,
    getSnapshot,
    getStatus,
    pruneOutOfRange,
  };
}
