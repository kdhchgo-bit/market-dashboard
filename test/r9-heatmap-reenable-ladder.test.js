import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_BIN_CSS_PX,
  FIELD_STOPS,
  buildFieldPalette,
  computeFieldScale,
  createXToTime,
  renderHeatmapField,
} from '../src/heatmap-field.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import { drawOrderbookLadder } from '../src/heatmap-ladder.js';

const BASE_SEC = 1796432400;
const W = 300;
const H = 100;

const column = (sec, level) => ({
  observed: sec * 1000,
  seq: sec,
  kb: 100,
  bucket: 1,
  v: Float32Array.from({ length: 20 }, (_, i) => (i === level ? 500 : 1 + i)),
  mid: 110,
});

// 1m bars, 10 CSS px (5 bins) per bar: bar index n covers bins [5n, 5n + 5).
const bars = Array.from({ length: 60 }, (_, i) => ({ time: BASE_SEC + i * 60, open: 110, high: 112, low: 108, close: 110 }));
const timeScale = { barSpacing: 10, indexToX: (i) => i * 10 + 5, visibleRange: () => ({ from: 0, to: 59 }) };

// An older stored session (minutes 10..12) and the current one (minutes 50..59).
const oldSession = [600, 610, 620, 630].map((s) => column(BASE_SEC + s, 3));
const liveSession = Array.from({ length: 58 }, (_, i) => column(BASE_SEC + 3000 + i * 10, 15));

function render(columns, extra = {}) {
  const imageData = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  const stats = renderHeatmapField(imageData, {
    columns,
    bucket: 1,
    xToTime: createXToTime(bars, timeScale, 10, 60, 0),
    priceToY: (p) => H - (p - 100) * 5,
    priceMin: 100,
    priceMax: 120,
    binCssPx: FIELD_BIN_CSS_PX,
    scale: computeFieldScale(liveSession, { bucket: 1 }),
    palette: buildFieldPalette(FIELD_STOPS, 1),
    currentPalette: buildFieldPalette(FIELD_STOPS, 0.4),
    mapping: { gain: 1, gamma: 0.85, lowT: 0, highT: 1 },
    lastBarStartMs: bars.at(-1).time * 1000,
    ...extra,
  });
  const pixels = new Uint32Array(imageData.data.buffer);
  const columnAt = (bin) => Array.from({ length: H }, (_, y) => pixels[y * W + bin]);
  return { stats, columnAt };
}

test('an older stored session does not remove the current-book extension after it', () => {
  const first = render(liveSession);
  const reenabled = render([...oldSession, ...liveSession]);
  const gapBin = 5 * 30; // minute 30: nothing was collected
  assert.deepEqual(reenabled.columnAt(gapBin), first.columnAt(gapBin), 'gap looks like the first enable');
  assert.deepEqual(reenabled.columnAt(5), first.columnAt(5), 'area before the old session too');
  assert.notDeepEqual(reenabled.columnAt(5 * 10 + 2), first.columnAt(5 * 10 + 2), 'stored history is preserved');
  assert.equal(
    reenabled.stats.historyBins + reenabled.stats.currentBins + reenabled.stats.liveBins,
    W,
  );
  assert.equal(reenabled.stats.currentRanges.length, 2);
});

test('with the extension turned off, uncollected stretches stay empty', () => {
  const { stats, columnAt } = render([...oldSession, ...liveSession], { showCurrentBook: false });
  assert.equal(stats.currentBins, 0);
  assert.ok(columnAt(5 * 30).every((px) => px === 0));
});

test('live ticks repaint every extension stretch, including the one after stored history', () => {
  const prevOffscreen = globalThis.OffscreenCanvas;
  let latestImage = null;
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: (image) => { latestImage = image; },
      };
    }
  };
  try {
    const overlay = new LiquidityHeatmapPrimitive({
      field: true,
      settings: { showBubbles: false, showLadder: false, showSubpanel: false },
    });
    overlay.setHistory([...oldSession, ...liveSession], 1);
    const ctx = { drawImage() {} };
    const rc = {
      bars: () => bars,
      timeScale,
      priceScale: { priceToY: (p) => H - (p - 100) * 5, yToPrice: (y) => 100 + (H - y) / 5 },
      plotWidth: 600,
      plotHeight: H,
      dpr: 1,
    };
    overlay.draw(ctx, rc);
    const gapPixels = () => {
      const pixels = new Uint32Array(latestImage.data.buffer);
      return Array.from({ length: latestImage.height }, (_, y) => pixels[y * latestImage.width + 150]);
    };
    const before = gapPixels();
    // A new live column moves the wall; the extension in the gap must follow it.
    overlay.pushColumn(column(BASE_SEC + 3580, 8), 1);
    overlay.draw(ctx, rc);
    assert.equal(overlay.getDebugStats().field.incremental, true);
    assert.notDeepEqual(gapPixels(), before);
    assert.ok(overlay.getDebugStats().field.dirtyBinsPainted <= 300);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
  }
});

function recordingContext() {
  const texts = [];
  const rects = [];
  return {
    texts,
    rects,
    save() {},
    restore() {},
    beginPath() {},
    rect(x, y, w, h) { rects.push({ x, y, w, h }); },
    clip() {},
    fillRect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    strokeText() {},
    measureText: (text) => ({ width: String(text).length * 6 }),
    fillText(text, x, y) { texts.push({ text, x, y }); },
  };
}

test('ladder numbers keep clear of the price badge', () => {
  const ctx = recordingContext();
  const priceToY = (p) => 200 - (p - 100000) * 2;
  const levels = Array.from({ length: 41 }, (_, i) => [99980 + i, 10 + i]);
  drawOrderbookLadder(ctx, { bids: levels.slice(0, 20), asks: levels.slice(21) }, {
    priceToY,
    plotWidth: 600,
    plotHeight: 400,
    ladderWidth: 112,
    lastPrice: 100000,
    midPrice: 100000,
    svpBuckets: levels.map(([price, volume]) => ({ price, volume })),
    showHeader: true,
    compact: true,
  });
  const badge = ctx.texts.find((t) => t.text === '100000.00');
  assert.ok(badge);
  // Badge is 14px tall and a label 10px: centres need at least 12px between them.
  for (const t of ctx.texts) {
    if (t === badge || t.text === 'COB' || t.text === 'SVP') continue;
    assert.ok(Math.abs(t.y - badge.y) >= 12, `${t.text} at ${t.y} touches the badge at ${badge.y}`);
  }
});

test('price badge steps off the chart price line', () => {
  const fills = [];
  const ctx = recordingContext();
  ctx.fillRect = (x, y, w, h) => fills.push({ y, h, style: ctx.fillStyle });
  drawOrderbookLadder(ctx, { bids: [[99, 5]], asks: [[101, 5]] }, {
    priceToY: (p) => 200 - (p - 100) * 10,
    plotWidth: 600,
    plotHeight: 400,
    ladderWidth: 112,
    lastPrice: 100,
    showHeader: true,
    compact: true,
    priceLineY: 201,
  });
  const badge = fills.find((r) => r.style === 'rgba(250, 204, 21, 0.90)' && r.h === 14);
  assert.ok(badge.y + badge.h < 201, `badge ${badge.y}..${badge.y + badge.h} still crosses the line`);
});

test('ladder ends above the scale buttons that sit on top of bottom summary tables', () => {
  const draw = (reserve) => {
    const overlay = new LiquidityHeatmapPrimitive({
      field: true,
      getBottomReservePx: () => reserve,
      settings: { showBubbles: false, showSubpanel: false, showHeatmap: false, showLadder: true },
    });
    overlay.setSnapshot({ bids: [[109, 5]], asks: [[111, 5]] });
    const ctx = recordingContext();
    overlay.draw(ctx, {
      bars: () => bars,
      timeScale,
      priceScale: { priceToY: (p) => 500 - (p - 100) * 25, yToPrice: (y) => 100 + (500 - y) / 25 },
      plotWidth: 800,
      plotHeight: 500,
      dpr: 1,
    });
    const ladder = ctx.rects.at(-1);
    return ladder.y + ladder.h;
  };
  assert.equal(draw(0), 500 - 44);
  assert.equal(draw(96), 500 - 44 - 96);
});
