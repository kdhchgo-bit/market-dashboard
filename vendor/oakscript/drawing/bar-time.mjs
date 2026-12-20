export function barInterval(bars) {
    const counts = new Map();
    let best = 0;
    let bestCount = 0;
    for(let i = 1; i < bars.length; i++){
        const d = bars[i].time - bars[i - 1].time;
        if (!(d > 0)) continue;
        const c = (counts.get(d) ?? 0) + 1;
        counts.set(d, c);
        if (c > bestCount || c === bestCount && d < best) {
            best = d;
            bestCount = c;
        }
    }
    return best;
}
export function barTime(bars, index, interval) {
    const n = bars.length;
    if (n === 0 || index < 0 || !Number.isInteger(index)) return NaN;
    if (index < n) return bars[index].time;
    return bars[n - 1].time + (index - (n - 1)) * (interval ?? barInterval(bars));
}
