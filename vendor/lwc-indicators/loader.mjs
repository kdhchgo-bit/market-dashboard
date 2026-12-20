/**
 * Lazy-loading catalog and loader for the 45 vendored lightweight-charts-indicators.
 * Browser-safe pure ESM; imports only the requested indicator module on demand.
 */

export { setPackedSeries } from './packed-series.mjs';

export const INDICATOR_CATALOG = Object.freeze([
  // 40 Standard Indicators
  { id: 'sma', title: 'Simple Moving Average', shortTitle: 'SMA', category: 'standard', overlay: true },
  { id: 'ema', title: 'Moving Average Exponential', shortTitle: 'EMA', category: 'standard', overlay: true },
  { id: 'wma', title: 'Moving Average Weighted', shortTitle: 'WMA', category: 'standard', overlay: true },
  { id: 'dema', title: 'Double EMA', shortTitle: 'DEMA', category: 'standard', overlay: true },
  { id: 'tema', title: 'Triple EMA', shortTitle: 'TEMA', category: 'standard', overlay: true },
  { id: 'hma', title: 'Hull Moving Average', shortTitle: 'HMA', category: 'standard', overlay: true },
  { id: 'vwma', title: 'Volume Weighted Moving Average', shortTitle: 'VWMA', category: 'standard', overlay: true },
  { id: 'smma', title: 'Smoothed Moving Average', shortTitle: 'SMMA', category: 'standard', overlay: true },
  { id: 'alma', title: 'Arnaud Legoux Moving Average', shortTitle: 'ALMA', category: 'standard', overlay: true },
  { id: 'kama', title: "Kaufman's Adaptive Moving Average", shortTitle: 'KAMA', category: 'standard', overlay: true },
  { id: 'rsi', title: 'Relative Strength Index', shortTitle: 'RSI', category: 'standard', overlay: false },
  { id: 'macd', title: 'Moving Average Convergence Divergence', shortTitle: 'MACD', category: 'standard', overlay: false },
  { id: 'bb', title: 'Bollinger Bands', shortTitle: 'BB', category: 'standard', overlay: true },
  { id: 'atr', title: 'Average True Range', shortTitle: 'ATR', category: 'standard', overlay: false },
  { id: 'adx', title: 'Average Directional Index', shortTitle: 'ADX', category: 'standard', overlay: false },
  { id: 'dmi', title: 'Directional Movement Index', shortTitle: 'DMI', category: 'standard', overlay: false },
  { id: 'stoch', title: 'Stochastic', shortTitle: 'Stoch', category: 'standard', overlay: false },
  { id: 'stoch-rsi', title: 'Stochastic RSI', shortTitle: 'Stoch RSI', category: 'standard', overlay: false },
  { id: 'cci', title: 'Commodity Channel Index', shortTitle: 'CCI', category: 'standard', overlay: false },
  { id: 'mfi', title: 'Money Flow Index', shortTitle: 'MFI', category: 'standard', overlay: false },
  { id: 'obv', title: 'On Balance Volume', shortTitle: 'OBV', category: 'standard', overlay: false },
  { id: 'vwap', title: 'Volume Weighted Average Price', shortTitle: 'VWAP', category: 'standard', overlay: true },
  { id: 'ichimoku', title: 'Ichimoku Cloud', shortTitle: 'Ichimoku', category: 'standard', overlay: true },
  { id: 'supertrend', title: 'Supertrend', shortTitle: 'ST', category: 'standard', overlay: true },
  { id: 'parabolic-sar', title: 'Parabolic SAR', shortTitle: 'SAR', category: 'standard', overlay: true },
  { id: 'donchian', title: 'Donchian Channels', shortTitle: 'DC', category: 'standard', overlay: true },
  { id: 'keltner', title: 'Keltner Channels', shortTitle: 'KC', category: 'standard', overlay: true },
  { id: 'williams-r', title: 'Williams %R', shortTitle: '%R', category: 'standard', overlay: false },
  { id: 'roc', title: 'Rate Of Change', shortTitle: 'ROC', category: 'standard', overlay: false },
  { id: 'momentum', title: 'Momentum', shortTitle: 'Mom', category: 'standard', overlay: false },
  { id: 'awesome-oscillator', title: 'Awesome Oscillator', shortTitle: 'AO', category: 'standard', overlay: false },
  { id: 'trix', title: 'TRIX', shortTitle: 'TRIX', category: 'standard', overlay: false },
  { id: 'tsi', title: 'True Strength Index', shortTitle: 'TSI', category: 'standard', overlay: false },
  { id: 'ultimate-oscillator', title: 'Ultimate Oscillator', shortTitle: 'UO', category: 'standard', overlay: false },
  { id: 'chaikin-mf', title: 'Chaikin Money Flow', shortTitle: 'CMF', category: 'standard', overlay: false },
  { id: 'chaikin-oscillator', title: 'Chaikin Oscillator', shortTitle: 'Chaikin Osc', category: 'standard', overlay: false },
  { id: 'vortex', title: 'Vortex Indicator', shortTitle: 'VI', category: 'standard', overlay: false },
  { id: 'aroon', title: 'Aroon', shortTitle: 'Aroon', category: 'standard', overlay: false },
  { id: 'pivot-points-standard', title: 'Pivot Points Standard', shortTitle: 'Pivots', category: 'standard', overlay: true },
  { id: 'zigzag', title: 'Zig Zag', shortTitle: 'ZigZag', category: 'standard', overlay: true },

  // 5 Community Indicators
  { id: 'squeeze-momentum', title: 'Squeeze Momentum', shortTitle: 'SQZMOM', category: 'community', overlay: false },
  { id: 'wavetrend', title: 'WaveTrend', shortTitle: 'WT', category: 'community', overlay: false },
  { id: 'ut-bot', title: 'UT Bot', shortTitle: 'UTBot', category: 'community', overlay: true },
  { id: 'qqe-mod', title: 'QQE MOD', shortTitle: 'QQEM', category: 'community', overlay: false },
  { id: 'nadaraya-watson-envelope', title: 'Nadaraya-Watson Envelope [LuxAlgo]', shortTitle: 'LuxAlgo - Nadaraya-Watson Envelope', category: 'community', overlay: true },
]);

const CATALOG_MAP = new Map(INDICATOR_CATALOG.map((entry) => [entry.id, entry]));
const loadedCache = new Map();

async function loadModule(id) {
  const entry = CATALOG_MAP.get(id);
  if (!entry) return null;
  const mod = await import(`./${entry.category}/${entry.id}.mjs`);
  if (!mod || typeof mod.calculate !== 'function') return null;
  return { id: entry.id, ...mod };
}

/**
 * Returns catalog metadata for an indicator ID without loading its module.
 */
export function getCatalogEntry(id) {
  return CATALOG_MAP.get(id) ?? null;
}

/**
 * Lazily loads an indicator module by ID.
 * Evicts failed loads from cache so subsequent retries can succeed.
 * Returns null for unknown indicator IDs.
 */
export function loadIndicator(id) {
  if (!CATALOG_MAP.has(id)) return Promise.resolve(null);
  let pending = loadedCache.get(id);
  if (!pending) {
    pending = loadModule(id).catch((err) => {
      if (loadedCache.get(id) === pending) {
        loadedCache.delete(id);
      }
      throw err;
    });
    loadedCache.set(id, pending);
  }
  return pending;
}

/**
 * Returns the list of currently cached/loaded indicator IDs (for diagnostics & tests).
 */
export function getLoadedIndicatorIds() {
  return Array.from(loadedCache.keys());
}
