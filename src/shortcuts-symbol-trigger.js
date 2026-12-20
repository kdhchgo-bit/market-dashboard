export const DEFAULT_RESERVED_CHARS = new Set(['D', 'W', 'M', 'S']);

const SINGLE_ALPHA_RE = /^[A-Za-z]$/;
const KEY_CODE_RE = /^Key([A-Z])$/;

function normalizeReservedChars(reservedChars) {
  if (reservedChars === undefined) {
    return DEFAULT_RESERVED_CHARS;
  }
  if (!reservedChars) {
    return new Set();
  }
  const set = new Set();
  for (const item of reservedChars) {
    if (typeof item === 'string' && SINGLE_ALPHA_RE.test(item)) {
      set.add(item.toUpperCase());
    }
  }
  return set;
}

/**
 * 차트 위에서 영문자 입력 시 종목 검색 모달을 여는 트리거 문자를 추출한다.
 * @param {KeyboardEvent|object|null|undefined} event
 * @param {object} [options]
 * @param {boolean} [options.isTextInput]
 * @param {boolean} [options.isModalOpen]
 * @param {boolean} [options.isQuickIntervalOpen]
 * @param {Iterable<string>|null} [options.reservedChars]
 * @returns {string|null} 대문자 1글자('A'~'Z') 또는 null
 */
export function extractSymbolSearchChar(event, options = {}) {
  if (!event || typeof event !== 'object') return null;

  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.isComposing ||
    event.keyCode === 229
  ) {
    return null;
  }

  const {
    isTextInput = false,
    isModalOpen = false,
    isQuickIntervalOpen = false,
    reservedChars,
  } = options || {};

  if (isTextInput || isModalOpen || isQuickIntervalOpen) {
    return null;
  }

  let ch = null;
  if (typeof event.key === 'string' && SINGLE_ALPHA_RE.test(event.key)) {
    ch = event.key.toUpperCase();
  } else if (typeof event.code === 'string') {
    const match = KEY_CODE_RE.exec(event.code);
    if (match) {
      ch = match[1];
    }
  }

  if (!ch) return null;

  const reserved = normalizeReservedChars(reservedChars);
  if (reserved.has(ch)) {
    return null;
  }

  return ch;
}
