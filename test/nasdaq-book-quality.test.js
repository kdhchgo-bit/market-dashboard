import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';
import { publicBook } from '../feeds/public-prices.mjs';
import { createMarketEngine } from '../market-service.mjs';

const easternFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York',
  dateStyle: 'short',
  timeStyle: 'medium',
});

function createMockWebSocketClass(instances) {
  return class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      super();
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      instances.push(this);
    }

    send(data) {
      this.sent.push(data);
    }

    close() {
      if (this.readyState >= MockWebSocket.CLOSING) return;
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }

    emitOpen() {
      this.readyState = MockWebSocket.OPEN;
      this.dispatchEvent(new Event('open'));
    }

    emitMessage(payload) {
      const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  };
}

function makeTempEngineEnv(t, engineOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-nbq-'));
  const ranksFile = join(dir, 'ranks.json');
  writeFileSync(ranksFile, JSON.stringify({
    fetchedAt: '2026-11-26T00:00:00.000Z',
    kr: [{ rank: 1, symbol: '005930', name: '삼성전자', exchange: 'kr', instrument: '005930' }],
    us: [{ rank: 1, symbol: 'AAPL', name: 'Apple', exchange: 'us', instrument: 'AAPL' }],
    crypto: [{ rank: 1, symbol: 'BTCUSDT', name: 'Bitcoin', exchange: 'spot', instrument: 'BTCUSDT' }],
  }));
  const engine = createMarketEngine({
    dataDirectory: dir,
    ranksFile,
    bundledRanksFile: ranksFile,
    alertPollMs: 60_000,
    historyPollMs: 60_000,
    ...engineOptions,
  });
  t.after(async () => {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return engine;
}

test('readNasdaqBook handles CRAM auth, non-numeric/empty levels filtering, malformed JSON, errors, and AbortSignal', async () => {
  const socket = new PassThrough();
  const written = [];
  const origWrite = socket.write.bind(socket);
  socket.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return origWrite(chunk, ...rest);
  };

  const books = [];
  const failures = [];
  const ac = new AbortController();
  const apiKey = 'db-secret-12345';

  readNasdaqBook(
    socket,
    'AAPL',
    apiKey,
    book => books.push(book),
    msg => failures.push(msg),
    { signal: ac.signal },
  );

  socket.push('cram=challenge-xyz\n');
  await new Promise(resolve => setImmediate(resolve));
  const expectedHash = createHash('sha256').update('challenge-xyz|' + apiKey).digest('hex');
  assert.equal(
    written[0],
    `auth=${expectedHash}-12345|dataset=XNAS.ITCH|encoding=json|pretty_px=1|heartbeat_interval_s=15\n`,
  );

  socket.push('success=1\n');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(written[1], 'schema=mbp-10|stype_in=raw_symbol|symbols=AAPL\nstart_session=0\n');

  // Malformed JSON and record without levels array should be ignored without crashing
  socket.push('{broken json\n');
  socket.push(JSON.stringify({ hd: { ts_event: 123 } }) + '\n');
  socket.push(JSON.stringify({ levels: null }) + '\n');

  // Mixed valid, empty, zero, negative, and non-numeric levels
  socket.push(JSON.stringify({
    levels: [
      { bid_px: '190.5', bid_sz: '10', ask_px: '191.0', ask_sz: '5' },
      { bid_px: '', bid_sz: '10', ask_px: 'abc', ask_sz: '5' },
      { bid_px: null, bid_sz: '10', ask_px: '192.0', ask_sz: '' },
      { bid_px: 0, bid_sz: 20, ask_px: -1, ask_sz: 10 },
      { bid_px: 190.0, bid_sz: 0, ask_px: 'Infinity', ask_sz: 3 },
      { bid_px: 189.25, bid_sz: 15, ask_px: 191.5, ask_sz: 'NaN' },
    ],
  }) + '\n');

  // All-invalid levels array still emits empty book
  socket.push(JSON.stringify({
    levels: [{ bid_px: 'bad', bid_sz: '', ask_px: 0, ask_sz: null }],
  }) + '\n');

  // Auth failure and record error
  socket.push('success=0\n');
  socket.push(JSON.stringify({ err: 'Entitlement missing' }) + '\n');

  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(books, [
    { bids: [[190.5, 10], [189.25, 15]], asks: [[191, 5]] },
    { bids: [], asks: [] },
  ]);
  assert.deepEqual(failures, [
    'Databento 인증 실패 · API 키와 XNAS.ITCH 권한을 확인하세요.',
    'Databento · Entitlement missing',
  ]);

  assert.equal(socket.destroyed, false);
  ac.abort();
  assert.equal(socket.destroyed, true);

  // Pre-aborted signal destroys socket immediately
  const preAborted = new AbortController();
  preAborted.abort();
  const deadSocket = new PassThrough();
  readNasdaqBook(deadSocket, 'AAPL', apiKey, () => {}, () => {}, { signal: preAborted.signal });
  assert.equal(deadSocket.destroyed, true);
});

test('publicBook Cboe EDGX enforces >=180s stale vs <180s fresh age boundary and retryMs propagation', async t => {
  // 2026-11-26 10:00:00 EST === 2026-11-26T15:00:00Z
  const fixedNow = Date.UTC(2026, 10, 26, 15, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  assert.equal(easternFormatter.format(new Date()), '2026-11-26 10:00:00');

  const timestamps = {
    EXACT180: '2026-11-26 09:57:00', // age === 180_000 ms (stale)
    OVER180: '2026-11-26 09:56:59',  // age === 181_000 ms (stale)
    UNDER180: '2026-11-26 09:57:01', // age === 179_000 ms (fresh)
    FUTURE: '2026-11-26 10:00:01',   // age === -1_000 ms (invalid/stale)
  };

  t.mock.method(globalThis, 'fetch', async url => {
    const symbol = String(url).split('/').pop();
    return Response.json({
      success: true,
      data: {
        symbol,
        timestamp: timestamps[symbol],
        bids: [[10, '199.5'], [20, '200.0']],
        asks: [[8, '201.0'], [4, '200.5']],
      },
    });
  });

  const exact180 = await publicBook('us', 'EXACT180');
  assert.deepEqual(exact180.bids, []);
  assert.deepEqual(exact180.asks, []);
  assert.equal(exact180.source, 'Cboe EDGX');
  assert.equal(exact180.retryMs, 60000);
  assert.match(exact180.message, /2026-11-26 09:57:00 ET/);

  const over180 = await publicBook('us', 'OVER180');
  assert.deepEqual(over180.bids, []);
  assert.deepEqual(over180.asks, []);
  assert.equal(over180.retryMs, 60000);

  const under180 = await publicBook('us', 'UNDER180');
  assert.deepEqual(under180.bids, [[200, 20], [199.5, 10]]);
  assert.deepEqual(under180.asks, [[200.5, 4], [201, 8]]);
  assert.equal(under180.source, 'Cboe EDGX');
  assert.equal(under180.retryMs, 10000);
  assert.equal(under180.message, undefined);

  const future = await publicBook('us', 'FUTURE');
  assert.deepEqual(future.bids, []);
  assert.deepEqual(future.asks, []);
  assert.equal(future.retryMs, 60000);
});

test('publicBook Cboe EDGX filters non-numeric/empty levels and handles malformed timestamp/book/HTML/JSON', async t => {
  const fixedNow = Date.UTC(2026, 10, 26, 15, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  const freshStamp = '2026-11-26 09:59:50';

  t.mock.method(globalThis, 'fetch', async url => {
    const symbol = String(url).split('/').pop();
    if (symbol === 'FILTERED') {
      return Response.json({
        success: true,
        data: {
          symbol: 'FILTERED',
          timestamp: freshStamp,
          bids: [
            ['', '200'],
            [10, ''],
            ['bad', '199'],
            [5, 'NaN'],
            [0, '198'],
            [-3, '197'],
            [12, '-1'],
            [null, '196'],
            ['15', '201.25'],
            [7, 200.5],
          ],
          asks: [
            [null, null],
            ['abc', '202'],
            [4, '202.5'],
          ],
        },
      });
    }
    if (symbol === 'EMPTYLEVELS') {
      return Response.json({
        success: true,
        data: {
          symbol: 'EMPTYLEVELS',
          timestamp: freshStamp,
          bids: [['', ''], ['bad', 100], [0, 100]],
          asks: undefined,
        },
      });
    }
    if (symbol === 'BADSTAMP') {
      return Response.json({
        success: true,
        data: { symbol: 'BADSTAMP', timestamp: 'not-a-timestamp', bids: [[10, '100']], asks: [[10, '101']] },
      });
    }
    if (symbol === 'NOSTAMP') {
      return Response.json({
        success: true,
        data: { symbol: 'NOSTAMP', timestamp: '', bids: [[10, '100']], asks: [[10, '101']] },
      });
    }
    if (symbol === 'MISMATCH') {
      return Response.json({
        success: true,
        data: { symbol: 'OTHER', timestamp: freshStamp, bids: [[10, '100']], asks: [[10, '101']] },
      });
    }
    if (symbol === 'NOBOOK') {
      return Response.json({ success: true, data: null });
    }
    if (symbol === 'HTML200') {
      return new Response('<html><body>Edge Error</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (symbol === 'BADJSON') {
      return new Response('{broken-json', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (symbol === 'HTML502') {
      return new Response('<html>502 Bad Gateway</html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    }
    throw new Error('Unexpected fetch URL: ' + url);
  });

  const filtered = await publicBook('us', 'FILTERED');
  assert.deepEqual(filtered.bids, [[201.25, 15], [200.5, 7]]);
  assert.deepEqual(filtered.asks, [[202.5, 4]]);
  assert.equal(filtered.retryMs, 10000);

  const emptyLevels = await publicBook('us', 'EMPTYLEVELS');
  assert.deepEqual(emptyLevels.bids, []);
  assert.deepEqual(emptyLevels.asks, []);
  assert.equal(emptyLevels.retryMs, 10000);

  const badStamp = await publicBook('us', 'BADSTAMP');
  assert.deepEqual(badStamp.bids, []);
  assert.deepEqual(badStamp.asks, []);
  assert.equal(badStamp.retryMs, 60000);
  assert.match(badStamp.message, /not-a-timestamp ET/);

  const noStamp = await publicBook('us', 'NOSTAMP');
  assert.deepEqual(noStamp.bids, []);
  assert.deepEqual(noStamp.asks, []);
  assert.equal(noStamp.retryMs, 60000);
  assert.equal(noStamp.message, 'Cboe EDGX 최신 호가 없음');

  const mismatch = await publicBook('us', 'MISMATCH');
  assert.equal(mismatch.retryMs, 60000);
  assert.deepEqual(mismatch.bids, []);

  const noBook = await publicBook('us', 'NOBOOK');
  assert.equal(noBook.retryMs, 60000);
  assert.equal(noBook.message, 'Cboe EDGX 최신 호가 없음');

  await assert.rejects(publicBook('us', 'HTML200'), SyntaxError);
  await assert.rejects(publicBook('us', 'BADJSON'), SyntaxError);
  await assert.rejects(publicBook('us', 'HTML502'), err => err.message === 'cdn-api.cboe.com HTTP 502');
});

test('depth.snapshot normalizes Binance [string, string] levels and propagates US DataQuality + retryMs', async t => {
  const fixedNow = Date.UTC(2026, 10, 26, 15, 0, 0);
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.includes('api.binance.com/api/v3/depth')) {
      if (href.includes('symbol=EMPTYPAIR')) {
        return Response.json({
          bids: [['0', '1'], ['bad', '2'], ['100', '']],
          asks: [['-5', '1'], ['101', 'NaN']],
        });
      }
      return Response.json({
        bids: [['95000.50', '0.25'], ['not-a-num', '1'], ['95000.00', '0'], ['94999.00', '1.5']],
        asks: [['95001.25', '0.75'], ['95002.00', '-2'], ['Infinity', '1']],
      });
    }
    if (href.includes('fapi.binance.com/fapi/v1/depth')) {
      return Response.json({
        bids: [['3000.1', '4.2']],
        asks: [['3000.5', '2.8']],
      });
    }
    if (href.includes('cdn-api.cboe.com/api/global/book/edgx/AAPL')) {
      return Response.json({
        success: true,
        data: {
          symbol: 'AAPL',
          timestamp: '2026-11-26 09:59:30', // 30s old -> fresh
          bids: [[10, '210.5'], ['bad', '209.0'], [5, '210.0']],
          asks: [[4, '211.0'], [0, '211.5']],
        },
      });
    }
    if (href.includes('cdn-api.cboe.com/api/global/book/edgx/STALE')) {
      return Response.json({
        success: true,
        data: {
          symbol: 'STALE',
          timestamp: '2026-11-26 09:57:00', // exactly 180s old -> stale
          bids: [[10, '100.0']],
          asks: [[10, '101.0']],
        },
      });
    }
    if (href.includes('cdn-api.cboe.com/api/global/book/edgx/ALLBAD')) {
      return Response.json({
        success: true,
        data: {
          symbol: 'ALLBAD',
          timestamp: '2026-11-26 09:59:55', // fresh timestamp, but all levels invalid
          bids: [['bad', '100.0'], [0, '99.0']],
          asks: [['', '101.0']],
        },
      });
    }
    throw new Error('Unexpected fetch URL: ' + href);
  });

  const engine = makeTempEngineEnv(t);

  // Binance Spot [string, string] -> [number, number][]
  const spotDepth = await engine.call('depth.snapshot', { market: 'spot', symbol: 'BTCUSDT' });
  assert.deepEqual(spotDepth.bids, [[95000.5, 0.25], [94999, 1.5]]);
  assert.deepEqual(spotDepth.asks, [[95001.25, 0.75]]);
  for (const [price, qty] of [...spotDepth.bids, ...spotDepth.asks]) {
    assert.equal(typeof price, 'number');
    assert.equal(typeof qty, 'number');
  }
  assert.deepEqual(spotDepth.quality, { mode: 'realtime', note: 'Binance 현물 · 100호가' });

  // Binance Futures [string, string] -> [number, number][]
  const futuresDepth = await engine.call('depth.snapshot', { market: 'crypto', symbol: 'ETHUSDT' });
  assert.deepEqual(futuresDepth.bids, [[3000.1, 4.2]]);
  assert.deepEqual(futuresDepth.asks, [[3000.5, 2.8]]);
  assert.deepEqual(futuresDepth.quality, { mode: 'realtime', note: 'Binance USDⓈ-M · 100호가' });

  // Binance all-filtered -> unavailable without stale flag
  const emptySpot = await engine.call('depth.snapshot', { market: 'spot', symbol: 'EMPTYPAIR' });
  assert.deepEqual(emptySpot.bids, []);
  assert.deepEqual(emptySpot.asks, []);
  assert.deepEqual(emptySpot.quality, { mode: 'unavailable', note: '호가 데이터가 없습니다.' });
  assert.equal(emptySpot.quality.stale, undefined);

  // US fresh Cboe EDGX -> mode: 'sample', stale: false, retryMs: 10000
  const usSample = await engine.call('depth.snapshot', { market: 'us', symbol: 'AAPL' });
  assert.deepEqual(usSample.bids, [[210.5, 10], [210, 5]]);
  assert.deepEqual(usSample.asks, [[211, 4]]);
  assert.equal(usSample.retryMs, 10000);
  assert.deepEqual(usSample.quality, { mode: 'sample', stale: false, note: 'Cboe EDGX' });

  // US stale Cboe EDGX (>=180s) -> mode: 'unavailable', stale: true, retryMs: 60000
  const usStale = await engine.call('depth.snapshot', { market: 'us', symbol: 'STALE' });
  assert.deepEqual(usStale.bids, []);
  assert.deepEqual(usStale.asks, []);
  assert.equal(usStale.retryMs, 60000);
  assert.deepEqual(usStale.quality, {
    mode: 'unavailable',
    stale: true,
    note: 'Cboe EDGX 최신 호가 없음 · 소스 시각 2026-11-26 09:57:00 ET',
  });

  // US fresh timestamp but all levels invalid -> mode: 'unavailable', stale: true, retryMs: 10000
  const usAllBad = await engine.call('depth.snapshot', { market: 'us', symbol: 'ALLBAD' });
  assert.deepEqual(usAllBad.bids, []);
  assert.deepEqual(usAllBad.asks, []);
  assert.equal(usAllBad.retryMs, 10000);
  assert.deepEqual(usAllBad.quality, {
    mode: 'unavailable',
    stale: true,
    note: '호가 데이터가 없습니다.',
  });
});

test('KR 0D / depth access unavailable messages, suffix guard, and 0D depth parsing', async t => {
  const sockets = [];
  const MockWS = createMockWebSocketClass(sockets);
  let secrets = {};

  t.mock.method(globalThis, 'fetch', async url => {
    const href = String(url);
    if (href.includes('stock.naver.com/api/stockSecurity/items/v2/domestic/005930/order-book')) {
      return Response.json({ bidLevels: [], askLevels: [] });
    }
    if (href.includes('api.kiwoom.com/oauth2/token')) {
      return Response.json({ token: 'kw-token', expires_dt: '20991231235959' });
    }
    throw new Error('Unexpected fetch URL: ' + href);
  });

  const engine = makeTempEngineEnv(t, {
    secrets: () => secrets,
    WebSocket: MockWS,
  });

  // 1. KR real-time trades/0D subscription without Kiwoom credentials throws UNAVAILABLE
  assert.throws(
    () => engine.subscribe('trades', { market: 'kr', symbol: '005930' }, () => {}),
    err => err.code === 'UNAVAILABLE' && err.message === '실시간 체결 권한이 없습니다.',
  );

  // 2. KR on US-only depth channel throws INVALID_ARGUMENT
  assert.throws(
    () => engine.subscribe('depth', { market: 'kr', symbol: '005930' }, () => {}),
    err => err.code === 'INVALID_ARGUMENT' && err.message === '미국 주식 종목만 실시간 호가 구독을 지원합니다.',
  );

  // 3. US depth channel without Databento key emits unavailable + close
  const usDepthEvents = [];
  const usDepthSub = engine.subscribe('depth', { market: 'us', symbol: 'AAPL' }, ev => usDepthEvents.push(ev));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(usDepthEvents, [
    { type: 'unavailable', message: '미장 10호가 · DATABENTO_API_KEY와 Nasdaq TotalView 실시간 권한이 필요합니다.' },
    { type: 'close', reason: 'unavailable', recoverable: false },
  ]);
  usDepthSub.close();

  // 4. KR depth.snapshot with exchange suffix rejects cleanly
  await assert.rejects(
    engine.call('depth.snapshot', { market: 'kr', symbol: '005930_NX' }),
    err => err.message === '공개 호가는 기본 종목 코드로 조회하세요.',
  );

  // 5. KR depth.snapshot with empty book returns unavailable without stale flag
  const krEmpty = await engine.call('depth.snapshot', { market: 'kr', symbol: '005930' });
  assert.deepEqual(krEmpty.bids, []);
  assert.deepEqual(krEmpty.asks, []);
  assert.deepEqual(krEmpty.quality, { mode: 'unavailable', note: '호가 데이터가 없습니다.' });
  assert.equal(krEmpty.quality.stale, undefined);

  // 6. KR 0D real-time depth over Kiwoom WebSocket filters non-positive/NaN levels
  secrets = { kiwoomAppKey: 'app', kiwoomSecretKey: 'secret' };
  const krEvents = [];
  const krSub = engine.subscribe('trades', { market: 'kr', symbol: '005930' }, ev => krEvents.push(ev));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sockets.length, 1);

  const ws = sockets[0];
  ws.emitOpen();
  ws.emitMessage({ trnm: 'LOGIN', return_code: 0 });
  ws.emitMessage({ trnm: 'REG', return_code: 0 });

  const regMsg = ws.sent.map(s => JSON.parse(s)).find(m => m.trnm === 'REG');
  assert.deepEqual(regMsg.data, [{ item: ['005930'], type: ['0B', '0D'] }]);

  ws.emitMessage({
    data: [
      {
        type: '0D',
        values: {
          51: '70000', 71: '120',
          52: '-69900', 72: '50',
          53: '0', 73: '10',
          54: 'bad', 74: '10',
          41: '70100', 61: '80',
          42: '70200', 62: '0',
        },
      },
    ],
  });

  await new Promise(resolve => setImmediate(resolve));
  const depthEv = krEvents.find(ev => ev.type === 'depth');
  assert.deepEqual(depthEv, {
    type: 'depth',
    bids: [[70000, 120], [69900, 50]],
    asks: [[70100, 80]],
  });
  krSub.close();
});
