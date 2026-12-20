/**
 * Categorized keyboard shortcut reference data for the Market Desk help modal.
 * Each entry has `{ category, keys, description }`.
 */

export const SHORTCUT_CATEGORIES = Object.freeze([
  '기존 앱 단축키',
  '차트 이동·확대',
  '스케일',
  '그리기 도구',
  '주기·종목',
  '편집/기타',
]);

/** @type {readonly { category: string, keys: string, description: string }[]} */
export const SHORTCUTS_HELP = Object.freeze(
  [
    // 기존 앱 단축키
    { category: '기존 앱 단축키', keys: 'Ctrl+K', description: '종목 검색 및 전환' },
    { category: '기존 앱 단축키', keys: 'Ctrl+1 / 2 / 4', description: '차트 분할 전환 (1·2·4분할)' },
    { category: '기존 앱 단축키', keys: 'Ctrl+B', description: '우측 패널 열기/닫기' },
    { category: '기존 앱 단축키', keys: 'Ctrl+J', description: '하단 패널 열기/닫기' },
    { category: '기존 앱 단축키', keys: 'Ctrl+S', description: '작업공간 저장' },
    { category: '기존 앱 단축키', keys: 'Ctrl+Enter', description: '코드 편집기 지표 적용' },
    { category: '기존 앱 단축키', keys: 'F11', description: '전체 화면 전환' },
    { category: '기존 앱 단축키', keys: '?', description: '단축키 도움말 열기/닫기' },
    { category: '기존 앱 단축키', keys: 'Esc', description: '열린 창·패널 닫기' },

    // 차트 이동·확대
    { category: '차트 이동·확대', keys: '← / →', description: '좌우로 차트 이동 (5봉)' },
    { category: '차트 이동·확대', keys: 'Ctrl+← / →', description: '좌우로 빠르게 이동 (또는 Alt+← / →)' },
    { category: '차트 이동·확대', keys: '↑ / ↓', description: '상하로 가격축 이동 (10%)' },
    { category: '차트 이동·확대', keys: '+ / = / -', description: '시간축 확대 / 축소' },
    { category: '차트 이동·확대', keys: 'Shift++ / Shift+-', description: '가격축 확대 / 축소' },
    { category: '차트 이동·확대', keys: 'End / Space', description: '최신 봉으로 즉시 이동' },
    { category: '차트 이동·확대', keys: '마우스 휠', description: '커서 위치 기준 시간축 확대/축소' },
    { category: '차트 이동·확대', keys: 'Ctrl+휠', description: '커서 위치 기준 가격축 확대/축소' },
    { category: '차트 이동·확대', keys: 'Shift+휠', description: '좌우로 차트 스크롤' },

    // 스케일
    { category: '스케일', keys: 'Home / 0', description: '차트 보기 초기화 (최근 봉·자동 스케일)' },
    { category: '스케일', keys: 'Alt+A', description: '가격축 자동 스케일 켜기/끄기' },
    { category: '스케일', keys: 'Alt+L', description: '로그 스케일 켜기/끄기' },
    { category: '스케일', keys: 'Alt+P', description: '퍼센트(%) 스케일 켜기/끄기' },
    { category: '스케일', keys: 'Alt+I', description: '가격축 상하 반전 켜기/끄기' },
    { category: '스케일', keys: 'Alt+R / Alt+0', description: '시간축·자동 스케일 초기화' },
    { category: '스케일', keys: 'Alt+Enter', description: '활성 차트 최대화 / 복원' },
    { category: '스케일', keys: '가격축 더블클릭', description: '자동 가격 스케일 복원' },
    { category: '스케일', keys: '시간축 더블클릭', description: '최신 봉으로 즉시 이동' },

    // 그리기 도구
    { category: '그리기 도구', keys: 'Alt+T', description: '추세선' },
    { category: '그리기 도구', keys: 'Alt+H', description: '수평선 (차트 선택 시 수평 격자선 켜기/끄기)' },
    { category: '그리기 도구', keys: 'Alt+J', description: '수평 반직선' },
    { category: '그리기 도구', keys: 'Alt+V', description: '수직선' },
    { category: '그리기 도구', keys: 'Alt+C', description: '십자선' },
    { category: '그리기 도구', keys: 'Alt+F', description: '피보나치 되돌림' },
    { category: '그리기 도구', keys: 'Alt+B / Alt+Shift+R', description: '사각형' },
    { category: '그리기 도구', keys: 'Alt+Shift+L', description: '연장선' },
    { category: '그리기 도구', keys: 'Alt+Shift+M', description: '측정 도구' },
    { category: '그리기 도구', keys: 'Alt+X', description: '텍스트' },
    { category: '그리기 도구', keys: 'Alt+D', description: '브러시(자유곡선)' },
    { category: '그리기 도구', keys: 'Alt+M', description: '자석 모드 순환' },
    { category: '그리기 도구', keys: 'Ctrl 길게 누르기', description: '임시 자석 모드 전환' },
    { category: '그리기 도구', keys: 'Shift 길게 누르기', description: '수평·수직·45도 각도 맞춤' },
    { category: '그리기 도구', keys: 'Alt+E', description: '지우개 모드 켜기/끄기' },
    { category: '그리기 도구', keys: 'Backspace', description: '작도 중 마지막 기준점 취소 (선택 시 삭제)' },
    { category: '그리기 도구', keys: 'Enter', description: '작도 중인 도형 완료' },
    { category: '그리기 도구', keys: 'Esc', description: '그리기 도구 종료 / 선택 해제' },

    // 주기·종목
    { category: '주기·종목', keys: '1~9 / D·W·M·S', description: '차트 위 입력으로 주기 빠른 전환 (0은 보기 초기화)' },
    { category: '주기·종목', keys: 'A~Z (D·W·M·S 제외) / /', description: '차트 위 영문 또는 / 입력으로 종목 빠른 검색' },
    { category: '주기·종목', keys: 'Alt+Shift+방향키', description: '분할 차트 간 선택 이동' },
    { category: '주기·종목', keys: 'Ctrl+Shift+방향키', description: '분할 차트 위치 맞바꾸기' },

    // 편집/기타
    { category: '편집/기타', keys: 'Ctrl+Z', description: '실행 취소' },
    { category: '편집/기타', keys: 'Ctrl+Shift+Z / Ctrl+Y', description: '다시 실행' },
    { category: '편집/기타', keys: 'Ctrl+C / X / V', description: '선택 도형 복사 / 잘라내기 / 붙여넣기' },
    { category: '편집/기타', keys: 'Ctrl+D', description: '선택 도형 복제' },
    { category: '편집/기타', keys: 'Delete', description: '선택 도형 삭제' },
    { category: '편집/기타', keys: '방향키 / Shift+방향키', description: '선택 도형 미세 이동 (1px / 10px)' },
    { category: '편집/기타', keys: 'Alt+Shift+S', description: '차트 화면 이미지 저장 (PNG)' },
    { category: '편집/기타', keys: 'Alt+Shift+F', description: '활성 차트 풋프린트 켜기/끄기' },
    { category: '편집/기타', keys: 'Alt+Shift+T', description: '활성 차트 TPO 켜기/끄기' },
    { category: '편집/기타', keys: 'Alt+Shift+H', description: '활성 차트 히트맵 켜기/끄기' },
  ].map(entry => Object.freeze(entry)),
);

/**
 * Group shortcut items by category while preserving `SHORTCUT_CATEGORIES` order.
 * @param {readonly { category: string, keys: string, description: string }[]} [items]
 * @returns {{ category: string, items: { category: string, keys: string, description: string }[] }[]}
 */
export function groupShortcutsByCategory(items = SHORTCUTS_HELP) {
  const buckets = new Map();
  for (const cat of SHORTCUT_CATEGORIES) {
    buckets.set(cat, []);
  }
  for (const item of items) {
    if (!item || typeof item.keys !== 'string' || typeof item.description !== 'string') continue;
    const cat = item.category || '편집/기타';
    if (!buckets.has(cat)) buckets.set(cat, []);
    buckets.get(cat).push(item);
  }
  const groups = [];
  for (const [category, list] of buckets) {
    if (list.length > 0) groups.push({ category, items: list });
  }
  return groups;
}
