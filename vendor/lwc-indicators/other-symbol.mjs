import { chartSessions, tradingDayTime } from '../oakscript/index.mjs';
import { chartTimeframe } from './anchor-period.mjs';
export { securityOther, securityOtherValues, securityLowerTf } from '../oakscript/index.mjs';
export function otherSymbolChart(chartBars, chart) {
    return {
        timeframe: chartTimeframe(chartBars, chart) || '1D',
        timezone: chart?.timezone,
        session: chart?.session,
        timeUnit: chart?.timeUnit ?? (chartBars.length > 0 && chartBars[0].time >= 1e12 ? 'ms' : 's'),
        lastBarConfirmed: chart?.lastBarConfirmed
    };
}
const DAY = 86400000;
const UTC_24X7 = {
    timezone: 'Etc/UTC',
    session: '24x7'
};
const calendars = new Map();
function dailyCalendarOf(zone) {
    if (!zone) return null;
    const key = `${zone.timezone}|${typeof zone.session === 'string' ? zone.session : JSON.stringify(zone.session)}`;
    let context = calendars.get(key);
    if (context === undefined) {
        context = {
            timeframe: '1D',
            timezone: zone.timezone,
            session: zone.session,
            timeUnit: 'ms'
        };
        try {
            chartSessions(context);
        } catch  {
            context = null;
        }
        if (calendars.size > 64) calendars.clear();
        calendars.set(key, context);
    }
    return context;
}
function parseSpread(expr) {
    const s = expr.replace(/\s+/g, '');
    const m = /^([^*/]+)([*/])([^*/]+)$/.exec(s);
    return m ? {
        a: m[1],
        op: m[2],
        b: m[3]
    } : {
        a: s
    };
}
export function spreadSymbols(expr) {
    const e = parseSpread(expr);
    return e.b !== undefined && e.b !== e.a ? [
        e.a,
        e.b
    ] : [
        e.a
    ];
}
export function spreadOptions(expr, chart) {
    const e = parseSpread(expr);
    return {
        other: e.op ? {
            ...UTC_24X7
        } : chart?.symbolInfo?.(e.a)
    };
}
function spreadTradingDays(times, zone) {
    const calendar = dailyCalendarOf(zone);
    return times.map((t)=>{
        const d = calendar ? tradingDayTime(t, calendar) : NaN;
        if (!Number.isNaN(d)) return d;
        const day = Math.floor(t / DAY) * DAY;
        return t - day >= DAY / 2 ? day + DAY : day;
    });
}
export function spreadBars(expr, barsBySymbol, chart) {
    const get = (symbol)=>{
        const bars = typeof barsBySymbol === 'function' ? barsBySymbol(symbol) : barsBySymbol.get(symbol);
        if (!bars) throw new RangeError(`No bars for the symbol "${symbol}" of "${expr}"`);
        return bars;
    };
    const e = parseSpread(expr);
    if (!e.op || e.b === undefined) return get(e.a).slice();
    const a = get(e.a);
    const b = get(e.b);
    if (a.length === 0 || b.length === 0) return [];
    const unit = chart?.timeUnit === 'ms' || chart?.timeUnit === undefined && a[0].time >= 1e12 ? 1 : 1000;
    const days = (bars, symbol)=>{
        const info = chart?.symbolInfo?.(symbol);
        const zone = info?.timezone && info.session ? {
            timezone: info.timezone,
            session: info.session
        } : null;
        return spreadTradingDays(bars.map((x)=>x.time * unit), zone);
    };
    const aDays = days(a, e.a);
    const bDays = days(b, e.b);
    const start = Math.max(aDays[0], bDays[0]);
    const out = [];
    let i = -1;
    let j = -1;
    while(i + 1 < a.length || j + 1 < b.length){
        const next = Math.min(i + 1 < a.length ? aDays[i + 1] : Infinity, j + 1 < b.length ? bDays[j + 1] : Infinity);
        while(i + 1 < a.length && aDays[i + 1] <= next)i++;
        while(j + 1 < b.length && bDays[j + 1] <= next)j++;
        if (next < start) continue;
        const c = e.op === '*' ? a[i].close * b[j].close : a[i].close / b[j].close;
        out.push({
            time: next / unit,
            open: c,
            high: c,
            low: c,
            close: c,
            volume: 0
        });
    }
    return out;
}
