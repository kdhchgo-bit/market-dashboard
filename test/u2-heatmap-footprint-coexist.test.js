import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

import {
  computeReadableRowTicks,
  computeFootprintVisibleRange,
  TradingViewFootprint,
} from '../src/footprint-view.js';
import {
  drawTradeBubbles,
  FOOTPRINT_COEXIST_BUBBLE_OPACITY,
} from '../src/heatmap-bubbles.js';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';
import { buildWideDepthColumn } from '../feeds/heatmap-aggregator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeRecordingCtx(width = 1200, height = 560) {
  const arcs = [];
  const texts = [];
  const alphas = [];
  const strokeAlphas = [];
  const rects = [];
  const ctx = {
    width,
    height,
    arcs,
    texts,
    alphas,
    strokeAlphas,
    rects,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px monospace',
    textAlign: 'left',
    textBaseline: 'middle',
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    scale() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    rect() {},
    roundRect() {},
    clip() {},
    setLineDash() {},
    strokeRect() {},
    arc(x, y, r) { arcs.push({ x, y, r }); },
    fill() { alphas.push(this.globalAlpha); },
    stroke() { strokeAlphas.push(this.globalAlpha); },
    fillRect(x, y, w, h) { rects.push({ x, y, w, h, fillStyle: this.fillStyle }); },
    fillText(t, x, y) { texts.push({ text: String(t), x, y }); },
    measureText(t) { return { width: String(t).length * 6 }; },
    createImageData(iw, ih) { return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) }; },
    putImageData() {},
    drawImage() {},
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; },
  };
  return ctx;
}

test('U2-1: computeReadableRowTicks avoids coarse 3-5 rows/bar on wide priceSpans (R8_c02 5m & R8_c03 1m scenarios)', () => {
  // R8_c02: 5m BTCUSDT with ~300 USDT bar range but wide 8500 USDT visible priceSpan (old spike + footer)
  const bars5m = Array.from({ length: 16 }, (_, i) => ({
    time: 1700000000 + i * 300,
    open: 44600,
    high: 44750 + (i % 3) * 20,
    low: 44450 - (i % 2) * 15,
    close: 44650,
    rowSize: 1,
  }));
  const step5m = computeReadableRowTicks({
    priceSpan: 8500,
    plotHeightPx: 420,
    baseTickSize: 1,
    bars: bars5m,
    minTextHeight: 14,
    heatmapCoexist: true,
  });
  const rows5m = 315 / step5m;
  assert.ok(step5m <= 50, `Expected 5m auto row step <= 50 USDT (was 100), got ${step5m}`);
  assert.ok(rows5m >= 6, `Expected >= 6 rows/bar on 5m wide span (was ~3), got ${rows5m.toFixed(1)}`);

  // R8_c03: 1m BTCUSDT with ~220 USDT bar range and 2500 USDT visible priceSpan
  const bars1m = Array.from({ length: 16 }, (_, i) => ({
    time: 1700000000 + i * 60,
    open: 44700,
    high: 44810 + (i % 3) * 10,
    low: 44590 - (i % 2) * 10,
    close: 44740,
    rowSize: 1,
  }));
  const step1m = computeReadableRowTicks({
    priceSpan: 2500,
    plotHeightPx: 420,
    baseTickSize: 1,
    bars: bars1m,
    minTextHeight: 14,
    heatmapCoexist: true,
  });
  const rows1m = 220 / step1m;
  assert.ok(step1m <= 35, `Expected 1m auto row step <= 35 USDT (was 50), got ${step1m}`);
  assert.ok(rows1m >= 6, `Expected >= 6 rows/bar on 1m wide span (was ~5), got ${rows1m.toFixed(1)}`);
});

test('U2-2: Heatmap + Footprint coexistence reserves extra COB/SVP clearance, compacts ladder, and skips duplicate CVD subpanel', () => {
  const plotW = 1200;
  const plotH = 560;
  const nowSec = 1796340000;
  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: nowSec - (39 - i) * 60,
    open: 44700,
    high: 44820,
    low: 44580,
    close: 44740,
  }));

  let rightOffset = 1;
  const barSpacing = 60; // Typical wide footprint barSpacing
  const timeScale = {
    barSpacing,
    get rightOffset() { return rightOffset; },
    setRightOffset(v) { rightOffset = v; },
    indexToX(idx) {
      const rightEdge = (bars.length - 1) + rightOffset;
      return plotW - (rightEdge - idx) * barSpacing;
    },
    visibleRange() {
      const rightEdge = (bars.length - 1) + rightOffset;
      return { from: rightEdge - plotW / barSpacing, to: rightEdge };
    },
  };
  const priceScale = {
    priceToY: (p) => plotH - ((p - 44000) / 1500) * plotH,
    yToPrice: (y) => 44000 + ((plotH - y) / plotH) * 1500,
  };
  const rc = { plotWidth: plotW, plotHeight: plotH, dpr: 1, bars: () => bars, timeScale, priceScale };

  const ctrl = createLiquidityHeatmapController({ field: true, bucket: 10, footprintActive: true });
  ctrl.setSettings({ showLadder: true, showSvp: true, showBubbles: true, showSubpanel: true });
  ctrl.setHistory([], 10, {
    snapshot: {
      bids: [[44700, 120], [44650, 200]],
      asks: [[44750, 140], [44800, 220]],
      lastPrice: 44740,
    },
    bubbles: [
      { t: (nowSec - 120) * 1000, price: 44720, vol: 12, side: 'buy' },
      { t: nowSec * 1000, price: 44740, vol: 25, side: 'sell' },
    ],
  });

  const ctx = makeRecordingCtx(plotW, plotH);
  ctrl.primitive.draw(ctx, rc);

  // 1) Duplicate subpanel is skipped when footprint is active
  assert.equal(ctrl.getSubpanelHeight(), 0, 'Heatmap subpanel must be suppressed while footprint stats table is active');

  // 2) Latest wide footprint bar right edge must stay clearly left of compact COB/SVP ladder
  const compactLadderW = Math.min(96, Math.max(82, Math.round(plotW * 0.08)));
  const lastBarRight = timeScale.indexToX(bars.length - 1) + barSpacing * 0.5;
  assert.ok(
    lastBarRight <= plotW - compactLadderW - 20,
    `Latest footprint bar right (${lastBarRight.toFixed(1)}) must stay >= 20px left of COB/SVP (${plotW - compactLadderW})`,
  );

  // 3) computeFootprintVisibleRange respects rightPadBars for heatmap coexistence
  const visRange = computeFootprintVisibleRange({ endIndex: 39, plotWidthPx: plotW, rightPadBars: 3 });
  assert.equal(visRange.to, 42, 'computeFootprintVisibleRange must preserve rightPadBars for heatmap ladder clearance');

  ctrl.destroy();
});

test('U2-3: Trade bubbles in footprintCoexist mode are subtle, smaller, filter noise aggressively, and suppress badge over bars', () => {
  const t0 = 1700000000000;
  const bubbles = [];
  for (let i = 0; i < 30; i++) {
    bubbles.push({
      t: t0 + i * 1000,
      price: 44700 + (i % 6) * 10,
      buyVol: i < 16 ? 0.5 : (i < 24 ? 8 : 35 + i),
      sellVol: 0,
    });
  }

  const baseOpts = {
    timeToX: (t) => 100 + (t - t0) / 50,
    priceToY: (p) => 300 - (p - 44700) * 2,
    plotWidth: 900,
    plotHeight: 450,
    barSpacing: 60,
    bubbleScale: 1.0,
    minVolume: 0,
  };

  const normalCtx = makeRecordingCtx(900, 450);
  const normalCount = drawTradeBubbles(normalCtx, bubbles, baseOpts);

  const coexistCtx = makeRecordingCtx(900, 450);
  const coexistCount = drawTradeBubbles(coexistCtx, bubbles, {
    ...baseOpts,
    maxRadius: 8,
    maxRadiusCap: 6.5,
    overlapRatio: 1.15,
    showLatestLabel: false,
    footprintCoexist: true,
  });

  assert.ok(coexistCount > 0, 'Major whale prints must still render in footprintCoexist mode');
  assert.ok(coexistCount < normalCount, `Coexist mode should draw fewer bubbles (${coexistCount} < ${normalCount})`);
  assert.ok(Math.max(...coexistCtx.arcs.map((a) => a.r)) <= 6.5, 'Coexist bubble radius must stay <= 6.5px');
  assert.ok(Math.max(...coexistCtx.alphas) <= 0.35, `Coexist fill alpha must stay subtle (max=${Math.max(...coexistCtx.alphas)})`);
  assert.ok(Math.max(...coexistCtx.strokeAlphas) <= 0.5, `Coexist stroke alpha must stay subtle`);
  assert.equal(coexistCtx.texts.length, 0, 'Latest-bubble pill badge must not cover footprint bars');
  assert.ok(normalCtx.texts.length >= 1, 'Normal heatmap-only mode must preserve latest-bubble badge');
  assert.ok(FOOTPRINT_COEXIST_BUBBLE_OPACITY <= 0.25);
});

test('U2-4: 35-minute continuous Heatmap+Footprint run stays under 16.67ms avg frame time with O(1) bubble eviction and accurate SVP', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 1200,
      height: 560,
      getContext: () => makeRecordingCtx(1200, 560),
    }),
  };
  try {
    const mid0 = 44750;
    const bids = [];
    const asks = [];
    for (let i = 1; i <= 150; i++) {
      bids.push([mid0 - i, 1 + (i % 10) * 0.8]);
      asks.push([mid0 + i, 1 + (i % 8) * 0.9]);
    }
    const wide = buildWideDepthColumn({
      bids, asks, t: 1700000000000, bucket: 1, nearLevels: 100,
      minHalfRangePct: 0.02, farStepMult: 5, farDistanceRatio: 0.02, maxDistanceRatio: 0.15, coverNearGap: true,
    });

    const hm = new LiquidityHeatmapPrimitive({
      field: true,
      bucket: 1,
      maxColumns: 3600,
      maxBubbles: 50000,
      footprintActive: true,
    });
    hm.setSettings({ showBubbles: true, showLadder: true, showSvp: true, showSubpanel: true });

    const fp = new TradingViewFootprint({ cellStyle: 'profile', displayMode: 'bidask', font: 10, minTextHeight: 10 });
    const t0 = 1700000000000;
    const bars = [];
    const fpBars = [];
    for (let m = 0; m < 60; m++) {
      const tSec = Math.floor(t0 / 1000) + m * 60;
      const open = mid0 + (m % 5 - 2) * 20;
      const high = open + 110;
      const low = open - 110;
      const close = open + (m % 2 === 0 ? 35 : -30);
      bars.push({ time: tSec, open, high, low, close, volume: 420 });
      const cells = [];
      for (let p = low; p <= high; p += 20) cells.push({ price: p, bidVol: 15, askVol: 18 });
      fpBars.push({ time: tSec, open, high, low, close, rowSize: 20, delta: 24, cells });
    }
    fp.setBars(fpBars);

    // 35 minutes of 1-second columns (2,100) + 50,000 bubbles at cap
    const initCols = [];
    const initBubbles = [];
    for (let s = 0; s < 2100; s++) {
      const obs = t0 + s * 1000;
      initCols.push({ observed: obs, bucket: wide.bucket, kb: wide.kb, v: wide.v, far: wide.far, mid: mid0 });
      for (let k = 0; k < 24; k++) {
        initBubbles.push({
          t: obs + k * 40,
          price: mid0 + ((s + k) % 30 - 15) * 5,
          buyVol: k % 2 === 0 ? 1.0 : 0,
          sellVol: k % 2 === 1 ? 1.0 : 0,
        });
      }
    }
    hm.setHistory(initCols, 1, {
      bubbles: initBubbles,
      snapshot: { bids: bids.slice(0, 60), asks: asks.slice(0, 60), lastPrice: mid0 },
    });
    assert.equal(hm._bubbles.length, 50000);

    const plotW = 1200;
    const plotH = 560;
    let rightOffset = 3;
    const timeScale = {
      barSpacing: 64,
      get rightOffset() { return rightOffset; },
      setRightOffset(v) { rightOffset = v; },
      indexToX(idx) { return plotW - ((bars.length - 1) + rightOffset - idx) * 64; },
      timeToX(t) { return this.indexToX(Math.floor((t - bars[0].time) / 60)); },
      visibleRange() {
        const r = (bars.length - 1) + rightOffset;
        return { from: r - plotW / 64, to: r };
      },
    };
    const priceScale = {
      priceToY: (p) => plotH - ((p - (mid0 - 600)) / 1200) * plotH,
      yToPrice: (y) => (mid0 - 600) + ((plotH - y) / plotH) * 1200,
    };
    const rc = {
      plotWidth: plotW,
      plotHeight: plotH,
      dpr: 1,
      bars: () => bars,
      timeScale,
      priceScale,
      theme: { upColor: '#1b8a7a', downColor: '#b5495d', background: '#131722', axisText: '#9aa4b2', text: '#e2e8f0', grid: '#1e293b' },
      dataLayer: { timeToIndex: (t) => Math.max(0, Math.min(bars.length - 1, Math.floor((t - bars[0].time) / 60))) },
    };
    const ctx = makeRecordingCtx(plotW, plotH);

    // Warmup
    hm.draw(ctx, rc);
    fp.draw(ctx, rc);

    const pushTimes = [];
    const frameTimes = [];
    for (let tick = 0; tick < 20; tick++) {
      const obs = t0 + (2100 + tick) * 1000;
      const tp = performance.now();
      hm.pushColumn({
        observed: obs,
        bucket: wide.bucket, kb: wide.kb, v: wide.v, far: wide.far, mid: mid0,
        bubbles: Array.from({ length: 5 }, (_, k) => ({
          t: obs + k * 100, price: mid0 + (k - 2) * 10, buyVol: 2.0, sellVol: 0,
        })),
        snapshot: { bids: bids.slice(0, 60), asks: asks.slice(0, 60), lastPrice: mid0 },
      }, 1);
      pushTimes.push(performance.now() - tp);

      const tf = performance.now();
      hm.draw(ctx, rc);
      fp.draw(ctx, rc);
      frameTimes.push(performance.now() - tf);
    }

    const avgPush = pushTimes.reduce((s, x) => s + x, 0) / pushTimes.length;
    const avgFrame = frameTimes.reduce((s, x) => s + x, 0) / frameTimes.length;
    assert.equal(hm._bubbles.length, 50000, 'Bubble buffer must stay strictly bounded at maxBubbles');
    assert.ok(avgPush < 10, `O(1) eviction pushColumn avg must be < 10ms (got ${avgPush.toFixed(2)}ms)`);
    assert.ok(avgFrame < 16.67, `Combined HM+FP avg frame time must stay < 16.67ms 60fps budget (got ${avgFrame.toFixed(2)}ms)`);

    // Verify incremental SVP total matches exact sum of retained bubbles
    const svpSum = (hm._svpCache?.buckets ?? []).reduce((s, b) => s + b.volume, 0);
    const exactSum = hm._bubbles.reduce((s, b) => s + (b.buyVol || 0) + (b.sellVol || 0), 0);
    assert.ok(Math.abs(svpSum - exactSum) < 1e-6, `Incremental SVP sum (${svpSum}) must match exact bubble sum (${exactSum})`);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('U2-5: chart-workspace.js wires isFootprintActive, dimmed field, and rightPadBars for heatmap+footprint coexistence', () => {
  const cwSrc = fs.readFileSync(path.join(repoRoot, 'src/chart-workspace.js'), 'utf8');
  assert.match(cwSrc, /isFootprintActive:\s*\(\)\s*=>\s*Boolean\(state\.activeFootprint\)/);
  assert.match(cwSrc, /setFootprintActive\?\.\(next\)/);
  assert.match(cwSrc, /rightPadBars/);
});
