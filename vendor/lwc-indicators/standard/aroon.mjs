import '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    length: 14
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'length',
        defval: 14,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Aroon Up',
        color: '#FB8C00',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Aroon Down',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Aroon',
    shortTitle: 'Aroon',
    overlay: false
};
function study(inputs) {
    const { length } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const s = {
                upData: [],
                downData: [],
                steps: [],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.upData,
                s.downData
            ];
            return s;
        },
        bar (s, i, bars) {
            const time = bars[i].time;
            if (i < length) {
                s.upData[i] = {
                    time,
                    value: NaN
                };
                s.downData[i] = {
                    time,
                    value: NaN
                };
                return;
            }
            let highestIdx = i;
            let lowestIdx = i;
            let highestVal = -Infinity;
            let lowestVal = Infinity;
            for(let j = i - length; j <= i; j++){
                if (bars[j].high > highestVal) {
                    highestVal = bars[j].high;
                    highestIdx = j;
                }
                if (bars[j].low < lowestVal) {
                    lowestVal = bars[j].low;
                    lowestIdx = j;
                }
            }
            const barsSinceHighest = i - highestIdx;
            const barsSinceLowest = i - lowestIdx;
            s.upData[i] = {
                time,
                value: 100 * (length - barsSinceHighest) / length
            };
            s.downData[i] = {
                time,
                value: 100 * (length - barsSinceLowest) / length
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
                    'plot0': s.upData.slice(),
                    'plot1': s.downData.slice()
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
export const Aroon = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
