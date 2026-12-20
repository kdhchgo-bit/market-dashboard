export const FOOTPRINT_SETTINGS_KEY = 'market-desk-footprint-settings-v1';
export const FOOTPRINT_ESTIMATE_METHODS = Object.freeze(['taker', 'tick']);
export const DEFAULT_FOOTPRINT_ESTIMATE_METHOD = 'taker';

export const FOOTPRINT_ROW_SIZE_MODES = Object.freeze(['auto', 'count', 'price', 'manual']);

export const FOOTPRINT_PRICE_STEP_UNITS = Object.freeze(['ticks', 'price']);

export const FOOTPRINT_TARGET_ROWS_PRESETS = Object.freeze([5, 10, 20, 40]);

export const FOOTPRINT_PRICE_STEP_PRESETS = Object.freeze([5, 10, 25, 50, 100]);
export const FOOTPRINT_FONT_SIZE_OPTIONS = Object.freeze(['auto', 7, 8, 9, 10, 11, 12, 13, 14]);

export const FOOTPRINT_SYMBOL_ROWS_LEGACY_KEY = 'market-desk-footprint-symbol-rows-v1';

export const FOOTPRINT_SYMBOL_ROWS_KEY = 'market-desk-footprint-symbol-rows-v2';

export const FOOTPRINT_BUCKET_SCHEMA_VERSION = 2;

export const DEFAULT_FOOTPRINT_ROW_CONFIG = Object.freeze({
  rowSizeMode: 'auto',
  targetRows: 10,
  priceStepUnit: 'price',
  rowTicks: 1,
  rowPriceStep: 50,
});

export const FOOTPRINT_DISPLAY_MODES = Object.freeze([
  'bidask',
  'volume',
  'delta',
  'imbalance',
  'deltaPct',
  'deltaShadedVolume',
]);

export const FOOTPRINT_CELL_STYLES = Object.freeze(['profile', 'heatmap', 'ladder']);

export const FOOTPRINT_POC_STYLES = Object.freeze(['outline', 'marker']);

export const FOOTPRINT_CVD_RESETS = Object.freeze(['none', 'session']);

export const FOOTPRINT_AGG_PERIOD_OPTIONS = Object.freeze([
  { value: 0, label: 'Chart Interval' },
  { value: 60, label: '1m' },
  { value: 300, label: '5m' },
  { value: 900, label: '15m' },
  { value: 3600, label: '1h' },
]);

export const FOOTPRINT_SUMMARY_ROW_OPTIONS = Object.freeze([
  { value: 'volume', label: 'Volume' },
  { value: 'askVolume', label: 'Ask Vol' },
  { value: 'bidVolume', label: 'Bid Vol' },
  { value: 'delta', label: 'Delta' },
  { value: 'deltaPct', label: 'Delta %' },
  { value: 'cvd', label: 'CVD' },
  { value: 'minDelta', label: 'Min Delta' },
  { value: 'maxDelta', label: 'Max Delta' },
  { value: 'trades', label: 'Trades' },
  { value: 'cumVolume', label: 'Cum Vol' },
  { value: 'cvdRatio', label: 'CVD Ratio' },
  { value: 'session', label: 'Session' },
]);

export const FOOTPRINT_SETTINGS_LABELS = Object.freeze({
  en: Object.freeze({
    title: 'Footprint Settings',
    reset: 'Reset',
    defaults: 'Defaults',
    cancel: 'Cancel',
    confirm: 'OK',
    close: 'Close',
    tabsLabel: 'Footprint settings tabs',
    tabDisplay: 'Display',
    sectionInputs: 'Inputs',
    sectionStyle: 'Style',
    sectionSummaryRows: 'Summary Rows',
    groupRowSize: 'Row Sizing',
    groupAggregation: 'Aggregation & Filters',
    groupAppearance: 'Display & Font',
    groupImbalance: 'Imbalance',
    groupLevels: 'POC & Value Area',
    groupDeltaEstimate: 'Delta & Estimate',
    buyColor: 'Buy',
    sellColor: 'Sell',
    unitTimes: 'x',
    unitRows: 'rows',
    unitPercent: '%',
    estimateHelpToggle: 'Estimated Footprint Guide',
    summarySelectAll: 'Select All',
    summaryClearAll: 'Hide All',
    summaryEmptyNotice: 'No summary rows selected. Check items below or click "Select All" to display the summary table.',
    resetAppliedNotice: 'Restored all footprint settings to defaults.',
    storageErrorNotice: 'Could not save settings to storage. Check available storage space and try again.',
    pocDisabledReason: 'Enable Show POC to customize style and color.',
    valueAreaDisabledReason: 'Enable Show Value Area to customize percentage and color.',
    estimateDisabledReason: 'Enable Fill missing bars to choose an estimate method.',
    validationInvalidNumber: '{field}: Please enter a valid number. Reverted to {value}.',
    validationClampedMin: '{field}: Minimum value is {min}. Adjusted to {value}.',
    validationClampedRange: '{field}: Allowed range is {min}~{max}. Adjusted to {value}.',
    rowSize: 'Row Size',
    rowSizeAuto: 'Auto',
    rowSizeCount: 'Number of Rows',
    rowSizePrice: 'Price Step',
    rowSizeManual: 'Manual (Ticks)',
    rowSizeHint: 'Auto fits visible range/ATR; Number of Rows targets rows per bar; Price Step sets fixed ticks or price width.',
    rowSizeModeHints: Object.freeze({
      auto: 'Automatically adjusts row height from visible price range and bar volatility.',
      count: 'Targets a fixed number of price rows inside each bar.',
      price: 'Groups each row by a fixed price width or tick multiple.',
      manual: 'Manually fixes the tick multiple per footprint row.',
    }),
    targetRows: 'Rows Per Bar',
    targetRowsHint: 'Target number of price rows inside each bar (e.g. 5, 10, 20, 40).',
    priceStepUnit: 'Step Unit',
    priceStepUnitTicks: 'Ticks',
    priceStepUnitPrice: 'Price',
    rowPriceStep: 'Row Price Width',
    rowPriceStepHint: 'Fixed price interval per footprint row (e.g. 10, 25, 50, 100).',
    ticksPerRow: 'Ticks Per Row',
    ticksPerRowHint: 'Number of price ticks grouped into each footprint row.',
    aggPeriod: 'Aggregation Period',
    aggPeriodChart: 'Chart Interval',
    aggPeriodLabels: Object.freeze({
      0: 'Chart Interval',
      60: '1m',
      300: '5m',
      900: '15m',
      3600: '1h',
    }),
    aggPeriodHint: 'Re-aggregates cached ticks locally without re-downloading.',
    minTradeSize: 'Min Trade Size',
    minTradeSizeHint: 'Ignore trades/cells smaller than this quantity.',
    cvdReset: 'CVD Reset',
    cvdResetNone: 'None',
    cvdResetSession: 'Session',
    cvdResetHint: 'Reset Cumulative Volume Delta at each session boundary.',
    displayMode: 'Display Mode',
    fontSize: 'Font Size',
    fontSizeAuto: 'Auto',
    fontSizeHint: 'Adjust font size so dense rows remain readable.',
    displayModes: Object.freeze({
      bidask: 'Bid / Ask',
      volume: 'Volume',
      delta: 'Delta',
      imbalance: 'Imbalance',
      deltaPct: 'Delta %',
      deltaShadedVolume: 'Delta Shaded Volume',
    }),
    cellStyle: 'Cell Style',
    cellStyles: Object.freeze({
      profile: 'Profile',
      heatmap: 'Heatmap',
      ladder: 'Ladder',
    }),
    imbalanceRatio: 'Imbalance Ratio',
    imbalanceRatioHint: 'Diagonal Bid×Ask imbalance multiplier (e.g. 3 = 300%).',
    stackedImbalances: 'Stacked Imbalances',
    stackedImbalancesHint: 'Minimum consecutive diagonal imbalances to highlight (0 disables).',
    imbalanceColors: 'Imbalance Colors',
    poc: 'POC',
    showPoc: 'Show POC',
    pocOutline: 'Outline',
    pocMarker: 'Marker',
    valueArea: 'Value Area %',
    showValueArea: 'Show Value Area',
    valueAreaHint: 'Percentage of bar volume included in Value Area (10–99%).',
    deltaLabels: 'Delta Labels',
    showDeltaLabels: 'Show Delta Labels',
    estimate: 'Estimated Footprint',
    showEstimate: 'Fill missing bars',
    estimateMethod: 'Estimate Method',
    estimateMethods: Object.freeze({
      taker: 'Taker Buy Volume (Binance)',
      tick: 'Up-tick / Down-tick (Tick Rule)',
    }),
    estimateHint: 'Bars without real trades are shown as faded dashed candles estimated from lower-timeframe (1m) klines. Defaults to exchange taker buy volume (avoids ±100% 1m futures bias); tick rule remains selectable. Replaced by real trades; excluded from CVD and alerts.',
    summaryRows: Object.freeze({
      volume: 'Volume',
      askVolume: 'Ask Vol',
      bidVolume: 'Bid Vol',
      delta: 'Delta',
      deltaPct: 'Delta %',
      cvd: 'CVD',
      minDelta: 'Min Delta',
      maxDelta: 'Max Delta',
      trades: 'Trades',
      cumVolume: 'Cum Vol',
      cvdRatio: 'CVD Ratio',
      session: 'Session',
    }),
  }),
  ko: Object.freeze({
    title: '풋프린트 설정',
    reset: '초기화',
    defaults: '기본값',
    cancel: '취소',
    confirm: '확인',
    close: '닫기',
    tabsLabel: '풋프린트 설정 탭',
    tabDisplay: '표시',
    sectionInputs: '입력',
    sectionStyle: '스타일',
    sectionSummaryRows: '하단 요약 행',
    groupRowSize: '행 크기',
    groupAggregation: '집계 · 필터',
    groupAppearance: '표시 · 글자',
    groupImbalance: '불균형',
    groupLevels: '최대 거래량(POC) · 값 영역(VA)',
    groupDeltaEstimate: '델타 · 추정',
    buyColor: '매수',
    sellColor: '매도',
    unitTimes: '배',
    unitRows: '행',
    unitPercent: '%',
    estimateHelpToggle: '추정 풋프린트 안내',
    summarySelectAll: '전체 선택',
    summaryClearAll: '모두 숨김',
    summaryEmptyNotice: '표시할 요약 행이 없습니다. 하단 요약 표를 보려면 항목을 선택하거나 "전체 선택"을 누르세요.',
    resetAppliedNotice: '모든 풋프린트 설정을 기본값으로 복원했습니다.',
    storageErrorNotice: '설정을 저장 공간에 기록하지 못했습니다. 저장 용량을 확인한 뒤 다시 시도해 주세요.',
    pocDisabledReason: 'POC 표시를 켜면 스타일과 색상을 바꿀 수 있습니다.',
    valueAreaDisabledReason: '값 영역 표시를 켜면 비율(%)과 색상을 바꿀 수 있습니다.',
    estimateDisabledReason: '비는 봉 추정 표시를 켜면 추정 방식을 선택할 수 있습니다.',
    validationInvalidNumber: '{field}: 올바른 숫자를 입력해 주세요. 이전 값({value})으로 되돌렸습니다.',
    validationClampedMin: '{field}: {min} 이상으로 입력해야 합니다. {value}(으)로 조정했습니다.',
    validationClampedRange: '{field}: {min}~{max} 범위로 입력해야 합니다. {value}(으)로 조정했습니다.',
    rowSize: '행 크기',
    rowSizeAuto: '자동',
    rowSizeCount: '개수별 (봉당 행 수)',
    rowSizePrice: '가격대별 (폭)',
    rowSizeManual: '수동 (틱 배수)',
    rowSizeHint: '자동은 화면/변동성에 맞춰 계산하며, 개수별·가격대별로 막대 밀도를 직접 지정할 수 있습니다.',
    rowSizeModeHints: Object.freeze({
      auto: '화면 가격 폭과 봉 변동성에 맞춰 읽기 쉬운 행 높이를 자동으로 계산합니다.',
      count: '봉 하나에 들어갈 목표 행 개수를 지정해 밀도를 일정하게 맞춥니다.',
      price: '한 행이 차지하는 가격 폭(금액 또는 틱 배수)을 고정합니다.',
      manual: '한 행에 묶을 최소 호가(틱) 배수를 직접 지정합니다.',
    }),
    targetRows: '봉당 목표 행 수',
    targetRowsHint: '봉 하나에 표시할 목표 행 개수입니다 (예: 5, 10, 20, 40).',
    priceStepUnit: '가격 폭 단위',
    priceStepUnitTicks: '틱 배수',
    priceStepUnitPrice: '금액',
    rowPriceStep: '행 가격 폭',
    rowPriceStepHint: '한 행이 차지하는 가격 폭(금액)입니다 (예: 10, 25, 50, 100).',
    ticksPerRow: '행당 틱 수',
    ticksPerRowHint: '한 풋프린트 행에 묶을 최소 호가(틱) 배수입니다.',
    aggPeriod: '집계 주기',
    aggPeriodChart: '차트 주기',
    aggPeriodLabels: Object.freeze({
      0: '차트 주기',
      60: '1분',
      300: '5분',
      900: '15분',
      3600: '1시간',
    }),
    aggPeriodHint: '캐시된 체결 데이터로 재다운로드 없이 즉시 재집계합니다.',
    minTradeSize: '최소 체결량',
    minTradeSizeHint: '지정 수량 미만의 체결/셀을 제외합니다.',
    cvdReset: '누적 델타(CVD) 초기화',
    cvdResetNone: '유지 (초기화 안 함)',
    cvdResetSession: '세션마다',
    cvdResetHint: '누적 델타(CVD)를 세션 경계에서 0으로 초기화합니다.',
    displayMode: '표시 방식',
    fontSize: '글자 크기',
    fontSizeAuto: '자동',
    fontSizeHint: '봉당 행 수가 많을 때 글자 크기를 줄여 숫자를 읽을 수 있게 합니다.',
    displayModes: Object.freeze({
      bidask: '매도 × 매수',
      volume: '거래량',
      delta: '델타',
      imbalance: '불균형',
      deltaPct: '델타 %',
      deltaShadedVolume: '델타 음영 거래량',
    }),
    cellStyle: '셀 스타일',
    cellStyles: Object.freeze({
      profile: '프로파일',
      heatmap: '히트맵',
      ladder: '래더',
    }),
    imbalanceRatio: '불균형 비율',
    imbalanceRatioHint: '대각선 매수·매도 불균형 배수 (예: 3 = 300%).',
    stackedImbalances: '연속 불균형',
    stackedImbalancesHint: '연속 대각선 불균형 최소 행 수 (0이면 끔).',
    imbalanceColors: '불균형 색상',
    poc: '최대 거래량 (POC)',
    showPoc: 'POC 표시',
    pocOutline: '테두리',
    pocMarker: '마커',
    valueArea: '값 영역 (VA) %',
    showValueArea: '값 영역 표시',
    valueAreaHint: '봉 거래량 대비 값 영역(VAH~VAL) 비율 (10~99%).',
    deltaLabels: '델타 라벨',
    showDeltaLabels: '봉 하단 델타 표시',
    estimate: '추정 풋프린트',
    showEstimate: '비는 봉을 추정으로 표시',
    estimateMethod: '추정 방식',
    estimateMethods: Object.freeze({
      taker: '체결 매수량 기준',
      tick: '업틱/다운틱 (틱 규칙)',
    }),
    estimateHint: '실체결이 아직 없는 봉만 하위 분봉(1분 등) 데이터 추정값으로 흐린 점선 봉을 표시합니다. 기본값은 거래소 체결 매수량으로 매수·매도를 나누며(1분봉 선물 ±100% 편향 방지), 업틱/다운틱(틱 규칙)으로 전환할 수 있습니다. 실체결이 들어오면 자동 교체되며 누적 델타(CVD)·알림에는 포함하지 않습니다.',
    summaryRows: Object.freeze({
      volume: '총 거래량',
      askVolume: '매수 거래량',
      bidVolume: '매도 거래량',
      delta: '델타',
      deltaPct: '델타 %',
      cvd: '누적 델타 (CVD)',
      minDelta: '최소 델타',
      maxDelta: '최대 델타',
      trades: '체결 건수',
      cumVolume: '누적 거래량',
      cvdRatio: '누적 델타 비율',
      session: '세션',
    }),
  }),
});

const VALID_SUMMARY_ROWS = FOOTPRINT_SUMMARY_ROW_OPTIONS.map((item) => item.value);

export const DEFAULT_FOOTPRINT_SETTINGS = Object.freeze({
  rowSizeMode: 'auto',
  rowTicks: 1,
  displayMode: 'bidask',
  cellStyle: 'profile',
  imbalanceRatio: 3,
  stackedImbalances: 3,
  imbalanceBuyColor: '#22b8a3',
  imbalanceSellColor: '#e66c81',
  showPoc: true,
  pocStyle: 'outline',
  pocColor: '#f7cd8a',
  showValueArea: true,
  valueAreaPercent: 0.7,
  valueAreaColor: '#5682b6',
  aggPeriodSec: 0,
  minTradeSize: 0,
  summaryRows: Object.freeze(['volume', 'askVolume', 'bidVolume', 'delta', 'deltaPct', 'cvd']),
  showDeltaLabels: true,
  cvdReset: 'none',
});

const STYLE_ATTR = 'data-footprint-settings-style';

const FOOTPRINT_SETTINGS_CSS = `
.fp-settings-dialog,
.fp-settings-dialog * {
  box-sizing: border-box;
}
.fp-settings-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 950;
  width: min(440px, calc(100vw - 24px));
  max-height: min(580px, calc(100vh - 48px));
  outline: none;
  display: flex;
  flex-direction: column;
  background: var(--panel, #1e222d);
  color: var(--text, #d1d4dc);
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-lg, 8px);
  box-shadow: var(--shadow-pop, 0 18px 48px rgba(0, 0, 0, 0.55));
  overflow: hidden;
  font-family: inherit;
  font-size: var(--ui-text-sm, 12px);
  line-height: 1.4;
}
.fp-settings-dialog[hidden] {
  display: none;
}
.fp-settings-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-2, 8px);
  padding: 12px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--panel, #1e222d);
}
.fp-settings-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-strong, var(--text, #d1d4dc));
}
.fp-settings-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-md, 6px);
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 18px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.fp-settings-close:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  border-color: var(--border, #2a2e39);
}
.fp-settings-tabs {
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: 4px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--canvas, #131722);
}
.fp-settings-tab {
  position: relative;
  height: 36px;
  padding: 0 12px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.fp-settings-tab:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
}
.fp-settings-tab[aria-selected="true"] {
  color: var(--accent, #2962ff);
  font-weight: 600;
}
.fp-settings-tab[aria-selected="true"]::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--accent, #2962ff);
}
.fp-settings-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.fp-settings-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fp-settings-section[hidden] {
  display: none;
}
.fp-settings-section-title {
  margin: 0;
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--muted, #787b86);
}
.fp-settings-subheading {
  margin: 4px 0 0;
  padding-top: 8px;
  border-top: 1px solid var(--line, var(--border, #2a2e39));
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--muted, #787b86);
}
.fp-settings-row {
  display: grid;
  grid-template-columns: minmax(124px, 1fr) minmax(200px, 1.45fr);
  align-items: center;
  gap: 4px 12px;
  min-height: 32px;
}
.fp-settings-row[hidden] {
  display: none;
}
.fp-settings-row.is-muted {
  opacity: 0.65;
}
.fp-settings-label {
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
  min-width: 0;
}
.fp-settings-control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
}
.fp-settings-control > .fp-settings-select,
.fp-settings-control > .fp-settings-number {
  flex: 1 1 72px;
  min-width: 72px;
}
.fp-settings-control > .fp-settings-estimate-method {
  flex: 1 1 180px;
  width: 100%;
}
.fp-settings-unit {
  flex-shrink: 0;
  color: var(--muted, #787b86);
  font-size: var(--ui-text-xs, 11px);
  white-space: nowrap;
}
.fp-settings-disabled-reason {
  grid-column: 2;
  margin: 0;
  color: var(--warn, #ff9800);
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.4;
}
.fp-settings-disabled-reason[hidden] {
  display: none;
}
.fp-settings-inline-hint {
  margin: 0;
  padding: 4px 8px;
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--canvas, #131722);
  border: 1px solid var(--line, var(--border, #2a2e39));
  color: var(--muted, #787b86);
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.45;
}
.fp-settings-select,
.fp-settings-number {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
  font-variant-numeric: tabular-nums;
}
.fp-settings-select:hover:not(:disabled),
.fp-settings-number:hover:not(:disabled),
.fp-settings-color:hover:not(:disabled) {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.fp-settings-select:disabled,
.fp-settings-number:disabled,
.fp-settings-color:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.fp-settings-color {
  flex-shrink: 0;
  width: 32px;
  height: 28px;
  padding: 2px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--surface, #1e222d);
  cursor: pointer;
}
.fp-settings-color-pair {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--muted, #787b86);
  font-size: 11.5px;
}
.fp-settings-check {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}
.fp-settings-check input {
  width: 15px;
  height: 15px;
  padding: 0;
  margin: 0;
  accent-color: var(--accent, #2962ff);
  cursor: pointer;
}
.fp-settings-help {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--line, var(--border, #2a2e39));
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fp-settings-help-toggle {
  align-self: flex-start;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--muted, #787b86);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.fp-settings-help-toggle:hover,
.fp-settings-help-toggle[aria-expanded="true"] {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.fp-settings-hint {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--line, var(--border, #2a2e39));
  border-radius: var(--ui-radius-md, 6px);
  background: var(--canvas, #131722);
  color: var(--muted, #787b86);
  font-size: 11.5px;
  line-height: 1.5;
}
.fp-settings-hint[hidden] {
  display: none;
}
.fp-settings-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 4px;
}
.fp-settings-summary-count {
  font-size: 11.5px;
  color: var(--muted, #787b86);
  font-variant-numeric: tabular-nums;
}
.fp-settings-summary-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.fp-settings-mini-btn {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--surface, #1e222d);
  color: var(--muted, #787b86);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.fp-settings-mini-btn:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.fp-settings-empty-note {
  margin: 0;
  padding: 8px 12px;
  border: 1px dashed var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--canvas, #131722);
  color: var(--muted, #787b86);
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.45;
}
.fp-settings-empty-note[hidden] {
  display: none;
}
.fp-settings-summary-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 8px;
}
.fp-settings-summary-grid .fp-settings-check {
  justify-content: flex-start;
  min-height: 30px;
  padding: 4px 8px;
  border-radius: var(--ui-radius-md, 6px);
  white-space: normal;
}
.fp-settings-summary-grid .fp-settings-check:hover {
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.045)));
}
.fp-settings-validation {
  flex-shrink: 0;
  margin: 0 16px 8px;
  padding: 8px 12px;
  border: 1px solid var(--warn, #ff9800);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--text-strong, var(--text, #d1d4dc));
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.45;
}
.fp-settings-validation.is-error {
  border-color: var(--bad, #f23645);
}
.fp-settings-validation.is-info {
  border-color: var(--accent, #2962ff);
}
.fp-settings-validation[hidden] {
  display: none;
}
.fp-settings-footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--canvas, #131722);
}
.fp-settings-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.fp-settings-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.fp-settings-btn:hover {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  color: var(--text-strong, var(--text, #d1d4dc));
}
.fp-settings-btn-primary {
  border-color: var(--accent, #2962ff);
  background: var(--accent, #2962ff);
  color: #ffffff;
  font-weight: 600;
}
.fp-settings-btn-primary:hover {
  border-color: var(--accent-hover, var(--accent, #1e53e5));
  background: var(--accent-hover, var(--accent, #1e53e5));
  color: #ffffff;
}
.fp-settings-select:focus-visible,
.fp-settings-number:focus-visible,
.fp-settings-color:focus-visible,
.fp-settings-check input:focus-visible,
.fp-settings-tab:focus-visible,
.fp-settings-help-toggle:focus-visible,
.fp-settings-mini-btn:focus-visible,
.fp-settings-btn:focus-visible,
.fp-settings-close:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}
@media (max-width: 480px) {
  .fp-settings-dialog {
    width: calc(100vw - 16px);
    max-height: calc(100vh - 24px);
  }
  .fp-settings-tabs {
    padding: 0 8px;
    overflow-x: auto;
  }
  .fp-settings-body {
    padding: 12px;
  }
  .fp-settings-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .fp-settings-disabled-reason {
    grid-column: 1;
  }
  .fp-settings-summary-grid {
    grid-template-columns: 1fr;
  }
  .fp-settings-validation {
    margin: 0 12px 8px;
  }
  .fp-settings-footer {
    padding: 12px;
    flex-wrap: wrap;
  }
}
`.trim();

function cloneSettings(settings) {
  return {
    ...settings,
    summaryRows: [...settings.summaryRows],
  };
}

function normalizeEnum(value, allowed, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  if (allowed.includes(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const matched = allowed.find((item) => item.toLowerCase() === lower);
  return matched ?? fallback;
}

function normalizeNumber(value, min, max, fallback, { round = false } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  let next = round ? Math.round(num) : num;
  if (min !== null && next < min) next = min;
  if (max !== null && next > max) next = max;
  return next;
}

function normalizePositiveInt(value, min, fallback) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < min) return fallback;
  return Math.max(min, Math.round(num));
}

function normalizeValueAreaPercent(value, fallback) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  const normalized = num > 1 && num <= 100 ? num / 100 : num;
  const clamped = Math.min(0.99, Math.max(0.1, normalized));
  return Math.round(clamped * 10000) / 10000;
}

function normalizeColor(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function normalizeBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeSummaryRows(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  const seen = new Set();
  const result = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const canonical = normalizeEnum(item, VALID_SUMMARY_ROWS, null);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
    }
  }
  return result;
}

function fontSizeEntry(value, fallback) {
  const size = normalizeFootprintFontSize(value, fallback ?? 'auto');
  return size === 'auto' || size === undefined ? {} : { fontSize: size };
}

function applyNormalization(src, base) {
  return {
    rowSizeMode: normalizeEnum(src.rowSizeMode, FOOTPRINT_ROW_SIZE_MODES, base.rowSizeMode),
    rowTicks: normalizePositiveInt(src.rowTicks, 1, base.rowTicks),
    displayMode: normalizeEnum(src.displayMode, FOOTPRINT_DISPLAY_MODES, base.displayMode),
    // 'auto' 는 저장하지 않는다(값이 없으면 자동).
    ...fontSizeEntry(src.fontSize !== undefined ? src.fontSize : base.fontSize, base.fontSize),
    cellStyle: normalizeEnum(src.cellStyle, FOOTPRINT_CELL_STYLES, base.cellStyle),
    imbalanceRatio: normalizeNumber(src.imbalanceRatio, 1, 20, base.imbalanceRatio),
    stackedImbalances: normalizeNumber(src.stackedImbalances, 0, 20, base.stackedImbalances, { round: true }),
    imbalanceBuyColor: normalizeColor(src.imbalanceBuyColor, base.imbalanceBuyColor),
    imbalanceSellColor: normalizeColor(src.imbalanceSellColor, base.imbalanceSellColor),
    showPoc: normalizeBool(src.showPoc, base.showPoc),
    pocStyle: normalizeEnum(src.pocStyle, FOOTPRINT_POC_STYLES, base.pocStyle),
    pocColor: normalizeColor(src.pocColor, base.pocColor),
    showValueArea: normalizeBool(src.showValueArea, base.showValueArea),
    valueAreaPercent: normalizeValueAreaPercent(
      src.valueAreaPercent ?? src.valueAreaPct,
      base.valueAreaPercent,
    ),
    valueAreaColor: normalizeColor(src.valueAreaColor, base.valueAreaColor),
    aggPeriodSec: normalizeNumber(src.aggPeriodSec, 0, null, base.aggPeriodSec, { round: true }),
    minTradeSize: normalizeNumber(src.minTradeSize, 0, null, base.minTradeSize),
    summaryRows: normalizeSummaryRows(src.tableRows ?? src.summaryRows, base.summaryRows),
    showDeltaLabels: normalizeBool(src.showDeltaLabels, base.showDeltaLabels),
    cvdReset: normalizeEnum(src.cvdReset, FOOTPRINT_CVD_RESETS, base.cvdReset),
    // On by default; the key is stored only when the user switched it off.
    ...(normalizeBool(src.showEstimate, base.showEstimate ?? true) ? {} : { showEstimate: false }),
    // Taker buy volume by default; stored only when switched away from default.
    ...(() => {
      const method = normalizeEnum(
        src.estimateMethod,
        FOOTPRINT_ESTIMATE_METHODS,
        base.estimateMethod ?? DEFAULT_FOOTPRINT_ESTIMATE_METHOD,
      );
      return method === DEFAULT_FOOTPRINT_ESTIMATE_METHOD ? {} : { estimateMethod: method };
    })(),
  };
}

function attachExtendedRowFields(normalized, src, base) {
  const hasExtended =
    normalized.rowSizeMode === 'count'
    || normalized.rowSizeMode === 'price'
    || src.targetRows !== undefined
    || src.priceStepUnit !== undefined
    || src.rowPriceStep !== undefined
    || base.targetRows !== undefined
    || base.priceStepUnit !== undefined
    || base.rowPriceStep !== undefined;
  if (!hasExtended) return normalized;

  const baseTargetRows = Number.isFinite(base.targetRows) && base.targetRows >= 1
    ? Math.round(base.targetRows)
    : DEFAULT_FOOTPRINT_ROW_CONFIG.targetRows;
  const baseUnit = normalizeEnum(base.priceStepUnit, FOOTPRINT_PRICE_STEP_UNITS, DEFAULT_FOOTPRINT_ROW_CONFIG.priceStepUnit);
  const basePriceStep = Number.isFinite(base.rowPriceStep) && base.rowPriceStep > 0
    ? base.rowPriceStep
    : DEFAULT_FOOTPRINT_ROW_CONFIG.rowPriceStep;

  return {
    ...normalized,
    targetRows: normalizeNumber(src.targetRows, 1, 200, baseTargetRows, { round: true }),
    priceStepUnit: normalizeEnum(src.priceStepUnit, FOOTPRINT_PRICE_STEP_UNITS, baseUnit),
    rowPriceStep: normalizeNumber(src.rowPriceStep, 1e-6, 1e9, basePriceStep),
  };
}

/**
 * Normalize a footprint settings patch against a base settings object.
 */
export function normalizeFootprintFontSize(value, fallback = 'auto') {
  if (value === undefined || value === null || value === '') {
    return fallback === 'auto' ? 'auto' : normalizeFootprintFontSize(fallback, 'auto');
  }
  if (value === 'auto') return 'auto';
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return fallback === 'auto' ? 'auto' : normalizeFootprintFontSize(fallback, 'auto');
  }
  return Math.max(7, Math.min(14, Math.round(num)));
}

export function stepFootprintFontSize(current, direction = 'smaller', { currentAutoFont = 10 } = {}) {
  const numericSteps = [7, 8, 9, 10, 11, 12, 13, 14];
  const cur = normalizeFootprintFontSize(current, 'auto');
  const base = cur === 'auto'
    ? Math.max(7, Math.min(14, Math.round(Number.isFinite(currentAutoFont) ? currentAutoFont : 10)))
    : cur;
  if (direction === 'auto') return 'auto';
  if (direction === 'smaller') {
    for (let i = numericSteps.length - 1; i >= 0; i--) {
      if (numericSteps[i] < base) return numericSteps[i];
    }
    return numericSteps[0];
  }
  for (let i = 0; i < numericSteps.length; i++) {
    if (numericSteps[i] > base) return numericSteps[i];
  }
  return numericSteps[numericSteps.length - 1];
}

export function normalizeFootprintSettings(patch, base = DEFAULT_FOOTPRINT_SETTINGS) {
  const rawBase = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
  const baseObj = base === DEFAULT_FOOTPRINT_SETTINGS
    ? DEFAULT_FOOTPRINT_SETTINGS
    : attachExtendedRowFields(
      applyNormalization(rawBase, DEFAULT_FOOTPRINT_SETTINGS),
      rawBase,
      DEFAULT_FOOTPRINT_SETTINGS,
    );

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return cloneSettings(baseObj);
  }
  const core = applyNormalization(patch, baseObj);
  return attachExtendedRowFields(core, patch, baseObj);
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof globalThis !== 'undefined' ? globalThis.localStorage ?? null : null;
  } catch {
    return null;
  }
}

/**
 * Load footprint settings from storage, falling back to defaults.
 */
export function loadFootprintSettings(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') {
    return cloneSettings(DEFAULT_FOOTPRINT_SETTINGS);
  }
  try {
    const raw = store.getItem(FOOTPRINT_SETTINGS_KEY);
    if (!raw) return cloneSettings(DEFAULT_FOOTPRINT_SETTINGS);
    return normalizeFootprintSettings(JSON.parse(raw));
  } catch {
    return cloneSettings(DEFAULT_FOOTPRINT_SETTINGS);
  }
}

function saveFootprintSettingsInternal(settings, storage) {
  const normalized = normalizeFootprintSettings(settings);
  const store = resolveStorage(storage);
  let persisted = true;
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(FOOTPRINT_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      persisted = false;
    }
  }
  return { normalized, persisted };
}

/**
 * Normalize and persist footprint settings to storage.
 */
export function saveFootprintSettings(settings, storage) {
  return saveFootprintSettingsInternal(settings, storage).normalized;
}

/**
 * Convert normalized footprint settings into `openalgo-charts/profile` `Footprint.setOptions(...)` options.
 */
export function toFootprintPrimitiveOptions(settings) {
  const s = normalizeFootprintSettings(settings);
  return {
    displayMode: s.displayMode,
    cellStyle: s.cellStyle,
    imbalanceRatio: s.imbalanceRatio,
    stackedImbalances: s.stackedImbalances,
    imbalanceBuyColor: s.imbalanceBuyColor,
    imbalanceSellColor: s.imbalanceSellColor,
    showPoc: s.showPoc,
    pocStyle: s.pocStyle,
    pocColor: s.pocColor,
    showValueArea: s.showValueArea,
    valueAreaPercent: s.valueAreaPercent,
    valueAreaColor: s.valueAreaColor,
    tableRows: [...s.summaryRows],
    showDeltaLabels: s.showDeltaLabels,
    cvdReset: s.cvdReset,
  };
}

/**
 * Determine whether changing from `prev` to `next` requires client-side data re-aggregation
 * (as opposed to primitive-only style updates). Neither requires re-downloading network data.
 */
export function needsFootprintReaggregation(prev, next) {
  const a = normalizeFootprintSettings(prev);
  const b = normalizeFootprintSettings(next);
  return a.rowSizeMode !== b.rowSizeMode
    || ((b.rowSizeMode === 'manual' || b.rowSizeMode === 'price') && a.rowTicks !== b.rowTicks)
    || (b.rowSizeMode === 'count' && a.targetRows !== b.targetRows)
    || (b.rowSizeMode === 'price' && (a.priceStepUnit !== b.priceStepUnit || a.rowPriceStep !== b.rowPriceStep))
    || a.aggPeriodSec !== b.aggPeriodSec
    || a.minTradeSize !== b.minTradeSize;
}

/**
 * Extract complete row-sizing configuration from any footprint settings object.
 */
export function resolveFootprintRowConfig(settings) {
  const s = normalizeFootprintSettings(settings);
  const defaultUnit = s.rowSizeMode === 'manual' ? 'ticks' : DEFAULT_FOOTPRINT_ROW_CONFIG.priceStepUnit;
  const priceStepUnit = s.priceStepUnit === 'ticks'
    ? 'ticks'
    : (s.priceStepUnit === 'price' ? 'price' : defaultUnit);
  return {
    rowSizeMode: s.rowSizeMode,
    targetRows: Number.isFinite(s.targetRows) ? s.targetRows : DEFAULT_FOOTPRINT_ROW_CONFIG.targetRows,
    priceStepUnit,
    rowTicks: s.rowTicks,
    rowPriceStep: Number.isFinite(s.rowPriceStep) && s.rowPriceStep > 0
      ? s.rowPriceStep
      : DEFAULT_FOOTPRINT_ROW_CONFIG.rowPriceStep,
  };
}

const COUNT_STEPS = Object.freeze([2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 150, 200]);
const NICE_125 = Object.freeze([1, 2, 2.5, 5]);

function stepNiceValue(current, direction, { min = 1, max = 5000, integer = true } = {}) {
  const safe = Number.isFinite(current) && current > 0 ? current : min;
  const exp = Math.floor(Math.log10(safe));
  const candidates = [];
  for (let e = exp - 1; e <= exp + 1; e++) {
    const base = Math.pow(10, e);
    for (const m of NICE_125) {
      const val = integer ? Math.round(m * base) : Number((m * base).toPrecision(6));
      if (val >= min && val <= max) candidates.push(val);
    }
  }
  const unique = [...new Set(candidates)].sort((a, b) => a - b);
  if (direction === 'up') {
    const next = unique.find((v) => v > safe * (1 + 1e-6));
    return next ?? Math.min(max, integer ? Math.ceil(safe * 1.5) : Number((safe * 1.5).toPrecision(4)));
  }
  const prev = [...unique].reverse().find((v) => v < safe * (1 - 1e-6));
  return prev ?? Math.max(min, integer ? Math.floor(safe / 1.5) : Number((safe / 1.5).toPrecision(4)));
}

/**
 * Step footprint row density one notch finer ('finer' = more rows / smaller price step)
 * or coarser ('coarser' = fewer rows / larger price step).
 */
export function stepFootprintRowConfig(
  settings,
  direction = 'finer',
  { tickSize = 1, currentEffectiveRowTicks = 1 } = {},
) {
  const cfg = resolveFootprintRowConfig(settings);
  const finer = direction === 'finer';

  if (cfg.rowSizeMode === 'count') {
    const cur = cfg.targetRows;
    if (finer) {
      const next = COUNT_STEPS.find((v) => v > cur) ?? Math.min(200, cur + 10);
      return { rowSizeMode: 'count', targetRows: next };
    }
    const prev = [...COUNT_STEPS].reverse().find((v) => v < cur) ?? Math.max(1, cur - 1);
    return { rowSizeMode: 'count', targetRows: prev };
  }

  if (cfg.rowSizeMode === 'price' && cfg.priceStepUnit === 'price') {
    const minStep = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
    const nextStep = stepNiceValue(cfg.rowPriceStep, finer ? 'down' : 'up', {
      min: minStep,
      max: 1e8,
      integer: minStep >= 1,
    });
    return { rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: nextStep };
  }

  const baseTicks = cfg.rowSizeMode === 'auto'
    ? (Number.isFinite(currentEffectiveRowTicks) && currentEffectiveRowTicks >= 1 ? Math.round(currentEffectiveRowTicks) : 1)
    : cfg.rowTicks;
  const nextTicks = stepNiceValue(baseTicks, finer ? 'down' : 'up', {
    min: 1,
    max: 5000,
    integer: true,
  });
  return {
    rowSizeMode: cfg.rowSizeMode === 'manual' ? 'manual' : 'price',
    priceStepUnit: 'ticks',
    rowTicks: nextTicks,
  };
}

function normalizeSymbolKey(symbolKey) {
  return typeof symbolKey === 'string' ? symbolKey.trim().toUpperCase() : '';
}

function isCryptoMarketKey(symbolKeyOrExchange) {
  const raw = String(symbolKeyOrExchange ?? '').trim().toUpperCase();
  if (!raw) return false;
  const exchange = raw.includes(':') ? raw.split(':')[0] : raw;
  return exchange === 'CRYPTO' || exchange === 'SPOT' || exchange === 'UPBIT';
}

function normalizeSymbolRowEntry(entry, defaultUnit = DEFAULT_FOOTPRINT_ROW_CONFIG.priceStepUnit) {
  const mode = normalizeEnum(entry.rowSizeMode, FOOTPRINT_ROW_SIZE_MODES, 'auto');
  const fallbackUnit = mode === 'manual' ? 'ticks' : defaultUnit;
  return {
    rowSizeMode: mode,
    targetRows: normalizeNumber(entry.targetRows, 1, 200, DEFAULT_FOOTPRINT_ROW_CONFIG.targetRows, { round: true }),
    priceStepUnit: normalizeEnum(entry.priceStepUnit, FOOTPRINT_PRICE_STEP_UNITS, fallbackUnit),
    rowTicks: normalizePositiveInt(entry.rowTicks, 1, 1),
    rowPriceStep: normalizeNumber(entry.rowPriceStep, 1e-6, 1e9, DEFAULT_FOOTPRINT_ROW_CONFIG.rowPriceStep),
  };
}

/**
 * Migrate legacy v1 crypto footprint row settings (10x coarser raw bucket) to v2 (1 USDT for BTC).
 */
export function migrateLegacyCryptoFootprintRowSettings(entry, symbolKeyOrExchange) {
  if (!entry || typeof entry !== 'object') return entry;
  const ver = Number(entry.bucketVersion);
  if (Number.isFinite(ver) && ver >= FOOTPRINT_BUCKET_SCHEMA_VERSION) {
    return entry;
  }
  const normalized = normalizeSymbolRowEntry(entry, 'ticks');
  if (!isCryptoMarketKey(symbolKeyOrExchange)) {
    return { ...entry, ...normalized };
  }
  const usesTickMultiplier = normalized.rowSizeMode === 'manual'
    || (normalized.rowSizeMode === 'price' && normalized.priceStepUnit === 'ticks');
  if (!usesTickMultiplier) {
    return { ...entry, ...normalized };
  }
  const scaledTicks = Math.max(1, Math.min(5000, Math.round(normalized.rowTicks * 10)));
  return {
    ...entry,
    ...normalized,
    rowTicks: scaledTicks,
  };
}

/**
 * Load per-symbol saved footprint row configuration from storage.
 * Automatically migrates legacy v1 entries (crypto rowTicks x10) to v2 without deleting v1.
 */
export function loadSymbolFootprintRowSettings(symbolKey, storage) {
  const key = normalizeSymbolKey(symbolKey);
  if (!key) return null;
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') return null;
  try {
    const rawV2 = store.getItem(FOOTPRINT_SYMBOL_ROWS_KEY);
    if (rawV2) {
      const mapV2 = JSON.parse(rawV2);
      if (mapV2 && typeof mapV2 === 'object' && mapV2[key] && typeof mapV2[key] === 'object') {
        return normalizeSymbolRowEntry(mapV2[key]);
      }
    }
    const rawV1 = store.getItem(FOOTPRINT_SYMBOL_ROWS_LEGACY_KEY);
    if (!rawV1) return null;
    const mapV1 = JSON.parse(rawV1);
    if (!mapV1 || typeof mapV1 !== 'object' || !mapV1[key] || typeof mapV1[key] !== 'object') return null;
    const migrated = normalizeSymbolRowEntry(
      migrateLegacyCryptoFootprintRowSettings(mapV1[key], key),
      'ticks',
    );
    saveSymbolFootprintRowSettings(key, migrated, store);
    return migrated;
  } catch {
    return null;
  }
}

/**
 * Save per-symbol footprint row configuration to storage (bounded to 100 symbols).
 */
export function saveSymbolFootprintRowSettings(symbolKey, settings, storage) {
  const key = normalizeSymbolKey(symbolKey);
  if (!key) return null;
  const cfg = resolveFootprintRowConfig(settings);
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function' || typeof store.setItem !== 'function') {
    return cfg;
  }
  try {
    let map = {};
    const raw = store.getItem(FOOTPRINT_SYMBOL_ROWS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        map = parsed;
      }
    }
    delete map[key];
    map[key] = { ...cfg, bucketVersion: FOOTPRINT_BUCKET_SCHEMA_VERSION };
    const keys = Object.keys(map);
    if (keys.length > 100) {
      for (const oldKey of keys.slice(0, keys.length - 100)) {
        delete map[oldKey];
      }
    }
    store.setItem(FOOTPRINT_SYMBOL_ROWS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors.
  }
  return cfg;
}

/**
 * Estimate bottom summary table height in pixels from selected `summaryRows`.
 */
export function estimateFootprintTableHeight(settings, rowHeight = 16) {
  const s = normalizeFootprintSettings(settings);
  const h = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : 16;
  return s.summaryRows.length * h;
}

function ensureStyleInjected(doc, host) {
  const existing = doc.querySelector?.(`style[${STYLE_ATTR}]`)
    || doc.head?.querySelector?.(`style[${STYLE_ATTR}]`)
    || null;
  if (existing) {
    if (existing.textContent !== FOOTPRINT_SETTINGS_CSS) {
      existing.textContent = FOOTPRINT_SETTINGS_CSS;
    }
    return existing;
  }

  const styleEl = doc.createElement('style');
  styleEl.setAttribute(STYLE_ATTR, '');
  styleEl.textContent = FOOTPRINT_SETTINGS_CSS;
  const target = doc.head || host || doc.documentElement;
  if (target && typeof target.appendChild === 'function') {
    target.appendChild(styleEl);
  }
  return styleEl;
}

function makeEl(doc, tag, { className, text, attrs } = {}) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  if (attrs) {
    for (const [key, val] of Object.entries(attrs)) {
      if (val !== undefined && val !== null) {
        el.setAttribute(key, String(val));
      }
    }
  }
  return el;
}

function createSelect(doc, name, options, { title } = {}) {
  const select = makeEl(doc, 'select', {
    className: 'fp-settings-select',
    attrs: { name, title },
  });
  for (const optDef of options) {
    const opt = makeEl(doc, 'option', {
      text: optDef.label,
      attrs: { value: String(optDef.value) },
    });
    select.appendChild(opt);
  }
  return select;
}

function createNumberInput(doc, name, { min, max, step = '1', title } = {}) {
  return makeEl(doc, 'input', {
    className: 'fp-settings-number',
    attrs: {
      type: 'number',
      name,
      min: min !== undefined ? String(min) : undefined,
      max: max !== undefined ? String(max) : undefined,
      step: String(step),
      title,
    },
  });
}

function createColorInput(doc, name, { title } = {}) {
  return makeEl(doc, 'input', {
    className: 'fp-settings-color',
    attrs: { type: 'color', name, title },
  });
}

function createCheckbox(doc, name, labelText, { title } = {}) {
  const label = makeEl(doc, 'label', { className: 'fp-settings-check', attrs: { title } });
  const input = makeEl(doc, 'input', { attrs: { type: 'checkbox', name } });
  const span = makeEl(doc, 'span', { text: labelText });
  label.appendChild(input);
  label.appendChild(span);
  return { label, input };
}

function createRow(doc, labelText, controls, { title, disabledReason } = {}) {
  const row = makeEl(doc, 'div', { className: 'fp-settings-row' });
  const label = makeEl(doc, 'span', { className: 'fp-settings-label', text: labelText, attrs: { title } });
  const ctrl = makeEl(doc, 'div', { className: 'fp-settings-control' });
  for (const node of controls) {
    ctrl.appendChild(node);
  }
  row.appendChild(label);
  row.appendChild(ctrl);
  if (disabledReason) {
    row.appendChild(disabledReason);
  }
  return row;
}

function createUnitLabel(doc, text) {
  return makeEl(doc, 'span', { className: 'fp-settings-unit', text });
}

function createDisabledReason(doc, key, text) {
  const el = makeEl(doc, 'p', {
    className: 'fp-settings-disabled-reason',
    text,
    attrs: { 'data-fp-disabled-reason': key },
  });
  el.hidden = true;
  return el;
}

function createSubheading(doc, text) {
  return makeEl(doc, 'div', {
    className: 'fp-settings-subheading',
    text,
  });
}

function createSection(doc, titleText, sectionKey, { id, labelledBy } = {}) {
  const section = makeEl(doc, 'section', {
    className: 'fp-settings-section',
    attrs: {
      'data-section': sectionKey,
      role: 'tabpanel',
      id,
      'aria-labelledby': labelledBy,
    },
  });
  const title = makeEl(doc, 'h3', {
    className: 'fp-settings-section-title',
    text: titleText,
  });
  section.appendChild(title);
  return section;
}

function createNoopController(initialSettings, storage, onChange, onClose) {
  let settings = initialSettings !== undefined
    ? normalizeFootprintSettings(initialSettings)
    : loadFootprintSettings(storage);
  let openState = false;
  let destroyed = false;

  return {
    element: null,
    getSettings() {
      return cloneSettings(settings);
    },
    setSettings(next, { emit = false, replace = false, persist = true } = {}) {
      if (destroyed) return cloneSettings(settings);
      settings = replace
        ? normalizeFootprintSettings(next)
        : normalizeFootprintSettings(next, settings);
      if (persist && storage !== null) saveFootprintSettings(settings, storage);
      if (emit && typeof onChange === 'function') onChange(cloneSettings(settings));
      return cloneSettings(settings);
    },
    switchTab() {},
    open() {
      if (!destroyed) openState = true;
    },
    close() {
      if (destroyed) return;
      openState = false;
      if (typeof onClose === 'function') onClose();
    },
    isOpen() {
      return !destroyed && openState;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      openState = false;
    },
  };
}

let dialogIdSeq = 0;

/**
 * Create a TradingView-style tabbed Footprint settings dialog controller
 * aligned with the Heatmap settings header / tabs / scrollable body / footer structure.
 */
export function createFootprintSettingsController({
  container,
  initialSettings,
  storage,
  locale = 'en',
  onChange,
  onClose,
} = {}) {
  const doc = container?.ownerDocument || (typeof globalThis !== 'undefined' ? globalThis.document : null);
  const mountTarget = container || doc?.body || doc?.documentElement || null;
  if (!doc || !mountTarget || typeof doc.createElement !== 'function') {
    return createNoopController(initialSettings, storage, onChange, onClose);
  }

  ensureStyleInjected(doc, mountTarget);

  const instanceId = ++dialogIdSeq;
  const labels = locale === 'ko' ? FOOTPRINT_SETTINGS_LABELS.ko : FOOTPRINT_SETTINGS_LABELS.en;

  let settings = initialSettings !== undefined
    ? normalizeFootprintSettings(initialSettings)
    : loadFootprintSettings(storage);
  let openSnapshot = cloneSettings(settings);
  let destroyed = false;

  const root = makeEl(doc, 'div', {
    className: 'fp-settings-dialog',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': labels.title,
      'aria-hidden': 'true',
      tabindex: '-1',
      'data-footprint-settings': '',
    },
  });
  root.hidden = true;

  // Header: Title + Close (matching heatmap-settings.js)
  const header = makeEl(doc, 'div', { className: 'fp-settings-header' });
  const title = makeEl(doc, 'h2', {
    className: 'fp-settings-title',
    text: labels.title,
    attrs: { id: `fp-settings-title-${instanceId}` },
  });
  const closeBtn = makeEl(doc, 'button', {
    className: 'fp-settings-close',
    text: '×',
    attrs: {
      type: 'button',
      'aria-label': labels.close,
      title: `${labels.close} (Esc)`,
      'data-action': 'close',
    },
  });
  header.appendChild(title);
  header.appendChild(closeBtn);
  root.appendChild(header);

  // Tabs: Inputs / Style / Display (Summary Rows)
  const tabBar = makeEl(doc, 'div', {
    className: 'fp-settings-tabs',
    attrs: {
      role: 'tablist',
      'aria-label': labels.tabsLabel,
    },
  });
  const tabsMeta = [
    ['inputs', labels.sectionInputs],
    ['style', labels.sectionStyle],
    ['summary-rows', labels.tabDisplay],
  ];
  const tabOrder = tabsMeta.map(([key]) => key);
  const tabButtons = new Map();
  const tabPanels = new Map();
  let activeTabKey = 'inputs';

  for (const [key, label] of tabsMeta) {
    const btn = makeEl(doc, 'button', {
      className: 'fp-settings-tab',
      text: label,
      attrs: {
        type: 'button',
        id: `fp-tab-${key}-${instanceId}`,
        role: 'tab',
        'aria-controls': `fp-panel-${key}-${instanceId}`,
        'data-tab': key,
        'aria-selected': key === 'inputs' ? 'true' : 'false',
        tabindex: key === 'inputs' ? '0' : '-1',
      },
    });
    tabBar.appendChild(btn);
    tabButtons.set(key, btn);
  }
  root.appendChild(tabBar);

  // Scrollable Body
  const body = makeEl(doc, 'div', { className: 'fp-settings-body' });
  root.appendChild(body);

  // 1. Inputs Section (Tab 1)
  const inputsSection = createSection(doc, labels.sectionInputs, 'inputs', {
    id: `fp-panel-inputs-${instanceId}`,
    labelledBy: `fp-tab-inputs-${instanceId}`,
  });
  const rowSizeModeSelect = createSelect(doc, 'rowSizeMode', [
    { value: 'auto', label: labels.rowSizeAuto },
    { value: 'count', label: labels.rowSizeCount },
    { value: 'price', label: labels.rowSizePrice },
    { value: 'manual', label: labels.rowSizeManual },
  ], { title: labels.rowSizeHint });
  const targetRowsInput = createNumberInput(doc, 'targetRows', { min: 1, max: 200, step: 1, title: labels.targetRowsHint });
  const targetRowsRow = createRow(doc, labels.targetRows, [targetRowsInput], { title: labels.targetRowsHint });
  const priceStepUnitSelect = createSelect(doc, 'priceStepUnit', [
    { value: 'ticks', label: labels.priceStepUnitTicks },
    { value: 'price', label: labels.priceStepUnitPrice },
  ]);
  const priceStepUnitRow = createRow(doc, labels.priceStepUnit, [priceStepUnitSelect]);
  const rowPriceStepInput = createNumberInput(doc, 'rowPriceStep', { min: 0.0001, step: 'any', title: labels.rowPriceStepHint });
  const rowPriceStepRow = createRow(doc, labels.rowPriceStep, [rowPriceStepInput], { title: labels.rowPriceStepHint });
  const rowTicksInput = createNumberInput(doc, 'rowTicks', { min: 1, step: 1, title: labels.ticksPerRowHint });
  const rowTicksRow = createRow(doc, labels.ticksPerRow, [rowTicksInput], { title: labels.ticksPerRowHint });

  const aggPeriodOptions = FOOTPRINT_AGG_PERIOD_OPTIONS.map((opt) => ({
    value: opt.value,
    label: labels.aggPeriodLabels?.[opt.value] ?? (opt.value === 0 ? labels.aggPeriodChart : opt.label),
  }));
  const aggPeriodSelect = createSelect(doc, 'aggPeriodSec', aggPeriodOptions, { title: labels.aggPeriodHint });
  const minTradeSizeInput = createNumberInput(doc, 'minTradeSize', { min: 0, step: 'any', title: labels.minTradeSizeHint });
  const cvdResetSelect = createSelect(doc, 'cvdReset', [
    { value: 'none', label: labels.cvdResetNone },
    { value: 'session', label: labels.cvdResetSession },
  ], { title: labels.cvdResetHint });
  const rowSizeModeHintEl = makeEl(doc, 'p', {
    className: 'fp-settings-inline-hint',
    text: labels.rowSizeModeHints?.[resolveFootprintRowConfig(settings).rowSizeMode] ?? labels.rowSizeHint,
    attrs: { 'data-fp-row-size-hint': '1' },
  });

  inputsSection.appendChild(createRow(doc, labels.rowSize, [rowSizeModeSelect], { title: labels.rowSizeHint }));
  inputsSection.appendChild(rowSizeModeHintEl);
  inputsSection.appendChild(targetRowsRow);
  inputsSection.appendChild(priceStepUnitRow);
  inputsSection.appendChild(rowPriceStepRow);
  inputsSection.appendChild(rowTicksRow);
  inputsSection.appendChild(createSubheading(doc, labels.groupAggregation));
  inputsSection.appendChild(createRow(doc, labels.aggPeriod, [aggPeriodSelect], { title: labels.aggPeriodHint }));
  inputsSection.appendChild(createRow(doc, labels.minTradeSize, [minTradeSizeInput], { title: labels.minTradeSizeHint }));
  inputsSection.appendChild(createRow(doc, labels.cvdReset, [cvdResetSelect], { title: labels.cvdResetHint }));
  body.appendChild(inputsSection);
  tabPanels.set('inputs', inputsSection);

  // 2. Style Section (Tab 2)
  const styleSection = createSection(doc, labels.sectionStyle, 'style', {
    id: `fp-panel-style-${instanceId}`,
    labelledBy: `fp-tab-style-${instanceId}`,
  });
  styleSection.hidden = true;

  const displayModeSelect = createSelect(
    doc,
    'displayMode',
    FOOTPRINT_DISPLAY_MODES.map((value) => ({ value, label: labels.displayModes[value] })),
  );
  const cellStyleSelect = createSelect(
    doc,
    'cellStyle',
    FOOTPRINT_CELL_STYLES.map((value) => ({ value, label: labels.cellStyles[value] })),
  );
  const fontSizeSelect = createSelect(doc, 'fontSize', [
    { value: 'auto', label: labels.fontSizeAuto },
    ...FOOTPRINT_FONT_SIZE_OPTIONS.filter((v) => typeof v === 'number').map((v) => ({
      value: String(v),
      label: `${v}px`,
    })),
  ], { title: labels.fontSizeHint });

  const imbalanceRatioInput = createNumberInput(doc, 'imbalanceRatio', {
    min: 1,
    max: 20,
    step: 0.5,
    title: labels.imbalanceRatioHint,
  });
  const stackedImbalancesInput = createNumberInput(doc, 'stackedImbalances', {
    min: 0,
    max: 20,
    step: 1,
    title: labels.stackedImbalancesHint,
  });
  const imbalanceBuyColorInput = createColorInput(doc, 'imbalanceBuyColor', { title: labels.buyColor });
  const imbalanceSellColorInput = createColorInput(doc, 'imbalanceSellColor', { title: labels.sellColor });
  const buyColorPair = makeEl(doc, 'label', { className: 'fp-settings-color-pair' });
  buyColorPair.appendChild(makeEl(doc, 'span', { text: labels.buyColor }));
  buyColorPair.appendChild(imbalanceBuyColorInput);
  const sellColorPair = makeEl(doc, 'label', { className: 'fp-settings-color-pair' });
  sellColorPair.appendChild(makeEl(doc, 'span', { text: labels.sellColor }));
  sellColorPair.appendChild(imbalanceSellColorInput);

  const showPocCheck = createCheckbox(doc, 'showPoc', labels.showPoc);
  const pocStyleSelect = createSelect(doc, 'pocStyle', [
    { value: 'outline', label: labels.pocOutline },
    { value: 'marker', label: labels.pocMarker },
  ]);
  const pocColorInput = createColorInput(doc, 'pocColor');
  const pocDisabledReasonEl = createDisabledReason(doc, 'poc', labels.pocDisabledReason);

  const showValueAreaCheck = createCheckbox(doc, 'showValueArea', labels.showValueArea);
  const valueAreaPercentInput = createNumberInput(doc, 'valueAreaPercent', {
    min: 10,
    max: 99,
    step: 1,
    title: labels.valueAreaHint,
  });
  const valueAreaColorInput = createColorInput(doc, 'valueAreaColor');
  const valueAreaDisabledReasonEl = createDisabledReason(doc, 'valueArea', labels.valueAreaDisabledReason);

  const showDeltaLabelsCheck = createCheckbox(doc, 'showDeltaLabels', labels.showDeltaLabels);
  const showEstimateCheck = createCheckbox(doc, 'showEstimate', labels.showEstimate, { title: labels.estimateHint });
  const estimateMethodSelect = createSelect(
    doc,
    'estimateMethod',
    FOOTPRINT_ESTIMATE_METHODS.map((value) => ({ value, label: labels.estimateMethods[value] ?? value })),
    { title: labels.estimateHint },
  );
  estimateMethodSelect.className = 'fp-settings-select fp-settings-estimate-method';
  const estimateDisabledReasonEl = createDisabledReason(doc, 'estimate', labels.estimateDisabledReason);

  styleSection.appendChild(createRow(doc, labels.displayMode, [displayModeSelect]));
  styleSection.appendChild(createRow(doc, labels.cellStyle, [cellStyleSelect]));
  styleSection.appendChild(createRow(doc, labels.fontSize, [fontSizeSelect], { title: labels.fontSizeHint }));

  styleSection.appendChild(createSubheading(doc, labels.groupImbalance));
  styleSection.appendChild(createRow(doc, labels.imbalanceRatio, [imbalanceRatioInput, createUnitLabel(doc, labels.unitTimes)], { title: labels.imbalanceRatioHint }));
  styleSection.appendChild(createRow(doc, labels.stackedImbalances, [stackedImbalancesInput, createUnitLabel(doc, labels.unitRows)], { title: labels.stackedImbalancesHint }));
  styleSection.appendChild(createRow(doc, labels.imbalanceColors, [buyColorPair, sellColorPair]));

  styleSection.appendChild(createSubheading(doc, labels.groupLevels));
  styleSection.appendChild(createRow(doc, labels.poc, [showPocCheck.label, pocStyleSelect, pocColorInput], { disabledReason: pocDisabledReasonEl }));
  styleSection.appendChild(createRow(doc, labels.valueArea, [showValueAreaCheck.label, valueAreaPercentInput, createUnitLabel(doc, labels.unitPercent), valueAreaColorInput], { title: labels.valueAreaHint, disabledReason: valueAreaDisabledReasonEl }));

  styleSection.appendChild(createSubheading(doc, labels.groupDeltaEstimate));
  styleSection.appendChild(createRow(doc, labels.deltaLabels, [showDeltaLabelsCheck.label]));
  styleSection.appendChild(createRow(doc, labels.estimate, [showEstimateCheck.label, estimateMethodSelect], { title: labels.estimateHint, disabledReason: estimateDisabledReasonEl }));

  // Collapsible help disclosure for long estimate explanation
  const helpWrap = makeEl(doc, 'div', { className: 'fp-settings-help' });
  const estimateHelpToggle = makeEl(doc, 'button', {
    className: 'fp-settings-help-toggle',
    text: `${labels.estimateHelpToggle} ▾`,
    attrs: {
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': `fp-estimate-hint-${instanceId}`,
      'data-fp-estimate-help-toggle': '1',
    },
  });
  const estimateHintEl = makeEl(doc, 'p', {
    className: 'fp-settings-hint',
    text: labels.estimateHint,
    attrs: {
      id: `fp-estimate-hint-${instanceId}`,
      'data-fp-estimate-hint': '1',
    },
  });
  estimateHintEl.hidden = true;
  helpWrap.appendChild(estimateHelpToggle);
  helpWrap.appendChild(estimateHintEl);
  styleSection.appendChild(helpWrap);

  body.appendChild(styleSection);
  tabPanels.set('style', styleSection);

  // 3. Summary Rows Section (Tab 3: Display / 하단 요약 행)
  const summarySection = createSection(doc, labels.sectionSummaryRows, 'summary-rows', {
    id: `fp-panel-summary-rows-${instanceId}`,
    labelledBy: `fp-tab-summary-rows-${instanceId}`,
  });
  summarySection.hidden = true;

  const summaryBar = makeEl(doc, 'div', { className: 'fp-settings-summary-bar' });
  const summaryCountEl = makeEl(doc, 'span', {
    className: 'fp-settings-summary-count',
    attrs: { 'data-fp-summary-count': '' },
  });
  const summaryActions = makeEl(doc, 'div', { className: 'fp-settings-summary-actions' });
  const selectAllRowsBtn = makeEl(doc, 'button', {
    className: 'fp-settings-mini-btn',
    text: labels.summarySelectAll,
    attrs: { type: 'button', 'data-summary-action': 'all' },
  });
  const clearAllRowsBtn = makeEl(doc, 'button', {
    className: 'fp-settings-mini-btn',
    text: labels.summaryClearAll,
    attrs: { type: 'button', 'data-summary-action': 'none' },
  });
  summaryActions.appendChild(selectAllRowsBtn);
  summaryActions.appendChild(clearAllRowsBtn);
  summaryBar.appendChild(summaryCountEl);
  summaryBar.appendChild(summaryActions);
  summarySection.appendChild(summaryBar);

  const summaryEmptyEl = makeEl(doc, 'p', {
    className: 'fp-settings-empty-note',
    text: labels.summaryEmptyNotice,
    attrs: { 'data-fp-summary-empty': '1' },
  });
  summaryEmptyEl.hidden = true;
  summarySection.appendChild(summaryEmptyEl);

  const summaryGrid = makeEl(doc, 'div', { className: 'fp-settings-summary-grid' });
  const summaryCheckboxes = new Map();
  for (const rowDef of FOOTPRINT_SUMMARY_ROW_OPTIONS) {
    const check = createCheckbox(
      doc,
      `summaryRow:${rowDef.value}`,
      labels.summaryRows[rowDef.value] ?? rowDef.label,
    );
    check.input.setAttribute('data-summary-row', rowDef.value);
    summaryGrid.appendChild(check.label);
    summaryCheckboxes.set(rowDef.value, check.input);
  }
  summarySection.appendChild(summaryGrid);
  body.appendChild(summarySection);
  tabPanels.set('summary-rows', summarySection);

  // Validation / Feedback Banner (between scrollable body and footer)
  const statusNoticeEl = makeEl(doc, 'div', {
    className: 'fp-settings-validation',
    attrs: {
      role: 'status',
      'aria-live': 'polite',
      'data-fp-validation': '1',
    },
  });
  statusNoticeEl.hidden = true;
  root.appendChild(statusNoticeEl);

  // Footer: Left Defaults (Reset), Right Cancel + Confirm (matching heatmap-settings.js)
  const footer = makeEl(doc, 'div', { className: 'fp-settings-footer' });
  const resetBtn = makeEl(doc, 'button', {
    className: 'fp-settings-btn fp-settings-reset',
    text: labels.defaults,
    attrs: {
      type: 'button',
      'data-action': 'reset',
      title: labels.reset,
    },
  });
  const footerRight = makeEl(doc, 'div', { className: 'fp-settings-footer-right' });
  const cancelBtn = makeEl(doc, 'button', {
    className: 'fp-settings-btn',
    text: labels.cancel,
    attrs: { type: 'button', 'data-action': 'cancel' },
  });
  const confirmBtn = makeEl(doc, 'button', {
    className: 'fp-settings-btn fp-settings-btn-primary',
    text: labels.confirm,
    attrs: { type: 'button', 'data-action': 'confirm' },
  });
  footerRight.appendChild(cancelBtn);
  footerRight.appendChild(confirmBtn);
  footer.appendChild(resetBtn);
  footer.appendChild(footerRight);
  root.appendChild(footer);

  mountTarget.appendChild(root);

  function showStatusNotice(message, tone = 'warn') {
    if (!message) {
      statusNoticeEl.hidden = true;
      statusNoticeEl.textContent = '';
      statusNoticeEl.className = 'fp-settings-validation';
      return;
    }
    statusNoticeEl.textContent = String(message);
    statusNoticeEl.className = tone === 'error'
      ? 'fp-settings-validation is-error'
      : (tone === 'info' ? 'fp-settings-validation is-info' : 'fp-settings-validation');
    statusNoticeEl.hidden = false;
  }

  function clearStatusNotice() {
    showStatusNotice('');
  }

  function formatTemplate(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function switchTab(tabKey, { focusTab = false } = {}) {
    if (!tabPanels.has(tabKey)) return;
    activeTabKey = tabKey;
    clearStatusNotice();
    for (const [key, btn] of tabButtons.entries()) {
      const isSelected = key === tabKey;
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.setAttribute('tabindex', isSelected ? '0' : '-1');
      if (focusTab && isSelected && typeof btn.focus === 'function') {
        btn.focus();
      }
    }
    for (const [key, panel] of tabPanels.entries()) {
      panel.hidden = key !== tabKey;
    }
  }

  function syncDom() {
    const rowCfg = resolveFootprintRowConfig(settings);
    rowSizeModeSelect.value = rowCfg.rowSizeMode;
    rowSizeModeHintEl.textContent = labels.rowSizeModeHints?.[rowCfg.rowSizeMode] ?? labels.rowSizeHint;
    targetRowsInput.value = String(rowCfg.targetRows);
    priceStepUnitSelect.value = rowCfg.priceStepUnit;
    rowPriceStepInput.value = String(rowCfg.rowPriceStep);
    rowTicksInput.value = String(rowCfg.rowTicks);

    const isCount = rowCfg.rowSizeMode === 'count';
    const isPrice = rowCfg.rowSizeMode === 'price';
    const isManual = rowCfg.rowSizeMode === 'manual';
    const showTicks = isManual || (isPrice && rowCfg.priceStepUnit === 'ticks');
    const showPriceStep = isPrice && rowCfg.priceStepUnit === 'price';

    targetRowsInput.disabled = !isCount;
    targetRowsRow.hidden = !isCount;
    priceStepUnitSelect.disabled = !isPrice;
    priceStepUnitRow.hidden = !isPrice;
    rowPriceStepInput.disabled = !showPriceStep;
    rowPriceStepRow.hidden = !showPriceStep;
    rowTicksInput.disabled = !showTicks;
    rowTicksRow.hidden = !showTicks;

    aggPeriodSelect.value = String(settings.aggPeriodSec);
    minTradeSizeInput.value = String(settings.minTradeSize);
    cvdResetSelect.value = settings.cvdReset;

    displayModeSelect.value = settings.displayMode;
    cellStyleSelect.value = settings.cellStyle;
    fontSizeSelect.value = String(settings.fontSize ?? 'auto');
    imbalanceRatioInput.value = String(settings.imbalanceRatio);
    stackedImbalancesInput.value = String(settings.stackedImbalances);
    imbalanceBuyColorInput.value = settings.imbalanceBuyColor;
    imbalanceSellColorInput.value = settings.imbalanceSellColor;

    const pocEnabled = Boolean(settings.showPoc);
    showPocCheck.input.checked = pocEnabled;
    pocStyleSelect.value = settings.pocStyle;
    pocColorInput.value = settings.pocColor;
    pocStyleSelect.disabled = !pocEnabled;
    pocColorInput.disabled = !pocEnabled;
    pocDisabledReasonEl.hidden = pocEnabled;
    if (pocEnabled) {
      pocStyleSelect.removeAttribute?.('title');
      pocColorInput.removeAttribute?.('title');
    } else {
      pocStyleSelect.setAttribute?.('title', labels.pocDisabledReason);
      pocColorInput.setAttribute?.('title', labels.pocDisabledReason);
    }

    const vaEnabled = Boolean(settings.showValueArea);
    showValueAreaCheck.input.checked = vaEnabled;
    valueAreaPercentInput.value = String(Math.round(settings.valueAreaPercent * 100));
    valueAreaColorInput.value = settings.valueAreaColor;
    valueAreaPercentInput.disabled = !vaEnabled;
    valueAreaColorInput.disabled = !vaEnabled;
    valueAreaDisabledReasonEl.hidden = vaEnabled;
    valueAreaPercentInput.setAttribute?.('title', vaEnabled ? labels.valueAreaHint : labels.valueAreaDisabledReason);
    if (vaEnabled) {
      valueAreaColorInput.removeAttribute?.('title');
    } else {
      valueAreaColorInput.setAttribute?.('title', labels.valueAreaDisabledReason);
    }

    showDeltaLabelsCheck.input.checked = settings.showDeltaLabels;
    const estimateEnabled = settings.showEstimate !== false;
    showEstimateCheck.input.checked = estimateEnabled;
    estimateMethodSelect.value = settings.estimateMethod ?? DEFAULT_FOOTPRINT_ESTIMATE_METHOD;
    estimateMethodSelect.disabled = !estimateEnabled;
    estimateDisabledReasonEl.hidden = estimateEnabled;
    estimateMethodSelect.setAttribute?.(
      'title',
      estimateEnabled ? labels.estimateHint : labels.estimateDisabledReason,
    );

    const selected = new Set(settings.summaryRows);
    for (const [key, input] of summaryCheckboxes.entries()) {
      input.checked = selected.has(key);
    }
    summaryCountEl.textContent = `${selected.size} / ${FOOTPRINT_SUMMARY_ROW_OPTIONS.length}`;
    summaryEmptyEl.hidden = selected.size > 0;
  }

  function applyPatch(patch, { emit = true, replace = false, persist = true, notice = null } = {}) {
    settings = replace
      ? normalizeFootprintSettings(patch)
      : normalizeFootprintSettings(patch, settings);
    syncDom();
    let persistedOk = true;
    if (persist && storage !== null) {
      persistedOk = saveFootprintSettingsInternal(settings, storage).persisted;
    }
    if (!persistedOk) {
      showStatusNotice(labels.storageErrorNotice, 'error');
    } else if (notice !== null) {
      showStatusNotice(notice.message, notice.tone);
    } else {
      clearStatusNotice();
    }
    if (emit && typeof onChange === 'function') {
      onChange(cloneSettings(settings));
    }
  }

  const listeners = [];
  function bind(target, type, handler, options) {
    if (!target || typeof target.addEventListener !== 'function') return;
    if (options !== undefined) {
      target.addEventListener(type, handler, options);
      listeners.push(() => target.removeEventListener?.(type, handler, options));
    } else {
      target.addEventListener(type, handler);
      listeners.push(() => target.removeEventListener?.(type, handler));
    }
  }

  function handleTabKeyDown(event) {
    if (destroyed) return;
    const idx = tabOrder.indexOf(activeTabKey);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event?.key === 'ArrowRight') {
      nextIdx = (idx + 1) % tabOrder.length;
    } else if (event?.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
    } else if (event?.key === 'Home') {
      nextIdx = 0;
    } else if (event?.key === 'End') {
      nextIdx = tabOrder.length - 1;
    }
    if (nextIdx >= 0) {
      event.preventDefault?.();
      event.stopPropagation?.();
      switchTab(tabOrder[nextIdx], { focusTab: true });
    }
  }

  function commitNumericInput(input, { fieldLabel, min, max = null, patchBuilder, readEffective }) {
    const rawStr = String(input.value ?? '').trim();
    const rawNum = rawStr === '' ? Number.NaN : Number(rawStr);
    const patch = patchBuilder(rawNum);
    applyPatch(patch);
    const effective = readEffective();
    if (!Number.isFinite(rawNum)) {
      showStatusNotice(formatTemplate(labels.validationInvalidNumber, {
        field: fieldLabel,
        value: effective,
      }), 'error');
      return;
    }
    if (max !== null && (rawNum < min || rawNum > max) && effective !== rawNum) {
      showStatusNotice(formatTemplate(labels.validationClampedRange, {
        field: fieldLabel,
        min,
        max,
        value: effective,
      }));
    } else if (max === null && rawNum < min && effective !== rawNum) {
      showStatusNotice(formatTemplate(labels.validationClampedMin, {
        field: fieldLabel,
        min,
        value: effective,
      }));
    }
  }

  function bindNumericCommit(input, opts) {
    bind(input, 'change', () => {
      if (destroyed) return;
      commitNumericInput(input, opts);
    });
    bind(input, 'keydown', (event) => {
      if (destroyed) return;
      if (event?.key === 'Enter') {
        event.preventDefault?.();
        commitNumericInput(input, opts);
      }
    });
  }

  for (const [key, btn] of tabButtons.entries()) {
    bind(btn, 'click', () => {
      if (destroyed) return;
      switchTab(key);
    });
    bind(btn, 'keydown', handleTabKeyDown);
  }
  bind(tabBar, 'keydown', handleTabKeyDown);

  bind(estimateHelpToggle, 'click', () => {
    if (destroyed) return;
    const nextExpanded = estimateHintEl.hidden;
    estimateHintEl.hidden = !nextExpanded;
    estimateHelpToggle.setAttribute('aria-expanded', nextExpanded ? 'true' : 'false');
    estimateHelpToggle.textContent = `${labels.estimateHelpToggle} ${nextExpanded ? '▴' : '▾'}`;
  });

  bind(selectAllRowsBtn, 'click', () => {
    if (destroyed) return;
    applyPatch({ summaryRows: FOOTPRINT_SUMMARY_ROW_OPTIONS.map((opt) => opt.value) });
  });

  bind(clearAllRowsBtn, 'click', () => {
    if (destroyed) return;
    applyPatch({ summaryRows: [] });
  });

  bind(rowSizeModeSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ rowSizeMode: rowSizeModeSelect.value });
  });

  bindNumericCommit(targetRowsInput, {
    fieldLabel: labels.targetRows,
    min: 1,
    max: 200,
    patchBuilder: (val) => ({ rowSizeMode: 'count', targetRows: val }),
    readEffective: () => resolveFootprintRowConfig(settings).targetRows,
  });

  bind(priceStepUnitSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ rowSizeMode: 'price', priceStepUnit: priceStepUnitSelect.value });
  });

  bindNumericCommit(rowPriceStepInput, {
    fieldLabel: labels.rowPriceStep,
    min: 0.0001,
    max: 1e9,
    patchBuilder: (val) => ({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: val }),
    readEffective: () => resolveFootprintRowConfig(settings).rowPriceStep,
  });

  bindNumericCommit(rowTicksInput, {
    fieldLabel: labels.ticksPerRow,
    min: 1,
    max: null,
    patchBuilder: (val) => ({ rowTicks: val }),
    readEffective: () => resolveFootprintRowConfig(settings).rowTicks,
  });

  bind(aggPeriodSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ aggPeriodSec: Number(aggPeriodSelect.value) });
  });

  bindNumericCommit(minTradeSizeInput, {
    fieldLabel: labels.minTradeSize,
    min: 0,
    max: null,
    patchBuilder: (val) => ({ minTradeSize: val }),
    readEffective: () => settings.minTradeSize,
  });

  bind(cvdResetSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ cvdReset: cvdResetSelect.value });
  });

  bind(displayModeSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ displayMode: displayModeSelect.value });
  });

  bind(cellStyleSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ cellStyle: cellStyleSelect.value });
  });

  bind(fontSizeSelect, 'change', () => {
    if (destroyed) return;
    const val = fontSizeSelect.value;
    applyPatch({ fontSize: val === 'auto' ? 'auto' : Number(val) });
  });

  bindNumericCommit(imbalanceRatioInput, {
    fieldLabel: labels.imbalanceRatio,
    min: 1,
    max: 20,
    patchBuilder: (val) => ({ imbalanceRatio: val }),
    readEffective: () => settings.imbalanceRatio,
  });

  bindNumericCommit(stackedImbalancesInput, {
    fieldLabel: labels.stackedImbalances,
    min: 0,
    max: 20,
    patchBuilder: (val) => ({ stackedImbalances: val }),
    readEffective: () => settings.stackedImbalances,
  });

  bind(imbalanceBuyColorInput, 'change', () => {
    if (destroyed) return;
    applyPatch({ imbalanceBuyColor: imbalanceBuyColorInput.value });
  });

  bind(imbalanceSellColorInput, 'change', () => {
    if (destroyed) return;
    applyPatch({ imbalanceSellColor: imbalanceSellColorInput.value });
  });

  bind(showPocCheck.input, 'change', () => {
    if (destroyed) return;
    applyPatch({ showPoc: Boolean(showPocCheck.input.checked) });
  });

  bind(pocStyleSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ pocStyle: pocStyleSelect.value });
  });

  bind(pocColorInput, 'change', () => {
    if (destroyed) return;
    applyPatch({ pocColor: pocColorInput.value });
  });

  bind(showValueAreaCheck.input, 'change', () => {
    if (destroyed) return;
    applyPatch({ showValueArea: Boolean(showValueAreaCheck.input.checked) });
  });

  bindNumericCommit(valueAreaPercentInput, {
    fieldLabel: labels.valueArea,
    min: 10,
    max: 99,
    patchBuilder: (val) => ({ valueAreaPercent: val }),
    readEffective: () => Math.round(settings.valueAreaPercent * 100),
  });

  bind(valueAreaColorInput, 'change', () => {
    if (destroyed) return;
    applyPatch({ valueAreaColor: valueAreaColorInput.value });
  });

  bind(showDeltaLabelsCheck.input, 'change', () => {
    if (destroyed) return;
    applyPatch({ showDeltaLabels: Boolean(showDeltaLabelsCheck.input.checked) });
  });

  bind(showEstimateCheck.input, 'change', () => {
    if (destroyed) return;
    applyPatch({ showEstimate: Boolean(showEstimateCheck.input.checked) });
  });

  bind(estimateMethodSelect, 'change', () => {
    if (destroyed) return;
    applyPatch({ estimateMethod: estimateMethodSelect.value });
  });

  for (const [, input] of summaryCheckboxes.entries()) {
    bind(input, 'change', () => {
      if (destroyed) return;
      const nextRows = [];
      for (const rowDef of FOOTPRINT_SUMMARY_ROW_OPTIONS) {
        if (summaryCheckboxes.get(rowDef.value)?.checked) {
          nextRows.push(rowDef.value);
        }
      }
      applyPatch({ summaryRows: nextRows });
    });
  }

  let previousActiveElement = null;

  function getFocusableElements() {
    if (typeof root.querySelectorAll !== 'function') return [];
    const selector = 'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(root.querySelectorAll(selector)).filter((el) => {
      if (!el || el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
      if (el.getAttribute?.('tabindex') === '-1') return false;
      let cur = el;
      while (cur && cur !== root) {
        if (cur.hidden) return false;
        cur = cur.parentNode;
      }
      return true;
    });
  }

  function restoreFocus() {
    let target = previousActiveElement;
    previousActiveElement = null;
    if (target && typeof target.closest === 'function' && (target.hidden || target.closest('[hidden]'))) {
      const moreBtn = typeof doc.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
      if (moreBtn && !moreBtn.hidden) target = moreBtn;
    }
    if (target && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // Ignore focus errors on detached elements.
      }
    }
  }

  function close() {
    if (destroyed) return;
    const wasOpen = !root.hidden;
    root.hidden = true;
    root.setAttribute('aria-hidden', 'true');
    if (wasOpen) restoreFocus();
    if (typeof onClose === 'function') {
      onClose();
    }
  }

  bind(closeBtn, 'click', () => {
    close();
  });

  bind(confirmBtn, 'click', () => {
    close();
  });

  bind(cancelBtn, 'click', () => {
    if (destroyed) return;
    applyPatch(openSnapshot, { replace: true, emit: true, persist: true });
    close();
  });

  bind(resetBtn, 'click', () => {
    if (destroyed) return;
    applyPatch(
      {
        ...DEFAULT_FOOTPRINT_SETTINGS,
        fontSize: 'auto',
        showEstimate: true,
        estimateMethod: DEFAULT_FOOTPRINT_ESTIMATE_METHOD,
      },
      {
        replace: true,
        notice: { message: labels.resetAppliedNotice, tone: 'info' },
      },
    );
  });

  const handleKeyDown = (event) => {
    if (destroyed || root.hidden) return;
    const isEsc = event?.key === 'Escape' || event?.key === 'Esc' || event?.code === 'Escape' || event?.keyCode === 27;
    if (isEsc) {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
      return;
    }
    if (event?.key === 'Tab') {
      const focusables = getFocusableElements();
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = doc.activeElement;
      if (event.shiftKey) {
        if (!active || active === first || active === root || !focusables.includes(active)) {
          event.preventDefault?.();
          last.focus?.();
        }
      } else if (!active || active === last || !focusables.includes(active)) {
        event.preventDefault?.();
        first.focus?.();
      }
    }
  };
  bind(root, 'keydown', handleKeyDown);
  if (typeof doc.addEventListener === 'function') {
    bind(doc, 'keydown', handleKeyDown, true);
  }
  const win = doc.defaultView || (typeof globalThis !== 'undefined' ? globalThis.window : null);
  if (win && win !== doc && typeof win.addEventListener === 'function') {
    bind(win, 'keydown', handleKeyDown, true);
  }

  syncDom();

  return {
    element: root,
    getSettings() {
      return cloneSettings(settings);
    },
    setSettings(next, { emit = false, replace = false, persist = true } = {}) {
      if (destroyed) return cloneSettings(settings);
      applyPatch(next, { emit, replace, persist });
      openSnapshot = cloneSettings(settings);
      return cloneSettings(settings);
    },
    switchTab,
    open() {
      if (destroyed) return;
      openSnapshot = cloneSettings(settings);
      previousActiveElement = doc.activeElement || null;
      clearStatusNotice();
      syncDom();
      root.hidden = false;
      root.setAttribute('aria-hidden', 'false');
      if (typeof body.scrollTop === 'number') body.scrollTop = 0;
      const focusables = getFocusableElements();
      if (focusables.length > 0 && typeof focusables[0].focus === 'function') {
        focusables[0].focus();
      } else if (typeof root.focus === 'function') {
        root.focus();
      }
    },
    close,
    isOpen() {
      return !destroyed && !root.hidden;
    },
    destroy() {
      destroyed = true;
      for (const unbind of listeners) unbind();
      listeners.length = 0;
      if (typeof root.remove === 'function') {
        root.remove();
      } else {
        root.parentNode?.removeChild?.(root);
      }
    },
  };
}
