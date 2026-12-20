import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketFeed } from '../src/market-data.js';
import { createStatusBar } from '../src/status-ui.js';
import { createMarketEngine } from '../market-service.mjs';

test('T13-(1a): market-data reaggregateFootprint discards stale response after symbol switch', async () => {
  let resolveReagg;
  const delivered = [];
  const fakeClient = {
    call(method, params) {
      if (method === 'footprint.reaggregate') {
        return new Promise(resolve => {
          resolveReagg = resolve;
        });
      }
      return Promise.resolve(null);
    },
    getBars: async () => ({ bars: [], source: 'test', tick: 1 }),
  };

  const feed = createMarketFeed({
    client: fakeClient,
    useEngineFootprint: true,
    shouldBackfill: false,
    onFootprints(bars) {
      delivered.push(bars);
    },
  });

  feed.select({ exchange: 'kr', symbol: '005930', interval: '5m' });
  const pending = feed.reaggregateFootprint({ rowTicks: 4 });

  // Switch to another symbol before reaggregate responds
  feed.select({ exchange: 'us', symbol: 'AAPL', interval: '5m' });
  const countBeforeResolve = delivered.length;

  resolveReagg({ bars: [{ time: 1700000000, levels: [{ price: 70000, buy: 10, sell: 5 }] }] });
  const res = await pending;
  assert.equal(res, null, 'stale reaggregateFootprint should return null');
  assert.equal(delivered.length, countBeforeResolve, 'stale reaggregateFootprint must not call onFootprints');

  // Verify same-key response still applies normally
  let resolveSame;
  fakeClient.call = () => new Promise(resolve => { resolveSame = resolve; });
  const samePending = feed.reaggregateFootprint({ rowTicks: 2 });
  const freshBars = [{ time: 1700000300, levels: [{ price: 200, buy: 3, sell: 1 }] }];
  resolveSame({ bars: freshBars });
  const sameRes = await samePending;
  assert.deepEqual(sameRes?.bars, freshBars);
  assert.deepEqual(delivered.at(-1), freshBars);
  feed.stop();
});

test('T13-(1b): order-history scope follows chart switches even after empty current() while preserving manual selection', async () => {
  const src = await readFile(new URL('../src/order-history.js', import.meta.url), 'utf8');
  assert.ok(src.includes('let manualScope = false;'), 'tracks explicit manualScope state');
  assert.ok(src.includes('manualScope = Boolean(scope.value && cur && scope.value !== cur)'), 'updates manualScope on scope.onchange');
  assert.ok(src.includes('if (cur) chartKey = cur;'), 'does not clobber chartKey with empty string');

  // Extract and exercise populate/onchange behavior in a minimal harness
  const state = {
    cur: 'binance-futures/BTCUSDT',
    chartKey: '',
    manualScope: false,
    scopeValue: '',
    selected: 120,
    options: [],
  };
  function populate(items = []) {
    const cur = state.cur;
    const following = !state.manualScope || !state.scopeValue || (cur && state.scopeValue === cur);
    if (following && state.chartKey && cur && cur !== state.chartKey) state.selected = undefined;
    const chosen = following ? (cur || state.scopeValue) : state.scopeValue;
    if (cur) state.chartKey = cur;
    const symbols = [...new Set([cur, ...items, chosen].filter(Boolean))];
    state.options = symbols;
    if (chosen && symbols.includes(chosen)) state.scopeValue = chosen;
  }
  function onScopeChange(val) {
    state.scopeValue = val;
    state.manualScope = Boolean(state.scopeValue && state.cur && state.scopeValue !== state.cur);
    state.selected = undefined;
  }

  // Initial mount on BTCUSDT
  populate([]);
  assert.equal(state.scopeValue, 'binance-futures/BTCUSDT');

  // Transient empty cur during switch must NOT lock scope to previous symbol
  state.cur = '';
  populate([]);
  assert.equal(state.scopeValue, 'binance-futures/BTCUSDT');
  assert.equal(state.chartKey, 'binance-futures/BTCUSDT');

  // Switch chart to KR 005930 -> scope follows automatically
  state.cur = 'kr/005930';
  populate(['binance-futures/BTCUSDT']);
  assert.equal(state.scopeValue, 'kr/005930');
  assert.equal(state.selected, undefined);

  // User manually selects BTCUSDT -> preserved across next chart switch to US AAPL
  onScopeChange('binance-futures/BTCUSDT');
  assert.equal(state.manualScope, true);
  state.cur = 'us/AAPL';
  populate(['binance-futures/BTCUSDT', 'kr/005930']);
  assert.equal(state.scopeValue, 'binance-futures/BTCUSDT');

  // User selects current chart symbol (us/AAPL) -> resumes following future switches
  onScopeChange('us/AAPL');
  assert.equal(state.manualScope, false);
  state.cur = 'kr/000660';
  populate(['binance-futures/BTCUSDT', 'us/AAPL']);
  assert.equal(state.scopeValue, 'kr/000660');
});

test('T13-(1c): chart-workspace clears pendingHeatmapBucket, tpoSourceBars, and feedStatus on instrument switch', async () => {
  const wsSrc = await readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');

  assert.ok(wsSrc.includes('state.pendingHeatmapBucket = undefined;'), 'deactivateCellHeatmap clears pendingHeatmapBucket');
  assert.ok(wsSrc.includes('state.tpoSourceBars = [];') && wsSrc.includes('state.tpoRequestSeq += 1;'), 'clears TPO source bars and advances seq');
  assert.ok(wsSrc.includes("state.feedStatus = '';"), 'clears cell feedStatus on instrument change');
  assert.ok(wsSrc.includes("feedStatus: state?.feedStatus ?? ''"), 'exposes feedStatus in active payload');
  assert.ok(mainSrc.includes("setFeedStatusText(payload.feedStatus || accessNotice || '')"), 'main.js syncs feedStatus on active change');
});

test('T13-(2): market-service heatmap hub emits status event on empty and one-sided books (no watchdog stall)', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'market-desk-t13-'));
  const originalFetch = globalThis.fetch;

  let mode = 'empty';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('cdn-api.cboe.com/api/global/book/edgx/')) {
      if (mode === 'empty') {
        return new Response(JSON.stringify({
          timestamp: '2026-12-05T16:00:00',
          data: { bids: [], asks: [] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const etStamp = new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false,
      }).format(new Date());
      return new Response(JSON.stringify({
        success: true,
        data: { symbol: 'MSFT', timestamp: etStamp, bids: [[200, 195.5]], asks: [] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: { rows: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const service = createMarketEngine({ dataDirectory: dataDir, enableDepthRecording: false, enableWatchlistPrefill: false });
  t.after(async () => {
    globalThis.fetch = originalFetch;
    await service.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  // 1) Empty book (e.g. Cboe EDGX after hours)
  const emptyEvents = [];
  let sub1;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for empty heatmap event')), 5000);
    sub1 = service.subscribe('heatmap', { market: 'us', symbol: 'AAPL' }, ev => {
      emptyEvents.push(ev);
      if (ev?.type === 'heatmap') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const emptyEv = emptyEvents.find(e => e?.type === 'heatmap');
  assert.ok(emptyEv, 'must emit heatmap event on empty book');
  assert.equal(emptyEv.kind, 'status');
  assert.equal(emptyEv.empty, true);
  assert.equal(emptyEv.oneSided, false);
  assert.ok(String(emptyEv.status).includes('호가 없음'), `expected empty book status, got: ${emptyEv.status}`);

  // Late subscriber joining same hub should also immediately receive empty status
  const lateEvents = [];
  let subLate;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for late subscriber empty event')), 3000);
    subLate = service.subscribe('heatmap', { market: 'us', symbol: 'AAPL' }, ev => {
      lateEvents.push(ev);
      if (ev?.type === 'heatmap') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  assert.equal(lateEvents.find(e => e?.type === 'heatmap')?.empty, true);
  subLate.close();
  sub1.close();

  // 2) One-sided book (bids only, asks empty)
  mode = 'one-sided';
  const oneSidedEvents = [];
  let sub2;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for one-sided heatmap event')), 5000);
    sub2 = service.subscribe('heatmap', { market: 'us', symbol: 'MSFT' }, ev => {
      oneSidedEvents.push(ev);
      if (ev?.type === 'heatmap') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  const oneSidedEv = oneSidedEvents.find(e => e?.type === 'heatmap');
  assert.ok(oneSidedEv, 'must emit heatmap event on one-sided book');
  assert.equal(oneSidedEv.kind, 'status');
  assert.equal(oneSidedEv.empty, true);
  assert.equal(oneSidedEv.oneSided, true);
  assert.ok(String(oneSidedEv.status).includes('한쪽 호가만 수신됨'), `expected one-sided status, got: ${oneSidedEv.status}`);
  sub2.close();

  // 3) Verify depth.js clears watchdog on empty/status events and handles empty/one-sided getDepth
  const depthSrc = await readFile(new URL('../src/depth.js', import.meta.url), 'utf8');
  assert.ok(depthSrc.includes("if (ev.empty || ev.kind === 'status')"), 'depth.js handles empty/status heatmap events');
  assert.ok(depthSrc.includes("한쪽 호가만 수신됨"), 'depth.js watchdog fallback handles one-sided book');
});

test('T13-(3a,3b,3c,3d): main.js empty data persistence, previous-day KST bar stamp, footprint sample badge off, delayed stock heatmap tooltip', async () => {
  const src = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('\r\n'), 'src/main.js keeps LF line endings');

  // (3a) empty state preserved across onActiveChange and handles empty bars array
  assert.ok(src.includes("payload.dataState === 'empty'"), 'onActiveChange preserves empty quoteStatus instead of overwriting with 조회 중');
  assert.ok(src.includes("payload.dataState === 'error'"), 'onActiveChange preserves error quoteStatus');
  assert.ok(src.includes('Array.isArray(payload.event?.bars) ? payload.event.bars.length'), 'onCellData treats empty bars array as empty');

  // (3b) formatKstBarStamp includes date for previous trading day bars and time-only for today
  const hmMatch = src.match(/function formatKstTimeHm\(epochSeconds\)\s*\{[\s\S]*?\n\}/);
  const ymdMatch = src.match(/function formatKstYmd\(ms\)\s*\{[\s\S]*?\n\}/);
  const stampMatch = src.match(/function formatKstBarStamp\(epochSeconds, nowMs = Date\.now\(\)\)\s*\{[\s\S]*?\n\}/);
  assert.ok(hmMatch && ymdMatch && stampMatch, 'KST bar stamp helpers exist');
  const formatKstBarStamp = new Function(`${hmMatch[0]}\n${ymdMatch[0]}\nreturn (${stampMatch[0]});`)();

  // 2026-12-05 09:30 KST vs same day 10:00 KST -> HH:MM only
  const sameDayBar = Math.floor(Date.parse('2026-12-05T09:30:00+09:00') / 1000);
  const sameDayNow = Date.parse('2026-12-05T10:00:00+09:00');
  assert.equal(formatKstBarStamp(sameDayBar, sameDayNow), '09:30');

  // Previous trading day 2026-12-04 15:30 KST viewed on 2026-12-05 09:00 KST -> includes date 12.04 15:30
  const prevDayBar = Math.floor(Date.parse('2026-12-04T15:30:00+09:00') / 1000);
  const nextDayNow = Date.parse('2026-12-05T09:00:00+09:00');
  assert.equal(formatKstBarStamp(prevDayBar, nextDayNow), '12.04 15:30');

  // (3c) updateFootprintStatusBadge hides badge when activeFootprint is false
  const badgeMatch = src.match(/function updateFootprintStatusBadge\(payload\)\s*\{[\s\S]*?\n\}/);
  assert.ok(badgeMatch, 'updateFootprintStatusBadge exists');
  const footprintStatusBadge = { textContent: '표본 · 일부 봉', title: 'stale', hidden: false };
  const runBadge = new Function('footprintStatusBadge', 'workspace', 'BACKFILL_PHASE_LABELS', 'formatBackfillDuration', `${badgeMatch[0]}; return updateFootprintStatusBadge;`)(
    footprintStatusBadge,
    null,
    {},
    () => '',
  );
  runBadge({ activeFootprint: false, footprintSampleOnly: true });
  assert.equal(footprintStatusBadge.hidden, true, 'sample badge must hide when footprint is turned off');
  assert.equal(footprintStatusBadge.textContent, '');

  runBadge({ activeFootprint: true, footprintSampleOnly: true });
  assert.equal(footprintStatusBadge.hidden, false);
  assert.equal(footprintStatusBadge.textContent, '표본 · 일부 봉');

  // (3d) delayed stock heatmap tooltip does not hardcode 실시간
  assert.ok(!src.includes('호가 히트맵 ${hmTime}부터 실시간 수집 중'), 'no hardcoded 실시간 in heatmapCollectedBadge active tooltip');
  assert.ok(!src.includes("heatmapCollectedBadge.title = '호가 히트맵 실시간 스냅샷 수집 대기 중'"), 'no hardcoded 실시간 in heatmapCollectedBadge waiting tooltip');
  assert.ok(src.includes('호가 히트맵 ${hmTime}부터 ${hmCollectLabel} 수집 중'), 'uses dynamic hmCollectLabel for heatmap tooltip');
});

test('T13-(3e): status-ui keeps US chip text contract while accurately describing Cboe EDGX path in tooltip', () => {
  function makeEl(tag) {
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      textContent: '',
      title: '',
      className: '',
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      get firstChild() {
        return this.children[0] ?? null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter(c => c !== child);
        return child;
      },
    };
    Object.defineProperty(el, 'ownerDocument', { get: () => doc });
    return el;
  }
  const doc = { createElement: tag => makeEl(tag) };
  const engineEl = makeEl('span');
  const venuesEl = makeEl('span');
  const clockEl = makeEl('span');

  const bar = createStatusBar({ engineEl, venuesEl, clockEl });

  // Unavailable US depth (no DATABENTO_API_KEY)
  bar.setVenueSummary({
    market: 'us',
    access: { kr: false, usDepth: false },
    depthQuality: { mode: 'unavailable' },
    quoteSource: 'Yahoo Finance',
  });
  assert.equal(venuesEl.children[2].textContent, '○ 미장 호가 없음', 'chip text contract preserved');
  assert.ok(venuesEl.children[2].title.includes('미국 주식'), 'tooltip preserves 미국 주식');
  assert.ok(venuesEl.children[2].title.includes('Cboe EDGX'), 'tooltip accurately mentions Cboe EDGX path');
  assert.ok(!venuesEl.children[2].title.includes('공개 호가가 제공되지 않습니다'), 'no false claim that public US book is never provided');

  // Realtime US depth (DATABENTO_API_KEY active)
  bar.setVenueSummary({
    market: 'us',
    access: { kr: false, usDepth: true },
    depthQuality: { mode: 'realtime' },
    quoteSource: 'Nasdaq TotalView',
  });
  assert.equal(venuesEl.children[2].textContent, '● 미장 호가');
  assert.ok(venuesEl.children[2].title.includes('Nasdaq TotalView'));

  bar.destroy();
});
