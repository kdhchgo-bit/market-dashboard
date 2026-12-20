import { taStep } from '../../oakscript/index.mjs';
import '../alert-states.mjs';
import { barSource, createBarRun, fullResult, isBarSource, liveAlertStates } from '../live-run.mjs';
export const defaultInputs = {
    src: 'close',
    fastLength: 12,
    slowLength: 26,
    signalLength: 9,
    oscMaType: 'EMA',
    signalMaType: 'EMA'
};
export const inputConfig = [
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    },
    {
        id: 'fastLength',
        type: 'int',
        title: 'Fast length',
        defval: 12,
        min: 1
    },
    {
        id: 'slowLength',
        type: 'int',
        title: 'Slow length',
        defval: 26,
        min: 1
    },
    {
        id: 'signalLength',
        type: 'int',
        title: 'Signal length',
        defval: 9,
        min: 1
    },
    {
        id: 'oscMaType',
        type: 'string',
        title: 'Oscillator MA type',
        defval: 'EMA',
        options: [
            'EMA',
            'SMA'
        ],
        display: 'none'
    },
    {
        id: 'signalMaType',
        type: 'string',
        title: 'Signal MA type',
        defval: 'EMA',
        options: [
            'EMA',
            'SMA'
        ],
        display: 'none'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Histogram',
        color: '#2962FF',
        lineWidth: 1,
        style: 'columns'
    },
    {
        id: 'plot1',
        title: 'MACD',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Signal line',
        color: '#FF6D00',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_zero',
        price: 0,
        color: '#787B8680',
        linestyle: 'dashed',
        title: 'Zero'
    }
];
export const metadata = {
    title: 'Moving Average Convergence Divergence',
    shortTitle: 'MACD',
    overlay: false
};
const EPS = 1e-10;
const gt = (a, b)=>a - b > EPS;
const ge = (a, b)=>!isNaN(a) && !isNaN(b) && !(b - a > EPS);
const lt = (a, b)=>b - a > EPS;
const le = (a, b)=>!isNaN(a) && !isNaN(b) && !(a - b > EPS);
function maStep(length, maType) {
    if (maType === 'SMA') {
        const m = taStep.sma();
        return {
            step: (v)=>m.step(v, length),
            commit: ()=>m.commit()
        };
    }
    return taStep.ema(length);
}
function study(inputs) {
    const { src, fastLength, slowLength, signalLength, oscMaType, signalMaType } = {
        ...defaultInputs,
        ...inputs
    };
    const value = barSource(src);
    return {
        fullRunReason: ()=>isBarSource(src) ? null : 'source of another study',
        init () {
            const fast = maStep(fastLength, oscMaType);
            const slow = maStep(slowLength, oscMaType);
            const sig = maStep(signalLength, signalMaType);
            const s = {
                fast,
                slow,
                sig,
                hist: [],
                histData: [],
                macdData: [],
                signalData: [],
                flags: [
                    [],
                    []
                ],
                times: [
                    [],
                    []
                ],
                steps: [
                    fast,
                    slow,
                    sig
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.lists = s.times;
            s.series = [
                s.hist,
                s.histData,
                s.macdData,
                s.signalData,
                ...s.flags
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const v = value(b);
            const macd = s.fast.step(v) - s.slow.step(v);
            const signal = s.sig.step(macd);
            const h = macd - signal;
            const prev = i > 0 ? s.hist[i - 1] : NaN;
            s.hist[i] = h;
            const color = ge(h, 0) ? gt(h, prev) ? '#26A69A' : '#B2DFDB' : gt(h, prev) ? '#FFCDD2' : '#FF5252';
            s.histData[i] = {
                time: b.time,
                value: h,
                color
            };
            s.macdData[i] = {
                time: b.time,
                value: macd
            };
            s.signalData[i] = {
                time: b.time,
                value: signal
            };
            const flags = [
                i > 0 && ge(prev, 0) && lt(h, 0),
                i > 0 && le(prev, 0) && gt(h, 0)
            ];
            flags.forEach((f, k)=>{
                s.flags[k][i] = f;
                if (f) s.times[k].push(b.time);
            });
        },
        result (s, bars) {
            const n = bars.length;
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': s.histData.slice(),
                    'plot1': s.macdData.slice(),
                    'plot2': s.signalData.slice()
                },
                alerts: liveAlertStates(alertConditions, s.times, s.flags.map((f)=>n > 0 && f[n - 1]))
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
export const alertConditions = [
    {
        id: 'alert0',
        title: 'Rising to falling',
        message: 'The MACD histogram switched from a rising to falling state'
    },
    {
        id: 'alert1',
        title: 'Falling to rising',
        message: 'The MACD histogram switched from a falling to rising state'
    }
];
export const MACD = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig,
    alertConditions
};
