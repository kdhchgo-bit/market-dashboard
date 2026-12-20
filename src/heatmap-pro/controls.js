/**
 * TradingView-style Korean settings popover, floating follow/recenter pill,
 * and safe localStorage persistence for HeatmapProRenderer.
 */

import { PALETTE_IDS, PALETTE_LABELS, buildLegendGradient } from './colormap.js';

export const STORAGE_KEY = 'marketdesk.heatmapPro.settings.v1';

export const PERSISTED_KEYS = Object.freeze([
  'palette',
  'mode',
  'lowCutoffPct',
  'highCutoffPct',
  'gamma',
  'gain',
  'logScale',
  'opacity',
  'showBbo',
  'showBubbles',
  'bubbleScale',
  'bubbleMinVol',
  'showLadder',
  'showSvp',
  'showVolume',
  'showCvd',
  'showSubpanel',
]);

function getStorage(customStorage) {
  if (customStorage) return customStorage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage access blocked (e.g. sandboxed iframe / private mode)
  }
  return null;
}

export function sanitizePersistedSettings(raw = {}) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  if (typeof raw.palette === 'string' && PALETTE_IDS.includes(raw.palette)) {
    out.palette = raw.palette;
  }
  if (raw.mode === 'size' || raw.mode === 'sides') {
    out.mode = raw.mode;
  }
  if (Number.isFinite(Number(raw.lowCutoffPct))) {
    out.lowCutoffPct = Math.max(0, Math.min(85, Math.round(Number(raw.lowCutoffPct))));
  }
  if (Number.isFinite(Number(raw.highCutoffPct))) {
    const lo = out.lowCutoffPct ?? 0;
    out.highCutoffPct = Math.max(lo + 5, Math.min(100, Math.round(Number(raw.highCutoffPct))));
  }
  if (Number.isFinite(Number(raw.gamma))) {
    out.gamma = Math.max(0.3, Math.min(3.0, Number(Number(raw.gamma).toFixed(2))));
  }
  if (Number.isFinite(Number(raw.gain))) {
    out.gain = Math.max(0.2, Math.min(4.0, Number(Number(raw.gain).toFixed(2))));
  }
  if (typeof raw.logScale === 'boolean') out.logScale = raw.logScale;
  if (Number.isFinite(Number(raw.opacity))) {
    out.opacity = Math.max(0.2, Math.min(1.0, Number(Number(raw.opacity).toFixed(2))));
  }
  if (typeof raw.showBbo === 'boolean') out.showBbo = raw.showBbo;
  if (typeof raw.showBubbles === 'boolean') out.showBubbles = raw.showBubbles;
  if (Number.isFinite(Number(raw.bubbleScale))) {
    out.bubbleScale = Math.max(0.3, Math.min(2.5, Number(Number(raw.bubbleScale).toFixed(2))));
  }
  if (Number.isFinite(Number(raw.bubbleMinVol))) {
    out.bubbleMinVol = Math.max(0, Number(raw.bubbleMinVol));
  }
  if (typeof raw.showLadder === 'boolean') out.showLadder = raw.showLadder;
  if (typeof raw.showSvp === 'boolean') out.showSvp = raw.showSvp;
  if (typeof raw.showVolume === 'boolean') out.showVolume = raw.showVolume;
  if (typeof raw.showCvd === 'boolean') {
    out.showCvd = raw.showCvd;
    out.showSubpanel = raw.showCvd;
  } else if (typeof raw.showSubpanel === 'boolean') {
    out.showSubpanel = raw.showSubpanel;
  }
  return out;
}

export function loadHeatmapSettings(storageKey = STORAGE_KEY, customStorage = null) {
  const store = getStorage(customStorage);
  if (!store) return {};
  try {
    const raw = store.getItem(storageKey);
    if (!raw) return {};
    return sanitizePersistedSettings(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveHeatmapSettings(options = {}, storageKey = STORAGE_KEY, customStorage = null) {
  const store = getStorage(customStorage);
  if (!store) return false;
  const picked = {};
  for (const key of PERSISTED_KEYS) {
    if (options[key] !== undefined) picked[key] = options[key];
  }
  const clean = sanitizePersistedSettings(picked);
  try {
    store.setItem(storageKey, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function resetHeatmapSettings(storageKey = STORAGE_KEY, customStorage = null) {
  const store = getStorage(customStorage);
  if (!store) return false;
  try {
    store.removeItem(storageKey);
    return true;
  } catch {
    return false;
  }
}

const STYLE_ID = 'heatmap-pro-controls-style';

const CONTROLS_CSS = `
.hmp-ui-root {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 6;
  font-family: "Pretendard", "Inter", -apple-system, BlinkMacSystemFont, sans-serif;
  color: #e2ecf5;
  font-size: 11px;
}
.hmp-top-actions {
  position: absolute;
  top: 2px;
  right: 212px;
  display: flex;
  align-items: center;
  gap: 4px;
  pointer-events: auto;
}
.hmp-btn {
  height: 18px;
  padding: 0 7px;
  border-radius: 3px;
  border: 1px solid rgba(148, 178, 206, 0.28);
  background: rgba(15, 25, 35, 0.92);
  color: #cbd5e1;
  font-size: 10.5px;
  font-weight: 500;
  line-height: 16px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: border-color 0.12s, background 0.12s, color 0.12s;
  white-space: nowrap;
}
.hmp-btn:hover {
  border-color: #38bdf8;
  color: #f8fafc;
  background: rgba(24, 41, 56, 0.96);
}
.hmp-btn.is-active {
  border-color: #38bdf8;
  color: #38bdf8;
  background: rgba(56, 189, 248, 0.14);
}
.hmp-btn.is-warn {
  border-color: #f59e0b;
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.16);
}
.hmp-recenter-float {
  position: absolute;
  bottom: 34px;
  right: 220px;
  pointer-events: auto;
  height: 26px;
  padding: 0 10px;
  border-radius: 13px;
  border: 1px solid rgba(56, 189, 248, 0.72);
  background: rgba(12, 23, 33, 0.94);
  color: #7dd3fc;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  display: none;
  align-items: center;
  gap: 5px;
}
.hmp-recenter-float.is-visible {
  display: inline-flex;
}
.hmp-recenter-float:hover {
  background: rgba(14, 165, 233, 0.22);
  color: #ffffff;
}
.hmp-popover {
  position: absolute;
  top: 26px;
  right: 212px;
  width: 284px;
  max-height: calc(100% - 36px);
  overflow-y: auto;
  pointer-events: auto;
  background: rgba(11, 19, 27, 0.97);
  border: 1px solid rgba(148, 178, 206, 0.3);
  border-radius: 6px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.58);
  padding: 10px 12px;
  display: none;
  flex-direction: column;
  gap: 9px;
}
.hmp-popover.is-open {
  display: flex;
}
.hmp-pop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(148, 178, 206, 0.18);
}
.hmp-pop-title {
  font-weight: 700;
  font-size: 12px;
  color: #f1f5f9;
}
.hmp-pop-close {
  border: none;
  background: transparent;
  color: #8ca0b5;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 4px;
}
.hmp-pop-close:hover { color: #ffffff; }
.hmp-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hmp-section-label {
  font-size: 10px;
  font-weight: 700;
  color: #7dd3fc;
  letter-spacing: 0.02em;
}
.hmp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.hmp-row label {
  color: #cbd5e1;
  font-size: 11px;
  white-space: nowrap;
}
.hmp-val {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10.5px;
  color: #94a3b8;
  min-width: 38px;
  text-align: right;
}
.hmp-select, .hmp-num {
  background: #13212e;
  color: #e2ecf5;
  border: 1px solid rgba(148, 178, 206, 0.26);
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 11px;
  outline: none;
}
.hmp-select:focus, .hmp-num:focus {
  border-color: #38bdf8;
}
.hmp-range {
  flex: 1;
  accent-color: #38bdf8;
  cursor: pointer;
  height: 14px;
}
.hmp-num {
  width: 78px;
  text-align: right;
  font-family: "JetBrains Mono", ui-monospace, monospace;
}
.hmp-preview-bar {
  height: 7px;
  border-radius: 2px;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.hmp-toggles {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px 8px;
}
.hmp-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #cbd5e1;
  cursor: pointer;
  font-size: 11px;
  user-select: none;
}
.hmp-check input {
  margin: 0;
  accent-color: #38bdf8;
  cursor: pointer;
}
.hmp-pop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 178, 206, 0.18);
  gap: 6px;
}
.hmp-hint {
  font-size: 10px;
  color: #64748b;
}
`;

export class HeatmapControls {
  constructor(renderer, { storageKey = STORAGE_KEY, storage = null } = {}) {
    this.renderer = renderer;
    this.storageKey = storageKey;
    this.storage = storage;
    this._open = false;
    this._destroyed = false;
    this._listeners = [];

    const doc = renderer.container.ownerDocument || (typeof document !== 'undefined' ? document : null);
    this.doc = doc;
    this.root = null;
    this.popover = null;
    this.btnSettings = null;
    this.btnFollow = null;
    this.btnRecenter = null;
    this._fields = {};

    if (!doc) return;
    this._injectStyles();
    this._buildDom();
    this.syncFromRenderer();
  }

  _injectStyles() {
    const doc = this.doc;
    if (!doc || !doc.head) return;
    if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CONTROLS_CSS;
    doc.head.appendChild(style);
  }

  _on(el, type, fn, opts) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener(type, fn, opts);
    this._listeners.push([el, type, fn, opts]);
  }

  _el(tag, className, text) {
    const el = this.doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  _buildDom() {
    const doc = this.doc;
    const root = this._el('div', 'hmp-ui-root');
    root.setAttribute?.('data-heatmap-pro-ui', 'true');
    this.root = root;

    // Top-right compact actions bar (sits neatly inside the 22px header bar left of rightPane)
    const topActions = this._el('div', 'hmp-top-actions');
    this.topActions = topActions;

    const btnFollow = this._el('button', 'hmp-btn is-active', '● 자동 추적');
    btnFollow.type = 'button';
    btnFollow.setAttribute?.('data-action', 'toggle-follow');
    btnFollow.title = '현재가 자동 추적 켜기/끄기 (더블클릭으로 복귀)';
    this.btnFollow = btnFollow;

    const btnSettings = this._el('button', 'hmp-btn', '⚙ 설정');
    btnSettings.type = 'button';
    btnSettings.setAttribute?.('data-action', 'toggle-settings');
    btnSettings.setAttribute?.('aria-expanded', 'false');
    btnSettings.title = '히트맵 감도·팔레트·버블·레이어 설정';
    this.btnSettings = btnSettings;

    topActions.appendChild(btnFollow);
    topActions.appendChild(btnSettings);
    root.appendChild(topActions);

    // Floating TradingView-style "Go to realtime / 최신으로 복귀" button when follow is paused
    const btnRecenter = this._el('button', 'hmp-recenter-float', '⏭ 최신으로 복귀');
    btnRecenter.type = 'button';
    btnRecenter.setAttribute?.('data-action', 'recenter');
    this.btnRecenter = btnRecenter;
    root.appendChild(btnRecenter);

    // Settings popover
    const pop = this._el('div', 'hmp-popover');
    pop.setAttribute?.('role', 'dialog');
    pop.setAttribute?.('aria-label', '히트맵 설정');
    this.popover = pop;

    const head = this._el('div', 'hmp-pop-head');
    head.appendChild(this._el('span', 'hmp-pop-title', '히트맵 설정'));
    const closeBtn = this._el('button', 'hmp-pop-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute?.('aria-label', '설정 닫기');
    head.appendChild(closeBtn);
    pop.appendChild(head);

    // Section 1: Palette & Mode
    const secPal = this._el('div', 'hmp-section');
    secPal.appendChild(this._el('div', 'hmp-section-label', '색상 및 팔레트'));

    const palRow = this._el('div', 'hmp-row');
    palRow.appendChild(this._el('label', '', '팔레트'));
    const palSelect = this._el('select', 'hmp-select');
    palSelect.setAttribute?.('data-field', 'palette');
    for (const id of PALETTE_IDS) {
      const opt = doc.createElement('option');
      opt.value = id;
      opt.textContent = PALETTE_LABELS[id] || id;
      palSelect.appendChild(opt);
    }
    palRow.appendChild(palSelect);
    secPal.appendChild(palRow);
    this._fields.palette = palSelect;

    const previewBar = this._el('div', 'hmp-preview-bar');
    secPal.appendChild(previewBar);
    this._fields.previewBar = previewBar;

    const modeRow = this._el('div', 'hmp-row');
    modeRow.appendChild(this._el('label', '', '표시 방식'));
    const modeSelect = this._el('select', 'hmp-select');
    modeSelect.setAttribute?.('data-field', 'mode');
    for (const [val, lbl] of [['size', '유동성 강도 (열화상)'], ['sides', '매수/매도 구분']]) {
      const opt = doc.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      modeSelect.appendChild(opt);
    }
    modeRow.appendChild(modeSelect);
    secPal.appendChild(modeRow);
    this._fields.mode = modeSelect;
    pop.appendChild(secPal);

    // Section 2: Sensitivity (Low/High cutoff, Gamma, Gain, Log scale)
    const secSens = this._el('div', 'hmp-section');
    secSens.appendChild(this._el('div', 'hmp-section-label', '감도 (상·하한 컷오프)'));

    const addSlider = (parent, key, label, min, max, step, fmt) => {
      const row = this._el('div', 'hmp-row');
      row.appendChild(this._el('label', '', label));
      const input = this._el('input', 'hmp-range');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.setAttribute?.('data-field', key);
      const valSpan = this._el('span', 'hmp-val', '');
      row.appendChild(input);
      row.appendChild(valSpan);
      parent.appendChild(row);
      this._fields[key] = { input, valSpan, fmt };
      return input;
    };

    const lowCut = addSlider(secSens, 'lowCutoffPct', '하한 컷오프', 0, 80, 1, v => `${Math.round(v)}%`);
    const highCut = addSlider(secSens, 'highCutoffPct', '상한 컷오프', 20, 100, 1, v => `${Math.round(v)}%`);
    const gammaIn = addSlider(secSens, 'gamma', '대비 (감마)', 0.4, 2.2, 0.05, v => Number(v).toFixed(2));
    const gainIn = addSlider(secSens, 'gain', '증폭 (게인)', 0.3, 3.0, 0.1, v => `${Number(v).toFixed(1)}x`);
    pop.appendChild(secSens);

    // Section 3: Trade Bubbles
    const secBub = this._el('div', 'hmp-section');
    secBub.appendChild(this._el('div', 'hmp-section-label', '체결 버블'));
    const bubScale = addSlider(secBub, 'bubbleScale', '버블 크기', 0.4, 2.0, 0.1, v => `${Number(v).toFixed(1)}x`);

    const minVolRow = this._el('div', 'hmp-row');
    minVolRow.appendChild(this._el('label', '', '최소 체결량'));
    const minVolIn = this._el('input', 'hmp-num');
    minVolIn.type = 'number';
    minVolIn.min = '0';
    minVolIn.step = 'any';
    minVolIn.setAttribute?.('data-field', 'bubbleMinVol');
    minVolRow.appendChild(minVolIn);
    secBub.appendChild(minVolRow);
    this._fields.bubbleMinVol = minVolIn;
    pop.appendChild(secBub);

    // Section 4: Layer Toggles (COB / SVP / 거래량 / CVD / BBO / 버블 / 로그)
    const secLayers = this._el('div', 'hmp-section');
    secLayers.appendChild(this._el('div', 'hmp-section-label', '레이어 표시'));
    const grid = this._el('div', 'hmp-toggles');
    const toggleDefs = [
      ['showLadder', 'COB 호가창'],
      ['showSvp', 'SVP 거래량 프로필'],
      ['showVolume', '하단 거래량'],
      ['showCvd', 'CVD 패널'],
      ['showBubbles', '체결 버블'],
      ['showBbo', 'BBO 호가선'],
      ['logScale', '로그 스케일'],
    ];
    for (const [key, label] of toggleDefs) {
      const lbl = this._el('label', 'hmp-check');
      const cb = doc.createElement('input');
      cb.type = 'checkbox';
      cb.setAttribute?.('data-field', key);
      lbl.appendChild(cb);
      lbl.appendChild(this._el('span', '', label));
      grid.appendChild(lbl);
      this._fields[key] = cb;
    }
    secLayers.appendChild(grid);
    pop.appendChild(secLayers);

    // Footer
    const foot = this._el('div', 'hmp-pop-foot');
    foot.appendChild(this._el('span', 'hmp-hint', '자동 저장됨'));
    const resetBtn = this._el('button', 'hmp-btn', '기본값 복원');
    resetBtn.type = 'button';
    resetBtn.setAttribute?.('data-action', 'reset-settings');
    foot.appendChild(resetBtn);
    pop.appendChild(foot);

    root.appendChild(pop);
    this.renderer.container.appendChild(root);

    // Bind events
    this._on(btnFollow, 'click', () => {
      if (!this.renderer.follow || !this.renderer.autoPrice) {
        this.renderer.fitView();
      } else {
        this.renderer.setFollow(false);
      }
      this.syncFromRenderer();
    });

    this._on(btnRecenter, 'click', () => {
      this.renderer.fitView();
      this.syncFromRenderer();
    });

    this._on(btnSettings, 'click', e => {
      e.stopPropagation?.();
      this.setOpen(!this._open);
    });

    this._on(closeBtn, 'click', () => this.setOpen(false));

    const applyAndSave = partial => {
      this.renderer.setOptions(partial);
      saveHeatmapSettings(this.renderer.options, this.storageKey, this.storage);
      this.syncFromRenderer();
    };

    this._on(palSelect, 'change', () => applyAndSave({ palette: palSelect.value }));
    this._on(modeSelect, 'change', () => applyAndSave({ mode: modeSelect.value }));
    this._on(lowCut, 'input', () => {
      const lo = Number(lowCut.value);
      const hi = Math.max(lo + 5, Number(highCut.value));
      applyAndSave({ lowCutoffPct: lo, highCutoffPct: hi });
    });
    this._on(highCut, 'input', () => {
      const hi = Number(highCut.value);
      const lo = Math.min(Number(lowCut.value), hi - 5);
      applyAndSave({ lowCutoffPct: lo, highCutoffPct: hi });
    });
    this._on(gammaIn, 'input', () => applyAndSave({ gamma: Number(gammaIn.value) }));
    this._on(gainIn, 'input', () => applyAndSave({ gain: Number(gainIn.value) }));
    this._on(bubScale, 'input', () => applyAndSave({ bubbleScale: Number(bubScale.value) }));
    this._on(minVolIn, 'change', () => {
      const v = Math.max(0, Number(minVolIn.value) || 0);
      applyAndSave({ bubbleMinVol: v });
    });
    this._on(minVolIn, 'input', () => {
      const v = Math.max(0, Number(minVolIn.value) || 0);
      applyAndSave({ bubbleMinVol: v });
    });

    for (const [key] of toggleDefs) {
      const cb = this._fields[key];
      this._on(cb, 'change', () => {
        if (key === 'showCvd') {
          applyAndSave({ showCvd: cb.checked, showSubpanel: cb.checked });
        } else {
          applyAndSave({ [key]: cb.checked });
        }
      });
    }

    this._on(resetBtn, 'click', () => {
      resetHeatmapSettings(this.storageKey, this.storage);
      this.renderer.resetSettings();
      this.syncFromRenderer();
    });

    // Close popover when clicking outside or pressing Escape
    this._on(doc, 'mousedown', e => {
      if (!this._open) return;
      if (this.popover && typeof this.popover.contains === 'function' && this.popover.contains(e.target)) return;
      if (this.btnSettings && typeof this.btnSettings.contains === 'function' && this.btnSettings.contains(e.target)) return;
      this.setOpen(false);
    });
    this._on(doc, 'keydown', e => {
      if (e.key === 'Escape' && this._open) {
        e.preventDefault?.();
        e.stopPropagation?.();
        this.setOpen(false);
        this.btnSettings?.focus?.();
      }
    }, true);
  }

  setOpen(open) {
    this._open = Boolean(open);
    if (this.popover && this.popover.classList) {
      this.popover.classList.toggle('is-open', this._open);
    }
    if (this.btnSettings) {
      this.btnSettings.setAttribute?.('aria-expanded', String(this._open));
      this.btnSettings.classList?.toggle('is-active', this._open);
    }
  }

  isOpen() {
    return this._open;
  }

  syncLayout(layout) {
    if (!layout || !this.topActions) return;
    const rightOffset = Math.max(8, (layout.rightPaneW || 0) + 8);
    if (this.topActions.style) {
      this.topActions.style.right = `${rightOffset}px`;
    }
    if (this.popover && this.popover.style) {
      this.popover.style.right = `${rightOffset}px`;
    }
    if (this.btnRecenter && this.btnRecenter.style) {
      this.btnRecenter.style.right = `${rightOffset + 4}px`;
      this.btnRecenter.style.bottom = `${(layout.subpanelH || 0) + (layout.timeAxisH || 22) + 10}px`;
    }
  }

  syncFromRenderer() {
    if (this._destroyed || !this.root) return;
    const opts = this.renderer.options;
    const following = Boolean(this.renderer.follow && this.renderer.autoPrice);

    if (this.btnFollow) {
      this.btnFollow.textContent = following ? '● 자동 추적' : '⏸ 추적 해제';
      this.btnFollow.classList?.toggle('is-active', following);
      this.btnFollow.classList?.toggle('is-warn', !following);
    }
    if (this.btnRecenter && this.btnRecenter.classList) {
      this.btnRecenter.classList.toggle('is-visible', !following);
    }

    if (this._fields.palette) this._fields.palette.value = opts.palette || 'bookmap';
    if (this._fields.mode) this._fields.mode.value = opts.mode || 'size';
    if (this._fields.previewBar && this._fields.previewBar.style) {
      this._fields.previewBar.style.background = buildLegendGradient(opts.palette || 'bookmap');
    }

    for (const key of ['lowCutoffPct', 'highCutoffPct', 'gamma', 'gain', 'bubbleScale']) {
      const f = this._fields[key];
      if (!f) continue;
      const val = opts[key];
      f.input.value = String(val);
      f.valSpan.textContent = f.fmt(val);
    }
    if (this._fields.bubbleMinVol) {
      this._fields.bubbleMinVol.value = String(opts.bubbleMinVol ?? 0);
    }
    for (const key of ['showLadder', 'showSvp', 'showVolume', 'showCvd', 'showBubbles', 'showBbo', 'logScale']) {
      const cb = this._fields[key];
      if (!cb) continue;
      if (key === 'showCvd') {
        cb.checked = opts.showCvd !== false && opts.showSubpanel !== false;
      } else {
        cb.checked = opts[key] !== false;
      }
    }
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    for (const [el, type, fn, opts] of this._listeners) {
      try {
        el.removeEventListener(type, fn, opts);
      } catch {
        // ignore
      }
    }
    this._listeners = [];
    if (this.root && this.root.parentNode) {
      this.root.parentNode.removeChild(this.root);
    }
    this.root = null;
    this.popover = null;
    this.btnSettings = null;
    this.btnFollow = null;
    this.btnRecenter = null;
    this._fields = {};
  }
}
