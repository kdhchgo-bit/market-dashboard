import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { zipSync } from 'fflate';
import { publicTrades } from '../feeds/public-trades.mjs';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';
import { createMarketEngine } from '../market-service.mjs';
import { createMarketFeed } from '../src/market-data.js';

let catalogSeq = 0;
async function loadFreshCatalog() {
  catalogSeq += 1;
  return import(`../feeds/catalog.mjs?r03_edge=${catalogSeq}`);
}

function makeMstLine(rawCode, isin, name, group = 'ST') {
  const buf = Buffer.alloc(63, 0x20);
  buf.write(rawCode.slice(0, 9), 0, 'ascii');
  buf.write(isin.slice(0, 12), 9, 'ascii');
  buf.write(name, 21, 40, 'latin1');
  buf.write(group.slice(0, 2), 61, 'ascii');
  return buf;
}

function makeKrZip(fileName, lines) {
  const payload = Buffer.concat(lines.map(line => Buffer.concat([line, Buffer.from([10])])));
  return new Uint8Array(zipSync({ [fileName]: new Uint8Array(payload) }));
}

function makeTempDir(prefix = 'r03-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('R03-1: publicTrades stops on Binance ID gap by default, and bridges only with explicit allowGapBridge + onGap notice', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const fromId = new URL(url).searchParams.get('fromId');
    if (!fromId) {
      return Response.json(Array.from({ length: 1000 }, (_, i) => ({
        a: 2001 + i, p: '100', q: '1', T: 1_764_000_000_000 + i * 10, m: false,
      })));
    }
    return Response.json(Array.from({ length: 500 }, (_, i) => ({
      a: 1499 + i, p: '99', q: '1', T: 1_763_999_000_000 + i * 10, m: true,
    })));
  });

  const defaultNotices = [];
  const strictRows = await publicTrades('spot', 'BTCUSDT', undefined, {
    onGap: info => defaultNotices.push(info),
  });
  assert.equal(strictRows.length, 1000);
  assert.equal(strictRows[0].id, 2001);
  assert.equal(defaultNotices.length, 1);
  assert.equal(defaultNotices[0].bridged, false);

  const bridgedNotices = [];
  const bridgedRows = await publicTrades('spot', 'BTCUSDT', undefined, {
    allowGapBridge: true,
    onGap: info => bridgedNotices.push(info),
  });
  assert.equal(bridgedRows.length, 1500);
  assert.equal(bridgedRows[0].id, 1499);
  assert.equal(bridgedRows.at(-1).id, 3000);
  assert.equal(bridgedNotices.length, 1);
  assert.equal(bridgedNotices[0].bridged, true);
  assert.ok(bridgedNotices[0].message.includes('공백'));
});

test('R03-2: catalog(kr) rejects partial failure by default, supports explicit allowPartial + onPartial without poisoning strict cache', async t => {
  const { catalog } = await loadFreshCatalog();
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.endsWith('/kospi_code.mst.zip')) {
      return new Response(makeKrZip('kospi_code.mst', [makeMstLine('005930', 'KR7005930003', 'SAMSUNG ELEC', 'ST')]), { status: 200 });
    }
    if (href.endsWith('/kosdaq_code.mst.zip')) {
      return new Response('unavailable', { status: 503 });
    }
    if (href.endsWith('/konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', []), { status: 200 });
    }
    throw new Error('Unexpected fetch: ' + href);
  });

  // Strict default rejects on KOSDAQ 503
  await assert.rejects(() => catalog('kr'), /HTTP 503/);

  // Explicit opt-in returns KOSPI rows and invokes onPartial
  const partialEvents = [];
  const partialRows = await catalog('kr', {
    allowPartial: true,
    onPartial: info => partialEvents.push(info),
  });
  assert.equal(partialRows.length, 1);
  assert.equal(partialRows[0].symbol, '005930');
  assert.equal(partialEvents.length, 1);
  assert.deepEqual(partialEvents[0].failedVenues, ['KOSDAQ']);
  assert.ok(partialEvents[0].message.includes('KOSDAQ'));

  // Subsequent strict call must NOT receive cached partial data
  await assert.rejects(() => catalog('kr'), /HTTP 503/);
});

test('R03-3: trade-backfill emits Korean rate-limit wait reason and falls back to REST when Vision fails with 503', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let now = Date.parse('2026-11-27T02:00:00.000Z');
  const dayFrom = Date.parse('2026-11-26T00:00:00.000Z');
  const dayTo = dayFrom + 20 * 60_000;
  const progressEvents = [];

  const limiter = createRateLimiter({
    nowMs: () => now,
    sleepImpl: async ms => { now += ms; },
    maxWeightPerMinute: 20, // Force wait on 2nd REST call
  });

  let restCalls = 0;
  const bf = createTradeBackfill({
    dataDirectory: dir,
    rateLimiter: limiter,
    nowMs: () => now,
    sleepImpl: async ms => { now += ms; },
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async url => {
      const href = String(url);
      if (href.startsWith('https://data.binance.vision/')) {
        return { ok: false, status: 503, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0); } };
      }
      restCalls += 1;
      const u = new URL(href);
      const startTime = Number(u.searchParams.get('startTime'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: restCalls, p: '95000', q: '0.5', T: startTime + 1000, m: false }];
        },
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: dayFrom,
    to: dayTo,
    onProgress: st => progressEvents.push(st),
  });

  assert.equal(res.state, 'completed');
  assert.ok(restCalls >= 2, 'should fall back from Vision 503 to REST');
  const rlEvent = progressEvents.find(e => e.rateLimited === true);
  assert.ok(rlEvent, 'expected rateLimited progress event');
  assert.ok(rlEvent.retryAfterMs > 0);
  assert.ok(rlEvent.reason && rlEvent.reason.includes('속도 제한'));
});

test('R03-4: market-service footprint.backfill reports barsWithData/expectedBars/missingBars and reason for empty bars', async t => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 5 * 60_000; // 5 expected 1m bars

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (!href.includes('/fapi/v1/aggTrades')) throw new Error('Unexpected fetch: ' + href);
    // Return trades for only 2 of the 5 bars
    return Response.json([
      { a: 1, p: '100', q: '1', T: fromMs + 5_000, m: false },
      { a: 2, p: '101', q: '2', T: fromMs + 65_000, m: true },
    ]);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
  });
  t.after(() => engine.close());

  const res = await engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  assert.equal(res.state, 'completed');
  assert.equal(res.expectedBars, 5);
  assert.equal(res.barsWithData, 2);
  assert.equal(res.missingBars, 3);
  assert.ok(res.reason && res.reason.includes('3/5봉'), `expected missing bar reason, got: ${res.reason}`);
});

test('R03-5: market-data.js deduplicates overlapping in-flight requestBackfill, applies richer bars, and forwards reason to onStatus', async () => {
  let resolveBf;
  let calls = 0;
  const statuses = [];
  const backfillStatuses = [];
  let footprints = [];

  const client = {
    backfillFootprint(params) {
      calls += 1;
      return new Promise(resolve => {
        resolveBf = () => resolve({
          state: 'completed',
          progress: 1,
          fetchedTicks: 10,
          barsWithData: 2,
          expectedBars: 5,
          missingBars: 3,
          reason: '체결 없음 또는 거래소 미제공 구간 (3/5봉)',
          bars: [
            { time: params.from, cells: [{ price: 100, bidVol: 1, askVol: 2 }], delta: 1, tradeCount: 2 },
            { time: params.from + 60, cells: [{ price: 101, bidVol: 3, askVol: 1 }], delta: -2, tradeCount: 2 },
          ],
        });
      });
    },
    cancelBackfill() {},
  };

  const feed = createMarketFeed({
    client,
    useEngineFootprint: true,
    onFootprints: bars => { footprints = bars; },
    onStatus: msg => statuses.push(msg),
    onBackfillStatus: st => backfillStatuses.push(st),
  });

  // select() triggers in-flight backfill #1
  feed.select({ exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' });
  assert.equal(calls, 1);

  // Overlapping requestBackfill without explicit priority while #1 is still in-flight must reuse #1 (not abort!)
  const nowSec = Math.floor(Date.now() / 1000);
  const p = feed.requestBackfill({ from: nowSec - 600, to: nowSec - 60 });
  assert.equal(calls, 1, 'overlapping in-flight requestBackfill should not abort and re-fetch');

  resolveBf();
  await p;
  assert.equal(footprints.length, 2);
  assert.equal(backfillStatuses.at(-1)?.missingBars, 3);
  assert.ok(statuses.some(s => s.includes('3/5봉')), `expected reason forwarded to onStatus, got: ${JSON.stringify(statuses)}`);
  feed.stop();
});
