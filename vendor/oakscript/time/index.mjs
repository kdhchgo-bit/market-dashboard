import { zonedFields, zonedToUnix } from './timezone.mjs';
import { parseDateString } from './datestring.mjs';
import { inSession as sessionContains } from './session.mjs';
export function now() {
    return Date.now();
}
export function timestamp(first, ...rest) {
    if (typeof first === 'string') {
        if (rest.length === 0) return parseDateString(first);
        const f = (v)=>v === undefined || v === null || Number.isNaN(v) ? 0 : v;
        const [year, month, day, hour, minute, second] = rest;
        return zonedToUnix(first, f(year), f(month), f(day), f(hour), f(minute), f(second));
    }
    const [month, day, hour, minute, second] = rest;
    return new Date(first, month - 1, day, hour || 0, minute || 0, second || 0).getTime();
}
function field(time, timezone, pick) {
    return pick(zonedFields(Number.isNaN(time) ? 0 : time, timezone));
}
export function year(time, timezone) {
    return field(time, timezone, (f)=>f.year);
}
export function month(time, timezone) {
    return field(time, timezone, (f)=>f.month);
}
export function dayofmonth(time, timezone) {
    return field(time, timezone, (f)=>f.day);
}
export function dayofweek(time, timezone) {
    return field(time, timezone, (f)=>f.dayOfWeek);
}
export function weekofyear(time, timezone) {
    return field(time, timezone, (f)=>{
        const date = Date.UTC(f.year, f.month - 1, f.day);
        const mondayBased = (f.dayOfWeek + 5) % 7;
        const thursday = new Date(date + (3 - mondayBased) * 86_400_000);
        const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
        return 1 + Math.floor((thursday.getTime() - yearStart) / (7 * 86_400_000));
    });
}
export function hour(time, timezone) {
    return field(time, timezone, (f)=>f.hour);
}
export function minute(time, timezone) {
    return field(time, timezone, (f)=>f.minute);
}
export function second(time, timezone) {
    return field(time, timezone, (f)=>f.second);
}
export function inSession(time, session, timezone, barMs) {
    return sessionContains(time, session, timezone, barMs);
}
