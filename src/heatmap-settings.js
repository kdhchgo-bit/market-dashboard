export const HEATMAP_SETTINGS_KEY = 'marketdesk.heatmap.settings.v1';
export const DEFAULT_BUBBLE_OPACITY = 0.36;

export const DEFAULT_HEATMAP_SETTINGS = Object.freeze({
  // 입력 (Data)
  priceGroupMode: 'auto',
  priceGroup: 1,
  rangePct: 10,
  snapshotMs: 250,
  displayPeriodMin: 0,
  bubbleAggMs: 1000,

  // 스타일 (Style)
  palette: 'bookmap',
  gain: 1.0,
  gamma: 0.85,
  lowCutoffPct: 0,
  highCutoffPct: 100,
  logScale: true,
  bubbleScale: 1.0,
  bubbleMinVol: 0,

  // 표시 (Visibility)
  showHeatmap: true,
  showBubbles: true,
  showLadder: true,
  showSvp: true,
  showSubpanel: true,
  showVolume: true,
  showCvd: true,
});

export const HEATMAP_SETTING_PRESETS = Object.freeze({
  scalping: Object.freeze({
    label: '스캘핑',
    description: '고감도·짧은 집계로 단기 체결 흐름 강조',
    values: Object.freeze({
      gain: 1.6,
      gamma: 0.7,
      lowCutoffPct: 5,
      highCutoffPct: 95,
      logScale: true,
      bubbleAggMs: 250,
      bubbleScale: 1.2,
      showHeatmap: true,
      showBubbles: true,
      showLadder: true,
      showSvp: true,
      showSubpanel: true,
      showVolume: true,
      showCvd: true,
    }),
  }),
  walls: Object.freeze({
    label: '유동성 벽',
    description: '하한 컷오프를 높여 큰 호가 벽만 선명하게 표시',
    values: Object.freeze({
      gain: 1.15,
      gamma: 0.9,
      lowCutoffPct: 22,
      highCutoffPct: 100,
      logScale: true,
      bubbleAggMs: 1000,
      bubbleScale: 0.9,
      showHeatmap: true,
      showBubbles: true,
      showLadder: true,
      showSvp: true,
      showSubpanel: true,
      showVolume: true,
      showCvd: true,
    }),
  }),
  clean: Object.freeze({
    label: '미니멀',
    description: '거품을 숨기고 히트맵·래더·SVP·CVD 중심으로 표시',
    values: Object.freeze({
      gain: 1.0,
      gamma: 0.85,
      lowCutoffPct: 10,
      highCutoffPct: 100,
      logScale: true,
      showHeatmap: true,
      showBubbles: false,
      showLadder: true,
      showSvp: true,
      showSubpanel: true,
      showVolume: false,
      showCvd: true,
    }),
  }),
});

const SNAPSHOT_MS_OPTIONS = [250, 500, 1000];
const DISPLAY_PERIOD_OPTIONS = [0, 15, 30, 60, 240];
const BUBBLE_AGG_MS_OPTIONS = [100, 250, 500, 1000, 5000];
const PALETTE_OPTIONS = ['bookmap', 'bookmap_pro', 'mono', 'gray'];

const PALETTE_GRADIENTS = Object.freeze({
  bookmap: 'linear-gradient(90deg, #070d26 0%, #1240a8 18%, #00c4d4 38%, #f5e033 58%, #ff7a18 76%, #e6192e 90%, #ffffff 100%)',
  bookmap_pro: 'linear-gradient(90deg, #0b161c 0%, #0d2434 18%, #0e567e 36%, #129ec2 54%, #ecce30 70%, #ff8016 83%, #e81c28 93%, #fff8dc 100%)',
  mono: 'linear-gradient(90deg, #070d26 0%, #0e3a80 25%, #188ad6 55%, #60cdff 80%, #f0fcff 100%)',
  gray: 'linear-gradient(90deg, #0c0f16 0%, #343a46 25%, #737d8c 55%, #bec6d2 80%, #ffffff 100%)',
});

const VISIBILITY_MAIN_FIELDS = [
  ['showHeatmap', '히트맵', '배경 유동성 호가 히트맵을 표시합니다'],
  ['showCurrentBook', '수집 전 구간에 현재 호가 연장', '수집 전 구간(저장분 사이의 미수집 구간 포함)에 지금 대기 중인 호가를 옅게 연장합니다. 과거 이력이 아닙니다'],
  ['showBubbles', '체결 거품', '시장가 체결 거품을 차트에 표시합니다'],
  ['showLadder', '호가 래더 (COB)', '우측 현재 호가 잔량 래더를 표시합니다'],
  ['showSvp', '세션 볼륨 프로파일 (SVP)', '우측 래더 영역에 세션 거래량 프로파일을 표시합니다 (호가 래더 켜짐 필요)'],
];

const VISIBILITY_SUBPANEL_FIELDS = [
  ['showSubpanel', '하단 서브패널', '차트 하단 거래량·CVD 패널 영역을 표시합니다'],
  ['showVolume', '거래량', '하단 서브패널에 매수·매도 거래량 막대를 표시합니다'],
  ['showCvd', 'CVD (누적 거래량 델타)', '하단 서브패널에 CVD 선과 게이지를 표시합니다'],
];

const HEATMAP_SETTINGS_CSS = `
.hm-settings-backdrop {
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  align-items: flex-start;
  justify-content: flex-end;
  padding: 48px var(--hm-dialog-right, 16px) 16px 16px;
  background: rgba(8, 11, 16, 0.12);
  backdrop-filter: none;
}
.hm-settings-dialog {
  box-sizing: border-box;
  width: min(440px, 100%);
  max-width: 100%;
  height: min(660px, calc(100vh - 64px));
  max-height: calc(100vh - 64px);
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
.hm-settings-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-2, 8px);
  padding: 12px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--panel, #1e222d);
}
.hm-settings-title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-strong, var(--text, #d1d4dc));
}
.hm-settings-close {
  flex-shrink: 0;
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
.hm-settings-close:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  border-color: var(--border-hover, var(--border, #2a2e39));
}
.hm-settings-close:focus-visible,
.hm-settings-tab:focus-visible,
.hm-settings-btn:focus-visible,
.hm-settings-preset-btn:focus-visible,
.hm-settings-control select:focus-visible,
.hm-settings-control input:focus-visible,
.hm-settings-check input:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}
.hm-settings-tabs {
  flex-shrink: 0;
  display: flex;
  align-items: stretch;
  gap: 4px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--canvas, #131722);
}
.hm-settings-tab {
  position: relative;
  height: 36px;
  padding: 0 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.hm-settings-tab:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
}
.hm-settings-tab[aria-selected="true"] {
  color: var(--accent-text, var(--accent, #5b9cf6));
  font-weight: 600;
}
.hm-settings-tab[aria-selected="true"]::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--accent, #2962ff);
}
.hm-settings-presets {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--canvas, #131722);
}
.hm-settings-presets-label {
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  color: var(--muted, #787b86);
  margin-right: 2px;
}
.hm-settings-preset-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 999px;
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.hm-settings-preset-btn:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.hm-settings-preset-btn[aria-pressed="true"],
.hm-settings-preset-btn.is-active {
  border-color: var(--accent, #2962ff);
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, var(--accent, #5b9cf6));
  font-weight: 600;
}
.hm-settings-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
}
.hm-settings-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.hm-settings-panel[hidden] {
  display: none;
}
.hm-settings-section {
  margin: 4px 0 0;
  padding-top: 8px;
  border-top: 1px solid var(--line, var(--border, #2a2e39));
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  color: var(--muted, #787b86);
  letter-spacing: 0.02em;
}
.hm-settings-section:first-child {
  margin-top: 0;
  padding-top: 0;
  border-top: 0;
}
.hm-settings-row {
  display: grid;
  grid-template-columns: minmax(124px, 1fr) minmax(190px, 1.45fr);
  align-items: center;
  gap: 12px;
  min-height: 30px;
}
.hm-settings-row.is-muted .hm-settings-label,
.hm-settings-row.is-muted .hm-settings-control,
.hm-settings-check.is-muted .hm-settings-check-label,
.hm-settings-check.is-muted input {
  opacity: 0.55;
}
.hm-settings-row.is-muted,
.hm-settings-check.is-muted {
  cursor: not-allowed;
}
.hm-settings-label-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.hm-settings-label {
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
}
.hm-settings-hint {
  color: var(--muted, #787b86);
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.3;
}
.hm-settings-disabled-reason {
  display: block;
  color: var(--ui-warn-text, var(--warn, #ff9800));
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.3;
}
.hm-settings-disabled-reason[hidden] {
  display: none;
}
.hm-settings-error {
  display: block;
  color: var(--ui-bad-text, var(--bad, #f23645));
  font-size: var(--ui-text-xs, 11px);
  line-height: 1.3;
}
.hm-settings-error[hidden] {
  display: none;
}
.hm-settings-control input[aria-invalid="true"] {
  border-color: var(--bad, #f23645);
}
.hm-settings-control {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.hm-settings-control select,
.hm-settings-control input[type="number"] {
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
.hm-settings-control select:hover:not(:disabled),
.hm-settings-control input[type="number"]:hover:not(:disabled) {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.hm-settings-control select:disabled,
.hm-settings-control input[type="number"]:disabled,
.hm-settings-control input[type="range"]:disabled,
.hm-settings-check input[type="checkbox"]:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.hm-settings-control input[type="range"] {
  flex: 1;
  min-width: 0;
  height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--accent, #2962ff);
  cursor: pointer;
}
.hm-settings-value {
  min-width: 46px;
  text-align: right;
  font-size: var(--ui-text-sm, 12px);
  font-variant-numeric: tabular-nums;
  color: var(--text, #d1d4dc);
}
.hm-settings-palette-preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid var(--line, var(--border, #2a2e39));
  border-radius: var(--ui-radius-md, 6px);
  background: var(--canvas, #131722);
}
.hm-settings-palette-bar {
  position: relative;
  height: 12px;
  border-radius: var(--ui-radius-sm, 4px);
  overflow: hidden;
  border: 1px solid var(--border, #2a2e39);
}
.hm-settings-palette-mask-low,
.hm-settings-palette-mask-high {
  position: absolute;
  top: 0;
  bottom: 0;
  pointer-events: none;
}
.hm-settings-palette-mask-low {
  left: 0;
  background: rgba(7, 13, 24, 0.78);
  border-right: 1px solid var(--accent, #2962ff);
}
.hm-settings-palette-mask-high {
  right: 0;
  background: rgba(255, 255, 255, 0.25);
  border-left: 1px solid var(--accent, #2962ff);
}
.hm-settings-palette-scale {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--muted, #787b86);
  font-variant-numeric: tabular-nums;
}
.hm-settings-check-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hm-settings-check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  padding: 4px 8px;
  border-radius: var(--ui-radius-md, 6px);
  cursor: pointer;
  user-select: none;
}
.hm-settings-check:hover {
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
}
.hm-settings-check.is-muted:hover {
  background: transparent;
}
.hm-settings-check-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.hm-settings-check-label {
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
}
.hm-settings-check input[type="checkbox"] {
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--accent, #2962ff);
  cursor: pointer;
}
.hm-settings-footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--line, var(--border, #2a2e39));
  background: var(--canvas, #131722);
}
.hm-settings-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.hm-settings-btn {
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-size: var(--ui-text-sm, 12px);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.hm-settings-btn:hover:not(:disabled) {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
  color: var(--text-strong, var(--text, #d1d4dc));
}
.hm-settings-btn-primary {
  border-color: var(--accent, #2962ff);
  background: var(--accent, #2962ff);
  color: #ffffff;
  font-weight: 600;
}
.hm-settings-btn-primary:hover {
  border-color: var(--accent-hover, var(--accent, #1e53e5));
  background: var(--accent-hover, var(--accent, #1e53e5));
  color: #ffffff;
}
@media (max-width: 480px) {
  .hm-settings-backdrop {
    padding: 12px 8px;
    justify-content: center;
  }
  .hm-settings-dialog {
    width: calc(100vw - 16px);
    height: min(600px, calc(100vh - 24px));
    max-height: calc(100vh - 24px);
  }
  .hm-settings-tabs {
    overflow-x: auto;
    padding: 0 10px;
  }
  .hm-settings-body {
    padding: 12px;
  }
  .hm-settings-row {
    grid-template-columns: 1fr;
    gap: 6px;
  }
  .hm-settings-footer {
    flex-wrap: wrap;
    padding: 10px 12px;
  }
}
`;

const activeDialogByDoc = new WeakMap();

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function pickOption(value, options, fallback) {
  const num = Number(value);
  return options.includes(num) ? num : fallback;
}

function pickStringOption(value, options, fallback) {
  return typeof value === 'string' && options.includes(value) ? value : fallback;
}

function pickBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function getDefaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function normalizeHeatmapSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const priceGroupRaw = Number(src.priceGroup);
  const bubbleMinVolRaw = Number(src.bubbleMinVol);

  let lowCutoffPct = clampNumber(src.lowCutoffPct, 0, 50, DEFAULT_HEATMAP_SETTINGS.lowCutoffPct);
  let highCutoffPct = clampNumber(src.highCutoffPct, 50, 100, DEFAULT_HEATMAP_SETTINGS.highCutoffPct);
  if (lowCutoffPct >= highCutoffPct) {
    if (highCutoffPct < 100) {
      highCutoffPct = Math.min(100, lowCutoffPct + 1);
    } else {
      lowCutoffPct = Math.max(0, highCutoffPct - 1);
    }
  }

  return {
    priceGroupMode: src.priceGroupMode === 'manual' ? 'manual' : DEFAULT_HEATMAP_SETTINGS.priceGroupMode,
    priceGroup: Number.isFinite(priceGroupRaw) && priceGroupRaw > 0
      ? priceGroupRaw
      : DEFAULT_HEATMAP_SETTINGS.priceGroup,
    rangePct: clampNumber(src.rangePct, 1, 25, DEFAULT_HEATMAP_SETTINGS.rangePct),
    snapshotMs: pickOption(src.snapshotMs, SNAPSHOT_MS_OPTIONS, DEFAULT_HEATMAP_SETTINGS.snapshotMs),
    displayPeriodMin: pickOption(src.displayPeriodMin, DISPLAY_PERIOD_OPTIONS, DEFAULT_HEATMAP_SETTINGS.displayPeriodMin),
    bubbleAggMs: pickOption(src.bubbleAggMs, BUBBLE_AGG_MS_OPTIONS, DEFAULT_HEATMAP_SETTINGS.bubbleAggMs),

    palette: pickStringOption(src.palette, PALETTE_OPTIONS, DEFAULT_HEATMAP_SETTINGS.palette),
    gain: clampNumber(src.gain, 0.2, 5, DEFAULT_HEATMAP_SETTINGS.gain),
    gamma: clampNumber(src.gamma, 0.3, 2.5, DEFAULT_HEATMAP_SETTINGS.gamma),
    lowCutoffPct,
    highCutoffPct,
    logScale: pickBool(src.logScale, DEFAULT_HEATMAP_SETTINGS.logScale),
    bubbleScale: clampNumber(src.bubbleScale, 0.3, 3.0, DEFAULT_HEATMAP_SETTINGS.bubbleScale),
    bubbleMinVol: Number.isFinite(bubbleMinVolRaw) && bubbleMinVolRaw >= 0
      ? bubbleMinVolRaw
      : DEFAULT_HEATMAP_SETTINGS.bubbleMinVol,
    // 기본값(0.36)은 키를 만들지 않고 사용자가 바꾼 경우에만 저장한다.
    ...(src.bubbleOpacity !== undefined && src.bubbleOpacity !== null && Number.isFinite(Number(src.bubbleOpacity))
      ? { bubbleOpacity: clampNumber(src.bubbleOpacity, 0.15, 0.95, DEFAULT_BUBBLE_OPACITY) }
      : {}),

    showHeatmap: pickBool(src.showHeatmap, DEFAULT_HEATMAP_SETTINGS.showHeatmap),
    // 기본값(켜짐)은 키를 만들지 않는다. 사용자가 바꾼 경우에만 저장한다.
    ...(typeof src.showCurrentBook === 'boolean' ? { showCurrentBook: src.showCurrentBook } : {}),
    showBubbles: pickBool(src.showBubbles, DEFAULT_HEATMAP_SETTINGS.showBubbles),
    showLadder: pickBool(src.showLadder, DEFAULT_HEATMAP_SETTINGS.showLadder),
    showSvp: pickBool(src.showSvp, DEFAULT_HEATMAP_SETTINGS.showSvp),
    showSubpanel: pickBool(src.showSubpanel, DEFAULT_HEATMAP_SETTINGS.showSubpanel),
    showVolume: pickBool(src.showVolume, DEFAULT_HEATMAP_SETTINGS.showVolume),
    showCvd: pickBool(src.showCvd, DEFAULT_HEATMAP_SETTINGS.showCvd),
  };
}

export function loadHeatmapSettings(storage = getDefaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') {
    return normalizeHeatmapSettings(null);
  }
  try {
    const raw = storage.getItem(HEATMAP_SETTINGS_KEY);
    if (!raw) return normalizeHeatmapSettings(null);
    return normalizeHeatmapSettings(JSON.parse(raw));
  } catch {
    return normalizeHeatmapSettings(null);
  }
}

export function saveHeatmapSettings(settings, storage = getDefaultStorage()) {
  const normalized = normalizeHeatmapSettings(settings);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(HEATMAP_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or restricted environment errors.
    }
  }
  return normalized;
}

function ensureStyleInjected(doc, host) {
  const existing = typeof doc.querySelector === 'function'
    ? doc.querySelector('style[data-heatmap-settings-style]')
    : null;
  if (existing) {
    if (existing.textContent !== HEATMAP_SETTINGS_CSS) {
      existing.textContent = HEATMAP_SETTINGS_CSS;
    }
    return existing;
  }

  const styleEl = doc.createElement('style');
  styleEl.setAttribute('data-heatmap-settings-style', '');
  styleEl.textContent = HEATMAP_SETTINGS_CSS;
  const target = doc.head || host || doc.documentElement;
  if (target && typeof target.appendChild === 'function') {
    target.appendChild(styleEl);
  }
  return styleEl;
}

function createSelect(doc, name, options, titleText) {
  const select = doc.createElement('select');
  select.name = name;
  if (titleText) select.setAttribute('title', titleText);
  for (const [value, label] of options) {
    const opt = doc.createElement('option');
    opt.value = String(value);
    opt.textContent = label;
    select.appendChild(opt);
  }
  return select;
}

function createSectionHeading(doc, text) {
  const el = doc.createElement('div');
  el.className = 'hm-settings-section';
  el.textContent = text;
  return el;
}

function createRow(doc, labelText, controlNodes, { hint, title, key, inputId } = {}) {
  const row = doc.createElement('div');
  row.className = 'hm-settings-row';
  if (key) row.setAttribute('data-row-for', key);
  if (title) row.setAttribute('title', title);

  const labelWrap = doc.createElement('div');
  labelWrap.className = 'hm-settings-label-wrap';

  const label = doc.createElement('label');
  label.className = 'hm-settings-label';
  label.textContent = labelText;
  if (inputId && controlNodes[0]) {
    controlNodes[0].id = inputId;
    label.setAttribute('for', inputId);
  }
  labelWrap.appendChild(label);

  let hintEl = null;
  if (hint) {
    hintEl = doc.createElement('span');
    hintEl.className = 'hm-settings-hint';
    hintEl.textContent = hint;
    labelWrap.appendChild(hintEl);
  }

  let reasonEl = null;
  let errorEl = null;
  if (key) {
    reasonEl = doc.createElement('span');
    reasonEl.className = 'hm-settings-disabled-reason';
    if (inputId) reasonEl.id = `${inputId}-reason`;
    reasonEl.setAttribute('data-disabled-reason-for', key);
    reasonEl.hidden = true;
    labelWrap.appendChild(reasonEl);

    errorEl = doc.createElement('span');
    errorEl.className = 'hm-settings-error';
    if (inputId) errorEl.id = `${inputId}-error`;
    errorEl.setAttribute('data-error-for', key);
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;
    labelWrap.appendChild(errorEl);
  }

  const ctrl = doc.createElement('div');
  ctrl.className = 'hm-settings-control';
  for (const node of controlNodes) {
    ctrl.appendChild(node);
  }

  row.appendChild(labelWrap);
  row.appendChild(ctrl);
  return { row, hintEl, reasonEl, errorEl };
}

function formatRangeValue(name, value) {
  if (name === 'rangePct') {
    return `±${Math.round(value)}%`;
  }
  if (name === 'lowCutoffPct' || name === 'highCutoffPct') {
    return `${Math.round(value)}%`;
  }
  if (name === 'bubbleScale') {
    return `${Number(value).toFixed(1)}x`;
  }
  if (name === 'bubbleOpacity') {
    const v = Number.isFinite(Number(value)) ? Number(value) : DEFAULT_BUBBLE_OPACITY;
    return `${Math.round(v * 100)}%`;
  }
  return Number(value).toFixed(2);
}

function settingsEqual(a, b) {
  for (const key of Object.keys(DEFAULT_HEATMAP_SETTINGS)) {
    if (a[key] !== b[key]) return false;
  }
  if (a.bubbleOpacity !== b.bubbleOpacity) return false;
  if ((a.showCurrentBook !== false) !== (b.showCurrentBook !== false)) return false;
  return true;
}

function isIncompleteNumberInput(name, rawValue) {
  const str = String(rawValue ?? '').trim();
  if (str === '' || str === '.' || str === '-' || str.endsWith('.')) return true;
  const num = Number(str);
  if (!Number.isFinite(num)) return true;
  if (name === 'priceGroup' && num <= 0) return true;
  if (name === 'bubbleMinVol' && num < 0) return true;
  return false;
}

function matchesPreset(state, presetValues) {
  if (!state || !presetValues) return false;
  for (const [key, expected] of Object.entries(presetValues)) {
    if (state[key] !== expected) return false;
  }
  return true;
}

function computeDialogRightOffset(doc) {
  const baseGap = 16;
  const rightDock = typeof doc?.getElementById === 'function' ? doc.getElementById('right-dock') : null;
  if (!rightDock || rightDock.hidden) return baseGap;
  const win = doc.defaultView || globalThis;
  if (typeof win?.getComputedStyle === 'function') {
    const cs = win.getComputedStyle(rightDock);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return baseGap;
  }
  let dockWidth = 0;
  if (typeof rightDock.getBoundingClientRect === 'function') {
    const rect = rightDock.getBoundingClientRect();
    if (rect && Number.isFinite(rect.width)) dockWidth = rect.width;
  }
  if (!dockWidth && rightDock.style?.width) {
    const parsed = parseFloat(rightDock.style.width);
    if (Number.isFinite(parsed) && parsed > 0) dockWidth = parsed;
  }
  if (dockWidth <= 0) return baseGap;
  const vw = Number(win?.innerWidth) || Number(doc.documentElement?.clientWidth) || 0;
  if (vw > 0 && vw - dockWidth - baseGap * 2 < 360) {
    return baseGap;
  }
  return Math.round(dockWidth + baseGap);
}

let dialogIdSeq = 0;

export function openHeatmapSettingsDialog({
  settings,
  onChange,
  onClose,
  doc = globalThis.document,
  host,
  storage = getDefaultStorage(),
} = {}) {
  if (!doc) return null;
  const container = host || doc.body || doc.documentElement;
  if (!container) return null;

  const prevDialog = activeDialogByDoc.get(doc);
  if (prevDialog) {
    prevDialog.close();
  }

  ensureStyleInjected(doc, container);

  const instanceId = ++dialogIdSeq;
  const previousActiveElement = doc.activeElement || null;
  const initialSnapshot = normalizeHeatmapSettings(settings ?? loadHeatmapSettings(storage));
  let current = { ...initialSnapshot };
  let closed = false;

  const backdrop = doc.createElement('div');
  backdrop.className = 'hm-settings-backdrop';
  backdrop.setAttribute('role', 'presentation');

  const dialog = doc.createElement('div');
  dialog.className = 'hm-settings-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', '히트맵 설정');
  backdrop.appendChild(dialog);

  // Header
  const header = doc.createElement('div');
  header.className = 'hm-settings-header';
  const title = doc.createElement('h2');
  title.className = 'hm-settings-title';
  title.id = `hm-settings-title-${instanceId}`;
  title.textContent = '히트맵 설정';
  dialog.setAttribute('aria-labelledby', title.id);

  const closeIconBtn = doc.createElement('button');
  closeIconBtn.type = 'button';
  closeIconBtn.className = 'hm-settings-close';
  closeIconBtn.setAttribute('aria-label', '닫기');
  closeIconBtn.setAttribute('title', '닫기 (Esc)');
  closeIconBtn.setAttribute('data-action', 'close');
  closeIconBtn.textContent = '×';
  header.appendChild(title);
  header.appendChild(closeIconBtn);
  dialog.appendChild(header);

  // Tabs
  const tabBar = doc.createElement('div');
  tabBar.className = 'hm-settings-tabs';
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', '히트맵 설정 탭');
  const tabsMeta = [
    ['data', '입력'],
    ['style', '스타일'],
    ['visibility', '표시'],
  ];
  const tabOrder = tabsMeta.map(([key]) => key);
  const tabButtons = new Map();
  const tabPanels = new Map();
  let activeTabKey = 'data';

  for (const [key, label] of tabsMeta) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'hm-settings-tab';
    btn.id = `hm-tab-${key}-${instanceId}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-controls', `hm-panel-${key}-${instanceId}`);
    btn.setAttribute('data-tab', key);
    btn.setAttribute('aria-selected', key === 'data' ? 'true' : 'false');
    btn.setAttribute('tabindex', key === 'data' ? '0' : '-1');
    btn.textContent = label;
    tabBar.appendChild(btn);
    tabButtons.set(key, btn);
  }
  dialog.appendChild(tabBar);

  // Presets bar
  const presetBar = doc.createElement('div');
  presetBar.className = 'hm-settings-presets';
  const presetLabel = doc.createElement('span');
  presetLabel.className = 'hm-settings-presets-label';
  presetLabel.textContent = '프리셋';
  presetBar.appendChild(presetLabel);

  const presetButtons = new Map();
  for (const [presetKey, preset] of Object.entries(HEATMAP_SETTING_PRESETS)) {
    const pBtn = doc.createElement('button');
    pBtn.type = 'button';
    pBtn.className = 'hm-settings-preset-btn';
    pBtn.setAttribute('data-preset', presetKey);
    pBtn.setAttribute('aria-pressed', 'false');
    pBtn.setAttribute('title', preset.description);
    pBtn.textContent = preset.label;
    presetBar.appendChild(pBtn);
    presetButtons.set(presetKey, pBtn);
  }
  dialog.appendChild(presetBar);

  // Body
  const body = doc.createElement('div');
  body.className = 'hm-settings-body';
  dialog.appendChild(body);

  const controls = {};
  const readouts = {};
  const rowsByKey = {};
  const hintsByKey = {};
  const reasonsByKey = {};
  const errorsByKey = {};

  function createRangeInput(name, min, max, step, titleText) {
    const input = doc.createElement('input');
    input.type = 'range';
    input.name = name;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    if (titleText) input.setAttribute('title', titleText);

    const readout = doc.createElement('span');
    readout.className = 'hm-settings-value';
    readout.setAttribute('data-for', name);

    controls[name] = input;
    readouts[name] = readout;
    return [input, readout];
  }

  function createNumberInput(name, min, step, titleText) {
    const input = doc.createElement('input');
    input.type = 'number';
    input.name = name;
    input.min = String(min);
    input.step = String(step);
    if (titleText) input.setAttribute('title', titleText);
    controls[name] = input;
    return [input];
  }

  function createCheckRow(name, labelText, titleText) {
    const label = doc.createElement('label');
    label.className = 'hm-settings-check';
    label.setAttribute('data-row-for', name);
    if (titleText) label.setAttribute('title', titleText);
    const textWrap = doc.createElement('div');
    textWrap.className = 'hm-settings-check-text';
    const span = doc.createElement('span');
    span.className = 'hm-settings-check-label';
    span.textContent = labelText;
    const reasonEl = doc.createElement('span');
    reasonEl.className = 'hm-settings-disabled-reason';
    reasonEl.id = `hm-field-${name}-${instanceId}-reason`;
    reasonEl.setAttribute('data-disabled-reason-for', name);
    reasonEl.hidden = true;
    textWrap.appendChild(span);
    textWrap.appendChild(reasonEl);
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.name = name;
    controls[name] = input;
    rowsByKey[name] = label;
    reasonsByKey[name] = reasonEl;
    label.appendChild(textWrap);
    label.appendChild(input);
    return label;
  }

  function appendRow(panel, key, labelText, controlNodes, opts = {}) {
    const inputId = `hm-field-${key}-${instanceId}`;
    const { row, hintEl, reasonEl, errorEl } = createRow(doc, labelText, controlNodes, { ...opts, key, inputId });
    rowsByKey[key] = row;
    if (hintEl) hintsByKey[key] = hintEl;
    if (reasonEl) reasonsByKey[key] = reasonEl;
    if (errorEl) errorsByKey[key] = errorEl;
    panel.appendChild(row);
    return row;
  }

  // Panel 1: 입력 (Data)
  const dataPanel = doc.createElement('div');
  dataPanel.className = 'hm-settings-panel';
  dataPanel.id = `hm-panel-data-${instanceId}`;
  dataPanel.setAttribute('role', 'tabpanel');
  dataPanel.setAttribute('aria-labelledby', `hm-tab-data-${instanceId}`);
  dataPanel.setAttribute('data-panel', 'data');

  dataPanel.appendChild(createSectionHeading(doc, '호가 · 가격축'));
  controls.priceGroupMode = createSelect(
    doc,
    'priceGroupMode',
    [
      ['auto', '자동'],
      ['manual', '수동'],
    ],
    '호가 래더 및 SVP 가격 묶음 기준을 자동 또는 수동으로 선택합니다',
  );
  appendRow(dataPanel, 'priceGroupMode', '가격 묶음 모드', [controls.priceGroupMode]);
  appendRow(
    dataPanel,
    'priceGroup',
    '가격 묶음 (틱)',
    createNumberInput('priceGroup', '0.0001', 'any', '수동 모드에서 호가를 묶을 가격 간격'),
  );
  appendRow(
    dataPanel,
    'rangePct',
    '표시 범위 (±%)',
    createRangeInput('rangePct', 1, 25, 1, '현재가 기준 ±% 범위 내의 호가·거품·SVP만 표시'),
  );

  dataPanel.appendChild(createSectionHeading(doc, '시간축 · 집계'));
  controls.snapshotMs = createSelect(
    doc,
    'snapshotMs',
    [
      [250, '250ms (0.25초)'],
      [500, '500ms (0.5초)'],
      [1000, '1000ms (1초)'],
    ],
    '호가 스냅샷 수집 간격 (수집기 주기 연동 시 반영)',
  );
  appendRow(dataPanel, 'snapshotMs', '스냅샷 간격', [controls.snapshotMs], {
    hint: '수집기 재구독 시 반영',
  });

  controls.displayPeriodMin = createSelect(
    doc,
    'displayPeriodMin',
    [
      [0, '전체'],
      [15, '15분'],
      [30, '30분'],
      [60, '1시간'],
      [240, '4시간'],
    ],
    '히트맵과 하단 서브패널에 표시할 최근 기간',
  );
  appendRow(dataPanel, 'displayPeriodMin', '표시 기간', [controls.displayPeriodMin]);

  controls.bubbleAggMs = createSelect(
    doc,
    'bubbleAggMs',
    [
      [100, '100ms (0.1초)'],
      [250, '250ms (0.25초)'],
      [500, '500ms (0.5초)'],
      [1000, '1초'],
      [5000, '5초'],
    ],
    '체결 거품 및 하단 거래량·CVD 집계 시간 단위',
  );
  appendRow(dataPanel, 'bubbleAggMs', '거품 집계시간', [controls.bubbleAggMs]);

  body.appendChild(dataPanel);
  tabPanels.set('data', dataPanel);

  // Panel 2: 스타일 (Style)
  const stylePanel = doc.createElement('div');
  stylePanel.className = 'hm-settings-panel';
  stylePanel.id = `hm-panel-style-${instanceId}`;
  stylePanel.setAttribute('role', 'tabpanel');
  stylePanel.setAttribute('aria-labelledby', `hm-tab-style-${instanceId}`);
  stylePanel.setAttribute('data-panel', 'style');
  stylePanel.hidden = true;

  stylePanel.appendChild(createSectionHeading(doc, '히트맵 색상 · 대비'));
  controls.palette = createSelect(
    doc,
    'palette',
    [
      ['bookmap', '기본 (Bookmap)'],
      ['bookmap_pro', '고대비 (Bookmap Pro)'],
      ['mono', '단색 (모노)'],
      ['gray', '흑백 (그레이)'],
    ],
    '호가 유동성 강도 색상 팔레트',
  );
  appendRow(stylePanel, 'palette', '팔레트', [controls.palette]);

  // Interactive palette preview bar reflecting palette & cutoffs
  const previewWrap = doc.createElement('div');
  previewWrap.className = 'hm-settings-palette-preview';
  const previewBar = doc.createElement('div');
  previewBar.className = 'hm-settings-palette-bar';
  const maskLow = doc.createElement('div');
  maskLow.className = 'hm-settings-palette-mask-low';
  const maskHigh = doc.createElement('div');
  maskHigh.className = 'hm-settings-palette-mask-high';
  previewBar.appendChild(maskLow);
  previewBar.appendChild(maskHigh);
  const previewScale = doc.createElement('div');
  previewScale.className = 'hm-settings-palette-scale';
  const scaleLowLabel = doc.createElement('span');
  const scaleMidLabel = doc.createElement('span');
  const scaleHighLabel = doc.createElement('span');
  scaleMidLabel.textContent = '강도 분포';
  previewScale.appendChild(scaleLowLabel);
  previewScale.appendChild(scaleMidLabel);
  previewScale.appendChild(scaleHighLabel);
  previewWrap.appendChild(previewBar);
  previewWrap.appendChild(previewScale);
  stylePanel.appendChild(previewWrap);

  appendRow(
    stylePanel,
    'gain',
    '감도',
    createRangeInput('gain', 0.2, 5, 0.05, '호가 잔량 밝기 배율 (높을수록 작은 잔량도 밝게 표시)'),
  );
  appendRow(
    stylePanel,
    'gamma',
    '대비',
    createRangeInput('gamma', 0.3, 2.5, 0.05, '비선형 대비 곡선 (낮을수록 큰 호가 벽 강조)'),
  );
  appendRow(
    stylePanel,
    'lowCutoffPct',
    '하한 컷오프',
    createRangeInput('lowCutoffPct', 0, 50, 1, '이 백분위 미만의 약한 호가 노이즈를 숨김'),
  );
  appendRow(
    stylePanel,
    'highCutoffPct',
    '상한 컷오프',
    createRangeInput('highCutoffPct', 50, 100, 1, '이 백분위 이상의 잔량을 최대 밝기로 포화'),
  );
  stylePanel.appendChild(createCheckRow('logScale', '로그 스케일', '잔량 편차가 클 때 로그 스케일로 고르게 분포'));

  stylePanel.appendChild(createSectionHeading(doc, '체결 거품'));
  appendRow(
    stylePanel,
    'bubbleScale',
    '거품 크기',
    createRangeInput('bubbleScale', 0.3, 3.0, 0.1, '체결 거품 반지름 배율'),
  );
  appendRow(
    stylePanel,
    'bubbleOpacity',
    '거품 투명도',
    createRangeInput('bubbleOpacity', 0.15, 0.95, 0.05, '체결 거품 채우기 불투명도 (낮을수록 뒤쪽 캔들이 선명하게 보임)'),
  );
  appendRow(
    stylePanel,
    'bubbleMinVol',
    '거품 최소량',
    createNumberInput('bubbleMinVol', 0, 'any', '0이면 자동 필터(하위 소량 제외), 양수면 해당 수량 미만 숨김'),
    { hint: '0 = 자동 필터 (하위 소량 제외)' },
  );

  body.appendChild(stylePanel);
  tabPanels.set('style', stylePanel);

  // Panel 3: 표시 (Visibility)
  const visibilityPanel = doc.createElement('div');
  visibilityPanel.className = 'hm-settings-panel';
  visibilityPanel.id = `hm-panel-visibility-${instanceId}`;
  visibilityPanel.setAttribute('role', 'tabpanel');
  visibilityPanel.setAttribute('aria-labelledby', `hm-tab-visibility-${instanceId}`);
  visibilityPanel.setAttribute('data-panel', 'visibility');
  visibilityPanel.hidden = true;

  visibilityPanel.appendChild(createSectionHeading(doc, '메인 차트 오버레이'));
  const mainCheckGroup = doc.createElement('div');
  mainCheckGroup.className = 'hm-settings-check-group';
  for (const [key, labelText, tip] of VISIBILITY_MAIN_FIELDS) {
    mainCheckGroup.appendChild(createCheckRow(key, labelText, tip));
  }
  visibilityPanel.appendChild(mainCheckGroup);
  visibilityPanel.appendChild(createSectionHeading(doc, '하단 서브패널'));
  const subCheckGroup = doc.createElement('div');
  subCheckGroup.className = 'hm-settings-check-group';
  for (const [key, labelText, tip] of VISIBILITY_SUBPANEL_FIELDS) {
    subCheckGroup.appendChild(createCheckRow(key, labelText, tip));
  }
  visibilityPanel.appendChild(subCheckGroup);

  body.appendChild(visibilityPanel);
  tabPanels.set('visibility', visibilityPanel);

  // Footer
  const footer = doc.createElement('div');
  footer.className = 'hm-settings-footer';
  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'hm-settings-btn';
  resetBtn.setAttribute('data-action', 'reset');
  resetBtn.setAttribute('title', '모든 히트맵 설정을 기본값으로 초기화합니다');
  resetBtn.textContent = '기본값';

  const footerRight = doc.createElement('div');
  footerRight.className = 'hm-settings-footer-right';

  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'hm-settings-btn';
  cancelBtn.setAttribute('data-action', 'cancel');
  cancelBtn.textContent = '취소';

  const confirmBtn = doc.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'hm-settings-btn hm-settings-btn-primary';
  confirmBtn.setAttribute('data-action', 'close');
  confirmBtn.textContent = '확인';

  footerRight.appendChild(cancelBtn);
  footerRight.appendChild(confirmBtn);
  footer.appendChild(resetBtn);
  footer.appendChild(footerRight);
  dialog.appendChild(footer);

  function syncControlDescribedBy(key) {
    const ctrl = controls[key];
    if (!ctrl) return;
    const ids = [];
    const errEl = errorsByKey[key];
    if (errEl && !errEl.hidden && errEl.id) ids.push(errEl.id);
    const reasonEl = reasonsByKey[key];
    if (reasonEl && !reasonEl.hidden && reasonEl.id) ids.push(reasonEl.id);
    if (ids.length > 0) ctrl.setAttribute('aria-describedby', ids.join(' '));
    else ctrl.removeAttribute?.('aria-describedby');
  }

  function setFieldError(key, message = '') {
    const ctrl = controls[key];
    if (ctrl) {
      if (message) ctrl.setAttribute('aria-invalid', 'true');
      else ctrl.removeAttribute?.('aria-invalid');
    }
    const errEl = errorsByKey[key];
    if (errEl) {
      errEl.textContent = message;
      errEl.hidden = !message;
    }
    syncControlDescribedBy(key);
  }

  function setDependencyState(key, disabled, reasonText = '') {
    if (disabled) setFieldError(key, '');
    const ctrl = controls[key];
    if (ctrl) {
      ctrl.disabled = Boolean(disabled);
      if (disabled) ctrl.setAttribute('aria-disabled', 'true');
      else ctrl.removeAttribute?.('aria-disabled');
    }
    const row = rowsByKey[key];
    if (row?.classList) {
      if (disabled) row.classList.add('is-muted');
      else row.classList.remove('is-muted');
    }
    if (row) {
      if (disabled) row.setAttribute('data-disabled', 'true');
      else row.removeAttribute?.('data-disabled');
    }
    const hintEl = hintsByKey[key];
    if (hintEl) {
      hintEl.hidden = Boolean(disabled && reasonText);
    }
    const reasonEl = reasonsByKey[key];
    if (reasonEl) {
      reasonEl.textContent = disabled ? reasonText : '';
      reasonEl.hidden = !(disabled && reasonText);
    }
    syncControlDescribedBy(key);
  }

  function updatePalettePreview(state) {
    if (previewBar.style) {
      previewBar.style.background = PALETTE_GRADIENTS[state.palette] || PALETTE_GRADIENTS.bookmap;
    }
    if (maskLow.style) {
      maskLow.style.width = `${state.lowCutoffPct}%`;
      maskLow.style.display = state.lowCutoffPct > 0 ? 'block' : 'none';
    }
    if (maskHigh.style) {
      const rightPct = Math.max(0, 100 - state.highCutoffPct);
      maskHigh.style.width = `${rightPct}%`;
      maskHigh.style.display = rightPct > 0 ? 'block' : 'none';
    }
    scaleLowLabel.textContent = `하한 ${Math.round(state.lowCutoffPct)}%`;
    scaleHighLabel.textContent = `상한 ${Math.round(state.highCutoffPct)}%`;
  }

  function syncControlsFromState(state, { skipInputKey = null } = {}) {
    for (const [key, input] of Object.entries(controls)) {
      const value = state[key];
      if (input.type === 'checkbox') {
        input.checked = key === 'showCurrentBook' ? value !== false : Boolean(value);
      } else if (key !== skipInputKey) {
        const resolved = key === 'bubbleOpacity' && value === undefined ? DEFAULT_BUBBLE_OPACITY : value;
        input.value = String(resolved);
      }
      if (readouts[key]) {
        const resolved = key === 'bubbleOpacity' && value === undefined ? DEFAULT_BUBBLE_OPACITY : value;
        readouts[key].textContent = formatRangeValue(key, resolved);
      }
    }
    setDependencyState(
      'priceGroup',
      state.priceGroupMode !== 'manual',
      '가격 묶음 모드가 "자동"이어서 비활성화됨 (수동 선택 시 입력)',
    );
    const bubblesOffReason = '표시 탭의 "체결 거품"이 꺼져 있어 비활성화됨';
    setDependencyState('bubbleScale', !state.showBubbles, bubblesOffReason);
    setDependencyState('bubbleOpacity', !state.showBubbles, bubblesOffReason);
    setDependencyState('bubbleMinVol', !state.showBubbles, bubblesOffReason);
    setDependencyState(
      'showSvp',
      !state.showLadder,
      '"호가 래더 (COB)"가 꺼져 있어 비활성화됨',
    );
    const subpanelOffReason = '"하단 서브패널"이 꺼져 있어 비활성화됨';
    setDependencyState('showVolume', !state.showSubpanel, subpanelOffReason);
    setDependencyState('showCvd', !state.showSubpanel, subpanelOffReason);
    for (const [presetKey, pBtn] of presetButtons.entries()) {
      const preset = HEATMAP_SETTING_PRESETS[presetKey];
      const matched = matchesPreset(state, preset?.values);
      pBtn.setAttribute('aria-pressed', matched ? 'true' : 'false');
      if (pBtn.classList) {
        if (matched) pBtn.classList.add('is-active');
        else pBtn.classList.remove('is-active');
      }
    }
    updatePalettePreview(state);
  }

  function switchTab(tabKey, { focusTab = false } = {}) {
    if (!tabPanels.has(tabKey)) return;
    activeTabKey = tabKey;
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

  function applyNextSettings(rawNext, { forceEmit = false, skipInputKey = null, emit = true } = {}) {
    const next = normalizeHeatmapSettings(rawNext);
    const changed = !settingsEqual(current, next);
    current = next;
    for (const key of Object.keys(errorsByKey)) {
      if (key !== skipInputKey) setFieldError(key, '');
    }
    syncControlsFromState(current, { skipInputKey });
    if (emit && (changed || forceEmit)) {
      saveHeatmapSettings(current, storage);
      if (typeof onChange === 'function') {
        onChange({ ...current });
      }
    }
  }

  function readDraftFromControls() {
    const draft = { ...current };
    for (const [key, input] of Object.entries(controls)) {
      if (input.type === 'checkbox') {
        if (key === 'showCurrentBook' && current.showCurrentBook === undefined && input.checked) continue;
        draft[key] = input.checked;
      } else {
        if (key === 'bubbleOpacity' && current.bubbleOpacity === undefined
          && Math.abs(Number(input.value) - DEFAULT_BUBBLE_OPACITY) < 1e-6) continue;
        draft[key] = input.value;
      }
    }
    return draft;
  }

  function handleFieldEvent(event) {
    const target = event.target;
    if (!target || !target.name || !(target.name in controls)) return;
    const isNumberField = target.type === 'number';
    if (isNumberField && event.type === 'input') {
      if (isIncompleteNumberInput(target.name, target.value)) {
        const str = String(target.value ?? '').trim();
        const isTyping = str === '' || str === '.' || str === '-' || str.endsWith('.');
        if (!isTyping) {
          const msg = target.name === 'priceGroup'
            ? '0보다 큰 값을 입력하세요'
            : '0 이상의 값을 입력하세요';
          setFieldError(target.name, msg);
        } else {
          setFieldError(target.name, '');
        }
        return;
      }
      setFieldError(target.name, '');
      applyNextSettings(readDraftFromControls(), { skipInputKey: target.name });
      return;
    }
    setFieldError(target.name, '');
    applyNextSettings(readDraftFromControls());
  }

  function handleTabKeyDown(event) {
    const idx = tabOrder.indexOf(activeTabKey);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % tabOrder.length;
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
    } else if (event.key === 'Home') {
      nextIdx = 0;
    } else if (event.key === 'End') {
      nextIdx = tabOrder.length - 1;
    }
    if (nextIdx >= 0) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      switchTab(tabOrder[nextIdx], { focusTab: true });
    }
  }

  function getFocusableElements() {
    if (typeof dialog.querySelectorAll !== 'function') return [];
    const candidates = dialog.querySelectorAll('button, input, select, textarea, [tabindex]');
    const list = [];
    for (const el of candidates) {
      if (!el || el.disabled || el.hidden) continue;
      if (el.getAttribute?.('tabindex') === '-1') continue;
      let ancestor = el.parentNode;
      let hiddenAncestor = false;
      while (ancestor && ancestor !== dialog) {
        if (ancestor.hidden) {
          hiddenAncestor = true;
          break;
        }
        ancestor = ancestor.parentNode;
      }
      if (!hiddenAncestor) list.push(el);
    }
    return list;
  }

  function onKeyDown(event) {
    if (closed) return;
    const isEsc = event?.key === 'Escape' || event?.key === 'Esc' || event?.code === 'Escape' || event?.keyCode === 27;
    if (isEsc) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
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
        if (!active || active === first || !focusables.includes(active)) {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          if (typeof last.focus === 'function') last.focus();
        }
      } else if (!active || active === last || !focusables.includes(active)) {
        if (typeof event.preventDefault === 'function') event.preventDefault();
        if (typeof first.focus === 'function') first.focus();
      }
    }
  }

  function syncDialogPlacement() {
    if (backdrop.style && typeof backdrop.style.setProperty === 'function') {
      backdrop.style.setProperty('--hm-dialog-right', `${computeDialogRightOffset(doc)}px`);
    } else if (backdrop.style) {
      backdrop.style['--hm-dialog-right'] = `${computeDialogRightOffset(doc)}px`;
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    const win = doc.defaultView || globalThis;
    if (typeof win?.removeEventListener === 'function') {
      win.removeEventListener('resize', syncDialogPlacement);
    }
    if (typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('keydown', onKeyDown, true);
    }
    if (activeDialogByDoc.get(doc) === api) {
      activeDialogByDoc.delete(doc);
    }
    if (typeof backdrop.remove === 'function') {
      backdrop.remove();
    } else if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    let restoreTarget = previousActiveElement;
    if (restoreTarget && typeof restoreTarget.closest === 'function' && (restoreTarget.hidden || restoreTarget.closest('[hidden]'))) {
      const moreBtn = typeof doc.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
      if (moreBtn && !moreBtn.hidden) restoreTarget = moreBtn;
    }
    if (restoreTarget && typeof restoreTarget.focus === 'function') {
      try {
        restoreTarget.focus();
      } catch {
        // Ignore focus errors in detached elements.
      }
    }
    if (typeof onClose === 'function') {
      onClose();
    }
  }

  tabBar.addEventListener('click', (event) => {
    const btn = event.target?.closest ? event.target.closest('[data-tab]') : event.target;
    const tabKey = btn?.dataset?.tab || btn?.getAttribute?.('data-tab');
    if (tabKey && tabPanels.has(tabKey)) {
      switchTab(tabKey);
    }
  });
  tabBar.addEventListener('keydown', handleTabKeyDown);

  presetBar.addEventListener('click', (event) => {
    const btn = event.target?.closest ? event.target.closest('[data-preset]') : event.target;
    const presetKey = btn?.dataset?.preset || btn?.getAttribute?.('data-preset');
    const preset = presetKey ? HEATMAP_SETTING_PRESETS[presetKey] : null;
    if (preset) {
      applyNextSettings({ ...current, ...preset.values }, { forceEmit: true });
    }
  });

  body.addEventListener('input', handleFieldEvent);
  body.addEventListener('change', handleFieldEvent);

  resetBtn.addEventListener('click', () => {
    applyNextSettings(DEFAULT_HEATMAP_SETTINGS, { forceEmit: true });
  });

  cancelBtn.addEventListener('click', () => {
    applyNextSettings(initialSnapshot);
    close();
  });

  closeIconBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', close);
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) {
      close();
    }
  });
  if (typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', onKeyDown, true);
  }
  const win = doc.defaultView || globalThis;
  if (typeof win?.addEventListener === 'function') {
    win.addEventListener('resize', syncDialogPlacement);
  }

  syncDialogPlacement();
  syncControlsFromState(current);
  container.appendChild(backdrop);

  const initialTabBtn = tabButtons.get('data');
  if (initialTabBtn && typeof initialTabBtn.focus === 'function') {
    try {
      initialTabBtn.focus();
    } catch {
      // Ignore focus errors in minimal DOM environments.
    }
  }

  const api = {
    element: backdrop,
    dialog,
    close,
    isOpen: () => !closed && Boolean(backdrop.parentNode),
    getSettings: () => ({ ...current }),
    setSettings: (next, opts) => applyNextSettings(next, opts),
    switchTab,
  };
  activeDialogByDoc.set(doc, api);
  return api;
}
