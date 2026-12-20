import { formatWorkspaceStorageError } from './workspace-storage-error.js';
import { formatUserError } from './error-format.js';
import {
  CHART_GRID_LAYOUTS,
  createChartGrid,
  createTimeframePreferences,
  defaultStorage,
} from 'openalgo-charts/widget';
import 'openalgo-charts/transform';
import { Footprint } from 'openalgo-charts/profile';
import {
  WorkspaceRepository,
  createIndexedDbWorkspaceStorage,
  createMemoryWorkspaceStorage,
  parseWorkspacePayload,
} from 'openalgo-charts/workspace';
import { createChartInteractions } from './chart-interactions.js';
import { deskClient } from './desk-client.js';
import { createLiquidityHeatmapController } from './liquidity-heatmap.js';
import { createMarketFeed, groupRows } from './market-data.js';
import {
  DEFAULT_FOOTPRINT_ESTIMATE_METHOD,
  createFootprintEstimator,
  estimateBaseStep,
  isEstimableInterval,
  selectEstimateBars,
  supportsFootprintEstimate,
} from './footprint-estimate.js';
import {
  createRawTickCache,
  reaggregateFootprintBars,
  reaggregateFromRawTicks,
  computeRowTicksForTargetRows,
  computeRowTicksForPriceStep,
  estimateFootprintRowMetrics,
} from './footprint-calc.js';
import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_BUCKET_SCHEMA_VERSION,
  loadFootprintSettings,
  saveFootprintSettings,
  normalizeFootprintSettings,
  toFootprintPrimitiveOptions,
  createFootprintSettingsController,
  resolveFootprintRowConfig,
  stepFootprintRowConfig,
  stepFootprintFontSize,
  loadSymbolFootprintRowSettings,
  saveSymbolFootprintRowSettings,
  migrateLegacyCryptoFootprintRowSettings,
} from './footprint-settings.js';
import {
  FOOTPRINT_KOREAN_TABLE_LABELS,
  TradingViewFootprint,
  computeReadableRowTicks,
  computeFootprintVisibleRange,
  computeFootprintBarSpacing,
  computeAdaptiveFootprintLayout,
  createFootprintRowBar,
  hideBaseSeriesForFootprint,
  restoreBaseSeriesForFootprint,
  enrichFootprintBarsWithOhlc,
  saveFootprintViewport,
  restoreFootprintViewport,
  applyFootprintVerticalFit,
  FOOTPRINT_AUTO_TARGET_BAR_SPACING,
} from './footprint-view.js';
import { loadHeatmapSettings } from './heatmap-settings.js';
import { attachDataWindowPrecision, mountIndicatorLegend } from './indicator-legend.js';
import { translateIndicatorParam } from './indicator-param-ko.js';
import { attachIndicatorExchangeTimezone } from './indicator-timezone.js';
import { attachDrawingAlerts, DRAWING_ALERT_TRANSLATIONS } from './drawing-alerts.js';
import { attachDrawingTextEditor, patchFilledDrawingHitTest } from './drawing-usability.js';
import { chartIntervals, markets, timeframe } from './markets.js';
import { renderQualityBadge } from './status-ui.js';
import { createTpoController } from './tpo.js';
import { resolveAdaptiveSessionConfig } from './tpo-calc.js';
import {
  TRIPLE_BOTTOM_MARGIN_PAD_PX,
  computeTpoTablePixelHeight,
  computeTripleOverlayBottomLayout,
  loadTripleOverlayTablesPref,
  normalizeTripleOverlayTablesPref,
  saveTripleOverlayTablesPref,
  syncTripleTablesToggleElement,
} from './triple-overlay-layout.js';

const WORKSPACE_NAMESPACE = 'market-desk-workspaces-v1';
const WORKSPACE_DB_NAME = 'market-desk-workspaces';
const WORKSPACE_META_KEY = 'market-desk-workspaces-meta-v1';
const TIMEFRAME_PREFS_KEY = 'market-desk-timeframes';
const TIMEZONE_STORAGE_KEY = 'market-desk-timezone';
const DEFAULT_PRESET = '1x1';
const DEFAULT_INTERVALS = ['1m', '5m', '15m', '1h', 'D'];
const DEFAULT_RANGES = [
  { id: '1D', label: '1D', interval: '5m', unit: 'session', count: 1 },
  { id: '5D', label: '5D', interval: '1h', unit: 'session', count: 5 },
];
const FOOTPRINT_STYLES = new Set(['profile', 'heatmap', 'ladder']);
const FOOTPRINT_TABLE_HEIGHT_PX = 96;
const FOOTPRINT_VIEWPORT_SETTLE_MS = 400;
const TPO_TABLE_FALLBACK_HEIGHT_PX = 127;
const TPO_COMPACT_TABLE_OPTIONS = Object.freeze({
  tableRowHeight: 15,
  tableSessionRowHeight: 16,
  outsideVaAlpha: 0.56,
  showTimezoneTag: true,
  showReadabilityNotice: true,
});
const FOOTPRINT_READABILITY_OPTIONS = Object.freeze({
  showCandle: true,
  tableLabelWidth: 112,
  statsRowHeight: 16,
  font: 10,
  minTextHeight: 14,
  textFade: 4,
  textColor: '#eef2f8',
  compactNumbers: true,
  buyColor: '#1b8a7a',
  sellColor: '#b5495d',
});
const DEFAULT_CELL_TPO_OPTIONS = Object.freeze({
  session: '4h',
  sessionMode: 'utc',
  exchangeTimezone: 'UTC',
  customStartTime: '09:00',
  customEndTime: '15:30',
  rthOnly: false,
  blockMinutes: 30,
  rowSizeMode: 'auto',
  rowSize: 10,
  rowTicks: 10,
  rowCount: 40,
  valueAreaPct: 70,
  ibPeriods: 2,
  showInitialBalance: true,
  showIbExtension: false,
  displayMode: 'auto',
  splitProfile: false,
  showSinglePrints: true,
  showPoc: true,
  showValueArea: true,
  fillValueArea: true,
  showMid: true,
  showPoorHighLow: true,
  showNakedPoc: true,
  extendPoc: false,
  extendVa: false,
  profilePosition: 'left',
  blockWidth: 5,
  colorScheme: 'gradient',
  dimCandles: true,
  showSummaryTable: true,
  tableRows: Object.freeze([
    'vaRange',
    'vah',
    'val',
    'poc',
    'tpoAbovePoc',
    'tpoBelowPoc',
    'rotationFactor',
  ]),
});

const TPO_SESSION_VALUES = new Set(['auto', '30m', '1h', '2h', '4h', '8h', '1d', '1w', '1m', 'custom']);
const TPO_SESSION_MODES = new Set(['utc', 'kst', 'exchange']);
const TPO_BLOCK_MINUTE_VALUES = new Set(['auto', 5, 15, 30, 60]);
const TPO_ROW_SIZE_MODES = new Set(['auto', 'ticks', 'rows', 'manual']);
const TPO_DISPLAY_MODES = new Set(['auto', 'blocks', 'letters']);
const TPO_PROFILE_POSITIONS = new Set(['left', 'right']);
const TPO_COLOR_SCHEMES = new Set(['gradient', 'mono', 'cool', 'warm']);
const TPO_TABLE_ROW_KEYS = new Set([
  'vaRange',
  'vah',
  'val',
  'poc',
  'tpoAbovePoc',
  'tpoBelowPoc',
  'rotationFactor',
  'volume',
  'hlRange',
  'totalTpo',
  'ibHigh',
  'ibLow',
  'ibRange',
]);

function normalizeTpoSessionModeValue(value, fallback = DEFAULT_CELL_TPO_OPTIONS.sessionMode) {
  const raw = String(value ?? '').trim().toLowerCase();
  return TPO_SESSION_MODES.has(raw) ? raw : fallback;
}

function normalizeTpoTimeHHMM(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return fallback;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function tpoBlockMinutesToInterval(blockMinutes) {
  if (blockMinutes === 5) return '5m';
  if (blockMinutes === 15) return '15m';
  if (blockMinutes === 60) return '1h';
  return '30m';
}

function resolveMarketExchangeTimezone(market) {
  if (market === 'kr' || market === 'upbit') return 'Asia/Seoul';
  if (market === 'us') return 'America/New_York';
  return 'UTC';
}

function resolveCellExchangeTimezone(options, market) {
  const explicit = typeof options?.exchangeTimezone === 'string' ? options.exchangeTimezone.trim() : '';
  if (explicit && explicit !== 'UTC') return explicit;
  const marketTz = resolveMarketExchangeTimezone(market);
  return marketTz !== 'UTC' ? marketTz : (explicit || 'UTC');
}

const {
  'Create drawing alert...': _r04CreateDrawingAlertLabel,
  ...MERGED_DRAWING_ALERT_TRANSLATIONS
} = DRAWING_ALERT_TRANSLATIONS;

export const CHART_LABELS = Object.freeze({
  ...MERGED_DRAWING_ALERT_TRANSLATIONS,
  // Topbar / timeframes / chart types / layouts
  Timeframes: '봉 주기',
  'Add custom interval': '사용자 지정 봉 추가',
  'Other intervals': '기타 주기',
  Ticks: '틱',
  Seconds: '초',
  Minutes: '분',
  Hours: '시간',
  Days: '일',
  Weeks: '주',
  Months: '월',
  'Interval {code}': '{code} 주기',
  'Remove {code}': '{code} 제거',
  'Add {code} to favorites': '{code} 즐겨찾기 추가',
  'Remove {code} from favorites': '{code} 즐겨찾기 해제',
  Indicators: '지표',
  'Indicators...': '지표...',
  'Search indicators': '지표 검색',
  'Running studies': '적용된 지표',
  'No running studies': '적용된 지표가 없습니다',
  'Add a study to the chart': '차트에 지표 추가',
  'Added {name}': '{name} 추가됨',
  'on chart': '적용됨',
  'on chart x{count}': '적용됨 ×{count}',
  'one instance on the chart': '차트에 1개 적용됨',
  '{count} instances on the chart': '차트에 {count}개 적용됨',
  'No match': '일치하는 항목 없음',
  'No indicators are registered. Import the indicators tier to fill this list.': '등록된 지표가 없습니다.',
  Templates: '템플릿',
  Done: '완료',
  Other: '기타',
  Studies: '지표',
  Study: '지표',
  // Indicator categories
  Momentum: '모멘텀',
  Trend: '추세',
  Volatility: '변동성',
  Volume: '거래량',
  // Alerts (Create drawing alert... is owned by R04)
  Alerts: '차트 알림',
  'Alerts...': '알림...',
  'Create alert': '알림 만들기',
  'Create alert at {price}...': '{price}에 알림 만들기...',
  'Create study alert...': '지표 알림 만들기...',
  'Edit alert': '알림 수정',
  'Chart alerts': '차트 알림',
  'No alerts. Create an alert for this chart.': '등록된 알림이 없습니다.',
  'Study plot': '지표 출력',
  'Drawing level': '작도 레벨',
  'Candle condition': '봉 패턴',
  Source: '대상',
  Condition: '조건',
  Threshold: '기준값',
  Evaluate: '평가 시점',
  Crossing: '양방향 돌파',
  'Crossing up': '상향 돌파',
  'Crossing down': '하향 돌파',
  'Bar close': '봉 마감',
  'Intrabar touch': '봉 진행 중',
  'Every match': '조건 충족 시마다',
  Once: '한 번',
  Active: '활성',
  Triggered: '발동됨',
  Expired: '만료됨',
  Expires: '만료',
  // Layouts & linking
  'One chart': '단일 차트',
  'Two columns': '2분할 (좌우)',
  'Two rows': '2분할 (상하)',
  'Three columns': '3분할 (가로)',
  'Three rows': '3분할 (세로)',
  'Two by two': '4분할',
  'Four columns': '4분할 (가로)',
  'Four rows': '4분할 (세로)',
  'Three by three': '9분할',
  'Four by four': '16분할',
  'Large left, two on the right': '좌측 대형 + 우측 2분할',
  'Large right, two on the left': '우측 대형 + 좌측 2분할',
  'Large top, two below': '상단 대형 + 하단 2분할',
  'Large bottom, two above': '하단 대형 + 상단 2분할',
  Link: '연동',
  Crosshair: '십자선',
  'Time range': '시간축',
  // Chart types
  Candles: '캔들',
  'Hollow candles': '할로우 캔들',
  Bars: '바',
  'High-low': '고가-저가',
  'Volume candles': '거래량 캔들',
  Line: '라인',
  'Line with markers': '마커 라인',
  'Step line': '계단형 라인',
  Area: '영역',
  'HLC area': 'HLC 영역',
  Baseline: '기준선',
  'Point and figure': '포인트 앤 피겨',
  Kagi: '카기',
  'Chart type': '차트 유형',
  // Context menu & pane / drawing actions
  'Properties...': '속성...',
  Properties: '속성',
  'Properties of the selection...': '선택 항목 속성...',
  'Copy drawing': '작도 복사',
  'Copy {count} drawings': '작도 {count}개 복사',
  'Cut drawing': '작도 잘라내기',
  'Cut {count} drawings': '작도 {count}개 잘라내기',
  Duplicate: '복제',
  Paste: '붙여넣기',
  'Nothing to paste': '붙여넣을 항목 없음',
  Lock: '잠금',
  'Lock drawing': '작도 잠금',
  'Lock {name}': '{name} 잠금',
  Locked: '잠김',
  Unlock: '잠금 해제',
  'Unlock drawing': '작도 잠금 해제',
  'Unlock {name}': '{name} 잠금 해제',
  Unlocked: '잠금 해제됨',
  Hide: '숨기기',
  'Hide drawing': '작도 숨기기',
  'Hide {name}': '{name} 숨기기',
  Hidden: '숨김',
  Show: '표시',
  'Show drawing': '작도 표시',
  'Show {name}': '{name} 표시',
  Visible: '표시됨',
  Order: '순서',
  'Bring to front': '맨 앞으로 가져오기',
  'Send to back': '맨 뒤로 보내기',
  'In front of the series': '차트 앞에 표시',
  'Behind the series': '차트 뒤에 표시',
  Delete: '삭제',
  'Delete drawing': '작도 삭제',
  'Delete {count} drawings': '작도 {count}개 삭제',
  'Delete {name}': '{name} 삭제',
  Remove: '제거',
  'Remove {name}': '{name} 제거',
  'Remove all drawings ({count})': '모든 작도 삭제 ({count})',
  'Removed {count} drawing': '작도 {count}개 삭제됨',
  'Removed {count} drawings': '작도 {count}개 삭제됨',
  'No drawings to remove': '삭제할 작도가 없습니다',
  'Move pane up': '창 위로 이동',
  'Move pane down': '창 아래로 이동',
  'Collapse pane': '창 접기',
  'Expand pane': '창 펼치기',
  'at the top': '맨 위',
  'at the bottom': '맨 아래',
  'price pane stays on top': '가격 창은 항상 상단 유지',
  'Price pane': '가격 창',
  'Pane {number}': '창 {number}',
  'Move {name} to a new pane': '{name}을(를) 새 창으로 이동',
  'Move {name} to the price pane': '{name}을(를) 가격 창으로 이동',
  'Bring {name} forward': '{name} 앞으로 가져오기',
  'Send {name} backward': '{name} 뒤로 보내기',
  'Fit all bars': '전체 봉 맞춤',
  'Reset view': '화면 초기화',
  'Axis settings...': '축 설정...',
  'Edit levels...': '레벨 편집...',
  'Edit text': '텍스트 편집',
  'Select all ({count})': '전체 선택 ({count})',
  'Settings...': '설정...',
  Settings: '설정',
  'Chart settings': '차트 설정',
  'Settings for {name}': '{name} 설정',
  '{name} settings': '{name} 설정',
  '{name} settings...': '{name} 설정...',
  // Drawing toolbar & rail tooltips
  'Drawing tools': '작도 도구',
  'Drawing toolbar': '작도 도구모음',
  'Hide drawing tools': '작도 도구 숨기기',
  'Show drawing tools': '작도 도구 표시',
  'More drawing actions': '작도 추가 작업',
  'Drawing actions': '작도 작업',
  Cursor: '커서',
  Draw: '작도',
  Drawing: '작도',
  'Magnet off': '자석 끄기',
  'Magnet: {mode}': '자석: {mode}',
  'Click to switch the magnet off': '클릭하여 자석 끄기',
  'Magnet weak: snaps when O/H/L/C is within a few pixels': '약한 자석: 시가/고가/저가/종가 근처에 스냅',
  'Magnet strong: every anchor lands on the nearest O/H/L/C': '강한 자석: 모든 점이 가장 가까운 시가/고가/저가/종가에 스냅',
  'Click for weak: snaps when O/H/L/C is within a few pixels': '클릭하여 약한 자석 켜기',
  'Click for strong: snaps when O/H/L/C is within a few pixels': '클릭하여 강한 자석 켜기',
  'Click for strong: every anchor lands on the nearest O/H/L/C': '클릭하여 강한 자석 켜기',
  'Magnet weak: snaps when a bar or study value is within a few pixels': '약한 자석: 봉 또는 지표 값 근처에 스냅',
  'Magnet strong: every anchor lands on the nearest bar or study value': '강한 자석: 모든 점이 가장 가까운 봉 또는 지표 값에 스냅',
  'Click for weak: snaps when a bar or study value is within a few pixels': '클릭하여 약한 자석 켜기',
  'Click for strong: every anchor lands on the nearest bar or study value': '클릭하여 강한 자석 켜기',
  'Keep tool active': '도구 계속 유지',
  'Keep tool active: {mode}': '도구 계속 유지: {mode}',
  'Keep tool armed': '도구 계속 유지',
  'Stay: {mode}': '유지: {mode}',
  'Off: one drawing per pick': '끄기: 한 번만 그리기',
  'On: the tool stays active after each drawing': '켜기: 작도 후에도 도구 유지',
  'On: the tool stays armed after each drawing': '켜기: 작도 후에도 도구 유지',
  'Tools stay active after each drawing': '작도 후에도 도구 유지',
  'Tools stay armed after each drawing': '작도 후에도 도구 유지',
  'One drawing per pick': '한 번만 그리기',
  '{group}: chevron for the rest': '{group}: 화살표 클릭 시 하위 도구 표시',
  '{group}: chevron for the rest. Double-click keeps it active': '{group}: 화살표로 하위 도구 표시 (더블클릭 시 도구 유지)',
  '{group}: chevron for the rest. Double-click keeps it armed': '{group}: 화살표로 하위 도구 표시 (더블클릭 시 도구 유지)',
  '{name} stays active until Escape': '{name} 유지 중 (Esc로 해제)',
  '{name} stays armed until Escape': '{name} 유지 중 (Esc로 해제)',
  'Right-click to remove all': '우클릭하여 모두 삭제',
  'Select one first. Right-click to remove all': '먼저 선택하세요. 우클릭하여 모두 삭제',
  'Pin to rail': '도구모음에 고정',
  'Unpin from rail': '도구모음 고정 해제',
  'Pinned. Right-click to unpin': '고정됨 (우클릭으로 해제)',
  Undo: '실행 취소',
  Redo: '다시 실행',
  'Line width': '선 굵기',
  'Line width: {value}': '선 굵기: {value}',
  'Line style': '선 스타일',
  'Line style: {style}': '선 스타일: {style}',
  Solid: '실선',
  Dashed: '파선',
  Dotted: '점선',
  Color: '색상',
  'Color: {value}': '색상: {value}',
  Custom: '사용자 지정',
  Width: '굵기',
  Behavior: '동작',
  'Extend left': '왼쪽 연장',
  'Extend right': '오른쪽 연장',
  'Show stats': '통계 표시',
  Selected: '선택됨',
  Focus: '초점',
  Deselect: '선택 해제',
  Earlier: '뒤로',
  Later: '앞으로',
  'Group selected': '선택 항목 그룹화',
  'Save as default for this tool': '이 도구의 기본값으로 저장',
  'Forget the default for this tool': '이 도구의 기본값 초기화',
  'Save as template...': '템플릿으로 저장...',
  'Save as template': '템플릿으로 저장',
  'Template name': '템플릿 이름',
  'Enter a name': '이름 입력',
  'Apply {name}': '{name} 적용',
  // Common dialog / tabs / form labels
  Inputs: '입력값',
  Style: '스타일',
  Levels: '레벨',
  Coordinates: '좌표',
  // Indicator settings labels
  Overbought: '과매수',
  Oversold: '과매도',
  'Overbought 1': '과매수 1',
  'Overbought 2': '과매수 2',
  'Oversold 1': '과매도 1',
  'Oversold 2': '과매도 2',
  'Overbought Line': '과매수선',
  'Oversold Line': '과매도선',
  Background: '배경',
  'Middle Background': '중앙 배경',
  Length: '기간',
  Timeframe: '시간프레임',
  Opacity: '투명도',
  Thickness: '굵기',
  'Plot style': '표시 스타일',
  Offset: '오프셋',
  Fast: '단기',
  Slow: '장기',
  Signal: '시그널',
  'Signal line': '시그널선',
  Signals: '시그널',
  Histogram: '히스토그램',
  'Histogram up': '상승 히스토그램',
  'Histogram up (weakening)': '상승 히스토그램 (약화)',
  'Histogram down': '하락 히스토그램',
  'Histogram down (weakening)': '하락 히스토그램 (약화)',
  Basis: '기준선',
  Bands: '밴드',
  'Upper Band': '상단 밴드',
  'Lower Band': '하단 밴드',
  'Middle Band': '중간 밴드',
  'Upper Bollinger Band': '볼린저 상단 밴드',
  'Lower Bollinger Band': '볼린저 하단 밴드',
  Smoothing: '평활화',
  Oscillator: '오실레이터',
  Divergence: '다이버전스',
  'Zero Line': '기준선 (0)',
  'Compute on': '계산 기준',
  'Chart bars': '차트 봉',
  'Underlying bars': '원본 봉',
  StdDev: '표준편차',
  Constant: '상수',
  Type: '유형',
  Text: '텍스트',
  Label: '라벨',
  'Show labels': '라벨 표시',
  Ratio: '비율',
  'Add level': '레벨 추가',
  'Remove level': '레벨 삭제',
  OK: '확인',
  Cancel: '취소',
  Close: '닫기',
  Save: '저장',
  Reset: '초기화',
  'Reset all': '모두 초기화',
  Defaults: '기본값',
  'Restore defaults': '기본값 복원',
  'Restore this tab': '이 탭 초기화',
  Edit: '편집',
  Enable: '사용',
  Disable: '사용 안 함',
  Enabled: '사용 중',
  Disabled: '비활성',
  Add: '추가',
  Search: '검색',
  Searching: '검색 중',
  Loading: '불러오는 중',
  Retry: '다시 시도',
  Dismiss: '닫기',
  Finish: '완료',
  More: '더보기',
  // Navigation, Objects, Data, Capture, Theme, Scale
  'Go to': '이동',
  Go: '이동',
  Date: '날짜',
  Range: '기간',
  From: '시작',
  To: '종료',
  Time: '시각',
  'From time': '시작 시각',
  'To time': '종료 시각',
  Objects: '작도',
  'Chart objects': '차트 개체',
  'Search objects': '개체 검색',
  'No objects on this chart.': '차트에 개체가 없습니다.',
  'No objects match your search.': '검색과 일치하는 개체가 없습니다.',
  Data: '데이터',
  'Download CSV': 'CSV 다운로드',
  'Download PNG': 'PNG 다운로드',
  'Download SVG': 'SVG 다운로드',
  'Download chart data (CSV)': '차트 데이터 다운로드 (CSV)',
  'Copy image': '이미지 복사',
  'Chart copied': '차트 이미지가 복사되었습니다',
  Capture: '캡처',
  'Capture chart': '차트 캡처',
  'PNG, SVG, CSV or the clipboard': 'PNG, SVG, CSV 또는 클립보드',
  Compare: '비교',
  'Compare with': '비교 종목',
  Screenshot: '스크린샷',
  Fullscreen: '전체화면',
  'Full screen': '전체화면',
  'Leave full screen': '전체화면 종료',
  Theme: '테마',
  Dark: '다크',
  Light: '라이트',
  'Dark theme': '다크 테마',
  'Light theme': '라이트 테마',
  'Switch to the dark theme': '다크 테마로 전환',
  'Switch to the light theme': '라이트 테마로 전환',
  Scale: '스케일',
  'Auto-fit to the data': '데이터에 자동 맞춤',
  'Fit primary prices only': '가격 차트만 맞춤',
  Invert: '반전',
  Price: '가격',
  'Price chart': '가격 차트',
  Vol: '거래량',
  Symbol: '종목',
  Symbols: '종목',
  Interval: '주기',
  Session: '세션',
  'Regular hours': '정규장',
  'Extended hours': '시간외 포함',
  'Regular hours only': '정규장만',
  'With extended hours': '시간외 포함',
  'Source default': '데이터 기본값',
  'Keyboard shortcuts': '단축키',
  '{count} bar': '{count}봉',
  '{count} bars': '{count}봉',
  '{count} object': '개체 {count}개',
  '{count} objects': '개체 {count}개',
  '{count} alert': '알림 {count}개',
  '{count} alerts': '알림 {count}개',
  'No data': '데이터 없음',
  // Rail group & section headers
  Lines: '추세선',
  'Horizontal and vertical': '수평·수직선',
  Channels: '채널',
  Pitchforks: '피치포크',
  'Fibonacci and Gann': '피보나치·간',
  Fibonacci: '피보나치',
  Gann: '간',
  Shapes: '도형',
  Paths: '경로',
  Cycles: '사이클',
  Patterns: '패턴',
  'Elliott waves': '엘리엇 파동',
  'Harmonic patterns': '하모닉 패턴',
  'Geometric studies': '기하학 도구',
  'Arrows and marks': '화살표·마크',
  Arrows: '화살표',
  Marks: '마크',
  Forecasting: '예측·포지션',
  'Volume studies': '거래량 분석',
  Measurers: '측정 도구',
  'Text and notes': '텍스트·메모',
  Brushes: '브러시',
  // Library data status, errors, loading, empty & navigation labels (placeholders preserved)
  Loading: '불러오는 중',
  Ready: '준비됨',
  Stale: '갱신 필요',
  Unsupported: '지원되지 않음',
  Retry: '다시 시도',
  'Retry chart data': '차트 데이터 다시 불러오기',
  'Retry older history': '이전 데이터 다시 불러오기',
  'Retry {name}': '{name} 다시 시도',
  'Could not load': '불러오지 못했습니다',
  'Could not load {symbol} {interval}': '{symbol} {interval} 데이터를 불러오지 못했습니다',
  'Could not load {symbol} {interval}: {error}': '{symbol} {interval} 데이터를 불러오지 못했습니다: {error}',
  'Could not load history: {error}': '과거 데이터를 불러오지 못했습니다: {error}',
  'Could not load older history': '이전 과거 데이터를 불러오지 못했습니다',
  'Loading {symbol} {interval}': '{symbol} {interval} 불러오는 중',
  'Loading history': '과거 데이터 불러오는 중',
  'Loading older history': '이전 과거 데이터 불러오는 중',
  'Refreshing {symbol} {interval}': '{symbol} {interval} 새로고침 중',
  'No bars for {symbol} {interval}': '{symbol} {interval} 봉 데이터가 없습니다',
  'No bars at or after {date}': '{date} 이후 봉 데이터가 없습니다',
  'No bars between {from} and {to}': '{from} ~ {to} 구간에 봉 데이터가 없습니다',
  'No older bars were found before {date}': '{date} 이전 봉 데이터가 없습니다',
  'History is stale for {symbol} {interval}': '{symbol} {interval} 데이터가 오래되었습니다',
  'History is stale. Refreshing {symbol} {interval}': '데이터가 오래되어 {symbol} {interval} 새로고침 중',
  'History starts at {date}': '과거 데이터 시작: {date}',
  'The history limit stops at {date}': '과거 데이터 조회 한계: {date}',
  'History retention limit reached': '과거 데이터 보관 한계에 도달했습니다',
  'Older history cannot load now. Showing from {date}': '이전 데이터를 지금 불러올 수 없어 {date}부터 표시합니다',
  'Not available from this source: {variant}': '이 데이터 소스에서 지원하지 않습니다: {variant}',
  'Wait for this chart to finish loading its data': '차트 데이터 로딩이 끝날 때까지 기다려 주세요',
  'The chart layout could not be saved': '차트 레이아웃을 저장하지 못했습니다',
  'The chart layout could not be saved: {error}': '차트 레이아웃을 저장하지 못했습니다: {error}',
  'The saved layout could not be restored: {error}': '저장된 레이아웃을 복원하지 못했습니다: {error}',
  'Saved chart settings could not be written: {error}': '차트 설정을 저장하지 못했습니다: {error}',
  'Saved chart settings could not be read, so changes are kept for this session only: {error}': '저장된 차트 설정을 읽지 못해 이번 세션에서만 변경이 유지됩니다: {error}',
  'The drawings for {instrument} could not be saved': '{instrument} 작도를 저장하지 못했습니다',
  'The drawing template could not be saved: {error}': '작도 템플릿을 저장하지 못했습니다: {error}',
  'Drawing templates could not be loaded': '작도 템플릿을 불러오지 못했습니다',
  'The image could not be saved: {error}': '이미지를 저장하지 못했습니다: {error}',
  'Copy failed: {error}': '복사하지 못했습니다: {error}',
  'Data export failed: {error}': '데이터 내보내기에 실패했습니다: {error}',
  'unknown error': '알 수 없는 오류',
  'Zoom out': '축소',
  'Zoom in': '확대',
  'Reset view': '화면 초기화',
  'Move left': '왼쪽으로 이동',
  'Move right': '오른쪽으로 이동',
  'Pan left': '왼쪽으로 이동',
  'Pan right': '오른쪽으로 이동',
  'Pan up': '위로 이동',
  'Pan down': '아래로 이동',
  Dismiss: '닫기',
  Close: '닫기',
  Cancel: '취소',
  Save: '저장',
  Delete: '삭제',
  Done: '완료',
  OK: '확인',
  Search: '검색',
  Settings: '설정',
  Indicators: '지표',
  Alerts: '알림',
  Theme: '테마',
  // U5: Objects panel & Data window residual English UI strings
  'Search name, type or pane': '이름, 유형 또는 패널 검색',
  'Search objects': '객체 검색',
  'Chart objects': '차트 객체',
  'Group name': '그룹 이름',
  'Group selected': '선택 항목 그룹화',
  Earlier: '뒤로',
  Later: '앞으로',
  'Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.': '각 패널은 뒤에서 앞으로 정렬됩니다. 행을 드래그하거나 Alt+방향키로 순서를 바꿀 수 있습니다.',
  'Move {name} earlier': '{name} 뒤로 이동',
  'Move {name} later': '{name} 앞으로 이동',
  'Add {name} to selection': '{name} 선택에 추가',
  'Remove {name} from selection': '{name} 선택에서 제거',
  'Select {name}': '{name} 선택',
  'Move {name} to pane': '{name} 패널 이동',
  'New pane': '새 패널',
  Deselect: '선택 해제',
  Select: '선택',
  Selected: '선택됨',
  Visible: '표시',
  Hidden: '숨김',
  Locked: '잠김',
  Unlocked: '잠금 해제됨',
  Focus: '초점',
  'Could not move object': '객체를 이동할 수 없습니다',
  'Could not reorder object': '객체 순서를 변경할 수 없습니다',
  'Behind the series': '차트 뒤로',
  'Above {name}': '{name} 위',
  'a hidden study': '숨겨진 지표',
  'No objects': '객체가 없습니다',
  'No matching objects': '일치하는 객체가 없습니다',
  'No drawings': '작도가 없습니다',
  object: '객체',
  visibility: '표시 여부',
  'Data window': '데이터 창',
  Price: '가격',
  'Open interest': '미결제약정',
  Unavailable: '데이터 없음',
  'No bars for {range}': '{range} 구간의 봉이 없습니다',
  '{range}: {from} to {to}': '{range}: {from} ~ {to}',
  'Unknown timezone: {zone}': '알 수 없는 시간대: {zone}',
  'Timezone: {zone}': '시간대: {zone}',
  'Range {range}': '기간 {range}',
  'Range, time and scale': '기간, 시간대 및 스케일',
  'This chart takes no preset ranges': '이 차트는 기본 기간을 지원하지 않습니다',
  'The zone the time axis and the sessions are read in': '시간축과 거래 세션 표시에 사용되는 시간대',
  'Nothing is plotted on the price scale yet': '가격 축에 표시된 데이터가 없습니다',
  'Enter a symbol': '종목을 입력하세요',
  'Enter a recognized interval': '올바른 주기를 입력하세요',
  'Search drawings': '작도 검색',
  'Drawing group': '작도 그룹',
  'All tools': '전체 도구',
  Favorites: '즐겨찾기',
  'No drawing tools found': '작도 도구를 찾을 수 없습니다',
  'Pin {name} to rail': '{name} 도구 모음에 고정',
  'Chart information': '차트 정보',
  'Resize information panel': '정보 패널 크기 조절',
  'One trading session': '1 거래 세션',
  '{count} trading sessions': '{count} 거래 세션',
  'One month': '1개월',
  '{count} months': '{count}개월',
  'One year': '1년',
  '{count} years': '{count}년',
  'Year to date': '연초 대비(YTD)',
  'All history': '전체 기간',
  // Fibonacci tools (missing English names)
  'Fib Extension (Two Point)': '피보나치 확장 (2점)',
  'Fib Speed Resistance Fan': '피보나치 스피드 저항 팬',
  'Trend Fib Time': '추세 기반 피보나치 시간',
  'Fib Speed Resistance Arcs': '피보나치 스피드 저항 호',
  // Drawing & Text Properties dialog (Style & Coordinates tabs)
  Fill: '채우기',
  Behavior: '동작',
  Visibility: '표시 여부',
  Width: '두께',
  'Edit text...': '텍스트 편집...',
  'Text color': '텍스트 색상',
  'Font size': '글꼴 크기',
  Font: '글꼴',
  Sans: '고딕 (Sans)',
  Serif: '명조 (Serif)',
  Mono: '고정폭 (Mono)',
  Bold: '굵게',
  Italic: '기울임',
  Align: '가로 정렬',
  Left: '왼쪽',
  Center: '가운데',
  Right: '오른쪽',
  'Vertical align': '세로 정렬',
  Top: '위',
  Middle: '가운데',
  Bottom: '아래',
  Wrap: '자동 줄바꿈',
  'Wrap width': '줄바꿈 너비',
  'Background color': '배경 색상',
  'Background opacity': '배경 투명도',
  Border: '테두리',
  'Border color': '테두리 색상',
  'Border width': '테두리 두께',
  Anchor: '고정 기준',
  'Time and price': '시간 및 가격',
  Screen: '화면 고정',
  'Plate color': '배경판 색상',
  'Plate opacity': '배경판 투명도',
  'Label position': '라벨 위치',
  Inside: '안쪽',
  Outside: '바깥쪽',
  'Text (blank shows the price)': '텍스트 (비워 두면 가격 표시)',
  'Drawing text': '작도 텍스트',
  'Select a text drawing first': '먼저 텍스트 작도를 선택하세요',
  'That text is off the chart': '해당 텍스트가 차트 화면 밖에 있습니다',
  Palette: '팔레트',
  Custom: '사용자 지정',
  Recent: '최근 색상',
  'read-only': '읽기 전용',
  "The anchor changes only while the drawing's pane is on screen": '작도가 속한 패널이 화면에 표시될 때만 고정 기준을 변경할 수 있습니다',
  'Point {number}': '지점 {number}',
  '{field} of point {number}': '지점 {number}의 {field}',
  'Times are on the chart clock, {zone}.': '시간은 차트 기준 시간대({zone})로 표시됩니다.',
  'Pinned to the screen: its anchors are not a time and a price.': '화면에 고정됨: 기준점이 시간과 가격이 아닙니다.',
  'A freehand stroke has {count} points. Move it on the chart.': '자유선에는 {count}개의 지점이 있습니다. 차트에서 직접 이동하세요.',
  'Enter a date and a time on the chart clock': '차트 기준 시간대의 날짜와 시간을 입력하세요',
  'Enter a price as a number': '가격을 숫자로 입력하세요',
  'A logarithmic scale needs a price above zero': '로그 스케일에서는 0보다 큰 가격이 필요합니다',
  // R11 b9: Go-to-Date, Drawing Properties & Level Editor residual English labels
  'Dates are in {zone}.': '날짜 기준: {zone}.',
  'Times are in {zone}. A blank time is the start of the day, or its end for To.': '시간 기준: {zone}. 시각을 비워두면 시작은 하루의 처음, 종료는 하루의 끝으로 적용됩니다.',
  'Enter a valid date': '올바른 날짜를 입력하세요',
  'The end must not be before the start': '종료 시각은 시작 시각보다 이전일 수 없습니다',
  'Showing {from} to {to}': '{from} ~ {to} 구간 표시 중',
  'Showing {date}': '{date} 위치 표시 중',
  'Drawing actions': '작도 작업',
  'Properties of the selection...': '선택 항목 설정...',
  'Select a drawing first': '먼저 작도를 선택하세요',
  '{count} drawings': '작도 {count}개',
  'These drawings share no settings.': '선택한 작도 간 공통 설정이 없습니다.',
  protected: '보호됨',
  'Edit text': '텍스트 편집',
  'Edit levels...': '레벨 편집...',
  'Show labels': '라벨 표시',
  'Add level': '레벨 추가',
  'No levels. Add one, or reset to the defaults.': '레벨이 없습니다. 레벨을 추가하거나 기본값으로 초기화하세요.',
  'Select a drawing with levels first': '먼저 레벨이 있는 작도를 선택하세요',
  'Level {level} enabled': '{level} 레벨 사용',
  'Level {level} ratio': '{level} 레벨 비율',
  'Level {level} color': '{level} 레벨 색상',
  'Level {level} label': '{level} 레벨 라벨',
  'Remove level {level}': '{level} 레벨 삭제',
  // R12 c19: Context menu, topbar, tooltips, disabled reasons & quick-entry
  'Chart menu': '차트 메뉴',
  'Chart controls': '차트 컨트롤',
  'Chart header': '차트 헤더',
  'Chart toolbar': '차트 도구모음',
  'Chart grid': '차트 분할',
  Charts: '차트',
  '1 chart': '차트 1개',
  '{count} charts': '차트 {count}개',
  'Chart {index}': '차트 {index}',
  'Chart {index}, linked in {name}': '차트 {index} ({name} 연동)',
  'Chart {index}, not linked': '차트 {index} (미연동)',
  'Linked in {name}': '{name} 연동됨',
  'Not linked': '미연동',
  'Group {letter}': '그룹 {letter}',
  'There is only one chart': '차트가 하나뿐입니다',
  'The grid shows one chart at a time at this width': '현재 화면 폭에서는 차트가 하나씩 표시됩니다',
  Tools: '도구',
  'Every chart': '전체 차트',
  'Copy image of every chart': '전체 차트 이미지 복사',
  'Download PNG of every chart': '전체 차트 PNG 다운로드',
  'Every chart copied': '전체 차트 이미지가 복사되었습니다',
  'Saved a PNG of every chart': '전체 차트 PNG를 저장했습니다',
  'Chart data download started': '차트 데이터 다운로드를 시작했습니다',
  'The browser refused full screen': '브라우저에서 전체화면을 허용하지 않았습니다',
  'The canvas produced no image': '차트 이미지를 생성하지 못했습니다',
  'This runtime cannot save files': '현재 환경에서는 파일을 저장할 수 없습니다',
  'The chart changed; reopen Capture for its current source': '차트가 변경되었습니다. 캡처 메뉴를 다시 열어 주세요',
  'Move the scale to the left': '가격 축을 왼쪽으로 이동',
  'Move the scale to the right': '가격 축을 오른쪽으로 이동',
  'Pin price per bar': '봉당 가격 비율 고정',
  'Adjusted prices': '수정 주가',
  'Raw prices': '원본 가격',
  'The scale could not be moved': '가격 축을 이동하지 못했습니다',
  'Nothing measured on this scale yet': '이 가격 축에 표시된 값이 없습니다',
  'nothing measured': '표시된 값 없음',
  'nothing on this side': '이쪽에 축 없음',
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
  'Selected drawing': '선택한 작도',
  'No drawing here can be shared': '공유할 수 있는 작도가 없습니다',
  'Saved the template {name}': '템플릿 "{name}"을(를) 저장했습니다',
  'Removed the template': '템플릿을 삭제했습니다',
  'New {tool} drawings start with this look': '새 {tool} 작도에 이 스타일이 기본 적용됩니다',
  'New {tool} drawings start with the standard look': '새 {tool} 작도에 기본 스타일이 적용됩니다',
  '{name} (pinned)': '{name} (고정됨)',
  'Go to needs a time-based interval': '날짜 이동은 시간 기준 주기에서만 사용할 수 있습니다',
  'The current source cannot build this interval': '현재 데이터 소스에서 이 주기를 지원하지 않습니다',
  'Symbol search is not configured; enter an instrument manually': '종목 검색이 설정되지 않았습니다. 종목 코드를 직접 입력하세요',
  'Search unavailable': '종목 검색을 사용할 수 없습니다',
  'Enter symbol': '종목 입력',
  'Enter interval': '주기 입력',
  'No indicator on the chart to configure': '차트에 설정할 지표가 없습니다',
  'No indicator to configure': '설정할 지표가 없습니다',
  'Pick an indicator from the legend first': '먼저 범례에서 지표를 선택하세요',
  'That indicator is no longer on the chart': '해당 지표가 더 이상 차트에 없습니다',
  '{name} has nothing to configure': '{name}에 설정할 항목이 없습니다',
  '{name} settings are protected': '{name} 설정은 보호되어 있습니다',
  'The study settings could not be applied': '지표 설정을 적용하지 못했습니다',
  'The chart takes the space. The tab at its bottom left brings them back': '차트가 전체 영역을 사용합니다. 왼쪽 아래 탭에서 다시 열 수 있습니다',
  'Enter a finite number': '유효한 숫자를 입력하세요',
  'Minimum: {value}': '최솟값: {value}',
  'Maximum: {value}': '최댓값: {value}',
  'Search {label}': '{label} 검색',
  'Cancel pick': '선택 취소',
  'Pick {label} on the chart': '차트에서 {label} 선택',
  'Pick {time} and {price} on the chart': '차트에서 {time}과(와) {price} 선택',
  'Finish or cancel the active drawing before picking': '진행 중인 작도를 완료하거나 취소한 뒤 선택하세요',
  'The value could not be picked': '값을 선택하지 못했습니다',
  'Event details': '이벤트 상세',
  Events: '이벤트',
  'Loading details...': '상세 정보를 불러오는 중...',
  'No additional details.': '추가 정보가 없습니다.',
  'Unable to load additional details.': '추가 정보를 불러오지 못했습니다.',
  'Order entry is locked by the host': '현재 주문 입력이 잠겨 있습니다',
  'Order entry is locked during replay': '리플레이 중에는 주문을 입력할 수 없습니다',
  'Order entry is unavailable': '주문을 입력할 수 없습니다',
  'Order entry is unavailable: {reason}': '주문을 입력할 수 없습니다: {reason}',
  'The chart changed; reopen the menu before placing an order': '차트가 변경되었습니다. 메뉴를 다시 열어 주문하세요',
  'Autosave stopped: the layout could not be saved': '자동 저장이 중지되었습니다: 레이아웃을 저장하지 못했습니다',
  'The layout was changed in another window': '다른 창에서 레이아웃이 변경되었습니다',
  'Use HHMM-HHMM with optional :days (1 to 7)': 'HHMM-HHMM 형식으로 입력하세요 (요일은 :1~7 선택)',
  'Sizing method': '크기 계산 방식',
  Absolute: '고정값',
  'Close only': '종가 기준',
  'High and low': '고가·저가 기준',
  Prices: '가격 기준',
  'Enter a whole number, 1 or more': '1 이상의 정수를 입력하세요',
  'Enter 0 or a positive number': '0 이상의 숫자를 입력하세요',
  'Enter a number above 0': '0보다 큰 숫자를 입력하세요',
  'Blank or 0 sizes it from the loaded history': '비워두거나 0을 입력하면 불러온 데이터 기준으로 자동 계산합니다',
});

const CHART_SCHEMA_LABELS = Object.freeze({
  'schema.ui.indicatorPicker.running': '적용된 지표',
  'schema.ui.indicatorPicker.empty': '적용된 지표가 없습니다',
  'schema.ui.indicatorPicker.remove': '제거',
  'schema.ui.chartTypeSettings.title': '차트 유형 설정',
  'schema.ui.data.title': '데이터 창',
  'schema.ui.data.price': '가격',
  'schema.ui.data.open': '시가',
  'schema.ui.data.high': '고가',
  'schema.ui.data.low': '저가',
  'schema.ui.data.close': '종가',
  'schema.ui.data.volume': '거래량',
  'schema.ui.data.oi': '미결제약정',
  'schema.ui.data.unavailable': '데이터 없음',
  'schema.ui.dataWindow': '데이터 창',
  'schema.ui.objects.orderHint': '각 패널은 뒤에서 앞으로 정렬됩니다. 행을 드래그하거나 Alt+방향키로 순서를 바꿀 수 있습니다.',
  'schema.ui.objects.groupName': '그룹 이름',
  'schema.ui.objects.group': '선택 항목 그룹화',
  'schema.ui.objects.earlier': '뒤로',
  'schema.ui.objects.later': '앞으로',
  'schema.ui.objects.earlierLabel': '{name} 뒤로 이동',
  'schema.ui.objects.laterLabel': '{name} 앞으로 이동',
  'schema.ui.objects.selectMore': '선택',
  'schema.ui.objects.deselect': '선택 해제',
  'schema.ui.objects.selectMoreLabel': '{name} 선택에 추가',
  'schema.ui.objects.deselectLabel': '{name} 선택에서 제거',
  'schema.ui.objects.moveFailed': '객체를 이동할 수 없습니다',
  'schema.ui.objects.reorderFailed': '객체 순서를 변경할 수 없습니다',
  'schema.ui.objects.behind': '차트 뒤로',
  'schema.ui.objects.above': '{name} 위',
  'schema.ui.objects.hidden': '숨겨진 지표',
  'schema.ui.objects.movePane': '{name} 패널 이동',
  'schema.ui.objects.newPane': '새 패널',
  'schema.ui.dock.title': '차트 정보',
  'schema.ui.dock.resize': '정보 패널 크기 조절',
  'schema.ui.dock.panels': '정보 패널',
  'schema.ui.dock.close': '닫기',
  'schema.ui.dock.data': '데이터',
  'schema.ui.dock.objects': '개체',
  'schema.object.kind.source': '원본',
  'schema.object.kind.indicator': '지표',
  'schema.object.kind.drawing': '작도',
  'schema.object.kind.profile': '프로파일',
  'schema.object.kind.group': '그룹',
  'schema.settings.scales.mode.tooltip': '선형은 가격 그대로 표시합니다. 로그는 같은 비율의 변동을 같은 간격으로 표시합니다. 퍼센트와 100 기준 지수화는 화면 왼쪽 끝을 기준으로 하며, 퍼센트는 등락률, 지수화는 100에서 시작하는 값입니다.',
  'schema.settings.time.timezone.label': '시간대',
  'schema.settings.time.timezone.tooltip': '시간축과 십자선 라벨의 기준 시간대이며, 세션 기준 지표가 초기화되는 기준입니다. 바꾸면 라벨뿐 아니라 VWAP·피벗 값도 달라집니다.',
  'schema.ui.showContracts': '계약',
  'schema.ui.symbolRequired': '종목을 입력하세요',
  'schema.ui.invalidInterval': '올바른 주기를 입력하세요',
  'schema.ui.rangeName': '기간 {range}',
  'schema.ui.rangeResult.placed': '{range}: {from} ~ {to}',
  'schema.ui.rangeResult.empty': '{range} 구간의 봉이 없습니다',
  'schema.ui.rangeSpan.session': '1 거래 세션',
  'schema.ui.rangeSpan.sessions': '{count} 거래 세션',
  'schema.ui.rangeSpan.month': '1개월',
  'schema.ui.rangeSpan.months': '{count}개월',
  'schema.ui.rangeSpan.year': '1년',
  'schema.ui.rangeSpan.years': '{count}년',
  'schema.ui.rangeSpan.ytd': '연초 대비(YTD)',
  'schema.ui.rangeSpan.all': '전체 기간',
  'schema.ui.bottombar.label': '기간, 시간대 및 스케일',
  'schema.ui.bottombar.noRanges': '이 차트는 기본 기간을 지원하지 않습니다',
  'schema.ui.bottombar.noScale': '가격 축에 표시된 데이터가 없습니다',
  'schema.ui.bottombar.badZone': '알 수 없는 시간대: {zone}',
  'schema.ui.bottombar.timezoneHint': '시간축과 거래 세션 표시에 사용되는 시간대',
  'schema.ui.bottombar.auto': '자동',
  'schema.ui.bottombar.log': '로그',
  'schema.ui.bottombar.percent': '퍼센트',
  'schema.ui.market.closes': '{time} 장 마감',
  'schema.ui.market.opens': '{time} 장 시작',
  'schema.ui.market.until': '{time}까지',
  'schema.ui.mobile.drawings.pin': '{name} 도구 모음에 고정',
  'schema.ui.mobile.drawings.search': '작도 검색',
  'schema.ui.mobile.drawings.group': '작도 그룹',
  'schema.ui.mobile.drawings.all': '전체 도구',
  'schema.ui.mobile.drawings.favorites': '즐겨찾기',
  'schema.ui.mobile.drawings.empty': '작도 도구를 찾을 수 없습니다',
  'schema.ui.layouts.title': '레이아웃',
  'schema.ui.allAssets': '전체 자산',
  'schema.ui.noSymbols': '일치하는 종목이 없습니다',
  'schema.ui.symbolResults': '종목 검색 결과',
  'schema.ui.symbolSearchFailed': '종목 검색을 사용할 수 없습니다',
  'schema.ui.enterSymbol': '종목 입력',
  'schema.ui.enterInterval': '주기 입력',
  'schema.ui.symbol': '종목',
  'schema.ui.interval': '주기',
  'schema.ui.closeSearch': '검색 닫기',
  'schema.ui.backToSymbols': '종목 목록으로',
  'schema.ui.bottombar.timezone': '시간대',
  'schema.ui.bottombar.timezones': '시간대',
  'schema.ui.bottombar.allZones': '모든 시간대',
  'schema.ui.bottombar.findZone': '시간대 검색',
  'schema.ui.bottombar.scale': '스케일',
  'schema.ui.bottombar.ranges': '기간',
  'schema.alert.expiresAt.label': '만료 시각',
  'schema.barCondition.bullish.title': '양봉',
  'schema.barCondition.bearish.title': '음봉',
  'schema.barCondition.inside.title': '인사이드 바',
  'schema.barCondition.outside.title': '아웃사이드 바',
  'schema.barCondition.gap-up.title': '상승 갭',
  'schema.barCondition.gap-down.title': '하락 갭',
  'schema.indicator.category.Momentum': '모멘텀',
  'schema.indicator.category.Trend': '추세',
  'schema.indicator.category.Volatility': '변동성',
  'schema.indicator.category.Volume': '거래량',
  'schema.indicator.category.Other': '기타',
  'schema.chartType.group.transforms': '변환 차트',
  'schema.chartType.candlestick': '캔들',
  'schema.chartType.hollow-candle': '할로우 캔들',
  'schema.chartType.bar': '바',
  'schema.chartType.high-low': '고가-저가',
  'schema.chartType.volume-candle': '거래량 캔들',
  'schema.chartType.line': '라인',
  'schema.chartType.line-markers': '마커 라인',
  'schema.chartType.step': '계단형 라인',
  'schema.chartType.area': '영역',
  'schema.chartType.hlc-area': 'HLC 영역',
  'schema.chartType.baseline': '기준선',
  'schema.chartType.point-figure': '포인트 앤 피겨',
  'schema.chartType.kagi': '카기',
  'schema.rail.lines.title': '추세선',
  'schema.rail.channels.title': '채널',
  'schema.rail.fib.title': '피보나치·간',
  'schema.rail.shapes.title': '도형',
  'schema.rail.cycles.title': '사이클',
  'schema.rail.patterns.title': '패턴',
  'schema.rail.geometry.title': '기하학 도구',
  'schema.rail.marks.title': '화살표·마크',
  'schema.rail.forecast.title': '예측·포지션',
  'schema.rail.analysis.title': '거래량 분석',
  'schema.rail.measure.title': '측정 도구',
  'schema.rail.text.title': '텍스트·메모',
  'schema.drawing.trend-line.name': '추세선',
  'schema.drawing.ray.name': '반직선',
  'schema.drawing.extended-line.name': '연장선',
  'schema.drawing.arrow.name': '화살표',
  'schema.drawing.info-line.name': '정보선',
  'schema.drawing.trend-angle.name': '추세 각도',
  'schema.drawing.horizontal-line.name': '수평선',
  'schema.drawing.horizontal-ray.name': '수평 반직선',
  'schema.drawing.vertical-line.name': '수직선',
  'schema.drawing.cross-line.name': '십자선',
  'schema.drawing.parallel-channel.name': '평행 채널',
  'schema.drawing.fib-channel.name': '피보나치 채널',
  'schema.drawing.disjoint-channel.name': '비대칭 채널',
  'schema.drawing.flat-top-bottom.name': '상하 평행 채널',
  'schema.drawing.regression-channel.name': '회귀 추세 채널',
  'schema.drawing.pitchfork.name': '피치포크',
  'schema.drawing.schiff-pitchfork.name': '쉬프 피치포크',
  'schema.drawing.modified-schiff-pitchfork.name': '수정 쉬프 피치포크',
  'schema.drawing.inside-pitchfork.name': '인사이드 피치포크',
  'schema.drawing.fib-retracement.name': '피보나치 되돌림',
  'schema.drawing.fib-extension.name': '추세 기반 피보나치 확장',
  'schema.drawing.fib-time-zone.name': '피보나치 시간대',
  'schema.drawing.fib-fan.name': '피보나치 팬',
  'schema.drawing.fib-circles.name': '피보나치 원',
  'schema.drawing.fib-wedge.name': '피보나치 쐐기',
  'schema.drawing.fib-spiral.name': '피보나치 나선',
  'schema.drawing.fib-extension-two-point.name': '피보나치 확장 (2점)',
  'schema.drawing.fib-speed-resistance-fan.name': '피보나치 스피드 저항 팬',
  'schema.drawing.trend-fib-time.name': '추세 기반 피보나치 시간',
  'schema.drawing.fib-speed-resistance-arcs.name': '피보나치 스피드 저항 호',
  'schema.drawing.gann-fan.name': '간 팬',
  'schema.drawing.gann-box.name': '간 박스',
  'schema.drawing.gann-square.name': '간 스퀘어',
  'schema.drawing.rectangle.name': '사각형',
  'schema.drawing.rotated-rectangle.name': '회전 사각형',
  'schema.drawing.ellipse.name': '타원',
  'schema.drawing.circle.name': '원',
  'schema.drawing.triangle.name': '삼각형',
  'schema.drawing.path.name': '경로',
  'schema.drawing.polyline.name': '다각선',
  'schema.drawing.arc.name': '호',
  'schema.drawing.curve.name': '곡선',
  'schema.drawing.double-curve.name': '이중 곡선',
  'schema.drawing.cyclic-lines.name': '사이클 선',
  'schema.drawing.time-cycles.name': '시간 사이클',
  'schema.drawing.sine-line.name': '사인 곡선',
  'schema.drawing.xabcd-pattern.name': 'XABCD 패턴',
  'schema.drawing.abcd-pattern.name': 'ABCD 패턴',
  'schema.drawing.head-shoulders.name': '헤드 앤 숄더',
  'schema.drawing.elliott-impulse.name': '엘리엇 충격파 (12345)',
  'schema.drawing.elliott-correction.name': '엘리엇 조정파 (ABC)',
  'schema.drawing.elliott-triangle.name': '엘리엇 삼각수렴 (ABCDE)',
  'schema.drawing.elliott-double-combo.name': '엘리엇 이중 복합 (WXY)',
  'schema.drawing.elliott-triple-combo.name': '엘리엇 삼중 복합 (WXYXZ)',
  'schema.drawing.gartley.name': '가틀리 패턴',
  'schema.drawing.bat.name': '배트 패턴',
  'schema.drawing.butterfly.name': '버터플라이 패턴',
  'schema.drawing.crab.name': '크랩 패턴',
  'schema.drawing.shark.name': '샤크 패턴',
  'schema.drawing.cypher.name': '사이퍼 패턴',
  'schema.drawing.arrow-up.name': '위 화살표',
  'schema.drawing.arrow-down.name': '아래 화살표',
  'schema.drawing.arrow-left.name': '왼쪽 화살표',
  'schema.drawing.arrow-right.name': '오른쪽 화살표',
  'schema.drawing.flag-mark.name': '깃발 표시',
  'schema.drawing.icon-stamp.name': '아이콘',
  'schema.drawing.price-label.name': '가격 라벨',
  'schema.drawing.signpost.name': '안내 표시',
  'schema.drawing.long-position.name': '롱 포지션',
  'schema.drawing.short-position.name': '숏 포지션',
  'schema.drawing.forecast.name': '예측',
  'schema.drawing.anchored-vwap.name': '앵커드 VWAP',
  'schema.drawing.fixed-range-volume-profile.name': '고정 범위 매물대',
  'schema.drawing.price-range.name': '가격 범위',
  'schema.drawing.date-range.name': '기간 범위',
  'schema.drawing.measure.name': '측정',
  'schema.drawing.text.name': '텍스트',
  'schema.drawing.note.name': '메모',
  'schema.drawing.callout.name': '말풍선',
  'schema.drawing.balloon.name': '풍선 메모',
  'schema.drawing.comment.name': '코멘트',
  'schema.drawing.price-note.name': '가격 메모',
  'schema.drawing.table.name': '표',
  'schema.drawing.brush.name': '브러시',
  'schema.drawing.highlighter.name': '형광펜',
});

const SOURCE_OPTION_LABELS_KO = Object.freeze({
  open: '시가',
  high: '고가',
  low: '저가',
  close: '종가',
});

export function translateChartLabel(key, fallback) {
  if (typeof key === 'string') {
    const optMatch = /\.option\.(open|high|low|close)$/i.exec(key);
    if (optMatch) {
      return SOURCE_OPTION_LABELS_KO[optMatch[1].toLowerCase()];
    }
    if (Object.hasOwn(CHART_SCHEMA_LABELS, key)) {
      return CHART_SCHEMA_LABELS[key];
    }
  }
  if (typeof key === 'string' && Object.hasOwn(CHART_LABELS, key)) {
    return CHART_LABELS[key];
  }
  if (typeof fallback === 'string' && Object.hasOwn(CHART_LABELS, fallback)) {
    return CHART_LABELS[fallback];
  }
  return undefined;
}

export const CHART_TIME_NAVIGATOR_LABELS_KO = Object.freeze({
  zoomOut: '축소',
  zoomIn: '확대',
  resetScale: '화면 초기화',
  panLeftBar: '왼쪽으로 이동',
  panRightBar: '오른쪽으로 이동',
});

export { formatWorkspaceStorageError };

export const FOOTPRINT_TABLE_LABELS_KO = Object.freeze({
  ...FOOTPRINT_KOREAN_TABLE_LABELS,
  Volume: '거래량',
  'Ask Volume': '매수 거래량',
  'Bid Volume': '매도 거래량',
  CVD: '누적 델타',
  'Cum Volume': '누적 거래량',
  'CVD / Volume': 'CVD 비율',
  Session: '세션',
});

// Candles already own the visible price range. The library overlay fits its entire history.
export class CandleFootprint extends TradingViewFootprint {}

function isPlainRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeCellTpoOptions(patch = {}, base = DEFAULT_CELL_TPO_OPTIONS) {
  const merged = {
    ...DEFAULT_CELL_TPO_OPTIONS,
    ...(isPlainRecord(base) ? base : {}),
    ...(isPlainRecord(patch) ? patch : {}),
  };
  const rawSession = String(merged.session ?? '').trim().toLowerCase();
  const aliasSession = rawSession === 'day' ? '1d' : rawSession === 'week' ? '1w' : rawSession;
  merged.session = TPO_SESSION_VALUES.has(aliasSession) ? aliasSession : DEFAULT_CELL_TPO_OPTIONS.session;

  merged.sessionMode = normalizeTpoSessionModeValue(merged.sessionMode);
  const rawTz = typeof merged.exchangeTimezone === 'string' ? merged.exchangeTimezone.trim() : '';
  merged.exchangeTimezone = rawTz || DEFAULT_CELL_TPO_OPTIONS.exchangeTimezone;
  merged.customStartTime = normalizeTpoTimeHHMM(merged.customStartTime, DEFAULT_CELL_TPO_OPTIONS.customStartTime);
  merged.customEndTime = normalizeTpoTimeHHMM(merged.customEndTime, DEFAULT_CELL_TPO_OPTIONS.customEndTime);
  merged.rthOnly = typeof merged.rthOnly === 'boolean' ? merged.rthOnly : DEFAULT_CELL_TPO_OPTIONS.rthOnly;

  const rawBlock = String(merged.blockMinutes ?? '').trim().toLowerCase();
  if (rawBlock === 'auto') {
    merged.blockMinutes = 'auto';
  } else {
    const blockNum = Number(merged.blockMinutes);
    merged.blockMinutes = TPO_BLOCK_MINUTE_VALUES.has(blockNum)
      ? blockNum
      : DEFAULT_CELL_TPO_OPTIONS.blockMinutes;
  }

  const rawRowSizeMode = String(merged.rowSizeMode ?? '').trim().toLowerCase();
  merged.rowSizeMode = TPO_ROW_SIZE_MODES.has(rawRowSizeMode)
    ? rawRowSizeMode
    : DEFAULT_CELL_TPO_OPTIONS.rowSizeMode;

  const rowSizeNum = Number(merged.rowSize);
  merged.rowSize = Number.isFinite(rowSizeNum) && rowSizeNum > 0 ? rowSizeNum : DEFAULT_CELL_TPO_OPTIONS.rowSize;

  const rowTicksNum = Math.round(Number(merged.rowTicks));
  merged.rowTicks = Number.isFinite(rowTicksNum) && rowTicksNum >= 1 ? rowTicksNum : DEFAULT_CELL_TPO_OPTIONS.rowTicks;

  const rowCountNum = Math.round(Number(merged.rowCount));
  merged.rowCount = Number.isFinite(rowCountNum) && rowCountNum >= 1 ? rowCountNum : DEFAULT_CELL_TPO_OPTIONS.rowCount;

  const vaPctNum = Number(merged.valueAreaPct);
  merged.valueAreaPct = Number.isFinite(vaPctNum) && vaPctNum >= 1 && vaPctNum <= 100
    ? vaPctNum
    : DEFAULT_CELL_TPO_OPTIONS.valueAreaPct;

  const ibNum = Math.round(Number(merged.ibPeriods));
  merged.ibPeriods = Number.isFinite(ibNum) && ibNum >= 1 && ibNum <= 20 ? ibNum : DEFAULT_CELL_TPO_OPTIONS.ibPeriods;

  const rawDisplayMode = String(merged.displayMode ?? '').trim().toLowerCase();
  merged.displayMode = TPO_DISPLAY_MODES.has(rawDisplayMode) ? rawDisplayMode : DEFAULT_CELL_TPO_OPTIONS.displayMode;

  const rawProfilePos = String(merged.profilePosition ?? '').trim().toLowerCase();
  merged.profilePosition = TPO_PROFILE_POSITIONS.has(rawProfilePos)
    ? rawProfilePos
    : DEFAULT_CELL_TPO_OPTIONS.profilePosition;

  const blockWidthNum = Number(merged.blockWidth);
  merged.blockWidth = Number.isFinite(blockWidthNum) && blockWidthNum >= 1 && blockWidthNum <= 40
    ? blockWidthNum
    : DEFAULT_CELL_TPO_OPTIONS.blockWidth;

  const rawColorScheme = String(merged.colorScheme ?? '').trim().toLowerCase();
  merged.colorScheme = TPO_COLOR_SCHEMES.has(rawColorScheme) ? rawColorScheme : DEFAULT_CELL_TPO_OPTIONS.colorScheme;

  for (const boolKey of [
    'showInitialBalance',
    'showIbExtension',
    'splitProfile',
    'showSinglePrints',
    'showPoc',
    'showValueArea',
    'fillValueArea',
    'showMid',
    'showPoorHighLow',
    'showNakedPoc',
    'extendPoc',
    'extendVa',
    'dimCandles',
    'showSummaryTable',
  ]) {
    merged[boolKey] = typeof merged[boolKey] === 'boolean' ? merged[boolKey] : DEFAULT_CELL_TPO_OPTIONS[boolKey];
  }

  if (Array.isArray(merged.tableRows)) {
    const seen = new Set();
    merged.tableRows = merged.tableRows
      .map((item) => String(item ?? '').trim())
      .filter((key) => TPO_TABLE_ROW_KEYS.has(key) && !seen.has(key) && (seen.add(key), true));
  } else {
    merged.tableRows = [...DEFAULT_CELL_TPO_OPTIONS.tableRows];
  }
  return merged;
}

function cloneJson(value) {
  if (value === undefined || value === null) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function buildFootprintPrimitiveOptions(settings, bottomLayout = null) {
  const base = {
    ...FOOTPRINT_READABILITY_OPTIONS,
    ...toFootprintPrimitiveOptions(settings),
  };
  if (bottomLayout?.activeFootprint) {
    base.tableRows = [...bottomLayout.fpTableRows];
    base.statsRowHeight = bottomLayout.fpRowHeight;
  }
  return base;
}

function createFootprintOverlay(style = 'profile', settings = DEFAULT_FOOTPRINT_SETTINGS) {
  const cellStyle = FOOTPRINT_STYLES.has(style) ? style : 'profile';
  const normalized = normalizeFootprintSettings({
    cellStyle,
    displayMode: cellStyle === 'ladder' ? 'delta' : 'bidask',
  }, settings);
  return new CandleFootprint(buildFootprintPrimitiveOptions(normalized));
}

function defaultQualityFor(exchange, access) {
  const market = markets[exchange];
  if (!market) return { mode: 'unavailable' };
  if (market.group === 'crypto' || access?.[exchange]) {
    return { mode: 'realtime' };
  }
  return { mode: 'delayed', sideInferred: true };
}

function resolveSyncStorage(explicitStorage) {
  if (explicitStorage !== undefined) return explicitStorage;
  try {
    return defaultStorage();
  } catch {
    return null;
  }
}

function readStorageItem(store, key) {
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(store, key, value) {
  if (!store) return false;
  try {
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function normalizeMeta(raw) {
  const obj = isPlainRecord(raw) ? raw : {};
  return {
    version: 1,
    activeId: typeof obj.activeId === 'string' && obj.activeId.trim() ? obj.activeId : null,
    panelStates: isPlainRecord(obj.panelStates) ? { ...obj.panelStates } : {},
    cellStates: isPlainRecord(obj.cellStates) ? { ...obj.cellStates } : {},
    lastAutosave: isPlainRecord(obj.lastAutosave) ? { ...obj.lastAutosave } : null,
  };
}

function createMetaStore(syncStorage) {
  let memoryMeta = normalizeMeta(null);
  let hasUnpersistedWrite = false;

  function read() {
    if (!hasUnpersistedWrite) {
      const rawText = readStorageItem(syncStorage, WORKSPACE_META_KEY);
      if (typeof rawText === 'string' && rawText.trim()) {
        try {
          memoryMeta = normalizeMeta(JSON.parse(rawText));
        } catch {
          // Keep existing in-memory meta if localStorage holds malformed JSON.
        }
      }
    }
    return {
      version: 1,
      activeId: memoryMeta.activeId,
      panelStates: { ...memoryMeta.panelStates },
      cellStates: { ...memoryMeta.cellStates },
      lastAutosave: memoryMeta.lastAutosave ? { ...memoryMeta.lastAutosave } : null,
    };
  }

  function write(nextMeta) {
    const normalized = normalizeMeta(nextMeta);
    memoryMeta = normalized;
    hasUnpersistedWrite = !writeStorageItem(syncStorage, WORKSPACE_META_KEY, JSON.stringify(normalized));
    return normalized;
  }

  return { read, write };
}

function createWorkspaceStorageBackend({ workspaceStorage, idbFactory } = {}) {
  if (workspaceStorage) {
    return { storage: workspaceStorage, closeable: null };
  }
  const factory = idbFactory ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined);
  if (factory) {
    try {
      const idbStorage = createIndexedDbWorkspaceStorage(factory, WORKSPACE_DB_NAME);
      return { storage: idbStorage, closeable: idbStorage };
    } catch {
      // Fallback to in-memory storage when IndexedDB is blocked or unavailable.
    }
  }
  return { storage: createMemoryWorkspaceStorage(), closeable: null };
}

function scheduleAnimationFrame(fn) {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return { id: globalThis.requestAnimationFrame(fn), type: 'raf' };
  }
  return { id: setTimeout(fn, 0), type: 'timeout' };
}

function cancelScheduledFrame(handle) {
  if (!handle) return;
  if (handle.type === 'raf' && typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(handle.id);
  } else {
    clearTimeout(handle.id);
  }
}

/**
 * Creates a multi-pane chart grid workspace with per-cell feed/footprint/quality state
 * and named workspace persistence via openalgo-charts/workspace.
 */
const INSTRUMENT_PREFIX_EXCHANGE = Object.assign(Object.create(null), {
  KR: 'kr',
  KRX: 'kr',
  KOSPI: 'kr',
  KOSDAQ: 'kr',
  KONEX: 'kr',
  US: 'us',
  NASDAQ: 'us',
  NYSE: 'us',
  AMEX: 'us',
  UPBIT: 'upbit',
  CRYPTO: 'crypto',
  FUTURES: 'crypto',
  BINANCE: 'crypto',
  SPOT: 'spot',
});

export function resolveInstrumentInput(rawSymbol, currentExchange) {
  const raw = String(rawSymbol ?? '');
  const trimmed = raw.trim();
  const fallbackExchange = Object.hasOwn(markets, currentExchange) ? currentExchange : '';
  if (!trimmed) {
    return { ok: false, reason: 'empty', raw: trimmed, exchange: fallbackExchange, symbol: '' };
  }
  const colon = trimmed.indexOf(':');
  if (colon >= 0) {
    const prefix = trimmed.slice(0, colon).trim().toUpperCase();
    const tail = trimmed.slice(colon + 1).trim().toUpperCase();
    if (!Object.hasOwn(INSTRUMENT_PREFIX_EXCHANGE, prefix)) {
      return { ok: false, reason: 'unknown-prefix', raw: trimmed, exchange: fallbackExchange, symbol: tail };
    }
    const targetExchange = prefix === 'BINANCE' && fallbackExchange === 'spot'
      ? 'spot'
      : INSTRUMENT_PREFIX_EXCHANGE[prefix];
    if (!tail || !markets[targetExchange]?.format?.test(tail)) {
      return { ok: false, reason: 'invalid-symbol', raw: trimmed, exchange: targetExchange, symbol: tail };
    }
    return {
      ok: true,
      exchange: targetExchange,
      symbol: tail,
      changed: targetExchange !== currentExchange || tail !== raw,
    };
  }
  const normalized = trimmed.toUpperCase();
  if (!fallbackExchange || !markets[fallbackExchange]?.format?.test(normalized)) {
    return { ok: false, reason: 'invalid-symbol', raw: trimmed, exchange: fallbackExchange, symbol: normalized };
  }
  return {
    ok: true,
    exchange: fallbackExchange,
    symbol: normalized,
    changed: normalized !== raw,
  };
}


function pickBestSymbolSearchMatch(items, rawQuery, currentExchange) {
  if (!Array.isArray(items) || items.length === 0) return null;
  const valid = items.filter(item => item && typeof item.symbol === 'string' && item.symbol.trim());
  if (valid.length === 0) return null;
  const upperQuery = String(rawQuery || '').trim().toUpperCase();
  const exactMatches = valid.filter(item => item.symbol.trim().toUpperCase() === upperQuery);
  if (exactMatches.length > 0) {
    return exactMatches.find(item => item.exchange === currentExchange) ?? exactMatches[0];
  }
  return valid[0];
}

/**
 * Guard `.oac-sym__input` so pressing Enter immediately after typing
 * (while openalgo-charts' 150ms search debounce or async search is still pending)
 * commits the resolved symbol instead of being ignored.
 */
export function attachSymbolInputEnterGuard({
  input,
  widget,
  feed,
  doc,
  isCleaned = () => false,
} = {}) {
  if (!input || typeof input.addEventListener !== 'function' || !widget) {
    return () => {};
  }
  const ownerDoc = doc || input.ownerDocument || (typeof document !== 'undefined' ? document : null);
  let commitSeq = 0;
  let activeAbort = null;

  const cancelPending = () => {
    commitSeq += 1;
    if (activeAbort) {
      try {
        activeAbort.abort();
      } catch {
        // Ignore abort errors.
      }
      activeAbort = null;
    }
  };

  const commitSymbol = (symbol, exchange) => {
    if (isCleaned() || widget.isDestroyed) return;
    const nextSym = String(symbol ?? '').trim().toUpperCase();
    if (!nextSym) return;
    widget.setSymbol?.(nextSym, exchange);
    input.blur?.();
  };

  const onInput = () => {
    cancelPending();
  };

  const onKeyDown = (event) => {
    if (event.key !== 'Enter') return;
    if (event.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isCleaned() || widget.isDestroyed) return;

    const raw = String(input.value ?? '').trim();
    if (!raw) return;

    // If the picker already rendered selectable rows, let openalgo-charts handle Enter normally.
    const pickerEl = ownerDoc?.querySelector?.('.oac-symbol-picker');
    if (pickerEl?.querySelector?.('.oac-symbol-picker__row')) {
      return;
    }

    event.preventDefault?.();
    event.stopImmediatePropagation?.();

    cancelPending();
    const seq = commitSeq;
    const currentExchange = widget.exchange?.() ?? '';

    if (raw.includes(':')) {
      const resolved = resolveInstrumentInput(raw, currentExchange);
      if (resolved.ok) {
        commitSymbol(resolved.symbol, resolved.exchange);
        return;
      }
    }

    if (typeof feed?.search === 'function') {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      activeAbort = controller;
      Promise.resolve()
        .then(() => feed.search(raw, controller ? { signal: controller.signal } : {}))
        .then((results) => {
          if (seq !== commitSeq || isCleaned() || widget.isDestroyed) return;
          if (activeAbort === controller) activeAbort = null;
          const match = pickBestSymbolSearchMatch(results, raw, currentExchange);
          if (match) {
            commitSymbol(match.symbol, match.exchange || currentExchange);
            return;
          }
          const fallback = resolveInstrumentInput(raw, currentExchange);
          if (fallback.ok) {
            commitSymbol(fallback.symbol, fallback.exchange);
          } else {
            commitSymbol(raw, currentExchange);
          }
        })
        .catch(() => {
          if (seq !== commitSeq || isCleaned() || widget.isDestroyed) return;
          if (activeAbort === controller) activeAbort = null;
          const fallback = resolveInstrumentInput(raw, currentExchange);
          if (fallback.ok) {
            commitSymbol(fallback.symbol, fallback.exchange);
          } else {
            commitSymbol(raw, currentExchange);
          }
        });
      return;
    }

    const fallback = resolveInstrumentInput(raw, currentExchange);
    if (fallback.ok) {
      commitSymbol(fallback.symbol, fallback.exchange);
    } else {
      commitSymbol(raw, currentExchange);
    }
  };

  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeyDown, true);

  return () => {
    cancelPending();
    input.removeEventListener?.('input', onInput);
    input.removeEventListener?.('keydown', onKeyDown, true);
  };
}

export function createChartWorkspace({
  container,
  access = {},
  onActiveChange,
  onDrawingChange,
  onCellData,
  onFootprintBars,
  onQualityChange,
  onToast,
  onStatus,
  onDepth,
  getAlertRules,
  onAlertNotify,
  client = deskClient,
  storage,
  workspaceStorage,
  indexedDB: idbFactory,
  theme = 'dark',
  preset = DEFAULT_PRESET,
  persist = 'market-desk-grid-v1',
  timezone,
  translate,
  contextMenuItems,
  drawingToolbar,
  rail,
  onCellBind,
  onCellCleanup,
  createGrid = createChartGrid,
} = {}) {
  const safeAccess = {
    kr: Boolean(access?.kr),
    us: Boolean(access?.us),
    usDepth: Boolean(access?.usDepth),
  };

  const syncStorage = resolveSyncStorage(storage);
  const metaStore = createMetaStore(syncStorage);
  const { storage: wsStorage, closeable: closeableWsStorage } = createWorkspaceStorageBackend({
    workspaceStorage,
    idbFactory,
  });
  let repo = new WorkspaceRepository(wsStorage, WORKSPACE_NAMESPACE);

  const cellStates = new WeakMap();
  const trackedWidgets = new Set();
  const pendingById = new Map();

  let destroyed = false;
  let restoring = false;
  let indicatorAutoSaveTimer = null;
  let footprintStyle = 'profile';
  let footprintRows = 1;
  let lastActiveId = null;
  let footprintSettingsController = null;
  let footprintRowBar = null;
  let resizeObserver = null;
  const rowShortcutUnsubs = [];
  let settingsTargetWidget = null;

  const savedTimezone = readStorageItem(syncStorage, TIMEZONE_STORAGE_KEY);
  const initialTimezone = timezone || savedTimezone || 'Asia/Seoul';
  const timeframePrefs = createTimeframePreferences({
    storage: syncStorage,
    key: TIMEFRAME_PREFS_KEY,
    defaults: DEFAULT_INTERVALS,
  });

  function notifyToast(message, kind = 'info') {
    if (destroyed) return;
    try {
      onToast?.(message, kind);
    } catch {
      // Ignore host toast handler failures.
    }
  }

  function createCellState(id) {
    return {
      id,
      feed: null,
      footprint: null,
      footprintBars: [],
      groupedBars: new WeakMap(),
      activeFootprint: false,
      footprintOptions: loadFootprintSettings(syncStorage),
      rawTickCache: createRawTickCache(),
      footprintBackfill: { state: 'idle', progress: 0 },
      footprintSampleOnly: false,
      footprintSavedSeriesStyle: null,
      footprintHiddenSeries: null,
      footprintSavedBarSpacing: null,
      footprintSavedRightOffset: null,
      footprintAdjustedVerticalScale: false,
      footprintEffectiveRowMult: 1,
      lastBackfillRange: null,
      estimator: null,
      estimateTimes: new Set(),
      viewportTimer: null,
      activeTpo: false,
      tpoSessionMode: 'utc',
      tpoOptions: { ...DEFAULT_CELL_TPO_OPTIONS },
      tpoController: null,
      tpoSessions: 0,
      tpoSourceBars: [],
      tpoRequestSeq: 0,
      tpoNeedsRefresh: false,
      tpoSeriesStale: false,
      tpoEffectiveConfig: null,
      tpoSavedSeriesStyle: null,
      activeHeatmap: false,
      heatmapOptions: loadHeatmapSettings(syncStorage),
      heatmapController: null,
      heatmapUnsub: null,
      heatmapRafHandle: null,
      pendingHeatmapCols: [],
      pendingHeatmapBucket: undefined,
      pendingHeatmapBubbles: null,
      pendingHeatmapCvd: null,
      pendingHeatmapSnapshot: null,
      rawTickCacheDirty: false,
      heatmapCollectedSince: null,
      heatmapHistoryFrom: null,
      heatmapInstrument: null,
      heatmapRequestSeq: 0,
      heatmapHistoryController: null,
      quality: null,
      source: '',
      feedStatus: '',
      dataState: 'loading',
      dataError: '',
      latestBarTime: -Infinity,
      lastValidInstrument: null,
      resolvingInstrument: false,
      badgeEl: null,
      tripleTablesToggleEl: null,
      tripleTablesPref: loadTripleOverlayTablesPref(syncStorage),
      lastFpTableLayoutKey: '',
      resizeObservedEl: null,
      indicatorLegend: null,
      indicatorTimezone: null,
      interactions: null,
      widget: null,
      previousMargin: undefined,
      baseMarginBottom: undefined,
      focusAfterLoad: false,
      rafHandle: null,
      instrument: '',
      unsubs: [],
      cleaned: false,
    };
  }

  function renderCellBadge(state) {
    if (!state || state.cleaned || !state.badgeEl) return;
    const market = state.widget?.exchange?.() ?? '';
    const quality = state.quality ?? defaultQualityFor(market, safeAccess);
    const formatted = renderQualityBadge(state.badgeEl, quality, market);
    if (formatted?.help && state.badgeEl && quality?.mode !== 'realtime') {
      state.badgeEl.title = `${formatted.title}\n${formatted.help}`;
    }
  }

  function emitQualityChange(state) {
    if (destroyed || !state || state.cleaned) return;
    const widget = state.widget;
    const activeWidgetRef = grid?.isDestroyed ? null : grid?.active?.()?.widget ?? null;
    const market = widget?.exchange?.() ?? '';
    onQualityChange?.({
      id: state.id,
      widget,
      active: Boolean(widget && activeWidgetRef === widget),
      market,
      symbol: widget?.symbol?.() ?? '',
      quality: state.quality ?? defaultQualityFor(market, safeAccess),
      source: state.source,
    });
  }

  function emitCellData(state, extra = {}) {
    if (destroyed || !state || state.cleaned) return;
    const widget = state.widget;
    const activeWidgetRef = grid?.isDestroyed ? null : grid?.active?.()?.widget ?? null;
    onCellData?.({
      id: state.id,
      widget,
      active: Boolean(widget && activeWidgetRef === widget),
      symbol: widget?.symbol?.() ?? '',
      exchange: widget?.exchange?.() ?? '',
      interval: widget?.interval?.() ?? '',
      bars: widget?.series?.getData?.() ?? [],
      latestBarTime: state.latestBarTime,
      source: state.source,
      quality: state.quality,
      ...extra,
    });
  }

  function resolveCellTimeScale(widget) {
    if (!widget?.chart) return null;
    return typeof widget.chart.timeScale === 'function'
      ? widget.chart.timeScale()
      : (widget.chart.timeScale ?? null);
  }

  function resolveFootprintViewportMetrics(widget, state, fpSettings) {
    const scale = widget?.series?.priceScale?.();
    const scaleRange = typeof scale?.range === 'function' ? scale.range() : null;
    let priceSpan = (scaleRange && Number.isFinite(scaleRange.max) && Number.isFinite(scaleRange.min))
      ? (scaleRange.max - scaleRange.min)
      : 0;

    if (!(priceSpan > 0)) {
      const seriesBars = widget?.series?.getData?.() ?? [];
      const recent = seriesBars.length > 0 ? seriesBars.slice(-14) : state.footprintBars.slice(-14);
      let hi = -Infinity;
      let lo = Infinity;
      for (const b of recent) {
        if (Number.isFinite(b?.high) && b.high > hi) hi = b.high;
        if (Number.isFinite(b?.low) && b.low < lo) lo = b.low;
      }
      if (Number.isFinite(hi) && Number.isFinite(lo) && hi > lo) {
        priceSpan = (hi - lo) * 1.15;
      }
    }

    const rawHeight =
      widget?.chart?.paneSize?.()?.height
      ?? widget?.container?.clientHeight
      ?? 0;
    const footerPx = state
      ? resolveCellBottomLayout(widget, state).fpCanvasFooterPx
      : (Array.isArray(fpSettings.summaryRows)
        ? fpSettings.summaryRows.length * FOOTPRINT_READABILITY_OPTIONS.statsRowHeight
        : FOOTPRINT_TABLE_HEIGHT_PX);
    const plotHeightPx = rawHeight > 0 ? Math.max(120, rawHeight - 26 - footerPx) : 0;
    return { priceSpan, plotHeightPx };
  }

  function resolveAutoFootprintRowMult(widget, state, fpSettings, baseTickSize) {
    const rowCfg = resolveFootprintRowConfig(fpSettings);
    if (rowCfg.rowSizeMode === 'manual') {
      return Math.max(1, rowCfg.rowTicks);
    }
    if (rowCfg.rowSizeMode === 'price') {
      if (rowCfg.priceStepUnit === 'price') {
        return computeRowTicksForPriceStep(rowCfg.rowPriceStep, baseTickSize, { minTicks: 1, maxTicks: 5000 });
      }
      return Math.max(1, rowCfg.rowTicks);
    }
    if (rowCfg.rowSizeMode === 'count') {
      const refBars = state.footprintBars.length > 0
        ? state.footprintBars.slice(-20)
        : (widget?.series?.getData?.() ?? []).slice(-20);
      return computeRowTicksForTargetRows(refBars, baseTickSize, rowCfg.targetRows, {
        minTicks: 1,
        maxTicks: 5000,
      });
    }

    const { priceSpan, plotHeightPx } = resolveFootprintViewportMetrics(widget, state, fpSettings);
    const autoBars = state.footprintBars.length > 0
      ? state.footprintBars.slice(-20)
      : (widget?.series?.getData?.() ?? []).slice(-20);
    const minTextH = typeof fpSettings.fontSize === 'number' && Number.isFinite(fpSettings.fontSize) && fpSettings.fontSize > 0
      ? Math.max(8, fpSettings.fontSize + 1)
      : FOOTPRINT_READABILITY_OPTIONS.minTextHeight;
    return computeReadableRowTicks({
      priceSpan,
      plotHeightPx,
      baseTickSize,
      bars: autoBars,
      minTextHeight: minTextH,
      heatmapCoexist: Boolean(state.activeHeatmap),
      minTicks: 1,
    });
  }

  function focusCellFootprint(widget, state) {
    if (!widget || !state || state.cleaned) return;
    const bars = widget.series?.getData?.() ?? [];
    const lastPrint = state.footprintBars.at(-1)?.time;
    const plotWidthPx =
      widget.chart?.paneSize?.()?.width
      ?? widget.container?.clientWidth
      ?? 960;
    const timeScale = resolveCellTimeScale(widget);
    if (timeScale && typeof timeScale.setBarSpacing === 'function') {
      const currentSpacing = Number.isFinite(timeScale.barSpacing) ? timeScale.barSpacing : 0;
      const targetSpacing = computeFootprintBarSpacing(currentSpacing);
      if (targetSpacing > currentSpacing) {
        try {
          timeScale.setBarSpacing(targetSpacing);
        } catch {
          // Ignore timeScale spacing errors on mock widgets.
        }
      }
    }
    if (lastPrint == null || !bars.length) {
      state.focusAfterLoad = true;
      return;
    }
    const end = bars.findLastIndex(bar => bar.time <= lastPrint) + 1;
    if (!end) {
      state.focusAfterLoad = true;
      return;
    }
    state.focusAfterLoad = false;
    const activeBarSpacing = Number.isFinite(timeScale?.barSpacing) && timeScale.barSpacing > 0
      ? timeScale.barSpacing
      : FOOTPRINT_AUTO_TARGET_BAR_SPACING;
    const rightPadBars = state.activeHeatmap
      ? Math.max(2.2, Math.ceil((112 + Math.max(28, activeBarSpacing * 0.4)) / Math.max(1, activeBarSpacing) + 0.7))
      : 0.8;
    const nextRange = computeFootprintVisibleRange({ endIndex: end, plotWidthPx, rightPadBars })
      ?? { from: Math.max(0, end - 10), to: end + rightPadBars };
    widget.chart?.setVisibleLogicalRange?.(nextRange);
  }

  // Estimates need per-trade filtering to be absent and the footprint period to equal the chart interval.
  function resolveEstimateContext(widget, state, fpSettings) {
    if (fpSettings.showEstimate === false || typeof client.footprintKlines !== 'function') return null;
    const market = widget.exchange?.() ?? '';
    const symbol = widget.symbol?.() ?? '';
    const periodSec = timeframe(widget.interval?.() ?? '')?.seconds;
    if (!symbol || !supportsFootprintEstimate(market) || !isEstimableInterval(periodSec)) return null;
    if (fpSettings.minTradeSize > 0 || (fpSettings.aggPeriodSec > 0 && fpSettings.aggPeriodSec !== periodSec)) return null;
    return { market, symbol, periodSec, method: fpSettings.estimateMethod ?? DEFAULT_FOOTPRINT_ESTIMATE_METHOD };
  }

  function resolveCellEstimates(widget, state, context, candleBars, rowSize) {
    if (!context) {
      state.estimator?.destroy?.();
      state.estimator = null;
      return [];
    }
    if (candleBars.length === 0) return [];
    state.estimator ??= createFootprintEstimator({
      fetchKlines: (params, opts) => client.footprintKlines(params, opts),
      onUpdate: () => {
        if (!state.cleaned && state.activeFootprint && state.widget) scheduleCellFootprints(state.widget, state);
      },
    });
    const request = { ...context, candles: candleBars };
    void state.estimator.ensure({ ...request, visible: resolveCellTimeScale(widget)?.visibleRange?.() });
    return selectEstimateBars(state.estimator.estimates({ ...request, rowSize }), state.footprintBars);
  }

  function completeFootprintTimes(state) {
    const times = new Set();
    for (const fb of state.footprintBars) {
      if (fb && Number.isFinite(fb.time) && Array.isArray(fb.cells) && fb.cells.length > 0 && !fb.zeroTrade
        && fb.partial !== true && !state.estimateTimes?.has(fb.time)) {
        times.add(fb.time);
      }
    }
    return times;
  }

  // After a pan or zoom settles, make the bars now on screen the first thing the backfill fetches.
  function hasOtherFootprintCell(widget, state, ex = widget?.exchange?.(), sym = widget?.symbol?.()) {
    if (!ex || !sym) return false;
    for (const cell of grid.cells?.() ?? []) {
      const other = cell?.widget ? cellStates.get(cell.widget) : null;
      if (!other || other === state || other.cleaned || !other.activeFootprint) continue;
      if (other.widget?.exchange?.() === ex && other.widget?.symbol?.() === sym) {
        return true;
      }
    }
    return false;
  }

  function requestViewportBackfill(widget, state) {
    if (state.cleaned || widget.isDestroyed || !state.activeFootprint) return;
    const bars = widget.series?.getData?.() ?? [];
    const ts = resolveCellTimeScale(widget);
    const vis = ts?.visibleLogicalRange?.() ?? ts?.visibleRange?.() ?? null;
    if (!bars.length || !vis || !Number.isFinite(vis.from) || !Number.isFinite(vis.to)) return;
    const period = timeframe(widget.interval?.() ?? '')?.seconds ?? 60;
    const nowSec = Date.now() / 1000;
    const complete = completeFootprintTimes(state);
    const lacking = bars
      .slice(Math.max(0, Math.floor(vis.from)), Math.max(0, Math.ceil(vis.to) + 1))
      .filter(b => Number.isFinite(b?.time) && b.time + period <= nowSec && !complete.has(b.time));
    if (!lacking.length) return;
    const last = state.lastBackfillRange;
    if (last?.pending && last.visibleFrom <= lacking[0].time && last.visibleTo >= lacking.at(-1).time) return;
    if (last && !last.pending) state.lastBackfillRange = null;
    maybeRequestBackfillForBars(widget, state, bars);
  }

  function scheduleViewportBackfill(widget, state) {
    if (state.viewportTimer) clearTimeout(state.viewportTimer);
    state.viewportTimer = setTimeout(() => {
      state.viewportTimer = null;
      requestViewportBackfill(widget, state);
    }, FOOTPRINT_VIEWPORT_SETTLE_MS);
    state.viewportTimer?.unref?.();
  }

  function flushCellFootprints(widget, state) {
    if (!widget || !state || state.cleaned || !state.activeFootprint || !state.footprint) return;
    const fpSettings = normalizeFootprintSettings(state.footprintOptions);
    const estimateContext = resolveEstimateContext(widget, state, fpSettings);
    const firstRealRowSize = state.footprintBars.find(b => b && !b.zeroTrade && Number.isFinite(b.rowSize) && b.rowSize > 0)?.rowSize
      ?? state.footprintBars.find(b => Number.isFinite(b?.rowSize) && b.rowSize > 0)?.rowSize;
    const tickSize = firstRealRowSize > 0
      ? firstRealRowSize
      : (widget.series?.priceScale?.()?.options?.minMove > 0 ? widget.series.priceScale().options.minMove : 1);
    const rowMult = resolveAutoFootprintRowMult(widget, state, fpSettings, tickSize);
    if (rowMult !== state.footprintEffectiveRowMult) {
      state.footprintEffectiveRowMult = rowMult;
      state.groupedBars = new WeakMap();
    }
    const needsReagg = fpSettings.aggPeriodSec > 0 || fpSettings.minTradeSize > 0;

    let sourceBars = state.footprintBars;
    if (needsReagg) {
      if (state.rawTickCacheDirty) {
        state.rawTickCacheDirty = false;
        const feedRawTicks = state.feed?.getRawTicks?.();
        if (Array.isArray(feedRawTicks) && feedRawTicks.length > 0) {
          state.rawTickCache?.clear?.();
          state.rawTickCache?.append?.(feedRawTicks);
        } else {
          state.rawTickCache?.setBars?.(state.footprintBars);
        }
      }
      const intervalSec = fpSettings.aggPeriodSec > 0
        ? fpSettings.aggPeriodSec
        : (timeframe(widget.interval?.() ?? '')?.seconds ?? 60);
      const hasTicks = typeof state.rawTickCache?.hasTicks === 'function'
        ? state.rawTickCache.hasTicks()
        : (state.rawTickCache?.size?.() ?? 0) > 0;
      sourceBars = hasTicks
        ? reaggregateFromRawTicks(state.rawTickCache, {
            intervalSec,
            tickSize,
            rowTicks: rowMult,
            minTradeSize: fpSettings.minTradeSize,
          })
        : reaggregateFootprintBars(state.footprintBars, {
            rowSizeMode: 'manual',
            rowTicks: rowMult,
            tickSize,
            minTradeSize: fpSettings.minTradeSize,
          }).bars;
    }

    const decoratePartial = (bar, grouped) => (bar?.partial === true
      ? {
          ...grouped,
          partial: true,
          label: grouped.label ? `${grouped.label} (부분)` : '부분',
          borderColor: grouped.borderColor ?? '#f59e0b',
        }
      : grouped);

    const preparedBars = sourceBars.map(bar => {
      if (needsReagg) {
        return decoratePartial(bar, bar);
      }
      if (!state.groupedBars.has(bar)) {
        state.groupedBars.set(bar, decoratePartial(bar, groupRows(bar, rowMult)));
      }
      return state.groupedBars.get(bar);
    });

    const candleBars = widget.series?.getData?.() ?? [];
    const enrichedBars = enrichFootprintBarsWithOhlc(preparedBars, candleBars);
    const metrics = estimateFootprintRowMetrics(
      enrichedBars.length > 0 ? enrichedBars.slice(-20) : candleBars.slice(-20),
      tickSize,
      rowMult,
    );
    let { priceSpan, plotHeightPx } = resolveFootprintViewportMetrics(widget, state, fpSettings);
    let rowHeightPx = (priceSpan > 0 && plotHeightPx > 0 && metrics.rowStep > 0)
      ? (metrics.rowStep / priceSpan) * plotHeightPx
      : 18;
    if (rowHeightPx < 10 && metrics.rowStep > 0 && plotHeightPx > 0 && enrichedBars.length > 0) {
      if (applyFootprintVerticalFit(widget, state, {
        bars: enrichedBars.slice(-14),
        rowStep: metrics.rowStep,
        plotHeightPx,
        minRowHeightPx: 10,
      })) {
        const refreshed = resolveFootprintViewportMetrics(widget, state, fpSettings);
        priceSpan = refreshed.priceSpan;
        plotHeightPx = refreshed.plotHeightPx;
        rowHeightPx = (priceSpan > 0 && plotHeightPx > 0 && metrics.rowStep > 0)
          ? (metrics.rowStep / priceSpan) * plotHeightPx
          : rowHeightPx;
      }
    }
    const timeScale = resolveCellTimeScale(widget);
    const adaptive = computeAdaptiveFootprintLayout({
      avgRowsPerBar: metrics.avgRowsPerBar,
      rowHeightPx,
      currentBarSpacing: Number.isFinite(timeScale?.barSpacing) ? timeScale.barSpacing : undefined,
      baseFont: FOOTPRINT_READABILITY_OPTIONS.font,
      fontSize: fpSettings.fontSize,
    });
    const bottomLayout = resolveCellBottomLayout(widget, state);
    const layoutKey = `${adaptive.font}|${adaptive.minTextHeight}|${adaptive.textFade}|${bottomLayout.fpTableRows.join(',')}|${bottomLayout.fpRowHeight}`;
    if (state.footprintAdaptiveKey !== layoutKey) {
      state.footprintAdaptiveKey = layoutKey;
      state.lastFpTableLayoutKey = `${bottomLayout.fpTableRows.join(',')}|${bottomLayout.fpRowHeight}|${bottomLayout.fpCanvasFooterPx}`;
      state.footprint.setOptions({
        ...buildFootprintPrimitiveOptions(fpSettings, bottomLayout),
        font: adaptive.font,
        minTextHeight: adaptive.minTextHeight,
        textFade: adaptive.textFade,
      });
    }
    state.footprintRowSummary = {
      rowTicks: rowMult,
      rowStep: metrics.rowStep,
      avgRowsPerBar: metrics.avgRowsPerBar,
      rowHeightPx,
      colorBarMode: adaptive.colorBarMode,
      requestedPriceStep: fpSettings.rowSizeMode === 'price' && fpSettings.priceStepUnit === 'price'
        ? fpSettings.rowPriceStep
        : undefined,
    };

    // Match real bars' exact rowSize when present; otherwise snap to the engine's base price step.
    const realRenderedRowSize = enrichedBars.find(b => b && !b.zeroTrade && Number.isFinite(b.rowSize) && b.rowSize > 0)?.rowSize;
    const baseStep = firstRealRowSize > 0 ? tickSize : estimateBaseStep(candleBars.at(-1)?.close);
    const estimateRowSize = realRenderedRowSize > 0
      ? realRenderedRowSize
      : Number((Math.max(1, Math.round((tickSize * rowMult) / baseStep)) * baseStep).toPrecision(12));
    const estimateBars = resolveCellEstimates(widget, state, estimateContext, candleBars, estimateRowSize);
    state.estimateTimes = new Set(estimateBars.map(b => b.time));
    const effectiveFooterPx = bottomLayout.fpCanvasFooterPx;
    // A partly received bar is shown as its estimate only, so partial totals never sit next to it.
    state.footprint.setBars(estimateBars.length
      ? enrichedBars.filter(b => !state.estimateTimes.has(b.time))
      : enrichedBars);
    state.footprint.setEstimateState?.({ bars: estimateBars, footerHeight: effectiveFooterPx });
    if (typeof state.footprint.setMissingOverlayState === 'function') {
      const filledTimes = new Set(state.estimateTimes);
      for (let i = 0; i < enrichedBars.length; i++) {
        const fb = enrichedBars[i];
        if (fb && Array.isArray(fb.cells) && fb.cells.length > 0 && !fb.zeroTrade) {
          filledTimes.add(fb.time);
        }
      }
      const missingCandles = candleBars.filter(c => c && Number.isFinite(c.time) && !filledTimes.has(c.time));
      state.footprint.setMissingOverlayState({
        missingCandles,
        backfill: state.footprintBackfill,
        footerHeight: effectiveFooterPx,
      });
    }
    if (state.focusAfterLoad && state.footprintBars.length) {
      focusCellFootprint(widget, state);
    }
    if (!grid?.isDestroyed && grid?.active?.()?.widget === widget) {
      syncFootprintRowBar(widget, state);
    }
  }

  function maybeRequestBackfillForBars(widget, state, bars) {
    if (!widget || !state || state.cleaned || widget.isDestroyed) return;
    if (!state.activeFootprint) return;
    if (typeof state.feed?.requestBackfill !== 'function') return;
    if (!Array.isArray(bars) || bars.length === 0) return;

    const firstBarTime = bars[0]?.time;
    const lastBarTime = bars.at(-1)?.time;
    if (!Number.isFinite(firstBarTime) || !Number.isFinite(lastBarTime)) return;

    const period = timeframe(widget.interval?.() ?? '')?.seconds ?? 60;
    const completeFpTimes = completeFootprintTimes(state);
    let firstMissing = Infinity;
    let lastMissing = -Infinity;
    for (let i = 0; i < bars.length; i++) {
      const bt = bars[i]?.time;
      if (!Number.isFinite(bt)) continue;
      if (!completeFpTimes.has(bt)) {
        if (bt < firstMissing) firstMissing = bt;
        if (bt > lastMissing) lastMissing = bt;
      }
    }
    if (!Number.isFinite(firstMissing) || !Number.isFinite(lastMissing)) return;

    const from = firstMissing;
    const nowSec = Math.ceil(Date.now() / 1000);
    const to = Math.min(nowSec, Math.max(lastMissing + period, lastBarTime));
    let visibleFrom;
    let visibleTo;
    try {
      const ts = resolveCellTimeScale(widget);
      const vis = ts?.getVisibleLogicalRange?.() ?? ts?.visibleLogicalRange?.() ?? ts?.visibleRange?.() ?? null;
      if (vis && Number.isFinite(vis.from) && Number.isFinite(vis.to)) {
        const fromIdx = Math.max(0, Math.min(bars.length - 1, Math.floor(vis.from)));
        const toIdx = Math.max(0, Math.min(bars.length - 1, Math.ceil(vis.to)));
        const vf = bars[fromIdx]?.time;
        const vt = bars[toIdx]?.time;
        if (Number.isFinite(vf) && Number.isFinite(vt) && vt >= vf) {
          visibleFrom = vf;
          visibleTo = Math.min(to, vt + period);
        }
      }
    } catch {
      // Ignore visible range lookup errors on mock widgets.
    }
    const last = state.lastBackfillRange;
    const sameOpenBarTick = Boolean(
      last?.pending
      && last.from <= from
      && last.visibleFrom === visibleFrom
      && Number.isFinite(last.to)
      && Number.isFinite(last.visibleTo)
      && lastBarTime <= last.to
      && to <= lastBarTime + period
      && visibleTo !== undefined
      && visibleTo <= lastBarTime + period
      && last.visibleTo >= lastBarTime,
    );
    if (
      sameOpenBarTick
      || (
        last &&
        last.from <= from &&
        last.to >= to &&
        last.visibleFrom === visibleFrom &&
        last.visibleTo === visibleTo
      )
    ) {
      return;
    }
    const entry = { from, to, visibleFrom, visibleTo, pending: true };
    state.lastBackfillRange = entry;
    const reqPayload = (visibleFrom !== undefined && visibleTo !== undefined)
      ? { from, to, visibleFrom, visibleTo }
      : { from, to };
    Promise.resolve(state.feed.requestBackfill(reqPayload)).then(
      () => { entry.pending = false; },
      () => {
        // A failed or cancelled request must not block the same range from being asked again.
        if (state.lastBackfillRange === entry) state.lastBackfillRange = null;
      },
    );
  }

  function getHeatmapPrimitive(controller) {
    if (!controller) return null;
    return typeof controller.getPrimitive === 'function'
      ? controller.getPrimitive()
      : controller.primitive ?? null;
  }

  function resolveCellPlotHeight(widget) {
    const layoutPanes = widget?.chart?._paneLayout?.()?.panes;
    const primaryIdx = typeof widget?.chart?.primaryPaneIndex === 'function'
      ? widget.chart.primaryPaneIndex()
      : 0;
    const primaryPaneH = layoutPanes?.[primaryIdx]?.height;
    const rawHeight =
      (Number.isFinite(primaryPaneH) && primaryPaneH > 0 ? primaryPaneH : null) ??
      widget?.chart?.paneSize?.()?.height ??
      widget?.container?.clientHeight ??
      0;
    return rawHeight > 0 ? Math.max(120, rawHeight - 26) : 0;
  }

  function resolveRawFootprintTableHeight(state) {
    if (!state?.activeFootprint) return 0;
    const opts = state.footprintOptions;
    if (opts?.showSummaryTable === false) return 0;
    if (Array.isArray(opts?.summaryRows)) {
      if (opts.summaryRows.length === 0) return 0;
      return Math.max(24, opts.summaryRows.length * FOOTPRINT_READABILITY_OPTIONS.statsRowHeight + 4);
    }
    return FOOTPRINT_TABLE_HEIGHT_PX;
  }

  function resolveCellHeatmapSubpanelHeight(widget, state) {
    if (!state?.activeHeatmap || state.activeFootprint) return 0;
    const hmOpts = state.heatmapOptions ?? state.heatmapController?.getSettings?.() ?? null;
    const hmSubpanelVisible = Boolean(
      hmOpts?.showSubpanel !== false
      && (hmOpts?.showVolume !== false || hmOpts?.showCvd !== false)
    );
    if (!hmSubpanelVisible) return 0;
    const reported = state.heatmapController?.getSubpanelHeight?.();
    if (Number.isFinite(reported) && reported > 0) return reported;
    const plotHeight = resolveCellPlotHeight(widget);
    return Math.min(76, Math.max(48, Math.round((plotHeight || 420) * 0.14)));
  }

  function resolveCellBottomLayout(widget, state) {
    const plotHeight = resolveCellPlotHeight(widget);
    const hmPx = resolveCellHeatmapSubpanelHeight(widget, state);
    const fpOpts = state?.footprintOptions;
    const rawFpRows = fpOpts?.showSummaryTable === false
      ? []
      : (Array.isArray(fpOpts?.summaryRows) ? fpOpts.summaryRows : DEFAULT_FOOTPRINT_SETTINGS.summaryRows);
    const rawFpPx = resolveRawFootprintTableHeight(state);
    const rawTpoShowTable = Boolean(state?.activeTpo && state.tpoOptions?.showSummaryTable !== false);
    const rawTpoRows = Array.isArray(state?.tpoOptions?.tableRows)
      ? state.tpoOptions.tableRows
      : DEFAULT_CELL_TPO_OPTIONS.tableRows;
    const rawTpoPx = rawTpoShowTable
      ? computeTpoTablePixelHeight(rawTpoRows, {
          rowHeight: TPO_COMPACT_TABLE_OPTIONS.tableRowHeight,
          sessionRowHeight: TPO_COMPACT_TABLE_OPTIONS.tableSessionRowHeight,
        })
      : 0;
    return computeTripleOverlayBottomLayout({
      activeFootprint: Boolean(state?.activeFootprint),
      activeTpo: Boolean(state?.activeTpo),
      activeHeatmap: Boolean(state?.activeHeatmap),
      plotHeight,
      rawFpPx,
      rawFpRows,
      rawFpRowHeight: FOOTPRINT_READABILITY_OPTIONS.statsRowHeight,
      rawTpoShowTable,
      rawTpoPx,
      rawTpoRows,
      rawTpoRowHeight: TPO_COMPACT_TABLE_OPTIONS.tableRowHeight,
      rawTpoSessionRowHeight: TPO_COMPACT_TABLE_OPTIONS.tableSessionRowHeight,
      hmPx,
      pref: state?.tripleTablesPref ?? 'auto',
    });
  }

  function resolveCellFootprintTableHeight(state, widget = state?.widget) {
    return resolveCellBottomLayout(widget, state).fpPx;
  }

  function resolveCellTpoBottomOffset(widget, state) {
    const layout = resolveCellBottomLayout(widget, state);
    return layout.fpPx + layout.hmPx;
  }

  // Height of the summary tables stacked at the bottom of the price pane.
  function cellBottomTablePx(state, widget = state?.widget) {
    const { fpPx, tpoPx, hmPx } = resolveCellBottomLayout(widget, state);
    return fpPx + tpoPx + hmPx;
  }

  function buildEffectiveTpoOptions(widget, state, extra = {}) {
    const layout = resolveCellBottomLayout(widget, state);
    return {
      ...state.tpoOptions,
      ...TPO_COMPACT_TABLE_OPTIONS,
      ...extra,
      footprintBottomOffset: layout.fpPx + layout.hmPx,
      footprintActive: Boolean(state.activeFootprint),
      showSummaryTable: layout.tpoShowSummaryTable,
      tableRows: layout.tpoTableRows,
      tableRowHeight: layout.tpoRowHeight,
      tableSessionRowHeight: layout.tpoSessionRowHeight,
    };
  }

  function syncCellBottomMargin(widget, state) {
    if (!widget || !state || state.cleaned || widget.isDestroyed) return;
    const layout = resolveCellBottomLayout(widget, state);

    if (state.activeFootprint && state.footprint) {
      const fpLayoutKey = `${layout.fpTableRows.join(',')}|${layout.fpRowHeight}|${layout.fpCanvasFooterPx}`;
      if (state.lastFpTableLayoutKey !== fpLayoutKey) {
        state.lastFpTableLayoutKey = fpLayoutKey;
        state.footprintAdaptiveKey = null;
        state.footprint.setOptions?.(buildFootprintPrimitiveOptions(state.footprintOptions, layout));
        state.footprint.setEstimateState?.({ footerHeight: layout.fpCanvasFooterPx });
        state.footprint.setMissingOverlayState?.({ footerHeight: layout.fpCanvasFooterPx });
        if (state.footprintOptions?.rowSizeMode !== 'manual') {
          scheduleCellFootprints(widget, state);
        }
      }
    } else {
      state.lastFpTableLayoutKey = '';
    }

    const footprintBottomOffset = layout.fpPx + layout.hmPx;
    state.tpoController?.setOptions?.({
      footprintBottomOffset,
      footprintActive: Boolean(state.activeFootprint),
      showSummaryTable: layout.tpoShowSummaryTable,
      tableRows: layout.tpoTableRows,
      tableRowHeight: layout.tpoRowHeight,
      tableSessionRowHeight: layout.tpoSessionRowHeight,
    });

    if (state.tripleTablesToggleEl) {
      syncTripleTablesToggleElement(state.tripleTablesToggleEl, layout);
    }

    const scale = widget.series?.priceScale?.();
    if (!scale) return;
    if (state.baseMarginBottom === undefined) {
      const currentMargin = scale.options?.marginBottom;
      state.baseMarginBottom = Number.isFinite(currentMargin) ? currentMargin : 0.1;
    }

    const totalBottomPx = layout.totalBottomPx;

    if (totalBottomPx <= 0) {
      scale.setOptions?.({ marginBottom: state.baseMarginBottom });
      widget.chart?.invalidate?.((mask) => { mask?.invalidateGlobal?.(3); });
      return;
    }

    const plotHeight = layout.plotHeight;
    const requiredMargin = plotHeight > 0
      ? Math.min(0.65, (totalBottomPx + TRIPLE_BOTTOM_MARGIN_PAD_PX) / plotHeight)
      : 0.28;
    scale.setOptions?.({ marginBottom: Math.max(state.baseMarginBottom, requiredMargin) });
    widget.chart?.invalidate?.((mask) => { mask?.invalidateGlobal?.(3); });
  }

  function toggleCellTripleOverlayTables(widget, state, force) {
    if (!widget || !state || state.cleaned || widget.isDestroyed) return null;
    const current = resolveCellBottomLayout(widget, state);
    let nextPref;
    if (force === 'auto' || force === 'collapsed' || force === 'expanded') {
      nextPref = force;
    } else if (typeof force === 'boolean') {
      nextPref = force ? 'collapsed' : 'expanded';
    } else {
      nextPref = current.collapsed ? 'expanded' : 'collapsed';
    }
    state.tripleTablesPref = saveTripleOverlayTablesPref(nextPref, syncStorage);
    syncCellBottomMargin(widget, state);
    state.interactions?.refreshOverlay?.();
    scheduleIndicatorAutoSave();
    if (!destroyed && !grid.isDestroyed && grid.active?.()?.widget === widget) {
      emitActiveChange(true);
    }
    return resolveCellBottomLayout(widget, state);
  }

  function syncCellTpoCandleDimming(widget, state) {
    if (!widget || !state || state.cleaned || widget.isDestroyed) return;
    const series = widget.series;
    if (!series || typeof series.setStyle !== 'function') return;
    const shouldDim = Boolean(state.activeTpo && !state.activeFootprint && state.tpoOptions?.dimCandles !== false);
    if (shouldDim) {
      if (!state.tpoSavedSeriesStyle) {
        const cur = typeof series.style === 'function' ? series.style() : (series.options?.() ?? null);
        state.tpoSavedSeriesStyle = cur && typeof cur === 'object'
          ? {
              upColor: cur.upColor,
              downColor: cur.downColor,
              borderUpColor: cur.borderUpColor,
              borderDownColor: cur.borderDownColor,
              wickUpColor: cur.wickUpColor,
              wickDownColor: cur.wickDownColor,
            }
          : {
              upColor: '#26a69a',
              downColor: '#f23645',
              borderUpColor: '#26a69a',
              borderDownColor: '#f23645',
              wickUpColor: '#26a69a',
              wickDownColor: '#f23645',
            };
      }
      series.setStyle({
        upColor: 'rgba(38, 166, 154, 0.24)',
        downColor: 'rgba(242, 54, 69, 0.24)',
        borderUpColor: 'rgba(38, 166, 154, 0.32)',
        borderDownColor: 'rgba(242, 54, 69, 0.32)',
        wickUpColor: 'rgba(38, 166, 154, 0.32)',
        wickDownColor: 'rgba(242, 54, 69, 0.32)',
      });
    } else if (state.tpoSavedSeriesStyle && !state.activeFootprint) {
      series.setStyle(state.tpoSavedSeriesStyle);
      state.tpoSavedSeriesStyle = null;
    }
  }

  async function refreshCellTpo(widget, state) {
    if (!widget || !state || state.cleaned || widget.isDestroyed || !state.activeTpo) return;
    const seq = ++state.tpoRequestSeq;
    const footprintBottomOffset = resolveCellTpoBottomOffset(widget, state);
    const market = widget.exchange?.() ?? '';
    const symbol = widget.symbol?.() ?? '';
    const exchangeTimezone = resolveCellExchangeTimezone(state.tpoOptions, market);
    const seriesBars = state.tpoSeriesStale ? [] : (widget.series?.getData?.() ?? []);
    const isAutoSession = state.tpoOptions?.session === 'auto' || state.tpoOptions?.blockMinutes === 'auto';
    const adaptiveCfg = isAutoSession ? resolveAdaptiveSessionConfig(seriesBars) : null;
    const effectiveBlockMinutes = state.tpoOptions?.blockMinutes === 'auto'
      ? (adaptiveCfg?.blockMinutes ?? 30)
      : (Number(state.tpoOptions?.blockMinutes) || 30);
    const fetchInterval = tpoBlockMinutesToInterval(effectiveBlockMinutes);

    const effectiveTpoOpts = buildEffectiveTpoOptions(widget, state, {
      autoSession: isAutoSession,
      sessionMode: state.tpoSessionMode,
      exchangeTimezone,
    });
    state.tpoController ??= createTpoController({
      ...effectiveTpoOpts,
      enabled: true,
    });
    state.tpoController.setEnabled(true);
    state.tpoController.setSessionMode(state.tpoSessionMode);
    state.tpoController.setOptions?.(effectiveTpoOpts);

    const nowSec = Math.floor(Date.now() / 1000);
    const blockSec = effectiveBlockMinutes * 60;
    const from = seriesBars.length > 0 && Number.isFinite(seriesBars[0]?.time)
      ? Math.floor(seriesBars[0].time)
      : nowSec - blockSec * 260;
    const to = seriesBars.length > 0 && Number.isFinite(seriesBars.at(-1)?.time)
      ? Math.max(nowSec, Math.floor(seriesBars.at(-1).time))
      : nowSec;

    let sourceBars = null;
    const useSeriesBarsDirectly = isAutoSession
      && adaptiveCfg?.barIntervalSec !== null
      && adaptiveCfg.barIntervalSec <= 300
      && seriesBars.length >= 2;
    if (!useSeriesBarsDirectly && market && symbol && typeof client.getBars === 'function') {
      try {
        const reply = await client.getBars({ market, symbol, interval: fetchInterval, from, to });
        if (Array.isArray(reply?.bars) && reply.bars.length > 0) {
          sourceBars = reply.bars;
        } else if (Array.isArray(reply) && reply.length > 0) {
          sourceBars = reply;
        }
      } catch {
        // Fallback to series bars when TPO source fetch fails or is unsupported.
      }
    }

    if (state.cleaned || widget.isDestroyed || !state.activeTpo || seq !== state.tpoRequestSeq) {
      return;
    }

    if (!sourceBars) {
      sourceBars = state.tpoSeriesStale ? [] : (widget.series?.getData?.() ?? []);
    }
    if (!state.tpoSeriesStale) {
      state.tpoNeedsRefresh = false;
    }
    state.tpoSourceBars = sourceBars;
    const result = state.tpoController.compute(sourceBars, buildEffectiveTpoOptions(widget, state, {
      autoSession: isAutoSession,
      chartBars: seriesBars,
      sessionMode: state.tpoSessionMode,
      exchangeTimezone,
    }));
    state.tpoSessions = result?.sessions?.length ?? state.tpoController.getSessionCount?.() ?? 0;
    state.tpoEffectiveConfig = state.tpoController.getEffectiveConfig?.() ?? null;
    syncCellBottomMargin(widget, state);
    syncCellTpoCandleDimming(widget, state);

    if (grid && !grid.isDestroyed && grid.active?.()?.widget === widget) {
      emitActiveChange(true);
    }
  }

  function deactivateCellHeatmap(widget, state) {
    if (!state) return;
    state.heatmapRequestSeq += 1;
    if (state.heatmapHistoryController) {
      try {
        state.heatmapHistoryController.abort();
      } catch {
        // Ignore abort failure.
      }
      state.heatmapHistoryController = null;
    }
    if (state.heatmapRafHandle) {
      cancelScheduledFrame(state.heatmapRafHandle);
      state.heatmapRafHandle = null;
    }
    state.pendingHeatmapCols.length = 0;
    state.pendingHeatmapBucket = undefined;
    state.pendingHeatmapBubbles = null;
    state.pendingHeatmapCvd = null;
    state.pendingHeatmapSnapshot = null;
    state.heatmapHistoryFrom = null;
    state.heatmapInstrument = null;
    if (state.heatmapUnsub) {
      try {
        state.heatmapUnsub();
      } catch {
        // Ignore heatmap unsubscribe failure.
      }
      state.heatmapUnsub = null;
    }
    if (state.heatmapController) {
      const primitive = getHeatmapPrimitive(state.heatmapController);
      if (primitive && widget && !widget.chart?.isDestroyed) {
        try {
          widget.chart?.removePrimitive?.(primitive);
        } catch {
          // Ignore removePrimitive error.
        }
      }
      try {
        primitive?.detached?.();
      } catch {
        // Ignore detached error.
      }
      try {
        state.heatmapController.clear?.();
      } catch {
        // Ignore clear error.
      }
    }
    state.heatmapCollectedSince = null;
  }

  function activateCellHeatmap(widget, state) {
    if (!widget || !state || state.cleaned || widget.isDestroyed || !state.activeHeatmap) return;
    deactivateCellHeatmap(widget, state);
    const seq = ++state.heatmapRequestSeq;
    // 메인 차트는 배경 열선 모드. 풋프린트와 겹칠 때는 글자가 읽히도록 배경·거품·COB 간격을 조정한다.
    state.heatmapController ??= createLiquidityHeatmapController({
      field: true,
      storage: syncStorage,
      getFieldDim: () => (state.activeFootprint ? 0.55 : 1),
      isFootprintActive: () => Boolean(state.activeFootprint),
      getBottomReservePx: () => cellBottomTablePx(state),
      onSettingsChange: (next) => {
        if (!isPlainRecord(next)) return;
        state.heatmapOptions = { ...next };
        emitActiveChange(true);
      },
    });
    if (isPlainRecord(state.heatmapOptions) && Object.keys(state.heatmapOptions).length > 0) {
      const applied = state.heatmapController.setSettings?.(state.heatmapOptions);
      if (isPlainRecord(applied)) {
        state.heatmapOptions = { ...applied };
      }
    } else if (typeof state.heatmapController.getSettings === 'function') {
      state.heatmapOptions = { ...state.heatmapController.getSettings() };
    }
    const primitive = getHeatmapPrimitive(state.heatmapController);
    if (primitive) {
      widget.chart?.addPrimitive?.(primitive);
    }

    const market = widget.exchange?.() ?? '';
    const symbol = widget.symbol?.() ?? '';
    if (!market || !symbol) return;

    const defaultEmptyReason = market === 'us' && !safeAccess.usDepth
      ? '미장 공개 호가(Cboe EDGX)는 장중·지원 종목만 제공 (실시간은 DATABENTO_API_KEY 필요)'
      : '';
    state.heatmapController?.setEmptyReason?.(defaultEmptyReason);

    const bars = widget.series?.getData?.() ?? [];
    const to = Math.floor(Date.now() / 1000);
    const defaultFrom = to - 3600 * 6;
    const barsFrom = bars.length > 0 && Number.isFinite(bars[0]?.time)
      ? Math.floor(bars[0].time)
      : defaultFrom;
    const from = Math.min(barsFrom, defaultFrom);
    state.heatmapHistoryFrom = from;
    state.heatmapInstrument = `${market}:${symbol}`;

    const isStillTarget = (payload) => {
      if (state.cleaned || widget.isDestroyed || !state.activeHeatmap || seq !== state.heatmapRequestSeq) {
        return false;
      }
      if ((widget.exchange?.() ?? '') !== market || (widget.symbol?.() ?? '') !== symbol) {
        return false;
      }
      if (payload && typeof payload === 'object') {
        if (typeof payload.market === 'string' && payload.market && payload.market !== market) return false;
        if (typeof payload.symbol === 'string' && payload.symbol && payload.symbol !== symbol) return false;
      }
      return true;
    };

    const historyController = typeof AbortController === 'function' ? new AbortController() : null;
    state.heatmapHistoryController = historyController;
    if (typeof client.getHeatmapHistory === 'function') {
      const historyOpts = historyController ? { signal: historyController.signal } : undefined;
      Promise.resolve(client.getHeatmapHistory({ market, symbol, from, to }, historyOpts))
        .then(res => {
          if (!isStillTarget(res)) {
            return;
          }
          const columns = Array.isArray(res?.columns) ? res.columns : Array.isArray(res) ? res : [];
          const bucket = Number.isFinite(res?.bucket) ? res.bucket : undefined;
          const mergeFn = state.heatmapController?.mergeHistory ?? state.heatmapController?.setHistory;
          mergeFn?.(columns, bucket, {
            bubbles: Array.isArray(res?.bubbles) ? res.bubbles : undefined,
            cvd: Array.isArray(res?.cvd) ? res.cvd : undefined,
            snapshot: res?.snapshot ?? undefined,
          });
          state.heatmapCollectedSince =
            state.heatmapController?.getCollectedSince?.() ?? res?.collectedSince ?? null;
          if (grid && !grid.isDestroyed && grid.active?.()?.widget === widget) {
            emitActiveChange(true);
          }
        })
        .catch(() => {});
    }

    if (typeof client.subscribeHeatmap === 'function') {
      const sub = client.subscribeHeatmap(
        { market, symbol },
        {
          onHeatmap(ev) {
            if (!ev || !isStillTarget(ev)) {
              return;
            }
            const bucket = Number.isFinite(ev.bucket) ? ev.bucket : undefined;
            const applyBatch = (cols, bkt, bubbles, cvd, snap) => {
              if (!isStillTarget()) {
                return;
              }
              for (let i = 0; i < cols.length; i++) {
                state.heatmapController?.pushColumn?.(cols[i], bkt);
              }
              if (Array.isArray(bubbles) && bubbles.length > 0) {
                state.heatmapController?.pushBubbles?.(bubbles);
              }
              if (Array.isArray(cvd) && cvd.length > 0) {
                state.heatmapController?.pushCvd?.(cvd);
              }
              if (snap) {
                state.heatmapController?.setSnapshot?.(snap);
              }
              state.heatmapCollectedSince =
                state.heatmapController?.getCollectedSince?.() ?? state.heatmapCollectedSince;
            };
            const flushPending = () => {
              const cols = state.pendingHeatmapCols.splice(0, state.pendingHeatmapCols.length);
              const bubbles = state.pendingHeatmapBubbles;
              const cvd = state.pendingHeatmapCvd;
              const snap = state.pendingHeatmapSnapshot;
              state.pendingHeatmapBubbles = null;
              state.pendingHeatmapCvd = null;
              state.pendingHeatmapSnapshot = null;
              applyBatch(cols, state.pendingHeatmapBucket, bubbles, cvd, snap);
            };
            const isSnapshot = ev.kind === 'snapshot'
              || (ev.kind !== 'delta' && Array.isArray(ev.columns) && !Array.isArray(ev.newColumns));
            if (isSnapshot && Array.isArray(ev.columns)) {
              // 대기 중인 델타를 먼저 반영해 순서를 유지한 뒤, 재동기화 스냅샷은 기존 이력과 병합한다.
              flushPending();
              const mergeFn = state.heatmapController?.mergeHistory ?? state.heatmapController?.setHistory;
              mergeFn?.(ev.columns, bucket, {
                bubbles: Array.isArray(ev.bubbles) ? ev.bubbles : undefined,
                cvd: Array.isArray(ev.cvd) ? ev.cvd : undefined,
                snapshot: ev.snapshot ?? undefined,
              });
              state.heatmapCollectedSince =
                state.heatmapController?.getCollectedSince?.() ?? state.heatmapCollectedSince;
              return;
            }
            const incomingCols = Array.isArray(ev.newColumns)
              ? ev.newColumns
              : Array.isArray(ev.columns)
                ? ev.columns
                : ev.column
                  ? [ev.column]
                  : Number.isFinite(ev.observed)
                    ? [ev]
                    : [];
            const incomingBubbles = Array.isArray(ev.bubbles) && ev.bubbles.length > 0 ? ev.bubbles : null;
            const incomingCvd = Array.isArray(ev.cvd) && ev.cvd.length > 0 ? ev.cvd : null;
            const incomingSnap = ev.snapshot || null;

            if (typeof globalThis.requestAnimationFrame === 'function') {
              if (bucket !== undefined) state.pendingHeatmapBucket = bucket;
              for (let i = 0; i < incomingCols.length; i++) {
                state.pendingHeatmapCols.push(incomingCols[i]);
              }
              // 숨겨진 창에서는 프레임이 돌지 않으므로 대기열 크기를 제한한다.
              if (state.pendingHeatmapCols.length > 1600) {
                state.pendingHeatmapCols.splice(0, state.pendingHeatmapCols.length - 1600);
              }
              if (incomingBubbles) {
                state.pendingHeatmapBubbles = (state.pendingHeatmapBubbles ?? []).concat(incomingBubbles).slice(-4000);
              }
              if (incomingCvd) {
                state.pendingHeatmapCvd = (state.pendingHeatmapCvd ?? []).concat(incomingCvd).slice(-4000);
              }
              if (incomingSnap) {
                state.pendingHeatmapSnapshot = incomingSnap;
              }
              if (!state.heatmapRafHandle) {
                state.heatmapRafHandle = scheduleAnimationFrame(() => {
                  state.heatmapRafHandle = null;
                  flushPending();
                });
              }
            } else {
              applyBatch(incomingCols, bucket, incomingBubbles, incomingCvd, incomingSnap);
            }
            if (incomingCols.length === 0 && !incomingSnap && typeof ev.message === 'string' && ev.message.trim()) {
              state.heatmapController?.setEmptyReason?.(ev.message.trim());
            }
          },
          onUnavailable(ev) {
            if (state.cleaned || widget.isDestroyed || !state.activeHeatmap || seq !== state.heatmapRequestSeq) {
              return;
            }
            const msg = typeof ev?.message === 'string' && ev.message.trim()
              ? ev.message.trim()
              : defaultEmptyReason;
            if (msg) {
              state.heatmapController?.setEmptyReason?.(msg);
            }
          },
        },
      );
      state.heatmapUnsub = typeof sub === 'function' ? sub : () => sub?.close?.();
    }
  }

  function scheduleCellFootprints(widget, state) {
    if (!widget || !state || state.cleaned || state.rafHandle) return;
    state.rafHandle = scheduleAnimationFrame(() => {
      state.rafHandle = null;
      flushCellFootprints(widget, state);
    });
  }

  function createCellFeed({ id }) {
    const state = createCellState(id);
    pendingById.set(id, state);

    const feed = createMarketFeed({
      access: safeAccess,
      client,
      useEngineFootprint: true,
      shouldBackfill: () => Boolean(state.activeFootprint),
      shouldCancelEngineBackfill: ({ market, symbol } = {}) => !hasOtherFootprintCell(state.widget, state, market, symbol),
      onFootprints(bars) {
        if (state.cleaned) return;
        const hadBars = Array.isArray(state.footprintBars) && state.footprintBars.length > 0;
        state.footprintBars = Array.isArray(bars) ? bars : [];
        const hasBars = state.footprintBars.length > 0;
        state.rawTickCacheDirty = true;
        if (state.widget && state.footprintBars.length > 0) {
          try {
            onFootprintBars?.({ exchange: state.widget.exchange?.(), symbol: state.widget.symbol?.(), interval: state.widget.interval?.(), bars: state.footprintBars });
          } catch { /* 알림 처리 오류가 차트를 막지 않게 한다 */ }
        }
        if (state.activeFootprint && state.widget) {
          scheduleCellFootprints(state.widget, state);
          if (hadBars !== hasBars && grid && !grid.isDestroyed && grid.active?.()?.widget === state.widget) {
            emitActiveChange(true);
          }
        }
      },
      onBarChanged(bar) {
        if (state.cleaned) return;
        if (bar && typeof bar.time === 'number' && bar.time >= state.latestBarTime) {
          state.latestBarTime = bar.time;
          state.dataState = 'ready';
          state.dataError = '';
        }
        emitCellData(state, { reason: 'bar', bar });
      },
      onHistory(source, bar, tick, quality) {
        if (state.cleaned) return;
        const widget = state.widget;
        if (tick > 0 && widget?.series) {
          const scale = widget.series.priceScale?.();
          if (scale && scale.options?.minMove !== tick) {
            scale.setOptions?.({ minMove: tick });
          }
        }
        if (source) state.source = source;
        if (bar && typeof bar.time === 'number' && bar.time >= state.latestBarTime) {
          state.latestBarTime = bar.time;
          state.dataState = 'ready';
          state.dataError = '';
        }
        if (quality) {
          state.quality = quality;
        } else if (!state.quality) {
          state.quality = defaultQualityFor(widget?.exchange?.(), safeAccess);
        }
        renderCellBadge(state);
        if (quality) emitQualityChange(state);
        maybeRequestBackfillForBars(widget, state, widget?.series?.getData?.() ?? []);
        emitCellData(state, { reason: 'history', bar });
      },
      onBackfillStatus(status) {
        if (state.cleaned || !status) return;
        const prev = state.footprintBackfill ?? {};
        const nextState = status.state ?? prev.state ?? 'idle';
        const isTerminal = nextState === 'completed' || nextState === 'cancelled';
        const nextRateLimited = isTerminal
          ? false
          : (status.rateLimited !== undefined ? Boolean(status.rateLimited) : Boolean(prev.rateLimited));
        const nextEtaMs = isTerminal
          ? 0
          : (Number.isFinite(status.etaMs)
            ? status.etaMs
            : (Number.isFinite(status.remainingMs) ? status.remainingMs : prev.etaMs));
        const nextReason = status.reason !== undefined
          ? status.reason
          : (isTerminal || (status.rateLimited === false && prev.rateLimited) ? '' : prev.reason);
        state.footprintBackfill = {
          ...prev,
          state: nextState,
          ...(status.phase !== undefined ? { phase: status.phase } : {}),
          progress: Number.isFinite(status.progress)
            ? status.progress
            : (prev.progress ?? 0),
          ...(Number.isFinite(status.fetchedTicks) ? { fetchedTicks: status.fetchedTicks } : {}),
          ...(Number.isFinite(status.weightLimitPerMin) ? { weightLimitPerMin: status.weightLimitPerMin } : {}),
          ...(nextReason !== undefined ? { reason: nextReason } : {}),
          ...(Number.isFinite(status.missingBars) ? { missingBars: status.missingBars } : {}),
          ...(Number.isFinite(status.barsWithData) ? { barsWithData: status.barsWithData } : {}),
          ...(Number.isFinite(status.expectedBars) ? { expectedBars: status.expectedBars } : {}),
          ...(Number.isFinite(status.visibleBars) ? { visibleBars: status.visibleBars } : {}),
          ...(Number.isFinite(status.visibleBarsWithData) ? { visibleBarsWithData: status.visibleBarsWithData } : {}),
          rateLimited: nextRateLimited,
          retryAfterMs: (isTerminal || !nextRateLimited)
            ? 0
            : (Number.isFinite(status.retryAfterMs) ? status.retryAfterMs : (prev.retryAfterMs ?? 0)),
          ...(Number.isFinite(nextEtaMs) ? { etaMs: nextEtaMs, remainingMs: nextEtaMs } : {}),
          ...(status.sampleOnly !== undefined ? { sampleOnly: Boolean(status.sampleOnly) } : {}),
        };
        if (status.sampleOnly !== undefined) {
          state.footprintSampleOnly = Boolean(status.sampleOnly);
        }
        if (state.activeFootprint && typeof state.footprint?.setMissingOverlayState === 'function') {
          state.footprint.setMissingOverlayState({ backfill: state.footprintBackfill });
        }
        if (grid && !grid.isDestroyed && grid.active?.()?.widget === state.widget) {
          emitActiveChange(true);
        }
      },
      onQuality(quality) {
        if (state.cleaned || !quality) return;
        state.quality = quality;
        renderCellBadge(state);
        emitQualityChange(state);
      },
      onStatus(message) {
        if (state.cleaned) return;
        state.feedStatus = typeof message === 'string' ? message : '';
        const activeWidgetRef = grid?.isDestroyed ? null : grid?.active?.()?.widget ?? null;
        onStatus?.({
          id: state.id,
          widget: state.widget,
          active: Boolean(state.widget && activeWidgetRef === state.widget),
          message: state.feedStatus,
        });
      },
      onDepth(book) {
        if (state.cleaned) return;
        const activeWidgetRef = grid?.isDestroyed ? null : grid?.active?.()?.widget ?? null;
        if (state.widget && activeWidgetRef === state.widget) {
          onDepth?.(book);
        }
      },
    });

    state.feed = feed;
    return feed;
  }

  function cleanupCell(widget) {
    if (!widget) return;
    const state = cellStates.get(widget);
    trackedWidgets.delete(widget);
    if (!state || state.cleaned) return;
    state.cleaned = true;

    if (state.viewportTimer) {
      clearTimeout(state.viewportTimer);
      state.viewportTimer = null;
    }
    state.estimator?.destroy();
    state.estimator = null;

    if (state.rafHandle) {
      cancelScheduledFrame(state.rafHandle);
      state.rafHandle = null;
    }
    if (state.heatmapRafHandle) {
      cancelScheduledFrame(state.heatmapRafHandle);
      state.heatmapRafHandle = null;
    }

    for (const off of state.unsubs) {
      try {
        off?.();
      } catch {
        // Ignore teardown listener failures.
      }
    }
    state.unsubs.length = 0;

    if (state.activeFootprint || state.footprintSavedSeriesStyle) {
      restoreBaseSeriesForFootprint(widget, state);
    }
    if (state.footprint) {
      try {
        if (!widget.chart?.isDestroyed) {
          widget.chart?.removePrimitive?.(state.footprint);
        }
      } catch {
        // Ignore primitive removal on already-destroyed chart.
      }
      state.footprint = null;
    }
    try {
      state.rawTickCache?.clear?.();
    } catch {
      // Ignore rawTickCache clear error.
    }

    if (state.tpoSavedSeriesStyle) {
      try {
        widget.series?.setStyle?.(state.tpoSavedSeriesStyle);
      } catch {
        // Ignore style restore error during teardown.
      }
      state.tpoSavedSeriesStyle = null;
    }
    if (state.tpoController) {
      try {
        state.tpoController.clear?.();
      } catch {
        // Ignore TPO clear error during teardown.
      }
      try {
        if (!widget.chart?.isDestroyed) {
          widget.chart?.removePrimitive?.(state.tpoController.getPrimitive());
        }
      } catch {
        // Ignore TPO primitive removal on already-destroyed chart.
      }
      state.tpoController = null;
    }
    state.activeTpo = false;
    state.tpoSessions = 0;
    state.tpoEffectiveConfig = null;
    state.tpoSourceBars = [];
    state.tpoRequestSeq += 1;

    deactivateCellHeatmap(widget, state);
    if (state.heatmapController) {
      try {
        state.heatmapController.destroy?.();
      } catch {
        // Ignore heatmap destroy error.
      }
      state.heatmapController = null;
    }
    state.activeHeatmap = false;

    if (state.interactions) {
      try {
        state.interactions.destroy?.();
      } catch {
        // Ignore interactions destroy error.
      }
      state.interactions = null;
    }

    if (state.drawingAlerts) {
      try {
        state.drawingAlerts.detach?.();
      } catch {
        // Ignore drawing alerts detach error.
      }
      state.drawingAlerts = null;
    }

    if (state.drawingTextEditor) {
      try {
        state.drawingTextEditor.destroy?.();
      } catch {
        // Ignore drawing text editor destroy error.
      }
      state.drawingTextEditor = null;
    }

    if (state.indicatorLegend) {
      try {
        state.indicatorLegend.destroy?.();
      } catch {
        // Ignore indicator legend destroy error.
      }
      state.indicatorLegend = null;
    }
    if (state.indicatorTimezone) {
      try {
        state.indicatorTimezone.destroy?.();
      } catch {
        // Ignore indicator timezone teardown errors.
      }
      state.indicatorTimezone = null;
    }

    if ((state.activeFootprint || state.activeTpo || state.activeHeatmap) && state.baseMarginBottom !== undefined) {
      try {
        if (!widget.isDestroyed) {
          widget.series?.priceScale?.()?.setOptions?.({ marginBottom: state.baseMarginBottom });
        }
      } catch {
        // Ignore scale reset on destroyed widget.
      }
    }

    if (settingsTargetWidget === widget) {
      settingsTargetWidget = null;
    }
    try {
      state.feed?.stop?.();
    } catch {
      // Ignore feed stop error.
    }
    try {
      state.feed?.select?.({ exchange: '__destroyed__', symbol: '', interval: '' });
    } catch {
      // Ignore feed cleanup error.
    }

    state.activeFootprint = false;
    state.footprintBars = [];
    state.groupedBars = new WeakMap();
    if (state.badgeEl?.parentNode) {
      try {
        state.badgeEl.parentNode.removeChild(state.badgeEl);
      } catch {
        // Ignore DOM removal error.
      }
    }
    state.badgeEl = null;
    if (state.tripleTablesToggleEl?.parentNode) {
      try {
        state.tripleTablesToggleEl.parentNode.removeChild(state.tripleTablesToggleEl);
      } catch {
        // Ignore DOM removal error.
      }
    }
    state.tripleTablesToggleEl = null;
    if (state.resizeObservedEl && resizeObserver) {
      try {
        resizeObserver.unobserve?.(state.resizeObservedEl);
      } catch {
        // Ignore resize unobserve error.
      }
    }
    state.resizeObservedEl = null;
    if (typeof onCellCleanup === 'function') {
      try {
        onCellCleanup(widget);
      } catch {
        // Ignore external cell cleanup hook error.
      }
    }
    state.widget = null;
  }

  function resolveCellChartOverlayHost(cell, widget) {
    return widget?.chart?._container
      || cell?.element?.querySelector?.('.oac-chart')
      || cell?.chartHost
      || widget?.root
      || cell?.element
      || null;
  }

  function ensureTripleTablesToggleElement(cell, state) {
    const host = resolveCellChartOverlayHost(cell, state?.widget);
    if (!host || typeof host.appendChild !== 'function') return null;
    const doc = host.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return null;

    if (state.tripleTablesToggleEl && state.tripleTablesToggleEl.parentNode === host) {
      return state.tripleTablesToggleEl;
    }
    const existing = host.querySelector?.('[data-triple-tables-toggle]');
    if (existing) {
      state.tripleTablesToggleEl = existing;
      return existing;
    }
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'triple-tables-toggle';
    btn.setAttribute('data-triple-tables-toggle', '');
    btn.dataset.cellId = cell.id;
    btn.hidden = true;
    btn.addEventListener?.('click', (event) => {
      event?.stopPropagation?.();
      if (state.cleaned || destroyed) return;
      toggleCellTripleOverlayTables(state.widget, state);
    });
    host.appendChild(btn);
    state.tripleTablesToggleEl = btn;
    return btn;
  }

  function ensureBadgeElement(cell, state) {
    const el = cell?.element;
    if (!el || typeof el.appendChild !== 'function') return null;
    const doc = el.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return null;

    if (state.badgeEl && state.badgeEl.parentNode === el) {
      return state.badgeEl;
    }
    const existing = el.querySelector?.('.cell-quality-badge');
    if (existing) {
      state.badgeEl = existing;
      return existing;
    }
    const badgeEl = doc.createElement('div');
    badgeEl.className = 'cell-quality-badge';
    badgeEl.dataset.cellId = cell.id;
    badgeEl.setAttribute('aria-live', 'polite');
    el.appendChild(badgeEl);
    state.badgeEl = badgeEl;
    return badgeEl;
  }

  function fallbackInstrumentFor(state, rawExchange) {
    if (state?.lastValidInstrument) {
      const prev = state.lastValidInstrument;
      if (Object.hasOwn(markets, prev.exchange) && prev.symbol && markets[prev.exchange].format.test(prev.symbol)) {
        return prev;
      }
    }
    const rawPrev = typeof state?.instrument === 'string' ? state.instrument : '';
    const idx = rawPrev.indexOf(':');
    if (idx > 0) {
      const ex = rawPrev.slice(0, idx);
      const sym = rawPrev.slice(idx + 1);
      if (Object.hasOwn(markets, ex) && sym && markets[ex].format.test(sym)) {
        return { exchange: ex, symbol: sym };
      }
    }
    const fallbackEx = Object.hasOwn(markets, rawExchange) ? rawExchange : 'crypto';
    return { exchange: fallbackEx, symbol: markets[fallbackEx].first };
  }

  function onWidgetInstrumentChanged(widget, state) {
    if (state.cleaned || widget.isDestroyed) return;
    if (state.resolvingInstrument) return;
    const rawSymbol = widget.symbol?.() ?? '';
    const rawExchange = widget.exchange?.() ?? '';
    const resolved = resolveInstrumentInput(rawSymbol, rawExchange);
    if (!resolved.ok) {
      const prev = fallbackInstrumentFor(state, rawExchange);
      state.resolvingInstrument = true;
      try {
        if (widget.symbol?.() !== prev.symbol || widget.exchange?.() !== prev.exchange) {
          widget.setSymbol?.(prev.symbol, prev.exchange);
        }
      } finally {
        state.resolvingInstrument = false;
      }
      const displayRaw = String(rawSymbol || '').trim();
      notifyToast(
        displayRaw
          ? `'${displayRaw}' 종목을 해석할 수 없어 이전 종목(${prev.symbol})을 유지합니다.`
          : `유효한 종목이 아니어서 이전 종목(${prev.symbol})을 유지합니다.`,
        'warn',
      );
      return;
    }
    if (resolved.changed) {
      state.resolvingInstrument = true;
      try {
        widget.setSymbol?.(resolved.symbol, resolved.exchange);
      } finally {
        state.resolvingInstrument = false;
      }
      if (widget.symbol?.() !== resolved.symbol || widget.exchange?.() !== resolved.exchange) {
        return;
      }
    }
    state.lastValidInstrument = { exchange: resolved.exchange, symbol: resolved.symbol };
    const req = {
      symbol: resolved.symbol,
      exchange: resolved.exchange,
      interval: widget.interval?.() ?? '',
    };
    const instrument = `${req.exchange}:${req.symbol}`;
    const sameInstrument = state.instrument === instrument && instrument !== ':';
    const validReq = Boolean(req.symbol && Object.hasOwn(markets, req.exchange) && timeframe(req.interval));

    if (!sameInstrument) {
      if (state.viewportTimer) {
        clearTimeout(state.viewportTimer);
        state.viewportTimer = null;
      }
      if (state.rafHandle) {
        cancelScheduledFrame(state.rafHandle);
        state.rafHandle = null;
      }
      state.estimator?.destroy?.();
      state.estimator = null;
      try {
        state.rawTickCache?.clear?.();
      } catch {
        // Ignore rawTickCache clear error on instrument switch.
      }
      state.rawTickCacheDirty = true;
      state.groupedBars = new WeakMap();
      state.footprintRowSummary = null;
      state.footprintAdaptiveKey = null;
      if (!state.activeFootprint) {
        state.footprint?.setBars?.([]);
      }
    }

    if (validReq) {
      if (sameInstrument && typeof client.reaggregateFootprint === 'function') {
        Promise.resolve(
          client.reaggregateFootprint({
            market: req.exchange,
            symbol: req.symbol,
            interval: req.interval,
          }),
        )
          .then(res => {
            if (state.cleaned || widget.isDestroyed) return;
            const curInstrument = `${widget.exchange?.() ?? ''}:${widget.symbol?.() ?? ''}`;
            if (curInstrument !== instrument || (widget.interval?.() ?? '') !== req.interval) return;
            const bars = Array.isArray(res?.bars)
              ? res.bars
              : Array.isArray(res?.footprints)
                ? res.footprints
                : Array.isArray(res)
                  ? res
                  : null;
            if (bars) {
              state.footprintBars = bars;
              state.groupedBars = new WeakMap();
              if (state.activeFootprint && state.widget) {
                scheduleCellFootprints(state.widget, state);
              }
            }
          })
          .catch(() => {});
      }
      state.feed?.select?.(req);
    }

    state.latestBarTime = -Infinity;
    state.dataState = 'loading';
    state.dataError = '';
    state.source = markets[req.exchange]?.name ?? '';
    state.quality = defaultQualityFor(req.exchange, safeAccess);
    state.focusAfterLoad = state.activeFootprint;
    if (state.activeFootprint) {
      hideBaseSeriesForFootprint(widget, state);
    }
    if (!sameInstrument) {
      state.instrument = instrument;
      state.feedStatus = '';
      state.footprintBackfill = { state: 'idle', progress: 0 };
      state.footprintSampleOnly = false;
      state.lastBackfillRange = null;
      state.estimateTimes = new Set();
      state.tpoSourceBars = [];
      state.tpoSessions = 0;
      state.tpoEffectiveConfig = null;
      state.tpoRequestSeq += 1;
      if (state.tpoController) {
        try {
          state.tpoController.compute?.([], { ...state.tpoOptions, sessionMode: state.tpoSessionMode });
        } catch {
          // Ignore TPO reset error on instrument switch.
        }
      }
      const activeWidgetRef = grid?.isDestroyed ? null : grid?.active?.()?.widget ?? null;
      onStatus?.({
        id: state.id,
        widget: state.widget,
        active: Boolean(state.widget && activeWidgetRef === state.widget),
        message: '',
      });
      if (state.activeFootprint) {
        const restoredSymbolRows = restoreSymbolFootprintRows(widget, state);
        if (restoredSymbolRows) {
          state.footprintAdaptiveKey = null;
          state.footprint?.setOptions?.(buildFootprintPrimitiveOptions(state.footprintOptions, resolveCellBottomLayout(widget, state)));
          if (footprintSettingsController && settingsTargetWidget === widget) {
            footprintSettingsController.setSettings(state.footprintOptions, { emit: false, replace: true, persist: false });
          }
        }
        if (activeWidgetRef === widget) {
          syncFootprintRowBar(widget, state);
        }
      }
      try {
        widget.series?.priceScale?.()?.setOptions?.({ minMove: 0 });
      } catch {
        // Ignore missing series scale.
      }
      if (state.activeHeatmap) {
        activateCellHeatmap(widget, state);
      }
    }
    if (state.activeTpo) {
      state.tpoNeedsRefresh = true;
      state.tpoSeriesStale = true;
      state.tpoRequestSeq += 1;
      void refreshCellTpo(widget, state);
    }
    state.interactions?.refreshOverlay?.();
    renderCellBadge(state);
    emitQualityChange(state);
    if (grid && !grid.isDestroyed && grid.active?.()?.widget === widget) {
      emitActiveChange();
    }
  }

  function bindCell(cell) {
    if (!cell?.widget || typeof cell.widget !== 'object') return;
    const widget = cell.widget;
    let state = cellStates.get(widget);

    if (!state) {
      state = pendingById.get(cell.id) ?? createCellState(cell.id);
      pendingById.delete(cell.id);
      state.id = cell.id;
      state.widget = widget;
      const ex = widget.exchange?.() ?? '';
      const sym = widget.symbol?.() ?? '';
      const initResolved = resolveInstrumentInput(sym, ex);
      if (initResolved.ok && !initResolved.changed) {
        state.lastValidInstrument = { exchange: initResolved.exchange, symbol: initResolved.symbol };
      }
      state.instrument = `${ex}:${sym}`;
      state.source = markets[ex]?.name ?? '';
      state.quality = state.quality ?? defaultQualityFor(ex, safeAccess);

      cellStates.set(widget, state);
      trackedWidgets.add(widget);

      const offDestroy = widget.chart?.on?.('destroy', () => cleanupCell(widget));
      const offSymbol = widget.on?.('symbol', () => onWidgetInstrumentChanged(widget, state));
      const offInterval = widget.on?.('interval', () => onWidgetInstrumentChanged(widget, state));
      const offData = widget.on?.('data', event => {
        if (state.cleaned) return;
        if (event?.error) {
          const safeErr = formatUserError(event.error, '차트 데이터를 불러오지 못했습니다.');
          state.dataState = 'error';
          state.dataError = safeErr;
          state.quality = { mode: 'unavailable', stale: true, note: safeErr };
          renderCellBadge(state);
          emitQualityChange(state);
        } else {
          if (state.focusAfterLoad && event?.bars && state.activeFootprint) {
            focusCellFootprint(widget, state);
          }
          const loadedBars = Array.isArray(event?.bars) ? event.bars : (widget.series?.getData?.() ?? []);
          if (loadedBars.length > 0) {
            state.dataState = 'ready';
            state.dataError = '';
          } else if (state.latestBarTime === -Infinity) {
            state.dataState = 'empty';
            state.dataError = '';
          }
          maybeRequestBackfillForBars(widget, state, loadedBars);
          if (
            state.activeHeatmap
            && loadedBars.length > 0
            && Number.isFinite(loadedBars[0]?.time)
            && typeof client.getHeatmapHistory === 'function'
          ) {
            const market = widget.exchange?.() ?? '';
            const symbol = widget.symbol?.() ?? '';
            const curInstrument = `${market}:${symbol}`;
            const nowSec = Math.floor(Date.now() / 1000);
            const targetFrom = Math.max(nowSec - 7 * 86400, Math.floor(loadedBars[0].time));
            const prevFrom = Number.isFinite(state.heatmapHistoryFrom) ? state.heatmapHistoryFrom : nowSec;
            if (market && symbol && state.heatmapInstrument === curInstrument && targetFrom < prevFrom - 60) {
              const reqSeq = state.heatmapRequestSeq;
              state.heatmapHistoryFrom = targetFrom;
              const historySignal = state.heatmapHistoryController?.signal;
              const historyOpts = historySignal ? { signal: historySignal } : undefined;
              Promise.resolve(client.getHeatmapHistory({ market, symbol, from: targetFrom, to: prevFrom }, historyOpts))
                .then(res => {
                  if (
                    state.cleaned
                    || widget.isDestroyed
                    || !state.activeHeatmap
                    || reqSeq !== state.heatmapRequestSeq
                    || (widget.exchange?.() ?? '') !== market
                    || (widget.symbol?.() ?? '') !== symbol
                  ) return;
                  if (res && typeof res === 'object') {
                    if (typeof res.market === 'string' && res.market && res.market !== market) return;
                    if (typeof res.symbol === 'string' && res.symbol && res.symbol !== symbol) return;
                  }
                  const columns = Array.isArray(res?.columns) ? res.columns : Array.isArray(res) ? res : [];
                  if (columns.length === 0) return;
                  const bucket = Number.isFinite(res?.bucket) ? res.bucket : undefined;
                  const mergeFn = state.heatmapController?.mergeHistory ?? state.heatmapController?.setHistory;
                  mergeFn?.(columns, bucket, {
                    bubbles: Array.isArray(res?.bubbles) ? res.bubbles : undefined,
                    cvd: Array.isArray(res?.cvd) ? res.cvd : undefined,
                    snapshot: res?.snapshot ?? undefined,
                  });
                  state.heatmapCollectedSince =
                    state.heatmapController?.getCollectedSince?.() ?? state.heatmapCollectedSince;
                  if (grid && !grid.isDestroyed && grid.active?.()?.widget === widget) {
                    emitActiveChange(true);
                  }
                })
                .catch(() => {});
            }
          }
          if (state.activeFootprint) scheduleCellFootprints(widget, state);
          state.tpoSeriesStale = false;
          if (state.activeTpo && (state.tpoNeedsRefresh || state.tpoSourceBars.length === 0) && loadedBars.length > 0) {
            state.tpoNeedsRefresh = false;
            void refreshCellTpo(widget, state);
          }
        }
        state.interactions?.refreshOverlay?.();
        emitCellData(state, { reason: 'data', event });
      });

      const onVisibleRange = () => {
        if (state.cleaned) return;
        const ts = resolveCellTimeScale(widget);
        const range = ts?.getVisibleLogicalRange?.() ?? widget.chart?.getVisibleLogicalRange?.() ?? null;
        if (range && Number.isFinite(range.from) && range.from <= 10) {
          maybeRequestBackfillForBars(widget, state, widget.series?.getData?.() ?? []);
        }
        if (state.activeFootprint) {
          scheduleCellFootprints(widget, state);
          scheduleViewportBackfill(widget, state);
        }
      };

      const offDrawingChange = (widget?.draw || typeof onDrawingChange === 'function')
        ? widget.chart?.on?.('drawing:change', event => {
        if (destroyed || state.cleaned || restoring) return;
        if (typeof onDrawingChange === 'function') {
          onDrawingChange({
            id: state.id,
            widget,
            symbol: widget.symbol?.() ?? '',
            exchange: widget.exchange?.() ?? '',
            interval: widget.interval?.() ?? '',
            event,
          });
        } else {
          void autoSave();
        }
      })
        : null;
      const symInput = widget.root?.querySelector?.('.oac-sym__input') ?? null;
      const offSymEnter = symInput
        ? attachSymbolInputEnterGuard({
            input: symInput,
            widget,
            feed: state.feed,
            doc: symInput.ownerDocument || cell.element?.ownerDocument || (typeof document !== 'undefined' ? document : null),
            isCleaned: () => state.cleaned,
          })
        : null;
      for (const off of [offDestroy, offSymbol, offInterval, offData, offDrawingChange, offSymEnter]) {
        if (typeof off === 'function') state.unsubs.push(off);
      }

      const interactionContainer =
        widget.chart?._container ||
        cell.element?.querySelector?.('.oac-chart') ||
        cell.chartHost ||
        cell.element;
      if (typeof widget.draw?.alertInfo === 'function' && !widget.draw.alertInfo.__verticalLineWrapped) {
        const baseAlertInfo = widget.draw.alertInfo.bind(widget.draw);
        const wrappedAlertInfo = (id, ...rest) => {
          const baseInfo = baseAlertInfo(id, ...rest);
          if (!baseInfo?.available) {
            const d = widget.draw?.get?.(id);
            if (d?.tool === 'vertical-line') {
              return {
                available: true,
                paneIndex: d.paneIndex ?? 0,
                levels: [{ id: 'time', title: '시각' }],
              };
            }
          }
          return baseInfo;
        };
        wrappedAlertInfo.__verticalLineWrapped = true;
        widget.draw.alertInfo = wrappedAlertInfo;
      }
      const chartObj = widget.chart;
      const supportsIndicators = Boolean(
        chartObj && (
          typeof chartObj.indicators === 'function' ||
          Array.isArray(chartObj.indicators) ||
          typeof chartObj.getIndicators === 'function' ||
          typeof chartObj.listIndicators === 'function' ||
          typeof chartObj.addIndicator === 'function' ||
          typeof chartObj.removeIndicator === 'function'
        )
      );
      if (supportsIndicators) {
        state.indicatorTimezone = attachIndicatorExchangeTimezone(widget, {
          getMarket: () => widget.exchange?.() || 'crypto',
        });
        const dataWindowPrecision = attachDataWindowPrecision(widget);
        state.unsubs.push(() => dataWindowPrecision.destroy());
        const legendContainer = cell.element || widget.root || null;
        state.indicatorLegend = mountIndicatorLegend(widget, {
          container: legendContainer,
          doc: legendContainer?.ownerDocument || undefined,
          modalContainer: legendContainer?.ownerDocument?.body || undefined,
          getMarket: () => widget.exchange?.() || 'crypto',
          onVisibilityChange: () => {
            emitActiveChange(false);
            scheduleIndicatorAutoSave();
          },
        });
        if (typeof chartObj.on === 'function') {
          const onChartObjectsMutated = () => {
            if (state.cleaned || destroyed || restoring) return;
            scheduleIndicatorAutoSave();
          };
          const offObjectsChange = chartObj.on('objects:change', onChartObjectsMutated);
          const offIndicatorRemoved = chartObj.on('indicatorRemoved', onChartObjectsMutated);
          for (const off of [offObjectsChange, offIndicatorRemoved]) {
            if (typeof off === 'function') state.unsubs.push(off);
          }
        }
      }
      const supportsDrawingAlerts = Boolean(
        widget?.draw && (
          typeof widget.draw.get === 'function' ||
          typeof widget.draw.list === 'function' ||
          typeof widget.draw.on === 'function'
        )
      );
      if (supportsDrawingAlerts) {
        try {
          state.drawingAlerts = attachDrawingAlerts(widget, {
            getRules: () => getAlertRules?.() ?? [],
            mutateAlerts: (payload) => client.mutateAlerts?.(payload),
            onNotify: (notice) => {
              if (!notice?.message) return;
              const kind = notice.kind === 'warning' ? 'info' : (notice.kind || 'info');
              (onAlertNotify ?? onToast)?.(notice.message, kind);
            },
          });
        } catch { state.drawingAlerts = null; }
      }
      try {
        patchFilledDrawingHitTest();
        state.drawingTextEditor = attachDrawingTextEditor(widget);
      } catch {
        state.drawingTextEditor = null;
      }
      state.interactions = createChartInteractions({
        widget,
        container: interactionContainer,
        getBottomOverlayOffset: () => cellBottomTablePx(state, widget),
        // OpenAlgo has no range subscription: user pans and zooms arrive on the chart event bus.
        onViewportChange: () => {
          onVisibleRange();
        },
        onScaleChange: () => {
          if (!state.cleaned && state.activeFootprint && state.footprintOptions?.rowSizeMode !== 'manual') {
            scheduleCellFootprints(widget, state);
          }
          if (!state.cleaned && !destroyed && !grid.isDestroyed && grid.active?.()?.widget === widget) {
            emitActiveChange(true);
          }
        },
      });
    } else {
      state.id = cell.id;
      state.widget = widget;
    }

    ensureBadgeElement(cell, state);
    if (state.badgeEl) {
      state.badgeEl.dataset.cellId = cell.id;
      renderCellBadge(state);
    }
    ensureTripleTablesToggleElement(cell, state);
    if (state.tripleTablesToggleEl) {
      state.tripleTablesToggleEl.dataset.cellId = cell.id;
      syncTripleTablesToggleElement(state.tripleTablesToggleEl, resolveCellBottomLayout(widget, state));
    }
    if (resizeObserver) {
      const nextObserved = resolveCellChartOverlayHost(cell, widget) || cell?.element || null;
      if (nextObserved && state.resizeObservedEl !== nextObserved && typeof resizeObserver.observe === 'function') {
        if (state.resizeObservedEl) {
          try { resizeObserver.unobserve?.(state.resizeObservedEl); } catch {}
        }
        try {
          resizeObserver.observe(nextObserved);
          state.resizeObservedEl = nextObserved;
        } catch {
          // Ignore invalid observe target in mock environments.
        }
      }
    }
    if (typeof onCellBind === 'function') {
      try {
        onCellBind(widget, cell);
      } catch {
        // Ignore external cell bind hook error.
      }
    }
  }

  function reconcileCells() {
    if (destroyed || grid.isDestroyed) return;
    const currentCells = grid.cells?.() ?? [];
    const liveWidgets = new Set(currentCells.map(c => c.widget));

    for (const widget of [...trackedWidgets]) {
      if (!liveWidgets.has(widget) || widget.isDestroyed) {
        cleanupCell(widget);
      }
    }

    for (const cell of currentCells) {
      bindCell(cell);
    }
  }

  function buildActivePayload() {
    if (destroyed || grid.isDestroyed) return null;
    const cell = grid.active?.();
    if (!cell?.widget) return null;
    const widget = cell.widget;
    const state = cellStates.get(widget) ?? null;
    const exchange = widget.exchange?.() ?? '';
    return {
      id: cell.id,
      cell,
      widget,
      state,
      symbol: widget.symbol?.() ?? '',
      exchange,
      interval: widget.interval?.() ?? '',
      market: markets[exchange]?.group ?? exchange,
      quality: state?.quality ?? defaultQualityFor(exchange, safeAccess),
      source: state?.source ?? '',
      feedStatus: state?.feedStatus ?? '',
      dataState: state?.dataState ?? 'loading',
      dataError: state?.dataError ?? '',
      latestBarTime: state?.latestBarTime ?? -Infinity,
      activeFootprint: Boolean(state?.activeFootprint),
      footprintStyle: state?.footprintOptions?.cellStyle ?? footprintStyle,
      footprintRows: state?.footprintOptions
        ? (state.footprintOptions.rowSizeMode === 'manual' ? state.footprintOptions.rowTicks : 1)
        : footprintRows,
      footprintOptions: normalizeFootprintSettings(state?.footprintOptions),
      footprintBackfill: state?.footprintBackfill
        ? { ...state.footprintBackfill }
        : { state: 'idle', progress: 0 },
      footprintSampleOnly: Boolean(state?.footprintSampleOnly),
      footprintBarsCount: Array.isArray(state?.footprintBars) ? state.footprintBars.length : 0,
      activeTpo: Boolean(state?.activeTpo),
      tpoSessionMode: state?.tpoSessionMode ?? 'utc',
      tpoOptions: {
        ...(state?.tpoOptions ?? DEFAULT_CELL_TPO_OPTIONS),
        ...(state?.activeTpo && state?.tpoEffectiveConfig
          ? {
              effectiveSession: state.tpoEffectiveConfig.session,
              effectiveBlockMinutes: state.tpoEffectiveConfig.blockMinutes,
              effectiveNotice: state.tpoEffectiveConfig.notice || '',
            }
          : {}),
      },
      tpoSessions: state?.tpoSessions ?? 0,
      activeHeatmap: Boolean(state?.activeHeatmap),
      heatmapOptions: { ...(state?.heatmapOptions ?? {}) },
      heatmapCollectedSince:
        state?.heatmapCollectedSince ?? state?.heatmapController?.getCollectedSince?.() ?? null,
    };
  }

  function emitActiveChange(force = false) {
    const payload = buildActivePayload();
    if (!payload) return;
    if (!force && payload.id === lastActiveId) {
      // Allow callers to receive explicit updates when forced (e.g., symbol/interval/workspace changes).
    }
    lastActiveId = payload.id;
    onActiveChange?.(payload);
  }

  const grid = createGrid(container, {
    preset,
    theme,
    feed: createCellFeed,
    workspaces: repo,
    layouts: false,
    toolbar: false,
    bottombar: false,
    persist,
    storage: syncStorage,
    branding: false,
    drawingScope: 'instrument',
    timezone: initialTimezone,
    onTimezone: zone => writeStorageItem(syncStorage, TIMEZONE_STORAGE_KEY, zone),
    intervals: chartIntervals,
    canSelectInterval: interval => !!timeframe(interval),
    timeframePreferences: timeframePrefs,
    ranges: DEFAULT_RANGES,
    // TradingView 기본 휠 줌(오른쪽 끝 최신 봉 고정)과 동일하게 유지한다.
    zoomAnchor: 'right',
    timeScale: { maxBarSpacing: 220 },
    timeNavigator: { labels: CHART_TIME_NAVIGATOR_LABELS_KO },
    lookbackBars: 260,
    symbol: markets.crypto.first,
    exchange: 'crypto',
    interval: '5m',
    contextMenuItems: (event) => {
      const baseItems = typeof contextMenuItems === 'function'
        ? (contextMenuItems(event) ?? [])
        : Array.isArray(contextMenuItems)
          ? [...contextMenuItems]
          : [];
      const activeWidgetRef = grid?.active?.()?.widget ?? null;
      const activeStateRef = activeWidgetRef ? cellStates.get(activeWidgetRef) : null;
      const drawingItems = activeStateRef?.drawingAlerts?.getContextMenuItems?.(event) ?? [];
      return drawingItems.length ? [...baseItems, ...drawingItems] : baseItems;
    },
    ...(drawingToolbar !== undefined ? { drawingToolbar } : {}),
    ...(rail !== undefined ? { rail } : {}),
    shortcuts: {
      disabledCommands: ['toggleGridVert', 'toggleGridHorz', 'fitContent'],
    },
    translate: (key, fallback, values) => {
      if (typeof translate === 'function') {
        const custom = translate(key, fallback, values);
        if (custom !== undefined) return custom;
      }
      const chartLabel = translateChartLabel(key, fallback);
      if (chartLabel !== undefined) return chartLabel;
      const indicatorParam = translateIndicatorParam(key, fallback);
      if (indicatorParam !== undefined) return indicatorParam;
      if (typeof key === 'string' && Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, key)) {
        return DRAWING_ALERT_TRANSLATIONS[key];
      }
      if (typeof fallback === 'string' && Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, fallback)) {
        return DRAWING_ALERT_TRANSLATIONS[fallback];
      }
      return undefined;
    },
  });

  const gridUnsubs = [];
  let layoutRafHandle = null;
  const offLayout = grid.on?.('layout', () => {
    reconcileCells();
    for (const widget of trackedWidgets) {
      const state = cellStates.get(widget);
      if (state) {
        syncCellBottomMargin(widget, state);
        state.indicatorLegend?.refresh?.();
      }
    }
    if (layoutRafHandle) {
      cancelScheduledFrame(layoutRafHandle);
      layoutRafHandle = null;
    }
    layoutRafHandle = scheduleAnimationFrame(() => {
      layoutRafHandle = null;
      if (destroyed || grid.isDestroyed) return;
      for (const widget of trackedWidgets) {
        const state = cellStates.get(widget);
        state?.indicatorLegend?.refresh?.();
      }
    });
    emitActiveChange(true);
    const activeCellRef = grid.active?.();
    const activeWidgetRef = activeCellRef?.widget ?? null;
    const activeCellState = activeWidgetRef ? cellStates.get(activeWidgetRef) : null;
    if (footprintSettingsController && activeWidgetRef && activeCellState && !activeCellState.cleaned) {
      settingsTargetWidget = activeWidgetRef;
      footprintSettingsController.setSettings(activeCellState.footprintOptions, { emit: false, replace: true, persist: false });
    }
    syncFootprintRowBar(activeWidgetRef, activeCellState);
  });
  const offActive = grid.on?.('active', () => {
    reconcileCells();
    emitActiveChange(true);
    const activeCellRef = grid.active?.();
    const activeWidgetRef = activeCellRef?.widget ?? null;
    const state = activeWidgetRef ? cellStates.get(activeWidgetRef) : null;
    if (footprintSettingsController && activeWidgetRef && state && !state.cleaned) {
      settingsTargetWidget = activeWidgetRef;
      footprintSettingsController.setSettings(state.footprintOptions, { emit: false, replace: true, persist: false });
    }
    syncFootprintRowBar(activeWidgetRef, state);
    if (state) emitQualityChange(state);
  });
  for (const off of [offLayout, offActive]) {
    if (typeof off === 'function') gridUnsubs.push(off);
  }

  if (typeof ResizeObserver === 'function' && container) {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed || grid.isDestroyed) return;
      for (const widget of trackedWidgets) {
        const state = cellStates.get(widget);
        if (state && (state.activeFootprint || state.activeTpo || state.activeHeatmap)) {
          syncCellBottomMargin(widget, state);
          state.interactions?.refreshOverlay?.();
          if (state.activeFootprint && state.footprintOptions?.rowSizeMode !== 'manual') {
            scheduleCellFootprints(widget, state);
          }
        }
      }
    });
    resizeObserver.observe(container);
    for (const cell of grid.cells?.() ?? []) {
      const st = cell?.widget ? cellStates.get(cell.widget) : null;
      const target = st ? (resolveCellChartOverlayHost(cell, cell.widget) || cell?.element || null) : null;
      if (st && target && st.resizeObservedEl !== target) {
        try {
          resizeObserver.observe(target);
          st.resizeObservedEl = target;
        } catch {}
      }
    }
    gridUnsubs.push(() => {
      resizeObserver?.disconnect?.();
      resizeObserver = null;
    });
  }

  reconcileCells();

  async function initRepository() {
    try {
      return await repo.load();
    } catch (error) {
      if (closeableWsStorage) {
        try {
          await closeableWsStorage.close();
        } catch {
          // Ignore close error on failed IDB storage.
        }
        repo = new WorkspaceRepository(createMemoryWorkspaceStorage(), WORKSPACE_NAMESPACE);
        notifyToast('작업공간 저장소를 열지 못해 임시 메모리 저장소로 전환했습니다.', 'error');
        try {
          return await repo.load();
        } catch {
          return null;
        }
      }
      notifyToast('작업공간 목록을 불러오지 못했습니다: ' + formatUserError(error, '다시 시도해 주세요.'), 'error');
      return null;
    }
  }

  const ready = Promise.allSettled([Promise.resolve(grid.ready), initRepository()]).then(() => {
    if (destroyed || grid.isDestroyed) return;
    for (const cell of grid.cells?.() ?? []) {
      const w = cell.widget;
      if (!w || w.isDestroyed) continue;
      if (!timeframe(w.interval?.())) w.setInterval?.('5m');
      if (!w.symbol?.() || !Object.hasOwn(markets, w.exchange?.())) {
        w.setSymbol?.(markets.crypto.first, 'crypto');
      }
      if (w.chart && (savedTimezone || w.chart.timezone?.() === 'Asia/Kolkata')) {
        w.chart.setTimezone?.(savedTimezone ?? 'Asia/Seoul');
      }
    }
    reconcileCells();
    emitActiveChange(true);
    const activeCellRef = grid.active?.();
    const state = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
    if (state) emitQualityChange(state);
  });

  function activeWidget() {
    if (destroyed || grid.isDestroyed) return null;
    return grid.active?.()?.widget ?? null;
  }

  function activeState() {
    const widget = activeWidget();
    return widget ? cellStates.get(widget) ?? null : null;
  }

  function activeCell() {
    if (destroyed || grid.isDestroyed) return null;
    const cell = grid.active?.();
    if (!cell) return null;
    return {
      ...cell,
      state: cell.widget ? cellStates.get(cell.widget) ?? null : null,
    };
  }

  function cells() {
    if (destroyed || grid.isDestroyed) return [];
    return (grid.cells?.() ?? []).map(cell => ({
      ...cell,
      state: cell.widget ? cellStates.get(cell.widget) ?? null : null,
    }));
  }

  function getLayout() {
    if (destroyed || grid.isDestroyed) {
      return { rows: 0, columns: 0, preset: null, rowWeights: [], columnWeights: [], activeId: null, cellCount: 0 };
    }
    return {
      ...grid.layout(),
      activeId: grid.active?.()?.id ?? null,
      links: grid.linkOptions?.() ?? null,
      cellCount: (grid.cells?.() ?? []).length,
    };
  }

  function setPreset(id) {
    if (destroyed || grid.isDestroyed) return false;
    if (!Object.hasOwn(CHART_GRID_LAYOUTS, id)) {
      throw new RangeError(`지원하지 않는 차트 레이아웃 프리셋입니다: ${id}`);
    }
    grid.setPreset(id);
    reconcileCells();
    emitActiveChange(true);
    return true;
  }

  function setTimeLink(on) {
    if (destroyed || grid.isDestroyed) return false;
    const enabled = Boolean(on);
    grid.setLinks({
      viewport: enabled,
      crosshair: enabled,
      symbol: false,
      interval: false,
    });
    return enabled;
  }

  function symbolKeyForWidget(widget) {
    const ex = widget?.exchange?.() ?? '';
    const sym = widget?.symbol?.() ?? '';
    return ex && sym ? `${ex}:${sym}` : '';
  }

  function persistSymbolFootprintRows(widget, options) {
    const key = symbolKeyForWidget(widget);
    if (!key) return;
    saveSymbolFootprintRowSettings(key, options, syncStorage);
  }

  function restoreSymbolFootprintRows(widget, state) {
    const key = symbolKeyForWidget(widget);
    if (!key || !state) return false;
    const saved = loadSymbolFootprintRowSettings(key, syncStorage);
    if (!saved) return false;
    state.footprintOptions = normalizeFootprintSettings(saved, state.footprintOptions);
    state.groupedBars = new WeakMap();
    return true;
  }

  function syncLegacyRowsControlVisibility(hasInlineRowBar) {
    try {
      const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
      const legacyRowsSelect = doc?.getElementById?.('rows');
      const legacyLabel = legacyRowsSelect?.closest?.('label');
      if (legacyLabel) {
        legacyLabel.hidden = Boolean(hasInlineRowBar);
      }
    } catch {
      // Ignore DOM lookup errors in headless/mock environments.
    }
  }

  function ensureFootprintRowBar() {
    if (footprintRowBar || destroyed || !container) return footprintRowBar;
    const parentEl = container.parentElement || container.parentNode || null;
    const isChartStack = Boolean(parentEl?.classList?.contains?.('chart-stack'));
    footprintRowBar = createFootprintRowBar({
      container: isChartStack ? parentEl : container,
      insertBefore: isChartStack ? container : null,
      docked: isChartStack,
      onChange(patch) {
        const w = activeWidget();
        const st = w ? cellStates.get(w) : null;
        if (!w || !st || st.cleaned) return;
        applyCellFootprintOptions(w, st, patch);
        persistSymbolFootprintRows(w, st.footprintOptions);
        saveFootprintSettings(st.footprintOptions, syncStorage);
        if (st.footprintOptions.rowSizeMode === 'auto') {
          footprintRows = 1;
        } else if (patch.rowTicks !== undefined) {
          footprintRows = st.footprintOptions.rowTicks;
        }
        if (footprintSettingsController && settingsTargetWidget === w) {
          footprintSettingsController.setSettings(st.footprintOptions, { emit: false, replace: true, persist: false });
        }
        syncFootprintRowBar(w, st);
        emitActiveChange(true);
      },
      onStep(direction) {
        stepActiveFootprintRows(direction);
      },
      onFontStep(direction) {
        const w = activeWidget();
        const st = w ? cellStates.get(w) : null;
        if (!w || !st || st.cleaned || !st.activeFootprint) return;
        const curAuto = Number.isFinite(st.footprint?.options?.font) ? st.footprint.options.font : FOOTPRINT_READABILITY_OPTIONS.font;
        const nextFont = stepFootprintFontSize(st.footprintOptions?.fontSize, direction, { currentAutoFont: curAuto });
        applyCellFootprintOptions(w, st, { fontSize: nextFont });
        saveFootprintSettings(st.footprintOptions, syncStorage);
        if (footprintSettingsController && settingsTargetWidget === w) {
          footprintSettingsController.setSettings(st.footprintOptions, { emit: false, replace: true, persist: false });
        }
        syncFootprintRowBar(w, st);
        emitActiveChange(true);
      },
      onVerticalZoom() {
        const w = activeWidget();
        const st = w ? cellStates.get(w) : null;
        if (!w || !st || st.cleaned || !st.activeFootprint) return;
        const fpSettings = normalizeFootprintSettings(st.footprintOptions);
        const { plotHeightPx } = resolveFootprintViewportMetrics(w, st, fpSettings);
        const rowStep = st.footprintRowSummary?.rowStep ?? 0;
        const targetPx = typeof fpSettings.fontSize === 'number' && Number.isFinite(fpSettings.fontSize)
          ? Math.max(8, fpSettings.fontSize + 1.5)
          : 10.5;
        const bars = st.footprintBars.length > 0 ? st.footprintBars.slice(-14) : (w.series?.getData?.() ?? []).slice(-14);
        if (rowStep > 0 && plotHeightPx > 0 && bars.length > 0) {
          applyFootprintVerticalFit(w, st, {
            bars,
            rowStep,
            plotHeightPx,
            minRowHeightPx: targetPx,
            force: true,
          });
          flushCellFootprints(w, st);
        }
      },
      onOpenSettings() {
        openFootprintSettings(null, { tab: 'inputs' });
      },
    });
    const rowsControlEl = container?.ownerDocument?.getElementById?.('rows-control') ?? null;
    if (rowsControlEl && footprintRowBar?.extraSlot && rowsControlEl.parentNode !== footprintRowBar.extraSlot) {
      footprintRowBar.extraSlot.appendChild(rowsControlEl);
    }
    if (footprintRowBar?.element) {
      syncLegacyRowsControlVisibility(true);
    }
    return footprintRowBar;
  }

  function syncFootprintRowBar(widget = activeWidget(), state = widget ? cellStates.get(widget) : null) {
    if (destroyed) return;
    if (!widget || !state || state.cleaned || !state.activeFootprint) {
      footprintRowBar?.setVisible?.(false);
      return;
    }
    const bar = ensureFootprintRowBar();
    if (!bar) return;
    bar.setVisible(true);
    const summary = state.footprintRowSummary ?? {};
    bar.sync(state.footprintOptions, summary);
  }

  function stepActiveFootprintRows(direction = 'finer') {
    const w = activeWidget();
    const st = w ? cellStates.get(w) : null;
    if (!w || !st || st.cleaned || !st.activeFootprint) return null;
    const tickSize = st.footprintBars[0]?.rowSize > 0
      ? st.footprintBars[0].rowSize
      : (w.series?.priceScale?.()?.options?.minMove > 0 ? w.series.priceScale().options.minMove : 1);
    const patch = stepFootprintRowConfig(st.footprintOptions, direction, {
      tickSize,
      currentEffectiveRowTicks: st.footprintEffectiveRowMult ?? 1,
    });
    applyCellFootprintOptions(w, st, patch);
    persistSymbolFootprintRows(w, st.footprintOptions);
    saveFootprintSettings(st.footprintOptions, syncStorage);
    if (st.footprintOptions.rowSizeMode === 'auto') {
      footprintRows = 1;
    } else if (st.footprintOptions.rowTicks !== undefined) {
      footprintRows = st.footprintOptions.rowTicks;
    }
    if (footprintSettingsController && settingsTargetWidget === w) {
      footprintSettingsController.setSettings(st.footprintOptions, { emit: false, replace: true, persist: false });
    }
    syncFootprintRowBar(w, st);
    emitActiveChange(true);
    return st.footprintOptions;
  }

  // Bind Ctrl+Wheel and [ / ] keyboard shortcuts on chart container when footprint is active
  if (container && typeof container.addEventListener === 'function') {
    const onWheelRowStep = (event) => {
      if (destroyed || !event?.ctrlKey) return;
      const st = activeState();
      if (!st?.activeFootprint) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      const dir = event.deltaY < 0 ? 'finer' : 'coarser';
      stepActiveFootprintRows(dir);
    };
    container.addEventListener('wheel', onWheelRowStep, { passive: false });
    rowShortcutUnsubs.push(() => container.removeEventListener?.('wheel', onWheelRowStep));

    const win = container.ownerDocument?.defaultView || (typeof globalThis !== 'undefined' ? globalThis.window : null);
    if (win && typeof win.addEventListener === 'function') {
      const onKeyRowStep = (event) => {
        if (destroyed || !event || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key !== '[' && event.key !== ']') return;
        const tag = String(event.target?.tagName ?? '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
        const doc = container.ownerDocument;
        if (doc?.querySelector?.('[role="dialog"][aria-modal="true"]:not([hidden]), .fp-settings-dialog:not([hidden]), .hm-settings-backdrop:not([hidden]), .tpo-settings-popover:not([hidden]), .tpo-settings.tpo-settings--anchored:not([hidden]), #desk-bar-more-menu:not([hidden]), #workspace-menu [role="menu"]:not([hidden]), .quick-interval-popup:not([hidden]), .il-menu:not([hidden]), .oac-menu:not([hidden]), .oac-ctx:not([hidden]), .oac-symbol-picker, .hmp-popover.is-open')) return;
        if (event.target?.closest?.('#bar-replay')) return;
        const st = activeState();
        if (!st?.activeFootprint) return;
        event.preventDefault?.();
        stepActiveFootprintRows(event.key === ']' ? 'finer' : 'coarser');
      };
      win.addEventListener('keydown', onKeyRowStep);
      rowShortcutUnsubs.push(() => win.removeEventListener?.('keydown', onKeyRowStep));
    }
  }

  function setCellFootprintActive(widget, state, active, { skipSymbolRestore = false } = {}) {
    if (!widget || !state || state.cleaned) return false;
    const next = Boolean(active);
    if (next === state.activeFootprint) return state.activeFootprint;

    state.activeFootprint = next;
    if (next) {
      saveFootprintViewport(widget, state);
      hideBaseSeriesForFootprint(widget, state);
      if (!skipSymbolRestore) {
        restoreSymbolFootprintRows(widget, state);
      }
      state.footprintOptions = normalizeFootprintSettings(state.footprintOptions);
      state.footprint ??= createFootprintOverlay(state.footprintOptions.cellStyle, state.footprintOptions);
      state.lastFpTableLayoutKey = '';
      state.footprint.setOptions(buildFootprintPrimitiveOptions(state.footprintOptions, resolveCellBottomLayout(widget, state)));
      syncCellBottomMargin(widget, state);
      widget.chart?.addPrimitive?.(state.footprint);
      focusCellFootprint(widget, state);
      flushCellFootprints(widget, state);
      state.lastBackfillRange = null;
      maybeRequestBackfillForBars(widget, state, widget.series?.getData?.() ?? []);
    } else {
      state.lastBackfillRange = null;
      if (state.viewportTimer) {
        clearTimeout(state.viewportTimer);
        state.viewportTimer = null;
      }
      if (state.rafHandle) {
        cancelScheduledFrame(state.rafHandle);
        state.rafHandle = null;
      }
      state.estimator?.destroy?.();
      state.estimator = null;
      try {
        state.rawTickCache?.clear?.();
      } catch {}
      state.rawTickCacheDirty = true;
      state.groupedBars = new WeakMap();
      if (!hasOtherFootprintCell(widget, state)) {
        state.feed?.cancelBackfill?.();
      }
      if (state.footprintBackfill) {
        state.footprintBackfill = {
          ...state.footprintBackfill,
          state: 'cancelled',
          phase: 'cancelled',
          rateLimited: false,
          retryAfterMs: 0,
          etaMs: 0,
          remainingMs: 0,
          reason: '',
        };
      }
      if (state.footprint) {
        state.footprint.setBars?.([]);
        state.footprint.setMissingOverlayState?.({ missingCandles: [], backfill: state.footprintBackfill });
        try {
          widget.chart?.removePrimitive?.(state.footprint);
        } catch {
          // Ignore removePrimitive errors if chart was destroyed.
        }
      }
      restoreBaseSeriesForFootprint(widget, state);
      restoreFootprintViewport(widget, state);
      syncCellBottomMargin(widget, state);
    }
    state.heatmapController?.setFootprintActive?.(next);
    state.interactions?.refreshOverlay?.();
    if (!grid?.isDestroyed && grid?.active?.()?.widget === widget) {
      syncFootprintRowBar(widget, state);
    }
    return state.activeFootprint;
  }

  function toggleFootprint(force) {
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return false;

    const next = typeof force === 'boolean' ? force : !state.activeFootprint;
    if (next === state.activeFootprint) return state.activeFootprint;

    setCellFootprintActive(widget, state, next);
    emitActiveChange(true);
    return state.activeFootprint;
  }

  function applyCellFootprintOptions(widget, state, patch, { replace = false } = {}) {
    if (!widget || !state || state.cleaned) return null;
    state.footprintOptions = replace
      ? normalizeFootprintSettings(patch)
      : normalizeFootprintSettings(patch, state.footprintOptions);
    state.footprintAdaptiveKey = null;
    state.lastFpTableLayoutKey = '';
    state.footprint?.setOptions?.(buildFootprintPrimitiveOptions(state.footprintOptions, resolveCellBottomLayout(widget, state)));
    state.groupedBars = new WeakMap();
    if (state.activeFootprint) {
      scheduleCellFootprints(widget, state);
      if (!grid?.isDestroyed && grid?.active?.()?.widget === widget) {
        syncFootprintRowBar(widget, state);
      }
    }
    if (state.activeFootprint || state.activeTpo || state.activeHeatmap) {
      syncCellBottomMargin(widget, state);
    }
    return state.footprintOptions;
  }

  function setFootprintOptions(patch = {}) {
    const { style, rows, ...rest } = isPlainRecord(patch) ? patch : {};
    const hasExtendedKeys = Object.keys(rest).length > 0;
    const cellPatch = { ...rest };

    if (style !== undefined) {
      if (!FOOTPRINT_STYLES.has(style)) {
        throw new RangeError(`지원하지 않는 풋프린트 스타일입니다: ${style}`);
      }
      footprintStyle = style;
      cellPatch.cellStyle = style;
      if (rest.displayMode === undefined) {
        cellPatch.displayMode = style === 'ladder' ? 'delta' : 'bidask';
      }
    }
    if (rows !== undefined) {
      const nextRows = Number(rows);
      if (!Number.isFinite(nextRows) || nextRows < 1) {
        throw new RangeError(`유효하지 않은 가격 묶음 배수입니다: ${rows}`);
      }
      footprintRows = nextRows;
      cellPatch.rowTicks = Math.round(nextRows);
      if (rest.rowSizeMode === undefined) {
        cellPatch.rowSizeMode = nextRows > 1 ? 'manual' : 'auto';
      }
    }

    const activeWidgetRef = grid.isDestroyed ? null : grid.active?.()?.widget ?? null;
    if (hasExtendedKeys) {
      const activeCellState = activeWidgetRef ? cellStates.get(activeWidgetRef) : null;
      if (activeWidgetRef && activeCellState && !activeCellState.cleaned) {
        applyCellFootprintOptions(activeWidgetRef, activeCellState, cellPatch);
        if (cellPatch.cellStyle !== undefined) footprintStyle = activeCellState.footprintOptions.cellStyle;
        if (activeCellState.footprintOptions.rowSizeMode === 'auto') {
          footprintRows = 1;
        } else if (cellPatch.rowTicks !== undefined) {
          footprintRows = activeCellState.footprintOptions.rowTicks;
        }
      }
    } else if (style !== undefined || rows !== undefined) {
      for (const widget of trackedWidgets) {
        const state = cellStates.get(widget);
        if (!state || state.cleaned) continue;
        applyCellFootprintOptions(widget, state, cellPatch);
      }
    }

    const activeStateRef = activeWidgetRef ? cellStates.get(activeWidgetRef) : null;
    if (activeWidgetRef && activeStateRef && !activeStateRef.cleaned) {
      persistSymbolFootprintRows(activeWidgetRef, activeStateRef.footprintOptions);
      saveFootprintSettings(activeStateRef.footprintOptions, syncStorage);
      syncFootprintRowBar(activeWidgetRef, activeStateRef);
    }
    if (footprintSettingsController && activeStateRef && settingsTargetWidget === activeWidgetRef) {
      footprintSettingsController.setSettings(activeStateRef.footprintOptions, { emit: false, replace: true, persist: false });
    }
    emitActiveChange(true);

    if (!hasExtendedKeys) {
      return { style: footprintStyle, rows: footprintRows };
    }
    return activeStateRef
      ? { ...activeStateRef.footprintOptions, style: footprintStyle, rows: footprintRows }
      : { style: footprintStyle, rows: footprintRows };
  }

  function openFootprintSettings(target, options = {}) {
    if (destroyed || grid.isDestroyed) return null;
    const hasExplicitWidget = Boolean(target && (target.widget || cellStates.has(target)));
    const targetWidget = hasExplicitWidget
      ? (target.widget ?? target)
      : (grid.active?.()?.widget ?? null);
    const requestedTab = options?.tab ?? (!hasExplicitWidget && target && typeof target === 'object' ? target.tab : undefined);
    const targetState = targetWidget ? cellStates.get(targetWidget) : null;
    if (!targetWidget || !targetState || targetState.cleaned) return null;

    settingsTargetWidget = targetWidget;
    footprintSettingsController ??= createFootprintSettingsController({
      container,
      storage: syncStorage,
      locale: 'ko',
      initialSettings: targetState.footprintOptions,
      onChange(nextSettings) {
        const currentWidget = settingsTargetWidget;
        const currentState = currentWidget ? cellStates.get(currentWidget) : null;
        if (!currentWidget || !currentState || currentState.cleaned) return;
        applyCellFootprintOptions(currentWidget, currentState, nextSettings, { replace: true });
        persistSymbolFootprintRows(currentWidget, currentState.footprintOptions);
        if (grid.active?.()?.widget === currentWidget) {
          footprintStyle = currentState.footprintOptions.cellStyle;
          footprintRows = currentState.footprintOptions.rowSizeMode === 'manual'
            ? currentState.footprintOptions.rowTicks
            : 1;
          emitActiveChange(true);
        }
      },
    });
    footprintSettingsController.setSettings(targetState.footprintOptions, { emit: false, replace: true, persist: false });
    if (typeof requestedTab === 'string' && requestedTab) {
      footprintSettingsController.switchTab?.(requestedTab);
    }
    footprintSettingsController.open();
    return footprintSettingsController;
  }

  function closeFootprintSettings() {
    footprintSettingsController?.close?.();
  }

  function setCellTpoActive(widget, state, active) {
    if (!widget || !state || state.cleaned) return false;
    const next = Boolean(active);
    if (next === state.activeTpo) return state.activeTpo;
    state.activeTpo = next;
    if (next) {
      const isAutoSession = state.tpoOptions?.session === 'auto' || state.tpoOptions?.blockMinutes === 'auto';
      const effectiveTpoOpts = buildEffectiveTpoOptions(widget, state, {
        autoSession: isAutoSession,
        sessionMode: state.tpoSessionMode,
      });
      state.tpoController ??= createTpoController({
        ...effectiveTpoOpts,
        enabled: true,
      });
      state.tpoController.setEnabled(true);
      state.tpoController.setSessionMode(state.tpoSessionMode);
      state.tpoController.setOptions?.(effectiveTpoOpts);
      widget.chart?.addPrimitive?.(state.tpoController.getPrimitive());
      syncCellBottomMargin(widget, state);
      syncCellTpoCandleDimming(widget, state);
      void refreshCellTpo(widget, state);
    } else {
      state.tpoRequestSeq += 1;
      state.tpoController?.setEnabled?.(false);
      state.tpoController?.clear?.();
      if (state.tpoController) {
        try {
          widget.chart?.removePrimitive?.(state.tpoController.getPrimitive());
        } catch {
          // Ignore removePrimitive errors if chart was destroyed.
        }
      }
      state.tpoSourceBars = [];
      state.tpoSessions = 0;
      state.tpoEffectiveConfig = null;
      syncCellBottomMargin(widget, state);
      syncCellTpoCandleDimming(widget, state);
    }
    state.interactions?.refreshOverlay?.();
    return state.activeTpo;
  }

  function toggleTpo(force) {
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return false;

    const next = typeof force === 'boolean' ? force : !state.activeTpo;
    if (next === state.activeTpo) return state.activeTpo;
    setCellTpoActive(widget, state, next);
    emitActiveChange(true);
    return state.activeTpo;
  }

  function setTpoSessionMode(mode = 'utc') {
    const normalized = String(mode ?? '').trim().toLowerCase();
    if (!TPO_SESSION_MODES.has(normalized)) {
      throw new RangeError(`지원하지 않는 TPO 세션 모드입니다: ${mode}`);
    }
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return null;

    state.tpoSessionMode = normalized;
    state.tpoOptions = normalizeCellTpoOptions({ sessionMode: normalized }, state.tpoOptions);
    state.tpoController?.setSessionMode?.(normalized);
    if (state.activeTpo) {
      if (state.tpoSourceBars.length > 0 && state.tpoController) {
        const market = widget.exchange?.() ?? '';
        const seriesBars = state.tpoSeriesStale ? [] : (widget.series?.getData?.() ?? []);
        const isAutoSession = state.tpoOptions?.session === 'auto' || state.tpoOptions?.blockMinutes === 'auto';
        const result = state.tpoController.compute(state.tpoSourceBars, buildEffectiveTpoOptions(widget, state, {
          autoSession: isAutoSession,
          chartBars: seriesBars,
          sessionMode: normalized,
          exchangeTimezone: resolveCellExchangeTimezone(state.tpoOptions, market),
        }));
        state.tpoSessions = result?.sessions?.length ?? state.tpoController.getSessionCount?.() ?? 0;
        state.tpoEffectiveConfig = state.tpoController.getEffectiveConfig?.() ?? null;
        syncCellBottomMargin(widget, state);
      } else {
        void refreshCellTpo(widget, state);
      }
    }
    emitActiveChange(true);
    return state.tpoSessionMode;
  }

  function setTpoOptions(patch = {}) {
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return null;

    const prevOptions = state.tpoOptions ?? DEFAULT_CELL_TPO_OPTIONS;
    state.tpoOptions = normalizeCellTpoOptions(patch, state.tpoOptions);
    state.tpoSessionMode = state.tpoOptions.sessionMode;
    const market = widget.exchange?.() ?? '';
    const exchangeTimezone = resolveCellExchangeTimezone(state.tpoOptions, market);
    const isAutoSession = state.tpoOptions?.session === 'auto' || state.tpoOptions?.blockMinutes === 'auto';
    state.tpoController?.setSessionMode?.(state.tpoSessionMode);
    state.tpoController?.setOptions?.(buildEffectiveTpoOptions(widget, state, {
      autoSession: isAutoSession,
      exchangeTimezone,
    }));
    syncCellBottomMargin(widget, state);
    syncCellTpoCandleDimming(widget, state);
    state.interactions?.refreshOverlay?.();

    if (state.activeTpo) {
      const needsRefetch = !Array.isArray(state.tpoSourceBars)
        || state.tpoSourceBars.length === 0
        || prevOptions.blockMinutes !== state.tpoOptions.blockMinutes
        || prevOptions.session !== state.tpoOptions.session
        || Boolean(prevOptions.rthOnly) !== Boolean(state.tpoOptions.rthOnly);
      if (needsRefetch) {
        void refreshCellTpo(widget, state);
      } else if (state.tpoController) {
        const result = state.tpoController.compute(state.tpoSourceBars, buildEffectiveTpoOptions(widget, state, {
          autoSession: isAutoSession,
          chartBars: widget.series?.getData?.() ?? [],
          sessionMode: state.tpoSessionMode,
          exchangeTimezone,
        }));
        state.tpoSessions = result?.sessions?.length ?? state.tpoController.getSessionCount?.() ?? 0;
        state.tpoEffectiveConfig = state.tpoController.getEffectiveConfig?.() ?? null;
        syncCellBottomMargin(widget, state);
      }
    }
    emitActiveChange(true);
    return { ...state.tpoOptions };
  }

  function toggleHeatmapOverlay(force) {
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return false;

    const next = typeof force === 'boolean' ? force : !state.activeHeatmap;
    if (next === state.activeHeatmap) return state.activeHeatmap;

    state.activeHeatmap = next;
    if (next) {
      activateCellHeatmap(widget, state);
    } else {
      deactivateCellHeatmap(widget, state);
    }
    if (state.activeFootprint) {
      scheduleCellFootprints(widget, state);
    }
    syncCellBottomMargin(widget, state);
    state.interactions?.refreshOverlay?.();
    emitActiveChange(true);
    return state.activeHeatmap;
  }

  function setHeatmapOptions(patch = {}) {
    const cell = grid.isDestroyed ? null : grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) : null;
    if (!widget || !state || state.cleaned) return null;

    const nextPatch = isPlainRecord(patch) ? patch : {};
    const merged = { ...(isPlainRecord(state.heatmapOptions) ? state.heatmapOptions : {}), ...nextPatch };
    if (state.heatmapController?.setSettings) {
      const applied = state.heatmapController.setSettings(merged);
      state.heatmapOptions = isPlainRecord(applied) ? { ...applied } : merged;
    } else {
      state.heatmapOptions = merged;
    }
    syncCellBottomMargin(widget, state);
    state.interactions?.refreshOverlay?.();
    emitActiveChange(true);
    return { ...state.heatmapOptions };
  }

  function getDebugState() {
    if (destroyed || grid.isDestroyed) {
      return {
        symbol: '',
        interval: '',
        barCount: 0,
        footprint: {
          barsWithData: 0,
          expectedBars: 0,
          ratio: 0,
          partialBars: 0,
          backfill: { state: 'idle', progress: 0 },
        },
        tpo: { enabled: false, sessions: 0 },
        heatmap: {
          enabled: false,
          columns: 0,
          collectedSince: null,
          yPriceMin: null,
          yPriceMax: null,
          bubblesCount: 0,
          drawRectCount: 0,
        },
        scale: { auto: true, log: false, percent: false, invert: false },
        activeTool: null,
        priceRange: null,
        lastPrice: null,
        candlesInView: 0,
        visibleTimeRange: null,
        toggles: { footprint: false, tpo: false, heatmap: false },
      };
    }
    const cell = grid.active?.();
    const widget = cell?.widget;
    const state = widget ? cellStates.get(widget) ?? null : null;
    const bars = widget?.series?.getData?.() ?? [];
    const barCount = Array.isArray(bars) ? bars.length : 0;
    const fpBars = Array.isArray(state?.footprintBars) ? state.footprintBars : [];
    const barsWithData = fpBars.filter(
      b => b && ((Array.isArray(b.cells) && b.cells.length > 0) || (b.tradeCount ?? 0) > 0 || (b.volume ?? 0) > 0),
    ).length;
    const expectedBars = barCount;
    const ratio = expectedBars > 0 ? Math.min(1, barsWithData / expectedBars) : 0;
    const partialBars = fpBars.filter(b => b?.partial === true).length;
    const backfill = state?.footprintBackfill
      ? {
          state: state.footprintBackfill.state ?? 'idle',
          progress: Number.isFinite(state.footprintBackfill.progress) ? state.footprintBackfill.progress : 0,
        }
      : { state: 'idle', progress: 0 };

    const scaleState = state?.interactions?.getScaleState?.() ?? null;
    const scale = {
      auto: Boolean(scaleState?.auto ?? true),
      log: Boolean(scaleState?.log ?? false),
      percent: Boolean(scaleState?.percent ?? false),
      invert: Boolean(scaleState?.invert ?? false),
    };
    const rawPriceRange = scaleState?.priceRange ?? null;
    const priceRange = rawPriceRange && Number.isFinite(rawPriceRange.from) && Number.isFinite(rawPriceRange.to)
      ? { min: rawPriceRange.from, max: rawPriceRange.to }
      : (rawPriceRange && Number.isFinite(rawPriceRange.min) && Number.isFinite(rawPriceRange.max)
        ? { min: rawPriceRange.min, max: rawPriceRange.max }
        : null);
    let lastPrice = null;
    if (Array.isArray(bars) && bars.length > 0) {
      for (let i = bars.length - 1; i >= 0; i -= 1) {
        const b = bars[i];
        if (!b || typeof b !== 'object') continue;
        const val = Number.isFinite(b.close) ? b.close : b.value;
        if (Number.isFinite(val)) {
          lastPrice = val;
          break;
        }
      }
    }
    const candlesInView = Number.isFinite(scaleState?.candlesInView) ? scaleState.candlesInView : 0;
    const rawTimeRange = scaleState?.visibleTimeRange ?? null;
    const visibleTimeRange = rawTimeRange && Number.isFinite(rawTimeRange.from) && Number.isFinite(rawTimeRange.to)
      ? { from: rawTimeRange.from, to: rawTimeRange.to }
      : null;
    const heatmapStats = state?.heatmapController?.getDebugStats?.() ?? null;

    return {
      symbol: widget?.symbol?.() ?? '',
      interval: widget?.interval?.() ?? '',
      barCount,
      footprint: {
        barsWithData,
        expectedBars,
        ratio,
        partialBars,
        backfill,
      },
      tpo: {
        enabled: Boolean(state?.activeTpo),
        sessions: state?.tpoSessions ?? state?.tpoController?.getSessionCount?.() ?? 0,
      },
      heatmap: {
        enabled: Boolean(state?.activeHeatmap),
        columns: state?.heatmapController?.getColumnCount?.() ?? 0,
        collectedSince:
          state?.heatmapCollectedSince ?? state?.heatmapController?.getCollectedSince?.() ?? null,
        yPriceMin: heatmapStats?.yPriceMin ?? null,
        yPriceMax: heatmapStats?.yPriceMax ?? null,
        bubblesCount: heatmapStats?.bubblesCount ?? 0,
        drawRectCount: heatmapStats?.drawRectCount ?? 0,
      },
      scale,
      activeTool: (() => { try { return widget?.draw?.activeTool?.() ?? null; } catch { return null; } })(),
      priceRange,
      lastPrice,
      candlesInView,
      visibleTimeRange,
      toggles: {
        footprint: Boolean(state?.activeFootprint),
        tpo: Boolean(state?.activeTpo),
        heatmap: Boolean(state?.activeHeatmap),
      },
    };
  }

  function captureCellTpoMeta() {
    if (destroyed || grid.isDestroyed) return {};
    const out = {};
    for (const cell of grid.cells?.() ?? []) {
      const state = cell?.widget ? cellStates.get(cell.widget) : null;
      if (!state || state.cleaned) continue;
      const sessionMode = normalizeTpoSessionModeValue(state.tpoSessionMode);
      const indicatorVisibility = state.indicatorLegend?.exportVisibilityState?.();
      out[cell.id] = {
        activeFootprint: Boolean(state.activeFootprint),
        footprintBucketVersion: FOOTPRINT_BUCKET_SCHEMA_VERSION,
        footprintOptions: normalizeFootprintSettings(state.footprintOptions),
        ...(state.footprintSavedSeriesStyle ? { footprintSavedSeriesStyle: cloneJson(state.footprintSavedSeriesStyle) } : {}),
        ...(Number.isFinite(state.footprintSavedBarSpacing) ? { footprintSavedBarSpacing: state.footprintSavedBarSpacing } : {}),
        activeTpo: Boolean(state.activeTpo),
        tpoSessionMode: sessionMode,
        tpoOptions: {
          ...(state.tpoOptions ?? DEFAULT_CELL_TPO_OPTIONS),
          sessionMode,
        },
        activeHeatmap: Boolean(state.activeHeatmap),
        heatmapOptions: isPlainRecord(state.heatmapOptions) ? { ...state.heatmapOptions } : {},
        tripleTablesPref: state.tripleTablesPref ?? 'auto',
        ...(indicatorVisibility ? { indicatorVisibility } : {}),
      };
    }
    return out;
  }

  function applyCellTpoMeta(cellMeta) {
    if (destroyed || grid.isDestroyed) return;
    const metaMap = isPlainRecord(cellMeta) ? cellMeta : null;
    for (const cell of grid.cells?.() ?? []) {
      const state = cell?.widget ? cellStates.get(cell.widget) : null;
      if (!state || state.cleaned) continue;
      const entry = metaMap ? metaMap[cell.id] : null;
      if (!isPlainRecord(entry)) {
        if (state.activeFootprint) {
          setCellFootprintActive(cell.widget, state, false);
          if (state.footprintSavedSeriesStyle) {
            restoreBaseSeriesForFootprint(cell.widget, state);
          }
        }
        if (state.activeTpo) {
          setCellTpoActive(cell.widget, state, false);
        }
        if (state.activeHeatmap) {
          state.activeHeatmap = false;
          deactivateCellHeatmap(cell.widget, state);
        }
        syncCellBottomMargin(cell.widget, state);
        continue;
      }
      if (typeof entry.tripleTablesPref === 'string' || typeof entry.tripleTablesPref === 'boolean') {
        state.tripleTablesPref = normalizeTripleOverlayTablesPref(entry.tripleTablesPref);
      } else {
        state.tripleTablesPref = loadTripleOverlayTablesPref(syncStorage);
      }
      const hasSavedFootprintOptions = isPlainRecord(entry.footprintOptions);
      if (hasSavedFootprintOptions) {
        const rawOpts = Number(entry.footprintBucketVersion) >= FOOTPRINT_BUCKET_SCHEMA_VERSION
          ? entry.footprintOptions
          : migrateLegacyCryptoFootprintRowSettings(entry.footprintOptions, cell.widget?.exchange?.());
        state.footprintOptions = normalizeFootprintSettings(rawOpts);
        state.footprintAdaptiveKey = null;
        state.lastFpTableLayoutKey = '';
        state.footprint?.setOptions?.(buildFootprintPrimitiveOptions(state.footprintOptions, resolveCellBottomLayout(cell.widget, state)));
        state.groupedBars = new WeakMap();
        if (grid.active?.()?.widget === cell.widget) {
          footprintStyle = state.footprintOptions.cellStyle;
          footprintRows = state.footprintOptions.rowSizeMode === 'manual' ? state.footprintOptions.rowTicks : 1;
        }
      }
      if (isPlainRecord(entry.footprintSavedSeriesStyle)) {
        state.footprintSavedSeriesStyle = cloneJson(entry.footprintSavedSeriesStyle);
      }
      if (Number.isFinite(entry.footprintSavedBarSpacing)) {
        state.footprintSavedBarSpacing = entry.footprintSavedBarSpacing;
      }
      if (typeof entry.activeFootprint === 'boolean') {
        const wasActiveFootprint = state.activeFootprint;
        setCellFootprintActive(cell.widget, state, entry.activeFootprint, {
          skipSymbolRestore: hasSavedFootprintOptions,
        });
        if (hasSavedFootprintOptions && entry.activeFootprint && wasActiveFootprint) {
          scheduleCellFootprints(cell.widget, state);
          if (grid.active?.()?.widget === cell.widget) {
            syncFootprintRowBar(cell.widget, state);
          }
        }
        if (!entry.activeFootprint && state.footprintSavedSeriesStyle) {
          restoreBaseSeriesForFootprint(cell.widget, state);
        }
      }
      if (hasSavedFootprintOptions && footprintSettingsController && settingsTargetWidget === cell.widget) {
        footprintSettingsController.setSettings(state.footprintOptions, { emit: false, replace: true, persist: false });
      }
      if (isPlainRecord(entry.tpoOptions)) {
        state.tpoOptions = normalizeCellTpoOptions(entry.tpoOptions, state.tpoOptions);
      }
      if (TPO_SESSION_MODES.has(entry.tpoSessionMode)) {
        state.tpoSessionMode = entry.tpoSessionMode;
        state.tpoOptions = normalizeCellTpoOptions({ sessionMode: entry.tpoSessionMode }, state.tpoOptions);
      }
      state.tpoController?.setSessionMode?.(state.tpoSessionMode);
      state.tpoController?.setOptions?.(buildEffectiveTpoOptions(cell.widget, state));
      if (typeof entry.activeTpo === 'boolean') {
        setCellTpoActive(cell.widget, state, entry.activeTpo);
      }
      if (isPlainRecord(entry.heatmapOptions)) {
        state.heatmapOptions = { ...entry.heatmapOptions };
        if (state.heatmapController?.setSettings) {
          const applied = state.heatmapController.setSettings(state.heatmapOptions);
          if (isPlainRecord(applied)) {
            state.heatmapOptions = { ...applied };
          }
        }
      }
      if (typeof entry.activeHeatmap === 'boolean') {
        state.activeHeatmap = entry.activeHeatmap;
        if (entry.activeHeatmap) {
          activateCellHeatmap(cell.widget, state);
        } else {
          deactivateCellHeatmap(cell.widget, state);
        }
      }
      if (isPlainRecord(entry.indicatorVisibility)) {
        state.indicatorLegend?.importVisibilityState?.(entry.indicatorVisibility);
      }
      syncCellBottomMargin(cell.widget, state);
      state.interactions?.refreshOverlay?.();
    }
  }

  function updateAccess(nextAccess) {
    safeAccess.kr = Boolean(nextAccess?.kr);
    safeAccess.us = Boolean(nextAccess?.us);
    safeAccess.usDepth = Boolean(nextAccess?.usDepth);
    if (destroyed || grid.isDestroyed) return { ...safeAccess };

    for (const widget of trackedWidgets) {
      const state = cellStates.get(widget);
      if (!state || state.cleaned) continue;
      const market = widget?.exchange?.() ?? '';
      if (markets[market]?.group !== 'crypto') {
        state.quality = defaultQualityFor(market, safeAccess);
      }
      renderCellBadge(state);
    }

    const activeCellRef = grid.active?.();
    const activeState = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
    if (activeState && !activeState.cleaned) {
      emitQualityChange(activeState);
    }
    return { ...safeAccess };
  }

  async function refreshAll() {
    if (destroyed || grid.isDestroyed) return [];
    const jobs = [];
    for (const cell of grid.cells?.() ?? []) {
      const w = cell.widget;
      if (!w || w.isDestroyed) continue;
      const state = cellStates.get(w);
      let dataJob = null;
      if (typeof w.dataController?.refresh === 'function') {
        dataJob = Promise.resolve(w.dataController.refresh());
        jobs.push(dataJob);
      } else if (typeof w.reload === 'function') {
        dataJob = Promise.resolve(w.reload());
        jobs.push(dataJob);
      }
      if (state && !state.cleaned && state.activeHeatmap && typeof client.getHeatmapHistory === 'function') {
        const market = w.exchange?.() ?? '';
        const symbol = w.symbol?.() ?? '';
        const reqSeq = state.heatmapRequestSeq;
        if (market && symbol) {
          const bars = w.series?.getData?.() ?? [];
          const to = Math.floor(Date.now() / 1000);
          const from = bars.length > 0 && Number.isFinite(bars[0]?.time)
            ? Math.floor(bars[0].time)
            : to - 3600 * 6;
          const historySignal = state.heatmapHistoryController?.signal;
          const historyOpts = historySignal ? { signal: historySignal } : undefined;
          jobs.push(
            Promise.resolve(client.getHeatmapHistory({ market, symbol, from, to }, historyOpts)).then(res => {
              if (state.cleaned || w.isDestroyed || !state.activeHeatmap || reqSeq !== state.heatmapRequestSeq) return;
              const columns = Array.isArray(res?.columns) ? res.columns : Array.isArray(res) ? res : [];
              const bucket = Number.isFinite(res?.bucket) ? res.bucket : undefined;
              const mergeFn = state.heatmapController?.mergeHistory ?? state.heatmapController?.setHistory;
              mergeFn?.(columns, bucket, {
                bubbles: res?.bubbles,
                snapshot: res?.snapshot,
              });
              state.heatmapCollectedSince =
                state.heatmapController?.getCollectedSince?.() ?? res?.collectedSince ?? state.heatmapCollectedSince;
            }),
          );
        }
      }
      if (state && !state.cleaned && state.activeTpo) {
        state.tpoNeedsRefresh = true;
        jobs.push(
          (dataJob ? dataJob.catch(() => {}) : Promise.resolve()).then(() => {
            if (!state.cleaned && !w.isDestroyed && state.activeTpo) {
              return refreshCellTpo(w, state);
            }
          }),
        );
      }
    }
    return Promise.allSettled(jobs);
  }

  function getActiveData() {
    const active = buildActivePayload();
    if (!active) return null;
    return {
      id: active.id,
      symbol: active.symbol,
      exchange: active.exchange,
      interval: active.interval,
      chartType: active.widget.chartType?.() ?? '',
      bars: active.widget.series?.getData?.() ?? [],
      quality: active.quality,
      source: active.source,
      latestBarTime: active.latestBarTime,
      activeFootprint: active.activeFootprint,
      footprintBars: active.state?.footprintBars ?? [],
    };
  }

  function resolveAutosaveWorkspaceId(meta) {
    if (meta?.lastAutosave && Object.hasOwn(meta.lastAutosave, 'activeWorkspaceId')) {
      return meta.lastAutosave.activeWorkspaceId ?? null;
    }
    return meta?.activeId ?? null;
  }

  function resolveGridPersistKeys() {
    if (!persist || !syncStorage) return null;
    const ns = typeof persist === 'string' ? persist : 'default';
    return {
      gridKey: `oac-widget:${ns}:grid`,
      drawingsKey: `oac-widget:${ns}:grid-drawings`,
    };
  }

  function formatInstrumentDrawingKey(exchange, symbol) {
    const sym = typeof symbol === 'string' ? symbol.trim() : '';
    if (!sym) return null;
    const ex = typeof exchange === 'string' ? exchange.trim() : '';
    return ex ? `${encodeURIComponent(ex)}:${encodeURIComponent(sym)}` : encodeURIComponent(sym);
  }

  function parseInstrumentDrawingKey(key) {
    if (typeof key !== 'string' || !key) return null;
    const sep = key.indexOf(':');
    try {
      if (sep < 0) return { exchange: '', symbol: decodeURIComponent(key) };
      return {
        exchange: decodeURIComponent(key.slice(0, sep)),
        symbol: decodeURIComponent(key.slice(sep + 1)),
      };
    } catch {
      return null;
    }
  }

  function readPersistedGridDrawings(drawingsKey) {
    const raw = readStorageItem(syncStorage, drawingsKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (isPlainRecord(parsed) && parsed.version === 1 && isPlainRecord(parsed.charts)) {
        return parsed.charts;
      }
    } catch {
      // Ignore malformed persisted grid drawings.
    }
    return null;
  }

  function snapshotGridDrawings() {
    const out = new Map();
    const keys = resolveGridPersistKeys();
    if (keys) {
      const charts = readPersistedGridDrawings(keys.drawingsKey);
      if (charts) {
        for (const [cellId, entries] of Object.entries(charts)) {
          if (!isPlainRecord(entries)) continue;
          const m = new Map();
          for (const [instKey, drawDoc] of Object.entries(entries)) {
            if (isPlainRecord(drawDoc)) m.set(instKey, cloneJson(drawDoc));
          }
          if (m.size > 0) out.set(cellId, m);
        }
      }
    }
    for (const cell of grid.cells?.() ?? []) {
      const w = cell?.widget;
      if (!w || w.isDestroyed || typeof w.draw?.toJSON !== 'function') continue;
      const curKey = w.instrumentDrawings?.key?.()
        ?? formatInstrumentDrawingKey(w.exchange?.(), w.symbol?.());
      if (!curKey) continue;
      try {
        const doc = w.draw.toJSON();
        if (isPlainRecord(doc)) {
          let m = out.get(cell.id);
          if (!m) {
            m = new Map();
            out.set(cell.id, m);
          }
          m.set(curKey, cloneJson(doc));
        }
      } catch {
        // Ignore drawing snapshot errors on individual cells.
      }
    }
    return out;
  }

  function restoreOtherInstrumentDrawings(snapshot) {
    if (!snapshot || snapshot.size === 0) return;
    const keys = resolveGridPersistKeys();
    const hadDrawingsKey = keys ? readStorageItem(syncStorage, keys.drawingsKey) !== null : false;
    const chartsOut = {};

    for (const cell of grid.cells?.() ?? []) {
      const w = cell?.widget;
      if (!w || w.isDestroyed) continue;
      const curKey = w.instrumentDrawings?.key?.()
        ?? formatInstrumentDrawingKey(w.exchange?.(), w.symbol?.());
      const cellEntries = {};
      const existingLoadedCount = Array.isArray(w.draw?.toJSON?.()?.drawings)
        ? w.draw.toJSON().drawings.length
        : 0;
      const savedMap = snapshot.get(cell.id);
      if (savedMap) {
        for (const [instKey, drawDoc] of savedMap.entries()) {
          if (instKey === curKey && existingLoadedCount > 0) continue;
          const parsedInst = parseInstrumentDrawingKey(instKey);
          if (parsedInst?.symbol && typeof w.instrumentDrawings?.setDocument === 'function') {
            try {
              w.instrumentDrawings.setDocument(parsedInst, cloneJson(drawDoc));
            } catch {
              // Ignore non-active instrument restore failures.
            }
          } else if (instKey === curKey && typeof w.draw?.fromJSON === 'function') {
            try {
              w.draw.fromJSON(cloneJson(drawDoc));
            } catch {
              // Ignore active drawing restore failures.
            }
          }
          cellEntries[instKey] = cloneJson(drawDoc);
        }
      }
      if (curKey && typeof w.draw?.toJSON === 'function') {
        try {
          const curDoc = w.draw.toJSON();
          if (isPlainRecord(curDoc)) cellEntries[curKey] = cloneJson(curDoc);
        } catch {
          // Ignore active cell drawing read failure.
        }
      }
      if (Object.keys(cellEntries).length > 0) {
        chartsOut[cell.id] = cellEntries;
      }
    }

    if (keys && hadDrawingsKey) {
      writeStorageItem(syncStorage, keys.drawingsKey, JSON.stringify({ version: 1, charts: chartsOut }));
    }
  }

  function syncGridPersistFromLive(payload) {
    if (destroyed || grid.isDestroyed || restoring) return;
    const keys = resolveGridPersistKeys();
    if (!keys) return;
    if (readStorageItem(syncStorage, keys.gridKey) !== null) {
      try {
        writeStorageItem(syncStorage, keys.gridKey, JSON.stringify(payload));
      } catch {
        // Ignore grid persist sync failure.
      }
    }
    if (readStorageItem(syncStorage, keys.drawingsKey) !== null) {
      const existing = readPersistedGridDrawings(keys.drawingsKey) ?? {};
      const nextCharts = {};
      for (const cell of grid.cells?.() ?? []) {
        const w = cell?.widget;
        if (!w || w.isDestroyed) continue;
        const cellEntries = isPlainRecord(existing[cell.id]) ? { ...existing[cell.id] } : {};
        const curKey = w.instrumentDrawings?.key?.()
          ?? formatInstrumentDrawingKey(w.exchange?.(), w.symbol?.());
        if (curKey && typeof w.draw?.toJSON === 'function') {
          try {
            const curDoc = w.draw.toJSON();
            if (isPlainRecord(curDoc)) cellEntries[curKey] = cloneJson(curDoc);
          } catch {
            // Ignore drawing serialization failure.
          }
        }
        if (Object.keys(cellEntries).length > 0) {
          nextCharts[cell.id] = cellEntries;
        }
      }
      try {
        writeStorageItem(syncStorage, keys.drawingsKey, JSON.stringify({ version: 1, charts: nextCharts }));
      } catch {
        // Ignore grid-drawings persist sync failure.
      }
    }
  }

  async function listWorkspaces() {
    await ready;
    const catalog = await repo.load();
    const meta = metaStore.read();
    const activeId = catalog.activeWorkspaceId ?? meta.activeId;
    return catalog.workspaces.map(doc => ({
      id: doc.id,
      name: doc.name,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      active: doc.id === activeId,
      paneCount: doc.panes.length,
      preset: doc.layout?.preset ?? `${doc.layout?.rows ?? 1}x${doc.layout?.columns ?? 1}`,
      panelState: meta.panelStates[doc.id] ?? null,
    }));
  }

  async function saveWorkspace(name, panelState) {
    if (destroyed || grid.isDestroyed) {
      throw new Error('차트 작업공간이 종료되었습니다.');
    }
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) {
      throw new Error('작업공간 이름을 입력하세요.');
    }
    let payload;
    let doc;
    try {
      await ready;
      payload = grid.getWorkspace();
      doc = await repo.createWorkspace(trimmed, payload);
      await repo.openWorkspace(doc.id);
    } catch (error) {
      throw new Error(formatWorkspaceStorageError(error, '작업공간을 저장하지 못했습니다.'));
    }

    const meta = metaStore.read();
    const clonedPanelState = panelState !== undefined ? cloneJson(panelState) : null;
    const cellMeta = captureCellTpoMeta();
    if (clonedPanelState !== null) {
      meta.panelStates[doc.id] = clonedPanelState;
    }
    meta.cellStates[doc.id] = cellMeta;
    meta.activeId = doc.id;
    meta.lastAutosave = {
      grid: payload,
      panelState: clonedPanelState,
      cellStates: cellMeta,
      activeWorkspaceId: doc.id,
      savedAt: Date.now(),
    };
    metaStore.write(meta);

    return {
      id: doc.id,
      name: doc.name,
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      grid: doc,
      panelState: meta.panelStates[doc.id] ?? null,
    };
  }

  async function loadWorkspace(id) {
    if (destroyed || grid.isDestroyed) {
      throw new Error('차트 작업공간이 종료되었습니다.');
    }
    let doc;
    try {
      await ready;
      doc = await repo.openWorkspace(id);
    } catch (error) {
      throw new Error(formatWorkspaceStorageError(error, '작업공간을 불러오지 못했습니다.'));
    }
    const preLoadDrawings = snapshotGridDrawings();
    restoring = true;
    let report;
    try {
      report = grid.applyWorkspace(doc);
    } finally {
      restoring = false;
    }
    const meta = metaStore.read();
    const panelState = meta.panelStates[doc.id] ?? null;

    if (!report?.applied) {
      const reason = formatUserError(report?.reason, '작업공간을 적용할 수 없습니다.');
      notifyToast(reason, 'error');
      return {
        id: doc.id,
        name: doc.name,
        applied: false,
        reason,
        grid: doc,
        panelState,
      };
    }

    reconcileCells();
    restoreOtherInstrumentDrawings(preLoadDrawings);
    applyCellTpoMeta(meta.cellStates?.[doc.id]);
    meta.activeId = doc.id;
    meta.lastAutosave = {
      grid: grid.getWorkspace(),
      panelState,
      cellStates: meta.cellStates?.[doc.id] ?? captureCellTpoMeta(),
      activeWorkspaceId: doc.id,
      savedAt: Date.now(),
    };
    metaStore.write(meta);

    emitActiveChange(true);
    const activeCellRef = grid.active?.();
    const activeState = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
    if (activeState) emitQualityChange(activeState);

    return {
      id: doc.id,
      name: doc.name,
      applied: true,
      grid: doc,
      panelState,
    };
  }

  async function renameWorkspace(id, newName) {
    const trimmed = typeof newName === 'string' ? newName.trim() : '';
    if (!trimmed) {
      throw new Error('새 작업공간 이름을 입력하세요.');
    }
    await ready;
    await repo.rename('workspace', id, trimmed);
    const catalog = await repo.load();
    const updated = catalog.workspaces.find(w => w.id === id);
    return {
      id,
      name: updated?.name ?? trimmed,
      updatedAt: updated?.updatedAt ?? Date.now(),
    };
  }

  async function deleteWorkspace(id) {
    await ready;
    await repo.remove('workspace', id);
    const catalog = await repo.load();
    const meta = metaStore.read();
    delete meta.panelStates[id];
    delete meta.cellStates[id];
    if (meta.activeId === id) {
      meta.activeId = catalog.activeWorkspaceId ?? null;
    }
    if (meta.lastAutosave?.activeWorkspaceId === id) {
      meta.lastAutosave = { ...meta.lastAutosave, activeWorkspaceId: null };
    }
    metaStore.write(meta);
    return { id, deleted: true, activeId: meta.activeId };
  }

  async function exportWorkspaceJson(id) {
    await ready;
    const rawJson = await repo.exportDocument('workspace', id);
    const meta = metaStore.read();
    const panelState = meta.panelStates[id];
    const cellStatesMeta = meta.cellStates?.[id];
    const hasCustomCellMeta = isPlainRecord(cellStatesMeta)
      && Object.values(cellStatesMeta).some(v =>
        v?.activeFootprint
        || isPlainRecord(v?.footprintOptions)
        || v?.activeTpo
        || (v?.tpoSessionMode && v.tpoSessionMode !== 'utc')
        || isPlainRecord(v?.tpoOptions)
        || v?.activeHeatmap
        || (isPlainRecord(v?.heatmapOptions) && Object.keys(v.heatmapOptions).length > 0)
        || (Array.isArray(v?.indicatorVisibility?.manualHidden) && v.indicatorVisibility.manualHidden.length > 0)
        || (isPlainRecord(v?.indicatorVisibility?.rules) && Object.keys(v.indicatorVisibility.rules).length > 0)
      );
    if (!panelState && !hasCustomCellMeta) return rawJson;
    const parsed = JSON.parse(rawJson);
    const extra = {};
    if (panelState) extra.panelState = panelState;
    if (hasCustomCellMeta) extra.cellStates = cellStatesMeta;
    return JSON.stringify({ ...parsed, ...extra }, null, 2);
  }

  const MAX_WORKSPACE_IMPORT_BYTES = 2 * 1024 * 1024;
  const MAX_WORKSPACE_IMPORT_DEPTH = 32;
  const DANGEROUS_IMPORT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  function sanitizeImportedValue(value, depth = 0) {
    if (depth > MAX_WORKSPACE_IMPORT_DEPTH) {
      throw new Error('작업공간 JSON 중첩 깊이가 허용 한도를 초과했습니다.');
    }
    if (Array.isArray(value)) {
      return value.map(item => sanitizeImportedValue(item, depth + 1));
    }
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, entry] of Object.entries(value)) {
        if (DANGEROUS_IMPORT_KEYS.has(key)) continue;
        out[key] = sanitizeImportedValue(entry, depth + 1);
      }
      return out;
    }
    return value;
  }

  async function importWorkspaceJson(jsonText) {
    if (typeof jsonText !== 'string' || !jsonText.trim()) {
      throw new Error('가져올 작업공간 JSON 문자열이 비어 있습니다.');
    }
    if (jsonText.length > MAX_WORKSPACE_IMPORT_BYTES) {
      throw new Error('작업공간 파일 크기는 2MB 이하만 가져올 수 있습니다.');
    }
    let rawParsed;
    try {
      rawParsed = JSON.parse(jsonText);
    } catch {
      throw new Error('작업공간 JSON 형식이 올바르지 않습니다.');
    }
    if (!isPlainRecord(rawParsed)) {
      throw new Error('작업공간 문서 형식이 올바르지 않습니다.');
    }
    const parsed = sanitizeImportedValue(rawParsed);

    const panelState = isPlainRecord(parsed.panelState) ? cloneJson(parsed.panelState) : null;
    const cellStatesMeta = isPlainRecord(parsed.cellStates) ? cloneJson(parsed.cellStates) : null;
    const docInput = isPlainRecord(parsed.workspace) && !parsed.kind
      ? { ...parsed.workspace }
      : { ...parsed };
    delete docInput.panelState;
    delete docInput.cellStates;
    if (typeof docInput.name === 'string') {
      docInput.name = docInput.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    }

    if (docInput.kind !== 'workspace') {
      throw new Error('지표 템플릿이 아닌 작업공간 파일만 가져올 수 있습니다.');
    }

    await ready;
    const imported = await repo.importDocument(docInput);
    const meta = metaStore.read();
    if ((panelState || cellStatesMeta) && typeof imported?.id === 'string' && !DANGEROUS_IMPORT_KEYS.has(imported.id)) {
      if (panelState) meta.panelStates[imported.id] = panelState;
      if (cellStatesMeta) meta.cellStates[imported.id] = cellStatesMeta;
      metaStore.write(meta);
    }

    return {
      id: imported.id,
      name: imported.name,
      createdAt: imported.createdAt,
      updatedAt: imported.updatedAt,
      panelState: meta.panelStates[imported.id] ?? null,
    };
  }

  function scheduleIndicatorAutoSave() {
    if (destroyed || grid.isDestroyed || restoring) return;
    if (indicatorAutoSaveTimer != null) {
      clearTimeout(indicatorAutoSaveTimer);
    }
    indicatorAutoSaveTimer = setTimeout(() => {
      indicatorAutoSaveTimer = null;
      if (destroyed || grid.isDestroyed || restoring) return;
      void autoSave();
    }, 80);
  }

  function autoSave(panelState) {
    if (destroyed || grid.isDestroyed) return Promise.resolve(null);
    if (indicatorAutoSaveTimer != null) {
      clearTimeout(indicatorAutoSaveTimer);
      indicatorAutoSaveTimer = null;
    }
    const payload = grid.getWorkspace();
    const meta = metaStore.read();
    const clonedPanelState = panelState !== undefined
      ? cloneJson(panelState)
      : meta.lastAutosave?.panelState ?? null;
    meta.lastAutosave = {
      grid: payload,
      panelState: clonedPanelState,
      cellStates: captureCellTpoMeta(),
      activeWorkspaceId: resolveAutosaveWorkspaceId(meta),
      savedAt: Date.now(),
    };
    metaStore.write(meta);
    syncGridPersistFromLive(payload);
    return Promise.resolve(meta.lastAutosave);
  }

  function sanitizeRestoredCells() {
    let repaired = false;
    let hadInvalid = false;
    for (const cell of grid.cells?.() ?? []) {
      const w = cell?.widget;
      if (!w || w.isDestroyed) continue;
      const state = cellStates.get(w);
      const rawSymbol = w.symbol?.() ?? '';
      const rawExchange = w.exchange?.() ?? '';
      const resolved = resolveInstrumentInput(rawSymbol, rawExchange);
      if (resolved.ok) {
        if (resolved.changed) {
          repaired = true;
          if (state) state.resolvingInstrument = true;
          try {
            w.setSymbol?.(resolved.symbol, resolved.exchange);
          } finally {
            if (state) state.resolvingInstrument = false;
          }
          if (state) {
            state.lastValidInstrument = { exchange: resolved.exchange, symbol: resolved.symbol };
            onWidgetInstrumentChanged(w, state);
          }
        } else if (state) {
          state.lastValidInstrument = { exchange: resolved.exchange, symbol: resolved.symbol };
        }
      } else {
        repaired = true;
        hadInvalid = true;
        const fallbackEx = Object.hasOwn(markets, rawExchange) ? rawExchange : 'crypto';
        const fallbackSym = markets[fallbackEx].first;
        if (state) state.resolvingInstrument = true;
        try {
          w.setSymbol?.(fallbackSym, fallbackEx);
        } finally {
          if (state) state.resolvingInstrument = false;
        }
        if (state) {
          state.lastValidInstrument = { exchange: fallbackEx, symbol: fallbackSym };
          onWidgetInstrumentChanged(w, state);
        }
      }
    }
    if (hadInvalid) {
      notifyToast('저장된 종목 형식이 올바르지 않아 기본 종목으로 복원했습니다.', 'warn');
    }
    return repaired;
  }

  async function restoreLast() {
    await ready;
    if (destroyed || grid.isDestroyed) {
      return { restored: false, source: null, id: null, panelState: null };
    }
    restoring = true;
    try {
      const meta = metaStore.read();

      // If openalgo-charts grid already restored its persisted workspace + per-instrument
      // drawings (grid-drawings), do NOT call grid.applyWorkspace(meta.lastAutosave.grid):
      // applyWorkspace resets the grid's per-instrument drawing store and would erase other
      // instruments' drawings or overwrite recent adds/moves/deletes with a stale snapshot.
      const restoredReport = typeof grid.restored === 'function' ? grid.restored() : grid.restored;
      if (restoredReport?.applied) {
        reconcileCells();
        const restoredId = resolveAutosaveWorkspaceId(meta);
        const repaired = sanitizeRestoredCells();
        if (repaired) {
          meta.lastAutosave = {
            ...(meta.lastAutosave ?? {}),
            grid: grid.getWorkspace(),
            panelState: meta.lastAutosave?.panelState ?? null,
            cellStates: meta.lastAutosave?.cellStates ?? captureCellTpoMeta(),
            activeWorkspaceId: restoredId,
            savedAt: Date.now(),
          };
          metaStore.write(meta);
        }
        applyCellTpoMeta(
          meta.lastAutosave?.cellStates ?? (restoredId ? meta.cellStates?.[restoredId] : null),
        );
        emitActiveChange(true);
        const activeCellRef = grid.active?.();
        const state = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
        if (state) emitQualityChange(state);
        return {
          restored: true,
          source: 'autosave',
          id: restoredId,
          panelState: meta.lastAutosave?.panelState ?? (restoredId ? meta.panelStates?.[restoredId] ?? null : null),
          report: restoredReport,
        };
      }

      if (meta.lastAutosave?.grid) {
        try {
          const validPayload = parseWorkspacePayload(meta.lastAutosave.grid);
          const report = grid.applyWorkspace(validPayload);
          if (report?.applied) {
            reconcileCells();
            const repaired = sanitizeRestoredCells();
            if (repaired) {
              meta.lastAutosave = {
                ...meta.lastAutosave,
                grid: grid.getWorkspace(),
                savedAt: Date.now(),
              };
              metaStore.write(meta);
            }
            applyCellTpoMeta(meta.lastAutosave.cellStates);
            emitActiveChange(true);
            const activeCellRef = grid.active?.();
            const state = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
            if (state) emitQualityChange(state);
            return {
              restored: true,
              source: 'autosave',
              id: Object.hasOwn(meta.lastAutosave, 'activeWorkspaceId')
                  ? (meta.lastAutosave.activeWorkspaceId ?? null)
                  : (meta.activeId ?? null),
              panelState: meta.lastAutosave.panelState ?? null,
              report,
            };
          }
        } catch {
          // Fall back to last opened named workspace below.
        }
      }

      try {
        const catalog = await repo.load();
        const targetId = catalog.activeWorkspaceId ?? meta.activeId;
        const doc = targetId ? catalog.workspaces.find(w => w.id === targetId) : null;
        if (doc) {
          const report = grid.applyWorkspace(doc);
          if (report?.applied) {
            reconcileCells();
            sanitizeRestoredCells();
            applyCellTpoMeta(meta.cellStates?.[doc.id]);
            emitActiveChange(true);
            const activeCellRef = grid.active?.();
            const state = activeCellRef?.widget ? cellStates.get(activeCellRef.widget) : null;
            if (state) emitQualityChange(state);
            return {
              restored: true,
              source: 'workspace',
              id: doc.id,
              name: doc.name,
              panelState: meta.panelStates[doc.id] ?? null,
              report,
            };
          }
        }
      } catch {
        // Ignore restore failure and continue with default layout.
      }

      return { restored: false, source: null, id: null, panelState: null };
    } finally {
      restoring = false;
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (indicatorAutoSaveTimer != null) {
      clearTimeout(indicatorAutoSaveTimer);
      indicatorAutoSaveTimer = null;
    }

    if (layoutRafHandle) {
      cancelScheduledFrame(layoutRafHandle);
      layoutRafHandle = null;
    }

    for (const off of gridUnsubs) {
      try {
        off?.();
      } catch {
        // Ignore unsubscribe error.
      }
    }
    gridUnsubs.length = 0;

    while (rowShortcutUnsubs.length) {
      try {
        rowShortcutUnsubs.pop()();
      } catch {
        // Ignore shortcut cleanup error.
      }
    }
    try {
      footprintRowBar?.destroy?.();
    } catch {
      // Ignore footprint row bar destroy error.
    }
    footprintRowBar = null;
    try {
      footprintSettingsController?.destroy?.();
    } catch {
      // Ignore footprint settings controller destroy error.
    }
    footprintSettingsController = null;
    settingsTargetWidget = null;

    for (const widget of [...trackedWidgets]) {
      cleanupCell(widget);
    }
    pendingById.clear();

    try {
      timeframePrefs?.destroy?.();
    } catch {
      // Ignore preference cleanup error.
    }

    try {
      if (!grid.isDestroyed) grid.destroy();
    } catch {
      // Ignore grid destroy error.
    }

    if (closeableWsStorage) {
      void closeableWsStorage.close().catch(() => {});
    }
  }

  return {
    ready,
    activeWidget,
    activeCell,
    getActiveInteractions: () => activeState()?.interactions || null,
    cells,
    getLayout,
    setPreset,
    setTimeLink,
    toggleFootprint,
    setFootprintOptions,
    openFootprintSettings,
    closeFootprintSettings,
    stepFootprintRows: stepActiveFootprintRows,
    refreshDrawingAlertBadges(rules) {
      for (const widget of trackedWidgets) {
        const state = cellStates.get(widget);
        state?.drawingAlerts?.refreshBadges?.(rules);
      }
    },
    toggleTpo,
    setTpoSessionMode,
    setTpoOptions,
    toggleHeatmapOverlay,
    setHeatmapOptions,
    toggleTripleOverlayTables(force) {
      const cell = grid.isDestroyed ? null : grid.active?.();
      const widget = cell?.widget;
      const state = widget ? cellStates.get(widget) : null;
      if (!widget || !state || state.cleaned) return null;
      return toggleCellTripleOverlayTables(widget, state, force);
    },
    getTripleOverlayLayout() {
      const cell = grid.isDestroyed ? null : grid.active?.();
      const widget = cell?.widget;
      const state = widget ? cellStates.get(widget) : null;
      if (!widget || !state || state.cleaned) return null;
      return resolveCellBottomLayout(widget, state);
    },
    getDebugState,
    updateAccess,
    refreshAll,
    getActiveData,
    listWorkspaces,
    saveWorkspace,
    loadWorkspace,
    renameWorkspace,
    deleteWorkspace,
    exportWorkspaceJson,
    importWorkspaceJson,
    autoSave,
    restoreLast,
    destroy,
  };
}
