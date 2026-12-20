import { all as allDrawings, checkBarIndex, register, remove } from '../drawing/registry.mjs';
let polylineIdCounter = 0;
function generateId() {
    return `polyline_${++polylineIdCounter}`;
}
export function new_polyline(points, curved = false, closed = false, xloc = 'bar_index', line_color = '#2196F3', fill_color = null, line_style = 'solid', line_width = 1, force_overlay = false) {
    if (line_width < 1) {
        console.warn('polyline.new(): line_width must be at least 1. Using 1.');
        line_width = 1;
    }
    if (xloc === 'bar_index') {
        for (const point of points)if (point.index !== null) checkBarIndex('polyline.new', 'points', point.index, xloc);
    }
    const polyline = {
        id: generateId(),
        points: [
            ...points
        ],
        curved,
        closed,
        xloc,
        line_color,
        fill_color,
        line_style,
        line_width,
        force_overlay
    };
    return register('polyline', polyline);
}
export function delete_polyline(id) {
    remove('polyline', id);
}
export function get_all() {
    return allDrawings('polyline');
}
export function all() {
    return allDrawings('polyline');
}
export function clear_all() {
    for (const p of allDrawings('polyline'))remove('polyline', p);
}
export function reset_id_counter() {
    polylineIdCounter = 0;
}
export { new_polyline as new };
export { delete_polyline as delete };
