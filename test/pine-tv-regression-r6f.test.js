import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pinetsBrowserUrl = pathToFileURL(
  path.resolve(repoRoot, 'node_modules/pinets/dist/pinets.min.browser.es.js')
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { shortCircuit: true, url: pinetsBrowserUrl };
    }
    return nextResolve(specifier, context);
  },
});

const WORKER_APIS = [
  'fetch',
  'WebSocket',
  'EventSource',
  'XMLHttpRequest',
  'importScripts',
];

const originalProto = Object.getPrototypeOf(globalThis);
class WorkerGlobalScope {}
Object.setPrototypeOf(WorkerGlobalScope.prototype, originalProto);

for (const name of WORKER_APIS) {
  const stub = function stubApi() {};
  Object.defineProperty(WorkerGlobalScope.prototype, name, {
    value: stub,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, name, {
    value: stub,
    writable: true,
    configurable: true,
  });
}

Object.defineProperty(WorkerGlobalScope.prototype, 'postMessage', {
  value: function protoPostMessage() {},
  writable: true,
  configurable: true,
});
Object.defineProperty(WorkerGlobalScope.prototype, 'onmessage', {
  value: null,
  writable: true,
  configurable: true,
});

Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype);
globalThis.WorkerGlobalScope = WorkerGlobalScope;

const postedReplies = [];
globalThis.self = globalThis;
Object.defineProperty(globalThis.self, 'postMessage', {
  value: (message) => {
    postedReplies.push(message);
  },
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function dispatchWorkerMessage(data) {
  const index = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, index + 1, 'expected exactly one reply per worker message');
  return postedReplies[index];
}

// Deterministic 120-bar OHLCV dataset (1h crypto bars, 5 UTC days)
const baseStart = Date.UTC(2026, 9, 1) / 1000;
const deterministicBars = Array.from({ length: 120 }, (_, i) => {
  const wave = Math.sin(i / 6) * 8 + Math.cos(i / 13) * 5;
  const trend = i < 40 ? i * 0.4 : i < 80 ? 16 - (i - 40) * 0.5 : -4 + (i - 80) * 0.6;
  const close = Number((100 + trend + wave).toFixed(4));
  const prevTrend = i - 1 < 40 ? (i - 1) * 0.4 : i - 1 < 80 ? 16 - (i - 41) * 0.5 : -4 + (i - 81) * 0.6;
  const prevWave = Math.sin((i - 1) / 6) * 8 + Math.cos((i - 1) / 13) * 5;
  const open = i === 0 ? 99.5 : Number((100 + prevTrend + prevWave).toFixed(4));
  const high = Number((Math.max(open, close) + 1.5 + (i % 3) * 0.4).toFixed(4));
  const low = Number((Math.min(open, close) - 1.5 - ((i + 1) % 3) * 0.4).toFixed(4));
  const volume = 1000 + (i % 10) * 150 + Math.round(Math.abs(close - open) * 80);
  return {
    time: baseStart + i * 3600,
    open,
    high,
    low,
    close,
    volume,
  };
});

// --- Closed-form TradingView mathematical reference formulas ---

function tvSma(values, len) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  let validCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      sum = 0;
      validCount = 0;
      continue;
    }
    sum += v;
    validCount++;
    if (validCount > len) {
      sum -= values[i - len];
      validCount = len;
    }
    if (validCount === len) {
      out[i] = sum / len;
    }
  }
  return out;
}

function tvEma(values, len) {
  const out = new Array(values.length).fill(NaN);
  const alpha = 2 / (len + 1);
  let sum = 0;
  let validCount = 0;
  let initialized = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) {
      if (initialized) {
        out[i] = NaN;
      }
      continue;
    }
    if (!initialized) {
      sum += v;
      validCount++;
      if (validCount === len) {
        out[i] = sum / len;
        initialized = true;
      }
    } else {
      out[i] = alpha * v + (1 - alpha) * out[i - 1];
    }
  }
  return out;
}

function tvRma(values, len) {
  const out = new Array(values.length).fill(NaN);
  const alpha = 1 / len;
  let sum = 0;
  let validCount = 0;
  let initialized = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) continue;
    if (!initialized) {
      sum += v;
      validCount++;
      if (validCount === len) {
        out[i] = sum / len;
        initialized = true;
      }
    } else {
      out[i] = alpha * v + (1 - alpha) * out[i - 1];
    }
  }
  return out;
}

function tvRsi(closes, len = 14) {
  const gains = new Array(closes.length).fill(NaN);
  const losses = new Array(closes.length).fill(NaN);
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains[i] = Math.max(diff, 0);
    losses[i] = Math.max(-diff, 0);
  }
  const avgGain = tvRma(gains, len);
  const avgLoss = tvRma(losses, len);
  return closes.map((_, i) => {
    if (!Number.isFinite(avgGain[i]) || !Number.isFinite(avgLoss[i])) return NaN;
    if (avgLoss[i] === 0) return avgGain[i] === 0 ? 50 : 100;
    const rs = avgGain[i] / avgLoss[i];
    return 100 - 100 / (1 + rs);
  });
}

function tvMacd(closes, fastLen = 12, slowLen = 26, sigLen = 9) {
  const fast = tvEma(closes, fastLen);
  const slow = tvEma(closes, slowLen);
  const macd = closes.map((_, i) =>
    Number.isFinite(fast[i]) && Number.isFinite(slow[i]) ? fast[i] - slow[i] : NaN
  );
  const signal = tvEma(macd, sigLen);
  const hist = closes.map((_, i) =>
    Number.isFinite(macd[i]) && Number.isFinite(signal[i]) ? macd[i] - signal[i] : NaN
  );
  return { macd, signal, hist };
}

function tvBollinger(closes, len = 20, mult = 2.0) {
  const middle = tvSma(closes, len);
  const upper = new Array(closes.length).fill(NaN);
  const lower = new Array(closes.length).fill(NaN);
  for (let i = len - 1; i < closes.length; i++) {
    const mean = middle[i];
    if (!Number.isFinite(mean)) continue;
    let sqSum = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const d = closes[j] - mean;
      sqSum += d * d;
    }
    const stdev = Math.sqrt(sqSum / len);
    upper[i] = mean + mult * stdev;
    lower[i] = mean - mult * stdev;
  }
  return { middle, upper, lower };
}

function tvTrueRange(bars) {
  return bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prevClose = bars[i - 1].close;
    return Math.max(
      b.high - b.low,
      Math.abs(b.high - prevClose),
      Math.abs(b.low - prevClose)
    );
  });
}

function tvAtr(bars, len = 14) {
  return tvRma(tvTrueRange(bars), len);
}

function tvVwap(bars) {
  const out = new Array(bars.length).fill(NaN);
  let currentDay = -1;
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < bars.length; i++) {
    const day = Math.floor(bars[i].time / 86400);
    if (day !== currentDay) {
      currentDay = day;
      cumPV = 0;
      cumV = 0;
    }
    const hlc3 = (bars[i].high + bars[i].low + bars[i].close) / 3;
    cumPV += hlc3 * bars[i].volume;
    cumV += bars[i].volume;
    out[i] = cumV > 0 ? cumPV / cumV : NaN;
  }
  return out;
}

function tvStochastic(bars, kLen = 14, smoothK = 3, smoothD = 3) {
  const rawK = new Array(bars.length).fill(NaN);
  for (let i = kLen - 1; i < bars.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - kLen + 1; j <= i; j++) {
      if (bars[j].high > hh) hh = bars[j].high;
      if (bars[j].low < ll) ll = bars[j].low;
    }
    rawK[i] = hh === ll ? 0 : (100 * (bars[i].close - ll)) / (hh - ll);
  }
  const k = tvSma(rawK, smoothK);
  const d = tvSma(k, smoothD);
  return { k, d };
}

function tvSupertrend(bars, factor = 3.0, atrLen = 10) {
  const atr = tvAtr(bars, atrLen);
  const st = new Array(bars.length).fill(NaN);
  const dir = new Array(bars.length).fill(NaN);
  const finalUpper = new Array(bars.length).fill(NaN);
  const finalLower = new Array(bars.length).fill(NaN);

  for (let i = 0; i < bars.length; i++) {
    if (!Number.isFinite(atr[i])) continue;
    const hl2 = (bars[i].high + bars[i].low) / 2;
    const upperBand = hl2 + factor * atr[i];
    const lowerBand = hl2 - factor * atr[i];

    if (i === 0 || !Number.isFinite(atr[i - 1])) {
      finalUpper[i] = upperBand;
      finalLower[i] = lowerBand;
      dir[i] = 1;
      st[i] = finalUpper[i];
      continue;
    }

    const prevClose = bars[i - 1].close;
    finalLower[i] =
      lowerBand > finalLower[i - 1] || prevClose < finalLower[i - 1]
        ? lowerBand
        : finalLower[i - 1];
    finalUpper[i] =
      upperBand < finalUpper[i - 1] || prevClose > finalUpper[i - 1]
        ? upperBand
        : finalUpper[i - 1];

    const prevSt = st[i - 1];
    if (prevSt === finalUpper[i - 1]) {
      dir[i] = bars[i].close > finalUpper[i] ? -1 : 1;
    } else {
      dir[i] = bars[i].close < finalLower[i] ? 1 : -1;
    }
    st[i] = dir[i] === -1 ? finalLower[i] : finalUpper[i];
  }
  return { st, dir };
}

const TOLERANCE = 1e-4;

function compareSeries(label, plotPoints, expectedSeries, bars, { skipLeading = 0 } = {}) {
  const byTime = new Map(plotPoints.map((pt) => [pt.time, pt.value]));
  let compared = 0;
  let maxAbsErr = 0;
  let maxErrBar = -1;
  let nanMismatches = 0;

  for (let i = skipLeading; i < bars.length; i++) {
    const actual = byTime.get(bars[i].time);
    const expected = expectedSeries[i];
    const actualFinite = Number.isFinite(actual);
    const expectedFinite = Number.isFinite(expected);

    if (!actualFinite && !expectedFinite) continue;
    if (actualFinite !== expectedFinite) {
      nanMismatches++;
      assert.fail(
        `${label} bar ${i} finiteness mismatch: actual=${actual}, expected=${expected}`
      );
    }
    const err = Math.abs(actual - expected);
    compared++;
    if (err > maxAbsErr) {
      maxAbsErr = err;
      maxErrBar = i;
    }
    assert.ok(
      err <= TOLERANCE,
      `${label} bar ${i}: actual=${actual}, expected=${expected}, err=${err} > ${TOLERANCE}`
    );
  }

  return { label, compared, maxAbsErr, maxErrBar, nanMismatches };
}

const closes = deterministicBars.map((b) => b.close);

test('TV regression: RSI 14 (Pine v5, Wilder RMA)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("RSI 14", overlay=false)
plot(ta.rsi(close, 14), "RSI")`,
  });
  assert.equal(reply.error, undefined);
  const plot = reply.plots.find((p) => p.name === 'RSI');
  assert.ok(plot);
  const metrics = compareSeries('RSI(14)', plot.points, tvRsi(closes, 14), deterministicBars);
  assert.equal(metrics.compared, 106);
  console.log('[TV-REG]', JSON.stringify(metrics));
});

test('TV regression: MACD 12/26/9 (Pine v5)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("MACD 12/26/9", overlay=false)
[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)
plot(macdLine, "MACD")
plot(signalLine, "Signal")
plot(histLine, "Histogram")`,
  });
  assert.equal(reply.error, undefined);
  const ref = tvMacd(closes, 12, 26, 9);
  const m1 = compareSeries('MACD.line', reply.plots.find((p) => p.name === 'MACD').points, ref.macd, deterministicBars);
  const m2 = compareSeries('MACD.signal', reply.plots.find((p) => p.name === 'Signal').points, ref.signal, deterministicBars);
  const m3 = compareSeries('MACD.hist', reply.plots.find((p) => p.name === 'Histogram').points, ref.hist, deterministicBars);
  assert.equal(m1.compared, 95);
  assert.equal(m2.compared, 87);
  assert.equal(m3.compared, 87);
  console.log('[TV-REG]', JSON.stringify([m1, m2, m3]));
});

test('TV regression: Bollinger Bands 20/2 (Pine v5, SMA + population Stdev)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("BB 20/2", overlay=true)
[middle, upper, lower] = ta.bb(close, 20, 2.0)
plot(middle, "Basis")
plot(upper, "Upper")
plot(lower, "Lower")`,
  });
  assert.equal(reply.error, undefined);
  const ref = tvBollinger(closes, 20, 2.0);
  const m1 = compareSeries('BB.basis', reply.plots.find((p) => p.name === 'Basis').points, ref.middle, deterministicBars);
  const m2 = compareSeries('BB.upper', reply.plots.find((p) => p.name === 'Upper').points, ref.upper, deterministicBars);
  const m3 = compareSeries('BB.lower', reply.plots.find((p) => p.name === 'Lower').points, ref.lower, deterministicBars);
  assert.equal(m1.compared, 101);
  console.log('[TV-REG]', JSON.stringify([m1, m2, m3]));
});

test('TV regression: EMA 8 and EMA 21 (Pine v6)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=6
indicator("EMA 8/21", overlay=true)
plot(ta.ema(close, 8), "EMA 8")
plot(ta.ema(close, 21), "EMA 21")`,
  });
  assert.equal(reply.error, undefined);
  const m1 = compareSeries('EMA(8)', reply.plots.find((p) => p.name === 'EMA 8').points, tvEma(closes, 8), deterministicBars);
  const m2 = compareSeries('EMA(21)', reply.plots.find((p) => p.name === 'EMA 21').points, tvEma(closes, 21), deterministicBars);
  assert.equal(m1.compared, 113);
  assert.equal(m2.compared, 100);
  console.log('[TV-REG]', JSON.stringify([m1, m2]));
});

test('TV regression: ATR 14 (Pine v5, Wilder RMA)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("ATR 14", overlay=false)
plot(ta.atr(14), "ATR")`,
  });
  assert.equal(reply.error, undefined);
  const m = compareSeries('ATR(14)', reply.plots.find((p) => p.name === 'ATR').points, tvAtr(deterministicBars, 14), deterministicBars);
  assert.equal(m.compared, 107);
  console.log('[TV-REG]', JSON.stringify(m));
});

test('TV regression: Session VWAP (Pine v5)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("VWAP", overlay=true)
plot(ta.vwap(hlc3), "VWAP")`,
  });
  assert.equal(reply.error, undefined);
  const m = compareSeries('VWAP', reply.plots.find((p) => p.name === 'VWAP').points, tvVwap(deterministicBars), deterministicBars);
  assert.equal(m.compared, 120);
  console.log('[TV-REG]', JSON.stringify(m));
});

test('TV regression: Stochastic 14/3/3 (Pine v5)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("Stoch 14/3/3", overlay=false)
k = ta.sma(ta.stoch(close, high, low, 14), 3)
d = ta.sma(k, 3)
plot(k, "%K")
plot(d, "%D")`,
  });
  assert.equal(reply.error, undefined);
  const ref = tvStochastic(deterministicBars, 14, 3, 3);
  const m1 = compareSeries('Stoch.%K', reply.plots.find((p) => p.name === '%K').points, ref.k, deterministicBars);
  const m2 = compareSeries('Stoch.%D', reply.plots.find((p) => p.name === '%D').points, ref.d, deterministicBars);
  assert.equal(m1.compared, 105);
  assert.equal(m2.compared, 103);
  console.log('[TV-REG]', JSON.stringify([m1, m2]));
});

test('TV regression: Supertrend 10/3 (Pine v5)', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("Supertrend 10/3", overlay=true)
[st, dir] = ta.supertrend(3.0, 10)
plot(st, "Supertrend")
plot(dir, "Direction")`,
  });
  assert.equal(reply.error, undefined);
  const ref = tvSupertrend(deterministicBars, 3.0, 10);
  const m1 = compareSeries('Supertrend.st', reply.plots.find((p) => p.name === 'Supertrend').points, ref.st, deterministicBars);
  const m2 = compareSeries('Supertrend.dir', reply.plots.find((p) => p.name === 'Direction').points, ref.dir, deterministicBars);
  assert.ok(m1.compared >= 110);
  console.log('[TV-REG]', JSON.stringify([m1, m2]));
});

test('Study worker visual plots: plotchar, plotarrow, bgcolor, barcolor', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    code: `//@version=5
indicator("Visual Plots", overlay=true)
bull = close > open
plotchar(bull, "BullChar", "▲", location.belowbar, color.green)
plotarrow(close - open, "BodyArrow", colorup=color.green, colordown=color.red)
bgcolor(bull ? color.new(color.green, 90) : na)
barcolor(bull ? color.lime : color.maroon)
plot(close, "Close")`,
  });
  assert.equal(reply.error, undefined);
  assert.ok(Array.isArray(reply.richPlots) && reply.richPlots.length >= 4, 'expected richPlots for visual helpers');

  const styles = reply.richPlots.map((p) => ({ name: p.name, style: p.options?.style, len: p.points?.length }));
  console.log('[TV-VISUALS]', JSON.stringify(styles));

  const bullChar = reply.richPlots.find((p) => p.name === 'BullChar');
  assert.ok(bullChar, 'BullChar should be present in richPlots');
  assert.equal(bullChar.options?.style, 'char');
  assert.ok(bullChar.points.some((pt) => pt.value === true));

  const bodyArrow = reply.richPlots.find((p) => p.name === 'BodyArrow');
  assert.ok(bodyArrow, 'BodyArrow should be present in richPlots');
  assert.equal(bodyArrow.options?.style, 'shape');
  assert.ok(bodyArrow.points.some((pt) => Number.isFinite(pt.value) && pt.value !== 0));

  const bg = reply.richPlots.find((p) => p.options?.style === 'background');
  assert.ok(bg, 'bgcolor plot should be present in richPlots');
  assert.ok(bg.points.some((pt) => pt.color != null || pt.options?.color != null));

  const bar = reply.richPlots.find((p) => p.options?.style === 'barcolor');
  assert.ok(bar, 'barcolor plot should be present in richPlots');
  assert.equal(bar.points.filter((pt) => pt.color != null || pt.options?.color != null).length, 120);
});
