import { ZigZag as ZigZagEngine, str } from '../../oakscript/index.mjs';
import { mintickOf } from '../chart-context.mjs';
export const defaultInputs = {
    deviation: 5.0,
    depth: 10,
    lineColor: '#2962FF',
    extendLast: true,
    showPrice: true,
    showVolume: true,
    showChange: true,
    priceDiff: 'Absolute'
};
export const inputConfig = [
    {
        id: 'deviation',
        type: 'float',
        title: 'Price deviation for reversals (%)',
        defval: 5.0,
        min: 1e-05,
        max: 100,
        tooltip: '0.00001 - 100',
        step: 0.5
    },
    {
        id: 'depth',
        type: 'int',
        title: 'Pivot legs',
        defval: 10,
        min: 2
    },
    {
        id: 'lineColor',
        type: 'color',
        title: 'Line color',
        defval: '#2962FF'
    },
    {
        id: 'extendLast',
        type: 'bool',
        title: 'Extend to last bar',
        defval: true,
        display: 'none'
    },
    {
        id: 'showPrice',
        type: 'bool',
        title: 'Display reversal price',
        defval: true,
        display: 'none'
    },
    {
        id: 'showVolume',
        type: 'bool',
        title: 'Display cumulative volume',
        defval: true,
        display: 'none'
    },
    {
        id: 'showChange',
        type: 'bool',
        title: 'Display reversal price change',
        defval: true,
        inline: 'priceRev',
        display: 'none'
    },
    {
        id: 'priceDiff',
        type: 'string',
        title: '',
        defval: 'Absolute',
        options: [
            'Absolute',
            'Percent'
        ],
        inline: 'priceRev',
        display: 'none',
        active: 'showChange'
    }
];
export const plotConfig = [];
export const metadata = {
    title: 'Zig Zag',
    shortTitle: 'ZigZag',
    overlay: true
};
export function calculate(bars, inputs = {}, chart) {
    const opts = {
        ...defaultInputs,
        ...inputs
    };
    if (bars.length === 0) {
        return {
            metadata: {
                title: metadata.title,
                shorttitle: metadata.shortTitle,
                overlay: metadata.overlay
            },
            plots: {},
            pivots: [],
            extension: null,
            lines: [],
            labels: []
        };
    }
    const depth = Math.max(2, Math.floor(opts.depth / 2));
    const engine = new ZigZagEngine({
        devThreshold: opts.deviation,
        depth: opts.depth,
        extendLast: opts.extendLast
    });
    for(let i = 0; i < bars.length; i++){
        const v = i >= depth ? bars[i - depth].volume : NaN;
        engine.update({
            ...bars[i],
            volume: Number.isFinite(v) ? v : 0
        }, i);
    }
    const pivots = engine.pivots;
    const last = bars.length - 1;
    let extension = engine.getExtension(bars[last], last);
    if (extension) {
        let remVol = 0;
        for(let i = Math.max(0, last - depth + 1); i <= last; i++)remVol += bars[i].volume ?? NaN;
        extension = {
            ...extension,
            volume: extension.volume + (last + 1 >= depth ? remVol : NaN)
        };
    }
    const segments = pivots.map((p, k)=>k === 0 ? {
            ...p,
            start: p.end
        } : p);
    if (extension) segments.push(extension);
    const mintick = mintickOf(chart);
    const fmtPrice = (v)=>str.tostring(v, 'mintick', mintick);
    const labelText = (start, end, vol)=>{
        let text = '';
        if (opts.showPrice) text += fmtPrice(end) + ' ';
        if (opts.showChange) {
            const diff = end - start;
            const sign = Math.sign(diff) > 0 ? '+' : '';
            const diffStr = opts.priceDiff === 'Absolute' ? fmtPrice(diff) : str.tostring(diff * 100 / start, 'percent');
            text += `(${sign}${diffStr}) `;
        }
        if (opts.showVolume) text += '\n' + str.tostring(vol, 'volume');
        return text;
    };
    const showLabels = opts.showPrice || opts.showChange || opts.showVolume;
    const lines = [];
    const labels = [];
    for (const seg of segments){
        lines.push({
            time1: seg.start.time,
            price1: seg.start.price,
            time2: seg.end.time,
            price2: seg.end.price,
            color: opts.lineColor,
            width: 2,
            style: 'solid'
        });
        if (showLabels) {
            labels.push({
                time: seg.end.time,
                price: seg.end.price,
                text: labelText(seg.start.price, seg.end.price, seg.volume),
                textColor: seg.isHigh ? '#4CAF50' : '#FF5252',
                style: 'none',
                yloc: seg.isHigh ? 'abovebar' : 'belowbar',
                size: 'normal'
            });
        }
    }
    return {
        metadata: {
            title: metadata.title,
            shorttitle: metadata.shortTitle,
            overlay: metadata.overlay
        },
        plots: {},
        pivots,
        extension,
        lines,
        labels
    };
}
export const ZigZag = {
    calculate,
    metadata,
    defaultInputs,
    inputConfig,
    plotConfig
};
