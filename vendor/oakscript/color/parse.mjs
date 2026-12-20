const BLACK = {
    r: 0,
    g: 0,
    b: 0,
    a: 1
};
const parsed = new Map();
const PARSED_KEPT = 4096;
export function parseColor(clr) {
    if (typeof clr !== 'string') return BLACK;
    let p = parsed.get(clr);
    if (p === undefined) {
        p = parseText(clr);
        if (parsed.size >= PARSED_KEPT) parsed.clear();
        parsed.set(clr, p);
    }
    return p;
}
function parseText(clr) {
    {
        const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(clr.trim());
        if (hex) {
            let digits = hex[1];
            if (digits.length <= 4) digits = [
                ...digits
            ].map((c)=>c + c).join('');
            const byte = (k)=>parseInt(digits.slice(k, k + 2), 16);
            return {
                r: byte(0),
                g: byte(2),
                b: byte(4),
                a: digits.length === 8 ? byte(6) / 255 : 1
            };
        }
        const match = clr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
        if (match) {
            return {
                r: parseInt(match[1]),
                g: parseInt(match[2]),
                b: parseInt(match[3]),
                a: match[4] ? parseFloat(match[4]) : 1
            };
        }
    }
    return BLACK;
}
export const alphaByte = (a)=>Math.round(a * 255);
export function inputColorDefault(defval) {
    if (typeof defval !== 'string') return defval;
    const p = parseColor(defval);
    const hex = defval.trim().startsWith('#');
    const stored = hex ? Math.round(p.a * 100) / 100 : Math.ceil(Math.round(p.a * 100 * 1e6) / 1e6) / 100;
    const byte = alphaByte(stored);
    if (byte === alphaByte(p.a)) return defval;
    return byte === 255 ? `rgb(${p.r}, ${p.g}, ${p.b})` : `rgba(${p.r}, ${p.g}, ${p.b}, ${byte / 255})`;
}
