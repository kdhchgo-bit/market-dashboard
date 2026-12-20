import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  mountHeatmapPro,
  normalizeMarketDeskPayload,
  normalizeTimestampMs,
  normalizeTradeSide,
  aggregateTradesToBubbles,
  deriveCvdFromBubbles,
} from '../src/heatmap-pro/index.js';
import { computeCvdSeries, drawVolumeCvdSubpanel } from '../src/heatmap-subpanel.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createMockCanvas2d(width = 1100, height = 420) {
  const calls = [];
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
    fillRect(...args) { calls.push(['fillRect', ...args]); },
    strokeRect(...args) { calls.push(['strokeRect', ...args]); },
    beginPath() {},
    closePath() {},
    moveTo(...args) { calls.push(['moveTo', ...args]); },
    lineTo(...args) { calls.push(['lineTo', ...args]); },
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
    putImageData(imgData) { calls.push(['putImageData', imgData.width, imgData.height]); },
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
    getContext(kind) { return kind === '2d' ? ctx : null; },
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 }; },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
  };
}

function createHost(width = 1100, height = 420) {
  return {
    clientWidth: width,
    clientHeight: height,
    style: {},
    children: [],
    ownerDocument: { createElement: () => createMockCanvas2d(width, height) },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { const idx = this.children.indexOf(c); if (idx >= 0) this.children.splice(idx, 1); },
  };
}

test('H2-1: normalizes Binance/Upbit/Kiwoom/Alpaca trade ticks (sec timestamps, ask/bid/m/quote-rule) into bubbles + CVD', () => {
  assert.equal(normalizeTimestampMs(1764810000), 1764810000000);
  assert.equal(normalizeTimestampMs(1764810000.25), 1764810000250);
  assert.equal(normalizeTimestampMs(1764810000500), 1764810000500);

  assert.equal(normalizeTradeSide('ask'), 'buy');
  assert.equal(normalizeTradeSide('bid'), 'sell');
  assert.equal(normalizeTradeSide(undefined, { m: false }), 'buy');
  assert.equal(normalizeTradeSide(undefined, { m: true }), 'sell');
  assert.equal(normalizeTradeSide(undefined, { ask_bid: 'BID' }), 'buy');
  assert.equal(normalizeTradeSide(undefined, { ask_bid: 'ASK' }), 'sell');
  assert.equal(normalizeTradeSide(undefined, { price: 51610, bid: 51600, ask: 51610 }), 'buy');
  assert.equal(normalizeTradeSide(undefined, { price: 51600, bid: 51600, ask: 51610 }), 'sell');

  const rawPrints = [
    // Binance aggTrade / prints.get format: time in seconds, side='ask'/'bid'
    { time: 1764810001.1, price: 51605, qty: 12.5, side: 'ask' },
    { time: 1764810001.7, price: 51608, qty: 7.5, side: 'ask' },
    { time: 1764810001.9, price: 51602, qty: 5.0, side: 'bid' },
    // Missing side (US/KR public print) -> inferred via tick rule
    { time: 1764810002.4, price: 51620, qty: 10.0 },
    { time: 1764810003.2, price: 51590, qty: 18.0 },
  ];

  const bubbles = aggregateTradesToBubbles(rawPrints, { bucket: 10 });
  assert.equal(bubbles.length, 3);
  assert.equal(bubbles[0].t, 1764810001000);
  assert.equal(bubbles[0].price, 51600);
  assert.equal(bubbles[0].buyVol, 20);
  assert.equal(bubbles[0].sellVol, 5);
  assert.equal(bubbles[1].buyVol, 10);
  assert.equal(bubbles[2].sellVol, 18);

  const cvd = deriveCvdFromBubbles(bubbles);
  assert.equal(cvd.length, 3);
  assert.equal(cvd[0].delta, 15);
  assert.equal(cvd[0].cvd, 15);
  assert.equal(cvd[1].cvd, 25);
  assert.equal(cvd[2].cvd, 7);
});

test('H2-2: adapter derives CVD automatically when heatmap event has trades/bubbles but empty cvd, and renders bubbles + CVD', () => {
  const t0 = 1_764_810_000_000;
  const cols = [];
  for (let i = 0; i < 6; i++) {
    const mid = 51600 + i * 10;
    cols.push(JSON.parse(JSON.stringify(buildWideDepthColumn({
      bids: [[mid - 10, 40], [mid - 50, 180]],
      asks: [[mid + 10, 35], [mid + 60, 210]],
      t: t0 + i * 1000,
      seq: i + 1,
      bucket: 10,
      nearLevels: 40,
      autoWide: true,
    }))));
  }

  const host = createHost(1100, 420);
  const handle = mountHeatmapPro(host, { preferWebGL2: false, bucket: 10 });

  // Event has columns + empty bubbles/cvd (like current market-service before trades hub connects)
  handle.ingestEvent({
    type: 'heatmap',
    bucket: 10,
    columns: cols,
    bubbles: [],
    cvd: [],
  });
  assert.equal(handle.getSnapshotCount(), 6);
  assert.equal(handle.getTradeCount(), 0);
  assert.equal(handle.getCvdCount(), 0);

  // Clear recorded mock calls from initial empty-cvd render before live trades arrive
  host.children[1]._calls.length = 0;

  // Now live trades arrive via subscribeTrades (time in seconds, side='ask'/'bid')
  handle.ingestTrades([
    { time: (t0 + 1000) / 1000, price: 51610, qty: 25, side: 'ask' },
    { time: (t0 + 2000) / 1000, price: 51620, qty: 40, side: 'bid' },
    { time: (t0 + 3000) / 1000, price: 51630, qty: 55, side: 'ask' },
  ], { bucket: 10 });

  assert.equal(handle.getTradeCount(), 3);
  assert.equal(handle.getCvdCount(), 3);
  assert.equal(handle.renderer.cvdSeries.at(-1).cvd, 40);

  // Additional trade in the same second & bucket accumulates rather than overwriting
  handle.ingestTrades([
    { time: (t0 + 3000) / 1000 + 0.4, price: 51632, qty: 15, side: 'ask' },
  ], { bucket: 10 });
  assert.equal(handle.getTradeCount(), 3);
  assert.equal(handle.renderer.trades[2].buyVol, 70);
  assert.equal(handle.renderer.cvdSeries.at(-1).cvd, 55);

  // Overlay canvas must NOT say "CVD 데이터 대기 중" and must draw bubble arcs + CVD gauge
  const overlayCanvas = host.children[1];
  const texts = overlayCanvas._calls.filter(c => c[0] === 'fillText').map(c => c[1]);
  assert.ok(!texts.includes('CVD 데이터 대기 중'), 'CVD subpanel must not remain in waiting state once trades arrive');
  assert.ok(texts.includes('CVD'), 'circular CVD gauge label must be drawn');
  const arcs = overlayCanvas._calls.filter(c => c[0] === 'arc');
  assert.ok(arcs.length >= 3, 'trade bubbles and CVD gauge arcs must be drawn');

  handle.destroy();
});

test('H2-3: stored history fills all missing timestamps without dropping intermediate history or wiping live trades/CVD', () => {
  const t0 = 1_764_810_000_000;
  const makeCol = (idx, mid) => JSON.parse(JSON.stringify(buildWideDepthColumn({
    bids: [[mid - 10, 50], [mid - 100, 220]],
    asks: [[mid + 10, 45], [mid + 100, 240]],
    t: t0 + idx * 500,
    seq: idx + 1,
    bucket: 10,
    nearLevels: 40,
    autoWide: true,
  })));

  const host = createHost(1100, 420);
  const handle = mountHeatmapPro(host, { preferWebGL2: false, bucket: 10 });

  // Simulate sessionStorage restoring 1 older column + live tick arriving at idx=10
  handle.ingestEvent({
    kind: 'snapshot',
    bucket: 10,
    columns: [makeCol(0, 51600), makeCol(10, 51650)],
    bubbles: [{ t: t0 + 5000, price: 51650, buyVol: 30, sellVol: 10 }],
    cvd: [{ t: t0 + 5000, buyVol: 30, sellVol: 10, delta: 20, cvd: 20 }],
  });
  assert.equal(handle.getSnapshotCount(), 2);

  // Now full stored history arrives (idx 0..9) with kind:'snapshot', fromHistory:true
  const historyCols = [];
  for (let i = 0; i < 10; i++) historyCols.push(makeCol(i, 51600 + i * 5));

  handle.ingestEvent({
    type: 'heatmap',
    kind: 'snapshot',
    fromHistory: true,
    bucket: 10,
    columns: historyCols,
    bubbles: [
      { t: t0 + 1000, price: 51610, buyVol: 18, sellVol: 6 },
      { t: t0 + 2000, price: 51620, buyVol: 12, sellVol: 22 },
    ],
    cvd: [
      { t: t0 + 1000, buyVol: 18, sellVol: 6, delta: 12, cvd: 12 },
      { t: t0 + 2000, buyVol: 12, sellVol: 22, delta: -10, cvd: 2 },
    ],
  });

  // All 11 columns (idx 0..10) must be present — intermediate history (idx 1..9) must NOT be dropped!
  assert.equal(handle.getSnapshotCount(), 11);
  // Live bubble at t0+5000 and history bubbles at t0+1000, t0+2000 must all be preserved!
  assert.equal(handle.getTradeCount(), 3);
  assert.equal(handle.getCvdCount(), 3);
  // Cumulative CVD joins history (12 -> 2) + live (+20 => 22) seamlessly!
  assert.equal(handle.renderer.cvdSeries.at(-1).cvd, 22);

  handle.destroy();
});

test('H2-4: normalizeMarketDeskPayload accepts prints, items, and last-column embedded bubbles', () => {
  const t0 = 1_764_810_000_000;
  const normPrints = normalizeMarketDeskPayload({
    bucket: 10,
    prints: [
      { time: t0 / 1000, price: 51600, qty: 8, side: 'ask' },
      { time: (t0 + 1000) / 1000, price: 51590, qty: 12, side: 'bid' },
    ],
  }, 10);
  assert.equal(normPrints.trades.length, 2);
  assert.equal(normPrints.cvd.length, 2);
  assert.equal(normPrints.cvd[1].cvd, -4);

  const col = JSON.parse(JSON.stringify(buildWideDepthColumn({
    bids: [[51590, 20]],
    asks: [[51610, 25]],
    t: t0,
    seq: 1,
    bucket: 10,
    nearLevels: 20,
  })));
  col.bubbles = [{ t: t0, price: 51600, buyVol: 15, sellVol: 5 }];
  const normColBubbles = normalizeMarketDeskPayload({ bucket: 10, columns: [col] }, 10);
  assert.equal(normColBubbles.trades.length, 1);
  assert.equal(normColBubbles.cvd.length, 1);
  assert.equal(normColBubbles.cvd[0].cvd, 10);
});

test('H2-5: detached.js mounts depth panel with useEngineHeatmap: true and flex layout (same renderer as bottom panel)', () => {
  const detachedSrc = fs.readFileSync(path.join(repoRoot, 'src/detached.js'), 'utf8');
  assert.ok(!detachedSrc.includes('\r\n'), 'detached.js must use LF line endings');
  assert.match(detachedSrc, /mountDepth\s*\([\s\S]*?useEngineHeatmap:\s*true/, 'detached depth panel must enable useEngineHeatmap: true');
  assert.match(detachedSrc, /container:\s*panelEl/, 'detached depth panel must pass explicit container');
  assert.match(detachedSrc, /panelEl\.style\.display\s*=\s*'flex'/, 'detached depth panel must use flex layout for full-height HeatmapPro');
});

test('H2-6: heatmap-subpanel computeCvdSeries handles seconds time fallback and showEmptyState', () => {
  const series = computeCvdSeries([
    { time: 1764810000, buyVol: 10, sellVol: 4 },
    { time: 1764810001, delta: -3 },
  ]);
  assert.equal(series.length, 2);
  assert.equal(series[0].t, 1764810000000);
  assert.equal(series[0].cvd, 6);
  assert.equal(series[1].cvd, 3);

  const canvas = createMockCanvas2d(400, 90);
  const ctx = canvas.getContext('2d');
  const res = drawVolumeCvdSubpanel(ctx, [], {
    timeToX: () => 50,
    x: 0,
    y: 0,
    width: 400,
    height: 90,
    showEmptyState: true,
  });
  assert.equal(res.pointsDrawn, 0);
  assert.ok(canvas._calls.some(c => c[0] === 'fillText' && c[1] === 'CVD 데이터 대기 중'));
});
