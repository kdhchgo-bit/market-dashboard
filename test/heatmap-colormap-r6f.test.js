import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HEATMAP_PALETTES,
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

test('HEATMAP_PALETTES defines bookmap, mono, and gray palettes', () => {
  assert.ok(HEATMAP_PALETTES && typeof HEATMAP_PALETTES === 'object');
  assert.ok(HEATMAP_PALETTES.bookmap, 'bookmap palette must be defined');
  assert.ok(HEATMAP_PALETTES.mono, 'mono palette must be defined');
  assert.ok(HEATMAP_PALETTES.gray, 'gray palette must be defined');

  const bookmap = buildBookmapPalette({ palette: 'bookmap', gamma: 1.0, gain: 1.0 });
  const mono = buildBookmapPalette({ palette: 'mono', gamma: 1.0, gain: 1.0 });
  const gray = buildBookmapPalette({ palette: 'gray', gamma: 1.0, gain: 1.0 });

  assert.equal(bookmap.css.length, 256);
  assert.equal(mono.css.length, 256);
  assert.equal(gray.css.length, 256);

  // Bookmap mid-range includes cyan/yellow/orange hues, distinct from mono and gray
  assert.notDeepEqual(mono.css, bookmap.css);
  assert.notDeepEqual(gray.css, bookmap.css);

  // Gray palette has equal RGB channels across all steps
  for (let i = 0; i < 256; i++) {
    const { r, g, b } = parseRgba(gray.css[i]);
    assert.equal(r, g, `gray step ${i} r (${r}) must equal g (${g})`);
    assert.equal(g, b, `gray step ${i} g (${g}) must equal b (${b})`);
  }
});

test('buildBookmapPalette lowCutoffPct sets alpha === 0 for steps below cutoff', () => {
  const lowCutoffPct = 20;
  const { css, abgr } = buildBookmapPalette({
    gamma: 1.0,
    gain: 1.0,
    lowCutoffPct,
  });

  // Steps strictly below 20% (i / 255 < 0.20, e.g., i = 0..50) have alpha === 0
  for (let i = 0; i <= 50; i++) {
    const { a } = parseRgba(css[i]);
    assert.equal(a, 0, `step ${i} below lowCutoffPct=${lowCutoffPct} must have alpha === 0`);
    assert.equal((abgr[i] >>> 24) & 0xff, 0, `abgr[${i}] alpha byte must be 0`);
  }

  // Steps well above 20% remain visible with alpha > 0
  for (let i = 60; i < 256; i++) {
    const { a } = parseRgba(css[i]);
    assert.ok(a > 0, `step ${i} above lowCutoffPct=${lowCutoffPct} must have alpha > 0`);
    assert.ok(((abgr[i] >>> 24) & 0xff) > 0, `abgr[${i}] alpha byte must be > 0`);
  }
});

test('buildBookmapPalette highCutoffPct saturates steps at or above cutoff to top color/alpha', () => {
  const highCutoffPct = 80;
  const { css } = buildBookmapPalette({
    gamma: 1.0,
    gain: 1.0,
    highCutoffPct,
    maxAlpha: 0.92,
  });

  const c255 = parseRgba(css[255]);
  assert.equal(c255.a, 0.92);

  // Steps at/above 80% (e.g., i >= 210) saturate to the top color & maxAlpha
  for (let i = 210; i < 256; i++) {
    const ci = parseRgba(css[i]);
    assert.deepEqual([ci.r, ci.g, ci.b], [c255.r, c255.g, c255.b]);
    assert.equal(ci.a, c255.a);
  }
});

test('computeVisibleScale and normalizeVolumeToStep support logScale: false (linear)', () => {
  const columns = [{ v: [25, 50, 75, 100] }];

  const linearMax = computeVisibleScale(columns, {
    percentile: 1.0,
    logScale: false,
  });
  const logMax = computeVisibleScale(columns, {
    percentile: 1.0,
    logScale: true,
  });

  assert.equal(linearMax, 100);
  assert.ok(Math.abs(logMax - Math.log1p(100)) < 1e-6);

  const linearHalf = normalizeVolumeToStep(50, linearMax, {
    gain: 1.0,
    gamma: 1.0,
    logScale: false,
  });
  const logHalf = normalizeVolumeToStep(50, logMax, {
    gain: 1.0,
    gamma: 1.0,
    logScale: true,
  });

  assert.equal(linearHalf, Math.round(0.5 * 255)); // 128
  assert.ok(logHalf > linearHalf, `log-scale step (${logHalf}) should exceed linear step (${linearHalf})`);
  assert.equal(normalizeVolumeToStep(100, linearMax, { gain: 1.0, gamma: 1.0, logScale: false }), 255);
  assert.equal(normalizeVolumeToStep(0, linearMax, { gain: 1.0, gamma: 1.0, logScale: false }), 0);
});
