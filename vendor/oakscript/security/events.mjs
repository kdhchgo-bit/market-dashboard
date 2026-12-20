import * as timeframeCore from '../timeframe/index.mjs';
const DAY = 86_400_000;
const FIRST_MONDAY = 4 * DAY;
export function utcPeriod(time, tf) {
    const info = timeframeCore.info(tf);
    if (info.isticks) return [
        time,
        time
    ];
    if (info.ismonthly) {
        const d = new Date(time);
        const months = d.getUTCFullYear() * 12 + d.getUTCMonth();
        const first = months - (months % info.multiplier + info.multiplier) % info.multiplier;
        return [
            Date.UTC(Math.floor(first / 12), first % 12, 1),
            Date.UTC(Math.floor((first + info.multiplier) / 12), (first + info.multiplier) % 12, 1)
        ];
    }
    if (info.isweekly) {
        const span = 7 * DAY * info.multiplier;
        const start = Math.floor((time - FIRST_MONDAY) / span) * span + FIRST_MONDAY;
        return [
            start,
            start + span
        ];
    }
    const span = timeframeCore.in_seconds(tf) * 1000;
    const start = Math.floor(time / span) * span;
    return [
        start,
        start + span
    ];
}
export function eventsOnBars(opens, closes, tf, events, options = {}) {
    const n = opens.length;
    const out = new Array(n).fill(NaN);
    if (!n) return out;
    const arrivals = events.map((e)=>{
        const [start, end] = utcPeriod(e.time, tf);
        let lo = 0;
        let hi = n;
        while(lo < hi){
            const mid = lo + hi >> 1;
            if (options.lookahead ? closes[mid] > start : closes[mid] >= end) hi = mid;
            else lo = mid + 1;
        }
        const before = lo === 0 && (options.lookahead ? start : end) <= opens[0] - (closes[0] - opens[0]);
        return {
            at: lo,
            before,
            value: e.value
        };
    });
    if (options.gaps) {
        for (const a of arrivals)if (a.at < n && !a.before) out[a.at] = a.value;
        return out;
    }
    let k = 0;
    let value = NaN;
    for(let i = 0; i < n; i++){
        while(k < arrivals.length && arrivals[k].at <= i)value = arrivals[k++].value;
        out[i] = value;
    }
    return out;
}
