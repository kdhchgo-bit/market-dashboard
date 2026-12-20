// Shared transport-agnostic engine host for MarketDesk message ports.

export const DEFAULT_VALID_ERROR_CODES = new Set([
  'INVALID_ARGUMENT',
  'UNAVAILABLE',
  'CONFLICT',
  'UPSTREAM_ERROR',
  'ABORTED',
  'INTERNAL',
]);

export function safePost(port, message) {
  try {
    port.postMessage(message);
  } catch {}
}

export function cleanupClient(state) {
  if (!state) return;
  for (const controller of state.controllers.values()) {
    try { controller.abort(); } catch {}
  }
  state.controllers.clear();
  for (const handle of state.subs.values()) {
    try { handle.close(); } catch {}
  }
  state.subs.clear();
}

export function createEngineHost({ engine, validErrorCodes } = {}) {
  if (!engine || typeof engine.call !== 'function' || typeof engine.subscribe !== 'function') {
    throw new TypeError('engine must provide call() and subscribe()');
  }

  const errorCodes = validErrorCodes instanceof Set
    ? validErrorCodes
    : new Set(validErrorCodes ?? DEFAULT_VALID_ERROR_CODES);

  const clients = new Map();
  let shuttingDown = false;

  function formatError(error, aborted = false) {
    const code = errorCodes.has(error?.code) ? error.code : (aborted ? 'ABORTED' : 'INTERNAL');
    const rawMsg = typeof error?.message === 'string'
      ? error.message.replace(/\r?\n\s*at\s+[\s\S]*$/, '').trim()
      : '';
    return {
      code,
      message: rawMsg || '요청 처리 중 오류가 발생했습니다.',
      retryable: Boolean(error?.retryable),
      ...(Number.isFinite(error?.retryAfterMs) && error.retryAfterMs >= 0 ? { retryAfterMs: error.retryAfterMs } : {}),
    };
  }

  function attachClient(port) {
    if (!port || clients.has(port)) return;
    if (shuttingDown) {
      try { port.close?.(); } catch {}
      return;
    }

    const addListener = typeof port.on === 'function'
      ? (event, handler) => port.on(event, handler)
      : (typeof port.addEventListener === 'function'
          ? (event, handler) => port.addEventListener(event, handler)
          : null);
    if (!addListener) {
      throw new TypeError('port must implement on() or addEventListener()');
    }

    const state = { controllers: new Map(), subs: new Map() };
    clients.set(port, state);

    addListener('close', () => {
      const existing = clients.get(port);
      if (!existing) return;
      clients.delete(port);
      cleanupClient(existing);
    });

    addListener('message', async event => {
      const data = event && typeof event === 'object' && 'data' in event ? event.data : event;
      if (shuttingDown || !data || typeof data !== 'object') return;
      const { kind, id } = data;
      if (id === undefined || id === null) return;

      if (kind === 'call') {
        if (state.controllers.has(id)) {
          safePost(port, {
            kind: 'res',
            id,
            ok: false,
            error: { code: 'CONFLICT', message: '중복된 요청 ID입니다.', retryable: false },
          });
          return;
        }
        const controller = new AbortController();
        state.controllers.set(id, controller);
        try {
          const result = await engine.call(data.method, data.params ?? {}, { signal: controller.signal });
          if (clients.has(port)) safePost(port, { kind: 'res', id, ok: true, data: result });
        } catch (error) {
          if (clients.has(port)) {
            safePost(port, { kind: 'res', id, ok: false, error: formatError(error, controller.signal.aborted) });
          }
        } finally {
          state.controllers.delete(id);
        }
        return;
      }

      if (kind === 'cancel') {
        state.controllers.get(id)?.abort();
        return;
      }

      if (kind === 'sub') {
        if (state.subs.has(id)) {
          safePost(port, {
            kind: 'res',
            id,
            ok: false,
            error: { code: 'CONFLICT', message: '이미 사용 중인 구독 ID입니다.', retryable: false },
          });
          return;
        }
        let seq = 0;
        let closedSync = false;
        let handle;
        try {
          handle = engine.subscribe(data.channel, data.params ?? {}, subEvent => {
            if (!clients.has(port)) return;
            if (handle && state.subs.get(id) !== handle) return;
            seq += 1;
            safePost(port, { kind: 'event', id, seq, event: subEvent });
            if (subEvent?.type === 'close') {
              closedSync = true;
              state.subs.delete(id);
              try { handle?.close(); } catch {}
            }
          });
          if (closedSync || !clients.has(port)) {
            try { handle.close(); } catch {}
          } else {
            state.subs.set(id, handle);
          }
        } catch (error) {
          safePost(port, { kind: 'res', id, ok: false, error: formatError(error, false) });
        }
        return;
      }

      if (kind === 'unsub') {
        const handle = state.subs.get(id);
        if (handle) {
          state.subs.delete(id);
          try { handle.close(); } catch {}
        }
        return;
      }

      if (kind === 'ack') {
        const handle = state.subs.get(id);
        if (handle && typeof handle.ack === 'function' && Number.isSafeInteger(data.seq) && data.seq > 0) {
          try { handle.ack(data.seq); } catch {}
        }
      }
    });

    port.start?.();
  }

  function closeAllClients() {
    shuttingDown = true;
    const entries = [...clients.entries()];
    clients.clear();
    for (const [port, state] of entries) {
      cleanupClient(state);
      try { port.close?.(); } catch {}
    }
  }

  async function shutdown() {
    if (shuttingDown) return;
    closeAllClients();
    await engine.close?.();
  }

  function clientCount() {
    return clients.size;
  }

  return {
    attachClient,
    cleanupClient,
    formatError,
    safePost,
    closeAllClients,
    shutdown,
    clientCount,
  };
}
