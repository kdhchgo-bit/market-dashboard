import { bookToColumn, DomHeatmap } from '/vendor/open-dom-heatmap/index.js';
import { deskClient } from './desk-client.js';
import {
  BOOKMAP_STOPS,
  buildBookmapPalette,
  computeVisibleScaleRange,
  normalizeVolumeToStep,
} from './heatmap-colormap.js';
import { drawTradeBubbles } from './heatmap-bubbles.js';
import { computeCvdSeries, drawVolumeCvdSubpanel } from './heatmap-subpanel.js';
import { createHeatmapGlAdapter } from './heatmap-gl-adapter.js';
import { priceStep } from './market-data.js';
let mountHeatmapProFn = null;
let aggregateTradesToBubblesFn = null;
let deriveCvdFromBubblesFn = null;
try {
  const proMod = await import('./heatmap-pro/index.js');
  if (typeof proMod?.mountHeatmapPro === 'function') {
    mountHeatmapProFn = proMod.mountHeatmapPro;
  }
  if (typeof proMod?.aggregateTradesToBubbles === 'function') {
    aggregateTradesToBubblesFn = proMod.aggregateTradesToBubbles;
  }
  if (typeof proMod?.deriveCvdFromBubbles === 'function') {
    deriveCvdFromBubblesFn = proMod.deriveCvdFromBubbles;
  }
} catch {
  mountHeatmapProFn = null;
}

function coerceFloat32Array(raw) {
  if (!raw) return null;
  if (raw instanceof Float32Array) return raw;
  if (Array.isArray(raw) || ArrayBuffer.isView(raw)) {
    return raw.length > 0 ? Float32Array.from(raw) : null;
  }
  if (typeof raw === 'object') {
    const keys = Object.keys(raw);
    if (keys.length === 0) return null;
    let maxIdx = -1;
    for (let i = 0; i < keys.length; i++) {
      const idx = Number(keys[i]);
      if (Number.isInteger(idx) && idx >= 0 && idx > maxIdx) maxIdx = idx;
    }
    if (maxIdx < 0) return null;
    const out = new Float32Array(maxIdx + 1);
    for (let i = 0; i < keys.length; i++) {
      const idx = Number(keys[i]);
      if (Number.isInteger(idx) && idx >= 0) {
        const val = Number(raw[keys[i]]);
        if (Number.isFinite(val) && val > 0) out[idx] = val;
      }
    }
    return out;
  }
  return null;
}

const samplePeriod = 1500;
const savedColumns = 480;
const minSavedWindowMs = 30 * 60_000;
const defaultHistoryWindowMs = 6 * 3600_000;
const historyFetchTimeoutMs = 6000;
const liveWatchdogMs = 8000;
const maxBubbles = 4000;
const maxCvdPoints = 1600;
const storageKey = 'market-desk-depth-v1';
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', timeStyle: 'medium' });
const byId = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
const bookmapPalette = buildBookmapPalette();
const opaqueBookmapPalette = buildBookmapPalette({
  minAlpha: 1,
  maxAlpha: 1,
  gamma: 0.78,
  gain: 1.05,
});
const [, bgR, bgG, bgB] = BOOKMAP_STOPS[0];
const bookmapBackground = `rgb(${bgR}, ${bgG}, ${bgB})`;

export function roundPrice(v) {
  return Number(Number(v).toPrecision(12));
}

function decimalsForStep(step) {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const clean = Number(step.toPrecision(12));
  const str = String(clean);
  if (str.includes('e-')) {
    const exp = Number(str.split('e-')[1]);
    return Number.isFinite(exp) ? Math.min(8, Math.max(0, exp)) : 2;
  }
  const dot = str.indexOf('.');
  return dot >= 0 ? Math.min(8, str.length - dot - 1) : 0;
}

export function formatPriceForBucket(price, bucket) {
  if (!Number.isFinite(price)) return '';
  const step = Number.isFinite(bucket) && bucket > 0 ? bucket : 0.01;
  const dec = decimalsForStep(step);
  const snapped = roundPrice(Math.round(price / step) * step);
  return snapped.toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

function computeNicePriceStep(rawStep, bucket) {
  const minStep = Number.isFinite(bucket) && bucket > 0 ? bucket : 1e-6;
  const target = Math.max(minStep, Number.isFinite(rawStep) && rawStep > 0 ? rawStep : minStep);
  const exp = Math.floor(Math.log10(target));
  const pow = 10 ** exp;
  const frac = target / pow;
  let nice = 1;
  if (frac > 5) nice = 10;
  else if (frac > 2) nice = 5;
  else if (frac > 1) nice = 2;
  const candidate = roundPrice(nice * pow);
  if (candidate < minStep) return minStep;
  const snapped = roundPrice(Math.round(candidate / minStep) * minStep);
  return snapped > 0 ? snapped : minStep;
}

function formatCompactQty(qty) {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1e6) return `${(qty / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (qty >= 1e3) return `${(qty / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  if (qty >= 100) return String(Math.round(qty));
  if (qty >= 1) return qty.toFixed(2).replace(/\.?0+$/, '');
  return qty.toFixed(3).replace(/\.?0+$/, '');
}

function bucketsMatch(a, b) {
  if (!(a > 0) || !(b > 0)) return false;
  return Math.abs(a - b) <= Math.max(1e-12, Math.max(a, b) * 1e-6);
}

export function findLastPositiveIndex(values) {
  for (let i = values.length - 1; i >= 0; i -= 1) {
    if (values[i] > 0) return i;
  }
  return -1;
}

function extractBestBidAskFromColumn(col, bucket) {
  if (!col || !col.v || !col.v.length || !(bucket > 0)) {
    return { bestBid: NaN, bestAsk: NaN };
  }
  if (Number.isFinite(col.bestBid) && col.bestBid > 0 && Number.isFinite(col.bestAsk) && col.bestAsk > 0) {
    return { bestBid: col.bestBid, bestAsk: col.bestAsk };
  }
  const kb = col.kb | 0;
  const mid = Number(col.mid);
  const v = col.v;
  if (!(mid > 0)) {
    const first = v.findIndex(q => q > 0);
    const last = findLastPositiveIndex(v);
    if (first < 0 || last < 0) return { bestBid: NaN, bestAsk: NaN };
    const midIdx = Math.floor((first + last) / 2);
    return {
      bestBid: roundPrice((kb + midIdx) * bucket),
      bestAsk: roundPrice((kb + Math.min(last, midIdx + 1)) * bucket),
    };
  }
  const midKb = mid / bucket;
  let bestBid = NaN;
  let bestAsk = NaN;
  const splitIdx = Math.floor(midKb) - kb;
  for (let i = Math.min(v.length - 1, splitIdx); i >= 0; i -= 1) {
    if (v[i] > 0) {
      bestBid = roundPrice((kb + i) * bucket);
      break;
    }
  }
  for (let i = Math.max(0, Math.ceil(midKb) - kb); i < v.length; i += 1) {
    if (v[i] > 0) {
      bestAsk = roundPrice((kb + i) * bucket);
      break;
    }
  }
  if (!Number.isFinite(bestBid)) bestBid = roundPrice(mid);
  if (!Number.isFinite(bestAsk)) bestAsk = roundPrice(mid);
  return { bestBid, bestAsk };
}

function extractCobLevelsFromSnapshot(snapshot, latestCol, bucket) {
  const bids = [];
  const asks = [];
  if (snapshot && (Array.isArray(snapshot.bids) || Array.isArray(snapshot.asks))) {
    if (Array.isArray(snapshot.bids)) {
      for (let i = 0; i < snapshot.bids.length; i += 1) {
        const p = Number(snapshot.bids[i]?.[0]);
        const q = Number(snapshot.bids[i]?.[1]);
        if (p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q)) {
          bids.push([p, q]);
        }
      }
    }
    if (Array.isArray(snapshot.asks)) {
      for (let i = 0; i < snapshot.asks.length; i += 1) {
        const p = Number(snapshot.asks[i]?.[0]);
        const q = Number(snapshot.asks[i]?.[1]);
        if (p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q)) {
          asks.push([p, q]);
        }
      }
    }
    if (bids.length > 0 || asks.length > 0) {
      return { bids, asks };
    }
  }
  if (latestCol && latestCol.v && latestCol.v.length > 0 && bucket > 0) {
    const kb = latestCol.kb | 0;
    const mid = Number(latestCol.mid);
    for (let i = 0; i < latestCol.v.length; i += 1) {
      const q = latestCol.v[i];
      if (!(q > 0)) continue;
      const p = roundPrice((kb + i) * bucket);
      if (Number.isFinite(mid) && p >= mid) asks.push([p, q]);
      else bids.push([p, q]);
    }
  }
  return { bids, asks };
}

function createTimeToX(view, fallbackPeriod) {
  const cols = Array.isArray(view?.cols) ? view.cols : [];
  const end = Number.isFinite(view?.end) ? Math.min(view.end, cols.length - 1) : cols.length - 1;
  const timed = [];
  for (let i = 0; i <= end; i += 1) {
    const t = cols[i]?.observed;
    if (Number.isFinite(t)) timed.push({ i, t });
  }
  if (timed.length === 0) return () => NaN;

  const colW = Number.isFinite(view?.colW) && view.colW > 0 ? view.colW : 4;
  const stepMs = Number.isFinite(fallbackPeriod) && fallbackPeriod > 0 ? fallbackPeriod : samplePeriod;

  return t => {
    if (!Number.isFinite(t)) return NaN;
    if (timed.length === 1) {
      const only = timed[0];
      return view.xOfIndex(only.i) + ((t - only.t) / stepMs) * colW;
    }
    if (t <= timed[0].t) {
      const a = timed[0], b = timed[1];
      const dt = b.t - a.t;
      const x0 = view.xOfIndex(a.i);
      return dt > 0 ? x0 + ((t - a.t) / dt) * (view.xOfIndex(b.i) - x0) : x0;
    }
    const lastIdx = timed.length - 1;
    if (t >= timed[lastIdx].t) {
      const a = timed[lastIdx - 1], b = timed[lastIdx];
      const dt = b.t - a.t;
      const x1 = view.xOfIndex(b.i);
      return dt > 0 ? x1 + ((t - b.t) / dt) * (x1 - view.xOfIndex(a.i)) : x1;
    }
    let lo = 0, hi = lastIdx;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (timed[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = timed[lo], b = timed[hi];
    const dt = b.t - a.t;
    const x0 = view.xOfIndex(a.i);
    if (dt <= 0) return x0;
    return x0 + ((t - a.t) / dt) * (view.xOfIndex(b.i) - x0);
  };
}

function createPriceToY(view) {
  if (typeof view?.yOfPrice === 'function') {
    return price => view.yOfPrice(price);
  }
  if (typeof view?.priceOfY === 'function') {
    const p0 = view.priceOfY(0);
    const p1 = view.priceOfY(1);
    const slope = p0 - p1;
    if (Number.isFinite(p0) && Number.isFinite(slope) && slope !== 0) {
      return price => (p0 - price) / slope;
    }
  }
  return () => NaN;
}

function bubbleKey(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const t = Number(entry.t);
  const price = Number(entry.price);
  if (!Number.isFinite(t) || !Number.isFinite(price)) return null;
  return `${t}:${roundPrice(price)}`;
}

function mergeBubbles(current, incoming, isSnapshot) {
  if (!Array.isArray(incoming)) return current;
  const byKey = new Map();
  if (!isSnapshot && Array.isArray(current)) {
    for (let i = 0; i < current.length; i += 1) {
      const key = bubbleKey(current[i]);
      if (key) byKey.set(key, current[i]);
    }
  }
  for (let i = 0; i < incoming.length; i += 1) {
    const key = bubbleKey(incoming[i]);
    if (key) byKey.set(key, incoming[i]);
  }
  const merged = Array.from(byKey.values());
  merged.sort((a, b) => Number(a.t) - Number(b.t) || Number(a.price) - Number(b.price));
  return merged.length > maxBubbles ? merged.slice(merged.length - maxBubbles) : merged;
}

function normalizeCvdEntry(entry, prevCvd) {
  if (!entry || typeof entry !== 'object') return null;
  const t = Number(entry.t);
  if (!Number.isFinite(t)) return null;
  const buyVol = Number.isFinite(Number(entry.buyVol)) && Number(entry.buyVol) > 0 ? Number(entry.buyVol) : 0;
  const sellVol = Number.isFinite(Number(entry.sellVol)) && Number(entry.sellVol) > 0 ? Number(entry.sellVol) : 0;
  const totalVol = Number.isFinite(Number(entry.totalVol)) && Number(entry.totalVol) >= 0 ? Number(entry.totalVol) : buyVol + sellVol;
  const delta = Number.isFinite(Number(entry.delta)) ? Number(entry.delta) : buyVol - sellVol;
  const cvd = Number.isFinite(Number(entry.cvd)) ? Number(entry.cvd) : prevCvd + delta;
  return { t, buyVol, sellVol, totalVol, delta, cvd };
}

function mergeCvdSeries(current, incoming, isSnapshot) {
  if (!Array.isArray(incoming)) return current;
  const byTime = new Map();
  if (!isSnapshot && Array.isArray(current)) {
    for (let i = 0; i < current.length; i += 1) {
      const pt = current[i];
      if (pt && Number.isFinite(Number(pt.t))) {
        byTime.set(Number(pt.t), pt);
      }
    }
  }
  for (let i = 0; i < incoming.length; i += 1) {
    const pt = incoming[i];
    if (pt && Number.isFinite(Number(pt.t))) {
      byTime.set(Number(pt.t), pt);
    }
  }
  const sortedRaw = Array.from(byTime.values()).sort((a, b) => Number(a.t) - Number(b.t));
  if (sortedRaw.length === 0) return [];

  const allHaveExplicitCvd = sortedRaw.every(pt => pt && Number.isFinite(Number(pt.cvd)));
  if (!allHaveExplicitCvd && isSnapshot) {
    const computed = computeCvdSeries(sortedRaw);
    return computed.length > maxCvdPoints ? computed.slice(computed.length - maxCvdPoints) : computed;
  }

  const next = [];
  let running = 0;
  for (let i = 0; i < sortedRaw.length; i += 1) {
    const norm = normalizeCvdEntry(sortedRaw[i], running);
    if (!norm) continue;
    running = norm.cvd;
    next.push(norm);
  }
  return next.length > maxCvdPoints ? next.slice(next.length - maxCvdPoints) : next;
}

function drawBookmapLiquidity2D(ctx, view, {
  bucket,
  heatWidth,
  plotHeight,
  visStart,
  visEnd,
  scale,
}) {
  if (!ctx || typeof ctx.fillRect !== 'function') return;
  const cols = view.cols;
  const colW = Number.isFinite(view.colW) && view.colW > 0 ? view.colW : 4;
  const priceToY = createPriceToY(view);
  const yPriceMax = view.priceOfY(0);
  const yPriceMin = view.priceOfY(plotHeight);
  if (!Number.isFinite(yPriceMax) || !Number.isFinite(yPriceMin) || yPriceMax <= yPriceMin) return;

  ctx.fillStyle = bookmapBackground;
  ctx.fillRect(0, 0, heatWidth, plotHeight);

  const pxPerPrice = plotHeight / (yPriceMax - yPriceMin);
  const bucketPxH = Math.max(1, bucket * pxPerPrice);
  const drawCellH = Math.max(1.2, Math.ceil(bucketPxH + 0.5));
  const lut = opaqueBookmapPalette.css;
  const scaleHigh = scale && scale.high > 0 ? scale.high : 1;
  const scaleLow = scale && scale.low > 0 && scale.low < scaleHigh ? scale.low : 0;

  let lastValidCol = null;
  let gapRun = 0;

  const colStep = colW < 1 ? Math.max(1, Math.floor(1 / colW)) : 1;
  const drawColW = Math.max(1, Math.ceil(colW * colStep + 0.5));

  for (let i = visStart; i <= visEnd; i += colStep) {
    const rawCol = cols[i];
    let col = rawCol;
    let decay = 1;
    if (!col || (!col.v && !col.far)) {
      gapRun += 1;
      if (lastValidCol && gapRun <= 3) {
        col = lastValidCol;
        decay = 0.88 ** gapRun;
      } else {
        continue;
      }
    } else {
      lastValidCol = col;
      gapRun = 0;
    }

    const x0 = view.xOfIndex(i);
    if (!Number.isFinite(x0) || x0 + drawColW < 0 || x0 >= heatWidth) continue;
    const clippedX = Math.max(0, x0);
    const clippedW = Math.min(heatWidth, x0 + drawColW) - clippedX;
    if (clippedW <= 0) continue;

    // 1. Far depth bands (beyond near grid, e.g., ±5% to ±15%)
    const far = col.far;
    if (far && Number.isFinite(far.step) && far.step > 0) {
      const farStep = far.step;
      const farCellH = Math.max(2, Math.ceil(farStep * pxPerPrice + 0.5));
      const drawFarList = list => {
        if (!Array.isArray(list)) return;
        for (let j = 0; j < list.length; j += 1) {
          const entry = list[j];
          if (!Array.isArray(entry) || entry.length < 2) continue;
          const p = (entry[0] | 0) * farStep;
          const qty = entry[1] * decay;
          if (!(qty > 0) || p + farStep < yPriceMin || p > yPriceMax) continue;
          const step = normalizeVolumeToStep(qty, scaleHigh, {
            logMin: scaleLow,
            gamma: 0.78,
            gain: 1.05,
            logScale: true,
          });
          if (step <= 0) continue;
          const yTop = priceToY(p + farStep);
          if (!Number.isFinite(yTop) || yTop > plotHeight || yTop + farCellH < 0) continue;
          ctx.fillStyle = lut[step];
          ctx.fillRect(clippedX, yTop, clippedW, farCellH);
        }
      };
      drawFarList(far.bids);
      drawFarList(far.asks);
    }

    // 2. Near-mid detailed liquidity buckets
    const v = col.v;
    if (v && v.length > 0) {
      const kb = col.kb | 0;
      const minIdx = Math.max(0, Math.floor(yPriceMin / bucket) - kb - 1);
      const maxIdx = Math.min(v.length - 1, Math.ceil(yPriceMax / bucket) - kb + 1);
      if (bucketPxH < 1) {
        const rowMax = new Map();
        for (let k = minIdx; k <= maxIdx; k += 1) {
          const vol = v[k] * decay;
          if (!(vol > 0)) continue;
          const p = (kb + k) * bucket;
          const py = Math.floor(priceToY(p));
          if (py < 0 || py >= plotHeight) continue;
          const prev = rowMax.get(py) ?? 0;
          if (vol > prev) rowMax.set(py, vol);
        }
        for (const [py, vol] of rowMax.entries()) {
          const step = normalizeVolumeToStep(vol, scaleHigh, {
            logMin: scaleLow,
            gamma: 0.78,
            gain: 1.05,
            logScale: true,
          });
          if (step <= 0) continue;
          ctx.fillStyle = lut[step];
          ctx.fillRect(clippedX, py, clippedW, 1.5);
        }
      } else {
        for (let k = minIdx; k <= maxIdx; k += 1) {
          const vol = v[k] * decay;
          if (!(vol > 0)) continue;
          const step = normalizeVolumeToStep(vol, scaleHigh, {
            logMin: scaleLow,
            gamma: 0.78,
            gain: 1.05,
            logScale: true,
          });
          if (step <= 0) continue;
          const p = (kb + k) * bucket;
          const yCenter = priceToY(p);
          if (!Number.isFinite(yCenter)) continue;
          const yTop = yCenter - drawCellH * 0.5;
          if (yTop > plotHeight || yTop + drawCellH < 0) continue;
          ctx.fillStyle = lut[step];
          ctx.fillRect(clippedX, yTop, clippedW, drawCellH);
        }
      }
    }
  }
}

function drawBestBidAskLines(ctx, view, { bucket, visStart, visEnd, heatWidth, plotHeight }) {
  if (!ctx || typeof ctx.beginPath !== 'function' || typeof ctx.moveTo !== 'function' || typeof ctx.lineTo !== 'function' || typeof ctx.stroke !== 'function') {
    return;
  }
  const cols = view.cols;
  const priceToY = createPriceToY(view);
  const colW = Number.isFinite(view.colW) && view.colW > 0 ? view.colW : 4;

  const drawStepLine = (pickPrice, color) => {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    let started = false;
    let prevY = NaN;
    let lastX = NaN;
    for (let i = visStart; i <= visEnd; i += 1) {
      const col = cols[i];
      if (!col || !col.v) {
        started = false;
        continue;
      }
      const p = pickPrice(col);
      if (!Number.isFinite(p) || !(p > 0)) {
        started = false;
        continue;
      }
      const x = view.xOfIndex(i);
      const y = priceToY(p);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const clampedX = Math.max(0, Math.min(heatWidth, x));
      if (!started) {
        ctx.moveTo(clampedX, y);
        started = true;
      } else {
        if (Math.abs(y - prevY) > 0.25) {
          ctx.lineTo(clampedX, prevY);
          ctx.lineTo(clampedX, y);
        } else {
          ctx.lineTo(clampedX, y);
        }
      }
      prevY = y;
      lastX = Math.min(heatWidth, x + colW);
    }
    if (started && Number.isFinite(lastX) && Number.isFinite(prevY)) {
      ctx.lineTo(lastX, prevY);
      ctx.stroke();
    }
  };

  if (typeof ctx.save === 'function') ctx.save();
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(0, 0, heatWidth, plotHeight);
    ctx.clip();
  }
  drawStepLine(col => extractBestBidAskFromColumn(col, bucket).bestBid, '#22c55e');
  drawStepLine(col => extractBestBidAskFromColumn(col, bucket).bestAsk, '#ef4444');
  if (typeof ctx.restore === 'function') ctx.restore();
}

function drawCobLadder(ctx, {
  x,
  width,
  plotHeight,
  priceToY,
  snapshot,
  latestCol,
  bucket,
}) {
  if (!ctx || typeof ctx.fillRect !== 'function' || width < 44 || plotHeight < 30) return;
  const { bids, asks } = extractCobLevelsFromSnapshot(snapshot, latestCol, bucket);
  const headerH = 16;

  if (typeof ctx.save === 'function') ctx.save();
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(x, 0, width, plotHeight);
    ctx.clip();
  }

  ctx.fillStyle = 'rgba(8, 14, 26, 0.92)';
  ctx.fillRect(x, 0, width, plotHeight);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.fillRect(x, 0, 1, plotHeight);

  // Header
  ctx.fillStyle = 'rgba(11, 18, 32, 0.96)';
  ctx.fillRect(x + 1, 0, width - 1, headerH);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.fillRect(x, headerH, width, 1);
  if (typeof ctx.fillText === 'function') {
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('COB', x + width / 2, headerH / 2 + 0.5);
  }

  const binH = Math.max(3, Math.min(12, Math.floor(plotHeight / 32)));
  const bidBins = new Map();
  const askBins = new Map();
  let maxQty = 0;

  const accumulate = (list, targetMap) => {
    for (let i = 0; i < list.length; i += 1) {
      const [p, q] = list[i];
      const y = priceToY(p);
      if (!Number.isFinite(y) || y < headerH + binH + 2 || y > plotHeight - 2) continue;
      const bin = Math.floor(y / binH);
      const next = (targetMap.get(bin) ?? 0) + q;
      targetMap.set(bin, next);
      if (next > maxQty) maxQty = next;
    }
  };
  accumulate(bids, bidBins);
  accumulate(asks, askBins);

  if (maxQty > 0) {
    const barMaxW = Math.max(8, width - 6);
    const drawSide = (binMap, barColor, textColor) => {
      const sortedBins = Array.from(binMap.entries()).sort((a, b) => a[0] - b[0]);
      let lastLabelY = -Infinity;
      for (let i = 0; i < sortedBins.length; i += 1) {
        const [bin, qty] = sortedBins[i];
        const yTop = bin * binH;
        const ratio = Math.min(1, Math.log1p(qty) / Math.max(1e-6, Math.log1p(maxQty)));
        const barW = Math.max(2, Math.round(barMaxW * ratio));
        ctx.fillStyle = barColor;
        ctx.fillRect(x + width - barW - 2, yTop, barW, Math.max(2, binH - 1));

        const yMid = yTop + binH * 0.5;
        if (typeof ctx.fillText === 'function' && yMid - lastLabelY >= 12) {
          ctx.fillStyle = textColor;
          ctx.font = '10px monospace';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(formatCompactQty(qty), x + width - 4, yMid);
          lastLabelY = yMid;
        }
      }
    };
    drawSide(askBins, 'rgba(239, 68, 68, 0.45)', '#fca5a5');
    drawSide(bidBins, 'rgba(34, 197, 94, 0.45)', '#86efac');
  }

  if (typeof ctx.restore === 'function') ctx.restore();
}

function marketDisplayName(context) {
  if (!context) return '';
  if (context.market === 'crypto') return 'Binance';
  if (context.market === 'upbit') return '업비트';
  if (context.market === 'spot') return 'Binance 현물';
  if (context.market === 'kr') return context.broker ? '키움 10호가' : '국장';
  if (context.market === 'us') return context.usDepth ? 'Nasdaq TotalView' : '미장';
  return String(context.market || '');
}

function formatDepthErrorMessage(rawMessage, fallbackMessage = '호가 데이터를 불러오지 못했습니다.') {
  const cleaned = String(rawMessage ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !/^at\s+\S+/.test(line))
    .join(' ')
    .trim();
  if (!cleaned) return fallbackMessage;
  if (/[가-힣]/.test(cleaned)) return cleaned;
  if (/429|rate\s*limit|too many/i.test(cleaned)) {
    return '요청 한도에 도달해 잠시 대기 중입니다.';
  }
  if (/401|403|unauthori[sz]ed|forbidden|auth|api\s*key|token|entitlement/i.test(cleaned)) {
    return '인증 또는 권한이 필요합니다. 설정에서 API 키를 확인하세요.';
  }
  if (/timeout|timed out|abort/i.test(cleaned)) {
    return '응답 시간이 초과되었습니다. 잠시 후 다시 연결해 주세요.';
  }
  if (/network|failed to fetch|econnrefused|enotfound|econnreset|socket|websocket|closed|disconnect/i.test(cleaned)) {
    return '연결이 원활하지 않습니다. 다시 연결을 시도해 주세요.';
  }
  return fallbackMessage;
}

function classifyDepthStatusKind(text, hint) {
  if (hint === 'error' || hint === 'warn' || hint === 'live' || hint === 'waiting') {
    return hint;
  }
  const msg = String(text ?? '');
  if (/오류|실패|종료|불가|없습니다|없음|권한|만료|인증|원활하지 않|초과/.test(msg)) return 'error';
  if (/재연결|지연|한쪽|제한|429|복구|한도/.test(msg)) return 'warn';
  if (/실행 중 축적|실시간 수집|지연 수집|공개 호가 수집|복원/.test(msg)) return 'live';
  return 'waiting';
}

export function mountDepth(getContext, options = {}) {
  const { container, statusEl, canvasEl, linkEl, toggleButton } = options ?? {};
  const useEngineHeatmap = options?.useEngineHeatmap === true && typeof deskClient.subscribeHeatmap === 'function';
  const panel = container === undefined ? byId('depth') : container;
  const canvas = canvasEl === undefined ? byId('depth-canvas') : canvasEl;
  const button = toggleButton === undefined ? byId('depth-toggle') : toggleButton;
  const status = statusEl === undefined ? byId('depth-status') : statusEl;
  const bookViewer = linkEl === undefined ? byId('book-viewer') : linkEl;
  const setStatus = (text, kind) => {
    if (!status) return;
    const nextText = String(text ?? '');
    const resolvedKind = classifyDepthStatusKind(nextText, kind);
    status.textContent = nextText;
    if ('title' in status) status.title = nextText;
    status.setAttribute?.('title', nextText);
    status.setAttribute?.('data-status-state', resolvedKind);
  };
  let active = Boolean(button && panel && !panel.hidden);

  // Primary renderer (HeatmapPro) + Legacy fallback (DomHeatmap)
  let proHandle = null;
  let proHost = null;
  let proFailed = false;
  let proPalette = 'bookmap';
  let proMode = 'size';
  let lastProLayoutKey = '';
  let toolbarEl = null;
  let fitButton = null;
  let noticeEl = null;
  let noticeTitleEl = null;
  let noticeDescEl = null;
  let noticeRetryBtn = null;
  let noticeDismissBtn = null;
  let noticeDismissed = false;
  let currentNoticeKey = '';
  let dismissedNoticeKey = '';
  let panelKeydownHandler = null;
  let canvasPrevDisplay = '';
  let canvasPrevHidden = false;

  let chart;
  let glAdapter = null;
  let glDataVersion = 0;
  let visibleScaleCache = null;
  let bucket;
  let sequence;
  let latest;
  let latestSnapshot = null;
  let timer;
  let watchdogTimer;
  let controller;
  let instrument, period, lastSample;
  let collectedSince = null;
  let bubbles = [];
  let cvdSeries = [];
  let history;
  let expandedHeight = false;
  let expandButton = null;
  let prevBottomHeight = '';
  let prevDockBottomHeight = '';
  let prevDockInlineHeight = '';

  try { history = new Map(JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')); }
  catch { history = new Map(); }

  function canUseHeatmapPro() {
    if (proFailed || !mountHeatmapProFn || options?.renderer === 'legacy') return false;
    if (!panel || typeof panel.appendChild !== 'function') return false;
    const doc = panel.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return false;
    return true;
  }

  function isInBottomDock() {
    if (!panel || typeof panel.closest !== 'function') return false;
    return Boolean(panel.closest('#bottom-dock'));
  }

  function measureHostSize() {
    const target = proHost || panel || canvas;
    if (!target) return { width: 960, height: 320 };
    const rect = typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null;
    const width = Math.floor(rect?.width || target.clientWidth || 960);
    const height = Math.floor(rect?.height || target.clientHeight || 320);
    return {
      width: Math.max(320, width),
      height: Math.max(120, height),
    };
  }

  function syncProResponsiveLayout() {
    if (!proHandle) return;
    const { width, height } = measureHostSize();
    const showLadder = width >= 480;
    const showSvp = width >= 820;
    const showSubpanel = height >= 190;
    const layoutKey = `${showLadder}:${showSvp}:${showSubpanel}`;
    if (layoutKey !== lastProLayoutKey) {
      lastProLayoutKey = layoutKey;
      proHandle.setOptions({ showLadder, showSvp, showSubpanel });
    }
    proHandle.resize(width, height);
  }

  function ensureProHost() {
    if (!canUseHeatmapPro()) return null;
    if (proHost) return proHost;
    const doc = panel.ownerDocument || document;
    if (panel.style) {
      panel.style.display = 'flex';
      panel.style.flexDirection = 'column';
      panel.style.minHeight = '0';
      panel.style.overflow = 'hidden';
    }
    if (canvas) {
      canvasPrevHidden = Boolean(canvas.hidden);
      canvasPrevDisplay = canvas.style?.display ?? '';
      canvas.hidden = true;
      if (canvas.style) canvas.style.display = 'none';
    }
    const host = doc.createElement('div');
    host.className = 'heatmap-pro-host';
    host.setAttribute?.('data-heatmap-pro-host', 'true');
    host.setAttribute?.('aria-label', '시간과 가격별 호가 유동성 히트맵');
    if (host.style) {
      host.style.cssText = 'position:relative;flex:1 1 auto;min-height:0;min-width:0;width:100%;height:100%;overflow:hidden;background:#0a1118;';
    }
    panel.appendChild(host);
    proHost = host;
    if (resizeObserver && typeof resizeObserver.observe === 'function') {
      resizeObserver.observe(host);
    }
    return proHost;
  }

  function defaultEmptyReasonFor(context) {
    if (context?.market === 'us' && !context?.usDepth) {
      return '미장 공개 호가(Cboe EDGX)는 장중·지원 종목만 제공 (실시간은 설정에서 Databento API 키 입력 필요)';
    }
    if (context?.market === 'kr' && !context?.broker) {
      return '국장 공개 호가가 제공되지 않으면 설정에서 키움 증권 연동 상태를 확인하세요';
    }
    return '';
  }

  function defaultNextActionFor(context, tone) {
    if (context?.market === 'us' && !context?.usDepth) {
      return '장 운영 시간이나 종목 지원 여부를 확인하거나, 설정에서 Databento API 키를 등록하세요.';
    }
    if (context?.market === 'kr' && !context?.broker) {
      return '장중 여부와 설정의 키움 증권 연동 상태를 확인한 뒤 다시 연결해 주세요.';
    }
    if (tone === 'warn') {
      return '잠시 기다리면 자동으로 복구되며, 계속 지연되면 다시 연결을 눌러 주세요.';
    }
    if (tone === 'error') {
      return '설정에서 API 키·권한과 종목 상태를 확인한 뒤 다시 연결해 주세요.';
    }
    return '실시간 호가 데이터를 기다리고 있습니다. 응답이 없으면 다시 연결을 눌러 주세요.';
  }

  function hasAnyCollectedData() {
    if (lastSample) return true;
    if (proHandle && proHandle.getSnapshotCount() > 0) return true;
    if (chart && Array.isArray(chart.cols) && chart.cols.length > 0) return true;
    return false;
  }

  function syncFitButtonState() {
    if (!fitButton) return;
    const hasData = hasAnyCollectedData();
    fitButton.disabled = !hasData;
    fitButton.setAttribute?.('aria-disabled', String(!hasData));
    fitButton.setAttribute?.(
      'title',
      hasData
        ? '현재 호가 범위에 맞춰 화면 자동 맞춤'
        : '호가 데이터가 수신되면 사용할 수 있습니다',
    );
  }

  function syncProEmptyReason(reasonText) {
    if (!proHandle || !proHandle.renderer?.options) return;
    const nextReason = reasonText === undefined ? defaultEmptyReasonFor(getContext()) : String(reasonText || '');
    if (proHandle.renderer.options.emptyReason !== nextReason) {
      proHandle.renderer.options.emptyReason = nextReason;
      if (proHandle.getSnapshotCount() === 0) {
        proHandle.renderer.render?.();
      }
    }
  }

  function ensureNoticeElement() {
    if (noticeEl) return noticeEl;
    if (!panel || typeof panel.appendChild !== 'function') return null;
    const doc = panel.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return null;

    const el = doc.createElement('div');
    el.className = 'depth-notice';
    el.setAttribute('data-depth-notice', 'true');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.hidden = true;

    const body = doc.createElement('div');
    body.className = 'depth-notice-body';

    const title = doc.createElement('strong');
    title.className = 'depth-notice-title';

    const desc = doc.createElement('span');
    desc.className = 'depth-notice-desc';

    body.appendChild(title);
    body.appendChild(desc);

    const actions = doc.createElement('div');
    actions.className = 'depth-notice-actions';

    const retryBtn = doc.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'depth-notice-retry';
    retryBtn.textContent = '다시 연결';
    retryBtn.setAttribute('data-depth-retry', 'true');
    retryBtn.setAttribute('title', '호가 데이터 연결 다시 시도');
    retryBtn.addEventListener('click', () => {
      noticeDismissed = false;
      dismissedNoticeKey = '';
      reset();
    });

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'depth-notice-dismiss';
    dismissBtn.textContent = '닫기';
    dismissBtn.setAttribute('data-depth-dismiss', 'true');
    dismissBtn.setAttribute('aria-label', '안내 닫기');
    dismissBtn.setAttribute('title', '안내 닫기 (Esc)');
    dismissBtn.addEventListener('click', () => {
      noticeDismissed = true;
      dismissedNoticeKey = currentNoticeKey;
      hideNotice();
    });

    actions.appendChild(retryBtn);
    actions.appendChild(dismissBtn);
    el.appendChild(body);
    el.appendChild(actions);
    panel.appendChild(el);

    if (!panelKeydownHandler && typeof panel.addEventListener === 'function') {
      panelKeydownHandler = event => {
        if (event?.key !== 'Escape') return;
        if (!noticeEl || noticeEl.hidden || noticeEl.getAttribute('data-variant') !== 'banner') return;
        const activeEl = doc.activeElement;
        const insideNotice = noticeEl === activeEl
          || (typeof noticeEl.contains === 'function' && noticeEl.contains(activeEl))
          || event.target === retryBtn
          || event.target === dismissBtn;
        const insidePanel = panel === activeEl || (typeof panel.contains === 'function' && panel.contains(activeEl));
        if (!insideNotice && !insidePanel) return;
        event.preventDefault?.();
        noticeDismissed = true;
        dismissedNoticeKey = currentNoticeKey;
        hideNotice();
        if (insideNotice) {
          (expandButton || toolbarEl?.querySelector?.('button') || panel)?.focus?.();
        }
      };
      panel.addEventListener('keydown', panelKeydownHandler);
    }

    noticeEl = el;
    noticeTitleEl = title;
    noticeDescEl = desc;
    noticeRetryBtn = retryBtn;
    noticeDismissBtn = dismissBtn;
    return noticeEl;
  }

  function clearNoticeState() {
    noticeDismissed = false;
    dismissedNoticeKey = '';
    currentNoticeKey = '';
    hideNotice();
  }

  function hideNotice() {
    if (!noticeEl) return;
    noticeEl.hidden = true;
  }

  function showNotice({
    variant = 'banner',
    tone = 'waiting',
    title = '',
    description = '',
    showRetry = false,
    showDismiss = variant === 'banner',
  } = {}) {
    if (!active) return;
    const nextKey = `${variant}:${tone}:${title}`;
    if (variant === 'banner' && noticeDismissed && dismissedNoticeKey === nextKey) return;
    currentNoticeKey = nextKey;
    if (dismissedNoticeKey !== nextKey) {
      noticeDismissed = false;
      dismissedNoticeKey = '';
    }
    const el = ensureNoticeElement();
    if (!el) return;
    el.setAttribute('data-variant', variant);
    el.setAttribute('data-tone', tone);
    el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    if (noticeTitleEl) noticeTitleEl.textContent = title;
    if (noticeDescEl) {
      noticeDescEl.textContent = description;
      noticeDescEl.hidden = !description;
    }
    if (noticeRetryBtn) noticeRetryBtn.hidden = !showRetry;
    if (noticeDismissBtn) noticeDismissBtn.hidden = !showDismiss;
    el.hidden = false;
  }

  function showDisconnectedOrEmptyNotice({ title, description, tone = 'error', showRetry = true, context } = {}) {
    const ctx = context || getContext();
    const hasData = hasAnyCollectedData();
    const desc = description ?? defaultNextActionFor(ctx, tone);
    if (!hasData && proHandle) {
      syncProEmptyReason(desc ? `${title} · ${desc}` : title);
      showNotice({
        variant: 'banner',
        tone,
        title,
        description: desc,
        showRetry,
        showDismiss: true,
      });
      return;
    }
    showNotice({
      variant: hasData ? 'banner' : 'empty',
      tone,
      title,
      description: desc,
      showRetry,
      showDismiss: hasData,
    });
  }

  function ensureProRenderer(context, initialBucket) {
    if (!canUseHeatmapPro()) return null;
    const emptyReason = defaultEmptyReasonFor(context);
    if (proHandle) {
      if (initialBucket > 0) proHandle.renderer.options.bucket = initialBucket;
      if (proHandle.renderer?.options) {
        proHandle.renderer.options.emptyReason = emptyReason;
      }
      return proHandle;
    }
    const host = ensureProHost();
    if (!host) return null;
    const { width, height } = measureHostSize();
    const showLadder = width >= 480;
    const showSvp = width >= 820;
    const showSubpanel = height >= 190;
    lastProLayoutKey = `${showLadder}:${showSvp}:${showSubpanel}`;
    const sym = context?.symbol ? String(context.symbol) : '종목 미선택';
    const mkt = marketDisplayName(context);
    const symbolLabel = mkt ? `${sym} · ${mkt}` : sym;

    try {
      proHandle = mountHeatmapProFn(host, {
        palette: proPalette,
        mode: proMode,
        bucket: initialBucket > 0 ? initialBucket : 1,
        symbolLabel,
        emptyReason,
        showLadder,
        showSvp,
        showSubpanel,
        showBbo: true,
        showBubbles: true,
        showVolume: true,
        showCvd: true,
        preferWebGL2: options?.preferWebGL2 !== false,
      });
      proHandle.resize(width, height);
      return proHandle;
    } catch {
      proFailed = true;
      if (proHost && proHost.parentNode) {
        proHost.parentNode.removeChild(proHost);
      }
      proHost = null;
      if (canvas) {
        canvas.hidden = canvasPrevHidden;
        if (canvas.style) canvas.style.display = canvasPrevDisplay;
      }
      return null;
    }
  }

  function updateToolbarSelection() {
    if (!toolbarEl || typeof toolbarEl.querySelectorAll !== 'function') return;
    const btns = toolbarEl.querySelectorAll('[data-hm-preset]');
    for (const b of btns) {
      const preset = b.getAttribute('data-hm-preset');
      const isSelected = (preset === 'bookmap' && proMode === 'size' && proPalette === 'bookmap')
        || (preset === 'inferno' && proMode === 'size' && proPalette === 'inferno')
        || (preset === 'sides' && proMode === 'sides');
      b.setAttribute('aria-pressed', String(isSelected));
      if (b.style) {
        b.style.background = isSelected ? 'var(--accent-soft, rgba(37, 99, 235, 0.35))' : 'var(--control-bg, rgba(15, 23, 42, 0.72))';
        b.style.borderColor = isSelected ? 'var(--accent-border, rgba(96, 165, 250, 0.85))' : 'var(--border, rgba(148, 163, 184, 0.28))';
        b.style.color = isSelected ? 'var(--accent-text, #f8fafc)' : 'var(--text, #cbd5e1)';
      }
    }
  }

  function ensureToolbarControls() {
    if (toolbarEl) return;
    if (!panel || typeof panel.querySelector !== 'function' || typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return;
    }
    const head = panel.querySelector('.depth-head');
    if (!head) return;

    const bar = document.createElement('div');
    bar.className = 'depth-pro-controls';
    bar.setAttribute('data-depth-controls', 'true');
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '호가 히트맵 보기 설정');
    if (bar.style) {
      bar.style.cssText = 'display:inline-flex;align-items:center;gap:4px;margin-left:auto;flex-shrink:0;';
    }

    const makeBtn = (label, attrs = {}) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      for (const [k, v] of Object.entries(attrs)) btn.setAttribute(k, v);
      if (btn.style) {
        btn.style.cssText = 'padding:2px 7px;min-height:22px;font-size:11px;line-height:1.3;border-radius:4px;border:1px solid var(--border, rgba(148,163,184,0.28));background:var(--control-bg, rgba(15,23,42,0.72));color:var(--text, #cbd5e1);cursor:pointer;white-space:nowrap;';
      }
      return btn;
    };

    if (canUseHeatmapPro()) {
      const btnBookmap = makeBtn('기본 색상', {
        'data-hm-preset': 'bookmap',
        'aria-pressed': 'true',
        'aria-label': '기본 유동성 열화상 색상',
        title: '기본 유동성 열화상 색상 (Bookmap)',
      });
      btnBookmap.addEventListener('click', () => {
        proPalette = 'bookmap';
        proMode = 'size';
        proHandle?.setOptions({ palette: proPalette, mode: proMode });
        updateToolbarSelection();
      });

      const btnInferno = makeBtn('고대비', {
        'data-hm-preset': 'inferno',
        'aria-pressed': 'false',
        'aria-label': '고대비 열화상 색상',
        title: '고대비 열화상 색상 (Inferno)',
      });
      btnInferno.addEventListener('click', () => {
        proPalette = 'inferno';
        proMode = 'size';
        proHandle?.setOptions({ palette: proPalette, mode: proMode });
        updateToolbarSelection();
      });

      const btnSides = makeBtn('매수/매도', {
        'data-hm-preset': 'sides',
        'aria-pressed': 'false',
        'aria-label': '매수 매도 방향별 색상',
        title: '매수·매도 방향별 색상으로 표시',
      });
      btnSides.addEventListener('click', () => {
        proMode = 'sides';
        proHandle?.setOptions({ mode: proMode });
        updateToolbarSelection();
      });

      const btnFit = makeBtn('자동 맞춤', {
        'data-hm-fit': 'true',
        'aria-label': '호가 화면 자동 맞춤',
        title: '호가 데이터가 수신되면 사용할 수 있습니다',
      });
      btnFit.addEventListener('click', () => {
        if (btnFit.disabled) return;
        proHandle?.fitView();
      });
      fitButton = btnFit;
      syncFitButtonState();

      bar.appendChild(btnBookmap);
      bar.appendChild(btnInferno);
      bar.appendChild(btnSides);
      bar.appendChild(btnFit);
    }

    if (isInBottomDock() || !expandButton) {
      const btnExpand = makeBtn('높이 확대', {
        'data-depth-expand': 'true',
        'aria-pressed': 'false',
        'aria-label': '호가창 패널 높이 확대',
        title: '호가창 패널 높이 확대 또는 기본 높이 복원',
      });
      btnExpand.className = 'depth-expand-btn';
      btnExpand.addEventListener('click', () => {
        expandedHeight = !expandedHeight;
        btnExpand.setAttribute('aria-pressed', String(expandedHeight));
        btnExpand.textContent = expandedHeight ? '기본 높이' : '높이 확대';
        const root = document.documentElement;
        const dock = typeof panel.closest === 'function' ? panel.closest('#bottom-dock') : byId('bottom-dock');
        const resizer = byId('bottom-resizer');
        const viewportH = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 900;
        // Respect #bottom-dock max-height (calc(100dvh - 180px)) so expanded panel never clips off-screen
        const safeCap = Math.max(240, viewportH - 180);
        const targetPx = Math.min(safeCap, 540, Math.max(360, Math.round(viewportH * 0.54)));

        if (expandedHeight) {
          prevBottomHeight = root?.style?.getPropertyValue('--bottom-height') || '';
          prevDockBottomHeight = dock?.style?.getPropertyValue('--bottom-height') || '';
          prevDockInlineHeight = dock?.style?.height || '';
          root?.style?.setProperty('--bottom-height', `${targetPx}px`);
          dock?.style?.setProperty('--bottom-height', `${targetPx}px`);
          if (dock?.style) dock.style.height = `${targetPx}px`;
          resizer?.setAttribute?.('aria-valuenow', String(targetPx));
        } else {
          if (prevBottomHeight) root?.style?.setProperty('--bottom-height', prevBottomHeight);
          else root?.style?.removeProperty('--bottom-height');
          if (prevDockBottomHeight) dock?.style?.setProperty('--bottom-height', prevDockBottomHeight);
          else dock?.style?.removeProperty('--bottom-height');
          if (dock?.style) dock.style.height = prevDockInlineHeight;
        }
        if (panel?.style) {
          panel.style.minHeight = '0';
          panel.style.height = '100%';
        }
        resizeChart();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => resizeChart());
        }
      });
      if (isInBottomDock()) {
        bar.appendChild(btnExpand);
        expandButton = btnExpand;
      }
    }

    head.appendChild(bar);
    toolbarEl = bar;
    updateToolbarSelection();
  }

  function createChart(column) {
    if (!canvas) return undefined;
    const first = column.v.findIndex(q => q > 0);
    const last = findLastPositiveIndex(column.v);
    const radius = Math.max(6, column.mid / bucket - column.kb - first, last + column.kb - column.mid / bucket);
    if (!glAdapter) {
      try {
        glAdapter = createHeatmapGlAdapter({
          palette: 'bookmap',
          gamma: 0.82,
          gain: 1.0,
          logScale: true,
        });
      } catch {
        glAdapter = null;
      }
    }
    return new DomHeatmap(canvas, {
      ppp: canvas.clientHeight / (2.5 * radius * bucket),
      bucket,
      colMs: period,
      colW: 4,
      maxColumns: 1600,
      rightPad: (canvas.clientWidth || 0) >= 900 ? 152 : 84,
      midLine: false,
      palette: bookmapPalette.abgr,
      background: bookmapBackground,
      onDraw(ctx, view) {
        if (!ctx) return;
        const canFillRect = typeof ctx.fillRect === 'function';
        const hasSubpanel = cvdSeries.length > 0;
        const subHeight = hasSubpanel
          ? Math.min(Math.floor(view.height * 0.35), Math.max(40, Math.min(88, Math.round(view.height * 0.24))))
          : 0;
        const timeAxisH = view.height >= 150 ? 18 : 14;
        const plotWidth = Math.max(0, view.xEnd);
        const plotHeight = Math.max(1, view.height - subHeight - timeAxisH);
        const rightPad = Math.max(0, view.width - view.xEnd);
        const priceAxisW = Math.min(84, rightPad);
        const cobWidth = rightPad >= 120 ? rightPad - priceAxisW : 0;
        const cobX = view.xEnd;
        const priceAxisX = view.xEnd + cobWidth;
        const heatWidth = plotWidth;

        const cols = Array.isArray(view.cols) ? view.cols : [];
        const endIdx = Number.isFinite(view.end) ? Math.min(view.end, cols.length - 1) : cols.length - 1;
        const colW = Number.isFinite(view.colW) && view.colW > 0 ? view.colW : 4;
        const visCols = Math.ceil(heatWidth / colW) + 2;
        const visStart = Math.max(0, endIdx - visCols);
        const visEnd = Math.max(0, endIdx);
        const priceToY = createPriceToY(view);

        // 1. Bookmap full-grid liquidity heatmap (WebGL2 primary -> Canvas2D quantile/log fallback)
        if (cols.length > 0 && endIdx >= 0 && bucket > 0) {
          visibleScaleCache = computeVisibleScaleRange(cols, {
            startIdx: visStart,
            endIdx: visEnd,
            lowPercentile: 0.08,
            percentile: 0.985,
            prevScale: visibleScaleCache,
            smoothing: 0.25,
            logScale: true,
          });

          const yPriceMax = view.priceOfY(0);
          const yPriceMin = view.priceOfY(plotHeight);
          let glDrawn = false;
          if (glAdapter && glAdapter.isAvailable() && Number.isFinite(yPriceMin) && Number.isFinite(yPriceMax) && yPriceMax > yPriceMin) {
            const colScale = heatWidth / colW;
            const colOffset = endIdx + 1 - colScale;
            glDrawn = glAdapter.render(
              ctx,
              { plotWidth: heatWidth, plotHeight, dpr: 1 },
              {
                columns: cols,
                bucket,
                startIdx: visStart,
                endIdx: visEnd,
                colOffset,
                colScale,
                yPriceMin,
                yPriceMax,
                logMax: visibleScaleCache.high,
                logMin: visibleScaleCache.low,
                dataVersion: glDataVersion,
              },
            );
          }
          if (!glDrawn && canFillRect) {
            drawBookmapLiquidity2D(ctx, view, {
              bucket,
              heatWidth,
              plotHeight,
              visStart,
              visEnd,
              scale: visibleScaleCache,
            });
          }

          // Pre-collection empty-left guide
          let firstValidIdx = -1;
          for (let i = visStart; i <= visEnd; i += 1) {
            if (cols[i]?.v) {
              firstValidIdx = i;
              break;
            }
          }
          if (firstValidIdx >= 0) {
            const firstX = view.xOfIndex(firstValidIdx);
            if (Number.isFinite(firstX) && firstX > 24 && firstX < heatWidth - 20) {
              if (typeof ctx.save === 'function') ctx.save();
              if (canFillRect) {
                ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
                ctx.fillRect(Math.round(firstX), 0, 1, plotHeight);
              }
              if (typeof ctx.fillText === 'function' && firstX >= 140) {
                ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
                ctx.font = '11px system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText('수집 시작 전 · 과거 저장분 없음', firstX / 2, plotHeight / 2);
              }
              if (typeof ctx.restore === 'function') ctx.restore();
            }
          }
        }

        // 2. Subtle horizontal price gridlines (nice bucket-aligned intervals)
        const yPriceTop = view.priceOfY(0);
        const yPriceBot = view.priceOfY(plotHeight);
        const priceTicks = [];
        if (Number.isFinite(yPriceTop) && Number.isFinite(yPriceBot) && yPriceTop > yPriceBot && bucket > 0) {
          const maxTicks = Math.max(2, Math.floor(plotHeight / 28));
          const rawStep = (yPriceTop - yPriceBot) / maxTicks;
          const tickStep = computeNicePriceStep(rawStep, bucket);
          const firstTick = Math.ceil(yPriceBot / tickStep) * tickStep;
          for (let p = firstTick, guard = 0; p <= yPriceTop && guard < 32; p = roundPrice(p + tickStep), guard += 1) {
            const y = Math.round(priceToY(p));
            if (y < 10 || y > plotHeight - 8) continue;
            priceTicks.push({ price: p, y });
            if (canFillRect) {
              ctx.fillStyle = 'rgba(148, 163, 184, 0.09)';
              ctx.fillRect(0, y, heatWidth, 1);
            }
          }
        }

        // 3. Best Bid (green) & Best Ask (red) step lines
        if (cols.length > 0 && endIdx >= 0 && bucket > 0) {
          drawBestBidAskLines(ctx, view, { bucket, visStart, visEnd, heatWidth, plotHeight });
        }

        // 4. Compact Bookmap Trade Bubbles
        const timeToX = (bubbles.length > 0 || hasSubpanel) ? createTimeToX(view, period) : null;
        if (bubbles.length > 0 && timeToX) {
          const bubbleCap = Math.max(8, Math.min(15, Math.round(plotHeight * 0.055)));
          drawTradeBubbles(ctx, bubbles, {
            timeToX,
            priceToY,
            plotWidth: heatWidth,
            plotHeight,
            minRadius: 2.5,
            maxRadius: bubbleCap,
            maxRadiusCap: bubbleCap,
            overlapRatio: bubbles.length > 4 ? 0.52 : 0,
          });
        }

        // 5. Right-side Current Order Book (COB) ladder
        {
          let latestValidCol = null;
          for (let i = endIdx; i >= 0; i -= 1) {
            if (cols[i]?.v) {
              latestValidCol = cols[i];
              break;
            }
          }
          if (cobWidth > 0) {
            drawCobLadder(ctx, {
              x: cobX,
              width: cobWidth,
              plotHeight,
              priceToY,
              snapshot: latestSnapshot,
              latestCol: latestValidCol,
              bucket,
            });
          }
        }

        // 6. Dedicated Time-Axis Strip
        if (canFillRect) {
          ctx.fillStyle = 'rgba(9, 14, 24, 0.94)';
          ctx.fillRect(0, plotHeight, plotWidth, timeAxisH);
          ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
          ctx.fillRect(0, plotHeight, plotWidth, 1);
        }
        if (typeof ctx.fillText === 'function' && cols.length > 0 && endIdx >= 0) {
          const minTimeGapPx = 88;
          const stride = Math.max(1, Math.ceil(minTimeGapPx / colW));
          const timeLabelY = plotHeight + Math.round(timeAxisH * 0.72);
          ctx.fillStyle = '#94a3b8';
          ctx.font = '10px monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          let lastDrawnX = Infinity;
          const maxLabelRight = Math.max(0, heatWidth - 52);
          for (let i = endIdx; i >= 0; i -= stride) {
            const x = view.xOfIndex(i);
            if (x < 0) break;
            if (!cols[i]?.observed) continue;
            const drawX = Math.max(4, Math.min(maxLabelRight, Math.round(x - 24)));
            if (lastDrawnX - drawX < minTimeGapPx) continue;
            ctx.fillText(clock.format(cols[i].observed), drawX, timeLabelY);
            lastDrawnX = drawX;
          }
        }

        // Fill bottom-right corner below COB ladder when wide
        if (cobWidth > 0 && hasSubpanel && subHeight > 0) {
          if (canFillRect) {
            ctx.fillStyle = 'rgba(9, 14, 24, 0.94)';
            ctx.fillRect(cobX, plotHeight, cobWidth, view.height - plotHeight);
            ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
            ctx.fillRect(cobX, plotHeight, cobWidth, 1);
            ctx.fillRect(cobX, plotHeight, 1, view.height - plotHeight);
          }
          if (typeof ctx.fillText === 'function' && cvdSeries.length > 0) {
            const lastCvd = cvdSeries[cvdSeries.length - 1].cvd;
            ctx.fillStyle = '#94a3b8';
            ctx.font = 'bold 9px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('CVD', cobX + cobWidth / 2, view.height - subHeight * 0.62);
            ctx.fillStyle = lastCvd >= 0 ? '#4ade80' : '#f87171';
            ctx.font = 'bold 11px monospace';
            const sign = lastCvd > 0 ? '+' : '';
            ctx.fillText(sign + formatCompactQty(Math.abs(lastCvd)), cobX + cobWidth / 2, view.height - subHeight * 0.32);
          }
        }

        // 7. Bottom Volume & CVD Subpanel
        if (hasSubpanel && subHeight > 0 && timeToX && canFillRect) {
          drawVolumeCvdSubpanel(ctx, cvdSeries, {
            timeToX,
            x: 0,
            y: view.height - subHeight,
            width: plotWidth,
            height: subHeight,
            showGauge: false,
            stepLine: true,
            showBorder: true,
            showAxis: subHeight >= 56,
            showLegend: subHeight >= 52,
          });
        }

        // 8. Clean Right Price Axis
        if (priceAxisW > 0) {
          if (canFillRect) {
            ctx.fillStyle = 'rgba(9, 14, 24, 0.96)';
            ctx.fillRect(priceAxisX, 0, priceAxisW, view.height);
            ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
            ctx.fillRect(priceAxisX, 0, 1, view.height);
          }

          if (canFillRect && cobWidth === 0 && cols.length > 0 && endIdx >= 0 && bucket > 0) {
            let latestValidCol = null;
            for (let i = endIdx; i >= 0; i -= 1) {
              if (cols[i]?.v) {
                latestValidCol = cols[i];
                break;
              }
            }
            const { bids, asks } = extractCobLevelsFromSnapshot(latestSnapshot, latestValidCol, bucket);
            let maxQ = 0;
            for (let i = 0; i < bids.length; i += 1) if (bids[i][1] > maxQ) maxQ = bids[i][1];
            for (let i = 0; i < asks.length; i += 1) if (asks[i][1] > maxQ) maxQ = asks[i][1];
            if (maxQ > 0) {
              const drawMiniBars = (list, color) => {
                ctx.fillStyle = color;
                for (let i = 0; i < list.length; i += 1) {
                  const y = priceToY(list[i][0]);
                  if (!Number.isFinite(y) || y < 2 || y > plotHeight - 2) continue;
                  const ratio = Math.log1p(list[i][1]) / Math.max(1e-6, Math.log1p(maxQ));
                  const bw = Math.max(2, Math.round((priceAxisW - 6) * ratio));
                  ctx.fillRect(priceAxisX + priceAxisW - bw, Math.round(y) - 1, bw, 3);
                }
              };
              drawMiniBars(asks, 'rgba(239, 68, 68, 0.28)');
              drawMiniBars(bids, 'rgba(34, 197, 94, 0.28)');
            }
          }

          if (typeof ctx.fillText === 'function') {
            ctx.fillStyle = '#cbd5e1';
            ctx.font = '11px monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            if (priceTicks.length > 0) {
              for (let i = 0; i < priceTicks.length; i += 1) {
                const tick = priceTicks[i];
                ctx.fillText(formatPriceForBucket(tick.price, bucket), priceAxisX + 7, tick.y);
              }
            } else {
              for (const fraction of [0.15, 0.38, 0.62, 0.85]) {
                const y = Math.floor(plotHeight * fraction);
                const price = view.priceOfY(y);
                if (Number.isFinite(price)) {
                  ctx.fillText(formatPriceForBucket(price, bucket), priceAxisX + 7, y);
                }
              }
            }

            let lastMid = NaN;
            for (let i = endIdx; i >= 0; i -= 1) {
              if (cols[i]?.mid > 0) {
                lastMid = cols[i].mid;
                break;
              }
            }
            if (Number.isFinite(lastMid)) {
              const midY = Math.round(priceToY(lastMid));
              if (midY >= 9 && midY <= plotHeight - 9) {
                if (canFillRect) {
                  ctx.fillStyle = '#2563eb';
                  ctx.fillRect(priceAxisX + 2, midY - 8, Math.max(10, priceAxisW - 4), 16);
                }
                ctx.fillStyle = '#f8fafc';
                ctx.font = 'bold 10px monospace';
                ctx.fillText(formatPriceForBucket(lastMid, bucket), priceAxisX + 6, midY);
              }
            }
          }
        }
      },
    });
  }

  function resizeChart() {
    if (proHandle) {
      syncProResponsiveLayout();
      return;
    }
    if (!chart) return;
    if (typeof chart.resize === 'function') {
      chart.resize();
    } else {
      chart._dirty = true;
      chart.draw?.();
    }
  }

  function append(column, time, context) {
    if (canUseHeatmapPro()) {
      const pro = ensureProRenderer(context || getContext(), bucket);
      if (pro) {
        pro.ingestEvent({
          bucket,
          newColumns: [{ ...column, seq: sequence++, observed: time }],
          ...(latestSnapshot ? { snapshot: latestSnapshot } : {}),
        });
        if (!Number.isFinite(collectedSince) || (Number.isFinite(time) && time < collectedSince)) {
          collectedSince = Number.isFinite(time) ? time : Date.now();
        }
        lastSample = time;
        clearNoticeState();
        syncFitButtonState();
        return;
      }
    }
    if (!canvas) return;
    chart ??= createChart(column);
    if (!chart) return;
    const gaps = lastSample ? Math.min(1600, Math.round((time - lastSample) / period) - 1) : 0;
    for (let i = 0; i < gaps; i += 1) chart.push({ seq: sequence++, v: null });
    chart.push({ ...column, seq: sequence++, observed: time });
    glDataVersion += 1;
    if (!Number.isFinite(collectedSince)) collectedSince = Number.isFinite(time) ? time : Date.now();
    lastSample = time;
    clearNoticeState();
    syncFitButtonState();
  }

  function push(book, market, context) {
    const bid = Number(book.bids[0]?.[0]);
    const ask = Number(book.asks[0]?.[0]);
    if (!(bid > 0 && ask > 0)) return;
    const now = Date.now();
    latestSnapshot = { bids: book.bids, asks: book.asks, t: now };
    if (!bucket) {
      const steps = [book.bids, book.asks].flatMap(side => side.slice(1, 10).map(([p], i) => Math.abs(p - side[i][0]))).filter(p => p > 0);
      bucket = steps.length ? roundPrice(Math.min(...steps)) : priceStep(market, (bid + ask) / 2);
    }
    const col = bookToColumn(book.bids, book.asks, { bucket, rows: 140 });
    col.bestBid = roundPrice(bid);
    col.bestAsk = roundPrice(ask);
    append(col, now, context);
  }

  function save() {
    if (!lastSample) return;
    let allValid = [];
    if (proHandle) {
      allValid = proHandle.renderer.snapshots
        .filter(s => s && s.kind === 'column' && s.v && s.v.length > 0)
        .map(s => ({ observed: s.t, mid: s.mid, kb: s.kb, v: s.v }));
    } else if (chart) {
      allValid = chart.cols.filter(c => c.v);
    }
    if (!allValid.length) return;

    const savedBubblesSource = proHandle ? proHandle.renderer.trades : bubbles;
    const savedCvdSource = proHandle ? proHandle.renderer.cvdSeries : cvdSeries;
    const persistWithLimit = (limit, includeFlow = true) => {
      const columns = allValid.slice(-limit).map(c => [c.observed, c.mid, c.kb, Array.from(c.v)]);
      const savedBubbles = includeFlow && Array.isArray(savedBubblesSource)
        ? savedBubblesSource.slice(-300).map(b => [b.t, b.price, b.buyVol || 0, b.sellVol || 0])
        : [];
      const savedCvd = includeFlow && Array.isArray(savedCvdSource)
        ? savedCvdSource.slice(-300).map(p => [p.t, p.buyVol || 0, p.sellVol || 0, p.delta || 0, p.cvd || 0])
        : [];
      history.delete(instrument);
      history.set(instrument, {
        bucket,
        collectedSince: Number.isFinite(collectedSince) ? collectedSince : (columns[0]?.[0] ?? null),
        columns,
        ...(savedBubbles.length ? { bubbles: savedBubbles } : {}),
        ...(savedCvd.length ? { cvd: savedCvd } : {}),
      });
      if (history.size > 3) history.delete(history.keys().next().value);
      sessionStorage.setItem(storageKey, JSON.stringify([...history]));
    };
    try {
      persistWithLimit(savedColumns, true);
    } catch {
      while (history.size > 1) {
        const oldest = history.keys().next().value;
        if (oldest === instrument) break;
        history.delete(oldest);
      }
      try { persistWithLimit(120, false); }
      catch {
        try { sessionStorage.removeItem(storageKey); } catch {}
        /* In-memory history remains available until this tab reloads. */
      }
    }
  }

  function clearWatchdog() {
    if (watchdogTimer) {
      clearTimeout(watchdogTimer);
      watchdogTimer = undefined;
    }
  }

  function stop() {
    save();
    clearWatchdog();
    controller?.abort();
    controller = undefined;
    clearTimeout(timer);
    timer = undefined;
    if (proHandle) {
      proHandle.destroy();
      proHandle = null;
      lastProLayoutKey = '';
    }
    chart?.destroy();
    glAdapter?.destroy?.();
    glAdapter = null;
    visibleScaleCache = null;
    glDataVersion = 0;
    canvas?.getContext?.('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    chart = undefined;
    bucket = undefined;
    latest = undefined;
    latestSnapshot = null;
    sequence = 0;
    lastSample = undefined;
    collectedSince = null;
    bubbles = [];
    cvdSeries = [];
    clearNoticeState();
    syncFitButtonState();
  }

  function reset() {
    stop();
    if (!active) return;
    ensureToolbarControls();
    if (canUseHeatmapPro() && isInBottomDock() && !expandedHeight) {
      const dock = typeof panel.closest === 'function' ? panel.closest('#bottom-dock') : byId('bottom-dock');
      const curH = dock?.getBoundingClientRect?.()?.height || 0;
      const inlineH = Number.parseFloat(dock?.style?.height || '') || 0;
      const effectiveH = curH > 0 ? curH : inlineH;
      const minComfortH = 360;
      if (dock?.style && effectiveH > 0 && effectiveH < minComfortH) {
        document.documentElement?.style?.setProperty('--bottom-height', `${minComfortH}px`);
        dock.style.setProperty('--bottom-height', `${minComfortH}px`);
        dock.style.height = `${minComfortH}px`;
        byId('bottom-resizer')?.setAttribute?.('aria-valuenow', String(minComfortH));
      }
    }
    const context = getContext();
    instrument = [context.market, context.symbol, !!context.broker, !!context.usDepth].join('/');
    period = context.market === 'kr' ? 5000 : context.market === 'us' && !context.usDepth ? 10000 : samplePeriod;

    const saved = history.get(instrument);
    const cutoff = Date.now() - Math.max(savedColumns * period, minSavedWindowMs);
    const restoredCols = [];
    for (const [time, mid, kb, values] of saved?.columns ?? []) {
      if (time < cutoff) continue;
      bucket = saved.bucket;
      restoredCols.push({ observed: time, mid, kb, v: Float32Array.from(values) });
    }
    const restoredBubbles = [];
    for (const entry of saved?.bubbles ?? []) {
      if (!Array.isArray(entry) || entry.length < 4) continue;
      const [t, price, buyVol, sellVol] = entry;
      if (t < cutoff) continue;
      restoredBubbles.push({ t, price, buyVol, sellVol });
    }
    const restoredCvd = [];
    for (const entry of saved?.cvd ?? []) {
      if (!Array.isArray(entry) || entry.length < 5) continue;
      const [t, buyVol, sellVol, delta, cvd] = entry;
      if (t < cutoff) continue;
      restoredCvd.push({ t, buyVol, sellVol, delta, cvd });
    }

    if (canUseHeatmapPro()) {
      const pro = ensureProRenderer(context, bucket || 1);
      if (pro && (restoredCols.length > 0 || restoredBubbles.length > 0 || restoredCvd.length > 0)) {
        pro.ingestEvent({
          kind: 'snapshot',
          bucket: bucket || 1,
          columns: restoredCols,
          ...(restoredBubbles.length ? { bubbles: restoredBubbles } : {}),
          ...(restoredCvd.length ? { cvd: restoredCvd } : {}),
        });
        if (restoredCols.length > 0) {
          collectedSince = restoredCols[0].observed;
          lastSample = restoredCols[restoredCols.length - 1].observed;
        }
      }
    } else {
      if (restoredBubbles.length > 0) bubbles = mergeBubbles(bubbles, restoredBubbles, true);
      if (restoredCvd.length > 0) cvdSeries = mergeCvdSeries(cvdSeries, restoredCvd, true);
      for (const col of restoredCols) {
        append({ mid: col.mid, kb: col.kb, v: col.v }, col.observed, context);
      }
    }

    if (lastSample && Number.isFinite(saved?.collectedSince) && (!Number.isFinite(collectedSince) || saved.collectedSince < collectedSince)) {
      collectedSince = saved.collectedSince;
    }
    if (bookViewer) {
      bookViewer.hidden = context.market !== 'us' || context.usDepth;
      if (!bookViewer.hidden) {
        bookViewer.href = 'https://www.cboe.com/us/equities/market_statistics/book/' + encodeURIComponent(context.symbol);
        bookViewer.textContent = context.symbol + ' Cboe 공식 호가창';
        bookViewer.setAttribute?.('title', '새 창에서 Cboe 공식 호가창 열기');
      }
    }
    const name = context.market === 'us' && context.usDepth ? 'Nasdaq TotalView 10호가' : context.broker && context.market === 'kr' ? '키움 10호가' : '호가';
    setStatus(lastSample ? '저장한 호가 복원 · ' + new Date(lastSample).toLocaleTimeString('ko-KR') : name + ' 대기 중');
    syncFitButtonState();
    if (!hasAnyCollectedData() && !proHandle) {
      showNotice({
        variant: 'empty',
        tone: 'waiting',
        title: name + ' 대기 중',
        description: defaultEmptyReasonFor(context) || '실시간 호가 데이터를 기다리고 있습니다.',
        showRetry: false,
        showDismiss: false,
      });
    } else {
      hideNotice();
    }
    const signal = (controller = new AbortController()).signal;

    const ingestRawTrades = (rawTrades, { fromHistory = false } = {}) => {
      if (signal.aborted || !Array.isArray(rawTrades) || rawTrades.length === 0) return;
      const resolvedBucket = bucket > 0
        ? bucket
        : priceStep(context.market, Number(rawTrades[0]?.price ?? rawTrades[0]?.px) || 1);
      if (canUseHeatmapPro()) {
        const pro = ensureProRenderer(context, resolvedBucket || 1);
        if (pro) {
          if (typeof pro.ingestTrades === 'function') {
            pro.ingestTrades(rawTrades, {
              bucket: resolvedBucket || 1,
              fromHistory,
              accumulate: !fromHistory,
            });
          } else {
            pro.ingestEvent({
              bucket: resolvedBucket || 1,
              trades: rawTrades,
              fromHistory,
              accumulateTrades: !fromHistory,
            });
          }
          return;
        }
      }
      if (aggregateTradesToBubblesFn) {
        const nextBubbles = aggregateTradesToBubblesFn(rawTrades, { bucket: resolvedBucket || 1 });
        if (nextBubbles.length > 0) {
          bubbles = mergeBubbles(bubbles, nextBubbles, false);
          if (deriveCvdFromBubblesFn) {
            cvdSeries = mergeCvdSeries(cvdSeries, deriveCvdFromBubblesFn(bubbles), true);
          }
          if (chart) {
            chart._dirty = true;
            chart.draw?.();
          }
        }
      }
    };

    const attachTradeFeeds = (feedSignal = signal, { subscribeLive = true } = {}) => {
      if (feedSignal.aborted) return;
      if (typeof deskClient.getPrints === 'function') {
        Promise.resolve(
          deskClient.getPrints({ market: context.market, symbol: context.symbol }, { signal: feedSignal }),
        )
          .then(res => {
            if (feedSignal.aborted) return;
            const prints = Array.isArray(res?.prints) ? res.prints : (Array.isArray(res) ? res : []);
            if (prints.length > 0) {
              ingestRawTrades(prints, { fromHistory: true });
            }
          })
          .catch(() => {});
      }

      // In legacy KR broker mode, createMarketFeed already owns the single subscribeTrades channel.
      const isKrBrokerLegacy = context.market === 'kr' && Boolean(context.broker);
      const canSubTrades = subscribeLive
        && typeof deskClient.subscribeTrades === 'function'
        && !isKrBrokerLegacy
        && (context.market === 'crypto' || context.market === 'spot' || context.market === 'upbit' || context.broker);
      if (canSubTrades) {
        try {
          const tradeSub = deskClient.subscribeTrades(
            { market: context.market, symbol: context.symbol },
            {
              onTrades(items) {
                if (feedSignal.aborted || !Array.isArray(items) || items.length === 0) return;
                ingestRawTrades(items, { fromHistory: false });
              },
              onUnavailable() {
                tradeSub?.close?.();
              },
              onError() {},
              onClose() {},
            },
          );
          feedSignal.addEventListener('abort', () => tradeSub?.close?.(), { once: true });
        } catch {}
      }
    };

    if (useEngineHeatmap) {
      let lastHeatmapEpoch = null;
      const requestEpochGapHistory = () => {
        if (signal.aborted || typeof deskClient.getHeatmapHistory !== 'function') return;
        const to = Date.now();
        const from = Number.isFinite(lastSample) ? Math.max(to - defaultHistoryWindowMs, lastSample - 60_000) : (to - defaultHistoryWindowMs);
        Promise.resolve(
          deskClient.getHeatmapHistory({ market: context.market, symbol: context.symbol, from, to, maxColumns: 1600 }, { signal }),
        )
          .then(res => {
            if (signal.aborted || !res) return;
            const hasData = (Array.isArray(res.columns) && res.columns.length > 0)
              || (Array.isArray(res.bubbles) && res.bubbles.length > 0)
              || (Array.isArray(res.cvd) && res.cvd.length > 0);
            if (hasData) applyHeatmapEvent(res, { fromHistory: true });
          })
          .catch(() => {});
      };

      const applyHeatmapEvent = (ev, { fromHistory = false } = {}) => {
        if (signal.aborted || !ev) return;
        if (
          (typeof ev.market === 'string' && ev.market && ev.market !== context.market)
          || (typeof ev.symbol === 'string' && ev.symbol && ev.symbol !== context.symbol)
        ) {
          return;
        }
        if (!fromHistory && ev.epoch !== undefined && ev.epoch !== null) {
          if (lastHeatmapEpoch !== null && ev.epoch !== lastHeatmapEpoch) {
            lastHeatmapEpoch = ev.epoch;
            requestEpochGapHistory();
          } else if (lastHeatmapEpoch === null) {
            lastHeatmapEpoch = ev.epoch;
          }
        }
        if (ev.colMs > 0) period = ev.colMs;
        else if (ev.period > 0) period = ev.period;

        if (ev.snapshot && (Array.isArray(ev.snapshot.bids) || Array.isArray(ev.snapshot.asks))) {
          latestSnapshot = ev.snapshot;
        }

        const formatHeatmapModeStatus = (eventObj) => {
          if (eventObj?.status) return eventObj.status;
          const mode = eventObj?.quality?.mode;
          const suffix = mode === 'delayed'
            ? '지연 수집 중'
            : mode === 'sample'
              ? '공개 호가 수집 중'
              : '실시간 수집 중';
          return (eventObj?.source ?? name) + ' · ' + suffix;
        };

        if (ev.empty || ev.kind === 'status') {
          clearWatchdog();
          if (ev.status) setStatus(ev.status);
          const statusMsg = ev.status ? formatDepthErrorMessage(ev.status, name + ' · 호가 데이터가 없습니다.') : '';
          if (ev.empty) {
            showDisconnectedOrEmptyNotice({
              title: statusMsg || (name + ' · 호가 데이터가 없습니다.'),
              description: defaultEmptyReasonFor(context) || '장 운영 시간이나 종목 지원 여부를 확인한 뒤 다시 연결해 주세요.',
              tone: 'warn',
              showRetry: true,
              context,
            });
          } else if (statusMsg) {
            syncProEmptyReason(statusMsg);
          }
          return;
        }

        // Primary path: HeatmapProRenderer via adapter
        if (canUseHeatmapPro()) {
          const nextBucket = ev.bucket > 0 ? ev.bucket : bucket;
          const pro = ensureProRenderer(context, nextBucket || 1);
          if (pro) {
            if (ev.bucket > 0) {
              if (bucket && !bucketsMatch(ev.bucket, bucket)) {
                pro.resetData();
                sequence = 0;
                lastSample = undefined;
                collectedSince = null;
              }
              bucket = ev.bucket;
            }
            const beforeCount = pro.getSnapshotCount();
            pro.ingestEvent({ ...ev, fromHistory });
            const afterCount = pro.getSnapshotCount();
            const earliestT = pro.getEarliestTime();
            if (Number.isFinite(earliestT) && (!Number.isFinite(collectedSince) || earliestT < collectedSince)) {
              collectedSince = earliestT;
            }
            if (afterCount > 0) {
              const latestSnap = pro.renderer.snapshots[afterCount - 1];
              if (latestSnap && Number.isFinite(latestSnap.t)) {
                lastSample = latestSnap.t;
              }
              clearWatchdog();
              clearNoticeState();
            }
            syncFitButtonState();
            if (afterCount > beforeCount || afterCount > 0 || ev.status) {
              setStatus(formatHeatmapModeStatus(ev));
            }
            return;
          }
        }

        // Legacy fallback path: DomHeatmap
        const isSnapshot = fromHistory || (Array.isArray(ev.columns) && !Array.isArray(ev.newColumns));
        const cols = Array.isArray(ev.newColumns) ? ev.newColumns : Array.isArray(ev.columns) ? ev.columns : [];
        const hasBubbles = Array.isArray(ev.bubbles);
        const hasCvd = Array.isArray(ev.cvd);
        if (hasBubbles) {
          bubbles = mergeBubbles(bubbles, ev.bubbles, fromHistory || (isSnapshot && bubbles.length === 0));
        }
        if (hasCvd) {
          cvdSeries = mergeCvdSeries(cvdSeries, ev.cvd, fromHistory || (isSnapshot && cvdSeries.length === 0));
        }

        if (ev.bucket > 0) {
          if (bucket && !bucketsMatch(ev.bucket, bucket)) {
            chart?.destroy();
            chart = undefined;
            sequence = 0;
            lastSample = undefined;
            collectedSince = null;
            visibleScaleCache = null;
          }
          bucket = ev.bucket;
        }
        if (!bucket) return;

        if (fromHistory && chart && Array.isArray(chart.cols) && chart.cols.length > 0 && cols.length > 0) {
          const existingCols = chart.cols.slice();
          const earliestExisting = existingCols.find(c => c && Number.isFinite(c.observed))?.observed ?? Infinity;
          const earlierHistory = cols.filter(c => c && Number.isFinite(c.observed) && c.observed < earliestExisting);
          if (earlierHistory.length === 0) {
            return;
          }
          const combined = earlierHistory.concat(existingCols);
          chart.destroy();
          chart = undefined;
          sequence = 0;
          lastSample = undefined;
          collectedSince = null;
          visibleScaleCache = null;
          for (const col of combined) {
            if (!col || typeof col !== 'object') continue;
            const observed = Number.isFinite(col.observed) ? col.observed : Date.now();
            const v = coerceFloat32Array(col.v);
            if (!v) {
              if (chart) {
                chart.push({ ...col, seq: sequence++, v: null, observed });
                lastSample = observed;
              }
              continue;
            }
            const normalized = { ...col, v };
            chart ??= createChart(normalized);
            if (!chart) continue;
            chart.push({ ...normalized, seq: sequence++, observed });
            if (!Number.isFinite(collectedSince) || observed < collectedSince) collectedSince = observed;
            lastSample = observed;
          }
          glDataVersion += 1;
          clearWatchdog();
          if (chart) {
            chart._dirty = true;
            chart.draw?.();
          }
          return;
        }

        const firstIncomingObserved = cols.find(c => c && Number.isFinite(c.observed))?.observed;
        const shouldReplaceWithSnapshot = isSnapshot && cols.length > 0 && (
          !chart
          || fromHistory
          || (Number.isFinite(firstIncomingObserved) && Number.isFinite(collectedSince) && firstIncomingObserved < collectedSince)
        );
        if (shouldReplaceWithSnapshot) {
          chart?.destroy();
          chart = undefined;
          sequence = 0;
          lastSample = undefined;
          collectedSince = null;
          visibleScaleCache = null;
        }

        const snapBestBid = Number(ev.snapshot?.bids?.[0]?.[0]);
        const snapBestAsk = Number(ev.snapshot?.asks?.[0]?.[0]);

        for (let idx = 0; idx < cols.length; idx += 1) {
          const col = cols[idx];
          if (!col || typeof col !== 'object') continue;
          const observed = Number.isFinite(col.observed) ? col.observed : Date.now();
          if (!shouldReplaceWithSnapshot && Number.isFinite(lastSample) && Number.isFinite(col.observed) && observed <= lastSample) {
            continue;
          }
          const v = coerceFloat32Array(col.v);
          if (!v) {
            if (chart) {
              chart.push({ ...col, seq: sequence++, v: null, observed });
              lastSample = observed;
            }
            continue;
          }
          const normalized = { ...col, v };
          if (idx === cols.length - 1 && snapBestBid > 0 && snapBestAsk > 0) {
            normalized.bestBid = roundPrice(snapBestBid);
            normalized.bestAsk = roundPrice(snapBestAsk);
          }
          chart ??= createChart(normalized);
          if (!chart) continue;
          if (lastSample && !Number.isFinite(col.observed)) {
            const gaps = Math.min(1600, Math.round((observed - lastSample) / period) - 1);
            for (let g = 0; g < gaps; g += 1) chart.push({ seq: sequence++, v: null });
          }
          chart.push({ ...normalized, seq: sequence++, observed });
          glDataVersion += 1;
          if (!Number.isFinite(collectedSince) || observed < collectedSince) collectedSince = observed;
          lastSample = observed;
        }
        if (cols.length > 0) {
          clearWatchdog();
          clearNoticeState();
        }
        syncFitButtonState();
        if (cols.length === 0 && (hasBubbles || hasCvd) && chart) {
          chart._dirty = true;
          chart.draw?.();
        }
        if (cols.length > 0 || ev.status) {
          setStatus(formatHeatmapModeStatus(ev));
        }
      };

      const allowProbeLegacyFallback = options?.probeEngineHeatmap === true;
      let engineConfirmed = false;
      let legacyFallbackController = null;

      const stopLegacyFallback = () => {
        if (legacyFallbackController) {
          legacyFallbackController.abort();
          legacyFallbackController = null;
        }
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
      signal.addEventListener('abort', stopLegacyFallback, { once: true });

      const startLegacyFallback = ({ subscribeLiveTrades = false } = {}) => {
        if (signal.aborted || engineConfirmed || legacyFallbackController) return;
        legacyFallbackController = new AbortController();
        startLegacyDepthTransport(legacyFallbackController.signal, { subscribeLiveTrades });
      };

      const startEngineHeatmap = ({ fetchHistory = true } = {}) => {
        if (signal.aborted) return;
        // Start live heatmap subscription immediately (0ms delay) in parallel with history fetch;
        // heatmapHub is the single authoritative source of bubbles/CVD so attachTradeFeeds is skipped here.
        const armWatchdog = () => {
          clearWatchdog();
          watchdogTimer = setTimeout(async () => {
            watchdogTimer = undefined;
            if (signal.aborted || lastSample) return;
            setStatus(name + ' 응답 지연 · 스냅샷 재조회 중');
            if (typeof deskClient.getDepth === 'function') {
              try {
                const book = await deskClient.getDepth({ market: context.market, symbol: context.symbol }, { signal });
                if (!signal.aborted && !lastSample) {
                  if (book?.bids?.length && book?.asks?.length) {
                    push(book, context.market, context);
                    setStatus((book.source ?? name) + ' · 스냅샷 복구 · 실시간 연결 대기');
                  } else if (book) {
                    const isEmpty = !book.bids?.length && !book.asks?.length;
                    const sideLabel = book.bids?.length ? '매수' : '매도';
                    const sideCount = book.bids?.length || book.asks?.length || 0;
                    const msg = isEmpty
                      ? (book.message || (book.source ?? name) + ' · 호가 데이터가 없습니다.')
                      : (book.source ?? name) + ' · 한쪽 호가만 수신됨 (' + sideLabel + ' ' + sideCount + '단계)';
                    setStatus(msg);
                    showDisconnectedOrEmptyNotice({
                      title: msg,
                      description: defaultEmptyReasonFor(context) || '장 운영 시간이나 종목 지원 여부를 확인한 뒤 다시 연결해 주세요.',
                      tone: 'warn',
                      showRetry: true,
                      context,
                    });
                  }
                }
              } catch {
                if (!signal.aborted && !lastSample) {
                  const msg = name + ' 연결 지연 · 자동 재연결 대기 중';
                  setStatus(msg);
                  showDisconnectedOrEmptyNotice({
                    title: msg,
                    description: defaultNextActionFor(context, 'warn'),
                    tone: 'warn',
                    showRetry: true,
                    context,
                  });
                }
              }
            }
          }, liveWatchdogMs);
          watchdogTimer.unref?.();
        };
        armWatchdog();

        const sub = deskClient.subscribeHeatmap(
          { market: context.market, symbol: context.symbol },
          {
            onOpen() {
              if (!signal.aborted && !lastSample) setStatus(name + ' 연결됨 · 첫 호가 수신 대기 중');
              if (!signal.aborted && hasAnyCollectedData()) hideNotice();
            },
            onHeatmap(ev) {
              if (signal.aborted || !ev) return;
              engineConfirmed = true;
              stopLegacyFallback();
              applyHeatmapEvent(ev);
            },
            onStatus(event) {
              if (signal.aborted) return;
              const msg = typeof event === 'string' ? event : event?.message;
              if (msg) setStatus(msg);
            },
            onUnavailable(event) {
              clearWatchdog();
              sub?.close();
              if (!signal.aborted) {
                const isProviderAuthError = /인증|권한|만료|API\s*키|Databento|키움|Alpaca/i.test(String(event?.message || ''));
                if (allowProbeLegacyFallback && !engineConfirmed && !isProviderAuthError) {
                  startLegacyFallback();
                  return;
                }
                const msg = formatDepthErrorMessage(event?.message, '호가 스트림을 사용할 수 없습니다.');
                setStatus(msg, 'error');
                showDisconnectedOrEmptyNotice({
                  title: msg,
                  description: isProviderAuthError
                    ? '설정에서 API 키·계좌 연동 및 실시간 호가 권한을 확인한 뒤 다시 연결해 주세요.'
                    : defaultNextActionFor(context, 'error'),
                  tone: 'error',
                  showRetry: true,
                  context,
                });
              }
            },
            onError(error) {
              if (signal.aborted) return;
              if (error?.retryable === false) clearWatchdog();
              const tone = error?.retryable === false ? 'error' : 'warn';
              const msg = error?.retryable === false
                ? formatDepthErrorMessage(error.message, name + ' 오류')
                : name + ' 재연결 중';
              setStatus(msg, tone);
              showDisconnectedOrEmptyNotice({
                title: msg,
                description: defaultNextActionFor(context, tone),
                tone,
                showRetry: true,
                context,
              });
            },
            onClose(event) {
              if (signal.aborted) return;
              if (event?.recoverable) {
                const rateLimited = event?.reason && /제한|429/.test(event.reason);
                const msg = rateLimited ? event.reason : name + ' 재연결 중';
                setStatus(msg, 'warn');
                armWatchdog();
                showDisconnectedOrEmptyNotice({
                  title: msg,
                  description: rateLimited
                    ? '요청 제한이 해제되면 자동으로 다시 연결됩니다.'
                    : defaultNextActionFor(context, 'warn'),
                  tone: 'warn',
                  showRetry: true,
                  context,
                });
              } else {
                clearWatchdog();
                setStatus(event?.reason || name + ' 연결이 종료되었습니다.', 'error');
                showDisconnectedOrEmptyNotice({
                  title: formatDepthErrorMessage(event?.reason, name + ' 연결이 종료되었습니다.'),
                  description: defaultNextActionFor(context, 'error'),
                  tone: 'error',
                  showRetry: true,
                  context,
                });
              }
            },
          },
        );
        signal.addEventListener('abort', () => sub?.close(), { once: true });

        // Fetch stored history in parallel without ever blocking live subscribeHeatmap
        if (fetchHistory && typeof deskClient.getHeatmapHistory === 'function') {
          const to = Date.now();
          const from = to - defaultHistoryWindowMs;
          const historyAbort = new AbortController();
          const historyTimer = setTimeout(() => historyAbort.abort(), historyFetchTimeoutMs);
          historyTimer.unref?.();
          const onMainAbort = () => {
            clearTimeout(historyTimer);
            historyAbort.abort();
          };
          signal.addEventListener('abort', onMainAbort, { once: true });
          Promise.resolve(
            deskClient.getHeatmapHistory({ market: context.market, symbol: context.symbol, from, to, maxColumns: 1600 }, { signal: historyAbort.signal }),
          )
            .then(res => {
              clearTimeout(historyTimer);
              signal.removeEventListener('abort', onMainAbort);
              if (signal.aborted) return;
              if (res && Array.isArray(res.columns)) {
                engineConfirmed = true;
                stopLegacyFallback();
                const hasHistoryData = Boolean(
                  res.columns.length > 0
                  || (Array.isArray(res.bubbles) && res.bubbles.length > 0)
                  || (Array.isArray(res.cvd) && res.cvd.length > 0),
                );
                if (hasHistoryData) {
                  applyHeatmapEvent(res, { fromHistory: true });
                }
                if (res.partial) {
                  setStatus(res.partialReason || '이력 읽기 실패');
                }
              } else if (allowProbeLegacyFallback && !engineConfirmed) {
                // Backend explicitly returned a non-heatmap response (no columns array): cleanly fall back to legacy transport
                clearWatchdog();
                sub?.close();
                startLegacyFallback({ subscribeLiveTrades: false });
              }
            })
            .catch(err => {
              clearTimeout(historyTimer);
              signal.removeEventListener('abort', onMainAbort);
              if (!signal.aborted && err?.name !== 'AbortError') {
                setStatus('이력 읽기 실패');
              }
              // On transient history fetch error/timeout, keep live subscribeHeatmap running without locking into legacy
            });
        }
      };

      startEngineHeatmap({ fetchHistory: true });
      return;
    }

    function startLegacyDepthTransport(transportSignal = signal, { subscribeLiveTrades = true } = {}) {
      if (transportSignal.aborted) return;
      if (context.market === 'us' && context.usDepth) {
        attachTradeFeeds(transportSignal, { subscribeLive: subscribeLiveTrades });
        const sub = deskClient.subscribeDepth(
          { market: context.market, symbol: context.symbol },
          {
            onDepth(book) {
              if (transportSignal.aborted) return;
              push(book, 'us', context);
              setStatus(name + ' · 실행 중 축적');
            },
            onStatus(event) {
              if (transportSignal.aborted) return;
              const msg = typeof event === 'string' ? event : event?.message;
              if (msg) setStatus(msg);
            },
            onUnavailable(event) {
              sub?.close();
              if (!transportSignal.aborted) {
                const msg = formatDepthErrorMessage(event?.message, '호가 스트림을 사용할 수 없습니다.');
                setStatus(msg, 'error');
                showDisconnectedOrEmptyNotice({
                  title: msg,
                  description: defaultNextActionFor(context, 'error'),
                  tone: 'error',
                  showRetry: true,
                  context,
                });
              }
            },
            onError(error) {
              if (!transportSignal.aborted) {
                const tone = error?.retryable === false ? 'error' : 'warn';
                const msg = error?.retryable === false
                  ? formatDepthErrorMessage(error.message, name + ' 오류')
                  : name + ' 재연결 중';
                setStatus(msg, tone);
                showDisconnectedOrEmptyNotice({
                  title: msg,
                  description: defaultNextActionFor(context, tone),
                  tone,
                  showRetry: true,
                  context,
                });
              }
            },
            onClose(event) {
              if (transportSignal.aborted) return;
              if (event?.recoverable) {
                const rateLimited = event?.reason && /제한|429/.test(event.reason);
                const msg = rateLimited ? event.reason : name + ' 재연결 중';
                setStatus(msg, 'warn');
                showDisconnectedOrEmptyNotice({
                  title: msg,
                  description: defaultNextActionFor(context, 'warn'),
                  tone: 'warn',
                  showRetry: true,
                  context,
                });
              } else {
                setStatus(event?.reason || name + ' 연결이 종료되었습니다.', 'error');
                showDisconnectedOrEmptyNotice({
                  title: formatDepthErrorMessage(event?.reason, name + ' 연결이 종료되었습니다.'),
                  description: defaultNextActionFor(context, 'error'),
                  tone: 'error',
                  showRetry: true,
                  context,
                });
              }
            },
          },
        );
        transportSignal.addEventListener('abort', () => sub?.close(), { once: true });
        return;
      }

      attachTradeFeeds(transportSignal, { subscribeLive: subscribeLiveTrades });

      async function sample() {
        let delay = period;
        try {
          if (context.market !== 'kr' || !context.broker) {
            const book = await deskClient.getDepth({ market: context.market, symbol: context.symbol }, { signal: transportSignal });
            if (transportSignal.aborted) return;
            delay = book.retryMs ?? delay;
            if (!book.bids.length || !book.asks.length) {
              latest = undefined;
              const msg = book.message ?? (book.source + ' · 매수·매도 호가 대기');
              setStatus(msg);
              showDisconnectedOrEmptyNotice({
                title: msg,
                description: defaultEmptyReasonFor(context) || '장 운영 시간이나 종목 호가 상태를 확인하세요.',
                tone: 'waiting',
                showRetry: !hasAnyCollectedData(),
                context,
              });
              return;
            }
            latest = { book, seen: Date.now() };
          }
          if (transportSignal.aborted) return;
          if (latest && Date.now() - latest.seen < 30000) {
            push(latest.book, context.market, context);
            setStatus((latest.book.source ?? name) + ' · 실행 중 축적');
          } else if (latest) {
            setStatus('신규 호가 대기 중');
          }
        } catch (error) {
          if (!transportSignal.aborted) {
            const msg = formatDepthErrorMessage(error?.message, '스냅샷 조회 실패');
            setStatus(msg, 'error');
            showDisconnectedOrEmptyNotice({
              title: msg,
              description: defaultNextActionFor(context, 'error'),
              tone: 'error',
              showRetry: true,
              context,
            });
          }
        } finally {
          if (!transportSignal.aborted) timer = setTimeout(sample, delay);
        }
      }
      void sample();
    }

    startLegacyDepthTransport();
  }

  function setActive(visible) {
    active = visible === true;
    button?.setAttribute('aria-expanded', String(active));
    if (active) reset();
    else stop();
  }

  function onToggle() {
    const next = panel ? panel.hidden : !active;
    if (panel) panel.hidden = !next;
    setActive(next);
  }

  function onVisibilityChange() {
    if (document.hidden) save();
  }

  let resizeObserver;
  if (typeof ResizeObserver !== 'undefined') {
    const observeTarget = canvas || panel;
    if (observeTarget) {
      resizeObserver = new ResizeObserver(() => resizeChart());
      resizeObserver.observe(observeTarget);
      if (panel && panel !== observeTarget && typeof panel.appendChild === 'function') {
        resizeObserver.observe(panel);
      }
    }
  }

  button?.addEventListener('click', onToggle);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', save);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);

  const readTradeStats = () => ({
    bubbles: proHandle ? proHandle.getTradeCount() : bubbles.length,
    cvd: proHandle ? proHandle.getCvdCount() : cvdSeries.length,
  });

  return {
    reset,
    setActive,
    getTradeStats: readTradeStats,
    getState: () => {
      const stats = readTradeStats();
      const stateObj = {
        enabled: Boolean(active),
        columns: proHandle
          ? proHandle.getSnapshotCount()
          : (Array.isArray(chart?.cols) ? chart.cols.length : 0),
        collectedSince: Number.isFinite(collectedSince) ? collectedSince : null,
      };
      Object.defineProperties(stateObj, {
        bubbles: { value: stats.bubbles, enumerable: false, configurable: true },
        cvd: { value: stats.cvd, enumerable: false, configurable: true },
      });
      return stateObj;
    },
    accept(book) { if (active) latest = { book, seen: Date.now() }; },
    destroy() {
      active = false;
      stop();
      resizeObserver?.disconnect();
      if (proHost && proHost.parentNode) {
        proHost.parentNode.removeChild(proHost);
      }
      proHost = null;
      if (toolbarEl && toolbarEl.parentNode) {
        toolbarEl.parentNode.removeChild(toolbarEl);
      }
      toolbarEl = null;
      fitButton = null;
      expandButton = null;
      if (panelKeydownHandler && panel && typeof panel.removeEventListener === 'function') {
        panel.removeEventListener('keydown', panelKeydownHandler);
      }
      panelKeydownHandler = null;
      if (noticeEl && noticeEl.parentNode) {
        noticeEl.parentNode.removeChild(noticeEl);
      }
      noticeEl = null;
      noticeTitleEl = null;
      noticeDescEl = null;
      noticeRetryBtn = null;
      noticeDismissBtn = null;
      if (canvas) {
        canvas.hidden = canvasPrevHidden;
        if (canvas.style) canvas.style.display = canvasPrevDisplay;
      }
      button?.removeEventListener('click', onToggle);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', save);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
    },
  };
}
