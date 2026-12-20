const MS_PER_SECOND = 1000;
const MS_PER_DAY = 86_400_000;
const MAX_OFFSET_SECONDS = 18 * 3600;
const OFFSET_NOTATION = /^(?:UTC|GMT)(?:([+-])(\d{1,2})(?::?(\d{2})(?::?(\d{2}))?)?)?$/;
const REJECTED_NAMES = new Set([
    'EST',
    'MST',
    'HST'
]);
let canonicalNames;
function hasTimeZoneCase(name) {
    if (name.split('/').some((segment)=>!/^[A-Z]/.test(segment))) return false;
    canonicalNames ??= new Map(Intl.supportedValuesOf('timeZone').map((n)=>[
            n.toLowerCase(),
            n
        ]));
    const canonical = canonicalNames.get(name.toLowerCase());
    return canonical === undefined || canonical === name;
}
const MS_PER_HOUR = 3_600_000;
const MAX_CACHED_HOURS = 100_000;
const MAX_CACHED_DAYS = 100_000;
const zones = new Map();
function resolveZone(timezone) {
    let zone = zones.get(timezone);
    if (zone) return zone;
    const invalid = ()=>new RangeError(`Invalid time zone "${timezone}": use UTC/GMT offset notation ("UTC-5", "GMT+0530") or an IANA name ("America/New_York")`);
    const m = OFFSET_NOTATION.exec(timezone);
    if (m) {
        const [, sign, h = '0', mi = '0', s] = m;
        const minutes = Number(mi);
        const seconds = s === undefined ? 0 : Number(s);
        if (minutes > 59 || seconds > 59 || s !== undefined && h.length !== 2) throw invalid();
        const offsetSeconds = Number(h) * 3600 + minutes * 60 + seconds;
        if (offsetSeconds > MAX_OFFSET_SECONDS) throw invalid();
        zone = {
            kind: 'fixed',
            offsetMs: (sign === '-' ? -offsetSeconds : offsetSeconds) * MS_PER_SECOND
        };
    } else {
        if (REJECTED_NAMES.has(timezone) || !hasTimeZoneCase(timezone)) throw invalid();
        let format;
        try {
            format = new Intl.DateTimeFormat('en-US', {
                timeZone: timezone,
                hourCycle: 'h23',
                year: 'numeric',
                month: 'numeric',
                day: 'numeric',
                hour: 'numeric',
                minute: 'numeric',
                second: 'numeric'
            });
        } catch  {
            throw invalid();
        }
        zone = {
            kind: 'iana',
            format,
            dayStarts: new Map(),
            hours: new Map()
        };
    }
    zones.set(timezone, zone);
    return zone;
}
const DAYS_PER_BLOCK = 3;
const LAST_BLOCK_DAY = 100_000_000 - DAYS_PER_BLOCK;
function formattedDayStart(zone, day) {
    let offset = zone.dayStarts.get(day);
    if (offset === undefined) {
        offset = formattedOffset(zone.format, day * MS_PER_DAY);
        zone.dayStarts.set(day, offset);
    }
    return offset;
}
function dayStartOffset(zone, day) {
    const cached = zone.dayStarts.get(day);
    if (cached !== undefined) return cached;
    if (zone.dayStarts.size >= MAX_CACHED_DAYS) zone.dayStarts.clear();
    if (!(Math.abs(day) <= LAST_BLOCK_DAY)) return formattedDayStart(zone, day);
    const first = Math.floor(day / DAYS_PER_BLOCK) * DAYS_PER_BLOCK;
    const offset = formattedDayStart(zone, first);
    if (offset !== formattedDayStart(zone, first + DAYS_PER_BLOCK)) return formattedDayStart(zone, day);
    for(let d = first + 1; d < first + DAYS_PER_BLOCK; d++)zone.dayStarts.set(d, offset);
    return offset;
}
function offsetAt(zone, time) {
    if (zone.kind === 'fixed') return zone.offsetMs;
    const day = Math.floor(time / MS_PER_DAY);
    const start = dayStartOffset(zone, day);
    if (start === dayStartOffset(zone, day + 1)) return start;
    const hour = Math.floor(time / MS_PER_HOUR);
    let offset = zone.hours.get(hour);
    if (offset === undefined) {
        const first = formattedOffset(zone.format, hour * MS_PER_HOUR);
        const last = formattedOffset(zone.format, hour * MS_PER_HOUR + MS_PER_HOUR - MS_PER_SECOND);
        offset = first === last ? first : null;
        if (zone.hours.size >= MAX_CACHED_HOURS) zone.hours.clear();
        zone.hours.set(hour, offset);
    }
    return offset ?? formattedOffset(zone.format, time);
}
function formattedOffset(format, time) {
    const wholeSecond = Math.floor(time / 1000) * 1000;
    const f = {};
    for (const part of format.formatToParts(wholeSecond)){
        if (part.type !== 'literal') f[part.type] = Number(part.value);
    }
    const local = Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second);
    return local - wholeSecond;
}
export function zoneOffset(time, timezone) {
    return offsetAt(resolveZone(timezone), time);
}
const MAX_DATE_MS = 8.64e15;
export function civilFromDays(days) {
    const z = days + 719_468;
    const era = Math.floor(z / 146_097);
    const dayOfEra = z - era * 146_097;
    const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365);
    const dayOfYear = dayOfEra - (yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
    const mp = Math.floor((5 * dayOfYear + 2) / 153);
    const month = mp < 10 ? mp + 3 : mp - 9;
    return {
        year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
        month,
        day: dayOfYear - Math.floor((153 * mp + 2) / 5) + 1
    };
}
export function zonedFields(time, timezone) {
    const wall = time + offsetAt(resolveZone(timezone), time);
    if (!(Math.abs(wall) <= MAX_DATE_MS)) {
        return {
            year: NaN,
            month: NaN,
            day: NaN,
            hour: NaN,
            minute: NaN,
            second: NaN,
            dayOfWeek: NaN
        };
    }
    const ms = Math.trunc(wall);
    const days = Math.floor(ms / MS_PER_DAY);
    const inDay = ms - days * MS_PER_DAY;
    const { year, month, day } = civilFromDays(days);
    return {
        year,
        month,
        day,
        hour: Math.floor(inDay / MS_PER_HOUR),
        minute: Math.floor(inDay / 60_000) % 60,
        second: Math.floor(inDay / MS_PER_SECOND) % 60,
        dayOfWeek: ((days + 4) % 7 + 7) % 7 + 1
    };
}
export function civilToUnix(year, month, day, hour = 0, minute = 0, second = 0) {
    const gregorian = Date.UTC(year, month - 1, day, hour, minute, second);
    if (year >= 1583 && year < 275_760 && month >= 1 && month < 13) return gregorian;
    const d = new Date(Date.UTC(year, month - 1, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    if (y > 1582 || y === 1582 && (m > 10 || m === 10 && day >= 15)) return gregorian;
    const a = Math.floor((14 - m) / 12);
    const yy = y + 4800 - a;
    const mm = m + 12 * a - 3;
    const jdn = 1 + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - 32083;
    const days = jdn - 2440588 + (day - 1);
    return days * MS_PER_DAY + Date.UTC(1970, 0, 1, hour, minute, second);
}
export function zonedToUnix(timezone, year, month, day, hour = 0, minute = 0, second = 0, earlier = false) {
    const zone = resolveZone(timezone);
    const local = civilToUnix(year, month, day, hour, minute, second);
    if (zone.kind === 'fixed') return local - zone.offsetMs;
    const before = offsetAt(zone, local - MS_PER_DAY);
    const after = offsetAt(zone, local + MS_PER_DAY);
    if (before === after) return local - before;
    const withBefore = local - before;
    const withAfter = local - after;
    const beforeFits = local - offsetAt(zone, withBefore) === withBefore;
    const afterFits = local - offsetAt(zone, withAfter) === withAfter;
    if (beforeFits && afterFits) return earlier ? Math.min(withBefore, withAfter) : Math.max(withBefore, withAfter);
    return afterFits ? withAfter : withBefore;
}
