(() => {
  if (typeof window === 'undefined' || window.location?.protocol === 'app:') {
    return;
  }

  const TOKEN_STORAGE_KEY = 'market-desk-ws-token';
  const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];
  const WS_APP_ACTIONS = new Set([
    'settings.get',
    'settings.save',
    'secrets.status',
    'secrets.save',
    'app.licenses',
    'logs.recent',
    'journal.read',
    'journal.append',
  ]);
  const ENGINE_OUTBOUND_KINDS = new Set(['call', 'cancel', 'sub', 'unsub', 'ack']);
  const ALLOWED_APP_EVENTS = new Set(['access-changed', 'desk-log', 'select-symbol']);
  const ALLOWED_DETACH_PANELS = new Set(['watchlist', 'screener', 'alerts', 'depth', 'order-history', 'logs']);
  const SYMBOL_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
  const MARKET_SYMBOL_PATTERNS = Object.freeze({
    kr: /^\d{6}(?:_NX)?$/,
    us: /^[A-Z][A-Z0-9.-]{0,9}$/,
    crypto: /^[A-Z0-9]{2,20}$/,
    spot: /^[A-Z0-9]{2,20}$/,
    upbit: /^(KRW|BTC|USDT)-[A-Z0-9]{2,15}$/,
  });

  function isValidMarketSymbol(market, symbol) {
    if (typeof market !== 'string' || !Object.hasOwn(MARKET_SYMBOL_PATTERNS, market)) return false;
    if (typeof symbol !== 'string' || !SYMBOL_PATTERN.test(symbol)) return false;
    return MARKET_SYMBOL_PATTERNS[market].test(symbol);
  }

  const origin = typeof window.location?.origin === 'string' && window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : null;

  function resolveAndStoreToken() {
    let token = '';
    try {
      const url = new URL(window.location.href);
      const queryToken = url.searchParams.get('t');
      if (queryToken) {
        token = queryToken;
        try {
          window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
        } catch {
          // Ignore storage quota or privacy mode errors.
        }
        url.searchParams.delete('t');
        const nextSearch = url.searchParams.toString();
        const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
        try {
          window.history.replaceState(window.history.state, '', nextUrl);
        } catch {
          // Ignore history API errors.
        }
      } else {
        token = window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
      }
    } catch {
      try {
        token = window.sessionStorage.getItem(TOKEN_STORAGE_KEY) || '';
      } catch {
        token = '';
      }
    }
    return token;
  }

  const MISSING_TOKEN_MESSAGE =
    '인증 토큰이 없어 데스크 서비스에 연결할 수 없습니다. 터미널에서 자동 실행(--open)으로 열거나 data/service-data/service-token.json의 url(?t=...) 주소로 접속하세요.';

  let token = resolveAndStoreToken();
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsHost = window.location.port ? `127.0.0.1:${window.location.port}` : '127.0.0.1';
  const buildWsUrl = (activeToken) => `${wsProtocol}//${wsHost}/?t=${encodeURIComponent(activeToken)}`;

  let ws = null;
  let port1 = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let closingForUnload = false;
  let pageReady = false;
  let portToken = null;
  let stateToken = null;
  let lastEngineState = null;
  const pendingAppCalls = new Set();

  const symbolChannel = typeof BroadcastChannel === 'function'
    ? new BroadcastChannel('market-desk-symbol')
    : null;

  if (symbolChannel) {
    symbolChannel.onmessage = (event) => {
      const payload = event?.data;
      if (!origin || !payload || typeof payload !== 'object') return;
      const market = String(payload.market ?? payload.exchange ?? '').trim();
      const symbol = String(payload.symbol ?? '').trim();
      if (!isValidMarketSymbol(market, symbol)) return;
      window.postMessage({ type: 'desk-app-event', event: 'select-symbol', payload: { exchange: market, market, symbol } }, origin);
    };
  }

  function postEngineState(status, message) {
    const payload = { type: 'engine-state', status };
    if (message !== undefined) payload.message = message;
    lastEngineState = payload;
    if (!pageReady || !origin) return;
    const msg = stateToken ? { ...payload, token: stateToken } : payload;
    window.postMessage(msg, origin);
  }

  function normalizeAppError(error) {
    if (typeof error === 'string') {
      return error.trim() || '앱 요청 처리 중 오류가 발생했습니다.';
    }
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message.trim()) {
      return error.message.trim();
    }
    return '앱 요청 처리 중 오류가 발생했습니다.';
  }

  function postAppResult(id, ok, data, error) {
    if (!origin) return;
    const msg = { type: 'desk-app-res', id, ok: Boolean(ok) };
    if (ok) msg.data = data;
    else msg.error = normalizeAppError(error);
    window.postMessage(msg, origin);
  }

  function rejectPendingAppCalls(errorMessage) {
    for (const id of [...pendingAppCalls]) {
      pendingAppCalls.delete(id);
      postAppResult(id, false, undefined, errorMessage);
    }
  }

  function closePort1() {
    if (!port1) return;
    port1.onmessage = null;
    try {
      port1.close();
    } catch {
      // Ignore port close errors.
    }
    port1 = null;
  }

  function deliverEnginePort() {
    if (!origin || !ws || ws.readyState !== WebSocket.OPEN) return;
    closePort1();
    const channel = new MessageChannel();
    port1 = channel.port1;
    port1.onmessage = (event) => {
      const msg = event?.data;
      if (!msg || typeof msg !== 'object') return;
      if (!ENGINE_OUTBOUND_KINDS.has(msg.kind)) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          // Ignore send errors on closing socket.
        }
      }
    };
    port1.start?.();
    if (portToken) {
      const deliveryToken = portToken;
      portToken = null;
      window.postMessage({ type: 'engine-port', token: deliveryToken }, origin, [channel.port2]);
    } else {
      window.postMessage('engine-port', origin, [channel.port2]);
    }
    postEngineState('ready');
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  let sawOfflineSinceOpen = false;

  function scheduleReconnect() {
    if (closingForUnload || reconnectTimer !== null) return;
    const baseDelay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    const jitter = reconnectAttempt > 0 ? Math.floor(Math.random() * Math.min(400, Math.round(baseDelay * 0.2))) : 0;
    const delay = baseDelay + jitter;
    reconnectAttempt += 1;
    postEngineState('restarting', '엔진에 다시 연결하는 중입니다.');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closingForUnload) connectWs(false);
    }, delay);
  }

  function connectWs(forceRestart) {
    if (closingForUnload) return;
    clearReconnectTimer();

    if (!token) {
      token = resolveAndStoreToken();
    }
    if (!token) {
      closePort1();
      rejectPendingAppCalls(MISSING_TOKEN_MESSAGE);
      postEngineState('error', MISSING_TOKEN_MESSAGE);
      return;
    }

    if (ws) {
      if (!forceRestart && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      const prev = ws;
      ws = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
      try {
        prev.close();
      } catch {
        // Ignore close errors.
      }
      closePort1();
      rejectPendingAppCalls(
        forceRestart
          ? '데스크 서비스 연결을 다시 시작하는 중입니다.'
          : '데스크 서비스 연결이 종료되었습니다.',
      );
    } else if (forceRestart) {
      closePort1();
      rejectPendingAppCalls('데스크 서비스 연결을 다시 시작하는 중입니다.');
    }

    let socket;
    try {
      socket = new WebSocket(buildWsUrl(token));
    } catch {
      postEngineState('error', '데스크 서비스 연결을 시작할 수 없습니다.');
      scheduleReconnect();
      return;
    }

    ws = socket;
    let sawError = false;

    socket.onopen = () => {
      if (ws !== socket) return;
      reconnectAttempt = 0;
      sawOfflineSinceOpen = false;
      deliverEnginePort();
    };

    socket.onmessage = (event) => {
      if (ws !== socket || typeof event?.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.kind === 'res' || msg.kind === 'event') {
        if (port1) {
          port1.postMessage(msg);
        }
        return;
      }

      if (msg.kind === 'app-res') {
        pendingAppCalls.delete(msg.id);
        postAppResult(msg.id, msg.ok, msg.data, msg.error);
        return;
      }

      if (msg.kind === 'app-event' && typeof msg.event === 'string' && ALLOWED_APP_EVENTS.has(msg.event) && origin) {
        window.postMessage({ type: 'desk-app-event', event: msg.event, payload: msg.payload }, origin);
      }
    };

    socket.onerror = () => {
      if (ws !== socket) return;
      sawError = true;
      postEngineState('error', '데스크 서비스 연결에 오류가 발생했습니다.');
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      ws = null;
      closePort1();
      rejectPendingAppCalls('데스크 서비스 연결이 종료되었습니다.');
      if (!closingForUnload) {
        if (!sawError) {
          postEngineState('error', '데스크 서비스 연결이 종료되었습니다.');
        }
        scheduleReconnect();
      }
    };
  }

  function handleAppCall(msg) {
    const { id, action, params = {} } = msg;

    if (action === 'window.detach') {
      const panel = String(params?.panel ?? '').trim();
      const market = String(params?.market ?? '').trim();
      const symbol = String(params?.symbol ?? '').trim();
      if (!ALLOWED_DETACH_PANELS.has(panel)) {
        postAppResult(id, false, undefined, '지원하지 않는 분리 패널입니다.');
        return;
      }
      if (!isValidMarketSymbol(market, symbol)) {
        postAppResult(id, false, undefined, '유효하지 않은 종목 코드입니다.');
        return;
      }
      const query = new URLSearchParams({ panel, market, symbol }).toString();
      const popup = window.open(`/detached.html?${query}`, `marketdesk_${panel}`, 'width=760,height=560');
      if (!popup) {
        postAppResult(id, false, undefined, '팝업 창이 차단되었습니다. 브라우저 설정을 확인하세요.');
        return;
      }
      postAppResult(id, true, { opened: true });
      return;
    }

    if (action === 'window.fullscreen') {
      try {
        const op = document.fullscreenElement
          ? document.exitFullscreen?.()
          : document.documentElement?.requestFullscreen?.();
        Promise.resolve(op).then(
          () => postAppResult(id, true, { fullscreen: Boolean(document.fullscreenElement) }),
          (err) => postAppResult(id, false, undefined, err?.message || '전체 화면 전환에 실패했습니다.'),
        );
      } catch (err) {
        postAppResult(id, false, undefined, err?.message || '전체 화면 전환에 실패했습니다.');
      }
      return;
    }

    if (action === 'symbol.broadcast') {
      const market = String(params?.market ?? params?.exchange ?? '').trim();
      const symbol = String(params?.symbol ?? '').trim();
      if (!isValidMarketSymbol(market, symbol)) {
        postAppResult(id, false, undefined, '유효하지 않은 종목 코드입니다.');
        return;
      }
      const payload = {
        exchange: market,
        market,
        symbol,
      };
      try {
        symbolChannel?.postMessage(payload);
        postAppResult(id, true, { sent: true });
      } catch (err) {
        postAppResult(id, false, undefined, err?.message || '종목 동기화 전송에 실패했습니다.');
      }
      return;
    }

    if (action === 'app.openDataDir') {
      postAppResult(id, false, undefined, '웹 모드에서는 폴더 열기를 지원하지 않습니다.');
      return;
    }

    if (WS_APP_ACTIONS.has(action)) {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        postAppResult(id, false, undefined, '데스크 서비스에 연결되어 있지 않습니다.');
        return;
      }
      pendingAppCalls.add(id);
      try {
        ws.send(JSON.stringify({ kind: 'app-call', id, action, params }));
      } catch {
        pendingAppCalls.delete(id);
        postAppResult(id, false, undefined, '데스크 서비스 요청 전송에 실패했습니다.');
      }
      return;
    }

    postAppResult(id, false, undefined, `지원하지 않는 앱 요청입니다 (${action}).`);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!origin || event.origin !== origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'request-engine-port') {
      const incomingPortToken = typeof msg.token === 'string' && msg.token && msg.token.length <= 128
        ? msg.token
        : null;
      const incomingStateToken = typeof msg.stateToken === 'string' && msg.stateToken && msg.stateToken.length <= 128
        ? msg.stateToken
        : null;
      if (!pageReady) {
        pageReady = true;
        if (incomingStateToken && !stateToken) stateToken = incomingStateToken;
        if (incomingPortToken) portToken = incomingPortToken;
        if (ws && ws.readyState === WebSocket.OPEN) {
          deliverEnginePort();
        } else {
          if (lastEngineState) {
            const stateMsg = stateToken ? { ...lastEngineState, token: stateToken } : lastEngineState;
            window.postMessage(stateMsg, origin);
          }
          if (!reconnectTimer && token) connectWs(false);
        }
      } else if (stateToken && incomingStateToken === stateToken && incomingPortToken) {
        portToken = incomingPortToken;
        if (ws && ws.readyState === WebSocket.OPEN) {
          deliverEnginePort();
        }
      }
      return;
    }

    if (msg.type === 'restart-engine') {
      if (!token) token = resolveAndStoreToken();
      if (!token) {
        postEngineState('error', MISSING_TOKEN_MESSAGE);
        return;
      }
      postEngineState('restarting', '엔진을 다시 시작하는 중입니다.');
      connectWs(true);
      return;
    }

    if (msg.type === 'desk-app-call' && typeof msg.id === 'string' && msg.id && msg.id.length <= 128 && typeof msg.action === 'string') {
      const safeParams = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
      handleAppCall({ id: msg.id, action: msg.action, params: safeParams });
    }
  });

  function reconnectImmediatelyIfDisconnected() {
    if (closingForUnload) return;
    if (!token) token = resolveAndStoreToken();
    if (!token) return;
    if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
      reconnectAttempt = 0;
      clearReconnectTimer();
      connectWs(false);
    }
  }

  function handleWindowOffline() {
    sawOfflineSinceOpen = true;
  }

  function handleWindowOnline() {
    if (!closingForUnload && sawOfflineSinceOpen && ws && ws.readyState === WebSocket.OPEN) {
      sawOfflineSinceOpen = false;
      reconnectAttempt = 0;
      clearReconnectTimer();
      connectWs(true);
      return;
    }
    reconnectImmediatelyIfDisconnected();
  }

  function handleVisibilityChange() {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      reconnectImmediatelyIfDisconnected();
    }
  }

  window.addEventListener('offline', handleWindowOffline);
  window.addEventListener('online', handleWindowOnline);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function cleanupOnUnload() {
    closingForUnload = true;
    window.removeEventListener('offline', handleWindowOffline);
    window.removeEventListener('online', handleWindowOnline);
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    clearReconnectTimer();
    closePort1();
    rejectPendingAppCalls('페이지가 종료되었습니다.');
    if (ws) {
      const current = ws;
      ws = null;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close();
      } catch {
        // Ignore close errors.
      }
    }
    try {
      symbolChannel?.close();
    } catch {
      // Ignore BroadcastChannel close errors.
    }
  }

  window.addEventListener('pagehide', cleanupOnUnload);
  window.addEventListener('beforeunload', cleanupOnUnload);

  connectWs(false);
})();
