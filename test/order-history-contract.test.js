import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

const require = createRequire(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createOfflineEngine(t, { tradeTimeSec } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-order-history-contract-'));
  const ranksFile = join(dir, 'ranks.json');
  const historyFile = join(dir, 'order-history.local.sqlite');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));

  const fetchCalls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    fetchCalls.push(u);
    if (u.startsWith('https://api.binance.com/api/v3/depth?')) {
      return jsonResponse({
        lastUpdateId: 1,
        bids: [['95000', '1.5'], ['94990', '2.0']],
        asks: [['95010', '1.2'], ['95020', '3.0']],
      });
    }
    if (u.startsWith('https://api.binance.com/api/v3/aggTrades?')) {
      const tsMs = (tradeTimeSec ?? (Math.floor(Date.now() / 1000) + 2)) * 1000;
      return jsonResponse([
        { a: 101, T: tsMs, p: '95010', q: '0.5', m: false },
        { a: 102, T: tsMs, p: '95000', q: '0.25', m: true },
      ]);
    }
    if (u.startsWith('https://stock.naver.com/api/stockSecurity/items/v2/domestic/')) {
      return jsonResponse({
        bidLevels: [{ price: 70000, volume: 100 }],
        askLevels: [{ price: 70100, volume: 80 }],
      });
    }
    if (u.includes('finance.naver.com') || u.includes('kind.krx.co.kr')) {
      return new Response('', { status: 404 });
    }
    throw new Error('Unexpected offline fetch URL: ' + u);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60000,
    historyPollMs: 60000,
    WebSocket: class UnusedWebSocket {},
    connect: () => {
      throw new Error('Unexpected TCP connect in offline test');
    },
  });

  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });

  return { engine, dir, historyFile, fetchCalls };
}

async function assertEngineRejection(promise, expectedCode, expectedStatus, label) {
  await assert.rejects(
    promise,
    error => {
      assert.equal(error?.code, expectedCode, `${label}: expected code ${expectedCode}, got ${error?.code} (${error?.message})`);
      assert.equal(error?.status, expectedStatus, `${label}: expected status ${expectedStatus}, got ${error?.status}`);
      return true;
    },
    label,
  );
}

test('orderHistory.setRecording enforces max 4 active symbols, rejects kr underscore suffixes, and rejects non-boolean enabled', async t => {
  const { engine } = createOfflineEngine(t);

  // Non-boolean enabled values must reject cleanly with INVALID_ARGUMENT (400)
  for (const enabled of ['true', 'false', 1, 0, null, undefined, {}]) {
    await assertEngineRejection(
      engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled }),
      'INVALID_ARGUMENT',
      400,
      `non-boolean enabled=${String(enabled)}`,
    );
  }

  // Invalid market / symbol format must reject cleanly
  await assertEngineRejection(
    engine.call('orderHistory.setRecording', { market: 'invalid', symbol: 'BTCUSDT', enabled: true }),
    'INVALID_ARGUMENT',
    400,
    'invalid market',
  );
  await assertEngineRejection(
    engine.call('orderHistory.setRecording', { market: 'kr', symbol: 'BAD', enabled: true }),
    'INVALID_ARGUMENT',
    400,
    'invalid kr symbol',
  );

  // KR symbols containing '_' (e.g. 005930_AL, 005930_NX) must reject cleanly
  for (const symbol of ['005930_AL', '005930_NX']) {
    await assertEngineRejection(
      engine.call('orderHistory.setRecording', { market: 'kr', symbol, enabled: true }),
      'INVALID_ARGUMENT',
      400,
      `kr underscore suffix ${symbol}`,
    );
  }

  // Enable 4 active symbols cleanly
  const fourSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'];
  for (const symbol of fourSymbols) {
    const res = await engine.call('orderHistory.setRecording', { market: 'spot', symbol, enabled: true });
    assert.equal(res.market, 'spot');
    assert.equal(res.symbol, symbol);
    assert.equal(res.enabled, true);
    assert.ok(Array.isArray(res.instruments));
  }

  // Re-enabling an already-active symbol is idempotent and does not violate max-4 limit
  const idempotent = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(idempotent.enabled, true);
  assert.equal(idempotent.instruments.filter(row => row.enabled === 1).length, 4);

  // 5th distinct symbol must reject cleanly without corrupting active set
  await assertEngineRejection(
    engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'ADAUSDT', enabled: true }),
    'INVALID_ARGUMENT',
    400,
    '5th active symbol exceeds max 4',
  );

  // Disabling one symbol frees a slot for a new symbol
  const stopped = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'XRPUSDT',
    enabled: false,
  });
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.instruments.filter(row => row.enabled === 1).length, 3);

  const fifthNowAllowed = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'ADAUSDT',
    enabled: true,
  });
  assert.equal(fifthNowAllowed.enabled, true);
  assert.equal(fifthNowAllowed.instruments.filter(row => row.enabled === 1).length, 4);

  for (const symbol of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'ADAUSDT']) {
    const off = await engine.call('orderHistory.setRecording', { market: 'spot', symbol, enabled: false });
    assert.equal(off.enabled, false);
  }
});

test('orderHistory.read enforces 7200s max window, valid bounds, 60s alignment, minute bounds, and returns instruments + books + bars + levels', async t => {
  const startSec = Math.floor(Date.now() / 1000);
  const tradeTimeSec = startSec + 2;
  const targetMinute = Math.floor(tradeTimeSec / 60) * 60;
  const { engine } = createOfflineEngine(t, { tradeTimeSec });

  // Metadata-only read (without from/to)
  const meta = await engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT' });
  assert.equal(meta.market, 'spot');
  assert.equal(meta.symbol, 'BTCUSDT');
  assert.equal(meta.enabled, false);
  assert.deepEqual(meta.instruments, []);
  assert.equal(meta.books, undefined);
  assert.equal(meta.bars, undefined);
  assert.equal(meta.levels, undefined);

  // Rejects from >= to, negative from, non-integer bounds, and > 7200s window
  for (const [label, params] of [
    ['from == to', { from: 120, to: 120 }],
    ['from > to', { from: 240, to: 120 }],
    ['negative from', { from: -60, to: 60 }],
    ['negative from (-1)', { from: -1, to: 59 }],
    ['missing to', { from: 60 }],
    ['non-integer from', { from: 60.5, to: 180 }],
    ['non-integer to', { from: 60, to: 180.5 }],
    ['window > 7200s', { from: 60, to: 7261 }],
  ]) {
    await assertEngineRejection(
      engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', ...params }),
      'INVALID_ARGUMENT',
      400,
      label,
    );
  }

  // Allows exact 7200s window and aligns unaligned from/to to 60s minute boundaries
  const exactTwoHours = await engine.call('orderHistory.read', {
    market: 'spot',
    symbol: 'BTCUSDT',
    from: 60,
    to: 7260,
  });
  assert.equal(exactTwoHours.from, 60);
  assert.equal(exactTwoHours.to, 7260);
  assert.deepEqual(exactTwoHours.books, []);
  assert.deepEqual(exactTwoHours.bars, []);
  assert.equal(exactTwoHours.levels, undefined);

  const aligned = await engine.call('orderHistory.read', {
    market: 'spot',
    symbol: 'BTCUSDT',
    from: 65,
    to: 185,
  });
  assert.equal(aligned.from, 60);
  assert.equal(aligned.to, 240);

  // minute validation: rejects non-multiples of 60 and values outside aligned [from, to)
  for (const [label, params] of [
    ['minute non-multiple of 60', { from: 60, to: 240, minute: 61 }],
    ['minute below aligned from', { from: 120, to: 300, minute: 60 }],
    ['minute equal to aligned to', { from: 120, to: 300, minute: 300 }],
    ['minute above aligned to', { from: 120, to: 300, minute: 360 }],
    ['minute non-integer', { from: 60, to: 240, minute: 'not-a-number' }],
  ]) {
    await assertEngineRejection(
      engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', ...params }),
      'INVALID_ARGUMENT',
      400,
      label,
    );
  }

  // Aligned [from, to) allows minute == alignedFrom and minute == alignedTo - 60
  const alignedLowerMin = await engine.call('orderHistory.read', {
    market: 'spot',
    symbol: 'BTCUSDT',
    from: 65,
    to: 185,
    minute: 60,
  });
  assert.equal(alignedLowerMin.from, 60);
  assert.equal(alignedLowerMin.to, 240);
  assert.deepEqual(alignedLowerMin.levels, []);

  const alignedUpperMin = await engine.call('orderHistory.read', {
    market: 'spot',
    symbol: 'BTCUSDT',
    from: 65,
    to: 185,
    minute: 180,
  });
  assert.deepEqual(alignedUpperMin.levels, []);

  // Populate offline SQLite data via setRecording and verify instruments + books + bars + levels
  const rec = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(rec.enabled, true);

  const queryFrom = Math.min(Math.floor(startSec / 60) * 60, targetMinute);
  const queryTo = targetMinute + 60;
  let populated;
  for (let i = 0; i < 40; i++) {
    const snap = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: queryFrom,
      to: queryTo,
      minute: targetMinute,
    });
    if (snap.books.length > 0 && snap.bars.length > 0 && snap.levels.length > 0) {
      populated = snap;
      break;
    }
    await sleep(25);
  }

  assert.ok(populated, 'Expected offline recording to populate books, bars, and levels');
  assert.deepEqual(populated.instruments.map(r => ({ ...r })), [{ market: 'spot', symbol: 'BTCUSDT', enabled: 1 }]);
  assert.equal(populated.from, queryFrom);
  assert.equal(populated.to, queryTo);

  assert.equal(populated.books.length, 1);
  assert.deepEqual(populated.books[0].bids, [[95000, 1.5], [94990, 2]]);
  assert.deepEqual(populated.books[0].asks, [[95010, 1.2], [95020, 3]]);

  assert.deepEqual(populated.bars.map(r => ({ ...r })), [{
    time: targetMinute,
    buy: 0.5,
    sell: 0.25,
    unknown: 0,
    fills: 2,
  }]);

  assert.deepEqual(populated.levels.map(r => ({ ...r })), [
    { price: 95010, buy: 0.5, sell: 0, unknown: 0 },
    { price: 95000, buy: 0, sell: 0.25, unknown: 0 },
  ]);
});

test('engine.close() cleanly checkpoints WAL (walTruncated) and subsequent orderHistory.setRecording rejects', async t => {
  const startSec = Math.floor(Date.now() / 1000);
  const tradeTimeSec = startSec + 2;
  const targetMinute = Math.floor(tradeTimeSec / 60) * 60;
  const { engine, historyFile } = createOfflineEngine(t, { tradeTimeSec });

  const started = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(started.enabled, true);

  // Wait for initial offline collect() write so WAL has committed frames
  const queryFrom = Math.min(Math.floor(startSec / 60) * 60, targetMinute);
  const queryTo = targetMinute + 60;
  let wrote = false;
  for (let i = 0; i < 40; i++) {
    const snap = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: queryFrom,
      to: queryTo,
    });
    if (snap.books.length > 0 && snap.bars.length > 0) {
      wrote = true;
      break;
    }
    await sleep(25);
  }
  assert.equal(wrote, true, 'Expected SQLite write before engine.close()');
  assert.equal(existsSync(historyFile), true);

  // Close engine (and confirm idempotence)
  await engine.close();
  await engine.close();

  const walFile = historyFile + '-wal';
  const walTruncated = !existsSync(walFile) || statSync(walFile).size === 0;
  assert.equal(walTruncated, true, 'Expected SQLite WAL file to be absent or truncated to 0 bytes');

  // Verify SQLite lock is released and data was checkpointed into main DB file
  const { DatabaseSync } = require('node:sqlite');
  const probe = new DatabaseSync(historyFile, { timeout: 100 });
  try {
    probe.exec('BEGIN IMMEDIATE; ROLLBACK;');
    const barCount = probe.prepare('SELECT count(*) AS cnt FROM footprints WHERE market=? AND symbol=?').get('spot', 'BTCUSDT');
    assert.ok(barCount.cnt >= 1, 'Expected checkpointed footprint rows in main SQLite file');
  } finally {
    probe.close();
  }

  // Subsequent orderHistory.setRecording and orderHistory.read must reject cleanly
  await assertEngineRejection(
    engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: true }),
    'UNAVAILABLE',
    503,
    'setRecording(true) after engine.close()',
  );
  await assertEngineRejection(
    engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: false }),
    'UNAVAILABLE',
    503,
    'setRecording(false) after engine.close()',
  );
  await assertEngineRejection(
    engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT' }),
    'UNAVAILABLE',
    503,
    'orderHistory.read after engine.close()',
  );
});
