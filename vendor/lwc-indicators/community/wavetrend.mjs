import { taStep } from '../../oakscript/index.mjs';
import { barSource, createBarRun, fullResult, WindowSma } from '../live-run.mjs';
export const defaultInputs = {
    channelLength: 10,
    averageLength: 21,
    obLevel1: 60,
    osLevel1: -60
};
export const inputConfig = [
    {
        id: 'channelLength',
        type: 'int',
        title: 'Channel Length',
        defval: 10,
        min: 1
    },
    {
        id: 'averageLength',
        type: 'int',
        title: 'Average Length',
        defval: 21,
        min: 1
    },
    {
        id: 'obLevel1',
        type: 'int',
        title: 'Over Bought Level',
        defval: 60
    },
    {
        id: 'osLevel1',
        type: 'int',
        title: 'Over Sold Level',
        defval: -60
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'WT1',
        color: '#26A69A',
        lineWidth: 2
    },
    {
        id: 'plot1',
        title: 'WT2',
        color: '#EF5350',
        lineWidth: 1
    },
    {
        id: 'plot2',
        title: 'Diff',
        color: '#2962FF',
        lineWidth: 1,
        style: 'area'
    },
    {
        id: 'plot3',
        title: 'Cross',
        color: '#000000',
        lineWidth: 3,
        style: 'circles'
    },
    {
        id: 'plot4',
        title: 'Cross Color',
        color: '#00FF00',
        lineWidth: 2,
        style: 'circles'
    }
];
export const metadata = {
    title: 'WaveTrend',
    shortTitle: 'WT',
    overlay: false
};
function study(inputs) {
    const { channelLength, averageLength } = {
        ...defaultInputs,
        ...inputs
    };
    const hlc3 = barSource('hlc3');
    return {
        init () {
            const s = {
                esa: taStep.ema(channelLength),
                d: taStep.ema(channelLength),
                wt1: taStep.ema(averageLength),
                wt2: new WindowSma(4),
                wt1Arr: [],
                wt2Arr: [],
                wt1Data: [],
                wt2Data: [],
                diffData: [],
                crossBlack: [],
                crossColor: [],
                barColors: [],
                steps: [],
                vars: {},
                lists: [],
                series: []
            };
            s.steps = [
                s.esa,
                s.d,
                s.wt1,
                s.wt2
            ];
            s.lists = [
                s.barColors
            ];
            s.series = [
                s.wt1Arr,
                s.wt2Arr,
                s.wt1Data,
                s.wt2Data,
                s.diffData,
                s.crossBlack,
                s.crossColor
            ];
            return s;
        },
        bar (s, i, bars) {
            const t = bars[i].time;
            const ap = hlc3(bars[i]);
            const esa = s.esa.step(ap);
            const d = s.d.step(Math.abs(ap - esa));
            const ci = (ap - esa) / (d * 0.015);
            const w1 = s.wt1.step(ci);
            const w2 = s.wt2.step(w1);
            s.wt1Arr[i] = w1;
            s.wt2Arr[i] = w2;
            s.wt1Data[i] = {
                time: t,
                value: w1
            };
            s.wt2Data[i] = {
                time: t,
                value: w2
            };
            s.diffData[i] = {
                time: t,
                value: w1 - w2
            };
            const pw1 = i > 0 ? s.wt1Arr[i - 1] : NaN;
            const pw2 = i > 0 ? s.wt2Arr[i - 1] : NaN;
            const cross = pw1 <= pw2 && w1 > w2 || pw1 >= pw2 && w1 < w2;
            const bearish = cross && w2 > w1;
            s.crossBlack[i] = {
                time: t,
                value: cross ? w2 : NaN,
                color: '#000000'
            };
            s.crossColor[i] = {
                time: t,
                value: cross ? w2 : NaN,
                color: bearish ? '#FF0000' : '#00FF00'
            };
            if (cross) {
                s.barColors.push({
                    time: t,
                    color: bearish ? '#00FFFF' : '#FFFF00'
                });
            }
        },
        result (s) {
            return {
                metadata: {
                    title: metadata.title,
                    shorttitle: metadata.shortTitle,
                    overlay: metadata.overlay
                },
                plots: {
                    'plot0': s.wt1Data.slice(),
                    'plot1': s.wt2Data.slice(),
                    'plot2': s.diffData.slice(),
                    'plot3': s.crossBlack.slice(),
                    'plot4': s.crossColor.slice()
                },
                hlines: [
                    {
                        value: 0,
                        options: {
                            color: '#787B86',
                            linestyle: 'solid',
                            title: 'Zero'
                        }
                    },
                    {
                        value: 60,
                        options: {
                            color: '#EF5350',
                            linestyle: 'dashed',
                            title: 'OB1'
                        }
                    },
                    {
                        value: -60,
                        options: {
                            color: '#26A69A',
                            linestyle: 'dashed',
                            title: 'OS1'
                        }
                    },
                    {
                        value: 53,
                        options: {
                            color: '#EF5350',
                            linestyle: 'dotted',
                            title: 'OB2'
                        }
                    },
                    {
                        value: -53,
                        options: {
                            color: '#26A69A',
                            linestyle: 'dotted',
                            title: 'OS2'
                        }
                    }
                ],
                markers: [],
                barColors: s.barColors.slice()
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
export const WaveTrend = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
