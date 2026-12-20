import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pineInput } from '../src/strategy-engine.js';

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
const { PineTS } = await import('/vendor/pinets.mjs');

async function dispatchWorkerMessage(data) {
  const index = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, index + 1, 'expected exactly one reply per worker message');
  return postedReplies[index];
}

// Deterministic 120-bar OHLCV dataset (1h crypto bars) with trends, pullbacks, and crossovers.
const baseStart = Date.UTC(2026, 9, 1) / 1000;
export const deterministicBars = Array.from({ length: 120 }, (_, i) => {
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

export const MATRIX_INDICATORS = [
  {
    id: 'rsi',
    name: '1. RSI (overlay=false, hline 70/30)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['RSI', 'Overbought', 'Oversold'],
    expectedMissing: ['overlay=false', 'hline'],
    code: `//@version=5
indicator("RSI", overlay=false)
len = input.int(14, "Length")
r = ta.rsi(close, len)
plot(r, "RSI", color=color.purple)
hline(70, "Overbought", color=color.red)
hline(30, "Oversold", color=color.green)`,
  },
  {
    id: 'macd',
    name: '2. MACD (overlay=false, histogram + signal + macd)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Histogram', 'MACD', 'Signal'],
    expectedMissing: ['overlay=false', 'style_columns'],
    code: `//@version=5
indicator("MACD", overlay=false)
[macdLine, signalLine, histLine] = ta.macd(close, 12, 26, 9)
plot(histLine, "Histogram", style=plot.style_columns, color=color.gray)
plot(macdLine, "MACD", color=color.blue)
plot(signalLine, "Signal", color=color.orange)`,
  },
  {
    id: 'bb',
    name: '3. Bollinger Bands (overlay=true, fill)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Upper', 'Basis', 'Lower'],
    expectedMissing: ['fill'],
    code: `//@version=5
indicator("Bollinger Bands", overlay=true)
[middle, upper, lower] = ta.bb(close, 20, 2.0)
p1 = plot(upper, "Upper", color=color.teal)
plot(middle, "Basis", color=color.orange)
p2 = plot(lower, "Lower", color=color.teal)
fill(p1, p2, color=color.new(color.teal, 90))`,
  },
  {
    id: 'supertrend',
    name: '4. Supertrend (overlay=true, dynamic color)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Supertrend'],
    expectedMissing: ['dynamic_color'],
    code: `//@version=5
indicator("Supertrend", overlay=true)
[st, dir] = ta.supertrend(3.0, 10)
plot(st, "Supertrend", color=dir < 0 ? color.green : color.red)`,
  },
  {
    id: 'vwap',
    name: '5. VWAP',
    expectedStatus: 'PASS',
    expectedPlots: ['VWAP'],
    expectedMissing: [],
    code: `//@version=5
indicator("VWAP", overlay=true)
v = ta.vwap(hlc3)
plot(v, "VWAP", color=color.yellow)`,
  },
  {
    id: 'ema_ribbon',
    name: '6. EMA Ribbon (multiple plots + inputs)',
    expectedStatus: 'PASS',
    expectedPlots: ['EMA 8', 'EMA 13', 'EMA 21', 'EMA 34', 'EMA 55'],
    expectedMissing: [],
    code: `//@version=5
indicator("EMA Ribbon", overlay=true)
l1 = input.int(8, "EMA 1")
l2 = input.int(13, "EMA 2")
l3 = input.int(21, "EMA 3")
l4 = input.int(34, "EMA 4")
l5 = input.int(55, "EMA 5")
plot(ta.ema(close, l1), "EMA 8")
plot(ta.ema(close, l2), "EMA 13")
plot(ta.ema(close, l3), "EMA 21")
plot(ta.ema(close, l4), "EMA 34")
plot(ta.ema(close, l5), "EMA 55")`,
  },
  {
    id: 'stochastic',
    name: '7. Stochastic (overlay=false, hline 80/20)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['%K', '%D', 'OB', 'OS'],
    expectedMissing: ['overlay=false', 'hline'],
    code: `//@version=5
indicator("Stochastic", overlay=false)
k = ta.sma(ta.stoch(close, high, low, 14), 3)
d = ta.sma(k, 3)
plot(k, "%K", color=color.blue)
plot(d, "%D", color=color.orange)
hline(80, "OB")
hline(20, "OS")`,
  },
  {
    id: 'atr_bands',
    name: '8. ATR Bands',
    expectedStatus: 'PASS',
    expectedPlots: ['ATR Upper', 'Basis', 'ATR Lower'],
    expectedMissing: [],
    code: `//@version=5
indicator("ATR Bands", overlay=true)
len = input.int(14, "ATR Length")
mult = input.float(2.0, "Multiplier")
basis = ta.ema(close, 20)
atrVal = ta.atr(len)
plot(basis + atrVal * mult, "ATR Upper", color=color.red)
plot(basis, "Basis", color=color.gray)
plot(basis - atrVal * mult, "ATR Lower", color=color.green)`,
  },
  {
    id: 'ichimoku',
    name: '9. Ichimoku Cloud (fill + multiple plots)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Tenkan', 'Kijun', 'Senkou A', 'Senkou B', 'Chikou'],
    expectedMissing: ['dynamic_color', 'fill', 'offset'],
    code: `//@version=5
indicator("Ichimoku Cloud", overlay=true)
tenkan = math.avg(ta.lowest(9), ta.highest(9))
kijun = math.avg(ta.lowest(26), ta.highest(26))
senkouA = math.avg(tenkan, kijun)
senkouB = math.avg(ta.lowest(52), ta.highest(52))
plot(tenkan, "Tenkan", color=color.blue)
plot(kijun, "Kijun", color=color.red)
pA = plot(senkouA, "Senkou A", offset=25, color=color.green)
pB = plot(senkouB, "Senkou B", offset=25, color=color.maroon)
plot(close, "Chikou", offset=-25, color=color.purple)
fill(pA, pB, color=senkouA > senkouB ? color.new(color.green, 85) : color.new(color.red, 85))`,
  },
  {
    id: 'pivots',
    name: '10. Pivot Points / High-Low',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Pivot High', 'Pivot Low'],
    expectedMissing: ['style_circles', 'offset'],
    code: `//@version=5
indicator("Pivot High Low", overlay=true)
ph = ta.pivothigh(high, 5, 5)
pl = ta.pivotlow(low, 5, 5)
plot(ph, "Pivot High", style=plot.style_circles, offset=-5, color=color.red)
plot(pl, "Pivot Low", style=plot.style_circles, offset=-5, color=color.green)`,
  },
  {
    id: 'obv_volma',
    name: '11. OBV / Volume MA',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['OBV', 'Vol MA'],
    expectedMissing: ['overlay=false'],
    code: `//@version=5
indicator("OBV and Volume MA", overlay=false)
obvVal = ta.obv
volMa = ta.sma(volume, 20)
plot(obvVal, "OBV", color=color.blue)
plot(volMa, "Vol MA", color=color.orange)`,
  },
  {
    id: 'crossover_plotshape',
    name: '12. Crossover Signal (plotshape)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['Fast EMA', 'Slow EMA'],
    expectedMissing: ['plotshape'],
    code: `//@version=5
indicator("Crossover Signal", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
bull = ta.crossover(fast, slow)
bear = ta.crossunder(fast, slow)
plot(fast, "Fast EMA", color=color.green)
plot(slow, "Slow EMA", color=color.red)
plotshape(bull, "Buy", style=shape.triangleup, location=location.belowbar, color=color.green)
plotshape(bear, "Sell", style=shape.triangledown, location=location.abovebar, color=color.red)`,
  },
  {
    id: 'dmi_v6',
    name: '13. DMI / ADX (v6, overlay=false)',
    expectedStatus: 'PARTIAL',
    expectedPlots: ['+DI', '-DI', 'ADX'],
    expectedMissing: ['overlay=false'],
    code: `//@version=6
indicator("DMI", overlay=false)
[diplus, diminus, adx] = ta.dmi(14, 14)
plot(diplus, "+DI", color=color.green)
plot(diminus, "-DI", color=color.red)
plot(adx, "ADX", color=color.white)`,
  },
];

function detectGaps(rawResult, workerReply) {
  const gaps = [];
  if (rawResult?.indicator?.overlay === false) {
    gaps.push('overlay=false');
  }
  const workerNames = new Set((workerReply.plots ?? []).map(p => p.name));
  for (const [name, plot] of Object.entries(rawResult?.plots ?? {})) {
    if (name.startsWith('__')) continue;
    const style = plot?.options?.style;
    if (style === 'hline') gaps.push('hline');
    if (style === 'style_columns') gaps.push('style_columns');
    if (style === 'style_circles') gaps.push('style_circles');
    if (style === 'fill' && !workerNames.has(name)) gaps.push('fill');
    if (style === 'shape' && !workerNames.has(name)) gaps.push('plotshape');
    if (Number.isFinite(plot?.options?.offset) && plot.options.offset !== 0) {
      gaps.push('offset');
    }
    const colors = new Set(
      (plot?.data ?? []).map(pt => pt?.options?.color).filter(Boolean)
    );
    if (colors.size > 1) {
      gaps.push('dynamic_color');
    }
  }
  return [...new Set(gaps)];
}

async function runMatrixEntry(spec) {
  const workerReply = await dispatchWorkerMessage({
    language: 'pine',
    code: spec.code,
    bars: deterministicBars,
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
  });

  const { period, bars: inputBars } = pineInput(deterministicBars, '1h', 'crypto');
  const rawResult = await new PineTS(inputBars, 'BTCUSDT', period).run(spec.code);
  const detectedGaps = detectGaps(rawResult, workerReply);
  const status = workerReply.error
    ? 'FAIL'
    : detectedGaps.length > 0
      ? 'PARTIAL'
      : 'PASS';

  return { spec, workerReply, rawResult, detectedGaps, status };
}

for (const spec of MATRIX_INDICATORS) {
  test(`Pine compat matrix: ${spec.name}`, async () => {
    const { workerReply, rawResult, detectedGaps, status } = await runMatrixEntry(spec);
    assert.equal(workerReply.error, undefined, `${spec.id} should not error in PineTS/worker`);
    assert.deepEqual(
      workerReply.plots.map(p => p.name),
      spec.expectedPlots,
      `${spec.id} worker plots should match expected numeric series`
    );
    for (const plot of workerReply.plots) {
      assert.ok(
        plot.points.some(pt => Number.isFinite(pt.value)),
        `${spec.id} plot ${plot.name} should have finite points`
      );
      // Verify study-worker strips PineTS options/metadata today.
      assert.equal('options' in plot, false);
    }
    assert.equal(status, spec.expectedStatus);
    assert.deepEqual(detectedGaps.sort(), [...spec.expectedMissing].sort());

    // Extra deterministic signal checks on PineTS raw output.
    if (spec.id === 'supertrend') {
      const colors = new Set(rawResult.plots.Supertrend.data.map(pt => pt?.options?.color).filter(Boolean));
      assert.ok(colors.size >= 2, 'supertrend should emit multiple dynamic colors in PineTS');
    }
    if (spec.id === 'crossover_plotshape') {
      const buys = rawResult.plots.Buy.data.filter(pt => pt.value === true).length;
      const sells = rawResult.plots.Sell.data.filter(pt => pt.value === true).length;
      assert.ok(buys > 0 && sells > 0, `expected crossover signals, got buys=${buys}, sells=${sells}`);
    }
  });
}
