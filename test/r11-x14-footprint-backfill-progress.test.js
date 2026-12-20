import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createChartWorkspace } from '../src/chart-workspace.js';

function makeTempDir(prefix = 'r11-x14-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

// 가짜 클록 + 가짜 aggTrades 응답으로 요청 수와 화면 봉이 채워지는 시간을 잰다.
function makeHarness({ tps = 40 } = {}) {
  const dir = makeTempDir('r11-x14-');
  const state = { clock: Date.UTC(2026, 11, 6, 12, 0, 0), calls: 0, log: [], maxPerMin: 0, vision: 0 };
  const nowMs = () => state.clock;
  const sleepImpl = async ms => { state.clock += ms; };
  const rateLimiter = createRateLimiter({ nowMs, sleepImpl, maxWeightPerMinute: 900 });
  const step = 1000 / tps;
  const fetchImpl = async url => {
    const u = new URL(String(url));
    if (u.hostname.includes('binance.vision')) { state.vision++; return new Response('nf', { status: 404 }); }
    state.calls++;
    state.log.push(state.clock);
    state.maxPerMin = Math.max(state.maxPerMin, state.log.filter(t => state.clock - t < 60_000).length);
    const p = u.searchParams;
    const limit = Number(p.get('limit') || 500);
    let startId;
    let endT = Infinity;
    if (p.get('fromId')) startId = Number(p.get('fromId'));
    else { startId = Math.ceil(Number(p.get('startTime')) / step); endT = Number(p.get('endTime')); }
    const rows = [];
    for (let id = startId; rows.length < limit; id++) {
      const T = Math.floor(id * step);
      if (T > endT || T > state.clock) break;
      rows.push({ a: id, p: String(100 + (id % 7)), q: '1', T, m: id % 2 === 0 });
    }
    return Response.json(rows);
  };
  const bf = createTradeBackfill({ dataDirectory: dir, fetchImpl, nowMs, sleepImpl, rateLimiter });
  return { dir, state, bf, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('R11-X14-1: 259봉 과거 채우기는 요청 낭비 없이 900/분 이하, 화면 60봉이 먼저 채워진다', async () => {
  for (const tps of [40, 37]) {
    const h = makeHarness({ tps });
    try {
      const t0 = h.state.clock;
      const to = t0;
      const from = to - 259 * 60_000;
      const visFrom = to - 60 * 60_000;
      let visDoneAt = null;
      let sawVisibleBeforeOlder = true;
      const res = await h.bf.backfill({
        market: 'crypto', symbol: 'BTCUSDT', from, to, retainTicks: false, visibleFrom: visFrom, visibleTo: to,
        onProgress: s => {
          let cov = 0;
          for (const r of s.partialRanges || []) {
            const a = Math.max(r.from * 1000, visFrom); const b = Math.min(r.to * 1000, to);
            if (b > a) cov += b - a;
          }
          if (visDoneAt == null && cov >= (to - visFrom) - 1500) visDoneAt = h.state.clock - t0;
          const older = (s.partialRanges || []).some(r => r.to * 1000 < visFrom - 120_000);
          if (older && visDoneAt == null) sawVisibleBeforeOlder = false;
        },
      });
      assert.equal(res.state, 'completed');
      const totalTrades = 259 * 60 * tps;
      const minCalls = Math.ceil(totalTrades / 1000);
      // 측정 결과(요청 수): 이론 최소 대비 3% 이내여야 한다(중복·낭비 요청 없음).
      assert.ok(h.state.calls <= minCalls * 1.03, `tps=${tps} calls=${h.state.calls} min=${minCalls}`);
      assert.ok(h.state.maxPerMin * 20 <= 900, `weight/min=${h.state.maxPerMin * 20}`);
      assert.ok(sawVisibleBeforeOlder, '화면 구간보다 오래된 구간이 먼저 채워지면 안 된다');
      // 화면 60봉은 한도(45요청/분) 기준 이론 시간의 1.15배 안에 채워진다.
      const idealVisSec = Math.ceil(60 * 60 * tps / 1000) / 45 * 60;
      assert.ok(visDoneAt != null && visDoneAt / 1000 <= idealVisSec * 1.15, `tps=${tps} visible=${visDoneAt / 1000}s ideal=${idealVisSec}s`);
      assert.ok(visDoneAt < (h.state.clock - t0) / 2, '화면 봉이 전체보다 훨씬 먼저 채워진다');
    } finally { h.cleanup(); }
  }
});

test('R11-X14-2: 같은 구간 재요청은 캐시를 재사용해 네트워크 요청이 0건이고, 취소하면 요청이 멈춘다', async () => {
  const h = makeHarness({ tps: 20 });
  try {
    const to = h.state.clock;
    const from = to - 10 * 60_000;
    await h.bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from, to, retainTicks: false });
    const first = h.state.calls;
    assert.ok(first > 0);
    h.state.clock = to + 5_000;
    await h.bf.backfill({ market: 'crypto', symbol: 'BTCUSDT', from, to, retainTicks: false });
    assert.equal(h.state.calls, first, '캐시된 구간은 다시 요청하지 않는다');

    const ac = new AbortController();
    const to2 = h.state.clock;
    let aborted = false;
    const p = h.bf.backfill({
      market: 'crypto', symbol: 'ETHUSDT', from: to2 - 120 * 60_000, to: to2, retainTicks: false, signal: ac.signal,
      onTicks: () => { if (!aborted) { aborted = true; ac.abort(); } },
    }).catch(err => err);
    const r = await p;
    const callsAtAbort = h.state.calls;
    await new Promise(res => setTimeout(res, 30));
    assert.equal(h.state.calls, callsAtAbort);
    assert.ok(r?.name === 'AbortError' || r?.state === 'cancelled' || r?.code === 'ABORTED');
  } finally { h.cleanup(); }
});

test('R11-X14-3: 진행 표시 문구는 이해하기 쉽고 화면 봉 우선 안내를 담는다', () => {
  const src = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const m = src.match(/function updateFootprintStatusBadge\(payload\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m);
  const el = { textContent: '', title: '', hidden: true };
  const fmt = ms => { const n = Number(ms); if (!(n > 0)) return ''; const s = Math.ceil(n / 1000); return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분${s % 60 ? ` ${s % 60}초` : ''}`; };
  const run = new Function('footprintStatusBadge', 'workspace', 'BACKFILL_PHASE_LABELS', 'formatBackfillDuration', `${m[0]}; return updateFootprintStatusBadge;`)(el, null, { rest: '체결 수집' }, fmt);
  run({ activeFootprint: true, footprintBackfill: { state: 'running', phase: 'rate_limit', rateLimited: true, retryAfterMs: 18000, etaMs: 240000, barsWithData: 3, expectedBars: 259, visibleBars: 60, visibleBarsWithData: 3 } });
  assert.equal(el.hidden, false);
  assert.equal(el.textContent, '과거 체결 불러오는 중 3/259 · 약 4분 남음 · 대기 18초');
  assert.match(el.title, /화면의 봉부터 채움/);
  assert.match(el.title, /화면 3\/60봉/);
  assert.ok(!/추정|업틱|다운틱/.test(el.textContent + el.title));
  run({ activeFootprint: true, footprintBackfill: { state: 'running', phase: 'rest', etaMs: 90000, barsWithData: 50, expectedBars: 259 } });
  assert.equal(el.textContent, '과거 체결 불러오는 중 50/259 · 약 1분 30초 남음');
});

test('R11-X14-4: 화면에 걸친 이전 달 완료일은 월별 ZIP보다 일별 Vision ZIP을 먼저 내려받아 즉시 채운다', async t => {
  const dir = makeTempDir('r11-x14-vision-prio-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-01T00:10:00.000Z');
  const fromMs = Date.parse('2026-11-28T00:00:00.000Z');
  const toMs = Date.parse('2026-11-30T23:59:59.999Z');
  const visibleFrom = Date.parse('2026-11-30T22:00:00.000Z');
  const visibleTo = toMs;

  const events = [];
  const makeCsv = (dayStr, tsMs, idStart) => [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `${idStart},95000,1.0,${idStart},${idStart},${tsMs},false`,
  ].join('\n');

  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    monthlyVisionMinDays: 3,
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('BTCUSDT-aggTrades-2026-11-30.zip')) {
        events.push('daily:2026-11-30');
        return makeZipResponse(makeCsv('2026-11-30', Date.parse('2026-11-30T22:30:00.000Z'), 301), 'BTCUSDT-aggTrades-2026-11-30.csv');
      }
      if (href.includes('BTCUSDT-aggTrades-2026-11.zip')) {
        events.push('monthly:2026-11');
        const csv = [
          'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
          `101,94000,1.0,101,101,${Date.parse('2026-11-28T12:00:00.000Z')},false`,
          `201,94500,1.0,201,201,${Date.parse('2026-11-29T12:00:00.000Z')},false`,
          `301,95000,1.0,301,301,${Date.parse('2026-11-30T22:30:00.000Z')},false`,
        ].join('\n');
        return makeZipResponse(csv, 'BTCUSDT-aggTrades-2026-11.csv');
      }
      if (href.includes('BTCUSDT-aggTrades-2026-11-29.zip')) {
        events.push('daily:2026-11-29');
        return makeZipResponse(makeCsv('2026-11-29', Date.parse('2026-11-29T12:00:00.000Z'), 201), 'BTCUSDT-aggTrades-2026-11-29.csv');
      }
      if (href.includes('BTCUSDT-aggTrades-2026-11-28.zip')) {
        events.push('daily:2026-11-28');
        return makeZipResponse(makeCsv('2026-11-28', Date.parse('2026-11-28T12:00:00.000Z'), 101), 'BTCUSDT-aggTrades-2026-11-28.csv');
      }
      return new Response('nf', { status: 404 });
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
      for (const tk of batch) events.push(`tick:${tk.id}`);
    },
  });

  assert.equal(res.state, 'completed');
  const dailyVisIdx = events.indexOf('daily:2026-11-30');
  const tickVisIdx = events.indexOf('tick:301');
  assert.ok(dailyVisIdx >= 0, '화면에 걸친 날은 일별 Vision ZIP을 먼저 받아야 한다');
  assert.ok(tickVisIdx > dailyVisIdx, '화면 날짜의 틱이 즉시 흘러나와야 한다');
  assert.ok(
    !events.includes('monthly:2026-11') || dailyVisIdx < events.indexOf('monthly:2026-11'),
    '일별 화면 날짜가 월별 ZIP보다 먼저 받아져야 한다',
  );
});

test('R11-X14-5: chart-workspace는 진행 중 열린 봉의 1초 경과 중복 요청을 막고, rateLimited 해제 시 대기 문구를 비우며 visibleBars를 전달한다', async () => {
  const backfillCalls = [];
  const baseBarSec = Math.floor(Date.now() / 60_000) * 60 - 180;
  const bars = [0, 1, 2, 3].map(i => ({
    time: baseBarSec + i * 60,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 10,
  }));

  const makeEl = () => ({
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    addEventListener() {},
    removeEventListener() {},
    append() {},
    appendChild() {},
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const doc = {
    documentElement: { dataset: {}, style: {} },
    createElement: () => makeEl(),
    getElementById: () => null,
    body: makeEl(),
    addEventListener() {},
    removeEventListener() {},
  };
  const container = { ...makeEl(), ownerDocument: doc, clientWidth: 960, clientHeight: 480 };

  let resolveBf;
  let footprintCb = null;
  const widgetListeners = new Map();
  let fakeNowMs = (baseBarSec + 180) * 1000 + 5_000;
  const origNow = Date.now;
  Date.now = () => fakeNowMs;

  try {
    const createGrid = (_el, opts = {}) => {
      const feed = typeof opts.feed === 'function' ? opts.feed({ id: 'c1' }) : null;
      const feedSub = feed?.subscribeBars?.({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, () => {});
      const chartListeners = new Map();
      const widget = {
        id: 'c1',
        container: makeEl(),
        isDestroyed: false,
        _feed: feed,
        exchange: () => 'crypto',
        symbol: () => 'BTCUSDT',
        interval: () => '1m',
        chartType: () => 'candles',
        series: {
          getData: () => bars,
          priceScale: () => ({ options: () => ({ minMove: 0.1 }), setOptions() {}, range: () => ({ min: 98, max: 102 }) }),
          setOptions() {},
        },
        chart: {
          isDestroyed: false,
          on(ev, fn) {
            if (!chartListeners.has(ev)) chartListeners.set(ev, new Set());
            chartListeners.get(ev).add(fn);
            return () => chartListeners.get(ev)?.delete(fn);
          },
          timeScale: () => ({
            barSpacing: 112,
            setBarSpacing() {},
            visibleRange: () => ({ from: 1, to: 3 }),
            getVisibleLogicalRange: () => ({ from: 1, to: 3 }),
          }),
          setVisibleLogicalRange() {},
          addPrimitive() {},
          removePrimitive() {},
          paneSize: () => ({ width: 960, height: 480 }),
          primaryPaneIndex: () => 0,
          _paneLayout: () => ({ panes: [{ height: 480 }] }),
          subscribeVisibleLogicalRangeChange: () => () => {},
        },
        on(ev, fn) {
          if (!widgetListeners.has(ev)) widgetListeners.set(ev, new Set());
          widgetListeners.get(ev).add(fn);
          return () => widgetListeners.get(ev)?.delete(fn);
        },
        destroy() { feedSub?.(); widget.isDestroyed = true; },
      };
      const cell = { id: 'c1', element: makeEl(), widget };
      return {
        isDestroyed: false,
        cells: () => [cell],
        active: () => cell,
        activeId: () => 'c1',
        preset: () => '1x1',
        links: () => ({}),
        weights: () => ({ rows: [1], columns: [1] }),
        on: () => () => {},
        destroy() {},
      };
    };

    let lastActive = null;
    const ws = createChartWorkspace({
      container,
      createGrid,
      onActiveChange: payload => { lastActive = payload; },
      client: {
        getCandles: () => Promise.resolve({ bars }),
        subscribeCandles: () => ({ close() {} }),
        subscribeTrades: () => ({ close() {} }),
        subscribeDepth: () => ({ close() {} }),
        subscribeFootprint: (_params, cb) => { footprintCb = cb; return { close() {} }; },
        backfillFootprint(params) {
          backfillCalls.push(params);
          return new Promise(r => { resolveBf = r; });
        },
        cancelBackfill: () => Promise.resolve({ cancelled: true }),
      },
      initial: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' },
    });

    ws.toggleFootprint(true);
    assert.equal(backfillCalls.length, 1, '초기 풋프린트 켜기 시 1회 백필 요청');

    // 같은 열린 봉 안에서 3초 경과 후 data 이벤트가 다시 와도 중복 백필 요청을 보내지 않는다.
    fakeNowMs += 3_000;
    for (const fn of widgetListeners.get('data') ?? []) fn({ bars });
    assert.equal(backfillCalls.length, 1, '열린 봉의 1초 경과로 중복 백필 요청이 발생하면 안 된다');

    // 속도 제한 대기 후 재개(rateLimited: false) 시 이전 대기 reason이 남아있으면 안 된다.
    footprintCb?.onFootprint?.({
      type: 'backfill',
      state: 'running',
      phase: 'rate_limit',
      rateLimited: true,
      retryAfterMs: 18_000,
      reason: 'Binance 속도 제한 대기 중 (약 18초 후 자동 재개)',
      barsWithData: 1,
      expectedBars: 4,
      visibleBars: 3,
      visibleBarsWithData: 1,
    });
    assert.equal(lastActive.footprintBackfill.rateLimited, true);
    assert.equal(lastActive.footprintBackfill.visibleBars, 3);
    assert.equal(lastActive.footprintBackfill.visibleBarsWithData, 1);

    footprintCb?.onFootprint?.({
      type: 'backfill',
      state: 'running',
      phase: 'rest',
      rateLimited: false,
      barsWithData: 2,
      expectedBars: 4,
      visibleBars: 3,
      visibleBarsWithData: 2,
    });
    assert.equal(lastActive.footprintBackfill.rateLimited, false);
    assert.equal(lastActive.footprintBackfill.reason, '', '속도 제한 해제 시 이전 대기 문구를 지워야 한다');
    assert.equal(lastActive.footprintBackfill.visibleBarsWithData, 2);

    resolveBf?.({ state: 'completed', progress: 1, bars: [] });
    ws.destroy?.();
  } finally {
    Date.now = origNow;
  }

  // Verify market-service broadcasts visibleBars & visibleBarsWithData
  const dir = makeTempDir('r11-x14-svc-');
  const ranksFile = path.join(dir, 'ranks.json');
  fs.writeFileSync(ranksFile, JSON.stringify({ fetchedAt: '2026-12-06T00:00:00.000Z', kr: [], us: [], crypto: [] }));
  const origFetch = globalThis.fetch;
  const now = Date.now();
  const todayMidnight = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const fromMs = Math.max(todayMidnight, now - 10 * 60_000);
  const toMs = now;
  globalThis.fetch = async url => {
    const href = String(url);
    if (href.includes('data.binance.vision')) return new Response('nf', { status: 404 });
    if (href.includes('/aggTrades')) {
      const u = new URL(href);
      const st = Number(u.searchParams.get('startTime') || fromMs);
      return Response.json([{ a: Math.floor(st / 1000), p: '95000', q: '1', T: st + 1000, m: false }]);
    }
    return Response.json([]);
  };
  class MockWS extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    constructor(u) { super(); this.url = u; this.readyState = 0; }
    send() {} close() { this.readyState = 3; }
  }
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    enableWatchlistDepthRecorder: false,
    enableWatchlistPrefill: false,
    WebSocket: MockWS,
  });
  const bfEvents = [];
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => {
    if (ev?.type === 'backfill') bfEvents.push(ev);
  });
  try {
    const res = await engine.call('footprint.backfill', {
      market: 'crypto',
      symbol: 'BTCUSDT',
      interval: '1m',
      from: Math.floor(fromMs / 1000),
      to: Math.floor(toMs / 1000),
      visibleFrom: Math.floor((toMs - 3 * 60_000) / 1000),
      visibleTo: Math.floor(toMs / 1000),
    });
    assert.equal(res.state, 'completed');
    assert.ok(bfEvents.some(e => Number.isFinite(e.visibleBars) && e.visibleBars === 3 && Number.isFinite(e.visibleBarsWithData)), 'market-service must broadcast visibleBars and visibleBarsWithData');
  } finally {
    sub?.close?.();
    await engine.close();
    globalThis.fetch = origFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
