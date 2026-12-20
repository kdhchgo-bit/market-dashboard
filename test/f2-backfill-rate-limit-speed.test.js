import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createTradeBackfill, createRateLimiter } from '../feeds/trade-backfill.mjs';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeTempDir(prefix = 'f2-backfill-') {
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

async function ensureNotAtMinuteBoundary(minRemainingMs = 500) {
  const remaining = 60_000 - (Date.now() % 60_000);
  if (remaining < minRemainingMs) {
    await sleep(remaining + 30);
  }
}

test('F2-1: createMarketEngine caps backfill rate limit at <=900/min even when restWeightLimitPerMin is omitted or 1800', async t => {
  await ensureNotAtMinuteBoundary(500);
  for (const passedLimit of [undefined, 1200, 1800]) {
    const dir = makeTempDir('f2-cap-');
    const ranksFile = makeTempRanks(dir);
    const aggTradeCalls = [];

    const origFetch = globalThis.fetch;
    globalThis.fetch = async url => {
      const u = String(url);
      if (u.includes('data.binance.vision')) {
        return new Response('not found', { status: 404 });
      }
      if (u.includes('/fapi/v1/aggTrades')) {
        aggTradeCalls.push(u);
        const parsed = new URL(u);
        const startTime = Number(parsed.searchParams.get('startTime'));
        return Response.json(
          [{ a: aggTradeCalls.length, p: '95000', q: '1', T: startTime + 1000, m: false }],
          { headers: { 'x-mbx-used-weight-1m': '905' } },
        );
      }
      if (u.includes('/depth')) {
        return Response.json({ bids: [['95000', '1']], asks: [['95001', '1']] });
      }
      return Response.json([]);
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
      ...(passedLimit !== undefined ? { restWeightLimitPerMin: passedLimit } : {}),
      WebSocket: createMockWebSocketClass(),
    });

    try {
      const now = new Date();
      const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const fromMs = utcMidnightMs + 60_000;
      const toMs = fromMs + 25 * 60_000;

      const p = engine.call('footprint.backfill', {
        market: 'crypto',
        symbol: 'BTCUSDT',
        interval: '1m',
        from: fromMs,
        to: toMs,
      });
      p.catch(() => {});

      await sleep(120);
      assert.equal(
        aggTradeCalls.length,
        1,
        `restWeightLimitPerMin=${String(passedLimit)} must cap backfill at 900/min (got ${aggTradeCalls.length} calls)`,
      );
      await engine.close();
      await assert.rejects(p, err => err?.name === 'AbortError' || err?.code === 'ABORTED');
    } finally {
      globalThis.fetch = origFetch;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('F2-2: Zero-weight daily Binance Vision pre-pass delivers completed UTC days BEFORE today REST rate limit stalls', async t => {
  const dir = makeTempDir('f2-vision-prepass-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  let now = Date.parse('2026-12-04T01:10:00.000Z');
  const fromMs = Date.parse('2026-12-03T20:50:00.000Z');
  const toMs = Date.parse('2026-12-04T01:09:59.000Z');

  // Yesterday has 3 ticks (0 REST weight via Vision daily ZIP)
  const yCsv = [
    'agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker',
    `101,94000,1.0,101,101,${Date.parse('2026-12-03T21:00:00.000Z')},false`,
    `102,94100,1.5,102,102,${Date.parse('2026-12-03T22:00:00.000Z')},true`,
    `103,94200,2.0,103,103,${Date.parse('2026-12-03T23:30:00.000Z')},false`,
  ].join('\n');

  const timeline = [];
  const limiter = createRateLimiter({
    nowMs: () => now,
    sleepImpl: async ms => {
      timeline.push(`sleep:${ms}`);
      now += ms;
    },
    maxWeightPerMinute: 900,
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
      if (href.includes('2026-12-03.zip')) {
        timeline.push('vision:2026-12-03');
        return makeZipResponse(yCsv, 'BTCUSDT-aggTrades-2026-12-03.csv');
      }
      restCalls += 1;
      timeline.push(`rest:${restCalls}`);
      const u = new URL(href);
      const startTime = Number(u.searchParams.get('startTime'));
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'x-mbx-used-weight-1m': '900' }),
        async json() {
          return [{ a: 200 + restCalls, p: '95000', q: '0.5', T: startTime + 1000, m: false }];
        },
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    priorityFrom: Date.parse('2026-12-04T00:40:00.000Z'),
    retainTicks: false,
    onTicks: batch => {
      for (const tk of batch) timeline.push(`tick:${tk.id}`);
    },
  });

  assert.equal(res.state, 'completed');
  const firstVisionTickIdx = timeline.indexOf('tick:101');
  const firstRestIdx = timeline.indexOf('rest:1');
  assert.ok(firstVisionTickIdx >= 0, 'yesterday Vision ticks must be streamed');
  assert.ok(firstRestIdx >= 0, 'today REST must run');
  assert.ok(
    firstVisionTickIdx < firstRestIdx,
    `completed-day Vision ticks must stream BEFORE today REST rate limit (timeline: ${timeline.slice(0, 10).join(', ')})`,
  );
  // Verify disk cache was written for 2026-12-03
  assert.ok(
    fs.existsSync(path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT', '2026-12-03.jsonl.gz')),
    'Vision daily ZIP must be persisted to disk cache',
  );
});

test('F2-3: Partial today disk cache is pre-emitted before REST fetch and not duplicated', async t => {
  const dir = makeTempDir('f2-partial-cache-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T01:00:00.000Z');
  const dayStr = '2026-12-04';
  const fromMs = Date.parse('2026-12-04T00:00:00.000Z');
  const cachedFrom = Date.parse('2026-12-04T00:30:00.000Z');
  const toMs = Date.parse('2026-12-04T00:59:59.000Z');

  // Seed partial chunk cache for today [00:30..00:59:59]
  const cacheDir = path.join(dir, 'backfill-cache', 'crypto', 'BTCUSDT');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.chunks.jsonl`),
    JSON.stringify({ time: Date.parse('2026-12-04T00:45:00.000Z') / 1000, price: 95200, qty: 1.2, side: 'ask', id: 501 }) + '\n',
  );
  fs.writeFileSync(
    path.join(cacheDir, `${dayStr}.ranges.json`),
    JSON.stringify({ ranges: [{ from: cachedFrom, to: toMs, source: 'rest' }] }),
  );

  const events = [];
  const emittedIds = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    chunkWindowMs: 10 * 60_000,
    adaptiveWindow: false,
    fetchImpl: async url => {
      events.push('rest_fetch');
      const u = new URL(String(url));
      const startTime = Number(u.searchParams.get('startTime'));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return [{ a: 400 + Math.floor((startTime - fromMs) / 60_000), p: '95100', q: '0.5', T: startTime + 1000, m: true }];
        },
      };
    },
  });

  const res = await bf.backfill({
    market: 'crypto',
    symbol: 'BTCUSDT',
    from: fromMs,
    to: toMs,
    retainTicks: false,
    onTicks: batch => {
      for (const tk of batch) {
        events.push(`tick:${tk.id}`);
        emittedIds.push(tk.id);
      }
    },
  });

  assert.equal(res.state, 'completed');
  assert.ok(events.indexOf('tick:501') >= 0, 'cached today tick must be emitted');
  assert.ok(events.indexOf('rest_fetch') >= 0, 'uncovered gap must be fetched via REST');
  assert.ok(
    events.indexOf('tick:501') < events.indexOf('rest_fetch'),
    'partial today cached tick must be emitted BEFORE first REST call',
  );
  assert.equal(
    emittedIds.filter(id => id === 501).length,
    1,
    'cached today tick must not be emitted twice',
  );
});

test('F2-4: Visible window prioritizes matching completed day in Vision pre-pass before older days', async t => {
  const dir = makeTempDir('f2-visible-vision-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const now = Date.parse('2026-12-04T01:00:00.000Z');
  const fromMs = Date.parse('2026-12-01T00:00:00.000Z');
  const toMs = Date.parse('2026-12-03T23:59:59.000Z');
  const visibleFrom = Date.parse('2026-12-02T06:00:00.000Z');
  const visibleTo = Date.parse('2026-12-02T12:00:00.000Z');

  const visionOrder = [];
  const bf = createTradeBackfill({
    dataDirectory: dir,
    nowMs: () => now,
    enableMonthlyVision: false,
    fetchImpl: async url => {
      const href = String(url);
      const m = href.match(/aggTrades-(\d{4}-\d{2}-\d{2})\.zip/);
      if (m) {
        const d = m[1];
        visionOrder.push(d);
        const csv = `1,95000,1.0,1,1,${Date.parse(`${d}T08:00:00.000Z`)},false\n`;
        return makeZipResponse(csv, `BTCUSDT-aggTrades-${d}.csv`);
      }
      return { ok: false, status: 404, headers: new Headers(), async arrayBuffer() { return new ArrayBuffer(0); } };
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
  assert.equal(visionOrder[0], '2026-12-02', 'visible window date 2026-12-02 must be fetched FIRST in Vision pre-pass');
  assert.equal(visionOrder.length, 3, 'each completed day ZIP must be fetched only once even when split by visible window');
});
