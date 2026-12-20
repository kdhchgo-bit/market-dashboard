import test from 'node:test';
import assert from 'node:assert/strict';
import { loadIndicator } from '../vendor/lwc-indicators/loader.mjs';

/**
 * Generates 120 deterministic OHLCV bars with realistic oscillations,
 * trend shifts, and varying true range / volume.
 */
function generateDeterministicBars(count = 120) {
  const bars = [];
  let prevClose = 100;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.37) * 2.4 + Math.cos(i * 0.13) * 1.5;
    const drift = i < 40 ? 0.18 : i < 80 ? -0.12 : 0.22;
    const open = prevClose + Math.sin(i * 0.91) * 0.35;
    const close = Math.max(10, prevClose + drift + wave * 0.45);
    const wickUp = Math.abs(Math.sin(i * 1.27)) * 1.6 + 0.25;
    const wickDown = Math.abs(Math.cos(i * 1.11)) * 1.5 + 0.25;
    const high = Math.max(open, close) + wickUp;
    const low = Math.min(open, close) - wickDown;
    const volume = Math.round(10000 + Math.abs(Math.sin(i * 0.53)) * 8500 + i * 25);
    bars.push({
      time: 1700000000 + i * 86400,
      open,
      high,
      low,
      close,
      volume,
    });
    prevClose = close;
  }
  return bars;
}

// Closed-form TradingView reference formulas

function tvSma(values, length) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  let validCount = 0;
  const window = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v)) {
      window.length = 0;
      sum = 0;
      validCount = 0;
      continue;
    }
    window.push(v);
    sum += v;
    validCount++;
    if (validCount > length) {
      sum -= window.shift();
      validCount--;
    }
    if (validCount === length) {
      out[i] = sum / length;
    }
  }
  return out;
}

function tvEma(values, length) {
  const out = new Array(values.length).fill(NaN);
  const alpha = 2 / (length + 1);
  let ema = NaN;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    if (Number.isNaN(ema)) {
      seedSum += v;
      seedCount++;
      if (seedCount === length) {
        ema = seedSum / length;
        out[i] = ema;
      }
    } else {
      ema = alpha * v + (1 - alpha) * ema;
      out[i] = ema;
    }
  }
  return out;
}

function tvRma(values, length) {
  const out = new Array(values.length).fill(NaN);
  let rma = NaN;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isNaN(v)) continue;
    if (Number.isNaN(rma)) {
      seedSum += v;
      seedCount++;
      if (seedCount === length) {
        rma = seedSum / length;
        out[i] = rma;
      }
    } else {
      rma = (rma * (length - 1) + v) / length;
      out[i] = rma;
    }
  }
  return out;
}

function tvRsi(closes, length = 14) {
  const gains = new Array(closes.length).fill(NaN);
  const losses = new Array(closes.length).fill(NaN);
  for (let i = 1; i < closes.length; i++) {
    const chg = closes[i] - closes[i - 1];
    gains[i] = chg > 0 ? chg : 0;
    losses[i] = chg < 0 ? -chg : 0;
  }
  const avgGain = tvRma(gains, length);
  const avgLoss = tvRma(losses, length);
  return closes.map((_, i) => {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (Number.isNaN(g) || Number.isNaN(l)) return NaN;
    if (l === 0) return 100;
    if (g === 0) return 0;
    return 100 - 100 / (1 + g / l);
  });
}

function tvMacd(closes, fastLength = 12, slowLength = 26, signalLength = 9) {
  const fast = tvEma(closes, fastLength);
  const slow = tvEma(closes, slowLength);
  const macdLine = closes.map((_, i) =>
    Number.isNaN(fast[i]) || Number.isNaN(slow[i]) ? NaN : fast[i] - slow[i]
  );
  const signalLine = tvEma(macdLine, signalLength);
  const histogram = closes.map((_, i) =>
    Number.isNaN(macdLine[i]) || Number.isNaN(signalLine[i])
      ? NaN
      : macdLine[i] - signalLine[i]
  );
  return { histogram, macdLine, signalLine };
}

function tvBollingerBands(closes, length = 20, mult = 2) {
  const basis = tvSma(closes, length);
  const upper = new Array(closes.length).fill(NaN);
  const lower = new Array(closes.length).fill(NaN);
  for (let i = length - 1; i < closes.length; i++) {
    const mean = basis[i];
    let sqSum = 0;
    for (let j = i - length + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      sqSum += diff * diff;
    }
    const stdev = Math.sqrt(sqSum / length);
    upper[i] = mean + mult * stdev;
    lower[i] = mean - mult * stdev;
  }
  return { basis, upper, lower };
}

function tvAtr(bars, length = 14) {
  const tr = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prevClose = bars[i - 1].close;
    return Math.max(
      b.high - b.low,
      Math.abs(b.high - prevClose),
      Math.abs(b.low - prevClose)
    );
  });
  return tvRma(tr, length);
}

function compareSeries(label, actualPoints, expectedValues, tolerance = 1e-4) {
  assert.equal(
    actualPoints.length,
    expectedValues.length,
    `${label}: length mismatch (${actualPoints.length} vs ${expectedValues.length})`
  );
  let maxAbsErr = 0;
  let nanMismatches = 0;
  let comparedCount = 0;

  for (let i = 0; i < expectedValues.length; i++) {
    const actual = actualPoints[i].value;
    const expected = expectedValues[i];
    const actualIsNaN = Number.isNaN(actual);
    const expectedIsNaN = Number.isNaN(expected);
    if (actualIsNaN !== expectedIsNaN) {
      nanMismatches++;
      continue;
    }
    if (!expectedIsNaN) {
      comparedCount++;
      const err = Math.abs(actual - expected);
      if (err > maxAbsErr) maxAbsErr = err;
    }
  }

  console.log(
    `[TV-REG] ${label}: compared=${comparedCount}, nanMismatches=${nanMismatches}, maxAbsErr=${maxAbsErr.toExponential(4)}`
  );

  assert.equal(nanMismatches, 0, `${label}: expected 0 NaN mismatches, got ${nanMismatches}`);
  assert.ok(comparedCount > 0, `${label}: expected > 0 non-NaN bars compared`);
  assert.ok(
    maxAbsErr <= tolerance,
    `${label}: maxAbsErr ${maxAbsErr} exceeds tolerance ${tolerance}`
  );

  return { maxAbsErr, nanMismatches, comparedCount };
}

const BARS = generateDeterministicBars(120);
const CLOSES = BARS.map((b) => b.close);
const TOL = 1e-4;

test('lwc-indicators match closed-form TradingView formulas on 120 deterministic bars', async () => {
  const [rsiMod, macdMod, bbMod, emaMod, atrMod] = await Promise.all([
    loadIndicator('rsi'),
    loadIndicator('macd'),
    loadIndicator('bb'),
    loadIndicator('ema'),
    loadIndicator('atr'),
  ]);

  assert.ok(rsiMod && macdMod && bbMod && emaMod && atrMod, 'All 5 indicators should load');

  const emaRes = emaMod.calculate(BARS);
  compareSeries('ema(9).plot0', emaRes.plots.plot0, tvEma(CLOSES, 9), TOL);

  const rsiRes = rsiMod.calculate(BARS);
  compareSeries('rsi(14).plot0', rsiRes.plots.plot0, tvRsi(CLOSES, 14), TOL);

  const macdRes = macdMod.calculate(BARS);
  const macdRef = tvMacd(CLOSES, 12, 26, 9);
  compareSeries('macd(12,26,9).histogram(plot0)', macdRes.plots.plot0, macdRef.histogram, TOL);
  compareSeries('macd(12,26,9).macd(plot1)', macdRes.plots.plot1, macdRef.macdLine, TOL);
  compareSeries('macd(12,26,9).signal(plot2)', macdRes.plots.plot2, macdRef.signalLine, TOL);

  const bbRes = bbMod.calculate(BARS);
  const bbRef = tvBollingerBands(CLOSES, 20, 2);
  compareSeries('bb(20,2).basis(plot0)', bbRes.plots.plot0, bbRef.basis, TOL);
  compareSeries('bb(20,2).upper(plot1)', bbRes.plots.plot1, bbRef.upper, TOL);
  compareSeries('bb(20,2).lower(plot2)', bbRes.plots.plot2, bbRef.lower, TOL);

  const atrRes = atrMod.calculate(BARS);
  compareSeries('atr(14).plot0', atrRes.plots.plot0, tvAtr(BARS, 14), TOL);
});
