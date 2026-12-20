/**
 * Viewport-percentile log-histogram normalizer with EMA smoothing and adaptive wall detection.
 * Prevents washed-out or blank heatmaps when resting liquidity changes across
 * symbols (e.g. BTCUSDT qty 0.5..500 vs altcoins 10..10,000,000) or zoom levels,
 * while automatically tuning contrast sensitivity so resting walls stand out cleanly.
 */

const DEFAULT_BINS = 256;
const LOG_MIN = Math.log(1e-6);
const LOG_MAX = Math.log(1e12);
const BIN_SCALE = DEFAULT_BINS / (LOG_MAX - LOG_MIN);

export class ViewportNormalizer {
  constructor({
    lowPercentile = 34,
    highPercentile = 99.0,
    wallPercentile = 92,
    emaAlpha = 0.25,
    logScale = true,
    autoContrast = true,
  } = {}) {
    this.lowPercentile = lowPercentile;
    this.highPercentile = highPercentile;
    this.wallPercentile = wallPercentile;
    this.emaAlpha = emaAlpha;
    this.logScale = logScale;
    this.autoContrast = autoContrast;
    this._hist = new Uint32Array(DEFAULT_BINS);
    this._emaLow = 0;
    this._emaHigh = 0;
    this._emaWall = 0;
    this._seeded = false;
  }

  configure({ lowPercentile, highPercentile, wallPercentile, emaAlpha, logScale, autoContrast } = {}) {
    if (Number.isFinite(lowPercentile)) {
      this.lowPercentile = Math.max(0, Math.min(95, lowPercentile));
    }
    if (Number.isFinite(highPercentile)) {
      this.highPercentile = Math.max(this.lowPercentile + 1, Math.min(100, highPercentile));
    }
    if (Number.isFinite(wallPercentile)) {
      this.wallPercentile = Math.max(50, Math.min(99.5, wallPercentile));
    }
    if (Number.isFinite(emaAlpha) && emaAlpha > 0 && emaAlpha <= 1) {
      this.emaAlpha = emaAlpha;
    }
    if (typeof logScale === 'boolean') {
      this.logScale = logScale;
    }
    if (typeof autoContrast === 'boolean') {
      this.autoContrast = autoContrast;
    }
  }

  reset() {
    this._emaLow = 0;
    this._emaHigh = 0;
    this._emaWall = 0;
    this._seeded = false;
  }

  /**
   * Computes smoothed [minVal, maxVal, wallThreshold] from an interleaved RG Float32Array
   * (bid, ask) of length w * h * 2.
   */
  updateFromGrid(grid, gain = 1.0) {
    const hist = this._hist;
    hist.fill(0);
    let count = 0;
    let rawMax = 0;
    let rawMin = Infinity;

    for (let i = 0; i < grid.length; i += 2) {
      const total = grid[i] + grid[i + 1];
      if (!(total > 0) || !Number.isFinite(total)) continue;
      count += 1;
      if (total > rawMax) rawMax = total;
      if (total < rawMin) rawMin = total;
      const lv = Math.log(total);
      let bin = Math.floor((lv - LOG_MIN) * BIN_SCALE);
      if (bin < 0) bin = 0;
      else if (bin >= DEFAULT_BINS) bin = DEFAULT_BINS - 1;
      hist[bin] += 1;
    }

    if (count === 0 || !(rawMax > 0)) {
      return { minVal: 0, maxVal: 1, wallThreshold: 0.75, count: 0, rawMax: 0 };
    }

    const pLow = this._quantile(count, this.lowPercentile / 100);
    const pMed = this._quantile(count, 0.5);
    const pWallRaw = this._quantile(count, this.wallPercentile / 100);
    let pHigh = Math.max(this._quantile(count, this.highPercentile / 100), pLow * 1.25);

    // Adaptive auto-sensitivity: when heavy resting walls tower over median depth,
    // keep the upper ceiling high enough that normal levels stay calm blue/cyan
    // while true liquidity walls ignite orange/crimson/white-hot.
    if (this.autoContrast && pMed > 0) {
      const tailRatio = rawMax / Math.max(pMed, 1e-6);
      if (tailRatio > 8) {
        const p995 = this._quantile(count, 0.995);
        pHigh = Math.max(pHigh, p995 * 0.95);
      } else if (tailRatio < 2.2) {
        // Flat/uniform book: tighten ceiling gently so subtle gradients remain visible
        pHigh = Math.max(pLow * 1.4, pHigh * 0.92);
      }
    }

    const pWall = Math.max(pWallRaw, pMed * 1.8);

    if (!this._seeded) {
      this._emaLow = pLow;
      this._emaHigh = pHigh;
      this._emaWall = pWall;
      this._seeded = true;
    } else {
      const a = this.emaAlpha;
      this._emaLow = this._emaLow + a * (pLow - this._emaLow);
      this._emaHigh = this._emaHigh + a * (pHigh - this._emaHigh);
      this._emaWall = this._emaWall + a * (pWall - this._emaWall);
    }

    const safeGain = Number.isFinite(gain) && gain > 0 ? gain : 1.0;
    const minVal = Math.max(rawMin * 0.25, this._emaLow * 0.65);
    const maxVal = Math.max(minVal * 1.5, this._emaHigh / safeGain);
    const wallThreshold = Math.max(minVal * 1.2, Math.min(maxVal * 0.96, this._emaWall / safeGain));

    return { minVal, maxVal, wallThreshold, count, rawMax };
  }

  _quantile(totalCount, q) {
    const target = Math.max(1, Math.ceil(totalCount * Math.max(0, Math.min(1, q))));
    let acc = 0;
    for (let b = 0; b < DEFAULT_BINS; b++) {
      acc += this._hist[b];
      if (acc >= target) {
        const lv = LOG_MIN + ((b + 0.5) / BIN_SCALE);
        return Math.exp(lv);
      }
    }
    return Math.exp(LOG_MAX);
  }
}

/**
 * Normalizes a single liquidity value into [0, 1] using either log or linear scale.
 */
export function normalizeLiquidity(value, minVal, maxVal, logScale = true) {
  if (!(value > 0) || !(maxVal > minVal)) return 0;
  if (logScale) {
    const lo = Math.log1p(Math.max(0, minVal));
    const hi = Math.log1p(Math.max(minVal + 1e-9, maxVal));
    const v = Math.log1p(value);
    if (hi <= lo) return 1;
    const s = (v - lo) / (hi - lo);
    return s < 0 ? 0 : s > 1 ? 1 : s;
  }
  const s = (value - minVal) / (maxVal - minVal);
  return s < 0 ? 0 : s > 1 ? 1 : s;
}
