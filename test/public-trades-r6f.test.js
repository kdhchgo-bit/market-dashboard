import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { maekyungTrades, nasdaqTrades, parseUpbit, publicTrades } from '../feeds/public-trades.mjs';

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

function mkMaekyungPage({ isin = 'KR7005930003', day = '2026-11-26', label = '11.26', tableHtml }) {
  return `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">${label} 15:30</a>
    <iframe src="/price/hourly?day=${day}&amp;stock_code=${isin}"></iframe>
    ${tableHtml}
  `;
}

function mkMaekyungRow({ time, price, amount, volume }) {
  return `<tr>
    <td><span class="time">${time}</span></td>
    <td><span class="contract">${price}</span></td>
    <td><span class="amount">${amount}</span></td>
    <td><span class="volume">${volume}</span></td>
  </tr>`;
}

test('publicTrades rejects unsupported market instead of routing to binanceFutures', async t => {
  let fetchCalled = false;
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalled = true;
    return Response.json([]);
  });

  await assert.rejects(
    publicTrades('unknown', 'BTCUSDT'),
    /Unsupported market: unknown/,
  );
  await assert.rejects(
    publicTrades('', 'BTCUSDT'),
    /Unsupported market:/,
  );
  assert.equal(fetchCalled, false);
});

test('publicTrades(kr) supports since filtering by Maekyung ID and unix timestamp', async t => {
  const isin = 'KR7005930003';
  const html = mkMaekyungPage({
    isin,
    day: '2026-11-26',
    label: '11.26',
    tableHtml: `<table class="table-stock time line"><tbody>
      ${mkMaekyungRow({ time: '10:02:00', price: '70,200', amount: '5', volume: '115' })}
      ${mkMaekyungRow({ time: '10:01:00', price: '70,100', amount: '10', volume: '110' })}
      ${mkMaekyungRow({ time: '10:00:00', price: '70,000', amount: '100', volume: '100' })}
    </tbody></table>`,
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

  const all = await publicTrades('kr', '005930');
  assert.equal(all.length, 3);

  const byId = await publicTrades('kr', '005930', '2026-11-26-0000000000000100');
  assert.deepEqual(byId.map(r => r.id), [
    '2026-11-26-0000000000000110',
    '2026-11-26-0000000000000115',
  ]);

  const cutoff = Date.parse('2026-11-26T10:01:00+09:00') / 1000;
  const byTime = await publicTrades('kr', '005930', String(cutoff));
  assert.deepEqual(byTime.map(r => r.price), [70200]);
});

test('publicTrades(us) supports since filtering and tolerates null/malformed JSON payloads', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    status: { rCode: 200 },
    data: {
      message: ['Data last updated Nov 24, 2026 11:00 AM ET.'],
      rows: [
        { time: '10:30:02 AM', price: '$102.00', shareVolume: '30' },
        { time: '10:30:01 AM', price: '$101.00', shareVolume: '20' },
        { time: '10:30:00 AM', price: '$100.00', shareVolume: '10' },
      ],
      lastUpdateInfo: ['Data last updated Nov 24, 2026 06:30 PM ET.'],
      tradeDetailTable: {
        rows: [
          { time: '18:30:02', price: '$102.00', shareVolume: '30' },
          { time: '18:30:01', price: '$101.00', shareVolume: '20' },
          { time: '18:30:00', price: '$100.00', shareVolume: '10' },
        ],
      },
    },
  }));

  const all = await publicTrades('us', 'AAPL');
  assert.equal(all.length, 3);

  const filtered = await publicTrades('us', 'AAPL', String(all[1].time));
  assert.deepEqual(filtered, [all[2]]);

  // Null / malformed top-level Nasdaq payload must return [] instead of throwing
  t.mock.method(globalThis, 'fetch', async () => Response.json(null));
  assert.deepEqual(await publicTrades('us', 'AAPL'), []);

  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: { bCodeMessage: 'invalid' }, data: {} }));
  assert.deepEqual(await publicTrades('us', 'AAPL'), []);
});

test('nasdaqTrades and maekyungTrades reject malformed dates, clocks, and non-string/non-array inputs', () => {
  assert.deepEqual(nasdaqTrades({ message: ['Data last updated Foo 99, 2026'], rows: [{ time: '10:00:00 AM', price: '10', shareVolume: '1' }] }, false), []);
  assert.deepEqual(nasdaqTrades({ message: ['Data last updated Nov 24, 2026'], rows: { bad: true } }, false), []);
  assert.deepEqual(nasdaqTrades({
    message: ['Data last updated Nov 24, 2026'],
    rows: [
      null,
      { time: '25:00:00', price: '10', shareVolume: '1' },
      { time: '13:00:00 PM', price: '10', shareVolume: '1' },
      { time: '10:00:00 AM', price: 'Infinity', shareVolume: '1' },
      { time: '10:00:00 AM', price: '10', shareVolume: '1' },
    ],
  }, false).length, 1);

  assert.deepEqual(maekyungTrades(null, 'KR7005930003'), []);
  assert.deepEqual(maekyungTrades('<html></html>', null), []);
});

test('parseUpbit only stringifies numeric sequential_id and preserves null/string values', () => {
  const parsed = parseUpbit('[{"sequential_id":9007199254740993},{"sequential_id":null},{"sequential_id":"123"}]');
  assert.strictEqual(parsed[0].sequential_id, '9007199254740993');
  assert.strictEqual(parsed[1].sequential_id, null);
  assert.strictEqual(parsed[2].sequential_id, '123');
});

test('cryptoPage and publicTrades handle non-array payloads, malformed rows, side normalization, and non-numeric since', async t => {
  // Upbit non-array payload
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'bad' } }));
  assert.deepEqual(await publicTrades('upbit', 'KRW-BTC'), []);

  // Upbit malformed rows & unknown ask_bid -> side: undefined
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([
    null,
    { timestamp: 1732550401000, trade_price: 100, trade_volume: 1, ask_bid: 'UNKNOWN', sequential_id: 2 },
    { timestamp: 1732550400000, trade_price: -1, trade_volume: 1, ask_bid: 'BID', sequential_id: 1 },
    { timestamp: 1732550400000, trade_price: 100, trade_volume: 1, ask_bid: 'BID', sequential_id: null },
  ]), { status: 200 }));
  const upbitRows = await publicTrades('upbit', 'KRW-BTC');
  assert.deepEqual(upbitRows, [
    { time: 1732550401, price: 100, qty: 1, side: undefined, id: '2' },
  ]);

  // Binance non-array payload
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code: -1121, msg: 'Invalid symbol.' }));
  assert.deepEqual(await publicTrades('spot', 'BTCUSDT'), []);

  // Binance malformed rows, non-boolean m -> side: undefined, and non-numeric since does not throw
  t.mock.method(globalThis, 'fetch', async () => Response.json(
    Array.from({ length: 1000 }, (_, i) => i === 0
      ? { a: 1000, T: 1732550400000, p: '95000', q: '0.1' }
      : { a: 1000 + i, T: 1732550400000, p: '95000', q: '0.1', m: i % 2 === 0 }),
  ));
  // With non-numeric since ('abc'), should not throw BigInt SyntaxError; stops on gap/empty page 2
  const spotRows = await publicTrades('spot', 'BTCUSDT', 'abc');
  assert.equal(spotRows.length, 1000);
  assert.strictEqual(spotRows[0].side, undefined);
  assert.strictEqual(spotRows[1].side, 'ask');
  assert.strictEqual(spotRows[2].side, 'bid');
});
