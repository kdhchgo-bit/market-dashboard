import * as timeframe from '../timeframe/index.mjs';
import { chartSessions, periodClose, periodTime, tradingDayTime } from '../session/context.mjs';
const DAY = 86_400_000;
const calendars = new Map();
function calendarOf(zone, tf) {
    if (!zone) return null;
    const key = `${zone.timezone}|${typeof zone.session === 'string' ? zone.session : JSON.stringify(zone.session)}|${tf}`;
    let context = calendars.get(key);
    if (context === undefined) {
        context = {
            timeframe: tf,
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
const UTC_24X7 = {
    timezone: 'Etc/UTC',
    session: '24x7'
};
function tradesEveryDay(times, tf) {
    if (times.length === 0) return false;
    const info = timeframe.info(tf);
    if (info.isweekly) return times.every((t)=>t % DAY === 0 && new Date(t).getUTCDay() === 1);
    if (info.ismonthly) return times.every((t)=>t % DAY === 0 && new Date(t).getUTCDate() === 1);
    return times.some((t)=>{
        const wd = new Date(t).getUTCDay();
        return wd === 0 || wd === 6;
    });
}
function onCalendar(times, tf, zone) {
    const calendar = calendarOf(zone, tf);
    if (!calendar || times.length === 0) return false;
    const last = times.slice(-50);
    return last.filter((t)=>periodTime(t, tf, calendar) === t).length >= 0.9 * last.length;
}
const utcDay = (t)=>Math.floor(t / DAY) * DAY;
const weekStart = (day)=>day - (new Date(day).getUTCDay() + 6) % 7 * DAY;
const monthStart = (day)=>{
    const d = new Date(day);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
function afterLastWeekday(end) {
    let day = end - DAY;
    while(new Date(day).getUTCDay() % 6 === 0)day -= DAY;
    return day + DAY;
}
function closeTimes(times, tf, zone) {
    const calendar = calendarOf(zone, tf);
    const info = timeframe.info(tf);
    const len = timeframe.in_seconds(tf) * 1000;
    if (info.isticks) return times.map((_, i)=>i + 1 < times.length ? times[i + 1] : Infinity);
    return times.map((t, i)=>{
        if (calendar) {
            const c = periodClose(t, tf, calendar);
            if (!Number.isNaN(c)) return c;
        }
        if (info.isintraday) return i + 1 < times.length ? Math.min(t + len, times[i + 1]) : t + len;
        const day = utcDay(t);
        if (info.isweekly) return afterLastWeekday(weekStart(day) + 7 * DAY * info.multiplier);
        if (info.ismonthly) {
            const d = new Date(day);
            return afterLastWeekday(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + info.multiplier, 1));
        }
        return day + DAY * info.multiplier;
    });
}
function tradingDays(times, zone) {
    const calendar = calendarOf(zone, '1D');
    return times.map((t)=>{
        const d = calendar ? tradingDayTime(t, calendar) : NaN;
        return Number.isNaN(d) ? utcDay(t) : d;
    });
}
function latestAtOrBefore(keys, at) {
    let j = -1;
    return at.map((x)=>{
        while(j + 1 < keys.length && keys[j + 1] <= x)j++;
        return j;
    });
}
function firstAtOrAfter(keys, at) {
    let j = 0;
    return at.map((x)=>{
        while(j < keys.length && keys[j] < x)j++;
        return j;
    });
}
const zoneOf = (c)=>c?.timezone && c.session ? {
        timezone: c.timezone,
        session: c.session
    } : null;
function setup(ct, ot, tf, chart, options) {
    const chartTf = timeframe.info(chart.timeframe).period;
    const otherTf = tf.trim() === '' ? chartTf : timeframe.info(tf).period;
    const chartZone = zoneOf(chart) ?? (tradesEveryDay(ct, chartTf) ? UTC_24X7 : null);
    const otherZone = zoneOf(options.other) ?? (tradesEveryDay(ot, otherTf) ? UTC_24X7 : chartZone && onCalendar(ot, otherTf, chartZone) ? chartZone : null);
    return {
        chartTf,
        otherTf,
        chartZone,
        otherZone
    };
}
export function securityOther(chartBars, otherBars, tf, chart, options = {}) {
    const n = chartBars.length;
    if (n === 0) return [];
    const unit = chart.timeUnit === 'ms' ? 1 : 1000;
    const ct = chartBars.map((b)=>b.time * unit);
    const ot = otherBars.map((b)=>b.time * unit);
    const { chartTf, otherTf, chartZone, otherZone } = setup(ct, ot, tf, chart, options);
    if (ot.length === 0) return new Array(n).fill(-1);
    const daily = timeframe.info(chartTf).isdwm && timeframe.info(otherTf).isdwm;
    const realtime = chart.lastBarConfirmed === false && !options.gaps && timeframe.in_seconds(otherTf) >= timeframe.in_seconds(chartTf);
    let on = [];
    if (options.lookahead || realtime) {
        if (daily) {
            const info = timeframe.info(otherTf);
            const starts = tradingDays(ot, otherZone).map((d)=>info.isweekly ? weekStart(d) : info.ismonthly ? monthStart(d) : d);
            on = latestAtOrBefore(starts, tradingDays(ct, chartZone));
        } else {
            on = latestAtOrBefore(ot, ct);
        }
    }
    const chartClose = closeTimes(ct, chartTf, chartZone);
    const before = (keys)=>firstAtOrAfter(keys, chartClose).map((j)=>j - 1);
    const index = options.lookahead ? on : timeframe.info(otherTf).isticks ? before(ot) : timeframe.info(chartTf).isticks ? before(closeTimes(ot, otherTf, otherZone)) : latestAtOrBefore(closeTimes(ot, otherTf, otherZone), chartClose);
    if (realtime) index[n - 1] = on[n - 1];
    if (!options.gaps) return index;
    return index.map((j, i)=>i === 0 || j !== index[i - 1] ? j : -1);
}
export function securityLowerTf(chartBars, otherBars, tf, chart, options = {}) {
    const unit = chart.timeUnit === 'ms' ? 1 : 1000;
    const ct = chartBars.map((b)=>b.time * unit);
    const ot = otherBars.map((b)=>b.time * unit);
    const { chartTf, otherTf, chartZone, otherZone } = setup(ct, ot, tf, chart, options);
    const chartClose = closeTimes(ct, chartTf, chartZone);
    let ranges;
    if (timeframe.info(otherTf).isticks) {
        const from = firstAtOrAfter(ot, ct);
        const to = firstAtOrAfter(ot, chartClose);
        ranges = ct.map((_, i)=>[
                from[i],
                Math.max(from[i], to[i])
            ]);
    } else {
        const oc = closeTimes(ot, otherTf, otherZone);
        const from = latestAtOrBefore(oc, ct);
        const to = latestAtOrBefore(oc, chartClose);
        ranges = ct.map((_, i)=>[
                from[i] + 1,
                Math.max(from[i] + 1, to[i] + 1)
            ]);
    }
    const max = options.maxIntrabars ?? MAX_INTRABARS;
    const end = ranges.reduce((m, [, t])=>Math.max(m, t), 0);
    const first = end - max;
    if (first <= 0) return ranges;
    return ranges.map(([f, t])=>t <= first ? [
            f,
            f
        ] : [
            Math.max(f, first),
            t
        ]);
}
export const MAX_INTRABARS = 100_000;
export function securityOtherValues(chartBars, otherBars, tf, values, chart, options = {}) {
    return securityOther(chartBars, otherBars, tf, chart, options).map((j)=>j < 0 ? NaN : values[j] ?? NaN);
}
