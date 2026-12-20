import { all as allDrawings, checkBarIndex, isDeleted, register, remove } from '../drawing/registry.mjs';
export function new_line(...args) {
    let x1, y1, x2, y2, rest;
    if (typeof args[0] === 'object' && args[0] !== null) {
        const [p1, p2, ...others] = args;
        const xloc = others[0] ?? 'bar_index';
        [x1, y1, x2, y2, rest] = [
            pointX(p1, xloc),
            p1.price,
            pointX(p2, xloc),
            p2.price,
            others
        ];
    } else {
        [x1, y1, x2, y2] = args;
        rest = args.slice(4);
    }
    const [xloc, extend, lineColor, style, width, force_overlay] = rest;
    x1 = checkBarIndex('line.new', 'x1', x1, xloc);
    x2 = checkBarIndex('line.new', 'x2', x2, xloc);
    return register('line', {
        x1,
        y1,
        x2,
        y2,
        xloc: xloc ?? 'bar_index',
        extend: extend ?? 'none',
        color: lineColor,
        style: style || 'solid',
        width: width ?? 1,
        force_overlay: force_overlay ?? false
    });
}
export function get_price(id, x) {
    const { x1, y1, x2, y2, xloc } = id;
    if (xloc !== 'bar_index') {
        throw new Error("'line.get_price' must be used with lines created using 'xloc=xloc.bar_index'.");
    }
    if (x2 === x1) return NaN;
    return y1 + (y2 - y1) * (x - x1) / (x2 - x1);
}
export function get_x1(id) {
    return id.x1;
}
export function get_x2(id) {
    return id.x2;
}
export function get_y1(id) {
    return id.y1;
}
export function get_y2(id) {
    return id.y2;
}
export function copy(id) {
    return register('line', {
        ...id
    });
}
export function set_x1(id, x) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('line.set_x***', 'x1', x, id.xloc);
    id.x1 = x;
    return id;
}
export function set_x2(id, x) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('line.set_x***', 'x2', x, id.xloc);
    id.x2 = x;
    return id;
}
export function set_y1(id, y) {
    if (isDeleted(id)) return id;
    id.y1 = y;
    return id;
}
export function set_y2(id, y) {
    if (isDeleted(id)) return id;
    id.y2 = y;
    return id;
}
export function set_xy1(id, x, y) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('line.set_x***', 'x1', x, id.xloc);
    id.x1 = x;
    id.y1 = y;
    return id;
}
export function set_xy2(id, x, y) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('line.set_x***', 'x2', x, id.xloc);
    id.x2 = x;
    id.y2 = y;
    return id;
}
export function set_xloc(id, x1, x2, xloc) {
    if (isDeleted(id)) return id;
    id.x1 = x1;
    id.x2 = x2;
    id.xloc = xloc;
    return id;
}
export function set_extend(id, extend) {
    if (isDeleted(id)) return id;
    id.extend = extend;
    return id;
}
export function set_color(id, lineColor) {
    if (isDeleted(id)) return id;
    id.color = lineColor;
    return id;
}
export function set_style(id, style) {
    if (isDeleted(id)) return id;
    id.style = style;
    return id;
}
export function set_width(id, width) {
    if (isDeleted(id)) return id;
    id.width = width;
    return id;
}
export function delete_line(id) {
    remove('line', id);
}
function pointX(point, xloc) {
    const x = xloc === 'bar_time' ? point.time : point.index;
    return x ?? NaN;
}
export function all() {
    return allDrawings('line');
}
export function set_first_point(id, point) {
    if (isDeleted(id)) return id;
    id.x1 = pointX(point, id.xloc);
    id.y1 = point.price;
    return id;
}
export function set_second_point(id, point) {
    if (isDeleted(id)) return id;
    id.x2 = pointX(point, id.xloc);
    id.y2 = point.price;
    return id;
}
export { new_line as new };
export { delete_line as delete };
