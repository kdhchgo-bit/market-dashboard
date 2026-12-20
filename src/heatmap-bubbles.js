const DEFAULT_MIN_VOLUME = 0;
const DEFAULT_MAX_RADIUS = 26;
const DEFAULT_HARD_MAX_RADIUS = 10;
const DEFAULT_MIN_RADIUS = 2.5;
const DEFAULT_CELL_SIZE = 4;
const DEFAULT_PERCENTILE = 0.9;
const DEFAULT_SCALE_MULTIPLIER = 1.0;
const DEFAULT_AGG_MS = 1000;
const MIN_AGG_MS = 100;
const MAX_AGG_MS = 5000;
const RADIUS_SCALE = 0.65;
const CHART_RADIUS_SCALE = 0.38;
const DEFAULT_OVERLAP_RATIO = 0.78;
const AUTO_FILTER_DENSE_COUNT = 24;
const AUTO_FILTER_REF_RATIO = 0.08;
const FOOTPRINT_COEXIST_DENSE_COUNT = 6;
const FOOTPRINT_COEXIST_REF_RATIO = 0.35;
const MAX_REF_VOLUME_SAMPLES = 2048;
export const DEFAULT_CHART_BUBBLE_OPACITY = 0.36;
export const FOOTPRINT_COEXIST_BUBBLE_OPACITY = 0.22;
const BUCKET_EPS = 1e-9;

const BUY_FILL = 'rgba(34, 197, 94, 0.65)';
const BUY_STROKE = '#4ade80';
const SELL_FILL = 'rgba(239, 68, 68, 0.65)';
const SELL_STROKE = '#f87171';

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function formatBubbleVolume(vol) {
  if (!Number.isFinite(vol) || vol <= 0) return '0';
  if (vol >= 1e6) return `${(vol / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (vol >= 1e3) return `${(vol / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  if (vol >= 100) return String(Math.round(vol));
  if (vol >= 1) return vol.toFixed(2).replace(/\.?0+$/, '');
  return vol.toFixed(3).replace(/\.?0+$/, '');
}

/**
 * Normalize a trade side string into 'buy', 'sell', or null.
 * Matches feeds/heatmap-aggregator.mjs: 'buy'/'ask'/'b' -> 'buy', 'sell'/'bid'/'s' -> 'sell'.
 * @param {*} side
 * @returns {'buy'|'sell'|null}
 */
export function normalizeTradeSide(side) {
  if (typeof side !== 'string') return null;
  const s = side.trim().toLowerCase();
  if (s === 'buy' || s === 'ask' || s === 'b') return 'buy';
  if (s === 'sell' || s === 'bid' || s === 's') return 'sell';
  return null;
}

function roundBucketPrice(value) {
  return Number(value.toPrecision(12));
}

/**
 * Normalize a trade bubble entry into { t, price, buyVol, sellVol, totalVol }.
 * Supports both `{ t, price, buyVol, sellVol }` and `{ t, price, vol, side }`.
 * Returns null if timestamp, price, or volume is invalid/non-positive.
 */
function normalizeBubble(bubble) {
  if (!bubble || typeof bubble !== 'object') return null;
  const t = Number(bubble.t);
  const price = Number(bubble.price);
  if (!Number.isFinite(t) || !Number.isFinite(price)) return null;

  let buyVol = 0;
  let sellVol = 0;

  if (bubble.buyVol != null || bubble.sellVol != null) {
    buyVol = Number.isFinite(Number(bubble.buyVol)) && Number(bubble.buyVol) > 0 ? Number(bubble.buyVol) : 0;
    sellVol = Number.isFinite(Number(bubble.sellVol)) && Number(bubble.sellVol) > 0 ? Number(bubble.sellVol) : 0;
  } else if (bubble.vol != null) {
    const vol = Number(bubble.vol);
    if (Number.isFinite(vol) && vol > 0) {
      const normalizedSide = normalizeTradeSide(bubble.side);
      if (normalizedSide === 'sell') {
        sellVol = vol;
      } else {
        buyVol = vol;
      }
    }
  }

  const totalVol = buyVol + sellVol;
  if (!Number.isFinite(totalVol) || totalVol <= 0) return null;

  return { t, price, buyVol, sellVol, totalVol };
}

/**
 * Aggregate trade bubbles into time/price buckets.
 * Time bucket size `aggMs` is clamped to [100, 5000] ms (defaults to 1000 ms).
 * Passing `aggMs <= 0` or `null` returns normalized bubbles without bucketing.
 *
 * @param {Array<object>} bubbles
 * @param {object} [options]
 * @param {number} [options.aggMs=1000]
 * @param {number} [options.priceStep]
 * @returns {Array<{ t: number, price: number, buyVol: number, sellVol: number, totalVol: number }>}
 */
export function aggregateBubblesByBucket(bubbles, { aggMs, priceStep } = {}) {
  if (!Array.isArray(bubbles) || bubbles.length === 0) return [];

  if (aggMs !== undefined && !(Number.isFinite(Number(aggMs)) && Number(aggMs) > 0)) {
    const passthrough = [];
    for (let i = 0; i < bubbles.length; i++) {
      const norm = normalizeBubble(bubbles[i]);
      if (norm) passthrough.push(norm);
    }
    return passthrough;
  }

  const rawAgg = aggMs === undefined ? DEFAULT_AGG_MS : Number(aggMs);
  const bucketMs = Math.max(MIN_AGG_MS, Math.min(MAX_AGG_MS, rawAgg));
  const step = Number.isFinite(Number(priceStep)) && Number(priceStep) > 0 ? Number(priceStep) : 0;

  const buckets = new Map();
  for (let i = 0; i < bubbles.length; i++) {
    const b = normalizeBubble(bubbles[i]);
    if (!b) continue;

    const bucketT = Math.floor(b.t / bucketMs) * bucketMs;
    const bucketPrice = step > 0
      ? roundBucketPrice(Math.floor(b.price / step + BUCKET_EPS) * step)
      : b.price;
    const key = `${bucketT}:${bucketPrice}`;

    let entry = buckets.get(key);
    if (!entry) {
      entry = {
        t: bucketT,
        price: bucketPrice,
        buyVol: 0,
        sellVol: 0,
        totalVol: 0,
      };
      buckets.set(key, entry);
    }
    entry.buyVol += b.buyVol;
    entry.sellVol += b.sellVol;
    entry.totalVol += b.totalVol;
  }

  return Array.from(buckets.values()).sort((a, b) => a.t - b.t || a.price - b.price);
}

/**
 * Compute reference volume for bubble radius scaling using the given percentile (default 0.9).
 * @param {Array<object>} bubbles
 * @param {number} [percentile=0.9]
 * @returns {number}
 */
export function computeBubbleRefVolume(bubbles, percentile = DEFAULT_PERCENTILE) {
  if (!Array.isArray(bubbles) || bubbles.length === 0) return 0;

  const stride = bubbles.length > MAX_REF_VOLUME_SAMPLES
    ? Math.ceil(bubbles.length / MAX_REF_VOLUME_SAMPLES)
    : 1;
  const volumes = [];
  for (let i = 0; i < bubbles.length; i += stride) {
    const norm = normalizeBubble(bubbles[i]);
    if (norm) volumes.push(norm.totalVol);
  }
  if (volumes.length === 0) return 0;

  volumes.sort((a, b) => a - b);
  const rawP = Number.isFinite(percentile) ? percentile : DEFAULT_PERCENTILE;
  const p = Math.max(0, Math.min(1, rawP));
  const pos = (volumes.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return volumes[lo];
  return volumes[lo] + (volumes[hi] - volumes[lo]) * (pos - lo);
}

/**
 * Estimate horizontal zoom scale factor from barSpacing, explicit zoomScale,
 * or median pixel spacing between distinct visible bubble timestamps.
 */
function resolveZoomFactor({ zoomScale, barSpacing, normalized, timeToX, isChartMode }) {
  if (Number.isFinite(zoomScale) && zoomScale > 0) {
    return clamp(zoomScale, 0.45, 1.35);
  }
  if (Number.isFinite(barSpacing) && barSpacing > 0) {
    return clamp(Math.sqrt(barSpacing / 12), 0.45, 1.25);
  }
  if (!isChartMode) {
    return 1.0;
  }

  // Infer X-axis density from distinct visible timestamps when barSpacing is omitted
  const xs = [];
  let prevT = NaN;
  const step = Math.max(1, Math.floor(normalized.length / 48));
  for (let i = 0; i < normalized.length; i += step) {
    const t = normalized[i].t;
    if (t === prevT) continue;
    prevT = t;
    const x = timeToX(t);
    if (Number.isFinite(x)) xs.push(x);
  }
  if (xs.length < 3) return 0.85;

  xs.sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < xs.length; i++) {
    const dx = xs[i] - xs[i - 1];
    if (dx > 0.25) gaps.push(dx);
  }
  if (gaps.length === 0) return 0.7;

  gaps.sort((a, b) => a - b);
  const medianDx = gaps[Math.floor(gaps.length / 2)];
  return clamp(Math.sqrt(medianDx / 12), 0.5, 1.15);
}

/**
 * Render trade bubbles onto a 2D canvas context.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {Array<object>} bubbles
 * @param {object} [options]
 * @param {(t: number) => number} options.timeToX
 * @param {(price: number) => number} options.priceToY
 * @param {number} [options.plotWidth]
 * @param {number} [options.plotHeight]
 * @param {number} [options.minVolume=0]
 * @param {number} [options.maxRadius=26]
 * @param {number} [options.minRadius=2.5]
 * @param {number} [options.maxRadiusCap] Hard upper radius cap (defaults to 10 * clamp(bubbleScale, 0.5, 1.45) in chart mode)
 * @param {number} [options.refVolume]
 * @param {number|false} [options.cellSize=4] Pass 0 or false to disable overlap deduplication
 * @param {number} [options.overlapRatio] Minimum center distance ratio `(r1 + r2) * overlapRatio` for overlap mitigation
 * @param {number} [options.aggMs] Optional bucket aggregation window in ms (clamped 100–5000)
 * @param {number} [options.priceStep] Optional price bucket step used with aggMs
 * @param {number} [options.scaleMultiplier=1.0] Multiplier for bubble radius scaling
 * @param {number} [options.bubbleScale] Chart-mode bubble scale (prevents double-scaling when maxRadius is pre-scaled)
 * @param {number} [options.barSpacing] Chart bar spacing in px for zoom-level radius adaptation
 * @param {number} [options.zoomScale] Explicit zoom multiplier
 * @param {number} [options.opacity] Optional globalAlpha multiplier (0..1) so candles/heatmap remain visible
 * @param {boolean} [options.showLatestLabel] Draw compact volume label with leader line next to the latest bubble
 * @param {number} [options.midPrice] Reference mid price for rangePct filtering
 * @param {number} [options.rangePct] Allowed ±percentage around midPrice
 * @returns {number} Number of bubbles drawn
 */
export function drawTradeBubbles(
  ctx,
  bubbles,
  {
    timeToX,
    priceToY,
    plotWidth,
    plotHeight,
    minVolume = DEFAULT_MIN_VOLUME,
    maxRadius = DEFAULT_MAX_RADIUS,
    minRadius = DEFAULT_MIN_RADIUS,
    maxRadiusCap,
    refVolume,
    cellSize = DEFAULT_CELL_SIZE,
    overlapRatio,
    aggMs,
    priceStep,
    scaleMultiplier = DEFAULT_SCALE_MULTIPLIER,
    bubbleScale,
    barSpacing,
    zoomScale,
    opacity,
    showLatestLabel,
    midPrice,
    rangePct,
    visibleStartMs,
    visibleEndMs,
    footprintCoexist = false,
  } = {},
) {
  if (!ctx || typeof timeToX !== 'function' || typeof priceToY !== 'function') return 0;
  if (!Array.isArray(bubbles) || bubbles.length === 0) return 0;

  const isChartMode = Number.isFinite(bubbleScale) && bubbleScale > 0;
  const isFootprintCoexist = Boolean(footprintCoexist);
  const minVolInput = Number.isFinite(minVolume) && minVolume > 0 ? minVolume : 0;
  const minR = Number.isFinite(minRadius) && minRadius >= 0 ? minRadius : DEFAULT_MIN_RADIUS;
  const maxR = Number.isFinite(maxRadius) && maxRadius >= minR ? maxRadius : Math.max(minR, DEFAULT_MAX_RADIUS);
  const disableGrid = cellSize === 0 || cellSize === false;
  const gridCell = disableGrid
    ? 0
    : (Number.isFinite(cellSize) && cellSize > 0 ? cellSize : DEFAULT_CELL_SIZE);
  const mult = Number.isFinite(scaleMultiplier) && scaleMultiplier > 0
    ? scaleMultiplier
    : DEFAULT_SCALE_MULTIPLIER;

  const hasTimeWindow = Number.isFinite(visibleStartMs) || Number.isFinite(visibleEndMs);
  const winStart = Number.isFinite(visibleStartMs) ? visibleStartMs : -Infinity;
  const winEnd = Number.isFinite(visibleEndMs) ? visibleEndMs : Infinity;

  let sourceBubbles = bubbles;
  if (hasTimeWindow && bubbles.length > 64) {
    // Fast binary search slice when bubbles are monotonically time-ordered
    const firstT = Number(bubbles[0]?.t);
    const lastT = Number(bubbles[bubbles.length - 1]?.t);
    const midT = Number(bubbles[bubbles.length >>> 1]?.t);
    if (Number.isFinite(firstT) && Number.isFinite(midT) && Number.isFinite(lastT) && firstT <= midT && midT <= lastT) {
      let lo = 0;
      let hi = bubbles.length;
      if (Number.isFinite(visibleStartMs)) {
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (Number(bubbles[mid]?.t) < winStart) lo = mid + 1;
          else hi = mid;
        }
      }
      const sliceStart = Math.max(0, lo);
      let sliceEnd = bubbles.length;
      if (Number.isFinite(visibleEndMs)) {
        let rLo = sliceStart;
        let rHi = bubbles.length;
        while (rLo < rHi) {
          const mid = (rLo + rHi) >>> 1;
          if (Number(bubbles[mid]?.t) <= winEnd) rLo = mid + 1;
          else rHi = mid;
        }
        sliceEnd = rLo;
      }
      sourceBubbles = sliceStart >= sliceEnd ? [] : bubbles.slice(sliceStart, sliceEnd);
    }
  }
  if (sourceBubbles.length === 0) return 0;

  const hasAgg = Number.isFinite(aggMs) && aggMs > 0;
  const workingBubbles = hasAgg ? aggregateBubblesByBucket(sourceBubbles, { aggMs, priceStep }) : sourceBubbles;

  const hasRangeFilter = Number.isFinite(midPrice) && midPrice > 0
    && Number.isFinite(rangePct) && rangePct > 0;
  const minPrice = hasRangeFilter ? midPrice * (1 - rangePct / 100) : -Infinity;
  const maxPrice = hasRangeFilter ? midPrice * (1 + rangePct / 100) : Infinity;

  const normalized = [];
  for (let i = 0; i < workingBubbles.length; i++) {
    const raw = workingBubbles[i];
    if (hasTimeWindow) {
      const rt = Number(raw?.t);
      if (Number.isFinite(rt) && (rt < winStart || rt > winEnd)) continue;
    }
    const b = normalizeBubble(raw);
    if (!b) continue;
    if (hasRangeFilter && (b.price < minPrice || b.price > maxPrice)) continue;
    normalized.push(b);
  }
  if (normalized.length === 0) return 0;

  const computedRef = Number.isFinite(refVolume) && refVolume > 0
    ? refVolume
    : computeBubbleRefVolume(normalized);
  const safeRef = computedRef > 0 ? computedRef : 1;

  // 차트 모드에서 minVolume=0(자동)이면 소량 노이즈 체결을 자동 제외해 캔들/풋프린트 가독성을 유지한다.
  const denseCount = isFootprintCoexist ? FOOTPRINT_COEXIST_DENSE_COUNT : AUTO_FILTER_DENSE_COUNT;
  const refRatio = isFootprintCoexist ? FOOTPRINT_COEXIST_REF_RATIO : AUTO_FILTER_REF_RATIO;
  const effectiveMinVol = minVolInput > 0
    ? minVolInput
    : (isChartMode && normalized.length > denseCount ? safeRef * refRatio : 0);

  const zoomFactor = resolveZoomFactor({
    zoomScale,
    barSpacing,
    normalized,
    timeToX,
    isChartMode,
  });

  const spacingCap = isChartMode && Number.isFinite(barSpacing) && barSpacing > 0
    ? clamp(barSpacing * 1.2, 5, DEFAULT_HARD_MAX_RADIUS)
    : DEFAULT_HARD_MAX_RADIUS;
  const explicitCap = Number.isFinite(maxRadiusCap) && maxRadiusCap > 0
    ? maxRadiusCap
    : (isChartMode ? spacingCap * clamp(bubbleScale, 0.5, 1.45) : maxR);
  const hardMaxR = Math.max(minR, Math.min(maxR, explicitCap));
  const effRadiusScale = isChartMode ? CHART_RADIUS_SCALE : RADIUS_SCALE;

  const hasWidth = Number.isFinite(plotWidth) && plotWidth > 0;
  const hasHeight = Number.isFinite(plotHeight) && plotHeight > 0;

  // Deduplicate bubbles within the same pixel cell (default 4x4px) unless cellSize is 0/false.
  const cellWinners = disableGrid ? null : new Map();
  const ungrouped = disableGrid ? [] : null;

  for (let i = 0; i < normalized.length; i++) {
    const b = normalized[i];
    if (b.totalVol < effectiveMinVol) continue;

    const x = timeToX(b.t);
    const y = priceToY(b.price);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;

    const rawRadius = maxR * effRadiusScale * mult * zoomFactor * Math.sqrt(b.totalVol / safeRef);
    const radius = Math.max(minR, Math.min(hardMaxR, rawRadius));

    if (hasWidth && (x + radius < 0 || x - radius > plotWidth)) continue;
    if (hasHeight && (y + radius < 0 || y - radius > plotHeight)) continue;

    const entry = {
      t: b.t,
      x,
      y,
      radius,
      totalVol: b.totalVol,
      isBuy: b.buyVol >= b.sellVol,
    };

    if (disableGrid) {
      ungrouped.push(entry);
    } else {
      const cx = Math.floor(x / gridCell);
      const cy = Math.floor(y / gridCell);
      const key = `${cx},${cy}`;
      const existing = cellWinners.get(key);
      if (!existing || b.totalVol > existing.totalVol) {
        cellWinners.set(key, entry);
      }
    }
  }

  let toDraw = disableGrid ? ungrouped : Array.from(cellWinners.values());
  if (toDraw.length === 0) return 0;

  // Spatial overlap mitigation: keep largest bubbles and suppress heavily overlapping smaller ones
  const effOverlapRatio = Number.isFinite(overlapRatio)
    ? overlapRatio
    : (isChartMode ? DEFAULT_OVERLAP_RATIO : 0);

  if (!disableGrid && effOverlapRatio > 0 && toDraw.length > 1) {
    toDraw.sort((a, b) => b.totalVol - a.totalVol);
    const accepted = [];
    for (let i = 0; i < toDraw.length; i++) {
      const cand = toDraw[i];
      let occluded = false;
      for (let j = 0; j < accepted.length; j++) {
        const prev = accepted[j];
        const minDist = (cand.radius + prev.radius) * effOverlapRatio;
        const dx = cand.x - prev.x;
        const dy = cand.y - prev.y;
        if (dx * dx + dy * dy < minDist * minDist) {
          occluded = true;
          break;
        }
      }
      if (!occluded) {
        accepted.push(cand);
      }
    }
    toDraw = accepted;
  }

  // Draw smaller bubbles first so larger bubbles render cleanly on top.
  toDraw.sort((a, b) => a.totalVol - b.totalVol);

  if (typeof ctx.save === 'function') ctx.save();
  ctx.lineWidth = isChartMode ? 1.1 : 1;

  const hasCustomAlpha = Number.isFinite(opacity) && opacity > 0 && opacity <= 1;
  const rawFillAlpha = hasCustomAlpha ? opacity : (isChartMode ? DEFAULT_CHART_BUBBLE_OPACITY : 1);
  const baseFillAlpha = isFootprintCoexist ? Math.min(rawFillAlpha, FOOTPRINT_COEXIST_BUBBLE_OPACITY) : rawFillAlpha;
  const hasGlobalAlpha = 'globalAlpha' in ctx || isChartMode || hasCustomAlpha || isFootprintCoexist;

  let latestItem = null;
  for (let i = 0; i < toDraw.length; i++) {
    const item = toDraw[i];
    if (!latestItem || item.t > latestItem.t || (item.t === latestItem.t && item.x > latestItem.x)) {
      latestItem = item;
    }

    if (hasGlobalAlpha) {
      const sizeBoost = clamp(item.radius / Math.max(1, hardMaxR), 0, 1) * (isFootprintCoexist ? 0.08 : 0.12);
      ctx.globalAlpha = clamp(baseFillAlpha + sizeBoost, isFootprintCoexist ? 0.12 : 0.15, isFootprintCoexist ? 0.34 : 0.85);
    }

    ctx.beginPath();
    ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2);
    ctx.fillStyle = item.isBuy ? BUY_FILL : SELL_FILL;
    ctx.fill();

    if (hasGlobalAlpha) {
      ctx.globalAlpha = isFootprintCoexist
        ? clamp(baseFillAlpha + 0.18, 0.26, 0.48)
        : clamp(baseFillAlpha + 0.26, 0.45, 0.92);
    }
    ctx.strokeStyle = item.isBuy ? BUY_STROKE : SELL_STROKE;
    ctx.stroke();
  }

  // 최신 체결 거품 라벨: 대상 거품 강조 링 + 짧은 연결선 + 배경 배지로 어떤 거품의 수량인지 명확히 연결한다.
  const shouldLabelLatest = typeof showLatestLabel === 'boolean' ? showLatestLabel : isChartMode;
  if (shouldLabelLatest && latestItem && typeof ctx.fillText === 'function') {
    const labelText = formatBubbleVolume(latestItem.totalVol);
    const accent = latestItem.isBuy ? '#86efac' : '#fca5a5';
    const borderColor = latestItem.isBuy ? 'rgba(74, 222, 128, 0.72)' : 'rgba(248, 113, 113, 0.72)';

    if (hasGlobalAlpha) ctx.globalAlpha = 0.94;
    ctx.font = 'bold 10px monospace';
    ctx.textBaseline = 'middle';
    const textW = typeof ctx.measureText === 'function'
      ? Math.ceil(ctx.measureText(labelText).width)
      : labelText.length * 6;
    const pillW = Math.max(36, textW + 10);
    const pillH = 16;
    const gap = 8;
    const placeLeft = hasWidth && latestItem.x + latestItem.radius + gap + pillW + 4 > plotWidth;
    const edgeX = placeLeft ? latestItem.x - latestItem.radius - 1.5 : latestItem.x + latestItem.radius + 1.5;
    const pillX = placeLeft
      ? Math.max(2, latestItem.x - latestItem.radius - gap - pillW)
      : Math.min(hasWidth ? plotWidth - pillW - 2 : latestItem.x + latestItem.radius + gap, latestItem.x + latestItem.radius + gap);
    const pillY = clamp(
      Math.round(latestItem.y - pillH / 2),
      2,
      hasHeight ? Math.max(2, plotHeight - pillH - 2) : Math.round(latestItem.y - pillH / 2),
    );
    const connEndX = placeLeft ? pillX + pillW : pillX;

    if (typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      ctx.beginPath();
      ctx.moveTo(edgeX, latestItem.y);
      ctx.lineTo(connEndX, pillY + pillH / 2);
      ctx.lineWidth = 1;
      ctx.strokeStyle = borderColor;
      ctx.stroke();
    }

    if (typeof ctx.fillRect === 'function') {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.86)';
      ctx.fillRect(pillX, pillY, pillW, pillH);
    }
    if (typeof ctx.strokeRect === 'function') {
      ctx.lineWidth = 1;
      ctx.strokeStyle = borderColor;
      ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = accent;
    ctx.fillText(labelText, pillX + pillW / 2, pillY + pillH / 2);
  }

  if (typeof ctx.restore === 'function') ctx.restore();

  return toDraw.length;
}
