export const TPO_TABLE_ROWS = Object.freeze([
  Object.freeze({ key: 'vaRange', label: 'VA 레인지', kind: 'price' }),
  Object.freeze({ key: 'vah', label: 'VAH', kind: 'price' }),
  Object.freeze({ key: 'val', label: 'VAL', kind: 'price' }),
  Object.freeze({ key: 'poc', label: 'POC', kind: 'price' }),
  Object.freeze({ key: 'tpoAbovePoc', label: 'POC 위 TPO', kind: 'count' }),
  Object.freeze({ key: 'tpoBelowPoc', label: 'POC 아래 TPO', kind: 'count' }),
  Object.freeze({ key: 'rotationFactor', label: '로테이션 팩터', kind: 'signed' }),
]);

export const ALL_TPO_TABLE_ROWS = Object.freeze([
  ...TPO_TABLE_ROWS,
  Object.freeze({ key: 'volume', label: '거래량', kind: 'compact' }),
  Object.freeze({ key: 'hlRange', label: '고저 폭', kind: 'price' }),
  Object.freeze({ key: 'totalTpo', label: '전체 TPO', kind: 'count' }),
  Object.freeze({ key: 'ibHigh', label: 'IB 고가', kind: 'price' }),
  Object.freeze({ key: 'ibLow', label: 'IB 저가', kind: 'price' }),
  Object.freeze({ key: 'ibRange', label: 'IB 폭', kind: 'price' }),
]);

export const DEFAULT_TPO_TABLE_ROW_KEYS = Object.freeze(TPO_TABLE_ROWS.map((row) => row.key));

export const DEFAULT_TPO_TABLE_OPTIONS = Object.freeze({
  labelPosition: 'right',
  labelColumnWidth: 96,
  rowHeight: 18,
  sessionRowHeight: 18,
  paddingTop: 2,
  paddingBottom: 4,
  footprintBottomOffset: 0,
  bottomOffset: 0,
  minColWidth: 22,
  compactColWidth: 56,
  fontSize: 11,
  labelFontSize: 11,
  sessionFontSize: 11,
  fontFamily: "Inter, 'Malgun Gothic', system-ui, sans-serif",
  sessionMode: 'utc',
  theme: 'dark',
  tableRows: DEFAULT_TPO_TABLE_ROW_KEYS,
});

const THEMES = Object.freeze({
  dark: Object.freeze({
    background: 'rgba(19, 23, 34, 0.96)',
    labelBackground: 'rgba(24, 28, 39, 0.98)',
    border: '#2a2e39',
    rowDivider: 'rgba(42, 46, 57, 0.65)',
    colDivider: 'rgba(42, 46, 57, 0.55)',
    text: '#d1d4dc',
    labelText: '#9598a1',
    sessionText: '#787b86',
    positive: '#26a69a',
    negative: '#f23645',
  }),
  light: Object.freeze({
    background: 'rgba(255, 255, 255, 0.96)',
    labelBackground: 'rgba(248, 250, 252, 0.98)',
    border: '#d6dce5',
    rowDivider: 'rgba(214, 220, 229, 0.6)',
    colDivider: 'rgba(214, 220, 229, 0.75)',
    text: '#131722',
    labelText: '#434651',
    sessionText: '#787b86',
    positive: '#089981',
    negative: '#f23645',
  }),
});

/**
 * Determine decimal places from tickSize (or sample price if tickSize is absent).
 * @param {number} [tickSize]
 * @param {number} [samplePrice]
 * @returns {number}
 */
export function resolvePriceDecimals(tickSize, samplePrice) {
  if (Number.isFinite(tickSize) && tickSize > 0) {
    const str = tickSize.toExponential();
    const match = str.match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/i);
    if (match) {
      const mantissa = match[1].replace(/\.?0+$/, '');
      const fracLen = mantissa.includes('.') ? mantissa.split('.')[1].length : 0;
      const exp = Number(match[2]);
      return Math.max(0, Math.min(8, fracLen - exp));
    }
  }
  if (Number.isFinite(samplePrice)) {
    const abs = Math.abs(samplePrice);
    if (abs >= 1000) return 1;
    if (abs >= 10) return 2;
    if (abs >= 1) return 3;
    return 4;
  }
  return 1;
}

/**
 * Format compact number (e.g., 1200 -> 1.2K, 67800 -> 67.8K).
 * @param {number} value
 * @returns {string}
 */
export function formatCompactNumber(value) {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return `${sign}${Math.round(abs * 10) / 10}`;
}

/**
 * Format price for TPO summary table cell.
 * @param {number} value
 * @param {{ tickSize?: number, decimals?: number, compact?: boolean }} [opts]
 * @returns {string}
 */
export function formatTpoPrice(value, opts = {}) {
  if (!Number.isFinite(value)) return '—';
  if (opts.compact) {
    return formatCompactNumber(value);
  }
  const decimals = Number.isInteger(opts.decimals)
    ? Math.max(0, Math.min(8, opts.decimals))
    : resolvePriceDecimals(opts.tickSize, value);
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * Format TPO count for table cell.
 * @param {number} value
 * @param {{ compact?: boolean }} [opts]
 * @returns {string}
 */
export function formatTpoCount(value, opts = {}) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  if (opts.compact && Math.abs(rounded) >= 1000) {
    return formatCompactNumber(rounded);
  }
  return rounded.toLocaleString('en-US');
}

/**
 * Compute Rotation Factor from a session's ordered periodDetail array.
 * Each consecutive period pair compares high and low:
 * +1 if higher, -1 if lower, 0 if equal.
 * @param {Array<{ high: number, low: number }>} [periodDetail]
 * @returns {number}
 */
export function computeRotationFactor(periodDetail) {
  if (!Array.isArray(periodDetail) || periodDetail.length < 2) return 0;
  let rf = 0;
  for (let i = 1; i < periodDetail.length; i++) {
    const prev = periodDetail[i - 1];
    const curr = periodDetail[i];
    if (!prev || !curr) continue;
    if (Number.isFinite(curr.high) && Number.isFinite(prev.high)) {
      if (curr.high > prev.high) rf += 1;
      else if (curr.high < prev.high) rf -= 1;
    }
    if (Number.isFinite(curr.low) && Number.isFinite(prev.low)) {
      if (curr.low > prev.low) rf += 1;
      else if (curr.low < prev.low) rf -= 1;
    }
  }
  return rf;
}

/**
 * Format session bottom label (e.g. '11/27 12:00' for intraday or '27' for daily).
 * @param {object} session
 * @param {{ sessionMode?: 'utc'|'kst', timezone?: string, timeframe?: string }} [opts]
 * @returns {string}
 */
const sessionLabelDtfCache = new Map();

function getSessionLabelFormatter(timeZone) {
  let dtf = sessionLabelDtfCache.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    sessionLabelDtfCache.set(timeZone, dtf);
  }
  return dtf;
}

export function formatSessionLabel(session, opts = {}) {
  if (!session) return '';
  if (typeof session.sessionLabel === 'string' && session.sessionLabel.length > 0) {
    return session.sessionLabel;
  }
  const ts = Number.isFinite(session.startTime) ? session.startTime : session.time;
  if (!Number.isFinite(ts)) {
    return typeof session.label === 'string' ? session.label : '';
  }

  const timeZone = opts.timezone
    || (opts.sessionMode === 'kst'
      ? 'Asia/Seoul'
      : (opts.sessionMode === 'exchange' ? (opts.exchangeTimezone || 'UTC') : 'UTC'));
  const date = new Date(ts * 1000);
  const parts = getSessionLabelFormatter(timeZone).formatToParts(date);

  const map = Object.create(null);
  for (const part of parts) {
    map[part.type] = part.value;
  }

  const tf = String(opts.timeframe ?? '').trim().toLowerCase();
  const isDailyOrHigher = tf === '1d' || tf === 'd' || tf === 'day' || tf === '1w' || tf === 'w' || tf === 'week' || tf === '1m' || tf === 'month';
  if (isDailyOrHigher) {
    return String(Number(map.day));
  }

  const month = Number(map.month);
  const day = Number(map.day);
  return `${month}/${day} ${map.hour}:${map.minute}`;
}

/**
 * Extract the 7 summary metrics + session label from a MarketProfileSessionResult.
 * @param {object} session
 * @param {{ sessionMode?: 'utc'|'kst', timezone?: string, timeframe?: string }} [opts]
 */
export function extractTpoSessionMetrics(session, opts = {}) {
  if (!session || typeof session !== 'object') {
    return {
      vaRange: Number.NaN,
      vah: Number.NaN,
      val: Number.NaN,
      poc: Number.NaN,
      tpoAbovePoc: 0,
      tpoBelowPoc: 0,
      rotationFactor: 0,
      volume: 0,
      hlRange: Number.NaN,
      totalTpo: Number.NaN,
      ibHigh: Number.NaN,
      ibLow: Number.NaN,
      ibRange: Number.NaN,
      sessionLabel: '',
      startTime: Number.NaN,
      endTime: Number.NaN,
    };
  }

  const vah = Number(session.vah);
  const val = Number(session.val);
  const poc = Number(session.poc);
  const vaRange = Number.isFinite(session.vaRange)
    ? session.vaRange
    : (Number.isFinite(vah) && Number.isFinite(val) ? Math.abs(vah - val) : Number.NaN);

  let tpoAbovePoc = Number.isFinite(session.tpoAbovePoc) ? session.tpoAbovePoc : 0;
  let tpoBelowPoc = Number.isFinite(session.tpoBelowPoc) ? session.tpoBelowPoc : 0;

  if (!Number.isFinite(session.tpoAbovePoc) || !Number.isFinite(session.tpoBelowPoc)) {
    let above = 0;
    let below = 0;
    const levels = Array.isArray(session.levels) ? session.levels : [];
    for (const lvl of levels) {
      if (!lvl || !Number.isFinite(lvl.price)) continue;
      const count = Number.isFinite(lvl.count) ? lvl.count : 0;
      if (Number.isFinite(poc)) {
        if (lvl.price > poc) above += count;
        else if (lvl.price < poc) below += count;
      }
    }
    if (!Number.isFinite(session.tpoAbovePoc)) tpoAbovePoc = above;
    if (!Number.isFinite(session.tpoBelowPoc)) tpoBelowPoc = below;
  }

  const rotationFactor = Number.isFinite(session.rotationFactor)
    ? session.rotationFactor
    : computeRotationFactor(session.periodDetail);
  const volume = Number.isFinite(session.volume) ? session.volume : 0;

  const hlRange = Number.isFinite(session.hlRange)
    ? session.hlRange
    : (Number.isFinite(session.high) && Number.isFinite(session.low)
        ? Math.abs(session.high - session.low)
        : Number.NaN);

  let totalTpo = Number.NaN;
  if (Number.isFinite(session.totalTpo)) {
    totalTpo = session.totalTpo;
  } else if (Array.isArray(session.levels) && session.levels.length > 0) {
    totalTpo = session.levels.reduce(
      (sum, lvl) => sum + (Number.isFinite(lvl?.count) ? lvl.count : 0),
      0,
    );
  } else if (Array.isArray(session.rows) && session.rows.length > 0) {
    totalTpo = session.rows.reduce(
      (sum, row) => sum + (Number.isFinite(row?.count) ? row.count : 0),
      0,
    );
  }

  const ibHigh = Number.isFinite(session.ibHigh)
    ? session.ibHigh
    : (Number.isFinite(session.initialBalance?.high) ? session.initialBalance.high : Number.NaN);
  const ibLow = Number.isFinite(session.ibLow)
    ? session.ibLow
    : (Number.isFinite(session.initialBalance?.low) ? session.initialBalance.low : Number.NaN);
  const ibRange = Number.isFinite(session.ibRange)
    ? session.ibRange
    : (Number.isFinite(ibHigh) && Number.isFinite(ibLow)
        ? Math.abs(ibHigh - ibLow)
        : Number.NaN);

  return {
    vaRange,
    vah,
    val,
    poc,
    tpoAbovePoc,
    tpoBelowPoc,
    rotationFactor,
    volume,
    hlRange,
    totalTpo,
    ibHigh,
    ibLow,
    ibRange,
    sessionLabel: formatSessionLabel(session, opts),
    startTime: session.startTime,
    endTime: session.endTime,
  };
}

function resolveSessionXRange(session, index, params) {
  const boxes = Array.isArray(params.sessionBoxes) ? params.sessionBoxes : null;
  const box = boxes?.[index];
  if (box) {
    const startX = box.startX ?? box.x1 ?? box.left;
    const endX = box.endX ?? box.x2 ?? box.right;
    if (Number.isFinite(startX) && Number.isFinite(endX)) {
      return { startX: Math.min(startX, endX), endX: Math.max(startX, endX) };
    }
  }

  if (Number.isFinite(session?.startX) && Number.isFinite(session?.endX)) {
    return {
      startX: Math.min(session.startX, session.endX),
      endX: Math.max(session.startX, session.endX),
    };
  }

  if (Number.isFinite(session?.x) && Number.isFinite(session?.width)) {
    return { startX: session.x, endX: session.x + Math.max(0, session.width) };
  }

  if (typeof params.timeToCoordinate === 'function') {
    let x1 = Number.isFinite(session?.startTime) ? params.timeToCoordinate(session.startTime) : null;
    if (!Number.isFinite(x1) && Number.isFinite(session?.firstBarTime)) {
      x1 = params.timeToCoordinate(session.firstBarTime);
    }
    let x2 = Number.isFinite(session?.endTime) ? params.timeToCoordinate(session.endTime) : null;
    if (!Number.isFinite(x2) && Number.isFinite(session?.lastBarTime)) {
      x2 = params.timeToCoordinate(session.lastBarTime);
    }
    const fallbackW = Number.isFinite(params.fallbackColWidth) ? params.fallbackColWidth : 64;
    if (Number.isFinite(x1) && Number.isFinite(x2)) {
      const minW = Number.isFinite(params.minSingleBarWidth) ? params.minSingleBarWidth : 28;
      if (Math.abs(x2 - x1) < 1) {
        const half = minW / 2;
        return { startX: x1 - half, endX: x1 + half };
      }
      return { startX: Math.min(x1, x2), endX: Math.max(x1, x2) };
    }
    if (Number.isFinite(x1)) {
      const endX = Number.isFinite(params.dataRight) && x1 < params.dataRight
        ? Math.max(params.dataRight, x1 + fallbackW)
        : x1 + fallbackW;
      return { startX: x1, endX };
    }
    if (Number.isFinite(x2)) {
      const startX = Number.isFinite(params.dataLeft) && x2 > params.dataLeft
        ? Math.min(params.dataLeft, x2 - fallbackW)
        : x2 - fallbackW;
      return { startX, endX: x2 };
    }
  }

  return null;
}

function resolveActiveTpoTableRows(tableRows) {
  if (!Array.isArray(tableRows)) {
    return TPO_TABLE_ROWS;
  }
  const allowed = new Set(tableRows);
  return ALL_TPO_TABLE_ROWS.filter((row) => allowed.has(row.key));
}

function formatCellValue(row, metrics, opts) {
  const val = metrics[row.key];
  if (row.kind === 'price') {
    return formatTpoPrice(val, opts);
  }
  if (row.kind === 'count') {
    return formatTpoCount(val, opts);
  }
  if (row.kind === 'compact') {
    return formatCompactNumber(val);
  }
  if (row.kind === 'signed') {
    if (!Number.isFinite(val)) return '—';
    return String(Math.round(val));
  }
  return String(val ?? '—');
}

/**
 * Pure Canvas renderer for the TPO bottom summary table.
 * Supports stacking above the footprint bottom table via `footprintBottomOffset`.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} params
 * @returns {{ topY: number, bottomY: number, totalHeight: number, visibleColumns: number, rowCount: number }}
 */
export function drawTpoSummaryTable(ctx, params = {}) {
  const opts = { ...DEFAULT_TPO_TABLE_OPTIONS, ...params };
  const width = Number(opts.width ?? ctx?.canvas?.width ?? 0);
  const height = Number(opts.height ?? ctx?.canvas?.height ?? 0);
  const activeRows = resolveActiveTpoTableRows(opts.tableRows);
  const rowCount = activeRows.length;
  const totalHeight = opts.paddingTop + rowCount * opts.rowHeight + opts.sessionRowHeight + opts.paddingBottom;
  const effectiveBottomOffset = Math.max(0, Number(opts.footprintBottomOffset || 0) + Number(opts.bottomOffset || 0));
  const bottomY = Math.max(totalHeight, height) - effectiveBottomOffset;
  const topY = bottomY - totalHeight;

  if (!ctx || width <= 0 || height <= 0) {
    return { topY, bottomY, totalHeight, visibleColumns: 0, rowCount };
  }

  const palette = typeof opts.colors === 'object' && opts.colors
    ? { ...THEMES[opts.theme === 'light' ? 'light' : 'dark'], ...opts.colors }
    : THEMES[opts.theme === 'light' ? 'light' : 'dark'];

  const labelColWidth = Math.max(64, Math.min(width * 0.4, Number(opts.labelColumnWidth) || 96));
  const isRightLabel = opts.labelPosition !== 'left';
  const labelLeft = isRightLabel ? width - labelColWidth : 0;
  const dataLeft = isRightLabel ? 0 : labelColWidth;
  const dataRight = isRightLabel ? labelLeft : width;
  const dataWidth = Math.max(0, dataRight - dataLeft);

  const sessions = Array.isArray(opts.sessions)
    ? opts.sessions
    : (Array.isArray(opts.result?.sessions) ? opts.result.sessions : []);
  const tickSize = opts.tickSize ?? opts.result?.options?.tickSize;

  ctx.save();

  // Table background
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, topY, width, totalHeight);

  // Top border line
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, topY + 0.5);
  ctx.lineTo(width, topY + 0.5);
  ctx.stroke();

  // Session row divider line
  const sessionRowY = topY + opts.paddingTop + rowCount * opts.rowHeight;
  ctx.strokeStyle = palette.rowDivider;
  ctx.beginPath();
  ctx.moveTo(0, sessionRowY + 0.5);
  ctx.lineTo(width, sessionRowY + 0.5);
  ctx.stroke();

  // Data area columns (clipped so text never bleeds into fixed label column)
  let visibleColumns = 0;
  let expandedSingleSession = false;
  if (dataWidth > 0 && sessions.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(dataLeft, topY, dataWidth, totalHeight);
    ctx.clip();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const visibleEntries = [];
    let lastDrawnRight = -Infinity;

    const measureColText = (text, fontSize) => {
      const s = String(text ?? '');
      if (typeof ctx.measureText === 'function') {
        ctx.font = `${fontSize}px ${opts.fontFamily}`;
        const w = ctx.measureText(s)?.width;
        if (Number.isFinite(w) && w > 0) return w;
      }
      return s.length * (fontSize * 0.58);
    };

    const isInProgressSession = (session, index) => {
      if (!session || index !== sessions.length - 1) return false;
      if (session.inProgress === true || session.isDeveloping === true) return true;
      return Number.isFinite(session.lastBarTime)
        && Number.isFinite(session.endTime)
        && session.lastBarTime < session.endTime;
    };

    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i];
      const range = resolveSessionXRange(session, i, { ...opts, dataLeft, dataRight });
      if (!range) continue;

      const activeRightOccluded = isRightLabel
        && isInProgressSession(session, i)
        && range.startX < width - 2
        && range.endX > dataRight;

      let visStart = Math.max(dataLeft, range.startX);
      let visEnd = Math.min(dataRight, range.endX);
      let visWidth = visEnd - visStart;

      if (activeRightOccluded) {
        visEnd = dataRight;
        visStart = Math.max(dataLeft, Math.min(range.startX, dataRight - opts.minColWidth));
        visWidth = Math.max(0, visEnd - visStart);
        if (visWidth < opts.minColWidth) continue;
      } else {
        if (visEnd <= dataLeft || visStart >= dataRight) continue;
        if (visWidth < opts.minColWidth) continue;
      }

      const isEdgeClipped = activeRightOccluded
        ? range.startX < dataLeft - 1
        : (range.startX < dataLeft - 1 || range.endX > dataRight + 1);
      const centerX = (visStart + visEnd) / 2;
      if (!activeRightOccluded && centerX - opts.minColWidth / 2 < lastDrawnRight) continue;

      visibleEntries.push({
        session,
        rawStartX: range.startX,
        rawEndX: range.endX,
        visStart,
        visEnd,
        visWidth,
        centerX,
        isEdgeClipped,
        activeRightOccluded,
      });
      lastDrawnRight = centerX + opts.minColWidth / 2;
    }

    const canExpandSingle = opts.expandSingleSession !== false
      && visibleEntries.length === 1
      && visibleEntries[0].visWidth >= 480
      && rowCount > 0;

    if (canExpandSingle) {
      expandedSingleSession = true;
      const entry = visibleEntries[0];
      const { session, visStart, visEnd, visWidth } = entry;
      const metrics = extractTpoSessionMetrics(session, {
        sessionMode: opts.sessionMode,
        timezone: opts.timezone,
        exchangeTimezone: opts.exchangeTimezone,
        timeframe: opts.timeframe,
      });

      const primaryColW = Math.min(180, Math.max(120, visWidth * 0.24));
      const primaryX1 = isRightLabel ? (visEnd - primaryColW) : visStart;
      const primaryCenterX = primaryX1 + primaryColW / 2;

      // Primary column (adjacent to the fixed row-label column)
      ctx.font = `${opts.fontSize}px ${opts.fontFamily}`;
      ctx.textAlign = 'center';
      for (let r = 0; r < rowCount; r++) {
        const row = activeRows[r];
        const rowY = topY + opts.paddingTop + r * opts.rowHeight + opts.rowHeight / 2;
        const text = formatCellValue(row, metrics, {
          tickSize,
          decimals: opts.decimals,
          compact: false,
        });
        if (row.key === 'rotationFactor' && Number.isFinite(metrics.rotationFactor) && metrics.rotationFactor !== 0) {
          ctx.fillStyle = metrics.rotationFactor > 0 ? palette.positive : palette.negative;
        } else {
          ctx.fillStyle = palette.text;
        }
        ctx.fillText(text, primaryCenterX, rowY);
      }
      if (metrics.sessionLabel) {
        ctx.font = `${opts.sessionFontSize}px ${opts.fontFamily}`;
        ctx.fillStyle = palette.sessionText;
        ctx.fillText(metrics.sessionLabel, primaryCenterX, sessionRowY + opts.sessionRowHeight / 2);
      }

      // Supplementary structured columns for wide single-session view (e.g., 1m chart + 4h session)
      const extraStart = isRightLabel ? visStart : (visStart + primaryColW);
      const extraEnd = isRightLabel ? primaryX1 : visEnd;
      const extraW = extraEnd - extraStart;

      const midVal = Number.isFinite(session.high) && Number.isFinite(session.low)
        ? (session.high + session.low) / 2
        : Number.NaN;
      const periodsArr = Array.isArray(session.periods)
        ? session.periods
        : (Array.isArray(session.periodDetail) ? session.periodDetail : []);
      const periodRangeText = periodsArr.length > 0
        ? `${periodsArr.length} (${periodsArr[0].letter ?? 'A'}~${periodsArr[periodsArr.length - 1].letter ?? ''})`
        : '—';
      const interiorSpCount = Array.isArray(session.singlePrints)
        ? session.singlePrints.filter((sp) => sp && sp.isTail !== true).length
        : (Array.isArray(session.levels)
            ? session.levels.filter((lv) => lv && lv.isSinglePrint && lv.isTail !== true).length
            : 0);

      const rangePanelRows = [
        ['세션 고가', formatTpoPrice(session.high, { tickSize, decimals: opts.decimals })],
        ['세션 저가', formatTpoPrice(session.low, { tickSize, decimals: opts.decimals })],
        ['고저 폭', formatTpoPrice(metrics.hlRange, { tickSize, decimals: opts.decimals })],
        ['미드(Mid)', formatTpoPrice(midVal, { tickSize, decimals: opts.decimals })],
        ['IB 고가', formatTpoPrice(metrics.ibHigh, { tickSize, decimals: opts.decimals })],
        ['IB 저가', formatTpoPrice(metrics.ibLow, { tickSize, decimals: opts.decimals })],
        ['IB 폭', formatTpoPrice(metrics.ibRange, { tickSize, decimals: opts.decimals })],
      ];

      const structurePanelRows = [
        ['전체 TPO', formatTpoCount(metrics.totalTpo)],
        ['거래량', formatCompactNumber(metrics.volume)],
        ['블록 구간', periodRangeText],
        ['싱글 프린트', `${interiorSpCount}개`],
        ['Poor High', session.poorHigh ? '감지' : '—'],
        ['Poor Low', session.poorLow ? '감지' : '—'],
        ['미테스트 POC', session.nakedPoc?.isNaked ? '유지' : '—'],
      ];

      const panels = extraW >= 360
        ? [
            { title: '세션 범위 · IB', rows: rangePanelRows },
            { title: '프로필 구조', rows: structurePanelRows },
          ]
        : [
            { title: '세션 범위 · IB', rows: rangePanelRows },
          ];

      const panelW = extraW / panels.length;
      const dividerColor = palette.colDivider || palette.rowDivider;

      // Vertical separator before primary column
      ctx.strokeStyle = dividerColor;
      ctx.lineWidth = 1;
      const primarySepX = isRightLabel ? Math.round(primaryX1) + 0.5 : Math.round(visStart + primaryColW) + 0.5;
      ctx.beginPath();
      ctx.moveTo(primarySepX, topY + 2);
      ctx.lineTo(primarySepX, bottomY - 2);
      ctx.stroke();

      for (let p = 0; p < panels.length; p++) {
        const panel = panels[p];
        const px1 = extraStart + p * panelW;
        const px2 = px1 + panelW;
        const padX = Math.min(24, Math.max(10, panelW * 0.08));

        if (p > 0) {
          ctx.strokeStyle = dividerColor;
          ctx.beginPath();
          ctx.moveTo(Math.round(px1) + 0.5, topY + 2);
          ctx.lineTo(Math.round(px1) + 0.5, bottomY - 2);
          ctx.stroke();
        }

        const displayRows = Math.min(rowCount, panel.rows.length);
        for (let r = 0; r < displayRows; r++) {
          const [k, v] = panel.rows[r];
          const rowY = topY + opts.paddingTop + r * opts.rowHeight + opts.rowHeight / 2;
          ctx.font = `${opts.labelFontSize}px ${opts.fontFamily}`;
          ctx.textAlign = 'left';
          ctx.fillStyle = palette.labelText;
          ctx.fillText(k, px1 + padX, rowY);

          ctx.font = `${opts.fontSize}px ${opts.fontFamily}`;
          ctx.textAlign = 'right';
          ctx.fillStyle = palette.text;
          ctx.fillText(v, px2 - padX, rowY);
        }

        ctx.font = `${opts.sessionFontSize}px ${opts.fontFamily}`;
        ctx.textAlign = 'center';
        ctx.fillStyle = palette.sessionText;
        ctx.fillText(panel.title, (px1 + px2) / 2, sessionRowY + opts.sessionRowHeight / 2);
      }

      visibleColumns = 1;
    } else {
      let prevTextRight = dataLeft - 2;
      let prevSessionLabelRight = dataLeft - 2;
      const dividerColor = palette.colDivider || palette.rowDivider;
      for (let idx = 0; idx < visibleEntries.length; idx++) {
        const { session, rawStartX, visStart, visEnd, visWidth, centerX, isEdgeClipped, activeRightOccluded } = visibleEntries[idx];
        let compact = visWidth < opts.compactColWidth;
        let cellFontSize = visWidth < 34
          ? Math.min(opts.fontSize, 9)
          : (visWidth < 48 ? Math.min(opts.fontSize, 9.5) : opts.fontSize);
        const sessFontSize = visWidth < 34
          ? Math.min(opts.sessionFontSize, 8.5)
          : (visWidth < 48 ? Math.min(opts.sessionFontSize, 9.5) : opts.sessionFontSize);
        const metrics = extractTpoSessionMetrics(session, {
          sessionMode: opts.sessionMode,
          timezone: opts.timezone,
          exchangeTimezone: opts.exchangeTimezone,
          timeframe: opts.timeframe,
        });

        let formattedTexts = activeRows.map((row) => formatCellValue(row, metrics, {
          tickSize,
          decimals: opts.decimals,
          compact,
        }));
        let maxTextW = 0;
        for (let r = 0; r < formattedTexts.length; r++) {
          const w = measureColText(formattedTexts[r], cellFontSize);
          if (w > maxTextW) maxTextW = w;
        }
        // If text overflows the visible column width, try compact + smaller font
        if (maxTextW + 4 > visWidth && !compact) {
          compact = true;
          cellFontSize = Math.min(cellFontSize, 9.5);
          formattedTexts = activeRows.map((row) => formatCellValue(row, metrics, {
            tickSize,
            decimals: opts.decimals,
            compact: true,
          }));
          maxTextW = 0;
          for (let r = 0; r < formattedTexts.length; r++) {
            const w = measureColText(formattedTexts[r], cellFontSize);
            if (w > maxTextW) maxTextW = w;
          }
        }

        const halfW = maxTextW / 2;
        // Skip partially clipped edge columns when even compact text would be chopped off
        if (isEdgeClipped && (visWidth < maxTextW + 4 || centerX - halfW < dataLeft + 2 || centerX + halfW > dataRight - 2)) {
          continue;
        }
        // Keep drawn columns cleanly separated so numbers never collide
        const preferredX = activeRightOccluded ? (dataRight - halfW - 2) : centerX;
        const drawX = Math.max(dataLeft + halfW + 2, Math.min(dataRight - halfW - 2, preferredX));
        if (drawX - halfW < prevTextRight + 3) {
          continue;
        }

        // Subtle vertical session separator aligned with profile boundary above
        if (Number.isFinite(rawStartX) && rawStartX > dataLeft + 2 && rawStartX < dataRight - 2) {
          ctx.save();
          ctx.strokeStyle = dividerColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          const divX = Math.round(rawStartX) + 0.5;
          ctx.moveTo(divX, topY + 2);
          ctx.lineTo(divX, bottomY - 2);
          ctx.stroke();
          ctx.restore();
        }

        ctx.font = `${cellFontSize}px ${opts.fontFamily}`;
        for (let r = 0; r < rowCount; r++) {
          const row = activeRows[r];
          const rowY = topY + opts.paddingTop + r * opts.rowHeight + opts.rowHeight / 2;
          const text = formattedTexts[r];

          if (row.key === 'rotationFactor' && Number.isFinite(metrics.rotationFactor) && metrics.rotationFactor !== 0) {
            ctx.fillStyle = metrics.rotationFactor > 0 ? palette.positive : palette.negative;
          } else {
            ctx.fillStyle = palette.text;
          }
          ctx.fillText(text, drawX, rowY);
        }

        if (metrics.sessionLabel) {
          let sessionLabel = metrics.sessionLabel;
          const sessW = measureColText(sessionLabel, sessFontSize);
          if (visWidth < 52 || sessW + 4 > visWidth) {
            const timeMatch = sessionLabel.match(/^\d{1,2}\/\d{1,2}\s+(\d{2}:\d{2})$/);
            if (timeMatch) {
              sessionLabel = timeMatch[1];
            }
          }
          const finalSessW = measureColText(sessionLabel, sessFontSize);
          const sessHalfW = finalSessW / 2;
          if (drawX - sessHalfW >= Math.max(dataLeft + 2, prevSessionLabelRight + 3) && drawX + sessHalfW <= dataRight - 2) {
            ctx.font = `${sessFontSize}px ${opts.fontFamily}`;
            ctx.fillStyle = palette.sessionText;
            ctx.fillText(sessionLabel, drawX, sessionRowY + opts.sessionRowHeight / 2);
            prevSessionLabelRight = drawX + sessHalfW;
          }
        }

        prevTextRight = Math.max(prevTextRight, drawX + halfW);
        visibleColumns += 1;
      }
    }

    ctx.restore();
  }

  // Fixed label column (right or left)
  ctx.fillStyle = palette.labelBackground;
  ctx.fillRect(labelLeft, topY + 1, labelColWidth, totalHeight - 1);

  ctx.strokeStyle = palette.border;
  ctx.beginPath();
  const sepX = isRightLabel ? labelLeft + 0.5 : labelColWidth - 0.5;
  ctx.moveTo(sepX, topY);
  ctx.lineTo(sepX, bottomY);
  ctx.stroke();

  const effectiveLabelFontSize = labelColWidth < 82 ? Math.min(opts.labelFontSize, 9.5) : opts.labelFontSize;
  const maxLabelW = Math.max(24, labelColWidth - 12);
  ctx.font = `${effectiveLabelFontSize}px ${opts.fontFamily}`;
  ctx.fillStyle = palette.labelText;
  ctx.textBaseline = 'middle';
  ctx.textAlign = isRightLabel ? 'left' : 'right';
  const labelTextX = isRightLabel ? labelLeft + 8 : labelColWidth - 8;

  for (let r = 0; r < rowCount; r++) {
    const rowY = topY + opts.paddingTop + r * opts.rowHeight + opts.rowHeight / 2;
    ctx.fillText(activeRows[r].label, labelTextX, rowY, maxLabelW);
  }
  if (opts.showTimezoneTag === true) {
    const tzTag = opts.sessionMode === 'kst'
      ? 'KST'
      : (opts.sessionMode === 'exchange' ? (opts.exchangeTimezone || 'UTC').split('/').pop() : 'UTC');
    ctx.font = `${opts.sessionFontSize}px ${opts.fontFamily}`;
    ctx.fillStyle = palette.sessionText;
    ctx.fillText(tzTag, labelTextX, sessionRowY + opts.sessionRowHeight / 2, maxLabelW);
  }

  ctx.restore();

  return {
    topY,
    bottomY,
    totalHeight,
    visibleColumns,
    rowCount,
    expandedSingleSession,
  };
}

/**
 * Chart pane primitive wrapper for rendering the TPO summary table directly
 * on the chart canvas bottom area.
 */
export class TpoSummaryTablePrimitive {
  constructor(result = null, opts = {}) {
    this._result = result;
    this._opts = { ...DEFAULT_TPO_TABLE_OPTIONS, ...opts };
    this._host = null;
  }

  attached(host) {
    this._host = host;
  }

  detached() {
    this._host = null;
  }

  zOrder() {
    return this._opts.zOrder ?? 'top';
  }

  autoscaleInfo() {
    return null;
  }

  setData(result) {
    this._result = result;
    this._host?.requestUpdate?.();
  }

  setOptions(patch = {}) {
    this._opts = { ...this._opts, ...patch };
    this._host?.requestUpdate?.();
  }

  draw(ctx, rc = {}) {
    const sessions = Array.isArray(this._result?.sessions)
      ? this._result.sessions
      : (Array.isArray(this._result) ? this._result : []);
    if (!sessions.length) return;

    const width = rc.mediaSize?.width ?? rc.width ?? ctx?.canvas?.width ?? 0;
    const height = rc.mediaSize?.height ?? rc.height ?? ctx?.canvas?.height ?? 0;
    const timeToCoordinate = typeof rc.timeToCoordinate === 'function'
      ? (t) => rc.timeToCoordinate(t)
      : this._opts.timeToCoordinate;

    drawTpoSummaryTable(ctx, {
      ...this._opts,
      sessions,
      tickSize: this._opts.tickSize ?? this._result?.options?.tickSize,
      width,
      height,
      timeToCoordinate,
    });
  }
}

export function createTpoSummaryTablePrimitive(result = null, opts = {}) {
  return new TpoSummaryTablePrimitive(result, opts);
}

/**
 * DOM auxiliary renderer for environments that overlay an HTML table at the
 * bottom of the chart container while staying x-synced with chart sessions.
 */
export function createTpoSummaryTableDom(container, initialOpts = {}) {
  let opts = { ...DEFAULT_TPO_TABLE_OPTIONS, ...initialOpts };
  const root = document.createElement('div');
  root.className = 'tpo-table';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'TPO 세션 집계표');

  const dataLayer = document.createElement('div');
  dataLayer.className = 'tpo-table__data';

  const labelCol = document.createElement('div');
  labelCol.className = 'tpo-table__labels';

  let currentRowKeysSig = null;
  function syncLabelColumn(activeRows) {
    const sig = activeRows.map((row) => row.key).join('|');
    if (sig === currentRowKeysSig) return;
    currentRowKeysSig = sig;
    labelCol.replaceChildren();
    for (const row of activeRows) {
      const cell = document.createElement('div');
      cell.className = 'tpo-table__label-cell';
      cell.textContent = row.label;
      labelCol.appendChild(cell);
    }
    const spacer = document.createElement('div');
    spacer.className = 'tpo-table__label-session-spacer';
    labelCol.appendChild(spacer);
  }

  const initialActiveRows = resolveActiveTpoTableRows(opts.tableRows);
  syncLabelColumn(initialActiveRows);
  root.style.setProperty('--tpo-row-count', String(initialActiveRows.length));

  root.appendChild(dataLayer);
  root.appendChild(labelCol);
  if (container) {
    container.appendChild(root);
  }

  function update(params = {}) {
    opts = { ...opts, ...params };
    const activeRows = resolveActiveTpoTableRows(opts.tableRows);
    syncLabelColumn(activeRows);

    const isRightLabel = opts.labelPosition !== 'left';
    root.classList.toggle('tpo-table--label-left', !isRightLabel);
    root.classList.toggle('tpo-table--light', opts.theme === 'light');

    const effectiveBottom = Math.max(0, Number(opts.footprintBottomOffset || 0) + Number(opts.bottomOffset || 0));
    root.style.bottom = `${effectiveBottom}px`;
    root.style.setProperty('--tpo-label-width', `${Number(opts.labelColumnWidth) || 96}px`);
    root.style.setProperty('--tpo-row-count', String(activeRows.length));
    root.style.setProperty('--tpo-row-height', `${Number(opts.rowHeight) || 18}px`);
    root.style.setProperty('--tpo-session-row-height', `${Number(opts.sessionRowHeight) || 20}px`);

    const sessions = Array.isArray(opts.sessions)
      ? opts.sessions
      : (Array.isArray(opts.result?.sessions) ? opts.result.sessions : []);
    const tickSize = opts.tickSize ?? opts.result?.options?.tickSize;

    dataLayer.replaceChildren();
    let lastDrawnRight = -Infinity;
    let renderedCols = 0;

    for (let i = 0; i < sessions.length; i++) {
      const session = sessions[i];
      const range = resolveSessionXRange(session, i, opts);
      if (!range) continue;

      const colWidth = range.endX - range.startX;
      if (colWidth < opts.minColWidth) continue;

      const centerX = (range.startX + range.endX) / 2;
      if (centerX - opts.minColWidth / 2 < lastDrawnRight) continue;

      const compact = colWidth < opts.compactColWidth;
      const metrics = extractTpoSessionMetrics(session, {
        sessionMode: opts.sessionMode,
        timezone: opts.timezone,
        exchangeTimezone: opts.exchangeTimezone,
        timeframe: opts.timeframe,
      });

      const col = document.createElement('div');
      col.className = 'tpo-table__col';
      col.style.left = `${range.startX}px`;
      col.style.width = `${colWidth}px`;

      for (const row of activeRows) {
        const cell = document.createElement('div');
        cell.className = 'tpo-table__cell';
        cell.textContent = formatCellValue(row, metrics, {
          tickSize,
          decimals: opts.decimals,
          compact,
        });
        if (row.key === 'rotationFactor' && Number.isFinite(metrics.rotationFactor) && metrics.rotationFactor !== 0) {
          cell.classList.add(metrics.rotationFactor > 0 ? 'is-positive' : 'is-negative');
        }
        col.appendChild(cell);
      }

      const sessionCell = document.createElement('div');
      sessionCell.className = 'tpo-table__session-cell';
      sessionCell.textContent = metrics.sessionLabel;
      col.appendChild(sessionCell);

      dataLayer.appendChild(col);
      lastDrawnRight = centerX + opts.minColWidth / 2;
      renderedCols += 1;
    }

    if (renderedCols === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'tpo-table__empty';
      emptyEl.setAttribute('role', 'status');
      emptyEl.textContent = '표시할 TPO 세션이 없습니다. 차트 범위를 넓히거나 세션 길이를 조정해 주세요.';
      dataLayer.appendChild(emptyEl);
    }
  }

  function destroy() {
    root.remove();
  }

  return {
    element: root,
    update,
    destroy,
  };
}
