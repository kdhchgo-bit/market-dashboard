// Raw intervals used by the adapters. Other chart intervals are built from these.
export const intervals = { '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, D: 86400 };
export const chartIntervals = ['1m','3m','5m','10m','15m','30m','45m','1h','2h','4h','D','W','M'];
const daySeconds = 86400;
export function timeframe(code) {
  const match = /^(?:([1-9]\d{0,3})([mh])|([1-9]\d{0,2})?([DWMQYdw]))$/.exec(code);
  if (!match) return null;
  const count = Number(match[1] ?? match[3] ?? 1);
  const unit = match[2] ?? match[4].toUpperCase();
  const limit = { m: 1440, h: 24, D: 366, W: 52, M: 12, Q: 4, Y: 1 }[unit];
  if (count > limit) return null;
  const months = count * ({ M: 1, Q: 3, Y: 12 }[unit] ?? 0);
  const seconds = months ? months * 30 * daySeconds : count * ({ m: 60, h: 3600, D: daySeconds, W: 7 * daySeconds }[unit]);
  return { seconds, months, weekly: unit === 'W' };
}

const nyOffset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });
let lastHour, offsetSeconds;
function sessions(time, market) {
  let offset = market === 'kr' ? 32400 : 0;
  if (market === 'us') {
    const hour = Math.floor(time / 3600);
    if (hour !== lastHour) {
      offsetSeconds = Number(nyOffset.formatToParts(time * 1000).find(p => p.type === 'timeZoneName').value.slice(3)) * 3600;
      lastHour = hour;
    }
    offset = offsetSeconds;
  }
  const midnight = Math.floor((time + offset) / daySeconds) * daySeconds - offset;
  const cuts = market === 'us' ? [240, 570, 960] : market === 'kr' ? [480, 540, 930] : [];
  let start = midnight;
  for (const minutes of cuts) {
    const edge = midnight + minutes * 60;
    if (time < edge) return { start, end: edge };
    start = edge;
  }
  return { start, end: midnight + daySeconds };
}

// Historical daily stock candles already carry an exchange date as midnight UTC.
export function candleStart(frame, time, market, dailyLabel = false) {
  if (frame.seconds < daySeconds) {
    const { start } = sessions(time, market);
    return start + Math.floor((time - start) / frame.seconds) * frame.seconds;
  }
  const day = !dailyLabel && (market === 'us' || market === 'kr') ? tradingDay(time, market) : Math.floor(time / daySeconds) * daySeconds;
  if (frame.months) {
    const d = new Date(day * 1000);
    const index = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const first = index - index % frame.months;
    return Date.UTC(Math.floor(first / 12), first % 12, 1) / 1000;
  }
  const anchor = frame.weekly ? 4 * daySeconds : 0; // Monday, 1970-01-05
  return anchor + Math.floor((day - anchor) / frame.seconds) * frame.seconds;
}

export function candleEnd(frame, start, market) {
  if (frame.months) {
    const d = new Date(start * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + frame.months, 1) / 1000;
  }
  if (frame.seconds < daySeconds) return Math.min(start + frame.seconds, sessions(start, market).end);
  return start + frame.seconds;
}

export function sourceInterval(frame, market) {
  if (frame.seconds >= daySeconds) return 'D';
  const candidates = market === 'kr' || market === 'us' ? ['30m','15m','5m','1m'] : ['4h','1h','30m','15m','5m','3m','1m'];
  return candidates.find(code => frame.seconds % intervals[code] === 0);
}
const dayFormats = Object.fromEntries([['us', 'America/New_York'], ['kr', 'Asia/Seoul']].map(([market, timeZone]) =>
  [market, new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })]));
export function tradingDay(time, market) {
  return Date.parse(dayFormats[market].format(new Date(time * 1000)) + 'T00:00:00Z') / 1000;
}
const pair = /^[\p{L}\p{N}_]{2,40}$/u;
export const markets = {
  crypto: { name: 'Binance USDⓈ-M', first: 'BTCUSDT', group: 'crypto', format: pair },
  spot: { name: 'Binance 현물', first: 'BTCUSDT', group: 'crypto', format: pair },
  upbit: { name: '업비트', first: 'KRW-BTC', group: 'crypto', format: /^[A-Z0-9]+-[A-Z0-9]{1,30}$/ },
  kr: { name: '국내 주식', first: '005930', group: 'kr', format: /^[A-Z0-9]{6}(?:_(?:NX|AL))?$/ },
  us: { name: '미국 주식', first: 'AAPL', group: 'us', format: /^[A-Z][A-Z0-9.\-$^+]{0,19}$/ },
};
