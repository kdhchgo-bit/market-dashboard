import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowSma } from '../live-run.mjs';
export const defaultInputs = {
    length: 20,
    mult: 2,
    src: 'close',
    useEMA: true,
    bandsStyle: 'Average True Range',
    atrLength: 10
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
        id: 'mult',
        type: 'float',
        title: 'Multiplier',
        defval: 2
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    },
    {
        id: 'useEMA',
        type: 'bool',
        title: 'Use Exponential MA',
        defval: true,
        display: 'none'
    },
    {
        id: 'bandsStyle',
        type: 'string',
        title: 'Bands Style',
        defval: 'Average True Range',
        options: [
            'Average True Range',
            'True Range',
            'Range'
        ],
        display: 'none'
    },
    {
        id: 'atrLength',
        type: 'int',
        title: 'ATR Length',
        defval: 10,
        display: 'none'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Upper',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Basis',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Lower',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Keltner Channels',
    shortTitle: 'KC',
    overlay: true
};
export function calculate(bars, inputs = {}) {
    return fullResult(createRun(inputs).update(bars));
}
function study(inputs) {
    const { length, mult, src, useEMA, bandsStyle, atrLength } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const basis = useEMA ? taStep.ema(length) : new WindowSma(length);
            let range;
            switch(bandsStyle){
                case 'True Range':
                    {
                        const m = taStep.tr(true);
                        range = {
                            step: (b)=>m.step(b.high, b.low, b.close),
                            commit: ()=>m.commit()
                        };
                        break;
                    }
                case 'Range':
                    {
                        const m = taStep.rma(length);
                        range = {
                            step: (b)=>m.step(b.high - b.low),
                            commit: ()=>m.commit()
                        };
                        break;
                    }
                case 'Average True Range':
                default:
                    {
                        const m = taStep.atr(atrLength);
                        range = {
                            step: (b)=>m.step(b.high, b.low, b.close),
                            commit: ()=>m.commit()
                        };
                        break;
                    }
            }
            const s = {
                basis,
                range,
                upperData: [],
                basisData: [],
                lowerData: [],
                steps: [
                    basis,
                    range
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.upperData,
                s.basisData,
                s.lowerData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const basis = s.basis.step(value(b));
            const rangema = s.range.step(b);
            const upper = basis + rangema * mult;
            const lower = basis - rangema * mult;
            s.upperData[i] = {
                time: b.time,
                value: upper ?? NaN
            };
            s.basisData[i] = {
                time: b.time,
                value: basis ?? NaN
            };
            s.lowerData[i] = {
                time: b.time,
                value: lower ?? NaN
            };
        },
        result (s) {
            const fills = [
                {
                    plot1: 'plot0',
                    plot2: 'plot2',
                    options: {
                        color: '#2196F3',
                        transp: 95,
                        title: 'Background'
                    }
                }
            ];
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': s.upperData.slice(),
                    'plot1': s.basisData.slice(),
                    'plot2': s.lowerData.slice()
                },
                fills
            };
        }
    };
}
export function createRun(inputs = {}, chart = {}) {
    return createBarRun(study(inputs), chart);
}
export const KeltnerChannels = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
