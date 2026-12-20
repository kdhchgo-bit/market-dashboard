import { Series } from '../runtime/series.mjs';
export const DRAWING_PARAMETERS = {
    'label.new': {
        coords: [
            'x',
            'y',
            'text',
            'xloc',
            'yloc',
            'color',
            'style',
            'textcolor',
            'size',
            'textalign',
            'tooltip',
            'text_font_family',
            'force_overlay',
            'text_formatting'
        ],
        point: [
            'point',
            'text',
            'xloc',
            'yloc',
            'color',
            'style',
            'textcolor',
            'size',
            'textalign',
            'tooltip',
            'text_font_family',
            'force_overlay',
            'text_formatting'
        ]
    },
    'line.new': {
        coords: [
            'x1',
            'y1',
            'x2',
            'y2',
            'xloc',
            'extend',
            'color',
            'style',
            'width',
            'force_overlay'
        ],
        point: [
            'first_point',
            'second_point',
            'xloc',
            'extend',
            'color',
            'style',
            'width',
            'force_overlay'
        ]
    },
    'box.new': {
        coords: [
            'left',
            'top',
            'right',
            'bottom',
            'border_color',
            'border_width',
            'border_style',
            'extend',
            'xloc',
            'bgcolor',
            'text',
            'text_size',
            'text_color',
            'text_halign',
            'text_valign',
            'text_wrap',
            'text_font_family',
            'force_overlay',
            'text_formatting'
        ],
        point: [
            'top_left',
            'bottom_right',
            'border_color',
            'border_width',
            'border_style',
            'extend',
            'xloc',
            'bgcolor',
            'text',
            'text_size',
            'text_color',
            'text_halign',
            'text_valign',
            'text_wrap',
            'text_font_family',
            'force_overlay',
            'text_formatting'
        ]
    },
    'table.new': {
        coords: [
            'position',
            'columns',
            'rows',
            'bgcolor',
            'frame_color',
            'frame_width',
            'border_color',
            'border_width',
            'force_overlay'
        ]
    },
    'table.cell': {
        coords: [
            'table_id',
            'column',
            'row',
            'text',
            'width',
            'height',
            'text_color',
            'text_halign',
            'text_valign',
            'text_size',
            'bgcolor',
            'tooltip',
            'text_font_family',
            'text_formatting'
        ]
    },
    'polyline.new': {
        coords: [
            'points',
            'curved',
            'closed',
            'xloc',
            'line_color',
            'fill_color',
            'line_style',
            'line_width',
            'force_overlay'
        ]
    },
    'linefill.new': {
        coords: [
            'line1',
            'line2',
            'color'
        ]
    }
};
const OBJECT_PARAMETERS = new Set([
    'point',
    'first_point',
    'second_point',
    'top_left',
    'bottom_right',
    'table_id',
    'line1',
    'line2',
    'points'
]);
export const isPlainObject = (v)=>typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Series) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const isChartPoint = (v)=>{
    const keys = Object.keys(v);
    return keys.length > 0 && keys.every((k)=>k === 'index' || k === 'time' || k === 'price');
};
function closest(name, names) {
    const n = name.toLowerCase();
    const dist = (a, b)=>{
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
    };
    return names.map((k)=>({
            k,
            d: dist(n, k)
        })).filter(({ k, d })=>d <= Math.max(2, Math.floor(name.length / 3)) || k.includes(n) || n.includes(k)).sort((a, b)=>a.d - b.d).slice(0, 3).map(({ k })=>k);
}
export function unknownArgument(name, key, list) {
    const near = closest(key, list);
    return new TypeError(`${name}(): unknown argument "${key}".` + (near.length ? ` Did you mean ${near.join(', ')}?` : '') + ` The arguments are: ${list.join(', ')}.`);
}
export function namedArguments(name, list, args) {
    const last = args[args.length - 1];
    if (!isPlainObject(last)) return [
        ...args
    ];
    const positional = args.slice(0, -1);
    const out = [
        ...positional
    ];
    for (const [key, value] of Object.entries(last)){
        const index = list.indexOf(key);
        if (index < 0) throw unknownArgument(name, key, list);
        if (index < positional.length && positional[index] !== undefined) {
            throw new TypeError(`${name}(): "${key}" is given twice (by position and by name).`);
        }
        out[index] = value;
    }
    return out;
}
export function positionalArguments(name, args) {
    const params = DRAWING_PARAMETERS[name];
    if (!params) return [
        ...args
    ];
    const last = args[args.length - 1];
    if (!isPlainObject(last) || isChartPoint(last)) return [
        ...args
    ];
    const at = args.length - 1;
    const firstArg = args[0];
    const positionalList = params.point !== undefined && typeof firstArg === 'object' && firstArg !== null && !(firstArg instanceof Series) && at > 0 ? params.point : params.coords;
    if (at > 0 && OBJECT_PARAMETERS.has(positionalList[at] ?? '')) return [
        ...args
    ];
    const positional = args.slice(0, -1);
    const first = positional.length ? positional[0] : last.point ?? last.first_point ?? last.top_left;
    const usesPoint = params.point !== undefined && typeof first === 'object' && first !== null && !(first instanceof Series);
    const list = usesPoint ? params.point : params.coords;
    const out = [
        ...positional
    ];
    for (const [key, value] of Object.entries(last)){
        const index = list.indexOf(key);
        if (index < 0) throw unknownArgument(name, key, list);
        if (index < positional.length && positional[index] !== undefined) {
            throw new TypeError(`${name}(): "${key}" is given twice (by position and by name).`);
        }
        out[index] = value;
    }
    return out;
}
export function barValues(name, args, currentBar) {
    return args.map((a, k)=>{
        if (!(a instanceof Series)) return a;
        if (currentBar < 0) {
            throw new TypeError(`${name}(): argument ${k + 1} is a Series, a drawing takes one value: call ${name}() inside eachBar() ` + '(e.g. label.new(c.i, c.high, ...)) or pass a number.');
        }
        const v = a.toArray()[currentBar];
        return v === undefined ? NaN : v;
    });
}
export function drawingNamespace(namespace, members, currentBar) {
    const out = {};
    for (const [key, value] of Object.entries(members)){
        if (typeof value !== 'function') {
            out[key] = value;
            continue;
        }
        const name = `${namespace}.${key}`;
        const fn = value;
        out[key] = function(...args) {
            return fn.apply(this, barValues(name, positionalArguments(name, args), currentBar()));
        };
    }
    return out;
}
