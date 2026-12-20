import {
  computeMarketProfile,
  MarketProfile,
  rowTicksFor,
  tpoLetter,
  nakedLevels,
  DEFAULT_MARKET_PROFILE_OPTIONS,
  DEFAULT_MARKET_PROFILE_PRIMITIVE_OPTIONS,
} from 'openalgo-charts/profile';
import {
  computeTpoSessions,
  SESSION_INTERVALS,
  resolveBlockSeconds,
  checkTpoTimeframeCompatibility,
  inferBarIntervalSec,
  resolveAdaptiveSessionConfig,
  computeViewportAutoPriceStep,
} from './tpo-calc.js';
import {
  drawTpoProfiles,
  drawTpoTooltip,
  drawTpoNoticeBanner,
  TPO_PERIOD_COLORS,
} from './tpo-renderer.js';
import {
  drawTpoSummaryTable,
  DEFAULT_TPO_TABLE_OPTIONS,
  TPO_TABLE_ROWS,
  ALL_TPO_TABLE_ROWS,
  DEFAULT_TPO_TABLE_ROW_KEYS,
} from './tpo-table.js';

export const SESSION_TIMEZONES = Object.freeze({
  utc: 'UTC',
  kst: 'Asia/Seoul',
});

export const TPO_COLOR_PALETTES = Object.freeze({
  gradient: TPO_PERIOD_COLORS,
  mono: Object.freeze(['#94a3b8']),
  cool: Object.freeze([
    '#38bdf8', '#22d3ee', '#2dd4bf', '#34d399',
    '#60a5fa', '#818cf8', '#a78bfa', '#3b82f6',
    '#06b6d4', '#14b8a6', '#6366f1', '#8b5cf6',
  ]),
  warm: Object.freeze([
    '#f87171', '#fb923c', '#fbbf24', '#facc15',
    '#f472b6', '#fb7185', '#ef4444', '#f97316',
    '#f59e0b', '#eab308', '#ec4899', '#e11d48',
  ]),
});

export const DEFAULT_TPO_PRIMITIVE_OPTIONS = Object.freeze({
  blockDisplay: 'auto',
  displayMode: 'auto',
  splitProfile: false,
  profilePosition: 'left',
  showPoc: true,
  showValueArea: true,
  fillValueArea: true,
  showMid: true,
  showInitialBalance: true,
  showIbExtension: false,
  showPoorHighLow: true,
  showSinglePrints: true,
  showNakedPoc: true,
  extendPoc: false,
  extendVa: false,
  extendSinglePrints: false,
  blockWidth: 5,
  colorScheme: 'gradient',
  showSummaryTable: true,
  tableRows: DEFAULT_TPO_TABLE_ROW_KEYS,
  footprintBottomOffset: 0,
  footprintActive: false,
  sessionMode: 'utc',
  sessionInterval: '4h',
  exchangeTimezone: 'UTC',
  theme: 'dark',
});

/**
 * Normalize session mode string to `'utc'`, `'kst'`, or `'exchange'`.
 * @param {string} [sessionMode='utc']
 * @returns {'utc' | 'kst' | 'exchange'}
 */
export function normalizeSessionMode(sessionMode = 'utc') {
  const mode = String(sessionMode).trim().toLowerCase();
  if (mode === 'utc' || mode === 'kst' || mode === 'exchange') return mode;
  throw new RangeError(`Unsupported TPO sessionMode: ${sessionMode}. Expected 'utc', 'kst', or 'exchange'.`);
}

/**
 * Resolve IANA timezone for a TPO session mode.
 * @param {'utc' | 'kst' | 'exchange'} [sessionMode='utc']
 * @param {string} [exchangeTimezone='UTC']
 * @returns {string}
 */
export function resolveSessionTimezone(sessionMode = 'utc', exchangeTimezone = 'UTC') {
  const mode = normalizeSessionMode(sessionMode);
  if (mode === 'kst') return 'Asia/Seoul';
  if (mode === 'exchange') {
    const tz = typeof exchangeTimezone === 'string' ? exchangeTimezone.trim() : '';
    return tz || 'UTC';
  }
  return 'UTC';
}

/**
 * Normalize session interval string ('30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'day'|'1w'|'week'|'1m'|'month'|'custom').
 * @param {string} [session='4h']
 * @returns {'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'}
 */
function normalizeSessionInterval(session = '4h') {
  const raw = String(session).trim().toLowerCase();
  if (raw === 'auto') return 'auto';
  const alias = raw === 'day' ? '1d' : raw === 'week' ? '1w' : raw === 'month' ? '1m' : raw;
  if (!SESSION_INTERVALS[alias]) {
    throw new RangeError(
      `Unsupported TPO session: ${session}. Expected one of auto, 30m, 1h, 2h, 4h, 8h, 1d, day, 1w, week, 1m, month, custom.`,
    );
  }
  return /** @type {'auto'|'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'} */ (alias);
}

function isAutoBlockValue(blockMinutes) {
  return String(blockMinutes ?? '').trim().toLowerCase() === 'auto';
}

function formatBlockShortLabel(blockMinutes) {
  const n = Number(blockMinutes);
  if (n === 60) return '1h';
  if (Number.isFinite(n) && n > 0) return `${n}m`;
  return '30m';
}

/**
 * Normalize block minutes (5, 15, 30, 60, or 'auto') or interval string to a tpo-calc blockInterval.
 * @param {number|string} [blockMinutes=30]
 * @returns {'5m'|'15m'|'30m'|'1h'}
 */
function normalizeBlockInterval(blockMinutes = 30) {
  if (isAutoBlockValue(blockMinutes)) return '30m';
  const sec = resolveBlockSeconds(blockMinutes);
  if (sec === 300) return '5m';
  if (sec === 900) return '15m';
  if (sec === 1800) return '30m';
  return '1h';
}

/**
 * Normalize row size mode ('auto' | 'ticks' | 'rows' | 'manual').
 * @param {string} [mode='auto']
 * @returns {'auto'|'ticks'|'rows'|'manual'}
 */
function normalizeRowSizeMode(mode = 'auto') {
  const normalized = String(mode).trim().toLowerCase();
  if (normalized === 'auto' || normalized === 'ticks' || normalized === 'rows' || normalized === 'manual') {
    return normalized;
  }
  throw new RangeError(`Unsupported TPO rowSizeMode: ${mode}. Expected 'auto', 'ticks', 'rows', or 'manual'.`);
}

function resolvePeriodColors(colorScheme, explicitPeriodColors) {
  if (Array.isArray(explicitPeriodColors) && explicitPeriodColors.length > 0) {
    return explicitPeriodColors;
  }
  const key = typeof colorScheme === 'string' ? colorScheme.trim().toLowerCase() : 'gradient';
  return TPO_COLOR_PALETTES[key] ?? TPO_PERIOD_COLORS;
}

/**
 * Adapt `computeTpoSessions()` output so each session is compatible with both
 * `drawTpoProfiles()` (`levels`, `initialBalance`) and `drawTpoSummaryTable()`.
 * @param {ReturnType<typeof computeTpoSessions>} calcResult
 * @param {object} meta
 */
function adaptTpoCalcResult(calcResult, meta = {}) {
  const sessions = (calcResult.sessions || []).map((s) => ({
    ...s,
    levels: Array.isArray(s.levels)
      ? s.levels
      : (s.rows || []).map((r) => ({
          price: r.price,
          count: r.count,
          letters: r.letters,
          isSinglePrint: Boolean(r.isSinglePrint),
          isTail: Boolean(r.isTail),
          periods: Array.isArray(r.blocks) ? r.blocks.map((b) => b.periodIndex) : [],
        })),
    initialBalance: s.initialBalance ?? { high: s.ibHigh, low: s.ibLow },
    periodDetail: s.periodDetail ?? s.periods,
  }));

  const tickSize = meta.tickSize;
  const rowTicks = Number.isFinite(tickSize) && tickSize > 0
    ? rowTicksFor(calcResult.priceStep, tickSize)
    : undefined;

  return {
    ...calcResult,
    sessions,
    rowSize: calcResult.priceStep,
    options: {
      tickSize,
      rowTicks,
      rowSize: calcResult.priceStep,
      blockMinutes: meta.blockMinutes,
      session: calcResult.sessionInterval,
      timezone: resolveSessionTimezone(calcResult.sessionMode, meta.exchangeTimezone),
      exchangeTimezone: meta.exchangeTimezone,
    },
  };
}

/**
 * Build media-pixel coordinate converters from `PrimitiveRenderContext`.
 * @param {object} rc
 */
function buildCoordinateConverters(rc) {
  let priceToY = null;
  if (typeof rc?.priceToY === 'function') {
    priceToY = rc.priceToY;
  } else if (typeof rc?.priceScale?.priceToY === 'function') {
    priceToY = (p) => rc.priceScale.priceToY(p);
  } else if (typeof rc?.priceScale?.priceToCoordinate === 'function') {
    priceToY = (p) => rc.priceScale.priceToCoordinate(p);
  }

  let timeToX = null;
  if (typeof rc?.timeToX === 'function') {
    timeToX = rc.timeToX;
  } else if (typeof rc?.timeToCoordinate === 'function') {
    timeToX = rc.timeToCoordinate;
  } else if (rc?.dataLayer && rc?.timeScale && typeof rc.timeScale.indexToX === 'function') {
    timeToX = (t) => {
      if (!Number.isFinite(t)) return null;
      let idx = typeof rc.dataLayer.timeToIndexFloat === 'function'
        ? rc.dataLayer.timeToIndexFloat(t)
        : undefined;
      if (!Number.isFinite(idx) && typeof rc.dataLayer.timeToIndex === 'function') {
        idx = rc.dataLayer.timeToIndex(t);
      }
      if (!Number.isFinite(idx)) return null;
      const x = rc.timeScale.indexToX(idx);
      return Number.isFinite(x) ? x : null;
    };
  }

  return { priceToY, timeToX };
}

function resolveTableRowCount(tableRows) {
  if (!Array.isArray(tableRows)) {
    return DEFAULT_TPO_TABLE_ROW_KEYS.length;
  }
  const allowed = new Set(tableRows);
  return ALL_TPO_TABLE_ROWS.filter((row) => allowed.has(row.key)).length;
}

/**
 * Compute TPO summary table height in media pixels for the active tableRows.
 * @param {Array<string>} [tableRows]
 * @returns {number}
 */
function computeTpoTableHeight(tableRows, tableOpts = {}) {
  const rowCount = resolveTableRowCount(tableRows);
  const rowHeight = Number.isFinite(tableOpts?.tableRowHeight) && tableOpts.tableRowHeight > 0
    ? tableOpts.tableRowHeight
    : DEFAULT_TPO_TABLE_OPTIONS.rowHeight;
  const sessionRowHeight = Number.isFinite(tableOpts?.tableSessionRowHeight) && tableOpts.tableSessionRowHeight > 0
    ? tableOpts.tableSessionRowHeight
    : DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight;
  return DEFAULT_TPO_TABLE_OPTIONS.paddingTop
    + rowCount * rowHeight
    + sessionRowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.paddingBottom;
}

function createTpoOffscreenCanvas(width, height) {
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

function resolveTpoTheme(rcTheme, optsTheme) {
  if (rcTheme === 'light') return 'light';
  if (rcTheme === 'dark') return 'dark';
  if (rcTheme && typeof rcTheme === 'object') {
    const bg = typeof rcTheme.background === 'string' ? rcTheme.background.trim() : '';
    if (bg) {
      let r = -1, g = -1, b = -1;
      const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(bg);
      if (hex) {
        const h = hex[1];
        if (h.length === 3) {
          r = parseInt(h[0] + h[0], 16);
          g = parseInt(h[1] + h[1], 16);
          b = parseInt(h[2] + h[2], 16);
        } else {
          r = parseInt(h.slice(0, 2), 16);
          g = parseInt(h.slice(2, 4), 16);
          b = parseInt(h.slice(4, 6), 16);
        }
      } else {
        const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i.exec(bg);
        if (rgb) {
          r = Number(rgb[1]);
          g = Number(rgb[2]);
          b = Number(rgb[3]);
        }
      }
      if (r >= 0 && g >= 0 && b >= 0) {
        return (0.299 * r + 0.587 * g + 0.114 * b) >= 128 ? 'light' : 'dark';
      }
    }
  }
  return optsTheme === 'light' ? 'light' : 'dark';
}

export class TpoPrimitive extends MarketProfile {
  constructor(result = null, opts = {}) {
    super(result, { ...DEFAULT_TPO_PRIMITIVE_OPTIONS, ...opts });
    this._tpoResult = result;
    this._tpoHost = null;
    this._hasExplicitPeriodColors = Array.isArray(opts?.periodColors) && opts.periodColors.length > 0;
    this._lastDrawStats = null;
    this._hoverPoint = null;
    this._calcMeta = null;
    this._adaptiveCache = null;
    this._renderVersion = 0;
    this._tpoBitmapSurface = null;
    this._tpoBitmapCache = null;
  }

  setCalcMeta(meta) {
    this._calcMeta = meta ? { ...meta } : null;
    this._adaptiveCache = null;
    this._renderVersion++;
  }

  setOptions(patch = {}) {
    if (patch?.periodColors !== undefined) {
      this._hasExplicitPeriodColors = Array.isArray(patch.periodColors) && patch.periodColors.length > 0;
    } else if (patch?.colorScheme !== undefined) {
      this._hasExplicitPeriodColors = false;
    }
    this._adaptiveCache = null;
    this._renderVersion++;
    if (typeof super.setOptions === 'function') {
      super.setOptions(patch);
    } else {
      this._tpoHost?.requestUpdate?.();
    }
  }

  attached(host) {
    this._tpoHost = host;
    if (typeof super.attached === 'function') {
      super.attached(host);
    }
  }

  setSessionSplit(split) {
    this._adaptiveCache = null;
    this._renderVersion++;
    if (typeof super.setSessionSplit === 'function') {
      super.setSessionSplit(split);
    } else {
      this._tpoHost?.requestUpdate?.();
    }
  }

  detached() {
    this._tpoHost = null;
    this._tpoBitmapSurface = null;
    this._tpoBitmapCache = null;
    this._adaptiveCache = null;
    this._lastDrawStats = null;
    if (typeof super.detached === 'function') {
      super.detached();
    }
  }

  autoscaleInfo() {
    return null;
  }

  setData(result) {
    this._tpoResult = result;
    this._adaptiveCache = null;
    this._renderVersion++;
    if (typeof super.setData === 'function') {
      super.setData(result);
    }
    this._tpoHost?.requestUpdate?.();
  }

  getTableHeight() {
    const opts = this.options();
    if (opts?.enabled === false || opts?.showSummaryTable === false) return 0;
    return computeTpoTableHeight(opts?.tableRows, opts);
  }

  setHoverPoint(point) {
    this._hoverPoint = point && Number.isFinite(point.x) && Number.isFinite(point.y)
      ? { x: point.x, y: point.y }
      : null;
    this._tpoHost?.requestUpdate?.();
  }

  getTooltipAt(x, y) {
    const layouts = this._lastDrawStats?.sessionLayouts;
    if (!Array.isArray(layouts) || !Number.isFinite(x)) return null;
    const hit = layouts.find(
      (lay) => x >= Math.min(lay.xOrigin, lay.startX) - 10 && x <= Math.max(lay.endX, lay.profileRight) + 6,
    );
    if (!hit) return null;
    const s = hit.session;
    return {
      index: hit.index,
      startTime: s.startTime,
      endTime: s.endTime,
      vah: s.vah,
      val: s.val,
      poc: s.poc,
      mid: Number.isFinite(s.high) && Number.isFinite(s.low) ? (s.high + s.low) / 2 : Number.NaN,
      initialBalance: s.initialBalance ?? null,
      poorHigh: Boolean(s.poorHigh),
      poorLow: Boolean(s.poorLow),
      omittedLabels: hit.omittedLabels ?? [],
      anchoredLeft: Boolean(hit.anchoredLeft),
    };
  }

  _resolveAdaptiveResult(result, opts, rc, priceToY, timeToX, plotWidth, profileClipHeight) {
    if (typeof rc?.bars !== 'function') return { result, sessionInterval: opts.sessionInterval ?? result?.sessionInterval ?? '4h' };
    const chartBars = rc.bars();
    if (!Array.isArray(chartBars) || chartBars.length < 2) {
      return { result, sessionInterval: opts.sessionInterval ?? result?.sessionInterval ?? '4h' };
    }

    const meta = this._calcMeta || {};
    const rowSizeMode = meta.rowSizeMode ?? 'auto';
    const baseSession = result?.effectiveSession ?? opts.sessionInterval ?? result?.sessionInterval ?? '4h';
    const baseBlockMinutes = result?.effectiveBlockMinutes ?? meta.blockMinutes ?? result?.options?.blockMinutes ?? 30;
    const isDefaultSessionCombo = baseSession === '4h' && Number(baseBlockMinutes) === 30;
    // Never silently override explicit concrete settings; only adapt in legacy unconfigured 4h/30m path
    const allowAutoSession = opts.autoSession !== false
      && meta.autoSession !== false
      && meta.explicitSession !== true
      && meta.resolvedInCompute !== true
      && isDefaultSessionCombo;
    const allowAutoRowSize = rowSizeMode === 'auto' && opts.autoRowSize !== false;

    if (!allowAutoSession && !allowAutoRowSize) {
      return { result, sessionInterval: baseSession };
    }

    const chartBarIntervalSec = inferBarIntervalSec(chartBars);
    let effSession = baseSession;
    let effBlockInterval = normalizeBlockInterval(baseBlockMinutes);
    let effBlockMinutes = Number(baseBlockMinutes) || 30;
    let useChartBars = false;

    if (allowAutoSession && chartBarIntervalSec !== null && chartBarIntervalSec <= 900) {
      const adaptiveCfg = resolveAdaptiveSessionConfig(chartBars, {
        sessionInterval: baseSession,
        blockInterval: effBlockInterval,
        barIntervalSec: chartBarIntervalSec,
      });
      if (adaptiveCfg.adapted) {
        effSession = adaptiveCfg.sessionInterval;
        effBlockInterval = adaptiveCfg.blockInterval;
        effBlockMinutes = adaptiveCfg.blockMinutes;
        // On 1m / 5m charts, compute from the chart's own higher-resolution bars so 5m/15m blocks are exact
        if (chartBarIntervalSec <= 300) {
          useChartBars = true;
        }
      }
    }

    const sourceBars = useChartBars
      ? chartBars
      : (Array.isArray(meta.sourceBars) && meta.sourceBars.length > 0 ? meta.sourceBars : chartBars);

    // Measure visible price scale (pxPerPrice) and typical visible price span
    let visHi = -Infinity;
    let visLo = Infinity;
    let visCount = 0;
    for (let i = 0; i < chartBars.length; i++) {
      const b = chartBars[i];
      if (!b || !Number.isFinite(b.high) || !Number.isFinite(b.low)) continue;
      const x = timeToX(b.time);
      if (Number.isFinite(x) && x >= -40 && x <= plotWidth + 40) {
        if (b.high > visHi) visHi = b.high;
        if (b.low < visLo) visLo = b.low;
        visCount++;
      }
    }
    if (visCount === 0) {
      for (let i = 0; i < chartBars.length; i++) {
        const b = chartBars[i];
        if (!b || !Number.isFinite(b.high) || !Number.isFinite(b.low)) continue;
        if (b.high > visHi) visHi = b.high;
        if (b.low < visLo) visLo = b.low;
      }
    }

    const visiblePriceSpan = visHi > visLo ? (visHi - visLo) : 0;
    const midPrice = visHi > visLo ? (visHi + visLo) / 2 : (chartBars[chartBars.length - 1]?.close || 0);
    let pxPerPrice = null;
    if (Number.isFinite(midPrice) && midPrice > 0) {
      const probeDelta = Math.max(visiblePriceSpan * 0.1, midPrice * 0.001, 1e-6);
      const yA = priceToY(midPrice);
      const yB = priceToY(midPrice + probeDelta);
      if (Number.isFinite(yA) && Number.isFinite(yB) && Math.abs(yB - yA) > 1e-6) {
        pxPerPrice = Math.abs(yB - yA) / probeDelta;
      }
    }

    const baseRowSize = result?.rowSize ?? result?.priceStep ?? 1;
    let effPriceStep = baseRowSize;
    if (allowAutoRowSize && pxPerPrice !== null) {
      const currentRowHeightPx = baseRowSize * pxPerPrice;
      const needsRowAdapt = useChartBars || currentRowHeightPx > 18 || currentRowHeightPx < 10.5;
      if (needsRowAdapt) {
        // Estimate typical per-session range from visible bars
        const estSessionCount = Math.max(1, chartBarIntervalSec && chartBars.length > 1
          ? Math.round((chartBars.length * chartBarIntervalSec) / (SESSION_INTERVALS[effSession] || 14400))
          : 4);
        const sessionPriceSpan = visiblePriceSpan > 0
          ? Math.max(visiblePriceSpan / Math.min(estSessionCount, 3.2), visiblePriceSpan * 0.25)
          : 0;
        const targetRowHeightPx = chartBarIntervalSec !== null && chartBarIntervalSec <= 60
          ? 14
          : (chartBarIntervalSec !== null && chartBarIntervalSec <= 300 ? 13.5 : 13);
        effPriceStep = computeViewportAutoPriceStep({
          pxPerPrice,
          visiblePriceSpan,
          sessionPriceSpan,
          plotHeight: profileClipHeight,
          tickSize: meta.tickSize ?? result?.options?.tickSize,
          targetRowHeightPx,
          minRowsPerSession: 14,
          maxRowsPerSession: 42,
          fallbackPrice: midPrice,
        });
      }
    }

    const sessionChanged = effSession !== baseSession || effBlockMinutes !== Number(baseBlockMinutes);
    const stepChanged = Math.abs(effPriceStep - baseRowSize) > 1e-9;
    if (!sessionChanged && !stepChanged) {
      return { result, sessionInterval: baseSession };
    }

    const lastBar = sourceBars[sourceBars.length - 1];
    const cacheKey = [
      sourceBars.length,
      sourceBars[0]?.time,
      lastBar?.time,
      lastBar?.open,
      lastBar?.high,
      lastBar?.low,
      lastBar?.close,
      effSession,
      effBlockInterval,
      effPriceStep,
      opts.sessionMode ?? result?.sessionMode ?? 'utc',
      opts.exchangeTimezone ?? meta.exchangeTimezone ?? 'UTC',
      Boolean(meta.rthOnly),
      meta.valueAreaPct ?? 0.7,
      meta.ibPeriods ?? 2,
      meta.customStartTime ?? '',
      meta.customEndTime ?? '',
      meta.tickSize ?? result?.options?.tickSize ?? '',
    ].join('|');

    if (this._adaptiveCache && this._adaptiveCache.key === cacheKey) {
      return { result: this._adaptiveCache.result, sessionInterval: effSession };
    }

    const calcResult = computeTpoSessions(sourceBars, {
      sessionInterval: effSession,
      sessionMode: opts.sessionMode ?? result?.sessionMode ?? 'utc',
      blockInterval: effBlockInterval,
      priceStep: effPriceStep,
      rowSizeMode: 'manual',
      tickSize: meta.tickSize ?? result?.options?.tickSize,
      valueAreaPct: meta.valueAreaPct ?? 0.7,
      ibPeriods: meta.ibPeriods ?? 2,
      customStartTime: meta.customStartTime ?? '09:00',
      customEndTime: meta.customEndTime ?? '15:30',
      rthOnly: Boolean(meta.rthOnly),
      exchangeTimezone: opts.exchangeTimezone ?? meta.exchangeTimezone ?? 'UTC',
    });

    const adapted = adaptTpoCalcResult(calcResult, {
      tickSize: meta.tickSize ?? result?.options?.tickSize,
      blockMinutes: effBlockMinutes,
      exchangeTimezone: opts.exchangeTimezone ?? meta.exchangeTimezone ?? 'UTC',
    });
    adapted.effectiveSession = effSession;
    adapted.effectiveBlockMinutes = effBlockMinutes;
    adapted.autoAdapted = sessionChanged;
    adapted.compatibility = checkTpoTimeframeCompatibility(sourceBars, {
      sessionInterval: effSession,
      blockInterval: effBlockInterval,
      sessionCount: adapted.sessions.length,
    });

    this._adaptiveCache = { key: cacheKey, result: adapted };
    if (sessionChanged && typeof meta.onLegacyAdapt === 'function') {
      meta.onLegacyAdapt(adapted, effSession, effBlockMinutes);
    }
    return { result: adapted, sessionInterval: effSession };
  }

  draw(ctx, rc = {}) {
    const result = this._tpoResult;
    const sessions = result?.sessions;
    const opts = this.options();
    const dpr = Number.isFinite(rc.dpr) && rc.dpr > 0 ? rc.dpr : 1;
    const plotWidth = Number.isFinite(rc.plotWidth)
      ? rc.plotWidth
      : (rc.mediaSize?.width ?? rc.width ?? ((ctx?.canvas?.width || 0) / dpr));
    const plotHeight = Number.isFinite(rc.plotHeight)
      ? rc.plotHeight
      : (rc.mediaSize?.height ?? rc.height ?? ((ctx?.canvas?.height || 0) / dpr));
    const theme = resolveTpoTheme(rc.theme, opts.theme);
    const noticeText = result?.compatibility && !result.compatibility.compatible
      ? result.compatibility.message
      : (typeof opts.noticeText === 'string' ? opts.noticeText : '');

    if (!ctx || plotWidth <= 0 || plotHeight <= 0) return;

    if (!Array.isArray(sessions) || sessions.length === 0) {
      this._tpoBitmapCache = null;
      this._lastDrawStats = null;
      if (noticeText) {
        ctx.save();
        if (dpr !== 1 && typeof ctx.scale === 'function') ctx.scale(dpr, dpr);
        drawTpoNoticeBanner(ctx, noticeText, plotWidth, theme);
        ctx.restore();
      }
      return;
    }

    const { priceToY, timeToX } = buildCoordinateConverters(rc);
    if (!priceToY || !timeToX) return;

    const showTable = opts.showSummaryTable !== false;
    const footprintBottomOffset = Math.max(0, Number(opts.footprintBottomOffset || 0));
    const tableHeight = computeTpoTableHeight(opts.tableRows, opts);

    const tableTopY = showTable
      ? Math.max(0, Math.max(tableHeight, plotHeight) - footprintBottomOffset - tableHeight)
      : Math.max(0, plotHeight - footprintBottomOffset);
    const profileClipHeight = Math.max(0, tableTopY);

    const resolved = this._resolveAdaptiveResult(result, opts, rc, priceToY, timeToX, plotWidth, profileClipHeight);
    const activeResult = resolved.result || result;
    const activeSessions = activeResult?.sessions || sessions;
    const activeSessionInterval = resolved.sessionInterval;

    const rawDisplayMode = opts.displayMode !== undefined && opts.displayMode !== 'auto'
      ? opts.displayMode
      : (opts.blockDisplay !== undefined && opts.blockDisplay !== 'auto'
          ? opts.blockDisplay
          : (opts.displayMode ?? 'auto'));
    const footprintCoexist = Boolean(opts.footprintActive);
    const displayMode = footprintCoexist && rawDisplayMode === 'auto'
      ? 'blocks'
      : rawDisplayMode;
    const blockWidth = Number.isFinite(Number(opts.blockWidth)) && Number(opts.blockWidth) > 0
      ? Number(opts.blockWidth)
      : 5;
    const periodColors = resolvePeriodColors(
      opts.colorScheme,
      this._hasExplicitPeriodColors ? opts.periodColors : undefined,
    );

    const hoverPoint = rc.hoverPoint ?? this._hoverPoint;
    const renderStaticLayer = (targetCtx, includeHover) => {
      targetCtx.save();
      if (dpr !== 1 && typeof targetCtx.scale === 'function') {
        targetCtx.scale(dpr, dpr);
      }
      let statsOut = null;
      if (profileClipHeight > 0) {
        targetCtx.save();
        if (typeof targetCtx.beginPath === 'function' && typeof targetCtx.rect === 'function' && typeof targetCtx.clip === 'function') {
          targetCtx.beginPath();
          targetCtx.rect(0, 0, plotWidth, profileClipHeight);
          targetCtx.clip();
        }
        statsOut = drawTpoProfiles(targetCtx, {
          sessions: activeSessions,
          result: activeResult,
          priceToY,
          timeToX,
          plotWidth,
          plotHeight: profileClipHeight,
          rowSize: activeResult.rowSize ?? activeResult.priceStep,
          options: {
            displayMode,
            autoBlockLetters: !footprintCoexist && displayMode === 'auto',
            splitProfile: Boolean(opts.splitProfile),
            profilePosition: opts.profilePosition ?? 'left',
            showPoc: opts.showPoc !== false,
            showValueArea: opts.showValueArea !== false,
            fillValueArea: Boolean(opts.fillValueArea),
            showMid: opts.showMid !== false,
            showInitialBalance: opts.showInitialBalance !== false,
            showIbExtension: Boolean(opts.showIbExtension),
            showPoorHighLow: opts.showPoorHighLow !== false,
            showSinglePrints: opts.showSinglePrints !== false,
            showNakedPoc: opts.showNakedPoc !== false,
            extendPoc: Boolean(opts.extendPoc),
            extendVa: Boolean(opts.extendVa),
            extendSinglePrints: Boolean(opts.extendSinglePrints),
            blockWidth,
            periodColors,
            ...(footprintCoexist
              ? { vaAlpha: 0.28, outsideVaAlpha: 0.14, valueAreaFillColor: 'rgba(66, 133, 244, 0.05)' }
              : (Number.isFinite(opts.outsideVaAlpha) ? { outsideVaAlpha: opts.outsideVaAlpha } : {})),
            theme,
            noticeText,
            hoverPoint: includeHover ? hoverPoint : null,
          },
        });
        if (!footprintCoexist && !noticeText && statsOut?.crampedLetters && opts.showReadabilityNotice === true) {
          drawTpoNoticeBanner(targetCtx, 'TPO 안내: 현재 배율/설정에서는 글자가 작아 블록으로 표시됩니다 (확대 또는 자동 권장)', plotWidth, theme);
        }
        targetCtx.restore();
      }
      if (showTable) {
        const tableParams = {
          sessions: activeSessions,
          result: activeResult,
          tickSize: activeResult.options?.tickSize,
          width: plotWidth,
          height: plotHeight,
          timeToCoordinate: timeToX,
          sessionBoxes: statsOut?.sessionBoxes?.length === activeSessions.length ? statsOut.sessionBoxes : undefined,
          footprintBottomOffset,
          sessionMode: opts.sessionMode ?? activeResult.sessionMode ?? 'utc',
          timeframe: activeSessionInterval ?? opts.sessionInterval ?? activeResult.sessionInterval ?? '4h',
          exchangeTimezone: opts.exchangeTimezone ?? activeResult.options?.exchangeTimezone ?? activeResult.options?.timezone,
          theme,
        };
        if (Array.isArray(opts.tableRows)) {
          tableParams.tableRows = opts.tableRows;
        }
        if (opts.labelPosition !== undefined) {
          tableParams.labelPosition = opts.labelPosition;
        }
        if (Number.isFinite(opts.tableRowHeight) && opts.tableRowHeight > 0) {
          tableParams.rowHeight = opts.tableRowHeight;
        }
        if (Number.isFinite(opts.tableSessionRowHeight) && opts.tableSessionRowHeight > 0) {
          tableParams.sessionRowHeight = opts.tableSessionRowHeight;
        }
        if (opts.showTimezoneTag === true) {
          tableParams.showTimezoneTag = true;
        }
        drawTpoSummaryTable(targetCtx, tableParams);
      }
      targetCtx.restore();
      return statsOut;
    };

    const canOffscreen = Boolean(
      ctx?.canvas
      && typeof ctx.drawImage === 'function'
      && typeof ctx.setTransform === 'function',
    );
    if (canOffscreen) {
      const imgW = Math.max(1, Math.round(plotWidth * dpr));
      const imgH = Math.max(1, Math.round(plotHeight * dpr));
      const firstS = activeSessions[0];
      const lastS = activeSessions[activeSessions.length - 1];
      const pRefA = Number.isFinite(lastS?.poc) ? lastS.poc : (lastS?.low ?? 100);
      const pRefB = pRefA + (activeResult.rowSize ?? activeResult.priceStep ?? 1);
      const rawYA = priceToY(pRefA);
      const rawYB = priceToY(pRefB);
      const yRefA = Number.isFinite(rawYA) ? Math.round(rawYA * 100) : '';
      const yRefB = Number.isFinite(rawYB) ? Math.round(rawYB * 100) : '';
      const rawXA = timeToX(firstS?.startTime ?? firstS?.firstBarTime ?? 0);
      const rawXB = timeToX(lastS?.startTime ?? lastS?.firstBarTime ?? 0);
      const rawXEnd = timeToX(lastS?.endTime ?? lastS?.lastBarTime ?? lastS?.startTime ?? 0);
      const xRefA = Number.isFinite(rawXA) ? Math.round(rawXA * 100) : '';
      const xRefB = Number.isFinite(rawXB) ? Math.round(rawXB * 100) : '';
      const xRefEnd = Number.isFinite(rawXEnd) ? Math.round(rawXEnd * 100) : '';
      const ts = rc.timeScale;
      const barSpacingKey = Number.isFinite(ts?.barSpacing) ? Math.round(ts.barSpacing * 1000) : '';
      const vis = typeof ts?.visibleRange === 'function' ? ts.visibleRange() : null;
      const visFromKey = vis && Number.isFinite(vis.from) ? Math.round(vis.from * 1000) : '';
      const visToKey = vis && Number.isFinite(vis.to) ? Math.round(vis.to * 1000) : '';
      const visRefIdx = vis && Number.isFinite(vis.from) ? Math.max(0, Math.floor(vis.from)) : 0;
      const rawVisX = typeof ts?.indexToX === 'function' ? ts.indexToX(visRefIdx) : null;
      const visXKey = Number.isFinite(rawVisX) ? Math.round(rawVisX * 100) : '';
      const themeSig = typeof rc.theme === 'string'
        ? rc.theme
        : (rc.theme && typeof rc.theme === 'object'
          ? `${rc.theme.background ?? ''},${rc.theme.axisText ?? ''},${rc.theme.grid ?? ''}`
          : '');
      const flagBits =
        (opts.showPoc !== false ? 1 : 0)
        | (opts.showValueArea !== false ? 2 : 0)
        | (opts.fillValueArea !== false ? 4 : 0)
        | (opts.showMid !== false ? 8 : 0)
        | (opts.showInitialBalance !== false ? 16 : 0)
        | (opts.showIbExtension ? 32 : 0)
        | (opts.showPoorHighLow !== false ? 64 : 0)
        | (opts.showSinglePrints !== false ? 128 : 0)
        | (opts.showNakedPoc ? 256 : 0)
        | (opts.extendPoc ? 512 : 0)
        | (opts.extendVa ? 1024 : 0)
        | (opts.extendSinglePrints ? 2048 : 0)
        | (opts.splitProfile ? 4096 : 0)
        | (opts.showTimezoneTag !== false ? 8192 : 0)
        | (opts.showReadabilityNotice !== false ? 16384 : 0)
        | (footprintCoexist ? 32768 : 0)
        | (showTable ? 65536 : 0);
      const optsSig = [
        flagBits,
        opts.displayMode ?? '',
        opts.blockDisplay ?? '',
        opts.blockWidth ?? '',
        opts.colorScheme ?? '',
        Array.isArray(opts.periodColors) ? opts.periodColors.join(',') : '',
        opts.outsideVaAlpha ?? '',
        opts.profilePosition ?? '',
        opts.labelPosition ?? '',
        opts.sessionMode ?? '',
        opts.exchangeTimezone ?? '',
        opts.tableRowHeight ?? '',
        opts.tableSessionRowHeight ?? '',
        Array.isArray(opts.tableRows) ? opts.tableRows.join(',') : '',
        noticeText,
      ].join('~');
      const lastSig = [
        firstS?.startTime ?? '',
        lastS?.startTime ?? '',
        lastS?.endTime ?? '',
        lastS?.lastBarTime ?? '',
        lastS?.totalTpos ?? lastS?.totalTpo ?? 0,
        lastS?.poc ?? '',
        lastS?.vah ?? '',
        lastS?.val ?? '',
        lastS?.high ?? '',
        lastS?.low ?? '',
        lastS?.ibHigh ?? '',
        lastS?.ibLow ?? '',
        lastS?.levels?.length ?? lastS?.rows?.length ?? 0,
      ].join(',');
      const cacheKey = `${imgW}|${imgH}|${dpr}|${Math.round(plotWidth * 100)}|${Math.round(plotHeight * 100)}|${this._renderVersion}|${activeSessions.length}|${lastSig}|${theme}|${themeSig}|${footprintBottomOffset}|${profileClipHeight}|${activeSessionInterval ?? ''}|${yRefA}|${yRefB}|${xRefA}|${xRefB}|${xRefEnd}|${barSpacingKey}|${visFromKey}|${visToKey}|${visXKey}|${optsSig}`;
      let drawStats = null;
      if (this._tpoBitmapCache?.key === cacheKey && this._tpoBitmapCache.result === activeResult && this._tpoBitmapSurface) {
        drawStats = this._tpoBitmapCache.drawStats;
      } else {
        this._tpoBitmapCache = null;
        let surface = this._tpoBitmapSurface;
        if (!surface || surface.width !== imgW || surface.height !== imgH) {
          surface = createTpoOffscreenCanvas(imgW, imgH);
          this._tpoBitmapSurface = surface;
        }
        const offCtx = surface?.getContext?.('2d');
        if (offCtx) {
          offCtx.setTransform(1, 0, 0, 1, 0, 0);
          offCtx.clearRect(0, 0, imgW, imgH);
          drawStats = renderStaticLayer(offCtx, false);
          this._tpoBitmapCache = { key: cacheKey, result: activeResult, drawStats };
        }
      }
      if (this._tpoBitmapSurface && this._tpoBitmapCache?.key === cacheKey) {
        this._lastDrawStats = drawStats;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this._tpoBitmapSurface, 0, 0);
        ctx.restore();
        if (hoverPoint && Number.isFinite(hoverPoint.x) && Number.isFinite(hoverPoint.y) && drawStats?.sessionLayouts?.length) {
          const hovered = drawStats.sessionLayouts.find(
            (lay) => hoverPoint.x >= Math.min(lay.xOrigin, lay.startX) - 10 && hoverPoint.x <= Math.max(lay.endX, lay.profileRight) + 6,
          );
          if (hovered) {
            ctx.save();
            if (dpr !== 1 && typeof ctx.scale === 'function') ctx.scale(dpr, dpr);
            drawTpoTooltip(ctx, hovered, hoverPoint, { plotWidth, plotHeight: profileClipHeight, theme });
            ctx.restore();
          }
        }
        return;
      }
    }

    const drawStats = renderStaticLayer(ctx, true);
    this._lastDrawStats = drawStats;
  }
}

export function createTpoPrimitive(result = null, opts = {}) {
  return new TpoPrimitive(result, opts);
}

const PRIMITIVE_BOOL_KEYS = [
  'showPoc',
  'showValueArea',
  'fillValueArea',
  'showMid',
  'showInitialBalance',
  'showIbExtension',
  'showPoorHighLow',
  'showSinglePrints',
  'showNakedPoc',
  'extendPoc',
  'extendVa',
  'extendSinglePrints',
  'splitProfile',
  'showSummaryTable',
  'footprintActive',
];

const PRIMITIVE_PASSTHROUGH_KEYS = [
  'displayMode',
  'blockDisplay',
  'profilePosition',
  'colorScheme',
  'periodColors',
  'tableRows',
  'exchangeTimezone',
  'theme',
  'labelPosition',
  'outsideVaAlpha',
  'tableRowHeight',
  'tableSessionRowHeight',
  'showTimezoneTag',
  'showReadabilityNotice',
  'noticeText',
  'autoSession',
  'autoRowSize',
];

function extractPrimitivePatch(src = {}) {
  const patch = {};
  for (const key of PRIMITIVE_BOOL_KEYS) {
    if (src[key] !== undefined) patch[key] = Boolean(src[key]);
  }
  for (const key of PRIMITIVE_PASSTHROUGH_KEYS) {
    if (src[key] !== undefined) patch[key] = src[key];
  }
  if (src.footprintBottomOffset !== undefined) {
    patch.footprintBottomOffset = Number(src.footprintBottomOffset) || 0;
  }
  if (src.blockWidth !== undefined) {
    const bw = Number(src.blockWidth);
    if (Number.isFinite(bw) && bw > 0) patch.blockWidth = bw;
  }
  return patch;
}

/**
 * Create a TPO / Market Profile controller managing calculation options,
 * UTC/KST/exchange session separation, and a non-autoscaling TpoPrimitive.
 */
export function createTpoController(options = {}) {
  const {
    rowTicks = 10,
    rowCount = 40,
    sessionMode = 'utc',
    blockMinutes = 30,
    tickSize,
    session = '4h',
    rowSizeMode = 'auto',
    rowSize,
    valueAreaPct = 0.7,
    ibPeriods = 2,
    customStartTime = '09:00',
    customEndTime = '15:30',
    rthOnly = false,
    exchangeTimezone = 'UTC',
    enabled = true,
    primitiveOptions = {},
    ...baseProfileOptions
  } = options;

  let _enabled = Boolean(enabled);
  let _sessionMode = normalizeSessionMode(sessionMode);
  let _rowTicks = rowTicks;
  let _rowCount = rowCount;
  let _hasExplicitRowTicks = Object.prototype.hasOwnProperty.call(options, 'rowTicks') && options.rowTicks !== undefined;
  let _blockMinutes = blockMinutes;
  let _tickSize = tickSize;
  let _session = normalizeSessionInterval(session);
  let _hasExplicitSession = Object.prototype.hasOwnProperty.call(options, 'session') && options.session !== undefined;
  let _rowSizeMode = normalizeRowSizeMode(rowSizeMode);
  let _hasExplicitRowSizeMode = Object.prototype.hasOwnProperty.call(options, 'rowSizeMode') && options.rowSizeMode !== undefined;
  let _rowSize = rowSize;
  let _valueAreaPct = valueAreaPct;
  let _ibPeriods = ibPeriods;
  let _customStartTime = customStartTime;
  let _customEndTime = customEndTime;
  let _rthOnly = Boolean(rthOnly);
  let _exchangeTimezone = exchangeTimezone;
  let _baseOptions = { ...baseProfileOptions };
  let _lastResult = null;
  let _explicitAutoSession = Object.prototype.hasOwnProperty.call(options, 'autoSession') && options.autoSession !== undefined
    ? Boolean(options.autoSession)
    : undefined;
  let _userSetConcrete = false;
  let _effectiveConfig = null;

  const _primitive = new TpoPrimitive(null, {
    ...DEFAULT_TPO_PRIMITIVE_OPTIONS,
    ...extractPrimitivePatch(options),
    sessionMode: _sessionMode,
    sessionInterval: _session,
    exchangeTimezone: _exchangeTimezone,
    ...primitiveOptions,
  });

  function compute(bars, opts = {}) {
    const safeBars = Array.isArray(bars) ? bars : [];
    const {
      tickSize: optTickSize,
      rowTicks: optRowTicks,
      rowCount: optRowCount,
      rowSize: optRowSize,
      rowSizeMode: optRowSizeMode,
      sessionMode: optSessionMode,
      blockMinutes: optBlockMinutes,
      session: optSession,
      timezone: optTimezone,
      valueAreaPct: optValueAreaPct,
      ibPeriods: optIbPeriods,
      customStartTime: optCustomStartTime,
      customEndTime: optCustomEndTime,
      rthOnly: optRthOnly,
      exchangeTimezone: optExchangeTimezone,
      autoSession: optAutoSession,
      chartBars: optChartBars,
      ...extraProfileOpts
    } = opts;

    const effectiveMode = optSessionMode !== undefined
      ? normalizeSessionMode(optSessionMode)
      : _sessionMode;
    const effectiveTickSize = optTickSize !== undefined ? optTickSize : _tickSize;
    const effectiveBlockMinutes = optBlockMinutes !== undefined ? optBlockMinutes : _blockMinutes;
    const effectiveSession = optSession !== undefined ? normalizeSessionInterval(optSession) : _session;
    const effectiveRowSizeMode = optRowSizeMode !== undefined
      ? normalizeRowSizeMode(optRowSizeMode)
      : _rowSizeMode;
    const effectiveRowSize = optRowSize !== undefined ? optRowSize : _rowSize;
    const effectiveRowTicks = optRowTicks !== undefined ? optRowTicks : _rowTicks;
    const effectiveRowCount = optRowCount !== undefined ? optRowCount : _rowCount;
    const effectiveValueAreaPct = optValueAreaPct !== undefined ? optValueAreaPct : _valueAreaPct;
    const effectiveIbPeriods = optIbPeriods !== undefined ? optIbPeriods : _ibPeriods;
    const effectiveCustomStartTime = optCustomStartTime !== undefined ? optCustomStartTime : _customStartTime;
    const effectiveCustomEndTime = optCustomEndTime !== undefined ? optCustomEndTime : _customEndTime;
    const effectiveRthOnly = optRthOnly !== undefined ? Boolean(optRthOnly) : _rthOnly;
    const effectiveExchangeTimezone = optExchangeTimezone !== undefined ? optExchangeTimezone : _exchangeTimezone;

    _primitive.setOptions({
      ...extractPrimitivePatch(opts),
      sessionMode: effectiveMode,
      sessionInterval: effectiveSession,
      exchangeTimezone: effectiveExchangeTimezone,
    });

    // Preserve 100% compatibility with legacy openalgo-charts/profile callers
    // that pass explicit rowTicks (or rowSize+tickSize) without specifying session/rowSizeMode.
    const hasSessionOverride = _hasExplicitSession || optSession !== undefined;
    const hasExplicitRowSizeMode = _hasExplicitRowSizeMode || optRowSizeMode !== undefined;
    const hasRowTicksSpec = _hasExplicitRowTicks || optRowTicks !== undefined;
    const hasLegacyRowSizeSpec = optRowSize !== undefined && effectiveTickSize > 0;

    if (!hasSessionOverride && !hasExplicitRowSizeMode && (hasRowTicksSpec || hasLegacyRowSizeSpec)) {
      let legacyRowTicks = effectiveRowTicks;
      if (optRowTicks === undefined && optRowSize !== undefined && effectiveTickSize > 0) {
        legacyRowTicks = rowTicksFor(optRowSize, effectiveTickSize);
      }

      const mpOptions = {
        ..._baseOptions,
        ...extraProfileOpts,
        rowTicks: legacyRowTicks,
        blockMinutes: effectiveBlockMinutes,
        session: 'day',
        timezone: optTimezone ?? resolveSessionTimezone(effectiveMode, effectiveExchangeTimezone),
      };
      if (effectiveTickSize !== undefined) {
        mpOptions.tickSize = effectiveTickSize;
      }

      const result = computeMarketProfile(safeBars, mpOptions);
      _lastResult = result;
      _primitive.setData(result);
      return result;
    }

    const wantsAutoSession = effectiveSession === 'auto';
    const wantsAutoBlock = isAutoBlockValue(effectiveBlockMinutes);
    const refBars = Array.isArray(optChartBars) && optChartBars.length >= 2 ? optChartBars : safeBars;
    let resolvedSession = wantsAutoSession ? '4h' : effectiveSession;
    let resolvedBlockMinutes = wantsAutoBlock ? 30 : (Number(effectiveBlockMinutes) || 30);
    let autoAdapted = false;

    if (wantsAutoSession || wantsAutoBlock) {
      const adaptiveCfg = resolveAdaptiveSessionConfig(refBars);
      if (wantsAutoSession) resolvedSession = adaptiveCfg.sessionInterval;
      if (wantsAutoBlock) {
        resolvedBlockMinutes = adaptiveCfg.blockMinutes;
        if (!wantsAutoSession) {
          const mMatch = String(resolvedSession || '').trim().toLowerCase().match(/^(\d+)([mhdw])$/);
          if (mMatch) {
            const n = Number(mMatch[1]);
            const mult = mMatch[2] === 'm' ? 1 : (mMatch[2] === 'h' ? 60 : (mMatch[2] === 'd' ? 1440 : 10080));
            const explicitSessionMin = n * mult;
            if (Number.isFinite(explicitSessionMin) && explicitSessionMin > 0 && resolvedBlockMinutes > explicitSessionMin) {
              const validBlocks = [60, 30, 15, 5];
              resolvedBlockMinutes = validBlocks.find((b) => b <= explicitSessionMin) ?? 5;
            }
          }
        }
      }
      autoAdapted = true;
    }

    const resolvedBlockInterval = normalizeBlockInterval(resolvedBlockMinutes);
    const allowPrimitiveAutoSession = (wantsAutoSession || wantsAutoBlock)
      ? false
      : (optAutoSession !== undefined
          ? Boolean(optAutoSession)
          : (_explicitAutoSession !== undefined ? _explicitAutoSession : !_userSetConcrete));

    _primitive.setOptions({
      sessionInterval: resolvedSession,
      autoSession: allowPrimitiveAutoSession,
    });

    const priceStep = effectiveRowSizeMode === 'manual' && Number.isFinite(effectiveRowSize) && effectiveRowSize > 0
      ? effectiveRowSize
      : (optRowSize !== undefined && Number.isFinite(optRowSize) && optRowSize > 0 && optRowSizeMode === undefined
          ? optRowSize
          : 'auto');

    const calcResult = computeTpoSessions(safeBars, {
      sessionInterval: resolvedSession,
      sessionMode: effectiveMode,
      blockInterval: resolvedBlockInterval,
      priceStep,
      rowSizeMode: effectiveRowSizeMode,
      rowTicks: effectiveRowTicks,
      rowCount: effectiveRowCount,
      tickSize: effectiveTickSize,
      valueAreaPct: effectiveValueAreaPct,
      ibPeriods: effectiveIbPeriods,
      customStartTime: effectiveCustomStartTime,
      customEndTime: effectiveCustomEndTime,
      rthOnly: effectiveRthOnly,
      exchangeTimezone: effectiveExchangeTimezone,
    });

    const result = adaptTpoCalcResult(calcResult, {
      tickSize: effectiveTickSize,
      blockMinutes: resolvedBlockMinutes,
      exchangeTimezone: effectiveExchangeTimezone,
    });
    result.requestedSession = effectiveSession;
    result.requestedBlockMinutes = effectiveBlockMinutes;
    result.effectiveSession = resolvedSession;
    result.effectiveBlockMinutes = resolvedBlockMinutes;
    result.autoAdapted = autoAdapted;
    result.compatibility = checkTpoTimeframeCompatibility(safeBars, {
      sessionInterval: resolvedSession,
      blockInterval: resolvedBlockInterval,
      sessionCount: result.sessions.length,
    });

    let readabilityNotice = '';
    if (!autoAdapted && !allowPrimitiveAutoSession && result.compatibility?.compatible !== false) {
      const refIntervalSec = inferBarIntervalSec(refBars);
      if (refIntervalSec !== null && refIntervalSec <= 60 && (SESSION_INTERVALS[resolvedSession] ?? 0) >= 14400 && result.sessions.length <= 2) {
        readabilityNotice = `1m 차트에서 ${resolvedSession}/${formatBlockShortLabel(resolvedBlockMinutes)} 설정 적용 중 (세션 수가 적으면 '자동' 권장)`;
      }
    }

    _effectiveConfig = {
      requestedSession: effectiveSession,
      requestedBlockMinutes: effectiveBlockMinutes,
      session: resolvedSession,
      blockMinutes: resolvedBlockMinutes,
      blockInterval: resolvedBlockInterval,
      autoAdapted,
      notice: result.compatibility?.compatible === false
        ? (result.compatibility.message || '')
        : readabilityNotice,
    };

    _lastResult = result;
    _primitive.setCalcMeta({
      sourceBars: safeBars,
      rowSizeMode: effectiveRowSizeMode,
      blockMinutes: resolvedBlockMinutes,
      tickSize: effectiveTickSize,
      valueAreaPct: effectiveValueAreaPct,
      ibPeriods: effectiveIbPeriods,
      customStartTime: effectiveCustomStartTime,
      customEndTime: effectiveCustomEndTime,
      rthOnly: effectiveRthOnly,
      exchangeTimezone: effectiveExchangeTimezone,
      autoSession: allowPrimitiveAutoSession,
      explicitSession: !allowPrimitiveAutoSession,
      resolvedInCompute: wantsAutoSession || wantsAutoBlock,
      onLegacyAdapt: (adapted, effSession, effBlockMinutes) => {
        _lastResult = adapted;
        _effectiveConfig = {
          requestedSession: effectiveSession,
          requestedBlockMinutes: effectiveBlockMinutes,
          session: effSession,
          blockMinutes: effBlockMinutes,
          blockInterval: normalizeBlockInterval(effBlockMinutes),
          autoAdapted: true,
          notice: `자동 조절: ${effSession}/${formatBlockShortLabel(effBlockMinutes)}`,
        };
      },
    });
    _primitive.setData(result);
    return result;
  }

  function setSessionMode(mode) {
    _sessionMode = normalizeSessionMode(mode);
    _primitive.setOptions({ sessionMode: _sessionMode });
    return _sessionMode;
  }

  function setEnabled(nextEnabled) {
    _enabled = Boolean(nextEnabled);
    return _enabled;
  }

  function clear() {
    _lastResult = null;
    _effectiveConfig = null;
    _primitive.setCalcMeta(null);
    _primitive.setData(null);
  }

  function setOptions(patch = {}) {
    if (patch.sessionMode !== undefined) _sessionMode = normalizeSessionMode(patch.sessionMode);
    if (patch.rowTicks !== undefined) {
      _rowTicks = patch.rowTicks;
      _hasExplicitRowTicks = true;
    }
    if (patch.rowCount !== undefined) _rowCount = patch.rowCount;
    if (patch.rowSizeMode !== undefined) {
      _rowSizeMode = normalizeRowSizeMode(patch.rowSizeMode);
      _hasExplicitRowSizeMode = true;
    }
    if (patch.rowSize !== undefined) _rowSize = patch.rowSize;
    if (patch.blockMinutes !== undefined) {
      _blockMinutes = patch.blockMinutes;
      if (!isAutoBlockValue(patch.blockMinutes)) _userSetConcrete = true;
    }
    if (patch.tickSize !== undefined) _tickSize = patch.tickSize;
    if (patch.session !== undefined) {
      _session = normalizeSessionInterval(patch.session);
      _hasExplicitSession = true;
      if (_session !== 'auto') _userSetConcrete = true;
    }
    if (patch.autoSession !== undefined) {
      _explicitAutoSession = Boolean(patch.autoSession);
    }
    if (patch.valueAreaPct !== undefined) _valueAreaPct = patch.valueAreaPct;
    if (patch.ibPeriods !== undefined) _ibPeriods = patch.ibPeriods;
    if (patch.customStartTime !== undefined) _customStartTime = patch.customStartTime;
    if (patch.customEndTime !== undefined) _customEndTime = patch.customEndTime;
    if (patch.rthOnly !== undefined) _rthOnly = Boolean(patch.rthOnly);
    if (patch.exchangeTimezone !== undefined) _exchangeTimezone = patch.exchangeTimezone;
    if (patch.enabled !== undefined) _enabled = Boolean(patch.enabled);

    const primitivePatch = extractPrimitivePatch(patch);
    if (patch.sessionMode !== undefined) primitivePatch.sessionMode = _sessionMode;
    if (patch.session !== undefined) primitivePatch.sessionInterval = _session;
    if (patch.exchangeTimezone !== undefined) primitivePatch.exchangeTimezone = _exchangeTimezone;

    if (Object.keys(primitivePatch).length > 0) {
      _primitive.setOptions(primitivePatch);
    }
    if (patch.primitiveOptions) {
      _primitive.setOptions(patch.primitiveOptions);
    }
  }

  function getPrimitive() {
    return _primitive;
  }

  function getResult() {
    return _lastResult;
  }

  function getSessionCount() {
    return _lastResult?.sessions?.length ?? 0;
  }

  function getTableHeight() {
    if (!_enabled) return 0;
    return _primitive.getTableHeight();
  }

  function getState() {
    return {
      enabled: _enabled,
      sessions: getSessionCount(),
      sessionMode: _sessionMode,
    };
  }

  function getCompatibility() {
    return _lastResult?.compatibility ?? null;
  }

  function getEffectiveConfig() {
    return _effectiveConfig ? { ..._effectiveConfig } : null;
  }

  return {
    primitive: _primitive,
    compute,
    setSessionMode,
    setEnabled,
    clear,
    setOptions,
    getPrimitive,
    getResult,
    getSessionCount,
    getTableHeight,
    getState,
    getCompatibility,
    getEffectiveConfig,
  };
}

export {
  checkTpoTimeframeCompatibility,
  drawTpoTooltip,
  drawTpoNoticeBanner,
  computeMarketProfile,
  MarketProfile,
  rowTicksFor,
  tpoLetter,
  nakedLevels,
  DEFAULT_MARKET_PROFILE_OPTIONS,
  DEFAULT_MARKET_PROFILE_PRIMITIVE_OPTIONS,
};
