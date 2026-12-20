import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bookUrl = pathToFileURL(path.resolve(repoRoot, 'vendor/open-dom-heatmap/book.js')).href;

const heatmapInstances = [];
globalThis.__r12C8DepthState = { heatmapInstances };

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
          const state = globalThis.__r12C8DepthState;
          export class DomHeatmap {
            constructor(canvas, options) {
              this.canvas = canvas;
              this.options = options;
              this.cols = [];
              this._dirty = false;
              this.destroyed = false;
              state.heatmapInstances.push(this);
            }
            push(col) {
              this.cols.push(col);
              this._dirty = true;
            }
            resize() {}
            draw() {}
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

function createDomEnv(t, { width = 1000, height = 360 } = {}) {
  const listeners = new Map();
  const storage = new Map();
  let activeElement = null;

  function makeStyle() {
    const props = new Map();
    return {
      cssText: '',
      display: '',
      minHeight: '',
      height: '',
      position: '',
      overflow: '',
      setProperty(k, v) { props.set(k, String(v)); },
      getPropertyValue(k) { return props.get(k) ?? ''; },
      removeProperty(k) { props.delete(k); },
    };
  }

  function makeEl(tagName) {
    const attrs = new Map();
    const elListeners = new Map();
    const children = [];
    const ctx = {
      setTransform() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      stroke() {},
      fill() {},
      arc() {},
      setLineDash() {},
      save() {},
      restore() {},
      rect() {},
      clip() {},
      drawImage() {},
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
      measureText: txt => ({ width: String(txt).length * 7 }),
      canvas: null,
    };
    const el = {
      tagName: String(tagName).toUpperCase(),
      className: '',
      hidden: false,
      disabled: false,
      textContent: '',
      title: '',
      href: '',
      width,
      height,
      clientWidth: width,
      clientHeight: height,
      style: makeStyle(),
      children,
      parentNode: null,
      ownerDocument: null,
      getContext(kind) {
        if (kind === '2d') {
          ctx.canvas = el;
          return ctx;
        }
        return null;
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      contains(target) {
        return target === el || children.some(c => typeof c.contains === 'function' && c.contains(target));
      },
      focus() {
        activeElement = el;
      },
      closest(sel) {
        if (sel === '#bottom-dock') return dock;
        return null;
      },
      getBoundingClientRect() {
        return { width: el.clientWidth, height: el.clientHeight, left: 0, top: 0 };
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] ?? null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = node => {
          for (const c of node.children || []) {
            const matchClass = sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1));
            const matchAttr = sel.startsWith('[') && (() => {
              const m = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
              if (!m) return false;
              const val = c.getAttribute?.(m[1]);
              return m[2] === undefined ? val != null : val === m[2];
            })();
            const matchTag = /^[a-zA-Z]+$/.test(sel) && c.tagName === sel.toUpperCase();
            if (matchClass || matchAttr || matchTag) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        elListeners.get(type)?.delete(fn);
      },
      listenerCount(type) {
        return elListeners.get(type)?.size ?? 0;
      },
      dispatchEvent(ev) {
        ev.target ??= el;
        ev.preventDefault ??= () => { ev.defaultPrevented = true; };
        for (const fn of [...(elListeners.get(ev.type) ?? [])]) fn(ev);
      },
      click() {
        el.dispatchEvent({ type: 'click', target: el });
      },
    };
    return el;
  }

  const dock = makeEl('section');
  dock.id = 'bottom-dock';

  const doc = {
    hidden: false,
    documentElement: { style: makeStyle() },
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    getElementById: () => null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    createElement(tag) {
      const el = makeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
  };

  class FakeResizeObserver {
    constructor(cb) { this.cb = cb; }
    observe() {}
    disconnect() {}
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
    getPrints: deskClient.getPrints,
    subscribeTrades: deskClient.subscribeTrades,
  };

  globalThis.window = { innerHeight: 640, devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  globalThis.document = doc;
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
    deskClient.getPrints = prev.getPrints;
    deskClient.subscribeTrades = prev.subscribeTrades;
    heatmapInstances.length = 0;
  });

  const container = makeEl('section');
  container.ownerDocument = doc;
  const head = makeEl('div');
  head.className = 'depth-head';
  head.ownerDocument = doc;
  const statusEl = makeEl('span');
  statusEl.id = 'depth-status';
  const linkEl = makeEl('a');
  linkEl.id = 'book-viewer';
  const canvasEl = makeEl('canvas');
  canvasEl.id = 'depth-canvas';
  head.appendChild(statusEl);
  head.appendChild(linkEl);
  container.appendChild(head);
  container.appendChild(canvasEl);

  const toggleButton = makeEl('button');
  container.hidden = true;

  return { container, head, statusEl, linkEl, canvasEl, toggleButton, doc };
}

test('R12-c8-1: src/depth.js and src/tv-theme.css preserve LF endings, Korean guidance, and theme CSS rules', () => {
  const depthSrc = readFileSync(path.join(repoRoot, 'src/depth.js'), 'utf8');
  const tvCss = readFileSync(path.join(repoRoot, 'src/tv-theme.css'), 'utf8');

  assert.doesNotMatch(depthSrc, /\r\n/, 'src/depth.js must use LF line endings');
  assert.doesNotMatch(tvCss, /\r\n/, 'src/tv-theme.css must use LF line endings');
  assert.doesNotMatch(depthSrc, /\bfetch\s*\(/, 'src/depth.js must not call fetch() directly');
  assert.doesNotMatch(depthSrc, /['"`]\/api\//, 'src/depth.js must not reference /api/ directly');
  assert.equal(depthSrc.includes('DATABENTO_API_KEY'), false, 'user-facing empty reason must not expose raw env key name');
  assert.ok(tvCss.includes('/* R12-c8 시작 */') && tvCss.includes('/* R12-c8 끝 */'), 'tv-theme.css must contain R12-c8 block');
  assert.ok(tvCss.includes('#depth .depth-notice[data-variant="banner"]'));
  assert.ok(tvCss.includes(':root[data-tv-theme="light"] #depth .depth-notice[data-variant="banner"]'));
});

test('R12-c8-2: HeatmapPro toolbar uses Korean labels, tooltips, disabled state reason on fit, and handles disconnect/Esc/retry', async t => {
  const env = createDomEnv(t);
  let handlers = null;
  let subscribeCalls = 0;
  let mode = { market: 'us', symbol: 'AAPL', broker: false, usDepth: false };

  deskClient.getHeatmapHistory = async () => ({ columns: [], bubbles: [], cvd: [] });
  deskClient.subscribeHeatmap = (_params, cb) => {
    subscribeCalls += 1;
    handlers = cb;
    return { close() {} };
  };

  const depth = mountDepth(() => mode, {
    container: env.container,
    statusEl: env.statusEl,
    canvasEl: env.canvasEl,
    linkEl: env.linkEl,
    toggleButton: env.toggleButton,
    useEngineHeatmap: true,
    preferWebGL2: false,
  });

  depth.setActive(true);
  assert.equal(subscribeCalls, 1);

  const toolbar = env.head.querySelector('[data-depth-controls="true"]');
  assert.ok(toolbar, 'toolbar should mount in .depth-head');
  assert.equal(toolbar.getAttribute('role'), 'toolbar');

  const presetBtns = toolbar.querySelectorAll('[data-hm-preset]');
  assert.deepEqual(presetBtns.map(b => b.textContent), ['기본 색상', '고대비', '매수/매도']);
  for (const btn of presetBtns) {
    assert.ok(btn.getAttribute('title'), 'preset button must have tooltip');
    assert.ok(btn.getAttribute('aria-label'), 'preset button must have aria-label');
  }

  // Fit button starts disabled with explanatory reason before data arrives
  const fitBtn = toolbar.querySelector('[data-hm-fit="true"]');
  assert.equal(fitBtn.disabled, true);
  assert.equal(fitBtn.getAttribute('aria-disabled'), 'true');
  assert.match(fitBtn.getAttribute('title'), /수신되면/);

  // Status element exposes full text via title tooltip and state attribute
  assert.equal(env.statusEl.getAttribute('title'), env.statusEl.textContent);
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'waiting');
  assert.equal(env.linkEl.getAttribute('title'), '새 창에서 Cboe 공식 호가창 열기');

  // Stream error with English/network text normalizes to Korean + shows disconnect notice banner
  handlers.onError({ retryable: true, message: 'WebSocket ECONNREFUSED' });
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'warn');
  const notice = env.container.querySelector('[data-depth-notice="true"]');
  assert.ok(notice, 'disconnect notice should mount inside #depth');
  assert.equal(notice.hidden, false);
  assert.equal(notice.getAttribute('data-variant'), 'banner');
  assert.equal(notice.getAttribute('data-tone'), 'warn');

  const retryBtn = notice.querySelector('[data-depth-retry="true"]');
  const dismissBtn = notice.querySelector('[data-depth-dismiss="true"]');
  assert.equal(retryBtn.hidden, false);
  assert.equal(dismissBtn.hidden, false);

  // Escape while focused on dismiss button closes banner and restores focus to toolbar/expand button
  dismissBtn.focus();
  env.container.dispatchEvent({ type: 'keydown', key: 'Escape', target: dismissBtn });
  assert.equal(notice.hidden, true);
  assert.notEqual(env.doc.activeElement, dismissBtn);

  // Non-recoverable English unavailable message translates to Korean and reopens notice
  handlers.onUnavailable({ message: 'Unauthorized 401 token invalid' });
  assert.match(env.statusEl.textContent, /인증|권한/);
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'error');
  assert.equal(notice.hidden, false);
  assert.equal(notice.getAttribute('data-tone'), 'error');

  // Retry button triggers reset() & resubscribes
  retryBtn.click();
  assert.equal(subscribeCalls, 2);

  // Live column arrival enables fit button and hides notice
  const t0 = 1_764_810_000_000;
  handlers.onHeatmap({
    bucket: 1,
    colMs: 1500,
    source: 'Cboe EDGX',
    columns: [{ observed: t0, mid: 200, kb: 195, v: new Float32Array([0, 5, 10]) }],
  });
  assert.equal(fitBtn.disabled, false);
  assert.equal(fitBtn.getAttribute('aria-disabled'), 'false');
  assert.equal(notice.hidden, true);
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'live');

  // Destroy cleans up notice, toolbar, and keydown listener
  depth.destroy();
  assert.equal(env.container.querySelector('[data-depth-notice="true"]'), null);
  assert.equal(env.head.querySelector('[data-depth-controls="true"]'), null);
  assert.equal(env.container.listenerCount('keydown'), 0);
});

test('R12-c8-3: legacy mode renders centered empty state before data and error/retry banner on polling failure', async t => {
  const env = createDomEnv(t);
  let failNext = true;
  deskClient.getPrints = async () => ({ prints: [] });
  deskClient.subscribeTrades = () => ({ close() {} });
  deskClient.getDepth = async () => {
    if (failNext) {
      failNext = false;
      throw new Error('Failed to fetch\n    at fetchDepth (desk.js:12:3)');
    }
    return {
      bids: [[50000, 3], [49990, 2]],
      asks: [[50010, 4], [50020, 5]],
      source: 'Binance',
      retryMs: 60000,
    };
  };

  const depth = mountDepth(
    () => ({ market: 'crypto', symbol: 'BTCUSDT', broker: false, usDepth: false }),
    {
      container: env.container,
      statusEl: env.statusEl,
      canvasEl: env.canvasEl,
      linkEl: env.linkEl,
      toggleButton: env.toggleButton,
      renderer: 'legacy',
      useEngineHeatmap: false,
    },
  );

  depth.setActive(true);
  const notice = env.container.querySelector('[data-depth-notice="true"]');
  assert.ok(notice, 'legacy mode mounts empty-state notice');
  assert.equal(notice.hidden, false);
  assert.equal(notice.getAttribute('data-variant'), 'empty');

  // Wait for initial getDepth rejection to settle
  await new Promise(r => setTimeout(r, 15));
  assert.doesNotMatch(env.statusEl.textContent, /Failed to fetch|at fetchDepth/);
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'error');
  assert.equal(notice.getAttribute('data-tone'), 'error');
  const retryBtn = notice.querySelector('[data-depth-retry="true"]');
  assert.equal(retryBtn.hidden, false);

  // Clicking retry fetches depth and hides empty notice once chart has data
  retryBtn.click();
  await new Promise(r => setTimeout(r, 15));
  assert.equal(notice.hidden, true);
  assert.equal(env.statusEl.textContent, 'Binance · 실행 중 축적');
  assert.equal(env.statusEl.getAttribute('data-status-state'), 'live');

  depth.destroy();
  assert.equal(env.container.querySelector('[data-depth-notice="true"]'), null);
});
