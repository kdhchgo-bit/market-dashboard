import { binanceFutures, binanceSpot, catalog, json, upbit } from './catalog.mjs';
import { candleStart, intervals, markets, tradingDay } from '../src/markets.js';

const naver = 'https://api.stock.naver.com/chart/';
const easternDateTime = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'medium' });
const stamp = (seconds, offset = 0) => new Date((seconds + offset) * 1000).toISOString().slice(0, 19).replace(/[-T:]/g, '');
const koreanTime = s => Date.parse(s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8)
  + 'T' + (s.slice(8, 10) || '00') + ':' + (s.slice(10, 12) || '00') + ':00+09:00') / 1000;

function hasPositiveOhlc(open, high, low, close) {
  return [open, high, low, close].every(v => Number.isFinite(v) && v > 0);
}

export function aggregate(bars, seconds, startOf = time => Math.floor(time / seconds) * seconds) {
  const out = [];
  for (const bar of bars) {
    const time = startOf(bar.time);
    const previous = out.at(-1);
    if (previous?.time === time) {
      previous.high = Math.max(previous.high, bar.high);
      previous.low = Math.min(previous.low, bar.low);
      previous.close = bar.close;
      previous.volume = previous.volume == null || bar.volume == null ? undefined : previous.volume + bar.volume;
      if (Number.isFinite(bar.oi)) previous.oi = bar.oi;
    } else out.push({ ...bar, time });
  }
  return out;
}

export function resample(bars, frame, market, from, to) {
  return aggregate(bars, frame.seconds, time => candleStart(frame, time, market, frame.seconds >= 86400))
    .filter(bar => bar.time >= from && bar.time <= to);
}

async function yahoo(symbol, interval, from, to, market, { signal } = {}) {
  const period = { D: '1d', '1h': '30m' }[interval] ?? interval;
  const params = new URLSearchParams({ interval: period, period1: from, period2: to + 1, includePrePost: 'true' });
  const body = await json('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?' + params, { signal });
  const result = body.chart?.result?.[0];
  if (!result) throw new Error(body.chart?.error?.description ?? 'Yahoo Finance 종목 조회 실패');
  const q = result.indicators?.quote?.[0];
  if (!q) return [];
  const bars = (result.timestamp ?? []).flatMap((time, i) => {
    if (!hasPositiveOhlc(q.open[i], q.high[i], q.low[i], q.close[i])) return [];
    if (interval !== 'D' && time % (interval === '1h' ? 1800 : intervals[interval]) !== 0) return [];
    return [{ time: interval === 'D' ? tradingDay(time, market) : time,
      open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume?.[i] ?? undefined }];
  });
  return interval === '1h' ? aggregate(bars, 3600) : bars;
}

async function naverKorea(symbol, interval, from, to, { signal } = {}) {
  const daily = interval === 'D';
  const params = new URLSearchParams({ startDateTime: stamp(from, 32400).slice(0,12), endDateTime: stamp(to, 32400).slice(0,12) });
  const rows = await json(naver + 'domestic/item/' + symbol + (daily ? '/day?' : '/minute?') + params, { signal });
  if (!Array.isArray(rows)) throw new Error('Npay 증권 응답 형식이 올바르지 않습니다.');
  const bars = rows.flatMap(r => {
    const rawStamp = r?.localDateTime ?? r?.localDate;
    if (typeof rawStamp !== 'string' || rawStamp.length < 8) return [];
    const time = koreanTime(rawStamp);
    const close = r.currentPrice ?? r.closePrice;
    if (!Number.isFinite(time) || !hasPositiveOhlc(r.openPrice, r.highPrice, r.lowPrice, close) || !Number.isFinite(r.accumulatedTradingVolume)) return [];
    return [{ time, open: r.openPrice, high: r.highPrice, low: r.lowPrice, close, volume: r.accumulatedTradingVolume }];
  });
  return daily ? bars.map(b => ({ ...b, time: tradingDay(b.time, 'kr') })) : aggregate(bars, intervals[interval]);
}

async function naverUS(symbol, interval, from, to, { signal } = {}) {
  const search = await json('https://ac.stock.naver.com/ac?' + new URLSearchParams({ q: symbol, target: 'stock' }), { signal });
  const items = Array.isArray(search?.items) ? search.items : [];
  const hit = items.find(r => r?.nationCode === 'USA' && String(r?.code ?? '').toUpperCase() === symbol);
  if (!hit?.reutersCode) throw new Error('Npay 증권에서 미국 종목을 찾지 못했습니다.');
  const ticker = encodeURIComponent(hit.reutersCode);
  if (interval === 'D') {
    const params = new URLSearchParams({ startDateTime: stamp(from).slice(0,12), endDateTime: stamp(to).slice(0,12) });
    const rows = await json(naver + 'foreign/item/' + ticker + '/day?' + params, { signal });
    if (!Array.isArray(rows)) throw new Error('Npay 증권 미국 일봉 응답 형식이 올바르지 않습니다.');
    return rows.flatMap(r => {
      if (typeof r?.localDate !== 'string' || r.localDate.length < 8) return [];
      const time = Date.UTC(+r.localDate.slice(0,4), +r.localDate.slice(4,6)-1, +r.localDate.slice(6,8)) / 1000;
      if (!Number.isFinite(time) || !hasPositiveOhlc(r.openPrice, r.highPrice, r.lowPrice, r.closePrice) || !Number.isFinite(r.accumulatedTradingVolume)) return [];
      return [{ time, open: r.openPrice, high: r.highPrice, low: r.lowPrice, close: r.closePrice, volume: r.accumulatedTradingVolume }];
    });
  }
  const minutes = interval === '15m' ? 5 : interval === '1h' ? 30 : intervals[interval] / 60;
  const endpoint = naver + 'foreign/ITEM/' + encodeURIComponent(hit.typeCode) + '/' + ticker + '/interval/' + minutes;
  // The public chart paginates using at most 390 source intervals per request.
  const span = minutes * 60 * 390;
  const bars = new Map();
  for (let end = to; end >= Math.max(from, to - 32 * span) && bars.size < 1000;) {
    signal?.throwIfAborted();
    const start = Math.max(from, end - span);
    const params = new URLSearchParams({ startDateTime: stamp(start), endDateTime: stamp(end) });
    const data = await json(endpoint + '?' + params, { signal });
    if (!Array.isArray(data?.candleList)) throw new TypeError('Npay 증권 미국 분봉 응답 형식이 올바르지 않습니다.');
    for (const r of data.candleList) {
      const time = Date.parse(r?.tradeAt) / 1000;
      if (!Number.isFinite(time) || !hasPositiveOhlc(r?.openPrice, r?.highPrice, r?.lowPrice, r?.closePrice)) continue;
      bars.set(time, { time, open: r.openPrice, high: r.highPrice, low: r.lowPrice, close: r.closePrice, volume: Number.isFinite(r.tradingVolume) ? r.tradingVolume : undefined });
    }
    end = start - 1;
  }
  return aggregate([...bars.values()].sort((a,b) => a.time - b.time), intervals[interval]);
}

export async function stockBars(market, symbol, interval, from, to, { signal } = {}) {
  signal?.throwIfAborted();
  const domestic = market === 'kr';
  if (domestic && symbol.includes('_')) throw new Error('공개 시세는 기본 종목 코드로 조회하세요. 거래소 접미사는 키움 연결에서 지원합니다.');
  const sources = domestic ? ['Npay 증권', 'Yahoo Finance'] : ['Yahoo Finance', 'Npay 증권'];
  let empty, failure;
  for (const source of sources) {
    signal?.throwIfAborted();
    try {
      const bars = source === 'Npay 증권'
        ? await (domestic ? naverKorea : naverUS)(symbol, interval, from, to, { signal })
        : await yahoo(domestic ? await yahooKoreaSymbol(symbol, { signal }) : symbol.replaceAll('.', '-'), interval, from, to, market, { signal });
      if (bars.length) return { bars, source };
      empty ??= { bars, source };
    } catch (error) {
      if (signal?.aborted) throw error;
      failure ??= error;
    }
  }
  if (empty) return empty;
  throw failure;
}

async function yahooKoreaSymbol(symbol, { signal } = {}) {
  const instrument = (await catalog('kr', { signal })).find(r => r.symbol === symbol);
  if (!instrument || instrument.venue === 'KONEX') throw new Error('Yahoo Finance 종목 코드를 확인할 수 없습니다.');
  return symbol + (instrument.venue === 'KOSDAQ' ? '.KQ' : '.KS');
}

async function cryptoPage(market, symbol, interval, from, to, { signal } = {}) {
  const sec = intervals[interval];
  if (market === 'upbit') {
    const endpoint = interval === 'D' ? 'days' : 'minutes/' + sec / 60;
    const params = new URLSearchParams({ market: symbol, count: '200', to: new Date((to + 1) * 1000).toISOString() });
    const rows = await json(upbit + '/candles/' + endpoint + '?' + params, { signal });
    if (!Array.isArray(rows)) throw new Error(rows?.error?.message || '업비트 캔들 응답 형식이 올바르지 않습니다.');
    return [...rows].reverse().flatMap(r => {
      const time = Date.parse((r?.candle_date_time_utc ?? '') + 'Z') / 1000;
      if (!Number.isFinite(time) || time < from) return [];
      return [{ time, open: r.opening_price, high: r.high_price, low: r.low_price, close: r.trade_price, volume: r.candle_acc_trade_volume }];
    });
  }
  const limit = Math.min(1000, Math.ceil((to - from) / sec) + 1);
  const params = new URLSearchParams({ symbol, interval: interval === 'D' ? '1d' : interval, limit, endTime: to * 1000 });
  const rows = await json((market === 'spot' ? binanceSpot : binanceFutures) + '/klines?' + params, { signal });
  if (!Array.isArray(rows)) throw new Error(rows?.msg || '바이낸스 캔들 응답 형식이 올바르지 않습니다.');
  return rows.filter(row => Array.isArray(row) && row[0] >= from * 1000).map(([t,o,h,l,c,v]) => ({ time: t / 1000, open: +o, high: +h, low: +l, close: +c, volume: +v }));
}


const BINANCE_OI_PERIODS = new Set(['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d']);
const BINANCE_OI_CACHE_TTL_MS = 30000;
const BINANCE_OI_CACHE_MAX = 64;
const BINANCE_OI_MAX_LOOKBACK_MS = 29 * 86400 * 1000;
const BINANCE_OI_PERIOD_SECONDS = Object.freeze({
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14400,
  '6h': 21600,
  '12h': 43200,
  '1d': 86400,
});
const openInterestCache = new Map();

export function resolveBinanceOpenInterestPeriod(interval) {
  const period = interval === 'D' ? '1d' : interval;
  return BINANCE_OI_PERIODS.has(period) ? period : null;
}

export function mergeOpenInterestIntoBars(bars, oiRows, periodSec) {
  if (!Array.isArray(bars) || !bars.length || !Array.isArray(oiRows) || !oiRows.length) {
    return bars;
  }
  const byTime = new Map();
  for (const row of oiRows) {
    const tsMs = Number(row?.timestamp);
    const oi = Number(row?.sumOpenInterest);
    if (!Number.isFinite(tsMs) || !Number.isFinite(oi) || oi < 0) continue;
    const sec = Math.floor(tsMs / 1000);
    const aligned = periodSec > 0 ? Math.floor(sec / periodSec) * periodSec : sec;
    const prev = byTime.get(aligned);
    if (!prev || tsMs >= prev.tsMs) {
      byTime.set(aligned, { tsMs, oi });
    }
  }
  if (!byTime.size) return bars;
  for (const bar of bars) {
    const entry = byTime.get(bar.time);
    if (entry && Number.isFinite(entry.oi)) {
      bar.oi = entry.oi;
    }
  }
  return bars;
}

export async function binanceFuturesOpenInterest(symbol, interval, from, to, { signal, fetchJson = json } = {}) {
  const period = resolveBinanceOpenInterestPeriod(interval);
  if (!period) return [];
  const nowMs = Date.now();
  const minStartMs = nowMs - BINANCE_OI_MAX_LOOKBACK_MS;
  const endMs = Math.min(nowMs, Math.max(0, Math.floor(to * 1000)));
  const startMs = Math.max(minStartMs, Math.floor(from * 1000));
  if (endMs <= minStartMs || endMs < startMs) return [];

  const cacheKey = `${symbol}:${period}:${Math.floor(startMs / 60000)}:${Math.floor(endMs / 60000)}`;
  const cached = openInterestCache.get(cacheKey);
  if (cached && nowMs - cached.at < BINANCE_OI_CACHE_TTL_MS) {
    return cached.rows;
  }

  const periodSec = intervals[interval] ?? BINANCE_OI_PERIOD_SECONDS[period] ?? 0;
  const periodMs = periodSec > 0 ? periodSec * 1000 : 300_000;
  const pageLimit = 500;
  const maxPages = 8;
  const baseOrigin = new URL(binanceFutures).origin;
  const byTimestamp = new Map();
  let cursorEndMs = endMs;
  for (let page = 0; page < maxPages && cursorEndMs >= startMs; page++) {
    signal?.throwIfAborted();
    const pageStartMs = Math.max(startMs, cursorEndMs - (pageLimit - 1) * periodMs);
    const params = new URLSearchParams({
      symbol,
      period,
      limit: String(pageLimit),
      startTime: String(pageStartMs),
      endTime: String(cursorEndMs),
    });
    const batch = await fetchJson(baseOrigin + '/futures/data/openInterestHist?' + params, { signal });
    if (!Array.isArray(batch) || batch.length === 0) break;
    let earliestMs = Infinity;
    for (const row of batch) {
      const ts = Number(row?.timestamp);
      if (!Number.isFinite(ts)) continue;
      byTimestamp.set(ts, row);
      if (ts < earliestMs) earliestMs = ts;
    }
    if (pageStartMs <= startMs) break;
    if (!Number.isFinite(earliestMs)) break;
    const nextEndMs = Math.min(pageStartMs - 1, earliestMs - 1);
    if (nextEndMs >= cursorEndMs) break;
    cursorEndMs = nextEndMs;
  }
  const rows = [...byTimestamp.values()].sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

  if (openInterestCache.size >= BINANCE_OI_CACHE_MAX) {
    const oldestKey = openInterestCache.keys().next().value;
    if (oldestKey !== undefined) openInterestCache.delete(oldestKey);
  }
  openInterestCache.set(cacheKey, { at: nowMs, rows });
  return rows;
}

export async function cryptoBars(market, symbol, interval, from, to, frame, { signal } = {}) {
  const pages = [];
  const maxRows = market === 'upbit' ? 200 : 1000;
  let end = to;
  for (let i = 0; i < 8; i++) {
    signal?.throwIfAborted();
    const page = await cryptoPage(market, symbol, interval, from, end, { signal });
    if (!page.length || page[0].time > end) break;
    pages.unshift(page);
    if (!frame || page.length < maxRows || page[0].time <= from || frame.seconds === intervals[interval]) break;
    end = page[0].time - 1;
  }
  const bars = pages.flat();
  // A pagination cap can leave half of the oldest custom candle in the response.
  let out = bars;
  if (pages.length === 8 && bars.length > 0 && bars[0].time > from) {
    const first = candleStart(frame, bars[0].time, market);
    if (first < bars[0].time) out = bars.filter(b => candleStart(frame, b.time, market) !== first);
  }
  const oiPeriod = resolveBinanceOpenInterestPeriod(interval);
  if (market === 'crypto' && out.length > 0 && oiPeriod) {
    try {
      const oiPeriodSec = intervals[interval] ?? BINANCE_OI_PERIOD_SECONDS[oiPeriod] ?? 0;
      const oiTo = out[out.length - 1].time + Math.max(0, oiPeriodSec - 1);
      const oiRows = await binanceFuturesOpenInterest(symbol, interval, out[0].time, oiTo, { signal });
      mergeOpenInterestIntoBars(out, oiRows, oiPeriodSec);
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      // Non-fatal: keep OHLCV candles if OI history is unavailable or geo-restricted.
    }
  }
  return out;
}

function bookResult(bids, asks, source, emptyLabel) {
  const result = { bids, asks, source };
  if (!bids.length && !asks.length) {
    Object.defineProperty(result, 'message', {
      value: emptyLabel + ' 호가 데이터가 비어 있습니다.',
      enumerable: false,
      configurable: true,
    });
  }
  return result;
}

export async function publicBook(market, symbol, { signal } = {}) {
  signal?.throwIfAborted();
  if (market === 'us') {
    const page = await json('https://cdn-api.cboe.com/api/global/book/edgx/' + encodeURIComponent(symbol), { signal });
    if (!page || typeof page !== 'object') throw new TypeError('Cboe EDGX 호가 응답 형식이 올바르지 않습니다.');
    const book = page.data;
    const source = 'Cboe EDGX';
    // The public CDN can serve an old book with a fresh HTTP Date. Trust the venue timestamp.
    const stamp = book?.timestamp;
    const localNow = easternDateTime.format(new Date());
    const utc = s => Date.parse(s.replace(' ', 'T') + 'Z');
    const age = stamp && utc(localNow) - utc(stamp);
    if (!page.success || book?.symbol !== symbol || !Number.isFinite(age) || age < 0 || age >= 180000) {
      return { bids: [], asks: [], source, message: 'Cboe EDGX 최신 호가 없음' + (stamp ? ' · 소스 시각 ' + stamp + ' ET' : ''), retryMs: 60000 };
    }
    const levels = (rows, sign) => (rows ?? []).map(([v,p]) => [+p,+v]).filter(([p,v]) => p > 0 && v > 0).sort((a,b) => sign * (a[0]-b[0]));
    return { bids: levels(book.bids, -1), asks: levels(book.asks, 1), source, retryMs: 10000 };
  }
  if (market === 'kr') {
    if (symbol.includes('_')) throw new Error('공개 호가는 기본 종목 코드로 조회하세요.');
    const raw = await json('https://stock.naver.com/api/stockSecurity/items/v2/domestic/' + symbol + '/order-book?depth=10', { signal });
    if (!raw || typeof raw !== 'object') throw new TypeError('Npay 증권 호가 응답 형식이 올바르지 않습니다.');
    const levels = (rows, sign) => (Array.isArray(rows) ? rows : []).map(r => [+r?.price, +r?.volume]).filter(([p,v]) => Number.isFinite(p) && p > 0 && Number.isFinite(v) && v > 0).sort((a,b) => sign * (a[0]-b[0]));
    return {
      bids: levels(raw.bidLevels, -1),
      asks: levels(raw.askLevels, 1),
      source: 'Npay 증권 · 10호가 스냅샷',
    };
  }
  if (market === 'upbit') {
    const rows = await json(upbit + '/orderbook?' + new URLSearchParams({ markets: symbol }), { signal });
    if (!Array.isArray(rows) || !rows.length || !rows[0] || typeof rows[0] !== 'object') {
      throw new TypeError('업비트 호가 응답 형식이 올바르지 않습니다.');
    }
    const units = rows[0].orderbook_units;
    if (!Array.isArray(units)) throw new TypeError('업비트 호가 응답 형식이 올바르지 않습니다.');
    return bookResult(
      units.map(r => [r.bid_price, r.bid_size]),
      units.map(r => [r.ask_price, r.ask_size]),
      '업비트 호가',
      '업비트',
    );
  }
  const raw = await json((market === 'spot' ? binanceSpot : binanceFutures) + '/depth?' + new URLSearchParams({ symbol, limit: 100 }), { signal });
  if (!raw || typeof raw !== 'object' || (!Array.isArray(raw.bids) && !Array.isArray(raw.asks))) {
    throw new TypeError(raw?.msg || markets[market].name + ' 호가 응답 형식이 올바르지 않습니다.');
  }
  return bookResult(
    Array.isArray(raw.bids) ? raw.bids : [],
    Array.isArray(raw.asks) ? raw.asks : [],
    markets[market].name + ' · 100호가',
    markets[market].name,
  );
}
