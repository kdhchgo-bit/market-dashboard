import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  FIELD_BIN_CSS_PX,
  FIELD_STOPS,
  buildFieldPalette,
  columnHoldMs,
  computeFieldScale,
  createXToTime,
  renderHeatmapField,
  selectBinColumns,
  volumeToFieldStep,
} from '../src/heatmap-field.js';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import {
  normalizeHeatmapSettings as normalizeSettingsPanel,
} from '../src/heatmap-settings.js';
import {
  buildWideDepthColumn,
  DEFAULT_MIN_HALF_RANGE_PCT,
} from '../feeds/heatmap-aggregator.mjs';

function createPixelCanvas(w, h) {
  let width = w;
  let height = h;
  let buf = new Uint8ClampedArray(width * height * 4);
  const canvas = {
    get width() { return width; },
    set width(v) { width = v; buf = new Uint8ClampedArray(width * height * 4); },
    get height() { return height; },
    set height(v) { height = v; buf = new Uint8ClampedArray(width * height * 4); },
    _getBuf() { return buf; },
    getContext(type) {
      if (type !== '2d') return null;
      return {
        imageSmoothingEnabled: true,
        createImageData(iw, ih) {
          return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
        },
        putImageData(img, dx = 0, dy = 0) {
          const sw = img.width;
          const sh = img.height;
          for (let y = 0; y < sh; y++) {
            const ty = dy + y;
            if (ty < 0 || ty >= height) continue;
            for (let x = 0; x < sw; x++) {
              const tx = dx + x;
              if (tx < 0 || tx >= width) continue;
              const si = (y * sw + x) * 4;
              const di = (ty * width + tx) * 4;
              buf[di] = img.data[si];
              buf[di + 1] = img.data[si + 1];
              buf[di + 2] = img.data[si + 2];
              buf[di + 3] = img.data[si + 3];
            }
          }
        },
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        fillStyle: '#000',
        strokeStyle: '#000',
        font: '',
        textAlign: '',
        textBaseline: '',
        _texts: [],
        fillRect() {},
        fillText(text) { this._texts.push(text); },
        drawImage(src, dx, dy, dw, dh) {
          const sbuf = src._getBuf();
          const sw = src.width;
          const sh = src.height;
          const outW = Math.round(dw ?? sw);
          const outH = Math.round(dh ?? sh);
          for (let y = 0; y < outH; y++) {
            const ty = Math.round(dy) + y;
            if (ty < 0 || ty >= height) continue;
            const sy = Math.min(sh - 1, Math.floor((y * sh) / outH));
            for (let x = 0; x < outW; x++) {
              const tx = Math.round(dx) + x;
              if (tx < 0 || tx >= width) continue;
              const sx = Math.min(sw - 1, Math.floor((x * sw) / outW));
              const si = (sy * sw + sx) * 4;
              const di = (ty * width + tx) * 4;
              buf[di] = sbuf[si];
              buf[di + 1] = sbuf[si + 1];
              buf[di + 2] = sbuf[si + 2];
              buf[di + 3] = sbuf[si + 3];
            }
          }
        },
      };
    },
  };
  return canvas;
}

function makeSyntheticBook(mid = 61500, step = 10, tIdx = 0) {
  const bids = [];
  const asks = [];
  for (let i = 1; i <= 350; i++) {
    const bp = Math.round((mid - i * step) * 10) / 10;
    const ap = Math.round((mid + i * step) * 10) / 10;
    let bq = 6 + ((i * 7 + tIdx) % 12);
    let aq = 6 + ((i * 11 + tIdx) % 12);
    if (Math.abs(bp - 61000) < 30) bq += 300;
    if (Math.abs(ap - 62000) < 30) aq += 320;
    bids.push([bp, bq]);
    asks.push([ap, aq]);
  }
  return { bids, asks };
}

function makeBars(lastBarStartSec, intervalSec, count) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const t = lastBarStartSec - (count - 1 - i) * intervalSec;
    bars.push({ time: t, open: 61500, high: 61600, low: 61400, close: 61520 });
  }
  return bars;
}

function unpackRGBA(abgr) {
  return {
    r: abgr & 0xff,
    g: (abgr >>> 8) & 0xff,
    b: (abgr >>> 16) & 0xff,
    a: (abgr >>> 24) & 0xff,
  };
}

test('T01-1: buildFieldPalette maps step 0 to transparent, weak to navy/cyan, strong to yellow/red', () => {
  const pal = buildFieldPalette(FIELD_STOPS, 1);
  assert.equal(pal.length, 256);
  assert.equal(pal[0], 0, 'step 0 ("no liquidity") must be transparent');

  const weak = unpackRGBA(pal[20]);
  const mid = unpackRGBA(pal[140]);
  const strongYellow = unpackRGBA(pal[205]);
  const strongRed = unpackRGBA(pal[255]);

  assert.ok(weak.a > 0 && weak.b > weak.r, 'weak liquidity should be navy/blue');
  assert.ok(mid.b > mid.r && mid.g > 80, 'medium-low liquidity should be cyan/teal');
  assert.ok(strongYellow.r > 200 && strongYellow.g > 160, 'strong band should be yellow/orange');
  assert.ok(strongRed.r > 200 && strongRed.r > strongRed.b * 3, 'peak wall should be red');
});

test('T01-2: createXToTime accurately maps 1m and 5m bar edges and guards invalid timeScale', () => {
  const baseSec = 1796432400;
  for (const intervalSec of [60, 300]) {
    const bars = makeBars(baseSec, intervalSec, 10);
    const barSpacing = 40;
    const ts = { indexToX: (idx) => (idx + 0.5) * barSpacing };
    const xToTime = createXToTime(bars, ts, barSpacing, intervalSec, 0);

    // Left edge of bar 0 -> bars[0].time * 1000
    assert.equal(xToTime(0), bars[0].time * 1000);
    // Center of bar 5 -> bars[5].time + 0.5 * intervalSec
    assert.equal(xToTime(5.5 * barSpacing), (bars[5].time + intervalSec * 0.5) * 1000);
    // Right of last bar -> Infinity
    assert.equal(xToTime(10 * barSpacing), Infinity);
    assert.equal(xToTime(11 * barSpacing), Infinity);
  }

  const badXToTime = createXToTime(makeBars(baseSec, 60, 3), { indexToX: () => NaN }, 40, 60, 0);
  assert.ok(Number.isNaN(badXToTime(10)));
});

test('T01-3: renderHeatmapField stays continuous across 1m and 5m active bars without 90s hold gap, while preserving real outages', () => {
  const baseSec = 1796432400; // aligned to 300s
  const W = 360; // 720 CSS px / 2px bin
  const H = 200;
  const pMin = 59500;
  const pMax = 63500;
  const priceToY = (p) => H * (1 - (p - pMin) / (pMax - pMin));

  // Build synthetic wide columns for 6 minutes ending 50s into the active 5m bar
  const currentMs = (baseSec + 50) * 1000;
  const collectStartMs = currentMs - 360_000;
  const cols = [];
  for (let s = 0; s <= 180; s += 2) {
    const obsMs = collectStartMs + s * 2000;
    const { bids, asks } = makeSyntheticBook(61500, 10, s);
    const wide = buildWideDepthColumn({
      bids, asks, t: obsMs, bucket: 0.1,
      nearLevels: 140,
      minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
      farStepMult: 5,
      farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
      maxDistanceRatio: 0.15,
      coverNearGap: true,
    });
    cols.push({ observed: obsMs, seq: s, kb: wide.kb, v: wide.v, bucket: wide.bucket, far: wide.far });
  }

  const scale = computeFieldScale(cols, { startIdx: 0, endIdx: cols.length - 1, bucket: cols[0].bucket, priceMin: pMin, priceMax: pMax });
  const pal = buildFieldPalette(FIELD_STOPS, 1);
  const curPal = buildFieldPalette(FIELD_STOPS, 0.4);

  // Test both 1m (60s) and 5m (300s)
  for (const intervalSec of [60, 300]) {
    const bars = makeBars(baseSec, intervalSec, 12);
    const barSpacing = (W * FIELD_BIN_CSS_PX) / 16; // 12 bars + 4 right-margin bars
    const ts = { indexToX: (idx) => (idx + 0.5) * barSpacing };
    const imageData = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };

    const stats = renderHeatmapField(imageData, {
      columns: cols,
      bucket: cols[0].bucket,
      xToTime: createXToTime(bars, ts, barSpacing, intervalSec, 0),
      priceToY,
      priceMin: pMin,
      priceMax: pMax,
      binCssPx: FIELD_BIN_CSS_PX,
      dpr: 1,
      scale,
      palette: pal,
      currentPalette: curPal,
      mapping: { gain: 1, gamma: 0.85, lowT: 0, highT: 1 },
      showCurrentBook: true,
      lastBarStartMs: bars[bars.length - 1].time * 1000,
    });

    assert.equal(
      stats.historyBins + stats.currentBins + stats.liveBins,
      W,
      `interval=${intervalSec}s: must have zero vertical gap between now and active bar end`,
    );
    assert.ok(stats.historyBins > 0, `interval=${intervalSec}s: historyBins > 0`);
    assert.ok(stats.liveBins > 0, `interval=${intervalSec}s: liveBins > 0`);
    assert.ok(stats.paintedRows >= Math.floor(H * 0.9), `interval=${intervalSec}s: should cover visible price range`);

    // Check strong wall row (62000) has red/yellow pixels in history region
    const wallY = Math.round(priceToY(62000));
    const histBin = Math.min(W - 1, Math.floor(stats.currentRightX / FIELD_BIN_CSS_PX) + 2);
    const idx = (wallY * W + histBin) * 4;
    assert.ok(imageData.data[idx] > 180, `interval=${intervalSec}s: strong wall at 62000 should render warm/red (R=${imageData.data[idx]})`);
  }

  // Verify a real outage gap (e.g., 10 minutes with no columns between two clusters) stays empty
  const gapCols = [
    { ...cols[0], observed: (baseSec - 900) * 1000 },
    { ...cols[1], observed: (baseSec - 898) * 1000 },
    { ...cols[cols.length - 2], observed: (baseSec + 48) * 1000 },
    { ...cols[cols.length - 1], observed: (baseSec + 50) * 1000 },
  ];
  assert.ok(columnHoldMs(gapCols, 1) >= 90_000);
  assert.deepEqual(selectBinColumns(gapCols, (baseSec - 500) * 1000, (baseSec - 490) * 1000), []);
});

test('T01-4: hub grid column (tiny tick v + wide grid + far) paints full price range in LiquidityHeatmapPrimitive field mode', async () => {
  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { return createPixelCanvas(w, h); }
  };
  try {
    const baseSec = 1796432400;
    const bars = makeBars(baseSec, 60, 10);
    const overlay = new LiquidityHeatmapPrimitive({
      field: true,
      settings: {
        showHeatmap: true,
        showBubbles: false,
        showLadder: false,
        showSubpanel: false,
        showCurrentBook: true,
      },
    });

    // Simulate hub wire format: tiny tick bucket=0.1 with 40 levels, plus wide grid + far
    const mid = 61500;
    const { bids, asks } = makeSyntheticBook(mid, 10, 0);
    const wide = buildWideDepthColumn({
      bids, asks, t: (baseSec - 120) * 1000, bucket: 0.1,
      nearLevels: 140,
      minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
      farStepMult: 5,
      farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
      maxDistanceRatio: 0.15,
      coverNearGap: true,
    });
    assert.ok(wide.bucket > 0.1, 'wide grid bucket must be coarser than tiny tick 0.1');

    for (let i = 0; i < 6; i++) {
      const tMs = (baseSec - 120 + i * 30) * 1000;
      overlay.pushColumn({
        observed: tMs,
        seq: i + 1,
        kb: Math.floor(mid / 0.1) - 20,
        v: Array.from({ length: 40 }, () => 5), // wire-serialized array
        mid,
        far: wide.far,
        grid: { bucket: wide.bucket, kb: wide.kb, v: Array.from(wide.v) },
      }, 0.1);
    }
    // Guard: pushing a column with no bucket does not corrupt _bucket to undefined
    overlay.pushColumn({ observed: (baseSec + 45) * 1000, seq: 99, mid, far: wide.far });

    const W = 600;
    const H = 300;
    const mainCanvas = createPixelCanvas(W, H);
    const ctx = mainCanvas.getContext('2d');
    const pMin = 59500;
    const pMax = 63500;
    const barSpacing = W / 13;

    overlay.draw(ctx, {
      bars: () => bars,
      timeScale: { barSpacing, indexToX: (idx) => (idx + 0.5) * barSpacing, visibleRange: () => ({ from: 0, to: bars.length - 1 }) },
      priceScale: { priceToY: (p) => H * (1 - (p - pMin) / (pMax - pMin)), yToPrice: (y) => pMin + (1 - y / H) * (pMax - pMin) },
      plotWidth: W,
      plotHeight: H,
      dpr: 1,
    });

    const stats = overlay.getDebugStats();
    assert.equal(stats.bucket, wide.bucket, 'field mode should adopt hub wide grid bucket');
    assert.ok(stats.field && stats.field.paintedRows >= Math.floor(H * 0.9), `hub grid + far should paint full height (got ${stats.field?.paintedRows}/${H})`);
    assert.ok(stats.field.historyBins > 0 && stats.field.liveBins > 0);

    // Verify market-service.mjs hub attaches grid and compacts grid.v for wire
    const svcSource = await readFile(new URL('../market-service.mjs', import.meta.url), 'utf8');
    // T03: 격자는 앞뒤 0 을 자른 형태(kb 이동, trimmedV)로 붙는다.
    assert.match(svcSource, /lastCol\.grid\s*=\s*\{\s*bucket:\s*wide\.bucket,\s*kb:\s*wide\.kb/);
    assert.match(svcSource, /if\s*\(col\.grid\?\.v\s*&&\s*ArrayBuffer\.isView\(col\.grid\.v\)\)/);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
  }
});

test('T01-5: showCurrentBook setting toggle off clears pre-collection extension while keeping history/live', () => {
  const prevOffscreen = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { return createPixelCanvas(w, h); }
  };
  try {
    // Verify settings panel normalization preserves explicit false and defaults to true
    assert.equal(normalizeSettingsPanel({ showCurrentBook: false }).showCurrentBook, false);
    assert.notEqual(normalizeSettingsPanel({}).showCurrentBook, false);

    const baseSec = 1796432400;
    const bars = makeBars(baseSec, 60, 15);
    const overlay = new LiquidityHeatmapPrimitive({
      field: true,
      settings: {
        showHeatmap: true,
        showBubbles: false,
        showLadder: false,
        showSubpanel: false,
        showCurrentBook: true,
      },
    });

    const { bids, asks } = makeSyntheticBook(61500, 10, 0);
    const wide = buildWideDepthColumn({
      bids, asks, t: (baseSec - 120) * 1000, bucket: 0.1,
      nearLevels: 140,
      minHalfRangePct: DEFAULT_MIN_HALF_RANGE_PCT,
      farStepMult: 5,
      farDistanceRatio: DEFAULT_MIN_HALF_RANGE_PCT,
      maxDistanceRatio: 0.15,
      coverNearGap: true,
    });
    for (let i = 0; i < 5; i++) {
      overlay.pushColumn({
        observed: (baseSec - 120 + i * 35) * 1000,
        seq: i + 1,
        mid: 61500,
        far: wide.far,
        grid: { bucket: wide.bucket, kb: wide.kb, v: wide.v },
      }, 0.1);
    }

    const W = 600;
    const H = 240;
    const pMin = 59500;
    const pMax = 63500;
    const barSpacing = W / 18;
    const rc = {
      bars: () => bars,
      timeScale: { barSpacing, indexToX: (idx) => (idx + 0.5) * barSpacing, visibleRange: () => ({ from: 0, to: bars.length - 1 }) },
      priceScale: { priceToY: (p) => H * (1 - (p - pMin) / (pMax - pMin)), yToPrice: (y) => pMin + (1 - y / H) * (pMax - pMin) },
      plotWidth: W,
      plotHeight: H,
      dpr: 1,
    };

    // 1. With showCurrentBook: true
    const cOn = createPixelCanvas(W, H);
    const ctxOn = cOn.getContext('2d');
    overlay.draw(ctxOn, rc);
    const statsOn = overlay.getDebugStats().field;
    assert.ok(statsOn.currentBins > 0, 'showCurrentBook=true must fill pre-collection bins');
    assert.ok(statsOn.currentRightX > 0);
    // 배포용: 차트 위 안내 문구는 그리지 않는다(설명은 설정 창).
    assert.equal(ctxOn._texts.filter((t) => t.includes('현재 호가')).length, 0);

    // 2. Toggle off via setSettings({ showCurrentBook: false })
    overlay.setSettings({ showCurrentBook: false });
    const cOff = createPixelCanvas(W, H);
    const ctxOff = cOff.getContext('2d');
    overlay.draw(ctxOff, rc);
    const statsOff = overlay.getDebugStats().field;
    assert.equal(statsOff.currentBins, 0, 'showCurrentBook=false must clear pre-collection bins');
    assert.equal(statsOff.currentRightX, 0);
    assert.equal(statsOff.historyBins, statsOn.historyBins, 'history bins must remain intact');
    assert.equal(statsOff.liveBins, statsOn.liveBins, 'live bins must remain intact');
    assert.equal(ctxOff._texts.filter((t) => t.includes('현재 호가')).length, 0);

    // Pre-collection left-edge pixel must be fully transparent (alpha === 0)
    const bufOff = cOff._getBuf();
    const midY = Math.floor(H / 2);
    assert.equal(bufOff[(midY * W + 4) * 4 + 3], 0, 'pre-collection pixel must be transparent when disabled');

    // Also verify lowCutoffPct=99 turns weak volumes to step 0 (transparent)
    const scale = computeFieldScale([{ kb: wide.kb, v: wide.v, bucket: wide.bucket, far: wide.far }], { bucket: wide.bucket, priceMin: pMin, priceMax: pMax });
    assert.equal(volumeToFieldStep(5, scale.near, { lowT: 0.95, highT: 1 }), 0);
  } finally {
    globalThis.OffscreenCanvas = prevOffscreen;
  }
});
