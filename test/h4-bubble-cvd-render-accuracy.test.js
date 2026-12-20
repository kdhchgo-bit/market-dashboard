import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import {
  mountHeatmapPro,
  DEFAULT_OPTIONS,
  Canvas2DHeatmapBackend,
  HeatmapProRenderer,
} from '../src/heatmap-pro/index.js';
import { computeCvdSeries } from '../src/heatmap-subpanel.js';
import { createMarketEngine } from '../market-service.mjs';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockCanvas(w = 1200, h = 720) {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    _lastImg: null,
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
    createImageData(iw, ih) {
      return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
    },
    putImageData(img) { this._lastImg = img; },
    drawImage() {},
  };
  return {
    tagName: 'CANVAS',
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    style: {},
    parentNode: null,
    getContext(k) { return k === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width: w, height: h, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
  };
}

function createHost(w = 1200, h = 720) {
  return {
    clientWidth: w,
    clientHeight: h,
    style: {},
    children: [],
    ownerDocument: { createElement: () => createMockCanvas(w, h) },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); },
  };
}

test('H4-1 (V05 A): single server source prevents bubble double-counting (20->40) and CVD oscillation across 4 stages', () => {
  const host = createHost(1100, 420);
  const handle = mountHeatmapPro(host, { preferWebGL2: false, bucket: 10 });
  const t0 = 1_764_810_000_000;
  const sumBubbles = () => handle.renderer.trades.reduce((acc, b) => acc + b.buyVol + b.sellVol, 0);
  const lastCvd = () => handle.renderer.cvdSeries.at(-1)?.cvd ?? 0;

  const srvEv = {
    type: 'heatmap',
    bucket: 10,
    bubbles: [{ t: t0, price: 95000, buyVol: 20, sellVol: 0 }],
    cvd: [{ t: t0, buyVol: 20, sellVol: 0, delta: 20, cvd: 20 }],
  };

  // Stage 1: server heatmap event arrives
  handle.ingestEvent(srvEv);
  assert.equal(sumBubbles(), 20);
  assert.equal(lastCvd(), 20);

  // Stage 2: same trade arrives via client ingestTrades with different price bucket (0.1 vs 10)
  handle.ingestTrades([{ t: t0 + 100, price: 95005, qty: 20, side: 'buy', id: 'tr-1' }], { bucket: 0.1 });
  assert.equal(sumBubbles(), 20);
  assert.equal(lastCvd(), 20);

  // Stage 3: next server heatmap event arrives
  handle.ingestEvent(srvEv);
  assert.equal(sumBubbles(), 20);
  assert.equal(lastCvd(), 20);

  // Stage 4: prints.get history arrives with same trade
  handle.ingestTrades([{ t: t0 + 100, price: 95005, qty: 20, side: 'buy', id: 'tr-1' }], { bucket: 0.1, fromHistory: true });
  assert.equal(sumBubbles(), 20);
  assert.equal(lastCvd(), 20);

  handle.destroy();
});

test('H4-2 (V05 B): CVD stays at 18000 even after trade bubbles hit 8000 cap, and deduplicates trade IDs', () => {
  const host = createHost(1100, 420);
  const handle = mountHeatmapPro(host, { preferWebGL2: false, bucket: 1 });
  const t0 = 1_764_810_000_000;

  const tStart = performance.now();
  for (let sec = 0; sec < 600; sec++) {
    const batch = [];
    for (let k = 0; k < 30; k++) {
      batch.push({
        t: t0 + sec * 1000 + k * 10,
        price: 95000 + k,
        qty: 1,
        side: 'buy',
        id: `cap-${sec}-${k}`,
      });
    }
    handle.ingestTrades(batch, { bucket: 1 });
  }
  const elapsedMs = performance.now() - tStart;

  assert.equal(handle.getTradeCount(), 8000, 'bubble display cap must remain 8000');
  assert.equal(handle.renderer.cvdSeries.at(-1).cvd, 18000, 'CVD must preserve cumulative 18000 across bubble truncation');
  assert.ok(elapsedMs < 8000, `600 ingestTrades batches should finish well under 8000ms (got ${elapsedMs.toFixed(1)}ms)`);

  // Re-ingesting already-seen trade IDs must not change CVD
  handle.ingestTrades([
    { t: t0 + 599 * 1000, price: 95000, qty: 1, side: 'buy', id: 'cap-599-0' },
  ], { bucket: 1 });
  assert.equal(handle.renderer.cvdSeries.at(-1).cvd, 18000, 'duplicate trade ID must be ignored');

  handle.destroy();
});

test('H4-3 (V05 A): market-service heatmapHub subscribes directly to crypto trades without double-push', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'market-desk-h4-srv-'));
  const ranksFile = path.join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({ kr: [], us: [], crypto: ['BTCUSDT'] }), 'utf8');

  const sockets = [];
  class MockWS extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = MockWS.CONNECTING;
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== MockWS.CONNECTING) return;
        this.readyState = MockWS.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }
    send() {}
    close() {
      if (this.readyState === MockWS.CLOSED) return;
      this.readyState = MockWS.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  }

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('/depth')) {
      return Response.json({
        bids: [['95000', '5'], ['94990', '10']],
        asks: [['95010', '4'], ['95020', '8']],
      });
    }
    return Response.json({});
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    enableWatchlistDepthRecorder: false,
    enableLocalOrderbook: false,
    WebSocket: MockWS,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const events = [];
  const sub = engine.subscribe('heatmap', { market: 'crypto', symbol: 'BTCUSDT' }, ev => events.push(ev));

  // Wait for mock trade WebSocket to be opened directly by createHeatmapHub
  for (let i = 0; i < 20 && sockets.length === 0; i++) {
    await new Promise(r => setTimeout(r, 15));
  }
  assert.ok(sockets.length >= 1, 'createHeatmapHub must directly open channels.trades for crypto');

  const tradeWs = sockets.find(s => s.url.includes('aggTrade')) || sockets[0];
  const tradeTs = Date.now();
  // Push 5 trades of qty 2 = total 10 (no double-push)
  for (let i = 0; i < 5; i++) {
    tradeWs.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ e: 'aggTrade', a: 1000 + i, p: '95005', q: '2', T: tradeTs, m: false }),
    }));
  }

  // Wait for trade batch flush + next heatmap poll
  await new Promise(r => setTimeout(r, 1800));
  const lastHm = [...events].reverse().find(e => e.type === 'heatmap' && Array.isArray(e.bubbles) && e.bubbles.length > 0);
  assert.ok(lastHm, 'heatmap event must contain bubbles from direct channels.trades subscription');
  const totalVol = lastHm.bubbles.reduce((acc, b) => acc + b.buyVol + b.sellVol, 0);
  assert.equal(totalVol, 10, '5 trades of qty 2 must sum to exactly 10 (no double-push)');
  assert.equal(lastHm.cvd.at(-1).cvd, 10, 'server CVD must equal 10');

  sub.close();
});

test('H4-4 (V05 H): empty price cells remain background (0101000), WebGL halo removed, Canvas2D grid capped at 720x480', () => {
  assert.equal(DEFAULT_OPTIONS.smoothBands, false, 'smoothBands must default to false');

  // Canvas2D 7-row column with only rows 1 and 3 populated -> 0101000
  const canvas = createMockCanvas(1, 7);
  const backend = new Canvas2DHeatmapBackend(canvas);
  const grid = new Float32Array(1 * 7 * 2);
  grid[1 * 2] = 100;
  grid[3 * 2] = 100;
  backend.uploadGrid(grid, 1, 7);
  backend.draw({ minVal: 1, maxVal: 200 });

  const img = canvas.getContext('2d')._lastImg;
  const [bgR, bgG, bgB] = backend._lut.backgroundRgb;
  let bits = '';
  for (let row = 0; row < 7; row++) {
    const dstY = 6 - row;
    const off = dstY * 4;
    bits += (img.data[off] !== bgR || img.data[off + 1] !== bgG || img.data[off + 2] !== bgB) ? '1' : '0';
  }
  assert.equal(bits, '0101000', 'empty price levels must not be painted with interpolated color');

  // WebGL2 shader must not contain synthetic 16% halo
  const webglSrc = fs.readFileSync(path.join(repoRoot, 'src/heatmap-pro/webgl-backend.js'), 'utf8');
  assert.equal(webglSrc.includes('* 0.16'), false, 'WebGL2 shader must not paint synthetic 16% halo');

  // Canvas2D renderer grid cap <= 720x480 on large viewport
  const host = createHost(1400, 900);
  const renderer = new HeatmapProRenderer(host, { preferWebGL2: false, bucket: 10 });
  const t0 = 1_764_810_000_000;
  renderer.setSnapshots([
    buildWideDepthColumn({ bids: [[95000, 10]], asks: [[95010, 12]], t: t0, seq: 1, bucket: 10, nearLevels: 20 }),
    buildWideDepthColumn({ bids: [[95000, 12]], asks: [[95010, 10]], t: t0 + 1000, seq: 2, bucket: 10, nearLevels: 20 }),
  ], { bucket: 10 });
  const metrics = renderer.getMetrics();
  assert.ok(metrics.gridW <= 720, `Canvas2D gridW must be capped at 720 (got ${metrics.gridW})`);
  assert.ok(metrics.gridH <= 480, `Canvas2D gridH must be capped at 480 (got ${metrics.gridH})`);
  renderer.destroy();
});

test('H4-5 (heatmap-subpanel): computeCvdSeries supports baseCvd and preserveCvd options', () => {
  const s1 = computeCvdSeries([
    { t: 1000, buyVol: 10, sellVol: 4 },
    { t: 2000, buyVol: 3, sellVol: 5 },
  ], { baseCvd: 10000 });
  assert.equal(s1[0].cvd, 10006);
  assert.equal(s1[1].cvd, 10004);

  const s2 = computeCvdSeries([
    { t: 1000, buyVol: 10, sellVol: 4, cvd: 5006 },
    { t: 2000, buyVol: 3, sellVol: 5, cvd: 5004 },
  ], { preserveCvd: true });
  assert.equal(s2[0].cvd, 5006);
  assert.equal(s2[1].cvd, 5004);
});
