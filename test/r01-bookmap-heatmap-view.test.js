import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const r01Heatmaps = [];
globalThis.__r01TestState = { r01Heatmaps };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/index.js') {
      return { shortCircuit: true, url: 'mock://vendor/open-dom-heatmap/r01.js' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://vendor/open-dom-heatmap/r01.js') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { bookToColumn } from ${JSON.stringify(bookUrl)};
          const state = globalThis.__r01TestState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this._dirty = false;
              this.drawCalls = 0;
              state.r01Heatmaps.push(this);
            }
            push(col) {
              this.cols.push(col);
              this._dirty = true;
            }
            draw() {
              this.drawCalls += 1;
              if (typeof this.options?.onDraw === 'function') {
                const ctx = this.canvas.getContext('2d');
                const width = this.canvas.clientWidth || 1200;
                const height = this.canvas.clientHeight || 420;
                const rightPad = this.options.rightPad ?? 84;
                const colW = this.options.colW ?? 4;
                const end = this.cols.length - 1;
                const center = 51520;
                const ppp = 6;
                this.options.onDraw(ctx, {
                  width,
                  height,
                  xEnd: width - rightPad,
                  colW,
                  end,
                  cols: this.cols,
                  priceOfY: y => center + (height / 2 - y) / ppp,
                  yOfPrice: p => height / 2 - (p - center) * ppp,
                  xOfIndex: i => (width - rightPad) - (end - i + 1) * colW,
                });
              }
            }
            destroy() {}
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { mountDepth, formatPriceForBucket } = await import('../src/depth.js');
const { deskClient } = await import('../src/desk-client.js');
const { drawVolumeCvdSubpanel } = await import('../src/heatmap-subpanel.js');
const { createLocalOrderbook } = await import('../feeds/orderbook-local.mjs');

function makeEnv(t, { width = 1200, height = 420 } = {}) {
  const storage = new Map();
  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
    subscribeHeatmap: deskClient.subscribeHeatmap,
    getHeatmapHistory: deskClient.getHeatmapHistory,
  };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.document = { hidden: false, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  globalThis.sessionStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
  };

  t.after(() => {
    for (const k of ['window', 'document', 'sessionStorage']) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]);
      else delete globalThis[k];
    }
    deskClient.subscribeHeatmap = prev.subscribeHeatmap;
    deskClient.getHeatmapHistory = prev.getHeatmapHistory;
    r01Heatmaps.length = 0;
  });

  const ops = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { ops.push(['save']); },
    restore() { ops.push(['restore']); },
    beginPath() { ops.push(['beginPath']); },
    rect(x, y, w, h) { ops.push(['rect', x, y, w, h]); },
    clip() { ops.push(['clip']); },
    clearRect(x, y, w, h) { ops.push(['clearRect', x, y, w, h]); },
    fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h, ctx.fillStyle]); },
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    arc(x, y, r, s, e) { ops.push(['arc', x, y, r, s, e]); },
    fill() { ops.push(['fill', ctx.fillStyle]); },
    stroke() { ops.push(['stroke', ctx.strokeStyle]); },
    fillText(text, x, y) { ops.push(['fillText', String(text), x, y]); },
    ops,
  };
  const makeEl = () => ({
    hidden: false,
    textContent: '',
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    setAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    getContext: type => (type === '2d' ? ctx : null),
  });
  return {
    ctx,
    ui: {
      container: makeEl(),
      statusEl: makeEl(),
      canvasEl: makeEl(),
      linkEl: makeEl(),
      toggleButton: makeEl(),
    },
  };
}

test('R01-1: formatPriceForBucket removes IEEE-754 floating-point artifacts', () => {
  assert.equal(formatPriceForBucket(51541.3999992, 0.1), '51,541.4');
  assert.equal(formatPriceForBucket(51728.5999992, 0.1), '51,728.6');
  assert.equal(formatPriceForBucket(51500.0000004, 1), '51,500');
  assert.equal(formatPriceForBucket(0.12340000001, 0.0001), '0.1234');
});

test('R01-2: live onHeatmap renders immediately without blocking on pending getHeatmapHistory, and history prepends cleanly', async t => {
  const { ctx, ui } = makeEnv(t);
  let handlers = null;
  let resolveHistory;
  deskClient.getHeatmapHistory = () => new Promise(resolve => { resolveHistory = resolve; });
  deskClient.subscribeHeatmap = (_p, cb) => {
    handlers = cb;
    return { close() {} };
  };

  const depth = mountDepth(() => ({ market: 'crypto', symbol: 'BTCUSDT' }), { ...ui, useEngineHeatmap: true });
  depth.setActive(true);

  const t0 = 1_700_000_000_000;
  const v = new Float32Array(40);
  v.fill(10);
  v[8] = 500; // liquidity wall
  v[30] = 600; // liquidity wall

  // Live event arrives BEFORE history resolves
  handlers.onHeatmap({
    bucket: 0.1,
    colMs: 1500,
    source: 'Binance USD-M',
    newColumns: [{ observed: t0 + 3000, mid: 51520, kb: 515000, v }],
    snapshot: { bids: [[51519.9, 42], [51518.0, 210]], asks: [[51520.1, 35], [51522.0, 180]], t: t0 + 3000 },
    bubbles: [{ t: t0 + 3000, price: 51520, buyVol: 15, sellVol: 3 }],
    cvd: [{ t: t0 + 3000, buyVol: 15, sellVol: 3, cvd: 12 }],
  });

  // Must NOT be blocked on historyPending!
  assert.equal(r01Heatmaps.length, 1);
  assert.equal(depth.getState().columns, 1);

  // Now history resolves with earlier columns
  resolveHistory({
    bucket: 0.1,
    colMs: 1500,
    columns: [
      { observed: t0, mid: 51519, kb: 515000, v },
      { observed: t0 + 1500, mid: 51519.5, kb: 515000, v },
    ],
    bubbles: [{ t: t0, price: 51519, buyVol: 5, sellVol: 1 }],
    cvd: [
      { t: t0, buyVol: 5, sellVol: 1, cvd: 4 },
      { t: t0 + 1500, buyVol: 2, sellVol: 4, cvd: 2 },
    ],
  });
  await new Promise(r => setTimeout(r, 10));

  assert.equal(depth.getState().columns, 3);
  assert.equal(depth.getState().collectedSince, t0);

  // Draw and verify liquidity cells, best bid/ask lines, COB header, and clean price labels
  ctx.ops.length = 0;
  r01Heatmaps[r01Heatmaps.length - 1].draw();

  const strokes = ctx.ops.filter(op => op[0] === 'stroke').map(op => op[1]);
  assert.ok(strokes.includes('#22c55e'), 'should draw green best-bid step line');
  assert.ok(strokes.includes('#ef4444'), 'should draw red best-ask step line');
  assert.ok(strokes.includes('#facc15'), 'should draw yellow CVD line');

  const texts = ctx.ops.filter(op => op[0] === 'fillText').map(op => op[1]);
  assert.ok(texts.includes('COB'), 'should draw right-side COB ladder header on wide viewport');
  assert.ok(!texts.some(txt => /\.\d{5,}/.test(txt)), `price labels must not have float artifacts: ${texts.join(', ')}`);

  depth.destroy();
});

test('R01-3: drawVolumeCvdSubpanel sorts out-of-order timestamps to prevent backwards CVD diagonal lines', () => {
  const ops = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() {},
    restore() {},
    beginPath() { ops.push(['beginPath']); },
    rect() {},
    clip() {},
    fillRect() {},
    moveTo(x, y) { ops.push(['moveTo', x, y]); },
    lineTo(x, y) { ops.push(['lineTo', x, y]); },
    stroke() { ops.push(['stroke', ctx.strokeStyle]); },
  };
  // Intentionally out-of-order series (reproducing repeated full-window broadcast)
  const series = [
    { t: 1000, buyVol: 10, sellVol: 2, cvd: 8 },
    { t: 3000, buyVol: 5, sellVol: 1, cvd: 12 },
    { t: 2000, buyVol: 4, sellVol: 6, cvd: 10 },
    { t: 4000, buyVol: 8, sellVol: 2, cvd: 18 },
  ];
  drawVolumeCvdSubpanel(ctx, series, {
    timeToX: t => (t / 1000) * 50,
    x: 0,
    y: 0,
    width: 400,
    height: 80,
    showGauge: false,
  });

  const lineXs = ops
    .filter(op => op[0] === 'moveTo' || op[0] === 'lineTo')
    .map(op => op[1]);
  assert.ok(lineXs.length >= 4);
  for (let i = 1; i < lineXs.length; i += 1) {
    assert.ok(lineXs[i] >= lineXs[i - 1], `CVD x must be monotonically non-decreasing: ${lineXs.join(', ')}`);
  }
});

test('R01-4: createLocalOrderbook connectTimeoutMs recovers from stalled CONNECTING WebSocket', async () => {
  let connectCount = 0;
  class HangingWs extends EventEmitter {
    constructor() {
      super();
      connectCount += 1;
      this.readyState = 0; // CONNECTING
    }
    terminate() { this.readyState = 3; }
    close() { this.readyState = 3; }
  }

  const errors = [];
  const book = createLocalOrderbook({
    market: 'crypto',
    symbol: 'BTCUSDT',
    connectTimeoutMs: 25,
    WebSocketImpl: HangingWs,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ lastUpdateId: 1, bids: [], asks: [] }) }),
    onError: err => errors.push(err.message),
  });
  book.start();
  await new Promise(r => setTimeout(r, 70));
  book.stop();

  assert.ok(errors.some(m => m.includes('connect timeout')), `expected connect timeout error, got: ${errors.join('; ')}`);
  assert.ok(connectCount >= 1);
});
