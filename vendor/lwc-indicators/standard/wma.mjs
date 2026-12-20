import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource } from '../live-run.mjs';
export const defaultInputs = {
    length: 9,
    src: 'close',
    offset: 0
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
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'WMA',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Moving Average Weighted',
    shortTitle: 'WMA',
    overlay: true
};
function study(inputs) {
    const { length, src, offset } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    const intOffset = Number.isInteger(offset);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const wma = taStep.wma();
            const s = {
                wma,
                wmaArr: [],
                plotData: [],
                steps: [
                    wma
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.wmaArr,
                s.plotData
            ];
            return s;
        },
        bar (s, i, bars) {
            const bar = bars[i];
            const w = s.wma.step(value(bar), length) ?? NaN;
            s.wmaArr[i] = w;
            if (!intOffset) {
                s.plotData[i] = {
                    time: bar.time,
                    value: NaN
                };
            } else if (offset >= 0) {
                const srcIdx = i - offset;
                s.plotData[i] = {
                    time: bar.time,
                    value: srcIdx >= 0 ? s.wmaArr[srcIdx] : NaN
                };
            } else {
                s.plotData[i] = {
                    time: bar.time,
                    value: NaN
                };
                const k = i + offset;
                if (k >= 0) s.plotData[k] = {
                    time: bars[k].time,
                    value: w
                };
            }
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
export const WMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
