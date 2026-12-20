import { info, in_seconds } from '../timeframe/index.mjs';
import { TradingCalendar, addDays, dateUtcMs, monthEnd, monthStart, weekStart } from './calendar.mjs';
function unitOf(tf) {
    return {
        unit: tf.isdaily ? 'D' : tf.isweekly ? 'W' : 'M',
        n: tf.multiplier
    };
}
const yearOf = (date)=>Math.floor(date / 10000);
const firstMonday = (year)=>{
    const jan1 = year * 10000 + 101;
    const monday = weekStart(jan1);
    return monday === jan1 ? jan1 : addDays(monday, 7);
};
export class SessionBars {
    calendar;
    chart;
    yearDays = new Map();
    timeframes = new Map();
    constructor(calendar, chartTimeframe){
        this.calendar = calendar;
        this.chart = info(chartTimeframe);
    }
    tradingDaysOf(year) {
        let days = this.yearDays.get(year);
        if (!days) {
            days = [];
            for(let date = year * 10000 + 101; yearOf(date) === year; date = addDays(date, 1)){
                if (this.calendar.isTradingDay(date)) days.push(date);
            }
            this.yearDays.set(year, days);
        }
        return days;
    }
    periodRange(date, unit, n) {
        if (unit === 'D') {
            if (n === 1) return [
                date,
                date
            ];
            const days = this.tradingDaysOf(yearOf(date));
            let k = days.findIndex((d)=>d >= date);
            if (k === -1) return this.periodRange(yearOf(date) * 10000 + 10000 + 101, unit, n);
            k -= k % n;
            return [
                days[k],
                days[Math.min(k + n, days.length) - 1]
            ];
        }
        if (unit === 'W') {
            const monday = weekStart(date);
            const year = yearOf(monday);
            const first = firstMonday(year);
            const next = firstMonday(year + 1);
            const k = Math.round((dateUtcMs(monday) - dateUtcMs(first)) / (7 * 86_400_000));
            const from = addDays(first, (k - k % n) * 7);
            const to = addDays(from, n * 7 - 1);
            return [
                from,
                to < next ? to : addDays(next, -1)
            ];
        }
        const year = yearOf(date);
        const month = Math.floor(date / 100) % 100;
        const firstMonth = month - (month - 1) % n;
        const lastMonth = Math.min(firstMonth + n - 1, 12);
        return [
            monthStart(year * 10000 + firstMonth * 100 + 1),
            monthEnd(year * 10000 + lastMonth * 100 + 1)
        ];
    }
    timeframe(timeframe) {
        let tf = this.timeframes.get(timeframe);
        if (!tf) this.timeframes.set(timeframe, tf = info(timeframe));
        return tf;
    }
    dayStart(date) {
        return this.calendar.periods(date)[0][0];
    }
    dayEnd(date) {
        const p = this.calendar.periods(date);
        return p[p.length - 1][1];
    }
    timeOf(time, timeframe) {
        const tf = this.timeframe(timeframe);
        const at = this.locateBar(time);
        if (!at) return NaN;
        if (tf.isintraday) {
            if (this.chart.isdwm) return time;
            if (this.stray(time)) return NaN;
            const ms = in_seconds(tf.period) * 1000;
            if (this.calendar.barOrigin !== null) return this.calendar.gridStart(time, ms);
            const [start] = this.calendar.periods(at.date)[at.index];
            return start + Math.floor((time - start) / ms) * ms;
        }
        const { unit, n } = unitOf(tf);
        if (unit === 'D' && n === 1 && this.stray(time)) return NaN;
        const [from, to] = this.periodRange(at.date, unit, n);
        const first = this.calendar.firstTradingDay(from, to);
        return first === null ? NaN : this.dayStart(first);
    }
    closeOf(time, timeframe) {
        const tf = this.timeframe(timeframe);
        const at = this.locateBar(time);
        if (!at) return NaN;
        if (tf.isintraday) {
            const [, end] = this.calendar.periods(at.date)[at.index];
            if (this.chart.isdwm) return end;
            if (this.stray(time)) return NaN;
            return this.intradayClose(time, timeframe, end);
        }
        const { unit, n } = unitOf(tf);
        if (unit === 'D' && n === 1 && this.stray(time)) return NaN;
        const [from, to] = this.periodRange(at.date, unit, n);
        if (this.chart.isintraday && (unit !== 'D' || n > 1)) {
            const [nextFrom, nextTo] = this.periodRange(addDays(to, 1), unit, n);
            const first = this.calendar.firstTradingDay(nextFrom, addDays(nextTo, 31));
            return first === null ? NaN : this.dayStart(first);
        }
        const last = this.calendar.lastTradingDay(from, to);
        return last === null ? NaN : this.dayEnd(last);
    }
    tradingDay(time) {
        const at = this.locateBar(time);
        if (!at || this.stray(time)) return null;
        if (this.chart.isdwm) {
            const { unit, n } = unitOf(this.chart);
            const [from, to] = this.periodRange(at.date, unit, n);
            return this.calendar.lastTradingDay(from, to);
        }
        return at.date;
    }
    periodEnd(time, timeframe) {
        const tf = this.timeframe(timeframe);
        const at = this.locateBar(time);
        if (!at) return NaN;
        if (tf.isintraday) {
            const [, end] = this.calendar.periods(at.date)[at.index];
            return this.intradayClose(time, timeframe, end);
        }
        const { unit, n } = unitOf(tf);
        const [from, to] = this.periodRange(at.date, unit, n);
        const last = this.calendar.lastTradingDay(from, to);
        return last === null ? NaN : this.dayEnd(last);
    }
    tradingDayTime(time) {
        const day = this.tradingDay(time);
        return day === null ? NaN : dateUtcMs(day);
    }
    nextBarTime(time) {
        const at = this.locateBar(time);
        if (!at) return NaN;
        if (!this.chart.isdwm) {
            const periods = this.calendar.periods(at.date);
            const [start, end] = periods[at.index];
            const ms = in_seconds(this.chart.period) * 1000;
            const grid = this.calendar.barOrigin !== null;
            const open = (t)=>grid ? this.calendar.gridStart(t, ms) : t;
            const next = grid ? this.calendar.gridStart(time, ms) + ms : start + (Math.floor((time - start) / ms) + 1) * ms;
            if (at.inside && next < end) return next;
            if (at.index + 1 < periods.length) return open(periods[at.index + 1][0]);
            const day = this.calendar.firstTradingDay(addDays(at.date, 1), addDays(at.date, 400));
            return day === null ? NaN : open(this.dayStart(day));
        }
        const { unit, n } = unitOf(this.chart);
        const [, to] = this.periodRange(at.date, unit, n);
        const day = this.calendar.firstTradingDay(addDays(to, 1), addDays(to, 400));
        return day === null ? NaN : this.dayStart(day);
    }
    locateBar(time) {
        const at = this.calendar.locate(time);
        if (this.calendar.barOrigin === null || this.chart.isdwm || at?.inside) return at;
        const ahead = this.calendar.locate(time + in_seconds(this.chart.period) * 1000 - 1);
        return ahead?.inside && this.calendar.periods(ahead.date)[ahead.index][0] > time ? ahead : at;
    }
    intradayClose(time, timeframe, end) {
        const close = this.timeOf(time, timeframe) + in_seconds(this.timeframe(timeframe).period) * 1000;
        return this.calendar.barOrigin !== null ? close : Math.min(close, end);
    }
    stray(time) {
        return !this.chart.isdwm && this.calendar.afterEarlyClose(time);
    }
    inside(time) {
        return this.locateBar(time)?.inside ?? false;
    }
    dayBounds(time) {
        const at = this.locateBar(time);
        return at ? {
            date: at.date,
            start: this.dayStart(at.date),
            end: this.dayEnd(at.date)
        } : null;
    }
}
export function strayPeriods(starts, dayPeriods, times, bars, intradayMs) {
    for(let i = 1; i < starts.length; i++){
        if (!bars.stray(times[i])) continue;
        if (Number.isNaN(starts[i])) {
            const run = Number.isNaN(dayPeriods[i - 1]) && times[i] < starts[i - 1] + (intradayMs ?? 0);
            starts[i] = intradayMs === null || run ? starts[i - 1] : times[i];
        }
        dayPeriods[i] = NaN;
    }
}
export function sessionFlags(times, bars, regular) {
    const n = times.length;
    const flag = ()=>new Array(n).fill(false);
    const out = {
        isfirstbar: flag(),
        islastbar: flag(),
        ismarket: flag(),
        ispremarket: flag(),
        ispostmarket: flag(),
        isfirstbar_regular: flag(),
        islastbar_regular: flag()
    };
    const chart = bars.chart;
    let previousPeriod = '';
    let previousRegular = '';
    for(let i = 0; i < n; i++){
        const t = times[i];
        if (chart.isdwm) {
            for (const k of [
                'isfirstbar',
                'islastbar',
                'ismarket',
                'isfirstbar_regular',
                'islastbar_regular'
            ])out[k][i] = true;
            continue;
        }
        const at = bars.locateBar(t);
        if (!at) {
            previousPeriod = previousRegular = '';
            continue;
        }
        const close = bars.closeOf(t, chart.period);
        const [, end] = bars.calendar.periods(at.date)[at.index];
        const period = `${at.date}/${at.index}`;
        const [start] = bars.calendar.periods(at.date)[at.index];
        const barMs = in_seconds(chart.period) * 1000;
        out.isfirstbar[i] = i === 0 ? t - start < barMs : period !== previousPeriod;
        const stray = bars.stray(t);
        out.islastbar[i] = !stray && close >= end;
        const regularPeriods = regular.calendar.periods(at.date);
        const open = Math.max(t, start);
        const r = regularPeriods.findIndex(([s, e])=>s <= open && open < e);
        const market = r !== -1;
        out.ismarket[i] = market || regular.stray(t);
        if (!market && regularPeriods.length) {
            out.ispremarket[i] = t < regularPeriods[0][0];
            out.ispostmarket[i] = t >= regularPeriods[regularPeriods.length - 1][1];
        }
        const regularPeriod = market ? `${at.date}/${r}` : '';
        out.isfirstbar_regular[i] = market && (i === 0 ? t - regularPeriods[r][0] < barMs : regularPeriod !== previousRegular);
        out.islastbar_regular[i] = market && close >= regularPeriods[r][1];
        previousPeriod = period;
        previousRegular = regularPeriod;
    }
    return out;
}
