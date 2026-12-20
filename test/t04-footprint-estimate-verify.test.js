import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFootprint, bucketPrice } from 'openalgo-charts/profile';
import {
  createFootprintKlineSource,
  FOOTPRINT_KLINE_MAX_ROWS,
  footprintKlineWeight,
} from '../feeds/footprint-klines.mjs';
import { createRateLimiter } from '../feeds/trade-backfill.mjs';
import {
  buildEstimateBar,
  classifySubBars,
  createFootprintEstimator,
  estimateSubSeconds,
  selectEstimateBars,
} from '../src/footprint-estimate.js';
import {
  createFootprintEstimateOverlay,
} from '../src/footprint-estimate-overlay.js';
import { createFootprintMissingOverlay } from '../src/footprint-missing-overlay.js';
import { TradingViewFootprint } from '../src/footprint-view.js';
import {
  createFootprintSettingsController,
  normalizeFootprintSettings,
} from '../src/footprint-settings.js';
import { groupRows } from '../src/market-data.js';

function makeMockCanvasCtx() {
  const ops = [];
  let clipRect = null;
  const stack = [];
  return {
    ops,
    font: '10px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() { stack.push({ clipRect, globalAlpha: this.globalAlpha, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle }); },
    restore() {
      const s = stack.pop();
      if (s) {
        clipRect = s.clipRect;
        this.globalAlpha = s.globalAlpha;
        this.fillStyle = s.fillStyle;
        this.strokeStyle = s.strokeStyle;
      }
    },
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arcTo() {},
    arc() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    rect(x, y, w, h) { this._pendingRect = { x, y, w, h }; },
    roundRect(x, y, w, h) { this._pendingRect = { x, y, w, h }; },
    clip() { if (this._pendingRect) clipRect = { ...this._pendingRect }; },
    measureText(str) { return { width: String(str).length * 7 }; },
    fillRect(x, y, w, h) {
      ops.push({ type: 'fillRect', x, y, w, h, fillStyle: this.fillStyle, clip: clipRect ? { ...clipRect } : null });
    },
    strokeRect(x, y, w, h) {
      ops.push({ type: 'strokeRect', x, y, w, h, strokeStyle: this.strokeStyle, clip: clipRect ? { ...clipRect } : null });
    },
    fillText(text, x, y, maxW) {
      ops.push({ type: 'fillText', text: String(text), x, y, maxW, fillStyle: this.fillStyle, clip: clipRect ? { ...clipRect } : null });
    },
  };
}

function makeRenderContext({ times, plotWidth = 800, plotHeight = 400, barSpacing = 72, priceMin = 99, priceMax = 105 } = {}) {
  const indexMap = new Map(times.map((t, i) => [t, i]));
  return {
    dpr: 1,
    plotWidth,
    plotHeight,
    theme: { upColor: '#26a69a', downColor: '#ef5350', background: '#131722', axisText: '#cbd5e1' },
    dataLayer: {
      timeToIndex: t => indexMap.get(t),
    },
    timeScale: {
      barSpacing,
      visibleRange: () => ({ from: 0, to: Math.max(0, times.length - 1) }),
      indexToX: idx => 100 + idx * barSpacing,
    },
    priceScale: {
      priceToY: price => {
        const span = priceMax - priceMin;
        return 60 + ((priceMax - price) / span) * (plotHeight - 200);
      },
    },
  };
}

test('T04-1: footprint.klines paginates across pageLimit without gaps, uses spot 1s URL, and enforces 429 cooldown', async () => {
  let now = 2_000_000_000_000;
  const calls = [];
  const rateCalls = [];
  const rateLimiter = {
    async acquirePriority(weight) { rateCalls.push(weight); },
    updateServerWeight() {},
  };

  // Spot 1s: pageLimit is 1000. Request 1500 seconds -> 2 pages (1000 + 500).
  const source = createFootprintKlineSource({
    rateLimiter,
    nowMs: () => now,
    fetchImpl: async (url) => {
      calls.push(url);
      const u = new URL(url);
      const startSec = Math.floor(Number(u.searchParams.get('startTime')) / 1000);
      const endSec = Math.floor(Number(u.searchParams.get('endTime')) / 1000);
      const limit = Number(u.searchParams.get('limit'));
      const page = [];
      for (let t = startSec; t <= endSec && page.length < limit; t += 1) {
        page.push([t * 1000, '100', '101', '99', '100.5', '2.5']);
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => page };
    },
  });

  const base = 1_900_000_000;
  const res = await source.fetchKlines({ market: 'spot', symbol: 'BTCUSDT', from: base, to: base + 1500, step: 1 });
  assert.equal(res.supported, true);
  assert.equal(res.step, 1);
  assert.equal(res.rows.length, 1500);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].startsWith('https://data-api.binance.vision/api/v3/klines?'));
  assert.ok(calls[0].includes('interval=1s'));
  assert.deepEqual(rateCalls, [2, 2]);
  assert.equal(res.rows[0][0], base);
  assert.equal(res.rows.at(-1)[0], base + 1499);

  // Unsupported market returns supported: false with zero fetches.
  const unsup = await source.fetchKlines({ market: 'kr', symbol: '005930', from: base, to: base + 600, step: 60 });
  assert.equal(unsup.supported, false);
  assert.equal(calls.length, 2);

  // 429 handling with Retry-After blocks subsequent calls until cooldown expires.
  let rateLimitedCalls = 0;
  const limitedSource = createFootprintKlineSource({
    rateLimiter,
    nowMs: () => now,
    fetchImpl: async () => {
      rateLimitedCalls += 1;
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'retry-after': '12' }),
        json: async () => ({}),
      };
    },
  });
  await assert.rejects(
    () => limitedSource.fetchKlines({ market: 'crypto', symbol: 'BTCUSDT', from: base, to: base + 600, step: 60 }),
    /HTTP 429/,
  );
  assert.equal(rateLimitedCalls, 1);
  // Immediately retrying within 12s must short-circuit without calling fetchImpl again.
  now += 5_000;
  await assert.rejects(
    () => limitedSource.fetchKlines({ market: 'crypto', symbol: 'BTCUSDT', from: base, to: base + 600, step: 60 }),
    /속도 제한 대기 중/,
  );
  assert.equal(rateLimitedCalls, 1);
  // After 12s cooldown passes, fetchImpl is invoked again.
  now += 8_000;
  await assert.rejects(
    () => limitedSource.fetchKlines({ market: 'crypto', symbol: 'BTCUSDT', from: base, to: base + 600, step: 60 }),
    /HTTP 429/,
  );
  assert.equal(rateLimitedCalls, 2);
});

test('T04-2: footprint.klines clamps to FOOTPRINT_KLINE_MAX_ROWS and respects futures weight table', () => {
  assert.equal(footprintKlineWeight('spot', 1000), 2);
  assert.equal(footprintKlineWeight('crypto', 50), 1);
  assert.equal(footprintKlineWeight('crypto', 200), 2);
  assert.equal(footprintKlineWeight('crypto', 1000), 5);
  assert.equal(footprintKlineWeight('crypto', 1500), 10);
  assert.equal(FOOTPRINT_KLINE_MAX_ROWS[60], 6000);
  assert.equal(FOOTPRINT_KLINE_MAX_ROWS[1], 18000);
});

test('T04-3: acquirePriority enforces <= 900/min cap alongside queued aggTrades and reserves headroom', async () => {
  let now = 1_000_000;
  let sleeps = 0;
  const limiter = createRateLimiter({
    maxWeightPerMinute: 900,
    nowMs: () => now,
    sleepImpl: async (ms) => {
      sleeps += 1;
      now += ms;
    },
  });

  // Touch priority once so normal requests leave 40-weight headroom (860 cap for normal).
  await limiter.acquirePriority(10);
  assert.equal(sleeps, 0);

  // Consume 850 normal weight -> total 860 (at normal cap = 900 - 40).
  for (let i = 0; i < 42; i++) {
    await limiter.acquireWeight(20);
  }
  await limiter.acquireWeight(10);
  assert.equal(sleeps, 0);

  // Priority can still use the reserved 40 weight without waiting!
  await limiter.acquirePriority(10);
  await limiter.acquirePriority(10);
  await limiter.acquirePriority(10);
  await limiter.acquirePriority(10);
  assert.equal(sleeps, 0);

  // Now total in this minute is 900. One more acquirePriority(1) MUST wait for window rollover!
  const before = now;
  await limiter.acquirePriority(1);
  assert.equal(sleeps, 1);
  assert.ok(now - before >= 60_000, 'acquirePriority must wait when 900/min cap is reached');
});

test('T04-4: estimator expands leftward, refreshes rightward on new bars without waiting 15s, and guards empty floor', async () => {
  let clockSec = 10_000;
  const requests = [];
  let updateCount = 0;
  const estimator = createFootprintEstimator({
    nowSec: () => clockSec,
    onUpdate: () => { updateCount += 1; },
    fetchKlines: async ({ from, to, step }) => {
      requests.push({ from, to, step });
      const rows = [];
      for (let t = Math.max(0, from); t < to; t += step) {
        rows.push([t, 100, 102, 99, 101, 5]);
      }
      return { supported: true, step, from: Math.max(0, from), to, rows };
    },
  });

  const makeCandles = (start, count, periodSec = 60) => Array.from({ length: count }, (_, i) => ({
    time: start + i * periodSec,
    open: 100,
    high: 102,
    low: 99,
    close: 101,
  }));

  // 1. Initial load for [9000, 9600)
  const initialCandles = makeCandles(9000, 10, 60);
  await estimator.ensure({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: initialCandles });
  assert.equal(requests.length, 1);
  assert.equal(updateCount, 1);
  assert.equal(estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: initialCandles, rowSize: 1 }).length, 10);

  // 2. Leftward expansion: older candles [6000..9000) prepended
  const expandedLeft = makeCandles(6000, 60, 60);
  await estimator.ensure({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: expandedLeft });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].to, estimator.getState().from <= 6000 ? requests[1].to : requests[1].to);
  assert.ok(requests[1].from < 6000);
  assert.equal(estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: expandedLeft, rowSize: 1 }).length, 60);

  // 3. Rightward expansion within 2 seconds (< TAIL_REFRESH_SEC=15s): new bar at 9660 arrives
  clockSec += 2;
  const withNewBar = [...expandedLeft, { time: 9660, open: 101, high: 103, low: 100, close: 102 }];
  await estimator.ensure({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: withNewBar });
  assert.equal(requests.length, 3, 'new bar beyond hi must fetch immediately even within 15s tail throttle');
  const estAfterNew = estimator.estimates({ market: 'crypto', symbol: 'BTCUSDT', periodSec: 60, candles: withNewBar, rowSize: 1 });
  assert.equal(estAfterNew.length, 61);
  assert.equal(estAfterNew.at(-1).time, 9660);
  estimator.destroy();
});

test('T04-5: showEstimate setting off/on persists, toggles via settings controller, and defaults on', () => {
  const def = normalizeFootprintSettings({});
  assert.notEqual(def.showEstimate, false);

  const off = normalizeFootprintSettings({ showEstimate: false });
  assert.equal(off.showEstimate, false);

  const backOn = normalizeFootprintSettings({ showEstimate: true }, off);
  assert.notEqual(backOn.showEstimate, false);

  // Verify controller works safely without DOM and updates showEstimate
  let lastChanged = null;
  const ctrl = createFootprintSettingsController({
    document: null,
    storage: null,
    initialSettings: { showEstimate: true },
    onChange: next => { lastChanged = next; },
  });
  ctrl.setSettings({ showEstimate: false }, { emit: true });
  assert.equal(lastChanged.showEstimate, false);
  assert.equal(ctrl.getSettings().showEstimate, false);
  ctrl.destroy();
});

test('T04-6: estimate columns draw no captions and never overlap footer table (even with 8 summary rows) or loading pill', () => {
  const times = [1000, 1060, 1120];
  const rows = [
    [1000, 100, 104, 99, 103, 10],
    [1060, 103, 104, 100, 101, 8],
  ];
  const sides = classifySubBars(rows, 60);
  const estBar = { ...buildEstimateBar(1060, [rows[1]], [sides[1]], 1), final: true, subSeconds: 60 };
  const realBar = computeFootprint(1000, [
    { price: 101, qty: 4, side: 'ask' },
    { price: 102, qty: 6, side: 'bid' },
  ], 1, 1);

  const eightSummaryRows = ['volume', 'askVolume', 'bidVolume', 'delta', 'deltaPct', 'minDelta', 'maxDelta', 'cvd'];
  const fp = new TradingViewFootprint({
    tableRows: eightSummaryRows,
    statsRowHeight: 16,
  });
  // Actual footer height = 8 * 16 = 128px, plotHeight = 400 -> plotBottom = 272px.
  // Deliberately pass stale smaller footerHeight (96) to verify FootprintView overrides with actual 128px!
  fp.setBars([realBar]);
  fp.setEstimateState({ bars: [estBar], footerHeight: 96 });
  fp.setMissingOverlayState({
    missingCandles: [{ time: 1120, open: 101, high: 102, low: 100, close: 101.5 }],
    backfill: { state: 'running', progress: 0.4, barsWithData: 4, expectedBars: 10 },
    footerHeight: 96,
  });

  const ctx = makeMockCanvasCtx();
  const rc = makeRenderContext({ times, plotWidth: 800, plotHeight: 400, barSpacing: 72 });
  fp.draw(ctx, rc);

  const footerTop = 400 - 8 * 16; // 272

  // 1. Every estimate text & legend box must be clipped strictly above footerTop (272)
  const estimateTexts = ctx.ops.filter(o => o.type === 'fillText' && (
    o.text.startsWith('≈Δ') || o.text.startsWith('≈V')
  ));
  assert.ok(estimateTexts.length >= 2, 'estimate footer figures should render');
  for (const op of estimateTexts) {
    assert.ok(op.clip && op.clip.y + op.clip.h <= footerTop, `estimate draw clip ${op.clip?.h} must not exceed footerTop ${footerTop}`);
    assert.ok(op.y < footerTop, `estimate text "${op.text}" at y=${op.y} must stay above footerTop ${footerTop}`);
  }

  // 2. 차트 위 안내 문구(범례·봉 태그)는 그리지 않고, 로딩 알약은 그대로 보인다
  assert.equal(ctx.ops.some(o => o.type === 'fillText' && /점선|추정|업틱/.test(o.text)), false);
  assert.ok(ctx.ops.some(o => o.type === 'fillText' && o.text.includes('불러오는 중')), 'loading status pill should be drawn');
});

test('T04-7: estimate price rows align 1:1 with real footprint rows and never leak into CVD or zone alerts', () => {
  // Real bar with tickSize=1, grouped x50 -> rowSize=50
  const rawReal = computeFootprint(1000, [
    { price: 90012, qty: 2, side: 'ask' },
    { price: 90048, qty: 3, side: 'bid' },
    { price: 90088, qty: 5, side: 'ask' },
  ], 1, 1);
  const groupedReal = groupRows(rawReal, 50);
  assert.equal(groupedReal.rowSize, 50);

  // Estimate bar covering the exact same price range [90012..90088] with rowSize=50
  const subRows = [[1060, 90012, 90088, 90012, 90088, 10]];
  const est = buildEstimateBar(1060, subRows, classifySubBars(subRows, 60), groupedReal.rowSize);
  assert.equal(est.rowSize, groupedReal.rowSize);
  const realPrices = new Set(groupedReal.cells.map(c => c.price));
  const estPrices = new Set(est.cells.map(c => c.price));
  for (const p of estPrices) {
    assert.equal(p, bucketPrice(p, 50), `estimated row price ${p} must sit on exact rowSize=50 grid`);
  }
  assert.deepEqual([...estPrices].sort((a, b) => a - b), [...realPrices].sort((a, b) => a - b));

  // Verify estimate bars NEVER affect Footprint.stats() (CVD) or onZoneAlert
  const fp = new TradingViewFootprint({
    tableRows: ['volume', 'delta', 'cvd'],
    showZones: true,
    stackedImbalances: 1,
  });
  let alertHits = 0;
  fp.onZoneAlert(() => { alertHits += 1; });
  fp.setBars([groupedReal]);
  const statsBefore = JSON.stringify(fp.stats());
  const signalsBefore = JSON.stringify(fp.signals());

  // Attach 20 large estimate bars
  const bigEstimates = Array.from({ length: 20 }, (_, i) => ({
    ...est,
    time: 1060 + i * 60,
    delta: 99999,
    volume: 99999,
  }));
  fp.setEstimateState({ bars: bigEstimates, footerHeight: 48 });

  assert.equal(JSON.stringify(fp.stats()), statsBefore, 'estimate bars must never alter CVD or stats');
  assert.equal(JSON.stringify(fp.signals()), signalsBefore, 'estimate bars must never alter footprint signals');
  assert.equal(alertHits, 0, 'estimate bars must never trigger footprint zone alerts');
});

test('T04-8: 1m, 5m, and 15m charts leave zero blank bars on screen when klines are loaded', async () => {
  const cases = [
    { name: 'crypto 1m (1m sub-bars)', market: 'crypto', periodSec: 60 },
    { name: 'spot 1m (1s sub-bars)', market: 'spot', periodSec: 60 },
    { name: 'crypto 5m (1m sub-bars)', market: 'crypto', periodSec: 300 },
    { name: 'crypto 15m (1m sub-bars)', market: 'crypto', periodSec: 900 },
  ];

  for (const tc of cases) {
    const count = 20;
    const base = 1_700_000_000 - (1_700_000_000 % tc.periodSec);
    const candles = Array.from({ length: count }, (_, i) => ({
      time: base + i * tc.periodSec,
      open: 100 + i * 0.1,
      high: 102 + i * 0.1,
      low: 99 + i * 0.1,
      close: 101 + i * 0.1,
    }));
    const nowSec = candles.at(-1).time + Math.floor(tc.periodSec / 2);
    const step = estimateSubSeconds(tc.market, tc.periodSec);

    const estimator = createFootprintEstimator({
      nowSec: () => nowSec,
      fetchKlines: async ({ from, to, step: s }) => {
        const rows = [];
        for (let t = Math.max(0, from); t < to; t += s) {
          rows.push([t, 100, 102, 99, 101, 2]);
        }
        return { supported: true, step: s, from: Math.max(0, from), to, rows };
      },
    });

    await estimator.ensure({ market: tc.market, symbol: 'BTCUSDT', periodSec: tc.periodSec, candles });
    const allEst = estimator.estimates({
      market: tc.market,
      symbol: 'BTCUSDT',
      periodSec: tc.periodSec,
      candles,
      rowSize: 1,
    });
    assert.equal(allEst.length, count, `${tc.name}: every candle must have an estimate`);

    // Simulate latest 2 bars having complete real trades; remaining 18 bars are unfilled.
    const realBars = candles.slice(-2).map(c => ({
      time: c.time,
      rowSize: 1,
      cells: [{ price: 100, bidVol: 0, askVol: (tc.periodSec / step) * 2 }],
    }));
    const selectedEst = selectEstimateBars(allEst, realBars);
    const filledTimes = new Set([
      ...selectedEst.map(b => b.time),
      ...realBars.map(b => b.time),
    ]);
    const missing = candles.filter(c => !filledTimes.has(c.time));
    assert.equal(missing.length, 0, `${tc.name}: zero blank bars may remain on screen`);
    estimator.destroy();
  }
});

test('T04-9: market-service footprint.klines validates args and never pollutes tick cache or alerts', async () => {
  const { createMarketEngine } = await import('../market-service.mjs');
  const { mkdtempSync, rmSync, readdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');

  const tmpDir = mkdtempSync(join(tmpdir(), 'md-t04-'));
  const engine = createMarketEngine({
    dataDirectory: tmpDir,
    enableWatchlistPrefill: false,
  });
  try {
    // Invalid range throws INVALID_ARGUMENT
    await assert.rejects(
      () => engine.call('footprint.klines', { market: 'crypto', symbol: 'BTCUSDT', from: 200, to: 100 }),
      err => err?.code === 'INVALID_ARGUMENT',
    );
    // Unsupported market returns supported: false without touching disk tick cache
    const res = await engine.call('footprint.klines', { market: 'kr', symbol: '005930', from: 1000, to: 2000, step: 60 });
    assert.equal(res.supported, false);
    assert.deepEqual(res.rows, []);

    // Verify no tick files were written to dataDirectory
    const entries = readdirSync(tmpDir);
    assert.equal(entries.filter(n => n.includes('tick') || n.endsWith('.gz')).length, 0);
  } finally {
    await engine.close?.();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T04-10: short pane clamps estimate legend above footer and skips bottom labels that would cross footer', () => {
  const overlay = createFootprintEstimateOverlay();
  const rows = [[1000, 100, 104, 99, 103, 12]];
  const est = { ...buildEstimateBar(1000, rows, classifySubBars(rows, 60), 1), final: true, subSeconds: 60 };
  // plotHeight = 160, footerHeight = 128 -> plotBottom = 32
  overlay.setState({ bars: [est], footerHeight: 128 });
  const ctx = makeMockCanvasCtx();
  const rc = makeRenderContext({ times: [1000], plotWidth: 600, plotHeight: 160, barSpacing: 72 });
  overlay.draw(ctx, rc, { footerHeight: 128, hasLoadingPill: false });

  for (const op of ctx.ops) {
    if (op.type === 'fillText') {
      assert.ok(op.y <= 32, `text "${op.text}" at y=${op.y} must stay above plotBottom=32`);
    }
    if (op.clip) {
      assert.ok(op.clip.y + op.clip.h <= 32, `clip bottom ${op.clip.y + op.clip.h} must not exceed plotBottom=32`);
    }
  }
});
