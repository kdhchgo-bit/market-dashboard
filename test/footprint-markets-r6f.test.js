import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { compareIds, createMarketFeed } from '../src/market-data.js';
import { createFootprintProcessor } from '../feeds/orderflow.mjs';
import { maekyungTrades, nasdaqTrades, parseUpbit, publicTrades } from '../feeds/public-trades.mjs';

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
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

function makeMaekyungHtml({ isin, day, label, rows }) {
  const trs = rows.map(r => `<tr>
    <td><span class="time">${r.time}</span></td>
    <td><span class="contract">${r.price}</span></td>
    <td><span class="amount">${r.amount}</span></td>
    <td><span class="volume">${r.volume}</span></td>
  </tr>`).join('\n');
  return `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">${label} 15:30</a>
    <iframe src="/price/hourly?day=${day}&amp;stock_code=${isin}"></iframe>
    <table class="table-stock time line"><tbody>${trs}</tbody></table>
  `;
}

// ============================================================================
// 1. spot (Binance Spot microsecond trades + compareIds)
// ============================================================================

test('spot: compareIds orders numeric strings, BigInts, mixed types, and microsecond-ordered spot trades', () => {
  assert.equal(compareIds('9', '10'), -1);
  assert.equal(compareIds('10', '9'), 1);
  assert.equal(compareIds(9007199254740993n, 9007199254740994n), -1);
  assert.equal(compareIds(9007199254740993n, '9007199254740993'), 0);
  assert.equal(compareIds(100, '99'), 1);

  const processor = createFootprintProcessor({
    market: 'spot',
    interval: '1m',
    detectIdGap: true,
  });

  const baseSec = 1_700_000_040;
  // Microsecond-precision timestamps within the same second + string IDs '9' -> '10'
  const r1 = processor.processLiveTrades([
    { time: baseSec + 0.000123, price: 65000.5, qty: 0.25, side: 'ask', id: '9' },
    { time: baseSec + 0.000456, price: 65000.5, qty: 0.75, side: 'bid', id: '10' },
  ]);

  assert.equal(r1.footprints.length, 1);
  assert.equal(r1.footprints[0].tradeCount, 2);
  assert.equal(r1.footprints[0].delta, -0.5);
  assert.equal(processor.getLastPrintId(), '10');

  // Out-of-order / duplicate microsecond tick with older ID is dropped
  const rDup = processor.processLiveTrades([
    { time: baseSec + 0.000456, price: 65000.5, qty: 1.0, side: 'ask', id: '10' },
  ]);
  assert.equal(rDup.footprints[0].tradeCount, 2);

  // ID gap on spot (10 -> 12) restarts footprint when detectIdGap is enabled
  const rGap = processor.processLiveTrades([
    { time: baseSec + 0.000789, price: 65001.0, qty: 0.4, side: 'ask', id: '12' },
  ]);
  assert.equal(rGap.footprints.length, 1);
  assert.equal(rGap.footprints[0].tradeCount, 1);
  assert.equal(rGap.footprints[0].close, 65001.0);
});

test('spot: publicTrades(spot) fetches Binance Spot aggTrades and createMarketFeed recovers microsecond ID gaps', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    assert.ok(href.includes('api.binance.com/api/v3/aggTrades'), `Expected binanceSpot endpoint, got ${href}`);
    return Response.json([
      { a: 1001, p: '64000.00', q: '0.5', T: 1700000000123, m: false },
      { a: 1002, p: '64001.00', q: '0.25', T: 1700000000456, m: true },
    ]);
  });

  const fetched = await publicTrades('spot', 'BTCUSDT');
  assert.deepEqual(fetched, [
    { time: 1700000000.123, price: 64000, qty: 0.5, side: 'ask', id: 1001 },
    { time: 1700000000.456, price: 64001, qty: 0.25, side: 'bid', id: 1002 },
  ]);

  let latestFootprints = [];
  let streamCb;
  const getPrintsCalls = [];
  const statuses = [];

  const feed = createMarketFeed({
    client: {
      async getPrints(params) {
        getPrintsCalls.push(params);
        if (params.since === '10') {
          return {
            prints: [
              { time: 1700000000.0003, price: 64002, qty: 0.2, side: 'ask', id: '11' },
            ],
          };
        }
        return { prints: [] };
      },
      subscribeTrades(_params, callbacks) {
        streamCb = callbacks;
        return { close() {} };
      },
    },
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus(msg) {
      statuses.push(msg);
    },
  });

  const release = feed.subscribeBars({ exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  streamCb.onTrades([
    { time: 1700000000.0001, price: 64000, qty: 0.5, side: 'ask', id: '9' },
    { time: 1700000000.0002, price: 64001, qty: 0.3, side: 'ask', id: '10' },
  ]);
  assert.equal(latestFootprints[0].tradeCount, 2);

  // Gap from '10' -> '12' triggers recoverTrades which fills '11' without restarting
  streamCb.onTrades([
    { time: 1700000000.0004, price: 64003, qty: 0.4, side: 'bid', id: '12' },
  ]);
  await flushMicrotasks();

  assert.equal(getPrintsCalls.length, 2);
  assert.equal(getPrintsCalls[1].since, '10');
  assert.equal(latestFootprints[0].tradeCount, 4);
  assert.equal(statuses.some(s => s.includes('체결 공백 이후 재집계')), false);

  release();
  feed.stop();
});

// ============================================================================
// 2. upbit (KRW-BTC live WS trade ingestion + sequential_id continuity)
// ============================================================================

test('upbit: parseUpbit & publicTrades(upbit) preserve 64-bit sequential_id for KRW-BTC', async t => {
  const rawJson = '[{"sequential_id":9007199254740995,"timestamp":1700000002000,"trade_price":130000000,"trade_volume":0.01,"ask_bid":"ASK"},{"sequential_id":9007199254740993,"timestamp":1700000001000,"trade_price":129990000,"trade_volume":0.02,"ask_bid":"BID"}]';
  const parsed = parseUpbit(rawJson);
  assert.equal(parsed[0].sequential_id, '9007199254740995');
  assert.equal(parsed[1].sequential_id, '9007199254740993');

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    assert.ok(href.includes('api.upbit.com/v1/trades/ticks?market=KRW-BTC'), `Expected upbit ticks endpoint, got ${href}`);
    return new Response(rawJson, { status: 200 });
  });

  const rows = await publicTrades('upbit', 'KRW-BTC');
  assert.deepEqual(rows, [
    { time: 1700000001, price: 129990000, qty: 0.02, side: 'ask', id: '9007199254740993' },
    { time: 1700000002, price: 130000000, qty: 0.01, side: 'bid', id: '9007199254740995' },
  ]);
});

test('upbit: KRW-BTC live WS ingestion and sequential_id continuity / discontinuity recovery', async () => {
  let latestFootprints = [];
  const statuses = [];
  let streamCb;
  let recoveryMode = 'continuous';

  const feed = createMarketFeed({
    client: {
      async getPrints(params) {
        assert.equal(params.market, 'upbit');
        assert.equal(params.symbol, 'KRW-BTC');
        if (!params.since) return { prints: [] };
        if (recoveryMode === 'continuous') {
          return {
            prints: [
              { time: 1700000002, price: 130010000, qty: 0.5, side: 'ask', id: '9007199254740994' },
              { time: 1700000003, price: 130020000, qty: 0.25, side: 'bid', id: '9007199254740995' },
            ],
          };
        }
        // Discontinuous: no tick with id <= previousId ('9007199254740995')
        return {
          prints: [
            { time: 1700000010, price: 130050000, qty: 1.0, side: 'ask', id: '9007199254741999' },
          ],
        };
      },
      subscribeTrades(_params, callbacks) {
        streamCb = callbacks;
        return { close() {} };
      },
    },
    onFootprints(bars) {
      latestFootprints = bars;
    },
    onStatus(msg) {
      statuses.push(msg);
    },
  });

  const release = feed.subscribeBars({ exchange: 'upbit', symbol: 'KRW-BTC', interval: '1m' }, () => {});
  streamCb.onOpen();
  await flushMicrotasks();

  // Live WS ingestion with non-1-step sequential_id should NOT trigger REST gap recovery on upbit
  streamCb.onTrades([
    { time: 1700000001, price: 130000000, qty: 0.1, side: 'ask', id: '9007199254740993' },
    { time: 1700000002, price: 130010000, qty: 0.5, side: 'ask', id: '9007199254740994' },
  ]);
  assert.equal(latestFootprints.length, 1);
  assert.equal(latestFootprints[0].tradeCount, 2);

  // Reconnect with continuous overlap (includes 9007199254740994 <= previousId) preserves footprint
  recoveryMode = 'continuous';
  streamCb.onOpen();
  await flushMicrotasks();
  assert.equal(latestFootprints[0].tradeCount, 3);
  assert.equal(statuses.some(s => s.includes('체결 공백 이후 재집계')), false);

  // Reconnect with discontinuous recovery (all IDs > previousId) restarts footprint
  recoveryMode = 'discontinuous';
  streamCb.onOpen();
  await flushMicrotasks();
  assert.equal(latestFootprints.length, 1);
  assert.equal(latestFootprints[0].tradeCount, 1);
  assert.equal(latestFootprints[0].close, 130050000);
  assert.equal(statuses.some(s => s.includes('체결 공백 이후 재집계')), true);

  release();
  feed.stop();
});

// ============================================================================
// 3. kr (sampleOnly: true status emission, YYYY-MM-DD-N ID ordering, unsigned trade handling)
// ============================================================================

test('kr: emits sampleOnly: true on engine backfill status and orders YYYY-MM-DD-N IDs', async () => {
  assert.equal(compareIds('2026-11-28-9', '2026-11-28-10'), -1);
  assert.equal(compareIds('2026-11-28-10', '2026-11-28-9'), 1);
  assert.equal(compareIds('2026-11-27-9999', '2026-11-28-1'), -1);

  const backfillStatuses = [];
  let footprintCb;
  const feed = createMarketFeed({
    useEngineFootprint: true,
    client: {
      async backfillFootprint() {
        return { state: 'completed', progress: 1, fetchedTicks: 5, sampleOnly: false };
      },
      subscribeFootprint(_params, callbacks) {
        footprintCb = callbacks;
        return { close() {} };
      },
    },
    onBackfillStatus(ev) {
      backfillStatuses.push(ev);
    },
  });

  const release = feed.subscribeBars({ exchange: 'kr', symbol: '005930', interval: '1m' }, () => {});
  await flushMicrotasks();

  assert.ok(backfillStatuses.length >= 1);
  assert.equal(backfillStatuses[0].sampleOnly, true);

  footprintCb.onFootprint({
    type: 'backfill',
    state: 'running',
    progress: 0.5,
    fetchedTicks: 2,
    sampleOnly: false,
  });
  assert.equal(backfillStatuses.at(-1).sampleOnly, true);

  release();
  feed.stop();
});

test('kr: publicTrades(kr) + orderflow + market-data handle YYYY-MM-DD-N ordering and unsigned trades', async t => {
  const isin = 'KR7005930003';
  const html = makeMaekyungHtml({
    isin,
    day: '2026-11-28',
    label: '11.28',
    rows: [
      { time: '10:00:04', price: '70,100', amount: '4', volume: '114' },
      { time: '10:00:03', price: '70,200', amount: '5', volume: '110' },
      { time: '10:00:02', price: '70,200', amount: '5', volume: '105' },
      { time: '10:00:01', price: '70,000', amount: '100', volume: '100' },
    ],
  });

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.includes('kospi_code.mst.zip')) {
      return new Response(makeKrZip('kospi_code.mst', [makeMstLine('005930', isin, 'SAMSUNG ELEC', 'ST')]), { status: 200 });
    }
    if (href.includes('kosdaq_code.mst.zip')) {
      return new Response(makeKrZip('kosdaq_code.mst', []), { status: 200 });
    }
    if (href.includes('konex_code.mst.zip')) {
      return new Response(makeKrZip('konex_code.mst', []), { status: 200 });
    }
    if (href.includes('stock.mk.co.kr/price/home/' + isin)) {
      return new Response(html, { status: 200 });
    }
    throw new Error('Unexpected fetch: ' + href);
  });

  const parsed = maekyungTrades(html, isin);
  assert.deepEqual(parsed.map(r => r.id), [
    '2026-11-28-0000000000000100',
    '2026-11-28-0000000000000105',
    '2026-11-28-0000000000000110',
    '2026-11-28-0000000000000114',
  ]);
  assert.equal(parsed.every(r => r.side === undefined), true);

  const fetched = await publicTrades('kr', '005930');
  assert.equal(fetched.length, 4);

  // orderflow processPublicPrints: first unsigned trade establishes baseline (excluded),
  // up-tick sets 'ask', same-price inherits 'ask', down-tick sets 'bid'.
  const processor = createFootprintProcessor({ market: 'kr', interval: '1m' });
  const res = processor.processPublicPrints(fetched);
  assert.equal(res.updates.length, 3);
  assert.equal(res.footprints.length, 1);
  assert.equal(res.footprints[0].tradeCount, 3);
  const totalAsk = res.footprints[0].cells.reduce((s, c) => s + c.askVol, 0);
  const totalBid = res.footprints[0].cells.reduce((s, c) => s + c.bidVol, 0);
  assert.equal(totalAsk, 10); // 5 + 5
  assert.equal(totalBid, 4);

  // createMarketFeed kr polling fallback: non-padded YYYY-MM-DD-N ordering + unsigned exclusion status
  let feedBars = [];
  let lastStatus = '';
  const feed = createMarketFeed({
    client: {
      async getPrints() {
        return {
          prints: [
            { time: 1_700_000_000, price: 70000, qty: 9, id: '2026-11-28-9' },
            { time: 1_700_000_001, price: 70100, qty: 1, id: '2026-11-28-10' },
            { time: 1_700_000_002, price: 70100, qty: 2, id: '2026-11-28-12' },
          ],
          source: '매일경제 지연 체결 표본',
        };
      },
    },
    onFootprints(bars) {
      feedBars = bars;
    },
    onStatus(msg) {
      lastStatus = msg;
    },
  });

  const release = feed.subscribeBars({ exchange: 'kr', symbol: '005930', interval: '1m' }, () => {});
  await flushMicrotasks();

  assert.equal(feedBars.length, 1);
  assert.equal(feedBars[0].tradeCount, 2); // ...-9 excluded as unsigned initial tick; ...-10 and ...-12 included
  assert.ok(lastStatus.includes('미분류 제외'));

  release();
  feed.stop();
});

// ============================================================================
// 4. us (sampleOnly: true status emission, Nasdaq delayed trades)
// ============================================================================

test('us: emits sampleOnly: true on engine backfill status', async () => {
  const backfillStatuses = [];
  let footprintCb;
  const feed = createMarketFeed({
    useEngineFootprint: true,
    client: {
      async backfillFootprint() {
        return { state: 'completed', progress: 1, fetchedTicks: 10 };
      },
      subscribeFootprint(_params, callbacks) {
        footprintCb = callbacks;
        return { close() {} };
      },
    },
    onBackfillStatus(ev) {
      backfillStatuses.push(ev);
    },
  });

  const release = feed.subscribeBars({ exchange: 'us', symbol: 'AAPL', interval: '1m' }, () => {});
  await flushMicrotasks();

  assert.ok(backfillStatuses.length >= 1);
  assert.equal(backfillStatuses[0].sampleOnly, true);

  footprintCb.onFootprint({
    type: 'backfill',
    state: 'completed',
    progress: 1,
    fetchedTicks: 10,
  });
  assert.equal(backfillStatuses.at(-1).sampleOnly, true);

  release();
  feed.stop();
});

test('us: nasdaqTrades, publicTrades(us), orderflow, and market-data process Nasdaq delayed trades', async t => {
  const nasdaqPayload = {
    data: {
      message: ['Updated Nov 27, 2026'],
      rows: [
        { time: '10:00:02 AM', price: '$200.20', shareVolume: '30' },
        { time: '10:00:01 AM', price: '$200.30', shareVolume: '20' },
        { time: '10:00:01 AM', price: '$200.30', shareVolume: '20' },
        { time: '10:00:00 AM', price: '$200.00', shareVolume: '10' },
      ],
    },
  };

  // Extended hours payload check
  const extParsed = nasdaqTrades({
    lastUpdateInfo: ['Last updated Nov 27, 2026'],
    tradeDetailTable: {
      rows: [
        { nlsTime: '04:05:00 PM', nlsPrice: '$201.50', nlsShareVolume: '15' },
      ],
    },
  }, true);
  assert.equal(extParsed.length, 1);
  assert.equal(extParsed[0].price, 201.5);
  assert.equal(extParsed[0].qty, 15);

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    assert.ok(href.includes('api.nasdaq.com/api/quote/AAPL/'), `Expected Nasdaq endpoint, got ${href}`);
    if (href.includes('extended-trading')) {
      return Response.json({
        data: {
          lastUpdateInfo: nasdaqPayload.data.message,
          tradeDetailTable: {
            rows: nasdaqPayload.data.rows.map(r => ({
              nlsTime: r.time,
              nlsPrice: r.price,
              nlsShareVolume: r.shareVolume,
            })),
          },
        },
      });
    }
    return Response.json(nasdaqPayload);
  });

  const delayed = await publicTrades('us', 'AAPL');
  assert.equal(delayed.length, 4);
  assert.deepEqual(delayed.map(r => r.price), [200, 200.3, 200.3, 200.2]);

  // orderflow processPublicPrints preserves duplicate prints in the same second via unseenPrints
  const processor = createFootprintProcessor({ market: 'us', interval: '1m' });
  const r1 = processor.processPublicPrints(delayed);
  assert.equal(r1.footprints.length, 1);
  assert.equal(r1.footprints[0].tradeCount, 3); // 1st trade excluded (unsigned); both 200.30 prints + 200.20 print included
  // Re-polling identical snapshot produces no duplicate ticks
  const r2 = processor.processPublicPrints(delayed);
  assert.equal(r2.updates.length, 0);
  assert.equal(r2.footprints[0].tradeCount, 3);

  // createMarketFeed us polling fallback emits Nasdaq status & footprints
  let feedBars = [];
  let lastStatus = '';
  const feed = createMarketFeed({
    client: {
      async getPrints() {
        return { prints: delayed, source: 'Nasdaq 최근 체결 표본' };
      },
    },
    onFootprints(bars) {
      feedBars = bars;
    },
    onStatus(msg) {
      lastStatus = msg;
    },
  });

  const release = feed.subscribeBars({ exchange: 'us', symbol: 'AAPL', interval: '1m' }, () => {});
  await flushMicrotasks();

  assert.equal(feedBars.length, 1);
  assert.equal(feedBars[0].tradeCount, 3);
  assert.ok(lastStatus.includes('Nasdaq 최근 체결 표본'));
  assert.ok(lastStatus.includes('미분류 제외'));

  release();
  feed.stop();
});
