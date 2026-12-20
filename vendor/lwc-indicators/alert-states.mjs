export function alertStates(decls, bars, flags) {
    return decls.map((d, k)=>{
        const f = flags[k] ?? [];
        const times = [];
        for(let i = 0; i < bars.length; i++)if (f[i]) times.push(bars[i].time);
        return {
            ...d,
            triggered: !!f[bars.length - 1],
            times
        };
    });
}
export function crossedOver(a, b) {
    const at = (x, i)=>typeof x === 'number' ? x : x[i] ?? NaN;
    const out = [];
    for(let i = 0; i < a.length; i++){
        const v = a[i] ?? NaN, w = at(b, i), pv = i > 0 ? a[i - 1] ?? NaN : NaN, pw = i > 0 ? at(b, i - 1) : NaN;
        out.push(v > w && pv <= pw);
    }
    return out;
}
export function crossedUnder(a, b) {
    const at = (x, i)=>typeof x === 'number' ? x : x[i] ?? NaN;
    const out = [];
    for(let i = 0; i < a.length; i++){
        const v = a[i] ?? NaN, w = at(b, i), pv = i > 0 ? a[i - 1] ?? NaN : NaN, pw = i > 0 ? at(b, i - 1) : NaN;
        out.push(v < w && pv >= pw);
    }
    return out;
}
