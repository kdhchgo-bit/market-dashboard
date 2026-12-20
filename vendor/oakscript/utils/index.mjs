import { sma, ema, wma, rma } from '../ta/index.mjs';
import { Series } from '../runtime/series.mjs';
import { isDeleted } from '../drawing/registry.mjs';
import { externalSource } from './source-resolver.mjs';
export function validateSeriesLength(source, length, functionName) {
    if (source.length < length) {
        console.warn(`${functionName}: Source length (${source.length}) is less than required length (${length})`);
    }
}
export function createNaNSeries(length) {
    return new Array(length).fill(NaN);
}
export function isNA(value) {
    return value === null || value === undefined || Number.isNaN(value) || value === Infinity || value === -Infinity || isDeleted(value);
}
export function nz(value, defaultValue = 0) {
    return isNA(value) ? defaultValue : value;
}
export function fixnan(source) {
    let last;
    let seen = false;
    return source.map((v)=>{
        if (!(v === null || v === undefined || Number.isNaN(v) || isDeleted(v))) {
            last = v;
            seen = true;
            return v;
        }
        return seen ? last : v;
    });
}
export function at(source, i, offset = 0) {
    if (offset < 0) {
        throw new RangeError(`at(): the offset must be >= 0 (got ${offset}); a negative offset reads a later bar.`);
    }
    const j = i - offset;
    return j >= 0 && j < source.length ? source[j] ?? NaN : NaN;
}
export function div(a, b) {
    return a / b;
}
export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}
export function lerp(start, end, t) {
    return start + (end - start) * t;
}
export function normalize(value, min, max, newMin = 0, newMax = 1) {
    return newMin + (value - min) * (newMax - newMin) / (max - min);
}
export function ohlcFromBars(bars) {
    return {
        open: bars.map((b)=>b.open),
        high: bars.map((b)=>b.high),
        low: bars.map((b)=>b.low),
        close: bars.map((b)=>b.close)
    };
}
export function getClose(ohlc) {
    return ohlc.close;
}
export function getHigh(ohlc) {
    return ohlc.high;
}
export function getLow(ohlc) {
    return ohlc.low;
}
export function getOpen(ohlc) {
    return ohlc.open;
}
export function getSource(data, source = 'close') {
    const isOHLC = 'open' in data && Array.isArray(data.open);
    if (isOHLC) {
        const ohlc = data;
        switch(source){
            case 'close':
                return ohlc.close;
            case 'open':
                return ohlc.open;
            case 'high':
                return ohlc.high;
            case 'low':
                return ohlc.low;
            case 'hl2':
                return ohlc.high.map((h, i)=>(h + ohlc.low[i]) / 2);
            case 'hlc3':
                return ohlc.high.map((h, i)=>(h + ohlc.low[i] + ohlc.close[i]) / 3);
            case 'ohlc4':
                return ohlc.open.map((o, i)=>(o + ohlc.high[i] + ohlc.low[i] + ohlc.close[i]) / 4);
            case 'hlcc4':
                return ohlc.high.map((h, i)=>(h + ohlc.low[i] + 2 * ohlc.close[i]) / 4);
            case 'volume':
                return ohlc.volume ?? ohlc.close.map(()=>NaN);
        }
        const ext = externalSource(source);
        if (!ext) return ohlc.close;
        return ohlc.close.map((_, i)=>ext[i] ?? NaN);
    } else {
        const bars = data;
        switch(source){
            case 'close':
                return bars.map((b)=>b.close);
            case 'open':
                return bars.map((b)=>b.open);
            case 'high':
                return bars.map((b)=>b.high);
            case 'low':
                return bars.map((b)=>b.low);
            case 'hl2':
                return bars.map((b)=>(b.high + b.low) / 2);
            case 'hlc3':
                return bars.map((b)=>(b.high + b.low + b.close) / 3);
            case 'ohlc4':
                return bars.map((b)=>(b.open + b.high + b.low + b.close) / 4);
            case 'hlcc4':
                return bars.map((b)=>(b.high + b.low + 2 * b.close) / 4);
            case 'volume':
                return bars.map((b)=>b.volume ?? NaN);
        }
        const ext = externalSource(source);
        if (!ext) return bars.map((b)=>b.close);
        return bars.map((_, i)=>ext[i] ?? NaN);
    }
}
export function getSourceSeries(bars, source = 'close') {
    const open = new Series(bars, (bar)=>bar.open);
    const high = new Series(bars, (bar)=>bar.high);
    const low = new Series(bars, (bar)=>bar.low);
    const close = new Series(bars, (bar)=>bar.close);
    switch(source){
        case 'open':
            return open;
        case 'high':
            return high;
        case 'low':
            return low;
        case 'close':
            return close;
        case 'hl2':
            return high.add(low).div(2);
        case 'hlc3':
            return high.add(low).add(close).div(3);
        case 'ohlc4':
            return open.add(high).add(low).add(close).div(4);
        case 'hlcc4':
            return high.add(low).add(close.mul(2)).div(4);
        case 'volume':
            return Series.fromBars(bars, 'volume');
        default:
            {
                const ext = externalSource(source);
                if (!ext) return close;
                const values = Array.from({
                    length: bars.length
                }, (_, i)=>ext[i] ?? NaN);
                return new Series(bars, (_bar, i)=>values[i] ?? NaN);
            }
    }
}
export function shift(series, offset) {
    if (offset === 0) return series;
    if (offset > 0) {
        return Array(offset).fill(NaN).concat(series.slice(0, -offset));
    } else {
        return series.slice(-offset).concat(Array(-offset).fill(NaN));
    }
}
export function smooth(series, method, length) {
    switch(method.toUpperCase()){
        case 'SMA':
            return sma(series, length);
        case 'EMA':
            return ema(series, length);
        case 'WMA':
            return wma(series, length);
        case 'RMA':
            return rma(series, length);
        default:
            throw new Error(`Unknown smoothing method: ${method}`);
    }
}
export function formatOutput(values, timestamps) {
    return values.map((value, index)=>({
            time: timestamps ? timestamps[index] : index,
            value: isNaN(value) ? null : value
        }));
}
