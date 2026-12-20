import '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, isBarSource, WindowExtreme } from '../live-run.mjs';
export const defaultInputs = {
    length: 14,
    src: 'close'
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'Length',
        defval: 14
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
        title: '%R',
        color: '#7E57C2',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_upper',
        price: -20,
        color: '#787B86',
        linestyle: 'solid',
        title: 'Upper Band'
    },
    {
        id: 'hline_mid',
        price: -50,
        color: '#787B86',
        linestyle: 'dotted',
        title: 'Middle Level'
    },
    {
        id: 'hline_lower',
        price: -80,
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
        color: '#7E57C219'
    }
];
export const metadata = {
    title: 'Williams %R',
    shortTitle: '%R',
    overlay: false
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
            const highest = new WindowExtreme(false, length);
            const lowest = new WindowExtreme(true, length);
            const s = {
                highest,
                lowest,
                wrData: [],
                steps: [
                    highest,
                    lowest
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.wrData
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const highest = s.highest.step(b.high);
            const lowest = s.lowest.step(b.low);
            const srcVal = value(b);
            let wr;
            if (highest == null || lowest == null || srcVal == null) {
                wr = NaN;
            } else {
                const range = highest - lowest;
                wr = range === 0 ? -50 : -100 * (highest - srcVal) / range;
            }
            s.wrData[i] = {
                time: b.time,
                value: wr ?? NaN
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
                    'plot0': s.wrData.slice()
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
export const WilliamsPercentRange = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig,
    fillConfig
};
