import { stripErrorNoise } from './error-format.js';
import { isQuotaExceededError } from './storage-quota.js';

// 작업공간 저장 오류를 한국어 안내로 바꾼다.
export function formatWorkspaceStorageError(error, fallback = '작업공간을 저장하지 못했습니다.') {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : '';
  const name = typeof error?.name === 'string' ? error.name : '';
  const raw = typeof error === 'string'
    ? error.trim()
    : typeof error?.message === 'string'
      ? error.message.trim()
      : '';
  const cleaned = stripErrorNoise(raw);
  if (
    isQuotaExceededError(error)
    || code === 'ENOSPC'
    || code === 'EDQUOT'
    || code === 'SQLITE_FULL'
    || /quotaexceeded|quota\s+exceeded|exceeded.*quota|enospc|edquot|no space left/i.test(cleaned)
  ) {
    return '저장 공간이 부족해 작업공간을 저장하지 못했습니다. 설정 > 저장 용량 관리에서 오래된 캐시를 정리하거나 디스크 공간을 확보하세요.';
  }
  if (name === 'TimeoutError' || code === 'ETIMEDOUT') {
    return '작업공간 저장소 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.';
  }
  if (!cleaned) return fallback;
  const noAnswer = /no answer within\s*(\d+)\s*ms/i.exec(cleaned);
  if (noAnswer) {
    return `작업공간 저장소 응답 시간이 초과되었습니다(${noAnswer[1]}ms). 잠시 후 다시 시도하거나 앱을 다시 시작해 주세요.`;
  }
  if (/timed?\s*out/i.test(cleaned)) {
    return '작업공간 저장소 응답 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.';
  }
  if (/storage.*closed|database.*closed|indexeddb/i.test(cleaned)) {
    return '작업공간 저장소 연결이 닫혔습니다. 페이지를 새로고침하거나 앱을 다시 시작해 주세요.';
  }
  if (/\b(?:EACCES|EPERM|EROFS|EBUSY|SQLITE_READONLY|SQLITE_BUSY)\b/i.test(cleaned)) {
    return '작업공간 저장 파일에 접근할 수 없거나 사용 중입니다. 데이터 폴더 권한을 확인한 뒤 다시 시도해 주세요.';
  }
  return cleaned;
}
