const DEFAULT_BG_COLOR = 'rgba(11, 15, 25, 0.72)';
const DEFAULT_BUY_COLOR = 'rgba(34, 197, 94, 0.78)';
const DEFAULT_SELL_COLOR = 'rgba(239, 68, 68, 0.78)';
const DEFAULT_CVD_COLOR = '#facc15';
const DEFAULT_CVD_LINE_WIDTH = 1.5;
const DEFAULT_GAUGE_BG_COLOR = 'rgba(15, 23, 42, 0.9)';
const DEFAULT_GAUGE_TRACK_COLOR = 'rgba(148, 163, 184, 0.22)';
const DEFAULT_GAUGE_POS_COLOR = '#22c55e';
const DEFAULT_GAUGE_NEG_COLOR = '#ef4444';
const DEFAULT_BORDER_COLOR = 'rgba(148, 163, 184, 0.26)';
const DEFAULT_GRID_COLOR = 'rgba(148, 163, 184, 0.14)';
const DEFAULT_AXIS_TEXT_COLOR = '#94a3b8';
const MS_PER_MINUTE = 60_000;

function toNonNegativeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeTimeValue(bucket) {
  const raw = bucket.t ?? bucket.time;
  const t = Number(raw);
  if (!Number.isFinite(t)) return NaN;
  return t > 0 && t < 1e12 && bucket.t === undefined ? Math.round(t * 1000) : t;
}

function formatCvdGaugeValue(value) {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(2);
}

function computeDisplayCutoff(series, displayPeriodMin) {
  if (!Number.isFinite(displayPeriodMin) || displayPeriodMin <= 0) {
    return -Infinity;
  }
  let maxT = -Infinity;
  for (let i = 0; i < series.length; i++) {
    const pt = series[i];
    if (!pt || typeof pt !== 'object') continue;
    const t = Number(pt.t);
    if (Number.isFinite(t) && t > maxT) maxT = t;
  }
  if (!Number.isFinite(maxT)) return -Infinity;
  return maxT - displayPeriodMin * MS_PER_MINUTE;
}

function resolveGaugeGeometry(bounds) {
  const { x, y, width, height } = bounds;
  const pad = Math.max(4, Math.min(8, height * 0.08));
  const maxRadius = Math.min(28, (height - pad * 2) * 0.44, (width - pad * 2) * 0.22);
  if (maxRadius < 12) return null;
  const radius = maxRadius;
  const cx = x + width - pad - radius - 2;
  const cy = y + height - pad - radius - 2;
  return { radius, cx, cy, pad };
}

function drawCvdGauge(ctx, lastCvd, minCvd, maxCvd, bounds) {
  if (typeof ctx.arc !== 'function') return;

  const geom = resolveGaugeGeometry(bounds);
  if (!geom) return;

  const { radius, cx, cy } = geom;
  const ringWidth = Math.max(2, radius * 0.14);
  const ringRadius = radius - ringWidth * 0.5 - 1;

  if (typeof ctx.save === 'function') ctx.save();

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = DEFAULT_GAUGE_BG_COLOR;
  if (typeof ctx.fill === 'function') ctx.fill();

  ctx.beginPath();
  ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
  ctx.strokeStyle = DEFAULT_GAUGE_TRACK_COLOR;
  ctx.lineWidth = ringWidth;
  ctx.stroke();

  const absMax = Math.max(Math.abs(minCvd), Math.abs(maxCvd));
  const ratio = absMax > 0 && lastCvd !== 0
    ? Math.min(1, Math.max(0.12, Math.abs(lastCvd) / absMax))
    : 0;

  if (ratio > 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, -Math.PI / 2, -Math.PI / 2 + ratio * Math.PI * 2);
    ctx.strokeStyle = lastCvd >= 0 ? DEFAULT_GAUGE_POS_COLOR : DEFAULT_GAUGE_NEG_COLOR;
    ctx.lineWidth = ringWidth;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  if (typeof ctx.fillText === 'function') {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const labelSize = Math.max(7, Math.round(radius * 0.34));
    ctx.font = `${labelSize}px sans-serif`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.92)';
    ctx.fillText('CVD', cx, cy - radius * 0.24);

    const valSize = Math.max(8, Math.round(radius * 0.38));
    ctx.font = `bold ${valSize}px sans-serif`;
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(formatCvdGaugeValue(lastCvd), cx, cy + radius * 0.24);
  }

  if (typeof ctx.restore === 'function') ctx.restore();
}

/**
 * Compute per-bucket volume totals, delta, and cumulative volume delta (CVD).
 * @param {Array<{ t?: number, time?: number, buyVol?: number, sellVol?: number, delta?: number }>} [buckets=[]]
 * @returns {Array<{ t: number, buyVol: number, sellVol: number, totalVol: number, delta: number, cvd: number }>}
 */
export function computeCvdSeries(buckets = [], options = {}) {
  if (!Array.isArray(buckets) || buckets.length === 0) return [];

  const baseCvd = Number.isFinite(Number(options?.baseCvd)) ? Number(options.baseCvd) : 0;
  const preserveCvd = options?.preserveCvd === true;
  const result = [];
  let cvd = baseCvd;

  for (let i = 0; i < buckets.length; i++) {
    const bucket = buckets[i];
    if (!bucket || typeof bucket !== 'object') continue;
    const t = normalizeTimeValue(bucket);
    if (!Number.isFinite(t)) continue;

    const buyVol = toNonNegativeNumber(bucket.buyVol);
    const sellVol = toNonNegativeNumber(bucket.sellVol);
    const totalVol = buyVol + sellVol;
    const delta = (bucket.buyVol === undefined && bucket.sellVol === undefined && Number.isFinite(Number(bucket.delta)))
      ? Number(bucket.delta)
      : buyVol - sellVol;
    if (preserveCvd && Number.isFinite(Number(bucket.cvd))) {
      cvd = Number(bucket.cvd);
    } else {
      cvd += delta;
    }

    result.push({ t, buyVol, sellVol, totalVol, delta, cvd });
  }

  return result;
}

function computeBarWidth(points, explicitBarWidth) {
  if (Number.isFinite(explicitBarWidth) && explicitBarWidth > 0) {
    return explicitBarWidth;
  }
  if (points.length < 2) return 4;

  let minGap = Infinity;
  for (let i = 1; i < points.length; i++) {
    const gap = Math.abs(points[i].px - points[i - 1].px);
    if (gap > 0 && gap < minGap) {
      minGap = gap;
    }
  }
  if (!Number.isFinite(minGap)) return 4;
  return Math.max(2, Math.min(14, minGap * 0.7));
}

/**
 * Render bottom volume bars (buy green / sell red) and CVD line
 * into the specified canvas subpanel rectangle.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<{ t: number, buyVol: number, sellVol: number, totalVol?: number, delta?: number, cvd: number }>} series
 * @param {object} [options={}]
 * @returns {{ barsDrawn: number, pointsDrawn: number }}
 */
export function drawVolumeCvdSubpanel(ctx, series, options = {}) {
  const {
    timeToX,
    x = 0,
    y = 0,
    width = 0,
    height = 0,
    rightReservedWidth = 0,
    reserveGaugeSpace = false,
    bgColor = DEFAULT_BG_COLOR,
    buyColor = DEFAULT_BUY_COLOR,
    sellColor = DEFAULT_SELL_COLOR,
    cvdColor = DEFAULT_CVD_COLOR,
    lineWidth = DEFAULT_CVD_LINE_WIDTH,
    barWidth: explicitBarWidth,
    showVolume = true,
    showCvd = true,
    showGauge = true,
    stepLine = false,
    splitLayout = false,
    showBorder = false,
    showAxis = false,
    showLegend = false,
    showEmptyState = false,
    displayPeriodMin = 0,
  } = options;

  const reservedRight = Number.isFinite(rightReservedWidth) && rightReservedWidth > 0
    ? Math.min(rightReservedWidth, Math.max(0, width - 40))
    : 0;
  const effWidth = width - reservedRight;

  if (
    !ctx ||
    !Array.isArray(series) ||
    typeof timeToX !== 'function' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    effWidth <= 0 ||
    height <= 0
  ) {
    return { barsDrawn: 0, pointsDrawn: 0 };
  }

  const hasSave = typeof ctx.save === 'function';
  const hasRestore = typeof ctx.restore === 'function';
  if (hasSave) ctx.save();

  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(x, y, effWidth, height);
    ctx.clip();
  }

  ctx.fillStyle = bgColor;
  ctx.fillRect(x, y, effWidth, height);

  if (showBorder) {
    ctx.fillStyle = DEFAULT_BORDER_COLOR;
    ctx.fillRect(x, y, effWidth, 1);
  }

  const gaugeBounds = { x, y, width: effWidth, height };
  const plotRight = x + effWidth;

  const cutoffT = computeDisplayCutoff(series, displayPeriodMin);
  const visible = [];
  let prevBeforeLeft = null;
  let nextAfterRight = null;
  let maxVol = 0;
  let minCvd = Infinity;
  let maxCvd = -Infinity;

  for (let i = 0; i < series.length; i++) {
    const pt = series[i];
    if (!pt || typeof pt !== 'object' || !Number.isFinite(pt.t)) continue;
    if (pt.t < cutoffT) continue;
    const px = timeToX(pt.t);
    if (!Number.isFinite(px)) continue;

    const buyVol = toNonNegativeNumber(pt.buyVol);
    const sellVol = toNonNegativeNumber(pt.sellVol);
    const totalVol = Number.isFinite(pt.totalVol) ? Math.max(0, pt.totalVol) : buyVol + sellVol;
    const cvd = Number(pt.cvd);
    if (!Number.isFinite(cvd)) continue;

    const entry = { t: pt.t, px, buyVol, sellVol, totalVol, cvd };
    if (px < x) {
      if (!prevBeforeLeft || entry.px > prevBeforeLeft.px || (entry.px === prevBeforeLeft.px && entry.t >= prevBeforeLeft.t)) {
        prevBeforeLeft = entry;
      }
      continue;
    }
    if (px > plotRight) {
      if (!nextAfterRight || entry.px < nextAfterRight.px || (entry.px === nextAfterRight.px && entry.t <= nextAfterRight.t)) {
        nextAfterRight = entry;
      }
      continue;
    }

    if (totalVol > maxVol) maxVol = totalVol;
    if (cvd < minCvd) minCvd = cvd;
    if (cvd > maxCvd) maxCvd = cvd;

    visible.push(entry);
  }

  const hasSpanningBridge = visible.length === 0 && Boolean(prevBeforeLeft && nextAfterRight);
  if (visible.length === 0 && !hasSpanningBridge) {
    if (showEmptyState && typeof ctx.fillText === 'function') {
      ctx.font = '11px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = DEFAULT_AXIS_TEXT_COLOR;
      ctx.fillText('CVD 데이터 대기 중', x + 10, y + height / 2);
    }
    if (hasRestore) ctx.restore();
    return { barsDrawn: 0, pointsDrawn: 0 };
  }
  if (hasSpanningBridge) {
    minCvd = Math.min(prevBeforeLeft.cvd, nextAfterRight.cvd);
    maxCvd = Math.max(prevBeforeLeft.cvd, nextAfterRight.cvd);
  }

  // Ensure chronological / left-to-right ordering so CVD never draws backwards diagonal lines.
  let needsSort = false;
  for (let i = 1; i < visible.length; i++) {
    if (visible[i].t < visible[i - 1].t || visible[i].px < visible[i - 1].px) {
      needsSort = true;
      break;
    }
  }
  if (needsSort) {
    visible.sort((a, b) => a.t - b.t || a.px - b.px);
  }

  const useSplitLayout = Boolean(splitLayout || showAxis || showLegend);
  const padTop = Math.min(showLegend ? 14 : 4, height * 0.16);
  const padBottom = Math.min(2, height * 0.04);
  const usableHeight = Math.max(1, height - padTop - padBottom);
  const baseBottom = y + height - padBottom;

  const volMaxHeight = useSplitLayout && showVolume && showCvd ? usableHeight * 0.52 : usableHeight;

  let barsDrawn = 0;
  if (showVolume && maxVol > 0) {
    const barWidth = computeBarWidth(visible, explicitBarWidth);
    const halfBar = barWidth / 2;

    for (let i = 0; i < visible.length; i++) {
      const pt = visible[i];
      if (pt.totalVol <= 0) continue;

      const bx = pt.px - halfBar;
      const buyH = (pt.buyVol / maxVol) * volMaxHeight;
      const sellH = (pt.sellVol / maxVol) * volMaxHeight;

      if (buyH > 0) {
        ctx.fillStyle = buyColor;
        ctx.fillRect(bx, baseBottom - buyH, barWidth, buyH);
      }
      if (sellH > 0) {
        ctx.fillStyle = sellColor;
        ctx.fillRect(bx, baseBottom - buyH - sellH, barWidth, sellH);
      }
      barsDrawn++;
    }
  }

  let pointsDrawn = 0;
  if (showCvd) {
    const cvdRange = maxCvd - minCvd;
    const cvdTop = y + padTop;
    const cvdSpanH = useSplitLayout && showVolume ? Math.max(1, usableHeight * 0.78) : usableHeight;
    const midY = useSplitLayout ? (cvdTop + cvdSpanH / 2) : (y + height / 2);
    const mapCvdY = (cvd) => {
      if (cvdRange <= 0) return midY;
      const ratio = (cvd - minCvd) / cvdRange;
      return (useSplitLayout ? (cvdTop + cvdSpanH) : baseBottom) - ratio * cvdSpanH;
    };

    if (showAxis && typeof ctx.fillText === 'function') {
      ctx.fillStyle = DEFAULT_GRID_COLOR;
      ctx.fillRect(x, Math.round(cvdTop), plotRight - x, 1);
      ctx.fillRect(x, Math.round(cvdTop + cvdSpanH), plotRight - x, 1);
      if (minCvd < 0 && maxCvd > 0) {
        ctx.fillRect(x, Math.round(mapCvdY(0)), plotRight - x, 1);
      }

      ctx.font = '9px monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = DEFAULT_AXIS_TEXT_COLOR;
      ctx.textBaseline = 'top';
      ctx.fillText(formatCvdGaugeValue(maxCvd), x + 4, cvdTop + 1);
      ctx.textBaseline = 'bottom';
      ctx.fillText(formatCvdGaugeValue(minCvd), x + 4, cvdTop + cvdSpanH - 1);
    }

    const linePts = [];
    if (hasSpanningBridge) linePts.push(prevBeforeLeft);
    for (let i = 0; i < visible.length; i++) linePts.push(visible[i]);
    if (hasSpanningBridge) linePts.push(nextAfterRight);

    ctx.beginPath();
    ctx.strokeStyle = cvdColor;
    ctx.lineWidth = Number.isFinite(lineWidth) && lineWidth > 0 ? lineWidth : DEFAULT_CVD_LINE_WIDTH;

    for (let i = 0; i < linePts.length; i++) {
      const py = mapCvdY(linePts[i].cvd);
      if (i === 0) {
        ctx.moveTo(linePts[i].px, py);
      } else {
        if (stepLine) {
          ctx.lineTo(linePts[i].px, mapCvdY(linePts[i - 1].cvd));
        }
        ctx.lineTo(linePts[i].px, py);
      }
    }
    ctx.stroke();
    pointsDrawn = visible.length > 0 ? visible.length : linePts.length;

    const lastPt = visible.length > 0 ? visible[visible.length - 1] : prevBeforeLeft;
    if (showLegend && lastPt && typeof ctx.fillText === 'function') {
      ctx.font = '10px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = DEFAULT_AXIS_TEXT_COLOR;
      const prefix = showVolume ? '거래량 / CVD' : 'CVD';
      ctx.fillText(`${prefix}: ${formatCvdGaugeValue(lastPt.cvd)}`, x + 6, y + 3);
    }

    if (showGauge && lastPt) {
      drawCvdGauge(ctx, lastPt.cvd, minCvd, maxCvd, gaugeBounds);
    }
  } else if (showLegend && showVolume && visible.length > 0 && typeof ctx.fillText === 'function') {
    const lastPt = visible[visible.length - 1];
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = DEFAULT_AXIS_TEXT_COLOR;
    ctx.fillText(`거래량: ${formatCvdGaugeValue(lastPt.totalVol)}`, x + 6, y + 3);
  }

  if (hasRestore) ctx.restore();
  return { barsDrawn, pointsDrawn };
}
