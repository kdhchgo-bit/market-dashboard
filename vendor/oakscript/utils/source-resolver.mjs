let resolver = null;
export const BUILTIN_SOURCES = new Set([
    'open',
    'high',
    'low',
    'close',
    'hl2',
    'hlc3',
    'ohlc4',
    'hlcc4',
    'volume'
]);
export function setSourceResolver(fn) {
    resolver = fn;
}
export function externalSource(name) {
    if (!resolver || BUILTIN_SOURCES.has(name)) return null;
    return resolver(name) ?? null;
}
