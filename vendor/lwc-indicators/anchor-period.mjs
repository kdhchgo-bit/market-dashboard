import { barInterval, timeframe, periodTime, tradingDayTime, chartSessionFlags, resampleSession, chartSessions, barTimeAfter, barsUntil, afterCompletion, periodsOf, resample } from '../oakscript/index.mjs';
const DAY = 86400000;
const WEEK = 7 * DAY;
export function hasCalendar(chart) {
    return !!chart && !!chart.timezone && !!chart.session;
}
export function calendarOf(bars, chart) {
    if (!chart || !hasCalendar(chart) || bars.length === 0) return null;
    const tf = chartTimeframe(bars, chart);
    if (tf === '') return null;
    const ms = bars[0].time >= 1e12;
    const key = `${tf}|${ms ? 'ms' : 's'}`;
    let contexts = sessionContexts.get(chart);
    if (!contexts) {
        contexts = new Map();
        sessionContexts.set(chart, contexts);
    }
    let context = contexts.get(key);
    if (context === undefined) {
        context = {
            timeframe: tf,
            timezone: chart.timezone,
            session: chart.session,
            regularSession: chart.regularSession,
            timeUnit: ms ? 'ms' : 's'
        };
        try {
            chartSessions(context);
            periodTime(bars[0].time, '1D', context);
        } catch  {
            context = null;
        }
        contexts.set(key, context);
    }
    return context ? {
        chart: context,
        unit: ms ? 1 : 1000
    } : null;
}
const sessionContexts = new WeakMap();
function calendarPeriodStart(day, info) {
    const n = info.multiplier;
    const d = new Date(day);
    const year = d.getUTCFullYear();
    if (info.isdaily) {
        if (n === 1) return day;
        const jan1 = Date.UTC(year, 0, 1);
        return jan1 + Math.floor((day - jan1) / DAY / n) * n * DAY;
    }
    if (info.isweekly) {
        const monday = day - (d.getUTCDay() + 6) % 7 * DAY;
        if (n === 1) return monday;
        const jan1 = Date.UTC(new Date(monday).getUTCFullYear(), 0, 1);
        const firstMonday = jan1 + (8 - new Date(jan1).getUTCDay()) % 7 * DAY;
        return firstMonday + Math.floor((monday - firstMonday) / WEEK / n) * n * WEEK;
    }
    return Date.UTC(year, Math.floor(d.getUTCMonth() / n) * n, 1);
}
export function periodStarts(bars, tf, chart) {
    if (tf.trim() === '') return bars.map((b)=>b.time);
    const info = timeframe.info(tf);
    if (info.isticks) throw new RangeError(`Unsupported timeframe "${tf}"`);
    const calendar = calendarOf(bars, chart);
    if (calendar) {
        const sessions = chartSessions(calendar.chart).bars;
        const out = [];
        bars.forEach((b, i)=>{
            const t = periodTime(b.time, tf, calendar.chart);
            if (!Number.isNaN(t)) out.push(t / calendar.unit);
            else out.push(i > 0 && sessions.stray(b.time * calendar.unit) ? out[i - 1] : b.time);
        });
        return out;
    }
    const ms = bars.length > 0 && bars[0].time >= 1e12;
    const times = bars.map((b)=>ms ? b.time : b.time * 1000);
    const weekend = (t)=>{
        const wd = new Date(t).getUTCDay();
        return wd === 0 || wd === 6;
    };
    const everyDay = times.some(weekend);
    const len = info.isintraday ? timeframe.in_seconds(tf) * 1000 : 0;
    const out = [];
    let prevDay = NaN;
    let sessionStart = NaN;
    let prevKey = NaN;
    let start = NaN;
    let tradingYear = NaN;
    let tradingDays = -1;
    let prevTradingDay = NaN;
    for (const t of times){
        const day = Math.floor(t / DAY) * DAY;
        if (day !== prevDay) sessionStart = everyDay ? day : t;
        prevDay = day;
        if (info.isintraday) {
            start = len >= DAY ? sessionStart : sessionStart + Math.floor((t - sessionStart) / len) * len;
        } else if (info.isdaily && info.multiplier > 1 && !everyDay) {
            const year = new Date(day).getUTCFullYear();
            if (year !== tradingYear) {
                tradingYear = year;
                tradingDays = -1;
            }
            if (day !== prevTradingDay) {
                tradingDays++;
                prevTradingDay = day;
                if (tradingDays % info.multiplier === 0) start = t;
            }
        } else {
            const key = calendarPeriodStart(day, info);
            if (key !== prevKey) start = everyDay ? key : t;
            prevKey = key;
        }
        out.push(ms ? start : Math.floor(start / 1000));
    }
    return out;
}
export function periodChanges(bars, tf, chart) {
    const calendar = tf.trim() === '' ? null : calendarOf(bars, chart);
    if (calendar) {
        if (timeframe.info(tf).isticks) throw new RangeError(`Unsupported timeframe "${tf}"`);
        const times = bars.map((b)=>periodTime(b.time, tf, calendar.chart));
        return times.map((t, i)=>i > 0 && !Number.isNaN(t) && !Number.isNaN(times[i - 1]) && t !== times[i - 1]);
    }
    const starts = periodStarts(bars, tf, chart);
    return starts.map((t, i)=>i > 0 && t !== starts[i - 1]);
}
export function chartTimeframe(bars, chart) {
    if (chart?.timeframe) return timeframe.info(chart.timeframe).period;
    const gap = barInterval(bars);
    const s = Math.round(bars.length > 0 && bars[0].time >= 1e12 ? gap / 1000 : gap);
    if (!(s > 0)) return '';
    if (s < 86400) return timeframe.from_seconds(s);
    if (s < 7 * 86400) return `${Math.round(s / 86400)}D`;
    if (s < 28 * 86400) return `${Math.round(s / (7 * 86400))}W`;
    return `${Math.max(1, Math.round(s / timeframe.in_seconds('1M')))}M`;
}
export function securityPeriods(bars, tf, chart) {
    return resampled(bars.map((b)=>({
            time: b.time,
            open: 1,
            high: 1,
            low: 1,
            close: 1,
            volume: 1
        })), tf, chart)?.periods ?? null;
}
function resampled(bars, tf, chart) {
    const calendar = calendarOf(bars, chart);
    if (!calendar) return null;
    const n = bars.length;
    const { bars: htf, group, latest } = resampleSession(bars, tf, calendar.chart);
    const starts = group.map((g, i)=>Number.isNaN(htf[g].time) ? bars[i].time : htf[g].time);
    return {
        periods: {
            starts,
            group,
            latest,
            after: afterCompletion(group, latest),
            lastCompletes: n > 0 && latest[n - 1] === group[n - 1]
        },
        htf
    };
}
export function securityStarts(bars, tf, chart) {
    if (tf.trim() !== '' && hasCalendar(chart)) {
        const chartTf = chartTimeframe(bars, chart);
        if (chartTf !== '' && timeframe.in_seconds(tf) >= timeframe.in_seconds(chartTf)) {
            const periods = securityPeriods(bars, tf, chart);
            if (periods) return periods.starts;
        }
    }
    return periodStarts(bars, tf, chart);
}
export function securityBars(bars, tf, chart) {
    const res = resampled(bars, tf, chart);
    if (!res) return null;
    const { periods } = res;
    const first = [];
    periods.group.forEach((g, i)=>{
        if (g >= first.length) first.push(i);
    });
    const htf = res.htf.map((b, g)=>({
            ...b,
            time: periods.starts[first[g]],
            volume: b.volume ?? NaN
        }));
    return {
        ...periods,
        htf,
        first
    };
}
export function higherTimeframeBars(bars, tf, chart) {
    const exchange = securityBars(bars, tf, chart);
    if (exchange) return exchange;
    const n = bars.length;
    const starts = periodStarts(bars, tf);
    const ms = n > 0 && bars[0].time >= 1e12;
    const weekend = (t)=>{
        const wd = new Date(ms ? t : t * 1000).getUTCDay();
        return wd === 0 || wd === 6;
    };
    const interval = barInterval(bars);
    const closes = bars.map((b)=>({
            time: b.time + interval
        }));
    let reaches;
    if (bars.some((b)=>weekend(b.time)) && closes.some((b)=>weekend(b.time))) {
        const closeStarts = periodStarts(closes, tf);
        reaches = starts.map((s, i)=>closeStarts[i] !== s);
    } else {
        const next = timeAfterLastBar(bars, 1);
        const withNext = Number.isNaN(next) ? [] : periodStarts([
            ...bars,
            {
                time: next
            }
        ], tf);
        const lastEnds = withNext.length === 0 || withNext[n] !== withNext[n - 1];
        reaches = starts.map((_s, i)=>i < n - 1 || lastEnds);
    }
    const { group, latest } = periodsOf(starts, starts, reaches);
    const first = [];
    group.forEach((g, i)=>{
        if (g >= first.length) first.push(i);
    });
    return {
        starts,
        group,
        latest,
        after: afterCompletion(group, latest),
        lastCompletes: n > 0 && latest[n - 1] === group[n - 1],
        htf: resample(bars, starts).bars,
        first
    };
}
export function sessionFlags(bars, chart) {
    const calendar = calendarOf(bars, chart);
    return calendar ? chartSessionFlags(bars.map((b)=>b.time), calendar.chart) : null;
}
export function tradingDays(bars, chart) {
    const calendar = calendarOf(bars, chart);
    return calendar ? bars.map((b)=>tradingDayTime(b.time, calendar.chart) / calendar.unit) : null;
}
export function timeAfterLastBar(bars, count, chart) {
    const n = bars.length;
    if (n === 0) return NaN;
    const last = bars[n - 1].time;
    if (count <= 0) return last;
    const calendar = calendarOf(bars, chart);
    if (calendar) {
        const t = barTimeAfter(last, count, calendar.chart);
        if (!Number.isNaN(t)) return t;
    }
    const next = utcNextBar(bars);
    let t = last;
    for(let k = 0; k < count && !Number.isNaN(t); k++)t = next(t);
    return t;
}
export function barsAfterLastBar(bars, time, chart) {
    const n = bars.length;
    if (n === 0) return NaN;
    const last = bars[n - 1].time;
    const calendar = calendarOf(bars, chart);
    if (calendar) {
        const k = barsUntil(last, time, calendar.chart);
        if (!Number.isNaN(k)) return k;
    }
    const next = utcNextBar(bars);
    let t = last;
    for(let k = 0; k < 100_000; k++){
        const after = next(t);
        if (Number.isNaN(after)) return NaN;
        if (after > time) return k;
        t = after;
    }
    return NaN;
}
function utcNextBar(bars) {
    const n = bars.length;
    const ms = n > 0 && bars[0].time >= 1e12;
    const toMs = (t)=>ms ? t : t * 1000;
    const fromMs = (t)=>ms ? t : t / 1000;
    const interval = toMs(barInterval(bars));
    if (!(interval > 0)) return ()=>NaN;
    const weekend = (t)=>{
        const wd = new Date(t).getUTCDay();
        return wd === 0 || wd === 6;
    };
    if (bars.some((b)=>weekend(toMs(b.time)))) return (t)=>t + fromMs(interval);
    const nextWeekday = (day)=>{
        let d = day + DAY;
        while(weekend(d))d += DAY;
        return d;
    };
    if (interval >= 28 * DAY) {
        const months = Math.max(1, Math.round(interval / (timeframe.in_seconds('1M') * 1000)));
        return (t)=>{
            const d = new Date(toMs(t));
            let m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1) + toMs(t) % DAY;
            while(weekend(m))m += DAY;
            return fromMs(m);
        };
    }
    if (interval >= 7 * DAY) return (t)=>t + fromMs(interval);
    if (interval >= DAY) {
        const days = Math.round(interval / DAY);
        return (t)=>{
            let d = Math.floor(toMs(t) / DAY) * DAY;
            for(let k = 0; k < days; k++)d = nextWeekday(d);
            return fromMs(d + toMs(t) % DAY);
        };
    }
    const lastDay = Math.floor(toMs(bars[n - 1].time) / DAY) * DAY;
    let j = n - 1;
    while(j >= 0 && toMs(bars[j].time) >= lastDay)j--;
    const refDay = j < 0 ? lastDay : Math.floor(toMs(bars[j].time) / DAY) * DAY;
    const refLast = j < 0 ? toMs(bars[n - 1].time) - lastDay : toMs(bars[j].time) - refDay;
    let i = j < 0 ? n - 1 : j;
    while(i > 0 && toMs(bars[i - 1].time) >= refDay)i--;
    const refFirst = toMs(bars[i].time) - refDay;
    return (t)=>{
        const day = Math.floor(toMs(t) / DAY) * DAY;
        return fromMs(toMs(t) - day < refLast ? toMs(t) + interval : nextWeekday(day) + refFirst);
    };
}
