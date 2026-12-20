import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const legacyInstances = [];
globalThis.__s01LegacyState = { legacyInstances };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/index.js') {
      return { shortCircuit: true, url: 'mock://vendor/open-dom-heatmap/s01.js' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://vendor/open-dom-heatmap/s01.js') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { bookToColumn } from ${JSON.stringify(bookUrl)};
          const state = globalThis.__s01LegacyState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              state.legacyInstances.push(this);
            }
            push(col) { this.cols.push(col); }
            draw() {}
            destroy() {}
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { mountDepth } = await import('../src/depth.js');
const { deskClient } = await import('../src/desk-client.js');
const {
  coerceFloat32Array,
  normalizeMarketDeskPayload,
  mountHeatmapPro,
} = await import('../src/heatmap-pro/index.js');
const { buildWideDepthColumn, createTradeBubbleAggregator } = await import('../feeds/heatmap-aggregator.mjs');

function createMockCanvas2d(width = 1100, height = 420) {
  const calls = [];
  let lastImageData = null;
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect(...args) { calls.push(['fillRect', ...args]); },
    strokeRect(...args) { calls.push(['strokeRect', ...args]); },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc(...args) { calls.push(['arc', ...args]); },
    fill() { calls.push(['fill']); },
    stroke() { calls.push(['stroke']); },
    setLineDash() {},
    fillText(text, x, y) { calls.push(['fillText', String(text), x, y]); },
    measureText(text) { return { width: String(text).length * 6.5 }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      lastImageData = imgData;
      calls.push(['putImageData', imgData.width, imgData.height]);
    },
    drawImage() { calls.push(['drawImage']); },
  };
  return {
    tagName: 'CANVAS',
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    parentNode: null,
    _calls: calls,
    _getLastImageData: () => lastImageData,
    getContext(kind) { return kind === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
  };
}

function createDomEnv(t, { width = 1100, height = 420, inBottomDock = true } = {}) {
  const storage = new Map();
  const rootStyleProps = new Map();
  const dockStyleProps = new Map();
  const resizeObservers = [];

  function makeStyle(propMap) {
    return {
      cssText: '',
      display: '',
      minHeight: '',
      height: '',
      position: '',
      overflow: '',
      setProperty(k, v) { propMap.set(k, String(v)); },
      getPropertyValue(k) { return propMap.get(k) ?? ''; },
      removeProperty(k) { propMap.delete(k); },
    };
  }

  const fakeDock = {
    id: 'bottom-dock',
    style: makeStyle(dockStyleProps),
  };

  function makeEl(tag, extra = {}) {
    const children = [];
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      hidden: false,
      textContent: '',
      href: '',
      clientWidth: width,
      clientHeight: height,
      style: makeStyle(new Map()),
      children,
      parentNode: null,
      ownerDocument: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      click() {
        for (const fn of [...(listeners.get('click') ?? [])]) fn({ type: 'click', target: this });
      },
      appendChild(child) {
        child.parentNode = this;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      querySelector(sel) {
        if (sel === '.depth-head') return children.find(c => c.className === 'depth-head') ?? null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '[data-hm-preset]') {
          return children.filter(c => c.getAttribute?.('data-hm-preset') != null);
        }
        return [];
      },
      closest(sel) {
        if (sel === '#bottom-dock' && inBottomDock) return fakeDock;
        return null;
      },
      getBoundingClientRect() {
        return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 };
      },
      ...extra,
    };
    return el;
  }

  const fakeDocument = {
    hidden: false,
    documentElement: { style: makeStyle(rootStyleProps) },
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      if (tag === 'canvas') return createMockCanvas2d(width, height);
      const el = makeEl(tag);
      el.ownerDocument = fakeDocument;
      return el;
    },
  };

  class FakeResizeObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) { this.observed.push(target); }
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }

  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
    subscribeHeatmap: deskClient.subscribeHeatmap,
    getHeatmapHistory: deskClient.getHeatmapHistory,
    getDepth: deskClient.getDepth,
    subscribeDepth: deskClient.subscribeDepth,
  };

  globalThis.window = { innerHeight: 960, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  globalThis.document = fakeDocument;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.sessionStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  };

  t.after(() => {
    for (const k of ['window', 'document', 'ResizeObserver', 'sessionStorage']) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
    deskClient.subscribeHeatmap = prev.subscribeHeatmap;
    deskClient.getHeatmapHistory = prev.getHeatmapHistory;
    deskClient.getDepth = prev.getDepth;
    deskClient.subscribeDepth = prev.subscribeDepth;
    legacyInstances.length = 0;
  });

  const container = makeEl('section');
  container.ownerDocument = fakeDocument;
  const head = makeEl('div', { className: 'depth-head' });
  head.ownerDocument = fakeDocument;
  container.appendChild(head);
  const canvasEl = createMockCanvas2d(width, height);
  container.appendChild(canvasEl);

  return {
    container,
    head,
    canvasEl,
    statusEl: makeEl('span'),
    linkEl: makeEl('a'),
    toggleButton: makeEl('button'),
    rootStyleProps,
    dockStyleProps,
    resizeObservers,
  };
}

test('S01-1: coerceFloat32Array reconstructs Float32Array serialized as plain JSON object by ws-host', () => {
  const original = new Float32Array([0, 12.5, 0, 340.25, 0, 88]);
  const wireJson = JSON.parse(JSON.stringify(original));
  assert.equal(Array.isArray(wireJson), false);
  const restored = coerceFloat32Array(wireJson);
  assert.ok(restored instanceof Float32Array);
  assert.equal(restored.length, original.length);
  assert.equal(restored[1], 12.5);
  assert.equal(restored[3], 340.25);
  assert.equal(restored[5], 88);
});

test('S01-2: adapter deduplicates live newColumns + rolling bubbles and handles JSON-serialized columns', () => {
  const t0 = 1_764_810_000_000;
  const agg = createTradeBubbleAggregator({ priceStepFn: () => 10 });
  const cols = [];
  for (let i = 0; i < 5; i++) {
    const mid = 51600 + i * 10;
    const col = buildWideDepthColumn({
      bids: [[mid - 10, 30], [mid - 50, 140]],
      asks: [[mid + 10, 25], [mid + 60, 180]],
      t: t0 + i * 1500,
      seq: i + 1,
      bucket: 10,
      nearLevels: 40,
    });
    // Simulate JSON.stringify over WebSocket turning Float32Array into plain object
    cols.push(JSON.parse(JSON.stringify(col)));
    agg.addTrade({ t: t0 + i * 1500, price: mid, qty: 20 + i * 5, side: i % 2 === 0 ? 'buy' : 'sell' });
  }

  const host = {
    clientWidth: 1000,
    clientHeight: 420,
    style: {},
    children: [],
    ownerDocument: { createElement: () => createMockCanvas2d(1000, 420) },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) this.children.splice(idx, 1); },
  };
  const handle = mountHeatmapPro(host, { preferWebGL2: false, bucket: 10 });

  // Initial snapshot broadcast (columns without newColumns)
  handle.ingestEvent({
    type: 'heatmap',
    bucket: 10,
    columns: cols.slice(0, 3),
    bubbles: agg.getRecentBubbles().slice(0, 3),
    cvd: agg.getCvdSeries().slice(0, 3),
  });
  assert.equal(handle.getSnapshotCount(), 3);
  assert.equal(handle.renderer.trades.length, 3);
  assert.ok(handle.getMetrics().nonZeroCells > 0, 'JSON-serialized Float32Array must produce lit heatmap cells');

  // Incremental live broadcast (contains BOTH full columns AND newColumns + rolling bubbles)
  handle.ingestEvent({
    type: 'heatmap',
    bucket: 10,
    columns: cols.slice(0, 4),
    newColumns: [cols[3]],
    bubbles: agg.getRecentBubbles().slice(0, 4),
    cvd: agg.getCvdSeries().slice(0, 4),
  });
  assert.equal(handle.getSnapshotCount(), 4, 'must append only newColumns without duplicating existing snapshots');
  assert.equal(handle.renderer.trades.length, 4, 'must deduplicate rolling bubbles');

  // Duplicate broadcast of same timestamp is ignored
  handle.ingestEvent({
    type: 'heatmap',
    bucket: 10,
    columns: cols.slice(0, 4),
    newColumns: [cols[3]],
    bubbles: agg.getRecentBubbles().slice(0, 4),
    cvd: agg.getCvdSeries().slice(0, 4),
  });
  assert.equal(handle.getSnapshotCount(), 4);
  assert.equal(handle.renderer.trades.length, 4);

  // normalizeMarketDeskPayload also accepts raw book snapshot fallback
  const rawNorm = normalizeMarketDeskPayload({
    bucket: 10,
    snapshot: { bids: [[51590, 20]], asks: [[51610, 15]], t: t0 + 9000 },
  }, 10);
  assert.equal(rawNorm.snapshots.length, 1);
  assert.equal(rawNorm.snapshots[0].bids[0][0], 51590);

  handle.destroy();
});

test('S01-3: mountDepth uses HeatmapPro as primary renderer, prepends history, updates --bottom-height on expand, and cleans up on destroy', async t => {
  const env = createDomEnv(t, { width: 1100, height: 420, inBottomDock: true });
  let handlers = null;
  let resolveHistory;
  let closed = 0;

  deskClient.getHeatmapHistory = () => new Promise(resolve => { resolveHistory = resolve; });
  deskClient.subscribeHeatmap = (_p, cb) => {
    handlers = cb;
    return { close() { closed += 1; } };
  };

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false }),
    {
      container: env.container,
      statusEl: env.statusEl,
      canvasEl: env.canvasEl,
      linkEl: env.linkEl,
      toggleButton: env.toggleButton,
      useEngineHeatmap: true,
      preferWebGL2: false,
    },
  );

  depth.setActive(true);
  assert.equal(legacyInstances.length, 0, 'legacy DomHeatmap must NOT be used when HeatmapPro can mount');
  assert.equal(env.canvasEl.hidden, true, 'legacy canvas is hidden while HeatmapPro is mounted');

  const proHost = env.container.children.find(c => c.getAttribute?.('data-heatmap-pro-host') === 'true');
  assert.ok(proHost, 'should create .heatmap-pro-host container');
  assert.equal(proHost.children.length, 2, 'HeatmapPro mounts dual stacked canvases (heat + overlay)');

  const t0 = 1_764_810_000_000;
  const makeWireCol = (ts, mid, seq) => JSON.parse(JSON.stringify(buildWideDepthColumn({
    bids: [[mid - 10, 45], [mid - 40, 190], [mid - 100, 320]],
    asks: [[mid + 10, 40], [mid + 50, 210], [mid + 120, 350]],
    t: ts,
    seq,
    bucket: 10,
    nearLevels: 50,
  })));

  // Live event arrives before history resolves
  handlers.onHeatmap({
    type: 'heatmap',
    bucket: 10,
    colMs: 1500,
    source: 'Binance USD-M',
    columns: [makeWireCol(t0 + 3000, 51620, 3)],
    newColumns: [makeWireCol(t0 + 3000, 51620, 3)],
    bubbles: [{ t: t0 + 3000, price: 51620, buyVol: 35, sellVol: 10 }],
    cvd: [{ t: t0 + 3000, buyVol: 35, sellVol: 10, delta: 25, cvd: 25 }],
  });
  assert.equal(depth.getState().columns, 1);

  // History resolves later and prepends earlier columns
  resolveHistory({
    bucket: 10,
    columns: [
      makeWireCol(t0, 51600, 1),
      makeWireCol(t0 + 1500, 51610, 2),
    ],
    bubbles: [{ t: t0, price: 51600, buyVol: 15, sellVol: 5 }],
    cvd: [
      { t: t0, buyVol: 15, sellVol: 5, delta: 10, cvd: 10 },
      { t: t0 + 1500, buyVol: 12, sellVol: 8, delta: 4, cvd: 14 },
    ],
  });
  await new Promise(r => setTimeout(r, 15));

  assert.equal(depth.getState().columns, 3);
  assert.equal(depth.getState().collectedSince, t0);

  // Verify overlay canvas rendered Bookmap columns (가격, COB, SVP, CVD) without float tails
  const overlayCanvas = proHost.children[1];
  const texts = overlayCanvas._calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  assert.ok(texts.includes('가격'));
  assert.ok(texts.includes('COB'));
  assert.ok(texts.includes('SVP'));
  assert.ok(texts.includes('CVD'));
  assert.ok(!texts.some(txt => /99999/.test(txt)), `float tail found in price axis: ${texts.join(', ')}`);

  // Verify "높이 확대" button updates --bottom-height (NOT --bottom-dock-height) and keeps minHeight=0
  const toolbar = env.head.children.find(c => c.getAttribute?.('data-depth-controls') === 'true');
  assert.ok(toolbar, 'should mount toolbar controls in .depth-head');
  const expandBtn = toolbar.children.find(c => c.getAttribute?.('data-depth-expand') === 'true');
  assert.ok(expandBtn, 'should render 높이 확대 button in bottom dock');
  expandBtn.click();
  assert.equal(expandBtn.textContent, '기본 높이');
  assert.ok(env.dockStyleProps.has('--bottom-height'), 'must set --bottom-height CSS variable');
  assert.equal(env.container.style.minHeight, '0', 'must keep minHeight=0 so panel does not overflow dock');

  // Toggle back to default height
  expandBtn.click();
  assert.equal(expandBtn.textContent, '높이 확대');
  assert.equal(env.dockStyleProps.has('--bottom-height'), false);

  // Destroy cleans up everything
  depth.destroy();
  assert.equal(closed, 1);
  assert.equal(env.container.children.find(c => c.getAttribute?.('data-heatmap-pro-host') === 'true'), undefined);
  assert.equal(env.canvasEl.hidden, false, 'restores legacy canvas visibility on destroy');
});
