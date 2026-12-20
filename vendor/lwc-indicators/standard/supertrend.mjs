import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult, liveAlertStates } from '../live-run.mjs';
export const defaultInputs = {
    atrPeriod: 10,
    factor: 3.0
};
export const inputConfig = [
    {
        id: 'atrPeriod',
        type: 'int',
        title: 'ATR Length',
        defval: 10,
        min: 1
    },
    {
        id: 'factor',
        type: 'float',
        title: 'Factor',
        defval: 3.0,
        min: 0.01,
        step: 0.01
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Up Trend',
        color: '#089981',
        lineWidth: 1,
        style: 'linebr'
    },
    {
        id: 'plot1',
        title: 'Down Trend',
        color: '#F23645',
        lineWidth: 1,
        style: 'linebr'
    },
    {
        id: 'plot2',
        title: 'Body Middle',
        color: '#00000000',
        lineWidth: 0,
        display: 'none'
    }
];
export const metadata = {
    title: 'Supertrend',
    shortTitle: 'ST',
    overlay: true
};
export const alertConditions = [
    {
        id: 'alert0',
        title: 'Downtrend to Uptrend',
        message: 'The Supertrend value switched from Downtrend to Uptrend '
    },
    {
        id: 'alert1',
        title: 'Uptrend to Downtrend',
        message: 'The Supertrend value switched from Uptrend to Downtrend'
    },
    {
        id: 'alert2',
        title: 'Trend Change',
        message: 'The Supertrend value switched from Uptrend to Downtrend or vice versa'
    }
];
function study(inputs) {
    const { atrPeriod, factor } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const st = taStep.supertrend(factor, atrPeriod);
            const s = {
                st,
                dir: [],
                up: [],
                down: [],
                middle: [],
                flags: [
                    [],
                    [],
                    []
                ],
                times: [
                    [],
                    [],
                    []
                ],
                steps: [
                    st
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.lists = s.times;
            s.series = [
                s.dir,
                s.up,
                s.down,
                s.middle,
                ...s.flags
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const [stValue, direction] = s.st.step(b.high, b.low, b.close);
            const value = i === 0 ? NaN : stValue;
            const dir = direction ?? NaN;
            s.dir[i] = dir;
            const d = Number.isNaN(dir) ? 1 : dir;
            s.up[i] = {
                time: b.time,
                value: d < 0 ? value : NaN
            };
            s.down[i] = {
                time: b.time,
                value: d >= 0 ? value : NaN
            };
            s.middle[i] = {
                time: b.time,
                value: i === 0 ? NaN : (b.open + b.close) / 2
            };
            const p = i > 0 ? s.dir[i - 1] : NaN;
            const flags = [
                i > 0 && p > dir,
                i > 0 && p < dir,
                i > 0 && Number.isFinite(p) && Number.isFinite(dir) && p !== dir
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
                    'plot0': s.up.slice(),
                    'plot1': s.down.slice(),
                    'plot2': s.middle.slice()
                },
                fills: [
                    {
                        plot1: 'plot2',
                        plot2: 'plot0',
                        options: {
                            color: '#089981',
                            transp: 90,
                            title: 'Uptrend background',
                            fillgaps: false
                        }
                    },
                    {
                        plot1: 'plot2',
                        plot2: 'plot1',
                        options: {
                            color: '#F23645',
                            transp: 90,
                            title: 'Downtrend background',
                            fillgaps: false
                        }
                    }
                ],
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
export const Supertrend = {
    calculate,
    createRun,
    alertConditions,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
