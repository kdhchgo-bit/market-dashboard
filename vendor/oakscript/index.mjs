export * from './types/index.mjs';
export * from './types/metadata.mjs';
import * as taCore from './ta/index.mjs';
import * as math from './math/index.mjs';
import * as array from './array/index.mjs';
import * as map from './map/index.mjs';
import * as str from './str/index.mjs';
import * as color from './color/index.mjs';
import * as time from './time/index.mjs';
import * as timeframe from './timeframe/index.mjs';
import * as matrix from './matrix/index.mjs';
import * as line from './line/index.mjs';
import * as box from './box/index.mjs';
import * as label from './label/index.mjs';
import * as linefill from './linefill/index.mjs';
import * as chartPoint from './chartpoint/index.mjs';
import * as polyline from './polyline/index.mjs';
import * as table from './table/index.mjs';
import * as text from './text/index.mjs';
import * as compare from './compare/index.mjs';
import * as callsite from './callsite/index.mjs';
export { taCore, math, array, map, str, color, time, timeframe, matrix, line, box, label, linefill, chartPoint, polyline, table, text, compare, callsite };
export { taStep } from './ta/step.mjs';
export { drawingOutputs } from './drawing/output.mjs';
export { barInterval, barTime } from './drawing/bar-time.mjs';
export { resetDrawings, setDrawingLimits, setDrawingBar, holdDrawing, releaseDrawing, varDrawing, createdDrawingKinds, saveDrawingCheckpoint, restoreDrawingCheckpoint } from './drawing/registry.mjs';
export { chartSessions, sessionPeriods, periodTime, periodClose, tradingDayTime, chartSessionFlags, resampleSession, barTimeAfter, barsUntil } from './session/context.mjs';
export { TradingCalendar } from './session/calendar.mjs';
export { SessionBars, sessionFlags } from './session/bars.mjs';
export { resample, periodsOf, afterCompletion, mapToChart, heikinAshi } from './security/resample.mjs';
export { securityOther, securityOtherValues, securityLowerTf, MAX_INTRABARS } from './security/other.mjs';
export { Series, BarData } from './runtime/series.mjs';
import * as ta from './ta-series.mjs';
export { ta };
export { sma, ema, rsi, macd, bb, stdev, crossover, crossunder, change, tr, atr, cum, vwap } from './ta-series.mjs';
export { abs, ceil, floor, round, max, min, avg, sum, sqrt, pow, exp, log, sin, cos, tan } from './math/index.mjs';
export { rgb, from_hex as color_from_hex, new_color } from './color/index.mjs';
export { ohlcFromBars, getClose, getHigh, getLow, getOpen, getSource, getSourceSeries, at, div } from './utils/index.mjs';
export { setSourceResolver, externalSource, BUILTIN_SOURCES } from './utils/source-resolver.mjs';
export * from './lib/index.mjs';
export { isNA as na, nz, fixnan } from './utils/index.mjs';
export { indicator } from './indicator.mjs';
export { input } from './input.mjs';
export { plot as plotHelper, createPlot } from './plot.mjs';
export { setContext, clearContext, getContext, registerCalculate, recalculate, plot, hline, clearPlots } from './runtime/runtime.mjs';
export { input_int, input_float, input_bool, input_string, input_text_area, input_source, input_timeframe, input_session, input_symbol, input_time } from './runtime/inputs.mjs';
export { isInputActive } from './runtime/input-active.mjs';
export { STRATEGY_CONSTANTS, STRATEGY_DEFAULTS, STRATEGY_NUMBER_VARIABLES, STRATEGY_TEXT_VARIABLES } from './strategy/index.mjs';
export { SimpleInputAdapter } from './runtime/adapters/SimpleInputAdapter.mjs';
export const VERSION = '0.24.0';
export const info = {
    name: 'OakScriptJS',
    version: VERSION,
    description: 'Simplified PineScript-like library - Series + TA functions',
    features: {
        series: 'Lazy evaluation with Series class',
        ta: 'Technical analysis functions (Series and array-based)',
        script: 'PineScript-style script API (oakscriptjs/script): indicator, strategy, inputs, plots, request.security',
        runtime: 'Global context runtime drawing through a ChartAdapter',
        indicator: 'Indicator function with automatic pane management'
    },
    namespaces: {
        core: [
            'ta',
            'math',
            'array',
            'map',
            'str',
            'color',
            'time',
            'timeframe',
            'matrix'
        ],
        drawing: [
            'line',
            'box',
            'label',
            'linefill',
            'chartPoint',
            'polyline',
            'table',
            'text'
        ],
        runtime: [
            'setContext',
            'plot',
            'hline',
            'input_*'
        ],
        indicator: [
            'indicator',
            'input',
            'plotHelper',
            'createPlot'
        ]
    }
};
export function alertcondition(_condition, _title, _message) {}
