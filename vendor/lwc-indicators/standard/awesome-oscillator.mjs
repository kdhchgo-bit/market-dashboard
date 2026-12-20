import '../../oakscript/index.mjs';
import '../alert-states.mjs';
import { createBarRun, fullResult, liveAlertStates, WindowSma } from '../live-run.mjs';
export const defaultInputs = {};
export const inputConfig = [];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'AO',
        color: '#009688',
        lineWidth: 1,
        style: 'columns'
    }
];
export const metadata = {
    title: 'Awesome Oscillator',
    shortTitle: 'AO',
    overlay: false
};
export const alertConditions = [
    {
        id: 'alert0',
        title: 'AO color changed to green',
        message: "Awesome Oscillator's color has changed to green"
    },
    {
        id: 'alert1',
        title: 'AO color changed to red',
        message: "Awesome Oscillator's color has changed to red"
    }
];
function study() {
    return {
        init () {
            const fast = new WindowSma(5);
            const slow = new WindowSma(34);
            const s = {
                fast,
                slow,
                ao: [],
                diff: [],
                aoData: [],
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
                    slow
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.lists = s.times;
            s.series = [
                s.ao,
                s.diff,
                s.aoData,
                ...s.flags
            ];
            return s;
        },
        bar (s, i, bars) {
            const b = bars[i];
            const hl2 = (b.high + b.low) / 2;
            const v = s.fast.step(hl2) - s.slow.step(hl2);
            s.ao[i] = v;
            const prev = i > 0 ? s.ao[i - 1] : NaN;
            const d = v - prev;
            const color = d <= 0 ? '#F44336' : '#009688';
            s.aoData[i] = {
                time: b.time,
                value: v,
                color
            };
            const diff = i > 0 ? d : NaN;
            s.diff[i] = diff;
            const pd = i > 0 ? s.diff[i - 1] : NaN;
            const flags = [
                diff > 0 && pd <= 0,
                diff < 0 && pd >= 0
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
                    'plot0': s.aoData.slice()
                },
                alerts: liveAlertStates(alertConditions, s.times, s.flags.map((f)=>n > 0 && f[n - 1]))
            };
        }
    };
}
export function createRun(_inputs = {}, chart = {}) {
    return createBarRun(study(), chart);
}
export function calculate(bars, _inputs = {}) {
    return fullResult(createRun(_inputs).update(bars));
}
export const AwesomeOscillator = {
    calculate,
    createRun,
    alertConditions,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
