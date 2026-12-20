export function resample(bars, periodStart) {
    const out = [];
    const group = [];
    bars.forEach((b, i)=>{
        const start = periodStart[i];
        const last = out[out.length - 1];
        if (!last || last.time !== start) {
            out.push({
                time: start,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume ?? NaN
            });
        } else {
            last.high = Math.max(last.high, b.high);
            last.low = Math.min(last.low, b.low);
            last.close = b.close;
            last.volume = (last.volume ?? 0) + (b.volume ?? NaN);
        }
        group.push(out.length - 1);
    });
    return {
        bars: out,
        group
    };
}
export function periodsOf(starts, dayPeriods, reaches) {
    const n = starts.length;
    const group = [];
    starts.forEach((s, i)=>group.push(i === 0 ? 0 : group[i - 1] + (s !== starts[i - 1] ? 1 : 0)));
    const latest = [];
    starts.forEach((s, i)=>{
        let done = i === 0 ? -1 : latest[i - 1];
        if (i > 0 && group[i] !== group[i - 1]) done = Math.max(done, group[i] - 1);
        const ends = i < n - 1 ? starts[i + 1] !== s || dayPeriods[i + 1] !== dayPeriods[i] : true;
        if (ends && reaches[i]) done = Math.max(done, group[i]);
        latest.push(done);
    });
    return {
        group,
        latest
    };
}
export function afterCompletion(group, latest) {
    return group.map((g, i)=>i > 0 && group[i - 1] === g && latest[i - 1] >= g);
}
export function mapToChart(values, group, latest, lookahead, gaps) {
    return group.map((g, i)=>{
        if (lookahead) {
            const first = i === 0 || group[i - 1] !== g;
            return gaps && !first ? NaN : values[g] ?? NaN;
        }
        const done = latest[i];
        if (done < 0 || gaps && i > 0 && latest[i - 1] === done) return NaN;
        return values[done] ?? NaN;
    });
}
export function heikinAshi(bars) {
    const out = [];
    bars.forEach((b, i)=>{
        const close = (b.open + b.high + b.low + b.close) / 4;
        const prev = out[i - 1];
        const open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
        out.push({
            time: b.time,
            open,
            high: Math.max(b.high, open, close),
            low: Math.min(b.low, open, close),
            close,
            volume: b.volume
        });
    });
    return out;
}
