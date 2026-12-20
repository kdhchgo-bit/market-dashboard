import { ta, Series, array, compare, getSourceSeries } from '../../oakscript/index.mjs';
import { barTime } from '../bar-time.mjs';
export const defaultInputs = {
    h: 8,
    mult: 3,
    src: 'close',
    repaint: true,
    upCss: '#00897B',
    dnCss: '#FF5252'
};
export const inputConfig = [
    {
        id: 'h',
        type: 'float',
        title: 'Bandwidth',
        defval: 8,
        min: 0
    },
    {
        id: 'mult',
        type: 'float',
        title: 'mult',
        defval: 3,
        min: 0
    },
    {
        id: 'src',
        type: 'source',
        title: 'Source',
        defval: 'close'
    },
    {
        id: 'repaint',
        type: 'bool',
        title: 'Repainting Smoothing',
        defval: true,
        tooltip: 'Repainting is an effect where the indicators historical output is subject to change over time. Disabling repainting will cause the indicator to output the endpoints of the calculations'
    },
    {
        id: 'upCss',
        type: 'color',
        title: 'Colors',
        defval: '#00897B',
        inline: 'inline1',
        group: 'Style'
    },
    {
        id: 'dnCss',
        type: 'color',
        title: '',
        defval: '#FF5252',
        inline: 'inline1',
        group: 'Style'
    }
];
export const plotConfig = [
    {
        id: 'plot0',
        title: 'Upper',
        color: '#00897B',
        lineWidth: 1
    },
    {
        id: 'plot1',
        title: 'Lower',
        color: '#FF5252',
        lineWidth: 1
    }
];
export const metadata = {
    title: 'Nadaraya-Watson Envelope [LuxAlgo]',
    shortTitle: 'LuxAlgo - Nadaraya-Watson Envelope',
    overlay: true
};
const MAX_LINES = 500;
const WINDOW = 500;
function pineRange(a, b) {
    const out = [];
    if (a <= b) for(let i = a; i <= b; i++)out.push(i);
    else for(let i = a; i >= b; i--)out.push(i);
    return out;
}
export function calculate(bars, inputs = {}) {
    const { h, mult, src: srcName, repaint, upCss, dnCss } = {
        ...defaultInputs,
        ...inputs
    };
    const count = bars.length;
    const src = getSourceSeries(bars, srcName).toArray().map((v)=>v ?? NaN);
    const bw = Number.isFinite(h) && h > 0 ? h : 1e-6;
    const at = (i, k)=>i - k >= 0 ? src[i - k] : NaN;
    const gauss = (x, b)=>Math.exp(-(x * x) / (b * b * 2));
    const wTable = new Float64Array(WINDOW);
    for (let d = 0; d < WINDOW; d++) wTable[d] = gauss(d, bw);
    const markers = [];
    const upper = new Array(count).fill(NaN);
    const lower = new Array(count).fill(NaN);
    const liveLines = [];
    const newLine = (l)=>{
        liveLines.push(l);
        if (liveLines.length > MAX_LINES + 5) liveLines.splice(0, liveLines.length - MAX_LINES);
    };
    const labels = [];
    if (count > 0 && repaint) {
        for(let i = 0; i < WINDOW; i++)newLine({
            x1: NaN,
            y1: NaN,
            x2: NaN,
            y2: NaN
        });
    }
    if (!repaint && count > 0) {
        const out = new Array(count).fill(NaN);
        const err = new Array(count).fill(NaN);
        for(let b = 0; b < count; b++){
            const winLen = Math.min(WINDOW, b + 1);
            let o = 0;
            let den = 0;
            for(let i = 0; i < winLen; i++){
                const v = src[b - i];
                if (!Number.isFinite(v)) continue;
                const w = wTable[i];
                o += v * w;
                den += w;
            }
            if (den > 0) {
                out[b] = o / den;
                err[b] = Number.isFinite(src[b]) ? Math.abs(src[b] - out[b]) : NaN;
            }
        }
        const maeWin = Math.min(WINDOW - 1, Math.max(1, count));
        let errSum = 0;
        let errCount = 0;
        for(let b = 0; b < count; b++){
            const ev = err[b];
            if (Number.isFinite(ev)) { errSum += ev; errCount++; }
            if (b >= maeWin) {
                const oldEv = err[b - maeWin];
                if (Number.isFinite(oldEv)) { errSum -= oldEv; errCount--; }
            }
            const mae = errCount > 0 ? (errSum / errCount) * mult : NaN;
            if (Number.isFinite(out[b]) && Number.isFinite(mae)) {
                upper[b] = out[b] + mae;
                lower[b] = out[b] - mae;
            }
        }
        const closeS = new Series(bars, (b)=>b.close);
        const under = ta.crossunder(closeS, Series.fromArray(bars, lower)).toArray();
        const over = ta.crossover(closeS, Series.fromArray(bars, upper)).toArray();
        for(let b = 0; b < count; b++){
            if (under[b]) {
                markers.push({
                    time: bars[b].time,
                    position: 'atPriceBottom',
                    price: bars[b].low,
                    shape: 'labelUp',
                    color: 'transparent',
                    text: '▲',
                    textColor: upCss,
                    size: 'tiny'
                });
            }
            if (over[b]) {
                markers.push({
                    time: bars[b].time,
                    position: 'atPriceTop',
                    price: bars[b].high,
                    shape: 'labelDown',
                    color: 'transparent',
                    text: '▼',
                    textColor: dnCss,
                    size: 'tiny'
                });
            }
        }
    }
    if (count >= 2 && repaint) {
        const n = count - 1;
        const last = Math.min(WINDOW - 1, n - 1);
        const nwe = [];
        let sae = 0;
        let y2 = NaN;
        let y1 = NaN;
        for (let i = 0; i <= last; i++){
            let sum = 0;
            let sumw = 0;
            for (let j = 0; j <= last; j++){
                const v = src[n - j];
                if (!Number.isFinite(v)) continue;
                const w = wTable[Math.abs(i - j)];
                sum += v * w;
                sumw += w;
            }
            y2 = sumw > 0 ? sum / sumw : NaN;
            if (Number.isFinite(src[n - i]) && Number.isFinite(y2)) {
                sae += Math.abs(src[n - i] - y2);
            }
            nwe.push(y2);
        }
        sae = last > 0 ? (sae / last) * mult : 0;
        for (const i of pineRange(0, last)){
            if (i % 2) {
                newLine({
                    x1: n - i + 1,
                    y1: y1 + sae,
                    x2: n - i,
                    y2: nwe[i] + sae,
                    color: upCss
                });
                newLine({
                    x1: n - i + 1,
                    y1: y1 - sae,
                    x2: n - i,
                    y2: nwe[i] - sae,
                    color: dnCss
                });
            }
            const s0 = at(n, i);
            const s1 = at(n, i + 1);
            if (compare.gt(s0, nwe[i] + sae) && compare.lt(s1, nwe[i] + sae)) {
                labels.push({
                    time: bars[n - i].time,
                    price: s0,
                    text: '▼',
                    color: 'transparent',
                    style: 'label_down',
                    textColor: dnCss,
                    textAlign: 'center'
                });
            }
            if (compare.lt(s0, nwe[i] - sae) && compare.gt(s1, nwe[i] - sae)) {
                labels.push({
                    time: bars[n - i].time,
                    price: s0,
                    text: '▲',
                    color: 'transparent',
                    style: 'label_up',
                    textColor: upCss,
                    textAlign: 'center'
                });
            }
            y1 = nwe[i];
        }
    }
    const lines = [];
    for (const l of liveLines){
        if (![
            l.x1,
            l.y1,
            l.x2,
            l.y2
        ].every(Number.isFinite)) continue;
        const line = {
            time1: barTime(bars, l.x1),
            price1: l.y1,
            time2: barTime(bars, l.x2),
            price2: l.y2
        };
        if (l.color !== undefined) line.color = l.color;
        lines.push(line);
    }
    const tables = count > 0 ? [
        {
            position: 'top_right',
            columns: 1,
            rows: 1,
            cells: repaint ? [
                {
                    row: 0,
                    column: 0,
                    text: 'Repainting Mode Enabled',
                    textColor: '#FFFFFF',
                    textSize: 'small'
                }
            ] : [],
            bgColor: '#1e222d',
            frameColor: '#373a46',
            frameWidth: 1,
            borderColor: '#373a46',
            borderWidth: 1
        }
    ] : [];
    const point = (b, v, c)=>({
            time: b.time,
            value: Number.isFinite(v) ? v : NaN,
            color: c
        });
    return {
        metadata: {
            title: metadata.title,
            shorttitle: metadata.shortTitle,
            overlay: metadata.overlay
        },
        plots: {
            'plot0': bars.map((b, i)=>point(b, upper[i], upCss)),
            'plot1': bars.map((b, i)=>point(b, lower[i], dnCss))
        },
        markers,
        lines,
        labels,
        tables
    };
}
export const NadarayaWatsonEnvelope = {
    calculate,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
