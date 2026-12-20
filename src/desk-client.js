const DEFAULT_CONNECT_TIMEOUT_MS = 10000;
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];
const HEATMAP_RESYNC_COOLDOWN_MS = 5000;

function makeError(error, fallbackMessage = '요청 처리 중 오류가 발생했습니다.') {
  const message = error?.message || fallbackMessage;
  if (error?.code === 'ABORTED') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  if (error?.code) err.code = error.code;
  err.retryable = Boolean(error?.retryable);
  if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs >= 0) {
    err.retryAfterMs = error.retryAfterMs;
  }
  return err;
}

function abortError(message = '요청이 취소되었습니다.') {
  return new DOMException(message, 'AbortError');
}

function createToken() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function createDeskClient({
  win = typeof window !== 'undefined' ? window : undefined,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  connect,
} = {}) {
  const hasConnect = typeof connect === 'function';
  const hasWindow = Boolean(win && typeof win.addEventListener === 'function' && typeof win.postMessage === 'function');
  const canConnect = hasConnect || hasWindow;
  const origin = hasWindow && win.location?.origin && win.location.origin !== 'null'
    ? win.location.origin
    : '*';

  let port = null;
  let nextId = 0;
  let connectTimer = null;
  let connectSeq = 0;
  let engineState = null;
  let destroyed = false;
  const winCleanups = [];

  function addWinListener(type, fn) {
    if (!win || typeof win.addEventListener !== 'function') return;
    win.addEventListener(type, fn);
    winCleanups.push(() => {
      try { win.removeEventListener?.(type, fn); } catch {}
    });
  }

  const stateListeners = new Set();
  const pendingCalls = new Map();
  const waitingCalls = new Map();
  const activeSubs = new Set();
  const subsById = new Map();

  function emitState(next) {
    engineState = { ...next };
    for (const cb of [...stateListeners]) {
      try { cb({ ...engineState }); } catch {}
    }
  }

  function clearConnectTimer() {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  }

  function rejectPendingCalls(error) {
    for (const [id, entry] of [...pendingCalls]) {
      pendingCalls.delete(id);
      entry.cleanup();
      entry.reject(error);
    }
  }

  function rejectWaitingCalls(error) {
    for (const [id, entry] of [...waitingCalls]) {
      waitingCalls.delete(id);
      entry.cleanup();
      entry.reject(error);
    }
  }

  function startConnectTimer() {
    if (!canConnect) return;
    clearConnectTimer();
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (port) return;
      connectSeq += 1;
      const timeoutError = makeError({ code: 'UNAVAILABLE', message: '엔진 연결 시간 초과' });
      emitState({ status: 'error', message: '엔진 연결 시간 초과' });
      rejectWaitingCalls(timeoutError);
    }, connectTimeoutMs);
  }

  function sendSub(sub) {
    if (sub.closed || !port || sub.sentOnPort === port) return;
    subsById.delete(sub.id);
    sub.id = ++nextId;
    subsById.set(sub.id, sub);
    sub.sentOnPort = port;
    try {
      port.postMessage({ kind: 'sub', id: sub.id, channel: sub.channel, params: sub.params });
    } catch {
      sub.sentOnPort = null;
    }
  }

  function clearHeatmapResyncTimer(sub) {
    const st = sub?.heatmapState;
    if (st && st.resyncTimer !== null) {
      clearTimeout(st.resyncTimer);
      st.resyncTimer = null;
    }
  }

  function resetHeatmapSyncState(sub) {
    if (sub.channel !== 'heatmap') return;
    clearHeatmapResyncTimer(sub);
    if (!sub.heatmapState) {
      sub.heatmapState = {
        epoch: null,
        lastSeq: null,
        awaitingSnapshot: true,
        resyncInFlight: false,
        lastResyncAt: 0,
        resyncTimer: null,
      };
    } else {
      sub.heatmapState.awaitingSnapshot = true;
      sub.heatmapState.resyncInFlight = false;
    }
  }

  function executeHeatmapResync(sub) {
    if (sub.closed || !activeSubs.has(sub) || !port) return;
    const st = sub.heatmapState;
    if (!st || st.resyncInFlight) return;
    st.resyncInFlight = true;
    st.awaitingSnapshot = true;
    st.lastResyncAt = Date.now();
    const prevId = sub.id;
    const wasSent = sub.sentOnPort === port;
    sub.sentOnPort = null;
    subsById.delete(prevId);
    if (wasSent) {
      try { port.postMessage({ kind: 'unsub', id: prevId }); } catch {}
    }
    sendSub(sub);
  }

  function requestHeatmapResync(sub) {
    if (sub.closed || !activeSubs.has(sub) || !port || sub.channel !== 'heatmap') return;
    const st = sub.heatmapState;
    if (!st || st.resyncInFlight || st.resyncTimer !== null) return;
    const elapsed = Date.now() - st.lastResyncAt;
    if (st.lastResyncAt > 0 && elapsed >= 0 && elapsed < HEATMAP_RESYNC_COOLDOWN_MS) {
      const waitMs = HEATMAP_RESYNC_COOLDOWN_MS - elapsed;
      st.resyncTimer = setTimeout(() => {
        st.resyncTimer = null;
        executeHeatmapResync(sub);
      }, waitMs);
      return;
    }
    executeHeatmapResync(sub);
  }

  function handleHeatmapEvent(sub, ev) {
    if (ev.epoch === undefined && ev.kind === undefined) {
      sub.callbacks.onHeatmap?.(ev);
      return;
    }
    if (!sub.heatmapState) resetHeatmapSyncState(sub);
    const st = sub.heatmapState;

    const isSnapshot = ev.kind === 'snapshot'
      || (ev.kind !== 'delta' && Array.isArray(ev.columns));

    if (isSnapshot) {
      let snapLastSeq = Number.isInteger(ev.lastSeq) ? ev.lastSeq : null;
      if (snapLastSeq === null && Array.isArray(ev.columns) && ev.columns.length > 0) {
        const tailSeq = ev.columns[ev.columns.length - 1]?.seq;
        if (Number.isInteger(tailSeq)) snapLastSeq = tailSeq;
      }
      if (ev.epoch !== undefined) st.epoch = ev.epoch;
      st.lastSeq = snapLastSeq;
      st.awaitingSnapshot = false;
      st.resyncInFlight = false;
      clearHeatmapResyncTimer(sub);
      sub.callbacks.onHeatmap?.(ev);
      return;
    }

    // Delta event continuity checks
    if (st.awaitingSnapshot) {
      requestHeatmapResync(sub);
      return;
    }
    if (ev.epoch !== undefined && st.epoch !== null && ev.epoch !== st.epoch) {
      requestHeatmapResync(sub);
      return;
    }
    const cols = Array.isArray(ev.newColumns) ? ev.newColumns : [];
    if (cols.length > 0) {
      const firstSeq = cols[0]?.seq;
      const lastSeq = cols[cols.length - 1]?.seq;
      if (Number.isInteger(st.lastSeq) && Number.isInteger(firstSeq)) {
        if (firstSeq <= st.lastSeq) {
          if (Number.isInteger(lastSeq) && lastSeq <= st.lastSeq) return;
          requestHeatmapResync(sub);
          return;
        }
        if (firstSeq !== st.lastSeq + 1) {
          requestHeatmapResync(sub);
          return;
        }
      }
      if (Number.isInteger(lastSeq)) {
        st.lastSeq = lastSeq;
      } else if (Number.isInteger(ev.lastSeq)) {
        st.lastSeq = ev.lastSeq;
      }
    } else if (Number.isInteger(ev.lastSeq)) {
      if (Number.isInteger(st.lastSeq) && ev.lastSeq > st.lastSeq + 1) {
        requestHeatmapResync(sub);
        return;
      }
      st.lastSeq = ev.lastSeq;
    }
    sub.callbacks.onHeatmap?.(ev);
  }

  function stopSub(sub) {
    if (sub.closed) return;
    sub.closed = true;
    clearHeatmapResyncTimer(sub);
    if (sub.retryTimer !== null) {
      clearTimeout(sub.retryTimer);
      sub.retryTimer = null;
    }
    activeSubs.delete(sub);
    subsById.delete(sub.id);
    sub.sentOnPort = null;
  }

  function scheduleReconnect(sub, minDelayMs = 0) {
    if (sub.closed || !activeSubs.has(sub) || sub.retryTimer !== null) return;
    const baseDelay = RECONNECT_DELAYS_MS[Math.min(sub.attempt, RECONNECT_DELAYS_MS.length - 1)];
    const overrideDelay = Number.isFinite(minDelayMs) && minDelayMs > 0 ? Math.min(minDelayMs, 60000) : 0;
    const delay = Math.max(baseDelay, overrideDelay);
    sub.attempt += 1;
    sub.retryTimer = setTimeout(() => {
      sub.retryTimer = null;
      if (sub.closed || !activeSubs.has(sub)) return;
      if (port) sendSub(sub);
    }, delay);
  }

  function handlePortMessage(event) {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    const { kind, id } = msg;

    if (kind === 'res') {
      const pending = pendingCalls.get(id);
      if (pending) {
        pendingCalls.delete(id);
        pending.cleanup();
        if (msg.ok) pending.resolve(msg.data);
        else pending.reject(makeError(msg.error));
        return;
      }

      const sub = subsById.get(id);
      if (sub && !msg.ok) {
        sub.sentOnPort = null;
        subsById.delete(id);
        const err = makeError(msg.error);
        if (msg.error?.code === 'UNAVAILABLE') {
          stopSub(sub);
          if (typeof sub.callbacks.onUnavailable === 'function') {
            sub.callbacks.onUnavailable({ type: 'unavailable', message: err.message, code: msg.error.code });
          } else {
            sub.callbacks.onError?.(err);
          }
          sub.callbacks.onClose?.({ type: 'close', reason: err.message, recoverable: false });
        } else if (msg.error?.retryable && !sub.closed) {
          sub.callbacks.onError?.(err);
          scheduleReconnect(sub, msg.error?.retryAfterMs);
        } else {
          stopSub(sub);
          sub.callbacks.onError?.(err);
          sub.callbacks.onClose?.({ type: 'close', reason: err.message, recoverable: false });
        }
      }
      return;
    }

    if (kind === 'backpressure') {
      const sub = id !== undefined ? subsById.get(id) : null;
      if (sub && !sub.closed && sub.channel === 'heatmap') {
        requestHeatmapResync(sub);
      } else {
        for (const activeSub of [...activeSubs]) {
          if (!activeSub.closed && activeSub.channel === 'heatmap') {
            requestHeatmapResync(activeSub);
          }
        }
      }
      return;
    }

    if (kind === 'event') {
      const sub = subsById.get(id);
      if (!sub || sub.closed) return;
      if (port && Number.isSafeInteger(msg.seq) && msg.seq > 0) {
        try {
          port.postMessage({ kind: 'ack', id, seq: msg.seq });
        } catch {}
      }
      const ev = msg.event;
      if (!ev || typeof ev !== 'object') return;
      switch (ev.type) {
        case 'open':
          sub.attempt = 0;
          sub.callbacks.onOpen?.();
          break;
        case 'trades':
          sub.callbacks.onTrades?.(ev.items ?? [], {
            dropped: ev.dropped,
            resyncRequired: Boolean(ev.resyncRequired),
          });
          break;
        case 'depth':
          sub.callbacks.onDepth?.(ev);
          break;
        case 'footprint':
        case 'backfill':
          sub.callbacks.onFootprint?.(ev);
          break;
        case 'heatmap':
          handleHeatmapEvent(sub, ev);
          break;
        case 'quality':
          sub.callbacks.onQuality?.(ev.quality ?? ev);
          break;
        case 'status':
          sub.callbacks.onStatus?.(ev);
          break;
        case 'unavailable':
          stopSub(sub);
          if (typeof sub.callbacks.onUnavailable === 'function') {
            sub.callbacks.onUnavailable(ev);
          } else {
            sub.callbacks.onClose?.({ type: 'close', reason: ev?.message || '시세 제공을 사용할 수 없습니다.', recoverable: false });
          }
          break;
        case 'close':
          sub.sentOnPort = null;
          subsById.delete(id);
          sub.callbacks.onClose?.(ev);
          if (ev.recoverable === true && !sub.closed) {
            scheduleReconnect(sub, ev.retryAfterMs);
          } else {
            stopSub(sub);
          }
          break;
      }
    }
  }

  function attachPort(nextPort) {
    if (destroyed) {
      try { nextPort?.close?.(); } catch {}
      return;
    }
    if (!nextPort || nextPort === port) return;
    if (port) {
      port.onmessage = null;
      try { port.close(); } catch {}
    }
    port = nextPort;
    clearConnectTimer();
    port.onmessage = handlePortMessage;
    port.start?.();

    if (engineState?.status !== 'ready') {
      emitState({ status: 'ready' });
    }

    for (const [id, entry] of [...waitingCalls]) {
      waitingCalls.delete(id);
      pendingCalls.set(id, entry);
      try {
        port.postMessage({ kind: 'call', id, method: entry.method, params: entry.params });
      } catch (error) {
        pendingCalls.delete(id);
        entry.cleanup();
        entry.reject(error);
      }
    }

    for (const sub of [...activeSubs]) {
      if (sub.closed) continue;
      if (sub.retryTimer !== null) {
        clearTimeout(sub.retryTimer);
        sub.retryTimer = null;
      }
      sub.attempt = 0;
      sub.sentOnPort = null;
      resetHeatmapSyncState(sub);
      sendSub(sub);
    }
  }

  function cleanupOnUnload() {
    connectSeq += 1;
    clearConnectTimer();
    const cancelErr = abortError();
    for (const [id, entry] of [...waitingCalls]) {
      waitingCalls.delete(id);
      entry.cleanup();
      entry.reject(cancelErr);
    }
    for (const [id, entry] of [...pendingCalls]) {
      pendingCalls.delete(id);
      entry.cleanup();
      if (port) {
        try { port.postMessage({ kind: 'cancel', id }); } catch {}
      }
      entry.reject(cancelErr);
    }
    for (const sub of [...activeSubs]) {
      const subId = sub.id;
      const sentOnCurrent = Boolean(port && sub.sentOnPort === port);
      stopSub(sub);
      if (sentOnCurrent) {
        try { port.postMessage({ kind: 'unsub', id: subId }); } catch {}
      }
    }
  }

  function handleConnectFailure(seq, error) {
    if (destroyed || seq !== connectSeq) return;
    clearConnectTimer();
    const message = error?.message || '엔진에 연결할 수 없습니다.';
    emitState({ status: 'error', message });
    rejectWaitingCalls(makeError({ code: error?.code || 'UNAVAILABLE', message }));
  }

  function handleConnectSuccess(seq, nextPort) {
    if (destroyed || seq !== connectSeq) {
      try { nextPort?.close?.(); } catch {}
      return;
    }
    if (!nextPort || typeof nextPort.postMessage !== 'function') {
      handleConnectFailure(seq, new Error('유효한 엔진 포트가 아닙니다.'));
      return;
    }
    attachPort(nextPort);
  }

  function runConnect() {
    if (destroyed || !hasConnect) return;
    const seq = ++connectSeq;
    startConnectTimer();
    let result;
    try {
      result = connect();
    } catch (error) {
      handleConnectFailure(seq, error);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(
        nextPort => handleConnectSuccess(seq, nextPort),
        error => handleConnectFailure(seq, error),
      );
    } else {
      handleConnectSuccess(seq, result);
    }
  }

  if (hasConnect) {
    addWinListener('pagehide', cleanupOnUnload);
    addWinListener('beforeunload', cleanupOnUnload);
    runConnect();
  } else if (hasWindow) {
    const requireToken = origin !== '*';
    let expectedPortToken = null;
    const stateToken = requireToken ? createToken() : null;

    function requestEnginePort() {
      if (requireToken) {
        expectedPortToken = createToken();
        win.postMessage({ type: 'request-engine-port', token: expectedPortToken, stateToken }, origin);
      } else {
        win.postMessage({ type: 'request-engine-port' }, origin);
      }
    }

    addWinListener('message', event => {
      if (event.source !== win) return;
      if (origin !== '*' && event.origin !== origin) return;
      const isTokenedEnginePort = Boolean(
        event.data &&
        typeof event.data === 'object' &&
        event.data.type === 'engine-port' &&
        (!requireToken || (expectedPortToken && event.data.token === expectedPortToken)) &&
        event.ports?.[0]
      );
      const isLegacyEnginePort = Boolean(event.data === 'engine-port' && event.ports?.[0]);
      if (isTokenedEnginePort || isLegacyEnginePort) {
        expectedPortToken = null;
        attachPort(event.ports[0]);
        return;
      }
      if (event.data && typeof event.data === 'object' && event.data.type === 'engine-state') {
        if (requireToken && event.data.token !== undefined && event.data.token !== stateToken) return;
        const next = { status: event.data.status };
        if (event.data.code !== undefined) next.code = event.data.code;
        if (event.data.message !== undefined) next.message = event.data.message;
        emitState(next);
        if (next.status === 'crashed' || next.status === 'error') {
          if (port) {
            port.onmessage = null;
            try { port.close(); } catch {}
            port = null;
          }
          for (const sub of activeSubs) sub.sentOnPort = null;
          const err = makeError({ code: 'UNAVAILABLE', message: next.message || '엔진 연결이 종료되었습니다.' });
          rejectPendingCalls(err);
          if (next.status === 'error') rejectWaitingCalls(err);
          if (requireToken && next.status === 'crashed') requestEnginePort();
        } else if (next.status === 'restarting') {
          startConnectTimer();
          if (requireToken) requestEnginePort();
        }
      }
    });
    addWinListener('pagehide', cleanupOnUnload);
    addWinListener('beforeunload', cleanupOnUnload);
    startConnectTimer();
    requestEnginePort();
  }

  function call(method, params = {}, opts = {}) {
    const signal = opts?.signal;
    if (signal?.aborted) {
      return Promise.reject(abortError());
    }
    if (!port && (engineState?.status === 'crashed' || engineState?.status === 'error')) {
      return Promise.reject(makeError({ code: 'UNAVAILABLE', message: engineState.message || '엔진에 연결할 수 없습니다.' }));
    }
    if (!port && !canConnect) {
      return Promise.reject(makeError({ code: 'UNAVAILABLE', message: '엔진 포트가 연결되지 않았습니다.' }));
    }

    const id = ++nextId;
    return new Promise((resolve, reject) => {
      let onAbort;
      const cleanup = () => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      };
      const entry = { method, params, resolve, reject, cleanup };
      if (signal) {
        onAbort = () => {
          cleanup();
          if (waitingCalls.delete(id)) {
            reject(abortError());
            return;
          }
          if (pendingCalls.delete(id)) {
            if (port) {
              try { port.postMessage({ kind: 'cancel', id }); } catch {}
            }
            reject(abortError());
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (port) {
        pendingCalls.set(id, entry);
        try {
          port.postMessage({ kind: 'call', id, method, params });
        } catch (error) {
          pendingCalls.delete(id);
          cleanup();
          reject(error);
        }
      } else {
        waitingCalls.set(id, entry);
      }
    });
  }

  function subscribe(channel, params, callbacks = {}) {
    const sub = {
      id: ++nextId,
      channel,
      params: params ?? {},
      callbacks: callbacks ?? {},
      closed: false,
      attempt: 0,
      retryTimer: null,
      sentOnPort: null,
      heatmapState: channel === 'heatmap'
        ? {
            epoch: null,
            lastSeq: null,
            awaitingSnapshot: true,
            resyncInFlight: false,
            lastResyncAt: 0,
            resyncTimer: null,
          }
        : null,
    };
    activeSubs.add(sub);
    if (port) {
      sendSub(sub);
    } else if (engineState?.status === 'error') {
      queueMicrotask(() => {
        if (sub.closed) return;
        const err = makeError({ code: 'UNAVAILABLE', message: engineState.message || '엔진에 연결할 수 없습니다.' });
        stopSub(sub);
        sub.callbacks.onError?.(err);
        sub.callbacks.onClose?.({ type: 'close', reason: err.message, recoverable: false });
      });
    }
    return {
      close() {
        if (sub.closed) return;
        const subId = sub.id;
        const sentOnCurrent = Boolean(port && sub.sentOnPort === port);
        stopSub(sub);
        if (sentOnCurrent) {
          try { port.postMessage({ kind: 'unsub', id: subId }); } catch {}
        }
      },
    };
  }

  function resetPortForRestart() {
    if (port) {
      port.onmessage = null;
      try { port.close(); } catch {}
      port = null;
    }
    for (const sub of activeSubs) sub.sentOnPort = null;
    rejectPendingCalls(makeError({ code: 'UNAVAILABLE', message: '엔진을 재시작하는 중입니다.' }));
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cleanupOnUnload();
    if (port) {
      port.onmessage = null;
      try { port.close?.(); } catch {}
      port = null;
    }
    for (const off of winCleanups) {
      try { off(); } catch {}
    }
    winCleanups.length = 0;
    stateListeners.clear();
  }

  return {
    call,
    destroy,
    onEngineState(cb) {
      if (typeof cb !== 'function') return () => {};
      stateListeners.add(cb);
      if (engineState) {
        try { cb({ ...engineState }); } catch {}
      }
      return () => { stateListeners.delete(cb); };
    },
    restartEngine() {
      if (destroyed) return;
      if (hasConnect) {
        resetPortForRestart();
        emitState({ status: 'restarting' });
        runConnect();
        return;
      }
      if (!hasWindow) return;
      resetPortForRestart();
      emitState({ status: 'restarting' });
      startConnectTimer();
      win.postMessage({ type: 'restart-engine' }, origin);
    },
    getAccess: opts => call('access.get', {}, opts),
    getRanks: opts => call('ranks.get', {}, opts),
    getScreener: (params, opts) => call('screener.page', params, opts),
    search: (params, opts) => call('search.all', params, opts),
    getSymbols: (params, opts) => call('search.symbols', params, opts),
    getBars: (params, opts) => call('bars.get', params, opts),
    getDepth: (params, opts) => call('depth.snapshot', params, opts),
    getPrints: (params, opts) => call('prints.get', params, opts),
    getAlerts: opts => call('alerts.get', {}, opts),
    mutateAlerts: (command, opts) => call('alerts.change', command, opts),
    getOrderHistory: (params, opts) => call('orderHistory.read', params, opts),
    setOrderHistoryRecording: (params, opts) => call('orderHistory.setRecording', params, opts),
    backfillFootprint: (params, opts) => call('footprint.backfill', params, opts),
    reaggregateFootprint: (params, opts) => call('footprint.reaggregate', params, opts),
    footprintKlines: (params, opts) => call('footprint.klines', params, opts),
    cancelBackfill: (params, opts) => call('backfill.cancel', params, opts),
    getHeatmapHistory: (params, opts) => call('heatmap.history', params, opts),
    subscribeTrades: ({ market, symbol }, callbacks) => subscribe('trades', { market, symbol }, callbacks),
    subscribeDepth: ({ market, symbol }, callbacks) => subscribe('depth', { market, symbol }, callbacks),
    subscribeFootprint: ({ market, symbol, interval }, callbacks) => subscribe('footprint', { market, symbol, interval }, callbacks),
    subscribeHeatmap: ({ market, symbol }, callbacks) => subscribe('heatmap', { market, symbol }, callbacks),
  };
}

export const deskClient = createDeskClient();
export default deskClient;
