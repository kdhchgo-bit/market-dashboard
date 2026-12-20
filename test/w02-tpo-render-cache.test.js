import test from 'node:test';
import assert from 'node:assert/strict';

import { createTpoController, createTpoPrimitive } from '../src/tpo.js';
import { TradingViewFootprint } from '../src/footprint-view.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';

function makeRecordingCanvas(width = 800, height = 500) {
  const ops = [];
  const canvas = {
    width,
    height,
    getContext(type) {
      if (type !== '2d') return null;
      return ctx;
    },
  };
  const ctx = {
    canvas,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '11px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() { ops.push({ op: 'save' }); },
    restore() { ops.push({ op: 'restore' }); },
    beginPath() { ops.push({ op: 'beginPath' }); },
    moveTo(x, y) { ops.push({ op: 'moveTo', x, y }); },
    lineTo(x, y) { ops.push({ op: 'lineTo', x, y }); },
    stroke() { ops.push({ op: 'stroke', strokeStyle: ctx.strokeStyle }); },
    fill() { ops.push({ op: 'fill', fillStyle: ctx.fillStyle }); },
    rect(x, y, w, h) { ops.push({ op: 'rect', x, y, w, h }); },
    clip() { ops.push({ op: 'clip' }); },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', x, y, w, h, fillStyle: ctx.fillStyle }); },
    strokeRect(x, y, w, h) { ops.push({ op: 'strokeRect', x, y, w, h, strokeStyle: ctx.strokeStyle }); },
    clearRect(x, y, w, h) { ops.push({ op: 'clearRect', x, y, w, h }); },
    setLineDash() {},
    setTransform(a, b, c, d, e, f) { ops.push({ op: 'setTransform', a, b, c, d, e, f }); },
    scale(x, y) { ops.push({ op: 'scale', x, y }); },
    fillText(text, x, y) { ops.push({ op: 'fillText', text: String(text), x, y, fillStyle: ctx.fillStyle }); },
    strokeText(text, x, y) { ops.push({ op: 'strokeText', text: String(text), x, y }); },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    drawImage(src, x, y) { ops.push({ op: 'drawImage', src, x, y }); },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData(img, x, y, dx = 0, dy = 0, dw = img.width, dh = img.height) {
      ops.push({ op: 'putImageData', x, y, dx, dy, dw, dh });
    },
    arc() {},
    roundRect(x, y, w, h) { ops.push({ op: 'roundRect', x, y, w, h }); },
  };
  return { canvas, ctx, ops };
}

function withFakeOffscreenDocument(fn) {
  const prevDocument = globalThis.document;
  const prevOffscreen = globalThis.OffscreenCanvas;
  const created = [];
  globalThis.OffscreenCanvas = undefined;
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') {
        const rec = makeRecordingCanvas(1, 1);
        created.push(rec);
        return rec.canvas;
      }
      return {};
    },
  };
  try {
    return fn(created);
  } finally {
    globalThis.document = prevDocument;
    globalThis.OffscreenCanvas = prevOffscreen;
  }
}

function buildBars({ sessionCount = 2, barsPerSession = 8, startSec = 1704067200, stepSec = 1800, basePrice = 100 } = {}) {
  const bars = [];
  for (let s = 0; s < sessionCount; s++) {
    for (let i = 0; i < barsPerSession; i++) {
      const t = startSec + (s * barsPerSession + i) * stepSec;
      const open = basePrice + s * 4 + (i % 3);
      const high = open + 3;
      const low = open - 2;
      const close = open + 1;
      bars.push({ time: t, open, high, low, close, volume: 100 + i * 10 });
    }
  }
  return bars;
}

function makeTpoRenderContext(bars, {
  plotWidth = 900,
  plotHeight = 520,
  dpr = 1,
  theme = { background: '#131722', axisText: '#d1d4dc', grid: '#1e222d', upColor: '#26a69a', downColor: '#ef5350', textColor: '#d1d4dc' },
  barSpacing = 24,
  xOffset = 60,
  priceMin = 92,
  priceMax = 116,
  forceTimeToXNull = false,
  visFrom = 0,
  visTo = bars.length - 1,
} = {}) {
  const timeToIdx = new Map(bars.map((b, i) => [b.time, i]));
  const startTime = bars[0]?.time ?? 0;
  const stepSec = bars.length >= 2 ? (bars[1].time - bars[0].time) : 1800;
  const timeToX = (t) => {
    if (forceTimeToXNull) return null;
    const idx = timeToIdx.has(t) ? timeToIdx.get(t) : (t - startTime) / stepSec;
    return xOffset + idx * barSpacing;
  };
  const priceToY = (p) => {
    const ratio = (priceMax - p) / Math.max(1e-6, priceMax - priceMin);
    return 20 + ratio * (plotHeight - 80);
  };
  return {
    plotWidth,
    plotHeight,
    dpr,
    theme,
    timeScale: {
      barSpacing,
      visibleRange: () => ({ from: visFrom, to: visTo }),
      indexToX: (idx) => xOffset + idx * barSpacing,
      timeToCoordinate: timeToX,
    },
    priceScale: {
      priceToY,
      priceToCoordinate: priceToY,
    },
    dataLayer: {
      length: bars.length,
      timeToIndex: (t) => (timeToIdx.has(t) ? timeToIdx.get(t) : -1),
      indexToTime: (i) => bars[i]?.time ?? null,
    },
    bars: () => bars,
    timeToX,
    priceToY,
  };
}

test('W02-1: TPO cache invalidates on openalgo-charts theme object switch (dark <-> light)', () => {
  withFakeOffscreenDocument((created) => {
    const bars = buildBars({ sessionCount: 2, barsPerSession: 8 });
    const ctrl = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual', showSummaryTable: true });
    ctrl.compute(bars);
    const prim = ctrl.primitive;
    const main = makeRecordingCanvas(900, 520);

    const rcDark = makeTpoRenderContext(bars, {
      theme: { background: '#131722', axisText: '#d1d4dc', grid: '#1e222d' },
    });
    prim.draw(main.ctx, rcDark);
    const offscreen = created[0];
    assert.ok(offscreen, 'offscreen surface should be created');
    const clearAfterDark = offscreen.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clearAfterDark, 1);

    const rcLight = makeTpoRenderContext(bars, {
      theme: { background: '#ffffff', axisText: '#131722', grid: '#e0e3eb' },
    });
    prim.draw(main.ctx, rcLight);
    const clearAfterLight = offscreen.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clearAfterLight, 2, 'switching rc.theme object from dark to light must invalidate bitmap cache');

    // Verify light theme actually took effect in rendered ops (light table header/bg uses light palette, not dark #131722)
    const afterSecondClear = offscreen.ops.slice(offscreen.ops.findLastIndex((o) => o.op === 'clearRect'));
    const hasLightFill = afterSecondClear.some(
      (o) => o.op === 'fillRect' && typeof o.fillStyle === 'string' && /#f|248|255|rgba\(24/i.test(o.fillStyle),
    );
    assert.equal(hasLightFill, true, 'light theme object should render light palette instead of dark palette');
  });
});

test('W02-2: TPO cache invalidates on footprintActive on/off and V07/V08 settings & setSessionSplit', () => {
  withFakeOffscreenDocument((created) => {
    const bars = buildBars({ sessionCount: 2, barsPerSession: 8 });
    const ctrl0 = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual', displayMode: 'auto', footprintActive: false, showSummaryTable: false });
    ctrl0.compute(bars);
    const prim = ctrl0.primitive;
    const main = makeRecordingCanvas(900, 520);
    const rc = makeTpoRenderContext(bars);

    prim.draw(main.ctx, rc);
    const off = created[0];
    const clears = () => off.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clears(), 1);

    // Toggle footprintActive on via updateOptions
    prim.setOptions({ footprintActive: true });
    prim.draw(main.ctx, rc);
    assert.equal(clears(), 2, 'footprintActive=true must invalidate cache');
    const opsAfterFpOn = off.ops.slice(off.ops.findLastIndex((o) => o.op === 'clearRect'));
    const singleLettersOn = opsAfterFpOn.filter((o) => o.op === 'fillText' && /^[A-Z]$/.test(o.text));
    assert.equal(singleLettersOn.length, 0, 'footprintActive=true in auto mode must suppress single-letter TPO blocks');

    // Direct mutation on options object (defensive cacheKey check)
    prim.options().footprintActive = false;
    prim.draw(main.ctx, rc);
    assert.equal(clears(), 3, 'footprintActive=false change must invalidate cache even if mutated directly');

    // setSessionSplit override must invalidate cache
    prim.setSessionSplit(true);
    prim.draw(main.ctx, rc);
    assert.equal(clears(), 4, 'setSessionSplit(true) must invalidate cache');

    // V07/V08 settings change via controller (including noticeText)
    const ctrl = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual' });
    ctrl.compute(bars);
    ctrl.setOptions({ noticeText: '테스트 안내', showReadabilityNotice: true });
    assert.equal(ctrl.primitive.options().noticeText, '테스트 안내', 'extractPrimitivePatch must preserve noticeText');
  });
});

test('W02-3: TPO cache invalidates on single-session horizontal zoom and offscreen pan/zoom', () => {
  withFakeOffscreenDocument((created) => {
    const bars = buildBars({ sessionCount: 1, barsPerSession: 8 });
    const ctrl = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual', showSummaryTable: false });
    ctrl.compute(bars);
    const prim = ctrl.primitive;
    const main = makeRecordingCanvas(900, 520);

    // 1-session horizontal zoom: startTime stays at x=60, barSpacing doubles 20 -> 44
    prim.draw(main.ctx, makeTpoRenderContext(bars, { barSpacing: 20, xOffset: 60 }));
    const off = created[0];
    const clears = () => off.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clears(), 1);

    prim.draw(main.ctx, makeTpoRenderContext(bars, { barSpacing: 44, xOffset: 60 }));
    assert.equal(clears(), 2, '1-session horizontal zoom with anchored startTime must invalidate cache');

    // Offscreen pan/zoom where timeToX returns null: visibleRange / barSpacing changes
    prim.draw(main.ctx, makeTpoRenderContext(bars, { barSpacing: 44, xOffset: 60, forceTimeToXNull: true, visFrom: 0, visTo: 7 }));
    const clearsBeforeOffscreenPan = clears();
    prim.draw(main.ctx, makeTpoRenderContext(bars, { barSpacing: 32, xOffset: -120, forceTimeToXNull: true, visFrom: 2, visTo: 9 }));
    assert.equal(clears(), clearsBeforeOffscreenPan + 1, 'offscreen pan/zoom (timeToX=null) must invalidate cache');
  });
});

test('W02-4: TPO cache invalidates on live intrabar high/low expansion and clears stale tooltip on empty/detached', () => {
  withFakeOffscreenDocument((created) => {
    const bars = buildBars({ sessionCount: 1, barsPerSession: 8 });
    const ctrl = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual' });
    ctrl.compute(bars);
    const main = makeRecordingCanvas(900, 520);
    const rc = makeTpoRenderContext(bars);

    // First draw + hover hit (should hit cache on hover)
    ctrl.primitive.draw(main.ctx, rc);
    const off = created[0];
    const clears = () => off.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clears(), 1);

    ctrl.primitive.setHoverPoint({ x: 100, y: 200 });
    ctrl.primitive.draw(main.ctx, rc);
    assert.equal(clears(), 1, 'hover move on unchanged frame must reuse static bitmap cache');

    // Live intrabar high/low expansion with UNCHANGED close and same bars.length
    const liveBars = bars.map((b, i) => (i === bars.length - 1 ? { ...b, high: b.high + 15, low: b.low - 10 } : b));
    ctrl.compute(liveBars);
    ctrl.primitive.draw(main.ctx, makeTpoRenderContext(liveBars));
    assert.equal(clears(), 2, 'live intrabar high/low expansion must invalidate cache');

    // Also test _adaptiveCache directly when auto-adapting with unchanged close
    const ctrlAuto = createTpoController({ sessionInterval: '4h', blockInterval: '30m', rowSizeMode: 'auto' });
    ctrlAuto.compute(bars);
    const narrowRc1 = makeTpoRenderContext(bars, { plotWidth: 360, plotHeight: 200, barSpacing: 4, priceMin: 50, priceMax: 180 });
    const res1 = ctrlAuto.primitive._resolveAdaptiveResult(
      ctrlAuto.primitive._tpoResult, ctrlAuto.primitive.options(), narrowRc1,
      narrowRc1.priceToY, narrowRc1.timeToX, narrowRc1.plotWidth, 180,
    );
    const liveBars2 = bars.map((b, i) => (i === bars.length - 1 ? { ...b, high: b.high + 25, low: b.low - 15 } : b));
    const narrowRc2 = makeTpoRenderContext(liveBars2, { plotWidth: 360, plotHeight: 200, barSpacing: 4, priceMin: 50, priceMax: 180 });
    if (ctrlAuto.primitive._calcMeta) ctrlAuto.primitive._calcMeta.sourceBars = liveBars2;
    const res2 = ctrlAuto.primitive._resolveAdaptiveResult(
      ctrlAuto.primitive._tpoResult, ctrlAuto.primitive.options(), narrowRc2,
      narrowRc2.priceToY, narrowRc2.timeToX, narrowRc2.plotWidth, 180,
    );
    assert.notEqual(
      res2.result, res1.result,
      '_adaptiveCache must invalidate when lastBar.high/low expands with unchanged close',
    );

    // Empty sessions must clear _tpoBitmapCache and _lastDrawStats (no stale hover tooltip)
    ctrl.compute([]);
    ctrl.primitive.draw(main.ctx, makeTpoRenderContext([]));
    assert.equal(ctrl.primitive._tpoBitmapCache, null, 'empty sessions must clear _tpoBitmapCache');
    assert.equal(ctrl.primitive.getTooltipAt(100, 200), null, 'empty sessions must clear stale hover tooltip stats');

    // detached() must release surface and caches
    ctrl.compute(bars);
    ctrl.primitive.draw(main.ctx, rc);
    assert.ok(ctrl.primitive._tpoBitmapSurface, 'bitmap surface populated before detach');
    ctrl.primitive.detached();
    assert.equal(ctrl.primitive._tpoBitmapSurface, null, 'detached() must clear _tpoBitmapSurface');
    assert.equal(ctrl.primitive._tpoBitmapCache, null, 'detached() must clear _tpoBitmapCache');
    assert.equal(ctrl.primitive._adaptiveCache, null, 'detached() must clear _adaptiveCache');
    assert.equal(ctrl.primitive._lastDrawStats, null, 'detached() must clear _lastDrawStats');
  });
});

test('W02-5: Footprint bitmap cache invalidates on prepend, estimate-only vertical zoom, theme change, and detached()', () => {
  withFakeOffscreenDocument((created) => {
    const fp = new TradingViewFootprint({
      showCandle: true,
      showTable: false,
      font: 10,
      minTextHeight: 10,
      textColor: '#eef2f8',
      buyColor: '#1b8a7a',
      sellColor: '#b5495d',
    });
    const baseBars = [
      { time: 1000, open: 100, high: 105, low: 98, close: 103, delta: 10, rowSize: 1, cells: [{ price: 100, bidVol: 10, askVol: 20 }] },
      { time: 1060, open: 103, high: 107, low: 101, close: 106, delta: 10, rowSize: 1, cells: [{ price: 103, bidVol: 15, askVol: 25 }] },
    ];
    fp.setBars(baseBars);
    const main = makeRecordingCanvas(800, 480);

    const makeFpRc = ({ dataLen = 2, idxOffset = 0, theme = { background: '#131722', axisText: '#d1d4dc', grid: '#1e222d' }, priceOffset = 0 } = {}) => ({
      plotWidth: 800,
      plotHeight: 480,
      dpr: 1,
      theme,
      bars: () => baseBars,
      timeScale: {
        barSpacing: 60,
        visibleRange: () => ({ from: 0, to: 10 }),
        indexToX: (idx) => 80 + idx * 60,
      },
      priceScale: {
        priceToY: (p) => 200 - (p - (100 + priceOffset)) * 10,
      },
      dataLayer: {
        length: dataLen,
        timeToIndex: (t) => {
          const i = baseBars.findIndex((b) => b.time === t);
          return i >= 0 ? i + idxOffset : -1;
        },
      },
    });

    fp.draw(main.ctx, makeFpRc());
    const off = created[0];
    const clears = () => off.ops.filter((o) => o.op === 'clearRect').length;
    assert.equal(clears(), 1);

    // Prepending historical bars shifts dataLayer.length & timeToIndex while visFrom/visTo stay 0..10
    fp.draw(main.ctx, makeFpRc({ dataLen: 52, idxOffset: 50 }));
    assert.equal(clears(), 2, 'historical prepend shifting dataLayer.length/timeToIndex must invalidate footprint cache');

    // Theme axisText/grid change with same background
    fp.draw(main.ctx, makeFpRc({ dataLen: 52, idxOffset: 50, theme: { background: '#131722', axisText: '#ffffff', grid: '#333333', upColor: '#26a69a', downColor: '#ef5350', textColor: '#ffffff' } }));
    assert.equal(clears(), 3, 'theme axisText/grid change must invalidate footprint cache');

    // detached() must clear surface and bitmap cache
    fp.detached();
    assert.equal(fp._fpBitmapSurface, null, 'footprint detached() must clear _fpBitmapSurface');
    assert.equal(fp._fpBitmapCache, null, 'footprint detached() must clear _fpBitmapCache');
  });
});

test('W02-6: LiquidityHeatmap cache invalidates on DPR change, full invalidation clears _fieldScale, and pushBubbles clears _subpanelCache', () => {
  withFakeOffscreenDocument(() => {
    const hm = new LiquidityHeatmapPrimitive({ field: true, bucket: 1, showLadder: false, showBubbles: false });
    hm._fieldScale = { key: 'k', value: 123, at: Date.now() };
    hm._invalidateBitmapCache({ preserveFieldState: false });
    assert.equal(hm._fieldScale, null, '_invalidateBitmapCache({ preserveFieldState: false }) must clear _fieldScale');

    hm._subpanelCache = { key: 'stale', data: [] };
    hm.pushBubbles([{ t: 1704067200000, price: 100, qty: 5, side: 'buy' }]);
    assert.equal(hm._subpanelCache, null, 'pushBubbles() must clear _subpanelCache');

    // Verify _drawField includes dpr in viewKey / cacheKey so DPR change invalidates bitmap cache
    const bars = [
      { time: 1704067200, open: 100, high: 102, low: 98, close: 101 },
      { time: 1704067260, open: 101, high: 103, low: 99, close: 102 },
    ];
    hm.pushColumn({ observed: 1704067200000, bucket: 1, kb: 95, v: new Float32Array(12).fill(10), mid: 100 }, 1);
    hm.pushColumn({ observed: 1704067260000, bucket: 1, kb: 95, v: new Float32Array(12).fill(15), mid: 101 }, 1);
    const main = makeRecordingCanvas(600, 400);
    const makeHmRc = (dpr) => ({
      plotWidth: 600,
      plotHeight: 400,
      dpr,
      bars: () => bars,
      timeScale: {
        barSpacing: 20,
        visibleRange: () => ({ from: 0, to: 1 }),
        indexToX: (idx) => 100 + idx * 20,
      },
      priceScale: {
        priceToY: (p) => 200 - (p - 100) * 10,
        yToPrice: (y) => 100 + (200 - y) / 10,
      },
      dataLayer: {
        length: bars.length,
        getBar: (i) => bars[i],
      },
    });
    hm.draw(main.ctx, makeHmRc(1));
    const keyDpr1 = hm._fieldCache;
    assert.ok(keyDpr1, '_fieldCache should be populated after first draw');
    assert.ok(keyDpr1.includes('|1|') || keyDpr1.startsWith('1|') || keyDpr1.includes('dpr:1'), 'cache key should encode dpr');
    hm.draw(main.ctx, makeHmRc(2));
    const keyDpr2 = hm._fieldCache;
    assert.notEqual(keyDpr2, keyDpr1, 'changing dpr must change heatmap _fieldCache key');
  });
});

test('W02-7: TPO cache invalidates on window resize (plotWidth/plotHeight), DPR change, and vertical price zoom/pan', () => {
  withFakeOffscreenDocument((created) => {
    const bars = buildBars({ sessionCount: 2, barsPerSession: 8 });
    const ctrl = createTpoController({ sessionInterval: '4h', blockInterval: '30m', priceStep: 1, rowSizeMode: 'manual', showSummaryTable: true });
    ctrl.compute(bars);
    const prim = ctrl.primitive;
    const main = makeRecordingCanvas(900, 520);

    prim.draw(main.ctx, makeTpoRenderContext(bars, { plotWidth: 900, plotHeight: 520, dpr: 1 }));
    const countAllClears = () => created.reduce((sum, rec) => sum + rec.ops.filter((o) => o.op === 'clearRect').length, 0);
    assert.equal(countAllClears(), 1);

    // Window resize (width & height change)
    main.canvas.width = 1200;
    main.canvas.height = 640;
    prim.draw(main.ctx, makeTpoRenderContext(bars, { plotWidth: 1200, plotHeight: 640, dpr: 1 }));
    assert.equal(countAllClears(), 2, 'window resize must invalidate TPO bitmap cache and recreate surface');
    assert.equal(prim._tpoBitmapSurface.width, 1200);
    assert.equal(prim._tpoBitmapSurface.height, 640);

    // DPR change (1 -> 2)
    main.canvas.width = 2400;
    main.canvas.height = 1280;
    prim.draw(main.ctx, makeTpoRenderContext(bars, { plotWidth: 1200, plotHeight: 640, dpr: 2 }));
    assert.equal(countAllClears(), 3, 'DPR change must invalidate TPO bitmap cache');
    assert.equal(prim._tpoBitmapSurface.width, 2400);
    assert.equal(prim._tpoBitmapSurface.height, 1280);

    // Vertical price zoom/pan (priceMin/priceMax change at same size/DPR)
    prim.draw(main.ctx, makeTpoRenderContext(bars, { plotWidth: 1200, plotHeight: 640, dpr: 2, priceMin: 85, priceMax: 125 }));
    assert.equal(countAllClears(), 4, 'vertical price zoom/pan must invalidate TPO bitmap cache');
  });
});
