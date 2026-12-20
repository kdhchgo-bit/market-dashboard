import { deskClient } from './desk-client.js';
import { markets } from './markets.js';
import { mountWatchlist } from './watchlist.js';
import { mountScreener } from './screener.js';
import { mountDepth } from './depth.js';
import { mountOrderHistory } from './order-history.js';
import { mountAlerts } from './desk-alerts.js';
import { createLogView } from './status-ui.js';

const ALLOWED_PANELS = new Set(['watchlist', 'screener', 'alerts', 'depth', 'order-history', 'logs']);

const PANEL_TITLES = Object.freeze({
  watchlist: '관심종목',
  screener: '종목 스크리너',
  alerts: '백그라운드 알림',
  depth: '오더북 히트맵',
  'order-history': '체결·호가 이력',
  logs: '로그',
});

const ENGINE_BADGES = Object.freeze({
  ready: { text: '● 엔진 정상', dotClass: 'dot-ok' },
  restarting: { text: '◐ 엔진 재시작 중', dotClass: 'dot-warn' },
  connecting: { text: '◐ 엔진 연결 중', dotClass: 'dot-warn' },
  crashed: { text: '○ 엔진 오류', dotClass: 'dot-off' },
  error: { text: '○ 엔진 오류', dotClass: 'dot-off' },
});

function normalizeSymbol(market, rawSymbol) {
  const spec = markets[market];
  if (!spec || typeof rawSymbol !== 'string') return spec?.first ?? 'BTCUSDT';
  const trimmed = rawSymbol.trim();
  if (spec.format.test(trimmed)) return trimmed;
  const upper = trimmed.toUpperCase();
  if (spec.format.test(upper)) return upper;
  return spec.first;
}

function parseDetachedQuery(search = typeof location !== 'undefined' ? location.search : '') {
  const query = new URLSearchParams(search);
  const rawPanel = query.get('panel') || 'watchlist';
  const panel = ALLOWED_PANELS.has(rawPanel) ? rawPanel : 'watchlist';
  const rawMarket = query.get('market') || 'crypto';
  const market = Object.hasOwn(markets, rawMarket) ? rawMarket : 'crypto';
  const symbol = normalizeSymbol(market, query.get('symbol') || markets[market].first);
  return { panel, market, symbol };
}

function createAppBridge(win = typeof window !== 'undefined' ? window : undefined) {
  const hasWindow = Boolean(win && typeof win.addEventListener === 'function' && typeof win.postMessage === 'function');
  const origin = hasWindow && typeof win.location?.origin === 'string' && win.location.origin && win.location.origin !== 'null'
    ? win.location.origin
    : null;

  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();

  function onMessage(event) {
    if (event.source !== win) return;
    if (!origin || event.origin !== origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'desk-app-res') {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error || '앱 요청 처리 중 오류가 발생했습니다.'));
      return;
    }

    if (msg.type === 'desk-app-event' && typeof msg.event === 'string') {
      const set = listeners.get(msg.event);
      if (!set) return;
      for (const cb of [...set]) {
        try { cb(msg.payload); } catch {}
      }
    }
  }

  if (hasWindow) {
    win.addEventListener('message', onMessage);
  }

  function call(action, params = {}, { timeoutMs = 8000 } = {}) {
    if (!hasWindow || !origin) return Promise.reject(new Error('브리지 창을 사용할 수 없습니다.'));
    const id = `detached-${++nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        reject(new Error(`앱 요청 시간 초과 (${action})`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        win.postMessage({ type: 'desk-app-call', id, action, params }, origin);
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  function on(eventName, handler) {
    if (typeof handler !== 'function') return () => {};
    let set = listeners.get(eventName);
    if (!set) {
      set = new Set();
      listeners.set(eventName, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) listeners.delete(eventName);
    };
  }

  function destroy() {
    if (hasWindow) win.removeEventListener('message', onMessage);
    for (const [id, entry] of [...pending]) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error('창이 닫혔습니다.'));
    }
    listeners.clear();
  }

  return { call, on, destroy };
}

function createReadOnlyAlertWidget(state, onNotice) {
  const noop = () => {};
  const emptyList = () => [];
  const priceScale = { options: { mode: 'normal' }, setOptions: noop };
  return {
    exchange: () => state.market,
    symbol: () => state.symbol,
    interval: () => '5m',
    openAlerts: () => {
      onNotice?.('차트 알림 만들기는 메인 차트 창에서 사용하세요.');
    },
    alerts: {
      setPaused: noop,
      list: emptyList,
      add: noop,
      update: noop,
      remove: noop,
    },
    draw: {
      get: () => null,
    },
    series: {
      getData: emptyList,
      priceScale: () => priceScale,
    },
    chart: {
      on: () => noop,
      indicators: emptyList,
      seriesTransform: () => null,
      primaryPaneIndex: () => 0,
      timeToCoordinate: () => 0,
    },
  };
}

function extractLogEntries(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.items)) return result.items;
  if (Array.isArray(result?.entries)) return result.entries;
  if (Array.isArray(result?.logs)) return result.logs;
  return [];
}

const initial = parseDetachedQuery();
const state = {
  panel: initial.panel,
  market: initial.market,
  symbol: initial.symbol,
  access: { kr: false, us: false, usDepth: false },
  accessError: '',
  engineStatus: 'connecting',
  panelReady: false,
};

const titleEl = document.getElementById('detached-title');
const symbolEl = document.getElementById('detached-symbol');
const statusEl = document.getElementById('detached-status');
const rootEl = document.getElementById('detached-root');

const panelTitle = PANEL_TITLES[state.panel] || 'Market Desk';
document.title = `${panelTitle} · Market Desk`;
if (titleEl) titleEl.textContent = panelTitle;

function renderHeaderSymbol() {
  if (!symbolEl) return;
  const marketName = markets[state.market]?.name ?? state.market;
  symbolEl.textContent = `${marketName} · ${state.symbol}`;
}

function renderStatusBadge(customText, dotClassOverride) {
  if (!statusEl) return;
  const spec = Object.hasOwn(ENGINE_BADGES, state.engineStatus)
    ? ENGINE_BADGES[state.engineStatus]
    : ENGINE_BADGES.error;
  const dotClass = dotClassOverride || spec.dotClass;
  statusEl.classList.remove('dot-ok', 'dot-warn', 'dot-off');
  statusEl.classList.add(dotClass);
  statusEl.textContent = customText || spec.text;
  statusEl.dataset.state = state.engineStatus;
  if (state.accessError) statusEl.title = state.accessError;
  else statusEl.removeAttribute('title');
}

function updateHealth() {
  globalThis.__deskHealth = {
    ready: Boolean(state.panelReady),
    detached: true,
    panel: state.panel,
    market: state.market,
    symbol: state.symbol,
    engineStatus: state.engineStatus,
    accessError: state.accessError,
  };
}

renderHeaderSymbol();
renderStatusBadge();
updateHealth();

const appBridge = createAppBridge();
let activePanel = null;
let wasEngineDown = false;

async function loadAccess() {
  try {
    const data = await deskClient.getAccess();
    state.access.kr = Boolean(data?.kr);
    state.access.us = Boolean(data?.us);
    state.access.usDepth = Boolean(data?.usDepth);
    state.accessError = '';
    return true;
  } catch (error) {
    state.accessError = error?.message || '연결 오류';
    return false;
  }
}

function broadcastSymbol(exchange, symbol) {
  if (!Object.hasOwn(markets, exchange)) return;
  const nextSymbol = normalizeSymbol(exchange, symbol);
  state.market = exchange;
  state.symbol = nextSymbol;
  renderHeaderSymbol();
  updateHealth();
  void appBridge.call('symbol.broadcast', { market: exchange, symbol: nextSymbol }).catch(() => {});
}

function mountPanel() {
  if (!rootEl) return null;
  rootEl.replaceChildren();

  if (state.panel === 'watchlist') {
    const host = document.createElement('section');
    host.className = 'detached-panel detached-watchlist';
    host.style.flex = '1';
    host.style.minWidth = '0';
    host.style.minHeight = '0';
    host.style.overflow = 'auto';
    host.style.padding = '12px 16px';
    rootEl.append(host);
    const handle = mountWatchlist(host, {
      selectSymbol: (exchange, symbol) => broadcastSymbol(exchange, symbol),
      onStatus: msg => {
        if (msg) renderStatusBadge(msg, 'dot-warn');
      },
    });
    const highlight = () => handle.setActive(state.market, state.symbol);
    highlight();
    return {
      setActive(active) {
        highlight();
        handle.setVisible(active);
      },
      refresh() {
        highlight();
        handle.setVisible(true);
      },
      destroy: () => handle.destroy(),
    };
  }

  if (state.panel === 'screener') {
    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'screener-toggle';
    toggleBtn.type = 'button';
    toggleBtn.hidden = true;
    toggleBtn.setAttribute('aria-expanded', 'false');
    toggleBtn.setAttribute('aria-controls', 'screener');

    const panelEl = document.createElement('aside');
    panelEl.id = 'screener';
    panelEl.hidden = true;
    panelEl.setAttribute('aria-label', '종목 스크리너');
    panelEl.style.position = 'static';
    panelEl.style.inset = 'auto';
    panelEl.style.width = '100%';
    panelEl.style.flex = '1';
    panelEl.style.borderLeft = '0';
    panelEl.style.boxShadow = 'none';

    rootEl.append(toggleBtn, panelEl);

    const screenerHandle = mountScreener({
      getMarket: () => markets[state.market]?.group ?? 'crypto',
      getAccess: () => ({ ...state.access }),
      selectSymbol: (exchange, symbol) => {
        broadcastSymbol(exchange, symbol);
        queueMicrotask(() => {
          panelEl.hidden = false;
          toggleBtn.setAttribute('aria-expanded', 'true');
        });
      },
      async createAlerts(draft) {
        const res = await deskClient.mutateAlerts({ ...draft, action: 'bulk' });
        return res.bulkResult ?? res;
      },
    });

    const closeBtn = panelEl.querySelector('[data-close]');
    if (closeBtn) closeBtn.hidden = true;
    toggleBtn.click();

    return {
      setActive(active) {
        if (Boolean(active) === panelEl.hidden) toggleBtn.click();
      },
      refreshAccess() {
        screenerHandle?.refreshAccess?.();
      },
      destroy() {
        if (!panelEl.hidden) toggleBtn.click();
        screenerHandle?.destroy?.();
        rootEl.replaceChildren();
      },
    };
  }

  if (state.panel === 'depth') {
    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'depth-toggle';
    toggleBtn.type = 'button';
    toggleBtn.hidden = true;
    toggleBtn.setAttribute('aria-expanded', 'true');
    toggleBtn.setAttribute('aria-controls', 'depth');

    const panelEl = document.createElement('section');
    panelEl.id = 'depth';
    panelEl.setAttribute('aria-label', '오더북 유동성 히트맵');
    panelEl.style.display = 'flex';
    panelEl.style.flexDirection = 'column';
    panelEl.style.flex = '1';
    panelEl.style.width = '100%';
    panelEl.style.height = '100%';
    panelEl.style.minWidth = '0';
    panelEl.style.minHeight = '0';
    panelEl.style.borderTop = '0';
    panelEl.style.overflow = 'hidden';

    const headEl = document.createElement('div');
    headEl.className = 'depth-head';
    const heading = document.createElement('strong');
    heading.textContent = '오더북 히트맵';
    const depthStatus = document.createElement('span');
    depthStatus.id = 'depth-status';
    depthStatus.setAttribute('aria-live', 'polite');
    const bookViewer = document.createElement('a');
    bookViewer.id = 'book-viewer';
    bookViewer.href = 'https://www.cboe.com/markets/us/equities/market-statistics/book-viewer/';
    bookViewer.target = '_blank';
    bookViewer.rel = 'noopener noreferrer';
    bookViewer.referrerPolicy = 'no-referrer';
    bookViewer.hidden = true;
    bookViewer.textContent = 'Cboe 공개 호가창';
    headEl.append(heading, depthStatus, bookViewer);

    const canvas = document.createElement('canvas');
    canvas.id = 'depth-canvas';
    canvas.setAttribute('aria-label', '시간과 가격별 호가 잔량');

    panelEl.append(headEl, canvas);
    rootEl.append(toggleBtn, panelEl);

    const depth = mountDepth(
      () => ({
        market: state.market,
        symbol: state.symbol,
        broker: Boolean(state.access[state.market]),
        usDepth: Boolean(state.access.usDepth),
      }),
      {
        container: panelEl,
        statusEl: depthStatus,
        canvasEl: canvas,
        linkEl: bookViewer,
        toggleButton: toggleBtn,
        useEngineHeatmap: true,
        probeEngineHeatmap: true,
      },
    );

    return {
      setActive(active) {
        panelEl.hidden = !active;
        toggleBtn.setAttribute('aria-expanded', String(Boolean(active)));
        depth.setActive?.(active);
      },
      refresh() {
        depth.reset();
      },
      destroy() {
        panelEl.hidden = true;
        depth.destroy?.();
        rootEl.replaceChildren();
      },
    };
  }

  if (state.panel === 'order-history') {
    const host = document.createElement('section');
    host.id = 'order-history';
    host.setAttribute('aria-label', '체결·호가 이력');
    host.style.flex = '1';
    host.style.width = '100%';
    host.style.maxHeight = 'none';
    host.style.height = '100%';
    host.style.border = '0';
    host.style.borderRadius = '0';
    host.style.boxShadow = 'none';
    rootEl.append(host);

    const handle = mountOrderHistory(
      () => ({
        exchange: () => state.market,
        symbol: () => state.symbol,
      }),
      host,
    );
    handle?.setActive?.(true);
    return handle;
  }

  if (state.panel === 'alerts') {
    const toggleBtn = document.createElement('button');
    toggleBtn.id = 'alerts-toggle';
    toggleBtn.type = 'button';
    toggleBtn.hidden = true;
    toggleBtn.setAttribute('aria-expanded', 'true');
    toggleBtn.setAttribute('aria-controls', 'desk-alerts');

    const panelEl = document.createElement('aside');
    panelEl.id = 'desk-alerts';
    panelEl.setAttribute('aria-label', '백그라운드 알림');
    panelEl.style.position = 'static';
    panelEl.style.width = '100%';
    panelEl.style.flex = '1';
    panelEl.style.borderLeft = '0';
    panelEl.style.boxShadow = 'none';

    const headEl = document.createElement('div');
    headEl.className = 'editor-head';
    const heading = document.createElement('h1');
    heading.textContent = '백그라운드 알림';
    const closeBtn = document.createElement('button');
    closeBtn.id = 'alerts-close';
    closeBtn.type = 'button';
    closeBtn.hidden = true;
    closeBtn.textContent = '닫기';
    headEl.append(heading, closeBtn);

    const settingsEl = document.createElement('div');
    settingsEl.className = 'alert-settings';
    const enabledLabel = document.createElement('label');
    const enabledInput = document.createElement('input');
    enabledInput.type = 'checkbox';
    enabledInput.id = 'alerts-enabled';
    enabledLabel.append(enabledInput, ' 전체 감시');
    const desktopLabel = document.createElement('label');
    const desktopInput = document.createElement('input');
    desktopInput.type = 'checkbox';
    desktopInput.id = 'alerts-desktop';
    desktopLabel.append(desktopInput, ' Windows 알림');
    settingsEl.append(enabledLabel, desktopLabel);

    const descEl = document.createElement('p');
    descEl.textContent = '앱이 실행되는 동안 15초마다 시세를 조회합니다. 차트 알림 추가는 메인 차트 창에서 설정하세요.';

    const createBtn = document.createElement('button');
    createBtn.id = 'alerts-create';
    createBtn.type = 'button';
    createBtn.className = 'primary';
    createBtn.hidden = true;
    createBtn.textContent = '차트 알림 설정';

    const statusOut = document.createElement('output');
    statusOut.id = 'alerts-status';
    statusOut.setAttribute('role', 'status');

    const rulesHeading = document.createElement('h2');
    rulesHeading.textContent = '등록한 조건';
    const rulesList = document.createElement('ul');
    rulesList.id = 'alerts-list';

    const historyHeading = document.createElement('h2');
    historyHeading.textContent = '발생 기록';
    const historyList = document.createElement('ol');
    historyList.id = 'alerts-history';

    panelEl.append(headEl, settingsEl, descEl, createBtn, statusOut, rulesHeading, rulesList, historyHeading, historyList);
    rootEl.append(toggleBtn, panelEl);

    const virtualWidget = createReadOnlyAlertWidget(state, message => {
      statusOut.textContent = message;
    });
    const alertsHandle = mountAlerts(virtualWidget);

    return {
      setActive(active) {
        panelEl.hidden = !active;
        toggleBtn.setAttribute('aria-expanded', String(Boolean(active)));
        alertsHandle?.setActive?.(active);
      },
      refresh() {
        void alertsHandle?.refresh?.();
      },
      destroy() {
        alertsHandle?.destroy?.();
        rootEl.replaceChildren();
      },
    };
  }

  if (state.panel === 'logs') {
    const host = document.createElement('section');
    host.className = 'detached-panel detached-logs';
    host.style.flex = '1';
    host.style.minWidth = '0';
    host.style.minHeight = '0';
    host.style.display = 'flex';
    host.style.flexDirection = 'column';
    host.style.padding = '12px 16px';
    host.style.overflow = 'auto';
    rootEl.append(host);

    const logView = createLogView(host);
    const offLog = appBridge.on('desk-log', payload => {
      if (Array.isArray(payload)) logView.pushMany(payload);
      else if (payload?.entry) logView.push(payload.entry);
      else if (payload && typeof payload === 'object') logView.push(payload);
    });

    void appBridge
      .call('logs.recent', { limit: 500 })
      .then(result => {
        const entries = extractLogEntries(result);
        if (entries.length) logView.pushMany(entries);
      })
      .catch(error => {
        logView.push({
          level: 'warn',
          scope: 'logs',
          message: `최근 로그를 불러오지 못했습니다 (${error?.message || '응답 없음'}).`,
          at: Date.now(),
        });
      });

    return {
      setActive() {},
      destroy() {
        offLog();
        logView.destroy();
        rootEl.replaceChildren();
      },
    };
  }

  return null;
}

const offEngineState = deskClient.onEngineState(next => {
  state.engineStatus = next?.status ?? state.engineStatus;
  if (state.engineStatus === 'crashed' || state.engineStatus === 'error') {
    wasEngineDown = true;
    renderStatusBadge(next?.message ? `○ ${next.message}` : undefined, 'dot-off');
  } else if (state.engineStatus === 'restarting') {
    wasEngineDown = true;
    renderStatusBadge();
  } else if (state.engineStatus === 'ready') {
    renderStatusBadge();
    if (wasEngineDown) {
      wasEngineDown = false;
      void loadAccess().then(ok => {
        if (ok) {
          renderStatusBadge();
          activePanel?.refresh?.();
        }
        updateHealth();
      });
    }
  } else {
    renderStatusBadge();
  }
  updateHealth();
});

const offSelectSymbol = appBridge.on('select-symbol', payload => {
  const nextMarket = payload?.market ?? payload?.exchange;
  const nextSymbol = payload?.symbol;
  if (!Object.hasOwn(markets, nextMarket) || typeof nextSymbol !== 'string') return;
  const normalized = normalizeSymbol(nextMarket, nextSymbol);
  if (nextMarket === state.market && normalized === state.symbol) return;
  state.market = nextMarket;
  state.symbol = normalized;
  renderHeaderSymbol();
  updateHealth();
  activePanel?.refresh?.();
});

const offAccessChanged = appBridge.on('access-changed', payload => {
  if (payload && typeof payload === 'object' && ('kr' in payload || 'us' in payload || 'usDepth' in payload)) {
    state.access.kr = Boolean(payload.kr);
    state.access.us = Boolean(payload.us);
    state.access.usDepth = Boolean(payload.usDepth);
    state.accessError = '';
    activePanel?.refresh?.();
    activePanel?.refreshAccess?.();
    updateHealth();
    return;
  }
  void loadAccess().then(ok => {
    if (ok) {
      renderStatusBadge();
      activePanel?.refresh?.();
      activePanel?.refreshAccess?.();
    }
    updateHealth();
  });
});

rootEl?.setAttribute?.('aria-busy', 'true');
await loadAccess();
renderStatusBadge();
activePanel = mountPanel();
activePanel?.setActive?.(true);
state.panelReady = true;
rootEl?.setAttribute?.('aria-busy', 'false');
updateHealth();

window.addEventListener('pagehide', () => {
  offSelectSymbol();
  offAccessChanged();
  offEngineState();
  activePanel?.setActive?.(false);
  activePanel?.destroy?.();
  activePanel = null;
  appBridge.destroy();
});
