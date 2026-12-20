import { Stamped, all as allDrawings, isDeleted, liveFillsOf, register, remove } from '../drawing/registry.mjs';
export function new_linefill(line1, line2, fillColor) {
    if (line1 === null || line1 === undefined || line2 === null || line2 === undefined) return null;
    let found;
    for (const fill of liveFillsOf(line1)){
        const has = (l)=>fill.line1 === l || fill.line2 === l;
        if (has(line2) && (!found || Touched.get(fill) > Touched.get(found))) found = fill;
    }
    if (found) {
        found.color = fillColor;
        Touched.set(found, ++touchCount);
        return found;
    }
    const fill = register('linefill', {
        line1,
        line2,
        color: fillColor
    });
    Touched.set(fill, ++touchCount);
    return fill;
}
class Touched extends Stamped {
    #touch = 0;
    static get(fill) {
        return #touch in fill ? fill.#touch : 0;
    }
    static set(fill, order) {
        if (!(#touch in fill)) new Touched(fill);
        fill.#touch = order;
    }
}
let touchCount = 0;
export function get_line1(id) {
    return id.line1;
}
export function get_line2(id) {
    return id.line2;
}
export function set_color(id, fillColor) {
    if (isDeleted(id)) return id;
    id.color = fillColor;
    return id;
}
export function delete_linefill(id) {
    remove('linefill', id);
}
export function all() {
    return allDrawings('linefill');
}
export { new_linefill as new };
export { delete_linefill as delete };
