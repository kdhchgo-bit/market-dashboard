/**
 * Indicator Timeframe Visibility (주기별 표시)
 *
 * Manages per-indicator interval visibility rules independently from
 * manual eye-button hiding (`manualHidden`), so switching chart intervals
 * never clobbers an indicator the user manually hid.
 */

import { INDICATOR_PARAM_KO } from './indicator-param-ko.js';

export const STANDARD_INTERVALS = Object.freeze([
  '1m',
  '3m',
  '5m',
  '15m',
  '30m',
  '1h',
  '2h',
  '4h',
  '1d',
  '1w',
]);

const STYLE_ATTR = 'data-indicator-visibility-style';

const MODAL_CSS = `
.iv-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(8, 12, 18, 0.72);
  backdrop-filter: blur(2px);
}

.iv-modal {
  width: min(400px, calc(100vw - 24px));
  min-width: min(360px, calc(100vw - 24px));
  max-width: min(560px, calc(100vw - 24px));
  max-height: min(580px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  border: 1px solid var(--border, #2b3440);
  border-radius: 8px;
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  font-size: 13px;
  line-height: 1.4;
}

.iv-modal-header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border, #2b3440);
}

.iv-modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--text, #e8edf5);
}

.iv-modal-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, #aeb9c8);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.iv-modal-close:hover {
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
}

.iv-modal-close:focus-visible,
.iv-btn:focus-visible,
.iv-checkbox:focus-visible {
  outline: 2px solid var(--accent, #f7bf69);
  outline-offset: 1px;
}

.iv-modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px;
}

.iv-all-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 6px 10px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 6px;
  background: var(--surface, #171e28);
  font-weight: 500;
  cursor: pointer;
  user-select: none;
}

.iv-intervals-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.iv-intervals-grid.iv-intervals--all {
  opacity: 0.65;
}

.iv-interval-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 4px 10px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 5px;
  background: var(--surface, #171e28);
  cursor: pointer;
  user-select: none;
}

.iv-interval-item:hover {
  border-color: var(--accent, #f7bf69);
}

.iv-checkbox {
  margin: 0;
  accent-color: var(--accent, #f7bf69);
  cursor: pointer;
}

.iv-modal-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--border, #2b3440);
}

.iv-btn {
  height: 30px;
  padding: 0 14px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 5px;
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.iv-btn:hover {
  border-color: var(--muted, #aeb9c8);
}

.iv-btn-save {
  border-color: var(--accent, #f7bf69);
  background: var(--accent, #f7bf69);
  color: #11161f;
  font-weight: 600;
}

.iv-btn-save:hover {
  filter: brightness(1.06);
}

.iv-indset-pane {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 8px 0;
}

.iv-indset-hint {
  margin: 0;
  font-size: 11px;
  color: var(--muted, #aeb9c8);
}
`;

let modalIdCounter = 0;

function normalizeIntervalList(rawIntervals) {
  if (!rawIntervals) return [];
  const iterable = rawIntervals instanceof Set || Array.isArray(rawIntervals)
    ? rawIntervals
    : null;
  if (!iterable) return [];

  const seen = new Set();
  const out = [];
  for (const item of iterable) {
    if (typeof item !== 'string' && typeof item !== 'number') continue;
    const trimmed = String(item).trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Normalize any visibility rule input into `{ mode: 'all' | 'intervals', intervals: string[] }`.
 */
export function normalizeVisibilityRule(rule) {
  if (rule == null || rule === true || rule === 'all') {
    return { mode: 'all', intervals: [] };
  }

  if (Array.isArray(rule) || rule instanceof Set) {
    return {
      mode: 'intervals',
      intervals: normalizeIntervalList(rule),
    };
  }

  if (typeof rule === 'object') {
    const intervals = normalizeIntervalList(rule.intervals);
    if (rule.mode === 'all' || rule.all === true) {
      return { mode: 'all', intervals };
    }
    if (rule.mode === 'intervals' || rule.all === false || rule.intervals != null) {
      return { mode: 'intervals', intervals };
    }
  }

  return { mode: 'all', intervals: [] };
}

/**
 * Return whether an indicator with `rule` should be visible on `interval`.
 */
export function isIntervalVisible(rule, interval) {
  const normalized = normalizeVisibilityRule(rule);
  if (normalized.mode === 'all') {
    return true;
  }
  if (interval == null) {
    return false;
  }
  const key = String(interval).trim();
  if (!key) {
    return false;
  }
  return normalized.intervals.includes(key);
}

/**
 * Compute combined visibility state keeping `manualHidden` and `intervalHidden` separate.
 */
export function getIndicatorVisibilityState(rule, manualHidden, currentInterval) {
  const isManualHidden = Boolean(manualHidden);
  const intervalVisible = isIntervalVisible(rule, currentInterval);
  const isIntervalHidden = !intervalVisible;
  return {
    visible: !isManualHidden && intervalVisible,
    manualHidden: isManualHidden,
    intervalHidden: isIntervalHidden,
  };
}

function getRuleForKey(rulesMap, key) {
  if (!rulesMap || key == null) return undefined;
  if (typeof rulesMap.get === 'function') {
    return rulesMap.get(key);
  }
  if (typeof rulesMap === 'object') {
    return rulesMap[key];
  }
  return undefined;
}

function isKeyManuallyHidden(manualHiddenSet, key) {
  if (!manualHiddenSet || key == null) return false;
  if (typeof manualHiddenSet.has === 'function') {
    return manualHiddenSet.has(key);
  }
  if (typeof manualHiddenSet.get === 'function') {
    return Boolean(manualHiddenSet.get(key));
  }
  if (Array.isArray(manualHiddenSet)) {
    return manualHiddenSet.includes(key);
  }
  if (typeof manualHiddenSet === 'object') {
    return Boolean(manualHiddenSet[key]);
  }
  return false;
}

function extractIndicatorEntries(chart) {
  if (!chart) return [];

  let source = null;
  if (typeof chart.getIndicators === 'function') {
    source = chart.getIndicators();
  } else if (typeof chart.listIndicators === 'function') {
    source = chart.listIndicators();
  } else if (typeof chart.indicators === 'function') {
    source = chart.indicators();
  } else if (chart.indicators != null) {
    source = chart.indicators;
  } else if (chart instanceof Map || Array.isArray(chart)) {
    source = chart;
  }

  if (!source) return [];

  if (source instanceof Map) {
    return Array.from(source.entries());
  }

  if (Array.isArray(source)) {
    return source.map((inst, idx) => {
      const key = inst?.id ?? inst?.instanceId ?? inst?.key ?? inst?.indicatorId ?? inst?.name ?? String(idx);
      return [key, inst];
    });
  }

  if (typeof source === 'object') {
    return Object.entries(source);
  }

  return [];
}

/**
 * Apply timeframe visibility rules and manual eye-button state to all indicators on `chart`.
 * Calls `inst.setVisible(!manualHidden && isIntervalVisible(rule, currentInterval))`.
 */
export function applyIndicatorVisibility(chart, rulesMap, manualHiddenSet, currentInterval) {
  const entries = extractIndicatorEntries(chart);
  const results = [];

  for (const [key, inst] of entries) {
    if (!inst || typeof inst.setVisible !== 'function') continue;

    const rule = getRuleForKey(rulesMap, key);
    const manualHidden = isKeyManuallyHidden(manualHiddenSet, key);
    const state = getIndicatorVisibilityState(rule, manualHidden, currentInterval);

    inst.setVisible(state.visible);
    results.push({
      key,
      visible: state.visible,
      manualHidden: state.manualHidden,
      intervalHidden: state.intervalHidden,
    });
  }

  return results;
}

function ensureStyle(doc) {
  if (!doc?.head) return null;
  const existing = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (existing) return existing;

  const styleEl = doc.createElement('style');
  styleEl.setAttribute(STYLE_ATTR, '1');
  styleEl.textContent = MODAL_CSS;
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

/**
 * Mount an accessible modal dialog for editing an indicator's timeframe visibility rule.
 */
export function mountTimeframeVisibilityModal({
  title = '주기별 표시 설정',
  rule,
  onSave,
  onClose,
  intervals = STANDARD_INTERVALS,
  doc = globalThis.document,
  container,
} = {}) {
  const normalized = normalizeVisibilityRule(rule);
  const availableIntervals = normalizeIntervalList(intervals);
  const intervalOptions = availableIntervals.length > 0
    ? availableIntervals
    : [...STANDARD_INTERVALS];

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      element: null,
      getRule: () => ({ ...normalized, intervals: [...normalized.intervals] }),
      close() {},
      destroy() {},
    };
  }

  const mountTarget = container || doc.body || doc.documentElement;
  if (!mountTarget || typeof mountTarget.appendChild !== 'function') {
    return {
      element: null,
      getRule: () => ({ ...normalized, intervals: [...normalized.intervals] }),
      close() {},
      destroy() {},
    };
  }

  ensureStyle(doc);

  const previouslyFocused = doc.activeElement || null;
  const titleId = `iv-modal-title-${++modalIdCounter}`;

  const backdrop = createEl(doc, 'div', 'iv-modal-backdrop');
  const dialog = createEl(doc, 'div', 'iv-modal', undefined, {
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': titleId,
    tabindex: '-1',
  });

  const header = createEl(doc, 'div', 'iv-modal-header');
  const titleEl = createEl(doc, 'h2', 'iv-modal-title', title, { id: titleId });
  const closeBtn = createEl(doc, 'button', 'iv-modal-close', '×', {
    type: 'button',
    'aria-label': '닫기',
  });
  header.appendChild(titleEl);
  header.appendChild(closeBtn);

  const body = createEl(doc, 'div', 'iv-modal-body');

  const allLabel = createEl(doc, 'label', 'iv-all-toggle');
  const allCheckbox = createEl(doc, 'input', 'iv-checkbox', undefined, {
    type: 'checkbox',
    'data-iv-all': 'true',
  });
  allCheckbox.checked = normalized.mode === 'all';
  const allText = createEl(doc, 'span', 'iv-all-label', '모든 주기');
  allLabel.appendChild(allCheckbox);
  allLabel.appendChild(allText);

  const grid = createEl(doc, 'div', 'iv-intervals-grid');
  const intervalCheckboxes = [];

  for (const iv of intervalOptions) {
    const itemLabel = createEl(doc, 'label', 'iv-interval-item');
    const cb = createEl(doc, 'input', 'iv-checkbox', undefined, {
      type: 'checkbox',
      value: iv,
      'data-interval': iv,
    });
    cb.checked = normalized.mode === 'all'
      ? true
      : normalized.intervals.includes(iv);
    const labelSpan = createEl(doc, 'span', 'iv-interval-label', iv);
    itemLabel.appendChild(cb);
    itemLabel.appendChild(labelSpan);
    grid.appendChild(itemLabel);
    intervalCheckboxes.push(cb);
  }

  function syncGridState() {
    if (allCheckbox.checked) {
      grid.classList?.add?.('iv-intervals--all');
    } else {
      grid.classList?.remove?.('iv-intervals--all');
    }
  }
  syncGridState();

  body.appendChild(allLabel);
  body.appendChild(grid);

  const footer = createEl(doc, 'div', 'iv-modal-footer');
  const cancelBtn = createEl(doc, 'button', 'iv-btn iv-btn-cancel', '취소', {
    type: 'button',
  });
  const saveBtn = createEl(doc, 'button', 'iv-btn iv-btn-save', '저장', {
    type: 'button',
  });
  footer.appendChild(cancelBtn);
  footer.appendChild(saveBtn);

  dialog.appendChild(header);
  dialog.appendChild(body);
  dialog.appendChild(footer);
  backdrop.appendChild(dialog);

  let closed = false;

  function getRule() {
    if (allCheckbox.checked) {
      return { mode: 'all', intervals: [] };
    }
    const selected = intervalCheckboxes
      .filter((cb) => cb.checked)
      .map((cb) => cb.value || cb.getAttribute?.('data-interval'))
      .filter(Boolean);
    return { mode: 'intervals', intervals: selected };
  }

  function handleAllChange() {
    if (allCheckbox.checked) {
      for (const cb of intervalCheckboxes) {
        cb.checked = true;
      }
    }
    syncGridState();
  }

  function handleIntervalChange() {
    if (allCheckbox.checked) {
      allCheckbox.checked = false;
    }
    syncGridState();
  }

  function cleanup() {
    if (closed) return false;
    closed = true;

    allCheckbox.removeEventListener?.('change', handleAllChange);
    for (const cb of intervalCheckboxes) {
      cb.removeEventListener?.('change', handleIntervalChange);
    }
    closeBtn.removeEventListener?.('click', handleCancel);
    cancelBtn.removeEventListener?.('click', handleCancel);
    saveBtn.removeEventListener?.('click', handleSave);
    backdrop.removeEventListener?.('click', handleBackdropClick);
    doc.removeEventListener?.('keydown', handleKeyDown);

    if (typeof backdrop.remove === 'function') {
      backdrop.remove();
    } else {
      backdrop.parentNode?.removeChild?.(backdrop);
    }

    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      previouslyFocused.focus();
    }
    return true;
  }

  function handleCancel() {
    if (!cleanup()) return;
    onClose?.();
  }

  function handleSave() {
    const nextRule = getRule();
    if (!cleanup()) return;
    onSave?.(nextRule);
  }

  function handleBackdropClick(event) {
    if (event?.target === backdrop) {
      handleCancel();
    }
  }

  function handleKeyDown(event) {
    if (event?.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      handleCancel();
    }
  }

  allCheckbox.addEventListener?.('change', handleAllChange);
  for (const cb of intervalCheckboxes) {
    cb.addEventListener?.('change', handleIntervalChange);
  }
  closeBtn.addEventListener?.('click', handleCancel);
  cancelBtn.addEventListener?.('click', handleCancel);
  saveBtn.addEventListener?.('click', handleSave);
  backdrop.addEventListener?.('click', handleBackdropClick);
  doc.addEventListener?.('keydown', handleKeyDown);

  mountTarget.appendChild(backdrop);
  if (typeof allCheckbox.focus === 'function') {
    allCheckbox.focus();
  }

  return {
    element: backdrop,
    getRule,
    close: handleCancel,
    destroy: cleanup,
  };
}

function listLiveIndicatorIds(widget) {
  const chart = widget?.chart;
  if (!chart) return [];
  const raw =
    typeof chart.indicators === 'function'
      ? chart.indicators()
      : typeof chart.getIndicators === 'function'
        ? chart.getIndicators()
        : Array.isArray(chart.indicators)
          ? chart.indicators
          : [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((inst) => inst?.id ?? inst?.instanceId ?? inst?.key ?? inst?.indicatorId ?? null)
    .filter((id) => id != null)
    .map((id) => String(id));
}

function resolveSettingsInstanceId(dialog, widget, getPendingInstanceId) {
  // 1. Explicit attribute on the dialog itself (never stale).
  const dialogAttr =
    dialog?.getAttribute?.('data-instance-id') ||
    dialog?.dataset?.instanceId ||
    null;
  if (dialogAttr) return String(dialogAttr);

  const dialogWithAttr = dialog?.querySelector?.('[data-instance-id]') || null;
  const dialogNestedAttr =
    dialogWithAttr?.dataset?.instanceId ||
    dialogWithAttr?.getAttribute?.('data-instance-id') ||
    null;
  if (dialogNestedAttr) return String(dialogNestedAttr);

  // 2. Match real openalgo-charts input idPrefix `oac-ind-${instanceId}-<field>`
  // against live chart indicator IDs (handles multi-hyphen field keys like `style-color`).
  const liveIds = listLiveIndicatorIds(widget);
  const dialogIdNodes = dialog?.querySelectorAll?.('[id]') || [];
  if (liveIds.length > 0 && dialogIdNodes.length > 0) {
    const sortedLiveIds = [...liveIds].sort((a, b) => b.length - a.length);
    for (const node of dialogIdNodes) {
      const nodeId = node?.id || node?.getAttribute?.('id') || '';
      if (!nodeId.startsWith('oac-ind-')) continue;
      for (const liveId of sortedLiveIds) {
        if (nodeId.startsWith(`oac-ind-${liveId}-`) || nodeId === `oac-ind-${liveId}`) {
          return liveId;
        }
      }
    }
  }

  // 3. Pending instanceId recorded by the legend's gear button right before opening settings.
  const pendingId = typeof getPendingInstanceId === 'function' ? getPendingInstanceId() : null;
  if (pendingId != null) {
    const pendingStr = String(pendingId);
    if (liveIds.length === 0 || liveIds.includes(pendingStr)) {
      return pendingStr;
    }
  }

  // 4. Fallback regex on dialog/widget `[id]` nodes (supports mock DOM tests without chart.indicators).
  const scope = dialog || widget?.root;
  const idNodes = scope?.querySelectorAll?.('[id]') || [];
  for (const node of idNodes) {
    const id = node?.id || node?.getAttribute?.('id') || '';
    const match = /^oac-ind-(.+)-[^-]*$/.exec(id);
    if (match && match[1]) {
      return match[1];
    }
  }

  // 5. Fallback to `[data-instance-id]` on widget.root (set by openalgo-charts canvas legend gear).
  const rootWithAttr = widget?.root?.querySelector?.('[data-instance-id]') || null;
  const rootDataset =
    rootWithAttr?.dataset?.instanceId ||
    rootWithAttr?.getAttribute?.('data-instance-id') ||
    null;
  if (rootDataset) return String(rootDataset);

  // 6. Single-indicator fallback.
  if (liveIds.length === 1) {
    return liveIds[0];
  }

  return null;
}

function setElementVisible(el, visible) {
  if (!el) return;
  el.hidden = !visible;
  if (el.style) {
    el.style.display = visible ? '' : 'none';
  }
}

function findOkButton(dialog) {
  const primary = dialog?.querySelector?.('.oac-btn--primary');
  if (primary) return primary;
  const buttons = dialog?.querySelectorAll?.('button') || [];
  for (const btn of buttons) {
    const label = String(btn.textContent || '').trim();
    if (label === 'OK' || label === '확인' || label === '저장') {
      return btn;
    }
  }
  return null;
}

function attachVisibilityTabToDialog(
  dialog,
  widget,
  { getRule, setRule, onApply, getPendingInstanceId }
) {
  if (!dialog || dialog.hasAttribute?.('data-iv-tab-attached')) return;

  const doc = dialog.ownerDocument || widget?.root?.ownerDocument || globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') return;

  const pane = dialog.querySelector?.('.oac-indset__pane') || null;
  if (!pane) return;

  const instanceId = resolveSettingsInstanceId(dialog, widget, getPendingInstanceId);
  if (!instanceId) return;

  dialog.setAttribute?.('data-iv-tab-attached', '1');
  dialog.setAttribute?.('data-iv-instance-id', instanceId);
  ensureStyle(doc);

  let tabsRow = dialog.querySelector?.('.oac-tabs') || null;
  const otherTabs = [];

  if (tabsRow) {
    const existing = tabsRow.querySelectorAll?.('.oac-tab') || [];
    for (const tab of existing) {
      otherTabs.push(tab);
    }
  } else {
    tabsRow = createEl(doc, 'div', 'oac-tabs oac-tabs--row', undefined, {
      role: 'tablist',
      'aria-orientation': 'horizontal',
    });
    const settingsTab = createEl(doc, 'button', 'oac-tab', '설정', {
      type: 'button',
      role: 'tab',
      'aria-selected': 'true',
      'data-tab': 'settings',
    });
    settingsTab.tabIndex = 0;
    tabsRow.appendChild(settingsTab);
    otherTabs.push(settingsTab);

    const parent = pane.parentNode || dialog.querySelector?.('.oac-dialog__body') || dialog;
    if (typeof parent.insertBefore === 'function' && pane.parentNode === parent) {
      parent.insertBefore(tabsRow, pane);
    } else {
      parent.appendChild(tabsRow);
    }
  }

  const visTab = createEl(doc, 'button', 'oac-tab', '표시', {
    type: 'button',
    role: 'tab',
    'aria-selected': 'false',
    'data-tab': 'visibility',
  });
  visTab.tabIndex = -1;
  tabsRow.appendChild(visTab);

  const normalized = normalizeVisibilityRule(getRule?.(instanceId));
  const visPane = createEl(doc, 'div', 'iv-indset-pane', undefined, {
    role: 'tabpanel',
    'aria-label': '주기별 표시',
  });
  setElementVisible(visPane, false);

  const allLabel = createEl(doc, 'label', 'iv-all-toggle');
  const allCheckbox = createEl(doc, 'input', 'iv-checkbox', undefined, {
    type: 'checkbox',
    'data-iv-all': 'true',
  });
  allCheckbox.checked = normalized.mode === 'all';
  allLabel.appendChild(allCheckbox);
  allLabel.appendChild(createEl(doc, 'span', 'iv-all-label', '모든 주기'));

  const grid = createEl(doc, 'div', 'iv-intervals-grid');
  const intervalCheckboxes = [];
  for (const iv of STANDARD_INTERVALS) {
    const itemLabel = createEl(doc, 'label', 'iv-interval-item');
    const cb = createEl(doc, 'input', 'iv-checkbox', undefined, {
      type: 'checkbox',
      value: iv,
      'data-interval': iv,
    });
    cb.checked = normalized.mode === 'all' ? true : normalized.intervals.includes(iv);
    itemLabel.appendChild(cb);
    itemLabel.appendChild(createEl(doc, 'span', 'iv-interval-label', iv));
    grid.appendChild(itemLabel);
    intervalCheckboxes.push(cb);
  }

  function syncGridState() {
    if (allCheckbox.checked) {
      grid.classList?.add?.('iv-intervals--all');
    } else {
      grid.classList?.remove?.('iv-intervals--all');
    }
  }
  syncGridState();

  visPane.appendChild(allLabel);
  visPane.appendChild(grid);

  const paneParent = pane.parentNode || dialog.querySelector?.('.oac-dialog__body') || dialog;
  paneParent.appendChild(visPane);

  function readRule() {
    if (allCheckbox.checked) {
      return { mode: 'all', intervals: [] };
    }
    const selected = intervalCheckboxes
      .filter((cb) => cb.checked)
      .map((cb) => cb.value || cb.getAttribute?.('data-interval'))
      .filter(Boolean);
    return { mode: 'intervals', intervals: selected };
  }

  function commitRule() {
    const nextRule = readRule();
    setRule?.(instanceId, nextRule);
    onApply?.(instanceId, nextRule);
  }

  function showVisibilityPane() {
    for (const tab of otherTabs) {
      tab.setAttribute?.('aria-selected', 'false');
      tab.tabIndex = -1;
    }
    visTab.setAttribute?.('aria-selected', 'true');
    visTab.tabIndex = 0;
    setElementVisible(pane, false);
    setElementVisible(visPane, true);
  }

  function showSettingsPane(activeTab) {
    visTab.setAttribute?.('aria-selected', 'false');
    visTab.tabIndex = -1;
    if (activeTab) {
      activeTab.setAttribute?.('aria-selected', 'true');
      activeTab.tabIndex = 0;
    }
    setElementVisible(visPane, false);
    setElementVisible(pane, true);
  }

  const allTabs = [...otherTabs, visTab];
  visTab.addEventListener?.('click', () => {
    showVisibilityPane();
  });
  visTab.addEventListener?.('keydown', (event) => {
    const key = event?.key;
    if (key === 'ArrowLeft' || key === 'Home') {
      event.preventDefault?.();
      const target = key === 'Home' ? allTabs[0] : allTabs[allTabs.length - 2];
      target?.focus?.();
      target?.click?.();
    } else if (key === 'ArrowRight' || key === 'End') {
      event.preventDefault?.();
      const target = key === 'End' ? visTab : allTabs[0];
      target?.focus?.();
      if (target !== visTab) target?.click?.();
    }
  });

  for (const tab of otherTabs) {
    tab.addEventListener?.('click', () => {
      showSettingsPane(tab);
    });
  }

  allCheckbox.addEventListener?.('change', () => {
    if (allCheckbox.checked) {
      for (const cb of intervalCheckboxes) {
        cb.checked = true;
      }
    }
    syncGridState();
    commitRule();
  });

  for (const cb of intervalCheckboxes) {
    cb.addEventListener?.('change', () => {
      if (allCheckbox.checked) {
        allCheckbox.checked = false;
      }
      syncGridState();
      commitRule();
    });
  }

  const okBtn = findOkButton(dialog);
  okBtn?.addEventListener?.('click', () => {
    commitRule();
  });
}

/** 스타일 탭의 선 이름 머리글(.oac-head)은 라이브러리가 translate 를 거치지 않을 때 직접 한국어로 바꾼다. */
function localizeIndicatorStyleHeads(dialog) {
  const heads = dialog?.querySelectorAll?.('.oac-indset__pane .oac-head') || [];
  for (const head of heads) {
    if (head.children?.length) continue;
    const raw = String(head.textContent || '').trim();
    if (raw && Object.hasOwn(INDICATOR_PARAM_KO, raw)) {
      head.textContent = INDICATOR_PARAM_KO[raw];
    }
  }
}

/**
 * Observe `widget.root`'s `.oac-layer` (or `widget.context.overlays.layer`) and inject a "표시"
 * (Visibility) tab into `openalgo-charts` indicator settings dialogs (`.oac-indset`).
 */
export function attachIndicatorSettingsVisibilityTab(
  widget,
  { getRule, setRule, onApply, getPendingInstanceId } = {}
) {
  const root = widget?.root || null;
  const layer =
    widget?.context?.overlays?.layer ||
    root?.querySelector?.('.oac-layer') ||
    null;
  const Observer =
    root?.ownerDocument?.defaultView?.MutationObserver ||
    layer?.ownerDocument?.defaultView?.MutationObserver ||
    globalThis.MutationObserver;

  if ((!root && !layer) || !layer || typeof Observer !== 'function') {
    return { destroy() {} };
  }

  const scan = () => {
    const dialogs = layer.querySelectorAll?.('.oac-indset') || [];
    for (const dialog of dialogs) {
      localizeIndicatorStyleHeads(dialog);
      attachVisibilityTabToDialog(dialog, widget, {
        getRule,
        setRule,
        onApply,
        getPendingInstanceId,
      });
    }
  };

  scan();

  const observer = new Observer(() => {
    scan();
  });
  observer.observe(layer, { childList: true, subtree: true });

  return {
    destroy() {
      observer.disconnect();
    },
  };
}
