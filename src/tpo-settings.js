export const TPO_SETTINGS_KEY = 'market-desk-tpo-settings-v1';

export const TPO_SESSION_LENGTHS = Object.freeze(['30m', '1h', '2h', '4h', '8h', '1d', '1w']);
export const TPO_ALL_SESSION_LENGTHS = Object.freeze(['auto', '30m', '1h', '2h', '4h', '8h', '1d', '1w', '1m', 'custom']);
export const TPO_SESSION_MODES = Object.freeze(['utc', 'kst', 'exchange']);
export const TPO_BLOCK_MINUTES = Object.freeze([5, 15, 30, 60]);
export const TPO_ROW_SIZE_MODES = Object.freeze(['auto', 'ticks', 'rows', 'manual']);
export const TPO_DISPLAY_MODES = Object.freeze(['auto', 'blocks', 'letters']);
export const TPO_PROFILE_POSITIONS = Object.freeze(['left', 'right']);
export const TPO_COLOR_SCHEMES = Object.freeze(['gradient', 'mono', 'cool', 'warm']);
export const TPO_TABLE_ROW_KEYS = Object.freeze([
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
export const DEFAULT_TPO_TABLE_ROWS = Object.freeze([
  'vaRange',
  'vah',
  'val',
  'poc',
  'tpoAbovePoc',
  'tpoBelowPoc',
  'rotationFactor',
]);

const EXTENDED_TPO_DEFAULTS = Object.freeze({
  customStartTime: '09:00',
  customEndTime: '15:30',
  rthOnly: false,
  exchangeTimezone: 'UTC',
  rowTicks: 10,
  rowCount: 40,
  valueAreaPct: 70,
  ibPeriods: 2,
  showIbExtension: false,
  displayMode: 'auto',
  splitProfile: false,
  showSinglePrints: true,
  showPoc: true,
  showValueArea: true,
  showMid: true,
  showPoorHighLow: true,
  extendPoc: false,
  extendVa: false,
  profilePosition: 'left',
  blockWidth: 5,
  colorScheme: 'gradient',
  dimCandles: true,
  tableRows: DEFAULT_TPO_TABLE_ROWS,
});

const _defaultTpoSettings = {
  session: '4h',
  sessionMode: 'utc',
  blockMinutes: 30,
  rowSizeMode: 'auto',
  rowSize: 10,
  showInitialBalance: true,
  fillValueArea: true,
  showNakedPoc: true,
  showSummaryTable: true,
};
for (const [k, v] of Object.entries(EXTENDED_TPO_DEFAULTS)) {
  Object.defineProperty(_defaultTpoSettings, k, {
    value: v,
    enumerable: false,
    writable: false,
    configurable: false,
  });
}
export const DEFAULT_TPO_SETTINGS = Object.freeze(_defaultTpoSettings);

const BLOCK_OPTION_LABELS = Object.freeze([
  { value: 'auto', label: '자동' },
  { value: 5, label: '5m' },
  { value: 15, label: '15m' },
  { value: 30, label: '30m' },
  { value: 60, label: '1h' },
]);

const EXCHANGE_TIMEZONE_OPTIONS = Object.freeze([
  { value: 'UTC', label: 'UTC (협정 세계시)' },
  { value: 'Asia/Seoul', label: '서울 (KST)' },
  { value: 'America/New_York', label: '뉴욕 (ET)' },
  { value: 'America/Chicago', label: '시카고 (CT)' },
  { value: 'Europe/London', label: '런던 (GMT)' },
  { value: 'Asia/Tokyo', label: '도쿄 (JST)' },
]);

const TABLE_ROW_LABELS = Object.freeze([
  { key: 'vaRange', label: 'VA 레인지' },
  { key: 'vah', label: 'VAH' },
  { key: 'val', label: 'VAL' },
  { key: 'poc', label: 'POC' },
  { key: 'tpoAbovePoc', label: 'POC 위 TPO' },
  { key: 'tpoBelowPoc', label: 'POC 아래 TPO' },
  { key: 'rotationFactor', label: '로테이션 팩터' },
  { key: 'volume', label: '거래량' },
  { key: 'hlRange', label: '고저 폭' },
  { key: 'totalTpo', label: '전체 TPO' },
  { key: 'ibHigh', label: 'IB 고가' },
  { key: 'ibLow', label: 'IB 저가' },
  { key: 'ibRange', label: 'IB 폭' },
]);

const STYLE_ATTR = 'data-tpo-settings-style';

const TPO_SETTINGS_CSS = `
.tpo-settings {
  position: relative;
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 4px 8px;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  font-size: var(--ui-text-sm, 12px);
  line-height: 1.4;
}

.tpo-settings[hidden] {
  display: none;
}

.tpo-settings-head {
  display: none;
}

.tpo-settings-body {
  display: contents;
}

.tpo-settings-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tpo-settings-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--muted, #aeb9c8);
}

.tpo-settings-field[hidden] {
  display: none;
}

.tpo-settings-field.is-disabled {
  opacity: 0.6;
}

.tpo-settings-label {
  white-space: nowrap;
  color: var(--muted, #aeb9c8);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tpo-settings-select,
.tpo-settings-number,
.tpo-settings-time {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
  font-size: var(--ui-text-sm, 12px);
  font-variant-numeric: tabular-nums;
}

.tpo-settings-select:hover:not(:disabled),
.tpo-settings-number:hover:not(:disabled),
.tpo-settings-time:hover:not(:disabled) {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}

.tpo-settings-select:disabled,
.tpo-settings-number:disabled,
.tpo-settings-time:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.tpo-settings-select:focus-visible,
.tpo-settings-number:focus-visible,
.tpo-settings-time:focus-visible,
.tpo-settings-check input:focus-visible,
.tpo-settings-mini-btn:focus-visible,
.tpo-settings-detail-btn:focus-visible,
.tpo-settings-reset-btn:focus-visible,
.tpo-settings-done-btn:focus-visible,
.tpo-settings-close-btn:focus-visible,
.tpo-settings-popover-close:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}

.tpo-settings-number {
  width: 84px;
  font-variant-numeric: tabular-nums;
}

.tpo-settings-number[hidden] {
  display: none;
}

.tpo-settings-toggles {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.tpo-settings-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  color: var(--text, #e8edf5);
  font-size: var(--ui-text-sm, 12px);
  cursor: pointer;
  user-select: none;
  white-space: nowrap;
}

.tpo-settings-check input {
  width: 15px;
  height: 15px;
  padding: 0;
  margin: 0;
  accent-color: var(--accent, #2962ff);
  cursor: pointer;
}

.tpo-settings-detail-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
  font-size: var(--ui-text-sm, 12px);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.tpo-settings-detail-btn[aria-expanded="true"] {
  border-color: var(--accent, #2962ff);
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, var(--accent, #2962ff));
}

.tpo-settings-close-btn,
.tpo-settings-popover-close {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--ui-radius-md, 6px);
  background: transparent;
  color: var(--muted, #aeb9c8);
  font-size: 18px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}

.tpo-settings-close-btn:hover,
.tpo-settings-popover-close:hover {
  background: var(--ui-bg-hover, var(--surface-hover, var(--surface, #171e28)));
  border-color: var(--border, #2b3440);
  color: var(--text-strong, var(--text, #e8edf5));
}

.tpo-settings-popover {
  position: absolute;
  top: calc(100% + 8px);
  bottom: auto;
  left: 0;
  z-index: 75;
  width: min(460px, calc(100vw - 16px));
  min-width: min(340px, 92vw);
  max-width: min(560px, calc(100vw - 16px));
  max-height: min(560px, calc(100dvh - 32px));
  outline: none;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 0;
  padding: 0;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-lg, 8px);
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  box-shadow: var(--shadow-pop, var(--ui-shadow-sm, 0 8px 24px rgba(0, 0, 0, 0.45)));
}

.tpo-settings-popover[hidden] {
  display: none;
}

.tpo-settings-popover-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2b3440));
  background: var(--panel, #141b25);
}

.tpo-settings-popover-heading,
.tpo-settings-head-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-strong, var(--text, #e8edf5));
  white-space: nowrap;
}

.tpo-settings-popover-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px;
}

.tpo-settings-popover-group {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--line, var(--border, #2b3440));
}

.tpo-settings-popover-group:first-child {
  padding-top: 0;
  border-top: none;
}

.tpo-settings-popover-title {
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--muted, #aeb9c8);
}

.tpo-settings-field-hint,
.tpo-settings-empty-hint {
  margin: 0;
  padding: 6px 8px;
  border: 1px solid var(--line, var(--border, #2b3440));
  border-radius: var(--ui-radius-md, 6px);
  background: var(--canvas, #11151c);
  color: var(--muted, #aeb9c8);
  font-size: 11px;
  line-height: 1.45;
}

.tpo-settings-field-hint[hidden],
.tpo-settings-empty-hint[hidden] {
  display: none;
}

.tpo-settings-summary-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tpo-settings-summary-count {
  font-size: 11px;
  color: var(--muted, #aeb9c8);
  font-variant-numeric: tabular-nums;
}

.tpo-settings-summary-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tpo-settings-mini-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--surface, #171e28);
  color: var(--muted, #aeb9c8);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.tpo-settings-mini-btn:hover {
  color: var(--text-strong, var(--text, #e8edf5));
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}

.tpo-settings-popover-group .tpo-settings-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 30px;
}

.tpo-settings-popover-group .tpo-settings-label {
  color: var(--text, #e8edf5);
}

.tpo-settings-popover-group .tpo-settings-select {
  width: 176px;
  flex-shrink: 0;
}

.tpo-settings-popover-group .tpo-settings-number,
.tpo-settings-popover-group .tpo-settings-time {
  width: 112px;
  flex-shrink: 0;
}

.tpo-settings-popover-checks,
.tpo-settings-table-rows {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 8px;
  width: 100%;
}

.tpo-settings-popover-checks .tpo-settings-check,
.tpo-settings-table-rows .tpo-settings-check {
  justify-content: flex-start;
  min-height: 28px;
  padding: 2px 6px;
  border-radius: var(--ui-radius-md, 6px);
  white-space: normal;
}

.tpo-settings-popover-checks .tpo-settings-check:hover,
.tpo-settings-table-rows .tpo-settings-check:hover {
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
}

.tpo-settings-detail-btn:hover,
.tpo-settings-reset-btn:hover {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
  color: var(--text-strong, var(--text, #e8edf5));
}

.tpo-settings-popover-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--line, var(--border, #2b3440));
  background: var(--canvas, #11151c);
}

.tpo-settings-reset-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border, #2b3440);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
  font-size: var(--ui-text-sm, 12px);
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.tpo-settings-done-btn {
  height: 30px;
  padding: 0 16px;
  border: 1px solid var(--accent, #2962ff);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--accent, #2962ff);
  color: #ffffff;
  font-size: var(--ui-text-sm, 12px);
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.tpo-settings-done-btn:hover {
  background: var(--accent-hover, var(--accent, #1e53e5));
  border-color: var(--accent-hover, var(--accent, #1e53e5));
  color: #ffffff;
}

.tpo-settings-notice {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 2px 8px;
  border-radius: var(--ui-radius-sm, 4px);
  border: 1px solid var(--ui-warn-border, rgba(247, 191, 105, 0.45));
  background: var(--ui-warn-bg, rgba(247, 191, 105, 0.14));
  color: var(--ui-warn-text, var(--accent, #f7bf69));
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
}

.tpo-settings-notice[hidden],
.tpo-settings-effective[hidden] {
  display: none;
}

.tpo-settings-effective {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--ui-radius-sm, 4px);
  border: 1px solid var(--accent-border, rgba(41, 98, 255, 0.42));
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, var(--accent, #2962ff));
  font-size: 11px;
  line-height: 1.3;
  white-space: nowrap;
}

.tpo-settings.tpo-settings--anchored {
  position: fixed;
  z-index: 60;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  grid-template-rows: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0;
  padding: 0;
  width: min(440px, calc(100vw - 16px));
  min-width: min(360px, calc(100vw - 16px));
  max-width: min(560px, calc(100vw - 16px));
  max-height: calc(100dvh - 56px);
  outline: none;
  border-radius: var(--ui-radius-lg, 8px);
  overflow: visible;
  box-shadow: var(--shadow-pop, var(--ui-shadow-sm, 0 12px 28px rgba(0, 0, 0, 0.45)));
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-head {
  grid-column: 1 / -1;
  grid-row: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2b3440));
  background: var(--panel, #141b25);
  border-radius: var(--ui-radius-lg, 8px) var(--ui-radius-lg, 8px) 0 0;
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-body {
  grid-column: 1 / -1;
  grid-row: 2;
  min-height: 0;
  max-height: 100%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line, var(--border, #2b3440));
}

.tpo-settings.tpo-settings--anchored .tpo-settings-group {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  width: 100%;
}

.tpo-settings.tpo-settings--anchored .tpo-settings-field {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-height: 30px;
}

.tpo-settings.tpo-settings--anchored .tpo-settings-field .tpo-settings-label {
  margin-right: auto;
  color: var(--text, #e8edf5);
}

.tpo-settings.tpo-settings--anchored .tpo-settings-select {
  width: 156px;
  flex-shrink: 0;
}

.tpo-settings.tpo-settings--anchored .tpo-settings-number {
  width: 84px;
  flex-shrink: 0;
}

.tpo-settings.tpo-settings--anchored .tpo-settings-toggles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 8px;
  width: 100%;
  padding-top: 12px;
  border-top: 1px solid var(--line, var(--border, #2b3440));
}

.tpo-settings.tpo-settings--anchored .tpo-settings-toggles .tpo-settings-check {
  padding: 2px 6px;
  border-radius: var(--ui-radius-md, 6px);
}

.tpo-settings.tpo-settings--anchored .tpo-settings-toggles .tpo-settings-check:hover {
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.045));
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-effective {
  grid-column: 1;
  grid-row: 3;
  justify-self: start;
  margin: 12px 0 12px 16px;
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-notice {
  grid-column: 2;
  grid-row: 3;
  justify-self: start;
  margin: 12px 8px 12px 16px;
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-effective:not([hidden]) + .tpo-settings-notice {
  margin-left: 8px;
}

.tpo-settings.tpo-settings--anchored > .tpo-settings-detail-btn {
  grid-column: 3;
  grid-row: 3;
  justify-self: end;
  margin: 12px 16px 12px 8px;
}

/* 상태 막대(z 30) 안에서 열리는 설정 창이 셀의 품질 배지(z 35) 뒤로 가지 않게 한다. */
.desk-status-bar:has(.tpo-settings--anchored:not([hidden])) {
  z-index: 60;
}

@media (max-width: 480px) {
  .tpo-settings-popover {
    width: calc(100vw - 16px);
    min-width: 0;
  }
  .tpo-settings-popover-checks,
  .tpo-settings-table-rows,
  .tpo-settings.tpo-settings--anchored .tpo-settings-toggles {
    grid-template-columns: 1fr;
  }
  .tpo-settings-popover-group .tpo-settings-select {
    width: 148px;
  }
}
`.trim();

function normalizeSessionLength(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return TPO_ALL_SESSION_LENGTHS.includes(raw) ? raw : DEFAULT_TPO_SETTINGS.session;
}

function normalizeSessionMode(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return TPO_SESSION_MODES.includes(raw) ? raw : DEFAULT_TPO_SETTINGS.sessionMode;
}

function normalizeBlockMinutes(value) {
  if (typeof value === 'number' && TPO_BLOCK_MINUTES.includes(value)) {
    return value;
  }
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'auto') return 'auto';
  if (raw === '1h' || raw === '60m' || raw === '60') return 60;
  if (raw === '30m' || raw === '30') return 30;
  if (raw === '15m' || raw === '15') return 15;
  if (raw === '5m' || raw === '5') return 5;
  return DEFAULT_TPO_SETTINGS.blockMinutes;
}

function normalizeRowSizeMode(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return TPO_ROW_SIZE_MODES.includes(raw) ? raw : DEFAULT_TPO_SETTINGS.rowSizeMode;
}

function normalizeRowSize(value, fallback = DEFAULT_TPO_SETTINGS.rowSize) {
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isFinite(num) && num > 0) return num;
  return fallback;
}

function normalizeTimeHHMM(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return fallback;
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

function normalizePositiveInt(value, fallback, { min = 1, max = Infinity } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

function normalizeNumberInRange(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < min || num > max) return fallback;
  return num;
}

function normalizeEnum(value, allowed, fallback) {
  const raw = String(value ?? '').trim().toLowerCase();
  return allowed.includes(raw) ? raw : fallback;
}

function normalizeBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function normalizeTableRows(value) {
  if (!Array.isArray(value)) {
    return [...DEFAULT_TPO_TABLE_ROWS];
  }
  const seen = new Set();
  const out = [];
  for (const item of value) {
    const key = String(item ?? '').trim();
    if (TPO_TABLE_ROW_KEYS.includes(key) && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function normalizeExtendedField(key, rawValue) {
  switch (key) {
    case 'customStartTime':
      return normalizeTimeHHMM(rawValue, EXTENDED_TPO_DEFAULTS.customStartTime);
    case 'customEndTime':
      return normalizeTimeHHMM(rawValue, EXTENDED_TPO_DEFAULTS.customEndTime);
    case 'rthOnly':
    case 'showIbExtension':
    case 'splitProfile':
    case 'showSinglePrints':
    case 'showPoc':
    case 'showValueArea':
    case 'showMid':
    case 'showPoorHighLow':
    case 'extendPoc':
    case 'extendVa':
    case 'dimCandles':
      return normalizeBoolean(rawValue, EXTENDED_TPO_DEFAULTS[key]);
    case 'exchangeTimezone': {
      const str = typeof rawValue === 'string' ? rawValue.trim() : '';
      return str || EXTENDED_TPO_DEFAULTS.exchangeTimezone;
    }
    case 'rowTicks':
      return normalizePositiveInt(rawValue, EXTENDED_TPO_DEFAULTS.rowTicks, { min: 1 });
    case 'rowCount':
      return normalizePositiveInt(rawValue, EXTENDED_TPO_DEFAULTS.rowCount, { min: 1 });
    case 'valueAreaPct': {
      const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      const scaled = Number.isFinite(num) && num > 0 && num <= 1
        ? Math.round(num * 100 * 1e6) / 1e6
        : num;
      return normalizeNumberInRange(scaled, EXTENDED_TPO_DEFAULTS.valueAreaPct, { min: 1, max: 100 });
    }
    case 'ibPeriods':
      return normalizePositiveInt(rawValue, EXTENDED_TPO_DEFAULTS.ibPeriods, { min: 1, max: 20 });
    case 'displayMode':
      return normalizeEnum(rawValue, TPO_DISPLAY_MODES, EXTENDED_TPO_DEFAULTS.displayMode);
    case 'profilePosition':
      return normalizeEnum(rawValue, TPO_PROFILE_POSITIONS, EXTENDED_TPO_DEFAULTS.profilePosition);
    case 'blockWidth':
      return normalizeNumberInRange(rawValue, EXTENDED_TPO_DEFAULTS.blockWidth, { min: 1, max: 40 });
    case 'colorScheme':
      return normalizeEnum(rawValue, TPO_COLOR_SCHEMES, EXTENDED_TPO_DEFAULTS.colorScheme);
    case 'tableRows':
      return normalizeTableRows(rawValue);
    default:
      return undefined;
  }
}

const EXTENDED_FIELD_ALIASES = Object.freeze({
  valueAreaPct: 'valueAreaPercent',
  ibPeriods: 'initialBalancePeriods',
  exchangeTimezone: 'timezone',
  splitProfile: 'split',
});

/**
 * Normalize raw TPO settings into a validated settings object.
 */
export function normalizeTpoSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const session = normalizeSessionLength(src.session ?? src.sessionLength);
  const sessionMode = normalizeSessionMode(src.sessionMode);
  const blockMinutes = normalizeBlockMinutes(src.blockMinutes ?? src.blockLength);
  const rowSizeMode = normalizeRowSizeMode(src.rowSizeMode);
  const rowSize = normalizeRowSize(src.rowSize, DEFAULT_TPO_SETTINGS.rowSize);

  const out = {
    session,
    sessionMode,
    blockMinutes,
    rowSizeMode,
    rowSize,
    showInitialBalance: normalizeBoolean(src.showInitialBalance, DEFAULT_TPO_SETTINGS.showInitialBalance),
    fillValueArea: normalizeBoolean(src.fillValueArea, DEFAULT_TPO_SETTINGS.fillValueArea),
    showNakedPoc: normalizeBoolean(
      src.showNakedLevels ?? src.showNakedPoc,
      DEFAULT_TPO_SETTINGS.showNakedPoc,
    ),
    showSummaryTable: normalizeBoolean(src.showSummaryTable, DEFAULT_TPO_SETTINGS.showSummaryTable),
  };

  for (const key of Object.keys(EXTENDED_TPO_DEFAULTS)) {
    const aliasKey = EXTENDED_FIELD_ALIASES[key];
    const hasAlias = Boolean(
      aliasKey && Object.prototype.propertyIsEnumerable.call(src, aliasKey) && src[aliasKey] !== undefined,
    );
    const hasCanonical = Object.prototype.propertyIsEnumerable.call(src, key) && src[key] !== undefined;
    const hasExplicit = hasAlias || hasCanonical;
    const rawValue = hasAlias ? src[aliasKey] : src[key];
    const value = hasExplicit
      ? normalizeExtendedField(key, rawValue)
      : (key === 'tableRows' ? [...DEFAULT_TPO_TABLE_ROWS] : EXTENDED_TPO_DEFAULTS[key]);
    Object.defineProperty(out, key, {
      value,
      enumerable: hasExplicit,
      writable: true,
      configurable: true,
    });
  }

  return out;
}

function cloneTpoSettings(settings) {
  return normalizeTpoSettings(settings);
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
 * Load TPO settings from storage, falling back to defaults.
 */
export function loadTpoSettings(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') {
    return cloneTpoSettings(DEFAULT_TPO_SETTINGS);
  }
  try {
    const raw = store.getItem(TPO_SETTINGS_KEY);
    if (!raw) return cloneTpoSettings(DEFAULT_TPO_SETTINGS);
    return normalizeTpoSettings(JSON.parse(raw));
  } catch {
    return cloneTpoSettings(DEFAULT_TPO_SETTINGS);
  }
}

/**
 * Normalize and persist TPO settings to storage.
 */
export function saveTpoSettings(settings, storage) {
  const normalized = normalizeTpoSettings(settings);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(TPO_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota or security errors in restricted environments.
    }
  }
  return normalized;
}

/**
 * Compute viewport-clamped fixed coordinates for the TPO detail popover so it
 * opens fully inside the viewport whether the settings bar is anchored at the
 * top or docked in the bottom status bar.
 */
export function computeTpoPopoverPosition(
  anchorRect,
  popoverSize = {},
  viewport = {},
  { preferBelow = false, margin = 8, gap = 8, maxHeightCap = 560 } = {},
) {
  const vw = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 1280;
  const vh = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 720;
  const rectTop = Number.isFinite(anchorRect?.top) ? anchorRect.top : margin;
  const rectBottom = Number.isFinite(anchorRect?.bottom) ? anchorRect.bottom : rectTop;
  const rectLeft = Number.isFinite(anchorRect?.left) ? anchorRect.left : margin;

  const rawW = Number.isFinite(popoverSize?.width) && popoverSize.width > 0 ? popoverSize.width : 480;
  const rawH = Number.isFinite(popoverSize?.height) && popoverSize.height > 0 ? popoverSize.height : 425;

  const width = Math.min(Math.max(rawW, Math.min(360, vw - margin * 2)), Math.min(560, vw - margin * 2));
  const spaceBelow = vh - rectBottom - gap - margin;
  const spaceAbove = rectTop - gap - margin;
  const minComfortH = Math.min(rawH, 220);

  const openBelow = preferBelow
    ? (spaceBelow >= minComfortH || spaceBelow >= spaceAbove)
    : (spaceAbove < minComfortH && spaceBelow > spaceAbove);

  const maxViewportH = Math.max(160, vh - margin * 2);
  let top;
  let maxHeight;
  if (openBelow) {
    const preferredTop = Math.max(margin, Math.round(rectBottom + gap));
    const availBelow = Math.floor(vh - preferredTop - margin);
    if (availBelow >= 160) {
      top = preferredTop;
      maxHeight = Math.min(maxHeightCap, availBelow);
    } else {
      maxHeight = Math.min(maxHeightCap, maxViewportH);
      const renderedH = Math.min(rawH, maxHeight);
      top = Math.max(margin, Math.round(vh - margin - renderedH));
    }
  } else {
    const availAbove = Math.floor(rectTop - gap - margin);
    if (availAbove >= 160) {
      maxHeight = Math.min(maxHeightCap, availAbove);
      const renderedH = Math.min(rawH, maxHeight);
      top = Math.max(margin, Math.round(rectTop - gap - renderedH));
    } else {
      maxHeight = Math.min(maxHeightCap, maxViewportH);
      const renderedH = Math.min(rawH, maxHeight);
      top = Math.max(margin, Math.round(vh - margin - renderedH));
    }
  }

  const maxLeft = Math.max(margin, Math.floor(vw - width - margin));
  const left = Math.max(margin, Math.min(Math.round(rectLeft), maxLeft));

  return {
    placement: openBelow ? 'bottom' : 'top',
    top,
    left,
    maxHeight,
  };
}

function makeEl(doc, tag, { className, text, attrs } = {}) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) {
        el.setAttribute(name, String(value));
      }
    }
  }
  return el;
}

function setClassState(el, className, active) {
  if (!el) return;
  if (typeof el.classList?.toggle === 'function') {
    el.classList.toggle(className, Boolean(active));
    return;
  }
  if (active && typeof el.classList?.add === 'function') {
    el.classList.add(className);
    return;
  }
  if (!active && typeof el.classList?.remove === 'function') {
    el.classList.remove(className);
    return;
  }
  const parts = String(el.className || '').split(/\s+/).filter(Boolean);
  const has = parts.includes(className);
  if (active && !has) {
    el.className = [...parts, className].join(' ');
  } else if (!active && has) {
    el.className = parts.filter((c) => c !== className).join(' ');
  }
}

function ensureStyle(doc) {
  if (!doc?.head) return null;
  let styleEl = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(STYLE_ATTR, '0');
    styleEl.textContent = TPO_SETTINGS_CSS;
    doc.head.appendChild(styleEl);
  }
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '0') + 1;
  styleEl.setAttribute(STYLE_ATTR, String(count));
  return styleEl;
}

function releaseStyle(styleEl) {
  if (!styleEl) return;
  const next = Number(styleEl.getAttribute(STYLE_ATTR) || '1') - 1;
  if (next <= 0) {
    if (typeof styleEl.remove === 'function') {
      styleEl.remove();
    } else {
      styleEl.parentNode?.removeChild?.(styleEl);
    }
  } else {
    styleEl.setAttribute(STYLE_ATTR, String(next));
  }
}

function dispatchChangeEvent(target) {
  if (!target || typeof target.dispatchEvent !== 'function') return;
  if (typeof Event === 'function') {
    target.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    target.dispatchEvent({ type: 'change', bubbles: true });
  }
}

function mountRootElement(anchorEl, root, placement) {
  const shouldInsertAfter = placement === 'after'
    || (placement !== 'append' && anchorEl?.tagName === 'BUTTON' && anchorEl.parentNode);

  if (shouldInsertAfter && anchorEl.parentNode && typeof anchorEl.parentNode.insertBefore === 'function') {
    anchorEl.parentNode.insertBefore(root, anchorEl.nextSibling ?? null);
    return;
  }
  anchorEl.appendChild(root);
}

/**
 * Flatten settings into a plain patch. Untouched extended fields (e.g. after
 * "기본값 복원") are non-enumerable and would otherwise be lost when spread.
 */
export function toTpoOptionsPatch(settings) {
  return Object.fromEntries(
    Object.getOwnPropertyNames(settings ?? {}).map((key) => [key, settings[key]]),
  );
}

/**
 * Wire the top bar "TPO 설정" button to the settings panel of `controller`.
 * The button exists only while TPO is active; the panel opens on demand.
 */
export function bindTpoSettingsButton(button, controller) {
  const panel = controller?.element ?? null;

  function isOpen() {
    return Boolean(controller?.isVisible?.() && !panel?.classList?.contains?.('is-tool-collapsed'));
  }

  function syncExpanded() {
    if (panel?.classList?.contains?.('is-tool-collapsed')) {
      controller?.closePopover?.({ returnFocus: false });
    }
    button?.setAttribute?.('aria-expanded', String(isOpen()));
  }

  function resolveVisibleAnchor() {
    if (!button) return null;
    if (!button.hidden && !button.closest?.('[hidden]')) return button;
    const doc = button.ownerDocument ?? panel?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    const moreBtn = typeof doc?.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
    return moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : button;
  }

  function positionNearButton() {
    const anchor = resolveVisibleAnchor();
    if (!anchor || !panel || !panel.style || typeof anchor.getBoundingClientRect !== 'function') return;
    const rect = anchor.getBoundingClientRect();
    if (!rect || (!Number.isFinite(rect.bottom) && !Number.isFinite(rect.left))) return;
    if ((rect.width ?? 0) === 0 && (rect.height ?? 0) === 0) return;
    panel.classList?.add?.('tpo-settings--anchored');
    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : 1280;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : 0;
    const panelW = (Number.isFinite(panel.offsetWidth) && panel.offsetWidth > 0)
      ? panel.offsetWidth
      : Math.min(440, vw - 16);
    const top = Math.max(8, Math.round(rect.bottom + 6));
    const maxLeft = Math.max(8, vw - panelW - 8);
    const left = Math.max(8, Math.min(Math.round(rect.left), maxLeft));
    panel.style.top = `${top}px`;
    panel.style.left = `${left}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    if (vh > 0) {
      panel.style.maxHeight = `${Math.max(220, vh - top - 8)}px`;
    }
    controller?.repositionPopover?.();
  }

  function open() {
    controller.show();
    // The narrow-window chrome may have folded the panel; an explicit open unfolds it.
    if (panel?.classList?.contains?.('is-tool-collapsed')) {
      panel.querySelector?.('.tv-tool-collapse-btn')?.click?.();
      panel.classList.remove('is-tool-collapsed');
    }
    panel?.setAttribute?.('data-user-toggled', '1');
    positionNearButton();
    panel?.focus?.();
  }

  function onClick() {
    if (!panel) return;
    if (isOpen()) controller.hide();
    else open();
    syncExpanded();
  }

  function onPanelClick(evt) {
    const closeTarget = evt?.target?.closest?.('.tpo-settings-close-btn')
      ?? (evt?.target?.classList?.contains?.('tpo-settings-close-btn') ? evt.target : null);
    if (closeTarget) {
      controller?.hide?.();
      syncExpanded();
      const target = resolveVisibleAnchor();
      if (target && !target.hidden && !target.closest?.('[hidden]')) {
        target.focus?.();
      }
      return;
    }
    syncExpanded();
  }

  function onResize() {
    if (isOpen()) positionNearButton();
  }

  function onDocKeyDown(evt) {
    if (evt?.key !== 'Escape' || evt.defaultPrevented || !isOpen()) return;
    if (!panel?.classList?.contains?.('tpo-settings--anchored')) return;
    const innerPop = panel.querySelector?.('.tpo-settings-popover:not([hidden])');
    if (innerPop) return;
    evt.preventDefault?.();
    evt.stopPropagation?.();
    controller.hide();
    syncExpanded();
    const target = resolveVisibleAnchor();
    if (target && !target.hidden && !target.closest?.('[hidden]')) {
      target.focus?.();
    }
  }

  const doc = button?.ownerDocument ?? panel?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  button?.addEventListener?.('click', onClick);
  // The panel's own fold/close buttons change the open state too.
  panel?.addEventListener?.('click', onPanelClick);
  doc?.addEventListener?.('keydown', onDocKeyDown);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onResize);
  }

  return {
    isOpen,
    sync(active) {
      if (!active) controller?.hide?.();
      if (button) button.hidden = !(active && panel);
      syncExpanded();
    },
  };
}

let popoverSeq = 0;

function createNoopController(initialSettings, storage) {
  let settings = initialSettings !== undefined
    ? normalizeTpoSettings(initialSettings)
    : loadTpoSettings(storage);

  return {
    element: null,
    show() {},
    hide() {},
    closePopover() {},
    repositionPopover() {},
    isVisible() { return false; },
    getSettings() { return cloneTpoSettings(settings); },
    setSettings(patch, { emit = false } = {}) {
      settings = normalizeTpoSettings({ ...settings, ...(patch || {}) });
      if (storage !== undefined) saveTpoSettings(settings, storage);
      void emit;
      return cloneTpoSettings(settings);
    },
    destroy() {},
  };
}

/**
 * Create and inject TPO settings UI controls next to `anchorEl`.
 */
export function createTpoSettingsController({
  anchorEl,
  initialSettings,
  onChange,
  sessionModeSelect,
  storage,
  placement = 'auto',
} = {}) {
  const doc = anchorEl?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!anchorEl || !doc) {
    return createNoopController(initialSettings, storage);
  }

  const styleEl = ensureStyle(doc);
  const legacySelect = sessionModeSelect !== undefined
    ? sessionModeSelect
    : (doc.getElementById?.('tpo-session-mode') ?? null);

  let settings = initialSettings !== undefined
    ? normalizeTpoSettings(initialSettings)
    : loadTpoSettings(storage);

  if (initialSettings === undefined && legacySelect) {
    const legacyMode = String(legacySelect.value ?? '').trim().toLowerCase();
    if (TPO_SESSION_MODES.includes(legacyMode)) {
      settings = normalizeTpoSettings({ ...settings, sessionMode: legacyMode });
    }
  }

  let destroyed = false;
  let syncingLegacy = false;

  const root = makeEl(doc, 'div', {
    className: 'tpo-settings',
    attrs: {
      role: 'region',
      'aria-label': 'TPO 설정',
      tabindex: '-1',
    },
  });

  const panelHead = makeEl(doc, 'div', { className: 'tpo-settings-head' });
  const panelTitle = makeEl(doc, 'span', {
    className: 'tpo-settings-head-title',
    text: 'TPO 설정',
  });
  const panelCloseBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-close-btn',
    text: '×',
    attrs: {
      type: 'button',
      'aria-label': 'TPO 설정 닫기',
      'data-action': 'close-panel',
    },
  });
  panelHead.appendChild(panelTitle);
  panelHead.appendChild(panelCloseBtn);

  const panelBody = makeEl(doc, 'div', { className: 'tpo-settings-body' });
  const group = makeEl(doc, 'div', { className: 'tpo-settings-group' });

  function createSelectField({ key, label, options, parent = group }) {
    const wrap = makeEl(doc, 'label', {
      className: 'tpo-settings-field',
      attrs: { 'data-field': key },
    });
    const title = makeEl(doc, 'span', { className: 'tpo-settings-label', text: label });
    const select = makeEl(doc, 'select', {
      className: 'tpo-settings-select',
      attrs: {
        'data-setting': key,
        'aria-label': label,
      },
    });
    for (const opt of options) {
      const optEl = makeEl(doc, 'option', {
        text: opt.label,
        attrs: { value: String(opt.value) },
      });
      optEl.value = String(opt.value);
      select.appendChild(optEl);
    }
    select.value = String(settings[key]);
    wrap.appendChild(title);
    wrap.appendChild(select);
    parent.appendChild(wrap);
    return { wrap, select };
  }

  const sessionField = createSelectField({
    key: 'session',
    label: '세션 길이',
    options: TPO_ALL_SESSION_LENGTHS.map((v) => ({
      value: v,
      label: v === 'auto' ? '자동' : (v === 'custom' ? '사용자 지정' : v),
    })),
  });

  const sessionModeField = createSelectField({
    key: 'sessionMode',
    label: '일간 기준',
    options: [
      { value: 'utc', label: 'UTC' },
      { value: 'kst', label: 'KST' },
      { value: 'exchange', label: '거래소' },
    ],
  });

  const blockField = createSelectField({
    key: 'blockMinutes',
    label: '블록 길이',
    options: BLOCK_OPTION_LABELS,
  });

  const rowSizeField = createSelectField({
    key: 'rowSizeMode',
    label: '행 크기',
    options: [
      { value: 'auto', label: '자동' },
      { value: 'ticks', label: '틱 수' },
      { value: 'rows', label: '행 개수' },
      { value: 'manual', label: '수동' },
    ],
  });

  const rowSizeInput = makeEl(doc, 'input', {
    className: 'tpo-settings-number',
    attrs: {
      type: 'number',
      min: '0.0001',
      step: 'any',
      value: String(settings.rowSize),
      'data-setting': 'rowSize',
      'aria-label': '행 크기 숫자 입력',
    },
  });
  rowSizeInput.value = String(settings.rowSize);
  rowSizeField.wrap.appendChild(rowSizeInput);

  const togglesWrap = makeEl(doc, 'div', { className: 'tpo-settings-toggles' });

  function createToggle({ key, label, parent = togglesWrap }) {
    const wrap = makeEl(doc, 'label', { className: 'tpo-settings-check' });
    const input = makeEl(doc, 'input', {
      attrs: {
        type: 'checkbox',
        'data-setting': key,
        'aria-label': label,
      },
    });
    input.checked = Boolean(settings[key]);
    const textEl = makeEl(doc, 'span', { text: label });
    wrap.appendChild(input);
    wrap.appendChild(textEl);
    parent.appendChild(wrap);
    return { key, input };
  }

  const toggleControls = [
    createToggle({ key: 'showInitialBalance', label: 'IB 표시' }),
    createToggle({ key: 'fillValueArea', label: '값영역(VA) 음영' }),
    createToggle({ key: 'showNakedPoc', label: '미테스트 POC' }),
    createToggle({ key: 'showSummaryTable', label: '하단 집계표' }),
  ];

  const popoverId = `tpo-settings-popover-${++popoverSeq}`;
  const detailBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-detail-btn',
    text: '세부 설정',
    attrs: {
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': popoverId,
    },
  });

  const popover = makeEl(doc, 'div', {
    className: 'tpo-settings-popover',
    attrs: {
      id: popoverId,
      role: 'region',
      'aria-label': 'TPO 세부 설정',
      tabindex: '-1',
    },
  });
  popover.hidden = true;

  const popoverHead = makeEl(doc, 'div', { className: 'tpo-settings-popover-head' });
  const popoverHeading = makeEl(doc, 'span', {
    className: 'tpo-settings-popover-heading',
    text: 'TPO 세부 설정',
  });
  const popoverCloseBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-popover-close',
    text: '×',
    attrs: {
      type: 'button',
      'aria-label': 'TPO 세부 설정 닫기',
      'data-action': 'close-popover',
    },
  });
  popoverHead.appendChild(popoverHeading);
  popoverHead.appendChild(popoverCloseBtn);
  popover.appendChild(popoverHead);

  const popoverBody = makeEl(doc, 'div', { className: 'tpo-settings-popover-body' });
  popover.appendChild(popoverBody);

  function createPopoverGroup(title) {
    const grp = makeEl(doc, 'div', { className: 'tpo-settings-popover-group' });
    const heading = makeEl(doc, 'div', { className: 'tpo-settings-popover-title', text: title });
    grp.appendChild(heading);
    popoverBody.appendChild(grp);
    return grp;
  }

  function createInputField({ key, label, type = 'number', className = 'tpo-settings-number', attrs = {}, parent }) {
    const wrap = makeEl(doc, 'label', {
      className: 'tpo-settings-field',
      attrs: { 'data-field': key },
    });
    const title = makeEl(doc, 'span', { className: 'tpo-settings-label', text: label });
    const input = makeEl(doc, 'input', {
      className,
      attrs: {
        type,
        value: String(settings[key]),
        'data-setting': key,
        'aria-label': label,
        ...attrs,
      },
    });
    input.value = String(settings[key]);
    wrap.appendChild(title);
    wrap.appendChild(input);
    parent.appendChild(wrap);
    return { key, wrap, input };
  }

  // Group 1: Session / Custom / RTH
  const sessionGroup = createPopoverGroup('세션 / 시간');
  const customStartField = createInputField({
    key: 'customStartTime',
    label: '시작 시간',
    type: 'time',
    className: 'tpo-settings-time',
    parent: sessionGroup,
  });
  const customEndField = createInputField({
    key: 'customEndTime',
    label: '종료 시간',
    type: 'time',
    className: 'tpo-settings-time',
    parent: sessionGroup,
  });
  const exchangeTzField = createSelectField({
    key: 'exchangeTimezone',
    label: '거래소 시간대',
    options: EXCHANGE_TIMEZONE_OPTIONS,
    parent: sessionGroup,
  });
  const rthToggle = createToggle({ key: 'rthOnly', label: '정규장(RTH)만', parent: sessionGroup });
  const customWindowHint = makeEl(doc, 'p', {
    className: 'tpo-settings-field-hint',
    text: '세션 길이를 사용자 지정으로 바꾸거나 정규장(RTH)만을 켜면 시작·종료 시간을 수정할 수 있습니다.',
    attrs: { 'data-role': 'custom-window-hint' },
  });
  sessionGroup.appendChild(customWindowHint);
  const exchangeTzHint = makeEl(doc, 'p', {
    className: 'tpo-settings-field-hint',
    text: '일간 기준을 거래소로 선택하면 지정한 거래소 시간대가 적용됩니다.',
    attrs: { 'data-role': 'exchange-tz-hint' },
  });
  sessionGroup.appendChild(exchangeTzHint);

  // Group 2: Row Size
  const rowGroup = createPopoverGroup('행 크기 세부');
  const rowTicksField = createInputField({
    key: 'rowTicks',
    label: '틱 수',
    attrs: { min: '1', step: '1' },
    parent: rowGroup,
  });
  const rowCountField = createInputField({
    key: 'rowCount',
    label: '행 개수',
    attrs: { min: '1', step: '1' },
    parent: rowGroup,
  });
  const rowSizeHint = makeEl(doc, 'p', {
    className: 'tpo-settings-field-hint',
    text: '행 크기를 틱 수 또는 행 개수로 선택하면 아래 값이 적용됩니다.',
    attrs: { 'data-role': 'row-size-hint' },
  });
  rowGroup.appendChild(rowSizeHint);

  // Group 3: VA% / IB
  const vaIbGroup = createPopoverGroup('값영역 / IB');
  const valueAreaPctField = createInputField({
    key: 'valueAreaPct',
    label: 'VA 비율(%)',
    attrs: { min: '1', max: '100', step: '1' },
    parent: vaIbGroup,
  });
  const ibPeriodsField = createInputField({
    key: 'ibPeriods',
    label: 'IB 기간(블록)',
    attrs: { min: '1', max: '20', step: '1' },
    parent: vaIbGroup,
  });
  const ibExtToggle = createToggle({ key: 'showIbExtension', label: 'IB 확장선', parent: vaIbGroup });

  // Group 4: Display
  const displayGroup = createPopoverGroup('표시 방식');
  const displayModeField = createSelectField({
    key: 'displayMode',
    label: '표시 방식',
    options: [
      { value: 'auto', label: '자동' },
      { value: 'blocks', label: '블록' },
      { value: 'letters', label: '문자' },
    ],
    parent: displayGroup,
  });
  const profilePositionField = createSelectField({
    key: 'profilePosition',
    label: '위치',
    options: [
      { value: 'left', label: '왼쪽' },
      { value: 'right', label: '오른쪽' },
    ],
    parent: displayGroup,
  });
  const blockWidthField = createInputField({
    key: 'blockWidth',
    label: '블록 너비',
    attrs: { min: '1', max: '40', step: '1' },
    parent: displayGroup,
  });
  const colorSchemeField = createSelectField({
    key: 'colorScheme',
    label: '색상 테마',
    options: [
      { value: 'gradient', label: '그라데이션' },
      { value: 'mono', label: '단색' },
      { value: 'cool', label: '쿨톤' },
      { value: 'warm', label: '웜톤' },
    ],
    parent: displayGroup,
  });

  const displayChecksWrap = makeEl(doc, 'div', { className: 'tpo-settings-popover-checks' });
  const displayToggles = [
    createToggle({ key: 'splitProfile', label: '세션 분할', parent: displayChecksWrap }),
    createToggle({ key: 'showSinglePrints', label: '싱글 프린트', parent: displayChecksWrap }),
    createToggle({ key: 'showPoc', label: 'POC 표시', parent: displayChecksWrap }),
    createToggle({ key: 'showValueArea', label: 'VA 범위', parent: displayChecksWrap }),
    createToggle({ key: 'showMid', label: '중간가(Mid)', parent: displayChecksWrap }),
    createToggle({ key: 'showPoorHighLow', label: '취약 고/저가 (Poor H/L)', parent: displayChecksWrap }),
    createToggle({ key: 'extendPoc', label: 'POC 연장선', parent: displayChecksWrap }),
    createToggle({ key: 'extendVa', label: 'VA 연장선', parent: displayChecksWrap }),
    createToggle({ key: 'dimCandles', label: '캔들 흐리게', parent: displayChecksWrap }),
  ];
  displayGroup.appendChild(displayChecksWrap);

  // Group 5: Summary Table Rows
  const tableGroup = createPopoverGroup('집계표 항목');
  const tableSummaryBar = makeEl(doc, 'div', { className: 'tpo-settings-summary-bar' });
  const tableSummaryCount = makeEl(doc, 'span', {
    className: 'tpo-settings-summary-count',
    attrs: { 'data-role': 'table-rows-count' },
  });
  const tableSummaryActions = makeEl(doc, 'div', { className: 'tpo-settings-summary-actions' });
  const tableSelectAllBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-mini-btn',
    text: '전체 선택',
    attrs: { type: 'button', 'data-action': 'table-rows-all' },
  });
  const tableClearAllBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-mini-btn',
    text: '모두 숨김',
    attrs: { type: 'button', 'data-action': 'table-rows-none' },
  });
  tableSummaryActions.appendChild(tableSelectAllBtn);
  tableSummaryActions.appendChild(tableClearAllBtn);
  tableSummaryBar.appendChild(tableSummaryCount);
  tableSummaryBar.appendChild(tableSummaryActions);
  tableGroup.appendChild(tableSummaryBar);

  const tableRowsWrap = makeEl(doc, 'div', { className: 'tpo-settings-table-rows' });
  const tableRowCheckboxes = TABLE_ROW_LABELS.map(({ key, label }) => {
    const wrap = makeEl(doc, 'label', { className: 'tpo-settings-check' });
    const input = makeEl(doc, 'input', {
      attrs: {
        type: 'checkbox',
        'data-table-row': key,
        'aria-label': `집계표 ${label}`,
      },
    });
    input.checked = settings.tableRows.includes(key);
    const textEl = makeEl(doc, 'span', { text: label });
    wrap.appendChild(input);
    wrap.appendChild(textEl);
    tableRowsWrap.appendChild(wrap);
    return { key, input };
  });
  tableGroup.appendChild(tableRowsWrap);
  const tableRowsDisabledHint = makeEl(doc, 'p', {
    className: 'tpo-settings-field-hint',
    text: '하단 집계표가 꺼져 있습니다. 기본 설정에서 하단 집계표를 켜면 선택한 항목이 표시됩니다.',
    attrs: { 'data-role': 'table-rows-hint' },
  });
  tableGroup.appendChild(tableRowsDisabledHint);
  const tableRowsEmptyHint = makeEl(doc, 'p', {
    className: 'tpo-settings-empty-hint',
    text: '표시할 집계표 항목이 없습니다. 항목을 선택하거나 전체 선택을 눌러 주세요.',
    attrs: { 'data-role': 'table-rows-empty', role: 'status' },
  });
  tableGroup.appendChild(tableRowsEmptyHint);

  const popoverFooter = makeEl(doc, 'div', { className: 'tpo-settings-popover-footer' });
  const resetBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-reset-btn',
    text: '기본값 복원',
    attrs: {
      type: 'button',
      'data-action': 'reset',
    },
  });
  const doneBtn = makeEl(doc, 'button', {
    className: 'tpo-settings-done-btn',
    text: '확인',
    attrs: {
      type: 'button',
      'data-action': 'done',
    },
  });
  popoverFooter.appendChild(resetBtn);
  popoverFooter.appendChild(doneBtn);
  popover.appendChild(popoverFooter);

  const allCheckboxes = [...toggleControls, rthToggle, ibExtToggle, ...displayToggles];
  const allPopoverSelects = [exchangeTzField, displayModeField, profilePositionField, colorSchemeField];

  panelBody.appendChild(group);
  panelBody.appendChild(togglesWrap);

  const effectiveBadgeEl = doc.createElement('span');
  effectiveBadgeEl.className = 'tpo-settings-effective';
  effectiveBadgeEl.setAttribute('data-role', 'tpo-effective-badge');
  effectiveBadgeEl.hidden = true;

  const noticeEl = doc.createElement('span');
  noticeEl.className = 'tpo-settings-notice';
  noticeEl.setAttribute('role', 'status');
  noticeEl.setAttribute('aria-live', 'polite');
  noticeEl.hidden = true;
  let externalNotice = '';
  let validationNotice = '';
  let effectiveInfo = { session: '', blockMinutes: null };

  const SESSION_MINUTES_MAP = {
    '30m': 30,
    '1h': 60,
    '2h': 120,
    '4h': 240,
    '8h': 480,
    '1d': 1440,
    '1w': 10080,
    '1m': 43200,
    custom: 1440,
  };

  function formatBlockText(val) {
    const n = Number(val);
    if (n === 60) return '1h';
    if (Number.isFinite(n) && n > 0) return `${n}m`;
    return '';
  }

  function syncEffectiveDisplay() {
    const isAutoSess = settings.session === 'auto';
    const isAutoBlk = settings.blockMinutes === 'auto';
    const effSess = effectiveInfo.session || '';
    const effBlk = formatBlockText(effectiveInfo.blockMinutes);

    const sessAutoOpt = sessionField.select.querySelector?.('option[value="auto"]')
      ?? (Array.isArray(sessionField.select.children) ? sessionField.select.children.find((c) => c.value === 'auto') : null);
    if (sessAutoOpt) {
      sessAutoOpt.textContent = isAutoSess && effSess ? `자동(${effSess})` : '자동';
    }
    const blkAutoOpt = blockField.select.querySelector?.('option[value="auto"]')
      ?? (Array.isArray(blockField.select.children) ? blockField.select.children.find((c) => c.value === 'auto') : null);
    if (blkAutoOpt) {
      blkAutoOpt.textContent = isAutoBlk && effBlk ? `자동(${effBlk})` : '자동';
    }

    if ((isAutoSess || isAutoBlk) && (effSess || effBlk)) {
      const sPart = effSess || (settings.session === 'auto' ? '?' : settings.session);
      const bPart = effBlk || (settings.blockMinutes === 'auto' ? '?' : formatBlockText(settings.blockMinutes));
      effectiveBadgeEl.textContent = `자동(${sPart}/${bPart})`;
      effectiveBadgeEl.hidden = false;
    } else {
      effectiveBadgeEl.textContent = '';
      effectiveBadgeEl.hidden = true;
    }
  }

  function syncNotice() {
    syncEffectiveDisplay();
    let msg = validationNotice || externalNotice;
    if (!msg && settings.session !== 'auto' && settings.blockMinutes !== 'auto') {
      const sessMin = SESSION_MINUTES_MAP[settings.session] ?? 240;
      if (settings.blockMinutes > sessMin) {
        const blkLabel = settings.blockMinutes === 60 ? '1h' : `${settings.blockMinutes}m`;
        msg = `블록 길이(${blkLabel})가 세션 길이(${settings.session})보다 큽니다`;
      }
    }
    noticeEl.textContent = msg;
    noticeEl.hidden = !msg;
  }

  root.appendChild(panelHead);
  root.appendChild(panelBody);
  root.appendChild(effectiveBadgeEl);
  root.appendChild(noticeEl);
  root.appendChild(detailBtn);
  root.appendChild(popover);
  mountRootElement(anchorEl, root, placement);

  if (legacySelect) {
    legacySelect.hidden = true;
    legacySelect.setAttribute?.('data-tpo-absorbed', 'true');
  }

  function syncLegacySelect({ dispatch = false } = {}) {
    if (!legacySelect) return;
    if (legacySelect.value !== settings.sessionMode) {
      legacySelect.value = settings.sessionMode;
    }
    if (dispatch) {
      syncingLegacy = true;
      try {
        dispatchChangeEvent(legacySelect);
      } finally {
        syncingLegacy = false;
      }
    }
  }

  function syncDom() {
    validationNotice = ''; // 입력 검증 안내는 다음 설정 반영 때 지운다
    sessionField.select.value = settings.session;
    const showSessionMode = ['1d', '1w', '1m', 'custom'].includes(settings.session);
    sessionModeField.wrap.hidden = !showSessionMode;
    sessionModeField.select.disabled = !showSessionMode;
    sessionModeField.select.value = settings.sessionMode;

    blockField.select.value = String(settings.blockMinutes);

    rowSizeField.select.value = settings.rowSizeMode;
    const isManualRow = settings.rowSizeMode === 'manual';
    rowSizeInput.hidden = !isManualRow;
    rowSizeInput.disabled = !isManualRow;
    rowSizeInput.value = String(settings.rowSize);

    const enableCustomWindow = settings.session === 'custom' || Boolean(settings.rthOnly);
    customStartField.input.disabled = !enableCustomWindow;
    customEndField.input.disabled = !enableCustomWindow;
    customStartField.input.value = settings.customStartTime;
    customEndField.input.value = settings.customEndTime;
    setClassState(customStartField.wrap, 'is-disabled', !enableCustomWindow);
    setClassState(customEndField.wrap, 'is-disabled', !enableCustomWindow);
    const customDisabledReason = '세션 길이를 사용자 지정으로 바꾸거나 정규장(RTH)만을 켜면 수정할 수 있습니다';
    if (!enableCustomWindow) {
      customStartField.wrap.setAttribute('title', customDisabledReason);
      customEndField.wrap.setAttribute('title', customDisabledReason);
    } else {
      customStartField.wrap.removeAttribute?.('title');
      customEndField.wrap.removeAttribute?.('title');
    }
    customWindowHint.hidden = enableCustomWindow;
    exchangeTzHint.hidden = settings.sessionMode === 'exchange';

    rowTicksField.input.value = String(settings.rowTicks);
    rowCountField.input.value = String(settings.rowCount);
    rowSizeHint.hidden = settings.rowSizeMode === 'ticks' || settings.rowSizeMode === 'rows';
    valueAreaPctField.input.value = String(settings.valueAreaPct);
    ibPeriodsField.input.value = String(settings.ibPeriods);
    blockWidthField.input.value = String(settings.blockWidth);

    for (const field of allPopoverSelects) {
      const key = field.select.getAttribute('data-setting');
      field.select.value = String(settings[key]);
    }

    for (const ctrl of allCheckboxes) {
      ctrl.input.checked = Boolean(settings[ctrl.key]);
    }

    for (const rowCtrl of tableRowCheckboxes) {
      rowCtrl.input.checked = settings.tableRows.includes(rowCtrl.key);
    }
    tableSummaryCount.textContent = `선택 ${settings.tableRows.length} / ${TABLE_ROW_LABELS.length}`;
    tableRowsDisabledHint.hidden = Boolean(settings.showSummaryTable);
    tableRowsEmptyHint.hidden = settings.tableRows.length > 0;
    syncNotice();
  }

  syncDom();
  syncLegacySelect({ dispatch: false });

  function emitChange() {
    if (storage !== undefined) {
      saveTpoSettings(settings, storage);
    }
    if (typeof onChange === 'function') {
      onChange(cloneTpoSettings(settings));
    }
  }

  const listeners = [];
  function bind(target, type, handler, capture = false) {
    if (capture) {
      target.addEventListener(type, handler, true);
      listeners.push(() => target.removeEventListener?.(type, handler, true));
    } else {
      target.addEventListener(type, handler);
      listeners.push(() => target.removeEventListener?.(type, handler));
    }
  }

  function positionPopover() {
    if (destroyed || popover.hidden || !popover.style) return;
    if (typeof root.getBoundingClientRect !== 'function') return;
    const anchorRect = root.getBoundingClientRect();
    if (!anchorRect || (!Number.isFinite(anchorRect.top) && !Number.isFinite(anchorRect.bottom))) return;
    if ((anchorRect.width ?? 0) === 0 && (anchorRect.height ?? 0) === 0) return;

    const vw = typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : 1280;
    const vh = typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : 720;

    const preferBelow = Boolean(root.classList?.contains?.('tpo-settings--anchored'));
    const naturalW = Number.isFinite(popover.offsetWidth) && popover.offsetWidth > 0 ? popover.offsetWidth : 480;
    const measuredPartsH = (Number.isFinite(popoverHead.offsetHeight) ? popoverHead.offsetHeight : 0)
      + (Number.isFinite(popoverBody.scrollHeight) ? popoverBody.scrollHeight : 0)
      + (Number.isFinite(popoverFooter.offsetHeight) ? popoverFooter.offsetHeight : 0);
    const naturalH = measuredPartsH > 0
      ? measuredPartsH + 2
      : (Number.isFinite(popover.scrollHeight) && popover.scrollHeight > 0
        ? popover.scrollHeight
        : (Number.isFinite(popover.offsetHeight) && popover.offsetHeight > 0 ? popover.offsetHeight : 425));

    const pos = computeTpoPopoverPosition(
      anchorRect,
      { width: naturalW, height: naturalH },
      { width: vw, height: vh },
      { preferBelow },
    );

    popover.style.position = 'fixed';
    popover.style.top = `${pos.top}px`;
    popover.style.bottom = 'auto';
    popover.style.left = `${pos.left}px`;
    popover.style.right = 'auto';
    popover.style.maxHeight = `${pos.maxHeight}px`;
    popover.setAttribute('data-popover-placement', pos.placement);
  }

  // 상단 버튼에 붙은 간단 설정창은 세부 설정이 열려 있는 동안 감춘다.
  // 세부 창이 간단 창의 자식이라 hidden 대신 visibility 를 쓴다.
  function setSimplePanelConcealed(concealed) {
    const on = concealed && Boolean(root.classList?.contains?.('tpo-settings--anchored'));
    if (root.style) root.style.visibility = on ? 'hidden' : '';
    if (popover.style) popover.style.visibility = on ? 'visible' : '';
  }

  function closePopover({ returnFocus = false } = {}) {
    if (popover.hidden) return;
    popover.hidden = true;
    setSimplePanelConcealed(false);
    detailBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus && typeof detailBtn.focus === 'function') {
      detailBtn.focus();
    }
  }

  bind(detailBtn, 'click', () => {
    if (destroyed) return;
    const nextOpen = Boolean(popover.hidden);
    popover.hidden = !nextOpen;
    detailBtn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) {
      positionPopover();
    }
    setSimplePanelConcealed(nextOpen);
    if (nextOpen) popover.focus?.();
  });

  bind(popoverCloseBtn, 'click', () => {
    if (destroyed) return;
    closePopover({ returnFocus: true });
  });

  bind(doneBtn, 'click', () => {
    if (destroyed) return;
    closePopover({ returnFocus: true });
  });

  bind(resetBtn, 'click', () => {
    if (destroyed) return;
    validationNotice = '';
    const prevMode = settings.sessionMode;
    settings = normalizeTpoSettings(DEFAULT_TPO_SETTINGS);
    syncDom();
    syncLegacySelect({ dispatch: false });
    emitChange();
    if (settings.sessionMode !== prevMode) {
      syncLegacySelect({ dispatch: true });
    }
  });

  bind(tableSelectAllBtn, 'click', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, tableRows: [...TPO_TABLE_ROW_KEYS] });
    syncDom();
    emitChange();
  });

  bind(tableClearAllBtn, 'click', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, tableRows: [] });
    syncDom();
    emitChange();
  });

  bind(popover, 'keydown', (evt) => {
    if (destroyed || popover.hidden) return;
    if (evt?.key === 'Escape') {
      evt.preventDefault?.();
      evt.stopPropagation?.();
      closePopover({ returnFocus: true });
    }
  });

  if (typeof doc.addEventListener === 'function') {
    bind(doc, 'keydown', (evt) => {
      if (destroyed || popover.hidden || root.hidden || root.classList?.contains?.('is-tool-collapsed')) return;
      if (evt?.key === 'Escape') {
        evt.preventDefault?.();
        evt.stopPropagation?.();
        closePopover({ returnFocus: true });
      }
    }, true);
    bind(doc, 'pointerdown', (evt) => {
      if (destroyed || popover.hidden || root.hidden || root.classList?.contains?.('is-tool-collapsed')) return;
      const target = evt?.target;
      if (target && typeof root.contains === 'function' && root.contains(target)) return;
      closePopover({ returnFocus: false });
    });
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    bind(window, 'resize', () => {
      if (!popover.hidden) positionPopover();
    });
  }

  bind(sessionField.select, 'change', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, session: sessionField.select.value });
    syncDom();
    emitChange();
  });

  bind(sessionModeField.select, 'change', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, sessionMode: sessionModeField.select.value });
    syncDom();
    syncLegacySelect({ dispatch: false });
    emitChange();
    syncLegacySelect({ dispatch: true });
  });

  bind(blockField.select, 'change', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, blockMinutes: blockField.select.value });
    syncDom();
    emitChange();
  });

  bind(rowSizeField.select, 'change', () => {
    if (destroyed) return;
    settings = normalizeTpoSettings({ ...settings, rowSizeMode: rowSizeField.select.value });
    syncDom();
    emitChange();
  });

  bind(rowSizeInput, 'change', () => {
    if (destroyed) return;
    const parsed = Number(rowSizeInput.value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      rowSizeInput.value = String(settings.rowSize);
      validationNotice = '행 크기는 0보다 큰 숫자를 입력해 주세요';
      syncNotice();
      return;
    }
    validationNotice = '';
    settings = normalizeTpoSettings({ ...settings, rowSize: parsed });
    syncDom();
    emitChange();
  });

  for (const field of allPopoverSelects) {
    const key = field.select.getAttribute('data-setting');
    bind(field.select, 'change', () => {
      if (destroyed) return;
      settings = normalizeTpoSettings({ ...settings, [key]: field.select.value });
      syncDom();
      emitChange();
    });
  }

  for (const timeField of [customStartField, customEndField]) {
    bind(timeField.input, 'change', () => {
      if (destroyed) return;
      settings = normalizeTpoSettings({ ...settings, [timeField.key]: timeField.input.value });
      syncDom();
      emitChange();
    });
  }

  for (const numField of [rowTicksField, rowCountField, valueAreaPctField, ibPeriodsField, blockWidthField]) {
    bind(numField.input, 'change', () => {
      if (destroyed) return;
      settings = normalizeTpoSettings({ ...settings, [numField.key]: numField.input.value });
      syncDom();
      emitChange();
    });
  }

  for (const ctrl of allCheckboxes) {
    bind(ctrl.input, 'change', () => {
      if (destroyed) return;
      settings = normalizeTpoSettings({ ...settings, [ctrl.key]: Boolean(ctrl.input.checked) });
      syncDom();
      emitChange();
    });
  }

  for (const rowCtrl of tableRowCheckboxes) {
    bind(rowCtrl.input, 'change', () => {
      if (destroyed) return;
      const nextRows = tableRowCheckboxes
        .filter((item) => item.input.checked)
        .map((item) => item.key);
      settings = normalizeTpoSettings({ ...settings, tableRows: nextRows });
      syncDom();
      emitChange();
    });
  }

  if (legacySelect) {
    bind(legacySelect, 'change', () => {
      if (destroyed || syncingLegacy) return;
      const nextMode = normalizeSessionMode(legacySelect.value);
      if (nextMode === settings.sessionMode) return;
      settings = normalizeTpoSettings({ ...settings, sessionMode: nextMode });
      syncDom();
      emitChange();
    });
  }

  return {
    element: root,
    setNotice(text) {
      if (destroyed) return;
      externalNotice = typeof text === 'string' ? text.trim() : '';
      syncNotice();
    },
    setEffectiveConfig(info) {
      if (destroyed) return;
      effectiveInfo = {
        session: typeof info?.session === 'string' ? info.session.trim() : '',
        blockMinutes: info?.blockMinutes ?? null,
      };
      if (typeof info?.notice === 'string') {
        externalNotice = info.notice.trim();
      }
      syncNotice();
    },
    show() {
      if (destroyed) return;
      root.hidden = false;
    },
    closePopover(opts) {
      if (destroyed) return;
      closePopover(opts);
    },
    repositionPopover() {
      if (destroyed) return;
      positionPopover();
    },
    hide() {
      if (destroyed) return;
      root.hidden = true;
      closePopover({ returnFocus: false });
    },
    isVisible() {
      return !destroyed && !root.hidden;
    },
    getSettings() {
      return cloneTpoSettings(settings);
    },
    setSettings(patch, { emit = false } = {}) {
      if (destroyed) return cloneTpoSettings(settings);
      const prevMode = settings.sessionMode;
      if (patch && typeof patch === 'object') {
        if (patch.effectiveSession !== undefined || patch.effectiveBlockMinutes !== undefined) {
          effectiveInfo = {
            session: typeof patch.effectiveSession === 'string' ? patch.effectiveSession.trim() : '',
            blockMinutes: patch.effectiveBlockMinutes ?? null,
          };
        }
        if (typeof patch.effectiveNotice === 'string') {
          externalNotice = patch.effectiveNotice.trim();
        }
      }
      settings = normalizeTpoSettings({ ...settings, ...(patch || {}) });
      syncDom();
      syncLegacySelect({ dispatch: false });
      if (storage !== undefined) {
        saveTpoSettings(settings, storage);
      }
      if (emit && typeof onChange === 'function') {
        onChange(cloneTpoSettings(settings));
      }
      if (emit && settings.sessionMode !== prevMode) {
        syncLegacySelect({ dispatch: true });
      }
      return cloneTpoSettings(settings);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const unbind of listeners) unbind();
      listeners.length = 0;
      if (typeof root.remove === 'function') {
        root.remove();
      } else {
        root.parentNode?.removeChild?.(root);
      }
      releaseStyle(styleEl);
    },
  };
}
