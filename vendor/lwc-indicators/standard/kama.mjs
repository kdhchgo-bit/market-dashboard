import { taStep, math } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowSum } from '../live-run.mjs';
export const defaultInputs = {
    src: 'close',
    erLength: 10,
    fastLength: 2,
    slowLength: 30
};
export const inputConfig = [
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    },
    {
        id: 'erLength',
        type: 'int',
        title: 'ER length',
        defval: 10,
        min: 1
    },
    {
        id: 'fastLength',
        type: 'int',
        title: 'Fast length',
        defval: 2,
        min: 1
    },
    {
        id: 'slowLength',
        type: 'int',
        title: 'Slow length',
        defval: 30,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'KAMA',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: "Kaufman's Adaptive Moving Average",
    shortTitle: 'KAMA',
    overlay: true
};
function study(inputs) {
    const { src, erLength, fastLength, slowLength } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    const alphaFast = 2.0 / (fastLength + 1.0);
    const alphaSlow = 2.0 / (slowLength + 1.0);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const change = taStep.change(erLength);
            const change1 = taStep.change(1);
            math.sum([], erLength);
            const sum = new WindowSum(erLength);
            const s = {
                change,
                change1,
                sum,
                plot0: [],
                steps: [
                    change,
                    change1,
                    sum
                ],
                vars: {
                    prev: NaN
                },
                lists: [],
                series: []
            };
            s.series = [
                s.plot0
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const x = value(b);
            const absChange = Math.abs(s.change.step(x));
            const sumChanges = s.sum.step(Math.abs(s.change1.step(x)));
            const e = Math.abs(sumChanges) <= 1e-10 ? 0.0 : absChange / sumChanges;
            const a = math.pow(e * (alphaFast - alphaSlow) + alphaSlow, 2);
            if (a < 0) throw new Error('Invalid smoothing factor. The value must not be negative.');
            const prev = s.vars.prev;
            const r = a * x + (1.0 - a) * (Number.isFinite(prev) ? prev : x);
            s.vars.prev = r;
            s.plot0[i] = {
                time: b.time,
                value: Number.isFinite(r) ? r : NaN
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
                    plot0: s.plot0.slice()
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
export const KaufmansAdaptiveMovingAverage = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
