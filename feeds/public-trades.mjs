import { binanceFutures, binanceSpot, catalog, json, request, upbit } from './catalog.mjs';

const validMarkets = new Set(['kr', 'us', 'upbit', 'spot', 'crypto']);

function safeBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) {
    try { return BigInt(value); } catch { return null; }
  }
  return null;
}

export function parseUpbit(text) {
  const safeText = typeof text === 'string'
    ? text.replace(/("sequential_id"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"')
    : text;
  return JSON.parse(safeText, (key, value, context) => key === 'sequential_id' && typeof value === 'number' ? (context?.source ?? String(value)) : value);
}

const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23', minute: '2-digit' });
const offset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });
const number = raw => Number(String(raw).replace(/[$,]/g, ''));

export function nasdaqTrades(data, extended) {
  const updated = (extended ? data?.lastUpdateInfo : data?.message) ?? [];
  const date = Array.isArray(updated) && updated.join(' ').match(/updated\s+(\w{3,9} \d{1,2}, \d{4})/i)?.[1];
  if (!date) return [];
  const noon = new Date(date + ' 12:00:00 GMT');
  if (!Number.isFinite(noon.getTime())) return [];
  const zone = offset.formatToParts(noon).find(p => p.type === 'timeZoneName')?.value;
  const midnight = Date.parse(date + ' 00:00:00 GMT') / 1000 - Number(zone?.replace('GMT', '')) * 3600;
  if (!Number.isFinite(midnight)) return [];
  const rows = extended ? data?.tradeDetailTable?.rows : data?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.slice().reverse().flatMap(r => {
    if (!r || typeof r !== 'object') return [];
    const hms = /^(\d{1,2}):(\d{2}):(\d{2})(?:\s*(AM|PM))?$/i.exec(r.time ?? r.nlsTime);
    if (!hms) return [];
    let hour = +hms[1];
    const minute = +hms[2];
    const second = +hms[3];
    if (hms[4]) {
      if (hour < 1 || hour > 12) return [];
      hour = hour % 12 + (hms[4].toUpperCase() === 'PM' ? 12 : 0);
    }
    if (hour < 0 || hour > 23 || minute > 59 || second > 59) return [];
    const time = midnight + hour * 3600 + minute * 60 + second;
    const price = number(r.price ?? r.nlsPrice), qty = number(r.shareVolume ?? r.nlsShareVolume);
    return Number.isFinite(time) && Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0 ? [{ time, price, qty }] : [];
  });
}

export function maekyungTrades(html, isin) {
  if (typeof html !== 'string' || typeof isin !== 'string' || !isin) return [];
  const identity = html.match(/var\s+stock_code\s*=\s*'([^']+)'/);
  const session = html.match(/\/price\/hourly\?day=(\d{4}-\d{2}-\d{2})(?:&amp;|&)stock_code=([A-Z0-9]+)"/);
  const label = html.match(/id="stock_day"\s*>\s*(\d\d)\.(\d\d)/);
  if (!session || identity?.[1] !== isin || session[2] !== isin || session[1].slice(5) !== label?.slice(1).join('-')) return [];
  const table = html.match(/<table\s+class="table-stock time line\s*"[^>]*>([\s\S]*?)<\/table>/)?.[1];
  if (!table) return [];
  const rows = [];
  for (const [row] of table.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)) {
    const clock = row.match(/class="time">\s*(\d\d:\d\d:\d\d)\s*</)?.[1];
    const price = number(row.match(/class="contract">\s*([\d,.]+)\s*</)?.[1]);
    const qty = number(row.match(/class="amount">\s*([\d,]+)\s*</)?.[1]);
    const volume = number(row.match(/class="volume">\s*([\d,]+)\s*</)?.[1]);
    const time = Date.parse(session[1] + 'T' + clock + '+09:00') / 1000;
    if (Number.isFinite(time) && Number.isFinite(price) && price > 0 && Number.isFinite(qty) && qty > 0 && Number.isSafeInteger(volume) && volume >= qty) {
      rows.push({ time, price, qty, id: session[1] + '-' + String(volume).padStart(16, '0') });
    }
  }
  return rows.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));
}

function validTrade(timeMs, rawPrice, rawQty, side, id) {
  const time = Number(timeMs) / 1000;
  const price = Number(rawPrice);
  const qty = Number(rawQty);
  if (!Number.isFinite(time) || !Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0 || safeBigInt(id) == null) {
    return [];
  }
  return [{ time, price, qty, side, id }];
}

async function cryptoPage(market, symbol, before, { signal } = {}) {
  if (market === 'upbit') {
    const params = new URLSearchParams({ market: symbol, count: '500' });
    if (before != null) params.set('cursor', before);
    const reply = await request(upbit + '/trades/ticks?' + params, { signal });
    const raw = parseUpbit(await reply.text());
    if (!Array.isArray(raw)) return [];
    return raw.slice().reverse().flatMap(r => !r || typeof r !== 'object' ? [] : validTrade(
      r.timestamp,
      r.trade_price,
      r.trade_volume,
      r.ask_bid === 'BID' ? 'ask' : r.ask_bid === 'ASK' ? 'bid' : undefined,
      r.sequential_id,
    ));
  }
  const params = new URLSearchParams({ symbol, limit: '1000' });
  const beforeId = safeBigInt(before);
  if (beforeId != null) params.set('fromId', String(beforeId > 1000n ? beforeId - 1000n : 0n));
  const rows = await json((market === 'spot' ? binanceSpot : binanceFutures) + '/aggTrades?' + params, { signal });
  if (!Array.isArray(rows)) return [];
  return rows.flatMap(r => !r || typeof r !== 'object' ? [] : validTrade(
    r.T,
    r.p,
    r.q,
    typeof r.m === 'boolean' ? (r.m ? 'bid' : 'ask') : undefined,
    r.a,
  ));
}

export async function publicTrades(market, symbol, since, { signal, allowGapBridge = false, onGap } = {}) {
  signal?.throwIfAborted();
  if (!validMarkets.has(market)) throw new Error('Unsupported market: ' + String(market));
  if (market === 'kr') {
    const baseSymbol = symbol.replace(/_(?:NX|AL)$/, '');
    const instrument = (await catalog('kr', { signal })).find(row => row.symbol === symbol || row.symbol === baseSymbol);
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(instrument?.isin ?? '')) return [];
    const res = await request('https://stock.mk.co.kr/price/home/' + instrument.isin, { signal });
    let rows = maekyungTrades(await res.text(), instrument.isin);
    if (instrument.type === 'ETF' || instrument.type === 'ETN') {
      for (const tick of rows) tick.tickSize = tick.price < 2000 ? 1 : 5;
    }
    if (since != null && since !== '') {
      if (typeof since === 'string' && /^\d{4}-\d{2}-\d{2}-\d{16}$/.test(since)) {
        rows = rows.filter(t => t.id > since);
      } else {
        const sinceTime = Number(since);
        if (Number.isFinite(sinceTime)) rows = rows.filter(t => t.time > sinceTime);
      }
    }
    return rows;
  }
  if (market === 'us') {
    const clock = eastern.format(new Date());
    const session = clock >= '16:00' || clock < '04:00' ? 'post' : clock < '09:30' ? 'pre' : '';
    const params = new URLSearchParams({ assetclass: 'stocks', limit: '100' });
    if (session) params.set('markettype', session);
    const endpoint = 'https://api.nasdaq.com/api/quote/' + encodeURIComponent(symbol) + '/' + (session ? 'extended-trading' : 'realtime-trades');
    let page = await json(endpoint + '?' + params, { signal });
    if (Array.isArray(page?.status?.bCodeMessage) && page.status.bCodeMessage.some(message => message?.code === 1001)) {
      signal?.throwIfAborted();
      params.set('assetclass', 'etf');
      page = await json(endpoint + '?' + params, { signal });
    }
    let rows = nasdaqTrades(page?.data, !!session);
    if (since != null && since !== '') {
      const sinceTime = Number(since);
      if (Number.isFinite(sinceTime)) rows = rows.filter(t => t.time > sinceTime);
    }
    return rows;
  }
  const sinceId = safeBigInt(since);
  let page = await cryptoPage(market, symbol, undefined, { signal });
  let rows = page;
  const size = market === 'upbit' ? 500 : 1000;
  for (let pages = 1; pages < 4 && page.length === size; pages++) {
    signal?.throwIfAborted();
    const before = rows[0]?.id;
    const beforeId = safeBigInt(before);
    if (beforeId == null || beforeId === 0n || (sinceId != null && beforeId <= sinceId)) break;
    try { page = await cryptoPage(market, symbol, before, { signal }); }
    catch (error) {
      if (signal?.aborted) throw error;
      break; // Keep the real trades already received if an older page is unavailable.
    }
    const older = page.filter(t => {
      const id = safeBigInt(t.id);
      return id != null && id < beforeId;
    });
    if (!older.length) break;
    if (market !== 'upbit') {
      const lastOlderId = safeBigInt(older.at(-1)?.id);
      if (lastOlderId == null || lastOlderId !== beforeId - 1n) {
        try {
          onGap?.({
            market,
            symbol,
            expectedId: String(beforeId - 1n),
            actualId: lastOlderId != null ? String(lastOlderId) : null,
            bridged: Boolean(allowGapBridge),
            message: allowGapBridge
              ? 'Binance 체결 ID 공백을 건너뛰고 이전 체결을 이어받았습니다.'
              : 'Binance 체결 ID 공백이 감지되어 연속 구간까지만 표시합니다.',
          });
        } catch {}
        if (!allowGapBridge) break;
      }
    }
    rows = older.concat(rows);
  }
  return rows;
}
