import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMarketEngine } from '../market-service.mjs';

function makeTempRanks(dir) {
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-25T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  return ranksFile;
}

function createTestEngine(t, { secrets = () => ({}) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-bars-quality-'));
  const ranksFile = makeTempRanks(dir);
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    secrets,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return engine;
}

function toKstStamp(epochSec) {
  return new Date((epochSec + 9 * 3600) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace(/[-T:]/g, '');
}

function toUpbitUtcStamp(epochSec) {
  return new Date(epochSec * 1000).toISOString().slice(0, 19);
}

function createBarsFetchMock({ baseMin, emptyBars = false, onRequest } = {}) {
  const t1 = baseMin - 120;
  const t2 = baseMin - 60;

  return async (url, init) => {
    const u = String(url);
    onRequest?.(u, init);

    if (u.includes('/exchangeInfo')) {
      return new Response(JSON.stringify({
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
              { filterType: 'PRICE_FILTER', tickSize: '0.05' },
              { filterType: 'LOT_SIZE', stepSize: '0.001' },
            ],
          },
        ],
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-mbx-used-weight-1m': '12',
        },
      });
    }

    if (u.includes('/klines')) {
      const payload = emptyBars ? [] : [
        [t1 * 1000, '100', '105', '99', '103', '10'],
        [t2 * 1000, '103', '108', '102', '107', '15'],
      ];
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-mbx-used-weight-1m': '2',
        },
      });
    }

    if (u.includes('api.upbit.com/v1/candles/')) {
      const payload = emptyBars ? [] : [
        {
          candle_date_time_utc: toUpbitUtcStamp(t2),
          opening_price: 130000000,
          high_price: 130500000,
          low_price: 129500000,
          trade_price: 130200000,
          candle_acc_trade_volume: 1.5,
        },
        {
          candle_date_time_utc: toUpbitUtcStamp(t1),
          opening_price: 129000000,
          high_price: 130100000,
          low_price: 128800000,
          trade_price: 130000000,
          candle_acc_trade_volume: 2.0,
        },
      ];
      return Response.json(payload);
    }

    if (u.includes('api.stock.naver.com/chart/domestic/item/')) {
      const payload = emptyBars ? [] : [
        {
          localDateTime: toKstStamp(t1),
          openPrice: 70000,
          highPrice: 70300,
          lowPrice: 69900,
          currentPrice: 70100,
          accumulatedTradingVolume: 1200,
        },
        {
          localDateTime: toKstStamp(t2),
          openPrice: 70100,
          highPrice: 70500,
          lowPrice: 70000,
          currentPrice: 70400,
          accumulatedTradingVolume: 1500,
        },
      ];
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-naver-upstream': 'public-chart',
        },
      });
    }

    if (u.includes('query1.finance.yahoo.com/v8/finance/chart/')) {
      const payload = emptyBars
        ? { chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } }
        : {
            chart: {
              result: [{
                timestamp: [t1, t2],
                indicators: {
                  quote: [{
                    open: [200, 201],
                    high: [202, 203],
                    low: [199, 200],
                    close: [201, 202.5],
                    volume: [1000, 1200],
                  }],
                },
              }],
            },
          };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-yahoo-request-id': 'mock-req-id',
        },
      });
    }

    if (u.includes('api.kiwoom.com/oauth2/token')) {
      return Response.json({
        token: 'mock-kiwoom-token',
        expires_dt: '20991231235959',
        return_code: 0,
      });
    }

    if (u.includes('api.kiwoom.com/api/dostk/chart')) {
      return new Response(JSON.stringify({
        return_code: 0,
        stk_min_pole_chart_qry: emptyBars ? [] : [
          {
            cntr_tm: toKstStamp(t1),
            open_pric: '70000',
            high_pric: '70400',
            low_pric: '69800',
            cur_prc: '70200',
            trde_qty: '900',
          },
          {
            cntr_tm: toKstStamp(t2),
            open_pric: '70200',
            high_pric: '70600',
            low_pric: '70100',
            cur_prc: '70500',
            trde_qty: '1100',
          },
        ],
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-kiwoom-trace': 'trace-123',
        },
      });
    }

    if (u.includes('data.alpaca.markets/v2/stocks/')) {
      return new Response(JSON.stringify({
        bars: emptyBars ? [] : [
          { t: new Date(t2 * 1000).toISOString(), o: 211, h: 213, l: 210, c: 212, v: 500 },
          { t: new Date(t1 * 1000).toISOString(), o: 210, h: 211.5, l: 209, c: 211, v: 400 },
        ],
      }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-ratelimit-remaining': '199',
        },
      });
    }

    throw new Error('Unexpected fetch URL in offline bars-quality test: ' + u);
  };
}

test('bars.get returns { bars, source, tick?, quality } with clean body fields and mode per market/key state', async t => {
  const baseMin = Math.floor(Date.now() / 60000) * 60;
  const from = baseMin - 300;
  const to = baseMin;
  let emptyBars = false;
  let secrets = {};

  t.mock.method(globalThis, 'fetch', (url, init) => createBarsFetchMock({ baseMin, emptyBars })(url, init));
  const engine = createTestEngine(t, { secrets: () => secrets });

  // 1) Crypto (Binance spot & futures) -> realtime + tick promoted cleanly
  const spotRes = await engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from, to });
  assert.deepEqual(Object.keys(spotRes).sort(), ['bars', 'quality', 'source', 'tick']);
  assert.equal(spotRes.source, 'Binance 현물');
  assert.equal(spotRes.tick, 0.01);
  assert.equal(spotRes.bars.length, 2);
  assert.deepEqual(spotRes.quality, { mode: 'realtime', sourceTime: spotRes.bars.at(-1).time });

  const futuresRes = await engine.call('bars.get', { market: 'crypto', symbol: 'ETHUSDT', interval: '1m', from, to });
  assert.deepEqual(Object.keys(futuresRes).sort(), ['bars', 'quality', 'source', 'tick']);
  assert.equal(futuresRes.source, 'Binance USDⓈ-M');
  assert.equal(futuresRes.tick, 0.05);
  assert.equal(futuresRes.quality.mode, 'realtime');

  // Upbit -> realtime without tick field
  const upbitRes = await engine.call('bars.get', { market: 'upbit', symbol: 'KRW-BTC', interval: '1m', from, to });
  assert.deepEqual(Object.keys(upbitRes).sort(), ['bars', 'quality', 'source']);
  assert.equal(Object.hasOwn(upbitRes, 'tick'), false);
  assert.equal(upbitRes.source, '업비트');
  assert.deepEqual(upbitRes.quality, { mode: 'realtime', sourceTime: upbitRes.bars.at(-1).time });

  // 2) Public kr/us without API keys -> delayed
  const krPublic = await engine.call('bars.get', { market: 'kr', symbol: '005930', interval: '1m', from, to });
  assert.deepEqual(Object.keys(krPublic).sort(), ['bars', 'quality', 'source']);
  assert.equal(krPublic.source, 'Npay 증권');
  assert.equal(krPublic.bars.length, 2);
  assert.deepEqual(krPublic.quality, {
    mode: 'delayed',
    sourceTime: krPublic.bars.at(-1).time,
    note: 'Npay 증권 공개 시세',
  });

  const usPublic = await engine.call('bars.get', { market: 'us', symbol: 'AAPL', interval: '1m', from, to });
  assert.deepEqual(Object.keys(usPublic).sort(), ['bars', 'quality', 'source']);
  assert.equal(usPublic.source, 'Yahoo Finance');
  assert.equal(usPublic.bars.length, 2);
  assert.deepEqual(usPublic.quality, {
    mode: 'delayed',
    sourceTime: usPublic.bars.at(-1).time,
    note: 'Yahoo Finance 공개 시세',
  });

  // 3) kr/us with broker API keys -> realtime
  secrets = {
    kiwoomAppKey: 'kiwoom-app',
    kiwoomSecretKey: 'kiwoom-secret',
    alpacaKeyId: 'alpaca-key',
    alpacaSecretKey: 'alpaca-secret',
    alpacaFeed: 'sip',
  };

  const krBroker = await engine.call('bars.get', { market: 'kr', symbol: '005930', interval: '1m', from, to });
  assert.deepEqual(Object.keys(krBroker).sort(), ['bars', 'quality', 'source']);
  assert.equal(krBroker.source, '키움');
  assert.equal(krBroker.bars.length, 2);
  assert.deepEqual(krBroker.quality, { mode: 'realtime', sourceTime: krBroker.bars.at(-1).time });

  const usBroker = await engine.call('bars.get', { market: 'us', symbol: 'AAPL', interval: '1m', from, to });
  assert.deepEqual(Object.keys(usBroker).sort(), ['bars', 'quality', 'source']);
  assert.equal(usBroker.source, 'Alpaca SIP');
  assert.equal(usBroker.bars.length, 2);
  assert.deepEqual(usBroker.quality, { mode: 'realtime', sourceTime: usBroker.bars.at(-1).time });

  // 4) Empty bars -> unavailable
  emptyBars = true;
  const emptyRes = await engine.call('bars.get', { market: 'us', symbol: 'AAPL', interval: '1m', from, to });
  assert.deepEqual(emptyRes, {
    bars: [],
    source: 'Alpaca SIP',
    quality: { mode: 'unavailable', note: '조회 구간에 시세가 없습니다.' },
  });
});

test('bars.get validates market, interval, and timestamp boundaries with INVALID_ARGUMENT', async t => {
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1;
    throw new Error('fetch should not be called on invalid arguments');
  });

  const engine = createTestEngine(t);

  const assertInvalid = (params, label) => assert.rejects(
    () => engine.call('bars.get', params),
    err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
    `Expected INVALID_ARGUMENT for ${label}`,
  );

  // Invalid market
  for (const market of ['invalid', '', null, undefined, 'toString', 'constructor', '__proto__', 123]) {
    await assertInvalid({ market, symbol: 'BTCUSDT', interval: '1m', from: 100, to: 200 }, `market=${String(market)}`);
  }

  // Invalid interval
  for (const interval of ['9999m', '0m', '25h', '1s', '2Y', '', null, undefined, 60]) {
    await assertInvalid({ market: 'spot', symbol: 'BTCUSDT', interval, from: 100, to: 200 }, `interval=${String(interval)}`);
  }

  // Invalid timestamp bounds: from >= to, negative timestamps, missing/empty/non-integer/out-of-range
  const badBounds = [
    ['from === to', { from: 1000, to: 1000 }],
    ['from > to', { from: 2000, to: 1000 }],
    ['negative from', { from: -1, to: 1000 }],
    ['negative from and to', { from: -100, to: -10 }],
    ['empty from string', { from: '', to: 1000 }],
    ['whitespace to string', { from: 100, to: '   ' }],
    ['null from', { from: null, to: 1000 }],
    ['undefined to', { from: 100, to: undefined }],
    ['fractional from', { from: 100.5, to: 200 }],
    ['NaN to', { from: 100, to: Number.NaN }],
    ['to > max', { from: 100, to: 8640000000001 }],
  ];

  for (const [label, bounds] of badBounds) {
    await assertInvalid({ market: 'spot', symbol: 'BTCUSDT', interval: '1m', ...bounds }, label);
  }

  assert.equal(fetchCalls, 0);
});

test('bars.get rejects with ABORTED without swallowing on pre-aborted and in-flight AbortSignal', async t => {
  const baseMin = Math.floor(Date.now() / 60000) * 60;
  const from = baseMin - 300;
  const to = baseMin;

  let fetchCalls = 0;
  let klinesStarted;
  let ignoreSignalCalls = 0;

  t.mock.method(globalThis, 'fetch', (url, init = {}) => {
    const u = String(url);
    fetchCalls += 1;

    if (u.includes('/exchangeInfo')) {
      return createBarsFetchMock({ baseMin })(url, init);
    }

    if (u.includes('/klines')) {
      return new Promise((_, reject) => {
        klinesStarted?.();
        const signal = init.signal;
        if (signal?.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        }, { once: true });
      });
    }

    if (u.includes('api.stock.naver.com/chart/domestic/item/')) {
      // Simulate an adapter/fetch promise that ignores signal; runWithSignal must still reject with ABORTED.
      ignoreSignalCalls += 1;
      return new Promise(() => {});
    }

    throw new Error('Unexpected fetch URL in abort test: ' + u);
  });

  const engine = createTestEngine(t);

  // 1) Pre-aborted signal rejects immediately without calling fetch
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => engine.call('bars.get', { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from, to }, { signal: preAborted.signal }),
    err => err?.code === 'ABORTED' && err?.status === 499,
  );
  assert.equal(fetchCalls, 0);

  // 2) In-flight abort during pending klines fetch rejects with ABORTED
  const inFlightController = new AbortController();
  const waitKlines = new Promise(resolve => {
    klinesStarted = resolve;
  });
  const pendingSpot = engine.call(
    'bars.get',
    { market: 'spot', symbol: 'BTCUSDT', interval: '1m', from, to },
    { signal: inFlightController.signal },
  );
  await waitKlines;
  inFlightController.abort();
  await assert.rejects(
    () => pendingSpot,
    err => err?.code === 'ABORTED' && err?.status === 499,
  );

  // 3) In-flight abort when underlying fetch never settles (does not swallow or hang)
  const stockController = new AbortController();
  const pendingKr = engine.call(
    'bars.get',
    { market: 'kr', symbol: '005930', interval: '1m', from, to },
    { signal: stockController.signal },
  );
  await Promise.resolve();
  stockController.abort();
  await assert.rejects(
    () => pendingKr,
    err => err?.code === 'ABORTED' && err?.status === 499,
  );
  assert.equal(ignoreSignalCalls, 1);
});
