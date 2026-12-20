import test from 'node:test';
import assert from 'node:assert/strict';
import { cryptoBars, publicBook, stockBars } from '../feeds/public-prices.mjs';

test('S07-1: naverKorea drops null/string/NaN OHLCV rows without coercing null to 0', async t => {
  const from = Date.parse('2026-11-26T00:00:00+09:00') / 1000;
  const to = Date.parse('2026-11-26T15:30:00+09:00') / 1000;
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { localDateTime: '20261126090000', openPrice: 70000, highPrice: 70200, lowPrice: 69900, currentPrice: 70100, accumulatedTradingVolume: 100 },
    { localDateTime: '20261126090500', openPrice: 70100, highPrice: 70500, lowPrice: 70000, currentPrice: 70400, accumulatedTradingVolume: 250 },
    { localDateTime: '20261126091000', openPrice: null, highPrice: 70500, lowPrice: 70000, currentPrice: 70400, accumulatedTradingVolume: 300 },
    { localDateTime: '20261126091500', openPrice: 70400, highPrice: 70600, lowPrice: 70300, currentPrice: 70550, accumulatedTradingVolume: Number.NaN },
  ]));

  const res = await stockBars('kr', '005930', '15m', from, to);
  assert.equal(res.source, 'Npay 증권');
  assert.equal(res.bars.length, 1);
  assert.equal(res.bars[0].volume, 350);
});

test('S07-2: naverUS rejects null candleList so stockBars propagates primary Yahoo SyntaxError', async t => {
  const from = Date.parse('2026-11-25T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T23:59:59Z') / 1000;
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.startsWith('https://query1.finance.yahoo.com/')) return new Response('<html>bad</html>', { status: 200 });
    if (href.startsWith('https://ac.stock.naver.com/ac')) {
      return Response.json({ items: [{ nationCode: 'USA', code: 'AAPL', reutersCode: 'AAPL.O', typeCode: 'NASDAQ' }] });
    }
    return Response.json({ candleList: null });
  });

  await assert.rejects(stockBars('us', 'AAPL', '15m', from, to), err => err instanceof SyntaxError);
});

test('S07-3: cryptoBars(upbit) preserves null OHLCV fields without coercing to 0', async t => {
  const from = Date.parse('2026-11-26T00:00:00Z') / 1000;
  const to = Date.parse('2026-11-26T00:05:00Z') / 1000;
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { candle_date_time_utc: '2026-11-26T00:01:00', opening_price: null, high_price: 104, low_price: 97, trade_price: 101, candle_acc_trade_volume: null },
  ]));

  const bars = await cryptoBars('upbit', 'KRW-BTC', '1m', from, to);
  assert.deepEqual(bars, [{ time: from + 60, open: null, high: 104, low: 97, close: 101, volume: null }]);
});

test('S07-4: publicBook rejects null/malformed JSON while keeping both deepEqual and R15 message compatibility', async t => {
  for (const [market, symbol] of [['us', 'AAPL'], ['kr', '005930'], ['upbit', 'KRW-BTC'], ['spot', 'BTCUSDT'], ['crypto', 'BTCUSDT']]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json(null));
    await assert.rejects(publicBook(market, symbol), TypeError);
  }

  t.mock.method(globalThis, 'fetch', async () => Response.json([]));
  await assert.rejects(publicBook('upbit', 'KRW-BTC'), TypeError);

  t.mock.method(globalThis, 'fetch', async () => Response.json([{ orderbook_units: [] }]));
  const emptyUpbit = await publicBook('upbit', 'KRW-BTC');
  assert.deepEqual(emptyUpbit, { bids: [], asks: [], source: '업비트 호가' });
  assert.match(emptyUpbit.message, /비어 있습니다/);

  t.mock.method(globalThis, 'fetch', async () => Response.json({ bids: [], asks: [] }));
  const emptySpot = await publicBook('spot', 'BTCUSDT');
  assert.deepEqual(emptySpot, { bids: [], asks: [], source: 'Binance 현물 · 100호가' });
  assert.match(emptySpot.message, /비어 있습니다/);
});
