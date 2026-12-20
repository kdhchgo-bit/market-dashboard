import { BarData, Series, MAX_BARS_BACK, historyError } from '../runtime/series.mjs';
import * as taSeries from '../ta-series.mjs';
import { taStep } from '../ta/step.mjs';
import * as incremental from './incremental.mjs';
import { outerWrites } from './closure-writes.mjs';
import * as pineConstants from './constants.mjs';
import { drawingNamespace, isPlainObject, namedArguments, unknownArgument } from './drawing-args.mjs';
import * as colorCore from '../color/index.mjs';
import { inputColorDefault } from '../color/parse.mjs';
import { fixnan as fixnanValues, isNA, nz as nzValue } from '../utils/index.mjs';
import { externalSource } from '../utils/source-resolver.mjs';
import * as lineCore from '../line/index.mjs';
import * as labelCore from '../label/index.mjs';
import * as boxCore from '../box/index.mjs';
import * as linefillCore from '../linefill/index.mjs';
import * as polylineCore from '../polyline/index.mjs';
import * as tableCore from '../table/index.mjs';
import * as chartPointCore from '../chartpoint/index.mjs';
import * as textCore from '../text/index.mjs';
import * as mathCore from '../math/index.mjs';
import { createdDrawingKinds, resetDrawings, restoreDrawingCheckpoint, restoreDrawingState, saveDrawingCheckpoint, saveDrawingState, setDrawingBar, setDrawingLimits, holdDrawing, releaseDrawing } from '../drawing/registry.mjs';
export { holdDrawing, releaseDrawing } from '../drawing/registry.mjs';
export function varDrawing(initial) {
    const box = persist(initial ? holdDrawing(initial) : undefined);
    return {
        get value () {
            return box.value;
        },
        set value (next){
            const current = box.value;
            if (next === current) return;
            releaseDrawing(current);
            box.value = next ? holdDrawing(next) : undefined;
        }
    };
}
import { drawingOutputs } from '../drawing/output.mjs';
import * as timeframeCore from '../timeframe/index.mjs';
import * as timeCore from '../time/index.mjs';
import * as strCore from '../str/index.mjs';
import { formatMessage } from '../str/messageformat.mjs';
import { tickScale } from '../str/numberformat.mjs';
import { TradingCalendar } from '../session/calendar.mjs';
import { SessionBars, sessionFlags, strayPeriods } from '../session/bars.mjs';
import { afterCompletion, heikinAshi, mapToChart, periodsOf, resample } from '../security/resample.mjs';
import { securityLowerTf, securityOther } from '../security/other.mjs';
import { eventsOnBars } from '../security/events.mjs';
import { position } from '../types/index.mjs';
import { STRATEGY_CONSTANTS, STRATEGY_DEFAULTS, STRATEGY_NUMBER_VARIABLES, STRATEGY_TEXT_VARIABLES } from '../strategy/index.mjs';
import { sessionPeriods } from '../session/context.mjs';
const ctxBars = new BarData([]);
let ctx = null;
function collector() {
    if (!ctx) {
        throw new Error('oakscriptjs/script functions can only run inside executeScript() — ' + 'the host (chart/worker) drives script execution.');
    }
    return ctx;
}
function freshCollector(inputValues) {
    return {
        title: 'Untitled',
        overlay: false,
        inputValues,
        inputConfig: [],
        inputIds: new Set(),
        defaultInputs: {},
        plotConfig: [],
        plots: {},
        hlineConfig: [],
        fills: [],
        fillConfig: [],
        shapeConfig: [],
        markers: [],
        outputValues: {},
        arrowConfig: [],
        arrows: [],
        barColorConfig: [],
        bgColors: [],
        barColors: [],
        candleConfig: [],
        plotCandles: {},
        plotBars: {},
        outputs: [],
        alertConfig: [],
        alerts: [],
        alertCalls: [],
        logs: [],
        hasAlertFunction: false,
        usesVisibleRange: false
    };
}
function slugId(title, fallback, taken) {
    const base = (title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || fallback;
    let id = base;
    for(let n = 2; taken.has(id); n++)id = `${base}_${n}`;
    taken.add(id);
    return id;
}
let scriptOptions = {};
const NO_VARIP = [];
let intrabarRun = null;
export class StrategyRecorder {
    answers = [];
    varipStarts = [];
    varip = [];
    get intrabarFullRunReason() {
        return intrabarChains.get(this)?.reason ?? null;
    }
}
function saveRunState() {
    return {
        bars: ctxBars.bars,
        ctx,
        chartCtx,
        runNow,
        scriptOptions,
        currentBar,
        missingSymbols,
        sessionCache,
        intrabarRun,
        varip: varipRun,
        drawings: saveDrawingState(),
        random: mathCore.saveRandom()
    };
}
function restoreRunState(st) {
    ctxBars.setAll(st.bars);
    ctx = st.ctx;
    chartCtx = st.chartCtx;
    runNow = st.runNow;
    scriptOptions = st.scriptOptions;
    currentBar = st.currentBar;
    missingSymbols = st.missingSymbols;
    sessionCache = st.sessionCache;
    intrabarRun = st.intrabarRun;
    varipRun = st.varip;
    restoreDrawingState(st.drawings);
    mathCore.restoreRandom(st.random);
}
export function executeScript(body, barsInput, inputs = {}, chart = {}, options = {}) {
    return runBody(body, barsInput, inputs, chart, options, null);
}
function runBody(body, barsInput, inputs, chart, options, inc) {
    const outer = ctx ? saveRunState() : null;
    if (options.recorder) intrabarChains.delete(options.recorder);
    const outerInc = inc ? incremental.beginRun(inc) : incremental.suspendRun();
    ctxBars.setAll(barsInput);
    chartCtx = {
        ...chart
    };
    runNow = chart.now ?? Date.now();
    scriptOptions = options;
    ctx = freshCollector(inputs);
    intrabarRun = null;
    varipRun = {
        slot: 0,
        recorder: options.recorder ?? null,
        mode: 'live',
        scratch: null
    };
    currentBar = -1;
    resetDrawings();
    mathCore.resetRandom();
    missingSymbols = [];
    try {
        try {
            body();
        } catch (err) {
            if (missingSymbols.length && !(err instanceof MissingSymbolDataError)) throw new MissingSymbolDataError(missingSymbols);
            throw err;
        }
        if (missingSymbols.length) throw new MissingSymbolDataError(missingSymbols);
        if (inc) incremental.bodyDone();
        const c = ctx;
        return {
            metadata: {
                title: c.title,
                shortTitle: c.shortTitle,
                overlay: c.overlay,
                precision: c.precision,
                format: c.format,
                ...c.scale ? {
                    scale: c.scale
                } : {}
            },
            inputConfig: c.inputConfig,
            plotConfig: c.plotConfig,
            hlineConfig: c.hlineConfig,
            fillConfig: c.fillConfig,
            shapeConfig: c.shapeConfig,
            arrowConfig: c.arrowConfig,
            barColorConfig: c.barColorConfig,
            candleConfig: c.candleConfig,
            drawingKinds: createdDrawingKinds(),
            outputs: c.outputs,
            defaultInputs: c.defaultInputs,
            alertConfig: c.alertConfig,
            strategyConfig: c.strategy?.properties,
            result: {
                metadata: {
                    title: c.title,
                    shorttitle: c.shortTitle,
                    overlay: c.overlay,
                    precision: c.precision
                },
                plots: c.plots,
                fills: c.fills.length ? c.fills : undefined,
                markers: c.markers.length ? c.markers : undefined,
                outputValues: Object.keys(c.outputValues).length ? c.outputValues : undefined,
                arrows: c.arrows.length ? c.arrows : undefined,
                bgColors: c.bgColors.length ? c.bgColors : undefined,
                barColors: c.barColors.length ? c.barColors : undefined,
                plotCandles: Object.keys(c.plotCandles).length ? c.plotCandles : undefined,
                plotBars: Object.keys(c.plotBars).length ? c.plotBars : undefined,
                ...intrabarRun ? {} : drawingOutputs(ctxBars.bars, chartCtx.timeUnit),
                alerts: c.alerts.length ? c.alerts : undefined,
                alertCalls: c.alertCalls.length ? c.alertCalls : undefined,
                logs: c.logs.length ? [
                    ...c.logs
                ].sort((x, y)=>x.bar - y.bar).slice(-MAX_LOG_ENTRIES) : undefined
            },
            hasAlertFunction: c.hasAlertFunction,
            usesVisibleRange: c.usesVisibleRange
        };
    } finally{
        ctx = null;
        if (outer) restoreRunState(outer);
        incremental.endRun(outerInc);
    }
}
const intrabarChains = new WeakMap();
function intrabarEngine(engine, log, writes) {
    const read = (name, args, value)=>{
        log?.push([
            name,
            ...args,
            value
        ]);
        return value;
    };
    const write = (name, args, call)=>{
        log?.push([
            name,
            ...args
        ]);
        if (writes) writes.push(call);
        else call();
    };
    return {
        ...forward(engine),
        entry: (id, direction, options)=>write('entry', [
                id,
                direction,
                options
            ], ()=>engine.entry(id, direction, options)),
        order: (id, direction, options)=>write('order', [
                id,
                direction,
                options
            ], ()=>engine.order(id, direction, options)),
        exit: (id, options)=>write('exit', [
                id,
                options
            ], ()=>engine.exit(id, options)),
        close: (id, options)=>write('close', [
                id,
                options
            ], ()=>engine.close(id, options)),
        close_all: (options)=>write('close_all', [
                options
            ], ()=>engine.close_all(options)),
        cancel: (id)=>write('cancel', [
                id
            ], ()=>engine.cancel(id)),
        cancel_all: ()=>write('cancel_all', [], ()=>engine.cancel_all()),
        get: (name)=>read('get', [
                name
            ], engine.get(name)),
        openTrade: (index)=>read('openTrade', [
                index
            ], engine.openTrade(index)),
        closedTrade: (index)=>read('closedTrade', [
                index
            ], engine.closedTrade(index)),
        defaultEntryQty: engine.defaultEntryQty ? (price)=>read('defaultEntryQty', [
                price
            ], engine.defaultEntryQty(price)) : undefined
    };
}
function setVarip(recorder, values) {
    recorder.varip.length = 0;
    recorder.varip.push(...values);
}
export function executeIntrabar(body, bars, inputs, chart, options) {
    const recorder = options.recorder;
    const runChart = {
        ...chart,
        lastBarConfirmed: true,
        realtime: false
    };
    const execute = (engine, inc)=>{
        const run = {
            bar: options.bar,
            lastBarIndex: options.lastBarIndex,
            engine,
            recorder
        };
        runBody(()=>{
            intrabarRun = run;
            varipRun = {
                slot: 0,
                recorder,
                mode: 'live',
                scratch: null
            };
            body();
        }, bars, inputs, runChart, {
            strategyEngine: ()=>engine
        }, inc);
    };
    const fullRun = (reason)=>{
        execute(options.engine, null);
        return {
            from: 0,
            incremental: false,
            fullRunReason: reason
        };
    };
    if (options.resume === false) return fullRun('resume: false');
    const n = bars.length;
    if (options.bar !== n - 1) return fullRun('the bar is not the last of the bars');
    let chain = intrabarChains.get(recorder);
    if (!chain || chain.body !== body || chain.engine !== options.engine || chain.lastBarIndex !== options.lastBarIndex || !sameResult(chain.inputs, inputs) || !sameChart(chain.chart, runChart)) {
        chain = {
            body,
            inputs,
            chart: runChart,
            engine: options.engine,
            lastBarIndex: options.lastBarIndex,
            memory: null,
            n: 0,
            reason: null,
            verifyLeft: options.verify ?? 2
        };
        intrabarChains.set(recorder, chain);
    }
    if (chain.reason) return fullRun(chain.reason);
    const memory = chain.memory;
    chain.memory = null;
    if (!memory || n < chain.n) {
        const inc = newActiveRun('record', bars, 0, null);
        execute(options.engine, inc);
        if (inc.blocked) chain.reason = inc.blocked;
        else {
            chain.memory = inc.next;
            chain.n = n;
        }
        return {
            from: 0,
            incremental: false,
            fullRunReason: chain.reason
        };
    }
    const from = chain.n - 1;
    const start = incremental.plainCopy(recorder.varip);
    if (start === incremental.NOT_COPIED) {
        chain.reason = 'a varip value that is not plain data';
        return fullRun(chain.reason);
    }
    const verifying = chain.verifyLeft > 0;
    const log = verifying ? [] : null;
    const writes = [];
    const inc = newActiveRun('resume', bars, from, memory);
    try {
        execute(intrabarEngine(options.engine, log, writes), inc);
    } catch (err) {
        setVarip(recorder, start);
        if (err instanceof incremental.ResumeAborted) chain.reason = err.reason;
        return fullRun(chain.reason);
    }
    if (verifying) {
        chain.verifyLeft--;
        const resumedVarip = incremental.plainCopy(recorder.varip);
        setVarip(recorder, start);
        const fullLog = [];
        execute(intrabarEngine(options.engine, fullLog, null), null);
        if (resumedVarip === incremental.NOT_COPIED || !sameResult(log, fullLog) || !sameResult(resumedVarip, recorder.varip)) {
            chain.reason = 'a resumed intrabar run differs from a full run (state kept outside persist()?)';
            return {
                from: 0,
                incremental: false,
                fullRunReason: chain.reason
            };
        }
    } else {
        for (const call of writes)call();
    }
    chain.memory = inc.next;
    chain.n = n;
    return {
        from,
        incremental: true,
        fullRunReason: null
    };
}
function newActiveRun(mode, b, from, prev) {
    const next1 = incremental.emptyMemory(b.length);
    if (mode === 'resume' && prev) next1.drawingBlock = prev.drawingBlock;
    return {
        mode,
        from,
        bars: b,
        prev: mode === 'resume' ? prev : null,
        next: next1,
        seriesSlot: 0,
        taSlot: 0,
        blockSlot: 0,
        plotSlot: 0,
        boxSlot: 0,
        drawSlot: 0,
        block: -1,
        boxes: [],
        blocked: null
    };
}
const LAST_BAR_FIELDS = new Set([
    'lastBarConfirmed',
    'lastBarNew',
    'realtime',
    'now'
]);
const VISIBLE_RANGE_FIELDS = new Set([
    'leftVisibleBarTime',
    'rightVisibleBarTime'
]);
function sameChart(a, b, visibleRange = true) {
    const keys = new Set([
        ...Object.keys(a),
        ...Object.keys(b)
    ]);
    for (const k of keys){
        if (LAST_BAR_FIELDS.has(k) || !visibleRange && VISIBLE_RANGE_FIELDS.has(k)) continue;
        if (!Object.is(a[k], b[k])) return false;
    }
    return true;
}
function copyBars(b, copy = null, from = 0) {
    let values = copy?.values ?? new Float64Array(Math.max(16, b.length) * 6);
    if (values.length < b.length * 6) {
        const grown = new Float64Array(b.length * 12);
        grown.set(values.subarray(0, from * 6));
        values = grown;
    }
    for(let i = from; i < b.length; i++){
        const x = b[i];
        const o = i * 6;
        values[o] = x.time;
        values[o + 1] = x.open;
        values[o + 2] = x.high;
        values[o + 3] = x.low;
        values[o + 4] = x.close;
        values[o + 5] = x.volume ?? NaN;
    }
    return {
        n: b.length,
        values
    };
}
const sameNumber = (a, b)=>a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;
function sameBars(copy, b, count) {
    const v1 = copy.values;
    for(let i = 0; i < count; i++){
        const x = b[i];
        const o = i * 6;
        if (!sameNumber(v1[o], x.time) || !sameNumber(v1[o + 1], x.open) || !sameNumber(v1[o + 2], x.high) || !sameNumber(v1[o + 3], x.low) || !sameNumber(v1[o + 4], x.close) || !sameNumber(v1[o + 5], x.volume ?? NaN)) {
            return false;
        }
    }
    return true;
}
function sameResult(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka){
        if (!sameResult(a[k], b[k])) return false;
    }
    return true;
}
export function createScriptRun(body, inputs = {}, chart = {}, options = {}) {
    let memory = null;
    let previous = null;
    let previousChart = chart;
    let reason = null;
    let verifyLeft = options.verify ?? 2;
    let rangeRead = false;
    let lastLogs;
    const newRun = (mode, b, from)=>newActiveRun(mode, b, from, memory);
    const full = (b, c)=>{
        memory = null;
        if (reason) return {
            ...runBody(body, b, inputs, c, options, null),
            from: 0,
            incremental: false
        };
        const inc = newRun('record', b, 0);
        const result = runBody(body, b, inputs, c, options, inc);
        if (inc.blocked) reason = inc.blocked;
        else memory = inc.next;
        return {
            ...result,
            from: 0,
            incremental: false
        };
    };
    return {
        get fullRunReason () {
            return reason;
        },
        update (b, c = previousChart) {
            const last = previous;
            const m = memory;
            const resumable = !reason && m !== null && last !== null && last.n >= 1 && b.length >= last.n && sameChart(previousChart, c, rangeRead) && sameBars(last, b, last.n - 1);
            previousChart = c;
            let out;
            if (!resumable) {
                out = full(b, c);
            } else {
                const from = last.n - 1;
                const inc = newRun('resume', b, from);
                let result = null;
                try {
                    result = runBody(body, b, inputs, c, options, inc);
                    result.result.logs = resumedLogs(lastLogs, result.result.logs, from);
                    result.usesVisibleRange ||= rangeRead;
                } catch (err) {
                    memory = null;
                    previous = null;
                    if (!(err instanceof incremental.ResumeAborted)) throw err;
                    reason = err.reason;
                }
                if (result && verifyLeft > 0) {
                    verifyLeft--;
                    const check = runBody(body, b, inputs, c, options, null);
                    check.usesVisibleRange = result.usesVisibleRange;
                    if (!sameResult(result, check)) {
                        reason = 'a resumed update differs from a full run (state kept outside persist()?)';
                        result = check;
                    }
                }
                if (result && !reason) {
                    memory = inc.next;
                    out = {
                        ...result,
                        from,
                        incremental: true
                    };
                } else {
                    out = result && reason ? {
                        ...result,
                        from: 0,
                        incremental: false
                    } : full(b, c);
                    memory = null;
                }
            }
            previous = out.incremental && last ? copyBars(b, last, last.n - 1) : copyBars(b);
            lastLogs = out.result.logs;
            rangeRead = out.usesVisibleRange;
            return out;
        }
    };
}
let varipRun = {
    slot: 0,
    recorder: null,
    mode: 'live',
    scratch: null
};
export function varip(initial) {
    collector();
    if (!intrabarRun) incremental.nonIncremental('varip');
    const slot = varipRun.slot++;
    const state = varipRun;
    const rec = state.recorder;
    if (!rec) {
        let current = initial;
        return {
            get value () {
                return current;
            },
            set value (v){
                current = v;
            }
        };
    }
    if (rec.varip.length <= slot) rec.varip[slot] = initial;
    const store = ()=>{
        if (incremental.active && !ctx?.strategy?.inLoop) incremental.nonIncremental('varip used outside strategy.eachBar()');
        return state.mode === 'replay' && state.scratch ? state.scratch : rec.varip;
    };
    return {
        get value () {
            return store()[slot];
        },
        set value (v){
            store()[slot] = v;
        }
    };
}
export function persist(initial) {
    collector();
    if (currentBar >= 0) {
        throw new Error('persist() is declared in the script body, outside the eachBar() callback (once per run).');
    }
    let current = initial;
    const run = incremental.active;
    if (!run) {
        return {
            get value () {
                return current;
            },
            set value (v){
                current = v;
            }
        };
    }
    const slot = run.boxSlot++;
    run.boxes[slot] = {
        get: ()=>current,
        set: (v1)=>{
            current = v1;
        }
    };
    if (run.mode === 'resume') run.next.boxOwner[slot] = run.prev?.boxOwner[slot];
    const touch = ()=>{
        if (incremental.active !== run) return;
        if (run.block < 0) {
            incremental.nonIncremental('persist() used outside eachBar()');
            return;
        }
        const owner = run.next.boxOwner[slot];
        if (owner === undefined) run.next.boxOwner[slot] = run.block;
        else if (owner !== run.block) incremental.nonIncremental('persist() used by two eachBar() blocks');
    };
    return {
        get value () {
            touch();
            return current;
        },
        set value (v){
            touch();
            current = v;
        }
    };
}
export function indicator(title, options = {}) {
    const c = collector();
    declare(c, 'indicator');
    c.title = title;
    c.shortTitle = options.shorttitle;
    c.overlay = options.overlay ?? false;
    c.precision = options.precision;
    c.format = options.format;
    c.scale = options.scale;
    setDrawingLimits({
        line: options.max_lines_count,
        label: options.max_labels_count,
        box: options.max_boxes_count,
        polyline: options.max_polylines_count
    });
}
function declare(c, kind) {
    if (c.declaration) {
        throw new Error(`${kind}(): the script already declared ${c.declaration}(); a script has one declaration.`);
    }
    c.declaration = kind;
}
class EnumFieldValue {
    name;
    title;
    constructor(name, title){
        this.name = name;
        this.title = title;
        Object.freeze(this);
    }
    toString() {
        return this.title;
    }
}
const enumFieldsOf = new WeakMap();
export function defineEnum(fields) {
    if (!isPlainObject(fields) || Object.keys(fields).length === 0) {
        throw new TypeError('defineEnum(): the fields are an object of names and titles, e.g. { sma: "Simple", ema: "Exponential" }.');
    }
    const list = [];
    const out = {};
    for (const [name, title] of Object.entries(fields)){
        if (title !== undefined && typeof title !== 'string') throw new TypeError(`defineEnum(): the title of "${name}" is a string.`);
        const field = new EnumFieldValue(name, title || name);
        list.push(field);
        out[name] = field;
    }
    for (const field of list)enumFieldsOf.set(field, list);
    return Object.freeze(out);
}
function common(opts) {
    const out = {};
    if (opts.group !== undefined) out.group = opts.group;
    if (opts.inline !== undefined) out.inline = opts.inline;
    if (opts.tooltip !== undefined) out.tooltip = opts.tooltip;
    if (opts.confirm !== undefined) out.confirm = opts.confirm;
    if (opts.display !== undefined) out.display = opts.display;
    if (opts.active !== undefined) out.active = opts.active;
    return out;
}
function registerInput(config, fallbackId) {
    const c = collector();
    const id = slugId(config.title, fallbackId, c.inputIds);
    c.inputConfig.push({
        id,
        ...config
    });
    c.defaultInputs[id] = config.defval;
    const value = c.inputValues[id];
    return value === undefined ? config.defval : value;
}
function registerNumeric(type, defval, title, opts = {}, idKind = type) {
    const v1 = registerInput({
        type,
        defval,
        title,
        min: opts.minval,
        max: opts.maxval,
        step: opts.step,
        ...opts.options ? {
            options: opts.options
        } : {},
        ...common(opts)
    }, `input_${idKind}`);
    return typeof v1 === 'number' ? v1 : defval;
}
const COMMON_INPUT_KEYS = [
    'tooltip',
    'inline',
    'group',
    'confirm',
    'display',
    'active'
];
const INPUT_KEYS = {
    int: [
        'defval',
        'title',
        'minval',
        'maxval',
        'step',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    float: [
        'defval',
        'title',
        'minval',
        'maxval',
        'step',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    enum: [
        'defval',
        'title',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    price: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ],
    bool: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ],
    string: [
        'defval',
        'title',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    text_area: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ],
    color: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ],
    source: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ],
    timeframe: [
        'defval',
        'title',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    session: [
        'defval',
        'title',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    symbol: [
        'defval',
        'title',
        'options',
        ...COMMON_INPUT_KEYS
    ],
    time: [
        'defval',
        'title',
        ...COMMON_INPUT_KEYS
    ]
};
function inputArgs(kind, defvalOrArgs, titleOrArgs, opts) {
    const name = `input.${kind}`;
    const keys = INPUT_KEYS[kind];
    let named = {};
    let defval = defvalOrArgs;
    let title = titleOrArgs;
    if (isPlainObject(defvalOrArgs)) {
        named = {
            ...defvalOrArgs
        };
        defval = named.defval;
        title = undefined;
    } else if (isPlainObject(titleOrArgs)) {
        named = {
            ...titleOrArgs
        };
        title = undefined;
    }
    if (opts !== undefined) {
        if (!isPlainObject(opts)) throw new TypeError(`${name}(): the options are an object, e.g. { tooltip: "..." }.`);
        named = {
            ...named,
            ...opts
        };
    }
    for (const key of Object.keys(named))if (!keys.includes(key)) throw unknownArgument(name, key, keys);
    if (title !== undefined && typeof title !== 'string') {
        throw new TypeError(`${name}(): the title is a string, got ${typeof title}.`);
    }
    const { defval: namedDefval, title: namedTitle, ...rest } = named;
    return {
        defval: defval ?? namedDefval,
        title: title ?? namedTitle,
        opts: rest
    };
}
export const input = strictNamespace('input', {
    int (defval, title, opts) {
        const a = inputArgs('int', defval, title, opts);
        return Math.round(registerNumeric('int', a.defval, a.title, a.opts));
    },
    float (defval, title, opts) {
        const a = inputArgs('float', defval, title, opts);
        return registerNumeric('float', a.defval, a.title, a.opts);
    },
    bool (defval, title, opts) {
        const a = inputArgs('bool', defval, title, opts);
        return registerInput({
            type: 'bool',
            defval: a.defval,
            title: a.title,
            ...common(a.opts)
        }, 'input_bool');
    },
    string (defval, title, opts) {
        const a = inputArgs('string', defval, title, opts);
        return registerInput({
            type: 'string',
            defval: a.defval,
            title: a.title,
            options: a.opts.options,
            ...common(a.opts)
        }, 'input_string');
    },
    text_area (defval, title, opts) {
        const a = inputArgs('text_area', defval, title, opts);
        return registerInput({
            type: 'text_area',
            defval: a.defval,
            title: a.title,
            ...common(a.opts)
        }, 'input_text_area');
    },
    color (defval, title, opts) {
        const a = inputArgs('color', defval, title, opts);
        return registerInput({
            type: 'color',
            defval: inputColorDefault(a.defval),
            title: a.title,
            ...common(a.opts)
        }, 'input_color');
    },
    source (defval = 'close', title, opts) {
        const a = inputArgs('source', defval, title, opts);
        const name = registerInput({
            type: 'source',
            defval: sourceName(a.defval ?? 'close'),
            title: a.title,
            ...common(a.opts)
        }, 'input_source');
        return sourceSeries(name);
    },
    timeframe (defval, title, opts) {
        const a = inputArgs('timeframe', defval, title, opts);
        return registerInput({
            type: 'timeframe',
            defval: a.defval,
            title: a.title,
            options: a.opts.options,
            ...common(a.opts)
        }, 'input_timeframe');
    },
    session (defval, title, opts) {
        const a = inputArgs('session', defval, title, opts);
        return registerInput({
            type: 'session',
            defval: a.defval,
            title: a.title,
            options: a.opts.options,
            ...common(a.opts)
        }, 'input_session');
    },
    symbol (defval, title, opts) {
        const a = inputArgs('symbol', defval, title, opts);
        return registerInput({
            type: 'symbol',
            defval: a.defval,
            title: a.title,
            options: a.opts.options,
            ...common(a.opts)
        }, 'input_symbol');
    },
    price (defval, title, opts) {
        const a = inputArgs('price', defval, title, opts);
        return registerNumeric('price', a.defval, a.title, a.opts, 'float');
    },
    enum (defval, title, opts) {
        const a = inputArgs('enum', defval, title, opts);
        const fields = a.defval === undefined ? undefined : enumFieldsOf.get(a.defval);
        if (!fields) throw new TypeError('input.enum(): the default is a field of an enum made with defineEnum(), e.g. input.enum(MaType.sma, "Average").');
        const choices = a.opts.options ?? fields;
        for (const f of choices){
            if (!fields.includes(f)) throw new TypeError('input.enum(): the options are fields of the enum of the default.');
        }
        if (!choices.includes(a.defval)) throw new TypeError('input.enum(): the default is one of the options.');
        const name = registerInput({
            type: 'enum',
            defval: a.defval.name,
            title: a.title,
            options: choices.map((f)=>f.name),
            optionsTitles: Object.fromEntries(choices.map((f)=>[
                    f.name,
                    f.title
                ])),
            ...common(a.opts)
        }, 'input_enum');
        return choices.find((f)=>f.name === name) ?? a.defval;
    },
    time (defval, title, opts) {
        const a = inputArgs('time', defval, title, opts);
        const v1 = registerInput({
            type: 'time',
            defval: a.defval,
            title: a.title,
            ...common(a.opts)
        }, 'input_time');
        return typeof v1 === 'number' ? v1 : a.defval;
    }
});
export const open = Series.fromBars(ctxBars, 'open');
export const high = Series.fromBars(ctxBars, 'high');
export const low = Series.fromBars(ctxBars, 'low');
export const close = Series.fromBars(ctxBars, 'close');
export const volume = Series.fromBars(ctxBars, 'volume');
export const hl2 = new Series(ctxBars, (b)=>(b.high + b.low) / 2);
export const hlc3 = new Series(ctxBars, (b)=>(b.high + b.low + b.close) / 3);
export const ohlc4 = new Series(ctxBars, (b)=>(b.open + b.high + b.low + b.close) / 4);
export const hlcc4 = new Series(ctxBars, (b)=>(b.high + b.low + 2 * b.close) / 4);
export const bar_index = new Series(ctxBars, (_b, i)=>i);
bar_index.fullHistory = true;
export const last_bar_index = new Series(ctxBars, (_b, _i, data)=>{
    if (!intrabarRun) incremental.nonIncremental('last_bar_index');
    return chartBarCount(data.length) - 1;
});
last_bar_index.fullHistory = true;
for (const s of [
    hl2,
    hlc3,
    ohlc4,
    hlcc4
])s.fullHistory = true;
const SOURCES = {
    open,
    high,
    low,
    close,
    volume,
    hl2,
    hlc3,
    ohlc4,
    hlcc4
};
function sourceName(defval) {
    if (typeof defval === 'string') return defval;
    const name = Object.keys(SOURCES).find((k)=>SOURCES[k] === defval);
    if (!name) {
        throw new Error('input.source(): the default must be a built-in source (open, high, low, close, volume, hl2, hlc3, ohlc4, hlcc4).');
    }
    return name;
}
function sourceSeries(name) {
    const builtin = SOURCES[name];
    if (builtin) return builtin;
    const ext = externalSource(name);
    if (!ext) return close;
    const values = Array.from(ext);
    return new Series(ctxBars, (_bar, i)=>values[i] ?? NaN);
}
const bars = ()=>ctxBars.bars;
function barsSeries(compute) {
    let version = -1;
    let values = [];
    return new Series(ctxBars, (_bar, i, data)=>{
        if (version !== ctxBars.version) {
            values = compute(data).toArray();
            version = ctxBars.version;
        }
        return values[i] ?? NaN;
    });
}
function editDistance(a, b) {
    const row = Array.from({
        length: b.length + 1
    }, (_, j)=>j);
    for(let i = 1; i <= a.length; i++){
        let diag = row[0];
        row[0] = i;
        for(let j = 1; j <= b.length; j++){
            const up = row[j];
            row[j] = Math.min(up + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
            diag = up;
        }
    }
    return row[b.length];
}
const PROBED_NAMES = new Set([
    'then',
    'toJSON',
    'asymmetricMatch',
    'nodeType',
    'tagName',
    'inspect',
    'default'
]);
function strictNamespace(name, members) {
    return new Proxy(members, {
        get (target, prop, receiver) {
            if (typeof prop === 'symbol' || prop in target || PROBED_NAMES.has(prop) || /^[_$@]/.test(prop)) {
                return Reflect.get(target, prop, receiver);
            }
            const keys = Object.keys(target);
            const lower = prop.toLowerCase();
            const ranked = keys.map((k)=>({
                    k,
                    d: editDistance(lower, k.toLowerCase())
                })).filter(({ k, d })=>{
                const key = k.toLowerCase();
                return d <= Math.max(1, Math.floor(prop.length / 3)) || key.includes(lower) || key.length >= 3 && lower.includes(key);
            }).sort((x, y)=>x.d - y.d).slice(0, 3).map(({ k })=>`${name}.${k}`);
            throw new TypeError(`${name}.${prop} does not exist.` + (ranked.length ? ` Did you mean ${ranked.join(', ')}?` : '') + ' See docs/inventory.md for the supported functions.');
        }
    });
}
function outsideBarLoops(members) {
    const out = {};
    for (const [key, value] of Object.entries(members)){
        if (typeof value !== 'function') {
            out[key] = value;
            continue;
        }
        const fn = value;
        out[key] = function(...args) {
            if (currentBar >= 0) {
                throw new Error(`ta.${key}() was called inside eachBar(): a ta.* call computes the whole Series at once. ` + `Compute it before the loop (const x = ta.${key}(...)) and read the bar's value with c.get(x). ` + 'For a Pine ta.* call inside an if block or a for loop, use the callsite.* call sites.');
            }
            return fn.apply(this, args);
        };
    }
    return out;
}
function stepped(kind, make, sources, args, outs, full) {
    const run = incremental.active;
    if (!run) return full();
    const slot = run.taSlot++;
    const b = sources[0] ? sources[0].bars : bars();
    const n = b.length;
    const values = sources.map((s)=>s.toArray());
    let mem;
    let from = 0;
    const prev = run.mode === 'resume' ? run.prev?.ta[slot] : undefined;
    if (run.mode === 'resume') {
        if (!prev || prev.kind !== kind) incremental.nonIncremental(`a new ta.${kind}() call`);
        from = run.from;
        mem = {
            kind,
            machine: prev.machine,
            outs: prev.outs
        };
    } else {
        mem = {
            kind,
            machine: make(),
            outs: Array.from({
                length: outs
            }, ()=>[])
        };
    }
    for (const o of mem.outs)o.length = n;
    for(let i = from; i < n; i++){
        const r = mem.machine.step(...args(values, i));
        if (outs === 1) mem.outs[0][i] = typeof r === 'boolean' ? r ? 1 : 0 : r;
        else for(let k = 0; k < outs; k++)mem.outs[k][i] = r[k];
        if (i < n - 1) mem.machine.commit();
    }
    run.next.ta[slot] = mem;
    const series = mem.outs.map((o)=>Series.fromArray(b, o));
    return outs === 1 ? series[0] : series;
}
const at = (v1, k, i)=>v1[k][i];
const steppedTa = {
    sma: (source, length)=>typeof length === 'number' ? stepped('sma', taStep.sma, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                length
            ], 1, ()=>taSeries.sma(source, length)) : taSeries.sma(source, length),
    ema: (source, length)=>stepped('ema', ()=>taStep.ema(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.ema(source, length)),
    rma: (source, length)=>stepped('rma', ()=>taStep.rma(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.rma(source, length)),
    wma: (source, length)=>typeof length === 'number' ? stepped('wma', taStep.wma, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                length
            ], 1, ()=>taSeries.wma(source, length)) : taSeries.wma(source, length),
    rsi: (source, length)=>typeof length === 'number' ? stepped('rsi', ()=>taStep.rsi(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.rsi(source, length)) : taSeries.rsi(source, length),
    change: (source, length = 1)=>stepped('change', ()=>taStep.change(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.change(source, length)),
    mom: (source, length)=>stepped('mom', ()=>taStep.mom(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.mom(source, length)),
    roc: (source, length)=>stepped('roc', ()=>taStep.roc(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.roc(source, length)),
    cum: (source)=>stepped('cum', taStep.cum, [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.cum(source)),
    stdev: (source, length, biased = true)=>typeof length === 'number' ? stepped('stdev', taStep.stdev, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                length,
                biased
            ], 1, ()=>taSeries.stdev(source, length, biased)) : taSeries.stdev(source, length, biased),
    variance: (source, length, biased = true)=>typeof length === 'number' ? stepped('variance', taStep.variance, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                length,
                biased
            ], 1, ()=>taSeries.variance(source, length, biased)) : taSeries.variance(source, length, biased),
    crossover: (a, b)=>stepped('crossover', taStep.crossover, typeof b === 'number' ? [
            a
        ] : [
            a,
            b
        ], (v1, i)=>[
                at(v1, 0, i),
                typeof b === 'number' ? b : at(v1, 1, i)
            ], 1, ()=>taSeries.crossover(a, b)),
    crossunder: (a, b)=>stepped('crossunder', taStep.crossunder, typeof b === 'number' ? [
            a
        ] : [
            a,
            b
        ], (v1, i)=>[
                at(v1, 0, i),
                typeof b === 'number' ? b : at(v1, 1, i)
            ], 1, ()=>taSeries.crossunder(a, b)),
    cross: (a, b)=>stepped('cross', taStep.cross, typeof b === 'number' ? [
            a
        ] : [
            a,
            b
        ], (v1, i)=>[
                at(v1, 0, i),
                typeof b === 'number' ? b : at(v1, 1, i)
            ], 1, ()=>taSeries.cross(a, b)),
    barssince: (condition)=>stepped('barssince', taStep.barssince, [
            condition
        ], (v1, i)=>[
                at(v1, 0, i) === 1
            ], 1, ()=>taSeries.barssince(condition)),
    valuewhen: (condition, source, occurrence)=>stepped('valuewhen', ()=>taStep.valuewhen(occurrence), [
            condition,
            source
        ], (v1, i)=>[
                at(v1, 0, i) === 1,
                at(v1, 1, i)
            ], 1, ()=>taSeries.valuewhen(condition, source, occurrence)),
    macd: (source, fastLength, slowLength, signalLength)=>stepped('macd', ()=>taStep.macd(fastLength, slowLength, signalLength), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 3, ()=>taSeries.macd(source, fastLength, slowLength, signalLength)),
    bb: (source, length, mult)=>stepped('bb', ()=>taStep.bb(length, mult), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 3, ()=>taSeries.bb(source, length, mult)),
    hma: (source, length)=>stepped('hma', ()=>taStep.hma(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.hma(source, length)),
    dev: (source, length)=>stepped('dev', ()=>taStep.dev(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.dev(source, length)),
    cci: (source, length)=>stepped('cci', ()=>taStep.cci(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.cci(source, length)),
    percentrank: (source, length)=>stepped('percentrank', ()=>taStep.percentrank(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.percentrank(source, length)),
    median: (source, length)=>stepped('median', ()=>taStep.median(length), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.median(source, length)),
    linreg: (source, length, offset = 0)=>stepped('linreg', ()=>taStep.linreg(length, offset), [
            source
        ], (v1, i)=>[
                at(v1, 0, i)
            ], 1, ()=>taSeries.linreg(source, length, offset)),
    correlation: (a, b, length)=>stepped('correlation', ()=>taStep.correlation(length), [
            a,
            b
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i)
            ], 1, ()=>taSeries.correlation(a, b, length)),
    stoch: (source, highSource, lowSource, length)=>stepped('stoch', ()=>taStep.stoch(length), [
            source,
            highSource,
            lowSource
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 1, ()=>taSeries.stoch(source, highSource, lowSource, length))
};
export const ta = strictNamespace('ta', outsideBarLoops({
    ...taSeries,
    ...steppedTa,
    tr: (handleNa = false)=>stepped('tr', ()=>taStep.tr(handleNa), [
            high,
            low,
            close
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 1, ()=>taSeries.tr(bars(), handleNa)),
    atr: (length)=>stepped('atr', ()=>taStep.atr(length), [
            high,
            low,
            close
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 1, ()=>taSeries.atr(bars(), length)),
    sar: (start, inc, max)=>taSeries.sar(bars(), start, inc, max),
    wpr: (length = 14)=>stepped('wpr', ()=>taStep.wpr(length), [
            high,
            low,
            close
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 1, ()=>taSeries.wpr(bars(), length)),
    supertrend: (factor, atrLength)=>stepped('supertrend', ()=>taStep.supertrend(factor, atrLength), [
            high,
            low,
            close
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 2, ()=>taSeries.supertrend(bars(), factor, atrLength)),
    dmi: (diLength, adxSmoothing)=>stepped('dmi', ()=>taStep.dmi(diLength, adxSmoothing), [
            high,
            low,
            close
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i),
                at(v1, 2, i)
            ], 3, ()=>taSeries.dmi(bars(), diLength, adxSmoothing)),
    kc: (source, length, mult, useTrueRange)=>taSeries.kc(bars(), source, length, mult, useTrueRange),
    kcw: (source, length, mult, useTrueRange)=>taSeries.kcw(bars(), source, length, mult, useTrueRange),
    ichimoku: (conversionPeriods, basePeriods, laggingSpan2Periods, displacement)=>taSeries.ichimoku(bars(), conversionPeriods, basePeriods, laggingSpan2Periods, displacement),
    highest: (sourceOrLength, length)=>{
        const source = typeof sourceOrLength === 'number' ? high : sourceOrLength;
        const len = typeof sourceOrLength === 'number' ? sourceOrLength : length;
        return typeof len === 'number' ? stepped('highest', taStep.highest, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                len
            ], 1, ()=>taSeries.highest(source, len)) : taSeries.highest(source, len);
    },
    lowest: (sourceOrLength, length)=>{
        const source = typeof sourceOrLength === 'number' ? low : sourceOrLength;
        const len = typeof sourceOrLength === 'number' ? sourceOrLength : length;
        return typeof len === 'number' ? stepped('lowest', taStep.lowest, [
            source
        ], (v1, i)=>[
                at(v1, 0, i),
                len
            ], 1, ()=>taSeries.lowest(source, len)) : taSeries.lowest(source, len);
    },
    highestbars: (sourceOrLength, length)=>typeof sourceOrLength === 'number' ? taSeries.highestbars(high, sourceOrLength) : taSeries.highestbars(sourceOrLength, length),
    lowestbars: (sourceOrLength, length)=>typeof sourceOrLength === 'number' ? taSeries.lowestbars(low, sourceOrLength) : taSeries.lowestbars(sourceOrLength, length),
    vwap: (source, anchor, stdev_mult)=>{
        const a = anchor ?? vwapAnchor();
        return stdev_mult === undefined ? taSeries.vwap(source, volume, a) : taSeries.vwapBands(source, volume, a, stdev_mult);
    },
    vwma: (source, length, vol)=>stepped('vwma', ()=>taStep.vwma(length), [
            source,
            vol ?? volume
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i)
            ], 1, ()=>taSeries.vwma(source, length, vol ?? volume)),
    mfi: (source, length)=>stepped('mfi', ()=>taStep.mfi(length), [
            source,
            volume
        ], (v1, i)=>[
                at(v1, 0, i),
                at(v1, 1, i)
            ], 1, ()=>taSeries.mfi(source, length, volume)),
    pivothigh: (sourceOrLeft, leftOrRight, rightbars)=>typeof sourceOrLeft === 'number' ? taSeries.pivothigh(high, sourceOrLeft, leftOrRight) : taSeries.pivothigh(sourceOrLeft, leftOrRight, rightbars),
    pivotlow: (sourceOrLeft, leftOrRight, rightbars)=>typeof sourceOrLeft === 'number' ? taSeries.pivotlow(low, sourceOrLeft, leftOrRight) : taSeries.pivotlow(sourceOrLeft, leftOrRight, rightbars),
    obv: barsSeries(taSeries.obv),
    pvt: barsSeries(taSeries.pvt),
    accdist: barsSeries(taSeries.accdist),
    nvi: barsSeries(taSeries.nvi),
    pvi: barsSeries(taSeries.pvi),
    iii: barsSeries(taSeries.iii),
    wad: barsSeries(taSeries.wad),
    wvad: barsSeries(taSeries.wvad)
}));
export function fixnan(source) {
    if (source instanceof Series) return Series.fromArray(ctxBars, fixnanValues(source.toArray()));
    return withPalette(fixnanValues(source), colorPalettes.get(source));
}
export function na(x) {
    if (x instanceof Series) return Series.fromArray(ctxBars, x.toArray().map((v1)=>isNA(v1) ? 1 : 0));
    return x === '' || isNA(x);
}
export function nz(source, replacement = 0) {
    if (source instanceof Series) {
        const values = source.toArray();
        const rep = replacement instanceof Series ? replacement.toArray() : undefined;
        const r = rep ? 0 : Number(replacement);
        return Series.fromArray(ctxBars, values.map((v1, i)=>isNA(v1) ? rep ? rep[i] : r : v1));
    }
    return nzValue(source, replacement);
}
const colorPalettes = new WeakMap();
function withPalette(colors, palette) {
    if (palette?.length) colorPalettes.set(colors, palette);
    return colors;
}
function paletteOfColors(col) {
    return typeof col === 'object' && col !== null ? colorPalettes.get(col) : undefined;
}
function colorWhen(cond, colorTrue, colorFalse) {
    const colors = cond.toArray().map((v1)=>!isNA(v1) && v1 !== 0 ? colorTrue : colorFalse);
    const palette = [
        colorTrue,
        ...colorFalse !== undefined && colorFalse !== colorTrue ? [
            colorFalse
        ] : []
    ];
    return withPalette(colors, palette);
}
function fromGradient(value, bottom_value, top_value, bottom_color, top_color) {
    const args = [
        value,
        bottom_value,
        top_value
    ];
    if (!args.some((a)=>a instanceof Series) && !Array.isArray(bottom_color) && !Array.isArray(top_color)) {
        return colorCore.from_gradient(value, bottom_value, top_value, bottom_color, top_color);
    }
    const [v1, lo, hi] = args.map((a)=>a instanceof Series ? a.toArray() : undefined);
    const at = (arr, num, i)=>arr ? arr[i] : num;
    const colorAt = (c, i)=>Array.isArray(c) ? c[i] : c;
    return Array.from({
        length: ctxBars.length
    }, (_, i)=>colorCore.from_gradient(at(v1, value, i), at(lo, bottom_value, i), at(hi, top_value, i), colorAt(bottom_color, i), colorAt(top_color, i)));
}
export const color = strictNamespace('color', {
    ...colorCore,
    new: colorCore.new_color,
    from_gradient: fromGradient,
    when: colorWhen
});
export const DEFAULT_OUTPUT_TITLES = {
    plot: 'Plot',
    hline: 'Level',
    plotFill: 'Plots Background',
    hlineFill: 'Hlines Background',
    shape: 'Shapes',
    char: 'Chars',
    arrow: 'Arrows',
    bgcolor: 'Background Color',
    barcolor: 'Bar Color',
    candle: 'PlotCandle',
    bar: 'PlotBar'
};
function plotImpl(series, title = DEFAULT_OUTPUT_TITLES.plot, options = {}) {
    if (intrabarRun) return {
        id: '',
        kind: 'plot'
    };
    const c = collector();
    const id = `plot${c.plotConfig.length}`;
    const perBar = Array.isArray(options.color) ? options.color : undefined;
    const staticColor = typeof options.color === 'string' ? options.color : perBar?.[perBar.length - 1] ?? '#2962FF';
    c.plotConfig.push({
        id,
        title,
        color: staticColor,
        lineWidth: options.linewidth,
        style: options.style,
        linestyle: options.linestyle,
        display: options.display,
        histbase: options.histbase,
        forceOverlay: options.force_overlay,
        ...options.editable === false ? {
            editable: false
        } : {},
        ...paletteOfColors(perBar) ? {
            palette: paletteOfColors(perBar)
        } : {}
    });
    c.outputs.push({
        kind: 'plot',
        id,
        title
    });
    const values = series.toArray();
    const b = bars();
    let data = [];
    const off = Math.trunc(options.offset ?? 0);
    let j0 = Math.max(0, off);
    const run = incremental.active;
    const slot = run ? run.plotSlot++ : -1;
    let pos = [];
    const prev = run?.mode === 'resume' ? run.prev?.plots[slot] : undefined;
    const sig = `${off}|${perBar ? 'colors' : ''}`;
    if (prev && prev.sig === sig) {
        const from = Math.max(j0, run.from + Math.min(0, off));
        if (from < prev.pos.length) {
            data = prev.data.slice(0, prev.pos[from]);
            pos = prev.pos;
            pos.length = from;
            j0 = from;
        }
    }
    for(let j = 0; j < j0; j++)pos[j] ??= 0;
    let j = j0;
    for(; j < b.length && j - off < b.length; j++){
        pos[j] = data.length;
        const i = j - off;
        const value = values[i];
        if (value === undefined || !Number.isFinite(value)) continue;
        data.push(perBar ? {
            time: b[j].time,
            value,
            color: perBar[i]
        } : {
            time: b[j].time,
            value
        });
    }
    for(; j <= b.length; j++)pos[j] = data.length;
    if (run) run.next.plots[slot] = {
        data,
        pos,
        sig
    };
    c.plots[id] = data;
    return {
        id,
        kind: 'plot'
    };
}
export const plot = Object.assign(plotImpl, {
    style_line: 'line',
    style_linebr: 'linebr',
    style_stepline: 'stepline',
    style_steplinebr: 'steplinebr',
    style_stepline_diamond: 'stepline_diamond',
    style_histogram: 'histogram',
    style_columns: 'columns',
    style_area: 'area',
    style_areabr: 'areabr',
    style_circles: 'circles',
    style_cross: 'cross',
    linestyle_solid: 'solid',
    linestyle_dotted: 'dotted',
    linestyle_dashed: 'dashed'
});
function hlineImpl(price, title = DEFAULT_OUTPUT_TITLES.hline, options = {}) {
    const c = collector();
    const id = `hline${c.hlineConfig.length}`;
    c.hlineConfig.push({
        id,
        price,
        title,
        color: options.color,
        linestyle: options.linestyle ?? 'dashed',
        linewidth: options.linewidth,
        ...options.editable === false ? {
            editable: false
        } : {}
    });
    return {
        id,
        kind: 'hline'
    };
}
export const hline = Object.assign(hlineImpl, {
    style_solid: 'solid',
    style_dotted: 'dotted',
    style_dashed: 'dashed'
});
function perBarValues(v1, n) {
    return v1 instanceof Series ? v1.toArray().slice(0, n) : new Array(n).fill(v1);
}
function perBarColors(c, n) {
    if (Array.isArray(c)) return Array.from({
        length: n
    }, (_, i)=>c[i] ?? null);
    return new Array(n).fill(c ?? null);
}
function sameColor(colors) {
    const first = colors[0];
    return first && colors.every((x)=>x === first) ? first : undefined;
}
export function fill(a, b, ...args) {
    if (intrabarRun) return;
    const c = collector();
    const third = args[0];
    let perBar;
    let staticColor;
    let title;
    let gradient;
    let editable;
    let perBarArg;
    if (typeof third === 'number' || third instanceof Series) {
        const n = ctxBars.bars.length;
        gradient = {
            topValue: perBarValues(third, n),
            bottomValue: perBarValues(args[1], n),
            topColor: perBarColors(args[2], n),
            bottomColor: perBarColors(args[3], n)
        };
        title = args[4];
        editable = args[5];
    } else if (third !== null && typeof third === 'object' && !Array.isArray(third)) {
        const options = third;
        perBar = Array.isArray(options.color) ? options.color : undefined;
        perBarArg = perBar;
        staticColor = typeof options.color === 'string' ? options.color : undefined;
        title = options.title;
        editable = options.editable;
    } else {
        const color = third;
        perBar = Array.isArray(color) ? color.map((x)=>x ?? '') : undefined;
        perBarArg = Array.isArray(color) ? color : undefined;
        staticColor = typeof color === 'string' ? color : undefined;
        title = args[1];
        editable = args[2];
    }
    const id = `fill${c.fillConfig.length}`;
    title ??= a.kind === 'hline' && b.kind === 'hline' ? DEFAULT_OUTPUT_TITLES.hlineFill : DEFAULT_OUTPUT_TITLES.plotFill;
    const topColor = gradient && sameColor(gradient.topColor);
    const bottomColor = gradient && sameColor(gradient.bottomColor);
    const hlines = a.kind === 'hline' && b.kind === 'hline';
    c.fillConfig.push({
        id,
        plot1: a.id,
        plot2: b.id,
        color: staticColor,
        ...hlines ? {
            colors: perBar,
            gradient
        } : {},
        title,
        ...topColor ? {
            topColor
        } : {},
        ...bottomColor ? {
            bottomColor
        } : {},
        ...editable === false ? {
            editable: false
        } : {},
        ...paletteOfColors(perBarArg) ? {
            palette: paletteOfColors(perBarArg)
        } : {}
    });
    if (hlines) return;
    c.fills.push({
        id,
        plot1: a.id,
        plot2: b.id,
        options: {
            color: staticColor,
            title
        },
        colors: perBar,
        gradient
    });
}
const MARKER_SHAPES = {
    xcross: 'xcross',
    cross: 'cross',
    triangleup: 'triangleUp',
    triangledown: 'triangleDown',
    flag: 'flag',
    circle: 'circle',
    arrowup: 'arrowUp',
    arrowdown: 'arrowDown',
    labelup: 'labelUp',
    labeldown: 'labelDown',
    square: 'square',
    diamond: 'diamond'
};
function markerPosition(location, shape) {
    switch(location){
        case 'abovebar':
            return 'aboveBar';
        case 'belowbar':
            return 'belowBar';
        case 'top':
            return 'top';
        case 'bottom':
            return 'bottom';
        case 'absolute':
            return shape === 'labeldown' ? 'atPriceTop' : shape === 'labelup' ? 'atPriceBottom' : 'atPriceMiddle';
    }
}
const MARKER_COLOR = '#2962FF';
function outputSeries(values, b) {
    const series = [];
    for(let i = 0; i < b.length; i++){
        const v1 = values[i];
        if (typeof v1 === 'number' && Number.isFinite(v1)) series.push({
            time: b[i].time,
            value: v1
        });
        else if (typeof v1 === 'boolean') series.push({
            time: b[i].time,
            value: v1 ? 1 : 0
        });
    }
    return series;
}
function emitMarkers(kind, condition, title, options) {
    if (intrabarRun) return;
    const c = collector();
    const id = `${kind}${c.shapeConfig.filter((s)=>s.kind === kind).length}`;
    title ??= DEFAULT_OUTPUT_TITLES[kind];
    const style = kind === 'shape' ? options.style ?? 'xcross' : 'char';
    const char = kind === 'char' ? options.char ?? '*' : undefined;
    const location = options.location ?? 'abovebar';
    c.shapeConfig.push({
        id,
        kind,
        title,
        style: kind === 'shape' ? style : undefined,
        char,
        location,
        color: options.color,
        text: options.text,
        textcolor: options.textcolor,
        size: options.size,
        offset: options.offset,
        forceOverlay: options.force_overlay,
        ...options.editable === false ? {
            editable: false
        } : {}
    });
    c.outputs.push({
        kind,
        id,
        title
    });
    const shapeStyle = kind === 'shape' ? style : undefined;
    const template = {
        position: markerPosition(location, shapeStyle),
        shape: shapeStyle ? MARKER_SHAPES[shapeStyle] : 'circle',
        color: options.color ?? MARKER_COLOR,
        id
    };
    if (char !== undefined) template.char = char;
    if (options.text !== undefined) template.text = options.text;
    if (options.textcolor !== undefined) template.textColor = options.textcolor;
    if (options.size !== undefined) template.size = options.size;
    if (options.tooltip !== undefined) template.tooltip = options.tooltip;
    if (options.force_overlay) template.forceOverlay = true;
    const values = condition.toArray();
    const b = bars();
    const off = options.offset ?? 0;
    c.outputValues[id] = outputSeries(values, b);
    for(let i = 0; i < b.length; i++){
        const v1 = values[i];
        if (v1 === undefined || Number.isNaN(v1) || v1 === 0) continue;
        const j = i + off;
        if (j < 0 || j >= b.length) continue;
        const time = b[j].time;
        c.markers.push(location === 'absolute' ? {
            time,
            ...template,
            price: v1
        } : {
            time,
            ...template
        });
    }
}
export function plotshape(condition, title, options = {}) {
    emitMarkers('shape', condition, title, options);
}
export function plotchar(condition, title, options = {}) {
    emitMarkers('char', condition, title, options);
}
export function plotarrow(series, title, options = {}) {
    if (intrabarRun) return;
    const c = collector();
    const id = `arrow${c.arrowConfig.length}`;
    title ??= DEFAULT_OUTPUT_TITLES.arrow;
    const pick = (col, fallback, i)=>col === undefined ? fallback : typeof col === 'string' ? col : col[i];
    const colorup = typeof options.colorup === 'string' ? options.colorup : '#00FF00';
    const colordown = typeof options.colordown === 'string' ? options.colordown : '#FF0000';
    c.arrowConfig.push({
        id,
        title,
        colorup,
        colordown,
        minheight: options.minheight ?? 5,
        maxheight: options.maxheight ?? 100,
        offset: options.offset,
        display: options.display,
        forceOverlay: options.force_overlay,
        ...options.editable === false ? {
            editable: false
        } : {}
    });
    c.outputs.push({
        kind: 'arrow',
        id,
        title
    });
    const values = series.toArray();
    const b = bars();
    const off = options.offset ?? 0;
    c.outputValues[id] = outputSeries(values, b);
    for(let i = 0; i < b.length; i++){
        const v1 = values[i];
        if (v1 === undefined || Number.isNaN(v1) || v1 === 0) continue;
        const j = i + off;
        if (j < 0 || j >= b.length) continue;
        const color = v1 > 0 ? pick(options.colorup, '#00FF00', i) : pick(options.colordown, '#FF0000', i);
        if (color === undefined) continue;
        c.arrows.push({
            time: b[j].time,
            id,
            value: v1,
            color
        });
    }
}
function emitBarColors(kind, colors, options) {
    if (intrabarRun) return;
    const c = collector();
    const id = `${kind}${c.barColorConfig.filter((x)=>x.kind === kind).length}`;
    c.barColorConfig.push({
        id,
        kind,
        title: options.title ?? DEFAULT_OUTPUT_TITLES[kind],
        offset: options.offset,
        forceOverlay: options.force_overlay,
        ...typeof colors === 'string' ? {
            palette: [
                colors
            ]
        } : paletteOfColors(colors) ? {
            palette: paletteOfColors(colors)
        } : {},
        ...options.editable === false ? {
            editable: false
        } : {},
        outputIndex: c.outputs.length
    });
    const b = bars();
    const off = options.offset ?? 0;
    const target = kind === 'bgcolor' ? c.bgColors : c.barColors;
    const forceOverlay = kind === 'bgcolor' && options.force_overlay === true;
    for(let i = 0; i < b.length; i++){
        const col = typeof colors === 'string' ? colors : colors[i];
        if (!col) continue;
        const j = i + off;
        if (j < 0 || j >= b.length) continue;
        target.push(forceOverlay ? {
            time: b[j].time,
            color: col,
            id,
            forceOverlay
        } : {
            time: b[j].time,
            color: col,
            id
        });
    }
}
export function bgcolor(colors, options = {}) {
    emitBarColors('bgcolor', colors, options);
}
export function barcolor(colors, options = {}) {
    emitBarColors('barcolor', colors, options);
}
function candleColor(col, i) {
    if (col === undefined) return undefined;
    if (typeof col === 'string') return col;
    return col[i] ?? 'transparent';
}
function ohlcRows(o, h, l, cl) {
    const [ov, hv, lv, cv] = [
        o.toArray(),
        h.toArray(),
        l.toArray(),
        cl.toArray()
    ];
    const rows = [];
    for(let i = 0; i < bars().length; i++){
        const [open, high, low, close] = [
            ov[i],
            hv[i],
            lv[i],
            cv[i]
        ];
        if (Number.isFinite(open) && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close)) {
            rows.push({
                i,
                open,
                high,
                low,
                close
            });
        }
    }
    return rows;
}
const staticColor = (col)=>typeof col === 'string' ? col : undefined;
export const DEFAULT_CANDLE_COLORS = {
    color: '#2962FF',
    wickColor: '#737375',
    borderColor: '#000000'
};
function candlePalettes(cols) {
    const palettes = {};
    for (const k of [
        'color',
        'wickColor',
        'borderColor'
    ]){
        const pal = paletteOfColors(cols[k]);
        if (pal) palettes[k] = pal;
    }
    return Object.keys(palettes).length ? {
        palettes
    } : {};
}
const orDefault = (col, fallback)=>col === undefined ? fallback : col;
export function plotcandle(open, high, low, close, title, options = {}) {
    if (intrabarRun) return;
    const c = collector();
    const color = orDefault(options.color, DEFAULT_CANDLE_COLORS.color);
    const wickcolor = orDefault(options.wickcolor, DEFAULT_CANDLE_COLORS.wickColor);
    const bordercolor = orDefault(options.bordercolor, DEFAULT_CANDLE_COLORS.borderColor);
    const id = `plotcandle${c.candleConfig.filter((x)=>x.kind === 'candle').length}`;
    title ??= DEFAULT_OUTPUT_TITLES.candle;
    c.candleConfig.push({
        id,
        kind: 'candle',
        title,
        color: staticColor(color),
        wickColor: staticColor(wickcolor),
        borderColor: staticColor(bordercolor),
        ...candlePalettes({
            color,
            wickColor: wickcolor,
            borderColor: bordercolor
        }),
        display: options.display,
        forceOverlay: options.force_overlay,
        ...options.editable === false ? {
            editable: false
        } : {}
    });
    c.outputs.push({
        kind: 'candle',
        id,
        title
    });
    const b = bars();
    c.plotCandles[id] = ohlcRows(open, high, low, close).map(({ i, ...ohlc })=>{
        const candle = {
            time: b[i].time,
            ...ohlc
        };
        const body = candleColor(color, i);
        const wickColor = candleColor(wickcolor, i);
        const borderColor = candleColor(bordercolor, i);
        if (body !== undefined) candle.color = body;
        if (wickColor !== undefined) candle.wickColor = wickColor;
        if (borderColor !== undefined) candle.borderColor = borderColor;
        if (options.force_overlay) candle.forceOverlay = true;
        return candle;
    });
}
export function plotbar(open, high, low, close, title, options = {}) {
    if (intrabarRun) return;
    const c = collector();
    const barColor = orDefault(options.color, DEFAULT_CANDLE_COLORS.color);
    const id = `plotbar${c.candleConfig.filter((x)=>x.kind === 'bar').length}`;
    title ??= DEFAULT_OUTPUT_TITLES.bar;
    c.candleConfig.push({
        id,
        kind: 'bar',
        title,
        color: staticColor(barColor),
        ...candlePalettes({
            color: barColor
        }),
        display: options.display,
        forceOverlay: options.force_overlay,
        ...options.editable === false ? {
            editable: false
        } : {}
    });
    c.outputs.push({
        kind: 'bar',
        id,
        title
    });
    const b = bars();
    c.plotBars[id] = ohlcRows(open, high, low, close).map(({ i, ...ohlc })=>{
        const bar = {
            time: b[i].time,
            ...ohlc
        };
        const color = candleColor(barColor, i);
        if (color !== undefined) bar.color = color;
        if (options.force_overlay) bar.forceOverlay = true;
        return bar;
    });
}
const HISTORY_START = 242;
const HISTORY_GROWTH = 1.618034;
const outerWritesCache = new Map();
function outerWritesOf(fn) {
    const src = fn.toString();
    let found = outerWritesCache.get(src);
    if (!found) {
        found = outerWrites(src);
        if (outerWritesCache.size > 500) outerWritesCache.clear();
        outerWritesCache.set(src, found);
    }
    return found;
}
export function eachBar(fn) {
    return runBlock(fn);
}
function runBlock(fn, extra, own = fn) {
    collector();
    const b = bars();
    const lastIndex = intrabarRun ? intrabarRun.lastBarIndex : b.length - 1;
    let out = [];
    const cache = new Map();
    const buffers = new Map();
    const bufferKey = (src)=>incremental.slotOf(src) ?? src;
    let pendingError = null;
    let idx = 0;
    const run = incremental.active;
    const slot = run ? run.block < 0 ? run.blockSlot++ : -1 : -1;
    if (run && slot < 0) incremental.nonIncremental('eachBar() inside eachBar()');
    if (run?.mode === 'record') {
        const written = outerWritesOf(own);
        if (written.length) incremental.nonIncremental(`eachBar() callback changes ${written.join(', ')} outside it (use persist())`);
    }
    let start = 0;
    let checkpoint = null;
    if (run?.mode !== 'resume') out = new Array(b.length).fill(NaN);
    else {
        const prev = run.prev?.blocks[slot];
        if (!prev) incremental.nonIncremental('a new eachBar() block');
        start = run.from;
        out = prev.out;
        out.length = b.length;
        for(let i = start; i < b.length; i++)out[i] = NaN;
        checkpoint = prev.checkpoint;
        if (run.prev.drawingBlock === slot && checkpoint.drawings) restoreDrawingCheckpoint(checkpoint.drawings);
        if (extra) extra.restore(checkpoint.extra);
        for (const [key, state] of checkpoint.buffers)buffers.set(key, {
            ...state
        });
        pendingError = checkpoint.pendingError ? {
            ...checkpoint.pendingError
        } : null;
        for (const [box, value] of checkpoint.boxes){
            const ref = run.boxes[box];
            if (!ref) incremental.nonIncremental('a persist() box of the previous run is missing');
            ref.set(incremental.copyValue(value));
        }
    }
    const takeCheckpoint = ()=>{
        const boxes = new Map();
        run.boxes.forEach((ref, box)=>{
            if (run.next.boxOwner[box] === slot) boxes.set(box, incremental.copyValue(ref.get()));
        });
        const kept = new Map();
        for (const [key, state] of buffers)kept.set(key, {
            ...state
        });
        return {
            boxes,
            buffers: kept,
            pendingError: pendingError ? {
                ...pendingError
            } : null,
            drawings: saveDrawingCheckpoint(),
            extra: extra?.save()
        };
    };
    if (run && b.length - 2 < start && !checkpoint) checkpoint = takeCheckpoint();
    const ctx = {
        get i () {
            return idx;
        },
        get n () {
            if (run && !intrabarRun) incremental.nonIncremental('BarContext.n');
            return lastIndex + 1;
        },
        get time () {
            return b[idx].time;
        },
        get open () {
            return b[idx].open;
        },
        get high () {
            return b[idx].high;
        },
        get low () {
            return b[idx].low;
        },
        get close () {
            return b[idx].close;
        },
        get volume () {
            return b[idx].volume ?? NaN;
        },
        get (src, offset = 0) {
            if (offset < 0) throw new RangeError(`c.get(): the offset cannot be negative (${offset} would read a future bar).`);
            if (!src.fullHistory && offset > 0) {
                const k = Math.floor(offset);
                if (k > MAX_BARS_BACK) throw new Error(historyError(idx, k));
                let buffer = buffers.get(bufferKey(src));
                if (!buffer) buffers.set(bufferKey(src), buffer = {
                    size: HISTORY_START,
                    previous: 0,
                    barMax: 0
                });
                if (k > buffer.barMax) buffer.barMax = k;
            }
            let vals = cache.get(src);
            if (!vals) {
                vals = src.toArray();
                cache.set(src, vals);
            }
            const j = idx - offset;
            return j >= 0 && j < vals.length ? vals[j] ?? NaN : NaN;
        },
        prev (offset = 1) {
            const j = idx - Math.max(1, offset);
            return j >= 0 ? out[j] : NaN;
        }
    };
    const outerBlock = run ? run.block : -1;
    if (run) run.block = slot;
    try {
        for(idx = start; idx < b.length; idx++){
            if (pendingError && pendingError.bar === idx) throw new Error(historyError(idx, pendingError.barsBack));
            currentBar = idx;
            setDrawingBar(idx, idx === lastIndex, lastIndex);
            const r = fn(ctx);
            out[idx] = typeof r === 'number' ? r : typeof r === 'boolean' ? r ? 1 : 0 : NaN;
            for (const buffer of buffers.values()){
                const k = buffer.barMax;
                if (k > buffer.size) {
                    const next1 = k - buffer.previous > 1 ? k : Math.round(buffer.size * HISTORY_GROWTH);
                    if (next1 > MAX_BARS_BACK && !pendingError) pendingError = {
                        bar: idx + 1,
                        barsBack: next1
                    };
                    buffer.size = next1;
                }
                buffer.previous = k;
                buffer.barMax = 0;
            }
            if (run && idx === b.length - 2) checkpoint = takeCheckpoint();
        }
    } finally{
        currentBar = -1;
        setDrawingBar(null);
        if (run) run.block = outerBlock;
    }
    if (run) run.next.blocks[slot] = {
        out,
        checkpoint: checkpoint
    };
    return Series.fromArray(ctxBars, out);
}
let currentBar = -1;
function strategyRun(caller) {
    const run = collector().strategy;
    if (!run) throw new Error(`${caller}: declare the script with strategy() first.`);
    return run;
}
function strategyEngine(caller) {
    const run = strategyRun(caller);
    if (!run.engine) {
        throw new Error(`${caller}: no strategy engine; pass it as executeScript(body, bars, inputs, chart, { strategyEngine }).`);
    }
    return run.engine;
}
function orderEngine(caller) {
    const engine = strategyEngine(caller);
    if (!strategyRun(caller).inLoop) throw new Error(`${caller} must be called inside strategy.eachBar().`);
    return engine;
}
function given(options) {
    const out = {};
    for (const [key, value] of Object.entries(options)){
        if (value === undefined || typeof value === 'number' && Number.isNaN(value)) continue;
        out[key] = value;
    }
    return out;
}
function readEngine(caller) {
    const engine = strategyEngine(caller);
    if (!strategyRun(caller).inLoop) throw new Error(`${caller} must be read inside strategy.eachBar().`);
    return engine;
}
const STRATEGY_CONSTANT_VARIABLES = new Set([
    'initial_capital',
    'account_currency'
]);
function strategyVariable(name) {
    const caller = `strategy.${name}`;
    const engine = STRATEGY_CONSTANT_VARIABLES.has(name) ? strategyEngine(caller) : readEngine(caller);
    const value = engine.get(name);
    if (value === undefined) throw new Error(`strategy.${name} is not provided by the strategy engine.`);
    return value;
}
function riskRule(rule) {
    if (intrabarRun) return;
    const engine = strategyEngine(`strategy.risk.${rule.rule}()`);
    if (!engine.risk) throw new Error(`strategy.risk.${rule.rule}() is not provided by the strategy engine.`);
    engine.risk(rule);
}
function declareStrategy(title, options = {}) {
    const c = collector();
    declare(c, 'strategy');
    c.title = title;
    c.shortTitle = options.shorttitle;
    c.overlay = options.overlay ?? false;
    c.precision = options.precision;
    c.format = options.format;
    setDrawingLimits({
        line: options.max_lines_count,
        label: options.max_labels_count,
        box: options.max_boxes_count,
        polyline: options.max_polylines_count
    });
    const properties = {
        ...STRATEGY_DEFAULTS
    };
    const target = properties;
    for (const key of [
        ...Object.keys(STRATEGY_DEFAULTS),
        'currency'
    ]){
        const value = options[key];
        if (value !== undefined) target[key] = value;
    }
    const factory = scriptOptions.strategyEngine;
    c.strategy = {
        properties,
        engine: factory?.({
            properties,
            bars: ctxBars.bars,
            chart: chartCtx
        }),
        looped: false,
        inLoop: false
    };
}
function strategyEachBar(fn) {
    const run = strategyRun('strategy.eachBar()');
    const engine = strategyEngine('strategy.eachBar()');
    if (run.looped) throw new Error('strategy.eachBar() runs once per script run.');
    run.looped = true;
    const intrabar = intrabarRun;
    if (intrabar) {
        const varipState = varipRun;
        const replayLog = {
            answers: [],
            next: 0
        };
        const replayed = replayEngine(replayLog);
        return runBlock((c)=>{
            const replay = c.i < intrabar.bar;
            if (replay) {
                replayLog.answers = intrabar.recorder.answers[c.i] ?? [];
                replayLog.next = 0;
            }
            run.engine = replay ? replayed : intrabar.engine;
            varipState.mode = replay ? 'replay' : 'live';
            const starts = replay ? intrabar.recorder.varipStarts[c.i] ?? intrabar.recorder.varip : null;
            varipState.scratch = starts ? starts.length ? [
                ...starts
            ] : NO_VARIP : null;
            run.inLoop = true;
            try {
                return fn(c);
            } finally{
                run.inLoop = false;
                run.engine = intrabar.engine;
                varipState.mode = 'live';
                varipState.scratch = null;
            }
        }, undefined, fn);
    }
    const recorder = scriptOptions.recorder;
    if (incremental.active) {
        if (recorder) incremental.nonIncremental('a strategy with intrabar runs (recorder)');
        if (!engine.save || !engine.restore) incremental.nonIncremental('a strategy engine without save() / restore()');
    }
    const extra = engine.save && engine.restore ? {
        save: ()=>engine.save(),
        restore: (s)=>engine.restore(s)
    } : undefined;
    return runBlock((c)=>{
        engine.processBar(c.i);
        if (recorder) {
            recorder.varipStarts[c.i] = [
                ...recorder.varip
            ];
            run.engine = recordingEngine(engine, recorder.answers[c.i] = []);
        }
        run.inLoop = true;
        try {
            return fn(c);
        } finally{
            run.inLoop = false;
            run.engine = engine;
            engine.processClose(c.i);
        }
    }, extra, fn);
}
function recordingEngine(engine, log) {
    const keep = (v1)=>{
        log.push(v1);
        return v1;
    };
    return {
        ...forward(engine),
        get: (name)=>keep(engine.get(name)),
        openTrade: (index)=>keep(engine.openTrade(index)),
        closedTrade: (index)=>keep(engine.closedTrade(index)),
        defaultEntryQty: engine.defaultEntryQty ? (price)=>keep(engine.defaultEntryQty(price)) : undefined
    };
}
function replayEngine(log) {
    const next1 = ()=>log.answers[log.next++];
    const none = ()=>{};
    return {
        processBar: none,
        processClose: none,
        entry: none,
        order: none,
        exit: none,
        close: none,
        close_all: none,
        cancel: none,
        cancel_all: none,
        risk: none,
        get: ()=>next1(),
        openTrade: ()=>next1(),
        closedTrade: ()=>next1(),
        defaultEntryQty: ()=>next1()
    };
}
function forward(engine) {
    return {
        processBar: (bar)=>engine.processBar(bar),
        processClose: (bar)=>engine.processClose(bar),
        entry: (id, direction, options)=>engine.entry(id, direction, options),
        order: (id, direction, options)=>engine.order(id, direction, options),
        exit: (id, options)=>engine.exit(id, options),
        close: (id, options)=>engine.close(id, options),
        close_all: (options)=>engine.close_all(options),
        cancel: (id)=>engine.cancel(id),
        cancel_all: ()=>engine.cancel_all(),
        risk: engine.risk ? (rule)=>engine.risk(rule) : undefined,
        get: (name)=>engine.get(name),
        openTrade: (index)=>engine.openTrade(index),
        closedTrade: (index)=>engine.closedTrade(index),
        defaultEntryQty: engine.defaultEntryQty ? (price)=>engine.defaultEntryQty(price) : undefined
    };
}
const strategyMembers = {
    ...STRATEGY_CONSTANTS,
    eachBar: strategyEachBar,
    entry (id, direction, options = {}) {
        orderEngine('strategy.entry()').entry(id, direction, given(options));
    },
    order (id, direction, options = {}) {
        orderEngine('strategy.order()').order(id, direction, given(options));
    },
    exit (id, options = {}) {
        orderEngine('strategy.exit()').exit(id, given(options));
    },
    close (id, options = {}) {
        orderEngine('strategy.close()').close(id, given(options));
    },
    close_all (options = {}) {
        orderEngine('strategy.close_all()').close_all(given(options));
    },
    cancel (id) {
        orderEngine('strategy.cancel()').cancel(id);
    },
    cancel_all () {
        orderEngine('strategy.cancel_all()').cancel_all();
    },
    opentrade (index) {
        return readEngine('strategy.opentrade()').openTrade(index);
    },
    closedtrade (index) {
        return readEngine('strategy.closedtrade()').closedTrade(index);
    },
    default_entry_qty (fill_price) {
        const engine = readEngine('strategy.default_entry_qty()');
        if (!engine.defaultEntryQty) throw new Error('strategy.default_entry_qty() is not provided by the strategy engine.');
        return engine.defaultEntryQty(fill_price);
    },
    risk: {
        allow_entry_in: (direction)=>riskRule({
                rule: 'allow_entry_in',
                direction
            }),
        max_cons_loss_days: (count, alert_message)=>riskRule(given({
                rule: 'max_cons_loss_days',
                count,
                alert_message
            })),
        max_drawdown: (value, type, alert_message)=>riskRule(given({
                rule: 'max_drawdown',
                value,
                type,
                alert_message
            })),
        max_intraday_filled_orders: (count, alert_message)=>riskRule(given({
                rule: 'max_intraday_filled_orders',
                count,
                alert_message
            })),
        max_intraday_loss: (value, type, alert_message)=>riskRule(given({
                rule: 'max_intraday_loss',
                value,
                type,
                alert_message
            })),
        max_position_size: (contracts)=>riskRule({
                rule: 'max_position_size',
                contracts
            })
    }
};
const variableGetters = {};
for (const name of [
    ...STRATEGY_NUMBER_VARIABLES,
    ...STRATEGY_TEXT_VARIABLES
]){
    variableGetters[name] = {
        get: ()=>strategyVariable(name),
        enumerable: true
    };
}
export const strategy = Object.defineProperties(Object.assign((title, options)=>declareStrategy(title, options), strategyMembers), variableGetters);
const SYMBOL_INFO_KEYS = [
    'timezone',
    'session',
    'regularSession',
    'mintick',
    'minmove',
    'pricescale',
    'pointvalue',
    'mincontract',
    'symbolType',
    'currency',
    'basecurrency',
    'root',
    'description',
    'prefix',
    'ticker',
    'country',
    'currentContract',
    'expirationDate',
    'sector',
    'industry',
    'isin',
    'volumetype',
    'employees',
    'shareholders',
    'sharesOutstandingTotal',
    'sharesOutstandingFloat',
    'recommendations',
    'targetPrice'
];
export class MissingSymbolDataError extends Error {
    requests;
    constructor(requests){
        const bars = requests.filter((r)=>!r.events);
        const events = requests.filter((r)=>r.events);
        super([
            bars.length ? `request.security needs the bars of ${bars.map((r)=>`${r.symbol} (${r.timeframe})`).join(', ')}: pass them with ChartContext.bars.` : '',
            events.length ? `The script needs the events of ${events.map((r)=>r.symbol).join(', ')}: pass them with ChartContext.events.` : ''
        ].filter(Boolean).join(' ')), this.requests = requests;
        this.name = 'MissingSymbolDataError';
    }
}
let missingSymbols = [];
let chartCtx = {};
function chartTimeframe() {
    collector();
    if (!chartCtx.timeframe) {
        throw new Error('The chart timeframe is not known: pass it as executeScript(body, bars, inputs, { timeframe }).');
    }
    return timeframeCore.info(chartCtx.timeframe);
}
function exchangeTimezone() {
    collector();
    if (!chartCtx.timezone) {
        throw new Error('The exchange time zone is not known: pass it as executeScript(body, bars, inputs, { timezone }).');
    }
    return chartCtx.timezone;
}
export const timeframe = {
    ...timeframeCore,
    get period () {
        return chartTimeframe().period;
    },
    get main_period () {
        return chartTimeframe().period;
    },
    get multiplier () {
        return chartTimeframe().multiplier;
    },
    get isintraday () {
        return chartTimeframe().isintraday;
    },
    get isdaily () {
        return chartTimeframe().isdaily;
    },
    get isweekly () {
        return chartTimeframe().isweekly;
    },
    get ismonthly () {
        return chartTimeframe().ismonthly;
    },
    get isminutes () {
        return chartTimeframe().isminutes;
    },
    get isseconds () {
        return chartTimeframe().isseconds;
    },
    get isticks () {
        return chartTimeframe().isticks;
    },
    get isdwm () {
        return chartTimeframe().isdwm;
    },
    change (tf) {
        return changeOf(tf || chartTimeframe().period);
    },
    in_seconds (tf) {
        return timeframeCore.in_seconds(tf === undefined || tf === '' ? chartTimeframe().period : tf);
    }
};
function symbolProperty(key) {
    collector();
    const value = chartCtx[key];
    if (value === undefined) {
        if (key === 'mintick' && chartCtx.minmove !== undefined && chartCtx.pricescale !== undefined) {
            return chartCtx.minmove / chartCtx.pricescale;
        }
        throw new Error(`syminfo.${key} is not known: pass it as executeScript(body, bars, inputs, { ${key} }).`);
    }
    return value;
}
function chartText(key, name) {
    collector();
    const value = chartCtx[key];
    if (value === undefined) {
        throw new Error(`${name} is not known: pass it as executeScript(body, bars, inputs, { ${key} }).`);
    }
    return value ?? '';
}
function symbolNumber(key, name) {
    collector();
    const value = chartCtx[key];
    if (value === undefined) {
        throw new Error(`${name} is not known: pass it as executeScript(body, bars, inputs, { ${key} }).`);
    }
    return value ?? NaN;
}
function analystNumber(key, field, name) {
    collector();
    const group = chartCtx[key];
    if (group === undefined) {
        throw new Error(`${name} is not known: pass it as executeScript(body, bars, inputs, { ${key} }).`);
    }
    return group === null ? NaN : group[field] ?? NaN;
}
function chartTickerid() {
    collector();
    if (!chartCtx.tickerid) {
        throw new Error('The chart symbol is not known: pass it as executeScript(body, bars, inputs, { tickerid }).');
    }
    return chartCtx.tickerid;
}
function splitTickerid(tickerid) {
    const at = tickerid.indexOf(':');
    return at < 0 ? [
        '',
        tickerid
    ] : [
        tickerid.slice(0, at),
        tickerid.slice(at + 1)
    ];
}
const CONTRACT_SUFFIX = /^(.+?)[FGHJKMNQUVXZ](\d{4}|\d{2})$/;
function tickerRoot(ticker, symbolType) {
    const continuous = /^(.+?)\d+!$/.exec(ticker);
    if (continuous) return continuous[1];
    const contract = symbolType === 'futures' ? CONTRACT_SUFFIX.exec(ticker) : null;
    return contract ? contract[1] : ticker;
}
function visibleBarTime(value, index) {
    collector().usesVisibleRange = true;
    if (value !== undefined) return value;
    const bar = ctxBars.bars[index];
    return bar ? barTime(bar) : NaN;
}
function chartTypeIs(type) {
    collector();
    return (chartCtx.chartType ?? 'standard') === type;
}
function symbolScale() {
    collector();
    const { minmove, pricescale } = chartCtx;
    if (minmove !== undefined && pricescale !== undefined) return [
        minmove,
        pricescale
    ];
    const [move, scale] = tickScale(symbolProperty('mintick'), pricescale);
    return [
        minmove ?? move,
        scale
    ];
}
export const syminfo = {
    get mintick () {
        return symbolProperty('mintick');
    },
    get minmove () {
        return symbolScale()[0];
    },
    get pricescale () {
        return symbolScale()[1];
    },
    get pointvalue () {
        return symbolProperty('pointvalue');
    },
    get mincontract () {
        return symbolProperty('mincontract');
    },
    get timezone () {
        return exchangeTimezone();
    },
    get tickerid () {
        return chartTickerid();
    },
    get main_tickerid () {
        const id = chartTickerid();
        return chartCtx.mainTickerid ?? id;
    },
    get ticker () {
        const id = chartTickerid();
        return chartCtx.ticker ?? splitTickerid(id)[1];
    },
    get prefix () {
        const id = chartTickerid();
        return chartCtx.prefix === undefined ? splitTickerid(id)[0] : chartCtx.prefix ?? '';
    },
    get session () {
        collector();
        return chartCtx.sessionType ?? 'regular';
    },
    get type () {
        return chartText('symbolType', 'syminfo.type');
    },
    get currency () {
        return chartText('currency', 'syminfo.currency');
    },
    get basecurrency () {
        return chartText('basecurrency', 'syminfo.basecurrency');
    },
    get root () {
        if (chartCtx.root !== undefined) return chartText('root', 'syminfo.root');
        return tickerRoot(syminfo.ticker, chartCtx.symbolType);
    },
    get description () {
        return chartText('description', 'syminfo.description');
    },
    get country () {
        return chartText('country', 'syminfo.country');
    },
    get current_contract () {
        return chartText('currentContract', 'syminfo.current_contract');
    },
    get expiration_date () {
        return symbolNumber('expirationDate', 'syminfo.expiration_date');
    },
    get sector () {
        return chartText('sector', 'syminfo.sector');
    },
    get industry () {
        return chartText('industry', 'syminfo.industry');
    },
    get isin () {
        return chartText('isin', 'syminfo.isin');
    },
    get volumetype () {
        return chartText('volumetype', 'syminfo.volumetype');
    },
    get employees () {
        return symbolNumber('employees', 'syminfo.employees');
    },
    get shareholders () {
        return symbolNumber('shareholders', 'syminfo.shareholders');
    },
    get shares_outstanding_total () {
        return symbolNumber('sharesOutstandingTotal', 'syminfo.shares_outstanding_total');
    },
    get shares_outstanding_float () {
        return symbolNumber('sharesOutstandingFloat', 'syminfo.shares_outstanding_float');
    },
    get recommendations_buy () {
        return analystNumber('recommendations', 'buy', 'syminfo.recommendations_buy');
    },
    get recommendations_buy_strong () {
        return analystNumber('recommendations', 'buy_strong', 'syminfo.recommendations_buy_strong');
    },
    get recommendations_hold () {
        return analystNumber('recommendations', 'hold', 'syminfo.recommendations_hold');
    },
    get recommendations_sell () {
        return analystNumber('recommendations', 'sell', 'syminfo.recommendations_sell');
    },
    get recommendations_sell_strong () {
        return analystNumber('recommendations', 'sell_strong', 'syminfo.recommendations_sell_strong');
    },
    get recommendations_total () {
        return analystNumber('recommendations', 'total', 'syminfo.recommendations_total');
    },
    get recommendations_date () {
        return analystNumber('recommendations', 'date', 'syminfo.recommendations_date');
    },
    get target_price_average () {
        return analystNumber('targetPrice', 'average', 'syminfo.target_price_average');
    },
    get target_price_high () {
        return analystNumber('targetPrice', 'high', 'syminfo.target_price_high');
    },
    get target_price_low () {
        return analystNumber('targetPrice', 'low', 'syminfo.target_price_low');
    },
    get target_price_median () {
        return analystNumber('targetPrice', 'median', 'syminfo.target_price_median');
    },
    get target_price_estimates () {
        return analystNumber('targetPrice', 'estimates', 'syminfo.target_price_estimates');
    },
    get target_price_date () {
        return analystNumber('targetPrice', 'date', 'syminfo.target_price_date');
    }
};
function calendar(fn) {
    return (time, timezone)=>{
        const tz = timezone ?? exchangeTimezone();
        return time instanceof Series ? Series.fromArray(ctxBars, time.toArray().map((t)=>fn(t, tz))) : fn(time, tz);
    };
}
export const year = calendar(timeCore.year);
export const month = calendar(timeCore.month);
export const weekofyear = calendar(timeCore.weekofyear);
export const dayofmonth = calendar(timeCore.dayofmonth);
export const dayofweek = Object.assign(calendar(timeCore.dayofweek), pineConstants.daysOfWeek);
export const hour = calendar(timeCore.hour);
export const minute = calendar(timeCore.minute);
export const second = calendar(timeCore.second);
export function timestamp(first, ...rest) {
    if (typeof first === 'number') {
        const [m, d, h, mi, s] = rest;
        return timeCore.timestamp(exchangeTimezone(), first, m, d, h, mi, s);
    }
    if (rest.length === 0) return timeCore.timestamp(first);
    const [y, m, d, h, mi, s] = rest;
    return timeCore.timestamp(first, y, m, d, h, mi, s);
}
export function inSession(time, session, timezone) {
    return timeCore.inSession(time, session, timezone ?? exchangeTimezone());
}
export const str = strictNamespace('str', {
    ...strCore,
    tostring: (value, format, mintick, pricescale)=>format === 'mintick' && mintick === undefined ? strCore.tostring(value, format, syminfo.mintick, pricescale ?? syminfo.pricescale) : strCore.tostring(value, format, mintick, pricescale),
    format_time (time, format = "yyyy-MM-dd'T'HH:mm:ssZ", timezone) {
        return strCore.format_time(time, format, timezone ?? exchangeTimezone());
    },
    format (pattern, ...args) {
        return formatMessage(pattern, args, exchangeTimezone);
    }
});
function barTime(bar) {
    return bar.time * (chartCtx.timeUnit === 'ms' ? 1 : 1000);
}
const toSpec = (s)=>typeof s === 'string' ? {
        session: s
    } : s;
let sessionCache = null;
function sessionBars() {
    const tz = exchangeTimezone();
    const tf = chartTimeframe().period;
    if (!chartCtx.session) {
        throw new Error('The session is not known: pass it as executeScript(body, bars, inputs, { session }).');
    }
    if (sessionCache?.ctx !== chartCtx) {
        const loaded = toSpec(chartCtx.session);
        const regular = chartCtx.regularSession ? toSpec(chartCtx.regularSession) : loaded;
        sessionCache = {
            ctx: chartCtx,
            bars: new SessionBars(new TradingCalendar(tz, loaded), tf),
            regular: new SessionBars(new TradingCalendar(tz, {
                holidays: loaded.holidays,
                ...regular
            }), tf)
        };
    }
    return sessionCache;
}
function perBar(fn) {
    const times = ctxBars.bars.map(barTime);
    return Series.fromArray(ctxBars, times.map((t, i)=>fn(t, i, times)));
}
function callableSeries(series, fn) {
    Object.setPrototypeOf(fn, Series.prototype);
    Object.assign(fn, series);
    return fn;
}
function chartSessionPeriods(timeframeString, session, timezone) {
    const { bars } = sessionBars();
    return sessionPeriods(bars, {
        ...chartCtx,
        timezone: exchangeTimezone()
    }, timeframeString, session, timezone);
}
function timeFunction(tf, session, timezone) {
    collector();
    const { open } = chartSessionPeriods(tf || chartTimeframe().period, session, timezone);
    return perBar((t)=>open(t));
}
function timeCloseFunction(tf, session, timezone) {
    collector();
    const { close } = chartSessionPeriods(tf || chartTimeframe().period, session, timezone);
    return perBar((t)=>close(t));
}
let runNow = NaN;
export const timenow = new Series(ctxBars, ()=>{
    incremental.nonIncremental('timenow');
    return runNow;
});
export const time = callableSeries(new Series(ctxBars, (b)=>barTime(b)), timeFunction);
export const time_close = callableSeries(new Series(ctxBars, (_b, i)=>sessionBars().bars.closeOf(barTime(ctxBars.bars[i]), chartTimeframe().period)), timeCloseFunction);
export const time_tradingday = new Series(ctxBars, (b)=>sessionBars().bars.tradingDayTime(barTime(b)));
function changeOf(tf, firstBar = false) {
    const { bars } = sessionBars();
    const changed = (a, b)=>!Number.isNaN(a) && !Number.isNaN(b) && a !== b;
    return perBar((t, i, times)=>(i > 0 ? changed(bars.timeOf(t, tf), bars.timeOf(times[i - 1], tf)) : firstBar) ? 1 : 0);
}
function vwapAnchor() {
    if (chartTimeframe().isdwm) return barFlag(()=>true);
    const { bars } = sessionBars();
    let last = NaN;
    let previous = NaN;
    return perBar((t, i)=>{
        const day = bars.timeOf(t, '1D');
        const isNew = i === 0 || (Number.isNaN(day) ? Number.isNaN(previous) : day !== last);
        if (!Number.isNaN(day)) last = day;
        previous = day;
        return isNew ? 1 : 0;
    });
}
function flag(key) {
    const { bars, regular } = sessionBars();
    const values = sessionFlags(ctxBars.bars.map(barTime), bars, regular)[key];
    return Series.fromArray(ctxBars, values.map((v1)=>v1 ? 1 : 0));
}
function barFlag(test) {
    const n = ctxBars.bars.length;
    return Series.fromArray(ctxBars, Array.from({
        length: n
    }, (_, i)=>test(i, n) ? 1 : 0));
}
const FLAG_TAIL = 3;
const flagValues = new Map();
function namedFlag(name, test) {
    if (!intrabarRun) return barFlag(test);
    const n = ctxBars.bars.length;
    let values = flagValues.get(name);
    if (!values || values.length > n) {
        values = Array.from({
            length: n
        }, (_, i)=>test(i, n) ? 1 : 0);
        flagValues.set(name, values);
    } else {
        const from = Math.max(0, Math.min(values.length, n) - FLAG_TAIL);
        values.length = n;
        for(let i = from; i < n; i++)values[i] = test(i, n) ? 1 : 0;
    }
    return Series.fromArray(ctxBars, values);
}
const chartBarCount = (n)=>intrabarRun ? intrabarRun.lastBarIndex + 1 : n;
const lastRealtime = (i, n)=>i === n - 1 && chartCtx.realtime === true;
export const barstate = {
    get isfirst () {
        return namedFlag('isfirst', (i)=>i === 0);
    },
    get islast () {
        return namedFlag('islast', (i, n)=>i === chartBarCount(n) - 1);
    },
    get isconfirmed () {
        return namedFlag('isconfirmed', (i, n)=>i < n - 1 || chartCtx.lastBarConfirmed === true);
    },
    get isrealtime () {
        return namedFlag('isrealtime', lastRealtime);
    },
    get ishistory () {
        return namedFlag('ishistory', (i, n)=>!lastRealtime(i, n));
    },
    get isnew () {
        return namedFlag('isnew', (i, n)=>!lastRealtime(i, n) || chartCtx.lastBarNew !== false);
    },
    get islastconfirmedhistory () {
        return namedFlag('islastconfirmedhistory', (i, n)=>{
            if (!intrabarRun) incremental.nonIncremental('barstate.islastconfirmedhistory');
            const lastConfirmed = chartCtx.lastBarConfirmed === true && chartCtx.realtime !== true;
            const count = chartBarCount(n);
            return i === (lastConfirmed ? count - 1 : count - 2);
        });
    }
};
export const session = {
    regular: 'regular',
    extended: 'extended',
    get isfirstbar () {
        return flag('isfirstbar');
    },
    get islastbar () {
        return flag('islastbar');
    },
    get ismarket () {
        return flag('ismarket');
    },
    get ispremarket () {
        return flag('ispremarket');
    },
    get ispostmarket () {
        return flag('ispostmarket');
    },
    get isfirstbar_regular () {
        return flag('isfirstbar_regular');
    },
    get islastbar_regular () {
        return flag('islastbar_regular');
    }
};
export const barmerge = {
    gaps_on: 'gaps_on',
    gaps_off: 'gaps_off',
    lookahead_on: 'lookahead_on',
    lookahead_off: 'lookahead_off'
};
const HEIKIN_ASHI = 'heikinashi:';
export const ticker = {
    heikinashi (symbol) {
        return HEIKIN_ASHI + symbol;
    },
    standard (symbol) {
        return symbol.startsWith(HEIKIN_ASHI) ? symbol.slice(HEIKIN_ASHI.length) : symbol;
    }
};
function valuesOf(value, length) {
    if (!(value instanceof Series)) return new Array(length).fill(Number(value));
    if (value.bars !== ctxBars.bars) {
        throw new Error('request.security(): the expression returned a series computed on the chart bars. ' + 'Compute the series inside the expression, e.g. () => ta.ema(close, 10).');
    }
    return value.toArray().slice();
}
function security(symbol, timeframe, expression, gaps = barmerge.gaps_off, lookahead = barmerge.lookahead_off, ignore_invalid_symbol = false) {
    collector();
    incremental.nonIncremental('request.security');
    const heikin = symbol.startsWith(HEIKIN_ASHI);
    const base = heikin ? symbol.slice(HEIKIN_ASHI.length) : symbol;
    const chart = chartTimeframe();
    const tf = timeframeCore.info(timeframe || chart.period).period;
    if (base !== '' && base !== chartCtx.tickerid) {
        return externalSecurity(base, heikin, tf, expression, gaps, lookahead, ignore_invalid_symbol, false);
    }
    const ticks = timeframeCore.info(tf).isticks && tf !== chart.period;
    if (ticks || timeframeCore.in_seconds(tf) < timeframeCore.in_seconds(chart.period)) {
        return externalSecurity(chartCtx.tickerid ?? '', heikin, tf, expression, gaps, lookahead, ignore_invalid_symbol, true);
    }
    const chartBars = ctxBars.bars;
    const times = chartBars.map(barTime);
    let htf;
    let group;
    let latest;
    if (tf === chart.period) {
        htf = chartBars;
        group = chartBars.map((_, i)=>i);
        latest = group;
    } else {
        const { bars: loaded, regular } = sessionBars();
        const calendar = timeframeCore.info(tf).isdwm ? regular : loaded;
        const starts = times.map((t)=>calendar.timeOf(t, tf));
        const dayPeriods = times.map((t, i)=>{
            const at = loaded.locateBar(t);
            const periods = at ? calendar.calendar.periods(at.date) : [];
            return periods.length ? calendar.timeOf(periods[0][0], tf) : starts[i];
        });
        const tfInfo = timeframeCore.info(tf);
        strayPeriods(starts, dayPeriods, times, loaded, tfInfo.isdwm ? null : timeframeCore.in_seconds(tf) * 1000);
        const reaches = times.map((t)=>loaded.closeOf(t, chart.period) >= calendar.periodEnd(t, tf));
        ({ group, latest } = periodsOf(starts, dayPeriods, reaches));
        const unit = chartCtx.timeUnit === 'ms' ? 1 : 1000;
        const after = afterCompletion(group, latest);
        const kept = (_, i)=>!after[i];
        htf = resample(chartBars.filter(kept), starts.map((s)=>s / unit).filter(kept)).bars;
    }
    if (heikin) htf = heikinAshi(htf);
    const savedCtx = chartCtx;
    let result;
    let values;
    ctxBars.setAll(htf);
    chartCtx = {
        ...chartCtx,
        timeframe: tf
    };
    try {
        result = expression();
        const parts = Array.isArray(result) ? result : [
            result
        ];
        values = parts.map((p)=>valuesOf(p, htf.length));
    } finally{
        ctxBars.setAll(chartBars);
        chartCtx = savedCtx;
    }
    const mapped = values.map((v1)=>Series.fromArray(ctxBars, mapToChart(v1, group, latest, lookahead === barmerge.lookahead_on, gaps === barmerge.gaps_on)));
    return Array.isArray(result) ? mapped : mapped[0];
}
function runExternal(symbol, heikin, tf, expression, ignoreInvalid, own) {
    let bars = chartCtx.bars?.(symbol, tf);
    if (bars === undefined && !missingSymbols.some((r)=>r.symbol === symbol && r.timeframe === tf)) {
        missingSymbols.push({
            symbol,
            timeframe: tf
        });
    }
    if (bars !== undefined && bars.length === 0 && !ignoreInvalid) throw new Error(`Invalid symbol: ${symbol}`);
    bars ??= [];
    if (heikin) bars = heikinAshi(bars);
    const given = chartCtx.symbolInfo?.(symbol);
    const info = own ? {
        ...chartCtx,
        ...given
    } : given ?? {};
    const chartBars = ctxBars.bars;
    const savedCtx = chartCtx;
    let result;
    let values;
    ctxBars.setAll(bars);
    const seen = {
        ...chartCtx,
        tickerid: symbol,
        timeframe: tf,
        mainTickerid: chartCtx.mainTickerid ?? chartCtx.tickerid
    };
    for (const key of SYMBOL_INFO_KEYS)seen[key] = info[key];
    chartCtx = seen;
    try {
        result = expression();
        const parts = Array.isArray(result) ? result : [
            result
        ];
        values = parts.map((p)=>valuesOf(p, bars.length));
    } finally{
        ctxBars.setAll(chartBars);
        chartCtx = savedCtx;
    }
    return {
        bars,
        info,
        result,
        values
    };
}
function mergeChart() {
    return {
        timeframe: chartTimeframe().period,
        timezone: chartCtx.timezone,
        session: chartCtx.session,
        timeUnit: chartCtx.timeUnit,
        lastBarConfirmed: chartCtx.realtime !== true
    };
}
function externalSecurity(symbol, heikin, tf, expression, gaps, lookahead, ignoreInvalid, own) {
    const { bars, info, result, values } = runExternal(symbol, heikin, tf, expression, ignoreInvalid, own);
    const index = securityOther(ctxBars.bars, bars, tf, mergeChart(), {
        gaps: gaps === barmerge.gaps_on,
        lookahead: lookahead === barmerge.lookahead_on,
        other: info
    });
    const mapped = values.map((v1)=>Series.fromArray(ctxBars, index.map((j)=>j < 0 ? NaN : v1[j] ?? NaN)));
    return Array.isArray(result) ? mapped : mapped[0];
}
function security_lower_tf(symbol, timeframe, expression, ignore_invalid_symbol = false) {
    collector();
    incremental.nonIncremental('request.security_lower_tf');
    const heikin = symbol.startsWith(HEIKIN_ASHI);
    const base = heikin ? symbol.slice(HEIKIN_ASHI.length) : symbol;
    const chart = chartTimeframe();
    const tf = timeframeCore.info(timeframe || chart.period).period;
    if (timeframeCore.in_seconds(tf) > timeframeCore.in_seconds(chart.period)) {
        throw new Error(`request.security_lower_tf: timeframe "${tf}" is higher than the chart timeframe "${chart.period}".`);
    }
    const own = base === '' || base === chartCtx.tickerid;
    const ticker = own ? chartCtx.tickerid ?? '' : base;
    const { bars, info, result, values } = runExternal(ticker, heikin, tf, expression, ignore_invalid_symbol, own);
    const ranges = securityLowerTf(ctxBars.bars, bars, tf, mergeChart(), {
        other: info
    });
    const mapped = values.map((v1)=>ranges.map(([from, to])=>v1.slice(from, to)));
    return Array.isArray(result) ? mapped : mapped[0];
}
function seed(source, symbol, expression, ignore_invalid_symbol = false) {
    const ticker = chartCtx.seedSymbol?.(source, symbol) ?? `${source.toUpperCase()}:${symbol.toUpperCase()}`;
    return security(ticker, '', expression, barmerge.gaps_off, barmerge.lookahead_off, ignore_invalid_symbol);
}
const SECURITY_PARAMETERS = [
    'symbol',
    'timeframe',
    'expression',
    'gaps',
    'lookahead',
    'ignore_invalid_symbol',
    'currency',
    'calc_bars_count'
];
const SECURITY_LOWER_TF_PARAMETERS = [
    'symbol',
    'timeframe',
    'expression',
    'ignore_invalid_symbol',
    'currency',
    'ignore_invalid_timeframe',
    'calc_bars_count'
];
const SEED_PARAMETERS = [
    'source',
    'symbol',
    'expression',
    'ignore_invalid_symbol',
    'calc_bars_count'
];
function unsupportedSecurityArgs(name, currency, calcBarsCount) {
    if (currency !== undefined && currency !== '' && currency !== 'NONE') {
        throw new Error(`${name}(): the currency argument (conversion of the values) is not supported.`);
    }
    if (calcBarsCount !== undefined) throw new Error(`${name}(): the calc_bars_count argument is not supported.`);
}
function securityCall(...args) {
    const a = namedArguments('request.security', SECURITY_PARAMETERS, args);
    unsupportedSecurityArgs('request.security', a[6], a[7]);
    return security(a[0], a[1], a[2], a[3], a[4], a[5]);
}
function securityLowerTfCall(...args) {
    const a = namedArguments('request.security_lower_tf', SECURITY_LOWER_TF_PARAMETERS, args);
    unsupportedSecurityArgs('request.security_lower_tf', a[4], a[6]);
    if (a[5] !== undefined && a[5] !== false) throw new Error('request.security_lower_tf(): the ignore_invalid_timeframe argument is not supported.');
    return security_lower_tf(a[0], a[1], a[2], a[3]);
}
function seedCall(...args) {
    const a = namedArguments('request.seed', SEED_PARAMETERS, args);
    unsupportedSecurityArgs('request.seed', undefined, a[4]);
    return seed(a[0], a[1], a[2], a[3]);
}
function symbolEvents(ticker) {
    collector();
    const symbol = ticker === '' ? chartTickerid() : ticker;
    const events = chartCtx.events?.(symbol);
    if (events === undefined) {
        if (!missingSymbols.some((r)=>r.events && r.symbol === symbol)) missingSymbols.push({
            symbol,
            timeframe: '',
            events: true
        });
        return {};
    }
    return events;
}
function eventField(list, field, name, ticker) {
    if (list.length && list.every((e)=>e[field] === undefined)) {
        throw new Error(`${name}: the ${String(field)} values of ${ticker || 'the chart symbol'} are not known.`);
    }
    return list.map((e)=>{
        const v1 = e[field];
        return typeof v1 === 'number' ? v1 : NaN;
    });
}
function eventSeries(times, values, gaps, lookahead) {
    incremental.nonIncremental('request.dividends / splits / earnings');
    const opens = ctxBars.bars.map(barTime);
    const tf = chartTimeframe().period;
    const span = timeframeCore.info(tf).isticks ? 0 : timeframeCore.in_seconds(tf) * 1000;
    const { bars } = sessionBars();
    const closes = opens.map((t, i)=>{
        const c = bars.closeOf(t, tf);
        return Number.isFinite(c) ? c : opens[i + 1] ?? t + span;
    });
    const order = times.map((_, i)=>i).sort((a, b)=>times[a] - times[b]);
    const events = order.map((i)=>({
            time: times[i],
            value: values[i]
        }));
    return Series.fromArray(ctxBars, eventsOnBars(opens, closes, tf, events, {
        gaps: gaps === barmerge.gaps_on,
        lookahead: lookahead === barmerge.lookahead_on
    }));
}
export const dividends = {
    net: 'net',
    gross: 'gross',
    get future_amount () {
        return nextDividend()?.net ?? NaN;
    },
    get future_ex_date () {
        return nextDividend()?.time ?? NaN;
    },
    get future_pay_date () {
        return nextDividend()?.payDate ?? NaN;
    }
};
export const splits = {
    numerator: 'numerator',
    denominator: 'denominator'
};
export const earnings = {
    actual: 'actual',
    estimate: 'estimate',
    standardized: 'standardized',
    get future_eps () {
        return nextEarnings()?.estimate ?? NaN;
    },
    get future_revenue () {
        return nextEarnings()?.revenueEstimate ?? NaN;
    },
    get future_time () {
        return nextEarnings()?.time ?? NaN;
    },
    get future_period_end_time () {
        return nextEarnings()?.periodEnd ?? NaN;
    }
};
function nextEvent(kind) {
    const events = symbolEvents('');
    if (!Object.keys(events).length) return undefined;
    if (!events.future?.[kind]) throw new Error(`${kind}.future_*: the announced ${kind} of ${chartTickerid()} are not known.`);
    return events[kind]?.find((e)=>e.time > runNow);
}
const nextDividend = ()=>nextEvent('dividends');
const nextEarnings = ()=>nextEvent('earnings');
const DIVIDENDS_PARAMETERS = [
    'ticker',
    'field',
    'gaps',
    'lookahead',
    'ignore_invalid_symbol',
    'currency'
];
const SPLITS_PARAMETERS = [
    'ticker',
    'field',
    'gaps',
    'lookahead',
    'ignore_invalid_symbol'
];
function dividendsCall(...args) {
    const a = namedArguments('request.dividends', DIVIDENDS_PARAMETERS, args);
    unsupportedSecurityArgs('request.dividends', a[5], undefined);
    const ticker = a[0] ?? '';
    const field = a[1] ?? dividends.net;
    if (field !== dividends.net && field !== dividends.gross) throw new Error(`request.dividends(): unknown field "${field}": dividends.net or dividends.gross.`);
    const list = symbolEvents(ticker).dividends ?? [];
    const values = field === dividends.gross ? list.map((d)=>d.gross ?? d.net) : eventField(list, 'net', 'request.dividends', ticker);
    return eventSeries(list.map((d)=>d.time), values, a[2], a[3]);
}
function splitsCall(...args) {
    const a = namedArguments('request.splits', SPLITS_PARAMETERS, args);
    const ticker = a[0] ?? '';
    const field = a[1];
    if (field !== splits.numerator && field !== splits.denominator) {
        throw new Error('request.splits(): the field is splits.numerator or splits.denominator.');
    }
    const list = symbolEvents(ticker).splits ?? [];
    return eventSeries(list.map((s)=>s.time), eventField(list, field, 'request.splits', ticker), a[2], a[3]);
}
function earningsCall(...args) {
    const a = namedArguments('request.earnings', DIVIDENDS_PARAMETERS, args);
    unsupportedSecurityArgs('request.earnings', a[5], undefined);
    const ticker = a[0] ?? '';
    const field = a[1] ?? earnings.actual;
    if (field !== earnings.actual && field !== earnings.estimate && field !== earnings.standardized) {
        throw new Error(`request.earnings(): unknown field "${field}": earnings.actual, earnings.estimate or earnings.standardized.`);
    }
    const list = (symbolEvents(ticker).earnings ?? []).filter((e)=>e.time <= runNow);
    return eventSeries(list.map((e)=>e.time), eventField(list, field, 'request.earnings', ticker), a[2], a[3]);
}
export const request = strictNamespace('request', {
    security: securityCall,
    security_lower_tf: securityLowerTfCall,
    seed: seedCall,
    dividends: dividendsCall,
    splits: splitsCall,
    earnings: earningsCall
});
const loopBar = ()=>currentBar;
function drawings(name, members, all) {
    const out = drawingNamespace(name, members, loopBar);
    return Object.defineProperty(out, 'all', {
        get: all,
        enumerable: true
    });
}
const lineNs = drawings('line', {
    ...lineCore,
    ...pineConstants.lineStyles
}, ()=>lineCore.all());
export const line = lineNs;
const labelNs = drawings('label', {
    ...labelCore,
    ...pineConstants.labelStyles
}, ()=>labelCore.all());
export const label = labelNs;
const boxNs = drawings('box', {
    ...boxCore
}, ()=>boxCore.all());
export const box = boxNs;
const linefillNs = drawings('linefill', {
    ...linefillCore
}, ()=>linefillCore.all());
export const linefill = linefillNs;
const polylineNs = drawings('polyline', {
    ...polylineCore
}, ()=>polylineCore.all());
export const polyline = polylineNs;
const tableNs = drawings('table', {
    ...tableCore
}, ()=>tableCore.all());
export const table = tableNs;
export { position };
export const text = {
    ...textCore
};
export const { shape, location, size, xloc, yloc, extend, display, format, font, scale, order, currency, adjustment } = pineConstants;
export const chart = {
    get fg_color () {
        return chartText('foregroundColor', 'chart.fg_color');
    },
    get bg_color () {
        return chartText('backgroundColor', 'chart.bg_color');
    },
    get left_visible_bar_time () {
        return visibleBarTime(chartCtx.leftVisibleBarTime, 0);
    },
    get right_visible_bar_time () {
        return visibleBarTime(chartCtx.rightVisibleBarTime, ctxBars.bars.length - 1);
    },
    get is_standard () {
        return chartTypeIs('standard');
    },
    get is_heikinashi () {
        return chartTypeIs('heikinashi');
    },
    get is_renko () {
        return chartTypeIs('renko');
    },
    get is_kagi () {
        return chartTypeIs('kagi');
    },
    get is_linebreak () {
        return chartTypeIs('linebreak');
    },
    get is_pnf () {
        return chartTypeIs('pnf');
    },
    get is_range () {
        return chartTypeIs('range');
    },
    point: {
        ...chartPointCore,
        now (price) {
            collector();
            if (currentBar < 0) {
                throw new Error('chart.point.now() needs a current bar: call it inside eachBar().');
            }
            const bar = ctxBars.bars[currentBar];
            return chartPointCore.new_point(barTime(bar), currentBar, price ?? bar.close);
        }
    }
};
export function seriesOf(values) {
    collector();
    return Series.fromArray(ctxBars, values);
}
export function alertcondition(condition, title, message) {
    const c = collector();
    const id = `alert${c.alertConfig.length}`;
    c.alertConfig.push({
        id,
        title,
        message
    });
    const values = condition.toArray();
    const b = ctxBars.bars;
    const times = [];
    for(let i = 0; i < values.length && i < b.length; i++){
        const v1 = values[i];
        if (!isNA(v1) && v1 !== 0) times.push(b[i].time);
    }
    const last = values.length ? values[values.length - 1] : NaN;
    c.alerts.push({
        id,
        title,
        message,
        triggered: !isNA(last) && last !== 0,
        times
    });
}
const ALERT_FREQUENCIES = [
    'all',
    'once_per_bar',
    'once_per_bar_close'
];
function alertImpl(message, freq = 'once_per_bar') {
    const c = collector();
    if (!ALERT_FREQUENCIES.includes(freq)) {
        throw new Error(`alert(): freq must be alert.freq_all, alert.freq_once_per_bar or alert.freq_once_per_bar_close, not ${String(freq)}.`);
    }
    c.hasAlertFunction = true;
    const b = ctxBars.bars;
    const textAt = (i)=>typeof message === 'string' ? message : message[i];
    const call = (i)=>{
        const text = textAt(i);
        if (text === undefined || text === null) return;
        c.alertCalls.push({
            time: b[i].time,
            message: String(text),
            freq
        });
    };
    if (currentBar >= 0) call(currentBar);
    else for(let i = 0; i < b.length; i++)call(i);
}
export const alert = Object.assign(alertImpl, {
    freq_all: 'all',
    freq_once_per_bar: 'once_per_bar',
    freq_once_per_bar_close: 'once_per_bar_close'
});
export const MAX_LOG_ENTRIES = 10_000;
let logLineResolver = null;
export function setLogLineResolver(resolver) {
    logLineResolver = resolver;
}
function logImpl(level, message, args) {
    const c = collector();
    const b = ctxBars.bars;
    const line = logLineResolver ? logLineResolver(new Error().stack ?? '') : undefined;
    const add = (i)=>{
        const text = typeof message === 'string' ? message : message[i];
        if (text === undefined || text === null) return;
        const values = args.map((a)=>a instanceof Series ? a.get(i) : a);
        const entry = {
            bar: i,
            time: b[i].time,
            level,
            message: args.length ? formatMessage(String(text), values, exchangeTimezone) : String(text)
        };
        if (line !== undefined) entry.line = line;
        c.logs.push(entry);
    };
    if (currentBar >= 0) add(currentBar);
    else for(let i = 0; i < b.length; i++)add(i);
    if (c.logs.length > MAX_LOG_ENTRIES * 2) c.logs.splice(0, c.logs.length - MAX_LOG_ENTRIES);
}
export const log = strictNamespace('log', {
    info (message, ...args) {
        logImpl('info', message, args);
    },
    warning (message, ...args) {
        logImpl('warning', message, args);
    },
    error (message, ...args) {
        logImpl('error', message, args);
    }
});
function resumedLogs(before, now, from) {
    const kept = (before ?? []).filter((e)=>e.bar < from);
    const logs = kept.concat((now ?? []).filter((e)=>e.bar >= from));
    return logs.length ? logs.slice(-MAX_LOG_ENTRIES) : undefined;
}
export { Series, BarData };
export { STRATEGY_DEFAULTS } from '../strategy/index.mjs';
const { saveRandom: _saveRandom, restoreRandom: _restoreRandom, ...mathScript } = mathCore;
void _saveRandom;
void _restoreRandom;
export const math = strictNamespace('math', {
    ...mathScript,
    random: (min, max, seed)=>{
        incremental.nonIncremental('math.random');
        return mathCore.random(min, max, seed);
    },
    round_to_mintick: (number, mintick)=>{
        const tick = mintick ?? syminfo.mintick;
        return number instanceof Series ? mathCore.round_to_mintick(number, tick) : mathCore.round_to_mintick(number, tick);
    }
});
export * as compare from '../compare/index.mjs';
export { isInputActive } from '../runtime/input-active.mjs';
