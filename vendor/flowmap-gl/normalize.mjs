/**
 * Viewport-percentile normalization.
 *
 * Pure CPU with no GL — histogram merge, percentile, EMA and tile eviction.
 */

import { systemClock } from './clock.mjs';
import { priceToRow, rowToPrice } from './priceScale.mjs';
import { ViewWorker } from './viewWorker.mjs';

const DEFAULT_BINS = 256;
const ROW_BAND = 64;
export const PHYSICAL_NORM_FLOOR = 1e-8;
export const DEFAULT_PERCENTILE = 97;
export const DEFAULT_WHITE_PERCENTILE = 99.7;
export const DEFAULT_HIST_MIN = 1e-8;
export const DEFAULT_HIST_MAX = 1e15;
const DEFAULT_EMA_ALPHA = 0.15;
export const DEFAULT_NORM_FLOOR = 4;
const DEFAULT_MAX_TILES = 128;
const SETTLE_EPS = 0.02;
const NORM_SETTLE_MS = 150;
const NORM_MAX_RETRIES = 3;
const NORM_RETRY_BASE_MS = 2000;
const NORM_RETRY_MAX_MS = 30_000;

const scaleKeys = new WeakMap();
function scaleKeyOf(scale) {
  let key = scaleKeys.get(scale);
  if (key === undefined) {
    key = JSON.stringify(scale);
    scaleKeys.set(scale, key);
  }
  return key;
}

export const TOLERANCE_MAX_NORMALIZED_FLOOR = 0.85;

export function percentileForTolerance(tolerance) {
  if (!Number.isFinite(tolerance)) return 0;
  const value = Math.min(100, Math.max(0, tolerance));
  return value <= 50 ? value : 50 + (value - 50) * 0.8;
}

export function mipSumFactor(level) {
  return 4 ** Math.max(0, Math.floor(level));
}

export function shaderRescale(level) {
  return 1 / mipSumFactor(level);
}

export function normMipScale(level) {
  return mipSumFactor(level) * shaderRescale(level);
}

export class ViewportNormalizer {
  #logMin;
  #logMax;
  #binScale;
  #tiles = new Map();
  #spatialTiles = new Map();
  #replaceableColumns = new Map();
  #sourceColumn;
  #maxSpatialBytes;
  #spatialBytes = 0;
  #directTiles = new Set();
  #admittedColumns = new Map();
  channel = 0;
  #foldedColumns = new Map();
  #merged;
  #mergedTotal = 0;
  #versionN = 0;
  #memoKey = {
    oldest: Number.NaN,
    newest: Number.NaN,
    percentile: -1,
    whitePercentile: -1,
    level: -1,
    version: -1,
    rowLo: Number.NaN, rowHi: Number.NaN, priceLo: Number.NaN, priceHi: Number.NaN, referenceStep: Number.NaN, channel: -1,
  };
  #memoRanks = { knee: 0, white: 0 };
  #mergeCountN = 0;
  #ema = 0;
  #emaKnee = 0;
  #seeded = false;
  #lastRaw = 0;
  #lastRawKnee = 0;
  #frozen = false;
  #snap = false;
  #useWorker;
  #onAsyncReady;
  #clock;
  #worker = null;
  #workerKey = '';
  #workerView = '';
  #workerVersion = -1;
  #workerGeneration = 0;
  #workerFailures = 0;
  #workerFailuresVersion = -1;
  #workerNotBefore = 0;
  #workerWakeAt = Infinity;
  #workerWakeTimer = null;
  calculationState = 'idle';

  constructor(cfg = {}) {
    this.bins = cfg.bins ?? DEFAULT_BINS;
    this.percentile = cfg.percentile ?? DEFAULT_PERCENTILE;
    this.whitePercentile = cfg.whitePercentile ?? DEFAULT_WHITE_PERCENTILE;
    this.colsPerTile = cfg.colsPerTile ?? 256;
    this.floor = cfg.floor ?? DEFAULT_NORM_FLOOR;
    this.alpha = cfg.emaAlpha ?? DEFAULT_EMA_ALPHA;
    this.maxTiles = cfg.maxTiles ?? DEFAULT_MAX_TILES;
    this.#sourceColumn = cfg.sourceColumn;
    this.#maxSpatialBytes = cfg.maxSpatialBytes ?? 16 * 1024 * 1024;
    this.#useWorker = cfg.useWorker ?? false;
    this.#onAsyncReady = cfg.onAsyncReady;
    this.#clock = cfg.clock ?? systemClock;

    const histMin = cfg.histMin ?? DEFAULT_HIST_MIN;
    const histMax = cfg.histMax ?? DEFAULT_HIST_MAX;
    this.#logMin = Math.log(histMin);
    this.#logMax = Math.log(histMax);
    this.#binScale = this.bins / (this.#logMax - this.#logMin);
    this.#merged = new Int32Array(this.bins);
  }

  seed(norm) {
    if (!(norm > 0)) return;
    this.#ema = Math.max(norm, this.floor);
    this.#emaKnee = this.#ema;
    this.#lastRaw = this.#ema;
    this.#lastRawKnee = this.#emaKnee;
    this.#seeded = true;
    this.#versionN++;
  }

  hasData() {
    return this.#tiles.size > 0;
  }

  get retainedTiles() {
    return this.#tiles.size;
  }

  get retainedBytes() {
    let bytes = this.#spatialBytes;
    for (const hist of this.#tiles.values()) bytes += hist.byteLength;
    for (const value of this.#replaceableColumns.values()) bytes += value.histogram.byteLength + value.rows.byteLength;
    return bytes;
  }

  get totalSamples() {
    let total = 0;
    for (const hist of this.#tiles.values()) {
      for (let b = 0; b < this.bins; b++) total += hist[b];
    }
    return total;
  }

  get tilesVersion() {
    return this.#versionN;
  }

  get mergeCount() {
    return this.#mergeCountN;
  }

  get current() {
    return Math.max(this.#ema, this.floor);
  }

  get currentPercentiles() {
    return { knee: Math.max(this.#emaKnee, this.floor), white: Math.max(this.#ema, this.floor) };
  }

  floorForTolerance(tolerance) {
    const percentile = percentileForTolerance(tolerance);
    if (!(percentile > 0) || this.#mergedTotal === 0) return 0;
    const density = this.#readRank(this.#merged, this.#mergedTotal, percentile);
    const margin = 0.95 * Math.exp(-1 / this.#binScale);
    const ratio = density * margin / this.current;
    return Number.isFinite(ratio)
      ? Math.min(TOLERANCE_MAX_NORMALIZED_FLOOR, Math.max(0, ratio))
      : 0;
  }

  #binOf(v) {
    const idx = Math.floor((Math.log(v) - this.#logMin) * this.#binScale);
    return idx < 0 ? 0 : idx >= this.bins ? this.bins - 1 : idx;
  }

  #tileOf(colSeq) {
    return Math.floor(colSeq / this.colsPerTile);
  }

  addColumn(colSeq, bid, ask, scale = null, remember = false) {
    const tile = this.#tileOf(colSeq);
    let hist = this.#tiles.get(tile);
    if (!hist) { this.#evictIfFull(tile); hist = new Int32Array(this.bins); this.#tiles.set(tile, hist); }
    const retain = remember || (scale !== null && !this.#sourceColumn);
    const contribution = retain ? { histogram: new Int32Array(this.bins),
      key: scale ? scaleKeyOf(scale) : null, scale, rows: new Uint16Array(0) } : null;
    const compact = retain ? [] : null;
    let spatial = null;
    if (scale && !this.#directTiles.has(tile)) {
      const key = scaleKeyOf(scale);
      let parts = this.#spatialTiles.get(tile);
      if (!parts) { parts = new Map(); this.#spatialTiles.set(tile, parts); }
      spatial = parts.get(key) ?? null;
      if (!spatial) { spatial = { scale, bands: new Map(), counts: new Map(), columns: new Set() }; parts.set(key, spatial); }
      spatial.columns.add(colSeq);
    }
    for (let r = 0; r < bid.length; r++) {
      const b = bid[r], a = ask?.[r] ?? 0;
      const sum = b + a > 0 ? this.#binOf(b + a) + 1 : 0;
      const bb = b > 0 ? this.#binOf(b) + 1 : 0, ab = a > 0 ? this.#binOf(a) + 1 : 0;
      if (bb) { hist[bb - 1]++; if (contribution) contribution.histogram[bb - 1]++; }
      if (ab) { hist[ab - 1]++; if (contribution) contribution.histogram[ab - 1]++; }
      if (!(bb || ab)) continue;
      if (compact) compact.push(r, sum, bb, ab);
      if (!spatial) continue;
      const band = Math.floor(r / ROW_BAND);
      let channels = spatial.bands.get(band);
      if (!channels) {
        if (this.#spatialBytes + this.bins * 12 > this.#maxSpatialBytes) {
          this.#dropSpatialTile(tile); this.#directTiles.add(tile); spatial = null; continue;
        }
        channels = [new Int32Array(this.bins), new Int32Array(this.bins), new Int32Array(this.bins)];
        spatial.bands.set(band, channels); this.#spatialBytes += this.bins * 12;
      }
      spatial.counts.set(band, (spatial.counts.get(band) ?? 0) + 1);
      if (sum) channels[0][sum - 1]++;
      if (bb) channels[1][bb - 1]++;
      if (ab) channels[2][ab - 1]++;
    }
    this.#versionN++;
    let admitted = this.#admittedColumns.get(tile);
    if (!admitted) { admitted = new Set(); this.#admittedColumns.set(tile, admitted); }
    admitted.add(colSeq);
    if (contribution && compact) {
      contribution.rows = this.bins < 65535 && bid.length <= 65536 ? Uint16Array.from(compact) : Uint32Array.from(compact);
      this.#replaceableColumns.set(colSeq, contribution);
    }
  }

  replaceColumn(colSeq, bid, ask, scale = null) {
    const previous = this.#replaceableColumns.get(colSeq);
    if (previous) {
      const tile = this.#tileOf(colSeq), histogram = this.#tiles.get(tile);
      if (histogram) for (let i = 0; i < this.bins; i++) histogram[i] -= previous.histogram[i];
      const part = previous.key ? this.#spatialTiles.get(tile)?.get(previous.key) : null;
      part?.columns.delete(colSeq);
      if (part) for (let i = 0; i < previous.rows.length; i += 4) {
        const band = Math.floor(previous.rows[i] / ROW_BAND), channels = part.bands.get(band);
        if (!channels) continue;
        for (let ch = 0; ch < 3; ch++) { const bin = previous.rows[i + ch + 1] - 1; if (bin >= 0) channels[ch][bin]--; }
        const count = (part.counts.get(band) ?? 1) - 1;
        if (count <= 0) { part.bands.delete(band); part.counts.delete(band); this.#spatialBytes -= this.bins * 12; }
        else part.counts.set(band, count);
      }
      if (part?.bands.size === 0 && previous.key) this.#spatialTiles.get(tile)?.delete(previous.key);
    }
    this.addColumn(colSeq, bid, ask, scale, true);
  }

  foldColumnFinal(colSeq, bid, ask, scale = null) {
    const tile = this.#tileOf(colSeq);
    const offset = colSeq - tile * this.colsPerTile;
    const word = Math.floor(offset / 32);
    const bit = 1 << (offset % 32);
    let membership = this.#foldedColumns.get(tile);
    if (membership !== undefined && (membership[word] & bit) !== 0) return;
    this.addColumn(colSeq, bid, ask, scale);
    if (membership === undefined) {
      membership = new Uint32Array(Math.ceil(this.colsPerTile / 32));
      this.#foldedColumns.set(tile, membership);
    }
    membership[word] |= bit;
  }

  #evictIfFull(nearTile) {
    if (this.#tiles.size < this.maxTiles) return;
    let victim = -1;
    let bestDist = -1;
    for (const t of this.#tiles.keys()) {
      const d = Math.abs(t - nearTile);
      if (d > bestDist) {
        bestDist = d;
        victim = t;
      }
    }
    if (victim >= 0) {
      this.#tiles.delete(victim);
      this.#dropSpatialTile(victim);
      this.#directTiles.delete(victim);
      this.#admittedColumns.delete(victim);
      for (const col of this.#replaceableColumns.keys()) if (this.#tileOf(col) === victim) this.#replaceableColumns.delete(col);
      this.#foldedColumns.delete(victim);
      this.#versionN++;
    }
  }

  #dropSpatialTile(tile) {
    const parts = this.#spatialTiles.get(tile);
    if (parts) for (const part of parts.values()) this.#spatialBytes -= part.bands.size * this.bins * 12;
    this.#spatialTiles.delete(tile);
  }

  viewportPercentile(col, row, mipLevel) {
    return this.viewportPercentiles(col, row, mipLevel).knee;
  }

  viewportPercentiles(col, row, mipLevel) {
    if (this.#useWorker && this.#sourceColumn && this.#hasDirectTileIn(this.#tileOf(col.oldest), this.#tileOf(col.newest))) {
      return this.#workerPercentiles(col, row, mipLevel);
    }
    const m = this.#memoKey;
    if (
      m.version === this.#versionN &&
      m.oldest === col.oldest &&
      m.newest === col.newest &&
      m.percentile === this.percentile &&
      m.whitePercentile === this.whitePercentile &&
      m.level === mipLevel &&
      m.rowLo === row.lo && m.rowHi === row.hi &&
      Object.is(m.priceLo, row.priceLo) && Object.is(m.priceHi, row.priceHi) && m.channel === this.channel &&
      Object.is(m.referenceStep, row.referenceStep)
    ) {
      return { knee: this.#memoRanks.knee, white: this.#memoRanks.white };
    }
    const ranks = this.#mergePercentiles(col, row, mipLevel);
    m.oldest = col.oldest;
    m.newest = col.newest;
    m.percentile = this.percentile;
    m.whitePercentile = this.whitePercentile;
    m.level = mipLevel;
    m.version = this.#versionN;
    m.rowLo = row.lo; m.rowHi = row.hi; m.priceLo = row.priceLo; m.priceHi = row.priceHi; m.channel = this.channel;
    m.referenceStep = row.referenceStep;
    this.#memoRanks = ranks;
    return { knee: ranks.knee, white: ranks.white };
  }

  #hasDirectTileIn(lo, hi) {
    for (const t of this.#directTiles) if (t >= lo && t <= hi) return true;
    return false;
  }

  #workerPercentiles(col, row, mipLevel) {
    const key = JSON.stringify([col, row, mipLevel, this.channel, this.percentile, this.whitePercentile]);
    const now = this.#clock.now();
    if (this.#versionN !== this.#workerFailuresVersion) {
      this.#workerFailuresVersion = this.#versionN;
      this.#workerFailures = 0;
    }
    if (key !== this.#workerKey) {
      this.#workerKey = key; this.#workerFailures = 0;
      this.#workerNotBefore = this.#workerView === '' ? now : now + NORM_SETTLE_MS;
      if (this.#workerNotBefore > now) this.#wakeWorkerLater(this.#workerNotBefore);
    }
    const stale = this.#workerView !== key || this.#workerVersion !== this.#versionN;
    if (stale && this.#workerFailures <= NORM_MAX_RETRIES && !this.#worker?.busy) {
      if (now < this.#workerNotBefore) this.#wakeWorkerLater(this.#workerNotBefore);
      else this.#startWorkerMerge(col, row, key);
    }
    const hold = Math.max(this.#ema, this.floor);
    if (!this.#mergedTotal) return { knee: hold, white: hold };
    return { knee: Math.max(this.floor, this.#readRank(this.#merged, this.#mergedTotal, this.percentile)),
      white: Math.max(this.floor, this.#readRank(this.#merged, this.#mergedTotal, this.whitePercentile)) };
  }

  #startWorkerMerge(col, row, key) {
    this.#worker ??= new ViewWorker(this.#clock); this.calculationState = 'pending';
    const worker = this.#worker;
    const generation = this.#workerGeneration, version = this.#versionN, read = this.#sourceColumn;
    const oldest = col.oldest, newest = col.newest, admitted = this.#admittedColumns, width = this.colsPerTile;
    const columns = function* () {
      for (let c = oldest; c <= newest; c++) {
        const source = admitted.get(Math.floor(c / width))?.has(c) ? read(c) : null;
        yield source ? { ...source, scale: source.scale ?? null } : null;
      }
    };
    void worker.run({ kind: 'histogram', rowLo: row.lo, rowHi: row.hi, priceLo: row.priceLo,
      priceHi: row.priceHi, referenceStep: row.referenceStep, channel: this.channel,
      bins: this.bins, histMin: Math.exp(this.#logMin), histMax: Math.exp(this.#logMax) }, columns()).then(value => {
      if (generation !== this.#workerGeneration) return;
      this.#merged.set(value.bins); this.#mergedTotal = value.total;
      this.#workerView = key; this.#workerVersion = version; this.#workerFailures = 0;
      this.#mergeCountN++; this.calculationState = 'ready'; this.#onAsyncReady?.();
    }).catch(() => {
      if (generation !== this.#workerGeneration) return;
      if (worker === this.#worker) { worker.dispose(); this.#worker = null; }
      this.#workerFailures += 1; this.calculationState = 'failed';
      this.#workerNotBefore = this.#clock.now() + Math.min(NORM_RETRY_MAX_MS, NORM_RETRY_BASE_MS * 2 ** (this.#workerFailures - 1));
      this.#wakeWorkerLater(this.#workerNotBefore);
      this.#onAsyncReady?.();
    });
  }

  #wakeWorkerLater(at) {
    if (this.#onAsyncReady === undefined || at >= this.#workerWakeAt) return;
    if (this.#workerWakeTimer !== null) this.#clock.clearTimer(this.#workerWakeTimer);
    this.#workerWakeAt = at;
    this.#workerWakeTimer = this.#clock.setTimer(() => {
      this.#workerWakeTimer = null; this.#workerWakeAt = Infinity;
      this.#onAsyncReady?.();
    }, Math.max(0, at - this.#clock.now()));
  }

  #readRank(merged, total, percentile) {
    const rank = (percentile / 100) * total;
    let cum = 0;
    for (let b = 0; b < this.bins; b++) {
      const next = cum + merged[b];
      if (next >= rank) {
        const inBin = merged[b] > 0 ? (rank - cum) / merged[b] : 0;
        const logv = this.#logMin + (b + inBin) / this.#binScale;
        return Math.exp(logv);
      }
      cum = next;
    }
    return Math.exp(this.#logMin + this.bins / this.#binScale);
  }

  #mergePercentiles(col, row, mipLevel) {
    this.#mergeCountN++;
    const merged = this.#merged;
    merged.fill(0);
    let total = 0;
    const tLo = this.#tileOf(col.oldest);
    const tHi = this.#tileOf(col.newest);
    for (let t = tLo; t <= tHi; t++) {
      const hist = this.#tiles.get(t);
      if (hist === undefined) continue;
      const partialTime = t * this.colsPerTile < col.oldest || (t + 1) * this.colsPerTile - 1 > col.newest;
      if (partialTime && (this.#spatialTiles.has(t) || this.#directTiles.has(t))) {
        total += this.#mergeExact(t, row, merged, undefined, undefined, col);
        continue;
      }
      if (this.#directTiles.has(t)) {
        total += this.#mergeExact(t, row, merged);
        continue;
      }
      const spatial = this.#spatialTiles.get(t);
      if (spatial) {
        for (const [key, part] of spatial) {
          const reference = part.scale.kind === 'hybrid' ? part.scale.coreStep : part.scale.step;
          const shift = row.referenceStep && reference > 0 ? Math.log(row.referenceStep / reference) * this.#binScale : 0;
          const lo = row.priceLo !== undefined ? priceToRow(part.scale, row.priceLo) : row.lo;
          const hi = row.priceHi !== undefined ? priceToRow(part.scale, row.priceHi) : row.hi;
          const [first, last] = this.#rowBounds(part.scale, row, lo, hi);
          const bandLo = Math.floor(first / ROW_BAND), bandHi = Math.floor(last / ROW_BAND);
          for (const [band, channels] of part.bands) {
            if (band < bandLo || band > bandHi) continue;
            if (band * ROW_BAND < first || (band + 1) * ROW_BAND - 1 > last) {
              total += this.#mergeExact(t, row, merged, key, band);
              continue;
            }
            const selected = channels[Math.max(0, Math.min(2, this.channel))];
            for (let b = 0; b < this.bins; b++) {
              const index = Math.max(0, Math.min(this.bins - 1, Math.round(b + shift)));
              merged[index] += selected[b]; total += selected[b];
            }
          }
        }
        continue;
      }
      for (let b = 0; b < this.bins; b++) {
        const c = hist[b];
        if (c !== 0) {
          merged[b] += c;
          total += c;
        }
      }
    }
    this.#mergedTotal = total;
    if (total === 0) {
      const hold = Math.max(this.#ema, this.floor);
      return { knee: hold, white: hold };
    }
    const scale = normMipScale(mipLevel);
    return {
      knee: Math.max(this.#readRank(merged, total, this.percentile), this.floor) * scale,
      white: Math.max(this.#readRank(merged, total, this.whitePercentile), this.floor) * scale,
    };
  }

  #mergeExact(tile, row, merged, key, band, visibleCols) {
    let total = 0;
    const columns = key ? this.#spatialTiles.get(tile)?.get(key)?.columns : this.#admittedColumns.get(tile);
    for (const col of columns ?? []) {
      if (visibleCols && (col < visibleCols.oldest || col > visibleCols.newest)) continue;
      const source = this.#sourceColumn?.(col) ?? null;
      const contribution = source ? null : this.#replaceableColumns.get(col);
      const scale = source?.scale ?? contribution?.scale ?? null;
      if (key && (scale ? scaleKeyOf(scale) : null) !== key) continue;
      if (!source && !contribution) continue;
      const lo = scale && row.priceLo !== undefined ? priceToRow(scale, row.priceLo) : row.lo;
      const hi = scale && row.priceHi !== undefined ? priceToRow(scale, row.priceHi) : row.hi;
      const bounds = this.#rowBounds(scale, row, lo, hi);
      const first = Math.max(bounds[0], band === undefined ? 0 : band * ROW_BAND);
      const last = Math.min(bounds[1], band === undefined ? Infinity : (band + 1) * ROW_BAND - 1);
      const reference = scale?.kind === 'hybrid' ? scale.coreStep : scale?.step ?? 1;
      const shift = row.referenceStep && reference > 0 ? Math.log(row.referenceStep / reference) * this.#binScale : 0;
      const add = (bin) => { merged[Math.max(0, Math.min(this.bins - 1, Math.round(bin + shift)))]++; total++; };
      if (source) {
        for (let r = first; r <= Math.min(last, source.bid.length - 1); r++) {
          let b = source.bid[r], a = source.ask?.[r] ?? 0;
          if (!(b > 0 || a > 0)) continue;
          if (scale) {
            const width = scale.kind === 'linear' ? scale.step : r - 0.5 >= scale.dnRows && r + 0.5 <= scale.dnRows + scale.coreRows ? scale.coreStep
              : rowToPrice(scale, r + 0.5) - rowToPrice(scale, r - 0.5);
            b = Math.fround(b * reference / Math.max(width, Number.MIN_VALUE)); a = Math.fround(a * reference / Math.max(width, Number.MIN_VALUE));
          }
          const value = this.channel === 1 ? b : this.channel === 2 ? a : b + a;
          if (value > 0) add(this.#binOf(value));
        }
      } else if (contribution) {
        for (let i = 0; i < contribution.rows.length; i += 4) {
          const r = contribution.rows[i], bin = contribution.rows[i + 1 + Math.max(0, Math.min(2, this.channel))] - 1;
          if (r >= first && r <= last && bin >= 0) add(bin);
        }
      }
    }
    return total;
  }

  #rowBounds(scale, view, lo, hi) {
    const physical = scale !== null && view.priceLo !== undefined && view.priceHi !== undefined && view.priceHi > view.priceLo;
    const step = scale?.kind === 'hybrid' ? scale.coreStep : scale?.step ?? 1;
    const epsilon = physical ? Math.max(1e-10, Number.EPSILON * Math.max(Math.abs(view.priceLo), Math.abs(view.priceHi), 1) / step * 4) : 0;
    return [Math.max(0, physical ? Math.floor(lo + 0.5 + epsilon) : Math.ceil(lo - 0.5)),
      Math.min((scale?.rows ?? Infinity) - 1, physical ? Math.ceil(hi + 0.5 - epsilon) - 1 : Math.floor(hi + 0.5))];
  }

  setSnap(on) {
    this.#snap = on;
  }

  updateNorm(col, row, mipLevel) {
    if (this.#frozen) return Math.max(this.#ema, this.floor);
    const raw = this.viewportPercentiles(col, row, mipLevel);
    this.#lastRaw = raw.white;
    this.#lastRawKnee = raw.knee;
    if (!this.#seeded) {
      this.#ema = raw.white;
      this.#emaKnee = raw.knee;
      this.#seeded = true;
    } else {
      const alpha = this.#snap ? 1 : this.alpha;
      this.#ema += alpha * (raw.white - this.#ema);
      this.#emaKnee += alpha * (raw.knee - this.#emaKnee);
    }
    return Math.max(this.#ema, this.floor);
  }

  freezeForTest(value) {
    const v = Math.max(value ?? this.current, this.floor);
    this.#ema = v;
    this.#emaKnee = v;
    this.#lastRaw = v;
    this.#lastRawKnee = v;
    this.#seeded = true;
    this.#frozen = true;
  }

  get settled() {
    const whiteDenom = Math.max(this.#ema, this.floor, 1e-12);
    const kneeDenom = Math.max(this.#emaKnee, this.floor, 1e-12);
    return Math.abs(this.#lastRaw - this.#ema) <= SETTLE_EPS * whiteDenom &&
      Math.abs(this.#lastRawKnee - this.#emaKnee) <= SETTLE_EPS * kneeDenom;
  }

  reset() {
    this.#workerGeneration++; this.#worker?.dispose(); this.#worker = null;
    if (this.#workerWakeTimer !== null) this.#clock.clearTimer(this.#workerWakeTimer);
    this.#workerWakeTimer = null; this.#workerWakeAt = Infinity;
    this.#workerKey = ''; this.#workerFailures = 0; this.#workerNotBefore = 0;
    this.#workerView = ''; this.#workerVersion = -1; this.calculationState = 'idle';
    this.#tiles.clear();
    this.#spatialTiles.clear();
    this.#directTiles.clear(); this.#spatialBytes = 0;
    this.#admittedColumns.clear();
    this.#replaceableColumns.clear();
    this.#foldedColumns.clear();
    this.#merged.fill(0);
    this.#mergedTotal = 0;
    this.#ema = 0;
    this.#emaKnee = 0;
    this.#lastRaw = 0;
    this.#lastRawKnee = 0;
    this.#seeded = false;
    this.#frozen = false;
    this.#versionN++;
    this.#memoKey.version = -1;
  }

  dispose() { this.reset(); }
}
