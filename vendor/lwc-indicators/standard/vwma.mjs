import '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowVwma } from '../live-run.mjs';
export const defaultInputs = {
    length: 20,
    src: 'close',
    offset: 0
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'Length',
        defval: 20,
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
        max: 500
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'VWMA',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Volume Weighted Moving Average',
    shortTitle: 'VWMA',
    overlay: true
};
function study(inputs) {
    const { length, src, offset } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const vwma = new WindowVwma(length);
            const s = {
                vwma,
                vwmaArr: [],
                steps: [
                    vwma
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.vwmaArr
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            s.vwmaArr[i] = s.vwma.step(value(b), b.volume ?? 0);
        },
        result (s, bars) {
            const vwmaArr = s.vwmaArr;
            const plotData = bars.map((bar, i)=>{
                const srcIdx = i - offset;
                return {
                    time: bar.time,
                    value: srcIdx >= 0 && srcIdx < bars.length ? vwmaArr[srcIdx] ?? NaN : NaN
                };
            });
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': plotData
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
export const VWMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
