import { getContext, recalculate } from './runtime.mjs';
import { externalSource } from '../utils/source-resolver.mjs';
const registeredInputs = new Map();
let autoRecalculateEnabled = false;
export function enableAutoRecalculate() {
    autoRecalculateEnabled = true;
}
export function disableAutoRecalculate() {
    autoRecalculateEnabled = false;
}
export function resetInputs() {
    registeredInputs.clear();
    inputCounter = 0;
}
let inputCounter = 0;
function generateInputId(title, defval, type) {
    if (title) {
        return title.replace(/\s+/g, '_');
    }
    return `${type}_${inputCounter++}_${String(defval)}`;
}
export function input_int(defval, title, options) {
    const context = getContext();
    if (!context) {
        return Math.floor(defval);
    }
    const id = generateInputId(title, defval, 'int');
    const config = {
        id,
        type: 'int',
        defval: Math.floor(defval),
        title,
        min: options?.min,
        max: options?.max,
        step: options?.step ?? 1
    };
    if (!registeredInputs.has(id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === id) {
                    recalculate();
                }
            });
        }
    }
    const value = context.inputs.getValue(id);
    return typeof value === 'number' ? Math.floor(value) : Math.floor(defval);
}
export function input_float(defval, title, options) {
    const context = getContext();
    if (!context) {
        return defval;
    }
    const id = generateInputId(title, defval, 'float');
    const config = {
        id,
        type: 'float',
        defval,
        title,
        min: options?.min,
        max: options?.max,
        step: options?.step ?? 0.1
    };
    if (!registeredInputs.has(id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === id) {
                    recalculate();
                }
            });
        }
    }
    const value = context.inputs.getValue(id);
    return typeof value === 'number' ? value : defval;
}
export function input_bool(defval, title) {
    const context = getContext();
    if (!context) {
        return defval;
    }
    const id = generateInputId(title, defval, 'bool');
    const config = {
        id,
        type: 'bool',
        defval,
        title
    };
    if (!registeredInputs.has(id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === id) {
                    recalculate();
                }
            });
        }
    }
    const value = context.inputs.getValue(id);
    return typeof value === 'boolean' ? value : defval;
}
export function input_string(defval, title, options) {
    const context = getContext();
    if (!context) {
        return defval;
    }
    const id = generateInputId(title, defval, 'string');
    const config = {
        id,
        type: 'string',
        defval,
        title,
        options
    };
    if (!registeredInputs.has(id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === id) {
                    recalculate();
                }
            });
        }
    }
    const value = context.inputs.getValue(id);
    return typeof value === 'string' ? value : defval;
}
function registerOnce(config) {
    const context = getContext();
    if (!registeredInputs.has(config.id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(config.id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === config.id) {
                    recalculate();
                }
            });
        }
    }
    return context.inputs.getValue(config.id);
}
export function input_text_area(defval, title) {
    if (!getContext()) {
        return defval;
    }
    const value = registerOnce({
        id: generateInputId(title, defval, 'text_area'),
        type: 'text_area',
        defval,
        title
    });
    return typeof value === 'string' ? value : defval;
}
export function input_timeframe(defval, title, options) {
    if (!getContext()) {
        return defval;
    }
    const value = registerOnce({
        id: generateInputId(title, defval, 'timeframe'),
        type: 'timeframe',
        defval,
        title,
        options
    });
    return typeof value === 'string' ? value : defval;
}
export function input_session(defval, title, options) {
    if (!getContext()) {
        return defval;
    }
    const value = registerOnce({
        id: generateInputId(title, defval, 'session'),
        type: 'session',
        defval,
        title,
        options
    });
    return typeof value === 'string' ? value : defval;
}
export function input_symbol(defval, title, options) {
    if (!getContext()) {
        return defval;
    }
    const value = registerOnce({
        id: generateInputId(title, defval, 'symbol'),
        type: 'symbol',
        defval,
        title,
        options
    });
    return typeof value === 'string' ? value : defval;
}
export function input_time(defval, title) {
    if (!getContext()) {
        return defval;
    }
    const value = registerOnce({
        id: generateInputId(title, defval, 'time'),
        type: 'time',
        defval,
        title
    });
    return typeof value === 'number' ? value : defval;
}
export function input_source(defval, title) {
    const context = getContext();
    if (!context) {
        return [];
    }
    const id = generateInputId(title, defval, 'source');
    const config = {
        id,
        type: 'source',
        defval,
        title,
        options: [
            'open',
            'high',
            'low',
            'close',
            'volume',
            'hl2',
            'hlc3',
            'ohlc4'
        ]
    };
    if (!registeredInputs.has(id)) {
        context.inputs.registerInput(config);
        registeredInputs.set(id, true);
        if (autoRecalculateEnabled) {
            context.inputs.onInputChange((changedId)=>{
                if (changedId === id) {
                    recalculate();
                }
            });
        }
    }
    const sourceName = context.inputs.getValue(id) ?? defval;
    return getSourceData(context.ohlcv, sourceName);
}
function getSourceData(ohlcv, sourceName) {
    switch(sourceName){
        case 'open':
            return ohlcv.open;
        case 'high':
            return ohlcv.high;
        case 'low':
            return ohlcv.low;
        case 'close':
            return ohlcv.close;
        case 'volume':
            return ohlcv.volume;
        case 'hl2':
            return ohlcv.high.map((h, i)=>{
                const l = ohlcv.low[i];
                return l !== undefined ? (h + l) / 2 : NaN;
            });
        case 'hlc3':
            return ohlcv.high.map((h, i)=>{
                const l = ohlcv.low[i];
                const c = ohlcv.close[i];
                return l !== undefined && c !== undefined ? (h + l + c) / 3 : NaN;
            });
        case 'ohlc4':
            return ohlcv.open.map((o, i)=>{
                const h = ohlcv.high[i];
                const l = ohlcv.low[i];
                const c = ohlcv.close[i];
                return h !== undefined && l !== undefined && c !== undefined ? (o + h + l + c) / 4 : NaN;
            });
        default:
            {
                const ext = externalSource(sourceName);
                if (!ext) return ohlcv.close;
                return ohlcv.close.map((_, i)=>ext[i] ?? NaN);
            }
    }
}
