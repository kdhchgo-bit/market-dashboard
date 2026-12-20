import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const heatmapInstances = [];
globalThis.__domHeatmapBookTestState = { heatmapInstances };

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/open-dom-heatmap/index.js') {
      return { shortCircuit: true, url: 'mock://vendor/open-dom-heatmap/index.js' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://vendor/open-dom-heatmap/index.js') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export { bookToColumn } from ${JSON.stringify(bookUrl)};
          const state = globalThis.__domHeatmapBookTestState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this.destroyed = false;
              this.resizeCalls = 0;
              this.drawCalls = 0;
              state.heatmapInstances.push(this);
            }
            push(col) {
              this.cols.push(col);
            }
            resize() {
              this.resizeCalls += 1;
            }
            draw() {
              this.drawCalls += 1;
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

const { bestPrices, bookToBuckets, bookToColumn } = await import('../vendor/open-dom-heatmap/book.js');
const { mountDepth } = await import('../src/depth.js');
const { deskClient } = await import('../src/desk-client.js');

// ---------------------------------------------------------------------------
// 1. vendor/open-dom-heatmap/book.js unit tests
// ---------------------------------------------------------------------------

test('bestPrices handles empty, one-sided, nullish, and multi-shape books', () => {
  assert.deepEqual(bestPrices([], []), { bid: NaN, ask: NaN });
  assert.deepEqual(bestPrices(null, undefined), { bid: NaN, ask: NaN });
  assert.deepEqual(bestPrices(new Map(), {}), { bid: NaN, ask: NaN });

  const bidOnly = bestPrices([[100, 5]], []);
  assert.equal(bidOnly.bid, 100);
  assert.ok(Number.isNaN(bidOnly.ask));

  const askOnly = bestPrices([], [[105, 3]]);
  assert.ok(Number.isNaN(askOnly.bid));
  assert.equal(askOnly.ask, 105);

  const mapBids = new Map([['99.5', '2'], ['101.25', '4']]);
  const objAsks = { '104.0': '1', '102.5': 3 };
  assert.deepEqual(bestPrices(mapBids, objAsks), { bid: 101.25, ask: 102.5 });
});

test('bestPrices handles unsorted levels and ignores zero, negative, and NaN quantities', () => {
  const bids = [
    [98, 5],
    [105, 0],
    [104, -3],
    [103, NaN],
    [102, 'not-a-number'],
    [101, 2],
    [99, 8],
  ];
  const asks = [
    [110, 4],
    [102, 0],
    [103, -1],
    [104, NaN],
    [106, 7],
    [108, 2],
  ];
  assert.deepEqual(bestPrices(bids, asks), { bid: 101, ask: 106 });

  const allInvalid = bestPrices([[100, 0], [99, -5], [98, NaN]], [[101, 0], [102, -1]]);
  assert.ok(Number.isNaN(allInvalid.bid));
  assert.ok(Number.isNaN(allInvalid.ask));
});

test('bookToBuckets sums duplicate/unsorted levels, ignores invalid quantities, and separates bid/ask rounding', () => {
  // bucket = 10, kLo = 8 (80..90), kHi = 13 (130..140) => length 6
  const bids = [
    [95, 2],      // floor(95/10) = 9 -> idx 1
    [90, 3],      // floor(90/10) = 9 -> idx 1 (duplicate bucket)
    [99.9, 1.5],  // floor(99.9/10) = 9 -> idx 1 (same level / bucket)
    [100, 4],     // floor(100/10) = 10 -> idx 2 (exact boundary rounds down to 10)
    [70, 99],     // out of range (k=7 < kLo=8)
    [150, 99],    // out of range (k=15 > kHi=13)
    [110, 0],     // ignored
    [110, -5],    // ignored
    [110, NaN],   // ignored
  ];
  const asks = [
    [110, 5],     // ceil(110/10) = 11 -> idx 3 (exact boundary rounds up to 11)
    [100.1, 2],   // ceil(100.1/10) = 11 -> idx 3 (duplicate bucket)
    [100, 6],     // ceil(100/10) = 10 -> idx 2 (exact 100 ask rounds up to k=10, while bid 100 -> k=10? Wait: bid 99.9->9, bid 100->10, ask 100.1->11)
    [125, 1],     // ceil(125/10) = 13 -> idx 5
    [125, 2],     // duplicate exact price -> idx 5 sums to 3
    [131, 50],    // ceil(131/10) = 14 > kHi=13 -> out of range
    [120, -2],    // ignored
  ];

  // Use a separate spread check first: bid at 100, ask at 100.01 -> bid k=10, ask k=11 (never share bucket)
  const spreadRes = bookToBuckets([[100, 4]], [[100.01, 7]], { bucket: 10, kLo: 9, kHi: 12 });
  assert.equal(spreadRes.kb, 9);
  assert.ok(spreadRes.v instanceof Float32Array);
  assert.deepEqual(Array.from(spreadRes.v), [0, 4, 7, 0]);

  // Sub-tick floating point precision check (e.g. 0.3 / 0.1 = 2.9999999999999996)
  const fpRes = bookToBuckets([[0.3, 2]], [[0.4, 3]], { bucket: 0.1, kLo: 2, kHi: 5 });
  assert.deepEqual(Array.from(fpRes.v), [0, 2, 3, 0]);

  const res = bookToBuckets(bids, asks, { bucket: 10, kLo: 8, kHi: 13 });
  assert.equal(res.kb, 8);
  assert.ok(res.v instanceof Float32Array);
  assert.equal(res.v.length, 6);
  assert.deepEqual(Array.from(res.v), [0, 6.5, 10, 7, 0, 3]);

  // Inverted range kHi < kLo yields empty Float32Array
  const emptyRange = bookToBuckets(bids, asks, { bucket: 10, kLo: 15, kHi: 10 });
  assert.equal(emptyRange.kb, 15);
  assert.equal(emptyRange.v.length, 0);
});

test('bookToColumn produces gap column for empty/one-sided books and structured column with optional far grid', () => {
  const emptyCol = bookToColumn([], [], { seq: 1, bucket: 10 });
  assert.equal(emptyCol.seq, 1);
  assert.equal(emptyCol.kb, 0);
  assert.equal(emptyCol.v, null);
  assert.ok(Number.isNaN(emptyCol.mid));

  const oneSidedCol = bookToColumn([[100, 1]], [], { seq: 2, bucket: 10 });
  assert.equal(oneSidedCol.seq, 2);
  assert.equal(oneSidedCol.kb, 0);
  assert.equal(oneSidedCol.v, null);
  assert.ok(Number.isNaN(oneSidedCol.mid));

  // Default rows = 200 -> 2 * 200 + 1 = 401 buckets around kMid
  const defaultCol = bookToColumn([[100, 3]], [[110, 5]], { seq: 7, bucket: 10 });
  assert.equal(defaultCol.seq, 7);
  assert.equal(defaultCol.mid, 105);
  assert.equal(defaultCol.kb, 10 - 200);
  assert.ok(defaultCol.v instanceof Float32Array);
  assert.equal(defaultCol.v.length, 401);
  assert.equal(defaultCol.v[200], 3); // k=10
  assert.equal(defaultCol.v[201], 5); // k=11

  // Custom rows + far coarse depth
  const colWithFar = bookToColumn(
    [[95, 2], [50, 10]],
    [[105, 4], [180, 12]],
    {
      seq: 9,
      bucket: 10,
      rows: 2,
      far: { g: 50, lo: 50, hi: 199 },
    },
  );
  assert.equal(colWithFar.seq, 9);
  assert.equal(colWithFar.mid, 100);
  assert.equal(colWithFar.kb, 8); // kMid=10 - 2
  assert.deepEqual(Array.from(colWithFar.v), [0, 2, 0, 4, 0]);
  assert.ok(colWithFar.far);
  assert.equal(colWithFar.far.g, 50);
  assert.equal(colWithFar.far.base, 1); // floor(50 / 50)
  assert.ok(colWithFar.far.v instanceof Float32Array);
  // k=1 (50..100): bid 50 (+10), bid 95 (+2) = 12; k=2 (100..150): ask 105 -> ceil(105/50)=3!
  // Wait: ceil(105/50) = 3, ceil(180/50) = 4 (out of range since m = floor(199/50) - 1 + 1 = 3 => k=1,2,3)
  assert.deepEqual(Array.from(colWithFar.far.v), [12, 0, 4]);
});

// ---------------------------------------------------------------------------
// 2. src/depth.js mountDepth lifecycle & control tests
// ---------------------------------------------------------------------------

function createDepthTestEnv(t) {
  const docListeners = new Map();
  const winListeners = new Map();
  const storage = new Map();
  const resizeObservers = [];
  const activeTimers = new Map();
  let nextTimerId = 1;

  function makeEmitter(map) {
    return {
      addEventListener(type, fn) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        map.get(type)?.delete(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of [...(map.get(type) ?? [])]) fn(event);
      },
      listenerCount(type) {
        return map.get(type)?.size ?? 0;
      },
    };
  }

  function makeElement(tagName) {
    const listeners = new Map();
    const attrs = new Map();
    const ctxOps = [];
    const ctx = {
      fillStyle: '',
      font: '',
      clearRect(x, y, w, h) {
        ctxOps.push(['clearRect', x, y, w, h]);
      },
      fillText(text, x, y) {
        ctxOps.push(['fillText', text, x, y]);
      },
      ops: ctxOps,
    };
    return {
      tagName,
      hidden: false,
      textContent: '',
      href: '',
      width: 600,
      height: 300,
      clientWidth: 600,
      clientHeight: 300,
      setAttribute(name, value) {
        attrs.set(name, String(value));
      },
      getAttribute(name) {
        return attrs.get(name) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      click() {
        for (const fn of [...(listeners.get('click') ?? [])]) fn({ type: 'click', target: this });
      },
      listenerCount(type) {
        return listeners.get(type)?.size ?? 0;
      },
      getContext(type) {
        return type === '2d' ? ctx : null;
      },
    };
  }

  const winEmitter = makeEmitter(winListeners);
  const docEmitter = makeEmitter(docListeners);

  const fakeWindow = {
    addEventListener: winEmitter.addEventListener,
    removeEventListener: winEmitter.removeEventListener,
    dispatch: winEmitter.dispatch,
    listenerCount: winEmitter.listenerCount,
  };
  const fakeDocument = {
    hidden: false,
    getElementById: () => null,
    addEventListener: docEmitter.addEventListener,
    removeEventListener: docEmitter.removeEventListener,
    dispatch: docEmitter.dispatch,
    listenerCount: docEmitter.listenerCount,
  };

  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.observed = [];
      this.disconnected = false;
      resizeObservers.push(this);
    }
    observe(target) {
      this.observed.push(target);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this.callback([]);
    }
  }

  const fakeSessionStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, val) {
      storage.set(key, String(val));
    },
    clear() {
      storage.clear();
    },
  };

  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    ResizeObserver: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver'),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    getDepth: deskClient.getDepth,
    subscribeDepth: deskClient.subscribeDepth,
  };

  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.sessionStorage = fakeSessionStorage;
  globalThis.setTimeout = (fn, delay) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, delay });
    return id;
  };
  globalThis.clearTimeout = id => {
    activeTimers.delete(id);
  };

  t.after(() => {
    for (const key of ['window', 'document', 'ResizeObserver', 'sessionStorage']) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else delete globalThis[key];
    }
    globalThis.setTimeout = prev.setTimeout;
    globalThis.clearTimeout = prev.clearTimeout;
    deskClient.getDepth = prev.getDepth;
    deskClient.subscribeDepth = prev.subscribeDepth;
    heatmapInstances.length = 0;
  });

  return {
    win: fakeWindow,
    doc: fakeDocument,
    storage,
    resizeObservers,
    activeTimers,
    makeElement,
    async flush() {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test('mountDepth setActive(false)/setActive(true) stops and resumes polling & stream subscriptions', async t => {
  const env = createDepthTestEnv(t);
  const container = env.makeElement('SECTION');
  const statusEl = env.makeElement('P');
  const canvasEl = env.makeElement('CANVAS');
  const linkEl = env.makeElement('A');
  const toggleButton = env.makeElement('BUTTON');
  container.hidden = true;

  let mode = { market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false };
  let getDepthCalls = 0;
  let lastSignal = null;
  let subscribeCalls = 0;
  let streamClosed = 0;
  let streamHandlers = null;

  deskClient.getDepth = async (_params, { signal }) => {
    getDepthCalls += 1;
    lastSignal = signal;
    return {
      bids: [[50000, 2], [49990, 1]],
      asks: [[50010, 3], [50020, 4]],
      source: 'Binance',
      retryMs: 1500,
    };
  };
  deskClient.subscribeDepth = (_params, handlers) => {
    subscribeCalls += 1;
    streamHandlers = handlers;
    return {
      close() {
        streamClosed += 1;
      },
    };
  };

  const depth = mountDepth(() => mode, { container, statusEl, canvasEl, linkEl, toggleButton });
  assert.equal(getDepthCalls, 0);
  assert.equal(env.activeTimers.size, 0);

  // setActive(true) starts polling and schedules next sample timer
  depth.setActive(true);
  assert.equal(toggleButton.getAttribute('aria-expanded'), 'true');
  assert.equal(getDepthCalls, 1);
  await env.flush();

  assert.equal(heatmapInstances.length, 1);
  const firstChart = heatmapInstances[0];
  assert.equal(firstChart.cols.length, 1);
  assert.equal(env.activeTimers.size, 1);

  // setActive(false) aborts signal, clears pending timer, destroys chart, clears canvas
  depth.setActive(false);
  assert.equal(toggleButton.getAttribute('aria-expanded'), 'false');
  assert.equal(lastSignal.aborted, true);
  assert.equal(env.activeTimers.size, 0);
  assert.equal(firstChart.destroyed, true);
  assert.ok(canvasEl.getContext('2d').ops.some(op => op[0] === 'clearRect'));

  // setActive(true) resumes polling and restores saved columns from sessionStorage
  depth.setActive(true);
  assert.equal(getDepthCalls, 2);
  await env.flush();
  assert.equal(heatmapInstances.length, 2);
  assert.ok(heatmapInstances[1].cols.length >= 2);
  assert.equal(env.activeTimers.size, 1);

  // Switch to US TotalView stream mode, verify setActive(false) closes subscription and setActive(true) resubscribes
  mode = { market: 'us', symbol: 'AAPL', broker: false, usDepth: true };
  depth.reset();
  assert.equal(env.activeTimers.size, 0, 'polling timer cleared when switching to stream mode');
  assert.equal(subscribeCalls, 1);

  streamHandlers.onDepth({
    bids: [[190.0, 10], [189.9, 20]],
    asks: [[190.1, 15], [190.2, 25]],
  });
  const streamChart = heatmapInstances.at(-1);
  assert.equal(streamChart.cols.length, 1);

  depth.setActive(false);
  assert.equal(streamClosed, 1);
  assert.equal(streamChart.destroyed, true);

  // Stale stream callback after setActive(false) must be ignored
  streamHandlers.onDepth({
    bids: [[191.0, 5]],
    asks: [[191.1, 5]],
  });
  assert.equal(streamChart.cols.length, 1);

  depth.setActive(true);
  assert.equal(subscribeCalls, 2);

  depth.destroy();
  assert.equal(streamClosed, 2);
});

test('mountDepth reset() clears canvas state and restarts only when active', async t => {
  const env = createDepthTestEnv(t);
  const container = env.makeElement('SECTION');
  const statusEl = env.makeElement('P');
  const canvasEl = env.makeElement('CANVAS');
  const linkEl = env.makeElement('A');
  const toggleButton = env.makeElement('BUTTON');
  container.hidden = false; // initially active when toggleButton + !panel.hidden

  let getDepthCalls = 0;
  deskClient.getDepth = async () => {
    getDepthCalls += 1;
    return {
      bids: [[1000, 5], [990, 2]],
      asks: [[1010, 4], [1020, 6]],
      source: 'TestFeed',
      retryMs: 2000,
    };
  };
  deskClient.subscribeDepth = () => ({ close() {} });

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'ETHUSDT', broker: false, usDepth: false }),
    { container, statusEl, canvasEl, linkEl, toggleButton },
  );

  // Note: mountDepth does not auto-reset on mount; setActive(true) starts it
  depth.setActive(true);
  await env.flush();
  assert.equal(getDepthCalls, 1);
  const ctx = canvasEl.getContext('2d');
  const clearBeforeReset = ctx.ops.filter(op => op[0] === 'clearRect').length;
  const chartBeforeReset = heatmapInstances.at(-1);

  // reset() while active clears canvas, destroys old chart, and starts fresh sampling
  depth.reset();
  const clearAfterActiveReset = ctx.ops.filter(op => op[0] === 'clearRect').length;
  assert.equal(clearAfterActiveReset, clearBeforeReset + 1);
  assert.equal(chartBeforeReset.destroyed, true);
  assert.equal(getDepthCalls, 2);
  await env.flush();
  assert.equal(env.activeTimers.size, 1);

  // reset() while inactive clears canvas/timer/chart and does NOT start sampling
  depth.setActive(false);
  const clearBeforeInactiveReset = ctx.ops.filter(op => op[0] === 'clearRect').length;
  depth.reset();
  const clearAfterInactiveReset = ctx.ops.filter(op => op[0] === 'clearRect').length;
  assert.equal(clearAfterInactiveReset, clearBeforeInactiveReset + 1);
  assert.equal(getDepthCalls, 2);
  assert.equal(env.activeTimers.size, 0);

  depth.destroy();
});

test('mountDepth destroy() cleans up ResizeObserver, pagehide, visibilitychange, click listeners, and timers cleanly', async t => {
  const env = createDepthTestEnv(t);
  const container = env.makeElement('SECTION');
  const statusEl = env.makeElement('P');
  const canvasEl = env.makeElement('CANVAS');
  const linkEl = env.makeElement('A');
  const toggleButton = env.makeElement('BUTTON');
  container.hidden = true;

  let getDepthCalls = 0;
  deskClient.getDepth = async () => {
    getDepthCalls += 1;
    return {
      bids: [[50000, 1], [49995, 2]],
      asks: [[50005, 1], [50010, 2]],
      source: 'Binance',
      retryMs: 1500,
    };
  };
  deskClient.subscribeDepth = () => ({ close() {} });

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'SOLUSDT', broker: false, usDepth: false }),
    { container, statusEl, canvasEl, linkEl, toggleButton },
  );

  assert.equal(env.resizeObservers.length, 1);
  const observer = env.resizeObservers[0];
  assert.deepEqual(observer.observed, [canvasEl]);
  assert.equal(observer.disconnected, false);
  assert.equal(toggleButton.listenerCount('click'), 1);
  assert.equal(env.win.listenerCount('pagehide'), 1);
  assert.equal(env.doc.listenerCount('visibilitychange'), 1);

  // Toggle active via click, verify sample + resize + visibilitychange save work before destroy
  toggleButton.click();
  await env.flush();
  assert.equal(getDepthCalls, 1);
  assert.equal(env.activeTimers.size, 1);
  const chart = heatmapInstances.at(-1);

  observer.trigger();
  assert.equal(chart.resizeCalls, 1);

  env.storage.clear();
  env.doc.hidden = true;
  env.doc.dispatch('visibilitychange');
  assert.equal(env.storage.size, 1, 'visibilitychange while hidden saves depth history before destroy');

  env.storage.clear();
  env.win.dispatch('pagehide');
  assert.equal(env.storage.size, 1, 'pagehide saves depth history before destroy');

  // Destroy cleans up everything
  depth.destroy();
  assert.equal(chart.destroyed, true);
  assert.equal(env.activeTimers.size, 0);
  assert.equal(observer.disconnected, true);
  assert.equal(toggleButton.listenerCount('click'), 0);
  assert.equal(env.win.listenerCount('pagehide'), 0);
  assert.equal(env.doc.listenerCount('visibilitychange'), 0);

  // Dispatching events after destroy causes no errors, no saves, and no new sampling
  env.storage.clear();
  observer.trigger();
  env.win.dispatch('pagehide');
  env.doc.dispatch('visibilitychange');
  toggleButton.click();
  await env.flush();

  assert.equal(chart.resizeCalls, 1);
  assert.equal(env.storage.size, 0);
  assert.equal(getDepthCalls, 1);
  assert.equal(env.activeTimers.size, 0);
});
