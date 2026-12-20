import {
  FootprintAggregator,
  computeFootprint,
  diagonalImbalances,
  stackedImbalances as computeStackedImbalances,
} from 'openalgo-charts/profile';
import { groupRows } from './market-data.js';

function resolveBarRange(bar) {
  if (!bar || typeof bar !== 'object') return null;
  let { high, low, close } = bar;
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    if (!Array.isArray(bar.cells) || bar.cells.length === 0) return null;
    high = -Infinity;
    low = Infinity;
    for (const cell of bar.cells) {
      if (Number.isFinite(cell?.price)) {
        if (cell.price > high) high = cell.price;
        if (cell.price < low) low = cell.price;
      }
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) return null;
  }
  if (high < low) [high, low] = [low, high];
  return {
    high,
    low,
    close: Number.isFinite(close) ? close : null,
  };
}

/**
 * Compute an automatic row-tick multiplier from bar True Range / ATR.
 * Falls back to `minTicks` when `tickSize <= 0`, `bars` is empty, or ATR is non-positive.
 */
export function computeAutoRowTicks(
  bars,
  tickSize,
  { atrPeriod = 14, atrFactor = 0.2, minTicks = 1, maxTicks = 500 } = {},
) {
  const floorTicks = Number.isFinite(minTicks) && minTicks >= 1 ? Math.floor(minTicks) : 1;
  const ceilTicks = Number.isFinite(maxTicks) && maxTicks >= floorTicks ? Math.floor(maxTicks) : Math.max(floorTicks, 500);

  if (!Array.isArray(bars) || bars.length === 0 || !Number.isFinite(tickSize) || tickSize <= 0) {
    return floorTicks;
  }

  const trs = [];
  let prevClose = null;
  for (const bar of bars) {
    const range = resolveBarRange(bar);
    if (!range) continue;
    const hl = range.high - range.low;
    const tr = prevClose !== null
      ? Math.max(hl, Math.abs(range.high - prevClose), Math.abs(range.low - prevClose))
      : hl;
    if (Number.isFinite(tr)) trs.push(tr);
    prevClose = range.close;
  }

  if (trs.length === 0) return floorTicks;

  const period = Number.isFinite(atrPeriod) && atrPeriod >= 1 ? Math.floor(atrPeriod) : 14;
  let atr;
  if (period === 1) {
    atr = trs[trs.length - 1];
  } else if (trs.length <= period) {
    let sum = 0;
    for (const tr of trs) sum += tr;
    atr = sum / trs.length;
  } else {
    let sum = 0;
    for (let i = 0; i < period; i++) sum += trs[i];
    atr = sum / period;
    for (let i = period; i < trs.length; i++) {
      atr = (atr * (period - 1) + trs[i]) / period;
    }
  }

  if (!Number.isFinite(atr) || atr <= 0) return floorTicks;
  const factor = Number.isFinite(atrFactor) && atrFactor > 0 ? atrFactor : 0.2;
  const raw = Math.round((atr * factor) / tickSize);
  return Math.max(floorTicks, Math.min(ceilTicks, raw));
}

function resolveRepresentativeBarSpan(bars, tickSize) {
  if (!Array.isArray(bars) || bars.length === 0) return 0;
  const spans = [];
  for (const bar of bars) {
    const range = resolveBarRange(bar);
    if (!range) continue;
    const span = range.high - range.low;
    if (Number.isFinite(span) && span > 0) {
      spans.push(span);
    } else if (Array.isArray(bar?.cells) && bar.cells.length > 0 && Number.isFinite(tickSize) && tickSize > 0) {
      spans.push(bar.cells.length * (Number.isFinite(bar.rowSize) && bar.rowSize > 0 ? bar.rowSize : tickSize));
    }
  }
  if (spans.length === 0) return 0;
  spans.sort((a, b) => a - b);
  const mid = Math.floor(spans.length / 2);
  return spans.length % 2 === 1 ? spans[mid] : (spans[mid - 1] + spans[mid]) / 2;
}

/**
 * Compute row-tick multiplier for TradingView-style "Number of Rows" (개수별) mode:
 * Ticks Per Row = barSpan / targetRows / tickSize, picking floor or ceil depending on
 * which yields an expected row count closer to `targetRows`.
 */
export function computeRowTicksForTargetRows(
  bars,
  tickSize,
  targetRows = 10,
  { minTicks = 1, maxTicks = 5000 } = {},
) {
  const floorTicks = Number.isFinite(minTicks) && minTicks >= 1 ? Math.floor(minTicks) : 1;
  const ceilTicks = Number.isFinite(maxTicks) && maxTicks >= floorTicks ? Math.floor(maxTicks) : Math.max(floorTicks, 5000);
  const desired = Number.isFinite(targetRows) && targetRows >= 1 ? Math.round(targetRows) : 10;
  if (!Number.isFinite(tickSize) || tickSize <= 0) return floorTicks;

  const span = resolveRepresentativeBarSpan(bars, tickSize);
  if (!(span > 0)) return floorTicks;

  const totalTicks = span / tickSize;
  const raw = totalTicks / desired;
  if (raw <= floorTicks) return floorTicks;
  if (raw >= ceilTicks) return ceilTicks;

  const lo = Math.max(floorTicks, Math.floor(raw));
  const hi = Math.min(ceilTicks, Math.ceil(raw));
  if (lo === hi) return lo;

  const rowsLo = totalTicks / lo;
  const rowsHi = totalTicks / hi;
  return Math.abs(rowsLo - desired) <= Math.abs(rowsHi - desired) ? lo : hi;
}

/**
 * Convert an explicit price-step width (금액, e.g. 10, 25, 50, 100) into an integer tick multiplier.
 */
export function computeRowTicksForPriceStep(
  priceStep,
  tickSize,
  { minTicks = 1, maxTicks = 5000 } = {},
) {
  const floorTicks = Number.isFinite(minTicks) && minTicks >= 1 ? Math.floor(minTicks) : 1;
  const ceilTicks = Number.isFinite(maxTicks) && maxTicks >= floorTicks ? Math.floor(maxTicks) : Math.max(floorTicks, 5000);
  const step = Number(priceStep);
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(tickSize) || tickSize <= 0) {
    return floorTicks;
  }
  const raw = Math.round(step / tickSize);
  return Math.max(floorTicks, Math.min(ceilTicks, raw));
}

/**
 * Estimate average rows per bar and effective row price step for status display
 * (e.g. "행 폭 50.0 · 봉당 약 8행").
 */
export function estimateFootprintRowMetrics(bars, tickSize, rowTicks = 1) {
  const safeTick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 1;
  const safeMult = Number.isFinite(rowTicks) && rowTicks >= 1 ? Math.floor(rowTicks) : 1;
  const rowStep = safeTick * safeMult;
  if (!Array.isArray(bars) || bars.length === 0) {
    return { rowStep, rowTicks: safeMult, avgRowsPerBar: 0 };
  }
  let rowSum = 0;
  let barCount = 0;
  for (const bar of bars) {
    if (!bar) continue;
    const range = resolveBarRange(bar);
    if (range && range.high > range.low) {
      rowSum += Math.max(1, Math.round((range.high - range.low) / rowStep) + 1);
      barCount += 1;
    } else if (Array.isArray(bar.cells) && bar.cells.length > 0) {
      rowSum += bar.cells.length;
      barCount += 1;
    }
  }
  const avgRowsPerBar = barCount > 0 ? Math.max(1, Math.round(rowSum / barCount)) : 0;
  return { rowStep, rowTicks: safeMult, avgRowsPerBar };
}

/**
 * Resolve effective row-tick multiplier for any rowSizeMode ('auto' | 'count' | 'price' | 'manual').
 */
export function resolveFootprintRowTicks(
  bars,
  tickSize,
  settings = {},
  { atrPeriod = 14, atrFactor = 0.2, minTicks = 1, maxTicks = 5000 } = {},
) {
  const mode = typeof settings?.rowSizeMode === 'string' ? settings.rowSizeMode.trim().toLowerCase() : 'auto';
  const floorTicks = Number.isFinite(minTicks) && minTicks >= 1 ? Math.floor(minTicks) : 1;
  const ceilTicks = Number.isFinite(maxTicks) && maxTicks >= floorTicks ? Math.floor(maxTicks) : Math.max(floorTicks, 5000);

  if (mode === 'count') {
    return computeRowTicksForTargetRows(bars, tickSize, settings?.targetRows ?? 10, {
      minTicks: floorTicks,
      maxTicks: ceilTicks,
    });
  }
  if (mode === 'price') {
    const unit = settings?.priceStepUnit === 'ticks' ? 'ticks' : 'price';
    if (unit === 'price') {
      return computeRowTicksForPriceStep(settings?.rowPriceStep, tickSize, {
        minTicks: floorTicks,
        maxTicks: ceilTicks,
      });
    }
    const ticks = Number.isFinite(settings?.rowTicks) && settings.rowTicks >= 1
      ? Math.floor(settings.rowTicks)
      : floorTicks;
    return Math.max(floorTicks, Math.min(ceilTicks, ticks));
  }
  if (mode === 'manual') {
    const ticks = Number.isFinite(settings?.rowTicks) && settings.rowTicks >= 1
      ? Math.floor(settings.rowTicks)
      : floorTicks;
    return Math.max(floorTicks, Math.min(ceilTicks, ticks));
  }
  return computeAutoRowTicks(bars, tickSize, {
    atrPeriod,
    atrFactor,
    minTicks: floorTicks,
    maxTicks: Math.min(ceilTicks, 500),
  });
}

/**
 * Create a bounded cache of raw classified ticks in non-decreasing `time` order.
 * Oldest ticks beyond `maxTicks` are trimmed.
 */
export function createRawTickCache({ maxTicks = 200_000, dedupeById = false } = {}) {
  const cap = Number.isFinite(maxTicks) && maxTicks >= 0 ? Math.floor(maxTicks) : 200_000;
  const shouldDedupe = Boolean(dedupeById);
  let ticks = [];
  let seenIds = shouldDedupe ? new Set() : null;

  function rebuildSeenIds() {
    if (!shouldDedupe) return;
    seenIds = new Set();
    for (const tick of ticks) {
      if (tick.id !== undefined && tick.id !== null) {
        seenIds.add(String(tick.id));
      }
    }
  }

  function append(incoming) {
    if (!incoming || cap === 0) return ticks.length;
    const list = Array.isArray(incoming) ? incoming : Array.from(incoming);
    if (list.length === 0) return ticks.length;

    let lastTime = ticks.length > 0 ? ticks[ticks.length - 1].time : -Infinity;
    let needsSort = false;

    for (const tick of list) {
      if (!tick || !Number.isFinite(tick.time)) continue;
      if (shouldDedupe && tick.id !== undefined && tick.id !== null) {
        const key = String(tick.id);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
      }
      if (tick.time < lastTime) needsSort = true;
      else lastTime = tick.time;
      ticks.push(tick);
    }

    if (needsSort) {
      ticks.sort((a, b) => a.time - b.time);
    }
    if (ticks.length > cap) {
      ticks = ticks.slice(ticks.length - cap);
      if (shouldDedupe) rebuildSeenIds();
    }
    return ticks.length;
  }

  function setBars(bars) {
    clear();
    if (!Array.isArray(bars) || bars.length === 0) return 0;
    const extracted = [];
    for (const bar of bars) {
      const barTicks = Array.isArray(bar?.rawTicks)
        ? bar.rawTicks
        : (Array.isArray(bar?.ticks) ? bar.ticks : null);
      if (barTicks) {
        for (const tick of barTicks) extracted.push(tick);
      }
    }
    return extracted.length > 0 ? append(extracted) : 0;
  }

  function getAll() {
    return ticks.slice();
  }

  function getRange(from = -Infinity, to = Infinity) {
    if (ticks.length === 0) return [];
    const lo = Number.isFinite(from) ? from : -Infinity;
    const hi = Number.isFinite(to) ? to : Infinity;
    if (lo > hi) return [];
    return ticks.filter((t) => t.time >= lo && t.time <= hi);
  }

  function clear() {
    ticks = [];
    if (shouldDedupe) seenIds = new Set();
  }

  function size() {
    return ticks.length;
  }

  function hasTicks() {
    return ticks.length > 0;
  }

  return { append, setBars, getAll, getRange, clear, size, hasTicks };
}

/**
 * Re-aggregate raw classified ticks into interval footprint bars using FootprintAggregator.
 */
export function reaggregateFromRawTicks(
  rawTicks,
  { intervalSec, aggPeriodSec, tickSize, rowTicks = 1, minTradeSize = 0 } = {},
) {
  const tickList = Array.isArray(rawTicks)
    ? rawTicks
    : (typeof rawTicks?.getAll === 'function' ? rawTicks.getAll() : null);
  if (!Array.isArray(tickList) || tickList.length === 0) return [];
  const effectiveIntervalSec = intervalSec !== undefined ? intervalSec : aggPeriodSec;
  if (!Number.isFinite(effectiveIntervalSec) || effectiveIntervalSec <= 0) {
    throw new RangeError('intervalSec must be a positive finite number');
  }
  if (!Number.isFinite(tickSize) || tickSize <= 0) {
    throw new RangeError('tickSize must be a positive finite number');
  }

  const effectiveRowTicks = Number.isFinite(rowTicks) && rowTicks >= 1 ? Math.floor(rowTicks) : 1;
  const effectiveMinSize = Number.isFinite(minTradeSize) && minTradeSize > 0 ? minTradeSize : 0;

  let ordered = tickList;
  for (let i = 1; i < tickList.length; i++) {
    if (tickList[i].time < tickList[i - 1].time) {
      ordered = tickList.slice().sort((a, b) => a.time - b.time);
      break;
    }
  }

  const agg = new FootprintAggregator(
    { mode: 'interval', seconds: effectiveIntervalSec, anchorSec: 0 },
    tickSize,
    effectiveRowTicks,
    { minTradeSize: effectiveMinSize },
  );

  const bars = [];
  for (const tick of ordered) {
    if (!tick || !Number.isFinite(tick.time) || !Number.isFinite(tick.price) || !Number.isFinite(tick.qty)) {
      continue;
    }
    const { bar, isNew } = agg.onTick(tick);
    if (isNew || bars.length === 0) {
      bars.push(bar);
    } else {
      bars[bars.length - 1] = bar;
    }
  }
  return bars;
}

function mergeBarsIntoBuckets(bars, aggPeriodSec) {
  if (!Number.isFinite(aggPeriodSec) || aggPeriodSec <= 0) return bars;
  const buckets = new Map();
  const order = [];

  for (const bar of bars) {
    if (!bar || !Number.isFinite(bar.time)) continue;
    const bucketTime = Math.floor(bar.time / aggPeriodSec) * aggPeriodSec;
    let bucket = buckets.get(bucketTime);
    if (!bucket) {
      bucket = {
        time: bucketTime,
        rowSize: bar.rowSize,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        delta: 0,
        minDelta: null,
        maxDelta: null,
        tradeCount: 0,
        hasTradeCount: false,
        partial: undefined,
        cellMap: new Map(),
      };
      buckets.set(bucketTime, bucket);
      order.push(bucket);
    }

    if (bucket.open === undefined && Number.isFinite(bar.open)) bucket.open = bar.open;
    if (Number.isFinite(bar.high)) {
      bucket.high = Number.isFinite(bucket.high) ? Math.max(bucket.high, bar.high) : bar.high;
    }
    if (Number.isFinite(bar.low)) {
      bucket.low = Number.isFinite(bucket.low) ? Math.min(bucket.low, bar.low) : bar.low;
    }
    if (Number.isFinite(bar.close)) bucket.close = bar.close;

    const prevDelta = bucket.delta;
    const barMinDelta = Number.isFinite(bar.minDelta) ? prevDelta + bar.minDelta : prevDelta + (bar.delta ?? 0);
    const barMaxDelta = Number.isFinite(bar.maxDelta) ? prevDelta + bar.maxDelta : prevDelta + (bar.delta ?? 0);
    bucket.minDelta = bucket.minDelta === null ? Math.min(0, barMinDelta) : Math.min(bucket.minDelta, barMinDelta);
    bucket.maxDelta = bucket.maxDelta === null ? Math.max(0, barMaxDelta) : Math.max(bucket.maxDelta, barMaxDelta);
    bucket.delta += Number.isFinite(bar.delta) ? bar.delta : 0;

    if (Number.isFinite(bar.tradeCount)) {
      bucket.tradeCount += bar.tradeCount;
      bucket.hasTradeCount = true;
    }
    if (bar.partial === true) bucket.partial = true;
    else if (bar.partial === false && bucket.partial === undefined) bucket.partial = false;

    for (const cell of bar.cells ?? []) {
      if (!cell || !Number.isFinite(cell.price)) continue;
      let existing = bucket.cellMap.get(cell.price);
      if (!existing) {
        existing = { price: cell.price, bidVol: 0, askVol: 0 };
        bucket.cellMap.set(cell.price, existing);
      }
      existing.bidVol += Number.isFinite(cell.bidVol) ? cell.bidVol : 0;
      existing.askVol += Number.isFinite(cell.askVol) ? cell.askVol : 0;
    }
  }

  return order.map((b) => {
    const merged = {
      time: b.time,
      rowSize: b.rowSize,
      cells: Array.from(b.cellMap.values()).sort((x, y) => y.price - x.price),
      delta: b.delta,
    };
    if (Number.isFinite(b.open)) merged.open = b.open;
    if (Number.isFinite(b.high)) merged.high = b.high;
    if (Number.isFinite(b.low)) merged.low = b.low;
    if (Number.isFinite(b.close)) merged.close = b.close;
    if (b.minDelta !== null) merged.minDelta = b.minDelta;
    if (b.maxDelta !== null) merged.maxDelta = b.maxDelta;
    if (b.hasTradeCount) merged.tradeCount = b.tradeCount;
    if (b.partial !== undefined) merged.partial = b.partial;
    return merged;
  });
}

/**
 * Regroup existing footprint bars by `effectiveRowTicks`, optionally merge by `aggPeriodSec`,
 * and optionally filter cells by `minTradeSize`. Preserves `partial` metadata on each bar.
 */
export function reaggregateFootprintBars(
  bars,
  {
    rowSizeMode = 'auto',
    rowTicks = 1,
    targetRows = 10,
    priceStepUnit = 'ticks',
    rowPriceStep = 0,
    tickSize = 1,
    minTradeSize = 0,
    aggPeriodSec = 0,
  } = {},
) {
  const modeSettings = { rowSizeMode, rowTicks, targetRows, priceStepUnit, rowPriceStep };
  if (!Array.isArray(bars) || bars.length === 0) {
    const effectiveRowTicks = resolveFootprintRowTicks([], tickSize, modeSettings);
    return { bars: [], effectiveRowTicks };
  }

  const timeMerged = Number.isFinite(aggPeriodSec) && aggPeriodSec > 0
    ? mergeBarsIntoBuckets(bars, Math.floor(aggPeriodSec))
    : bars;

  const effectiveRowTicks = resolveFootprintRowTicks(timeMerged, tickSize, modeSettings);
  const minSize = Number.isFinite(minTradeSize) && minTradeSize > 0 ? minTradeSize : 0;

  const safeTickSize = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 1;
  const targetRowSize = safeTickSize * effectiveRowTicks;

  const out = timeMerged.map(bar => {
    const safeRowSize = Number.isFinite(bar?.rowSize) && bar.rowSize > 0 ? bar.rowSize : safeTickSize;
    const baseBar = Array.isArray(bar?.cells) && safeRowSize === bar?.rowSize
      ? bar
      : {
          ...bar,
          cells: Array.isArray(bar?.cells) ? bar.cells : [],
          rowSize: safeRowSize,
        };

    let grouped;
    if (Number.isFinite(targetRowSize) && targetRowSize > 0 && Math.abs(targetRowSize - safeRowSize * effectiveRowTicks) > 1e-12) {
      const sides = [];
      for (const { price, bidVol, askVol } of baseBar.cells) {
        if (bidVol) sides.push({ price, qty: bidVol, side: 'bid' });
        if (askVol) sides.push({ price, qty: askVol, side: 'ask' });
      }
      const { cells, rowSize } = computeFootprint(baseBar.time, sides, targetRowSize, 1);
      grouped = { ...baseBar, cells, rowSize };
    } else {
      grouped = groupRows(baseBar, effectiveRowTicks);
    }

    if (minSize <= 0) {
      return bar?.partial !== undefined ? { ...grouped, partial: bar.partial } : grouped;
    }

    const filteredCells = [];
    let delta = 0;
    for (const cell of grouped.cells) {
      const bidVol = cell.bidVol >= minSize ? cell.bidVol : 0;
      const askVol = cell.askVol >= minSize ? cell.askVol : 0;
      if (bidVol > 0 || askVol > 0) {
        filteredCells.push({ price: cell.price, bidVol, askVol });
        delta += askVol - bidVol;
      }
    }

    const result = {
      ...grouped,
      cells: filteredCells,
      delta,
    };
    if (bar?.partial !== undefined) {
      result.partial = bar.partial;
    }
    return result;
  });

  return { bars: out, effectiveRowTicks };
}

/**
 * Unified client-side footprint re-aggregation entry point (no network calls).
 * Uses `rawTickCache` when available; otherwise falls back to `bars`.
 * Automatically resolves ATR `effectiveRowTicks` when `settings.rowSizeMode === 'auto'`.
 */
export function reaggregateFootprint(
  { rawTickCache, bars = [] } = {},
  settings = {},
  { chartIntervalSec = 60, tickSize = 1, atrPeriod = 14, atrFactor = 0.2, minTicks = 1, maxTicks = 500 } = {},
) {
  const rawMode = typeof settings?.rowSizeMode === 'string' ? settings.rowSizeMode.trim().toLowerCase() : 'auto';
  const rowSizeMode = (rawMode === 'manual' || rawMode === 'count' || rawMode === 'price') ? rawMode : 'auto';
  const manualTicks = Number.isFinite(settings?.rowTicks) && settings.rowTicks >= 1
    ? Math.floor(settings.rowTicks)
    : 1;
  const targetRows = Number.isFinite(settings?.targetRows) && settings.targetRows >= 1
    ? Math.round(settings.targetRows)
    : 10;
  const priceStepUnit = settings?.priceStepUnit === 'price' ? 'price' : 'ticks';
  const rowPriceStep = Number.isFinite(settings?.rowPriceStep) && settings.rowPriceStep > 0
    ? settings.rowPriceStep
    : 0;
  const aggPeriodSec = Number.isFinite(settings?.aggPeriodSec) && settings.aggPeriodSec > 0
    ? Math.floor(settings.aggPeriodSec)
    : 0;
  const minTradeSize = Number.isFinite(settings?.minTradeSize) && settings.minTradeSize > 0
    ? settings.minTradeSize
    : 0;
  const effectiveIntervalSec = aggPeriodSec > 0
    ? aggPeriodSec
    : (Number.isFinite(chartIntervalSec) && chartIntervalSec > 0 ? Math.floor(chartIntervalSec) : 60);

  const safeTickSize = Number.isFinite(tickSize) && tickSize > 0
    ? tickSize
    : (Number.isFinite(bars?.[0]?.rowSize) && bars[0].rowSize > 0 ? bars[0].rowSize : 1);

  const hasTicks = Array.isArray(rawTickCache)
    ? rawTickCache.length > 0
    : (typeof rawTickCache?.hasTicks === 'function'
      ? rawTickCache.hasTicks()
      : (rawTickCache?.size?.() ?? 0) > 0);

  if (hasTicks) {
    if (rowSizeMode === 'manual' || rowSizeMode === 'price') {
      const fixedTicks = resolveFootprintRowTicks([], safeTickSize, {
        rowSizeMode,
        rowTicks: manualTicks,
        priceStepUnit,
        rowPriceStep,
      }, { minTicks, maxTicks: Math.max(maxTicks, 5000) });
      const resultBars = reaggregateFromRawTicks(rawTickCache, {
        intervalSec: effectiveIntervalSec,
        tickSize: safeTickSize,
        rowTicks: fixedTicks,
        minTradeSize,
      });
      return {
        bars: resultBars,
        effectiveRowTicks: fixedTicks,
        effectiveIntervalSec,
        usedRawTicks: true,
      };
    }

    const baseBars = reaggregateFromRawTicks(rawTickCache, {
      intervalSec: effectiveIntervalSec,
      tickSize: safeTickSize,
      rowTicks: 1,
      minTradeSize,
    });
    const effectiveRowTicks = rowSizeMode === 'count'
      ? computeRowTicksForTargetRows(baseBars, safeTickSize, targetRows, {
          minTicks,
          maxTicks: Math.max(maxTicks, 5000),
        })
      : computeAutoRowTicks(baseBars, safeTickSize, {
          atrPeriod,
          atrFactor,
          minTicks,
          maxTicks,
        });
    const resultBars = effectiveRowTicks === 1
      ? baseBars
      : reaggregateFromRawTicks(rawTickCache, {
          intervalSec: effectiveIntervalSec,
          tickSize: safeTickSize,
          rowTicks: effectiveRowTicks,
          minTradeSize,
        });
    return {
      bars: resultBars,
      effectiveRowTicks,
      effectiveIntervalSec,
      usedRawTicks: true,
    };
  }

  const res = reaggregateFootprintBars(bars, {
    rowSizeMode,
    rowTicks: manualTicks,
    targetRows,
    priceStepUnit,
    rowPriceStep,
    tickSize: safeTickSize,
    minTradeSize,
    aggPeriodSec,
  });
  return {
    bars: res.bars,
    effectiveRowTicks: res.effectiveRowTicks,
    effectiveIntervalSec,
    usedRawTicks: false,
  };
}

/**
 * Compute POC (Point of Control) and Value Area (VAH / VAL) for a footprint bar.
 * Matches TradingView / openalgo-charts Value Area expansion from POC outward.
 */
export function computeBarPocAndValueArea(bar, { valueAreaPercent = 0.7 } = {}) {
  const cells = Array.isArray(bar?.cells) ? bar.cells : [];
  const rawPct = Number(valueAreaPercent);
  const pct = Number.isFinite(rawPct) && rawPct > 0
    ? Math.min(1, Math.max(0.01, rawPct > 1 && rawPct <= 100 ? rawPct / 100 : rawPct))
    : 0.7;

  if (cells.length === 0) {
    return {
      pocPrice: null,
      pocVolume: 0,
      vah: null,
      val: null,
      totalVolume: 0,
      valueAreaVolume: 0,
      valueAreaPercent: pct,
      cellCount: 0,
    };
  }

  const sorted = [...cells]
    .filter((c) => c && Number.isFinite(c.price))
    .sort((a, b) => b.price - a.price);

  if (sorted.length === 0) {
    return {
      pocPrice: null,
      pocVolume: 0,
      vah: null,
      val: null,
      totalVolume: 0,
      valueAreaVolume: 0,
      valueAreaPercent: pct,
      cellCount: 0,
    };
  }

  const vols = sorted.map((c) => Math.max(0, Number(c.bidVol) || 0) + Math.max(0, Number(c.askVol) || 0));
  let totalVolume = 0;
  let pocIdx = 0;
  for (let i = 0; i < vols.length; i++) {
    totalVolume += vols[i];
    if (vols[i] > vols[pocIdx]) pocIdx = i;
  }

  const target = totalVolume * pct;
  let upper = pocIdx;
  let lower = pocIdx;
  let acc = vols[pocIdx];

  while (acc < target && (upper > 0 || lower < vols.length - 1)) {
    const upVol = upper > 0 ? vols[upper - 1] : -1;
    const downVol = lower < vols.length - 1 ? vols[lower + 1] : -1;
    if (upVol >= downVol) {
      upper -= 1;
      acc += vols[upper];
    } else {
      lower += 1;
      acc += vols[lower];
    }
  }

  return {
    pocPrice: sorted[pocIdx].price,
    pocVolume: vols[pocIdx],
    vah: sorted[upper].price,
    val: sorted[lower].price,
    totalVolume,
    valueAreaVolume: acc,
    valueAreaPercent: pct,
    cellCount: sorted.length,
  };
}

/**
 * Compute diagonal imbalances and consecutive stacked imbalances for a footprint bar.
 * Supports `stackedImbalances = 0` to disable stacked detection without throwing.
 */
export function computeBarImbalances(
  bar,
  { imbalanceRatio = 3, imbalanceThreshold = 0, stackedImbalances = 3 } = {},
) {
  const cells = Array.isArray(bar?.cells) ? bar.cells : [];
  if (cells.length === 0) {
    return {
      diagonal: [],
      buyImbalances: [],
      sellImbalances: [],
      stacked: [],
      stackedBuy: [],
      stackedSell: [],
    };
  }

  const ratio = Number.isFinite(imbalanceRatio) && imbalanceRatio > 0 ? imbalanceRatio : 3;
  const threshold = Number.isFinite(imbalanceThreshold) && imbalanceThreshold >= 0 ? imbalanceThreshold : 0;
  const minStack = Number.isFinite(stackedImbalances) ? Math.max(0, Math.round(stackedImbalances)) : 3;
  const rowSize = Number.isFinite(bar?.rowSize) && bar.rowSize > 0 ? bar.rowSize : undefined;

  const diagonal = diagonalImbalances(cells, ratio, rowSize, threshold);
  const buyImbalances = diagonal.filter((item) => item.side === 'buy');
  const sellImbalances = diagonal.filter((item) => item.side === 'sell');

  const stacked = minStack >= 1
    ? computeStackedImbalances(cells, ratio, minStack, rowSize, threshold)
    : [];
  const stackedBuy = stacked.filter((item) => item.side === 'buy');
  const stackedSell = stacked.filter((item) => item.side === 'sell');

  return {
    diagonal,
    buyImbalances,
    sellImbalances,
    stacked,
    stackedBuy,
    stackedSell,
  };
}

function resolveSessionDayKey(timeSec, timezone) {
  if (!Number.isFinite(timeSec)) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(timeSec * 1000));
  } catch {
    return new Date(timeSec * 1000).toISOString().slice(0, 10);
  }
}

/**
 * Compute TradingView-style summary row statistics per bar:
 * Total Volume, Ask Volume, Bid Volume, Delta, Delta %, CVD (with optional session reset),
 * Min/Max Delta, Trades, Cumulative Volume, CVD Ratio, and POC/VAH/VAL.
 */
export function computeFootprintSummary(
  bars,
  { cvdReset = 'none', cvdOffset = 0, timezone = 'UTC', valueAreaPercent = 0.7 } = {},
) {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const resetBySession = cvdReset === 'session';
  let cvd = Number.isFinite(cvdOffset) ? cvdOffset : 0;
  let cumVolume = 0;
  let prevSessionKey = null;

  return bars.map((bar) => {
    let bidVolume = 0;
    let askVolume = 0;
    for (const cell of bar?.cells ?? []) {
      bidVolume += Number.isFinite(cell?.bidVol) ? cell.bidVol : 0;
      askVolume += Number.isFinite(cell?.askVol) ? cell.askVol : 0;
    }
    const volume = bidVolume + askVolume;
    const delta = Number.isFinite(bar?.delta) ? bar.delta : (askVolume - bidVolume);
    const deltaPct = volume > 0 ? (delta / volume) * 100 : 0;

    if (resetBySession) {
      const sessionKey = resolveSessionDayKey(bar?.time, timezone);
      if (prevSessionKey !== null && sessionKey !== prevSessionKey) {
        cvd = 0;
        cumVolume = 0;
      }
      prevSessionKey = sessionKey;
    }

    cvd += delta;
    cumVolume += volume;
    const cvdRatio = cumVolume > 0 ? cvd / cumVolume : 0;
    const { pocPrice, vah, val } = computeBarPocAndValueArea(bar, { valueAreaPercent });

    return {
      time: bar?.time ?? null,
      volume,
      askVolume,
      bidVolume,
      delta,
      deltaPct,
      cvd,
      minDelta: Number.isFinite(bar?.minDelta) ? bar.minDelta : null,
      maxDelta: Number.isFinite(bar?.maxDelta) ? bar.maxDelta : null,
      trades: Number.isFinite(bar?.tradeCount) ? bar.tradeCount : null,
      cumVolume,
      cvdRatio,
      poc: pocPrice,
      vah,
      val,
    };
  });
}
