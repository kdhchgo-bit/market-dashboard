import { Footprint } from 'openalgo-charts/profile';
import { createFootprintMissingOverlay } from './footprint-missing-overlay.js';
import { createFootprintEstimateOverlay } from './footprint-estimate-overlay.js';
import { compactStatText, mergeEstimateStats } from './footprint-estimate-table.js';
import { computeAutoRowTicks } from './footprint-calc.js';
import {
  FOOTPRINT_TARGET_ROWS_PRESETS,
  FOOTPRINT_PRICE_STEP_PRESETS,
  resolveFootprintRowConfig,
} from './footprint-settings.js';

/**
 * Korean labels for openalgo-charts/profile Footprint bottom summary table rows
 * (maps the library's built-in English footer labels).
 */
export const FOOTPRINT_KOREAN_TABLE_LABELS = Object.freeze({
  'Total Volume': '총 거래량',
  'Total Ask Volume': '매수 거래량',
  'Total Bid Volume': '매도 거래량',
  Delta: '델타',
  'Delta %': '델타 %',
  'Cumulative Delta': '누적 델타',
  'Min Delta': '최소 델타',
  'Max Delta': '최대 델타',
  Trades: '체결 건수',
  'Cumulative Volume': '누적 거래량',
  'Cum. Delta / Volume': '누적 델타/거래량',
  'Session Letter': '세션',
});

/**
 * Korean labels for per-bar statistics cards (maps built-in short English labels).
 */
export const FOOTPRINT_KOREAN_CARD_LABELS = Object.freeze({
  Volume: '거래량',
  'Ask Volume': '매수량',
  'Bid Volume': '매도량',
  Delta: '델타',
  'Delta %': '델타 %',
  CVD: '누적 델타',
  'Min Delta': '최소 델타',
  'Max Delta': '최대 델타',
  Trades: '체결 건수',
  'Cum Volume': '누적량',
  'CVD / Volume': 'CVD/거래량',
  Session: '세션',
});

export const FOOTPRINT_AUTO_MIN_BAR_SPACING = 104;
export const FOOTPRINT_AUTO_TARGET_BAR_SPACING = 112;
export const FOOTPRINT_AUTO_MAX_BAR_SPACING = 220;
export const FOOTPRINT_AUTO_TARGET_ROW_HEIGHT_PX = 18;
export const FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING = 8;
export const FOOTPRINT_DEFAULT_RIGHT_OFFSET = 4;
export const FOOTPRINT_ZOOMED_BAR_SPACING_THRESHOLD = 40;
export const FOOTPRINT_AUTO_TARGET_ROWS_PER_BAR = 9;
export const FOOTPRINT_MIN_READABLE_FONT = 6.5;

const CANDLE_LIKE_SERIES_TYPES = new Set([
  'candlestick',
  'heikin-ashi',
  'volume-candle',
]);

const TRANSPARENT_COLOR = 'rgba(0, 0, 0, 0)';

const EXTENDED_SERIES_COLOR_KEYS = Object.freeze([
  'color',
  'upColor',
  'downColor',
  'borderUpColor',
  'borderDownColor',
  'wickUpColor',
  'wickDownColor',
  'areaTopColor',
  'areaBottomColor',
  'topColor',
  'bottomColor',
  'highColor',
  'lowColor',
  'closeColor',
]);

const NICE_MANTISSAS = Object.freeze([1, 2, 5]);
const FINE_NICE_MANTISSAS = Object.freeze([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8]);

/**
 * Snap a positive multiplier upward to a clean 1-2-5 progression (1, 2, 5, 10, 20, 50, ...).
 */
export function snapToNiceRowMultiplier(raw, { min = 1, max = 5000 } = {}) {
  const floor = Number.isFinite(min) && min >= 1 ? Math.floor(min) : 1;
  const ceil = Number.isFinite(max) && max >= floor ? Math.floor(max) : Math.max(floor, 5000);
  if (!Number.isFinite(raw) || raw <= floor) return floor;
  if (raw >= ceil) return ceil;

  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  for (const m of NICE_MANTISSAS) {
    const candidate = Math.round(m * base);
    if (candidate >= raw - 1e-9 && candidate >= floor) {
      return Math.min(ceil, candidate);
    }
  }
  return Math.min(ceil, Math.round(10 * base));
}

/**
 * Compute an automatic row-tick multiplier so that each footprint price row
 * exceeds the library's minTextHeight readability threshold for the visible price range.
 */
function snapToFineNiceMultiplier(raw, { min = 1, max = 5000 } = {}) {
  const floor = Number.isFinite(min) && min >= 1 ? Math.floor(min) : 1;
  const ceil = Number.isFinite(max) && max >= floor ? Math.floor(max) : Math.max(floor, 5000);
  if (!Number.isFinite(raw) || raw <= floor) return floor;
  if (raw >= ceil) return ceil;

  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  for (const m of FINE_NICE_MANTISSAS) {
    const candidate = Math.round(m * base);
    if (candidate >= raw - 1e-9 && candidate >= floor) {
      return Math.min(ceil, candidate);
    }
  }
  return Math.min(ceil, Math.round(10 * base));
}

function resolveMedianBarRange(bars, baseTickSize) {
  if (!Array.isArray(bars) || bars.length === 0) return 0;
  const recent = bars.slice(-20);
  const ranges = [];
  for (const bar of recent) {
    if (!bar) continue;
    if (Number.isFinite(bar.high) && Number.isFinite(bar.low) && bar.high > bar.low) {
      ranges.push(bar.high - bar.low);
    } else if (Array.isArray(bar.cells) && bar.cells.length > 0) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const c of bar.cells) {
        if (!Number.isFinite(c?.price)) continue;
        if (c.price < lo) lo = c.price;
        if (c.price > hi) hi = c.price;
      }
      const step = Number.isFinite(bar.rowSize) && bar.rowSize > 0 ? bar.rowSize : baseTickSize;
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        ranges.push(Math.max(step, (hi - lo) + step));
      }
    }
  }
  if (ranges.length === 0) return 0;
  ranges.sort((a, b) => a - b);
  return ranges[Math.floor(ranges.length / 2)];
}

export function computeReadableRowTicks({
  priceSpan,
  plotHeightPx,
  baseTickSize,
  bars = [],
  minTextHeight = 14,
  targetRowHeightPx = FOOTPRINT_AUTO_TARGET_ROW_HEIGHT_PX,
  targetRowsPerBar = FOOTPRINT_AUTO_TARGET_ROWS_PER_BAR,
  heatmapCoexist = false,
  minRowsPerBar = null,
  minTicks = 1,
  maxTicks = 5000,
} = {}) {
  const floor = Number.isFinite(minTicks) && minTicks >= 1 ? Math.floor(minTicks) : 1;
  const ceil = Number.isFinite(maxTicks) && maxTicks >= floor ? Math.floor(maxTicks) : Math.max(floor, 5000);
  if (!Number.isFinite(baseTickSize) || baseTickSize <= 0) return floor;

  if (Number.isFinite(priceSpan) && priceSpan > 0 && Number.isFinite(plotHeightPx) && plotHeightPx > 0) {
    const pricePerPx = priceSpan / plotHeightPx;
    const medianBarRange = resolveMedianBarRange(bars, baseTickSize);
    if (medianBarRange > 0) {
      // TradingView-style auto row sizing: fit bar volatility (~8-10 rows/bar)
      // while enforcing a readable pixel-height floor AND preventing wide vertical spans
      // (e.g. heatmap+footprint coexist or old spikes) from collapsing bars to 3-5 coarse rows.
      const desiredRows = Number.isFinite(targetRowsPerBar) && targetRowsPerBar >= 3
        ? targetRowsPerBar
        : FOOTPRINT_AUTO_TARGET_ROWS_PER_BAR;
      const volStep = medianBarRange / desiredRows;
      const readableFloorPx = Number.isFinite(minTextHeight)
        ? Math.max(9.5, minTextHeight)
        : 14;
      const minReadableStep = pricePerPx * readableFloorPx;
      const enforceMinRows = Boolean(heatmapCoexist) || (Number.isFinite(minRowsPerBar) && minRowsPerBar >= 3);
      if (enforceMinRows) {
        const minRows = Number.isFinite(minRowsPerBar) && minRowsPerBar >= 3
          ? Math.min(desiredRows, minRowsPerBar)
          : 7.5;
        const maxCoarseStep = Math.max(volStep, medianBarRange / minRows);
        if (minReadableStep > maxCoarseStep) {
          const capRaw = maxCoarseStep / baseTickSize;
          if (capRaw <= floor) return floor;
          const exp = Math.floor(Math.log10(capRaw));
          const base = Math.pow(10, exp);
          let best = floor;
          for (const m of FINE_NICE_MANTISSAS) {
            const cand = Math.round(m * base);
            if (cand <= capRaw + 1e-9 && cand >= floor) best = Math.min(ceil, cand);
          }
          return best;
        }
      }
      const neededStep = Math.max(volStep, minReadableStep);
      const rawMult = neededStep / baseTickSize;
      return snapToFineNiceMultiplier(rawMult, { min: floor, max: ceil });
    }

    const desiredRowPx = Math.max(
      Number.isFinite(minTextHeight) ? minTextHeight + 2 : 16,
      Number.isFinite(targetRowHeightPx) ? targetRowHeightPx : FOOTPRINT_AUTO_TARGET_ROW_HEIGHT_PX,
    );
    const neededStep = pricePerPx * desiredRowPx;
    const rawMult = neededStep / baseTickSize;
    return snapToNiceRowMultiplier(rawMult, { min: floor, max: ceil });
  }

  const atrMult = computeAutoRowTicks(bars, baseTickSize, { minTicks: floor, maxTicks: ceil });
  return snapToNiceRowMultiplier(atrMult, { min: floor, max: ceil });
}

/**
 * Compute a readable logical visible range for footprint mode so each bar
 * has enough horizontal width for "Bid x Ask" text labels.
 */
export function computeFootprintVisibleRange({
  endIndex,
  plotWidthPx = 960,
  targetBarSpacing = FOOTPRINT_AUTO_TARGET_BAR_SPACING,
  minBars = 4,
  maxBars = 14,
  rightPadBars = 0.8,
} = {}) {
  if (!Number.isFinite(endIndex) || endIndex <= 0) return null;
  const width = Number.isFinite(plotWidthPx) && plotWidthPx > 0 ? plotWidthPx : 960;
  const spacing = Number.isFinite(targetBarSpacing) && targetBarSpacing > 0
    ? targetBarSpacing
    : FOOTPRINT_AUTO_TARGET_BAR_SPACING;
  const rightPad = Number.isFinite(rightPadBars) && rightPadBars >= 0.8 ? rightPadBars : 0.8;
  const visibleCount = Math.max(
    minBars,
    Math.min(maxBars, Math.floor(width / spacing)),
  );
  return {
    from: Math.max(0, endIndex - visibleCount),
    to: endIndex + rightPad,
  };
}

/**
 * Compute target barSpacing when enabling footprint mode.
 */
export function computeFootprintBarSpacing(
  currentBarSpacing,
  {
    minBarSpacing = FOOTPRINT_AUTO_MIN_BAR_SPACING,
    maxBarSpacing = FOOTPRINT_AUTO_MAX_BAR_SPACING,
  } = {},
) {
  const cur = Number.isFinite(currentBarSpacing) && currentBarSpacing > 0 ? currentBarSpacing : 0;
  return Math.min(maxBarSpacing, Math.max(minBarSpacing, cur));
}

/**
 * Dynamically adjust footprint typography, minimum text-height threshold (below which
 * cells automatically degrade to clean color bars), and horizontal bar spacing as row
 * density increases.
 */
export function computeAdaptiveFootprintLayout({
  avgRowsPerBar = 0,
  rowHeightPx = 18,
  currentBarSpacing = FOOTPRINT_AUTO_TARGET_BAR_SPACING,
  baseFont = 11,
  fontSize = 'auto',
} = {}) {
  const rows = Number.isFinite(avgRowsPerBar) && avgRowsPerBar > 0 ? avgRowsPerBar : 8;
  const rowPx = Number.isFinite(rowHeightPx) && rowHeightPx > 0 ? rowHeightPx : 18;
  const explicitFont = typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0
    ? Math.max(7, Math.min(14, fontSize))
    : null;

  let font = baseFont;
  let minTextHeight = 14;
  if (explicitFont !== null) {
    font = explicitFont;
    minTextHeight = Math.max(6.5, explicitFont);
  } else if (rows >= 28) {
    font = 9;
    minTextHeight = 10;
  } else if (rows >= 16) {
    if (rowPx < 11) {
      font = 8;
      minTextHeight = 8;
    } else {
      font = 9.5;
      minTextHeight = 9.5;
    }
  } else if (rowPx < 14) {
    font = 9;
    minTextHeight = 9;
  }
  const colorBarMode = rowPx < minTextHeight;

  let minSpacing = FOOTPRINT_AUTO_MIN_BAR_SPACING;
  if (colorBarMode) {
    minSpacing = 44;
  } else if (font <= 9) {
    minSpacing = 88;
  } else if (font <= 10) {
    minSpacing = 96;
  }
  const targetBarSpacing = computeFootprintBarSpacing(currentBarSpacing, {
    minBarSpacing: minSpacing,
    maxBarSpacing: FOOTPRINT_AUTO_MAX_BAR_SPACING,
  });

  return {
    font,
    minTextHeight,
    textFade: 4,
    colorBarMode,
    targetBarSpacing,
  };
}

function formatRowStepValue(step) {
  if (!Number.isFinite(step) || step <= 0) return '—';
  if (step >= 1000) return step.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (step >= 1) return Number.isInteger(step) ? `${step}.0` : String(Number(step.toFixed(4)));
  return String(Number(step.toPrecision(4)));
}

/**
 * Format compact Korean summary badge for the footprint row toolbar:
 * e.g. "행 폭 50.0 · 봉당 약 8행" (or with "· 막대" when cells collapse to color bars).
 */
export function formatFootprintRowSummary({ rowStep, avgRowsPerBar, colorBarMode = false, requestedPriceStep } = {}) {
  const stepText = formatRowStepValue(rowStep);
  const reqDiff = Number.isFinite(requestedPriceStep)
    && requestedPriceStep > 0
    && Number.isFinite(rowStep)
    && rowStep > 0
    && Math.abs(requestedPriceStep - rowStep) > 1e-6;
  const reqText = reqDiff ? ` (요청 ${formatRowStepValue(requestedPriceStep)})` : '';
  const rowsText = Number.isFinite(avgRowsPerBar) && avgRowsPerBar > 0
    ? `봉당 약 ${Math.round(avgRowsPerBar)}행`
    : '행 계산 중';
  return colorBarMode
    ? `행 폭 ${stepText}${reqText} · ${rowsText} · 막대`
    : `행 폭 ${stepText}${reqText} · ${rowsText}`;
}

function readSeriesInfo(widget) {
  try {
    const info = widget?.chart?.primarySeriesInfo?.();
    if (info && typeof info === 'object') {
      return {
        type: typeof info.type === 'string' ? info.type : (widget?.chartType?.() ?? 'candlestick'),
        style: info.style && typeof info.style === 'object' ? info.style : {},
      };
    }
  } catch {
    // Ignore missing primarySeriesInfo on mock widgets.
  }
  const fallbackType = typeof widget?.chartType === 'function' ? (widget.chartType() || 'candlestick') : 'candlestick';
  const fallbackStyle = widget?.series?.options && typeof widget.series.options === 'object'
    ? widget.series.options
    : {};
  return { type: fallbackType, style: fallbackStyle };
}

function buildHiddenPatchForType(chartType) {
  if (CANDLE_LIKE_SERIES_TYPES.has(chartType)) {
    return {
      bodyVisible: false,
      borderVisible: false,
      wickVisible: false,
    };
  }
  const patch = {
    bodyVisible: false,
    borderVisible: false,
    wickVisible: false,
  };
  for (const key of EXTENDED_SERIES_COLOR_KEYS) {
    patch[key] = TRANSPARENT_COLOR;
  }
  return patch;
}

function captureRestoreSnapshot(chartType, style) {
  const snapshot = {
    chartType,
    keys: {
      bodyVisible: typeof style.bodyVisible === 'boolean' ? style.bodyVisible : true,
      borderVisible: typeof style.borderVisible === 'boolean' ? style.borderVisible : true,
      wickVisible: typeof style.wickVisible === 'boolean' ? style.wickVisible : true,
    },
  };
  if (!CANDLE_LIKE_SERIES_TYPES.has(chartType)) {
    for (const key of EXTENDED_SERIES_COLOR_KEYS) {
      snapshot.keys[key] = style[key];
    }
  }
  return snapshot;
}

/**
 * Hide the background candle/price series while footprint mode is active,
 * preserving autoscale, last-price tag, status line, and the user's original
 * chart type and color style for lossless restoration.
 */
export function hideBaseSeriesForFootprint(widget, state) {
  const series = widget?.series;
  if (!series || typeof series.applyOptions !== 'function' || !state) return false;

  const { type: chartType, style } = readSeriesInfo(widget);
  const needsSnapshot =
    !state.footprintSavedSeriesStyle
    || (state.footprintHiddenSeries && state.footprintHiddenSeries !== series);

  if (needsSnapshot) {
    state.footprintSavedSeriesStyle = captureRestoreSnapshot(chartType, style);
  }

  const hidePatch = buildHiddenPatchForType(chartType);
  try {
    series.applyOptions(hidePatch);
    state.footprintHiddenSeries = series;
    return true;
  } catch {
    return false;
  }
}

/**
 * Restore the background candle/price series style saved before footprint activation.
 */
export function restoreBaseSeriesForFootprint(widget, state) {
  if (!state) return false;
  const saved = state.footprintSavedSeriesStyle;
  const series = widget?.series;
  state.footprintSavedSeriesStyle = null;
  state.footprintHiddenSeries = null;

  if (!series || typeof series.applyOptions !== 'function') return false;

  const restorePatch = saved && saved.keys && typeof saved.keys === 'object'
    ? { ...saved.keys }
    : { bodyVisible: true, borderVisible: true, wickVisible: true };

  try {
    series.applyOptions(restorePatch);
    return true;
  } catch {
    return false;
  }
}

function getWidgetTimeScale(widget) {
  if (!widget?.chart) return null;
  return typeof widget.chart.timeScale === 'function'
    ? widget.chart.timeScale()
    : (widget.chart.timeScale ?? null);
}

/**
 * Save the pre-footprint horizontal zoom (barSpacing & rightOffset) before footprint
 * mode widens the bars, guarding against persisting an already-zoomed footprint spacing.
 */
export function saveFootprintViewport(widget, state) {
  if (!widget || !state) return false;
  const timeScale = getWidgetTimeScale(widget);
  if (state.footprintSavedBarSpacing === null) {
    const curSpacing = Number.isFinite(timeScale?.barSpacing) ? timeScale.barSpacing : null;
    if (curSpacing !== null && curSpacing > 0 && curSpacing < FOOTPRINT_ZOOMED_BAR_SPACING_THRESHOLD) {
      state.footprintSavedBarSpacing = curSpacing;
    } else {
      state.footprintSavedBarSpacing = FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING;
    }
  }
  if (state.footprintSavedRightOffset == null) {
    const curOffset = Number.isFinite(timeScale?.rightOffset) ? timeScale.rightOffset : null;
    state.footprintSavedRightOffset = curOffset !== null ? curOffset : FOOTPRINT_DEFAULT_RIGHT_OFFSET;
  }
  return true;
}

/**
 * Restore the pre-footprint horizontal zoom and vertical price-scale autoscale
 * when footprint mode is turned off.
 */
export function restoreFootprintViewport(widget, state) {
  if (!state) return false;
  const savedSpacing = state.footprintSavedBarSpacing;
  const savedOffset = state.footprintSavedRightOffset;
  const adjustedVertical = Boolean(state.footprintAdjustedVerticalScale);

  state.footprintSavedBarSpacing = null;
  state.footprintSavedRightOffset = null;
  state.footprintAdjustedVerticalScale = false;

  const timeScale = getWidgetTimeScale(widget);
  let restored = false;
  if (timeScale && typeof timeScale.setBarSpacing === 'function') {
    const targetSpacing =
      Number.isFinite(savedSpacing) && savedSpacing > 0 && savedSpacing < FOOTPRINT_ZOOMED_BAR_SPACING_THRESHOLD
        ? savedSpacing
        : FOOTPRINT_DEFAULT_CANDLE_BAR_SPACING;
    try {
      timeScale.setBarSpacing(targetSpacing);
      restored = true;
    } catch {
      // Ignore timeScale spacing errors on mock widgets.
    }
  }
  if (timeScale && typeof timeScale.setRightOffset === 'function' && Number.isFinite(savedOffset)) {
    try {
      timeScale.setRightOffset(savedOffset);
    } catch {
      // Ignore rightOffset errors on mock widgets.
    }
  }
  if (adjustedVertical) {
    const priceScale = widget?.series?.priceScale?.();
    if (priceScale && typeof priceScale.setOptions === 'function') {
      try {
        priceScale.setOptions({ autoScale: true, marginTop: 0.08 });
      } catch {
        // Ignore priceScale restore errors on mock widgets.
      }
    }
  }
  return restored;
}

/**
 * Compute a vertical price range that keeps footprint rows readable (>= minRowHeightPx)
 * when many price rows are displayed.
 */
export function computeFootprintVerticalRange({
  bars = [],
  rowStep = 0,
  plotHeightPx = 0,
  minRowHeightPx = 10,
  paddingRatio = 0.06,
} = {}) {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  let minLow = Infinity;
  let maxHigh = -Infinity;
  for (const bar of bars) {
    if (!bar) continue;
    if (Number.isFinite(bar.low) && bar.low < minLow) minLow = bar.low;
    if (Number.isFinite(bar.high) && bar.high > maxHigh) maxHigh = bar.high;
    if (Array.isArray(bar.cells)) {
      for (const c of bar.cells) {
        if (!Number.isFinite(c?.price)) continue;
        if (c.price < minLow) minLow = c.price;
        if (c.price > maxHigh) maxHigh = c.price;
      }
    }
  }
  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh) || maxHigh <= minLow) return null;

  const step = Number.isFinite(rowStep) && rowStep > 0 ? rowStep : 0;
  const halfStep = step / 2;
  const rawLow = minLow - halfStep;
  const rawHigh = maxHigh + halfStep;
  const rawSpan = Math.max(rawHigh - rawLow, step || 1e-6);
  const pad = rawSpan * Math.max(0, Math.min(0.25, paddingRatio));
  let min = rawLow - pad;
  let max = rawHigh + pad;
  let span = max - min;
  let tightened = false;

  if (step > 0 && Number.isFinite(plotHeightPx) && plotHeightPx > 0 && Number.isFinite(minRowHeightPx) && minRowHeightPx > 0) {
    const maxReadableSpan = (step * plotHeightPx) / minRowHeightPx;
    if (span > maxReadableSpan && maxReadableSpan > step * 2) {
      const latest = bars[bars.length - 1];
      const anchor = Number.isFinite(latest?.close)
        ? latest.close
        : (Number.isFinite(latest?.high) && Number.isFinite(latest?.low) ? (latest.high + latest.low) / 2 : (min + max) / 2);
      const halfSpan = maxReadableSpan / 2;
      min = anchor - halfSpan;
      max = anchor + halfSpan;
      span = max - min;
      tightened = true;
    }
  }

  const rowHeightPx = (step > 0 && plotHeightPx > 0 && span > 0)
    ? (step / span) * plotHeightPx
    : 0;
  return { min, max, span, rowHeightPx, tightened };
}

/**
 * Tighten vertical price scale margins/range in footprint mode when autoScale is active
 * so dense rows remain legible without overriding manual vertical drags.
 */
export function applyFootprintVerticalFit(widget, state, {
  bars = [],
  rowStep = 0,
  plotHeightPx = 0,
  minRowHeightPx = 10,
  force = false,
} = {}) {
  const priceScale = widget?.series?.priceScale?.();
  if (!priceScale || !state) return false;
  if (!force && priceScale.options && priceScale.options.autoScale === false && !state.footprintAdjustedVerticalScale) {
    return false;
  }
  const range = computeFootprintVerticalRange({
    bars,
    rowStep,
    plotHeightPx,
    minRowHeightPx,
  });
  if (!range) return false;
  if (typeof priceScale.setOptions === 'function') {
    try {
      priceScale.setOptions({ marginTop: 0.04 });
      state.footprintAdjustedVerticalScale = true;
    } catch {
      // Ignore margin update errors on mock widgets.
    }
  }
  if (range.tightened && typeof priceScale.setRange === 'function') {
    try {
      priceScale.setRange(range.min, range.max);
      state.footprintAdjustedVerticalScale = true;
      return true;
    } catch {
      // Ignore setRange errors on mock widgets.
    }
  }
  return Boolean(state.footprintAdjustedVerticalScale);
}

/**
 * Fill missing OHLC fields on footprint bars from matching candle series bars
 * so the thin left-side OHLC candle & wick render reliably for every bar.
 */
export function enrichFootprintBarsWithOhlc(footprintBars, candleBars) {
  if (!Array.isArray(footprintBars) || footprintBars.length === 0) return [];
  if (!Array.isArray(candleBars) || candleBars.length === 0) return footprintBars;

  let needsEnrich = false;
  for (let i = 0; i < footprintBars.length; i++) {
    const bar = footprintBars[i];
    if (
      bar
      && Number.isFinite(bar.time)
      && !(
        Number.isFinite(bar.open)
        && Number.isFinite(bar.high)
        && Number.isFinite(bar.low)
        && Number.isFinite(bar.close)
      )
    ) {
      needsEnrich = true;
      break;
    }
  }
  if (!needsEnrich) return footprintBars;

  const byTime = new Map();
  for (let i = 0; i < candleBars.length; i++) {
    const c = candleBars[i];
    if (c && Number.isFinite(c.time)) {
      byTime.set(c.time, c);
    }
  }
  if (byTime.size === 0) return footprintBars;

  return footprintBars.map(bar => {
    if (!bar || !Number.isFinite(bar.time)) return bar;
    const hasOhlc =
      Number.isFinite(bar.open)
      && Number.isFinite(bar.high)
      && Number.isFinite(bar.low)
      && Number.isFinite(bar.close);
    if (hasOhlc) return bar;
    const candle = byTime.get(bar.time);
    if (!candle) return bar;
    return {
      ...bar,
      open: Number.isFinite(bar.open) ? bar.open : candle.open,
      high: Number.isFinite(bar.high) ? bar.high : candle.high,
      low: Number.isFinite(bar.low) ? bar.low : candle.low,
      close: Number.isFinite(bar.close) ? bar.close : candle.close,
    };
  });
}

function withTranslatedFillText(ctx, labelMap, fn) {
  if (!ctx || typeof ctx.fillText !== 'function') return fn();
  const origFillText = ctx.fillText;
  const origMeasureText = typeof ctx.measureText === 'function' ? ctx.measureText : null;
  ctx.fillText = function translatedFillText(text, x, y, maxWidth) {
    const mapped = typeof text === 'string' && Object.hasOwn(labelMap, text)
      ? labelMap[text]
      : text;
    if (maxWidth !== undefined) {
      return origFillText.call(this, mapped, x, y, maxWidth);
    }
    return origFillText.call(this, mapped, x, y);
  };
  if (origMeasureText) {
    ctx.measureText = function translatedMeasureText(text) {
      const mapped = typeof text === 'string' && Object.hasOwn(labelMap, text)
        ? labelMap[text]
        : text;
      return origMeasureText.call(this, mapped);
    };
  }
  try {
    return fn();
  } finally {
    ctx.fillText = origFillText;
    if (origMeasureText) {
      ctx.measureText = origMeasureText;
    }
  }
}

/**
 * TradingView-grade Footprint overlay extending openalgo-charts/profile Footprint:
 * - Delegates autoscale to the underlying (hidden) price series
 * - Renders Korean labels in the bottom summary table and per-bar stats cards
 * - Draws total volume right below the per-bar delta label
 */
function parseCssRgb(color) {
  if (typeof color !== 'string') return null;
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    if (hex.length === 6 || hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      };
    }
    return null;
  }
  const m = trimmed.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*(?:\.\d+)?))?\s*\)$/i);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] !== undefined ? Number(m[4]) : 1,
  };
}

function relativeLuminance(rgb) {
  if (!rgb) return 0;
  const toLinear = (c) => {
    const s = Math.max(0, Math.min(255, c)) / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

function createLayerOffscreenCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') {
    try { return new OffscreenCanvas(width, height); } catch {}
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  return null;
}

const _contrastFillCache = new Map();
const _measureTextWidthCache = new WeakMap();

function getCachedTextWidth(ctx, origMeasureText, fontSpec, text, setFont) {
  let cache = _measureTextWidthCache.get(ctx);
  if (!cache) {
    cache = new Map();
    _measureTextWidthCache.set(ctx, cache);
  }
  const key = `${fontSpec}\u0000${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  setFont(fontSpec);
  const w = origMeasureText.call(ctx, text)?.width ?? 0;
  if (cache.size >= 4096) cache.clear();
  cache.set(key, w);
  return w;
}

function boostLowContrastTextFill(fillStyle, bgColor) {
  if (typeof fillStyle !== 'string') return fillStyle;
  const cacheKey = `${fillStyle}|${bgColor ?? ''}`;
  const cached = _contrastFillCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const fg = parseCssRgb(fillStyle);
  let result = fillStyle;
  if (fg) {
    const bg = parseCssRgb(bgColor) ?? { r: 17, g: 21, b: 28, a: 1 };
    const bgLum = relativeLuminance(bg);
    const isDarkBg = bgLum < 0.35;
    if (isDarkBg) {
      const fgLum = relativeLuminance(fg);
      if (!(fgLum < 0.12 && fg.a >= 0.85)) {
        const effectiveAlpha = Math.max(0.94, fg.a);
        if (fgLum < 0.45) {
          result = `rgba(238, 242, 248, ${effectiveAlpha})`;
        } else if (fg.a < 0.9) {
          result = `rgba(${Math.round(fg.r)}, ${Math.round(fg.g)}, ${Math.round(fg.b)}, ${effectiveAlpha})`;
        }
      }
    }
  }
  if (_contrastFillCache.size >= 512) _contrastFillCache.clear();
  _contrastFillCache.set(cacheKey, result);
  return result;
}

function computeValueAreaIndices(volumes, targetVol) {
  let poc = 0;
  for (let i = 1; i < volumes.length; i++) {
    if (volumes[i] > volumes[poc]) poc = i;
  }
  let upper = poc;
  let lower = poc;
  let acc = volumes[poc] ?? 0;
  while (acc < targetVol && (upper > 0 || lower < volumes.length - 1)) {
    const upVol = upper > 0 ? volumes[upper - 1] : -1;
    const dnVol = lower < volumes.length - 1 ? volumes[lower + 1] : -1;
    if (upVol >= dnVol) {
      upper -= 1;
      acc += volumes[upper];
    } else {
      lower += 1;
      acc += volumes[lower];
    }
  }
  return { poc, upper, lower };
}

export class TradingViewFootprint extends Footprint {
  constructor(opts = {}) {
    super(opts);
    this._rawBarRefs = null;
    this._renderVersion = 0;
    this._fpBitmapSurface = null;
    this._fpBitmapCache = null;
    this._missingOverlay = createFootprintMissingOverlay();
    // Estimated columns live apart from this._bars so they never reach stats() or CVD; the bottom table
    // gets a display-only copy while it is drawn (see _drawFooterRows).
    this._estimateOverlay = createFootprintEstimateOverlay();
  }

  attached(host) {
    super.attached(host);
    this._missingOverlay?.attached?.(host);
    this._estimateOverlay?.attached?.(host);
  }

  detached() {
    this._fpBitmapSurface = null;
    this._fpBitmapCache = null;
    this._missingOverlay?.detached?.();
    this._estimateOverlay?.detached?.();
    super.detached();
  }

  setMissingOverlayState(nextState) {
    this._renderVersion++;
    this._missingOverlay?.setState?.(nextState);
  }

  getMissingOverlayState() {
    return this._missingOverlay?.getState?.() ?? null;
  }

  setEstimateState(nextState) {
    this._renderVersion++;
    this._estimateOverlay?.setState?.(nextState);
  }

  getEstimateState() {
    return this._estimateOverlay?.getState?.() ?? null;
  }

  _statText(stats, row) {
    const text = super._statText(stats, row);
    const spacing = this._rc?.timeScale?.barSpacing;
    return Number.isFinite(spacing) && spacing < 48 ? compactStatText(text) : text;
  }

  _estimateBars() {
    return this._estimateOverlay?.getState?.()?.bars ?? [];
  }

  /** 하단 표에 추정 봉 열도 채운다. 그리는 동안만 표시용 사본을 끼워 넣고 되돌린다. */
  _drawFooterRows(ctx, rc, colors, height, rows) {
    const estimates = this._estimateBars();
    if (!estimates.length) return super._drawFooter(ctx, rc, colors, height, rows);
    const merged = mergeEstimateStats(this._stats ?? [], estimates, this._opts);
    const visible = rc.timeScale.visibleRange();
    const realCols = this._cols;
    const cols = realCols.map(col => ({ ...col, stats: merged.real[col.index] ?? col.stats }));
    const added = [];
    estimates.forEach((bar, i) => {
      const index = rc.dataLayer.timeToIndex(bar.time);
      if (index === undefined || index < visible.from - 1 || index > visible.to + 1) return;
      added.push({ bar: { time: bar.time, cells: [] }, stats: merged.estimated.find(s => s.time === bar.time) });
    });
    this._cols = [...cols, ...added];
    try {
      super._drawFooter(ctx, rc, colors, height, rows);
    } finally {
      realCols.forEach((col, i) => { col.table = cols[i].table; });
      this._cols = realCols;
    }
    // 추정 열은 한 겹 흐리게 덮어 실체결 열과 구분한다.
    const dpr = rc.dpr ?? 1;
    ctx.save();
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = this._opts.tableBackground ?? colors.bg ?? '#131722';
    for (const col of added) {
      if (!col.table) continue;
      ctx.fillRect(col.table.left * dpr, col.table.top * dpr, (col.table.right - col.table.left) * dpr, height * dpr);
    }
    ctx.restore();
    return undefined;
  }

  _resolveActualFooterHeight(rc) {
    const opts = this._opts ?? {};
    const rows = Array.isArray(opts.tableRows) && opts.tableRows.length > 0
      ? opts.tableRows
      : (opts.statsPosition === 'bottom' && Array.isArray(opts.statsRows) ? opts.statsRows : []);
    if (rows.length === 0 || !Array.isArray(this._bars) || (this._bars.length === 0 && this._estimateBars().length === 0)) return 0;
    const rowH = Number.isFinite(opts.statsRowHeight) && opts.statsRowHeight > 0 ? opts.statsRowHeight : 15;
    const total = rows.length * rowH;
    return Number.isFinite(rc?.plotHeight) ? Math.min(rc.plotHeight, total) : total;
  }

  _buildBitmapCacheKey(rc, actualFooterHeight, hasLoadingPill, imgW, imgH, dpr) {
    const ts = rc?.timeScale;
    const ps = rc?.priceScale;
    const vis = typeof ts?.visibleRange === 'function' ? ts.visibleRange() : null;
    const visFrom = vis && Number.isFinite(vis.from) ? Math.round(vis.from * 1000) : -1;
    const visTo = vis && Number.isFinite(vis.to) ? Math.round(vis.to * 1000) : -1;
    const barSpacing = Number.isFinite(ts?.barSpacing) ? Math.round(ts.barSpacing * 1000) : -1;
    const refIdx = vis && Number.isFinite(vis.from) ? Math.max(0, Math.floor(vis.from)) : 0;
    const refX = typeof ts?.indexToX === 'function' ? Math.round((ts.indexToX(refIdx) ?? 0) * 100) : 0;
    const pToY = typeof ps?.priceToY === 'function'
      ? (p) => ps.priceToY(p)
      : (typeof ps?.priceToCoordinate === 'function' ? (p) => ps.priceToCoordinate(p) : null);
    const estBars = this._estimateOverlay?._state?.bars;
    const sampleBar = this._bars?.[Math.min(this._bars.length - 1, Math.max(0, refIdx))]
      ?? this._bars?.[0]
      ?? estBars?.[0];
    const pA = sampleBar?.close ?? sampleBar?.cells?.[0]?.price ?? 100;
    const pB = pA + (sampleBar?.rowSize || 1);
    const yA = pToY ? Math.round((pToY(pA) ?? 0) * 100) : 0;
    const yB = pToY ? Math.round((pToY(pB) ?? 0) * 100) : 0;
    const dataLen = rc?.dataLayer?.length ?? '';
    const sampleIdx = (sampleBar && typeof rc?.dataLayer?.timeToIndex === 'function')
      ? (rc.dataLayer.timeToIndex(sampleBar.time) ?? '')
      : '';
    const plotWKey = Number.isFinite(rc?.plotWidth) ? Math.round(rc.plotWidth * 100) : '';
    const plotHKey = Number.isFinite(rc?.plotHeight) ? Math.round(rc.plotHeight * 100) : '';
    const bg = rc?.theme?.background ?? '';
    const axisText = rc?.theme?.axisText ?? '';
    const grid = rc?.theme?.grid ?? '';
    return `${imgW}|${imgH}|${dpr}|${plotWKey}|${plotHKey}|${this._renderVersion}|${dataLen}|${sampleIdx}|${visFrom}|${visTo}|${barSpacing}|${refX}|${yA}|${yB}|${bg}|${axisText}|${grid}|${actualFooterHeight}|${hasLoadingPill ? 1 : 0}`;
  }

  draw(ctx, rc) {
    const actualFooterHeight = this._resolveActualFooterHeight(rc);
    const hasLoadingPill = Boolean(this._missingOverlay?.hasVisibleMissing?.(rc));
    const dpr = Number.isFinite(rc?.dpr) && rc.dpr > 0 ? rc.dpr : 1;
    const plotW = Number.isFinite(rc?.plotWidth) && rc.plotWidth > 0 ? rc.plotWidth : 0;
    const plotH = Number.isFinite(rc?.plotHeight) && rc.plotHeight > 0 ? rc.plotHeight : 0;
    const canOffscreen = Boolean(
      ctx?.canvas
      && typeof ctx.drawImage === 'function'
      && typeof ctx.setTransform === 'function'
      && plotW > 0
      && plotH > 0,
    );
    if (canOffscreen) {
      const imgW = Math.max(1, Math.round(plotW * dpr));
      const imgH = Math.max(1, Math.round(plotH * dpr));
      const cacheKey = this._buildBitmapCacheKey(rc, actualFooterHeight, hasLoadingPill, imgW, imgH, dpr);
      if (this._fpBitmapCache?.key === cacheKey && this._fpBitmapSurface) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this._fpBitmapSurface, 0, 0);
        ctx.restore();
        return this._fpBitmapCache.result;
      }
      let surface = this._fpBitmapSurface;
      if (!surface || surface.width !== imgW || surface.height !== imgH) {
        surface = createLayerOffscreenCanvas(imgW, imgH);
        this._fpBitmapSurface = surface;
        this._fpBitmapCache = null;
      }
      const offCtx = surface?.getContext?.('2d');
      if (offCtx) {
        offCtx.setTransform(1, 0, 0, 1, 0, 0);
        offCtx.clearRect(0, 0, imgW, imgH);
        const res = this._drawDirect(offCtx, rc, actualFooterHeight, hasLoadingPill);
        this._fpBitmapCache = { key: cacheKey, result: res };
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(surface, 0, 0);
        ctx.restore();
        return res;
      }
    }
    return this._drawDirect(ctx, rc, actualFooterHeight, hasLoadingPill);
  }

  _drawDirect(ctx, rc, actualFooterHeight, hasLoadingPill) {
    this._missingOverlay?.draw?.(ctx, rc, { skipPill: true, footerHeight: actualFooterHeight });
    // 실체결 봉이 하나도 없어도 하단 표가 나오도록, 열이 생기지 않는 빈 봉을 잠시 둔다.
    const estimates = this._estimateBars();
    const placeholder = estimates.length > 0 && Array.isArray(this._bars) && this._bars.length === 0;
    const emptyBars = this._bars;
    const emptyStats = this._stats;
    if (placeholder) {
      this._bars = [{ time: estimates[0].time, cells: [], delta: 0, rowSize: estimates[0].rowSize }];
      this._stats = [];
    }
    const canHoistCellCtx = Boolean(ctx && typeof ctx.fillText === 'function');
    const origFillText = canHoistCellCtx ? ctx.fillText : null;
    const origMeasureText = canHoistCellCtx && typeof ctx.measureText === 'function' ? ctx.measureText : null;
    const origFont = canHoistCellCtx ? ctx.font : '';
    const origOptsFont = this._opts?.font;
    let fastCtx = null;
    if (canHoistCellCtx) {
      const setFont = (f) => {
        ctx.font = f;
      };
      const cellState = {
        active: false,
        bg: undefined,
        fitMaxWidth: 0,
        allowTightFit: false,
        w: 0,
        dpr: 1,
        fontSpec: '',
      };
      let lastFillIn = null;
      let lastFillBg = null;
      let lastFillOut = null;
      fastCtx = {
        origFillText,
        origMeasureText,
        origOptsFont,
        setFont,
        cellState,
      };
      this._drawFastCtx = fastCtx;

      ctx.fillText = function highContrastFillTextHoisted(text, tx, ty, maxWidth) {
        if (!cellState.active) {
          return maxWidth !== undefined
            ? origFillText.call(this, text, tx, ty, maxWidth)
            : origFillText.call(this, text, tx, ty);
        }
        const prevFill = this.fillStyle;
        let boosted;
        if (prevFill === lastFillIn && cellState.bg === lastFillBg) {
          boosted = lastFillOut;
        } else {
          boosted = boostLowContrastTextFill(prevFill, cellState.bg);
          lastFillIn = prevFill;
          lastFillBg = cellState.bg;
          lastFillOut = boosted;
        }
        if (boosted !== prevFill) {
          this.fillStyle = boosted;
        }
        const effectiveMaxW = maxWidth !== undefined
          ? Math.min(maxWidth, cellState.fitMaxWidth)
          : (cellState.allowTightFit ? cellState.fitMaxWidth : undefined);
        try {
          return effectiveMaxW !== undefined
            ? origFillText.call(this, text, tx, ty, effectiveMaxW)
            : origFillText.call(this, text, tx, ty);
        } finally {
          if (boosted !== prevFill) {
            this.fillStyle = prevFill;
          }
        }
      };

      if (origMeasureText) {
        ctx.measureText = function tightMeasureTextHoisted(text) {
          if (!cellState.active) {
            return origMeasureText.call(this, text);
          }
          const str = String(text);
          const width = getCachedTextWidth(ctx, origMeasureText, cellState.fontSpec, str, setFont);
          if (cellState.allowTightFit && width + 4 * cellState.dpr > cellState.w && width <= cellState.fitMaxWidth + 2 * cellState.dpr) {
            return { width: Math.max(0, cellState.w - 4 * cellState.dpr) };
          }
          return { width };
        };
      }
    }

    let result;
    try {
      result = super.draw(ctx, rc);
    } finally {
      if (fastCtx) {
        this._drawFastCtx = null;
        ctx.fillText = origFillText;
        if (origMeasureText) {
          ctx.measureText = origMeasureText;
        }
        ctx.font = origFont;
        if (this._opts) {
          this._opts.font = origOptsFont;
        }
      }
      if (placeholder) {
        this._bars = emptyBars;
        this._stats = emptyStats;
      }
    }
    this._estimateOverlay?.draw?.(ctx, rc, { footerHeight: actualFooterHeight, hasLoadingPill });
    this._missingOverlay?.drawStatusPill?.(ctx, rc, { footerHeight: actualFooterHeight });
    return result;
  }

  autoscaleInfo() {
    return null;
  }

  setOptions(opts) {
    this._renderVersion++;
    this._rawBarRefs = null;
    return super.setOptions(opts);
  }

  setBars(bars) {
    const opts = this._opts;
    const prevRefs = this._rawBarRefs;
    const hasCrossBarSignals = Boolean(
      opts?.showZones
      || opts?.showUnfinishedAuctions
      || opts?.markDivergence
      || (opts?.multipleNodeBars > 0)
      || (opts?.bigOrderMultiple > 0)
      || (opts?.absorptionMultiple > 0)
      || (opts?.flipBars > 0)
      || opts?.cvdReset === 'session'
      || opts?.statsRows?.includes('session')
      || opts?.tableRows?.includes('session')
    );

    if (
      !hasCrossBarSignals
      && Array.isArray(bars)
      && Array.isArray(prevRefs)
      && Array.isArray(this._bars)
      && Array.isArray(this._stats)
      && bars.length >= 2
      && prevRefs.length === this._bars.length
      && this._stats.length === this._bars.length
      && (bars.length === prevRefs.length || bars.length === prevRefs.length + 1)
    ) {
      let diffIdx = -1;
      const commonLen = Math.min(bars.length, prevRefs.length);
      for (let i = 0; i < commonLen; i++) {
        if (bars[i] !== prevRefs[i]) {
          diffIdx = i;
          break;
        }
      }
      if (diffIdx === -1) diffIdx = commonLen;

      if (diffIdx >= Math.max(1, bars.length - 2)) {
        const vaPct = opts?.valueAreaPercent ?? 0.7;
        for (let i = diffIdx; i < bars.length; i++) {
          const raw = bars[i];
          const sortedCells = raw.cells.map(c => ({ ...c })).sort((a, b) => b.price - a.price);
          const cloned = { ...raw, cells: sortedCells };
          this._bars[i] = cloned;

          if (raw.rowSize !== undefined && raw.rowSize > 0) {
            this._inferredStep = this._inferredStep > 0
              ? Math.min(this._inferredStep, raw.rowSize)
              : raw.rowSize;
          }
          for (let c = 1; c < sortedCells.length; c++) {
            const gap = sortedCells[c - 1].price - sortedCells[c].price;
            if (gap > 0) {
              this._inferredStep = this._inferredStep > 0
                ? Math.min(this._inferredStep, gap)
                : gap;
            }
          }

          const prevStat = this._stats[i - 1];
          const prevCvd = prevStat ? prevStat.cvd : (opts?.cvdOffset ?? 0);
          const prevCumVol = prevStat ? prevStat.cumVolume : 0;
          const vols = new Array(sortedCells.length);
          let totalVol = 0;
          let bidVol = 0;
          let askVol = 0;
          for (let c = 0; c < sortedCells.length; c++) {
            const cell = sortedCells[c];
            const v = cell.bidVol + cell.askVol;
            vols[c] = v;
            totalVol += v;
            bidVol += cell.bidVol;
            askVol += cell.askVol;
          }
          const va = computeValueAreaIndices(vols, totalVol * vaPct);
          const cvd = prevCvd + cloned.delta;
          const cumVolume = prevCumVol + totalVol;
          this._stats[i] = {
            time: cloned.time,
            volume: totalVol,
            bidVolume: bidVol,
            askVolume: askVol,
            delta: cloned.delta,
            minDelta: cloned.minDelta ?? null,
            maxDelta: cloned.maxDelta ?? null,
            deltaPct: totalVol > 0 ? (cloned.delta / totalVol) * 100 : 0,
            cvd,
            cumVolume,
            cvdRatio: cumVolume > 0 ? cvd / cumVolume : 0,
            session: '-',
            trades: cloned.tradeCount ?? null,
            poc: sortedCells[va.poc]?.price ?? 0,
            vah: sortedCells[va.upper]?.price ?? 0,
            val: sortedCells[va.lower]?.price ?? 0,
          };
          if (this._signals && Array.isArray(this._signals.bars)) {
            this._signals.bars[i] = {
              time: cloned.time,
              node: false,
              flip: 0,
              divergence: cloned.open !== undefined && cloned.close !== undefined && (
                (cloned.close > cloned.open && cloned.delta < 0)
                || (cloned.close < cloned.open && cloned.delta > 0)
              ),
              bigBid: null,
              bigAsk: null,
              absorption: [],
            };
          }
        }
        this._bars.length = bars.length;
        this._stats.length = bars.length;
        if (this._signals && Array.isArray(this._signals.bars)) {
          this._signals.bars.length = bars.length;
        }
        this._cols = [];
        this._rawBarRefs = bars.slice();
        this._renderVersion++;
        this._host?.requestUpdate();
        return;
      }
    }

    this._renderVersion++;
    super.setBars(bars);
    this._rawBarRefs = Array.isArray(bars) ? bars.slice() : null;
  }

  _cell(ctx, rc, cell, x, y, w, h, val, peak, barPeak, color, buy, sell, bg, hot, fade, side, customFill, customText) {
    const dpr = rc?.dpr ?? 1;
    const cssH = h / dpr;
    const cssW = w / dpr;
    const minTextHeight = Number.isFinite(this._opts?.minTextHeight) ? this._opts.minTextHeight : 10;

    // When rows are too dense for legible text, collapse cleanly to color bars only.
    if (cssH < minTextHeight) {
      return super._cell(ctx, rc, cell, x, y, w, h, val, peak, barPeak, color, buy, sell, bg, hot, 0, side, customFill, customText);
    }

    const boostedFade = fade > 0 ? Math.max(0.95, fade) : 0;
    if (!ctx || typeof ctx.fillText !== 'function' || boostedFade <= 0) {
      return super._cell(ctx, rc, cell, x, y, w, h, val, peak, barPeak, color, buy, sell, bg, hot, boostedFade, side, customFill, customText);
    }

    const fast = this._drawFastCtx;
    if (fast) {
      const origOptsFont = fast.origOptsFont;
      const origMeasureText = fast.origMeasureText;
      const baseFont = Number.isFinite(origOptsFont) && origOptsFont > 0 ? origOptsFont : 11;
      const divisor = Number.isFinite(this._opts?.volumeDivisor) && this._opts.volumeDivisor > 0
        ? this._opts.volumeDivisor
        : 1;

      // Fit font vertically to row height first, then shrink horizontally if needed so numbers are not silently dropped.
      let cellFont = Math.min(baseFont, Math.max(FOOTPRINT_MIN_READABLE_FONT, Math.floor((cssH - 1.5) * 2) / 2));
      const fontWeight = hot ? '600 ' : '';
      let fontSpec = `${fontWeight}${cellFont * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;

      let resolvedCustomText = customText;
      let measuredWidth = 0;
      const rawLabel = customText !== undefined
        ? String(customText)
        : (typeof this._format === 'function' ? this._format(val / divisor) : String(val));

      if (origMeasureText && cssW >= 14) {
        measuredWidth = getCachedTextWidth(ctx, origMeasureText, fontSpec, rawLabel, fast.setFont);
        const availW = Math.max(4, w - 3 * dpr);
        if (measuredWidth > availW && measuredWidth > 0) {
          const scaled = Math.floor((cellFont * (availW / measuredWidth)) * 2) / 2;
          cellFont = Math.max(FOOTPRINT_MIN_READABLE_FONT, Math.min(cellFont, scaled));
          fontSpec = `${fontWeight}${cellFont * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          measuredWidth = getCachedTextWidth(ctx, origMeasureText, fontSpec, rawLabel, fast.setFont);

          // If still slightly wider than half-bar width, try compact integer form (e.g. 84.3 -> 84) so the row still displays its number.
          if (measuredWidth > availW && customText === undefined && Number.isFinite(val)) {
            const scaledVal = val / divisor;
            const absVal = Math.abs(scaledVal);
            if (absVal >= 10 && absVal < 1000) {
              const compactLabel = String(Math.round(scaledVal));
              const compactW = getCachedTextWidth(ctx, origMeasureText, fontSpec, compactLabel, fast.setFont);
              if (compactW < measuredWidth) {
                resolvedCustomText = compactLabel;
                measuredWidth = compactW;
              }
            }
          }
        }
      }

      fast.setFont(fontSpec);
      if (this._opts) {
        this._opts.font = cellFont;
      }

      const fitMaxWidth = Math.max(4, w - 2 * dpr);
      const allowTightFit = Boolean(origMeasureText && cssW >= 14 && measuredWidth <= fitMaxWidth + 2 * dpr);
      const cs = fast.cellState;
      cs.active = true;
      cs.bg = bg;
      cs.fitMaxWidth = fitMaxWidth;
      cs.allowTightFit = allowTightFit;
      cs.w = w;
      cs.dpr = dpr;
      cs.fontSpec = fontSpec;
      try {
        return super._cell(ctx, rc, cell, x, y, w, h, val, peak, barPeak, color, buy, sell, bg, hot, boostedFade, side, customFill, resolvedCustomText);
      } finally {
        cs.active = false;
        if (this._opts) {
          this._opts.font = origOptsFont;
        }
      }
    }

    const origFont = ctx.font;
    const origOptsFont = this._opts?.font;
    const origFillText = ctx.fillText;
    const origMeasureText = typeof ctx.measureText === 'function' ? ctx.measureText : null;
    const baseFont = Number.isFinite(origOptsFont) && origOptsFont > 0 ? origOptsFont : 11;
    const divisor = Number.isFinite(this._opts?.volumeDivisor) && this._opts.volumeDivisor > 0
      ? this._opts.volumeDivisor
      : 1;

    // Fit font vertically to row height first, then shrink horizontally if needed so numbers are not silently dropped.
    let cellFont = Math.min(baseFont, Math.max(FOOTPRINT_MIN_READABLE_FONT, Math.floor((cssH - 1.5) * 2) / 2));
    const fontWeight = hot ? '600 ' : '';
    const makeFont = (px) => `${fontWeight}${px * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;

    let resolvedCustomText = customText;
    let measuredWidth = 0;
    const rawLabel = customText !== undefined
      ? String(customText)
      : (typeof this._format === 'function' ? this._format(val / divisor) : String(val));

    if (origMeasureText && cssW >= 14) {
      ctx.font = makeFont(cellFont);
      measuredWidth = origMeasureText.call(ctx, rawLabel)?.width ?? 0;
      const availW = Math.max(4, w - 3 * dpr);
      if (measuredWidth > availW && measuredWidth > 0) {
        const scaled = Math.floor((cellFont * (availW / measuredWidth)) * 2) / 2;
        cellFont = Math.max(FOOTPRINT_MIN_READABLE_FONT, Math.min(cellFont, scaled));
        ctx.font = makeFont(cellFont);
        measuredWidth = origMeasureText.call(ctx, rawLabel)?.width ?? 0;

        // If still slightly wider than half-bar width, try compact integer form (e.g. 84.3 -> 84) so the row still displays its number.
        if (measuredWidth > availW && customText === undefined && Number.isFinite(val)) {
          const scaledVal = val / divisor;
          const absVal = Math.abs(scaledVal);
          if (absVal >= 10 && absVal < 1000) {
            const compactLabel = String(Math.round(scaledVal));
            const compactW = origMeasureText.call(ctx, compactLabel)?.width ?? measuredWidth;
            if (compactW < measuredWidth) {
              resolvedCustomText = compactLabel;
              measuredWidth = compactW;
            }
          }
        }
      }
    } else {
      ctx.font = makeFont(cellFont);
    }

    if (this._opts) {
      this._opts.font = cellFont;
    }

    const fitMaxWidth = Math.max(4, w - 2 * dpr);
    const allowTightFit = Boolean(origMeasureText && cssW >= 14 && measuredWidth <= fitMaxWidth + 2 * dpr);
    if (allowTightFit) {
      ctx.measureText = function tightMeasureText(text) {
        const m = origMeasureText.call(this, text);
        if (m && Number.isFinite(m.width) && m.width + 4 * dpr > w && m.width <= fitMaxWidth + 2 * dpr) {
          return { ...m, width: Math.max(0, w - 4 * dpr) };
        }
        return m;
      };
    }

    ctx.fillText = function highContrastFillText(text, tx, ty, maxWidth) {
      const prevFill = this.fillStyle;
      const boosted = boostLowContrastTextFill(prevFill, bg);
      if (boosted !== prevFill) {
        this.fillStyle = boosted;
      }
      const effectiveMaxW = maxWidth !== undefined ? Math.min(maxWidth, fitMaxWidth) : (allowTightFit ? fitMaxWidth : undefined);
      try {
        return effectiveMaxW !== undefined
          ? origFillText.call(this, text, tx, ty, effectiveMaxW)
          : origFillText.call(this, text, tx, ty);
      } finally {
        if (boosted !== prevFill) {
          this.fillStyle = prevFill;
        }
      }
    };
    try {
      return super._cell(ctx, rc, cell, x, y, w, h, val, peak, barPeak, color, buy, sell, bg, hot, boostedFade, side, customFill, resolvedCustomText);
    } finally {
      ctx.fillText = origFillText;
      if (origMeasureText) {
        ctx.measureText = origMeasureText;
      }
      ctx.font = origFont;
      if (this._opts) {
        this._opts.font = origOptsFont;
      }
    }
  }

  _drawFooter(ctx, rc, colors, footerHeight, rows) {
    return withTranslatedFillText(ctx, FOOTPRINT_KOREAN_TABLE_LABELS, () =>
      this._drawFooterRows(ctx, rc, colors, footerHeight, rows),
    );
  }

  _drawCard(ctx, rc, col, colors, plotBottom) {
    return withTranslatedFillText(ctx, FOOTPRINT_KOREAN_CARD_LABELS, () =>
      super._drawCard(ctx, rc, col, colors, plotBottom),
    );
  }

  _drawUnderLabelBackdrop(ctx, dpr, centerX, topCss, heightCss, text, fontSpec, bgColor, maxWidthCss) {
    if (!ctx || typeof ctx.fillRect !== 'function') return;
    const origFont = ctx.font;
    let textW = String(text).length * (heightCss * 0.48) * dpr;
    if (typeof ctx.measureText === 'function') {
      ctx.font = fontSpec;
      const measured = ctx.measureText(text)?.width;
      if (Number.isFinite(measured) && measured > 0) textW = measured;
      ctx.font = origFont;
    }
    const padX = 4 * dpr;
    const padY = 1 * dpr;
    const maxW = Number.isFinite(maxWidthCss) && maxWidthCss > 0 ? maxWidthCss * dpr : Infinity;
    const rectW = Math.min(maxW, textW + padX * 2);
    const rectH = heightCss * dpr + padY * 2;
    const rectX = centerX * dpr - rectW / 2;
    const rectY = topCss * dpr - padY;
    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.fillRect(rectX, rectY, rectW, rectH);
    ctx.restore();
  }

  _drawUnder(ctx, rc, col, colors, plotBottom) {
    const opts = this._opts;
    const dpr = rc?.dpr ?? 1;
    const colBottom = typeof this._columnBottom === 'function'
      ? this._columnBottom(rc, col)
      : null;
    const labelBg = colors?.bg ?? rc?.theme?.background ?? '#131722';

    // Paint an opaque chart-background backdrop behind the delta label so the horizontal
    // dashed current-price line never crosses through the delta text like a strikethrough.
    if (opts?.showDeltaLabels && col && col.width >= 24 && Number.isFinite(colBottom)) {
      const deltaVal = col.bar?.delta;
      const deltaTop = colBottom + 3;
      const deltaH = opts.font + 5;
      if (Number.isFinite(deltaVal) && deltaTop + deltaH <= plotBottom) {
        const deltaText = (deltaVal > 0 ? '+' : '')
          + (typeof this._format === 'function'
            ? this._format(deltaVal / (opts.volumeDivisor || 1))
            : String(Math.round(deltaVal)));
        const deltaFontSpec = `bold ${opts.font * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        this._drawUnderLabelBackdrop(ctx, dpr, col.x, deltaTop, deltaH, deltaText, deltaFontSpec, labelBg, col.width + 6);
      }
    }

    super._drawUnder(ctx, rc, col, colors, plotBottom);
    if (!opts?.showDeltaLabels || !col || col.width < 24) return;
    const totalVol = col.stats?.volume;
    if (!Number.isFinite(totalVol) || totalVol <= 0) return;
    if (!Number.isFinite(colBottom)) return;

    const deltaH = opts.font + 5;
    const volFont = Math.max(8, opts.font - 1);
    const volTop = colBottom + 3 + deltaH + 1;
    const volH = volFont + 3;
    if (volTop + volH > plotBottom) return;

    const text = typeof this._format === 'function'
      ? this._format(totalVol / (opts.volumeDivisor || 1))
      : String(Math.round(totalVol));
    const volFontSpec = `${volFont * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    this._drawUnderLabelBackdrop(ctx, dpr, col.x, volTop, volH, text, volFontSpec, labelBg, col.width + 6);
    ctx.save();
    ctx.font = volFontSpec;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // The cell text colour is near white; on a light chart use the axis text colour instead.
    ctx.fillStyle = isLightBackground(labelBg)
      ? (rc?.theme?.axisText ?? '#475569')
      : (opts.textColor ?? rc?.theme?.axisText ?? '#9aa4b2');
    ctx.fillText(text, col.x * dpr, (volTop + volH / 2) * dpr);
    ctx.restore();
  }
}
function isLightBackground(color) {
  const text = String(color ?? '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text)?.[1];
  const rgb = hex
    ? (hex.length === 3 ? [...hex].map((c) => c + c) : hex.match(/../g)).map((c) => parseInt(c, 16))
    : /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(text)?.slice(1).map(Number);
  return Boolean(rgb) && 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] > 150;
}

const ROW_BAR_STYLE_ATTR = 'data-footprint-row-bar-style';

const FOOTPRINT_ROW_BAR_CSS = `
.fp-row-bar {
  position: absolute;
  top: 48px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 25;
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2, 8px);
  max-width: calc(100% - 24px);
  padding: 4px 10px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-lg, 8px);
  background: var(--panel, #1e222d);
  color: var(--text, #d1d4dc);
  box-shadow: var(--shadow-pop, 0 6px 20px rgba(0, 0, 0, 0.38));
  font-family: inherit;
  font-size: var(--ui-text-sm, 12px);
  line-height: 1.2;
  white-space: nowrap;
  overflow-x: auto;
  scrollbar-width: none;
}
.fp-row-bar::-webkit-scrollbar {
  display: none;
}
.fp-row-bar.fp-row-bar--docked {
  position: relative;
  top: auto;
  left: auto;
  transform: none;
  z-index: 20;
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  width: 100%;
  max-width: 100%;
  min-height: 32px;
  box-sizing: border-box;
  padding: 2px 10px;
  gap: 6px;
  border: 0;
  border-bottom: 1px solid var(--border, #2a2e39);
  border-radius: 0;
  background: var(--panel, #1e222d);
  box-shadow: none;
  overflow: visible;
}
.fp-row-bar.fp-row-bar--docked.fp-row-bar--collapsed {
  min-height: 24px;
  padding: 1px 10px;
}
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-seg,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-stepper,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-group,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-vzoom,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-font,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-extra,
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-more-wrap {
  display: none;
}
.fp-row-bar[hidden],
.fp-row-bar.fp-row-bar--docked[hidden] {
  display: none;
}
.fp-row-bar-title {
  color: var(--muted, #787b86);
  font-size: var(--ui-text-xs, 11px);
  font-weight: 600;
  padding-right: 2px;
  flex-shrink: 0;
}
.fp-row-bar-seg {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  overflow: hidden;
}
.fp-row-bar-mode,
.fp-row-bar-preset,
.fp-row-bar-step,
.fp-row-bar-unit,
.fp-row-bar-settings {
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.fp-row-bar-mode:hover,
.fp-row-bar-preset:hover,
.fp-row-bar-step:hover,
.fp-row-bar-unit:hover,
.fp-row-bar-settings:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.06));
}
.fp-row-bar-mode[aria-pressed="true"],
.fp-row-bar-preset[aria-pressed="true"],
.fp-row-bar-unit[aria-pressed="true"] {
  background: var(--accent, #2962ff);
  color: #ffffff;
  font-weight: 600;
}
.fp-row-bar-group {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--ui-space-1, 4px);
}
.fp-row-bar-group[hidden] {
  display: none;
}
.fp-row-bar-presets {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.fp-row-bar-preset {
  min-width: 26px;
  padding: 0 6px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--surface, #1e222d);
  font-variant-numeric: tabular-nums;
}
.fp-row-bar-input {
  width: 58px;
  height: 28px;
  padding: 0 6px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--canvas, #131722);
  color: var(--text, #d1d4dc);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.fp-row-bar-stepper {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  overflow: hidden;
}
.fp-row-bar-step {
  width: 26px;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text, #d1d4dc);
}
.fp-row-bar-step + .fp-row-bar-step {
  border-left: 1px solid var(--border, #2a2e39);
}
.fp-row-bar-summary {
  flex-shrink: 0;
  padding: 0 8px;
  color: var(--text, #d1d4dc);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  border-left: 1px solid var(--line, var(--border, #2a2e39));
}
.fp-row-bar-settings {
  flex-shrink: 0;
  height: 28px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  background: var(--surface, #1e222d);
  color: var(--text, #d1d4dc);
  padding: 0 10px;
}
.fp-row-bar-settings:hover {
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
}
.fp-row-bar-font {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 2px;
  background: var(--surface, #1e222d);
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-md, 6px);
  padding: 0 2px;
  height: 28px;
}
.fp-row-bar-font-btn {
  border: 0;
  background: transparent;
  color: var(--muted, #787b86);
  font-size: 11px;
  font-weight: 600;
  height: 24px;
  min-width: 24px;
  padding: 0 4px;
  border-radius: var(--ui-radius-sm, 4px);
  cursor: pointer;
}
.fp-row-bar-font-btn:hover {
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.06));
  color: var(--text-strong, var(--text, #d1d4dc));
}
.fp-row-bar-font-val {
  border: 0;
  background: transparent;
  color: var(--text, #d1d4dc);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  height: 24px;
  padding: 0 5px;
  border-radius: var(--ui-radius-sm, 4px);
  cursor: pointer;
}
.fp-row-bar-font-val:hover {
  background: var(--ui-bg-hover, rgba(255, 255, 255, 0.06));
}
.fp-row-bar-vzoom {
  flex-shrink: 0;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--ui-radius-md, 6px);
  border: 1px solid var(--accent-border, rgba(41, 98, 255, 0.42));
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, #5b9cf6);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.fp-row-bar-vzoom:hover {
  border-color: var(--accent, #2962ff);
  color: var(--text-strong, var(--text, #d1d4dc));
}
.fp-row-bar-extra {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--ui-space-2, 8px);
  margin-left: auto;
  padding-left: var(--ui-space-2, 8px);
  border-left: 1px solid var(--line, var(--border, #2a2e39));
}
.fp-row-bar-extra .footprint-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
}
.fp-row-bar-extra .footprint-controls select,
.fp-row-bar-extra .footprint-controls button {
  height: 28px;
  padding: 0 8px;
  border-radius: var(--ui-radius-md, 6px);
  font-size: 11.5px;
}
.fp-row-bar-extra .footprint-controls[hidden] {
  display: none;
}
.fp-row-bar-more-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  margin-left: auto;
}
.fp-row-bar-more-wrap[hidden] {
  display: none;
}
.fp-row-bar-more,
.fp-row-bar-collapse {
  flex-shrink: 0;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--border, #2a2e39);
  border-radius: var(--ui-radius-sm, 4px);
  background: var(--surface, #1e222d);
  color: var(--muted, #787b86);
  font-size: 11px;
  font-weight: 500;
  font-family: inherit;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
  white-space: nowrap;
}
.fp-row-bar-collapse {
  margin-left: auto;
}
.fp-row-bar-more-wrap:not([hidden]) + .fp-row-bar-collapse {
  margin-left: 0;
}
.fp-row-bar-extra:not([hidden]) ~ .fp-row-bar-collapse {
  margin-left: 0;
}
.fp-row-bar.fp-row-bar--collapsed > .fp-row-bar-collapse {
  margin-left: auto;
}
.fp-row-bar-more:hover,
.fp-row-bar-collapse:hover {
  color: var(--text-strong, var(--text, #d1d4dc));
  border-color: var(--border-hover, var(--ui-border-hover, #62738b));
  background: var(--surface-hover, var(--ui-bg-hover, rgba(255, 255, 255, 0.06)));
}
.fp-row-bar-more[aria-expanded="true"] {
  border-color: var(--accent-border, rgba(41, 98, 255, 0.42));
  background: var(--accent-soft, rgba(41, 98, 255, 0.16));
  color: var(--accent-text, #5b9cf6);
}
.fp-row-bar-more-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 65;
  min-width: 220px;
  max-width: min(340px, calc(100vw - 16px));
  max-height: calc(100dvh - 120px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--border-hover, var(--border, #2a2e39));
  border-radius: var(--ui-radius-md, 6px);
  background: var(--panel, #1e222d);
  color: var(--text, #d1d4dc);
  box-shadow: var(--shadow-pop, 0 8px 24px rgba(0, 0, 0, 0.45));
}
.fp-row-bar-more-menu[hidden] {
  display: none;
}
.fp-row-bar-more-menu > .fp-row-bar-extra {
  margin-left: 0;
  padding-left: 0;
  border-left: 0;
  flex-wrap: wrap;
}
.fp-row-bar-more-menu > .fp-row-bar-summary {
  border-left: 0;
  padding: 2px 0;
}
.fp-row-bar-more-menu > .fp-row-bar-group {
  flex-wrap: wrap;
}
.fp-row-bar-mode:focus-visible,
.fp-row-bar-preset:focus-visible,
.fp-row-bar-step:focus-visible,
.fp-row-bar-unit:focus-visible,
.fp-row-bar-input:focus-visible,
.fp-row-bar-settings:focus-visible,
.fp-row-bar-font-btn:focus-visible,
.fp-row-bar-font-val:focus-visible,
.fp-row-bar-vzoom:focus-visible,
.fp-row-bar-more:focus-visible,
.fp-row-bar-collapse:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: -1px;
}
@media (max-width: 1120px) {
  .fp-row-bar.fp-row-bar--docked {
    padding: 2px 8px;
    gap: 5px;
  }
  .fp-row-bar-summary {
    padding: 0 6px;
  }
}
`.trim();

function ensureRowBarStyle(doc, host) {
  const existing = doc.querySelector?.(`style[${ROW_BAR_STYLE_ATTR}]`)
    || doc.head?.querySelector?.(`style[${ROW_BAR_STYLE_ATTR}]`)
    || null;
  if (existing) {
    if (existing.textContent !== FOOTPRINT_ROW_BAR_CSS) {
      existing.textContent = FOOTPRINT_ROW_BAR_CSS;
    }
    return existing;
  }
  const styleEl = doc.createElement('style');
  styleEl.setAttribute(ROW_BAR_STYLE_ATTR, '');
  styleEl.textContent = FOOTPRINT_ROW_BAR_CSS;
  const target = doc.head || host || doc.documentElement;
  target?.appendChild?.(styleEl);
  return styleEl;
}

/**
 * Create an inline TradingView-style Footprint Row Settings toolbar mounted inside
 * the chart container whenever footprint mode is active.
 */
export function createFootprintRowBar({
  container,
  insertBefore = null,
  docked = false,
  onChange,
  onStep,
  onFontStep,
  onVerticalZoom,
  onOpenSettings,
} = {}) {
  const doc = container?.ownerDocument || (typeof globalThis !== 'undefined' ? globalThis.document : null);
  if (!doc || !container || typeof doc.createElement !== 'function') {
    return {
      element: null,
      setVisible() {},
      sync() {},
      destroy() {},
    };
  }

  ensureRowBarStyle(doc, container);

  if (!docked && container.style && (!container.style.position || container.style.position === 'static')) {
    container.style.position = 'relative';
  }

  const root = doc.createElement('div');
  root.className = docked ? 'fp-row-bar fp-row-bar--docked' : 'fp-row-bar';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', '풋프린트 행 설정');
  root.setAttribute('data-footprint-row-bar', '');
  root.hidden = true;

  const titleEl = doc.createElement('span');
  titleEl.className = 'fp-row-bar-title';
  titleEl.textContent = '행 설정';
  root.appendChild(titleEl);

  // Mode segmented buttons: 자동 / 개수별 / 가격대별
  const modeSeg = doc.createElement('div');
  modeSeg.className = 'fp-row-bar-seg';
  const modeDefs = [
    { id: 'auto', label: '자동' },
    { id: 'count', label: '개수별' },
    { id: 'price', label: '가격대별' },
  ];
  const modeButtons = new Map();
  for (const def of modeDefs) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fp-row-bar-mode';
    btn.textContent = def.label;
    btn.setAttribute('data-row-mode', def.id);
    btn.setAttribute('aria-pressed', 'false');
    modeSeg.appendChild(btn);
    modeButtons.set(def.id, btn);
  }
  root.appendChild(modeSeg);

  // Coarser (-) / Finer (+) quick step buttons (fixed right after mode selector so switching modes never shifts button coordinates)
  const stepper = doc.createElement('div');
  stepper.className = 'fp-row-bar-stepper';
  const coarserBtn = doc.createElement('button');
  coarserBtn.type = 'button';
  coarserBtn.className = 'fp-row-bar-step';
  coarserBtn.textContent = '−';
  coarserBtn.setAttribute('data-row-step', 'coarser');
  coarserBtn.setAttribute('aria-label', '더 성기게 (행 수 줄이기)');
  coarserBtn.title = '더 성기게 / 행 수 줄이기 ([ 또는 Ctrl+휠 아래)';

  const finerBtn = doc.createElement('button');
  finerBtn.type = 'button';
  finerBtn.className = 'fp-row-bar-step';
  finerBtn.textContent = '+';
  finerBtn.setAttribute('data-row-step', 'finer');
  finerBtn.setAttribute('aria-label', '더 촘촘하게 (행 수 늘리기)');
  finerBtn.title = '더 촘촘하게 / 행 수 늘리기 (] 또는 Ctrl+휠 위)';
  stepper.appendChild(coarserBtn);
  stepper.appendChild(finerBtn);
  root.appendChild(stepper);

  // Count mode controls: presets (5/10/20/40) + custom input
  const countGroup = doc.createElement('div');
  countGroup.className = 'fp-row-bar-group';
  countGroup.setAttribute('data-row-group', 'count');
  countGroup.hidden = true;

  const countPresetsWrap = doc.createElement('div');
  countPresetsWrap.className = 'fp-row-bar-presets';
  const countPresetBtns = new Map();
  for (const val of FOOTPRINT_TARGET_ROWS_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fp-row-bar-preset';
    btn.textContent = String(val);
    btn.setAttribute('data-target-rows', String(val));
    btn.setAttribute('aria-pressed', 'false');
    btn.title = `봉당 약 ${val}행`;
    countPresetsWrap.appendChild(btn);
    countPresetBtns.set(val, btn);
  }
  const countInput = doc.createElement('input');
  countInput.type = 'number';
  countInput.className = 'fp-row-bar-input';
  countInput.min = '1';
  countInput.max = '200';
  countInput.step = '1';
  countInput.setAttribute('aria-label', '봉당 목표 행 수');
  countInput.title = '봉당 목표 행 수 직접 입력 (1~200)';
  countGroup.appendChild(countPresetsWrap);
  countGroup.appendChild(countInput);
  root.appendChild(countGroup);

  // Price mode controls: unit toggle (틱/금액) + presets (10/25/50/100) + custom input
  const priceGroup = doc.createElement('div');
  priceGroup.className = 'fp-row-bar-group';
  priceGroup.setAttribute('data-row-group', 'price');
  priceGroup.hidden = true;

  const unitSeg = doc.createElement('div');
  unitSeg.className = 'fp-row-bar-seg';
  const unitPriceBtn = doc.createElement('button');
  unitPriceBtn.type = 'button';
  unitPriceBtn.className = 'fp-row-bar-unit';
  unitPriceBtn.textContent = '금액';
  unitPriceBtn.setAttribute('data-price-unit', 'price');
  unitPriceBtn.setAttribute('aria-pressed', 'true');
  const unitTicksBtn = doc.createElement('button');
  unitTicksBtn.type = 'button';
  unitTicksBtn.className = 'fp-row-bar-unit';
  unitTicksBtn.textContent = '틱';
  unitTicksBtn.setAttribute('data-price-unit', 'ticks');
  unitTicksBtn.setAttribute('aria-pressed', 'false');
  unitSeg.appendChild(unitPriceBtn);
  unitSeg.appendChild(unitTicksBtn);

  const pricePresetsWrap = doc.createElement('div');
  pricePresetsWrap.className = 'fp-row-bar-presets';
  const pricePresetBtns = new Map();
  for (const val of FOOTPRINT_PRICE_STEP_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'fp-row-bar-preset';
    btn.textContent = String(val);
    btn.setAttribute('data-price-step', String(val));
    btn.setAttribute('aria-pressed', 'false');
    pricePresetsWrap.appendChild(btn);
    pricePresetBtns.set(val, btn);
  }
  const priceInput = doc.createElement('input');
  priceInput.type = 'number';
  priceInput.className = 'fp-row-bar-input';
  priceInput.min = '0.0001';
  priceInput.step = 'any';
  priceInput.setAttribute('aria-label', '한 행 가격 폭');
  priceInput.title = '한 행의 틱 배수 또는 금액 직접 입력';

  priceGroup.appendChild(unitSeg);
  priceGroup.appendChild(pricePresetsWrap);
  priceGroup.appendChild(priceInput);
  root.appendChild(priceGroup);

  // Live summary badge: "행 폭 50.0 · 봉당 약 8행"
  const summaryEl = doc.createElement('span');
  summaryEl.className = 'fp-row-bar-summary';
  summaryEl.setAttribute('data-footprint-row-summary', '');
  summaryEl.textContent = '행 폭 — · 봉당 약 —행';
  root.appendChild(summaryEl);

  // Quick vertical zoom-to-read button (shown when dense rows collapse to color bars)
  const vZoomBtn = doc.createElement('button');
  vZoomBtn.type = 'button';
  vZoomBtn.className = 'fp-row-bar-vzoom';
  vZoomBtn.textContent = '세로 확대';
  vZoomBtn.setAttribute('data-footprint-vertical-zoom', '');
  vZoomBtn.title = '숫자가 보이도록 세로 가격 축을 확대합니다';
  vZoomBtn.hidden = true;
  root.appendChild(vZoomBtn);

  // Quick font-size stepper (A- / auto|Npx / A+)
  const fontGroup = doc.createElement('div');
  fontGroup.className = 'fp-row-bar-font';
  fontGroup.setAttribute('data-footprint-font-controls', '');
  const fontSmallerBtn = doc.createElement('button');
  fontSmallerBtn.type = 'button';
  fontSmallerBtn.className = 'fp-row-bar-font-btn';
  fontSmallerBtn.textContent = 'A−';
  fontSmallerBtn.setAttribute('data-footprint-font-step', 'smaller');
  fontSmallerBtn.setAttribute('aria-label', '풋프린트 글자 작게');
  fontSmallerBtn.title = '풋프린트 글자 작게';
  const fontValBtn = doc.createElement('button');
  fontValBtn.type = 'button';
  fontValBtn.className = 'fp-row-bar-font-val';
  fontValBtn.textContent = '글자 자동';
  fontValBtn.setAttribute('data-footprint-font-value', '');
  fontValBtn.title = '클릭하면 글자 크기를 자동으로 되돌립니다';
  const fontLargerBtn = doc.createElement('button');
  fontLargerBtn.type = 'button';
  fontLargerBtn.className = 'fp-row-bar-font-btn';
  fontLargerBtn.textContent = 'A+';
  fontLargerBtn.setAttribute('data-footprint-font-step', 'larger');
  fontLargerBtn.setAttribute('aria-label', '풋프린트 글자 크게');
  fontLargerBtn.title = '풋프린트 글자 크게';
  fontGroup.appendChild(fontSmallerBtn);
  fontGroup.appendChild(fontValBtn);
  fontGroup.appendChild(fontLargerBtn);
  root.appendChild(fontGroup);

  // Settings shortcut button (opens the Inputs/Row tab of the Footprint Settings dialog)
  const settingsBtn = doc.createElement('button');
  settingsBtn.type = 'button';
  settingsBtn.className = 'fp-row-bar-settings';
  settingsBtn.textContent = '행 상세';
  settingsBtn.title = '풋프린트 행·입력 설정 열기 (상단 "풋프린트 설정" 버튼과 같은 창의 입력 탭)';
  settingsBtn.setAttribute('aria-label', '풋프린트 행·입력 설정 열기');
  root.appendChild(settingsBtn);

  // Right-side slot for chart-level display controls (e.g. #rows-control moved out of status bar)
  const extraSlot = doc.createElement('div');
  extraSlot.className = 'fp-row-bar-extra';
  extraSlot.setAttribute('data-footprint-extra-slot', '');
  root.appendChild(extraSlot);

  // Inline overflow ("더보기") menu for narrow chart widths (prevents silent clipping)
  const moreWrap = doc.createElement('div');
  moreWrap.className = 'fp-row-bar-more-wrap';
  moreWrap.setAttribute('data-footprint-row-more-wrap', '');
  moreWrap.hidden = true;
  const moreBtn = doc.createElement('button');
  moreBtn.type = 'button';
  moreBtn.className = 'fp-row-bar-more';
  moreBtn.textContent = '더보기 ▾';
  moreBtn.setAttribute('aria-haspopup', 'menu');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('aria-label', '행 설정 더보기 메뉴');
  moreBtn.title = '좁은 화면에서 접힌 행 설정 도구';
  const moreMenu = doc.createElement('div');
  moreMenu.className = 'fp-row-bar-more-menu';
  moreMenu.setAttribute('role', 'menu');
  moreMenu.hidden = true;
  moreWrap.appendChild(moreBtn);
  moreWrap.appendChild(moreMenu);
  root.appendChild(moreWrap);

  // Compact collapse toggle so users can reclaim vertical chart height when stacked with other bars
  const collapseBtn = doc.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'fp-row-bar-collapse';
  collapseBtn.setAttribute('data-footprint-row-collapse', '');
  collapseBtn.setAttribute('aria-expanded', 'true');
  collapseBtn.textContent = '접기';
  collapseBtn.title = '풋프린트 행 설정 막대 접기/펼치기';
  root.appendChild(collapseBtn);

  if (insertBefore && insertBefore.parentNode === container && typeof container.insertBefore === 'function') {
    container.insertBefore(root, insertBefore);
  } else {
    container.appendChild(root);
  }

  let lastCfg = resolveFootprintRowConfig();
  let destroyed = false;
  const listeners = [];
  const bind = (el, type, fn) => {
    if (!el?.addEventListener) return;
    el.addEventListener(type, fn);
    listeners.push(() => el.removeEventListener?.(type, fn));
  };

  for (const [modeId, btn] of modeButtons.entries()) {
    bind(btn, 'click', () => {
      if (destroyed) return;
      if (modeId === 'auto') {
        onChange?.({ rowSizeMode: 'auto' });
      } else if (modeId === 'count') {
        onChange?.({ rowSizeMode: 'count', targetRows: lastCfg.targetRows });
      } else {
        const nextUnit = lastCfg.rowSizeMode === 'manual' ? 'price' : lastCfg.priceStepUnit;
        onChange?.({
          rowSizeMode: 'price',
          priceStepUnit: nextUnit,
          rowPriceStep: lastCfg.rowPriceStep,
          ...(nextUnit === 'ticks' ? { rowTicks: lastCfg.rowTicks } : {}),
        });
      }
    });
  }

  for (const [val, btn] of countPresetBtns.entries()) {
    bind(btn, 'click', () => {
      if (destroyed) return;
      onChange?.({ rowSizeMode: 'count', targetRows: val });
    });
  }

  bind(countInput, 'change', () => {
    if (destroyed) return;
    const val = Number(countInput.value);
    if (Number.isFinite(val) && val >= 1) {
      onChange?.({ rowSizeMode: 'count', targetRows: Math.round(val) });
    }
  });

  bind(unitTicksBtn, 'click', () => {
    if (destroyed) return;
    onChange?.({ rowSizeMode: 'price', priceStepUnit: 'ticks', rowTicks: lastCfg.rowTicks });
  });

  bind(unitPriceBtn, 'click', () => {
    if (destroyed) return;
    onChange?.({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: lastCfg.rowPriceStep });
  });

  for (const [val, btn] of pricePresetBtns.entries()) {
    bind(btn, 'click', () => {
      if (destroyed) return;
      if (lastCfg.priceStepUnit === 'price') {
        onChange?.({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: val });
      } else {
        onChange?.({ rowSizeMode: 'price', priceStepUnit: 'ticks', rowTicks: val });
      }
    });
  }

  bind(priceInput, 'change', () => {
    if (destroyed) return;
    const val = Number(priceInput.value);
    if (!Number.isFinite(val) || val <= 0) return;
    if (lastCfg.priceStepUnit === 'price') {
      onChange?.({ rowSizeMode: 'price', priceStepUnit: 'price', rowPriceStep: val });
    } else {
      onChange?.({ rowSizeMode: 'price', priceStepUnit: 'ticks', rowTicks: Math.max(1, Math.round(val)) });
    }
  });

  bind(coarserBtn, 'click', () => {
    if (destroyed) return;
    onStep?.('coarser');
  });

  bind(finerBtn, 'click', () => {
    if (destroyed) return;
    onStep?.('finer');
  });

  bind(vZoomBtn, 'click', () => {
    if (destroyed) return;
    onVerticalZoom?.();
  });

  bind(fontSmallerBtn, 'click', () => {
    if (destroyed) return;
    onFontStep?.('smaller');
  });

  bind(fontLargerBtn, 'click', () => {
    if (destroyed) return;
    onFontStep?.('larger');
  });

  bind(fontValBtn, 'click', () => {
    if (destroyed) return;
    onFontStep?.('auto');
  });

  bind(settingsBtn, 'click', () => {
    if (destroyed) return;
    onOpenSettings?.();
  });

  const COLLAPSE_STORAGE_KEY = 'marketdesk.fpRowBarCollapsed';
  let collapsed = false;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage?.getItem?.(COLLAPSE_STORAGE_KEY) === '1') {
      collapsed = true;
    }
  } catch {
    // Ignore storage access errors.
  }

  let moreOpen = false;
  let relayouting = false;
  let relayoutRaf = null;
  const overflowSlots = new Map();
  const overflowOrder = [extraSlot, fontGroup, summaryEl, vZoomBtn, settingsBtn, priceGroup, countGroup];

  function setMoreOpen(open, { restoreFocus = false } = {}) {
    const next = Boolean(open) && !moreWrap.hidden && !collapsed;
    moreOpen = next;
    moreMenu.hidden = !next;
    moreBtn.setAttribute('aria-expanded', String(next));
    if (!next && restoreFocus) {
      moreBtn.focus?.();
    }
  }

  function ensureOverflowSlot(el) {
    if (overflowSlots.has(el)) return overflowSlots.get(el);
    let marker = null;
    if (typeof doc.createComment === 'function' && el.parentNode && typeof el.parentNode.insertBefore === 'function') {
      marker = doc.createComment('fp-row-bar-slot');
      el.parentNode.insertBefore(marker, el);
    }
    const info = { el, marker, parent: el.parentNode };
    overflowSlots.set(el, info);
    return info;
  }

  function restoreOverflowItems() {
    for (const el of overflowOrder) {
      const info = overflowSlots.get(el);
      if (!info || el.parentNode !== moreMenu) continue;
      if (info.marker?.parentNode && typeof info.marker.parentNode.insertBefore === 'function') {
        info.marker.parentNode.insertBefore(el, info.marker.nextSibling ?? null);
      } else if (info.parent && typeof info.parent.insertBefore === 'function') {
        info.parent.insertBefore(el, moreWrap);
      }
    }
  }

  function isRowBarOverflowing() {
    const cw = root.clientWidth;
    if (!(cw > 0)) return false;
    if (root.scrollWidth > cw + 1) return true;
    if (typeof root.getBoundingClientRect !== 'function') return false;
    const rootRect = root.getBoundingClientRect();
    if (!rootRect || !(rootRect.width > 0)) return false;
    const limitRight = rootRect.right - 1;
    if (typeof collapseBtn.getBoundingClientRect === 'function') {
      const cRect = collapseBtn.getBoundingClientRect();
      if (cRect && cRect.width > 0 && cRect.right > limitRight) return true;
    }
    return false;
  }

  function relayout() {
    if (destroyed || relayouting) return;
    relayouting = true;
    try {
      restoreOverflowItems();
      moreMenu.hidden = true;
      moreWrap.hidden = true;
      if (root.hidden || collapsed || !(root.clientWidth > 0) || !isRowBarOverflowing()) {
        setMoreOpen(false);
        return;
      }

      moreWrap.hidden = false;
      let moved = 0;
      for (const el of overflowOrder) {
        if (!isRowBarOverflowing()) break;
        if (!el || el.hidden) continue;
        if (el === extraSlot && !(el.children?.length > 0)) continue;
        ensureOverflowSlot(el);
        if (typeof moreMenu.insertBefore === 'function' && moreMenu.firstChild) {
          moreMenu.insertBefore(el, moreMenu.firstChild);
        } else {
          moreMenu.appendChild(el);
        }
        moved += 1;
      }

      if (moved === 0) {
        moreWrap.hidden = true;
        setMoreOpen(false);
      } else {
        moreBtn.setAttribute('aria-label', `행 설정 더보기 메뉴 (${moved}개)`);
        moreMenu.hidden = !moreOpen;
      }
    } finally {
      relayouting = false;
    }
  }

  function scheduleRelayout() {
    if (destroyed || relayouting) return;
    if (typeof requestAnimationFrame === 'function') {
      if (relayoutRaf != null) cancelAnimationFrame(relayoutRaf);
      relayoutRaf = requestAnimationFrame(() => {
        relayoutRaf = null;
        relayout();
      });
    } else {
      relayout();
    }
  }

  function setCollapsed(next, { persist = true } = {}) {
    if (destroyed) return;
    collapsed = Boolean(next);
    if (root.classList?.toggle) {
      root.classList.toggle('fp-row-bar--collapsed', collapsed);
    } else {
      const parts = String(root.className || '').split(/\s+/).filter(Boolean).filter(c => c !== 'fp-row-bar--collapsed');
      if (collapsed) parts.push('fp-row-bar--collapsed');
      root.className = parts.join(' ');
    }
    root.setAttribute('data-collapsed', collapsed ? 'true' : 'false');
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.textContent = collapsed ? '펼치기 ▾' : '접기';
    if (collapsed) {
      setMoreOpen(false);
      restoreOverflowItems();
      moreWrap.hidden = true;
    } else {
      relayout();
    }
    if (persist) {
      try {
        globalThis.localStorage?.setItem?.(COLLAPSE_STORAGE_KEY, collapsed ? '1' : '0');
      } catch {
        // Ignore storage errors.
      }
    }
  }

  setCollapsed(collapsed, { persist: false });

  bind(collapseBtn, 'click', () => {
    if (destroyed) return;
    setCollapsed(!collapsed);
  });

  bind(moreBtn, 'click', (evt) => {
    if (destroyed) return;
    evt?.stopPropagation?.();
    setMoreOpen(!moreOpen);
  });

  bind(doc, 'click', (evt) => {
    if (destroyed || !moreOpen) return;
    if (!moreWrap.contains?.(evt?.target)) {
      setMoreOpen(false);
    }
  });

  bind(doc, 'keydown', (evt) => {
    if (destroyed || !moreOpen || evt?.key !== 'Escape') return;
    evt.preventDefault?.();
    evt.stopPropagation?.();
    setMoreOpen(false, { restoreFocus: true });
  });

  let rowResizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    rowResizeObserver = new ResizeObserver(() => scheduleRelayout());
    rowResizeObserver.observe(root);
  }
  const onWinResize = () => scheduleRelayout();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', onWinResize);
    listeners.push(() => window.removeEventListener('resize', onWinResize));
  }

  function setVisible(visible) {
    if (destroyed) return;
    root.hidden = !visible;
    if (!visible) {
      setMoreOpen(false);
    } else {
      relayout();
    }
  }

  function sync(settings, metrics = {}) {
    if (destroyed) return;
    const cfg = resolveFootprintRowConfig(settings);
    lastCfg = cfg;
    const uiMode = cfg.rowSizeMode === 'manual' ? 'price' : cfg.rowSizeMode;

    for (const [modeId, btn] of modeButtons.entries()) {
      btn.setAttribute('aria-pressed', String(modeId === uiMode));
    }

    countGroup.hidden = uiMode !== 'count';
    priceGroup.hidden = uiMode !== 'price';

    countInput.value = String(cfg.targetRows);
    for (const [val, btn] of countPresetBtns.entries()) {
      btn.setAttribute('aria-pressed', String(uiMode === 'count' && cfg.targetRows === val));
    }

    const activeUnit = cfg.rowSizeMode === 'manual' ? 'ticks' : cfg.priceStepUnit;
    unitTicksBtn.setAttribute('aria-pressed', String(activeUnit === 'ticks'));
    unitPriceBtn.setAttribute('aria-pressed', String(activeUnit === 'price'));

    const activePriceVal = activeUnit === 'price' ? cfg.rowPriceStep : cfg.rowTicks;
    priceInput.value = String(activePriceVal);
    priceInput.step = activeUnit === 'price' ? 'any' : '1';
    priceInput.min = activeUnit === 'price' ? '0.0001' : '1';
    for (const [val, btn] of pricePresetBtns.entries()) {
      btn.setAttribute('aria-pressed', String(uiMode === 'price' && activePriceVal === val));
    }

    summaryEl.textContent = formatFootprintRowSummary(metrics);
    summaryEl.title = metrics?.colorBarMode
      ? '행이 촘촘해 막대로 표시 중입니다. 세로로 확대하거나 글자 크기를 줄이면 매도·매수 숫자가 나타납니다.'
      : '현재 풋프린트 행 폭과 봉당 평균 행 수';
    vZoomBtn.hidden = !metrics?.colorBarMode;
    const rawFont = settings?.fontSize;
    fontValBtn.textContent = (typeof rawFont === 'number' && Number.isFinite(rawFont) && rawFont > 0)
      ? `글자 ${Math.round(rawFont)}px`
      : '글자 자동';
    relayout();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    if (relayoutRaf != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(relayoutRaf);
      relayoutRaf = null;
    }
    rowResizeObserver?.disconnect?.();
    restoreOverflowItems();
    for (const { marker } of overflowSlots.values()) marker?.remove?.();
    overflowSlots.clear();
    while (listeners.length) {
      try {
        listeners.pop()();
      } catch {
        // Ignore teardown errors.
      }
    }
    root.remove?.();
  }

  return {
    element: root,
    extraSlot,
    setVisible,
    sync,
    relayout,
    setCollapsed,
    isCollapsed: () => collapsed,
    destroy,
  };
}
