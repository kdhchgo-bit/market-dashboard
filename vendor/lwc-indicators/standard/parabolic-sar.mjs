import '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    start: 0.02,
    increment: 0.02,
    maximum: 0.2
};
export const inputConfig = [
    {
        id: 'start',
        type: 'float',
        title: 'start',
        defval: 0.02
    },
    {
        id: 'increment',
        type: 'float',
        title: 'increment',
        defval: 0.02
    },
    {
        id: 'maximum',
        type: 'float',
        title: 'Max value',
        defval: 0.2
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'ParabolicSAR',
        color: '#2962FF',
        lineWidth: 1,
        style: 'cross'
    }
];
export const metadata = {
    title: 'Parabolic SAR',
    shortTitle: 'SAR',
    overlay: true
};
export function calculate(bars, inputs = {}) {
    return fullResult(createRun(inputs).update(bars));
}
function study(inputs) {
    const { start, increment: inc, maximum: max } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const s = {
                sarData: [],
                steps: [],
                lists: [],
                series: [],
                vars: {
                    sarValue: NaN,
                    extremePoint: NaN,
                    acceleration: start,
                    isUpTrend: false
                }
            };
            s.series = [
                s.sarData
            ];
            return s;
        },
        bar (s, i, bars) {
            if (i === 0) {
                s.sarData[i] = {
                    time: bars[i].time,
                    value: NaN
                };
                return;
            }
            const v = s.vars;
            let isFirstTrendBar = false;
            if (i === 1) {
                if (bars[i].close > bars[i - 1].close) {
                    v.isUpTrend = true;
                    v.extremePoint = bars[i].high;
                    v.sarValue = bars[i - 1].low;
                } else {
                    v.isUpTrend = false;
                    v.extremePoint = bars[i].low;
                    v.sarValue = bars[i - 1].high;
                }
                isFirstTrendBar = true;
                v.acceleration = start;
            }
            v.sarValue = v.sarValue + v.acceleration * (v.extremePoint - v.sarValue);
            if (v.isUpTrend) {
                if (v.sarValue > bars[i].low) {
                    isFirstTrendBar = true;
                    v.isUpTrend = false;
                    v.sarValue = Math.max(bars[i].high, v.extremePoint);
                    v.extremePoint = bars[i].low;
                    v.acceleration = start;
                }
            } else {
                if (v.sarValue < bars[i].high) {
                    isFirstTrendBar = true;
                    v.isUpTrend = true;
                    v.sarValue = Math.min(bars[i].low, v.extremePoint);
                    v.extremePoint = bars[i].high;
                    v.acceleration = start;
                }
            }
            if (!isFirstTrendBar) {
                if (v.isUpTrend) {
                    if (bars[i].high > v.extremePoint) {
                        v.extremePoint = bars[i].high;
                        v.acceleration = Math.min(v.acceleration + inc, max);
                    }
                } else {
                    if (bars[i].low < v.extremePoint) {
                        v.extremePoint = bars[i].low;
                        v.acceleration = Math.min(v.acceleration + inc, max);
                    }
                }
            }
            if (v.isUpTrend) {
                v.sarValue = Math.min(v.sarValue, bars[i - 1].low);
                if (i > 1) {
                    v.sarValue = Math.min(v.sarValue, bars[i - 2].low);
                }
            } else {
                v.sarValue = Math.max(v.sarValue, bars[i - 1].high);
                if (i > 1) {
                    v.sarValue = Math.max(v.sarValue, bars[i - 2].high);
                }
            }
            s.sarData[i] = {
                time: bars[i].time,
                value: v.sarValue ?? NaN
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
                    'plot0': s.sarData.slice()
                }
            };
        }
    };
}
export function createRun(inputs = {}, chart = {}) {
    return createBarRun(study(inputs), chart);
}
export const ParabolicSAR = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
