// Lower-timeframe klines used only for the "estimated (tick rule)" footprint of bars whose real trades
// have not arrived yet. Nothing here is written to the tick cache, journal or alert engine.

const SOURCES = Object.freeze({
  crypto: { url: 'https://fapi.binance.com/fapi/v1/klines', pageLimit: 1500, steps: [60] },
  spot: { url: 'https://data-api.binance.vision/api/v3/klines', pageLimit: 1000, steps: [60, 1] },
});

/** Maximum sub-bars returned by one call, per sub-bar length in seconds. */
export const FOOTPRINT_KLINE_MAX_ROWS = Object.freeze({ 60: 6000, 1: 18000 });

export function footprintKlineWeight(market, limit) {
  if (market === 'spot') return 2;
  if (limit < 100) return 1;
  if (limit < 500) return 2;
  if (limit <= 1000) return 5;
  return 10;
}

export function createFootprintKlineSource({ rateLimiter, fetchImpl, nowMs = () => Date.now() } = {}) {
  const blockedUntil = new Map();

  async function fetchKlines({ market, symbol, from, to, step = 60, signal } = {}) {
    const source = SOURCES[market];
    if (!source) return { supported: false, step: 60, from: null, to: null, rows: [] };
    const sub = source.steps.includes(Number(step)) ? Number(step) : 60;
    const now = nowMs();
    const nowSec = Math.floor(now / 1000);
    const toSec = Math.min(Math.ceil(Number(to)), nowSec + 1);
    let fromSec = Math.max(0, Math.floor(Number(from) / sub) * sub);
    if (!Number.isFinite(fromSec) || !Number.isFinite(toSec) || toSec <= fromSec) {
      return { supported: true, step: sub, from: null, to: null, rows: [] };
    }
    // Over the cap, keep the newest part.
    const maxRows = FOOTPRINT_KLINE_MAX_ROWS[sub];
    fromSec = Math.max(fromSec, Math.floor((toSec - 1) / sub) * sub - (maxRows - 1) * sub);
    if (now < (blockedUntil.get(market) ?? 0)) throw new Error('Binance klines 속도 제한 대기 중');

    const rows = [];
    let cursor = fromSec;
    while (cursor < toSec) {
      const limit = Math.min(source.pageLimit, Math.ceil((toSec - cursor) / sub));
      await rateLimiter?.acquirePriority?.(footprintKlineWeight(market, limit), signal);
      const params = new URLSearchParams({
        symbol,
        interval: sub === 1 ? '1s' : '1m',
        startTime: String(cursor * 1000),
        endTime: String(toSec * 1000 - 1),
        limit: String(limit),
      });
      const response = await (fetchImpl ?? globalThis.fetch)(`${source.url}?${params}`, {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      });
      // Spot has its own weight pool; only futures headers describe the limiter shared with aggTrades.
      if (market === 'crypto') rateLimiter?.updateServerWeight?.(response.headers);
      if (response.status === 429 || response.status === 418) {
        const retry = Number(response.headers?.get?.('retry-after'));
        blockedUntil.set(market, nowMs() + (retry > 0 ? retry * 1000 : 60_000));
        throw new Error(`Binance klines HTTP ${response.status}`);
      }
      if (!response.ok) throw new Error(`Binance klines HTTP ${response.status}`);
      const page = await response.json();
      if (!Array.isArray(page)) throw new Error('Binance klines 응답 형식이 올바르지 않습니다.');
      if (!page.length) break;
      let last = cursor;
      for (const k of page) {
        const t = Math.floor(Number(k?.[0]) / 1000);
        const open = Number(k?.[1]);
        const high = Number(k?.[2]);
        const low = Number(k?.[3]);
        const close = Number(k?.[4]);
        const volume = Number(k?.[5]);
        if (!Number.isFinite(t) || t < cursor || t >= toSec) continue;
        if (!(open > 0 && high > 0 && low > 0 && close > 0 && volume >= 0)) continue;
        const rawTakerBuy = k?.[9];
        const takerBuy = rawTakerBuy !== undefined && rawTakerBuy !== null && rawTakerBuy !== ''
          ? Number(rawTakerBuy)
          : NaN;
        if (Number.isFinite(takerBuy) && takerBuy >= 0) {
          rows.push([t, open, high, low, close, volume, Math.min(volume, takerBuy)]);
        } else {
          rows.push([t, open, high, low, close, volume]);
        }
        last = t + sub;
      }
      if (page.length < limit || last <= cursor) break;
      cursor = last;
    }
    return { supported: true, step: sub, from: fromSec, to: toSec, fetchedAt: nowSec, rows };
  }

  return { fetchKlines };
}
