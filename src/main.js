import { customTimeframeCode } from 'openalgo-charts/widget';
import { initTvChrome } from './tv-ui-chrome.js';
import './desk-indicators.js';
import { createChartWorkspace } from './chart-workspace.js';
import { formatWorkspaceStorageError } from './workspace-storage-error.js';
import { safeStorageSet } from './storage-quota.js';
import { createPanelManager } from './panel-manager.js';
import { createLogView, createShortcutsModal, createStatusBar, createToaster } from './status-ui.js';
import { formatUserError } from './error-format.js';
import { mountSettingsPanel } from './settings-panel.js';
import { mountWatchlist } from './watchlist.js';
import { mountAlerts } from './desk-alerts.js';
import { createDeltaAlertManager, openDeltaAlertDialog } from './footprint-delta-alert.js';
import { deskClient } from './desk-client.js';
import { markets, timeframe } from './markets.js';
import { mountDepth } from './depth.js';
import { mountScreener } from './screener.js';
import { mountOrderHistory } from './order-history.js';
import { mountBarReplay } from './bar-replay.js';
import { mountStrategyTester, strategyExample } from './strategy-test.js';
import { mountJournal } from './journal.js';
import { installDeskDebug } from './desk-debug.js';
import { bindTpoSettingsButton, createTpoSettingsController, toTpoOptionsPatch } from './tpo-settings.js';
import { DEFAULT_BUBBLE_OPACITY, openHeatmapSettingsDialog } from './heatmap-settings.js';
import { createShortcutManager } from './shortcuts.js';
import { createShortcutActions } from './shortcuts-actions.js';
import { createQuickIntervalPrompt } from './shortcuts-quick-interval.js';
import { extractSymbolSearchChar } from './shortcuts-symbol-trigger.js';
import { createPineRenderer } from './pine-renderer.js';
import { createPineInputsController } from './pine-inputs.js';
import { createPineCatalogController } from './pine-catalog.js';
import { resolveIndicatorExchangeTimezone } from './indicator-timezone.js';

const byId = id => document.getElementById(id);

const APP_CALL_TIMEOUT_MS = 8000;
const LAYOUT_PRESET_MAP = Object.freeze({ '1': '1x1', '2': '1x2', '4': '2x2' });
const LAYOUT_REVERSE_MAP = Object.freeze({ '1x1': '1', '1x2': '2', '2x2': '4' });
const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password',
  'number', 'date', 'datetime-local', 'month', 'time', 'week',
]);
const ALLOWED_DETACH_PANELS = new Set(['watchlist', 'screener', 'alerts', 'depth', 'order-history', 'logs']);

function createAppMessenger(win = typeof window !== 'undefined' ? window : undefined) {
  const hasWindow = Boolean(win && typeof win.addEventListener === 'function' && typeof win.postMessage === 'function');
  const origin = hasWindow && typeof win.location?.origin === 'string' && win.location.origin && win.location.origin !== 'null'
    ? win.location.origin
    : null;

  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();

  function handleMessage(event) {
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
        try {
          cb(msg.payload);
        } catch {
          // Ignore individual listener errors.
        }
      }
    }
  }

  if (hasWindow) {
    win.addEventListener('message', handleMessage);
  }

  function callApp(action, params = {}, { timeoutMs = APP_CALL_TIMEOUT_MS } = {}) {
    if (!hasWindow || !origin) return Promise.reject(new Error('앱 브리지를 사용할 수 없습니다.'));
    const id = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `main-${++nextId}`;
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

  function onAppEvent(eventName, handler) {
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

  return { callApp, onAppEvent };
}

function extractLogEntries(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.items)) return result.items;
  if (Array.isArray(result?.entries)) return result.entries;
  if (Array.isArray(result?.logs)) return result.logs;
  return [];
}

function isTextInput(target) {
  if (!target || typeof target.tagName !== 'string') return false;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function' && target.closest('[contenteditable]:not([contenteditable="false"])')) {
    return true;
  }
  const role = typeof target.getAttribute === 'function' ? target.getAttribute('role') : null;
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  const tag = target.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = (target.getAttribute?.('type') || 'text').toLowerCase();
  return TEXT_INPUT_TYPES.has(type);
}

function formatKstDateTime(epochSeconds) {
  return new Date(epochSeconds * 1000).toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour12: false,
  });
}

function formatLocalTimeHm(timestampMs) {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatKstTimeHm(epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  return date.toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatKstYmd(ms) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function formatKstBarStamp(epochSeconds, nowMs = Date.now()) {
  const barMs = epochSeconds * 1000;
  const hm = formatKstTimeHm(epochSeconds);
  const barYmd = formatKstYmd(barMs);
  const nowYmd = formatKstYmd(nowMs);
  if (barYmd === nowYmd) return hm;
  return `${barYmd.slice(5).replace('-', '.')} ${hm}`;
}

function formatCompactSource(source, exchange) {
  const raw = String(source || markets[exchange]?.name || exchange || '').trim();
  if (!raw) return '';
  if (/binance.*usd|usd.*m/i.test(raw)) return 'Binance 선물';
  if (/binance.*spot|현물/i.test(raw)) return 'Binance 현물';
  if (/upbit/i.test(raw)) return '업비트';
  return raw.length > 14 ? `${raw.slice(0, 13)}…` : raw;
}

function isDelayedQuoteSource(source, exchange, quality) {
  if (markets[exchange]?.group === 'crypto') return false;
  const raw = String(source ?? '').trim();
  if (raw === '키움' || /^Alpaca\b/i.test(raw)) return false;
  if (/yahoo/i.test(raw) || raw === 'Npay 증권') return true;
  return quality?.mode === 'delayed';
}

function setQuoteStatusText(shortText, fullTooltip = '') {
  if (!quoteStatus) return;
  quoteStatus.textContent = shortText || '';
  quoteStatus.title = fullTooltip || shortText || '';
}

const BACKFILL_PHASE_LABELS = Object.freeze({
  cache: '저장 캐시 불러오기',
  vision: '일별 아카이브',
  rest: '체결 수집',
  rate_limit: '속도 제한 대기',
  retry: '재시도 대기',
  done: '완료',
});

function formatBackfillDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalSec = Math.ceil(n / 1000);
  if (totalSec < 60) return `${totalSec}초`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}분 ${sec}초` : `${min}분`;
}

function formatCompactFeedStatus(message) {
  const raw = String(message ?? '').trim();
  if (!raw) return '';
  if (/속도\s*제한|호출\s*제한|요청\s*한도|rate[\s_-]*limit|too\s*many\s*requests|\b429\b/i.test(raw)) {
    const minSecMatch = raw.match(/(\d+)\s*분\s*(\d+)\s*초/);
    if (minSecMatch) return `속도 제한(${minSecMatch[1]}분 ${minSecMatch[2]}초 대기)`;
    const secMatch = raw.match(/(\d+)\s*(?:초|s\b)/i);
    return secMatch ? `속도 제한(${secMatch[1]}초 대기)` : '속도 제한 대기';
  }
  if (/실시간\s*체결/i.test(raw)) return '실시간 체결';
  if (/공개\s*시세\s*모드/i.test(raw)) return '공개 시세 모드';
  if (/재연결/i.test(raw)) return '재연결 중';
  if (/오류|실패|끊어|초과/i.test(raw)) return '연결 오류';
  const stripped = raw.replace(/^[^·]+·\s*/, '');
  return stripped.length > 18 ? `${stripped.slice(0, 17)}…` : stripped;
}

function setFeedStatusText(fullMessage) {
  if (!feedStatus) return;
  const raw = String(fullMessage ?? '').trim();
  if (!raw) {
    feedStatus.textContent = '';
    feedStatus.title = '';
    return;
  }
  const safeFull = formatUserError(raw, raw);
  feedStatus.textContent = formatCompactFeedStatus(safeFull);
  feedStatus.title = safeFull;
}

function defaultAccessFeedGuidance(exchange) {
  if (exchange === 'kr' && !access.kr) {
    return '키움 API 키 미등록 · 공개 지연 시세로 표시 중 (실시간·10호가는 설정 > API 키 필요)';
  }
  if (exchange === 'us' && !access.us) {
    return '미국 주식 API 키 미등록 · 공개 지연 시세로 표시 중 (실시간은 설정 > API 키 필요)';
  }
  if (exchange === 'us' && !access.usDepth) {
    return 'Databento API 키 미등록 · 실시간 10호가는 설정 > API 키 필요';
  }
  return '';
}

function syncFeedSettingsAction(exchange = workspace?.activeWidget?.()?.exchange?.() ?? 'crypto') {
  if (!feedSettingsAction) return;
  const needsKey = Boolean(accessError)
    || (exchange === 'kr' && !access.kr)
    || (exchange === 'us' && (!access.us || !access.usDepth));
  feedSettingsAction.hidden = !needsKey;
  if (!needsKey) {
    feedSettingsAction.title = '';
    return;
  }
  feedSettingsAction.title = exchange === 'kr'
    ? '설정 > API 키에서 키움 App Key/Secret Key를 등록하면 실시간 시세·10호가를 이용할 수 있습니다.'
    : (!access.us
      ? '설정 > API 키에서 Alpaca·Databento API 키를 등록하면 미국 주식 실시간 시세·10호가를 이용할 수 있습니다.'
      : '설정 > API 키에서 Databento API 키를 등록하면 미국 주식 실시간 10호가를 이용할 수 있습니다.');
}

function updateFootprintStatusBadge(payload) {
  if (!footprintStatusBadge) return;
  if (!payload?.activeFootprint) {
    footprintStatusBadge.textContent = '';
    footprintStatusBadge.title = '';
    footprintStatusBadge.hidden = true;
    return;
  }
  if (payload?.footprintSampleOnly) {
    const bf = payload?.footprintBackfill;
    const fp = workspace?.getDebugState?.()?.footprint;
    const barCount = Number.isFinite(payload?.footprintBarsCount)
      ? payload.footprintBarsCount
      : (Number.isFinite(bf?.barsWithData)
        ? bf.barsWithData
        : (Number.isFinite(fp?.barsWithData) ? fp.barsWithData : null));
    const noTrades = barCount === 0
      || payload?.quality?.mode === 'unavailable'
      || (Number.isFinite(bf?.fetchedTicks) && bf.fetchedTicks === 0 && (barCount == null || barCount === 0));
    if (noTrades) {
      footprintStatusBadge.textContent = '체결 없음';
      footprintStatusBadge.title = payload?.quality?.note || '수신된 체결 내역이 없습니다.';
      footprintStatusBadge.hidden = false;
      return;
    }
    footprintStatusBadge.textContent = '표본 · 일부 봉';
    footprintStatusBadge.title = '공개 체결 표본 데이터로 일부 봉만 집계됩니다.';
    footprintStatusBadge.hidden = false;
    return;
  }
  const bf = payload?.footprintBackfill;
  const bfState = bf?.state;
  const fp = workspace?.getDebugState?.()?.footprint;
  const barsWithData = Number.isFinite(bf?.barsWithData)
    ? bf.barsWithData
    : (Number.isFinite(fp?.barsWithData) ? fp.barsWithData : 0);
  const expectedBars = Number.isFinite(bf?.expectedBars) && bf.expectedBars > 0
    ? bf.expectedBars
    : (Number.isFinite(fp?.expectedBars) && fp.expectedBars > 0 ? fp.expectedBars : 260);
  const rawReason = typeof bf?.reason === 'string' ? bf.reason.trim() : '';
  const reason = rawReason ? formatUserError(rawReason, rawReason) : '';
  const missingBars = Number.isFinite(bf?.missingBars) ? bf.missingBars : 0;
  const phase = typeof bf?.phase === 'string' ? bf.phase.trim() : '';
  const phaseLabel = BACKFILL_PHASE_LABELS[phase] || '';
  const retryAfterMs = Number.isFinite(bf?.retryAfterMs) && bf.retryAfterMs > 0 ? bf.retryAfterMs : 0;
  const etaMs = Number.isFinite(bf?.etaMs) && bf.etaMs > 0
    ? bf.etaMs
    : (Number.isFinite(bf?.remainingMs) && bf.remainingMs > 0 ? bf.remainingMs : 0);
  const reasonSecMatch = reason.match(/(\d+)\s*(?:초|s\b)/i);
  const parsedReasonWaitMs = reasonSecMatch ? Number(reasonSecMatch[1]) * 1000 : 0;
  const isWaiting = Boolean(
    bf?.rateLimited
    || bfState === 'waiting'
    || bfState === 'rate-limited'
    || phase === 'rate_limit'
    || /대기|속도|제한|한도|429|rate/i.test(rawReason),
  );

  if (bfState === 'loading' || bfState === 'running' || isWaiting) {
    const waitStr = formatBackfillDuration(retryAfterMs || parsedReasonWaitMs || etaMs);
    const etaStr = formatBackfillDuration(etaMs);
    const head = `과거 체결 불러오는 중 ${barsWithData}/${expectedBars}`;
    const etaPart = etaStr ? ` · 약 ${etaStr} 남음` : '';
    footprintStatusBadge.textContent = isWaiting
      ? (waitStr ? `${head}${etaPart} · 대기 ${waitStr}` : `${head}${etaPart} · 대기`)
      : `${head}${etaPart}`;
    const visBars = Number.isFinite(bf?.visibleBars) && bf.visibleBars > 0 ? bf.visibleBars : 0;
    const visDone = visBars ? Math.min(visBars, Number.isFinite(bf?.visibleBarsWithData) ? bf.visibleBarsWithData : 0) : 0;
    const titleParts = [`과거 체결 불러오는 중 ${barsWithData}/${expectedBars}봉 (화면의 봉부터 채움)`];
    if (visBars) titleParts.push(`화면 ${visDone}/${visBars}봉`);
    if (phaseLabel) titleParts.push(phaseLabel);
    if (isWaiting && waitStr) titleParts.push(`Binance 요청 한도 대기 ${waitStr} 후 자동 재개`);
    if (etaStr) titleParts.push(`전체 남은 ${etaStr}`);
    if (reason) titleParts.push(reason);
    else if (!isWaiting && !etaStr) titleParts.push('수집 중');
    footprintStatusBadge.title = titleParts.join(' · ');
    footprintStatusBadge.hidden = false;
    return;
  }

  if (payload?.activeFootprint && (reason || missingBars > 0)) {
    const shortReason = reason.length > 16 ? `${reason.slice(0, 15)}…` : reason;
    footprintStatusBadge.textContent = missingBars > 0
      ? `풋프린트 ${barsWithData}/${expectedBars} · 빈 봉`
      : (shortReason ? `풋프린트 ${barsWithData}/${expectedBars} · ${shortReason}` : `풋프린트 ${barsWithData}/${expectedBars}`);
    footprintStatusBadge.title = reason
      ? `풋프린트 ${barsWithData}/${expectedBars}봉 · ${reason}`
      : `풋프린트 ${barsWithData}/${expectedBars}봉 (빈 봉 ${missingBars}개)`;
    footprintStatusBadge.hidden = false;
    return;
  }

  footprintStatusBadge.textContent = '';
  footprintStatusBadge.title = '';
  footprintStatusBadge.hidden = true;
}

function restoreDialogFocus(previouslyFocused) {
  const prev = previouslyFocused;
  let target = prev && typeof prev.focus === 'function' && prev.isConnected !== false ? prev : null;
  if (target && (target.hidden || target.closest?.('[hidden]'))) {
    const moreBtn = document?.getElementById?.('desk-bar-more');
    target = moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : null;
  }
  if (target) target.focus();
}

function bindDialogModal({ backdrop, dialog, getFocusable, onCancel, previouslyFocused }) {
  const getFocusableControls = () => getFocusable().filter(el => el && !el.disabled);

  const docKeyHandler = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === 'Tab') {
      const controls = getFocusableControls();
      if (!controls.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      const inside = dialog.contains?.(active) ?? controls.includes(active);
      if (event.shiftKey) {
        if (active === first || active === dialog || !inside) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || active === dialog || !inside) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', docKeyHandler, true);

  return () => {
    document.removeEventListener('keydown', docKeyHandler, true);
    backdrop?.remove?.();
    restoreDialogFocus(previouslyFocused);
  };
}

function createRenameDialog({ onToast } = {}) {
  let cleanupModal = null;
  let resolver = null;

  function finish(value) {
    const cleanup = cleanupModal;
    cleanupModal = null;
    cleanup?.();
    const done = resolver;
    resolver = null;
    done?.(value);
  }

  function promptRename(initialName = '') {
    if (cleanupModal) finish(null);
    const previouslyFocused = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'shortcuts-backdrop';

    const dialog = document.createElement('form');
    dialog.className = 'shortcuts-modal desk-prompt-modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '작업공간 이름 변경');
    dialog.setAttribute('aria-labelledby', 'desk-rename-title');
    dialog.tabIndex = -1;

    const head = document.createElement('div');
    head.className = 'shortcuts-head';
    const title = document.createElement('h2');
    title.id = 'desk-rename-title';
    title.textContent = '작업공간 이름 변경';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'shortcuts-close';
    closeBtn.textContent = '닫기';
    closeBtn.setAttribute('aria-label', '작업공간 이름 변경 닫기');
    head.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'desk-dialog-body';
    const label = document.createElement('label');
    label.className = 'desk-dialog-label';
    label.textContent = '새 이름';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'desk-dialog-input';
    input.value = initialName;
    input.placeholder = '예: 스캘핑 레이아웃';
    input.maxLength = 120;
    input.required = true;
    label.append(input);

    const errorEl = document.createElement('p');
    errorEl.className = 'desk-dialog-error';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;

    const hintEl = document.createElement('p');
    hintEl.className = 'desk-dialog-hint';
    hintEl.textContent = '저장된 작업공간을 구분하기 쉬운 이름으로 변경합니다. (최대 120자)';
    body.append(label, errorEl, hintEl);

    const foot = document.createElement('div');
    foot.className = 'shortcuts-foot';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = '취소';
    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'primary';
    submitBtn.textContent = '변경';
    foot.append(cancelBtn, submitBtn);

    dialog.append(head, body, foot);
    backdrop.append(dialog);
    document.body.appendChild(backdrop);

    closeBtn.addEventListener('click', () => finish(null));
    cancelBtn.addEventListener('click', () => finish(null));
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) finish(null);
    });
    input.addEventListener('input', () => {
      if (!errorEl.hidden) {
        errorEl.hidden = true;
        errorEl.textContent = '';
      }
    });
    dialog.addEventListener('submit', event => {
      event.preventDefault();
      const trimmed = input.value.trim();
      if (!trimmed) {
        errorEl.textContent = '새 작업공간 이름을 입력하세요.';
        errorEl.hidden = false;
        onToast?.('새 작업공간 이름을 입력하세요.', 'error');
        input.focus();
        return;
      }
      finish(trimmed);
    });

    cleanupModal = bindDialogModal({
      backdrop,
      dialog,
      getFocusable: () => [closeBtn, input, cancelBtn, submitBtn],
      onCancel: () => finish(null),
      previouslyFocused,
    });

    input.focus();
    input.select();

    return new Promise(resolve => {
      resolver = resolve;
    });
  }

  return {
    promptRename,
    isOpen: () => Boolean(cleanupModal),
  };
}

function createConfirmDialog() {
  let cleanupModal = null;
  let resolver = null;

  function finish(confirmed) {
    const cleanup = cleanupModal;
    cleanupModal = null;
    cleanup?.();
    const done = resolver;
    resolver = null;
    done?.(Boolean(confirmed));
  }

  function confirm({
    title = '확인',
    message = '',
    detail = '',
    confirmLabel = '확인',
    cancelLabel = '취소',
    danger = false,
  } = {}) {
    if (cleanupModal) finish(false);
    const previouslyFocused = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'shortcuts-backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'shortcuts-modal desk-prompt-modal';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'desk-confirm-title');
    dialog.setAttribute('aria-describedby', 'desk-confirm-message');
    dialog.tabIndex = -1;

    const head = document.createElement('div');
    head.className = 'shortcuts-head';
    const heading = document.createElement('h2');
    heading.id = 'desk-confirm-title';
    heading.textContent = title;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'shortcuts-close';
    closeBtn.textContent = '닫기';
    closeBtn.setAttribute('aria-label', `${title} 닫기`);
    head.append(heading, closeBtn);

    const body = document.createElement('div');
    body.className = 'desk-dialog-body';
    const msgEl = document.createElement('p');
    msgEl.id = 'desk-confirm-message';
    msgEl.className = 'desk-confirm-message';
    msgEl.textContent = message;
    body.append(msgEl);
    if (detail) {
      const detailEl = document.createElement('p');
      detailEl.className = 'desk-dialog-hint';
      detailEl.textContent = detail;
      body.append(detailEl);
    }

    const foot = document.createElement('div');
    foot.className = 'shortcuts-foot';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = cancelLabel;
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = danger ? 'desk-btn-danger' : 'primary';
    confirmBtn.textContent = confirmLabel;
    foot.append(cancelBtn, confirmBtn);

    dialog.append(head, body, foot);
    backdrop.append(dialog);
    document.body.appendChild(backdrop);

    closeBtn.addEventListener('click', () => finish(false));
    cancelBtn.addEventListener('click', () => finish(false));
    confirmBtn.addEventListener('click', () => finish(true));
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) finish(false);
    });

    cleanupModal = bindDialogModal({
      backdrop,
      dialog,
      getFocusable: () => [closeBtn, cancelBtn, confirmBtn],
      onCancel: () => finish(false),
      previouslyFocused,
    });

    cancelBtn.focus();

    return new Promise(resolve => {
      resolver = resolve;
    });
  }

  return {
    confirm,
    isOpen: () => Boolean(cleanupModal),
  };
}

const { callApp, onAppEvent } = createAppMessenger();

const marketsNav = byId('markets');
const venue = byId('venue');
const leaders = byId('leaders');
const chartLayout = byId('chart-layout');
const chartTimeLink = byId('chart-time-link');
const footprintButton = byId('footprint');
const rowsControl = byId('rows-control');
const footprintStyleSelect = byId('footprint-style');
// 값(value)은 그대로 두고 표시 라벨만 설정창 문구와 맞춘다.
const footprintProfileOption = footprintStyleSelect?.querySelector?.('option[value="profile"]');
if (footprintProfileOption) footprintProfileOption.textContent = '매도 × 매수';
const rows = byId('rows');
const footprintSettingsButton = byId('footprint-settings');
const footprintOptionsButton = byId('footprint-options');
const tpoButton = byId('tpo');
const tpoOptionsButton = byId('tpo-options');
const tpoSessionModeSelect = byId('tpo-session-mode');
const heatmapOverlayButton = byId('heatmap-overlay');
const heatmapSettingsButton = byId('heatmap-settings');
const footprintStatusBadge = byId('footprint-status-badge');
const heatmapCollectedBadge = byId('heatmap-collected-badge');
const quoteStatus = byId('quote-status');
const feedStatus = byId('feed-status');
const feedSettingsAction = byId('feed-settings-action');

const workspaceSelect = byId('workspace-select');
const workspaceSaveBtn = byId('workspace-save');
const workspaceRenameBtn = byId('workspace-rename');
const workspaceDeleteBtn = byId('workspace-delete');
const workspaceExportBtn = byId('workspace-export');
const workspaceImportBtn = byId('workspace-import');
const workspaceFile = byId('workspace-file');

const language = byId('language');
const code = byId('code');
const scriptStatus = byId('script-status');
const help = byId('editor-help');
const studyVisible = byId('study-visible');

const engineBanner = byId('engine-error-banner');
const engineMessage = byId('engine-error-message');
const networkRetry = byId('network-retry');
const engineRestart = byId('engine-restart');

const capFormat = new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 1 });
const examples = {
  strategy: strategyExample,
  js: '// 20봉 단순 이동평균\nreturn bars.map((bar, i) => {\n  if (i < 19) return null;\n  const window = bars.slice(i - 19, i + 1);\n  return window.reduce((sum, b) => sum + b.close, 0) / 20;\n});',
  pine: '//@version=6\nindicator("EMA 20", overlay=true)\nplot(ta.ema(close, 20), title="EMA 20")',
};
const studyColors = ['#ffca79', '#64c2ff', '#cd94ff', '#80dfb3', '#fb95ab', '#dee3ec'];

const access = { kr: false, us: false, usDepth: false };
let accessError = '';
let accessNotice = '';
let engineStatus = 'connecting';
let wasEngineDown = false;
let rankings = null;
let rankingsLoading = false;
let rankingsFailed = false;
let shownGroup = null;
const lastQuotedSymbolByExchange = new Map();

function rememberQuotedSymbol(exchange, symbol) {
  if (!Object.hasOwn(markets, exchange) || typeof symbol !== 'string') return;
  const trimmed = symbol.trim();
  if (!trimmed || !markets[exchange].format.test(trimmed)) return;
  lastQuotedSymbolByExchange.set(exchange, trimmed);
}

function getTargetSymbolForExchange(exchange) {
  const remembered = lastQuotedSymbolByExchange.get(exchange);
  if (remembered && markets[exchange]?.format?.test(remembered)) return remembered;
  return markets[exchange]?.first;
}
let lastDepthQuality = null;
let lastActiveInstrument = '';
let lastSyncedInstrument = '';
let isRestoring = true;
let workspaceListCache = [];

let study;
let activeCatalogStudy = null;
let studyOutputs = [];
let pineRenderer = null;
let studyTargetWidget = null;
let studyInstrumentKey = '';
let studyWorker;
let studyDeadline;
let studyTimer;
let studyQueued = false;

let workspace;
let panelManager;
let shortcutsModal;
let settingsPanel;

async function loadAccess() {
  try {
    const data = await deskClient.getAccess();
    access.kr = Boolean(data?.kr);
    access.us = Boolean(data?.us);
    access.usDepth = Boolean(data?.usDepth);
    accessError = '';
    accessNotice = '';
    return true;
  } catch (error) {
    accessError = formatUserError(error, '연결 오류');
    accessNotice = `초기 연결 실패 (${accessError}) · 시세 엔진 연결을 확인하세요.`;
    return false;
  }
}

await loadAccess();
if (accessNotice && feedStatus) {
  setFeedStatusText(accessNotice);
}

const logView = createLogView(byId('logs-panel'));
void callApp('logs.recent')
  .then(result => {
    const entries = extractLogEntries(result);
    if (entries.length) logView.pushMany(entries);
  })
  .catch(() => {});

const toaster = createToaster(byId('toast-host'), {
  onLog: entry => logView.push(entry),
});

const statusBar = createStatusBar({
  engineEl: byId('status-engine'),
  venuesEl: byId('status-venues'),
  clockEl: byId('status-clock'),
  storageEl: byId('status-storage'),
});
let lastStorageWarnToastAt = 0;
let browserQuotaWarned = false;

byId('status-storage')?.addEventListener('click', () => {
  settingsPanel?.open?.('storage');
});

async function refreshStorageIndicator() {
  if (typeof deskClient.call !== 'function') return;
  try {
    const status = await deskClient.call('storage.status', {});
    statusBar.setStorageStatus?.(browserQuotaWarned ? { ...status, browserQuotaExceeded: true } : status);
    if ((status?.diskFullEvents > 0 || status?.diskLow) && Date.now() - lastStorageWarnToastAt >= 5 * 60_000) {
      lastStorageWarnToastAt = Date.now();
      toaster.toast(
        status.lowSpaceReason || '디스크 여유 공간이 부족합니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하세요.',
        'error',
      );
    }
  } catch {
    // Ignore storage polling failures while engine is disconnected.
  }
}

function safeWriteLocalStorage(key, value) {
  const res = safeStorageSet(localStorage, key, value);
  if (res?.quotaExceeded && !res.ok) {
    browserQuotaWarned = true;
    statusBar.setStorageStatus?.({ browserQuotaExceeded: true });
    if (Date.now() - lastStorageWarnToastAt >= 60_000) {
      lastStorageWarnToastAt = Date.now();
      toaster.toast('브라우저 저장 공간이 부족합니다. 설정 > 저장 용량 관리에서 상태를 확인하세요.', 'error');
    }
  }
  return res;
}
statusBar.setEngineState(engineStatus);
statusBar.setVenueSummary({
  market: 'crypto',
  access,
  depthQuality: lastDepthQuality,
  quoteSource: markets.crypto.name,
});

function updateHealth() {
  const activeWidget = workspace?.activeWidget?.() ?? null;
  const activeData = workspace?.getActiveData?.() ?? null;
  const bars = activeWidget?.series?.getData?.().length ?? activeData?.bars?.length ?? 0;
  const layout = workspace?.getLayout?.() ?? { preset: null };
  const pmState = panelManager?.getState?.() ?? { rightOpen: true, bottomOpen: false };
  const source = activeData?.source ?? '';

  globalThis.__deskHealth = {
    ready: Boolean(bars > 0 && engineStatus === 'ready'),
    bars,
    cells: workspace?.cells?.()?.length ?? 0,
    source,
    accessError,
    engineStatus,
    layout: layout.preset ?? null,
    rightOpen: Boolean(pmState.rightOpen),
    bottomOpen: Boolean(pmState.bottomOpen),
    drawingsCount: activeWidget?.draw?.toJSON?.()?.drawings?.length ?? 0,
  };
}

function syncStatusBarFromActive() {
  const activeData = workspace?.getActiveData?.();
  statusBar.setVenueSummary({
    market: activeData?.exchange || 'crypto',
    access,
    depthQuality: activeData?.quality ?? lastDepthQuality,
    quoteSource: activeData?.source || markets[activeData?.exchange]?.name || '',
  });
}

function syncLayoutControls(layout) {
  if (!layout) return;
  if (chartLayout && layout.preset) {
    const options = [...chartLayout.options];
    if (options.some(opt => opt.value === layout.preset)) {
      chartLayout.value = layout.preset;
    } else if (Object.hasOwn(LAYOUT_REVERSE_MAP, layout.preset)) {
      const legacyVal = LAYOUT_REVERSE_MAP[layout.preset];
      if (options.some(opt => opt.value === legacyVal)) {
        chartLayout.value = legacyVal;
      }
    }
  }
  if (chartTimeLink) {
    chartTimeLink.hidden = layout.cellCount <= 1;
    const checkbox = chartTimeLink.querySelector('input[type="checkbox"]');
    if (checkbox && layout.links) {
      checkbox.checked = Boolean(layout.links.viewport || layout.links.crosshair);
    }
  }
}

function showRankings(group) {
  if (!leaders || !rankings || !group || group === shownGroup) return;
  shownGroup = group;
  leaders.replaceChildren(new Option('시총 순위', ''));
  const items = rankings[group] ?? [];
  const fetched = new Date(rankings.fetchedAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
  for (const [label, list] of [
    ['시총 상위 100', items.filter(r => r.rank <= 100)],
    ['추가 연결 종목', items.filter(r => r.rank > 100)],
  ]) {
    if (!list.length) continue;
    const section = document.createElement('optgroup');
    section.label = `${label} · ${fetched}`;
    for (const row of list) {
      const value = row.exchange ? `${row.exchange}/${row.instrument}` : '';
      const route = group === 'crypto' && value ? ` · ${markets[row.exchange].name} ${row.instrument}` : '';
      const cap = capFormat.format(row.cap) + (group === 'kr' ? '원' : ' USD');
      const option = new Option(
        `${row.rank}위 ${row.name} (${row.symbol}) · ${cap}${value ? route : ' · 거래쌍 미연결'}`,
        value,
      );
      option.disabled = !value;
      if (!value) {
        option.title = '현재 지원되는 거래소와 연결된 거래쌍이 없어 선택할 수 없습니다.';
      }
      section.append(option);
    }
    leaders.append(section);
  }
  leaders.disabled = false;
  leaders.title = '시가총액 순위 종목으로 빠르게 이동';
}

function loadRankings() {
  if (rankingsLoading) return;
  rankingsLoading = true;
  rankingsFailed = false;
  if (leaders && leaders.disabled) {
    leaders.title = '시가총액 순위 목록을 불러오는 중입니다.';
  }
  deskClient.getRanks()
    .then(data => {
      rankings = data;
      rankingsFailed = false;
      const exchange = workspace?.activeWidget?.()?.exchange?.() ?? 'crypto';
      showRankings(markets[exchange]?.group);
    })
    .catch(() => {
      rankingsFailed = true;
      if (leaders?.options?.[0]) leaders.options[0].text = '시총 순위 조회 실패';
      if (leaders) {
        leaders.title = '시가총액 순위를 불러오지 못했습니다. 상단 시장 버튼(코인·국장·미장)을 누르거나 연결 복구 후 다시 시도하세요.';
      }
    })
    .finally(() => {
      rankingsLoading = false;
    });
}

function stopStudyWorker() {
  studyWorker?.terminate();
  studyWorker = undefined;
  clearTimeout(studyDeadline);
  clearTimeout(studyTimer);
  studyTimer = undefined;
}

function removeStudyOutputs() {
  for (const output of studyOutputs) {
    try {
      output.remove();
    } catch {
      // Ignore cleanup errors if chart was destroyed.
    }
  }
  studyOutputs = [];
  if (pineRenderer) {
    try {
      pineRenderer.destroy();
    } catch {
      // Ignore cleanup errors if chart was destroyed.
    }
    pineRenderer = null;
  }
}

function ensureStudySubHost(id, beforeEl) {
  const editorEl = byId('editor');
  if (!editorEl) return null;
  let host = byId(id);
  if (!host) {
    host = document.createElement('div');
    host.id = id;
    if (beforeEl && beforeEl.parentNode === editorEl && typeof editorEl.insertBefore === 'function') {
      editorEl.insertBefore(host, beforeEl);
    } else {
      editorEl.appendChild(host);
    }
  }
  return host;
}

const pineInputsCtrl = createPineInputsController({
  container: ensureStudySubHost('pine-inputs-host', help),
  onChange: (values) => {
    if (activeCatalogStudy) {
      void runCatalogSelection(values);
      return;
    }
    if (!study || study.language !== 'pine') return;
    study = { ...study, inputs: values };
    runStudy(true);
  },
});

function setScriptStatus(message, { isError = false, title = '' } = {}) {
  if (!scriptStatus) return;
  scriptStatus.textContent = message;
  scriptStatus.title = title;
  scriptStatus.classList?.toggle?.('is-error', Boolean(isError));
  if (isError) {
    scriptStatus.setAttribute?.('role', 'alert');
    scriptStatus.setAttribute?.('data-state', 'error');
  } else {
    scriptStatus.removeAttribute?.('role');
    scriptStatus.removeAttribute?.('data-state');
  }
}

function clearStudy(message, { isError = false, title = '' } = {}) {
  study = undefined;
  activeCatalogStudy = null;
  pineInputsCtrl?.setWarnings?.([]);
  pineInputsCtrl?.clear?.();
  if (studyVisible) {
    studyVisible.disabled = true;
    studyVisible.setAttribute('aria-pressed', 'false');
    studyVisible.title = '적용된 코드 지표가 없어 비활성화되었습니다. 코드를 입력하고 "차트에 적용"을 누르세요.';
  }
  stopStudyWorker();
  removeStudyOutputs();
  setScriptStatus(message, { isError, title });
}

function scheduleStudy() {
  if (!study || studyTimer || studyVisible?.getAttribute('aria-pressed') !== 'true') return;
  studyTimer = setTimeout(() => {
    studyTimer = undefined;
    runStudy();
  }, 650);
}

function runStudy(manual = false) {
  if (!study || studyVisible?.getAttribute('aria-pressed') !== 'true') return;
  if (studyWorker) {
    studyQueued = true;
    return;
  }
  const widget = workspace?.activeWidget?.();
  if (!widget?.series || !widget?.chart) return;
  if (studyTargetWidget && studyTargetWidget !== widget) {
    removeStudyOutputs();
  }
  studyTargetWidget = widget;

  const bars = widget.series.getData();
  if (!bars.length) {
    if (manual) setScriptStatus('캔들이 로드되면 적용합니다.');
    return;
  }
  studyWorker = new Worker(new URL('./study-worker.js', import.meta.url), { type: 'module' });
  const current = studyWorker;
  if (manual) setScriptStatus('계산 중');
  const finish = () => {
    stopStudyWorker();
    if (studyQueued) {
      studyQueued = false;
      scheduleStudy();
    }
  };
  studyDeadline = setTimeout(() => {
    if (studyWorker === current) clearStudy('지표 실행 제한 시간(5초)을 초과했습니다.', { isError: true });
  }, 5000);
  studyWorker.onmessage = ({ data }) => {
    if (studyWorker !== current) return;
    if (data?.type === 'security-request' && data.requestId) {
      clearTimeout(studyDeadline);
      studyDeadline = setTimeout(() => {
        if (studyWorker === current) clearStudy('지표 실행 제한 시간(8초)을 초과했습니다.', { isError: true });
      }, 8000);
      Promise.resolve(deskClient.getBars?.({
        market: data.market,
        symbol: data.symbol,
        interval: data.interval,
        from: data.from,
        to: data.to,
      })).then((res) => {
        if (studyWorker !== current) return;
        current.postMessage({
          type: 'security-response',
          requestId: data.requestId,
          bars: Array.isArray(res?.bars) ? res.bars : [],
        });
      }).catch((err) => {
        if (studyWorker !== current) return;
        current.postMessage({
          type: 'security-response',
          requestId: data.requestId,
          bars: [],
          error: formatUserError(err, '데이터 조회 실패'),
        });
      });
      return;
    }
    if (data.error) {
      const loc = Number.isFinite(data.line)
        ? `[${data.line}번 줄${Number.isFinite(data.column) ? `:${data.column}` : ''}] `
        : '';
      const errorMessage = `${loc}${data.error}`;
      clearStudy(errorMessage, { isError: true, title: errorMessage });
      if (scriptStatus) scriptStatus.title = errorMessage;
      return;
    }
    if (study?.language === 'pine' && Array.isArray(data.richPlots)) {
      while (studyOutputs.length) {
        try {
          studyOutputs.pop()?.remove();
        } catch {
          // Ignore stale plot removal errors.
        }
      }
      pineRenderer ??= createPineRenderer(widget.chart, {
        primarySeries: widget.series,
        colors: studyColors,
      });
      const rendered = pineRenderer.render({
        richPlots: data.richPlots,
        indicatorMeta: data.indicatorMeta,
        bars,
      });
      pineRenderer.setVisible(true);
      if (Array.isArray(data.inputsMeta)) {
        pineInputsCtrl?.setInputsMeta?.(data.inputsMeta, study?.inputs);
      }
      const pineWarnings = Array.isArray(data.warnings) ? data.warnings : [];
      pineInputsCtrl?.setWarnings?.(pineWarnings);
      if (scriptStatus) {
        const names = rendered.names.length
          ? rendered.names
          : (data.plots ?? []).map(plot => plot.name);
        const baseText = names.length
          ? `적용됨 · ${names.join(', ')}`
          : '적용됨 · 현재 봉에 표시할 값이 없습니다.';
        const warnSummary = pineWarnings
          .map(w => (typeof w === 'object' && w?.summary ? w.summary : ''))
          .filter(Boolean)
          .slice(0, 2)
          .join(', ');
        const statusText = pineWarnings.length
          ? `${baseText} · 경고 ${pineWarnings.length}건${warnSummary ? ` (${warnSummary})` : ''}`
          : baseText;
        const statusTitle = pineWarnings.length
          ? pineWarnings.map(w => (typeof w === 'string' ? w : (w?.message || String(w)))).join('\n')
          : '';
        setScriptStatus(statusText, { isError: false, title: statusTitle });
      }
      finish();
      return;
    }
    if (pineRenderer) {
      pineRenderer.destroy();
      pineRenderer = null;
    }
    while (studyOutputs.length > data.plots.length) {
      try {
        studyOutputs.pop()?.remove();
      } catch {
        // Ignore stale plot removal errors.
      }
    }
    data.plots.forEach((plot, index) => {
      studyOutputs[index] ??= widget.chart.addSeries('line', {
        style: { color: studyColors[index % studyColors.length], lineWidth: 2 },
      });
      studyOutputs[index].applyOptions({ visible: true });
      studyOutputs[index].setData(plot.points);
    });
    const legacyWarnings = Array.isArray(data.warnings) ? data.warnings : [];
    pineInputsCtrl?.setWarnings?.(legacyWarnings);
    if (scriptStatus) {
      const baseText = data.plots.length
        ? `적용됨 · ${data.plots.map(plot => plot.name).join(', ')}`
        : '적용됨 · 현재 봉에 표시할 값이 없습니다.';
      const statusText = legacyWarnings.length
        ? `${baseText} · 경고 ${legacyWarnings.length}건`
        : baseText;
      const statusTitle = legacyWarnings.length
        ? legacyWarnings.map(w => (typeof w === 'string' ? w : (w?.message || String(w)))).join('\n')
        : '';
      setScriptStatus(statusText, { isError: false, title: statusTitle });
    }
    finish();
  };
  studyWorker.onerror = () => {
    if (studyWorker === current) clearStudy('지표 실행기를 불러오지 못했습니다.', { isError: true });
  };
  studyWorker.postMessage({
    ...study,
    bars,
    symbol: widget.symbol(),
    interval: widget.interval(),
    market: widget.exchange(),
    allowSecurityFetch: true,
  });
}

async function runCatalogSelection(inputs = {}) {
  if (!activeCatalogStudy) return;
  const widget = workspace?.activeWidget?.();
  if (!widget?.series || !widget?.chart) return;
  const bars = widget.series.getData();
  if (!bars.length) {
    setScriptStatus('캔들을 로드하면 적용됩니다.');
    return;
  }
  if (studyTargetWidget && studyTargetWidget !== widget) {
    removeStudyOutputs();
  }
  studyTargetWidget = widget;
  try {
    const chartCtx = {
      timezone: resolveIndicatorExchangeTimezone(widget.market?.()),
      session: '0000-0000:1234567',
    };
    const { richPlots, indicatorMeta, warning } = await activeCatalogStudy.run(bars, inputs, chartCtx);
    while (studyOutputs.length) {
      try { studyOutputs.pop()?.remove(); } catch {}
    }
    pineRenderer ??= createPineRenderer(widget.chart, {
      primarySeries: widget.series,
      colors: studyColors,
    });
    const rendered = pineRenderer.render({ richPlots, indicatorMeta, bars });
    pineRenderer.setVisible(true);
    if (studyVisible) {
      studyVisible.disabled = false;
      studyVisible.setAttribute('aria-pressed', 'true');
      studyVisible.title = '차트에 코드 지표 표시 켜기/끄기';
    }
    const catalogWarnings = warning
      ? (Array.isArray(warning) ? warning : [warning]).filter(Boolean)
      : [];
    pineInputsCtrl?.setWarnings?.(catalogWarnings);
    if (scriptStatus) {
      const baseText = rendered.names.length
        ? `적용됨 · ${rendered.names.join(', ')}`
        : `적용됨 · ${activeCatalogStudy.entry.title}`;
      const statusText = catalogWarnings.length
        ? `${baseText} · 경고 ${catalogWarnings.length}건`
        : baseText;
      const statusTitle = catalogWarnings.length
        ? catalogWarnings.map(w => (typeof w === 'string' ? w : (w?.message || String(w)))).join('\n')
        : '';
      setScriptStatus(statusText, { isError: false, title: statusTitle });
    }
  } catch (err) {
    const errMsg = formatUserError(err, '지표를 실행하지 못했습니다.');
    clearStudy(errMsg, { isError: true, title: errMsg });
  }
}

createPineCatalogController({
  container: ensureStudySubHost('pine-catalog-host', code),
  onSelect: ({ entry, inputsMeta, run }) => {
    study = undefined;
    stopStudyWorker();
    activeCatalogStudy = { entry, run };
    pineInputsCtrl?.setInputsMeta?.(inputsMeta);
    void runCatalogSelection(pineInputsCtrl?.getValues?.() ?? {});
  },
});

function setEditorLanguage() {
  if (!language || !code || !help) return;
  code.value = localStorage.getItem(`market-desk-study-${language.value}`) ?? examples[language.value];
  help.textContent = {
    js: 'bars 배열을 받아 각 봉의 숫자 또는 null을 반환합니다. Ctrl+Enter로 적용합니다.',
    pine: 'PineTS가 지원하는 숫자 plot을 가격 차트에 표시합니다. Ctrl+Enter로 적용합니다.',
    strategy: '현재 종목의 마감 봉으로 Pine 전략을 실행합니다. Ctrl+Enter로 백테스트합니다.',
  }[language.value] ?? '';
}

function isDockNavigationKey(event) {
  if (event.ctrlKey || event.metaKey) return false;
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Delete', 'Backspace'].includes(event.key)) return false;
  return Boolean(event.target?.closest?.('#right-dock, #bottom-dock, .dock-resizer'));
}

function isBarReplayKey(event) {
  if (!barReplay?.isOpen?.()) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const inReplay = Boolean(event.target?.closest?.('#bar-replay'));
  if (event.key === 'Escape') return inReplay || !isTextInput(event.target);
  if (!inReplay || isTextInput(event.target)) return false;
  return event.key === ' ' || event.key === 'ArrowRight' || event.key === 'ArrowLeft';
}

function selectSymbolOnActive(exchange, symbol) {
  const widget = workspace?.activeWidget?.();
  if (!widget || !Object.hasOwn(markets, exchange) || !symbol) return;
  widget.setSymbol(symbol, exchange);
  void workspace.autoSave(panelManager?.getState?.());
}

const watchlistCtrl = mountWatchlist(byId('watchlist-panel'), {
  selectSymbol: selectSymbolOnActive,
  onStatus: msg => {
    if (msg) toaster.toast(msg, 'error');
  },
  onOpenScreener: () => panelManager?.openRightTab('screener'),
  onOpenSettings: () => settingsPanel?.open?.(),
});

const screenerCtrl = mountScreener({
  container: byId('screener'),
  getMarket: () => markets[workspace?.activeWidget?.()?.exchange?.()]?.group ?? 'crypto',
  selectSymbol: selectSymbolOnActive,
  getAccess: () => ({ ...access }),
  onOpenSettings: () => (settingsPanel?.open ?? settingsPanel?.toggle)?.call(settingsPanel),
  onOpenWatchlist: () => panelManager?.openRightTab('watchlist'),
  async createAlerts(draft) {
    const res = await deskClient.mutateAlerts({ ...draft, action: 'bulk' });
    return res.bulkResult ?? res;
  },
});

const alertsCtrl = mountAlerts(() => workspace?.activeWidget?.() ?? null, {
  container: byId('desk-alerts'),
  onNotify: (msg, kind) => toaster.toast(msg, kind),
  onOpenPanel: () => panelManager?.openRightTab('alerts'),
  onWorkspaceChange: () => { if (!isRestoring) void workspace?.autoSave?.(panelManager?.getState?.()); },
  syncDrawings: true,
});

const depthCtrl = mountDepth(
  () => {
    const widget = workspace?.activeWidget?.();
    const market = widget?.exchange?.() ?? 'crypto';
    return {
      market,
      symbol: widget?.symbol?.() ?? markets.crypto.first,
      broker: Boolean(access[market]),
      usDepth: Boolean(access.usDepth),
    };
  },
  {
    container: byId('depth'),
    statusEl: byId('depth-status'),
    canvasEl: byId('depth-canvas'),
    linkEl: byId('book-viewer'),
    toggleButton: null,
    useEngineHeatmap: true,
  },
);

const orderHistoryCtrl = mountOrderHistory(
  () => workspace?.activeWidget?.() ?? null,
  byId('order-history'),
);

const journalCtrl = mountJournal(byId('journal-panel'), { callApp });

const strategyTester = mountStrategyTester(() => workspace?.activeWidget?.() ?? null, {
  resultsContainer: byId('strategy-results'),
  onResult: () => {
    const emptyEl = byId('strategy-results')?.querySelector?.('.strategy-empty');
    if (emptyEl) emptyEl.hidden = true;
    panelManager?.openBottomTab('strategy-results');
  },
});

const barReplay = mountBarReplay(() => workspace?.activeWidget?.() ?? null, {
  host: byId('bar-replay-host'),
  toggleButton: byId('bar-replay-open'),
});

function applyStudy() {
  if (language?.value === 'strategy') {
    strategyTester.run();
    return;
  }
  const draft = code?.value?.trim() ?? '';
  if (!draft) {
    setScriptStatus('지표 코드를 입력하세요.', { isError: true });
    return;
  }
  activeCatalogStudy = null;
  if (language?.value !== 'pine') pineInputsCtrl?.clear?.();
  study = { code: draft, language: language.value };
  if (studyVisible) {
    studyVisible.disabled = false;
    studyVisible.setAttribute('aria-pressed', 'true');
    studyVisible.title = '차트에 코드 지표 표시 켜기/끄기';
  }
  stopStudyWorker();
  studyQueued = false;
  runStudy(true);
}

function setDetachButtonState(side, tabId) {
  const btn = document.querySelector(`[data-detach="${side}"]`);
  if (!btn) return;
  const allowed = ALLOWED_DETACH_PANELS.has(tabId);
  btn.hidden = !allowed;
  btn.disabled = !allowed;
}

function syncDetachButtons(pmState = panelManager?.getState?.()) {
  if (!pmState) return;
  setDetachButtonState('right', pmState.rightTab);
  setDetachButtonState('bottom', pmState.bottomTab);
}

panelManager = createPanelManager({
  rightDock: byId('right-dock'),
  bottomDock: byId('bottom-dock'),
  rightResizer: byId('right-resizer'),
  bottomResizer: byId('bottom-resizer'),
  rightToggle: byId('right-dock-toggle'),
  bottomToggle: byId('bottom-dock-toggle'),
  onTabActive({ dock, tab, active }) {
    if (active && (dock === 'right' || dock === 'bottom')) {
      setDetachButtonState(dock, tab);
    }
    if (tab === 'screener') screenerCtrl.setActive(active);
    else if (tab === 'alerts') alertsCtrl.setActive(active);
    else if (tab === 'depth') depthCtrl.setActive(active);
    else if (tab === 'order-history') orderHistoryCtrl.setActive(active);
    else if (tab === 'watchlist') {
      if (watchlistCtrl.setVisible) watchlistCtrl.setVisible(active);
      else if (active) watchlistCtrl.refresh?.();
    }
    else if (tab === 'journal' && active) journalCtrl?.refresh?.();
    else if (tab === 'editor' && active) code?.focus?.();
  },
  onStateChange(state) {
    syncDetachButtons(state);
    void workspace?.autoSave?.(state);
    updateHealth();
  },
});
syncDetachButtons();

customTimeframeCode(1, 'months');

let tpoSettings = null;
let tpoSettingsToggle = null;
let heatmapSettingsDialog = null;
let activeHeatmapOptions = null;
let shortcutManager = null;
let quickIntervalPrompt = null;

// Register capture listener before createChartWorkspace so MarketDesk reserved keys
// (especially '?' and Ctrl/Cmd shortcuts) run ahead of openalgo-charts widget keymap.
document.addEventListener('keydown', event => {
  if (event.defaultPrevented) return;

  if (quickIntervalPrompt?.isOpen?.() && quickIntervalPrompt.handleKeyDown(event)) {
    return;
  }

  const mod = event.ctrlKey || event.metaKey;
  const anyModalOpen = isAnyModalOpen();
  const inBarReplay = Boolean(barReplay?.isOpen?.() && event.target?.closest?.('#bar-replay'));

  if (!anyModalOpen && mod && !event.shiftKey && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === 'k') {
      event.preventDefault();
      openActiveSymbolSearch();
      return;
    }
    if (key === '1' || key === '2' || key === '4') {
      event.preventDefault();
      const preset = key === '1' ? '1x1' : key === '2' ? '1x2' : '2x2';
      applyLayoutPreset(preset);
      return;
    }
    if (key === 'b') {
      event.preventDefault();
      toggleDockWithFocus('right');
      return;
    }
    if (key === 'j') {
      event.preventDefault();
      toggleDockWithFocus('bottom');
      return;
    }
    if (key === 's') {
      event.preventDefault();
      void saveCurrentWorkspace();
      return;
    }
  }

  if (!anyModalOpen && event.key === 'F11' && !mod && !event.altKey) {
    event.preventDefault();
    void callApp('window.fullscreen').catch(() => {});
    return;
  }

  if (
    !mod
    && !event.altKey
    && (event.key === '?' || (event.key === '/' && event.shiftKey))
    && !isTextInput(event.target)
    && !settingsPanel.isOpen()
    && !renameDialog.isOpen()
    && !confirmDialog.isOpen()
    && (!anyModalOpen || shortcutsModal.isOpen())
  ) {
    event.preventDefault();
    event.stopImmediatePropagation?.();
    shortcutsModal.toggle();
    return;
  }

  if (
    !anyModalOpen
    && !inBarReplay
    && !mod
    && !event.altKey
    && !event.shiftKey
    && event.key === '/'
    && !isTextInput(event.target)
    && workspace?.activeWidget?.()
  ) {
    event.preventDefault();
    event.stopImmediatePropagation?.();
    queueMicrotask(() => {
      openActiveSymbolSearch();
    });
    return;
  }

  const isSymInputFocused = Boolean(event.target?.classList?.contains?.('oac-sym__input'));
  const symbolPickerEl = document?.querySelector?.('.oac-symbol-picker');
  const symbolPickerFocused = Boolean(
    isSymInputFocused
    || (symbolPickerEl && symbolPickerEl.contains?.(event.target)),
  );
  if (symbolPickerFocused) {
    if (symbolPickerEl && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      queueMicrotask(() => {
        document?.querySelector?.('.oac-symbol-picker__row.is-active')?.scrollIntoView?.({ block: 'nearest' });
      });
    } else if (event.key === 'Escape') {
      queueMicrotask(() => {
        const symInput = workspace?.activeWidget?.()?.root?.querySelector?.('.oac-sym__input');
        if (symInput && document.activeElement === symInput) symInput.blur?.();
      });
    }
    return;
  }

  if (!inBarReplay) {
    if (!anyModalOpen && quickIntervalPrompt?.handleKeyDown?.(event)) {
      return;
    }
  }

  // 패널 안의 방향키·Home·End·Delete는 목록 이동·크기 조절·항목 삭제 몫이다. 차트 단축키가 가로채지 않게 한다.
  if (isDockNavigationKey(event)) return;
  if (!anyModalOpen && isBarReplayKey(event)) return;
  if (!anyModalOpen && inBarReplay) return;

  if (anyModalOpen && event.key === 'Escape') {
    return;
  }

  if (shortcutManager?.handleKeyDown?.(event)) {
    event.stopImmediatePropagation?.();
    return;
  }

  const searchChar = extractSymbolSearchChar(event, {
    isTextInput: isTextInput(event.target),
    isModalOpen: anyModalOpen,
    isQuickIntervalOpen: Boolean(quickIntervalPrompt?.isOpen?.()),
  });
  if (searchChar && workspace?.activeWidget?.()) {
    event.preventDefault();
    openActiveSymbolSearch(searchChar);
  }
}, true);

document.addEventListener('keyup', event => {
  shortcutManager?.handleKeyUp?.(event);
}, true);

const deltaAlerts = createDeltaAlertManager({ storage: localStorage, notify: (msg, kind) => toaster.toast(msg, kind) });
byId('alerts-delta-create')?.addEventListener('click', () => {
  openDeltaAlertDialog({
    manager: deltaAlerts,
    onNotify: (msg, kind) => toaster.toast(msg, kind),
    getScope: () => {
      const w = workspace?.activeWidget?.();
      return w ? { exchange: w.exchange?.(), symbol: w.symbol?.(), interval: w.interval?.() } : null;
    },
  });
});

workspace = createChartWorkspace({
  container: byId('chart-grid'),
  onFootprintBars: payload => deltaAlerts.onBars(payload),
  access,
  onActiveChange(payload) {
    const group = markets[payload.exchange]?.group ?? payload.market;
    showRankings(group);

    for (const button of marketsNav?.querySelectorAll('button[data-market]') ?? []) {
      button.setAttribute('aria-pressed', String(button.dataset.market === group));
    }

    if (venue) {
      venue.hidden = group !== 'crypto';
      if (!venue.hidden && Object.hasOwn(markets, payload.exchange)) {
        venue.value = payload.exchange;
      }
    }

    if (footprintButton) {
      footprintButton.setAttribute('aria-pressed', String(Boolean(payload.activeFootprint)));
      footprintButton.title = group !== 'crypto' && !access[payload.exchange]
        ? '공개 체결 표본의 가격 변화로 방향을 추정합니다. 방향을 알 수 없는 체결은 집계에서 제외합니다.'
        : '';
    }
    if (rowsControl) rowsControl.hidden = !payload.activeFootprint;
    if (footprintOptionsButton) footprintOptionsButton.hidden = !payload.activeFootprint;
    if (!payload.activeFootprint) {
      workspace.closeFootprintSettings?.();
    }
    if (footprintStyleSelect && payload.footprintStyle) footprintStyleSelect.value = payload.footprintStyle;
    if (rows && payload.footprintRows) rows.value = String(payload.footprintRows);

    if (tpoButton) {
      tpoButton.setAttribute('aria-pressed', String(Boolean(payload?.activeTpo)));
    }
    if (tpoSettings) {
      tpoSettingsToggle?.sync(Boolean(payload?.activeTpo));
      tpoSettings.setSettings({
        ...(payload?.tpoOptions || {}),
        ...(payload?.tpoSessionMode ? { sessionMode: payload.tpoSessionMode } : {}),
      }, { emit: false });
    } else if (tpoSessionModeSelect) {
      tpoSessionModeSelect.hidden = !payload?.activeTpo;
      tpoSessionModeSelect.value = payload?.tpoSessionMode || 'utc';
    }
    if (heatmapOverlayButton) {
      heatmapOverlayButton.setAttribute('aria-pressed', String(Boolean(payload?.activeHeatmap)));
    }
    activeHeatmapOptions = payload?.heatmapOptions ? { ...payload.heatmapOptions } : null;
    if (heatmapSettingsButton) {
      heatmapSettingsButton.hidden = !payload?.activeHeatmap;
    }
    if (!payload?.activeHeatmap && heatmapSettingsDialog?.isOpen?.()) {
      heatmapSettingsDialog.close?.();
      heatmapSettingsDialog = null;
    } else if (payload?.activeHeatmap && heatmapSettingsDialog?.isOpen?.()) {
      heatmapSettingsDialog.setSettings?.(
        activeHeatmapOptions || workspace.getActiveHeatmapSettings?.() || undefined,
        { emit: false },
      );
    }
    updateFootprintStatusBadge(payload);
    if (heatmapCollectedBadge) {
      const hmQualityMode = payload?.quality?.mode;
      const isRealtimeHeatmap = group === 'crypto'
        || hmQualityMode === 'realtime'
        || (payload.exchange === 'kr' && Boolean(access?.kr))
        || (payload.exchange === 'us' && Boolean(access?.usDepth));
      const hmCollectLabel = isRealtimeHeatmap
        ? '실시간'
        : (hmQualityMode === 'sample' || payload.exchange === 'us' ? '공개 호가' : '지연 호가');
      if (payload?.activeHeatmap && Number.isFinite(payload?.heatmapCollectedSince)) {
        const hmTime = formatLocalTimeHm(payload.heatmapCollectedSince);
        heatmapCollectedBadge.textContent = `${hmTime}~ 수집`;
        heatmapCollectedBadge.title = `호가 히트맵 ${hmTime}부터 ${hmCollectLabel} 수집 중`;
        heatmapCollectedBadge.hidden = false;
      } else if (payload?.activeHeatmap && payload?.heatmapCollectedSince == null) {
        heatmapCollectedBadge.textContent = '수집 대기';
        heatmapCollectedBadge.title = `호가 히트맵 ${hmCollectLabel} 스냅샷 수집 대기 중`;
        heatmapCollectedBadge.hidden = false;
      } else {
        heatmapCollectedBadge.textContent = '';
        heatmapCollectedBadge.title = '';
        heatmapCollectedBadge.hidden = true;
      }
    }

    if (payload.latestBarTime > -Infinity) {
      rememberQuotedSymbol(payload.exchange, payload.symbol);
    }

    if (quoteStatus) {
      const fullSource = payload.source || markets[payload.exchange]?.name || payload.exchange;
      const shortSource = formatCompactSource(payload.source, payload.exchange);
      if (payload.latestBarTime > -Infinity) {
        const delayedQuote = isDelayedQuoteSource(payload.source, payload.exchange, payload.quality);
        setQuoteStatusText(
          `${shortSource}${delayedQuote ? ' · 지연' : ''} · ${formatKstBarStamp(payload.latestBarTime)}`,
          `${fullSource}${delayedQuote ? ' (지연 시세)' : ''} · 최근 봉 ${formatKstDateTime(payload.latestBarTime)} KST`,
        );
      } else if (payload.dataState === 'error' && payload.dataError) {
        const errMsg = formatUserError(payload.dataError, '시세 연결 오류');
        setQuoteStatusText(errMsg.length > 18 ? '시세 연결 오류' : errMsg, errMsg);
      } else if (payload.dataState === 'empty') {
        setQuoteStatusText('시세 없음', '선택한 기간의 시세가 없습니다.');
      } else {
        setQuoteStatusText(
          `${shortSource} · 조회 중`,
          `${markets[payload.exchange]?.name ?? payload.exchange} · ${payload.symbol} 조회 중`,
        );
      }
    }

    if (feedStatus) {
      setFeedStatusText(payload.feedStatus || accessNotice || '');
      if (!payload.feedStatus && !accessNotice) {
        const guidance = defaultAccessFeedGuidance(payload.exchange);
        if (guidance) setFeedStatusText(guidance);
      }
    }
    syncFeedSettingsAction(payload.exchange);

    syncLayoutControls(workspace.getLayout());
    alertsCtrl.attachWidget?.(payload.widget);
    watchlistCtrl.setActive?.(payload.exchange, payload.symbol);

    lastDepthQuality = payload.quality ?? lastDepthQuality;
    statusBar.setVenueSummary({
      market: payload.exchange,
      access,
      depthQuality: payload.quality,
      quoteSource: payload.source,
    });

    const instrument = `${payload.exchange}:${payload.symbol}`;
    if (instrument !== lastActiveInstrument) {
      const hadPrevious = Boolean(lastActiveInstrument);
      lastActiveInstrument = instrument;
      depthCtrl.reset?.();
      orderHistoryCtrl.refresh?.();
      if (hadPrevious && instrument !== lastSyncedInstrument && Object.hasOwn(markets, payload.exchange) && payload.symbol) {
        lastSyncedInstrument = instrument;
        void callApp('symbol.broadcast', {
          exchange: payload.exchange,
          market: payload.exchange,
          symbol: payload.symbol,
        }).catch(() => {});
      }
    }

    const nextStudyKey = `${payload.exchange}:${payload.symbol}:${payload.interval}`;
    if (studyTargetWidget && studyTargetWidget !== payload.widget) {
      stopStudyWorker();
      removeStudyOutputs();
      studyTargetWidget = payload.widget;
      studyInstrumentKey = nextStudyKey;
      if (study) scheduleStudy();
      else if (activeCatalogStudy && studyVisible?.getAttribute('aria-pressed') === 'true') {
        void runCatalogSelection(pineInputsCtrl?.getValues?.() ?? {});
      }
    } else if (studyInstrumentKey !== nextStudyKey) {
      studyInstrumentKey = nextStudyKey;
      stopStudyWorker();
      pineRenderer?.clear?.();
      for (const output of studyOutputs) {
        try {
          output.setData([]);
        } catch {
          // Ignore stale study series reset errors.
        }
      }
      if (study) scheduleStudy();
      else if (activeCatalogStudy && studyVisible?.getAttribute('aria-pressed') === 'true') {
        void runCatalogSelection(pineInputsCtrl?.getValues?.() ?? {});
      }
    }

    if (!isRestoring) {
      void workspace.autoSave(panelManager.getState());
    }
    updateHealth();
  },
  onDrawingChange() {
    if (!isRestoring) {
      void workspace?.autoSave?.(panelManager?.getState?.());
    }
  },
  onCellData(payload) {
    if (
      (payload.reason === 'bar' || payload.reason === 'data' || payload.reason === 'history') &&
      !payload.event?.error &&
      (payload.latestBarTime > -Infinity || (Array.isArray(payload.event?.bars) && payload.event.bars.length > 0))
    ) {
      rememberQuotedSymbol(payload.exchange, payload.symbol);
    }
    if (payload.active) {
      if (quoteStatus) {
        if (payload.reason === 'data' && payload.event?.error) {
          const errMsg = formatUserError(payload.event.error, '시세 연결 오류');
          setQuoteStatusText(errMsg.length > 18 ? '시세 연결 오류' : errMsg, errMsg);
        } else if (
          payload.reason === 'data'
          && !(Array.isArray(payload.event?.bars) ? payload.event.bars.length : payload.bars?.length)
          && payload.latestBarTime === -Infinity
        ) {
          setQuoteStatusText('시세 없음', '선택한 기간의 시세가 없습니다.');
        } else if (payload.latestBarTime > -Infinity) {
          const fullSource = payload.source || markets[payload.exchange]?.name || payload.exchange;
          const shortSource = formatCompactSource(payload.source, payload.exchange);
          const delayedQuote = isDelayedQuoteSource(payload.source, payload.exchange, payload.quality);
          setQuoteStatusText(
            `${shortSource}${delayedQuote ? ' · 지연' : ''} · ${formatKstBarStamp(payload.latestBarTime)}`,
            `${fullSource}${delayedQuote ? ' (지연 시세)' : ''} · 최근 봉 ${formatKstDateTime(payload.latestBarTime)} KST`,
          );
        }
      }
      if (payload.reason === 'bar' || payload.reason === 'data' || payload.reason === 'history') {
        if (study) {
          scheduleStudy();
        } else if (activeCatalogStudy && studyVisible?.getAttribute('aria-pressed') === 'true') {
          void runCatalogSelection(pineInputsCtrl?.getValues?.() ?? {});
        }
      }
    }
    updateHealth();
  },
  onQualityChange(payload) {
    if (payload.active) {
      lastDepthQuality = payload.quality;
      statusBar.setVenueSummary({
        market: payload.market,
        access,
        depthQuality: payload.quality,
        quoteSource: payload.source,
      });
      const activeData = workspace?.getActiveData?.();
      if (activeData) updateFootprintStatusBadge(activeData);
      updateHealth();
    }
  },
  onToast(message, kind) {
    toaster.toast(message, kind);
  },
  onStatus({ active, message }) {
    if (active && feedStatus) {
      const exchange = workspace?.activeWidget?.()?.exchange?.() ?? 'crypto';
      setFeedStatusText(message || accessNotice || defaultAccessFeedGuidance(exchange));
      syncFeedSettingsAction(exchange);
    }
  },
  onDepth: book => depthCtrl.accept(book),
  getAlertRules: () => alertsCtrl?.getRules?.() ?? [],
  onAlertNotify: (msg, kind) => toaster.toast(msg, kind),
});

tpoSettings = tpoSessionModeSelect
  ? createTpoSettingsController({
      anchorEl: tpoSessionModeSelect,
      sessionModeSelect: tpoSessionModeSelect,
      placement: 'after',
      onChange(next) {
        workspace?.setTpoOptions?.(toTpoOptionsPatch(next));
      },
    })
  : null;
tpoSettingsToggle = bindTpoSettingsButton(tpoOptionsButton, tpoSettings);
tpoSettingsToggle.sync(false);

shortcutsModal = createShortcutsModal(byId('shortcuts-drawer'), {
  getActiveWidget: () => workspace.activeWidget(),
});

settingsPanel = mountSettingsPanel(byId('settings-drawer'), {
  callApp,
  callEngine: (method, params) => deskClient.call(method, params),
  async onAccessChanged() {
    await loadAccess();
    workspace.updateAccess?.(access);
    syncStatusBarFromActive();
    syncFeedSettingsAction();
    screenerCtrl.refreshAccess?.();
    depthCtrl.reset?.();
    await workspace.refreshAll();
    updateHealth();
  },
  onToast: (msg, kind) => toaster.toast(msg, kind),
});

const renameDialog = createRenameDialog({
  onToast: (msg, kind) => toaster.toast(msg, kind),
});
const confirmDialog = createConfirmDialog();

byId('shortcuts-open')?.addEventListener('click', () => {
  shortcutsModal.toggle();
});

byId('settings-open')?.addEventListener('click', () => {
  settingsPanel.toggle();
});

feedSettingsAction?.addEventListener('click', () => {
  (settingsPanel?.open ?? settingsPanel?.toggle)?.call(settingsPanel);
});

byId('strategy-open-editor')?.addEventListener('click', () => {
  if (language && language.value !== 'strategy') {
    language.value = 'strategy';
    setEditorLanguage();
    if (typeof Event === 'function') {
      language.dispatchEvent?.(new Event('change'));
    }
  }
  panelManager?.openRightTab?.('editor');
  code?.focus?.();
});

engineRestart?.addEventListener('click', () => {
  engineRestart.disabled = true;
  engineRestart.title = '시세 엔진을 다시 시작하는 중입니다. 잠시만 기다려 주세요.';
  if (networkRetry) networkRetry.hidden = true;
  if (engineMessage) engineMessage.textContent = '시세 엔진을 다시 시작하는 중입니다…';
  deskClient.restartEngine();
});

let isNetworkOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
let lastRecoveryAt = 0;

function formatEngineBannerError(rawMessage) {
  const base = formatUserError(rawMessage, '시세 엔진 연결에 문제가 발생했습니다.');
  if (/다시\s*시작|재시작|확인/.test(base)) return base;
  const sep = /[.!?…]$/.test(base) ? ' ' : ' · ';
  return `${base}${sep}"엔진 다시 시작"을 눌러 복구하세요.`;
}

function showOfflineBanner() {
  statusBar.setEngineState('offline');
  if (engineMessage) {
    engineMessage.textContent = '네트워크 연결이 끊어졌습니다. 인터넷·Wi-Fi 연결을 확인하세요. 연결이 복구되면 자동으로 다시 동기화합니다.';
  }
  if (networkRetry) {
    networkRetry.hidden = false;
    networkRetry.disabled = false;
    networkRetry.title = '인터넷 연결을 다시 확인하고 시세를 동기화합니다.';
  }
  if (engineRestart) {
    engineRestart.hidden = true;
    engineRestart.disabled = false;
    engineRestart.title = '';
  }
  if (engineBanner) engineBanner.hidden = false;
  document.body?.classList?.add?.('is-engine-error');
}

networkRetry?.addEventListener('click', () => {
  if (networkRetry.disabled) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    showOfflineBanner();
    toaster.toast('아직 오프라인 상태입니다. 인터넷 연결을 확인한 뒤 다시 시도하세요.', 'error');
    return;
  }
  networkRetry.disabled = true;
  networkRetry.title = '네트워크 연결 상태를 확인하는 중입니다.';
  if (engineMessage) engineMessage.textContent = '네트워크 연결을 다시 확인하는 중입니다…';
  void loadAccess().then(ok => {
    if (ok && engineStatus === 'ready') {
      isNetworkOffline = false;
      statusBar.setEngineState(engineStatus);
      if (engineBanner) engineBanner.hidden = true;
      if (networkRetry) {
        networkRetry.hidden = true;
        networkRetry.disabled = false;
        networkRetry.title = '';
      }
      if (engineRestart) {
        engineRestart.hidden = false;
        engineRestart.disabled = false;
        engineRestart.title = '';
      }
      document.body?.classList?.remove?.('is-engine-error');
      recoverSession('online');
    } else if (engineStatus === 'crashed' || engineStatus === 'error') {
      isNetworkOffline = false;
      if (networkRetry) {
        networkRetry.hidden = true;
        networkRetry.disabled = false;
        networkRetry.title = '';
      }
      if (engineRestart) {
        engineRestart.hidden = false;
        engineRestart.disabled = true;
        engineRestart.title = '시세 엔진을 다시 시작하는 중입니다. 잠시만 기다려 주세요.';
      }
      if (engineMessage) engineMessage.textContent = '시세 엔진을 다시 시작하는 중입니다…';
      deskClient.restartEngine();
    } else {
      if (networkRetry) {
        networkRetry.disabled = false;
        networkRetry.title = '인터넷 연결을 다시 확인합니다.';
      }
      if (engineRestart) {
        engineRestart.hidden = false;
        engineRestart.disabled = false;
        engineRestart.title = '시세 엔진 연결이 멈춘 경우 엔진을 다시 시작해 복구합니다.';
      }
      if (engineMessage) {
        engineMessage.textContent = '연결을 확인하지 못했습니다. 인터넷 상태를 확인한 뒤 "연결 다시 시도" 또는 "엔진 다시 시작"을 누르세요.';
      }
    }
    updateHealth();
  });
});

function recoverSession(reason) {
  const now = Date.now();
  if (now >= lastRecoveryAt && now - lastRecoveryAt < 1500) return;
  lastRecoveryAt = now;
  if (reason === 'online') {
    toaster.toast('네트워크 연결이 복구되어 차트·히트맵·풋프린트·알림을 다시 동기화합니다.', 'info');
  } else if (reason === 'resume') {
    toaster.toast('절전 모드에서 복귀하여 차트·히트맵·풋프린트·알림을 다시 동기화합니다.', 'info');
  } else if (reason === 'engine-ready') {
    toaster.toast('시세 엔진 연결이 복구되어 데이터를 다시 동기화합니다.', 'success');
  }
  void loadAccess().then(ok => {
    if (ok) {
      workspace.updateAccess?.(access);
      const activeEx = workspace?.activeWidget?.()?.exchange?.() ?? 'crypto';
      if (feedStatus) setFeedStatusText(accessNotice || defaultAccessFeedGuidance(activeEx));
      syncFeedSettingsAction(activeEx);
      screenerCtrl.refreshAccess?.();
      if (!rankings) loadRankings();
    }
    depthCtrl.reset?.();
    syncStatusBarFromActive();
    void workspace.refreshAll();
    void alertsCtrl.refresh?.();
    updateHealth();
  });
}

deskClient.onEngineState(state => {
  engineStatus = state?.status ?? engineStatus;
  statusBar.setEngineState(isNetworkOffline ? 'offline' : engineStatus);

  if (engineStatus === 'crashed' || engineStatus === 'error') {
    wasEngineDown = true;
    if (engineMessage) engineMessage.textContent = formatEngineBannerError(state?.message);
    if (networkRetry) {
      networkRetry.hidden = true;
      networkRetry.disabled = false;
      networkRetry.title = '';
    }
    if (engineRestart) {
      engineRestart.hidden = false;
      engineRestart.disabled = false;
      engineRestart.title = '시세 엔진을 다시 시작해 연결을 복구합니다.';
    }
    if (engineBanner) engineBanner.hidden = false;
    document.body?.classList?.add?.('is-engine-error');
  } else if (engineStatus === 'restarting') {
    wasEngineDown = true;
    const restartMsg = state?.message || '시세 엔진을 다시 시작하는 중입니다…';
    if (engineMessage) engineMessage.textContent = formatUserError(restartMsg, '시세 엔진을 다시 시작하는 중입니다…');
    if (networkRetry) {
      networkRetry.hidden = true;
      networkRetry.disabled = false;
      networkRetry.title = '';
    }
    if (engineRestart) {
      engineRestart.hidden = false;
      engineRestart.disabled = true;
      engineRestart.title = '시세 엔진을 다시 시작하는 중입니다. 잠시만 기다려 주세요.';
    }
    if (engineBanner) engineBanner.hidden = false;
    document.body?.classList?.add?.('is-engine-error');
  } else if (engineStatus === 'ready') {
    if (isNetworkOffline) {
      showOfflineBanner();
    } else {
      if (engineBanner) engineBanner.hidden = true;
      document.body?.classList?.remove?.('is-engine-error');
      if (networkRetry) {
        networkRetry.hidden = true;
        networkRetry.disabled = false;
        networkRetry.title = '';
      }
      if (engineRestart) {
        engineRestart.hidden = false;
        engineRestart.disabled = false;
        engineRestart.title = '';
      }
      if (wasEngineDown) {
        wasEngineDown = false;
        recoverSession('engine-ready');
      }
    }
  }
  updateHealth();
});

if (isNetworkOffline) {
  showOfflineBanner();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('offline', () => {
    isNetworkOffline = true;
    showOfflineBanner();
    toaster.toast('네트워크 연결이 끊어졌습니다. 연결 복구 시 자동으로 다시 동기화합니다.', 'error');
    updateHealth();
  });

  window.addEventListener('online', () => {
    isNetworkOffline = false;
    statusBar.setEngineState(engineStatus);
    if (engineStatus === 'ready') {
      if (engineBanner) engineBanner.hidden = true;
      document.body?.classList?.remove?.('is-engine-error');
      if (networkRetry) networkRetry.hidden = true;
      if (engineRestart) {
        engineRestart.hidden = false;
        engineRestart.disabled = false;
      }
      recoverSession('online');
    } else if (engineStatus === 'crashed' || engineStatus === 'error') {
      if (networkRetry) networkRetry.hidden = true;
      if (engineRestart) engineRestart.hidden = false;
      deskClient.restartEngine();
    }
    updateHealth();
  });
}

onAppEvent('system-resume', () => {
  if (!isNetworkOffline && engineStatus === 'ready') {
    recoverSession('resume');
  }
});

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  let hiddenSince = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenSince = Date.now();
      return;
    }
    if (hiddenSince > 0 && Math.abs(Date.now() - hiddenSince) >= 60_000 && !isNetworkOffline && engineStatus === 'ready') {
      recoverSession('resume');
    }
    hiddenSince = 0;
  });
}

let lastWakeTick = Date.now();
const wakeMonitorTimer = setInterval(() => {
  const now = Date.now();
  const gap = now - lastWakeTick;
  lastWakeTick = now;
  if (Math.abs(gap) >= 60_000 && !isNetworkOffline && engineStatus === 'ready') {
    recoverSession('resume');
  }
}, 15_000);
wakeMonitorTimer.unref?.();

onAppEvent('select-symbol', payload => {
  const widget = workspace.activeWidget();
  const nextExchange = payload?.exchange ?? payload?.market;
  const nextSymbol = typeof payload?.symbol === 'string' ? payload.symbol.trim() : '';
  if (
    !widget
    || typeof nextExchange !== 'string'
    || !Object.hasOwn(markets, nextExchange)
    || !nextSymbol
    || !markets[nextExchange].format.test(nextSymbol)
  ) {
    return;
  }
  lastSyncedInstrument = `${nextExchange}:${nextSymbol}`;
  if (widget.exchange?.() === nextExchange && widget.symbol?.() === nextSymbol) {
    return;
  }
  widget.setSymbol(nextSymbol, nextExchange);
  void workspace.autoSave(panelManager.getState());
});

onAppEvent('access-changed', () => {
  void loadAccess().then(() => {
    workspace.updateAccess?.(access);
    const activeEx = workspace?.activeWidget?.()?.exchange?.() ?? 'crypto';
    if (feedStatus) setFeedStatusText(accessNotice || defaultAccessFeedGuidance(activeEx));
    syncFeedSettingsAction(activeEx);
    screenerCtrl.refreshAccess?.();
    syncStatusBarFromActive();
    depthCtrl.reset?.();
    void workspace.refreshAll();
    updateHealth();
  });
});

onAppEvent('desk-log', payload => {
  if (Array.isArray(payload)) logView.pushMany(payload);
  else if (payload?.entry) logView.push(payload.entry);
  else if (payload && typeof payload === 'object') logView.push(payload);
});

marketsNav?.addEventListener('click', event => {
  const marketGroup = event.target?.closest?.('button[data-market]')?.dataset.market;
  if (!marketGroup) return;
  if (!rankings && rankingsFailed && !rankingsLoading) {
    loadRankings();
  }
  const widget = workspace.activeWidget();
  if (!widget) return;
  if (marketGroup !== markets[widget.exchange()]?.group) {
    const exchange = marketGroup === 'crypto' ? (venue?.value || 'crypto') : marketGroup;
    if (Object.hasOwn(markets, exchange)) {
      widget.setSymbol(getTargetSymbolForExchange(exchange), exchange);
      void workspace.autoSave(panelManager.getState());
    }
  }
});

venue?.addEventListener('change', () => {
  const widget = workspace.activeWidget();
  if (!widget || !Object.hasOwn(markets, venue.value)) return;
  widget.setSymbol(getTargetSymbolForExchange(venue.value), venue.value);
  void workspace.autoSave(panelManager.getState());
});

leaders?.addEventListener('change', () => {
  if (!leaders.value) return;
  const [exchange, symbol] = leaders.value.split('/');
  leaders.selectedIndex = 0;
  const widget = workspace.activeWidget();
  if (widget && exchange && symbol) {
    widget.setSymbol(symbol, exchange);
    void workspace.autoSave(panelManager.getState());
  }
});

function applyLayoutPreset(preset) {
  try {
    workspace.setPreset(preset);
    syncLayoutControls(workspace.getLayout());
    void workspace.autoSave(panelManager.getState());
    updateHealth();
  } catch (error) {
    toaster.toast(formatUserError(error, '차트 분할을 변경하지 못했습니다.'), 'error');
  }
}

chartLayout?.addEventListener('change', () => {
  const preset = LAYOUT_PRESET_MAP[chartLayout.value] ?? chartLayout.value;
  applyLayoutPreset(preset);
});

const timeLinkCheckbox = chartTimeLink?.querySelector('input[type="checkbox"]');
timeLinkCheckbox?.addEventListener('change', () => {
  workspace.setTimeLink(Boolean(timeLinkCheckbox.checked));
  void workspace.autoSave(panelManager.getState());
});

footprintButton?.addEventListener('click', () => {
  const active = workspace.toggleFootprint();
  footprintButton.setAttribute('aria-pressed', String(active));
  if (rowsControl) rowsControl.hidden = !active;
  if (footprintOptionsButton) footprintOptionsButton.hidden = !active;
  if (!active) workspace.closeFootprintSettings?.();
});

footprintSettingsButton?.addEventListener('click', () => {
  workspace.openFootprintSettings?.();
});

footprintOptionsButton?.addEventListener('click', () => {
  workspace.openFootprintSettings?.(null, { tab: 'style' });
});

rows?.addEventListener('change', () => {
  try {
    workspace.setFootprintOptions({ rows: Number(rows.value) });
  } catch (error) {
    toaster.toast(formatUserError(error, '가격 묶음을 변경하지 못했습니다.'), 'error');
  }
});

footprintStyleSelect?.addEventListener('change', event => {
  try {
    workspace.setFootprintOptions({ style: event.target.value });
  } catch (error) {
    toaster.toast(formatUserError(error, '풋프린트 표시 방식을 변경하지 못했습니다.'), 'error');
  }
});

tpoButton?.addEventListener('click', () => {
  const active = workspace.toggleTpo?.();
  if (typeof active === 'boolean') {
    tpoButton.setAttribute('aria-pressed', String(active));
    if (tpoSettings) {
      tpoSettingsToggle?.sync(active);
    } else if (tpoSessionModeSelect) {
      tpoSessionModeSelect.hidden = !active;
    }
  }
});

tpoSessionModeSelect?.addEventListener('change', event => {
  if (tpoSettings) return;
  try {
    workspace.setTpoSessionMode?.(event.target.value);
  } catch (error) {
    toaster.toast(formatUserError(error, 'TPO 세션 기준을 변경하지 못했습니다.'), 'error');
  }
});

heatmapOverlayButton?.addEventListener('click', () => {
  const active = workspace.toggleHeatmapOverlay?.();
  if (typeof active === 'boolean') {
    heatmapOverlayButton.setAttribute('aria-pressed', String(active));
    if (heatmapSettingsButton) {
      heatmapSettingsButton.hidden = !active;
    }
    if (!active) {
      heatmapSettingsDialog?.close?.();
      heatmapSettingsDialog = null;
    }
  }
});

heatmapSettingsButton?.addEventListener('click', () => {
  if (heatmapSettingsDialog?.isOpen?.()) {
    heatmapSettingsDialog.close?.();
    heatmapSettingsDialog = null;
    heatmapSettingsButton.setAttribute('aria-expanded', 'false');
    return;
  }
  heatmapSettingsDialog?.close?.();
  heatmapSettingsButton.setAttribute('aria-expanded', 'true');
  heatmapSettingsDialog = openHeatmapSettingsDialog({
    settings: activeHeatmapOptions ? { ...activeHeatmapOptions } : undefined,
    onChange(nextSettings) {
      const payload = nextSettings && typeof nextSettings === 'object'
        ? {
            ...nextSettings,
            showCurrentBook: nextSettings.showCurrentBook !== false,
            bubbleOpacity: nextSettings.bubbleOpacity ?? DEFAULT_BUBBLE_OPACITY,
          }
        : {};
      const updated = workspace.setHeatmapOptions?.(payload);
      if (updated) {
        activeHeatmapOptions = { ...updated };
      }
    },
    onClose() {
      heatmapSettingsDialog = null;
      heatmapSettingsButton?.setAttribute('aria-expanded', 'false');
    },
    doc: document,
    host: document.body,
  });
});

for (const detachBtn of document.querySelectorAll('.dock-detach[data-detach]')) {
  detachBtn.addEventListener('click', () => {
    const side = detachBtn.dataset.detach;
    const pmState = panelManager.getState();
    const panel = side === 'bottom' ? pmState.bottomTab : pmState.rightTab;
    if (!ALLOWED_DETACH_PANELS.has(panel)) return;
    const widget = workspace.activeWidget();
    const market = widget?.exchange?.() ?? 'crypto';
    const symbol = widget?.symbol?.() ?? markets.crypto.first;
    void callApp('window.detach', { panel, market, symbol }).catch(error => {
      toaster.toast(formatUserError(error, '별도 창으로 분리하지 못했습니다.'), 'error');
    });
  });
}

const WORKSPACE_PRESET_LABELS = Object.freeze({
  '1x1': '1분할',
  '1x2': '2분할',
  '2x2': '4분할',
});

function formatWorkspaceActionError(error, fallback) {
  return formatUserError(formatWorkspaceStorageError(error, fallback), fallback);
}

function syncWorkspaceControls() {
  const selectedId = workspaceSelect?.value || '';
  const selected = workspaceListCache.find(item => item.id === selectedId) ?? null;
  if (workspaceSelect) {
    if (selected) {
      const presetLabel = WORKSPACE_PRESET_LABELS[selected.preset] || selected.preset;
      workspaceSelect.title = `현재 작업공간: ${selected.name} (${presetLabel})`;
    } else if (workspaceListCache.length === 0) {
      workspaceSelect.title = '저장된 작업공간이 없습니다. "저장"을 눌러 현재 구성을 저장하세요.';
    } else {
      workspaceSelect.title = '기본 작업공간 · 목록에서 저장된 작업공간을 선택해 불러올 수 있습니다.';
    }
  }
  if (workspaceRenameBtn) {
    workspaceRenameBtn.title = selected
      ? `'${selected.name}' 작업공간 이름 변경`
      : '이름을 변경할 저장된 작업공간을 목록에서 먼저 선택하세요.';
  }
  if (workspaceDeleteBtn) {
    workspaceDeleteBtn.title = selected
      ? `'${selected.name}' 작업공간 삭제`
      : '삭제할 저장된 작업공간을 목록에서 먼저 선택하세요.';
  }
  if (workspaceExportBtn) {
    workspaceExportBtn.title = selected
      ? `'${selected.name}' 작업공간을 파일(.json)로 내보내기`
      : '내보낼 저장된 작업공간을 목록에서 먼저 선택하세요.';
  }
  if (workspaceImportBtn) {
    workspaceImportBtn.title = '저장한 작업공간 파일(.json) 불러오기';
  }
}

async function refreshWorkspaceSelect(preferredId = null) {
  if (!workspaceSelect) return [];
  const list = await workspace.listWorkspaces();
  workspaceListCache = list;

  workspaceSelect.replaceChildren(new Option('기본 작업공간', ''));
  for (const item of list) {
    const presetLabel = WORKSPACE_PRESET_LABELS[item.preset] || item.preset;
    workspaceSelect.append(new Option(`${item.name} (${presetLabel})`, item.id));
  }

  const targetId = preferredId && list.some(item => item.id === preferredId)
    ? preferredId
    : (list.find(item => item.active)?.id ?? '');
  workspaceSelect.value = targetId;
  syncWorkspaceControls();
  return list;
}

async function saveCurrentWorkspace() {
  try {
    const selectedId = workspaceSelect?.value || '';
    const existing = workspaceListCache.find(item => item.id === selectedId);
    const list = workspaceListCache.length ? workspaceListCache : await workspace.listWorkspaces();
    let defaultName = existing?.name;
    if (!defaultName) {
      const existingNames = new Set(list.map(item => item.name));
      let num = list.length + 1;
      while (existingNames.has(`작업공간 ${num}`)) num += 1;
      defaultName = `작업공간 ${num}`;
    }
    const saved = await workspace.saveWorkspace(defaultName, panelManager.getState());
    if (existing && existing.id !== saved.id) {
      try {
        await workspace.deleteWorkspace(existing.id);
      } catch {
        // Ignore cleanup failure for replaced workspace ID.
      }
    }
    await refreshWorkspaceSelect(saved.id);
    updateHealth();
    toaster.toast(`'${saved.name}' 작업공간을 저장했습니다.`, 'success');
  } catch (error) {
    toaster.toast(formatWorkspaceActionError(error, '작업공간을 저장하지 못했습니다.'), 'error');
  }
}

workspaceSelect?.addEventListener('change', async () => {
  const id = workspaceSelect.value;
  if (!id) {
    syncWorkspaceControls();
    return;
  }
  try {
    const loaded = await workspace.loadWorkspace(id);
    if (loaded?.applied && loaded.panelState) {
      panelManager.applyState(loaded.panelState, { silent: true });
      syncDetachButtons();
    }
    syncLayoutControls(workspace.getLayout());
    await refreshWorkspaceSelect(loaded?.applied ? id : null);
    updateHealth();
    if (loaded?.applied) {
      toaster.toast(`'${loaded.name}' 작업공간을 불러왔습니다.`, 'info');
    }
  } catch (error) {
    await refreshWorkspaceSelect().catch(() => {});
    toaster.toast(formatWorkspaceActionError(error, '작업공간을 불러오지 못했습니다.'), 'error');
  }
});

workspaceSaveBtn?.addEventListener('click', () => {
  void saveCurrentWorkspace();
});

workspaceRenameBtn?.addEventListener('click', async () => {
  const id = workspaceSelect?.value || '';
  if (!id) {
    toaster.toast('이름을 변경할 작업공간을 먼저 선택하세요.', 'info');
    return;
  }
  const current = workspaceListCache.find(item => item.id === id);
  const nextName = await renameDialog.promptRename(current?.name ?? '');
  if (!nextName || nextName === current?.name) return;
  try {
    const renamed = await workspace.renameWorkspace(id, nextName);
    await refreshWorkspaceSelect(id);
    toaster.toast(`작업공간 이름을 '${renamed.name}'(으)로 변경했습니다.`, 'success');
  } catch (error) {
    toaster.toast(formatWorkspaceActionError(error, '작업공간 이름을 변경하지 못했습니다.'), 'error');
  }
});

workspaceDeleteBtn?.addEventListener('click', async () => {
  const id = workspaceSelect?.value || '';
  if (!id) {
    toaster.toast('삭제할 작업공간을 먼저 선택하세요.', 'info');
    return;
  }
  const current = workspaceListCache.find(item => item.id === id);
  const confirmed = await confirmDialog.confirm({
    title: '작업공간 삭제',
    message: `'${current?.name || '선택한 작업공간'}' 작업공간을 삭제할까요?`,
    detail: '저장된 차트 분할·종목·작도와 패널 구성이 함께 삭제되며 되돌릴 수 없습니다.',
    confirmLabel: '삭제',
    cancelLabel: '취소',
    danger: true,
  });
  if (!confirmed) return;
  try {
    const deleted = await workspace.deleteWorkspace(id);
    if (deleted?.activeId) {
      const loaded = await workspace.loadWorkspace(deleted.activeId);
      if (loaded?.applied && loaded.panelState) {
        panelManager.applyState(loaded.panelState, { silent: true });
        syncDetachButtons();
      }
      syncLayoutControls(workspace.getLayout());
      await refreshWorkspaceSelect(deleted.activeId);
    } else {
      await refreshWorkspaceSelect('');
    }
    updateHealth();
    toaster.toast(`'${current?.name || '작업공간'}'을(를) 삭제했습니다.`, 'info');
  } catch (error) {
    toaster.toast(formatWorkspaceActionError(error, '작업공간을 삭제하지 못했습니다.'), 'error');
  }
});

workspaceExportBtn?.addEventListener('click', async () => {
  const id = workspaceSelect?.value || '';
  if (!id) {
    toaster.toast('내보낼 작업공간을 먼저 저장하거나 선택하세요.', 'info');
    return;
  }
  const current = workspaceListCache.find(item => item.id === id);
  try {
    const json = await workspace.exportWorkspaceJson(id);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    const safeName = (current?.name || 'workspace').replace(/[\\/:*?"<>|]+/g, '_');
    anchor.href = url;
    anchor.download = `${safeName}.json`;
    document.body.appendChild(anchor);
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toaster.toast(`'${current?.name || '작업공간'}' 작업공간을 파일(.json)로 내보냈습니다.`, 'success');
  } catch (error) {
    toaster.toast(formatWorkspaceActionError(error, '작업공간을 내보내지 못했습니다.'), 'error');
  }
});

workspaceImportBtn?.addEventListener('click', () => {
  if (!workspaceFile) return;
  workspaceFile.value = '';
  if (typeof workspaceFile.showPicker === 'function') {
    try {
      workspaceFile.showPicker();
      return;
    } catch {
      // Fallback to synthetic click event below if showPicker is blocked.
    }
  }
  workspaceFile.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
});

const MAX_WORKSPACE_FILE_BYTES = 2 * 1024 * 1024;
workspaceFile?.addEventListener('change', async () => {
  const file = workspaceFile.files?.[0];
  if (!file) return;
  if (typeof file.size === 'number' && file.size > MAX_WORKSPACE_FILE_BYTES) {
    toaster.toast('작업공간 파일 크기는 2MB 이하만 가져올 수 있습니다.', 'error');
    workspaceFile.value = '';
    return;
  }
  try {
    const jsonText = await file.text();
    const imported = await workspace.importWorkspaceJson(jsonText);
    const loaded = await workspace.loadWorkspace(imported.id);
    if (loaded?.applied && loaded.panelState) {
      panelManager.applyState(loaded.panelState, { silent: true });
      syncDetachButtons();
    }
    syncLayoutControls(workspace.getLayout());
    await refreshWorkspaceSelect(imported.id);
    updateHealth();
    toaster.toast(`'${imported.name}' 작업공간을 가져왔습니다.`, 'success');
  } catch (error) {
    toaster.toast(formatWorkspaceActionError(error, '작업공간 파일을 가져오지 못했습니다. JSON 형식의 작업공간 파일인지 확인하세요.'), 'error');
  } finally {
    workspaceFile.value = '';
  }
});

language?.addEventListener('change', () => {
  safeWriteLocalStorage('market-desk-editor-language', language.value);
  setEditorLanguage();
});
code?.addEventListener('input', () => {
  if (language) safeWriteLocalStorage(`market-desk-study-${language.value}`, code.value);
});
byId('run')?.addEventListener('click', applyStudy);
byId('clear')?.addEventListener('click', () => clearStudy('코드 지표를 제거했습니다.'));
function isAnyModalOpen() {
  return Boolean(
    shortcutsModal?.isOpen?.()
    || settingsPanel?.isOpen?.()
    || renameDialog?.isOpen?.()
    || confirmDialog?.isOpen?.()
    || heatmapSettingsDialog?.isOpen?.()
    || Boolean(document?.querySelector?.('.oac-indset:not([hidden]), .oac-textedit:not([hidden]), .oac-dialog:not([hidden]), .oac-menu:not([hidden]), .oac-ctx:not([hidden]), .oac-color__popover:not([hidden]), .oac-alert-editor:not([hidden]), .oac-alerts:not([hidden]), .oac-timeframe-dialog:not([hidden]), .oac-timeframe-menu:not([hidden]), .iv-modal-backdrop:not([hidden]), .iad-backdrop:not([hidden]), .il-menu:not([hidden]), .fp-settings-dialog:not([hidden]), .hm-settings-backdrop:not([hidden]), .tpo-settings-popover:not([hidden]), .tpo-settings.tpo-settings--anchored:not([hidden]), #desk-bar-more-menu:not([hidden]), #workspace-menu [role="menu"]:not([hidden]), .hmp-popover.is-open')),
  );
}

byId('editor')?.addEventListener('keydown', event => {
  if (isAnyModalOpen()) return;
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
    event.preventDefault();
    applyStudy();
  }
});
if (studyVisible) {
  studyVisible.onclick = () => {
    const visible = studyVisible.getAttribute('aria-pressed') !== 'true';
    studyVisible.setAttribute('aria-pressed', String(visible));
    pineRenderer?.setVisible?.(visible);
    for (const series of studyOutputs) {
      try {
        series.applyOptions({ visible });
      } catch {
        // Ignore stale output series.
      }
    }
    if (visible) {
      if (activeCatalogStudy) {
        void runCatalogSelection(pineInputsCtrl?.getValues?.() ?? {});
      } else {
        runStudy(true);
      }
    } else {
      stopStudyWorker();
      setScriptStatus('코드 지표 표시와 계산을 껐습니다.');
    }
  };
}
const savedLanguage = localStorage.getItem('market-desk-editor-language');
if (language && Object.hasOwn(examples, savedLanguage ?? '')) language.value = savedLanguage;
setEditorLanguage();

function openActiveSymbolSearch(prefillChar = '') {
  const widget = workspace.activeWidget();
  if (!widget) return false;
  const initial = typeof prefillChar === 'string' ? prefillChar : '';
  const input = widget.root?.querySelector?.('.oac-sym__input, input[aria-label*="Symbol"], input[aria-label*="심볼"], input[type="search"]');
  if (typeof widget.openSymbolSearch === 'function') {
    widget.openSymbolSearch(initial || undefined);
    if (input) {
      input.focus?.();
      if (initial) {
        input.setSelectionRange?.(initial.length, initial.length);
      } else {
        input.select?.();
      }
    }
    return true;
  }
  if (input) {
    input.focus?.();
    if (initial) {
      input.value = initial;
      input.setSelectionRange?.(initial.length, initial.length);
      input.dispatchEvent?.(new Event('input', { bubbles: true }));
    } else {
      input.select?.();
    }
    return true;
  }
  const btn = widget.root?.querySelector?.('button[aria-label*="Symbol"], button[aria-label*="심볼"], [data-symbol-search]');
  if (btn) {
    btn.focus?.();
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    return true;
  }
  return false;
}

function toggleDockWithFocus(side) {
  const isRight = side === 'right';
  const dock = byId(isRight ? 'right-dock' : 'bottom-dock');
  const resizer = byId(isRight ? 'right-resizer' : 'bottom-resizer');
  const toggle = byId(isRight ? 'right-dock-toggle' : 'bottom-dock-toggle');
  const active = document.activeElement;
  const hadFocus = Boolean(
    active && (dock?.contains?.(active) || resizer === active),
  );
  const next = isRight ? panelManager.toggleRight() : panelManager.toggleBottom();
  const isOpen = isRight ? next.rightOpen : next.bottomOpen;
  if (!isOpen && hadFocus) {
    toggle?.focus?.();
  }
}

quickIntervalPrompt = createQuickIntervalPrompt({
  onApplyInterval(nextInterval) {
    const widget = workspace?.activeWidget?.();
    if (!widget || !timeframe(nextInterval)) return;
    widget.setInterval?.(nextInterval);
    void workspace.autoSave?.(panelManager?.getState?.());
  },
});

const shortcutActions = createShortcutActions({
  getActiveWidget: () => workspace?.activeWidget?.() || null,
  getChartInteractions: () => workspace?.getActiveInteractions?.() || null,
  onToolSelected: ({ toolId, label } = {}) => {
    if (!toolId) return;
    toaster.toast(`'${label || toolId}' 도구를 선택했습니다.`, 'info');
  },
  openSymbolSearch: () => openActiveSymbolSearch(),
  togglePanel(panel) {
    if (panel === 'right') toggleDockWithFocus('right');
    else if (panel === 'bottom') toggleDockWithFocus('bottom');
    else if (panel === 'shortcuts') shortcutsModal?.toggle?.();
  },
  setLayout: preset => applyLayoutPreset(preset),
  saveWorkspace: () => { void saveCurrentWorkspace(); },
  toggleOverlay(overlay) {
    if (overlay === 'footprint') footprintButton?.click?.();
    else if (overlay === 'tpo') tpoButton?.click?.();
    else if (overlay === 'heatmap') heatmapOverlayButton?.click?.();
  },
  setInterval(nextInterval, widget) {
    const targetWidget = widget || workspace?.activeWidget?.();
    if (!targetWidget || !timeframe(nextInterval)) return false;
    targetWidget.setInterval?.(nextInterval);
    void workspace.autoSave?.(panelManager?.getState?.());
    return true;
  },
  toggleFullscreen: () => { void callApp('window.fullscreen').catch(() => {}); },
});

shortcutManager = createShortcutManager({
  actions: shortcutActions,
  isTextInput: event => isTextInput(event?.target),
  isModalOpen: () => isAnyModalOpen() || Boolean(quickIntervalPrompt?.isOpen?.()),
});

if (typeof process !== 'undefined' && typeof process.versions?.node === 'string') {
  globalThis.__deskDebug = {
    workspace,
    panelManager,
    shortcutsModal,
    settingsPanel,
    getChartInteractions: () => workspace?.getActiveInteractions?.() || null,
  };
}

installDeskDebug({
  extended: true,
  getWorkspaceState: () => workspace?.getDebugState?.(),
  getHeatmapState: () => {
    const wsHm = workspace?.getDebugState?.()?.heatmap;
    const panelHm = depthCtrl?.getState?.();
    if (wsHm?.enabled) return wsHm;
    return panelHm ?? wsHm;
  },
  getInteractionState: () => workspace?.getActiveInteractions?.()?.getScaleState?.(),
});

loadRankings();
updateHealth();

try {
  await workspace.ready;
  const restored = await workspace.restoreLast();
  if (restored?.panelState) {
    panelManager.applyState(restored.panelState, { silent: true });
    syncDetachButtons();
  }
  const activeWidget = workspace.activeWidget();
  if (activeWidget) {
    if (!timeframe(activeWidget.interval?.())) activeWidget.setInterval?.('5m');
    if (!activeWidget.symbol?.() || !Object.hasOwn(markets, activeWidget.exchange?.())) {
      activeWidget.setSymbol?.(markets.crypto.first, 'crypto');
    }
    alertsCtrl.attachWidget?.(activeWidget);
  }
  syncLayoutControls(workspace.getLayout());
  await refreshWorkspaceSelect(restored?.id ?? null);
  syncStatusBarFromActive();
  isRestoring = false;
  updateHealth();
  void refreshStorageIndicator();
  const storagePollTimer = setInterval(() => {
    void refreshStorageIndicator();
  }, 60_000);
  storagePollTimer.unref?.();
} catch (error) {
  isRestoring = false;
  const initErrMsg = formatWorkspaceActionError(error, '시작 작업공간을 불러오지 못했습니다.');
  if (feedStatus && !feedStatus.textContent) {
    setFeedStatusText(`차트 초기화 실패 · ${initErrMsg}`);
  }
  toaster?.toast?.(`작업공간 초기화에 실패했습니다. (${initErrMsg}) 새로고침하거나 설정 > 저장 용량 관리를 확인하세요.`, 'error');
  syncWorkspaceControls();
  updateHealth();
}

export { barReplay };

window.addEventListener('pagehide', () => {
  if (!isRestoring) {
    void workspace.autoSave?.(panelManager?.getState?.());
  }
});

initTvChrome({ doc: document, win: window });
