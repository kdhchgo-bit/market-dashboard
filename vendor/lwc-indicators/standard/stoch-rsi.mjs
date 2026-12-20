import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowSma } from '../live-run.mjs';
export const defaultInputs = {
    smoothK: 3,
    smoothD: 3,
    lengthRSI: 14,
    lengthStoch: 14,
    src: 'close'
};
export const inputConfig = [
    {
        id: 'smoothK',
        type: 'int',
        title: 'K',
        defval: 3,
        min: 1
    },
    {
        id: 'smoothD',
        type: 'int',
        title: 'D',
        defval: 3,
        min: 1
    },
    {
        id: 'lengthRSI',
        type: 'int',
        title: 'RSI Length',
        defval: 14,
        min: 1
    },
    {
        id: 'lengthStoch',
        type: 'int',
        title: 'Stochastic Length',
        defval: 14,
        min: 1
    },
    {
        id: 'src',
        type: 'source',
        title: 'RSI Source',
        defval: 'close'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'K',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'D',
        color: '#FF6D00',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_upper',
        price: 80,
        color: '#787B86',
        linestyle: 'solid',
        title: 'Upper Band'
    },
    {
        id: 'hline_mid',
        price: 50,
        color: '#787B8680',
        linestyle: 'solid',
        title: 'Middle Band'
    },
    {
        id: 'hline_lower',
        price: 20,
        color: '#787B86',
        linestyle: 'solid',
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
    title: 'Stochastic RSI',
    shortTitle: 'Stoch RSI',
    overlay: false
};
function study(inputs) {
    const { smoothK, smoothD, lengthRSI, lengthStoch, src } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const s = {
                rsi: taStep.rsi(lengthRSI),
                stoch: taStep.stoch(lengthStoch),
                k: new WindowSma(smoothK),
                d: new WindowSma(smoothD),
                kData: [],
                dData: [],
                steps: [],
                vars: {},
                lists: [],
                series: []
            };
            s.steps = [
                s.rsi,
                s.stoch,
                s.k,
                s.d
            ];
            s.series = [
                s.kData,
                s.dData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const rsi = s.rsi.step(value(b));
            const stochRsi = s.stoch.step(rsi, rsi, rsi);
            const k = s.k.step(stochRsi);
            const d = s.d.step(k);
            s.kData[i] = {
                time: b.time,
                value: k
            };
            s.dData[i] = {
                time: b.time,
                value: d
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
                    'plot0': s.kData.slice(),
                    'plot1': s.dData.slice()
                }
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
export const StochRSI = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig,
    fillConfig
};
