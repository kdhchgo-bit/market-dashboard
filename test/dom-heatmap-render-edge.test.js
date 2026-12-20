import test from 'node:test';
import assert from 'node:assert/strict';
import { DomHeatmap } from '../vendor/open-dom-heatmap/chart.js';
import {
  bestPrices,
  bookToBuckets,
  bookToColumn,
  Columnizer,
} from '../vendor/open-dom-heatmap/book.js';
import { GAP_RESET } from '../vendor/open-dom-heatmap/processor.js';

function createFakeEnv(t, { width = 320, height = 240, dpr = 1 } = {}) {
  const prev = {
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    addEventListener: globalThis.addEventListener,
    removeEventListener: globalThis.removeEventListener,
    document: globalThis.document,
    ImageData: globalThis.ImageData,
    devicePixelRatio: globalThis.devicePixelRatio,
  };

  let nextRafId = 1;
  const rafQueue = new Map();
  const cancelledRafs = [];
  const winListeners = new Map();
  const createdCanvases = [];

  class FakeImageData {
    constructor(w, h) {
      this.width = w;
      this.height = h;
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  }

  function makeEmitter(map) {
    return {
      addEventListener(type, fn, opts) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add({ fn, opts });
      },
      removeEventListener(type, fn) {
        const set = map.get(type);
        if (!set) return;
        for (const entry of [...set]) {
          if (entry.fn === fn) set.delete(entry);
        }
        if (set.size === 0) map.delete(type);
      },
      dispatch(type, event = {}) {
        const set = map.get(type);
        if (!set) return;
        for (const entry of [...set]) entry.fn(event);
      },
      listenerCount(type) {
        if (type) return map.get(type)?.size ?? 0;
        let total = 0;
        for (const set of map.values()) total += set.size;
        return total;
      },
    };
  }

  function createFakeCanvas(w = width, h = height) {
    const canvasListeners = new Map();
    const emitter = makeEmitter(canvasListeners);
    const drawCalls = [];

    const ctx = {
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      font: '',
      imageSmoothingEnabled: true,
      calls: drawCalls,
      fillRect(x, y, cw, ch) {
        drawCalls.push({ op: 'fillRect', args: [x, y, cw, ch] });
      },
      clearRect(x, y, cw, ch) {
        drawCalls.push({ op: 'clearRect', args: [x, y, cw, ch] });
      },
      setTransform(a, b, c, d, e, f) {
        drawCalls.push({ op: 'setTransform', args: [a, b, c, d, e, f] });
      },
      drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
        drawCalls.push({ op: 'drawImage', args: [sx, sy, sw, sh, dx, dy, dw, dh], img });
      },
      putImageData(img, dx, dy) {
        drawCalls.push({ op: 'putImageData', args: [dx, dy], width: img?.width, height: img?.height });
      },
      beginPath() {
        drawCalls.push({ op: 'beginPath', args: [] });
      },
      moveTo(x, y) {
        drawCalls.push({ op: 'moveTo', args: [x, y] });
      },
      lineTo(x, y) {
        drawCalls.push({ op: 'lineTo', args: [x, y] });
      },
      stroke() {
        drawCalls.push({ op: 'stroke', args: [] });
      },
      fillText(text, x, y) {
        drawCalls.push({ op: 'fillText', args: [x, y], text });
      },
    };

    const canvas = {
      clientWidth: w,
      clientHeight: h,
      width: 0,
      height: 0,
      style: {},
      ctx,
      getContext(kind, opts) {
        drawCalls.push({ op: 'getContext', args: [], kind, opts });
        return ctx;
      },
      getBoundingClientRect() {
        return {
          left: 0,
          top: 0,
          width: canvas.clientWidth,
          height: canvas.clientHeight,
          right: canvas.clientWidth,
          bottom: canvas.clientHeight,
        };
      },
      addEventListener: emitter.addEventListener,
      removeEventListener: emitter.removeEventListener,
      dispatch: emitter.dispatch,
      listenerCount: emitter.listenerCount,
    };
    createdCanvases.push(canvas);
    return canvas;
  }

  const winEmitter = makeEmitter(winListeners);

  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelledRafs.push(id);
    rafQueue.delete(id);
  };
  globalThis.addEventListener = winEmitter.addEventListener;
  globalThis.removeEventListener = winEmitter.removeEventListener;
  globalThis.ImageData = FakeImageData;
  globalThis.devicePixelRatio = dpr;
  globalThis.document = {
    createElement(tag) {
      if (tag === 'canvas') return createFakeCanvas(0, 0);
      return {};
    },
  };

  t.after(() => {
    globalThis.requestAnimationFrame = prev.requestAnimationFrame;
    globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
    globalThis.addEventListener = prev.addEventListener;
    globalThis.removeEventListener = prev.removeEventListener;
    globalThis.document = prev.document;
    globalThis.ImageData = prev.ImageData;
    globalThis.devicePixelRatio = prev.devicePixelRatio;
  });

  const mainCanvas = createFakeCanvas(width, height);

  return {
    canvas: mainCanvas,
    ctx: mainCanvas.ctx,
    createFakeCanvas,
    createdCanvases,
    rafQueue,
    cancelledRafs,
    win: winEmitter,
    flushRaf(maxFrames = 1) {
      let ran = 0;
      while (ran < maxFrames && rafQueue.size > 0) {
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of entries) cb();
        ran++;
      }
      return ran;
    },
    assertNoNaNCoords(ctx = mainCanvas.ctx) {
      for (const call of ctx.calls) {
        for (const val of call.args) {
          assert.equal(
            Number.isFinite(val),
            true,
            `Expected finite coordinate in ${call.op}, got ${val} (${JSON.stringify(call.args)})`,
          );
        }
      }
    },
  };
}

function makeBook(midPrice = 500, spread = 10, levels = 12, baseSize = 10) {
  const bids = [];
  const asks = [];
  for (let i = 0; i < levels; i++) {
    bids.push([midPrice - spread / 2 - i * 5, baseSize + (i % 4) * 5]);
    asks.push([midPrice + spread / 2 + i * 5, baseSize + ((i + 1) % 4) * 5]);
  }
  return { bids, asks };
}

test('book.js handles empty/missing/mixed book shapes, bucket rounding, far depth, and Columnizer timers', () => {
  assert.deepEqual(bestPrices(null, undefined), { bid: NaN, ask: NaN });
  assert.deepEqual(bestPrices([], [[100, 0], [105, -2]]), { bid: NaN, ask: NaN });

  const emptyCol = bookToColumn([], [], { seq: 1, bucket: 5 });
  assert.deepEqual(emptyCol, { seq: 1, kb: 0, v: null, mid: NaN });

  const oneSidedCol = bookToColumn([[100, 10]], [], { seq: 2, bucket: 5 });
  assert.deepEqual(oneSidedCol, { seq: 2, kb: 0, v: null, mid: NaN });

  // Bids round DOWN onto their bucket; asks round UP onto their bucket.
  const mapBids = new Map([[99.9, 4], [95.1, 2]]);
  const objAsks = { '100.1': '3', '105.0': '5' };
  const buckets = bookToBuckets(mapBids, objAsks, { bucket: 5, kLo: 18, kHi: 22 });
  assert.equal(buckets.kb, 18);
  assert.equal(buckets.v.length, 5);
  assert.equal(buckets.v[19 - 18], 6); // 95.1 and 99.9 both floor to bucket 19
  assert.equal(buckets.v[20 - 18], 0); // spread bucket 20 stays empty
  assert.equal(buckets.v[21 - 18], 8); // 100.1 and 105.0 both ceil to bucket 21

  const colWithFar = bookToColumn(
    [['99', '10'], ['90', '5']],
    [['101', '8'], ['115', '6']],
    { seq: 3, bucket: 5, rows: 4, far: { g: 20, lo: 60, hi: 140 } },
  );
  assert.equal(colWithFar.seq, 3);
  assert.equal(colWithFar.mid, 100);
  assert.ok(colWithFar.v instanceof Float32Array);
  assert.ok(colWithFar.far);
  assert.equal(colWithFar.far.g, 20);
  assert.ok(colWithFar.far.v instanceof Float32Array);

  // Columnizer spike filter & wall-time seq gaps & start()/stop() timer lifecycle
  let liveBook = makeBook(500, 10, 6, 12);
  const emitted = [];
  const cz = new Columnizer(() => liveBook, { bucket: 5, rows: 10, colMs: 250, spikeFilter: true }, (c) => emitted.push(c));
  const c1 = cz.sample(1000);
  assert.equal(c1.seq, 1);
  liveBook = { bids: [[495, 20], [490, 5]], asks: [[505, 8], [510, 5]] };
  const c2 = cz.sample(1250);
  assert.equal(c2.seq, 2);
  // Spike filter caps c2 bucket at min(c1, c2) for persisting buckets
  const k495 = Math.floor(495 / 5);
  assert.equal(c2.v[k495 - c2.kb], 12);
  // Missing intervals jump seq forward; empty book resets spikeFilter prev
  liveBook = { bids: [], asks: [] };
  const cGap = cz.sample(2250);
  assert.equal(cGap.seq, 6);
  assert.equal(cGap.v, null);
  assert.equal(cz.prev, null);

  cz.start();
  assert.ok(cz.timer !== null);
  const sameTimer = cz.timer;
  cz.start();
  assert.equal(cz.timer, sameTimer);
  cz.stop();
  assert.equal(cz.timer, null);
});

test('DomHeatmap.push() accepts empty/missing/valid columns, advances history, caps length, and handles reset() cleanly', async (t) => {
  const env = createFakeEnv(t);
  const chart = new DomHeatmap(env.canvas, { bucket: 5, colMs: 250, maxColumns: 5 });
  try {

  // Valid column
  const { bids, asks } = makeBook(500, 10, 10);
  const col1 = bookToColumn(bids, asks, { seq: 1, bucket: 5, rows: 20 });
  chart.push(col1);
  assert.equal(chart.cols.length, 1);
  assert.equal(chart.res.length, 1);
  assert.equal(chart.res[0].h.length, col1.v.length);
  assert.equal(chart._dirty, true);
  assert.equal(chart._pend, 1);

  // Empty/gap columns (v: null and empty Float32Array)
  chart.push(bookToColumn([], [], { seq: 2, bucket: 5 }));
  chart.push({ seq: 3, kb: 0, v: new Float32Array(0), mid: NaN });
  assert.equal(chart.cols.length, 3);
  assert.equal(chart.res.length, 3);
  assert.equal(chart.res[1].h.length, 0);
  assert.equal(chart.res[2].h.length, 0);

  // Missing columns via large seq jump (> GAP_RESET) followed by valid column
  const colAfterGap = bookToColumn(bids, asks, { seq: 3 + GAP_RESET + 5, bucket: 5, rows: 20 });
  chart.push(colAfterGap);
  assert.equal(chart.cols.length, 4);
  assert.equal(chart.res[3].h.length, colAfterGap.v.length);

  // Capping history at maxColumns while not following adjusts endIndex
  chart.follow = false;
  chart.endIndex = 3;
  chart.push(bookToColumn(bids, asks, { seq: 50, bucket: 5, rows: 20 }));
  chart.push(bookToColumn(bids, asks, { seq: 51, bucket: 5, rows: 20 }));
  chart.push(bookToColumn(bids, asks, { seq: 52, bucket: 5, rows: 20 }));
  assert.equal(chart.cols.length, 5);
  assert.equal(chart.res.length, 5);
  assert.equal(chart.cols[0].seq, 3);
  assert.equal(chart.cols[4].seq, 52);
  assert.equal(chart.endIndex, 1); // 3 - 2 dropped columns
  assert.equal(chart._key, '');

  // Queues push() while _busy (during async setHistory/recolour)
  chart._busy = true;
  chart.push(bookToColumn(bids, asks, { seq: 53, bucket: 5, rows: 20 }));
  assert.equal(chart.cols.length, 5);
  await chart._recolour();
  assert.equal(chart.cols.length, 5);
  assert.equal(chart.cols[4].seq, 53);

  // StableProcessor.reset() followed by restarted seq push()
  chart.proc.reset();
  assert.equal(chart.proc.lastSeq, null);
  assert.equal(Number.isNaN(chart.proc.cut.L), true);
  assert.equal(chart.proc._empty, 0);
  chart.push(bookToColumn(bids, asks, { seq: 1, bucket: 5, rows: 20 }));
  assert.equal(chart.cols.length, 5);
  assert.equal(chart.proc.lastSeq, 1);

  // DomHeatmap full reset via setHistory([]) followed by fresh push()
  await chart.setHistory([]);
  assert.equal(chart.cols.length, 0);
  assert.equal(chart.res.length, 0);
  assert.equal(chart._dirty, true);
  assert.equal(chart._key, '');
  chart.push(bookToColumn(bids, asks, { seq: 1, bucket: 5, rows: 20 }));
  assert.equal(chart.cols.length, 1);
  assert.equal(chart.res.length, 1);
  } finally {
    chart.destroy();
  }
});

test('DomHeatmap._dirty = true; draw() renders cleanly on zero-size canvases without throwing or NaN', (t) => {
  for (const [w, h] of [[0, 0], [0, 200], [300, 0], [-10, 100]]) {
    const env = createFakeEnv(t, { width: w, height: h });
    const chart = new DomHeatmap(env.canvas, { bucket: 5, colMs: 250 });
    chart.push(bookToColumn(makeBook(500).bids, makeBook(500).asks, { seq: 1, bucket: 5, rows: 20 }));
    env.ctx.calls.length = 0;

    chart._dirty = true;
    assert.doesNotThrow(() => chart.draw());
    assert.equal(env.canvas.width, 0);
    assert.equal(env.canvas.height, 0);
    assert.equal(env.ctx.calls.length, 0);
    env.assertNoNaNCoords();
    chart.destroy();
  }
});

test('DomHeatmap._dirty = true; draw() renders cleanly on normal-size canvases without throwing or NaN coordinates', (t) => {
  const env = createFakeEnv(t, { width: 320, height: 240, dpr: 2 });
  const overlayCalls = [];
  const chart = new DomHeatmap(env.canvas, {
    bucket: 5,
    colMs: 250,
    colW: 4,
    rightPad: 40,
    midLine: '#ffffff',
    onDraw(ctx, self) {
      overlayCalls.push({ width: self.width, height: self.height, xEnd: self.xEnd });
    },
  });
  let chartEmpty;
  try {

  // 1) Empty history on normal-size canvas
  env.ctx.calls.length = 0;
  chart._dirty = true;
  assert.doesNotThrow(() => chart.draw());
  assert.equal(env.canvas.width, 640);
  assert.equal(env.canvas.height, 480);
  assert.ok(env.ctx.calls.some((c) => c.op === 'fillRect' && c.args[2] === 640 && c.args[3] === 480));
  env.assertNoNaNCoords();

  // 2) Valid + empty/gap columns + far depth + midLine + onDraw
  const book1 = makeBook(500, 10, 15, 20);
  const book2 = makeBook(525, 10, 15, 25);
  chart.push(bookToColumn(book1.bids, book1.asks, { seq: 1, bucket: 5, rows: 20, far: { g: 25, lo: 300, hi: 700 } }));
  chart.push({ seq: 2, kb: 0, v: null, mid: NaN });
  chart.push(bookToColumn(book2.bids, book2.asks, { seq: 3, bucket: 5, rows: 20, far: { g: 25, lo: 300, hi: 700 } }));

  env.ctx.calls.length = 0;
  chart._dirty = true;
  assert.doesNotThrow(() => chart.draw());
  assert.ok(Number.isFinite(chart.ppp) && chart.ppp > 0);
  assert.ok(Number.isFinite(chart.center) && chart.center > 0);
  assert.ok(Number.isFinite(chart.yOfPrice(525)));
  assert.ok(Number.isFinite(chart.priceOfY(120)));
  assert.ok(Number.isFinite(chart.xOfIndex(0)));
  assert.ok(Number.isFinite(chart.indexOfX(200)));
  assert.equal(overlayCalls.length, 1);
  assert.ok(env.ctx.calls.some((c) => c.op === 'drawImage'));
  assert.ok(env.ctx.calls.some((c) => c.op === 'moveTo'));
  assert.ok(env.ctx.calls.some((c) => c.op === 'lineTo'));
  env.assertNoNaNCoords();

  // 3) Incremental scroll draw on next push via rAF loop
  const book3 = makeBook(530, 10, 15, 30);
  chart.push(bookToColumn(book3.bids, book3.asks, { seq: 4, bucket: 5, rows: 20, far: { g: 25, lo: 300, hi: 700 } }));
  env.ctx.calls.length = 0;
  assert.equal(env.flushRaf(1), 1);
  assert.equal(chart._dirty, false);
  assert.ok(env.ctx.calls.some((c) => c.op === 'drawImage'));
  env.assertNoNaNCoords();

  // 4) All-empty columns should not throw
  const emptyCanvas = env.createFakeCanvas(200, 150);
  chartEmpty = new DomHeatmap(emptyCanvas, { bucket: 5, colMs: 250 });
  chartEmpty.push({ seq: 1, kb: 0, v: null, mid: NaN });
  chartEmpty._dirty = true;
  assert.doesNotThrow(() => chartEmpty.draw());
  } finally {
    chartEmpty?.destroy();
    chart.destroy();
  }
});

test('DomHeatmap.destroy() cleans up internal rAFs and event listeners safely', (t) => {
  const env = createFakeEnv(t, { width: 320, height: 240 });
  const chart = new DomHeatmap(env.canvas, { bucket: 5, colMs: 250 });

  const initialRaf = chart._raf;
  assert.ok(initialRaf > 0);
  assert.equal(env.rafQueue.has(initialRaf), true);
  assert.equal(env.canvas.listenerCount('wheel'), 1);
  assert.equal(env.canvas.listenerCount('pointerdown'), 1);
  assert.equal(env.canvas.listenerCount('dblclick'), 1);
  assert.equal(env.win.listenerCount('pointermove'), 1);
  assert.equal(env.win.listenerCount('pointerup'), 1);
  assert.equal(env.win.listenerCount('resize'), 1);

  // Verify listeners work before destroy()
  chart.push(bookToColumn(makeBook(500).bids, makeBook(500).asks, { seq: 1, bucket: 5, rows: 20 }));
  chart._dirty = true;
  chart.draw();
  chart._dirty = false;
  env.win.dispatch('resize', {});
  assert.equal(chart._dirty, true);

  // Destroy cleans up rAF + all canvas & global listeners
  chart.destroy();
  assert.ok(env.cancelledRafs.includes(initialRaf));
  assert.equal(env.rafQueue.size, 0);
  assert.equal(env.canvas.listenerCount(), 0);
  assert.equal(env.win.listenerCount(), 0);

  // Second destroy() call is a safe no-op
  assert.doesNotThrow(() => chart.destroy());

  // Events dispatched after destroy() do not trigger dirty flags or drawing
  chart._dirty = false;
  env.ctx.calls.length = 0;
  env.win.dispatch('resize', {});
  env.canvas.dispatch('wheel', { deltaY: -100, clientY: 120, preventDefault() {} });
  env.canvas.dispatch('pointerdown', { clientX: 50, clientY: 50 });
  env.win.dispatch('pointermove', { clientX: 80, clientY: 70 });
  env.win.dispatch('pointerup', {});
  env.canvas.dispatch('dblclick', {});
  assert.equal(chart._dirty, false);
  assert.equal(env.flushRaf(2), 0);
  assert.equal(env.ctx.calls.length, 0);
});
