function safeCall(fn) {
  if (typeof fn !== 'function') return undefined;
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function toSafeString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function toNonNegInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function toRatio(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function toNullableTimestamp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  const floored = Math.floor(value);
  return floored === 0 ? 0 : floored;
}

function toNullableFiniteNumber(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return value === 0 ? 0 : value;
}

function normalizePriceRange(range) {
  const obj = range && typeof range === 'object' ? range : undefined;
  const rawMin = obj?.min ?? obj?.from;
  const rawMax = obj?.max ?? obj?.to;
  let min = toNullableFiniteNumber(rawMin);
  let max = toNullableFiniteNumber(rawMax);
  if (min !== null && max !== null && min > max) {
    [min, max] = [max, min];
  }
  return { min, max };
}

function normalizeTimeRange(range) {
  const obj = range && typeof range === 'object' ? range : undefined;
  let from = toNullableTimestamp(obj?.from);
  let to = toNullableTimestamp(obj?.to);
  if (from !== null && to !== null && from > to) {
    [from, to] = [to, from];
  }
  return { from, to };
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

/**
 * Create a read-only debug accessor exposing only sanitized summary state.
 * @param {{ getWorkspaceState?: () => unknown, getHeatmapState?: () => unknown, getInteractionState?: () => unknown, extended?: boolean }} [deps]
 */
export function createDeskDebug({
  getWorkspaceState,
  getHeatmapState,
  getInteractionState,
  extended = false,
} = {}) {
  function getState() {
    const ws = safeCall(getWorkspaceState);
    const hm = safeCall(getHeatmapState);
    const ix = safeCall(getInteractionState);

    const wsObj = ws && typeof ws === 'object' ? ws : undefined;
    const hmObj = hm && typeof hm === 'object' ? hm : undefined;
    const ixObj = ix && typeof ix === 'object' ? ix : undefined;

    const hasExtended = Boolean(extended)
      || typeof getInteractionState === 'function'
      || Boolean(
        wsObj
          && ('priceRange' in wsObj
            || 'lastPrice' in wsObj
            || 'candlesInView' in wsObj
            || 'visibleTimeRange' in wsObj
            || 'scale' in wsObj
            || 'toggles' in wsObj),
      );

    const hasActiveTool = Boolean(
      (wsObj && 'activeTool' in wsObj) || (ixObj && 'activeTool' in ixObj),
    );
    const rawActiveTool = ixObj && 'activeTool' in ixObj
      ? ixObj.activeTool
      : wsObj?.activeTool;

    const fp = wsObj ? wsObj.footprint : undefined;
    const bf = fp && typeof fp === 'object' ? fp.backfill : undefined;
    const tpo = wsObj ? wsObj.tpo : undefined;
    const fpOptions = wsObj?.footprintOptions && typeof wsObj.footprintOptions === 'object' ? wsObj.footprintOptions : undefined;
    const fpCov = wsObj?.footprintCoverage && typeof wsObj.footprintCoverage === 'object' ? wsObj.footprintCoverage : undefined;
    const tpoOptions = wsObj?.tpoOptions && typeof wsObj.tpoOptions === 'object' ? wsObj.tpoOptions : undefined;
    const heatmapOptions = wsObj?.heatmapOptions && typeof wsObj.heatmapOptions === 'object' ? wsObj.heatmapOptions : undefined;

    const barsWithData = toNonNegInt(fp?.barsWithData);
    const expectedBars = toNonNegInt(fp?.expectedBars);
    const rawRatio = fp?.ratio;
    const ratio = rawRatio === undefined && expectedBars > 0
      ? toRatio(barsWithData / expectedBars)
      : toRatio(rawRatio);

    const backfillState = typeof bf?.state === 'string' && bf.state.length > 0
      ? bf.state
      : 'idle';

    const baseState = {
      symbol: toSafeString(wsObj?.symbol, ''),
      interval: toSafeString(wsObj?.interval, ''),
      barCount: toNonNegInt(wsObj?.barCount),
      footprint: {
        barsWithData,
        expectedBars,
        ratio,
        partialBars: toNonNegInt(fp?.partialBars),
        backfill: {
          state: backfillState,
          progress: toRatio(bf?.progress),
        },
      },
      tpo: {
        enabled: Boolean(tpo?.enabled),
        sessions: toNonNegInt(tpo?.sessions),
      },
      heatmap: {
        enabled: Boolean(hmObj?.enabled),
        columns: toNonNegInt(hmObj?.columns),
        collectedSince: toNullableTimestamp(hmObj?.collectedSince),
        ...(Number.isFinite(hmObj?.yPriceMin) ? { yPriceMin: hmObj.yPriceMin } : {}),
        ...(Number.isFinite(hmObj?.yPriceMax) ? { yPriceMax: hmObj.yPriceMax } : {}),
        ...(Number.isFinite(hmObj?.bubblesCount) ? { bubblesCount: toNonNegInt(hmObj.bubblesCount) } : {}),
        ...(Number.isFinite(hmObj?.drawRectCount) ? { drawRectCount: toNonNegInt(hmObj.drawRectCount) } : {}),
      },
      ...(fpOptions ? { footprintOptions: { ...fpOptions } } : {}),
      ...(fpCov
        ? {
            footprintCoverage: {
              totalBars: toNonNegInt(fpCov.totalBars),
              footprintBars: toNonNegInt(fpCov.footprintBars),
              missingCount: toNonNegInt(fpCov.missingCount),
              partialCount: toNonNegInt(fpCov.partialCount),
            },
          }
        : {}),
      ...(tpoOptions ? { tpoOptions: { ...tpoOptions } } : {}),
      ...(heatmapOptions ? { heatmapOptions: { ...heatmapOptions } } : {}),
      ...(hasActiveTool
        ? { activeTool: typeof rawActiveTool === 'string' ? rawActiveTool : null }
        : {}),
    };

    if (!hasExtended) {
      return deepFreeze(baseState);
    }

    const wsScale = wsObj?.scale && typeof wsObj.scale === 'object' ? wsObj.scale : undefined;
    const ixScale = ixObj?.scale && typeof ixObj.scale === 'object' ? ixObj.scale : undefined;
    const scaleObj = wsScale || ixScale ? { ...wsScale, ...ixScale } : undefined;

    const wsToggles = wsObj?.toggles && typeof wsObj.toggles === 'object' ? wsObj.toggles : undefined;
    const ixToggles = ixObj?.toggles && typeof ixObj.toggles === 'object' ? ixObj.toggles : undefined;
    const togglesObj = wsToggles || ixToggles ? { ...wsToggles, ...ixToggles } : undefined;

    return deepFreeze({
      ...baseState,
      priceRange: normalizePriceRange(
        ixObj?.priceRange !== undefined ? ixObj.priceRange : wsObj?.priceRange,
      ),
      lastPrice: toNullableFiniteNumber(
        ixObj?.lastPrice !== undefined ? ixObj.lastPrice : wsObj?.lastPrice,
      ),
      candlesInView: toNonNegInt(
        ixObj?.candlesInView !== undefined ? ixObj.candlesInView : wsObj?.candlesInView,
      ),
      visibleTimeRange: normalizeTimeRange(
        ixObj?.visibleTimeRange !== undefined ? ixObj.visibleTimeRange : wsObj?.visibleTimeRange,
      ),
      scale: {
        auto: Boolean(scaleObj?.auto),
        log: Boolean(scaleObj?.log),
        percent: Boolean(scaleObj?.percent),
        invert: Boolean(scaleObj?.invert),
      },
      toggles: {
        footprint: togglesObj?.footprint !== undefined
          ? Boolean(togglesObj.footprint)
          : Boolean(fp?.enabled),
        tpo: togglesObj?.tpo !== undefined
          ? Boolean(togglesObj.tpo)
          : Boolean(tpo?.enabled),
        heatmap: togglesObj?.heatmap !== undefined
          ? Boolean(togglesObj.heatmap)
          : Boolean(hmObj?.enabled),
      },
    });
  }

  return Object.freeze({ getState });
}

/**
 * Install the read-only deskDebug accessor onto a target object (default: window).
 * @param {{ getWorkspaceState?: () => unknown, getHeatmapState?: () => unknown, getInteractionState?: () => unknown, extended?: boolean }} [deps]
 * @param {object} [target]
 */
export function installDeskDebug(deps = {}, target = globalThis.window) {
  const deskDebug = createDeskDebug(deps);
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) {
    return deskDebug;
  }
  const existing = Object.getOwnPropertyDescriptor(target, 'deskDebug');
  if (existing && !existing.configurable) {
    return target.deskDebug;
  }
  Object.defineProperty(target, 'deskDebug', {
    value: deskDebug,
    writable: false,
    enumerable: true,
    configurable: false,
  });
  return deskDebug;
}
