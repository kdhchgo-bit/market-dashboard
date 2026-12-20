import { civilFromDays, zoneOffset, zonedToUnix } from '../time/timezone.mjs';
import { parsePineSession } from '../time/session.mjs';
export const toDateNum = (y, m, d)=>y * 10000 + m * 100 + d;
const utcOf = (date)=>Date.UTC(Math.floor(date / 10000), Math.floor(date / 100) % 100 - 1, date % 100);
const MS_PER_DAY = 86_400_000;
const MAX_DAY = 100_000_000;
function dayOf(date) {
    let y = Math.floor(date / 10000);
    const m = Math.floor(date / 100) % 100;
    if (!(y >= 100 && m >= 1 && m <= 12)) return utcOf(date) / MS_PER_DAY;
    if (m <= 2) y--;
    const era = Math.floor(y / 400);
    const yearOfEra = y - era * 400;
    const dayOfYear = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + date % 100 - 1;
    const day = era * 146_097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear - 719_468;
    return Math.abs(day) <= MAX_DAY ? day : NaN;
}
function dateOf(day) {
    if (!(Math.abs(day) <= MAX_DAY)) return NaN;
    const { year, month, day: d } = civilFromDays(day);
    return toDateNum(year, month, d);
}
export const addDays = (date, n)=>dateOf(dayOf(date) + n);
export const weekdayOf = (date)=>((dayOf(date) + 4) % 7 + 7) % 7 + 1;
export const dateUtcMs = utcOf;
function parseTime(token, spec) {
    const m = /^(\d{2})(\d{2})(?:F(\d*))?$/.exec(token.trim());
    if (!m) throw new SyntaxError(`Invalid session "${spec}"`);
    return {
        minutes: Number(m[1]) * 60 + Number(m[2]),
        offset: m[3] === undefined ? undefined : Number(m[3] || 1)
    };
}
function parsePeriods(text, spec) {
    if (text.trim() === '24x7') return [
        {
            start: 0,
            end: 1440,
            startOffset: 0,
            endOffset: 0
        }
    ];
    return text.split(',').map((p)=>{
        const [a = '', b = ''] = p.split('-');
        const s = parseTime(a, spec);
        const e = parseTime(b, spec);
        if (s.minutes === 0 && e.minutes === 0 && s.offset === undefined && e.offset === undefined) {
            return {
                start: 0,
                end: 1440,
                startOffset: 0,
                endOffset: 0
            };
        }
        return {
            start: s.minutes,
            end: e.minutes,
            startOffset: s.offset ?? (e.minutes <= s.minutes ? 1 : 0),
            endOffset: e.offset ?? 0
        };
    });
}
function pineVersion(text, from) {
    const ranges = parsePineSession(text);
    if (ranges === null) throw new SyntaxError(`Session "${text}" is the symbol session`);
    const byDay = Array.from({
        length: 8
    }, ()=>[]);
    for (const { start, end, days, startDays } of ranges){
        const period = start === 0 && end === 0 ? {
            start: 0,
            end: 1440,
            startOffset: 0,
            endOffset: 0
        } : startDays !== undefined ? {
            start,
            end,
            startOffset: startDays,
            endOffset: 0
        } : end === 0 ? {
            start,
            end: 1440,
            startOffset: 0,
            endOffset: 0
        } : {
            start,
            end,
            startOffset: end <= start ? 1 : 0,
            endOffset: 0
        };
        for (const d of days)byDay[d].push(period);
    }
    return {
        from,
        periods: [],
        days: byDay.map((p)=>p.length > 0),
        byDay
    };
}
function parseVersion(text, from, spec, rule) {
    if (rule === 'pine') return pineVersion(text, from);
    if (text.includes('|')) {
        const byDay = Array.from({
            length: 8
        }, ()=>[]);
        for (const section of text.split('|').filter((part)=>part.trim())){
            const one = parseVersion(section, from, spec, rule);
            one.days.forEach((on, d)=>{
                if (on) byDay[d] = one.periods;
            });
        }
        return {
            from,
            periods: [],
            days: byDay.map((p)=>p.length > 0),
            byDay
        };
    }
    const [periodText = '', dayText] = text.trim().split(':');
    const periods = parsePeriods(periodText, spec);
    const allDays = periodText.trim() === '24x7';
    const digits = dayText ?? (allDays ? '1234567' : '23456');
    if (!/^[1-7]+$/.test(digits)) throw new SyntaxError(`Invalid session days in "${spec}"`);
    const days = new Array(8).fill(false);
    for (const d of digits)days[Number(d)] = true;
    return {
        from,
        periods,
        days
    };
}
export class TradingCalendar {
    timezone;
    versions;
    corrections = new Map();
    holidays;
    cache = new Map();
    days = new Map();
    pine;
    lastTime = NaN;
    lastAt = null;
    barOrigin;
    constructor(timezone, spec, rule = 'symbol', dayPlacement = false){
        this.timezone = timezone;
        this.pine = rule === 'pine' && dayPlacement;
        this.barOrigin = spec.barOrigin ?? null;
        const [first = '', ...changes] = spec.session.split('#');
        this.versions = [
            parseVersion(first, 0, spec.session, rule)
        ];
        for (const change of changes){
            const m = /^(\d{8})\/(.+)$/.exec(change.trim());
            if (!m) throw new SyntaxError(`Invalid session change in "${spec.session}"`);
            this.versions.push(parseVersion(m[2], Number(m[1]), spec.session, rule));
        }
        for (const part of (spec.corrections ?? '').split(';').filter((p)=>p.trim())){
            const i = part.lastIndexOf(':');
            const text = part.slice(0, i).trim();
            const periods = text === 'dayoff' ? null : parsePeriods(text, part);
            for (const date of part.slice(i + 1).split(','))this.corrections.set(Number(date), periods);
        }
        const holidays = Array.isArray(spec.holidays) ? spec.holidays : (spec.holidays ?? '').split(',');
        this.holidays = new Set(holidays.filter((h)=>h.trim()).map(Number));
    }
    periods(date) {
        let out = this.cache.get(date);
        if (out) return out;
        let periods = [];
        const correction = this.corrections.get(date);
        if (correction !== undefined) {
            periods = correction ?? [];
        } else if (!this.holidays.has(date)) {
            const version = this.versionOf(date);
            if (version.byDay) periods = version.byDay[weekdayOf(date)];
            else if (version.days[weekdayOf(date)]) periods = version.periods;
        }
        const y = Math.floor(date / 10000);
        const m = Math.floor(date / 100) % 100;
        const d = date % 100;
        const at = (dd, minutes, earlier = false)=>zonedToUnix(this.timezone, y, m, dd, Math.floor(minutes / 60), minutes % 60, 0, earlier);
        out = periods.map((p)=>this.pine ? [
                at(d - p.startOffset, p.start, true),
                at(d - p.endOffset, p.end - 1, true) + 60_000
            ] : [
                at(d - p.startOffset, p.start),
                at(d - p.endOffset, p.end)
            ]);
        if (this.pine && out.length > 1) out = [
            [
                Math.min(...out.map((p)=>p[0])),
                Math.max(...out.map((p)=>p[1]))
            ]
        ];
        this.cache.set(date, out);
        return out;
    }
    versionOf(date) {
        let k = this.versions.length - 1;
        while(k >= 0 && !(this.versions[k].from <= date))k--;
        return this.versions[k];
    }
    gridStart(time, ms) {
        const origin = this.barOrigin ?? 0;
        const local = Math.floor((time + zoneOffset(time, this.timezone)) / MS_PER_DAY);
        const anchorOf = (day)=>{
            const { year, month, day: d } = civilFromDays(day);
            return zonedToUnix(this.timezone, year, month, d, Math.floor(origin / 60), origin % 60);
        };
        let anchor = anchorOf(local);
        if (anchor > time) anchor = anchorOf(local - 1);
        return anchor + Math.floor((time - anchor) / ms) * ms;
    }
    isTradingDay(date) {
        return this.periods(date).length > 0;
    }
    afterEarlyClose(time) {
        const at = this.locate(time);
        if (!at || at.inside || !this.corrections.get(at.date)) return false;
        const version = this.versionOf(at.date);
        const usual = version.byDay ? version.byDay[weekdayOf(at.date)] : version.days[weekdayOf(at.date)] ? version.periods : [];
        const y = Math.floor(at.date / 10000);
        const m = Math.floor(at.date / 100) % 100;
        const d = at.date % 100;
        return usual.some((p)=>zonedToUnix(this.timezone, y, m, d - p.startOffset, Math.floor(p.start / 60), p.start % 60) <= time && time < zonedToUnix(this.timezone, y, m, d - p.endOffset, Math.floor(p.end / 60), p.end % 60));
    }
    locate(time) {
        if (time !== this.lastTime) {
            this.lastAt = this.search(time);
            this.lastTime = time;
        }
        const at = this.lastAt;
        return at && {
            date: at.date,
            index: at.index,
            inside: at.inside
        };
    }
    search(time) {
        const wall = time + zoneOffset(time, this.timezone);
        const local = dayOf(dateOf(Math.abs(wall) <= MAX_DAY * MS_PER_DAY ? Math.floor(Math.trunc(wall) / MS_PER_DAY) : NaN));
        for(let k = 0; k <= 5; k++){
            const { date, periods } = this.dayAt(local + k);
            const index = periods.findIndex(([s, e])=>s <= time && time < e);
            if (index !== -1) return {
                date,
                index,
                inside: true
            };
        }
        for(let k = 5; k >= -7; k--){
            const { date, periods } = this.dayAt(local + k);
            let index = periods.length - 1;
            while(index >= 0 && !(periods[index][0] <= time))index--;
            if (index !== -1) return {
                date,
                index,
                inside: false
            };
        }
        return null;
    }
    dayAt(day) {
        let at = this.days.get(day);
        if (!at) {
            const date = dateOf(day);
            at = {
                date,
                periods: this.periods(date)
            };
            this.days.set(day, at);
        }
        return at;
    }
    firstTradingDay(from, to) {
        for(let date = from; date <= to; date = addDays(date, 1))if (this.isTradingDay(date)) return date;
        return null;
    }
    lastTradingDay(from, to) {
        for(let date = to; date >= from; date = addDays(date, -1))if (this.isTradingDay(date)) return date;
        return null;
    }
}
export const weekStart = (date)=>addDays(date, -((weekdayOf(date) + 5) % 7));
export const monthStart = (date)=>Math.floor(date / 100) * 100 + 1;
export const monthEnd = (date)=>addDays(monthStart(addDays(monthStart(date), 32)), -1);
