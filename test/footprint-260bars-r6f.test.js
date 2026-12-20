import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill } from '../feeds/trade-backfill.mjs';
import { createTickRecorder } from '../feeds/tick-recorder.mjs';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';
import { createMarketFeed } from '../src/market-data.js';

function makeTempDir(prefix = 'footprint-260bars-r6f-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeClock(initialMs) {
  let current = initialMs;
  return {
    nowMs: () => current,
    sleepImpl: async (ms) => {
      current += ms;
    },
  };
}

function makeJsonResponse(data, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() {
      return data;
    },
  };
}

function makeBinaryResponse(bytes, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

function summarizeBar(bar) {
  let buyVol = 0;
  let sellVol = 0;
  for (const cell of bar.cells ?? []) {
    sellVol += cell.bidVol ?? 0;
    buyVol += cell.askVol ?? 0;
  }
  return {
    time: bar.time,
    buyVol,
    sellVol,
    totalVol: buyVol + sellVol,
  };
}

function assertWithinTolerance(actual, expected, label, maxRelErr = 0.001) {
  assert.ok(expected > 0, `${label}: expected kline volume must be > 0`);
  const relErr = Math.abs(actual - expected) / expected;
  assert.ok(
    relErr <= maxRelErr,
    `${label}: actual=${actual}, expected=${expected}, relErr=${(relErr * 100).toFixed(6)}% > ${(maxRelErr * 100).toFixed(2)}%`,
  );
}

test('FP-260BARS-R6F: 260 x 5m bars across UTC day boundary (.999500Z Spot), reverse 10m backfill + tickRecorder gap recovery, live WS seam, and 5m->15m upscaling (maxTicks: 120_000)', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const BAR_SEC = 300;
  const BAR_MS = BAR_SEC * 1000;
  const TOTAL_BARS = 260;
  const TRADES_PER_BAR = 90; // 260 * 90 = 23,400 ticks (> DEFAULT_MAX_TICKS 20,000, <= maxTicks 120_000)

  // 2026-11-24T19:00:00.000Z .. 2026-11-25T16:40:00.000Z (60 bars on Nov 24 + 200 bars on Nov 25 = 260 bars)
  const t0Ms = Date.parse('2026-11-24T19:00:00.000Z');
  const t0Sec = t0Ms / 1000;
  const day1Str = '2026-11-24';
  const day1EndSubMsUs = Date.parse('2026-11-24T23:59:59.999Z') * 1000 + 500; // .999500Z

  // Build ground-truth trades for all 260 bars
  const allTrades = [];
  const klineVol5m = new Array(TOTAL_BARS).fill(0);
  let nextTradeId = 1;

  for (let b = 0; b < TOTAL_BARS; b++) {
    const barStartMs = t0Ms + b * BAR_MS;
    const basePrice = 95000 + (b % 20) * 5;

    for (let k = 0; k < TRADES_PER_BAR; k++) {
      const id = nextTradeId++;
      let timeUs;
      if (b === 59 && k === TRADES_PER_BAR - 1) {
        // Spot microsecond trade at 2026-11-24T23:59:59.999500Z
        timeUs = day1EndSubMsUs;
      } else if (b === 258 && k === 0) {
        // Unseen live WS trade with tick.time < lastTime (backfill ends at +10s)
        timeUs = (barStartMs + 5_000) * 1000;
      } else if (b === 258 && k === 1) {
        // Seam trade at +10s (in both backfill and live WS -> must be deduplicated)
        timeUs = (barStartMs + 10_000) * 1000;
      } else {
        const offsetMs = 15_000 + Math.floor((k * 270_000) / TRADES_PER_BAR);
        timeUs = (barStartMs + offsetMs) * 1000;
      }

      const qty = Number((0.1 + ((b + k) % 7) * 0.05).toFixed(4));
      const price = basePrice + (k % 5);
      const isBuyerMaker = (b + k) % 2 === 1;
      const side = isBuyerMaker ? 'bid' : 'ask';

      allTrades.push({
        id,
        barIdx: b,
        timeUs,
        timeMs: Math.floor(timeUs / 1000),
        timeSec: timeUs / 1_000_000,
        price,
        qty,
        isBuyerMaker,
        side,
      });
      klineVol5m[b] = Number((klineVol5m[b] + qty).toFixed(8));
    }
  }

  // Partition trades:
  // - Day 1 (bars 0..59) -> Binance Vision daily zip (with microsecond timestamps)
  // - Day 2 bars 120..121 and 124..125 -> pre-recorded in tickRecorder (bars 122..123 left as 10m interior gap)
  // - Day 2 remaining up to bar 258 seam (+10s) -> REST aggTrades
  // - Live WS -> bar 258 unseen (< lastTime), bar 258 seam (duplicate), bar 258 rest, and all of bar 259
  const day1Trades = allTrades.filter(tr => tr.barIdx < 60);
  const recorderBars = new Set([120, 121, 124, 125]);
  const recorderTrades = allTrades.filter(tr => recorderBars.has(tr.barIdx));
  const bar258SeamMs = t0Ms + 258 * BAR_MS + 10_000;
  const restTrades = allTrades.filter(
    tr => tr.barIdx >= 60 && !recorderBars.has(tr.barIdx) && tr.timeMs <= bar258SeamMs && !(tr.barIdx === 258 && tr.timeMs === t0Ms + 258 * BAR_MS + 5_000),
  );
  const liveTrades = allTrades.filter(tr => tr.barIdx >= 258);

  // Build Spot Vision zip for 2026-11-24
  const visionCsv = day1Trades
    .map(tr => `${tr.id},${tr.price},${tr.qty},${tr.id},${tr.id},${tr.timeUs},${tr.isBuyerMaker},true`)
    .join('\n');
  const visionZip = zipSync({ [`BTCUSDT-aggTrades-${day1Str}.csv`]: strToU8(visionCsv) });

  // Pre-populate tickRecorder
  const recorder = createTickRecorder({ dataDirectory: dir, now: () => bar258SeamMs });
  t.after(() => recorder.close());
  for (const tr of recorderTrades) {
    recorder.recordTrade('spot', 'BTCUSDT', {
      t: tr.timeMs,
      px: tr.price,
      qty: tr.qty,
      side: tr.side === 'ask' ? 'buy' : 'sell',
      id: tr.id,
    });
  }

  const clock = makeFakeClock(Date.parse('2026-11-26T02:00:00.000Z'));
  const visionUrls = [];
  const restWindows = [];

  const bf = createTradeBackfill({
    dataDirectory: dir,
    tickRecorder: recorder,
    nowMs: clock.nowMs,
    sleepImpl: clock.sleepImpl,
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.hostname === 'data.binance.vision') {
        visionUrls.push(u.pathname);
        if (u.pathname.includes(day1Str)) {
          return makeBinaryResponse(visionZip);
        }
        return makeBinaryResponse(new Uint8Array(0), { status: 404 });
      }

      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      restWindows.push([startTime, endTime]);

      const rows = restTrades
        .filter(tr => tr.timeMs >= startTime && tr.timeMs <= endTime)
        .map(tr => ({
          a: tr.id,
          p: String(tr.price),
          q: String(tr.qty),
          T: tr.timeMs,
          m: tr.isBuyerMaker,
        }));
      return makeJsonResponse(rows);
    },
  });

  const proc = createFootprintProcessor({
    market: 'spot',
    interval: '5m',
    tickSize: 1,
    maxTicks: 120_000,
  });

  const streamedBatches = [];
  const bfResult = await bf.backfill({
    market: 'spot',
    symbol: 'BTCUSDT',
    from: t0Ms,
    to: bar258SeamMs,
    retainTicks: true,
    onTicks: (batch) => {
      streamedBatches.push(batch.length);
      proc.mergeHistoricalTicks(batch);
    },
  });

  assert.equal(bfResult.state, 'completed');
  assert.ok(visionUrls.some(p => p.includes(day1Str)), 'Day 1 must be fetched via Vision');
  assert.ok(streamedBatches.length > 0, 'onTicks must stream batches during backfill');

  // Verify sub-ms Spot trade at 23:59:59.999500Z survived UTC day boundary
  const subMsTick = bfResult.ticks.find(x => x.time === day1EndSubMsUs / 1_000_000);
  assert.ok(subMsTick, '23:59:59.999500Z Spot microsecond trade must not be dropped at UTC day boundary');

  // Verify reverse 10-minute REST chunks on Day 2
  assert.ok(restWindows.length >= 20, 'Day 2 should be fetched in multiple 10m REST chunks');
  for (const [s, e] of restWindows) {
    assert.ok(e - s < 10 * 60_000, `REST chunk [${s}, ${e}] must not exceed 10 minutes`);
  }
  // Within each contiguous uncovered segment, chunks are requested in reverse chronological order
  let reversePairs = 0;
  for (let i = 1; i < restWindows.length; i++) {
    if (restWindows[i][1] < restWindows[i - 1][0]) reversePairs += 1;
  }
  assert.ok(reversePairs > 0, 'REST chunks must proceed in reverse chronological order');

  // Verify tickRecorder interior gap recovery (bars 122..123 gap between bar 121 end and bar 124 start)
  const firstBar120Ms = Math.min(...recorderTrades.filter(tr => tr.barIdx === 120).map(tr => tr.timeMs));
  const lastBar121Ms = Math.max(...recorderTrades.filter(tr => tr.barIdx === 121).map(tr => tr.timeMs));
  const firstBar124Ms = Math.min(...recorderTrades.filter(tr => tr.barIdx === 124).map(tr => tr.timeMs));
  const lastBar125Ms = Math.max(...recorderTrades.filter(tr => tr.barIdx === 125).map(tr => tr.timeMs));
  const gapStart = lastBar121Ms + 1;
  const gapEnd = firstBar124Ms - 1;
  assert.ok(
    restWindows.some(([s, e]) => s >= gapStart && e === gapEnd),
    'REST must start reverse recovery at the interior gap end (firstBar124Ms - 1)',
  );
  assert.ok(
    restWindows.some(([s, e]) => s === gapStart && e <= gapEnd),
    'REST must finish reverse recovery at the interior gap start (lastBar121Ms + 1)',
  );
  assert.equal(
    restWindows.some(([s, e]) => s <= lastBar121Ms && e >= firstBar120Ms),
    false,
    'REST must not re-fetch bars 120..121 already covered by tickRecorder',
  );
  assert.equal(
    restWindows.some(([s, e]) => s <= lastBar125Ms && e >= firstBar124Ms),
    false,
    'REST must not re-fetch bars 124..125 already covered by tickRecorder',
  );

  // Confirm seam cursor before live WS merge
  assert.equal(proc.getLastTime(), bar258SeamMs / 1000);

  // Feed live WS trades across the seam (includes tick.time < lastTime, duplicate seam trade, and bar 259)
  proc.processLiveTrades(
    liveTrades.map(tr => ({
      time: tr.timeSec,
      id: tr.id,
      price: tr.price,
      qty: tr.qty,
      side: tr.side,
    })),
  );

  // Verify maxTicks: 120_000 retained all 23,400 ticks without truncation
  assert.equal(proc.getTicks().length, allTrades.length);

  // Verify all 260 x 5m bars have footprint data and (buyVol + sellVol) matches kline volume within 0.1%
  const bars5m = proc.getFootprints();
  assert.equal(bars5m.length, TOTAL_BARS, 'must produce all 260 x 5m footprint bars');

  for (let b = 0; b < TOTAL_BARS; b++) {
    const bar = bars5m[b];
    assert.equal(bar.time, t0Sec + b * BAR_SEC, `bar[${b}].time mismatch`);
    assert.ok(Array.isArray(bar.cells) && bar.cells.length > 0, `bar[${b}] must have footprint cells`);
    const { totalVol } = summarizeBar(bar);
    assertWithinTolerance(totalVol, klineVol5m[b], `5m bar[${b}]`);
  }

  // Verify 5m -> 15m upscaling with maxTicks: 120_000
  const reagg15m = proc.reaggregate('15m');
  const bars15m = Array.isArray(reagg15m) ? reagg15m : reagg15m.footprints;
  const expected15mCount = Math.ceil(TOTAL_BARS / 3); // 87 bars (86 x 3 + 1 x 2)
  assert.equal(bars15m.length, expected15mCount, '5m -> 15m upscaling must produce 87 bars');

  let total15mVol = 0;
  for (let g = 0; g < bars15m.length; g++) {
    const bar15 = bars15m[g];
    assert.equal(bar15.time, t0Sec + g * 900, `15m bar[${g}].time mismatch`);
    assert.ok(Array.isArray(bar15.cells) && bar15.cells.length > 0, `15m bar[${g}] must have footprint cells`);
    const expectedGroupVol = klineVol5m
      .slice(g * 3, Math.min(TOTAL_BARS, (g + 1) * 3))
      .reduce((acc, v) => acc + v, 0);
    const { totalVol } = summarizeBar(bar15);
    total15mVol += totalVol;
    assertWithinTolerance(totalVol, expectedGroupVol, `15m bar[${g}]`);
  }

  const totalKlineVol = klineVol5m.reduce((acc, v) => acc + v, 0);
  assertWithinTolerance(total15mVol, totalKlineVol, 'total 15m upscaled volume vs 260 x 5m kline volume');
});

test('FP-260BARS-R6F: createMarketFeed.requestBackfill uses Math.ceil(Date.now() / 1000) for open-bar WS seam', async (t) => {
  const realNow = Date.now;
  const fractionalNowMs = Date.parse('2026-11-25T16:40:00.250Z');
  Date.now = () => fractionalNowMs;
  t.after(() => { Date.now = realNow; });

  const calls = [];
  const client = {
    async fetchPublicPrices() { return []; },
    async fetchPublicPrints() { return []; },
    async fetchDepth() { return { bids: [], asks: [] }; },
    subscribePrices() { return () => {}; },
    subscribeTrades() { return () => {}; },
    subscribeDepth() { return () => {}; },
    subscribeFootprint() { return () => {}; },
    async backfillFootprint(params) {
      calls.push(params);
      return { state: 'completed', progress: 1 };
    },
    cancelBackfill() {},
  };

  const feed = createMarketFeed({
    client,
    lookbackBars: 260,
    useEngineFootprint: true,
  });
  t.after(() => feed.stop());

  await feed.select({ exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' });
  assert.equal(calls.length, 1);

  const expectedCeilTo = Math.ceil(fractionalNowMs / 1000);
  assert.equal(calls[0].to, expectedCeilTo, 'to must use Math.ceil(Date.now() / 1000)');
  assert.equal(calls[0].from, expectedCeilTo - 260 * 300, 'from must span 260 x 5m bars');
});
