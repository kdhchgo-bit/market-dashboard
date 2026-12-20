import '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    length: 14
};
export const inputConfig = [
    {
        id: 'length',
        type: 'int',
        title: 'Length',
        defval: 14,
        min: 2
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'VI +',
        color: '#2962FF',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'VI -',
        color: '#E91E63',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Vortex Indicator',
    shortTitle: 'VI',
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
                vmPlus: [],
                vmMinus: [],
                trueRange: [],
                viPlusData: [],
                viMinusData: [],
                steps: [],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.vmPlus,
                s.vmMinus,
                s.trueRange,
                s.viPlusData,
                s.viMinusData
            ];
            return s;
        },
        bar (s, i, bars) {
            const { vmPlus, vmMinus, trueRange } = s;
            if (i === 0) {
                vmPlus[0] = NaN;
                vmMinus[0] = NaN;
                trueRange[0] = NaN;
            } else {
                const high = bars[i].high;
                const low = bars[i].low;
                const prevHigh = bars[i - 1].high;
                const prevLow = bars[i - 1].low;
                const prevClose = bars[i - 1].close;
                vmPlus[i] = Math.abs(high - prevLow);
                vmMinus[i] = Math.abs(low - prevHigh);
                trueRange[i] = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
            }
            let viPlus = NaN;
            let viMinus = NaN;
            if (!(i < length)) {
                let sumVMPlus = 0;
                let sumVMMinus = 0;
                let sumTR = 0;
                for(let j = i - length + 1; j <= i; j++){
                    if (!isNaN(vmPlus[j])) sumVMPlus += vmPlus[j];
                    if (!isNaN(vmMinus[j])) sumVMMinus += vmMinus[j];
                    if (!isNaN(trueRange[j])) sumTR += trueRange[j];
                }
                if (sumTR !== 0) {
                    viPlus = sumVMPlus / sumTR;
                    viMinus = sumVMMinus / sumTR;
                }
            }
            const time = bars[i].time;
            s.viPlusData[i] = {
                time,
                value: viPlus
            };
            s.viMinusData[i] = {
                time,
                value: viMinus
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
                    'plot0': s.viPlusData.slice(),
                    'plot1': s.viMinusData.slice()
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
export const VortexIndicator = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
