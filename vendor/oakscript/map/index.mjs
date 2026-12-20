export const MAX_SIZE = 50_000;
function tooLarge(size) {
    return new RangeError(`A map cannot have more than ${MAX_SIZE} key-value pairs. The current size is ${size}.`);
}
export function new_map() {
    return new Map();
}
export function put(id, key, value) {
    const previous = id.get(key);
    if (!id.has(key) && id.size >= MAX_SIZE) throw tooLarge(id.size + 1);
    id.set(key, value);
    return previous;
}
export function put_all(id, id2) {
    let size = id.size;
    for (const key of id2.keys())if (!id.has(key)) size++;
    if (size > MAX_SIZE) throw tooLarge(size);
    for (const [key, value] of id2)id.set(key, value);
}
export function get(id, key) {
    return id.get(key);
}
export function contains(id, key) {
    return id.has(key);
}
export function remove(id, key) {
    const value = id.get(key);
    id.delete(key);
    return value;
}
export function size(id) {
    return id.size;
}
export function clear(id) {
    id.clear();
}
export function keys(id) {
    return [
        ...id.keys()
    ];
}
export function values(id) {
    return [
        ...id.values()
    ];
}
export function copy(id) {
    return new Map(id);
}
