import { linreg as linregSeries } from '../ta/index.mjs';
import { RunningSum, isNa } from '../ta/running-sum.mjs';
import { checkSumLength, checkWindowLength } from '../ta/limits.mjs';
import { seededRandom } from '../math/index.mjs';
export function whenCalled(called, fn, ...sources) {
    const bars = [];
    for(let i = 0; i < called.length; i++)if (called[i]) bars.push(i);
    const result = fn(...sources.map((s)=>bars.map((i)=>s[i] ?? NaN)));
    const out = new Array(called.length).fill(NaN);
    bars.forEach((bar, k)=>{
        out[bar] = result[k];
    });
    return out;
}
function twoSeriesSite(test) {
    let prevA = NaN;
    let prevB = NaN;
    return (a, b)=>{
        const result = test(a, b, prevA, prevB);
        if (!Number.isNaN(a) && !Number.isNaN(b)) {
            prevA = a;
            prevB = b;
        }
        return result;
    };
}
export function crossover() {
    return twoSeriesSite((a, b, pa, pb)=>a > b && pa <= pb);
}
export function crossunder() {
    return twoSeriesSite((a, b, pa, pb)=>a < b && pa >= pb);
}
function twoSeriesByBarSite(test) {
    let bar = NaN;
    let prevA = NaN;
    let prevB = NaN;
    let lastA = NaN;
    let lastB = NaN;
    return (barIndex, a, b)=>{
        if (barIndex !== bar) {
            if (!Number.isNaN(lastA)) {
                prevA = lastA;
                prevB = lastB;
            }
            lastA = NaN;
            lastB = NaN;
            bar = barIndex;
        }
        const result = test(a, b, prevA, prevB);
        if (!Number.isNaN(a) && !Number.isNaN(b)) {
            lastA = a;
            lastB = b;
        }
        return result;
    };
}
export function crossoverByBar() {
    return twoSeriesByBarSite((a, b, pa, pb)=>a > b && pa <= pb);
}
export function crossunderByBar() {
    return twoSeriesByBarSite((a, b, pa, pb)=>a < b && pa >= pb);
}
export function barssince() {
    let count = NaN;
    return (condition)=>{
        if (condition && !Number.isNaN(condition)) count = 0;
        else if (!Number.isNaN(count)) count++;
        return count;
    };
}
export function cross() {
    let side = 0;
    return (a, b)=>{
        if (Number.isNaN(a) || Number.isNaN(b)) return false;
        const result = side < 0 && a > b || side > 0 && a < b;
        if (a < b) side = -1;
        else if (a > b) side = 1;
        return result;
    };
}
const SCANNED_WINDOW = 32;
class KeptCalls {
    isLowest;
    values = [];
    bars = [];
    tree = null;
    leaves = 0;
    constructor(isLowest){
        this.isLowest = isLowest;
    }
    add(barIndex, value) {
        if (!Number.isFinite(value)) return;
        const last = this.values.length - 1;
        if (last >= 0 && this.bars[last] === barIndex) this.values[last] = value;
        else {
            this.values.push(value);
            this.bars.push(barIndex);
        }
        if (this.tree) this.update(this.values.length - 1);
    }
    best(count) {
        const last = this.values.length - 1;
        if (last < 0 || !(count >= 1)) return -1;
        if (count > SCANNED_WINDOW) return this.bestOf(Math.max(0, Math.floor(last - count) + 1), last);
        let best = last;
        for(let k = last - 1; k >= 0 && k > last - count; k--){
            if (this.isLowest ? this.values[k] < this.values[best] : this.values[k] > this.values[best]) best = k;
        }
        return best;
    }
    better(a, b) {
        if (a < 0) return b;
        if (b < 0) return a;
        const va = this.values[a];
        const vb = this.values[b];
        if (this.isLowest ? va < vb : va > vb) return a;
        if (this.isLowest ? vb < va : vb > va) return b;
        return a > b ? a : b;
    }
    bestOf(first, last) {
        if (!this.tree) this.build();
        const tree = this.tree;
        let best = -1;
        for(let l = first + this.leaves, r = last + this.leaves + 1; l < r; l >>= 1, r >>= 1){
            if (l & 1) best = this.better(best, tree[l++]);
            if (r & 1) best = this.better(best, tree[--r]);
        }
        return best;
    }
    build() {
        const n = this.values.length;
        let leaves = 1;
        while(leaves < 2 * n)leaves *= 2;
        const tree = new Int32Array(2 * leaves).fill(-1);
        for(let k = 0; k < n; k++)tree[leaves + k] = k;
        for(let i = leaves - 1; i >= 1; i--)tree[i] = this.better(tree[2 * i], tree[2 * i + 1]);
        this.tree = tree;
        this.leaves = leaves;
    }
    update(k) {
        if (k >= this.leaves) return this.build();
        const tree = this.tree;
        tree[this.leaves + k] = k;
        for(let i = this.leaves + k >> 1; i >= 1; i >>= 1)tree[i] = this.better(tree[2 * i], tree[2 * i + 1]);
    }
}
function extremeByBarSite(isLowest, offsets) {
    const kept = new KeptCalls(isLowest);
    const name = (isLowest ? 'lowest' : 'highest') + (offsets ? 'bars' : '');
    return (barIndex, value, length)=>{
        checkWindowLength(name, length, barIndex);
        kept.add(barIndex, value);
        const len = Math.trunc(length);
        if (barIndex < len - 1) return NaN;
        const best = kept.best(len);
        if (best < 0) return NaN;
        return offsets ? -(barIndex - kept.bars[best]) : kept.values[best];
    };
}
function extremeSite(isLowest) {
    const site = extremeByBarSite(isLowest, false);
    let calls = 0;
    return (value, length, barIndex)=>site(barIndex ?? calls++, value, length);
}
export function lowest() {
    return extremeSite(true);
}
export function highest() {
    return extremeSite(false);
}
export function lowestByBar() {
    return extremeByBarSite(true, false);
}
export function highestByBar() {
    return extremeByBarSite(false, false);
}
export function lowestbars() {
    return extremeByBarSite(true, true);
}
export function highestbars() {
    return extremeByBarSite(false, true);
}
function pivotSite(isLowest) {
    const kept = new KeptCalls(isLowest);
    return (barIndex, value, leftbars, rightbars)=>{
        kept.add(barIndex, value);
        const left = Math.trunc(leftbars);
        const right = Math.trunc(rightbars);
        if (!(barIndex >= left + right)) return NaN;
        const best = kept.best(left + right + 1);
        return best >= 0 && kept.bars[best] === barIndex - right ? kept.values[best] : NaN;
    };
}
export function pivothigh() {
    return pivotSite(false);
}
export function pivotlow() {
    return pivotSite(true);
}
export function linreg() {
    let ring = [];
    return (barIndex, value, length, offset = 0)=>{
        const len = Math.floor(length);
        if (ring.length !== len + 1) ring = new Array(len + 1).fill(0);
        ring[barIndex % (len + 1)] = value;
        if (barIndex < len - 1) return NaN;
        const window = Array.from({
            length: len
        }, (_, k)=>ring[(barIndex - len + 1 + k) % (len + 1)]);
        return linregSeries(window, len, offset)[len - 1];
    };
}
function loopSumSite(name, squares) {
    const running = new RunningSum();
    const runningSq = new RunningSum();
    const fn = name === 'sum' ? 'math.sum' : `ta.${name}`;
    let lastBar = NaN;
    let pending = false;
    return (barIndex, value, length)=>{
        const len = Math.floor(length);
        checkSumLength(fn, len, barIndex);
        if (!(len >= 1)) throw new Error(`callsite.${name}: length must be at least 1 (got ${length})`);
        if (barIndex !== lastBar) {
            if (pending) {
                running.commit();
                if (squares) runningSq.commit();
            }
            pending = false;
            lastBar = barIndex;
        }
        if (isNa(value)) {
            pending = false;
            return [
                running.stepNa(len),
                squares ? runningSq.stepNa(len) : NaN
            ];
        }
        const x = value;
        const out = [
            running.step(x, len),
            squares ? runningSq.step(x * x, len) : NaN
        ];
        pending = true;
        return out;
    };
}
export function sum() {
    const site = loopSumSite('sum', false);
    return (barIndex, value, length)=>site(barIndex, value, length)[0];
}
export function sma() {
    const site = loopSumSite('sma', false);
    return (barIndex, value, length)=>site(barIndex, value, length)[0] / Math.floor(length);
}
export function stdev() {
    const site = loopSumSite('stdev', true);
    return (barIndex, value, length, biased = true)=>{
        const len = Math.floor(length);
        const [s, sq] = site(barIndex, value, length);
        const mean = s / len;
        const variance = biased ? sq / len - mean * mean : sq / (len - 1) - mean * s / (len - 1);
        if (!biased && len <= 1) return NaN;
        return Number.isNaN(variance) ? NaN : variance > 0 ? Math.sqrt(variance) : 0;
    };
}
export function random(seed) {
    return seededRandom(seed);
}
