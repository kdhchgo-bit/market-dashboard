export class LightweightChartsAdapter {
    chart;
    definitions;
    mainSeries;
    paneCount = 0;
    constructor(chart, definitions, mainSeries){
        if (!definitions?.LineSeries) {
            throw new Error('LightweightChartsAdapter: pass the lightweight-charts series definitions, ' + "e.g. new LightweightChartsAdapter(chart, { LineSeries, HistogramSeries }) with the imports from 'lightweight-charts'.");
        }
        this.chart = chart;
        this.definitions = definitions;
        if (mainSeries) {
            this.mainSeries = this.wrapSeries(mainSeries);
        }
    }
    wrapSeries(lwcSeries) {
        return {
            setData: (data)=>{
                lwcSeries.setData(data);
            },
            _lwcSeries: lwcSeries
        };
    }
    getSeriesDefinition(type) {
        const key = {
            histogram: 'HistogramSeries',
            area: 'AreaSeries',
            baseline: 'BaselineSeries',
            bar: 'BarSeries'
        }[type] ?? 'LineSeries';
        const definition = this.definitions[key];
        if (!definition) {
            throw new Error(`LightweightChartsAdapter: a '${type}' series needs ${key}; pass it in the constructor definitions.`);
        }
        return definition;
    }
    convertOptions(options) {
        if (!options) {
            return {};
        }
        const lwcOptions = {};
        if (options.color) {
            lwcOptions.color = options.color;
        }
        if (options.lineWidth !== undefined) {
            lwcOptions.lineWidth = options.lineWidth;
        }
        if (options.lineStyle !== undefined) {
            lwcOptions.lineStyle = options.lineStyle;
        }
        if (options.priceScaleId) {
            lwcOptions.priceScaleId = options.priceScaleId;
        }
        return lwcOptions;
    }
    addSeries(type, options) {
        const seriesDefinition = this.getSeriesDefinition(type);
        const lwcOptions = this.convertOptions(options);
        const lwcSeries = options?.pane !== undefined ? this.chart.addSeries(seriesDefinition, lwcOptions, options.pane) : this.chart.addSeries(seriesDefinition, lwcOptions);
        return this.wrapSeries(lwcSeries);
    }
    removeSeries(series) {
        const wrappedSeries = series;
        if (wrappedSeries._lwcSeries) {
            this.chart.removeSeries(wrappedSeries._lwcSeries);
        }
    }
    getMainSeries() {
        return this.mainSeries;
    }
    createPane() {
        return ++this.paneCount;
    }
}
