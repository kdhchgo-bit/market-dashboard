import { MissingSymbolDataError } from '../oakscript/script/index.mjs';
export { MissingSymbolDataError };
export function symbolBarsOf(requests, chart) {
    const out = requests.map((r)=>chart?.bars?.(r.symbol, r.timeframe));
    const missing = requests.filter((_, i)=>out[i] === undefined);
    if (missing.length) throw new MissingSymbolDataError(missing);
    return out;
}
export function mintickOf(chart) {
    if (chart?.mintick !== undefined) return chart.mintick;
    if (chart?.minmove !== undefined && chart.pricescale !== undefined) return chart.minmove / chart.pricescale;
    return 0.01;
}
export function sessionHoursOf(chart) {
    return (typeof chart?.session === 'string' ? chart.session : chart?.session?.session) ?? '';
}
export function timezoneOf(chart) {
    return chart?.timezone ?? 'Etc/UTC';
}
export function tickeridOf(chart) {
    return chart?.tickerid ?? '';
}
export function tickerOf(chart) {
    const id = tickeridOf(chart);
    return id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
}
export function symbolTypeOf(chart) {
    return chart?.symbolType ?? '';
}
export function currencyOf(chart) {
    return chart?.currency ?? 'USD';
}
export function basecurrencyOf(chart) {
    if (chart?.basecurrency !== undefined) return chart.basecurrency ?? '';
    const type = symbolTypeOf(chart);
    if (type !== 'crypto' && type !== 'forex') return '';
    const pair = tickerOf(chart).replace(/\.P$/, '');
    const quote = currencyOf(chart);
    return pair.length > quote.length && pair.endsWith(quote) ? pair.slice(0, -quote.length) : '';
}
export function rootOf(chart) {
    if (chart?.root !== undefined) return chart.root ?? '';
    const ticker = tickerOf(chart);
    if (symbolTypeOf(chart) !== 'futures') return ticker;
    return ticker.replace(/\d+!$/, '').replace(/[FGHJKMNQUVXZ]\d{4}$/, '');
}
export function foregroundColorOf(chart) {
    return chart?.foregroundColor ?? '#DBDBDB';
}
export function backgroundColorOf(chart) {
    return chart?.backgroundColor ?? '#0F0F0F';
}
export function lastBarConfirmedOf(chart) {
    return chart?.lastBarConfirmed ?? true;
}
export function nowOf(chart) {
    return chart?.now ?? Date.now();
}
export function visibleRangeOf(bars, chart) {
    const toMs = chart?.timeUnit === 'ms' ? 1 : 1000;
    const last = bars.length - 1;
    if (last < 0) return {
        left: 0,
        right: -1,
        leftTime: NaN,
        rightTime: NaN
    };
    const leftTime = chart?.leftVisibleBarTime ?? bars[0].time * toMs;
    const rightTime = chart?.rightVisibleBarTime ?? bars[last].time * toMs;
    let left = 0;
    while(left < last && bars[left].time * toMs < leftTime)left++;
    let right = last;
    while(right > 0 && bars[right].time * toMs > rightTime)right--;
    return {
        left,
        right,
        leftTime,
        rightTime
    };
}
