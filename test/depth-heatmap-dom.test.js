import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const heatmapInstances = [];
globalThis.__depthHeatmapDomTestState = { heatmapInstances };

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
          const state = globalThis.__depthHeatmapDomTestState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this._dirty = false;
              this.drawCalls = 0;
              this.dirtyAtDraw = [];
              this.destroyed = false;
              state.heatmapInstances.push(this);
            }
            push(col) {
              this.cols.push(col);
              this._dirty = true;
            }
            draw() {
              this.drawCalls += 1;
              this.dirtyAtDraw.push(this._dirty);
              if (typeof this.options?.onDraw === 'function') {
                const ctx = this.canvas.getContext('2d');
                const width = this.canvas.clientWidth || 600;
                const height = this.canvas.clientHeight || 300;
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
const { createMarketFeed } = await import('../src/market-data.js');

function createFakeEnv(t) {
  const winListeners = new Map();
  const docListeners = new Map();
  const storage = new Map();
  const resizeObservers = [];
  const timers = new Map();
  let nextTimerId = 1;
  let fakeNow = 1_700_000_000_000;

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
    setItem(key, value) {
      storage.set(key, String(value));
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
    now: Date.now,
    getDepth: deskClient.getDepth,
    subscribeDepth: deskClient.subscribeDepth,
    subscribeTrades: deskClient.subscribeTrades,
  };

  globalThis.window = fakeWindow;
  globalThis.document = fakeDocument;
  globalThis.ResizeObserver = FakeResizeObserver;
  globalThis.sessionStorage = fakeSessionStorage;
  Date.now = () => fakeNow;
  globalThis.setTimeout = (fn, delay) => {
    const id = nextTimerId++;
    timers.set(id, { fn, delay });
    return id;
  };
  globalThis.clearTimeout = id => {
    timers.delete(id);
  };

  t.after(() => {
    for (const key of ['window', 'document', 'ResizeObserver', 'sessionStorage']) {
      if (prev[key]) Object.defineProperty(globalThis, key, prev[key]);
      else delete globalThis[key];
    }
    globalThis.setTimeout = prev.setTimeout;
    globalThis.clearTimeout = prev.clearTimeout;
    Date.now = prev.now;
    deskClient.getDepth = prev.getDepth;
    deskClient.subscribeDepth = prev.subscribeDepth;
    deskClient.subscribeTrades = prev.subscribeTrades;
    heatmapInstances.length = 0;
  });

  async function flushMicrotasks() {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  }

  return {
    win: fakeWindow,
    doc: fakeDocument,
    storage,
    resizeObservers,
    timers,
    makeElement,
    flush: flushMicrotasks,
    advanceTime(ms) {
      fakeNow += ms;
    },
    async runNextTimer() {
      const next = timers.entries().next().value;
      if (!next) return false;
      const [id, entry] = next;
      timers.delete(id);
      fakeNow += entry.delay ?? 0;
      await entry.fn();
      await flushMicrotasks();
      return true;
    },
  };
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

test('Crypto and US public snapshot polling respects retryMs, renders status, and toggles Cboe link', async t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);
  let mode = { market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false };

  const requests = [];
  const replies = [
    {
      bids: [[50000, 2], [49990, 1]],
      asks: [[50010, 3], [50020, 4]],
      source: 'Binance',
      retryMs: 4200,
    },
    {
      bids: [],
      asks: [],
      source: 'Binance',
      message: '호가 수집 대기',
      retryMs: 3100,
    },
    new Error('스냅샷 조회 실패'),
    {
      bids: [[190.0, 10], [189.99, 5]],
      asks: [[190.01, 8], [190.02, 4]],
      source: 'Cboe',
    },
    {
      bids: [[190.1, 7], [190.09, 3]],
      asks: [[190.11, 6], [190.12, 2]],
      source: 'Cboe',
      retryMs: 6500,
    },
  ];

  deskClient.getDepth = async (params, { signal }) => {
    requests.push({ params, signal });
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  deskClient.subscribeDepth = () => {
    throw new Error('subscribeDepth should not be called in public polling mode');
  };

  const depth = mountDepth(() => mode, ui);
  assert.equal(requests.length, 0);

  // Crypto public polling
  depth.setActive(true);
  assert.equal(ui.linkEl.hidden, true);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].params, { market: 'crypto', symbol: 'BTCUSDT' });
  await env.flush();

  assert.equal(ui.statusEl.textContent, 'Binance · 실행 중 축적');
  assert.equal(heatmapInstances.length, 1);
  assert.equal(heatmapInstances[0].cols.length, 1);
  assert.equal(env.timers.size, 1);
  assert.equal([...env.timers.values()][0].delay, 4200);

  // Empty book response updates status and respects retryMs
  assert.equal(await env.runNextTimer(), true);
  assert.equal(requests.length, 2);
  assert.equal(ui.statusEl.textContent, '호가 수집 대기');
  assert.equal([...env.timers.values()][0].delay, 3100);

  // Error falls back to default samplePeriod (1500ms) and renders error message
  assert.equal(await env.runNextTimer(), true);
  assert.equal(requests.length, 3);
  assert.equal(ui.statusEl.textContent, '스냅샷 조회 실패');
  assert.equal([...env.timers.values()][0].delay, 1500);

  // Switch to US public snapshot polling (period = 10000ms, Cboe official link shown)
  mode = { market: 'us', symbol: 'AAPL', broker: false, usDepth: false };
  depth.reset();
  assert.equal(ui.linkEl.hidden, false);
  assert.equal(ui.linkEl.href, 'https://www.cboe.com/us/equities/market_statistics/book/AAPL');
  assert.equal(ui.linkEl.textContent, 'AAPL Cboe 공식 호가창');
  await env.flush();

  assert.equal(requests.length, 4);
  assert.deepEqual(requests[3].params, { market: 'us', symbol: 'AAPL' });
  assert.equal(ui.statusEl.textContent, 'Cboe · 실행 중 축적');
  assert.equal([...env.timers.values()][0].delay, 10000);

  // Subsequent US snapshot with explicit retryMs overrides 10000ms default
  assert.equal(await env.runNextTimer(), true);
  assert.equal(requests.length, 5);
  assert.equal([...env.timers.values()][0].delay, 6500);

  depth.destroy();
});

test('US usDepth: true opens subscribeDepth stream and handles stream callbacks', async t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);

  let getDepthCalls = 0;
  let subscribeParams = null;
  let handlers = null;
  let closeCount = 0;

  deskClient.getDepth = async () => {
    getDepthCalls += 1;
    return { bids: [], asks: [], source: 'unexpected' };
  };
  deskClient.subscribeDepth = (params, cb) => {
    subscribeParams = params;
    handlers = cb;
    return {
      close() {
        closeCount += 1;
      },
    };
  };

  const depth = mountDepth(
    () => ({ market: 'us', symbol: 'NVDA', broker: false, usDepth: true }),
    ui,
  );
  depth.setActive(true);

  assert.equal(getDepthCalls, 0);
  assert.equal(env.timers.size, 0);
  assert.equal(ui.linkEl.hidden, true);
  assert.deepEqual(subscribeParams, { market: 'us', symbol: 'NVDA' });
  assert.equal(ui.statusEl.textContent, 'Nasdaq TotalView 10호가 대기 중');

  handlers.onDepth({
    bids: [[140.0, 12], [139.99, 8]],
    asks: [[140.01, 10], [140.02, 5]],
  });
  assert.equal(heatmapInstances.length, 1);
  assert.equal(heatmapInstances[0].cols.length, 1);
  assert.equal(ui.statusEl.textContent, 'Nasdaq TotalView 10호가 · 실행 중 축적');

  handlers.onError({ retryable: true, message: 'temporary disconnect' });
  assert.equal(ui.statusEl.textContent, 'Nasdaq TotalView 10호가 재연결 중');

  handlers.onError({ retryable: false, message: '권한이 필요합니다.' });
  assert.equal(ui.statusEl.textContent, '권한이 필요합니다.');

  handlers.onClose({ recoverable: true });
  assert.equal(ui.statusEl.textContent, 'Nasdaq TotalView 10호가 재연결 중');

  handlers.onUnavailable({ message: 'TotalView 스트림 불가' });
  assert.equal(closeCount, 1);
  assert.equal(ui.statusEl.textContent, 'TotalView 스트림 불가');

  depth.destroy();
  assert.equal(closeCount, 2);
});

test('KR broker: true uses subscribeTrades depth updates without getDepth or subscribeDepth', async t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);

  let getDepthCalls = 0;
  let subscribeDepthCalls = 0;
  const tradeSubscriptions = [];

  deskClient.getDepth = async () => {
    getDepthCalls += 1;
    return { bids: [], asks: [] };
  };
  deskClient.subscribeDepth = () => {
    subscribeDepthCalls += 1;
    return { close() {} };
  };
  deskClient.subscribeTrades = (params, cb) => {
    const entry = { params, cb, closed: false };
    tradeSubscriptions.push(entry);
    return {
      close() {
        entry.closed = true;
      },
    };
  };

  const depth = mountDepth(
    () => ({ market: 'kr', symbol: '005930', broker: true, usDepth: false }),
    ui,
  );
  const feed = createMarketFeed({
    access: { kr: true },
    client: deskClient,
    onFootprints: () => {},
    onStatus: () => {},
    onDepth: book => depth.accept(book),
  });

  depth.setActive(true);
  const releaseFeed = feed.subscribeBars({ exchange: 'kr', symbol: '005930', interval: '1m' }, () => {});
  await env.flush();

  assert.equal(getDepthCalls, 0);
  assert.equal(subscribeDepthCalls, 0);
  assert.equal(tradeSubscriptions.length, 1);
  assert.deepEqual(tradeSubscriptions[0].params, { market: 'kr', symbol: '005930' });
  assert.equal(ui.statusEl.textContent, '키움 10호가 대기 중');
  assert.equal([...env.timers.values()][0].delay, 5000);
  assert.equal(heatmapInstances.length, 0);

  // Deliver depth update via subscribeTrades -> createMarketFeed.onDepth -> depth.accept
  tradeSubscriptions[0].cb.onDepth({
    bids: [[70000, 100], [69900, 200]],
    asks: [[70100, 150], [70200, 250]],
    source: '키움 10호가',
  });

  assert.equal(await env.runNextTimer(), true);
  assert.equal(heatmapInstances.length, 1);
  assert.equal(heatmapInstances[0].cols.length, 1);
  assert.equal(ui.statusEl.textContent, '키움 10호가 · 실행 중 축적');
  assert.equal([...env.timers.values()][0].delay, 5000);

  // When accepted book becomes older than 30s without fresh updates, status switches to waiting
  env.advanceTime(31_000);
  assert.equal(await env.runNextTimer(), true);
  assert.equal(ui.statusEl.textContent, '신규 호가 대기 중');
  assert.equal(heatmapInstances[0].cols.length, 1);

  releaseFeed();
  depth.destroy();
  assert.equal(tradeSubscriptions[0].closed, true);
});

test('setActive(false) pauses polling/streams, document.hidden saves history, and setActive(true)/reset() resumes cleanly', async t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);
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
  deskClient.subscribeDepth = (_params, cb) => {
    subscribeCalls += 1;
    streamHandlers = cb;
    return {
      close() {
        streamClosed += 1;
      },
    };
  };

  const depth = mountDepth(() => mode, ui);
  depth.setActive(true);
  await env.flush();

  assert.equal(getDepthCalls, 1);
  assert.equal(env.timers.size, 1);
  assert.equal(heatmapInstances.length, 1);
  const firstChart = heatmapInstances[0];
  assert.equal(firstChart.cols.length, 1);

  // src/depth.js persists columns to sessionStorage on visibilitychange when document.hidden = true
  env.storage.clear();
  env.doc.hidden = true;
  env.doc.dispatch('visibilitychange');
  assert.equal(env.storage.size, 1);
  env.doc.hidden = false;
  env.doc.dispatch('visibilitychange');

  // setActive(false) aborts signal, clears polling timer, destroys chart, clears canvas
  depth.setActive(false);
  assert.equal(ui.toggleButton.getAttribute('aria-expanded'), 'false');
  assert.equal(lastSignal.aborted, true);
  assert.equal(env.timers.size, 0);
  assert.equal(firstChart.destroyed, true);
  assert.ok(ui.canvasEl.getContext('2d').ops.some(op => op[0] === 'clearRect'));

  // Calling reset() while inactive clears state without resuming polling
  depth.reset();
  assert.equal(getDepthCalls, 1);
  assert.equal(env.timers.size, 0);

  // Calling accept() while inactive is ignored
  depth.accept({ bids: [[50500, 1]], asks: [[50600, 1]] });

  // setActive(true) restores saved history and resumes polling cleanly
  depth.setActive(true);
  assert.equal(ui.toggleButton.getAttribute('aria-expanded'), 'true');
  assert.equal(getDepthCalls, 2);
  await env.flush();
  assert.equal(heatmapInstances.length, 2);
  assert.ok(heatmapInstances[1].cols.length >= 2);
  assert.equal(env.timers.size, 1);

  // Switch to US TotalView stream mode and verify pause/resume on stream subscription
  mode = { market: 'us', symbol: 'AAPL', broker: false, usDepth: true };
  depth.reset();
  assert.equal(env.timers.size, 0);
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

  // Stale stream updates while paused are ignored
  streamHandlers.onDepth({
    bids: [[191.0, 5]],
    asks: [[191.1, 5]],
  });
  assert.equal(streamChart.cols.length, 1);

  // setActive(true) and reset() while active reopen stream cleanly
  depth.setActive(true);
  assert.equal(subscribeCalls, 2);
  depth.reset();
  assert.equal(streamClosed, 2);
  assert.equal(subscribeCalls, 3);

  depth.destroy();
  assert.equal(streamClosed, 3);
});

test('ResizeObserver marks heatmap dirty and triggers redraw; destroy() disconnects observer and clears timers/subscriptions/listeners', async t => {
  const env = createFakeEnv(t);
  const ui = makeUi(env);
  ui.container.hidden = false;

  let getDepthCalls = 0;
  let lastSignal = null;
  deskClient.getDepth = async (_params, { signal }) => {
    getDepthCalls += 1;
    lastSignal = signal;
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
    ui,
  );

  assert.equal(env.resizeObservers.length, 1);
  const observer = env.resizeObservers[0];
  assert.deepEqual(observer.observed, [ui.canvasEl]);
  assert.equal(observer.disconnected, false);
  assert.equal(ui.toggleButton.listenerCount('click'), 1);
  assert.equal(env.win.listenerCount('pagehide'), 1);
  assert.equal(env.doc.listenerCount('visibilitychange'), 1);

  depth.reset();
  await env.flush();
  assert.equal(getDepthCalls, 1);
  assert.equal(env.timers.size, 1);
  assert.equal(heatmapInstances.length, 1);

  const chart = heatmapInstances[0];
  chart._dirty = false;
  assert.equal(chart.drawCalls, 0);

  // ResizeObserver callback marks heatmap _dirty and invokes draw()
  observer.trigger();
  assert.equal(chart._dirty, true);
  assert.equal(chart.drawCalls, 1);
  assert.deepEqual(chart.dirtyAtDraw, [true]);
  assert.ok(ui.canvasEl.getContext('2d').ops.some(op => op[0] === 'fillText'));

  // pagehide saves history while mounted
  env.storage.clear();
  env.win.dispatch('pagehide');
  assert.equal(env.storage.size, 1);

  // destroy() disconnects ResizeObserver, clears timers/signals, destroys chart, and removes listeners
  depth.destroy();
  assert.equal(lastSignal.aborted, true);
  assert.equal(env.timers.size, 0);
  assert.equal(chart.destroyed, true);
  assert.equal(observer.disconnected, true);
  assert.equal(ui.toggleButton.listenerCount('click'), 0);
  assert.equal(env.win.listenerCount('pagehide'), 0);
  assert.equal(env.doc.listenerCount('visibilitychange'), 0);

  // Post-destroy callbacks/events are inert
  env.storage.clear();
  observer.trigger();
  env.win.dispatch('pagehide');
  env.doc.hidden = true;
  env.doc.dispatch('visibilitychange');
  ui.toggleButton.click();
  await env.flush();

  assert.equal(chart.drawCalls, 1);
  assert.equal(env.storage.size, 0);
  assert.equal(getDepthCalls, 1);
  assert.equal(env.timers.size, 0);
});
