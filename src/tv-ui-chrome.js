/**
 * TradingView-style UI runtime polish for Market Desk (R09 / R11 X05).
 *
 * Responsibilities:
 * 1. Injects Lucide ISC-licensed SVG icons into top toolbar & dock actions.
 * 2. Localizes residual English UI strings inside openalgo-charts menus/dialogs/popovers/tooltips.
 * 3. Compacts verbose indicator legend parameter lists (preserving full text in title).
 * 4. Enhances openalgo-charts symbol picker with TradingView-style keyboard navigation.
 * 5. Keeps bottom status bar clean with hover tooltips for truncated items.
 */

import { injectDeskBarIcons } from './tv-ui-icons.js';

export const TV_THEME_STORAGE_KEY = 'market-desk.tv-theme.v1';

export function normalizeTvTheme(value) {
  return value === 'light' ? 'light' : 'dark';
}

export function readStoredTvTheme(win) {
  try {
    const raw = win?.localStorage?.getItem?.(TV_THEME_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' ? raw : null;
  } catch {
    return null;
  }
}

export function applyTvTheme(doc, theme, { win = null, persist = false } = {}) {
  const mode = normalizeTvTheme(theme);
  doc?.documentElement?.setAttribute?.('data-tv-theme', mode);
  const meta = doc?.querySelector?.('meta[name="color-scheme"]');
  if (meta && typeof meta.setAttribute === 'function') {
    meta.setAttribute('content', mode === 'light' ? 'light dark' : 'dark light');
  }
  if (persist) {
    try {
      win?.localStorage?.setItem?.(TV_THEME_STORAGE_KEY, mode);
    } catch {
      // ignore storage restrictions
    }
  }
  return mode;
}

export const OAC_KO_LABELS = Object.freeze({
  // Indicator dialog
  'Search indicators': '지표 검색',
  'RUNNING STUDIES': '적용 중인 지표',
  'No running studies': '적용된 지표가 없습니다',
  'Templates': '템플릿',
  'Done': '완료',
  // Drawing & chart context menu
  'Create drawing alert...': '작도 알림 만들기...',
  'Alerts...': '알림 목록...',
  'Properties...': '설정...',
  'Copy drawing': '도형 복사',
  'Cut drawing': '도형 잘라내기',
  'Duplicate': '복제',
  'Lock': '잠금',
  'Unlock': '잠금 해제',
  'Hide': '숨기기',
  'Show': '표시',
  'ORDER': '정렬 순서',
  'Bring to front': '맨 앞으로 가져오기',
  'Send to back': '맨 뒤로 보내기',
  'In front of the series': '차트 앞으로',
  'Behind the series': '차트 뒤로',
  'Delete': '삭제',
  'Move pane up': '패널 위로 이동',
  'Move pane down': '패널 아래로 이동',
  'Paste': '붙여넣기',
  'Fit all bars': '전체 봉 맞추기',
  'Reset view': '차트 초기화',
  'Indicators...': '지표...',
  'Settings...': '차트 설정...',
  // Alert dialog fields & buttons
  'Drawing': '작도 도형',
  'Level': '기준 레벨',
  'Compare with': '비교 대상',
  'Name': '알림 이름',
  'Repeat': '반복',
  'Cooldown (seconds)': '재알림 대기(초)',
  'Message': '메시지',
  'Enabled': '활성화',
  'Cancel': '취소',
  'Save': '저장',
  'Create alert': '알림 만들기',
  'Edit alert': '알림 수정',
  'No alerts': '등록된 알림이 없습니다',
  // Chart Settings dialog tabs, sections, fields & options (X05)
  'Chart settings': '차트 설정',
  'Readout': '표시 정보',
  'Axes': '축',
  'Appearance': '모양',
  'Trading': '거래',
  'Symbol': '종목',
  'Status line': '상태 표시줄',
  'Scales': '축',
  'Canvas': '캔버스',
  'Body': '몸통',
  'Borders': '테두리',
  'Wick': '꼬리',
  'Color from previous close': '이전 종가 기준 색상',
  'VALUES': '값 표시',
  'Values': '값 표시',
  'Navigation': '탐색',
  'Price scale': '가격 축',
  'Time axis': '시간 축',
  'Axis chrome': '축 표시',
  'Watermark': '워터마크',
  'Grid': '격자',
  'Scale text': '축 글자',
  'Plot margins': '차트 여백',
  'Positions': '포지션',
  'Orders': '주문',
  'Executions': '체결',
  'Up': '상승',
  'Down': '하락',
  'Long': '매수(롱)',
  'Short': '매도(숏)',
  'Take profit': '익절',
  'Stop loss': '손절',
  'Buy': '매수',
  'Sell': '매도',
  'Body Up': '몸통 상승',
  'Body Down': '몸통 하락',
  'Borders Up': '테두리 상승',
  'Borders Down': '테두리 하락',
  'Wick Up': '꼬리 상승',
  'Wick Down': '꼬리 하락',
  'Position Long': '포지션 매수(롱)',
  'Position Short': '포지션 매도(숏)',
  'Bracket Take profit': '브래킷 익절',
  'Bracket Stop loss': '브래킷 손절',
  'Execution Buy': '체결 매수',
  'Execution Sell': '체결 매도',
  'OK': '확인',
  'Open interest is unavailable for this instrument.': '이 종목은 미결제약정 정보를 지원하지 않습니다.',
  'Nothing to configure on this chart yet.': '이 차트에서 설정할 항목이 아직 없습니다.',
  'Precision': '정밀도',
  'Default': '기본값',
  'Price line': '현재가 선',
  'Last value label': '마지막 값 라벨',
  'Logo': '로고',
  'Title': '제목',
  'Title shows': '제목 표시 형식',
  'Description': '설명',
  'Ticker': '티커',
  'Session state': '장 상태',
  'Open, high, low, close': '시가, 고가, 저가, 종가',
  'Bar change': '봉 등락',
  'Change since previous close': '이전 종가 대비 등락',
  'Indicator values': '지표 값',
  'Collapse indicator legends': '지표 범례 접기',
  'Enable panning': '차트 이동 허용',
  'Enable zooming': '확대/축소 허용',
  'Mouse drag': '마우스 드래그',
  'Horizontal only': '가로만 이동',
  'Default visible bars (0 = all)': '기본 표시 봉 수 (0 = 전체)',
  'Default bar spacing (0 = use bar count)': '기본 봉 간격 (0 = 봉 수 기준)',
  'Linear': '선형',
  'Logarithmic': '로그',
  'Percent': '퍼센트',
  'Indexed to 100': '100 기준 지수화',
  'Invert scale': '가격 축 반전',
  'Timezone': '시간대',
  'Corner clock': '모서리 시계',
  'Countdown to bar close': '봉 마감 카운트다운',
  'Show watermark': '워터마크 표시',
  'Text (blank uses symbol and interval)': '텍스트 (비워두면 종목과 주기 표시)',
  'Text size': '글자 크기',
  'Vert grid lines': '세로 격자선',
  'Vert color': '세로선 색상',
  'Vert style': '세로선 스타일',
  'Horz grid lines': '가로 격자선',
  'Horz color': '가로선 색상',
  'Horz style': '가로선 스타일',
  'Spacing': '간격',
  'Mode': '모드',
  'Cross': '십자선',
  'Magnet': '자석',
  'Snap to candle center': '캔들 중앙에 맞춤',
  'Lines color': '선 색상',
  'Top margin %': '상단 여백 (%)',
  'Bottom margin %': '하단 여백 (%)',
  'Position': '포지션',
  'Bracket': '브래킷 주문',
  'Execution': '체결 표시',
  'Solid': '실선',
  'Dashed': '파선',
  'Dotted': '점선',
  'None': '없음',
  'Both': '양쪽',
  'Normal': '보통',
  'Regular': '일반',
  'Auto': '자동',
  'Custom': '사용자 지정',
  'Restore defaults': '기본값 복원',
  'Restore this tab': '이 탭 초기화',
  'Reset all': '모두 초기화',
  // Go to Date popover (X05)
  'Go to': '이동',
  'Go': '이동',
  'Date': '날짜',
  'Range': '기간',
  'From': '시작',
  'To': '종료',
  'Time': '시각',
  'From time': '시작 시각',
  'To time': '종료 시각',
  // Chart Drawing Shortcuts / Keymap dialog (X05)
  'Keyboard shortcuts': '단축키',
  'TOOL RAIL': '작도 도구 모음',
  'GENERAL': '일반',
  'CHART GRID': '차트 분할',
  'DRAWINGS': '작도',
  'NAVIGATION': '탐색',
  'Next tool': '다음 도구',
  'Previous tool': '이전 도구',
  'First tool': '첫 번째 도구',
  'Last tool': '마지막 도구',
  'Open the group': '도구 그룹 열기',
  'Back to the chart': '차트로 돌아가기',
  'Next control': '다음 컨트롤',
  'Previous control': '이전 컨트롤',
  'First control': '첫 번째 컨트롤',
  'Last control': '마지막 컨트롤',
  'Change': '값 변경',
  'Trend Line': '추세선',
  'Horizontal Line': '수평선',
  'Horizontal Ray': '수평 반직선',
  'Vertical Line': '수직선',
  'Cross Line': '십자선',
  'Ray': '반직선',
  'Extended Line': '연장선',
  'Parallel Channel': '평행 채널',
  'Fib Retracement': '피보나치 되돌림',
  'Rectangle': '사각형',
  'Text': '텍스트',
  'Measure': '측정',
  'Maximize or restore the chart': '차트 최대화 또는 복원',
  'Restore the grid': '분할 레이아웃 복원',
  'Make the chart to the left active': '왼쪽 차트 활성화',
  'Make the chart to the right active': '오른쪽 차트 활성화',
  'Make the chart above active': '위쪽 차트 활성화',
  'Make the chart below active': '아래쪽 차트 활성화',
  'Swap with the chart to the left': '왼쪽 차트와 위치 바꾸기',
  'Swap with the chart to the right': '오른쪽 차트와 위치 바꾸기',
  'Swap with the chart above': '위쪽 차트와 위치 바꾸기',
  'Swap with the chart below': '아래쪽 차트와 위치 바꾸기',
  'Undo': '실행 취소',
  'Redo': '다시 실행',
  'Delete selected': '선택 항목 삭제',
  // Drawing Properties dialog (X05)
  'Style': '스타일',
  'Coordinates': '좌표',
  'Visibility': '표시 여부',
  'Inputs': '입력값',
  'Levels': '레벨',
  'Fill': '채우기',
  'Line': '선',
  'Line color': '선 색상',
  'Line width': '선 굵기',
  'Line style': '선 스타일',
  'Extend left': '왼쪽 연장',
  'Extend right': '오른쪽 연장',
  'Show price': '가격 표시',
  'Show stats': '통계 표시',
  // Tooltips & navigation controls
  'Add a study to the chart': '차트에 보조지표 추가',
  'Zoom out': '축소',
  'Zoom in': '확대',
  'Move left': '왼쪽으로 이동',
  'Move right': '오른쪽으로 이동',
  'Retry chart data': '차트 데이터 다시 불러오기',
  'Retry older history': '이전 데이터 다시 불러오기',
  Retry: '다시 시도',
  Dismiss: '닫기',
  Close: '닫기',
  Loading: '불러오는 중',
  'No data': '데이터 없음',
  'Could not load': '불러오지 못했습니다',
  // Objects panel & Data window DOM fallback labels (U5)
  'Search name, type or pane': '이름, 유형 또는 패널 검색',
  'Search objects': '객체 검색',
  'Chart objects': '차트 객체',
  'Group name': '그룹 이름',
  'Group selected': '선택 항목 그룹화',
  Earlier: '뒤로',
  Later: '앞으로',
  'Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.': '각 패널은 뒤에서 앞으로 정렬됩니다. 행을 드래그하거나 Alt+방향키로 순서를 바꿀 수 있습니다.',
  Deselect: '선택 해제',
  Select: '선택',
  'New pane': '새 패널',
  'No objects': '객체가 없습니다',
  'No matching objects': '일치하는 객체가 없습니다',
  'No drawings': '작도가 없습니다',
  'Data window': '데이터 창',
  Price: '가격',
  Open: '시가',
  High: '고가',
  Low: '저가',
  Volume: '거래량',
  'Open interest': '미결제약정',
  Unavailable: '데이터 없음',
  // R11 b9: Go-to-Date, Data Window dock, Drawing Properties & Level Editor DOM fallbacks
  'Enter a valid date': '올바른 날짜를 입력하세요',
  'The end must not be before the start': '종료 시각은 시작 시각보다 이전일 수 없습니다',
  'Loading history': '과거 데이터 불러오는 중',
  'Chart information': '차트 정보',
  'Information panels': '정보 패널',
  'Resize information panel': '정보 패널 크기 조절',
  Data: '데이터',
  Objects: '개체',
  'Drawing actions': '작도 작업',
  'Properties of the selection...': '선택 항목 설정...',
  'These drawings share no settings.': '선택한 작도 간 공통 설정이 없습니다.',
  'Edit text': '텍스트 편집',
  'Edit levels...': '레벨 편집...',
  'Show labels': '라벨 표시',
  'Add level': '레벨 추가',
  'No levels. Add one, or reset to the defaults.': '레벨이 없습니다. 레벨을 추가하거나 기본값으로 초기화하세요.',
  Reset: '초기화',
  Behavior: '동작',
  Width: '두께',
  Color: '색상',
  'Drawing text': '작도 텍스트',
  // R12 c19: Context menu, tooltip, topbar & disabled-item DOM fallbacks
  'Chart menu': '차트 메뉴',
  'Chart controls': '차트 컨트롤',
  'Chart header': '차트 헤더',
  'Chart toolbar': '차트 도구모음',
  'Chart grid': '차트 분할',
  'Move the scale to the left': '가격 축을 왼쪽으로 이동',
  'Move the scale to the right': '가격 축을 오른쪽으로 이동',
  'Pin price per bar': '봉당 가격 비율 고정',
  'Adjusted prices': '수정 주가',
  'Raw prices': '원본 가격',
  'Nothing measured on this scale yet': '이 가격 축에 표시된 값이 없습니다',
  'nothing measured': '표시된 값 없음',
  'nothing on this side': '이쪽에 축 없음',
  'at the top': '맨 위',
  'at the bottom': '맨 아래',
  'price pane stays on top': '가격 창은 항상 상단 유지',
  locked: '잠김',
  mixed: '혼합',
  Mixed: '혼합',
  on: '켜짐',
  off: '꺼짐',
  'one tool at a time': '도구 1회 사용',
  'text stays text': '텍스트 도구 유지',
  'Not offered for this interval': '현재 주기에서는 지원하지 않습니다',
  'Not used with the current settings': '현재 설정에서는 사용되지 않습니다',
  'Stays selected, so the eye brings it back': '선택 상태를 유지하므로 눈 아이콘으로 다시 표시할 수 있습니다',
  'Go to needs a time-based interval': '날짜 이동은 시간 기준 주기에서만 사용할 수 있습니다',
  'The current source cannot build this interval': '현재 데이터 소스에서 이 주기를 지원하지 않습니다',
  'Search unavailable': '종목 검색을 사용할 수 없습니다',
  'Enter symbol': '종목 입력',
  'Enter interval': '주기 입력',
  'No indicator on the chart to configure': '차트에 설정할 지표가 없습니다',
  'No indicator to configure': '설정할 지표가 없습니다',
  'Pick an indicator from the legend first': '먼저 범례에서 지표를 선택하세요',
  'Copy image of every chart': '전체 차트 이미지 복사',
  'Download PNG of every chart': '전체 차트 PNG 다운로드',
  'Every chart': '전체 차트',
  'There is only one chart': '차트가 하나뿐입니다',
  'The grid shows one chart at a time at this width': '현재 화면 폭에서는 차트가 하나씩 표시됩니다',
  'Order entry is locked by the host': '현재 주문 입력이 잠겨 있습니다',
  'Order entry is locked during replay': '리플레이 중에는 주문을 입력할 수 없습니다',
  'Order entry is unavailable': '주문을 입력할 수 없습니다',
  'Cancel pick': '선택 취소',
  'Finish or cancel the active drawing before picking': '진행 중인 작도를 완료하거나 취소한 뒤 선택하세요',
  'Selected drawing': '선택한 작도',
  'No drawing here can be shared': '공유할 수 있는 작도가 없습니다',
  'Autosave stopped: the layout could not be saved': '자동 저장이 중지되었습니다: 레이아웃을 저장하지 못했습니다',
  'The layout was changed in another window': '다른 창에서 레이아웃이 변경되었습니다',
  'Nothing to paste': '붙여넣을 항목 없음',
  'No drawings to remove': '삭제할 작도가 없습니다',
  'Select a drawing first': '먼저 작도를 선택하세요',
  'Select a drawing with levels first': '먼저 레벨이 있는 작도를 선택하세요',
  'Select a text drawing first': '먼저 텍스트 작도를 선택하세요',
});

const NOISY_STYLE_TOKENS = new Set([
  'solid', 'dashed', 'dotted', 'line', 'histogram', 'area', 'columns', 'circles', 'cross',
]);

/**
 * Compact raw indicator legend parameter strings like:
 * "20, 0.015, , SMA, 20, 2, 100, 1.5, solid, line, 100, 1.5, solid, line, 100"
 * into concise TradingView-style summary:
 * "20, 0.015, SMA, 20"
 * @param {string} raw
 * @param {number} [maxTokens=4]
 * @returns {string}
 */
export function compactIndicatorParams(raw, maxTokens = 4) {
  if (typeof raw !== 'string') return '';
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !NOISY_STYLE_TOKENS.has(part.toLowerCase()));

  if (parts.length === 0) return '';
  if (parts.length <= maxTokens) return parts.join(', ');
  return parts.slice(0, maxTokens).join(', ');
}

/**
 * Translate exact-match English labels inside an openalgo-charts overlay container.
 * Uses textContent / placeholder only (no HTML mutation, preserves event listeners).
 * @param {Element} container
 * @returns {number} number of translated nodes
 */
export function localizeOpenAlgoContainer(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return 0;
  let changed = 0;

  const inputs = container.querySelectorAll('input[placeholder], textarea[placeholder]');
  for (const input of inputs) {
    const ph = input.getAttribute?.('placeholder');
    if (ph && Object.hasOwn(OAC_KO_LABELS, ph)) {
      input.setAttribute('placeholder', OAC_KO_LABELS[ph]);
      changed += 1;
    }
  }

  const candidates = container.querySelectorAll(
    '.oac-ctx__label, .oac-ctx__note, .oac-ctx__head, .oac-menu__label, .oac-menu__note, .oac-menu__head, .oac-menu__empty, .oac-symbol-picker__empty, .oac-quick-entry__message, .oac-dialog button, .oac-dialog label, .oac-dialog h2, .oac-dialog h3, .oac-dialog h4, .oac-dialog span, .oac-dialog p, .oac-dialog div, .oac-dialog dt, .oac-dialog dd, .oac-dialog th, .oac-dialog td, .oac-dialog option, .oac-dialog legend, .oac-panel button, .oac-panel label, .oac-panel h2, .oac-panel h3, .oac-panel h4, .oac-panel span, .oac-panel p, .oac-panel div, .oac-panel b, .oac-panel dt, .oac-panel dd, .oac-panel th, .oac-panel td, .oac-panel option, .oac-panel legend, .oac-pop button, .oac-pop label, .oac-pop h2, .oac-pop h3, .oac-pop span, .oac-pop p, .oac-pop div, .oac-pop option, .oac-tip__title, .oac-tip__sub, .oac-empty, .oac-objects__hint, .oac-objects button, .oac-objects__empty, .oac-panel-dock button, .oac-data-window__title, .oac-data-window__label, .oac-data-window__value',
  );
  for (const el of candidates) {
    if (el.children && el.children.length > 0) continue;
    const raw = (el.textContent || '').trim();
    if (!raw) continue;
    if (raw === 'Close' && typeof el.className === 'string' && el.className.includes('oac-data-window__label')) {
      el.textContent = '종가';
      changed += 1;
      continue;
    }
    if (
      (raw === 'Order' || raw === '순서')
      && (el.parentNode?.dataset?.key === 'trading.orderColor'
        || el.parentNode?.getAttribute?.('data-key') === 'trading.orderColor'
        || el.getAttribute?.('for') === 'oac-cset-trading-orderColor')
    ) {
      el.textContent = '주문';
      changed += 1;
      continue;
    }
    if (Object.hasOwn(OAC_KO_LABELS, raw)) {
      el.textContent = OAC_KO_LABELS[raw];
      changed += 1;
      continue;
    }
    const removeDrawingsMatch = /^Remove all drawings \((\d+)\)$/.exec(raw);
    if (removeDrawingsMatch) {
      el.textContent = `모든 작도 삭제 (${removeDrawingsMatch[1]})`;
      changed += 1;
      continue;
    }
    const gotoZoneMatch = /^Times are in (.+?)\. A blank time is the start of the day, or its end for To\.$/.exec(raw);
    if (gotoZoneMatch) {
      el.textContent = `시간 기준: ${gotoZoneMatch[1]}. 시각을 비워두면 시작은 하루의 처음, 종료는 하루의 끝으로 적용됩니다.`;
      changed += 1;
      continue;
    }
    const gotoDateZoneMatch = /^Dates are in (.+?)\.$/.exec(raw);
    if (gotoDateZoneMatch) {
      el.textContent = `날짜 기준: ${gotoDateZoneMatch[1]}.`;
      changed += 1;
      continue;
    }
    const coordZoneMatch = /^Times are on the chart clock,\s*(.+?)\.$/.exec(raw);
    if (coordZoneMatch) {
      el.textContent = `시간은 차트 기준 시간대(${coordZoneMatch[1]})로 표시됩니다.`;
      changed += 1;
      continue;
    }
    const drawingsCountMatch = /^(\d+) drawings$/.exec(raw);
    if (drawingsCountMatch) {
      el.textContent = `작도 ${drawingsCountMatch[1]}개`;
      changed += 1;
      continue;
    }
    const pointNumMatch = /^Point (\d+)$/.exec(raw);
    if (pointNumMatch) {
      el.textContent = `지점 ${pointNumMatch[1]}`;
      changed += 1;
    }
  }

  const titled = container.querySelectorAll('[title], [aria-label]');
  for (const el of titled) {
    for (const attr of ['title', 'aria-label']) {
      const val = el.getAttribute?.(attr);
      if (!val) continue;
      if (Object.hasOwn(OAC_KO_LABELS, val)) {
        el.setAttribute(attr, OAC_KO_LABELS[val]);
        changed += 1;
        continue;
      }
      const pairTitleMatch = /^(Up|Down|Long|Short|Take profit|Stop loss|Buy|Sell):\s*(.+)$/.exec(val);
      if (pairTitleMatch && Object.hasOwn(OAC_KO_LABELS, pairTitleMatch[1])) {
        el.setAttribute(attr, `${OAC_KO_LABELS[pairTitleMatch[1]]}: ${pairTitleMatch[2]}`);
        changed += 1;
      }
    }
  }

  const disabledRows = container.querySelectorAll('.oac-ctx__row[aria-disabled="true"], .oac-menu__row[aria-disabled="true"]');
  for (const row of disabledRows) {
    if (!row || typeof row.querySelector !== 'function' || typeof row.getAttribute !== 'function') continue;
    if (row.getAttribute('title')) continue;
    const noteEl = row.querySelector('.oac-ctx__note, .oac-menu__note');
    const reason = (noteEl?.textContent || '').trim();
    if (reason) {
      row.setAttribute?.('title', reason);
      changed += 1;
    }
  }

  return changed;
}

/**
 * Compact verbose indicator legend parameter spans while keeping full text in title.
 * @param {Document|Element} root
 * @returns {number}
 */
export function compactIndicatorLegends(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return 0;
  let updated = 0;
  const nodes = root.querySelectorAll('.indicator-legend-params, .oac-statusline__detail');
  for (const el of nodes) {
    if (el.getAttribute?.('data-tv-compacted') === '1') continue;
    const raw = (el.textContent || '').trim();
    if (!raw || !raw.includes(',')) continue;
    const compact = compactIndicatorParams(raw, 4);
    if (compact && compact !== raw) {
      el.setAttribute('title', raw);
      el.textContent = compact;
      el.setAttribute('data-tv-compacted', '1');
      updated += 1;
    }
  }
  return updated;
}

/**
 * Add TradingView-style ArrowUp/ArrowDown/Enter keyboard navigation to openalgo-charts symbol picker.
 * @param {Element} picker
 * @returns {boolean} true if bound
 */
export function enhanceSymbolPicker(picker) {
  if (!picker || picker.getAttribute?.('data-tv-kbd-bound') === '1') return false;
  if (typeof picker.addEventListener !== 'function') return false;
  picker.setAttribute('data-tv-kbd-bound', '1');

  let activeIdx = -1;

  const getRows = () =>
    Array.from(picker.querySelectorAll?.('.oac-symbol-picker__row') || []).filter(
      (row) => !row.hidden,
    );

  const clearHighlight = () => {
    activeIdx = -1;
    for (const row of getRows()) {
      row.classList?.remove('tv-kbd-active');
      row.setAttribute?.('aria-selected', 'false');
    }
  };

  const highlight = (idx) => {
    const rows = getRows();
    if (!rows.length) {
      activeIdx = -1;
      return;
    }
    activeIdx = ((idx % rows.length) + rows.length) % rows.length;
    rows.forEach((row, i) => {
      if (i === activeIdx) {
        row.classList?.add('tv-kbd-active');
        row.setAttribute?.('aria-selected', 'true');
        row.scrollIntoView?.({ block: 'nearest' });
      } else {
        row.classList?.remove('tv-kbd-active');
        row.setAttribute?.('aria-selected', 'false');
      }
    });
  };

  picker.addEventListener('keydown', (event) => {
    if (!event || event.isComposing || event.keyCode === 229) return;
    // 검색어가 있는 입력칸의 Home/End 는 커서 이동에 그대로 쓴다.
    if ((event.key === 'Home' || event.key === 'End')
      && event.target?.tagName === 'INPUT' && event.target.value) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      highlight(activeIdx + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      highlight(activeIdx <= 0 ? getRows().length - 1 : activeIdx - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      highlight(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      highlight(getRows().length - 1);
    } else if (event.key === 'Escape') {
      clearHighlight();
    } else if (event.key === 'Enter' && activeIdx >= 0) {
      const rows = getRows();
      const target = rows[activeIdx];
      if (target && typeof target.click === 'function') {
        event.preventDefault();
        target.click();
      }
    }
  });

  return true;
}

/**
 * Sync status bar tooltips so truncated status text stays readable on hover.
 * @param {Document} doc
 */
export function syncStatusBarTooltips(doc) {
  if (!doc || typeof doc.getElementById !== 'function') return;
  for (const id of ['quote-status', 'feed-status', 'footprint-status-badge', 'heatmap-collected-badge']) {
    const el = doc.getElementById(id);
    if (!el) continue;
    const text = (el.textContent || '').trim();
    const existingTitle = String(el.getAttribute?.('title') ?? el.title ?? '').trim();
    const autoTitle = String(el.getAttribute?.('data-tv-auto-title') ?? '').trim();
    if (!text) {
      if (autoTitle && existingTitle === autoTitle) {
        el.removeAttribute?.('title');
        el.removeAttribute?.('data-tv-auto-title');
      }
      continue;
    }
    if (existingTitle && existingTitle !== autoTitle) {
      if (autoTitle) el.removeAttribute?.('data-tv-auto-title');
      continue;
    }
    if (existingTitle !== text) {
      el.setAttribute?.('title', text);
      el.setAttribute?.('data-tv-auto-title', text);
    }
  }
}


/**
 * Add accessible tooltips to dock action buttons and attach collapse/expand toggles
 * to bottom TPO / Footprint toolbars so narrow viewports stay unobstructed.
 * @param {Document} doc
 * @param {Window|null} [win]
 * @returns {number} count of newly enhanced toolbars/controls
 */
export function enhanceStatusToolbars(doc, win = null) {
  if (!doc || typeof doc.querySelector !== 'function') return 0;
  let enhanced = 0;

  if (typeof doc.querySelectorAll === 'function') {
    for (const btn of doc.querySelectorAll('.dock-detach')) {
      if (!btn.getAttribute?.('title')) {
        btn.setAttribute('title', '별도 창으로 열기');
        enhanced += 1;
      }
    }
    for (const btn of doc.querySelectorAll('.dock-close')) {
      if (!btn.getAttribute?.('title')) {
        btn.setAttribute('title', '패널 닫기');
        enhanced += 1;
      }
    }
  }

  const rowsEl = doc.getElementById?.('rows-control') ?? null;
  const rowsInChartArea = Boolean(
    rowsEl && typeof rowsEl.closest === 'function' && (rowsEl.closest('.chart-stack') || rowsEl.closest('.fp-row-bar')),
  );
  const rowsInStatusBar = Boolean(rowsEl && !rowsInChartArea);
  const toolbars = [
    { el: doc.querySelector('.desk-status-bar .tpo-settings'), label: 'TPO 설정', key: 'tpo' },
    { el: rowsInStatusBar ? rowsEl : null, label: '풋프린트 도구', key: 'footprint' },
  ];

  const isNarrow = Boolean(win && Number(win.innerWidth) > 0 && Number(win.innerWidth) < 1024);

  for (const { el, label, key } of toolbars) {
    if (!el || typeof el.querySelector !== 'function' || typeof doc.createElement !== 'function') continue;
    let toggle = el.querySelector('.tv-tool-collapse-btn');
    if (!toggle) {
      toggle = doc.createElement('button');
      toggle.type = 'button';
      toggle.className = 'tv-tool-collapse-btn';
      toggle.setAttribute('data-tv-tool-toggle', key);
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('title', `${label} 접기/펼치기`);
      toggle.textContent = '접기';
      toggle.addEventListener?.('click', () => {
        const nextCollapsed = !el.classList?.contains?.('is-tool-collapsed');
        el.classList?.toggle?.('is-tool-collapsed', nextCollapsed);
        el.setAttribute?.('data-user-toggled', '1');
        toggle.setAttribute('aria-expanded', String(!nextCollapsed));
        toggle.textContent = nextCollapsed ? `${label} ▾` : '접기';
      });
      if (typeof el.prepend === 'function') {
        el.prepend(toggle);
      } else if (typeof el.appendChild === 'function') {
        el.appendChild(toggle);
      }
      enhanced += 1;
    }

    if (el.getAttribute?.('data-user-toggled') !== '1' && el.classList && typeof el.classList.toggle === 'function') {
      el.classList.toggle('is-tool-collapsed', isNarrow);
      toggle.setAttribute('aria-expanded', String(!isNarrow));
      toggle.textContent = isNarrow ? `${label} ▾` : '접기';
    }
  }

  return enhanced;
}

const RAIL_SCROLL_STEP_PX = 104;
const railControllers = new WeakMap();

/**
 * Attach explicit up/down scroll indicator buttons to each overflowing `.oac-rail`
 * so drawing tools remain discoverable and accessible even in short viewports.
 * @param {Document} doc
 * @param {Window|null} [win]
 * @returns {number} number of newly enhanced drawing rails
 */
export function enhanceDrawingRail(doc, win = null) {
  if (!doc || typeof doc.querySelectorAll !== 'function' || typeof doc.createElement !== 'function') {
    return 0;
  }
  let created = 0;
  const rails = doc.querySelectorAll('.oac-rail');
  for (const rail of rails) {
    if (!rail) continue;
    const stage = rail.parentElement || rail.parentNode;
    if (!stage || typeof stage.appendChild !== 'function') continue;

    let ctrl = railControllers.get(rail);
    if (!ctrl) {
      const upBtn = doc.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'tv-rail-scroll-btn tv-rail-scroll-up';
      upBtn.setAttribute('aria-label', '작도 도구 위로 스크롤');
      upBtn.setAttribute('title', '작도 도구 위로 스크롤');
      upBtn.textContent = '▲';
      upBtn.hidden = true;

      const downBtn = doc.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'tv-rail-scroll-btn tv-rail-scroll-down';
      downBtn.setAttribute('aria-label', '작도 도구 아래로 스크롤');
      downBtn.setAttribute('title', '작도 도구 아래로 스크롤');
      downBtn.textContent = '▼';
      downBtn.hidden = true;

      const sync = () => {
        const isCollapsed = Boolean(rail.hidden || rail.classList?.contains?.('is-collapsed'));
        const clientH = Number(rail.clientHeight) || 0;
        const scrollH = Number(rail.scrollHeight) || 0;
        const scrollTop = Number(rail.scrollTop) || 0;
        const hasOverflow = !isCollapsed && clientH > 0 && scrollH > clientH + 2;
        const canUp = hasOverflow && scrollTop > 1;
        const canDown = hasOverflow && scrollTop + clientH < scrollH - 1;

        upBtn.hidden = !canUp;
        downBtn.hidden = !canDown;

        if (canDown && downBtn.style) {
          const ctl = rail.querySelector?.('.oac-rail__ctl');
          let bottomOffset = 0;
          if (ctl && typeof win?.getComputedStyle === 'function') {
            const pos = win.getComputedStyle(ctl).position;
            if (pos === 'sticky') {
              bottomOffset = Math.max(0, Math.round(Number(ctl.offsetHeight) || 0));
            }
          } else if (ctl && clientH > 450) {
            bottomOffset = Math.max(0, Math.round(Number(ctl.offsetHeight) || 0));
          }
          downBtn.style.bottom = `${bottomOffset}px`;
        }

        rail.classList?.toggle?.('has-scroll-up', canUp);
        rail.classList?.toggle?.('has-scroll-down', canDown);
      };

      const scrollByStep = (delta) => {
        const nextTop = Math.max(0, (Number(rail.scrollTop) || 0) + delta);
        if (typeof rail.scrollTo === 'function') {
          rail.scrollTo({ top: nextTop, behavior: 'smooth' });
        } else {
          rail.scrollTop = nextTop;
        }
        sync();
      };

      const onUp = (ev) => { ev?.stopPropagation?.(); scrollByStep(-RAIL_SCROLL_STEP_PX); };
      const onDown = (ev) => { ev?.stopPropagation?.(); scrollByStep(RAIL_SCROLL_STEP_PX); };
      const onScroll = () => sync();

      upBtn.addEventListener?.('click', onUp);
      downBtn.addEventListener?.('click', onDown);
      rail.addEventListener?.('scroll', onScroll, { passive: true });

      let resizeObserver = null;
      const ResizeObserverCtor = win?.ResizeObserver || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : null);
      if (ResizeObserverCtor) {
        resizeObserver = new ResizeObserverCtor(() => sync());
        resizeObserver.observe(rail);
      }

      stage.appendChild(upBtn);
      stage.appendChild(downBtn);

      ctrl = {
        upBtn,
        downBtn,
        sync,
        destroy() {
          resizeObserver?.disconnect?.();
          upBtn.removeEventListener?.('click', onUp);
          downBtn.removeEventListener?.('click', onDown);
          rail.removeEventListener?.('scroll', onScroll);
          upBtn.remove?.();
          downBtn.remove?.();
          railControllers.delete(rail);
        },
      };
      railControllers.set(rail, ctrl);
      created += 1;
    }

    ctrl.sync();
  }
  return created;
}

/**
 * Initialize TradingView UI chrome polish on the current document.
 * Safe to call once on app boot; call `destroy()` to clean up observers.
 * @param {{ doc?: Document, win?: Window, root?: Element }} [options]
 * @returns {{ refresh: () => void, destroy: () => void }}
 */
export function initTvChrome({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  root = null,
} = {}) {
  if (!doc) {
    return { refresh() {}, destroy() {} };
  }

  const targetRoot = root || doc.body || doc.documentElement;
  const storedTheme = readStoredTvTheme(win);
  let currentTheme = applyTvTheme(doc, storedTheme || 'dark', { win, persist: false });
  let restoredStoredTheme = !storedTheme || storedTheme === 'dark';

  let observer = null;
  let rafId = null;
  let destroyed = false;

  const syncWidgetThemes = (fromMutation = false) => {
    if (typeof doc.querySelectorAll !== 'function') return;
    const widgets = Array.from(doc.querySelectorAll('.oac-widget[data-theme]'));
    if (!widgets.length) return;

    if (!restoredStoredTheme && storedTheme === 'light') {
      restoredStoredTheme = true;
      for (const w of widgets) {
        if (w.getAttribute?.('data-theme') !== 'light') {
          const btn = w.querySelector?.('.oac-topbar__theme');
          if (btn && typeof btn.click === 'function') {
            btn.click();
          } else {
            w.setAttribute?.('data-theme', 'light');
          }
        }
      }
      currentTheme = applyTvTheme(doc, 'light', { win, persist: true });
      return;
    }

    if (fromMutation) {
      const changed = widgets.find((w) => {
        const t = w.getAttribute?.('data-theme');
        return (t === 'light' || t === 'dark') && t !== currentTheme;
      });
      if (changed) {
        const nextTheme = normalizeTvTheme(changed.getAttribute('data-theme'));
        currentTheme = applyTvTheme(doc, nextTheme, { win, persist: true });
        for (const w of widgets) {
          if (w !== changed && w.getAttribute?.('data-theme') !== nextTheme) {
            w.setAttribute?.('data-theme', nextTheme);
          }
        }
      }
    } else {
      const first = widgets[0]?.getAttribute?.('data-theme');
      if ((first === 'light' || first === 'dark') && first !== currentTheme) {
        currentTheme = applyTvTheme(doc, first, { win, persist: true });
      }
    }
  };

  const refresh = () => {
    if (destroyed) return;
    injectDeskBarIcons(doc);
    syncStatusBarTooltips(doc);
    enhanceStatusToolbars(doc, win);
    enhanceDrawingRail(doc, win);
    compactIndicatorLegends(doc);
    syncWidgetThemes(false);

    if (typeof doc.querySelectorAll === 'function') {
      for (const overlay of doc.querySelectorAll('.oac-ctx, .oac-dialog, .oac-menu, .oac-tip, .oac-pop, .oac-panel, .oac-panel-dock, .oac-data-window, .oac-quick-entry, .oac-symbol-picker')) {
        localizeOpenAlgoContainer(overlay);
      }
      for (const picker of doc.querySelectorAll('.oac-symbol-picker')) {
        enhanceSymbolPicker(picker);
      }
    }
  };

  const scheduleRefresh = () => {
    if (destroyed || rafId !== null) return;
    if (win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => {
        rafId = null;
        refresh();
      });
    } else {
      refresh();
    }
  };

  refresh();

  const onWinResize = () => scheduleRefresh();
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('resize', onWinResize);
  }

  const ObserverCtor = win?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (ObserverCtor && targetRoot) {
    observer = new ObserverCtor((records) => {
      if (Array.isArray(records) && records.some((r) => r.type === 'attributes' && r.attributeName === 'data-theme')) {
        syncWidgetThemes(true);
      }
      scheduleRefresh();
    });
    observer.observe(targetRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-theme'] });
  }

  return {
    refresh,
    destroy() {
      destroyed = true;
      if (typeof doc.querySelectorAll === 'function') {
        for (const rail of doc.querySelectorAll('.oac-rail')) {
          railControllers.get(rail)?.destroy?.();
        }
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('resize', onWinResize);
      }
      if (rafId !== null && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
}

export default initTvChrome;
