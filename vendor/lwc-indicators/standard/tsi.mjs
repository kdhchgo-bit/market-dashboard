import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    longLength: 25,
    shortLength: 13,
    signalLength: 13
};
export const inputConfig = [
    {
        id: 'longLength',
        type: 'int',
        title: 'Long Length',
        defval: 25
    },
    {
        id: 'shortLength',
        type: 'int',
        title: 'Short Length',
        defval: 13
    },
    {
        id: 'signalLength',
        type: 'int',
        title: 'Signal Length',
        defval: 13
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'True Strength Index',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Signal',
        color: '#E91E63',
        lineWidth: 1
    }
];
export const hlineConfig = [
    {
        id: 'hline_zero',
        price: 0,
        color: '#787B86',
        linestyle: 'solid',
        title: 'Zero'
    }
];
export const metadata = {
    title: 'True Strength Index',
    shortTitle: 'TSI',
    overlay: false
};
function study(inputs) {
    const { longLength, shortLength, signalLength } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const pc1 = taStep.ema(longLength);
            const pc2 = taStep.ema(shortLength);
            const abs1 = taStep.ema(longLength);
            const abs2 = taStep.ema(shortLength);
            const sig = taStep.ema(signalLength);
            const s = {
                pc1,
                pc2,
                abs1,
                abs2,
                sig,
                tsiData: [],
                signalData: [],
                steps: [
                    pc1,
                    pc2,
                    abs1,
                    abs2,
                    sig
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.tsiData,
                s.signalData
            ];
            return s;
        },
        bar (s, i, bars) {
            const pc = i > 0 ? bars[i].close - bars[i - 1].close : NaN;
            const absPC = isNaN(pc) ? NaN : Math.abs(pc);
            const dsPC = s.pc2.step(s.pc1.step(pc));
            const dsAbsPC = s.abs2.step(s.abs1.step(absPC));
            const value = dsPC == null || dsAbsPC == null || dsAbsPC === 0 ? NaN : 100 * dsPC / dsAbsPC;
            const signal = s.sig.step(value);
            s.tsiData[i] = {
                time: bars[i].time,
                value: value ?? NaN
            };
            s.signalData[i] = {
                time: bars[i].time,
                value: signal ?? NaN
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
                    'plot0': s.tsiData.slice(),
                    'plot1': s.signalData.slice()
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
export const TSI = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    hlineConfig
};
