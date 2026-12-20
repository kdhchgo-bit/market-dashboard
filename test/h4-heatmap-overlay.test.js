import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKMAP_STOPS,
  BOOKMAP_PRO_STOPS,
  HEATMAP_PALETTES,
  buildBookmapPalette,
} from '../src/heatmap-colormap.js';
import {
  DEFAULT_HEATMAP_SETTINGS,
  normalizeHeatmapSettings,
} from '../src/heatmap-settings.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

function makeImageDataCtx(width = 1280, height = 720) {
  let captured = null;
  const rects = [];
  const texts = [];
  const arcs = [];
  return {
    width,
    height,
    rects,
    texts,
    arcs,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get imageData() { return captured; },
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
    scale() {},
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fill() {},
    arc(x, y, r, s, e) { arcs.push({ x, y, r, s, e }); },
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(text, x, y) { texts.push({ text: String(text), x, y, fillStyle: this.fillStyle }); },
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(imgData) {
      captured = imgData;
    },
  };
}

function makeRc({ bars, barSpacing = 4.5, rightOffset = 18, plotWidth = 1280, plotHeight = 720, minPrice = 52400, maxPrice = 53900 }) {
  let curRightOffset = rightOffset;
  return {
    plotWidth,
    plotHeight,
    dpr: 1,
    bars: () => bars,
    timeScale: {
      barSpacing,
      options: { rightOffset: curRightOffset },
      rightOffset: () => curRightOffset,
      setRightOffset(v) { curRightOffset = v; this.options.rightOffset = v; },
      indexToX(index) {
        const rightEdgeIdx = bars.length - 1 + curRightOffset;
        return plotWidth - (rightEdgeIdx - index) * barSpacing;
      },
      visibleRange: () => ({ from: 0, to: bars.length - 1 }),
    },
    priceScale: {
      priceToY: (p) => plotHeight - ((p - minPrice) / (maxPrice - minPrice)) * plotHeight,
      yToPrice: (y) => minPrice + ((plotHeight - y) / plotHeight) * (maxPrice - minPrice),
    },
  };
}

function buildRealisticBook(mid, seed = 0) {
  const bids = [];
  const asks = [];
  const askWallPrice = 53650 + Math.sin(seed * 0.15) * 40;
  const bidWallPrice = 52700 + Math.cos(seed * 0.12) * 40;
  for (let p = Math.floor(mid); p >= 52400; p -= 5) {
    const distWall = Math.abs(p - bidWallPrice);
    const qty = distWall <= 12 ? 480 : (12 + ((p * 7 + seed * 13) % 28));
    bids.push([p, qty]);
  }
  for (let p = Math.ceil(mid) + 0.1; p <= 53900; p += 5) {
    const distWall = Math.abs(p - askWallPrice);
    const qty = distWall <= 12 ? 540 : (10 + ((Math.round(p) * 5 + seed * 11) % 26));
    asks.push([Number(p.toFixed(1)), qty]);
  }
  return { bids, asks };
}

test('H4: bookmap keeps 7-stop classic contract and bookmap_pro is added as a separate palette', () => {
  assert.equal(BOOKMAP_STOPS.length, 7);
  assert.ok(Array.isArray(BOOKMAP_PRO_STOPS) && BOOKMAP_PRO_STOPS.length >= 7);
  assert.equal(HEATMAP_PALETTES.bookmap, BOOKMAP_STOPS);
  assert.equal(HEATMAP_PALETTES.bookmap_pro, BOOKMAP_PRO_STOPS);

  const classic = buildBookmapPalette({ palette: 'bookmap', gamma: 1.0, gain: 1.0 });
  const pro = buildBookmapPalette({ palette: 'bookmap_pro', gamma: 1.0, gain: 1.0 });
  assert.equal(classic.css.length, 256);
  assert.equal(pro.css.length, 256);
  assert.notDeepEqual(classic.css, pro.css);

  assert.equal(DEFAULT_HEATMAP_SETTINGS.palette, 'bookmap');
  assert.equal(normalizeHeatmapSettings({ palette: 'bookmap_pro' }).palette, 'bookmap_pro');
});

test('H4: stored history paints across historical candle range and survives live pushColumn with different bucket', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 10 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 200 }, (_, i) => {
    const mid = 53100 + Math.sin(i / 18) * 320;
    return {
      time: t0 + i * 60,
      open: mid - 20,
      high: mid + 50,
      low: mid - 50,
      close: mid + 15,
    };
  });

  // Stored history covers bars 20..198 (179 historical bars) with recorder bucket=10
  const histCols = [];
  for (let i = 20; i < 199; i++) {
    const { bids, asks } = buildRealisticBook(bars[i].close, i);
    const col = buildWideDepthColumn({
      bids,
      asks,
      t: bars[i].time * 1000 + 15000,
      seq: i,
      bucket: 10,
      nearLevels: 140,
      farDistanceRatio: 0.05,
      maxDistanceRatio: 0.15,
    });
    col.snapshot = { bids, asks, lastPrice: bars[i].close };
    histCols.push(col);
  }
  const latestBook = buildRealisticBook(bars[199].close, 199);
  prim.setHistory(histCols, 10, {
    snapshot: { bids: latestBook.bids, asks: latestBook.asks, lastPrice: bars[199].close },
  });

  // Live stream arrives with finer bucket=0.1 (typical market-service live hub mismatch)
  const liveCol = buildWideDepthColumn({
    bids: latestBook.bids,
    asks: latestBook.asks,
    t: bars[199].time * 1000 + 5000,
    seq: 200,
    bucket: 0.1,
    nearLevels: 140,
    farDistanceRatio: 0.05,
    maxDistanceRatio: 0.15,
  });
  prim.pushColumn(liveCol, 0.1);

  // Stored history must NOT be wiped by live bucket switch
  assert.ok(prim.getColumnCount() >= 180, `expected >= 180 retained history+live cols, got ${prim.getColumnCount()}`);

  const ctx = makeImageDataCtx(1280, 720);
  const rc = makeRc({ bars, barSpacing: 4.8, rightOffset: 18, plotWidth: 1280, plotHeight: 720 });
  prim.draw(ctx, rc);

  const img = ctx.imageData;
  assert.ok(img, 'expected ImageData output');

  // Verify historical bars at bi=40, 80, 120, 160 are painted across the chart (not just right margin)
  for (const bi of [40, 80, 120, 160]) {
    const px = Math.round(rc.timeScale.indexToX(bi));
    let nonZeroAlpha = 0;
    let maxWallR = 0;
    let lowMidAlphaSum = 0;
    let lowMidCount = 0;
    for (let y = 40; y < img.height - 40; y++) {
      const idx = (y * img.width + px) * 4;
      const r = img.data[idx];
      const a = img.data[idx + 3];
      if (a > 0) nonZeroAlpha++;
      if (r > maxWallR) maxWallR = r;
      if (r < 120 && a > 0) {
        lowMidAlphaSum += a;
        lowMidCount++;
      }
    }
    assert.ok(nonZeroAlpha > 500, `historical bar ${bi} (x=${px}) must have painted heatmap pixels, got ${nonZeroAlpha}`);
    assert.ok(maxWallR >= 180, `historical bar ${bi} (x=${px}) must highlight liquidity walls, got maxR=${maxWallR}`);
    const avgLowMidAlpha = lowMidCount > 0 ? lowMidAlphaSum / lowMidCount : 0;
    assert.ok(avgLowMidAlpha < 130, `historical bar ${bi} background/normal depth must stay translucent (<130/255) for candle legibility, got ${avgLowMidAlpha.toFixed(1)}`);
  }
});

test('H4: preferWide normalization does not saturate normal resting depth into red/orange', () => {
  const prim = new LiquidityHeatmapPrimitive({ colMs: 250, bucket: 0.1 });
  const t0 = 1796340000;
  const bars = Array.from({ length: 120 }, (_, i) => ({
    time: t0 + i * 60,
    open: 53000,
    high: 53400,
    low: 52600,
    close: 53050,
  }));
  const { bids, asks } = buildRealisticBook(53050, 1);
  const cols = [];
  for (let i = 0; i < 60; i++) {
    cols.push(buildWideDepthColumn({
      bids,
      asks,
      t: bars[60 + i].time * 1000 + 5000,
      seq: i + 1,
      bucket: 0.1,
      nearLevels: 140,
      farDistanceRatio: 0.05,
      maxDistanceRatio: 0.15,
    }));
  }
  prim.setHistory(cols, 0.1, { snapshot: { bids, asks, lastPrice: 53050 } });

  const ctx = makeImageDataCtx(1280, 720);
  const rc = makeRc({ bars, barSpacing: 6, rightOffset: 18, plotWidth: 1280, plotHeight: 720 });
  prim.draw(ctx, rc);
  const img = ctx.imageData;
  assert.ok(img);

  const probeX = Math.round(rc.timeScale.indexToX(90));
  let totalPainted = 0;
  let warmSaturated = 0;
  for (let y = 20; y < img.height - 20; y++) {
    const idx = (y * img.width + probeX) * 4;
    const r = img.data[idx];
    const g = img.data[idx + 1];
    const b = img.data[idx + 2];
    const a = img.data[idx + 3];
    if (a > 0) {
      totalPainted++;
      if (r > 200 && r > b + 80) warmSaturated++;
    }
  }
  const warmRatio = totalPainted > 0 ? warmSaturated / totalPainted : 1;
  assert.ok(warmRatio > 0.02 && warmRatio < 0.35, `expected selective wall highlights (2%..35% warm pixels), got ${(warmRatio * 100).toFixed(1)}%`);
});
