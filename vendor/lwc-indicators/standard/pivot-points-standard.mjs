import { taCore, timeframe, time as ptime, str, line, label, drawingOutputs, mapToChart } from '../../oakscript/index.mjs';
import { chartTimeframe, higherTimeframeBars, periodChanges } from '../anchor-period.mjs';
import { lastBarConfirmedOf, mintickOf, tickeridOf, timezoneOf } from '../chart-context.mjs';
import { otherSymbolChart, securityOther } from '../other-symbol.mjs';
import { createBarRun, fullResult } from '../live-run.mjs';
const DEFAULT_COLOR = '#FB8C00';
export const defaultInputs = {
    pivotType: 'Traditional',
    pivotAnchor: 'Auto',
    maxHistoricalPivots: 15,
    isDailyBased: true,
    showLabels: true,
    showPrices: true,
    positionLabels: 'Left',
    linewidth: 1,
    pColor: DEFAULT_COLOR,
    pShow: true,
    s1Color: DEFAULT_COLOR,
    s1Show: true,
    r1Color: DEFAULT_COLOR,
    r1Show: true,
    s2Color: DEFAULT_COLOR,
    s2Show: true,
    r2Color: DEFAULT_COLOR,
    r2Show: true,
    s3Color: DEFAULT_COLOR,
    s3Show: true,
    r3Color: DEFAULT_COLOR,
    r3Show: true,
    s4Color: DEFAULT_COLOR,
    s4Show: true,
    r4Color: DEFAULT_COLOR,
    r4Show: true,
    s5Color: DEFAULT_COLOR,
    s5Show: true,
    r5Color: DEFAULT_COLOR,
    r5Show: true
};
const DAILY_TOOLTIP = 'When this option is unchecked, Pivot Points will use intraday data while calculating on intraday charts. If Extended Hours are displayed on the chart, they will be taken into account during the pivot level calculation. If intraday OHLC values are different from daily-based values (normal for stocks), the pivot levels will also differ.';
const PAD = '‏  ‏  ‏  ‏  ‏  ‏  ‏  ‏';
const LEVEL_2_3 = {
    input: 'pivotType',
    ne: 'DM'
};
const LEVEL_4 = {
    all: [
        {
            input: 'pivotType',
            ne: 'DM'
        },
        {
            input: 'pivotType',
            ne: 'Fibonacci'
        }
    ]
};
const LEVEL_5 = {
    any: [
        {
            input: 'pivotType',
            eq: 'Traditional'
        },
        {
            input: 'pivotType',
            eq: 'Camarilla'
        }
    ]
};
export const inputConfig = [
    {
        id: 'pivotType',
        type: 'string',
        title: 'Type',
        defval: 'Traditional',
        options: [
            'Traditional',
            'Fibonacci',
            'Woodie',
            'Classic',
            'DM',
            'Camarilla'
        ]
    },
    {
        id: 'pivotAnchor',
        type: 'string',
        title: 'Pivots Timeframe',
        defval: 'Auto',
        options: [
            'Auto',
            'Daily',
            'Weekly',
            'Monthly',
            'Quarterly',
            'Yearly',
            'Biyearly',
            'Triyearly',
            'Quinquennially',
            'Decennially'
        ]
    },
    {
        id: 'maxHistoricalPivots',
        type: 'int',
        title: 'Number of Pivots Back',
        defval: 15,
        min: 1,
        max: 200,
        display: 'data_window'
    },
    {
        id: 'isDailyBased',
        type: 'bool',
        title: 'Use Daily-based Values',
        defval: true,
        tooltip: DAILY_TOOLTIP,
        display: 'data_window'
    },
    {
        id: 'showLabels',
        type: 'bool',
        title: 'Show Labels',
        defval: true,
        group: 'labels',
        display: 'data_window'
    },
    {
        id: 'showPrices',
        type: 'bool',
        title: 'Show Prices',
        defval: true,
        group: 'labels',
        display: 'data_window'
    },
    {
        id: 'positionLabels',
        type: 'string',
        title: 'Labels Position',
        defval: 'Left',
        options: [
            'Left',
            'Right'
        ],
        group: 'labels',
        display: 'data_window',
        active: {
            any: [
                'showLabels',
                'showPrices'
            ]
        }
    },
    {
        id: 'linewidth',
        type: 'int',
        title: 'Line Width',
        defval: 1,
        min: 1,
        max: 100,
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 'pColor',
        type: 'color',
        title: 'P‏  ‏  ‏',
        defval: DEFAULT_COLOR,
        inline: 'P',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 'pShow',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'P',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 's1Color',
        type: 'color',
        title: 'S1',
        defval: DEFAULT_COLOR,
        inline: 'S1/R1',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 's1Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S1/R1',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 'r1Color',
        type: 'color',
        title: `${PAD}R1`,
        defval: DEFAULT_COLOR,
        inline: 'S1/R1',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 'r1Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S1/R1',
        group: 'levels',
        display: 'data_window'
    },
    {
        id: 's2Color',
        type: 'color',
        title: 'S2',
        defval: DEFAULT_COLOR,
        inline: 'S2/R2',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 's2Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S2/R2',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 'r2Color',
        type: 'color',
        title: `${PAD}R2`,
        defval: DEFAULT_COLOR,
        inline: 'S2/R2',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 'r2Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S2/R2',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 's3Color',
        type: 'color',
        title: 'S3',
        defval: DEFAULT_COLOR,
        inline: 'S3/R3',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 's3Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S3/R3',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 'r3Color',
        type: 'color',
        title: `${PAD}R3`,
        defval: DEFAULT_COLOR,
        inline: 'S3/R3',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 'r3Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S3/R3',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_2_3
    },
    {
        id: 's4Color',
        type: 'color',
        title: 'S4',
        defval: DEFAULT_COLOR,
        inline: 'S4/R4',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_4
    },
    {
        id: 's4Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S4/R4',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_4
    },
    {
        id: 'r4Color',
        type: 'color',
        title: `${PAD}R4`,
        defval: DEFAULT_COLOR,
        inline: 'S4/R4',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_4
    },
    {
        id: 'r4Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S4/R4',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_4
    },
    {
        id: 's5Color',
        type: 'color',
        title: 'S5',
        defval: DEFAULT_COLOR,
        inline: 'S5/R5',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_5
    },
    {
        id: 's5Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S5/R5',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_5
    },
    {
        id: 'r5Color',
        type: 'color',
        title: `${PAD}R5`,
        defval: DEFAULT_COLOR,
        inline: 'S5/R5',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_5
    },
    {
        id: 'r5Show',
        type: 'bool',
        title: '',
        defval: true,
        inline: 'S5/R5',
        group: 'levels',
        display: 'data_window',
        active: LEVEL_5
    }
];
export const plotConfig = [];
export const metadata = {
    title: 'Pivot Points Standard',
    shortTitle: 'Pivots',
    overlay: true
};
const MAX_OBJECTS = 500;
const MULTI_YEAR = {
    Biyearly: 2,
    Triyearly: 3,
    Quinquennially: 5,
    Decennially: 10
};
function pivotTimeframeOf(anchor, chartTf) {
    let autoAnchor = '12M';
    if (chartTf !== '') {
        const info = timeframe.info(chartTf);
        autoAnchor = info.isintraday ? info.multiplier <= 15 ? '1D' : '1W' : info.isdaily ? '1M' : '12M';
    }
    return anchor === 'Auto' ? autoAnchor : anchor === 'Daily' ? '1D' : anchor === 'Weekly' ? '1W' : anchor === 'Monthly' ? '1M' : anchor === 'Quarterly' ? '3M' : '12M';
}
function hostRequest(cfg, chartTf, chart) {
    const symbol = tickeridOf(chart);
    if (!cfg.isDailyBased || symbol === '' || chartTf === '') return null;
    const info = timeframe.info(chartTf);
    const tf = pivotTimeframeOf(cfg.pivotAnchor, chartTf);
    if (!(info.isintraday || info.isweekly) || timeframe.in_seconds(tf) <= timeframe.in_seconds(chartTf)) return null;
    return {
        symbol,
        timeframe: tf
    };
}
export function requiredSymbols(inputs = {}, chart) {
    const req = hostRequest({
        ...defaultInputs,
        ...inputs
    }, chart?.timeframe ? timeframe.info(chart.timeframe).period : '', chart);
    return req ? [
        req
    ] : [];
}
function study(inputs) {
    const cfg = {
        ...defaultInputs,
        ...inputs
    };
    const pivotYearMultiplier = MULTI_YEAR[cfg.pivotAnchor] ?? 1;
    const settings = [
        {
            levelName: ' P',
            levelColor: cfg.pColor,
            showLevel: cfg.pShow
        },
        {
            levelName: 'R1',
            levelColor: cfg.r1Color,
            showLevel: cfg.r1Show
        },
        {
            levelName: 'S1',
            levelColor: cfg.s1Color,
            showLevel: cfg.s1Show
        },
        {
            levelName: 'R2',
            levelColor: cfg.r2Color,
            showLevel: cfg.r2Show
        },
        {
            levelName: 'S2',
            levelColor: cfg.s2Color,
            showLevel: cfg.s2Show
        },
        {
            levelName: 'R3',
            levelColor: cfg.r3Color,
            showLevel: cfg.r3Show
        },
        {
            levelName: 'S3',
            levelColor: cfg.s3Color,
            showLevel: cfg.s3Show
        },
        {
            levelName: 'R4',
            levelColor: cfg.r4Color,
            showLevel: cfg.r4Show
        },
        {
            levelName: 'S4',
            levelColor: cfg.s4Color,
            showLevel: cfg.s4Show
        },
        {
            levelName: 'R5',
            levelColor: cfg.r5Color,
            showLevel: cfg.r5Show
        },
        {
            levelName: 'S5',
            levelColor: cfg.s5Color,
            showLevel: cfg.s5Show
        }
    ];
    const affixOldPivots = (s, endTime)=>{
        const drawnGraphics = s.vars.drawnGraphics;
        if (drawnGraphics.length > 0) {
            for (const graphic of drawnGraphics[drawnGraphics.length - 1]){
                line.set_x2(graphic.pivotLine, endTime);
                if (cfg.positionLabels === 'Right') label.set_x(graphic.pivotLabel, endTime);
            }
        }
    };
    const drawNewPivots = (s, startTime, pivotPointsArray)=>{
        const drawnGraphics = s.vars.drawnGraphics;
        const newGraphics = [];
        pivotPointsArray.forEach((coord, index)=>{
            const levelSettings = settings[index];
            if (!Number.isNaN(coord) && levelSettings.showLevel) {
                const lineEndTime = startTime + s.periodMs;
                const pivotLine = line.new(startTime, coord, lineEndTime, coord, 'bar_time', undefined, levelSettings.levelColor, undefined, cfg.linewidth);
                const text = (cfg.showLabels ? levelSettings.levelName + ' ' : '') + (cfg.showPrices ? '(' + str.tostring(coord, 'mintick', s.mintick) + ')' : '');
                const pivotLabel = label.new(cfg.positionLabels === 'Left' ? startTime : lineEndTime, coord, text, 'bar_time', undefined, '#00000000', cfg.positionLabels === 'Left' ? 'label_right' : 'label_left', levelSettings.levelColor);
                newGraphics.push({
                    pivotLine,
                    pivotLabel
                });
            }
        });
        drawnGraphics.push(newGraphics);
        if (drawnGraphics.length > cfg.maxHistoricalPivots) {
            for (const graphic of drawnGraphics.shift()){
                line.delete(graphic.pivotLine);
                label.delete(graphic.pivotLabel);
            }
        }
    };
    const levelsAt = (levels, i)=>levels.map((lv)=>lv[i]);
    return {
        drawings: {
            line: MAX_OBJECTS,
            label: MAX_OBJECTS
        },
        key (bars, chart) {
            const last = bars[bars.length - 1];
            return `${bars.length}|${last?.time}|${last?.open}|${lastBarConfirmedOf(chart)}`;
        },
        data (bars, chart) {
            const request = bars.length === 0 ? null : hostRequest(cfg, chartTimeframe(bars, chart), chart);
            if (!request) return [];
            const hostBars = chart.bars?.(request.symbol, request.timeframe);
            const other = chart.symbolInfo?.(request.symbol);
            const values = [
                other?.timezone,
                JSON.stringify(other?.session),
                hostBars?.length
            ];
            hostBars?.forEach((b, k)=>{
                values.push(b.time, b.open);
                if (k < hostBars.length - 1) values.push(b.high, b.low, b.close);
            });
            return values;
        },
        copyVars: (v)=>({
                drawnGraphics: v.drawnGraphics.slice()
            }),
        init (bars, chart) {
            const n = bars.length;
            const msUnit = n > 0 && bars[0].time >= 1e12;
            const s = {
                levels: [],
                counter: null,
                localChange: [],
                lastConfirmedHistory: lastBarConfirmedOf(chart) ? n - 1 : n - 2,
                firstBarTime: 0,
                periodMs: 0,
                msUnit,
                mintick: mintickOf(chart),
                steps: [],
                lists: [],
                series: [],
                vars: {
                    drawnGraphics: []
                }
            };
            if (n === 0) return s;
            const tz = timezoneOf(chart);
            const ms = (t)=>msUnit ? t : t * 1000;
            const chartTf = chartTimeframe(bars, chart);
            const pivotTimeframe = pivotTimeframeOf(cfg.pivotAnchor, chartTf);
            const yearOk = (t)=>ptime.year(t, tz) % pivotYearMultiplier === 0;
            const securityLevels = (htf)=>{
                const change = htf.map((b, k)=>k > 0 && yearOk(ms(b.time)));
                const levels = taCore.pivot_point_levels(cfg.pivotType, change, false, htf.map((b)=>b.high), htf.map((b)=>b.low), htf.map((b)=>b.close), htf.map((b)=>b.open));
                const counter = [];
                let count = 0;
                change.forEach((c, k)=>{
                    if (c && k > 0) count++;
                    counter.push(count);
                });
                return {
                    levels,
                    counter
                };
            };
            const pivotSeconds = timeframe.in_seconds(pivotTimeframe);
            const chartSeconds = chartTf === '' ? pivotSeconds : timeframe.in_seconds(chartTf);
            const request = hostRequest(cfg, chartTf, chart);
            const hostBars = request ? chart.bars?.(request.symbol, request.timeframe) : undefined;
            if (hostBars && hostBars.length > 0 && pivotSeconds >= chartSeconds) {
                const other = chart.symbolInfo?.(request.symbol) ?? {
                    timezone: chart.timezone,
                    session: chart.session
                };
                const shown = securityOther(bars, hostBars, pivotTimeframe, otherSymbolChart(bars, chart), {
                    lookahead: true,
                    other
                });
                const { levels, counter } = securityLevels(hostBars);
                s.levels = levels.map((lv)=>shown.map((k)=>k < 0 ? NaN : lv[k]));
                s.counter = shown.map((k)=>k < 0 ? NaN : counter[k]);
            } else if (pivotSeconds >= chartSeconds) {
                let htf;
                let group;
                let latest;
                if (pivotSeconds === chartSeconds) {
                    htf = bars;
                    group = bars.map((_, i)=>i);
                    latest = group;
                } else {
                    const sec = higherTimeframeBars(bars, pivotTimeframe, chart);
                    htf = sec.htf;
                    group = sec.group;
                    latest = sec.latest;
                }
                const { levels, counter } = securityLevels(htf);
                s.levels = levels.map((lv)=>mapToChart(lv, group, latest, true, false));
                s.counter = mapToChart(counter, group, latest, true, false);
            } else if (cfg.isDailyBased) {
                s.warning = `Pivot Points Standard: the pivots timeframe (${pivotTimeframe}) is lower than the chart timeframe (${chartTf}); daily-based values need lower timeframe data.`;
                s.insufficient = true;
                return s;
            }
            if (!cfg.isDailyBased) {
                s.localChange = periodChanges(bars, pivotTimeframe, chart).map((c, i)=>c && yearOk(ms(bars[i].time)));
                s.levels = taCore.pivot_point_levels(cfg.pivotType, s.localChange, false, bars.map((b)=>b.high), bars.map((b)=>b.low), bars.map((b)=>b.close), bars.map((b)=>b.open));
            }
            s.periodMs = pivotSeconds * 1000 * pivotYearMultiplier;
            s.firstBarTime = ms(bars[0].time);
            return s;
        },
        bar (s, i, bars) {
            if (s.insufficient) return;
            const t = s.msUnit ? bars[i].time : bars[i].time * 1000;
            const counter = s.counter;
            const securityDraw = cfg.isDailyBased && counter !== null && i > 0 && !Number.isNaN(counter[i]) && !Number.isNaN(counter[i - 1]) && counter[i] !== counter[i - 1];
            const localDraw = !cfg.isDailyBased && s.localChange[i];
            if (securityDraw || localDraw) {
                affixOldPivots(s, t);
                drawNewPivots(s, t, levelsAt(s.levels, i));
            }
            const drawnGraphics = s.vars.drawnGraphics;
            const columns = drawnGraphics.length > 0 ? drawnGraphics[0].length : 0;
            if (i === s.lastConfirmedHistory && columns === 0) {
                if (counter !== null && counter[i] > 0) {
                    if (cfg.isDailyBased) {
                        drawNewPivots(s, s.firstBarTime, levelsAt(s.levels, i));
                    } else {
                        s.warning = "Not enough intraday data to calculate Pivot Points. Lower the Pivots Timeframe or turn on the 'Use Daily-based Values' option in the indicator settings.";
                    }
                } else {
                    s.warning = 'Not enough data to calculate Pivot Points. Lower the Pivots Timeframe in the indicator settings.';
                }
            }
        },
        result (s, bars) {
            const meta = {
                title: metadata.title,
                shorttitle: metadata.shortTitle,
                overlay: metadata.overlay
            };
            if (bars.length === 0) return {
                metadata: meta,
                plots: {},
                lines: [],
                labels: []
            };
            const out = drawingOutputs(bars, s.msUnit ? 'ms' : 's');
            const res = {
                metadata: meta,
                plots: {},
                lines: out.lines ?? [],
                labels: out.labels ?? []
            };
            if (s.warning) res.warning = s.warning;
            return res;
        }
    };
}
export function createRun(inputs = {}, chart = {}) {
    return createBarRun(study(inputs), chart);
}
export function calculate(bars, inputs = {}, chart) {
    return fullResult(createRun(inputs, chart).update(bars));
}
export const PivotPointsStandard = {
    calculate,
    createRun,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig,
    requiredSymbols
};
