import assert from 'node:assert/strict';
import test from 'node:test';
import { maekyungTrades, parseUpbit } from '../feeds/public-trades.mjs';

test('parseUpbit preserves >64-bit integer sequential_id as exact string without precision loss', () => {
  const rawId = '17325504000001234567';
  const maxU64Plus = '99999999999999999999';
  assert.notEqual(String(Number(rawId)), rawId);

  const payload = `[
    {"market":"KRW-BTC","timestamp":1732550400123,"trade_price":135000000,"trade_volume":0.0125,"ask_bid":"BID","sequential_id":${rawId}},
    {"market":"KRW-BTC","timestamp":1732550400000,"trade_price":134999000,"trade_volume":0.5,"ask_bid":"ASK","sequential_id":${maxU64Plus}}
  ]`;

  const parsed = parseUpbit(payload);
  assert.equal(parsed.length, 2);
  assert.strictEqual(parsed[0].sequential_id, rawId);
  assert.strictEqual(parsed[1].sequential_id, maxU64Plus);
  assert.strictEqual(parsed[0].trade_price, 135000000);
  assert.strictEqual(parsed[0].trade_volume, 0.0125);
  assert.strictEqual(parsed[0].timestamp, 1732550400123);
});

test('parseUpbit handles empty arrays, empty objects, and invalid JSON', () => {
  assert.deepEqual(parseUpbit('[]'), []);
  assert.deepEqual(parseUpbit('   [\n  ]\t'), []);
  assert.deepEqual(parseUpbit('{}'), {});
  assert.throws(() => parseUpbit(''), SyntaxError);
  assert.throws(() => parseUpbit('[{"sequential_id":17325504000001234567'), SyntaxError);
});

test('parseUpbit preserves numeric strings and numeric edge values without unwanted coercion', () => {
  const payload = JSON.stringify([
    {
      code: '005930',
      leadingZero: '0000123',
      formatted: '123,450.00',
      largeNumericText: '17325504000001234567',
      zeroNum: 0,
      tinySci: 1.25e-7,
      negNum: -42.5,
      sequential_id: 0,
    },
  ]);

  const [row] = parseUpbit(payload);
  assert.strictEqual(row.code, '005930');
  assert.strictEqual(row.leadingZero, '0000123');
  assert.strictEqual(row.formatted, '123,450.00');
  assert.strictEqual(row.largeNumericText, '17325504000001234567');
  assert.strictEqual(row.zeroNum, 0);
  assert.strictEqual(row.tinySci, 1.25e-7);
  assert.strictEqual(row.negNum, -42.5);
  assert.strictEqual(row.sequential_id, '0');
});

test('parseUpbit handles special characters, escapes, unicode, and special keys', () => {
  const payload =
    '[{"market":"KRW-ETH","note":"체결\\n\\t\\"quote\\" \\\\ slash \\u20AC ★ ₩","a/b:c":"v[1]{2}","sequential_id":17325504000001234567}]';

  const [row] = parseUpbit(payload);
  assert.strictEqual(row.note, '체결\n\t"quote" \\ slash € ★ ₩');
  assert.strictEqual(row['a/b:c'], 'v[1]{2}');
  assert.strictEqual(row.sequential_id, '17325504000001234567');
});

function mkPage({ isin = 'KR7005930003', day = '2026-11-26', label = '11.26', amp = '&amp;', tableHtml }) {
  return `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">${label} 15:30</a>
    <iframe src="/price/hourly?day=${day}${amp}stock_code=${isin}"></iframe>
    ${tableHtml}
  `;
}

function mkRow({ time, price, amount, volume }) {
  return `<tr>
    <td><span class="time">${time}</span></td>
    <td><span class="contract">${price}</span></td>
    <td><span class="amount">${amount}</span></td>
    <td><span class="volume">${volume}</span></td>
  </tr>`;
}

test('maekyungTrades parses comma-formatted price, quantity, volume and sorts reverse-chronological rows', () => {
  const isin = 'KR7005930003';
  const rowsHtml = [
    mkRow({ time: '15:20:05', price: '123,400', amount: '1,250', volume: '1,250,000' }),
    mkRow({ time: '10:05:00', price: '123,000', amount: '1,000', volume: '1,000' }),
    mkRow({ time: '10:05:00', price: '122,900', amount: '99', volume: '99' }),
    mkRow({ time: '09:00:01', price: '1,234.50', amount: '10', volume: '10' }),
  ].join('\n');

  const html = mkPage({
    isin,
    day: '2026-11-26',
    label: '11.26',
    amp: '&',
    tableHtml: `<table class="table-stock time line"><tbody>${rowsHtml}</tbody></table>`,
  });

  const parsed = maekyungTrades(html, isin);
  assert.deepEqual(parsed, [
    {
      time: Date.parse('2026-11-26T09:00:01+09:00') / 1000,
      price: 1234.5,
      qty: 10,
      id: '2026-11-26-0000000000000010',
    },
    {
      time: Date.parse('2026-11-26T10:05:00+09:00') / 1000,
      price: 122900,
      qty: 99,
      id: '2026-11-26-0000000000000099',
    },
    {
      time: Date.parse('2026-11-26T10:05:00+09:00') / 1000,
      price: 123000,
      qty: 1000,
      id: '2026-11-26-0000000000001000',
    },
    {
      time: Date.parse('2026-11-26T15:20:05+09:00') / 1000,
      price: 123400,
      qty: 1250,
      id: '2026-11-26-0000000001250000',
    },
  ]);
});

test('maekyungTrades ignores empty tables, missing tables, and unrelated tables', () => {
  const isin = 'KR7005930003';
  const unrelatedRow = mkRow({ time: '11:00:00', price: '100,000', amount: '5', volume: '50' });

  assert.deepEqual(
    maekyungTrades(mkPage({ isin, tableHtml: '<table class="table-stock time line "></table>' }), isin),
    [],
  );
  assert.deepEqual(
    maekyungTrades(mkPage({ isin, tableHtml: '<table class="table-stock time line"><tbody>   </tbody></table>' }), isin),
    [],
  );
  assert.deepEqual(
    maekyungTrades(mkPage({ isin, tableHtml: `<table class="other">${unrelatedRow}</table>` }), isin),
    [],
  );
});

test('maekyungTrades ignores HTML noise rows and enforces metadata consistency', () => {
  const isin = 'KR7005930003';
  const noiseAndValid = `
    <table class="table-stock time line " data-role="ticks">
      <thead><tr><th>체결시각</th><th>체결가</th><th>체결량</th><th>누적거래량</th></tr></thead>
      <tbody>
        <tr><td colspan="4" class="empty">장중 체결 내역</td></tr>
        <!-- <tr><td><span class="time">12:00:00</span></td></tr> -->
        ${mkRow({ time: '99:99:99', price: '123,400', amount: '10', volume: '100' })}
        ${mkRow({ time: '13:00:00', price: '0', amount: '10', volume: '100' })}
        ${mkRow({ time: '13:00:01', price: '-', amount: '10', volume: '100' })}
        ${mkRow({ time: '13:00:02', price: '123,400', amount: '0', volume: '100' })}
        ${mkRow({ time: '13:00:03', price: '123,400', amount: '50', volume: '49' })}
        ${mkRow({ time: '13:00:04', price: '123,400', amount: '10', volume: '9,007,199,254,740,992' })}
        <tr><td><span class="time">13:00:05</span></td><td><span class="contract">123,400</span></td></tr>
        ${mkRow({ time: '13:05:10', price: '123,400', amount: '1,250', volume: '25,000' })}
      </tbody>
    </table>
  `;

  const validHtml = mkPage({ isin, tableHtml: noiseAndValid });
  const parsed = maekyungTrades(validHtml, isin);
  assert.deepEqual(parsed, [
    {
      time: Date.parse('2026-11-26T13:05:10+09:00') / 1000,
      price: 123400,
      qty: 1250,
      id: '2026-11-26-0000000000025000',
    },
  ]);

  assert.deepEqual(maekyungTrades(validHtml, 'KR7000660001'), []);
  assert.deepEqual(maekyungTrades(mkPage({ isin, label: '11.25', tableHtml: noiseAndValid }), isin), []);
  assert.deepEqual(maekyungTrades(validHtml.replace("var stock_code = 'KR7005930003';", ''), isin), []);
});
