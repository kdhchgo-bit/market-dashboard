import { info, in_seconds } from '../timeframe/index.mjs';
import { afterCompletion, periodsOf, resample } from '../security/resample.mjs';
import { parsePineSession, sessionRun } from '../time/session.mjs';
import { SessionBars, sessionFlags, strayPeriods } from './bars.mjs';
import { TradingCalendar } from './calendar.mjs';
const toSpec = (s)=>typeof s === 'string' ? {
        session: s
    } : s;
const cache = new WeakMap();
export function chartSessions(chart) {
    const cached = cache.get(chart);
    if (cached) return cached;
    const { timeframe, timezone, session } = chart;
    if (!timeframe || !timezone || !session) {
        throw new Error('The chart context needs timeframe, timezone and session for the session functions.');
    }
    const loaded = toSpec(session);
    const regular = chart.regularSession ? toSpec(chart.regularSession) : loaded;
    const out = {
        bars: new SessionBars(new TradingCalendar(timezone, loaded), timeframe),
        regular: new SessionBars(new TradingCalendar(timezone, {
            holidays: loaded.holidays,
            ...regular
        }), timeframe),
        unit: chart.timeUnit === 'ms' ? 1 : 1000
    };
    cache.set(chart, out);
    return out;
}
const MAX_ARGUMENT_CALENDARS = 64;
const argumentCalendars = new Map();
function argumentCalendar(timezone, session, rule, dayPlacement) {
    const key = `${rule}|${dayPlacement}|${timezone}|${session}`;
    let calendar = argumentCalendars.get(key);
    if (!calendar) {
        calendar = new TradingCalendar(timezone, {
            session
        }, rule, dayPlacement);
        if (argumentCalendars.size >= MAX_ARGUMENT_CALENDARS) argumentCalendars.clear();
        argumentCalendars.set(key, calendar);
    }
    return calendar;
}
function calendarFor(bars, chart, session, timezone, dayPlacement) {
    if (!session && !timezone) return {
        bars,
        test: false
    };
    const tz = timezone ?? chart.timezone;
    if (session !== undefined && parsePineSession(session) === null) {
        const name = session.trim();
        const symbol = name === 'regular' && chart.regularSession ? chart.regularSession : chart.session;
        return {
            bars: new SessionBars(argumentCalendar(tz, toSpec(symbol).session, 'symbol', false), bars.chart.period),
            test: true
        };
    }
    return {
        bars: new SessionBars(argumentCalendar(tz, session || toSpec(chart.session).session, session ? 'pine' : 'symbol', dayPlacement), bars.chart.period),
        test: true,
        inside: session ? (time)=>sessionRun(time, session, tz, in_seconds(bars.chart.period) * 1000) !== null : undefined
    };
}
export function sessionPeriods(bars, chart, timeframe, session, timezone) {
    const tf = info(timeframe);
    const { bars: calendar, test, inside } = calendarFor(bars, chart, session, timezone, !tf.isintraday);
    const open = (t)=>calendar.timeOf(t, timeframe);
    const close = (t)=>calendar.closeOf(t, timeframe);
    if (!test) return {
        open,
        close
    };
    if (tf.isintraday) {
        if (session !== undefined && parsePineSession(session) !== null && !calendar.chart.isdwm) {
            const tz = timezone ?? chart.timezone;
            const barMs = in_seconds(calendar.chart.period) * 1000;
            const ms = in_seconds(tf.period) * 1000;
            const run = (t)=>sessionRun(t, session, tz, barMs);
            const start = (t, r)=>r[0] + Math.floor((t - r[0]) / ms) * ms;
            return {
                open: (t)=>{
                    const r = run(t);
                    return r ? start(t, r) : NaN;
                },
                close: (t)=>{
                    const r = run(t);
                    return r ? Math.min(start(t, r) + ms, r[1]) : NaN;
                }
            };
        }
        const isIn = (t)=>inside ? inside(t) : calendar.inside(t);
        return {
            open: (t)=>isIn(t) ? open(t) : NaN,
            close: (t)=>isIn(t) ? close(t) : NaN
        };
    }
    if (tf.isdaily && tf.multiplier === 1) {
        return {
            open: (t)=>calendar.inside(t) ? open(t) : NaN,
            close: (t)=>calendar.inside(t) ? close(t) : NaN
        };
    }
    return {
        open,
        close
    };
}
const periodCache = new WeakMap();
function periodsOfChart(chart, timeframe, session, timezone) {
    const s = chartSessions(chart);
    let byTimeframe = periodCache.get(chart);
    if (!byTimeframe) periodCache.set(chart, byTimeframe = new Map());
    let bySession = byTimeframe.get(timeframe);
    if (!bySession) byTimeframe.set(timeframe, bySession = new Map());
    let byZone = bySession.get(session ?? '');
    if (!byZone) bySession.set(session ?? '', byZone = new Map());
    let p = byZone.get(timezone ?? '');
    if (!p) byZone.set(timezone ?? '', p = sessionPeriods(s.bars, chart, timeframe, session, timezone));
    return {
        s,
        p
    };
}
export function periodTime(time, timeframe, chart, session, timezone) {
    const { s, p } = periodsOfChart(chart, timeframe, session, timezone);
    return p.open(time * s.unit);
}
export function periodClose(time, timeframe, chart, session, timezone) {
    const { s, p } = periodsOfChart(chart, timeframe, session, timezone);
    return p.close(time * s.unit);
}
export function tradingDayTime(time, chart) {
    const s = chartSessions(chart);
    return s.bars.tradingDayTime(time * s.unit);
}
export function chartSessionFlags(times, chart) {
    const s = chartSessions(chart);
    return sessionFlags(Array.from(times, (t)=>t * s.unit), s.bars, s.regular);
}
export function resampleSession(bars, timeframe, chart) {
    const s = chartSessions(chart);
    const chartTf = s.bars.chart;
    const tf = info(timeframe || chartTf.period);
    if (tf.period === chartTf.period) {
        const group = bars.map((_, i)=>i);
        return {
            bars,
            group,
            latest: group
        };
    }
    if (in_seconds(tf.period) < in_seconds(chartTf.period)) {
        throw new Error(`resampleSession: timeframe "${tf.period}" is lower than the chart timeframe "${chartTf.period}".`);
    }
    const times = bars.map((b)=>b.time * s.unit);
    const calendar = tf.isdwm ? s.regular : s.bars;
    const starts = times.map((t)=>calendar.timeOf(t, tf.period));
    const dayPeriods = times.map((t, i)=>{
        const at = s.bars.locateBar(t);
        const periods = at ? calendar.calendar.periods(at.date) : [];
        return periods.length ? calendar.timeOf(periods[0][0], tf.period) : starts[i];
    });
    strayPeriods(starts, dayPeriods, times, s.bars, tf.isdwm ? null : in_seconds(tf.period) * 1000);
    const reaches = times.map((t)=>s.bars.closeOf(t, chartTf.period) >= calendar.periodEnd(t, tf.period));
    const { group, latest } = periodsOf(starts, dayPeriods, reaches);
    const after = afterCompletion(group, latest);
    const kept = (_, i)=>!after[i];
    return {
        bars: resample(bars.filter(kept), starts.map((x)=>x / s.unit).filter(kept)).bars,
        group,
        latest
    };
}
export function barTimeAfter(time, count, chart) {
    const s = chartSessions(chart);
    let t = time * s.unit;
    for(let k = 0; k < count && !Number.isNaN(t); k++)t = s.bars.nextBarTime(t);
    return t / s.unit;
}
export function barsUntil(from, to, chart) {
    const s = chartSessions(chart);
    const target = Math.floor(to * s.unit / 1000 + 0.5) * 1000;
    let t = from * s.unit;
    for(let k = 0; k < 100_000; k++){
        const next = s.bars.nextBarTime(t);
        if (Number.isNaN(next)) return NaN;
        if (next > target) return k;
        t = next;
    }
    return NaN;
}
