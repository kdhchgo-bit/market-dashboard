import { RunningSum, isNa } from '../../ta/running-sum.mjs';
export const defaultSettings = {
    devThreshold: 5.0,
    depth: 10,
    lineColor: '#2962FF',
    extendLast: true,
    displayReversalPrice: true,
    displayCumulativeVolume: true,
    displayReversalPriceChange: true,
    differencePriceMode: 'Absolute',
    allowZigZagOnOneBar: true
};
export class ZigZag {
    settings;
    pivots = [];
    sumVol = 0;
    highBuffer = [];
    lowBuffer = [];
    timeBuffer = [];
    volumeBuffer = [];
    barCount = 0;
    remVol = NaN;
    remVolSum = new RunningSum();
    constructor(settings){
        this.settings = {
            ...defaultSettings,
            ...settings
        };
    }
    update(bar, barIndex) {
        this.highBuffer.push(bar.high);
        this.lowBuffer.push(bar.low);
        this.timeBuffer.push(bar.time);
        const volume = bar.volume ?? NaN;
        this.volumeBuffer.push(volume);
        this.barCount++;
        const depth = Math.max(2, Math.floor(this.settings.depth / 2));
        const pastVolume = this.volumeBuffer[this.volumeBuffer.length - 1 - depth];
        this.sumVol += pastVolume === undefined || Number.isNaN(pastVolume) ? 0 : pastVolume;
        const sumLength = Math.max(depth, 1);
        this.remVol = isNa(volume) ? this.remVolSum.stepNa(sumLength) : this.remVolSum.step(volume, sumLength);
        this.remVolSum.commit();
        if (this.barCount < depth * 2 + 1) return false;
        let somethingChanged = this.tryFindPivot(true, depth, barIndex);
        somethingChanged = this.tryFindPivot(false, depth, barIndex, this.settings.allowZigZagOnOneBar || !somethingChanged) || somethingChanged;
        return somethingChanged;
    }
    lastPivot() {
        if (this.pivots.length === 0) return null;
        const last = this.pivots[this.pivots.length - 1];
        return last !== undefined ? last : null;
    }
    getExtension(currentBar, barIndex) {
        if (!this.settings.extendLast) return null;
        const last = this.lastPivot();
        if (!last) return null;
        const isHigh = !last.isHigh;
        const price = isHigh ? currentBar.high : currentBar.low;
        return {
            isHigh,
            volume: this.sumVol + this.remVol,
            start: last.end,
            end: {
                time: currentBar.time,
                barIndex,
                price
            }
        };
    }
    tryFindPivot(isHigh, depth, currentBarIndex, registerPivot = true) {
        const point = this.findPivotPoint(isHigh, depth, currentBarIndex);
        if (!point || !registerPivot) return false;
        return this.newPivotPointFound(isHigh, point);
    }
    findPivotPoint(isHigh, depth, currentBarIndex) {
        const buffer = isHigh ? this.highBuffer : this.lowBuffer;
        const pivotBufferIdx = buffer.length - 1 - depth;
        if (pivotBufferIdx < depth) return null;
        const pivotPrice = buffer[pivotBufferIdx];
        if (pivotPrice === undefined) return null;
        for(let i = pivotBufferIdx + 1; i < buffer.length; i++){
            const price = buffer[i];
            if (price === undefined) return null;
            if (isHigh) {
                if (price > pivotPrice) return null;
            } else {
                if (price < pivotPrice) return null;
            }
        }
        for(let i = pivotBufferIdx - depth; i < pivotBufferIdx; i++){
            const price = buffer[i];
            if (price === undefined) return null;
            if (isHigh) {
                if (price >= pivotPrice) return null;
            } else {
                if (price <= pivotPrice) return null;
            }
        }
        const pivotBarIndex = currentBarIndex - depth;
        const pivotTime = this.timeBuffer[pivotBufferIdx];
        if (pivotTime === undefined) return null;
        return {
            time: pivotTime,
            barIndex: pivotBarIndex,
            price: pivotPrice
        };
    }
    calcDev(basePrice, price) {
        return 100 * (price - basePrice) / Math.abs(basePrice);
    }
    newPivotPointFound(isHigh, point) {
        const last = this.lastPivot();
        if (!last) {
            this.pivots.push({
                isHigh,
                volume: this.sumVol,
                start: point,
                end: point
            });
            this.sumVol = 0;
            return true;
        }
        if (last.isHigh === isHigh) {
            const isMoreExtreme = isHigh ? point.price > last.end.price : point.price < last.end.price;
            if (isMoreExtreme) {
                if (this.pivots.length === 1) last.start = point;
                last.end = point;
                last.volume += this.sumVol;
                this.sumVol = 0;
                return true;
            }
        } else {
            const dev = this.calcDev(last.end.price, point.price);
            const threshold = this.settings.devThreshold;
            const meetsThreshold = last.isHigh ? dev <= -threshold : dev >= threshold;
            if (meetsThreshold) {
                this.pivots.push({
                    isHigh,
                    volume: this.sumVol,
                    start: last.end,
                    end: point
                });
                this.sumVol = 0;
                return true;
            }
        }
        return false;
    }
}
export function calculateZigZag(bars, settings) {
    if (bars.length === 0) {
        return {
            pivots: [],
            extension: null
        };
    }
    const zz = new ZigZag(settings);
    for(let i = 0; i < bars.length; i++){
        const bar = bars[i];
        if (bar !== undefined) {
            zz.update(bar, i);
        }
    }
    const lastBar = bars[bars.length - 1];
    if (lastBar === undefined) {
        return {
            pivots: zz.pivots,
            extension: null
        };
    }
    const extension = zz.getExtension(lastBar, bars.length - 1);
    return {
        pivots: zz.pivots,
        extension
    };
}
