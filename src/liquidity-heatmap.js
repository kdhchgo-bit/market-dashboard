import { StableProcessor } from '../vendor/open-dom-heatmap/processor.js';
import { processSequential } from '../vendor/open-dom-heatmap/backfill.js';
import { BOOKMAP_STOPS, computeVisibleScale, computeVisibleScaleRange } from './heatmap-colormap.js';
import { aggregateBubblesByBucket, computeBubbleRefVolume, drawTradeBubbles } from './heatmap-bubbles.js';
import { computeCvdSeries, drawVolumeCvdSubpanel } from './heatmap-subpanel.js';
import { drawOrderbookLadder } from './heatmap-ladder.js';
import {
  DEFAULT_HEATMAP_SETTINGS,
  loadHeatmapLadderCollapsed,
  saveHeatmapLadderCollapsed,
  mountHeatmapControls,
} from './heatmap-controls.js';
import { createHeatmapGlAdapter } from './heatmap-gl-adapter.js';
import { PALETTE_STOPS as PRO_PALETTE_STOPS } from './heatmap-pro/colormap.js';
import {
  FIELD_BIN_CSS_PX,
  FIELD_CURRENT_BOOK_ALPHA,
  FIELD_STOPS,
  buildFieldPalette,
  computeFieldScale,
  createXToTime,
  fieldScaleChanged,
  renderHeatmapField,
} from './heatmap-field.js';

const DEFAULT_MAX_COLUMNS = 50000;
const DEFAULT_MAX_BUBBLES = 50000;
const DEFAULT_ALPHA = 0.84;
const DEFAULT_MIN_ALPHA = 0.12;
const DEFAULT_COL_MS = 250;
const MAX_RIGHT_EXTEND_PX = 24;

const R6F_DEFAULT_SETTINGS = Object.freeze({
  ...DEFAULT_HEATMAP_SETTINGS,
  gamma: 0.85,
  gain: 1.0,
  palette: 'bookmap',
  lowCutoffPct: 0,
  highCutoffPct: 100,
  logScale: true,
  priceGroupMode: 'auto',
  priceGroup: 0,
  rangePct: 10,
  snapshotMs: 250,
  displayPeriodMin: 0,
  bubbleAggMs: 1000,
  bubbleScale: 1.0,
  showHeatmap: true,
  showSvp: false,
  showVolume: true,
  showCvd: true,
  showCurrentBook: true,
});

const PALETTE_STOPS = {
  bookmap: BOOKMAP_STOPS,
  bookmap_pro: PRO_PALETTE_STOPS.bookmap,
  mono: [
    [0.0, 7, 13, 38],
    [0.25, 14, 58, 128],
    [0.55, 24, 138, 214],
    [0.8, 96, 205, 255],
    [1.0, 240, 252, 255],
  ],
  gray: [
    [0.0, 12, 15, 22],
    [0.25, 52, 58, 70],
    [0.55, 115, 125, 140],
    [0.8, 190, 198, 210],
    [1.0, 255, 255, 255],
  ],
};

function clampNum(value, min, max, fallback) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeHeatmapSettings(raw, base = R6F_DEFAULT_SETTINGS) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const b = base || R6F_DEFAULT_SETTINGS;
  const palette = (
    src.palette === 'mono'
    || src.palette === 'gray'
    || src.palette === 'bookmap'
    || src.palette === 'bookmap_pro'
  )
    ? src.palette
    : b.palette;
  const lowCutoffPct = clampNum(src.lowCutoffPct, 0, 99, b.lowCutoffPct);
  const highCutoffPct = Math.max(
    lowCutoffPct + 1,
    clampNum(src.highCutoffPct, 1, 100, b.highCutoffPct),
  );
  const bubbleMinVol = typeof src.bubbleMinVol === 'number' ? src.bubbleMinVol : Number(src.bubbleMinVol);
  const priceGroup = typeof src.priceGroup === 'number' ? src.priceGroup : Number(src.priceGroup);
  const displayPeriodMin = typeof src.displayPeriodMin === 'number' ? src.displayPeriodMin : Number(src.displayPeriodMin);
  const bubbleAggMs = typeof src.bubbleAggMs === 'number' ? src.bubbleAggMs : Number(src.bubbleAggMs);

  return {
    gamma: clampNum(src.gamma, 0.2, 3.0, b.gamma),
    gain: clampNum(src.gain, 0.1, 5.0, b.gain),
    showBubbles: typeof src.showBubbles === 'boolean' ? src.showBubbles : b.showBubbles,
    bubbleMinVol: Number.isFinite(bubbleMinVol) && bubbleMinVol >= 0 ? bubbleMinVol : b.bubbleMinVol,
    showLadder: typeof src.showLadder === 'boolean' ? src.showLadder : b.showLadder,
    showSubpanel: typeof src.showSubpanel === 'boolean' ? src.showSubpanel : b.showSubpanel,
    palette,
    lowCutoffPct,
    highCutoffPct: Math.min(100, highCutoffPct),
    logScale: typeof src.logScale === 'boolean' ? src.logScale : b.logScale,
    priceGroupMode: src.priceGroupMode === 'manual' || src.priceGroupMode === 'auto'
      ? src.priceGroupMode
      : b.priceGroupMode,
    priceGroup: Number.isFinite(priceGroup) && priceGroup >= 0 ? priceGroup : b.priceGroup,
    rangePct: clampNum(src.rangePct, 0.5, 100, b.rangePct),
    snapshotMs: clampNum(src.snapshotMs, 50, 10000, b.snapshotMs),
    displayPeriodMin: Number.isFinite(displayPeriodMin) && displayPeriodMin >= 0 ? displayPeriodMin : b.displayPeriodMin,
    bubbleAggMs: Number.isFinite(bubbleAggMs) && bubbleAggMs >= 0 ? bubbleAggMs : b.bubbleAggMs,
    bubbleScale: clampNum(src.bubbleScale, 0.1, 5.0, b.bubbleScale),
    ...(src.bubbleOpacity !== undefined && src.bubbleOpacity !== null && Number.isFinite(Number(src.bubbleOpacity))
      ? { bubbleOpacity: clampNum(src.bubbleOpacity, 0.15, 0.95, 0.36) }
      : (Number.isFinite(b.bubbleOpacity) ? { bubbleOpacity: clampNum(b.bubbleOpacity, 0.15, 0.95, 0.36) } : {})),
    showHeatmap: typeof src.showHeatmap === 'boolean' ? src.showHeatmap : b.showHeatmap,
    showSvp: typeof src.showSvp === 'boolean' ? src.showSvp : b.showSvp,
    showVolume: typeof src.showVolume === 'boolean' ? src.showVolume : b.showVolume,
    showCvd: typeof src.showCvd === 'boolean' ? src.showCvd : b.showCvd,
    showCurrentBook: typeof src.showCurrentBook === 'boolean' ? src.showCurrentBook : b.showCurrentBook !== false,
  };
}

function samplePaletteStops(x, stops) {
  const clamped = x < 0 ? 0 : x > 1 ? 1 : x;
  let k = 0;
  while (k < stops.length - 2 && clamped > stops[k + 1][0]) {
    k++;
  }
  const [x0, r0, g0, b0] = stops[k];
  const [x1, r1, g1, b1] = stops[k + 1];
  const span = x1 - x0 || 1;
  const f = Math.min(1, Math.max(0, (clamped - x0) / span));
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
}

function buildHeatmapPalette({
  palette = 'bookmap',
  lowCutoffPct = 0,
  highCutoffPct = 100,
  maxAlpha = DEFAULT_ALPHA,
  minAlpha = DEFAULT_MIN_ALPHA,
} = {}) {
  void lowCutoffPct;
  void highCutoffPct;
  const stops = PALETTE_STOPS[palette] || PALETTE_STOPS.bookmap;
  const activeBase = palette === 'bookmap' || palette === 'bookmap_pro' ? 0.05 : 0.06;
  const css = new Array(256);
  const abgr = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const colorCurve = i === 0 ? 0 : Math.pow(t, 1.18);
    const x = i === 0 ? 0 : activeBase + (1 - activeBase) * colorCurve;
    const [r, g, b] = samplePaletteStops(x, stops);
    const alphaCurve = i === 0 ? 0 : Math.pow(t, 1.45);
    const alpha = minAlpha + (maxAlpha - minAlpha) * alphaCurve;
    const aStr = +alpha.toFixed(3);
    const aByte = Math.round(alpha * 255) & 0xff;
    css[i] = `rgba(${r},${g},${b},${aStr})`;
    abgr[i] = ((aByte << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  return { css, abgr };
}

/**
 * Normalize column.v to Float32Array when received as DataView, plain Array, or JSON-serialized object.
 */
function normalizeColumn(col) {
  if (!col) return col;
  const obsRaw = Number.isFinite(col.observed)
    ? col.observed
    : Number.isFinite(col.t)
      ? col.t
      : Number.isFinite(col.time)
        ? col.time
        : col.timestamp;
  const observed = Number.isFinite(obsRaw) && obsRaw > 0 && obsRaw < 1e11 ? obsRaw * 1000 : obsRaw;
  if (col.v == null || col.v instanceof Float32Array) {
    return observed === obsRaw ? col : { ...col, observed };
  }
  let v = null;
  if (col.v instanceof DataView) {
    const count = Math.floor(col.v.byteLength / 4);
    v = (col.v.byteOffset % 4 === 0)
      ? new Float32Array(col.v.buffer, col.v.byteOffset, count)
      : new Float32Array(col.v.buffer.slice(col.v.byteOffset, col.v.byteOffset + count * 4));
  } else if (Array.isArray(col.v) || ArrayBuffer.isView(col.v)) {
    v = Float32Array.from(col.v);
  } else if (typeof col.v === 'object') {
    v = Float32Array.from(Object.values(col.v));
  }
  return { ...col, observed, v };
}

/**
 * 배경 필드 모드: 컬럼마다 자기 가격 단위를 갖게 한다. 라이브 허브가 보낸 넓은 격자(grid)가
 * 있으면 틱 단위의 좁은 격자(중간가 ±수십 틱) 대신 그것을 쓴다.
 */
function toFieldColumn(col, bucket) {
  if (!col) return col;
  const grid = col.grid;
  if (grid && grid.bucket > 0 && Number.isFinite(grid.kb) && grid.v) {
    const { grid: _grid, ...rest } = col;
    return normalizeColumn({ ...rest, kb: grid.kb, v: grid.v, bucket: grid.bucket });
  }
  return col.bucket > 0 || !(bucket > 0) ? col : { ...col, bucket };
}

const kstClockFmt = (() => {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Seoul',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return null;
  }
})();

function formatCollectedHHMM(observedMs) {
  if (!Number.isFinite(observedMs)) return '';
  const d = new Date(observedMs);
  if (Number.isNaN(d.getTime())) return '';
  if (kstClockFmt) {
    try {
      return kstClockFmt.format(d);
    } catch {
      // fallback below
    }
  }
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function niceWideStep(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exp = Math.floor(Math.log10(raw));
  const pow = 10 ** exp;
  const frac = raw / pow;
  let nice = 1;
  if (frac >= 7.5) nice = 10;
  else if (frac >= 3.5) nice = 5;
  else if (frac >= 1.5) nice = 2;
  return Number((nice * pow).toPrecision(10));
}

/**
 * Aggregate full-depth orderbook snapshot into uniform Bookmap-resolution price bands
 * so instruments with tiny min-ticks (e.g. BTCUSDT $0.10 x 140 rows = +/-$7) still
 * populate the full visible price range instead of leaving 99% of the canvas blank.
 */
function buildSnapshotWideBands(snapshot, bucket, midHint = NaN) {
  if (!snapshot) return null;
  const bids = Array.isArray(snapshot.bids) ? snapshot.bids : [];
  const asks = Array.isArray(snapshot.asks) ? snapshot.asks : [];
  if (bids.length === 0 && asks.length === 0) return null;

  let bestBid = -Infinity;
  let bestAsk = Infinity;
  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < bids.length; i++) {
    const p = Number(bids[i]?.[0]);
    const q = Number(bids[i]?.[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0) {
      if (p > bestBid) bestBid = p;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
  }
  for (let i = 0; i < asks.length; i++) {
    const p = Number(asks[i]?.[0]);
    const q = Number(asks[i]?.[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0) {
      if (p < bestAsk) bestAsk = p;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
  }
  const mid = Number.isFinite(snapshot.lastPrice) && snapshot.lastPrice > 0
    ? snapshot.lastPrice
    : Number.isFinite(midHint) && midHint > 0
      ? midHint
      : (bestBid > -Infinity && bestAsk < Infinity)
        ? (bestBid + bestAsk) / 2
        : (bestBid > -Infinity ? bestBid : bestAsk);
  if (!Number.isFinite(mid) || mid <= 0) return null;

  const span = Number.isFinite(minP) && Number.isFinite(maxP) && maxP > minP ? (maxP - minP) : mid * 0.06;
  const targetStep = Math.max(
    Number.isFinite(bucket) && bucket > 0 ? bucket : 0,
    span / 160,
    mid * 0.00035,
  );
  const step = niceWideStep(targetStep);
  if (!(step > 0)) return null;

  const bidMap = new Map();
  const askMap = new Map();
  const maxDiff = mid * 0.25;
  for (let i = 0; i < bids.length; i++) {
    const p = Number(bids[i]?.[0]);
    const q = Number(bids[i]?.[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0 || Math.abs(p - mid) > maxDiff) continue;
    const fkb = Math.floor(p / step + 1e-9);
    bidMap.set(fkb, (bidMap.get(fkb) || 0) + q);
  }
  for (let i = 0; i < asks.length; i++) {
    const p = Number(asks[i]?.[0]);
    const q = Number(asks[i]?.[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0 || Math.abs(p - mid) > maxDiff) continue;
    const fkb = Math.floor(p / step + 1e-9);
    askMap.set(fkb, (askMap.get(fkb) || 0) + q);
  }
  if (bidMap.size === 0 && askMap.size === 0) return null;
  return {
    step,
    bids: Array.from(bidMap.entries()),
    asks: Array.from(askMap.entries()),
  };
}

function canDrawWideBand(band, visPriceSpan) {
  if (!band || !Number.isFinite(band.step) || !(band.step > 0)) return false;
  if (Number.isFinite(visPriceSpan) && visPriceSpan > 0 && visPriceSpan < band.step * 20) {
    return false;
  }
  return true;
}

function shouldPreferWideBand(col, bucket, visPriceSpan) {
  if (!col || !col.wide || !(col.wide.step > 0)) return false;
  const vLen = col.v && col.v.length ? col.v.length : 0;
  if (vLen === 0) return true;
  if (!canDrawWideBand(col.wide, visPriceSpan)) return false;
  const nearSpan = vLen * bucket;
  if (Number.isFinite(visPriceSpan) && visPriceSpan > 0) {
    return nearSpan < visPriceSpan * 0.18;
  }
  const mid = Number.isFinite(col.mid) && col.mid > 0 ? col.mid : (Number.isFinite(col.kb) ? (col.kb + vLen / 2) * bucket : 0);
  return mid > 0 && nearSpan < mid * 0.008;
}

function bubbleDedupKey(b) {
  if (!b || typeof b !== 'object') return null;
  const t = Number(b.t);
  const p = Number(b.price);
  if (!Number.isFinite(t) || !Number.isFinite(p)) return null;
  return `${t}:${Number(p.toPrecision(12))}`;
}

function synthesizeSnapshotColumn(snapshot, bucket, observedMs = Date.now()) {
  if (!snapshot || !(bucket > 0)) return null;
  const bids = Array.isArray(snapshot.bids) ? snapshot.bids : [];
  const asks = Array.isArray(snapshot.asks) ? snapshot.asks : [];
  if (bids.length === 0 && asks.length === 0) return null;

  let bestBid = -Infinity;
  let bestAsk = Infinity;
  for (let i = 0; i < bids.length; i++) {
    const p = Number(bids[i]?.[0]);
    const q = Number(bids[i]?.[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0 && p > bestBid) bestBid = p;
  }
  for (let i = 0; i < asks.length; i++) {
    const p = Number(asks[i]?.[0]);
    const q = Number(asks[i]?.[1]);
    if (Number.isFinite(p) && p > 0 && Number.isFinite(q) && q > 0 && p < bestAsk) bestAsk = p;
  }
  const mid = Number.isFinite(snapshot.lastPrice) && snapshot.lastPrice > 0
    ? snapshot.lastPrice
    : (bestBid > -Infinity && bestAsk < Infinity)
      ? (bestBid + bestAsk) / 2
      : (bestBid > -Infinity ? bestBid : bestAsk);
  if (!Number.isFinite(mid) || mid <= 0) return null;

  const nearHalf = 100;
  const kMid = Math.floor(mid / bucket);
  const kLo = kMid - nearHalf;
  const kHi = kMid + nearHalf;
  const v = new Float32Array(kHi - kLo + 1);
  const farStep = bucket * 20;
  const farBidsMap = new Map();
  const farAsksMap = new Map();

  for (let i = 0; i < bids.length; i++) {
    const p = Number(bids[i]?.[0]);
    const q = Number(bids[i]?.[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0) continue;
    const k = Math.floor(p / bucket + 1e-9);
    if (k >= kLo && k <= kHi) {
      v[k - kLo] += q;
    } else if (Math.abs(p - mid) <= mid * 0.15) {
      const fk = Math.floor(p / farStep + 1e-9);
      farBidsMap.set(fk, (farBidsMap.get(fk) || 0) + q);
    }
  }
  for (let i = 0; i < asks.length; i++) {
    const p = Number(asks[i]?.[0]);
    const q = Number(asks[i]?.[1]);
    if (!Number.isFinite(p) || !Number.isFinite(q) || q <= 0) continue;
    const k = Math.ceil(p / bucket - 1e-9);
    if (k >= kLo && k <= kHi) {
      v[k - kLo] += q;
    } else if (Math.abs(p - mid) <= mid * 0.15) {
      const fk = Math.ceil(p / farStep - 1e-9);
      farAsksMap.set(fk, (farAsksMap.get(fk) || 0) + q);
    }
  }

  const far = (farBidsMap.size > 0 || farAsksMap.size > 0)
    ? {
        step: farStep,
        bids: Array.from(farBidsMap.entries()),
        asks: Array.from(farAsksMap.entries()),
      }
    : null;
  return { observed: observedMs, seq: 0, kb: kLo, v, mid, far };
}

/**
 * Binary search: first index i in [0, cols.length) where cols[i].observed >= targetMs.
 */
function lowerBoundObserved(cols, targetMs) {
  let lo = 0;
  let hi = cols.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cols[mid].observed < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Binary search: last index i in [0, bars.length - 1] where bars[i].time <= targetSec.
 */
function upperBoundBarTime(bars, targetSec) {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (bars[mid].time <= targetSec) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Build a timeToX(timestampMsOrSec) mapper aligned with candle bar intervals.
 */
function createTimeToX(bars, timeScale, barSpacing, defaultDurSec) {
  return (rawT) => {
    if (!Number.isFinite(rawT) || bars.length === 0) return NaN;
    const tSec = rawT > 1e11 ? rawT / 1000 : rawT;
    const bi = upperBoundBarTime(bars, tSec);
    if (bi < 0) {
      const firstX = timeScale.indexToX(0);
      if (!Number.isFinite(firstX)) return NaN;
      const frac = (tSec - bars[0].time) / defaultDurSec;
      return firstX - barSpacing / 2 + frac * barSpacing;
    }
    const bar = bars[bi];
    const xCenter = timeScale.indexToX(bi);
    if (!Number.isFinite(xCenter)) return NaN;
    const nextTime = bi + 1 < bars.length && Number.isFinite(bars[bi + 1]?.time)
      ? bars[bi + 1].time
      : bar.time + defaultDurSec;
    const dur = nextTime > bar.time ? nextTime - bar.time : defaultDurSec;
    const frac = (tSec - bar.time) / dur;
    return xCenter - barSpacing / 2 + frac * barSpacing;
  };
}

/**
 * Aggregate trade bubbles by timestamp bucket and compute cumulative volume delta series.
 */
function buildSubpanelSeries(bubbles, aggMs) {
  const aggregated = aggregateBubblesByBucket(bubbles, { aggMs });
  if (aggregated.length === 0) return [];
  const byTime = new Map();
  for (let i = 0; i < aggregated.length; i++) {
    const b = aggregated[i];
    let entry = byTime.get(b.t);
    if (!entry) {
      entry = { t: b.t, buyVol: 0, sellVol: 0 };
      byTime.set(b.t, entry);
    }
    entry.buyVol += b.buyVol;
    entry.sellVol += b.sellVol;
  }
  const sorted = Array.from(byTime.values()).sort((a, b) => a.t - b.t);
  return computeCvdSeries(sorted);
}

function buildSubpanelSeriesFromServerCvd(cvdList) {
  if (!Array.isArray(cvdList) || cvdList.length === 0) return [];
  const sorted = cvdList
    .filter((pt) => pt && typeof pt === 'object' && Number.isFinite(Number(pt.t)))
    .map((pt) => {
      const t = Number(pt.t);
      const buyVol = Number.isFinite(Number(pt.buyVol)) && Number(pt.buyVol) > 0 ? Number(pt.buyVol) : 0;
      const sellVol = Number.isFinite(Number(pt.sellVol)) && Number(pt.sellVol) > 0 ? Number(pt.sellVol) : 0;
      const delta = Number.isFinite(Number(pt.delta)) ? Number(pt.delta) : (buyVol - sellVol);
      const cvd = Number.isFinite(Number(pt.cvd)) ? Number(pt.cvd) : NaN;
      return { t, buyVol, sellVol, delta, cvd };
    })
    .sort((a, b) => a.t - b.t);
  if (sorted.length === 0) return [];
  let running = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (Number.isFinite(sorted[i].cvd)) {
      running = sorted[i].cvd;
    } else {
      running += sorted[i].delta;
      sorted[i].cvd = running;
    }
  }
  return sorted;
}

/**
 * Aggregate trade bubbles into Session Volume Profile (SVP) buckets [{ price, volume }].
 */
function extractBubbleVolume(b) {
  if (!b || typeof b !== 'object') return 0;
  let vol = 0;
  if (b.buyVol != null || b.sellVol != null) {
    const bv = Number(b.buyVol);
    const sv = Number(b.sellVol);
    if (Number.isFinite(bv) && bv > 0) vol += bv;
    if (Number.isFinite(sv) && sv > 0) vol += sv;
  } else if (b.vol != null) {
    const v = Number(b.vol);
    if (Number.isFinite(v) && v > 0) vol = v;
  } else if (b.totalVol != null) {
    const tv = Number(b.totalVol);
    if (Number.isFinite(tv) && tv > 0) vol = tv;
  } else if (b.volume != null) {
    const vm = Number(b.volume);
    if (Number.isFinite(vm) && vm > 0) vol = vm;
  }
  return vol > 0 ? vol : 0;
}

function svpBucketPrice(rawPrice, step) {
  return step > 0
    ? Number((Math.round(rawPrice / step) * step).toFixed(10))
    : Number(rawPrice.toPrecision(10));
}

function buildSvpMap(bubbles, priceStep = 0) {
  const step = Number.isFinite(priceStep) && priceStep > 0 ? priceStep : 0;
  const byPrice = new Map();
  if (!Array.isArray(bubbles) || bubbles.length === 0) return byPrice;
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    const rawPrice = Number(b?.price);
    if (!Number.isFinite(rawPrice)) continue;
    const vol = extractBubbleVolume(b);
    if (!(vol > 0)) continue;
    const bp = svpBucketPrice(rawPrice, step);
    byPrice.set(bp, (byPrice.get(bp) || 0) + vol);
  }
  return byPrice;
}

function svpMapToSortedBuckets(byPrice) {
  if (!byPrice || byPrice.size === 0) return [];
  const out = [];
  for (const [price, volume] of byPrice.entries()) {
    if (volume > 0) out.push({ price, volume });
  }
  out.sort((a, b) => a.price - b.price);
  return out;
}

/**
 * Fast log/linear volume-to-step (0..255) with dynamic baseline (`logMin`),
 * upper ceiling (`invSpan = 1 / (logMax - logMin)`), and low/high cutoffs.
 */
function fastVolToStep(
  vol,
  logMin,
  invSpan,
  safeGain,
  safeGamma,
  lowT = 0,
  highT = 1,
  useLogScale = true,
) {
  if (!(vol > 0) || !(invSpan > 0) || !(safeGain > 0)) return 0;
  const raw = useLogScale ? Math.log1p(vol) : vol;
  let scaled = (raw - logMin) * invSpan * safeGain;
  if (scaled <= 0) {
    return lowT > 0 ? 0 : 1;
  }
  if (scaled > 1) scaled = 1;
  if (lowT > 0 && scaled < lowT) return 0;
  if (highT < 1 && scaled >= highT) return 255;
  const remapped = (lowT > 0 || highT < 1)
    ? (highT > lowT ? Math.min(1, Math.max(0, (scaled - lowT) / (highT - lowT))) : 1)
    : scaled;
  const curved = safeGamma === 1 ? remapped : Math.pow(remapped, safeGamma);
  const step = Math.round(curved * 255);
  return step > 255 ? 255 : step < 1 ? 1 : step;
}

function isNonEmptyColumn(col) {
  if (!col) return false;
  if (col.v && col.v.length > 0) return true;
  for (const band of [col.wide, col.far]) {
    if (band && Number.isFinite(band.step) && band.step > 0
      && ((Array.isArray(band.bids) && band.bids.length > 0) || (Array.isArray(band.asks) && band.asks.length > 0))) {
      return true;
    }
  }
  return false;
}

/**
 * Merge near and far volumes across columns [cStart, cEnd) using max volume per bucket
 * into caller-provided reusable Map instances.
 */
function mergeColumnRangeInto(cols, cStart, cEnd, nearBuckets, farBuckets, { preferWide = false, bucket = 0, visPriceSpan = NaN } = {}) {
  nearBuckets.clear();
  farBuckets.clear();

  for (let ci = cStart; ci < cEnd; ci++) {
    const col = cols[ci];
    if (!col) continue;

    const v = col.v;
    const hasNear = !preferWide && Boolean(v && v.length && Number.isFinite(col.kb) && bucket > 0);
    const nearLowP = hasNear ? (col.kb | 0) * bucket : NaN;
    const nearHighP = hasNear ? ((col.kb | 0) + v.length) * bucket : NaN;
    if (!preferWide && v && v.length) {
      const kb = col.kb | 0;
      for (let i = 0; i < v.length; i++) {
        const vol = v[i];
        if (!(vol > 0)) continue;
        const k = kb + i;
        const prev = nearBuckets.get(k);
        if (prev === undefined || vol > prev) {
          nearBuckets.set(k, vol);
        }
      }
    }

    const bands = preferWide
      ? (col.wide ? [col.wide] : [col.far])
      : (canDrawWideBand(col.wide, visPriceSpan) ? [col.far, col.wide] : [col.far]);
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi];
      if (band && Number.isFinite(band.step) && band.step > 0) {
        const bandStep = band.step;
        const mergeBandList = (list) => {
          if (!Array.isArray(list)) return;
          for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (!Array.isArray(entry) || entry.length < 2) continue;
            const fkb = entry[0] | 0;
            const qty = entry[1];
            if (!(qty > 0)) continue;
            if (hasNear && (fkb + 1) * bandStep > nearLowP && fkb * bandStep < nearHighP) {
              continue;
            }
            const key = `${bandStep}:${fkb}`;
            const prev = farBuckets.get(key);
            if (!prev || qty > prev.qty) {
              farBuckets.set(key, { fkb, step: bandStep, qty });
            }
          }
        };
        mergeBandList(band.bids);
        mergeBandList(band.asks);
      }
    }
  }
}

/**
 * Create an offscreen 2D canvas surface (OffscreenCanvas or HTMLCanvasElement fallback).
 */
function createOffscreenSurface(widthPx, heightPx) {
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(widthPx, heightPx);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    return canvas;
  }
  return null;
}

/**
 * Resolve visible price bounds [yPriceMin, yPriceMax] from priceScale and plotHeight.
 */
function resolveVisiblePriceRange(priceScale, priceToYFn, plotH, samplePrices) {
  if (Number.isFinite(plotH) && plotH > 0) {
    if (typeof priceScale.yToPrice === 'function') {
      const p0 = priceScale.yToPrice(0);
      const p1 = priceScale.yToPrice(plotH);
      if (Number.isFinite(p0) && Number.isFinite(p1)) {
        return [Math.min(p0, p1), Math.max(p0, p1)];
      }
    }
    if (typeof priceScale.coordinateToPrice === 'function') {
      const p0 = priceScale.coordinateToPrice(0);
      const p1 = priceScale.coordinateToPrice(plotH);
      if (Number.isFinite(p0) && Number.isFinite(p1)) {
        return [Math.min(p0, p1), Math.max(p0, p1)];
      }
    }
    if (samplePrices.length >= 2) {
      const pA = samplePrices[0];
      const pB = samplePrices[samplePrices.length - 1];
      if (pA !== pB) {
        const yA = priceToYFn(pA);
        const yB = priceToYFn(pB);
        if (Number.isFinite(yA) && Number.isFinite(yB) && Math.abs(yB - yA) > 1e-9) {
          const slope = (pB - pA) / (yB - yA);
          const p0 = pA + (0 - yA) * slope;
          const p1 = pA + (plotH - yA) * slope;
          if (Number.isFinite(p0) && Number.isFinite(p1)) {
            return [Math.min(p0, p1), Math.max(p0, p1)];
          }
        }
      }
    }
  }
  if (samplePrices.length > 0) {
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = 0; i < samplePrices.length; i++) {
      const p = samplePrices[i];
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
    }
    if (Number.isFinite(minP) && Number.isFinite(maxP)) {
      return [minP, maxP];
    }
  }
  return [null, null];
}

/** 가격 패널 아래 끝에서 A L % 버튼 윗변까지(여백 포함). */
const LADDER_SCALE_BUTTONS_PX = 44;

/**
 * openalgo-charts chart primitive that renders time-aligned Bookmap-style order-book
 * liquidity heatmap, trade bubbles, and right-margin orderbook ladder.
 */
export class LiquidityHeatmapPrimitive {
  /**
   * @param {object} [options]
   * @param {object} [options.processorConfig] StableProcessor cfg overrides
   * @param {number} [options.colMs=250] column interval in ms
   * @param {number} [options.bucket=1] default price bucket width
   * @param {number} [options.alpha=0.92] max fill alpha (0..1)
   * @param {number} [options.minAlpha=0.35] min fill alpha (0..1)
   * @param {number} [options.paletteGamma=0.85] initial gamma
   * @param {number} [options.gain=1.0] initial gain
   * @param {number} [options.maxColumns=50000] max retained columns
   * @param {number} [options.maxBubbles=50000] max retained bubbles
   */
  constructor(options = {}) {
    this._cfg = options.processorConfig ? { ...options.processorConfig } : {};
    this._colMs = Number.isFinite(options.colMs) && options.colMs > 0 ? options.colMs : DEFAULT_COL_MS;
    this._bucket = Number.isFinite(options.bucket) && options.bucket > 0 ? options.bucket : 1;
    const rawAlpha = Number.isFinite(options.alpha) ? options.alpha : DEFAULT_ALPHA;
    this._alpha = Math.max(0.05, Math.min(1, rawAlpha));
    const rawMinAlpha = Number.isFinite(options.minAlpha) ? options.minAlpha : DEFAULT_MIN_ALPHA;
    this._minAlpha = Math.max(0, Math.min(this._alpha, rawMinAlpha));
    this._maxColumns = Number.isFinite(options.maxColumns) && options.maxColumns > 0
      ? Math.floor(options.maxColumns)
      : DEFAULT_MAX_COLUMNS;
    this._maxBubbles = Number.isFinite(options.maxBubbles) && options.maxBubbles > 0
      ? Math.floor(options.maxBubbles)
      : DEFAULT_MAX_BUBBLES;

    this._settings = normalizeHeatmapSettings({
      ...R6F_DEFAULT_SETTINGS,
      gamma: Number.isFinite(options.paletteGamma) && options.paletteGamma > 0
        ? options.paletteGamma
        : R6F_DEFAULT_SETTINGS.gamma,
      gain: Number.isFinite(options.gain) && options.gain > 0
        ? options.gain
        : R6F_DEFAULT_SETTINGS.gain,
      showBubbles: typeof options.showBubbles === 'boolean'
        ? options.showBubbles
        : R6F_DEFAULT_SETTINGS.showBubbles,
      showLadder: typeof options.showLadder === 'boolean'
        ? options.showLadder
        : R6F_DEFAULT_SETTINGS.showLadder,
      ...(options.settings && typeof options.settings === 'object' ? options.settings : null),
    });

    this._palette = this._buildPaletteForSettings(this._settings);

    // 메인 차트 배경 열선 모드(heatmap-field.js). 끄면 기존 컬럼 렌더러를 그대로 쓴다.
    this._field = options.field === true;
    this._getFieldDim = typeof options.getFieldDim === 'function' ? options.getFieldDim : null;
    this._isFootprintActiveFn = typeof options.isFootprintActive === 'function' ? options.isFootprintActive : null;
    this._footprintActive = options.footprintActive === true;
    // 가격 패널 아래쪽을 덮는 표(풋프린트·TPO 집계)의 높이. 래더는 그 위의 A L % 버튼보다 위에서 끝난다.
    this._getBottomReservePx = typeof options.getBottomReservePx === 'function' ? options.getBottomReservePx : null;
    this._fieldSurface = null;
    this._fieldCache = null;
    this._fieldImage = null;
    this._fieldSteps = null;
    this._fieldState = null;
    this._fieldScale = null;
    this._fieldPalettes = null;
    this._fieldStats = null;

    this._host = null;
    this._controls = null;
    this._columns = [];
    this._results = [];
    this._hasHistory = false;
    this._bubbles = [];
    this._bubbleIndexMap = new Map();
    this._bubbleHeadOffset = 0;
    this._bubblesVersion = 0;
    this._bubbleRefVolCache = null;
    this._serverCvd = [];
    this._serverCvdIndexMap = new Map();
    this._serverCvdHeadOffset = 0;
    this._snapshot = null;
    this._latestWide = null;
    this._lastRenderedViaGl = false;
    this._logMax = 0;
    this._logMin = 0;
    this._scaleState = null;

    this._dataVersion = 0;
    this._bitmapCache = null;
    this._offscreenSurface = null;
    this._scaleCache = null;
    this._imageDataCache = null;
    this._subpanelCache = null;
    this._subpanelSurface = null;
    this._svpCache = null;

    this._storage = options.storage;
    this._onSettingsChange = typeof options.onSettingsChange === 'function' ? options.onSettingsChange : null;
    this._ladderCollapsed = typeof options.ladderCollapsed === 'boolean'
      ? options.ladderCollapsed
      : loadHeatmapLadderCollapsed(this._storage);
    this._emptyReason = typeof options.emptyReason === 'string' ? options.emptyReason.trim() : '';
    this._lastSubpanelHeight = 0;
    this._savedRightOffset = null;
    this._appliedRightOffset = null;
    this._lastTimeScale = null;

    this._drawRectCount = 0;
    this._lastDrawColumns = 0;
    this._lastDrawMs = 0;
    this._yPriceMin = null;
    this._yPriceMax = null;
    this._processor = new StableProcessor(this._cfg, { bucket: this._bucket, colMs: this._colMs });
    this._customGlAdapter = options.glAdapter || null;
    this._glAdapter = this._customGlAdapter || createHeatmapGlAdapter({
      palette: this._settings.palette,
      gamma: this._settings.gamma,
      gain: this._settings.gain,
      lowCutoffPct: this._settings.lowCutoffPct,
      highCutoffPct: this._settings.highCutoffPct,
      logScale: this._settings.logScale,
    });
  }

  _invalidateBitmapCache({ preserveFieldState = false } = {}) {
    this._dataVersion++;
    this._bitmapCache = null;
    this._scaleCache = null;
    this._fieldCache = null;
    if (!preserveFieldState) {
      this._fieldState = null;
      this._fieldScale = null;
    }
  }

  setEmptyReason(reason) {
    const next = typeof reason === 'string' ? reason.trim() : '';
    if (next === this._emptyReason) return;
    this._emptyReason = next;
    this._syncNotice();
  }

  _buildNoticeText() {
    if (this._columns.length === 0) {
      if (this._snapshot) return '실시간 호가 표시 중 · 이력 수집 중...';
      return this._emptyReason
        ? `호가 데이터 수집 대기 중 · ${this._emptyReason}`
        : '호가 데이터 수집 대기 중...';
    }
    const hhmm = formatCollectedHHMM(this._columns[0].observed);
    return hhmm
      ? `${hhmm}부터 수집 · ${this._columns.length}컬럼`
      : `수집: ${this._columns.length}컬럼`;
  }

  getSubpanelHeight() {
    return this._lastSubpanelHeight;
  }

  isLadderCollapsed() {
    return this._ladderCollapsed;
  }

  setLadderCollapsed(collapsed) {
    const next = Boolean(collapsed);
    if (next === this._ladderCollapsed) return this._ladderCollapsed;
    this._ladderCollapsed = saveHeatmapLadderCollapsed(next, this._storage);
    this._controls?.setLadderCollapsed?.(next);
    this._invalidateBitmapCache();
    this._host?.requestUpdate?.();
    return this._ladderCollapsed;
  }

  isFootprintActive() {
    if (this._isFootprintActiveFn) {
      try {
        return Boolean(this._isFootprintActiveFn());
      } catch {
        return this._footprintActive;
      }
    }
    return this._footprintActive;
  }

  setFootprintActive(active) {
    const next = Boolean(active);
    if (next === this._footprintActive && !this._isFootprintActiveFn) return this._footprintActive;
    this._footprintActive = next;
    this._invalidateBitmapCache();
    this._host?.requestUpdate?.();
    return this._footprintActive;
  }

  _syncRightMargin(timeScale, barSpacing, ladderW, { atLiveEdge = true, footprintActive = false } = {}) {
    if (!timeScale) return { autoCollapseLadder: false };
    this._lastTimeScale = timeScale;
    const canSet = typeof timeScale.setRightOffset === 'function'
      || typeof timeScale.applyOptions === 'function';
    if (!canSet) return { autoCollapseLadder: false };

    const readCurrent = () => {
      if (typeof timeScale.rightOffset === 'function') return timeScale.rightOffset();
      if (Number.isFinite(timeScale.rightOffset)) return timeScale.rightOffset;
      if (Number.isFinite(timeScale.options?.rightOffset)) return timeScale.options.rightOffset;
      return null;
    };
    let changed = false;
    const writeOffset = (val, prevCur) => {
      try {
        if (typeof timeScale.setRightOffset === 'function') {
          timeScale.setRightOffset(val);
        } else if (typeof timeScale.applyOptions === 'function') {
          timeScale.applyOptions({ rightOffset: val });
        } else {
          return;
        }
        const after = readCurrent();
        if (prevCur === null || after !== prevCur) {
          changed = true;
        }
      } catch {
        // Ignore unsupported timeScale rightOffset mutation
      }
    };

    if (ladderW > 20) {
      const cur = readCurrent();
      if (this._savedRightOffset === null) {
        this._savedRightOffset = Number.isFinite(cur) && cur >= 0 ? cur : 4;
      }
      if (!atLiveEdge) {
        return { autoCollapseLadder: false, changed: false };
      }
      if (Number.isFinite(cur) && cur < 0) {
        return { autoCollapseLadder: true, changed: false };
      }
      const extraGap = footprintActive ? Math.max(28, Math.round(barSpacing * 0.4)) : 18;
      const halfBarPad = footprintActive ? 0.7 : 0.5;
      const neededBars = Math.min(120, Math.max(2, Math.ceil((ladderW + extraGap) / Math.max(1, barSpacing) + halfBarPad)));
      const targetOffset = Math.max(this._savedRightOffset, neededBars);
      if (Number.isFinite(cur)) {
        if (cur < targetOffset) {
          this._appliedRightOffset = targetOffset;
          writeOffset(targetOffset, cur);
        } else {
          this._appliedRightOffset = cur;
        }
      } else if (this._appliedRightOffset !== targetOffset) {
        this._appliedRightOffset = targetOffset;
        writeOffset(targetOffset, null);
      }
    } else if (this._savedRightOffset !== null && this._appliedRightOffset !== null) {
      const cur = readCurrent();
      const restoreVal = this._savedRightOffset;
      this._appliedRightOffset = null;
      writeOffset(restoreVal, cur);
    }
    if (changed) {
      this._host?.requestUpdate?.();
    }
    return { autoCollapseLadder: false, changed };
  }

  _restoreRightMargin() {
    if (this._savedRightOffset !== null && this._appliedRightOffset !== null && this._lastTimeScale) {
      try {
        if (typeof this._lastTimeScale.setRightOffset === 'function') {
          this._lastTimeScale.setRightOffset(this._savedRightOffset);
        } else if (typeof this._lastTimeScale.applyOptions === 'function') {
          this._lastTimeScale.applyOptions({ rightOffset: this._savedRightOffset });
        }
      } catch {
        // Ignore restore errors
      }
    }
    this._savedRightOffset = null;
    this._appliedRightOffset = null;
    this._lastTimeScale = null;
  }

  _syncNotice() {
    this._controls?.setNotice?.(this._buildNoticeText());
  }

  _buildPaletteForSettings(settings) {
    return buildHeatmapPalette({
      palette: settings.palette,
      lowCutoffPct: settings.lowCutoffPct,
      highCutoffPct: settings.highCutoffPct,
      maxAlpha: this._alpha,
      minAlpha: this._minAlpha,
    });
  }

  _rebuildPalette() {
    this._palette = this._buildPaletteForSettings(this._settings);
  }

  _applySettings(patch, { fromControls = false } = {}) {
    if (!patch || typeof patch !== 'object') return;
    const prev = this._settings;
    const next = normalizeHeatmapSettings({ ...prev, ...patch }, prev);

    this._settings = next;
    const lutChanged = (
      next.palette !== prev.palette
      || next.gamma !== prev.gamma
      || next.gain !== prev.gain
      || next.lowCutoffPct !== prev.lowCutoffPct
      || next.highCutoffPct !== prev.highCutoffPct
      || next.logScale !== prev.logScale
    );
    if (lutChanged) {
      this._rebuildPalette();
    }
    if (
      lutChanged
      || next.displayPeriodMin !== prev.displayPeriodMin
      || next.showHeatmap !== prev.showHeatmap
      || next.priceGroupMode !== prev.priceGroupMode
      || next.priceGroup !== prev.priceGroup
      || next.rangePct !== prev.rangePct
      || next.showCurrentBook !== prev.showCurrentBook
    ) {
      this._invalidateBitmapCache();
    }
    if (!fromControls && this._controls) {
      this._controls.setSettings(next, { silent: true });
    } else if (fromControls && this._onSettingsChange) {
      this._onSettingsChange(this.getSettings());
    }
    this._host?.requestUpdate?.();
  }

  attached(host) {
    this._host = host || null;
    if (!this._glAdapter) {
      this._glAdapter = this._customGlAdapter || createHeatmapGlAdapter({
        palette: this._settings.palette,
        gamma: this._settings.gamma,
        gain: this._settings.gain,
        lowCutoffPct: this._settings.lowCutoffPct,
        highCutoffPct: this._settings.highCutoffPct,
        logScale: this._settings.logScale,
      });
    }
    if (this._controls) {
      this._controls.destroy();
      this._controls = null;
    }
    const container = host?.container
      ?? host?.chartContainer
      ?? (typeof document !== 'undefined'
        ? (document.querySelector('.oac-grid__cell[data-active="true"]')
          || document.querySelector('.oac-grid__cell.is-active')
          || document.querySelector('.oac-grid__cell'))
        : null);
    if (container) {
      this._controls = mountHeatmapControls(container, {
        initialSettings: this._settings,
        storage: this._storage,
        notice: this._buildNoticeText(),
        ladderCollapsed: this._ladderCollapsed,
        onToggleLadderCollapse: (collapsed) => this.setLadderCollapsed(collapsed),
        onChange: (next) => this._applySettings(next, { fromControls: true }),
      });
    }
  }

  detached() {
    this._restoreRightMargin();
    if (this._controls) {
      this._controls.destroy();
      this._controls = null;
    }
    if (this._glAdapter && typeof this._glAdapter.destroy === 'function') {
      this._glAdapter.destroy();
    }
    this._glAdapter = null;
    this._offscreenSurface = null;
    this._fieldSurface = null;
    this._imageDataCache = null;
    this._subpanelSurface = null;
    this._host = null;
  }

  zOrder() {
    return 'bottom';
  }

  autoscaleInfo() {
    return null;
  }

  getSettings() {
    return { ...this._settings };
  }

  setSettings(patch) {
    this._applySettings(patch, { fromControls: false });
    return this.getSettings();
  }

  /**
   * Replace heatmap history and recolour all columns sequentially.
   * @param {Array<{observed:number, seq:number, kb?:number, v?:Float32Array|null, mid?:number, far?:object, bubbles?:Array, snapshot?:object}>} columns
   * @param {number} [bucket]
   * @param {{ bubbles?: Array, snapshot?: object }} [extra]
   */
  _rebuildBubbleIndexMap() {
    this._bubbleIndexMap.clear();
    this._bubbleHeadOffset = 0;
    for (let i = 0; i < this._bubbles.length; i++) {
      const k = bubbleDedupKey(this._bubbles[i]);
      if (k !== null) this._bubbleIndexMap.set(k, i);
    }
  }

  _applySvpDelta(prevBubble, nextBubble) {
    const cache = this._svpCache;
    if (!cache || !cache.map) return;
    const step = cache.step;
    if (prevBubble) {
      const prevPrice = Number(prevBubble.price);
      const prevVol = extractBubbleVolume(prevBubble);
      if (Number.isFinite(prevPrice) && prevVol > 0) {
        const bp = svpBucketPrice(prevPrice, step);
        const rem = (cache.map.get(bp) || 0) - prevVol;
        if (rem > 1e-12) cache.map.set(bp, rem);
        else cache.map.delete(bp);
        cache.dirty = true;
      }
    }
    if (nextBubble) {
      const nextPrice = Number(nextBubble.price);
      const nextVol = extractBubbleVolume(nextBubble);
      if (Number.isFinite(nextPrice) && nextVol > 0) {
        const bp = svpBucketPrice(nextPrice, step);
        cache.map.set(bp, (cache.map.get(bp) || 0) + nextVol);
        cache.dirty = true;
      }
    }
  }

  _upsertBubbles(list, { replace = false } = {}) {
    if (replace) {
      this._bubbles = [];
      this._bubbleIndexMap.clear();
      this._bubbleHeadOffset = 0;
      this._svpCache = null;
      this._subpanelCache = null;
      this._bubblesVersion++;
    }
    if (!Array.isArray(list) || list.length === 0) return false;
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || typeof b !== 'object') continue;
      const key = bubbleDedupKey(b);
      if (key !== null && this._bubbleIndexMap.has(key)) {
        const physIdx = this._bubbleIndexMap.get(key) - this._bubbleHeadOffset;
        if (physIdx >= 0 && physIdx < this._bubbles.length) {
          const prev = this._bubbles[physIdx];
          this._bubbles[physIdx] = b;
          this._applySvpDelta(prev, b);
          changed = true;
          continue;
        }
      }
      const physIdx = this._bubbles.length;
      this._bubbles.push(b);
      if (key !== null) this._bubbleIndexMap.set(key, physIdx + this._bubbleHeadOffset);
      this._applySvpDelta(null, b);
      changed = true;
    }
    if (this._bubbles.length > this._maxBubbles) {
      const excess = this._bubbles.length - this._maxBubbles;
      for (let i = 0; i < excess; i++) {
        const evicted = this._bubbles[i];
        const k = bubbleDedupKey(evicted);
        if (k !== null && this._bubbleIndexMap.get(k) === this._bubbleHeadOffset + i) {
          this._bubbleIndexMap.delete(k);
        }
        this._applySvpDelta(evicted, null);
      }
      this._bubbles.splice(0, excess);
      this._bubbleHeadOffset += excess;
    }
    if (changed) {
      this._bubblesVersion++;
      this._subpanelCache = null;
    }
    return changed;
  }

  _rebuildServerCvdIndexMap() {
    this._serverCvdIndexMap.clear();
    this._serverCvdHeadOffset = 0;
    for (let i = 0; i < this._serverCvd.length; i++) {
      const t = Number(this._serverCvd[i]?.t);
      if (Number.isFinite(t)) this._serverCvdIndexMap.set(t, i);
    }
  }

  _upsertServerCvd(list, { replace = false } = {}) {
    if (replace) {
      this._serverCvd = [];
      this._serverCvdIndexMap.clear();
      this._serverCvdHeadOffset = 0;
    }
    if (!Array.isArray(list) || list.length === 0) return false;
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const pt = list[i];
      if (!pt || typeof pt !== 'object') continue;
      const t = Number(pt.t);
      if (!Number.isFinite(t)) continue;
      if (this._serverCvdIndexMap.has(t)) {
        const physIdx = this._serverCvdIndexMap.get(t) - this._serverCvdHeadOffset;
        if (physIdx >= 0 && physIdx < this._serverCvd.length) {
          this._serverCvd[physIdx] = pt;
          changed = true;
          continue;
        }
      }
      const physIdx = this._serverCvd.length;
      this._serverCvd.push(pt);
      this._serverCvdIndexMap.set(t, physIdx + this._serverCvdHeadOffset);
      changed = true;
    }
    if (this._serverCvd.length > this._maxBubbles) {
      const excess = this._serverCvd.length - this._maxBubbles;
      for (let i = 0; i < excess; i++) {
        const t = Number(this._serverCvd[i]?.t);
        if (Number.isFinite(t) && this._serverCvdIndexMap.get(t) === this._serverCvdHeadOffset + i) {
          this._serverCvdIndexMap.delete(t);
        }
      }
      this._serverCvd.splice(0, excess);
      this._serverCvdHeadOffset += excess;
    }
    return changed;
  }

  _convertColumnNearToFar(col, oldBucket) {
    if (!col || !col.v || !col.v.length || !(oldBucket > 0) || !Number.isFinite(col.kb)) return col;
    const kb = col.kb | 0;
    const midKb = Number.isFinite(col.mid) ? Math.round(col.mid / oldBucket) : kb + Math.floor(col.v.length / 2);
    const bids = [];
    const asks = [];
    for (let i = 0; i < col.v.length; i++) {
      const q = col.v[i];
      if (!(q > 0)) continue;
      const k = kb + i;
      if (k >= midKb) asks.push([k, q]);
      else bids.push([k, q]);
    }
    if (bids.length === 0 && asks.length === 0) return { ...col, v: null };
    const converted = { step: oldBucket, bids, asks };
    if (!col.wide) return { ...col, v: null, wide: converted };
    if (!col.far) return { ...col, v: null, far: converted };
    return { ...col, v: null };
  }

  setHistory(columns, bucket, extra) {
    const prevBucket = this._bucket;
    const prevCols = this._columns;
    if (Number.isFinite(bucket) && bucket > 0) {
      this._bucket = bucket;
    }
    const list = Array.isArray(columns)
      ? columns
        .map(normalizeColumn)
        .map((c) => (this._field ? toFieldColumn(c, this._bucket) : c))
        .filter((c) => c && Number.isFinite(c.observed))
      : [];
    list.sort((a, b) => a.observed - b.observed || (a.seq ?? 0) - (b.seq ?? 0));

    // Preserve any newer live columns that arrived before async getHeatmapHistory resolved
    if (prevCols.length > 0 && (list.length > 0 || extra?.preserveLive === true)) {
      const lastHistObs = list.length > 0 ? list[list.length - 1].observed : -Infinity;
      for (let i = 0; i < prevCols.length; i++) {
        const liveCol = prevCols[i];
        if (!liveCol || !Number.isFinite(liveCol.observed) || liveCol.observed <= lastHistObs) continue;
        if (this._field || prevBucket === this._bucket) {
          list.push(liveCol);
        } else {
          list.push(this._convertColumnNearToFar(liveCol, prevBucket));
        }
      }
    }
    // Deduplicate columns by observed timestamp (later entry wins) for arrival-order invariance
    if (list.length > 1) {
      const deduped = [];
      for (let i = 0; i < list.length; i++) {
        const cur = list[i];
        if (deduped.length > 0 && deduped[deduped.length - 1].observed === cur.observed) {
          deduped[deduped.length - 1] = cur;
        } else {
          deduped.push(cur);
        }
      }
      list.length = 0;
      for (let i = 0; i < deduped.length; i++) list.push(deduped[i]);
    }

    const trimmed = list.length > this._maxColumns
      ? list.slice(list.length - this._maxColumns)
      : list.slice();

    for (let i = 0; i < trimmed.length; i++) {
      const c = trimmed[i];
      if (!c.wide && c.snapshot) {
        const ownWide = buildSnapshotWideBands(c.snapshot, this._bucket, c.mid);
        if (ownWide) c.wide = ownWide;
      }
    }

    this._columns = trimmed;
    this._hasHistory = trimmed.length > 0;
    this._logMax = 0;
    this._logMin = 0;
    this._scaleState = null;
    const opt = { bucket: this._bucket, colMs: this._colMs };
    // 배경 필드 모드는 StableProcessor 색상 결과를 쓰지 않으므로 계산을 건너뛴다.
    this._results = this._field
      ? new Array(trimmed.length).fill(null)
      : (trimmed.length > 0 ? processSequential(this._cfg, opt, trimmed) : []);

    // Keep live processor aligned with the tail of history so subsequent pushColumn() continues smoothly
    this._processor = new StableProcessor(this._cfg, opt);
    if (trimmed.length > 0 && !this._field) {
      const warmStart = Math.max(0, trimmed.length - 600);
      if (warmStart > 0) this._processor.noFadeIn();
      for (let i = warmStart; i < trimmed.length; i++) {
        this._processor.process(trimmed[i]);
      }
    }

    if (extra && Array.isArray(extra.bubbles)) {
      this._upsertBubbles(extra.bubbles, { replace: true });
    } else {
      const colBubbles = [];
      for (let i = 0; i < trimmed.length; i++) {
        if (Array.isArray(trimmed[i].bubbles)) {
          for (let j = 0; j < trimmed[i].bubbles.length; j++) {
            colBubbles.push(trimmed[i].bubbles[j]);
          }
        }
      }
      if (colBubbles.length > 0) {
        this._upsertBubbles(colBubbles, { replace: true });
      } else if (extra && 'bubbles' in extra) {
        this._bubbles = [];
        this._bubbleIndexMap.clear();
      }
    }

    if (extra && Array.isArray(extra.cvd)) {
      this._upsertServerCvd(extra.cvd, { replace: true });
    } else if (extra && 'cvd' in extra) {
      this._serverCvd = [];
      this._serverCvdIndexMap.clear();
    }

    if (extra && 'snapshot' in extra) {
      if (extra.snapshot != null) {
        this._snapshot = extra.snapshot;
      } else if (!extra.preserveLive) {
        this._snapshot = null;
      }
    } else if (trimmed.length > 0 && trimmed[trimmed.length - 1].snapshot) {
      this._snapshot = trimmed[trimmed.length - 1].snapshot;
    }
    this._latestWide = this._snapshot ? buildSnapshotWideBands(this._snapshot, this._bucket) : null;

    this._invalidateBitmapCache();
    this._offscreenSurface = null;
    this._fieldSurface = null;
    this._imageDataCache = null;
    this._subpanelCache = null;
    this._subpanelSurface = null;
    this._svpCache = null;
    this._syncNotice();
    this._host?.requestUpdate?.();
  }

  /**
   * Merge incoming history or reconnect snapshot columns with existing columns by
   * observed timestamp, preserving both older history and newer live columns without
   * duplicates or out-of-order entries.
   */
  mergeHistory(columns, bucket, extra) {
    const incoming = Array.isArray(columns)
      ? columns
        .map(normalizeColumn)
        .filter((c) => c && Number.isFinite(c.observed))
      : [];
    const targetBucket = Number.isFinite(bucket) && bucket > 0 ? bucket : this._bucket;
    const prevBucket = this._bucket;
    const byTime = new Map();
    for (let i = 0; i < this._columns.length; i++) {
      const c = this._columns[i];
      if (!c || !Number.isFinite(c.observed)) continue;
      byTime.set(
        c.observed,
        this._field || prevBucket === targetBucket ? c : this._convertColumnNearToFar(c, prevBucket),
      );
    }
    for (let i = 0; i < incoming.length; i++) {
      const c = this._field ? toFieldColumn(incoming[i], targetBucket) : incoming[i];
      byTime.set(c.observed, c);
    }
    const merged = [...byTime.values()].sort((a, b) => a.observed - b.observed || (a.seq ?? 0) - (b.seq ?? 0));
    const existingBubbles = this._bubbles.slice();
    const existingServerCvd = this._serverCvd.slice();
    const existingSnapshot = this._snapshot;
    const nextExtra = { ...(extra || {}), preserveLive: true };
    delete nextExtra.bubbles;
    delete nextExtra.cvd;
    if (nextExtra.snapshot == null) {
      delete nextExtra.snapshot;
    }
    this.setHistory(merged, targetBucket, nextExtra);
    if (existingBubbles.length > 0) {
      this._upsertBubbles(existingBubbles, { replace: true });
    }
    if (extra && Array.isArray(extra.bubbles) && extra.bubbles.length > 0) {
      this.pushBubbles(extra.bubbles);
    }
    if (existingServerCvd.length > 0) {
      this._upsertServerCvd(existingServerCvd, { replace: true });
    }
    if (extra && Array.isArray(extra.cvd) && extra.cvd.length > 0) {
      this.pushCvd(extra.cvd);
    }
    if (!this._snapshot && existingSnapshot) {
      this._snapshot = existingSnapshot;
      this._latestWide = buildSnapshotWideBands(this._snapshot, this._bucket);
    }
  }

  /**
   * Append one live order-book column and process it incrementally.
   * @param {{observed:number, seq:number, kb?:number, v?:Float32Array|null, mid?:number, far?:object, bubbles?:Array, snapshot?:object}} column
   * @param {number} [bucket]
   */
  pushColumn(column, bucket) {
    let normCol = normalizeColumn(column);
    if (!normCol || !Number.isFinite(normCol.observed)) return null;
    if (this._field) {
      normCol = toFieldColumn(normCol, Number.isFinite(bucket) && bucket > 0 ? bucket : this._bucket);
      if (normCol.bucket > 0) this._bucket = normCol.bucket;
    } else if (Number.isFinite(bucket) && bucket > 0 && bucket !== this._bucket) {
      const oldBucket = this._bucket;
      this._bucket = bucket;
      if (this._hasHistory && this._columns.length > 0) {
        this._columns = this._columns.map((c) => this._convertColumnNearToFar(c, oldBucket));
        this._results = new Array(this._columns.length).fill(null);
      } else {
        this._columns = [];
        this._results = [];
      }
      this._logMax = 0;
      this._logMin = 0;
      this._scaleState = null;
      this._processor = new StableProcessor(this._cfg, { bucket: this._bucket, colMs: this._colMs });
      this._invalidateBitmapCache();
    }
    if (normCol.snapshot != null) {
      this._snapshot = normCol.snapshot;
      const ownWide = buildSnapshotWideBands(this._snapshot, this._bucket, normCol.mid);
      this._latestWide = ownWide;
      if (!normCol.wide && ownWide) {
        normCol.wide = ownWide;
      }
    }

    const res = this._field ? null : this._processor.process(normCol);
    if (Array.isArray(normCol.bubbles) && normCol.bubbles.length > 0) {
      this._upsertBubbles(normCol.bubbles);
    }
    if (Array.isArray(normCol.cvd) && normCol.cvd.length > 0) {
      this._upsertServerCvd(normCol.cvd);
      this._subpanelCache = null;
    }

    // 컬럼 이력 배열에는 무거운 일회성 snapshot/bubbles/cvd/grid 를 남기지 않아 장시간 메모리를 절감한다.
    let storedCol = normCol;
    if (normCol.snapshot !== undefined || normCol.bubbles !== undefined || normCol.cvd !== undefined || normCol.grid !== undefined) {
      const { snapshot: _s, bubbles: _b, cvd: _c, grid: _g, ...slim } = normCol;
      storedCol = slim;
    }

    let isTailAppend = false;
    const colLen = this._columns.length;
    if (colLen === 0 || storedCol.observed > this._columns[colLen - 1].observed) {
      this._columns.push(storedCol);
      this._results.push(res);
      isTailAppend = colLen > 0;
    } else if (storedCol.observed === this._columns[colLen - 1].observed) {
      this._columns[colLen - 1] = storedCol;
      this._results[colLen - 1] = res;
      isTailAppend = true;
    } else {
      const insIdx = lowerBoundObserved(this._columns, storedCol.observed);
      if (insIdx < colLen && this._columns[insIdx].observed === storedCol.observed) {
        this._columns[insIdx] = storedCol;
        this._results[insIdx] = res;
      } else {
        this._columns.splice(insIdx, 0, storedCol);
        this._results.splice(insIdx, 0, res);
      }
    }

    let trimmedFront = false;
    if (this._columns.length > this._maxColumns) {
      const excess = this._columns.length - this._maxColumns;
      this._columns.splice(0, excess);
      this._results.splice(0, excess);
      trimmedFront = true;
    }

    this._invalidateBitmapCache({ preserveFieldState: this._field && isTailAppend && !trimmedFront });
    this._syncNotice();
    this._host?.requestUpdate?.();
    return res;
  }

  /**
   * Replace trade bubbles array.
   * @param {Array<object>} bubbles
   */
  setBubbles(bubbles) {
    this._upsertBubbles(Array.isArray(bubbles) ? bubbles : [], { replace: true });
    this._subpanelCache = null;
    this._svpCache = null;
    this._host?.requestUpdate?.();
  }

  /**
   * Append or update trade bubble(s), deduplicated by (t, price).
   * @param {Array<object>|object} bubbles
   */
  pushBubbles(bubbles) {
    const list = Array.isArray(bubbles)
      ? bubbles
      : (bubbles && typeof bubbles === 'object' ? [bubbles] : null);
    if (!list || list.length === 0) return;
    if (!this._upsertBubbles(list)) return;
    this._subpanelCache = null;
    this._host?.requestUpdate?.();
  }

  /**
   * Replace server-authoritative CVD series.
   * @param {Array<{t:number, buyVol?:number, sellVol?:number, delta?:number, cvd?:number}>} cvd
   */
  setCvd(cvd) {
    this._upsertServerCvd(Array.isArray(cvd) ? cvd : [], { replace: true });
    this._subpanelCache = null;
    this._host?.requestUpdate?.();
  }

  /**
   * Upsert server-authoritative CVD point(s).
   * @param {Array<object>|object} cvd
   */
  pushCvd(cvd) {
    const list = Array.isArray(cvd)
      ? cvd
      : (cvd && typeof cvd === 'object' ? [cvd] : null);
    if (!list || list.length === 0) return;
    if (!this._upsertServerCvd(list)) return;
    this._subpanelCache = null;
    this._host?.requestUpdate?.();
  }

  /**
   * Set current orderbook snapshot for right-margin ladder rendering.
   * Does not backfill historical columns with live orderbook data.
   * @param {{ bids?: Array<[number, number]>, asks?: Array<[number, number]>, lastPrice?: number } | null} snapshot
   */
  setSnapshot(snapshot) {
    this._snapshot = snapshot || null;
    this._latestWide = this._snapshot ? buildSnapshotWideBands(this._snapshot, this._bucket) : null;
    if (this._columns.length === 0) {
      this._invalidateBitmapCache();
    }
    this._host?.requestUpdate?.();
  }

  clear() {
    this._columns = [];
    this._results = [];
    this._hasHistory = false;
    this._bubbles = [];
    this._bubbleIndexMap.clear();
    this._bubbleHeadOffset = 0;
    this._bubblesVersion++;
    this._bubbleRefVolCache = null;
    this._serverCvd = [];
    this._serverCvdIndexMap.clear();
    this._serverCvdHeadOffset = 0;
    this._snapshot = null;
    this._latestWide = null;
    this._lastRenderedViaGl = false;
    this._logMax = 0;
    this._logMin = 0;
    this._scaleState = null;
    this._fieldScale = null;
    this._fieldStats = null;
    this._drawRectCount = 0;
    this._lastDrawColumns = 0;
    this._lastDrawMs = 0;
    this._yPriceMin = null;
    this._yPriceMax = null;
    this._processor = new StableProcessor(this._cfg, { bucket: this._bucket, colMs: this._colMs });
    this._invalidateBitmapCache();
    this._offscreenSurface = null;
    this._fieldSurface = null;
    this._imageDataCache = null;
    this._subpanelCache = null;
    this._subpanelSurface = null;
    this._svpCache = null;
    this._syncNotice();
    this._host?.requestUpdate?.();
  }

  getColumnCount() {
    return this._columns.length;
  }

  getCollectedSince() {
    if (this._columns.length === 0) return null;
    return this._columns[0].observed;
  }

  getDebugStats() {
    return {
      columns: this._columns.length,
      drawRectCount: this._drawRectCount,
      bucket: this._bucket,
      collectedSince: this.getCollectedSince(),
      bubblesCount: this._bubbles.length,
      lastDrawMs: this._lastDrawMs,
      yPriceMin: this._yPriceMin,
      yPriceMax: this._yPriceMax,
      hasWideLayer: Boolean(this._latestWide),
      wideStep: this._latestWide?.step ?? null,
      renderedViaGl: this._lastRenderedViaGl,
      lastDrawColumns: this._lastDrawColumns,
      field: this._fieldStats ? { ...this._fieldStats } : null,
    };
  }

  _fieldSnapshotColumn() {
    const snap = this._snapshot;
    if (!snap) return null;
    const best = Number(snap.lastPrice) || Number(snap.bids?.[0]?.[0]) || Number(snap.asks?.[0]?.[0]);
    if (!(best > 0)) return null;
    const bucket = Math.max(niceWideStep((best * 0.02) / 140), this._columns.length ? this._bucket : 0);
    const col = synthesizeSnapshotColumn(snap, bucket);
    return col ? { ...col, bucket } : null;
  }

  _fieldPaletteSet(dim) {
    const { palette } = this._settings;
    const key = `${palette}|${dim}`;
    if (this._fieldPalettes?.key !== key) {
      const stops = palette === 'mono' || palette === 'gray' || palette === 'bookmap_pro' ? PALETTE_STOPS[palette] : FIELD_STOPS;
      this._fieldPalettes = {
        key,
        main: buildFieldPalette(stops, dim),
        current: buildFieldPalette(stops, dim * FIELD_CURRENT_BOOK_ALPHA),
      };
    }
    return this._fieldPalettes;
  }

  /**
   * 메인 차트 배경 열선. 오프스크린 캔버스를 쓸 수 없으면 false (기존 렌더러로 처리).
   */
  _drawField(ctx, {
    bars, startIdx, endIdx, timeScale, priceScale, priceToYFn, barSpacing, defaultDurSec,
    mainPlotH, rightEdge, dpr, minColIdx,
  }) {
    const cols = minColIdx > 0 ? this._columns.slice(minColIdx) : this._columns;
    const current = cols.length ? null : this._fieldSnapshotColumn();
    if (!cols.length && !current) return false;
    const [priceMin, priceMax] = resolveVisiblePriceRange(priceScale, priceToYFn, mainPlotH, []);
    if (!(priceMax > priceMin) || !(rightEdge > 0)) return false;

    const binPx = FIELD_BIN_CSS_PX;
    const imgW = Math.max(1, Math.ceil(rightEdge / binPx));
    const imgH = Math.max(1, Math.round(mainPlotH * dpr));
    let surface = this._fieldSurface;
    if (!surface || surface.width !== imgW || surface.height !== imgH) {
      surface = createOffscreenSurface(imgW, imgH);
      this._fieldSurface = surface;
      this._fieldCache = null;
      this._fieldImage = null;
    }
    const sctx = surface?.getContext?.('2d');
    if (!sctx || typeof sctx.createImageData !== 'function' || typeof sctx.putImageData !== 'function') return false;

    const rawDim = Number(this._getFieldDim?.() ?? 1);
    const dim = rawDim > 0 && rawDim <= 1 ? rawDim : 1;
    const viewKey = `${imgW}|${imgH}|${dpr}|${startIdx}|${endIdx}|${defaultDurSec}|${bars[startIdx]?.time ?? ''}|${bars[endIdx]?.time ?? ''}|${bars[bars.length - 1]?.time ?? ''}|${barSpacing}|${timeScale.indexToX(startIdx)}|${priceMin}|${priceMax}`;
    const cacheKey = `${this._dataVersion}|${viewKey}|${bars.length}|${dim}|${minColIdx}|${current ? current.mid : ''}`;
    if (this._fieldCache !== cacheKey) {
      const now = Date.now();
      const scaleKey = `${startIdx}|${endIdx}|${priceMin}|${priceMax}|${this._settings.logScale}|${cols.length === 0}`;
      let scaleChanged = false;
      if (!this._fieldScale || this._fieldScale.key !== scaleKey || now - this._fieldScale.at >= 1000) {
        const prevScaleVal = this._fieldScale?.value ?? null;
        const source = cols.length ? cols : [current];
        const visFrom = lowerBoundObserved(source, bars[startIdx].time * 1000);
        const visTo = endIdx >= bars.length - 1
          ? source.length
          : lowerBoundObserved(source, (bars[endIdx + 1]?.time ?? bars[endIdx].time + defaultDurSec) * 1000);
        const hasVisible = visTo > visFrom;
        const nextScaleVal = computeFieldScale(source, {
          startIdx: hasVisible ? visFrom : Math.max(0, source.length - 1),
          endIdx: hasVisible ? visTo - 1 : source.length - 1,
          bucket: this._bucket,
          priceMin,
          priceMax,
          logScale: this._settings.logScale !== false,
        });
        scaleChanged = this._fieldScale?.key !== scaleKey || fieldScaleChanged(prevScaleVal, nextScaleVal, 0.03);
        this._fieldScale = {
          key: scaleKey,
          at: now,
          value: scaleChanged ? nextScaleVal : prevScaleVal,
        };
      }
      if (!this._fieldImage) this._fieldImage = sctx.createImageData(imgW, imgH);
      if (!this._fieldSteps || this._fieldSteps.length !== imgH) {
        this._fieldSteps = new Uint8Array(imgH);
      }
      const palettes = this._fieldPaletteSet(dim);
      const lowT = (this._settings.lowCutoffPct ?? 0) / 100;
      const highT = (this._settings.highCutoffPct ?? 100) / 100;
      const showCurrentBook = this._settings.showCurrentBook !== false;
      const xToTime = createXToTime(bars, timeScale, barSpacing, defaultDurSec, startIdx);
      const mappingKey = `${this._settings.palette}|${this._settings.gain}|${this._settings.gamma}|${lowT}|${highT}|${showCurrentBook}`;
      const prevState = this._fieldState;
      const canIncremental = Boolean(
        prevState
        && !scaleChanged
        && cols.length > 0
        && prevState.viewKey === viewKey
        && prevState.barsLen === bars.length
        && prevState.dim === dim
        && prevState.minColIdx === minColIdx
        && prevState.mappingKey === mappingKey
        && prevState.firstObserved === cols[0].observed
        && cols.length >= prevState.colCount
      );

      let dirtyRanges = null;
      if (canIncremental) {
        const dirtyFromMs = prevState.lastObserved;
        let lo = 0;
        let hi = imgW;
        while (lo < hi) {
          const midBin = (lo + hi) >>> 1;
          const bt1 = xToTime((midBin + 1) * binPx);
          if (bt1 <= dirtyFromMs) lo = midBin + 1;
          else hi = midBin;
        }
        const tailStart = Math.max(0, lo - 1);
        // 현재 호가 연장 칸은 저장분 사이에도 흩어져 있으므로 그 구간들과 꼬리를 함께 다시 칠한다.
        const ranges = [];
        for (const [from, to] of showCurrentBook ? prevState.currentRanges : []) {
          if (from >= tailStart) break;
          ranges.push([from, Math.min(to, tailStart)]);
        }
        const last = ranges[ranges.length - 1];
        if (last && last[1] === tailStart) last[1] = imgW;
        else ranges.push([tailStart, imgW]);
        dirtyRanges = ranges;
      }

      const nextStats = renderHeatmapField(this._fieldImage, {
        columns: cols,
        currentColumn: current,
        bucket: this._bucket,
        xToTime,
        priceToY: priceToYFn,
        priceMin,
        priceMax,
        binCssPx: binPx,
        dpr,
        scale: this._fieldScale.value,
        palette: palettes.main,
        currentPalette: palettes.current,
        mapping: { gain: this._settings.gain, gamma: this._settings.gamma, lowT, highT },
        showCurrentBook,
        lastBarStartMs: bars[bars.length - 1].time * 1000,
        stepsBuffer: this._fieldSteps,
        dirtyRanges,
      });

      if (dirtyRanges && prevState?.stats) {
        this._fieldStats = {
          ...prevState.stats,
          paintedRows: Math.max(prevState.stats.paintedRows, nextStats.paintedRows),
          // 다시 칠한 범위가 이전의 모든 연장 구간을 포함하고, 새로 생긴 구간은 꼬리 안에 있다.
          currentRanges: nextStats.currentRanges,
          currentBins: nextStats.currentBins,
          dirtyBinsPainted: nextStats.dirtyBinsPainted,
          incremental: true,
        };
      } else {
        this._fieldStats = { ...nextStats, incremental: false };
      }
      this._fieldState = cols.length > 0 ? {
        viewKey,
        barsLen: bars.length,
        dim,
        minColIdx,
        mappingKey,
        firstObserved: cols[0].observed,
        lastObserved: cols[cols.length - 1].observed,
        colCount: cols.length,
        currentRanges: this._fieldStats.currentRanges,
        stats: this._fieldStats,
      } : null;

      if (dirtyRanges && dirtyRanges.length > 0) {
        for (let ri = 0; ri < dirtyRanges.length; ri++) {
          const rx0 = Math.max(0, Math.min(imgW, dirtyRanges[ri][0] | 0));
          const rx1 = Math.max(rx0, Math.min(imgW, dirtyRanges[ri][1] | 0));
          if (rx1 > rx0) {
            sctx.putImageData(this._fieldImage, 0, 0, rx0, 0, rx1 - rx0, imgH);
          }
        }
      } else {
        sctx.putImageData(this._fieldImage, 0, 0);
      }
      this._fieldCache = cacheKey;
    }
    const smoothing = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(surface, 0, 0, imgW * binPx, mainPlotH);
    ctx.imageSmoothingEnabled = smoothing;
    const stats = this._fieldStats;
    this._lastDrawColumns = stats.historyBins;
    this._drawRectCount = stats.historyBins + stats.currentBins + stats.liveBins;
    return true;
  }

  /**
   * Render continuous Bookmap-style heatmap cells onto targetCtx.
   */
  _renderRaster(targetCtx, {
    bars,
    startIdx,
    endIdx,
    timeScale,
    priceToYFn,
    barSpacing,
    plotW,
    plotH,
    defaultDurSec,
    logMax,
    logMin = 0,
    minColIdx = 0,
    dpr = 1,
    pixelW,
    pixelH,
    rightEdge = plotW,
    snapshotCol = null,
    preferWide = false,
    bandLogMin = logMin,
    bandLogMax = logMax,
    visPriceSpan = NaN,
  }) {
    const bucket = this._bucket;
    const cols = this._columns;
    const cssLut = this._palette.css;
    const abgrLut = this._palette.abgr;
    const rawGain = this._settings.gain;
    const rawGamma = this._settings.gamma;
    const useLogScale = this._settings.logScale !== false;
    const safeGain = Number.isFinite(rawGain) ? Math.max(0, rawGain) : 1.0;
    const safeGamma = Number.isFinite(rawGamma) && rawGamma > 0 ? rawGamma : 0.85;
    const safeLowT = Math.max(0, Math.min(0.99, (this._settings.lowCutoffPct ?? 0) / 100));
    const safeHighT = Math.max(safeLowT + 0.01, Math.min(1, (this._settings.highCutoffPct ?? 100) / 100));
    const safeLogMin = Number.isFinite(logMin) && logMin >= 0 && Number.isFinite(logMax) && logMin < logMax
      ? logMin
      : 0;
    const span = Number.isFinite(logMax) && logMax > safeLogMin ? (logMax - safeLogMin) : 0;
    const invSpan = span > 0 ? 1 / span : 0;
    const safeBandLogMin = Number.isFinite(bandLogMin) && bandLogMin >= 0 && Number.isFinite(bandLogMax) && bandLogMin < bandLogMax
      ? bandLogMin
      : safeLogMin;
    const bandSpan = Number.isFinite(bandLogMax) && bandLogMax > safeBandLogMin ? (bandLogMax - safeBandLogMin) : span;
    const bandInvSpan = bandSpan > 0 ? 1 / bandSpan : invSpan;
    const bgHeight = Number.isFinite(plotH) ? plotH : 1;

    const useImageData = typeof targetCtx.createImageData === 'function'
      && typeof targetCtx.putImageData === 'function'
      && Number.isFinite(plotW) && plotW > 0
      && Number.isFinite(plotH) && plotH > 0;

    let imgData = null;
    let u32 = null;
    let colBuf = null;
    let colStepBuf = null;
    let imgW = 0;
    let imgH = 0;
    if (useImageData) {
      imgW = Number.isFinite(pixelW) && pixelW > 0 ? pixelW : Math.max(1, Math.round(plotW * dpr));
      imgH = Number.isFinite(pixelH) && pixelH > 0 ? pixelH : Math.max(1, Math.round(plotH * dpr));
      const cached = this._imageDataCache;
      if (cached && cached.ctx === targetCtx && cached.w === imgW && cached.h === imgH && cached.colStepBuf) {
        imgData = cached.imgData;
        u32 = cached.u32;
        colBuf = cached.colBuf;
        colStepBuf = cached.colStepBuf;
      } else {
        imgData = targetCtx.createImageData(imgW, imgH);
        u32 = new Uint32Array(imgData.data.buffer);
        colBuf = new Uint32Array(imgH);
        colStepBuf = new Uint8Array(imgH);
        this._imageDataCache = { ctx: targetCtx, w: imgW, h: imgH, imgData, u32, colBuf, colStepBuf };
      }
      u32.fill(0);
    }

    let lastFill = null;
    let rectCount = 0;
    let drawnColumns = 0;

    const nearYCache = new Map();
    const farYCache = new Map();
    const nearScratch = new Map();
    const farScratch = new Map();
    let nearFlatBuf = new Float32Array(256);

    const getNearY = (k) => {
      let y = nearYCache.get(k);
      if (y === undefined) {
        y = priceToYFn(k * bucket);
        nearYCache.set(k, y);
      }
      return y;
    };

    const getFarY = (p) => {
      let y = farYCache.get(p);
      if (y === undefined) {
        y = priceToYFn(p);
        farYCache.set(p, y);
      }
      return y;
    };

    const setFill = (fill) => {
      if (fill !== lastFill) {
        targetCtx.fillStyle = fill;
        lastFill = fill;
      }
    };

    let lastFlushPx1 = -1;
    const maxBridgePx = Math.max(2, Math.ceil(dpr * 1.5));

    const flushColBuf = (px0, px1) => {
      let c0 = px0;
      if (lastFlushPx1 >= 0 && c0 > lastFlushPx1 && c0 - lastFlushPx1 <= maxBridgePx) {
        c0 = lastFlushPx1;
      }
      if (c0 < 0) c0 = 0;
      const c1 = px1 > imgW ? imgW : px1;
      const spanW = c1 - c0;
      if (spanW <= 0) return;
      if (c1 > lastFlushPx1) lastFlushPx1 = c1;
      if (spanW === 1) {
        for (let py = 0, idx = c0; py < imgH; py++, idx += imgW) {
          u32[idx] = colBuf[py];
        }
      } else if (spanW === 2) {
        for (let py = 0, idx = c0; py < imgH; py++, idx += imgW) {
          const val = colBuf[py];
          u32[idx] = val;
          u32[idx + 1] = val;
        }
      } else {
        for (let py = 0, idx = c0; py < imgH; py++, idx += imgW) {
          const val = colBuf[py];
          for (let k = 0; k < spanW; k++) {
            u32[idx + k] = val;
          }
        }
      }
    };

    const drawBackground = (x, w) => {
      if (!Number.isFinite(plotH) || plotH <= 0) return;
      if (useImageData) {
        const px0 = Math.floor(x * dpr);
        const px1 = Math.max(px0 + 1, Math.ceil((x + w) * dpr));
        colStepBuf.fill(0);
        colBuf.fill(abgrLut[0]);
        flushColBuf(px0, px1);
        rectCount++;
      } else {
        setFill(cssLut[0]);
        targetCtx.fillRect(x, 0, w, bgHeight);
        rectCount++;
      }
    };

    const drawRectY = (yA, yB, step, x, w) => {
      if (step <= 0 || !Number.isFinite(yA) || !Number.isFinite(yB)) return;
      const yTopRaw = yA < yB ? yA : yB;
      const dy = yA < yB ? yB - yA : yA - yB;
      const clampedStep = step > 255 ? 255 : step;
      // Preserve strong liquidity walls as clearly visible horizontal bands even when zoomed out
      const minH = clampedStep >= 180 ? 3 : 2;
      const hPx = dy < minH ? minH : dy;
      const yTop = dy < minH ? yTopRaw - (minH - dy) * 0.5 : yTopRaw;
      if (yTop + hPx < 0 || yTop > plotH) return;
      if (useImageData) {
        let py0 = Math.floor(yTop * dpr);
        let py1 = Math.ceil((yTop + hPx) * dpr);
        if (py0 < 0) py0 = 0;
        if (py1 > imgH) py1 = imgH;
        if (py1 <= py0) return;
        const color = abgrLut[clampedStep];
        // Pixel-level max-pooling so large liquidity walls are never overwritten by weak neighbors
        for (let py = py0; py < py1; py++) {
          if (clampedStep > colStepBuf[py]) {
            colStepBuf[py] = clampedStep;
            colBuf[py] = color;
          }
        }
        rectCount++;
      } else {
        const fill = cssLut[clampedStep];
        if (!fill) return;
        setFill(fill);
        targetCtx.fillRect(x, yTop, w, hPx);
        rectCount++;
      }
    };

    const volToStep = (vol) => fastVolToStep(
      vol,
      safeLogMin,
      invSpan,
      safeGain,
      safeGamma,
      safeLowT,
      safeHighT,
      useLogScale,
    );

    const bandVolToStep = (vol) => fastVolToStep(
      vol,
      safeBandLogMin,
      bandInvSpan,
      safeGain,
      safeGamma,
      safeLowT,
      safeHighT,
      useLogScale,
    );

    const drawColumnObject = (col, x, w) => {
      if (useImageData) {
        if (Number.isFinite(plotH) && plotH > 0) {
          colStepBuf.fill(0);
          colBuf.fill(abgrLut[0]);
          rectCount++;
        }
      } else {
        drawBackground(x, w);
      }
      if (!col) {
        if (useImageData && Number.isFinite(plotH) && plotH > 0) {
          const px0 = Math.floor(x * dpr);
          const px1 = Math.max(px0 + 1, Math.ceil((x + w) * dpr));
          flushColBuf(px0, px1);
        }
        return;
      }

      const hasNearRange = !preferWide && Boolean(col.v && col.v.length && Number.isFinite(col.kb));
      const nearLowP = hasNearRange ? (col.kb | 0) * bucket : NaN;
      const nearHighP = hasNearRange ? ((col.kb | 0) + col.v.length) * bucket : NaN;
      const drawBandObj = (band, useMainScale = false) => {
        if (!band || !Number.isFinite(band.step) || !(band.step > 0)) return;
        const bandStep = band.step;
        const stepFn = useMainScale ? volToStep : bandVolToStep;
        const drawList = (list) => {
          if (!Array.isArray(list)) return;
          for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (!Array.isArray(entry) || entry.length < 2) continue;
            const fkb = entry[0] | 0;
            if (hasNearRange && (fkb + 1) * bandStep > nearLowP && fkb * bandStep < nearHighP) {
              continue;
            }
            const step = stepFn(entry[1]);
            if (step > 0) {
              drawRectY(getFarY((fkb + 1) * bandStep), getFarY(fkb * bandStep), step, x, w);
            }
          }
        };
        drawList(band.bids);
        drawList(band.asks);
      };

      if (preferWide && col.wide) {
        drawBandObj(col.wide, true);
      } else if (preferWide) {
        drawBandObj(col.far, true);
      } else {
        drawBandObj(col.far, false);
        if (canDrawWideBand(col.wide, visPriceSpan)) {
          drawBandObj(col.wide, false);
        }
        const v = col.v;
        if (v && v.length) {
          const kb = col.kb | 0;
          let yLow = getNearY(kb);
          for (let i = 0; i < v.length; i++) {
            const yHigh = getNearY(kb + i + 1);
            const step = volToStep(v[i]);
            if (step > 0) {
              drawRectY(yHigh, yLow, step, x, w);
            }
            yLow = yHigh;
          }
        }
      }

      if (useImageData && Number.isFinite(plotH) && plotH > 0) {
        const px0 = Math.floor(x * dpr);
        const px1 = Math.max(px0 + 1, Math.ceil((x + w) * dpr));
        flushColBuf(px0, px1);
      }
    };

    const drawSingleColumn = (ci, x, w) => {
      drawColumnObject(cols[ci], x, w);
    };

    const drawMergedRange = (cStart, cEnd, x, w) => {
      if (useImageData) {
        if (Number.isFinite(plotH) && plotH > 0) {
          colStepBuf.fill(0);
          colBuf.fill(abgrLut[0]);
          rectCount++;
        }
      } else {
        drawBackground(x, w);
      }

      let minKb = Infinity;
      let maxKbEnd = -Infinity;
      let hasFar = false;
      for (let ci = cStart; ci < cEnd; ci++) {
        const col = cols[ci];
        if (!col) continue;
        const v = col.v;
        if (v && v.length) {
          const kb = col.kb | 0;
          if (kb < minKb) minKb = kb;
          const kbEnd = kb + v.length;
          if (kbEnd > maxKbEnd) maxKbEnd = kbEnd;
        }
        if ((col.far && Number.isFinite(col.far.step) && col.far.step > 0)
          || (col.wide && Number.isFinite(col.wide.step) && col.wide.step > 0)) {
          hasFar = true;
        }
      }

      const spanKb = maxKbEnd > minKb ? maxKbEnd - minKb : 0;
      if (spanKb > 0 && spanKb <= 4096 && !hasFar) {
        if (nearFlatBuf.length < spanKb) {
          nearFlatBuf = new Float32Array(spanKb);
        }
        nearFlatBuf.fill(0, 0, spanKb);
        for (let ci = cStart; ci < cEnd; ci++) {
          const col = cols[ci];
          const v = col && col.v;
          if (!v || !v.length) continue;
          const off = (col.kb | 0) - minKb;
          for (let i = 0; i < v.length; i++) {
            const vol = v[i];
            if (vol > nearFlatBuf[off + i]) {
              nearFlatBuf[off + i] = vol;
            }
          }
        }
        let yLow = getNearY(minKb);
        for (let i = 0; i < spanKb; i++) {
          const yHigh = getNearY(minKb + i + 1);
          const vol = nearFlatBuf[i];
          if (vol > 0) {
            const step = volToStep(vol);
            if (step > 0) {
              drawRectY(yHigh, yLow, step, x, w);
            }
          }
          yLow = yHigh;
        }
      } else {
        mergeColumnRangeInto(cols, cStart, cEnd, nearScratch, farScratch, { preferWide, bucket, visPriceSpan });
        for (const item of farScratch.values()) {
          const step = preferWide ? volToStep(item.qty) : bandVolToStep(item.qty);
          if (step > 0) {
            drawRectY(getFarY((item.fkb + 1) * item.step), getFarY(item.fkb * item.step), step, x, w);
          }
        }
        for (const [k, vol] of nearScratch) {
          const step = volToStep(vol);
          if (step > 0) {
            drawRectY(getNearY(k + 1), getNearY(k), step, x, w);
          }
        }
      }

      if (useImageData && Number.isFinite(plotH) && plotH > 0) {
        const px0 = Math.floor(x * dpr);
        const px1 = Math.max(px0 + 1, Math.ceil((x + w) * dpr));
        flushColBuf(px0, px1);
      }
    };

    const firstColObserved = minColIdx < cols.length ? cols[minColIdx].observed : Infinity;
    let lastNonEmptyColIdx = -1;
    const findPrevNonEmpty = (beforeIdx) => {
      for (let ci = beforeIdx - 1; ci >= minColIdx; ci--) {
        if (isNonEmptyColumn(cols[ci])) return ci;
      }
      return -1;
    };

    if (barSpacing < 1.5) {
      let curPx = -1;
      let curXLeft = 0;
      let curXRight = 0;
      let curCStart = -1;
      let curCEnd = -1;
      let curCarryIdx = -1;
      let curHasBg = false;

      const flushPixelGroup = () => {
        if (curPx < 0) return;
        const x = useImageData ? curPx : curXLeft;
        const w = useImageData ? 1 : Math.max(1, curXRight - curXLeft);
        if (curCEnd > curCStart) {
          if (curCEnd - curCStart === 1) {
            drawSingleColumn(curCStart, x, w);
          } else {
            drawMergedRange(curCStart, curCEnd, x, w);
          }
        } else if (curHasBg) {
          if (curCarryIdx >= minColIdx) {
            drawSingleColumn(curCarryIdx, x, w);
          } else {
            drawBackground(x, w);
          }
        }
      };

      for (let bi = startIdx; bi <= endIdx; bi++) {
        const bar = bars[bi];
        if (!bar || !Number.isFinite(bar.time)) continue;
        const xCenter = timeScale.indexToX(bi);
        if (!Number.isFinite(xCenter)) continue;
        const xLeft = xCenter - barSpacing / 2;
        const xRight = xCenter + barSpacing / 2;
        if (xRight < 0 || xLeft > plotW) continue;

        const isLastBar = bi === bars.length - 1;
        const nextBarTime = !isLastBar && Number.isFinite(bars[bi + 1]?.time)
          ? bars[bi + 1].time
          : bar.time + defaultDurSec;
        if (nextBarTime <= bar.time) continue;

        const cStart = Math.max(minColIdx, lowerBoundObserved(cols, bar.time * 1000));
        const cEnd = Math.max(
          minColIdx,
          isLastBar ? cols.length : lowerBoundObserved(cols, nextBarTime * 1000),
        );
        if (lastNonEmptyColIdx < minColIdx && cStart > minColIdx) {
          lastNonEmptyColIdx = findPrevNonEmpty(cStart);
        }
        const count = cEnd - cStart;
        if (count > 0) {
          drawnColumns += count;
          for (let ci = cEnd - 1; ci >= cStart; ci--) {
            if (isNonEmptyColumn(cols[ci])) {
              lastNonEmptyColIdx = ci;
              break;
            }
          }
        }

        const px = Math.max(0, Math.floor(xLeft));
        const hasBg = bar.time * 1000 >= firstColObserved;

        if (px === curPx) {
          if (xRight > curXRight) curXRight = xRight;
          if (count > 0) {
            if (curCStart < 0 || cStart < curCStart) curCStart = cStart;
            if (cEnd > curCEnd) curCEnd = cEnd;
          }
          if (lastNonEmptyColIdx >= minColIdx) curCarryIdx = lastNonEmptyColIdx;
          if (hasBg) curHasBg = true;
        } else {
          flushPixelGroup();
          curPx = px;
          curXLeft = xLeft;
          curXRight = xRight;
          curCStart = count > 0 ? cStart : -1;
          curCEnd = count > 0 ? cEnd : -1;
          curCarryIdx = lastNonEmptyColIdx;
          curHasBg = hasBg;
        }
      }
      flushPixelGroup();
    } else {
      for (let bi = startIdx; bi <= endIdx; bi++) {
        const bar = bars[bi];
        if (!bar || !Number.isFinite(bar.time)) continue;
        const xCenter = timeScale.indexToX(bi);
        if (!Number.isFinite(xCenter)) continue;
        const xLeft = xCenter - barSpacing / 2;
        const xRight = xCenter + barSpacing / 2;
        if (xRight < 0 || xLeft > plotW) continue;

        const isLastBar = bi === bars.length - 1;
        const nextBarTime = !isLastBar && Number.isFinite(bars[bi + 1]?.time)
          ? bars[bi + 1].time
          : bar.time + defaultDurSec;
        if (nextBarTime <= bar.time) continue;

        const cStart = Math.max(minColIdx, lowerBoundObserved(cols, bar.time * 1000));
        const cEnd = Math.max(
          minColIdx,
          isLastBar ? cols.length : lowerBoundObserved(cols, nextBarTime * 1000),
        );
        if (lastNonEmptyColIdx < minColIdx && cStart > minColIdx) {
          lastNonEmptyColIdx = findPrevNonEmpty(cStart);
        }
        const count = cEnd - cStart;

        if (count <= 0) {
          if (bar.time * 1000 >= firstColObserved) {
            const w = Math.max(1, barSpacing);
            if (lastNonEmptyColIdx >= minColIdx) {
              drawSingleColumn(lastNonEmptyColIdx, xLeft, w);
            } else {
              drawBackground(xLeft, w);
            }
          }
          continue;
        }
        drawnColumns += count;

        if (barSpacing < 4 || count === 1) {
          const w = Math.max(1, barSpacing);
          if (count === 1) {
            drawSingleColumn(cStart, xLeft, w);
          } else {
            drawMergedRange(cStart, cEnd, xLeft, w);
          }
        } else {
          const maxBins = Math.max(1, Math.floor(barSpacing));
          if (count <= maxBins) {
            const subW = barSpacing / count;
            for (let j = 0; j < count; j++) {
              drawSingleColumn(cStart + j, xLeft + j * subW, subW);
            }
          } else {
            const subW = barSpacing / maxBins;
            for (let b = 0; b < maxBins; b++) {
              const s0 = cStart + Math.floor((b * count) / maxBins);
              const s1 = cStart + Math.floor(((b + 1) * count) / maxBins);
              const sx = xLeft + b * subW;
              if (s1 <= s0) {
                const carryIdx = s0 > minColIdx ? s0 - 1 : lastNonEmptyColIdx;
                if (carryIdx >= minColIdx) {
                  drawSingleColumn(carryIdx, sx, subW);
                } else {
                  drawBackground(sx, subW);
                }
                continue;
              }
              if (s1 - s0 === 1) {
                drawSingleColumn(s0, sx, subW);
              } else {
                drawMergedRange(s0, s1, sx, subW);
              }
            }
          }
        }

        for (let ci = cEnd - 1; ci >= cStart; ci--) {
          if (isNonEmptyColumn(cols[ci])) {
            lastNonEmptyColIdx = ci;
            break;
          }
        }
      }
    }

    // Extend latest resting orderbook depth across right margin up to the COB ladder
    const effRightEdge = Number.isFinite(rightEdge) ? rightEdge : plotW;
    if (endIdx === bars.length - 1 && Number.isFinite(effRightEdge)) {
      const lastBarCenter = timeScale.indexToX(endIdx);
      const lastBarRight = Number.isFinite(lastBarCenter) ? lastBarCenter + barSpacing / 2 : NaN;
      const liveCol = (lastNonEmptyColIdx >= minColIdx ? cols[lastNonEmptyColIdx] : null)
        || (cols.length > minColIdx && isNonEmptyColumn(cols[cols.length - 1]) ? cols[cols.length - 1] : null)
        || snapshotCol;
      if (liveCol && Number.isFinite(lastBarRight) && lastBarRight < effRightEdge - 0.5) {
        const extX = Math.max(0, lastBarRight);
        const extW = Math.min(MAX_RIGHT_EXTEND_PX, effRightEdge - extX);
        if (extW > 0.5) {
          drawColumnObject(liveCol, extX, extW);
        }
      }
    }

    if (useImageData) {
      targetCtx.putImageData(imgData, 0, 0);
    }

    return { rectCount, drawnColumns };
  }

  /**
   * Draw time- and price-aligned heatmap cells, trade bubbles, and orderbook ladder onto the chart pane.
   * @param {CanvasRenderingContext2D} ctx
   * @param {object} rc PrimitiveRenderContext
   */
  draw(ctx, rc) {
    const tStart = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();

    this._drawRectCount = 0;
    this._lastDrawColumns = 0;
    if (!ctx || !rc || (!(this._bucket > 0) && !(this._field && this._snapshot != null))) {
      this._lastDrawMs = 0;
      return;
    }

    const timeScale = rc.timeScale;
    const priceScale = rc.priceScale;
    const priceToYFn = priceScale
      ? (typeof priceScale.priceToY === 'function'
          ? (p) => priceScale.priceToY(p)
          : (typeof priceScale.priceToCoordinate === 'function'
              ? (p) => priceScale.priceToCoordinate(p)
              : null))
      : null;
    if (!timeScale || !priceScale || typeof timeScale.indexToX !== 'function' || !priceToYFn) {
      return;
    }

    const bars = typeof rc.bars === 'function' ? rc.bars() : null;
    if (!bars || bars.length === 0) return;

    const barSpacing = Number.isFinite(timeScale.barSpacing) && timeScale.barSpacing > 0
      ? timeScale.barSpacing
      : 6;
    let vis = typeof timeScale.visibleRange === 'function' ? timeScale.visibleRange() : null;
    let startIdx = vis && Number.isFinite(vis.from) ? Math.max(0, Math.floor(vis.from) - 1) : 0;
    let endIdx = vis && Number.isFinite(vis.to) ? Math.min(bars.length - 1, Math.ceil(vis.to) + 1) : bars.length - 1;
    if (endIdx < startIdx) return;

    const plotW = Number.isFinite(rc.plotWidth) && rc.plotWidth > 0 ? rc.plotWidth : Infinity;
    const plotH = Number.isFinite(rc.plotHeight) && rc.plotHeight > 0 ? rc.plotHeight : Infinity;
    const defaultDurSec = bars.length >= 2
      ? Math.max(1, bars[bars.length - 1].time - bars[bars.length - 2].time)
      : 60;

    const dprDraw = Number.isFinite(rc.dpr) && rc.dpr > 0 ? rc.dpr : 1;
    if (typeof ctx.save === 'function') ctx.save();
    if (dprDraw !== 1 && typeof ctx.scale === 'function') {
      const mat = typeof ctx.getTransform === 'function' ? ctx.getTransform() : null;
      const curScaleX = mat && Number.isFinite(mat.a) ? Math.abs(mat.a) : 1;
      if (Math.abs(curScaleX - 1) < 0.05) {
        ctx.scale(dprDraw, dprDraw);
      }
    }
    if (Number.isFinite(plotW) && Number.isFinite(plotH)
      && typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
      ctx.beginPath();
      ctx.rect(0, 0, plotW, plotH);
      ctx.clip();
    }

    const fpActive = this.isFootprintActive();

    // Pre-compute subpanel & compact COB ladder geometry so heatmap, bubbles, ladder, and CVD never overlap.
    // When footprint is active, its 6-row bottom table already shows Volume/Delta/CVD, so skip duplicate subpanel.
    let subpanelH = 0;
    if (
      !fpActive
      && this._settings.showSubpanel !== false
      && (this._settings.showVolume !== false || this._settings.showCvd !== false)
      && (this._bubbles.length > 0 || this._serverCvd.length > 0)
      && typeof ctx.drawImage === 'function'
      && Number.isFinite(plotW) && plotW > 0
      && Number.isFinite(plotH) && plotH >= 80
    ) {
      const aggMs = Number.isFinite(this._settings.bubbleAggMs) && this._settings.bubbleAggMs > 0
        ? this._settings.bubbleAggMs
        : 1000;
      const useServerCvd = this._serverCvd.length > 0;
      if (!this._subpanelCache || this._subpanelCache.aggMs !== aggMs || this._subpanelCache.useServerCvd !== useServerCvd) {
        this._subpanelCache = {
          aggMs,
          useServerCvd,
          series: useServerCvd
            ? buildSubpanelSeriesFromServerCvd(this._serverCvd)
            : buildSubpanelSeries(this._bubbles, aggMs),
        };
      }
      if (this._subpanelCache.series.length > 0) {
        subpanelH = Math.min(76, Math.max(48, Math.round(plotH * 0.14)));
      }
    }
    this._lastSubpanelHeight = subpanelH;
    const mainPlotH = subpanelH > 0 ? Math.max(1, plotH - subpanelH) : plotH;

    let svpBuckets;
    if (this._settings.showLadder && this._snapshot != null && this._settings.showSvp !== false && this._bubbles.length > 0) {
      const svpStep = this._settings.priceGroupMode !== 'auto'
        && Number.isFinite(this._settings.priceGroup) && this._settings.priceGroup > 0
        ? this._settings.priceGroup
        : (Number.isFinite(this._bucket) && this._bucket > 0 ? this._bucket : 0);
      if (!this._svpCache || this._svpCache.step !== svpStep) {
        const map = buildSvpMap(this._bubbles, svpStep);
        this._svpCache = {
          step: svpStep,
          map,
          buckets: svpMapToSortedBuckets(map),
          dirty: false,
        };
      } else if (this._svpCache.dirty) {
        this._svpCache.buckets = svpMapToSortedBuckets(this._svpCache.map);
        this._svpCache.dirty = false;
      }
      svpBuckets = this._svpCache.buckets;
    }
    const hasSvpData = Boolean(
      this._settings.showSvp !== false
      && Array.isArray(svpBuckets)
      && svpBuckets.length > 0,
    );

    const showLadderNow = Boolean(
      this._settings.showLadder
      && this._snapshot != null
      && Number.isFinite(plotW)
      && Number.isFinite(plotH),
    );
    let effectiveLadderCollapsed = this._ladderCollapsed;
    let ladderW = !showLadderNow
      ? 0
      : effectiveLadderCollapsed
        ? 20
        : hasSvpData
          ? (fpActive
              ? Math.min(96, Math.max(82, Math.round(plotW * 0.08)))
              : Math.min(112, Math.max(92, Math.round(plotW * 0.095))))
          : (fpActive
              ? Math.min(54, Math.max(46, Math.round(plotW * 0.048)))
              : Math.min(62, Math.max(52, Math.round(plotW * 0.055))));

    const atLiveEdge = endIdx >= bars.length - 1;
    const marginSync = this._syncRightMargin(timeScale, barSpacing, ladderW, { atLiveEdge, footprintActive: fpActive });
    if (marginSync && marginSync.changed && typeof timeScale.visibleRange === 'function') {
      vis = timeScale.visibleRange();
      startIdx = vis && Number.isFinite(vis.from) ? Math.max(0, Math.floor(vis.from) - 1) : 0;
      endIdx = vis && Number.isFinite(vis.to) ? Math.min(bars.length - 1, Math.ceil(vis.to) + 1) : bars.length - 1;
    }
    if (marginSync && marginSync.autoCollapseLadder && showLadderNow && !effectiveLadderCollapsed) {
      effectiveLadderCollapsed = true;
      ladderW = 20;
    }
    // 하단 보조 패널은 호가 사다리(오른쪽 여백 6px 포함)와 겹치지 않게 비운다. 히트맵 본체 폭은 그대로 둔다.
    const ladderRightInset = showLadderNow ? 6 : 0;
    const ladderReservedW = showLadderNow ? (ladderW + ladderRightInset) : 0;
    const heatmapRightEdge = Number.isFinite(plotW) ? Math.max(0, plotW - ladderW) : Infinity;

    const cols = this._columns;
    this._fieldStats = this._field && this._settings.showHeatmap !== false ? this._fieldStats : null;
    const displayPeriod = this._settings.displayPeriodMin;
    const fieldDrawn = this._field
      && this._settings.showHeatmap !== false
      && typeof ctx.drawImage === 'function'
      && Number.isFinite(heatmapRightEdge)
      && Number.isFinite(mainPlotH)
      && this._drawField(ctx, {
        bars, startIdx, endIdx, timeScale, priceScale, priceToYFn, barSpacing, defaultDurSec,
        mainPlotH,
        rightEdge: heatmapRightEdge,
        dpr: dprDraw,
        minColIdx: cols.length > 0 && Number.isFinite(displayPeriod) && displayPeriod > 0
          ? lowerBoundObserved(cols, cols[cols.length - 1].observed - displayPeriod * 60_000)
          : 0,
      });
    const snapshotCol = cols.length === 0 && this._snapshot != null
      ? synthesizeSnapshotColumn(this._snapshot, this._bucket)
      : null;
    const samplePrices = [];
    let activeMinColIdx = 0;
    if (cols.length > 0 || snapshotCol) {
      const displayMin = this._settings.displayPeriodMin;
      const minColIdx = cols.length > 0 && Number.isFinite(displayMin) && displayMin > 0
        ? lowerBoundObserved(cols, cols[cols.length - 1].observed - displayMin * 60_000)
        : 0;
      activeMinColIdx = minColIdx;

      const visStartMs = bars[startIdx]?.time * 1000;
      const lastBar = bars[endIdx];
      const visEndMs = (endIdx === bars.length - 1
        ? Infinity
        : (bars[endIdx + 1]?.time ?? lastBar.time + defaultDurSec) * 1000);
      const visColStart = cols.length > 0
        ? Math.max(minColIdx, Number.isFinite(visStartMs) ? lowerBoundObserved(cols, visStartMs) : minColIdx)
        : 0;
      const visColEnd = cols.length > 0
        ? Math.max(minColIdx, Number.isFinite(visEndMs) ? lowerBoundObserved(cols, visEndMs) : cols.length)
        : 0;

      const scaleStart = visColEnd > visColStart ? visColStart : minColIdx;
      const scaleEnd = cols.length > 0
        ? (visColEnd > visColStart ? visColEnd - 1 : cols.length - 1)
        : -1;

      const sampleCol = cols[scaleStart] || cols[minColIdx] || cols[0] || snapshotCol;
      if (sampleCol) {
        if (Number.isFinite(sampleCol.kb)) {
          samplePrices.push(sampleCol.kb * this._bucket);
          const len = sampleCol.v?.length || 1;
          samplePrices.push((sampleCol.kb + len) * this._bucket);
        } else if (Number.isFinite(sampleCol.mid)) {
          samplePrices.push(sampleCol.mid, sampleCol.mid + this._bucket);
        }
      }

      const [visPMinPre, visPMaxPre] = resolveVisiblePriceRange(priceScale, priceToYFn, plotH, samplePrices);
      const visPriceSpan = Number.isFinite(visPMinPre) && Number.isFinite(visPMaxPre) && visPMaxPre > visPMinPre
        ? (visPMaxPre - visPMinPre)
        : NaN;
      const probeCol = cols.length > 0 ? (cols[Math.min(cols.length - 1, Math.max(0, scaleEnd))] || cols[cols.length - 1]) : snapshotCol;
      const preferWide = shouldPreferWideBand(probeCol, this._bucket, visPriceSpan);

      if (!fieldDrawn && this._settings.showHeatmap !== false && (scaleEnd >= scaleStart || snapshotCol)) {
        let logMax;
        let logMin;
        let bandLogMax;
        let bandLogMin;
        const useLogScale = this._settings.logScale !== false;
        const scaleCache = this._scaleCache;
        const visSpanBucket = Number.isFinite(visPriceSpan) ? Math.round(visPriceSpan) : -1;
        if (
          cols.length > 0
          && scaleCache
          && scaleCache.dataVersion === this._dataVersion
          && scaleCache.startIdx === scaleStart
          && scaleCache.endIdx === scaleEnd
          && scaleCache.logScale === useLogScale
          && scaleCache.preferWide === preferWide
          && scaleCache.visSpanBucket === visSpanBucket
        ) {
          logMax = scaleCache.logMax;
          logMin = scaleCache.logMin;
          bandLogMax = scaleCache.bandLogMax;
          bandLogMin = scaleCache.bandLogMin;
        } else {
          const sampled = [];
          const bandSampled = [];
          const pushBandVols = (band, target, hasNear, nearLowP, nearHighP) => {
            if (!band || !(band.step > 0)) return;
            const bandStep = band.step;
            const scan = (list) => {
              if (!Array.isArray(list)) return;
              for (let fi = 0; fi < list.length; fi++) {
                const entry = list[fi];
                if (!Array.isArray(entry) || entry.length < 2) continue;
                const fkb = entry[0] | 0;
                const q = entry[1];
                if (!(q > 0)) continue;
                if (hasNear && (fkb + 1) * bandStep > nearLowP && fkb * bandStep < nearHighP) {
                  continue;
                }
                target.push(q);
              }
            };
            scan(band.bids);
            scan(band.asks);
          };
          if (cols.length > 0 && scaleEnd >= scaleStart) {
            const colSpan = scaleEnd - scaleStart + 1;
            const step = colSpan > 128 ? Math.ceil(colSpan / 128) : 1;
            for (let ci = scaleStart; ci <= scaleEnd; ci += step) {
              const c = cols[ci];
              if (!c) continue;
              if (preferWide && c.wide) {
                const vols = [];
                pushBandVols(c.wide, vols, false, NaN, NaN);
                sampled.push(vols);
              } else if (preferWide && c.far) {
                const vols = [];
                pushBandVols(c.far, vols, false, NaN, NaN);
                sampled.push(vols);
              } else {
                const hasNear = Boolean(c.v && c.v.length && Number.isFinite(c.kb));
                if (hasNear) {
                  sampled.push(c);
                }
                const nearLowP = hasNear ? (c.kb | 0) * this._bucket : NaN;
                const nearHighP = hasNear ? ((c.kb | 0) + c.v.length) * this._bucket : NaN;
                const bVols = [];
                pushBandVols(c.far, bVols, hasNear, nearLowP, nearHighP);
                if (canDrawWideBand(c.wide, visPriceSpan)) {
                  pushBandVols(c.wide, bVols, hasNear, nearLowP, nearHighP);
                }
                if (bVols.length > 0) {
                  bandSampled.push(bVols);
                  if (!hasNear) sampled.push(bVols);
                }
              }
            }
          } else if (snapshotCol) {
            sampled.push(snapshotCol);
          }
          const scaleRange = computeVisibleScaleRange(sampled, {
            startIdx: 0,
            endIdx: Math.max(0, sampled.length - 1),
            lowPercentile: 0.22,
            percentile: 0.992,
            peakPercentile: 0.998,
            prevScale: this._scaleState,
            smoothing: 0.25,
            logScale: useLogScale,
          });
          this._scaleState = scaleRange.count > 0 ? scaleRange : this._scaleState;
          logMin = scaleRange.low;
          logMax = scaleRange.high;
          if (!preferWide && bandSampled.length > 0) {
            const bandScale = computeVisibleScaleRange(bandSampled, {
              startIdx: 0,
              endIdx: Math.max(0, bandSampled.length - 1),
              lowPercentile: 0.22,
              percentile: 0.992,
              peakPercentile: 0.998,
              logScale: useLogScale,
            });
            const avgBandEntries = bandScale.count / Math.max(1, bandSampled.length);
            const bandRange = bandScale.high - bandScale.low;
            if (avgBandEntries >= 8 && bandRange > 0.25) {
              bandLogMin = bandScale.low;
              bandLogMax = bandScale.low + bandRange * 1.07;
            } else {
              bandLogMin = logMin;
              bandLogMax = logMax;
            }
          } else {
            bandLogMin = logMin;
            bandLogMax = logMax;
          }
          if (cols.length > 0) {
            this._scaleCache = {
              dataVersion: this._dataVersion,
              startIdx: scaleStart,
              endIdx: scaleEnd,
              logScale: useLogScale,
              preferWide,
              visSpanBucket,
              logMin,
              logMax,
              bandLogMin,
              bandLogMax,
            };
          }
        }
        this._logMin = logMin;
        this._logMax = logMax;

        const dpr = Number.isFinite(rc.dpr) && rc.dpr > 0 ? rc.dpr : 1;
        const canUseBitmapCache = typeof ctx.drawImage === 'function'
          && Number.isFinite(plotW) && plotW > 0
          && Number.isFinite(plotH) && plotH > 0;

        let renderedViaGl = false;
        this._lastRenderedViaGl = false;
        if (
          !preferWide
          && cols.length > 0
          && this._glAdapter
          && typeof this._glAdapter.isAvailable === 'function'
          && this._glAdapter.isAvailable()
          && canUseBitmapCache
          && visColEnd > visColStart
        ) {
          const [glYMin, glYMax] = resolveVisiblePriceRange(priceScale, priceToYFn, plotH, samplePrices);
          const glTimeToX = createTimeToX(bars, timeScale, barSpacing, defaultDurSec);
          const visCount = visColEnd - visColStart;
          const xColFirst = glTimeToX(cols[visColStart].observed);
          const xColLast = glTimeToX(cols[visColEnd - 1].observed);
          const xSpan = xColLast - xColFirst;

          // Only use linear WebGL column projection when columns span a wide, evenly spaced window;
          // short live captures (2-3 bars) or heavily compressed windows use exact Canvas2D max-pooling + right-margin bands.
          const colsPerPx = xSpan > 0 ? (visCount - 1) / xSpan : Infinity;
          let glAligned = Number.isFinite(xColFirst)
            && Number.isFinite(xColLast)
            && visCount >= 2
            && xSpan >= 24
            && colsPerPx <= 8;
          if (glAligned && visCount >= 4) {
            const midIdx = visColStart + (visCount >> 1);
            const xMidActual = glTimeToX(cols[midIdx].observed);
            const xMidLinear = xColFirst + (xSpan * (midIdx - visColStart)) / (visCount - 1);
            if (!Number.isFinite(xMidActual) || Math.abs(xMidActual - xMidLinear) > Math.max(barSpacing * 1.5, 16)) {
              glAligned = false;
            }
          }

          if (glAligned) {
            const colOffset = visColStart + (0 - xColFirst) * colsPerPx;
            const colScale = plotW * colsPerPx;
            const clipL = glTimeToX(cols[minColIdx].observed);
            const clipR = Math.min(heatmapRightEdge, glTimeToX(cols[cols.length - 1].observed) + barSpacing);
            const canClipGl = Number.isFinite(clipL) && Number.isFinite(clipR) && clipR > clipL
              && typeof ctx.save === 'function' && typeof ctx.restore === 'function'
              && typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function'
              && typeof ctx.clip === 'function';
            if (canClipGl) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(Math.max(0, clipL), 0, Math.max(0, Math.min(heatmapRightEdge, clipR) - Math.max(0, clipL)), mainPlotH);
              ctx.clip();
            }
            renderedViaGl = this._glAdapter.render(ctx, rc, {
              columns: cols,
              bucket: this._bucket,
              startIdx: visColStart,
              endIdx: Math.max(visColStart, visColEnd - 1),
              colOffset,
              colScale,
              barSpacing,
              yPriceMin: glYMin,
              yPriceMax: glYMax,
              settings: this._settings,
              logMax,
              logMin,
              dataVersion: this._dataVersion,
              overlayAlpha: Math.min(0.76, this._alpha),
            });
            if (canClipGl) ctx.restore();
            this._lastRenderedViaGl = Boolean(renderedViaGl);
            if (renderedViaGl) {
              this._lastDrawColumns = Math.max(0, visColEnd - visColStart);
              this._drawRectCount = Math.max(1, this._lastDrawColumns);
              // Extend live resting depth into right margin when WebGL stops at the last bar
              if (endIdx === bars.length - 1 && Number.isFinite(heatmapRightEdge)) {
                const lastBarRight = timeScale.indexToX(endIdx) + barSpacing / 2;
                const liveCol = cols[cols.length - 1];
                if (liveCol && Number.isFinite(lastBarRight) && lastBarRight < heatmapRightEdge - 0.5) {
                  const cappedRightEdge = Math.min(heatmapRightEdge, lastBarRight + MAX_RIGHT_EXTEND_PX);
                  this._renderRaster(ctx, {
                    bars: [bars[endIdx]],
                    startIdx: 0,
                    endIdx: 0,
                    timeScale: {
                      barSpacing: 0,
                      indexToX: () => lastBarRight,
                    },
                    priceToYFn,
                    barSpacing: 0,
                    plotW: heatmapRightEdge,
                    plotH: mainPlotH,
                    defaultDurSec,
                    logMax,
                    logMin,
                    bandLogMin,
                    bandLogMax,
                    visPriceSpan,
                    minColIdx: cols.length - 1,
                    rightEdge: cappedRightEdge,
                    snapshotCol: liveCol,
                    preferWide,
                  });
                }
              }
            }
          }
        }

        let renderedViaCache = renderedViaGl;
        if (!renderedViaGl && canUseBitmapCache) {
          const xRef = timeScale.indexToX(startIdx);
          const pRef0 = samplePrices[0] ?? 0;
          const pRef1 = samplePrices[samplePrices.length - 1] ?? 100;
          const yRef0 = priceToYFn(pRef0);
          const yRef1 = priceToYFn(pRef1);
          const cacheKey = `${this._dataVersion}|${plotW}|${plotH}|${mainPlotH}|${ladderW}|${dpr}|${startIdx}|${endIdx}|${defaultDurSec}|${bars[startIdx]?.time ?? ''}|${bars[endIdx]?.time ?? ''}|${barSpacing}|${xRef}|${yRef0}|${yRef1}|${logMin}|${logMax}|${bandLogMin}|${bandLogMax}|${visSpanBucket}|${minColIdx}|${snapshotCol ? 1 : 0}|${preferWide ? 1 : 0}`;

          if (this._bitmapCache && this._bitmapCache.key === cacheKey && this._bitmapCache.surface) {
            ctx.drawImage(this._bitmapCache.surface, 0, 0, plotW, plotH);
            this._drawRectCount = this._bitmapCache.rectCount;
            this._lastDrawColumns = this._bitmapCache.drawnColumns;
            renderedViaCache = true;
          } else {
            const targetW = Math.max(1, Math.round(plotW * dpr));
            const targetH = Math.max(1, Math.round(plotH * dpr));
            let surface = this._offscreenSurface;
            if (!surface || surface.width !== targetW || surface.height !== targetH) {
              surface = createOffscreenSurface(targetW, targetH);
              this._offscreenSurface = surface;
            }
            const offCtx = surface && typeof surface.getContext === 'function' ? surface.getContext('2d') : null;
            if (surface && offCtx) {
              if (typeof offCtx.setTransform === 'function') {
                offCtx.setTransform(1, 0, 0, 1, 0, 0);
              }
              if (typeof offCtx.clearRect === 'function') {
                offCtx.clearRect(0, 0, targetW, targetH);
              }
              if (dpr !== 1) {
                if (typeof offCtx.setTransform === 'function') {
                  offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
                } else if (typeof offCtx.scale === 'function') {
                  offCtx.scale(dpr, dpr);
                }
              }
              const { rectCount, drawnColumns } = this._renderRaster(offCtx, {
                bars,
                startIdx,
                endIdx,
                timeScale,
                priceToYFn,
                barSpacing,
                plotW,
                plotH,
                defaultDurSec,
                logMax,
                logMin,
                bandLogMin,
                bandLogMax,
                visPriceSpan,
                minColIdx,
                dpr,
                pixelW: targetW,
                pixelH: targetH,
                rightEdge: heatmapRightEdge,
                snapshotCol,
                preferWide,
              });
              this._bitmapCache = { key: cacheKey, surface, rectCount, drawnColumns };
              ctx.drawImage(surface, 0, 0, plotW, plotH);
              this._drawRectCount = rectCount;
              this._lastDrawColumns = drawnColumns;
              renderedViaCache = true;
            }
          }
        }

        if (!renderedViaCache) {
          const { rectCount, drawnColumns } = this._renderRaster(ctx, {
            bars,
            startIdx,
            endIdx,
            timeScale,
            priceToYFn,
            barSpacing,
            plotW,
            plotH,
            defaultDurSec,
            logMax,
            logMin,
            bandLogMin,
            bandLogMax,
            visPriceSpan,
            minColIdx,
            rightEdge: heatmapRightEdge,
            snapshotCol,
            preferWide,
          });
          this._drawRectCount = rectCount;
          this._lastDrawColumns = drawnColumns;
        }
      }
    }

    if (samplePrices.length === 0 && bars.length > 0) {
      const b0 = bars[startIdx] || bars[0];
      if (Number.isFinite(b0?.low) && Number.isFinite(b0?.high)) {
        samplePrices.push(b0.low, b0.high);
      }
    }
    const [yMin, yMax] = resolveVisiblePriceRange(priceScale, priceToYFn, plotH, samplePrices);
    this._yPriceMin = yMin;
    this._yPriceMax = yMax;

    const lastCol = cols.length > 0 ? cols[cols.length - 1] : null;
    const lastBar = bars[bars.length - 1];
    const midPrice = Number.isFinite(this._snapshot?.lastPrice)
      ? this._snapshot.lastPrice
      : Number.isFinite(lastCol?.mid)
        ? lastCol.mid
        : Number.isFinite(lastBar?.close)
          ? lastBar.close
          : undefined;

    let cachedTimeToX = null;
    const getTimeToX = () => {
      if (!cachedTimeToX) {
        cachedTimeToX = createTimeToX(bars, timeScale, barSpacing, defaultDurSec);
      }
      return cachedTimeToX;
    };

    // Draw "HH:MM부터 수집" boundary marker when visible left bars precede collected orderbook history
    if (
      this._settings.showHeatmap !== false
      && cols.length > activeMinColIdx
      && typeof ctx.fillText === 'function'
      && Number.isFinite(heatmapRightEdge)
      && Number.isFinite(mainPlotH)
    ) {
      const firstObsMs = cols[activeMinColIdx].observed;
      const firstColBarIdx = upperBoundBarTime(bars, firstObsMs / 1000);
      if (firstColBarIdx > startIdx) {
        const boundaryX = getTimeToX()(firstObsMs);
        if (Number.isFinite(boundaryX) && boundaryX >= 12 && boundaryX < heatmapRightEdge - 8) {
          const hhmm = formatCollectedHHMM(firstObsMs);
          if (hhmm) {
            const label = `${hhmm}부터 수집`;
            if (typeof ctx.save === 'function') ctx.save();
            if (
              typeof ctx.beginPath === 'function'
              && typeof ctx.moveTo === 'function'
              && typeof ctx.lineTo === 'function'
              && typeof ctx.stroke === 'function'
            ) {
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 4]);
              ctx.strokeStyle = 'rgba(148, 163, 184, 0.36)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(Math.round(boundaryX) + 0.5, 0);
              ctx.lineTo(Math.round(boundaryX) + 0.5, mainPlotH);
              ctx.stroke();
              if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
            }
            const pillW = Math.min(118, Math.max(82, label.length * 9 + 14));
            const pillH = 20;
            const pillX = Math.max(8, Math.min(heatmapRightEdge - pillW - 8, Math.round(boundaryX) - pillW - 6));
            const pillY = 8;
            ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
            ctx.fillRect(pillX, pillY, pillW, pillH);
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
            ctx.lineWidth = 1;
            if (typeof ctx.strokeRect === 'function') {
              ctx.strokeRect(pillX + 0.5, pillY + 0.5, pillW - 1, pillH - 1);
            }
            ctx.font = '11px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#cbd5e1';
            ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2);
            if (typeof ctx.restore === 'function') ctx.restore();
          }
        }
      }
    }


    if (this._settings.showBubbles && this._bubbles.length > 0) {
      const timeToX = getTimeToX();
      const bubbleScale = Number.isFinite(this._settings.bubbleScale) && this._settings.bubbleScale > 0
        ? this._settings.bubbleScale
        : 1.0;
      const durMs = defaultDurSec * 1000;
      const visibleStartMs = Number.isFinite(bars[startIdx]?.time)
        ? bars[startIdx].time * 1000 - durMs
        : undefined;
      const visibleEndMs = endIdx >= bars.length - 1
        ? undefined
        : (Number.isFinite(bars[endIdx]?.time) ? (bars[endIdx].time + defaultDurSec * 2) * 1000 : undefined);
      const nowMs = Date.now();
      if (
        !this._bubbleRefVolCache
        || (this._bubbleRefVolCache.version !== this._bubblesVersion && nowMs - this._bubbleRefVolCache.at >= 1000)
      ) {
        this._bubbleRefVolCache = {
          version: this._bubblesVersion,
          at: nowMs,
          value: computeBubbleRefVolume(this._bubbles),
        };
      }
      drawTradeBubbles(ctx, this._bubbles, {
        timeToX,
        priceToY: priceToYFn,
        plotWidth: Number.isFinite(heatmapRightEdge) ? heatmapRightEdge : undefined,
        plotHeight: Number.isFinite(mainPlotH) ? mainPlotH : undefined,
        barSpacing,
        minVolume: this._settings.bubbleMinVol,
        aggMs: this._settings.bubbleAggMs,
        opacity: fpActive
          ? Math.min(Number.isFinite(this._settings.bubbleOpacity) ? this._settings.bubbleOpacity : 0.36, 0.22)
          : this._settings.bubbleOpacity,
        maxRadius: fpActive
          ? Math.min(8, Math.max(4.5, barSpacing * 0.16)) * bubbleScale
          : Math.min(14, Math.max(7, barSpacing * 1.5)) * bubbleScale,
        maxRadiusCap: fpActive
          ? Math.min(6.5, Math.max(4, barSpacing * 0.14)) * Math.max(0.5, Math.min(1.35, bubbleScale))
          : Math.min(11, Math.max(5, barSpacing * 1.35)) * Math.max(0.5, Math.min(1.45, bubbleScale)),
        minRadius: (fpActive ? 2 : 2.5) * Math.min(1, bubbleScale),
        overlapRatio: fpActive ? 1.15 : undefined,
        showLatestLabel: fpActive ? false : undefined,
        refVolume: this._bubbleRefVolCache.value > 0 ? this._bubbleRefVolCache.value : undefined,
        visibleStartMs,
        visibleEndMs,
        footprintCoexist: fpActive,
        bubbleScale,
        palette: this._settings.palette,
        showSvp: hasSvpData,
        priceGroup: this._settings.priceGroup,
        rangePct: this._settings.rangePct,
        midPrice,
      });
    }

    if (showLadderNow) {
      const ladderPriceGroup = this._settings.priceGroupMode === 'auto'
        ? 'auto'
        : this._settings.priceGroup;
      drawOrderbookLadder(ctx, this._snapshot, {
        priceToY: priceToYFn,
        plotWidth: plotW,
        plotHeight: mainPlotH,
        ladderWidth: ladderW,
        lastPrice: midPrice,
        midPrice,
        palette: this._settings.palette,
        showHeader: true,
        showSvp: hasSvpData,
        svpBuckets,
        priceGroup: ladderPriceGroup,
        rangePct: this._settings.rangePct,
        bubbleScale: this._settings.bubbleScale,
        compact: true,
        collapsed: effectiveLadderCollapsed,
        topInset: 28,
        bottomInset: LADDER_SCALE_BUTTONS_PX + Math.max(
          0,
          (Number(this._getBottomReservePx?.()) || 0) - (subpanelH > 0 ? subpanelH : 0),
        ),
        rightInset: 6,
        showLastPriceBadge: true,
        priceLineY: Number.isFinite(lastBar?.close) ? priceToYFn(lastBar.close) : undefined,
      });
    }

    if (subpanelH > 0) {
      const dpr = Number.isFinite(rc.dpr) && rc.dpr > 0 ? rc.dpr : 1;
      const targetW = Math.max(1, Math.round(plotW * dpr));
      const targetH = Math.max(1, Math.round(subpanelH * dpr));
      let subSurface = this._subpanelSurface;
      if (!subSurface || subSurface.width !== targetW || subSurface.height !== targetH) {
        subSurface = createOffscreenSurface(targetW, targetH);
        this._subpanelSurface = subSurface;
      }
      const subCtx = subSurface && typeof subSurface.getContext === 'function'
        ? subSurface.getContext('2d')
        : null;
      if (subSurface && subCtx) {
        if (typeof subCtx.setTransform === 'function') {
          subCtx.setTransform(1, 0, 0, 1, 0, 0);
        }
        if (typeof subCtx.clearRect === 'function') {
          subCtx.clearRect(0, 0, targetW, targetH);
        }
        if (dpr !== 1) {
          if (typeof subCtx.setTransform === 'function') {
            subCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          } else if (typeof subCtx.scale === 'function') {
            subCtx.scale(dpr, dpr);
          }
        }
        drawVolumeCvdSubpanel(subCtx, this._subpanelCache.series, {
          timeToX: getTimeToX(),
          x: 0,
          y: 0,
          width: plotW,
          height: subpanelH,
          rightReservedWidth: ladderReservedW,
          reserveGaugeSpace: true,
          stepLine: true,
          splitLayout: true,
          showBorder: true,
          showAxis: true,
          showLegend: true,
          showVolume: this._settings.showVolume !== false,
          showCvd: this._settings.showCvd !== false,
          showGauge: this._settings.showCvd !== false,
          displayPeriodMin: this._settings.displayPeriodMin,
        });
        ctx.drawImage(subSurface, 0, plotH - subpanelH, plotW, subpanelH);
      }
    }

    const tEnd = typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
    this._lastDrawMs = Math.max(0, tEnd - tStart);

    if (typeof ctx.restore === 'function') ctx.restore();
  }
}

/**
 * Convenience controller factory wrapping a LiquidityHeatmapPrimitive instance.
 * @param {object} [options]
 */
export function createLiquidityHeatmapController(options = {}) {
  const primitive = new LiquidityHeatmapPrimitive(options);
  return {
    primitive,
    setHistory: (columns, bucket, extra) => primitive.setHistory(columns, bucket, extra),
    mergeHistory: (columns, bucket, extra) => primitive.mergeHistory(columns, bucket, extra),
    pushColumn: (column, bucket) => primitive.pushColumn(column, bucket),
    setBubbles: (bubbles) => primitive.setBubbles(bubbles),
    pushBubbles: (bubbles) => primitive.pushBubbles(bubbles),
    setCvd: (cvd) => primitive.setCvd(cvd),
    pushCvd: (cvd) => primitive.pushCvd(cvd),
    setSnapshot: (snapshot) => primitive.setSnapshot(snapshot),
    setEmptyReason: (reason) => primitive.setEmptyReason(reason),
    getSettings: () => primitive.getSettings(),
    setSettings: (patch) => primitive.setSettings(patch),
    clear: () => primitive.clear(),
    getColumnCount: () => primitive.getColumnCount(),
    getCollectedSince: () => primitive.getCollectedSince(),
    getDebugStats: () => primitive.getDebugStats(),
    getSubpanelHeight: () => primitive.getSubpanelHeight(),
    isLadderCollapsed: () => primitive.isLadderCollapsed(),
    setLadderCollapsed: (collapsed) => primitive.setLadderCollapsed(collapsed),
    isFootprintActive: () => primitive.isFootprintActive(),
    setFootprintActive: (active) => primitive.setFootprintActive(active),
    destroy: () => {
      primitive.clear();
      primitive.detached();
    },
  };
}
