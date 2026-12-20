import { mountToasts, openShortcutsPanel } from 'openalgo-charts/widget';
import { groupShortcutsByCategory } from './shortcuts-help.js';
import { formatUserError } from './error-format.js';

export { formatUserError };

const KST_TIME_FORMAT = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const FALLBACK_TOAST_MS = Object.freeze({
  info: 3500,
  success: 3000,
  error: 5000,
});

const FALLBACK_TOAST_MAX = 5;
const MAX_LOG_ENTRIES = 500;

const MARKET_LABELS = Object.freeze({
  crypto: '코인',
  spot: '코인 현물',
  upbit: '업비트',
  binance: 'Binance',
  kr: '국장',
  us: '미장',
});

const LOG_LEVEL_LABELS = Object.freeze({
  info: '정보',
  warn: '경고',
  error: '오류',
});

const ENGINE_STATES = Object.freeze({
  ready: { text: '● 엔진 정상', dotClass: 'dot-ok' },
  restarting: { text: '◐ 엔진 재시작 중', dotClass: 'dot-warn' },
  connecting: { text: '◐ 엔진 연결 중', dotClass: 'dot-warn' },
  offline: { text: '○ 오프라인', dotClass: 'dot-off' },
  crashed: { text: '○ 엔진 오류', dotClass: 'dot-off' },
  error: { text: '○ 엔진 오류', dotClass: 'dot-off' },
});

function getDoc(node) {
  return node?.ownerDocument || (typeof document !== 'undefined' ? document : null);
}

function clearChildren(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

function formatKstTime(timestamp) {
  const num = Number(timestamp);
  if (!Number.isFinite(num)) return '';
  const ms = num < 1e12 ? num * 1000 : num;
  return KST_TIME_FORMAT.format(new Date(ms));
}

function normalizeToastKind(kind) {
  return kind === 'success' || kind === 'error' ? kind : 'info';
}

function normalizeLogLevel(level) {
  return level === 'warn' || level === 'error' ? level : 'info';
}

function createFallbackToaster(hostElement) {
  const doc = getDoc(hostElement);
  let container = hostElement || null;
  let ownsContainer = false;

  if (!container && doc?.body) {
    container = doc.createElement('div');
    container.className = 'desk-toast-stack';
    container.setAttribute('aria-live', 'polite');
    doc.body.appendChild(container);
    ownsContainer = true;
  }

  const entries = new Set();

  function dismissEntry(entry) {
    if (!entries.has(entry)) return;
    entries.delete(entry);
    if (entry.timer !== null) clearTimeout(entry.timer);
    if (entry.node?.parentNode) entry.node.parentNode.removeChild(entry.node);
  }

  function toast(message, kind = 'info', opts = {}) {
    const safeKind = normalizeToastKind(kind);
    const text = String(message ?? '');
    let node = null;

    if (container && doc) {
      while (entries.size >= FALLBACK_TOAST_MAX) {
        const oldest = entries.values().next().value;
        if (!oldest) break;
        dismissEntry(oldest);
      }
      node = doc.createElement('div');
      node.className = `desk-toast toast-${safeKind}`;
      node.setAttribute('role', safeKind === 'error' ? 'alert' : 'status');
      node.textContent = text;
      container.appendChild(node);
    }

    const duration = typeof opts?.ms === 'number' ? opts.ms : FALLBACK_TOAST_MS[safeKind];
    const entry = { node, timer: null };
    entries.add(entry);

    if (duration > 0) {
      entry.timer = setTimeout(() => dismissEntry(entry), duration);
    }

    return {
      node,
      dismiss: () => dismissEntry(entry),
    };
  }

  function clear() {
    for (const entry of Array.from(entries)) dismissEntry(entry);
  }

  function destroy() {
    clear();
    if (ownsContainer && container?.parentNode) {
      container.parentNode.removeChild(container);
    }
    container = null;
  }

  return { toast, clear, destroy };
}

/**
 * Mounts toast notifications via openalgo-charts/widget with a safe DOM fallback.
 */
export function createToaster(hostElement, { onLog } = {}) {
  let widgetToaster = null;
  if (hostElement) {
    try {
      widgetToaster = mountToasts(hostElement, hostElement.ownerDocument);
    } catch {
      widgetToaster = null;
    }
  }

  const fallback = widgetToaster ? null : createFallbackToaster(hostElement);
  let destroyed = false;

  function toast(message, kind = 'info', opts) {
    const safeKind = normalizeToastKind(kind);
    const text = String(message ?? '');

    if (typeof onLog === 'function') {
      onLog({
        level: safeKind === 'error' ? 'error' : 'info',
        scope: 'ui',
        message: text,
        at: Date.now(),
      });
    }

    if (destroyed) {
      return { node: null, dismiss() {} };
    }

    if (widgetToaster) {
      try {
        return widgetToaster.toast(text, safeKind, opts);
      } catch {
        // Fallback handle below if widget toaster fails after mount.
      }
    }

    return fallback
      ? fallback.toast(text, safeKind, opts)
      : { node: null, dismiss() {} };
  }

  function clear() {
    if (destroyed) return;
    try {
      widgetToaster?.clear();
    } catch {
      // Ignore clear error on detached host.
    }
    fallback?.clear();
  }

  function destroy() {
    if (destroyed) return;
    clear();
    destroyed = true;
    try {
      widgetToaster?.destroy();
    } catch {
      // Ignore destroy error on detached host.
    }
    fallback?.destroy();
  }

  return { toast, clear, destroy };
}

const KEY_HINT = '설정 > API 키';

/**
 * Plain-language explanation (what is missing / what to do) for a quality badge.
 * Facts follow market-service: crypto uses public Binance/Upbit feeds (no key);
 * KR real-time + 10-level book need Kiwoom keys; US real-time bars need Alpaca keys,
 * US real-time 10-level book needs a Databento key. Without keys KR/US fall back to
 * delayed public quotes (Npay/Nasdaq/Cboe EDGX) and sampled public prints.
 */
export function describeQualityHelp(quality, market) {
  const q = quality && typeof quality === 'object' ? quality : {};
  const mode = q.mode;
  const note = typeof q.note === 'string' ? q.note.trim() : '';
  const isKr = market === 'kr';
  const isUs = market === 'us';
  const keyName = isKr ? '키움 App Key/Secret Key' : (isUs ? 'Alpaca 키(시세) · Databento 키(실시간 10호가)' : '');
  const lines = [];

  if (q.stale === true || mode === 'unavailable' || (mode !== 'realtime' && mode !== 'delayed' && mode !== 'sample')) {
    if (/인증|권한|API\s*키|만료|토큰|401|403|unauthoriz|forbidden|not licensed|entitlement/i.test(note)) {
      lines.push('API 키 인증·권한 오류로 데이터를 받지 못했습니다.');
      lines.push(`${KEY_HINT}에서 ${keyName || '해당 증권사 키'}와 구독 등급을 확인하세요.`);
    } else if (/호출\s*제한|요청\s*한도|연결.*한도|차단|rate[\s_-]*limit|too\s*many\s*requests|429|418/i.test(note)) {
      lines.push('요청 한도 제한 상태입니다. 잠시 기다리면 자동으로 다시 시도합니다.');
    } else if (/네트워크|연결.*끊|응답\s*시간|timeout|timed?\s*out|fetch failed|ECONN|ENOTFOUND/i.test(note)) {
      lines.push('네트워크 연결 불안정 또는 응답 지연으로 데이터를 받지 못했습니다.');
      lines.push('인터넷 연결 상태를 확인하고 잠시 후 다시 시도하세요.');
    } else if (/(?:봉|체결|시세).*없(?:음|습니다)/.test(note)) {
      lines.push('이 종목·구간의 봉/체결 데이터가 없습니다.');
      lines.push('휴장·거래 없음·미지원 종목일 수 있습니다. 다른 구간이나 종목을 선택해 보세요.');
    } else if (isKr) {
      lines.push('국내 주식 호가(10호가)를 받지 못했습니다. 실시간 호가는 키움 API 키가 필요합니다.');
      lines.push(`${KEY_HINT}에 ${keyName}를 등록하세요. 키가 없으면 공개 지연 시세만 보입니다.`);
    } else if (isUs) {
      lines.push('미국 주식 호가를 받지 못했습니다. 공개 호가(Cboe EDGX)는 장중·지원 종목만 제공됩니다.');
      lines.push(`실시간 10호가는 ${KEY_HINT}에 Databento 키가 필요합니다.`);
    } else {
      lines.push('호가 데이터를 받지 못했습니다. 네트워크 상태나 거래소 연결을 확인하세요. 코인은 API 키 없이 조회됩니다.');
    }
  } else if (mode === 'delayed') {
    lines.push('지연 시세입니다(공개 데이터, 실시간 아님).');
    if (isKr || isUs) lines.push(`실시간은 ${KEY_HINT}에 ${keyName}를 등록하면 사용할 수 있습니다.`);
    lines.push('휴장 중에는 마지막 거래 기준 값이 표시됩니다.');
  } else if (mode === 'sample') {
    lines.push('표본 데이터입니다. 공개 체결 일부만 반영해 전체 체결과 다를 수 있습니다.');
    if (isKr || isUs) lines.push(`전체 실시간은 ${KEY_HINT}에 ${keyName}를 등록하세요.`);
  } else {
    return '';
  }
  if (q.sideInferred === true) lines.push('매수/매도 방향은 가격 변화로 추정한 값입니다.');
  if (note) {
    const safeNote = formatUserError(note, '');
    if (safeNote) lines.push(`상세: ${safeNote}`);
  }
  return lines.join('\n');
}

/**
 * Formats Engine DataQuality metadata into badge descriptors and tooltip text.
 */
export function formatQualityBadge(quality, market) {
  const q = quality && typeof quality === 'object' ? quality : {};
  const mode = q.mode;
  const note = typeof q.note === 'string' ? q.note.trim() : '';
  const items = [];

  if (q.stale === true || mode === 'unavailable' || (mode !== 'realtime' && mode !== 'delayed' && mode !== 'sample')) {
    const isAuthOrPerm = /인증|권한|API\s*키|만료|토큰|401|403|unauthoriz|forbidden|not licensed|entitlement/i.test(note);
    const isRateLimit = /호출\s*제한|요청\s*한도|연결.*한도|차단|rate[\s_-]*limit|too\s*many\s*requests|429|418/i.test(note);
    const emptyBarOrPrint = /(?:봉|체결|시세).*없(?:음|습니다)/.test(note);
    items.push({
      label: isAuthOrPerm ? '인증 오류' : (isRateLimit ? '호출 제한' : (emptyBarOrPrint ? '없음' : '호가 없음')),
      tone: 'unavailable',
    });
  } else if (mode === 'realtime') {
    items.push({ label: '실시간', tone: 'realtime' });
  } else if (mode === 'delayed') {
    items.push({ label: '지연', tone: 'delayed' });
  } else {
    items.push({ label: '표본', tone: 'sample' });
  }

  if (q.sideInferred === true) {
    items.push({ label: '방향 추정', tone: 'delayed' });
  }

  const titleParts = [];
  const marketLabel = market ? (MARKET_LABELS[market] || String(market)) : '';
  if (marketLabel) titleParts.push(marketLabel);
  titleParts.push(items.map(item => item.label).join(' · '));
  if (q.stale === true) titleParts.push('오래된 스냅샷');
  if (typeof q.sourceTime === 'number' && Number.isFinite(q.sourceTime) && q.sourceTime > 0) {
    titleParts.push(`기준 ${formatKstTime(q.sourceTime)} KST`);
  }
  if (note) {
    const safeNote = formatUserError(note, '');
    if (safeNote) titleParts.push(safeNote);
  }

  return {
    items,
    title: titleParts.join(' · '),
    help: describeQualityHelp(q, market),
  };
}

let qualityHelpPop = null;
let qualityHelpCleanup = null;

function closeQualityHelp({ restoreFocus = false } = {}) {
  const owner = qualityHelpPop?.__owner || null;
  if (typeof qualityHelpCleanup === 'function') {
    try { qualityHelpCleanup(); } catch { /* ignore cleanup error */ }
    qualityHelpCleanup = null;
  }
  if (owner && typeof owner.setAttribute === 'function') {
    owner.setAttribute('aria-expanded', 'false');
  }
  if (qualityHelpPop?.parentNode) qualityHelpPop.parentNode.removeChild(qualityHelpPop);
  qualityHelpPop = null;
  if (restoreFocus && owner && typeof owner.focus === 'function' && owner.isConnected !== false) {
    owner.focus();
  }
}

function positionQualityHelpPop(pop, span, doc) {
  try {
    const r = span.getBoundingClientRect();
    const vw = doc.defaultView?.innerWidth || 1000;
    const vh = doc.defaultView?.innerHeight || 640;
    const popRect = typeof pop.getBoundingClientRect === 'function' ? pop.getBoundingClientRect() : null;
    const popW = popRect && popRect.width > 0 ? popRect.width : Math.min(320, vw - 16);
    const popH = popRect && popRect.height > 0 ? popRect.height : 120;

    let top = Math.round(r.bottom + 6);
    if (top + popH > vh - 8) {
      const aboveTop = Math.round(r.top - popH - 6);
      top = aboveTop >= 8 ? aboveTop : Math.max(8, Math.round(vh - popH - 8));
    }
    const maxRight = Math.max(8, Math.round(vw - popW - 8));
    const right = Math.max(8, Math.min(Math.round(vw - r.right), maxRight));

    pop.style.top = `${top}px`;
    pop.style.right = `${right}px`;
  } catch { /* detached host */ }
}

function attachQualityHelp(span, help) {
  if (typeof span.setAttribute === 'function') {
    span.setAttribute('data-quality-help', help);
    span.setAttribute('role', 'button');
    span.setAttribute('aria-haspopup', 'dialog');
    span.setAttribute('aria-expanded', 'false');
  }
  span.tabIndex = 0;
  if (typeof span.addEventListener !== 'function') return;

  const togglePopover = (event) => {
    const doc = getDoc(span);
    const body = doc?.body;
    if (!body || typeof doc.createElement !== 'function') return;
    const wasOpen = qualityHelpPop && qualityHelpPop.__owner === span;
    closeQualityHelp();
    if (wasOpen) return;
    event?.stopPropagation?.();
    const pop = doc.createElement('div');
    pop.className = 'quality-help-pop';
    pop.setAttribute?.('role', 'note');
    pop.textContent = help;
    pop.__owner = span;
    body.appendChild(pop);
    qualityHelpPop = pop;
    span.setAttribute?.('aria-expanded', 'true');
    positionQualityHelpPop(pop, span, doc);

    const onDocPointerDown = (ev) => {
      if (pop.contains?.(ev.target) || pop.__owner?.contains?.(ev.target)) return;
      closeQualityHelp();
    };
    const onDocKeyDown = (ev) => {
      if (ev?.key !== 'Escape') return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      closeQualityHelp({ restoreFocus: true });
    };
    doc.addEventListener?.('pointerdown', onDocPointerDown, true);
    doc.addEventListener?.('keydown', onDocKeyDown, true);
    qualityHelpCleanup = () => {
      doc.removeEventListener?.('pointerdown', onDocPointerDown, true);
      doc.removeEventListener?.('keydown', onDocKeyDown, true);
    };
  };

  span.addEventListener('click', togglePopover);
  span.addEventListener('keydown', (event) => {
    if (event?.key === 'Enter' || event?.key === ' ') {
      event.preventDefault?.();
      togglePopover(event);
    }
  });
}

/**
 * Safely renders DataQuality badges into a target DOM element using textContent only.
 */
export function renderQualityBadge(element, quality, market) {
  const formatted = formatQualityBadge(quality, market);
  if (!element) return formatted;

  // 지연 시세는 폴링마다 다시 그리므로, 열린 도움말은 같은 내용이면 새 배지로 옮긴다.
  const openPop = qualityHelpPop?.__owner && element.contains?.(qualityHelpPop.__owner)
    ? qualityHelpPop
    : null;
  const doc = getDoc(element);
  const hadFocus = Boolean(openPop && doc?.activeElement === openPop.__owner);
  let nextOwner = null;

  clearChildren(element);
  if (!doc) return formatted;

  for (const item of formatted.items) {
    const span = doc.createElement('span');
    span.className = `quality-badge q-${item.tone}`;
    span.textContent = item.label;
    if (formatted.title) span.title = formatted.title;
    if (formatted.help && item.tone !== 'realtime') {
      attachQualityHelp(span, formatted.help);
      if (openPop && !nextOwner && openPop.textContent === formatted.help) nextOwner = span;
    }
    element.appendChild(span);
  }

  if (nextOwner) {
    openPop.__owner = nextOwner;
    nextOwner.setAttribute?.('aria-expanded', 'true');
    if (hadFocus) nextOwner.focus?.();
  } else if (openPop) {
    closeQualityHelp();
  }

  if (formatted.title) {
    element.title = formatted.title;
  } else if (typeof element.removeAttribute === 'function') {
    element.removeAttribute('title');
  }

  return formatted;
}

/**
 * Controls the bottom status bar: engine health, venue data-gap summary, and KST clock.
 */
export function createStatusBar({ engineEl, venuesEl, clockEl, storageEl } = {}) {
  let destroyed = false;
  let lastCryptoVenue = 'Binance';
  let clockTimer = null;

  function setDotClass(el, dotClass) {
    if (!el?.classList) return;
    el.classList.remove('dot-ok', 'dot-warn', 'dot-off');
    el.classList.add(dotClass);
  }

  const ENGINE_TOOLTIPS = Object.freeze({
    ready: '시세 엔진 연결 정상',
    restarting: '시세 엔진을 재시작하는 중입니다.',
    connecting: '시세 엔진에 연결하는 중입니다.',
    offline: '네트워크 연결이 끊어졌습니다.',
    crashed: '시세 엔진이 비정상 종료되었습니다. 상단 배너의 "엔진 다시 시작"으로 복구하세요.',
    error: '시세 엔진 연결에 오류가 발생했습니다. 상단 배너의 "엔진 다시 시작"으로 복구하세요.',
  });

  function setEngineState(state) {
    if (destroyed || !engineEl) return;
    const spec = Object.hasOwn(ENGINE_STATES, state)
      ? ENGINE_STATES[state]
      : ENGINE_STATES.error;
    engineEl.textContent = spec.text;
    engineEl.title = Object.hasOwn(ENGINE_TOOLTIPS, state)
      ? ENGINE_TOOLTIPS[state]
      : ENGINE_TOOLTIPS.error;
    setDotClass(engineEl, spec.dotClass);
    if (engineEl.dataset) engineEl.dataset.state = String(state ?? 'error');
  }

  function resolveCryptoVenue(market, quoteSource) {
    const src = String(quoteSource ?? '');
    if (market === 'upbit' || /upbit/i.test(src)) {
      lastCryptoVenue = 'Upbit';
    } else if (market === 'crypto' || market === 'spot' || market === 'binance' || /binance/i.test(src)) {
      lastCryptoVenue = 'Binance';
    }
    return lastCryptoVenue;
  }

  function appendVenueChip(doc, text, dotClass, active, title = '') {
    const chip = doc.createElement('span');
    chip.className = `status-venue ${dotClass}${active ? ' is-active' : ''}`;
    chip.textContent = text;
    if (title) chip.title = title;
    venuesEl.appendChild(chip);
  }

  function setVenueSummary({ market, access, depthQuality, quoteSource } = {}) {
    if (destroyed || !venuesEl) return;
    const doc = getDoc(venuesEl);
    if (!doc) return;

    const cryptoName = resolveCryptoVenue(market, quoteSource);
    const krReady = Boolean(access?.kr);
    const usDepthReady = Boolean(access?.usDepth);
    const usUnavailable = depthQuality?.stale || depthQuality?.mode === 'unavailable' || !usDepthReady;

    const usText = usDepthReady
      ? '● 미장 호가'
      : (usUnavailable ? '○ 미장 호가 없음' : '◐ 미장');
    const usDot = usDepthReady ? 'dot-ok' : (usUnavailable ? 'dot-off' : 'dot-warn');
    const usTitle = usDepthReady
      ? '미국 주식 실시간 호가 연결됨 (Nasdaq TotalView)'
      : (usUnavailable
        ? '미국 주식 실시간 10호가 미연결 (Cboe EDGX 공개 호가는 장중·지원 종목만 제공, Databento 키 등록 시 실시간). 설정 > API 키에서 Databento 키를 등록하세요.'
        : '미국 주식 지연 시세 · Cboe EDGX 공개 호가');

    const activeGroup = market === 'kr'
      ? 'kr'
      : (market === 'us' ? 'us' : 'crypto');

    clearChildren(venuesEl);
    appendVenueChip(
      doc,
      `● ${cryptoName}`,
      'dot-ok',
      activeGroup === 'crypto',
      `${cryptoName} 실시간 시세·체결·호가 연결됨`,
    );
    appendVenueChip(
      doc,
      krReady ? '● 국장 실시간' : '◐ 국장 지연 · 표본',
      krReady ? 'dot-ok' : 'dot-warn',
      activeGroup === 'kr',
      krReady ? '국내 주식 실시간 시세·호가 연결됨' : '국내 주식 지연·표본 시세 (증권사 키 등록 시 실시간). 키 없이 공개 지연 시세로 조회되며, 실시간·10호가는 설정 > API 키에 키움 App Key/Secret Key를 등록하세요. 휴장 중에는 마지막 거래 기준입니다.',
    );
    appendVenueChip(doc, usText, usDot, activeGroup === 'us', usTitle);
  }

  function updateClock() {
    if (destroyed || !clockEl) return;
    clockEl.textContent = `${formatKstTime(Date.now())} KST`;
  }

  if (clockEl) {
    updateClock();
    clockTimer = setInterval(updateClock, 1000);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  function setStorageStatus(status) {
    if (destroyed || !storageEl) return;
    const s = status && typeof status === 'object' ? status : null;
    if (!s) {
      storageEl.textContent = '';
      storageEl.title = '';
      storageEl.hidden = true;
      storageEl.classList?.remove?.('is-warn', 'is-error');
      if (storageEl.dataset) delete storageEl.dataset.state;
      return;
    }

    const diskFullEvents = Number(s.diskFullEvents) || 0;
    const diskLow = Boolean(s.diskLow);
    const overQuota = Boolean(s.overQuota);
    const browserQuotaExceeded = Boolean(s.browserQuotaExceeded);
    const usageRatio = Number(s.usageRatio) || 0;
    const nearQuota = !overQuota && usageRatio >= 0.85;

    let label = '';
    let title = '';
    let level = '';
    let stateKey = '';

    if (diskFullEvents > 0 || diskLow) {
      label = '⚠ 저장 공간 부족';
      const defaultLowReason = '디스크 여유 공간이 부족합니다. 클릭해 설정 > 저장 용량 관리에서 오래된 캐시를 정리하거나 공간을 확보하세요.';
      title = (typeof s.lowSpaceReason === 'string' && s.lowSpaceReason.trim())
        ? formatUserError(s.lowSpaceReason, defaultLowReason)
        : defaultLowReason;
      level = 'is-error';
      stateKey = 'disk-low';
    } else if (browserQuotaExceeded) {
      label = '⚠ 브라우저 저장소 부족';
      title = '브라우저 저장 공간이 부족합니다. 클릭해 설정 > 저장 용량 관리에서 캐시 상태를 확인하세요.';
      level = 'is-error';
      stateKey = 'browser-quota';
    } else if (overQuota) {
      label = '⚠ 캐시 한도 초과';
      title = '캐시 사용량이 설정 상한을 초과했습니다. 클릭해 설정 > 저장 용량 관리에서 오래된 캐시를 정리하세요.';
      level = 'is-warn';
      stateKey = 'over-quota';
    } else if (nearQuota) {
      label = '◐ 저장 공간 주의';
      title = `캐시 사용량이 상한의 ${Math.max(0, Math.round(usageRatio * 100))}%에 도달했습니다. 클릭해 설정 > 저장 용량 관리를 확인할 수 있습니다.`;
      level = 'is-warn';
      stateKey = 'near-quota';
    }

    storageEl.classList?.remove?.('is-warn', 'is-error');
    if (!label) {
      storageEl.textContent = '';
      storageEl.title = '';
      storageEl.hidden = true;
      if (storageEl.dataset) delete storageEl.dataset.state;
      return;
    }

    storageEl.textContent = label;
    storageEl.title = title;
    storageEl.hidden = false;
    storageEl.classList?.add?.(level);
    if (storageEl.dataset) storageEl.dataset.state = stateKey;
  }

  return {
    setEngineState,
    setVenueSummary,
    setStorageStatus,
    destroy,
  };
}

/**
 * Mounts the bottom-dock log viewer with filtering, copy, clear, and auto-scroll.
 */
export function createLogView(container) {
  const doc = getDoc(container);
  const entries = [];
  const listeners = [];
  let filterLevel = 'all';
  let autoScroll = true;
  let destroyed = false;

  let rootEl = null;
  let filterSelect = null;
  let autoScrollInput = null;
  let clearBtn = null;
  let copyBtn = null;
  let listEl = null;
  let emptyEl = null;

  function listen(target, type, handler) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, handler);
    listeners.push(() => target.removeEventListener?.(type, handler));
  }

  function matchesFilter(entry) {
    if (filterLevel === 'error') return entry.level === 'error';
    if (filterLevel === 'warn') return entry.level === 'warn' || entry.level === 'error';
    return true;
  }

  function normalizeEntry(raw) {
    const item = raw && typeof raw === 'object' ? raw : {};
    return {
      level: normalizeLogLevel(item.level),
      scope: String(item.scope ?? 'app'),
      message: String(item.message ?? ''),
      at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : Date.now(),
    };
  }

  function buildRow(entry) {
    const li = doc.createElement('li');
    li.className = `log-entry log-${entry.level}`;

    const timeSpan = doc.createElement('span');
    timeSpan.className = 'log-time';
    timeSpan.textContent = formatKstTime(entry.at);

    const levelSpan = doc.createElement('span');
    levelSpan.className = 'log-level';
    levelSpan.textContent = LOG_LEVEL_LABELS[entry.level] || entry.level;

    const scopeSpan = doc.createElement('span');
    scopeSpan.className = 'log-scope';
    scopeSpan.textContent = entry.scope;

    const msgSpan = doc.createElement('span');
    msgSpan.className = 'log-message';
    msgSpan.textContent = entry.message;

    li.append(timeSpan, levelSpan, scopeSpan, msgSpan);
    return li;
  }

  function scrollToBottom() {
    if (!autoScroll || !listEl) return;
    if (typeof listEl.scrollHeight === 'number') {
      listEl.scrollTop = listEl.scrollHeight;
    }
  }

  function syncEmptyState(visibleCount) {
    if (emptyEl) {
      emptyEl.hidden = visibleCount > 0;
      if (visibleCount === 0) {
        emptyEl.textContent = entries.length === 0
          ? '표시할 로그가 없습니다.'
          : '선택한 레벨의 로그가 없습니다. 필터를 "전체"로 바꾸면 모든 로그를 볼 수 있습니다.';
      }
    }
    if (copyBtn) {
      copyBtn.disabled = visibleCount === 0;
      copyBtn.title = visibleCount === 0
        ? '복사할 로그가 없습니다.'
        : '표시 중인 로그를 클립보드에 복사합니다.';
    }
    if (clearBtn) {
      clearBtn.disabled = entries.length === 0;
      clearBtn.title = entries.length === 0
        ? '지울 로그가 없습니다.'
        : '로그 목록을 모두 지웁니다.';
    }
  }

  function renderAll() {
    if (!listEl || !doc) return;
    clearChildren(listEl);
    let visibleCount = 0;
    for (const entry of entries) {
      if (matchesFilter(entry)) {
        listEl.appendChild(buildRow(entry));
        visibleCount += 1;
      }
    }
    syncEmptyState(visibleCount);
    scrollToBottom();
  }

  function formatCopyText() {
    return entries
      .filter(matchesFilter)
      .map(e => `[${formatKstTime(e.at)}] [${e.level.toUpperCase()}] [${e.scope}] ${e.message}`)
      .join('\n');
  }

  if (container && doc) {
    clearChildren(container);
    rootEl = doc.createElement('div');
    rootEl.className = 'log-view';

    const toolbar = doc.createElement('div');
    toolbar.className = 'log-toolbar';

    filterSelect = doc.createElement('select');
    filterSelect.setAttribute('aria-label', '로그 레벨 필터');
    for (const [val, text] of [['all', '전체'], ['warn', '경고·오류'], ['error', '오류만']]) {
      const opt = doc.createElement('option');
      opt.value = val;
      opt.textContent = text;
      filterSelect.appendChild(opt);
    }

    const autoLabel = doc.createElement('label');
    autoLabel.className = 'log-autoscroll';
    autoScrollInput = doc.createElement('input');
    autoScrollInput.type = 'checkbox';
    autoScrollInput.checked = true;
    const autoText = doc.createElement('span');
    autoText.textContent = '자동 스크롤';
    autoLabel.append(autoScrollInput, autoText);

    clearBtn = doc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.textContent = '지우기';

    copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = '복사';

    toolbar.append(filterSelect, autoLabel, copyBtn, clearBtn);

    listEl = doc.createElement('ul');
    listEl.className = 'log-list';
    listEl.setAttribute('role', 'log');
    listEl.setAttribute('aria-live', 'polite');

    emptyEl = doc.createElement('p');
    emptyEl.className = 'log-empty';
    emptyEl.setAttribute('role', 'status');
    emptyEl.textContent = '표시할 로그가 없습니다.';

    rootEl.append(toolbar, emptyEl, listEl);
    container.appendChild(rootEl);
    syncEmptyState(0);

    listen(filterSelect, 'change', () => {
      filterLevel = filterSelect.value || 'all';
      renderAll();
    });
    listen(autoScrollInput, 'change', () => {
      autoScroll = Boolean(autoScrollInput.checked);
      if (autoScroll) scrollToBottom();
    });
    listen(clearBtn, 'click', () => clear());
    listen(copyBtn, 'click', () => {
      try {
        const text = formatCopyText();
        void Promise.resolve(globalThis.navigator?.clipboard?.writeText?.(text)).catch(() => {});
      } catch {
        // Ignore clipboard errors in restricted environments.
      }
    });
  }

  function trimEntries() {
    if (entries.length <= MAX_LOG_ENTRIES) return false;
    entries.splice(0, entries.length - MAX_LOG_ENTRIES);
    return true;
  }

  function push(entry) {
    if (destroyed) return;
    const normalized = normalizeEntry(entry);
    entries.push(normalized);
    const trimmed = trimEntries();

    if (!listEl || !doc) return;
    if (trimmed) {
      renderAll();
      return;
    }
    if (matchesFilter(normalized)) {
      listEl.appendChild(buildRow(normalized));
      syncEmptyState(listEl.children?.length ?? 1);
      scrollToBottom();
    } else {
      syncEmptyState(listEl.children?.length ?? 0);
    }
  }

  function pushMany(batch) {
    if (destroyed || !batch || typeof batch[Symbol.iterator] !== 'function') return;
    let added = false;
    for (const item of batch) {
      entries.push(normalizeEntry(item));
      added = true;
    }
    if (!added) return;
    trimEntries();
    renderAll();
  }

  function clear() {
    entries.length = 0;
    if (listEl) clearChildren(listEl);
    syncEmptyState(0);
  }

  function setFilter(level) {
    filterLevel = level === 'warn' || level === 'error' ? level : 'all';
    if (filterSelect) filterSelect.value = filterLevel;
    renderAll();
  }

  function getEntries() {
    return entries.filter(matchesFilter);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const off of listeners) off();
    listeners.length = 0;
    clear();
    if (container) clearChildren(container);
    rootEl = null;
    listEl = null;
  }

  return {
    push,
    pushMany,
    clear,
    destroy,
    getEntries,
    setFilter,
  };
}

/**
 * Accessible non-blocking modal showing desk keyboard shortcuts and chart shortcut launcher.
 */
export function createShortcutsModal(hostElement, { getActiveWidget } = {}) {
  const doc = getDoc(hostElement) || (typeof document !== 'undefined' ? document : null);
  let openState = false;
  let destroyed = false;
  let previousFocus = null;
  let closeChartShortcuts = null;

  let backdropEl = null;
  let dialogEl = null;
  let closeBtn = null;
  let chartBtn = null;
  let noteEl = null;
  let docKeyHandler = null;
  let backdropClickHandler = null;
  let closeClickHandler = null;
  let chartClickHandler = null;

  function getFocusableControls() {
    return [closeBtn, chartBtn].filter(el => el && !el.disabled);
  }

  function mountDom() {
    if (!doc || backdropEl) return;
    const target = hostElement || doc.body;
    if (!target) return;

    const titleId = `desk-shortcuts-title-${Math.random().toString(36).slice(2, 8)}`;

    backdropEl = doc.createElement('div');
    backdropEl.className = 'shortcuts-backdrop';
    backdropEl.hidden = true;

    dialogEl = doc.createElement('div');
    dialogEl.className = 'shortcuts-modal';
    dialogEl.setAttribute('role', 'dialog');
    dialogEl.setAttribute('aria-modal', 'true');
    dialogEl.setAttribute('aria-labelledby', titleId);
    dialogEl.tabIndex = -1;

    const header = doc.createElement('div');
    header.className = 'shortcuts-head';

    const title = doc.createElement('h2');
    title.id = titleId;
    title.textContent = 'Market Desk 단축키';

    closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'shortcuts-close';
    closeBtn.setAttribute('aria-label', '단축키 창 닫기');
    closeBtn.textContent = '닫기';

    header.append(title, closeBtn);

    const groupsWrap = doc.createElement('div');
    groupsWrap.className = 'shortcuts-groups';
    for (const group of groupShortcutsByCategory()) {
      const section = doc.createElement('section');
      section.className = 'shortcuts-group';
      const heading = doc.createElement('h3');
      heading.className = 'shortcuts-group-title';
      heading.textContent = group.category;
      const list = doc.createElement('ul');
      list.className = 'shortcuts-list';
      for (const item of group.items) {
        const li = doc.createElement('li');
        const kbd = doc.createElement('kbd');
        kbd.textContent = item.keys;
        const desc = doc.createElement('span');
        desc.textContent = item.description;
        li.append(kbd, desc);
        list.appendChild(li);
      }
      section.append(heading, list);
      groupsWrap.appendChild(section);
    }

    const footer = doc.createElement('div');
    footer.className = 'shortcuts-foot';

    chartBtn = doc.createElement('button');
    chartBtn.type = 'button';
    chartBtn.className = 'shortcuts-chart-btn';
    chartBtn.textContent = '차트 작도 단축키 보기';

    noteEl = doc.createElement('p');
    noteEl.className = 'shortcuts-note';
    noteEl.setAttribute('role', 'status');
    noteEl.hidden = true;

    footer.append(chartBtn, noteEl);
    dialogEl.append(header, groupsWrap, footer);
    backdropEl.appendChild(dialogEl);
    target.appendChild(backdropEl);

    backdropClickHandler = event => {
      if (event.target === backdropEl) close();
    };
    closeClickHandler = () => close();
    chartClickHandler = () => {
      const widget = typeof getActiveWidget === 'function' ? getActiveWidget() : null;
      const ctx = widget?.context;
      if (!ctx) {
        if (noteEl) {
          noteEl.textContent = '활성 차트 위젯이 없습니다.';
          noteEl.hidden = false;
        }
        return;
      }
      close();
      try {
        closeChartShortcuts?.();
      } catch {
        // Ignore stale closer error.
      }
      try {
        closeChartShortcuts = openShortcutsPanel(ctx);
      } catch {
        closeChartShortcuts = null;
      }
    };

    backdropEl.addEventListener('click', backdropClickHandler);
    closeBtn.addEventListener('click', closeClickHandler);
    chartBtn.addEventListener('click', chartClickHandler);
  }

  function onDocumentKeyDown(event) {
    if (!openState) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const controls = getFocusableControls();
      if (!controls.length) {
        event.preventDefault();
        dialogEl?.focus?.();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = doc?.activeElement;
      if (event.shiftKey && (active === first || active === dialogEl)) {
        event.preventDefault();
        last.focus?.();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus?.();
      }
    }
  }

  function open() {
    if (destroyed || openState) return;
    mountDom();
    if (!backdropEl) return;

    previousFocus = doc?.activeElement || null;
    openState = true;
    if (noteEl) {
      noteEl.textContent = '';
      noteEl.hidden = true;
    }
    backdropEl.hidden = false;

    if (doc && !docKeyHandler) {
      docKeyHandler = onDocumentKeyDown;
      doc.addEventListener('keydown', docKeyHandler, true);
    }

    (closeBtn || dialogEl)?.focus?.();
  }

  function close() {
    if (!openState) return;
    openState = false;
    if (backdropEl) backdropEl.hidden = true;

    if (doc && docKeyHandler) {
      doc.removeEventListener('keydown', docKeyHandler, true);
      docKeyHandler = null;
    }

    const prev = previousFocus;
    previousFocus = null;
    let target = prev && typeof prev.focus === 'function' && prev.isConnected !== false ? prev : null;
    if (target && (target.hidden || target.closest?.('[hidden]'))) {
      const moreBtn = typeof doc?.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
      target = moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : null;
    }
    if (target) target.focus();
  }

  function toggle() {
    if (isOpen()) close();
    else open();
  }

  function isOpen() {
    return openState && !destroyed;
  }

  function destroy() {
    if (destroyed) return;
    close();
    destroyed = true;
    try {
      closeChartShortcuts?.();
    } catch {
      // Ignore chart panel close error.
    }
    closeChartShortcuts = null;
    if (backdropEl && backdropClickHandler) backdropEl.removeEventListener('click', backdropClickHandler);
    if (closeBtn && closeClickHandler) closeBtn.removeEventListener('click', closeClickHandler);
    if (chartBtn && chartClickHandler) chartBtn.removeEventListener('click', chartClickHandler);
    backdropClickHandler = null;
    closeClickHandler = null;
    chartClickHandler = null;
    if (backdropEl?.parentNode) backdropEl.parentNode.removeChild(backdropEl);
    backdropEl = null;
    dialogEl = null;
    closeBtn = null;
    chartBtn = null;
    noteEl = null;
  }

  return {
    open,
    close,
    toggle,
    isOpen,
    destroy,
  };
}
