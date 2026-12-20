import { all as allDrawings, checkBarIndex, isDeleted, register, remove } from '../drawing/registry.mjs';
export function new_box(...args) {
    let left, top, right, bottom, rest;
    if (typeof args[0] === 'object' && args[0] !== null) {
        const [tl, br, ...others] = args;
        const xloc = others[4] ?? 'bar_index';
        [left, top, right, bottom, rest] = [
            pointX(tl, xloc),
            tl.price,
            pointX(br, xloc),
            br.price,
            others
        ];
    } else {
        [left, top, right, bottom] = args;
        rest = args.slice(4);
    }
    const [border_color, border_width, border_style, extend, xloc, bgcolor, text, text_size, text_color, text_halign, text_valign, text_wrap, text_font_family, force_overlay, text_formatting] = rest;
    left = checkBarIndex('box.new', 'left', left, xloc);
    right = checkBarIndex('box.new', 'right', right, xloc);
    return register('box', {
        left,
        top,
        right,
        bottom,
        xloc: xloc ?? 'bar_index',
        extend: extend ?? 'none',
        border_color,
        border_width: border_width ?? 1,
        border_style: border_style || 'solid',
        bgcolor,
        text,
        text_size,
        text_color,
        text_halign,
        text_valign,
        text_wrap,
        text_font_family,
        force_overlay: force_overlay ?? false,
        text_formatting
    });
}
export function get_left(id) {
    return id.left;
}
export function get_right(id) {
    return id.right;
}
export function get_top(id) {
    return id.top;
}
export function get_bottom(id) {
    return id.bottom;
}
export function copy(id) {
    return register('box', {
        ...id
    });
}
export function set_left(id, left) {
    if (isDeleted(id)) return id;
    left = checkBarIndex('box.set_(left*/xloc)', 'left', left, id.xloc);
    id.left = left;
    return id;
}
export function set_right(id, right) {
    if (isDeleted(id)) return id;
    right = checkBarIndex('box.set_(right*/xlock)', 'right', right, id.xloc);
    id.right = right;
    return id;
}
export function set_top(id, top) {
    if (isDeleted(id)) return id;
    id.top = top;
    return id;
}
export function set_bottom(id, bottom) {
    if (isDeleted(id)) return id;
    id.bottom = bottom;
    return id;
}
export function set_lefttop(id, left, top) {
    if (isDeleted(id)) return id;
    left = checkBarIndex('box.set_(left*/xloc)', 'left', left, id.xloc);
    id.left = left;
    id.top = top;
    return id;
}
export function set_rightbottom(id, right, bottom) {
    if (isDeleted(id)) return id;
    right = checkBarIndex('box.set_(right*/xlock)', 'right', right, id.xloc);
    id.right = right;
    id.bottom = bottom;
    return id;
}
export function set_xloc(id, left, right, xloc) {
    if (isDeleted(id)) return id;
    id.left = left;
    id.right = right;
    id.xloc = xloc;
    return id;
}
export function set_extend(id, extend) {
    if (isDeleted(id)) return id;
    id.extend = extend;
    return id;
}
export function set_border_color(id, borderColor) {
    if (isDeleted(id)) return id;
    id.border_color = borderColor;
    return id;
}
export function set_border_width(id, width) {
    if (isDeleted(id)) return id;
    id.border_width = width;
    return id;
}
export function set_border_style(id, style) {
    if (isDeleted(id)) return id;
    id.border_style = style;
    return id;
}
export function set_bgcolor(id, bgColor) {
    if (isDeleted(id)) return id;
    id.bgcolor = bgColor;
    return id;
}
export function set_text(id, text) {
    if (isDeleted(id)) return id;
    id.text = text;
    return id;
}
export function set_text_color(id, textColor) {
    if (isDeleted(id)) return id;
    id.text_color = textColor;
    return id;
}
export function set_text_size(id, size) {
    if (isDeleted(id)) return id;
    id.text_size = size;
    return id;
}
export function set_text_halign(id, align) {
    if (isDeleted(id)) return id;
    id.text_halign = align;
    return id;
}
export function set_text_valign(id, align) {
    if (isDeleted(id)) return id;
    id.text_valign = align;
    return id;
}
export function set_text_wrap(id, wrap) {
    if (isDeleted(id)) return id;
    id.text_wrap = wrap;
    return id;
}
export function set_text_font_family(id, font) {
    if (isDeleted(id)) return id;
    id.text_font_family = font;
    return id;
}
export function delete_box(id) {
    remove('box', id);
}
function pointX(point, xloc) {
    const x = xloc === 'bar_time' ? point.time : point.index;
    return x ?? NaN;
}
export function all() {
    return allDrawings('box');
}
export function set_top_left_point(id, point) {
    if (isDeleted(id)) return id;
    id.left = pointX(point, id.xloc);
    id.top = point.price;
    return id;
}
export function set_bottom_right_point(id, point) {
    if (isDeleted(id)) return id;
    id.right = pointX(point, id.xloc);
    id.bottom = point.price;
    return id;
}
export function set_text_formatting(id, formatting) {
    if (isDeleted(id)) return id;
    id.text_formatting = formatting;
    return id;
}
export { new_box as new };
export { delete_box as delete };
