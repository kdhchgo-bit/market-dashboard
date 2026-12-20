/**
 * Indicator Exchange Timezone Controller
 *
 * Decouples indicator session/calendar calculation timezone (e.g. VWAP, TWAP,
 * Pivot Points, CPR, 52W High/Low) from the chart's display timezone.
 *
 * - Crypto (Binance USD-M, Binance Spot, Upbit): Etc/UTC (00:00 UTC reset)
 * - Korea equities (kr): Asia/Seoul
 * - US equities (us): America/New_York
 */

export function resolveIndicatorExchangeTimezone(market) {
  const m = typeof market === 'string' ? market.trim().toLowerCase() : '';
  if (m === 'kr' || m === 'krx' || m === 'kospi' || m === 'kosdaq' || m === '국내 주식') return 'Asia/Seoul';
  if (m === 'us' || m === 'nasdaq' || m === 'nyse' || m === 'amex' || m === '미국 주식') return 'America/New_York';
  return 'Etc/UTC';
}

function getIndicators(chart) {
  if (!chart) return [];
  if (typeof chart.indicators === 'function') {
    const res = chart.indicators();
    return Array.isArray(res) ? res : [];
  }
  if (Array.isArray(chart.indicators)) return chart.indicators;
  if (typeof chart.getIndicators === 'function') {
    const res = chart.getIndicators();
    return Array.isArray(res) ? res : [];
  }
  if (typeof chart.listIndicators === 'function') {
    const res = chart.listIndicators();
    return Array.isArray(res) ? res : [];
  }
  return [];
}

function subscribe(emitter, event, handler) {
  if (!emitter || typeof emitter.on !== 'function') return () => {};
  const maybeUnsub = emitter.on(event, handler);
  if (typeof maybeUnsub === 'function') return maybeUnsub;
  return () => {
    if (typeof emitter.off === 'function') emitter.off(event, handler);
  };
}

/**
 * Patch an openalgo-charts IndicatorInstance so `_descriptorSettings()` always
 * supplies the instrument's exchange timezone instead of the chart's display timezone.
 */
export function patchIndicatorInstanceTimezone(inst, getExchangeTimezone) {
  if (!inst || typeof inst._descriptorSettings !== 'function') return false;
  const resolveZone = typeof getExchangeTimezone === 'function'
    ? getExchangeTimezone
    : () => 'Etc/UTC';

  if (inst._descriptorSettings.__exchangeTzPatched) {
    inst._exchangeTzGetter = resolveZone;
    return true;
  }

  const orig = inst._descriptorSettings;
  inst._exchangeTzGetter = resolveZone;

  const wrapped = function _exchangeTzDescriptorSettings() {
    const zone = this._exchangeTzGetter?.() || 'Etc/UTC';
    const base = this._settings && typeof this._settings === 'object'
      ? this._settings
      : orig.call(this);
    const cached = this._zoned;
    if (cached && cached.zone === zone && cached.base === base) {
      return cached.merged;
    }
    const merged = { ...base, timezone: zone };
    this._zoned = { zone, base, merged };
    return merged;
  };
  wrapped.__exchangeTzPatched = true;
  wrapped.__origDescriptorSettings = orig;

  inst._descriptorSettings = wrapped;
  inst._zoned = null;
  return true;
}

function invalidateIndicators(chart) {
  if (!chart) return;
  if (typeof chart._studies?._invalidateIndicators === 'function') {
    chart._studies._invalidateIndicators();
    if (typeof chart._studies._flushIndicators === 'function') {
      chart._studies._flushIndicators();
    }
    return;
  }
  for (const inst of getIndicators(chart)) {
    if (!inst) continue;
    inst._zoned = null;
    if (typeof inst.setSettings === 'function' && typeof inst.settings === 'function') {
      try {
        inst.setSettings(inst.settings());
      } catch {
        // Ignore read-only / non-configurable indicators
      }
    }
  }
}

export function attachIndicatorExchangeTimezone(widget, options = {}) {
  const chart = options.chart || widget?.chart || null;
  const getMarket = typeof options.getMarket === 'function'
    ? options.getMarket
    : () => (typeof widget?.exchange === 'function' ? widget.exchange() : widget?.exchange) || 'crypto';

  const getExchangeTimezone = () => resolveIndicatorExchangeTimezone(getMarket());

  let destroyed = false;
  let lastZone = getExchangeTimezone();

  function sync(forceInvalidate = false) {
    if (destroyed || !chart) return;
    const nextZone = getExchangeTimezone();
    const zoneChanged = nextZone !== lastZone;
    lastZone = nextZone;

    let newlyPatched = false;
    for (const inst of getIndicators(chart)) {
      const alreadyPatched = Boolean(inst?._descriptorSettings?.__exchangeTzPatched);
      if (patchIndicatorInstanceTimezone(inst, getExchangeTimezone)) {
        if (!alreadyPatched) newlyPatched = true;
        if (zoneChanged || forceInvalidate) {
          inst._zoned = null;
        }
      }
    }

    if (zoneChanged || newlyPatched || forceInvalidate) {
      invalidateIndicators(chart);
    }
  }

  let restoreAddIndicator = null;
  if (chart && typeof chart.addIndicator === 'function' && !chart.addIndicator.__exchangeTzWrapped) {
    const origAddIndicator = chart.addIndicator;
    const wrappedAddIndicator = function addIndicatorWithExchangeTz(...args) {
      const inst = origAddIndicator.apply(this, args);
      if (!destroyed && inst) {
        if (patchIndicatorInstanceTimezone(inst, getExchangeTimezone)) {
          invalidateIndicators(this);
        }
      }
      return inst;
    };
    wrappedAddIndicator.__exchangeTzWrapped = true;
    chart.addIndicator = wrappedAddIndicator;
    restoreAddIndicator = () => {
      if (chart.addIndicator === wrappedAddIndicator) {
        chart.addIndicator = origAddIndicator;
      }
    };
  }

  const unsubs = [
    subscribe(chart, 'objects:change', () => sync(false)),
    subscribe(chart, 'state:restore:end', () => sync(true)),
    subscribe(chart, 'timezone:changed', () => sync(true)),
    subscribe(widget, 'symbol', () => sync(false)),
    subscribe(widget, 'interval', () => sync(false)),
    subscribe(widget, 'data', () => sync(false)),
    subscribe(widget, 'state:restore:end', () => sync(true)),
  ];

  sync(false);

  return {
    getExchangeTimezone,
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const unsub of unsubs) {
        try {
          unsub?.();
        } catch {}
      }
      unsubs.length = 0;
      restoreAddIndicator?.();
      restoreAddIndicator = null;
    },
  };
}
