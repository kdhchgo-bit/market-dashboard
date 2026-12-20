import { all } from './registry.mjs';
import { barInterval, barTime } from './bar-time.mjs';
function colorOut(c) {
    if (c === undefined) return undefined;
    if (c === null || typeof c === 'number' && Number.isNaN(c)) return 'transparent';
    return typeof c === 'number' ? `#${(c & 0xffffff).toString(16).padStart(6, '0')}` : c;
}
function compact(obj) {
    for (const k of Object.keys(obj))if (obj[k] === undefined) delete obj[k];
    return obj;
}
const overlay = (flag)=>flag ? true : undefined;
const xlocOut = (xloc)=>xloc === 'bar_time' || xloc === 'pane' ? xloc : undefined;
export function drawingOutputs(bars, timeUnit = 's') {
    const interval = barInterval(bars);
    const msUnit = timeUnit === 'ms' ? 1 : 1000;
    const xTime = (x, xloc)=>xloc === 'pane' ? x : xloc === 'bar_time' ? x / msUnit : barTime(bars, x, interval);
    const ok = (...values)=>values.every(Number.isFinite);
    const lineData = (l)=>{
        const time1 = xTime(l.x1, l.xloc);
        const time2 = xTime(l.x2, l.xloc);
        if (!ok(time1, time2, l.y1, l.y2)) return undefined;
        return compact({
            time1,
            price1: l.y1,
            time2,
            price2: l.y2,
            xloc: xlocOut(l.xloc),
            color: colorOut(l.color),
            width: l.width,
            style: l.style,
            extend: l.extend,
            forceOverlay: overlay(l.force_overlay)
        });
    };
    const labelData = (l)=>{
        const time = xTime(l.x, l.xloc);
        const yloc = l.xloc === 'pane' ? 'price' : l.yloc;
        if (!ok(time) || yloc === 'price' && !ok(l.y)) return undefined;
        return compact({
            time,
            price: l.y,
            xloc: xlocOut(l.xloc),
            text: l.text ?? '',
            color: colorOut(l.color),
            textColor: colorOut(l.textcolor),
            style: l.style,
            size: l.size,
            yloc,
            textAlign: l.textalign,
            tooltip: l.tooltip,
            fontFamily: l.text_font_family,
            textFormatting: l.text_formatting,
            forceOverlay: overlay(l.force_overlay)
        });
    };
    const boxData = (b)=>{
        const time1 = xTime(b.left, b.xloc);
        const time2 = xTime(b.right, b.xloc);
        if (!ok(time1, time2, b.top, b.bottom)) return undefined;
        return compact({
            time1,
            price1: b.top,
            time2,
            price2: b.bottom,
            xloc: xlocOut(b.xloc),
            bgColor: colorOut(b.bgcolor),
            borderColor: colorOut(b.border_color),
            borderWidth: b.border_width,
            borderStyle: b.border_style,
            text: b.text,
            textColor: colorOut(b.text_color),
            textSize: b.text_size,
            textHAlign: b.text_halign,
            textVAlign: b.text_valign,
            textWrap: b.text_wrap,
            fontFamily: b.text_font_family,
            textFormatting: b.text_formatting,
            extend: b.extend,
            forceOverlay: overlay(b.force_overlay)
        });
    };
    const polylineData = (p)=>{
        const points = [];
        for (const point of p.points){
            const x = p.xloc === 'bar_time' ? point.time : point.index;
            const time = x === null ? NaN : xTime(x, p.xloc);
            if (ok(time, point.price)) points.push({
                time,
                price: point.price
            });
        }
        if (points.length === 0) return undefined;
        return compact({
            points,
            xloc: xlocOut(p.xloc),
            curved: p.curved,
            closed: p.closed,
            lineColor: colorOut(p.line_color),
            fillColor: p.fill_color === null ? undefined : colorOut(p.fill_color),
            lineStyle: p.line_style,
            lineWidth: p.line_width,
            forceOverlay: overlay(p.force_overlay)
        });
    };
    const tableData = (t)=>{
        const cells = [];
        for (const [key, c] of t.cells ?? []){
            const [column, row] = key.split(',').map(Number);
            cells.push(compact({
                row,
                column,
                text: c.text ?? '',
                bgColor: colorOut(c.bgcolor),
                textColor: colorOut(c.text_color),
                textSize: c.text_size,
                width: c.width,
                height: c.height,
                textHAlign: c.text_halign,
                textVAlign: c.text_valign,
                tooltip: c.tooltip,
                fontFamily: c.text_font_family,
                textFormatting: c.text_formatting
            }));
        }
        cells.sort((a, b)=>a.row - b.row || a.column - b.column);
        const merges = (t.merges ?? []).map((m)=>({
                startColumn: m.start_column,
                startRow: m.start_row,
                endColumn: m.end_column,
                endRow: m.end_row
            }));
        return compact({
            position: t.position,
            columns: t.columns,
            rows: t.rows,
            cells,
            merges: merges.length ? merges : undefined,
            bgColor: colorOut(t.bgcolor),
            frameColor: colorOut(t.frame_color),
            frameWidth: t.frame_width,
            borderColor: colorOut(t.border_color),
            borderWidth: t.border_width,
            forceOverlay: overlay(t.force_overlay)
        });
    };
    const convert = (items, fn)=>{
        const out = [];
        for (const item of items){
            const r = fn(item);
            if (r !== undefined) out.push(r);
        }
        return out.length ? out : undefined;
    };
    return {
        labels: convert(all('label'), labelData),
        lines: convert(all('line'), lineData),
        boxes: convert(all('box'), boxData),
        linefills: convert(all('linefill'), (f)=>{
            const line1 = lineData(f.line1);
            const line2 = lineData(f.line2);
            return line1 && line2 ? compact({
                line1,
                line2,
                color: colorOut(f.color)
            }) : undefined;
        }),
        polylines: convert(all('polyline'), polylineData),
        tables: convert(all('table'), tableData)
    };
}
