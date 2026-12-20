import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPineRenderer } from '../src/pine-renderer.js';

const pinetsUrl = pathToFileURL(
  fileURLToPath(new URL('../node_modules/pinets/dist/pinets.min.browser.es.js', import.meta.url))
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { url: pinetsUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

async function loadWorker() {
  const replies = [];
  let onSecurityRequest = null;
  const prevSelf = globalThis.self;
  const fakeSelf = {
    postMessage(msg) {
      if (msg?.type === 'security-request' && typeof onSecurityRequest === 'function') {
        Promise.resolve(onSecurityRequest(msg)).then((res) => {
          fakeSelf.onmessage({
            data: {
              type: 'security-response',
              requestId: msg.requestId,
              bars: res?.bars ?? [],
              ...(res?.error ? { error: res.error } : {}),
            },
          });
        });
        return;
      }
      replies.push(msg);
    },
  };
  globalThis.self = fakeSelf;
  const modUrl = new URL('../src/study-worker.js', import.meta.url).href + `?a3=${Date.now()}-${Math.random()}`;
  await import(modUrl);
  const handler = fakeSelf.onmessage;
  globalThis.self = prevSelf;

  return async (payload, securityHandler = null) => {
    replies.length = 0;
    onSecurityRequest = securityHandler;
    await handler({ data: payload });
    onSecurityRequest = null;
    return replies[replies.length - 1];
  };
}

function make15mCryptoBars(days = 4) {
  const start = Date.UTC(2026, 9, 1, 0, 0, 0) / 1000;
  const total = days * 96;
  return Array.from({ length: total }, (_, i) => {
    const day = Math.floor(i / 96);
    const barInDay = i % 96;
    // Distinct per-day trend so daily closes are clearly separated
    const base = 1000 + day * 100 + barInDay * 0.5;
    return {
      time: start + i * 900,
      open: Number(base.toFixed(2)),
      high: Number((base + 3).toFixed(2)),
      low: Number((base - 2).toFixed(2)),
      close: Number((base + 0.5).toFixed(2)),
      volume: 100 + (i % 10),
    };
  });
}

test('A3-1: 15m chart (4 days, 384 bars) request.security("D", "1D", "60", input.timeframe) returns confirmed HTF close without lookahead bias', async () => {
  const runWorker = await loadWorker();
  const bars = make15mCryptoBars(4);
  const day0Close = bars[95].close;
  const day1Close = bars[191].close;
  const day2Close = bars[287].close;

  for (const tfExpr of ['"D"', '"1D"', 'input.timeframe("D", "TF")']) {
    const code = `//@version=6
indicator("HTF Diff", overlay=false)
tf = ${tfExpr}
htfClose = request.security(syminfo.tickerid, tf, close)
plot(htfClose, "HTF Close")
plot(htfClose - close, "Diff")
`;
    const reply = await runWorker({
      language: 'pine',
      code,
      bars,
      symbol: 'BTCUSDT',
      interval: '15m',
      market: 'crypto',
    });
    assert.equal(reply.error, undefined, `unexpected error for ${tfExpr}: ${reply.error}`);
    assert.equal(reply.warnings, undefined, `unexpected warnings for ${tfExpr}: ${JSON.stringify(reply.warnings)}`);

    const htfPts = reply.plots[0].points;
    const diffPts = reply.plots[1].points;
    assert.equal(htfPts.length, 384);

    // Before first confirmed daily bar closes (bars 0..94) -> na
    for (let i = 0; i < 95; i += 1) {
      assert.equal('value' in htfPts[i], false, `bar ${i} before first daily close must be na (${tfExpr})`);
    }
    // Bar 95 is the closing 15m bar of Day 0 (23:45..24:00) -> Day 0 close (no future leak)
    assert.equal(htfPts[95].value, day0Close);
    assert.equal(diffPts[95].value, 0);

    // Day 1 bars 96..190 -> Day 0 confirmed close (NOT Day 1 future close!)
    for (let i = 96; i < 191; i += 1) {
      assert.equal(htfPts[i].value, day0Close, `Day 1 bar ${i} must see Day 0 close`);
      assert.notEqual(diffPts[i].value, 0, `Day 1 bar ${i} diff must be non-zero`);
    }
    // Day 2 bars 192..286 -> Day 1 confirmed close
    assert.equal(htfPts[192].value, day1Close);
    assert.equal(htfPts[250].value, day1Close);
    // Day 3 bars 288..382 -> Day 2 confirmed close
    assert.equal(htfPts[288].value, day2Close);
    assert.equal(htfPts[350].value, day2Close);
  }

  // 60m HTF on 15m chart
  const code60 = `//@version=6
indicator("60m HTF", overlay=false)
hClose = request.security(syminfo.tickerid, "60", close)
plot(hClose, "H60")
`;
  const reply60 = await runWorker({
    language: 'pine',
    code: code60,
    bars,
    symbol: 'BTCUSDT',
    interval: '15m',
    market: 'crypto',
  });
  assert.equal(reply60.error, undefined);
  assert.equal(reply60.warnings, undefined);
  const pts60 = reply60.plots[0].points;
  assert.equal('value' in pts60[0], false);
  assert.equal('value' in pts60[2], false);
  assert.equal(pts60[3].value, bars[3].close);
  assert.equal(pts60[4].value, bars[3].close);
  assert.equal(pts60[5].value, bars[3].close);
  assert.equal(pts60[7].value, bars[7].close);
  assert.equal(pts60[8].value, bars[7].close);
});

test('A3-2: Same symbol & same timeframe preserves chart values with zero warnings', async () => {
  const runWorker = await loadWorker();
  const bars = make15mCryptoBars(2);
  const code = `//@version=6
indicator("Same TF", overlay=false)
same1 = request.security(syminfo.tickerid, "15", close) - close
same2 = request.security("", "", close) - close
plot(same1, "Same1")
plot(same2, "Same2")
`;
  const reply = await runWorker({
    language: 'pine',
    code,
    bars,
    symbol: 'BTCUSDT',
    interval: '15m',
    market: 'crypto',
  });
  assert.equal(reply.error, undefined);
  assert.equal(reply.warnings, undefined);
  assert.ok(reply.plots[0].points.every(pt => pt.value === 0));
  assert.ok(reply.plots[1].points.every(pt => pt.value === 0));
});

test('A3-3: KR and US markets use exchange trading-day boundaries for daily HTF synthesis', async () => {
  const runWorker = await loadWorker();

  // KR: 2026-10-01 KST (08:00 KST = 2026-09-30T23:00Z .. 15:15 KST = 2026-10-01T06:15Z) and 2026-10-02 KST
  const krBars = [];
  for (const [dayIdx, utcStart] of [
    [0, Date.UTC(2026, 8, 30, 23, 0, 0) / 1000], // 2026-10-01 08:00 KST
    [1, Date.UTC(2026, 9, 1, 23, 0, 0) / 1000],  // 2026-10-02 08:00 KST
  ]) {
    for (let b = 0; b < 30; b += 1) {
      const price = 70000 + dayIdx * 1500 + b * 10;
      krBars.push({
        time: utcStart + b * 900,
        open: price,
        high: price + 50,
        low: price - 50,
        close: price + 5,
        volume: 1000,
      });
    }
  }
  const krDay0Close = krBars[29].close;
  const code = `//@version=6
indicator("KR Daily", overlay=false)
d = request.security(syminfo.tickerid, "D", close)
plot(d, "DClose")
`;
  const krReply = await runWorker({
    language: 'pine',
    code,
    bars: krBars,
    symbol: '005930',
    interval: '15m',
    market: 'kr',
  });
  assert.equal(krReply.error, undefined);
  const krPts = krReply.plots[0].points;
  // Day 0 (including 08:00 KST which is 23:00 UTC previous day) -> na
  for (let i = 0; i < 30; i += 1) {
    assert.equal('value' in krPts[i], false, `KR Day 0 bar ${i} must be na`);
  }
  // Day 1 (including 08:00 KST!) -> Day 0 confirmed close
  for (let i = 30; i < 60; i += 1) {
    assert.equal(krPts[i].value, krDay0Close, `KR Day 1 bar ${i} must equal Day 0 close`);
  }

  // US: 2026-10-01 NY (09:30 NY = 13:30Z .. 20:45 NY = 2026-10-02T00:45Z after-hours) and 2026-10-02 NY
  const usBars = [];
  for (const [dayIdx, utcStart] of [
    [0, Date.UTC(2026, 9, 1, 13, 30, 0) / 1000],
    [1, Date.UTC(2026, 9, 2, 13, 30, 0) / 1000],
  ]) {
    for (let b = 0; b < 46; b += 1) {
      const price = 200 + dayIdx * 15 + b * 0.25;
      usBars.push({
        time: utcStart + b * 900,
        open: price,
        high: price + 1,
        low: price - 1,
        close: price + 0.1,
        volume: 500,
      });
    }
  }
  const usDay0Close = usBars[45].close;
  const usReply = await runWorker({
    language: 'pine',
    code,
    bars: usBars,
    symbol: 'AAPL',
    interval: '15m',
    market: 'us',
  });
  assert.equal(usReply.error, undefined);
  const usPts = usReply.plots[0].points;
  for (let i = 0; i < 46; i += 1) {
    assert.equal('value' in usPts[i], false, `US Day 0 bar ${i} must be na`);
  }
  for (let i = 46; i < 92; i += 1) {
    assert.equal(usPts[i].value, usDay0Close, `US Day 1 bar ${i} must equal Day 0 close`);
  }
});

test('A3-4: Unsupplied cross-symbol (literal, variable, input.symbol) emits Korean warning with symbol+tf and NEVER returns chart values', async () => {
  const runWorker = await loadWorker();
  const bars = make15mCryptoBars(2);

  for (const symDecl of [
    'sym = "BINANCE:ETHUSDT"',
    'sym = input.symbol("ETHUSDT", "비교 종목")',
  ]) {
    const code = `//@version=6
indicator("Cross Unsupplied", overlay=false)
${symDecl}
eth = request.security(sym, "60", close)
plot(eth, "ETH")
`;
    const reply = await runWorker({
      language: 'pine',
      code,
      bars,
      symbol: 'BTCUSDT',
      interval: '15m',
      market: 'crypto',
    });
    assert.equal(reply.error, undefined);
    assert.ok(Array.isArray(reply.warnings) && reply.warnings.length >= 1, `expected warning for ${symDecl}`);
    const warn = reply.warnings.find(w => w.code === 'cross_symbol_security');
    assert.ok(warn, `expected cross_symbol_security warning for ${symDecl}`);
    assert.match(warn.message, /ETHUSDT/);
    assert.match(warn.message, /60/);
    assert.match(warn.summary, /ETHUSDT.*60/);
    // Must NOT substitute BTCUSDT chart values -> plots has 0 finite values!
    assert.equal(reply.plots.length, 0, 'unsupplied cross-symbol must not leak chart values into plots');
  }
});

test('A3-5: Supplied cross-symbol and lower-tf via allowSecurityFetch RPC supply real bars with zero warnings', async () => {
  const runWorker = await loadWorker();
  const btcBars = make15mCryptoBars(2);
  const start = btcBars[0].time;

  // Build real ETH 1h bars (distinct prices ~3000) and BTC 5m bars (3 per 15m bar)
  const eth1hBars = Array.from({ length: 48 }, (_, i) => ({
    time: start + i * 3600,
    open: 3000 + i * 10,
    high: 3005 + i * 10,
    low: 2995 + i * 10,
    close: 3002 + i * 10,
    volume: 500,
  }));
  const btc5mBars = Array.from({ length: btcBars.length * 3 }, (_, i) => ({
    time: start + i * 300,
    open: 1000 + i,
    high: 1002 + i,
    low: 999 + i,
    close: 1001 + i,
    volume: 30,
  }));

  const requested = [];
  const code = `//@version=6
indicator("Real Cross & LTF", overlay=false)
sym = input.symbol("ETHUSDT", "비교 종목")
eth = request.security(sym, "60", close)
ltf = request.security_lower_tf(syminfo.tickerid, "5", close)
plot(eth, "ETH 1h")
plot(array.size(ltf), "LTF Count")
`;
  const reply = await runWorker(
    {
      language: 'pine',
      code,
      bars: btcBars,
      symbol: 'BTCUSDT',
      interval: '15m',
      market: 'crypto',
      allowSecurityFetch: true,
    },
    (req) => {
      requested.push({ market: req.market, symbol: req.symbol, interval: req.interval });
      if (req.symbol === 'ETHUSDT' && req.interval === '1h') return { bars: eth1hBars };
      if (req.symbol === 'BTCUSDT' && req.interval === '5m') return { bars: btc5mBars };
      return { bars: [] };
    }
  );

  assert.equal(reply.error, undefined);
  assert.equal(reply.warnings, undefined);
  assert.ok(requested.some(r => r.symbol === 'ETHUSDT' && r.interval === '1h'));
  assert.ok(requested.some(r => r.symbol === 'BTCUSDT' && r.interval === '5m'));

  const ethPts = reply.plots[0].points;
  const ltfCountPts = reply.plots[1].points;
  // Hour 0 bars 0..2 -> na; Hour 1 bar 4 -> Hour 0 ETH close (3002)
  assert.equal('value' in ethPts[0], false);
  assert.equal(ethPts[4].value, 3002);
  assert.equal(ethPts[8].value, 3012);
  // Every 15m bar contains 3x 5m bars!
  assert.equal(ltfCountPts[0].value, 3);
  assert.equal(ltfCountPts[50].value, 3);
});

test('A3-6: Invalid timeframe returns Korean error; insufficient HTF bars returns na + warning', async () => {
  const runWorker = await loadWorker();
  const shortBars = make15mCryptoBars(1).slice(0, 20); // Only 5 hours (< 1 day)

  const shortReply = await runWorker({
    language: 'pine',
    code: '//@version=6\nindicator("Short")\nd = request.security(syminfo.tickerid, "D", close)\nplot(d, "D")',
    bars: shortBars,
    symbol: 'BTCUSDT',
    interval: '15m',
    market: 'crypto',
  });
  assert.equal(shortReply.error, undefined);
  assert.ok(shortReply.warnings?.some(w => w.code === 'insufficient_htf_bars'));
  assert.equal(shortReply.plots.length, 0);

  const badTfReply = await runWorker({
    language: 'pine',
    code: '//@version=6\nindicator("BadTF")\nd = request.security(syminfo.tickerid, "INVALID", close)\nplot(d, "D")',
    bars: shortBars,
    symbol: 'BTCUSDT',
    interval: '15m',
    market: 'crypto',
  });
  assert.ok(badTfReply.error && /[가-힣]/.test(badTfReply.error), `expected Korean error, got: ${badTfReply.error}`);
  assert.match(badTfReply.error, /INVALID/);
});

test('A3-7: Untitled plot() names (#0, #1) are formatted as 플롯 1, 플롯 2 in pine-renderer', () => {
  const bars = make15mCryptoBars(1).slice(0, 10);
  const mockChart = {
    primaryPaneIndex: () => 0,
    panes: () => [{}],
    primarySeries: () => ({ setData() {}, createMarkers: () => ({ setMarkers() {} }) }),
    primaryBars: () => bars,
    addSeries: () => ({ setData() {}, applyOptions() {}, remove() {} }),
    addPriceLine: () => ({}),
    addPrimitive() {},
    removePrimitive() {},
  };
  const renderer = createPineRenderer(mockChart);
  const res = renderer.render({
    bars,
    indicatorMeta: { overlay: true },
    richPlots: [
      { name: '#0', title: '#0', options: {}, points: [{ time: bars[0].time, value: 100 }] },
      { name: '#1', title: '#1', options: {}, points: [{ time: bars[0].time, value: 101 }] },
    ],
  });
  assert.deepEqual(res.names, ['플롯 1', '플롯 2']);
  renderer.destroy();
});
