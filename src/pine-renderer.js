import {
  ChartTable,
  IndicatorBackground,
  IndicatorDrawings,
  IndicatorFill,
} from 'openalgo-charts';

const DEFAULT_COLORS = ['#ffca79', '#64c2ff', '#cd94ff', '#80dfb3', '#fb95ab', '#dee3ec'];
const MAX_MARKERS_PER_PLOT = 2000;
const MAX_DRAWINGS_PER_PANE = 1000;
const MAX_TABLE_ROWS = 50;
const MAX_TABLE_COLS = 20;

const HIDDEN_DISPLAY_MODES = new Set(['none', 'data_window', 'status_line']);

function sanitizeColor(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'na' || lower === 'nan' || lower === 'null' || lower === 'undefined') return null;
  return trimmed;
}

function hasExplicitNaColor(pt) {
  if (!pt || typeof pt !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(pt, 'color') && sanitizeColor(pt.color) === null) {
    return true;
  }
  if (
    pt.options &&
    typeof pt.options === 'object' &&
    Object.prototype.hasOwnProperty.call(pt.options, 'color') &&
    sanitizeColor(pt.options.color) === null
  ) {
    return true;
  }
  return false;
}

function hasAlphaColor(color) {
  if (typeof color !== 'string') return false;
  const trimmed = color.trim().toLowerCase();
  if (trimmed.startsWith('rgba(') || trimmed.startsWith('hsla(')) return true;
  if (trimmed.startsWith('#') && (trimmed.length === 5 || trimmed.length === 9)) return true;
  return false;
}

function splitColorAlpha(color, defaultOpacity = 1) {
  const valid = sanitizeColor(color);
  if (!valid) return { color: null, opacity: defaultOpacity };
  if (/^#[0-9a-fA-F]{8}$/.test(valid)) {
    const rgb = valid.slice(0, 7);
    const alpha = parseInt(valid.slice(7, 9), 16) / 255;
    return { color: rgb, opacity: Number(alpha.toFixed(3)) };
  }
  if (/^#[0-9a-fA-F]{4}$/.test(valid)) {
    const [, r, g, b, a] = valid;
    const alpha = parseInt(`${a}${a}`, 16) / 255;
    return { color: `#${r}${r}${g}${g}${b}${b}`, opacity: Number(alpha.toFixed(3)) };
  }
  const rgbaMatch = /^rgba\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*([\d.]+)\s*\)$/i.exec(valid);
  if (rgbaMatch) {
    const alpha = Math.max(0, Math.min(1, Number(rgbaMatch[4])));
    return {
      color: `rgb(${Math.round(Number(rgbaMatch[1]))}, ${Math.round(Number(rgbaMatch[2]))}, ${Math.round(Number(rgbaMatch[3]))})`,
      opacity: Number(alpha.toFixed(3)),
    };
  }
  return { color: valid, opacity: defaultOpacity };
}

function applyTransparency(color, transp) {
  const valid = sanitizeColor(color);
  if (!valid) return null;
  if (!Number.isFinite(transp) || hasAlphaColor(valid)) return valid;
  const clamped = Math.max(0, Math.min(100, Number(transp)));
  const alpha = Math.round(((100 - clamped) / 100) * 255);
  if (/^#[0-9a-fA-F]{6}$/.test(valid)) {
    return `${valid}${alpha.toString(16).padStart(2, '0')}`;
  }
  if (/^#[0-9a-fA-F]{3}$/.test(valid)) {
    const [, r, g, b] = valid;
    return `#${r}${r}${g}${g}${b}${b}${alpha.toString(16).padStart(2, '0')}`;
  }
  return valid;
}

function mapLineStyle(rawStyle) {
  const s = String(rawStyle ?? '').toLowerCase();
  if (s.includes('dot')) return 'dotted';
  if (s.includes('solid')) return 'solid';
  return 'dashed';
}

function mapSeriesType(rawStyle) {
  const s = String(rawStyle ?? '').toLowerCase();
  if (s === 'candle' || s === 'plotcandle' || s === 'candlestick') return 'candlestick';
  if (s === 'bar' || s === 'plotbar') return 'bar';
  if (s === 'style_columns' || s === 'columns') return 'column';
  if (s === 'style_histogram' || s === 'histogram') return 'histogram';
  if (s === 'style_area' || s === 'area' || s === 'style_areabr' || s === 'areabr') return 'area';
  if (
    s === 'style_stepline' ||
    s === 'stepline' ||
    s === 'style_steplinebr' ||
    s === 'steplinebr' ||
    s === 'style_stepline_diamond'
  ) {
    return 'step';
  }
  if (s === 'style_circles' || s === 'circles' || s === 'style_cross' || s === 'cross') {
    return 'line-markers';
  }
  return 'line';
}

function mapMarkerPosition(rawLocation) {
  const loc = String(rawLocation ?? '').toLowerCase();
  if (loc.includes('belowbar')) return 'belowBar';
  if (loc.includes('abovebar')) return 'aboveBar';
  if (loc.includes('top')) return 'paneTop';
  if (loc.includes('bottom')) return 'paneBottom';
  if (loc.includes('absolute')) return 'atPrice';
  return 'aboveBar';
}

function mapMarkerShape(rawShape, position) {
  const s = String(rawShape ?? '').toLowerCase();
  if (s.includes('triangleup') || s.includes('triangle_up')) return 'triangleUp';
  if (s.includes('triangledown') || s.includes('triangle_down')) return 'triangleDown';
  if (s.includes('arrowup') || s.includes('arrow_up')) return 'arrowUp';
  if (s.includes('arrowdown') || s.includes('arrow_down')) return 'arrowDown';
  if (s.includes('circle')) return 'circle';
  if (s.includes('square')) return 'square';
  if (s.includes('diamond')) return 'diamond';
  if (s.includes('flag')) return 'flag';
  if (s.includes('xcross')) return 'xcross';
  if (s.includes('cross')) return 'cross';
  if (s.includes('labelup') || s.includes('label_up')) return 'labelUp';
  if (s.includes('labeldown') || s.includes('label_down')) return 'labelDown';
  return position === 'belowBar' ? 'triangleUp' : 'triangleDown';
}

function mapMarkerSize(rawSize) {
  const s = String(rawSize ?? '').toLowerCase();
  if (s.includes('tiny')) return 'tiny';
  if (s.includes('large') || s.includes('huge') || s.includes('big')) return 'big';
  if (s.includes('normal') || s.includes('medium')) return 'medium';
  return 'small';
}

function mapFontSize(rawSize, fallback = 11) {
  if (Number.isFinite(Number(rawSize)) && Number(rawSize) > 0) return Number(rawSize);
  const s = String(rawSize ?? '').toLowerCase();
  if (s.includes('tiny')) return 9;
  if (s.includes('small')) return 10;
  if (s.includes('large')) return 14;
  if (s.includes('huge')) return 17;
  if (s.includes('normal')) return 12;
  return fallback;
}

function mapHorizontalAlign(rawAlign) {
  const s = String(rawAlign ?? '').toLowerCase();
  if (s.includes('left')) return 'left';
  if (s.includes('right')) return 'right';
  return 'center';
}

function mapVerticalAlign(rawAlign) {
  const s = String(rawAlign ?? '').toLowerCase();
  if (s.includes('top')) return 'top';
  if (s.includes('bottom')) return 'bottom';
  return 'middle';
}

function mapTablePosition(rawPos) {
  const s = String(rawPos ?? '').toLowerCase().replace(/_/g, '-');
  const valid = new Set([
    'top-left',
    'top-center',
    'top-right',
    'middle-left',
    'middle-center',
    'middle-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
  ]);
  return valid.has(s) ? s : 'top-right';
}

function mapTextFormatting(rawFmt) {
  const s = String(rawFmt ?? '').toLowerCase();
  return {
    bold: s.includes('bold'),
    italic: s.includes('italic'),
  };
}

function formatPlotDisplayName(plot) {
  const raw = String(plot?.title ?? plot?.name ?? '').trim();
  if (!raw) return '';
  if (/^bgcolor#\d+$/i.test(raw)) return '배경색';
  if (/^barcolor#\d+$/i.test(raw)) return '캔들색';
  if (/^plotarrow#\d+$/i.test(raw)) return '화살표';
  if (/^plotshape#\d+$/i.test(raw)) return '신호';
  if (/^plotchar#\d+$/i.test(raw)) return '문자 마커';
  if (/^hline#\d+$/i.test(raw)) return '기준선';
  const unnamedPlotMatch = /^(?:plot)?#(\d+)$/i.exec(raw);
  if (unnamedPlotMatch) return `플롯 ${Number(unnamedPlotMatch[1]) + 1}`;
  return raw;
}

function isHiddenPlot(plot) {
  const display = String(plot?.options?.display ?? '').toLowerCase().trim();
  return HIDDEN_DISPLAY_MODES.has(display);
}

function resolvePlotByRef(plotsByKey, ref) {
  if (typeof ref !== 'string' || !ref) return null;
  return plotsByKey.get(ref) ?? null;
}

/**
 * Create a Pine Script host renderer bound to an openalgo-charts Chart instance.
 */
export function createPineRenderer(chart, { primarySeries = null, colors = DEFAULT_COLORS } = {}) {
  const seriesEntries = [];
  const priceLineEntries = [];
  const fillEntries = [];
  const markerEntries = [];
  const tableEntries = [];
  let barColorState = null;
  let dedicatedPaneIndex = null;
  let dedicatedPaneRef = null;
  let visible = true;
  let destroyed = false;

  function getPrimaryPaneIndex() {
    return typeof chart?.primaryPaneIndex === 'function' ? chart.primaryPaneIndex() : 0;
  }

  function ensureDedicatedPaneIndex() {
    if (dedicatedPaneIndex !== null) return dedicatedPaneIndex;
    const panes = typeof chart?.panes === 'function' ? chart.panes() : [];
    dedicatedPaneIndex = Math.max(1, panes.length);
    return dedicatedPaneIndex;
  }

  function targetPaneFor(plot, indicatorMeta, extraForceOverlay = false) {
    if (extraForceOverlay || plot?.options?.force_overlay === true) {
      return getPrimaryPaneIndex();
    }
    if (indicatorMeta?.overlay === false) {
      return ensureDedicatedPaneIndex();
    }
    return getPrimaryPaneIndex();
  }

  function clear() {
    if (barColorState) {
      try {
        barColorState.series?.setData?.(barColorState.originalBars);
      } catch {
        // Ignore stale barcolor restore errors.
      }
      barColorState = null;
    }
    for (const entry of markerEntries) {
      try {
        entry.layer?.setMarkers?.([]);
        chart?.removePrimitive?.(entry.layer);
      } catch {
        // Ignore stale marker cleanup errors.
      }
    }
    markerEntries.length = 0;

    for (const entry of fillEntries) {
      try {
        chart?.removePrimitive?.(entry.primitive);
      } catch {
        // Ignore stale fill cleanup errors.
      }
    }
    fillEntries.length = 0;

    for (const entry of tableEntries) {
      if (entry.attached) {
        try {
          chart?.removePrimitive?.(entry.primitive);
        } catch {
          // Ignore stale table cleanup errors.
        }
        entry.attached = false;
      }
    }
    tableEntries.length = 0;

    for (const entry of priceLineEntries) {
      if (entry.instance) {
        try {
          chart?.removePrimitive?.(entry.instance);
        } catch {
          // Ignore stale price line cleanup errors.
        }
        entry.instance = null;
      }
    }
    priceLineEntries.length = 0;

    for (const entry of seriesEntries) {
      try {
        entry.series?.remove?.();
      } catch {
        // Ignore stale series cleanup errors.
      }
    }
    seriesEntries.length = 0;

    if (dedicatedPaneIndex !== null && typeof chart?.removePane === 'function') {
      const primaryIdx = getPrimaryPaneIndex();
      const panes = typeof chart?.panes === 'function' ? chart.panes() : [];
      let removeIdx = -1;
      if (dedicatedPaneRef && Array.isArray(panes)) {
        removeIdx = panes.indexOf(dedicatedPaneRef);
      }
      if (removeIdx < 0 && dedicatedPaneIndex < panes.length) {
        removeIdx = dedicatedPaneIndex;
      }
      if (removeIdx >= 0 && removeIdx !== primaryIdx) {
        try {
          chart.removePane(removeIdx, { force: true });
        } catch {
          // Ignore pane removal errors if chart was destroyed.
        }
      }
    }
    dedicatedPaneIndex = null;
    dedicatedPaneRef = null;
  }

  function setVisible(nextVisible) {
    visible = Boolean(nextVisible);
    for (const entry of seriesEntries) {
      if (entry.isAnchor) continue;
      try {
        entry.series?.applyOptions?.({ visible });
      } catch {
        // Ignore stale series visibility errors.
      }
    }
    for (const entry of fillEntries) {
      try {
        entry.primitive?.setVisible?.(visible);
      } catch {
        // Ignore stale fill visibility errors.
      }
    }
    for (const entry of tableEntries) {
      if (visible && !entry.attached) {
        try {
          chart?.addPrimitive?.(entry.primitive, entry.paneIndex);
          entry.attached = true;
        } catch {
          entry.attached = false;
        }
      } else if (!visible && entry.attached) {
        try {
          chart?.removePrimitive?.(entry.primitive);
        } catch {
          // Ignore stale table visibility errors.
        }
        entry.attached = false;
      }
    }
    if (barColorState) {
      try {
        barColorState.series?.setData?.(visible ? barColorState.coloredBars : barColorState.originalBars);
      } catch {
        // Ignore stale barcolor visibility errors.
      }
    }
    for (const entry of markerEntries) {
      try {
        entry.layer?.setMarkers?.(visible ? entry.markers : []);
      } catch {
        // Ignore stale marker visibility errors.
      }
    }
    for (const entry of priceLineEntries) {
      if (visible && !entry.instance) {
        try {
          entry.instance = chart?.addPriceLine?.(entry.opts, entry.paneIndex) ?? null;
        } catch {
          entry.instance = null;
        }
      } else if (!visible && entry.instance) {
        try {
          chart?.removePrimitive?.(entry.instance);
        } catch {
          // Ignore stale price line removal errors.
        }
        entry.instance = null;
      }
    }
  }

  function render({ richPlots = [], indicatorMeta = null, bars = [] } = {}) {
    if (destroyed || !chart) return { names: [] };
    clear();

    const plots = Array.isArray(richPlots) ? richPlots : [];
    const barIndexByTime = new Map();
    for (let i = 0; i < bars.length; i += 1) {
      barIndexByTime.set(bars[i].time, i);
    }
    const barStepSec = bars.length >= 2
      ? Math.max(1, bars[bars.length - 1].time - bars[bars.length - 2].time)
      : 60;

    const resolveTimeIndex = (time) => {
      if (typeof chart?.dataLayer?.timeToIndex === 'function') {
        const idx = chart.dataLayer.timeToIndex(time);
        if (Number.isFinite(idx)) return idx;
      }
      return barIndexByTime.get(time);
    };

    const resolveAnchorTime = (x, xloc) => {
      if (!Number.isFinite(Number(x))) return null;
      const num = Number(x);
      if (String(xloc ?? '').toLowerCase() === 'bt') {
        return num > 1e11 ? num / 1000 : num;
      }
      if (!bars.length) return null;
      const idx = Math.trunc(num);
      if (idx >= 0 && idx < bars.length) return bars[idx].time;
      if (idx >= bars.length) {
        return bars[bars.length - 1].time + (idx - (bars.length - 1)) * barStepSec;
      }
      return bars[0].time + idx * barStepSec;
    };

    const resolveBarForAnchor = (x, xloc) => {
      if (!bars.length || !Number.isFinite(Number(x))) return null;
      if (String(xloc ?? '').toLowerCase() === 'bt') {
        const sec = Number(x) > 1e11 ? Number(x) / 1000 : Number(x);
        const idx = resolveTimeIndex(sec);
        if (Number.isFinite(idx) && idx >= 0 && idx < bars.length) return bars[idx];
        return null;
      }
      const idx = Math.trunc(Number(x));
      if (idx >= 0 && idx < bars.length) return bars[idx];
      return null;
    };

    const plotsByKey = new Map();
    for (const plot of plots) {
      if (!plot || typeof plot !== 'object') continue;
      if (plot.name) plotsByKey.set(plot.name, plot);
      if (plot.title) plotsByKey.set(plot.title, plot);
    }

    const seriesPlots = [];
    const fillPlots = [];
    const hlinePlots = [];
    const shapePlots = [];
    const bgPlots = [];
    const barColorPlots = [];
    const drawingPlots = [];
    const tablePlots = [];
    const warningPlots = [];
    const names = [];

    for (const plot of plots) {
      if (!plot || typeof plot !== 'object') continue;
      const style = String(plot.options?.style ?? '').toLowerCase();
      if (style === 'fill') fillPlots.push(plot);
      else if (style === 'hline') hlinePlots.push(plot);
      else if (style === 'shape' || style === 'char' || style === 'arrow') shapePlots.push(plot);
      else if (style === 'background') bgPlots.push(plot);
      else if (style === 'barcolor') barColorPlots.push(plot);
      else if (
        style === 'drawing_line' ||
        style === 'label' ||
        style === 'drawing_box' ||
        style === 'drawing_polyline' ||
        style === 'linefill'
      ) {
        drawingPlots.push(plot);
      } else if (style === 'table') {
        tablePlots.push(plot);
      } else if (style === 'warning') {
        warningPlots.push(plot);
      } else {
        seriesPlots.push(plot);
      }
    }

    const paneFirstSeries = new Map();

    // 1. Series plots (line, linebr, columns, circles, cross, area, step, histogram, candle, bar)
    seriesPlots.forEach((plot, index) => {
      if (isHiddenPlot(plot)) return;
      const paneIndex = targetPaneFor(plot, indicatorMeta);
      const rawStyle = plot.options?.style;
      const seriesType = mapSeriesType(rawStyle);
      const fallbackColor = colors[index % colors.length];
      const defaultColor = applyTransparency(
        sanitizeColor(plot.options?.color) ?? fallbackColor,
        plot.options?.transp
      ) ?? fallbackColor;
      const lineWidth = Number.isFinite(plot.options?.linewidth) ? plot.options.linewidth : 2;
      const barOffset = Number.isFinite(plot.options?.offset) ? Math.trunc(plot.options.offset) : 0;

      const style = {
        color: defaultColor,
        lineWidth,
        title: plot.title ?? plot.name,
        visible,
      };
      if (plot.options?.linestyle) {
        style.lineStyle = mapLineStyle(plot.options.linestyle);
      }
      if (barOffset !== 0) {
        style.barOffset = barOffset;
      }
      if (seriesType === 'column' || seriesType === 'histogram') {
        style.base = Number.isFinite(plot.options?.histbase) ? plot.options.histbase : 0;
      }
      if (seriesType === 'line-markers') {
        style.markers = true;
        style.markersOnly = true;
        style.markerRadius = Math.max(2, lineWidth + 1);
      }

      const series = chart.addSeries(seriesType, { paneIndex, style });
      if (paneIndex === dedicatedPaneIndex && !dedicatedPaneRef) {
        const panes = typeof chart?.panes === 'function' ? chart.panes() : [];
        dedicatedPaneRef = panes[paneIndex] ?? null;
      }
      if (!paneFirstSeries.has(paneIndex)) {
        paneFirstSeries.set(paneIndex, series);
      }

      const data = [];
      if (seriesType === 'candlestick' || seriesType === 'bar') {
        for (const pt of plot.points ?? []) {
          if (hasExplicitNaColor(pt)) {
            data.push({ time: pt.time });
            continue;
          }
          if (Array.isArray(pt.value) && pt.value.length >= 4 && pt.value.slice(0, 4).every(Number.isFinite)) {
            const item = {
              time: pt.time,
              open: pt.value[0],
              high: pt.value[1],
              low: pt.value[2],
              close: pt.value[3],
            };
            const rawPtColor = sanitizeColor(pt.color) ?? sanitizeColor(pt.options?.color);
            const ptColor = applyTransparency(rawPtColor, plot.options?.transp);
            if (ptColor) item.color = ptColor;
            const wickColor = sanitizeColor(pt.wickcolor) ?? sanitizeColor(pt.options?.wickcolor) ?? sanitizeColor(plot.options?.wickcolor);
            if (wickColor) item.wickColor = wickColor;
            const borderColor = sanitizeColor(pt.bordercolor) ?? sanitizeColor(pt.options?.bordercolor) ?? sanitizeColor(plot.options?.bordercolor);
            if (borderColor) item.borderColor = borderColor;
            data.push(item);
          } else {
            data.push({ time: pt.time });
          }
        }
      } else {
        for (const pt of plot.points ?? []) {
          if (hasExplicitNaColor(pt)) {
            data.push({ time: pt.time });
            continue;
          }
          if (Number.isFinite(pt.value)) {
            const item = { time: pt.time, value: pt.value };
            const rawPtColor = sanitizeColor(pt.color) ?? sanitizeColor(pt.options?.color);
            const ptColor = applyTransparency(rawPtColor, plot.options?.transp);
            if (ptColor) item.color = ptColor;
            data.push(item);
          } else {
            data.push({ time: pt.time });
          }
        }
      }
      series.setData(data);
      seriesEntries.push({ series, paneIndex, isAnchor: false });
      names.push(formatPlotDisplayName(plot));
    });

    // Ensure dedicated pane exists if only hline/fill/plotshape/bgcolor/drawings/tables target it.
    const primaryIdx = getPrimaryPaneIndex();
    const needsDedicated = [
      ...fillPlots,
      ...hlinePlots,
      ...shapePlots,
      ...bgPlots,
      ...drawingPlots,
      ...tablePlots,
    ].some((plot) => {
      const target = targetPaneFor(plot, indicatorMeta);
      return target !== primaryIdx;
    });
    if (needsDedicated && dedicatedPaneIndex !== null && !paneFirstSeries.has(dedicatedPaneIndex)) {
      const anchor = chart.addSeries('line', {
        paneIndex: dedicatedPaneIndex,
        style: { visible: false, priceLineVisible: false, lastValueVisible: false },
      });
      const panes = typeof chart?.panes === 'function' ? chart.panes() : [];
      dedicatedPaneRef = panes[dedicatedPaneIndex] ?? null;
      paneFirstSeries.set(dedicatedPaneIndex, anchor);
      seriesEntries.push({ series: anchor, paneIndex: dedicatedPaneIndex, isAnchor: true });
    }

    // 2. Fill plots (IndicatorFill + chart.addPrimitive, supporting solid, per-bar color, na color, and gradient)
    fillPlots.forEach((plot, index) => {
      const p1 = resolvePlotByRef(plotsByKey, plot.options?.plot1);
      const p2 = resolvePlotByRef(plotsByKey, plot.options?.plot2);
      const forceOverlay = Boolean(
        plot.options?.force_overlay || p1?.options?.force_overlay || p2?.options?.force_overlay
      );
      const paneIndex = targetPaneFor(plot, indicatorMeta, forceOverlay);

      const off1 = Number.isFinite(p1?.options?.offset) ? Math.trunc(p1.options.offset) : 0;
      const off2 = Number.isFinite(p2?.options?.offset) ? Math.trunc(p2.options.offset) : 0;
      const fillOffset = Number.isFinite(plot.options?.offset)
        ? Math.trunc(plot.options.offset)
        : (off1 === off2 ? off1 : 0);

      const fallbackColor = colors[index % colors.length];
      const baseColor = applyTransparency(
        sanitizeColor(plot.options?.color) ?? fallbackColor,
        plot.options?.transp
      ) ?? fallbackColor;

      let rawTopColor = sanitizeColor(plot.options?.top_color);
      let rawBottomColor = sanitizeColor(plot.options?.bottom_color);
      let rawTopValue = plot.options?.top_value;
      let rawBottomValue = plot.options?.bottom_value;
      if (!rawTopColor || !rawBottomColor) {
        const pts = plot.points ?? [];
        for (let i = pts.length - 1; i >= 0; i -= 1) {
          const po = pts[i]?.options;
          if (!po) continue;
          const tc = sanitizeColor(po.top_color);
          const bc = sanitizeColor(po.bottom_color);
          if (tc && bc) {
            rawTopColor = tc;
            rawBottomColor = bc;
            if (Number.isFinite(po.top_value)) rawTopValue = po.top_value;
            if (Number.isFinite(po.bottom_value)) rawBottomValue = po.bottom_value;
            break;
          }
        }
      }
      const topColor = applyTransparency(rawTopColor, plot.options?.transp);
      const bottomColor = applyTransparency(rawBottomColor, plot.options?.transp);
      const gradient = topColor && bottomColor
        ? {
            topColor,
            bottomColor,
            ...(Number.isFinite(rawTopValue) ? { topValue: rawTopValue } : {}),
            ...(Number.isFinite(rawBottomValue) ? { bottomValue: rawBottomValue } : {}),
          }
        : undefined;

      const fillPoints = [];
      let anyPointHasAlpha = false;
      for (const pt of plot.points ?? []) {
        if (!Array.isArray(pt.value) || pt.value.length < 2) continue;
        const baseIdx = resolveTimeIndex(pt.time);
        if (!Number.isFinite(baseIdx)) continue;
        if (hasExplicitNaColor(pt)) {
          fillPoints.push({ index: baseIdx + fillOffset, a: null, b: null });
          continue;
        }
        const a = Number.isFinite(pt.value[0]) ? pt.value[0] : null;
        const b = Number.isFinite(pt.value[1]) ? pt.value[1] : null;
        const fp = { index: baseIdx + fillOffset, a, b };
        const rawPtColor = sanitizeColor(pt.color) ?? sanitizeColor(pt.options?.color);
        const ptColor = applyTransparency(rawPtColor, plot.options?.transp);
        if (ptColor) {
          fp.color = ptColor;
          if (hasAlphaColor(ptColor)) anyPointHasAlpha = true;
        }
        fillPoints.push(fp);
      }

      const usesAlpha = gradient
        ? (hasAlphaColor(gradient.topColor) || hasAlphaColor(gradient.bottomColor))
        : (hasAlphaColor(baseColor) || anyPointHasAlpha);

      const fillOpts = {
        colorUp: baseColor,
        colorDown: baseColor,
        opacity: usesAlpha ? 1 : 0.2,
      };
      if (gradient) {
        fillOpts.gradient = gradient;
      }

      const fill = new IndicatorFill(fillOpts);
      fill.setPoints(fillPoints);
      fill.setVisible(visible);
      chart.addPrimitive(fill, paneIndex);
      fillEntries.push({ primitive: fill, paneIndex });
    });

    // 3. Horizontal lines (chart.addPriceLine)
    hlinePlots.forEach((plot, index) => {
      if (isHiddenPlot(plot)) return;
      const paneIndex = targetPaneFor(plot, indicatorMeta);
      const firstFinite = (plot.points ?? []).find(pt => Number.isFinite(pt.value));
      const price = Number.isFinite(plot.options?.price)
        ? plot.options.price
        : firstFinite?.value;
      if (!Number.isFinite(price)) return;

      const fallbackColor = colors[index % colors.length];
      const lineColor = applyTransparency(
        sanitizeColor(plot.options?.color) ?? fallbackColor,
        plot.options?.transp
      ) ?? fallbackColor;

      const opts = {
        id: `pine-hline-${index}-${plot.name ?? 'level'}`,
        price,
        color: lineColor,
        lineWidth: Number.isFinite(plot.options?.linewidth) ? plot.options.linewidth : 1,
        lineStyle: mapLineStyle(plot.options?.linestyle),
        label: plot.title ?? plot.name,
      };
      const instance = visible ? (chart.addPriceLine?.(opts, paneIndex) ?? null) : null;
      priceLineEntries.push({ opts, paneIndex, instance });
      names.push(formatPlotDisplayName(plot));
    });

    // 4. Plotshape / Plotchar / Plotarrow markers (series.createMarkers + setMarkers)
    shapePlots.forEach((plot, index) => {
      if (isHiddenPlot(plot)) return;
      const paneIndex = targetPaneFor(plot, indicatorMeta);
      const hostSeries = paneIndex === getPrimaryPaneIndex()
        ? (primarySeries ?? chart.primarySeries?.() ?? paneFirstSeries.get(paneIndex))
        : (paneFirstSeries.get(paneIndex) ?? primarySeries ?? chart.primarySeries?.());
      if (!hostSeries || typeof hostSeries.createMarkers !== 'function') return;

      const style = String(plot.options?.style ?? '').toLowerCase();
      const isChar = style === 'char';
      const colorUp = sanitizeColor(plot.options?.colorup);
      const colorDown = sanitizeColor(plot.options?.colordown);
      const isArrow = style === 'arrow' || colorUp != null || colorDown != null;
      const defaultColor = sanitizeColor(plot.options?.color) ?? colors[index % colors.length];
      const hasPlotLocation = plot.options?.location != null;
      const position = mapMarkerPosition(plot.options?.location);
      const defaultShape = isChar
        ? (plot.options?.shape ? mapMarkerShape(plot.options.shape, position) : 'circle')
        : mapMarkerShape(plot.options?.shape ?? plot.options?.style, position);
      const defaultSize = mapMarkerSize(plot.options?.size);
      const plotOffset = Number.isFinite(plot.options?.offset) ? Math.trunc(plot.options.offset) : 0;
      const markers = [];

      for (const pt of plot.points ?? []) {
        if (hasExplicitNaColor(pt)) continue;

        let active = false;
        let isUpArrow = false;
        if (isArrow) {
          if (Number.isFinite(pt.value) && pt.value !== 0) {
            active = true;
            isUpArrow = pt.value > 0;
          } else if (pt.value === true) {
            active = true;
            isUpArrow = true;
          }
        } else {
          active = pt.value === true || (Number.isFinite(pt.value) && pt.value !== 0);
        }
        if (!active) continue;

        const rawOffset = Number.isFinite(pt.offset)
          ? Math.trunc(pt.offset)
          : (Number.isFinite(pt.options?.offset) ? Math.trunc(pt.options.offset) : plotOffset);

        let markerTime = pt.time;
        if (rawOffset !== 0) {
          const baseIdx = resolveTimeIndex(pt.time);
          if (!Number.isFinite(baseIdx)) continue;
          const shiftedIdx = baseIdx + rawOffset;
          if (shiftedIdx < 0 || shiftedIdx >= bars.length) continue;
          markerTime = bars[shiftedIdx].time;
        }

        const ptPos = pt.options?.location
          ? mapMarkerPosition(pt.options.location)
          : (isArrow && !hasPlotLocation ? (isUpArrow ? 'belowBar' : 'aboveBar') : position);
        const ptShape = pt.options?.shape
          ? mapMarkerShape(pt.options.shape, ptPos)
          : (isArrow && !plot.options?.shape ? (isUpArrow ? 'arrowUp' : 'arrowDown') : defaultShape);
        const ptColor = sanitizeColor(pt.color)
          ?? sanitizeColor(pt.options?.color)
          ?? (isArrow ? (isUpArrow ? colorUp : colorDown) : null)
          ?? defaultColor;

        const marker = {
          time: markerTime,
          position: ptPos,
          shape: ptShape,
          size: pt.options?.size ? mapMarkerSize(pt.options.size) : defaultSize,
          color: ptColor,
        };
        if (ptPos === 'atPrice' && Number.isFinite(pt.value)) {
          marker.price = pt.value;
        }

        const charVal = isChar ? (pt.options?.char ?? plot.options?.char) : null;
        const rawText = pt.text ?? pt.options?.text ?? plot.options?.text;
        const charStr = charVal != null ? String(charVal) : '';
        const textStr = rawText != null ? String(rawText) : '';
        const combinedText = charStr && textStr && charStr !== textStr
          ? `${charStr} ${textStr}`
          : (charStr || textStr);
        if (combinedText.length > 0) {
          marker.text = combinedText;
        }

        const textColor = sanitizeColor(pt.textcolor)
          ?? sanitizeColor(pt.options?.textcolor)
          ?? sanitizeColor(plot.options?.textcolor);
        if (textColor != null) {
          marker.textColor = textColor;
        }
        markers.push(marker);
      }

      const safeMarkers = markers.length > MAX_MARKERS_PER_PLOT
        ? markers.slice(-MAX_MARKERS_PER_PLOT)
        : markers;
      const layer = hostSeries.createMarkers(() => bars);
      layer.setMarkers(visible ? safeMarkers : []);
      markerEntries.push({ layer, markers: safeMarkers });
      names.push(formatPlotDisplayName(plot));
    });

    // 5. Background colors (IndicatorBackground + chart.addPrimitive)
    bgPlots.forEach((plot) => {
      if (isHiddenPlot(plot)) return;
      const paneIndex = targetPaneFor(plot, indicatorMeta);
      const plotOffset = Number.isFinite(plot.options?.offset) ? Math.trunc(plot.options.offset) : 0;
      const plotColor = sanitizeColor(plot.options?.color);
      const bgColors = new Array(bars.length).fill(null);

      for (const pt of plot.points ?? []) {
        const active = pt.value === true || (Number.isFinite(pt.value) && pt.value !== 0);
        if (!active || hasExplicitNaColor(pt)) continue;
        const rawColor = sanitizeColor(pt.color) ?? sanitizeColor(pt.options?.color) ?? plotColor;
        const ptColor = applyTransparency(rawColor, plot.options?.transp);
        if (!ptColor) continue;
        const baseIdx = resolveTimeIndex(pt.time);
        if (!Number.isFinite(baseIdx)) continue;
        const rawOffset = Number.isFinite(pt.offset)
          ? Math.trunc(pt.offset)
          : (Number.isFinite(pt.options?.offset) ? Math.trunc(pt.options.offset) : plotOffset);
        const targetIdx = baseIdx + rawOffset;
        if (targetIdx >= 0 && targetIdx < bars.length) {
          bgColors[targetIdx] = ptColor;
        }
      }

      const bg = new IndicatorBackground();
      bg.setColors(bgColors, bars);
      bg.setVisible(visible);
      chart.addPrimitive(bg, paneIndex);
      fillEntries.push({ primitive: bg, paneIndex });
      if (plot.title || plot.name) {
        names.push(formatPlotDisplayName(plot));
      }
    });

    // 6. Bar colors (apply per-bar color on primarySeries without creating a line series)
    if (barColorPlots.length > 0) {
      const hostSeries = primarySeries ?? chart.primarySeries?.();
      const sourceBars = (typeof chart?.primaryBars === 'function' ? chart.primaryBars() : null) ?? bars;
      if (hostSeries && typeof hostSeries.setData === 'function' && Array.isArray(sourceBars) && sourceBars.length > 0) {
        const originalBars = sourceBars.map(bar => ({ ...bar }));
        const coloredBars = sourceBars.map(bar => ({ ...bar }));

        for (const plot of barColorPlots) {
          const plotOffset = Number.isFinite(plot.options?.offset) ? Math.trunc(plot.options.offset) : 0;
          const plotColor = sanitizeColor(plot.options?.color);
          for (const pt of plot.points ?? []) {
            const active = pt.value === true || (Number.isFinite(pt.value) && pt.value !== 0);
            if (!active || hasExplicitNaColor(pt)) continue;
            const ptColor = sanitizeColor(pt.color) ?? sanitizeColor(pt.options?.color) ?? plotColor;
            if (!ptColor) continue;
            const baseIdx = resolveTimeIndex(pt.time);
            if (!Number.isFinite(baseIdx)) continue;
            const rawOffset = Number.isFinite(pt.offset)
              ? Math.trunc(pt.offset)
              : (Number.isFinite(pt.options?.offset) ? Math.trunc(pt.options.offset) : plotOffset);
            const targetIdx = baseIdx + rawOffset;
            if (targetIdx >= 0 && targetIdx < coloredBars.length) {
              coloredBars[targetIdx].color = ptColor;
            }
          }
          if (plot.title || plot.name) {
            names.push(formatPlotDisplayName(plot));
          }
        }

        barColorState = { series: hostSeries, originalBars, coloredBars };
        if (visible) {
          hostSeries.setData(coloredBars);
        }
      }
    }

    // 7. Pine Drawing objects (line, label, box, polyline, linefill -> IndicatorDrawings)
    if (drawingPlots.length > 0) {
      const drawingsByPane = new Map();
      const pushDrawing = (paneIdx, drawing) => {
        if (!drawingsByPane.has(paneIdx)) drawingsByPane.set(paneIdx, []);
        drawingsByPane.get(paneIdx).push(drawing);
      };

      const counts = { line: 0, label: 0, box: 0, polyline: 0, linefill: 0 };

      for (const plot of drawingPlots) {
        const style = String(plot.options?.style ?? '').toLowerCase();
        const items = Array.isArray(plot.items) ? plot.items : [];

        for (const item of items) {
          if (!item || typeof item !== 'object' || item._deleted === true) continue;
          const paneIdx = targetPaneFor(plot, indicatorMeta, item.force_overlay === true);

          if (style === 'drawing_line') {
            const t1 = resolveAnchorTime(item.x1, item.xloc);
            const t2 = resolveAnchorTime(item.x2, item.xloc);
            if (t1 === null || t2 === null || !Number.isFinite(Number(item.y1)) || !Number.isFinite(Number(item.y2))) {
              continue;
            }
            const ext = String(item.extend ?? 'none').toLowerCase();
            pushDrawing(paneIdx, {
              kind: 'line',
              from: { time: t1, price: Number(item.y1) },
              to: { time: t2, price: Number(item.y2) },
              color: sanitizeColor(item.color) ?? colors[0],
              lineWidth: Number.isFinite(Number(item.width)) ? Math.max(1, Number(item.width)) : 1,
              lineStyle: mapLineStyle(item.style || 'solid'),
              extendLeft: ext === 'l' || ext === 'left' || ext === 'b' || ext === 'both',
              extendRight: ext === 'r' || ext === 'right' || ext === 'b' || ext === 'both',
            });
            counts.line += 1;
          } else if (style === 'drawing_box') {
            const tLeft = resolveAnchorTime(item.left, item.xloc);
            const tRight = resolveAnchorTime(item.right, item.xloc);
            if (tLeft === null || tRight === null || !Number.isFinite(Number(item.top)) || !Number.isFinite(Number(item.bottom))) {
              continue;
            }
            const bg = splitColorAlpha(item.bgcolor, 0.2);
            const fmt = mapTextFormatting(item.text_formatting);
            const boxDrawing = {
              kind: 'box',
              from: { time: tLeft, price: Number(item.top) },
              to: { time: tRight, price: Number(item.bottom) },
              color: sanitizeColor(item.border_color) ?? bg.color ?? colors[1],
              lineWidth: Number.isFinite(Number(item.border_width)) ? Math.max(0, Number(item.border_width)) : 1,
            };
            if (bg.color) {
              boxDrawing.fillColor = bg.color;
              boxDrawing.opacity = bg.opacity;
            }
            if (item.text != null && String(item.text).length > 0) {
              boxDrawing.text = String(item.text);
              const tc = sanitizeColor(item.text_color);
              if (tc) boxDrawing.textColor = tc;
              boxDrawing.fontSize = mapFontSize(item.text_size, 11);
              boxDrawing.align = mapHorizontalAlign(item.text_halign);
              boxDrawing.textAlign = mapHorizontalAlign(item.text_halign);
              boxDrawing.verticalAlign = mapVerticalAlign(item.text_valign);
              if (fmt.bold) boxDrawing.bold = true;
              if (fmt.italic) boxDrawing.italic = true;
            }
            pushDrawing(paneIdx, boxDrawing);
            counts.box += 1;
          } else if (style === 'label') {
            const t = resolveAnchorTime(item.x, item.xloc);
            if (t === null) continue;
            const yloc = String(item.yloc ?? 'pr').toLowerCase();
            let price = Number.isFinite(Number(item.y)) ? Number(item.y) : null;
            let vAlign = 'middle';
            if (yloc === 'ab' || yloc === 'abovebar') {
              const bar = resolveBarForAnchor(item.x, item.xloc);
              if (bar && Number.isFinite(bar.high)) {
                const pad = Number.isFinite(bar.low) ? Math.max(0, (bar.high - bar.low) * 0.15) : 0;
                price = bar.high + pad;
              }
              vAlign = 'bottom';
            } else if (yloc === 'bl' || yloc === 'belowbar') {
              const bar = resolveBarForAnchor(item.x, item.xloc);
              if (bar && Number.isFinite(bar.low)) {
                const pad = Number.isFinite(bar.high) ? Math.max(0, (bar.high - bar.low) * 0.15) : 0;
                price = bar.low - pad;
              }
              vAlign = 'top';
            }
            if (!Number.isFinite(price)) continue;

            const lblStyle = String(item.style ?? '').toLowerCase();
            if (vAlign === 'middle') {
              if (lblStyle.includes('down')) vAlign = 'bottom';
              else if (lblStyle.includes('up')) vAlign = 'top';
            }
            const fmt = mapTextFormatting(item.text_formatting);
            const labelDrawing = {
              kind: 'label',
              at: { time: t, price },
              text: item.text != null ? String(item.text) : '',
              color: lblStyle.includes('none') ? 'transparent' : (sanitizeColor(item.color) ?? colors[0]),
              textColor: sanitizeColor(item.textcolor) ?? '#ffffff',
              fontSize: mapFontSize(item.size, 11),
              textAlign: mapHorizontalAlign(item.textalign),
              align: lblStyle.includes('left') ? 'left' : (lblStyle.includes('right') ? 'right' : 'center'),
              verticalAlign: vAlign,
            };
            if (fmt.bold) labelDrawing.bold = true;
            if (fmt.italic) labelDrawing.italic = true;
            if (item.tooltip) labelDrawing.tooltip = String(item.tooltip);
            pushDrawing(paneIdx, labelDrawing);
            counts.label += 1;
          } else if (style === 'drawing_polyline') {
            const rawPts = Array.isArray(item.points) ? item.points : [];
            const anchors = [];
            for (const pt of rawPts) {
              if (!pt || typeof pt !== 'object') continue;
              const xVal = pt.time != null ? pt.time : pt.index;
              const xloc = pt.time != null ? 'bt' : (item.xloc || 'bi');
              const t = resolveAnchorTime(xVal, xloc);
              if (t !== null && Number.isFinite(Number(pt.price))) {
                anchors.push({ time: t, price: Number(pt.price) });
              }
            }
            if (anchors.length < 2) continue;
            const fill = splitColorAlpha(item.fill_color, 0.2);
            const poly = {
              kind: 'polyline',
              points: anchors,
              curve: item.curved ? 'smooth' : 'linear',
              color: sanitizeColor(item.line_color) ?? colors[0],
              lineWidth: Number.isFinite(Number(item.line_width)) ? Math.max(1, Number(item.line_width)) : 1,
              closed: Boolean(item.closed),
            };
            if (fill.color) {
              poly.fillColor = fill.color;
              poly.opacity = fill.opacity;
            }
            pushDrawing(paneIdx, poly);
            counts.polyline += 1;
          } else if (style === 'linefill') {
            const l1 = item.line1;
            const l2 = item.line2;
            if (!l1 || !l2 || l1._deleted || l2._deleted) continue;
            const a1 = resolveAnchorTime(l1.x1, l1.xloc);
            const a2 = resolveAnchorTime(l1.x2, l1.xloc);
            const b1 = resolveAnchorTime(l2.x1, l2.xloc);
            const b2 = resolveAnchorTime(l2.x2, l2.xloc);
            if (
              a1 === null || a2 === null || b1 === null || b2 === null ||
              !Number.isFinite(Number(l1.y1)) || !Number.isFinite(Number(l1.y2)) ||
              !Number.isFinite(Number(l2.y1)) || !Number.isFinite(Number(l2.y2))
            ) {
              continue;
            }
            const fill = splitColorAlpha(item.color, 0.2);
            pushDrawing(paneIdx, {
              kind: 'polyline',
              points: [
                { time: a1, price: Number(l1.y1) },
                { time: a2, price: Number(l1.y2) },
                { time: b2, price: Number(l2.y2) },
                { time: b1, price: Number(l2.y1) },
              ],
              curve: 'linear',
              color: 'transparent',
              lineWidth: 0,
              closed: true,
              fillColor: fill.color ?? colors[0],
              opacity: fill.opacity,
            });
            counts.linefill += 1;
          }
        }
      }

      for (const [paneIdx, items] of drawingsByPane.entries()) {
        if (!items.length) continue;
        const safeItems = items.length > MAX_DRAWINGS_PER_PANE
          ? items.slice(-MAX_DRAWINGS_PER_PANE)
          : items;
        const layer = new IndicatorDrawings();
        layer.setItems(safeItems);
        layer.setVisible(visible);
        chart.addPrimitive(layer, paneIdx);
        fillEntries.push({ primitive: layer, paneIndex: paneIdx });
      }

      if (counts.line > 0) names.push(`라인(${counts.line})`);
      if (counts.label > 0) names.push(`라벨(${counts.label})`);
      if (counts.box > 0) names.push(`박스(${counts.box})`);
      if (counts.polyline > 0) names.push(`폴리라인(${counts.polyline})`);
      if (counts.linefill > 0) names.push(`라인필(${counts.linefill})`);
    }

    // 8. Pine Tables (table.new / table.cell / table.merge_cells -> ChartTable)
    const occupiedTablePositions = new Set();
    if (tablePlots.length > 0) {
      let tableCount = 0;
      for (const plot of tablePlots) {
        const items = Array.isArray(plot.items) ? plot.items : [];
        for (const tbl of items) {
          if (!tbl || typeof tbl !== 'object' || tbl._deleted === true) continue;
          const rawRows = (Array.isArray(tbl.cells) ? tbl.cells : []).slice(0, MAX_TABLE_ROWS);
          if (!rawRows.length) continue;

          // Compute colSpan / rowSpan from PineTS _merged/_merge_parent and tbl.merges
          const spanMap = new Map();
          for (let r = 0; r < rawRows.length; r += 1) {
            const row = (Array.isArray(rawRows[r]) ? rawRows[r] : []).slice(0, MAX_TABLE_COLS);
            for (let c = 0; c < row.length; c += 1) {
              const cell = row[c];
              if (cell?._merged && Array.isArray(cell._merge_parent) && cell._merge_parent.length >= 2) {
                const [pCol, pRow] = cell._merge_parent;
                const key = `${pRow}:${pCol}`;
                const prev = spanMap.get(key) ?? { colSpan: 1, rowSpan: 1 };
                prev.colSpan = Math.max(prev.colSpan, c - pCol + 1);
                prev.rowSpan = Math.max(prev.rowSpan, r - pRow + 1);
                spanMap.set(key, prev);
              }
            }
          }
          if (Array.isArray(tbl.merges)) {
            for (const m of tbl.merges) {
              if (!m || typeof m !== 'object') continue;
              const sr = Number(m.startRow);
              const sc = Number(m.startCol);
              const er = Number(m.endRow);
              const ec = Number(m.endCol);
              if (Number.isFinite(sr) && Number.isFinite(sc) && Number.isFinite(er) && Number.isFinite(ec)) {
                const key = `${sr}:${sc}`;
                const prev = spanMap.get(key) ?? { colSpan: 1, rowSpan: 1 };
                prev.colSpan = Math.max(prev.colSpan, ec - sc + 1);
                prev.rowSpan = Math.max(prev.rowSpan, er - sr + 1);
                spanMap.set(key, prev);
              }
            }
          }

          const tableBg = sanitizeColor(tbl.bgcolor);
          const rows = rawRows.map((row, rIdx) => {
            if (!Array.isArray(row)) return [];
            return row.slice(0, MAX_TABLE_COLS).map((cell, cIdx) => {
              if (!cell || typeof cell !== 'object') return { text: '' };
              const fmt = mapTextFormatting(cell.text_formatting);
              const out = {
                text: cell.text != null ? String(cell.text) : '',
                align: mapHorizontalAlign(cell.text_halign),
                verticalAlign: mapVerticalAlign(cell.text_valign),
              };
              const cellBg = sanitizeColor(cell.bgcolor) ?? tableBg;
              if (cellBg) out.bgColor = cellBg;
              const cellFg = sanitizeColor(cell.text_color);
              if (cellFg) out.textColor = cellFg;
              if (cell.text_size && String(cell.text_size).toLowerCase() !== 'auto') {
                out.fontSize = mapFontSize(cell.text_size, 11);
              }
              if (fmt.bold) out.bold = true;
              if (fmt.italic) out.italic = true;
              if (cell.tooltip) out.tooltip = String(cell.tooltip);
              const span = spanMap.get(`${rIdx}:${cIdx}`);
              if (span) {
                if (span.colSpan > 1) out.colSpan = span.colSpan;
                if (span.rowSpan > 1) out.rowSpan = span.rowSpan;
              }
              return out;
            });
          });

          const position = mapTablePosition(tbl.position);
          occupiedTablePositions.add(position);
          const paneIdx = targetPaneFor(plot, indicatorMeta, tbl.force_overlay === true);

          const tableOpts = {
            position,
            margin: position === 'top-right' ? 36 : (position === 'bottom-right' ? 42 : 10),
            cellWidth: 'auto',
            cellHeight: 22,
            fontSize: 11,
            borderWidth: Number.isFinite(Number(tbl.border_width)) ? Math.max(0, Number(tbl.border_width)) : 1,
          };
          const borderColor = sanitizeColor(tbl.border_color);
          if (borderColor) tableOpts.borderColor = borderColor;
          const frameColor = sanitizeColor(tbl.frame_color);
          if (frameColor) {
            tableOpts.frameColor = frameColor;
            tableOpts.frameWidth = Number.isFinite(Number(tbl.frame_width)) ? Math.max(1, Number(tbl.frame_width)) : 1;
          }

          const tablePrim = new ChartTable(tableOpts);
          tablePrim.setRows(rows);
          if (visible) {
            chart.addPrimitive(tablePrim, paneIdx);
          }
          tableEntries.push({ primitive: tablePrim, paneIndex: paneIdx, attached: visible });
          tableCount += 1;
        }
      }
      if (tableCount > 0) names.push(`테이블(${tableCount})`);
    }

    // 9. Unsupported-feature / runtime warnings notice (visible on chart + status bar)
    if (warningPlots.length > 0) {
      const allWarnings = [];
      for (const plot of warningPlots) {
        if (Array.isArray(plot.warnings)) {
          allWarnings.push(...plot.warnings);
        }
      }
      if (allWarnings.length > 0) {
        const position = occupiedTablePositions.has('bottom-left') ? 'top-left' : 'bottom-left';
        const rows = [
          [
            {
              text: `⚠ Pine 지원 제한 (${allWarnings.length}건)`,
              bgColor: '#2a2214e6',
              textColor: '#fbbf24',
              align: 'left',
              bold: true,
              fontSize: 11,
            },
          ],
          ...allWarnings.slice(0, 5).map(w => [
            {
              text: w.line ? `[L${w.line}] ${w.message}` : w.message,
              bgColor: '#171e28e6',
              textColor: '#e8edf5',
              align: 'left',
              fontSize: 10,
            },
          ]),
        ];
        const notice = new ChartTable({
          position,
          margin: 10,
          cellWidth: 'auto',
          cellHeight: 20,
          fontSize: 10,
          borderColor: '#f59e0b66',
          borderWidth: 1,
          frameColor: '#f59e0b',
          frameWidth: 1,
        });
        notice.setRows(rows);
        const paneIdx = getPrimaryPaneIndex();
        if (visible) {
          chart.addPrimitive(notice, paneIdx);
        }
        tableEntries.push({ primitive: notice, paneIndex: paneIdx, attached: visible });

        const summary = allWarnings.map(w => w.feature).filter(Boolean).slice(0, 2).join(', ');
        names.push(`⚠ 지원 제한(${allWarnings.length}건${summary ? `: ${summary}` : ''})`);
      }
    }

    return { names };
  }

  function destroy() {
    destroyed = true;
    clear();
  }

  return {
    render,
    setVisible,
    clear,
    destroy,
  };
}
