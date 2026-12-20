import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';
import { aggregate, resample } from '../feeds/public-prices.mjs';
import { screenCutoff, screenValues } from '../feeds/screener.mjs';
import { timeframe } from '../src/markets.js';

const utc = iso => Date.parse(iso) / 1000;

test('aggregate and resample return empty arrays for empty bar inputs', () => {
  assert.deepEqual(aggregate([], 300), []);
  for (const market of ['crypto', 'kr', 'us']) {
    for (const code of ['5m', '15m', '1h', 'D']) {
      assert.deepEqual(resample([], timeframe(code), market, 0, utc('2026-12-01T00:00Z')), []);
    }
  }
});

test('aggregate merges consecutive monotonic buckets and handles volume nulls, NaN highs, and non-monotonic order', () => {
  const input = [
    { time: 300, open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: 360, open: 11, high: 15, low: 8, close: 14, volume: 250 },
    { time: 600, open: 14, high: 16, low: 13, close: 15, volume: 50 },
    { time: 660, open: 15, high: 17, low: 14, close: 16, volume: null },
    { time: 900, open: 16, high: 18, low: 15, close: 17, volume: 20 },
    { time: 960, open: 17, high: NaN, low: 12, close: 13, volume: 30 },
  ];
  const snapshot = structuredClone(input);

  const out = aggregate(input, 300);
  assert.deepEqual(input, snapshot);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { time: 300, open: 10, high: 15, low: 8, close: 14, volume: 350 });
  assert.deepEqual(out[1], { time: 600, open: 14, high: 17, low: 13, close: 16, volume: undefined });
  assert.equal(out[2].time, 900);
  assert.ok(Number.isNaN(out[2].high));
  assert.equal(out[2].low, 12);
  assert.equal(out[2].close, 13);
  assert.equal(out[2].volume, 50);

  // aggregate only merges adjacent bars sharing a bucket without sorting out-of-order bars.
  const nonMonotonic = [
    { time: 600, open: 1, high: 2, low: 1, close: 2, volume: 10 },
    { time: 300, open: 3, high: 4, low: 3, close: 4, volume: 20 },
    { time: 660, open: 5, high: 6, low: 5, close: 6, volume: 30 },
  ];
  assert.deepEqual(
    aggregate(nonMonotonic, 300).map(b => b.time),
    [600, 300, 600],
  );
});

test('resample buckets across crypto, kr, and us for 5m, 15m, 1h, and D frames', () => {
  // crypto: UTC aligned for intraday and daily
  const cryptoBars = [
    { time: utc('2026-11-25T00:00Z'), open: 100, high: 102, low: 99, close: 101, volume: 1 },
    { time: utc('2026-11-25T00:04Z'), open: 101, high: 105, low: 100, close: 104, volume: 2 },
    { time: utc('2026-11-25T00:07Z'), open: 104, high: 106, low: 103, close: 105, volume: 3 },
    { time: utc('2026-11-25T00:20Z'), open: 105, high: 108, low: 104, close: 107, volume: 4 },
    { time: utc('2026-11-25T01:05Z'), open: 107, high: 110, low: 106, close: 109, volume: 5 },
  ];
  assert.deepEqual(
    resample(cryptoBars, timeframe('5m'), 'crypto', utc('2026-11-25T00:00Z'), utc('2026-11-25T02:00Z')).map(b => [b.time, b.close, b.volume]),
    [
      [utc('2026-11-25T00:00Z'), 104, 3],
      [utc('2026-11-25T00:05Z'), 105, 3],
      [utc('2026-11-25T00:20Z'), 107, 4],
      [utc('2026-11-25T01:05Z'), 109, 5],
    ],
  );
  assert.deepEqual(
    resample(cryptoBars, timeframe('15m'), 'crypto', utc('2026-11-25T00:00Z'), utc('2026-11-25T02:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-25T00:00Z'), 6],
      [utc('2026-11-25T00:15Z'), 4],
      [utc('2026-11-25T01:00Z'), 5],
    ],
  );
  assert.deepEqual(
    resample(cryptoBars, timeframe('1h'), 'crypto', utc('2026-11-25T00:00Z'), utc('2026-11-25T02:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-25T00:00Z'), 10],
      [utc('2026-11-25T01:00Z'), 5],
    ],
  );
  assert.deepEqual(
    resample(cryptoBars, timeframe('D'), 'crypto', utc('2026-11-25T00:00Z'), utc('2026-11-25T00:00Z')),
    [{ time: utc('2026-11-25T00:00Z'), open: 100, high: 110, low: 99, close: 109, volume: 15 }],
  );

  // kr: KST session boundaries at 08:00 (23:00Z), 09:00 (00:00Z), 15:30 (06:30Z)
  const krBars = [
    { time: utc('2026-11-24T23:50Z'), open: 50, high: 51, low: 49, close: 50, volume: 10 }, // 08:50 KST
    { time: utc('2026-11-25T00:00Z'), open: 50, high: 52, low: 50, close: 51, volume: 20 }, // 09:00 KST
    { time: utc('2026-11-25T00:10Z'), open: 51, high: 53, low: 51, close: 52, volume: 30 }, // 09:10 KST
    { time: utc('2026-11-25T06:20Z'), open: 52, high: 54, low: 52, close: 53, volume: 40 }, // 15:20 KST
    { time: utc('2026-11-25T06:35Z'), open: 53, high: 55, low: 53, close: 54, volume: 50 }, // 15:35 KST
  ];
  assert.deepEqual(
    resample(krBars, timeframe('5m'), 'kr', utc('2026-11-24T23:00Z'), utc('2026-11-25T07:00Z')).map(b => b.time),
    [
      utc('2026-11-24T23:50Z'),
      utc('2026-11-25T00:00Z'),
      utc('2026-11-25T00:10Z'),
      utc('2026-11-25T06:20Z'),
      utc('2026-11-25T06:35Z'),
    ],
  );
  assert.deepEqual(
    resample(krBars, timeframe('15m'), 'kr', utc('2026-11-24T23:00Z'), utc('2026-11-25T07:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-24T23:45Z'), 10],
      [utc('2026-11-25T00:00Z'), 50],
      [utc('2026-11-25T06:15Z'), 40],
      [utc('2026-11-25T06:30Z'), 50],
    ],
  );
  assert.deepEqual(
    resample(krBars, timeframe('1h'), 'kr', utc('2026-11-24T23:00Z'), utc('2026-11-25T07:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-24T23:00Z'), 10], // 08:00-09:00 KST pre-session
      [utc('2026-11-25T00:00Z'), 50], // 09:00-10:00 KST regular session
      [utc('2026-11-25T06:00Z'), 40], // 15:00-15:30 KST regular close
      [utc('2026-11-25T06:30Z'), 50], // 15:30+ KST after-hours
    ],
  );
  assert.deepEqual(
    resample(krBars, timeframe('D'), 'kr', utc('2026-11-24T00:00Z'), utc('2026-11-25T00:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-24T00:00Z'), 10],
      [utc('2026-11-25T00:00Z'), 140],
    ],
  );

  // us: winter EST (UTC-5) and summer EDT (UTC-4), session cuts 04:00, 09:30, 16:00 ET
  const usWinterBars = [
    { time: utc('2026-11-25T14:20Z'), open: 200, high: 201, low: 199, close: 200, volume: 10 }, // 09:20 EST
    { time: utc('2026-11-25T14:30Z'), open: 200, high: 203, low: 200, close: 202, volume: 20 }, // 09:30 EST
    { time: utc('2026-11-25T14:40Z'), open: 202, high: 204, low: 201, close: 203, volume: 30 }, // 09:40 EST
    { time: utc('2026-11-25T15:20Z'), open: 203, high: 205, low: 202, close: 204, volume: 40 }, // 10:20 EST
    { time: utc('2026-11-25T15:35Z'), open: 204, high: 206, low: 203, close: 205, volume: 50 }, // 10:35 EST
  ];
  assert.deepEqual(
    resample(usWinterBars, timeframe('5m'), 'us', utc('2026-11-25T14:00Z'), utc('2026-11-25T16:00Z')).map(b => b.time),
    [
      utc('2026-11-25T14:20Z'),
      utc('2026-11-25T14:30Z'),
      utc('2026-11-25T14:40Z'),
      utc('2026-11-25T15:20Z'),
      utc('2026-11-25T15:35Z'),
    ],
  );
  assert.deepEqual(
    resample(usWinterBars, timeframe('15m'), 'us', utc('2026-11-25T14:00Z'), utc('2026-11-25T16:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-25T14:15Z'), 10],
      [utc('2026-11-25T14:30Z'), 50],
      [utc('2026-11-25T15:15Z'), 40],
      [utc('2026-11-25T15:30Z'), 50],
    ],
  );
  assert.deepEqual(
    resample(usWinterBars, timeframe('1h'), 'us', utc('2026-11-25T14:00Z'), utc('2026-11-25T16:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-11-25T14:00Z'), 10], // 09:00 EST premarket
      [utc('2026-11-25T14:30Z'), 90], // 09:30-10:30 EST
      [utc('2026-11-25T15:30Z'), 50], // 10:30-11:30 EST
    ],
  );

  // Summer EDT (UTC-4): 09:30 EDT = 13:30Z
  const usSummerBars = [
    { time: utc('2026-07-08T13:25Z'), open: 10, high: 11, low: 10, close: 10, volume: 1 },
    { time: utc('2026-07-08T13:35Z'), open: 10, high: 12, low: 10, close: 12, volume: 2 },
    { time: utc('2026-07-08T14:25Z'), open: 12, high: 13, low: 11, close: 13, volume: 3 },
  ];
  assert.deepEqual(
    resample(usSummerBars, timeframe('1h'), 'us', utc('2026-07-08T13:00Z'), utc('2026-07-08T14:00Z')).map(b => [b.time, b.volume]),
    [
      [utc('2026-07-08T13:00Z'), 1],
      [utc('2026-07-08T13:30Z'), 5],
    ],
  );
  assert.deepEqual(
    resample(usSummerBars, timeframe('D'), 'us', utc('2026-07-08T00:00Z'), utc('2026-07-08T00:00Z')).map(b => [b.time, b.volume]),
    [[utc('2026-07-08T00:00Z'), 6]],
  );
});

test('resample clamps inclusively to [from, to] and filters out NaN/invalid timestamps', () => {
  const from = utc('2026-11-25T00:05Z');
  const to = utc('2026-11-25T00:15Z');
  const bars = [
    { time: utc('2026-11-25T00:04Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 }, // bucket 00:00 < from
    { time: NaN, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: undefined, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: Infinity, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: utc('2026-11-25T00:05Z'), open: 2, high: 2, low: 2, close: 2, volume: 2 }, // bucket 00:05 == from
    { time: utc('2026-11-25T00:17Z'), open: 3, high: 3, low: 3, close: 3, volume: 3 }, // bucket 00:15 == to
    { time: utc('2026-11-25T00:20Z'), open: 4, high: 4, low: 4, close: 4, volume: 4 }, // bucket 00:20 > to
  ];
  assert.deepEqual(
    resample(bars, timeframe('5m'), 'crypto', from, to),
    [
      { time: utc('2026-11-25T00:05Z'), open: 2, high: 2, low: 2, close: 2, volume: 2 },
      { time: utc('2026-11-25T00:15Z'), open: 3, high: 3, low: 3, close: 3, volume: 3 },
    ],
  );
});

test('screenCutoff handles intraday and daily boundaries across exchanges', () => {
  // Intraday frames do not apply the +4h stock-daily shift.
  assert.equal(screenCutoff('us', '1h', utc('2026-11-25T14:45Z')), utc('2026-11-25T14:30Z'));
  assert.equal(screenCutoff('us', '15m', utc('2026-11-25T14:44Z')), utc('2026-11-25T14:30Z'));
  assert.equal(screenCutoff('kr', '1h', utc('2026-11-25T06:40Z')), utc('2026-11-25T06:30Z'));
  assert.equal(screenCutoff('crypto', '15m', utc('2026-11-25T00:14:59Z')), utc('2026-11-25T00:00Z'));

  // Daily frames apply +4h local shift only to kr and us.
  assert.equal(screenCutoff('kr', 'D', utc('2026-11-25T10:59:59Z')), utc('2026-11-25T00:00Z'));
  assert.equal(screenCutoff('kr', 'D', utc('2026-11-25T11:00:00Z')), utc('2026-11-26T00:00Z'));
  assert.equal(screenCutoff('us', 'D', utc('2026-11-25T00:59:59Z')), utc('2026-11-24T00:00Z'));
  assert.equal(screenCutoff('us', 'D', utc('2026-11-25T01:00:00Z')), utc('2026-11-25T00:00Z'));
  assert.equal(screenCutoff('crypto', 'D', utc('2026-11-25T23:59:59Z')), utc('2026-11-25T00:00Z'));
  assert.equal(screenCutoff('crypto', 'D', utc('2026-11-26T00:00:00Z')), utc('2026-11-26T00:00Z'));
});

test('screenValues covers insufficient bars, RSI edge cases, RVOL baseline, and NaN/zero volumes', () => {
  assert.deepEqual(screenValues([], 100), { error: '완료된 봉 없음' });
  assert.deepEqual(screenValues([{ time: 100, close: 10, volume: 10 }], 100), { error: '완료된 봉 없음' });

  const makeBars = (count, closeAt = i => 100 + i, volumeAt = () => 10) =>
    Array.from({ length: count }, (_, time) => ({ time, close: closeAt(time), volume: volumeAt(time) }));

  // 14 bars: insufficient for both RSI (needs 15) and RVOL (needs 21)
  const r14 = screenValues(makeBars(14), 100);
  assert.equal(r14.rsi, null);
  assert.equal(r14.relativeVolume, null);
  assert.match(r14.detail, /확정 14봉.*RSI에 15봉 필요.*거래량 배수에 21봉 필요/);

  // 15 bars: valid RSI, insufficient for RVOL
  const r15 = screenValues(makeBars(15), 100);
  assert.equal(r15.rsi, 100);
  assert.equal(r15.relativeVolume, null);
  assert.match(r15.detail, /확정 15봉.*거래량 배수에 21봉 필요/);

  // 22 complete bars + 1 forming candle excluded (time >= bucket): bar 0 is outside the 20-bar baseline
  const falling = makeBars(23, i => 200 - i, i => (i === 21 ? 30 : i === 0 ? 999 : 10));
  falling[22].close = 9999; // forming bar at bucket=22 must be ignored
  falling[22].volume = 9999;
  const rFall = screenValues(falling, 22);
  assert.deepEqual(rFall, { barTime: 21, close: 179, rsi: 0, relativeVolume: 3 });

  // Mixed closes give interior RSI (0 < rsi < 100) and flat closes yield 100
  const mixed = makeBars(21, i => 100 + (i % 2 === 0 ? 2 : -1), () => 10);
  const rMixed = screenValues(mixed, 21);
  assert.ok(rMixed.rsi > 0 && rMixed.rsi < 100);
  assert.equal(rMixed.relativeVolume, 1);
  assert.equal('detail' in rMixed, false);

  const flat = makeBars(21, () => 100, () => 10);
  assert.equal(screenValues(flat, 21).rsi, 100);

  // NaN close triggers RSI calculation error detail when >= 15 bars
  const nanClose = makeBars(21, i => (i === 20 ? NaN : 100 + i), () => 10);
  const rNanClose = screenValues(nanClose, 21);
  assert.equal(rNanClose.rsi, null);
  assert.equal(rNanClose.relativeVolume, 1);
  assert.match(rNanClose.detail, /확정 21봉 · RSI 계산 불가/);

  // Zero-volume baseline -> relativeVolume null; zero current volume against positive baseline -> 0
  const zeroBaseline = makeBars(21, i => 100 + i, i => (i === 20 ? 50 : 0));
  const rZeroBase = screenValues(zeroBaseline, 21);
  assert.equal(rZeroBase.relativeVolume, null);
  assert.match(rZeroBase.detail, /거래량 누락 또는 평균 0/);

  const zeroCurrent = makeBars(21, i => 100 + i, i => (i === 20 ? 0 : 10));
  const rZeroCurr = screenValues(zeroCurrent, 21);
  assert.equal(rZeroCurr.relativeVolume, 0);
  assert.equal('detail' in rZeroCurr, false);

  // NaN, negative, or missing volume in prior window or current bar -> null relativeVolume
  for (const badVol of [NaN, -1, undefined, null]) {
    const badPrior = makeBars(21, i => 100 + i, i => (i === 5 ? badVol : 10));
    assert.equal(screenValues(badPrior, 21).relativeVolume, null);

    const badLast = makeBars(21, i => 100 + i, i => (i === 20 ? badVol : 10));
    assert.equal(screenValues(badLast, 21).relativeVolume, null);
  }
});

test('readNasdaqBook normalizes valid levels, ignores malformed payloads, and handles failures & abort signals offline', async () => {
  const sent = [], books = [], errors = [];
  const socket = new Duplex({
    read() {},
    write(chunk, _encoding, done) {
      sent.push(chunk.toString());
      done();
    },
  });
  const key = 'db-test-secret-ABCDE';
  const cram = 'nonce123';
  readNasdaqBook(socket, 'MSFT', key, book => books.push(book), err => errors.push(err));

  socket.push('cram=' + cram + '\n');
  socket.push('success=1|session_id=1\n');
  socket.push('success=0|err=bad_key\n');
  socket.push('{malformed-json\n');
  socket.push(JSON.stringify({ msg: 'heartbeat' }) + '\n');
  socket.push(JSON.stringify({
    levels: [
      { bid_px: '410.50', bid_sz: '100', ask_px: 410.75, ask_sz: 200 },
      { bid_px: '0', bid_sz: '50', ask_px: '410.80', ask_sz: '15' },
      { bid_px: '410.40', bid_sz: 0, ask_px: '-1', ask_sz: '10' },
      { bid_px: 'NaN', bid_sz: '10', ask_px: '410.90', ask_sz: '-5' },
      { bid_px: '410.30', bid_sz: '25', ask_px: '411.00', ask_sz: 'bad' },
    ],
  }) + '\n');
  socket.push(JSON.stringify({ err: 'rate limit' }) + '\n');
  socket.push(null);
  await once(socket, 'end');

  const expectedHash = createHash('sha256').update(cram + '|' + key).digest('hex');
  assert.equal(sent[0], `auth=${expectedHash}-ABCDE|dataset=XNAS.ITCH|encoding=json|pretty_px=1|heartbeat_interval_s=15\n`);
  assert.equal(sent[1], 'schema=mbp-10|stype_in=raw_symbol|symbols=MSFT\nstart_session=0\n');
  assert.deepEqual(books, [
    {
      bids: [[410.5, 100], [410.3, 25]],
      asks: [[410.75, 200], [410.8, 15]],
    },
  ]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /Databento 인증 실패/);
  assert.equal(errors[1], 'Databento · rate limit');

  // Pre-aborted signal destroys socket immediately without reading lines.
  const preAborted = new AbortController();
  preAborted.abort();
  const s1 = new Duplex({ read() {}, write(_c, _e, d) { d(); } });
  const b1 = [], e1 = [];
  readNasdaqBook(s1, 'NVDA', key, book => b1.push(book), err => e1.push(err), { signal: preAborted.signal });
  assert.equal(s1.destroyed, true);
  assert.deepEqual(b1, []);
  assert.deepEqual(e1, []);

  // Mid-stream abort destroys socket and ignores subsequent lines.
  const midAbort = new AbortController();
  const s2 = new Duplex({ read() {}, write(_c, _e, d) { d(); } });
  const b2 = [], e2 = [];
  readNasdaqBook(s2, 'NVDA', key, book => b2.push(book), err => e2.push(err), { signal: midAbort.signal });
  s2.push(JSON.stringify({ levels: [{ bid_px: '100', bid_sz: '1', ask_px: '101', ask_sz: '2' }] }) + '\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(b2.length, 1);
  midAbort.abort();
  s2.push(JSON.stringify({ levels: [{ bid_px: '102', bid_sz: '3', ask_px: '103', ask_sz: '4' }] }) + '\n');
  await once(s2, 'close');
  assert.equal(s2.destroyed, true);
  assert.equal(b2.length, 1);
  assert.deepEqual(e2, []);
});
