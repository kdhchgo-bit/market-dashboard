import { candleEnd, candleStart, markets, timeframe } from './markets.js';

const DAY_SECONDS = 86400;
const KR_OFFSET_SECONDS = 9 * 3600;
const NY_OFFSET_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  timeZoneName: 'shortOffset',
});

const EXCHANGE_PREFIX_TO_MARKET = {
  CRYPTO: 'crypto',
  BINANCE: 'crypto',
  BINANCEUSDM: 'crypto',
  BINANCEFUTURES: 'crypto',
  SPOT: 'spot',
  BINANCESPOT: 'spot',
  UPBIT: 'upbit',
  KR: 'kr',
  KRX: 'kr',
  KOSPI: 'kr',
  KOSDAQ: 'kr',
  US: 'us',
  NASDAQ: 'us',
  NYSE: 'us',
  AMEX: 'us',
  ARCA: 'us',
  BATS: 'us',
};

function nyOffsetSecondsAt(utcSeconds) {
  const part = NY_OFFSET_FORMAT.formatToParts(utcSeconds * 1000).find(p => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const offsetHours = Number(part.slice(3));
  return Number.isFinite(offsetHours) ? offsetHours * 3600 : -5 * 3600;
}

export function exchangeTimezoneForMarket(market) {
  if (market === 'kr') return 'Asia/Seoul';
  if (market === 'us') return 'America/New_York';
  return 'Etc/UTC';
}

export function normalizeSymbolCore(sym) {
  const raw = String(sym ?? '').trim();
  if (!raw) return '';
  const noMod = raw.split(';')[0].trim();
  const colonIdx = noMod.lastIndexOf(':');
  return (colonIdx >= 0 ? noMod.slice(colonIdx + 1) : noMod).trim().toUpperCase();
}

export function parsePineSymbol(rawSymbol, currentSymbol, currentMarket) {
  const raw = String(rawSymbol ?? '').trim();
  const curCore = normalizeSymbolCore(currentSymbol);
  const curMarket = Object.hasOwn(markets, currentMarket) ? currentMarket : '';

  if (!raw) {
    return {
      raw: '',
      symbol: curCore,
      core: curCore,
      market: curMarket || null,
      prefix: '',
      modifier: null,
      isSameSymbol: true,
      unsupportedExchange: null,
    };
  }

  const [basePart, ...modParts] = raw.split(';');
  const rawModifier = modParts.length ? modParts.join(';').trim().toLowerCase() : null;
  const modifier = rawModifier && rawModifier !== 'standard' ? rawModifier : null;

  const trimmedBase = basePart.trim();
  const colonIdx = trimmedBase.lastIndexOf(':');
  const prefix = colonIdx >= 0 ? trimmedBase.slice(0, colonIdx).trim().toUpperCase() : '';
  const core = (colonIdx >= 0 ? trimmedBase.slice(colonIdx + 1) : trimmedBase).trim().toUpperCase();

  let resolvedMarket = null;
  let unsupportedExchange = null;

  if (prefix) {
    if (Object.hasOwn(EXCHANGE_PREFIX_TO_MARKET, prefix)) {
      resolvedMarket = EXCHANGE_PREFIX_TO_MARKET[prefix];
      if (prefix === 'BINANCE' && curMarket === 'spot') {
        resolvedMarket = 'spot';
      }
    } else {
      unsupportedExchange = prefix;
    }
  } else if (core) {
    if (curMarket && markets[curMarket]?.format?.test(core)) {
      resolvedMarket = curMarket;
    } else if (/^[A-Z0-9]+-[A-Z0-9]{1,30}$/.test(core)) {
      resolvedMarket = 'upbit';
    } else if (/^\d{6}(?:_(?:NX|AL))?$/.test(core)) {
      resolvedMarket = 'kr';
    } else if (/(?:USDT|USDC|BUSD|FDUSD)$/.test(core)) {
      resolvedMarket = curMarket === 'spot' ? 'spot' : 'crypto';
    } else if (/^[A-Z][A-Z0-9.\-$^+]{0,19}$/.test(core)) {
      resolvedMarket = 'us';
    }
  }

  const sameCore = Boolean(curCore) && core === curCore;
  const sameMarket = !prefix || !curMarket || resolvedMarket === curMarket ||
    (prefix === 'BINANCE' && (curMarket === 'crypto' || curMarket === 'spot'));
  const isSameSymbol = sameCore && sameMarket && !modifier && !unsupportedExchange;

  return {
    raw,
    symbol: core,
    core,
    market: resolvedMarket,
    prefix,
    modifier,
    isSameSymbol,
    unsupportedExchange,
  };
}

export function parsePineTimeframe(rawTf) {
  const raw = String(rawTf ?? '').trim();
  if (!raw) return null;

  // Seconds-based timeframes (e.g. "15S", "30S") are not supported by candle feeds.
  if (/^\d+[sS]$/.test(raw)) {
    return {
      raw,
      supported: false,
      reason: '초 단위 주기',
      intervalCode: null,
      frame: null,
      seconds: Number(raw.slice(0, -1)),
      months: 0,
      weekly: false,
      pinePeriod: raw.toUpperCase(),
    };
  }

  // Pure numeric string in Pine Script means minutes (e.g. "1", "15", "60", "240").
  if (/^[1-9]\d{0,3}$/.test(raw)) {
    const mins = Number(raw);
    let intervalCode;
    if (mins === 1440) {
      intervalCode = 'D';
    } else if (mins % 60 === 0 && mins / 60 <= 24) {
      intervalCode = `${mins / 60}h`;
    } else {
      intervalCode = `${mins}m`;
    }
    const frame = timeframe(intervalCode);
    if (!frame) return null;
    return {
      raw,
      supported: true,
      intervalCode,
      frame,
      seconds: frame.seconds,
      months: frame.months,
      weekly: frame.weekly,
      pinePeriod: mins === 1440 ? '1D' : String(mins),
    };
  }

  // Standard Pine / MarketDesk codes: "1D", "D", "W", "1W", "M", "1M", "15m", "1h", "4h", "1H", "4H", etc.
  const normalized = raw
    .replace(/^1([DWMQYdw])$/, (_, u) => u.toUpperCase())
    .replace(/^([1-9]\d{0,3})H$/, '$1h');
  const frame = timeframe(normalized) ?? timeframe(raw);
  if (!frame) return null;

  const intervalCode = timeframe(normalized) ? normalized : raw;
  const pinePeriod = frame.months
    ? `${frame.months}M`
    : frame.weekly
      ? `${frame.seconds / 604800}W`
      : frame.seconds >= DAY_SECONDS
        ? `${frame.seconds / DAY_SECONDS}D`
        : String(frame.seconds / 60);

  return {
    raw,
    supported: true,
    intervalCode,
    frame,
    seconds: frame.seconds,
    months: frame.months,
    weekly: frame.weekly,
    pinePeriod,
  };
}

export function exchangeBucketBoundsMs(targetFrame, bucketStartSec, market) {
  const bucketEndSec = candleEnd(targetFrame, bucketStartSec, market);
  if (targetFrame.seconds >= DAY_SECONDS) {
    if (market === 'kr') {
      return {
        openTime: (bucketStartSec - KR_OFFSET_SECONDS) * 1000,
        closeTime: (bucketEndSec - KR_OFFSET_SECONDS) * 1000,
      };
    }
    if (market === 'us') {
      const startOff = nyOffsetSecondsAt(bucketStartSec + 12 * 3600);
      const endOff = nyOffsetSecondsAt(bucketEndSec + 12 * 3600);
      return {
        openTime: (bucketStartSec - startOff) * 1000,
        closeTime: (bucketEndSec - endOff) * 1000,
      };
    }
  }
  return {
    openTime: bucketStartSec * 1000,
    closeTime: bucketEndSec * 1000,
  };
}

export function toPineSecurityBars(rawBars, targetFrame, market, { useUtcDailyLabels = false } = {}) {
  if (!Array.isArray(rawBars) || rawBars.length === 0 || !targetFrame) return [];
  const dailyLabel = targetFrame.seconds >= DAY_SECONDS && (market === 'kr' || market === 'us');
  const utcDailyBounds = Boolean(useUtcDailyLabels && targetFrame.seconds >= DAY_SECONDS);
  const out = [];
  for (const bar of rawBars) {
    if (!bar || !Number.isFinite(bar.time)) continue;
    const bucketStart = dailyLabel
      ? candleStart(targetFrame, bar.time, market, true)
      : bar.time;
    const { openTime, closeTime } = utcDailyBounds
      ? { openTime: bucketStart * 1000, closeTime: candleEnd(targetFrame, bucketStart, market) * 1000 }
      : exchangeBucketBoundsMs(targetFrame, bucketStart, market);
    out.push({
      ...bar,
      openTime,
      closeTime,
    });
  }
  return out;
}

export function synthesizeHigherTimeframeBars(chartBars, targetFrame, market, { useUtcDailyLabels = false } = {}) {
  if (!Array.isArray(chartBars) || chartBars.length === 0 || !targetFrame) {
    return { bars: [], firstBucketIncomplete: false, confirmedCount: 0 };
  }

  const utcDailyBounds = Boolean(useUtcDailyLabels && targetFrame.seconds >= DAY_SECONDS);
  const buckets = new Map();
  let lastChartBarEndMs = 0;

  for (const bar of chartBars) {
    if (!bar || !Number.isFinite(bar.time)) continue;
    const bucketStart = candleStart(targetFrame, bar.time, market, utcDailyBounds);
    const barEndMs = Number.isFinite(bar.closeTime) ? bar.closeTime : (bar.time + 1) * 1000;
    if (barEndMs > lastChartBarEndMs) lastChartBarEndMs = barEndMs;

    const existing = buckets.get(bucketStart);
    if (!existing) {
      const { openTime, closeTime } = utcDailyBounds
        ? { openTime: bucketStart * 1000, closeTime: candleEnd(targetFrame, bucketStart, market) * 1000 }
        : exchangeBucketBoundsMs(targetFrame, bucketStart, market);
      buckets.set(bucketStart, {
        time: bucketStart,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: Number.isFinite(bar.volume) ? bar.volume : 0,
        openTime,
        closeTime,
        firstSourceTime: bar.time,
      });
    } else {
      if (bar.high > existing.high) existing.high = bar.high;
      if (bar.low < existing.low) existing.low = bar.low;
      existing.close = bar.close;
      existing.volume += Number.isFinite(bar.volume) ? bar.volume : 0;
    }
  }

  const sorted = [...buckets.values()].sort((a, b) => a.openTime - b.openTime);
  if (!sorted.length) {
    return { bars: [], firstBucketIncomplete: false, confirmedCount: 0 };
  }

  // For UTC/24h markets and intraday timeframes, check if the first bar starts after bucket open.
  const first = sorted[0];
  const isStockDailyOrHigher = targetFrame.seconds >= DAY_SECONDS && (market === 'kr' || market === 'us');
  const firstBucketIncomplete = !isStockDailyOrHigher && first.firstSourceTime * 1000 > first.openTime;

  let confirmedCount = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const b = sorted[i];
    // A bucket is confirmed if a subsequent bucket exists OR the last chart bar reached its closeTime.
    if (i < sorted.length - 1 || lastChartBarEndMs >= b.closeTime) {
      confirmedCount += 1;
    }
  }

  const cleanBars = sorted.map(({ firstSourceTime, ...rest }) => rest);
  return { bars: cleanBars, firstBucketIncomplete, confirmedCount };
}

function lookupSuppliedSeries(securityData, parsedSym, parsedTf, rawTicker, rawTf) {
  if (!securityData || typeof securityData !== 'object') return null;
  const candidates = [];
  const intervalCode = parsedTf?.intervalCode;
  const pinePeriod = parsedTf?.pinePeriod;
  const core = parsedSym?.core;
  const mkt = parsedSym?.market;

  if (mkt && core && intervalCode) candidates.push(`${mkt}:${core}:${intervalCode}`);
  if (mkt && core && pinePeriod) candidates.push(`${mkt}:${core}:${pinePeriod}`);
  if (core && intervalCode) candidates.push(`${core}:${intervalCode}`);
  if (core && pinePeriod) candidates.push(`${core}:${pinePeriod}`);
  if (rawTicker && rawTf) candidates.push(`${String(rawTicker).trim().toUpperCase()}:${String(rawTf).trim()}`);
  if (core && rawTf) candidates.push(`${core}:${String(rawTf).trim()}`);

  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(securityData, key) && Array.isArray(securityData[key])) {
      return securityData[key];
    }
  }
  return null;
}

export function createSecurityProvider({
  bars,
  chartBarsPine,
  symbol,
  interval,
  market,
  period,
  securityData = null,
  requestRemoteBars = null,
  onWarning = null,
}) {
  const chartFrame = timeframe(interval);
  const chartCore = normalizeSymbolCore(symbol);
  const chartMarket = Object.hasOwn(markets, market) ? market : '';
  const chartTickerId = chartMarket ? `${chartMarket}:${chartCore}` : chartCore;
  const seriesCache = new Map();
  const warnedKeys = new Set();

  const emitWarning = (key, entry) => {
    if (warnedKeys.has(key)) return;
    warnedKeys.add(key);
    if (typeof onWarning === 'function') onWarning(entry);
  };

  return {
    tickerId: chartTickerId,
    async getMarketData(reqTicker, reqTf, limit, sDate, eDate) {
      const parsedSym = parsePineSymbol(reqTicker, symbol, market);
      const parsedTf = parsePineTimeframe(reqTf);
      const displaySym = parsedSym.raw || chartCore || String(reqTicker || '');
      const displayTf = String(reqTf ?? '').trim() || period;

      // 1. Same symbol & same timeframe -> return chart bars directly.
      const isSameTf = Boolean(
        parsedTf?.supported &&
        chartFrame &&
        parsedTf.seconds === chartFrame.seconds &&
        parsedTf.months === chartFrame.months &&
        parsedTf.weekly === chartFrame.weekly
      );
      if (parsedSym.isSameSymbol && isSameTf) {
        return chartBarsPine;
      }

      const cacheKey = `${parsedSym.market || ''}:${parsedSym.core}:${parsedSym.modifier || ''}:${parsedTf?.intervalCode || displayTf}`;
      if (seriesCache.has(cacheKey)) {
        return seriesCache.get(cacheKey);
      }

      // 2. Unsupported or invalid timeframe (e.g. seconds "15S" or unrecognized string).
      if (!parsedTf || !parsedTf.supported) {
        emitWarning(`tf:${cacheKey}`, {
          code: 'unsupported_security_timeframe',
          feature: `request.security(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `지원하지 않는 주기(${displaySym}, 주기 ${displayTf}${parsedTf?.reason ? ` - ${parsedTf.reason}` : ''})는 공급할 수 없어 na를 반환했습니다.`,
        });
        seriesCache.set(cacheKey, []);
        return [];
      }

      // 3. Unsupported exchange prefix or non-standard chart modifier.
      if (parsedSym.unsupportedExchange) {
        emitWarning(`ex:${cacheKey}`, {
          code: 'cross_symbol_security',
          feature: `request.security(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `지원하지 않는 거래소 종목(${displaySym}, 주기 ${displayTf})은 공급할 수 없어 na를 반환했습니다.`,
        });
        seriesCache.set(cacheKey, []);
        return [];
      }

      if (parsedSym.modifier) {
        emitWarning(`mod:${cacheKey}`, {
          code: 'unsupported_security_modifier',
          feature: `request.security(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `특수 차트 유형(${displaySym}, 주기 ${displayTf})은 공급할 수 없어 na를 반환했습니다.`,
        });
        seriesCache.set(cacheKey, []);
        return [];
      }

      const targetMarket = parsedSym.market || chartMarket || 'crypto';
      const useUtcDailyLabels = Boolean(chartFrame && chartFrame.seconds >= DAY_SECONDS);

      // 4. Pre-supplied securityData (e.g. from tests or main-thread preload).
      const supplied = lookupSuppliedSeries(securityData, parsedSym, parsedTf, reqTicker, reqTf);
      if (supplied) {
        const pineBars = toPineSecurityBars(supplied, parsedTf.frame, targetMarket, { useUtcDailyLabels });
        seriesCache.set(cacheKey, pineBars);
        return pineBars;
      }

      // 5. Same symbol + Higher Timeframe (HTF): synthesize from chart bars (or fetch if remote available and chart history is insufficient).
      const isHigherTf = Boolean(chartFrame && parsedTf.seconds > chartFrame.seconds);
      if (parsedSym.isSameSymbol && isHigherTf) {
        const synthesized = synthesizeHigherTimeframeBars(chartBarsPine, parsedTf.frame, targetMarket, { useUtcDailyLabels });

        // If remote fetch is available and chart history is too short (< 2 confirmed HTF bars) or first bucket is incomplete, try fetching real HTF bars.
        if (typeof requestRemoteBars === 'function' && (synthesized.confirmedCount < 2 || synthesized.firstBucketIncomplete)) {
          const fromSec = Number.isFinite(sDate)
            ? Math.floor(sDate / 1000)
            : (bars.length ? Math.max(0, bars[0].time - parsedTf.seconds * 10) : 0);
          const toSec = Number.isFinite(eDate)
            ? Math.ceil(eDate / 1000)
            : (bars.length ? Math.ceil((chartBarsPine.at(-1)?.closeTime ?? (bars.at(-1).time * 1000)) / 1000) : Math.floor(Date.now() / 1000));
          try {
            const remote = await requestRemoteBars({
              market: targetMarket,
              symbol: parsedSym.core,
              rawSymbol: displaySym,
              timeframe: displayTf,
              interval: parsedTf.intervalCode,
              from: fromSec,
              to: toSec,
            });
            if (Array.isArray(remote?.bars) && remote.bars.length > 0) {
              const pineBars = toPineSecurityBars(remote.bars, parsedTf.frame, targetMarket, { useUtcDailyLabels });
              seriesCache.set(cacheKey, pineBars);
              return pineBars;
            }
          } catch {
            // Fall back to synthesized HTF bars below.
          }
        }

        if (synthesized.confirmedCount === 0) {
          emitWarning(`htf_short:${cacheKey}`, {
            code: 'insufficient_htf_bars',
            feature: `request.security(${displaySym}, ${displayTf})`,
            symbol: displaySym,
            timeframe: displayTf,
            summary: `${displaySym} · ${displayTf}`,
            message: `상위 주기(${displaySym}, 주기 ${displayTf})의 확정 봉을 만들기에 불러온 차트 봉 구간이 부족해 na를 반환했습니다.`,
          });
        }
        seriesCache.set(cacheKey, synthesized.bars);
        return synthesized.bars;
      }

      // 6. Cross-symbol OR Lower Timeframe: try remote bar fetch if available.
      const isCrossSymbol = !parsedSym.isSameSymbol;
      const isLowerTf = Boolean(chartFrame && parsedTf.seconds < chartFrame.seconds);
      if (typeof requestRemoteBars === 'function' && parsedSym.core && Object.hasOwn(markets, targetMarket)) {
        const fromSec = Number.isFinite(sDate)
          ? Math.floor(sDate / 1000)
          : (bars.length ? bars[0].time : 0);
        const toSec = Number.isFinite(eDate)
          ? Math.ceil(eDate / 1000)
          : (bars.length ? Math.ceil((chartBarsPine.at(-1)?.closeTime ?? (bars.at(-1).time * 1000)) / 1000) : Math.floor(Date.now() / 1000));
        try {
          const remote = await requestRemoteBars({
            market: targetMarket,
            symbol: parsedSym.core,
            rawSymbol: displaySym,
            timeframe: displayTf,
            interval: parsedTf.intervalCode,
            from: fromSec,
            to: toSec,
          });
          if (Array.isArray(remote?.bars) && remote.bars.length > 0) {
            const pineBars = toPineSecurityBars(remote.bars, parsedTf.frame, targetMarket, { useUtcDailyLabels });
            seriesCache.set(cacheKey, pineBars);
            return pineBars;
          }
          const reason = remote?.error ? ` (${remote.error})` : '';
          emitWarning(`remote_fail:${cacheKey}`, {
            code: isCrossSymbol ? 'cross_symbol_security' : 'lower_tf_security',
            feature: isLowerTf && !isCrossSymbol
              ? `request.security_lower_tf(${displaySym}, ${displayTf})`
              : `request.security(${displaySym}, ${displayTf})`,
            symbol: displaySym,
            timeframe: displayTf,
            summary: `${displaySym} · ${displayTf}`,
            message: isCrossSymbol
              ? `다른 종목(${displaySym}, 주기 ${displayTf}) 데이터를 불러올 수 없어 na를 반환했습니다${reason}.`
              : `하위 타임프레임(${displaySym}, 주기 ${displayTf}) 데이터를 불러올 수 없어 빈 결과를 반환했습니다${reason}.`,
          });
          seriesCache.set(cacheKey, []);
          return [];
        } catch (err) {
          const reason = err?.message ? ` (${err.message})` : '';
          emitWarning(`remote_err:${cacheKey}`, {
            code: isCrossSymbol ? 'cross_symbol_security' : 'lower_tf_security',
            feature: isLowerTf && !isCrossSymbol
              ? `request.security_lower_tf(${displaySym}, ${displayTf})`
              : `request.security(${displaySym}, ${displayTf})`,
            symbol: displaySym,
            timeframe: displayTf,
            summary: `${displaySym} · ${displayTf}`,
            message: isCrossSymbol
              ? `다른 종목(${displaySym}, 주기 ${displayTf}) 데이터를 불러올 수 없어 na를 반환했습니다${reason}.`
              : `하위 타임프레임(${displaySym}, 주기 ${displayTf}) 데이터를 불러올 수 없어 빈 결과를 반환했습니다${reason}.`,
          });
          seriesCache.set(cacheKey, []);
          return [];
        }
      }

      // 7. Offline / unavailable fallback: NEVER return chart bars. Return [] (na) + Korean warning.
      if (isCrossSymbol) {
        emitWarning(`cross:${cacheKey}`, {
          code: 'cross_symbol_security',
          feature: `request.security(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `다른 종목(${displaySym}, 주기 ${displayTf}) 데이터를 공급할 수 없어 차트 값으로 대체하지 않고 na를 반환했습니다.`,
        });
      } else if (isLowerTf) {
        emitWarning(`ltf:${cacheKey}`, {
          code: 'lower_tf_security',
          feature: `request.security_lower_tf(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `하위 타임프레임(${displaySym}, 주기 ${displayTf}) 데이터를 공급할 수 없어 빈 결과를 반환했습니다.`,
        });
      } else {
        emitWarning(`unsup:${cacheKey}`, {
          code: 'unsupported_security_request',
          feature: `request.security(${displaySym}, ${displayTf})`,
          symbol: displaySym,
          timeframe: displayTf,
          summary: `${displaySym} · ${displayTf}`,
          message: `요청한 종목·주기(${displaySym}, 주기 ${displayTf}) 데이터를 공급할 수 없어 na를 반환했습니다.`,
        });
      }
      seriesCache.set(cacheKey, []);
      return [];
    },
    getSymbolInfo(reqTicker) {
      const parsed = parsePineSymbol(reqTicker, symbol, market);
      const mkt = parsed.market || chartMarket || '';
      const core = parsed.core || chartCore || '';
      return {
        ticker: core,
        tickerid: mkt ? `${mkt}:${core}` : core,
        prefix: mkt,
        timezone: exchangeTimezoneForMarket(mkt),
        pointvalue: 1,
      };
    },
  };
}
