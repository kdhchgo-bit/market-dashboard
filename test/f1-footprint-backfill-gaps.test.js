import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';
import { createMarketFeed } from '../src/market-data.js';
import { createMarketEngine } from '../market-service.mjs';
import { createFootprintMissingOverlay, resolveMissingBarStatusLabel } from '../src/footprint-missing-overlay.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempDir(prefix = 'f1-backfill-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTempRanks(dir) {
  const file = path.join(dir, 'ranks.json');
  fs.writeFileSync(file, JSON.stringify({
    fetchedAt: '2026-12-04T00:00:00.000Z',
    kr: [],
    us: [],
    crypto: [
      { rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'crypto', instrument: 'BTCUSDT' },
    ],
  }));
  return file;
}

function makeZipResponse(csvText, fileName) {
  const zipped = zipSync({ [fileName]: strToU8(csvText) });
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    async arrayBuffer() {
      return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
    },
  };
}

function createMockWebSocketClass() {
  return class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
    }
    send() {}
    close() {
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  };
}

test('F1-1: Visible today-UTC range fills newest-first via 2-min REST windows BEFORE older-day Vision ZIP', async t => {
  const dir = makeTempDir('f1-visible-first-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T12:00:00.000Z');
  const fromMs = Date.parse('2026-12-03T20:00:00.000Z');
  const toMs = Date.parse('2026-12-04T12:00:00.000Z');
  const visibleFrom = Date.parse('2026-12-04T11:54:00.000Z');
  const visibleTo = Date.parse('2026-12-04T12:00:00.000Z');

  const yCsv = [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `101,50000,1.0,101,101,${Date.parse('2026-12-03T22:00:00.000Z')},false`,
  ].join('\n');

  const requestOrder = [];
  let tradeId = 1000;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    enableMonthlyVision: false,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('2026-12-03.zip')) {
        requestOrder.push({ type: 'vision', date: '2026-12-03' });
        return makeZipResponse(yCsv, 'BTCUSDT-aggTrades-2026-12-03.csv');
      }
      const u = new URL(href);
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      requestOrder.push({ type: 'rest', startTime, endTime });
      tradeId += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: tradeId, p: '50800', q: '0.5', T: Math.min(endTime, startTime + 1000), m: false }];
        },
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    visibleFrom,
    visibleTo,
    retainTicks: false,
  });

  assert.equal(res.state, 'completed');
  assert.ok(requestOrder.length >= 4, 'Must execute visible REST windows + Vision');
  assert.equal(requestOrder[0].type, 'rest', 'First network request must be REST for visible today range');
  assert.equal(requestOrder[0].endTime, visibleTo, 'First REST window must end right at visibleTo (touching live)');
  assert.ok(
    requestOrder[0].endTime - requestOrder[0].startTime <= 2 * 60_000,
    `Priority visible REST window must be <= 2 minutes (got ${requestOrder[0].endTime - requestOrder[0].startTime}ms)`,
  );

  const visionIdx = requestOrder.findIndex(r => r.type === 'vision');
  assert.ok(visionIdx > 0, 'Vision must still run for yesterday');
  const restBeforeVision = requestOrder.slice(0, visionIdx).filter(r => r.type === 'rest');
  const earliestCoveredBeforeVision = Math.min(...restBeforeVision.map(r => r.startTime));
  assert.ok(
    earliestCoveredBeforeVision <= visibleFrom,
    'Entire visible today range must be covered BEFORE Vision starts',
  );
});

test('F1-2: Zero gap between live bar (01:35) and historical backfill when rate-limited mid-backfill', async t => {
  const dir = makeTempDir('f1-no-live-gap-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T01:35:00.000Z');
  const fromMs = Date.parse('2026-12-04T01:20:00.000Z');
  const toMs = Date.parse('2026-12-04T01:35:00.000Z');
  const visibleFrom = Date.parse('2026-12-04T01:25:00.000Z');
  const visibleTo = toMs;

  const controller = new AbortController();
  const filledMinutes = new Set();
  let calls = 0;

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    fetchImpl: async url => {
      calls += 1;
      const u = new URL(String(url));
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      const rows = [];
      let id = calls * 100;
      for (let tMs = Math.floor(startTime / 60_000) * 60_000; tMs < endTime; tMs += 60_000) {
        const tickMs = tMs + 5000;
        if (tickMs >= startTime && tickMs <= endTime) {
          rows.push({ a: id++, p: '50800', q: '1', T: tickMs, m: false });
        }
      }
      if (calls >= 2) {
        // Simulate stopping after 2 quick requests (4 minutes filled)
        queueMicrotask(() => controller.abort());
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return rows;
        },
      };
    },
  });

  await assert.rejects(
    bf.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: fromMs,
      to: toMs,
      visibleFrom,
      visibleTo,
      signal: controller.signal,
      retainTicks: false,
      onTicks: batch => {
        for (const tk of batch) {
          filledMinutes.add(Math.floor(tk.time / 60) * 60);
        }
      },
    }),
    err => err?.name === 'AbortError' || err?.code === 'ABORTED',
  );

  const min0133 = Date.parse('2026-12-04T01:33:00.000Z') / 1000;
  const min0134 = Date.parse('2026-12-04T01:34:00.000Z') / 1000;
  assert.ok(filledMinutes.has(min0134), '01:34 (adjacent to live 01:35) must be filled first');
  assert.ok(filledMinutes.has(min0133), '01:33 (adjacent to 01:34) must be filled with zero gap');
});

test('F1-3: Per-page incremental chunk caching avoids re-requesting already fetched pages after abort', async t => {
  const dir = makeTempDir('f1-page-cache-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T02:10:00.000Z');
  const fromMs = Date.parse('2026-12-04T02:00:00.000Z');
  const toMs = Date.parse('2026-12-04T02:09:59.999Z');

  const abortCtrl = new AbortController();
  let run1Calls = 0;

  const bf1 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async url => {
      run1Calls += 1;
      if (run1Calls === 1) {
        // Full 1000-tick page spanning 02:00:00 .. 02:04:59.500
        const rows = [];
        for (let i = 0; i < 1000; i++) {
          rows.push({
            a: 1 + i,
            p: '50800',
            q: '0.1',
            T: fromMs + i * 300, // 0 .. 299,700ms (~5 min)
            m: i % 2 === 0,
          });
        }
        return { ok: true, status: 200, headers: new Headers(), async json() { return rows; } };
      }
      // Abort on page 2 before window finishes!
      abortCtrl.abort();
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    },
  });

  await assert.rejects(
    bf1.backfill({
      market: 'crypto',
      symbol: 'BTCUSDT',
      from: fromMs,
      to: toMs,
      signal: abortCtrl.signal,
      retainTicks: false,
    }),
    err => err?.name === 'AbortError' || err?.code === 'ABORTED',
  );

  // Run 2: resume same range and confirm page 1's [02:00:00 .. 02:04:59.699] is NOT re-requested
  const run2Ranges = [];
  const bf2 = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async url => {
      const u = new URL(String(url));
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      run2Ranges.push({ startTime, endTime });
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: 2001, p: '50810', q: '0.5', T: startTime + 1000, m: false }];
        },
      };
    },
  });

  const res2 = await bf2.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    retainTicks: false,
  });

  assert.equal(res2.state, 'completed');
  assert.ok(run2Ranges.length >= 1, 'Remaining uncovered tail must be fetched');
  for (const r of run2Ranges) {
    assert.ok(
      r.startTime >= fromMs + 299_000,
      `Resume must NOT re-request already persisted page 1 range (got startTime=${r.startTime}, fromMs=${fromMs})`,
    );
  }
});

test('F1-4: Missing-candle overlay draws dimmed OHLC candles and honest Korean status labels without fabricating trades', () => {
  const loadingStatus = resolveMissingBarStatusLabel({
    state: 'running',
    progress: 0.42,
    etaMs: 75_000,
    barsWithData: 110,
    expectedBars: 260,
  }, 15);
  assert.equal(loadingStatus.kind, 'loading');
  assert.match(loadingStatus.detailLabel, /불러오는 중/);
  assert.match(loadingStatus.detailLabel, /42%/);
  assert.match(loadingStatus.detailLabel, /1분 15초/);

  const waitingStatus = resolveMissingBarStatusLabel({
    state: 'running',
    phase: 'rate_limit',
    rateLimited: true,
    retryAfterMs: 12_000,
    progress: 0.25,
    barsWithData: 65,
    expectedBars: 260,
  }, 10);
  assert.equal(waitingStatus.kind, 'waiting');
  assert.match(waitingStatus.detailLabel, /대기 12초/);

  const noDataStatus = resolveMissingBarStatusLabel({
    state: 'completed',
    progress: 1,
    barsWithData: 250,
    expectedBars: 260,
  }, 10);
  assert.equal(noDataStatus.kind, 'no-data');
  assert.match(noDataStatus.detailLabel, /데이터 없음/);

  // Verify canvas draw invokes dimmed fillRect/strokeRect and fillText for status pill
  const overlay = createFootprintMissingOverlay();
  const ops = [];
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    arcTo() {},
    arc() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    measureText(text) { return { width: text.length * 7 }; },
    fillRect(x, y, w, h) { ops.push({ op: 'fillRect', alpha: this.globalAlpha, w, h }); },
    strokeRect() { ops.push({ op: 'strokeRect', alpha: this.globalAlpha }); },
    fillText(text) { ops.push({ op: 'fillText', text }); },
  };
  const rc = {
    dpr: 1,
    plotWidth: 800,
    plotHeight: 500,
    theme: { upColor: '#26a69a', downColor: '#ef5350' },
    timeScale: {
      barSpacing: 40,
      visibleRange: () => ({ from: 0, to: 10 }),
      indexToX: idx => 100 + idx * 40,
    },
    dataLayer: { timeToIndex: t => (t === 1000 ? 1 : t === 1060 ? 2 : undefined) },
    priceScale: { priceToY: p => 400 - (p - 50000) },
  };
  overlay.setState({
    missingCandles: [
      { time: 1000, open: 50100, high: 50150, low: 50080, close: 50120 },
      { time: 1060, open: 50120, high: 50140, low: 50050, close: 50070 },
    ],
    backfill: { state: 'running', rateLimited: true, retryAfterMs: 8000, progress: 0.3, barsWithData: 78, expectedBars: 260 },
    footerHeight: 110,
  });
  overlay.draw(ctx, rc);

  const dimmedBodies = ops.filter(o => o.op === 'fillRect' && o.alpha > 0 && o.alpha < 0.5);
  assert.equal(dimmedBodies.length, 2, 'Must draw dimmed candle bodies for both missing bars');
  const pillTexts = ops.filter(o => o.op === 'fillText').map(o => o.text);
  assert.ok(pillTexts.some(txt => txt.includes('대기 8초')), `Expected waiting pill text, got: ${pillTexts.join(', ')}`);
});

test('F1-5 & F1-6: Footprint OFF suppresses backfill, turning OFF cancels immediately, and engine cancel broadcasts cancelled', async t => {
  let footprintActive = false;
  const backfillCalls = [];
  const cancelCalls = [];
  let capturedSignal = null;

  const mockClient = {
    async backfillFootprint(params, { signal }) {
      backfillCalls.push(params);
      capturedSignal = signal;
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
      });
    },
    async cancelBackfill(params) {
      cancelCalls.push(params);
      return { cancelled: true };
    },
  };

  const feed = createMarketFeed({
    client: mockClient,
    useEngineFootprint: true,
    shouldBackfill: () => footprintActive,
  });

  // 1. Footprint OFF -> select() must NOT call backfillFootprint
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  await sleep(10);
  assert.equal(backfillCalls.length, 0, 'Backfill must not start when footprint is OFF');

  // 2. Footprint ON -> requestBackfill starts, then cancelBackfill aborts & calls client.cancelBackfill
  footprintActive = true;
  const p = feed.requestBackfill({ from: 1700000000, to: 1700003600 });
  p.catch(() => {});
  await sleep(10);
  assert.equal(backfillCalls.length, 1, 'Backfill must start once when footprint is ON');
  assert.equal(capturedSignal.aborted, false);

  feed.cancelBackfill();
  assert.equal(capturedSignal.aborted, true, 'In-flight signal must abort immediately on cancelBackfill');
  assert.equal(cancelCalls.length, 1, 'client.cancelBackfill must be called');
  assert.deepEqual(cancelCalls[0], { market: 'crypto', symbol: 'BTCUSDT' });

  // 3. Engine-level backfill.cancel aborts active backfill cleanly
  const dir = makeTempDir('f1-engine-cancel-');
  const ranksFile = makeTempRanks(dir);
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('data.binance.vision')) return new Response('not found', { status: 404 });
    return new Promise((_, reject) => {
      opts?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    });
  };

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    WebSocket: createMockWebSocketClass(),
  });

  try {
    const now = Date.now();
    const bfPromise = engine.call('footprint.backfill', {
      market: 'crypto',
      symbol: 'BTCUSDT',
      interval: '1m',
      from: now - 30 * 60_000,
      to: now,
    });
    bfPromise.catch(() => {});
    await sleep(30);
    const cancelRes = await engine.call('backfill.cancel', { market: 'crypto', symbol: 'BTCUSDT' });
    assert.equal(cancelRes.cancelled, true);
    await assert.rejects(bfPromise, err => err?.name === 'AbortError' || err?.code === 'ABORTED');
  } finally {
    await engine.close();
    globalThis.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F1-7: 900/min REST weight ceiling holds across 14 visible bars + progress/ETA updates smoothly', async t => {
  const dir = makeTempDir('f1-rate-cap-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let fakeNow = Date.parse('2026-12-04T04:00:00.000Z');
  const startFakeNow = fakeNow;
  const fromMs = fakeNow - 20 * 60_000;
  const toMs = fakeNow;
  const visibleFrom = fakeNow - 14 * 60_000;
  const visibleTo = fakeNow;

  const weightTimestamps = [];
  const progressEvents = [];
  let visibleCompletedAtMs = null;
  const filledVisibleMinutes = new Set();

  const limiter = createRateLimiter({
    nowMs: () => fakeNow,
    sleepImpl: async ms => { fakeNow += ms; },
    maxWeightPerMinute: 900,
  });

  let nextId = 1;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    rateLimiter: limiter,
    nowMs: () => fakeNow,
    sleepImpl: async ms => { fakeNow += ms; },
    fetchImpl: async url => {
      // Simulate 50ms network latency and 20 weight per futures aggTrades call
      fakeNow += 50;
      weightTimestamps.push({ ts: fakeNow, weight: 20 });
      const u = new URL(String(url));
      const startTime = Number(u.searchParams.get('startTime'));
      const endTime = Number(u.searchParams.get('endTime'));
      // 2-min window => return ticks for both minutes
      const rows = [];
      for (let m = Math.floor(startTime / 60_000) * 60_000; m <= endTime; m += 60_000) {
        const tickMs = m + 5000;
        if (tickMs >= startTime && tickMs <= endTime) {
          rows.push({ a: nextId++, p: '50800', q: '1.2', T: tickMs, m: false });
        }
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() { return rows; },
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    visibleFrom,
    visibleTo,
    retainTicks: false,
    onTicks: batch => {
      for (const tk of batch) {
        const minSec = Math.floor(tk.time / 60) * 60;
        if (minSec * 1000 >= visibleFrom && minSec * 1000 < visibleTo) {
          filledVisibleMinutes.add(minSec);
          if (filledVisibleMinutes.size >= 14 && visibleCompletedAtMs === null) {
            visibleCompletedAtMs = fakeNow - startFakeNow;
          }
        }
      }
    },
    onProgress: status => {
      progressEvents.push(status);
    },
  });

  assert.equal(res.state, 'completed');
  assert.equal(res.weightLimitPerMin, 900);
  assert.ok(visibleCompletedAtMs !== null && visibleCompletedAtMs < 70_000, `14 visible bars must fill within 70s (got ${visibleCompletedAtMs}ms)`);
  assert.ok(progressEvents.some(e => e.state === 'running' && Number.isFinite(e.etaMs)), 'Running progress must emit etaMs');

  // Verify sliding 60-second weight ceiling <= 900
  for (let i = 0; i < weightTimestamps.length; i++) {
    const t0 = weightTimestamps[i].ts;
    let sum = 0;
    for (let j = i; j < weightTimestamps.length && weightTimestamps[j].ts - t0 < 60_000; j++) {
      sum += weightTimestamps[j].weight;
    }
    assert.ok(sum <= 900, `60s sliding REST weight exceeded 900: ${sum}`);
  }
});
