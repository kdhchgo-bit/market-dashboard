export const MAX_JOURNAL_SYMBOL_LENGTH = 30;
export const MAX_JOURNAL_REASONS_COUNT = 10;
export const MAX_JOURNAL_REASON_LENGTH = 500;
export const MAX_JOURNAL_INVALIDATION_LENGTH = 2000;
export const MAX_JOURNAL_PAYLOAD_BYTES = 16 * 1024;

function journalValidationError(message) {
  const err = new Error(message);
  err.code = 'INVALID_ARGUMENT';
  err.status = 400;
  return err;
}

/**
 * Whitelist and enforce size/length bounds on a journal.append entry at the app/server boundary.
 * @param {unknown} rawEntry
 * @returns {Record<string, unknown>}
 */
export function sanitizeJournalEntry(rawEntry) {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
    throw journalValidationError('저널 항목은 객체여야 합니다.');
  }

  let serialized;
  try {
    serialized = JSON.stringify(rawEntry);
  } catch {
    throw journalValidationError('저널 항목을 JSON으로 직렬화할 수 없습니다.');
  }
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_JOURNAL_PAYLOAD_BYTES) {
    throw journalValidationError(`저널 항목 크기는 ${MAX_JOURNAL_PAYLOAD_BYTES}바이트 이하여야 합니다.`);
  }

  if (typeof rawEntry.symbol !== 'string') {
    throw journalValidationError('symbol은 비어 있지 않은 문자열이어야 합니다.');
  }
  const symbol = rawEntry.symbol.trim();
  if (!symbol || symbol.length > MAX_JOURNAL_SYMBOL_LENGTH) {
    throw journalValidationError(`symbol은 1~${MAX_JOURNAL_SYMBOL_LENGTH}자여야 합니다.`);
  }

  if (!Array.isArray(rawEntry.reasons) || rawEntry.reasons.length === 0 || rawEntry.reasons.length > MAX_JOURNAL_REASONS_COUNT) {
    throw journalValidationError(`reasons는 1~${MAX_JOURNAL_REASONS_COUNT}개의 문자열 배열이어야 합니다.`);
  }
  const reasons = [];
  for (const reason of rawEntry.reasons) {
    if (typeof reason !== 'string') {
      throw journalValidationError('reasons의 각 항목은 문자열이어야 합니다.');
    }
    const trimmed = reason.trim();
    if (!trimmed || trimmed.length > MAX_JOURNAL_REASON_LENGTH) {
      throw journalValidationError(`reasons의 각 항목은 1~${MAX_JOURNAL_REASON_LENGTH}자여야 합니다.`);
    }
    reasons.push(trimmed);
  }

  if (typeof rawEntry.invalidation !== 'string' || rawEntry.invalidation.length > MAX_JOURNAL_INVALIDATION_LENGTH) {
    throw journalValidationError(`invalidation은 ${MAX_JOURNAL_INVALIDATION_LENGTH}자 이하의 문자열이어야 합니다.`);
  }

  const dq = rawEntry.data_quality;
  const dataQuality = dq && typeof dq === 'object' && !Array.isArray(dq)
    ? { mode: dq.mode }
    : dq;

  const sanitized = {
    symbol,
    view: rawEntry.view,
    side: rawEntry.side,
    reasons,
    invalidation: rawEntry.invalidation,
    confidence: rawEntry.confidence,
    data_quality: dataQuality,
  };
  if (rawEntry.t !== undefined && rawEntry.t !== null) {
    sanitized.t = rawEntry.t;
  }

  if (Buffer.byteLength(JSON.stringify(sanitized), 'utf8') > MAX_JOURNAL_PAYLOAD_BYTES) {
    throw journalValidationError(`저널 항목 크기는 ${MAX_JOURNAL_PAYLOAD_BYTES}바이트 이하여야 합니다.`);
  }

  return sanitized;
}
