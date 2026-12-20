import '../../oakscript/index.mjs';
import { barInterval, barTime } from '../bar-time.mjs';
import { createBarRun, fullResult, WindowExtreme } from '../live-run.mjs';
export const defaultInputs = {
    conversionPeriods: 9,
    basePeriods: 26,
    laggingSpan2Periods: 52,
    displacement: 26
};
export const inputConfig = [
    {
        id: 'conversionPeriods',
        type: 'int',
        title: 'Conversion Line Length',
        defval: 9,
        min: 1
    },
    {
        id: 'basePeriods',
        type: 'int',
        title: 'Base Line Length',
        defval: 26,
        min: 1
    },
    {
        id: 'laggingSpan2Periods',
        type: 'int',
        title: 'Leading Span B Length',
        defval: 52,
        min: 1
    },
    {
        id: 'displacement',
        type: 'int',
        title: 'Lagging Span',
        defval: 26,
        min: 1
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Conversion Line',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Base Line',
        color: '#B71C1C',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Lagging Span',
        color: '#43A047',
        lineWidth: 1
    },
    {
        id: 'plot3',
        title: 'Leading Span A',
        color: '#A5D6A7',
        lineWidth: 1
    },
    {
        id: 'plot4',
        title: 'Leading Span B',
        color: '#EF9A9A',
        lineWidth: 1
    },
    {
        id: 'plot7',
        title: 'Kumo Cloud Upper Line',
        color: '#2962FF',
        lineWidth: 1,
        display: 'none'
    },
    {
        id: 'plot8',
        title: 'Kumo Cloud Lower Line',
        color: '#2962FF',
        lineWidth: 1,
        display: 'none'
    }
];
export const metadata = {
    title: 'Ichimoku Cloud',
    shortTitle: 'Ichimoku',
    overlay: true
};
const EPS = 1e-10;
const gt = (a, b)=>a - b > EPS;
const PLOT_IDS = [
    'plot0',
    'plot1',
    'plot2',
    'plot3',
    'plot4',
    'plot7',
    'plot8'
];
function study(inputs) {
    const { conversionPeriods, basePeriods, laggingSpan2Periods, displacement } = {
        ...defaultInputs,
        ...inputs
    };
    const lengths = [
        conversionPeriods,
        basePeriods,
        laggingSpan2Periods
    ];
    const lead = displacement - 1;
    const offsets = [
        0,
        0,
        -displacement + 1,
        lead,
        lead,
        lead,
        lead
    ];
    return {
        init () {
            const s = {
                lows: lengths.map((len)=>new WindowExtreme(true, len)),
                highs: lengths.map((len)=>new WindowExtreme(false, len)),
                values: PLOT_IDS.map(()=>[]),
                points: PLOT_IDS.map(()=>[]),
                cloudColors: [],
                steps: [],
                vars: {},
                lists: [],
                series: []
            };
            s.steps = [
                ...s.lows,
                ...s.highs
            ];
            s.lists = s.points;
            s.series = [
                ...s.values,
                s.cloudColors
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const conversionLine = (s.lows[0].step(b.low) + s.highs[0].step(b.high)) / 2;
            const baseLine = (s.lows[1].step(b.low) + s.highs[1].step(b.high)) / 2;
            const leadLine2 = (s.lows[2].step(b.low) + s.highs[2].step(b.high)) / 2;
            const leadLine1 = (conversionLine + baseLine) / 2;
            const upper = gt(leadLine1, leadLine2) ? leadLine1 : leadLine2;
            const lower = gt(leadLine2, leadLine1) ? leadLine1 : leadLine2;
            const v = s.values;
            v[0][i] = conversionLine;
            v[1][i] = baseLine;
            v[2][i] = b.close;
            v[3][i] = leadLine1;
            v[4][i] = leadLine2;
            v[5][i] = upper;
            v[6][i] = lower;
            s.cloudColors[i] = gt(leadLine1, leadLine2) ? '#43A0471A' : '#F443361A';
            for(let k = 0; k < PLOT_IDS.length; k++){
                const off = offsets[k];
                if (off >= 0) {
                    if (i - off >= 0) s.points[k].push({
                        time: b.time,
                        value: v[k][i - off]
                    });
                } else if (i + off >= 0) {
                    s.points[k].push({
                        time: bars[i + off].time,
                        value: v[k][i]
                    });
                }
            }
        },
        result (s, bars) {
            const n = bars.length;
            const interval = n > 0 ? barInterval(bars) : NaN;
            const plots = {};
            PLOT_IDS.forEach((id, k)=>{
                const out = s.points[k].slice();
                const off = offsets[k];
                if (off > 0) {
                    for(let i = Math.max(0, n - off); i < n; i++)out.push({
                        time: barTime(bars, i + off, interval),
                        value: s.values[k][i]
                    });
                } else if (off < 0) {
                    for(let i = Math.max(0, n + off); i < n; i++)out.push({
                        time: bars[i].time,
                        value: NaN
                    });
                }
                plots[id] = out;
            });
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots,
                fills: [
                    {
                        plot1: 'plot3',
                        plot2: 'plot4',
                        options: {
                            title: 'Cloud Fill'
                        },
                        colors: s.cloudColors.slice()
                    }
                ]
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
export const IchimokuCloud = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
