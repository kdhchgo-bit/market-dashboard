import { TPO_PERIOD_COLORS } from 'openalgo-charts/profile';

export { TPO_PERIOD_COLORS };

export const DEFAULT_TPO_RENDER_OPTIONS = Object.freeze({
  periodColors: TPO_PERIOD_COLORS,
  vaAlpha: 0.95,
  outsideVaAlpha: 0.38,
  showSinglePrints: true,
  singlePrintAlpha: 0.28,
  blockWidth: 5,
  blockGap: 1,
  minBlockHeightForBlocks: 2,
  defaultSessionWidth: 80,
  showPoc: true,
  pocColor: '#f8fafc',
  pocLineWidth: 2.5,
  showValueArea: true,
  vaLineColor: 'rgba(178, 181, 190, 0.80)',
  vaLineWidth: 1,
  fillValueArea: false,
  valueAreaFillColor: 'rgba(66, 133, 244, 0.08)',
  showMid: true,
  midColor: '#f23645',
  showInitialBalance: true,
  ibColor: '#94a3b8',
  ibLineWidth: 3,
  showNakedPoc: true,
  nakedPocColor: 'rgba(235, 130, 195, 0.35)',
  nakedPocLineWidth: 2,
  showPoorHighLow: true,
  poorHighLowColor: 'rgba(245, 158, 11, 0.72)',
  poorHighLowLineWidth: 1,
  showLabels: true,
  labelFont: '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  outlineColor: 'rgba(70, 90, 120, 0.8)',
  outlineFillColor: 'rgba(70, 90, 120, 0.14)',
  displayMode: 'auto',
  splitProfile: false,
  profilePosition: 'left',
  showIbExtension: false,
  ibExtensionColor: 'rgba(130, 170, 255, 0.45)',
  extendPoc: false,
  extendVa: false,
  extendSinglePrints: false,
  singlePrintBandColor: 'rgba(235, 130, 195, 0.20)',
  singlePrintBandAlpha: null,
  autoScaleBlockWidth: true,
  autoBlockLetters: false,
});

function resolvePriceToY(params) {
  if (typeof params.priceToY === 'function') return params.priceToY;
  const ps = params.priceScale;
  if (ps && typeof ps.priceToY === 'function') return (p) => ps.priceToY(p);
  if (ps && typeof ps.priceToCoordinate === 'function') return (p) => ps.priceToCoordinate(p);
  return null;
}

function resolveTimeToX(params) {
  if (typeof params.timeToX === 'function') return params.timeToX;
  const ts = params.timeScale;
  if (ts && typeof ts.timeToX === 'function') return (t) => ts.timeToX(t);
  if (ts && typeof ts.timeToCoordinate === 'function') return (t) => ts.timeToCoordinate(t);
  return null;
}

function inferRowSize(session, fallbackRowSize) {
  if (Number.isFinite(fallbackRowSize) && fallbackRowSize > 0) return fallbackRowSize;
  const levels = session?.levels;
  if (Array.isArray(levels) && levels.length >= 2) {
    let minDiff = Infinity;
    for (let i = 1; i < levels.length; i++) {
      const diff = Math.abs(levels[i].price - levels[i - 1].price);
      if (diff > 1e-12 && diff < minDiff) minDiff = diff;
    }
    if (Number.isFinite(minDiff) && minDiff > 0) return minDiff;
  }
  if (Number.isFinite(session?.high) && Number.isFinite(session?.low) && session.high > session.low) {
    const count = Array.isArray(levels) && levels.length > 0 ? levels.length : 10;
    return (session.high - session.low) / count;
  }
  return 1;
}

/**
 * Find session indices whose POC has not been touched by any subsequent session.
 * @param {Array<object>} sessions
 * @returns {Set<number>}
 */
export function findNakedPocIndices(sessions) {
  const naked = new Set();
  if (!Array.isArray(sessions) || sessions.length === 0) return naked;
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    if (s?.nakedPoc && typeof s.nakedPoc.isNaked === 'boolean') {
      if (s.nakedPoc.isNaked) naked.add(i);
      continue;
    }
    const poc = s?.poc;
    if (!Number.isFinite(poc)) continue;
    let touched = false;
    for (let j = i + 1; j < sessions.length; j++) {
      const later = sessions[j];
      if (later && Number.isFinite(later.low) && Number.isFinite(later.high)) {
        if (later.low <= poc && poc <= later.high) {
          touched = true;
          break;
        }
      }
    }
    if (!touched) naked.add(i);
  }
  return naked;
}

function periodIndexToLetter(idx) {
  const n = idx | 0;
  if (n >= 0 && n < 26) return String.fromCharCode(65 + n);
  if (n >= 26 && n < 52) return String.fromCharCode(97 + (n - 26));
  return String.fromCharCode(65 + (((n % 26) + 26) % 26));
}

const _tpoLetterColorCache = new Map();
const _tpoLabelWidthCache = new WeakMap();

function pickLetterTextColor(bgColor, theme = 'dark', alpha = 1) {
  if (typeof bgColor === 'string') {
    const a = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
    const key = `${bgColor}|${theme}|${a}`;
    const hit = _tpoLetterColorCache.get(key);
    if (hit !== undefined) return hit;
    let out = theme === 'light' ? '#131722' : '#f8fafc';
    const hex = bgColor.trim();
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (m) {
      const bgR = theme === 'light' ? 255 : 19;
      const bgG = theme === 'light' ? 255 : 23;
      const bgB = theme === 'light' ? 255 : 34;
      const r = parseInt(m[1].slice(0, 2), 16) * a + bgR * (1 - a);
      const g = parseInt(m[1].slice(2, 4), 16) * a + bgG * (1 - a);
      const b = parseInt(m[1].slice(4, 6), 16) * a + bgB * (1 - a);
      // Perceived luminance (ITU-R BT.601) of alpha-blended block over chart background
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      out = lum >= 0.52 ? '#0b0e14' : '#f8fafc';
    }
    if (_tpoLetterColorCache.size >= 512) _tpoLetterColorCache.clear();
    _tpoLetterColorCache.set(key, out);
    return out;
  }
  return theme === 'light' ? '#131722' : '#f8fafc';
}

function resolveExtendedLineEndX(sessions, sIdx, price, explicitTestedAt, timeToX, profileLineEnd, plotW) {
  if (Number.isFinite(explicitTestedAt)) {
    const tx = timeToX(explicitTestedAt);
    if (Number.isFinite(tx)) return Math.max(profileLineEnd, tx);
  }
  for (let j = sIdx + 1; j < sessions.length; j++) {
    const later = sessions[j];
    if (later && Number.isFinite(later.low) && Number.isFinite(later.high)) {
      if (later.low - 1e-9 <= price && price <= later.high + 1e-9) {
        const t = Number.isFinite(later.firstBarTime) ? later.firstBarTime : later.startTime;
        const tx = timeToX(t);
        return Number.isFinite(tx) ? Math.max(profileLineEnd, tx) : profileLineEnd;
      }
    }
  }
  return plotW;
}

function estimateLabelWidth(ctx, text, font) {
  const str = String(text ?? '');
  if (typeof ctx.measureText === 'function') {
    let cache = _tpoLabelWidthCache.get(ctx);
    if (!cache) {
      cache = new Map();
      _tpoLabelWidthCache.set(ctx, cache);
    }
    const key = `${font}\u0000${str}`;
    const cachedW = cache.get(key);
    if (cachedW !== undefined) return cachedW;
    ctx.save();
    ctx.font = font;
    const w = ctx.measureText(str)?.width;
    ctx.restore();
    if (Number.isFinite(w) && w > 0) {
      if (cache.size >= 1024) cache.clear();
      cache.set(key, w);
      return w;
    }
  }
  let width = 0;
  for (const ch of str) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0xac00 && code <= 0xd7af) || (code >= 0x3130 && code <= 0x318f)) {
      width += 11;
    } else if (ch === ' ') {
      width += 3.5;
    } else {
      width += 6.5;
    }
  }
  return Math.max(18, width);
}

function boxesOverlap(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function drawLeftLabel(ctx, text, x, y, color, font, theme = 'dark', priority = 1) {
  ctx.save();
  ctx.globalAlpha = 1;
  let effectiveFont = font;
  if (priority === 0 && typeof font === 'string') {
    effectiveFont = font.replace(/^600\b/, '700');
  } else if (priority >= 3 && typeof font === 'string') {
    effectiveFont = font.replace(/\b11px\b/, '10px');
  }
  ctx.font = effectiveFont;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  if (typeof ctx.strokeText === 'function') {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme === 'light' ? 'rgba(255, 255, 255, 0.96)' : 'rgba(19, 23, 34, 0.96)';
    ctx.strokeText(text, x - 4, y);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x - 4, y);
  ctx.restore();
}

/**
 * Draw queued left-edge labels with 2D collision avoidance across sessions & profile blocks.
 * Higher-priority labels stay anchored; colliding lower-priority labels shift or are omitted
 * (returned in `omitted` so tooltips can surface them).
 */
function drawLabelConnector(ctx, xLabel, yLabel, xAnchor, yAnchor, color) {
  if (typeof ctx.beginPath !== 'function' || typeof ctx.moveTo !== 'function' || typeof ctx.lineTo !== 'function' || typeof ctx.stroke !== 'function') {
    return;
  }
  ctx.save();
  ctx.globalAlpha = 0.75;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(xLabel, yLabel);
  ctx.lineTo(xAnchor, yAnchor);
  ctx.stroke();
  ctx.restore();
}

function flushLeftLabels(ctx, labels, font, plotH, {
  minGap = 14,
  maxSteps = 2,
  maxPriority = 3,
  globalPlacedBoxes = [],
  profileObstacleBoxes = [],
  theme = 'dark',
  plotW = Infinity,
  minLabelX = 2,
} = {}) {
  const placed = [];
  const omitted = [];
  if (!labels || labels.length === 0) return { placed, omitted };

  const ordered = [...labels].sort((a, b) => a.priority - b.priority);
  const minY = 8;
  const maxY = Math.max(minY, plotH - 8);
  const halfH = minGap / 2;
  const leftBound = Number.isFinite(minLabelX) ? Math.max(2, minLabelX) : 2;

  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    if (item.priority > maxPriority) {
      omitted.push(item);
      continue;
    }

    const labelW = estimateLabelWidth(ctx, item.text, font);
    const x2 = item.x - 2;
    const x1 = x2 - labelW - 4;

    // Never clip labels partially off edges or intrude horizontally into a previous session's profile
    if (x1 < leftBound || x2 < 4 || x2 > plotW - 2) {
      omitted.push(item);
      continue;
    }

    const makeBox = (cy) => ({ x1, y1: cy - halfH, x2, y2: cy + halfH });
    const hitsAny = (cy) => {
      const box = makeBox(cy);
      if (globalPlacedBoxes.some((b) => boxesOverlap(box, b))) return true;
      if (profileObstacleBoxes.some((b) => boxesOverlap(box, b))) return true;
      return false;
    };

    const origY = Math.max(minY, Math.min(maxY, item.y));
    let y = origY;
    let resolved = !hitsAny(y);
    if (!resolved && maxSteps > 0) {
      const maxDrift = maxSteps * minGap;
      const stepPx = 2;
      for (let delta = stepPx; delta <= maxDrift + 0.01; delta += stepPx) {
        const up = origY - delta;
        if (up >= minY && !hitsAny(up)) {
          y = up;
          resolved = true;
          break;
        }
        const down = origY + delta;
        if (down <= maxY && !hitsAny(down)) {
          y = down;
          resolved = true;
          break;
        }
      }
    }

    if (!resolved) {
      omitted.push(item);
      continue;
    }

    const hasConnector = Math.abs(y - origY) > 1.5;
    if (hasConnector) {
      drawLabelConnector(ctx, item.x - 3, y, item.x, origY, item.color);
    }

    const finalBox = makeBox(y);
    globalPlacedBoxes.push(finalBox);
    placed.push({ ...item, y, anchorY: origY, hasConnector, box: finalBox });
    drawLeftLabel(ctx, item.text, item.x, y, item.color, font, theme, item.priority);
  }

  return { placed, omitted };
}

function drawHorizontalLine(ctx, x1, x2, y, color, lineWidth, dash = null) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  if (dash && typeof ctx.setLineDash === 'function') {
    ctx.setLineDash(dash);
  }
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function drawOutlineProfile(ctx, levels, xStart, stepX, rowSize, priceToY, opts) {
  if (!levels || levels.length === 0) return;
  const sorted = [...levels].sort((a, b) => b.price - a.price);

  ctx.save();
  ctx.beginPath();
  let started = false;
  let lastYBottom = null;

  for (let i = 0; i < sorted.length; i++) {
    const lv = sorted[i];
    const y1 = priceToY(lv.price + rowSize);
    const y2 = priceToY(lv.price);
    if (!Number.isFinite(y1) || !Number.isFinite(y2)) continue;
    const yTop = Math.min(y1, y2);
    const yBottom = Math.max(y1, y2);
    const count = Array.isArray(lv.periods) ? lv.periods.length : (lv.count || 0);
    const xRight = xStart + Math.max(1, count) * stepX;

    if (!started) {
      ctx.moveTo(xStart, yTop);
      started = true;
    }
    ctx.lineTo(xRight, yTop);
    ctx.lineTo(xRight, yBottom);
    lastYBottom = yBottom;
  }

  if (started && lastYBottom !== null) {
    ctx.lineTo(xStart, lastYBottom);
    ctx.closePath();
    ctx.fillStyle = opts.outlineFillColor;
    ctx.fill();
    ctx.strokeStyle = opts.outlineColor;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draw a compact TradingView-style Korean notice pill when TPO timeframe/session settings are incompatible.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} plotW
 * @param {'dark'|'light'} [theme='dark']
 */
export function drawTpoNoticeBanner(ctx, text, plotW, theme = 'dark') {
  if (!ctx || !text || plotW <= 60) return;
  const font = '500 11px Inter, "Malgun Gothic", system-ui, sans-serif';
  const textW = estimateLabelWidth(ctx, text, font);
  const padX = 10;
  const boxW = Math.min(plotW - 24, textW + padX * 2);
  const boxH = 24;
  const x = 12;
  const y = 10;

  ctx.save();
  ctx.fillStyle = theme === 'light' ? 'rgba(254, 243, 199, 0.96)' : 'rgba(30, 38, 52, 0.92)';
  ctx.strokeStyle = theme === 'light' ? 'rgba(217, 119, 6, 0.55)' : 'rgba(247, 191, 105, 0.55)';
  ctx.lineWidth = 1;
  ctx.fillRect(x, y, boxW, boxH);
  if (typeof ctx.strokeRect === 'function') {
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);
  }
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(x, y, boxW, boxH);
    ctx.clip();
  }
  ctx.font = font;
  ctx.fillStyle = theme === 'light' ? '#92400e' : '#f7bf69';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + boxH / 2, Math.max(0, boxW - padX * 2));
  ctx.restore();
}

function formatTooltipPrice(val) {
  if (!Number.isFinite(val)) return '—';
  const abs = Math.abs(val);
  const decimals = abs >= 1000 ? 1 : (abs >= 10 ? 2 : 4);
  return val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * Draw a TradingView-style hover tooltip for a TPO session (useful when narrow sessions omit inline labels).
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} layout
 * @param {{ x: number, y: number }} hoverPoint
 * @param {{ plotWidth?: number, plotHeight?: number, theme?: 'dark'|'light' }} [opts]
 */
export function drawTpoTooltip(ctx, layout, hoverPoint, opts = {}) {
  if (!ctx || !layout || !hoverPoint) return false;
  const session = layout.session;
  if (!session) return false;

  const plotW = Number.isFinite(opts.plotWidth) ? opts.plotWidth : (ctx.canvas?.width || 1200);
  const plotH = Number.isFinite(opts.plotHeight) ? opts.plotHeight : (ctx.canvas?.height || 600);
  const theme = opts.theme === 'light' ? 'light' : 'dark';
  const midPrice = Number.isFinite(session.high) && Number.isFinite(session.low)
    ? (session.high + session.low) / 2
    : Number.NaN;

  const rows = [];
  if (Number.isFinite(session.vah)) rows.push(['VAH', formatTooltipPrice(session.vah)]);
  if (Number.isFinite(session.poc)) rows.push(['POC', formatTooltipPrice(session.poc)]);
  if (Number.isFinite(midPrice)) rows.push(['미드', formatTooltipPrice(midPrice)]);
  if (Number.isFinite(session.val)) rows.push(['VAL', formatTooltipPrice(session.val)]);
  if (session.initialBalance && Number.isFinite(session.initialBalance.high) && Number.isFinite(session.initialBalance.low)) {
    rows.push(['IB', `${formatTooltipPrice(session.initialBalance.low)} ~ ${formatTooltipPrice(session.initialBalance.high)}`]);
  }
  if (session.poorHigh) rows.push(['Poor H', formatTooltipPrice(session.high)]);
  if (session.poorLow) rows.push(['Poor L', formatTooltipPrice(session.low)]);
  if (rows.length === 0) return false;

  const font = '500 11px Inter, "Malgun Gothic", system-ui, sans-serif';
  const lineH = 16;
  const padX = 10;
  const padY = 8;
  const boxW = 168;
  const boxH = padY * 2 + rows.length * lineH;

  let tx = (hoverPoint.x ?? 0) + 14;
  let ty = (hoverPoint.y ?? 0) - boxH / 2;
  if (tx + boxW > plotW - 8) tx = Math.max(8, (hoverPoint.x ?? 0) - boxW - 14);
  if (ty < 8) ty = 8;
  if (ty + boxH > plotH - 8) ty = Math.max(8, plotH - boxH - 8);

  ctx.save();
  ctx.fillStyle = theme === 'light' ? 'rgba(255, 255, 255, 0.96)' : 'rgba(17, 23, 33, 0.95)';
  ctx.strokeStyle = theme === 'light' ? '#cbd5e1' : '#334155';
  ctx.lineWidth = 1;
  ctx.fillRect(tx, ty, boxW, boxH);
  if (typeof ctx.strokeRect === 'function') {
    ctx.strokeRect(tx + 0.5, ty + 0.5, boxW - 1, boxH - 1);
  }
  ctx.font = font;
  ctx.textBaseline = 'middle';
  for (let i = 0; i < rows.length; i++) {
    const [k, v] = rows[i];
    const ry = ty + padY + i * lineH + lineH / 2;
    ctx.textAlign = 'left';
    ctx.fillStyle = k === '미드'
      ? '#ff5c5c'
      : (k === 'POC' ? (theme === 'light' ? '#0f172a' : '#f8fafc') : (theme === 'light' ? '#475569' : '#94a3b8'));
    ctx.fillText(k, tx + padX, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = theme === 'light' ? '#0f172a' : '#e8edf5';
    ctx.fillText(v, tx + boxW - padX, ry);
  }
  ctx.restore();
  return true;
}

/**
 * Pure Canvas 2D renderer for TradingView-style TPO (Market Profile) sessions.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} params
 * @returns {{ drawnSessions: number, skippedSessions: number, drawnBlocks: number, outlineSessions: number, anchoredSessions: number, omittedLabels: number, sessionBoxes: Array<object|null>, sessionLayouts: Array<object> }}
 */
export function drawTpoProfiles(ctx, params = {}) {
  const stats = {
    drawnSessions: 0,
    skippedSessions: 0,
    drawnBlocks: 0,
    outlineSessions: 0,
    anchoredSessions: 0,
    omittedLabels: 0,
    sessionBoxes: [],
    sessionLayouts: [],
    letterSessions: 0,
    crampedSessions: 0,
    crampedLetters: false,
  };

  if (!ctx) return stats;

  const opts = {
    ...DEFAULT_TPO_RENDER_OPTIONS,
    ...(params.options || {}),
  };

  const plotW = Number.isFinite(params.plotWidth)
    ? params.plotWidth
    : (Number.isFinite(params.width) ? params.width : (ctx.canvas?.width || 1200));
  const plotH = Number.isFinite(params.plotHeight)
    ? params.plotHeight
    : (Number.isFinite(params.height) ? params.height : (ctx.canvas?.height || 800));
  const theme = opts.theme === 'light' ? 'light' : 'dark';
  // 기본 POC 색은 흰색에 가까워 밝은 배경에서 보이지 않는다. 사용자 지정 색은 유지한다.
  if (theme === 'light' && opts.pocColor === DEFAULT_TPO_RENDER_OPTIONS.pocColor) opts.pocColor = '#0f172a';

  const sessions = params.sessions ?? params.result?.sessions;
  if (!Array.isArray(sessions) || sessions.length === 0) {
    if (opts.noticeText) {
      drawTpoNoticeBanner(ctx, opts.noticeText, plotW, theme);
    }
    return stats;
  }

  const priceToY = resolvePriceToY(params);
  const timeToX = resolveTimeToX(params);
  if (!priceToY || !timeToX) return stats;

  const resOpts = params.result?.options;
  const fallbackRowSize = Number.isFinite(params.rowSize) && params.rowSize > 0
    ? params.rowSize
    : (Number.isFinite(resOpts?.tickSize) && Number.isFinite(resOpts?.rowTicks)
        ? resOpts.tickSize * resOpts.rowTicks
        : undefined);

  const colors = Array.isArray(opts.periodColors) && opts.periodColors.length > 0
    ? opts.periodColors
    : TPO_PERIOD_COLORS;

  const nakedSet = opts.showNakedPoc ? findNakedPocIndices(sessions) : new Set();
  const labelMargin = 60;
  const globalPlacedBoxes = [];
  const profileObstacleBoxes = [];
  if (plotW > 220 && plotH > 120) {
    // Keep bottom-right chart scale buttons (A / L / %) clear of TPO labels
    profileObstacleBoxes.push({
      x1: plotW - 88,
      y1: plotH - 40,
      x2: plotW + 4,
      y2: plotH + 4,
    });
  }
  if (opts.noticeText && plotW > 60) {
    const noticeFont = '500 11px Inter, "Malgun Gothic", system-ui, sans-serif';
    const noticeW = Math.min(plotW - 24, estimateLabelWidth(ctx, opts.noticeText, noticeFont) + 20);
    profileObstacleBoxes.push({
      x1: 8,
      y1: 6,
      x2: Math.min(plotW - 8, 12 + noticeW + 4),
      y2: 38,
    });
  }
  let prevProfileRight = -Infinity;

  ctx.save();
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();
  }

  for (let sIdx = 0; sIdx < sessions.length; sIdx++) {
    const session = sessions[sIdx];
    if (!session) {
      stats.sessionBoxes.push(null);
      continue;
    }

    let xStartRaw = timeToX(session.startTime);
    if (!Number.isFinite(xStartRaw) && Number.isFinite(session.firstBarTime)) {
      xStartRaw = timeToX(session.firstBarTime);
    }
    let xEndRaw = Number.isFinite(session.endTime) ? timeToX(session.endTime) : null;
    if (!Number.isFinite(xEndRaw) && Number.isFinite(session.lastBarTime)) {
      xEndRaw = timeToX(session.lastBarTime);
    }
    if (!Number.isFinite(xStartRaw)) {
      if (Number.isFinite(xEndRaw) && xEndRaw > 0) {
        xStartRaw = Math.min(0, xEndRaw - opts.defaultSessionWidth);
      } else {
        stats.skippedSessions++;
        stats.sessionBoxes.push(null);
        continue;
      }
    }

    let sessionW = Number.isFinite(xEndRaw) && xEndRaw > xStartRaw
      ? (xEndRaw - xStartRaw)
      : opts.defaultSessionWidth;

    if (sIdx + 1 < sessions.length) {
      const nextSession = sessions[sIdx + 1];
      let nextX = nextSession ? timeToX(nextSession.startTime) : null;
      if (!Number.isFinite(nextX) && Number.isFinite(nextSession?.firstBarTime)) {
        nextX = timeToX(nextSession.firstBarTime);
      }
      if (Number.isFinite(nextX) && nextX > xStartRaw) {
        sessionW = Math.min(sessionW, (nextX - xStartRaw) * 0.92);
        if (!Number.isFinite(xEndRaw) || xEndRaw <= xStartRaw) {
          sessionW = Math.max(24, (nextX - xStartRaw) * 0.88);
        }
      }
    }

    const xStart = xStartRaw;
    const xEnd = xStart + sessionW;

    // Viewport culling: skip sessions completely outside horizontal viewport
    if (xEnd + labelMargin < 0 || xStart - labelMargin > plotW) {
      stats.skippedSessions++;
      stats.sessionBoxes.push(null);
      continue;
    }

    const levels = Array.isArray(session.levels) ? session.levels : [];
    const rowSize = inferRowSize(session, fallbackRowSize);

    // Measure representative row height in pixels
    const samplePrice = Number.isFinite(session.poc)
      ? session.poc
      : (levels[0]?.price ?? session.low);
    const ySampleA = priceToY(samplePrice);
    const ySampleB = priceToY(samplePrice + rowSize);
    const rowHeightPx = (Number.isFinite(ySampleA) && Number.isFinite(ySampleB))
      ? Math.abs(ySampleB - ySampleA)
      : 4;

    let maxCols = 1;
    if (opts.splitProfile) {
      let maxPeriodIndex = 0;
      for (let i = 0; i < levels.length; i++) {
        const lv = levels[i];
        if (Array.isArray(lv.periods) && lv.periods.length > 0) {
          for (let b = 0; b < lv.periods.length; b++) {
            const pIdx = Math.max(0, lv.periods[b] | 0);
            if (pIdx > maxPeriodIndex) maxPeriodIndex = pIdx;
          }
        } else if ((lv.count || 0) > 0) {
          const lastIdx = (lv.count || 0) - 1;
          if (lastIdx > maxPeriodIndex) maxPeriodIndex = lastIdx;
        }
      }
      maxCols = maxPeriodIndex + 1;
    } else {
      for (let i = 0; i < levels.length; i++) {
        const c = Array.isArray(levels[i].periods) ? levels[i].periods.length : (levels[i].count || 0);
        if (c > maxCols) maxCols = c;
      }
    }

    const baseGapX = opts.blockGap;
    const baseStepX = opts.blockWidth + baseGapX;
    let gapX = baseGapX;
    let stepX = baseStepX;
    const visibleSpanW = Math.max(0, Math.min(plotW, xEnd) - Math.max(0, xStart));
    if (opts.autoScaleBlockWidth !== false && maxCols > 0) {
      if (visibleSpanW >= 260) {
        const targetProfileW = Math.min(visibleSpanW * (opts.autoBlockLetters ? 0.52 : 0.24), 240);
        const maxAutoStep = opts.autoBlockLetters ? 17 : 18;
        const autoStepX = Math.min(maxAutoStep, Math.floor(targetProfileW / maxCols));
        if (autoStepX > stepX) {
          stepX = autoStepX;
          if (stepX >= 10) gapX = Math.max(baseGapX, opts.autoBlockLetters ? 1 : 2);
        }
      } else if (opts.autoBlockLetters && visibleSpanW >= 48) {
        // 5m / 15m sessions (~48-259px wide): scale blocks so TPO letters (A..H/P) stay legible (~9-14px)
        const targetProfileW = Math.min(visibleSpanW * 0.88, 210);
        const autoStepX = Math.min(15, Math.floor(targetProfileW / maxCols));
        if (autoStepX > stepX) {
          stepX = autoStepX;
          gapX = stepX <= 8 ? 0.5 : 1;
        }
      }
    }
    if (maxCols * stepX > sessionW && sessionW > 0) {
      stepX = sessionW / maxCols;
    }
    const blockW = Math.min(16, Math.max(1, stepX - gapX));
    const profileW = maxCols * stepX;
    const isRight = opts.profilePosition === 'right';

    // TradingView-style visible-left anchoring when session starts off-screen to the left
    let xOrigin = isRight ? (xEnd - profileW) : xStart;
    let isAnchoredLeft = false;
    if (opts.anchorOffscreenLeft !== false) {
      if (!isRight && xStart < 0 && xEnd > 0) {
        const stickyLeft = opts.showLabels ? 64 : (opts.showInitialBalance ? 10 : 4);
        const maxOrigin = xEnd - Math.min(profileW, Math.max(0, xEnd));
        const clamped = Math.max(xStart, Math.min(stickyLeft, maxOrigin));
        if (clamped > xStart + 0.5) {
          xOrigin = clamped;
          isAnchoredLeft = true;
          stats.anchoredSessions++;
        }
      } else if (isRight && xEnd > plotW && xStart < plotW) {
        const clampedEnd = Math.min(xEnd, plotW - 6);
        xOrigin = Math.max(xStart, clampedEnd - profileW);
      }
    }

    const anchorX = isRight ? xStart : xOrigin;
    const lineStartX = isAnchoredLeft ? anchorX : xStart;
    const profileRight = xOrigin + profileW;
    const profileLineEnd = isRight
      ? xEnd
      : Math.max(xEnd, profileRight);

    stats.sessionBoxes.push({
      index: sIdx,
      startTime: session.startTime,
      endTime: session.endTime,
      startX: xStart,
      endX: xEnd,
      xOrigin,
      profileRight,
      anchoredLeft: isAnchoredLeft,
    });

    // 1. Optional Value Area shading
    if (opts.fillValueArea && Number.isFinite(session.vah) && Number.isFinite(session.val)) {
      const yVah = priceToY(session.vah + rowSize);
      const yVal = priceToY(session.val);
      if (Number.isFinite(yVah) && Number.isFinite(yVal)) {
        const yTop = Math.min(yVah, yVal);
        const h = Math.abs(yVal - yVah);
        ctx.save();
        ctx.fillStyle = opts.valueAreaFillColor;
        ctx.fillRect(lineStartX, yTop, Math.max(0, profileLineEnd - lineStartX), h);
        ctx.restore();
      }
    }

    // 2. Naked POC extension (light pink horizontal band to right edge)
    if (opts.showNakedPoc && nakedSet.has(sIdx) && Number.isFinite(session.poc)) {
      const yPoc = priceToY(session.poc + rowSize * 0.5);
      if (Number.isFinite(yPoc) && yPoc >= -10 && yPoc <= plotH + 10) {
        drawHorizontalLine(
          ctx,
          profileLineEnd,
          plotW,
          yPoc,
          opts.nakedPocColor,
          opts.nakedPocLineWidth,
        );
      }
    }

    // 3. Color blocks / letters or zoomed-out outline
    let profileMinY = Infinity;
    let profileMaxY = -Infinity;
    if (rowHeightPx < opts.minBlockHeightForBlocks) {
      drawOutlineProfile(ctx, levels, xOrigin, stepX, rowSize, priceToY, opts);
      if (Number.isFinite(session.high) && Number.isFinite(session.low)) {
        const yHi = priceToY(session.high + rowSize);
        const yLo = priceToY(session.low);
        if (Number.isFinite(yHi) && Number.isFinite(yLo)) {
          profileMinY = Math.min(yHi, yLo);
          profileMaxY = Math.max(yHi, yLo);
        }
      }
      stats.outlineSessions++;
    } else {
      const blockH = Math.max(1, rowHeightPx - baseGapX);
      const hasVa = Number.isFinite(session.val) && Number.isFinite(session.vah);
      const isAutoBlocksAndLetters = opts.displayMode === 'auto'
        && opts.autoBlockLetters === true
        && rowHeightPx >= 9
        && blockW >= 7;
      const isPartialEdgeSession = xStart < 0 || xEnd > plotW;
      if (isAutoBlocksAndLetters) {
        stats.letterSessions++;
      } else if (!isPartialEdgeSession && opts.displayMode === 'auto' && opts.autoBlockLetters === true && rowHeightPx >= opts.minBlockHeightForBlocks) {
        stats.crampedSessions++;
      }
      const isBlocksAndLetters = opts.displayMode === 'blocks+letters' || isAutoBlocksAndLetters;
      const useLetters = !isAutoBlocksAndLetters && (opts.displayMode === 'letters'
        || (opts.displayMode === 'auto' && rowHeightPx >= 10 && baseStepX >= 8));
      const letterFontSize = isBlocksAndLetters
        ? Math.max(9, Math.min(Math.floor(rowHeightPx * 0.82), Math.floor(blockW * 0.94), 13))
        : Math.max(9, Math.min(Math.floor(rowHeightPx * 0.86), Math.floor(stepX * 1.1), 16));
      const letterFont = `700 ${letterFontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      const bandWidth = Math.max(0, profileLineEnd - xOrigin);
      const hasPathFill = typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.fill === 'function';
      const colorCount = colors.length;

      ctx.save();
      if (useLetters || isBlocksAndLetters) {
        ctx.font = letterFont;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
      }

      for (let i = 0; i < levels.length; i++) {
        const lv = levels[i];
        const y1 = priceToY(lv.price + rowSize);
        const y2 = priceToY(lv.price);
        if (!Number.isFinite(y1) || !Number.isFinite(y2)) continue;
        const yTop = Math.min(y1, y2);
        if (yTop + blockH < 0 || yTop > plotH) continue;

        if (yTop < profileMinY) profileMinY = yTop;
        if (yTop + blockH > profileMaxY) profileMaxY = yTop + blockH;

        const isSinglePrint = opts.showSinglePrints && Boolean(lv.isSinglePrint);
        // TradingView parity: only draw horizontal single-print bands for interior single prints, not extreme tails.
        const drawSinglePrintBand = isSinglePrint && lv.isTail !== true;
        if (drawSinglePrintBand && opts.singlePrintBandColor && bandWidth > 0) {
          const spBandW = opts.extendSinglePrints
            ? Math.max(bandWidth, resolveExtendedLineEndX(sessions, sIdx, lv.price, null, timeToX, profileLineEnd, plotW) - xOrigin)
            : bandWidth;
          const bandAlpha = Number.isFinite(opts.singlePrintBandAlpha)
            ? opts.singlePrintBandAlpha
            : (theme === 'light' ? 0.65 : 0.48);
          ctx.globalAlpha = bandAlpha;
          ctx.fillStyle = opts.singlePrintBandColor;
          if (hasPathFill) {
            ctx.beginPath();
            ctx.rect(xOrigin, yTop, spBandW, rowHeightPx);
            ctx.fill();
          } else {
            ctx.fillRect(xOrigin, yTop, spBandW, rowHeightPx);
          }
        }

        const inVa = !hasVa || (lv.price >= session.val - 1e-9 && lv.price <= session.vah + 1e-9);
        const alpha = isSinglePrint
          ? opts.singlePrintAlpha
          : (inVa ? opts.vaAlpha : opts.outsideVaAlpha);
        const hasPeriods = Array.isArray(lv.periods) && lv.periods.length > 0;
        const pCount = hasPeriods ? lv.periods.length : (lv.count || 0);
        const periods = hasPeriods ? lv.periods : null;
        const lettersStr = typeof lv.letters === 'string' ? lv.letters : null;
        const splitProfile = opts.splitProfile;

        ctx.globalAlpha = alpha;
        if (useLetters) {
          let lastFill = '';
          const yMid = yTop + blockH / 2;
          const halfW = blockW / 2;
          for (let b = 0; b < pCount; b++) {
            const pIdx = periods !== null ? (periods[b] | 0) : b;
            const colIdx = splitProfile ? (pIdx > 0 ? pIdx : 0) : b;
            const xPos = xOrigin + colIdx * stepX;
            const periodColor = colors[((pIdx % colorCount) + colorCount) % colorCount];
            if (periodColor !== lastFill) {
              ctx.fillStyle = periodColor;
              lastFill = periodColor;
            }
            const ch = (lettersStr !== null && b < lettersStr.length)
              ? lettersStr[b]
              : periodIndexToLetter(pIdx);
            ctx.fillText(ch, xPos + halfW, yMid);
            stats.drawnBlocks++;
          }
        } else if (isBlocksAndLetters && rowHeightPx >= 9 && blockW >= 7) {
          let lastFill = '';
          for (let b = 0; b < pCount; b++) {
            const pIdx = periods !== null ? (periods[b] | 0) : b;
            const colIdx = splitProfile ? (pIdx > 0 ? pIdx : 0) : b;
            const xPos = xOrigin + colIdx * stepX;
            const periodColor = colors[((pIdx % colorCount) + colorCount) % colorCount];
            if (periodColor !== lastFill) {
              ctx.fillStyle = periodColor;
              lastFill = periodColor;
            }
            ctx.fillRect(xPos, yTop, blockW, blockH);
            stats.drawnBlocks++;
          }
          ctx.globalAlpha = inVa ? 0.98 : Math.min(0.94, alpha + 0.32);
          lastFill = '';
          const yText = yTop + blockH / 2 + 0.5;
          const halfW = blockW / 2;
          for (let b = 0; b < pCount; b++) {
            const pIdx = periods !== null ? (periods[b] | 0) : b;
            const colIdx = splitProfile ? (pIdx > 0 ? pIdx : 0) : b;
            const xPos = xOrigin + colIdx * stepX;
            const periodColor = colors[((pIdx % colorCount) + colorCount) % colorCount];
            const letterColor = pickLetterTextColor(periodColor, theme, alpha);
            if (letterColor !== lastFill) {
              ctx.fillStyle = letterColor;
              lastFill = letterColor;
            }
            const ch = (lettersStr !== null && b < lettersStr.length)
              ? lettersStr[b]
              : periodIndexToLetter(pIdx);
            ctx.fillText(ch, xPos + halfW, yText);
          }
        } else {
          let lastFill = '';
          for (let b = 0; b < pCount; b++) {
            const pIdx = periods !== null ? (periods[b] | 0) : b;
            const colIdx = splitProfile ? (pIdx > 0 ? pIdx : 0) : b;
            const xPos = xOrigin + colIdx * stepX;
            const periodColor = colors[((pIdx % colorCount) + colorCount) % colorCount];
            if (periodColor !== lastFill) {
              ctx.fillStyle = periodColor;
              lastFill = periodColor;
            }
            ctx.fillRect(xPos, yTop, blockW, blockH);
            stats.drawnBlocks++;
          }
        }
      }
      ctx.restore();
    }

    // 4. Initial Balance (IB): thick vertical bar at left edge of profile + optional IB extension
    if (opts.showInitialBalance && session.initialBalance) {
      const { high: ibH, low: ibL } = session.initialBalance;
      if (Number.isFinite(ibH) && Number.isFinite(ibL)) {
        const yIbH = priceToY(ibH + rowSize);
        const yIbL = priceToY(ibL);
        if (Number.isFinite(yIbH) && Number.isFinite(yIbL)) {
          const yTop = Math.min(yIbH, yIbL);
          const yBot = Math.max(yIbH, yIbL);
          ctx.save();
          ctx.fillStyle = opts.ibColor;
          ctx.fillRect(anchorX - opts.ibLineWidth - 1, yTop, opts.ibLineWidth, Math.max(2, yBot - yTop));
          ctx.restore();

          if (opts.showIbExtension) {
            drawHorizontalLine(ctx, lineStartX, profileLineEnd, yIbH, opts.ibExtensionColor, 1, [4, 4]);
            drawHorizontalLine(ctx, lineStartX, profileLineEnd, yIbL, opts.ibExtensionColor, 1, [4, 4]);
          }
        }
      }
    }

    const pendingLabels = opts.showLabels ? [] : null;

    // 5. VAH / VAL dashed lines + left labels (with optional extendVa rays)
    if (opts.showValueArea) {
      if (Number.isFinite(session.vah)) {
        const yVah = priceToY(session.vah + rowSize * 0.5);
        if (Number.isFinite(yVah) && yVah >= -10 && yVah <= plotH + 10) {
          const vahEndX = opts.extendVa
            ? resolveExtendedLineEndX(sessions, sIdx, session.vah, session.vahTestedAt, timeToX, profileLineEnd, plotW)
            : profileLineEnd;
          drawHorizontalLine(ctx, lineStartX, vahEndX, yVah, opts.vaLineColor, opts.vaLineWidth, [3, 3]);
          if (pendingLabels) pendingLabels.push({ text: 'VAH ▸', x: anchorX, y: yVah, color: opts.vaLineColor, priority: 1, price: session.vah });
        }
      }
      if (Number.isFinite(session.val)) {
        const yVal = priceToY(session.val + rowSize * 0.5);
        if (Number.isFinite(yVal) && yVal >= -10 && yVal <= plotH + 10) {
          const valEndX = opts.extendVa
            ? resolveExtendedLineEndX(sessions, sIdx, session.val, session.valTestedAt, timeToX, profileLineEnd, plotW)
            : profileLineEnd;
          drawHorizontalLine(ctx, lineStartX, valEndX, yVal, opts.vaLineColor, opts.vaLineWidth, [3, 3]);
          if (pendingLabels) pendingLabels.push({ text: 'VAL ▸', x: anchorX, y: yVal, color: opts.vaLineColor, priority: 1, price: session.val });
        }
      }
    }

    // 6. Midpoint: red '미드 ▸' label + short marker tick
    if (opts.showMid && Number.isFinite(session.high) && Number.isFinite(session.low)) {
      const midPrice = (session.high + session.low) / 2;
      const yMid = priceToY(midPrice);
      if (Number.isFinite(yMid) && yMid >= -10 && yMid <= plotH + 10) {
        drawHorizontalLine(ctx, anchorX - 3, anchorX + 6, yMid, opts.midColor, 1.5);
        if (pendingLabels) pendingLabels.push({ text: '미드 ▸', x: anchorX, y: yMid, color: opts.midColor, priority: 2, price: midPrice });
      }
    }

    // 7. POC: thick horizontal line across session width (or extended ray) + 'POC ▸' label
    if (opts.showPoc && Number.isFinite(session.poc)) {
      const yPoc = priceToY(session.poc + rowSize * 0.5);
      if (Number.isFinite(yPoc) && yPoc >= -10 && yPoc <= plotH + 10) {
        let pocEndX = profileLineEnd;
        if (opts.extendPoc) {
          if (session.nakedPoc && typeof session.nakedPoc.isNaked === 'boolean') {
            pocEndX = session.nakedPoc.isNaked
              ? plotW
              : resolveExtendedLineEndX(sessions, sIdx, session.poc, session.nakedPoc.testedAt, timeToX, profileLineEnd, plotW);
          } else {
            pocEndX = resolveExtendedLineEndX(sessions, sIdx, session.poc, null, timeToX, profileLineEnd, plotW);
          }
        }
        const pocLevel = levels.find((lv) => Math.abs(lv.price - session.poc) < Math.max(1e-6, rowSize * 0.25));
        const pocBlockCols = pocLevel
          ? (Array.isArray(pocLevel.periods) ? pocLevel.periods.length : (pocLevel.count || 0))
          : 0;
        if (opts.autoBlockLetters && rowHeightPx >= 8 && blockW >= 6 && pocBlockCols > 0 && !isRight) {
          const pocBlocksRight = xOrigin + pocBlockCols * stepX;
          const yPocTop = Math.min(priceToY(session.poc + rowSize), priceToY(session.poc));
          const yPocH = Math.max(1, rowHeightPx - baseGapX);
          if (Number.isFinite(yPocTop) && typeof ctx.strokeRect === 'function') {
            ctx.save();
            ctx.strokeStyle = opts.pocColor;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(xOrigin - 0.5, yPocTop - 0.5, Math.max(1, pocBlocksRight - xOrigin), yPocH + 1);
            ctx.restore();
          }
          if (pocEndX > pocBlocksRight) {
            drawHorizontalLine(ctx, pocBlocksRight + 1, pocEndX, yPoc, opts.pocColor, opts.pocLineWidth);
          }
        } else {
          drawHorizontalLine(ctx, lineStartX, pocEndX, yPoc, opts.pocColor, opts.pocLineWidth);
        }
        if (pendingLabels) pendingLabels.push({ text: 'POC ▸', x: anchorX, y: yPoc, color: opts.pocColor, priority: 0, price: session.poc });
      }
    }

    // 8. Poor High / Poor Low: light dashed line + label at session high/low
    if (opts.showPoorHighLow) {
      if (session.poorHigh && Number.isFinite(session.high)) {
        const yPoorH = priceToY(session.high + rowSize);
        if (Number.isFinite(yPoorH) && yPoorH >= -10 && yPoorH <= plotH + 10) {
          drawHorizontalLine(
            ctx,
            lineStartX,
            profileLineEnd,
            yPoorH,
            opts.poorHighLowColor,
            opts.poorHighLowLineWidth,
            [2, 3],
          );
          if (pendingLabels) {
            pendingLabels.push({ text: 'Poor H', x: anchorX, y: yPoorH, color: opts.poorHighLowColor, priority: 3, price: session.high });
          }
        }
      }
      if (session.poorLow && Number.isFinite(session.low)) {
        const yPoorL = priceToY(session.low);
        if (Number.isFinite(yPoorL) && yPoorL >= -10 && yPoorL <= plotH + 10) {
          drawHorizontalLine(
            ctx,
            lineStartX,
            profileLineEnd,
            yPoorL,
            opts.poorHighLowColor,
            opts.poorHighLowLineWidth,
            [2, 3],
          );
          if (pendingLabels) {
            pendingLabels.push({ text: 'Poor L', x: anchorX, y: yPoorL, color: opts.poorHighLowColor, priority: 3, price: session.low });
          }
        }
      }
    }

    let labelResult = { placed: [], omitted: [] };
    if (pendingLabels && pendingLabels.length > 0) {
      const visibleSessionW = Math.min(plotW, xEnd) - Math.max(0, lineStartX);
      const leftGutter = anchorX - prevProfileRight;
      let maxPriority = 3;
      let maxSteps = 2;
      if (visibleSessionW < 28) {
        maxPriority = -1; // omit all inline labels when ultra-narrow; available via tooltip
      } else if (visibleSessionW < 54 || (prevProfileRight > -Infinity && leftGutter < 42 && !isAnchoredLeft)) {
        maxPriority = leftGutter < 28 && prevProfileRight > -Infinity ? 0 : 1;
        maxSteps = 1;
      }
      const minLabelX = (prevProfileRight > -Infinity && !isAnchoredLeft)
        ? Math.max(2, prevProfileRight + 2)
        : 2;
      labelResult = flushLeftLabels(ctx, pendingLabels, opts.labelFont, plotH, {
        minGap: 14,
        maxSteps,
        maxPriority,
        globalPlacedBoxes,
        profileObstacleBoxes,
        theme,
        plotW,
        minLabelX,
      });
      stats.omittedLabels += labelResult.omitted.length;
    }

    // Record this session's rendered profile block region so subsequent sessions' left labels don't overlap it
    if (Number.isFinite(profileMinY) && Number.isFinite(profileMaxY) && profileMaxY > profileMinY) {
      profileObstacleBoxes.push({
        x1: xOrigin - 2,
        y1: profileMinY - 2,
        x2: profileRight + 2,
        y2: profileMaxY + 2,
      });
    }
    prevProfileRight = Math.max(prevProfileRight, profileRight);

    stats.sessionLayouts.push({
      index: sIdx,
      session,
      startX: xStart,
      endX: xEnd,
      xOrigin,
      profileRight,
      anchoredLeft: isAnchoredLeft,
      placedLabels: labelResult.placed,
      omittedLabels: labelResult.omitted,
    });

    stats.drawnSessions++;
  }

  stats.crampedLetters = stats.crampedSessions > 0 && stats.letterSessions === 0;

  if (opts.noticeText) {
    drawTpoNoticeBanner(ctx, opts.noticeText, plotW, theme);
  }

  if (opts.hoverPoint && Number.isFinite(opts.hoverPoint.x) && Number.isFinite(opts.hoverPoint.y)) {
    const hovered = stats.sessionLayouts.find(
      (lay) => opts.hoverPoint.x >= Math.min(lay.xOrigin, lay.startX) - 10 && opts.hoverPoint.x <= Math.max(lay.endX, lay.profileRight) + 6,
    );
    if (hovered) {
      drawTpoTooltip(ctx, hovered, opts.hoverPoint, { plotWidth: plotW, plotHeight: plotH, theme });
    }
  }

  ctx.restore();
  return stats;
}
