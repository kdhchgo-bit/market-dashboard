import {
  DEFAULT_BUBBLE_OPACITY,
  HEATMAP_SETTINGS_KEY as EXTENDED_HEATMAP_SETTINGS_KEY,
  loadHeatmapSettings as loadExtendedHeatmapSettings,
  saveHeatmapSettings as saveExtendedHeatmapSettings,
  normalizeHeatmapSettings as normalizeExtendedHeatmapSettings,
  openHeatmapSettingsDialog,
} from './heatmap-settings.js';

export const HEATMAP_SETTINGS_KEY = 'market-desk-heatmap-settings-v1';
export const HEATMAP_LADDER_COLLAPSED_KEY = 'marketdesk.heatmap.ladderCollapsed.v1';

export const DEFAULT_HEATMAP_SETTINGS = Object.freeze({
  gamma: 0.85,
  gain: 1.0,
  showBubbles: true,
  bubbleMinVol: 0,
  showLadder: true,
  showSubpanel: true,
});

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeHeatmapSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bubbleMinVolNum = Number(src.bubbleMinVol);
  return {
    gamma: clampNumber(src.gamma, 0.2, 3.0, DEFAULT_HEATMAP_SETTINGS.gamma),
    gain: clampNumber(src.gain, 0.1, 5.0, DEFAULT_HEATMAP_SETTINGS.gain),
    showBubbles: typeof src.showBubbles === 'boolean' ? src.showBubbles : DEFAULT_HEATMAP_SETTINGS.showBubbles,
    bubbleMinVol: Number.isFinite(bubbleMinVolNum) ? Math.max(0, bubbleMinVolNum) : DEFAULT_HEATMAP_SETTINGS.bubbleMinVol,
    showLadder: typeof src.showLadder === 'boolean' ? src.showLadder : DEFAULT_HEATMAP_SETTINGS.showLadder,
    showSubpanel: typeof src.showSubpanel === 'boolean' ? src.showSubpanel : DEFAULT_HEATMAP_SETTINGS.showSubpanel,
  };
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadHeatmapSettings(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') {
    return { ...DEFAULT_HEATMAP_SETTINGS };
  }
  try {
    const raw = store.getItem(HEATMAP_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_HEATMAP_SETTINGS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_HEATMAP_SETTINGS };
    }
    return normalizeHeatmapSettings(parsed);
  } catch {
    return { ...DEFAULT_HEATMAP_SETTINGS };
  }
}

export function saveHeatmapSettings(settings, storage) {
  const normalized = normalizeHeatmapSettings(settings);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(HEATMAP_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage errors
    }
  }
  return normalized;
}

export function loadHeatmapLadderCollapsed(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') return false;
  try {
    const raw = store.getItem(HEATMAP_LADDER_COLLAPSED_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function saveHeatmapLadderCollapsed(collapsed, storage) {
  const next = Boolean(collapsed);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === 'function') {
    try {
      store.setItem(HEATMAP_LADDER_COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
  }
  return next;
}

const STYLE_ATTR = 'data-heatmap-controls-style';

const HEATMAP_CONTROLS_CSS = `
.oac-grid__cell.has-heatmap-controls,
.oac-grid__cell:has(> .heatmap-controls:not([hidden])) {
  display: flex;
  flex-direction: column;
}

.oac-grid__cell.has-heatmap-controls > .oac-widget,
.oac-grid__cell:has(> .heatmap-controls:not([hidden])) > .oac-widget {
  flex: 1 1 0%;
  min-height: 0;
  height: auto;
}

.oac-grid__cell > .heatmap-controls {
  flex: 0 0 auto;
  position: relative;
  z-index: 26;
  border-radius: 0;
  border-left: 0;
  border-right: 0;
  border-bottom: 0;
}

.oac-grid__cell.has-heatmap-controls > .chart-scale-controls,
.oac-grid__cell:has(> .heatmap-controls:not([hidden])) > .chart-scale-controls {
  bottom: 70px;
}

.heatmap-controls {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  container-type: inline-size;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 5px 10px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 6px;
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  font-size: 12px;
}

.heatmap-controls[hidden] {
  display: none;
}

.hc-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  gap: 6px 12px;
}

.hc-slider-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 100%;
  white-space: nowrap;
  color: var(--muted, #aeb9c8);
}

.hc-range {
  width: 84px;
  min-width: 44px;
  max-width: 100%;
  flex: 0 1 auto;
  height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--accent, #f7bf69);
  cursor: pointer;
}

.hc-value {
  min-width: 2.6em;
  flex-shrink: 0;
  text-align: right;
  color: var(--text, #e8edf5);
  font-variant-numeric: tabular-nums;
}

.hc-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  flex-shrink: 0;
  color: var(--text, #e8edf5);
  cursor: pointer;
  user-select: none;
}

.hc-check input {
  width: auto;
  height: auto;
  margin: 0;
  accent-color: var(--accent, #f7bf69);
  cursor: pointer;
}

.hc-settings-btn,
.hc-collapse-btn {
  flex-shrink: 0;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--border, #2b3440);
  border-radius: 4px;
  background: var(--surface, #171e28);
  color: var(--text, #e8edf5);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.hc-settings-btn:hover:not(:disabled),
.hc-collapse-btn:hover:not(:disabled) {
  border-color: var(--border-hover, var(--accent, #62738b));
  background: var(--surface-hover, var(--surface, #1d2633));
  color: var(--text-strong, var(--text, #e8edf5));
}

.hc-settings-btn[aria-expanded="true"],
.hc-collapse-btn[aria-pressed="true"] {
  border-color: var(--accent, #f7bf69);
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, var(--accent, #f7bf69));
}

.hc-collapse-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.hc-settings-btn:focus-visible,
.hc-collapse-btn:focus-visible,
.hc-range:focus-visible,
.hc-check input:focus-visible {
  outline: 2px solid var(--accent, #f7bf69);
  outline-offset: 1px;
}

.hc-notice {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 4px;
  border: 1px solid var(--line, #222b37);
  background: var(--surface, #171e28);
  color: var(--muted, #aeb9c8);
  font-size: 11.5px;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.hc-notice[hidden] {
  display: none;
}

@container (max-width: 560px) {
  .hc-row {
    gap: 5px 8px;
  }
  .hc-range {
    width: 64px;
  }
  .hc-notice {
    margin-left: 0;
  }
}

@container (max-width: 340px) {
  .hc-row {
    gap: 4px 6px;
    font-size: 11.5px;
  }
  .hc-range {
    width: 52px;
  }
  .hc-settings-btn,
  .hc-collapse-btn {
    height: 22px;
    padding: 0 7px;
    font-size: 11.5px;
  }
}

@media (max-width: 900px) {
  .oac-grid__cell.has-heatmap-controls > .chart-scale-controls,
  .oac-grid__cell:has(> .heatmap-controls:not([hidden])) > .chart-scale-controls {
    bottom: 86px;
  }
}

@media (max-width: 480px) {
  .heatmap-controls {
    gap: 5px 8px;
    padding: 5px 8px;
  }
  .hc-row {
    gap: 5px 8px;
  }
  .hc-range {
    width: 64px;
  }
  .hc-notice {
    margin-left: 0;
  }
  .oac-grid__cell.has-heatmap-controls > .chart-scale-controls,
  .oac-grid__cell:has(> .heatmap-controls:not([hidden])) > .chart-scale-controls {
    bottom: 100px;
  }
}
`.trim();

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

function ensureStyle(doc) {
  if (!doc?.head) return null;
  let styleEl = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(STYLE_ATTR, '0');
    styleEl.textContent = HEATMAP_CONTROLS_CSS;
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

function formatSettingValue(key, value) {
  if (key === 'gamma') return Number(value).toFixed(2);
  if (key === 'gain') {
    const num = Number(value);
    if (!Number.isFinite(num)) return String(value);
    const hundredths = Math.round(num * 100);
    return hundredths % 10 !== 0
      ? (hundredths / 100).toFixed(2)
      : (hundredths / 100).toFixed(1);
  }
  return String(value);
}

function readRawStorageItem(store, key) {
  if (!store || typeof store.getItem !== 'function') return null;
  try {
    const raw = store.getItem(key);
    return raw == null ? null : String(raw);
  } catch {
    return null;
  }
}

function noopHandle(initialSettings, storage) {
  let settings = normalizeHeatmapSettings(initialSettings);
  let extendedSettings = normalizeExtendedHeatmapSettings({
    ...loadExtendedHeatmapSettings(storage),
    ...(initialSettings && typeof initialSettings === 'object' ? initialSettings : null),
    ...settings,
  });
  let ladderCollapsed = false;
  return {
    element: null,
    show() {},
    hide() {},
    isVisible() { return false; },
    setNotice() {},
    setLadderCollapsed(next) { ladderCollapsed = Boolean(next); },
    isLadderCollapsed() { return ladderCollapsed; },
    getSettings() { return { ...settings }; },
    getExtendedSettings() { return { ...extendedSettings }; },
    setSettings(patch) {
      const nextPatch = patch && typeof patch === 'object' ? patch : {};
      settings = normalizeHeatmapSettings({ ...settings, ...nextPatch });
      extendedSettings = normalizeExtendedHeatmapSettings({ ...extendedSettings, ...nextPatch, ...settings });
      return { ...settings };
    },
    destroy() {},
  };
}

/**
 * Mount JS-injected heatmap settings and notice controls into `container`.
 */
export function mountHeatmapControls(
  container,
  {
    onChange,
    initialSettings,
    storage,
    notice,
    ladderCollapsed: initialCollapsed,
    onToggleLadderCollapse,
  } = {},
) {
  const doc = container?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
  const store = resolveStorage(storage);
  if (!container || !doc) {
    return noopHandle(initialSettings, store);
  }

  const styleEl = ensureStyle(doc);
  const hasStoredLegacy = Boolean(readRawStorageItem(store, HEATMAP_SETTINGS_KEY));
  const hasStoredExtended = Boolean(readRawStorageItem(store, EXTENDED_HEATMAP_SETTINGS_KEY));
  const storedExtended = loadExtendedHeatmapSettings(store);
  let settings = initialSettings !== undefined
    ? normalizeHeatmapSettings(initialSettings)
    : (!hasStoredLegacy && hasStoredExtended
      ? normalizeHeatmapSettings(storedExtended)
      : loadHeatmapSettings(store));
  let extendedSettings = normalizeExtendedHeatmapSettings({
    ...storedExtended,
    ...(initialSettings && typeof initialSettings === 'object' ? initialSettings : null),
    ...settings,
  });
  let lastKnownExtendedRaw = readRawStorageItem(store, EXTENDED_HEATMAP_SETTINGS_KEY);
  let ladderCollapsed = typeof initialCollapsed === 'boolean' ? initialCollapsed : loadHeatmapLadderCollapsed(store);
  let destroyed = false;

  const root = makeEl(doc, 'div', {
    className: 'heatmap-controls',
    attrs: {
      role: 'region',
      'aria-label': '히트맵 설정',
    },
  });

  const row = makeEl(doc, 'div', { className: 'hc-row' });

  function createSlider({ key, label, min, max, step, title }) {
    const wrap = makeEl(doc, 'label', {
      className: 'hc-slider-label',
      attrs: title ? { title } : undefined,
    });
    const titleEl = makeEl(doc, 'span', { text: label });
    const input = makeEl(doc, 'input', {
      className: 'hc-range',
      attrs: {
        type: 'range',
        min: String(min),
        max: String(max),
        step: String(step),
        value: String(settings[key]),
        'data-setting': key,
        'aria-label': label,
      },
    });
    input.value = String(settings[key]);
    const valueEl = makeEl(doc, 'span', {
      className: 'hc-value',
      text: formatSettingValue(key, settings[key]),
      attrs: { 'data-value-for': key },
    });
    wrap.appendChild(titleEl);
    wrap.appendChild(input);
    wrap.appendChild(valueEl);
    row.appendChild(wrap);
    return { key, input, valueEl };
  }

  function createToggle({ key, label, title }) {
    const wrap = makeEl(doc, 'label', {
      className: 'hc-check',
      attrs: title ? { title } : undefined,
    });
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
    row.appendChild(wrap);
    return { key, input };
  }

  const gainControl = createSlider({
    key: 'gain',
    label: '감도',
    min: 0.2,
    max: 5.0,
    step: 0.05,
    title: '히트맵 감도 (밝기 배율)',
  });
  const gammaControl = createSlider({
    key: 'gamma',
    label: '대비',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    title: '히트맵 대비 (명암 곡선)',
  });
  const bubblesControl = createToggle({
    key: 'showBubbles',
    label: '거품',
    title: '체결 거품 표시 켜기/끄기',
  });
  const ladderControl = createToggle({
    key: 'showLadder',
    label: '래더',
    title: '우측 호가 래더 표시 켜기/끄기',
  });

  const collapseBtn = makeEl(doc, 'button', {
    className: 'hc-collapse-btn',
    text: ladderCollapsed ? 'COB 펼치기' : 'COB 접기',
    attrs: {
      type: 'button',
      'data-action': 'toggle-ladder-collapse',
      'aria-label': ladderCollapsed ? '호가 래더 펼치기' : '호가 래더 접기',
      'aria-pressed': String(ladderCollapsed),
      title: '우측 호가 래더를 접거나 펼칩니다',
    },
  });
  collapseBtn.disabled = !settings.showLadder;
  row.appendChild(collapseBtn);

  const settingsBtn = makeEl(doc, 'button', {
    className: 'hc-settings-btn',
    text: '⚙ 설정',
    attrs: {
      type: 'button',
      'aria-label': '히트맵 상세 설정',
      'aria-expanded': 'false',
      title: '히트맵 상세 설정 창 열기 (입력 · 스타일 · 표시)',
    },
  });
  row.appendChild(settingsBtn);

  const noticeEl = makeEl(doc, 'div', {
    className: 'hc-notice',
    attrs: {
      role: 'status',
      'aria-live': 'polite',
      hidden: '',
    },
  });
  noticeEl.hidden = true;

  root.appendChild(row);
  root.appendChild(noticeEl);
  container.appendChild(root);
  container.classList?.add?.('has-heatmap-controls');

  function syncCollapseDom() {
    const isDisabled = !settings.showLadder;
    collapseBtn.textContent = ladderCollapsed ? 'COB 펼치기' : 'COB 접기';
    collapseBtn.setAttribute(
      'aria-label',
      isDisabled
        ? '호가 래더가 꺼져 있어 접거나 펼칠 수 없습니다'
        : (ladderCollapsed ? '호가 래더 펼치기' : '호가 래더 접기'),
    );
    collapseBtn.setAttribute('aria-pressed', String(ladderCollapsed));
    collapseBtn.setAttribute(
      'title',
      isDisabled
        ? '호가 래더가 꺼져 있어 접거나 펼칠 수 없습니다 (래더를 먼저 켜세요)'
        : '우측 호가 래더를 접거나 펼칩니다',
    );
    collapseBtn.disabled = isDisabled;
    if (isDisabled) collapseBtn.setAttribute('aria-disabled', 'true');
    else collapseBtn.removeAttribute?.('aria-disabled');
  }
  syncCollapseDom();

  function syncDom() {
    gainControl.input.value = String(settings.gain);
    gainControl.valueEl.textContent = formatSettingValue('gain', settings.gain);
    gammaControl.input.value = String(settings.gamma);
    gammaControl.valueEl.textContent = formatSettingValue('gamma', settings.gamma);
    bubblesControl.input.checked = Boolean(settings.showBubbles);
    ladderControl.input.checked = Boolean(settings.showLadder);
    syncCollapseDom();
  }

  let activeDialog = null;
  let syncingFromDialog = false;

  function syncFromExternalStoreIfChanged() {
    if (destroyed) return false;
    const currentRaw = readRawStorageItem(store, EXTENDED_HEATMAP_SETTINGS_KEY);
    if (currentRaw === lastKnownExtendedRaw) return false;
    lastKnownExtendedRaw = currentRaw;
    if (!currentRaw) return false;
    const freshExtended = loadExtendedHeatmapSettings(store);
    extendedSettings = freshExtended;
    settings = normalizeHeatmapSettings({ ...settings, ...freshExtended });
    syncDom();
    if (!syncingFromDialog && activeDialog?.isOpen?.()) {
      activeDialog.setSettings({ ...extendedSettings, ...settings }, { emit: false });
    }
    return true;
  }

  function commitChange(emit = true, extendedOverride = null) {
    settings = saveHeatmapSettings(settings, store);
    const mergedExtended = extendedOverride
      ? { ...extendedSettings, ...extendedOverride, ...settings }
      : { ...loadExtendedHeatmapSettings(store), ...extendedSettings, ...settings };
    extendedSettings = saveExtendedHeatmapSettings(mergedExtended, store);
    lastKnownExtendedRaw = readRawStorageItem(store, EXTENDED_HEATMAP_SETTINGS_KEY);
    syncDom();
    if (!syncingFromDialog && activeDialog?.isOpen?.()) {
      activeDialog.setSettings({ ...extendedSettings, ...settings }, { emit: false });
    }
    if (emit && typeof onChange === 'function') {
      onChange({ ...extendedSettings, ...settings });
    }
  }

  function handleGainInput() {
    const nextGain = Number(gainControl.input.value);
    syncFromExternalStoreIfChanged();
    settings = normalizeHeatmapSettings({ ...settings, gain: nextGain });
    commitChange(true);
  }

  function handleGammaInput() {
    const nextGamma = Number(gammaControl.input.value);
    syncFromExternalStoreIfChanged();
    settings = normalizeHeatmapSettings({ ...settings, gamma: nextGamma });
    commitChange(true);
  }

  function handleBubblesChange() {
    const nextShowBubbles = Boolean(bubblesControl.input.checked);
    syncFromExternalStoreIfChanged();
    settings = normalizeHeatmapSettings({ ...settings, showBubbles: nextShowBubbles });
    commitChange(true);
  }

  function handleLadderChange() {
    const nextShowLadder = Boolean(ladderControl.input.checked);
    syncFromExternalStoreIfChanged();
    settings = normalizeHeatmapSettings({ ...settings, showLadder: nextShowLadder });
    commitChange(true);
  }

  function handleCollapseClick() {
    if (destroyed || !settings.showLadder) return;
    ladderCollapsed = saveHeatmapLadderCollapsed(!ladderCollapsed, store);
    syncCollapseDom();
    if (typeof onToggleLadderCollapse === 'function') {
      onToggleLadderCollapse(ladderCollapsed);
    }
  }

  function handleSettingsClick() {
    if (destroyed || typeof openHeatmapSettingsDialog !== 'function') return;
    if (activeDialog?.isOpen?.()) {
      activeDialog.close();
      activeDialog = null;
      settingsBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    activeDialog?.close?.();
    syncFromExternalStoreIfChanged();
    const latestExtended = normalizeExtendedHeatmapSettings({
      ...loadExtendedHeatmapSettings(store),
      ...extendedSettings,
      ...settings,
    });
    settingsBtn.setAttribute('aria-expanded', 'true');
    activeDialog = openHeatmapSettingsDialog({
      settings: latestExtended,
      storage: store,
      onChange(nextSettings) {
        if (destroyed) return;
        syncingFromDialog = true;
        try {
          const normalizedExt = normalizeExtendedHeatmapSettings(nextSettings);
          extendedSettings = normalizedExt;
          settings = normalizeHeatmapSettings({ ...settings, ...normalizedExt });
          settings = saveHeatmapSettings(settings, store);
          extendedSettings = saveExtendedHeatmapSettings(normalizedExt, store);
          lastKnownExtendedRaw = readRawStorageItem(store, EXTENDED_HEATMAP_SETTINGS_KEY);
          syncDom();
          if (typeof onChange === 'function') {
            onChange({
              ...extendedSettings,
              ...settings,
              showCurrentBook: extendedSettings.showCurrentBook !== false,
              bubbleOpacity: extendedSettings.bubbleOpacity ?? DEFAULT_BUBBLE_OPACITY,
            });
          }
        } finally {
          syncingFromDialog = false;
        }
      },
      onClose() {
        activeDialog = null;
        if (!destroyed) {
          settingsBtn.setAttribute('aria-expanded', 'false');
        }
      },
      doc,
      host: doc.body || container,
    });
  }

  const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : null);
  function handleStorageSync(event) {
    if (destroyed) return;
    if (event?.key && event.key !== EXTENDED_HEATMAP_SETTINGS_KEY && event.key !== HEATMAP_SETTINGS_KEY) return;
    syncFromExternalStoreIfChanged();
  }
  win?.addEventListener?.('storage', handleStorageSync);

  gainControl.input.addEventListener('input', handleGainInput);
  gammaControl.input.addEventListener('input', handleGammaInput);
  bubblesControl.input.addEventListener('change', handleBubblesChange);
  ladderControl.input.addEventListener('change', handleLadderChange);
  collapseBtn.addEventListener('click', handleCollapseClick);
  settingsBtn.addEventListener('click', handleSettingsClick);

  function setNotice(text) {
    if (destroyed) return;
    const msg = text == null ? '' : String(text);
    if (!msg) {
      noticeEl.textContent = '';
      noticeEl.removeAttribute?.('title');
      noticeEl.hidden = true;
      noticeEl.setAttribute('hidden', '');
      return;
    }
    noticeEl.textContent = msg;
    noticeEl.setAttribute('title', msg);
    noticeEl.hidden = false;
    noticeEl.removeAttribute('hidden');
  }

  if (notice) {
    setNotice(notice);
  }

  function setLadderCollapsed(next) {
    if (destroyed) return;
    ladderCollapsed = Boolean(next);
    syncCollapseDom();
  }

  function show() {
    if (destroyed) return;
    root.hidden = false;
    root.removeAttribute('hidden');
    container.classList?.add?.('has-heatmap-controls');
  }

  function hide() {
    if (destroyed) return;
    root.hidden = true;
    root.setAttribute('hidden', '');
    container.classList?.remove?.('has-heatmap-controls');
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    activeDialog?.close?.();
    activeDialog = null;
    win?.removeEventListener?.('storage', handleStorageSync);
    gainControl.input.removeEventListener('input', handleGainInput);
    gammaControl.input.removeEventListener('input', handleGammaInput);
    bubblesControl.input.removeEventListener('change', handleBubblesChange);
    ladderControl.input.removeEventListener('change', handleLadderChange);
    collapseBtn.removeEventListener('click', handleCollapseClick);
    settingsBtn.removeEventListener('click', handleSettingsClick);
    container.classList?.remove?.('has-heatmap-controls');
    if (typeof root.remove === 'function') {
      root.remove();
    } else {
      root.parentNode?.removeChild?.(root);
    }
    releaseStyle(styleEl);
  }

  return {
    element: root,
    show,
    hide,
    isVisible() {
      return !destroyed && !root.hidden;
    },
    setNotice,
    setLadderCollapsed,
    isLadderCollapsed() {
      return ladderCollapsed;
    },
    getSettings() {
      syncFromExternalStoreIfChanged();
      return { ...settings };
    },
    getExtendedSettings() {
      syncFromExternalStoreIfChanged();
      return { ...extendedSettings };
    },
    setSettings(patch, { silent = false } = {}) {
      if (destroyed) return { ...settings };
      syncFromExternalStoreIfChanged();
      const nextPatch = patch && typeof patch === 'object' ? patch : {};
      settings = normalizeHeatmapSettings({ ...settings, ...nextPatch });
      extendedSettings = normalizeExtendedHeatmapSettings({
        ...extendedSettings,
        ...nextPatch,
        ...settings,
      });
      commitChange(!silent, extendedSettings);
      return { ...settings };
    },
    destroy,
  };
}
