let context = null;
let calculateFn = null;
const activePlots = [];
let plotCounter = 0;
export function setContext(ctx) {
    context = ctx;
    plotCounter = 0;
    clearPlots();
}
export function clearContext() {
    clearPlots();
    context = null;
    calculateFn = null;
    plotCounter = 0;
}
export function getContext() {
    return context;
}
export function registerCalculate(fn) {
    calculateFn = fn;
}
export function recalculate() {
    if (calculateFn) {
        clearPlots();
        plotCounter = 0;
        calculateFn();
    }
}
export function clearPlots() {
    if (context) {
        for (const plot of activePlots){
            try {
                context.chart.removeSeries(plot.series);
            } catch  {}
        }
    }
    activePlots.length = 0;
}
function getSeriesType(style) {
    switch(style){
        case 'histogram':
        case 'columns':
            return 'histogram';
        case 'area':
        case 'areabr':
            return 'area';
        case 'circles':
        case 'cross':
            return 'line';
        default:
            return 'line';
    }
}
function getLineStyle(style) {
    switch(style){
        case 'dotted':
            return 1;
        case 'dashed':
            return 2;
        case 'solid':
        default:
            return 0;
    }
}
export function plot(series, title, color, linewidth, style, colors) {
    if (!context) {
        throw new Error('OakScript context not set. Call setContext() before plotting.');
    }
    const plotId = `plot_${plotCounter++}${title ? '_' + title.replace(/\s+/g, '_') : ''}`;
    const seriesType = getSeriesType(style);
    const options = {
        color: color,
        lineWidth: linewidth,
        lineStyle: getLineStyle(style)
    };
    const seriesHandle = context.chart.addSeries(seriesType, options);
    const data = [];
    for(let index = 0; index < series.length; index++){
        const value = series[index];
        const time = context.ohlcv.time[index];
        if (time !== undefined && value !== undefined && !Number.isNaN(value)) {
            const point = {
                time,
                value
            };
            if (colors && colors[index]) {
                point.color = colors[index];
            }
            data.push(point);
        }
    }
    seriesHandle.setData(data);
    activePlots.push({
        id: plotId,
        series: seriesHandle
    });
    return plotId;
}
export function hline(price, title, color, linestyle, linewidth) {
    if (!context) {
        throw new Error('OakScript context not set. Call setContext() before creating hlines.');
    }
    const hlineId = `hline_${plotCounter++}${title ? '_' + title.replace(/\s+/g, '_') : ''}`;
    const options = {
        color: color,
        lineWidth: linewidth,
        lineStyle: getLineStyle(linestyle ?? 'dashed')
    };
    const seriesHandle = context.chart.addSeries('line', options);
    const data = context.ohlcv.time.map((time)=>({
            time: time,
            value: price
        }));
    seriesHandle.setData(data);
    activePlots.push({
        id: hlineId,
        series: seriesHandle
    });
    return hlineId;
}
export function getActivePlots() {
    return activePlots;
}
