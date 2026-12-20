import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';

function makeColumn(observedMs, seq, kb = 100, mid = 105, wallOffset = 5, far = null) {
  const v = new Float32Array(20);
  for (let i = 0; i < v.length; i++) {
    v[i] = i === wallOffset ? 1000 : 10 + (i % 4);
  }
  const col = { observed: observedMs, seq, kb, v, mid };
  if (far) col.far = far;
  return col;
}

function makeFakeCtx({ withDrawImage = false } = {}) {
  const rects = [];
  const arcs = [];
  const texts = [];
  const images = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  const ctx = {
    rects,
    arcs,
    texts,
    images,
    get fillStyle() { return fillStyle; },
    set fillStyle(val) { fillStyle = val; },
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(val) { strokeStyle = val; },
    get lineWidth() { return lineWidth; },
    set lineWidth(val) { lineWidth = val; },
    font: '10px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    arc(x, y, r, s, e) { arcs.push({ x, y, r, s, e }); },
    fill() {},
    stroke() {},
    fillRect(x, y, w, h) {
      rects.push({ x, y, w, h, fillStyle });
    },
    fillText(text, x, y) {
      texts.push({ text, x, y, fillStyle });
    },
  };
  if (withDrawImage) {
    ctx.drawImage = (img, x, y, w, h) => {
      images.push({ img, x, y, w, h });
    };
  }
  return ctx;
}

function makeFakeRc({
  bars,
  barSpacing = 20,
  panOffsetPx = 0,
  plotWidth = 800,
  plotHeight = 400,
  minPrice = 50,
  maxPrice = 200,
  dpr = 1,
}) {
  return {
    plotWidth,
    plotHeight,
    dpr,
    bars: () => bars,
    timeScale: {
      barSpacing,
      indexToX(index) {
        return 60 + index * barSpacing + panOffsetPx;
      },
      visibleRange() {
        return { from: 0, to: Math.max(0, bars.length - 1) };
      },
    },
    priceScale: {
      priceToY(price) {
        const ratio = (price - minPrice) / (maxPrice - minPrice);
        return plotHeight - ratio * plotHeight;
      },
    },
  };
}

function makeFakeDom() {
  class FakeEl {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.listeners = new Map();
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.value = '';
      this.checked = false;
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(type) {
      for (const fn of this.listeners.get(type) || []) fn({ target: this });
    }
    querySelector(sel) {
      for (const child of this.children) {
        if (sel.startsWith('style[') && child.tagName === 'STYLE') return child;
        if (sel.includes('data-setting=')) {
          const m = sel.match(/data-setting="([^"]+)"/);
          if (m && child.getAttribute('data-setting') === m[1]) return child;
        }
        const nested = child.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    }
  }
  const doc = {
    head: null,
    createElement(tag) { return new FakeEl(tag, doc); },
  };
  doc.head = new FakeEl('head', doc);
  const container = new FakeEl('div', doc);
  return { doc, container };
}

test('R5: continuous Bookmap background (0% empty columns) + near and far bucket rendering', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
  const bar0Time = 1700000000;
  const bar1Time = 1700000060;
  const bar2Time = 1700000120;
  const bars = [
    { time: bar0Time, open: 105, high: 115, low: 95, close: 110 },
    { time: bar1Time, open: 110, high: 118, low: 100, close: 112 },
    { time: bar2Time, open: 112, high: 120, low: 102, close: 115 },
  ];

  // bar0 has 1 col with far buckets; bar1 has 0 cols (gap); bar2 has 2 cols with far buckets
  const far0 = { step: 20, bids: [[3, 250]], asks: [[8, 400]] }; // price 60..80 and 160..180
  const cols = [
    makeColumn((bar0Time + 5) * 1000, 1, 100, 108, 5, far0),
    makeColumn((bar2Time + 5) * 1000, 2, 100, 112, 7, far0),
    makeColumn((bar2Time + 35) * 1000, 3, 100, 112, 7, far0),
  ];
  prim.setHistory(cols, 1);

  const ctx = makeFakeCtx();
  const rc = makeFakeRc({ bars, barSpacing: 20, plotWidth: 800, plotHeight: 400, minPrice: 50, maxPrice: 200 });
  prim.draw(ctx, rc);

  // Full-height dark navy background rects cover bar0, bar1 (gap), bar2 continuously
  const bgRects = ctx.rects.filter((r) => r.y === 0 && r.h === 400 && r.fillStyle.startsWith('rgba(7,13,38,'));
  assert.ok(bgRects.length >= 4, 'expected continuous full-height background columns across bars including gaps');

  // Verify far ask bucket at price [160, 180] is drawn (y = 400 - (180-50)/150*400 = 53.33, yB = 106.67)
  const farAskRects = ctx.rects.filter((r) => r.y > 45 && r.y < 60 && r.h > 40 && r.h < 60);
  assert.ok(farAskRects.length >= 2, 'expected far ask buckets to render at far price coordinates');

  // Verify zoomed-out merged mode also renders far buckets
  const ctxZoomOut = makeFakeCtx();
  const rcZoomOut = makeFakeRc({ bars, barSpacing: 3, plotWidth: 800, plotHeight: 400, minPrice: 50, maxPrice: 200 });
  prim.draw(ctxZoomOut, rcZoomOut);
  const farAskZoomOut = ctxZoomOut.rects.filter((r) => r.y > 45 && r.y < 60 && r.h > 40 && r.h < 60);
  assert.ok(farAskZoomOut.length >= 1, 'expected merged zoomed-out mode to render far buckets');
});

test('R5: offscreen bitmap cache + drawImage + dpr + 1,000+ columns optimization', () => {
  const origOffscreen = globalThis.OffscreenCanvas;
  const createdSurfaces = [];
  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.transforms = [];
      this.clears = 0;
      this.ctx = makeFakeCtx();
      this.ctx.setTransform = (...args) => { this.transforms.push(args); };
      this.ctx.clearRect = () => { this.clears++; };
      createdSurfaces.push(this);
    }
    getContext(kind) {
      return kind === '2d' ? this.ctx : null;
    }
  }
  globalThis.OffscreenCanvas = MockOffscreenCanvas;

  try {
    const prim = new LiquidityHeatmapPrimitive({ colMs: 250 });
    const t0 = 1700000000;
    const bars = [];
    const cols = [];
    for (let i = 0; i < 60; i++) {
      bars.push({ time: t0 + i * 60, open: 100, high: 120, low: 90, close: 110 });
    }
    for (let i = 0; i < 1200; i++) {
      cols.push(makeColumn((t0 + i * 3) * 1000, i + 1, 100, 108, i % 15));
    }
    prim.setHistory(cols, 1);

    const ctx = makeFakeCtx({ withDrawImage: true });
    const rc = makeFakeRc({ bars, barSpacing: 12, plotWidth: 800, plotHeight: 400, dpr: 2 });

    // 1st draw -> cache miss, renders to 1600x800 OffscreenCanvas with dpr=2 transform, then drawImage
    prim.draw(ctx, rc);
    assert.equal(createdSurfaces.length, 1);
    assert.equal(createdSurfaces[0].width, 1600);
    assert.equal(createdSurfaces[0].height, 800);
    assert.deepEqual(createdSurfaces[0].transforms.at(-1), [2, 0, 0, 2, 0, 0]);
    assert.equal(ctx.images.length, 1);
    assert.equal(ctx.images[0].w, 800);
    assert.equal(ctx.images[0].h, 400);
    const firstRenderRects = createdSurfaces[0].ctx.rects.length;
    assert.ok(firstRenderRects > 0);

    // 2nd draw with identical viewport -> cache hit, no new fillRect on offscreen ctx
    prim.draw(ctx, rc);
    assert.equal(ctx.images.length, 2);
    assert.equal(createdSurfaces[0].ctx.rects.length, firstRenderRects);

    // Change gain -> invalidates cache and re-renders
    prim.setSettings({ gain: 2.0 });
    prim.draw(ctx, rc);
    assert.equal(ctx.images.length, 3);
    assert.ok(createdSurfaces[0].ctx.rects.length > firstRenderRects);
  } finally {
    globalThis.OffscreenCanvas = origOffscreen;
  }
});

test('R5: trade bubbles, right orderbook ladder, settings toggles, and getDebugStats fields', () => {
  const ctrl = createLiquidityHeatmapController({ colMs: 250 });
  const bar0Time = 1700000000;
  const bar1Time = 1700000060;
  const bars = [
    { time: bar0Time, open: 100, high: 115, low: 95, close: 110 },
    { time: bar1Time, open: 110, high: 120, low: 100, close: 112 },
  ];

  ctrl.setHistory(
    [makeColumn((bar0Time + 10) * 1000, 1, 100, 108, 5)],
    1,
    {
      bubbles: [
        { t: (bar0Time + 20) * 1000, price: 106, buyVol: 50, sellVol: 10 },
        { t: (bar1Time + 15) * 1000, price: 111, vol: 40, side: 'sell' },
      ],
      snapshot: {
        bids: [[105, 120], [100, 80]],
        asks: [[112, 95], [115, 200]],
        lastPrice: 108,
      },
    },
  );
  ctrl.pushBubbles({ t: (bar1Time + 30) * 1000, price: 113, buyVol: 30, sellVol: 0 });

  const ctx = makeFakeCtx();
  const rc = makeFakeRc({ bars, barSpacing: 20, plotWidth: 800, plotHeight: 400, minPrice: 90, maxPrice: 130 });
  ctrl.primitive.draw(ctx, rc);

  assert.equal(ctx.arcs.length, 3, 'expected 3 trade bubbles drawn');
  assert.ok(ctx.texts.some((t) => t.text === '108.00' || t.text === '108'), 'expected ladder lastPrice label');

  const stats = ctrl.getDebugStats();
  assert.equal(stats.columns, 1);
  assert.equal(stats.bubblesCount, 3);
  assert.equal(stats.bucket, 1);
  assert.equal(stats.collectedSince, (bar0Time + 10) * 1000);
  assert.ok(Number.isFinite(stats.lastDrawMs) && stats.lastDrawMs >= 0);
  assert.equal(stats.yPriceMin, 90);
  assert.equal(stats.yPriceMax, 130);

  // Toggle bubbles and ladder off
  ctrl.setSettings({ showBubbles: false, showLadder: false });
  const ctxOff = makeFakeCtx();
  ctrl.primitive.draw(ctxOff, rc);
  assert.equal(ctxOff.arcs.length, 0);
  assert.equal(ctxOff.texts.length, 0);

  ctrl.destroy();
  assert.equal(ctrl.getDebugStats().bubblesCount, 0);
});

test('R5: attached(host) mounts heatmap controls and detached() cleans up', () => {
  const { container } = makeFakeDom();
  const prim = new LiquidityHeatmapPrimitive();
  let updates = 0;

  prim.attached({
    container,
    requestUpdate: () => { updates++; },
  });

  const controlsEl = container.children.find((c) => c.className === 'heatmap-controls');
  assert.ok(controlsEl, 'expected heatmap controls mounted in host.container');

  const gainInput = controlsEl.querySelector('input[data-setting="gain"]');
  assert.ok(gainInput);
  gainInput.value = '2.4';
  gainInput.dispatchEvent('input');
  assert.equal(prim.getSettings().gain, 2.4);
  assert.ok(updates >= 1);

  prim.detached();
  assert.equal(container.children.length, 0, 'expected detached() to remove mounted controls');
});
