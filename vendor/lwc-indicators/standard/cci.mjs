import { taStep, taCore, compare } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowSma, WindowStdev, WindowVwma } from '../live-run.mjs';
export const defaultInputs = {
    length: 20,
    src: 'hlc3',
    maType: 'SMA',
    maLength: 14,
    bbMult: 2.0
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'length',
        defval: 20,
        min: 1
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'hlc3'
    },
    {
        id: 'maType',
        type: 'string',
        title: 'Type',
        defval: 'SMA',
        options: [
            'None',
            'SMA',
            'SMA + Bollinger Bands',
            'EMA',
            'SMMA (RMA)',
            'WMA',
            'VWMA'
        ],
        group: 'Smoothing',
        display: 'none'
    },
    {
        id: 'maLength',
        type: 'int',
        title: 'Length',
        defval: 14,
        group: 'Smoothing',
        display: 'none',
        active: {
            input: 'maType',
            ne: 'None'
        }
    },
    {
        id: 'bbMult',
        type: 'float',
        title: 'BB StdDev',
        defval: 2.0,
        min: 0.001,
        max: 50,
        group: 'Smoothing',
        tooltip: 'Only applies when \'SMA + Bollinger Bands\' is selected. Determines the distance between the SMA and the bands.',
        display: 'none',
        step: 0.5,
        active: {
            input: 'maType',
            eq: 'SMA + Bollinger Bands'
        }
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'CCI',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'CCI-based MA',
        color: '#E2CC00',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Upper Bollinger Band',
        color: '#089981',
        lineWidth: 1
    },
    {
        id: 'plot3',
        title: 'Lower Bollinger Band',
        color: '#089981',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_upper',
        price: 100,
        color: '#787B86',
        linestyle: 'dashed',
        title: 'Upper Band'
    },
    {
        id: 'hline_mid',
        price: 0,
        color: '#787B8680',
        linestyle: 'solid',
        title: 'Middle Band'
    },
    {
        id: 'hline_lower',
        price: -100,
        color: '#787B86',
        linestyle: 'dashed',
        title: 'Lower Band'
    }
];
export const fillConfig = [
    {
        id: 'fill_band',
        plot1: 'hline_upper',
        plot2: 'hline_lower',
        color: '#2962FF1A'
    }
];
export const metadata = {
    title: 'Commodity Channel Index',
    shortTitle: 'CCI',
    overlay: false
};
class CciStep {
    mean;
    len;
    values = [];
    pending = NaN;
    stepped = false;
    last = 0;
    next = 0;
    constructor(length){
        taCore.cci([], length);
        this.len = Math.floor(length);
        this.mean = new WindowSma(length);
    }
    step(value) {
        this.stepped = true;
        this.pending = value;
        this.next = this.last;
        const mean = this.mean.step(value);
        const n = this.values.length;
        if (n < this.len - 1 || Number.isNaN(mean)) return NaN;
        let sum = 0;
        for(let k = 0; k < this.len; k++)sum += Math.abs((k === 0 ? value : this.values[n - k]) - mean);
        const d = sum / this.len;
        if (Number.isNaN(d)) return NaN;
        if (!compare.eq(d, 0)) this.next = (value - mean) / (0.015 * d);
        return this.next;
    }
    commit() {
        if (!this.stepped) return;
        this.stepped = false;
        this.last = this.next;
        this.mean.commit();
        this.values.push(this.pending);
        if (this.values.length > this.len * 2 + 1024) this.values = this.values.slice(-this.len);
    }
}
function study(inputs) {
    const { length, src, maType, maLength, bbMult } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    const enableMA = maType !== 'None';
    const isBB = maType === 'SMA + Bollinger Bands';
    const maStep = ()=>{
        if (!enableMA) return null;
        switch(maType){
            case 'EMA':
                {
                    const m = taStep.ema(maLength);
                    return {
                        step: (v)=>m.step(v),
                        commit: ()=>m.commit()
                    };
                }
            case 'SMMA (RMA)':
                {
                    const m = taStep.rma(maLength);
                    return {
                        step: (v)=>m.step(v),
                        commit: ()=>m.commit()
                    };
                }
            case 'WMA':
                {
                    const m = taStep.wma();
                    return {
                        step: (v)=>m.step(v, maLength),
                        commit: ()=>m.commit()
                    };
                }
            case 'VWMA':
                return new WindowVwma(maLength);
            default:
                return new WindowSma(maLength);
        }
    };
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const cci = new CciStep(length);
            const ma = maStep();
            const dev = enableMA && isBB ? new WindowStdev(maLength) : null;
            const s = {
                cci,
                ma,
                dev,
                plotData: [],
                maData: [],
                bbUpperData: [],
                bbLowerData: [],
                steps: [
                    cci,
                    ...ma ? [
                        ma
                    ] : [],
                    ...dev ? [
                        dev
                    ] : []
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.plotData,
                s.maData,
                s.bbUpperData,
                s.bbLowerData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const time = b.time;
            const c = s.cci.step(value(b));
            s.plotData[i] = {
                time,
                value: c
            };
            const ma = s.ma ? s.ma.step(c, b.volume ?? 0) : NaN;
            s.maData[i] = {
                time,
                value: ma
            };
            const sd = s.dev ? s.dev.step(c) : NaN;
            s.bbUpperData[i] = {
                time,
                value: s.dev ? ma + sd * bbMult : NaN
            };
            s.bbLowerData[i] = {
                time,
                value: s.dev ? ma - sd * bbMult : NaN
            };
        },
        result (s) {
            const fills = [];
            if (enableMA && isBB) fills.push({
                plot1: 'plot2',
                plot2: 'plot3',
                options: {
                    color: '#089981',
                    transp: 90,
                    title: 'BB Background'
                }
            });
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': s.plotData.slice(),
                    'plot1': s.maData.slice(),
                    'plot2': s.bbUpperData.slice(),
                    'plot3': s.bbLowerData.slice()
                },
                fills
            };
        }
    };
}
export function createRun(inputs = {}, chart = {}) {
    return createBarRun(study(inputs), chart);
}
export function calculate(bars, inputs = {}) {
    return fullResult(createRun(inputs).update(bars));
}
export const CCI = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig,
    fillConfig
};
