import assert from 'node:assert/strict';
import test from 'node:test';
import { createMarketFeed, groupRows, unseenPrints } from '../src/market-data.js';
import { aggregate } from '../feeds/public-prices.mjs';
import { maekyungTrades, nasdaqTrades, parseUpbit, publicTrades } from '../feeds/public-trades.mjs';

const request = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };
const seed = { time: 1680, open: 100, high: 101, low: 99, close: 100, volume: 100 };

test('stock candles keep per-minute volume and true OHLC', () => {
  const bars = [seed, { ...seed, time: 1740, open: 100, high: 104, low: 98, close: 102, volume: 7 }];
  assert.deepEqual(aggregate(bars, 300), [{ time: 1500, open: 100, high: 104, low: 98, close: 102, volume: 107 }]);
});

test('two identical actual fills survive a snapshot and are not counted again', () => {
  const cursor = { time: -Infinity, counts: new Map() };
  const fill = { price: 100, qty: 5, time: 7200 };
  assert.equal(unseenPrints([fill, fill], cursor).length, 2);
  assert.equal(unseenPrints([fill, fill], cursor).length, 0);
  assert.equal(unseenPrints([fill, fill, fill, { ...fill, time: 7201 }], cursor).length, 2);
});

test('Nasdaq uses the reported trading date and New York DST, Upbit keeps exact trade IDs', () => {
  const page = date => ({ lastUpdateInfo: ['Data last updated ' + date + ' 06:30 PM ET.'],
    tradeDetailTable: { rows: [{ time: '18:29:00', price: '$350.12', shareVolume: '1,200' }] } });
  const [summer] = nasdaqTrades(page('Aug 17, 2026'), true);
  const [winter] = nasdaqTrades(page('Nov 24, 2026'), true);
  assert.equal(summer.time, Date.parse('2026-08-17T22:29:00Z') / 1000);
  assert.deepEqual(winter, { price: 350.12, qty: 1200, time: Date.parse('2026-11-24T23:29:00Z') / 1000 });
  assert.equal(parseUpbit('{"sequential_id":17955676997990001}').sequential_id, '17955676997990001');
});

function sideVolumes(bar) {
  return bar.cells.reduce(([bid, ask], cell) => [bid + cell.bidVol, ask + cell.askVol], [0, 0]);
}

test('Korean prints retain same-second fills and require a matching symbol and date', () => {
  const isin = 'KR7005930003';
  const row = volume => '<tr><td><span class="time">10:04:03</span></td><td><span class="contract">170,000</span></td><td><span class="amount">3</span></td><td><span class="volume">' + volume + '</span></td></tr>';
  const html = `var stock_code = '${isin}'; <a id="stock_day">11.25 10:04</a><iframe src="/price/hourly?day=2026-11-25&stock_code=${isin}"></iframe>
    <table class="table-stock time line ">${row(106)}${row(103)}</table><table>${row(999)}</table>`;
  const rows = maekyungTrades(html, isin);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].id < rows[1].id);
  assert.equal(rows[0].time, Date.parse('2026-11-25T01:04:03Z') / 1000);
  assert.equal(rows[0].price, 170000);
  assert.deepEqual(maekyungTrades(html.replace('11.25', '11.24'), isin), []);
  assert.deepEqual(maekyungTrades(html, 'KR7000660001'), []);
});

test('public Korean footprint counts directional prints and resets inference across missing volume', async t => {
  const req = { exchange: 'kr', symbol: '069500', interval: '1m' };
  const trades = [[100,1],[100,2],[105,3],[105,4],[100,5],[95,9],[95,10],[100,11]].map(([price, volume]) =>
    ({ time: 1700, price, qty: 1, tickSize: 5, id: '2026-11-25-' + String(volume).padStart(16, '0') }));
  const client = {
    async getPrints() { return { prints: trades, source: '매경 공개 체결' }; },
  };
  let bars;
  const feed = createMarketFeed({ client, onFootprints: b => { bars = b; }, onStatus() {} });
  feed.select(req);
  const release = feed.subscribeBars(req, () => {});
  t.after(release);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sideVolumes(bars[0]), [1, 3]);
  assert.equal(bars[0].rowSize, 5);
  assert.equal(bars[0].tradeCount, 4);
});

test('crypto history stops at a known ID and never bridges missing Binance pages', async t => {
  const urls = [];
  let gap = false;
  t.mock.method(globalThis, 'fetch', async url => {
    const params = new URL(url).searchParams;
    urls.push(params);
    const start = params.has('fromId') ? +params.get('fromId') - Number(gap) : 5000;
    return Response.json(Array.from({length: 1000}, (_, i) => ({a: start + i, T: 1700, p: '10', q: '1', m: false})));
  });
  const rows = await publicTrades('spot', 'BTCUSDT', '4555');
  assert.equal(rows.length, 2000);
  assert.equal(rows[0].id, 4000);
  assert.equal(urls.length, 2);
  gap = true;
  const partial = await publicTrades('spot', 'BTCUSDT');
  assert.equal(partial.length, 1000);
  assert.equal(partial[0].id, 5000);
});

test('refresh keeps the stream, seeded volume and both sides of the footprint', async () => {
  const streams = [];
  let footprints;
  let refreshed = 0;
  let recent = [];
  let status;
  const client = {
    async getPrints() { return { prints: recent, source: 'Binance USDⓈ-M' }; },
    subscribeTrades(_params, callbacks) {
      const stream = {
        closed: false,
        open() { callbacks.onOpen?.(); },
        trade(time, price, qty, side, id) { callbacks.onTrades?.([{ time, price, qty, side, id }]); },
        close() { this.closed = true; },
      };
      streams.push(stream);
      return { close() { stream.closed = true; } };
    },
  };
  const feed = createMarketFeed({ client, onFootprints: bars => { footprints = bars; }, onStatus: text => { status = text; }, onBarChanged() {} });
  feed.select(request);
  const first = [];
  const second = [];
  const release = feed.subscribeBars(request, bar => first.push(bar), { seedFrom: seed });
  const [stream] = streams;
  stream.open();
  await new Promise(resolve => setImmediate(resolve));
  stream.trade(1700, 100.04, 3, 'ask', 1);
  feed.subscribeBars(request, bar => second.push(bar), { seedFrom: seed, onResync: () => refreshed++ });
  release();
  recent = [{ time: 1700, id: 1, price: 100.04, qty: 3, side: 'ask' }];
  stream.open();
  stream.trade(1710, 99.99, 2, 'bid', 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(streams.length, 1);
  assert.ok(!stream.closed);
  assert.equal(refreshed, 1);
  assert.equal(first.length, 1);
  assert.equal(second.at(-1).volume, 105);
  assert.equal(footprints.length, 1);
  const bar = footprints[0];
  for (const multiplier of [1, 2, 5, 10]) {
    const grouped = groupRows(bar, multiplier);
    assert.deepEqual(sideVolumes(grouped), [2, 3]);
    assert.equal(grouped.tradeCount, 2);
    assert.equal(grouped.delta, 1);
    assert.equal(grouped.maxDelta, 3);
    assert.equal(grouped.close, 99.99);
  }
  stream.trade(1740, 101, 4, 'ask', 3);
  assert.equal(second.at(-1).volume, 4);
  assert.equal(footprints.reduce((sum, item) => sum + item.delta, 0), 5);
  recent = [
    { time: 1740, id: 3, price: 101, qty: 4, side: 'ask' },
    { time: 1745, id: 4, price: 101, qty: 7, side: 'bid' },
    { time: 1746, id: 5, price: 101, qty: 3, side: 'ask' },
  ];
  stream.open();
  stream.trade(1746, 101, 3, 'ask', 5);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sideVolumes(footprints.at(-1)), [7, 7]);
  assert.equal(footprints.at(-1).tradeCount, 3);
  recent = [{ time: 1850, id: 50, price: 101, qty: 11, side: 'bid' }];
  stream.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(footprints.length, 1);
  assert.equal(footprints[0].delta, -11);
  assert.match(status, /재집계/);
  recent = [{ time: 1851, id: 51, price: 101, qty: 2, side: 'ask' }];
  stream.trade(1852, 101, 5, 'bid', 52);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(footprints[0].delta, -14);
  assert.equal(footprints[0].tradeCount, 3);
  feed.select({ ...request, symbol: 'ETHUSDT' });
  stream.trade(1750, 102, 10, 'ask');
  assert.equal(stream.closed, true);
  assert.deepEqual(footprints, []);
});
