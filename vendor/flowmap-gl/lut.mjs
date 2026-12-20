/**
 * Heatmap colormaps.
 *
 * Seven ramps live side by side in one 256×7 RGBA8 atlas texture so the fragment
 * shader can select a ramp with a single uniform and a single texture bind:
 *   - row 0 (RAMP_INFERNO): density ramp
 *   - row 1 (RAMP_SYNTH): single-hue amber ramp for SYNTHETIC equity depth
 *   - row 2 (RAMP_CLASSIC): legacy thermal ramp
 *   - row 3 (RAMP_FLOW): identity/default "aurora" ramp
 *   - row 4 (RAMP_IMBALANCE): divergent row for depth-channel imbalance mode
 *   - row 5 (RAMP_THEME): active theme's density ramp (defaults to Bookmap thermal spectrum)
 *   - row 6 (RAMP_THEME_SYNTH): active theme's synthetic-depth ramp
 */

// Inlined from client/src/proto/types.ts
export const MODE_SYNTH_PROFILE = 2;

// Inlined from client/src/theme/colormaps.ts
export const COLORMAP_CATALOG = [
  { id: 'theme', label: 'Theme', nameKey: 'palette.theme', hint: 'identity' },
  { id: 'bookmap', label: 'Bookmap', nameKey: 'palette.name.bookmap', hint: 'bookmap' },
  { id: 'flow', label: 'Flow', nameKey: 'palette.name.flow', hint: 'detail' },
  { id: 'inferno', label: 'Inferno', nameKey: null, hint: 'warm' },
  { id: 'classic', label: 'Classic', nameKey: 'palette.name.classic', hint: 'thermal' },
  { id: 'ice', label: 'Ice', nameKey: 'palette.name.ice', hint: 'cool' },
  { id: 'viridis', label: 'Viridis', nameKey: null, hint: 'green' },
  { id: 'cividis', label: 'Cividis', nameKey: null, hint: 'blueYellow' },
  { id: 'mono', label: 'Mono', nameKey: 'palette.name.mono', hint: 'mono' },
  { id: 'gray', label: 'Gray', nameKey: 'palette.name.gray', hint: 'gray' },
];

export function isColormap(value) {
  return COLORMAP_CATALOG.some(c => c.id === value);
}

export const LUT_SIZE = 256;

/** Atlas rows — the `u_ramp` uniform in the fragment shader indexes these. */
export const RAMP_INFERNO = 0;
export const RAMP_SYNTH = 1;
export const RAMP_CLASSIC = 2;
export const RAMP_FLOW = 3;
export const RAMP_IMBALANCE = 4;
export const RAMP_THEME = 5;
export const RAMP_THEME_SYNTH = 6;

export const LUT_ROWS = 7;

export const DEFAULT_COLORMAP = 'theme';

export const SYNTH_HUE_SAFE_MAX = 150;

let themeStops = null;

/** Register the active theme's ramps (or null for the flow/synth identity). */
export function setThemeStops(stops) {
  themeStops = stops;
}

/**
 * Bookmap-aligned thermal stops:
 * dark navy (#070d26) -> blue (#1240a8) -> cyan (#00c4d4)
 * -> yellow (#f5e033) -> orange (#ff7a18) -> red (#e6192e) -> white (#ffffff).
 */
export const BOOKMAP_DENSITY_STOPS = [
  { t: 0.0, rgb: [7, 13, 38] },
  { t: 0.18, rgb: [18, 64, 168] },
  { t: 0.38, rgb: [0, 196, 212] },
  { t: 0.58, rgb: [245, 224, 51] },
  { t: 0.76, rgb: [255, 122, 24] },
  { t: 0.9, rgb: [230, 25, 46] },
  { t: 1.0, rgb: [255, 255, 255] },
];

export const MONO_DENSITY_STOPS = [
  { t: 0.0, rgb: [8, 18, 36] },
  { t: 0.25, rgb: [18, 58, 112] },
  { t: 0.55, rgb: [34, 128, 198] },
  { t: 0.82, rgb: [102, 204, 248] },
  { t: 1.0, rgb: [255, 255, 255] },
];

export const GRAY_DENSITY_STOPS = [
  { t: 0.0, rgb: [16, 16, 16] },
  { t: 0.35, rgb: [84, 84, 84] },
  { t: 0.7, rgb: [168, 168, 168] },
  { t: 1.0, rgb: [255, 255, 255] },
];

const INFERNO_STOPS = [
  { t: 0.0, rgb: [2, 2, 8] },
  { t: 0.12, rgb: [26, 12, 64] },
  { t: 0.28, rgb: [78, 18, 96] },
  { t: 0.44, rgb: [140, 26, 84] },
  { t: 0.58, rgb: [196, 44, 48] },
  { t: 0.72, rgb: [234, 96, 20] },
  { t: 0.86, rgb: [250, 176, 44] },
  { t: 1.0, rgb: [255, 216, 40] },
];

const CLASSIC_STOPS = [
  { t: 0.0, rgb: [2, 4, 12] },
  { t: 0.15, rgb: [10, 22, 92] },
  { t: 0.4, rgb: [0, 130, 200] },
  { t: 0.62, rgb: [24, 208, 224] },
  { t: 0.8, rgb: [232, 232, 44] },
  { t: 1.0, rgb: [255, 228, 32] },
];

const SYNTH_STOPS = [
  { t: 0.0, rgb: [6, 3, 0] },
  { t: 0.25, rgb: [80, 30, 0] },
  { t: 0.55, rgb: [180, 90, 0] },
  { t: 0.8, rgb: [240, 170, 30] },
  { t: 1.0, rgb: [255, 240, 200] },
];

const FLOW_STOPS = [
  { t: 0.0, rgb: [5, 8, 14] },
  { t: 0.16, rgb: [10, 22, 60] },
  { t: 0.34, rgb: [20, 48, 120] },
  { t: 0.5, rgb: [60, 48, 150] },
  { t: 0.55, rgb: [160, 60, 150] },
  { t: 0.59, rgb: [232, 112, 58] },
  { t: 0.8, rgb: [250, 170, 40] },
  { t: 1.0, rgb: [255, 225, 90] },
];

const IMBALANCE_STOPS = [
  { t: 0.0, rgb: [148, 202, 255] },
  { t: 0.18, rgb: [62, 128, 196] },
  { t: 0.38, rgb: [24, 52, 92] },
  { t: 0.5, rgb: [11, 15, 22] },
  { t: 0.62, rgb: [92, 62, 26] },
  { t: 0.82, rgb: [204, 128, 46] },
  { t: 1.0, rgb: [255, 206, 110] },
];

const RAMP_STOPS = {
  [RAMP_INFERNO]: INFERNO_STOPS,
  [RAMP_SYNTH]: SYNTH_STOPS,
  [RAMP_CLASSIC]: CLASSIC_STOPS,
  [RAMP_FLOW]: FLOW_STOPS,
  [RAMP_IMBALANCE]: IMBALANCE_STOPS,
};

function stopsForRow(row) {
  if (row === RAMP_IMBALANCE && themeStops?.imbalance) return themeStops.imbalance;
  if (row === RAMP_THEME) return themeStops?.density ?? BOOKMAP_DENSITY_STOPS;
  if (row === RAMP_THEME_SYNTH) return themeStops?.synth ?? SYNTH_STOPS;
  return RAMP_STOPS[row] ?? RAMP_STOPS[RAMP_INFERNO];
}

export function clearColorForRamp(row = RAMP_FLOW) {
  const stops = stopsForRow(row);
  const [r, g, b] = stops[0].rgb;
  return [r / 255, g / 255, b / 255, 1];
}

export function rampForColormap(colormap) {
  if (colormap === 'bookmap' || colormap === 'mono' || colormap === 'gray') return RAMP_THEME;
  if (colormap === 'classic') return RAMP_CLASSIC;
  if (colormap === 'theme' || colormap === 'flow') return RAMP_FLOW;
  return RAMP_INFERNO;
}

export function rampForMode(
  mode,
  depth,
  colormap = DEFAULT_COLORMAP,
  themed = null,
) {
  const synthetic = depth === 'SYNTH' || depth === 'SYNTH_PROFILE';
  if (synthetic || mode === MODE_SYNTH_PROFILE) return themed?.synth ?? RAMP_SYNTH;
  if (themed) return themed.density;
  if (colormap === 'theme') return RAMP_FLOW;
  return rampForColormap(colormap);
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function sampleRamp(stops, t) {
  const tc = clamp01(t);
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (tc <= first.t) return first.rgb;
  if (tc >= last.t) return last.rgb;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (tc >= a.t && tc <= b.t) {
      const f = (tc - a.t) / (b.t - a.t);
      return [
        a.rgb[0] + (b.rgb[0] - a.rgb[0]) * f,
        a.rgb[1] + (b.rgb[1] - a.rgb[1]) * f,
        a.rgb[2] + (b.rgb[2] - a.rgb[2]) * f,
      ];
    }
  }
  return last.rgb;
}

/** Rasterize a stop list into a 256×1 RGBA8 ramp (alpha = 255). */
export function buildRamp(stops) {
  const out = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) {
    const [r, g, b] = sampleRamp(stops, i / (LUT_SIZE - 1));
    out[i * 4 + 0] = Math.round(r);
    out[i * 4 + 1] = Math.round(g);
    out[i * 4 + 2] = Math.round(b);
    out[i * 4 + 3] = 255;
  }
  return out;
}

export function buildBookmapLUT() {
  return buildRamp(BOOKMAP_DENSITY_STOPS);
}

export function buildInfernoLUT() {
  return buildRamp(INFERNO_STOPS);
}

export function buildClassicLUT() {
  return buildRamp(CLASSIC_STOPS);
}

export function buildSynthLUT() {
  return buildRamp(SYNTH_STOPS);
}

export function buildFlowLUT() {
  return buildRamp(FLOW_STOPS);
}

export function buildImbalanceLUT() {
  return buildRamp(IMBALANCE_STOPS);
}

export function rampCssGradient(row) {
  return gradientOfStops(stopsForRow(row));
}

export function rampCssGradientReversed(row) {
  const stops = stopsForRow(row);
  return gradientOfStops([...stops].reverse().map(s => ({ ...s, t: 1 - s.t })));
}

function gradientOfStops(stops) {
  const parts = stops.map((s) => {
    const [r, g, b] = s.rgb.map((v) => Math.round(v));
    return `rgb(${r}, ${g}, ${b}) ${(s.t * 100).toFixed(1)}%`;
  });
  return parts.join(', ');
}

export function buildLUTAtlas(theme = themeStops) {
  const atlas = new Uint8Array(LUT_SIZE * LUT_ROWS * 4);
  atlas.set(buildInfernoLUT(), RAMP_INFERNO * LUT_SIZE * 4);
  atlas.set(buildSynthLUT(), RAMP_SYNTH * LUT_SIZE * 4);
  atlas.set(buildClassicLUT(), RAMP_CLASSIC * LUT_SIZE * 4);
  atlas.set(buildFlowLUT(), RAMP_FLOW * LUT_SIZE * 4);
  atlas.set(theme?.imbalance ? buildRamp(theme.imbalance) : buildImbalanceLUT(), RAMP_IMBALANCE * LUT_SIZE * 4);
  atlas.set(buildRamp(theme?.density ?? BOOKMAP_DENSITY_STOPS), RAMP_THEME * LUT_SIZE * 4);
  atlas.set(buildRamp(theme?.synth ?? SYNTH_STOPS), RAMP_THEME_SYNTH * LUT_SIZE * 4);
  return atlas;
}

export function uploadLUTAtlas(gl, tex, atlas = buildLUTAtlas()) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    LUT_SIZE,
    LUT_ROWS,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    atlas,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);
}

/** Upload the LUT atlas as a 256×LUT_ROWS RGBA8 NEAREST-filtered texture. */
export function createLUTTexture(gl, atlas = buildLUTAtlas()) {
  const tex = gl.createTexture();
  if (!tex) throw new Error('flowmap/lut: gl.createTexture returned null');
  uploadLUTAtlas(gl, tex, atlas);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return tex;
}
