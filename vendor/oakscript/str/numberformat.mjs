import { javaFixedDigits, pow5, trimZeros } from './floatingdecimal.mjs';
const patterns = new Map();
function subpatternSplit(pattern) {
    let quoted = false;
    for(let i = 0; i < pattern.length; i++){
        if (pattern[i] === "'") quoted = !quoted;
        else if (pattern[i] === ';' && !quoted) return i;
    }
    return -1;
}
function parsePattern(pattern) {
    const cached = patterns.get(pattern);
    if (cached) return cached;
    const semi = subpatternSplit(pattern);
    if (semi !== -1) {
        const neg = parsePattern(pattern.slice(semi + 1));
        const parsed = {
            ...parsePattern(pattern.slice(0, semi)),
            negPrefix: neg.prefix,
            negSuffix: neg.suffix
        };
        patterns.set(pattern, parsed);
        return parsed;
    }
    let prefix = '';
    let suffix = '';
    let number = '';
    let percent = false;
    let phase = 'prefix';
    for(let i = 0; i < pattern.length; i++){
        const ch = pattern[i];
        let literal;
        if (ch === "'") {
            const end = pattern.indexOf("'", i + 1);
            if (end === i + 1) {
                literal = "'";
                i = end;
            } else {
                literal = pattern.slice(i + 1, end === -1 ? undefined : end);
                i = end === -1 ? pattern.length : end;
            }
        } else if (phase !== 'suffix' && ('#0,.'.includes(ch) || phase === 'number' && ch === 'E')) {
            phase = 'number';
            number += ch;
            continue;
        } else {
            if (ch === '%') percent = true;
            literal = ch;
        }
        if (phase === 'number') phase = 'suffix';
        if (phase === 'prefix') prefix += literal;
        else suffix += literal;
    }
    const [mantissa = '', exp] = number.split('E');
    const [intPart = '', fracPart = ''] = mantissa.split('.');
    const lastComma = intPart.lastIndexOf(',');
    const parsed = {
        prefix,
        suffix,
        negPrefix: null,
        negSuffix: null,
        minInt: !mantissa.includes('0') && mantissa.includes('.') ? 1 : [
            ...intPart
        ].filter((c)=>c === '0').length,
        minFrac: [
            ...fracPart
        ].filter((c)=>c === '0').length,
        maxFrac: [
            ...fracPart
        ].filter((c)=>c === '0' || c === '#').length,
        grouping: lastComma === -1 ? 0 : intPart.length - lastComma - 1,
        percent,
        exponent: exp === undefined ? null : exp.length,
        hasDigits: /[0#]/.test(mantissa)
    };
    patterns.set(pattern, parsed);
    return parsed;
}
function shortestDigits(x) {
    const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(x)));
    const all = m[1] + (m[2] ?? '');
    let intLen = m[1].length + Number(m[3] ?? 0);
    const lead = all.length - all.replace(/^0+/, '').length;
    intLen -= lead;
    const digits = all.slice(lead).replace(/0+$/, '');
    return {
        digits,
        intLen: digits ? intLen : 0
    };
}
const bitsView = new DataView(new ArrayBuffer(8));
function exactDigits(x) {
    const abs = Math.abs(x);
    if (abs === 0) return {
        digits: '',
        intLen: 0
    };
    if (Number.isSafeInteger(abs)) {
        const str = String(abs);
        return {
            digits: trimZeros(str),
            intLen: str.length
        };
    }
    bitsView.setFloat64(0, abs);
    const bits = bitsView.getBigUint64(0);
    const expBits = Number(bits >> 52n & 0x7ffn);
    let mant = bits & 0xfffffffffffffn;
    const e2 = expBits === 0 ? -1074 : expBits - 1075;
    if (expBits !== 0) mant |= 1n << 52n;
    const str = (e2 >= 0 ? mant << BigInt(e2) : mant * pow5(-e2)).toString();
    return {
        digits: trimZeros(str),
        intLen: str.length - Math.max(0, -e2)
    };
}
function roundDigits(d, frac, mode) {
    const keep = d.intLen + frac;
    if (keep >= d.digits.length) return d;
    if (keep < 0) return {
        digits: '',
        intLen: 0
    };
    const first = d.digits.charCodeAt(keep) - 48;
    let up;
    if (mode !== 'halfEvenExact') up = first >= 5;
    else if (first !== 5) up = first > 5;
    else if (d.digits.length > keep + 1) up = true;
    else up = keep > 0 && (d.digits.charCodeAt(keep - 1) - 48) % 2 === 1;
    let kept = d.digits.slice(0, keep);
    let intLen = d.intLen;
    if (up) {
        const n = (BigInt(kept || '0') + 1n).toString();
        if (n.length > kept.length) intLen += 1;
        kept = n;
    }
    kept = kept.replace(/0+$/, '');
    return {
        digits: kept,
        intLen: kept ? intLen : 0
    };
}
function group(int, size) {
    if (!size || int.length <= size) return int;
    const parts = [];
    for(let end = int.length; end > 0; end -= size)parts.unshift(int.slice(Math.max(0, end - size), end));
    return parts.join(',');
}
function layout(d, p) {
    let int = d.intLen > 0 ? d.digits.slice(0, d.intLen).padEnd(d.intLen, '0') : '';
    int = int.replace(/^0+/, '').padStart(p.minInt, '0');
    let frac = d.intLen < 0 ? '0'.repeat(-d.intLen) + d.digits : d.digits.slice(Math.max(0, d.intLen));
    frac = frac.slice(0, p.maxFrac).replace(/0+$/, '').padEnd(p.minFrac, '0');
    if (!int && !frac) int = '0';
    return group(int, p.grouping) + (frac ? '.' + frac : '');
}
const formatted = new Map();
let formattedCount = 0;
const FORMATTED_KEPT = 100_000;
export function formatNumber(value, pattern, mode) {
    if (Number.isNaN(value) || Object.is(value, -0)) return format(value, pattern, mode);
    let byPattern = formatted.get(mode);
    if (byPattern === undefined) formatted.set(mode, byPattern = new Map());
    let byValue = byPattern.get(pattern);
    if (byValue === undefined) byPattern.set(pattern, byValue = new Map());
    let text = byValue.get(value);
    if (text === undefined) {
        text = format(value, pattern, mode);
        if (formattedCount >= FORMATTED_KEPT) {
            formatted.clear();
            formattedCount = 0;
            formatted.set(mode, byPattern = new Map());
            byPattern.set(pattern, byValue = new Map());
        }
        byValue.set(value, text);
        formattedCount++;
    }
    return text;
}
function format(value, pattern, mode) {
    if (Number.isNaN(value)) return 'NaN';
    const p = parsePattern(pattern);
    if (!Number.isFinite(value)) return affixes(p, value < 0, '∞');
    const x = p.percent ? value * 100 : value;
    const toDigits = mode === 'halfUpShortest' ? shortestDigits : exactDigits;
    let body;
    let isZero;
    if (p.exponent !== null) {
        const rounded = roundDigits(toDigits(x), p.maxFrac, mode);
        const intDigits = Math.max(p.minInt, 1);
        isZero = rounded.digits === '';
        let exponent = isZero ? 0 : rounded.intLen - intDigits;
        let mant = roundDigits({
            digits: rounded.digits,
            intLen: isZero ? 0 : intDigits
        }, p.maxFrac, mode);
        if (mant.intLen > intDigits) {
            exponent += 1;
            mant = {
                digits: mant.digits,
                intLen: intDigits
            };
        }
        const e = String(Math.abs(exponent)).padStart(p.exponent, '0');
        body = layout(mant, p) + 'E' + (exponent < 0 ? '-' : '') + e;
    } else {
        const frac = !p.hasDigits ? 0 : Math.abs(x) >= 1e-3 ? Math.min(p.maxFrac, 16) : p.maxFrac;
        const rounded = mode === 'halfEvenConverted' ? javaFixedDigits(x, frac) : roundDigits(toDigits(x), frac, mode);
        isZero = rounded.digits === '';
        body = p.hasDigits ? layout(rounded, p) : layout(rounded, {
            ...p,
            minInt: 0,
            maxFrac: 0,
            minFrac: 0
        });
    }
    return affixes(p, x < 0 && (!isZero || !p.hasDigits || p.percent), body);
}
function affixes(p, negative, body) {
    if (!negative) return p.prefix + body + p.suffix;
    if (p.negPrefix === null) return '-' + p.prefix + body + p.suffix;
    return p.negPrefix + body + p.negSuffix;
}
export function tickScale(mintick, pricescale) {
    if (pricescale === undefined) {
        const m = /^\d+(?:\.(\d+))?(?:e-(\d+))?$/.exec(String(mintick));
        pricescale = Number(`1e${m ? (m[1]?.length ?? 0) + Number(m[2] ?? 0) : 0}`);
    }
    return [
        Math.round(mintick * pricescale),
        pricescale
    ];
}
