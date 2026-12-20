/**
 * Bookmap-style liquidity heatmap color ramp and log/quantile normalization.
 *
 * Ramp: dark navy (#070d26) -> blue (#1240a8) -> cyan (#00c4d4)
 *       -> yellow (#f5e033) -> orange (#ff7a18) -> red (#e6192e) -> white (#ffffff).
 */

/**
 * Default Bookmap-style color stops: [position 0..1, r, g, b].
 * @type {ReadonlyArray<readonly [number, number, number, number]>}
 */
import { PALETTE_STOPS as PRO_PALETTE_STOPS } from './heatmap-pro/colormap.js';

export const BOOKMAP_STOPS = Object.freeze([
  [0.0, 7, 13, 38],     // #070d26 dark navy
  [0.18, 18, 64, 168],  // #1240a8 blue
  [0.38, 0, 196, 212],  // #00c4d4 cyan
  [0.58, 245, 224, 51], // #f5e033 yellow
  [0.76, 255, 122, 24], // #ff7a18 orange
  [0.9, 230, 25, 46],   // #e6192e red
  [1.0, 255, 255, 255], // #ffffff extreme white
]);

export const BOOKMAP_PRO_STOPS = PRO_PALETTE_STOPS.bookmap;

const MONO_STOPS = Object.freeze([
  [0.0, 8, 18, 36],     // #081224 deep slate blue
  [0.25, 18, 58, 112],  // #123a70 muted blue
  [0.55, 34, 128, 198], // #2280c6 bright blue
  [0.82, 102, 204, 248],// #66ccf8 sky cyan
  [1.0, 255, 255, 255], // #ffffff extreme white
]);

const GRAY_STOPS = Object.freeze([
  [0.0, 16, 16, 16],    // #101010 charcoal
  [0.35, 84, 84, 84],   // #545454 mid gray
  [0.7, 168, 168, 168], // #a8a8a8 light gray
  [1.0, 255, 255, 255], // #ffffff extreme white
]);

/**
 * Available heatmap palettes keyed by name.
 * @type {Readonly<Record<'bookmap' | 'mono' | 'gray', ReadonlyArray<readonly [number, number, number, number]>>>}
 */
export const HEATMAP_PALETTES = Object.freeze({
  bookmap: BOOKMAP_STOPS,
  bookmap_pro: BOOKMAP_PRO_STOPS,
  mono: MONO_STOPS,
  gray: GRAY_STOPS,
});

function clamp01(value) {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampPct(value, fallback) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : fallback;
}

function resolvePositive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function resolvePaletteStops(palette) {
  if (typeof palette === 'string' && Object.prototype.hasOwnProperty.call(HEATMAP_PALETTES, palette)) {
    return HEATMAP_PALETTES[palette];
  }
  return BOOKMAP_STOPS;
}

/**
 * Sample RGB linearly along palette stops at normalized position x in [0, 1].
 */
function sampleStops(x, stops) {
  const clamped = clamp01(x);
  let k = 0;
  while (k < stops.length - 2 && clamped > stops[k + 1][0]) {
    k++;
  }
  const [x0, r0, g0, b0] = stops[k];
  const [x1, r1, g1, b1] = stops[k + 1];
  const span = x1 - x0 || 1;
  const f = clamp01((clamped - x0) / span);
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
}

/**
 * Build a 256-step Bookmap-style palette with both CSS rgba() strings and
 * little-endian 0xAABBGGRR Uint32Array entries for ImageData rendering.
 *
 * Even step 0 / low-volume steps keep at least `minAlpha` opacity in dark navy/blue
 * so the heatmap background renders continuously without transparent gaps.
 *
 * @param {object} [options]
 * @param {number} [options.gamma=0.85]
 * @param {number} [options.gain=1.0]
 * @param {number} [options.maxAlpha=0.92]
 * @param {number} [options.minAlpha=0.35]
 * @param {'bookmap'|'mono'|'gray'} [options.palette='bookmap']
 * @param {number} [options.lowCutoffPct=0]
 * @param {number} [options.highCutoffPct=100]
 * @param {boolean} [options.logScale=true]
 * @returns {{ css: string[], abgr: Uint32Array }}
 */
export function buildBookmapPalette({
  gamma = 0.85,
  gain = 1.0,
  maxAlpha = 0.92,
  minAlpha = 0.35,
  palette = 'bookmap',
  lowCutoffPct = 0,
  highCutoffPct = 100,
  logScale = true,
} = {}) {
  void logScale;
  const stops = resolvePaletteStops(palette);
  const safeGamma = resolvePositive(gamma, 0.85);
  const safeGain = resolvePositive(gain, 1.0);
  const safeMinAlpha = clamp01(Number.isFinite(minAlpha) ? minAlpha : 0.35);
  const rawMaxAlpha = clamp01(Number.isFinite(maxAlpha) ? maxAlpha : 0.92);
  const safeMaxAlpha = Math.max(safeMinAlpha, rawMaxAlpha);
  const safeLowPct = clampPct(lowCutoffPct, 0);
  const safeHighPct = Math.max(safeLowPct, clampPct(highCutoffPct, 100));
  const lowT = safeLowPct / 100;
  const highT = safeHighPct / 100;
  const hasCutoff = safeLowPct > 0 || safeHighPct < 100;

  const css = new Array(256);
  const abgr = new Uint32Array(256);

  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    if (safeLowPct > 0 && t * 100 < safeLowPct) {
      const [r, g, b] = sampleStops(0, stops);
      css[i] = `rgba(${r},${g},${b},0)`;
      abgr[i] = ((b << 16) | (g << 8) | r) >>> 0;
      continue;
    }

    const effectiveT = hasCutoff
      ? (highT > lowT ? clamp01((t - lowT) / (highT - lowT)) : 1)
      : t;
    const x = effectiveT === 0 ? 0 : Math.pow(clamp01(effectiveT * safeGain), safeGamma);
    const [r, g, b] = sampleStops(x, stops);
    const alpha = safeMinAlpha + (safeMaxAlpha - safeMinAlpha) * x;
    const aStr = +alpha.toFixed(3);
    const aByte = Math.round(alpha * 255) & 0xff;

    css[i] = `rgba(${r},${g},${b},${aStr})`;
    abgr[i] = ((aByte << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }

  return { css, abgr };
}

/**
 * Extract the volume array/typed-array from a column entry.
 */
function extractColumnVolumes(col) {
  if (!col) return null;
  if (Array.isArray(col) || ArrayBuffer.isView(col)) return col;
  if (col.v != null) return col.v;
  if (col.volumes != null) return col.volumes;
  return null;
}

/**
 * Sample quantile from a pre-sorted Float64Array.
 */
function readSortedQuantile(sorted, percentile) {
  if (!sorted || sorted.length === 0) return 0;
  const p = Math.min(1, Math.max(0, percentile));
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  const frac = pos - lo;
  return sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
}

/**
 * Collect sorted positive samples in log1p or linear space across columns [startIdx..endIdx].
 */
function collectSortedSamples(columns, startIdx, endIdx, useLog) {
  if (!Array.isArray(columns) || columns.length === 0) return null;
  const start = Math.max(0, Number.isFinite(startIdx) ? Math.floor(startIdx) : 0);
  const rawEnd = Number.isFinite(endIdx) ? Math.floor(endIdx) : columns.length - 1;
  const end = Math.min(columns.length - 1, rawEnd);
  if (start > end) return null;

  const samples = [];
  for (let ci = start; ci <= end; ci++) {
    const vols = extractColumnVolumes(columns[ci]);
    if (!vols || typeof vols.length !== 'number') continue;
    for (let j = 0; j < vols.length; j++) {
      const v = vols[j];
      if (Number.isFinite(v) && v > 0) {
        samples.push(useLog ? Math.log1p(v) : v);
      }
    }
  }
  if (samples.length === 0) return null;
  const sorted = Float64Array.from(samples);
  sorted.sort();
  return sorted;
}

/**
 * Compute the log-scale normalization ceiling (`logMax`) over visible columns
 * using the `Math.log1p(v)` distribution at the given percentile (default p98),
 * with optional exponential smoothing against `prevLogMax`.
 *
 * @param {Array<object|ArrayLike<number>>} columns
 * @param {object} [options]
 * @param {number} [options.startIdx=0]
 * @param {number} [options.endIdx]
 * @param {number} [options.percentile=0.98]
 * @param {number} [options.prevLogMax]
 * @param {number} [options.smoothing=0.25]
 * @param {boolean} [options.logScale=true]
 * @returns {number}
 */
export function computeVisibleScale(
  columns,
  {
    startIdx = 0,
    endIdx,
    percentile = 0.98,
    prevLogMax,
    smoothing = 0.25,
    logScale = true,
  } = {},
) {
  const fallback = Number.isFinite(prevLogMax) && prevLogMax > 0 ? prevLogMax : 0;
  const useLog = logScale !== false;
  const sorted = collectSortedSamples(columns, startIdx, endIdx, useLog);
  if (!sorted) return fallback;

  const p = Number.isFinite(percentile)
    ? Math.min(1, Math.max(0.01, percentile))
    : 0.98;
  const rawLogMax = readSortedQuantile(sorted, p);

  if (Number.isFinite(prevLogMax) && prevLogMax > 0) {
    const alpha = clamp01(Number.isFinite(smoothing) ? smoothing : 0.25);
    return prevLogMax + (rawLogMax - prevLogMax) * alpha;
  }

  return rawLogMax;
}

/**
 * Compute Bookmap-style dynamic normalization bounds `{ low, med, high, peak, count }`
 * over visible columns using quantile stretching in log1p (default) or linear space.
 *
 * Unlike a 0-based scale or a `med * 3` ceiling, anchoring `low` near the lower
 * quantile (default p12) and `high` near the upper quantile (default p98) spreads
 * typical resting depth across navy->blue->cyan while pushing true liquidity walls
 * cleanly into yellow->orange->red->white regardless of instrument lot scale.
 *
 * For nearly uniform/thin books (very narrow spread), `high` is gently padded above
 * `low` so flat background levels remain cool blue/navy rather than saturating warm.
 *
 * @param {Array<object|ArrayLike<number>>} columns
 * @param {object} [options]
 * @param {number} [options.startIdx=0]
 * @param {number} [options.endIdx]
 * @param {number} [options.lowPercentile=0.12]
 * @param {number} [options.percentile=0.98]
 * @param {number} [options.peakPercentile=0.997]
 * @param {{ low?: number, high?: number, med?: number, peak?: number } | null} [options.prevScale]
 * @param {number} [options.smoothing=0.25]
 * @param {boolean} [options.logScale=true]
 * @returns {{ low: number, med: number, high: number, peak: number, count: number }}
 */
export function computeVisibleScaleRange(
  columns,
  {
    startIdx = 0,
    endIdx,
    lowPercentile = 0.15,
    percentile = 0.995,
    peakPercentile = 0.997,
    prevScale = null,
    smoothing = 0.25,
    logScale = true,
  } = {},
) {
  const prevHigh = Number.isFinite(prevScale?.high) && prevScale.high > 0 ? prevScale.high : 0;
  const prevLow = Number.isFinite(prevScale?.low) && prevScale.low >= 0 ? prevScale.low : 0;
  const prevMed = Number.isFinite(prevScale?.med) && prevScale.med >= 0 ? prevScale.med : 0;
  const prevPeak = Number.isFinite(prevScale?.peak) && prevScale.peak > 0 ? prevScale.peak : prevHigh;

  const useLog = logScale !== false;
  const sorted = collectSortedSamples(columns, startIdx, endIdx, useLog);
  if (!sorted) {
    return { low: prevLow, med: prevMed, high: prevHigh, peak: prevPeak, count: 0 };
  }

  const pLow = Number.isFinite(lowPercentile) ? Math.min(0.5, Math.max(0, lowPercentile)) : 0.12;
  const pHigh = Number.isFinite(percentile) ? Math.min(1, Math.max(0.5, percentile)) : 0.98;
  const pPeak = Number.isFinite(peakPercentile) ? Math.min(1, Math.max(pHigh, peakPercentile)) : 0.997;

  const rawLow = readSortedQuantile(sorted, pLow);
  const rawMed = readSortedQuantile(sorted, 0.5);
  const rawHigh = readSortedQuantile(sorted, pHigh);
  const rawPeak = readSortedQuantile(sorted, pPeak);

  // Anchor floor just below pLow so weak resting depth sits in dark navy/blue
  // while leaving full contrast headroom for yellow->orange->red->white walls.
  let effLow = rawLow * 0.95;
  let effHigh = rawHigh;

  // Guard flat/uniform books without crushing real walls:
  // If p99.5 is almost identical to p15 (e.g. uniform synthetic book), keep a modest
  // headroom above rawHigh so flat levels stay in the cool blue/cyan band.
  const minSpan = useLog
    ? Math.max(0.8, rawMed * 0.45)
    : Math.max(1e-6, rawMed * 0.6);
  if (effHigh - effLow < minSpan) {
    effLow = Math.max(0, rawMed - minSpan * 0.25);
    effHigh = effLow + minSpan;
  }

  // Ensure effHigh stays strictly above effLow
  if (effHigh <= effLow) {
    effHigh = effLow + (useLog ? 1.0 : Math.max(1, rawHigh));
  }

  let low = effLow;
  let high = effHigh;
  let med = rawMed;
  let peak = Math.max(effHigh, rawPeak);

  if (prevHigh > 0) {
    const alpha = clamp01(Number.isFinite(smoothing) ? smoothing : 0.25);
    low = prevLow + (effLow - prevLow) * alpha;
    high = prevHigh + (effHigh - prevHigh) * alpha;
    med = prevMed > 0 ? prevMed + (rawMed - prevMed) * alpha : rawMed;
    peak = prevPeak > 0 ? prevPeak + (peak - prevPeak) * alpha : peak;
    if (high <= low) {
      high = low + (useLog ? 0.5 : Math.max(1e-6, low * 0.25));
    }
  }

  return { low, med, high, peak, count: sorted.length };
}

/**
 * Normalize a resting order-book volume to an integer palette step in `0..255`.
 *
 * @param {number} vol
 * @param {number} logMax
 * @param {object} [options]
 * @param {number} [options.logMin=0] Optional lower quantile floor in the same space as `logMax`
 * @param {number} [options.gain=1.0]
 * @param {number} [options.gamma=0.85]
 * @param {'bookmap'|'mono'|'gray'} [options.palette='bookmap']
 * @param {number} [options.lowCutoffPct=0]
 * @param {number} [options.highCutoffPct=100]
 * @param {boolean} [options.logScale=true]
 * @returns {number}
 */
export function normalizeVolumeToStep(
  vol,
  logMax,
  {
    logMin = 0,
    gain = 1.0,
    gamma = 0.85,
    palette = 'bookmap',
    lowCutoffPct = 0,
    highCutoffPct = 100,
    logScale = true,
  } = {},
) {
  void palette;
  if (!Number.isFinite(vol) || vol <= 0 || !Number.isFinite(logMax) || logMax <= 0) {
    return 0;
  }

  const safeGain = Number.isFinite(gain) ? Math.max(0, gain) : 1.0;
  if (safeGain === 0) return 0;
  const safeGamma = resolvePositive(gamma, 0.85);
  const safeLowPct = clampPct(lowCutoffPct, 0);
  const safeHighPct = Math.max(safeLowPct, clampPct(highCutoffPct, 100));
  const lowT = safeLowPct / 100;
  const highT = safeHighPct / 100;

  const safeLogMin = Number.isFinite(logMin) && logMin > 0 && logMin < logMax ? logMin : 0;
  const span = Math.max(1e-9, logMax - safeLogMin);
  const numerator = logScale !== false ? Math.log1p(vol) : vol;
  const ratio = (numerator - safeLogMin) / span;
  const scaled = clamp01(ratio * safeGain);

  if (safeLowPct > 0 && scaled < lowT) return 0;
  if (safeHighPct < 100 && scaled >= highT) return 255;

  const remapped = (safeLowPct > 0 || safeHighPct < 100)
    ? (highT > lowT ? clamp01((scaled - lowT) / (highT - lowT)) : 1)
    : scaled;
  const curved = Math.pow(remapped, safeGamma);

  return Math.min(255, Math.max(0, Math.round(curved * 255)));
}
