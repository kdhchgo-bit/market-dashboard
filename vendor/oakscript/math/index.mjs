import { Series } from '../runtime/series.mjs';
import { runningSum, runningSumSeries } from '../ta/running-sum.mjs';
import { checkSumLength } from '../ta/limits.mjs';
export function abs(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.abs(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.abs(value);
}
export function ceil(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.ceil(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.ceil(value);
}
export function floor(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.floor(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.floor(value);
}
export function round(value, precision) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const result = [];
        for(let i = 0; i < bars.length; i++){
            result.push(roundValue(valueArray[i] ?? NaN, precision));
        }
        return Series.fromArray(bars, result);
    }
    return roundValue(value, precision);
}
const TIE_SCALE = 10n ** 10n;
const TIE_HALF = 5n * 10n ** 9n - 1n;
const INT_LIMIT = 2 ** 52;
function exactRatio(x) {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, x);
    const hi = view.getUint32(0);
    const lo = view.getUint32(4);
    const expField = hi >>> 20 & 0x7ff;
    let mantissa = BigInt(hi & 0xfffff) << 32n | BigInt(lo);
    let exp = -1074;
    if (expField !== 0) {
        mantissa |= 1n << 52n;
        exp = expField - 1075;
    }
    return exp >= 0 ? [
        mantissa << BigInt(exp),
        1n
    ] : [
        mantissa,
        1n << BigInt(-exp)
    ];
}
function reachesTie(num, den, units) {
    return (num - units * den) * TIE_SCALE >= TIE_HALF * den;
}
function tenToMinus(p) {
    return Number.isInteger(p) ? Number(`1e-${p}`) : Math.pow(10, -p);
}
function roundValue(value, precision) {
    if (!Number.isFinite(value)) return NaN;
    const negative = value < 0;
    const magnitude = negative ? -value : value;
    if (precision === undefined || Number.isNaN(precision) || precision <= 0) {
        if (magnitude >= INT_LIMIT) return value;
        let units = Math.floor(magnitude);
        if (magnitude - units >= 0.5) units++;
        return negative ? 0 - units : units;
    }
    const scale = 1 / tenToMinus(Math.min(precision, 16));
    const fraction = magnitude % 1;
    const scaled = fraction * scale;
    let units = Math.floor(scaled);
    const offset = scaled - units - 0.5;
    const slack = 1e-9 + scaled * 1.8e-15;
    if (-slack < offset && offset < slack) {
        const [fn, fd] = exactRatio(fraction);
        const [sn, sd] = exactRatio(scale);
        if (reachesTie(fn * sn, fd * sd, BigInt(units))) units++;
    } else if (offset > 0) {
        units++;
    }
    const result = magnitude - fraction + units / scale;
    return negative ? 0 - result : result;
}
const CONSTANT_SCALE = 10n ** 16n;
export function constant(value) {
    const magnitude = Math.abs(value);
    if (!(magnitude >= 1e-3 && magnitude < 0.5)) return value;
    const [num, den] = exactRatio(magnitude);
    const scaled = num * CONSTANT_SCALE;
    let units = scaled / den;
    const twiceRest = (scaled - units * den) * 2n;
    if (twiceRest > den || twiceRest === den && (units & 1n) === 1n) units++;
    const digits = units.toString().padStart(17, '0');
    const result = Number(`${digits.slice(0, -16)}.${digits.slice(-16)}`);
    return value < 0 ? -result : result;
}
export function max(...values) {
    const hasSeries = values.some((v)=>v instanceof Series);
    if (!hasSeries) {
        return Math.max(...values);
    }
    const firstSeries = values.find((v)=>v instanceof Series);
    const bars = firstSeries.bars;
    const length = bars.length;
    const valueArrays = values.map((v)=>v instanceof Series ? v.toArray() : null);
    const result = [];
    for(let i = 0; i < length; i++){
        const nums = values.map((v, idx)=>valueArrays[idx] ? valueArrays[idx][i] ?? NaN : v);
        result.push(Math.max(...nums));
    }
    return Series.fromArray(bars, result);
}
export function min(...values) {
    const hasSeries = values.some((v)=>v instanceof Series);
    if (!hasSeries) {
        return Math.min(...values);
    }
    const firstSeries = values.find((v)=>v instanceof Series);
    const bars = firstSeries.bars;
    const length = bars.length;
    const valueArrays = values.map((v)=>v instanceof Series ? v.toArray() : null);
    const result = [];
    for(let i = 0; i < length; i++){
        const nums = values.map((v, idx)=>valueArrays[idx] ? valueArrays[idx][i] ?? NaN : v);
        result.push(Math.min(...nums));
    }
    return Series.fromArray(bars, result);
}
export function avg(...values) {
    const hasSeries = values.some((v)=>v instanceof Series);
    if (!hasSeries) {
        return avgOf(values);
    }
    const firstSeries = values.find((v)=>v instanceof Series);
    const bars = firstSeries.bars;
    const length = bars.length;
    const valueArrays = values.map((v)=>v instanceof Series ? v.toArray() : null);
    const result = [];
    for(let i = 0; i < length; i++){
        const nums = values.map((v, idx)=>valueArrays[idx] ? valueArrays[idx][i] ?? NaN : v);
        result.push(avgOf(nums));
    }
    return Series.fromArray(bars, result);
}
function avgOf(nums) {
    if (nums.length <= 2) {
        let sum = 0;
        for (const n of nums)sum = sum + n;
        return sum / nums.length;
    }
    let sum = 0;
    let c = 0;
    for (const n of nums){
        const y = n - c;
        const t = sum + y;
        c = t - sum - y;
        sum = t;
    }
    return (sum - c) / nums.length;
}
export function sum(source, length) {
    const sourceArray = source instanceof Series ? source.toArray() : source;
    if (typeof length === 'number') checkSumLength('math.sum', length, 0);
    const result = typeof length === 'number' ? runningSum(sourceArray, length) : runningSumSeries(sourceArray, length instanceof Series ? length.toArray() : length, 'math.sum');
    if (source instanceof Series) {
        return Series.fromArray(source.bars, result);
    }
    return result;
}
export function sqrt(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.sqrt(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.sqrt(value);
}
export function pow(base, exponent) {
    const baseIsSeries = base instanceof Series;
    const expIsSeries = exponent instanceof Series;
    if (!baseIsSeries && !expIsSeries) {
        return Math.pow(base, exponent);
    }
    const bars = baseIsSeries ? base.bars : exponent.bars;
    const baseArray = baseIsSeries ? base.toArray() : null;
    const expArray = expIsSeries ? exponent.toArray() : null;
    const length = bars.length;
    const result = [];
    for(let i = 0; i < length; i++){
        const b = baseArray ? baseArray[i] ?? NaN : base;
        const e = expArray ? expArray[i] ?? NaN : exponent;
        result.push(Math.pow(b, e));
    }
    return Series.fromArray(bars, result);
}
export function exp(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.exp(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.exp(value);
}
export function log(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.log(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.log(value);
}
export function log10(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.log10(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.log10(value);
}
export function sin(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.sin(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.sin(value);
}
export function cos(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.cos(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.cos(value);
}
export function tan(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.tan(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.tan(value);
}
export function asin(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.asin(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.asin(value);
}
export function acos(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.acos(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.acos(value);
}
export function atan(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(Math.atan(v));
        }
        return Series.fromArray(bars, result);
    }
    return Math.atan(value);
}
export function toradians(degrees) {
    if (degrees instanceof Series) {
        const bars = degrees.bars;
        const valueArray = degrees.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(v * (Math.PI / 180));
        }
        return Series.fromArray(bars, result);
    }
    return degrees * (Math.PI / 180);
}
export function todegrees(radians) {
    if (radians instanceof Series) {
        const bars = radians.bars;
        const valueArray = radians.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(v * (180 / Math.PI));
        }
        return Series.fromArray(bars, result);
    }
    return radians * (180 / Math.PI);
}
export function seededRandom(seed) {
    const mask = (1n << 48n) - 1n;
    let state = (BigInt(Math.trunc(seed)) ^ 0x5deece66dn) & mask;
    const next = (bits)=>{
        state = 0x5deece66dn * state + 11n & mask;
        return state >> 48n - bits;
    };
    return (min = 0, max = 1)=>{
        const hi = next(26n);
        const lo = next(27n);
        const unit = Number((hi << 27n) + lo) / 2 ** 53;
        return min + unit * (max - min);
    };
}
const seeded = new Map();
export function resetRandom() {
    seeded.clear();
}
export function saveRandom() {
    return new Map(seeded);
}
export function restoreRandom(saved) {
    seeded.clear();
    for (const [k, v] of saved)seeded.set(k, v);
}
export function random(min, max, seed) {
    if (seed !== undefined && seed !== null && !Number.isNaN(seed)) {
        let gen = seeded.get(seed);
        if (!gen) {
            gen = seededRandom(seed);
            seeded.set(seed, gen);
        }
        return gen(min ?? 0, max ?? 1);
    }
    const rand = Math.random();
    if (min !== undefined && max !== undefined) {
        return min + rand * (max - min);
    }
    return rand;
}
export function sign(value) {
    if (value instanceof Series) {
        const bars = value.bars;
        const valueArray = value.toArray();
        const length = bars.length;
        const result = [];
        for(let i = 0; i < length; i++){
            const v = valueArray[i] ?? NaN;
            result.push(v > 0 ? 1 : v < 0 ? -1 : v === 0 ? 0 : NaN);
        }
        return Series.fromArray(bars, result);
    }
    return value > 0 ? 1 : value < 0 ? -1 : value === 0 ? 0 : NaN;
}
export function round_to_mintick(number, mintick) {
    if (number instanceof Series) {
        const bars = number.bars;
        const valueArray = number.toArray();
        if (mintick === undefined) {
            throw new Error('math.round_to_mintick() requires mintick value. ' + 'Either pass it explicitly or use createContext({ syminfo: { mintick } }) for implicit data.');
        }
        const result = [];
        for(let i = 0; i < bars.length; i++){
            result.push(roundToTick(valueArray[i] ?? NaN, mintick));
        }
        return Series.fromArray(bars, result);
    }
    if (isNaN(number)) {
        return NaN;
    }
    if (mintick === undefined) {
        throw new Error('math.round_to_mintick() requires mintick value. ' + 'Either pass it explicitly or use createContext({ syminfo: { mintick } }) for implicit data.');
    }
    return roundToTick(number, mintick);
}
function tickPair(mintick) {
    for(let k = 0; k <= 15; k++){
        const pricescale = Number(`1e${k}`);
        const scaled = mintick * pricescale;
        const minmove = Math.round(scaled);
        if (minmove >= 1 && Math.abs(scaled - minmove) <= 1e-9 * minmove) return [
            minmove,
            pricescale
        ];
    }
    return null;
}
function roundToTick(number, mintick) {
    if (!Number.isFinite(number)) return NaN;
    if (mintick === 0) return number;
    const pair = tickPair(mintick);
    const negative = number < 0;
    const magnitude = negative ? -number : number;
    if (pair === null) {
        const scaled = magnitude / mintick;
        let units = Math.trunc(scaled);
        if (scaled - units >= 0.5) units++;
        return (negative ? 0 - units : units) * mintick;
    }
    const [minmove, pricescale] = pair;
    const scaled = magnitude * pricescale / minmove;
    let units = Math.trunc(scaled);
    const offset = scaled - units - 0.5;
    const slack = 1e-6 + scaled * 1.8e-15;
    if (-slack < offset && offset < slack) {
        const [n, d] = exactRatio(magnitude);
        const num = n * BigInt(pricescale);
        const den = d * BigInt(minmove);
        const whole = num / den;
        units = Number(whole) + (reachesTie(num, den, whole) ? 1 : 0);
    } else if (offset > 0) {
        units++;
    }
    return (negative ? 0 - units : units) * minmove / pricescale;
}
export const pi = Math.PI;
export const e = Math.E;
export const phi = 1.618033988749895;
export const rphi = 0.6180339887498948;
