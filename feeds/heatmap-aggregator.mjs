import { bestPrices, bookToColumn } from '../vendor/open-dom-heatmap/book.js';

const FAR_DISTANCE_RATIO = 0.05;
const BUCKET_EPS = 1e-9;
const DEFAULT_MAX_SECONDS = 7200;
const SEVERE_NEAR_GAP_RATIO = 0.01;
export const DEFAULT_MIN_HALF_RANGE_PCT = 0.02;

function* iterBookPairs(side) {
  if (!side) return;
  if (side instanceof Map) {
    for (const [p, q] of side) yield [Number(p), Number(q)];
    return;
  }
  if (Array.isArray(side)) {
    for (const entry of side) {
      if (entry) yield [Number(entry[0]), Number(entry[1])];
    }
    return;
  }
  for (const p in side) yield [Number(p), Number(side[p])];
}

function defaultPriceStep(price) {
  if (!(price > 0) || !Number.isFinite(price)) return 1;
  return 10 ** (Math.floor(Math.log10(price)) - 3);
}

function roundNumber(v) {
  return Number(Number(v).toPrecision(12));
}

/**
 * Snaps a raw positive price step upward to a clean human-readable grid step
 * (1, 2, 2.5, 5, 10 x 10^n) so price labels avoid IEEE-754 noise.
 */
export function snapNicePriceStep(rawStep) {
  if (!(rawStep > 0) || !Number.isFinite(rawStep)) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const pow = 10 ** exp;
  const frac = rawStep / pow;
  let nice;
  if (frac <= 1 + BUCKET_EPS) nice = 1;
  else if (frac <= 2 + BUCKET_EPS) nice = 2;
  else if (frac <= 2.5 + BUCKET_EPS) nice = 2.5;
  else if (frac <= 5 + BUCKET_EPS) nice = 5;
  else nice = 10;
  return roundNumber(nice * pow);
}

/**
 * Resolves a heatmap price bucket that guarantees near-mid columns cover
 * at least ±`minHalfRangePct` (default ±2%) around `mid` with `nearLevels` rows
 * per side, while never becoming finer than `rawBucket` when supplied.
 *
 * @param {number} mid
 * @param {number} [rawBucket]
 * @param {object} [options]
 * @param {number} [options.minHalfRangePct=0.02]
 * @param {number} [options.nearLevels=140]
 * @returns {number}
 */
export function resolveHeatmapBucket(
  mid,
  rawBucket,
  { minHalfRangePct = DEFAULT_MIN_HALF_RANGE_PCT, nearLevels = 140 } = {},
) {
  const base = Number(rawBucket) > 0 && Number.isFinite(Number(rawBucket))
    ? Number(rawBucket)
    : defaultPriceStep(mid);
  if (!(mid > 0) || !Number.isFinite(mid)) return roundNumber(base);
  const ratio = Number(minHalfRangePct);
  const rows = Number(nearLevels) > 0 && Number.isFinite(Number(nearLevels))
    ? Math.floor(Number(nearLevels))
    : 140;
  if (!(ratio > 0) || !Number.isFinite(ratio)) return roundNumber(base);

  const requiredStep = (mid * ratio) / rows;
  if (base >= requiredStep * (1 - BUCKET_EPS)) {
    return roundNumber(base);
  }
  const snapped = snapNicePriceStep(requiredStep);
  return roundNumber(Math.max(base, snapped));
}

export function normalizeTradeSide(side) {
  if (typeof side !== 'string') return null;
  const s = side.trim().toLowerCase();
  if (s === 'buy' || s === 'ask' || s === 'b') return 'buy';
  if (s === 'sell' || s === 'bid' || s === 's') return 'sell';
  return null;
}

/**
 * Builds a Bookmap-style wide depth column combining near-mid heatmap buckets
 * (via `bookToColumn`) and coarse far-depth summaries beyond near-mid / ±5%.
 *
 * @param {object} params
 * @param {Map|Array|Object} params.bids
 * @param {Map|Array|Object} params.asks
 * @param {number} [params.t] Observation timestamp in ms
 * @param {number} [params.seq=0] Column sequence number
 * @param {number} [params.bucket] Near-mid bucket price step
 * @param {number} [params.nearLevels=100] Number of buckets above and below mid
 * @param {number} [params.farStepMult=20] Multiplier on `bucket` for far-depth step
 * @param {number} [params.farDistanceRatio=0.05] Minimum relative distance from mid for far-depth buckets
 * @param {number} [params.maxDistanceRatio=Infinity] Maximum relative distance from mid for far-depth buckets
 * @param {boolean} [params.coverNearGap] When true, extends far-depth boundary inward to eliminate gaps between near and far
 * @param {number} [params.minHalfRangePct=0] When > 0, widens `bucket` via `resolveHeatmapBucket` so near covers at least ±minHalfRangePct
 * @param {boolean} [params.autoWide=false] Convenience preset: ±2% near grid + gapless ±10% far depth
 * @param {object|null} [params.far=null] Optional precomputed far summary
 * @returns {{ observed: number, seq: number, kb: number, v: Float32Array|null, mid: number, bucket?: number, bestBid?: number, bestAsk?: number, far: { step: number, bids: Array<[number, number]>, asks: Array<[number, number]> }|null }}
 */
export function buildWideDepthColumn({
  bids,
  asks,
  t,
  seq = 0,
  bucket,
  nearLevels,
  farStepMult,
  farDistanceRatio,
  maxDistanceRatio = Infinity,
  coverNearGap,
  minHalfRangePct,
  autoWide = false,
  far: precomputedFar = null,
  farBidMaxOverride = null,
  farAskMinOverride = null,
} = {}) {
  const observed = Number.isFinite(t) ? t : Date.now();
  const resolvedNearLevels = Number(nearLevels) > 0 && Number.isFinite(Number(nearLevels))
    ? Math.floor(Number(nearLevels))
    : (autoWide ? 140 : 100);
  const resolvedMinHalfRangePct = Number.isFinite(Number(minHalfRangePct)) && Number(minHalfRangePct) > 0
    ? Number(minHalfRangePct)
    : (autoWide ? DEFAULT_MIN_HALF_RANGE_PCT : 0);
  const resolvedFarStepMult = Number(farStepMult) > 0
    ? Number(farStepMult)
    : (autoWide ? 5 : 20);
  const resolvedFarDistanceRatio = farDistanceRatio !== undefined
    ? farDistanceRatio
    : (autoWide ? DEFAULT_MIN_HALF_RANGE_PCT : FAR_DISTANCE_RATIO);
  const resolvedMaxDistanceRatio = autoWide && maxDistanceRatio === Infinity
    ? 0.10
    : maxDistanceRatio;

  const { bid, ask } = bestPrices(bids, asks);
  const rawMid = (bid + ask) / 2;
  const baseBucket = Number(bucket) > 0
    ? Number(bucket)
    : defaultPriceStep(rawMid);
  const resolvedBucket = resolvedMinHalfRangePct > 0
    ? resolveHeatmapBucket(rawMid, baseBucket, {
        minHalfRangePct: resolvedMinHalfRangePct,
        nearLevels: resolvedNearLevels,
      })
    : baseBucket;

  const col = bookToColumn(bids, asks, {
    seq,
    bucket: resolvedBucket,
    rows: resolvedNearLevels,
  });

  if (!(col.mid > 0) || !col.v) {
    return {
      observed,
      seq: col.seq,
      kb: 0,
      v: null,
      mid: NaN,
      far: null,
    };
  }

  const step = roundNumber(resolvedBucket * resolvedFarStepMult);
  const farRatio = Number.isFinite(Number(resolvedFarDistanceRatio)) && Number(resolvedFarDistanceRatio) >= 0
    ? Number(resolvedFarDistanceRatio)
    : FAR_DISTANCE_RATIO;
  const rawMaxRatio = Number(resolvedMaxDistanceRatio);
  const maxRatio = resolvedMaxDistanceRatio === Infinity
    ? Infinity
    : (Number.isFinite(rawMaxRatio) && rawMaxRatio > 0 ? rawMaxRatio : Infinity);

  const nearHalfSpanRatio = (resolvedNearLevels * resolvedBucket) / col.mid;
  const effectiveCoverNearGap = coverNearGap === true
    || autoWide
    || (coverNearGap === undefined && nearHalfSpanRatio < SEVERE_NEAR_GAP_RATIO);

  let farBidMax = col.mid * (1 - farRatio) * (1 + BUCKET_EPS);
  let farAskMin = col.mid * (1 + farRatio) * (1 - BUCKET_EPS);
  const useExactNearBoundary = Boolean(effectiveCoverNearGap && col.v && farBidMaxOverride == null && farAskMinOverride == null);
  const nearKLo = col.kb;
  const nearKHiExcl = col.kb + col.v.length;
  if (Number.isFinite(farBidMaxOverride) && farBidMaxOverride > 0) {
    farBidMax = farBidMaxOverride;
  } else if (effectiveCoverNearGap && col.v) {
    const nearLow = col.kb * resolvedBucket;
    if (nearLow > farBidMax) farBidMax = nearLow * (1 + BUCKET_EPS);
  }
  if (Number.isFinite(farAskMinOverride) && farAskMinOverride > 0) {
    farAskMin = farAskMinOverride;
  } else if (effectiveCoverNearGap && col.v) {
    const nearHigh = (col.kb + col.v.length) * resolvedBucket;
    if (nearHigh < farAskMin) farAskMin = nearHigh * (1 - BUCKET_EPS);
  }
  const farBidMin = Number.isFinite(maxRatio)
    ? Math.max(0, col.mid * (1 - maxRatio) * (1 - BUCKET_EPS))
    : 0;
  const farAskMax = Number.isFinite(maxRatio)
    ? col.mid * (1 + maxRatio) * (1 + BUCKET_EPS)
    : Infinity;

  const farBidsMap = new Map();
  for (const [p, q] of iterBookPairs(bids)) {
    if (!(q > 0) || !(p > 0) || p < farBidMin) continue;
    if (useExactNearBoundary) {
      const nearIdx = Math.floor(p / resolvedBucket + BUCKET_EPS);
      if (nearIdx >= nearKLo) continue;
    } else if (p > farBidMax) {
      continue;
    }
    const kb = Math.floor(p / step + BUCKET_EPS);
    farBidsMap.set(kb, (farBidsMap.get(kb) ?? 0) + q);
  }

  const farAsksMap = new Map();
  for (const [p, q] of iterBookPairs(asks)) {
    if (!(q > 0) || !(p > 0) || p > farAskMax) continue;
    if (useExactNearBoundary) {
      const nearIdx = Math.ceil(p / resolvedBucket - BUCKET_EPS);
      if (nearIdx < nearKHiExcl) continue;
    } else if (p < farAskMin) {
      continue;
    }
    const kb = Math.ceil(p / step - BUCKET_EPS);
    farAsksMap.set(kb, (farAsksMap.get(kb) ?? 0) + q);
  }

  if (useExactNearBoundary && farBidsMap.size === 0 && col.kb * resolvedBucket < col.mid * (1 - FAR_DISTANCE_RATIO)) {
    const fallbackBidMax = col.mid * (1 - Math.max(farRatio, FAR_DISTANCE_RATIO)) * (1 + BUCKET_EPS);
    for (const [p, q] of iterBookPairs(bids)) {
      if (!(q > 0) || !(p > 0) || p < farBidMin || p > fallbackBidMax) continue;
      const kb = Math.floor(p / step + BUCKET_EPS);
      farBidsMap.set(kb, (farBidsMap.get(kb) ?? 0) + q);
    }
  }
  if (useExactNearBoundary && farAsksMap.size === 0 && (col.kb + col.v.length) * resolvedBucket > col.mid * (1 + FAR_DISTANCE_RATIO)) {
    const fallbackAskMin = col.mid * (1 + Math.max(farRatio, FAR_DISTANCE_RATIO)) * (1 - BUCKET_EPS);
    for (const [p, q] of iterBookPairs(asks)) {
      if (!(q > 0) || !(p > 0) || p > farAskMax || p < fallbackAskMin) continue;
      const kb = Math.ceil(p / step - BUCKET_EPS);
      farAsksMap.set(kb, (farAsksMap.get(kb) ?? 0) + q);
    }
  }

  const farBids = [...farBidsMap.entries()].sort((a, b) => b[0] - a[0]);
  const farAsks = [...farAsksMap.entries()].sort((a, b) => a[0] - b[0]);

  const hasValidPrecomputedFar = Boolean(
    precomputedFar
    && Number.isFinite(Number(precomputedFar.step))
    && Number(precomputedFar.step) > 0
    && ((Array.isArray(precomputedFar.bids) && precomputedFar.bids.length > 0)
      || (Array.isArray(precomputedFar.asks) && precomputedFar.asks.length > 0))
  );
  const preCount = hasValidPrecomputedFar
    ? (Array.isArray(precomputedFar.bids) ? precomputedFar.bids.length : 0)
      + (Array.isArray(precomputedFar.asks) ? precomputedFar.asks.length : 0)
    : 0;
  const computedCount = farBids.length + farAsks.length;
  const usePrecomputedFar = hasValidPrecomputedFar && (computedCount === 0 || preCount > computedCount);

  return {
    observed,
    seq: col.seq,
    kb: col.kb,
    v: col.v,
    mid: col.mid,
    bucket: resolvedBucket,
    bestBid: roundNumber(bid),
    bestAsk: roundNumber(ask),
    far: usePrecomputedFar
      ? {
          step: Number(precomputedFar.step),
          bids: Array.isArray(precomputedFar.bids) ? precomputedFar.bids.map(([k, q]) => [Number(k), Number(q)]) : [],
          asks: Array.isArray(precomputedFar.asks) ? precomputedFar.asks.map(([k, q]) => [Number(k), Number(q)]) : [],
        }
      : {
          step,
          bids: farBids,
          asks: farAsks,
        },
  };
}

/**
 * Creates a 1-second trade bubble and CVD (Cumulative Volume Delta) aggregator.
 *
 * @param {object} [options]
 * @param {(price: number) => number} [options.priceStepFn]
 * @param {number} [options.maxSeconds=7200]
 */
export function createTradeBubbleAggregator({
  priceStepFn,
  maxSeconds = DEFAULT_MAX_SECONDS,
  bucketMs = 1000,
} = {}) {
  const resolveStep = typeof priceStepFn === 'function' ? priceStepFn : defaultPriceStep;
  const resolvedBucketMs = Number.isFinite(Number(bucketMs)) && Number(bucketMs) >= 100
    ? Math.floor(Number(bucketMs))
    : 1000;
  const resolvedMaxSeconds = maxSeconds === Infinity
    ? Infinity
    : (Number.isFinite(Number(maxSeconds)) && Number(maxSeconds) >= 1
      ? Math.floor(Number(maxSeconds))
      : DEFAULT_MAX_SECONDS);
  const seconds = new Map(); // bucketTimeMs -> Map<bucketPrice, { t, price, buyVol, sellVol }>
  let baseCvd = 0;

  function evictOldestSeconds() {
    while (seconds.size > resolvedMaxSeconds) {
      let oldestSec = Infinity;
      for (const key of seconds.keys()) {
        if (key < oldestSec) oldestSec = key;
      }
      if (!Number.isFinite(oldestSec)) break;
      const evicted = seconds.get(oldestSec);
      seconds.delete(oldestSec);
      if (evicted) {
        for (const b of evicted.values()) {
          baseCvd += b.buyVol - b.sellVol;
        }
      }
    }
  }

  function addTrade({ t, price, qty, side } = {}) {
    const ts = Number(t);
    const px = Number(price);
    const vol = Number(qty);
    const normalizedSide = normalizeTradeSide(side);
    if (!Number.isFinite(ts) || !(px > 0) || !Number.isFinite(px) || !(vol > 0) || !Number.isFinite(vol) || !normalizedSide) {
      return null;
    }

    const secMs = Math.floor(ts / resolvedBucketMs) * resolvedBucketMs;
    const rawStep = Number(resolveStep(px));
    const step = rawStep > 0 && Number.isFinite(rawStep) ? rawStep : defaultPriceStep(px);
    const bucketPrice = roundNumber(Math.floor(px / step + BUCKET_EPS) * step);

    let priceMap = seconds.get(secMs);
    let inserted = false;
    if (!priceMap) {
      priceMap = new Map();
      seconds.set(secMs, priceMap);
      inserted = true;
    }

    let bubble = priceMap.get(bucketPrice);
    if (!bubble) {
      bubble = { t: secMs, price: bucketPrice, buyVol: 0, sellVol: 0 };
      priceMap.set(bucketPrice, bubble);
    }

    if (normalizedSide === 'buy') bubble.buyVol += vol;
    else bubble.sellVol += vol;

    if (inserted) evictOldestSeconds();

    return { ...bubble };
  }

  function flushSecond(beforeMs = Infinity) {
    const cutoff = Number(beforeMs);
    if (!Number.isFinite(cutoff) && cutoff !== Infinity) return [];

    const flushedSecs = [...seconds.keys()]
      .filter(secMs => secMs < cutoff)
      .sort((a, b) => a - b);

    const flushedBubbles = [];
    for (const secMs of flushedSecs) {
      const priceMap = seconds.get(secMs);
      seconds.delete(secMs);
      if (!priceMap) continue;
      const entries = [...priceMap.values()].sort((a, b) => a.price - b.price);
      for (const b of entries) {
        baseCvd += b.buyVol - b.sellVol;
        flushedBubbles.push({ ...b });
      }
    }
    return flushedBubbles;
  }

  function getRecentBubbles({ fromMs, toMs } = {}) {
    const hasFrom = Number.isFinite(fromMs);
    const hasTo = Number.isFinite(toMs);
    const sortedSecs = [...seconds.keys()].sort((a, b) => a - b);
    const result = [];

    for (const secMs of sortedSecs) {
      if (hasFrom && secMs < fromMs) continue;
      if (hasTo && secMs > toMs) continue;
      const priceMap = seconds.get(secMs);
      const entries = [...priceMap.values()].sort((a, b) => a.price - b.price);
      for (const b of entries) {
        result.push({ ...b });
      }
    }
    return result;
  }

  function getCvdSeries({ fromMs, toMs } = {}) {
    const hasFrom = Number.isFinite(fromMs);
    const hasTo = Number.isFinite(toMs);
    const sortedSecs = [...seconds.keys()].sort((a, b) => a - b);
    const series = [];
    let runningCvd = baseCvd;

    for (const secMs of sortedSecs) {
      const priceMap = seconds.get(secMs);
      let buyVol = 0;
      let sellVol = 0;
      for (const b of priceMap.values()) {
        buyVol += b.buyVol;
        sellVol += b.sellVol;
      }
      const delta = buyVol - sellVol;
      runningCvd += delta;

      if (hasFrom && secMs < fromMs) continue;
      if (hasTo && secMs > toMs) continue;
      series.push({
        t: secMs,
        buyVol,
        sellVol,
        delta,
        cvd: runningCvd,
      });
    }
    return series;
  }

  function reset() {
    seconds.clear();
    baseCvd = 0;
  }

  return {
    addTrade,
    flushSecond,
    getRecentBubbles,
    getCvdSeries,
    reset,
  };
}

/**
 * Reconstructs full orderbook snapshots from a chronological stream of
 * `tickRecorder` depth records containing both `snapshot` and `delta` entries.
 *
 * @param {Array<object>} records
 * @returns {Array<{ t: number, bids: Array<[number, number]>, asks: Array<[number, number]>, far?: object }>}
 */
/**
 * Converts a stored compact columnar depth record (`kind: 'column'`) directly
 * into a Bookmap-ready wide depth column without rebuilding from raw levels.
 */
export function columnRecordToWideColumn(rec, seq = 0) {
  if (!rec || rec.kind !== 'column' || !(Number(rec.bucket) > 0) || !Number.isFinite(Number(rec.kb)) || !rec.v) {
    return null;
  }
  const bucket = Number(rec.bucket);
  const kb = Number(rec.kb);
  const v = rec.v instanceof Float32Array ? rec.v : Float32Array.from(rec.v, x => (Number(x) > 0 ? Number(x) : 0));
  const mid = Number.isFinite(Number(rec.mid)) && Number(rec.mid) > 0
    ? Number(rec.mid)
    : roundNumber((kb + v.length / 2) * bucket);
  const far = rec.far && Number(rec.far.step) > 0
    ? {
        step: Number(rec.far.step),
        bids: Array.isArray(rec.far.bids) ? rec.far.bids.map(([k, q]) => [Number(k), Number(q)]) : [],
        asks: Array.isArray(rec.far.asks) ? rec.far.asks.map(([k, q]) => [Number(k), Number(q)]) : [],
      }
    : null;
  return {
    observed: Number.isFinite(rec.t) ? rec.t : Date.now(),
    seq,
    kb,
    v,
    mid,
    bucket,
    ...(Number.isFinite(Number(rec.bestBid)) ? { bestBid: Number(rec.bestBid) } : {}),
    ...(Number.isFinite(Number(rec.bestAsk)) ? { bestAsk: Number(rec.bestAsk) } : {}),
    far,
  };
}

export function reconstructDepthRecords(records) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const bidsMap = new Map();
  const asksMap = new Map();
  let hasSnapshot = false;
  const out = [];

  for (const rec of records) {
    if (!rec || rec.type !== 'depth') continue;
    if (rec.kind === 'column' && Number(rec.bucket) > 0 && Number.isFinite(Number(rec.kb)) && rec.v) {
      out.push({
        t: rec.t,
        kind: 'column',
        bucket: Number(rec.bucket),
        kb: Number(rec.kb),
        v: rec.v,
        mid: rec.mid,
        bestBid: rec.bestBid,
        bestAsk: rec.bestAsk,
        ...(rec.far !== undefined ? { far: rec.far } : {}),
      });
      continue;
    }
    const isDelta = rec.kind === 'delta';
    if (!isDelta) {
      bidsMap.clear();
      asksMap.clear();
      hasSnapshot = true;
    } else if (!hasSnapshot) {
      continue;
    }

    if (Array.isArray(rec.bids)) {
      for (const level of rec.bids) {
        const p = Number(level?.[0]);
        const q = Number(level?.[1]);
        if (!(p > 0) || !Number.isFinite(p)) continue;
        if (q > 0 && Number.isFinite(q)) bidsMap.set(p, q);
        else bidsMap.delete(p);
      }
    }
    if (Array.isArray(rec.asks)) {
      for (const level of rec.asks) {
        const p = Number(level?.[0]);
        const q = Number(level?.[1]);
        if (!(p > 0) || !Number.isFinite(p)) continue;
        if (q > 0 && Number.isFinite(q)) asksMap.set(p, q);
        else asksMap.delete(p);
      }
    }

    const bids = [...bidsMap.entries()].sort((a, b) => b[0] - a[0]);
    const asks = [...asksMap.entries()].sort((a, b) => a[0] - b[0]);
    if (!(bids[0]?.[0] > 0 && asks[0]?.[0] > 0)) continue;
    const entry = { t: rec.t, bids, asks };
    if (rec.far !== undefined) {
      entry.far = rec.far;
    }
    out.push(entry);
  }
  return out;
}

/**
 * Builds a complete, Bookmap-ready heatmap history batch from recorded
 * tickRecorder depth+trade records (supports both snapshot and delta depth
 * streams, preserves far depth, and guarantees at least ±minHalfRangePct grid
 * coverage around mid).
 *
 * @param {object} params
 * @param {Array<object>} [params.records] Mixed `tickRecorder` depth & trade records
 * @param {Array<object>} [params.trades] Optional separate trade records
 * @param {number} [params.bucket] Optional explicit bucket (widened if < minHalfRangePct)
 * @param {number} [params.nearLevels=140]
 * @param {number} [params.minHalfRangePct=0.02]
 * @param {number} [params.farRangePct=0.10]
 * @param {number} [params.farStepMult=5]
 * @param {number} [params.maxColumns=1600]
 * @param {(price: number) => number} [params.priceStepFn]
 */
export function buildWideHeatmapBatch({
  records = [],
  trades = [],
  bucket: requestedBucket,
  nearLevels = 140,
  minHalfRangePct = DEFAULT_MIN_HALF_RANGE_PCT,
  farRangePct = 0.10,
  farStepMult = 5,
  maxColumns = 1600,
  resolutionMs = 0,
  bubbleBucketMs = 1000,
  priceStepFn,
} = {}) {
  const depthInput = [];
  const tradeInput = Array.isArray(trades) ? [...trades] : [];

  if (Array.isArray(records)) {
    for (const rec of records) {
      if (!rec) continue;
      if (rec.type === 'depth') depthInput.push(rec);
      else if (rec.type === 'trade') tradeInput.push(rec);
    }
  }

  const reconstructed = reconstructDepthRecords(depthInput);
  const firstRec = reconstructed.length > 0 ? reconstructed[0] : null;
  const firstMid = firstRec
    ? (firstRec.kind === 'column'
      ? Number(firstRec.mid)
      : (firstRec.bids[0][0] + firstRec.asks[0][0]) / 2)
    : NaN;

  const resolvedBucket = firstRec?.kind === 'column' && Number(firstRec.bucket) > 0 && !(Number(requestedBucket) > 0)
    ? Number(firstRec.bucket)
    : (Number.isFinite(firstMid) && firstMid > 0
      ? resolveHeatmapBucket(firstMid, requestedBucket, { minHalfRangePct, nearLevels })
      : (Number(requestedBucket) > 0 ? Number(requestedBucket) : null));

  const resolvedBubbleBucketMs = Number.isFinite(Number(bubbleBucketMs)) && Number(bubbleBucketMs) >= 100
    ? Math.floor(Number(bubbleBucketMs))
    : 1000;
  const bubbleAgg = createTradeBubbleAggregator({
    priceStepFn: typeof priceStepFn === 'function'
      ? priceStepFn
      : (px => resolvedBucket || defaultPriceStep(px)),
    bucketMs: resolvedBubbleBucketMs,
  });

  for (const tr of tradeInput) {
    if (!tr) continue;
    const ts = Number.isFinite(Number(tr.t))
      ? Number(tr.t)
      : (Number.isFinite(Number(tr.time)) ? (Number(tr.time) < 1e12 ? Number(tr.time) * 1000 : Number(tr.time)) : NaN);
    bubbleAgg.addTrade({
      t: ts,
      price: tr.px ?? tr.price,
      qty: tr.qty ?? tr.size ?? tr.ltq,
      side: tr.side,
    });
  }

  const bubbles = bubbleAgg.getRecentBubbles();
  const cvd = bubbleAgg.getCvdSeries();

  if (reconstructed.length === 0) {
    return {
      kind: 'snapshot',
      fromHistory: true,
      columns: [],
      bucket: resolvedBucket,
      coverage: { from: null, to: null, count: 0 },
      bubbles,
      cvd,
      snapshot: null,
    };
  }

  const resolvedResMs = Number.isFinite(Number(resolutionMs)) && Number(resolutionMs) >= 100
    ? Math.floor(Number(resolutionMs))
    : 0;
  let aligned = reconstructed;
  if (resolvedResMs > 0 && reconstructed.length > 1) {
    const bySlot = new Map();
    for (const rec of reconstructed) {
      const slot = Math.floor(rec.t / resolvedResMs) * resolvedResMs;
      bySlot.set(slot, rec);
    }
    aligned = [...bySlot.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, rec]) => rec);
  }

  const limit = Number.isFinite(Number(maxColumns)) && Number(maxColumns) >= 1
    ? Math.floor(Number(maxColumns))
    : 1600;
  let sampled = aligned;
  if (aligned.length > limit) {
    if (limit === 1) {
      sampled = [aligned[aligned.length - 1]];
    } else {
      sampled = [];
      const step = (aligned.length - 1) / (limit - 1);
      for (let i = 0; i < limit; i++) {
        sampled.push(aligned[Math.round(i * step)]);
      }
    }
  }

  const columns = sampled.map((rec, seq) => {
    if (rec.kind === 'column') {
      return columnRecordToWideColumn(rec, seq);
    }
    return buildWideDepthColumn({
      bids: rec.bids,
      asks: rec.asks,
      far: rec.far ?? null,
      t: rec.t,
      seq,
      bucket: resolvedBucket,
      nearLevels,
      farStepMult,
      farDistanceRatio: minHalfRangePct,
      maxDistanceRatio: farRangePct,
      coverNearGap: true,
    });
  }).filter(Boolean);

  const latest = reconstructed[reconstructed.length - 1];
  const snapshot = latest.kind === 'column'
    ? null
    : {
        bids: latest.bids,
        asks: latest.asks,
        t: latest.t,
      };

  let minPrice = Infinity;
  let maxPrice = -Infinity;
  let refMid = NaN;
  const intervals = [];
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i];
    if (i > 0) {
      const dt = c.observed - columns[i - 1].observed;
      if (dt > 0) intervals.push(dt);
    }
    if (Number.isFinite(c.mid) && c.mid > 0) refMid = c.mid;
    if (c.v && c.v.length > 0 && c.bucket > 0) {
      const lo = c.kb * c.bucket;
      const hi = (c.kb + c.v.length - 1) * c.bucket;
      if (lo < minPrice) minPrice = lo;
      if (hi > maxPrice) maxPrice = hi;
    }
    if (c.far && c.far.step > 0) {
      if (Array.isArray(c.far.bids) && c.far.bids.length > 0) {
        const farLo = c.far.bids[c.far.bids.length - 1][0] * c.far.step;
        if (farLo < minPrice) minPrice = farLo;
      }
      if (Array.isArray(c.far.asks) && c.far.asks.length > 0) {
        const farHi = c.far.asks[c.far.asks.length - 1][0] * c.far.step;
        if (farHi > maxPrice) maxPrice = farHi;
      }
    }
  }
  intervals.sort((a, b) => a - b);
  const medianIntervalMs = intervals.length > 0 ? intervals[Math.floor(intervals.length / 2)] : null;
  const halfRangePct = Number.isFinite(refMid) && refMid > 0 && Number.isFinite(minPrice) && Number.isFinite(maxPrice)
    ? roundNumber(Math.min(refMid - minPrice, maxPrice - refMid) / refMid)
    : null;

  return {
    kind: 'snapshot',
    fromHistory: true,
    columns,
    bucket: resolvedBucket,
    coverage: {
      from: columns[0].observed,
      to: columns[columns.length - 1].observed,
      count: columns.length,
      minPrice: Number.isFinite(minPrice) ? roundNumber(minPrice) : null,
      maxPrice: Number.isFinite(maxPrice) ? roundNumber(maxPrice) : null,
      halfRangePct,
      medianIntervalMs,
      ...(resolvedResMs > 0 ? { resolutionMs: resolvedResMs } : {}),
    },
    bubbles,
    cvd,
    snapshot,
  };
}

/**
 * Builds a standardized server->client heatmap event payload suitable for
 * WebSocket / MessagePort delivery and JSON serialization.
 */
export function buildHeatmapEventPayload(batch = {}, {
  market,
  symbol,
  period = 500,
  source = 'Binance USDⓈ-M',
  quality = { mode: 'realtime' },
  kind,
  fromHistory,
  newColumns,
} = {}) {
  const columns = Array.isArray(batch.columns) ? batch.columns : [];
  const resolvedKind = kind ?? batch.kind ?? (Array.isArray(newColumns) && newColumns.length > 0 ? 'delta' : 'snapshot');
  const resolvedFromHistory = fromHistory ?? batch.fromHistory ?? (resolvedKind === 'snapshot');
  return {
    type: 'heatmap',
    kind: resolvedKind,
    fromHistory: Boolean(resolvedFromHistory),
    ...(market ? { market } : {}),
    ...(symbol ? { symbol } : {}),
    bucket: batch.bucket ?? columns[0]?.bucket ?? null,
    period,
    coverage: batch.coverage ?? (columns.length > 0
      ? { from: columns[0].observed, to: columns[columns.length - 1].observed, count: columns.length }
      : { from: null, to: null, count: 0 }),
    columns,
    ...(Array.isArray(newColumns) ? { newColumns } : {}),
    snapshot: batch.snapshot ?? null,
    bubbles: Array.isArray(batch.bubbles) ? batch.bubbles : [],
    cvd: Array.isArray(batch.cvd) ? batch.cvd : [],
    quality,
    source,
  };
}

/**
 * Converts Float32Array column buffers in a heatmap event into JSON-safe compact
 * number arrays (rounded to 4 decimals) so JSON transport and samples avoid
 * `{"0": ..., "1": ...}` object expansion.
 */
export function serializeHeatmapEvent(event) {
  if (!event || typeof event !== 'object') return event;
  const mapCol = col => {
    if (!col || typeof col !== 'object') return col;
    const vArr = col.v instanceof Float32Array || ArrayBuffer.isView(col.v)
      ? Array.from(col.v, x => (x > 0 ? Number(x.toFixed(4)) : 0))
      : col.v;
    return { ...col, v: vArr };
  };
  return {
    ...event,
    ...(Array.isArray(event.columns) ? { columns: event.columns.map(mapCol) } : {}),
    ...(Array.isArray(event.newColumns) ? { newColumns: event.newColumns.map(mapCol) } : {}),
  };
}
