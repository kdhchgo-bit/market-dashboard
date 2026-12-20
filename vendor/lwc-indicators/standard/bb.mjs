import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource } from '../live-run.mjs';
export const defaultInputs = {
    length: 20,
    maType: 'SMA',
    src: 'close',
    mult: 2,
    offset: 0
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'Length',
        defval: 20,
        min: 1,
        tooltip: 'The time period to be used in calculating the MA which creates the base for the Upper and Lower Bands.'
    },
    {
        id: 'maType',
        type: 'string',
        title: 'Basis MA Type',
        defval: 'SMA',
        options: [
            'SMA',
            'EMA',
            'SMMA (RMA)',
            'WMA',
            'VWMA'
        ],
        tooltip: 'Determines the type of Moving Average that is applied to the basis plot line.'
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close',
        tooltip: 'Determines what data from each bar will be used in calculations.'
    },
    {
        id: 'mult',
        type: 'float',
        title: 'StdDev',
        defval: 2,
        min: 0.001,
        max: 50,
        tooltip: 'The number of Standard Deviations away from the MA that the Upper and Lower Bands should be.'
    },
    {
        id: 'offset',
        type: 'int',
        title: 'Offset',
        defval: 0,
        min: -500,
        max: 500,
        tooltip: 'Changing this number will move the Bollinger Bands either Forwards or Backwards relative to the current market.',
        display: 'none'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Basis',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Upper',
        color: '#F23645',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Lower',
        color: '#089981',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Bollinger Bands',
    shortTitle: 'BB',
    overlay: true
};
function study(inputs) {
    const { length, maType, src, mult } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    const basisStep = ()=>{
        switch(maType){
            case 'EMA':
                {
                    const m = taStep.ema(length);
                    return {
                        step: (v)=>m.step(v),
                        commit: ()=>m.commit()
                    };
                }
            case 'SMMA (RMA)':
                {
                    const m = taStep.rma(length);
                    return {
                        step: (v)=>m.step(v),
                        commit: ()=>m.commit()
                    };
                }
            case 'WMA':
                {
                    const m = taStep.wma();
                    return {
                        step: (v)=>m.step(v, length),
                        commit: ()=>m.commit()
                    };
                }
            case 'VWMA':
                {
                    const m = taStep.vwma(length);
                    return {
                        step: (v, vol)=>m.step(v, vol),
                        commit: ()=>m.commit()
                    };
                }
            case 'SMA':
            default:
                {
                    const m = taStep.sma();
                    return {
                        step: (v)=>m.step(v, length),
                        commit: ()=>m.commit()
                    };
                }
        }
    };
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const basis = basisStep();
            const dev = taStep.stdev();
            const s = {
                basis,
                dev,
                basisData: [],
                upperData: [],
                lowerData: [],
                steps: [
                    basis,
                    dev
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.basisData,
                s.upperData,
                s.lowerData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const v = value(b);
            const basis = s.basis.step(v, b.volume ?? 0);
            const dev = s.dev.step(v, length) * mult;
            s.basisData[i] = {
                time: b.time,
                value: basis
            };
            s.upperData[i] = {
                time: b.time,
                value: basis + dev
            };
            s.lowerData[i] = {
                time: b.time,
                value: basis - dev
            };
        },
        result (s) {
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': s.basisData.slice(),
                    'plot1': s.upperData.slice(),
                    'plot2': s.lowerData.slice()
                },
                fills: [
                    {
                        plot1: 'plot1',
                        plot2: 'plot2',
                        options: {
                            color: '#2196F3',
                            transp: 95,
                            title: 'Background'
                        }
                    }
                ]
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
export const BollingerBands = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
