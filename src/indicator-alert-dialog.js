/**
 * Unified TradingView-style Alert Dialog
 *
 * Supports indicator alerts (with indicator & plot output pre-selection),
 * vertical-line time-reach alerts, and price/geometry drawing alerts.
 * Produces AlertInput objects compatible with `widget.alerts.add(...)`
 * and `feeds/alerts.mjs`.
 */

import { getIndicator } from 'openalgo-charts';
import {
  formatAlertNumber,
  localizeAlertIndicatorTitle,
  localizeAlertPlotKey,
} from './drawing-alerts.js';

const STYLE_ATTR = 'data-indicator-alert-dialog-style';

const DIALOG_CSS = `
.iad-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(8, 11, 16, 0.62);
  backdrop-filter: blur(2px);
}

.iad-dialog {
  width: min(460px, 100%);
  max-height: min(calc(100vh - 32px), 680px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 10px;
  background: var(--panel, #1e222d);
  color: var(--text, #d1d4dc);
  box-shadow: var(--shadow-pop, 0 10px 28px rgba(0, 0, 0, 0.55));
  font-family: inherit;
  font-size: 13px;
  overflow: hidden;
  box-sizing: border-box;
}

.iad-dialog *,
.iad-dialog *::before,
.iad-dialog *::after {
  box-sizing: border-box;
}

.iad-dialog [hidden] {
  display: none !important;
}

.iad-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border, #2a2e39);
  flex-shrink: 0;
}

.iad-title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-strong, var(--text, #f0f3fa));
}

.iad-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.iad-close:hover {
  background: var(--surface-hover, var(--surface, #2a2e39));
  color: var(--text-strong, var(--text, #f0f3fa));
}

.iad-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.iad-source-badge {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  font-size: 12px;
  min-width: 0;
}

.iad-source-kind {
  color: var(--accent-text, var(--accent, #5b9cf6));
  font-weight: 600;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.iad-source-meta {
  color: var(--muted, #787b86);
  font-variant-numeric: tabular-nums;
  max-width: 48%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 0;
}

.iad-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.iad-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.iad-row.iad-row--single {
  grid-template-columns: minmax(0, 1fr);
}

.iad-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted, #787b86);
}

.iad-hint {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--muted, #787b86);
}

.iad-disabled-reason {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--muted, #787b86);
}

.iad-empty {
  margin: 0;
  padding: 12px;
  border: 1px dashed var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.03));
  color: var(--muted, #787b86);
  font-size: 12px;
  line-height: 1.5;
}

.iad-input,
.iad-select,
.iad-textarea {
  width: 100%;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  color-scheme: dark;
  font-family: inherit;
  font-size: 13px;
}

.iad-input,
.iad-select {
  height: 30px;
  min-height: 30px;
  padding: 4px 8px;
}

.iad-textarea {
  min-height: 56px;
  padding: 8px;
  line-height: 1.45;
  resize: vertical;
}

:root[data-tv-theme="light"] .iad-input,
:root[data-tv-theme="light"] .iad-select,
:root[data-tv-theme="light"] .iad-textarea {
  background: var(--canvas, #ffffff);
  color-scheme: light;
}

.iad-input[aria-invalid="true"],
.iad-select[aria-invalid="true"],
.iad-textarea[aria-invalid="true"] {
  border-color: var(--ui-bad-border, var(--bad, #f23645));
}

.iad-input:focus-visible,
.iad-select:focus-visible,
.iad-textarea:focus-visible,
.iad-trigger-btn:focus-visible,
.iad-btn:focus-visible,
.iad-close:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}

.iad-input:disabled,
.iad-select:disabled,
.iad-textarea:disabled,
.iad-trigger-btn:disabled,
.iad-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.iad-triggers {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.iad-trigger-btn {
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--muted, #787b86);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: center;
  transition: border-color 0.12s ease, background-color 0.12s ease, color 0.12s ease;
}

.iad-trigger-btn:hover:not(:disabled) {
  background: var(--surface-hover, #2a2e39);
  border-color: var(--border-hover, #363a45);
  color: var(--text-strong, var(--text, #f0f3fa));
}

.iad-trigger-btn[aria-pressed="true"] {
  border-color: var(--accent, #2962ff);
  background: var(--accent-soft, var(--ui-bg-active, rgba(41, 98, 255, 0.16)));
  color: var(--accent-text, var(--text-strong, #f0f3fa));
  font-weight: 600;
}

.iad-error {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--ui-bad-subtle-border, var(--bad, #f23645));
  border-radius: 6px;
  background: var(--ui-bad-subtle-bg, rgba(251, 113, 133, 0.12));
  color: var(--ui-bad-text, var(--bad, #fb7185));
  font-size: 12px;
  line-height: 1.45;
}

.iad-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border, #2a2e39);
  flex-shrink: 0;
}

.iad-btn {
  min-height: 30px;
  padding: 4px 12px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: 6px;
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.iad-btn:hover:not(:disabled) {
  background: var(--surface-hover, #2a2e39);
  border-color: var(--border-hover, #363a45);
  color: var(--text-strong, var(--text, #f0f3fa));
}

.iad-btn-primary,
.iad-btn--primary {
  border-color: var(--accent, #2962ff);
  background: var(--accent, #2962ff);
  color: #ffffff;
  font-weight: 600;
}

.iad-btn-primary:hover:not(:disabled),
.iad-btn--primary:hover:not(:disabled) {
  border-color: var(--accent-hover, var(--accent, #1e53e5));
  background: var(--accent-hover, var(--accent, #1e53e5));
  color: #ffffff;
}

@media (max-width: 440px) {
  .iad-row {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;

export const CONDITION_OPTIONS = Object.freeze([
  { value: 'crossing', label: '교차', engine: 'crossing', needsValue: true },
  { value: 'crossingUp', label: '상향 돌파', engine: 'crossingUp', needsValue: true },
  { value: 'crossingDown', label: '하향 돌파', engine: 'crossingDown', needsValue: true },
  { value: 'greaterThan', label: '초과', engine: 'greaterThan', needsValue: true },
  { value: 'lessThan', label: '미만', engine: 'lessThan', needsValue: true },
  { value: 'enteringRange', label: '채널 진입', engine: 'enteringRange', needsValue: true, needsUpper: true },
  { value: 'leavingRange', label: '채널 이탈', engine: 'leavingRange', needsValue: true, needsUpper: true },
  { value: 'exitingRange', label: '채널 벗어남', engine: 'leavingRange', needsValue: true, needsUpper: true },
  { value: 'insideRange', label: '채널 안', engine: 'enteringRange', needsValue: true, needsUpper: true },
  { value: 'outsideRange', label: '채널 밖', engine: 'leavingRange', needsValue: true, needsUpper: true },
  { value: 'movingUp', label: '상승 이동', engine: 'crossingUp', needsValue: true, needsDelta: true },
  { value: 'movingDown', label: '하락 이동', engine: 'crossingDown', needsValue: true, needsDelta: true },
  { value: 'movingUpPct', label: '상승률 % 이동', engine: 'crossingUp', needsValue: true, needsDelta: true },
  { value: 'movingDownPct', label: '하락률 % 이동', engine: 'crossingDown', needsValue: true, needsDelta: true },
  { value: 'timeReach', label: '지정 시각 도달', engine: 'crossingUp', needsValue: false },
]);

export const TRIGGER_OPTIONS = Object.freeze([
  { value: 'once', label: '한 번만', policy: 'onTouch', repeat: 'once', cooldownSeconds: 0 },
  { value: 'perBar', label: '봉마다 한 번', policy: 'onTouch', repeat: 'everyTime', cooldownSeconds: 0 },
  { value: 'onBarClose', label: '봉 마감마다', policy: 'onBarClose', repeat: 'everyTime', cooldownSeconds: 0 },
  { value: 'perMinute', label: '분당 한 번', policy: 'onTouch', repeat: 'everyTime', cooldownSeconds: 60 },
]);

export const EXPIRATION_PRESETS = Object.freeze([
  { value: 'none', label: '만료 없음', seconds: null },
  { value: '1h', label: '1시간 후', seconds: 3600 },
  { value: '1d', label: '1일 후', seconds: 86400 },
  { value: '1w', label: '1주 후', seconds: 604800 },
  { value: '1m', label: '30일 후', seconds: 2592000 },
  { value: 'custom', label: '직접 지정', seconds: null },
]);

const CONDITION_BY_VALUE = new Map(CONDITION_OPTIONS.map((c) => [c.value, c]));
const TRIGGER_BY_VALUE = new Map(TRIGGER_OPTIONS.map((t) => [t.value, t]));
const EXPIRY_BY_VALUE = new Map(EXPIRATION_PRESETS.map((e) => [e.value, e]));

const DRAWING_PRICE_CONDITIONS = new Set([
  'crossing',
  'crossingUp',
  'crossingDown',
  'greaterThan',
  'lessThan',
  'enteringRange',
  'leavingRange',
  'exitingRange',
  'insideRange',
  'outsideRange',
]);

let dialogCounter = 0;

function ensureStyle(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  if (doc.querySelector?.(`style[${STYLE_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, 'true');
  style.textContent = DIALOG_CSS;
  const target = doc.head || doc.body || doc.documentElement;
  target?.appendChild?.(style);
}

function createEl(doc, tag, className, text, attrs) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = String(text);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
  }
  return el;
}

function extractLastFiniteNumber(series) {
  if (!Array.isArray(series)) return undefined;
  for (let i = series.length - 1; i >= 0; i--) {
    const item = series[i];
    const num = typeof item === 'number'
      ? item
      : (item && typeof item === 'object' ? (item.value ?? item.close) : undefined);
    if (typeof num === 'number' && Number.isFinite(num)) return num;
  }
  return undefined;
}

function extractPlotsFromIndicatorInstance(inst) {
  const plots = [];
  const seen = new Set();
  const valuesMap = typeof inst?.values === 'function' ? inst.values() : undefined;

  const pushPlot = (key, title, lastValue) => {
    if (typeof key !== 'string' || !key.trim() || seen.has(key)) return;
    seen.add(key);
    let resolvedLast = typeof lastValue === 'number' && Number.isFinite(lastValue) ? lastValue : undefined;
    if (resolvedLast === undefined && valuesMap) {
      const series = valuesMap instanceof Map ? valuesMap.get(key) : valuesMap[key];
      resolvedLast = extractLastFiniteNumber(series);
    }
    plots.push({
      key,
      title: localizeAlertPlotKey(key, (typeof title === 'string' && title.trim()) ? title.trim() : ''),
      lastValue: resolvedLast,
    });
  };

  let descriptor = null;
  if (inst?.indicatorId && typeof getIndicator === 'function') {
    try {
      descriptor = getIndicator(inst.indicatorId);
    } catch {
      descriptor = null;
    }
  }
  if (Array.isArray(descriptor?.plots)) {
    for (const plot of descriptor.plots) {
      if (typeof plot === 'string') pushPlot(plot, plot);
      else if (plot && typeof plot === 'object') pushPlot(plot.key ?? plot.id, plot.title ?? plot.name ?? plot.key);
    }
  }

  const rawPlots = typeof inst?.plots === 'function' ? inst.plots() : inst?.plots;
  if (Array.isArray(rawPlots)) {
    for (const p of rawPlots) {
      if (typeof p === 'string') pushPlot(p, p);
      else if (p && typeof p === 'object') {
        const key = p.key ?? p.id ?? p.plotKey;
        const lv = typeof p.lastValue === 'number' ? p.lastValue : extractLastFiniteNumber(p.values ?? p.data);
        pushPlot(key, p.title ?? p.name ?? key, lv);
      }
    }
  } else if (rawPlots instanceof Map) {
    for (const [k, v] of rawPlots.entries()) pushPlot(k, k, extractLastFiniteNumber(v));
  } else if (rawPlots && typeof rawPlots === 'object') {
    for (const [k, v] of Object.entries(rawPlots)) pushPlot(k, k, extractLastFiniteNumber(v));
  }

  if (Array.isArray(inst?.plotKeys)) {
    for (const k of inst.plotKeys) pushPlot(k, k);
  }

  if (valuesMap instanceof Map) {
    for (const [k, v] of valuesMap.entries()) pushPlot(k, k, extractLastFiniteNumber(v));
  } else if (valuesMap && typeof valuesMap === 'object') {
    for (const [k, v] of Object.entries(valuesMap)) pushPlot(k, k, extractLastFiniteNumber(v));
  }

  return plots;
}

/**
 * Resolve available chart indicators and their plot outputs for pre-selection.
 */
export function resolveIndicatorChoices(widget, source) {
  const choices = [];
  const byId = new Map();
  const rawIndicators = typeof widget?.chart?.indicators === 'function'
    ? (widget.chart.indicators() ?? [])
    : [];

  for (const inst of rawIndicators) {
    if (!inst || typeof inst.id !== 'string' || !inst.id) continue;
    let descriptorName;
    if (inst.indicatorId && typeof getIndicator === 'function') {
      try {
        descriptorName = getIndicator(inst.indicatorId)?.name;
      } catch {
        descriptorName = undefined;
      }
    }
    const entry = {
      instanceId: inst.id,
      indicatorId: inst.indicatorId,
      title: localizeAlertIndicatorTitle(inst.indicatorId, inst.name || inst.title || descriptorName || inst.indicatorId || inst.id),
      plots: extractPlotsFromIndicatorInstance(inst),
    };
    choices.push(entry);
    byId.set(entry.instanceId, entry);
  }

  if (source?.kind === 'indicator' && source.instanceId) {
    let target = byId.get(source.instanceId);
    if (!target) {
      target = {
        instanceId: source.instanceId,
        indicatorId: source.indicatorId,
        title: localizeAlertIndicatorTitle(source.indicatorId, source.title) || localizeAlertPlotKey(source.plotKey, source.plotTitle || '') || source.instanceId,
        plots: [],
      };
      choices.unshift(target);
      byId.set(target.instanceId, target);
    } else if (source.title && target.title === target.instanceId) {
      target.title = source.title;
    }
    if (source.plotKey && !target.plots.some((p) => p.key === source.plotKey)) {
      target.plots.unshift({
        key: source.plotKey,
        title: localizeAlertPlotKey(source.plotKey, source.plotTitle || ''),
        lastValue: Number.isFinite(Number(source.value)) ? Number(source.value) : undefined,
      });
    } else if (source.plotKey && Number.isFinite(Number(source.value))) {
      const existing = target.plots.find((p) => p.key === source.plotKey);
      if (existing && existing.lastValue === undefined) {
        existing.lastValue = Number(source.value);
      }
    }
  }

  return choices;
}

/**
 * Return the list of condition descriptors relevant to the given source.
 */
export function getConditionsForSource(source, customConditions) {
  let base;
  if (source?.kind === 'drawing' && source?.tool === 'vertical-line') {
    base = CONDITION_OPTIONS.filter((c) => c.value === 'timeReach');
  } else if (source?.kind === 'drawing') {
    base = CONDITION_OPTIONS.filter((c) => DRAWING_PRICE_CONDITIONS.has(c.value));
  } else {
    base = CONDITION_OPTIONS.filter((c) => c.value !== 'timeReach');
  }

  if (Array.isArray(customConditions) && customConditions.length > 0) {
    const allowed = new Set(customConditions);
    const filtered = base.filter((c) => allowed.has(c.value));
    if (filtered.length > 0) return filtered;
  }
  return base;
}

/**
 * Map UI condition name to an openalgo-charts / feeds/alerts.mjs AlertCondition.
 */
export function mapConditionToEngine(condition) {
  return CONDITION_BY_VALUE.get(condition)?.engine ?? 'crossingUp';
}

/**
 * Map trigger preset to `{ policy, repeat, cooldownSeconds }`.
 */
export function mapTriggerToAlertFields(trigger) {
  const found = TRIGGER_BY_VALUE.get(trigger) ?? TRIGGER_BY_VALUE.get('once');
  return {
    policy: found.policy,
    repeat: found.repeat,
    cooldownSeconds: found.cooldownSeconds,
  };
}

/**
 * Resolve expiration preset or custom datetime value into UTC seconds (or undefined).
 */
const BARE_ISO_LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/;

export function resolveExpiresAt(preset, customValue, nowSec = Math.floor(Date.now() / 1000)) {
  if (preset === 'none' || !preset) return undefined;
  if (preset === 'custom') {
    if (typeof customValue === 'number' && Number.isFinite(customValue)) {
      return Math.floor(customValue);
    }
    if (typeof customValue === 'string' && customValue.trim()) {
      const trimmed = customValue.trim();
      const ms = Date.parse(trimmed);
      if (Number.isFinite(ms)) {
        const localSec = Math.floor(ms / 1000);
        // Handle UTC-derived bare ISO strings (e.g. Date.toISOString().slice(0, 16))
        // in east-of-UTC timezones where local interpretation shifts into the past.
        if (localSec <= nowSec && BARE_ISO_LOCAL_RE.test(trimmed)) {
          const utcMs = Date.parse(`${trimmed}Z`);
          if (Number.isFinite(utcMs)) {
            const utcSec = Math.floor(utcMs / 1000);
            const tzOffsetSec = Math.abs(new Date(utcMs).getTimezoneOffset()) * 60;
            if (utcSec > nowSec && tzOffsetSec > 0 && (utcSec - localSec) <= tzOffsetSec) {
              return utcSec;
            }
          }
        }
        return localSec;
      }
    }
    return undefined;
  }
  const entry = EXPIRY_BY_VALUE.get(preset);
  if (entry && Number.isFinite(entry.seconds)) {
    return nowSec + entry.seconds;
  }
  return undefined;
}

function formatUtcSeconds(sec) {
  if (!Number.isFinite(sec)) return '시각 미지정';
  try {
    return new Date(sec * 1000).toLocaleString('ko-KR', { hour12: false });
  } catch {
    return String(sec);
  }
}

function toDatetimeLocalValue(sec) {
  if (!Number.isFinite(sec)) return '';
  const d = new Date(sec * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const IAD_DRAWING_TOOL_KO = Object.freeze({
  'trend-line': '추세선',
  ray: '레이',
  'extended-line': '연장선',
  'horizontal-line': '수평선',
  'horizontal-ray': '수평 레이',
  'parallel-channel': '평행 채널',
  'vertical-line': '수직선',
  'fib-retracement': '피보나치 되돌림',
  'fib-extension': '피보나치 확장',
  'fib-channel': '피보나치 채널',
  'disjoint-channel': '비평행 채널',
  'flat-top-bottom': '플랫 채널',
  'fib-extension-two-point': '2점 피보나치 확장',
});

const IAD_LEVEL_KO = Object.freeze({
  Line: '선',
  line: '선',
  Upper: '상단선',
  Lower: '하단선',
  Middle: '중심선',
  Top: '상단',
  Bottom: '하단',
  Center: '중심선',
});

function localizeIadLevel(title) {
  if (typeof title !== 'string' || !title) return title;
  return IAD_LEVEL_KO[title.trim()] ?? title;
}

function defaultTitleFor(source, conditionValue, symbol) {
  const rawCond = (CONDITION_BY_VALUE.get(conditionValue)?.label ?? conditionValue).split(' (')[0];
  const condLabel = conditionValue === 'crossing' ? '돌파' : rawCond;
  const sym = typeof symbol === 'string' && symbol.trim() ? symbol.trim() : '';
  const withSymbol = (base, suffix) => {
    const parts = [];
    if (sym && !String(base).includes(sym)) parts.push(sym);
    if (base) parts.push(base);
    if (suffix) parts.push(suffix);
    return parts.join(' ');
  };
  if (source?.kind === 'drawing') {
    if (source.tool === 'vertical-line') return source.title || withSymbol('수직선', '시각 도달');
    const base = source.title || IAD_DRAWING_TOOL_KO[source.tool] || source.tool || '작도';
    return withSymbol(base, condLabel);
  }
  if (source?.kind === 'indicator') {
    const base = source.title || source.plotKey || source.instanceId || '지표';
    return withSymbol(base, condLabel);
  }
  const base = source?.title || '가격';
  return withSymbol(base, condLabel);
}

class AlertFieldError extends Error {
  constructor(message, field) {
    super(message);
    this.field = field;
  }
}

function setClassFlag(el, cls, active) {
  if (!el) return;
  const current = String(el.className || '').split(/\s+/).filter(Boolean);
  const next = active
    ? (current.includes(cls) ? current : [...current, cls])
    : current.filter((c) => c !== cls);
  el.className = next.join(' ');
}

function collectFocusableElements(root) {
  const out = [];
  const visit = (node) => {
    if (!node || node.hidden) return;
    const tag = String(node.tagName || '').toUpperCase();
    if ((tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') && !node.disabled) {
      out.push(node);
    }
    for (const child of node.children ?? []) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

/**
 * Build a normalized AlertInput object compatible with openalgo-charts & feeds/alerts.mjs.
 */
export function buildAlertInput(formState, source) {
  const uiCondition = formState.condition || (source?.tool === 'vertical-line' ? 'timeReach' : 'crossing');
  const engineCondition = mapConditionToEngine(uiCondition);
  const trigger = formState.trigger || 'once';
  const { policy, repeat, cooldownSeconds } = mapTriggerToAlertFields(trigger);
  const condMeta = CONDITION_BY_VALUE.get(uiCondition);

  let normalizedSource;
  if (source?.kind === 'indicator') {
    const instanceId = formState.instanceId ?? source.instanceId;
    const plotKey = formState.plotKey ?? source.plotKey;
    if (typeof instanceId !== 'string' || !instanceId.trim() || typeof plotKey !== 'string' || !plotKey.trim()) {
      throw new AlertFieldError('알림을 설정할 지표와 출력선을 선택하세요.', !instanceId?.trim?.() ? 'indicator' : 'plot');
    }
    const rawValue = formState.value;
    const value = rawValue === '' || rawValue === null || rawValue === undefined ? NaN : Number(rawValue);
    if (!Number.isFinite(value)) {
      throw new AlertFieldError(condMeta?.needsUpper ? '범위 하한 값을 숫자로 입력하세요.' : '기준 값을 숫자로 입력하세요.', 'value');
    }
    normalizedSource = {
      kind: 'indicator',
      instanceId,
      plotKey,
      value,
    };
    if (condMeta?.needsUpper) {
      const rawUpper = formState.upperValue;
      const upperValue = rawUpper === '' || rawUpper === null || rawUpper === undefined ? NaN : Number(rawUpper);
      if (!Number.isFinite(upperValue)) {
        throw new AlertFieldError('범위 상한 값을 숫자로 입력하세요.', 'upper');
      }
      if (upperValue < value) {
        throw new AlertFieldError('상한 값은 하한 값보다 크거나 같아야 합니다.', 'upper');
      }
      normalizedSource.upperValue = upperValue;
    }
  } else if (source?.kind === 'drawing') {
    normalizedSource = {
      kind: 'drawing',
      drawingId: source.drawingId,
    };
    const level = formState.level ?? source.level;
    if (level) normalizedSource.level = level;
    if (source.input) normalizedSource.input = source.input;
  } else {
    const rawPrice = formState.value;
    const price = rawPrice === '' || rawPrice === null || rawPrice === undefined ? NaN : Number(rawPrice);
    if (!Number.isFinite(price)) {
      throw new AlertFieldError(condMeta?.needsUpper ? '범위 하한 가격을 숫자로 입력하세요.' : '기준 가격을 숫자로 입력하세요.', 'value');
    }
    normalizedSource = { kind: 'price', price };
    if (condMeta?.needsUpper) {
      const rawUpper = formState.upperValue;
      const upperPrice = rawUpper === '' || rawUpper === null || rawUpper === undefined ? NaN : Number(rawUpper);
      if (!Number.isFinite(upperPrice)) {
        throw new AlertFieldError('범위 상한 가격을 숫자로 입력하세요.', 'upper');
      }
      if (upperPrice < price) {
        throw new AlertFieldError('상한 가격은 하한 가격보다 크거나 같아야 합니다.', 'upper');
      }
      normalizedSource.upperPrice = upperPrice;
    }
  }

  let validatedDelta;
  if (condMeta?.needsDelta) {
    const rawDelta = formState.delta;
    const delta = rawDelta === '' || rawDelta === null || rawDelta === undefined ? NaN : Number(rawDelta);
    if (!Number.isFinite(delta) || delta <= 0) {
      throw new AlertFieldError(
        uiCondition.endsWith('Pct') ? '변동률(%)은 0보다 큰 숫자로 입력하세요.' : '변동폭은 0보다 큰 숫자로 입력하세요.',
        'delta'
      );
    }
    validatedDelta = delta;
  }

  const effectiveSource = source?.kind === 'indicator'
    ? { ...source, instanceId: normalizedSource.instanceId, plotKey: normalizedSource.plotKey }
    : source;
  const title = (formState.title ?? '').trim() || defaultTitleFor(effectiveSource, uiCondition, formState.symbol ?? source?.symbol);
  const message = (formState.message ?? '').trim() || undefined;
  const expiresAt = formState.expiresAt;

  const payload = {
    trigger,
    uiCondition,
  };
  if (source?.kind === 'drawing' && source.tool === 'vertical-line') {
    const targetTime = source.time ?? source.points?.[0]?.time;
    if (Number.isFinite(targetTime)) payload.targetTime = targetTime;
  }
  if (validatedDelta !== undefined) {
    payload.delta = validatedDelta;
  }

  const alertInput = {
    source: normalizedSource,
    condition: engineCondition,
    policy,
    repeat,
    cooldownSeconds,
    title,
    payload,
  };
  if (formState.alertId) alertInput.id = formState.alertId;
  if (message !== undefined) alertInput.message = message;
  if (Number.isFinite(expiresAt)) alertInput.expiresAt = expiresAt;

  return alertInput;
}

function enrichSourceFromWidget(source, widget) {
  if (!source) return source;
  if (source.kind === 'drawing' && widget?.draw?.get) {
    const drawing = widget.draw.get(source.drawingId);
    if (!drawing) return source;
    return {
      ...source,
      tool: source.tool ?? drawing.tool,
      points: source.points ?? drawing.points,
      time: source.time ?? drawing.points?.[0]?.time,
      price: source.price ?? drawing.points?.[0]?.price,
    };
  }
  if (source.kind === 'indicator') {
    const choices = resolveIndicatorChoices(widget, source);
    const matched = choices.find((c) => c.instanceId === source.instanceId) ?? choices[0];
    if (!matched) return source;
    const matchedPlot = matched.plots.find((p) => p.key === source.plotKey) ?? matched.plots[0];
    return {
      ...source,
      instanceId: source.instanceId || matched.instanceId,
      plotKey: source.plotKey || matchedPlot?.key,
      title: source.title || matched.title,
      value: Number.isFinite(Number(source.value)) ? Number(source.value) : matchedPlot?.lastValue,
    };
  }
  return source;
}

/**
 * Mount the unified TradingView-style alert dialog.
 */
export function mountIndicatorAlertDialog(options = {}) {
  const {
    widget,
    alertId,
    initialValues = {},
    conditions: customConditions,
    autoSave = true,
    onSave,
    onClose,
    doc = globalThis.document,
    container,
  } = options;

  let activeSource = enrichSourceFromWidget(options.source ?? { kind: 'price', price: 0 }, widget);
  const indicatorChoices = activeSource.kind === 'indicator'
    ? resolveIndicatorChoices(widget, activeSource)
    : [];
  const availableConditions = getConditionsForSource(activeSource, customConditions);

  const initialCondition =
    initialValues.condition && availableConditions.some((c) => c.value === initialValues.condition)
      ? initialValues.condition
      : availableConditions[0]?.value ?? 'crossing';

  const initialValue =
    initialValues.value ??
    (activeSource.kind === 'indicator' ? activeSource.value : activeSource.kind === 'price' ? activeSource.price : activeSource.price ?? 0) ??
    0;
  const initialUpperValue =
    initialValues.upperValue ??
    (activeSource.kind === 'indicator' ? activeSource.upperValue : activeSource.upperPrice) ??
    initialValue;
  const initialTrigger = initialValues.trigger && TRIGGER_BY_VALUE.has(initialValues.trigger)
    ? initialValues.trigger
    : 'once';
  const initialMessage = initialValues.message ?? '';
  const activeSymbol = widget?.symbol?.() ?? activeSource.symbol ?? '';
  const initialTitle = initialValues.title ?? defaultTitleFor(activeSource, initialCondition, activeSymbol);

  let initialExpiryPreset = 'none';
  let initialCustomExpiry = '';
  if (Number.isFinite(initialValues.expiresAt)) {
    initialExpiryPreset = 'custom';
    initialCustomExpiry = toDatetimeLocalValue(initialValues.expiresAt);
  } else if (typeof initialValues.expiresAt === 'string' && initialValues.expiresAt.trim()) {
    initialExpiryPreset = 'custom';
    initialCustomExpiry = initialValues.expiresAt.trim();
  }

  const fallbackState = {
    alertId,
    instanceId: activeSource.instanceId,
    plotKey: activeSource.plotKey,
    condition: initialCondition,
    value: initialValue,
    upperValue: initialUpperValue,
    delta: initialValues.delta ?? 1,
    level: activeSource.level,
    trigger: initialTrigger,
    expiresAt: resolveExpiresAt(initialExpiryPreset, initialCustomExpiry),
    title: initialTitle,
    message: initialMessage,
  };

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      element: null,
      getValues: () => buildAlertInput(fallbackState, activeSource),
      close() {},
      destroy() {},
    };
  }

  const mountTarget = container || doc.body || doc.documentElement;
  if (!mountTarget || typeof mountTarget.appendChild !== 'function') {
    return {
      element: null,
      getValues: () => buildAlertInput(fallbackState, activeSource),
      close() {},
      destroy() {},
    };
  }

  ensureStyle(doc);

  const previouslyFocused = doc.activeElement || null;
  const titleId = `iad-dialog-title-${++dialogCounter}`;

  const backdrop = createEl(doc, 'div', 'iad-backdrop');
  const dialog = createEl(doc, 'div', 'iad-dialog', undefined, {
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    tabindex: '-1',
  });

  // Header
  const header = createEl(doc, 'div', 'iad-header');
  const headerTitle = createEl(
    doc,
    'h2',
    'iad-title',
    alertId ? '알림 수정' : '알림 만들기',
    { id: titleId }
  );
  const closeBtn = createEl(doc, 'button', 'iad-close', '×', {
    type: 'button',
    'aria-label': '닫기',
  });
  header.appendChild(headerTitle);
  header.appendChild(closeBtn);

  // Body
  const body = createEl(doc, 'div', 'iad-body');

  // Source badge
  const sourceBadge = createEl(doc, 'div', 'iad-source-badge');
  const sourceKindEl = createEl(doc, 'span', 'iad-source-kind', '');
  const sourceMetaEl = createEl(doc, 'span', 'iad-source-meta', '');
  sourceBadge.appendChild(sourceKindEl);
  sourceBadge.appendChild(sourceMetaEl);
  body.appendChild(sourceBadge);

  function updateSourceBadge() {
    sourceKindEl.textContent =
      activeSource.kind === 'indicator'
        ? `지표: ${localizeAlertIndicatorTitle(activeSource.indicatorId, activeSource.title) || localizeAlertPlotKey(activeSource.plotKey, activeSource.plotTitle || '') || activeSource.instanceId}`
        : activeSource.kind === 'drawing'
          ? activeSource.tool === 'vertical-line'
            ? '수직선 (시간 알림)'
            : `작도: ${activeSource.title || IAD_DRAWING_TOOL_KO[activeSource.tool] || activeSource.tool || activeSource.drawingId}`
          : `가격: ${activeSource.title || '현재가'}`;
    sourceMetaEl.textContent =
      activeSource.kind === 'drawing' && activeSource.tool === 'vertical-line'
        ? formatUtcSeconds(activeSource.time ?? activeSource.points?.[0]?.time)
        : activeSource.kind === 'indicator'
          ? localizeAlertPlotKey(activeSource.plotKey ?? '', activeSource.plotTitle ?? '')
          : '';
  }
  updateSourceBadge();

  // Indicator & Plot output selectors (pre-selected from "더보기 → 알림 추가...")
  let indicatorSelect = null;
  let plotSelect = null;
  let indicatorEmptyBox = null;
  let plotDisabledNote = null;
  if (activeSource.kind === 'indicator' && indicatorChoices.length > 0) {
    const indRow = createEl(doc, 'div', 'iad-row');

    const indField = createEl(doc, 'div', 'iad-field');
    const indLabel = createEl(doc, 'label', 'iad-label', '지표', { for: `${titleId}-indicator` });
    indicatorSelect = createEl(doc, 'select', 'iad-select', undefined, {
      id: `${titleId}-indicator`,
      'data-iad-indicator': 'true',
    });
    for (const ch of indicatorChoices) {
      const optEl = createEl(doc, 'option', undefined, ch.title, { value: ch.instanceId });
      if (ch.instanceId === activeSource.instanceId) optEl.selected = true;
      indicatorSelect.appendChild(optEl);
    }
    indicatorSelect.value = activeSource.instanceId || indicatorChoices[0].instanceId;
    indField.appendChild(indLabel);
    indField.appendChild(indicatorSelect);

    const plotField = createEl(doc, 'div', 'iad-field');
    const plotLabel = createEl(doc, 'label', 'iad-label', '출력선', { for: `${titleId}-plot` });
    plotSelect = createEl(doc, 'select', 'iad-select', undefined, {
      id: `${titleId}-plot`,
      'data-iad-plot': 'true',
    });
    plotField.appendChild(plotLabel);
    plotField.appendChild(plotSelect);

    indRow.appendChild(indField);
    indRow.appendChild(plotField);
    body.appendChild(indRow);

    plotDisabledNote = createEl(
      doc,
      'p',
      'iad-disabled-reason',
      '선택한 지표에 알림을 걸 수 있는 출력선이 없습니다. 다른 지표를 선택하세요.',
      { 'data-iad-plot-empty': 'true' }
    );
    plotDisabledNote.hidden = true;
    body.appendChild(plotDisabledNote);
  } else if (activeSource.kind === 'indicator') {
    indicatorEmptyBox = createEl(
      doc,
      'p',
      'iad-empty',
      '차트에 추가된 지표가 없습니다. 차트에 지표를 먼저 추가한 뒤 지표 범례의 "더보기 → 알림 추가"에서 열어 주세요.',
      { 'data-iad-indicator-empty': 'true' }
    );
    body.appendChild(indicatorEmptyBox);
  }

  function populatePlotSelect(instanceId, preferredPlotKey) {
    if (!plotSelect) return null;
    while (plotSelect.children.length > 0) {
      plotSelect.removeChild(plotSelect.children[plotSelect.children.length - 1]);
    }
    const choice = indicatorChoices.find((c) => c.instanceId === instanceId) ?? indicatorChoices[0];
    const plots = choice?.plots ?? [];
    if (plots.length === 0) {
      const emptyOpt = createEl(doc, 'option', undefined, '출력선 없음', { value: '' });
      emptyOpt.disabled = true;
      emptyOpt.selected = true;
      plotSelect.appendChild(emptyOpt);
      plotSelect.value = '';
      plotSelect.disabled = true;
      plotSelect.setAttribute('aria-disabled', 'true');
      return null;
    }
    plotSelect.disabled = false;
    plotSelect.removeAttribute?.('aria-disabled');
    const targetKey = (preferredPlotKey && plots.some((p) => p.key === preferredPlotKey))
      ? preferredPlotKey
      : (plots[0]?.key ?? preferredPlotKey ?? '');
    for (const p of plots) {
      const optEl = createEl(doc, 'option', undefined, p.title || p.key, { value: p.key });
      if (p.key === targetKey) optEl.selected = true;
      plotSelect.appendChild(optEl);
    }
    plotSelect.value = targetKey;
    return plots.find((p) => p.key === targetKey) ?? null;
  }

  if (indicatorSelect && plotSelect) {
    populatePlotSelect(indicatorSelect.value, activeSource.plotKey);
  }

  // Condition select
  const condField = createEl(doc, 'div', 'iad-field');
  const condLabel = createEl(doc, 'label', 'iad-label', '조건', { for: `${titleId}-cond` });
  const condSelect = createEl(doc, 'select', 'iad-select', undefined, {
    id: `${titleId}-cond`,
    'data-iad-condition': 'true',
  });
  for (const opt of availableConditions) {
    const optEl = createEl(doc, 'option', undefined, opt.label, { value: opt.value });
    if (opt.value === initialCondition) optEl.selected = true;
    condSelect.appendChild(optEl);
  }
  condSelect.value = initialCondition;
  condField.appendChild(condLabel);
  condField.appendChild(condSelect);
  if (availableConditions.length <= 1) {
    condSelect.disabled = true;
    condSelect.setAttribute('aria-disabled', 'true');
    const condReason = createEl(
      doc,
      'p',
      'iad-disabled-reason',
      activeSource.kind === 'drawing' && activeSource.tool === 'vertical-line'
        ? '수직선은 지정 시각 도달 조건만 지원합니다.'
        : '현재 대상에서 선택할 수 있는 조건이 1개뿐입니다.'
    );
    condField.appendChild(condReason);
  }
  body.appendChild(condField);

  // Drawing level select (if widget or source provides multiple levels)
  const drawingLevels =
    activeSource.kind === 'drawing' && activeSource.tool !== 'vertical-line'
      ? (widget?.draw?.alertInfo?.(activeSource.drawingId)?.levels ?? activeSource.levels)
      : null;
  let levelSelect = null;
  if (Array.isArray(drawingLevels) && drawingLevels.length > 1) {
    const levelField = createEl(doc, 'div', 'iad-field');
    const levelLabel = createEl(doc, 'label', 'iad-label', '작도 기준선', { for: `${titleId}-level` });
    levelSelect = createEl(doc, 'select', 'iad-select', undefined, {
      id: `${titleId}-level`,
      'data-iad-level': 'true',
    });
    const selectedLevel = activeSource.level ?? drawingLevels[0].id;
    for (const lvl of drawingLevels) {
      const optEl = createEl(doc, 'option', undefined, localizeIadLevel(lvl.title) || lvl.id, { value: lvl.id });
      if (lvl.id === selectedLevel) optEl.selected = true;
      levelSelect.appendChild(optEl);
    }
    levelSelect.value = selectedLevel;
    levelField.appendChild(levelLabel);
    levelField.appendChild(levelSelect);
    body.appendChild(levelField);
  }

  // Value / UpperValue / Delta inputs (for indicator & price)
  const valuesRow = createEl(doc, 'div', 'iad-row');
  const valueField = createEl(doc, 'div', 'iad-field');
  const valueLabel = createEl(doc, 'label', 'iad-label', '기준 값', { for: `${titleId}-val` });
  const valueInput = createEl(doc, 'input', 'iad-input', undefined, {
    id: `${titleId}-val`,
    type: 'number',
    step: 'any',
    placeholder: '숫자 입력',
    value: initialValue ?? 0,
    'data-iad-value': 'true',
  });
  valueInput.value = Number.isFinite(Number(initialValue)) ? formatAlertNumber(Number(initialValue), { market: widget?.exchange?.() }) : String(initialValue ?? 0);
  valueField.appendChild(valueLabel);
  valueField.appendChild(valueInput);

  const upperField = createEl(doc, 'div', 'iad-field');
  const upperLabel = createEl(doc, 'label', 'iad-label', '상한 값', { for: `${titleId}-upper` });
  const upperInput = createEl(doc, 'input', 'iad-input', undefined, {
    id: `${titleId}-upper`,
    type: 'number',
    step: 'any',
    placeholder: '상한 숫자 입력',
    value: initialUpperValue ?? 0,
    'data-iad-upper': 'true',
  });
  upperInput.value = Number.isFinite(Number(initialUpperValue)) ? formatAlertNumber(Number(initialUpperValue), { market: widget?.exchange?.() }) : String(initialUpperValue ?? 0);
  upperField.appendChild(upperLabel);
  upperField.appendChild(upperInput);

  valuesRow.appendChild(valueField);
  valuesRow.appendChild(upperField);
  body.appendChild(valuesRow);

  const deltaField = createEl(doc, 'div', 'iad-field');
  const deltaLabel = createEl(doc, 'label', 'iad-label', '변동폭', { for: `${titleId}-delta` });
  const deltaInput = createEl(doc, 'input', 'iad-input', undefined, {
    id: `${titleId}-delta`,
    type: 'number',
    step: 'any',
    min: '0',
    placeholder: '0보다 큰 숫자 입력',
    value: fallbackState.delta,
    'data-iad-delta': 'true',
  });
  deltaInput.value = String(fallbackState.delta);
  deltaField.appendChild(deltaLabel);
  deltaField.appendChild(deltaInput);
  body.appendChild(deltaField);

  // Trigger buttons
  const triggerField = createEl(doc, 'div', 'iad-field');
  triggerField.appendChild(createEl(doc, 'span', 'iad-label', '발동 빈도'));
  const triggerGroup = createEl(doc, 'div', 'iad-triggers', undefined, { role: 'group', 'aria-label': '발동 빈도' });
  let selectedTrigger = initialTrigger;
  const triggerButtons = [];
  for (const t of TRIGGER_OPTIONS) {
    const btn = createEl(doc, 'button', 'iad-trigger-btn', t.label, {
      type: 'button',
      'data-iad-trigger': t.value,
      'aria-pressed': t.value === selectedTrigger ? 'true' : 'false',
    });
    triggerButtons.push(btn);
    triggerGroup.appendChild(btn);
  }
  triggerField.appendChild(triggerGroup);
  body.appendChild(triggerField);

  // Expiration
  const expiryRow = createEl(doc, 'div', 'iad-row');
  const expiryField = createEl(doc, 'div', 'iad-field');
  const expiryLabel = createEl(doc, 'label', 'iad-label', '만료 시각', { for: `${titleId}-exp` });
  const expirySelect = createEl(doc, 'select', 'iad-select', undefined, {
    id: `${titleId}-exp`,
    'data-iad-expiry': 'true',
  });
  for (const preset of EXPIRATION_PRESETS) {
    const opt = createEl(doc, 'option', undefined, preset.label, { value: preset.value });
    if (preset.value === initialExpiryPreset) opt.selected = true;
    expirySelect.appendChild(opt);
  }
  expirySelect.value = initialExpiryPreset;
  expiryField.appendChild(expiryLabel);
  expiryField.appendChild(expirySelect);

  const customExpiryField = createEl(doc, 'div', 'iad-field');
  const customExpiryLabel = createEl(doc, 'label', 'iad-label', '직접 지정 시각', { for: `${titleId}-exp-custom` });
  const customExpiryInput = createEl(doc, 'input', 'iad-input', undefined, {
    id: `${titleId}-exp-custom`,
    type: 'datetime-local',
    min: toDatetimeLocalValue(Math.floor(Date.now() / 1000)),
    value: initialCustomExpiry,
    'data-iad-expiry-custom': 'true',
  });
  customExpiryInput.value = initialCustomExpiry;
  customExpiryField.appendChild(customExpiryLabel);
  customExpiryField.appendChild(customExpiryInput);

  expiryRow.appendChild(expiryField);
  expiryRow.appendChild(customExpiryField);
  body.appendChild(expiryRow);

  // Title & Message
  const titleField = createEl(doc, 'div', 'iad-field');
  const titleLabel = createEl(doc, 'label', 'iad-label', '알림 이름', { for: `${titleId}-name` });
  const titleInput = createEl(doc, 'input', 'iad-input', undefined, {
    id: `${titleId}-name`,
    type: 'text',
    maxlength: '120',
    placeholder: '비워 두면 조건에 맞는 기본 이름이 자동 입력됩니다',
    value: initialTitle,
    'data-iad-title': 'true',
  });
  titleInput.value = initialTitle;
  titleField.appendChild(titleLabel);
  titleField.appendChild(titleInput);
  body.appendChild(titleField);

  const msgField = createEl(doc, 'div', 'iad-field');
  const msgLabel = createEl(doc, 'label', 'iad-label', '메시지', { for: `${titleId}-msg` });
  const msgInput = createEl(doc, 'textarea', 'iad-textarea', initialMessage, {
    id: `${titleId}-msg`,
    rows: '2',
    maxlength: '500',
    placeholder: '알림 발생 시 표시할 메시지 (선택, 최대 500자)',
    'data-iad-message': 'true',
  });
  msgInput.value = initialMessage;
  msgField.appendChild(msgLabel);
  msgField.appendChild(msgInput);
  body.appendChild(msgField);

  const evalHint = createEl(
    doc,
    'p',
    'iad-hint',
    '봉 마감은 확정된 값으로 평가합니다. 봉 진행 중은 최종 기록에 남지 않는 꼬리에서도 발동할 수 있습니다.'
  );
  body.appendChild(evalHint);

  // Error banner (hidden by default)
  const errorBox = createEl(doc, 'p', 'iad-error', '', { role: 'alert', 'aria-live': 'polite' });
  errorBox.hidden = true;
  body.appendChild(errorBox);

  // Save disabled reason (hidden by default)
  const saveDisabledNote = createEl(doc, 'p', 'iad-disabled-reason', '', { 'data-iad-save-reason': 'true' });
  saveDisabledNote.hidden = true;
  body.appendChild(saveDisabledNote);

  // Footer
  const footer = createEl(doc, 'div', 'iad-footer');
  const cancelBtn = createEl(doc, 'button', 'iad-btn', '취소', {
    type: 'button',
    'data-iad-cancel': 'true',
  });
  const saveBtn = createEl(doc, 'button', 'iad-btn iad-btn-primary iad-btn--primary', alertId ? '저장' : '만들기', {
    type: 'button',
    'data-iad-save': 'true',
  });
  footer.appendChild(cancelBtn);
  footer.appendChild(saveBtn);

  dialog.appendChild(header);
  dialog.appendChild(body);
  dialog.appendChild(footer);
  backdrop.appendChild(dialog);

  let titleEdited = Boolean(initialValues.title);
  let valueEdited = initialValues.value !== undefined;
  let upperEdited = initialValues.upperValue !== undefined;
  let closed = false;

  const validatedInputs = [
    indicatorSelect,
    plotSelect,
    valueInput,
    upperInput,
    deltaInput,
    customExpiryInput,
  ].filter(Boolean);

  function clearFieldInvalid() {
    for (const el of validatedInputs) {
      el.removeAttribute?.('aria-invalid');
    }
  }

  function syncIndicatorAvailability() {
    if (activeSource.kind !== 'indicator') return;
    const saveActionLabel = alertId ? '저장' : '만들기';
    if (indicatorChoices.length === 0) {
      const hasSourceIds = Boolean(activeSource.instanceId && activeSource.plotKey);
      saveBtn.disabled = !hasSourceIds;
      if (!hasSourceIds) {
        saveBtn.setAttribute('aria-disabled', 'true');
        saveBtn.title = '선택할 지표가 없어 알림을 만들 수 없습니다.';
        saveDisabledNote.textContent = `선택할 지표가 없어 ${saveActionLabel} 버튼이 비활성화되었습니다.`;
        saveDisabledNote.hidden = false;
      } else {
        saveBtn.removeAttribute?.('aria-disabled');
        saveBtn.removeAttribute?.('title');
        saveDisabledNote.hidden = true;
      }
      return;
    }

    const noPlots = Boolean(plotSelect?.disabled);
    if (plotDisabledNote) plotDisabledNote.hidden = !noPlots;
    saveBtn.disabled = noPlots;
    if (noPlots) {
      saveBtn.setAttribute('aria-disabled', 'true');
      saveBtn.title = '선택한 지표에 출력선이 없어 알림을 만들 수 없습니다.';
      saveDisabledNote.textContent = `선택한 지표에 출력선이 없어 ${saveActionLabel} 버튼이 비활성화되었습니다.`;
      saveDisabledNote.hidden = false;
    } else {
      saveBtn.removeAttribute?.('aria-disabled');
      saveBtn.removeAttribute?.('title');
      saveDisabledNote.hidden = true;
    }
  }

  function syncFieldVisibility() {
    const cond = condSelect.value;
    const meta = CONDITION_BY_VALUE.get(cond);
    const isDrawing = activeSource.kind === 'drawing';
    valuesRow.hidden = isDrawing || !meta?.needsValue;
    upperField.hidden = isDrawing || !meta?.needsUpper;
    deltaField.hidden = isDrawing || !meta?.needsDelta;
    customExpiryField.hidden = expirySelect.value !== 'custom';
    setClassFlag(valuesRow, 'iad-row--single', upperField.hidden);
    setClassFlag(expiryRow, 'iad-row--single', customExpiryField.hidden);

    if (meta?.needsUpper) {
      valueLabel.textContent = activeSource.kind === 'price' ? '하한 가격' : '하한 값';
      upperLabel.textContent = activeSource.kind === 'price' ? '상한 가격' : '상한 값';
    } else {
      valueLabel.textContent = activeSource.kind === 'price' ? '기준 가격' : '기준 값';
    }
    if (meta?.needsDelta) {
      deltaLabel.textContent = cond.endsWith('Pct') ? '변동률 (%)' : '변동폭';
    }
    syncIndicatorAvailability();
  }

  function readFormState() {
    return {
      alertId,
      symbol: activeSymbol,
      instanceId: indicatorSelect ? indicatorSelect.value : activeSource.instanceId,
      plotKey: plotSelect ? plotSelect.value : activeSource.plotKey,
      condition: condSelect.value,
      value: valueInput.value,
      upperValue: upperInput.value,
      delta: deltaInput.value,
      level: levelSelect ? levelSelect.value : activeSource.level,
      trigger: selectedTrigger,
      expiresAt: resolveExpiresAt(expirySelect.value, customExpiryInput.value),
      title: titleInput.value,
      message: msgInput.value,
    };
  }

  function showError(msg, focusTarget) {
    clearFieldInvalid();
    if (focusTarget) {
      focusTarget.setAttribute?.('aria-invalid', 'true');
      focusTarget.focus?.();
    }
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }

  function clearError() {
    clearFieldInvalid();
    errorBox.textContent = '';
    errorBox.hidden = true;
  }

  function handleIndicatorChange() {
    clearError();
    if (!indicatorSelect) return;
    const choice = indicatorChoices.find((c) => c.instanceId === indicatorSelect.value);
    if (!choice) return;
    const plot = populatePlotSelect(choice.instanceId, undefined);
    activeSource = {
      ...activeSource,
      instanceId: choice.instanceId,
      indicatorId: choice.indicatorId,
      title: choice.title,
      plotKey: plot?.key ?? '',
      plotTitle: plot?.title ?? '',
      value: plot?.lastValue ?? activeSource.value,
    };
    const formattedLast = Number.isFinite(plot?.lastValue)
      ? formatAlertNumber(plot.lastValue, { market: widget?.exchange?.() })
      : null;
    if (!valueEdited && formattedLast !== null) {
      valueInput.value = formattedLast;
    }
    if (!upperEdited && formattedLast !== null) {
      upperInput.value = formattedLast;
    }
    updateSourceBadge();
    syncIndicatorAvailability();
    if (!titleEdited) {
      titleInput.value = defaultTitleFor(activeSource, condSelect.value, activeSymbol);
    }
  }

  function handlePlotChange() {
    clearError();
    if (!plotSelect) return;
    const choice = indicatorChoices.find((c) => c.instanceId === (indicatorSelect?.value ?? activeSource.instanceId));
    const plot = choice?.plots?.find((p) => p.key === plotSelect.value);
    activeSource = {
      ...activeSource,
      plotKey: plotSelect.value,
      plotTitle: plot?.title ?? '',
      value: plot?.lastValue ?? activeSource.value,
    };
    const formattedLast = Number.isFinite(plot?.lastValue)
      ? formatAlertNumber(plot.lastValue, { market: widget?.exchange?.() })
      : null;
    if (!valueEdited && formattedLast !== null) {
      valueInput.value = formattedLast;
    }
    if (!upperEdited && formattedLast !== null) {
      upperInput.value = formattedLast;
    }
    updateSourceBadge();
    syncIndicatorAvailability();
    if (!titleEdited) {
      titleInput.value = defaultTitleFor(activeSource, condSelect.value, activeSymbol);
    }
  }

  function handleValueInput() {
    valueEdited = true;
    clearError();
  }

  function handleUpperInput() {
    upperEdited = true;
    clearError();
  }

  function handleInputResetError() {
    clearError();
  }

  function handleExpiryChange() {
    clearError();
    if (expirySelect.value === 'custom' && !String(customExpiryInput.value || '').trim()) {
      customExpiryInput.value = toDatetimeLocalValue(Math.floor(Date.now() / 1000) + 86400);
    }
    syncFieldVisibility();
    if (expirySelect.value === 'custom') {
      customExpiryInput.focus?.();
    }
  }

  function cleanup() {
    closeBtn.removeEventListener?.('click', handleCancel);
    cancelBtn.removeEventListener?.('click', handleCancel);
    saveBtn.removeEventListener?.('click', handleSave);
    backdrop.removeEventListener?.('click', handleBackdropClick);
    condSelect.removeEventListener?.('change', handleConditionChange);
    expirySelect.removeEventListener?.('change', handleExpiryChange);
    customExpiryInput.removeEventListener?.('input', handleInputResetError);
    titleInput.removeEventListener?.('input', handleTitleInput);
    msgInput.removeEventListener?.('input', handleInputResetError);
    valueInput.removeEventListener?.('input', handleValueInput);
    upperInput.removeEventListener?.('input', handleUpperInput);
    deltaInput.removeEventListener?.('input', handleInputResetError);
    indicatorSelect?.removeEventListener?.('change', handleIndicatorChange);
    plotSelect?.removeEventListener?.('change', handlePlotChange);
    for (const btn of triggerButtons) {
      btn.removeEventListener?.('click', handleTriggerClick);
    }
    doc.removeEventListener?.('keydown', handleKeyDown);
    if (backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      previouslyFocused.focus();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    cleanup();
    onClose?.();
  }

  function destroy() {
    if (closed) return;
    closed = true;
    cleanup();
  }

  function handleCancel() {
    close();
  }

  function handleBackdropClick(event) {
    if (event.target === backdrop) {
      close();
    }
  }

  function handleKeyDown(event) {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = collectFocusableElements(dialog);
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = doc.activeElement;
        if (event.shiftKey) {
          if (active === first || active === dialog || !focusables.includes(active)) {
            event.preventDefault?.();
            last.focus?.();
          }
        } else if (active === last) {
          event.preventDefault?.();
          first.focus?.();
        }
      }
      return;
    }
    if (event.key === 'Enter' && event.target?.tagName !== 'TEXTAREA' && event.target?.tagName !== 'BUTTON') {
      if (saveBtn.disabled) return;
      event.preventDefault?.();
      handleSave();
    }
  }

  function handleConditionChange() {
    clearError();
    syncFieldVisibility();
    if (!titleEdited) {
      titleInput.value = defaultTitleFor(activeSource, condSelect.value, activeSymbol);
    }
  }

  function handleTitleInput() {
    titleEdited = true;
    clearError();
  }

  function handleTriggerClick(event) {
    clearError();
    const next = event.currentTarget?.getAttribute?.('data-iad-trigger');
    if (!next) return;
    selectedTrigger = next;
    for (const btn of triggerButtons) {
      const active = btn.getAttribute('data-iad-trigger') === selectedTrigger;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  const FIELD_REF_BY_KEY = {
    indicator: indicatorSelect,
    plot: plotSelect,
    value: valueInput,
    upper: upperInput,
    delta: deltaInput,
  };

  function handleSave() {
    clearError();
    if (saveBtn.disabled) return;
    const formState = readFormState();

    if (expirySelect.value === 'custom') {
      if (!Number.isFinite(formState.expiresAt)) {
        showError('만료 시각을 올바르게 입력하거나 만료 기간을 선택하세요.', customExpiryInput);
        return;
      }
      if (formState.expiresAt <= Math.floor(Date.now() / 1000)) {
        showError('만료 시각은 현재 시각 이후로 설정하세요.', customExpiryInput);
        return;
      }
    }

    let alertInput;
    try {
      alertInput = buildAlertInput(formState, activeSource);
    } catch (err) {
      showError(err?.message || '알림 설정을 확인하세요.', FIELD_REF_BY_KEY[err?.field]);
      return;
    }

    let addedResult;
    if (autoSave && typeof widget?.alerts?.add === 'function') {
      try {
        addedResult = widget.alerts.add(alertInput);
      } catch (err) {
        showError(err?.message || '알림 등록에 실패했습니다. 잠시 후 다시 시도하세요.');
        return;
      }
    }

    try {
      onSave?.(alertInput, addedResult);
    } catch (err) {
      showError(err?.message || '알림 저장에 실패했습니다. 입력 내용을 확인한 뒤 다시 시도하세요.');
      return;
    }
    close();
  }

  closeBtn.addEventListener?.('click', handleCancel);
  cancelBtn.addEventListener?.('click', handleCancel);
  saveBtn.addEventListener?.('click', handleSave);
  backdrop.addEventListener?.('click', handleBackdropClick);
  condSelect.addEventListener?.('change', handleConditionChange);
  expirySelect.addEventListener?.('change', handleExpiryChange);
  customExpiryInput.addEventListener?.('input', handleInputResetError);
  titleInput.addEventListener?.('input', handleTitleInput);
  msgInput.addEventListener?.('input', handleInputResetError);
  valueInput.addEventListener?.('input', handleValueInput);
  upperInput.addEventListener?.('input', handleUpperInput);
  deltaInput.addEventListener?.('input', handleInputResetError);
  indicatorSelect?.addEventListener?.('change', handleIndicatorChange);
  plotSelect?.addEventListener?.('change', handlePlotChange);
  for (const btn of triggerButtons) {
    btn.addEventListener?.('click', handleTriggerClick);
  }
  doc.addEventListener?.('keydown', handleKeyDown);

  syncFieldVisibility();
  mountTarget.appendChild(backdrop);
  dialog.focus?.();

  return {
    element: backdrop,
    getValues: () => buildAlertInput(readFormState(), activeSource),
    close,
    destroy,
  };
}

export const openAlertDialog = mountIndicatorAlertDialog;
