import { formatNumber } from './numberformat.mjs';
import { formatDate } from './dateformat.mjs';
const DATE_STYLES = {
    short: 'M/d/yy',
    medium: 'MMM d, yyyy',
    long: 'MMMM d, yyyy',
    full: 'EEEE, MMMM d, yyyy'
};
const TIME_STYLES = {
    short: 'h:mm a',
    medium: 'h:mm:ss a',
    long: 'h:mm:ss a z',
    full: 'h:mm:ss a z'
};
function number(value, pattern) {
    return typeof value === 'number' ? formatNumber(value, pattern, 'halfEvenExact') : String(value);
}
function choice(value, spec) {
    const options = spec.split('|').map((part)=>{
        const m = /^\s*(-?[\d.]+|-?∞)\s*([#<≤])(.*)$/.exec(part);
        if (!m) throw new SyntaxError(`Invalid choice format "${spec}"`);
        const limit = m[1].includes('∞') ? m[1].startsWith('-') ? -Infinity : Infinity : Number(m[1]);
        return {
            limit: m[2] === '<' ? limit + Number.EPSILON * Math.max(1, Math.abs(limit)) : limit,
            text: m[3]
        };
    });
    let chosen = options[0];
    for (const o of options)if (value >= o.limit) chosen = o;
    return chosen.text;
}
function formatArgument(value, type, style, timezone) {
    if (value === undefined) return '';
    if (!type) {
        if (Array.isArray(value)) return '[' + value.map((v)=>v == null ? 'NaN' : String(v)).join(', ') + ']';
        return typeof value === 'number' ? number(value, '#,##0.###') : String(value);
    }
    switch(type.trim()){
        case 'number':
            {
                const s = style?.trim();
                if (!s) return number(value, '#,##0.###');
                if (s === 'integer') return number(value, '#,##0');
                if (s === 'percent') return number(value, '#,##0%');
                if (s === 'currency') return number(value, "'$'#,##0.00");
                return number(value, style);
            }
        case 'date':
        case 'time':
            {
                const styles = type.trim() === 'date' ? DATE_STYLES : TIME_STYLES;
                const s = style?.trim() ?? 'medium';
                return formatDate(Number(value), styles[s] ?? style, typeof timezone === 'function' ? timezone() : timezone);
            }
        case 'choice':
            return choice(Number(value), style ?? '');
        default:
            throw new SyntaxError(`Unknown format type "${type}"`);
    }
}
const templates = new Map();
const MAX_TEMPLATES = 1000;
function parseTemplate(pattern) {
    const cached = templates.get(pattern);
    if (cached) return cached;
    const parts = [];
    let text = '';
    for(let i = 0; i < pattern.length;){
        const ch = pattern[i];
        if (ch === "'") {
            if (pattern[i + 1] === "'") {
                text += "'";
                i += 2;
                continue;
            }
            const end = pattern.indexOf("'", i + 1);
            text += pattern.slice(i + 1, end === -1 ? undefined : end);
            i = end === -1 ? pattern.length : end + 1;
            continue;
        }
        if (ch !== '{') {
            text += ch;
            i++;
            continue;
        }
        let depth = 1;
        let j = i + 1;
        let inQuote = false;
        for(; j < pattern.length && depth > 0; j++){
            const c = pattern[j];
            if (c === "'") inQuote = !inQuote;
            else if (!inQuote && c === '{') depth++;
            else if (!inQuote && c === '}') depth--;
        }
        const inner = pattern.slice(i + 1, j - 1);
        const [index = '', type, ...rest] = inner.split(',');
        if (text) parts.push(text);
        text = '';
        parts.push({
            inner,
            index: Number(index.trim()),
            type,
            style: rest.length ? rest.join(',') : undefined
        });
        i = j;
    }
    if (text) parts.push(text);
    if (templates.size >= MAX_TEMPLATES) templates.clear();
    templates.set(pattern, parts);
    return parts;
}
export function formatMessage(pattern, args, timezone) {
    let out = '';
    for (const part of parseTemplate(pattern)){
        if (typeof part === 'string') out += part;
        else {
            const n = part.index;
            out += n < args.length ? formatArgument(args[n], part.type, part.style, timezone) : `{${part.inner}}`;
        }
    }
    return out;
}
