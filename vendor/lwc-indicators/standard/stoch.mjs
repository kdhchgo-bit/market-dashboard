import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    periodK: 14,
    smoothK: 1,
    periodD: 3
};
export const inputConfig = [
    {
        id: 'periodK',
        type: 'int',
        title: '%K Length',
        defval: 14,
        min: 1
    },
    {
        id: 'smoothK',
        type: 'int',
        title: '%K Smoothing',
        defval: 1,
        min: 1
    },
    {
        id: 'periodD',
        type: 'int',
        title: '%D Smoothing',
        defval: 3,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: '%K',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: '%D',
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
    title: 'Stochastic',
    shortTitle: 'Stoch',
    overlay: false
};
function study(inputs) {
    const { periodK, smoothK, periodD } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const raw = taStep.stoch(periodK);
            const k = taStep.sma();
            const d = taStep.sma();
            const s = {
                raw,
                k,
                d,
                kData: [],
                dData: [],
                steps: [
                    raw,
                    k,
                    d
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.kData,
                s.dData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const k = s.k.step(s.raw.step(b.close, b.high, b.low), smoothK);
            const d = s.d.step(k, periodD);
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
export const Stochastic = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig,
    fillConfig
};
