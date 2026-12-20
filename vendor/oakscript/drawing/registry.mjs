export const DEFAULT_MAX_COUNT = 50;
const SLACK = 5;
class LiveList {
    items = [];
    head = 0;
    get length() {
        return this.items.length - this.head;
    }
    at(k) {
        return this.items[this.head + k];
    }
    push(obj) {
        this.items.push(obj);
    }
    lastIndexOf(obj) {
        const index = this.items.lastIndexOf(obj);
        return index >= this.head ? index - this.head : -1;
    }
    removeAt(k) {
        if (k === 0) this.dropFront(1);
        else this.items.splice(this.head + k, 1);
    }
    removeAll(gone) {
        if (gone.length === 0) return;
        if (gone[0] === 0 && gone[gone.length - 1] === gone.length - 1) {
            this.dropFront(gone.length);
            return;
        }
        const items = this.items;
        let to = this.head + gone[0];
        for(let from = to, g = 0; from < items.length; from++){
            if (from - this.head === gone[g]) g++;
            else items[to++] = items[from];
        }
        items.length = to;
    }
    takeFront(n) {
        const out = this.items.slice(this.head, this.head + n);
        this.dropFront(n);
        return out;
    }
    dropFront(n) {
        this.head += n;
        if (this.head >= this.length) {
            this.items = this.items.slice(this.head);
            this.head = 0;
        }
    }
    toArray() {
        return this.items.slice(this.head);
    }
    replace(objs) {
        this.items = [
            ...objs
        ];
        this.head = 0;
    }
}
const live = {
    line: new LiveList(),
    label: new LiveList(),
    box: new LiveList(),
    polyline: new LiveList(),
    linefill: new LiveList(),
    table: new LiveList()
};
let limits = {
    line: DEFAULT_MAX_COUNT,
    label: DEFAULT_MAX_COUNT,
    box: DEFAULT_MAX_COUNT,
    polyline: DEFAULT_MAX_COUNT
};
export class Stamped {
    constructor(obj){
        return obj;
    }
}
class Deleted extends Stamped {
    #deleted = true;
    static mark(obj) {
        if (#deleted in obj) obj.#deleted = true;
        else new Deleted(obj);
    }
    static unmark(obj) {
        if (#deleted in obj) obj.#deleted = false;
    }
    static has(obj) {
        return #deleted in obj && obj.#deleted;
    }
}
const registered = new WeakSet();
export function isDrawingObject(value) {
    return typeof value === 'object' && value !== null && registered.has(value);
}
let runHooks = null;
export function setDrawingRunHooks(hooks) {
    runHooks = hooks;
}
let holds = {
    others: new WeakMap(),
    records: 0,
    variables: []
};
class Held extends Stamped {
    #record;
    constructor(obj, record){
        super(obj);
        this.#record = record;
    }
    static get(obj) {
        if (holds.records === 0) return undefined;
        const own = #record in obj ? obj.#record : undefined;
        return own?.run === holds ? own : holds.others.get(obj);
    }
    static create(obj) {
        const record = {
            run: holds,
            count: 0,
            heldAt: undefined,
            releasedAt: undefined
        };
        holds.records++;
        if (#record in obj) holds.others.set(obj, record);
        else new Held(obj, record);
        return record;
    }
}
const LINEFILL_RELEASE_BARS = 5000;
const COUNTED_KINDS = [
    'line',
    'label',
    'box',
    'polyline'
];
const isCounted = (kind)=>COUNTED_KINDS.includes(kind);
let pending = {
    line: 0,
    label: 0,
    box: 0,
    polyline: 0
};
const PENDING_RESET = {
    line: 5,
    label: 5,
    box: 5,
    polyline: 3
};
export function holdDrawing(obj) {
    const record = Held.get(obj) ?? Held.create(obj);
    if (record.count === 0) record.heldAt = currentBar ?? undefined;
    record.count++;
    return obj;
}
export function releaseDrawing(obj) {
    if (!obj) return;
    const record = Held.get(obj);
    if (!record || record.count === 0) return;
    record.count--;
    if (record.count === 0 && currentBar !== null) record.releasedAt = currentBar;
}
function heldBefore(obj) {
    const record = Held.get(obj);
    if (!record || record.count === 0) return false;
    const bar = record.heldAt;
    return bar === undefined || currentBar === null || bar < currentBar;
}
function heldOnThisBar(obj) {
    if (currentBar === null) return false;
    const record = Held.get(obj);
    if (!record) return false;
    return record.count > 0 ? record.heldAt === currentBar : record.releasedAt === currentBar;
}
function fillProtected(obj) {
    const record = Held.get(obj);
    if (!record) return false;
    if (record.count > 0) return true;
    const bar = record.releasedAt;
    return bar !== undefined && currentBar !== null && currentBar - bar < LINEFILL_RELEASE_BARS;
}
export function varDrawing(initial) {
    const slot = {
        current: initial ? holdDrawing(initial) : undefined
    };
    holds.variables.push(slot);
    return {
        get value () {
            return slot.current;
        },
        set value (next){
            if (next === slot.current) return;
            releaseDrawing(slot.current);
            slot.current = next ? holdDrawing(next) : undefined;
        }
    };
}
export const MAX_DRAWING_BARS_BACK = 10000;
export const MAX_DRAWING_BARS_FORWARD = 500;
let currentBar = null;
let lastBarIndex = null;
const isAllowanceKind = (kind)=>kind === 'line' || kind === 'label' || kind === 'box';
let lastBar = null;
export function setDrawingBar(barIndex, last = false, lastIndex) {
    if (lastBar && !(last && barIndex === lastBar.bar)) lastBar = null;
    currentBar = barIndex;
    lastBarIndex = barIndex === null ? null : lastIndex ?? (last ? barIndex : null);
    if (barIndex !== null && last && !lastBar) {
        const start = (kind)=>pending[kind] >= PENDING_RESET[kind] ? 0 : pending[kind];
        lastBar = {
            bar: barIndex,
            old: new Set([
                ...live.line.toArray(),
                ...live.label.toArray(),
                ...live.box.toArray(),
                ...live.polyline.toArray()
            ]),
            allowance: {
                line: start('line'),
                label: start('label'),
                box: start('box')
            },
            carried: pending.polyline,
            polyline: false,
            oldPolylinesGone: 0
        };
    }
}
export function checkBarIndex(method, variable, x, xloc) {
    if ((xloc ?? 'bar_index') !== 'bar_index') return x;
    x = Math.trunc(x);
    if (currentBar === null) return x;
    if (lastBarIndex !== null && x - lastBarIndex > MAX_DRAWING_BARS_FORWARD) {
        throw new Error(`Error on bar ${currentBar}: Objects positioned using xloc.bar_index cannot be drawn further than ` + `${MAX_DRAWING_BARS_FORWARD} bars into the future.`);
    }
    if (currentBar - x > MAX_DRAWING_BARS_BACK) {
        throw new Error(`Error on bar ${currentBar}: Bar index value of the \`${variable}\` argument (${x}) in \`${method}()\` is too far ` + 'from the current bar index. Try using `time` instead.');
    }
    return x;
}
const COORDINATES = {
    line: [
        'x1',
        'y1',
        'x2',
        'y2'
    ],
    label: [
        'x',
        'y'
    ],
    box: [
        'left',
        'top',
        'right',
        'bottom'
    ],
    polyline: [],
    linefill: [],
    table: []
};
let fillsOfLine = new Map();
function trackFill(fill) {
    for (const l of fill.line1 === fill.line2 ? [
        fill.line1
    ] : [
        fill.line1,
        fill.line2
    ]){
        const fills = fillsOfLine.get(l);
        if (fills) fills.push(fill);
        else fillsOfLine.set(l, [
            fill
        ]);
    }
}
function untrackFill(fill) {
    for (const l of fill.line1 === fill.line2 ? [
        fill.line1
    ] : [
        fill.line1,
        fill.line2
    ]){
        const fills = fillsOfLine.get(l);
        if (!fills) continue;
        const k = fills.indexOf(fill);
        if (k !== -1) fills.splice(k, 1);
        if (fills.length === 0) fillsOfLine.delete(l);
    }
}
export function liveFillsOf(line) {
    return fillsOfLine.get(line) ?? [];
}
function markDeleted(kind, obj, explicit) {
    Deleted.mark(obj);
    for (const field of COORDINATES[kind])obj[field] = NaN;
    if (kind === 'line' && explicit) {
        const fills = fillsOfLine.get(obj);
        if (fills) for (const fill of [
            ...fills
        ])remove('linefill', fill);
    }
}
function allowance(kind) {
    if (kind === 'polyline') return pending.polyline;
    return lastBar && isAllowanceKind(kind) ? lastBar.allowance[kind] : 0;
}
function cutOldest(kind, list, obj, only) {
    if (kind === 'table') return [];
    const max = limits[kind === 'linefill' ? 'line' : kind] + allowance(kind);
    if (list.length <= max + SLACK) return [];
    let excess = list.length - max;
    const fill = kind === 'linefill';
    const gone = [];
    for(let pass = 0; pass < (fill ? 1 : 2); pass++){
        const before = gone.length;
        for(let k = 0; k < list.length && excess > 0; k++){
            const old = list.at(k);
            if (old === obj || only && !only(old)) continue;
            if (fill ? fillProtected(old) : heldBefore(old) || heldOnThisBar(old) !== (pass === 1)) continue;
            excess--;
            gone.push(k);
        }
        if (before > 0 && gone.length > before) gone.sort((a, b)=>a - b);
    }
    const cut = gone.map((k)=>list.at(k));
    list.removeAll(gone);
    if (fill && list.length > max + SLACK) cut.push(...list.takeFront(list.length - max));
    return cut;
}
const created = new Set();
export function createdDrawingKinds() {
    return [
        ...created
    ];
}
export function register(kind, obj) {
    if (runHooks) {
        runHooks.access();
        const old = runHooks.reuse(kind, obj);
        if (old && old !== obj) {
            for (const key of Object.keys(old))if (!(key in obj)) delete old[key];
            Object.assign(old, obj);
            Deleted.unmark(old);
            obj = old;
        }
    }
    registered.add(obj);
    const list = live[kind];
    created.add(kind);
    if (lastBar && isCounted(kind)) return registerLast(lastBar, kind, obj);
    if (isCounted(kind) && pending[kind] >= PENDING_RESET[kind]) pending[kind] = 0;
    list.push(obj);
    if (kind === 'linefill') trackFill(obj);
    const cut = cutOldest(kind, list, obj);
    if (kind === 'polyline') pending.polyline += cut.length;
    for (const old of cut){
        if (kind === 'linefill') untrackFill(old);
        markDeleted(kind, old, false);
    }
    return obj;
}
function registerLast(bar, kind, obj) {
    if (kind === 'polyline' && !bar.polyline) {
        bar.polyline = true;
        if (pending.polyline >= PENDING_RESET.polyline) pending.polyline = 0;
        else pending.polyline += bar.carried;
    }
    const list = live[kind];
    list.push(obj);
    const isOld = (old)=>bar.old.has(old);
    let oldCandidate = false;
    for(let k = 0; k < list.length && !oldCandidate; k++){
        const old = list.at(k);
        oldCandidate = old !== obj && isOld(old) && !heldBefore(old) && !heldOnThisBar(old);
    }
    if (oldCandidate) {
        const cut = cutOldest(kind, list, obj, isOld);
        if (kind === 'polyline') {
            pending.polyline += cut.length;
            bar.oldPolylinesGone += cut.length;
        }
        for (const old of cut)markDeleted(kind, old, true);
    } else {
        if (kind === 'polyline' && pending.polyline < bar.oldPolylinesGone) pending.polyline = bar.oldPolylinesGone;
        const cut = cutOldest(kind, list, obj);
        if (kind === 'polyline' && cut.length > 0) pending.polyline = bar.oldPolylinesGone;
        for (const old of cut)markDeleted(kind, old, false);
    }
    return obj;
}
export function remove(kind, obj) {
    runHooks?.access();
    const list = live[kind];
    const index = list.lastIndexOf(obj);
    if (index !== -1) {
        list.removeAt(index);
        if (kind === 'linefill') untrackFill(obj);
        if (isCounted(kind)) pending[kind]++;
        if (kind === 'polyline' && lastBar?.old.has(obj)) lastBar.oldPolylinesGone++;
    }
    if (!Deleted.has(obj)) markDeleted(kind, obj, true);
}
export function isDeleted(obj) {
    runHooks?.access();
    return typeof obj === 'object' && obj !== null && Deleted.has(obj);
}
export function all(kind) {
    runHooks?.access();
    return live[kind].toArray();
}
export function resetDrawings(newLimits = {}) {
    for (const kind of Object.keys(live))live[kind].replace([]);
    fillsOfLine = new Map();
    created.clear();
    holds = {
        others: new WeakMap(),
        records: 0,
        variables: []
    };
    pending = {
        line: 0,
        label: 0,
        box: 0,
        polyline: 0
    };
    currentBar = null;
    lastBarIndex = null;
    lastBar = null;
    limits = {
        line: newLimits.line ?? DEFAULT_MAX_COUNT,
        label: newLimits.label ?? DEFAULT_MAX_COUNT,
        box: newLimits.box ?? DEFAULT_MAX_COUNT,
        polyline: newLimits.polyline ?? DEFAULT_MAX_COUNT
    };
}
export function setDrawingLimits(newLimits) {
    limits = {
        ...limits,
        ...Object.fromEntries(Object.entries(newLimits).filter(([, v])=>v !== undefined))
    };
}
export function saveDrawingState() {
    return {
        live: {
            line: live.line.toArray(),
            label: live.label.toArray(),
            box: live.box.toArray(),
            polyline: live.polyline.toArray(),
            linefill: live.linefill.toArray(),
            table: live.table.toArray()
        },
        created: [
            ...created
        ],
        holds,
        pending: {
            ...pending
        },
        currentBar,
        lastBarIndex,
        lastBar,
        limits: {
            ...limits
        }
    };
}
function copyField(v) {
    if (v === null || typeof v !== 'object' || registered.has(v)) return v;
    if (Array.isArray(v)) return v.map(copyField);
    if (v instanceof Map) return new Map([
        ...v
    ].map(([k, x])=>[
            k,
            copyField(x)
        ]));
    if (v instanceof Set) return new Set([
        ...v
    ].map(copyField));
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out = {};
    for (const [k, x] of Object.entries(v))out[k] = copyField(x);
    return out;
}
function copyFields(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj))out[k] = copyField(v);
    return out;
}
export function saveDrawingCheckpoint() {
    const state = saveDrawingState();
    if (state.lastBar) state.lastBar = copyLastBar(state.lastBar);
    const fields = new Map();
    const records = new Map();
    for (const kind of Object.keys(state.live)){
        for (const obj of state.live[kind]){
            fields.set(obj, copyFields(obj));
            const r = Held.get(obj);
            records.set(obj, r ? {
                count: r.count,
                heldAt: r.heldAt,
                releasedAt: r.releasedAt
            } : null);
        }
    }
    return {
        state,
        fields,
        records,
        variables: holds.variables.map((v)=>v.current)
    };
}
function copyLastBar(bar) {
    return {
        ...bar,
        old: new Set(bar.old),
        allowance: {
            ...bar.allowance
        }
    };
}
export function restoreDrawingCheckpoint(cp) {
    restoreDrawingState(cp.state);
    if (cp.state.lastBar) lastBar = copyLastBar(cp.state.lastBar);
    for (const [obj, saved] of cp.fields){
        for (const key of Object.keys(obj))if (!(key in saved)) delete obj[key];
        Object.assign(obj, copyFields(saved));
        Deleted.unmark(obj);
    }
    for (const [obj, saved] of cp.records){
        const r = Held.get(obj);
        if (saved) {
            const record = r ?? Held.create(obj);
            record.count = saved.count;
            record.heldAt = saved.heldAt;
            record.releasedAt = saved.releasedAt;
        } else if (r) {
            r.count = 0;
            r.heldAt = undefined;
            r.releasedAt = undefined;
        }
    }
    holds.variables.length = cp.variables.length;
    cp.variables.forEach((obj, k)=>{
        holds.variables[k].current = obj;
    });
}
export function restoreDrawingState(s) {
    for (const kind of Object.keys(live))live[kind].replace(s.live[kind]);
    fillsOfLine = new Map();
    for (const fill of s.live.linefill)trackFill(fill);
    created.clear();
    for (const kind of s.created)created.add(kind);
    holds = s.holds;
    pending = {
        ...s.pending
    };
    currentBar = s.currentBar;
    lastBarIndex = s.lastBarIndex;
    lastBar = s.lastBar;
    limits = {
        ...s.limits
    };
}
