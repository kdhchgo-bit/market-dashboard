/**
 * Indicator Legend Overlay
 *
 * TradingView-style top-left indicator legend synchronized with `widget.chart.indicators()`
 * and chart lifecycle events (`objects:change`, `indicatorRemoved`, `state:restore:end`,
 * `paneMoved`, `paneAdded`, `paneRemoved`, `crosshair:readout`).
 * Provides keyboard-accessible Hide/Show, Settings, and More menu actions.
 */

import { getIndicator } from 'openalgo-charts';
import { mountAlertEditor, mountIndicatorSettings } from 'openalgo-charts/widget';
import { openAlertDialog } from './indicator-alert-dialog.js';
import { getIndicatorI18n } from './indicator-i18n-catalog.js';
import {
  applyIndicatorVisibility,
  attachIndicatorSettingsVisibilityTab,
  getIndicatorVisibilityState,
  isIntervalVisible,
  mountTimeframeVisibilityModal,
  normalizeVisibilityRule,
} from './indicator-visibility.js';

export const INDICATOR_TEMPLATES_STORAGE_KEY = 'market-desk-ind-templates';
export const INDICATOR_VISIBILITY_STORAGE_KEY = 'market-desk-ind-visibility';

const STYLE_ATTR = 'data-indicator-legend-style';

const LEGEND_CSS = `
.il-legend {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  max-width: min(460px, max(160px, calc(100% - 72px)), calc(100% - 16px));
  pointer-events: none;
  font-size: 12px;
  line-height: 1.35;
  color: var(--text, #e8edf5);
}

.il-legend.il-legend--below-topbar {
  top: 46px;
}

.il-legend.il-legend--pane {
  top: 6px;
  left: 8px;
  z-index: 12;
}

.il-row {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 28px;
  padding: 2px 6px;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: 4px;
  background: var(--legend-bg, rgba(16, 22, 31, 0.72));
  backdrop-filter: blur(4px);
  pointer-events: auto;
  transition: background-color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
}

.il-row:hover,
.il-row:focus-within,
.il-row.il-row--menu-open {
  border-color: var(--border-hover, var(--border, #2b3440));
  background: var(--legend-bg-hover, rgba(20, 27, 37, 0.94));
}

.il-row.il-row--menu-open {
  z-index: 40;
}

.il-row.il-row--hidden .il-dot {
  opacity: 0.45;
}

.il-row.il-row--hidden .il-label {
  opacity: 0.55;
  text-decoration: line-through;
  text-decoration-color: currentColor;
}

.il-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  align-self: center;
  background: var(--accent, #f7bf69);
  box-shadow: inset 0 0 0 1px rgba(128, 128, 128, 0.25);
}

.il-label {
  display: inline-flex;
  align-items: center;
  flex: 1 1 auto;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}

.il-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  line-height: 1.3;
  color: var(--text-strong, var(--text, #e8edf5));
}

.il-inputs {
  flex: 0 2 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted, #aeb9c8);
  font-size: 11px;
  line-height: 1.3;
}

.il-value {
  flex: 0 0 auto;
  white-space: nowrap;
  color: var(--accent-text, var(--accent, #f7bf69));
  font-size: 11px;
  font-weight: 600;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

.il-value:empty {
  display: none;
}

.il-status-note {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--ui-warn-bg, rgba(247, 191, 105, 0.14));
  border: 1px solid var(--ui-warn-border, rgba(247, 191, 105, 0.32));
  color: var(--ui-warn-text, var(--warn, #f7bf69));
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
}

.il-status-note[hidden] {
  display: none;
}

.il-actions {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.il-row:hover .il-actions,
.il-row:focus-within .il-actions,
.il-row.il-row--menu-open .il-actions,
.il-row.il-row--hidden .il-actions {
  opacity: 1;
}

.il-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, #aeb9c8);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.il-btn svg {
  width: 14px;
  height: 14px;
  display: block;
  pointer-events: none;
  flex: 0 0 auto;
}

.il-btn:hover:not(:disabled) {
  background: var(--surface-hover, var(--surface, #171e28));
  color: var(--text-strong, var(--text, #e8edf5));
}

.il-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.il-btn:focus-visible,
.il-menu-item:focus-visible {
  outline: 2px solid var(--accent, #f7bf69);
  outline-offset: -1px;
}

.il-btn[aria-pressed="true"] {
  color: var(--accent-text, var(--accent, #f7bf69));
}

.il-menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 40;
  min-width: 180px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 6px;
  background: var(--panel, #141b25);
  box-shadow: var(--shadow-pop, 0 10px 28px rgba(0, 0, 0, 0.5));
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.il-menu.il-menu--portal {
  position: fixed;
  top: auto;
  left: auto;
  right: auto;
  z-index: 1200;
}

.il-menu-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 28px;
  padding: 5px 10px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text, #e8edf5);
  font-size: 12px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.il-menu-item:hover:not(:disabled) {
  background: var(--surface-hover, var(--surface, #171e28));
  color: var(--text-strong, var(--text, #e8edf5));
}

.il-menu-item:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.il-menu-item:disabled[data-disabled-reason]::after {
  content: attr(data-disabled-reason);
  margin-left: auto;
  padding-left: 10px;
  font-size: 10px;
  color: var(--muted, #aeb9c8);
  white-space: nowrap;
}

.il-menu-item--danger:hover:not(:disabled) {
  color: var(--ui-bad-text, var(--bad, #ff7b72));
  background: var(--ui-bad-subtle-bg, rgba(242, 54, 69, 0.12));
}

.il-menu-sep {
  height: 1px;
  margin: 2px 4px;
  background: var(--border, #2b3440);
}

:root[data-tv-theme="light"] .il-title {
  color: var(--text-strong, #000000);
}

:root[data-tv-theme="light"] .il-inputs {
  color: var(--muted, #5d606b);
}

:root[data-tv-theme="light"] .il-value {
  color: var(--accent-text, #1e53e5);
}

:root[data-tv-theme="light"] .il-btn {
  color: var(--muted, #5d606b);
}

:root[data-tv-theme="light"] .il-btn:hover:not(:disabled) {
  background: var(--surface-hover, #e0e3eb);
  color: var(--text-strong, #000000);
}

:root[data-tv-theme="light"] .il-btn[aria-pressed="true"] {
  color: var(--accent-text, #1e53e5);
}

:root[data-tv-theme="light"] .il-menu {
  background: var(--panel, #f8f9fd);
  border-color: var(--border, #e0e3eb);
}

:root[data-tv-theme="light"] .il-menu-item {
  color: var(--text, #131722);
}
`;

function ensureStyle(doc) {
  if (!doc?.head) return null;
  const existing = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (existing) return existing;

  const styleEl = doc.createElement('style');
  styleEl.setAttribute(STYLE_ATTR, '1');
  styleEl.textContent = LEGEND_CSS;
  doc.head.appendChild(styleEl);
  return styleEl;
}

function createEl(doc, tag, className, text, attrs) {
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

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_FALLBACK = {
  'eye-open': '👁\uFE0E',
  'eye-closed': '⊘',
  settings: '⚙\uFE0E',
  alert: '🔔\uFE0E',
  remove: '✕',
  more: '⋯',
};

const ICON_SHAPES = {
  'eye-open': [
    ['path', { d: 'M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4z' }],
    ['circle', { cx: '8', cy: '8', r: '1.8' }],
  ],
  'eye-closed': [
    ['path', { d: 'M1.5 8s2.4-4 6.5-4c1.3 0 2.5.4 3.5 1' }],
    ['path', { d: 'M14.5 8s-2.4 4-6.5 4c-1.3 0-2.5-.4-3.5-1' }],
    ['path', { d: 'M2.5 2.5l11 11' }],
  ],
  settings: [
    ['circle', { cx: '8', cy: '8', r: '2.2' }],
    ['path', { d: 'M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1' }],
  ],
  alert: [
    ['path', { d: 'M4.5 6.5a3.5 3.5 0 0 1 7 0c0 3 1.3 4.2 1.8 4.8H2.7c.5-.6 1.8-1.8 1.8-4.8z' }],
    ['path', { d: 'M6.6 13.2a1.6 1.6 0 0 0 2.8 0' }],
  ],
  remove: [
    ['path', { d: 'M4 4l8 8M12 4l-8 8' }],
  ],
  more: [
    ['circle', { cx: '3.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '8', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
    ['circle', { cx: '12.5', cy: '8', r: '1', fill: 'currentColor', stroke: 'none' }],
  ],
};

function createActionButton(doc, className, iconKind, attrs) {
  const shapes = ICON_SHAPES[iconKind];
  if (shapes && typeof doc?.createElementNS === 'function') {
    const btn = createEl(doc, 'button', className, undefined, attrs);
    const svg = doc.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const [tag, shapeAttrs] of shapes) {
      const node = doc.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(shapeAttrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    }
    btn.appendChild(svg);
    return btn;
  }
  return createEl(doc, 'button', className, ICON_FALLBACK[iconKind] ?? '', attrs);
}

function removeEl(el) {
  if (!el) return;
  if (typeof el.remove === 'function') {
    el.remove();
  } else {
    el.parentNode?.removeChild?.(el);
  }
}

function subscribe(target, event, handler) {
  if (!target || typeof target.on !== 'function') return () => {};
  const unbind = target.on(event, handler);
  if (typeof unbind === 'function') return unbind;
  return () => target.off?.(event, handler);
}

function getIndicatorId(inst, idx) {
  return inst?.id ?? inst?.instanceId ?? inst?.key ?? inst?.indicatorId ?? String(idx);
}

function getIndicatorTitle(inst, fallbackId) {
  if (typeof inst?.title === 'function') return String(inst.title());
  if (inst?.title) return String(inst.title);
  if (inst?.name) return String(inst.name);
  if (inst?.label) return String(inst.label);
  if (inst?.meta?.title) return String(inst.meta.title);
  if (inst?.indicatorId) return String(inst.indicatorId);
  return String(fallbackId);
}

function getKoreanIndicatorName(inst, title) {
  const id = inst?.indicatorId;
  if (!id) return '';
  try {
    const meta = getIndicatorI18n(id, title);
    if (!meta?.ko || meta.ko === title || meta.ko === meta.en) return '';
    return `${meta.ko} · ${meta.en}`;
  } catch {
    return '';
  }
}

function getIndicatorSettings(inst) {
  if (typeof inst?.settings === 'function') {
    return inst.settings() ?? {};
  }
  if (inst?.settings && typeof inst.settings === 'object') {
    return inst.settings;
  }
  if (inst?.inputs && typeof inst.inputs === 'object') {
    return inst.inputs;
  }
  return {};
}

function getIndicatorPolicy(inst) {
  if (typeof inst?.policy === 'function') {
    const p = inst.policy();
    return p && typeof p === 'object' ? p : {};
  }
  if (inst?.policy && typeof inst.policy === 'object') {
    return inst.policy;
  }
  return {};
}

const wrappedAddIndicatorCharts = new WeakSet();

function ensureIndicatorLevelsCallable(indicatorId) {
  if (!indicatorId) return;
  const def = safeGetIndicator(indicatorId);
  if (def && Array.isArray(def.levels)) {
    const staticLevels = def.levels;
    def.levels = () => staticLevels;
  }
}

function wrapChartAddIndicatorLevelsGuard(chart) {
  if (!chart || typeof chart.addIndicator !== 'function' || wrappedAddIndicatorCharts.has(chart)) {
    return;
  }
  const origAdd = chart.addIndicator.bind(chart);
  chart.addIndicator = function guardedAddIndicator(indicatorId, ...rest) {
    ensureIndicatorLevelsCallable(indicatorId);
    return origAdd(indicatorId, ...rest);
  };
  wrappedAddIndicatorCharts.add(chart);
}

function safeGetIndicator(indicatorId) {
  if (!indicatorId || typeof getIndicator !== 'function') return null;
  try {
    return getIndicator(indicatorId) ?? null;
  } catch {
    return null;
  }
}

function getIndicatorColor(inst) {
  const settings = getIndicatorSettings(inst);
  for (const [key, val] of Object.entries(settings)) {
    if (
      typeof val === 'string' &&
      /^#[0-9a-f]{3,8}$/i.test(val.trim()) &&
      /color/i.test(key)
    ) {
      return val.trim();
    }
  }
  if (inst?.indicatorId) {
    const descriptor = safeGetIndicator(inst.indicatorId);
    const firstPlotColor = descriptor?.plots?.[0]?.style?.color;
    if (typeof firstPlotColor === 'string' && firstPlotColor.trim()) {
      return firstPlotColor.trim();
    }
  }
  if (typeof inst?.color === 'string' && inst.color.trim()) {
    return inst.color.trim();
  }
  return null;
}

const STYLE_KEY_PATTERN = /(?:^|:|\.)(?:color|colour|opacity|alpha|width|linewidth|linestyle|plottype|plotstyle|type|fillcolor|bgcolor|background|bandcolor|hist.*color|showlabels|showbg)$/i;
const COLOR_VALUE_PATTERN = /^(?:#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\))$/i;
const STYLE_GROUPS = new Set([
  'Color settings',
  'Heatmap settings',
  'Style',
  'Visual',
  'Smoothing',
  'Levels',
  'Signals',
  'Divergence',
  'Additional settings',
]);
const LEVEL_ONLY_KEYS = new Set([
  'overbought',
  'oversold',
  'upperLevel',
  'lowerLevel',
  'midLevel',
  'zeroLine',
]);
const IGNORED_INPUT_KEYS = new Set([
  'id',
  'instanceId',
  'indicatorId',
  'visible',
  'paneIndex',
  'pane',
  'styles',
  'plots',
  'style',
  'color',
  'bandColor',
  'lineWidth',
  'lineStyle',
  'opacity',
  'bandOpacity',
  'fillOpacity',
  'plotType',
  'plotStyle',
]);
const MAX_LEGEND_INPUTS = 5;

function isStyleOrMetaKey(key) {
  if (!key || IGNORED_INPUT_KEYS.has(key)) return true;
  if (key.includes(':') || key.startsWith('plot.') || key.startsWith('style.') || key.startsWith('__')) {
    return true;
  }
  return STYLE_KEY_PATTERN.test(key);
}

function formatSummaryValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'boolean') return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (COLOR_VALUE_PATTERN.test(trimmed)) return null;
    if (trimmed.toLowerCase() === 'none') return null;
    return trimmed;
  }
  return null;
}

export function formatInputsSummary(inst) {
  if (typeof inst?.inputsSummary === 'function') {
    return String(inst.inputsSummary() ?? '').trim();
  }
  if (typeof inst?.inputsSummary === 'string') {
    return inst.inputsSummary.trim();
  }

  const settings = getIndicatorSettings(inst);
  const rawInputs = settings.inputs && typeof settings.inputs === 'object'
    ? settings.inputs
    : settings;

  const descriptor = inst?.indicatorId ? safeGetIndicator(inst.indicatorId) : null;
  const descriptorInputs = Array.isArray(descriptor?.inputs) ? descriptor.inputs : null;

  if (descriptorInputs && descriptorInputs.length > 0) {
    const isCoreInput = (inp, allowGrouped) => {
      if (!inp || !inp.key) return false;
      if (inp.type === 'color' || inp.type === 'boolean') return false;
      if (isStyleOrMetaKey(inp.key) || LEVEL_ONLY_KEYS.has(inp.key)) return false;
      if (!allowGrouped && inp.group) return false;
      if (allowGrouped && inp.group && STYLE_GROUPS.has(inp.group)) return false;
      return true;
    };

    let selected = descriptorInputs.filter((inp) => isCoreInput(inp, false));
    if (selected.length === 0) {
      selected = descriptorInputs.filter((inp) => isCoreInput(inp, true));
    }

    const parts = [];
    for (const inp of selected) {
      if (parts.length >= MAX_LEGEND_INPUTS) break;
      const val = Object.hasOwn(rawInputs, inp.key)
        ? rawInputs[inp.key]
        : (Object.hasOwn(settings, inp.key) ? settings[inp.key] : undefined);
      const formatted = formatSummaryValue(val);
      if (formatted !== null) {
        parts.push(formatted);
      }
    }
    if (parts.length > 0) {
      return parts.join(', ');
    }
  }

  const parts = [];
  for (const [key, val] of Object.entries(rawInputs)) {
    if (parts.length >= MAX_LEGEND_INPUTS) break;
    if (isStyleOrMetaKey(key)) continue;
    const formatted = formatSummaryValue(val);
    if (formatted !== null) {
      parts.push(formatted);
    }
  }
  return parts.join(', ');
}

function extractNumericValue(entry) {
  if (typeof entry === 'number') {
    return Number.isFinite(entry) ? entry : undefined;
  }
  if (entry && typeof entry === 'object') {
    const candidate = entry.value ?? entry.y ?? entry.close ?? entry.val;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function extractPlotKeyFromEntry(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object') {
    return entry.key ?? entry.id ?? entry.name ?? entry.plotKey;
  }
  return undefined;
}

function extractValueFromSeries(series, index) {
  if (Array.isArray(series)) {
    if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < series.length) {
      const atIdx = extractNumericValue(series[index]);
      if (atIdx !== undefined) return atIdx;
    }
    for (let i = series.length - 1; i >= 0; i -= 1) {
      const val = extractNumericValue(series[i]);
      if (val !== undefined) return val;
    }
    return undefined;
  }
  return extractNumericValue(series);
}

function formatLegendValue(val) {
  if (Number.isInteger(val)) return String(val);
  return Math.abs(val) >= 1 ? val.toFixed(2) : val.toPrecision(4);
}

function extractFirstPlotAndLastValue(inst, barIndex) {
  const rawPlots = typeof inst?.plots === 'function' ? inst.plots() : inst?.plots;
  let firstPlotKey;
  let lastValue;

  if (Array.isArray(rawPlots) && rawPlots.length > 0) {
    const first = rawPlots[0];
    firstPlotKey = extractPlotKeyFromEntry(first);
    if (first && typeof first === 'object') {
      if (barIndex == null && typeof first.lastValue === 'number' && Number.isFinite(first.lastValue)) {
        lastValue = first.lastValue;
      } else {
        lastValue = extractValueFromSeries(first.values ?? first.data, barIndex);
      }
    }
  } else if (rawPlots instanceof Map && rawPlots.size > 0) {
    const [k, v] = rawPlots.entries().next().value;
    firstPlotKey = k;
    lastValue = extractValueFromSeries(v, barIndex);
  } else if (rawPlots && typeof rawPlots === 'object') {
    const entries = Object.entries(rawPlots);
    if (entries.length > 0) {
      const [k, v] = entries[0];
      firstPlotKey = k;
      lastValue = extractValueFromSeries(v, barIndex);
    }
  }

  if (!firstPlotKey && inst?.indicatorId) {
    const descriptorPlots = safeGetIndicator(inst.indicatorId)?.plots;
    if (Array.isArray(descriptorPlots) && descriptorPlots.length > 0) {
      firstPlotKey = extractPlotKeyFromEntry(descriptorPlots[0]);
    }
  }

  if (!firstPlotKey) {
    if (Array.isArray(inst?.plotKeys) && inst.plotKeys.length > 0) {
      firstPlotKey = inst.plotKeys[0];
    } else {
      firstPlotKey = inst?.firstPlotKey ?? inst?.plotKey;
    }
  }

  const instValues = typeof inst?.values === 'function' ? inst.values() : undefined;
  if (!firstPlotKey && instValues) {
    if (instValues instanceof Map && instValues.size > 0) {
      firstPlotKey = instValues.keys().next().value;
    } else if (typeof instValues === 'object') {
      const keys = Object.keys(instValues);
      if (keys.length > 0) firstPlotKey = keys[0];
    }
  }

  if (!firstPlotKey) {
    firstPlotKey = 'value';
  }

  if (lastValue === undefined && instValues) {
    const entry = instValues instanceof Map
      ? instValues.get(firstPlotKey)
      : instValues[firstPlotKey];
    lastValue = extractValueFromSeries(entry, barIndex);
  }

  if (lastValue === undefined) {
    if (typeof inst?.lastValue === 'function') {
      const val = inst.lastValue(firstPlotKey);
      if (typeof val === 'number' && Number.isFinite(val)) lastValue = val;
    } else if (typeof inst?.lastValue === 'number' && Number.isFinite(inst.lastValue)) {
      lastValue = inst.lastValue;
    } else if (typeof inst?.value === 'number' && Number.isFinite(inst.value)) {
      lastValue = inst.value;
    }
  }

  return { firstPlotKey, lastValue };
}

function getIndicatorPaneIndex(inst) {
  if (typeof inst?.paneIndex === 'function') {
    const v = inst.paneIndex();
    return typeof v === 'number' ? v : 0;
  }
  if (typeof inst?.paneIndex === 'number') return inst.paneIndex;
  if (typeof inst?.pane === 'number') return inst.pane;
  return 0;
}

function getChartPaneCount(chart) {
  if (!chart) return undefined;
  if (typeof chart.paneCount === 'function') {
    const c = chart.paneCount();
    if (typeof c === 'number' && Number.isFinite(c)) return c;
  }
  if (typeof chart.panes === 'function') {
    const panes = chart.panes();
    if (Array.isArray(panes)) return panes.length;
  }
  return undefined;
}

function getChartIndicators(chart) {
  if (!chart) return [];
  if (typeof chart.indicators === 'function') {
    const res = chart.indicators();
    return Array.isArray(res) ? res : [];
  }
  if (typeof chart.getIndicators === 'function') {
    const res = chart.getIndicators();
    return Array.isArray(res) ? res : [];
  }
  if (typeof chart.listIndicators === 'function') {
    const res = chart.listIndicators();
    return Array.isArray(res) ? res : [];
  }
  if (Array.isArray(chart.indicators)) {
    return chart.indicators;
  }
  return [];
}

function readStoredTemplates(storage) {
  if (!storage || typeof storage.getItem !== 'function') return {};
  try {
    const raw = storage.getItem(INDICATOR_TEMPLATES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredTemplates(storage, templates) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(INDICATOR_TEMPLATES_STORAGE_KEY, JSON.stringify(templates));
    return true;
  } catch {
    return false;
  }
}

function applySettingsToInstance(chart, inst, settings) {
  if (!inst || !settings) return;
  if (typeof inst.setSettings === 'function') {
    inst.setSettings(settings);
  } else if (typeof inst.applySettings === 'function') {
    inst.applySettings(settings);
  } else if (typeof inst.updateSettings === 'function') {
    inst.updateSettings(settings);
  } else if (typeof chart?.updateIndicator === 'function') {
    chart.updateIndicator(inst.id, settings);
  }
}

function getPrimaryPaneIndex(chart) {
  if (typeof chart?.primaryPaneIndex === 'function') {
    const idx = chart.primaryPaneIndex();
    if (typeof idx === 'number' && Number.isFinite(idx)) return idx;
  }
  return 0;
}

function getPaneHostElement(chart, paneIndex) {
  if (!chart || typeof paneIndex !== 'number') return null;
  try {
    const panes = typeof chart.panes === 'function' ? chart.panes() : null;
    const pane = Array.isArray(panes) ? panes[paneIndex] : null;
    if (pane?.element && typeof pane.element.appendChild === 'function') {
      return pane.element;
    }
  } catch {
    // Ignore pane lookup errors on mock charts.
  }
  return null;
}

function getPanePlotRect(chart, paneIndex) {
  if (!chart || typeof chart.plotRect !== 'function' || typeof paneIndex !== 'number') return null;
  try {
    const rect = chart.plotRect(paneIndex);
    if (rect && typeof rect.top === 'number' && Number.isFinite(rect.top)) {
      return rect;
    }
  } catch {
    // Ignore plotRect errors on mock charts.
  }
  return null;
}

function setCanvasLegendSuppressed(inst, suppressed) {
  try {
    const canvasLegend = typeof inst?.legend === 'function' ? inst.legend() : null;
    if (!canvasLegend) return;
    if (typeof canvasLegend.setOptions === 'function') {
      canvasLegend.setOptions({ visible: !suppressed });
    }
    if (typeof canvasLegend.setSuppressed === 'function') {
      canvasLegend.setSuppressed(suppressed);
    }
  } catch {
    // Ignore canvas legend suppression errors on mock/custom instances.
  }
}

/**
 * The library data window prints overlay study values (SMA etc.) with up to 8 decimals.
 * Re-print those rows with the price scale formatter that the OHLC rows already use.
 */
export function attachDataWindowPrecision(widget, { Observer = globalThis.MutationObserver } = {}) {
  const root = widget?.root;
  const apply = () => {
    const rows = root?.querySelectorAll?.('.oac-data-window__row[data-key]') ?? [];
    if (!rows.length) return;
    const scale = widget.chart?.primarySeries?.()?.priceScale?.();
    if (typeof scale?.format !== 'function') return;
    const studies = widget.chart.indicators?.() ?? [];
    for (const row of rows) {
      const key = row.dataset?.key ?? '';
      const study = studies.find((s) => key.startsWith(`${s.id}:`));
      let descriptor = null;
      try { descriptor = study && getIndicator(study.indicatorId); } catch { /* unregistered study */ }
      if (descriptor?.placement !== 'onchart') continue;
      if (descriptor.plots?.find((p) => key === `${study.id}:${p.key}`)?.priceFormat) continue;
      const cell = row.querySelector?.('.oac-data-window__value');
      const text = cell?.textContent ?? '';
      if (!/^-?[\d,]+(\.\d+)?$/.test(text)) continue;
      const next = scale.format(Number(text.replace(/,/g, '')));
      if (next !== text) cell.textContent = next;
    }
  };
  let observer = null;
  if (root && typeof Observer === 'function') {
    observer = new Observer(apply);
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    apply();
  }
  return { apply, destroy: () => observer?.disconnect() };
}

/**
 * Mount a TradingView-style indicator legend overlay onto `widget`.
 *
 * @param {object} widget
 * @param {object} [options]
 */

const OPEN_INTEREST_INDICATOR_IDS = new Set([
  'open-interest',
  'open-interest-change',
  'open-interest-buildup',
]);

const OPEN_INTEREST_SHORT_INTERVALS = new Set(['1m', '2m', '3m', '4m']);

function isOpenInterestIndicator(inst, id) {
  const key = String(inst?.indicatorId ?? id ?? '').toLowerCase();
  return OPEN_INTEREST_INDICATOR_IDS.has(key);
}

function hasAnyFiniteIndicatorValue(inst) {
  if (!inst || typeof inst.values !== 'function') return false;
  let raw;
  try {
    raw = inst.values();
  } catch {
    return false;
  }
  if (!raw) return false;
  const seriesList = Array.isArray(raw)
    ? [raw]
    : raw instanceof Map
      ? [...raw.values()]
      : typeof raw === 'object'
        ? Object.values(raw)
        : [];
  for (const series of seriesList) {
    if (!Array.isArray(series)) continue;
    for (let i = series.length - 1; i >= 0; i -= 1) {
      const pt = series[i];
      const v = typeof pt === 'number' ? pt : (pt && typeof pt === 'object' ? pt.value : NaN);
      if (typeof v === 'number' && Number.isFinite(v)) return true;
    }
  }
  return false;
}

export function getOpenInterestEmptyNotice(market, interval) {
  const m = typeof market === 'string' ? market.trim().toLowerCase() : '';
  const iv = typeof interval === 'string' ? interval.trim() : '';
  if (m === 'crypto') {
    if (OPEN_INTEREST_SHORT_INTERVALS.has(iv)) {
      return {
        short: '데이터 없음 · 5분봉 이상 지원',
        detail: 'Binance USDⓈ-M 미결제약정 이력은 5분봉 이상 주기에서만 제공됩니다.',
      };
    }
    return {
      short: '미결제약정 데이터 없음',
      detail: '거래소에서 미결제약정 데이터를 받지 못했거나 지원하지 않는 종목입니다.',
    };
  }
  return {
    short: '데이터 없음 · 선물 전용',
    detail: '미결제약정 지표는 Binance USDⓈ-M 선물 종목(5분봉 이상)에서만 제공됩니다.',
  };
}

export function mountIndicatorLegend(widget, options = {}) {
  const doc = options.doc || globalThis.document;
  const storage = options.storage !== undefined ? options.storage : globalThis.localStorage;
  const chart = widget?.chart;
  wrapChartAddIndicatorLevelsGuard(chart);
  const suppressCanvasLegend = options.suppressCanvasLegend !== false;

  const manualHiddenSet = new Set(
    Array.isArray(options.manualHidden) ? options.manualHidden : []
  );
  const rulesMap = new Map();
  if (options.rules && typeof options.rules === 'object') {
    const entries = options.rules instanceof Map
      ? options.rules.entries()
      : Object.entries(options.rules);
    for (const [id, rule] of entries) {
      rulesMap.set(id, normalizeVisibilityRule(rule));
    }
  }

  function exportVisibilityState() {
    const rules = {};
    for (const [id, rule] of rulesMap.entries()) {
      rules[id] = normalizeVisibilityRule(rule);
    }
    return {
      manualHidden: Array.from(manualHiddenSet),
      rules,
    };
  }

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      element: null,
      refresh() {},
      exportVisibilityState,
      importVisibilityState() {},
      destroy() {},
    };
  }

  const rawMountTarget =
    options.container ||
    widget?.legendContainer ||
    widget?.root ||
    widget?.container ||
    widget?.element ||
    doc.body ||
    doc.documentElement;

  const chartArea = rawMountTarget?.querySelector?.('.oac-chart') || null;
  const hasTopbar = Boolean(rawMountTarget?.querySelector?.('.oac-topbar'));
  const mountInsideChartArea = Boolean(
    chartArea && typeof chartArea.appendChild === 'function'
  );
  const mountTarget = mountInsideChartArea ? chartArea : rawMountTarget;

  if (!mountTarget || typeof mountTarget.appendChild !== 'function') {
    return {
      element: null,
      refresh() {},
      exportVisibilityState,
      importVisibilityState() {},
      destroy() {},
    };
  }

  ensureStyle(doc);

  const legendClass = !mountInsideChartArea && hasTopbar
    ? 'il-legend il-legend--below-topbar'
    : 'il-legend';
  const root = createEl(doc, 'div', legendClass, undefined, {
    role: 'region',
    'aria-label': '지표 범례',
  });
  mountTarget.appendChild(root);

  const stopChartPointerCapture = (event) => {
    event?.stopPropagation?.();
  };
  const blockedRootEvents = ['pointerdown', 'mousedown', 'dblclick', 'contextmenu'];
  for (const evtName of blockedRootEvents) {
    root.addEventListener?.(evtName, stopChartPointerCapture);
  }

  let destroyed = false;
  let isApplyingVisibility = false;
  let pendingSettingsInstanceId = null;
  let openMenuState = null;
  let activeModal = null;
  const knownIndicatorIds = new Set();
  const rowValueEls = new Map();
  const rowStatusEls = new Map();
  const paneContainers = new Map();
  const rowButtonsByKey = new Map();
  const buttonMeta = new WeakMap();
  const rowCleanups = [];
  const timers = new Set();

  function clearPaneContainers() {
    for (const entry of paneContainers.values()) {
      for (const evtName of blockedRootEvents) {
        entry.el.removeEventListener?.(evtName, stopChartPointerCapture);
      }
      removeEl(entry.el);
    }
    paneContainers.clear();
  }

  function resolveRowContainer(paneIdx) {
    const primaryIdx = getPrimaryPaneIndex(chart);
    if (paneIdx === primaryIdx) {
      return root;
    }
    const existing = paneContainers.get(paneIdx);
    if (existing) {
      return existing.el;
    }
    const paneHost = getPaneHostElement(chart, paneIdx);
    if (paneHost) {
      const el = createEl(doc, 'div', 'il-legend il-legend--pane', undefined, {
        role: 'region',
        'aria-label': `보조 창 ${paneIdx} 지표 범례`,
        'data-pane-index': String(paneIdx),
      });
      for (const evtName of blockedRootEvents) {
        el.addEventListener?.(evtName, stopChartPointerCapture);
      }
      paneHost.appendChild(el);
      paneContainers.set(paneIdx, { el, host: paneHost, viaPlotRect: false });
      return el;
    }
    const rect = getPanePlotRect(chart, paneIdx);
    if (rect) {
      const el = createEl(doc, 'div', 'il-legend il-legend--pane', undefined, {
        role: 'region',
        'aria-label': `보조 창 ${paneIdx} 지표 범례`,
        'data-pane-index': String(paneIdx),
      });
      if (el.style) {
        el.style.top = `${Math.round(rect.top) + 6}px`;
        el.style.left = `${Math.round(rect.left || 0) + 8}px`;
      }
      for (const evtName of blockedRootEvents) {
        el.addEventListener?.(evtName, stopChartPointerCapture);
      }
      mountTarget.appendChild(el);
      paneContainers.set(paneIdx, { el, host: mountTarget, viaPlotRect: true });
      return el;
    }
    // Minimal mock fallback: no pane DOM or plotRect available.
    return root;
  }

  function syncCanvasLegendSuppression() {
    if (!suppressCanvasLegend || destroyed) return;
    for (const inst of getChartIndicators(chart)) {
      if (inst) setCanvasLegendSuppressed(inst, true);
    }
  }

  function syncSubpanePositions() {
    if (destroyed) return;
    for (const [paneIdx, entry] of paneContainers.entries()) {
      if (!entry.viaPlotRect || !entry.el.style) continue;
      const rect = getPanePlotRect(chart, paneIdx);
      if (rect) {
        entry.el.style.top = `${Math.round(rect.top) + 6}px`;
        entry.el.style.left = `${Math.round(rect.left || 0) + 8}px`;
      }
    }
  }

  function getCurrentInterval() {
    if (typeof options.getInterval === 'function') return options.getInterval();
    if (typeof widget?.interval === 'function') return widget.interval();
    if (typeof widget?.interval === 'string') return widget.interval;
    if (typeof chart?.interval === 'function') return chart.interval();
    return options.interval;
  }

  function getCurrentMarket() {
    if (typeof options.getMarket === 'function') return options.getMarket();
    if (typeof widget?.exchange === 'function') return widget.exchange();
    if (typeof widget?.exchange === 'string') return widget.exchange;
    return options.market ?? 'crypto';
  }

  function applyVisibility() {
    if (!chart) return [];
    const target =
      typeof chart.getIndicators === 'function' || typeof chart.listIndicators === 'function'
        ? chart
        : getChartIndicators(chart);
    isApplyingVisibility = true;
    try {
      return applyIndicatorVisibility(target, rulesMap, manualHiddenSet, getCurrentInterval());
    } finally {
      isApplyingVisibility = false;
    }
  }

  function closeOpenMenu({ restoreFocus = false } = {}) {
    if (!openMenuState) return;
    const { menuEl, moreBtn, rowEl, onMenuKeyDown, onViewportChange } = openMenuState;
    openMenuState = null;

    menuEl.removeEventListener?.('keydown', onMenuKeyDown);
    if (onViewportChange) {
      const win = doc?.defaultView || globalThis;
      win?.removeEventListener?.('resize', onViewportChange);
      win?.removeEventListener?.('scroll', onViewportChange, true);
    }
    removeEl(menuEl);
    rowEl.classList?.remove?.('il-row--menu-open');
    moreBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus && typeof moreBtn.focus === 'function') {
      moreBtn.focus();
    }
  }

  function clearRows() {
    closeOpenMenu();
    rowValueEls.clear();
    rowStatusEls.clear();
    rowButtonsByKey.clear();
    while (rowCleanups.length > 0) {
      const fn = rowCleanups.pop();
      fn();
    }
    while (root.children && root.children.length > 0) {
      removeEl(root.children[root.children.length - 1]);
    }
    clearPaneContainers();
  }

  function handleDocClick(event) {
    if (!openMenuState) return;
    const target = event?.target;
    if (
      target &&
      (openMenuState.menuEl.contains?.(target) ||
        target === openMenuState.moreBtn ||
        openMenuState.moreBtn.contains?.(target))
    ) {
      return;
    }
    closeOpenMenu();
  }

  function handleDocKeyDown(event) {
    if (event?.key === 'Escape' && openMenuState) {
      event.preventDefault?.();
      event.stopPropagation?.();
      closeOpenMenu({ restoreFocus: true });
    }
  }

  doc.addEventListener?.('click', handleDocClick);
  doc.addEventListener?.('keydown', handleDocKeyDown);

  function openMoreMenu(inst, title, rowEl, moreBtn) {
    if (openMenuState && openMenuState.moreBtn === moreBtn) {
      closeOpenMenu({ restoreFocus: true });
      return;
    }
    closeOpenMenu();

    const id = inst.id ?? getIndicatorId(inst, 0);
    const currentPane = getIndicatorPaneIndex(inst);
    const paneCount = getChartPaneCount(chart);
    const policy = getIndicatorPolicy(inst);
    const menuEl = createEl(doc, 'div', 'il-menu', undefined, {
      role: 'menu',
      'aria-label': `${title} 작업 메뉴`,
    });

    const menuButtons = [];
    const itemListeners = [];

    function addMenuItem(label, handler, { disabled = false, danger = false, reason = '', shortReason = '' } = {}) {
      const itemClass = danger ? 'il-menu-item il-menu-item--danger' : 'il-menu-item';
      const itemBtn = createEl(doc, 'button', itemClass, label, {
        type: 'button',
        role: 'menuitem',
        tabindex: '-1',
      });
      if (disabled) {
        itemBtn.disabled = true;
        itemBtn.setAttribute('aria-disabled', 'true');
        if (reason) itemBtn.setAttribute('title', reason);
        if (shortReason) itemBtn.setAttribute('data-disabled-reason', shortReason);
      }
      const onClick = (event) => {
        event?.stopPropagation?.();
        if (itemBtn.disabled) return;
        closeOpenMenu();
        handler();
      };
      itemBtn.addEventListener?.('click', onClick);
      itemListeners.push(() => itemBtn.removeEventListener?.('click', onClick));
      menuEl.appendChild(itemBtn);
      menuButtons.push(itemBtn);
      return itemBtn;
    }

    function addSeparator() {
      menuEl.appendChild(createEl(doc, 'div', 'il-menu-sep', undefined, { role: 'separator' }));
    }

    addMenuItem('알림 추가...', () => {
      const { firstPlotKey, lastValue } = extractFirstPlotAndLastValue(inst);
      const payload = {
        kind: 'indicator',
        instanceId: id,
        plotKey: firstPlotKey,
        value: lastValue,
      };
      if (typeof options.onAddAlert === 'function') {
        options.onAddAlert(payload, inst);
      } else if (typeof widget?.openAlertEditor === 'function') {
        widget.openAlertEditor(payload);
      } else if (typeof options.mountAlertEditor === 'function') {
        options.mountAlertEditor(widget?.context, moreBtn, { source: payload });
      } else if (typeof openAlertDialog === 'function') {
        activeModal?.destroy?.();
        activeModal = openAlertDialog({
          source: { ...payload, title },
          widget,
          doc,
          container: options.modalContainer,
          onClose() {
            activeModal = null;
          },
        });
      } else {
        const mountAlertFn =
          widget?.mountAlertEditor ??
          globalThis.mountAlertEditor;
        if (typeof mountAlertFn === 'function') {
          mountAlertFn(widget?.context, moreBtn, { source: payload });
        } else if (typeof mountAlertEditor === 'function' && widget?.context) {
          mountAlertEditor(widget.context, moreBtn, { source: payload });
        }
      }
    });

    addMenuItem('주기별 표시 설정...', () => {
      activeModal?.destroy?.();
      activeModal = mountTimeframeVisibilityModal({
        title: `${title} - 주기별 표시 설정`,
        rule: rulesMap.get(id),
        doc,
        container: options.modalContainer,
        onSave(nextRule) {
          rulesMap.set(id, normalizeVisibilityRule(nextRule));
          applyVisibility();
          refresh();
          options.onVisibilityChange?.(exportVisibilityState());
          activeModal = null;
        },
        onClose() {
          activeModal = null;
        },
      });
    });

    addSeparator();

    const canMove = typeof chart?.moveIndicator === 'function' && policy.movable !== false;
    const moveLockReason = policy.movable === false
      ? '이 지표는 창 이동이 잠겨 있습니다'
      : '현재 차트에서 창 이동을 지원하지 않습니다';
    const moveLockShort = policy.movable === false ? '잠금' : '미지원';
    const moveUpAtTop = canMove && currentPane <= 0;
    addMenuItem(
      '위 창으로 이동',
      () => {
        chart?.moveIndicator?.(id, Math.max(0, currentPane - 1));
        refresh();
      },
      {
        disabled: !canMove || currentPane <= 0,
        reason: moveUpAtTop ? '이미 맨 위 창에 있어 위로 이동할 수 없습니다' : (!canMove ? moveLockReason : ''),
        shortReason: moveUpAtTop ? '맨 위 창' : (!canMove ? moveLockShort : ''),
      }
    );

    addMenuItem(
      '아래 창으로 이동',
      () => {
        chart?.moveIndicator?.(id, currentPane + 1);
        refresh();
      },
      {
        disabled: !canMove,
        reason: !canMove ? moveLockReason : '',
        shortReason: !canMove ? moveLockShort : '',
      }
    );

    addMenuItem(
      '새 창으로 이동',
      () => {
        const targetPane =
          options.newPaneTarget ??
          (paneCount !== undefined ? paneCount : 'new');
        chart?.moveIndicator?.(id, targetPane);
        refresh();
      },
      {
        disabled: !canMove,
        reason: !canMove ? moveLockReason : '',
        shortReason: !canMove ? moveLockShort : '',
      }
    );

    addSeparator();

    const canDuplicate = typeof chart?.addIndicator === 'function';
    addMenuItem(
      '복제',
      () => {
        const indicatorId = inst.indicatorId ?? id;
        const settings = getIndicatorSettings(inst);
        ensureIndicatorLevelsCallable(indicatorId);
        chart?.addIndicator?.(indicatorId, settings);
        refresh();
      },
      {
        disabled: !canDuplicate,
        reason: !canDuplicate ? '현재 차트에서 지표 복제를 지원하지 않습니다' : '',
        shortReason: !canDuplicate ? '미지원' : '',
      }
    );

    const indicatorIdForTpl = inst.indicatorId ?? id;
    const saveFnForTpl =
      options.saveIndicatorTemplate ??
      widget?.saveIndicatorTemplate ??
      globalThis.saveIndicatorTemplate;
    const canSaveTemplate =
      typeof saveFnForTpl === 'function' ||
      Boolean(storage && typeof storage.setItem === 'function');
    addMenuItem(
      '템플릿 저장',
      () => {
        const settings = getIndicatorSettings(inst);
        if (typeof saveFnForTpl === 'function') {
          saveFnForTpl({ indicatorId: indicatorIdForTpl, settings, instanceId: id, title }, inst);
          return;
        }
        const templates = readStoredTemplates(storage);
        templates[indicatorIdForTpl] = {
          indicatorId: indicatorIdForTpl,
          settings,
          savedAt: Date.now(),
        };
        writeStoredTemplates(storage, templates);
      },
      {
        disabled: !canSaveTemplate,
        reason: !canSaveTemplate ? '저장소를 사용할 수 없습니다' : '',
        shortReason: !canSaveTemplate ? '미지원' : '',
      }
    );

    const applyFnForTpl =
      options.applyIndicatorTemplate ??
      widget?.applyIndicatorTemplate ??
      globalThis.applyIndicatorTemplate;
    const hasStoredTemplate = Boolean(readStoredTemplates(storage)[indicatorIdForTpl]?.settings);
    const canApplyTemplate = typeof applyFnForTpl === 'function' || hasStoredTemplate;
    addMenuItem(
      '템플릿 적용',
      () => {
        if (typeof applyFnForTpl === 'function') {
          applyFnForTpl({ indicatorId: indicatorIdForTpl, instanceId: id, title }, inst);
          refresh();
          return;
        }
        const templates = readStoredTemplates(storage);
        const tpl = templates[indicatorIdForTpl];
        if (tpl && tpl.settings) {
          applySettingsToInstance(chart, inst, tpl.settings);
          refresh();
        }
      },
      {
        disabled: !canApplyTemplate,
        reason: !canApplyTemplate ? '저장된 템플릿이 없습니다. 먼저 템플릿 저장을 실행하세요.' : '',
        shortReason: !canApplyTemplate ? '저장본 없음' : '',
      }
    );

    addSeparator();

    const canRemove = policy.removable !== false;
    addMenuItem(
      '삭제',
      () => {
        const hadVisibility = manualHiddenSet.delete(id) || rulesMap.delete(id);
        knownIndicatorIds.delete(id);
        chart?.removeIndicator?.(id);
        refresh();
        if (hadVisibility) {
          options.onVisibilityChange?.(exportVisibilityState());
        }
      },
      {
        disabled: !canRemove,
        danger: true,
        reason: !canRemove ? '고정된 지표는 삭제할 수 없습니다' : '',
        shortReason: !canRemove ? '잠금' : '',
      }
    );

    function getEnabledItems() {
      return menuButtons.filter((b) => !b.disabled);
    }

    function onMenuKeyDown(event) {
      const key = event?.key;
      const enabled = getEnabledItems();
      if (enabled.length === 0) return;
      const currentIdx = enabled.indexOf(doc.activeElement);

      if (key === 'ArrowDown') {
        event.preventDefault?.();
        const nextIdx = currentIdx === -1 ? 0 : (currentIdx + 1) % enabled.length;
        enabled[nextIdx].focus?.();
      } else if (key === 'ArrowUp') {
        event.preventDefault?.();
        const prevIdx = currentIdx <= 0 ? enabled.length - 1 : currentIdx - 1;
        enabled[prevIdx].focus?.();
      } else if (key === 'Home') {
        event.preventDefault?.();
        enabled[0].focus?.();
      } else if (key === 'End') {
        event.preventDefault?.();
        enabled[enabled.length - 1].focus?.();
      } else if (key === 'Escape') {
        event.preventDefault?.();
        event.stopPropagation?.();
        closeOpenMenu({ restoreFocus: true });
      } else if (key === 'Tab') {
        closeOpenMenu();
      }
    }

    menuEl.addEventListener?.('keydown', onMenuKeyDown);

    const portalHost = options.modalContainer || doc?.body || null;
    const canPortal = Boolean(
      portalHost &&
      typeof portalHost.appendChild === 'function' &&
      typeof moreBtn?.getBoundingClientRect === 'function'
    );

    let onViewportChange = null;
    if (canPortal) {
      menuEl.className = 'il-menu il-menu--portal';
      portalHost.appendChild(menuEl);
      const positionPortalMenu = () => {
        const anchorRect = moreBtn.getBoundingClientRect();
        if (!anchorRect) return;
        const win = doc?.defaultView || globalThis;
        const vw = win?.innerWidth || doc?.documentElement?.clientWidth || 1024;
        const vh = win?.innerHeight || doc?.documentElement?.clientHeight || 768;
        const margin = 8;
        const gap = 4;
        const menuRect = typeof menuEl.getBoundingClientRect === 'function'
          ? menuEl.getBoundingClientRect()
          : null;
        const menuW = Math.min(Math.max(menuRect?.width || 196, 180), Math.max(120, vw - margin * 2));
        const rawH = menuRect?.height || 260;
        const maxH = Math.max(120, vh - margin * 2);
        const menuH = Math.min(rawH, maxH);

        // Prefer aligning menu's right edge with the button's right edge if it stays on-screen;
        // otherwise align left edge with button's left edge, then clamp strictly inside viewport.
        let left = anchorRect.right - menuW;
        if (left < margin) {
          left = anchorRect.left;
        }
        left = Math.max(margin, Math.min(left, vw - menuW - margin));

        const spaceBelow = vh - anchorRect.bottom - gap - margin;
        const spaceAbove = anchorRect.top - gap - margin;
        let top;
        if (spaceBelow >= menuH || spaceBelow >= spaceAbove) {
          top = anchorRect.bottom + gap;
          if (top + menuH > vh - margin) {
            top = Math.max(margin, vh - menuH - margin);
          }
        } else {
          top = Math.max(margin, anchorRect.top - menuH - gap);
        }

        if (menuEl.style) {
          menuEl.style.left = `${Math.round(left)}px`;
          menuEl.style.top = `${Math.round(top)}px`;
          menuEl.style.maxHeight = `${Math.round(maxH)}px`;
        }
      };
      positionPortalMenu();
      onViewportChange = () => {
        if (!openMenuState || openMenuState.menuEl !== menuEl) return;
        positionPortalMenu();
      };
      const win = doc?.defaultView || globalThis;
      win?.addEventListener?.('resize', onViewportChange);
      win?.addEventListener?.('scroll', onViewportChange, true);
    } else {
      rowEl.appendChild(menuEl);
    }

    rowEl.classList?.add?.('il-row--menu-open');
    moreBtn.setAttribute('aria-expanded', 'true');

    openMenuState = {
      menuEl,
      moreBtn,
      rowEl,
      onMenuKeyDown,
      onViewportChange,
    };
    rowCleanups.push(() => {
      for (const fn of itemListeners) fn();
    });

    const firstEnabled = getEnabledItems()[0];
    firstEnabled?.focus?.();
  }

  function updateValuesInPlace(barIndex) {
    if (destroyed || (rowValueEls.size === 0 && rowStatusEls.size === 0)) return;
    const indicators = getChartIndicators(chart);
    const currentMarket = getCurrentMarket();
    const currentInterval = getCurrentInterval();
    indicators.forEach((inst, idx) => {
      if (!inst || typeof inst.values !== 'function') return;
      const id = getIndicatorId(inst, idx);
      const valueEl = rowValueEls.get(id);
      if (valueEl) {
        const { lastValue } = extractFirstPlotAndLastValue(inst, barIndex);
        if (typeof lastValue === 'number' && Number.isFinite(lastValue)) {
          const formatted = formatLegendValue(lastValue);
          valueEl.textContent = formatted;
          valueEl.setAttribute('aria-label', `현재값 ${formatted}`);
        } else {
          valueEl.textContent = '';
          valueEl.setAttribute('aria-label', '현재값 없음');
        }
      }
      const statusEl = rowStatusEls.get(id);
      if (statusEl && isOpenInterestIndicator(inst, id)) {
        const hasValues = hasAnyFiniteIndicatorValue(inst);
        if (hasValues) {
          statusEl.textContent = '';
          statusEl.hidden = true;
          statusEl.setAttribute?.('hidden', '');
        } else {
          const notice = getOpenInterestEmptyNotice(currentMarket, currentInterval);
          statusEl.textContent = notice.short;
          statusEl.title = notice.detail;
          statusEl.hidden = false;
          statusEl.removeAttribute?.('hidden');
        }
      }
    });
  }

  function refresh() {
    if (destroyed) return;
    const focusedMeta = !openMenuState && doc.activeElement
      ? buttonMeta.get(doc.activeElement) ?? null
      : null;
    clearRows();

    const indicators = getChartIndicators(chart);
    const currentInterval = getCurrentInterval();

    indicators.forEach((inst, idx) => {
      if (!inst) return;
      const id = getIndicatorId(inst, idx);
      knownIndicatorIds.add(id);

      if (suppressCanvasLegend) {
        setCanvasLegendSuppressed(inst, true);
      }

      const title = getIndicatorTitle(inst, id);
      const inputsSummary = formatInputsSummary(inst);
      const policy = getIndicatorPolicy(inst);
      const swatchColor = getIndicatorColor(inst);
      const rule = rulesMap.get(id);
      if (typeof inst.visible === 'function' && isIntervalVisible(rule, currentInterval)) {
        const instVisible = inst.visible();
        if (instVisible === false) {
          manualHiddenSet.add(id);
        } else if (instVisible === true) {
          manualHiddenSet.delete(id);
        }
      }
      const manualHidden = manualHiddenSet.has(id);
      const visState = getIndicatorVisibilityState(
        rule,
        manualHidden,
        currentInterval
      );

      const rowEl = createEl(
        doc,
        'div',
        visState.visible ? 'il-row' : 'il-row il-row--hidden',
        undefined,
        { 'data-indicator-id': String(id) }
      );

      if (swatchColor) {
        const dotEl = createEl(doc, 'span', 'il-dot', undefined, {
          'aria-hidden': 'true',
        });
        if (dotEl.style) {
          dotEl.style.background = swatchColor;
        }
        rowEl.appendChild(dotEl);
      }

      const labelEl = createEl(doc, 'span', 'il-label');
      const koName = getKoreanIndicatorName(inst, title);
      const fullLabel = koName || title;
      const fullTooltip = inputsSummary ? `${fullLabel} (${inputsSummary})` : fullLabel;
      if (fullTooltip) labelEl.setAttribute?.('title', fullTooltip);
      const titleEl = createEl(doc, 'span', 'il-title', title);
      labelEl.appendChild(titleEl);
      if (inputsSummary) {
        const inputsEl = createEl(doc, 'span', 'il-inputs', inputsSummary);
        labelEl.appendChild(inputsEl);
      }
      if (typeof inst.values === 'function') {
        const { lastValue } = extractFirstPlotAndLastValue(inst);
        const hasFinite = typeof lastValue === 'number' && Number.isFinite(lastValue);
        const formattedValue = hasFinite ? formatLegendValue(lastValue) : '';
        const valueEl = createEl(doc, 'span', 'il-value', formattedValue, {
          'aria-label': hasFinite ? `현재값 ${formattedValue}` : '현재값 없음',
        });
        labelEl.appendChild(valueEl);
        rowValueEls.set(id, valueEl);

        if (isOpenInterestIndicator(inst, id)) {
          const hasAnyOi = hasAnyFiniteIndicatorValue(inst);
          const notice = getOpenInterestEmptyNotice(getCurrentMarket(), currentInterval);
          const statusEl = createEl(
            doc,
            'span',
            'il-status-note',
            hasAnyOi ? '' : notice.short,
            {
              role: 'status',
              title: notice.detail,
            }
          );
          if (hasAnyOi) {
            statusEl.hidden = true;
            statusEl.setAttribute?.('hidden', '');
          }
          labelEl.appendChild(statusEl);
          rowStatusEls.set(id, statusEl);
        }
      }

      const actionsEl = createEl(doc, 'span', 'il-actions');

      const eyeLabel = manualHidden ? `${title} 표시` : `${title} 숨기기`;
      const eyeTitle = !visState.visible && !manualHidden
        ? `${eyeLabel} (현재 주기에서 숨김 설정됨)`
        : eyeLabel;
      const eyeBtn = createActionButton(
        doc,
        'il-btn il-btn-eye',
        manualHidden ? 'eye-closed' : 'eye-open',
        {
          type: 'button',
          'aria-label': eyeLabel,
          'aria-pressed': String(manualHidden),
          title: eyeTitle,
        }
      );

      const settingsDisabled = policy.configurable === false;
      const settingsBtn = createActionButton(doc, 'il-btn il-btn-settings', 'settings', {
        type: 'button',
        'aria-label': `${title} 설정`,
        title: settingsDisabled
          ? `${title} 설정 불가 (설정을 변경할 수 없는 지표입니다)`
          : `${title} 설정`,
        'data-instance-id': String(id),
      });
      if (settingsDisabled) {
        settingsBtn.disabled = true;
        settingsBtn.setAttribute('aria-disabled', 'true');
        settingsBtn.setAttribute('data-disabled-reason', '설정을 변경할 수 없는 지표입니다');
      }

      const alertBtn = createActionButton(doc, 'il-btn il-btn-alert', 'alert', {
        type: 'button',
        'aria-label': `${title} 알림 추가`,
        title: `${title} 알림 추가`,
      });

      const removeDisabled = policy.removable === false;
      const removeBtn = createActionButton(doc, 'il-btn il-btn-remove', 'remove', {
        type: 'button',
        'aria-label': `${title} 삭제`,
        title: removeDisabled
          ? `${title} 삭제 불가 (고정된 지표는 삭제할 수 없습니다)`
          : `${title} 삭제`,
      });
      if (removeDisabled) {
        removeBtn.disabled = true;
        removeBtn.setAttribute('aria-disabled', 'true');
        removeBtn.setAttribute('data-disabled-reason', '고정된 지표는 삭제할 수 없습니다');
      }

      const moreBtn = createActionButton(doc, 'il-btn il-btn-more', 'more', {
        type: 'button',
        'aria-label': `${title} 더보기`,
        'aria-haspopup': 'menu',
        'aria-expanded': 'false',
        title: `${title} 더보기 메뉴`,
      });

      const idKey = String(id);
      for (const [btnClass, btn] of [
        ['il-btn-eye', eyeBtn],
        ['il-btn-settings', settingsBtn],
        ['il-btn-alert', alertBtn],
        ['il-btn-remove', removeBtn],
        ['il-btn-more', moreBtn],
      ]) {
        const meta = { id: idKey, btnClass };
        buttonMeta.set(btn, meta);
        rowButtonsByKey.set(`${idKey}::${btnClass}`, btn);
      }

      const onEyeClick = (event) => {
        event?.stopPropagation?.();
        if (manualHiddenSet.has(id)) {
          manualHiddenSet.delete(id);
        } else {
          manualHiddenSet.add(id);
        }
        applyVisibility();
        refresh();
        options.onVisibilityChange?.(exportVisibilityState());
      };

      const onSettingsClick = (event) => {
        event?.stopPropagation?.();
        if (settingsBtn.disabled) return;
        closeOpenMenu();
        pendingSettingsInstanceId = String(id);
        if (typeof options.onOpenSettings === 'function') {
          options.onOpenSettings(inst, settingsBtn);
          return;
        }
        if (typeof widget?.openIndicatorSettings === 'function') {
          widget.openIndicatorSettings(id);
          return;
        }
        const mountSettingsFn =
          options.mountIndicatorSettings ??
          widget?.mountIndicatorSettings ??
          globalThis.mountIndicatorSettings;
        if (typeof mountSettingsFn === 'function') {
          mountSettingsFn(widget?.context, settingsBtn, { instanceId: id });
        } else if (typeof mountIndicatorSettings === 'function' && widget?.context) {
          mountIndicatorSettings(widget.context, settingsBtn, {
            instanceId: id,
            onChange: () => refresh(),
          });
        }
      };

      const onAlertClick = (event) => {
        event?.stopPropagation?.();
        closeOpenMenu();
        const { firstPlotKey, lastValue } = extractFirstPlotAndLastValue(inst);
        const payload = {
          kind: 'indicator',
          instanceId: id,
          plotKey: firstPlotKey,
          value: lastValue,
        };
        if (typeof options.onAddAlert === 'function') {
          options.onAddAlert(payload, inst);
        } else if (typeof widget?.openAlertEditor === 'function') {
          widget.openAlertEditor(payload);
        } else if (typeof options.mountAlertEditor === 'function') {
          options.mountAlertEditor(widget?.context, alertBtn, { source: payload });
        } else if (typeof openAlertDialog === 'function') {
          activeModal?.destroy?.();
          activeModal = openAlertDialog({
            source: { ...payload, title },
            widget,
            doc,
            container: options.modalContainer,
            onClose() {
              activeModal = null;
            },
          });
        } else {
          const mountAlertFn =
            widget?.mountAlertEditor ??
            globalThis.mountAlertEditor;
          if (typeof mountAlertFn === 'function') {
            mountAlertFn(widget?.context, alertBtn, { source: payload });
          } else if (typeof mountAlertEditor === 'function' && widget?.context) {
            mountAlertEditor(widget.context, alertBtn, { source: payload });
          }
        }
      };

      const onRemoveClick = (event) => {
        event?.stopPropagation?.();
        if (removeBtn.disabled) return;
        closeOpenMenu();
        const hadVisibility = manualHiddenSet.delete(id) || rulesMap.delete(id);
        knownIndicatorIds.delete(id);
        chart?.removeIndicator?.(id);
        refresh();
        if (hadVisibility) {
          options.onVisibilityChange?.(exportVisibilityState());
        }
      };

      const onMoreClick = (event) => {
        event?.stopPropagation?.();
        openMoreMenu(inst, title, rowEl, moreBtn);
      };

      eyeBtn.addEventListener?.('click', onEyeClick);
      settingsBtn.addEventListener?.('click', onSettingsClick);
      alertBtn.addEventListener?.('click', onAlertClick);
      removeBtn.addEventListener?.('click', onRemoveClick);
      moreBtn.addEventListener?.('click', onMoreClick);

      rowCleanups.push(() => {
        eyeBtn.removeEventListener?.('click', onEyeClick);
        settingsBtn.removeEventListener?.('click', onSettingsClick);
        alertBtn.removeEventListener?.('click', onAlertClick);
        removeBtn.removeEventListener?.('click', onRemoveClick);
        moreBtn.removeEventListener?.('click', onMoreClick);
      });

      actionsEl.appendChild(eyeBtn);
      actionsEl.appendChild(settingsBtn);
      actionsEl.appendChild(alertBtn);
      actionsEl.appendChild(removeBtn);
      actionsEl.appendChild(moreBtn);

      rowEl.appendChild(labelEl);
      rowEl.appendChild(actionsEl);
      const paneIdx = getIndicatorPaneIndex(inst);
      const targetContainer = resolveRowContainer(paneIdx);
      targetContainer.appendChild(rowEl);
    });

    if (focusedMeta) {
      const nextBtn = rowButtonsByKey.get(`${focusedMeta.id}::${focusedMeta.btnClass}`);
      if (nextBtn && !nextBtn.disabled && typeof nextBtn.focus === 'function') {
        nextBtn.focus();
      }
    }
  }

  function importVisibilityState(data) {
    manualHiddenSet.clear();
    rulesMap.clear();
    if (data && typeof data === 'object') {
      const hiddenList = data.manualHidden;
      if (Array.isArray(hiddenList) || hiddenList instanceof Set) {
        for (const id of hiddenList) {
          if (id != null) manualHiddenSet.add(id);
        }
      }
      const rules = data.rules;
      if (rules && typeof rules === 'object') {
        const entries = rules instanceof Map ? rules.entries() : Object.entries(rules);
        for (const [id, rule] of entries) {
          rulesMap.set(id, normalizeVisibilityRule(rule));
        }
      }
    }
    applyVisibility();
    refresh();
  }

  function handleObjectsChange() {
    if (destroyed || isApplyingVisibility) return;
    // If any newly added/restored indicator already has a stored visibility rule
    // or manualHidden flag, enforce it before refresh() reads inst.visible().
    const indicators = getChartIndicators(chart);
    let needsApply = false;
    for (let i = 0; i < indicators.length; i += 1) {
      const inst = indicators[i];
      if (!inst) continue;
      const id = getIndicatorId(inst, i);
      if (!knownIndicatorIds.has(id) && (manualHiddenSet.has(id) || rulesMap.has(id))) {
        needsApply = true;
        break;
      }
    }
    if (needsApply) {
      applyVisibility();
    }
    refresh();
  }

  function handleIndicatorRemoved(payload) {
    const removedId =
      payload?.id ?? payload?.instanceId ?? (typeof payload === 'string' ? payload : undefined);
    let hadVisibility = false;
    if (removedId != null) {
      knownIndicatorIds.delete(removedId);
      const removedHidden = manualHiddenSet.delete(removedId);
      const removedRule = rulesMap.delete(removedId);
      hadVisibility = removedHidden || removedRule;
    }
    refresh();
    if (hadVisibility) {
      options.onVisibilityChange?.(exportVisibilityState());
    }
  }

  function handleStateRestoreEnd() {
    if (destroyed) return;
    applyVisibility();
    refresh();
  }

  function handleIntervalChange() {
    if (destroyed) return;
    applyVisibility();
    refresh();
  }

  function handleCrosshairReadout(event) {
    if (destroyed) return;
    updateValuesInPlace(event?.index ?? null);
  }

  function handleDataLoaded() {
    if (destroyed) return;
    updateValuesInPlace(null);
  }

  const unsubs = [
    subscribe(chart, 'objects:change', handleObjectsChange),
    subscribe(chart, 'indicatorRemoved', handleIndicatorRemoved),
    subscribe(chart, 'state:restore:end', handleStateRestoreEnd),
    subscribe(chart, 'paneMoved', refresh),
    subscribe(chart, 'paneAdded', refresh),
    subscribe(chart, 'paneRemoved', refresh),
    subscribe(chart, 'paneCollapsed', refresh),
    subscribe(chart, 'paneMaximized', refresh),
    subscribe(chart, 'resize', () => {
      syncCanvasLegendSuppression();
      syncSubpanePositions();
    }),
    subscribe(chart, 'crosshair:readout', handleCrosshairReadout),
    subscribe(chart, 'data', handleDataLoaded),
    subscribe(chart, 'indicator:data-status', handleDataLoaded),
    subscribe(widget, 'interval', handleIntervalChange),
    subscribe(widget, 'symbol', handleDataLoaded),
    subscribe(widget, 'data', handleDataLoaded),
    subscribe(widget, 'state:restore:end', handleStateRestoreEnd),
  ];

  const Observer =
    widget?.root?.ownerDocument?.defaultView?.MutationObserver || globalThis.MutationObserver;
  const visibilityTabHandle =
    (widget?.root || widget?.context?.overlays?.layer) && typeof Observer === 'function'
      ? attachIndicatorSettingsVisibilityTab(widget, {
          getRule: (id) => rulesMap.get(id),
          setRule: (id, r) => {
            rulesMap.set(id, normalizeVisibilityRule(r));
          },
          getPendingInstanceId: () => pendingSettingsInstanceId,
          onApply: () => {
            applyVisibility();
            refresh();
            options.onVisibilityChange?.(exportVisibilityState());
          },
        })
      : null;

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    for (const tid of timers) {
      clearTimeout(tid);
    }
    timers.clear();

    for (const unsub of unsubs) {
      try {
        unsub?.();
      } catch {}
    }
    unsubs.length = 0;

    if (suppressCanvasLegend) {
      for (const inst of getChartIndicators(chart)) {
        setCanvasLegendSuppressed(inst, false);
      }
    }

    doc.removeEventListener?.('click', handleDocClick);
    doc.removeEventListener?.('keydown', handleDocKeyDown);

    visibilityTabHandle?.destroy?.();

    activeModal?.destroy?.();
    activeModal = null;

    for (const evtName of blockedRootEvents) {
      root.removeEventListener?.(evtName, stopChartPointerCapture);
    }

    clearRows();
    removeEl(root);
  }

  applyVisibility();
  refresh();

  return {
    element: root,
    refresh,
    exportVisibilityState,
    importVisibilityState,
    destroy,
  };
}
