export const EPSILON = 1e-10;
const valid = (a, b)=>!Number.isNaN(a) && !Number.isNaN(b);
export function eq(a, b) {
    return valid(a, b) && Math.abs(a - b) <= EPSILON;
}
export function ne(a, b) {
    return valid(a, b) && Math.abs(a - b) > EPSILON;
}
export function lt(a, b) {
    return valid(a, b) && b - a > EPSILON;
}
export function le(a, b) {
    return valid(a, b) && a - b <= EPSILON;
}
export function gt(a, b) {
    return valid(a, b) && a - b > EPSILON;
}
export function ge(a, b) {
    return valid(a, b) && b - a <= EPSILON;
}
