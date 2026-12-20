/**
 * Normalizes raw errors, stack strings, and English/technical error codes
 * into understandable Korean guidance with clear next actions.
 */

export function formatDurationCompactKo(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalSec = Math.max(1, Math.ceil(n / 1000));
  if (totalSec < 60) return `${totalSec}초`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min}분 ${sec}초` : `${min}분`;
}

export function stripErrorNoise(input) {
  let text = String(input ?? '').trim();
  if (!text || /^\[object [^\]]+\]$/.test(text)) return '';

  // Remove Node/V8 stack frames ("at fn (file:///...)" or "at C:\...")
  text = text.replace(/\r?\n\s*at\s+[\s\S]*$/, '').trim();
  // Keep first meaningful line if multiline trace remains
  if (text.includes('\n')) {
    const first = text.split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
    text = first;
  }
  // Remove leading JS Error type prefixes (including nested prefixes)
  text = text.replace(
    /^(?:(?:Uncaught\s+)?(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|DOMException|AggregateError|Error):\s*)+/i,
    '',
  ).trim();
  // Remove trailing parenthesized file paths / URLs
  text = text.replace(/\s*\((?:file:\/\/\/?|https?:\/\/|[A-Za-z]:\\|\/)[^)]*\)/g, '').trim();

  if (!text || /^\[object [^\]]+\]$/.test(text)) return '';
  return text;
}

function extractWaitMs(error, rawText) {
  if (error && typeof error === 'object') {
    const direct = Number(error.retryAfterMs);
    if (Number.isFinite(direct) && direct > 0) return direct;
  }
  const msMatch = /retryAfterMs\s*[=:]\s*(\d+)/i.exec(rawText);
  if (msMatch) return Number(msMatch[1]);
  const secMatch = /(\d+)\s*(?:초|sec(?:onds?)?|s\b)/i.exec(rawText);
  if (secMatch) return Number(secMatch[1]) * 1000;
  return 0;
}

export function formatUserError(error, fallback = '요청을 처리하지 못했습니다.') {
  if (error === null || error === undefined) return fallback;

  const isObj = typeof error === 'object';
  const code = isObj && typeof error.code === 'string' ? error.code.toUpperCase() : '';
  const name = isObj && typeof error.name === 'string' ? error.name : '';
  const status = isObj && Number.isFinite(Number(error.status)) ? Number(error.status) : 0;

  const rawSource = typeof error === 'string'
    ? error
    : (isObj
      ? (typeof error.message === 'string'
        ? error.message
        : (typeof error.reason === 'string'
          ? error.reason
          : (typeof error.error === 'string' ? error.error : '')))
      : '');

  const cleaned = stripErrorNoise(rawSource);

  // 1. User/caller abort
  if (
    code === 'ABORTED'
    || name === 'AbortError'
    || /^(?:the operation was aborted\.?|aborted)$/i.test(cleaned)
  ) {
    return '요청이 취소되었습니다.';
  }

  // 2. Disk / storage full
  if (
    code === 'ENOSPC'
    || code === 'EDQUOT'
    || code === 'SQLITE_FULL'
    || name === 'QuotaExceededError'
    || name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || /\b(?:ENOSPC|EDQUOT|SQLITE_FULL)\b|no space left on device|database or disk is full|disk quota exceeded|quota\s*exceeded/i.test(cleaned)
  ) {
    return '저장 공간이 부족합니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하거나 디스크 공간을 확보하세요.';
  }

  // 3. Timeout
  const noAnswer = /no answer within\s*(\d+)\s*ms/i.exec(cleaned);
  if (noAnswer) {
    return `응답 시간이 초과되었습니다(${noAnswer[1]}ms). 네트워크 상태를 확인하고 다시 시도하세요.`;
  }
  if (
    name === 'TimeoutError'
    || code === 'ETIMEDOUT'
    || status === 408
    || status === 504
    || /\bETIMEDOUT\b|timed?\s*out|\btimeout\b/i.test(cleaned)
  ) {
    return '응답 시간이 초과되었습니다. 네트워크 상태를 확인하고 잠시 후 다시 시도하세요.';
  }

  // 4. Rate-limit temporary IP ban (418)
  if (
    status === 418
    || /RateLimitBanError|IP\s*ban|\bHTTP\s*418\b|\(418\)/i.test(cleaned)
  ) {
    const waitText = formatDurationCompactKo(extractWaitMs(error, cleaned));
    return waitText
      ? `거래소 요청 제한으로 일시 차단되었습니다(${waitText} 후 해제). 잠시 기다린 뒤 다시 시도하세요.`
      : '거래소 요청 제한으로 일시 차단되었습니다. 몇 분 후 다시 시도하세요.';
  }

  // 5. Rate-limit wait (429 / too many requests)
  if (
    status === 429
    || /rate[\s_-]*limit(?:\s*exceeded)?|too\s*many\s*requests|\bHTTP\s*429\b|\(429\)/i.test(cleaned)
  ) {
    if (/[가-힣]/.test(cleaned) && !/rate\s*limit\s*exceeded|too\s*many/i.test(cleaned)) {
      return cleaned.replace(/\bHTTP\s*429\s*/gi, '').replace(/\s{2,}/g, ' ').trim();
    }
    const waitText = formatDurationCompactKo(extractWaitMs(error, cleaned));
    return waitText
      ? `요청 한도에 도달해 잠시 대기 중입니다(약 ${waitText} 후 자동 재시도).`
      : '요청 한도에 도달했습니다. 잠시 기다리면 자동으로 다시 시도합니다.';
  }

  // 6. Auth / permission / safeStorage
  if (/safeStorage/i.test(cleaned) && /unavailable/i.test(cleaned)) {
    return 'OS 암호화 저장소를 사용할 수 없습니다. 데스크톱 앱 또는 설정 > API 키 상태를 확인하세요.';
  }
  if (
    status === 401
    || status === 403
    || (!/[가-힣]/.test(cleaned) && /\b(?:unauthorized|forbidden|invalid.*api.?key|not licensed|entitlement|subscription)\b/i.test(cleaned))
  ) {
    if (/[가-힣]/.test(cleaned)) return cleaned;
    return '인증 또는 접근 권한이 없습니다. 설정 > API 키와 구독 등급을 확인하세요.';
  }

  // 7. Network disconnect / socket closed
  if (
    code === 'ENOTFOUND'
    || code === 'ECONNREFUSED'
    || code === 'ECONNRESET'
    || code === 'ECONNABORTED'
    || code === 'EAI_AGAIN'
    || code === 'EHOSTUNREACH'
    || code === 'ENETUNREACH'
    || /\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ECONNABORTED|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|ERR_CONNECTION_REFUSED|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_NAME_NOT_RESOLVED)\b|fetch failed|failed to fetch|network\s*error|networkerror|load failed|socket hang up/i.test(cleaned)
    || /^closed(?::\d+)?$/i.test(cleaned)
    || /^unavailable$/i.test(cleaned)
  ) {
    return '네트워크 또는 시세 연결이 끊어졌습니다. 인터넷 연결을 확인하고 잠시 후 다시 시도하세요.';
  }

  // 7b. Not found / invalid symbol (404)
  if (
    status === 404
    || (!/[가-힣]/.test(cleaned) && (/\bHTTP\s*404\b|\(404\)|\bnot\s*found\b|invalid\s+symbol/i.test(cleaned)))
  ) {
    if (/[가-힣]/.test(cleaned)) return cleaned;
    return '요청한 종목 또는 데이터를 찾을 수 없습니다. 종목 코드와 시장을 확인하세요.';
  }

  // 8. HTTP 5xx
  if (
    (status >= 500 && status <= 599)
    || /\bHTTP\s*5\d{2}\b|\(5\d{2}\)|bad gateway|service unavailable|gateway timeout|internal server error/i.test(cleaned)
  ) {
    if (/[가-힣]/.test(cleaned)) {
      return cleaned.replace(/\bHTTP\s*5\d{2}\s*/gi, '').replace(/\s{2,}/g, ' ').trim();
    }
    return '거래소 응답이 일시적으로 원활하지 않습니다. 잠시 후 다시 시도하세요.';
  }

  // 9. Local file / DB / JSON parse errors
  if (/\b(?:ENOENT|EACCES|EPERM|EBUSY|EROFS|SQLITE_BUSY|SQLITE_CORRUPT|SQLITE_READONLY)\b/i.test(cleaned)) {
    return '로컬 데이터 파일에 접근할 수 없거나 사용 중입니다. 설정에서 데이터 폴더와 권한을 확인하세요.';
  }
  if (/Unexpected token .* in JSON|JSON\.parse|is not valid JSON/i.test(cleaned)) {
    return '데이터 형식을 읽지 못했습니다. 다시 시도하거나 문제가 계속되면 엔진을 다시 시작하세요.';
  }

  // 10. Clean Korean text passes through; raw English/empty uses fallback
  if (cleaned && /[가-힣]/.test(cleaned)) {
    return cleaned;
  }

  if (code === 'UNAVAILABLE') {
    return '시세 엔진에 연결할 수 없습니다. 상단 배너의 "엔진 다시 시작"을 눌러 복구하세요.';
  }

  return fallback;
}
