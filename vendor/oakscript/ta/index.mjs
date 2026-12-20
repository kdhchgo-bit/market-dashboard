import { eq, ge, gt, le, lt } from '../compare/index.mjs';
import { runningSum, runningSumSeries, runningVariance, runningVarianceSeries } from './running-sum.mjs';
import { checkPositiveLength, checkSumLength, checkWindowLength } from './limits.mjs';
export function sma(source, length) {
    if (typeof length !== 'number') {
        const sums = runningSumSeries(source, length, 'ta.sma');
        return sums.map((sum, i)=>sum / Math.floor(length[i]));
    }
    const len = Math.floor(length);
    checkSumLength('ta.sma', len, 0);
    return runningSum(source, len).map((sum)=>sum / len);
}
export function ema(source, length) {
    checkPositiveLength('ema', length, 0);
    const result = [];
    const len = Math.floor(length);
    const multiplier = 2 / (len + 1);
    let firstValidIndex = -1;
    let validCount = 0;
    for(let i = 0; i < source.length; i++){
        const val = source[i];
        if (val !== undefined && Number.isFinite(val) && ++validCount === len) {
            firstValidIndex = i;
            break;
        }
    }
    const emaInitialized = firstValidIndex >= 0;
    let emaValue = emaInitialized ? runningSum(source.slice(0, firstValidIndex + 1), len)[firstValidIndex] / len : NaN;
    for(let i = 0; i < source.length; i++){
        if (!emaInitialized || i < firstValidIndex) {
            result.push(NaN);
        } else if (i === firstValidIndex) {
            result.push(emaValue);
        } else {
            const val = source[i];
            if (val !== undefined && Number.isFinite(val)) {
                emaValue = (val - emaValue) * multiplier + emaValue;
                result.push(emaValue);
            } else {
                result.push(NaN);
            }
        }
    }
    return result;
}
export function rsi(source, length) {
    if (typeof length !== 'number') {
        return Array.from(source, (xv, i)=>{
            const x = xv ?? NaN;
            const y = length[i] ?? NaN;
            if (eq(y, 0)) return 100;
            if (eq(x, 0)) return 0;
            return 100 - 100 / (1 + x / y);
        });
    }
    checkPositiveLength('rsi', length, 0, 'y');
    const result = [];
    const changes = [];
    for(let i = 1; i < source.length; i++){
        changes.push(source[i] - source[i - 1]);
    }
    const gains = changes.map((c)=>Number.isNaN(c) ? NaN : c > 0 ? c : 0);
    const losses = changes.map((c)=>Number.isNaN(c) ? NaN : c < 0 ? -c : 0);
    const avgGains = rma(gains, length);
    const avgLosses = rma(losses, length);
    result.push(NaN);
    for(let i = 0; i < avgGains.length; i++){
        if (eq(avgLosses[i], 0)) {
            result.push(100);
        } else if (eq(avgGains[i], 0)) {
            result.push(0);
        } else {
            const rs = avgGains[i] / avgLosses[i];
            result.push(100 - 100 / (1 + rs));
        }
    }
    return result;
}
export function macd(source, fastLength, slowLength, signalLength) {
    const fastEma = ema(source, fastLength);
    const slowEma = ema(source, slowLength);
    const macdLine = [];
    for(let i = 0; i < source.length; i++){
        macdLine.push(fastEma[i] - slowEma[i]);
    }
    const signalLine = ema(macdLine, signalLength);
    const histogram = [];
    for(let i = 0; i < source.length; i++){
        histogram.push(macdLine[i] - signalLine[i]);
    }
    return [
        macdLine,
        signalLine,
        histogram
    ];
}
export function bb(series, length, mult) {
    checkSumLength('ta.bb', length, 0);
    const basis = sma(series, length);
    const dev = stdev(series, length);
    const upper = [];
    const lower = [];
    for(let i = 0; i < series.length; i++){
        upper.push(basis[i] + mult * dev[i]);
        lower.push(basis[i] - mult * dev[i]);
    }
    return [
        basis,
        upper,
        lower
    ];
}
export function stdev(source, length, biased = true) {
    return varianceOf(source, length, biased, 'ta.stdev').map((v)=>Number.isNaN(v) ? NaN : v > 0 ? Math.sqrt(v) : 0);
}
function lastValues(source, i, length) {
    const values = [];
    for(let j = i; j >= 0 && values.length < length; j--){
        const x = source[j];
        if (Number.isFinite(x)) values.push(x);
    }
    return values.length === length ? values : null;
}
function windowExtremes(source, length, lowest, newest = false) {
    const n = source.length;
    const span = length > 0 ? Math.trunc(length) : 0;
    const at = new Int32Array(n).fill(-1);
    const zeros = new Uint8Array(n);
    const queue = new Int32Array(n);
    const preferredZero = lowest ? -0 : 0;
    let head = 0;
    let tail = 0;
    let zeroCount = 0;
    let lastNa = -1;
    const isPreferredZero = (k)=>Object.is(source[k], preferredZero);
    for(let i = 0; i < n; i++){
        const x = source[i];
        if (Number.isNaN(x)) {
            lastNa = i;
            head = tail = 0;
            zeroCount = 0;
            continue;
        }
        while(tail > head){
            const last = source[queue[tail - 1]];
            if (!(lowest ? last > x : last < x) && !(newest && last === x)) break;
            if (isPreferredZero(queue[--tail])) zeroCount--;
        }
        queue[tail++] = i;
        if (isPreferredZero(i)) zeroCount++;
        const start = Math.max(i - span + 1, lastNa + 1);
        while(head < tail && queue[head] < start){
            if (isPreferredZero(queue[head++])) zeroCount--;
        }
        if (head < tail) {
            at[i] = queue[head];
            zeros[i] = zeroCount > 0 ? 1 : 0;
        }
    }
    return {
        at,
        zeros
    };
}
function keptValues(source) {
    const values = [];
    const bars = [];
    const last = new Int32Array(source.length);
    for(let i = 0; i < source.length; i++){
        const x = source[i];
        if (Number.isFinite(x)) {
            values.push(x);
            bars.push(i);
        }
        last[i] = values.length - 1;
    }
    return {
        values,
        bars,
        last
    };
}
function extremeSeriesLength(source, lengths, lowest, offsets) {
    const name = (lowest ? 'lowest' : 'highest') + (offsets ? 'bars' : '');
    const { values, bars, last } = keptValues(source);
    return Array.from(source, (_, i)=>{
        const len = Math.trunc(lengths[i]);
        checkWindowLength(name, len, i);
        const k = last[i];
        if (!(len >= 1) || i < len - 1 || k < 0) return NaN;
        let best = k;
        for(let j = k - 1; j >= 0 && j > k - len; j--){
            if (lowest ? values[j] < values[best] : values[j] > values[best]) best = j;
        }
        return offsets ? -(i - bars[best]) : values[best];
    });
}
function extremeOffset(source, length, lowest) {
    if (typeof length !== 'number') return extremeSeriesLength(source, length, lowest, true);
    checkWindowLength(lowest ? 'lowestbars' : 'highestbars', length, 0);
    const { values, bars, last } = keptValues(source);
    const { at } = windowExtremes(values, length, lowest, true);
    const len = Math.trunc(length);
    return source.map((_, i)=>{
        const k = last[i];
        return i < len - 1 || k < 0 || at[k] < 0 ? NaN : -(i - bars[at[k]]);
    });
}
function extremeValue(source, length, lowest) {
    if (typeof length !== 'number') return extremeSeriesLength(source, length, lowest, false);
    checkWindowLength(lowest ? 'lowest' : 'highest', length, 0);
    const { values, last } = keptValues(source);
    const { at, zeros } = windowExtremes(values, length, lowest);
    const len = Math.trunc(length);
    return source.map((_, i)=>{
        const k = last[i];
        if (i < len - 1 || k < 0 || at[k] < 0) return NaN;
        const v = values[at[k]];
        return v === 0 && zeros[k] ? lowest ? -0 : 0 : v;
    });
}
function crossTest(series1, series2, test) {
    const result = [];
    let prevA = NaN;
    let prevB = NaN;
    for(let i = 0; i < series1.length; i++){
        const a = series1[i];
        const b = series2[i];
        result.push(test(a, b, prevA, prevB));
        if (!Number.isNaN(a) && !Number.isNaN(b)) {
            prevA = a;
            prevB = b;
        }
    }
    return result;
}
export function crossover(series1, series2) {
    return crossTest(series1, series2, (a, b, pa, pb)=>a > b && pa <= pb);
}
export function crossunder(series1, series2) {
    return crossTest(series1, series2, (a, b, pa, pb)=>a < b && pa >= pb);
}
export function change(source, length = 1) {
    checkPositiveLength('change', length, 0);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (i < length) {
            result.push(NaN);
        } else {
            result.push(source[i] - source[i - length]);
        }
    }
    return result;
}
export function tr(handle_na = false, high, low, close) {
    if (!high || !low || !close) {
        throw new Error('ta.tr() requires high, low, and close series. ' + 'Either pass them explicitly or use createContext({ chart: { high, low, close } }) for implicit data.');
    }
    const result = [];
    for(let i = 0; i < high.length; i++){
        if (i === 0) {
            result.push(handle_na ? high[i] - low[i] : NaN);
        } else {
            const prevClose = close[i - 1];
            if (isNaN(prevClose)) {
                if (handle_na) {
                    result.push(high[i] - low[i]);
                } else {
                    result.push(NaN);
                }
            } else {
                const tr = Math.max(high[i] - low[i], Math.abs(high[i] - prevClose), Math.abs(low[i] - prevClose));
                result.push(tr);
            }
        }
    }
    return result;
}
export function atr(length, high, low, close) {
    checkPositiveLength('atr->rma', length, 0);
    if (!high || !low || !close) {
        throw new Error('ta.atr() requires high, low, and close series. ' + 'Either pass them explicitly or use createContext({ chart: { high, low, close } }) for implicit data.');
    }
    const trueRange = tr(true, high, low, close);
    return rma(trueRange, length);
}
export function supertrend(factor, atrPeriod, high, low, close, wicks = false) {
    if (!high || !low || !close) {
        throw new Error('ta.supertrend() requires high, low, and close series. ' + 'Either pass them explicitly or use createContext({ chart: { high, low, close } }) for implicit data.');
    }
    const supertrendValues = [];
    const directions = [];
    const source = [];
    for(let i = 0; i < high.length; i++){
        source.push((high[i] + low[i]) / 2);
    }
    const atrValues = atr(atrPeriod, high, low, close);
    const nz = (v)=>isNaN(v) ? 0 : v;
    let lastLowerBand = NaN;
    let lastUpperBand = NaN;
    let prevSuperTrend = NaN;
    for(let i = 0; i < source.length; i++){
        const atrValue = atrValues[i] * factor;
        let upperBand = source[i] + atrValue;
        let lowerBand = source[i] - atrValue;
        const prevLowerBand = nz(lastLowerBand);
        const prevUpperBand = nz(lastUpperBand);
        const highPrice = wicks ? high[i] : close[i];
        const lowPrice = wicks ? low[i] : close[i];
        const prevLowPrice = i > 0 ? wicks ? low[i - 1] : close[i - 1] : NaN;
        const prevHighPrice = i > 0 ? wicks ? high[i - 1] : close[i - 1] : NaN;
        lowerBand = lowerBand > prevLowerBand || prevLowPrice < prevLowerBand ? lowerBand : prevLowerBand;
        upperBand = upperBand < prevUpperBand || prevHighPrice > prevUpperBand ? upperBand : prevUpperBand;
        let currentDirection;
        if (i === 0 || isNaN(atrValues[i - 1])) {
            currentDirection = 1;
        } else if (prevSuperTrend === prevUpperBand) {
            currentDirection = highPrice > upperBand ? -1 : 1;
        } else {
            currentDirection = lowPrice < lowerBand ? 1 : -1;
        }
        const superTrendValue = currentDirection === -1 ? lowerBand : upperBand;
        supertrendValues.push(superTrendValue);
        directions.push(currentDirection);
        lastLowerBand = lowerBand;
        lastUpperBand = upperBand;
        prevSuperTrend = superTrendValue;
    }
    return [
        supertrendValues,
        directions
    ];
}
export function rma(source, length) {
    checkPositiveLength('rma', length, 0);
    const result = [];
    const len = Math.floor(length);
    let firstValidIndex = -1;
    let validCount = 0;
    for(let i = 0; i < source.length; i++){
        const val = source[i];
        if (val !== undefined && Number.isFinite(val) && ++validCount === len) {
            firstValidIndex = i;
            break;
        }
    }
    const rmaInitialized = firstValidIndex >= 0;
    let rmaValue = rmaInitialized ? runningSum(source.slice(0, firstValidIndex + 1), len)[firstValidIndex] / len : NaN;
    for(let i = 0; i < source.length; i++){
        if (!rmaInitialized || i < firstValidIndex) {
            result.push(NaN);
        } else if (i === firstValidIndex) {
            result.push(rmaValue);
        } else {
            const val = source[i];
            if (val !== undefined && Number.isFinite(val)) {
                rmaValue = (val + (len - 1) * rmaValue) / len;
                result.push(rmaValue);
            } else {
                result.push(NaN);
            }
        }
    }
    return result;
}
function wmaAdd(a, b) {
    const sum = a + b;
    return Math.abs(sum) <= 1e-10 * Math.max(1, Math.abs(a) + Math.abs(b)) ? 0 : sum;
}
export function wma(source, length) {
    const result = [];
    const fixed = typeof length === 'number' ? Math.floor(length) : NaN;
    if (typeof length === 'number') checkPositiveLength('wma', fixed, 0);
    const filled = [];
    let last = NaN;
    let count = 0;
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        const isNa = v === undefined || v === null || !Number.isFinite(v);
        if (!isNa) {
            last = v;
            count++;
        }
        filled.push(last);
        const len = typeof length === 'number' ? fixed : Math.floor(length[i]);
        if (typeof length !== 'number') checkPositiveLength('wma', len, i);
        if (isNa || !(len >= 1) || count < len) {
            result.push(NaN);
            continue;
        }
        let sum = 0;
        let weightSum = 0;
        for(let j = len - 1; j >= 0; j--){
            const weight = len - j;
            sum = wmaAdd(sum, filled[i - j] * weight);
            weightSum += weight;
        }
        result.push(sum / weightSum);
    }
    return result;
}
export function highest(source, length) {
    return extremeValue(source, length, false);
}
export function lowest(source, length) {
    return extremeValue(source, length, true);
}
export function cum(source) {
    let sum = 0;
    return source.map((v)=>{
        if (!Number.isFinite(v)) return NaN;
        sum += v;
        return sum;
    });
}
export function cross(source1, source2) {
    const result = [];
    let side = 0;
    for(let i = 0; i < source1.length; i++){
        const a = source1[i];
        const b = source2[i];
        if (Number.isNaN(a) || Number.isNaN(b)) {
            result.push(false);
            continue;
        }
        result.push(side < 0 && a > b || side > 0 && a < b);
        if (a < b) side = -1;
        else if (a > b) side = 1;
    }
    return result;
}
function monotonic(source, length, step) {
    const result = [];
    let count = 0;
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        const prev = i > 0 ? source[i - 1] : NaN;
        if (Number.isFinite(v) && Number.isFinite(prev)) count = step(v, prev) ? count + 1 : 0;
        result.push(count >= length);
    }
    return result;
}
export function rising(source, length) {
    checkPositiveLength('rising', length, 0);
    return monotonic(source, length, gt);
}
export function falling(source, length) {
    checkPositiveLength('falling', length, 0);
    return monotonic(source, length, lt);
}
export function roc(source, length) {
    checkPositiveLength('roc', length, 0);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (i < length) {
            result.push(NaN);
        } else {
            const oldValue = source[i - length];
            if (isNaN(oldValue) || isNaN(source[i])) {
                result.push(NaN);
            } else {
                const changeValue = source[i] - oldValue;
                result.push(100 * changeValue / oldValue);
            }
        }
    }
    return result;
}
export function mom(source, length) {
    checkPositiveLength('mom', length, 0);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (i < length) {
            result.push(NaN);
        } else {
            if (isNaN(source[i]) || isNaN(source[i - length])) {
                result.push(NaN);
            } else {
                result.push(source[i] - source[i - length]);
            }
        }
    }
    return result;
}
export function dev(source, length) {
    checkPositiveLength('dev', length, 0);
    const len = Math.floor(length);
    return sma(source, len).map((mean, i)=>{
        if (i < len - 1 || Number.isNaN(mean)) return NaN;
        let sum = 0;
        for(let k = 0; k < len; k++)sum += Math.abs(source[i - k] - mean);
        return sum / len;
    });
}
export function variance(source, length, biased = true) {
    return varianceOf(source, length, biased, 'ta.variance');
}
function varianceOf(source, length, biased, name) {
    if (typeof length !== 'number') {
        const result = runningVarianceSeries(source, length, biased, name);
        return biased ? result : result.map((v, i)=>Math.floor(length[i]) > 1 ? v : NaN);
    }
    const len = Math.floor(length);
    checkSumLength(name, len, 0);
    if ((biased ? len : len - 1) <= 0) return source.map(()=>NaN);
    return runningVariance(source, len, biased);
}
export function median(source, length) {
    checkPositiveLength('median', length, 0);
    const len = Math.floor(length);
    const n = source.length;
    const out = new Array(n).fill(NaN);
    if (!(len >= 1)) return out;
    const sorted = [];
    const kept = new Float64Array(n);
    let count = 0;
    const bound = (v, after)=>{
        let lo = 0;
        let hi = sorted.length;
        while(lo < hi){
            const m = lo + hi >> 1;
            if (after ? sorted[m] <= v : sorted[m] < v) lo = m + 1;
            else hi = m;
        }
        return lo;
    };
    const mid = Math.floor(len / 2);
    for(let i = 0; i < n; i++){
        const x = source[i];
        if (Number.isFinite(x)) {
            kept[count++] = x;
            sorted.splice(bound(x, false), 0, x);
            if (count > len) sorted.splice(bound(kept[count - 1 - len], true) - 1, 1);
        }
        if (count >= len) out[i] = len % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    }
    return out;
}
export function swma(source) {
    return Array.from({
        length: source.length
    }, (_, i)=>i < 3 ? NaN : (source[i] + 2 * source[i - 1] + 2 * source[i - 2] + source[i - 3]) / 6);
}
export function vwma(source, length, volume) {
    checkPositiveLength('vwma->sma', length, 0);
    if (!volume) {
        throw new Error('ta.vwma() requires volume series. ' + 'Either pass it explicitly or use createContext({ chart: { ..., volume } }) for implicit data.');
    }
    const sourceTimesVolume = [];
    for(let i = 0; i < source.length; i++){
        sourceTimesVolume.push(source[i] * volume[i]);
    }
    const numerator = sma(sourceTimesVolume, length);
    const denominator = sma(volume, length);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (denominator[i] === 0 || isNaN(denominator[i])) {
            result.push(NaN);
        } else {
            result.push(numerator[i] / denominator[i]);
        }
    }
    return result;
}
export function linreg(source, length, offset = 0) {
    checkPositiveLength('linreg', length, 0);
    const result = [];
    const len = Math.floor(length);
    for(let i = 0; i < source.length; i++){
        if (i < len - 1) {
            result.push(NaN);
        } else {
            let hasNaN = false;
            for(let j = 0; j < len; j++){
                if (isNaN(source[i - j])) {
                    hasNaN = true;
                    break;
                }
            }
            if (hasNaN) {
                result.push(NaN);
            } else {
                let sumX = 0;
                let sumY = 0;
                let sumXY = 0;
                let sumX2 = 0;
                for(let j = 0; j < len; j++){
                    const x = j + 1;
                    const y = source[i - (len - 1 - j)];
                    sumX += x;
                    sumY += y;
                    sumXY += x * y;
                    sumX2 += x * x;
                }
                const slope = (len * sumXY - sumX * sumY) / (len * sumX2 - sumX * sumX);
                const intercept = sumY / len - slope * sumX / len + slope;
                result.push(intercept + slope * (len - 1 - offset));
            }
        }
    }
    return result;
}
export function correlation(source1, source2, length) {
    checkPositiveLength('correlation', length, 0);
    const product = Array.from({
        length: source1.length
    }, (_, i)=>{
        const v1 = source1[i];
        const v2 = source2[i];
        return v1 === null || v1 === undefined || v2 === null || v2 === undefined ? NaN : v1 * v2;
    });
    const meanXY = sma(product, length);
    const meanX = sma(source1, length);
    const meanY = sma(source2, length);
    const varX = variance(source1, length);
    const varY = variance(source2, length);
    return meanXY.map((mxy, i)=>{
        const cov = mxy - meanX[i] * meanY[i];
        if (Number.isNaN(cov)) return NaN;
        if (Math.abs(cov) <= 1e-10) return 0;
        const denominator = Math.sqrt(varX[i] * varY[i]);
        return denominator === 0 ? NaN : cov / denominator;
    });
}
export function percentrank(source, length) {
    checkPositiveLength('percentrank', length, 0);
    const result = [];
    for(let i = 0; i < source.length; i++){
        const currentValue = source[i];
        if (i < length) {
            result.push(NaN);
            continue;
        }
        let countLessOrEqual = 0;
        for(let j = 1; j <= length; j++){
            if (le(source[i - j], currentValue)) countLessOrEqual++;
        }
        result.push(countLessOrEqual * 100 / length);
    }
    return result;
}
export function cci(source, length) {
    checkPositiveLength('cci', length, 0);
    const smaValues = sma(source, length);
    const devValues = dev(source, length);
    let last = 0;
    return smaValues.map((mean, i)=>{
        const d = devValues[i];
        if (Number.isNaN(mean) || Number.isNaN(d)) return NaN;
        if (!eq(d, 0)) last = (source[i] - mean) / (0.015 * d);
        return last;
    });
}
export function stoch(source, high, low, length) {
    checkPositiveLength('stoch->highest', length, 0);
    const result = [];
    const lowestValues = lowest(low, length);
    const highestValues = highest(high, length);
    let previous = NaN;
    for(let i = 0; i < source.length; i++){
        const lo = lowestValues[i];
        const k = 100 * (source[i] - lo) / (highestValues[i] - lo);
        if (!Number.isNaN(k)) previous = k;
        result.push(previous);
    }
    return result;
}
export function mfi(source, length, volume) {
    checkPositiveLength('mfi', length, 0);
    if (!volume) {
        throw new Error('ta.mfi() requires volume series. ' + 'Either pass it explicitly or use createContext({ chart: { ..., volume } }) for implicit data.');
    }
    const upperFlow = [];
    const lowerFlow = [];
    for(let i = 0; i < source.length; i++){
        const change = i === 0 ? NaN : source[i] - source[i - 1];
        const flow = volume[i] * source[i];
        upperFlow.push(le(change, 0) ? 0 : flow);
        lowerFlow.push(ge(change, 0) ? 0 : flow);
    }
    const upper = runningSum(upperFlow, length);
    const lower = runningSum(lowerFlow, length);
    const zero = (x)=>Math.abs(x) <= 1e-10 ? 0 : x;
    return upper.map((sumUp, i)=>{
        const u = zero(sumUp);
        const l = zero(lower[i]);
        if (Number.isNaN(u) || Number.isNaN(l)) return NaN;
        if (l === 0) return 100;
        const ratio = 1 + u / l;
        return ratio === 0 ? NaN : 100 - 100 / ratio;
    });
}
export function hma(source, length) {
    checkPositiveLength('hma', length, 0);
    const halfLength = Math.floor(length / 2);
    const sqrtLength = Math.floor(Math.sqrt(length));
    const wmaHalf = wma(source, halfLength);
    const wmaFull = wma(source, length);
    const diff = [];
    for(let i = 0; i < source.length; i++){
        diff.push(2 * wmaHalf[i] - wmaFull[i]);
    }
    return wma(diff, sqrtLength);
}
export function sar(start, inc, max, high, low, close) {
    if (!high || !low || !close) {
        throw new Error('ta.sar() requires high, low, and close series. ' + 'Either pass them explicitly or use createContext({ chart: { high, low, close } }) for implicit data.');
    }
    const result = [];
    let sarValue = NaN;
    let extremePoint = NaN;
    let acceleration = start;
    let isUpTrend = false;
    let isFirstTrendBar = false;
    for(let i = 0; i < close.length; i++){
        if (i === 0) {
            result.push(NaN);
            continue;
        }
        if (i === 1) {
            if (close[i] > close[i - 1]) {
                isUpTrend = true;
                extremePoint = high[i];
                sarValue = low[i - 1];
            } else {
                isUpTrend = false;
                extremePoint = low[i];
                sarValue = high[i - 1];
            }
            isFirstTrendBar = true;
            acceleration = start;
        }
        sarValue = sarValue + acceleration * (extremePoint - sarValue);
        if (isUpTrend) {
            if (sarValue > low[i]) {
                isFirstTrendBar = true;
                isUpTrend = false;
                sarValue = Math.max(high[i], extremePoint);
                extremePoint = low[i];
                acceleration = start;
            }
        } else {
            if (sarValue < high[i]) {
                isFirstTrendBar = true;
                isUpTrend = true;
                sarValue = Math.min(low[i], extremePoint);
                extremePoint = high[i];
                acceleration = start;
            }
        }
        if (!isFirstTrendBar) {
            if (isUpTrend) {
                if (high[i] > extremePoint) {
                    extremePoint = high[i];
                    acceleration = Math.min(acceleration + inc, max);
                }
            } else {
                if (low[i] < extremePoint) {
                    extremePoint = low[i];
                    acceleration = Math.min(acceleration + inc, max);
                }
            }
        }
        if (isUpTrend) {
            sarValue = Math.min(sarValue, low[i - 1]);
            if (i > 1) {
                sarValue = Math.min(sarValue, low[i - 2]);
            }
        } else {
            sarValue = Math.max(sarValue, high[i - 1]);
            if (i > 1) {
                sarValue = Math.max(sarValue, high[i - 2]);
            }
        }
        result.push(sarValue);
        isFirstTrendBar = false;
    }
    return result;
}
function pivot(source, leftbars, rightbars, isHigh) {
    const { values, bars, last } = keptValues(source);
    if (typeof leftbars === 'number' && typeof rightbars === 'number') {
        return pivotConstant(values, bars, last, Math.trunc(leftbars), Math.trunc(rightbars), isHigh);
    }
    return Array.from(source, (_, i)=>{
        const left = Math.trunc(typeof leftbars === 'number' ? leftbars : leftbars[i]);
        const right = Math.trunc(typeof rightbars === 'number' ? rightbars : rightbars[i]);
        const k = last[i];
        if (!(i >= left + right) || k < 0) return NaN;
        let best = k;
        for(let j = k - 1; j >= 0 && j >= k - left - right; j--){
            if (isHigh ? values[j] > values[best] : values[j] < values[best]) best = j;
        }
        return bars[best] === i - right ? values[best] : NaN;
    });
}
function pivotConstant(values, bars, last, left, right, isHigh) {
    const out = new Array(last.length);
    const deque = new Int32Array(values.length);
    let head = 0;
    let tail = 0;
    let added = 0;
    for(let i = 0; i < last.length; i++){
        const k = last[i];
        for(; added <= k; added++){
            const v = values[added];
            while(tail > head && (isHigh ? values[deque[tail - 1]] <= v : values[deque[tail - 1]] >= v))tail--;
            deque[tail++] = added;
        }
        if (!(i >= left + right) || k < 0) {
            out[i] = NaN;
            continue;
        }
        const first = k - Math.max(0, left + right);
        while(deque[head] < first)head++;
        const best = deque[head];
        out[i] = bars[best] === i - right ? values[best] : NaN;
    }
    return out;
}
export function pivothigh(sourceOrLeftbars, leftbarsOrRightbars, rightbars, high) {
    if (rightbars === undefined) {
        if (!high) {
            throw new Error('ta.pivothigh() requires high series when using two-parameter version.');
        }
        return pivot(high, sourceOrLeftbars, leftbarsOrRightbars, true);
    }
    return pivot(sourceOrLeftbars, leftbarsOrRightbars, rightbars, true);
}
export function pivotlow(sourceOrLeftbars, leftbarsOrRightbars, rightbars, low) {
    if (rightbars === undefined) {
        if (!low) {
            throw new Error('ta.pivotlow() requires low series when using two-parameter version.');
        }
        return pivot(low, sourceOrLeftbars, leftbarsOrRightbars, false);
    }
    return pivot(sourceOrLeftbars, leftbarsOrRightbars, rightbars, false);
}
export function barssince(condition) {
    const result = [];
    let barsSinceTrue = NaN;
    for(let i = 0; i < condition.length; i++){
        if (condition[i]) {
            barsSinceTrue = 0;
        } else if (!isNaN(barsSinceTrue)) {
            barsSinceTrue++;
        }
        result.push(barsSinceTrue);
    }
    return result;
}
export function valuewhen(condition, source, occurrence) {
    const result = [];
    for(let i = 0; i < condition.length; i++){
        let occurrenceCount = 0;
        let foundValue = NaN;
        for(let j = i; j >= 0; j--){
            if (condition[j]) {
                if (occurrenceCount === occurrence) {
                    foundValue = source[j];
                    break;
                }
                occurrenceCount++;
            }
        }
        result.push(foundValue);
    }
    return result;
}
export function dmi(diLength, adxSmoothing, high, low, close) {
    const len = Math.max(high.length, low.length, close.length);
    const plusDM = [];
    const minusDM = [];
    for(let i = 0; i < len; i++){
        const up = i === 0 ? NaN : high[i] - high[i - 1];
        const down = i === 0 ? NaN : low[i - 1] - low[i];
        plusDM.push(Number.isNaN(up) ? NaN : gt(up, down) && gt(up, 0) ? up : 0);
        minusDM.push(Number.isNaN(down) ? NaN : gt(down, up) && gt(down, 0) ? down : 0);
    }
    const trur = rma(tr(false, high, low, close), diLength);
    const smoothedPlus = rma(plusDM, diLength);
    const smoothedMinus = rma(minusDM, diLength);
    const directional = (smoothed)=>{
        let last = NaN;
        return smoothed.map((v, i)=>{
            const t = trur[i];
            const value = t === 0 ? NaN : 100 * v / t;
            if (!Number.isNaN(value)) last = value;
            return last;
        });
    };
    const plusDI = directional(smoothedPlus);
    const minusDI = directional(smoothedMinus);
    const dx = plusDI.map((plus, i)=>{
        const minus = minusDI[i];
        const sum = plus + minus;
        return Math.abs(plus - minus) / (eq(sum, 0) ? 1 : sum);
    });
    const adx = rma(dx, adxSmoothing).map((v)=>100 * v);
    return [
        plusDI,
        minusDI,
        adx
    ];
}
export function tsi(source, shortLength, longLength) {
    checkPositiveLength('tsi->ema', shortLength, 0);
    const momentum = [];
    for(let i = 0; i < source.length; i++){
        if (i === 0) {
            momentum.push(NaN);
        } else {
            momentum.push(source[i] - source[i - 1]);
        }
    }
    const smoothedMomentum = ema(ema(momentum, longLength), shortLength);
    const absMomentum = momentum.map(Math.abs);
    const smoothedAbsMomentum = ema(ema(absMomentum, longLength), shortLength);
    return smoothedMomentum.map((m, i)=>{
        const d = smoothedAbsMomentum[i];
        return d === 0 ? NaN : m / d;
    });
}
export function cmo(source, length) {
    checkPositiveLength('cmo', length, 0);
    const up = [];
    const down = [];
    for(let i = 0; i < source.length; i++){
        const mom = i > 0 ? source[i] - source[i - 1] : NaN;
        up.push(mom >= 0 ? mom : 0);
        down.push(mom >= 0 ? 0 : -mom);
    }
    const sm1 = runningSum(up, length);
    const sm2 = runningSum(down, length);
    return sm1.map((s1, i)=>100 * (s1 - sm2[i]) / (s1 + sm2[i]));
}
export function kc(source, length, mult, useTrueRange = true, high, low, close) {
    checkPositiveLength('kc', length, 0);
    const middle = ema(source, length);
    let range;
    if (useTrueRange) {
        if (!high || !low || !close) {
            throw new Error('ta.kc() with useTrueRange=true requires high, low, and close data');
        }
        range = tr(false, high, low, close);
    } else {
        if (!high || !low) {
            throw new Error('ta.kc() requires high and low data');
        }
        range = [];
        for(let i = 0; i < high.length; i++){
            range.push(high[i] - low[i]);
        }
    }
    const rangeEma = ema(range, length);
    const upper = [];
    const lower = [];
    for(let i = 0; i < middle.length; i++){
        upper.push(middle[i] + rangeEma[i] * mult);
        lower.push(middle[i] - rangeEma[i] * mult);
    }
    return [
        middle,
        upper,
        lower
    ];
}
export function bbw(source, length, mult) {
    checkPositiveLength('bbw', length, 0);
    const [basis, upper, lower] = bb(source, length, mult);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (basis[i] === 0) {
            result.push(NaN);
        } else {
            const width = (upper[i] - lower[i]) / basis[i] * 100;
            result.push(width);
        }
    }
    return result;
}
export function wpr(high, low, close, length = 14) {
    checkPositiveLength('wpr', length, 0);
    const highs = highest(high, length);
    const lows = lowest(low, length);
    return Array.from({
        length: close.length
    }, (_, i)=>{
        const hmax = highs[i];
        const range = hmax - lows[i];
        return range === 0 ? NaN : 100 * (close[i] - hmax) / range;
    });
}
export function vwap(source, volume, anchor, stdev_mult) {
    if (source.length !== volume.length) {
        throw new Error('ta.vwap: source and volume must have the same length');
    }
    const mid = [];
    const upper = [];
    const lower = [];
    let sumPV = NaN;
    let sumV = NaN;
    let sumPPV = NaN;
    for(let i = 0; i < source.length; i++){
        const s = source[i];
        const v = volume[i];
        if (anchor ? anchor[i] : i === 0) {
            sumPV = s * v;
            sumV = v;
            sumPPV = s * s * v;
        } else {
            sumPV += s * v;
            sumV += v;
            sumPPV += s * s * v;
        }
        const m = sumV === 0 ? NaN : sumPV / sumV;
        mid.push(m);
        if (stdev_mult !== undefined) {
            const sd = Math.sqrt(Math.max(0, sumPPV / sumV - m * m));
            upper.push(m + stdev_mult * sd);
            lower.push(m - stdev_mult * sd);
        }
    }
    return stdev_mult === undefined ? mid : [
        mid,
        upper,
        lower
    ];
}
export function alma(source, length = 9, offset = 0.85, sigma = 6, floor = false) {
    checkPositiveLength('alma', length, 0);
    const result = [];
    const m = floor ? Math.floor(offset * (length - 1)) : offset * (length - 1);
    const s = length / sigma;
    const weights = [];
    let weightSum = 0;
    for(let i = 0; i < length; i++){
        const weight = Math.exp(-1 * Math.pow(i - m, 2) / (2 * Math.pow(s, 2)));
        weights.push(weight);
        weightSum += weight;
    }
    for(let i = 0; i < length; i++){
        weights[i] /= weightSum;
    }
    for(let i = 0; i < source.length; i++){
        if (i < length - 1) {
            result.push(NaN);
            continue;
        }
        let almaValue = 0;
        for(let j = 0; j < length; j++){
            almaValue += source[i - length + 1 + j] * weights[j];
        }
        result.push(almaValue);
    }
    return result;
}
export function kcw(source, length = 20, mult = 2, useTrueRange = true, high, low, close) {
    const [basis, upper, lower] = kc(source, length, mult, useTrueRange, high, low, close);
    const result = [];
    for(let i = 0; i < source.length; i++){
        if (isNaN(basis[i]) || basis[i] === 0) {
            result.push(NaN);
        } else {
            result.push((upper[i] - lower[i]) / basis[i]);
        }
    }
    return result;
}
export function range(source, length) {
    checkPositiveLength('range', length, 0);
    return source.map((_, i)=>{
        const values = lastValues(source, i, length);
        return values ? Math.max(...values) - Math.min(...values) : NaN;
    });
}
export function highestbars(source, length) {
    return extremeOffset(source, length, false);
}
export function lowestbars(source, length) {
    return extremeOffset(source, length, true);
}
export function max(source) {
    let best = NaN;
    return source.map((x)=>{
        if (Number.isFinite(x) && !(x <= best)) best = x;
        return best;
    });
}
export function min(source) {
    let best = NaN;
    return source.map((x)=>{
        if (Number.isFinite(x) && !(x >= best)) best = x;
        return best;
    });
}
export function cog(source, length = 10) {
    checkPositiveLength('cog', length, 0);
    const len = Math.floor(length);
    return runningSum(source, len).map((sum, i)=>{
        if (i < len - 1 || Number.isNaN(sum) || sum === 0) return NaN;
        let num = 0;
        for(let k = 0; k < len; k++)num += source[i - k] * (k + 1);
        return -num / sum;
    });
}
export function mode(source, length) {
    checkPositiveLength('mode', length, 0);
    const result = [];
    const len = Math.floor(length);
    const seen = [];
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        if (Number.isFinite(v)) seen.push(v);
        if (seen.length < len) {
            result.push(NaN);
            continue;
        }
        const values = seen.slice(seen.length - len);
        const frequencyMap = new Map();
        for (const value of values){
            frequencyMap.set(value, (frequencyMap.get(value) || 0) + 1);
        }
        let maxFrequency = 0;
        frequencyMap.forEach((freq)=>{
            if (freq > maxFrequency) {
                maxFrequency = freq;
            }
        });
        const modesWithMaxFreq = [];
        frequencyMap.forEach((freq, value)=>{
            if (freq === maxFrequency) {
                modesWithMaxFreq.push(value);
            }
        });
        result.push(Math.min(...modesWithMaxFreq));
    }
    return result;
}
export function percentile_linear_interpolation(source, length, percentage) {
    checkPositiveLength('percentile_linear_interpolation', length, 0);
    return sortedWindow(source, length, (s)=>{
        const pos = percentage / 100 * length - 0.5;
        if (pos <= 0) return s[0];
        if (pos >= length - 1) return s[length - 1];
        const lo = Math.floor(pos);
        return s[lo] + (pos - lo) * (s[lo + 1] - s[lo]);
    });
}
function sortedWindow(source, length, fn) {
    const result = [];
    const values = [];
    const bars = [];
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        let k = 0;
        while(k < values.length && !(values[k] >= v))k++;
        values.splice(k, 0, v);
        bars.splice(k, 0, i);
        if (i >= length) {
            const old = bars.indexOf(i - length);
            values.splice(old, 1);
            bars.splice(old, 1);
        }
        result.push(i < length - 1 ? NaN : fn(values));
    }
    return result;
}
export function percentile_nearest_rank(source, length, percentage) {
    checkPositiveLength('percentile_nearest_rank', length, 0);
    const rank = Math.min(length, Math.max(1, Math.ceil(percentage / 100 * length)));
    return sortedWindow(source, length, (s)=>s[rank - 1]);
}
export function rci(source, length) {
    checkPositiveLength('rci', length, 0);
    const len = Math.floor(length);
    const result = [];
    const ring = new Array(len + 1).fill(0);
    for(let i = 0; i < source.length; i++){
        const v = source[i];
        if (Number.isNaN(v)) {
            result.push(i > 0 ? result[i - 1] : NaN);
            continue;
        }
        ring[i % (len + 1)] = v;
        if (i < len) {
            result.push(NaN);
            continue;
        }
        const values = Array.from({
            length: len
        }, (_, j)=>ring[(i - j) % (len + 1)]);
        const order = values.map((_, j)=>j).sort((a, b)=>values[a] - values[b]);
        const ranks = new Array(len);
        for(let g = 0; g < len;){
            const anchor = values[order[g]];
            let end = g + 1;
            while(end < len && values[order[end]] - anchor < 1e-10)end++;
            const avgRank = len - 1 - (g + g + (end - g) - 1) / 2;
            for(let k = g; k < end; k++)ranks[order[k]] = avgRank;
            g = end;
        }
        let sumX = 0;
        let sumY = 0;
        let sumX2 = 0;
        let sumY2 = 0;
        for(let k = 0; k < len; k++){
            const y = ranks[k];
            sumX += k;
            sumY += y;
            sumX2 += k * k;
            sumY2 += y * y;
        }
        const meanX = sumX / len;
        const meanY = sumY / len;
        const varX = sumX2 / len - meanX * meanX;
        const varY = sumY2 / len - meanY * meanY;
        if (!(varX > 0) || !(varY > 0)) {
            result.push(NaN);
            continue;
        }
        let cov = 0;
        for(let k = 0; k < len; k++)cov += (k - meanX) * (ranks[k] - meanY);
        cov /= len;
        result.push(100 * cov / (Math.sqrt(varX) * Math.sqrt(varY)));
    }
    return result;
}
export function pivot_point_levels(type, anchor, developing = false, high, low, close, open) {
    const typeStr = typeof type === 'string' ? type : String(type[0]);
    const isDeveloping = typeof developing === 'boolean' ? developing : Boolean(developing[0]);
    if (typeStr === 'Woodie' && isDeveloping) {
        throw new Error('Error on bar 0: The `developing` parameter of the `ta.pivot_point_levels()` cannot be `true` when `type` is "Woodie".');
    }
    const n = anchor.length;
    for (const [s, name] of [
        [
            high,
            'High'
        ],
        [
            low,
            'Low'
        ],
        [
            close,
            'Close'
        ],
        [
            open,
            'Open'
        ]
    ]){
        if (s && s.length !== n) throw new Error(`${name} series length mismatch`);
    }
    const at = (s, i)=>s ? s[i] ?? NaN : NaN;
    const results = Array.from({
        length: 11
    }, ()=>new Array(n));
    let curH = NaN, curL = NaN, curO = NaN;
    let prevH = NaN, prevL = NaN, prevC = NaN, prevO = NaN;
    let anchored = false;
    for(let i = 0; i < n; i++){
        const h = at(high, i), l = at(low, i);
        if (i === 0) {
            curH = h;
            curL = l;
            curO = at(open, i);
        }
        if (anchor[i]) {
            prevH = curH;
            prevL = curL;
            prevC = i > 0 ? at(close, i - 1) : NaN;
            prevO = curO;
            curH = h;
            curL = l;
            curO = at(open, i);
            anchored = true;
        } else if (i > 0) {
            if (h > curH || Number.isNaN(curH)) curH = h;
            if (l < curL || Number.isNaN(curL)) curL = l;
        }
        const levels = isDeveloping ? pivotLevels(typeStr, curH, curL, at(close, i), curO, at(close, i)) : anchored ? pivotLevels(typeStr, prevH, prevL, prevC, prevO, curO) : NA_LEVELS;
        for(let k = 0; k < 11; k++)results[k][i] = levels[k];
    }
    return results;
}
const NA_LEVELS = new Array(11).fill(NaN);
function pivotLevels(type, h, l, c, o, wo) {
    const N = NaN;
    const r = h - l;
    switch(type){
        case 'Traditional':
            {
                const p = (h + l + c) / 3;
                return [
                    p,
                    2 * p - l,
                    2 * p - h,
                    p + r,
                    p - r,
                    p * 2 + (h - 2 * l),
                    p * 2 - (2 * h - l),
                    p * 3 + (h - 3 * l),
                    p * 3 - (3 * h - l),
                    p * 4 + (h - 4 * l),
                    p * 4 - (4 * h - l)
                ];
            }
        case 'Fibonacci':
            {
                const p = (h + l + c) / 3;
                return [
                    p,
                    p + 0.382 * r,
                    p - 0.382 * r,
                    p + 0.618 * r,
                    p - 0.618 * r,
                    p + 1 * r,
                    p - 1 * r,
                    N,
                    N,
                    N,
                    N
                ];
            }
        case 'Classic':
            {
                const p = (h + l + c) / 3;
                return [
                    p,
                    2 * p - l,
                    2 * p - h,
                    p + r,
                    p - r,
                    p + 2 * r,
                    p - 2 * r,
                    p + 3 * r,
                    p - 3 * r,
                    N,
                    N
                ];
            }
        case 'Woodie':
            {
                const p = (h + l + 2 * wo) / 4;
                const r3 = h + 2 * (p - l);
                const s3 = l - 2 * (h - p);
                return [
                    p,
                    2 * p - l,
                    2 * p - h,
                    p + r,
                    p - r,
                    r3,
                    s3,
                    r3 + r,
                    s3 - r,
                    N,
                    N
                ];
            }
        case 'DM':
            {
                const x = c < o ? h + 2 * l + c : c > o ? 2 * h + l + c : h + l + 2 * c;
                return [
                    x / 4,
                    x / 2 - l,
                    x / 2 - h,
                    N,
                    N,
                    N,
                    N,
                    N,
                    N,
                    N,
                    N
                ];
            }
        case 'Camarilla':
            {
                const p = (h + l + c) / 3;
                const r5 = h / l * c;
                return [
                    p,
                    c + r * 1.1 / 12,
                    c - r * 1.1 / 12,
                    c + r * 1.1 / 6,
                    c - r * 1.1 / 6,
                    c + r * 1.1 / 4,
                    c - r * 1.1 / 4,
                    c + r * 1.1 / 2,
                    c - r * 1.1 / 2,
                    r5,
                    2 * c - r5
                ];
            }
        default:
            return NA_LEVELS;
    }
}
export function ichimoku(conversionPeriods, basePeriods, laggingSpan2Periods, displacement, high, low, close) {
    const length = high.length;
    const highestConversion = highest(high, conversionPeriods);
    const lowestConversion = lowest(low, conversionPeriods);
    const tenkanSen = [];
    for(let i = 0; i < length; i++){
        if (isNaN(highestConversion[i]) || isNaN(lowestConversion[i])) {
            tenkanSen.push(NaN);
        } else {
            tenkanSen.push((highestConversion[i] + lowestConversion[i]) / 2);
        }
    }
    const highestBase = highest(high, basePeriods);
    const lowestBase = lowest(low, basePeriods);
    const kijunSen = [];
    for(let i = 0; i < length; i++){
        if (isNaN(highestBase[i]) || isNaN(lowestBase[i])) {
            kijunSen.push(NaN);
        } else {
            kijunSen.push((highestBase[i] + lowestBase[i]) / 2);
        }
    }
    const senkouSpanA = [];
    for(let i = 0; i < length; i++){
        const sourceIndex = i - displacement;
        if (sourceIndex < 0 || isNaN(tenkanSen[sourceIndex]) || isNaN(kijunSen[sourceIndex])) {
            senkouSpanA.push(NaN);
        } else {
            senkouSpanA.push((tenkanSen[sourceIndex] + kijunSen[sourceIndex]) / 2);
        }
    }
    const highestLagging = highest(high, laggingSpan2Periods);
    const lowestLagging = lowest(low, laggingSpan2Periods);
    const senkouSpanB = [];
    for(let i = 0; i < length; i++){
        const sourceIndex = i - displacement;
        if (sourceIndex < 0 || isNaN(highestLagging[sourceIndex]) || isNaN(lowestLagging[sourceIndex])) {
            senkouSpanB.push(NaN);
        } else {
            senkouSpanB.push((highestLagging[sourceIndex] + lowestLagging[sourceIndex]) / 2);
        }
    }
    const chikouSpan = [];
    for(let i = 0; i < length; i++){
        const sourceIndex = i + displacement;
        if (sourceIndex >= length || isNaN(close[sourceIndex])) {
            chikouSpan.push(NaN);
        } else {
            chikouSpan.push(close[sourceIndex]);
        }
    }
    return [
        tenkanSen,
        kijunSen,
        senkouSpanA,
        senkouSpanB,
        chikouSpan
    ];
}
export function zigzag(deviation = 5.0, depth = 10, backstep = 3, source, high, low) {
    let highSource;
    let lowSource;
    if (high && low) {
        highSource = high;
        lowSource = low;
    } else if (source) {
        highSource = source;
        lowSource = source;
    } else {
        throw new Error('ta.zigzag() requires either source series or high/low series. ' + 'Either pass them explicitly or use createContext({ chart: { high, low, close } }) for implicit data.');
    }
    const length = highSource.length;
    if (lowSource.length !== length) {
        throw new Error('ta.zigzag: high and low must have the same length');
    }
    const zigzagValues = new Array(length).fill(NaN);
    const directions = new Array(length).fill(0);
    const isPivot = new Array(length).fill(false);
    const getDeviation = (price1, price2)=>{
        if (Math.abs(price1) < 1e-10 || isNaN(price1) || isNaN(price2)) return 0;
        return Math.abs((price2 - price1) / price1) * 100;
    };
    let lastConfirmedPivot = null;
    let potentialPivot = null;
    let currentDirection = 0;
    const confirmedPivots = [];
    let startIndex;
    let initialHighest = -Infinity;
    let initialLowest = Infinity;
    let initialHighIndex = -1;
    let initialLowIndex = -1;
    for(let i = 0; i < Math.min(depth, length); i++){
        if (!isNaN(highSource[i]) && highSource[i] > initialHighest) {
            initialHighest = highSource[i];
            initialHighIndex = i;
        }
        if (!isNaN(lowSource[i]) && lowSource[i] < initialLowest) {
            initialLowest = lowSource[i];
            initialLowIndex = i;
        }
    }
    if (initialHighIndex >= 0 && initialLowIndex >= 0) {
        if (initialLowIndex <= initialHighIndex) {
            lastConfirmedPivot = {
                index: initialLowIndex,
                price: initialLowest,
                type: 'low'
            };
            currentDirection = 1;
        } else {
            lastConfirmedPivot = {
                index: initialHighIndex,
                price: initialHighest,
                type: 'high'
            };
            currentDirection = -1;
        }
        confirmedPivots.push(lastConfirmedPivot);
        startIndex = lastConfirmedPivot.index + 1;
    } else {
        startIndex = depth;
    }
    for(let i = Math.max(startIndex, depth); i < length; i++){
        const currentHigh = highSource[i];
        const currentLow = lowSource[i];
        if (isNaN(currentHigh) || isNaN(currentLow)) {
            directions[i] = currentDirection;
            continue;
        }
        let isPotentialHigh = true;
        for(let j = 1; j <= backstep && i - j >= 0; j++){
            if (!isNaN(highSource[i - j]) && highSource[i - j] >= currentHigh) {
                isPotentialHigh = false;
                break;
            }
        }
        let isPotentialLow = true;
        for(let j = 1; j <= backstep && i - j >= 0; j++){
            if (!isNaN(lowSource[i - j]) && lowSource[i - j] <= currentLow) {
                isPotentialLow = false;
                break;
            }
        }
        if (currentDirection === 1) {
            if (isPotentialHigh) {
                if (potentialPivot === null || potentialPivot.type !== 'high') {
                    if (lastConfirmedPivot && getDeviation(lastConfirmedPivot.price, currentHigh) >= deviation) {
                        potentialPivot = {
                            index: i,
                            price: currentHigh,
                            type: 'high'
                        };
                    }
                } else {
                    if (currentHigh > potentialPivot.price) {
                        potentialPivot = {
                            index: i,
                            price: currentHigh,
                            type: 'high'
                        };
                    }
                }
            }
            if (potentialPivot && potentialPivot.type === 'high') {
                const deviationFromPotential = getDeviation(potentialPivot.price, currentLow);
                if (deviationFromPotential >= deviation && i - potentialPivot.index >= backstep) {
                    confirmedPivots.push(potentialPivot);
                    lastConfirmedPivot = potentialPivot;
                    currentDirection = -1;
                    potentialPivot = null;
                }
            }
        } else if (currentDirection === -1) {
            if (isPotentialLow) {
                if (potentialPivot === null || potentialPivot.type !== 'low') {
                    if (lastConfirmedPivot && getDeviation(lastConfirmedPivot.price, currentLow) >= deviation) {
                        potentialPivot = {
                            index: i,
                            price: currentLow,
                            type: 'low'
                        };
                    }
                } else {
                    if (currentLow < potentialPivot.price) {
                        potentialPivot = {
                            index: i,
                            price: currentLow,
                            type: 'low'
                        };
                    }
                }
            }
            if (potentialPivot && potentialPivot.type === 'low') {
                const deviationFromPotential = getDeviation(potentialPivot.price, currentHigh);
                if (deviationFromPotential >= deviation && i - potentialPivot.index >= backstep) {
                    confirmedPivots.push(potentialPivot);
                    lastConfirmedPivot = potentialPivot;
                    currentDirection = 1;
                    potentialPivot = null;
                }
            }
        } else {
            if (lastConfirmedPivot) {
                if (lastConfirmedPivot.type === 'low' && getDeviation(lastConfirmedPivot.price, currentHigh) >= deviation) {
                    currentDirection = 1;
                } else if (lastConfirmedPivot.type === 'high' && getDeviation(lastConfirmedPivot.price, currentLow) >= deviation) {
                    currentDirection = -1;
                }
            }
        }
        directions[i] = currentDirection;
    }
    const lastPotentialWasAdded = potentialPivot !== null;
    if (potentialPivot) {
        confirmedPivots.push(potentialPivot);
    }
    for (const pivot of confirmedPivots){
        zigzagValues[pivot.index] = pivot.price;
        isPivot[pivot.index] = true;
    }
    let currentDir = 0;
    let pivotIdx = 0;
    const numConfirmed = lastPotentialWasAdded ? confirmedPivots.length - 1 : confirmedPivots.length;
    for(let i = 0; i < length; i++){
        while(pivotIdx < numConfirmed && confirmedPivots[pivotIdx].index <= i){
            const pivot = confirmedPivots[pivotIdx];
            currentDir = pivot.type === 'low' ? 1 : -1;
            pivotIdx++;
        }
        directions[i] = currentDir;
    }
    return [
        zigzagValues,
        directions,
        isPivot
    ];
}
export function obv(close, volume) {
    return cum(close.map((c, i)=>i === 0 ? NaN : Math.sign(c - close[i - 1]) * volume[i]));
}
export function pvt(close, volume) {
    return cum(close.map((c, i)=>i === 0 ? NaN : (c - close[i - 1]) / close[i - 1] * volume[i]));
}
export function accdist(high, low, close, volume) {
    let ad = 0;
    return close.map((c, i)=>{
        const h = high[i];
        const l = low[i];
        const mfv = (c - l - (h - c)) / (h - l) * volume[i];
        if (Number.isFinite(mfv)) ad += mfv;
        return ad;
    });
}
export function iii(high, low, close, volume) {
    return close.map((c, i)=>{
        const range = high[i] - low[i];
        return range === 0 ? NaN : (2 * c - high[i] - low[i]) / range * volume[i];
    });
}
export function wvad(open, high, low, close, volume) {
    return close.map((c, i)=>{
        const range = high[i] - low[i];
        return range === 0 ? NaN : (c - open[i]) / range * volume[i];
    });
}
export function wad(high, low, close) {
    return cum(close.map((c, i)=>{
        const prev = i === 0 ? NaN : close[i - 1];
        const mom = c - prev;
        if (mom > 0) return c - Math.min(low[i], prev);
        if (mom < 0) return c - Math.max(high[i], prev);
        return 0;
    }));
}
function volumeIndex(close, volume, use) {
    const result = [];
    let prevIndex = NaN;
    for(let i = 0; i < close.length; i++){
        const prev = !prevIndex ? 1 : prevIndex;
        const c = close[i];
        const prevC = i === 0 ? NaN : close[i - 1];
        let value = prev;
        if (c && prevC) {
            const prevV = i === 0 || Number.isNaN(volume[i - 1]) ? 0 : volume[i - 1];
            if (use(volume[i], prevV)) value = prev + (c - prevC) / prevC * prev;
        }
        result.push(value);
        prevIndex = value;
    }
    return result;
}
export function nvi(close, volume) {
    return volumeIndex(close, volume, (v, prevV)=>v < prevV);
}
export function pvi(close, volume) {
    return volumeIndex(close, volume, (v, prevV)=>v > prevV);
}
