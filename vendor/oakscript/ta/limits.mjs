export const MAX_WINDOW_LENGTH = 15000;
export const MAX_SUM_LENGTH = 5000;
export const SUM_FUNCTIONS = {
    'math.sum': 'sum',
    'ta.sma': 'sma',
    'ta.variance': 'variance',
    'ta.stdev': 'stdev->variance',
    'ta.bb': 'bb->sma'
};
export function windowError(name, length, bar, max = MAX_WINDOW_LENGTH) {
    const fn = name.split('->').map((part)=>`'${part}'`).join('->');
    return (bar === undefined ? '' : `Error on bar ${bar}: `) + `The ${fn} function references too many historical candles (${length}), the limit is ${max}.`;
}
export function checkWindowLength(name, length, bar, max = MAX_WINDOW_LENGTH) {
    const len = Math.trunc(length);
    if (len <= 0) throw new Error(lengthError(name, len, bar));
    if (len > max) throw new Error(windowError(name, len, bar, max));
}
export function checkSumLength(name, length, bar) {
    const fn = SUM_FUNCTIONS[name];
    if (fn === undefined) return;
    checkPositiveLength(name === 'ta.bb' ? 'bb' : fn, length, bar);
    checkWindowLength(fn, length, bar, MAX_SUM_LENGTH);
}
export function lengthError(name, value, bar, arg = 'length') {
    const fn = name.split('->').map((part)=>`'${part}'`).join('->');
    const text = Number.isInteger(value) ? value.toFixed(1) : String(value);
    return (bar === undefined ? '' : `Error on bar ${bar}: `) + `Invalid value of the '${arg}' argument (${text}) in the ${fn} function. It must be > 0.`;
}
export function checkPositiveLength(name, length, bar, arg = 'length') {
    const len = Math.trunc(length);
    if (len <= 0) throw new Error(lengthError(name, len, bar, arg));
}
