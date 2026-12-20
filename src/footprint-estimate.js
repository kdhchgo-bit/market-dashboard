// "Estimated (tick rule)" footprint for bars whose real trades have not arrived yet.
// Client-side display data only: it is never merged into real footprint bars, caches, CVD or alerts.
//
// Rule (TradingView-style lower-timeframe classification):
//   sub-bar close > open -> buy, close < open -> sell, equal -> direction against the previous close,
//   still equal -> carry the previous classification.
// Sub-bar volume is spread over the price rows inside that sub-bar's own low..high range.
// Totals are the kline volumes unchanged.
import { bucketPrice } from 'openalgo-charts/profile';

/** Real trades replace the estimate once they reach this share of the kline volume. */
export const ESTIMATE_REAL_RATIO_CLOSED = 0.98;
export const ESTIMATE_REAL_RATIO_OPEN = 0.95;

export const FOOTPRINT_ESTIMATE_METHODS = Object.freeze(['taker', 'tick']);
export const DEFAULT_FOOTPRINT_ESTIMATE_METHOD = 'taker';

export function normalizeEstimateMethod(method) {
  return method === 'tick' ? 'tick' : DEFAULT_FOOTPRINT_ESTIMATE_METHOD;
}

const CONTEXT_SUB_BARS = 30;
const MAX_WANTED_SUB_BARS = 30_000;
const TAIL_REFRESH_SEC = 15;
const ERROR_BACKOFF_SEC = 15;
const MAX_ROWS_PER_SUB_BAR = 2000;

export function supportsFootprintEstimate(market) {
  return market === 'crypto' || market === 'spot';
}

export function isEstimableInterval(periodSec) {
  return Number.isFinite(periodSec) && periodSec >= 60 && periodSec <= 86400;
}

/** Spot offers 1s klines (used for 1m charts); futures klines start at 1m. */
export function estimateSubSeconds(market, periodSec) {
  return market === 'spot' && periodSec <= 60 ? 1 : 60;
}

/** Base price step used before any real footprint bar exists (mirrors the engine's crypto step). */
export function estimateBaseStep(price) {
  return Number.isFinite(price) && price > 0 ? 10 ** (Math.floor(Math.log10(price)) - 4) : 1;
}

/** rows: [[time, open, high, low, close, volume]] sorted by time. Returns one side per row. */
export function classifySubBars(rows, step = 60) {
  const sides = new Array(rows.length);
  let prevTime;
  let prevClose;
  let prevSide;
  for (let i = 0; i < rows.length; i++) {
    const [time, open, , , close] = rows[i];
    if (prevTime !== undefined && time - prevTime > step) prevClose = prevSide = undefined;
    let side;
    if (close > open) side = 'buy';
    else if (close < open) side = 'sell';
    else if (prevClose !== undefined && close > prevClose) side = 'buy';
    else if (prevClose !== undefined && close < prevClose) side = 'sell';
    else side = prevSide ?? 'split'; // no earlier direction at all: do not invent one
    sides[i] = side;
    if (side !== 'split') prevSide = side;
    prevTime = time;
    prevClose = close;
  }
  return sides;
}

/** Spread qty over the rows (centred on their price) that the low..high range overlaps. */
export function distributeOverRange(low, high, qty, rowSize) {
  const first = bucketPrice(low, rowSize);
  const last = bucketPrice(high, rowSize);
  const count = Math.round((last - first) / rowSize) + 1;
  if (!(high > low) || count <= 1 || count > MAX_ROWS_PER_SUB_BAR) {
    return [[count > MAX_ROWS_PER_SUB_BAR ? bucketPrice((low + high) / 2, rowSize) : first, qty]];
  }
  const parts = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    const price = bucketPrice(first + i * rowSize, rowSize);
    const overlap = Math.min(high, price + rowSize / 2) - Math.max(low, price - rowSize / 2);
    if (overlap > 0) {
      parts.push([price, overlap]);
      total += overlap;
    }
  }
  if (!(total > 0)) return [[first, qty]];
  return parts.map(([price, overlap]) => [price, qty * (overlap / total)]);
}

/**
 * Price rows only carry information when traded sub-bars cover different ranges. One sub-bar (or several
 * with the identical range) is just an even spread of the total over that range.
 */
function hasPriceProfile(rows) {
  let first;
  for (const row of rows) {
    if (!(row[5] > 0)) continue;
    if (!first) first = row;
    else if (row[2] !== first[2] || row[3] !== first[3]) return true;
  }
  return false;
}

export function buildEstimateBar(time, rows, sides, rowSize, { method = DEFAULT_FOOTPRINT_ESTIMATE_METHOD } = {}) {
  if (!rows.length || !(rowSize > 0)) return null;
  const resolvedMethod = normalizeEstimateMethod(method);
  const cells = new Map();
  let volume = 0;
  let buyVolume = 0;
  let sellVolume = 0;
  let high = -Infinity;
  let low = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const [, , h, l, , v, rawTakerBuy] = rows[i];
    if (h > high) high = h;
    if (l < low) low = l;
    if (!(v > 0)) continue;
    const hasTakerBuy = resolvedMethod === 'taker' && Number.isFinite(rawTakerBuy) && rawTakerBuy >= 0;
    const buy = hasTakerBuy
      ? Math.min(v, rawTakerBuy)
      : (sides[i] === 'buy' ? v : sides[i] === 'sell' ? 0 : v / 2);
    const sell = v - buy;
    volume += v;
    buyVolume += buy;
    sellVolume += sell;
    for (const [price, share] of distributeOverRange(l, h, v, rowSize)) {
      let cell = cells.get(price);
      if (!cell) cells.set(price, cell = { price, bidVol: 0, askVol: 0 });
      cell.askVol += share * (buy / v);
      cell.bidVol += share * (sell / v);
    }
  }
  if (!(volume > 0)) return null;
  return {
    estimated: true,
    time,
    rowSize,
    cells: [...cells.values()].sort((a, b) => b.price - a.price),
    // A single row holds the whole total, so there is nothing invented to hide.
    profileUnknown: cells.size > 1 && !hasPriceProfile(rows),
    volume,
    buyVolume,
    sellVolume,
    delta: buyVolume - sellVolume,
    open: rows[0][1],
    high,
    low,
    close: rows.at(-1)[4],
  };
}

export function footprintBarVolume(bar) {
  let total = 0;
  for (const c of bar?.cells ?? []) total += (c.bidVol ?? 0) + (c.askVol ?? 0);
  return total;
}

/**
 * Decide which bars show the estimate. Real data wins once it covers the kline volume;
 * a partly received bar shows the estimate (full kline total) with its real coverage, never a mix.
 */
export function selectEstimateBars(estimates, realBars = []) {
  const realByTime = new Map();
  for (const bar of realBars) if (bar) realByTime.set(bar.time, bar);
  const out = [];
  for (const est of estimates) {
    const real = realByTime.get(est.time);
    const realVolume = real && !real.zeroTrade ? footprintBarVolume(real) : 0;
    const ratio = est.final ? ESTIMATE_REAL_RATIO_CLOSED : ESTIMATE_REAL_RATIO_OPEN;
    if (realVolume >= est.volume * ratio) continue;
    out.push({ ...est, realCoverage: realVolume / est.volume });
  }
  return out;
}

/** 진행 중인 봉: 하위 봉 갱신(15초)보다 앞선 차트 봉의 가격·거래량을 같은 틱 규칙으로 덧붙인다. */
function extendWithLiveCandle(bar, candle, sorted, a, b, rowSize, method) {
  const { close, high, low, volume } = candle ?? {};
  if (![close, high, low].every(Number.isFinite)) return bar;
  const rest = Number.isFinite(volume) ? Math.max(0, volume - bar.volume) : 0;
  if (!(rest > 0) && high <= bar.high && low >= bar.low && close === bar.close) return bar;
  const last = bar.close;
  const extra = [bar.time, last, Math.max(last, close, high > bar.high ? high : last), Math.min(last, close, low < bar.low ? low : last), close, rest];
  const side = close > last ? 'buy' : close < last ? 'sell' : sorted.sides[b - 1] ?? 'split';
  const next = buildEstimateBar(bar.time, [...sorted.rows.slice(a, b), extra], [...sorted.sides.slice(a, b), side], rowSize, { method });
  if (!next) return bar;
  // The appended live remainder is synthetic: only loaded sub-bars can reveal a price profile.
  const profileUnknown = next.cells.length > 1 && !hasPriceProfile(sorted.rows.slice(a, b));
  return { ...next, profileUnknown, final: false, subSeconds: bar.subSeconds, estimateMethod: bar.estimateMethod };
}

function lowerBound(rows, time) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Pick the span of sub-bars to keep loaded: every chart bar if small enough, otherwise around the view. */
export function resolveWantedSpan({ candles, periodSec, visible, step, nowSec }) {
  if (!candles?.length) return null;
  const max = MAX_WANTED_SUB_BARS * step;
  const end = t => Math.min(t + periodSec, nowSec + 1);
  let from = candles[0].time;
  let lastBarTime = candles.at(-1).time;
  let to = end(lastBarTime);
  if (to - from > max) {
    const last = candles.length - 1;
    const clamp = i => Math.max(0, Math.min(last, i));
    const vf = visible ? clamp(Math.floor(visible.from)) : last;
    const vt = visible ? clamp(Math.ceil(visible.to)) : last;
    const pad = Math.max(1, vt - vf);
    from = candles[clamp(vf - Math.ceil(pad / 4))].time;
    lastBarTime = candles[clamp(vt + Math.ceil(pad / 4))].time;
    to = end(lastBarTime);
    if (to - from > max) from = to - max;
  }
  return to > from ? { from, to, lastBarTime } : null;
}

export function createFootprintEstimator({
  fetchKlines,
  onUpdate,
  nowSec = () => Date.now() / 1000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let key = '';
  let generation = 0;
  let controller = null;
  let retryTimer = null;
  let destroyed = false;
  let store; let lo; let hi; let finalTo; let floor; let lastTailAt; let blockedUntil; let unsupported; let version;
  let sorted = null;
  let barCache = new Map();

  function reset() {
    generation += 1;
    controller?.abort();
    controller = null;
    if (retryTimer) clearTimer(retryTimer);
    retryTimer = null;
    store = new Map();
    lo = hi = finalTo = null;
    floor = -Infinity;
    lastTailAt = -Infinity;
    blockedUntil = 0;
    unsupported = false;
    version = 0;
    sorted = null;
    barCache = new Map();
  }
  reset();

  function plan(span, step, now) {
    const context = CONTEXT_SUB_BARS * step;
    const from = Math.max(0, Math.floor(span.from / step) * step - context);
    const to = span.to;
    if (lo === null || to < lo || from > hi) return { from, to, replace: true, tail: true };
    if (span.from < lo && lo > floor) return { from, to: lo, replace: false, tail: false };
    const missingRightBar = Number.isFinite(span.lastBarTime) && span.lastBarTime >= hi && to > hi;
    if (missingRightBar || (to > finalTo && now - lastTailAt >= TAIL_REFRESH_SEC)) {
      return { from: Math.max(0, (finalTo ?? lo) - context), to, replace: false, tail: true };
    }
    return null;
  }

  function apply(reply, request, step, requestedAt) {
    if (!reply || reply.from === null || reply.from === undefined) {
      if (!request.tail) floor = lo;
      return false;
    }
    if (!request.tail && lo !== null && reply.from >= lo) {
      floor = lo;
      return false;
    }
    const replace = request.replace || reply.from > hi || reply.to < lo;
    if (replace || store.size > MAX_WANTED_SUB_BARS * 2) {
      store = new Map();
      lo = hi = finalTo = null;
    }
    for (const row of reply.rows ?? []) store.set(row[0], row);
    const closedTo = Math.floor((Math.min(reply.to, requestedAt - 2)) / step) * step;
    if (lo === null) {
      lo = reply.from;
      hi = reply.to;
      finalTo = closedTo;
    } else {
      lo = Math.min(lo, reply.from);
      if (reply.to > hi) hi = reply.to;
      if (request.tail) finalTo = Math.max(finalTo, closedTo);
    }
    version += 1;
    sorted = null;
    barCache = new Map();
    return true;
  }

  /** Fire-and-forget: loads whatever the span still lacks, one request at a time. */
  function ensure({ market, symbol, periodSec, candles, visible }) {
    if (destroyed || typeof fetchKlines !== 'function') return null;
    const step = estimateSubSeconds(market, periodSec);
    const nextKey = `${market}:${symbol}:${step}`;
    if (nextKey !== key) {
      reset();
      key = nextKey;
    }
    const now = nowSec();
    if (unsupported || controller || now < blockedUntil) return null;
    const span = resolveWantedSpan({ candles, periodSec, visible, step, nowSec: Math.floor(now) });
    if (!span) return null;
    const request = plan(span, step, now);
    if (!request) return null;
    const mine = generation;
    controller = new AbortController();
    const { signal } = controller;
    if (request.tail) lastTailAt = now;
    return (async () => {
      let changed = false;
      try {
        const reply = await fetchKlines({ market, symbol, from: request.from, to: request.to, step }, { signal });
        if (mine !== generation) return;
        if (reply?.supported === false) unsupported = true;
        else changed = apply(reply, request, step, now);
      } catch {
        if (mine !== generation) return;
        blockedUntil = nowSec() + ERROR_BACKOFF_SEC;
        lastTailAt = -Infinity;
        retryTimer = setTimer(() => { retryTimer = null; onUpdate?.(); }, ERROR_BACKOFF_SEC * 1000 + 50);
        retryTimer?.unref?.();
      } finally {
        if (mine === generation) controller = null;
      }
      if (changed && mine === generation) onUpdate?.();
    })();
  }

  /** Estimate bars for the chart bars whose sub-bars are loaded. */
  function estimates({ market, symbol, periodSec, candles, rowSize, method = DEFAULT_FOOTPRINT_ESTIMATE_METHOD }) {
    const step = estimateSubSeconds(market, periodSec);
    if (destroyed || key !== `${market}:${symbol}:${step}` || lo === null || !candles?.length || !(rowSize > 0)) return [];
    const resolvedMethod = normalizeEstimateMethod(method);
    if (!sorted) {
      const rows = [...store.values()].sort((a, b) => a[0] - b[0]);
      sorted = { rows, sides: classifySubBars(rows, step) };
    }
    const out = [];
    for (let i = 0; i < candles.length; i++) {
      const time = candles[i].time;
      if (time < lo || time >= hi) continue;
      const nextTime = candles[i + 1]?.time;
      const end = Math.min(time + periodSec, nextTime ?? Infinity);
      const cacheKey = `${time}|${end}|${rowSize}|${resolvedMethod}`;
      let bar = barCache.get(cacheKey);
      if (bar === undefined) {
        const a = lowerBound(sorted.rows, time);
        const b = lowerBound(sorted.rows, end);
        bar = buildEstimateBar(time, sorted.rows.slice(a, b), sorted.sides.slice(a, b), rowSize, { method: resolvedMethod });
        if (bar) {
          bar.final = finalTo >= end;
          bar.subSeconds = step;
          bar.estimateMethod = resolvedMethod;
        }
        if (barCache.size > 4000) barCache = new Map();
        barCache.set(cacheKey, bar);
      }
      const live = i === candles.length - 1 && bar && !bar.final
        ? extendWithLiveCandle(bar, candles[i], sorted, lowerBound(sorted.rows, time), lowerBound(sorted.rows, end), rowSize, resolvedMethod)
        : bar;
      if (live) out.push(live);
    }
    return out;
  }

  return {
    ensure,
    estimates,
    getState: () => ({ key, from: lo, to: hi, finalTo, size: store.size, version, unsupported }),
    destroy() {
      reset();
      destroyed = true;
    },
  };
}
