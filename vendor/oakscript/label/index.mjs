import { all as allDrawings, checkBarIndex, isDeleted, register, remove } from '../drawing/registry.mjs';
export function new_label(...args) {
    let x, y, rest;
    if (typeof args[0] === 'object' && args[0] !== null) {
        const point = args[0];
        rest = args.slice(1);
        x = pointX(point, rest[1] ?? 'bar_index');
        y = point.price;
    } else {
        [x, y] = args;
        rest = args.slice(2);
    }
    const [text, xloc, yloc, labelColor, style, textcolor, size, textalign, tooltip, text_font_family, force_overlay, text_formatting] = rest;
    x = checkBarIndex('label.new', 'x', x, xloc);
    return register('label', {
        x,
        y,
        xloc: xloc ?? 'bar_index',
        yloc: yloc ?? 'price',
        text: text ?? '',
        tooltip,
        color: labelColor,
        style,
        textcolor,
        size,
        textalign,
        text_font_family,
        force_overlay: force_overlay ?? false,
        text_formatting
    });
}
export function get_x(id) {
    return id.x;
}
export function get_y(id) {
    return id.y;
}
export function get_text(id) {
    return id.text;
}
export function copy(id) {
    return register('label', {
        ...id
    });
}
export function set_x(id, x) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('label.set_x', 'x', x, id.xloc);
    id.x = x;
    return id;
}
export function set_y(id, y) {
    if (isDeleted(id)) return id;
    id.y = y;
    return id;
}
export function set_xy(id, x, y) {
    if (isDeleted(id)) return id;
    x = checkBarIndex('label.set_x', 'x', x, id.xloc);
    id.x = x;
    id.y = y;
    return id;
}
export function set_xloc(id, x, xloc) {
    if (isDeleted(id)) return id;
    id.x = x;
    id.xloc = xloc;
    return id;
}
export function set_yloc(id, yloc) {
    if (isDeleted(id)) return id;
    id.yloc = yloc;
    return id;
}
export function set_text(id, text) {
    if (isDeleted(id)) return id;
    id.text = text;
    return id;
}
export function set_tooltip(id, tooltip) {
    if (isDeleted(id)) return id;
    id.tooltip = tooltip;
    return id;
}
export function set_color(id, labelColor) {
    if (isDeleted(id)) return id;
    id.color = labelColor;
    return id;
}
export function set_textcolor(id, textColor) {
    if (isDeleted(id)) return id;
    id.textcolor = textColor;
    return id;
}
export function set_style(id, style) {
    if (isDeleted(id)) return id;
    id.style = style;
    return id;
}
export function set_size(id, size) {
    if (isDeleted(id)) return id;
    id.size = size;
    return id;
}
export function set_textalign(id, align) {
    if (isDeleted(id)) return id;
    id.textalign = align;
    return id;
}
export function set_text_font_family(id, font) {
    if (isDeleted(id)) return id;
    id.text_font_family = font;
    return id;
}
export function delete_label(id) {
    remove('label', id);
}
function pointX(point, xloc) {
    const x = xloc === 'bar_time' ? point.time : point.index;
    return x ?? NaN;
}
export function all() {
    return allDrawings('label');
}
export function set_point(id, point) {
    if (isDeleted(id)) return id;
    id.x = pointX(point, id.xloc);
    id.y = point.price;
    return id;
}
export function set_text_formatting(id, formatting) {
    if (isDeleted(id)) return id;
    id.text_formatting = formatting;
    return id;
}
export { new_label as new };
export { delete_label as delete };
