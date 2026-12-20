/**
 * DOM-independent keyboard shortcut manager for MarketDesk.
 * Supports event.code-based matching (IME/Korean layout safe),
 * modifier hold states (Control magnet / Shift snap),
 * input/modal/IME guards, and MarketDesk reserved shortcut priority.
 */

const CODE_TO_KEY = {
  Space: 'Space',
  Escape: 'Escape',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Delete: 'Delete',
  Backspace: 'Backspace',
  Tab: 'Tab',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Minus: '-',
  NumpadSubtract: '-',
  Equal: '=',
  NumpadAdd: '+',
  Slash: '/',
  NumpadDivide: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  NumpadMultiply: '*',
  NumpadDecimal: '.',
};

for (let i = 0; i <= 9; i += 1) {
  CODE_TO_KEY[`Digit${i}`] = String(i);
  CODE_TO_KEY[`Numpad${i}`] = String(i);
}
for (let c = 65; c <= 90; c += 1) {
  const ch = String.fromCharCode(c);
  CODE_TO_KEY[`Key${ch}`] = ch.toLowerCase();
}
for (let f = 1; f <= 12; f += 1) {
  CODE_TO_KEY[`F${f}`] = `F${f}`;
}

// event.code가 비어 있는 합성/VDI/가속기 이벤트 대비: 한글 2벌식 자모는
// 쿼티 문자와 같은 물리 키를 공유하므로 key만으로 복원한다.
const KOREAN_JAMO_TO_KEY = new Map(Object.entries({
  'ㅂ': 'q', 'ㅈ': 'w', 'ㄷ': 'e', 'ㄱ': 'r', 'ㅅ': 't',
  'ㅛ': 'y', 'ㅕ': 'u', 'ㅑ': 'i', 'ㅐ': 'o', 'ㅔ': 'p',
  'ㅁ': 'a', 'ㄴ': 's', 'ㅇ': 'd', 'ㄹ': 'f', 'ㅎ': 'g',
  'ㅗ': 'h', 'ㅓ': 'j', 'ㅏ': 'k', 'ㅣ': 'l',
  'ㅋ': 'z', 'ㅌ': 'x', 'ㅊ': 'c', 'ㅍ': 'v', 'ㅠ': 'b', 'ㅜ': 'n', 'ㅡ': 'm',
  'ㅃ': 'q', 'ㅉ': 'w', 'ㄸ': 'e', 'ㄲ': 'r', 'ㅆ': 't', 'ㅒ': 'o', 'ㅖ': 'p',
}));

const MODIFIER_CODES = new Map([
  ['ControlLeft', 'Control'],
  ['ControlRight', 'Control'],
  ['ShiftLeft', 'Shift'],
  ['ShiftRight', 'Shift'],
  ['AltLeft', 'Alt'],
  ['AltRight', 'Alt'],
  ['MetaLeft', 'Meta'],
  ['MetaRight', 'Meta'],
]);

const MODIFIER_KEYS = new Map([
  ['Control', 'Control'],
  ['Ctrl', 'Control'],
  ['Shift', 'Shift'],
  ['Alt', 'Alt'],
  ['Meta', 'Meta'],
]);

const HOLD_ACTIONS = new Map([
  ['Control', 'hold.magnet'],
  ['Meta', 'hold.magnet'],
  ['Shift', 'hold.snap'],
]);

const SPECIAL_KEY_ALIASES = new Map([
  ['esc', 'Escape'],
  ['escape', 'Escape'],
  ['del', 'Delete'],
  ['delete', 'Delete'],
  ['backspace', 'Backspace'],
  ['enter', 'Enter'],
  ['return', 'Enter'],
  ['space', 'Space'],
  [' ', 'Space'],
  ['arrowup', 'ArrowUp'],
  ['up', 'ArrowUp'],
  ['arrowdown', 'ArrowDown'],
  ['down', 'ArrowDown'],
  ['arrowleft', 'ArrowLeft'],
  ['left', 'ArrowLeft'],
  ['arrowright', 'ArrowRight'],
  ['right', 'ArrowRight'],
  ['tab', 'Tab'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['plus', '+'],
  ['minus', '-'],
]);

function normalizeMainKeyToken(token) {
  if (!token) return '';
  const trimmed = String(token).trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (SPECIAL_KEY_ALIASES.has(lower)) {
    return SPECIAL_KEY_ALIASES.get(lower);
  }
  if (/^f([1-9]|1[0-2])$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (trimmed.length === 1) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

/**
 * Parse a shortcut string such as "Ctrl+Shift+Z", "Alt+T", "+", "?", "ArrowLeft".
 */
export function parseShortcut(shortcutStr) {
  const raw = String(shortcutStr ?? '').trim();
  const state = {
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    key: '',
  };
  if (!raw) return state;

  // Handle standalone "+" or combinations ending with "++" (e.g. "Ctrl++")
  let working = raw;
  let trailingPlus = false;
  if (working === '+') {
    state.key = '+';
    return state;
  }
  if (working.endsWith('++')) {
    trailingPlus = true;
    working = working.slice(0, -2);
  }

  const parts = working
    .split('+')
    .map(p => p.trim())
    .filter(Boolean);

  if (trailingPlus) {
    parts.push('+');
  }

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    const lower = part.toLowerCase();
    const isLast = i === parts.length - 1;

    if (!isLast || ['ctrl', 'control', 'alt', 'shift', 'meta', 'cmd', 'command'].includes(lower)) {
      if (lower === 'ctrl' || lower === 'control') {
        state.ctrl = true;
        continue;
      }
      if (lower === 'alt' || lower === 'option') {
        state.alt = true;
        continue;
      }
      if (lower === 'shift') {
        state.shift = true;
        continue;
      }
      if (lower === 'meta' || lower === 'cmd' || lower === 'command') {
        state.meta = true;
        continue;
      }
    }

    state.key = normalizeMainKeyToken(part);
  }

  // "?" is produced via Shift + Slash on standard keyboards
  if (state.key === '?') {
    state.shift = true;
  }

  return state;
}

/**
 * Format parsed shortcut into a canonical signature string for matching.
 */
export function formatShortcutSignature(parsed) {
  const mods = [];
  if (parsed.ctrl) mods.push('Ctrl');
  if (parsed.alt) mods.push('Alt');
  if (parsed.shift) mods.push('Shift');
  if (parsed.meta) mods.push('Meta');
  if (parsed.key) mods.push(parsed.key);
  return mods.join('+');
}

/**
 * Extract normalized key info from a KeyboardEvent-like object.
 * Uses event.code first so Korean/IME layout still maps KeyT -> 't', Digit5 -> '5', etc.
 */
export function normalizeKeyEvent(event) {
  if (!event) return null;

  const ctrl = Boolean(event.ctrlKey);
  const alt = Boolean(event.altKey);
  const shift = Boolean(event.shiftKey);
  const meta = Boolean(event.metaKey);

  let key = '';
  const code = typeof event.code === 'string' ? event.code : '';
  if (code && Object.prototype.hasOwnProperty.call(CODE_TO_KEY, code)) {
    key = CODE_TO_KEY[code];
    // Shifted symbol mapping via physical key code (IME safe)
    if (shift) {
      if (code === 'Slash') key = '?';
      else if (code === 'Equal') key = '+';
    }
  } else if (typeof event.key === 'string' && event.key !== 'Process' && event.key !== 'Unidentified') {
    const base = normalizeMainKeyToken(event.key);
    key = KOREAN_JAMO_TO_KEY.get(base) ?? base;
  }

  if (!key) return null;

  const parsed = { ctrl, alt, shift, meta, key };
  return {
    ...parsed,
    signature: formatShortcutSignature(parsed),
  };
}

function getAlternativeSignatures(event, normalized) {
  const sigs = [];
  // Support shifted Equal ("+" with Shift) matching "+" binding written without Shift first
  if (event?.code === 'Equal' && normalized.key === '+' && normalized.shift) {
    sigs.push(formatShortcutSignature({ ...normalized, shift: false, key: '+' }));
    sigs.push(normalized.signature);
    return sigs;
  }
  sigs.push(normalized.signature);
  // Support NumpadAdd ("+" without Shift) matching "+" binding
  if (normalized.key === '+' && !normalized.shift) {
    sigs.push(formatShortcutSignature({ ...normalized, shift: true, key: '+' }));
  }
  // Support shifted "+" matching "+" binding written without Shift
  if (normalized.key === '+' && normalized.shift) {
    sigs.push(formatShortcutSignature({ ...normalized, shift: false, key: '+' }));
  }
  // Support "?" written with or without explicit Shift
  if (normalized.key === '?' && normalized.shift) {
    sigs.push(formatShortcutSignature({ ...normalized, shift: false, key: '?' }));
  }
  // If event.code wasn't present or key was '?' directly
  if (event?.key === '?' && normalized.key !== '?') {
    sigs.push(formatShortcutSignature({ ...normalized, shift: true, key: '?' }));
  }
  // Support macOS Cmd (Meta) as equivalent to Ctrl for Ctrl+* bindings
  if (normalized.meta && !normalized.ctrl) {
    const ctrlEquiv = formatShortcutSignature({ ...normalized, ctrl: true, meta: false });
    if (!sigs.includes(ctrlEquiv)) sigs.push(ctrlEquiv);
    if (normalized.key === '+' && !normalized.shift) {
      const ctrlShiftPlus = formatShortcutSignature({ ...normalized, ctrl: true, meta: false, shift: true, key: '+' });
      if (!sigs.includes(ctrlShiftPlus)) sigs.push(ctrlShiftPlus);
    }
  }
  return sigs;
}

export const RESERVED_MARKETDESK_BINDINGS = Object.freeze([
  {
    key: 'Ctrl+K',
    action: 'symbol.search',
    description: '종목 검색 열기',
    category: 'marketdesk',
    reserved: true,
  },
  {
    key: 'Ctrl+1',
    action: 'layout.preset1x1',
    description: '1x1 차트 레이아웃',
    category: 'layout',
    reserved: true,
  },
  {
    key: 'Ctrl+2',
    action: 'layout.preset1x2',
    description: '1x2 차트 레이아웃',
    category: 'layout',
    reserved: true,
  },
  {
    key: 'Ctrl+4',
    action: 'layout.preset2x2',
    description: '2x2 차트 레이아웃',
    category: 'layout',
    reserved: true,
  },
  {
    key: 'Ctrl+B',
    action: 'panel.toggleRight',
    description: '우측 패널 토글',
    category: 'panel',
    reserved: true,
  },
  {
    key: 'Ctrl+J',
    action: 'panel.toggleBottom',
    description: '하단 패널 토글',
    category: 'panel',
    reserved: true,
  },
  {
    key: 'Ctrl+S',
    action: 'workspace.save',
    description: '워크스페이스 저장',
    category: 'workspace',
    reserved: true,
  },
  {
    key: 'F11',
    action: 'window.fullscreen',
    description: '전체화면 전환',
    category: 'workspace',
    reserved: true,
  },
  {
    key: 'Escape',
    action: 'tool.cursor',
    description: '기본 커서로 복귀 (모달/드로잉 도구 취소)',
    category: 'drawing',
    reserved: true,
    allowInTextInput: true,
    allowInModal: true,
  },
  {
    key: '?',
    action: 'panel.shortcuts',
    description: '단축키 도움말 열기',
    category: 'panel',
    reserved: true,
  },
]);

export const TRADINGVIEW_DEFAULT_BINDINGS = Object.freeze([
  // 3.1 chart.*
  { key: '+', action: 'chart.zoomTimeIn', description: '시간축 확대', category: 'chart' },
  { key: '=', action: 'chart.zoomTimeIn', description: '시간축 확대', category: 'chart' },
  { key: '-', action: 'chart.zoomTimeOut', description: '시간축 축소', category: 'chart' },
  { key: 'Shift++', action: 'chart.zoomPriceIn', description: '가격축 확대', category: 'chart' },
  { key: 'Shift+-', action: 'chart.zoomPriceOut', description: '가격축 축소', category: 'chart' },
  { key: 'ArrowLeft', action: 'chart.panLeft', description: '과거 봉 방향 5봉 이동', category: 'chart' },
  { key: 'ArrowRight', action: 'chart.panRight', description: '최신 봉 방향 5봉 이동', category: 'chart' },
  { key: 'ArrowUp', action: 'chart.panUp', description: '가격축 위로 10% 이동', category: 'chart' },
  { key: 'ArrowDown', action: 'chart.panDown', description: '가격축 아래로 10% 이동', category: 'chart' },
  { key: 'End', action: 'chart.scrollToLatest', description: '최신 봉으로 즉시 이동', category: 'chart' },
  { key: 'Space', action: 'chart.scrollToLatest', description: '최신 봉으로 즉시 이동', category: 'chart' },
  { key: 'Ctrl+Z', action: 'chart.undo', description: '실행 취소', category: 'chart' },
  { key: 'Ctrl+Y', action: 'chart.redo', description: '다시 실행', category: 'chart' },
  { key: 'Ctrl+Shift+Z', action: 'chart.redo', description: '다시 실행', category: 'chart' },
  { key: 'Alt+Shift+S', action: 'chart.screenshot', description: 'PNG 스크린샷 저장', category: 'chart' },

  // 3.2 scale.*
  { key: 'Alt+A', action: 'scale.toggleAuto', description: '가격축 자동 스케일 토글', category: 'scale' },
  { key: 'Alt+L', action: 'scale.toggleLog', description: '로그 스케일 토글', category: 'scale' },
  { key: 'Alt+P', action: 'scale.togglePercent', description: '퍼센트(%) 스케일 토글', category: 'scale' },
  { key: 'Alt+I', action: 'scale.invert', description: '가격축 상하 반전 토글', category: 'scale' },
  { key: 'Home', action: 'scale.reset', description: '차트 뷰 초기화', category: 'scale' },
  { key: '0', action: 'scale.reset', description: '차트 뷰 초기화', category: 'scale' },
  { key: 'Alt+R', action: 'scale.reset', description: '시간축·자동 스케일 초기화', category: 'scale' },
  { key: 'Alt+0', action: 'scale.reset', description: '시간축·자동 스케일 초기화', category: 'scale' },

  // 3.3 tool.*
  { key: 'Alt+T', action: 'tool.trendLine', description: '추세선', category: 'drawing' },
  { key: 'Alt+H', action: 'tool.horizontalLine', description: '수평선', category: 'drawing' },
  { key: 'Alt+J', action: 'tool.horizontalRay', description: '수평 반직선', category: 'drawing' },
  { key: 'Alt+V', action: 'tool.verticalLine', description: '수직선', category: 'drawing' },
  { key: 'Alt+C', action: 'tool.crossLine', description: '십자선', category: 'drawing' },
  { key: 'Alt+F', action: 'tool.fibRetracement', description: '피보나치 되돌림', category: 'drawing' },
  { key: 'Alt+B', action: 'tool.rectangle', description: '사각형', category: 'drawing' },
  { key: 'Alt+X', action: 'tool.text', description: '텍스트', category: 'drawing' },
  { key: 'Alt+D', action: 'tool.brush', description: '브러시(자유곡선)', category: 'drawing' },
  { key: 'Alt+M', action: 'tool.toggleMagnet', description: '자석 모드 순환', category: 'drawing' },
  { key: 'Alt+E', action: 'tool.eraser', description: '지우개 모드 토글', category: 'drawing' },
  { key: 'Alt+Shift+R', action: 'tool.rectangle', description: '사각형 (TradingView)', category: 'drawing' },
  { key: 'Alt+Shift+L', action: 'tool.extendedLine', description: '연장선', category: 'drawing' },
  { key: 'Alt+Shift+M', action: 'tool.measure', description: '측정 도구', category: 'drawing' },
  { key: 'Delete', action: 'tool.deleteSelected', description: '선택 작도 삭제', category: 'drawing' },
  { key: 'Backspace', action: 'tool.deleteSelected', description: '선택 작도 삭제', category: 'drawing' },

  // 3.4 interval.*
  { key: '1', action: 'interval.1m', description: '1분봉', category: 'timeframe' },
  { key: '2', action: 'interval.5m', description: '5분봉', category: 'timeframe' },
  { key: '3', action: 'interval.15m', description: '15분봉', category: 'timeframe' },
  { key: '4', action: 'interval.1h', description: '1시간봉', category: 'timeframe' },
  { key: '5', action: 'interval.4h', description: '4시간봉', category: 'timeframe' },
  { key: '6', action: 'interval.1d', description: '일봉', category: 'timeframe' },
  { key: '7', action: 'interval.1w', description: '주봉', category: 'timeframe' },

  // 3.5 overlay.*
  { key: 'Alt+Shift+F', action: 'overlay.toggleFootprint', description: '활성 셀 풋프린트 토글', category: 'panel' },
  { key: 'Alt+Shift+T', action: 'overlay.toggleTpo', description: '활성 셀 TPO 토글', category: 'panel' },
  { key: 'Alt+Shift+H', action: 'overlay.toggleHeatmap', description: '활성 셀 히트맵 토글', category: 'panel' },
]);

export const DEFAULT_SHORTCUT_BINDINGS = Object.freeze([
  ...RESERVED_MARKETDESK_BINDINGS,
  ...TRADINGVIEW_DEFAULT_BINDINGS,
]);

function isImeComposing(event) {
  return Boolean(event?.isComposing || event?.keyCode === 229);
}

function resolveModifierName(event) {
  if (event?.code && MODIFIER_CODES.has(event.code)) {
    return MODIFIER_CODES.get(event.code);
  }
  if (event?.key && MODIFIER_KEYS.has(event.key)) {
    return MODIFIER_KEYS.get(event.key);
  }
  return null;
}

function buildBindingRegistry(customBindings) {
  const bySignature = new Map();
  const reservedSignatures = new Set();
  const entries = [];

  const register = (item, allowOverrideReserved = false) => {
    if (!item || !item.key || !item.action) return;
    const parsed = parseShortcut(item.key);
    if (!parsed.key) return;
    const signature = formatShortcutSignature(parsed);

    if (reservedSignatures.has(signature) && !allowOverrideReserved) {
      return;
    }

    const entry = {
      key: item.key,
      signature,
      action: item.action,
      description: item.description ?? '',
      category: item.category ?? 'custom',
      reserved: Boolean(item.reserved),
      allowInTextInput: Boolean(item.allowInTextInput),
      allowInModal: Boolean(item.allowInModal),
    };

    if (entry.reserved) {
      reservedSignatures.add(signature);
    }

    const existingIdx = entries.findIndex(e => e.signature === signature);
    if (existingIdx >= 0) {
      entries[existingIdx] = entry;
    } else {
      entries.push(entry);
    }
    bySignature.set(signature, entry);
  };

  for (const reserved of RESERVED_MARKETDESK_BINDINGS) {
    register(reserved, true);
  }

  const sourceList = Array.isArray(customBindings) ? customBindings : TRADINGVIEW_DEFAULT_BINDINGS;
  for (const item of sourceList) {
    register(item, false);
  }

  return { bySignature, entries };
}

function isTextInputElement(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable]:not([contenteditable="false"])')) {
    return true;
  }
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
    return true;
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function defaultIsTextInput(targetOrEvent) {
  const target = targetOrEvent && typeof targetOrEvent === 'object' && 'target' in targetOrEvent && targetOrEvent.target
    ? targetOrEvent.target
    : targetOrEvent;
  if (isTextInputElement(target)) return true;
  const doc = target?.ownerDocument;
  if (doc && (target === doc.body || target === doc.documentElement) && doc.activeElement && doc.activeElement !== target) {
    return isTextInputElement(doc.activeElement);
  }
  return false;
}

/**
 * Create a DOM-independent shortcut manager.
 */
export function createShortcutManager({
  actions = {},
  isTextInput = defaultIsTextInput,
  isModalOpen = () => false,
  bindings = null,
  onHoldChange = null,
  enabled: initialEnabled = true,
  target = typeof document !== 'undefined' ? document : null,
  useCapture = false,
} = {}) {
  let enabled = Boolean(initialEnabled);
  let attached = false;
  const capture = Boolean(useCapture);
  const heldKeys = new Set();
  const { bySignature, entries } = buildBindingRegistry(bindings);

  function notifyHold(modKey, active) {
    const holdAction = HOLD_ACTIONS.get(modKey);
    const snapshot = Array.from(heldKeys);
    if (holdAction && typeof actions[holdAction] === 'function') {
      actions[holdAction](active, snapshot);
    }
    if (typeof onHoldChange === 'function') {
      onHoldChange({
        key: modKey,
        action: holdAction ?? null,
        active,
        heldKeys: snapshot,
      });
    }
  }

  function releaseAllHeldKeys() {
    if (heldKeys.size === 0) return;
    const toRelease = Array.from(heldKeys);
    for (const modKey of toRelease) {
      heldKeys.delete(modKey);
      notifyHold(modKey, false);
    }
  }

  function handleKeyDown(event) {
    if (!event || !enabled) return false;
    if (event.defaultPrevented) return false;
    if (isImeComposing(event)) return false;

    const modKey = resolveModifierName(event);
    if (modKey) {
      if (isTextInput(event) || isModalOpen(event)) {
        return false;
      }
      if (!event.repeat && !heldKeys.has(modKey)) {
        heldKeys.add(modKey);
        notifyHold(modKey, true);
      }
      return false;
    }

    const normalized = normalizeKeyEvent(event);
    if (!normalized) return false;

    const candidates = getAlternativeSignatures(event, normalized);
    let matched = null;
    for (const sig of candidates) {
      if (bySignature.has(sig)) {
        matched = bySignature.get(sig);
        break;
      }
    }
    if (!matched) return false;

    if (isTextInput(event) && !matched.allowInTextInput) {
      return false;
    }
    if (isModalOpen(event) && !matched.allowInModal) {
      return false;
    }

    const handler = actions[matched.action];
    if (typeof handler !== 'function') {
      return false;
    }

    const result = handler(event, matched);
    if (result === false) {
      return false;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    return true;
  }

  function handleKeyUp(event) {
    if (!event) return false;
    const modKey = resolveModifierName(event);
    if (!modKey) return false;
    if (!heldKeys.has(modKey)) return false;
    heldKeys.delete(modKey);
    notifyHold(modKey, false);
    return true;
  }

  function handleWindowBlur() {
    releaseAllHeldKeys();
  }

  function handleVisibilityChange() {
    if (target?.hidden || target?.visibilityState === 'hidden') {
      releaseAllHeldKeys();
    }
  }

  function resolveBlurTarget() {
    if (!target) return null;
    if (target.defaultView && typeof target.defaultView.addEventListener === 'function') {
      return target.defaultView;
    }
    if (typeof target.addEventListener === 'function' && !target.ownerDocument && typeof window !== 'undefined' && target === window) {
      return target;
    }
    return typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null;
  }

  let blurTarget = null;

  function attach() {
    if (attached || !target || typeof target.addEventListener !== 'function') return;
    target.addEventListener('keydown', handleKeyDown, capture);
    target.addEventListener('keyup', handleKeyUp, capture);
    if ('visibilityState' in target || 'hidden' in target) {
      target.addEventListener('visibilitychange', handleVisibilityChange);
    }
    blurTarget = resolveBlurTarget();
    blurTarget?.addEventListener?.('blur', handleWindowBlur);
    attached = true;
  }

  function detach() {
    if (!attached || !target || typeof target.removeEventListener !== 'function') {
      attached = false;
      return;
    }
    target.removeEventListener('keydown', handleKeyDown, capture);
    target.removeEventListener('keyup', handleKeyUp, capture);
    if ('visibilityState' in target || 'hidden' in target) {
      target.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    blurTarget?.removeEventListener?.('blur', handleWindowBlur);
    blurTarget = null;
    attached = false;
  }

  function trigger(actionName, ...args) {
    const handler = actions[actionName];
    if (typeof handler !== 'function') return false;
    return handler(...args) !== false;
  }

  function list() {
    return entries.map(({ signature: _sig, ...rest }) => ({ ...rest }));
  }

  function getBindings() {
    return entries.map(entry => ({
      combo: entry.key,
      action: entry.action,
      category: entry.category,
      label: entry.description,
      ownedBy: entry.reserved ? 'desk' : 'shortcuts',
    }));
  }

  function setEnabled(nextEnabled) {
    const next = Boolean(nextEnabled);
    if (enabled === next) return;
    enabled = next;
    if (!enabled) {
      releaseAllHeldKeys();
    }
  }

  function isEnabled() {
    return enabled;
  }

  function getHeldKeys() {
    return Array.from(heldKeys);
  }

  function destroy() {
    detach();
    enabled = false;
    releaseAllHeldKeys();
  }

  return {
    attach,
    detach,
    handleKeyDown,
    handleKeyUp,
    trigger,
    list,
    getBindings,
    setEnabled,
    isEnabled,
    getHeldKeys,
    destroy,
  };
}

export default createShortcutManager;
