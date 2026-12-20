import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { RSI } from 'openalgo-charts/indicators';
import { candleStart, markets, timeframe } from '../src/markets.js';

const pageSize = 6;
const historyDays = { '15m': 12, '1h': 35, D: 410 };
const defaultRanksFile = fileURLToPath(new URL('../data/market-cap.json', import.meta.url));
const invalid = message => Object.assign(new Error(message), { status: 400 });
const isAbortError = error => error?.name === 'AbortError' || error?.code === 'ABORT_ERR' || error?.code === 'ABORTED';

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

export function screenCutoff(exchange, interval, at) {
  // A stock daily bar is labelled by date at 00:00 UTC. At 20:00 local
  // the extended session has ended, so today's label is also eligible.
  const stockDaily = interval === 'D' && (exchange === 'kr' || exchange === 'us');
  return candleStart(timeframe(interval), stockDaily ? at + 4 * 3600 : at, exchange);
}

export function screenValues(bars, bucket) {
  // A quote may include the current forming candle, including partial-day volume.
  const complete = bars.filter(bar => bar.time < bucket);
  const last = complete.at(-1);
  if (!last) return { error: '완료된 봉 없음' };
  const result = RSI.calc(complete, { length: 14, source: 'close' }).rsi.at(-1);
  const prior = complete.slice(-21, -1);
  const validVolume = v => Number.isFinite(v) && v >= 0;
  const average = prior.length === 20 && prior.every(bar => validVolume(bar.volume))
    ? prior.reduce((sum, bar) => sum + bar.volume, 0) / 20 : 0;
  const relativeVolume = average > 0 && validVolume(last.volume) ? last.volume / average : null;
  const unavailable = [];
  if (!Number.isFinite(result)) unavailable.push(complete.length < 15 ? 'RSI에 15봉 필요' : 'RSI 계산 불가');
  if (relativeVolume === null) unavailable.push(complete.length < 21 ? '거래량 배수에 21봉 필요' : '거래량 누락 또는 평균 0');
  return {
    barTime: last.time, close: last.close,
    rsi: Number.isFinite(result) ? result : null, relativeVolume,
    ...(unavailable.length ? { detail: '확정 ' + complete.length + '봉 · ' + unavailable.join(', ') } : {}),
  };
}

export function createScreener(loadCandles, { ranksFile, bundledRanksFile, signal: shutdownSignal } = {}) {
  const cache = new Map();
  const MAX_CACHE_ENTRIES = 200;
  const LANE_COOLDOWN_MS = 100;
  const lanesByExchange = new Map();
  function getExchangeLanes(exchange) {
    let bucket = lanesByExchange.get(exchange);
    if (!bucket) {
      bucket = { lanes: Array.from({ length: 3 }, () => Promise.resolve()), nextLane: 0 };
      lanesByExchange.set(exchange, bucket);
    }
    return bucket;
  }
  function pruneCache() {
    if (cache.size <= MAX_CACHE_ENTRIES) return;
    const nowMs = Date.now();
    for (const [k, v] of cache) {
      if (!v.pending && nowMs >= v.until) cache.delete(k);
    }
    while (cache.size > MAX_CACHE_ENTRIES) {
      let removed = false;
      for (const [k, v] of cache) {
        if (!v.pending) {
          cache.delete(k);
          removed = true;
          break;
        }
      }
      if (!removed) break;
    }
  }
  const resolveRanksFile = () => (ranksFile && existsSync(ranksFile) ? ranksFile : (bundledRanksFile ?? defaultRanksFile));

  const combineSignals = (a, b) => (a && b && a !== b ? AbortSignal.any([a, b]) : (a ?? b));

  async function waitEntry(key, entry, callerSignal) {
    if (shutdownSignal?.aborted) throw abortError(shutdownSignal);
    if (callerSignal?.aborted) throw abortError(callerSignal);
    if (!entry.pending) return entry.result;
    entry.activeWaiters += 1;
    const signal = combineSignals(callerSignal, shutdownSignal);
    if (!signal) {
      try {
        return await entry.result;
      } finally {
        entry.activeWaiters -= 1;
      }
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.activeWaiters -= 1;
      if (entry.pending && entry.activeWaiters === 0) {
        if (cache.get(key) === entry) cache.delete(key);
        entry.controller.abort();
      }
    };
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => {
        release();
        reject(abortError(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    entry.result.catch(() => {});
    try {
      return await Promise.race([entry.result, aborted]);
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!released) {
        released = true;
        entry.activeWaiters -= 1;
      }
    }
  }

  function sample(exchange, symbol, interval, at, signal) {
    if (shutdownSignal?.aborted) return Promise.reject(abortError(shutdownSignal));
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const key = [exchange, symbol, interval].join('/');
    const bucket = screenCutoff(exchange, interval, at);
    const cached = cache.get(key);
    if (cached?.bucket === bucket && (cached.pending || Date.now() < cached.until)) {
      return waitEntry(key, cached, signal);
    }

    const exchangeLanes = getExchangeLanes(exchange);
    const lane = exchangeLanes.nextLane++ % exchangeLanes.lanes.length;
    const entry = { bucket, pending: true, activeWaiters: 0, controller: new AbortController() };
    let ranLoad = false;
    entry.result = exchangeLanes.lanes[lane].then(async () => {
      if (shutdownSignal?.aborted || entry.controller.signal.aborted || entry.activeWaiters === 0) {
        if (cache.get(key) === entry) cache.delete(key);
        throw abortError(shutdownSignal?.aborted ? shutdownSignal : entry.controller.signal);
      }
      ranLoad = true;
      const taskSignal = combineSignals(shutdownSignal, entry.controller.signal);
      try {
        const { source, bars } = await loadCandles(exchange, symbol, interval, at - historyDays[interval] * 86400, at, { signal: taskSignal });
        return { source, ...screenValues(bars, bucket) };
      } catch (error) {
        if (isAbortError(error) || taskSignal.aborted || shutdownSignal?.aborted) {
          if (cache.get(key) === entry) cache.delete(key);
          throw error;
        }
        return { error: error.message || '시세 조회 실패' };
      }
    }).then(result => {
      if (entry.controller.signal.aborted || shutdownSignal?.aborted) {
        if (cache.get(key) === entry) cache.delete(key);
        throw abortError(shutdownSignal?.aborted ? shutdownSignal : entry.controller.signal);
      }
      entry.pending = false;
      entry.until = Date.now() + (result.error ? 15000 : 120000);
      return { ...result, checkedAt: Date.now() };
    });
    // Independent screens and tabs share a per-exchange request budget without cross-market stalls.
    const cooldown = () => delay(LANE_COOLDOWN_MS, undefined, shutdownSignal ? { signal: shutdownSignal } : undefined).catch(() => {});
    exchangeLanes.lanes[lane] = entry.result.then(cooldown, () => (ranLoad ? cooldown() : undefined));
    cache.set(key, entry);
    pruneCache();
    return waitEntry(key, entry, signal);
  }

  return async function screenPage({ group, interval = 'D', offset = '0', asOf }, { signal } = {}) {
    if (shutdownSignal?.aborted) throw abortError(shutdownSignal);
    if (signal?.aborted) throw abortError(signal);
    const now = Math.floor(Date.now() / 1000);
    const at = asOf == null ? now : Number(asOf);
    if (!['kr', 'us', 'crypto'].includes(group) || !Object.hasOwn(historyDays, interval))
      throw invalid('시장과 스크리너 봉 주기를 확인하세요.');
    if (!/^\d{1,2}$/.test(offset) || !Number.isSafeInteger(at) || at > now || at < now - 3 * 3600)
      throw invalid('조회 시각 또는 시작 위치를 확인하세요.');
    const readSignal = combineSignals(signal, shutdownSignal);
    const ranking = JSON.parse(await readFile(resolveRanksFile(), { encoding: 'utf8', ...(readSignal ? { signal: readSignal } : {}) }));
    const listed = ranking[group];
    const linked = listed.filter(row => markets[row.exchange]?.format.test(row.instrument)).slice(0, 100);
    const start = Number(offset);
    const items = await Promise.all(linked.slice(start, start + pageSize).map(async row => ({
      rank: row.rank, exchange: row.exchange, symbol: row.instrument, name: row.name,
      ...await sample(row.exchange, row.instrument, interval, at, signal),
    })));
    return {
      asOf: at, rankedAt: ranking.fetchedAt, total: linked.length, withinTop100: linked.filter(r => r.rank <= 100).length,
      next: start + items.length < linked.length ? start + items.length : null,
      items,
    };
  };
}
