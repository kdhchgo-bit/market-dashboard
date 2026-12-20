import { Series, setSeriesRunHooks } from '../runtime/series.mjs';
import { isDrawingObject, setDrawingRunHooks } from '../drawing/registry.mjs';
export class ResumeAborted extends Error {
    reason;
    constructor(reason){
        super(`incremental run stopped: ${reason}`), this.reason = reason;
    }
}
export function emptyMemory(n) {
    return {
        n,
        series: [],
        kept: new WeakMap(),
        ta: [],
        blocks: [],
        plots: [],
        boxOwner: [],
        bodyDrawings: [],
        drawingBlock: undefined
    };
}
export let active = null;
const SLOT = Symbol('series slot');
export function slotOf(series) {
    return series[SLOT];
}
const hooks = {
    created (series) {
        const run = active;
        if (!run || run.block >= 0) return;
        series[SLOT] = run.seriesSlot++;
    },
    prefix (series, bars) {
        const run = active;
        if (!run || run.mode !== 'resume' || bars !== run.bars || !run.prev) return null;
        const slot = slotOf(series);
        const values = slot !== undefined ? run.prev.series[slot] : run.prev.kept.get(series);
        return values && values.length >= run.from ? {
            values,
            from: run.from
        } : null;
    },
    computed (series, values) {
        const run = active;
        if (!run) return;
        const slot = slotOf(series);
        if (slot !== undefined) run.next.series[slot] = values;
        else run.next.kept.set(series, values);
    }
};
const drawingHooks = {
    access () {
        const run = active;
        if (!run) return;
        if (run.block < 0) {
            if (run.blockSlot > 0) nonIncremental('drawings in the script body after an eachBar() block');
            return;
        }
        if (run.next.drawingBlock === undefined) run.next.drawingBlock = run.block;
        else if (run.next.drawingBlock !== run.block) nonIncremental('drawings in two eachBar() blocks');
    },
    reuse (kind, obj) {
        const run = active;
        if (!run || run.block >= 0) return null;
        const slot = run.drawSlot++;
        if (run.mode === 'record') {
            run.next.bodyDrawings[slot] = {
                kind,
                obj
            };
            return null;
        }
        const old = run.prev?.bodyDrawings[slot];
        if (!old || old.kind !== kind) nonIncremental('a new drawing in the script body');
        run.next.bodyDrawings[slot] = old;
        return old.obj;
    }
};
export function beginRun(run) {
    const outer = active;
    active = run;
    setSeriesRunHooks(hooks);
    setDrawingRunHooks(drawingHooks);
    return outer;
}
export function endRun(outer) {
    active = outer;
    setSeriesRunHooks(outer ? hooks : null);
    setDrawingRunHooks(outer ? drawingHooks : null);
}
export function bodyDone() {
    setDrawingRunHooks(null);
}
export function suspendRun() {
    const outer = active;
    active = null;
    setSeriesRunHooks(null);
    setDrawingRunHooks(null);
    return outer;
}
export function copyValue(value) {
    if (isDrawingObject(value)) return value;
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'function') nonIncremental('a function in persist()');
        return value;
    }
    if (Array.isArray(value)) return value.map(copyValue);
    if (value instanceof Map) return new Map([
        ...value
    ].map(([k, v])=>[
            copyValue(k),
            copyValue(v)
        ]));
    if (value instanceof Set) return new Set([
        ...value
    ].map(copyValue));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
        nonIncremental('a class instance in persist()');
        return value;
    }
    const out = {};
    for (const [k, v] of Object.entries(value))out[k] = copyValue(v);
    return out;
}
export const NOT_COPIED = Symbol('not copied');
export function plainCopy(value) {
    if (typeof value === 'function') return NOT_COPIED;
    if (value === null || typeof value !== 'object') return value;
    const all = (items)=>{
        const out = items.map(plainCopy);
        return out.includes(NOT_COPIED) ? NOT_COPIED : out;
    };
    if (Array.isArray(value)) return all(value);
    if (value instanceof Map) {
        const entries = all([
            ...value
        ].flat());
        if (entries === NOT_COPIED) return NOT_COPIED;
        const m = new Map();
        for(let k = 0; k < entries.length; k += 2)m.set(entries[k], entries[k + 1]);
        return m;
    }
    if (value instanceof Set) {
        const items = all([
            ...value
        ]);
        return items === NOT_COPIED ? NOT_COPIED : new Set(items);
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return NOT_COPIED;
    const keys = Object.keys(value);
    const values = all(keys.map((k)=>value[k]));
    if (values === NOT_COPIED) return NOT_COPIED;
    const out = {};
    keys.forEach((k, j)=>out[k] = values[j]);
    return out;
}
export function nonIncremental(reason) {
    const run = active;
    if (!run) return;
    if (run.mode === 'resume') throw new ResumeAborted(reason);
    run.blocked ??= reason;
}
