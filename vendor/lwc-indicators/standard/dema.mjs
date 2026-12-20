import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource } from '../live-run.mjs';
export const defaultInputs = {
    length: 9,
    src: 'close'
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'length',
        defval: 9,
        min: 1
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'DEMA',
        color: '#43A047',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Double EMA',
    shortTitle: 'DEMA',
    overlay: true
};
function study(inputs) {
    const { length, src } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const ema1 = taStep.ema(length);
            const ema2 = taStep.ema(length);
            const s = {
                ema1,
                ema2,
                plotData: [],
                steps: [
                    ema1,
                    ema2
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
            const e1 = s.ema1.step(value(bars[i]));
            const e2 = s.ema2.step(e1);
            s.plotData[i] = {
                time: bars[i].time,
                value: e1 * 2 - e2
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
export const DEMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
