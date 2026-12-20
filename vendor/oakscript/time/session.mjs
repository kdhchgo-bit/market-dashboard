import { zoneOffset, zonedFields, zonedToUnix } from './timezone.mjs';
const MINUTES_PER_DAY = 1440;
const WEEKDAYS = [
    2,
    3,
    4,
    5,
    6
];
const ALL_DAYS = [
    1,
    2,
    3,
    4,
    5,
    6,
    7
];
function invalid(session) {
    return new SyntaxError(`Invalid session "${session}": expected "HHMM-HHMM[,HHMM-HHMM...][:days][|...]"`);
}
function parseRanges(text, session) {
    if (!text) return [];
    const entries = text.split(',');
    if (entries.length > 1 && entries[entries.length - 1] === '') entries.pop();
    return entries.map((entry)=>{
        const f = /^(\d{4})F-(\d{4})$/.exec(entry);
        if (f) {
            const minutes = (hhmm)=>Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(2, 4));
            const [start, end] = [
                minutes(f[1]),
                minutes(f[2])
            ];
            if (start >= MINUTES_PER_DAY || end >= MINUTES_PER_DAY) throw invalid(session);
            return [
                start,
                end,
                1
            ];
        }
        if (!/^\d{4}-\d{4}$/.test(entry)) throw invalid(session);
        let start = Number(entry.slice(0, 2)) * 60 + Number(entry.slice(2, 4));
        let end = Number(entry.slice(5, 7)) * 60 + Number(entry.slice(7, 9));
        if (start >= MINUTES_PER_DAY) {
            const endOfRun = end || MINUTES_PER_DAY;
            if (!(start - MINUTES_PER_DAY < endOfRun && endOfRun <= start && start < 2 * MINUTES_PER_DAY)) throw invalid(session);
        }
        start %= MINUTES_PER_DAY;
        end %= MINUTES_PER_DAY;
        return [
            start,
            end
        ];
    });
}
function parseDays(text, session) {
    if (!/^[1-7]+$/.test(text)) throw invalid(session);
    return new Set([
        ...text
    ].map(Number));
}
const parsed = new Map();
const range = (start, end, days, startDays)=>startDays === undefined ? {
        start,
        end,
        days
    } : {
        start,
        end,
        days,
        startDays
    };
export function parsePineSession(session) {
    const cached = parsed.get(session);
    if (cached !== undefined) return cached;
    const spec = session.trim();
    let out;
    if (!spec || !/^\d/.test(spec)) {
        out = null;
    } else if (spec === '24x7') {
        out = [
            {
                start: 0,
                end: 0,
                days: new Set(ALL_DAYS)
            }
        ];
    } else if (!/[:,|]/.test(spec)) {
        out = parseRanges(spec, session).map(([start, end, startDays])=>range(start, end, new Set(ALL_DAYS), startDays));
    } else {
        const sections = spec.split('|');
        if (sections.length > 1 && sections[sections.length - 1] === '') sections.pop();
        const items = sections.map((section)=>{
            const parts = section.split(':');
            if (parts.length > 2) throw invalid(session);
            const ranges = parseRanges(parts[0], session);
            const days = parts.length === 1 || parts[1] === '' ? null : parseDays(parts[1], session);
            return {
                ranges,
                days
            };
        });
        if (items.filter((it)=>it.days === null).length > 1) throw invalid(session);
        const own = items.map(()=>new Set());
        const claimed = new Set();
        for(let i = items.length - 1; i >= 0; i--){
            const days = items[i].days;
            if (days === null) continue;
            for (const d of days)if (!claimed.has(d)) own[i].add(d);
            for (const d of days)claimed.add(d);
        }
        items.forEach((it, i)=>{
            if (it.days === null) {
                for (const d of WEEKDAYS)if (!claimed.has(d)) own[i].add(d);
            }
        });
        out = items.flatMap((it, i)=>own[i].size ? it.ranges.map(([start, end, startDays])=>range(start, end, own[i], startDays)) : []);
    }
    parsed.set(session, out);
    return out;
}
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const CHANGE_WINDOW = 36 * MS_PER_HOUR;
function clockChangeNear(time, timezone) {
    let lo = time - CHANGE_WINDOW;
    let hi = time + CHANGE_WINDOW;
    const before = zoneOffset(lo, timezone);
    const after = zoneOffset(hi, timezone);
    if (before === after) return null;
    while(hi - lo > MS_PER_MINUTE){
        const mid = Math.floor((lo + hi) / 2 / MS_PER_MINUTE) * MS_PER_MINUTE;
        if (zoneOffset(mid, timezone) === before) lo = mid;
        else hi = mid;
    }
    return {
        at: hi,
        before,
        after
    };
}
export function inSession(time, session, timezone, barMs) {
    return sessionRun(time, session, timezone, barMs) !== null;
}
export function sessionRun(time, session, timezone, barMs) {
    if (Number.isNaN(time)) return null;
    const ranges = parsePineSession(session);
    if (ranges === null) throw new Error(`Session "${session}" is the symbol session: it needs the chart session (time(timeframe, session) in a script)`);
    const change = clockChangeNear(time, timezone);
    const f = zonedFields(time, timezone);
    const minute = f.hour * 60 + f.minute;
    const nextDay = f.dayOfWeek % 7 + 1;
    for (const { start, end: rawEnd, days, startDays } of ranges){
        if (startDays !== undefined) {
            for(let k = 0; k <= startDays + 1; k++){
                const endDay = Date.UTC(f.year, f.month - 1, f.day + k);
                if (!days.has(new Date(endDay).getUTCDay() + 1)) continue;
                const d = new Date(endDay);
                const at = (dayShift, minutes)=>zonedToUnix(timezone, d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate() - dayShift, Math.floor(minutes / 60), minutes % 60);
                const from = at(startDays, start);
                const to = at(0, rawEnd);
                if (time >= from && time < to) return [
                    from,
                    to
                ];
            }
            continue;
        }
        if (start === rawEnd) {
            if (days.has(start === 0 || minute < start ? f.dayOfWeek : nextDay)) {
                const from = time - (minute - start + MINUTES_PER_DAY) % MINUTES_PER_DAY * MS_PER_MINUTE - f.second * 1000 - time % 1000;
                return [
                    from,
                    from + MS_PER_DAY
                ];
            }
            continue;
        }
        const end = rawEnd === 0 ? MINUTES_PER_DAY : rawEnd;
        const overnight = start > end;
        if (!change) {
            const midnight = time - minute * MS_PER_MINUTE - f.second * 1000 - time % 1000;
            if (!overnight) {
                if (minute >= start && minute < end && days.has(f.dayOfWeek)) return [
                    midnight + start * MS_PER_MINUTE,
                    midnight + end * MS_PER_MINUTE
                ];
            } else {
                if (minute >= start && days.has(nextDay)) return [
                    midnight + start * MS_PER_MINUTE,
                    midnight + (end + MINUTES_PER_DAY) * MS_PER_MINUTE
                ];
                if (minute < end && days.has(f.dayOfWeek)) return [
                    midnight + (start - MINUTES_PER_DAY) * MS_PER_MINUTE,
                    midnight + end * MS_PER_MINUTE
                ];
            }
            continue;
        }
        const changeWall = change.at + change.before;
        const place = (naive)=>naive < changeWall ? naive - change.before : naive - change.after;
        const today = Math.floor((time + change.before) / MS_PER_DAY);
        for(let day = today - 1; day <= today + 1; day++){
            if (!days.has((day + 4) % 7 + 1)) continue;
            const from = day * MS_PER_DAY + (overnight ? start - MINUTES_PER_DAY : start) * MS_PER_MINUTE;
            const to = day * MS_PER_DAY + end * MS_PER_MINUTE;
            if (to === changeWall) {
                if (time >= from - change.after && time < to - change.after) return [
                    from - change.after,
                    to - change.after
                ];
                continue;
            }
            if (time >= place(from) && time < place(to)) return [
                place(from),
                place(to)
            ];
            const repeated = change.at + change.after;
            if (change.after < change.before && to < changeWall && to > repeated) {
                if (time >= Math.max(from, repeated) - change.after && time < to - change.after) return [
                    place(from),
                    to - change.after
                ];
            }
        }
        if (barMs !== undefined && change.after < change.before) {
            const day = Math.floor(changeWall / MS_PER_DAY) - 1;
            const wallMinute = (changeWall - (day + 1) * MS_PER_DAY) / MS_PER_MINUTE;
            if ((start === wallMinute || end === wallMinute) && days.has((day + 4) % 7 + 1)) {
                const from = day * MS_PER_DAY + (overnight ? start - MINUTES_PER_DAY : start) * MS_PER_MINUTE - change.before;
                const to = day * MS_PER_DAY + end * MS_PER_MINUTE - change.before;
                const shift = change.before - change.after;
                if (time >= from + shift && time < to + shift && time >= to + barMs) return [
                    from + shift,
                    to + shift
                ];
            }
        }
    }
    return null;
}
