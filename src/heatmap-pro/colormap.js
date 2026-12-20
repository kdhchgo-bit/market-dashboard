/**
 * Commercial-grade Bookmap-style heatmap colormaps & LUT builders.
 * Generates both 256x1 RGBA8 Uint8Array (WebGL2 texture) and
 * little-endian 0xAABBGGRR Uint32Array (Canvas2D ImageData fallback).
 */

export const PALETTE_STOPS = Object.freeze({
  bookmap: Object.freeze([
    [0.0, 9, 19, 26],      // #09131a deep Bookmap obsidian-teal canvas
    [0.18, 12, 34, 52],    // #0c2234 calm dark slate-navy (light resting orders)
    [0.36, 14, 72, 112],   // #0e4870 deep marine blue
    [0.54, 18, 136, 178],  // #1288b2 crisp cyan liquidity band
    [0.68, 46, 188, 206],  // #2ebcce bright cyan-teal accumulation
    [0.78, 240, 204, 46],  // #f0cc2e warm gold/yellow heavy wall
    [0.88, 255, 118, 20],  // #ff7614 intense orange major wall
    [0.95, 232, 26, 40],   // #e81a28 crimson extreme wall
    [1.0, 255, 250, 224],  // #fffae0 white-hot peak wall
  ]),
  classic: Object.freeze([
    [0.0, 7, 13, 38],
    [0.20, 18, 64, 168],
    [0.42, 0, 196, 212],
    [0.62, 245, 224, 51],
    [0.78, 255, 122, 24],
    [0.92, 230, 25, 46],
    [1.0, 255, 255, 255],
  ]),
  inferno: Object.freeze([
    [0.0, 4, 4, 12],
    [0.20, 42, 14, 86],
    [0.40, 122, 28, 108],
    [0.58, 196, 52, 62],
    [0.76, 242, 116, 24],
    [0.90, 252, 194, 46],
    [1.0, 255, 248, 196],
  ]),
  mono: Object.freeze([
    [0.0, 8, 18, 32],
    [0.25, 18, 58, 112],
    [0.55, 34, 138, 206],
    [0.82, 118, 214, 250],
    [1.0, 255, 255, 255],
  ]),
  gray: Object.freeze([
    [0.0, 14, 16, 20],
    [0.35, 76, 82, 92],
    [0.70, 168, 174, 184],
    [1.0, 255, 255, 255],
  ]),
});

export const PALETTE_IDS = Object.freeze(Object.keys(PALETTE_STOPS));

export const PALETTE_LABELS = Object.freeze({
  bookmap: 'Bookmap',
  classic: '클래식 열화상',
  inferno: 'Inferno',
  mono: '모노 블루',
  gray: '그레이스케일',
});

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function sampleStops(t, stops = PALETTE_STOPS.bookmap) {
  const x = clamp01(t);
  let k = 0;
  while (k < stops.length - 2 && x > stops[k + 1][0]) k += 1;
  const [x0, r0, g0, b0] = stops[k];
  const [x1, r1, g1, b1] = stops[k + 1];
  const f = x1 > x0 ? clamp01((x - x0) / (x1 - x0)) : 0;
  return [
    Math.round(r0 + (r1 - r0) * f),
    Math.round(g0 + (g1 - g0) * f),
    Math.round(b0 + (b1 - b0) * f),
  ];
}

/**
 * Builds a 256-entry LUT in both RGBA8 (for WebGL2 256x1 texture) and
 * little-endian ABGR Uint32Array (for Canvas2D ImageData fast blit).
 */
export function buildHeatmapLut(paletteId = 'bookmap', {
  gamma = 1.08,
  lowCutoffPct = 0,
  highCutoffPct = 100,
} = {}) {
  const stops = PALETTE_STOPS[paletteId] || PALETTE_STOPS.bookmap;
  const safeGamma = Number.isFinite(gamma) && gamma > 0 ? gamma : 1.08;
  const lo = Math.max(0, Math.min(99, Number.isFinite(lowCutoffPct) ? lowCutoffPct : 0)) / 100;
  const hi = Math.max(lo + 0.01, Math.min(100, Number.isFinite(highCutoffPct) ? highCutoffPct : 100)) / 100;

  const rgba = new Uint8Array(256 * 4);
  const abgr = new Uint32Array(256);
  const bg = stops[0];

  for (let i = 0; i < 256; i++) {
    const raw = i / 255;
    let r, g, b;
    if (i === 0 || raw < lo) {
      r = bg[1];
      g = bg[2];
      b = bg[3];
    } else {
      const scaled = clamp01((raw - lo) / (hi - lo));
      const curved = Math.pow(scaled, safeGamma);
      [r, g, b] = sampleStops(curved, stops);
    }
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
    abgr[i] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }

  return {
    paletteId: PALETTE_STOPS[paletteId] ? paletteId : 'bookmap',
    backgroundRgb: [bg[1], bg[2], bg[3]],
    backgroundCss: `rgb(${bg[1]}, ${bg[2]}, ${bg[3]})`,
    gamma: safeGamma,
    lowCutoffPct: Math.round(lo * 100),
    highCutoffPct: Math.round(hi * 100),
    rgba,
    abgr,
  };
}

export function buildLegendGradient(paletteId = 'bookmap') {
  const stops = PALETTE_STOPS[paletteId] || PALETTE_STOPS.bookmap;
  const parts = stops.map(([pos, r, g, b]) => `rgb(${r},${g},${b}) ${Math.round(pos * 100)}%`);
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}
