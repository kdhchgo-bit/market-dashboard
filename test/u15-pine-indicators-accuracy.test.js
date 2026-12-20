import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  parsePineTimeframe,
  toPineSecurityBars,
  synthesizeHigherTimeframeBars,
} from '../src/pine-security.js';
import { timeframe } from '../src/markets.js';
import { runCatalogIndicator } from '../src/pine-catalog.js';
import {
  binanceFuturesOpenInterest,
  mergeOpenInterestIntoBars,
} from '../feeds/public-prices.mjs';

import 'openalgo-charts/indicators';
import { registeredIndicators } from 'openalgo-charts';
import '../src/desk-indicators.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const pinetsUrl = pathToFileURL(
  path.join(repoRoot, 'node_modules/pinets/dist/pinets.min.browser.es.js'),
).href;

let hooksRegistered = false;
function ensurePinetsHook() {
  if (hooksRegistered) return;
  hooksRegistered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '/vendor/pinets.mjs') {
        return { url: pinetsUrl, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

let workerHandle = null;
async function getWorkerHandler() {
  if (workerHandle) return workerHandle;
  ensurePinetsHook();
  let lastReply = null;
  const selfMock = {
    postMessage(msg) {
      lastReply = msg;
    },
    onmessage: null,
  };
  globalThis.self = selfMock;
  await import('../src/study-worker.js');
  workerHandle = async (payload) => {
    lastReply = null;
    await selfMock.onmessage({ data: payload });
    return lastReply;
  };
  return workerHandle;
}

// ---------------------------------------------------------------------------
// Independent mathematical reference implementations (no library code shared)
// ---------------------------------------------------------------------------
function refEma(values, len) {
  const out = new Array(values.length).fill(NaN);
  const alpha = 2 / (len + 1);
  let sum = 0;
  let count = 0;
  let prev = NaN;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (Number.isNaN(prev)) {
      sum += v;
      count += 1;
      if (count === len) {
        prev = sum / len;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

function refRma(values, len) {
  const out = new Array(values.length).fill(NaN);
  const alpha = 1 / len;
  let sum = 0;
  let count = 0;
  let prev = NaN;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (Number.isNaN(prev)) {
      sum += v;
      count += 1;
      if (count === len) {
        prev = sum / len;
        out[i] = prev;
      }
    } else {
      prev = alpha * v + (1 - alpha) * prev;
      out[i] = prev;
    }
  }
  return out;
}

function refRsi(closes, len) {
  const gains = [NaN];
  const losses = [NaN];
  for (let i = 1; i < closes.length; i += 1) {
    const d = closes[i] - closes[i - 1];
    gains.push(d > 0 ? d : 0);
    losses.push(d < 0 ? -d : 0);
  }
  const avgG = refRma(gains, len);
  const avgL = refRma(losses, len);
  return closes.map((_, i) => {
    if (!Number.isFinite(avgG[i]) || !Number.isFinite(avgL[i])) return NaN;
    if (avgL[i] === 0) return avgG[i] === 0 ? 50 : 100;
    const rs = avgG[i] / avgL[i];
    return 100 - 100 / (1 + rs);
  });
}

function refMacd(closes, fastLen = 12, slowLen = 26, sigLen = 9) {
  const fast = refEma(closes, fastLen);
  const slow = refEma(closes, slowLen);
  const macd = closes.map((_, i) => fast[i] - slow[i]);
  const signal = refEma(macd, sigLen);
  const histogram = closes.map((_, i) => macd[i] - signal[i]);
  return { macd, signal, histogram };
}

function refSessionVwap(bars, tz = 'Etc/UTC') {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  let prevDay = null;
  let sumPV = 0;
  let sumV = 0;
  let sumP2V = 0;
  const vwap = [];
  const upper1 = [];
  const lower1 = [];
  for (const b of bars) {
    const day = dtf.format(new Date(b.time * 1000));
    if (day !== prevDay) {
      prevDay = day;
      sumPV = 0;
      sumV = 0;
      sumP2V = 0;
    }
    const p = (b.high + b.low + b.close) / 3;
    sumPV += p * b.volume;
    sumV += b.volume;
    sumP2V += p * p * b.volume;
    if (sumV === 0) {
      vwap.push(NaN);
      upper1.push(NaN);
      lower1.push(NaN);
    } else {
      const v = sumPV / sumV;
      const sd = Math.sqrt(Math.max(0, sumP2V / sumV - v * v));
      vwap.push(v);
      upper1.push(v + sd);
      lower1.push(v - sd);
    }
  }
  return { vwap, upper1, lower1 };
}

function makeHourlyBars(count = 120) {
  const baseTime = Date.UTC(2025, 0, 10, 0, 0, 0) / 1000;
  const bars = [];
  let price = 100;
  for (let i = 0; i < count; i += 1) {
    const delta = Math.sin(i * 0.27) * 2.5 + Math.cos(i * 0.11) * 1.2 + (i % 7 === 0 ? -1.8 : 0.4);
    const open = price;
    const close = Math.max(10, open + delta);
    const high = Math.max(open, close) + 1.1 + (i % 3) * 0.3;
    const low = Math.min(open, close) - 0.9 - (i % 4) * 0.25;
    const volume = i === 15 ? 0 : 100 + ((i * 37) % 500);
    const oi = 10_000 + i * 125 + Math.round(Math.sin(i * 0.4) * 400);
    bars.push({ time: baseTime + i * 3600, open, high, low, close, volume, oi });
    price = close;
  }
  return bars;
}

function assertSeriesClose(actual, expected, tol = 1e-8, label = 'series') {
  assert.equal(actual.length, expected.length, `${label}: length mismatch`);
  for (let i = 0; i < expected.length; i += 1) {
    const a = actual[i];
    const e = expected[i];
    if (Number.isNaN(e)) {
      assert.ok(a == null || Number.isNaN(a), `${label}[${i}]: expected NaN/null, got ${a}`);
    } else {
      assert.ok(Number.isFinite(a), `${label}[${i}]: expected finite ${e}, got ${a}`);
      assert.ok(
        Math.abs(a - e) <= tol,
        `${label}[${i}]: diff ${Math.abs(a - e)} > ${tol} (actual=${a}, expected=${e})`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Independent cross-check of built-in indicators: EMA, RSI, MACD, VWAP, OI
// ---------------------------------------------------------------------------
test('U15-1: Built-in EMA(9), RSI(14), MACD(12,26,9), VWAP(UTC/KST/NY), and OI indicators match independent formulas', () => {
  const bars = makeHourlyBars(120);
  const closes = bars.map((b) => b.close);

  const toSeries = (pts) => {
    if (!Array.isArray(pts)) return bars.map(() => NaN);
    const firstNonNull = pts.find((p) => p != null);
    if (firstNonNull && typeof firstNonNull === 'object' && 'time' in firstNonNull) {
      const map = new Map(pts.filter(Boolean).map((p) => [p.time, p.value]));
      return bars.map((b) => (map.has(b.time) && Number.isFinite(map.get(b.time)) ? map.get(b.time) : NaN));
    }
    return pts.map((v) => (Number.isFinite(v) ? v : NaN));
  };

  const byId = new Map(registeredIndicators().map((d) => [d.id, d]));

  // EMA(9)
  const emaRes = byId.get('ema').calc(bars, { period: 9, source: 'close' });
  assertSeriesClose(toSeries(emaRes.ma), refEma(closes, 9), 1e-9, 'openalgo EMA(9)');

  // RSI(14)
  const rsiRes = byId.get('rsi').calc(bars, { period: 14 });
  assertSeriesClose(toSeries(rsiRes.rsi), refRsi(closes, 14), 1e-9, 'openalgo RSI(14)');

  // MACD(12,26,9)
  const macdRes = byId.get('macd').calc(bars, { fast: 12, slow: 26, signal: 9 });
  const macdRef = refMacd(closes, 12, 26, 9);
  assertSeriesClose(toSeries(macdRes.macd), macdRef.macd, 1e-9, 'openalgo MACD line');
  assertSeriesClose(toSeries(macdRes.signal), macdRef.signal, 1e-9, 'openalgo MACD signal');
  assertSeriesClose(toSeries(macdRes.histogram), macdRef.histogram, 1e-9, 'openalgo MACD histogram');

  // VWAP across UTC, Asia/Seoul, America/New_York
  const vwapDesc = byId.get('vwap');
  for (const tz of ['Etc/UTC', 'Asia/Seoul', 'America/New_York']) {
    const vwapRes = vwapDesc.calc(bars, { anchor: 'session', source: 'hlc3', timezone: tz, band1: 1, calcMode: 'stdev' });
    const vRef = refSessionVwap(bars, tz);
    assertSeriesClose(toSeries(vwapRes.vwap), vRef.vwap, 1e-9, `openalgo VWAP(${tz})`);
    assertSeriesClose(toSeries(vwapRes.upper1), vRef.upper1, 1e-9, `openalgo VWAP upper1(${tz})`);
  }

  // OI, OI Change, OI Buildup
  const oiRes = byId.get('open-interest').calc(bars, {});
  assertSeriesClose(toSeries(oiRes.oi), bars.map((b) => b.oi), 1e-9, 'OI raw');

  const oiChgRes = byId.get('open-interest-change').calc(bars, {});
  const expectedDelta = bars.map((b, i) => (i === 0 ? NaN : b.oi - bars[i - 1].oi));
  assertSeriesClose(toSeries(oiChgRes.change), expectedDelta, 1e-9, 'OI Change delta');

  const oiBuildRes = byId.get('open-interest-buildup').calc(bars, {});
  const expectedState = bars.map((b, i) => {
    if (i === 0) return NaN;
    const dp = b.close - bars[i - 1].close;
    const doi = b.oi - bars[i - 1].oi;
    if (dp > 0 && doi > 0) return 1;
    if (dp < 0 && doi > 0) return 2;
    if (dp > 0 && doi < 0) return 3;
    if (dp < 0 && doi < 0) return 4;
    return NaN;
  });
  assertSeriesClose(toSeries(oiBuildRes.state), expectedState, 1e-9, 'OI Buildup state');
});

// ---------------------------------------------------------------------------
// 2. PineTS ta.ema, ta.rsi, ta.macd, ta.vwap match independent formulas
// ---------------------------------------------------------------------------
test('U15-2: PineTS ta.ema(9), ta.rsi(14), ta.macd(12,26,9), ta.vwap(hlc3) match independent formulas', async () => {
  const runWorker = await getWorkerHandler();
  const bars = makeHourlyBars(120);
  const closes = bars.map((b) => b.close);

  const code = `//@version=5
indicator("U15 Verify", overlay=false)
e = ta.ema(close, 9)
r = ta.rsi(close, 14)
[m, s, h] = ta.macd(close, 12, 26, 9)
v = ta.vwap(hlc3)
plot(e, title="EMA9")
plot(r, title="RSI14")
plot(m, title="MACD")
plot(s, title="SIG")
plot(h, title="HIST")
plot(v, title="VWAP")
`;
  const reply = await runWorker({
    code,
    language: 'pine',
    bars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });
  assert.equal(reply.error, undefined, `unexpected error: ${reply.error}`);

  const extract = (name) => {
    const plot = reply.plots.find((p) => p.name === name);
    assert.ok(plot, `missing plot ${name}`);
    const map = new Map(plot.points.map((pt) => [pt.time, pt.value]));
    return bars.map((b) => (map.has(b.time) && Number.isFinite(map.get(b.time)) ? map.get(b.time) : NaN));
  };

  assertSeriesClose(extract('EMA9'), refEma(closes, 9), 1e-8, 'PineTS EMA9');
  assertSeriesClose(extract('RSI14'), refRsi(closes, 14), 1e-8, 'PineTS RSI14');
  const macdRef = refMacd(closes, 12, 26, 9);
  assertSeriesClose(extract('MACD'), macdRef.macd, 1e-8, 'PineTS MACD');
  assertSeriesClose(extract('SIG'), macdRef.signal, 1e-8, 'PineTS SIG');
  assertSeriesClose(extract('HIST'), macdRef.histogram, 1e-8, 'PineTS HIST');
  assertSeriesClose(extract('VWAP'), refSessionVwap(bars, 'Etc/UTC').vwap, 1e-8, 'PineTS VWAP');
});

// ---------------------------------------------------------------------------
// 3. Bug A & B: request.security US/KR daily alignment + uppercase H timeframes
// ---------------------------------------------------------------------------
test('U15-3: request.security aligns US daily cross-symbol bars without 1-bar shift and accepts uppercase H timeframes', async () => {
  const tf4H = parsePineTimeframe('4H');
  assert.ok(tf4H?.supported, '4H must be supported');
  assert.equal(tf4H.intervalCode, '4h');
  assert.equal(tf4H.seconds, 14400);

  const tf1H = parsePineTimeframe('1H');
  assert.ok(tf1H?.supported, '1H must be supported');
  assert.equal(tf1H.intervalCode, '1h');

  const tf1M = parsePineTimeframe('1M');
  assert.ok(tf1M?.supported);
  assert.equal(tf1M.months, 1);

  const runWorker = await getWorkerHandler();

  const hourlyBars = makeHourlyBars(48);
  const reply4H = await runWorker({
    code: `//@version=5
indicator("HTF 4H")
h4 = request.security(syminfo.tickerid, "4H", close)
plot(h4, title="H4")`,
    language: 'pine',
    bars: hourlyBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });
  assert.equal(reply4H.error, undefined, `unexpected error: ${reply4H.error}`);
  assert.equal(reply4H.warnings?.length ?? 0, 0, `unexpected warnings: ${JSON.stringify(reply4H.warnings)}`);
  const h4Points = reply4H.plots[0].points.filter((p) => Number.isFinite(p.value));
  assert.ok(h4Points.length >= 40, `expected >=40 finite 4H points, got ${h4Points.length}`);

  const dayStart = Date.UTC(2025, 0, 6) / 1000; // Monday 2025-01-06
  const aaplDaily = Array.from({ length: 5 }, (_, i) => ({
    time: dayStart + i * 86400,
    open: 200 + i,
    high: 205 + i,
    low: 199 + i,
    close: 201 + i,
    volume: 1000,
  }));
  const msftDaily = Array.from({ length: 5 }, (_, i) => ({
    time: dayStart + i * 86400,
    open: 400 + i,
    high: 405 + i,
    low: 399 + i,
    close: 401 + i,
    volume: 1000,
  }));

  const replyUsDaily = await runWorker({
    code: `//@version=5
indicator("US Daily Cross")
msft = request.security("MSFT", "D", close)
plot(msft, title="MSFT")`,
    language: 'pine',
    bars: aaplDaily,
    symbol: 'AAPL',
    interval: 'D',
    market: 'us',
    securityData: { 'us:MSFT:D': msftDaily },
  });
  assert.equal(replyUsDaily.error, undefined, `unexpected error: ${replyUsDaily.error}`);
  const msftPoints = replyUsDaily.plots[0].points;
  assert.deepEqual(
    msftPoints.map((p) => p.value),
    [401, 402, 403, 404, 405],
    'US daily cross-symbol request.security must align same-day without 1-bar shift',
  );

  const usWeekly = synthesizeHigherTimeframeBars(
    aaplDaily.map((b) => ({ ...b, openTime: b.time * 1000, closeTime: (b.time + 86400) * 1000 })),
    timeframe('W'),
    'us',
    { useUtcDailyLabels: true },
  );
  assert.equal(usWeekly.bars.length, 1, 'Mon-Fri US daily bars must synthesize into 1 weekly bar');
  assert.equal(usWeekly.bars[0].open, 200);
  assert.equal(usWeekly.bars[0].close, 205);

  const intradaySec = toPineSecurityBars(msftDaily, timeframe('D'), 'us', { useUtcDailyLabels: false });
  assert.equal(intradaySec[0].openTime, (dayStart + 5 * 3600) * 1000);
});

// ---------------------------------------------------------------------------
// 4. Bug C & D: Pine error line/col reporting, error status styling, catalog reset
// ---------------------------------------------------------------------------
test('U15-4: request.security error reports line/col and main.js clears catalog state & marks error status', async () => {
  const runWorker = await getWorkerHandler();
  const bars = makeHourlyBars(24);

  const badTfReply = await runWorker({
    code: `//@version=5
indicator("Bad TF")
x = request.security(syminfo.tickerid, "BAD_TF", close)
plot(x)`,
    language: 'pine',
    bars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });
  assert.ok(badTfReply.error, 'invalid request.security timeframe must return error');
  assert.equal(badTfReply.line, 3, 'invalid request.security timeframe must report line 3');
  assert.ok(Number.isFinite(badTfReply.column) && badTfReply.column > 0, 'must report column');

  const badLtfReply = await runWorker({
    code: `//@version=5
indicator("Bad LTF")
// comment line
y = request.security_lower_tf(syminfo.tickerid, "4h", close)
plot(y)`,
    language: 'pine',
    bars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });
  assert.ok(badLtfReply.error, 'non-lower timeframe in request.security_lower_tf must return error');
  assert.equal(badLtfReply.line, 4, 'request.security_lower_tf error must report line 4');

  // Contract checks on main.js and style.css
  const mainSrc = fs.readFileSync(path.join(repoRoot, 'src/main.js'), 'utf8');
  const applyIdx = mainSrc.indexOf('function applyStudy()');
  assert.ok(applyIdx > 0, 'applyStudy must exist');
  const applyBody = mainSrc.slice(applyIdx, applyIdx + 600);
  assert.match(applyBody, /activeCatalogStudy\s*=\s*null/, 'applyStudy must reset activeCatalogStudy');

  assert.match(mainSrc, /function setScriptStatus\(/, 'setScriptStatus helper must exist');
  assert.match(mainSrc, /classList\?\.toggle\?\.\('is-error'/, 'setScriptStatus must toggle .is-error');
  assert.match(mainSrc, /setAttribute\?\.\('role',\s*'alert'\)/, 'setScriptStatus must set role=alert on error');
  assert.match(mainSrc, /setAttribute\?\.\('data-state',\s*'error'\)/, 'setScriptStatus must set data-state=error');

  const cssSrc = fs.readFileSync(path.join(repoRoot, 'src/style.css'), 'utf8');
  assert.match(cssSrc, /#script-status\.is-error\s*\{[^}]*color:\s*var\(--bad/, 'style.css must style #script-status.is-error');
});

// ---------------------------------------------------------------------------
// 5. Bug E: Binance Futures OI pagination for 1d/2h & timestamp-ordered merge
// ---------------------------------------------------------------------------
test('U15-5: Binance Futures OI paginates 1d/2h correctly, keeps latest timestamp per bucket, and includes last bar', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const tenDaysAgo = nowSec - 10 * 86400;
  const calls = [];
  const mockFetch = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const startMs = Number(u.searchParams.get('startTime'));
    const endMs = Number(u.searchParams.get('endTime'));
    const out = [];
    for (let ts = startMs; ts <= endMs; ts += 86400_000) {
      out.push({ timestamp: ts, sumOpenInterest: '12345.67' });
    }
    return out;
  };

  const rows = await binanceFuturesOpenInterest('U15TESTUSDT', 'D', tenDaysAgo, nowSec, { fetchJson: mockFetch });
  assert.equal(calls.length, 1, `10-day 1d OI fetch must use 1 page, got ${calls.length}`);
  assert.match(calls[0], /period=1d/, 'D interval must map to period=1d');
  assert.ok(rows.length >= 10, `expected >=10 daily OI rows, got ${rows.length}`);

  // Unsorted rows within the same 1h bucket: must keep the latest timestamp's OI
  const bucketStart = 1_700_000_000 - (1_700_000_000 % 3600);
  const bars = [{ time: bucketStart, open: 100, high: 105, low: 99, close: 104, volume: 10 }];
  mergeOpenInterestIntoBars(
    bars,
    [
      { timestamp: (bucketStart + 3500) * 1000, sumOpenInterest: '9999.5' },
      { timestamp: (bucketStart + 600) * 1000, sumOpenInterest: '1111.0' },
    ],
    3600,
  );
  assert.equal(bars[0].oi, 9999.5, 'mergeOpenInterestIntoBars must retain the latest timestamp within each bucket');

  // Verify cryptoBars passes inclusive end of last candle to binanceFuturesOpenInterest
  const pricesSrc = fs.readFileSync(path.join(repoRoot, 'feeds/public-prices.mjs'), 'utf8');
  assert.match(
    pricesSrc,
    /const oiTo = out\[out\.length - 1\]\.time \+ Math\.max\(0, oiPeriodSec - 1\)/,
    'cryptoBars must request OI through the end of the latest candle',
  );
});

// ---------------------------------------------------------------------------
// 6. Bug F: Catalog VWAP receives chart exchange timezone (e.g. Asia/Seoul)
// ---------------------------------------------------------------------------
test('U15-6: runCatalogIndicator forwards chart.timezone so catalog VWAP resets on exchange session midnight', async () => {
  const bars = makeHourlyBars(72).map((b, i) => ({ ...b, volume: b.volume > 0 ? b.volume : 150 + i }));

  const kstResult = await runCatalogIndicator(
    'vwap',
    bars,
    { anchor: 'Session', source: 'hlc3', bandMultiplier1: 1 },
    { timezone: 'Asia/Seoul' },
  );
  const utcResult = await runCatalogIndicator(
    'vwap',
    bars,
    { anchor: 'Session', source: 'hlc3', bandMultiplier1: 1 },
    { timezone: 'Etc/UTC' },
  );

  const findVwapPlot = (res) => res.richPlots.find((p) => /vwap/i.test(p.title || p.name || p.id || '')) ?? res.richPlots[0];
  const kstPlot = findVwapPlot(kstResult);
  const utcPlot = findVwapPlot(utcResult);
  assert.ok(kstPlot?.points?.length === bars.length, 'catalog VWAP must produce points for all bars');

  const kstActual = kstPlot.points.map((pt) => pt.value);
  const utcActual = utcPlot.points.map((pt) => pt.value);
  const kstExpected = refSessionVwap(bars, 'Asia/Seoul').vwap;
  const utcExpected = refSessionVwap(bars, 'Etc/UTC').vwap;

  assertSeriesClose(kstActual, kstExpected, 1e-8, 'catalog VWAP (Asia/Seoul)');
  assertSeriesClose(utcActual, utcExpected, 1e-8, 'catalog VWAP (Etc/UTC)');

  // Confirm KST and UTC actually diverge after KST midnight (15:00 UTC)
  let maxDiff = 0;
  for (let i = 15; i < bars.length; i += 1) {
    maxDiff = Math.max(maxDiff, Math.abs(kstActual[i] - utcActual[i]));
  }
  assert.ok(maxDiff > 0.1, `expected Asia/Seoul and Etc/UTC catalog VWAP to diverge, maxDiff=${maxDiff}`);

  // Verify main.js passes resolveIndicatorExchangeTimezone(widget.market?.()) to activeCatalogStudy.run
  const mainSrc = fs.readFileSync(path.join(repoRoot, 'src/main.js'), 'utf8');
  assert.match(
    mainSrc,
    /timezone:\s*resolveIndicatorExchangeTimezone\(widget\.market\?\.\(\)\)/,
    'main.js must pass exchange timezone to catalog indicator runner',
  );
});
