import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowSma, WindowStdev, WindowVwma } from '../live-run.mjs';
export const defaultInputs = {
    length: 9,
    src: 'close',
    offset: 0,
    maType: 'None',
    maLength: 14,
    bbMult: 2.0
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'Length',
        defval: 9,
        min: 1
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    },
    {
        id: 'offset',
        type: 'int',
        title: 'Offset',
        defval: 0,
        min: -500,
        max: 500,
        display: 'none'
    },
    {
        id: 'maType',
        type: 'string',
        title: 'Type',
        defval: 'None',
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
        title: 'EMA',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'EMA-based MA',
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
export const metadata = {
    title: 'Moving Average Exponential',
    shortTitle: 'EMA',
    overlay: true
};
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
                {
                    const m = new WindowSma(maLength);
                    return {
                        step: (v)=>m.step(v),
                        commit: ()=>m.commit()
                    };
                }
        }
    };
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const ema = taStep.ema(length);
            const ma = maStep();
            const dev = enableMA && isBB ? new WindowStdev(maLength) : null;
            const s = {
                ema,
                ma,
                dev,
                plotData: [],
                maData: [],
                bbUpperData: [],
                bbLowerData: [],
                steps: [
                    ema,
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
            const ema = s.ema.step(value(b));
            s.plotData[i] = {
                time,
                value: ema
            };
            const ma = s.ma ? s.ma.step(ema, b.volume ?? 0) : NaN;
            s.maData[i] = {
                time,
                value: ma
            };
            if (s.dev) {
                const sd = s.dev.step(ema);
                s.bbUpperData[i] = {
                    time,
                    value: ma + sd * bbMult
                };
                s.bbLowerData[i] = {
                    time,
                    value: ma - sd * bbMult
                };
            } else {
                s.bbUpperData[i] = {
                    time,
                    value: NaN
                };
                s.bbLowerData[i] = {
                    time,
                    value: NaN
                };
            }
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
export const EMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
