import * as taCore from './ta/index.mjs';
import { Series } from './runtime/series.mjs';
export function sma(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.sma(sourceValues, length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function ema(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.ema(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function wma(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.wma(sourceValues, length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function rma(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.rma(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function rsi(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = length instanceof Series ? taCore.rsi(sourceValues, length.toArray()) : taCore.rsi(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function macd(source, fastLength, slowLength, signalLength) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const [macdVals, signalVals, histVals] = taCore.macd(sourceValues, fastLength, slowLength, signalLength);
    const macdSeries = Series.fromArray(bars, macdVals);
    const signalSeries = Series.fromArray(bars, signalVals);
    const histSeries = Series.fromArray(bars, histVals);
    return [
        macdSeries,
        signalSeries,
        histSeries
    ];
}
export function bb(source, length, mult) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const [basisVals, upperVals, lowerVals] = taCore.bb(sourceValues, length, mult);
    const basisSeries = Series.fromArray(bars, basisVals);
    const upperSeries = Series.fromArray(bars, upperVals);
    const lowerSeries = Series.fromArray(bars, lowerVals);
    return [
        basisSeries,
        upperSeries,
        lowerSeries
    ];
}
export function stdev(source, length, biased = true) {
    const bars = source.bars;
    const len = length instanceof Series ? length.toArray() : length;
    return Series.fromArray(bars, taCore.stdev(source.toArray(), len, biased));
}
export function atr(bars, length) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const result = taCore.atr(length, high, low, close);
    return Series.fromArray(bars, result);
}
export function tr(bars, handle_na = false) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const result = taCore.tr(handle_na, high, low, close);
    return Series.fromArray(bars, result);
}
const col = (bars, f)=>bars.map((b)=>b[f] ?? NaN);
export function obv(bars) {
    return Series.fromArray(bars, taCore.obv(col(bars, 'close'), col(bars, 'volume')));
}
export function pvt(bars) {
    return Series.fromArray(bars, taCore.pvt(col(bars, 'close'), col(bars, 'volume')));
}
export function accdist(bars) {
    return Series.fromArray(bars, taCore.accdist(col(bars, 'high'), col(bars, 'low'), col(bars, 'close'), col(bars, 'volume')));
}
export function nvi(bars) {
    return Series.fromArray(bars, taCore.nvi(col(bars, 'close'), col(bars, 'volume')));
}
export function pvi(bars) {
    return Series.fromArray(bars, taCore.pvi(col(bars, 'close'), col(bars, 'volume')));
}
export function iii(bars) {
    return Series.fromArray(bars, taCore.iii(col(bars, 'high'), col(bars, 'low'), col(bars, 'close'), col(bars, 'volume')));
}
export function wad(bars) {
    return Series.fromArray(bars, taCore.wad(col(bars, 'high'), col(bars, 'low'), col(bars, 'close')));
}
export function wvad(bars) {
    return Series.fromArray(bars, taCore.wvad(col(bars, 'open'), col(bars, 'high'), col(bars, 'low'), col(bars, 'close'), col(bars, 'volume')));
}
export function stoch(source, high, low, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const highValues = high.toArray();
    const lowValues = low.toArray();
    const result = taCore.stoch(sourceValues, highValues, lowValues, length);
    return Series.fromArray(bars, result);
}
export function crossover(source1, source2) {
    const bars = source1.bars;
    const vals1 = source1.toArray();
    const vals2 = typeof source2 === 'number' ? Array(bars.length).fill(source2) : source2.toArray();
    const result = taCore.crossover(vals1, vals2);
    const numResult = result.map((b)=>b ? 1 : 0);
    return Series.fromArray(bars, numResult);
}
export function crossunder(source1, source2) {
    const bars = source1.bars;
    const vals1 = source1.toArray();
    const vals2 = typeof source2 === 'number' ? Array(bars.length).fill(source2) : source2.toArray();
    const result = taCore.crossunder(vals1, vals2);
    const numResult = result.map((b)=>b ? 1 : 0);
    return Series.fromArray(bars, numResult);
}
export function cross(source1, source2) {
    const bars = source1.bars;
    const vals1 = source1.toArray();
    const vals2 = typeof source2 === 'number' ? Array(bars.length).fill(source2) : source2.toArray();
    const result = taCore.cross(vals1, vals2);
    const numResult = result.map((b)=>b ? 1 : 0);
    return Series.fromArray(bars, numResult);
}
export function change(source, length = 1) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.change(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function mom(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.mom(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function roc(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.roc(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function highest(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.highest(sourceValues, length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function lowest(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.lowest(sourceValues, length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function rising(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.rising(sourceValues, length);
    const numResult = result.map((b)=>b ? 1 : 0);
    return Series.fromArray(bars, numResult);
}
export function falling(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.falling(sourceValues, length);
    const numResult = result.map((b)=>b ? 1 : 0);
    return Series.fromArray(bars, numResult);
}
export function cum(source) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.cum(sourceValues);
    return Series.fromArray(bars, result);
}
export function supertrend(bars, factor, atrLength) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const [trendVals, dirVals] = taCore.supertrend(factor, atrLength, high, low, close);
    const trendSeries = Series.fromArray(bars, trendVals);
    const dirSeries = Series.fromArray(bars, dirVals);
    return [
        trendSeries,
        dirSeries
    ];
}
export function vwap(source, volume, anchor) {
    const bars = source.bars;
    return Series.fromArray(bars, taCore.vwap(source.toArray(), volume.toArray(), anchor?.toArray()));
}
export function vwapBands(source, volume, anchor, stdev_mult) {
    const bars = source.bars;
    const [m, u, l] = taCore.vwap(source.toArray(), volume.toArray(), anchor?.toArray(), stdev_mult);
    return [
        Series.fromArray(bars, m),
        Series.fromArray(bars, u),
        Series.fromArray(bars, l)
    ];
}
export function ichimoku(bars, conversionPeriods, basePeriods, laggingSpan2Periods, displacement) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const [tenkan, kijun, senkouA, senkouB, chikou] = taCore.ichimoku(conversionPeriods, basePeriods, laggingSpan2Periods, displacement, high, low, close);
    return [
        Series.fromArray(bars, tenkan),
        Series.fromArray(bars, kijun),
        Series.fromArray(bars, senkouA),
        Series.fromArray(bars, senkouB),
        Series.fromArray(bars, chikou)
    ];
}
export function vwma(source, length, volume) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const volumeValues = volume.toArray();
    const result = taCore.vwma(sourceValues, length, volumeValues);
    return Series.fromArray(bars, result);
}
export function linreg(source, length, offset = 0) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.linreg(sourceValues, length, offset);
    return Series.fromArray(bars, result);
}
export function alma(source, length = 9, offset = 0.85, sigma = 6, floor = false) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.alma(sourceValues, length, offset, sigma, floor);
    return Series.fromArray(bars, result);
}
export function zigzag(bars, deviation = 5, depth = 10, backstep = 3) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const [zigzagVals, dirVals, pivotVals] = taCore.zigzag(deviation, depth, backstep, undefined, high, low);
    return [
        Series.fromArray(bars, zigzagVals),
        Series.fromArray(bars, dirVals),
        Series.fromArray(bars, pivotVals.map((b)=>b ? 1 : 0))
    ];
}
export function cci(source, length) {
    const bars = source.bars;
    const sourceValues = source.toArray();
    const result = taCore.cci(sourceValues, length);
    return Series.fromArray(bars, result);
}
export function sar(bars, start = 0.02, inc = 0.02, max = 0.2) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const result = taCore.sar(start, inc, max, high, low, close);
    return Series.fromArray(bars, result);
}
export function dev(source, length) {
    const bars = source.bars;
    const result = taCore.dev(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function variance(source, length, biased = true) {
    const bars = source.bars;
    const result = taCore.variance(source.toArray(), length instanceof Series ? length.toArray() : length, biased);
    return Series.fromArray(bars, result);
}
export function median(source, length) {
    const bars = source.bars;
    const result = taCore.median(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function swma(source) {
    const bars = source.bars;
    const result = taCore.swma(source.toArray());
    return Series.fromArray(bars, result);
}
export function correlation(source1, source2, length) {
    const bars = source1.bars;
    const result = taCore.correlation(source1.toArray(), source2.toArray(), length);
    return Series.fromArray(bars, result);
}
export function percentrank(source, length) {
    const bars = source.bars;
    const result = taCore.percentrank(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function mfi(source, length, volume) {
    const bars = source.bars;
    const result = taCore.mfi(source.toArray(), length, volume.toArray());
    return Series.fromArray(bars, result);
}
export function hma(source, length) {
    const bars = source.bars;
    const result = taCore.hma(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function pivothigh(source, leftbars, rightbars) {
    const bars = source.bars;
    const arr = (v)=>v instanceof Series ? v.toArray() : v;
    const result = taCore.pivothigh(source.toArray(), arr(leftbars), arr(rightbars));
    return Series.fromArray(bars, result);
}
export function pivotlow(source, leftbars, rightbars) {
    const bars = source.bars;
    const arr = (v)=>v instanceof Series ? v.toArray() : v;
    const result = taCore.pivotlow(source.toArray(), arr(leftbars), arr(rightbars));
    return Series.fromArray(bars, result);
}
export function barssince(condition) {
    const bars = condition.bars;
    const boolValues = condition.toArray().map((v)=>v === 1);
    const result = taCore.barssince(boolValues);
    return Series.fromArray(bars, result);
}
export function valuewhen(condition, source, occurrence) {
    const bars = condition.bars;
    const boolValues = condition.toArray().map((v)=>v === 1);
    const result = taCore.valuewhen(boolValues, source.toArray(), occurrence);
    return Series.fromArray(bars, result);
}
export function dmi(bars, diLength, adxSmoothing) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const [plusDI, minusDI, adx] = taCore.dmi(diLength, adxSmoothing, high, low, close);
    return [
        Series.fromArray(bars, plusDI),
        Series.fromArray(bars, minusDI),
        Series.fromArray(bars, adx)
    ];
}
export function tsi(source, shortLength, longLength) {
    const bars = source.bars;
    const result = taCore.tsi(source.toArray(), shortLength, longLength);
    return Series.fromArray(bars, result);
}
export function cmo(source, length) {
    const bars = source.bars;
    const result = taCore.cmo(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function kc(bars, source, length, mult, useTrueRange = true) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const [middle, upper, lower] = taCore.kc(source.toArray(), length, mult, useTrueRange, high, low, close);
    return [
        Series.fromArray(bars, middle),
        Series.fromArray(bars, upper),
        Series.fromArray(bars, lower)
    ];
}
export function bbw(source, length, mult) {
    const bars = source.bars;
    const result = taCore.bbw(source.toArray(), length, mult);
    return Series.fromArray(bars, result);
}
export function wpr(bars, length = 14) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const result = taCore.wpr(high, low, close, length);
    return Series.fromArray(bars, result);
}
export function kcw(bars, source, length = 20, mult = 2, useTrueRange = true) {
    const high = bars.map((b)=>b.high);
    const low = bars.map((b)=>b.low);
    const close = bars.map((b)=>b.close);
    const result = taCore.kcw(source.toArray(), length, mult, useTrueRange, high, low, close);
    return Series.fromArray(bars, result);
}
export function range(source, length) {
    const bars = source.bars;
    return Series.fromArray(bars, taCore.range(source.toArray(), length));
}
export function highestbars(source, length) {
    const bars = source.bars;
    const result = taCore.highestbars(source.toArray(), length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function lowestbars(source, length) {
    const bars = source.bars;
    const result = taCore.lowestbars(source.toArray(), length instanceof Series ? length.toArray() : length);
    return Series.fromArray(bars, result);
}
export function max(source) {
    const bars = source.bars;
    return Series.fromArray(bars, taCore.max(source.toArray()));
}
export function min(source) {
    const bars = source.bars;
    return Series.fromArray(bars, taCore.min(source.toArray()));
}
export function cog(source, length = 10) {
    const bars = source.bars;
    const result = taCore.cog(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function mode(source, length) {
    const bars = source.bars;
    const result = taCore.mode(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export function percentile_linear_interpolation(source, length, percentage) {
    const bars = source.bars;
    const result = taCore.percentile_linear_interpolation(source.toArray(), length, percentage);
    return Series.fromArray(bars, result);
}
export function percentile_nearest_rank(source, length, percentage) {
    const bars = source.bars;
    const result = taCore.percentile_nearest_rank(source.toArray(), length, percentage);
    return Series.fromArray(bars, result);
}
export function rci(source, length) {
    const bars = source.bars;
    const result = taCore.rci(source.toArray(), length);
    return Series.fromArray(bars, result);
}
export const ta = {
    sma,
    ema,
    wma,
    vwma,
    rma,
    rsi,
    macd,
    bb,
    stdev,
    atr,
    tr,
    stoch,
    crossover,
    crossunder,
    cross,
    change,
    mom,
    roc,
    highest,
    lowest,
    rising,
    falling,
    cum,
    supertrend,
    vwap,
    ichimoku,
    linreg,
    alma,
    zigzag,
    cci,
    sar,
    dev,
    variance,
    median,
    swma,
    correlation,
    percentrank,
    mfi,
    hma,
    pivothigh,
    pivotlow,
    barssince,
    valuewhen,
    dmi,
    tsi,
    cmo,
    kc,
    bbw,
    wpr,
    kcw,
    range,
    highestbars,
    lowestbars,
    max,
    min,
    vwapBands,
    obv,
    pvt,
    accdist,
    nvi,
    pvi,
    iii,
    wad,
    wvad,
    cog,
    mode,
    percentile_linear_interpolation,
    percentile_nearest_rank,
    rci
};
