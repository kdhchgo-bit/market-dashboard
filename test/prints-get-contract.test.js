import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { createMarketEngine } from '../market-service.mjs';

function createRanksData() {
  return {
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  };
}

function makeTempDir(prefix = 'market-desk-prints-contract-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function registerCleanup(t, dir, engine) {
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

function createTestEngine(t, dir) {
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
  return engine;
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

function buildMaekyungHtml({ isin, day = '2026-11-26', label = '11.26', rows = [] }) {
  const body = rows.map(({ time, price, amount, volume }) => `
    <tr>
      <td><span class="time">${time}</span></td>
      <td><span class="contract">${price}</span></td>
      <td><span class="amount">${amount}</span></td>
      <td><span class="volume">${volume}</span></td>
    </tr>
  `).join('');
  return `
    <script>var stock_code = '${isin}';</script>
    <a id="stock_day">${label} 15:30</a>
    <iframe src="/price/hourly?day=${day}&amp;stock_code=${isin}"></iframe>
    <table class="table-stock time line"><tbody>${body}</tbody></table>
  `;
}

function upbitTicksPayload(items) {
  // Emit unquoted 64-bit integer literals for sequential_id to verify parseUpbit raw token preservation.
  const entries = items.map(({ timestampMs, price, volume, askBid, sequentialId }) => (
    `{"timestamp":${timestampMs},"trade_price":${price},"trade_volume":${volume},"ask_bid":${JSON.stringify(askBid)},"sequential_id":${sequentialId}}`
  ));
  return `[${entries.join(',')}]`;
}

test('1. prints.get since validation (/^\\d{1,20}$/) rejects malformed values with INVALID_ARGUMENT and accepts valid 20-digit string', async t => {
  const dir = makeTempDir();
  let fetchCalls = 0;
  const seenUrls = [];

  t.mock.method(globalThis, 'fetch', async url => {
    fetchCalls += 1;
    seenUrls.push(String(url));
    if (String(url).includes('api.upbit.com/v1/trades/ticks')) {
      return new Response(upbitTicksPayload([
        {
          timestampMs: 1795608000000,
          price: 135000000,
          volume: 0.25,
          askBid: 'BID',
          sequentialId: '17956080000000000001',
        },
      ]), { status: 200 });
    }
    throw new Error('Unexpected fetch URL: ' + url);
  });

  const engine = createTestEngine(t, dir);

  const invalidSinceValues = [
    'abc',
    '-1',
    '123456789012345678901', // 21 digits
    12.5,
    '',
    ' 123',
    true,
    { id: '1' },
  ];

  for (const since of invalidSinceValues) {
    await assert.rejects(
      () => engine.call('prints.get', { market: 'upbit', symbol: 'KRW-BTC', since }),
      err => err?.code === 'INVALID_ARGUMENT' && err?.status === 400,
      `Expected INVALID_ARGUMENT for since=${JSON.stringify(since)}`,
    );
  }
  assert.equal(fetchCalls, 0, 'invalid since values must fail before issuing any fetch');

  const valid20Digit = '17956080000000000001';
  const res = await engine.call('prints.get', {
    market: 'upbit',
    symbol: 'KRW-BTC',
    since: valid20Digit,
  });

  assert.equal(fetchCalls, 1);
  assert.equal(seenUrls.length, 1);
  assert.equal(res.source, '업비트');
  assert.equal(res.prints.length, 1);
  assert.strictEqual(res.prints[0].id, valid20Digit);
  assert.equal(res.quality.mode, 'realtime');
  assert.equal(res.quality.sideInferred, false);
});

test('2. prints.get preserves Upbit 64-bit sequential_id strings accurately and filters with BigInt', async t => {
  const dir = makeTempDir();
  const baseTsMs = 1795608000000;
  const page1Newest = 17956080000000000500n;
  const page1Oldest = 17956080000000000001n;

  // Build 500 Upbit ticks (newest first) from ...00500 down to ...00001.
  // Note: Number('17956080000000000001') === Number('17956080000000000000') in IEEE-754 float64,
  // so only BigInt comparison can distinguish these 64-bit sequential_id values accurately.
  const fullPage1Items = Array.from({ length: 500 }, (_, idx) => ({
    timestampMs: baseTsMs + (500 - idx) * 100,
    price: 135000000 + (500 - idx),
    volume: 0.01,
    askBid: idx % 2 === 0 ? 'BID' : 'ASK',
    sequentialId: (page1Newest - BigInt(idx)).toString(),
  }));

  const requestedUrls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(String(url));
    requestedUrls.push(u);
    if (u.hostname === 'api.upbit.com' && u.pathname === '/v1/trades/ticks') {
      const cursor = u.searchParams.get('cursor');
      if (!cursor) {
        return new Response(upbitTicksPayload(fullPage1Items), { status: 200 });
      }
      if (cursor === page1Oldest.toString()) {
        // Include boundary/overlapping IDs (>= cursor) plus strictly older IDs (< cursor).
        // publicTrades must filter with BigInt(t.id) < BigInt(before) and keep only the older 2.
        return new Response(upbitTicksPayload([
          { timestampMs: baseTsMs + 20, price: 135000002, volume: 0.02, askBid: 'ASK', sequentialId: '17956080000000000002' },
          { timestampMs: baseTsMs + 10, price: 135000001, volume: 0.03, askBid: 'BID', sequentialId: '17956080000000000001' },
          { timestampMs: baseTsMs, price: 135000000, volume: 0.04, askBid: 'ASK', sequentialId: '17956080000000000000' },
          { timestampMs: baseTsMs - 10, price: 134999999, volume: 0.05, askBid: 'BID', sequentialId: '17956079999999999999' },
        ]), { status: 200 });
      }
    }
    throw new Error('Unexpected fetch URL: ' + u.toString());
  });

  const engine = createTestEngine(t, dir);

  // Case A: since === page1Oldest -> BigInt(before) <= BigInt(since) stops after 1 page.
  const exactBoundary = await engine.call('prints.get', {
    market: 'upbit',
    symbol: 'KRW-BTC',
    since: page1Oldest.toString(),
  });
  assert.equal(requestedUrls.length, 1);
  assert.equal(requestedUrls[0].searchParams.get('cursor'), null);
  assert.equal(exactBoundary.prints.length, 500);
  assert.strictEqual(exactBoundary.prints[0].id, '17956080000000000001');
  assert.strictEqual(exactBoundary.prints.at(-1).id, '17956080000000000500');
  assert.ok(exactBoundary.prints.every(row => typeof row.id === 'string'));

  // Case B: since === page1Oldest - 1n -> BigInt distinguishes 17956080000000000000 < 17956080000000000001
  // (unlike IEEE-754 Number), fetches page 2 with cursor, and filters overlapping rows with BigInt.
  requestedUrls.length = 0;
  const olderSince = await engine.call('prints.get', {
    market: 'upbit',
    symbol: 'KRW-BTC',
    since: '17956080000000000000',
  });
  assert.equal(requestedUrls.length, 2);
  assert.equal(requestedUrls[0].searchParams.get('cursor'), null);
  assert.equal(requestedUrls[1].searchParams.get('cursor'), '17956080000000000001');
  assert.equal(olderSince.prints.length, 502);
  assert.strictEqual(olderSince.prints[0].id, '17956079999999999999');
  assert.strictEqual(olderSince.prints[1].id, '17956080000000000000');
  assert.strictEqual(olderSince.prints[2].id, '17956080000000000001');
  assert.strictEqual(olderSince.prints.at(-1).id, '17956080000000000500');

  // Case C: 19-digit since ('9999999999999999999') vs 20-digit before ('10000000000000000000')
  // Lexicographic string comparison would wrongly treat '1000...' <= '9999...'; BigInt compares numerically.
  const dir2 = makeTempDir();
  const page19Boundary = 10000000000000000000n;
  const page19Newest = page19Boundary + 499n;
  const boundaryItems = Array.from({ length: 500 }, (_, idx) => ({
    timestampMs: baseTsMs + (500 - idx) * 100,
    price: 135000000,
    volume: 0.01,
    askBid: 'BID',
    sequentialId: (page19Newest - BigInt(idx)).toString(),
  }));
  const urls2 = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(String(url));
    urls2.push(u);
    if (u.hostname === 'api.upbit.com' && u.pathname === '/v1/trades/ticks') {
      const cursor = u.searchParams.get('cursor');
      if (!cursor) {
        return new Response(upbitTicksPayload(boundaryItems), { status: 200 });
      }
      if (cursor === '10000000000000000000') {
        return new Response(upbitTicksPayload([
          { timestampMs: baseTsMs, price: 135000000, volume: 0.02, askBid: 'ASK', sequentialId: '10000000000000000000' },
          { timestampMs: baseTsMs - 10, price: 134999999, volume: 0.03, askBid: 'BID', sequentialId: '9999999999999999999' },
        ]), { status: 200 });
      }
    }
    throw new Error('Unexpected fetch URL: ' + u.toString());
  });

  const engine2 = createTestEngine(t, dir2);
  const crossDigit = await engine2.call('prints.get', {
    market: 'upbit',
    symbol: 'KRW-BTC',
    since: '9999999999999999999',
  });
  assert.equal(urls2.length, 2);
  assert.equal(urls2[1].searchParams.get('cursor'), '10000000000000000000');
  assert.equal(crossDigit.prints.length, 501);
  assert.strictEqual(crossDigit.prints[0].id, '9999999999999999999');
  assert.strictEqual(crossDigit.prints[1].id, '10000000000000000000');
});

test('3. prints.get returns accurate DataQuality (mode & sideInferred) for crypto vs public US/KR', async t => {
  const dir = makeTempDir();
  const nowSec = Math.floor(Date.now() / 1000);

  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);

    if (u.includes('kospi_code.mst.zip')) {
      return new Response(buildKrMasterZip('kospi_code.mst', [
        { symbol: '005930', isin: 'KR7005930003', name: 'SamsungElec' },
        { symbol: '000660', isin: 'KR7000660001', name: 'SKHynix' },
      ]), { status: 200 });
    }
    if (u.includes('kosdaq_code.mst.zip')) {
      return new Response(buildKrMasterZip('kosdaq_code.mst', []), { status: 200 });
    }
    if (u.includes('konex_code.mst.zip')) {
      return new Response(buildKrMasterZip('konex_code.mst', []), { status: 200 });
    }

    if (u.includes('stock.mk.co.kr/price/home/KR7005930003')) {
      return new Response(buildMaekyungHtml({
        isin: 'KR7005930003',
        rows: [
          { time: '10:00:00', price: '70,000', amount: '10', volume: '1,000' },
          { time: '10:00:05', price: '70,100', amount: '20', volume: '1,020' },
        ],
      }), { status: 200 });
    }
    if (u.includes('stock.mk.co.kr/price/home/KR7000660001')) {
      return new Response(buildMaekyungHtml({
        isin: 'KR7000660001',
        rows: [],
      }), { status: 200 });
    }

    if (u.includes('api.nasdaq.com/api/quote/AAPL/')) {
      return Response.json({
        data: {
          message: ['As of Nov 26, 2026 - updated Nov 26, 2026 10:00:00 AM ET'],
          lastUpdateInfo: ['Last updated Nov 26, 2026 04:05:00 PM ET'],
          rows: [{ nlsTime: '10:00:00', nlsPrice: '$210.50', nlsShareVolume: '15' }],
          tradeDetailTable: {
            rows: [{ time: '04:05:00 PM', price: '$210.50', shareVolume: '15' }],
          },
        },
      });
    }
    if (u.includes('api.nasdaq.com/api/quote/MSFT/')) {
      return Response.json({
        data: {
          message: [],
          lastUpdateInfo: [],
          rows: [],
          tradeDetailTable: { rows: [] },
        },
      });
    }

    if (u.includes('api.upbit.com/v1/trades/ticks')) {
      return new Response(upbitTicksPayload([
        {
          timestampMs: nowSec * 1000,
          price: 135000000,
          volume: 0.1,
          askBid: 'BID',
          sequentialId: '17956080000000000001',
        },
      ]), { status: 200 });
    }

    if (u.includes('api.binance.com/api/v3/aggTrades')) {
      if (u.includes('symbol=ETHUSDT')) return Response.json([]);
      return Response.json([
        { a: 101, T: (nowSec - 5) * 1000, p: '100.5', q: '2', m: false },
      ]);
    }

    if (u.includes('fapi.binance.com/fapi/v1/aggTrades')) {
      return Response.json([
        { a: 201, T: (nowSec - 3) * 1000, p: '101.0', q: '1.5', m: true },
      ]);
    }

    throw new Error('Unexpected fetch URL: ' + u);
  });

  const engine = createTestEngine(t, dir);

  // Crypto markets -> mode: 'realtime', sideInferred: false
  const upbitRes = await engine.call('prints.get', { market: 'upbit', symbol: 'KRW-BTC' });
  assert.equal(upbitRes.source, '업비트');
  assert.equal(upbitRes.quality.mode, 'realtime');
  assert.equal(upbitRes.quality.sideInferred, false);
  assert.equal(typeof upbitRes.quality.sourceTime, 'number');
  assert.equal(upbitRes.quality.note, undefined);

  const spotRes = await engine.call('prints.get', { market: 'spot', symbol: 'BTCUSDT' });
  assert.equal(spotRes.source, 'Binance 현물');
  assert.equal(spotRes.quality.mode, 'realtime');
  assert.equal(spotRes.quality.sideInferred, false);
  assert.equal(typeof spotRes.quality.sourceTime, 'number');
  assert.equal(spotRes.quality.note, undefined);

  const futuresRes = await engine.call('prints.get', { market: 'crypto', symbol: 'BTCUSDT' });
  assert.equal(futuresRes.source, 'Binance USDⓈ-M');
  assert.equal(futuresRes.quality.mode, 'realtime');
  assert.equal(futuresRes.quality.sideInferred, false);
  assert.equal(typeof futuresRes.quality.sourceTime, 'number');
  assert.equal(futuresRes.quality.note, undefined);

  // Empty crypto -> mode: 'unavailable', sideInferred: false
  const emptySpotRes = await engine.call('prints.get', { market: 'spot', symbol: 'ETHUSDT' });
  assert.deepEqual(emptySpotRes.prints, []);
  assert.equal(emptySpotRes.quality.mode, 'unavailable');
  assert.equal(emptySpotRes.quality.sideInferred, false);
  assert.equal(emptySpotRes.quality.sourceTime, undefined);
  assert.equal(emptySpotRes.quality.note, '체결 내역이 없습니다.');

  // Public US -> mode: 'delayed', sideInferred: true
  const usRes = await engine.call('prints.get', { market: 'us', symbol: 'AAPL' });
  assert.equal(usRes.source, 'Nasdaq 공개 체결');
  assert.equal(usRes.prints.length, 1);
  assert.equal(usRes.quality.mode, 'delayed');
  assert.equal(usRes.quality.sideInferred, true);
  assert.equal(typeof usRes.quality.sourceTime, 'number');
  assert.equal(usRes.quality.note, 'Nasdaq 공개 체결 · 매수/매도 방향 추정');

  // Empty public US -> mode: 'unavailable', sideInferred: true
  const emptyUsRes = await engine.call('prints.get', { market: 'us', symbol: 'MSFT' });
  assert.deepEqual(emptyUsRes.prints, []);
  assert.equal(emptyUsRes.quality.mode, 'unavailable');
  assert.equal(emptyUsRes.quality.sideInferred, true);
  assert.equal(emptyUsRes.quality.sourceTime, undefined);
  assert.equal(emptyUsRes.quality.note, '체결 내역이 없습니다.');

  // Public KR -> mode: 'delayed', sideInferred: true
  const krRes = await engine.call('prints.get', { market: 'kr', symbol: '005930' });
  assert.equal(krRes.source, '매경 공개 체결');
  assert.equal(krRes.prints.length, 2);
  assert.equal(krRes.quality.mode, 'delayed');
  assert.equal(krRes.quality.sideInferred, true);
  assert.equal(krRes.quality.sourceTime, Date.parse('2026-11-26T10:00:05+09:00') / 1000);
  assert.equal(krRes.quality.note, '매경 공개 체결 · 매수/매도 방향 추정');

  // Empty public KR -> mode: 'unavailable', sideInferred: true
  const emptyKrRes = await engine.call('prints.get', { market: 'kr', symbol: '000660' });
  assert.deepEqual(emptyKrRes.prints, []);
  assert.equal(emptyKrRes.quality.mode, 'unavailable');
  assert.equal(emptyKrRes.quality.sideInferred, true);
  assert.equal(emptyKrRes.quality.sourceTime, undefined);
  assert.equal(emptyKrRes.quality.note, '체결 내역이 없습니다.');
});
