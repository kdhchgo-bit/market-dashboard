const PACKED = Symbol.for('lightweight-charts-indicators/packed-series');
function isPoint(p) {
    if (p === null || typeof p !== 'object' || Array.isArray(p) || Object.getPrototypeOf(p) !== Object.prototype) return false;
    let k = 0;
    for(const f in p){
        if (k === 0 && f !== 'time') return false;
        if (k === 1) return f === 'value' && typeof p.time === 'number' && typeof p.value === 'number';
        k++;
    }
    return false;
}
class Columns {
    kind = 'none';
    n = 0;
    time;
    value;
    has;
    extra = {};
    items = [];
    constructor(capacity){
        const cap = Math.max(16, capacity);
        this.time = new Float64Array(cap);
        this.value = new Float64Array(cap);
        this.has = new Uint8Array(cap);
    }
    grow(size) {
        if (size <= this.value.length) return;
        const cap = Math.max(size, this.value.length + (this.value.length >> 1));
        const t = new Float64Array(cap);
        t.set(this.time.subarray(0, this.n));
        const v = new Float64Array(cap);
        v.set(this.value.subarray(0, this.n));
        const h = new Uint8Array(cap);
        h.set(this.has.subarray(0, this.n));
        this.time = t;
        this.value = v;
        this.has = h;
    }
    get(i) {
        if (this.kind === 'any') return this.items[i];
        if (i >= this.n || !this.has[i]) return undefined;
        if (this.kind === 'numbers') return this.value[i];
        const p = {
            time: this.time[i],
            value: this.value[i]
        };
        for(const k in this.extra){
            const x = this.extra[k][i];
            if (x !== undefined) p[k] = x;
        }
        return p;
    }
    toAny() {
        const items = new Array(this.n);
        for(let i = 0; i < this.n; i++)if (this.has[i]) items[i] = this.get(i);
        this.kind = 'any';
        this.items = items;
        this.time = new Float64Array(0);
        this.value = new Float64Array(0);
        this.has = new Uint8Array(0);
        this.extra = {};
    }
    set(i, p) {
        if (this.kind === 'none' && p !== undefined) this.kind = isPoint(p) ? 'points' : typeof p === 'number' ? 'numbers' : 'any';
        const fits = this.kind === 'any' || p === undefined || (this.kind === 'points' ? isPoint(p) : typeof p === 'number');
        if (!fits) this.toAny();
        if (this.kind === 'any') {
            this.items[i] = p;
            if (i >= this.n) this.n = i + 1;
            return;
        }
        if (i >= this.n) {
            this.grow(i + 1);
            this.has.fill(0, this.n, i);
            this.n = i + 1;
        }
        this.has[i] = p === undefined ? 0 : 1;
        for(const k in this.extra){
            const list = this.extra[k];
            if (i < list.length) list[i] = undefined;
        }
        if (p === undefined) return;
        if (this.kind === 'numbers') {
            this.value[i] = p;
            return;
        }
        const q = p;
        this.time[i] = q.time;
        this.value[i] = q.value;
        for(const k in q){
            if (k === 'time' || k === 'value') continue;
            const x = q[k];
            if (x !== undefined) (this.extra[k] ??= [])[i] = x;
        }
    }
    setLength(len) {
        if (this.kind === 'any') {
            this.items.length = len;
            this.n = len;
            return;
        }
        if (len < this.n) {
            for(const k in this.extra){
                const list = this.extra[k];
                if (list.length > len) list.length = len;
            }
        } else if (len > this.n) {
            this.grow(len);
            this.has.fill(0, this.n, len);
        }
        this.n = len;
    }
    copy(a, b) {
        const out = new Columns(Math.max(0, b - a));
        out.kind = this.kind;
        out.n = Math.max(0, b - a);
        if (this.kind === 'any') {
            out.items = this.items.slice(a, b);
            return out;
        }
        out.time.set(this.time.subarray(a, b));
        out.value.set(this.value.subarray(a, b));
        out.has.set(this.has.subarray(a, b));
        for(const k in this.extra)out.extra[k] = this.extra[k].slice(a, b);
        return out;
    }
}
const isIndex = (p)=>typeof p === 'string' && p !== '' && String(+p >>> 0) === p;
function bound(x, n, fallback) {
    if (x === undefined) return fallback;
    const v = Math.trunc(Number(x)) || 0;
    return v < 0 ? Math.max(0, n + v) : Math.min(v, n);
}
const read = (cols, i)=>cols.get(i);
function view(cols) {
    const slice = (start, end)=>{
        const a = bound(start, cols.n, 0);
        return view(cols.copy(a, Math.max(a, bound(end, cols.n, cols.n))));
    };
    return new Proxy([], {
        get (target, prop, receiver) {
            if (prop === 'length') return cols.n;
            if (prop === PACKED) return cols;
            if (prop === 'slice') return slice;
            if (isIndex(prop)) return read(cols, +prop);
            return Reflect.get(target, prop, receiver);
        },
        set (target, prop, value) {
            if (prop === 'length') {
                cols.setLength(value);
                return true;
            }
            if (isIndex(prop)) {
                cols.set(+prop, value);
                return true;
            }
            return Reflect.set(target, prop, value);
        },
        has (target, prop) {
            if (isIndex(prop)) return +prop < cols.n && (cols.kind === 'any' ? +prop in cols.items : cols.has[+prop] === 1);
            return Reflect.has(target, prop);
        },
        getOwnPropertyDescriptor (target, prop) {
            if (prop === 'length') return {
                value: cols.n,
                writable: true,
                enumerable: false,
                configurable: false
            };
            if (isIndex(prop)) {
                const i = +prop;
                const present = i < cols.n && (cols.kind === 'any' ? i in cols.items : cols.has[i] === 1);
                return present ? {
                    value: read(cols, i),
                    writable: true,
                    enumerable: true,
                    configurable: true
                } : undefined;
            }
            return Reflect.getOwnPropertyDescriptor(target, prop);
        },
        ownKeys (target) {
            const keys = [];
            for(let i = 0; i < cols.n; i++)if (cols.kind === 'any' ? i in cols.items : cols.has[i] === 1) keys.push(String(i));
            for (const k of Reflect.ownKeys(target))if (!isIndex(k)) keys.push(k);
            return keys;
        },
        deleteProperty (target, prop) {
            if (isIndex(prop)) {
                const i = +prop;
                if (cols.kind === 'any') delete cols.items[i];
                else if (i < cols.n) cols.set(i, undefined);
                return true;
            }
            return Reflect.deleteProperty(target, prop);
        }
    });
}
let packed = false;
export function setPackedSeries(on) {
    packed = on;
}
export function packedSeriesMode() {
    return packed;
}
export function packedSeries(list = []) {
    const cols = new Columns(list.length);
    for(let i = 0; i < list.length; i++)if (i in list) cols.set(i, list[i]);
    cols.setLength(list.length);
    return view(cols);
}
export function packedColumns(v) {
    if (v === null || typeof v !== 'object' || !Array.isArray(v)) return null;
    const cols = v[PACKED];
    return cols && cols.kind === 'points' && cols.has.subarray(0, cols.n).every((x)=>x === 1) ? cols : null;
}
export const isPackedSeries = (v)=>v !== null && typeof v === 'object' && Array.isArray(v) && v[PACKED] !== undefined;
export function packedFromColumns(c) {
    const cols = new Columns(0);
    cols.kind = 'points';
    cols.n = c.n;
    cols.time = c.time;
    cols.value = c.value;
    cols.has = new Uint8Array(c.n).fill(1);
    cols.extra = c.extra;
    return view(cols);
}
function columnsOf(v) {
    if (v === null || typeof v !== 'object' || !Array.isArray(v)) return null;
    return v[PACKED] ?? null;
}
const sameNumber = (u, v)=>u === v || Number.isNaN(u) && Number.isNaN(v);
function sameField(u, v) {
    if (u === v) return true;
    if (u === null || v === null || typeof u !== 'object' || typeof v !== 'object') return Number.isNaN(u) && Number.isNaN(v);
    const x = u;
    const y = v;
    let n = 0;
    for(const k in y){
        if (x[k] !== y[k] && !(Number.isNaN(x[k]) && Number.isNaN(y[k]))) return false;
        n++;
    }
    for(const _ in x)n--;
    return n === 0;
}
export function packedSharedPrefix(a, b) {
    const x = columnsOf(a);
    const y = columnsOf(b);
    if (!x || !y || x.kind !== y.kind || x.kind !== 'points' && x.kind !== 'numbers') return null;
    const m = Math.min(x.n, y.n);
    const points = x.kind === 'points';
    const fields = points ? [
        ...new Set([
            ...Object.keys(x.extra),
            ...Object.keys(y.extra)
        ])
    ] : [];
    let k = 0;
    for(; k < m; k++){
        const has = x.has[k];
        if (has !== y.has[k]) break;
        if (!has) continue;
        if (!sameNumber(x.value[k], y.value[k])) break;
        if (!points) continue;
        if (!sameNumber(x.time[k], y.time[k])) break;
        let same = true;
        for (const f of fields){
            if (!sameField(x.extra[f]?.[k], y.extra[f]?.[k])) {
                same = false;
                break;
            }
        }
        if (!same) break;
    }
    return k;
}
export function packedSameTimes(a, b) {
    const x = columnsOf(a);
    const y = columnsOf(b);
    if (!x || !y || x.kind !== 'points' || y.kind !== 'points') return null;
    for(let i = 0; i < x.n; i++)if (!x.has[i]) return null;
    for(let i = 0; i < y.n; i++)if (!y.has[i]) return null;
    if (x.n !== y.n) return false;
    for(let i = 0; i < x.n; i++){
        const t = x.time[i];
        if (t !== y.time[i] || i > 0 && !(t > x.time[i - 1])) return false;
    }
    return true;
}
const RUN_FIELDS = new Set([
    'series',
    'lists'
]);
function packLists(s, lists, pick) {
    const own = s;
    const places = new Map();
    const reached = new Set();
    const at = (list, holder, key)=>{
        const p = places.get(list);
        if (p) p.push([
            holder,
            key
        ]);
        else places.set(list, [
            [
                holder,
                key
            ]
        ]);
    };
    const holders = new Set();
    for (const k of Object.keys(own)){
        const v = own[k];
        if (!Array.isArray(v)) continue;
        const study = !RUN_FIELDS.has(k);
        at(v, own, k);
        if (study) reached.add(v);
        if (isPackedSeries(v)) continue;
        if (study) {
            for (const item of v)if (Array.isArray(item)) reached.add(item);
        }
        if (holders.has(v)) continue;
        holders.add(v);
        for(let j = 0; j < v.length; j++)if (Array.isArray(v[j])) at(v[j], v, j);
    }
    for(let j = 0; j < lists.length; j++){
        const list = lists[j];
        if (!Array.isArray(list) || !reached.has(list) || isPackedSeries(list) || !pick(list)) continue;
        const p = packedSeries(list);
        for (const [holder, key] of places.get(list) ?? [])holder[key] = p;
        if (lists[j] !== p) lists[j] = p;
    }
}
export function packRunState(s) {
    packLists(s, s.series, ()=>true);
    return s;
}
export function packPointLists(s) {
    packLists(s, s.lists, (list)=>{
        for (const x of list)if (x !== undefined) return isPoint(x);
        return false;
    });
    return s;
}
