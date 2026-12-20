const STYLE_ID = 'md-chart-interactions-css';
const INVALIDATE_FULL = 3;
const DEFAULT_RIGHT_OFFSET = 4;
const WHEEL_ZOOM_STEP = 1.12;
const PRICE_AXIS_DRAG_SENSITIVITY = 0.008;
const RETURN_TO_CHART_BAR_THRESHOLD = 40;
const SCROLL_TO_LATEST_OFFSET_THRESHOLD = -2;

const OVERLAY_CSS = `
.md-ci-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 25;
  font-family: Inter, 'Malgun Gothic', system-ui, sans-serif;
}
.md-ci-overlay > * {
  pointer-events: auto;
}
.chart-return-btn[hidden],
.chart-latest-btn[hidden] {
  display: none !important;
}
`;

function ensureStyles(doc) {
  if (!doc || typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return;
  if (!doc.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = OVERLAY_CSS;
  doc.head.appendChild(style);
}

function toggleClass(el, name, active) {
  if (!el?.classList) return;
  if (typeof el.classList.toggle === 'function') {
    el.classList.toggle(name, Boolean(active));
  } else if (active) {
    el.classList.add?.(name);
  } else {
    el.classList.remove?.(name);
  }
}

function getLastFinitePrice(chart, series) {
  const data = typeof series?.getData === 'function'
    ? series.getData()
    : (typeof series?.data === 'function'
      ? series.data()
      : (typeof chart?.primaryBars === 'function' ? chart.primaryBars() : null));
  if (!Array.isArray(data) || data.length === 0) return null;
  for (let i = data.length - 1; i >= 0; i -= 1) {
    const item = data[i];
    if (!item || typeof item !== 'object') continue;
    const val = Number.isFinite(item.close) ? item.close : item.value;
    if (Number.isFinite(val)) return val;
  }
  return null;
}

function sameScaleState(a, b) {
  return Boolean(a && b)
    && a.auto === b.auto
    && a.log === b.log
    && a.percent === b.percent
    && a.invert === b.invert;
}

function clampPriceRange(range, { minMove = 0, mode = 'linear', lastPrice = null, clampLastPrice = false } = {}) {
  if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) {
    if (Number.isFinite(lastPrice)) {
      const pad = Math.max(Math.abs(lastPrice) * 0.02, minMove > 0 ? minMove * 10 : 1e-4);
      const min = mode === 'logarithmic' ? Math.max(1e-10, lastPrice - pad) : lastPrice - pad;
      return { min, max: lastPrice + pad };
    }
    return { min: 0, max: 1 };
  }

  let { min, max } = range;
  if (min > max) {
    const tmp = min;
    min = max;
    max = tmp;
  }

  const ref = Number.isFinite(lastPrice) ? Math.abs(lastPrice) : Math.max(Math.abs(min), Math.abs(max), 1);
  const minSpan = minMove > 0 ? minMove * 10 : Math.max(ref * 1e-6, 1e-9);
  const maxSpan = Math.max(ref * 100, 1e12);

  let span = max - min;
  if (!Number.isFinite(span) || span < minSpan) {
    const center = (min + max) / 2;
    span = minSpan;
    min = center - span / 2;
    max = center + span / 2;
  } else if (span > maxSpan) {
    const center = (min + max) / 2;
    span = maxSpan;
    min = center - span / 2;
    max = center + span / 2;
  }

  if (clampLastPrice && Number.isFinite(lastPrice)) {
    const margin = span * 0.05;
    if (lastPrice < min) {
      min = lastPrice - margin;
      max = min + span;
    } else if (lastPrice > max) {
      max = lastPrice + margin;
      min = max - span;
    }
  }

  if (mode === 'logarithmic') {
    min = Math.max(1e-10, min);
    if (max <= min) {
      max = min * 1.01;
    }
  }

  return { min, max };
}

/**
 * Create a TradingView-style chart interaction controller and scale API.
 *
 * @param {object} [options]
 * @param {object} [options.widget]
 * @param {object} [options.chart]
 * @param {() => object | null | undefined} [options.getChart]
 * @param {object} [options.series]
 * @param {() => object | null | undefined} [options.getSeries]
 * @param {HTMLElement} [options.container]
 * @param {() => HTMLElement | null | undefined} [options.getContainer]
 * @param {() => number} [options.getBottomOverlayOffset]
 * @param {(state: { auto: boolean, log: boolean, percent: boolean, invert: boolean }) => void} [options.onScaleChange]
 */
export function createChartInteractions(options = {}) {
  const {
    widget,
    chart: staticChart,
    getChart,
    series: staticSeries,
    getSeries,
    container: staticContainer,
    getContainer,
    getBottomOverlayOffset,
    onScaleChange,
    onViewportChange,
  } = options;

  let destroyed = false;
  let lastNotifiedState = null;
  let dragState = null;
  let isPrimitiveDragging = false;
  let rafHandle = 0;
  let savedMousePan;
  let hasSavedMousePan = false;
  let layoutDirty = true;
  let cachedContainerHeight = 0;
  let cachedOverlayWidth = 0;
  let cachedDomTableHeight = 0;
  let resizeObserver = null;
  const observedTables = new Set();

  let overlayEl = null;
  let scalesEl = null;
  let btnAuto = null;
  let btnLog = null;
  let btnPercent = null;
  let btnReturn = null;
  let btnLatest = null;
  const cleanups = [];

  function resolveChart() {
    if (destroyed) return null;
    const c = (typeof getChart === 'function' ? getChart() : null)
      ?? staticChart
      ?? widget?.chart
      ?? null;
    if (!c || c.isDestroyed) return null;
    return c;
  }

  function resolveSeries(chart) {
    if (destroyed) return null;
    return (typeof getSeries === 'function' ? getSeries() : null)
      ?? staticSeries
      ?? widget?.series
      ?? chart?.primarySeries?.()
      ?? null;
  }

  function resolveContainer() {
    if (destroyed) return null;
    return (typeof getContainer === 'function' ? getContainer() : null)
      ?? staticContainer
      ?? widget?.root
      ?? null;
  }

  function getPrimaryPaneIndex(chart) {
    if (!chart) return 0;
    return typeof chart.primaryPaneIndex === 'function' ? chart.primaryPaneIndex() : 0;
  }

  function getPrimaryPane(chart) {
    if (!chart) return null;
    const idx = getPrimaryPaneIndex(chart);
    return chart.panes?.()?.[idx] ?? null;
  }

  function getTimeScale(chart) {
    if (!chart) return null;
    return typeof chart.timeScale === 'function' ? chart.timeScale() : (chart.timeScale ?? null);
  }

  function getPriceScale(chart, series) {
    if (!chart) return null;
    const fromSeries = series?.priceScale?.();
    if (fromSeries) return fromSeries;
    const pane = getPrimaryPane(chart);
    const fromPane = typeof pane?.priceScale === 'function' ? pane.priceScale() : pane?.priceScale;
    if (fromPane) return fromPane;
    const fromChart = typeof chart.priceScale === 'function' ? chart.priceScale() : chart.priceScale;
    return fromChart ?? pane?.scaleFor?.('right') ?? null;
  }

  function getPriceScaleOptions(priceScale) {
    if (!priceScale) return {};
    return (typeof priceScale.options === 'function' ? priceScale.options() : priceScale.options) ?? {};
  }

  function normalizeScaleMode(rawMode) {
    if (rawMode === 1 || rawMode === 'logarithmic') return 'logarithmic';
    if (rawMode === 2 || rawMode === 'percentage') return 'percentage';
    return 'linear';
  }

  function toNumericScaleMode(mode) {
    if (mode === 'logarithmic') return 1;
    if (mode === 'percentage') return 2;
    return 0;
  }

  function getPriceRange(priceScale) {
    if (!priceScale) return null;
    if (typeof priceScale.priceRange === 'function') {
      const r = priceScale.priceRange();
      if (r && Number.isFinite(r.min) && Number.isFinite(r.max)) {
        return { min: r.min, max: r.max };
      }
    }
    if (typeof priceScale.getVisibleRange === 'function') {
      const r = priceScale.getVisibleRange();
      if (r && Number.isFinite(r.from) && Number.isFinite(r.to)) {
        return { min: r.from, max: r.to };
      }
    }
    return null;
  }

  function setPriceRange(priceScale, range) {
    if (!priceScale || !range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return;
    if (typeof priceScale.setPriceRange === 'function') {
      priceScale.setPriceRange(range);
    } else if (typeof priceScale.setVisibleRange === 'function') {
      priceScale.setVisibleRange({ from: range.min, to: range.max });
    }
  }

  function invalidateFull(chart, autoScale = false) {
    if (!chart || typeof chart.invalidate !== 'function') return;
    const paneIndex = getPrimaryPaneIndex(chart);
    chart.invalidate(mask => {
      mask?.invalidateGlobal?.(INVALIDATE_FULL);
      mask?.invalidatePane?.(paneIndex, { level: INVALIDATE_FULL, autoScale });
    });
  }

  function notifyViewportMutation(chart, kind = 'pan') {
    if (!chart) return;
    if (typeof chart._maybeLoadHistory === 'function') {
      try {
        chart._maybeLoadHistory();
      } catch {
        // Ignore history loader errors during programmatic navigation.
      }
    } else if (typeof widget?.dataController?.loadMore === 'function') {
      const range = getTimeScale(chart)?.getVisibleLogicalRange?.() ?? chart.getVisibleLogicalRange?.();
      if (range && Number.isFinite(range.from) && range.from < 10) {
        try {
          void widget.dataController.loadMore();
        } catch {
          // Ignore fallback history loader errors.
        }
      }
    }
    if (typeof chart._emitViewport === 'function') {
      try {
        chart._emitViewport(kind);
      } catch {
        // Ignore viewport event emit errors.
      }
    } else {
      onViewportChange?.();
    }
  }

  function readScaleState(chart) {
    if (!chart) {
      return {
        auto: true,
        log: false,
        percent: false,
        invert: false,
        inverted: false,
        priceRange: null,
        visibleTimeRange: null,
        candlesInView: null,
      };
    }
    const paneIndex = getPrimaryPaneIndex(chart);
    const axisState = typeof chart.priceAxisState === 'function'
      ? chart.priceAxisState(paneIndex, 'right')
      : null;
    const series = resolveSeries(chart);
    const priceScale = getPriceScale(chart, series);
    const psOpts = getPriceScaleOptions(priceScale);
    const mode = normalizeScaleMode(axisState?.mode ?? psOpts.mode ?? 'linear');
    const auto = axisState?.autoFit ?? priceScale?.autoScale ?? psOpts.autoScale ?? true;
    const inverted = axisState?.inverted ?? psOpts.inverted ?? psOpts.invertScale ?? false;
    const pr = getPriceRange(priceScale);
    const ts = getTimeScale(chart);
    const visibleTimeRange = typeof ts?.getVisibleRange === 'function' ? (ts.getVisibleRange() ?? null) : null;
    const logicalRange = typeof ts?.getVisibleLogicalRange === 'function' ? ts.getVisibleLogicalRange() : null;
    const candlesInView = logicalRange && Number.isFinite(logicalRange.from) && Number.isFinite(logicalRange.to)
      ? Math.max(0, Math.round(logicalRange.to - logicalRange.from))
      : null;
    return {
      auto: Boolean(auto),
      log: mode === 'logarithmic',
      percent: mode === 'percentage',
      invert: Boolean(inverted),
      inverted: Boolean(inverted),
      priceRange: pr ? { from: pr.min, to: pr.max } : null,
      visibleTimeRange,
      candlesInView,
    };
  }

  function notifyIfChanged(prevState, nextState) {
    refreshOverlay();
    if (typeof onScaleChange !== 'function') return;
    const baseline = prevState ?? lastNotifiedState;
    if (!baseline || !sameScaleState(baseline, nextState)) {
      lastNotifiedState = { ...nextState };
      onScaleChange({ ...nextState });
    }
  }

  function applyPriceScalePatch(chart, patch) {
    if (!chart) return;
    if (typeof chart.setPriceScaleOptions === 'function') {
      chart.setPriceScaleOptions(patch, 'primary');
      return;
    }
    const paneIndex = getPrimaryPaneIndex(chart);
    if (typeof chart.setPriceAxisOptions === 'function') {
      chart.setPriceAxisOptions(paneIndex, 'right', patch);
      return;
    }
    const priceScale = getPriceScale(chart, resolveSeries(chart));
    if (typeof priceScale?.setOptions === 'function') {
      priceScale.setOptions(patch);
    } else if (typeof priceScale?.applyOptions === 'function') {
      const lwPatch = {};
      if ('mode' in patch) lwPatch.mode = toNumericScaleMode(patch.mode);
      if ('inverted' in patch) lwPatch.invertScale = Boolean(patch.inverted);
      if ('autoScale' in patch) lwPatch.autoScale = Boolean(patch.autoScale);
      priceScale.applyOptions(lwPatch);
    }
    invalidateFull(chart, readScaleState(chart).auto);
  }

  function setAutoScaleInternal(chart, enabled) {
    const on = Boolean(enabled);
    const paneIndex = getPrimaryPaneIndex(chart);
    if (typeof chart.setPriceAxisAutoFit === 'function') {
      chart.setPriceAxisAutoFit(paneIndex, 'right', on);
    } else if (typeof chart.setAutoScale === 'function') {
      chart.setAutoScale(on);
    }
    const priceScale = getPriceScale(chart, resolveSeries(chart));
    if (typeof priceScale?.setAutoScale === 'function') {
      priceScale.setAutoScale(on);
    } else if (typeof priceScale?.applyOptions === 'function') {
      priceScale.applyOptions({ autoScale: on });
    }
    invalidateFull(chart, on);
  }

  function getScaleState() {
    return readScaleState(resolveChart());
  }

  function setAutoScale(enabled) {
    const chart = resolveChart();
    if (!chart) return false;
    const prev = readScaleState(chart);
    setAutoScaleInternal(chart, enabled);
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
    return next.auto;
  }

  function setLog(enabled) {
    const chart = resolveChart();
    if (!chart) return false;
    const prev = readScaleState(chart);
    const on = Boolean(enabled);
    const mode = on ? 'logarithmic' : (prev.log ? 'linear' : (prev.percent ? 'percentage' : 'linear'));
    applyPriceScalePatch(chart, { mode });
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
    return next.log;
  }

  function setPercent(enabled) {
    const chart = resolveChart();
    if (!chart) return false;
    const prev = readScaleState(chart);
    const on = Boolean(enabled);
    const mode = on ? 'percentage' : (prev.percent ? 'linear' : (prev.log ? 'logarithmic' : 'linear'));
    applyPriceScalePatch(chart, { mode });
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
    return next.percent;
  }

  function invert() {
    const chart = resolveChart();
    if (!chart) return false;
    const prev = readScaleState(chart);
    applyPriceScalePatch(chart, { inverted: !prev.invert });
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
    return next.invert;
  }

  function resetScales() {
    const chart = resolveChart();
    if (!chart) return;
    const prev = readScaleState(chart);
    if (typeof chart.resetScale === 'function') {
      chart.resetScale();
    }
    setAutoScaleInternal(chart, true);
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
  }

  function scrollToLatest() {
    const chart = resolveChart();
    if (!chart) return;
    const ts = getTimeScale(chart);
    const defaultOffset = chart.navigationOptions?.()?.defaultRightOffset ?? DEFAULT_RIGHT_OFFSET;
    if (typeof ts?.setRightOffset === 'function') {
      ts.setRightOffset(defaultOffset);
    } else if (typeof ts?.scrollToRealTime === 'function') {
      ts.scrollToRealTime();
    }
    invalidateFull(chart, readScaleState(chart).auto);
    notifyViewportMutation(chart, 'pan');
    refreshOverlay();
  }

  function zoomTime(factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const chart = resolveChart();
    if (!chart) return;
    const ts = getTimeScale(chart);
    if (!ts) return;
    const paneIndex = getPrimaryPaneIndex(chart);
    const rect = chart.plotRect?.(paneIndex);
    const tsWidth = typeof ts.width === 'function' ? ts.width() : ts.width;
    const width = tsWidth || rect?.width || 0;
    const anchorRight = (chart.navigationOptions?.()?.zoomAnchor ?? chart._zoomAnchor) === 'right';
    const focusX = anchorRight ? width : width * 0.5;
    if (typeof ts.zoomAtX === 'function') {
      ts.zoomAtX(focusX, factor);
    } else if (typeof ts.setBarSpacing === 'function' && Number.isFinite(ts.barSpacing)) {
      ts.setBarSpacing(ts.barSpacing * factor);
    } else {
      const tsOpts = typeof ts.options === 'function' ? ts.options() : ts.options;
      if (typeof ts.applyOptions === 'function' && Number.isFinite(tsOpts?.barSpacing)) {
        ts.applyOptions({ barSpacing: tsOpts.barSpacing * factor });
      }
      const range = ts.getVisibleLogicalRange?.();
      if (range && Number.isFinite(range.from) && Number.isFinite(range.to) && typeof ts.setVisibleLogicalRange === 'function') {
        const span = range.to - range.from;
        const nextSpan = Math.max(2, span / factor);
        const center = anchorRight ? range.to : (range.from + range.to) / 2;
        const nextFrom = anchorRight ? center - nextSpan : center - nextSpan / 2;
        const nextTo = anchorRight ? center : center + nextSpan / 2;
        ts.setVisibleLogicalRange({ from: nextFrom, to: nextTo });
      }
    }
    invalidateFull(chart, readScaleState(chart).auto);
    notifyViewportMutation(chart, 'zoom');
    refreshOverlay();
  }

  function zoomPrice(factor, anchorY) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const chart = resolveChart();
    if (!chart) return;
    const series = resolveSeries(chart);
    const priceScale = getPriceScale(chart, series);
    if (!priceScale) return;

    const prev = readScaleState(chart);
    const scaleFactor = 1 / factor;

    setAutoScaleInternal(chart, false);
    let didNativeScale = false;
    if (Number.isFinite(anchorY) && typeof priceScale.scaleAtY === 'function') {
      priceScale.scaleAtY(anchorY, scaleFactor);
      didNativeScale = true;
    } else if (typeof priceScale.scaleAroundCenter === 'function') {
      priceScale.scaleAroundCenter(scaleFactor);
      didNativeScale = true;
    }

    const psOpts = getPriceScaleOptions(priceScale);
    const mode = normalizeScaleMode(psOpts.mode ?? 'linear');
    let currentRange = getPriceRange(priceScale);
    if (currentRange && !didNativeScale) {
      const paneIndex = getPrimaryPaneIndex(chart);
      const rect = chart.plotRect?.(paneIndex);
      const plotHeight = rect?.height > 0 ? rect.height : 0;
      let ratioFromBottom = 0.5;
      if (Number.isFinite(anchorY) && plotHeight > 0) {
        const clampedY = Math.max(0, Math.min(plotHeight, anchorY));
        ratioFromBottom = prev.invert ? (clampedY / plotHeight) : (1 - clampedY / plotHeight);
      }
      if (mode === 'logarithmic' && currentRange.min > 0 && currentRange.max > currentRange.min) {
        const logMin = Math.log(currentRange.min);
        const logMax = Math.log(currentRange.max);
        const logAnchor = logMin + (logMax - logMin) * ratioFromBottom;
        const nextLogMin = logAnchor - (logAnchor - logMin) * scaleFactor;
        const nextLogMax = logAnchor + (logMax - logAnchor) * scaleFactor;
        currentRange = { min: Math.exp(nextLogMin), max: Math.exp(nextLogMax) };
      } else {
        const anchorPrice = currentRange.min + (currentRange.max - currentRange.min) * ratioFromBottom;
        const nextMin = anchorPrice - (anchorPrice - currentRange.min) * scaleFactor;
        const nextMax = anchorPrice + (currentRange.max - anchorPrice) * scaleFactor;
        currentRange = { min: nextMin, max: nextMax };
      }
    }
    if (currentRange) {
      const clamped = clampPriceRange(currentRange, {
        minMove: psOpts.minMove ?? 0,
        mode: normalizeScaleMode(psOpts.mode ?? 'linear'),
        lastPrice: getLastFinitePrice(chart, series),
        clampLastPrice: factor > 1,
      });
      setPriceRange(priceScale, clamped);
      if (typeof priceScale.setAutoScale === 'function') {
        priceScale.setAutoScale(false);
      } else if (typeof priceScale.applyOptions === 'function') {
        priceScale.applyOptions({ autoScale: false });
      }
    }

    invalidateFull(chart, false);
    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
  }

  function panBars(n) {
    if (!Number.isFinite(n) || n === 0) return;
    const chart = resolveChart();
    if (!chart) return;
    const ts = getTimeScale(chart);
    if (!ts) return;
    const range = ts.getVisibleLogicalRange?.();
    if (range && Number.isFinite(range.from) && Number.isFinite(range.to)) {
      ts.setVisibleLogicalRange?.({ from: range.from + n, to: range.to + n });
    } else if (typeof ts.setRightOffset === 'function') {
      ts.setRightOffset((ts.rightOffset ?? 0) + n);
    }
    invalidateFull(chart, readScaleState(chart).auto);
    notifyViewportMutation(chart, 'pan');
    refreshOverlay();
  }

  function panPrice(delta) {
    if (!Number.isFinite(delta) || delta === 0) return;
    const chart = resolveChart();
    if (!chart) return;
    const series = resolveSeries(chart);
    const priceScale = getPriceScale(chart, series);
    if (!priceScale) return;

    const range = getPriceRange(priceScale);
    if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max)) return;

    const prev = readScaleState(chart);
    setAutoScaleInternal(chart, false);

    const psOpts = getPriceScaleOptions(priceScale);
    const mode = normalizeScaleMode(psOpts.mode ?? 'linear');
    let nextMin;
    let nextMax;
    if (mode === 'logarithmic' && range.min > 0 && range.max > range.min) {
      const ratio = Math.pow(range.max / range.min, delta);
      nextMin = range.min * ratio;
      nextMax = range.max * ratio;
    } else {
      const shift = (range.max - range.min) * delta;
      nextMin = range.min + shift;
      nextMax = range.max + shift;
    }

    const clamped = clampPriceRange(
      { min: nextMin, max: nextMax },
      {
        minMove: psOpts.minMove ?? 0,
        mode,
        lastPrice: getLastFinitePrice(chart, series),
        clampLastPrice: false,
      },
    );
    setPriceRange(priceScale, clamped);
    if (typeof priceScale.setAutoScale === 'function') {
      priceScale.setAutoScale(false);
    } else if (typeof priceScale.applyOptions === 'function') {
      priceScale.applyOptions({ autoScale: false });
    }
    invalidateFull(chart, false);

    const next = readScaleState(chart);
    notifyIfChanged(prev, next);
  }

  function findAncestorByClass(el, className) {
    if (!el) return null;
    if (typeof el.closest === 'function') {
      return el.closest(`.${className}`);
    }
    let cur = el;
    while (cur) {
      if (typeof cur.classList?.contains === 'function' && cur.classList.contains(className)) {
        return cur;
      }
      if (typeof cur.className === 'string' && cur.className.split(/\s+/).includes(className)) {
        return cur;
      }
      cur = cur.parentNode ?? null;
    }
    return null;
  }

  function measureLayout() {
    layoutDirty = false;
    const container = resolveContainer();
    const rectHeight = typeof container?.getBoundingClientRect === 'function'
      ? container.getBoundingClientRect().height
      : 0;
    cachedContainerHeight = Math.max(
      Number.isFinite(overlayEl?.clientHeight) ? overlayEl.clientHeight : 0,
      Number.isFinite(container?.clientHeight) ? container.clientHeight : 0,
      Number.isFinite(rectHeight) ? rectHeight : 0,
    );
    cachedOverlayWidth = Number.isFinite(overlayEl?.clientWidth) ? overlayEl.clientWidth : 0;

    let domTableHeight = 0;
    const tableContainer = container ?? overlayEl?.parentNode ?? null;
    const currentTables = new Set();
    if (tableContainer) {
      const scope = findAncestorByClass(tableContainer, 'oac-grid__cell')
        ?? findAncestorByClass(tableContainer, 'oac-stage')
        ?? tableContainer;
      const tables = typeof scope?.querySelectorAll === 'function'
        ? scope.querySelectorAll('.tpo-table')
        : (typeof scope?.querySelector === 'function' ? [scope.querySelector('.tpo-table')].filter(Boolean) : []);
      for (const tableEl of tables) {
        if (!tableEl) continue;
        currentTables.add(tableEl);
        if (resizeObserver && !observedTables.has(tableEl)) {
          observedTables.add(tableEl);
          resizeObserver.observe(tableEl);
        }
        const rectH = typeof tableEl.getBoundingClientRect === 'function'
          ? tableEl.getBoundingClientRect().height
          : 0;
        const h = Math.max(
          Number.isFinite(tableEl.offsetHeight) ? tableEl.offsetHeight : 0,
          Number.isFinite(tableEl.clientHeight) ? tableEl.clientHeight : 0,
          Number.isFinite(rectH) ? rectH : 0,
        );
        if (h > domTableHeight) domTableHeight = h;
      }
    }
    if (resizeObserver && observedTables.size > 0) {
      for (const prevTable of observedTables) {
        if (!currentTables.has(prevTable)) {
          resizeObserver.unobserve?.(prevTable);
          observedTables.delete(prevTable);
        }
      }
    }
    cachedDomTableHeight = domTableHeight;
  }

  function getBottomOverlayOffsetPx() {
    let callbackOffset = 0;
    if (typeof getBottomOverlayOffset === 'function') {
      const raw = Number(getBottomOverlayOffset());
      if (Number.isFinite(raw) && raw > 0) {
        callbackOffset = raw;
      }
    }
    if (layoutDirty) {
      measureLayout();
    }
    return Math.max(callbackOffset, cachedDomTableHeight);
  }

  function refreshOverlay() {
    if (destroyed || !overlayEl) return;
    const chart = resolveChart();
    const state = readScaleState(chart);

    if (btnAuto) {
      toggleClass(btnAuto, 'is-active', state.auto);
      btnAuto.setAttribute('aria-pressed', String(state.auto));
    }
    if (btnLog) {
      toggleClass(btnLog, 'is-active', state.log);
      btnLog.setAttribute('aria-pressed', String(state.log));
    }
    if (btnPercent) {
      toggleClass(btnPercent, 'is-active', state.percent);
      btnPercent.setAttribute('aria-pressed', String(state.percent));
    }

    if (layoutDirty) {
      measureLayout();
    }
    const containerHeight = cachedContainerHeight;
    const bottomOffset = getBottomOverlayOffsetPx();
    const maxBottom = containerHeight > 0 ? Math.max(32, containerHeight - 44) : Infinity;
    const bottomPx = Math.min(32 + bottomOffset, maxBottom);
    const activeScalesEl = scalesEl ?? overlayEl.querySelector?.('.chart-scale-controls') ?? null;
    const bottomValue = `${bottomPx}px`;
    if (activeScalesEl && activeScalesEl.style.bottom !== bottomValue) activeScalesEl.style.bottom = bottomValue;
    if (btnLatest && btnLatest.style.bottom !== bottomValue) btnLatest.style.bottom = bottomValue;
    if (btnReturn && btnReturn.style.bottom !== bottomValue) btnReturn.style.bottom = bottomValue;

    if (!chart) {
      if (btnReturn) btnReturn.hidden = true;
      if (btnLatest) btnLatest.hidden = true;
      return;
    }

    const paneIndex = getPrimaryPaneIndex(chart);
    const rect = chart.plotRect?.(paneIndex);
    const series = resolveSeries(chart);
    const priceScale = getPriceScale(chart, series);
    const priceRange = getPriceRange(priceScale);
    const lastPrice = getLastFinitePrice(chart, series);
    const ts = getTimeScale(chart);
    const rightOffset = ts?.rightOffset;
    const bars = typeof series?.getData === 'function'
      ? series.getData()
      : (typeof series?.data === 'function'
        ? series.data()
        : (typeof chart.primaryBars === 'function' ? chart.primaryBars() : null));
    const barCount = Array.isArray(bars) ? bars.length : 0;
    const visibleRange = ts?.getVisibleLogicalRange?.();

    const pannedFarBack = Number.isFinite(rightOffset)
      ? rightOffset < -RETURN_TO_CHART_BAR_THRESHOLD
      : (barCount > 0 && visibleRange && Number.isFinite(visibleRange.to)
        ? (barCount - 1 - visibleRange.to) > RETURN_TO_CHART_BAR_THRESHOLD
        : false);

    const priceOffScreen = Boolean(
      !state.auto
      && priceRange
      && Number.isFinite(lastPrice)
      && (lastPrice < priceRange.min || lastPrice > priceRange.max),
    );

    const showReturn = priceOffScreen || pannedFarBack;
    const showLatest = !showReturn && (
      Number.isFinite(rightOffset)
        ? rightOffset < SCROLL_TO_LATEST_OFFSET_THRESHOLD
        : (barCount > 0 && visibleRange && Number.isFinite(visibleRange.to)
          ? (barCount - 1 - visibleRange.to) > 2
          : false)
    );

    if (btnReturn) btnReturn.hidden = !showReturn;
    if (btnLatest) btnLatest.hidden = !showLatest;

    if (rect && overlayEl && cachedOverlayWidth > 0 && activeScalesEl) {
      const rightGap = Math.max(8, cachedOverlayWidth - (rect.left + rect.width) + 8);
      const rightValue = `${rightGap}px`;
      if (activeScalesEl.style.right !== rightValue) {
        activeScalesEl.style.right = rightValue;
      }
    }
  }

  function scheduleOverlayRefresh() {
    if (destroyed || rafHandle) return;
    if (typeof requestAnimationFrame === 'function') {
      rafHandle = requestAnimationFrame(() => {
        rafHandle = 0;
        refreshOverlay();
      });
    } else {
      refreshOverlay();
    }
  }

  function hitTestRegion(chart, container, clientX, clientY) {
    const box = container.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top;
    const paneIndex = getPrimaryPaneIndex(chart);
    const rect = chart.plotRect?.(paneIndex);
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return { zone: 'plot', x, y, localY: y, rect: null };
    }

    const inPlotX = x >= rect.left && x <= rect.left + rect.width;
    const inPlotY = y >= rect.top && y <= rect.top + rect.height;

    if (inPlotX && inPlotY) {
      return { zone: 'plot', x, y, localY: y - rect.top, rect };
    }
    if ((x > rect.left + rect.width || x < rect.left) && inPlotY) {
      return { zone: 'price-axis', x, y, localY: y - rect.top, rect };
    }
    const panes = typeof chart.panes === 'function' ? chart.panes() : null;
    let bottomPaneBottom = rect.top + rect.height;
    if (Array.isArray(panes) && panes.length > 0 && typeof chart.plotRect === 'function') {
      for (let i = 0; i < panes.length; i += 1) {
        const pRect = chart.plotRect(i);
        if (pRect && Number.isFinite(pRect.top) && Number.isFinite(pRect.height)) {
          bottomPaneBottom = Math.max(bottomPaneBottom, pRect.top + pRect.height);
        }
      }
    }
    const chartHeight = box.height || container.clientHeight || 0;
    const timeAxisTop = bottomPaneBottom > rect.top + rect.height
      ? bottomPaneBottom
      : (chartHeight > 0 ? Math.max(rect.top + rect.height, chartHeight - 24) : rect.top + rect.height);
    if (y >= timeAxisTop) {
      return { zone: 'time-axis', x, y, localY: y - rect.top, rect };
    }
    return { zone: 'other', x, y, localY: y - rect.top, rect };
  }

  function mountOverlay(container) {
    const doc = container.ownerDocument;
    if (!doc || typeof doc.createElement !== 'function') return;
    ensureStyles(doc);

    const computed = typeof doc.defaultView?.getComputedStyle === 'function'
      ? doc.defaultView.getComputedStyle(container).position
      : '';
    if (computed === 'static') {
      container.style.position = 'relative';
    }

    overlayEl = doc.createElement('div');
    overlayEl.className = 'md-ci-overlay';
    // 차트 라이브러리가 pointerdown 에서 포인터를 붙잡으면 이 위의 버튼(A/L/% 등)에 click 이 오지 않는다.
    overlayEl.addEventListener?.('pointerdown', event => event.stopPropagation?.());

    btnReturn = doc.createElement('button');
    btnReturn.type = 'button';
    btnReturn.className = 'chart-return-btn';
    btnReturn.textContent = '차트로 돌아가기';
    btnReturn.title = '자동 스케일로 복원하고 최신 봉으로 이동';
    btnReturn.setAttribute('aria-label', '차트로 돌아가기 (자동 스케일 복원 및 최신 봉 이동)');
    btnReturn.hidden = true;
    btnReturn.addEventListener('click', () => {
      resetScales();
      scrollToLatest();
    });

    btnLatest = doc.createElement('button');
    btnLatest.type = 'button';
    btnLatest.className = 'chart-latest-btn';
    btnLatest.textContent = '최신으로 ›';
    btnLatest.title = '최신 봉으로 이동';
    btnLatest.setAttribute('aria-label', '최신 봉으로 이동');
    btnLatest.hidden = true;
    btnLatest.addEventListener('click', () => {
      scrollToLatest();
    });

    scalesEl = doc.createElement('div');
    scalesEl.className = 'chart-scale-controls';
    scalesEl.setAttribute('role', 'group');
    scalesEl.setAttribute('aria-label', '가격 축 스케일');

    btnAuto = doc.createElement('button');
    btnAuto.type = 'button';
    btnAuto.className = 'chart-scale-btn';
    btnAuto.textContent = 'A';
    btnAuto.title = '자동 스케일 (Alt+A)';
    btnAuto.setAttribute('aria-label', '자동 스케일 (Alt+A)');
    btnAuto.addEventListener('click', () => {
      setAutoScale(!getScaleState().auto);
    });

    btnLog = doc.createElement('button');
    btnLog.type = 'button';
    btnLog.className = 'chart-scale-btn';
    btnLog.textContent = 'L';
    btnLog.title = '로그 스케일 (Alt+L)';
    btnLog.setAttribute('aria-label', '로그 스케일 (Alt+L)');
    btnLog.addEventListener('click', () => {
      setLog(!getScaleState().log);
    });

    btnPercent = doc.createElement('button');
    btnPercent.type = 'button';
    btnPercent.className = 'chart-scale-btn';
    btnPercent.textContent = '%';
    btnPercent.title = '퍼센트 스케일 (Alt+P)';
    btnPercent.setAttribute('aria-label', '퍼센트 스케일 (Alt+P)');
    btnPercent.addEventListener('click', () => {
      setPercent(!getScaleState().percent);
    });

    scalesEl.appendChild(btnAuto);
    scalesEl.appendChild(btnLog);
    scalesEl.appendChild(btnPercent);
    overlayEl.appendChild(btnReturn);
    overlayEl.appendChild(btnLatest);
    overlayEl.appendChild(scalesEl);
    container.appendChild(overlayEl);
  }

  function bindEvents() {
    const container = resolveContainer();
    const chart = resolveChart();

    if (chart && typeof chart.setNavigationOptions === 'function') {
      const navOpts = typeof chart.navigationOptions === 'function' ? chart.navigationOptions() : null;
      if (navOpts && 'mousePan' in navOpts) {
        savedMousePan = navOpts.mousePan;
        hasSavedMousePan = true;
      }
      chart.setNavigationOptions({ mousePan: 'horizontal' });
    }

    const isDrawingModeActive = () => {
      const draw = widget?.draw;
      if (!draw) return false;
      if (typeof draw.activeTool === 'function' && draw.activeTool() != null) return true;
      if (typeof draw.erasing === 'function' && Boolean(draw.erasing())) return true;
      return false;
    };

    if (chart && typeof chart.on === 'function') {
      const onViewport = () => {
        scheduleOverlayRefresh();
        onViewportChange?.();
      };
      const offPan = chart.on('pan', onViewport);
      const offZoom = chart.on('zoom', onViewport);
      const offResize = chart.on('resize', () => {
        layoutDirty = true;
        scheduleOverlayRefresh();
      });
      const offDragStart = chart.on('drag:start', () => {
        isPrimitiveDragging = true;
        if (dragState?.mode === 'plot-pan') dragState = null;
      });
      const offDragEnd = chart.on('drag:end', () => { isPrimitiveDragging = false; });
      const offDragCancel = chart.on('drag:cancel', () => { isPrimitiveDragging = false; });
      for (const off of [offPan, offZoom, offResize, offDragStart, offDragEnd, offDragCancel]) {
        if (typeof off === 'function') cleanups.push(off);
      }
    }

    if (!container || typeof container.addEventListener !== 'function') return;
    mountOverlay(container);

    const onPointerDown = event => {
      if (destroyed || event.button !== 0) return;
      if (overlayEl && overlayEl.contains(event.target)) return;
      const activeChart = resolveChart();
      if (!activeChart) return;

      const hit = hitTestRegion(activeChart, container, event.clientX, event.clientY);
      if (hit.zone === 'price-axis') {
        event.preventDefault();
        event.stopPropagation();
        dragState = {
          mode: 'price-axis',
          pointerId: event.pointerId,
          lastY: event.clientY,
        };
        container.style.cursor = 'ns-resize';
        container.setPointerCapture?.(event.pointerId);
      } else if (hit.zone === 'plot' && !isPrimitiveDragging && !isDrawingModeActive()) {
        dragState = {
          mode: 'plot-pan',
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          lastY: event.clientY,
          didVerticalPan: false,
        };
      }
    };

    const clearDragState = () => {
      if (!dragState) return;
      if (dragState.mode === 'price-axis') {
        container.style.cursor = '';
        if (dragState.pointerId !== undefined && container.hasPointerCapture?.(dragState.pointerId)) {
          container.releasePointerCapture?.(dragState.pointerId);
        }
      }
      dragState = null;
    };

    const onPointerMove = event => {
      if (destroyed || !dragState || event.pointerId !== dragState.pointerId) return;
      if (typeof event.buttons === 'number' && (event.buttons & 1) === 0) {
        clearDragState();
        return;
      }
      const activeChart = resolveChart();
      if (!activeChart) return;
      const dy = event.clientY - dragState.lastY;
      dragState.lastY = event.clientY;
      if (dy === 0) return;

      if (dragState.mode === 'price-axis') {
        event.preventDefault();
        event.stopPropagation();
        const factor = Math.exp(-dy * PRICE_AXIS_DRAG_SENSITIVITY);
        zoomPrice(factor);
      } else if (dragState.mode === 'plot-pan' && !isPrimitiveDragging && !isDrawingModeActive()) {
        const state = readScaleState(activeChart);
        if (state.auto && !dragState.didVerticalPan && Math.abs(event.clientY - dragState.startY) <= 3) {
          return;
        }
        const series = resolveSeries(activeChart);
        const priceScale = getPriceScale(activeChart, series);
        if (!priceScale) return;

        dragState.didVerticalPan = true;
        if (typeof priceScale.panByPixels === 'function') {
          if (state.auto) {
            setAutoScaleInternal(activeChart, false);
          }
          priceScale.panByPixels(dy);
          const psOpts = getPriceScaleOptions(priceScale);
          const clamped = clampPriceRange(getPriceRange(priceScale), {
            minMove: psOpts.minMove ?? 0,
            mode: normalizeScaleMode(psOpts.mode ?? 'linear'),
            lastPrice: getLastFinitePrice(activeChart, series),
            clampLastPrice: false,
          });
          setPriceRange(priceScale, clamped);
          if (typeof priceScale.setAutoScale === 'function') {
            priceScale.setAutoScale(false);
          } else if (typeof priceScale.applyOptions === 'function') {
            priceScale.applyOptions({ autoScale: false });
          }
          invalidateFull(activeChart, false);
          if (state.auto) {
            notifyIfChanged(state, readScaleState(activeChart));
          } else {
            scheduleOverlayRefresh();
          }
        } else {
          const paneIndex = getPrimaryPaneIndex(activeChart);
          const rect = activeChart.plotRect?.(paneIndex);
          const height = rect?.height || container.clientHeight || 400;
          const direction = state.invert ? -1 : 1;
          panPrice((dy * direction) / Math.max(1, height));
        }
      }
    };

    const onPointerUp = event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const finished = dragState;
      if (finished.mode === 'price-axis') {
        event.preventDefault();
        event.stopPropagation();
        container.style.cursor = '';
        if (container.hasPointerCapture?.(event.pointerId)) {
          container.releasePointerCapture?.(event.pointerId);
        }
      }
      dragState = null;
      if (
        finished.mode === 'plot-pan'
        && event.type === 'pointerup'
        && !isPrimitiveDragging
        && Number.isFinite(event.clientX)
        && Number.isFinite(event.clientY)
        && (Math.abs(event.clientX - (finished.startX ?? event.clientX)) > 3
          || Math.abs(event.clientY - (finished.startY ?? event.clientY)) > 3)
      ) {
        const syncX = event.clientX;
        const syncY = event.clientY;
        const syncPointerId = event.pointerId;
        const syncPointerType = event.pointerType || 'mouse';
        queueMicrotask(() => {
          if (destroyed || dragState || isPrimitiveDragging) return;
          if (typeof container.dispatchEvent !== 'function') return;
          const view = container.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
          const EventCtor = view?.PointerEvent ?? (typeof PointerEvent === 'function' ? PointerEvent : null);
          const MouseCtor = view?.MouseEvent ?? (typeof MouseEvent === 'function' ? MouseEvent : null);
          let moveEvent = null;
          if (EventCtor) {
            moveEvent = new EventCtor('pointermove', {
              bubbles: true,
              cancelable: false,
              clientX: syncX,
              clientY: syncY,
              pointerId: syncPointerId,
              pointerType: syncPointerType,
              buttons: 0,
            });
          } else if (MouseCtor) {
            moveEvent = new MouseCtor('pointermove', {
              bubbles: true,
              cancelable: false,
              clientX: syncX,
              clientY: syncY,
              buttons: 0,
            });
          }
          if (moveEvent) {
            container.dispatchEvent(moveEvent);
          }
        });
      }
    };

    const onLostPointerCapture = event => {
      if (dragState && (event.pointerId === undefined || event.pointerId === dragState.pointerId)) {
        dragState = null;
      }
      container.style.cursor = '';
    };

    const onContextMenu = event => {
      if (destroyed) return;
      if (overlayEl && overlayEl.contains(event.target)) return;
      if (!isDrawingModeActive()) return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      const draw = widget?.draw;
      if (draw) {
        try { draw.cancel?.(); } catch {}
        try {
          if (typeof draw.activeTool === 'function' && draw.activeTool() != null) {
            draw.setTool?.(null);
          }
        } catch {}
        try {
          if (typeof draw.erasing === 'function' && draw.erasing()) {
            draw.setErasing?.(false);
          }
        } catch {}
      }
    };

    const onDblClick = event => {
      if (destroyed) return;
      if (overlayEl && overlayEl.contains(event.target)) return;
      const activeChart = resolveChart();
      if (!activeChart) return;
      const hit = hitTestRegion(activeChart, container, event.clientX, event.clientY);
      if (hit.zone === 'price-axis') {
        event.preventDefault();
        event.stopPropagation();
        setAutoScale(true);
      } else if (hit.zone === 'time-axis') {
        event.preventDefault();
        event.stopPropagation();
        scrollToLatest();
      }
    };

    const onWheel = event => {
      if (destroyed) return;
      const activeChart = resolveChart();
      if (!activeChart) return;

      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!Number.isFinite(event.deltaY) || event.deltaY === 0) return;
        const hit = hitTestRegion(activeChart, container, event.clientX, event.clientY);
        const factor = event.deltaY < 0 ? WHEEL_ZOOM_STEP : 1 / WHEEL_ZOOM_STEP;
        zoomPrice(factor, hit.localY);
      } else if (event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
        if (!Number.isFinite(rawDelta) || rawDelta === 0) return;
        const deltaPx = -rawDelta;
        getTimeScale(activeChart)?.scrollByPixels?.(deltaPx);
        invalidateFull(activeChart, readScaleState(activeChart).auto);
        notifyViewportMutation(activeChart, 'pan');
        scheduleOverlayRefresh();
      } else {
        scheduleOverlayRefresh();
      }
    };

    const doc = container.ownerDocument;
    const win = doc?.defaultView ?? (typeof window !== 'undefined' ? window : null);

    container.addEventListener('pointerdown', onPointerDown, true);
    container.addEventListener('pointermove', onPointerMove, true);
    container.addEventListener('pointerup', onPointerUp, true);
    container.addEventListener('pointercancel', onPointerUp, true);
    container.addEventListener('lostpointercapture', onLostPointerCapture, true);
    container.addEventListener('contextmenu', onContextMenu, true);
    container.addEventListener('dblclick', onDblClick, true);
    container.addEventListener('wheel', onWheel, { capture: true, passive: false });
    doc?.addEventListener?.('pointerup', onPointerUp, true);
    doc?.addEventListener?.('pointercancel', onPointerUp, true);
    win?.addEventListener?.('blur', clearDragState);

    cleanups.push(() => {
      container.removeEventListener('pointerdown', onPointerDown, true);
      container.removeEventListener('pointermove', onPointerMove, true);
      container.removeEventListener('pointerup', onPointerUp, true);
      container.removeEventListener('pointercancel', onPointerUp, true);
      container.removeEventListener('lostpointercapture', onLostPointerCapture, true);
      container.removeEventListener('contextmenu', onContextMenu, true);
      container.removeEventListener('dblclick', onDblClick, true);
      container.removeEventListener('wheel', onWheel, { capture: true });
      doc?.removeEventListener?.('pointerup', onPointerUp, true);
      doc?.removeEventListener?.('pointercancel', onPointerUp, true);
      win?.removeEventListener?.('blur', clearDragState);
    });

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        layoutDirty = true;
        scheduleOverlayRefresh();
      });
      resizeObserver.observe(container);
      const scope = findAncestorByClass(container, 'oac-grid__cell')
        ?? findAncestorByClass(container, 'oac-stage');
      if (scope && scope !== container) {
        resizeObserver.observe(scope);
      }
      cleanups.push(() => {
        resizeObserver?.disconnect();
        observedTables.clear();
        resizeObserver = null;
      });
    }

    refreshOverlay();
  }

  bindEvents();

  function destroy() {
    if (destroyed) return;
    if (hasSavedMousePan) {
      const activeChart = resolveChart();
      if (activeChart && typeof activeChart.setNavigationOptions === 'function') {
        try {
          activeChart.setNavigationOptions({ mousePan: savedMousePan });
        } catch {
          // Ignore cleanup errors on already-torn-down charts.
        }
      }
      hasSavedMousePan = false;
    }
    destroyed = true;
    dragState = null;
    if (rafHandle && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafHandle);
      rafHandle = 0;
    }
    while (cleanups.length > 0) {
      const off = cleanups.pop();
      try {
        off();
      } catch {
        // Ignore cleanup errors on already-torn-down targets.
      }
    }
    if (overlayEl) {
      overlayEl.remove();
      overlayEl = null;
    }
    scalesEl = null;
    btnAuto = null;
    btnLog = null;
    btnPercent = null;
    btnReturn = null;
    btnLatest = null;
  }

  const api = {
    setAutoScale,
    setLog,
    setPercent,
    invert,
    resetScales,
    scrollToLatest,
    zoomTime,
    zoomPrice,
    panBars,
    panPrice,
    getScaleState,
    destroy,
  };
  Object.defineProperty(api, 'refreshOverlay', {
    value: () => {
      layoutDirty = true;
      refreshOverlay();
    },
    enumerable: false,
    configurable: true,
  });
  return api;
}
