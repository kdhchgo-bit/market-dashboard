import '../../oakscript/index.mjs';
import { AlmaStep, createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    lengthInput: 9,
    offsetInput: 0.85,
    sigmaInput: 6
};
export const inputConfig = [
    {
        id: 'lengthInput',
        type: 'int',
        title: 'Length',
        defval: 9,
        min: 1
    },
    {
        id: 'offsetInput',
        type: 'float',
        title: 'Offset',
        defval: 0.85,
        step: 0.01,
        tooltip: 'Controls tradeoff between smoothness (closer to 1) and responsiveness (closer to 0).'
    },
    {
        id: 'sigmaInput',
        type: 'float',
        title: 'Sigma',
        defval: 6,
        tooltip: 'This element is a standard deviation that is applied to the combo line in order for it to appear more sharp.'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'ALMA',
        color: '#2962FF',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Arnaud Legoux Moving Average',
    shortTitle: 'ALMA',
    overlay: true
};
function study(inputs) {
    const { lengthInput, offsetInput, sigmaInput } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const alma = new AlmaStep(lengthInput, offsetInput, sigmaInput);
            const s = {
                alma,
                plotData: [],
                steps: [
                    alma
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.plotData
            ];
            return s;
        },
        bar (s, i, bars) {
            s.plotData[i] = {
                time: bars[i].time,
                value: s.alma.step(bars[i].close)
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
                    'plot0': s.plotData.slice()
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
export const ALMA = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
