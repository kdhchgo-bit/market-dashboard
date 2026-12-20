import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    length: 9
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'length',
        defval: 9,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'TEMA',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Triple EMA',
    shortTitle: 'TEMA',
    overlay: true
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
            const s = {
                ema1,
                ema2,
                ema3,
                plotData: [],
                steps: [
                    ema1,
                    ema2,
                    ema3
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
            const e1 = s.ema1.step(b.close);
            const e2 = s.ema2.step(e1);
            const e3 = s.ema3.step(e2);
            s.plotData[i] = {
                time: b.time,
                value: e1 * 3 - e2 * 3 + e3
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
export const TEMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
