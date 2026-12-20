import { CandleBuilder } from 'openalgo-charts';
import { bucketPrice, computeFootprint, createTradeClassifier } from 'openalgo-charts/profile';
import { bookToColumn } from '../vendor/open-dom-heatmap/book.js';
import { candleStart, markets, timeframe } from '../src/markets.js';

const DEFAULT_MAX_FOOTPRINTS = 2000;
const DEFAULT_MAX_TICKS = 20_000;
const MAX_HEATMAP_COLUMNS = 1600;
const DEFAULT_HEATMAP_PERIOD = 1500;
const krIdPattern = /^(\d{4}-\d{2}-\d{2})-(\d+)$/;

const isNumericId = v => typeof v === 'bigint'
  || (typeof v === 'number' && Number.isInteger(v))
  || (typeof v === 'string' && /^\d+$/.test(v));

function idRank(v) {
  if (isNumericId(v)) return 0;
  if (v != null && krIdPattern.test(String(v))) return 1;
  return 2;
}

function compareIds(a, b) {
  const ra = idRank(a), rb = idRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (ra === 0) {
    const ba = BigInt(a), bb = BigInt(b);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  if (ra === 1) {
    const ma = krIdPattern.exec(String(a)), mb = krIdPattern.exec(String(b));
    if (ma[1] !== mb[1]) return ma[1] < mb[1] ? -1 : 1;
    const ba = BigInt(ma[2]), bb = BigInt(mb[2]);
    return ba < bb ? -1 : ba > bb ? 1 : 0;
  }
  const sa = String(a), sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function priceStep(market, price) {
  if (market === 'kr') return price < 2000 ? 1 : price < 5000 ? 5 : price < 20000 ? 10 : price < 50000 ? 50 : price < 200000 ? 100 : price < 500000 ? 500 : 1000;
  if (markets[market]?.group === 'crypto') return 10 ** (Math.floor(Math.log10(price)) - 3);
  return price >= 1 ? 0.01 : 0.0001;
}

export function footprintStep(market, price) {
  if (market === 'kr') return priceStep(market, price);
  if (markets[market]?.group === 'crypto') {
    if (!Number.isFinite(price) || price <= 0) return 1;
    return 10 ** (Math.floor(Math.log10(price)) - 4);
  }
  return price >= 1 ? 0.01 : 0.0001;
}

// Regroup only the price rows. Trade count and intrabar delta extrema come from the original tape.
export function groupRows(bar, rows = 1) {
  if (rows === 1) return bar;
  const sides = [];
  for (const { price, bidVol, askVol } of bar.cells) {
    if (bidVol) sides.push({ price, qty: bidVol, side: 'bid' });
    if (askVol) sides.push({ price, qty: askVol, side: 'ask' });
  }
  const { cells, rowSize } = computeFootprint(bar.time, sides, bar.rowSize, rows);
  return { ...bar, cells, rowSize };
}

// A snapshot can contain several identical trades in one second. Preserve their multiplicity.
export function unseenPrints(rows, cursor) {
  const counts = new Map();
  return rows.filter(t => {
    if (t.time < cursor.time) return false;
    if (t.time > cursor.time) { cursor.time = t.time; cursor.counts.clear(); counts.clear(); }
    const key = t.price + '/' + t.qty;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if ((cursor.counts.get(key) ?? 0) >= count) return false;
    cursor.counts.set(key, count);
    return true;
  });
}

export function createFootprintProcessor({
  market,
  interval,
  seedFrom,
  tickSize,
  stepFn = priceStep,
  detectIdGap = false,
  idGapPolicy = 'restart',
  onIdGap = null,
  maxFootprints = DEFAULT_MAX_FOOTPRINTS,
  maxTicks = DEFAULT_MAX_TICKS,
} = {}) {
  const resolveDefaultStep = typeof stepFn === 'function' ? stepFn : priceStep;
  let frame = interval ? timeframe(interval) : null;
  const classify = createTradeClassifier('quote');
  function createCandleBuilder() {
    return frame
      ? new CandleBuilder({
        intervalSec: frame.seconds,
        lateTickPolicy: 'dropOlderThanPrevBar',
        bucketStart: t => candleStart(frame, t, market),
      })
      : undefined;
  }
  let candles = createCandleBuilder();
  const candleBuckets = new Map(); // barTime -> candle bar
  if (seedFrom && candles) {
    candles.seed(seedFrom);
    if (seedFrom.time != null) candleBuckets.set(seedFrom.time, { ...seedFrom });
  }

  let footprints = [];
  const barBuckets = new Map(); // barTime -> { time, rowSize, cells, seenKeys, delta, minDelta, maxDelta, tradeCount, open, high, low, close, dirty, bar }
  let baseRowSize;
  let currentTickSize = tickSize;
  let lastTime = -Infinity;
  let lastPrintId;
  let lastLiveTime = -Infinity;
  let lastLiveId;

  let tickBuffer = [];
  const tickKeySet = new Set();
  let ticksTrimmed = false;
  let storedPartialTimes = new Set();

  // State for public delayed-prints polling (kr / us).
  const cursor = { time: -Infinity, counts: new Map() };
  let previous, side;

  function tickKey(tick) {
    return tick.id != null ? `${Math.floor(tick.time)}\0${String(tick.id)}` : null;
  }

  function trimTickBuffer() {
    if (maxTicks <= 0) {
      if (tickBuffer.length > 0) {
        tickBuffer = [];
        tickKeySet.clear();
        ticksTrimmed = true;
      }
      return;
    }
    if (tickBuffer.length <= maxTicks) return;
    ticksTrimmed = true;
    const removed = tickBuffer.splice(0, tickBuffer.length - maxTicks);
    for (const r of removed) {
      const rk = tickKey(r);
      if (rk != null) tickKeySet.delete(rk);
    }
  }

  function sortTickBuffer() {
    tickBuffer.sort((a, b) => {
      if (a.time !== b.time) return a.time - b.time;
      if (a.id != null && b.id != null) return compareIds(a.id, b.id);
      return 0;
    });
  }

  function pushTickToBuffer(normalized) {
    if (maxTicks <= 0) return false;
    const key = tickKey(normalized);
    if (key != null) {
      if (tickKeySet.has(key)) return false;
      tickKeySet.add(key);
    }
    tickBuffer.push(normalized);
    trimTickBuffer();
    return true;
  }

  function isBarPartial(barTime, partialBarTimes) {
    if (!partialBarTimes || partialBarTimes.size === 0) return false;
    return partialBarTimes.has(barTime);
  }

  function buildPartialBarTimes() {
    if (storedPartialTimes.size === 0) return null;
    const set = new Set();
    for (const pt of storedPartialTimes) {
      set.add(frame ? candleStart(frame, pt, market) : pt);
    }
    return set;
  }

  function applyPartialFlag(bar, partialBarTimes) {
    if (!bar) return;
    if (isBarPartial(bar.time, partialBarTimes)) {
      bar.partial = true;
    } else if ('partial' in bar) {
      delete bar.partial;
    }
  }

  function createBarEntry(barTime, rowSize) {
    return {
      time: barTime,
      rowSize,
      cells: new Map(), // price -> { price, bidVol, askVol }
      seenKeys: new Set(),
      delta: 0,
      minDelta: 0,
      maxDelta: 0,
      tradeCount: 0,
      open: undefined,
      high: -Infinity,
      low: Infinity,
      close: undefined,
      lastTickTime: -Infinity,
      lastTickId: undefined,
      needsRecompute: false,
      zeroTrade: false,
      dirty: false,
      bar: null,
    };
  }

  function materializeBucket(entry, partialBarTimes) {
    if (!entry) return null;
    if (entry.dirty || !entry.bar) {
      if (entry.cells.size === 0 && entry.open === undefined && !entry.zeroTrade) return null;
      const cells = Array.from(entry.cells.values(), c => ({ ...c })).sort((a, b) => b.price - a.price);
      const highCell = Number.isFinite(entry.high) ? entry.cells.get(bucketPrice(entry.high, entry.rowSize)) : undefined;
      const lowCell = Number.isFinite(entry.low) ? entry.cells.get(bucketPrice(entry.low, entry.rowSize)) : undefined;
      entry.bar = {
        time: entry.time,
        cells,
        delta: entry.delta,
        minDelta: entry.minDelta,
        maxDelta: entry.maxDelta,
        rowSize: entry.rowSize,
        open: entry.open,
        high: Number.isFinite(entry.high) ? entry.high : undefined,
        low: Number.isFinite(entry.low) ? entry.low : undefined,
        close: entry.close,
        tradeCount: entry.tradeCount,
        ...(entry.zeroTrade ? { zeroTrade: true } : {}),
        auction: {
          highBid: highCell?.bidVol ?? 0,
          highAsk: highCell?.askVol ?? 0,
          lowBid: lowCell?.bidVol ?? 0,
          lowAsk: lowCell?.askVol ?? 0,
        },
      };
      entry.dirty = false;
    }
    applyPartialFlag(entry.bar, partialBarTimes);
    return entry.bar;
  }

  function ingestTickToBucket(normalized, barTime) {
    let entry = barBuckets.get(barTime);
    if (!entry) {
      baseRowSize ??= normalized.tickSize ?? currentTickSize ?? tickSize ?? resolveDefaultStep(market, normalized.price);
      entry = createBarEntry(barTime, baseRowSize);
      barBuckets.set(barTime, entry);
    }

    const key = normalized.id != null ? String(normalized.id) : null;
    if (key != null) {
      if (entry.seenKeys.has(key)) return { entry, added: false };
      entry.seenKeys.add(key);
    }

    if (entry.tradeCount > 0 && (
      normalized.time < entry.lastTickTime
      || (normalized.time === entry.lastTickTime && normalized.id != null && entry.lastTickId != null && compareIds(normalized.id, entry.lastTickId) < 0)
    )) {
      entry.needsRecompute = true;
    } else {
      entry.lastTickTime = normalized.time;
      entry.lastTickId = normalized.id;
    }

    const { price, qty, side } = normalized;
    entry.zeroTrade = false;
    if (entry.open === undefined) entry.open = price;
    if (price > entry.high) entry.high = price;
    if (price < entry.low) entry.low = price;
    entry.close = price;

    const cellPrice = bucketPrice(price, entry.rowSize);
    let cell = entry.cells.get(cellPrice);
    if (!cell) {
      cell = { price: cellPrice, bidVol: 0, askVol: 0 };
      entry.cells.set(cellPrice, cell);
    }
    if (side === 'bid') {
      cell.bidVol += qty;
      entry.delta -= qty;
    } else if (side === 'ask') {
      cell.askVol += qty;
      entry.delta += qty;
    }
    if (entry.delta < entry.minDelta) entry.minDelta = entry.delta;
    if (entry.delta > entry.maxDelta) entry.maxDelta = entry.delta;
    entry.tradeCount += 1;
    entry.dirty = true;

    return { entry, added: true };
  }

  function recomputeDirtyBuckets() {
    const dirtyTimes = new Set();
    for (const [barTime, entry] of barBuckets) {
      if (entry.needsRecompute) dirtyTimes.add(barTime);
    }
    if (dirtyTimes.size === 0 || tickBuffer.length === 0) return;

    const grouped = new Map();
    for (let i = 0; i < tickBuffer.length; i++) {
      const tick = tickBuffer[i];
      const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
      if (!dirtyTimes.has(barTime)) continue;
      let list = grouped.get(barTime);
      if (!list) {
        list = [];
        grouped.set(barTime, list);
      }
      list.push(tick);
    }

    for (const barTime of dirtyTimes) {
      const oldEntry = barBuckets.get(barTime);
      if (!oldEntry) continue;
      const list = grouped.get(barTime);
      if (!list || list.length < oldEntry.tradeCount) {
        // tickBuffer was trimmed and doesn't cover all ticks in this bucket; keep existing cells/totals.
        oldEntry.needsRecompute = false;
        continue;
      }
      const rebuilt = createBarEntry(barTime, oldEntry.rowSize);
      barBuckets.set(barTime, rebuilt);
      let volume = 0;
      for (let i = 0; i < list.length; i++) {
        ingestTickToBucket(list[i], barTime);
        volume += list[i].qty;
      }
      rebuilt.needsRecompute = false;
      if (candles && rebuilt.open !== undefined) {
        candleBuckets.set(barTime, {
          time: barTime,
          open: rebuilt.open,
          high: rebuilt.high,
          low: rebuilt.low,
          close: rebuilt.close,
          volume,
        });
      }
    }
  }

  function updateCandleIncremental(time, price, qty, barTime) {
    if (!candles) return null;
    const candle = candles.onTick({ time, price, ltq: qty });
    if (candle) {
      const barObj = candle.bar ?? candle;
      if (barObj?.time != null) candleBuckets.set(barObj.time, barObj);
      return candle;
    }
    // Late tick dropped by CandleBuilder's lateTickPolicy: still keep candleBuckets accurate for barTime.
    let cb = candleBuckets.get(barTime);
    if (!cb) {
      cb = { time: barTime, open: price, high: price, low: price, close: price, volume: qty };
      candleBuckets.set(barTime, cb);
    } else {
      if (price > cb.high) cb.high = price;
      if (price < cb.low) cb.low = price;
      cb.close = price;
      cb.volume = (cb.volume ?? 0) + qty;
    }
    return { bar: cb, provisional: true };
  }

  function rebuildCandlesFromBuffer() {
    candleBuckets.clear();
    candles = createCandleBuilder();
    if (tickBuffer.length === 0 && seedFrom && candles) {
      candles.seed(seedFrom);
      if (seedFrom.time != null) candleBuckets.set(seedFrom.time, { ...seedFrom });
    }
    if (candles) {
      for (const tick of tickBuffer) {
        const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
        updateCandleIncremental(tick.time, tick.price, tick.qty, barTime);
      }
    }
  }

  function syncFootprintsFromBuckets() {
    const partialBarTimes = buildPartialBarTimes();
    const sortedTimes = Array.from(barBuckets.keys()).sort((a, b) => a - b);
    if (sortedTimes.length > maxFootprints) {
      const excess = sortedTimes.length - maxFootprints;
      for (let i = 0; i < excess; i++) {
        barBuckets.delete(sortedTimes[i]);
        candleBuckets.delete(sortedTimes[i]);
      }
      sortedTimes.splice(0, excess);
    }
    footprints = [];
    for (const t of sortedTimes) {
      const bar = materializeBucket(barBuckets.get(t), partialBarTimes);
      if (bar) footprints.push(bar);
    }
    return footprints;
  }

  function rebuildFootprints() {
    footprints = [];
    barBuckets.clear();
    baseRowSize = undefined;

    for (const tick of tickBuffer) {
      const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
      ingestTickToBucket(tick, barTime);
    }
    rebuildCandlesFromBuffer();
    return syncFootprintsFromBuckets();
  }

  function restartFootprint() {
    footprints = [];
    barBuckets.clear();
    baseRowSize = undefined;
    tickBuffer = [];
    tickKeySet.clear();
    ticksTrimmed = false;
    candleBuckets.clear();
    candles = createCandleBuilder();
  }

  function clear() {
    restartFootprint();
    storedPartialTimes.clear();
    lastTime = -Infinity;
    lastPrintId = undefined;
    lastLiveTime = -Infinity;
    lastLiveId = undefined;
    previous = undefined;
    side = undefined;
    cursor.time = -Infinity;
    cursor.counts.clear();
  }

  function updateFootprintsWithBar(bar) {
    if (!bar) return;
    if (footprints.length === 0 || footprints.at(-1).time < bar.time) {
      footprints.push(bar);
      if (footprints.length > maxFootprints) {
        const evicted = footprints.shift();
        if (evicted) {
          barBuckets.delete(evicted.time);
          candleBuckets.delete(evicted.time);
        }
      }
    } else if (footprints.at(-1).time === bar.time) {
      footprints[footprints.length - 1] = bar;
    } else {
      syncFootprintsFromBuckets();
    }
  }

  function addPrint(tick) {
    if (tick.time < lastTime) return;
    if (tick.id != null && lastPrintId != null && compareIds(tick.id, lastPrintId) <= 0) return;
    if (tick.id != null) lastPrintId = tick.id;
    lastTime = tick.time;
    const resolvedSide = tick.side ?? classify(tick);
    if (tick.tickSize != null && currentTickSize == null) currentTickSize = tick.tickSize;
    const normalized = {
      time: tick.time,
      price: tick.price,
      qty: tick.qty,
      side: resolvedSide,
      id: tick.id,
    };
    pushTickToBuffer(normalized);
    const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
    const { entry } = ingestTickToBucket(normalized, barTime);
    const partialBarTimes = buildPartialBarTimes();
    const bar = materializeBucket(entry, partialBarTimes);

    updateFootprintsWithBar(bar);

    const candle = updateCandleIncremental(tick.time, tick.price, tick.qty, barTime);
    return { bar, candle };
  }

  function createMergeState(partialTimes, { preservePartialTimes } = {}) {
    const nextPartialTimes = partialTimes != null
      ? (partialTimes instanceof Set ? new Set(partialTimes) : new Set(partialTimes))
      : null;
    return {
      needsSort: false,
      prevTime: tickBuffer.length > 0 ? tickBuffer[tickBuffer.length - 1].time : -Infinity,
      prevId: tickBuffer.length > 0 ? tickBuffer[tickBuffer.length - 1].id : undefined,
      maxMergedTime: -Infinity,
      maxMergedId: undefined,
      nextPartialTimes,
      preservePartialTimes,
    };
  }

  function processMergeTick(raw, state) {
    if (!raw) return;
    const time = Number(raw.time);
    const price = Number(raw.price);
    const qty = Number(raw.qty);
    if (!Number.isFinite(time) || !Number.isFinite(price) || !Number.isFinite(qty)) return;
    if (raw.tickSize != null && currentTickSize == null) currentTickSize = raw.tickSize;
    const resolvedSide = raw.side === 'bid' || raw.side === 'sell' ? 'bid' : raw.side === 'ask' || raw.side === 'buy' ? 'ask' : undefined;
    const normalized = { time, price, qty, side: resolvedSide, id: raw.id };

    const barTime = frame ? candleStart(frame, time, market) : time;
    const { added } = ingestTickToBucket(normalized, barTime);
    if (!added) return;

    updateCandleIncremental(time, price, qty, barTime);

    if (maxTicks > 0) {
      const key = tickKey(normalized);
      if (key == null || !tickKeySet.has(key)) {
        if (key != null) tickKeySet.add(key);
        if (time < state.prevTime || (time === state.prevTime && state.prevId != null && raw.id != null && compareIds(raw.id, state.prevId) < 0)) {
          state.needsSort = true;
        }
        state.prevTime = time;
        state.prevId = raw.id;
        tickBuffer.push(normalized);
      }
    }

    if (time > state.maxMergedTime) {
      state.maxMergedTime = time;
      state.maxMergedId = raw.id;
    } else if (time === state.maxMergedTime && raw.id != null && (state.maxMergedId == null || compareIds(raw.id, state.maxMergedId) > 0)) {
      state.maxMergedId = raw.id;
    }
  }

  function finalizeMerge(state) {
    if (state.needsSort) sortTickBuffer();
    recomputeDirtyBuckets();
    if (state.needsSort && !ticksTrimmed) rebuildCandlesFromBuffer();
    trimTickBuffer();

    if (state.preservePartialTimes === true) {
      if (state.nextPartialTimes) {
        for (const pt of state.nextPartialTimes) storedPartialTimes.add(pt);
      }
    } else if (state.preservePartialTimes === false) {
      storedPartialTimes = state.nextPartialTimes ? new Set(state.nextPartialTimes) : new Set();
    } else if (state.nextPartialTimes && state.nextPartialTimes.size > 0) {
      storedPartialTimes = state.nextPartialTimes;
    }

    if (state.maxMergedTime > lastTime) {
      lastTime = state.maxMergedTime;
      if (state.maxMergedId != null) lastPrintId = state.maxMergedId;
    } else if (state.maxMergedTime === lastTime && state.maxMergedId != null && (lastPrintId == null || compareIds(state.maxMergedId, lastPrintId) > 0)) {
      lastPrintId = state.maxMergedId;
    }

    return syncFootprintsFromBuckets();
  }

  function ensureSortedTicks(ticks) {
    let prevTime = -Infinity;
    let prevId;
    let needsSort = false;
    for (let i = 0; i < ticks.length; i++) {
      const t = ticks[i];
      if (!t) continue;
      const time = Number(t.time);
      if (!Number.isFinite(time)) continue;
      if (time < prevTime || (time === prevTime && prevId != null && t.id != null && compareIds(t.id, prevId) < 0)) {
        needsSort = true;
        break;
      }
      prevTime = time;
      prevId = t.id;
    }
    if (!needsSort) return ticks;
    return [...ticks].sort((a, b) => {
      if (!a || !b) return 0;
      const ta = Number(a.time), tb = Number(b.time);
      if (ta !== tb) return ta - tb;
      if (a.id != null && b.id != null) return compareIds(a.id, b.id);
      return 0;
    });
  }

  function mergeHistoricalTicks(ticks = [], { partialTimes, preservePartialTimes } = {}) {
    const ordered = ensureSortedTicks(ticks);
    const state = createMergeState(partialTimes, { preservePartialTimes });
    for (const raw of ordered) {
      processMergeTick(raw, state);
    }
    return finalizeMerge(state);
  }

  async function mergeHistoricalTicksAsync(ticks = [], { partialTimes, preservePartialTimes, chunkSize = 500, signal } = {}) {
    if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const ordered = ensureSortedTicks(ticks);
    const step = Number.isFinite(chunkSize) && chunkSize > 0 ? Math.floor(chunkSize) : 500;
    const state = createMergeState(partialTimes, { preservePartialTimes });
    const trimThreshold = maxTicks > 0 ? maxTicks * 2 : 0;

    for (let i = 0; i < ordered.length; i++) {
      processMergeTick(ordered[i], state);
      if (trimThreshold > 0 && tickBuffer.length > trimThreshold) {
        if (state.needsSort) {
          sortTickBuffer();
          state.needsSort = false;
        }
        trimTickBuffer();
      }
      if ((i + 1) % step === 0 && i + 1 < ordered.length) {
        await new Promise(r => setImmediate(r));
        if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      }
    }
    return finalizeMerge(state);
  }

  function mergeBarsForTimeframe(barTime, bars) {
    const first = bars[0];
    const last = bars[bars.length - 1];
    const cellMap = new Map();
    let delta = 0;
    let tradeCount = 0;
    let high = -Infinity;
    let low = Infinity;
    let cumDelta = 0;
    let minDelta = 0;
    let maxDelta = 0;
    let partial = false;

    let open;
    let close;
    for (const b of bars) {
      if (b.partial) partial = true;
      if (open === undefined && Number.isFinite(b.open)) open = b.open;
      if (Number.isFinite(b.close)) close = b.close;
      if (Number.isFinite(b.high) && b.high > high) high = b.high;
      if (Number.isFinite(b.low) && b.low < low) low = b.low;
      tradeCount += b.tradeCount ?? 0;
      const bDelta = b.delta ?? 0;
      const bMin = b.minDelta ?? 0;
      const bMax = b.maxDelta ?? 0;
      if (cumDelta + bMin < minDelta) minDelta = cumDelta + bMin;
      if (cumDelta + bMax > maxDelta) maxDelta = cumDelta + bMax;
      cumDelta += bDelta;
      delta += bDelta;

      if (b.cells) {
        for (const c of b.cells) {
          let acc = cellMap.get(c.price);
          if (!acc) {
            acc = { price: c.price, bidVol: 0, askVol: 0 };
            cellMap.set(c.price, acc);
          }
          acc.bidVol += c.bidVol ?? 0;
          acc.askVol += c.askVol ?? 0;
        }
      }
    }

    const rowSize = first.rowSize;
    const cells = Array.from(cellMap.values()).sort((a, b) => b.price - a.price);
    const highKey = Number.isFinite(high) ? (rowSize > 0 ? bucketPrice(high, rowSize) : high) : undefined;
    const lowKey = Number.isFinite(low) ? (rowSize > 0 ? bucketPrice(low, rowSize) : low) : undefined;
    const highCell = highKey !== undefined ? cellMap.get(highKey) : undefined;
    const lowCell = lowKey !== undefined ? cellMap.get(lowKey) : undefined;
    const merged = {
      time: barTime,
      cells,
      delta,
      minDelta,
      maxDelta,
      rowSize: first.rowSize,
      open,
      high: Number.isFinite(high) ? high : undefined,
      low: Number.isFinite(low) ? low : undefined,
      close,
      tradeCount,
      ...(tradeCount === 0 ? { zeroTrade: true } : {}),
      auction: {
        highBid: highCell?.bidVol ?? last.auction?.highBid ?? 0,
        highAsk: highCell?.askVol ?? last.auction?.highAsk ?? 0,
        lowBid: lowCell?.bidVol ?? first.auction?.lowBid ?? 0,
        lowAsk: lowCell?.askVol ?? first.auction?.lowAsk ?? 0,
      },
    };
    if (partial) merged.partial = true;
    return merged;
  }

  function resolveRequestedRowSize(options = {}) {
    if (!options || typeof options !== 'object') return undefined;
    const explicitRowSize = Number(options.rowSize);
    if (Number.isFinite(explicitRowSize) && explicitRowSize > 0) return explicitRowSize;
    const optTickSize = Number(options.tickSize);
    const optRowTicks = Number(options.rowTicks);
    const baseTick = (Number.isFinite(optTickSize) && optTickSize > 0)
      ? optTickSize
      : (currentTickSize ?? tickSize ?? (tickBuffer.length ? resolveDefaultStep(market, tickBuffer[0].price) : (footprints[0]?.rowSize ?? undefined)));
    if (Number.isFinite(optRowTicks) && optRowTicks >= 1 && Number.isFinite(baseTick) && baseTick > 0) {
      return baseTick * optRowTicks;
    }
    const targetRows = Number(options.targetRows);
    if (Number.isFinite(targetRows) && targetRows >= 1) {
      const spans = [];
      for (const b of footprints) {
        if (Number.isFinite(b?.high) && Number.isFinite(b?.low) && b.high > b.low) {
          spans.push(b.high - b.low);
        }
      }
      if (spans.length > 0) {
        spans.sort((a, b) => a - b);
        const medianSpan = spans[Math.floor(spans.length / 2)];
        const rawStep = medianSpan / targetRows;
        const unit = (Number.isFinite(baseTick) && baseTick > 0) ? baseTick : rawStep;
        return Math.max(unit, Math.round(rawStep / unit) * unit);
      }
    }
    if (Number.isFinite(optTickSize) && optTickSize > 0) return optTickSize;
    return undefined;
  }

  function rebuildFootprintsWithRowSize(overrideRowSize) {
    footprints = [];
    barBuckets.clear();
    baseRowSize = (Number.isFinite(overrideRowSize) && overrideRowSize > 0) ? overrideRowSize : undefined;
    for (const tick of tickBuffer) {
      const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
      ingestTickToBucket(tick, barTime);
    }
    rebuildCandlesFromBuffer();
    return syncFootprintsFromBuckets();
  }

  function reaggregate(nextInterval, options = {}) {
    const prevFrame = frame;
    if (nextInterval !== undefined && nextInterval !== null) {
      frame = nextInterval ? timeframe(nextInterval) : null;
    }
    if (Number.isFinite(Number(options?.tickSize)) && Number(options.tickSize) > 0) {
      currentTickSize = Number(options.tickSize);
    }
    const overrideRowSize = resolveRequestedRowSize(options);
    const hasRowOverride = Number.isFinite(overrideRowSize) && overrideRowSize > 0;

    const isUpscaling = !prevFrame || !frame || frame.seconds >= prevFrame.seconds;
    const bufferCoversFootprints = !ticksTrimmed && (
      footprints.length === 0
      || (tickBuffer.length > 0 && (frame ? candleStart(prevFrame ?? frame, tickBuffer[0].time, market) : tickBuffer[0].time) <= footprints[0].time)
    );

    if (footprints.length === 0 || (!isUpscaling && tickBuffer.length > 0) || bufferCoversFootprints) {
      return hasRowOverride ? rebuildFootprintsWithRowSize(overrideRowSize) : rebuildFootprints();
    }

    // tickBuffer was truncated by maxTicks and we have older bars in footprints:
    // merge existing bar cells for older bars, and rebuild recent covered bars from tickBuffer.
    const grouped = new Map();
    for (const bar of footprints) {
      const targetTime = frame ? candleStart(frame, bar.time, market) : bar.time;
      let list = grouped.get(targetTime);
      if (!list) {
        list = [];
        grouped.set(targetTime, list);
      }
      list.push(bar);
    }

    const bufferStartBarTime = tickBuffer.length > 0
      ? (frame ? candleStart(frame, tickBuffer[0].time, market) : tickBuffer[0].time)
      : Infinity;
    const bufferCoversStartBar = tickBuffer.length > 0 && tickBuffer[0].time <= bufferStartBarTime;

    barBuckets.clear();
    baseRowSize = hasRowOverride ? overrideRowSize : (footprints[0]?.rowSize ?? baseRowSize);

    for (const [targetTime, list] of grouped) {
      if (targetTime > bufferStartBarTime || (bufferCoversStartBar && targetTime === bufferStartBarTime)) {
        continue;
      }
      const mergedBar = list.length === 1 && list[0].time === targetTime
        ? { ...list[0] }
        : mergeBarsForTimeframe(targetTime, list);
      const targetRowSize = hasRowOverride ? overrideRowSize : (mergedBar.rowSize ?? baseRowSize);
      const entry = createBarEntry(targetTime, targetRowSize);
      entry.delta = mergedBar.delta;
      entry.minDelta = mergedBar.minDelta;
      entry.maxDelta = mergedBar.maxDelta;
      entry.tradeCount = mergedBar.tradeCount;
      entry.open = mergedBar.open;
      entry.high = mergedBar.high;
      entry.low = mergedBar.low;
      entry.close = mergedBar.close;
      if (mergedBar.cells) {
        for (const c of mergedBar.cells) {
          const px = hasRowOverride ? bucketPrice(c.price, targetRowSize) : c.price;
          let acc = entry.cells.get(px);
          if (!acc) {
            acc = { price: px, bidVol: 0, askVol: 0 };
            entry.cells.set(px, acc);
          }
          acc.bidVol += c.bidVol ?? 0;
          acc.askVol += c.askVol ?? 0;
        }
      }
      entry.bar = hasRowOverride ? null : mergedBar;
      entry.dirty = hasRowOverride;
      barBuckets.set(targetTime, entry);
    }

    for (const tick of tickBuffer) {
      const targetTime = frame ? candleStart(frame, tick.time, market) : tick.time;
      if (targetTime < bufferStartBarTime || (!bufferCoversStartBar && targetTime === bufferStartBarTime)) {
        continue;
      }
      ingestTickToBucket(tick, targetTime);
    }

    rebuildCandlesFromBuffer();
    for (const [t, entry] of barBuckets) {
      if (!candleBuckets.has(t) && entry.open !== undefined) {
        let volume = 0;
        for (const c of entry.cells.values()) volume += (c.bidVol ?? 0) + (c.askVol ?? 0);
        candleBuckets.set(t, {
          time: t,
          open: entry.open,
          high: entry.high,
          low: entry.low,
          close: entry.close,
          volume,
        });
      }
    }
    return syncFootprintsFromBuckets();
  }

  function processPublicPrints(prints = []) {
    const korean = market === 'kr';
    const fresh = korean
      ? prints.filter(t => !previous || compareIds(t.id, previous.id) > 0)
      : unseenPrints(prints, cursor);
    if (fresh.length && previous && !korean && !prints.some(t => t.time === previous.time && t.price === previous.price && t.qty === previous.qty)) {
      previous = side = undefined;
    }
    const updates = [];
    for (const tick of fresh) {
      if (korean && previous) {
        const curMatch = tick.id != null ? krIdPattern.exec(String(tick.id)) : null;
        const prevMatch = previous.id != null ? krIdPattern.exec(String(previous.id)) : null;
        if (!curMatch || !prevMatch || curMatch[1] !== prevMatch[1]
            || Number(curMatch[2]) - Number(prevMatch[2]) !== tick.qty) {
          previous = side = undefined;
        }
      }
      if (previous && tick.price !== previous.price) side = tick.price > previous.price ? 'ask' : 'bid';
      previous = tick;
      if (side) {
        const res = addPrint({ ...tick, side });
        if (res) updates.push(res);
      }
    }
    return { footprints, updates };
  }

  function processLiveTrades(items = [], meta) {
    if (meta?.resyncRequired) clear();
    const updates = [];
    for (const tick of items) {
      if (tick.time < lastLiveTime || (tick.id != null && lastLiveId != null && compareIds(tick.id, lastLiveId) <= 0)) continue;
      lastLiveTime = tick.time;
      lastLiveId = tick.id;
      let candle = null;
      if (tick.time >= lastTime) {
        if ((detectIdGap || typeof onIdGap === 'function') && (market === 'crypto' || market === 'spot')
            && tick.id != null && lastPrintId != null
            && isNumericId(tick.id) && isNumericId(lastPrintId)
            && BigInt(tick.id) > BigInt(lastPrintId) + 1n) {
          const gapBarTime = frame ? candleStart(frame, tick.time, market) : tick.time;
          const prevId = lastPrintId;
          const prevTime = lastTime;
          if (typeof onIdGap === 'function') {
            try {
              onIdGap({ market, prevId, nextId: tick.id, prevTime, nextTime: tick.time, barTime: gapBarTime });
            } catch {}
          }
          if (detectIdGap && idGapPolicy === 'restart') {
            restartFootprint();
          } else if (idGapPolicy === 'markPartial') {
            storedPartialTimes.add(gapBarTime);
          }
        }
        candle = addPrint(tick)?.candle ?? null;
      } else {
        const resolvedSide = tick.side ?? classify(tick);
        if (tick.tickSize != null && currentTickSize == null) currentTickSize = tick.tickSize;
        const normalized = {
          time: tick.time,
          price: tick.price,
          qty: tick.qty,
          side: resolvedSide,
          id: tick.id,
        };
        const barTime = frame ? candleStart(frame, tick.time, market) : tick.time;
        const { entry, added } = ingestTickToBucket(normalized, barTime);
        if (added) {
          const prevLast = tickBuffer.length > 0 ? tickBuffer[tickBuffer.length - 1] : null;
          if (pushTickToBuffer(normalized) && prevLast
              && (normalized.time < prevLast.time
                  || (normalized.time === prevLast.time && normalized.id != null && prevLast.id != null && compareIds(normalized.id, prevLast.id) < 0))) {
            sortTickBuffer();
          }
          if (entry.needsRecompute) recomputeDirtyBuckets();
          const freshEntry = barBuckets.get(barTime) ?? entry;
          const partialBarTimes = buildPartialBarTimes();
          const bar = materializeBucket(freshEntry, partialBarTimes);
          updateFootprintsWithBar(bar);
          if (candles) {
            candle = updateCandleIncremental(tick.time, tick.price, tick.qty, barTime);
          }
        }
      }
      if (candle) updates.push(candle);
    }
    return { footprints, updates };
  }

  function fillEmptyBars(candleTimes = [], { rowSize } = {}) {
    if (!Array.isArray(candleTimes) || !candleTimes.length) return footprints;
    const partialBarTimes = buildPartialBarTimes();
    const resolvedRowSize = rowSize ?? baseRowSize ?? currentTickSize ?? tickSize ?? 1;
    let added = false;
    for (const rawTime of candleTimes) {
      const t = Number(rawTime);
      if (!Number.isFinite(t)) continue;
      const barTime = frame ? candleStart(frame, t, market) : t;
      if (barBuckets.has(barTime)) continue;
      if (isBarPartial(barTime, partialBarTimes)) continue;
      const entry = createBarEntry(barTime, resolvedRowSize);
      entry.zeroTrade = true;
      entry.dirty = true;
      barBuckets.set(barTime, entry);
      added = true;
    }
    if (added) return syncFootprintsFromBuckets();
    return footprints;
  }

  return {
    addPrint,
    processPublicPrints,
    processLiveTrades,
    restartFootprint,
    clear,
    mergeHistoricalTicks,
    mergeHistoricalTicksAsync,
    reaggregate,
    reaggregateRows: (options = {}) => reaggregate(undefined, options),
    hasTrimmedTicks: () => ticksTrimmed,
    fillEmptyBars,
    getStoredPartialTimes: () => new Set(storedPartialTimes),
    getFootprints: () => footprints,
    getCandles: () => Array.from(candleBuckets.values()).sort((a, b) => a.time - b.time),
    getTicks: () => tickBuffer,
    getLastPrintId: () => lastPrintId,
    getLastTime: () => lastTime,
    seed: bar => {
      if (bar?.time != null) candleBuckets.set(bar.time, { ...bar });
      return candles?.seed(bar);
    },
    reconcile: bar => {
      if (bar?.time != null) candleBuckets.set(bar.time, { ...bar });
      return candles?.reconcile(bar);
    },
  };
}

export function createHeatmapProcessor({ market, period = DEFAULT_HEATMAP_PERIOD } = {}) {
  let columns = [];
  let bucket;
  let sequence = 0;
  let lastSample;

  function push(book, time = Date.now()) {
    const bid = Number(book?.bids?.[0]?.[0]);
    const ask = Number(book?.asks?.[0]?.[0]);
    if (!(bid > 0 && ask > 0)) return [];
    if (!bucket) {
      const steps = [book.bids, book.asks]
        .flatMap(side => side.slice(1, 10).map(([p], i) => Math.abs(p - side[i][0])))
        .filter(p => p > 0);
      bucket = steps.length
        ? Number(Math.min(...steps).toPrecision(12))
        : priceStep(market, (bid + ask) / 2);
    }
    const column = bookToColumn(book.bids, book.asks, { bucket, rows: 140 });
    const added = [];
    const gaps = lastSample ? Math.min(MAX_HEATMAP_COLUMNS, Math.round((time - lastSample) / period) - 1) : 0;
    for (let i = 0; i < gaps; i++) {
      const gap = { seq: sequence++, v: null };
      columns.push(gap);
      added.push(gap);
    }
    const entry = { ...column, seq: sequence++, observed: time };
    columns.push(entry);
    added.push(entry);
    if (columns.length > MAX_HEATMAP_COLUMNS) columns.splice(0, columns.length - MAX_HEATMAP_COLUMNS);
    lastSample = time;
    return added;
  }

  function reset() {
    columns = [];
    bucket = undefined;
    sequence = 0;
    lastSample = undefined;
  }

  return {
    push,
    getColumns: () => columns,
    getBucket: () => bucket,
    reset,
  };
}
