/**
 * Pure ESM TPO (Time Price Opportunity / Market Profile) calculation module.
 * Zero DOM dependencies — safe for both browser and Node.js environments.
 * @module tpo-calc
 */

const KST_OFFSET_SECONDS = 9 * 3600;
const MONDAY_EPOCH_OFFSET_SECONDS = 4 * 86400; // 1970-01-01 was Thursday; +4d = 1970-01-05 Monday
const MAX_ROWS_PER_SESSION = 5000;
const EPS = 1e-9;

/**
 * Supported session intervals in seconds (approximate nominal duration for '1m' and 'custom').
 * @type {Readonly<Record<'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom', number>>}
 */
export const SESSION_INTERVALS = Object.freeze({
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14400,
  '8h': 28800,
  '1d': 86400,
  '1w': 604800,
  '1m': 2592000,
  'custom': 86400,
});

/**
 * Supported TPO block intervals in seconds.
 * @type {Readonly<Record<'5m'|'15m'|'30m'|'1h', number>>}
 */
export const BLOCK_INTERVALS = Object.freeze({
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
});

/**
 * Default calculation options.
 */
export const DEFAULT_TPO_CALC_OPTIONS = Object.freeze({
  sessionInterval: '4h',
  sessionMode: 'utc',
  blockInterval: '30m',
  priceStep: 'auto',
  rowSizeMode: 'auto',
  rowTicks: 10,
  rowCount: 40,
  valueAreaPct: 0.7,
  ibPeriods: 2,
  colorCount: 24,
  tickSize: undefined,
  customStartTime: '09:00',
  customEndTime: '15:30',
  rthOnly: false,
  exchangeTimezone: 'UTC',
});

/**
 * Normalize a timestamp (seconds, ms, Date, or ISO string) to Unix seconds.
 * @param {number|string|Date} time
 * @returns {number|null}
 */
export function toUnixSeconds(time) {
  if (typeof time === 'number') {
    if (!Number.isFinite(time)) return null;
    return time > 1e11 ? Math.floor(time / 1000) : Math.floor(time);
  }
  if (time instanceof Date) {
    const ms = time.getTime();
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  if (typeof time === 'string') {
    const ms = Date.parse(time);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  return null;
}

/**
 * Resolve session interval string to seconds.
 * @param {string} [sessionInterval='4h']
 * @returns {number}
 */
export function resolveSessionSeconds(sessionInterval = '4h') {
  const key = String(sessionInterval).trim().toLowerCase();
  const alias = key === 'day' ? '1d' : key === 'week' ? '1w' : key === 'month' ? '1m' : key;
  const sec = SESSION_INTERVALS[alias];
  if (!sec) {
    throw new RangeError(
      `Unsupported sessionInterval: ${sessionInterval}. Expected one of ${Object.keys(SESSION_INTERVALS).join(', ')}.`,
    );
  }
  return sec;
}

/**
 * Normalize session interval key.
 * @param {string} [sessionInterval='4h']
 * @returns {'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'}
 */
function normalizeSessionIntervalKey(sessionInterval = '4h') {
  const key = String(sessionInterval).trim().toLowerCase();
  const alias = key === 'day' ? '1d' : key === 'week' ? '1w' : key === 'month' ? '1m' : key;
  if (!SESSION_INTERVALS[alias]) {
    throw new RangeError(`Unsupported sessionInterval: ${sessionInterval}`);
  }
  return /** @type {'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'} */ (alias);
}

/**
 * Resolve block interval (string like '30m' or numeric minutes like 30) to seconds.
 * @param {string|number} [blockInterval='30m']
 * @returns {number}
 */
export function resolveBlockSeconds(blockInterval = '30m') {
  if (typeof blockInterval === 'number' && Number.isFinite(blockInterval)) {
    const byMin = `${Math.round(blockInterval)}m`;
    if (blockInterval === 60) return BLOCK_INTERVALS['1h'];
    if (BLOCK_INTERVALS[byMin]) return BLOCK_INTERVALS[byMin];
  }
  const key = String(blockInterval).trim().toLowerCase();
  const alias = key === '60m' ? '1h' : key;
  const sec = BLOCK_INTERVALS[alias];
  if (!sec) {
    throw new RangeError(
      `Unsupported blockInterval: ${blockInterval}. Expected one of ${Object.keys(BLOCK_INTERVALS).join(', ')}.`,
    );
  }
  return sec;
}

const WEEKDAY_MAP = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

const dtfCache = new Map();
const tzDayOffsetCache = new Map();
const tzHalfHourOffsetCache = new Map();
const MAX_TZ_CACHE_ENTRIES = 2048;

function getDateTimeFormatter(timeZone) {
  let dtf = dtfCache.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    dtfCache.set(timeZone, dtf);
  }
  return dtf;
}

function getZonedPartsRaw(timeSec, tz) {
  const parts = getDateTimeFormatter(tz).formatToParts(new Date(timeSec * 1000));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let weekday = 0;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) === 24 ? 0 : Number(p.value);
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
    else if (p.type === 'weekday') weekday = WEEKDAY_MAP[p.value] ?? 0;
  }

  return { year, month, day, hour, minute, second, weekday };
}

function computeRawOffsetSeconds(timeSec, tz) {
  const p = getZonedPartsRaw(timeSec, tz);
  const asUtc = Math.floor(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000);
  return asUtc - timeSec;
}

/**
 * Resolve UTC offset in seconds for `timeSec` in `tz`, using a DST-safe UTC-day cache
 * (with 30-minute bucket fallback on DST transition days) to eliminate per-bar Intl calls.
 * Returns null only if a transition occurs mid-30-minute bucket.
 * @param {number} timeSec
 * @param {string} tz
 * @returns {number|null}
 */
function getCachedTimezoneOffsetSeconds(timeSec, tz) {
  let dayMap = tzDayOffsetCache.get(tz);
  if (!dayMap) {
    dayMap = new Map();
    tzDayOffsetCache.set(tz, dayMap);
  }
  const utcDay = Math.floor(timeSec / 86400);
  let dayOffset = dayMap.get(utcDay);
  if (dayOffset === undefined) {
    if (dayMap.size >= MAX_TZ_CACHE_ENTRIES) dayMap.clear();
    const dayStart = utcDay * 86400;
    const offStart = computeRawOffsetSeconds(dayStart, tz);
    const offEnd = computeRawOffsetSeconds(dayStart + 86399, tz);
    // null sentinel marks a DST transition day requiring finer-grained lookup
    dayOffset = offStart === offEnd ? offStart : null;
    dayMap.set(utcDay, dayOffset);
  }
  if (dayOffset !== null) return dayOffset;

  // DST transition day: cache per 30-minute UTC bucket (exact for all standard DST shifts)
  let hhMap = tzHalfHourOffsetCache.get(tz);
  if (!hhMap) {
    hhMap = new Map();
    tzHalfHourOffsetCache.set(tz, hhMap);
  }
  const bucket = Math.floor(timeSec / 1800);
  let bucketOffset = hhMap.get(bucket);
  if (bucketOffset === undefined) {
    if (hhMap.size >= MAX_TZ_CACHE_ENTRIES) hhMap.clear();
    const bStart = bucket * 1800;
    const offStart = computeRawOffsetSeconds(bStart, tz);
    const offEnd = computeRawOffsetSeconds(bStart + 1799, tz);
    bucketOffset = offStart === offEnd ? offStart : null;
    hhMap.set(bucket, bucketOffset);
  }
  return bucketOffset;
}

/**
 * Extract calendar/clock parts for a Unix timestamp in a target IANA timezone.
 * Uses fast-paths for 'UTC' and 'Asia/Seoul' and a DST-safe offset cache for IANA zones.
 * @param {number} timeSec
 * @param {string} [timeZone='UTC']
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, second: number, weekday: number }}
 */
export function getZonedParts(timeSec, timeZone = 'UTC') {
  const tz = timeZone || 'UTC';
  if (tz === 'UTC' || tz === 'Etc/UTC' || tz === 'GMT') {
    const d = new Date(timeSec * 1000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      weekday: d.getUTCDay(),
    };
  }
  if (tz === 'Asia/Seoul') {
    const d = new Date((timeSec + KST_OFFSET_SECONDS) * 1000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      weekday: d.getUTCDay(),
    };
  }

  const cachedOffset = getCachedTimezoneOffsetSeconds(timeSec, tz);
  if (cachedOffset !== null) {
    const d = new Date((timeSec + cachedOffset) * 1000);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
      weekday: d.getUTCDay(),
    };
  }

  return getZonedPartsRaw(timeSec, tz);
}

/**
 * Convert wall-clock parts in a target IANA timezone back to Unix seconds.
 * @param {{ year: number, month: number, day: number, hour?: number, minute?: number, second?: number }} parts
 * @param {string} [timeZone='UTC']
 * @returns {number}
 */
function zonedPartsToUnixSeconds(parts, timeZone = 'UTC') {
  const { year, month, day, hour = 0, minute = 0, second = 0 } = parts;
  const targetUtc = Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000);
  const tz = timeZone || 'UTC';
  if (tz === 'UTC' || tz === 'Etc/UTC' || tz === 'GMT') {
    return targetUtc;
  }
  if (tz === 'Asia/Seoul') {
    return targetUtc - KST_OFFSET_SECONDS;
  }

  // Fast initial guess using cached offset at targetUtc
  const initOff = getCachedTimezoneOffsetSeconds(targetUtc, tz);
  let guess = initOff !== null ? targetUtc - initOff : targetUtc;
  for (let iter = 0; iter < 2; iter++) {
    const p = getZonedParts(guess, tz);
    const asUtc = Math.floor(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000);
    const diff = targetUtc - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Parse an 'HH:MM' string into { hour, minute, totalMinutes }.
 * @param {string} timeStr
 * @param {number} fallbackMinutes
 * @returns {{ hour: number, minute: number, totalMinutes: number }}
 */
function parseHHMM(timeStr, fallbackMinutes) {
  if (typeof timeStr === 'string') {
    const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const hour = Number(m[1]);
      const minute = Number(m[2]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        return { hour, minute, totalMinutes: hour * 60 + minute };
      }
      if (hour === 24 && minute === 0) {
        return { hour: 24, minute: 0, totalMinutes: 1440 };
      }
    }
  }
  const h = Math.floor(fallbackMinutes / 60);
  const min = fallbackMinutes % 60;
  return { hour: h, minute: min, totalMinutes: fallbackMinutes };
}

/**
 * Resolve the effective IANA timezone string from sessionMode and exchangeTimezone.
 * @param {'utc'|'kst'|'exchange'} mode
 * @param {string} [exchangeTimezone='UTC']
 * @returns {string}
 */
function resolveTimezone(mode, exchangeTimezone = 'UTC') {
  if (mode === 'kst') return 'Asia/Seoul';
  if (mode === 'exchange') return exchangeTimezone || 'UTC';
  return 'UTC';
}

/**
 * Normalize session timezone mode ('utc', 'kst', or 'exchange').
 * @param {string} [sessionMode='utc']
 * @returns {'utc'|'kst'|'exchange'}
 */
function normalizeSessionMode(sessionMode = 'utc') {
  const mode = String(sessionMode).trim().toLowerCase();
  if (mode === 'utc' || mode === 'kst' || mode === 'exchange') return mode;
  throw new RangeError(`Unsupported sessionMode: ${sessionMode}. Expected 'utc', 'kst', or 'exchange'.`);
}

/**
 * Compute the aligned session start timestamp (Unix seconds) for a given bar timestamp.
 * Crypto 24h sessions align to UTC top-of-hour boundaries; '1d', '1w', '1m', and 'custom' respect timezone mode.
 * @param {number} timeSec
 * @param {'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'} [sessionInterval='4h']
 * @param {'utc'|'kst'|'exchange'} [sessionMode='utc']
 * @param {{ exchangeTimezone?: string, customStartTime?: string, customEndTime?: string }} [options]
 * @returns {number}
 */
export function getSessionStartTime(timeSec, sessionInterval = '4h', sessionMode = 'utc', options = {}) {
  const key = normalizeSessionIntervalKey(sessionInterval);
  const mode = normalizeSessionMode(sessionMode);
  const sec = SESSION_INTERVALS[key];
  const tz = resolveTimezone(mode, options.exchangeTimezone);

  if (key === '1m') {
    const p = getZonedParts(timeSec, tz);
    return zonedPartsToUnixSeconds({ year: p.year, month: p.month, day: 1, hour: 0, minute: 0, second: 0 }, tz);
  }

  if (key === 'custom') {
    const startClock = parseHHMM(options.customStartTime, 9 * 60);
    const endClock = parseHHMM(options.customEndTime, 15 * 60 + 30);
    const p = getZonedParts(timeSec, tz);
    const barMinutes = p.hour * 60 + p.minute;
    const isOvernight = endClock.totalMinutes <= startClock.totalMinutes;
    let dayOffset = 0;
    if (isOvernight && barMinutes < startClock.totalMinutes) {
      dayOffset = -1;
    }
    const baseDate = new Date(Date.UTC(p.year, p.month - 1, p.day + dayOffset));
    return zonedPartsToUnixSeconds(
      {
        year: baseDate.getUTCFullYear(),
        month: baseDate.getUTCMonth() + 1,
        day: baseDate.getUTCDate(),
        hour: startClock.hour,
        minute: startClock.minute,
        second: 0,
      },
      tz,
    );
  }

  if (key === '1d') {
    if (tz === 'UTC') {
      return Math.floor(timeSec / sec) * sec;
    }
    if (tz === 'Asia/Seoul') {
      return Math.floor((timeSec + KST_OFFSET_SECONDS) / sec) * sec - KST_OFFSET_SECONDS;
    }
    const p = getZonedParts(timeSec, tz);
    return zonedPartsToUnixSeconds({ year: p.year, month: p.month, day: p.day, hour: 0, minute: 0, second: 0 }, tz);
  }

  if (key === '1w') {
    if (tz === 'UTC') {
      const shifted = timeSec - MONDAY_EPOCH_OFFSET_SECONDS;
      return Math.floor(shifted / sec) * sec + MONDAY_EPOCH_OFFSET_SECONDS;
    }
    if (tz === 'Asia/Seoul') {
      const shifted = timeSec + KST_OFFSET_SECONDS - MONDAY_EPOCH_OFFSET_SECONDS;
      return Math.floor(shifted / sec) * sec + MONDAY_EPOCH_OFFSET_SECONDS - KST_OFFSET_SECONDS;
    }
    const p = getZonedParts(timeSec, tz);
    const daysSinceMonday = (p.weekday + 6) % 7;
    const mondayDate = new Date(Date.UTC(p.year, p.month - 1, p.day - daysSinceMonday));
    return zonedPartsToUnixSeconds(
      {
        year: mondayDate.getUTCFullYear(),
        month: mondayDate.getUTCMonth() + 1,
        day: mondayDate.getUTCDate(),
        hour: 0,
        minute: 0,
        second: 0,
      },
      tz,
    );
  }

  // Intraday 30m, 1h, 2h, 4h, 8h align to UTC top-of-hour boundaries
  return Math.floor(timeSec / sec) * sec;
}

/**
 * Map a 0-based period index to a Market Profile TPO letter (A-Z, a-z, then wrapping).
 * @param {number} periodIndex
 * @returns {string}
 */
export function tpoLetterForIndex(periodIndex) {
  const idx = ((Math.floor(periodIndex) % 52) + 52) % 52;
  if (idx < 26) return String.fromCharCode(65 + idx);
  return String.fromCharCode(97 + (idx - 26));
}

/**
 * Round a floating-point number cleanly to avoid binary representation artifacts.
 * @param {number} value
 * @param {number} step
 * @returns {number}
 */
function computePrecisionFactor(step) {
  const str = step.toExponential();
  const match = str.match(/e([+-]\d+)$/);
  const exp = match ? Number(match[1]) : 0;
  const decimals = Math.max(0, -exp + 4);
  return 10 ** Math.min(decimals, 10);
}

function roundToStepPrecision(value, step) {
  if (!Number.isFinite(value)) return 0;
  const factor = computePrecisionFactor(step);
  return Math.round(value * factor) / factor;
}

/**
 * Snap a raw step value to a human-readable "nice" increment (1, 2, 2.5, 5 * 10^k).
 * @param {number} rawStep
 * @returns {number}
 */
function snapNiceStep(rawStep) {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exponent = Math.floor(Math.log10(rawStep));
  const base = 10 ** exponent;
  const fraction = rawStep / base;
  let niceFraction = 1;
  if (fraction <= 1.2) niceFraction = 1;
  else if (fraction <= 2.1) niceFraction = 2;
  else if (fraction <= 3.2) niceFraction = 2.5;
  else if (fraction <= 6.5) niceFraction = 5;
  else niceFraction = 10;
  return roundToStepPrecision(niceFraction * base, niceFraction * base);
}

/**
 * Compute an automatic priceStep from recent bar volatility and price scale.
 * @param {Array<{high:number, low:number, close?:number}>} bars
 * @param {{ tickSize?: number, targetRows?: number }} [options]
 * @returns {number}
 */
/**
 * Infer median bar interval in seconds from OHLCV bars.
 * @param {Array<{time:number|string|Date}>} bars
 * @returns {number|null}
 */
export function inferBarIntervalSec(bars) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const diffs = [];
  const limit = Math.min(bars.length, 64);
  for (let i = 1; i < limit; i++) {
    const t0 = toUnixSeconds(bars[i - 1]?.time);
    const t1 = toUnixSeconds(bars[i]?.time);
    if (t0 !== null && t1 !== null && t1 > t0) {
      diffs.push(t1 - t0);
    }
  }
  if (diffs.length === 0) return null;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

/**
 * Resolve adaptive TPO session & block length for a chart timeframe so 1m/5m/15m
 * all display multiple legible Market Profile distributions with readable letters.
 * @param {Array<{time:number|string|Date}>} bars
 * @param {{ sessionInterval?: string, blockInterval?: string|number, barIntervalSec?: number|null }} [options]
 * @returns {{ sessionInterval: '30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w', blockInterval: '5m'|'15m'|'30m'|'1h', blockMinutes: number, barIntervalSec: number|null, adapted: boolean }}
 */
export function resolveAdaptiveSessionConfig(bars, options = {}) {
  const barIntervalSec = Number.isFinite(options.barIntervalSec) && options.barIntervalSec > 0
    ? options.barIntervalSec
    : inferBarIntervalSec(bars);

  if (barIntervalSec !== null && barIntervalSec <= 60) {
    // 1m chart (~4-5h visible): 1h sessions with 5m blocks -> 12 periods (A..L), 4-5 clear profiles
    return {
      sessionInterval: '1h',
      blockInterval: '5m',
      blockMinutes: 5,
      barIntervalSec,
      adapted: true,
    };
  }
  if (barIntervalSec !== null && barIntervalSec <= 300) {
    // 5m chart (~20h visible): 4h sessions with 15m blocks -> 16 periods (A..P), 5-6 rich profiles
    // (if total bar span is <= 10h, use 2h sessions so multiple distributions remain visible)
    let spanSec = null;
    if (Array.isArray(bars) && bars.length >= 2) {
      const tFirst = toUnixSeconds(bars[0]?.time);
      const tLast = toUnixSeconds(bars[bars.length - 1]?.time);
      if (tFirst !== null && tLast !== null && tLast > tFirst) {
        spanSec = tLast - tFirst;
      }
    }
    const use2h = spanSec !== null && spanSec <= 10 * 3600;
    return {
      sessionInterval: use2h ? '2h' : '4h',
      blockInterval: '15m',
      blockMinutes: 15,
      barIntervalSec,
      adapted: true,
    };
  }
  if (barIntervalSec !== null && barIntervalSec <= 900) {
    // 15m chart (~2-3d visible): 4h sessions with 30m blocks -> 8 periods (A..H), ~10-16 profiles
    return {
      sessionInterval: '4h',
      blockInterval: '30m',
      blockMinutes: 30,
      barIntervalSec,
      adapted: true,
    };
  }
  if (barIntervalSec !== null && barIntervalSec <= 3600) {
    return {
      sessionInterval: '1d',
      blockInterval: '1h',
      blockMinutes: 60,
      barIntervalSec,
      adapted: true,
    };
  }
  return {
    sessionInterval: '4h',
    blockInterval: '30m',
    blockMinutes: 30,
    barIntervalSec,
    adapted: false,
  };
}

/**
 * Compute a viewport-aware automatic priceStep so rows stay crisp (~9-15px tall)
 * for both TPO letter legibility and bell-curve distribution resolution.
 * @param {{
 *   pxPerPrice?: number,
 *   visiblePriceSpan?: number,
 *   sessionPriceSpan?: number,
 *   plotHeight?: number,
 *   tickSize?: number,
 *   targetRowHeightPx?: number,
 *   minRowsPerSession?: number,
 *   maxRowsPerSession?: number,
 *   fallbackPrice?: number
 * }} [params]
 * @returns {number}
 */
export function computeViewportAutoPriceStep({
  pxPerPrice,
  visiblePriceSpan,
  sessionPriceSpan,
  plotHeight = 520,
  tickSize,
  targetRowHeightPx = 12,
  minRowsPerSession = 14,
  maxRowsPerSession = 44,
  fallbackPrice = 0,
} = {}) {
  let effectivePxPerPrice = Number.isFinite(pxPerPrice) && pxPerPrice > 0 ? pxPerPrice : null;
  if (effectivePxPerPrice === null && Number.isFinite(visiblePriceSpan) && visiblePriceSpan > 0 && plotHeight > 0) {
    effectivePxPerPrice = plotHeight / visiblePriceSpan;
  }

  let rawStep;
  if (effectivePxPerPrice !== null) {
    rawStep = Math.max(8, targetRowHeightPx) / effectivePxPerPrice;
    if (Number.isFinite(sessionPriceSpan) && sessionPriceSpan > 0) {
      const maxStepForDistribution = sessionPriceSpan / Math.max(8, minRowsPerSession);
      const minStepForDensity = sessionPriceSpan / Math.max(minRowsPerSession, maxRowsPerSession);
      // Keep row height readable (~9-16px) while preventing giant 3-row Lego blocks
      const minReadableStep = 10.5 / effectivePxPerPrice;
      const clampedByDist = Math.min(rawStep, Math.max(minReadableStep, maxStepForDistribution));
      rawStep = Math.max(clampedByDist, minStepForDensity);
    }
  } else if (Number.isFinite(sessionPriceSpan) && sessionPriceSpan > 0) {
    rawStep = sessionPriceSpan / 28;
  } else {
    rawStep = fallbackPrice > 0 ? fallbackPrice * 0.0005 : 1;
  }

  rawStep = Math.max(rawStep, fallbackPrice > 0 ? fallbackPrice * 1e-5 : 0, 1e-8);
  let step = snapNiceStep(rawStep);
  if (typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0) {
    const multiples = Math.max(1, Math.round(step / tickSize));
    step = roundToStepPrecision(multiples * tickSize, tickSize);
  }
  return step > 0 ? step : 1;
}

export function computeAutoPriceStep(bars, { tickSize, targetRows = 48 } = {}) {
  if (!Array.isArray(bars) || bars.length === 0) {
    return tickSize > 0 ? tickSize : 1;
  }

  const recent = bars.slice(-Math.min(bars.length, 300));
  let hi = -Infinity;
  let lo = Infinity;
  let rangeSum = 0;
  let validCount = 0;
  let lastPrice = 0;

  for (let i = 0; i < recent.length; i++) {
    const b = recent[i];
    if (!b || !Number.isFinite(b.high) || !Number.isFinite(b.low)) continue;
    const bHi = Math.max(b.high, b.low);
    const bLo = Math.min(b.high, b.low);
    if (bHi > hi) hi = bHi;
    if (bLo < lo) lo = bLo;
    rangeSum += bHi - bLo;
    validCount++;
    lastPrice = Number.isFinite(b.close) ? b.close : (bHi + bLo) / 2;
  }

  if (validCount === 0) {
    return tickSize > 0 ? tickSize : 1;
  }

  const span = hi - lo;
  const avgBarRange = rangeSum / validCount;
  // Blend total span and typical local volatility so both single-session and multi-day datasets get ~30-60 crisp rows
  const effectiveSpan = span > 0 ? Math.min(span, Math.max(avgBarRange * 14, span * 0.38)) : lastPrice * 0.005;
  const rawStep = Math.max(effectiveSpan / Math.max(10, targetRows), lastPrice * 1e-5, 1e-8);

  let step = snapNiceStep(rawStep);
  if (typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0) {
    const multiples = Math.max(1, Math.round(step / tickSize));
    step = roundToStepPrecision(multiples * tickSize, tickSize);
  }
  return step > 0 ? step : 1;
}

/**
 * Normalize and sort input bars chronologically without mutating the input array.
 * @param {Array<object>} bars
 * @returns {Array<{time:number, open:number, high:number, low:number, close:number, volume:number}>}
 */
function normalizeBars(bars) {
  if (!Array.isArray(bars) || bars.length === 0) return [];
  const out = [];
  let prevTime = -Infinity;
  let isSorted = true;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (!b) continue;
    const t = toUnixSeconds(b.time);
    if (t === null || !Number.isFinite(b.high) || !Number.isFinite(b.low)) continue;
    if (t < prevTime) isSorted = false;
    prevTime = t;
    const high = Math.max(b.high, b.low);
    const low = Math.min(b.high, b.low);
    const open = Number.isFinite(b.open) ? b.open : low;
    const close = Number.isFinite(b.close) ? b.close : high;
    const volume = Number.isFinite(b.volume) ? b.volume : 0;
    out.push({ time: t, open, high, low, close, volume });
  }
  if (!isSorted) {
    out.sort((a, b) => a.time - b.time);
  }
  return out;
}

/**
 * Aggregate bars inside a single session into active period blocks.
 * @param {Array<{time:number, open:number, high:number, low:number, close:number}>} sessionBars
 * @param {number} sessionStart
 * @param {number} blockSeconds
 * @param {number} colorCount
 * @returns {Array<{periodIndex:number, colorIndex:number, letter:string, startTime:number, high:number, low:number, open:number, close:number}>}
 */
function buildSessionPeriods(sessionBars, sessionStart, blockSeconds, colorCount) {
  const periodMap = new Map();
  for (let i = 0; i < sessionBars.length; i++) {
    const b = sessionBars[i];
    const periodIndex = Math.max(0, Math.floor((b.time - sessionStart) / blockSeconds));
    let p = periodMap.get(periodIndex);
    if (!p) {
      p = {
        periodIndex,
        colorIndex: periodIndex % Math.max(1, colorCount),
        letter: tpoLetterForIndex(periodIndex),
        startTime: sessionStart + periodIndex * blockSeconds,
        high: b.high,
        low: b.low,
        open: b.open,
        close: b.close,
      };
      periodMap.set(periodIndex, p);
    } else {
      if (b.high > p.high) p.high = b.high;
      if (b.low < p.low) p.low = b.low;
      p.close = b.close;
    }
  }
  return Array.from(periodMap.values()).sort((a, b) => a.periodIndex - b.periodIndex);
}

/**
 * Compute TPO price rows (sorted high-to-low) from period blocks.
 * @param {Array<{periodIndex:number, colorIndex:number, letter:string, high:number, low:number}>} periods
 * @param {number} priceStep
 */
function buildPriceRows(periods, priceStep) {
  const rowMap = new Map();
  const precFactor = computePrecisionFactor(priceStep);

  for (let i = 0; i < periods.length; i++) {
    const p = periods[i];
    const lowIdx = Math.floor(p.low / priceStep + EPS);
    let highIdx = Math.floor(p.high / priceStep + EPS);
    if (highIdx - lowIdx > MAX_ROWS_PER_SESSION) {
      highIdx = lowIdx + MAX_ROWS_PER_SESSION;
    }

    for (let idx = lowIdx; idx <= highIdx; idx++) {
      let row = rowMap.get(idx);
      if (!row) {
        row = {
          rowIndex: idx,
          price: Math.round(idx * priceStep * precFactor) / precFactor,
          count: 0,
          letters: '',
          blocks: [],
          inValueArea: false,
          isPoc: false,
          isSinglePrint: false,
        };
        rowMap.set(idx, row);
      }
      row.blocks.push({
        periodIndex: p.periodIndex,
        colorIndex: p.colorIndex,
        letter: p.letter,
        isHigh: idx === highIdx,
        isLow: idx === lowIdx,
      });
      row.count++;
      row.letters += p.letter;
    }
  }

  return Array.from(rowMap.values()).sort((a, b) => b.rowIndex - a.rowIndex);
}

/**
 * Find POC row index in a high-to-low sorted rows array.
 * Ties are broken by proximity to session mid price.
 * @param {Array<{price:number, count:number}>} rows
 * @param {number} mid
 * @returns {number}
 */
function findPocRowIndex(rows, mid) {
  let bestIdx = 0;
  let bestCount = -1;
  let bestDist = Infinity;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const dist = Math.abs(r.price - mid);
    if (r.count > bestCount || (r.count === bestCount && dist < bestDist - EPS)) {
      bestIdx = i;
      bestCount = r.count;
      bestDist = dist;
    }
  }
  return bestIdx;
}

/**
 * Compute 70% Value Area expanding outward from POC.
 * @param {Array<{price:number, count:number, inValueArea:boolean}>} rows High-to-low sorted
 * @param {number} pocIdx
 * @param {number} mid
 * @param {number} totalTpo
 * @param {number} valueAreaPct
 * @returns {{ vah: number, val: number }}
 */
function computeValueArea(rows, pocIdx, mid, totalTpo, valueAreaPct) {
  const target = totalTpo * valueAreaPct;
  rows[pocIdx].inValueArea = true;
  let vaCount = rows[pocIdx].count;
  let topIdx = pocIdx;
  let bottomIdx = pocIdx;
  let up = pocIdx - 1;
  let down = pocIdx + 1;

  while (vaCount < target && (up >= 0 || down < rows.length)) {
    const upCount = up >= 0 ? rows[up].count : -1;
    const downCount = down < rows.length ? rows[down].count : -1;

    let pickUp;
    if (upCount > downCount) {
      pickUp = true;
    } else if (downCount > upCount) {
      pickUp = false;
    } else {
      // Tie-breaker: 2-row lookahead, then proximity to session mid
      const upNext = up - 1 >= 0 ? rows[up - 1].count : 0;
      const downNext = down + 1 < rows.length ? rows[down + 1].count : 0;
      if (upNext !== downNext) {
        pickUp = upNext > downNext;
      } else {
        pickUp = Math.abs(rows[up].price - mid) <= Math.abs(rows[down].price - mid);
      }
    }

    if (pickUp) {
      rows[up].inValueArea = true;
      vaCount += rows[up].count;
      topIdx = up;
      up--;
    } else {
      rows[down].inValueArea = true;
      vaCount += rows[down].count;
      bottomIdx = down;
      down++;
    }
  }

  return {
    vah: rows[topIdx].price,
    val: rows[bottomIdx].price,
  };
}

/**
 * Compute Rotation Factor across consecutive active periods in a session.
 * +1/-1/0 for high comparison plus +1/-1/0 for low comparison.
 * @param {Array<{high:number, low:number}>} periods
 * @returns {number}
 */
function computeRotationFactor(periods) {
  let rf = 0;
  for (let i = 1; i < periods.length; i++) {
    const prev = periods[i - 1];
    const curr = periods[i];
    if (curr.high > prev.high) rf += 1;
    else if (curr.high < prev.high) rf -= 1;
    if (curr.low > prev.low) rf += 1;
    else if (curr.low < prev.low) rf -= 1;
  }
  return rf;
}

/**
 * Compute Initial Balance (first `ibSeconds` of the session, default 3600s = 1h).
 * @param {Array<{time:number, high:number, low:number}>} sessionBars
 * @param {number} sessionStart
 * @param {number} [ibSeconds=3600]
 * @returns {{ ibHigh: number, ibLow: number }}
 */
function computeInitialBalance(sessionBars, sessionStart, ibSeconds = 3600) {
  const duration = Number.isFinite(ibSeconds) && ibSeconds > 0 ? ibSeconds : 3600;
  const ibEnd = sessionStart + duration;
  let ibHigh = -Infinity;
  let ibLow = Infinity;

  for (let i = 0; i < sessionBars.length; i++) {
    const b = sessionBars[i];
    if (b.time < ibEnd) {
      if (b.high > ibHigh) ibHigh = b.high;
      if (b.low < ibLow) ibLow = b.low;
    }
  }

  // Fallback if session started after a data gap past the IB window
  if (ibHigh === -Infinity && sessionBars.length > 0) {
    ibHigh = sessionBars[0].high;
    ibLow = sessionBars[0].low;
  }

  return { ibHigh, ibLow };
}

/**
 * Evaluate Naked POC status across all sessions.
 * A POC is naked if no subsequent session trades through its price.
 * @param {Array<object>} sessions
 * @param {Array<Array<{time:number, high:number, low:number}>>} sessionBarsList
 */
function annotateNakedPocs(sessions, sessionBarsList) {
  if (sessions.length === 0) return;
  const globalLastTime = sessions[sessions.length - 1].lastBarTime;

  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const pocPrice = s.poc;
    let testedAt = null;
    let testedSessionIndex = null;

    for (let j = i + 1; j < sessions.length; j++) {
      const later = sessions[j];
      if (later.low <= pocPrice + EPS && pocPrice - EPS <= later.high) {
        const laterBars = sessionBarsList[j];
        for (let k = 0; k < laterBars.length; k++) {
          const b = laterBars[k];
          if (b.low <= pocPrice + EPS && pocPrice - EPS <= b.high) {
            testedAt = b.time;
            testedSessionIndex = j;
            break;
          }
        }
        if (testedAt === null) {
          testedAt = later.firstBarTime;
          testedSessionIndex = j;
        }
        break;
      }
    }

    s.nakedPoc = {
      price: pocPrice,
      isNaked: testedAt === null,
      startTime: s.startTime,
      endTime: testedAt !== null ? testedAt : globalLastTime,
      testedAt,
      testedSessionIndex,
    };
  }
}

/**
 * Normalize Value Area percentage from 0.01..0.99 or 1..99 into 0.01..0.99.
 * @param {number} valueAreaPct
 * @returns {number}
 */
function normalizeValueAreaPct(valueAreaPct) {
  const raw = Number(valueAreaPct);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TPO_CALC_OPTIONS.valueAreaPct;
  const pct = raw >= 1 ? raw / 100 : raw;
  return Math.min(0.99, Math.max(0.01, pct));
}

/**
 * Resolve priceStep based on rowSizeMode ('auto' | 'ticks' | 'rows' | 'manual').
 * @param {Array<{high:number, low:number, close?:number}>} bars
 * @param {object} opts
 * @returns {number}
 */
function resolvePriceStep(bars, { rowSizeMode = 'auto', priceStep: optPriceStep = 'auto', tickSize, rowTicks = 10, rowCount = 40 }) {
  const manualStep = typeof optPriceStep === 'number' && Number.isFinite(optPriceStep) && optPriceStep > 0
    ? optPriceStep
    : null;
  const mode = typeof rowSizeMode === 'string' ? rowSizeMode.trim().toLowerCase() : 'auto';

  if (mode === 'ticks' && typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0) {
    const ticks = Number.isFinite(rowTicks) && rowTicks > 0 ? Math.max(1, Math.round(rowTicks)) : 10;
    return roundToStepPrecision(ticks * tickSize, tickSize);
  }

  if (mode === 'rows') {
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.high > hi) hi = b.high;
      if (b.low < lo) lo = b.low;
    }
    const count = Number.isFinite(rowCount) && rowCount > 0 ? Math.max(1, Math.round(rowCount)) : 40;
    if (hi > lo) {
      const step = (hi - lo) / count;
      if (typeof tickSize === 'number' && Number.isFinite(tickSize) && tickSize > 0) {
        const multiples = Math.max(1, Math.round(step / tickSize));
        return roundToStepPrecision(multiples * tickSize, tickSize);
      }
      const rounded = roundToStepPrecision(step, step);
      return rounded > 0 ? rounded : 1;
    }
    return computeAutoPriceStep(bars, { tickSize });
  }

  if (mode === 'manual') {
    return manualStep ?? computeAutoPriceStep(bars, { tickSize });
  }

  // 'auto' (default) — keep identical to previous behavior: manual numeric priceStep overrides auto
  return manualStep ?? computeAutoPriceStep(bars, { tickSize });
}

/**
 * Filter bars to [customStartTime, customEndTime) in target timezone and group by local trading day.
 * Supports overnight sessions where end <= start.
 * @param {Array<{time:number, open:number, high:number, low:number, close:number, volume:number}>} bars
 * @param {string} tz
 * @param {string} customStartTime
 * @param {string} customEndTime
 * @returns {{ filteredBars: Array<object>, grouped: Map<number, Array<object>>, endTimes: Map<number, number> }}
 */
function groupByRthOrCustomWindow(bars, tz, customStartTime, customEndTime) {
  const startClock = parseHHMM(customStartTime, 9 * 60);
  const endClock = parseHHMM(customEndTime, 15 * 60 + 30);
  const startSec = startClock.totalMinutes * 60;
  const endSec = endClock.totalMinutes * 60;
  const isOvernight = endSec <= startSec;

  const filteredBars = [];
  const grouped = new Map();
  const endTimes = new Map();
  const dayStartCache = new Map();

  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const p = getZonedParts(b.time, tz);
    const barSec = p.hour * 3600 + p.minute * 60 + p.second;

    let inWindow;
    let dayOffset = 0;
    if (!isOvernight) {
      inWindow = barSec >= startSec && barSec < endSec;
    } else if (endSec === startSec) {
      inWindow = true;
      dayOffset = barSec < startSec ? -1 : 0;
    } else {
      inWindow = barSec >= startSec || barSec < endSec;
      dayOffset = barSec < endSec ? -1 : 0;
    }

    if (!inWindow) continue;
    filteredBars.push(b);

    const rawDayKey = (p.year * 10000 + p.month * 100 + p.day) * 4 + (dayOffset + 1);
    let startTime = dayStartCache.get(rawDayKey);
    if (startTime === undefined) {
      const startDate = new Date(Date.UTC(p.year, p.month - 1, p.day + dayOffset));
      const sYear = startDate.getUTCFullYear();
      const sMonth = startDate.getUTCMonth() + 1;
      const sDay = startDate.getUTCDate();
      startTime = zonedPartsToUnixSeconds(
        { year: sYear, month: sMonth, day: sDay, hour: startClock.hour, minute: startClock.minute, second: 0 },
        tz,
      );
      dayStartCache.set(rawDayKey, startTime);

      if (!grouped.has(startTime)) {
        grouped.set(startTime, []);
        const endDate = new Date(Date.UTC(sYear, sMonth - 1, sDay + (isOvernight ? 1 : 0)));
        const endTime = zonedPartsToUnixSeconds(
          {
            year: endDate.getUTCFullYear(),
            month: endDate.getUTCMonth() + 1,
            day: endDate.getUTCDate(),
            hour: endClock.hour,
            minute: endClock.minute,
            second: 0,
          },
          tz,
        );
        endTimes.set(startTime, endTime);
      }
    }

    grouped.get(startTime).push(b);
  }

  return { filteredBars, grouped, endTimes };
}

/**
 * Compute session endTime for standard (non-RTH/custom) sessions.
 * @param {number} startTime
 * @param {string} intervalKey
 * @param {'utc'|'kst'|'exchange'} mode
 * @param {string} tz
 * @param {number} sessionSeconds
 * @returns {number}
 */
function computeStandardSessionEndTime(startTime, intervalKey, mode, tz, sessionSeconds) {
  if (intervalKey === '1m') {
    const p = getZonedParts(startTime, tz);
    const nextYear = p.month === 12 ? p.year + 1 : p.year;
    const nextMonth = p.month === 12 ? 1 : p.month + 1;
    return zonedPartsToUnixSeconds({ year: nextYear, month: nextMonth, day: 1, hour: 0, minute: 0, second: 0 }, tz);
  }
  if (mode === 'exchange' && (intervalKey === '1d' || intervalKey === '1w')) {
    const p = getZonedParts(startTime, tz);
    const daysToAdd = intervalKey === '1w' ? 7 : 1;
    const nextDate = new Date(Date.UTC(p.year, p.month - 1, p.day + daysToAdd));
    return zonedPartsToUnixSeconds(
      {
        year: nextDate.getUTCFullYear(),
        month: nextDate.getUTCMonth() + 1,
        day: nextDate.getUTCDate(),
        hour: 0,
        minute: 0,
        second: 0,
      },
      tz,
    );
  }
  return startTime + sessionSeconds;
}

/**
 * Compute complete TPO Market Profile sessions from OHLCV bars.
 *
 * @param {Array<{time:number|string|Date, open?:number, high:number, low:number, close?:number, volume?:number}>} bars
 * @param {object} [options]
 * @param {'30m'|'1h'|'2h'|'4h'|'8h'|'1d'|'1w'|'1m'|'custom'} [options.sessionInterval='4h']
 * @param {'utc'|'kst'|'exchange'} [options.sessionMode='utc']
 * @param {'5m'|'15m'|'30m'|'1h'|number} [options.blockInterval='30m']
 * @param {'auto'|number} [options.priceStep='auto']
 * @param {'auto'|'ticks'|'rows'|'manual'} [options.rowSizeMode='auto']
 * @param {number} [options.rowTicks=10]
 * @param {number} [options.rowCount=40]
 * @param {number} [options.tickSize]
 * @param {number} [options.valueAreaPct=0.7]
 * @param {number} [options.ibPeriods=2]
 * @param {number} [options.colorCount=24]
 * @param {string} [options.customStartTime='09:00']
 * @param {string} [options.customEndTime='15:30']
 * @param {boolean} [options.rthOnly=false]
 * @param {string} [options.exchangeTimezone='UTC']
 * @returns {{
 *   sessions: Array<object>,
 *   priceStep: number,
 *   sessionInterval: string,
 *   sessionMode: 'utc'|'kst'|'exchange',
 *   blockInterval: string|number,
 *   nakedPocs: Array<object>
 * }}
 */
export function computeTpoSessions(bars, options = {}) {
  const {
    sessionInterval = DEFAULT_TPO_CALC_OPTIONS.sessionInterval,
    sessionMode = DEFAULT_TPO_CALC_OPTIONS.sessionMode,
    blockInterval = DEFAULT_TPO_CALC_OPTIONS.blockInterval,
    priceStep: optPriceStep = DEFAULT_TPO_CALC_OPTIONS.priceStep,
    rowSizeMode = DEFAULT_TPO_CALC_OPTIONS.rowSizeMode,
    rowTicks = DEFAULT_TPO_CALC_OPTIONS.rowTicks,
    rowCount = DEFAULT_TPO_CALC_OPTIONS.rowCount,
    tickSize = DEFAULT_TPO_CALC_OPTIONS.tickSize,
    valueAreaPct: optValueAreaPct = DEFAULT_TPO_CALC_OPTIONS.valueAreaPct,
    ibPeriods = DEFAULT_TPO_CALC_OPTIONS.ibPeriods,
    colorCount = DEFAULT_TPO_CALC_OPTIONS.colorCount,
    customStartTime = DEFAULT_TPO_CALC_OPTIONS.customStartTime,
    customEndTime = DEFAULT_TPO_CALC_OPTIONS.customEndTime,
    rthOnly = DEFAULT_TPO_CALC_OPTIONS.rthOnly,
    exchangeTimezone = DEFAULT_TPO_CALC_OPTIONS.exchangeTimezone,
  } = options;

  const intervalKey = normalizeSessionIntervalKey(sessionInterval);
  const mode = normalizeSessionMode(sessionMode);
  const tz = resolveTimezone(mode, exchangeTimezone);
  const sessionSeconds = resolveSessionSeconds(intervalKey);
  const blockSeconds = resolveBlockSeconds(blockInterval);
  const valueAreaPct = normalizeValueAreaPct(optValueAreaPct);
  const effectiveIbPeriods = Number.isFinite(ibPeriods) && ibPeriods >= 1
    ? Math.floor(ibPeriods)
    : DEFAULT_TPO_CALC_OPTIONS.ibPeriods;
  const ibSeconds = effectiveIbPeriods * blockSeconds;
  const normalizedBars = normalizeBars(bars);

  const useWindowFilter = Boolean(rthOnly) || intervalKey === 'custom';
  let activeBars = normalizedBars;
  let grouped;
  let windowEndTimes = null;

  if (useWindowFilter && normalizedBars.length > 0) {
    const res = groupByRthOrCustomWindow(normalizedBars, tz, customStartTime, customEndTime);
    activeBars = res.filteredBars;
    grouped = res.grouped;
    windowEndTimes = res.endTimes;
  } else {
    grouped = new Map();
    const sessionOpts = { exchangeTimezone, customStartTime, customEndTime };
    let curStart = -Infinity;
    let curEnd = -Infinity;
    let curList = null;
    for (let i = 0; i < normalizedBars.length; i++) {
      const b = normalizedBars[i];
      if (curList !== null && b.time >= curStart && b.time < curEnd) {
        curList.push(b);
        continue;
      }
      const start = getSessionStartTime(b.time, intervalKey, mode, sessionOpts);
      let list = grouped.get(start);
      if (!list) {
        list = [];
        grouped.set(start, list);
      }
      list.push(b);
      curStart = start;
      curEnd = computeStandardSessionEndTime(start, intervalKey, mode, tz, sessionSeconds);
      curList = list;
    }
  }

  const priceStep = resolvePriceStep(activeBars, {
    rowSizeMode,
    priceStep: optPriceStep,
    tickSize,
    rowTicks,
    rowCount,
  });

  if (activeBars.length === 0) {
    return {
      sessions: [],
      priceStep,
      sessionInterval: intervalKey,
      sessionMode: mode,
      blockInterval,
      nakedPocs: [],
    };
  }

  const sessionStarts = Array.from(grouped.keys()).sort((a, b) => a - b);
  const sessions = [];
  const sessionBarsList = [];

  for (let i = 0; i < sessionStarts.length; i++) {
    const startTime = sessionStarts[i];
    const sBars = grouped.get(startTime);
    sessionBarsList.push(sBars);

    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (let j = 0; j < sBars.length; j++) {
      if (sBars[j].high > high) high = sBars[j].high;
      if (sBars[j].low < low) low = sBars[j].low;
      volume += sBars[j].volume;
    }
    const mid = (high + low) / 2;
    const periods = buildSessionPeriods(sBars, startTime, blockSeconds, colorCount);
    const rows = buildPriceRows(periods, priceStep);

    let totalTpo = 0;
    for (let r = 0; r < rows.length; r++) {
      totalTpo += rows[r].count;
    }

    const pocIdx = findPocRowIndex(rows, mid);
    rows[pocIdx].isPoc = true;
    const poc = rows[pocIdx].price;

    const { vah, val } = computeValueArea(rows, pocIdx, mid, totalTpo, valueAreaPct);
    const vaRange = roundToStepPrecision(vah - val, priceStep);

    let tpoAbovePoc = 0;
    let tpoBelowPoc = 0;
    const singlePrints = [];

    // Identify contiguous extreme tails (rows sorted descending by price: r=0 is session high, r=len-1 is session low).
    let firstMultiIdx = -1;
    let lastMultiIdx = -1;
    for (let r = 0; r < rows.length; r++) {
      if (rows[r].count >= 2) {
        if (firstMultiIdx === -1) firstMultiIdx = r;
        lastMultiIdx = r;
      }
    }

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (row.price > poc + EPS) tpoAbovePoc += row.count;
      else if (row.price < poc - EPS) tpoBelowPoc += row.count;

      const isEdgeTail = r === 0 || r === rows.length - 1;
      const isContiguousTail = firstMultiIdx !== -1 && (r < firstMultiIdx || r > lastMultiIdx);
      row.isTail = row.count === 1 && (isEdgeTail || isContiguousTail);

      if (row.count === 1) {
        row.isSinglePrint = true;
        singlePrints.push({
          price: row.price,
          rowIndex: row.rowIndex,
          periodIndex: row.blocks[0].periodIndex,
          letter: row.blocks[0].letter,
          isTail: row.isTail,
        });
      }
    }

    const { ibHigh, ibLow } = computeInitialBalance(sBars, startTime, ibSeconds);
    const rotationFactor = computeRotationFactor(periods);
    const poorHigh = rows.length > 0 && rows[0].count >= 2;
    const poorLow = rows.length > 0 && rows[rows.length - 1].count >= 2;
    const endTime = windowEndTimes
      ? windowEndTimes.get(startTime)
      : computeStandardSessionEndTime(startTime, intervalKey, mode, tz, sessionSeconds);

    sessions.push({
      index: i,
      startTime,
      endTime,
      firstBarTime: sBars[0].time,
      lastBarTime: sBars[sBars.length - 1].time,
      open: sBars[0].open,
      close: sBars[sBars.length - 1].close,
      high,
      low,
      mid,
      volume,
      priceStep,
      rows,
      periods,
      poc,
      vah,
      val,
      vaRange,
      ibHigh,
      ibLow,
      tpoAbovePoc,
      tpoBelowPoc,
      rotationFactor,
      poorHigh,
      poorLow,
      singlePrints,
      nakedPoc: null,
      totalTpo,
    });
  }

  annotateNakedPocs(sessions, sessionBarsList);

  return {
    sessions,
    priceStep,
    sessionInterval: intervalKey,
    sessionMode: mode,
    blockInterval,
    nakedPocs: sessions.map((s) => s.nakedPoc),
  };
}

function formatIntervalKorean(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds >= 86400 && seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`;
  return `${Math.round(seconds)}s`;
}

/**
 * Check whether the bar timeframe, block interval, and session length are compatible for TPO display.
 * @param {Array<object>} bars
 * @param {{ sessionInterval?: string, blockInterval?: string|number, sessionCount?: number }} [options]
 * @returns {{ compatible: boolean, code: string, message: string, barIntervalSec: number|null, sessionSec: number, blockSec: number }}
 */
export function checkTpoTimeframeCompatibility(bars, options = {}) {
  const sessionInterval = options.sessionInterval ?? '4h';
  const blockInterval = options.blockInterval ?? '30m';
  let sessionSec = 14400;
  let blockSec = 1800;
  try {
    sessionSec = resolveSessionSeconds(sessionInterval);
  } catch {
    sessionSec = 14400;
  }
  try {
    blockSec = resolveBlockSeconds(blockInterval);
  } catch {
    blockSec = 1800;
  }

  let barIntervalSec = null;
  if (Array.isArray(bars) && bars.length >= 2) {
    const diffs = [];
    const limit = Math.min(bars.length, 64);
    for (let i = 1; i < limit; i++) {
      const t0 = toUnixSeconds(bars[i - 1]?.time);
      const t1 = toUnixSeconds(bars[i]?.time);
      if (t0 !== null && t1 !== null && t1 > t0) {
        diffs.push(t1 - t0);
      }
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      barIntervalSec = diffs[Math.floor(diffs.length / 2)];
    }
  }

  if (blockSec > sessionSec) {
    const blockLabel = formatIntervalKorean(blockSec);
    return {
      compatible: false,
      code: 'block_exceeds_session',
      message: `TPO 안내: 블록 길이(${blockLabel})가 세션 길이(${sessionInterval})보다 큽니다. 블록 길이를 줄이거나 세션 길이를 늘려주세요.`,
      barIntervalSec,
      sessionSec,
      blockSec,
    };
  }

  if (barIntervalSec !== null && barIntervalSec > sessionSec) {
    const barLabel = formatIntervalKorean(barIntervalSec);
    return {
      compatible: false,
      code: 'bar_exceeds_session',
      message: `TPO 안내: 현재 봉 주기(${barLabel})가 세션 길이(${sessionInterval})보다 큽니다. 세션 길이를 ${barLabel} 이상으로 변경하세요.`,
      barIntervalSec,
      sessionSec,
      blockSec,
    };
  }

  if (barIntervalSec !== null && barIntervalSec > blockSec) {
    const barLabel = formatIntervalKorean(barIntervalSec);
    const blockLabel = formatIntervalKorean(blockSec);
    return {
      compatible: false,
      code: 'bar_exceeds_block',
      message: `TPO 안내: 현재 봉 주기(${barLabel})가 블록 길이(${blockLabel})보다 큽니다. 블록 길이를 ${barLabel} 이상으로 맞추세요.`,
      barIntervalSec,
      sessionSec,
      blockSec,
    };
  }

  if (Array.isArray(bars) && bars.length === 0) {
    return {
      compatible: false,
      code: 'empty_bars',
      message: 'TPO 안내: 표시할 봉 데이터가 없습니다.',
      barIntervalSec,
      sessionSec,
      blockSec,
    };
  }

  if (Number.isInteger(options.sessionCount) && options.sessionCount === 0) {
    return {
      compatible: false,
      code: 'no_sessions',
      message: 'TPO 안내: 현재 세션/시간대 조건에 맞는 데이터가 없습니다.',
      barIntervalSec,
      sessionSec,
      blockSec,
    };
  }

  return {
    compatible: true,
    code: 'ok',
    message: '',
    barIntervalSec,
    sessionSec,
    blockSec,
  };
}
