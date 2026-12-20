/**
 * Dual-backend heatmap raster renderer:
 * 1) WebGL2HeatmapBackend: GPU-accelerated `#version 300 es` fragment shader
 *    with RG32F liquidity texture + 256x1 RGBA8 LUT texture, peak-preserving
 *    soft band continuity, wall-emphasis contrast boost, and automatic
 *    webglcontextlost / webglcontextrestored handling.
 * 2) Canvas2DHeatmapBackend: fast Uint32Array ImageData software fallback
 *    with reusable ImageData buffer (zero per-frame GC allocation) and full
 *    visual parity (smooth bands, wall emphasis, opacity, mode) with WebGL2.
 */

import { buildHeatmapLut } from './colormap.js';
import { normalizeLiquidity } from './normalizer.js';

const VERT_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_SRC = `#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_grid;
uniform sampler2D u_lut;
uniform vec2 u_range;      // minVal, maxVal
uniform vec3 u_bg;         // rgb in 0..1
uniform float u_logScale;  // 1.0 = log1p, 0.0 = linear
uniform float u_mode;      // 0.0 = thermal size LUT, 1.0 = dual bid/ask hues
uniform float u_opacity;
uniform float u_wallNorm;  // normalized wall threshold (0.5..0.95)
uniform float u_smooth;    // 1.0 = peak-preserving soft Bookmap bands, 0.0 = raw

float normValue(float total, float lo, float hi) {
  if (total <= 0.0) return 0.0;
  if (u_logScale > 0.5) {
    return clamp((log(1.0 + total) - log(1.0 + lo)) / max(log(1.0 + hi) - log(1.0 + lo), 1e-6), 0.0, 1.0);
  }
  return clamp((total - lo) / max(hi - lo, 1e-6), 0.0, 1.0);
}

void main() {
  ivec2 texSize = textureSize(u_grid, 0);
  if (texSize.x <= 0 || texSize.y <= 0) {
    outColor = vec4(u_bg, 1.0);
    return;
  }
  ivec2 maxCoord = texSize - ivec2(1);
  ivec2 coord = clamp(ivec2(v_uv * vec2(texSize)), ivec2(0), maxCoord);
  vec2 cell = texelFetch(u_grid, coord, 0).rg;

  if (u_smooth > 0.5) {
    vec2 up = texelFetch(u_grid, clamp(coord + ivec2(0, 1), ivec2(0), maxCoord), 0).rg;
    vec2 dn = texelFetch(u_grid, clamp(coord + ivec2(0, -1), ivec2(0), maxCoord), 0).rg;
    vec2 lt = texelFetch(u_grid, clamp(coord + ivec2(-1, 0), ivec2(0), maxCoord), 0).rg;
    vec2 rt = texelFetch(u_grid, clamp(coord + ivec2(1, 0), ivec2(0), maxCoord), 0).rg;

    float cTot = cell.r + cell.g;
    float upTot = up.r + up.g;
    float dnTot = dn.r + dn.g;

    if (cTot <= 0.0) {
      // Never paint synthetic halo into empty price levels; bridge only 1px micro-gap when smoothBands is explicitly enabled.
      if (upTot > 0.0 && dnTot > 0.0) {
        cell = 0.45 * 0.5 * (up + dn);
      }
    } else {
      // Peak-preserving horizontal temporal continuity for silky Bookmap ribbons
      vec2 hBlend = (lt + cell * 2.0 + rt) * 0.25;
      cell = max(cell, mix(cell, hBlend, 0.28));
    }
  }

  float total = cell.r + cell.g;
  if (total <= 0.0) {
    outColor = vec4(u_bg, 1.0);
    return;
  }

  float lo = max(0.0, u_range.x);
  float hi = max(lo + 1e-6, u_range.y);
  float norm = normValue(total, lo, hi);

  // Wall emphasis: lift major resting walls cleanly into gold/orange/crimson/white-hot
  if (norm > u_wallNorm) {
    float wallExcess = (norm - u_wallNorm) / max(1.0 - u_wallNorm, 0.05);
    norm = clamp(mix(u_wallNorm, 1.0, pow(wallExcess, 0.78)), 0.0, 1.0);
  }

  if (u_mode > 0.5) {
    bool isAsk = cell.g > cell.r;
    vec3 softC = isAsk ? vec3(0.45, 0.14, 0.10) : vec3(0.06, 0.34, 0.32);
    vec3 brightC = isAsk ? vec3(0.98, 0.38, 0.18) : vec3(0.12, 0.88, 0.68);
    vec3 c = mix(softC, brightC, pow(norm, 0.8));
    float blend = smoothstep(0.0, 0.12, norm) * u_opacity;
    outColor = vec4(mix(u_bg, c, blend), 1.0);
    return;
  }

  vec3 lutColor = texture(u_lut, vec2(norm, 0.5)).rgb;
  float blend = smoothstep(0.0, 0.04, norm) * u_opacity;
  outColor = vec4(mix(u_bg, lutColor, blend), 1.0);
}`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'Shader compile error';
    gl.deleteShader(sh);
    throw new Error(log);
  }
  return sh;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'Program link error';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  return prog;
}

export class WebGL2HeatmapBackend {
  constructor(canvas, { onContextLost = null, onContextRestored = null } = {}) {
    this.kind = 'webgl2';
    this.canvas = canvas;
    this._onContextLostCb = typeof onContextLost === 'function' ? onContextLost : null;
    this._onContextRestoredCb = typeof onContextRestored === 'function' ? onContextRestored : null;
    this._contextLost = false;
    this._destroyed = false;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL2 context unavailable');
    }
    this.gl = gl;
    this._lut = buildHeatmapLut('bookmap');
    this._gridW = 0;
    this._gridH = 0;

    this._initResources();
    this._bindContextEvents();
  }

  _initResources() {
    const gl = this.gl;
    this.program = linkProgram(gl, VERT_SRC, FRAG_SRC);
    this.vao = gl.createVertexArray();

    this.gridTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.uGrid = gl.getUniformLocation(this.program, 'u_grid');
    this.uLut = gl.getUniformLocation(this.program, 'u_lut');
    this.uRange = gl.getUniformLocation(this.program, 'u_range');
    this.uBg = gl.getUniformLocation(this.program, 'u_bg');
    this.uLogScale = gl.getUniformLocation(this.program, 'u_logScale');
    this.uMode = gl.getUniformLocation(this.program, 'u_mode');
    this.uOpacity = gl.getUniformLocation(this.program, 'u_opacity');
    this.uWallNorm = gl.getUniformLocation(this.program, 'u_wallNorm');
    this.uSmooth = gl.getUniformLocation(this.program, 'u_smooth');

    this.setLut(this._lut);
  }

  _bindContextEvents() {
    if (!this.canvas || typeof this.canvas.addEventListener !== 'function') return;
    this._handleContextLost = e => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      this._contextLost = true;
      if (this._onContextLostCb) this._onContextLostCb(e);
    };
    this._handleContextRestored = e => {
      if (this._destroyed) return;
      this._contextLost = false;
      try {
        this._initResources();
      } catch {
        this._contextLost = true;
        if (this._onContextLostCb) this._onContextLostCb(e);
        return;
      }
      if (this._onContextRestoredCb) this._onContextRestoredCb(e);
    };
    this.canvas.addEventListener('webglcontextlost', this._handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this._handleContextRestored, false);
  }

  isContextLost() {
    if (this._contextLost || this._destroyed) return true;
    return typeof this.gl.isContextLost === 'function' ? this.gl.isContextLost() : false;
  }

  setLut(lut) {
    this._lut = lut;
    if (this.isContextLost()) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut.rgba);
  }

  uploadGrid(grid, w, h) {
    this._gridW = w;
    this._gridH = h;
    if (this.isContextLost()) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, w, h, 0, gl.RG, gl.FLOAT, grid);
  }

  resize(width, height) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  draw({
    minVal,
    maxVal,
    wallThreshold = NaN,
    logScale = true,
    mode = 'size',
    opacity = 1.0,
    smoothBands = false,
    viewport = null,
  }) {
    if (this.isContextLost()) return false;
    const gl = this.gl;
    const vx = viewport ? Math.floor(viewport.x) : 0;
    const vy = viewport ? Math.floor(viewport.y) : 0;
    const vw = viewport ? Math.floor(viewport.width) : this.canvas.width;
    const vh = viewport ? Math.floor(viewport.height) : this.canvas.height;

    const [bgR, bgG, bgB] = this._lut.backgroundRgb;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(bgR / 255, bgG / 255, bgB / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this._gridW <= 0 || this._gridH <= 0 || vw <= 0 || vh <= 0) return true;

    const rawWallNorm = Number.isFinite(wallThreshold) && wallThreshold > minVal
      ? normalizeLiquidity(wallThreshold, minVal, maxVal, logScale)
      : 0.74;
    const wallNorm = Math.max(0.55, Math.min(0.92, rawWallNorm));

    // WebGL viewport origin is bottom-left; flip y from CSS top-left
    const glY = this.canvas.height - vy - vh;
    gl.viewport(vx, glY, vw, vh);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.gridTex);
    gl.uniform1i(this.uGrid, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(this.uLut, 1);

    gl.uniform2f(this.uRange, minVal, maxVal);
    gl.uniform3f(this.uBg, bgR / 255, bgG / 255, bgB / 255);
    gl.uniform1f(this.uLogScale, logScale ? 1.0 : 0.0);
    gl.uniform1f(this.uMode, mode === 'sides' ? 1.0 : 0.0);
    gl.uniform1f(this.uOpacity, Math.max(0, Math.min(1, opacity)));
    if (this.uWallNorm !== null && this.uWallNorm !== undefined) {
      gl.uniform1f(this.uWallNorm, wallNorm);
    }
    if (this.uSmooth !== null && this.uSmooth !== undefined) {
      gl.uniform1f(this.uSmooth, smoothBands ? 1.0 : 0.0);
    }

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    return true;
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    if (this.canvas && typeof this.canvas.removeEventListener === 'function') {
      if (this._handleContextLost) {
        this.canvas.removeEventListener('webglcontextlost', this._handleContextLost, false);
      }
      if (this._handleContextRestored) {
        this.canvas.removeEventListener('webglcontextrestored', this._handleContextRestored, false);
      }
    }
    const gl = this.gl;
    if (gl && !(typeof gl.isContextLost === 'function' && gl.isContextLost())) {
      if (this.gridTex) gl.deleteTexture(this.gridTex);
      if (this.lutTex) gl.deleteTexture(this.lutTex);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.program) gl.deleteProgram(this.program);
    }
    this.gridTex = null;
    this.lutTex = null;
    this.vao = null;
    this.program = null;
    this._onContextLostCb = null;
    this._onContextRestoredCb = null;
  }
}

/**
 * Software Canvas2D ImageData fallback with identical interface & visual parity to WebGL2HeatmapBackend.
 */
export class Canvas2DHeatmapBackend {
  constructor(canvas) {
    this.kind = '2d';
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this._lut = buildHeatmapLut('bookmap');
    this._grid = null;
    this._gridW = 0;
    this._gridH = 0;
    this._offscreen = null;
    this._offCtx = null;
    this._imgData = null;
    this._imgDataPixels = null;
  }

  isContextLost() {
    return false;
  }

  setLut(lut) {
    this._lut = lut;
  }

  uploadGrid(grid, w, h) {
    this._grid = grid;
    this._gridW = w;
    this._gridH = h;
  }

  resize(width, height) {
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  draw({
    minVal,
    maxVal,
    wallThreshold = NaN,
    logScale = true,
    mode = 'size',
    opacity = 1.0,
    smoothBands = false,
    viewport = null,
  }) {
    const ctx = this.ctx;
    if (!ctx) return false;

    const vx = viewport ? Math.floor(viewport.x) : 0;
    const vy = viewport ? Math.floor(viewport.y) : 0;
    const vw = viewport ? Math.floor(viewport.width) : this.canvas.width;
    const vh = viewport ? Math.floor(viewport.height) : this.canvas.height;

    ctx.fillStyle = this._lut.backgroundCss;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    if (!this._grid || this._gridW <= 0 || this._gridH <= 0 || vw <= 0 || vh <= 0) return true;

    const w = this._gridW;
    const h = this._gridH;
    const abgr = this._lut.abgr;
    const bgPixel = abgr[0];
    const [bgR, bgG, bgB] = this._lut.backgroundRgb;
    const alpha = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 1.0));
    const rawWallNorm = Number.isFinite(wallThreshold) && wallThreshold > minVal
      ? normalizeLiquidity(wallThreshold, minVal, maxVal, logScale)
      : 0.74;
    const wallNorm = Math.max(0.55, Math.min(0.92, rawWallNorm));
    const wallRem = 1 - wallNorm;
    const wallInv = 1 / Math.max(wallRem, 0.05);
    const safeMin = Math.max(0, minVal);
    const safeMax = Math.max(safeMin, maxVal);
    const logMin = logScale ? Math.log1p(safeMin) : 0;
    const invSpan = logScale
      ? (1 / Math.max(1e-9, Math.log1p(safeMax) - logMin))
      : (1 / Math.max(1e-9, safeMax - safeMin));
    const isSides = mode === 'sides';
    const isOpaque = alpha >= 0.999;

    if (!this._imgData || this._imgData.width !== w || this._imgData.height !== h) {
      if (typeof ctx.createImageData === 'function') {
        this._imgData = ctx.createImageData(w, h);
      } else {
        this._imgData = { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      }
      this._imgDataPixels = new Uint32Array(this._imgData.data.buffer);
    }
    const imgData = this._imgData;
    const pixels = this._imgDataPixels;
    const grid = this._grid;

    for (let row = 0; row < h; row++) {
      // Flip Y: row 0 in grid is priceBottom -> bottom row (h - 1) in Canvas2D
      const dstY = h - 1 - row;
      const dstRowOff = dstY * w;
      const srcRowOff = row * w;
      const upRowOff = (row < h - 1 ? row + 1 : row) * w;
      const dnRowOff = (row > 0 ? row - 1 : row) * w;

      for (let x = 0; x < w; x++) {
        const gIdx = (srcRowOff + x) * 2;
        let bid = grid[gIdx];
        let ask = grid[gIdx + 1];
        let total = bid + ask;

        if (smoothBands) {
          if (total <= 0) {
            const uIdx = (upRowOff + x) * 2;
            const dIdx = (dnRowOff + x) * 2;
            if (grid[uIdx] + grid[uIdx + 1] > 0 && grid[dIdx] + grid[dIdx + 1] > 0) {
              bid = 0.225 * (grid[uIdx] + grid[dIdx]);
              ask = 0.225 * (grid[uIdx + 1] + grid[dIdx + 1]);
              total = bid + ask;
            }
          } else if (x > 0 && x < w - 1) {
            const lIdx = gIdx - 2;
            const rIdx = gIdx + 2;
            const hb = (grid[lIdx] + bid * 2 + grid[rIdx]) * 0.25;
            const ha = (grid[lIdx + 1] + ask * 2 + grid[rIdx + 1]) * 0.25;
            const nb = bid * 0.72 + hb * 0.28;
            const na = ask * 0.72 + ha * 0.28;
            if (nb > bid) bid = nb;
            if (na > ask) ask = na;
            total = bid + ask;
          }
        }

        if (!(total > 0)) {
          pixels[dstRowOff + x] = bgPixel;
          continue;
        }
        let norm = logScale
          ? (Math.log1p(total) - logMin) * invSpan
          : (total - safeMin) * invSpan;
        if (norm < 0) norm = 0;
        else if (norm > 1) norm = 1;
        if (norm > wallNorm) {
          const wallExcess = (norm - wallNorm) * wallInv;
          norm = wallNorm + wallRem * Math.pow(wallExcess, 0.78);
          if (norm > 1) norm = 1;
        }
        if (isSides) {
          const isAsk = ask > bid;
          const r0 = isAsk ? Math.round(115 + 135 * norm) : Math.round(15 + 16 * norm);
          const g0 = isAsk ? Math.round(36 + 62 * norm) : Math.round(86 + 138 * norm);
          const b0 = isAsk ? Math.round(25 + 22 * norm) : Math.round(82 + 92 * norm);
          const r = alpha >= 0.999 ? r0 : Math.round(bgR + (r0 - bgR) * alpha);
          const g = alpha >= 0.999 ? g0 : Math.round(bgG + (g0 - bgG) * alpha);
          const b = alpha >= 0.999 ? b0 : Math.round(bgB + (b0 - bgB) * alpha);
          pixels[dstRowOff + x] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
        } else {
          const lutIdx = Math.max(1, Math.min(255, Math.round(norm * 255)));
          if (isOpaque) {
            pixels[dstRowOff + x] = abgr[lutIdx];
          } else {
            const c = abgr[lutIdx];
            const r0 = c & 0xff;
            const g0 = (c >>> 8) & 0xff;
            const b0 = (c >>> 16) & 0xff;
            const r = Math.round(bgR + (r0 - bgR) * alpha);
            const g = Math.round(bgG + (g0 - bgG) * alpha);
            const b = Math.round(bgB + (b0 - bgB) * alpha);
            pixels[dstRowOff + x] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
          }
        }
      }
    }

    if (typeof document !== 'undefined' && typeof ctx.drawImage === 'function') {
      if (!this._offscreen) {
        this._offscreen = document.createElement('canvas');
        this._offCtx = this._offscreen.getContext('2d');
      }
      if (this._offscreen.width !== w || this._offscreen.height !== h) {
        this._offscreen.width = w;
        this._offscreen.height = h;
      }
      this._offCtx.putImageData(imgData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this._offscreen, 0, 0, w, h, vx, vy, vw, vh);
    } else if (typeof ctx.putImageData === 'function') {
      ctx.putImageData(imgData, vx, vy);
    }
    return true;
  }

  destroy() {
    this._grid = null;
    this._imgData = null;
    this._imgDataPixels = null;
    this._offscreen = null;
    this._offCtx = null;
  }
}

export function createHeatmapBackend(canvas, {
  preferWebGL2 = true,
  onContextLost = null,
  onContextRestored = null,
} = {}) {
  if (preferWebGL2 && canvas && typeof canvas.getContext === 'function') {
    try {
      return new WebGL2HeatmapBackend(canvas, { onContextLost, onContextRestored });
    } catch {
      // Fall back to Canvas2D cleanly
    }
  }
  return new Canvas2DHeatmapBackend(canvas);
}
