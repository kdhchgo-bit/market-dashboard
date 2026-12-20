import { INDICATOR_CATALOG, loadIndicator } from '../vendor/lwc-indicators/loader.mjs';
import {
  PINE_CATALOG_FAVORITES_STORAGE_KEY,
  getIndicatorI18n,
  matchesIndicatorSearch,
  readFavoriteIndicatorIds,
  toggleFavoriteIndicatorId,
} from './indicator-i18n-catalog.js';

const STYLE_ATTR = 'data-pine-catalog-style';

const PINE_CATALOG_CSS = `
.pine-catalog {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  background: var(--surface, #171e28);
  border: 1px solid var(--border, #2b3440);
  border-radius: 6px;
  color: var(--text, #e8edf5);
  font-size: 12px;
}

.pine-catalog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pine-catalog-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text, #e8edf5);
}

.pine-catalog-status {
  font-size: 11px;
  color: var(--muted, #aeb9c8);
}

.pine-catalog-status.is-error {
  color: var(--bad, #fb7185);
}

.pine-catalog-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.pine-catalog-search {
  flex: 1 1 140px;
  min-width: 120px;
  height: 28px;
  min-height: 0;
  line-height: 1.2;
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  border: 1px solid var(--border, #2b3440);
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 12px;
}

.pine-catalog input[type="checkbox"] {
  width: auto;
  height: auto;
  padding: 0;
  accent-color: var(--accent, #f7bf69);
}

.pine-catalog-search:focus {
  outline: none;
  border-color: var(--accent, #f7bf69);
}

.pine-catalog-filters {
  display: inline-flex;
  gap: 4px;
}

.pine-catalog-filter {
  height: auto;
  min-height: 0;
  line-height: 1.3;
  background: var(--panel, #141b25);
  color: var(--muted, #aeb9c8);
  border: 1px solid var(--border, #2b3440);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}

.pine-catalog-filter:focus-visible,
.pine-catalog-item:focus-visible {
  outline: 2px solid var(--accent, #f7bf69);
  outline-offset: 1px;
}

.pine-catalog-filter.is-active {
  color: var(--text, #e8edf5);
  border-color: var(--accent, #f7bf69);
  background: rgba(247, 191, 105, 0.12);
}

.pine-catalog-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 190px;
  overflow-x: hidden;
  overflow-y: auto;
}

.pine-catalog-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  height: auto;
  min-height: 0;
  line-height: 1.3;
  text-align: left;
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 5px 6px;
  font-size: 12px;
  cursor: pointer;
}

.pine-catalog-item:hover {
  border-color: var(--border, #2b3440);
}

.pine-catalog-item.is-selected {
  border-color: var(--accent, #f7bf69);
  background: rgba(247, 191, 105, 0.1);
}

.pine-catalog-item.is-loading {
  opacity: 0.72;
}

.pine-catalog-item-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pine-catalog-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.pine-catalog-badge {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 3px;
  border: 1px solid var(--border, #2b3440);
  color: var(--muted, #aeb9c8);
}

.pine-catalog-badge.is-overlay {
  color: var(--accent, #f7bf69);
  border-color: rgba(247, 191, 105, 0.4);
}

.pine-catalog-empty {
  color: var(--muted, #aeb9c8);
  font-size: 11px;
  padding: 8px 4px;
  text-align: center;
}

.pine-catalog-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.pine-catalog-star {
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--muted, #aeb9c8);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.pine-catalog-star:hover {
  border-color: var(--border, #2b3440);
  color: var(--text, #e8edf5);
}

.pine-catalog-star[aria-pressed="true"] {
  color: var(--accent, #f7bf69);
}

.pine-catalog-item-en {
  margin-left: 5px;
  font-size: 10.5px;
  color: var(--muted, #aeb9c8);
}

.pine-catalog-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-top: 1px solid var(--border, #2b3440);
  background: var(--panel, #141b25);
  border-radius: 4px;
  font-size: 11px;
  color: var(--muted, #aeb9c8);
}

.pine-catalog-info-desc {
  color: var(--text, #e8edf5);
  line-height: 1.35;
}

.pine-catalog-info-source {
  font-size: 10px;
  opacity: 0.85;
}
`;

function resolveDocument(container) {
  if (container?.ownerDocument) return container.ownerDocument;
  if (typeof document !== 'undefined') return document;
  return null;
}

function ensureStyleInjected(doc, container) {
  if (!doc || typeof doc.createElement !== 'function') return null;

  if (typeof doc.querySelector === 'function') {
    const existing = doc.querySelector(`style[${STYLE_ATTR}]`);
    if (existing) return existing;
  } else if (doc.head?.children) {
    const found = Array.from(doc.head.children).find(
      (el) => el?.tagName === 'STYLE' && el?.getAttribute?.(STYLE_ATTR) !== null
    );
    if (found) return found;
  }

  const styleEl = doc.createElement('style');
  styleEl.setAttribute?.(STYLE_ATTR, '');
  styleEl.textContent = PINE_CATALOG_CSS;
  const target = doc.head || doc.documentElement || container;
  if (target && typeof target.appendChild === 'function') {
    target.appendChild(styleEl);
  }
  return styleEl;
}

function clearElementChildren(el) {
  if (!el) return;
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  if (Array.isArray(el.children)) {
    while (el.children.length > 0) {
      const child = el.children[el.children.length - 1];
      if (typeof el.removeChild === 'function') {
        el.removeChild(child);
      } else {
        el.children.pop();
      }
    }
  }
  el.textContent = '';
}

function normalizeCategory(entry) {
  const raw = String(entry?.category ?? entry?.kind ?? entry?.source ?? entry?.group ?? 'standard').toLowerCase();
  return raw.includes('community') ? 'community' : 'standard';
}

function normalizeEntry(entry) {
  const id = String(entry?.id ?? '');
  const title = String(entry?.title ?? entry?.name ?? id);
  const shortTitle = entry?.shortTitle ?? entry?.shorttitle ?? '';
  const category = normalizeCategory(entry);
  const overlay = entry?.overlay !== false;
  const i18n = getIndicatorI18n(
    id,
    title,
    '',
    'lightweight-charts-indicators (MIT) · TradingView 기술적 분석 정의'
  );
  return {
    ...entry,
    id,
    title,
    shortTitle,
    koTitle: i18n.ko,
    enTitle: i18n.en || title,
    aliases: i18n.aliases,
    groupKo: i18n.category,
    description: i18n.desc,
    source: i18n.source,
    category,
    overlay,
  };
}

function getCatalogEntries() {
  if (!Array.isArray(INDICATOR_CATALOG)) return [];
  return INDICATOR_CATALOG.map(normalizeEntry).filter((entry) => entry.id.length > 0);
}

function resolveInputsMeta(indicator) {
  if (Array.isArray(indicator?.inputConfig)) return indicator.inputConfig;
  if (Array.isArray(indicator?.inputsMeta)) return indicator.inputsMeta;
  return [];
}

function normalizeInputsForIndicator(indicator, rawInputs) {
  const defaults = (indicator?.defaultInputs && typeof indicator.defaultInputs === 'object')
    ? { ...indicator.defaultInputs }
    : {};
  if (!rawInputs || typeof rawInputs !== 'object' || Array.isArray(rawInputs)) {
    return defaults;
  }

  const metaList = resolveInputsMeta(indicator);
  const keyToId = new Map();
  for (const meta of metaList) {
    if (!meta || typeof meta !== 'object' || !meta.id) continue;
    keyToId.set(String(meta.id), String(meta.id));
    if (meta.title) keyToId.set(String(meta.title), String(meta.id));
    if (meta.name) keyToId.set(String(meta.name), String(meta.id));
  }

  const resolved = { ...defaults };
  for (const [key, value] of Object.entries(rawInputs)) {
    const targetKey = keyToId.get(key) ?? key;
    resolved[targetKey] = value;
  }
  return resolved;
}

function isTransparentColor(color) {
  if (typeof color !== 'string') return true;
  const c = color.trim().toLowerCase();
  if (!c || c === 'transparent' || c === 'none') return true;
  if (/^#[0-9a-f]{8}$/.test(c) && c.endsWith('00')) return true;
  if (/^#[0-9a-f]{4}$/.test(c) && c.endsWith('0')) return true;
  if (/^rgba\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*0(?:\.0+)?\s*\)$/.test(c)) return true;
  return false;
}

function applyTransparency(color, transp) {
  if (typeof color !== 'string' || !color.trim()) return undefined;
  if (!Number.isFinite(transp)) return color;
  const alpha = Math.max(0, Math.min(1, 1 - transp / 100));
  const trimmed = color.trim();
  const hex6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (hex6) {
    const n = parseInt(hex6[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
  }
  const hex3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((ch) => parseInt(ch + ch, 16));
    return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
  }
  return trimmed;
}

function mapCatalogPlotStyle(rawStyle) {
  if (!rawStyle) return undefined;
  const s = String(rawStyle).toLowerCase();
  // pine-renderer maps 'circles' -> 'line-markers' (discrete dots), whereas 'cross' falls back to continuous line.
  if (s === 'cross' || s === 'style_cross') return 'circles';
  return rawStyle;
}

function registerPlotRef(byRef, plot, hidden = false) {
  if (!plot || plot.options?.style === 'fill') return;
  const timeMap = new Map();
  for (const pt of plot.points ?? []) {
    if (Number.isFinite(pt.value)) {
      timeMap.set(pt.time, pt.value);
    }
  }
  const price = Number.isFinite(plot.options?.price) ? plot.options.price : null;
  const refEntry = {
    timeMap,
    price,
    hidden,
    offset: Number.isFinite(plot.options?.offset) ? Math.trunc(plot.options.offset) : 0,
    force_overlay: Boolean(plot.options?.force_overlay),
  };
  if (plot.name) byRef.set(plot.name, refEntry);
  if (plot.title) byRef.set(plot.title, refEntry);
}

function mapMarkerLocation(position) {
  const pos = String(position ?? '').toLowerCase();
  if (pos === 'belowbar') return 'belowbar';
  if (pos === 'abovebar') return 'abovebar';
  if (pos === 'panetop' || pos === 'top') return 'top';
  if (pos === 'panebottom' || pos === 'bottom') return 'bottom';
  if (pos.startsWith('atprice') || pos === 'price') return 'absolute';
  return 'abovebar';
}

function normalizeHlineItem(hline, index) {
  if (!hline || typeof hline !== 'object') return null;
  const opts = hline.options && typeof hline.options === 'object' ? hline.options : {};
  const price = Number.isFinite(hline.price)
    ? hline.price
    : (Number.isFinite(hline.value) ? hline.value : NaN);
  if (!Number.isFinite(price)) return null;
  const color = hline.color ?? opts.color;
  const rawWidth = hline.lineWidth ?? hline.linewidth ?? opts.lineWidth ?? opts.linewidth;
  const linestyle = hline.linestyle ?? hline.lineStyle ?? opts.linestyle ?? opts.lineStyle ?? 'dashed';
  const id = hline.id ?? opts.id ?? `hline_${index}`;
  const title = hline.title ?? opts.title ?? hline.id ?? `Level ${price}`;
  return {
    id: String(id),
    title: String(title),
    price,
    color: color && !isTransparentColor(color) ? color : undefined,
    linewidth: Number.isFinite(rawWidth) ? rawWidth : 1,
    linestyle,
  };
}

function convertLinesToPlots(result, entry, bars) {
  const lines = Array.isArray(result?.lines) ? result.lines : [];
  const labels = Array.isArray(result?.labels) ? result.labels : [];
  if (lines.length === 0) return [];

  const outPlots = [];
  const id = String(entry?.id ?? '');

  // Case 1: Horizontal segment lines (e.g. pivot-points-standard)
  const horizontalCount = lines.filter(
    (ln) => Number.isFinite(ln?.price1) && Number.isFinite(ln?.price2) && Math.abs(ln.price1 - ln.price2) <= 1e-9
  ).length;

  if (id === 'pivot-points-standard' || (horizontalCount > 0 && horizontalCount >= lines.length * 0.8 && labels.length > 0)) {
    const labelMap = new Map();
    for (const lb of labels) {
      if (!lb || !Number.isFinite(lb.price) || lb.time == null) continue;
      const key = `${lb.time}|${lb.price.toFixed(6)}`;
      const text = String(lb.text ?? '').trim();
      const levelName = text.split(/\s+/)[0] || text || 'Pivot';
      labelMap.set(key, { levelName, text, color: lb.textColor ?? lb.color });
    }

    const groups = new Map();
    lines.forEach((ln, idx) => {
      if (!ln || !Number.isFinite(ln.price1)) return;
      const t1 = Math.min(Number(ln.time1), Number(ln.time2));
      const t2 = Math.max(Number(ln.time1), Number(ln.time2));
      if (!Number.isFinite(t1) || !Number.isFinite(t2)) return;
      const key = `${ln.time1}|${ln.price1.toFixed(6)}`;
      const matched = labelMap.get(key);
      const groupName = matched?.levelName ?? `Level ${idx + 1}`;
      if (!groups.has(groupName)) {
        groups.set(groupName, { color: ln.color ?? matched?.color, width: ln.width ?? 1, segments: [] });
      }
      groups.get(groupName).segments.push({ t1, t2, price: ln.price1 });
    });

    const barTimes = bars.map((b) => b.time);
    for (const [levelName, grp] of groups.entries()) {
      const points = [];
      for (const t of barTimes) {
        let val = NaN;
        for (const seg of grp.segments) {
          if (t >= seg.t1 && t <= seg.t2) {
            val = seg.price;
            break;
          }
        }
        points.push(Number.isFinite(val) ? { time: t, value: val } : { time: t });
      }
      if (points.some((pt) => Number.isFinite(pt.value))) {
        outPlots.push({
          name: `pivot_${levelName}`,
          title: levelName,
          options: {
            ...(grp.color && !isTransparentColor(grp.color) ? { color: grp.color } : {}),
            linewidth: Number.isFinite(grp.width) ? grp.width : 1,
          },
          points,
        });
      }
    }

    // Add compact markers for pivot labels
    const markerPoints = labels
      .filter((lb) => lb && lb.time != null && Number.isFinite(lb.price) && lb.text)
      .map((lb) => ({
        time: lb.time,
        value: lb.price,
        ...(lb.textColor && !isTransparentColor(lb.textColor) ? { color: lb.textColor, textcolor: lb.textColor } : {}),
        text: String(lb.text).trim(),
        options: {
          location: 'absolute',
          shape: 'circle',
          size: 'tiny',
          text: String(lb.text).trim(),
          ...(lb.textColor && !isTransparentColor(lb.textColor) ? { textcolor: lb.textColor } : {}),
        },
      }));
    if (markerPoints.length > 0) {
      outPlots.push({
        name: 'pivot_labels',
        title: 'Pivot Labels',
        options: { style: 'shape' },
        points: markerPoints,
      });
    }
    return outPlots;
  }

  // Case 2: Continuous curve/envelope segments grouped by color (e.g. nadaraya-watson-envelope repaint mode)
  const uniqueColors = new Set(lines.map((ln) => ln?.color).filter((c) => typeof c === 'string' && !isTransparentColor(c)));
  if (id === 'nadaraya-watson-envelope' || uniqueColors.size > 1) {
    const byColor = new Map();
    for (const ln of lines) {
      if (!ln || !Number.isFinite(ln.price1) || !Number.isFinite(ln.price2)) continue;
      const color = (typeof ln.color === 'string' && !isTransparentColor(ln.color)) ? ln.color : '#2962FF';
      if (!byColor.has(color)) byColor.set(color, new Map());
      const map = byColor.get(color);
      if (ln.time1 != null) map.set(ln.time1, ln.price1);
      if (ln.time2 != null) map.set(ln.time2, ln.price2);
    }

    let idx = 0;
    for (const [color, ptMap] of byColor.entries()) {
      const points = Array.from(ptMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([time, value]) => ({ time, value }));
      if (points.length === 0) continue;
      const label = id === 'nadaraya-watson-envelope'
        ? (idx === 0 ? 'Upper Envelope' : (idx === 1 ? 'Lower Envelope' : `Envelope ${idx + 1}`))
        : `Line ${idx + 1}`;
      outPlots.push({
        name: `line_plot_${idx}`,
        title: label,
        options: { color, linewidth: 2 },
        points,
      });
      idx += 1;
    }
    return outPlots;
  }

  // Case 3: Polyline / ZigZag segments (single color pivot-to-pivot segments)
  const vertexMap = new Map();
  let lineColor;
  let lineWidth = 2;
  for (const ln of lines) {
    if (!ln || !Number.isFinite(ln.price1) || !Number.isFinite(ln.price2)) continue;
    if (!lineColor && typeof ln.color === 'string' && !isTransparentColor(ln.color)) lineColor = ln.color;
    if (Number.isFinite(ln.width)) lineWidth = ln.width;
    if (ln.time1 != null) vertexMap.set(ln.time1, ln.price1);
    if (ln.time2 != null) vertexMap.set(ln.time2, ln.price2);
  }
  const polyPoints = Array.from(vertexMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([time, value]) => ({ time, value }));
  if (polyPoints.length > 0) {
    outPlots.push({
      name: 'zigzag_line',
      title: entry?.title ?? 'Line',
      options: {
        ...(lineColor ? { color: lineColor } : {}),
        linewidth: lineWidth,
      },
      points: polyPoints,
    });
  }

  if (labels.length > 0) {
    const markerPoints = labels
      .filter((lb) => lb && lb.time != null && lb.text)
      .map((lb) => {
        const yloc = String(lb.yloc ?? '').toLowerCase();
        const location = yloc.includes('below') ? 'belowbar' : (yloc.includes('above') ? 'abovebar' : 'abovebar');
        const text = String(lb.text).replace(/\s*\n\s*/g, ' ').trim();
        const color = (lb.textColor && !isTransparentColor(lb.textColor))
          ? lb.textColor
          : (lb.color && !isTransparentColor(lb.color) ? lb.color : undefined);
        return {
          time: lb.time,
          value: true,
          ...(color ? { color, textcolor: color } : {}),
          text,
          options: {
            location,
            shape: location === 'belowbar' ? 'triangleUp' : 'triangleDown',
            size: lb.size ?? 'small',
            text,
            ...(color ? { textcolor: color } : {}),
          },
        };
      });
    if (markerPoints.length > 0) {
      outPlots.push({
        name: 'line_labels',
        title: 'Labels',
        options: { style: 'shape' },
        points: markerPoints,
      });
    }
  }

  return outPlots;
}

function normalizeAlertConditions(result, indicator) {
  const metaList = Array.isArray(indicator?.alertConditions) ? indicator.alertConditions : [];
  const runtimeList = Array.isArray(result?.alerts) ? result.alerts : [];
  if (metaList.length === 0 && runtimeList.length === 0) return [];

  const byId = new Map();
  for (const item of metaList) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? item.title ?? byId.size);
    byId.set(id, {
      id,
      title: String(item.title ?? id),
      message: String(item.message ?? item.title ?? id),
      triggered: false,
      times: [],
      count: 0,
    });
  }

  for (const item of runtimeList) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id ?? item.title ?? byId.size);
    const existing = byId.get(id);
    const times = Array.isArray(item.times) ? item.times.slice() : [];
    byId.set(id, {
      id,
      title: String(item.title ?? existing?.title ?? id),
      message: String(item.message ?? existing?.message ?? item.title ?? id),
      triggered: Boolean(item.triggered),
      times,
      count: times.length,
    });
  }

  return Array.from(byId.values());
}

function convertIndicatorResult(result, indicator, entry, bars = []) {
  const metaSource = result?.metadata ?? indicator?.metadata ?? entry ?? {};
  const indicatorMeta = {
    title: metaSource.title ?? entry?.title ?? entry?.id ?? 'Indicator',
    shorttitle: metaSource.shorttitle ?? metaSource.shortTitle ?? entry?.shortTitle ?? '',
    overlay: metaSource.overlay !== undefined ? Boolean(metaSource.overlay) : Boolean(entry?.overlay ?? true),
  };

  const plotConfigList = Array.isArray(indicator?.plotConfig) ? indicator.plotConfig : [];
  const plotConfigById = new Map();
  for (const cfg of plotConfigList) {
    if (cfg?.id) plotConfigById.set(String(cfg.id), cfg);
  }

  const visibilityMap = (result?.visibility && typeof result.visibility === 'object')
    ? result.visibility
    : null;

  const richPlots = [];
  const byRef = new Map();
  const rawPlots = result?.plots;
  let visibleFinitePoints = 0;

  if (rawPlots && typeof rawPlots === 'object' && !Array.isArray(rawPlots)) {
    for (const [plotId, rawPoints] of Object.entries(rawPlots)) {
      if (!Array.isArray(rawPoints)) continue;
      const cfg = plotConfigById.get(plotId) ?? {};
      const hiddenByVisibility = typeof cfg.visible === 'string' && visibilityMap?.[cfg.visible] === false;
      const hiddenByDisplay = String(cfg.display ?? '').toLowerCase() === 'none';

      const points = rawPoints.map((pt) => {
        if (!pt || typeof pt !== 'object') return { time: pt };
        const out = { time: pt.time };
        if (Number.isFinite(pt.value)) out.value = pt.value;
        if (pt.color && !isTransparentColor(pt.color)) out.color = pt.color;
        return out;
      });

      const plotObj = {
        name: plotId,
        title: cfg.title ?? plotId,
        options: {
          ...(cfg.color && !isTransparentColor(cfg.color) ? { color: cfg.color } : {}),
          ...(Number.isFinite(cfg.lineWidth ?? cfg.linewidth) ? { linewidth: cfg.lineWidth ?? cfg.linewidth } : {}),
          ...(cfg.style ? { style: mapCatalogPlotStyle(cfg.style) } : {}),
          ...(Number.isFinite(cfg.offset) ? { offset: cfg.offset } : {}),
          ...(Number.isFinite(cfg.histbase) ? { histbase: cfg.histbase } : {}),
          ...(cfg.force_overlay ? { force_overlay: true } : {}),
        },
        points,
      };

      registerPlotRef(byRef, plotObj, hiddenByVisibility);

      if (!hiddenByVisibility && !hiddenByDisplay) {
        if (points.some((pt) => Number.isFinite(pt.value))) {
          visibleFinitePoints += 1;
        }
        richPlots.push(plotObj);
      }
    }
  } else if (Array.isArray(rawPlots)) {
    rawPlots.forEach((plot, index) => {
      if (!plot || !Array.isArray(plot.points)) return;
      const plotObj = {
        name: plot.name ?? `plot${index}`,
        title: plot.title ?? plot.name ?? `Plot ${index + 1}`,
        options: plot.options ? { ...plot.options } : {},
        points: plot.points,
      };
      registerPlotRef(byRef, plotObj, false);
      if (plotObj.points.some((pt) => Number.isFinite(pt.value))) {
        visibleFinitePoints += 1;
      }
      richPlots.push(plotObj);
    });
  }

  // Fallback for drawing-based indicators (pivot-points-standard, zigzag, nadaraya-watson-envelope repaint)
  if (visibleFinitePoints === 0 && Array.isArray(result?.lines) && result.lines.length > 0) {
    const derived = convertLinesToPlots(result, entry, bars);
    for (const dp of derived) {
      registerPlotRef(byRef, dp, false);
      richPlots.push(dp);
    }
  }

  // Horizontal lines: support both result.hlines ({ value, options }) and indicator.hlineConfig ({ id, price, color })
  const rawHlines = (Array.isArray(result?.hlines) && result.hlines.length > 0)
    ? result.hlines
    : (Array.isArray(indicator?.hlineConfig) ? indicator.hlineConfig : []);
  rawHlines.forEach((hline, index) => {
    const norm = normalizeHlineItem(hline, index);
    if (!norm) return;
    const hlinePlot = {
      name: norm.id,
      title: norm.title,
      options: {
        style: 'hline',
        price: norm.price,
        ...(norm.color ? { color: norm.color } : {}),
        linewidth: norm.linewidth,
        linestyle: norm.linestyle,
      },
      points: bars.length > 0 ? [{ time: bars[0].time, value: norm.price }] : [],
    };
    registerPlotRef(byRef, hlinePlot, false);
    richPlots.push(hlinePlot);
  });

  // Fills: merge indicator.fillConfig + result.fills, supporting transp, per-bar colors, and gradients
  const mergedFills = [];
  const seenFillKeys = new Set();
  const pushFill = (fill) => {
    if (!fill || typeof fill !== 'object') return;
    const key = fill.id
      ? `id:${fill.id}`
      : `pair:${fill.plot1 ?? ''}|${fill.plot2 ?? ''}|${fill.options?.title ?? fill.title ?? mergedFills.length}`;
    if (seenFillKeys.has(key)) return;
    seenFillKeys.add(key);
    mergedFills.push(fill);
  };
  if (Array.isArray(indicator?.fillConfig)) {
    for (const f of indicator.fillConfig) pushFill(f);
  }
  if (Array.isArray(result?.fills)) {
    for (const f of result.fills) pushFill(f);
  }

  mergedFills.forEach((fill, index) => {
    const p1Key = String(fill.plot1 ?? '');
    const p2Key = String(fill.plot2 ?? '');
    const p1 = byRef.get(p1Key);
    const p2 = byRef.get(p2Key);
    if (!p1 || !p2) return;
    if (p1.hidden || p2.hidden) return;

    const perBarColors = Array.isArray(fill.colors) ? fill.colors : null;
    const gradient = fill.gradient && typeof fill.gradient === 'object' ? fill.gradient : null;
    const rawColor = fill.options?.color ?? fill.color;
    const transp = fill.options?.transp ?? fill.transp;

    let baseColor = !isTransparentColor(rawColor) ? applyTransparency(rawColor, transp) : undefined;
    if (!baseColor && gradient) {
      const topC = Array.isArray(gradient.topColor) ? gradient.topColor.find((c) => !isTransparentColor(c)) : gradient.topColor;
      const botC = Array.isArray(gradient.bottomColor) ? gradient.bottomColor.find((c) => !isTransparentColor(c)) : gradient.bottomColor;
      const picked = (!isTransparentColor(topC) ? topC : (!isTransparentColor(botC) ? botC : undefined));
      if (picked) baseColor = applyTransparency(picked, 75);
    }

    const points = [];
    for (let i = 0; i < bars.length; i += 1) {
      const bar = bars[i];
      let v1 = p1.timeMap.get(bar.time) ?? p1.price;
      let v2 = p2.timeMap.get(bar.time) ?? p2.price;

      if (gradient) {
        const topV = Array.isArray(gradient.topValue) ? gradient.topValue[i] : gradient.topValue;
        const botV = Array.isArray(gradient.bottomValue) ? gradient.bottomValue[i] : gradient.bottomValue;
        if (Number.isFinite(v1) && Number.isFinite(topV) && Number.isFinite(botV)) {
          const lo = Math.min(topV, botV);
          const hi = Math.max(topV, botV);
          if (v1 < lo || v1 > hi) {
            v1 = NaN;
            v2 = NaN;
          } else {
            const topColorStr = Array.isArray(gradient.topColor) ? gradient.topColor[i] : gradient.topColor;
            v2 = isTransparentColor(topColorStr) ? hi : lo;
          }
        }
      }

      if (Number.isFinite(v1) || Number.isFinite(v2)) {
        const pt = {
          time: bar.time,
          value: [Number.isFinite(v1) ? v1 : null, Number.isFinite(v2) ? v2 : null],
        };
        const barColor = perBarColors?.[i];
        if (barColor && !isTransparentColor(barColor)) {
          pt.color = applyTransparency(barColor, transp);
        }
        points.push(pt);
      }
    }

    const fillOffset = p1.offset === p2.offset && p1.offset !== 0 ? p1.offset : undefined;
    const forceOverlay = Boolean(fill.options?.force_overlay || p1.force_overlay || p2.force_overlay);

    richPlots.push({
      name: fill.id ?? `fill_${index}`,
      title: fill.options?.title ?? fill.title ?? `Fill ${index + 1}`,
      options: {
        style: 'fill',
        plot1: p1Key,
        plot2: p2Key,
        ...(baseColor ? { color: baseColor } : {}),
        ...(fillOffset !== undefined ? { offset: fillOffset } : {}),
        ...(forceOverlay ? { force_overlay: true } : {}),
      },
      points,
    });
  });

  // Markers
  if (Array.isArray(result?.markers) && result.markers.length > 0) {
    const points = result.markers
      .filter((marker) => marker && marker.time != null)
      .map((marker) => {
        const location = mapMarkerLocation(marker.position);
        const value = location === 'absolute' && Number.isFinite(marker.price) ? marker.price : true;
        return {
          time: marker.time,
          value,
          ...(marker.color && !isTransparentColor(marker.color) ? { color: marker.color } : {}),
          ...(marker.text != null ? { text: String(marker.text) } : {}),
          ...(marker.textColor != null && !isTransparentColor(marker.textColor) ? { textcolor: marker.textColor } : {}),
          options: {
            location,
            ...(marker.shape ? { shape: marker.shape } : {}),
            ...(marker.size ? { size: marker.size } : {}),
            ...(marker.text != null ? { text: String(marker.text) } : {}),
            ...(marker.textColor != null && !isTransparentColor(marker.textColor) ? { textcolor: marker.textColor } : {}),
          },
        };
      });
    if (points.length > 0) {
      richPlots.push({
        name: 'markers',
        title: 'Markers',
        options: { style: 'shape' },
        points,
      });
    }
  }

  // Bar colors (e.g. wavetrend, ut-bot)
  if (Array.isArray(result?.barColors) && result.barColors.length > 0) {
    const points = result.barColors
      .filter((item) => item && item.time != null && !isTransparentColor(item.color))
      .map((item) => ({
        time: item.time,
        value: true,
        color: item.color,
      }));
    if (points.length > 0) {
      richPlots.push({
        name: 'barcolor',
        title: 'Bar Color',
        options: { style: 'barcolor' },
        points,
      });
    }
  }

  // Background colors
  if (Array.isArray(result?.bgColors) && result.bgColors.length > 0) {
    const points = result.bgColors
      .filter((item) => item && item.time != null && !isTransparentColor(item.color))
      .map((item) => ({
        time: item.time,
        value: true,
        color: item.color,
      }));
    if (points.length > 0) {
      richPlots.push({
        name: 'bgcolor',
        title: 'Background',
        options: { style: 'background' },
        points,
      });
    }
  }

  const alertConditions = normalizeAlertConditions(result, indicator);

  return {
    richPlots,
    indicatorMeta,
    inputsMeta: resolveInputsMeta(indicator),
    alertConditions,
  };
}

function isInsufficientDataError(err) {
  const msg = String(err?.message ?? err ?? '').toLowerCase();
  return msg.includes('not enough data') || msg.includes('needs at least');
}

/**
 * Loads a catalog indicator by id, executes it on `bars` with `inputs`,
 * and converts its output into `pine-renderer.js`-compatible `{ richPlots, indicatorMeta, inputsMeta, alertConditions }`.
 */
function normalizeCatalogChartContext(chart) {
  if (!chart || typeof chart !== 'object') return undefined;
  return chart.timezone && !chart.session
    ? { ...chart, session: '0000-0000:1234567' }
    : chart;
}

export async function runCatalogIndicator(id, bars = [], inputs = {}, chart = undefined) {
  const entry = getCatalogEntries().find((item) => item.id === id) ?? { id, title: id, overlay: true };
  const indicator = await loadIndicator(id);
  if (!indicator || typeof indicator.calculate !== 'function') {
    throw new Error(`지표를 찾을 수 없습니다: ${id}`);
  }
  const resolvedInputs = normalizeInputsForIndicator(indicator, inputs);
  try {
    const result = await indicator.calculate(bars, resolvedInputs, normalizeCatalogChartContext(chart));
    const converted = convertIndicatorResult(result, indicator, entry, bars);
    return result?.warning ? { ...converted, warning: result.warning } : converted;
  } catch (err) {
    if (isInsufficientDataError(err)) {
      const emptyResult = { metadata: indicator.metadata, plots: {}, alerts: [] };
      const converted = convertIndicatorResult(emptyResult, indicator, entry, bars);
      return {
        ...converted,
        warning: '캔들 데이터가 부족하여 지표를 계산할 수 없습니다.',
      };
    }
    throw err;
  }
}

/**
 * Mounts a searchable/filterable "커뮤니티·내장 지표 (45종)" picker into `container`.
 * @param {{ container: HTMLElement, onSelect?: (selection: { id: string, entry: object, indicator: object, inputsMeta: Array, alertConditions: Array, run: Function }) => void }} options
 */
export function createPineCatalogController({ container, onSelect } = {}) {
  const doc = resolveDocument(container);
  ensureStyleInjected(doc, container);

  const entries = getCatalogEntries();
  const standardCount = entries.filter((item) => item.category === 'standard').length;
  const communityCount = entries.filter((item) => item.category === 'community').length;

  let destroyed = false;
  let activeCategory = 'all';
  let searchQuery = '';
  let selectedId = null;
  let loadingId = null;
  let selectSeq = 0;
  let statusText = '';
  let statusError = false;
  let listEl = null;
  let searchEl = null;
  let statusEl = null;
  let infoDescEl = null;
  let infoSourceEl = null;
  const favorites = readFavoriteIndicatorIds(PINE_CATALOG_FAVORITES_STORAGE_KEY);
  const filterButtons = new Map();

  function updateInfoBar(entry) {
    if (!infoDescEl || !infoSourceEl) return;
    if (!entry) {
      infoDescEl.textContent = '지표를 선택하거나 마우스를 올리면 한국어 설명과 출처가 표시됩니다.';
      infoSourceEl.textContent = '출처: lightweight-charts-indicators (MIT) · TradingView 기술적 분석 정의';
      return;
    }
    const label = entry.koTitle && entry.koTitle !== entry.title
      ? `${entry.koTitle} (${entry.title})`
      : entry.title;
    infoDescEl.textContent = `${label} [${entry.groupKo || '기타'}]: ${entry.description || ''}`;
    infoSourceEl.textContent = `출처: ${entry.source || 'lightweight-charts-indicators (MIT)'}`;
  }

  function getFilteredEntries() {
    const query = searchQuery.trim();
    return entries.filter((entry) => {
      if (activeCategory === 'favorites') {
        if (!favorites.has(entry.id)) return false;
      } else if (activeCategory !== 'all' && entry.category !== activeCategory) {
        return false;
      }
      if (!query) return true;
      return matchesIndicatorSearch(
        {
          id: entry.id,
          ko: entry.koTitle || entry.title,
          en: entry.title,
          category: entry.groupKo || entry.category,
          desc: entry.description || '',
          aliases: entry.aliases || [],
        },
        query,
        [entry.shortTitle, entry.category]
      );
    });
  }

  function updateStatus(text = '', isError = false) {
    statusText = text;
    statusError = Boolean(isError);
    if (!statusEl) return;
    statusEl.textContent = statusText;
    statusEl.className = `pine-catalog-status${statusError ? ' is-error' : ''}`;
  }

  async function handleSelect(entry) {
    if (destroyed) return;
    const seq = ++selectSeq;
    selectedId = entry.id;
    loadingId = entry.id;
    updateStatus('불러오는 중...', false);
    renderList();

    let indicator;
    try {
      indicator = await loadIndicator(entry.id);
    } catch (err) {
      if (destroyed || seq !== selectSeq) return;
      loadingId = null;
      updateStatus(`지표 로드 실패: ${err?.message || entry.title}`, true);
      renderList();
      return;
    }

    if (destroyed || seq !== selectSeq) return;
    loadingId = null;
    if (!indicator || typeof indicator.calculate !== 'function') {
      updateStatus(`지표를 불러올 수 없습니다: ${entry.title}`, true);
      renderList();
      return;
    }

    updateStatus('', false);
    renderList();

    const inputsMeta = resolveInputsMeta(indicator);
    const alertConditions = normalizeAlertConditions(null, indicator);
    const run = async (bars = [], inputs = {}, chart = undefined) => {
      const resolvedInputs = normalizeInputsForIndicator(indicator, inputs);
      try {
        const result = await indicator.calculate(bars, resolvedInputs, normalizeCatalogChartContext(chart));
        const converted = convertIndicatorResult(result, indicator, entry, bars);
        return result?.warning ? { ...converted, warning: result.warning } : converted;
      } catch (err) {
        if (isInsufficientDataError(err)) {
          const emptyResult = { metadata: indicator.metadata, plots: {}, alerts: [] };
          const converted = convertIndicatorResult(emptyResult, indicator, entry, bars);
          return {
            ...converted,
            warning: '캔들 데이터가 부족하여 지표를 계산할 수 없습니다.',
          };
        }
        throw err;
      }
    };

    if (typeof onSelect === 'function') {
      onSelect({
        id: entry.id,
        entry,
        indicator,
        inputsMeta,
        alertConditions,
        run,
      });
    }
  }

  function handleKeyDown(event) {
    if (destroyed || !listEl) return;
    const key = event?.key;
    if (key === 'Escape' && searchQuery) {
      searchQuery = '';
      if (searchEl) searchEl.value = '';
      renderList();
      event.preventDefault?.();
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter') return;
    const filtered = getFilteredEntries();
    if (filtered.length === 0) return;

    const currentIndex = filtered.findIndex((item) => item.id === selectedId);
    if (key === 'ArrowDown') {
      const next = filtered[(currentIndex + 1) % filtered.length];
      selectedId = next.id;
      renderList();
      event.preventDefault?.();
    } else if (key === 'ArrowUp') {
      const prev = filtered[(currentIndex <= 0 ? filtered.length : currentIndex) - 1];
      selectedId = prev.id;
      renderList();
      event.preventDefault?.();
    } else if (key === 'Enter') {
      const target = currentIndex >= 0 ? filtered[currentIndex] : filtered[0];
      if (target) {
        event.preventDefault?.();
        void handleSelect(target);
      }
    }
  }

  function renderList() {
    if (!listEl || !doc || destroyed) return;
    clearElementChildren(listEl);

    const filtered = getFilteredEntries();
    if (filtered.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'pine-catalog-empty';
      empty.textContent = '검색 결과가 없습니다.';
      listEl.appendChild(empty);
      return;
    }

    for (const entry of filtered) {
      const row = doc.createElement('div');
      row.className = 'pine-catalog-row';

      const isFav = favorites.has(entry.id);
      const starBtn = doc.createElement('button');
      starBtn.type = 'button';
      starBtn.className = 'pine-catalog-star';
      starBtn.textContent = isFav ? '★' : '☆';
      starBtn.setAttribute?.('aria-pressed', String(isFav));
      starBtn.setAttribute?.('aria-label', isFav ? `${entry.koTitle} 즐겨찾기 해제` : `${entry.koTitle} 즐겨찾기 추가`);
      starBtn.setAttribute?.('title', isFav ? '즐겨찾기 해제' : '즐겨찾기 추가');
      starBtn.addEventListener?.('click', (ev) => {
        ev?.stopPropagation?.();
        toggleFavoriteIndicatorId(entry.id, favorites, PINE_CATALOG_FAVORITES_STORAGE_KEY);
        updateFilterButtons();
        renderList();
      });

      const itemBtn = doc.createElement('button');
      itemBtn.type = 'button';
      const isSelected = selectedId === entry.id;
      const isLoading = loadingId === entry.id;
      itemBtn.className = `pine-catalog-item${isSelected ? ' is-selected' : ''}${isLoading ? ' is-loading' : ''}`;
      itemBtn.setAttribute?.('data-indicator-id', entry.id);
      itemBtn.setAttribute?.('role', 'option');
      itemBtn.setAttribute?.('aria-selected', String(isSelected));
      const placementLabel = entry.overlay ? '가격 차트 오버레이' : '별도 하단 패널';
      const shortPart = entry.shortTitle && entry.shortTitle !== entry.title ? ` (${entry.shortTitle})` : '';
      const koPrefix = entry.koTitle && entry.koTitle !== entry.title ? `${entry.koTitle} · ` : '';
      itemBtn.setAttribute?.(
        'title',
        `${koPrefix}${entry.title}${shortPart} · ${entry.groupKo || '기타'} · ${placementLabel}\n${entry.description || ''} (출처: ${entry.source || ''})`
      );

      const nameSpan = doc.createElement('span');
      nameSpan.className = 'pine-catalog-item-name';
      nameSpan.textContent = entry.koTitle && entry.koTitle !== entry.title
        ? `${entry.koTitle} (${entry.title})`
        : entry.title;

      const badges = doc.createElement('span');
      badges.className = 'pine-catalog-badges';

      if (entry.overlay) {
        const overlayBadge = doc.createElement('span');
        overlayBadge.className = 'pine-catalog-badge is-overlay';
        overlayBadge.textContent = '오버레이';
        badges.appendChild(overlayBadge);
      }

      const catBadge = doc.createElement('span');
      catBadge.className = 'pine-catalog-badge';
      catBadge.textContent = entry.category === 'community' ? '커뮤니티' : '표준';
      badges.appendChild(catBadge);

      itemBtn.appendChild(nameSpan);
      itemBtn.appendChild(badges);
      itemBtn.addEventListener?.('mouseenter', () => updateInfoBar(entry));
      itemBtn.addEventListener?.('focus', () => updateInfoBar(entry));
      itemBtn.addEventListener?.('click', () => {
        updateInfoBar(entry);
        void handleSelect(entry);
      });

      row.appendChild(starBtn);
      row.appendChild(itemBtn);
      listEl.appendChild(row);
    }
    const activeEntry = filtered.find((e) => e.id === selectedId) || filtered[0] || null;
    updateInfoBar(activeEntry);
  }

  function updateFilterButtons() {
    for (const [cat, btn] of filterButtons.entries()) {
      const active = cat === activeCategory;
      btn.className = `pine-catalog-filter${active ? ' is-active' : ''}`;
      btn.setAttribute?.('aria-pressed', String(active));
      if (cat === 'favorites') {
        btn.textContent = `★ 즐겨찾기 (${favorites.size})`;
      }
    }
  }

  function mount() {
    if (!container || !doc || destroyed) return;
    clearElementChildren(container);

    const root = doc.createElement('div');
    root.className = 'pine-catalog';
    root.addEventListener?.('keydown', handleKeyDown);

    const header = doc.createElement('div');
    header.className = 'pine-catalog-header';
    const title = doc.createElement('span');
    title.className = 'pine-catalog-title';
    title.textContent = `커뮤니티·내장 지표 (${entries.length || 45}종)`;
    header.appendChild(title);

    statusEl = doc.createElement('span');
    statusEl.className = 'pine-catalog-status';
    statusEl.setAttribute?.('role', 'status');
    statusEl.setAttribute?.('aria-live', 'polite');
    header.appendChild(statusEl);

    root.appendChild(header);

    const controls = doc.createElement('div');
    controls.className = 'pine-catalog-controls';

    searchEl = doc.createElement('input');
    searchEl.type = 'search';
    searchEl.className = 'pine-catalog-search';
    searchEl.placeholder = '지표 검색 (한글·영문·초성 예: 볼린저, RSI, EMA)...';
    searchEl.setAttribute?.('aria-label', '지표 검색');
    searchEl.addEventListener?.('input', () => {
      searchQuery = searchEl.value ?? '';
      renderList();
    });
    searchEl.addEventListener?.('keydown', handleKeyDown);
    controls.appendChild(searchEl);

    const filters = doc.createElement('div');
    filters.className = 'pine-catalog-filters';

    const filterDefs = [
      { key: 'all', label: `전체 (${entries.length || 45})` },
      { key: 'favorites', label: `★ 즐겨찾기 (${favorites.size})` },
      { key: 'standard', label: `표준 (${standardCount || 40})` },
      { key: 'community', label: `커뮤니티 (${communityCount || 5})` },
    ];

    for (const def of filterDefs) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `pine-catalog-filter${def.key === activeCategory ? ' is-active' : ''}`;
      btn.textContent = def.label;
      btn.setAttribute?.('data-category', def.key);
      btn.setAttribute?.('aria-pressed', String(def.key === activeCategory));
      btn.addEventListener?.('click', () => {
        activeCategory = def.key;
        updateFilterButtons();
        renderList();
      });
      filterButtons.set(def.key, btn);
      filters.appendChild(btn);
    }

    controls.appendChild(filters);
    root.appendChild(controls);

    listEl = doc.createElement('div');
    listEl.className = 'pine-catalog-list';
    listEl.setAttribute?.('role', 'listbox');
    listEl.setAttribute?.('aria-label', '지표 목록');
    root.appendChild(listEl);

    const infoBox = doc.createElement('div');
    infoBox.className = 'pine-catalog-info';
    infoDescEl = doc.createElement('div');
    infoDescEl.className = 'pine-catalog-info-desc';
    infoSourceEl = doc.createElement('div');
    infoSourceEl.className = 'pine-catalog-info-source';
    infoBox.appendChild(infoDescEl);
    infoBox.appendChild(infoSourceEl);
    root.appendChild(infoBox);

    container.appendChild(root);
    renderList();
  }

  mount();

  return {
    setFilter({ category, query } = {}) {
      if (category !== undefined) {
        activeCategory = category;
        updateFilterButtons();
      }
      if (query !== undefined) {
        searchQuery = String(query);
        if (searchEl) searchEl.value = searchQuery;
      }
      renderList();
    },
    getSelectedId() {
      return selectedId;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      filterButtons.clear();
      clearElementChildren(container);
      listEl = null;
      searchEl = null;
      statusEl = null;
      infoDescEl = null;
      infoSourceEl = null;
    },
  };
}
