import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/vendor/')) {
      const abs = path.join(repoRoot, specifier.slice(1));
      return { url: pathToFileURL(abs).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { deskClient } = await import('../src/desk-client.js');
const { mountDepth } = await import('../src/depth.js');

function createMockCanvas(width = 1100, height = 420) {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    clip() {},
    arc() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText() {},
    measureText(s) { return { width: String(s).length * 6 }; },
    createRadialGradient() { return { addColorStop() {} }; },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData() {},
    drawImage() {},
  };
  return {
    tagName: 'CANVAS',
    nodeType: 1,
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    hidden: false,
    style: {},
    parentNode: null,
    getContext(k) { return k === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width, height, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
  };
}

function createFakeEl(tag = 'div', width = 1100, height = 420) {
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    className: '',
    textContent: '',
    hidden: false,
    clientWidth: width,
    clientHeight: height,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    ownerDocument: null,
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    },
    querySelector() { return null; },
    setAttribute(k, v) { this[k] = v; },
    getAttribute(k) { return this[k] ?? null; },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 }; },
  };
  return el;
}

function makeFakeDom(t) {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const doc = {
    hidden: false,
    getElementById() { return null; },
    createElement(tag) {
      if (tag === 'canvas') return createMockCanvas(1100, 420);
      const el = createFakeEl(tag, 1100, 420);
      el.ownerDocument = doc;
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
    documentElement: { style: { setProperty() {} } },
  };
  const win = {
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.window = win;
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  });
  const container = doc.createElement('section');
  const canvas = doc.createElement('canvas');
  const statusEl = doc.createElement('span');
  const toggleBtn = doc.createElement('button');
  container.appendChild(canvas);
  return { container, canvas, statusEl, toggleBtn };
}

test('H4-V09-1: detached probeEngineHeatmap starts subscribeHeatmap immediately (0ms) and stays on engine when history rejects', async t => {
  const ui = makeFakeDom(t);
  const orig = {
    subscribeHeatmap: deskClient.subscribeHeatmap,
    getHeatmapHistory: deskClient.getHeatmapHistory,
    subscribeTrades: deskClient.subscribeTrades,
    getPrints: deskClient.getPrints,
    getDepth: deskClient.getDepth,
  };
  t.after(() => Object.assign(deskClient, orig));

  let subHeatmapCalls = 0;
  let subHeatmapClosed = false;
  let subHeatmapHandlers = null;
  let subTradesCalls = 0;
  let getDepthCalls = 0;
  let rejectHistory;

  deskClient.subscribeHeatmap = (_params, handlers) => {
    subHeatmapCalls += 1;
    subHeatmapHandlers = handlers;
    return { close() { subHeatmapClosed = true; } };
  };
  deskClient.getHeatmapHistory = () => new Promise((_res, rej) => { rejectHistory = rej; });
  deskClient.subscribeTrades = () => {
    subTradesCalls += 1;
    return { close() {} };
  };
  deskClient.getPrints = async () => ({ prints: [] });
  deskClient.getDepth = async () => {
    getDepthCalls += 1;
    return { bids: [], asks: [] };
  };

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false }),
    {
      container: ui.container,
      statusEl: ui.statusEl,
      canvasEl: ui.canvas,
      toggleButton: ui.toggleBtn,
      useEngineHeatmap: true,
      probeEngineHeatmap: true,
    },
  );
  t.after(() => depth.destroy());

  depth.setActive(true);

  // subscribeHeatmap MUST be called synchronously (0ms delay), BEFORE getHeatmapHistory resolves!
  assert.equal(subHeatmapCalls, 1, 'subscribeHeatmap must start immediately without waiting for getHeatmapHistory');
  assert.equal(subTradesCalls, 0, 'useEngineHeatmap must not open duplicate client subscribeTrades');

  // Reject getHeatmapHistory (transient timeout/error): must NOT close subscribeHeatmap or lock into legacy
  rejectHistory(new Error('timeout'));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(subHeatmapClosed, false, 'transient history failure must not close subscribeHeatmap');
  assert.equal(getDepthCalls, 0, 'transient history failure must not fall back to legacy polling');

  // Live heatmap event arrives immediately through subscribeHeatmap
  const t0 = 1_764_810_000_000;
  subHeatmapHandlers.onHeatmap({
    type: 'heatmap',
    bucket: 10,
    columns: [{ observed: t0, seq: 1, kb: 9495, v: new Float32Array([10, 20, 30]), mid: 95000 }],
    bubbles: [{ t: t0, price: 95000, buyVol: 15, sellVol: 5 }],
    cvd: [{ t: t0, buyVol: 15, sellVol: 5, delta: 10, cvd: 10 }],
  });

  const st = depth.getState();
  assert.equal(st.columns, 1);
  assert.equal(st.bubbles, 1, 'getState().bubbles must expose bubble count');
  assert.equal(st.cvd, 1, 'getState().cvd must expose CVD series count');
  assert.deepEqual(depth.getTradeStats(), { bubbles: 1, cvd: 1 });
  // Backward compatibility with existing deepEqual tests on getState()
  assert.deepEqual(st, { enabled: true, columns: 1, collectedSince: t0 });
});

test('H4-V09-2: non-engine startLegacyDepthTransport restores attachTradeFeeds (subscribeTrades + getPrints)', async t => {
  const ui = makeFakeDom(t);
  const orig = {
    subscribeTrades: deskClient.subscribeTrades,
    getPrints: deskClient.getPrints,
    getDepth: deskClient.getDepth,
  };
  t.after(() => Object.assign(deskClient, orig));

  let subTradesCalls = 0;
  let subTradesClosed = false;
  let tradeHandlers = null;
  let getPrintsCalls = 0;

  deskClient.subscribeTrades = (_params, handlers) => {
    subTradesCalls += 1;
    tradeHandlers = handlers;
    return { close() { subTradesClosed = true; } };
  };
  deskClient.getPrints = async () => {
    getPrintsCalls += 1;
    return { prints: [{ time: 1764810000, price: 95000, qty: 4, side: 'ask', id: 'p-1' }] };
  };
  deskClient.getDepth = async () => ({
    bids: [[95000, 10]],
    asks: [[95010, 12]],
    source: 'binance',
    retryMs: 60000,
  });

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false }),
    {
      container: ui.container,
      statusEl: ui.statusEl,
      canvasEl: ui.canvas,
      toggleButton: ui.toggleBtn,
      useEngineHeatmap: false,
    },
  );
  t.after(() => depth.destroy());

  depth.setActive(true);
  await new Promise(r => setTimeout(r, 20));

  assert.equal(getPrintsCalls, 1, 'non-engine legacy path must call getPrints');
  assert.equal(subTradesCalls, 1, 'non-engine legacy path must restore subscribeTrades');

  tradeHandlers.onTrades([{ time: 1764810001, price: 95010, qty: 6, side: 'ask', id: 'p-2' }]);
  assert.ok(depth.getState().bubbles >= 2, 'legacy path must collect trade bubbles');
  assert.ok(depth.getState().cvd >= 2, 'legacy path must collect CVD points');

  depth.setActive(false);
  assert.equal(subTradesClosed, true, 'legacy subscribeTrades must close cleanly on setActive(false)');
});
