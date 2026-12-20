import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

class MockWebSocket {
  static OPEN = 1;
  constructor() {
    this.readyState = 0;
    this.listeners = new Map();
    queueMicrotask(() => {
      this.readyState = MockWebSocket.OPEN;
      this.emit('open', {});
    });
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type, event) {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }
  send() {}
  close() {
    this.readyState = 3;
    this.emit('close', { code: 1000, reason: 'closed' });
  }
}

function makeTempRanks(dir) {
  const file = join(dir, 'ranks.json');
  writeFileSync(file, JSON.stringify({ kr: [], us: [], crypto: [] }));
  return file;
}

test('MS-PARTIAL-FIX: intermediate streaming flush marks frontier bar partial: true and completion clears it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-partial-'));
  const ranksFile = makeTempRanks(dir);

  const now = new Date();
  const utcMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const fromMs = utcMidnightMs + 60_000;
  const toMs = fromMs + 5 * 60_000;
  const frontierBarTime = Math.floor((fromMs + 180_000) / 1000);

  let releasePage2;
  const page2Gate = new Promise(resolve => {
    releasePage2 = resolve;
  });
  let page2Started;
  const page2StartedPromise = new Promise(resolve => {
    page2Started = resolve;
  });

  let fetchCall = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (!u.includes('/fapi/v1/aggTrades')) {
      throw new Error('Unexpected fetch URL: ' + u);
    }
    fetchCall += 1;
    if (fetchCall === 1) {
      // 1000 ticks in [fromMs + 185_000, toMs - 1000] triggers enqueueFlush() immediately.
      const rows = [];
      const start = fromMs + 185_000;
      const step = Math.floor((toMs - 1000 - start) / 999);
      for (let i = 0; i < 1000; i++) {
        rows.push({
          a: i + 1,
          p: '100',
          q: '1',
          T: start + i * step,
          m: i % 2 === 0,
        });
      }
      return Response.json(rows);
    }
    if (fetchCall === 2) {
      page2Started();
      await page2Gate;
      // Remaining ticks cover [fromMs, fromMs + 184_000] so the full range is covered.
      return Response.json([
        { a: 1001, p: '100', q: '1', T: fromMs + 5_000, m: false },
        { a: 1002, p: '100', q: '1', T: fromMs + 65_000, m: true },
        { a: 1003, p: '100', q: '1', T: fromMs + 125_000, m: false },
        { a: 1004, p: '100', q: '1', T: fromMs + 181_000, m: true },
      ]);
    }
    return Response.json([]);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => ({}),
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: MockWebSocket,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const footprintEvents = [];
  const sub = engine.subscribe('footprint', { market: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, ev => {
    if (ev.type === 'footprint') footprintEvents.push(ev);
  });
  void sub;

  const bfPromise = engine.call('footprint.backfill', {
    market: 'crypto',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: fromMs,
    to: toMs,
  });

  await page2StartedPromise;
  // Wait for the async flushChain from page 1 to emit the intermediate footprint event.
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const hasIntermediate = footprintEvents.some(ev =>
      ev.bars?.some(b => b.time === frontierBarTime)
    );
    if (hasIntermediate) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  const intermediateEvent = footprintEvents.find(ev =>
    ev.bars?.some(b => b.time === frontierBarTime)
  );
  assert.ok(intermediateEvent, 'expected intermediate streaming footprint event');
  const frontierBar = intermediateEvent.bars.find(b => b.time === frontierBarTime);
  assert.equal(frontierBar.partial, true, 'frontier bar during streaming must be partial: true');

  releasePage2();
  const bfResult = await bfPromise;
  assert.equal(bfResult.state, 'completed');
  const finalFrontierBar = bfResult.bars.find(b => b.time === frontierBarTime);
  assert.ok(finalFrontierBar, 'expected frontier bar in final bars');
  assert.equal(finalFrontierBar.partial, undefined, 'completed frontier bar must clear partial flag');
  assert.equal(
    bfResult.bars.some(b => b.partial === true),
    false,
    'no bar should remain partial after full coverage completion'
  );
});
