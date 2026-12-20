const EXP_SHIFT = 52;
const MAX_SMALL_BIN_EXP = 62;
const MIN_SMALL_BIN_EXP = -21;
const N_5_BITS = [
    0,
    3,
    5,
    7,
    10,
    12,
    14,
    17,
    19,
    21,
    24,
    26,
    28,
    31,
    33,
    35,
    38,
    40,
    42,
    45,
    47,
    49,
    52,
    54,
    56,
    59,
    61
];
const INSIGNIFICANT_DIGITS = [
    0,
    0,
    0,
    0,
    1,
    1,
    1,
    2,
    2,
    2,
    3,
    3,
    3,
    3,
    4,
    4,
    4,
    5,
    5,
    5,
    6,
    6,
    6,
    6,
    7,
    7,
    7,
    8,
    8,
    8,
    9,
    9,
    9,
    9,
    10,
    10,
    10,
    11,
    11,
    11,
    12,
    12,
    12,
    12,
    13,
    13,
    13,
    14,
    14,
    14,
    15,
    15,
    15,
    15,
    16,
    16,
    16,
    17,
    17,
    17,
    18,
    18,
    18,
    19
];
const LONG_5_POW_LENGTH = 27;
const view = new DataView(new ArrayBuffer(8));
const int32 = (v)=>BigInt.asIntN(32, v);
const int64 = (v)=>BigInt.asIntN(64, v);
const powersOf5 = [
    1n
];
export function pow5(k) {
    while(powersOf5.length <= k)powersOf5.push(powersOf5[powersOf5.length - 1] * 5n);
    return powersOf5[k];
}
export function trimZeros(s) {
    let end = s.length;
    while(end > 0 && s.charCodeAt(end - 1) === 48)end--;
    return s.slice(0, end);
}
function trailingZeros(v) {
    let x = Number(v);
    let n = 0;
    while(x % 2 === 0){
        x /= 2;
        n++;
    }
    return n;
}
function estimateDecExp(fractBits, binExp) {
    view.setBigUint64(0, 1023n << 52n | fractBits & 0xfffffffffffffn);
    const d2 = view.getFloat64(0);
    const d = (d2 - 1.5) * 0.289529654 + 0.176091259 + binExp * 0.301029995663981;
    const r = Math.trunc(d);
    return d < 0 && r !== d ? r - 1 : r;
}
export function convertDouble(x) {
    view.setFloat64(0, Math.abs(x));
    const bits = view.getBigUint64(0);
    let fractBits = bits & 0xfffffffffffffn;
    let binExp = Number(bits >> 52n & 0x7ffn);
    if (binExp === 0 && fractBits === 0n) return {
        digits: '0',
        decExponent: 1,
        roundedUp: false,
        exact: false
    };
    let nSignificantBits;
    if (binExp === 0) {
        const leadingZeros = 64 - fractBits.toString(2).length;
        const shift = leadingZeros - (63 - EXP_SHIFT);
        fractBits <<= BigInt(shift);
        binExp = 1 - shift;
        nSignificantBits = 64 - leadingZeros;
    } else {
        fractBits |= 1n << 52n;
        nSignificantBits = EXP_SHIFT + 1;
    }
    binExp -= 1023;
    const tailZeros = trailingZeros(fractBits);
    const nFractBits = EXP_SHIFT + 1 - tailZeros;
    const nTinyBits = Math.max(0, nFractBits - binExp - 1);
    if (binExp <= MAX_SMALL_BIN_EXP && binExp >= MIN_SMALL_BIN_EXP && nTinyBits < LONG_5_POW_LENGTH && nFractBits + N_5_BITS[nTinyBits] < 64 && nTinyBits === 0) {
        const p2 = binExp - nSignificantBits - 1;
        const insignificant = binExp > nSignificantBits && p2 > 1 && p2 < INSIGNIFICANT_DIGITS.length ? INSIGNIFICANT_DIGITS[p2] : 0;
        let lvalue = binExp >= EXP_SHIFT ? fractBits << BigInt(binExp - EXP_SHIFT) : fractBits >> BigInt(EXP_SHIFT - binExp);
        if (insignificant !== 0) {
            const pow10 = 10n ** BigInt(insignificant);
            const residue = lvalue % pow10;
            lvalue /= pow10;
            if (residue >= pow10 >> 1n) lvalue++;
        }
        const s = lvalue.toString();
        return {
            digits: trimZeros(s),
            decExponent: insignificant + s.length,
            roundedUp: false,
            exact: false
        };
    }
    let decExp = estimateDecExp(fractBits, binExp);
    const B5 = Math.max(0, -decExp);
    let B2 = B5 + nTinyBits + binExp;
    const S5 = Math.max(0, decExp);
    let S2 = S5 + nTinyBits;
    const M5 = B5;
    let M2 = B2 - nSignificantBits;
    fractBits >>= BigInt(tailZeros);
    B2 -= nFractBits - 1;
    const common2factor = Math.min(B2, S2);
    B2 -= common2factor;
    S2 -= common2factor;
    M2 -= common2factor;
    if (nFractBits === 1) M2 -= 1;
    if (M2 < 0) {
        B2 -= M2;
        S2 -= M2;
        M2 = 0;
    }
    const digits = [];
    let low;
    let high;
    let lowDigitDifference;
    let exact;
    const Bbits = nFractBits + B2 + (B5 < N_5_BITS.length ? N_5_BITS[B5] : B5 * 3);
    const tenSbits = S2 + 1 + (S5 + 1 < N_5_BITS.length ? N_5_BITS[S5 + 1] : (S5 + 1) * 3);
    const minTwo = decExp < -3 || decExp >= 8;
    if (Bbits < 64 && tenSbits < 64) {
        const wrap = Bbits < 32 && tenSbits < 32 ? int32 : int64;
        let b = wrap(fractBits * pow5(B5) << BigInt(B2));
        const s = wrap(pow5(S5) << BigInt(S2));
        let m = wrap(pow5(M5) << BigInt(M2));
        const tens = wrap(s * 10n);
        let q = Number(b / s);
        b = wrap(10n * (b % s));
        m = wrap(m * 10n);
        low = b < m;
        high = wrap(b + m) > tens;
        if (q === 0 && !high) decExp--;
        else digits.push(q);
        if (minTwo) high = low = false;
        while(!low && !high){
            q = Number(b / s);
            b = wrap(10n * (b % s));
            m = wrap(m * 10n);
            if (m > 0n) {
                low = b < m;
                high = wrap(b + m) > tens;
            } else {
                low = true;
                high = true;
            }
            digits.push(q);
        }
        lowDigitDifference = wrap((b << 1n) - tens);
        exact = b === 0n;
    } else {
        let b = fractBits * pow5(B5) << BigInt(B2);
        const s = pow5(S5) << BigInt(S2);
        let m = pow5(M5 + 1) << BigInt(M2 + 1);
        const tens = s * 10n;
        let q = Number(b / s);
        b = b % s * 10n;
        low = b < m;
        high = b + m >= tens;
        if (q === 0 && !high) decExp--;
        else digits.push(q);
        if (minTwo) high = low = false;
        while(!low && !high){
            q = Number(b / s);
            b = b % s * 10n;
            m *= 10n;
            low = b < m;
            high = b + m >= tens;
            digits.push(q);
        }
        lowDigitDifference = high && low ? (b << 1n) - tens : 0n;
        exact = b === 0n;
    }
    let decExponent = decExp + 1;
    let roundedUp = false;
    const roundup = ()=>{
        let i = digits.length - 1;
        while(digits[i] === 9 && i > 0)digits[i--] = 0;
        if (digits[i] === 9) {
            decExponent += 1;
            digits[0] = 1;
            return;
        }
        digits[i] += 1;
        roundedUp = true;
    };
    if (high) {
        if (!low) roundup();
        else if (lowDigitDifference === 0n) {
            if (digits[digits.length - 1] % 2 !== 0) roundup();
        } else if (lowDigitDifference > 0n) roundup();
    }
    const text = trimZeros(digits.join(''));
    return {
        digits: text || '0',
        decExponent,
        roundedUp,
        exact
    };
}
export function javaFixedDigits(x, maxFrac) {
    if (x === 0) return {
        digits: '',
        intLen: 0
    };
    const c = convertDouble(x);
    const digits = [
        ...c.digits
    ].map(Number);
    let decimalAt = c.decExponent;
    const n = digits.length;
    if (decimalAt > 0 && decimalAt < 8) {
        if (n <= decimalAt) digits.push(...Array(decimalAt - n + 1).fill(0));
    } else if (decimalAt <= -3 || decimalAt >= 8) {
        if (n === 1) digits.push(0);
    }
    let count = digits.length;
    const shouldRoundUp = (keep)=>{
        if (keep >= count) return false;
        if (digits[keep] > 5) return true;
        if (digits[keep] !== 5) return false;
        if (keep === count - 1) {
            if (c.exact) return keep > 0 && digits[keep - 1] % 2 !== 0;
            return !c.roundedUp;
        }
        for(let i = keep + 1; i < count; i++)if (digits[i] !== 0) return true;
        return false;
    };
    if (-decimalAt > maxFrac) return {
        digits: '',
        intLen: 0
    };
    if (-decimalAt === maxFrac) {
        return shouldRoundUp(0) ? {
            digits: '1',
            intLen: decimalAt + 1
        } : {
            digits: '',
            intLen: 0
        };
    }
    while(count > 1 && digits[count - 1] === 0)count--;
    let keep = maxFrac + decimalAt;
    if (keep >= 0 && keep < count) {
        if (shouldRoundUp(keep)) {
            do {
                keep--;
                if (keep < 0) {
                    digits[0] = 1;
                    decimalAt++;
                    keep = 0;
                    break;
                }
                digits[keep] += 1;
            }while (digits[keep] > 9)
            keep++;
        }
        count = keep;
        while(count > 1 && digits[count - 1] === 0)count--;
    }
    const text = trimZeros(digits.slice(0, count).join(''));
    return {
        digits: text,
        intLen: text ? decimalAt : 0
    };
}
