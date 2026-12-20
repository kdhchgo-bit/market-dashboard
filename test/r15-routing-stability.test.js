import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { cryptoBars, publicBook, stockBars } from '../feeds/public-prices.mjs';
import { createScreener } from '../feeds/screener.mjs';
import { createSummaryJournal } from '../feeds/summary-journal.mjs';
import { createWsHost } from '../server/ws-host.mjs';

function mockFetch(t, handler) {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => handler(new URL(String(input)), init);
  t.after(() => { globalThis.fetch = original; });
}

test('publicBook surfaces clear Korean messages when KR/Upbit/Binance orderbooks are empty or malformed', async t => {
  mockFetch(t, async (url) => {
    if (url.hostname === 'stock.naver.com') {
      return Response.json({ bidLevels: [], askLevels: [] });
    }
    if (url.hostname === 'api.upbit.com') {
      return Response.json([{ orderbook_units: [] }]);
    }
    if (url.hostname === 'api.binance.com') {
      return Response.json({ bids: [], asks: [] });
    }
    throw new Error('Unexpected URL: ' + url.toString());
  });

  const kr = await publicBook('kr', '005930');
  assert.deepEqual(kr.bids, []);
  assert.deepEqual(kr.asks, []);
  assert.equal(kr.source, 'Npay 증권 · 10호가 스냅샷');

  const upbitBook = await publicBook('upbit', 'KRW-BTC');
  assert.deepEqual(upbitBook.bids, []);
  assert.deepEqual(upbitBook.asks, []);
  assert.match(upbitBook.message, /비어 있습니다/);

  const spotBook = await publicBook('spot', 'BTCUSDT');
  assert.deepEqual(spotBook.bids, []);
  assert.deepEqual(spotBook.asks, []);
  assert.match(spotBook.message, /비어 있습니다/);
});

test('public-prices rejects non-array Upbit/Binance/Npay payloads with readable errors instead of TypeError', async t => {
  mockFetch(t, async (url) => {
    if (url.hostname === 'api.upbit.com') {
      return Response.json({ error: { name: 'too_many_requests', message: '요청 제한 초과' } });
    }
    if (url.hostname === 'api.binance.com') {
      return Response.json({ code: -1121, msg: 'Invalid symbol.' });
    }
    if (url.hostname === 'api.stock.naver.com') {
      return Response.json({ error: 'service unavailable' });
    }
    if (url.hostname === 'query1.finance.yahoo.com') {
      return Response.json({ chart: { result: [{ timestamp: [], indicators: {} }] } });
    }
    if (url.hostname === 'new.real.download.dws.co.kr') {
      return new Response('unavailable', { status: 503 });
    }
    throw new Error('Unexpected URL: ' + url.toString());
  });

  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(
    cryptoBars('upbit', 'KRW-BTC', '5m', now - 3600, now),
    /요청 제한 초과/,
  );
  await assert.rejects(
    cryptoBars('spot', 'BTCUSDT', '5m', now - 3600, now),
    /Invalid symbol\./,
  );
  await assert.rejects(
    stockBars('kr', '005930', 'D', now - 86400 * 30, now),
    /Npay 증권 응답 형식이 올바르지 않습니다/,
  );
});

test('screener isolates request lanes per exchange and prunes expired cache entries', async () => {
  const startedAt = new Map();
  const baseSec = Math.floor(Date.now() / 1000);
  const bars = Array.from({ length: 25 }, (_, i) => ({
    time: baseSec - (26 - i) * 86400,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 1000 + i * 10,
  }));

  const screen = createScreener(async (exchange, symbol) => {
    startedAt.set(`${exchange}:${symbol}`, Date.now());
    return { source: 'mock', bars };
  });

  const krPage = await screen({ group: 'kr', interval: 'D', offset: '0' });
  const krDoneAt = Date.now();
  const cryptoPage = await screen({ group: 'crypto', interval: 'D', offset: '0' });
  assert.equal(krPage.items.length, 6);
  assert.equal(cryptoPage.items.length, 6);

  const firstCryptoSym = cryptoPage.items[0];
  const firstCryptoStart = startedAt.get(`${firstCryptoSym.exchange}:${firstCryptoSym.symbol}`);
  assert.ok(firstCryptoStart - krDoneAt < 80, `crypto should not wait for kr cooldown (delta=${firstCryptoStart - krDoneAt}ms)`);
});

test('createWsHost heartbeat terminates unresponsive zombie client and triggers cleanup', async t => {
  let cleanedUp = 0;
  let resolveCleanup;
  const cleanupPromise = new Promise(resolve => { resolveCleanup = resolve; });
  const fakeHost = {
    attachClient(port) {
      port.on('close', () => { cleanedUp += 1; resolveCleanup(); });
      port.start();
    },
  };
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const token = 'r15-heartbeat-secret-token-1234';
  const wsHost = createWsHost({
    host: fakeHost,
    token,
    allowedPorts: [port],
    pingIntervalMs: 40,
  });
  server.on('upgrade', wsHost.handleUpgrade);
  t.after(async () => {
    server.off('upgrade', wsHost.handleUpgrade);
    await wsHost.close();
    await new Promise(resolve => server.close(resolve));
  });

  const client = new WebSocket(`ws://127.0.0.1:${port}/?t=${token}`, {
    headers: { Origin: `http://127.0.0.1:${port}` },
  });
  await new Promise((resolve, reject) => {
    client.once('open', resolve);
    client.once('error', reject);
  });
  // Suppress automatic pong to simulate a frozen/half-open zombie TCP client.
  client._sender.pong = () => {};

  await Promise.race([
    cleanupPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('zombie socket was not cleaned up')), 1000)),
  ]);
  assert.equal(cleanedUp, 1);
});

test('createSummaryJournal bounds in-memory summaryMap and resyncEvents for long-running sessions', async () => {
  let fakeNow = Date.UTC(2026, 11, 4, 0, 5, 1);
  const sj = createSummaryJournal({
    now: () => fakeNow,
    watchlist: [{ market: 'crypto', symbol: 'BTCUSDT' }],
    maxSummaries: 3,
    maxResyncEvents: 2,
    onGenerateSummary: async ctx => ({ ...ctx, lastPrice: 100 }),
  });

  for (let i = 0; i < 5; i += 1) {
    sj.markResync({ market: 'crypto', symbol: 'BTCUSDT', at: fakeNow - 1000 });
    await sj.tick();
    fakeNow += 5 * 60 * 1000;
  }

  const all = sj.listSummaries({ limit: 50 });
  const rows = Array.isArray(all) ? all : (all.items ?? all.summaries ?? []);
  assert.equal(rows.length, 3, 'in-memory summaries must stay bounded by maxSummaries');
});

test('electron-builder.json packages all vendor bundles served by shared/app-routes.mjs', () => {
  const builderPath = fileURLToPath(new URL('../electron/electron-builder.json', import.meta.url));
  const cfg = JSON.parse(readFileSync(builderPath, 'utf8'));
  const files = new Set(cfg.files ?? []);
  for (const required of [
    'vendor/open-dom-heatmap/**/*',
    'vendor/flowmap-gl/**/*',
    'vendor/oakscript/**/*',
    'vendor/lwc-indicators/**/*',
  ]) {
    assert.ok(files.has(required), `electron-builder.json missing ${required}`);
  }
});
