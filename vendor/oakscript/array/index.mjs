export function new_array(size = 0, initial_value) {
    const arr = [];
    for(let i = 0; i < size; i++){
        arr.push(initial_value);
    }
    return arr;
}
export function size(id) {
    return id.length;
}
function isNa(v) {
    return v === undefined || v === null || typeof v === 'number' && Number.isNaN(v);
}
function naOf(id) {
    return id.length === 0 || typeof id[0] === 'number' ? NaN : undefined;
}
function position(name, id, index, extra = 0) {
    const i = Math.trunc(index);
    const n = id.length;
    if (i < -n || i >= n + extra) {
        throw new Error(`In 'array.${name}()' function. Index ${i} is out of bounds, array size is ${n}.`);
    }
    return i < 0 ? i + n : i;
}
export function get(id, index) {
    if (Number.isNaN(index)) return naOf(id);
    return id[position('get', id, index)];
}
export function set(id, index, value) {
    if (Number.isNaN(index)) return;
    id[position('set', id, index)] = value;
}
export function push(id, value) {
    id.push(value);
}
export function pop(id) {
    return id.pop();
}
export function unshift(id, value) {
    id.unshift(value);
}
export function shift(id) {
    return id.shift();
}
export function clear(id) {
    id.length = 0;
}
export function insert(id, index, value) {
    if (Number.isNaN(index)) {
        id.push(value);
        return;
    }
    id.splice(position('insert', id, index, 1), 0, value);
}
export function remove(id, index) {
    if (Number.isNaN(index)) return naOf(id);
    return id.splice(position('remove', id, index), 1)[0];
}
function pineEqual(a, b) {
    if (isNa(a) || isNa(b)) return false;
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') {
        const d = a - b;
        return -1e-10 <= d && d <= 1e-10;
    }
    return false;
}
export function includes(id, value) {
    return indexof(id, value) >= 0;
}
export function indexof(id, value) {
    for(let i = 0; i < id.length; i++){
        if (pineEqual(id[i], value)) return i;
    }
    return -1;
}
export function lastindexof(id, value) {
    for(let i = id.length - 1; i >= 0; i--){
        if (pineEqual(id[i], value)) return i;
    }
    return -1;
}
export function copy(id) {
    return [
        ...id
    ];
}
export function concat(id1, id2) {
    for (const v of Array.from(id2))id1.push(v);
    return id1;
}
export function join(id, separator = ',') {
    return id.join(separator);
}
export function reverse(id) {
    id.reverse();
}
export function slice(id, index_from, index_to) {
    const n = id.length;
    const start = Number.isNaN(index_from) ? 0 : Math.trunc(index_from);
    const stop = index_to === undefined || Number.isNaN(index_to) ? n : Math.trunc(index_to);
    if (start < 0 || start >= n) throw new Error(`array.slice: index ${start} is out of bounds, array size is ${n}`);
    if (stop < 0 || stop > n) throw new Error(`array.slice: index ${stop} is out of bounds, array size is ${n}`);
    if (start > stop) throw new Error(`array.slice: index_from ${start} is greater than index_to ${stop}`);
    return sliceView(id, start, stop - start);
}
function indexKey(p) {
    if (typeof p !== 'string') return -1;
    const i = Number(p);
    return Number.isInteger(i) && i >= 0 && String(i) === p ? i : -1;
}
function sliceView(parent, start, size) {
    const resize = (target)=>{
        if (target > size) parent.splice(start + size, 0, ...Array(target - size).fill(undefined));
        else if (target < size) parent.splice(start + target, size - target);
        size = target;
    };
    return new Proxy([], {
        get (target, p, receiver) {
            const i = indexKey(p);
            if (i >= 0) return i < size ? parent[start + i] : undefined;
            if (p === 'length') return size;
            return Reflect.get(target, p, receiver);
        },
        set (target, p, value, receiver) {
            const i = indexKey(p);
            if (i >= 0) {
                if (i >= size) resize(i + 1);
                parent[start + i] = value;
                return true;
            }
            if (p === 'length') {
                resize(Number(value));
                return true;
            }
            return Reflect.set(target, p, value, receiver);
        },
        has (target, p) {
            const i = indexKey(p);
            return i >= 0 ? i < size : Reflect.has(target, p);
        },
        deleteProperty (target, p) {
            return indexKey(p) >= 0 ? true : Reflect.deleteProperty(target, p);
        },
        ownKeys (target) {
            return [
                ...Array.from({
                    length: size
                }, (_, i)=>String(i)),
                ...Reflect.ownKeys(target)
            ];
        },
        getOwnPropertyDescriptor (target, p) {
            const i = indexKey(p);
            if (i >= 0) {
                return i < size ? {
                    value: parent[start + i],
                    writable: true,
                    enumerable: true,
                    configurable: true
                } : undefined;
            }
            if (p === 'length') return {
                value: size,
                writable: true,
                enumerable: false,
                configurable: false
            };
            return Reflect.getOwnPropertyDescriptor(target, p);
        }
    });
}
function sortedPositions(id, order) {
    const values = [];
    const nas = [];
    for(let i = 0; i < id.length; i++)(isNa(id[i]) ? nas : values).push(i);
    values.sort((a, b)=>{
        const x = id[a];
        const y = id[b];
        return x < y ? -1 : x > y ? 1 : 0;
    });
    const naFirst = values.length > 0 && typeof id[values[0]] === 'string';
    const positions = naFirst ? [
        ...nas,
        ...values
    ] : [
        ...values,
        ...nas
    ];
    if (order === 'desc' || order === 'descending') positions.reverse();
    return positions;
}
export function sort(id, order = 'asc') {
    const sorted = sortedPositions(id, order).map((p)=>id[p]);
    for(let i = 0; i < sorted.length; i++)id[i] = sorted[i];
}
export function sum(id) {
    let total = 0;
    let count = 0;
    for (const v of id){
        if (Number.isNaN(v)) continue;
        count++;
        total += v;
        if (Math.abs(total) <= 1e-10) total = 0;
    }
    return count ? total : NaN;
}
export function avg(id) {
    const values = id.filter((v)=>!Number.isNaN(v));
    return values.length ? values.reduce((a, b)=>a + b, 0) / values.length : NaN;
}
function nthValue(name, id, nth, compare) {
    const rank = Number.isNaN(nth) ? 0 : Math.trunc(nth);
    const values = id.filter((v)=>!Number.isNaN(v));
    if (!values.length) return NaN;
    if (rank < 0 || rank >= id.length) {
        throw new Error(`array.${name}: nth ${rank} is out of bounds, array size is ${id.length}`);
    }
    values.sort(compare);
    return values[Math.min(rank, values.length - 1)];
}
export function min(id, nth = 0) {
    return nthValue('min', id, nth, (a, b)=>a - b);
}
export function max(id, nth = 0) {
    return nthValue('max', id, nth, (a, b)=>b - a);
}
export function median(id) {
    const sorted = id.filter((v)=>!Number.isNaN(v)).sort((a, b)=>a - b);
    if (!sorted.length) return NaN;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}
export function mode(id) {
    const frequency = new Map();
    for (const v of id){
        if (!Number.isNaN(v)) frequency.set(v, (frequency.get(v) ?? 0) + 1);
    }
    let best = NaN;
    let bestCount = 0;
    for (const [v, count] of frequency){
        if (count > bestCount || count === bestCount && v < best) {
            best = v;
            bestCount = count;
        }
    }
    return best;
}
export function stdev(id, biased = true) {
    return Math.sqrt(variance(id, biased));
}
function moments(values) {
    let p = 0;
    let q = 0;
    for (const v of values)p += v;
    for (const v of values)q += v * v;
    return [
        p,
        q
    ];
}
export function variance(id, biased = true) {
    const values = id.filter((v)=>!Number.isNaN(v));
    const n = values.length;
    if (!n) return NaN;
    if (n < 2) return biased ? 0 : NaN;
    const [p, q] = moments(values);
    const mean = p / n;
    return biased ? Math.max(0, q / n - mean * mean) : Math.max(0, q / (n - 1) - p / (n - 1) * mean);
}
export function fill(id, value, index_from = 0, index_to) {
    const start = index_from === undefined || index_from === null || Number.isNaN(index_from) ? 0 : index_from;
    const end = index_to === undefined || index_to === null || Number.isNaN(index_to) ? id.length : index_to;
    for (const i of [
        start,
        end
    ]){
        if (i < 0 || i > id.length) throw new Error(`array.fill: index ${i} is out of bounds, array size is ${id.length}`);
    }
    for(let i = start; i < end; i++){
        id[i] = value;
    }
}
export function from(...values) {
    return [
        ...values
    ];
}
export function first(id) {
    if (id.length === 0) throw new Error('Cannot call array.first() if array is empty');
    return id[0];
}
export function last(id) {
    if (id.length === 0) throw new Error('Cannot call array.last() if array is empty');
    return id[id.length - 1];
}
export function some(id) {
    return id.some((v)=>v === true);
}
export function every(id) {
    return id.length > 0 && id.every((v)=>v === true);
}
export function new_bool(size = 0, initial_value = false) {
    return new_array(size, initial_value);
}
export function new_float(size = 0, initial_value = NaN) {
    return new_array(size, initial_value);
}
export function new_int(size = 0, initial_value = NaN) {
    return new_array(size, initial_value);
}
export function new_string(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_color(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_line(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_box(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_label(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_linefill(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function new_table(size = 0, initial_value) {
    return new_array(size, initial_value);
}
export function abs(id) {
    return id.map((x)=>Math.abs(x));
}
export function range(id) {
    if (id.length === 0) {
        return NaN;
    }
    return max(id) - min(id);
}
export function binary_search(id, val) {
    let left = 0;
    let right = id.length - 1;
    while(left <= right){
        const mid = Math.floor((left + right) / 2);
        if (id[mid] === val) {
            return mid;
        }
        if (id[mid] < val) {
            left = mid + 1;
        } else {
            right = mid - 1;
        }
    }
    return -1;
}
export function binary_search_leftmost(id, val) {
    if (id.length === 0) return -1;
    const at = searchBound(id, val, false);
    return at < id.length && compareSorted(id[at], val) === 0 ? at : Math.max(0, at - 1);
}
function compareSorted(a, b) {
    const an = Number.isNaN(a);
    const bn = Number.isNaN(b);
    if (an || bn) return an === bn ? 0 : an ? 1 : -1;
    return a < b ? -1 : a > b ? 1 : 0;
}
function searchBound(id, val, after) {
    let lo = 0;
    let hi = id.length;
    while(lo < hi){
        const mid = lo + hi >>> 1;
        const c = compareSorted(id[mid], val);
        if (c < 0 || after && c === 0) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}
export function binary_search_rightmost(id, val) {
    if (id.length === 0) return -1;
    const at = searchBound(id, val, true);
    return at > 0 && compareSorted(id[at - 1], val) === 0 ? at - 1 : at;
}
export function covariance(id1, id2, biased = true) {
    if (id1.length !== id2.length) {
        return NaN;
    }
    const xs = [];
    const ys = [];
    for(let i = 0; i < id1.length; i++){
        if (Number.isNaN(id1[i]) || Number.isNaN(id2[i])) continue;
        xs.push(id1[i]);
        ys.push(id2[i]);
    }
    const n = xs.length;
    if (!n || !biased && n < 2) return NaN;
    let mean1 = 0;
    let mean2 = 0;
    for(let i = 0; i < n; i++){
        mean1 += xs[i];
        mean2 += ys[i];
    }
    mean1 /= n;
    mean2 /= n;
    let sum = 0;
    for(let i = 0; i < n; i++){
        sum += (xs[i] - mean1) * (ys[i] - mean2);
        if (Math.abs(sum) <= 1e-10) sum = 0;
    }
    return sum / (biased ? n : n - 1);
}
export function percentile_linear_interpolation(id, percentage) {
    if (id.length === 0 || Number.isNaN(percentage)) {
        return NaN;
    }
    checkPercentage('percentile_linear_interpolation', percentage);
    const s = sortedNaLast(id);
    const n = s.length;
    let pos = n * percentage / 100 + 0.5;
    const nearest = Math.round(pos);
    if (Math.abs(pos - nearest) < 1e-9) pos = nearest;
    if (pos <= 1) return s[0];
    if (pos >= n) return s[n - 1];
    const lower = Math.floor(pos);
    const frac = pos - lower;
    if (frac === 0) return s[lower - 1];
    if (Number.isNaN(s[n - 1])) return NaN;
    return s[lower - 1] * (1 - frac) + s[lower] * frac;
}
function sortedNaLast(id) {
    const numbers = id.filter((v)=>!Number.isNaN(v)).sort((a, b)=>a - b);
    return [
        ...numbers,
        ...Array(id.length - numbers.length).fill(NaN)
    ];
}
function checkPercentage(name, percentage) {
    if (!(percentage >= 0 && percentage <= 100)) {
        throw new Error(`array.${name}: percentage ${percentage} must be between 0 and 100`);
    }
}
export function percentile_nearest_rank(id, percentage) {
    if (id.length === 0) {
        return NaN;
    }
    const pct = Number.isNaN(percentage) ? 0 : percentage;
    checkPercentage('percentile_nearest_rank', pct);
    const s = sortedNaLast(id);
    const rank = Math.min(s.length, Math.max(1, Math.ceil(pct * s.length / 100)));
    return s[rank - 1];
}
export function percentrank(id, index) {
    const i = Number.isNaN(index) ? 0 : Math.trunc(index);
    if (id.length === 0) {
        return NaN;
    }
    if (i < 0 || i >= id.length) {
        throw new Error(`array.percentrank: index ${i} is out of bounds, array size is ${id.length}`);
    }
    if (id.length === 1) {
        return NaN;
    }
    const value = id[i];
    if (Number.isNaN(value)) {
        return NaN;
    }
    let count = 0;
    for (const v of id){
        if (v <= value) count++;
    }
    return (count - 1) * 100 / (id.length - 1);
}
export function sort_indices(id, order = 'asc') {
    return sortedPositions(id, order);
}
export function standardize(id) {
    const values = id.filter((v)=>!Number.isNaN(v));
    if (!values.length) {
        return id.map(()=>NaN);
    }
    const [p, q] = moments(values);
    const mean = p / values.length;
    const stdDev = Math.sqrt(Math.max(0, q / values.length - mean * mean));
    if (stdDev === 0) {
        return id.map((v)=>Number.isNaN(v) ? NaN : 1);
    }
    return id.map((v)=>Number.isNaN(v) ? NaN : (v - mean) / stdDev);
}
export function newtype(size = 0, initial_value) {
    return new_array(size, initial_value);
}
