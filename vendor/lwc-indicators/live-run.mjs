import { taCore, resetDrawings, restoreDrawingCheckpoint, saveDrawingCheckpoint, setDrawingBar } from '../oakscript/index.mjs';
import { packPointLists, packRunState, packedSeriesMode } from './packed-series.mjs';
const LAST_BAR_FIELDS = new Set([
    'lastBarConfirmed',
    'lastBarNew',
    'realtime',
    'now'
]);
function sameChart(a, b, functions = true) {
    const keys = new Set([
        ...Object.keys(a),
        ...Object.keys(b)
    ]);
    for (const k of keys){
        if (LAST_BAR_FIELDS.has(k)) continue;
        const x = a[k];
        const y = b[k];
        if (!functions && typeof x === 'function' && typeof y === 'function') continue;
        if (!Object.is(x, y)) return false;
    }
    return true;
}
function sameValues(a, b) {
    if (a === undefined || b === undefined) return a === b;
    return a.length === b.length && a.every((v, k)=>Object.is(v, b[k]));
}
const FIELDS = 6;
function copyBars(bars, n, copy, from) {
    let values = copy;
    if (values.length < n * FIELDS) {
        values = new Float64Array((n + Math.max(64, n >> 3)) * FIELDS);
        values.set(copy.subarray(0, from * FIELDS));
    }
    for(let i = from; i < n; i++){
        const b = bars[i];
        const o = i * FIELDS;
        values[o] = b.time;
        values[o + 1] = b.open;
        values[o + 2] = b.high;
        values[o + 3] = b.low;
        values[o + 4] = b.close;
        values[o + 5] = b.volume ?? NaN;
    }
    return values;
}
function sameBars(copy, bars, count) {
    for(let i = 0; i < count; i++){
        const b = bars[i];
        const o = i * FIELDS;
        if (!Object.is(copy[o], b.time) || !Object.is(copy[o + 1], b.open) || !Object.is(copy[o + 2], b.high) || !Object.is(copy[o + 3], b.low) || !Object.is(copy[o + 4], b.close) || !Object.is(copy[o + 5], b.volume ?? NaN)) {
            return false;
        }
    }
    return true;
}
export function createBarRun(study, chart = {}) {
    let state = null;
    let lastChart = chart;
    let confirmed = 0;
    let copy = new Float64Array(0);
    let saved = null;
    const copyVars = study.copyVars ?? ((v)=>({
            ...v
        }));
    const packed = packedSeriesMode();
    const limits = study.drawings;
    let lastKey;
    let lastData;
    const save = (s)=>({
            vars: copyVars(s.vars),
            lists: s.lists.map((l)=>l.length),
            drawings: limits ? saveDrawingCheckpoint() : null
        });
    return {
        get fullRunReason () {
            return study.fullRunReason?.(lastChart) ?? null;
        },
        update (bars, next = lastChart) {
            const n = bars.length;
            const key = study.key?.(bars, next);
            const data = study.data?.(bars, next);
            let resume = state !== null && saved !== null && n > confirmed && key === lastKey && sameValues(data, lastData) && sameChart(lastChart, next, !study.data) && !study.fullRunReason?.(next) && sameBars(copy, bars, confirmed);
            lastChart = next;
            lastKey = key;
            lastData = data;
            let from = 0;
            try {
                if (resume) {
                    const s = state;
                    s.vars = copyVars(saved.vars);
                    s.lists.forEach((list, k)=>{
                        list.length = saved.lists[k];
                    });
                    resume = study.prepare?.(s, bars, next, confirmed) ?? true;
                }
                if (resume) {
                    if (saved.drawings) restoreDrawingCheckpoint(saved.drawings);
                    from = confirmed;
                } else {
                    if (limits) resetDrawings(limits);
                    state = study.init(bars, next);
                    confirmed = 0;
                }
                const s = state;
                for(let i = from; i < n; i++){
                    if (i === n - 1 && !(resume && i === from)) {
                        saved = save(s);
                        confirmed = i;
                    }
                    if (limits) setDrawingBar(i, i === n - 1);
                    study.bar(s, i, bars);
                    if (i < n - 1) {
                        const steps = s.steps;
                        for(let k = 0; k < steps.length; k++)steps[k].commit();
                    }
                }
                if (n === 0) {
                    saved = save(s);
                    confirmed = 0;
                }
                for (const out of s.series)out.length = n;
                if (packed && from === 0) {
                    packRunState(s);
                    packPointLists(s);
                }
                copy = copyBars(bars, confirmed, copy, Math.min(from, confirmed));
                return Object.assign(study.result(s, bars, next), {
                    from
                });
            } catch (e) {
                state = null;
                saved = null;
                throw e;
            } finally{
                if (limits) setDrawingBar(null);
            }
        }
    };
}
export function fullResult(r) {
    const { from: _from, ...rest } = r;
    return rest;
}
const BAR_SOURCES = new Set([
    'open',
    'high',
    'low',
    'close',
    'hl2',
    'hlc3',
    'ohlc4',
    'hlcc4',
    'volume'
]);
export function isBarSource(src) {
    return BAR_SOURCES.has(src);
}
export function barSource(src) {
    switch(src){
        case 'open':
            return (b)=>b.open;
        case 'high':
            return (b)=>b.high;
        case 'low':
            return (b)=>b.low;
        case 'hl2':
            return (b)=>(b.high + b.low) / 2;
        case 'hlc3':
            return (b)=>(b.high + b.low + b.close) / 3;
        case 'ohlc4':
            return (b)=>(b.open + b.high + b.low + b.close) / 4;
        case 'hlcc4':
            return (b)=>(b.high + b.low + b.close * 2) / 4;
        case 'volume':
            return (b)=>b.volume ?? NaN;
        default:
            return (b)=>b.close;
    }
}
export class PivotStep {
    isHigh;
    values = [];
    bars = [];
    base = 0;
    queue = [];
    head = 0;
    pendingValue = NaN;
    pendingBar = -1;
    left;
    right;
    constructor(left, right, isHigh){
        this.isHigh = isHigh;
        this.left = Math.trunc(left);
        this.right = Math.trunc(right);
    }
    better(a, b) {
        return this.isHigh ? a > b : a < b;
    }
    at(pos) {
        return this.values[pos - this.base];
    }
    step(bar, value) {
        const kept = value !== undefined && value !== null && Number.isFinite(value);
        this.pendingValue = kept ? value : NaN;
        this.pendingBar = kept ? bar : -1;
        const committed = this.base + this.values.length;
        const count = committed + (kept ? 1 : 0);
        if (!(bar >= this.left + this.right) || count === 0) return NaN;
        const first = count - 1 - Math.max(0, this.left + this.right);
        let h = this.head;
        while(h < this.queue.length && this.queue[h] < first)h++;
        let bestValue;
        let bestBar;
        if (h < this.queue.length && (!kept || this.better(this.at(this.queue[h]), value))) {
            bestValue = this.at(this.queue[h]);
            bestBar = this.bars[this.queue[h] - this.base];
        } else if (kept) {
            bestValue = value;
            bestBar = bar;
        } else {
            return NaN;
        }
        return bestBar === bar - this.right ? bestValue : NaN;
    }
    commit() {
        if (this.pendingBar >= 0) {
            const v = this.pendingValue;
            const pos = this.base + this.values.length;
            this.values.push(v);
            this.bars.push(this.pendingBar);
            while(this.queue.length > this.head && !this.better(this.at(this.queue[this.queue.length - 1]), v))this.queue.pop();
            this.queue.push(pos);
            const keep = Math.max(0, this.left + this.right) + 1;
            const first = pos + 1 - keep;
            while(this.head < this.queue.length && this.queue[this.head] < first)this.head++;
            if (this.values.length > keep * 2 + 1024) {
                const drop = this.values.length - keep;
                this.values = this.values.slice(drop);
                this.bars = this.bars.slice(drop);
                this.base += drop;
            }
            if (this.head > 1024 && this.head * 2 > this.queue.length) {
                this.queue = this.queue.slice(this.head);
                this.head = 0;
            }
        }
        this.pendingBar = -1;
    }
}
export function liveAlertStates(decls, times, lastFlags) {
    return decls.map((d, k)=>({
            ...d,
            triggered: !!lastFlags[k],
            times: times[k].slice()
        }));
}
export class WindowExtreme {
    lowest;
    vals = [];
    ids = [];
    head = 0;
    kept = 0;
    bars = 0;
    pending = NaN;
    stepped = false;
    len;
    constructor(lowest, length){
        this.lowest = lowest;
        (lowest ? taCore.lowest : taCore.highest)([], length);
        this.len = Math.trunc(length);
    }
    replaces(a, b) {
        if (this.lowest) return a > b || a === b && !(Object.is(a, -0) && Object.is(b, 0));
        return a < b || a === b && !(Object.is(a, 0) && Object.is(b, -0));
    }
    step(value) {
        this.stepped = true;
        this.pending = value;
        const own = Number.isFinite(value);
        const total = this.kept + (own ? 1 : 0);
        if (this.bars < this.len - 1 || total === 0) return NaN;
        const from = total - this.len;
        let h = this.head;
        while(h < this.ids.length && this.ids[h] < from)h++;
        if (h >= this.ids.length) return value;
        const q = this.vals[h];
        if (!own) return q;
        return this.lowest ? Math.min(q, value) : Math.max(q, value);
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.bars++;
        const v = this.pending;
        if (!Number.isFinite(v)) return;
        const id = this.kept++;
        while(this.vals.length > this.head && this.replaces(this.vals[this.vals.length - 1], v)){
            this.vals.pop();
            this.ids.pop();
        }
        this.vals.push(v);
        this.ids.push(id);
        while(this.ids[this.head] < this.kept - this.len)this.head++;
        if (this.head > 1024 && this.head * 2 > this.ids.length) {
            this.vals = this.vals.slice(this.head);
            this.ids = this.ids.slice(this.head);
            this.head = 0;
        }
    }
}
export class WindowSum {
    values = [];
    p = new Float64Array(16);
    n = 0;
    q = new Float64Array(16);
    qn = 0;
    last = NaN;
    next = NaN;
    pending = NaN;
    stepped = false;
    len;
    constructor(length){
        this.len = Math.floor(length);
    }
    add(x) {
        let q = this.q;
        const n = this.qn;
        let i = 0;
        for(let j = 0; j < n; j++){
            let y = q[j];
            if (Math.abs(x) < Math.abs(y)) {
                const t = x;
                x = y;
                y = t;
            }
            const hi = x + y;
            const lo = y - (hi - x);
            if (lo !== 0) q[i++] = lo;
            x = hi;
        }
        if (i === q.length) {
            const grown = new Float64Array(q.length * 2);
            grown.set(q);
            this.q = q = grown;
        }
        q[i] = x;
        this.qn = i + 1;
    }
    round() {
        const p = this.q;
        let n = this.qn;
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
    step(value) {
        this.stepped = true;
        if (!(this.len >= 1)) {
            this.pending = NaN;
            this.next = NaN;
            return NaN;
        }
        if (value === undefined || value === null || !Number.isFinite(value)) {
            this.pending = NaN;
            this.next = this.last;
            return this.last;
        }
        if (this.q.length < this.p.length) this.q = new Float64Array(this.p.length);
        const p = this.p;
        const q = this.q;
        for(let j = 0; j < this.n; j++)q[j] = p[j];
        this.qn = this.n;
        const count = this.values.length;
        if (count >= this.len) this.add(-this.values[count - this.len]);
        this.add(value);
        this.pending = value;
        this.next = count + 1 >= this.len ? this.round() : NaN;
        return this.next;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.last = this.next;
        if (Number.isNaN(this.pending)) return;
        const p = this.p;
        this.p = this.q;
        this.n = this.qn;
        this.q = p;
        this.values.push(this.pending);
        if (this.values.length > this.len * 2 + 1024) this.values = this.values.slice(-this.len);
    }
}
export class WindowSma extends WindowSum {
    div;
    constructor(length){
        taCore.sma([], length);
        super(length);
        this.div = Math.floor(length);
    }
    step(value) {
        return super.step(value) / this.div;
    }
}
export class WindowStdev {
    sums;
    squares;
    len;
    constructor(length){
        taCore.stdev([], length);
        this.len = Math.floor(length);
        this.sums = new WindowSum(length);
        this.squares = new WindowSum(length);
    }
    variance(value) {
        const sum = this.sums.step(value);
        const sq = this.squares.step(value === undefined || value === null || !Number.isFinite(value) ? NaN : value * value);
        if (this.len <= 0) return NaN;
        const mean = sum / this.len;
        return sq / this.len - mean * mean;
    }
    step(value) {
        const v = this.variance(value);
        return Number.isNaN(v) ? NaN : v > 0 ? Math.sqrt(v) : 0;
    }
    commit() {
        this.sums.commit();
        this.squares.commit();
    }
}
export class WindowVwma {
    num;
    den;
    len;
    constructor(length){
        taCore.vwma([], length, []);
        this.len = Math.floor(length);
        this.num = new WindowSum(length);
        this.den = new WindowSum(length);
    }
    step(value, volume) {
        const num = this.num.step(value * volume) / this.len;
        const den = this.den.step(volume) / this.len;
        return den === 0 || Number.isNaN(den) ? NaN : num / den;
    }
    commit() {
        this.num.commit();
        this.den.commit();
    }
}
export class AlmaStep {
    weights = [];
    len;
    values = [];
    pending = NaN;
    stepped = false;
    constructor(length, offset = 0.85, sigma = 6, floor = false){
        taCore.alma([], length, offset, sigma, floor);
        this.len = length;
        const m = floor ? Math.floor(offset * (length - 1)) : offset * (length - 1);
        const s = length / sigma;
        let weightSum = 0;
        for(let i = 0; i < length; i++){
            const weight = Math.exp(-1 * Math.pow(i - m, 2) / (2 * Math.pow(s, 2)));
            this.weights.push(weight);
            weightSum += weight;
        }
        for(let i = 0; i < length; i++)this.weights[i] /= weightSum;
    }
    step(value) {
        this.stepped = true;
        this.pending = value;
        const len = this.len;
        const n = this.values.length;
        if (n + 1 < len) return NaN;
        let almaValue = 0;
        for(let j = 0; j < len; j++)almaValue += (j === len - 1 ? value : this.values[n - len + 1 + j]) * this.weights[j];
        return almaValue;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.values.push(this.pending);
        if (this.values.length > this.len * 2 + 1024) this.values = this.values.slice(-this.len);
    }
}
export class LinregStep {
    offset;
    buf;
    count = 0;
    pending = NaN;
    stepped = false;
    len;
    sumX;
    sumX2;
    constructor(length, offset = 0){
        this.offset = offset;
        taCore.linreg([], length, offset);
        this.len = Math.floor(length);
        this.buf = new Float64Array(Math.max(this.len, 1) * 2);
        let sumX = 0;
        let sumX2 = 0;
        for(let j = 0; j < this.len; j++){
            sumX += j + 1;
            sumX2 += (j + 1) * (j + 1);
        }
        this.sumX = sumX;
        this.sumX2 = sumX2;
    }
    step(value) {
        this.stepped = true;
        this.pending = value;
        const len = this.len;
        if (this.count + 1 < len) return NaN;
        const buf = this.buf;
        const start = (this.count + 1) % len;
        let sumY = 0;
        let sumXY = 0;
        for(let j = 0; j < len - 1; j++){
            const y = buf[start + j];
            sumY += y;
            sumXY += (j + 1) * y;
        }
        sumY += value;
        sumXY += len * value;
        const sumX = this.sumX;
        const slope = (len * sumXY - sumX * sumY) / (len * this.sumX2 - sumX * sumX);
        const intercept = sumY / len - slope * sumX / len + slope;
        return intercept + slope * (len - 1 - this.offset);
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        const len = this.len;
        const pos = this.count % len;
        this.buf[pos] = this.pending;
        this.buf[pos + len] = this.pending;
        this.count++;
    }
}
