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
        title: 'Length',
        defval: 9,
        min: 2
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
        title: 'HMA',
        color: '#00897B',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Hull Moving Average',
    shortTitle: 'HMA',
    overlay: true
};
function study(inputs) {
    const { length, src } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    const halfLength = Math.max(1, Math.floor(length / 2));
    const sqrtLength = Math.max(1, Math.floor(Math.sqrt(length)));
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const wma1 = taStep.wma();
            const wma2 = taStep.wma();
            const hma = taStep.wma();
            const s = {
                wma1,
                wma2,
                hma,
                plotData: [],
                steps: [
                    wma1,
                    wma2,
                    hma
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
            const v = value(bars[i]);
            const diff = s.wma1.step(v, halfLength) * 2 - s.wma2.step(v, length);
            s.plotData[i] = {
                time: bars[i].time,
                value: s.hma.step(diff, sqrtLength)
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
export const HMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
