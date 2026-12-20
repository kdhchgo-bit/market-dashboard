import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult, WindowSma, WindowStdev, WindowVwma } from '../live-run.mjs';
export const defaultInputs = {
    maType: 'None',
    maLength: 14,
    bbMult: 2.0
};
export const inputConfig = [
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
        step: 0.5,
        group: 'Smoothing',
        tooltip: 'Only applies when \'SMA + Bollinger Bands\' is selected. Determines the distance between the SMA and the bands.',
        display: 'none',
        active: {
            input: 'maType',
            eq: 'SMA + Bollinger Bands'
        }
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'OnBalanceVolume',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'OBV-based MA',
        color: '#FDD835',
        lineWidth: 1,
        display: 'none'
    },
    {
        id: 'plot2',
        title: 'Upper Bollinger Band',
        color: '#4CAF50',
        lineWidth: 1,
        display: 'none'
    },
    {
        id: 'plot3',
        title: 'Lower Bollinger Band',
        color: '#4CAF50',
        lineWidth: 1,
        display: 'none'
    }
];
export const metadata = {
    title: 'On Balance Volume',
    shortTitle: 'OBV',
    overlay: false
};
function study(inputs) {
    const { maType, maLength, bbMult } = {
        ...defaultInputs,
        ...inputs
    };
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
                {
                    const m = new WindowVwma(maLength);
                    return {
                        step: (v, vol)=>m.step(v, vol),
                        commit: ()=>m.commit()
                    };
                }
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
        init () {
            const change = taStep.change();
            const cum = taStep.cum();
            const ma = maStep();
            const dev = enableMA && isBB ? new WindowStdev(maLength) : null;
            const s = {
                change,
                cum,
                ma,
                dev,
                plotData: [],
                maData: [],
                bbUpperData: [],
                bbLowerData: [],
                steps: [
                    change,
                    cum,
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
            const vol = b.volume ?? NaN;
            const obv = s.cum.step(Math.sign(s.change.step(b.close)) * vol);
            s.plotData[i] = {
                time,
                value: obv
            };
            const ma = s.ma ? s.ma.step(obv, vol) : NaN;
            s.maData[i] = {
                time,
                value: ma
            };
            if (s.dev) {
                const sd = s.dev.step(obv);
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
                    color: '#4CAF501A',
                    title: 'Bollinger Bands Background Fill'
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
export const OBV = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
