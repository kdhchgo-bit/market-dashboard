import { taStep } from '../../oakscript/index.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
export const defaultInputs = {
    adxSmoothing: 14,
    diLength: 14
};
export const inputConfig = [
    {
        id: 'adxSmoothing',
        type: 'int',
        title: 'ADX Smoothing',
        defval: 14,
        tooltip: 'The time period to be used in calculating the ADX which has a smoothing component.'
    },
    {
        id: 'diLength',
        type: 'int',
        title: 'DI Length',
        defval: 14,
        tooltip: 'The time period to be used in calculating the DI (Directional Indicator).'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'ADX',
        color: '#F23645',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Average Directional Index',
    shortTitle: 'ADX',
    overlay: false
};
function study(inputs) {
    const { adxSmoothing, diLength } = {
        ...defaultInputs,
        ...inputs
    };
    return {
        init () {
            const dmi = taStep.dmi(diLength, adxSmoothing);
            const s = {
                dmi,
                adxData: [],
                steps: [
                    dmi
                ],
                vars: {},
                lists: [],
                series: []
            };
            s.series = [
                s.adxData
            ];
            return s;
        },
        bar (s, i, bars) {
            const bar = bars[i];
            const [, , adx] = s.dmi.step(bar.high, bar.low, bar.close);
            s.adxData[i] = {
                time: bar.time,
                value: adx ?? NaN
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
                    'plot0': s.adxData.slice()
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
export const ADX = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
