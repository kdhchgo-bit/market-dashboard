import { formatNumber, tickScale } from './numberformat.mjs';
import { formatMessage } from './messageformat.mjs';
import { formatDate } from './dateformat.mjs';
export function length(str) {
    return str.length;
}
export function tostring(value, format, mintick, pricescale) {
    if (Array.isArray(value)) return '[' + value.map((v)=>tostring(v, format, mintick, pricescale)).join(', ') + ']';
    if (typeof value !== 'number') return String(value);
    if (Number.isNaN(value)) return format === 'percent' ? 'NaN%' : 'NaN';
    if (!Number.isFinite(value)) {
        if (format === 'mintick') return String(value);
        return format === 'percent' ? 'NaN%' : format === 'volume' ? 'NaNT' : 'NaN';
    }
    if (format === undefined || format === '') {
        if (Math.abs(value) >= 1e21 && Number.isFinite(value)) {
            return String(value).replace('e+', 'E').replace(/\.0+E/, 'E');
        }
        return formatNumber(value, '#.##########', 'halfEvenConverted');
    }
    switch(format){
        case 'percent':
            return formatNumber(value, '0.00', 'halfUpShortest') + '%';
        case 'volume':
            {
                const abs = Math.abs(value);
                for (const [size, unit] of [
                    [
                        1e12,
                        'T'
                    ],
                    [
                        1e9,
                        'B'
                    ],
                    [
                        1e6,
                        'M'
                    ],
                    [
                        1e3,
                        'K'
                    ]
                ]){
                    if (abs >= size) return formatNumber(value / size, '#.###', 'halfUpShortest') + unit;
                }
                return formatNumber(value, '#', 'halfUpShortest');
            }
        case 'mintick':
            {
                if (mintick === undefined) {
                    throw new Error('str.tostring(x, format.mintick) needs the tick size: pass it as str.tostring(x, format.mintick, syminfo.mintick)');
                }
                const [minmove, scale] = tickScale(mintick, pricescale);
                const decimals = Math.floor(Math.log10(scale) + 1e-9);
                const mask = decimals > 0 ? '0.' + '0'.repeat(decimals) : '0';
                if (!(minmove >= 1)) return formatNumber(value, mask, 'halfUpShortest');
                const scaled = Math.abs(value) / (1 / scale);
                let units = Math.trunc(scaled);
                if (scaled - units >= 0.5) units++;
                const ticks = Math.floor((value < 0 ? -units : units) / minmove + 0.5);
                const text = formatNumber(Math.abs(ticks) * minmove / scale, mask, 'halfEvenExact');
                return ticks < 0 ? '-' + text : text;
            }
        default:
            return formatNumber(value, format, 'halfUpShortest');
    }
}
export function tonumber(str) {
    let start = 0;
    let end = str.length;
    while(start < end && str.charCodeAt(start) <= 0x20)start++;
    while(end > start && str.charCodeAt(end - 1) <= 0x20)end--;
    const text = str.slice(start, end);
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
    return parseFloat(text);
}
export function substring(str, begin, end) {
    if (end === null || Number.isNaN(end)) throw new Error('str.substring: the end position is na');
    return str.substring(begin, end);
}
export function upper(str) {
    return str.toUpperCase();
}
export function lower(str) {
    return str.toLowerCase();
}
export function contains(source, str) {
    return source.includes(str);
}
export function pos(source, str) {
    const index = source.indexOf(str);
    return index === -1 ? NaN : index;
}
export function replace(source, target, replacement, occurrence = 0) {
    const n = occurrence === null || Number.isNaN(occurrence) ? 0 : Math.trunc(occurrence);
    if (n < 0) return source;
    let index;
    if (target === '') {
        index = Math.min(n, source.length);
    } else {
        index = -1;
        for(let k = 0; k <= n; k++){
            index = source.indexOf(target, index + 1);
            if (index === -1) return source;
        }
    }
    return source.slice(0, index) + replacement + source.slice(index + target.length);
}
export function replace_all(source, target, replacement) {
    return source.replaceAll(target, replacement);
}
export function split(str, separator) {
    return str === '' ? [
        ''
    ] : str.split(separator);
}
export function concat(...strings) {
    return strings.join('');
}
export function format(formatStr, ...args) {
    return formatMessage(formatStr, args, 'Etc/UTC');
}
export function startswith(source, str) {
    return source.startsWith(str);
}
export function endswith(source, str) {
    return source.endsWith(str);
}
export function charAt(str, pos) {
    return str.charAt(pos);
}
export function trim(str) {
    return str.trim();
}
export function trimLeft(str) {
    return str.trimStart();
}
export function trimRight(str) {
    return str.trimEnd();
}
export function match(source, regex) {
    const found = new RegExp(regex).exec(source);
    return found && found[0] !== '' ? found[0] : null;
}
export function repeat(source, count, separator = '') {
    if (source == null) return null;
    if (!(count > 0)) return null;
    return Array(count).fill(source).join(separator);
}
export function format_time(time, format = "yyyy-MM-dd'T'HH:mm:ssZ", timezone = 'Etc/UTC') {
    return formatDate(time, format, timezone);
}
