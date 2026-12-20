import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOKMAP_STOPS,
  buildBookmapPalette,
  computeVisibleScale,
  normalizeVolumeToStep,
} from '../src/heatmap-colormap.js';

function parseRgba(str) {
  const m = /^rgba\((\d+),(\d+),(\d+),([0-9.]+)\)$/.exec(str);
  assert.ok(m, `Expected rgba() string, got: ${str}`);
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: Number(m[4]),
  };
}

test('buildBookmapPalette returns 256-entry CSS rgba() LUT and Uint32Array ABGR LUT', () => {
  const { css, abgr } = buildBookmapPalette();

  assert.equal(css.length, 256);
  assert.ok(abgr instanceof Uint32Array);
  assert.equal(abgr.length, 256);

  // Step 0: dark navy #070d26 with minAlpha 0.35 (never transparent)
  const c0 = parseRgba(css[0]);
  assert.deepEqual([c0.r, c0.g, c0.b], [7, 13, 38]);
  assert.equal(c0.a, 0.35);

  // Step 255: extreme white #ffffff with maxAlpha 0.92
  const c255 = parseRgba(css[255]);
  assert.deepEqual([c255.r, c255.g, c255.b], [255, 255, 255]);
  assert.equal(c255.a, 0.92);

  // Every step >= 1 has non-transparent alpha >= minAlpha and monotonic alpha
  let prevAlpha = c0.a;
  for (let i = 0; i < 256; i++) {
    const { r, g, b, a } = parseRgba(css[i]);
    assert.ok(a >= 0.35 && a <= 0.92, `step ${i} alpha ${a} out of [0.35, 0.92]`);
    assert.ok(a >= prevAlpha - 1e-6, `alpha decreased at step ${i}: ${prevAlpha} -> ${a}`);
    prevAlpha = a;

    // Verify 0xAABBGGRR packing matches CSS RGB & alpha byte
    const packed = abgr[i];
    assert.equal(packed & 0xff, r);
    assert.equal((packed >>> 8) & 0xff, g);
    assert.equal((packed >>> 16) & 0xff, b);
    const aByte = (packed >>> 24) & 0xff;
    assert.ok(Math.abs(aByte - Math.round(a * 255)) <= 1);
  }
});

test('buildBookmapPalette color ramp progresses from navy -> blue -> cyan -> yellow -> orange -> red -> white', () => {
  // Use gamma=1, gain=1 so step/255 maps directly to stop positions
  const { css } = buildBookmapPalette({ gamma: 1.0, gain: 1.0 });

  const at = (pos) => parseRgba(css[Math.round(pos * 255)]);

  // Navy -> Blue: blue channel rises strongly
  const blue = at(0.18);
  assert.ok(blue.b > blue.r && blue.b > 140);

  // Cyan: green and blue high, red low
  const cyan = at(0.38);
  assert.ok(cyan.g > 170 && cyan.b > 180 && cyan.r < 30);

  // Yellow: red and green high, blue low
  const yellow = at(0.58);
  assert.ok(yellow.r > 220 && yellow.g > 200 && yellow.b < 80);

  // Orange: red high, green medium, blue low
  const orange = at(0.76);
  assert.ok(orange.r > 230 && orange.g > 90 && orange.g < 160 && orange.b < 50);

  // Red: red high, green/blue low
  const red = at(0.9);
  assert.ok(red.r > 210 && red.g < 60 && red.b < 70);

  // White: all channels 255
  const white = at(1.0);
  assert.deepEqual([white.r, white.g, white.b], [255, 255, 255]);
  assert.equal(BOOKMAP_STOPS.length, 7);
});

test('buildBookmapPalette respects custom minAlpha, maxAlpha, gamma, gain and guards invalid inputs', () => {
  const custom = buildBookmapPalette({
    gamma: 0.7,
    gain: 1.5,
    minAlpha: 0.45,
    maxAlpha: 0.85,
  });
  assert.equal(parseRgba(custom.css[0]).a, 0.45);
  assert.equal(parseRgba(custom.css[255]).a, 0.85);
  // With gain 1.5, step 200 already saturates to white
  const c200 = parseRgba(custom.css[200]);
  assert.deepEqual([c200.r, c200.g, c200.b], [255, 255, 255]);

  // Invalid options fall back cleanly without NaN
  const fallback = buildBookmapPalette({ gamma: -1, gain: NaN, minAlpha: 0.9, maxAlpha: 0.2 });
  assert.equal(parseRgba(fallback.css[0]).a, 0.9);
  assert.equal(parseRgba(fallback.css[255]).a, 0.9);
});

test('computeVisibleScale uses p98 of log1p(v) to resist extreme outlier spikes', () => {
  // 98 values in [10..100], plus 2 extreme spikes of 1,000,000
  const normal = Array.from({ length: 98 }, (_, i) => 10 + i);
  const columns = [
    { v: Float32Array.from([...normal, 1_000_000, 1_000_000]) },
  ];

  const logMax = computeVisibleScale(columns, { startIdx: 0, endIdx: 0, percentile: 0.98 });
  const spikeLog = Math.log1p(1_000_000);
  const normalTopLog = Math.log1p(107);

  // p98 should be near normalTopLog, far below spikeLog
  assert.ok(logMax < spikeLog * 0.5, `Expected logMax (${logMax}) << spikeLog (${spikeLog})`);
  assert.ok(logMax >= normalTopLog * 0.95 && logMax <= spikeLog);
});

test('computeVisibleScale slices visible [startIdx, endIdx] and supports EMA smoothing', () => {
  const columns = [
    { v: new Float32Array([10, 20, 30]) },
    { v: new Float32Array([100, 200, 300]) },
    { v: new Float32Array([50000, 60000]) },
  ];

  const scale0 = computeVisibleScale(columns, { startIdx: 0, endIdx: 0, percentile: 1.0 });
  assert.ok(Math.abs(scale0 - Math.log1p(30)) < 1e-9);

  const scale1 = computeVisibleScale(columns, { startIdx: 1, endIdx: 1, percentile: 1.0 });
  assert.ok(Math.abs(scale1 - Math.log1p(300)) < 1e-9);

  // Smoothing with prevLogMax
  const smoothed = computeVisibleScale(columns, {
    startIdx: 1,
    endIdx: 1,
    percentile: 1.0,
    prevLogMax: scale0,
    smoothing: 0.25,
  });
  const expected = scale0 + (scale1 - scale0) * 0.25;
  assert.ok(Math.abs(smoothed - expected) < 1e-9);
});

test('computeVisibleScale handles empty or non-positive inputs safely', () => {
  assert.equal(computeVisibleScale([]), 0);
  assert.equal(computeVisibleScale([{ v: new Float32Array([0, -5, NaN]) }]), 0);
  assert.equal(computeVisibleScale([{ v: [10, 20] }], { startIdx: 5, endIdx: 2 }), 0);
});

test('normalizeVolumeToStep returns integer in 0..255 with log/gain/gamma scaling', () => {
  const logMax = Math.log1p(1000);

  assert.equal(normalizeVolumeToStep(0, logMax), 0);
  assert.equal(normalizeVolumeToStep(-10, logMax), 0);
  assert.equal(normalizeVolumeToStep(NaN, logMax), 0);
  assert.equal(normalizeVolumeToStep(100, 0), 0);

  const sLow = normalizeVolumeToStep(10, logMax);
  const sMid = normalizeVolumeToStep(100, logMax);
  const sHigh = normalizeVolumeToStep(1000, logMax);

  assert.ok(Number.isInteger(sLow) && sLow > 0 && sLow < sMid);
  assert.ok(Number.isInteger(sMid) && sMid < sHigh);
  assert.equal(sHigh, 255);

  // Clamped at 255 for volumes above logMax
  assert.equal(normalizeVolumeToStep(100_000, logMax), 255);

  // Higher gain increases step
  const sBoosted = normalizeVolumeToStep(100, logMax, { gain: 1.4 });
  assert.ok(sBoosted > sMid);

  // Lower gamma (< 1) lifts lower-volume steps compared to gamma = 1
  const sGammaLift = normalizeVolumeToStep(10, logMax, { gamma: 0.65 });
  const sLinear = normalizeVolumeToStep(10, logMax, { gamma: 1.0 });
  assert.ok(sGammaLift > sLinear);
});
