/**
 * MarketDesk integration adapter for HeatmapProRenderer.
 * Consumes the exact payload shapes emitted by `feeds/heatmap-aggregator.mjs`,
 * `feeds/public-trades.mjs`, `market-service.mjs` (`heatmap.history`,
 * `subscribeHeatmap`, `prints.get`, `subscribeTrades`), and `deskClient` (`src/depth.js`):
 *   - columns / newColumns: Array<{ observed, seq, kb, v: Float32Array|number[]|Record<string,number>, mid, bestBid?, bestAsk?, far?: { step, bids, asks } }>
 *   - snapshot?: { bids: Array<[price, qty]>, asks: Array<[price, qty]>, t?: number }
 *   - bubbles / trades / prints / items: Array<{ t|time, price|px, buyVol?, sellVol?, qty?, vol?, size?, side?, m?, ask_bid?, bid?, ask? }>
 *   - cvd: Array<{ t|time, buyVol, sellVol, delta?, cvd? }>
 */

import { HeatmapProRenderer } from './renderer.js';

const BUCKET_EPS = 1e-9;

function roundKeyPrice(v) {
  return Number(Number(v).toPrecision(12));
}

/**
 * Normalizes epoch timestamps (seconds or milliseconds) into epoch milliseconds.
 */
export function normalizeTimestampMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n < 1e12 ? Math.round(n * 1000) : n;
}

/**
 * Normalizes trade aggressor side across Binance/Upbit/Kiwoom/Alpaca/MarketDesk formats.
 * Returns 'buy' | 'sell' | null.
 */
export function normalizeTradeSide(side, raw = null) {
  if (typeof side === 'string') {
    const s = side.trim().toLowerCase();
    if (s === 'buy' || s === 'ask' || s === 'b' || s === '+' || s === 'up') return 'buy';
    if (s === 'sell' || s === 'bid' || s === 's' || s === '-' || s === 'down') return 'sell';
  }
  if (raw && typeof raw === 'object') {
    if (typeof raw.m === 'boolean') return raw.m ? 'sell' : 'buy';
    if (typeof raw.ask_bid === 'string') {
      const ab = raw.ask_bid.trim().toUpperCase();
      if (ab === 'BID') return 'buy';
      if (ab === 'ASK') return 'sell';
    }
    const px = Number(raw.price ?? raw.px ?? raw.p);
    const bid = Number(raw.bid);
    const ask = Number(raw.ask);
    if (Number.isFinite(px) && px > 0 && Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask > 0) {
      if (px >= ask) return 'buy';
      if (px <= bid) return 'sell';
      return px >= (bid + ask) / 2 ? 'buy' : 'sell';
    }
  }
  return null;
}

/**
 * Coerces a Float32Array, Array, TypedArray, or JSON-serialized TypedArray
 * plain object (e.g. `{"0": 12.5, "1": 0, ...}` produced by `JSON.stringify(Float32Array)`)
 * back into a dense Float32Array.
 */
export function coerceFloat32Array(raw) {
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
      if (Number.isInteger(idx) && idx >= 0 && idx > maxIdx) {
        maxIdx = idx;
      }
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

function normalizeFarPayload(far) {
  if (!far || typeof far !== 'object') return null;
  const step = Number(far.step);
  if (!Number.isFinite(step) || !(step > 0)) return null;
  const bids = Array.isArray(far.bids) ? far.bids : [];
  const asks = Array.isArray(far.asks) ? far.asks : [];
  if (bids.length === 0 && asks.length === 0) return null;
  return { step, bids, asks };
}

function extractBestBidAsk(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { bestBid: NaN, bestAsk: NaN };
  }
  const bestBid = Number(snapshot.bids?.[0]?.[0]);
  const bestAsk = Number(snapshot.asks?.[0]?.[0]);
  return {
    bestBid: Number.isFinite(bestBid) && bestBid > 0 ? bestBid : NaN,
    bestAsk: Number.isFinite(bestAsk) && bestAsk > 0 ? bestAsk : NaN,
  };
}

/**
 * Normalizes pre-aggregated bubbles or raw MarketDesk trade ticks into
 * 1-second `(secMs, price)` bubble objects `{ t, price, buyVol, sellVol }`.
 */
export function aggregateTradesToBubbles(rawTrades, { bucket = 0, lastPriceRef = null, seenTradeIds = null } = {}) {
  if (!Array.isArray(rawTrades) || rawTrades.length === 0) return [];
  const step = Number.isFinite(Number(bucket)) && Number(bucket) > 0 ? Number(bucket) : 0;
  const byKey = new Map();
  let prevPrice = Number.isFinite(Number(lastPriceRef?.price)) ? Number(lastPriceRef.price) : NaN;
  let prevSide = lastPriceRef?.side || 'buy';

  for (let i = 0; i < rawTrades.length; i++) {
    const tr = rawTrades[i];
    if (!tr || typeof tr !== 'object') continue;
    const tMs = normalizeTimestampMs(tr.t ?? tr.time ?? tr.observed ?? tr.ts ?? tr.T);
    const rawPrice = Number(tr.price ?? tr.px ?? tr.p);
    if (!Number.isFinite(tMs) || !Number.isFinite(rawPrice) || !(rawPrice > 0)) continue;

    const hasExplicitSplit = tr.buyVol !== undefined || tr.sellVol !== undefined;
    let buyVol = 0;
    let sellVol = 0;
    let bucketT = tMs;
    let bucketPrice = roundKeyPrice(rawPrice);

    if (hasExplicitSplit) {
      buyVol = Number.isFinite(Number(tr.buyVol)) && Number(tr.buyVol) > 0 ? Number(tr.buyVol) : 0;
      sellVol = Number.isFinite(Number(tr.sellVol)) && Number(tr.sellVol) > 0 ? Number(tr.sellVol) : 0;
      if (!(buyVol + sellVol > 0)) continue;
    } else {
      if (seenTradeIds instanceof Set) {
        const rawId = tr.id ?? tr.tradeId ?? tr.a ?? tr.sequential_id;
        if (rawId !== undefined && rawId !== null && rawId !== '') {
          const idKey = String(rawId);
          if (seenTradeIds.has(idKey)) continue;
          seenTradeIds.add(idKey);
          if (seenTradeIds.size > 20000) {
            let excess = seenTradeIds.size - 16000;
            for (const oldId of seenTradeIds) {
              seenTradeIds.delete(oldId);
              if (--excess <= 0) break;
            }
          }
        }
      }
      const qty = Number(tr.qty ?? tr.vol ?? tr.size ?? tr.ltq ?? tr.q);
      if (!Number.isFinite(qty) || !(qty > 0)) continue;
      let side = normalizeTradeSide(tr.side, tr);
      if (!side) {
        if (Number.isFinite(prevPrice)) {
          if (rawPrice > prevPrice) side = 'buy';
          else if (rawPrice < prevPrice) side = 'sell';
          else side = prevSide;
        } else {
          side = prevSide;
        }
      }
      prevSide = side;
      prevPrice = rawPrice;
      if (side === 'buy') buyVol = qty;
      else sellVol = qty;
      bucketT = Math.floor(tMs / 1000) * 1000;
      if (step > 0) {
        bucketPrice = roundKeyPrice(Math.floor(rawPrice / step + BUCKET_EPS) * step);
      }
    }

    const key = `${bucketT}:${bucketPrice}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.buyVol += buyVol;
      existing.sellVol += sellVol;
    } else {
      byKey.set(key, {
        t: bucketT,
        price: bucketPrice,
        buyVol,
        sellVol,
      });
    }
  }

  if (lastPriceRef && typeof lastPriceRef === 'object' && Number.isFinite(prevPrice)) {
    lastPriceRef.price = prevPrice;
    lastPriceRef.side = prevSide;
  }

  return [...byKey.values()].sort((a, b) => a.t - b.t || a.price - b.price);
}

/**
 * Derives a chronological 1-second volume + CVD series from bubble objects.
 */
export function deriveCvdFromBubbles(bubbles) {
  if (!Array.isArray(bubbles) || bubbles.length === 0) return [];
  const bySec = new Map();
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    if (!b || typeof b !== 'object') continue;
    const tMs = normalizeTimestampMs(b.t ?? b.time);
    if (!Number.isFinite(tMs)) continue;
    const sec = Math.floor(tMs / 1000) * 1000;
    const buy = Number.isFinite(Number(b.buyVol)) && Number(b.buyVol) > 0 ? Number(b.buyVol) : 0;
    const sell = Number.isFinite(Number(b.sellVol)) && Number(b.sellVol) > 0 ? Number(b.sellVol) : 0;
    if (!(buy + sell > 0)) continue;
    let entry = bySec.get(sec);
    if (!entry) {
      entry = { t: sec, buyVol: 0, sellVol: 0 };
      bySec.set(sec, entry);
    }
    entry.buyVol += buy;
    entry.sellVol += sell;
  }
  const secs = [...bySec.keys()].sort((a, b) => a - b);
  const out = [];
  let running = 0;
  for (let i = 0; i < secs.length; i++) {
    const e = bySec.get(secs[i]);
    const delta = e.buyVol - e.sellVol;
    running += delta;
    out.push({ t: e.t, buyVol: e.buyVol, sellVol: e.sellVol, delta, cvd: running });
  }
  return out;
}

export function normalizeMarketDeskPayload(ev = {}, fallbackBucket = 1) {
  const fromHistory = ev?.fromHistory === true;
  const hasNewColumns = Array.isArray(ev?.newColumns) && ev.newColumns.length > 0;
  const isSnapshot = ev?.kind === 'snapshot'
    || fromHistory
    || (Array.isArray(ev?.columns) && !hasNewColumns);
  const isIncremental = hasNewColumns && !fromHistory && ev?.kind !== 'snapshot';

  const rawCols = isIncremental
    ? ev.newColumns
    : Array.isArray(ev?.columns)
      ? ev.columns
      : ev?.column
        ? [ev.column]
        : [];

  const inferredColBucket = rawCols.length > 0 && Number(rawCols[0]?.bucket) > 0
    ? Number(rawCols[0].bucket)
    : 0;
  const bucket = Number(ev?.bucket) > 0
    ? Number(ev.bucket)
    : (inferredColBucket > 0 ? inferredColBucket : fallbackBucket);

  const { bestBid: snapBestBid, bestAsk: snapBestAsk } = extractBestBidAsk(ev?.snapshot);

  const snapshots = [];
  for (let i = 0; i < rawCols.length; i++) {
    const col = rawCols[i];
    if (!col || typeof col !== 'object') continue;
    const v = coerceFloat32Array(col.v);
    if (!v || v.length === 0) continue;
    const t = normalizeTimestampMs(col.observed ?? col.t ?? col.time);
    if (!Number.isFinite(t)) continue;
    const colBucket = Number(col.bucket) > 0 ? Number(col.bucket) : bucket;
    const isLast = i === rawCols.length - 1;
    const colBestBid = Number.isFinite(Number(col.bestBid)) && Number(col.bestBid) > 0
      ? Number(col.bestBid)
      : (isLast && Number.isFinite(snapBestBid) ? snapBestBid : undefined);
    const colBestAsk = Number.isFinite(Number(col.bestAsk)) && Number(col.bestAsk) > 0
      ? Number(col.bestAsk)
      : (isLast && Number.isFinite(snapBestAsk) ? snapBestAsk : undefined);

    snapshots.push({
      t,
      seq: col.seq,
      bucket: colBucket,
      kb: col.kb,
      v,
      mid: col.mid,
      bestBid: colBestBid,
      bestAsk: colBestAsk,
      far: normalizeFarPayload(col.far),
    });
  }

  // Fallback for raw depth snapshots (e.g. getDepth / subscribeDepth / KR broker accept)
  if (snapshots.length === 0) {
    const rawBook = ev?.snapshot && (Array.isArray(ev.snapshot.bids) || Array.isArray(ev.snapshot.asks))
      ? ev.snapshot
      : (Array.isArray(ev?.bids) || Array.isArray(ev?.asks))
        ? ev
        : null;
    if (rawBook && (rawBook.bids?.length || rawBook.asks?.length)) {
      const rawT = normalizeTimestampMs(rawBook.t ?? rawBook.observedAt ?? ev?.t ?? ev?.observedAt);
      const t = Number.isFinite(rawT) ? rawT : Date.now();
      snapshots.push({
        t,
        bucket,
        bids: Array.isArray(rawBook.bids) ? rawBook.bids : [],
        asks: Array.isArray(rawBook.asks) ? rawBook.asks : [],
      });
    }
  }

  const lastColBubbles = rawCols.length > 0 && Array.isArray(rawCols[rawCols.length - 1]?.bubbles)
    ? rawCols[rawCols.length - 1].bubbles
    : [];

  const rawTrades = Array.isArray(ev?.bubbles) && ev.bubbles.length > 0
    ? ev.bubbles
    : Array.isArray(ev?.trades) && ev.trades.length > 0
      ? ev.trades
      : Array.isArray(ev?.prints) && ev.prints.length > 0
        ? ev.prints
        : Array.isArray(ev?.items) && ev.items.length > 0
          ? ev.items
          : lastColBubbles;

  const trades = aggregateTradesToBubbles(rawTrades, { bucket });

  const rawCvd = Array.isArray(ev?.cvd) ? ev.cvd : [];
  const cvd = [];
  for (let i = 0; i < rawCvd.length; i++) {
    const pt = rawCvd[i];
    if (!pt || typeof pt !== 'object') continue;
    const t = normalizeTimestampMs(pt.t ?? pt.time);
    if (!Number.isFinite(t)) continue;
    const buyVol = Number.isFinite(Number(pt.buyVol)) && Number(pt.buyVol) > 0 ? Number(pt.buyVol) : 0;
    const sellVol = Number.isFinite(Number(pt.sellVol)) && Number(pt.sellVol) > 0 ? Number(pt.sellVol) : 0;
    const delta = Number.isFinite(Number(pt.delta)) ? Number(pt.delta) : buyVol - sellVol;
    const hasCvd = Number.isFinite(Number(pt.cvd));
    cvd.push({
      t,
      buyVol,
      sellVol,
      delta,
      ...(hasCvd ? { cvd: Number(pt.cvd) } : {}),
    });
  }

  const resolvedCvd = cvd.length > 0 ? cvd : (trades.length > 0 ? deriveCvdFromBubbles(trades) : []);
  const cvdDerived = cvd.length === 0 && resolvedCvd.length > 0;

  return {
    bucket,
    snapshots,
    trades,
    cvd: resolvedCvd,
    cvdDerived,
    isSnapshot,
    isIncremental,
    fromHistory,
    accumulateTrades: ev?.accumulateTrades === true,
  };
}

function mergeSnapshotsByTime(existing, incoming, { preferIncoming = false } = {}) {
  const byTime = new Map();
  if (Array.isArray(existing)) {
    for (let i = 0; i < existing.length; i++) {
      const s = existing[i];
      if (s && Number.isFinite(s.t)) byTime.set(s.t, s);
    }
  }
  if (Array.isArray(incoming)) {
    for (let i = 0; i < incoming.length; i++) {
      const s = incoming[i];
      if (!s || !Number.isFinite(s.t)) continue;
      const prev = byTime.get(s.t);
      if (!prev || preferIncoming) {
        byTime.set(s.t, s);
      } else if (!prev.far && s.far) {
        byTime.set(s.t, s);
      }
    }
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

function mergeTradesDeduplicated(existing, incoming, maxTrades, replaceAll, accumulate = false) {
  const byKey = new Map();
  if (!replaceAll && Array.isArray(existing)) {
    for (let i = 0; i < existing.length; i++) {
      const tr = existing[i];
      if (!tr) continue;
      const t = Number(tr.t);
      const price = Number(tr.price);
      if (!Number.isFinite(t) || !Number.isFinite(price)) continue;
      byKey.set(`${t}:${roundKeyPrice(price)}`, {
        t,
        price: roundKeyPrice(price),
        buyVol: Number.isFinite(Number(tr.buyVol)) && Number(tr.buyVol) > 0 ? Number(tr.buyVol) : 0,
        sellVol: Number.isFinite(Number(tr.sellVol)) && Number(tr.sellVol) > 0 ? Number(tr.sellVol) : 0,
      });
    }
  }
  for (let i = 0; i < incoming.length; i++) {
    const tr = incoming[i];
    if (!tr) continue;
    const t = Number(tr.t);
    const price = Number(tr.price);
    if (!Number.isFinite(t) || !Number.isFinite(price)) continue;
    const key = `${t}:${roundKeyPrice(price)}`;
    const incBuy = Number.isFinite(Number(tr.buyVol)) && Number(tr.buyVol) > 0 ? Number(tr.buyVol) : 0;
    const incSell = Number.isFinite(Number(tr.sellVol)) && Number(tr.sellVol) > 0 ? Number(tr.sellVol) : 0;
    const prev = byKey.get(key);
    if (prev && accumulate) {
      prev.buyVol += incBuy;
      prev.sellVol += incSell;
    } else {
      byKey.set(key, { t, price: roundKeyPrice(price), buyVol: incBuy, sellVol: incSell });
    }
  }
  const merged = [...byKey.values()].sort((a, b) => Number(a.t) - Number(b.t) || Number(a.price) - Number(b.price));
  return merged.length > maxTrades ? merged.slice(merged.length - maxTrades) : merged;
}

function mergeCvdDeduplicated(existing, incoming, maxPoints, replaceAll, { recomputeCumulative = false, preferIncoming = true } = {}) {
  const byTime = new Map();
  if (!replaceAll && Array.isArray(existing)) {
    for (let i = 0; i < existing.length; i++) {
      const pt = existing[i];
      if (pt && Number.isFinite(Number(pt.t))) byTime.set(Number(pt.t), pt);
    }
  }
  for (let i = 0; i < incoming.length; i++) {
    const pt = incoming[i];
    if (!pt || !Number.isFinite(Number(pt.t))) continue;
    const t = Number(pt.t);
    if (preferIncoming || !byTime.has(t)) {
      byTime.set(t, pt);
    }
  }
  const sorted = [...byTime.values()].sort((a, b) => Number(a.t) - Number(b.t));
  const out = [];
  let running = 0;
  for (let i = 0; i < sorted.length; i++) {
    const pt = sorted[i];
    const buyVol = Number.isFinite(Number(pt.buyVol)) && Number(pt.buyVol) > 0 ? Number(pt.buyVol) : 0;
    const sellVol = Number.isFinite(Number(pt.sellVol)) && Number(pt.sellVol) > 0 ? Number(pt.sellVol) : 0;
    const delta = Number.isFinite(Number(pt.delta)) ? Number(pt.delta) : buyVol - sellVol;
    const cvd = (!recomputeCumulative && Number.isFinite(Number(pt.cvd)))
      ? Number(pt.cvd)
      : running + delta;
    running = cvd;
    out.push({ t: Number(pt.t), buyVol, sellVol, delta, cvd });
  }
  return out.length > maxPoints ? out.slice(out.length - maxPoints) : out;
}

/**
 * Drop-in mount helper for MarketDesk's bottom depth panel or detached window.
 */
export function mountHeatmapPro(container, options = {}) {
  const renderer = new HeatmapProRenderer(container, options);
  const lastTradeRef = { price: NaN, side: 'buy' };
  const seenTradeIds = new Set();
  const tradesByKey = new Map();
  let tradesLastT = -Infinity;
  let tradesLastPrice = -Infinity;
  const cvdBySec = new Map();
  let cvdBase = 0;
  let hasServerCvd = false;

  function applyTradesToStore(incoming, maxTrades, replaceAll, accumulate) {
    if (replaceAll) {
      tradesByKey.clear();
      tradesLastT = -Infinity;
      tradesLastPrice = -Infinity;
    }
    let needsSort = false;
    for (let i = 0; i < incoming.length; i++) {
      const tr = incoming[i];
      if (!tr) continue;
      const t = Number(tr.t);
      const price = roundKeyPrice(tr.price);
      if (!Number.isFinite(t) || !Number.isFinite(price)) continue;
      const key = `${t}:${price}`;
      const incBuy = Number.isFinite(Number(tr.buyVol)) && Number(tr.buyVol) > 0 ? Number(tr.buyVol) : 0;
      const incSell = Number.isFinite(Number(tr.sellVol)) && Number(tr.sellVol) > 0 ? Number(tr.sellVol) : 0;
      const prev = tradesByKey.get(key);
      if (prev) {
        if (accumulate) {
          prev.buyVol += incBuy;
          prev.sellVol += incSell;
        } else {
          prev.buyVol = incBuy;
          prev.sellVol = incSell;
        }
      } else {
        if (t < tradesLastT || (t === tradesLastT && price < tradesLastPrice)) {
          needsSort = true;
        } else {
          tradesLastT = t;
          tradesLastPrice = price;
        }
        tradesByKey.set(key, { t, price, buyVol: incBuy, sellVol: incSell });
      }
    }

    if (needsSort) {
      const sorted = [...tradesByKey.values()].sort((a, b) => a.t - b.t || a.price - b.price);
      const sliced = sorted.length > maxTrades ? sorted.slice(sorted.length - maxTrades) : sorted;
      tradesByKey.clear();
      for (let i = 0; i < sliced.length; i++) {
        const it = sliced[i];
        tradesByKey.set(`${it.t}:${it.price}`, it);
      }
      const tail = sliced.length > 0 ? sliced[sliced.length - 1] : null;
      tradesLastT = tail ? tail.t : -Infinity;
      tradesLastPrice = tail ? tail.price : -Infinity;
      return sliced;
    }

    if (tradesByKey.size > maxTrades) {
      let excess = tradesByKey.size - maxTrades;
      for (const k of tradesByKey.keys()) {
        tradesByKey.delete(k);
        if (--excess <= 0) break;
      }
    }
    return [...tradesByKey.values()];
  }

  function updateDerivedCvd(incomingTrades, maxCvd, { replaceAll = false, accumulate = false, fromHistory = false } = {}) {
    if (replaceAll) {
      cvdBySec.clear();
      cvdBase = 0;
    }
    const incomingBySec = new Map();
    for (let i = 0; i < incomingTrades.length; i++) {
      const b = incomingTrades[i];
      if (!b) continue;
      const tMs = normalizeTimestampMs(b.t ?? b.time);
      if (!Number.isFinite(tMs)) continue;
      const sec = Math.floor(tMs / 1000) * 1000;
      const buy = Number.isFinite(Number(b.buyVol)) && Number(b.buyVol) > 0 ? Number(b.buyVol) : 0;
      const sell = Number.isFinite(Number(b.sellVol)) && Number(b.sellVol) > 0 ? Number(b.sellVol) : 0;
      if (!(buy + sell > 0)) continue;
      let entry = incomingBySec.get(sec);
      if (!entry) {
        entry = { t: sec, buyVol: 0, sellVol: 0 };
        incomingBySec.set(sec, entry);
      }
      entry.buyVol += buy;
      entry.sellVol += sell;
    }

    for (const [sec, inc] of incomingBySec) {
      const prev = cvdBySec.get(sec);
      if (prev) {
        if (accumulate) {
          prev.buyVol += inc.buyVol;
          prev.sellVol += inc.sellVol;
        } else if (!fromHistory) {
          prev.buyVol = inc.buyVol;
          prev.sellVol = inc.sellVol;
        }
      } else {
        cvdBySec.set(sec, { t: sec, buyVol: inc.buyVol, sellVol: inc.sellVol });
      }
    }

    const secs = [...cvdBySec.keys()].sort((a, b) => a - b);
    if (secs.length > maxCvd) {
      const evictCount = secs.length - maxCvd;
      for (let i = 0; i < evictCount; i++) {
        const oldSec = secs[i];
        const evicted = cvdBySec.get(oldSec);
        cvdBySec.delete(oldSec);
        if (evicted) {
          cvdBase += evicted.buyVol - evicted.sellVol;
        }
      }
      secs.splice(0, evictCount);
    }

    const out = new Array(secs.length);
    let running = cvdBase;
    for (let i = 0; i < secs.length; i++) {
      const e = cvdBySec.get(secs[i]);
      const delta = e.buyVol - e.sellVol;
      running += delta;
      out[i] = { t: e.t, buyVol: e.buyVol, sellVol: e.sellVol, delta, cvd: running };
    }
    return out;
  }

  function ingestEvent(ev) {
    if (!ev || renderer._destroyed) return;
    const {
      bucket,
      snapshots,
      trades,
      cvd,
      cvdDerived,
      isSnapshot,
      isIncremental,
      fromHistory,
      accumulateTrades,
    } = normalizeMarketDeskPayload(ev, renderer.options.bucket);

    const prevBucket = renderer.options.bucket;
    const sameBucket = !(prevBucket > 0) || !(bucket > 0)
      || Math.abs(prevBucket - bucket) <= Math.max(1e-12, Math.max(prevBucket, bucket) * 1e-6);
    if (bucket > 0) renderer.options.bucket = bucket;

    const existingSnaps = renderer.snapshots;
    const maxSnapshots = renderer.options.maxSnapshots || 4000;
    const maxTrades = renderer.options.maxTrades || 8000;
    const maxCvd = renderer.options.maxCvdPoints || maxSnapshots;
    const forceReplace = ev?.replace === true;

    if (snapshots.length > 0) {
      if (fromHistory && existingSnaps.length > 0 && !forceReplace) {
        // Merge stored history with existing snapshots by timestamp so no history columns are dropped
        const combined = mergeSnapshotsByTime(existingSnaps, snapshots, { preferIncoming: false });
        if (combined.length > existingSnaps.length || combined[0].t < existingSnaps[0].t) {
          renderer.setSnapshots(combined, { bucket });
        }
      } else if (isSnapshot) {
        if (existingSnaps.length > 0 && sameBucket && !forceReplace) {
          // Merge short initial/resync snapshot into existing history instead of wiping it
          const combined = mergeSnapshotsByTime(existingSnaps, snapshots, { preferIncoming: true });
          const trimmed = combined.length > maxSnapshots
            ? combined.slice(combined.length - maxSnapshots)
            : combined;
          renderer.setSnapshots(trimmed, { bucket });
        } else {
          renderer.setSnapshots(snapshots, { bucket });
        }
      } else if (isIncremental || existingSnaps.length > 0) {
        let lastT = existingSnaps.length > 0 ? existingSnaps[existingSnaps.length - 1].t : -Infinity;
        let pushed = false;
        for (let i = 0; i < snapshots.length; i++) {
          const s = snapshots[i];
          if (s.t <= lastT) continue;
          renderer.pushSnapshot(s);
          lastT = s.t;
          pushed = true;
        }
        if (!pushed && snapshots.length > 0 && existingSnaps.length === 0) {
          renderer.setSnapshots(snapshots, { bucket });
        }
      } else {
        renderer.setSnapshots(snapshots, { bucket });
      }
    }

    if (trades.length > 0) {
      const replaceAll = forceReplace;
      const mergedTrades = applyTradesToStore(trades, maxTrades, replaceAll, accumulateTrades);
      renderer.setTrades(mergedTrades);
    }

    if (cvd.length > 0) {
      if (cvdDerived && trades.length > 0) {
        if (!hasServerCvd) {
          const replaceAll = forceReplace;
          const derived = updateDerivedCvd(trades, maxCvd, {
            replaceAll,
            accumulate: accumulateTrades,
            fromHistory,
          });
          renderer.setCvdSeries(derived);
        }
      } else {
        hasServerCvd = true;
        const replaceAll = forceReplace;
        const mergedCvd = mergeCvdDeduplicated(renderer.cvdSeries, cvd, maxCvd, replaceAll, {
          recomputeCumulative: fromHistory && renderer.cvdSeries.length > 0,
          preferIncoming: !fromHistory,
        });
        cvdBySec.clear();
        if (mergedCvd.length > 0) {
          cvdBase = mergedCvd[0].cvd - mergedCvd[0].delta;
          for (let i = 0; i < mergedCvd.length; i++) {
            const pt = mergedCvd[i];
            cvdBySec.set(pt.t, { t: pt.t, buyVol: pt.buyVol, sellVol: pt.sellVol });
          }
        }
        renderer.setCvdSeries(mergedCvd);
      }
    }
  }

  function ingestTrades(rawTrades, { bucket = renderer.options.bucket, fromHistory = false, accumulate = !fromHistory } = {}) {
    if (!Array.isArray(rawTrades) || rawTrades.length === 0 || renderer._destroyed) return;
    // Single-source guard: once authoritative server bubbles/CVD have been received via heatmap hub,
    // ignore client-side trade ingestion so bubbles and CVD never double-count or oscillate.
    if (hasServerCvd) return;
    const bubbles = aggregateTradesToBubbles(rawTrades, { bucket, lastPriceRef: lastTradeRef, seenTradeIds });
    if (bubbles.length === 0) return;
    ingestEvent({
      bucket,
      bubbles,
      fromHistory,
      accumulateTrades: accumulate,
    });
  }

  function resetData() {
    if (renderer._destroyed) return;
    renderer.snapshots = [];
    renderer.trades = [];
    renderer.cvdSeries = [];
    lastTradeRef.price = NaN;
    lastTradeRef.side = 'buy';
    seenTradeIds.clear();
    tradesByKey.clear();
    tradesLastT = -Infinity;
    tradesLastPrice = -Infinity;
    cvdBySec.clear();
    cvdBase = 0;
    hasServerCvd = false;
    renderer.normalizer.reset();
    renderer.fitView();
  }

  return {
    renderer,
    ingestEvent,
    ingestTrades,
    resetData,
    setOptions: partial => renderer.setOptions(partial),
    resize: (w, h) => renderer.resize(w, h),
    fitView: () => renderer.fitView(),
    getMetrics: () => renderer.getMetrics(),
    getSnapshotCount: () => renderer.snapshots.length,
    getTradeCount: () => renderer.trades.length,
    getCvdCount: () => renderer.cvdSeries.length,
    getEarliestTime: () => (renderer.snapshots.length > 0 ? renderer.snapshots[0].t : null),
    destroy: () => {
      seenTradeIds.clear();
      tradesByKey.clear();
      cvdBySec.clear();
      tradesLastT = -Infinity;
      tradesLastPrice = -Infinity;
      cvdBase = 0;
      hasServerCvd = false;
      renderer.destroy();
    },
  };
}
