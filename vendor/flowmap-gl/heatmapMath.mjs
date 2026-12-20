/**
 * Pure sampling, transfer and style math for the heatmap draw pass: view and
 * channel types, mip-level and smoothing selection, the transfer curve, pixel
 * style and DPR sanitising. Only uploadFloatArray touches GL, and nothing here
 * owns GL state.
 */

export const DEPTH_CHANNEL_CODE = {
  sum: 0,
  bid: 1,
  ask: 2,
  imbalance: 3,
};

export const DEFAULT_DEPTH_CHANNEL = 'sum';

export const PIXEL_BLOCK_CSS = 6;
export const PIXEL_LEVELS = 7;

export const CHART_STYLES = ['normal', 'pixel'];
export const DEFAULT_CHART_STYLE = 'normal';

export function chartStyleOf(value) {
  return value === 'pixel' ? 'pixel' : 'normal';
}

export function pixelBlockPx(dpr) {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return Math.max(1, Math.round(PIXEL_BLOCK_CSS * ratio));
}

export function posterizePixelLevel(v) {
  const x = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  const steps = PIXEL_LEVELS - 1;
  return Math.min(Math.floor(x * PIXEL_LEVELS) / steps, 1);
}

export function depthChannelOf(value) {
  return value === 'bid' || value === 'ask' || value === 'imbalance' ? value : 'sum';
}

export const TILE_UNIT = 0;
export const LUT_UNIT = 1;
export const MIP1_UNIT = 2;
export const MIP2_UNIT = 3;
export const ROWMIP_UNIT = 4;
export const GEOMETRY_UNIT = 6;
export const RESOLUTION_UNIT = 7;

export const DEFAULT_DISPLAY_GAMMA = 0.653;

export function gammaForContrast(contrast) {
  const c = Math.min(100, Math.max(0, contrast));
  return 0.5 + (c / 100) * 0.9;
}

export const DEFAULT_CONTRAST = 17;

export const TRANSFER_LOG_SCALE = 6.0;

export const TRANSFER_LOW_SPAN = 0.85;

export const DEFAULT_KNEE_FRACTION = 0.55;

export function clampKneeFraction(v) {
  return Math.min(0.95, Math.max(0.05, Number.isFinite(v) ? v : DEFAULT_KNEE_FRACTION));
}

export function transferCurve(t, { knee, gamma, logScale, lowSpan }) {
  const tc = Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0;
  const k = Number.isFinite(knee)
    ? Math.min(0.999999, Math.max(0.000001, knee))
    : DEFAULT_KNEE_FRACTION;
  const g = Number.isFinite(gamma) ? Math.max(1e-6, gamma) : 1;
  const L = Number.isFinite(logScale) && logScale > 0 ? logScale : TRANSFER_LOG_SCALE;
  const S =
    typeof lowSpan === 'number' && Number.isFinite(lowSpan) && lowSpan > 0 && lowSpan < 1
      ? lowSpan
      : TRANSFER_LOW_SPAN;
  if (tc <= k) return S * Math.pow(tc / k, g);
  return S + (1 - S) * (Math.log1p((L * (tc - k)) / (1 - k)) / Math.log1p(L));
}

export const TOLERANCE_MAX_FLOOR = 0.85;

export const DEFAULT_TOLERANCE = 0;

export function floorForTolerance(tolerance, normalizer) {
  return normalizer?.floorForTolerance(tolerance) ?? 0;
}

export const ROW_MIP_EDGE = 1.5;

export function selectLevel(
  rowsPerPixel,
  maxLevel,
  colPerPixel = 1,
  levelFloor = 0,
) {
  if (maxLevel <= 0) return { level: 0, blk: 1, nRowTaps: 1 };
  const rpp = Number.isFinite(rowsPerPixel) ? rowsPerPixel : 1;
  const cpp = Number.isFinite(colPerPixel) ? colPerPixel : 1;
  const rowLevel = rpp >= 2.5 ? Math.max(1, Math.min(maxLevel, Math.floor(Math.log2(rpp) / 2))) : 0;
  const colLevel = cpp > 1 ? Math.min(maxLevel, Math.floor(Math.log2(cpp) / 2)) : 0;
  const floorLevel = Number.isFinite(levelFloor)
    ? Math.max(0, Math.min(maxLevel, Math.floor(levelFloor)))
    : 0;
  const rowOnly = rpp >= ROW_MIP_EDGE && cpp < 1.5 && floorLevel === 0;
  const level = Math.max(floorLevel, Math.max(0, Math.max(rowLevel, colLevel)));
  const blk = 4 ** level;
  const nRowTaps = Math.max(1, Math.min(4, Math.ceil(rpp / blk)));
  return rowOnly ? { level, blk, nRowTaps, rowOnly: true } : { level, blk, nRowTaps };
}

export function levelBlendFor(fp, maxLevel, levelFloor = 0) {
  if (!Number.isFinite(fp) || fp <= 0) return { level: 0, finerLevel: -1, fade: 0 };
  const maxL = Number.isFinite(maxLevel) ? Math.max(0, Math.floor(maxLevel)) : 0;
  const floor = Number.isFinite(levelFloor)
    ? Math.max(0, Math.min(maxL, Math.floor(levelFloor)))
    : 0;
  if (maxL < 1 || floor > 0) {
    return { level: Math.max(0, Math.min(floor, maxL)), finerLevel: -1, fade: 0 };
  }
  const kRaw = Math.ceil(Math.log2(fp) / 2);
  if (kRaw <= 0) return { level: 0, finerLevel: -1, fade: 0 };
  const k = Math.min(maxL, kRaw);
  const boundary = 4 ** k;
  const bandLo = boundary * 0.55;
  if (fp <= bandLo) return { level: k - 1, finerLevel: -1, fade: 0 };
  if (fp >= boundary) return { level: k, finerLevel: -1, fade: 1 };
  const t = (fp - bandLo) / (boundary - bandLo);
  const w = t;
  return { level: k, finerLevel: k - 1, fade: w };
}

export const SMOOTH_SIGMA_PX = 2.5;
export const SMOOTH_MAX_TAPS = 9;
export const SMOOTH_SIGMA_COLS_MIN = 0.12;
export const SMOOTH_SIGMA_COLS_MAX = 2.0;

export const SMOOTH_TAPS_TIERS = [
  { maxSigma: 0.35, taps: 1 },
  { maxSigma: 0.75, taps: 3 },
  { maxSigma: 1.25, taps: 5 },
  { maxSigma: Number.POSITIVE_INFINITY, taps: 9 },
];

export function smoothPlanFor(colsPerPixel) {
  const cpp = Number.isFinite(colsPerPixel) ? Math.max(0, colsPerPixel) : 0;
  const sigmaCols = Math.min(
    SMOOTH_SIGMA_COLS_MAX,
    Math.max(SMOOTH_SIGMA_COLS_MIN, SMOOTH_SIGMA_PX * cpp),
  );
  let taps = SMOOTH_MAX_TAPS;
  for (const tier of SMOOTH_TAPS_TIERS) {
    if (sigmaCols <= tier.maxSigma) {
      taps = tier.taps;
      break;
    }
  }
  return { sigmaCols, taps };
}

export const SMOOTH_ROW_SIGMA_PX = 2.2;
export const SMOOTH_ROW_BAND_MAX_PX = 10;

export function rowSmoothDyFor(rowsPerPixel) {
  if (!Number.isFinite(rowsPerPixel) || rowsPerPixel <= 0) return 0;
  const dyRows = SMOOTH_ROW_SIGMA_PX * rowsPerPixel;
  const capRows = (SMOOTH_ROW_BAND_MAX_PX / 2) * rowsPerPixel;
  return Math.min(dyRows, capRows);
}

export const SMOOTH_ROW_MIP_DY = 1;

let gaussMemo = null;

export function gaussianTaps(sigmaCols, taps) {
  const count = Math.max(1, Math.min(SMOOTH_MAX_TAPS, Math.round(taps)));
  if (gaussMemo !== null && gaussMemo.sigma === sigmaCols && gaussMemo.count === count) return gaussMemo.out;
  const out = buildGaussianTaps(sigmaCols, count);
  gaussMemo = { sigma: sigmaCols, count, out };
  return out;
}

export function buildGaussianTaps(sigmaCols, count) {
  const offsets = new Float32Array(SMOOTH_MAX_TAPS);
  const weights = new Float32Array(SMOOTH_MAX_TAPS);
  const half = (count - 1) / 2;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const off = i - half;
    const rel = off / sigmaCols;
    const w = Math.exp(-0.5 * rel * rel);
    offsets[i] = off;
    weights[i] = w;
    sum += w;
  }
  for (let i = 0; i < count; i++) weights[i] /= sum;
  return { offsets, weights };
}

export function rowFadeFor(rowsPerPixel) {
  if (!Number.isFinite(rowsPerPixel) || rowsPerPixel <= ROW_MIP_EDGE) return 0;
  if (rowsPerPixel >= 2.5) return 1;
  return (rowsPerPixel - ROW_MIP_EDGE) / (2.5 - ROW_MIP_EDGE);
}

export function effectiveRowMode(rowsPerPixel, rowUsable, rowEligible = true) {
  if (!rowUsable || !rowEligible) return { rowOnly: false, rowFade: 0 };
  const raw = rowFadeFor(rowsPerPixel);
  const knee = rowFadeFor(ROW_MIP_EDGE);
  const rowFade = raw <= knee ? 0 : (raw - knee) / (1 - knee);
  return { rowOnly: rowFade > 0, rowFade };
}

export function rowMipSoftenFor(rowsPerPixel) {
  if (!Number.isFinite(rowsPerPixel)) return 0;
  return rowsPerPixel >= ROW_MIP_EDGE ? SMOOTH_ROW_MIP_DY : 0;
}

export const SMOOTH_ROW_MIP_SIGMA_PX = 2.0;
export const SMOOTH_ROW_MIP_TAPS = 7;

let rowMipMemo = null;

export function rowMipWeightsFor(rowsPerPixel) {
  const rpp = Number.isFinite(rowsPerPixel) ? Math.max(1e-6, rowsPerPixel) : 1;
  const sigmaTexels = Math.min(2.5, Math.max(0.4, (SMOOTH_ROW_MIP_SIGMA_PX * rpp) / 4));
  if (rowMipMemo !== null && rowMipMemo.sigmaTexels === sigmaTexels) return rowMipMemo.w;
  const w = new Float32Array(SMOOTH_ROW_MIP_TAPS);
  const half = (SMOOTH_ROW_MIP_TAPS - 1) / 2;
  let sum = 0;
  for (let i = 0; i < SMOOTH_ROW_MIP_TAPS; i++) {
    const off = (i - half) / sigmaTexels;
    const val = Math.exp(-0.5 * off * off);
    w[i] = val;
    sum += val;
  }
  for (let i = 0; i < w.length; i++) w[i] /= sum;
  rowMipMemo = { sigmaTexels, w };
  return w;
}

export function sanitizeDpr(ratio) {
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

export function uploadFloatArray(gl, location, data) {
  const fn = gl.uniform1fv;
  if (typeof fn === 'function') fn.call(gl, location, data);
}
