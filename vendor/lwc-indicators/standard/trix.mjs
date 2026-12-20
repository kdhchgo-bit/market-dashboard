import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    length: 18
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'length',
        defval: 18,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'TRIX',
        color: '#F44336',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_zero',
        price: 0,
        color: '#787B86',
        linestyle: 'solid',
        title: 'Zero'
    }
];
export const metadata = {
    title: 'TRIX',
    shortTitle: 'TRIX',
    overlay: false
};
function study(inputs) {
    const { length } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const ema1 = taStep.ema(length);
            const ema2 = taStep.ema(length);
            const ema3 = taStep.ema(length);
            const change = taStep.change(1);
            const s = {
                ema1,
                ema2,
                ema3,
                change,
                plotData: [],
                steps: [
                    ema1,
                    ema2,
                    ema3,
                    change
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.plotData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const logClose = Math.log(b.close);
            const ema3 = s.ema3.step(s.ema2.step(s.ema1.step(logClose)));
            const value = s.change.step(ema3);
            s.plotData[i] = {
                time: b.time,
                value: value !== null ? value * 10000 : NaN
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
                    'plot0': s.plotData.slice()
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
export const TRIX = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig
};
