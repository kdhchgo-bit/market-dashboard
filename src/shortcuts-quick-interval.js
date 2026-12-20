const STYLE_ATTR = 'data-quick-interval-style';

const QUICK_INTERVAL_CSS = `
.quick-interval-popup {
  position: fixed;
  right: 16px;
  bottom: 44px;
  z-index: 110;
  box-sizing: border-box;
  width: min(296px, calc(100vw - 24px));
  padding: 12px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--panel, #1e222d);
  color: var(--text, #d1d4dc);
  box-shadow: var(--shadow-pop, 0 8px 28px rgba(0, 0, 0, 0.55));
  font-family: inherit;
  font-size: 12px;
}

.quick-interval-popup[hidden] {
  display: none;
}

.quick-interval-popup.is-invalid {
  border-color: var(--bad, #f23645);
  animation: qi-shake 0.28s ease-in-out;
}

.quick-interval-popup.is-error {
  border-color: var(--bad, #f23645);
}

@keyframes qi-shake {
  0%, 100% {
    transform: translateX(0);
  }
  20% {
    transform: translateX(-5px);
  }
  40% {
    transform: translateX(5px);
  }
  60% {
    transform: translateX(-4px);
  }
  80% {
    transform: translateX(4px);
  }
}

.qi-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.qi-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-strong, #f0f3fa);
}

.qi-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.qi-preview {
  font-size: 12px;
  font-weight: 700;
  color: var(--accent-text, #5b9cf6);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.qi-close {
  box-sizing: border-box;
  height: 28px;
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 4px;
  background: var(--surface, #171e28);
  color: var(--text, #d1d4dc);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.qi-close:hover {
  border-color: var(--border-hover, #363a45);
  background: var(--surface-hover, #2a2e39);
}

.qi-close:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}

.qi-input {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  min-height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 4px;
  background: var(--canvas, #131722);
  color: var(--text, #d1d4dc);
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.qi-input:focus,
.qi-input:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
  border-color: var(--accent, #2962ff);
}

.qi-input[aria-invalid="true"] {
  border-color: var(--bad, #f23645);
}

.qi-hint {
  margin-top: 8px;
  min-height: 16px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--muted, #787b86);
  overflow-wrap: anywhere;
}

.quick-interval-popup.is-invalid .qi-hint,
.quick-interval-popup.is-error .qi-hint {
  color: var(--bad, #f23645);
}
`;

const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'url', 'tel', 'email', 'password',
  'number', 'date', 'datetime-local', 'month', 'time', 'week',
]);

const UNIT_LIMITS = {
  s: 59,
  m: 1440,
  h: 24,
  d: 366,
  w: 52,
  M: 12,
};

const TRIGGER_KEY_RE = /^[1-9DdWwMSs]$/;
const DEFAULT_HINT = 'Enter 적용 · Esc 취소';
const INVALID_HINT = '유효하지 않은 주기입니다 (예: 5, 15, 60, 1h, D, W, M)';
const UNSUPPORTED_HINT = '이 차트에서 지원하지 않는 주기입니다 (예: 5, 15, 60, 1h, D, W, M)';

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

function ensureStyle(doc) {
  if (!doc?.head) return null;
  let styleEl = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(STYLE_ATTR, '0');
    styleEl.textContent = QUICK_INTERVAL_CSS;
    doc.head.appendChild(styleEl);
  }
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '0') + 1;
  styleEl.setAttribute(STYLE_ATTR, String(count));
  return styleEl;
}

function releaseStyle(styleEl) {
  if (!styleEl) return;
  const next = Number(styleEl.getAttribute(STYLE_ATTR) || '1') - 1;
  if (next <= 0) {
    if (typeof styleEl.remove === 'function') {
      styleEl.remove();
    } else {
      styleEl.parentNode?.removeChild?.(styleEl);
    }
  } else {
    styleEl.setAttribute(STYLE_ATTR, String(next));
  }
}

function buildCandidates(canonical) {
  const match = /^([1-9]\d*)([smhdwM])$/.exec(canonical);
  if (!match) return [canonical];
  const count = Number(match[1]);
  const unit = match[2];

  if (unit === 's') return [`${count}s`, `${count}S`];
  if (unit === 'm') {
    const out = [`${count}m`];
    if (count % 60 === 0 && count / 60 <= UNIT_LIMITS.h) out.push(`${count / 60}h`);
    return out;
  }
  if (unit === 'h') {
    const out = [`${count}h`, `${count * 60}m`, `${count}H`];
    if (count === 24) out.push('1d', 'D');
    return out;
  }
  if (unit === 'd') {
    return count === 1 ? ['1d', 'D', '1D', 'd'] : [`${count}d`, `${count}D`];
  }
  if (unit === 'w') {
    return count === 1 ? ['1w', 'W', '1W', 'w'] : [`${count}w`, `${count}W`];
  }
  return count === 1 ? ['1M', 'M'] : [`${count}M`];
}

function resolveValidInterval(canonical, validIntervals) {
  if (!validIntervals) return canonical;
  const list = Array.isArray(validIntervals) ? validIntervals : [...validIntervals];
  if (!list.length) return canonical;
  const allowed = new Set(list);
  for (const candidate of buildCandidates(canonical)) {
    if (allowed.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Parses a quick-interval input string into a canonical or allowed interval code.
 */
export function parseQuickInterval(raw, validIntervals = null) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  let canonical = null;
  if (/^[1-9]\d{0,3}$/.test(text)) {
    const minutes = Number(text);
    if (minutes > UNIT_LIMITS.m) return null;
    if (minutes % 60 === 0) {
      canonical = `${minutes / 60}h`;
    } else {
      canonical = `${minutes}m`;
    }
  } else {
    const match = /^([1-9]\d{0,3})?([smhdwMSHDW])$/.exec(text);
    if (!match) return null;
    const rawCount = match[1];
    const rawUnit = match[2];

    if (rawUnit === 'm' && !rawCount) return null;

    const unit = rawUnit === 'M'
      ? 'M'
      : rawUnit.toLowerCase();
    const count = Number(rawCount ?? 1);
    const limit = UNIT_LIMITS[unit];
    if (!limit || count < 1 || count > limit) return null;
    canonical = `${count}${unit}`;
  }

  return resolveValidInterval(canonical, validIntervals);
}

/**
 * Creates a corner quick-interval prompt (TradingView-style numeric/unit shortcut popup).
 */
export function createQuickIntervalPrompt({
  onApplyInterval,
  validIntervals,
  doc: customDoc,
  host: customHost,
} = {}) {
  const doc = customDoc ?? (typeof document !== 'undefined' ? document : null);
  const hostEl = customHost ?? doc?.body ?? null;

  if (!doc || !hostEl) {
    return {
      openWithChar() {},
      handleKeyDown() { return false; },
      isOpen() { return false; },
      close() {},
      destroy() {},
    };
  }

  const styleEl = ensureStyle(doc);
  const popup = doc.createElement('section');
  popup.className = 'quick-interval-popup';
  popup.hidden = true;
  popup.setAttribute('role', 'dialog');
  popup.setAttribute('aria-label', '빠른 주기 변경');
  popup.setAttribute('aria-modal', 'false');
  popup.innerHTML = `
    <div class="qi-header">
      <span class="qi-title">주기 변경</span>
      <div class="qi-header-actions">
        <span class="qi-preview" aria-live="off"></span>
        <button type="button" class="qi-close" aria-label="빠른 주기 창 닫기">닫기</button>
      </div>
    </div>
    <input type="text" class="qi-input" autocomplete="off" spellcheck="false" aria-label="차트 주기 입력" placeholder="5, 15, 60, 1h, D, W, M">
    <div class="qi-hint" role="status" aria-live="polite">${DEFAULT_HINT}</div>
  `;

  const previewEl = popup.querySelector('.qi-preview');
  const closeBtn = popup.querySelector('.qi-close');
  const inputEl = popup.querySelector('.qi-input');
  const hintEl = popup.querySelector('.qi-hint');
  hostEl.appendChild(popup);

  let destroyed = false;
  let shakeTimer = null;
  let previousFocus = null;

  function clearInvalid() {
    if (shakeTimer) {
      clearTimeout(shakeTimer);
      shakeTimer = null;
    }
    popup.classList.remove('is-invalid', 'is-error');
    inputEl?.removeAttribute?.('aria-invalid');
  }

  function updatePreview() {
    const value = inputEl?.value ?? '';
    const parsed = parseQuickInterval(value, validIntervals);
    if (previewEl) previewEl.textContent = parsed ? `→ ${parsed}` : '';
    if (hintEl) {
      hintEl.textContent = parsed
        ? `Enter 적용: ${parsed} · Esc 취소`
        : DEFAULT_HINT;
    }
  }

  function showInvalid(message = INVALID_HINT) {
    clearInvalid();
    popup.classList.add('is-invalid', 'is-error');
    inputEl?.setAttribute?.('aria-invalid', 'true');
    if (hintEl) hintEl.textContent = message;
    shakeTimer = setTimeout(() => {
      popup.classList.remove('is-invalid');
      shakeTimer = null;
    }, 320);
  }

  function close({ restoreFocus = true } = {}) {
    if (destroyed) return;
    const wasOpen = !popup.hidden;
    clearInvalid();
    popup.hidden = true;
    if (inputEl) inputEl.value = '';
    if (previewEl) previewEl.textContent = '';
    if (hintEl) hintEl.textContent = DEFAULT_HINT;
    const prev = previousFocus;
    previousFocus = null;
    if (wasOpen && restoreFocus && prev && typeof prev.focus === 'function' && prev.isConnected !== false) {
      let target = prev;
      if (target.hidden || target.closest?.('[hidden]')) {
        const moreBtn = typeof doc.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
        target = moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : null;
      }
      target?.focus?.();
    }
  }

  function submit() {
    if (destroyed || popup.hidden) return false;
    const rawValue = inputEl?.value ?? '';
    const parsed = parseQuickInterval(rawValue, validIntervals);
    if (!parsed) {
      const syntaxOnly = validIntervals ? parseQuickInterval(rawValue, null) : null;
      showInvalid(syntaxOnly ? UNSUPPORTED_HINT : INVALID_HINT);
      return false;
    }
    close();
    onApplyInterval?.(parsed);
    return true;
  }

  function openWithChar(ch = '') {
    if (destroyed) return;
    if (popup.hidden) {
      const active = doc.activeElement;
      previousFocus = active && active !== inputEl && typeof active.focus === 'function' ? active : null;
    }
    clearInvalid();
    popup.hidden = false;
    const initial = String(ch ?? '');
    if (inputEl) {
      inputEl.value = initial;
      inputEl.focus?.();
      if (typeof inputEl.setSelectionRange === 'function') {
        inputEl.setSelectionRange(initial.length, initial.length);
      }
    }
    updatePreview();
  }

  function isOpen() {
    return !destroyed && !popup.hidden;
  }

  function handleKeyDown(event) {
    if (destroyed || !event) return false;
    if (isOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault?.();
        close();
        return true;
      }
      if (event.key === 'Enter') {
        event.preventDefault?.();
        submit();
        return true;
      }
      return false;
    }

    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.keyCode === 229) {
      return false;
    }
    if (isTextInput(event.target)) return false;
    if (typeof event.key !== 'string' || !TRIGGER_KEY_RE.test(event.key)) return false;

    event.preventDefault?.();
    openWithChar(event.key);
    return true;
  }

  function onInput() {
    clearInvalid();
    updatePreview();
  }

  function onInputKeyDown(event) {
    if (!event || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
    } else if (event.key === 'Enter') {
      event.preventDefault?.();
      event.stopPropagation?.();
      submit();
    }
  }

  function onCloseClick() {
    close();
  }

  function onCloseKeyDown(event) {
    if (!event || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
    }
  }

  closeBtn?.addEventListener?.('click', onCloseClick);
  closeBtn?.addEventListener?.('keydown', onCloseKeyDown);
  inputEl?.addEventListener?.('input', onInput);
  inputEl?.addEventListener?.('keydown', onInputKeyDown);

  function destroy() {
    if (destroyed) return;
    close();
    destroyed = true;
    closeBtn?.removeEventListener?.('click', onCloseClick);
    closeBtn?.removeEventListener?.('keydown', onCloseKeyDown);
    inputEl?.removeEventListener?.('input', onInput);
    inputEl?.removeEventListener?.('keydown', onInputKeyDown);
    if (typeof popup.remove === 'function') {
      popup.remove();
    } else {
      popup.parentNode?.removeChild?.(popup);
    }
    releaseStyle(styleEl);
  }

  return {
    openWithChar,
    handleKeyDown,
    isOpen,
    close,
    destroy,
  };
}
