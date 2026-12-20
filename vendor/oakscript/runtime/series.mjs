import * as compare from '../compare/index.mjs';
export class BarData {
    _bars;
    _version = 0;
    constructor(bars = []){
        this._bars = bars;
    }
    get version() {
        return this._version;
    }
    get bars() {
        return this._bars;
    }
    get length() {
        return this._bars.length;
    }
    push(bar) {
        this._bars.push(bar);
        this._version++;
    }
    pop() {
        const bar = this._bars.pop();
        if (bar !== undefined) {
            this._version++;
        }
        return bar;
    }
    set(index, bar) {
        if (index >= 0 && index < this._bars.length) {
            this._bars[index] = bar;
            this._version++;
        }
    }
    updateLast(bar) {
        if (this._bars.length > 0) {
            this._bars[this._bars.length - 1] = bar;
            this._version++;
        }
    }
    setAll(bars) {
        this._bars = bars;
        this._version++;
    }
    invalidate() {
        this._version++;
    }
    at(index) {
        return this._bars[index];
    }
    static from(bars) {
        return new BarData(bars);
    }
}
export const MAX_BARS_BACK = 5000;
export function historyError(bar, barsBack) {
    return `Error on bar ${bar}: The script attempts to reference historical data that is too far from the current bar ` + `(${barsBack} bars back). The history-referencing length for the expression must be a value between 0 and ${MAX_BARS_BACK}.`;
}
let runHooks = null;
export function setSeriesRunHooks(hooks) {
    runHooks = hooks;
}
export class Series {
    extractor;
    dataSource;
    cached = null;
    cachedVersion = -1;
    fullHistory = false;
    constructor(data, extractor){
        this.dataSource = data instanceof BarData ? data : new BarData(data);
        this.extractor = extractor;
        runHooks?.created(this);
    }
    get bars() {
        return this.dataSource.bars;
    }
    get barData() {
        return this.dataSource;
    }
    static fromBars(bars, field) {
        const series = new Series(bars, (bar)=>bar[field] ?? NaN);
        series.fullHistory = true;
        return series;
    }
    static constant(bars, value) {
        return new Series(bars, ()=>value);
    }
    static fromArray(bars, values) {
        const origin = bars instanceof BarData ? bars.bars : bars;
        return new Series(bars, (_bar, i, data)=>{
            if (data !== origin && data.length !== values.length) {
                throw new Error(`Series values were computed on other bars (${values.length} values, ${data.length} bars). ` + 'Inside request.security(), compute the series inside the expression, e.g. () => ta.ema(close, 10).');
            }
            return values[i] ?? NaN;
        });
    }
    add(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a + b;
        });
    }
    sub(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a - b;
        });
    }
    mul(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a * b;
        });
    }
    pow(exponent) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof exponent === 'number' ? exponent : exponent.extractor(bar, i, data);
            return Math.pow(a, b);
        });
    }
    div(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a / b;
        });
    }
    mod(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return b !== 0 ? a % b : NaN;
        });
    }
    neg() {
        return new Series(this.dataSource, (bar, i, data)=>{
            return -this.extractor(bar, i, data);
        });
    }
    gt(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.gt(a, b) ? 1 : 0;
        });
    }
    gte(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.ge(a, b) ? 1 : 0;
        });
    }
    lt(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.lt(a, b) ? 1 : 0;
        });
    }
    lte(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.le(a, b) ? 1 : 0;
        });
    }
    eq(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.eq(a, b) ? 1 : 0;
        });
    }
    neq(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return compare.ne(a, b) ? 1 : 0;
        });
    }
    and(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a && b ? 1 : 0;
        });
    }
    or(other) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            const b = typeof other === 'number' ? other : other.extractor(bar, i, data);
            return a || b ? 1 : 0;
        });
    }
    not() {
        return new Series(this.dataSource, (bar, i, data)=>{
            const a = this.extractor(bar, i, data);
            return !a ? 1 : 0;
        });
    }
    iff(trueValue, falseValue) {
        return new Series(this.dataSource, (bar, i, data)=>{
            const condition = this.extractor(bar, i, data);
            const isTruthy = condition !== 0 && !Number.isNaN(condition);
            if (isTruthy) {
                return typeof trueValue === 'number' ? trueValue : trueValue.extractor(bar, i, data);
            } else {
                return typeof falseValue === 'number' ? falseValue : falseValue.extractor(bar, i, data);
            }
        });
    }
    offset(offset) {
        if (offset < 0) throw new RangeError(`Series.offset(${offset}): the offset cannot be negative (it would read a future bar).`);
        if (offset > MAX_BARS_BACK && !this.fullHistory) throw new Error(historyError(0, Math.floor(offset)));
        return new Series(this.dataSource, (_bar, i, data)=>{
            const targetIndex = i - offset;
            if (targetIndex < 0 || targetIndex >= data.length) {
                return NaN;
            }
            return this.extractor(data[targetIndex], targetIndex, data);
        });
    }
    toArray() {
        if (this.cached !== null && this.cachedVersion === this.dataSource.version) {
            return this.cached;
        }
        const bars = this.dataSource.bars;
        const prefix = runHooks?.prefix(this, bars) ?? null;
        if (prefix) {
            const n = bars.length;
            const values = prefix.values;
            const from = Math.min(prefix.from, n);
            values.length = n;
            for(let i = from; i < n; i++)values[i] = this.extractor(bars[i], i, bars);
            this.cached = values;
        } else {
            this.cached = bars.map((bar, i)=>this.extractor(bar, i, bars));
        }
        this.cachedVersion = this.dataSource.version;
        runHooks?.computed(this, this.cached);
        return this.cached;
    }
    materialize() {
        const values = this.toArray();
        const valuesCopy = [
            ...values
        ];
        return Series.fromArray(this.dataSource, valuesCopy);
    }
    _invalidate() {
        this.cached = null;
        this.cachedVersion = -1;
    }
    _compute() {
        return this.toArray();
    }
    get(index) {
        const values = this.toArray();
        return values[index] ?? NaN;
    }
    last() {
        const values = this.toArray();
        return values[values.length - 1] ?? NaN;
    }
    length() {
        return this.dataSource.length;
    }
    [Symbol.toPrimitive](hint) {
        if (hint === 'string') {
            throw new TypeError('A Series is not a text: read the value of one bar inside eachBar(), e.g. str.tostring(c.get(rsi)), ' + 'or pass the Series itself to plot() / plotshape().');
        }
        throw new TypeError('JavaScript operators (+ - * / % ** < > <= >= ==) do not work on a Series: use its methods, ' + 'a.add(b) a.sub(b) a.mul(b) a.div(b) a.mod(b) a.pow(b) a.neg(), a.gt(b) a.gte(b) a.lt(b) a.lte(b) a.eq(b) a.neq(b), ' + 'a.and(b) a.or(b) a.not(), cond.iff(x, y), a.offset(1) for a[1]; or read numbers inside eachBar() with c.get(a).');
    }
    toTimeValuePairs() {
        const values = this.toArray();
        const bars = this.dataSource.bars;
        return bars.map((bar, i)=>({
                time: bar.time,
                value: values[i]
            })).filter((point)=>!Number.isNaN(point.value));
    }
}
