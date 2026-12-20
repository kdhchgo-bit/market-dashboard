import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createMarketEngine } from '../market-service.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { LiquidityHeatmapPrimitive } from '../src/liquidity-heatmap.js';
import { computeLayout } from '../src/heatmap-pro/overlay.js';
import {
  FIELD_BIN_CSS_PX,
  FIELD_STOPS,
  buildFieldPalette,
  computeFieldScale,
  createXToTime,
  renderHeatmapField,
} from '../src/heatmap-field.js';

function makeTempDir(t, prefix = 'w08-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  return dir;
}

function makeColumn(observedMs, mid, bucket = 10, seq = 1) {
  const kb = Math.floor((mid - bucket * 5) / bucket);
  return {
    observed: observedMs,
    seq,
    kb,
    bucket,
    v: Float32Array.from({ length: 12 }, (_, i) => (i === 4 || i === 7 ? 25 : 2 + (i % 3))),
    mid,
  };
}

test('W08-1: setHistory with preserveLive and mergeHistory never clobber live columns, snapshot, bubbles, or CVD', () => {
  const hm = new LiquidityHeatmapPrimitive({ field: true });
  const now = Date.now();
  const liveSnap = { bids: [[90000, 12]], asks: [[90010, 14]], t: now };
  hm.pushColumn(makeColumn(now, 90005, 10, 2), 10);
  hm.setSnapshot(liveSnap);
  hm.pushBubbles([{ t: now, price: 90005, buyVol: 4, sellVol: 1 }]);
  hm.pushCvd([{ t: now, buyVol: 4, sellVol: 1, delta: 3, cvd: 3 }]);

  // Empty history response arriving after live data must not wipe live state when merged
  hm.mergeHistory([], undefined, { bubbles: [], cvd: [], snapshot: undefined });
  assert.equal(hm.getColumnCount(), 1, 'live column must survive empty history merge');
  assert.ok(hm._snapshot != null, 'live COB snapshot must survive undefined snapshot in mergeHistory');
  assert.equal(hm._bubbles.length, 1, 'live bubble must survive empty history merge');
  assert.equal(hm._serverCvd.length, 1, 'live server CVD must survive empty history merge');

  // Earlier history arriving after live data merges cleanly without desynchronizing _bubbleIndexMap
  hm.mergeHistory(
    [makeColumn(now - 60_000, 89950, 10, 1)],
    10,
    {
      bubbles: [{ t: now - 60_000, price: 89950, buyVol: 2, sellVol: 3 }],
      cvd: [{ t: now - 60_000, buyVol: 2, sellVol: 3, delta: -1, cvd: -1 }],
      snapshot: null,
    },
  );
  assert.equal(hm.getColumnCount(), 2, 'earlier history and live column should both be present');
  assert.equal(hm._columns[0].observed, now - 60_000);
  assert.equal(hm._columns[1].observed, now);
  assert.ok(hm._snapshot != null, 'null snapshot in mergeHistory must not wipe existing live snapshot');
  assert.equal(hm._bubbles.length, 2, 'merged bubbles should retain both entries');
  assert.equal(hm._bubbleIndexMap.size, hm._bubbles.length, '_bubbleIndexMap must stay synchronized with _bubbles');
  assert.equal(hm._serverCvd.length, 2, 'merged server CVD should retain both entries');
});

test('W08-2: server restart reloads persisted disk history per symbol/market without cross-symbol mixing', async t => {
  const dir = makeTempDir(t, 'w08-restart-');
  const now = Date.now();

  const rec = createTickRecorder({ dataDirectory: dir, keepDays: 7, storageLayout: 'hourly' });
  for (let i = 10; i >= 1; i -= 1) {
    const t = now - i * 60_000;
    // Leave an uncollected gap at i === 5 and i === 6 for BTCUSDT
    if (i !== 5 && i !== 6) {
      rec.recordDepth('crypto', 'BTCUSDT', {
        kind: 'snapshot',
        t,
        bids: [[90000 - i * 10, 15], [89950 - i * 10, 20]],
        asks: [[90010 - i * 10, 14], [90060 - i * 10, 19]],
      });
      rec.recordTrade('crypto', 'BTCUSDT', { t, px: 90005 - i * 10, qty: 2, side: i % 2 ? 'buy' : 'sell' });
    }
    rec.recordDepth('crypto', 'ETHUSDT', {
      kind: 'snapshot',
      t,
      bids: [[3000 - i, 40], [2995 - i, 55]],
      asks: [[3001 - i, 38], [3006 - i, 48]],
    });
    rec.recordDepth('spot', 'BTCUSDT', {
      kind: 'snapshot',
      t,
      bids: [[88000 - i * 10, 9], [87950 - i * 10, 11]],
      asks: [[88010 - i * 10, 8], [88060 - i * 10, 12]],
    });
  }
  rec.close();

  // Engine #1 reads history and closes (simulating server shutdown)
  const eng1 = createMarketEngine({ dataDirectory: dir, enableWatchlistDepthRecorder: false });
  const beforeRestart = await eng1.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: now - 20 * 60_000,
    to: now,
  });
  await eng1.close();

  assert.equal(beforeRestart.market, 'crypto');
  assert.equal(beforeRestart.symbol, 'BTCUSDT');
  assert.equal(beforeRestart.columns.length, 8, 'uncollected 2-minute gap must not be fabricated');

  // Engine #2 starts fresh on the SAME dataDirectory (simulating server restart)
  const eng2 = createMarketEngine({ dataDirectory: dir, enableWatchlistDepthRecorder: false });
  t.after(() => eng2.close());

  const btcAfter = await eng2.call('heatmap.history', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: now - 20 * 60_000,
    to: now,
  });
  const ethAfter = await eng2.call('heatmap.history', {
    market: 'crypto',
    symbol: 'ETHUSDT',
    from: now - 20 * 60_000,
    to: now,
  });
  const spotBtcAfter = await eng2.call('heatmap.history', {
    market: 'spot',
    symbol: 'BTCUSDT',
    from: now - 20 * 60_000,
    to: now,
  });

  assert.equal(btcAfter.market, 'crypto');
  assert.equal(btcAfter.symbol, 'BTCUSDT');
  assert.equal(btcAfter.columns.length, beforeRestart.columns.length, 'BTC history must survive server restart');
  assert.ok(btcAfter.columns.every(c => c.mid >= 89000 && c.mid <= 91000), 'BTC history must contain only BTC prices');

  assert.equal(ethAfter.market, 'crypto');
  assert.equal(ethAfter.symbol, 'ETHUSDT');
  assert.equal(ethAfter.columns.length, 10, 'ETH history must survive server restart');
  assert.ok(ethAfter.columns.every(c => c.mid >= 2900 && c.mid <= 3100), 'ETH history must contain only ETH prices');

  assert.equal(spotBtcAfter.market, 'spot');
  assert.equal(spotBtcAfter.symbol, 'BTCUSDT');
  assert.equal(spotBtcAfter.columns.length, 10, 'spot BTC history must stay isolated from futures BTC');
  assert.ok(spotBtcAfter.columns.every(c => c.mid >= 87000 && c.mid <= 88500), 'spot BTC must not mix with crypto BTC');
});

test('W08-3: uncollected past stretches stay empty when showCurrentBook is disabled (no fabricated history)', () => {
  const baseSec = 1796432400;
  const bars = Array.from({ length: 40 }, (_, i) => ({
    time: baseSec + i * 60,
    open: 110,
    high: 112,
    low: 108,
    close: 110,
  }));
  const timeScale = { barSpacing: 10, indexToX: i => i * 10 + 5, visibleRange: () => ({ from: 0, to: 39 }) };
  // Only collected minutes 25..39; minutes 0..24 have no recorded depth
  const cols = Array.from({ length: 15 }, (_, i) => ({
    observed: (baseSec + (25 + i) * 60) * 1000,
    seq: i,
    kb: 100,
    bucket: 1,
    v: Float32Array.from({ length: 20 }, (_, j) => (j === 10 ? 400 : 5)),
    mid: 110,
  }));
  const W = 200;
  const H = 80;
  const imageData = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4) };
  const stats = renderHeatmapField(imageData, {
    columns: cols,
    bucket: 1,
    xToTime: createXToTime(bars, timeScale, 10, 60, 0),
    priceToY: p => H - (p - 100) * 4,
    priceMin: 100,
    priceMax: 120,
    binCssPx: FIELD_BIN_CSS_PX,
    scale: computeFieldScale(cols, { bucket: 1 }),
    palette: buildFieldPalette(FIELD_STOPS, 1),
    currentPalette: buildFieldPalette(FIELD_STOPS, 0.4),
    mapping: { gain: 1, gamma: 0.85, lowT: 0, highT: 1 },
    lastBarStartMs: bars.at(-1).time * 1000,
    showCurrentBook: false,
  });
  const pixels = new Uint32Array(imageData.data.buffer);
  assert.equal(stats.currentBins, 0, 'must not fabricate current-book bins when showCurrentBook is false');
  // Bin 20 corresponds to minute ~4 (well before collection started at minute 25)
  for (let y = 0; y < H; y++) {
    assert.equal(pixels[y * W + 20], 0, 'uncollected past pixel must remain empty');
  }
});

test('W08-4: Volume/CVD subpanel and right-side orderbook ladder never overlap horizontally or vertically', () => {
  const prevOffscreen = globalThis.OffscreenCanvas;
  const baseSec = 1796432400;
  const bars = Array.from({ length: 30 }, (_, i) => ({
    time: baseSec + i * 60,
    open: 100,
    high: 105,
    low: 95,
    close: 100,
  }));

  for (const [plotW, plotH, bottomReserve] of [[1280, 700, 68], [800, 500, 68], [460, 320, 48]]) {
    let subClip = null;
    globalThis.OffscreenCanvas = class {
      constructor(w, h) { this.width = w; this.height = h; }
      getContext() {
        return {
          setTransform() {}, clearRect() {}, save() {}, restore() {},
          beginPath() {}, clip() {}, fillRect() {}, moveTo() {}, lineTo() {},
          stroke() {}, fillText() {}, arc() {}, fill() {},
          rect(x, y, w, h) { subClip = { x, y, w, h }; },
        };
      }
    };
    try {
      const hm = new LiquidityHeatmapPrimitive({
        field: true,
        getBottomReservePx: () => bottomReserve,
        settings: {
          showHeatmap: false,
          showBubbles: false,
          showLadder: true,
          showSubpanel: true,
          showVolume: true,
          showCvd: true,
        },
      });
      hm.setSnapshot({ bids: [[99, 10], [98, 20]], asks: [[101, 12], [102, 22]] });
      hm.pushBubbles([
        { t: baseSec * 1000, price: 100, buyVol: 6, sellVol: 2 },
        { t: (baseSec + 60) * 1000, price: 101, buyVol: 9, sellVol: 4 },
      ]);
      const clipRects = [];
      let subDrawY = null;
      const ctx = {
        save() {}, restore() {}, beginPath() {}, clip() {}, fillRect() {},
        moveTo() {}, lineTo() {}, stroke() {}, strokeText() {}, fillText() {},
        measureText: () => ({ width: 32 }),
        rect(x, y, w, h) { clipRects.push({ x, y, w, h }); },
        drawImage(_src, _x, y) { subDrawY = y; },
      };
      hm.draw(ctx, {
        bars: () => bars,
        timeScale: { barSpacing: 10, indexToX: i => i * 10 + 5, visibleRange: () => ({ from: 0, to: 29 }) },
        priceScale: { priceToY: p => plotH / 2 - (p - 100) * 10, yToPrice: y => 100 + (plotH / 2 - y) / 10 },
        plotWidth: plotW,
        plotHeight: plotH,
        dpr: 1,
      });

      const ladderClip = clipRects.find(r => r.x > 0);
      assert.ok(ladderClip, `expected ladder clip rect for ${plotW}x${plotH}`);
      assert.ok(subClip, `expected subpanel clip rect for ${plotW}x${plotH}`);
      assert.ok(
        subClip.x + subClip.w <= ladderClip.x,
        `[${plotW}x${plotH}] subpanel right (${subClip.x + subClip.w}) must not exceed ladder left (${ladderClip.x})`,
      );
      assert.ok(
        ladderClip.y + ladderClip.h <= subDrawY,
        `[${plotW}x${plotH}] ladder bottom (${ladderClip.y + ladderClip.h}) must stay above subpanel top (${subDrawY})`,
      );
    } finally {
      globalThis.OffscreenCanvas = prevOffscreen;
    }
  }
});

test('W08-5: heatmap-pro computeLayout keeps subpanelRect, gaugeRect, and rightPaneRect non-overlapping at compact heights', () => {
  for (const [w, h] of [[1280, 600], [900, 360], [640, 200], [500, 160]]) {
    const layout = computeLayout(w, h, { showLadder: true, showSvp: true, showSubpanel: true, showCvd: true });
    assert.ok(
      layout.subpanelRect.x + layout.subpanelRect.width <= layout.rightPaneRect.x,
      `[${w}x${h}] subpanel must not overlap rightPane horizontally`,
    );
    assert.ok(
      layout.rightPaneRect.y + layout.rightPaneRect.height <= layout.subpanelRect.y,
      `[${w}x${h}] rightPane bottom (${layout.rightPaneRect.height}) must not cross subpanel top (${layout.subpanelRect.y})`,
    );
    assert.ok(
      layout.subpanelRect.y + layout.subpanelRect.height <= h,
      `[${w}x${h}] subpanel bottom (${layout.subpanelRect.y + layout.subpanelRect.height}) must stay within canvas height (${h})`,
    );
  }
});

test('W08-6: chart-workspace heatmap guards reject mismatched market/symbol events and preserve CVD', () => {
  const wsSource = fs.readFileSync('src/chart-workspace.js', 'utf8');
  assert.ok(wsSource.includes('isStillTarget'), 'chart-workspace must guard async heatmap responses and events with isStillTarget');
  assert.ok(wsSource.includes('payload.market !== market'), 'chart-workspace must reject cross-market heatmap payloads');
  assert.ok(wsSource.includes('payload.symbol !== symbol'), 'chart-workspace must reject cross-symbol heatmap payloads');
  assert.ok(wsSource.includes('pushCvd'), 'chart-workspace must forward live CVD deltas to heatmapController');
  assert.ok(wsSource.includes('heatmapHistoryFrom'), 'chart-workspace must expand heatmap history when timeframe widens');

  const depthSource = fs.readFileSync('src/depth.js', 'utf8');
  assert.ok(depthSource.includes('ev.market !== context.market'), 'depth.js must reject cross-market heatmap events');
  assert.ok(depthSource.includes('ev.symbol !== context.symbol'), 'depth.js must reject cross-symbol heatmap events');
});
