import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { createMarketEngine } from '../market-service.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const easternDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  dateStyle: 'short',
  timeStyle: 'medium',
});

function createRanksData() {
  return {
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  };
}

function makeTempDir(prefix = 'market-desk-rpc-contract-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function registerCleanup(t, dir, engine) {
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

function buildKrMasterZip(venueFile, rows) {
  const lines = rows.map(({ symbol, isin, name, group = 'ST' }) => {
    const buf = Buffer.alloc(64, 0x20);
    buf.write(symbol.padEnd(9, ' ').slice(0, 9), 0, 'ascii');
    buf.write(isin.padEnd(12, ' ').slice(0, 12), 9, 'ascii');
    buf.write(name.padEnd(40, ' ').slice(0, 40), 21, 'ascii');
    buf.write(group.padEnd(2, ' ').slice(0, 2), 61, 'ascii');
    buf[63] = 0x0a;
    return buf;
  });
  return zipSync({ [venueFile]: new Uint8Array(Buffer.concat(lines)) });
}

function createOfflineFetchMock({
  nowSec = Math.floor(Date.now() / 1000),
  emptyBars = false,
  emptyPrints = false,
  cboeStaleSymbols = new Set(),
  onRequest,
} = {}) {
  const baseMin = Math.floor(nowSec / 60) * 60;
  const baseDay = Math.floor(nowSec / 86400) * 86400;

  const minuteKlines = Array.from({ length: 30 }, (_, i) => [
    (baseMin - (29 - i) * 60) * 1000,
    '100', '105', '95', String(100 + i), String(10 + i),
  ]);
  const dailyKlines = Array.from({ length: 30 }, (_, i) => [
    (baseDay - (29 - i) * 86400) * 1000,
    '100', '108', '98', String(100 + (i % 7)), String(50 + i),
  ]);

  return async (url, init) => {
    const u = String(url);
    onRequest?.(u, init);

    if (u.includes('/exchangeInfo')) {
      return Response.json({
        symbols: [
          {
            symbol: 'BTCUSDT',
            status: 'TRADING',
            isSpotTradingAllowed: true,
            baseAsset: 'BTC',
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.01' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
          {
            symbol: 'ETHUSDT',
            status: 'TRADING',
            isSpotTradingAllowed: true,
            baseAsset: 'ETH',
            quoteAsset: 'USDT',
            filters: [
              { filterType: 'PRICE_FILTER', tickSize: '0.01' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
        ],
      });
    }

    if (u.includes('api.upbit.com/v1/market/all')) {
      return Response.json([
        { market: 'KRW-BTC', korean_name: '비트코인', english_name: 'Bitcoin' },
      ]);
    }

    if (u.includes('nasdaqtraded.txt')) {
      return new Response([
        'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares',
        'Y|AAPL|Apple Inc. - Common Stock|Q|Q|N|100|N|N||AAPL|N',
        'Y|IBM|International Business Machines Corporation Common Stock|N||N|100|N||IBM|IBM|N',
        'File Creation Time: 1125202618:00|||||||',
      ].join('\n'));
    }

    if (u.includes('kospi_code.mst.zip')) {
      return new Response(buildKrMasterZip('kospi_code.mst', [
        { symbol: '005930', isin: 'KR7005930003', name: 'SamsungElec' },
      ]));
    }
    if (u.includes('kosdaq_code.mst.zip')) {
      return new Response(buildKrMasterZip('kosdaq_code.mst', []));
    }
    if (u.includes('konex_code.mst.zip')) {
      return new Response(buildKrMasterZip('konex_code.mst', []));
    }

    if (u.includes('/klines')) {
      if (emptyBars) return Response.json([]);
      const isDaily = u.includes('interval=1d');
      return Response.json(isDaily ? dailyKlines : minuteKlines);
    }

    if (u.includes('query1.finance.yahoo.com/v8/finance/chart/')) {
      if (emptyBars) {
        return Response.json({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } });
      }
      return Response.json({
        chart: {
          result: [{
            timestamp: [baseMin - 120, baseMin - 60],
            indicators: {
              quote: [{
                open: [200, 201],
                high: [203, 204],
                low: [199, 200],
                close: [201, 203],
                volume: [1000, 1200],
              }],
            },
          }],
        },
      });
    }

    if (u.includes('data.alpaca.markets/v2/stocks/')) {
      return Response.json({
        bars: [
          { t: new Date((baseMin - 60) * 1000).toISOString(), o: 210, h: 212, l: 209, c: 211, v: 500 },
          { t: new Date((baseMin - 120) * 1000).toISOString(), o: 209, h: 211, l: 208, c: 210, v: 400 },
        ],
      });
    }

    if (u.includes('/depth')) {
      return Response.json({
        bids: [['99.50', '2.5'], ['0', '1'], ['bad', '3'], ['99.00', '5']],
        asks: [['100.50', '1.25'], ['101.00', '0'], ['101.50', '3']],
      });
    }

    if (u.includes('cdn-api.cboe.com/api/global/book/edgx/')) {
      const symbol = decodeURIComponent(u.split('/').at(-1));
      const stale = cboeStaleSymbols.has(symbol);
      const stamp = easternDateTime.format(new Date(Date.now() - (stale ? 600_000 : 0)));
      return Response.json({
        success: true,
        data: {
          symbol,
          timestamp: stamp,
          bids: [['2.5', '209.50'], ['5', '209.00']],
          asks: [['1.5', '210.50'], ['4', '211.00']],
        },
      });
    }

    if (u.includes('stock.naver.com/api/stockSecurity/items/v2/domestic/')) {
      return Response.json({
        bidLevels: [{ price: '70000', volume: '120' }, { price: '69900', volume: '250' }],
        askLevels: [{ price: '70100', volume: '80' }, { price: '70200', volume: '190' }],
      });
    }

    if (u.includes('/aggTrades')) {
      if (emptyPrints) return Response.json([]);
      return Response.json([
        { a: 101, T: (nowSec - 10) * 1000, p: '100.5', q: '2', m: false },
        { a: 102, T: (nowSec - 5) * 1000, p: '100.0', q: '1.5', m: true },
      ]);
    }

    if (u.includes('api.upbit.com/v1/trades/ticks')) {
      return new Response(JSON.stringify([
        { timestamp: (nowSec - 5) * 1000, trade_price: 130000000, trade_volume: 0.01, ask_bid: 'BID', sequential_id: 'PLACEHOLDER_ID' },
      ]).replace('"PLACEHOLDER_ID"', '9007199254740993123'));
    }

    if (u.includes('api.nasdaq.com/api/quote/')) {
      return Response.json({
        data: {
          message: ['As of Nov 25, 2026 - updated Nov 25, 2026 10:00:00 AM ET'],
          lastUpdateInfo: ['Last updated Nov 25, 2026 04:05:00 PM ET'],
          rows: [{ nlsTime: '10:00:00', nlsPrice: '$210.50', nlsShareVolume: '15' }],
          tradeDetailTable: {
            rows: [{ time: '04:05:00 PM', price: '$210.50', shareVolume: '15' }],
          },
        },
      });
    }

    throw new Error('Unexpected fetch URL in offline test: ' + u);
  };
}

test('1. Object.hasOwn method and channel dispatch rejects prototype properties with INVALID_ARGUMENT', async t => {
  const dir = makeTempDir();
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify(createRanksData()));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  registerCleanup(t, dir, engine);

  for (const method of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty', 'nonexistent.method', '', null, 123]) {
    await assert.rejects(
      () => engine.call(method),
      err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
      `Expected INVALID_ARGUMENT for method ${String(method)}`,
    );
  }

  for (const channel of ['toString', 'constructor', '__proto__', 'unknown']) {
    assert.throws(
      () => engine.subscribe(channel, {}, () => {}),
      err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
      `Expected INVALID_ARGUMENT for channel ${String(channel)}`,
    );
  }
});

test('2. All 12 RPC methods fulfill contract offline with mocked fetch and temp dataDir', async t => {
  const dir = makeTempDir();
  const bundledRanksFile = join(dir, 'bundled-ranks.json');
  const userRanksFile = join(dir, 'user-ranks.json');
  const historyFile = join(dir, 'order-history.sqlite');
  writeFileSync(bundledRanksFile, JSON.stringify(createRanksData()));

  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  let secrets = {};

  t.mock.method(globalThis, 'fetch', createOfflineFetchMock({ nowSec }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    historyFile,
    ranksFile: userRanksFile,
    bundledRanksFile,
    secrets: () => secrets,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  registerCleanup(t, dir, engine);

  // 1. access.get: dynamic secrets evaluation
  assert.deepEqual(await engine.call('access.get'), { kr: false, us: false, usDepth: false });
  secrets = { kiwoomAppKey: 'k-only' };
  assert.deepEqual(await engine.call('access.get'), { kr: false, us: false, usDepth: false });
  secrets = {
    kiwoomAppKey: 'k-id',
    kiwoomSecretKey: 'k-sec',
    alpacaKeyId: 'a-id',
    alpacaSecretKey: 'a-sec',
    databentoApiKey: 'db-key',
  };
  assert.deepEqual(await engine.call('access.get'), { kr: true, us: true, usDepth: true });
  secrets = {};

  // 2. ranks.get: falls back to bundledRanksFile, prefers ranksFile when present
  const bundledRanks = await engine.call('ranks.get');
  assert.equal(bundledRanks.kr[0].instrument, '005930');
  writeFileSync(userRanksFile, JSON.stringify({
    ...createRanksData(),
    fetchedAt: '2026-11-26T01:00:00.000Z',
  }));
  const preferredRanks = await engine.call('ranks.get');
  assert.equal(preferredRanks.fetchedAt, '2026-11-26T01:00:00.000Z');

  // 3. screener.page
  const screener = await engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0 });
  assert.equal(typeof screener.asOf, 'number');
  assert.equal(screener.rankedAt, '2026-11-26T01:00:00.000Z');
  assert.equal(screener.total, 1);
  assert.equal(screener.withinTop100, 1);
  assert.equal(screener.next, null);
  assert.equal(screener.items.length, 1);
  assert.equal(screener.items[0].symbol, 'BTCUSDT');
  assert.equal(screener.items[0].source, 'Binance 현물');

  // 4. search.all (prefix filters & <= 60 limit)
  const binanceAll = await engine.call('search.all', { market: 'spot', q: 'BINANCE:BTC' });
  assert.ok(binanceAll.length >= 1 && binanceAll.length <= 60);
  assert.equal(binanceAll[0].symbol, 'BTCUSDT');
  const upbitAll = await engine.call('search.all', { market: 'upbit', q: 'UPBIT:KRW' });
  assert.equal(upbitAll[0].symbol, 'KRW-BTC');
  const nasdaqAll = await engine.call('search.all', { market: 'us', q: 'NASDAQ:AAPL' });
  assert.equal(nasdaqAll[0].symbol, 'AAPL');
  const krxAll = await engine.call('search.all', { market: 'kr', q: 'KRX:005930' });
  assert.equal(krxAll[0].symbol, '005930');

  // 5. search.symbols (<= 40 limit)
  const symRes = await engine.call('search.symbols', { market: 'spot', q: 'ETH' });
  assert.ok(symRes.length >= 1 && symRes.length <= 40);
  assert.equal(symRes[0].symbol, 'ETHUSDT');

  // 6. bars.get
  const barsRes = await engine.call('bars.get', {
    market: 'spot',
    symbol: 'BTCUSDT',
    interval: '1m',
    from: baseMin - 30 * 60,
    to: baseMin + 60,
  });
  assert.ok(barsRes.bars.length > 0);
  assert.equal(barsRes.source, 'Binance 현물');
  assert.equal(barsRes.tick, 0.01);
  assert.equal(barsRes.quality.mode, 'realtime');

  // 7. depth.snapshot
  const depthRes = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(depthRes.bids, [[99.5, 2.5], [99, 5]]);
  assert.deepEqual(depthRes.asks, [[100.5, 1.25], [101.5, 3]]);
  assert.equal(depthRes.quality.mode, 'realtime');

  // 8. prints.get (including Upbit 64-bit string id preservation)
  const printsRes = await engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: '100' });
  assert.equal(printsRes.prints.length, 2);
  assert.equal(printsRes.source, 'Binance 현물');
  assert.equal(printsRes.quality.mode, 'realtime');
  const upbitPrints = await engine.call('prints.get', { market: 'upbit', symbol: 'KRW-BTC', since: '9007199254740993000' });
  assert.equal(upbitPrints.prints[0].id, '9007199254740993123');

  // 9. alerts.get & 10. alerts.change
  const initialAlerts = await engine.call('alerts.get');
  assert.equal(initialAlerts.enabled, true);
  assert.deepEqual(initialAlerts.rules, []);
  await engine.call('alerts.change', { action: 'settings', enabled: false });
  const bulkRes = await engine.call('alerts.change', {
    action: 'bulk',
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingUp',
    value: 50,
    instruments: [{ exchange: 'us', symbol: 'AAPL' }, { exchange: 'kr', symbol: '005930' }],
  });
  assert.deepEqual(bulkRes.bulkResult, { created: 2, existing: 0 });
  assert.equal(bulkRes.snapshot.rules.length, 2);
  const afterAlerts = await engine.call('alerts.get');
  assert.equal(afterAlerts.enabled, false);
  assert.equal(afterAlerts.rules.length, 2);

  // 11. orderHistory.setRecording & 12. orderHistory.read
  const recStart = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: true,
  });
  assert.equal(recStart.enabled, true);

  let hist;
  for (let i = 0; i < 25; i++) {
    await sleep(20);
    hist = await engine.call('orderHistory.read', {
      market: 'spot',
      symbol: 'BTCUSDT',
      from: baseMin - 120,
      to: baseMin + 120,
      minute: baseMin,
    });
    if (hist.checked) break;
  }
  assert.equal(hist.market, 'spot');
  assert.equal(hist.symbol, 'BTCUSDT');
  assert.equal(hist.from % 60, 0);
  assert.equal(hist.to % 60, 0);
  assert.ok(Array.isArray(hist.books));
  assert.ok(Array.isArray(hist.bars));
  assert.ok(Array.isArray(hist.levels));
  assert.ok(Array.isArray(hist.instruments));

  const recStop = await engine.call('orderHistory.setRecording', {
    market: 'spot',
    symbol: 'BTCUSDT',
    enabled: false,
  });
  assert.equal(recStop.enabled, false);
});

test('3. Argument validation rejects malformed inputs with INVALID_ARGUMENT across RPC methods', async t => {
  const dir = makeTempDir();
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify(createRanksData()));
  const nowSec = Math.floor(Date.now() / 1000);

  t.mock.method(globalThis, 'fetch', createOfflineFetchMock({ nowSec }));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  registerCleanup(t, dir, engine);

  const assertInvalid = (promise, label) => assert.rejects(
    () => promise,
    err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
    `Expected INVALID_ARGUMENT for ${label}`,
  );

  // bars.get
  await assertInvalid(engine.call('bars.get', { market: 'invalid', symbol: 'BTCUSDT', interval: '1m', from: 100, to: 200 }), 'bars.get invalid market');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'bad symbol!', interval: '1m', from: 100, to: 200 }), 'bars.get invalid symbol');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '9999m', from: 100, to: 200 }), 'bars.get invalid interval');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: '', to: 200 }), 'bars.get empty from');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: -1, to: 200 }), 'bars.get negative from');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: 100.5, to: 200 }), 'bars.get non-integer from');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: 200, to: 200 }), 'bars.get to <= from');
  await assertInvalid(engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: 100, to: 8640000000001 }), 'bars.get to > max');

  // depth.snapshot
  await assertInvalid(engine.call('depth.snapshot', { market: 'fx', symbol: 'EURUSD' }), 'depth.snapshot invalid market');
  await assertInvalid(engine.call('depth.snapshot', { market: 'kr', symbol: '0059' }), 'depth.snapshot invalid kr symbol');
  await assertInvalid(engine.call('depth.snapshot', { market: 'us', symbol: '123INVALID' }), 'depth.snapshot invalid us symbol');

  // prints.get
  await assertInvalid(engine.call('prints.get', { market: 'bad', symbol: 'BTCUSDT' }), 'prints.get invalid market');
  await assertInvalid(engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: 'abc' }), 'prints.get non-digit since');
  await assertInvalid(engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: '-5' }), 'prints.get negative since');
  await assertInvalid(engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: '1'.repeat(21) }), 'prints.get >20 digit since');
  await assertInvalid(engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT', since: { id: 1 } }), 'prints.get object since');

  // screener.page
  await assertInvalid(engine.call('screener.page', { group: 'eu', interval: 'D', offset: 0 }), 'screener.page invalid group');
  await assertInvalid(engine.call('screener.page', { group: 'crypto', interval: '5m', offset: 0 }), 'screener.page invalid interval');
  await assertInvalid(engine.call('screener.page', { group: 'crypto', interval: 'D', offset: -1 }), 'screener.page negative offset');
  await assertInvalid(engine.call('screener.page', { group: 'crypto', interval: 'D', offset: '100' }), 'screener.page 3-digit offset');
  await assertInvalid(engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf: nowSec + 600 }), 'screener.page future asOf');
  await assertInvalid(engine.call('screener.page', { group: 'crypto', interval: 'D', offset: 0, asOf: nowSec - 4 * 3600 }), 'screener.page stale asOf');

  // alerts.change
  await assertInvalid(engine.call('alerts.change', null), 'alerts.change null');
  await assertInvalid(engine.call('alerts.change', ['settings']), 'alerts.change array');
  await assertInvalid(engine.call('alerts.change', { action: 'unknown' }), 'alerts.change unknown action');
  await assertInvalid(engine.call('alerts.change', {
    action: 'bulk',
    interval: 'D',
    metric: 'rsi',
    condition: 'crossingUp',
    value: 150,
    instruments: [{ exchange: 'us', symbol: 'AAPL' }],
  }), 'alerts.change invalid RSI value');

  // orderHistory.read & orderHistory.setRecording
  await assertInvalid(engine.call('orderHistory.read', { market: 'invalid', symbol: 'BTCUSDT' }), 'orderHistory.read invalid market');
  await assertInvalid(engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', from: 0, to: 7201 }), 'orderHistory.read > 7200s range');
  await assertInvalid(engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', from: 120, to: 120 }), 'orderHistory.read to <= from');
  await assertInvalid(engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', from: 0, to: 180, minute: 61 }), 'orderHistory.read non-minute boundary');
  await assertInvalid(engine.call('orderHistory.read', { market: 'spot', symbol: 'BTCUSDT', from: 60, to: 180, minute: 180 }), 'orderHistory.read minute == to');

  await assertInvalid(engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'BTCUSDT', enabled: 'yes' }), 'orderHistory.setRecording non-boolean enabled');
  await assertInvalid(engine.call('orderHistory.setRecording', { market: 'kr', symbol: '005930_NX', enabled: true }), 'orderHistory.setRecording kr suffix rejected');

  // 4-instrument recording limit
  for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT']) {
    await engine.call('orderHistory.setRecording', { market: 'spot', symbol: sym, enabled: true });
  }
  await assertInvalid(
    engine.call('orderHistory.setRecording', { market: 'spot', symbol: 'ADAUSDT', enabled: true }),
    'orderHistory.setRecording 5th instrument exceeds limit',
  );
  for (const sym of ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT']) {
    await engine.call('orderHistory.setRecording', { market: 'spot', symbol: sym, enabled: false });
  }
});

test('4. DataQuality shape on bars.get, prints.get, depth.snapshot and numeric tuple normalization on depth.snapshot', async t => {
  const dir = makeTempDir();
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify(createRanksData()));
  const nowSec = Math.floor(Date.now() / 1000);
  const baseMin = Math.floor(nowSec / 60) * 60;
  let emptyBars = false;
  let emptyPrints = false;
  let secrets = {};

  t.mock.method(globalThis, 'fetch', (url, init) => createOfflineFetchMock({
    nowSec,
    emptyBars,
    emptyPrints,
    cboeStaleSymbols: new Set(['MSFT']),
  })(url, init));

  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => secrets,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  registerCleanup(t, dir, engine);

  // bars.get: realtime (crypto), delayed (us public), realtime (us Alpaca), unavailable (empty)
  const cryptoBarsRes = await engine.call('bars.get', {
    market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: baseMin - 1800, to: baseMin + 60,
  });
  assert.equal(cryptoBarsRes.quality.mode, 'realtime');
  assert.equal(typeof cryptoBarsRes.quality.sourceTime, 'number');
  assert.equal(cryptoBarsRes.quality.stale, undefined);

  const usDelayedBars = await engine.call('bars.get', {
    market: 'us', symbol: 'AAPL', interval: '1m', from: baseMin - 1800, to: baseMin + 60,
  });
  assert.equal(usDelayedBars.quality.mode, 'delayed');
  assert.equal(typeof usDelayedBars.quality.sourceTime, 'number');
  assert.match(usDelayedBars.quality.note, /공개 시세/);

  secrets = { alpacaKeyId: 'alpaca-id', alpacaSecretKey: 'alpaca-secret', alpacaFeed: 'sip' };
  const usBrokerBars = await engine.call('bars.get', {
    market: 'us', symbol: 'AAPL', interval: '1m', from: baseMin - 1800, to: baseMin + 60,
  });
  assert.equal(usBrokerBars.source, 'Alpaca SIP');
  assert.equal(usBrokerBars.quality.mode, 'realtime');
  assert.equal(typeof usBrokerBars.quality.sourceTime, 'number');
  secrets = {};

  emptyBars = true;
  const emptyBarsRes = await engine.call('bars.get', {
    market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: baseMin - 1800, to: baseMin + 60,
  });
  assert.equal(emptyBarsRes.quality.mode, 'unavailable');
  assert.equal(emptyBarsRes.quality.sourceTime, undefined);
  assert.equal(typeof emptyBarsRes.quality.note, 'string');
  emptyBars = false;

  // depth.snapshot: tuple normalization + realtime / sample / stale unavailable / delayed
  const cryptoDepth = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  for (const level of [...cryptoDepth.bids, ...cryptoDepth.asks]) {
    assert.equal(Array.isArray(level), true);
    assert.equal(level.length, 2);
    assert.equal(typeof level[0], 'number');
    assert.equal(typeof level[1], 'number');
    assert.ok(Number.isFinite(level[0]) && level[0] > 0);
    assert.ok(Number.isFinite(level[1]) && level[1] > 0);
  }
  assert.deepEqual(cryptoDepth.bids, [[99.5, 2.5], [99, 5]]);
  assert.deepEqual(cryptoDepth.asks, [[100.5, 1.25], [101.5, 3]]);
  assert.equal(cryptoDepth.quality.mode, 'realtime');

  const usSampleDepth = await engine.call('depth.snapshot', { market: 'us', symbol: 'AAPL' });
  assert.deepEqual(usSampleDepth.bids, [[209.5, 2.5], [209, 5]]);
  assert.deepEqual(usSampleDepth.asks, [[210.5, 1.5], [211, 4]]);
  assert.equal(usSampleDepth.quality.mode, 'sample');
  assert.equal(usSampleDepth.quality.stale, false);

  const usStaleDepth = await engine.call('depth.snapshot', { market: 'us', symbol: 'MSFT' });
  assert.deepEqual(usStaleDepth.bids, []);
  assert.deepEqual(usStaleDepth.asks, []);
  assert.equal(usStaleDepth.quality.mode, 'unavailable');
  assert.equal(usStaleDepth.quality.stale, true);
  assert.equal(typeof usStaleDepth.quality.note, 'string');

  const krDepth = await engine.call('depth.snapshot', { market: 'kr', symbol: '005930' });
  assert.deepEqual(krDepth.bids, [[70000, 120], [69900, 250]]);
  assert.deepEqual(krDepth.asks, [[70100, 80], [70200, 190]]);
  assert.equal(krDepth.quality.mode, 'delayed');

  // prints.get: realtime (sideInferred: false), delayed (sideInferred: true), unavailable
  const cryptoPrints = await engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT' });
  assert.equal(cryptoPrints.quality.mode, 'realtime');
  assert.equal(cryptoPrints.quality.sideInferred, false);
  assert.equal(typeof cryptoPrints.quality.sourceTime, 'number');

  const usPrints = await engine.call('prints.get', { market: 'us', symbol: 'AAPL' });
  assert.equal(usPrints.quality.mode, 'delayed');
  assert.equal(usPrints.quality.sideInferred, true);
  assert.equal(typeof usPrints.quality.sourceTime, 'number');
  assert.match(usPrints.quality.note, /추정/);

  emptyPrints = true;
  const emptyPrintsRes = await engine.call('prints.get', { market: 'spot', symbol: 'ETHUSDT' });
  assert.equal(emptyPrintsRes.quality.mode, 'unavailable');
  assert.equal(emptyPrintsRes.quality.sideInferred, false);
  assert.equal(typeof emptyPrintsRes.quality.note, 'string');
  emptyPrints = false;
});

test('5. Secret masking: .env and secrets callback values never appear in access.get, error messages, or logs', async t => {
  const dir = makeTempDir();
  const ranksFile = join(dir, 'ranks.json');
  const alertFile = join(dir, 'alerts.local.json');
  writeFileSync(ranksFile, JSON.stringify(createRanksData()));

  const secretValues = {
    kiwoomAppKey: 'SECRET_KIWOOM_APP_9F3A',
    kiwoomSecretKey: 'SECRET_KIWOOM_SEC_8B2C',
    alpacaKeyId: 'SECRET_ALPACA_KEY_7D1E',
    alpacaSecretKey: 'SECRET_ALPACA_SEC_6C0F',
    databentoApiKey: 'SECRET_DATABENTO_KEY_5A9D',
  };

  // Create a dummy .env file in temp dir to ensure nothing reads or exposes raw env values.
  const dotEnvPath = join(dir, '.env');
  writeFileSync(dotEnvPath, [
    `KIWOOM_APP_KEY=${secretValues.kiwoomAppKey}`,
    `KIWOOM_SECRET_KEY=${secretValues.kiwoomSecretKey}`,
    `ALPACA_KEY_ID=${secretValues.alpacaKeyId}`,
    `ALPACA_SECRET_KEY=${secretValues.alpacaSecretKey}`,
    `DATABENTO_API_KEY=${secretValues.databentoApiKey}`,
  ].join('\n'));
  assert.equal(existsSync(dotEnvPath), true);

  const logs = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('api.kiwoom.com/oauth2/token')) {
      return Response.json({ return_code: -101, return_msg: 'invalid auth' });
    }
    if (u.includes('data.alpaca.markets/')) {
      return new Response('unauthorized', { status: 401 });
    }
    throw new Error('offline failure for ' + new URL(u).hostname);
  });

  const engine = createMarketEngine({
    dataDirectory: dir,
    alertFile,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets: () => secretValues,
    onLog: entry => logs.push(entry),
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  registerCleanup(t, dir, engine);

  const assertNoSecrets = (text, context) => {
    for (const [k, v] of Object.entries(secretValues)) {
      assert.equal(text.includes(v), false, `Secret ${k} leaked in ${context}`);
    }
  };

  // 1) access.get returns booleans only
  const access = await engine.call('access.get');
  assert.deepEqual(access, { kr: true, us: true, usDepth: true });
  assertNoSecrets(JSON.stringify(access), 'access.get');

  // 2) Broker errors (Kiwoom token failure & Alpaca HTTP 401) never leak secret values
  const nowSec = Math.floor(Date.now() / 1000);
  await assert.rejects(
    () => engine.call('bars.get', { market: 'kr', symbol: '005930', interval: '1m', from: nowSec - 600, to: nowSec }),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assertNoSecrets(`${err.message}\n${err.stack ?? ''}`, 'kr bars.get error');
      return true;
    },
  );

  await assert.rejects(
    () => engine.call('bars.get', { market: 'us', symbol: 'AAPL', interval: '1m', from: nowSec - 600, to: nowSec }),
    err => {
      assert.equal(err.code, 'UPSTREAM_ERROR');
      assertNoSecrets(`${err.message}\n${err.stack ?? ''}`, 'us bars.get error');
      return true;
    },
  );

  // 3) Invalid/corrupt alertFile recovery & error paths do not leak secrets
  await assert.rejects(
    () => engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from: nowSec - 600, to: nowSec }),
    err => {
      assertNoSecrets(`${err.message}\n${err.stack ?? ''}`, 'spot bars.get error');
      return true;
    },
  );

  assertNoSecrets(JSON.stringify(logs), 'onLog entries');
});
