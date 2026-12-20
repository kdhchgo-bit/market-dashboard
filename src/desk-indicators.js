import { registerIndicator, registeredIndicators } from 'openalgo-charts';
import { sma } from 'openalgo-charts/indicators';
import { registerWidgetDialog } from 'openalgo-charts/widget';
import './elliott.js';
import {
  INDICATOR_CATEGORIES,
  INDICATOR_FAVORITES_STORAGE_KEY,
  getIndicatorI18n,
  matchesIndicatorSearch,
  scoreIndicatorSearch,
  readFavoriteIndicatorIds,
  toggleFavoriteIndicatorId,
} from './indicator-i18n-catalog.js';

registerIndicator({
  id: 'ewo',
  name: 'Elliott Wave Oscillator (EWO) · 엘리어트 파동',
  category: 'Momentum',
  placement: 'pane',
  inputs: [
    { key: 'fast', type: 'number', label: '단기 기간', default: 5, min: 1, max: 500, step: 1 },
    { key: 'slow', type: 'number', label: '장기 기간', default: 35, min: 1, max: 500, step: 1 },
  ],
  plots: [{ key: 'ewo', type: 'column', title: 'EWO', style: { base: 0, color: '#67b4e9' } }],
  levels: [{ price: 0, color: '#787b86', dashed: true, title: '0' }],
  calc(bars, settings) {
    if (!Array.isArray(bars) || bars.length === 0) {
      return { ewo: [] };
    }
    const fastLen = Math.max(1, Math.round(Number(settings?.fast) || 5));
    const slowLen = Math.max(1, Math.round(Number(settings?.slow) || 35));
    const midpoint = bars.map(bar => (bar.high + bar.low) / 2);
    const fast = sma(midpoint, fastLen);
    const slow = sma(midpoint, slowLen);
    return {
      ewo: fast.map((value, i) => (Number.isFinite(value - slow[i]) ? value - slow[i] : null)),
    };
  },
});

const PICKER_STYLE_ATTR = 'data-md-ind-picker-style';

const PICKER_CSS = `
.oac-widget .oac-pick.md-ind-picker {
  width: min(520px, calc(100% - 24px));
  min-width: min(360px, calc(100% - 24px));
  max-width: min(560px, calc(100% - 24px));
  height: min(660px, calc(100% - 24px));
  max-height: calc(100% - 24px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  background: var(--panel, var(--oac-panel, #1e222d));
  color: var(--text, var(--oac-tx, #d1d4dc));
  border: 1px solid var(--border, var(--oac-bd, #2a2e39));
}
.oac-widget .md-ind-picker .oac-dialog__head {
  flex: 0 0 auto;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border, var(--oac-bd-soft, #222631));
}
.oac-widget .md-ind-picker .oac-dialog__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 16px;
}
.oac-widget .md-ind-picker .oac-dialog__foot {
  flex: 0 0 auto;
  padding: 12px 16px;
  border-top: 1px solid var(--border, var(--oac-bd-soft, #222631));
}
.oac-widget .md-ind-picker .oac-dialog__lead {
  font-size: 11px;
  color: var(--muted, var(--oac-mut, #787b86));
}
.oac-widget .md-ind-picker__search-row {
  position: relative;
  display: flex;
  align-items: center;
  flex: none;
}
.oac-widget .md-ind-picker__search {
  width: 100%;
  height: 32px;
  min-height: 32px;
  padding: 0 34px 0 10px;
  font-size: 12.5px;
  background: var(--surface, var(--oac-elev, #1e222d));
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
  border: 1px solid var(--border, var(--oac-bd, #2a2e39));
  border-radius: 6px;
}
.oac-widget .md-ind-picker__search::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}
.oac-widget .md-ind-picker__clear {
  position: absolute;
  right: 2px;
  width: 28px;
  height: 28px;
  min-height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, var(--oac-mut, #787b86));
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.oac-widget .md-ind-picker__clear[hidden] {
  display: none;
}
.oac-widget .md-ind-picker__clear:hover {
  background: var(--surface-hover, var(--oac-elev-2, #2a2e39));
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
}
.oac-widget .md-ind-picker__tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  flex: none;
}
.oac-widget .md-ind-picker__tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border, var(--oac-bd-soft, #222631));
  border-radius: 6px;
  background: var(--surface, var(--oac-elev, #1e222d));
  color: var(--muted, var(--oac-mut, #787b86));
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.oac-widget .md-ind-picker__tab[hidden] {
  display: none;
}
.oac-widget .md-ind-picker__tab:hover {
  border-color: var(--border-hover, var(--oac-bd-hover, #363a45));
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
}
.oac-widget .md-ind-picker__tab[aria-selected="true"] {
  background: var(--accent-soft, var(--oac-on-bg, rgba(41, 98, 255, 0.16)));
  border-color: var(--accent, var(--oac-on-bd, #2962ff));
  color: var(--accent-text, #5b9cf6);
  font-weight: 600;
}
.oac-widget .md-ind-picker__tab-count {
  font-size: 10.5px;
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}
.oac-widget .md-ind-picker__running-box {
  flex: none;
  border: 1px solid var(--border, var(--oac-bd-soft, #222631));
  border-radius: 7px;
  background: var(--oac-group, var(--surface, #181c27));
  padding: 4px 8px;
}
.oac-widget .md-ind-picker__running-box .oac-pick__running-head {
  padding: 2px 2px 4px;
  color: var(--muted, var(--oac-mut, #787b86));
}
.oac-widget .md-ind-picker__running-box .oac-pick__running {
  max-height: 98px;
  min-height: 24px;
  overflow-y: auto;
}
.oac-widget .md-ind-picker__running-box .oac-pick__running-row {
  min-height: 32px;
  padding: 2px 4px;
  gap: 6px;
  color: var(--text, var(--oac-tx, #d1d4dc));
}
.oac-widget .md-ind-picker__running-box .oac-pick__running-row.is-hidden .oac-pick__running-name {
  opacity: 0.58;
  text-decoration: line-through;
}
.oac-widget .md-ind-picker__running-state {
  flex: none;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border, var(--oac-bd-soft, #222631));
  color: var(--muted, var(--oac-mut, #787b86));
}
.oac-widget .md-ind-picker__running-box .oac-pick__running-number {
  min-width: 0;
  font-size: 11px;
  color: var(--muted, var(--oac-mut, #787b86));
}
.oac-widget .md-ind-picker__running-box .oac-pick__running-number:empty {
  display: none;
}
.oac-widget .md-ind-picker__running-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.oac-widget .md-ind-picker__running-box .md-ind-picker__running-toggle,
.oac-widget .md-ind-picker__running-box .oac-pick__remove {
  height: 28px;
  min-height: 28px;
  padding: 0 8px;
  font-size: 11px;
  color: var(--text, var(--oac-tx, #d1d4dc));
  border-color: var(--border, var(--oac-bd-soft, #222631));
}
.oac-widget .md-ind-picker__running-box .md-ind-picker__running-toggle[aria-pressed="true"] {
  color: var(--warn, var(--oac-warn, #ff9800));
  border-color: var(--warn, var(--oac-warn, #ff9800));
}
.oac-widget .md-ind-picker__running-box .oac-pick__remove:hover:not(:disabled) {
  color: var(--bad, var(--oac-down, #f23645));
  border-color: var(--bad, var(--oac-down, #f23645));
}
.oac-widget .md-ind-picker__running-box.is-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px;
}
.oac-widget .md-ind-picker__running-box.is-empty .oac-pick__running-head {
  padding: 0;
}
.oac-widget .md-ind-picker__running-box.is-empty .oac-pick__running {
  min-height: 0;
}
.oac-widget .md-ind-picker__running-box.is-empty .oac-pick__running-empty {
  padding: 0;
  font-size: 11px;
  color: var(--muted, var(--oac-faint, #787b86));
}
.oac-widget .md-ind-picker .oac-pick__list {
  flex: 1 1 0;
  min-height: 180px;
  max-height: none;
  overflow-y: auto;
  margin-top: 0;
  padding-top: 4px;
  border-top: 1px solid var(--border, var(--oac-bd-soft, #222631));
}
.oac-widget .md-ind-picker__row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 32px;
  padding: 3px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text, var(--oac-tx, #d1d4dc));
  text-align: left;
  cursor: pointer;
}
.oac-widget .md-ind-picker__row:hover,
.oac-widget .md-ind-picker__row.is-active {
  background: var(--surface-hover, var(--oac-elev-2, #2a2e39));
  border-color: var(--border, var(--oac-bd-soft, #222631));
}
.oac-widget .md-ind-picker__star {
  flex: none;
  width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, var(--oac-faint, #787b86));
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.oac-widget .md-ind-picker__star:hover {
  background: var(--surface, var(--oac-elev, #1e222d));
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
}
.oac-widget .md-ind-picker__star[aria-pressed="true"] {
  color: var(--warn, #ff9800);
}
.oac-widget .md-ind-picker__names {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  overflow: hidden;
}
.oac-widget .md-ind-picker__ko {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.oac-widget .md-ind-picker__en {
  font-size: 11px;
  color: var(--muted, var(--oac-mut, #787b86));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.oac-widget .md-ind-picker__badges {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.oac-widget .md-ind-picker__badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border, var(--oac-bd-soft, #222631));
  color: var(--muted, var(--oac-mut, #787b86));
  white-space: nowrap;
}
.oac-widget .md-ind-picker__badge.is-overlay {
  color: var(--warn, var(--oac-warn, #ff9800));
  border-color: var(--warn, var(--oac-warn, #ff9800));
}
.oac-widget .md-ind-picker__badge.is-applied {
  color: var(--accent-text, #5b9cf6);
  border-color: var(--accent-border, rgba(41, 98, 255, 0.45));
  background: var(--accent-soft, rgba(41, 98, 255, 0.14));
}
.oac-widget .md-ind-picker__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px 12px;
  text-align: center;
  color: var(--muted, var(--oac-mut, #787b86));
  font-size: 12px;
}
.oac-widget .md-ind-picker__empty-action {
  height: 28px;
  min-height: 28px;
  padding: 0 12px;
  font-size: 11.5px;
}
.oac-widget .md-ind-picker__info {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  border: 1px solid var(--border, var(--oac-bd-soft, #222631));
  border-radius: 7px;
  background: var(--oac-group, var(--surface, #181c27));
  min-height: 62px;
  max-height: 96px;
  overflow-y: auto;
}
.oac-widget .md-ind-picker__info-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.oac-widget .md-ind-picker__info-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-strong, var(--oac-tx-strong, #f0f3fa));
}
.oac-widget .md-ind-picker__info-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.oac-widget .md-ind-picker__info-desc {
  font-size: 11.5px;
  color: var(--text, var(--oac-tx, #d1d4dc));
  line-height: 1.45;
}
.oac-widget .md-ind-picker__info-source {
  font-size: 10.5px;
  color: var(--muted, var(--oac-mut, #787b86));
}
:root[data-tv-theme="light"] .oac-widget .oac-pick.md-ind-picker {
  background: var(--panel, #f8f9fd);
  color: var(--text, #131722);
  border-color: var(--border, #e0e3eb);
}
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__running-box,
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__info {
  background: var(--surface, #f0f3fa);
  border-color: var(--border, #e0e3eb);
}
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__tab[aria-selected="true"],
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__badge.is-applied {
  color: var(--accent-text, #1e53e5);
}
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__badge.is-overlay,
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__running-toggle[aria-pressed="true"] {
  color: var(--warn, #9a5700);
  border-color: var(--warn, #9a5700);
}
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__star[aria-pressed="true"] {
  color: var(--warn, #9a5700);
}
:root[data-tv-theme="light"] .oac-widget .md-ind-picker__running-box .oac-pick__remove:hover:not(:disabled) {
  color: var(--bad, #c9202e);
  border-color: var(--bad, #c9202e);
}
.oac-widget .md-ind-picker__search:focus-visible,
.oac-widget .md-ind-picker__clear:focus-visible,
.oac-widget .md-ind-picker__tab:focus-visible,
.oac-widget .md-ind-picker__star:focus-visible,
.oac-widget .md-ind-picker__row:focus-visible,
.oac-widget .md-ind-picker__running-toggle:focus-visible,
.oac-widget .md-ind-picker__running-box .oac-pick__remove:focus-visible,
.oac-widget .md-ind-picker__empty-action:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: -1px;
}
`;

function ensurePickerStyle(doc) {
  if (!doc?.head || typeof doc.createElement !== 'function') return;
  if (doc.head.querySelector?.(`style[${PICKER_STYLE_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(PICKER_STYLE_ATTR, '1');
  style.textContent = PICKER_CSS;
  doc.head.appendChild(style);
}

function makeEl(doc, tag, className, text, attrs) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
  }
  return el;
}

/**
 * TradingView-style bilingual indicator picker dialog for openalgo-charts.
 * Supports Korean + English bilingual names, Korean/English/Choseong search,
 * category tabs, favorites (persisted in localStorage), and description + source attribution.
 */
export function mountKoreanIndicatorPicker(ctx, anchor, opts = {}) {
  const { chart } = ctx;
  const doc = ctx.document || globalThis.document;
  ensurePickerStyle(doc);

  const favorites = readFavoriteIndicatorIds(INDICATOR_FAVORITES_STORAGE_KEY);
  const allRaw = registeredIndicators();
  const catalogItems = allRaw.map((ind) => {
    const meta = getIndicatorI18n(ind.id, ind.name, ind.category);
    return {
      raw: ind,
      id: ind.id,
      ko: meta.ko,
      en: meta.en,
      aliases: meta.aliases,
      category: meta.category,
      desc: meta.desc,
      source: meta.source,
      placement: ind.placement === 'pane' ? 'pane' : 'onchart',
    };
  });

  let activeCategory = '전체';
  let activeIndex = -1;
  let visibleRows = [];
  let visibleItems = [];
  let hoveredItem = null;
  let closed = false;

  const dialog = makeEl(doc, 'div', 'oac-dialog oac-pick md-ind-picker', undefined, {
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '지표',
    tabindex: '-1',
  });

  // Header
  const head = makeEl(doc, 'div', 'oac-dialog__head');
  const titleEl = makeEl(doc, 'span', 'oac-dialog__title', `지표 (${catalogItems.length}종)`);
  const closeBtn = makeEl(doc, 'button', 'oac-btn oac-btn--icon oac-pick__x', '×', {
    type: 'button',
    'aria-label': '닫기',
    title: '닫기',
  });
  head.appendChild(titleEl);
  head.appendChild(closeBtn);

  // Body
  const body = makeEl(doc, 'div', 'oac-dialog__body');

  // Search bar
  const searchWrap = makeEl(doc, 'div', 'md-ind-picker__search-row');
  const searchInput = makeEl(doc, 'input', 'oac-pick__find md-ind-picker__search', undefined, {
    type: 'search',
    placeholder: '지표 검색 (한글·영문·약어·초성 예: 볼린저, RSI, EMA, ㅂㄹㅈ)',
    'aria-label': '지표 검색',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  const clearBtn = makeEl(doc, 'button', 'md-ind-picker__clear', '×', {
    type: 'button',
    'aria-label': '검색어 지우기',
    title: '검색어 지우기',
  });
  clearBtn.hidden = true;
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(clearBtn);
  body.appendChild(searchWrap);

  // Category tabs
  const tabsRow = makeEl(doc, 'div', 'md-ind-picker__tabs', undefined, {
    role: 'tablist',
    'aria-label': '지표 분류',
  });
  const tabButtons = new Map();
  for (const cat of INDICATOR_CATEGORIES) {
    const labelText = cat === '즐겨찾기' ? '★ 즐겨찾기' : cat;
    const btn = makeEl(doc, 'button', 'md-ind-picker__tab', undefined, {
      type: 'button',
      role: 'tab',
      'data-category': cat,
      'aria-selected': String(cat === activeCategory),
    });
    const labelSpan = makeEl(doc, 'span', '', labelText);
    const countSpan = makeEl(doc, 'span', 'md-ind-picker__tab-count', '');
    btn.appendChild(labelSpan);
    btn.appendChild(countSpan);
    btn.addEventListener('click', () => {
      activeCategory = cat;
      activeIndex = 0;
      renderAll();
      searchInput.focus?.();
    });
    tabButtons.set(cat, { btn, countSpan });
    tabsRow.appendChild(btn);
  }
  body.appendChild(tabsRow);

  // Running studies section
  const runningBox = makeEl(doc, 'div', 'md-ind-picker__running-box');
  const runningHead = makeEl(doc, 'div', 'oac-head oac-pick__running-head', '적용된 지표');
  const runningEl = makeEl(doc, 'div', 'oac-pick__running', undefined, {
    'aria-label': '적용된 지표',
  });
  runningBox.appendChild(runningHead);
  runningBox.appendChild(runningEl);
  body.appendChild(runningBox);

  // Catalog list
  const listEl = makeEl(doc, 'div', 'oac-pick__list', undefined, {
    role: 'listbox',
    'aria-label': '지표 목록',
  });
  body.appendChild(listEl);

  // Description & source attribution bar
  const infoBox = makeEl(doc, 'div', 'md-ind-picker__info', undefined, {
    'aria-live': 'polite',
  });
  const infoHead = makeEl(doc, 'div', 'md-ind-picker__info-head');
  const infoTitle = makeEl(doc, 'div', 'md-ind-picker__info-title', '지표를 선택하거나 마우스를 올리면 상세 설명이 표시됩니다.');
  const infoMeta = makeEl(doc, 'div', 'md-ind-picker__info-meta');
  infoHead.appendChild(infoTitle);
  infoHead.appendChild(infoMeta);
  const infoDesc = makeEl(doc, 'div', 'md-ind-picker__info-desc', '');
  const infoSource = makeEl(doc, 'div', 'md-ind-picker__info-source', '');
  infoBox.appendChild(infoHead);
  infoBox.appendChild(infoDesc);
  infoBox.appendChild(infoSource);
  body.appendChild(infoBox);

  // Footer
  const foot = makeEl(doc, 'div', 'oac-dialog__foot');
  const lead = makeEl(doc, 'div', 'oac-dialog__lead', '클릭 또는 Enter로 추가 · ↑↓ 이동 · Esc 닫기');
  const spacer = makeEl(doc, 'span', 'oac-spacer');
  const actions = makeEl(doc, 'div', 'oac-dialog__actions');
  const doneBtn = makeEl(doc, 'button', 'oac-btn oac-btn--primary', '완료', { type: 'button' });
  actions.appendChild(doneBtn);
  foot.appendChild(lead);
  foot.appendChild(spacer);
  foot.appendChild(actions);

  dialog.appendChild(head);
  dialog.appendChild(body);
  dialog.appendChild(foot);

  function focusSearchInput() {
    if (closed) return;
    searchInput.focus?.();
  }

  function countOnChart(indicatorId) {
    const list = typeof chart?.indicators === 'function' ? chart.indicators() : [];
    return list.filter((inst) => inst.indicatorId === indicatorId).length;
  }

  function updateInfoPanel(item) {
    infoMeta.textContent = '';
    if (!item) {
      infoTitle.textContent = '지표를 선택하거나 마우스를 올리면 상세 설명이 표시됩니다.';
      infoDesc.textContent = '목록에서 클릭하거나 Enter 키로 차트에 바로 추가할 수 있습니다.';
      infoSource.textContent = '출처: openalgo-charts (Apache-2.0) · TradingView 기술적 분석 정의';
      return;
    }
    const placeText = item.placement === 'onchart' ? '차트 위 표시' : '하단 보조 패널';
    infoTitle.textContent = formatIndicatorInfoTitle(item);
    infoMeta.appendChild(makeEl(doc, 'span', 'md-ind-picker__badge', item.category));
    infoMeta.appendChild(
      makeEl(
        doc,
        'span',
        `md-ind-picker__badge${item.placement === 'onchart' ? ' is-overlay' : ''}`,
        placeText
      )
    );
    infoDesc.textContent = item.desc;
    infoSource.textContent = `출처: ${item.source}`;
  }

  function setActiveRow(idx) {
    if (visibleRows.length === 0) {
      activeIndex = -1;
      updateInfoPanel(null);
      return;
    }
    activeIndex = Math.max(0, Math.min(visibleRows.length - 1, idx));
    visibleRows.forEach((row, i) => {
      const on = i === activeIndex;
      row.classList.toggle('is-active', on);
      row.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const activeEl = visibleRows[activeIndex];
    activeEl?.scrollIntoView?.({ block: 'nearest' });
    updateInfoPanel(hoveredItem || visibleItems[activeIndex] || null);
  }

  function addIndicatorByItem(item) {
    if (!item || !chart?.addIndicator) return;
    if (item.raw && Array.isArray(item.raw.levels)) {
      const staticLevels = item.raw.levels;
      item.raw.levels = () => staticLevels;
    }
    let inst;
    try {
      inst = chart.addIndicator(item.id);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err || '알 수 없는 오류');
      ctx.toast?.(`${item.ko || item.id} 지표를 추가하지 못했습니다: ${errMsg}`, 'error');
      return;
    }
    const displayKo = item.ko || inst?.name || item.id;
    ctx.toast?.(`${displayKo} 지표를 추가했습니다.`, 'success');
    opts.onAdd?.(inst);
    if (opts.closeOnAdd === true) {
      handleClose();
    } else {
      renderAll();
      focusSearchInput();
    }
  }

  function renderRunning() {
    runningEl.textContent = '';
    const running = (typeof chart?.indicators === 'function' ? chart.indicators() : []).filter(
      (inst) => inst?.policy?.()?.listed !== false
    );
    runningHead.textContent = running.length > 0 ? `적용된 지표 (${running.length})` : '적용된 지표';
    runningBox.classList?.toggle?.('is-empty', running.length === 0);
    if (running.length === 0) {
      runningEl.appendChild(
        makeEl(doc, 'div', 'oac-empty oac-pick__running-empty', '적용된 지표가 없습니다')
      );
      return;
    }
    const dupCount = new Map();
    for (const inst of running) {
      dupCount.set(inst.indicatorId, (dupCount.get(inst.indicatorId) ?? 0) + 1);
    }
    const seqMap = new Map();
    for (const inst of running) {
      const n = (seqMap.get(inst.indicatorId) ?? 0) + 1;
      seqMap.set(inst.indicatorId, n);
      const meta = getIndicatorI18n(inst.indicatorId, inst.name);
      const label = formatRunningIndicatorLabel(meta, inst.name);
      const isHidden = typeof inst?.visible === 'function'
        ? inst.visible() === false
        : inst?.visible === false;
      const row = makeEl(doc, 'div', `oac-pick__running-row${isHidden ? ' is-hidden' : ''}`);
      row.dataset.instanceId = inst.id;
      row.appendChild(makeEl(doc, 'span', 'oac-pick__running-name', label));
      if (isHidden) {
        row.appendChild(makeEl(doc, 'span', 'md-ind-picker__running-state', '숨김'));
      }
      row.appendChild(
        makeEl(
          doc,
          'span',
          'oac-pick__running-number',
          (dupCount.get(inst.indicatorId) ?? 0) > 1 ? `#${n}` : ''
        )
      );

      const rowActions = makeEl(doc, 'span', 'md-ind-picker__running-actions');
      const toggleLabel = isHidden ? `${label} ${n} 표시` : `${label} ${n} 숨기기`;
      const toggleBtn = makeEl(
        doc,
        'button',
        'oac-btn md-ind-picker__running-toggle',
        isHidden ? '표시' : '숨기기',
        {
          type: 'button',
          'aria-pressed': String(isHidden),
          'aria-label': toggleLabel,
          title: isHidden ? '차트에 다시 표시' : '차트에서 숨기기',
        }
      );
      if (typeof inst?.setVisible !== 'function') {
        toggleBtn.disabled = true;
        const toggleReason = '숨기기 전환을 지원하지 않는 지표입니다';
        toggleBtn.title = toggleReason;
        toggleBtn.setAttribute?.('title', toggleReason);
      }
      toggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (typeof inst?.setVisible !== 'function') return;
        const currentlyHidden = typeof inst.visible === 'function'
          ? inst.visible() === false
          : inst.visible === false;
        inst.setVisible(currentlyHidden);
        renderAll();
        focusSearchInput();
      });

      const removeBtn = makeEl(doc, 'button', 'oac-btn oac-pick__remove', '제거', {
        type: 'button',
        'aria-label': `${label} ${n} 제거`,
        title: '차트에서 지표 제거',
      });
      if (inst?.policy?.()?.removable === false) {
        removeBtn.disabled = true;
        const removeReason = '기본 보호 지표는 제거할 수 없습니다';
        removeBtn.title = removeReason;
        removeBtn.setAttribute?.('title', removeReason);
      }
      removeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        chart.removeIndicator?.(inst.id);
        renderAll();
        focusSearchInput();
      });

      rowActions.appendChild(toggleBtn);
      rowActions.appendChild(removeBtn);
      row.appendChild(rowActions);
      runningEl.appendChild(row);
    }
  }

  function renderTabs(query) {
    const queryMatched = catalogItems.filter((item) =>
      matchesIndicatorSearch(item, query, [item.raw?.name, item.raw?.category])
    );
    for (const [cat, { btn, countSpan }] of tabButtons.entries()) {
      let count = 0;
      if (cat === '전체') count = queryMatched.length;
      else if (cat === '즐겨찾기') count = queryMatched.filter((it) => favorites.has(it.id)).length;
      else count = queryMatched.filter((it) => it.category === cat).length;
      countSpan.textContent = String(count);
      btn.setAttribute('aria-selected', String(cat === activeCategory));
      if (cat === '기타') {
        const hideOther = count === 0 && activeCategory !== '기타';
        btn.hidden = hideOther;
        if (btn.style) btn.style.display = hideOther ? 'none' : '';
      }
    }
    return queryMatched.length;
  }

  function buildRow(item) {
    const isFav = favorites.has(item.id);
    const row = makeEl(doc, 'div', 'md-ind-picker__row', undefined, {
      role: 'option',
      'aria-selected': 'false',
      'data-id': item.id,
      tabindex: '-1',
    });

    const starBtn = makeEl(doc, 'button', 'md-ind-picker__star', isFav ? '★' : '☆', {
      type: 'button',
      'aria-pressed': String(isFav),
      'aria-label': isFav ? `${item.ko} 즐겨찾기 해제` : `${item.ko} 즐겨찾기 추가`,
      title: isFav ? '즐겨찾기 해제' : '즐겨찾기 추가',
    });
    starBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleFavoriteIndicatorId(item.id, favorites, INDICATOR_FAVORITES_STORAGE_KEY);
      renderAll();
      focusSearchInput();
    });

    const names = makeEl(doc, 'span', 'md-ind-picker__names');
    names.appendChild(makeEl(doc, 'span', 'md-ind-picker__ko', item.ko));
    if (item.en && item.en !== item.ko) {
      names.appendChild(makeEl(doc, 'span', 'md-ind-picker__en', item.en));
    }

    const badges = makeEl(doc, 'span', 'md-ind-picker__badges');
    const placeBadge = makeEl(
      doc,
      'span',
      `md-ind-picker__badge${item.placement === 'onchart' ? ' is-overlay' : ''}`,
      item.placement === 'onchart' ? '차트' : '하단',
      {
        title: item.placement === 'onchart' ? '가격 차트 위에 표시' : '차트 아래 보조 패널에 표시',
      }
    );
    badges.appendChild(placeBadge);

    const appliedCount = countOnChart(item.id);
    if (appliedCount > 0) {
      badges.appendChild(
        makeEl(
          doc,
          'span',
          'md-ind-picker__badge is-applied',
          appliedCount === 1 ? '적용됨' : `×${appliedCount}`
        )
      );
    }

    row.appendChild(starBtn);
    row.appendChild(names);
    row.appendChild(badges);

    row.addEventListener('mouseenter', () => {
      hoveredItem = item;
      updateInfoPanel(item);
    });
    row.addEventListener('mouseleave', () => {
      hoveredItem = null;
      updateInfoPanel(visibleItems[activeIndex] || null);
    });
    row.addEventListener('click', (ev) => {
      ev.stopPropagation();
      addIndicatorByItem(item);
    });

    return row;
  }

  function updateFooterLead(trimmedQuery, count) {
    if (trimmedQuery) {
      lead.textContent = `검색 결과 ${count}종 · ↑↓ 이동 · Enter 추가`;
    } else {
      lead.textContent = '클릭 또는 Enter로 추가 · ↑↓ 이동 · Esc 닫기';
    }
  }

  function renderEmptyListState(trimmedQuery, totalQueryMatches) {
    const wrap = makeEl(doc, 'div', 'oac-empty md-ind-picker__empty');
    if (activeCategory !== '전체' && totalQueryMatches > 0) {
      wrap.appendChild(
        makeEl(
          doc,
          'div',
          'md-ind-picker__empty-msg',
          `'${activeCategory}' 분류에 일치하는 지표가 없습니다.`
        )
      );
      const allBtn = makeEl(
        doc,
        'button',
        'oac-btn md-ind-picker__empty-action',
        `전체 분류에서 보기 (${totalQueryMatches}종)`,
        { type: 'button' }
      );
      allBtn.addEventListener('click', () => {
        activeCategory = '전체';
        activeIndex = 0;
        renderList();
        focusSearchInput();
      });
      wrap.appendChild(allBtn);
    } else if (activeCategory === '즐겨찾기' && !trimmedQuery) {
      wrap.appendChild(
        makeEl(
          doc,
          'div',
          'md-ind-picker__empty-msg',
          '즐겨찾기한 지표가 없습니다. 지표 왼쪽의 ☆ 버튼을 눌러 추가하세요.'
        )
      );
      const allBtn = makeEl(
        doc,
        'button',
        'oac-btn md-ind-picker__empty-action',
        '전체 지표 보기',
        { type: 'button' }
      );
      allBtn.addEventListener('click', () => {
        activeCategory = '전체';
        activeIndex = 0;
        renderList();
        focusSearchInput();
      });
      wrap.appendChild(allBtn);
    } else {
      wrap.appendChild(
        makeEl(
          doc,
          'div',
          'md-ind-picker__empty-msg',
          trimmedQuery ? `“${trimmedQuery}”와 일치하는 지표가 없습니다.` : '일치하는 지표가 없습니다.'
        )
      );
      if (trimmedQuery) {
        const resetBtn = makeEl(
          doc,
          'button',
          'oac-btn md-ind-picker__empty-action',
          '검색어 지우기',
          { type: 'button' }
        );
        resetBtn.addEventListener('click', () => {
          searchInput.value = '';
          activeIndex = 0;
          renderList();
          focusSearchInput();
        });
        wrap.appendChild(resetBtn);
      }
    }
    listEl.appendChild(wrap);
  }

  function renderList() {
    const query = searchInput.value || '';
    const trimmedQuery = query.trim();
    clearBtn.hidden = query.length === 0;
    const totalQueryMatches = renderTabs(query);

    listEl.textContent = '';
    visibleRows = [];
    visibleItems = [];

    if (catalogItems.length === 0) {
      listEl.appendChild(
        makeEl(doc, 'div', 'oac-empty', '등록된 지표가 없습니다. 차트를 새로고침한 뒤 다시 열어 주세요.')
      );
      updateFooterLead(trimmedQuery, 0);
      updateInfoPanel(null);
      return;
    }

    const hasQuery = trimmedQuery.length > 0;
    const scoreMap = new Map();
    let filtered = catalogItems.filter((item) => {
      if (!hasQuery) return true;
      const score = scoreIndicatorSearch(item, query, [item.raw?.name, item.raw?.category]);
      if (score > 0) {
        scoreMap.set(item.id, score);
        return true;
      }
      return false;
    });

    if (activeCategory === '즐겨찾기') {
      filtered = filtered.filter((item) => favorites.has(item.id));
    } else if (activeCategory !== '전체') {
      filtered = filtered.filter((item) => item.category === activeCategory);
    }

    if (hasQuery) {
      const isKoreanQuery = /[가-힣ㄱ-ㅎ]/.test(query);
      filtered.sort((a, b) => {
        const diff = (scoreMap.get(b.id) ?? 0) - (scoreMap.get(a.id) ?? 0);
        if (diff !== 0) return diff;
        const lenDiff = isKoreanQuery
          ? String(a.ko || '').length - String(b.ko || '').length
          : String(a.id || '').length - String(b.id || '').length;
        if (lenDiff !== 0) return lenDiff;
        return a.ko.localeCompare(b.ko, 'ko');
      });
    } else {
      filtered.sort((a, b) => a.ko.localeCompare(b.ko, 'ko'));
    }

    if (filtered.length === 0) {
      renderEmptyListState(trimmedQuery, totalQueryMatches);
      updateFooterLead(trimmedQuery, 0);
      setActiveRow(-1);
      return;
    }

    const appendGroup = (groupTitle, items) => {
      if (items.length === 0) return;
      listEl.appendChild(makeEl(doc, 'div', 'oac-head', `${groupTitle} (${items.length})`));
      for (const item of items) {
        const row = buildRow(item);
        listEl.appendChild(row);
        visibleRows.push(row);
        visibleItems.push(item);
      }
    };

    if (activeCategory === '전체' && !trimmedQuery) {
      const favItems = filtered.filter((it) => favorites.has(it.id));
      if (favItems.length > 0) {
        appendGroup('★ 즐겨찾기', favItems);
      }
      for (const cat of ['추세', '모멘텀', '변동성', '거래량', '기타']) {
        appendGroup(cat, filtered.filter((it) => it.category === cat));
      }
    } else if (activeCategory === '즐겨찾기') {
      appendGroup('★ 즐겨찾기', filtered);
    } else if (activeCategory !== '전체') {
      appendGroup(activeCategory, filtered);
    } else {
      // Search active under '전체': show flat list in relevance order
      appendGroup('검색 결과', filtered);
    }

    updateFooterLead(trimmedQuery, visibleItems.length);
    setActiveRow(activeIndex < 0 ? 0 : Math.min(activeIndex, visibleRows.length - 1));
  }

  function renderAll() {
    if (closed) return;
    renderRunning();
    renderList();
  }

  const onSearchInput = () => {
    activeIndex = 0;
    renderList();
  };
  const onClearClick = () => {
    searchInput.value = '';
    activeIndex = 0;
    renderList();
    focusSearchInput();
  };
  const onKeyDown = (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      hoveredItem = null;
      setActiveRow(activeIndex + 1);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      hoveredItem = null;
      setActiveRow(activeIndex - 1);
    } else if (ev.key === 'Home' && ev.target !== searchInput) {
      if (visibleRows.length > 0) {
        ev.preventDefault();
        hoveredItem = null;
        setActiveRow(0);
      }
    } else if (ev.key === 'End' && ev.target !== searchInput) {
      if (visibleRows.length > 0) {
        ev.preventDefault();
        hoveredItem = null;
        setActiveRow(visibleRows.length - 1);
      }
    } else if (ev.key === '/' && ev.target !== searchInput && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      focusSearchInput();
    } else if (ev.key === 'Enter') {
      if (ev.target?.tagName === 'BUTTON') return;
      if (visibleItems[activeIndex]) {
        ev.preventDefault();
        addIndicatorByItem(visibleItems[activeIndex]);
      }
    } else if (ev.key === 'Escape') {
      if (searchInput.value) {
        ev.preventDefault();
        ev.stopPropagation();
        searchInput.value = '';
        activeIndex = 0;
        renderList();
        focusSearchInput();
      } else {
        ev.preventDefault();
        handleClose();
      }
    }
  };

  searchInput.addEventListener('input', onSearchInput);
  clearBtn.addEventListener('click', onClearClick);
  dialog.addEventListener('keydown', onKeyDown);

  const unsubs = [
    chart?.on?.('objects:change', renderAll),
    chart?.on?.('indicatorRemoved', renderAll),
    chart?.on?.('state:restore:end', renderAll),
  ].filter((fn) => typeof fn === 'function');

  function cleanup() {
    if (closed) return;
    closed = true;
    for (const u of unsubs.splice(0)) {
      try {
        u();
      } catch {
        // ignore
      }
    }
    searchInput.removeEventListener('input', onSearchInput);
    clearBtn.removeEventListener('click', onClearClick);
    dialog.removeEventListener('keydown', onKeyDown);
    opts.onClose?.();
  }

  let closeOverlayFn = null;
  function handleClose() {
    if (closed) return;
    cleanup();
    closeOverlayFn?.();
  }

  closeBtn.addEventListener('click', handleClose);
  doneBtn.addEventListener('click', handleClose);

  renderAll();

  if (typeof ctx.openOverlay === 'function') {
    const closeHandle = ctx.openOverlay(
      dialog,
      { placement: 'center', modal: true, initialFocus: searchInput, onClose: cleanup }
    );
    closeOverlayFn = typeof closeHandle === 'function' ? closeHandle : closeHandle?.close;
  }
  if (!closed && doc?.activeElement !== searchInput) {
    focusSearchInput();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => {
        if (!closed && doc?.activeElement !== searchInput && !dialog.contains?.(doc?.activeElement)) {
          focusSearchInput();
        }
      });
    }
  }

  return {
    el: dialog,
    isOpen: () => !closed,
    close: handleClose,
  };
}

try {
  registerWidgetDialog('indicatorPicker', mountKoreanIndicatorPicker);
} catch {
  // Safe fallback if widget dialog registry is unavailable in minimal test environments.
}

export function formatIndicatorInfoTitle(item) {
  const ko = typeof item?.ko === 'string' ? item.ko.trim() : '';
  const en = typeof item?.en === 'string' ? item.en.trim() : '';
  if (!ko || ko === en) return en || ko;
  if (!en) return ko;
  const koLower = ko.toLowerCase();
  const enLower = en.toLowerCase();
  if (koLower === enLower || koLower.includes(`(${enLower})`)) return ko;
  const acrMatch = /\(([^()]+)\)\s*$/.exec(en);
  if (acrMatch) {
    const acr = acrMatch[1].trim();
    const tailTag = ` (${acr})`;
    if (koLower.endsWith(tailTag.toLowerCase())) {
      const cleanKo = ko.slice(0, -tailTag.length).trim();
      return cleanKo ? `${cleanKo} · ${en}` : en;
    }
  }
  return `${ko} · ${en}`;
}

export function formatRunningIndicatorLabel(meta, instName) {
  const ko = typeof meta?.ko === 'string' ? meta.ko.trim() : '';
  const en = typeof meta?.en === 'string' ? meta.en.trim() : '';
  const name = typeof instName === 'string' ? instName.trim() : '';
  if (!ko || ko === en) return name || ko;
  if (!name) return ko;
  const koLower = ko.toLowerCase();
  const nameLower = name.toLowerCase();
  if (koLower === nameLower || koLower.includes(`(${nameLower})`) || nameLower.includes(koLower)) {
    return ko;
  }
  const acrMatch = /\(([^()]+)\)\s*$/.exec(ko);
  if (acrMatch) {
    const acrLower = acrMatch[1].trim().toLowerCase();
    const enLower = en.toLowerCase();
    if (nameLower.includes(`(${acrLower})`) || enLower.startsWith(nameLower) || nameLower === acrLower) {
      return ko;
    }
    return `${ko} · ${name}`;
  }
  return `${ko} (${name})`;
}
