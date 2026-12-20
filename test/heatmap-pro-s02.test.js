import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HeatmapProRenderer,
  mountHeatmapPro,
  computeLayout,
  computeNiceTicks,
  formatPrice,
  rasterizeHeatmapGrid,
} from '../src/heatmap-pro/index.js';
import {
  inspectAtPoint,
  decimalsForStep,
} from '../src/heatmap-pro/rasterizer.js';
import {
  loadHeatmapSettings,
  saveHeatmapSettings,
  resetHeatmapSettings,
  STORAGE_KEY,
} from '../src/heatmap-pro/controls.js';
import {
  buildWideDepthColumn,
  createTradeBubbleAggregator,
} from '../feeds/heatmap-aggregator.mjs';

function createInteractiveMockCanvas(width = 1000, height = 600, { supportWebGL2 = false } = {}) {
  const calls = [];
  const listeners = new Map();
  let lastImageData = null;
  let glContextLost = false;

  const ctx2d = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect(...args) { if (calls.length < 5000) calls.push(['fillRect', ...args]); },
    strokeRect(...args) { if (calls.length < 5000) calls.push(['strokeRect', ...args]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc(...args) { if (calls.length < 5000) calls.push(['arc', ...args]); },
    fill() { if (calls.length < 5000) calls.push(['fill']); },
    stroke() { if (calls.length < 5000) calls.push(['stroke']); },
    setLineDash() {},
    fillText(text, x, y) { if (calls.length < 5000) calls.push(['fillText', String(text), x, y]); },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      lastImageData = imgData;
      if (calls.length < 5000) calls.push(['putImageData', imgData.width, imgData.height]);
    },
    drawImage() { if (calls.length < 5000) calls.push(['drawImage']); },
  };

  const mockGl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    TEXTURE_2D: 5,
    TEXTURE_MIN_FILTER: 6,
    TEXTURE_MAG_FILTER: 7,
    TEXTURE_WRAP_S: 8,
    TEXTURE_WRAP_T: 9,
    NEAREST: 10,
    LINEAR: 11,
    CLAMP_TO_EDGE: 12,
    UNPACK_ALIGNMENT: 13,
    RGBA8: 14,
    RGBA: 15,
    UNSIGNED_BYTE: 16,
    RG32F: 17,
    RG: 18,
    FLOAT: 19,
    COLOR_BUFFER_BIT: 20,
    TEXTURE0: 21,
    TEXTURE1: 22,
    TRIANGLES: 23,
    _deleted: { tex: 0, vao: 0, prog: 0 },
    createShader() { return {}; },
    shaderSource() {},
    compileShader() {},
    getShaderParameter() { return true; },
    deleteShader() {},
    createProgram() { return {}; },
    attachShader() {},
    linkProgram() {},
    getProgramParameter() { return true; },
    deleteProgram() { this._deleted.prog += 1; },
    createVertexArray() { return {}; },
    deleteVertexArray() { this._deleted.vao += 1; },
    bindVertexArray() {},
    createTexture() { return {}; },
    deleteTexture() { this._deleted.tex += 1; },
    bindTexture() {},
    texParameteri() {},
    pixelStorei() {},
    texImage2D() {},
    getUniformLocation() { return {}; },
    viewport() {},
    clearColor() {},
    clear() {},
    useProgram() {},
    activeTexture() {},
    uniform1i() {},
    uniform1f() {},
    uniform2f() {},
    uniform3f() {},
    drawArrays() {},
    isContextLost() { return glContextLost; },
    _setLost(v) { glContextLost = v; },
  };

  let ownedContext = null;

  return {
    width,
    height,
    style: {},
    parentNode: null,
    _calls: calls,
    _listeners: listeners,
    _mockGl: mockGl,
    _getLastImageData: () => lastImageData,
    getBoundingClientRect() {
      return { left: 0, top: 0, width, height };
    },
    getContext(kind) {
      if (ownedContext && ownedContext !== kind) return null; // realistic browser behavior
      if (kind === 'webgl2' && supportWebGL2) {
        ownedContext = 'webgl2';
        return mockGl;
      }
      if (kind === '2d') {
        ownedContext = '2d';
        return ctx2d;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, ev = {}) {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) fn(ev);
    },
    listenerCount() {
      let n = 0;
      for (const set of listeners.values()) n += set.size;
      return n;
    },
  };
}

function createInteractiveMockContainer(width = 1000, height = 600, { supportWebGL2 = false, realDom = false } = {}) {
  const children = [];
  const headChildren = [];
  const docListeners = new Map();

  function makeEl(tag) {
    if (tag === 'canvas') {
      return createInteractiveMockCanvas(width, height, { supportWebGL2 });
    }
    const elListeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const elChildren = [];
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      type: '',
      parentNode: null,
      children: elChildren,
      classList: {
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(ch) {
        ch.parentNode = el;
        elChildren.push(ch);
        return ch;
      },
      removeChild(ch) {
        const i = elChildren.indexOf(ch);
        if (i >= 0) elChildren.splice(i, 1);
        ch.parentNode = null;
      },
      contains(target) {
        if (target === el) return true;
        return elChildren.some(c => typeof c.contains === 'function' && c.contains(target));
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        elListeners.get(type)?.delete(fn);
      },
      dispatch(type, ev = {}) {
        for (const fn of [...(elListeners.get(type) || [])]) fn(ev);
      },
      _listeners: elListeners,
    };
    return el;
  }

  const doc = {
    head: {
      children: headChildren,
      appendChild(el) { headChildren.push(el); return el; },
    },
    getElementById(id) {
      return headChildren.find(el => el.id === id) || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    listenerCount() {
      let n = 0;
      for (const set of docListeners.values()) n += set.size;
      return n;
    },
  };

  return {
    nodeType: realDom ? 1 : undefined,
    clientWidth: width,
    clientHeight: height,
    style: {},
    ownerDocument: doc,
    children,
    appendChild(child) {
      child.parentNode = this;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      child.parentNode = this;
      const idx = children.indexOf(ref);
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      child.parentNode = null;
    },
  };
}

function makeSamplePayload(count = 60, intervalMs = 5000, bucket = 10) {
  const t0 = 1764810000000;
  const agg = createTradeBubbleAggregator({ priceStepFn: () => bucket });
  const columns = [];
  for (let i = 0; i < count; i++) {
    const mid = 51600 + Math.round(Math.sin(i * 0.2) * 5) * bucket;
    const bids = [[mid - bucket, 25 + i], [mid - bucket * 5, 110], [mid - bucket * 12, 240]];
    const asks = [[mid + bucket, 20 + i], [mid + bucket * 6, 130], [mid + bucket * 14, 280]];
    columns.push(buildWideDepthColumn({ bids, asks, t: t0 + i * intervalMs, seq: i + 1, bucket, nearLevels: 50 }));
    agg.addTrade({ t: t0 + i * intervalMs, price: mid, qty: 18 + (i % 7) * 5, side: i % 2 === 0 ? 'buy' : 'sell' });
  }
  return {
    kind: 'snapshot',
    bucket,
    columns,
    bubbles: agg.getRecentBubbles(),
    cvd: agg.getCvdSeries(),
  };
}

test('S02-1: wheel zoom (price & time), axis drag zoom, plot pan, and auto-follow disengage/recenter', () => {
  const container = createInteractiveMockContainer(1000, 600);
  const handle = mountHeatmapPro(container, { preferWebGL2: false, bucket: 10, tickSize: 10 });
  handle.ingestEvent(makeSamplePayload(80, 5000, 10));

  const r = handle.renderer;
  const el = r.overlayCanvas;
  const layout = computeLayout(1000, 600, r.options);

  const initial = r.getViewState();
  assert.equal(initial.follow, true);
  assert.equal(initial.autoPrice, true);

  // 1. Plot wheel zoom -> zooms price and disengages autoPrice
  el.dispatchEvent('wheel', { clientX: 300, clientY: 250, deltaY: -120, shiftKey: false, preventDefault() {} });
  const afterPriceWheel = r.getViewState();
  assert.equal(afterPriceWheel.autoPrice, false);
  assert.ok((afterPriceWheel.priceTop - afterPriceWheel.priceBottom) < (initial.priceTop - initial.priceBottom));

  // 2. Shift+wheel -> zooms time
  el.dispatchEvent('wheel', { clientX: 300, clientY: 250, deltaY: -120, shiftKey: true, preventDefault() {} });
  const afterTimeWheel = r.getViewState();
  assert.ok((afterTimeWheel.tEnd - afterTimeWheel.tStart) < (initial.tEnd - initial.tStart));

  // 3. Price axis drag down -> widens price range
  const pxX = layout.rightPaneRect.x + 20;
  const pxY = layout.plotRect.y + 150;
  const spanBeforeAxisDrag = afterTimeWheel.priceTop - afterTimeWheel.priceBottom;
  el.dispatchEvent('mousedown', { clientX: pxX, clientY: pxY });
  el.dispatchEvent('mousemove', { clientX: pxX, clientY: pxY + 100 });
  el.dispatchEvent('mouseup', {});
  const afterPriceAxisDrag = r.getViewState();
  assert.ok((afterPriceAxisDrag.priceTop - afterPriceAxisDrag.priceBottom) > spanBeforeAxisDrag * 1.2);

  // Double-click on price axis -> restores autoPrice
  el.dispatchEvent('dblclick', { clientX: pxX, clientY: pxY });
  assert.equal(r.getViewState().autoPrice, true);

  // 4. Time axis drag right -> narrows time window (zooms in time)
  const txX = layout.timeAxisRect.x + 300;
  const txY = layout.timeAxisRect.y + 10;
  const tSpanBefore = r.getViewState().tEnd - r.getViewState().tStart;
  el.dispatchEvent('mousedown', { clientX: txX, clientY: txY });
  el.dispatchEvent('mousemove', { clientX: txX + 120, clientY: txY });
  el.dispatchEvent('mouseup', {});
  const tSpanAfter = r.getViewState().tEnd - r.getViewState().tStart;
  assert.ok(tSpanAfter < tSpanBefore * 0.8);

  // 5. Plot drag pan -> disengages both follow and autoPrice
  el.dispatchEvent('mousedown', { clientX: 350, clientY: 220 });
  el.dispatchEvent('mousemove', { clientX: 450, clientY: 270 });
  el.dispatchEvent('mouseup', {});
  const panned = r.getViewState();
  assert.equal(panned.follow, false);
  assert.equal(panned.autoPrice, false);

  // 6. Double-click on plot / fitView -> returns to auto-follow and autoPrice
  el.dispatchEvent('dblclick', { clientX: 350, clientY: 220 });
  const restored = r.getViewState();
  assert.equal(restored.follow, true);
  assert.equal(restored.autoPrice, true);

  handle.destroy();
});

test('S02-2: crosshair inspection and Korean tooltip rendering (시각·가격·잔량·체결·CVD)', () => {
  const container = createInteractiveMockContainer(1000, 600);
  const handle = mountHeatmapPro(container, { preferWebGL2: false, bucket: 10, tickSize: 10 });
  const payload = makeSamplePayload(40, 5000, 10);
  handle.ingestEvent(payload);

  const r = handle.renderer;
  const midSnap = r.snapshots[20];
  const wallPrice = midSnap.mid - 50; // bid wall at mid - 5*bucket

  const info = inspectAtPoint(r.snapshots, r.trades, r.cvdSeries, {
    t: midSnap.t + 1000,
    price: wallPrice,
    defaultBucket: 10,
    timeToleranceMs: 10_000,
    priceTolerance: 15,
  });
  assert.ok(info.bidQty > 0, `expected bidQty > 0 at bid wall, got ${info.bidQty}`);
  assert.ok(Number.isFinite(info.cvd), 'expected finite CVD at crosshair');

  // Inspect at mid where trades occurred
  const tradeInfo = inspectAtPoint(r.snapshots, r.trades, r.cvdSeries, {
    t: midSnap.t,
    price: midSnap.mid,
    defaultBucket: 10,
    timeToleranceMs: 10_000,
    priceTolerance: 15,
  });
  assert.ok(tradeInfo.tradeTotalVol > 0, 'expected trade volume near mid price');

  // Trigger crosshair render and verify Korean tooltip labels are drawn on overlay canvas
  r.overlayCanvas._calls.length = 0;
  r.crosshair = { x: 400, y: 260, insidePlot: true };
  r.render();
  const texts = r.overlayCanvas._calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  assert.ok(texts.includes('시각'));
  assert.ok(texts.includes('가격'));
  assert.ok(texts.includes('체결'));
  assert.ok(texts.includes('CVD'));

  handle.destroy();
});

test('S02-3: Korean settings UI, localStorage persistence, and independent COB/SVP/Volume/CVD toggles', () => {
  // Verify persistence helpers with in-memory Storage mock
  const storeMap = new Map();
  const mockStorage = {
    getItem(k) { return storeMap.has(k) ? storeMap.get(k) : null; },
    setItem(k, v) { storeMap.set(k, String(v)); },
    removeItem(k) { storeMap.delete(k); },
  };

  assert.equal(saveHeatmapSettings({
    palette: 'inferno',
    lowCutoffPct: 15,
    highCutoffPct: 90,
    bubbleScale: 1.4,
    bubbleMinVol: 25,
    showLadder: false,
    showSvp: true,
    showVolume: false,
    showCvd: false,
  }, STORAGE_KEY, mockStorage), true);

  const loaded = loadHeatmapSettings(STORAGE_KEY, mockStorage);
  assert.equal(loaded.palette, 'inferno');
  assert.equal(loaded.lowCutoffPct, 15);
  assert.equal(loaded.highCutoffPct, 90);
  assert.equal(loaded.bubbleScale, 1.4);
  assert.equal(loaded.bubbleMinVol, 25);
  assert.equal(loaded.showLadder, false);
  assert.equal(loaded.showSvp, true);
  assert.equal(loaded.showVolume, false);
  assert.equal(loaded.showCvd, false);

  resetHeatmapSettings(STORAGE_KEY, mockStorage);
  assert.deepEqual(loadHeatmapSettings(STORAGE_KEY, mockStorage), {});

  // Independent COB / SVP / CVD layout toggling
  const layoutSvpOnly = computeLayout(1200, 640, { showLadder: false, showSvp: true, showCvd: false });
  assert.equal(layoutSvpOnly.cobColW, 0);
  assert.ok(layoutSvpOnly.svpColW > 0, 'SVP must stay visible independently when COB is off');
  assert.equal(layoutSvpOnly.subpanelH, 0, 'CVD subpanel collapses cleanly when showCvd is false');

  const layoutCobOnly = computeLayout(1200, 640, { showLadder: true, showSvp: false, showCvd: true });
  assert.ok(layoutCobOnly.cobColW > 0);
  assert.equal(layoutCobOnly.svpColW, 0);
  assert.ok(layoutCobOnly.subpanelH >= 76);

  // Real-DOM container mounts Korean settings UI and cleans it up on destroy
  const domContainer = createInteractiveMockContainer(1100, 620, { realDom: true });
  const r = new HeatmapProRenderer(domContainer, { preferWebGL2: false, persistSettings: false });
  assert.ok(r.controls, 'HeatmapControls should mount on real DOM container');
  assert.equal(r.controls.isOpen(), false);
  r.controls.setOpen(true);
  assert.equal(r.controls.isOpen(), true);
  r.destroy();
  assert.equal(domContainer.children.length, 0);
  assert.equal(domContainer.ownerDocument.listenerCount(), 0);
});

test('S02-4: tick-size aligned price labels across crypto/KRX/US tick sizes', () => {
  // US stock tick 0.01
  const us = computeNiceTicks(184.12, 184.48, 8, 0.01);
  assert.ok(us.step >= 0.01);
  for (const tk of us.ticks) {
    assert.ok(Math.abs(Math.round(tk / 0.01) * 0.01 - tk) < 1e-9);
    const s = formatPrice(tk, us.step, 0.01);
    assert.ok(!s.includes('9999'));
    assert.match(s, /\.\d{2}$/);
  }

  // KRX stock tick 50 KRW (e.g. Samsung Electronics)
  const krx = computeNiceTicks(71200, 72800, 8, 50);
  assert.equal(krx.step % 50, 0);
  for (const tk of krx.ticks) {
    assert.equal(tk % 50, 0);
    assert.ok(!formatPrice(tk, krx.step, 50).includes('.'));
  }

  // Futures tick 0.25
  const fut = computeNiceTicks(5400.25, 5404.75, 8, 0.25);
  assert.equal(decimalsForStep(0.25), 2);
  for (const tk of fut.ticks) {
    assert.ok(Math.abs(Math.round(tk / 0.25) * 0.25 - tk) < 1e-9);
  }
});

test('S02-5: 1h+ continuous ingestion memory cap and reusable rasterizer grid buffer', () => {
  const container = createInteractiveMockContainer(960, 560);
  const r = new HeatmapProRenderer(container, {
    preferWebGL2: false,
    bucket: 10,
    maxSnapshots: 1200,
    maxTrades: 2000,
    maxCvdPoints: 2000,
    maxRetentionMs: 60 * 60_000, // 1 hour window
    maxMemoryBytes: 4 * 1024 * 1024, // 4 MB budget
  });

  // Simulate 90 minutes at 1 snapshot/sec (5400 snapshots) + 5400 trades
  const t0 = 1764810000000;
  const tradeBatch = [];
  for (let i = 0; i < 5400; i++) {
    const t = t0 + i * 1000;
    const v = new Float32Array(40);
    v[15] = 30;
    v[25] = 45;
    r.snapshots.push({
      kind: 'column',
      t,
      seq: i + 1,
      bucket: 10,
      kb: 5140,
      v,
      mid: 51600,
      bestBid: 51590,
      bestAsk: 51610,
      far: null,
    });
    r._snapshotBytes += 96 + v.byteLength;
    tradeBatch.push({ t, price: 51600, buyVol: 5, sellVol: 3 });
    if (tradeBatch.length >= 180) {
      r.pushTrades(tradeBatch);
      tradeBatch.length = 0;
    }
  }
  if (tradeBatch.length > 0) r.pushTrades(tradeBatch);
  r._enforceMemoryCaps();
  r.render();

  const m = r.getMetrics();
  assert.ok(m.snapshotCount <= 1200, `snapshotCount ${m.snapshotCount} exceeded cap 1200`);
  assert.ok(m.tradeCount <= 2000, `tradeCount ${m.tradeCount} exceeded cap 2000`);
  assert.ok(m.cvdCount <= 2000, `cvdCount ${m.cvdCount} exceeded cap 2000`);
  assert.ok(m.estimatedBytes < 8 * 1024 * 1024, `estimatedBytes too high: ${m.estimatedBytes}`);

  // Verify reusable grid buffer identity across frames (no per-frame Float32Array churn)
  const bufBefore = r._gridBuf;
  const gridAgain = rasterizeHeatmapGrid(r.snapshots.slice(-5), {
    gridW: m.gridW,
    gridH: m.gridH,
    tStart: r.snapshots[r.snapshots.length - 5].t,
    tEnd: r.snapshots[r.snapshots.length - 1].t + 1000,
    priceBottom: 51000,
    priceTop: 52200,
    defaultBucket: 10,
  }, bufBefore);
  assert.equal(gridAgain, bufBefore, 'rasterizeHeatmapGrid should reuse passed Float32Array');

  r.destroy();
});

test('S02-6: WebGL2 context loss triggers seamless Canvas2D fallback on a fresh canvas', () => {
  const container = createInteractiveMockContainer(960, 560, { supportWebGL2: true });
  const r = new HeatmapProRenderer(container, { preferWebGL2: true, bucket: 10 });
  assert.equal(r.backendKind, 'webgl2');

  const payload = makeSamplePayload(25, 5000, 10);
  r.setSnapshots(payload.columns, { bucket: 10 });
  r.setTrades(payload.bubbles);
  r.setCvdSeries(payload.cvd);

  const originalHeatCanvas = r.heatCanvas;
  // Simulate browser firing webglcontextlost on the WebGL2 canvas
  let prevented = false;
  originalHeatCanvas._mockGl._setLost(true);
  originalHeatCanvas.dispatchEvent('webglcontextlost', {
    preventDefault() { prevented = true; },
  });

  assert.equal(prevented, true, 'webglcontextlost must call preventDefault()');
  assert.equal(r.backendKind, '2d', 'backend must automatically fall back to Canvas2D');
  assert.notEqual(r.heatCanvas, originalHeatCanvas, 'must swap in a fresh canvas for 2D context');
  const m = r.getMetrics();
  assert.equal(m.backend, '2d');
  assert.equal(m.fallbackCount, 1);
  assert.ok(m.nonZeroCells > 50, 'Canvas2D fallback must render heatmap cells');

  r.destroy();
});

test('S02-7: HiDPI scaling, resize(), and zero leaks after destroy()', () => {
  const prevWin = globalThis.window;
  const winListeners = new Map();
  globalThis.window = {
    devicePixelRatio: 2,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  try {
    const container = createInteractiveMockContainer(800, 480);
    const r = new HeatmapProRenderer(container, { preferWebGL2: false, bucket: 10 });
    assert.equal(r.getMetrics().dpr, 2);
    assert.equal(r.heatCanvas.width, 1600);
    assert.equal(r.heatCanvas.height, 960);

    // Simulate resize + DPR change to 3x
    globalThis.window.devicePixelRatio = 3;
    r.resize(1000, 500);
    assert.equal(r.getMetrics().dpr, 3);
    assert.equal(r.heatCanvas.width, 3000);
    assert.equal(r.heatCanvas.height, 1500);

    const overlayEl = r.overlayCanvas;
    assert.ok(overlayEl.listenerCount() >= 6);

    r.destroy();
    // Idempotent second destroy & post-destroy no-op safety
    r.destroy();
    r.render();
    r.resize(1200, 700);
    r.pushSnapshot({ t: Date.now(), bids: [[100, 10]], asks: [[101, 10]] });

    assert.equal(overlayEl.listenerCount(), 0, 'all canvas listeners must be removed');
    let remainingWin = 0;
    for (const set of winListeners.values()) remainingWin += set.size;
    assert.equal(remainingWin, 0, 'all window listeners must be removed');
    assert.equal(container.children.length, 0, 'all DOM children must be removed');
    assert.equal(r.snapshots.length, 0);
    assert.equal(r.trades.length, 0);
    assert.equal(r.cvdSeries.length, 0);
    assert.equal(r._gridBuf, null);
  } finally {
    globalThis.window = prevWin;
  }
});
