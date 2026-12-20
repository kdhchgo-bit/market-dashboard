import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const heatmapInstances = [];
globalThis.__depthBookmapTestState = { heatmapInstances };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/index.js') {
      return { shortCircuit: true, url: 'mock://vendor/open-dom-heatmap/bookmap.js' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://vendor/open-dom-heatmap/bookmap.js') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { bookToColumn } from ${JSON.stringify(bookUrl)};
          const state = globalThis.__depthBookmapTestState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this._dirty = false;
              this.drawCalls = 0;
              this.destroyed = false;
              state.heatmapInstances.push(this);
            }
            push(col) {
              this.cols.push(col);
              this._dirty = true;
            }
            draw() {
              this.drawCalls += 1;
              if (typeof this.options?.onDraw === 'function') {
                const ctx = this.canvas.getContext('2d');
                const width = this.canvas.clientWidth || 640;
                const height = this.canvas.clientHeight || 360;
                const rightPad = this.options.rightPad ?? 84;
                const colW = this.options.colW ?? 4;
                const end = this.cols.length - 1;
                this.options.onDraw(ctx, {
                  width,
                  height,
                  xEnd: width - rightPad,
                  colW,
                  end,
                  cols: this.cols,
                  priceOfY: y => 50000 - (y - height / 2),
                  yOfPrice: p => height / 2 - (p - 50000),
                  xOfIndex: i => (width - rightPad) - (end - i + 1) * colW,
                });
              }
            }
            destroy() {
              this.destroyed = true;
            }
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { mountDepth } = await import('../src/depth.js');
const { deskClient } = await import('../src/desk-client.js');
const { BOOKMAP_STOPS, buildBookmapPalette } = await import('../src/heatmap-colormap.js');

function createFakeEnv(t) {
  const storage = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  function makeEmitter(map) {
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
    };
  }

  function makeCanvasContext() {
    const ops = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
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
      fillText(text, x, y) { ops.push(['fillText', text, x, y]); },
      ops,
    };
    return ctx;
  }

  function makeElement(tagName) {
    const listeners = new Map();
    const attrs = new Map();
    const ctx = makeCanvasContext();
    return {
      tagName,
      hidden: false,
      textContent: '',
      href: '',
      width: 640,
      height: 360,
      clientWidth: 640,
      clientHeight: 360,
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      getContext(type) { return type === '2d' ? ctx : null; },
    };
  }

  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
    subscribeHeatmap: deskClient.subscribeHeatmap,
  };

  globalThis.window = makeEmitter(winListeners);
  globalThis.document = { hidden: false, getElementById: () => null, ...makeEmitter(docListeners) };
  globalThis.sessionStorage = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, val) => storage.set(key, String(val)),
  };

  t.after(() => {
    for (const key of ['window', 'document', 'sessionStorage']) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else delete globalThis[key];
    }
    deskClient.subscribeHeatmap = prev.subscribeHeatmap;
    heatmapInstances.length = 0;
  });

  return { makeElement };
}

function makeUi(env) {
  const container = env.makeElement('SECTION');
  const statusEl = env.makeElement('P');
  const canvasEl = env.makeElement('CANVAS');
  const linkEl = env.makeElement('A');
  const toggleButton = env.makeElement('BUTTON');
  container.hidden = true;
  return { container, statusEl, canvasEl, linkEl, toggleButton };
}

test('Bookmap full-view applies BOOKMAP_STOPS palette, draws trade bubbles and volume/CVD subpanel, and preserves getState()', t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);
  let handlers = null;
  let closed = 0;

  deskClient.subscribeHeatmap = (_params, cb) => {
    handlers = cb;
    return { close() { closed += 1; } };
  };

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false }),
    { ...ui, useEngineHeatmap: true },
  );

  assert.deepEqual(depth.getState(), { enabled: false, columns: 0, collectedSince: null });

  depth.setActive(true);
  assert.deepEqual(depth.getState(), { enabled: true, columns: 0, collectedSince: null });
  assert.ok(handlers);

  const t0 = 1_700_000_000_000;
  const t1 = t0 + 1500;
  const t2 = t1 + 1500;

  handlers.onHeatmap({
    bucket: 10,
    colMs: 1500,
    source: 'Binance Engine',
    columns: [
      { observed: t0, mid: 50000, kb: 4990, v: [0, 5, 10, 20] },
      { observed: t1, mid: 50010, kb: 4990, v: [0, 8, 12, 18] },
    ],
    bubbles: [
      { t: t0, price: 50000, buyVol: 12, sellVol: 2 },
      { t: t1, price: 50015, vol: 9, side: 'sell' },
    ],
    cvd: [
      { t: t0, buyVol: 15, sellVol: 5 },
      { t: t1, buyVol: 8, sellVol: 18 },
    ],
  });

  assert.equal(heatmapInstances.length, 1);
  const chart = heatmapInstances[0];
  const expectedPalette = buildBookmapPalette();
  assert.deepEqual(chart.options.palette, expectedPalette.abgr);
  assert.equal(
    chart.options.background,
    `rgb(${BOOKMAP_STOPS[0][1]}, ${BOOKMAP_STOPS[0][2]}, ${BOOKMAP_STOPS[0][3]})`,
  );

  assert.deepEqual(depth.getState(), {
    enabled: true,
    columns: 2,
    collectedSince: t0,
  });

  const ctx = ui.canvasEl.getContext('2d');
  ctx.ops.length = 0;
  chart.draw();

  const arcOps = ctx.ops.filter(op => op[0] === 'arc');
  assert.equal(arcOps.length, 2, 'should draw both buy and sell trade bubbles');

  const fillOps = ctx.ops.filter(op => op[0] === 'fill');
  assert.ok(fillOps.some(op => op[1] === 'rgba(34, 197, 94, 0.65)'));
  assert.ok(fillOps.some(op => op[1] === 'rgba(239, 68, 68, 0.65)'));

  const subpanelBg = ctx.ops.find(
    op => op[0] === 'fillRect' && op[3] === 640 - 84 && op[5] === 'rgba(11, 15, 25, 0.72)',
  );
  assert.ok(subpanelBg, 'should render bottom volume/CVD subpanel within plot width');
  assert.ok(subpanelBg[2] >= 360 - 88 && subpanelBg[2] <= 360 - 40);

  const cvdStroke = ctx.ops.find(op => op[0] === 'stroke' && op[1] === '#facc15');
  assert.ok(cvdStroke, 'should stroke CVD line in yellow');

  // Incremental update with only bubbles + cvd (no new columns) triggers redraw
  ctx.ops.length = 0;
  const drawsBefore = chart.drawCalls;
  handlers.onHeatmap({
    newColumns: [{ observed: t2, mid: 50020, kb: 4990, v: [0, 10, 15, 25] }],
    bubbles: [{ t: t2, price: 50020, buyVol: 25, sellVol: 0 }],
    cvd: [{ t: t2, buyVol: 25, sellVol: 3 }],
  });
  assert.equal(depth.getState().columns, 3);

  handlers.onHeatmap({
    bubbles: [{ t: t2, price: 50025, buyVol: 30, sellVol: 0 }],
    cvd: [{ t: t2, buyVol: 30, sellVol: 4 }],
  });
  assert.equal(chart.drawCalls, drawsBefore + 1);
  assert.ok(ctx.ops.some(op => op[0] === 'arc'));
  assert.ok(ctx.ops.some(op => op[0] === 'stroke' && op[1] === '#facc15'));

  depth.setActive(false);
  assert.equal(closed, 1);
  assert.deepEqual(depth.getState(), { enabled: false, columns: 0, collectedSince: null });

  depth.destroy();
});
