export function new_point(time, index, price) {
    return {
        time,
        index,
        price
    };
}
export function from_time(time, price) {
    return {
        time,
        index: null,
        price
    };
}
export function from_index(index, price) {
    return {
        time: null,
        index,
        price
    };
}
export function copy(point) {
    return {
        time: point.time,
        index: point.index,
        price: point.price
    };
}
export { new_point as new };
