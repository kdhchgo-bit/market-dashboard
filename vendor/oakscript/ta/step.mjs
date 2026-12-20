import { RunningSum, isNa } from './running-sum.mjs';
import { checkPositiveLength, checkSumLength, checkWindowLength } from './limits.mjs';
import { eq, ge, gt, le } from '../compare/index.mjs';
const skipped = (v)=>v === undefined || v === null || !Number.isFinite(v);
export class SumStep {
    sum = new RunningSum();
    stepped = false;
    step(value, length) {
        const len = Math.floor(length);
        this.stepped = len >= 1;
        if (!this.stepped) return NaN;
        return isNa(value) ? this.sum.stepNa(len) : this.sum.step(value, len);
    }
    commit() {
        if (this.stepped) this.sum.commit();
        this.stepped = false;
    }
    discard() {
        this.stepped = false;
    }
}
export class SmaStep {
    sum = new SumStep();
    step(value, length) {
        checkSumLength('ta.sma', Math.floor(length), 0);
        return this.sum.step(value, length) / Math.floor(length);
    }
    commit() {
        this.sum.commit();
    }
}
export class VarianceStep {
    name;
    sums = new SumStep();
    squares = new SumStep();
    constructor(name = 'ta.variance'){
        this.name = name;
    }
    step(value, length, biased = true) {
        const len = Math.floor(length);
        checkSumLength(this.name, len, 0);
        const sum = this.sums.step(value, len);
        const sq = this.squares.step(isNa(value) ? NaN : value * value, len);
        if ((biased ? len : len - 1) <= 0) return NaN;
        const mean = sum / len;
        return biased ? sq / len - mean * mean : sq / (len - 1) - mean * sum / (len - 1);
    }
    commit() {
        this.sums.commit();
        this.squares.commit();
    }
}
export class StdevStep {
    variance = new VarianceStep('ta.stdev');
    step(value, length, biased = true) {
        const v = this.variance.step(value, length, biased);
        return Number.isNaN(v) ? NaN : v > 0 ? Math.sqrt(v) : 0;
    }
    commit() {
        this.variance.commit();
    }
}
class SeededAverage {
    seed = new SumStep();
    value = NaN;
    count = 0;
    stepped = false;
    seeded = false;
    nextValue = NaN;
    nextCount = 0;
    len;
    constructor(name, length){
        checkPositiveLength(name, length, 0);
        this.len = Math.floor(length);
    }
    step(value) {
        this.stepped = true;
        this.seeded = false;
        this.nextValue = this.value;
        this.nextCount = this.count;
        if (skipped(value)) return NaN;
        this.nextCount = this.count + 1;
        if (this.count < this.len) {
            this.seeded = true;
            const s = this.seed.step(value, this.len);
            if (this.nextCount < this.len) return NaN;
            this.nextValue = s / this.len;
            return this.nextValue;
        }
        this.nextValue = this.next(value, this.value);
        return this.nextValue;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        if (this.seeded) this.seed.commit();
        else this.seed.discard();
        this.value = this.nextValue;
        this.count = this.nextCount;
    }
}
export class EmaStep extends SeededAverage {
    multiplier;
    constructor(length){
        super('ema', length);
        this.multiplier = 2 / (this.len + 1);
    }
    next(value, previous) {
        return (value - previous) * this.multiplier + previous;
    }
}
export class RmaStep extends SeededAverage {
    constructor(length, name = 'rma'){
        super(name, length);
    }
    next(value, previous) {
        return (value + (this.len - 1) * previous) / this.len;
    }
}
function wmaAdd(a, b) {
    const sum = a + b;
    return Math.abs(sum) <= 1e-10 * Math.max(1, Math.abs(a) + Math.abs(b)) ? 0 : sum;
}
export class WmaStep {
    filled = [];
    last = NaN;
    count = 0;
    stepped = false;
    nextFilled = NaN;
    nextValid = false;
    step(value, length) {
        const len = Math.floor(length);
        checkPositiveLength('wma', len, this.filled.length);
        this.stepped = true;
        const na = skipped(value);
        this.nextValid = !na;
        this.nextFilled = na ? this.last : value;
        if (na || !(len >= 1) || this.count + 1 < len) return NaN;
        const n = this.filled.length;
        let sum = 0;
        let weightSum = 0;
        for(let j = len - 1; j >= 0; j--){
            const weight = len - j;
            sum = wmaAdd(sum, (j === 0 ? this.nextFilled : this.filled[n - j]) * weight);
            weightSum += weight;
        }
        return sum / weightSum;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        if (this.nextValid) {
            this.last = this.nextFilled;
            this.count++;
        }
        this.filled.push(this.nextFilled);
    }
}
class HistoryStep {
    history = [];
    stepped = false;
    pending = NaN;
    keep(value) {
        this.stepped = true;
        this.pending = value;
    }
    back(k) {
        const i = this.history.length - k;
        return i >= 0 ? this.history[i] : NaN;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.history.push(this.pending);
    }
}
export class ChangeStep extends HistoryStep {
    length;
    constructor(length = 1){
        super(), this.length = length;
        checkPositiveLength('change', length, 0);
    }
    step(value) {
        this.keep(value);
        return this.history.length < this.length ? NaN : value - this.back(this.length);
    }
}
export class MomStep extends HistoryStep {
    length;
    constructor(length){
        super(), this.length = length;
        checkPositiveLength('mom', length, 0);
    }
    step(value) {
        this.keep(value);
        if (this.history.length < this.length) return NaN;
        const old = this.back(this.length);
        return Number.isNaN(value) || Number.isNaN(old) ? NaN : value - old;
    }
}
export class RocStep extends HistoryStep {
    length;
    constructor(length){
        super(), this.length = length;
        checkPositiveLength('roc', length, 0);
    }
    step(value) {
        this.keep(value);
        if (this.history.length < this.length) return NaN;
        const old = this.back(this.length);
        if (Number.isNaN(old) || Number.isNaN(value)) return NaN;
        return 100 * (value - old) / old;
    }
}
export class TrStep extends HistoryStep {
    handleNa;
    constructor(handleNa = false){
        super(), this.handleNa = handleNa;
    }
    step(high, low, close) {
        this.keep(close);
        const prev = this.back(1);
        if (this.history.length === 0 || Number.isNaN(prev)) return this.handleNa ? high - low : NaN;
        return Math.max(high - low, Math.abs(high - prev), Math.abs(low - prev));
    }
}
export class AtrStep {
    tr = new TrStep(true);
    rma;
    constructor(length){
        checkPositiveLength('atr->rma', length, 0);
        this.rma = new RmaStep(length, 'atr->rma');
    }
    step(high, low, close) {
        return this.rma.step(this.tr.step(high, low, close));
    }
    commit() {
        this.tr.commit();
        this.rma.commit();
    }
}
export class RsiStep extends HistoryStep {
    gains;
    losses;
    constructor(length){
        super();
        checkPositiveLength('rsi', length, 0, 'y');
        this.gains = new RmaStep(length);
        this.losses = new RmaStep(length);
    }
    step(value) {
        this.keep(value);
        if (this.history.length === 0) return NaN;
        const c = value - this.back(1);
        const up = this.gains.step(Number.isNaN(c) ? NaN : c > 0 ? c : 0);
        const down = this.losses.step(Number.isNaN(c) ? NaN : c < 0 ? -c : 0);
        if (eq(down, 0)) return 100;
        if (eq(up, 0)) return 0;
        return 100 - 100 / (1 + up / down);
    }
    commit() {
        super.commit();
        this.gains.commit();
        this.losses.commit();
    }
}
export class CumStep {
    sum = 0;
    next = 0;
    stepped = false;
    step(value) {
        this.stepped = true;
        this.next = this.sum;
        if (!Number.isFinite(value)) return NaN;
        this.next = this.sum + value;
        return this.next;
    }
    commit() {
        if (this.stepped) this.sum = this.next;
        this.stepped = false;
    }
}
class CrossTestStep {
    test;
    prevA = NaN;
    prevB = NaN;
    nextA = NaN;
    nextB = NaN;
    stepped = false;
    constructor(test){
        this.test = test;
    }
    step(a, b) {
        this.stepped = true;
        const both = !Number.isNaN(a) && !Number.isNaN(b);
        this.nextA = both ? a : this.prevA;
        this.nextB = both ? b : this.prevB;
        return this.test(a, b, this.prevA, this.prevB);
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.prevA = this.nextA;
        this.prevB = this.nextB;
    }
}
export class CrossoverStep extends CrossTestStep {
    constructor(){
        super((a, b, pa, pb)=>a > b && pa <= pb);
    }
}
export class CrossunderStep extends CrossTestStep {
    constructor(){
        super((a, b, pa, pb)=>a < b && pa >= pb);
    }
}
export class CrossStep {
    side = 0;
    next = 0;
    stepped = false;
    step(a, b) {
        this.stepped = true;
        this.next = this.side;
        if (Number.isNaN(a) || Number.isNaN(b)) return false;
        const crossed = this.side < 0 && a > b || this.side > 0 && a < b;
        if (a < b) this.next = -1;
        else if (a > b) this.next = 1;
        return crossed;
    }
    commit() {
        if (this.stepped) this.side = this.next;
        this.stepped = false;
    }
}
export class BarssinceStep {
    value = NaN;
    next = NaN;
    stepped = false;
    step(condition) {
        this.stepped = true;
        this.next = condition ? 0 : Number.isNaN(this.value) ? NaN : this.value + 1;
        return this.next;
    }
    commit() {
        if (this.stepped) this.value = this.next;
        this.stepped = false;
    }
}
export class ValuewhenStep {
    occurrence;
    values = [];
    pending = null;
    stepped = false;
    constructor(occurrence){
        this.occurrence = occurrence;
    }
    step(condition, value) {
        this.stepped = true;
        this.pending = condition ? value : null;
        const n = this.values.length + (condition ? 1 : 0);
        const k = n - 1 - this.occurrence;
        if (k < 0 || k >= n) return NaN;
        return k === this.values.length ? value : this.values[k] ?? NaN;
    }
    commit() {
        if (this.stepped && this.pending !== null) this.values.push(this.pending);
        this.stepped = false;
        this.pending = null;
    }
}
export class ObvStep extends HistoryStep {
    cum = new CumStep();
    step(close, volume) {
        this.keep(close);
        return this.cum.step(this.history.length === 0 ? NaN : Math.sign(close - this.back(1)) * volume);
    }
    commit() {
        super.commit();
        this.cum.commit();
    }
}
class ExtremeStep {
    lowest;
    values = [];
    bars = 0;
    pending = NaN;
    stepped = false;
    constructor(lowest){
        this.lowest = lowest;
    }
    step(value, length) {
        checkWindowLength(this.lowest ? 'lowest' : 'highest', length, this.bars);
        this.stepped = true;
        this.pending = value;
        const len = Math.trunc(length);
        const own = !skipped(value);
        const n = this.values.length + (own ? 1 : 0);
        if (this.bars < len - 1 || n === 0) return NaN;
        let best = own ? value : this.values[n - 1];
        const from = Math.max(0, n - len);
        for(let i = from; i < this.values.length; i++){
            const v = this.values[i];
            best = this.lowest ? Math.min(best, v) : Math.max(best, v);
        }
        return best;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.bars++;
        if (!skipped(this.pending)) this.values.push(this.pending);
    }
}
export class HighestStep extends ExtremeStep {
    constructor(){
        super(false);
    }
}
export class LowestStep extends ExtremeStep {
    constructor(){
        super(true);
    }
}
export class MacdStep {
    fast;
    slow;
    signal;
    constructor(fastLength, slowLength, signalLength){
        this.fast = new EmaStep(fastLength);
        this.slow = new EmaStep(slowLength);
        this.signal = new EmaStep(signalLength);
    }
    step(value) {
        const line = this.fast.step(value) - this.slow.step(value);
        const signal = this.signal.step(line);
        return [
            line,
            signal,
            line - signal
        ];
    }
    commit() {
        this.fast.commit();
        this.slow.commit();
        this.signal.commit();
    }
}
export class BbStep {
    mult;
    basis = new SumStep();
    dev = new StdevStep();
    len;
    constructor(length, mult){
        this.mult = mult;
        checkSumLength('ta.bb', length, 0);
        this.len = Math.floor(length);
    }
    step(value) {
        const basis = this.basis.step(value, this.len) / this.len;
        const dev = this.dev.step(value, this.len);
        return [
            basis,
            basis + this.mult * dev,
            basis - this.mult * dev
        ];
    }
    commit() {
        this.basis.commit();
        this.dev.commit();
    }
}
export class VwmaStep {
    numerator = new SumStep();
    denominator = new SumStep();
    len;
    constructor(length){
        checkPositiveLength('vwma->sma', length, 0);
        this.len = Math.floor(length);
    }
    step(value, volume) {
        checkSumLength('ta.sma', this.len, 0);
        const num = this.numerator.step(value * volume, this.len) / this.len;
        const den = this.denominator.step(volume, this.len) / this.len;
        return den === 0 || Number.isNaN(den) ? NaN : num / den;
    }
    commit() {
        this.numerator.commit();
        this.denominator.commit();
    }
}
export class StochStep {
    length;
    highest = new HighestStep();
    lowest = new LowestStep();
    previous = NaN;
    next = NaN;
    stepped = false;
    constructor(length){
        this.length = length;
        checkPositiveLength('stoch->highest', length, 0);
    }
    step(source, high, low) {
        this.stepped = true;
        const lo = this.lowest.step(low, this.length);
        const k = 100 * (source - lo) / (this.highest.step(high, this.length) - lo);
        this.next = Number.isNaN(k) ? this.previous : k;
        return this.next;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.previous = this.next;
        this.highest.commit();
        this.lowest.commit();
    }
}
export class HmaStep {
    length;
    half = new WmaStep();
    full = new WmaStep();
    outer = new WmaStep();
    halfLength;
    sqrtLength;
    constructor(length){
        this.length = length;
        checkPositiveLength('hma', length, 0);
        this.halfLength = Math.floor(length / 2);
        this.sqrtLength = Math.floor(Math.sqrt(length));
    }
    step(value) {
        const diff = 2 * this.half.step(value, this.halfLength) - this.full.step(value, this.length);
        return this.outer.step(diff, this.sqrtLength);
    }
    commit() {
        this.half.commit();
        this.full.commit();
        this.outer.commit();
    }
}
export class DevStep extends HistoryStep {
    mean = new SmaStep();
    len;
    constructor(length){
        super();
        checkPositiveLength('dev', length, 0);
        this.len = Math.floor(length);
    }
    step(value) {
        this.keep(value);
        const mean = this.mean.step(value, this.len);
        if (this.history.length < this.len - 1 || Number.isNaN(mean)) return NaN;
        let sum = 0;
        for(let k = 0; k < this.len; k++)sum += Math.abs((k === 0 ? value : this.back(k)) - mean);
        return sum / this.len;
    }
    commit() {
        super.commit();
        this.mean.commit();
    }
}
export class CciStep {
    length;
    mean = new SmaStep();
    dev;
    last = 0;
    next = 0;
    stepped = false;
    constructor(length){
        this.length = length;
        checkPositiveLength('cci', length, 0);
        this.dev = new DevStep(length);
    }
    step(value) {
        this.stepped = true;
        this.next = this.last;
        const mean = this.mean.step(value, this.length);
        const d = this.dev.step(value);
        if (Number.isNaN(mean) || Number.isNaN(d)) return NaN;
        if (!eq(d, 0)) this.next = (value - mean) / (0.015 * d);
        return this.next;
    }
    commit() {
        if (this.stepped) this.last = this.next;
        this.stepped = false;
        this.mean.commit();
        this.dev.commit();
    }
}
export class MfiStep extends HistoryStep {
    length;
    upper = new SumStep();
    lower = new SumStep();
    constructor(length){
        super(), this.length = length;
        checkPositiveLength('mfi', length, 0);
    }
    step(value, volume) {
        this.keep(value);
        const change = this.history.length === 0 ? NaN : value - this.back(1);
        const flow = volume * value;
        const zero = (x)=>Math.abs(x) <= 1e-10 ? 0 : x;
        const u = zero(this.upper.step(le(change, 0) ? 0 : flow, this.length));
        const l = zero(this.lower.step(ge(change, 0) ? 0 : flow, this.length));
        if (Number.isNaN(u) || Number.isNaN(l)) return NaN;
        if (l === 0) return 100;
        const ratio = 1 + u / l;
        return ratio === 0 ? NaN : 100 - 100 / ratio;
    }
    commit() {
        super.commit();
        this.upper.commit();
        this.lower.commit();
    }
}
export class DmiStep {
    tr = new TrStep(false);
    trur;
    plus;
    minus;
    adx;
    prevHigh = NaN;
    prevLow = NaN;
    bars = 0;
    lastPlus = NaN;
    lastMinus = NaN;
    next = [
        NaN,
        NaN,
        NaN,
        NaN
    ];
    stepped = false;
    constructor(diLength, adxSmoothing){
        this.trur = new RmaStep(diLength);
        this.plus = new RmaStep(diLength);
        this.minus = new RmaStep(diLength);
        this.adx = new RmaStep(adxSmoothing);
    }
    step(high, low, close) {
        this.stepped = true;
        const up = this.bars === 0 ? NaN : high - this.prevHigh;
        const down = this.bars === 0 ? NaN : this.prevLow - low;
        const plusDM = Number.isNaN(up) ? NaN : gt(up, down) && gt(up, 0) ? up : 0;
        const minusDM = Number.isNaN(down) ? NaN : gt(down, up) && gt(down, 0) ? down : 0;
        const t = this.trur.step(this.tr.step(high, low, close));
        const directional = (v, last)=>{
            const value = t === 0 ? NaN : 100 * v / t;
            return Number.isNaN(value) ? last : value;
        };
        const plus = directional(this.plus.step(plusDM), this.lastPlus);
        const minus = directional(this.minus.step(minusDM), this.lastMinus);
        const sum = plus + minus;
        const dx = Math.abs(plus - minus) / (eq(sum, 0) ? 1 : sum);
        const adx = 100 * this.adx.step(dx);
        this.next = [
            plus,
            minus,
            high,
            low
        ];
        return [
            plus,
            minus,
            adx
        ];
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        [this.lastPlus, this.lastMinus, this.prevHigh, this.prevLow] = this.next;
        this.bars++;
        this.tr.commit();
        this.trur.commit();
        this.plus.commit();
        this.minus.commit();
        this.adx.commit();
    }
}
export class LinregStep extends HistoryStep {
    offset;
    len;
    constructor(length, offset = 0){
        super(), this.offset = offset;
        checkPositiveLength('linreg', length, 0);
        this.len = Math.floor(length);
    }
    step(value) {
        this.keep(value);
        const len = this.len;
        if (this.history.length < len - 1) return NaN;
        const at = (j)=>j === len - 1 ? value : this.back(len - 1 - j);
        for(let j = 0; j < len; j++)if (isNaN(at(j))) return NaN;
        let sumX = 0;
        let sumY = 0;
        let sumXY = 0;
        let sumX2 = 0;
        for(let j = 0; j < len; j++){
            const x = j + 1;
            const y = at(j);
            sumX += x;
            sumY += y;
            sumXY += x * y;
            sumX2 += x * x;
        }
        const slope = (len * sumXY - sumX * sumY) / (len * sumX2 - sumX * sumX);
        const intercept = sumY / len - slope * sumX / len + slope;
        return intercept + slope * (len - 1 - this.offset);
    }
}
export class PercentrankStep extends HistoryStep {
    length;
    constructor(length){
        super(), this.length = length;
        checkPositiveLength('percentrank', length, 0);
    }
    step(value) {
        this.keep(value);
        if (this.history.length < this.length) return NaN;
        let count = 0;
        for(let j = 1; j <= this.length; j++)if (le(this.back(j), value)) count++;
        return count * 100 / this.length;
    }
}
export class MedianStep {
    sorted = [];
    kept = [];
    nextSorted = null;
    nextValue = null;
    stepped = false;
    len;
    constructor(length){
        checkPositiveLength('median', length, 0);
        this.len = Math.floor(length);
    }
    static bound(sorted, v, after) {
        let lo = 0;
        let hi = sorted.length;
        while(lo < hi){
            const m = lo + hi >> 1;
            if (after ? sorted[m] <= v : sorted[m] < v) lo = m + 1;
            else hi = m;
        }
        return lo;
    }
    step(value) {
        this.stepped = true;
        const len = this.len;
        let sorted = this.sorted;
        let count = this.kept.length;
        this.nextValue = null;
        this.nextSorted = null;
        if (Number.isFinite(value)) {
            sorted = sorted.slice();
            count++;
            sorted.splice(MedianStep.bound(sorted, value, false), 0, value);
            if (count > len) {
                const k = count - 1 - len;
                const leaving = k === this.kept.length ? value : this.kept[k];
                sorted.splice(MedianStep.bound(sorted, leaving, true) - 1, 1);
            }
            this.nextValue = value;
            this.nextSorted = sorted;
        }
        if (!(len >= 1) || count < len) return NaN;
        const mid = Math.floor(len / 2);
        return len % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        if (this.nextValue !== null) {
            this.kept.push(this.nextValue);
            this.sorted = this.nextSorted;
        }
    }
}
export class CorrelationStep {
    length;
    meanXY = new SmaStep();
    meanX = new SmaStep();
    meanY = new SmaStep();
    varX = new VarianceStep();
    varY = new VarianceStep();
    constructor(length){
        this.length = length;
        checkPositiveLength('correlation', length, 0);
    }
    step(a, b) {
        const product = a === null || a === undefined || b === null || b === undefined ? NaN : a * b;
        const mxy = this.meanXY.step(product, this.length);
        const cov = mxy - this.meanX.step(a, this.length) * this.meanY.step(b, this.length);
        const vx = this.varX.step(a, this.length);
        const vy = this.varY.step(b, this.length);
        if (Number.isNaN(cov)) return NaN;
        if (Math.abs(cov) <= 1e-10) return 0;
        const denominator = Math.sqrt(vx * vy);
        return denominator === 0 ? NaN : cov / denominator;
    }
    commit() {
        this.meanXY.commit();
        this.meanX.commit();
        this.meanY.commit();
        this.varX.commit();
        this.varY.commit();
    }
}
export class WprStep {
    length;
    highest = new HighestStep();
    lowest = new LowestStep();
    constructor(length = 14){
        this.length = length;
        checkPositiveLength('wpr', length, 0);
    }
    step(high, low, close) {
        const hmax = this.highest.step(high, this.length);
        const range = hmax - this.lowest.step(low, this.length);
        return range === 0 ? NaN : 100 * (close - hmax) / range;
    }
    commit() {
        this.highest.commit();
        this.lowest.commit();
    }
}
export class SupertrendStep {
    factor;
    wicks;
    atr;
    lastLower = NaN;
    lastUpper = NaN;
    prevSuperTrend = NaN;
    prevAtr = NaN;
    prevHigh = NaN;
    prevLow = NaN;
    bars = 0;
    next = [
        NaN,
        NaN,
        NaN,
        NaN,
        NaN,
        NaN
    ];
    stepped = false;
    constructor(factor, atrPeriod, wicks = false){
        this.factor = factor;
        this.wicks = wicks;
        this.atr = new AtrStep(atrPeriod);
    }
    step(high, low, close) {
        this.stepped = true;
        const nz = (v)=>isNaN(v) ? 0 : v;
        const source = (high + low) / 2;
        const atr = this.atr.step(high, low, close);
        const atrValue = atr * this.factor;
        let upperBand = source + atrValue;
        let lowerBand = source - atrValue;
        const prevLowerBand = nz(this.lastLower);
        const prevUpperBand = nz(this.lastUpper);
        const highPrice = this.wicks ? high : close;
        const lowPrice = this.wicks ? low : close;
        const prevLowPrice = this.bars > 0 ? this.prevLow : NaN;
        const prevHighPrice = this.bars > 0 ? this.prevHigh : NaN;
        lowerBand = lowerBand > prevLowerBand || prevLowPrice < prevLowerBand ? lowerBand : prevLowerBand;
        upperBand = upperBand < prevUpperBand || prevHighPrice > prevUpperBand ? upperBand : prevUpperBand;
        let direction;
        if (this.bars === 0 || isNaN(this.prevAtr)) direction = 1;
        else if (this.prevSuperTrend === prevUpperBand) direction = highPrice > upperBand ? -1 : 1;
        else direction = lowPrice < lowerBand ? 1 : -1;
        const superTrend = direction === -1 ? lowerBand : upperBand;
        this.next = [
            lowerBand,
            upperBand,
            superTrend,
            atr,
            highPrice,
            lowPrice
        ];
        return [
            superTrend,
            direction
        ];
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        [this.lastLower, this.lastUpper, this.prevSuperTrend, this.prevAtr, this.prevHigh, this.prevLow] = this.next;
        this.bars++;
        this.atr.commit();
    }
}
export const taStep = {
    sum: ()=>new SumStep(),
    sma: ()=>new SmaStep(),
    variance: ()=>new VarianceStep(),
    stdev: ()=>new StdevStep(),
    ema: (length)=>new EmaStep(length),
    rma: (length)=>new RmaStep(length),
    wma: ()=>new WmaStep(),
    change: (length = 1)=>new ChangeStep(length),
    mom: (length)=>new MomStep(length),
    roc: (length)=>new RocStep(length),
    tr: (handle_na = false)=>new TrStep(handle_na),
    atr: (length)=>new AtrStep(length),
    rsi: (length)=>new RsiStep(length),
    cum: ()=>new CumStep(),
    crossover: ()=>new CrossoverStep(),
    crossunder: ()=>new CrossunderStep(),
    cross: ()=>new CrossStep(),
    barssince: ()=>new BarssinceStep(),
    valuewhen: (occurrence)=>new ValuewhenStep(occurrence),
    obv: ()=>new ObvStep(),
    highest: ()=>new HighestStep(),
    lowest: ()=>new LowestStep(),
    macd: (fastLength, slowLength, signalLength)=>new MacdStep(fastLength, slowLength, signalLength),
    bb: (length, mult)=>new BbStep(length, mult),
    vwma: (length)=>new VwmaStep(length),
    stoch: (length)=>new StochStep(length),
    hma: (length)=>new HmaStep(length),
    dev: (length)=>new DevStep(length),
    cci: (length)=>new CciStep(length),
    mfi: (length)=>new MfiStep(length),
    dmi: (diLength, adxSmoothing)=>new DmiStep(diLength, adxSmoothing),
    linreg: (length, offset = 0)=>new LinregStep(length, offset),
    percentrank: (length)=>new PercentrankStep(length),
    median: (length)=>new MedianStep(length),
    correlation: (length)=>new CorrelationStep(length),
    wpr: (length = 14)=>new WprStep(length),
    supertrend: (factor, atrPeriod)=>new SupertrendStep(factor, atrPeriod)
};
