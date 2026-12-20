import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreener, screenCutoff, screenValues } from '../feeds/screener.mjs';

test('daily scans include the stock session once extended trading ends in its local timezone', () => {
  const utc = iso => Date.parse(iso) / 1000;
  const cases = [
    ['us','2026-11-25T01:00Z','2026-11-25T00:00Z'],
    ['us','2026-07-08T00:00Z','2026-07-08T00:00Z'],
    ['kr','2026-11-25T11:00Z','2026-11-26T00:00Z'],
    ['spot','2026-11-25T00:00Z','2026-11-25T00:00Z'],
  ];
  for (const [exchange, close, nextLabel] of cases) {
    assert.equal(screenCutoff(exchange, 'D', utc(close) - 1), utc(nextLabel) - 86400);
    assert.equal(screenCutoff(exchange, 'D', utc(close)), utc(nextLabel));
  }
});

test('screener uses completed candles and excludes the measured bar from its volume baseline', () => {
  const bars = Array.from({ length: 22 }, (_, time) => ({
    time, close: 10 + time, volume: time === 20 ? 40 : 10,
  }));
  bars[21].close = 1;
  bars[21].volume = 10000;
  const row = screenValues(bars, 21);
  assert.deepEqual(row, { barTime: 20, close: 30, rsi: 100, relativeVolume: 4 });
  assert.equal(screenValues(bars.slice(0, 14), 21).rsi, null);
  assert.match(screenValues(bars.slice(0, 4), 21).detail, /확정 4봉.*15봉.*21봉/);
  assert.equal(screenValues(bars.slice(1), 21).relativeVolume, null);
  bars[0].volume = null;
  assert.equal(screenValues(bars, 21).relativeVolume, null);
  assert.ok(screenValues([], 21).error);
});

test('simultaneous screeners share provider reads and a failed symbol leaves adjacent rows available', async () => {
  const calls = [];
  let active = 0, peak = 0;
  const page = createScreener(async (exchange, symbol) => {
    calls.push(symbol);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (symbol === calls[0]) throw Error('공급처 대기');
    return { source: exchange, bars: [{ time: 0, close: 10, volume: 1 }] };
  });
  const args = { group: 'kr', interval: 'D', offset: '0' };
  const [first, duplicate] = await Promise.all([page(args), page(args)]);
  assert.equal(calls.length, 6);
  assert.equal(peak, 3);
  assert.equal(first.items[0].error, '공급처 대기');
  assert.equal(first.items[1].close, 10);
  assert.deepEqual(first.items, duplicate.items);
  assert.equal(first.next, 6);
  await assert.rejects(page({ ...args, asOf: 'bogus' }), /조회 시각/);
});
