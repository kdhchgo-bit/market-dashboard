import { checkSumLength } from './limits.mjs';
export function isNa(v) {
    return v === undefined || v === null || !Number.isFinite(v);
}
function addExact(p, x) {
    let i = 0;
    for(let j = 0; j < p.length; j++){
        let y = p[j];
        if (Math.abs(x) < Math.abs(y)) {
            const t = x;
            x = y;
            y = t;
        }
        const hi = x + y;
        const lo = y - (hi - x);
        if (lo !== 0) p[i++] = lo;
        x = hi;
    }
    p.length = i;
    p.push(x);
}
function roundExact(p) {
    let n = p.length;
    if (n === 0) return 0;
    let hi = p[--n];
    while(n > 0){
        const x = hi;
        const y = p[--n];
        hi = x + y;
        const lo = y - (hi - x);
        if (lo !== 0) {
            if (n > 0 && (lo < 0 && p[n - 1] < 0 || lo > 0 && p[n - 1] > 0)) {
                const y2 = lo * 2;
                const x2 = hi + y2;
                if (y2 === x2 - hi) hi = x2;
            }
            break;
        }
    }
    return hi;
}
export class RunningSum {
    values = [];
    partials = [];
    keptLength = 0;
    stepLength = 0;
    stepX = NaN;
    stepPartials = [];
    resizedByLength = new Map();
    resizedSinceCommit = 0;
    resized(len) {
        const cached = this.resizedByLength.get(len);
        if (cached) return cached.slice();
        const values = this.values;
        const n = values.length;
        const p = this.partials.slice();
        const kept = Math.min(this.keptLength, n);
        const want = Math.min(len, n);
        if (want < kept) for(let k = n - kept; k < n - want; k++)addExact(p, -values[k]);
        else for(let k = n - kept - 1; k >= n - want; k--)addExact(p, values[k]);
        if (this.resizedSinceCommit++ > 0) this.resizedByLength.set(len, p.slice());
        return p;
    }
    step(x, length) {
        const n = this.values.length;
        const p = this.resized(length - 1);
        addExact(p, x);
        this.stepPartials = p;
        this.stepLength = Math.min(length, n + 1);
        this.stepX = x;
        return n + 1 >= length ? roundExact(p) : NaN;
    }
    stepNa(length) {
        const n = this.values.length;
        const p = this.resized(length);
        this.stepPartials = p;
        this.stepLength = Math.min(length, n);
        this.stepX = NaN;
        return n > 0 && n >= length ? roundExact(p) : NaN;
    }
    commit() {
        if (!Number.isNaN(this.stepX)) this.values.push(this.stepX);
        this.keptLength = this.stepLength;
        this.partials = this.stepPartials;
        this.resizedSinceCommit = 0;
        if (this.resizedByLength.size > 0) this.resizedByLength.clear();
    }
}
function sumWindows(source, lengthAt) {
    const out = new Array(source.length);
    const sum = new RunningSum();
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        const len = lengthAt(i);
        out[i] = isNa(v) ? sum.stepNa(len) : sum.step(v, len);
        sum.commit();
    }
    return out;
}
export function runningSum(source, length) {
    const len = Math.floor(length);
    const n = source.length;
    const out = new Array(n);
    if (!(len >= 1)) return out.fill(NaN);
    const values = [];
    const p = new FixedPartials();
    let last = NaN;
    for(let i = 0; i < n; i++){
        const v = source[i];
        if (!isNa(v)) {
            const count = values.length;
            if (count >= len) p.add(-values[count - len]);
            p.add(v);
            values.push(v);
            last = count + 1 >= len ? p.round() : NaN;
        }
        out[i] = last;
    }
    return out;
}
class FixedPartials {
    p = new Float64Array(64);
    n = 0;
    add(x) {
        const p = this.p;
        const n = this.n;
        let i = 0;
        for(let j = 0; j < n; j++){
            let y = p[j];
            if (Math.abs(x) < Math.abs(y)) {
                const t = x;
                x = y;
                y = t;
            }
            const hi = x + y;
            const lo = y - (hi - x);
            if (lo !== 0) p[i++] = lo;
            x = hi;
        }
        if (i === p.length) {
            const grown = new Float64Array(p.length * 2);
            grown.set(p);
            this.p = grown;
        }
        this.p[i] = x;
        this.n = i + 1;
    }
    round() {
        const p = this.p;
        let n = this.n;
        if (n === 0) return 0;
        let hi = p[--n];
        while(n > 0){
            const x = hi;
            const y = p[--n];
            hi = x + y;
            const lo = y - (hi - x);
            if (lo !== 0) {
                if (n > 0 && (lo < 0 && p[n - 1] < 0 || lo > 0 && p[n - 1] > 0)) {
                    const y2 = lo * 2;
                    const x2 = hi + y2;
                    if (y2 === x2 - hi) hi = x2;
                }
                break;
            }
        }
        return hi;
    }
}
function seriesLengths(lengths, count, name) {
    if (lengths.length < count) {
        throw new Error(`${name}: the length series has ${lengths.length} values for ${count} bars`);
    }
    return Array.from({
        length: count
    }, (_, i)=>{
        const len = Math.floor(lengths[i]);
        checkSumLength(name, len, i);
        if (!(len >= 1)) throw new Error(`${name}: length must be at least 1 (bar ${i}: ${lengths[i]})`);
        return len;
    });
}
export function runningSumSeries(source, lengths, name = 'math.sum') {
    const lens = seriesLengths(lengths, source.length, name);
    return sumWindows(source, (i)=>lens[i]);
}
function varianceFromSums(source, sumOf, lengthAt, biased) {
    const squares = Array.from({
        length: source.length
    }, (_, i)=>{
        const v = source[i];
        return isNa(v) ? NaN : v * v;
    });
    const sums = sumOf(source);
    const sumSquares = sumOf(squares);
    return sums.map((sum, i)=>{
        const len = lengthAt(i);
        const mean = sum / len;
        const sq = sumSquares[i];
        return biased ? sq / len - mean * mean : sq / (len - 1) - mean * sum / (len - 1);
    });
}
export function runningVariance(source, length, biased) {
    const len = Math.floor(length);
    return varianceFromSums(source, (src)=>runningSum(src, len), ()=>len, biased);
}
export function runningVarianceSeries(source, lengths, biased, name = 'ta.variance') {
    const lens = seriesLengths(lengths, source.length, name);
    return varianceFromSums(source, (src)=>sumWindows(src, (i)=>lens[i]), (i)=>lens[i], biased);
}
