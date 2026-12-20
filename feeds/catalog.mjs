import { unzipSync } from 'fflate';
import { markets } from '../src/markets.js';

export const binanceFutures = 'https://fapi.binance.com/fapi/v1';
export const binanceSpot = 'https://api.binance.com/api/v3';
export const upbit = 'https://api.upbit.com/v1';
let shutdownSignal;

export function setCatalogShutdownSignal(signal) {
  shutdownSignal = signal ?? undefined;
}

export function clearCatalogShutdownSignal(signal) {
  if (!signal || shutdownSignal === signal) shutdownSignal = undefined;
}

function abortError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  return new DOMException('The operation was aborted.', 'AbortError');
}

async function raceWithSignals(promise, callerSignal, engineSignal) {
  if (engineSignal?.aborted) throw abortError(engineSignal);
  if (callerSignal?.aborted) throw abortError(callerSignal);
  const signal = callerSignal && engineSignal && callerSignal !== engineSignal
    ? AbortSignal.any([callerSignal, engineSignal])
    : (callerSignal ?? engineSignal);
  if (!signal) return promise;
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  promise.catch(() => {});
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function parseRetryAfterHeaderMs(headers) {
  const raw = headers?.get?.('retry-after');
  if (!raw) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    return Number.isFinite(sec) && sec >= 0 ? sec * 1000 : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export async function request(url, options = {}) {
  const { signal, ...rest } = options ?? {};
  const timeoutSignal = AbortSignal.timeout(10000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetch(url, { ...rest, signal: combinedSignal });
  if (!response.ok) {
    const err = new Error(new URL(url).hostname + ' HTTP ' + response.status);
    err.status = response.status;
    const retryAfterMs = parseRetryAfterHeaderMs(response.headers);
    if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
    throw err;
  }
  return response;
}
export async function json(url, options) { return (await request(url, options)).json(); }

async function load(market, signal, { allowPartial = false, onPartial } = {}) {
  signal?.throwIfAborted();
  if (market === 'kr') {
    const decoder = new TextDecoder('euc-kr');
    const venues = ['kospi', 'kosdaq', 'konex'];
    const loadVenue = async venue => {
      const file = venue + '_code.mst';
      const res = await request('https://new.real.download.dws.co.kr/common/master/' + file + '.zip', { signal });
      const unzipped = unzipSync(new Uint8Array(await res.arrayBuffer()));
      if (!unzipped || !unzipped[file]) {
        throw new TypeError(file + ' 엔트리가 마스터 압축 파일에 없습니다.');
      }
      const bytes = Buffer.from(unzipped[file]);
      const rows = [];
      for (let start = 0; start < bytes.length;) {
        const next = bytes.indexOf(10, start);
        const line = bytes.subarray(start, next < 0 ? bytes.length : next);
        start = next < 0 ? bytes.length : next + 1;
        const raw = line.toString('ascii', 0, 9).trim();
        const symbol = /^Q[0-9A-Z]{6}$/.test(raw) ? raw.slice(1) : raw;
        if (line.length >= 61 && markets.kr.format.test(symbol)) {
          const group = line.toString('ascii', 61, 63);
          const type = group === 'EF' ? 'ETF' : group === 'EN' ? 'ETN' : undefined;
          rows.push({ symbol, isin: line.toString('ascii', 9, 21).trim(), type, name: decoder.decode(line.subarray(21, 61)).trim(), venue: venue.toUpperCase() });
        }
      }
      return rows;
    };
    if (!allowPartial) {
      return (await Promise.all(venues.map(loadVenue))).flat();
    }
    const settled = await Promise.allSettled(venues.map(loadVenue));
    const fulfilled = [];
    const failedVenues = [];
    const errors = [];
    for (let i = 0; i < settled.length; i++) {
      const item = settled[i];
      if (item.status === 'fulfilled') {
        fulfilled.push(...item.value);
      } else {
        failedVenues.push(venues[i].toUpperCase());
        errors.push(item.reason);
      }
    }
    if (!fulfilled.length) {
      if (errors.length) throw errors[0];
      return [];
    }
    if (failedVenues.length) {
      try {
        onPartial?.({
          market: 'kr',
          failedVenues,
          errors,
          message: `국내 주식 일부 시장(${failedVenues.join(', ')}) 마스터를 불러오지 못해 나머지 시장만 표시합니다.`,
        });
      } catch {}
    }
    return fulfilled;
  }
  if (market === 'us') {
    const res = await request('https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqtraded.txt', { signal });
    const venues = { Q: 'NASDAQ', N: 'NYSE', A: 'NYSE American', P: 'NYSE Arca', Z: 'Cboe BZX', V: 'IEX' };
    return (await res.text()).split(/\r?\n/).flatMap(line => {
      const [traded, symbol, name, venue, , etf, , test] = line.split('|');
      return traded === 'Y' && test === 'N' && markets.us.format.test(symbol)
        ? [{ symbol, name, venue: venues[venue] ?? venue, type: etf === 'Y' ? 'ETF' : '미국 증권' }] : [];
    });
  }
  if (market === 'upbit') {
    const rows = await json(upbit + '/market/all', { signal });
    if (!Array.isArray(rows)) throw new TypeError('업비트 종목 목록 응답 형식이 올바르지 않습니다.');
    return rows
      .filter(r => r && typeof r.market === 'string' && markets.upbit.format.test(r.market))
      .map(r => ({ symbol: r.market, name: (r.korean_name ?? '') + ' ' + (r.english_name ?? ''), englishName: r.english_name, venue: '업비트', quoteCurrency: r.market.split('-')[0] }));
  }
  const spot = market === 'spot';
  const result = await json((spot ? binanceSpot : binanceFutures) + '/exchangeInfo', { signal });
  if (!Array.isArray(result?.symbols)) {
    throw new TypeError(markets[market].name + ' 종목 목록 응답 형식이 올바르지 않습니다.');
  }
  return result.symbols.filter(s => s && s.status === 'TRADING' && (!spot || s.isSpotTradingAllowed !== false))
    .map(s => ({ symbol: s.symbol, name: s.baseAsset + ' / ' + s.quoteAsset, venue: markets[market].name, quoteCurrency: s.quoteAsset,
      tickSize: Number(s.filters?.find?.(f => f.filterType === 'PRICE_FILTER')?.tickSize),
      minContract: Number(s.filters?.find?.(f => f.filterType === 'LOT_SIZE')?.stepSize) }));
}

const cache = new Map();
export async function catalog(market, { signal, allowPartial = false, onPartial } = {}) {
  const activeShutdown = shutdownSignal;
  if (activeShutdown?.aborted) throw abortError(activeShutdown);
  if (signal?.aborted) throw abortError(signal);
  const entry = cache.get(market) ?? {};
  if (entry.until > Date.now()) return entry.rows;
  if (allowPartial && market === 'kr') {
    let hadPartial = false;
    const partialPromise = load(market, activeShutdown, {
      allowPartial: true,
      onPartial: info => {
        hadPartial = true;
        onPartial?.(info);
      },
    }).then(rows => {
      if (!rows.length) throw new Error(markets[market].name + ' 종목 목록이 비어 있습니다.');
      if (!hadPartial) {
        entry.rows = rows;
        entry.until = Date.now() + 3600000;
        cache.set(market, entry);
      }
      return rows;
    });
    return raceWithSignals(partialPromise, signal, activeShutdown);
  }
  if (!entry.pending) {
    const pending = entry.pending = load(market, activeShutdown).then(rows => {
      if (!rows.length) throw new Error(markets[market].name + ' 종목 목록이 비어 있습니다.');
      entry.rows = rows;
      entry.until = Date.now() + 3600000;
      return rows;
    }).catch(error => {
      if (!entry.rows || activeShutdown?.aborted || error?.name === 'AbortError') throw error;
      entry.until = Date.now() + 60000;
      return entry.rows;
    }).finally(() => {
      clearPending();
      activeShutdown?.removeEventListener('abort', clearPending);
    });
    // 중단된 로드가 pending으로 남아 다음 호출이 같은 AbortError를 재사용하지 않게 즉시 비운다.
    const clearPending = () => { if (entry.pending === pending) delete entry.pending; };
    activeShutdown?.addEventListener('abort', clearPending, { once: true });
    cache.set(market, entry);
  }
  return raceWithSignals(entry.pending, signal, activeShutdown);
}

const compactQuery = value => value.replace(/[\s/_-]+/g, '');
const scopeMap = Object.assign(Object.create(null), {
  KR: ['kr'],
  KRX: ['kr'],
  KOSPI: ['kr'],
  KOSDAQ: ['kr'],
  KONEX: ['kr'],
  US: ['us'],
  AMEX: ['us'],
  UPBIT: ['upbit'],
  BINANCE: ['crypto', 'spot'],
  CRYPTO: ['crypto'],
  FUTURES: ['crypto'],
  SPOT: ['spot'],
  NASDAQ: ['us'],
  NYSE: ['us'],
});
const venueMatchers = Object.assign(Object.create(null), {
  NYSE: venue => venue.startsWith('NYSE'),
  NASDAQ: venue => venue.startsWith('NASDAQ'),
  AMEX: venue => venue === 'NYSE American' || venue === 'NYSE Arca' || venue.startsWith('AMEX'),
  KOSPI: venue => venue.startsWith('KOSPI'),
  KOSDAQ: venue => venue.startsWith('KOSDAQ'),
  KONEX: venue => venue.startsWith('KONEX'),
});

function rankMatch(symbol, upperName, q, compactQ) {
  if (symbol === q) return 0;
  if (upperName === q) return 1;
  if (symbol.startsWith(q)) return 2;
  if (compactQ && compactQ !== q && compactQuery(symbol) === compactQ) return 2;
  if (q && (upperName.startsWith(q + ' ') || upperName.endsWith(' ' + q))) return 3;
  if (q && upperName.startsWith(q)) return 4;
  return 5;
}

export async function searchSymbols(market, query, { signal, allowPartial = false, onPartial, venueFilter } = {}) {
  if (signal?.aborted) throw abortError(signal);
  const q = String(query ?? '').trim().toUpperCase();
  const compactQ = compactQuery(q);
  const rows = await catalog(market, { signal, allowPartial, onPartial });
  const score = r => rankMatch(r.symbol, r.name.toUpperCase(), q, compactQ);
  return rows.filter(r => {
    if (venueFilter && !venueFilter(r.venue ?? '')) return false;
    const upperName = r.name.toUpperCase();
    if (r.symbol.includes(q) || upperName.includes(q)) return true;
    if (compactQ && compactQ !== q) {
      return compactQuery(r.symbol).includes(compactQ) || compactQuery(upperName).includes(compactQ);
    }
    return false;
  })
    .sort((a, b) => score(a) - score(b) || a.symbol.localeCompare(b.symbol))
    .slice(0, 40).map(r => ({ symbol: r.symbol, exchange: market, name: r.name + ' · ' + r.venue, assetClass: r.type ?? r.venue,
      quoteCurrency: r.quoteCurrency ?? ({ kr: 'KRW', us: 'USD' })[market], tickSize: r.tickSize, minContract: r.minContract }));
}

export async function searchAll(preferred, query, { signal, allowPartial = false, onPartial } = {}) {
  signal?.throwIfAborted();
  const raw = String(query ?? '').trim();
  const colon = raw.indexOf(':');
  const prefix = colon >= 0 ? raw.slice(0, colon).trim() : '';
  const tail = colon >= 0 ? raw.slice(colon + 1) : undefined;
  const scopeKey = prefix.toUpperCase();
  const scope = tail !== undefined && Object.hasOwn(scopeMap, scopeKey) ? scopeMap[scopeKey] : undefined;
  const venueFilter = scope && Object.hasOwn(venueMatchers, scopeKey) ? venueMatchers[scopeKey] : undefined;
  const q = (scope ? tail : raw).trim().toUpperCase();
  const compactQ = compactQuery(q);
  const keys = scope ?? (q ? Object.keys(markets) : [preferred]);
  const results = await Promise.allSettled(keys.map(k => searchSymbols(k, q, { signal, allowPartial, onPartial, venueFilter })));
  signal?.throwIfAborted();
  if (results.every(r => r.status === 'rejected')) throw results[0].reason;
  const score = r => rankMatch(r.symbol, r.name.split(' · ')[0].toUpperCase(), q, compactQ);
  return results.flatMap(r => r.status === 'fulfilled' ? r.value : [])
    .sort((a,b) => score(a)-score(b) || Number(b.exchange === preferred)-Number(a.exchange === preferred)).slice(0,60);
}
