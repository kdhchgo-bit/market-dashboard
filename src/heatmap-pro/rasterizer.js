/**
 * Orderbook snapshot rasterizer, tick-aligned price formatting, wide initial range estimator,
 * and crosshair inspector.
 *
 * Accepts BOTH:
 * 1) MarketDesk `feeds/heatmap-aggregator.mjs` / `src/depth.js` wide columns:
 *    { observed, seq, kb, v: Float32Array, mid, bestBid?, bestAsk?, bucket?, far?: { step, bids, asks } }
 * 2) Raw orderbook snapshots:
 *    { t, bids: Array<[price, qty]>, asks: Array<[price, qty]>, mid? }
 *
 * Rasterizes into a viewport-aligned Float32Array(w * h * 2) (R=bid, G=ask)
 * using volume-dominance peak pooling so liquidity walls remain crisp at any zoom.
 */

const BUCKET_EPS = 1e-9;

export function niceStep(rawStep) {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const pow = 10 ** exp;
  const frac = rawStep / pow;
  let nice = 1;
  if (frac >= 7.5) nice = 10;
  else if (frac >= 3.5) nice = 5;
  else if (frac >= 1.5) nice = 2;
  return Number((nice * pow).toPrecision(10));
}

export function decimalsForStep(step) {
  if (!Number.isFinite(step) || step <= 0) return 2;
  if (step >= 1) {
    // Handle non-integer steps like 2.5 or 1.25
    const s = String(Number(step.toPrecision(10)));
    const dot = s.indexOf('.');
    return dot >= 0 ? Math.min(8, s.length - dot - 1) : 0;
  }
  const s = Number(step.toPrecision(10)).toFixed(10).replace(/0+$/, '');
  const dot = s.indexOf('.');
  if (dot >= 0) {
    return Math.max(0, Math.min(8, s.length - dot - 1));
  }
  const dec = Math.ceil(-Math.log10(step) - 1e-9);
  return Math.max(0, Math.min(8, dec));
}

/**
 * Clean price formatting that eliminates IEEE-754 artifacts like 51,541.3999992.
 * Optionally respects an instrument's tickSize so decimals stay tick-aligned.
 */
export function formatPrice(price, step = 0.1, tickSize = 0) {
  if (!Number.isFinite(price)) return '';
  let dec = decimalsForStep(step);
  if (Number.isFinite(tickSize) && tickSize > 0) {
    dec = Math.max(dec, decimalsForStep(tickSize));
  }
  const rounded = Number(price.toFixed(dec));
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

export function formatVolume(vol) {
  if (!Number.isFinite(vol) || vol === 0) return '0';
  const abs = Math.abs(vol);
  const sign = vol < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (abs >= 1e4) return `${sign}${(abs / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  if (abs >= 100) return `${sign}${Math.round(abs)}`;
  if (abs >= 10) return `${sign}${abs.toFixed(1).replace(/\.0$/, '')}`;
  if (abs >= 1) return `${sign}${abs.toFixed(2).replace(/\.?0+$/, '')}`;
  return `${sign}${abs.toFixed(3).replace(/\.?0+$/, '')}`;
}

/**
 * Computes tick-aligned nice price labels.
 * When `tickSize > 0` is provided, step is guaranteed to be a clean multiple of `tickSize`
 * (e.g. 1x, 2x, 5x, 10x, 20x, 50x...) so labels align with exchange ticks.
 */
export function computeNiceTicks(priceBottom, priceTop, targetCount = 12, tickSize = 0) {
  const span = priceTop - priceBottom;
  if (!(span > 0) || !Number.isFinite(span)) return { step: 1, ticks: [] };
  const rawStep = span / Math.max(2, targetCount);
  let step;
  if (Number.isFinite(tickSize) && tickSize > 0) {
    const mult = Math.max(1, niceStep(rawStep / tickSize));
    step = Number((Math.max(1, Math.round(mult)) * tickSize).toPrecision(10));
    if (!(step > 0)) step = tickSize;
  } else {
    step = niceStep(rawStep);
  }
  const first = Math.ceil((priceBottom - BUCKET_EPS) / step) * step;
  const ticks = [];
  for (let p = first; p <= priceTop + step * 1e-6; p += step) {
    const clean = Number(p.toPrecision(12));
    if (clean >= priceBottom - step * 1e-6 && clean <= priceTop + step * 1e-6) {
      ticks.push(clean);
    }
    if (ticks.length > 200) break;
  }
  return { step, ticks };
}

/**
 * Estimates memory footprint (in bytes) of a normalized snapshot for 1h+ memory capping.
 */
export function estimateSnapshotBytes(snap) {
  if (!snap) return 0;
  let bytes = 96; // object shell & scalar fields
  if (snap.v && snap.v.byteLength) bytes += snap.v.byteLength;
  if (snap.far) {
    if (Array.isArray(snap.far.bids)) bytes += snap.far.bids.length * 32;
    if (Array.isArray(snap.far.asks)) bytes += snap.far.asks.length * 32;
  }
  if (Array.isArray(snap.bids)) bytes += snap.bids.length * 32;
  if (Array.isArray(snap.asks)) bytes += snap.asks.length * 32;
  return bytes;
}

/**
 * Normalizes a snapshot (either MarketDesk column or raw { t, bids, asks })
 * into a unified internal column representation without mutating caller data.
 */
export function normalizeSnapshot(snap, defaultBucket = 1) {
  if (!snap || typeof snap !== 'object') return null;
  const t = Number.isFinite(Number(snap.t))
    ? Number(snap.t)
    : Number.isFinite(Number(snap.observed))
      ? Number(snap.observed)
      : NaN;
  if (!Number.isFinite(t)) return null;

  // Format A: MarketDesk wide column (kb, v, mid, far)
  if (snap.v && typeof snap.v.length === 'number' && Number.isFinite(Number(snap.kb))) {
    const bucket = Number(snap.bucket) > 0 ? Number(snap.bucket) : defaultBucket;
    const kb = Math.trunc(Number(snap.kb));
    const v = snap.v instanceof Float32Array ? snap.v : Float32Array.from(snap.v);
    let mid = Number(snap.mid);
    let bestBid = Number(snap.bestBid);
    let bestAsk = Number(snap.bestAsk);

    if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk)) {
      const splitIdx = Number.isFinite(mid) ? Math.floor(mid / bucket) - kb : Math.floor(v.length / 2);
      if (!Number.isFinite(bestBid)) {
        for (let i = Math.min(v.length - 1, splitIdx); i >= 0; i--) {
          if (v[i] > 0) {
            bestBid = (kb + i) * bucket;
            break;
          }
        }
      }
      if (!Number.isFinite(bestAsk)) {
        for (let i = Math.max(0, splitIdx + 1); i < v.length; i++) {
          if (v[i] > 0) {
            bestAsk = (kb + i) * bucket;
            break;
          }
        }
      }
    }
    if (!Number.isFinite(mid) && Number.isFinite(bestBid) && Number.isFinite(bestAsk)) {
      mid = (bestBid + bestAsk) / 2;
    }

    return {
      kind: 'column',
      t,
      seq: Number.isFinite(Number(snap.seq)) ? Number(snap.seq) : 0,
      bucket,
      kb,
      v,
      mid,
      bestBid: Number.isFinite(bestBid) ? bestBid : mid,
      bestAsk: Number.isFinite(bestAsk) ? bestAsk : mid,
      far: snap.far || null,
    };
  }

  // Format B: Raw orderbook snapshot { t, bids, asks }
  const bids = Array.isArray(snap.bids) ? snap.bids : [];
  const asks = Array.isArray(snap.asks) ? snap.asks : [];
  let bestBid = -Infinity;
  let bestAsk = Infinity;
  const cleanBids = [];
  const cleanAsks = [];

  for (let i = 0; i < bids.length; i++) {
    const p = Number(bids[i]?.[0]);
    const q = Number(bids[i]?.[1]);
    if (p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q)) {
      cleanBids.push([p, q]);
      if (p > bestBid) bestBid = p;
    }
  }
  for (let i = 0; i < asks.length; i++) {
    const p = Number(asks[i]?.[0]);
    const q = Number(asks[i]?.[1]);
    if (p > 0 && q > 0 && Number.isFinite(p) && Number.isFinite(q)) {
      cleanAsks.push([p, q]);
      if (p < bestAsk) bestAsk = p;
    }
  }

  const hasBid = bestBid > -Infinity;
  const hasAsk = bestAsk < Infinity;
  const mid = Number.isFinite(Number(snap.mid))
    ? Number(snap.mid)
    : (hasBid && hasAsk ? (bestBid + bestAsk) / 2 : hasBid ? bestBid : hasAsk ? bestAsk : NaN);

  return {
    kind: 'raw',
    t,
    seq: Number.isFinite(Number(snap.seq)) ? Number(snap.seq) : 0,
    bucket: Number(snap.bucket) > 0 ? Number(snap.bucket) : defaultBucket,
    mid,
    bestBid: hasBid ? bestBid : mid,
    bestAsk: hasAsk ? bestAsk : mid,
    bids: cleanBids,
    asks: cleanAsks,
  };
}

/**
 * Binary search for the last index with `arr[i].t <= targetT` (returns -1 if none).
 */
export function findSnapshotIndexAtOrBefore(arr, targetT) {
  if (!Array.isArray(arr) || arr.length === 0) return -1;
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].t <= targetT) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * Computes a wide, Bookmap-style initial vertical price range from visible snapshots.
 * Combines mid-price excursion, observed resting orderbook depth (near + nearby far walls),
 * and a relative span floor (default 0.8% of mid price) so freshly opened charts never
 * collapse to an ultra-narrow ±25 USDT corridor.
 */
export function computeWidePriceBounds(snapshots, {
  tStart,
  tEnd,
  bucket = 1,
  initialPriceSpanRatio = 0.008,
  maxAutoSpanRatio = 0.014,
} = {}) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return { priceBottom: 0, priceTop: 100 };
  }

  let minMid = Infinity;
  let maxMid = -Infinity;
  let lastVisible = null;

  for (let i = 0; i < snapshots.length; i++) {
    const s = snapshots[i];
    if (!s) continue;
    if (Number.isFinite(tStart) && s.t < tStart) continue;
    if (Number.isFinite(tEnd) && s.t > tEnd) continue;
    lastVisible = s;
    if (Number.isFinite(s.mid) && s.mid > 0) {
      if (s.mid < minMid) minMid = s.mid;
      if (s.mid > maxMid) maxMid = s.mid;
    }
  }

  if (!Number.isFinite(minMid)) {
    const fallbackSnap = snapshots[snapshots.length - 1];
    const fallbackMid = Number.isFinite(fallbackSnap?.mid) && fallbackSnap.mid > 0 ? fallbackSnap.mid : 100;
    minMid = fallbackMid;
    maxMid = fallbackMid;
    lastVisible = fallbackSnap;
  }

  const centerMid = (minMid + maxMid) / 2;
  const safeBucket = Number(bucket) > 0 ? Number(bucket) : (lastVisible?.bucket > 0 ? lastVisible.bucket : 1);
  const relFloor = Math.max(0, Number(initialPriceSpanRatio) || 0) * centerMid;
  const relCap = Math.max(relFloor * 1.5, (Number(maxAutoSpanRatio) || 0.014) * centerMid);

  // Probe the latest visible snapshot's actual near-depth + nearby walls so visible walls are framed
  let depthHalfSpan = 0;
  if (lastVisible && centerMid > 0) {
    const probeLimit = relCap * 0.55;
    if (lastVisible.kind === 'column' && lastVisible.v) {
      const b = lastVisible.bucket > 0 ? lastVisible.bucket : safeBucket;
      for (let i = 0; i < lastVisible.v.length; i++) {
        if (!(lastVisible.v[i] > 0)) continue;
        const p = (lastVisible.kb + i) * b;
        const dist = Math.abs(p - centerMid);
        if (dist <= probeLimit && dist > depthHalfSpan) depthHalfSpan = dist;
      }
      if (lastVisible.far && Number(lastVisible.far.step) > 0) {
        const fs = Number(lastVisible.far.step);
        for (const list of [lastVisible.far.bids, lastVisible.far.asks]) {
          if (!Array.isArray(list)) continue;
          for (let i = 0; i < list.length; i++) {
            const k = Number(list[i]?.[0]);
            const q = Number(list[i]?.[1]);
            if (!(q > 0) || !Number.isFinite(k)) continue;
            const dist = Math.abs(k * fs - centerMid);
            if (dist <= probeLimit && dist > depthHalfSpan) depthHalfSpan = dist;
          }
        }
      }
    } else if (lastVisible.kind === 'raw') {
      for (const list of [lastVisible.bids, lastVisible.asks]) {
        if (!Array.isArray(list)) continue;
        for (let i = 0; i < list.length; i++) {
          const dist = Math.abs(list[i][0] - centerMid);
          if (dist <= probeLimit && dist > depthHalfSpan) depthHalfSpan = dist;
        }
      }
    }
  }

  const excursion = maxMid - minMid;
  const baseSpan = Math.max(
    excursion * 2.1,
    safeBucket * 40,
    relFloor,
    Math.min(depthHalfSpan * 1.9, relCap),
  );
  const halfSpan = Math.max(baseSpan * 0.5, excursion * 0.5 + safeBucket * 8);

  return {
    priceBottom: Math.max(0, centerMid - halfSpan),
    priceTop: centerMid + halfSpan,
  };
}

/**
 * Rasterizes visible snapshots into an interleaved Float32Array(gridW * gridH * 2)
 * where row 0 = priceBottom and row gridH-1 = priceTop (WebGL texture convention).
 * Uses volume-dominance peak pooling so thin liquidity walls stay bright at any zoom.
 * Accepts an optional reusable `outGrid` Float32Array to avoid per-frame allocations.
 */
export function rasterizeHeatmapGrid(snapshots, {
  gridW,
  gridH,
  tStart,
  tEnd,
  priceBottom,
  priceTop,
  defaultBucket = 1,
}, outGrid = null) {
  const w = Math.max(1, Math.floor(gridW));
  const h = Math.max(1, Math.floor(gridH));
  const needed = w * h * 2;
  let grid;
  if (outGrid instanceof Float32Array && outGrid.length === needed) {
    grid = outGrid;
    grid.fill(0);
  } else {
    grid = new Float32Array(needed);
  }

  if (!Array.isArray(snapshots) || snapshots.length === 0) return grid;
  const tSpan = tEnd - tStart;
  const pSpan = priceTop - priceBottom;
  if (!(tSpan > 0) || !(pSpan > 0)) return grid;

  const pPerRow = pSpan / h;
  const n = snapshots.length;

  // Binary search initial snapshot index near tStart for O(log N + W) performance
  let snapIdx = Math.max(0, findSnapshotIndexAtOrBefore(snapshots, tStart));
  const invPPerRow = 1 / pPerRow;
  let prevRasterSnapIdx = -1;
  let prevRasterX = -1;

  for (let x = 0; x < w; x++) {
    const colTime = tStart + ((x + 0.5) / w) * tSpan;
    if (colTime < snapshots[0].t || colTime > snapshots[n - 1].t) continue;
    while (snapIdx + 1 < n && snapshots[snapIdx + 1].t <= colTime) {
      snapIdx += 1;
    }
    const snap = snapshots[snapIdx];
    if (!snap) continue;

    // Duplicate adjacent column fast-path: copy rasterized pixel column when same snapshot spans multiple pixels
    if (snapIdx === prevRasterSnapIdx && prevRasterX >= 0) {
      const stride = w * 2;
      let srcOff = prevRasterX * 2;
      let dstOff = x * 2;
      for (let r = 0; r < h; r++) {
        grid[dstOff] = grid[srcOff];
        grid[dstOff + 1] = grid[srcOff + 1];
        srcOff += stride;
        dstOff += stride;
      }
      continue;
    }
    prevRasterSnapIdx = snapIdx;
    prevRasterX = x;

    if (snap.kind === 'column') {
      const bucket = snap.bucket > 0 ? snap.bucket : defaultBucket;
      const kb = snap.kb;
      const v = snap.v;
      const mid = snap.mid;

      // 1) Near-mid buckets: iterate only indices overlapping [priceBottom, priceTop]
      const iStart = Math.max(0, Math.floor(priceBottom / bucket) - kb - 1);
      const iEnd = Math.min(v.length - 1, Math.ceil(priceTop / bucket) - kb + 1);
      for (let i = iStart; i <= iEnd; i++) {
        const q = v[i];
        if (!(q > 0)) continue;
        const pLo = (kb + i) * bucket;
        const pHi = pLo + bucket;
        if (pHi < priceBottom || pLo > priceTop) continue;
        const r0 = Math.max(0, Math.floor((pLo - priceBottom) * invPPerRow));
        const r1 = Math.min(h - 1, Math.max(r0, Math.floor((pHi - priceBottom) * invPPerRow)));
        const isAsk = Number.isFinite(mid) ? (pLo + bucket * 0.5 >= mid) : false;
        const ch = isAsk ? 1 : 0;
        for (let r = r0; r <= r1; r++) {
          const idx = (r * w + x) * 2 + ch;
          if (q > grid[idx]) grid[idx] = q;
        }
      }

      // 2) Far-depth coarse buckets (from feeds/heatmap-aggregator.mjs)
      if (snap.far && Number(snap.far.step) > 0) {
        const fStep = Number(snap.far.step);
        const drawFarSide = (entries, ch) => {
          if (!Array.isArray(entries)) return;
          for (let i = 0; i < entries.length; i++) {
            const k = Number(entries[i]?.[0]);
            const q = Number(entries[i]?.[1]);
            if (!(q > 0) || !Number.isFinite(k)) continue;
            const pLo = k * fStep;
            const pHi = pLo + fStep;
            if (pHi < priceBottom || pLo > priceTop) continue;
            const r0 = Math.max(0, Math.floor((pLo - priceBottom) / pPerRow));
            const r1 = Math.min(h - 1, Math.max(r0, Math.floor((pHi - priceBottom) / pPerRow)));
            for (let r = r0; r <= r1; r++) {
              const idx = (r * w + x) * 2 + ch;
              if (q > grid[idx]) grid[idx] = q;
            }
          }
        };
        drawFarSide(snap.far.bids, 0);
        drawFarSide(snap.far.asks, 1);
      }
    } else if (snap.kind === 'raw') {
      const bucket = snap.bucket > 0 ? snap.bucket : defaultBucket;
      const depositSide = (levels, ch) => {
        for (let i = 0; i < levels.length; i++) {
          const [p, q] = levels[i];
          const pLo = p - bucket * 0.5;
          const pHi = p + bucket * 0.5;
          if (pHi < priceBottom || pLo > priceTop) continue;
          const r0 = Math.max(0, Math.floor((pLo - priceBottom) / pPerRow));
          const r1 = Math.min(h - 1, Math.max(r0, Math.floor((pHi - priceBottom) / pPerRow)));
          for (let r = r0; r <= r1; r++) {
            const idx = (r * w + x) * 2 + ch;
            grid[idx] += q;
          }
        }
      };
      depositSide(snap.bids, 0);
      depositSide(snap.asks, 1);
    }
  }

  return grid;
}

/**
 * Inspects resting orderbook liquidity, nearby executions, and CVD at a given (t, price).
 * Powers the Bookmap/TradingView crosshair hover tooltip.
 */
export function inspectAtPoint(snapshots, trades, cvdSeries, {
  t,
  price,
  defaultBucket = 1,
  timeToleranceMs = 15_000,
  priceTolerance = 0,
} = {}) {
  const result = {
    t,
    price,
    snapshotTime: NaN,
    bidQty: 0,
    askQty: 0,
    totalResting: 0,
    bestBid: NaN,
    bestAsk: NaN,
    mid: NaN,
    spread: NaN,
    tradeBuyVol: 0,
    tradeSellVol: 0,
    tradeTotalVol: 0,
    tradeDelta: 0,
    tradeCount: 0,
    cvd: NaN,
  };

  if (!Number.isFinite(t) || !Number.isFinite(price)) return result;

  // 1. Lookup resting depth from nearest snapshot at or before t
  const sIdx = findSnapshotIndexAtOrBefore(snapshots, t);
  const snap = sIdx >= 0 ? snapshots[sIdx] : null;
  const bucket = snap && snap.bucket > 0 ? snap.bucket : defaultBucket;
  const pTol = priceTolerance > 0 ? priceTolerance : Math.max(bucket * 0.75, 1e-9);

  if (snap) {
    result.snapshotTime = snap.t;
    result.bestBid = snap.bestBid;
    result.bestAsk = snap.bestAsk;
    result.mid = snap.mid;
    if (Number.isFinite(snap.bestAsk) && Number.isFinite(snap.bestBid)) {
      result.spread = Math.max(0, snap.bestAsk - snap.bestBid);
    }

    if (snap.kind === 'column') {
      const idx = Math.floor(price / bucket + BUCKET_EPS) - snap.kb;
      if (idx >= 0 && idx < snap.v.length) {
        const q = snap.v[idx];
        if (q > 0) {
          const pLo = (snap.kb + idx) * bucket;
          const isAsk = Number.isFinite(snap.mid) ? (pLo + bucket * 0.5 >= snap.mid) : false;
          if (isAsk) result.askQty += q;
          else result.bidQty += q;
        }
      }
      if (result.bidQty === 0 && result.askQty === 0 && snap.far && Number(snap.far.step) > 0) {
        const fs = Number(snap.far.step);
        const targetK = Math.floor(price / fs + BUCKET_EPS);
        for (const [k, q] of (snap.far.bids || [])) {
          if (Number(k) === targetK && q > 0) result.bidQty += Number(q);
        }
        for (const [k, q] of (snap.far.asks || [])) {
          if (Number(k) === targetK && q > 0) result.askQty += Number(q);
        }
      }
    } else if (snap.kind === 'raw') {
      for (let i = 0; i < snap.bids.length; i++) {
        if (Math.abs(snap.bids[i][0] - price) <= pTol) result.bidQty += snap.bids[i][1];
      }
      for (let i = 0; i < snap.asks.length; i++) {
        if (Math.abs(snap.asks[i][0] - price) <= pTol) result.askQty += snap.asks[i][1];
      }
    }
    result.totalResting = result.bidQty + result.askQty;
  }

  // 2. Lookup trades within timeToleranceMs & priceTolerance around (t, price)
  if (Array.isArray(trades) && trades.length > 0) {
    const tTol = Math.max(1000, timeToleranceMs);
    const minT = t - tTol;
    const maxT = t + tTol;
    let startIdx = 0;
    const isSorted = trades.length > 16
      && Number.isFinite(trades[0]?.t)
      && Number.isFinite(trades[trades.length - 1]?.t)
      && trades[0].t <= trades[trades.length - 1].t;
    if (isSorted) {
      let lo = 0;
      let hi = trades.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((trades[mid]?.t ?? -Infinity) < minT) lo = mid + 1;
        else hi = mid;
      }
      startIdx = lo;
    }
    for (let i = startIdx; i < trades.length; i++) {
      const tr = trades[i];
      if (!tr || !Number.isFinite(tr.t) || !Number.isFinite(tr.price)) continue;
      if (isSorted && tr.t > maxT) break;
      if (Math.abs(tr.t - t) > tTol) continue;
      if (Math.abs(tr.price - price) > pTol * 2.5) continue;
      const buy = Number.isFinite(Number(tr.buyVol))
        ? Math.max(0, Number(tr.buyVol))
        : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      const sell = Number.isFinite(Number(tr.sellVol))
        ? Math.max(0, Number(tr.sellVol))
        : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
      if (buy + sell <= 0) continue;
      result.tradeBuyVol += buy;
      result.tradeSellVol += sell;
      result.tradeCount += 1;
    }
    result.tradeTotalVol = result.tradeBuyVol + result.tradeSellVol;
    result.tradeDelta = result.tradeBuyVol - result.tradeSellVol;
  }

  // 3. Lookup CVD at or before t
  if (Array.isArray(cvdSeries) && cvdSeries.length > 0) {
    const cIdx = findSnapshotIndexAtOrBefore(cvdSeries, t);
    if (cIdx >= 0 && Number.isFinite(cvdSeries[cIdx].cvd)) {
      result.cvd = cvdSeries[cIdx].cvd;
    }
  }

  return result;
}

/**
 * Extracts grouped COB (Current Order Book) levels from the latest snapshot
 * for crisp right-side ladder display.
 */
export function extractCobLevels(latestSnap, { priceBottom, priceTop, step }) {
  if (!latestSnap) return { bids: [], asks: [], maxQty: 0, wallQty: 0 };
  const g = step > 0 ? step : (latestSnap.bucket || 1);
  const bidMap = new Map();
  const askMap = new Map();

  const addLevel = (map, price, qty, isAsk) => {
    if (!(qty > 0) || !Number.isFinite(price)) return;
    if (price < priceBottom - g || price > priceTop + g) return;
    const snapped = isAsk
      ? Math.ceil(price / g - BUCKET_EPS) * g
      : Math.floor(price / g + BUCKET_EPS) * g;
    const key = Number(snapped.toPrecision(12));
    map.set(key, (map.get(key) || 0) + qty);
  };

  if (latestSnap.kind === 'column') {
    const bucket = latestSnap.bucket || 1;
    const mid = latestSnap.mid;
    for (let i = 0; i < latestSnap.v.length; i++) {
      const q = latestSnap.v[i];
      if (!(q > 0)) continue;
      const p = (latestSnap.kb + i) * bucket;
      const isAsk = Number.isFinite(mid) ? (p + bucket * 0.5 >= mid) : false;
      addLevel(isAsk ? askMap : bidMap, p, q, isAsk);
    }
    if (latestSnap.far && Number(latestSnap.far.step) > 0) {
      const fs = Number(latestSnap.far.step);
      for (const [k, q] of (latestSnap.far.bids || [])) addLevel(bidMap, k * fs, q, false);
      for (const [k, q] of (latestSnap.far.asks || [])) addLevel(askMap, k * fs, q, true);
    }
  } else {
    for (const [p, q] of (latestSnap.bids || [])) addLevel(bidMap, p, q, false);
    for (const [p, q] of (latestSnap.asks || [])) addLevel(askMap, p, q, true);
  }

  const bids = [...bidMap.entries()].sort((a, b) => b[0] - a[0]);
  const asks = [...askMap.entries()].sort((a, b) => a[0] - b[0]);
  const allQtys = [];
  let maxQty = 0;
  for (const [, q] of bids) {
    allQtys.push(q);
    if (q > maxQty) maxQty = q;
  }
  for (const [, q] of asks) {
    allQtys.push(q);
    if (q > maxQty) maxQty = q;
  }
  let wallQty = maxQty * 0.6;
  if (allQtys.length >= 6) {
    allQtys.sort((a, b) => a - b);
    const p88 = allQtys[Math.min(allQtys.length - 1, Math.floor(allQtys.length * 0.88))];
    const med = allQtys[Math.floor(allQtys.length * 0.5)];
    wallQty = Math.max(p88, med * 2.5);
  }

  return { bids, asks, maxQty, wallQty };
}

/**
 * Builds Session Volume Profile (SVP) bins from trade bubbles/executions.
 */
export function buildSessionVolumeProfile(trades, { priceBottom, priceTop, step }) {
  if (!Array.isArray(trades) || trades.length === 0) return { bins: [], maxVol: 0, pocPrice: NaN };
  const g = step > 0 ? step : 1;
  const map = new Map();

  for (let i = 0; i < trades.length; i++) {
    const tr = trades[i];
    if (!tr) continue;
    const p = Number(tr.price);
    if (!Number.isFinite(p) || p < priceBottom - g || p > priceTop + g) continue;
    const buy = Number.isFinite(Number(tr.buyVol)) ? Math.max(0, Number(tr.buyVol)) : (tr.side === 'buy' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
    const sell = Number.isFinite(Number(tr.sellVol)) ? Math.max(0, Number(tr.sellVol)) : (tr.side === 'sell' ? Math.max(0, Number(tr.qty || tr.vol || 0)) : 0);
    const total = buy + sell;
    if (!(total > 0)) continue;

    const key = Number((Math.floor(p / g + BUCKET_EPS) * g).toPrecision(12));
    let cur = map.get(key);
    if (!cur) {
      cur = { price: key, buyVol: 0, sellVol: 0, totalVol: 0 };
      map.set(key, cur);
    }
    cur.buyVol += buy;
    cur.sellVol += sell;
    cur.totalVol += total;
  }

  const bins = [...map.values()].sort((a, b) => a.price - b.price);
  let maxVol = 0;
  let pocPrice = NaN;
  for (const b of bins) {
    if (b.totalVol > maxVol) {
      maxVol = b.totalVol;
      pocPrice = b.price;
    }
  }
  return { bins, maxVol, pocPrice };
}
