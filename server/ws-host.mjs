import { timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const HOST_RE = /^(127\.0\.0\.1|localhost):(\d+)$/i;
const ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d+)$/i;
const BEARER_RE = /^Bearer\s+(.+)$/i;
const DEFAULT_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

const MAX_CALL_ID_LENGTH = 128;

function isValidCallId(id) {
  return (typeof id === 'string' && id.length > 0 && id.length <= MAX_CALL_ID_LENGTH)
    || (typeof id === 'number' && Number.isFinite(id));
}

function normalizeAllowedPorts(allowedPorts) {
  const portSet = new Set();
  if (allowedPorts == null) return portSet;
  const items = typeof allowedPorts[Symbol.iterator] === 'function' && typeof allowedPorts !== 'string'
    ? allowedPorts
    : [allowedPorts];
  for (const item of items) {
    const num = Number(item);
    if (Number.isInteger(num) && num > 0 && num <= 65535) {
      portSet.add(String(num));
    }
  }
  return portSet;
}

function verifyToken(candidate, expected) {
  if (typeof candidate !== 'string' || typeof expected !== 'string' || expected.length === 0) {
    return false;
  }
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractBearerToken(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const match = BEARER_RE.exec(authHeader.trim());
  return match ? match[1] : null;
}

function extractQueryToken(reqUrl) {
  try {
    const url = new URL(reqUrl || '/', 'http://127.0.0.1');
    const values = url.searchParams.getAll('t');
    return values.length === 1 ? values[0] : null;
  } catch {
    return null;
  }
}

function rejectUpgrade(socket, statusCode) {
  try {
    if (socket && !socket.destroyed && socket.writable) {
      const statusText = statusCode === 401 ? 'Unauthorized' : 'Forbidden';
      socket.write(
        `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        'Connection: close\r\n' +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        'Content-Length: 0\r\n\r\n',
      );
    }
  } catch {}
  try {
    socket?.destroy();
  } catch {}
}

/**
 * Create a WebSocket host that validates local upgrades and bridges WS clients to an engine host.
 */
export function createWsHost({
  host,
  token,
  allowedPorts,
  maxPayloadBytes = 1024 * 1024,
  maxBufferedBytes = DEFAULT_MAX_BUFFERED_BYTES,
  onAppCall,
  onDroppedFrame,
  allowMissingOriginForTokenClients = false,
  pingIntervalMs = 30000,
} = {}) {
  if (!host || typeof host.attachClient !== 'function') {
    throw new TypeError('host must provide attachClient()');
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new TypeError('token must be a non-empty string');
  }

  const bufferedLimit = Number.isFinite(maxBufferedBytes) && maxBufferedBytes > 0
    ? maxBufferedBytes
    : DEFAULT_MAX_BUFFERED_BYTES;
  const portSet = normalizeAllowedPorts(allowedPorts);
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });
  const sockets = new Set();
  let droppedFrames = 0;
  const heartbeatMs = Number.isFinite(pingIntervalMs) && pingIntervalMs > 0 ? Math.trunc(pingIntervalMs) : 0;
  let heartbeatTimer = null;
  if (heartbeatMs > 0) {
    heartbeatTimer = setInterval(() => {
      for (const client of [...sockets]) {
        if (client._mdAlive === false) {
          try { client.terminate(); } catch {}
          continue;
        }
        client._mdAlive = false;
        try {
          if (client.readyState === WebSocket.OPEN) client.ping();
        } catch {
          try { client.terminate(); } catch {}
        }
      }
    }, heartbeatMs);
    heartbeatTimer.unref?.();
  }

  function isDroppableStreamMessage(message) {
    if (!message || typeof message !== 'object') return false;
    if (message.kind !== 'event') return false;
    const evType = message.event?.type;
    return evType === 'heatmap' || evType === 'depth' || evType === 'trades';
  }

  function sendBackpressureNotice(ws, message) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (ws._mdBackpressureNotified) return;
    ws._mdBackpressureNotified = true;
    try {
      ws.send(JSON.stringify({
        kind: 'backpressure',
        id: message?.id,
        channel: message?.event?.type ?? 'stream',
        droppedFrames,
        bufferedAmount: ws.bufferedAmount ?? 0,
        bufferedLimit,
      }));
    } catch {}
  }

  function safeWsSendMessage(ws, message) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const buffered = ws.bufferedAmount ?? 0;
    if (buffered > bufferedLimit) {
      if (isDroppableStreamMessage(message)) {
        droppedFrames += 1;
        if (typeof onDroppedFrame === 'function') {
          try {
            onDroppedFrame({
              id: message?.id,
              channel: message?.event?.type,
              bufferedAmount: buffered,
              bufferedLimit,
              droppedFrames,
            });
          } catch {}
        }
        sendBackpressureNotice(ws, message);
        return false;
      }
      // Critical RPC/lifecycle frames are never silently dropped unless buffer is catastrophically stalled.
      if (buffered > bufferedLimit * 4) {
        droppedFrames += 1;
        sendBackpressureNotice(ws, message);
        try { ws.close(1008, 'Backpressure limit exceeded'); } catch {}
        return false;
      }
    } else if (ws._mdBackpressureNotified) {
      ws._mdBackpressureNotified = false;
    }
    let text;
    try {
      text = JSON.stringify(message);
    } catch {
      return false;
    }
    try {
      ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  function safeWsSend(ws, text) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if ((ws.bufferedAmount ?? 0) > bufferedLimit) {
      droppedFrames += 1;
      sendBackpressureNotice(ws, null);
      return false;
    }
    try {
      ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  wss.on('connection', (ws) => {
    ws._mdAlive = true;
    ws.on('pong', () => { ws._mdAlive = true; });
    sockets.add(ws);

    const messageListeners = new Set();
    const closeListeners = new Set();
    const inflightAppIds = new Set();
    let closed = false;

    function emitClose() {
      if (closed) return;
      closed = true;
      sockets.delete(ws);
      for (const cb of [...closeListeners]) {
        try { cb(); } catch {}
      }
      closeListeners.clear();
      messageListeners.clear();
      inflightAppIds.clear();
    }

    const port = {
      on(event, cb) {
        if (typeof cb !== 'function') return port;
        if (event === 'message') messageListeners.add(cb);
        else if (event === 'close') closeListeners.add(cb);
        return port;
      },
      off(event, cb) {
        if (event === 'message') messageListeners.delete(cb);
        else if (event === 'close') closeListeners.delete(cb);
        return port;
      },
      postMessage(message) {
        if (closed) return;
        safeWsSendMessage(ws, message);
      },
      start() {},
      close() {
        emitClose();
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {}
      },
    };

    ws.on('close', () => {
      emitClose();
    });

    ws.on('error', () => {
      emitClose();
      try { ws.terminate(); } catch {}
    });

    ws.on('message', async (rawData, isBinary) => {
      if (closed || isBinary) return;
      let msg;
      try {
        const text = typeof rawData === 'string' ? rawData : rawData.toString('utf8');
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.kind === 'app-call') {
        if (!isValidCallId(msg.id)) return;
        if (typeof onAppCall !== 'function') {
          port.postMessage({
            kind: 'app-res',
            id: msg.id,
            ok: false,
            error: {
              code: 'UNAVAILABLE',
              message: 'app-call handler is not configured',
              retryable: false,
            },
          });
          return;
        }
        if (inflightAppIds.has(msg.id)) {
          port.postMessage({
            kind: 'app-res',
            id: msg.id,
            ok: false,
            error: {
              code: 'CONFLICT',
              message: 'duplicate in-flight app-call id',
              retryable: false,
            },
          });
          return;
        }
        inflightAppIds.add(msg.id);
        try {
          const data = await onAppCall(msg.action, msg.params ?? {});
          port.postMessage({ kind: 'app-res', id: msg.id, ok: true, data });
        } catch (error) {
          port.postMessage({
            kind: 'app-res',
            id: msg.id,
            ok: false,
            error: {
              code: typeof error?.code === 'string' ? error.code : 'INTERNAL',
              message: error?.message || '요청 처리 중 오류가 발생했습니다.',
              retryable: Boolean(error?.retryable),
            },
          });
        } finally {
          inflightAppIds.delete(msg.id);
        }
        return;
      }

      for (const cb of [...messageListeners]) {
        try { cb(msg); } catch {}
      }
    });

    host.attachClient(port);
  });

  function handleUpgrade(req, socket, head) {
    const rawHost = req?.headers?.host;
    if (typeof rawHost !== 'string') {
      rejectUpgrade(socket, 403);
      return;
    }
    const hostMatch = HOST_RE.exec(rawHost.trim());
    if (!hostMatch || !portSet.has(hostMatch[2])) {
      rejectUpgrade(socket, 403);
      return;
    }

    const bearerToken = extractBearerToken(req?.headers?.authorization);
    const rawOrigin = req?.headers?.origin;
    if (rawOrigin === undefined || rawOrigin === '') {
      const isMcpClient = allowMissingOriginForTokenClients === true
        && req?.headers?.['x-marketdesk-client'] === 'mcp'
        && typeof bearerToken === 'string'
        && bearerToken.length > 0;
      if (!isMcpClient) {
        rejectUpgrade(socket, 403);
        return;
      }
    } else if (typeof rawOrigin === 'string') {
      const originMatch = ORIGIN_RE.exec(rawOrigin.trim());
      if (!originMatch || !portSet.has(originMatch[2])) {
        rejectUpgrade(socket, 403);
        return;
      }
    } else {
      rejectUpgrade(socket, 403);
      return;
    }

    const hasAuthHeader = req?.headers?.authorization !== undefined;
    const candidateToken = hasAuthHeader ? bearerToken : extractQueryToken(req?.url);
    if (!verifyToken(candidateToken, token)) {
      rejectUpgrade(socket, 401);
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  }

  function broadcastAppEvent(event, payload) {
    const message = JSON.stringify({ kind: 'app-event', event, payload });
    for (const ws of sockets) {
      safeWsSend(ws, message);
    }
  }

  function close() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const ws of [...sockets]) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1001, 'Server closing');
        } else {
          ws.terminate();
        }
      } catch {}
    }
    sockets.clear();
    return new Promise((resolve) => {
      try {
        wss.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  function stats() {
    return {
      clients: sockets.size,
      droppedFrames,
    };
  }

  return {
    handleUpgrade,
    broadcastAppEvent,
    stats,
    close,
  };
}
