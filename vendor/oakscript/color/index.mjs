import { alphaByte, parseColor } from './parse.mjs';
const channel = (v)=>v === null || v === undefined || Number.isNaN(v) ? 0 : Math.max(0, Math.min(255, Math.trunc(v)));
const alphaOf = (transp)=>transp === null || Number.isNaN(transp) ? 0 : 1 - Math.max(0, Math.min(100, transp)) / 100;
export function rgb(red, green, blue, transp) {
    const r = channel(red);
    const g = channel(green);
    const b = channel(blue);
    const a = transp !== undefined ? alphaOf(transp) : 1;
    if (a === 1) {
        return `rgb(${r}, ${g}, ${b})`;
    }
    return `rgba(${r}, ${g}, ${b}, ${a})`;
}
export function from_hex(hex, transp) {
    hex = hex.replace('#', '');
    const r = parseInt(hex.substring(0, 2), 16);
    const g = parseInt(hex.substring(2, 4), 16);
    const b = parseInt(hex.substring(4, 6), 16);
    return rgb(r, g, b, transp);
}
export function new_color(baseColor, transp) {
    if (baseColor === null || baseColor === undefined) return rgb(0, 0, 0, transp);
    if (typeof baseColor !== 'string') {
        const rgba = parseColor(baseColor);
        return rgb(rgba.r, rgba.g, rgba.b, transp);
    }
    let byTransp = newColors.get(baseColor);
    if (byTransp === undefined) {
        if (newColors.size >= NEW_COLORS_KEPT) newColors.clear();
        newColors.set(baseColor, byTransp = new Map());
    }
    let text = byTransp.get(transp);
    if (text === undefined) {
        const rgba = parseColor(baseColor);
        text = rgb(rgba.r, rgba.g, rgba.b, transp);
        if (byTransp.size >= NEW_COLORS_KEPT) byTransp.clear();
        byTransp.set(transp, text);
    }
    return text;
}
const newColors = new Map();
const NEW_COLORS_KEPT = 1024;
export function r(clr) {
    return parseColor(clr).r;
}
export function g(clr) {
    return parseColor(clr).g;
}
export function b(clr) {
    return parseColor(clr).b;
}
export function t(clr) {
    if (clr === null || clr === undefined) return 100;
    return Math.round((1 - alphaByte(parseColor(clr).a) / 255) * 100);
}
export const aqua = '#00BCD4';
export const black = '#363A45';
export const blue = '#2962FF';
export const fuchsia = '#E040FB';
export const gray = '#787B86';
export const green = '#4CAF50';
export const lime = '#00E676';
export const maroon = '#880E4F';
export const navy = '#311B92';
export const olive = '#808000';
export const orange = '#FF9800';
export const purple = '#9C27B0';
export const red = '#F23645';
export const silver = '#B2B5BE';
export const teal = '#089981';
export const white = '#FFFFFF';
export const yellow = '#FDD835';
export function from_gradient(value, bottom_value, top_value, bottom_color, top_color) {
    const transparent = 'rgba(0, 0, 0, 0)';
    if ([
        value,
        bottom_value,
        top_value
    ].some((v)=>v === null || v === undefined || Number.isNaN(v)) || bottom_value === top_value) {
        return transparent;
    }
    const k = value <= bottom_value || bottom_value > top_value ? 0 : value >= top_value ? 1 : (value - bottom_value) / (top_value - bottom_value);
    const rgba = (c)=>{
        if (c === null || c === undefined || typeof c === 'string' && c.trim().toLowerCase() === 'transparent') return {
            r: 0,
            g: 0,
            b: 0,
            a: 0
        };
        const p = parseColor(c);
        return {
            r: p.r,
            g: p.g,
            b: p.b,
            a: alphaByte(p.a)
        };
    };
    const c1 = rgba(bottom_color);
    const c2 = rgba(top_color);
    const a = c1.a * (1 - k) + c2.a * k;
    if (a === 0) return transparent;
    const scale = a / 255;
    const w1 = c1.a / 255;
    const w2 = c2.a / 255;
    const mix = (x1, x2)=>Math.floor((w1 * x1 * (1 - k) + w2 * x2 * k) / scale);
    const [r, g, b] = [
        mix(c1.r, c2.r),
        mix(c1.g, c2.g),
        mix(c1.b, c2.b)
    ];
    const alpha = Math.floor(a);
    return alpha === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha / 255})`;
}
export { new_color as new };
