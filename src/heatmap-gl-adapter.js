/**
 * Thin WebGL2 adapter connecting LiquidityHeatmapPrimitive to ../vendor/flowmap-gl/index.mjs.
 * Falls back cleanly to Canvas2D (isAvailable() === false, render() === false) in Node/headless
 * or when WebGL2 / vendor flowmap-gl is unavailable.
 */

let flowmapGl = null;
try {
  flowmapGl = await import('../vendor/flowmap-gl/index.mjs');
} catch {
  flowmapGl = null;
}

const DEFAULT_MAX_ROWS = 4096;
const DEFAULT_RING_CAPACITY = 2048;

function clampNum(value, min, max, fallback) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function createGlCanvas(widthPx = 1, heightPx = 1) {
  const w = Math.max(1, Math.floor(widthPx));
  const h = Math.max(1, Math.floor(heightPx));
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(w, h);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  return null;
}

function probeWebGL2() {
  if (!flowmapGl || typeof flowmapGl.initGL !== 'function') {
    return { ok: false, canvas: null, gl: null, caps: null };
  }
  if (typeof WebGL2RenderingContext === 'undefined') {
    return { ok: false, canvas: null, gl: null, caps: null };
  }
  if (typeof document === 'undefined' && typeof OffscreenCanvas !== 'function') {
    return { ok: false, canvas: null, gl: null, caps: null };
  }
  try {
    const canvas = createGlCanvas(1, 1);
    if (!canvas || typeof canvas.getContext !== 'function') {
      return { ok: false, canvas: null, gl: null, caps: null };
    }
    const { gl, caps } = flowmapGl.initGL(canvas, {
      requireColorBufferFloat: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      return { ok: false, canvas: null, gl: null, caps: null };
    }
    return { ok: true, canvas, gl, caps };
  } catch {
    return { ok: false, canvas: null, gl: null, caps: null };
  }
}

function resolveThemeStops(palette) {
  if (!flowmapGl) return null;
  if (palette === 'mono' && flowmapGl.MONO_DENSITY_STOPS) {
    return { density: flowmapGl.MONO_DENSITY_STOPS };
  }
  if (palette === 'gray' && flowmapGl.GRAY_DENSITY_STOPS) {
    return { density: flowmapGl.GRAY_DENSITY_STOPS };
  }
  if (flowmapGl.BOOKMAP_DENSITY_STOPS) {
    return { density: flowmapGl.BOOKMAP_DENSITY_STOPS };
  }
  return null;
}

function resolveRampConstant(palette) {
  if (!flowmapGl) return 5;
  if (flowmapGl.RAMP_THEME !== undefined && resolveThemeStops(palette)) {
    return flowmapGl.RAMP_THEME;
  }
  if (palette === 'mono') {
    return flowmapGl.RAMP_CLASSIC ?? 2;
  }
  if (palette === 'gray') {
    return flowmapGl.RAMP_INFERNO ?? 0;
  }
  return flowmapGl.RAMP_FLOW ?? 3;
}

/**
 * Convert a scale bound (`logMax` or linear `max`) safely into physical volume units
 * without overflowing `Math.expm1` when `logScale === false`.
 */
export function resolveLinearScaleCeiling(scaleVal, logScale = true) {
  if (!Number.isFinite(scaleVal) || scaleVal <= 0) return 1;
  if (logScale === false) {
    return Math.max(1e-9, scaleVal);
  }
  // Clamp log exponent so Math.expm1 never returns Infinity
  const clampedLog = Math.min(700, scaleVal);
  const vol = Math.expm1(clampedLog);
  return Number.isFinite(vol) && vol > 0 ? vol : 1;
}

/**
 * Compute WebGL2 transfer parameters (`norm`, `floor`, `gamma`, `knee`) from
 * MarketDesk heatmap settings and dynamic quantile scale bounds.
 */
export function computeGlTransferParams({
  logMax = 0,
  logMin = 0,
  logScale = true,
  gain = 1.0,
  gamma = 0.8,
  lowCutoffPct = 0,
  highCutoffPct = 100,
} = {}) {
  const safeGain = clampNum(gain, 0.1, 5.0, 1.0);
  const safeGamma = clampNum(gamma, 0.2, 3.0, 0.8);
  const safeLowPct = clampNum(lowCutoffPct, 0, 99, 0);
  const safeHighPct = Math.max(safeLowPct + 1, clampNum(highCutoffPct, 1, 100, 100));

  const maxVol = resolveLinearScaleCeiling(logMax, logScale);
  const minVol = Number.isFinite(logMin) && logMin > 0
    ? resolveLinearScaleCeiling(logMin, logScale)
    : 0;

  // Apply highCutoffPct and gain directly to the white-point norm
  const highFactor = safeHighPct / 100;
  const norm = Math.max(1e-9, (maxVol * highFactor) / Math.max(0.05, safeGain));

  // Combine explicit user lowCutoffPct with the lower-quantile baseline
  const baselineFloor = minVol > 0 && norm > 0
    ? Math.min(0.4, (minVol * 0.5) / norm)
    : 0;
  const userFloor = safeLowPct / 100;
  const floor = Math.min(0.85, Math.max(userFloor, baselineFloor));

  // Calibrate two-segment transfer curve so typical levels sit cleanly in blue/cyan
  // and heavy liquidity walls break cleanly into yellow/orange/red/white.
  const knee = 0.42;
  const lowSpan = 0.84;
  // flowmap-gl shader runs linear-density pow(t/k, u_gamma) below knee;
  // keep display gamma perceptually lifted (< 1) so resting depth stays legible.
  const displayGamma = clampNum(safeGamma * 0.72, 0.25, 2.2, 0.58);

  return {
    norm,
    floor,
    gamma: displayGamma,
    knee,
    lowSpan,
  };
}

function computeGridBounds(columns, bucket, maxRows) {
  if (!Array.isArray(columns) || columns.length === 0 || !(bucket > 0)) {
    return null;
  }
  let minKb = Infinity;
  let maxKbEnd = -Infinity;

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    if (!col) continue;
    if (col.v && col.v.length > 0 && Number.isFinite(col.kb)) {
      const kb = col.kb | 0;
      const kbEnd = kb + col.v.length;
      if (kb < minKb) minKb = kb;
      if (kbEnd > maxKbEnd) maxKbEnd = kbEnd;
    }
    for (const band of [col.wide, col.far]) {
      if (band && Number.isFinite(band.step) && band.step > 0) {
        const scanBand = (list) => {
          if (!Array.isArray(list)) return;
          for (let j = 0; j < list.length; j++) {
            const entry = list[j];
            if (!Array.isArray(entry) || entry.length < 2) continue;
            const fkb = entry[0] | 0;
            const kbLow = Math.floor((fkb * band.step) / bucket);
            const kbHigh = Math.ceil(((fkb + 1) * band.step) / bucket);
            if (kbLow < minKb) minKb = kbLow;
            if (kbHigh > maxKbEnd) maxKbEnd = kbHigh;
          }
        };
        scanBand(band.bids);
        scanBand(band.asks);
      }
    }
  }

  if (!Number.isFinite(minKb) || !Number.isFinite(maxKbEnd) || maxKbEnd <= minKb) {
    return null;
  }

  const rawRows = maxKbEnd - minKb;
  const stride = rawRows > maxRows ? Math.ceil(rawRows / maxRows) : 1;
  const rowCount = Math.min(maxRows, Math.max(1, Math.ceil(rawRows / stride)));
  return {
    minKb,
    maxKbEnd,
    stride,
    rowCount,
    minPrice: minKb * bucket,
    maxPrice: (minKb + rowCount * stride) * bucket,
  };
}

function packColumnBidAsk(col, grid, bucket, bidBuf, askBuf) {
  bidBuf.fill(0);
  askBuf.fill(0);
  if (!col || !grid) return;

  const { minKb, stride, rowCount } = grid;
  const hasNear = Boolean(col.v && col.v.length > 0 && Number.isFinite(col.kb));
  const nearLowP = hasNear ? (col.kb | 0) * bucket : NaN;
  const nearHighP = hasNear ? ((col.kb | 0) + col.v.length) * bucket : NaN;
  const bands = hasNear ? [col.far] : [col.wide, col.far];
  for (const band of bands) {
    if (band && Number.isFinite(band.step) && band.step > 0) {
      const bandStep = band.step;
      const writeBand = (list, targetBuf) => {
        if (!Array.isArray(list)) return;
        for (let i = 0; i < list.length; i++) {
          const entry = list[i];
          if (!Array.isArray(entry) || entry.length < 2) continue;
          const fkb = entry[0] | 0;
          const qty = entry[1];
          if (!(qty > 0)) continue;
          if (hasNear && (fkb + 1) * bandStep > nearLowP && fkb * bandStep < nearHighP) {
            continue;
          }
          const kb0 = Math.floor((fkb * bandStep) / bucket);
          const kb1 = Math.max(kb0 + 1, Math.ceil(((fkb + 1) * bandStep) / bucket));
          for (let kb = kb0; kb < kb1; kb++) {
            const row = Math.floor((kb - minKb) / stride);
            if (row >= 0 && row < rowCount && qty > targetBuf[row]) {
              targetBuf[row] = qty;
            }
          }
        }
      };
      writeBand(band.bids, bidBuf);
      writeBand(band.asks, askBuf);
    }
  }

  const v = col.v;
  if (v && v.length > 0) {
    const kb = col.kb | 0;
    const midKb = Number.isFinite(col.mid) && bucket > 0 ? Math.round(col.mid / bucket) : null;
    for (let i = 0; i < v.length; i++) {
      const vol = v[i];
      if (!(vol > 0)) continue;
      const curKb = kb + i;
      const row = Math.floor((curKb - minKb) / stride);
      if (row < 0 || row >= rowCount) continue;
      const target = midKb !== null && curKb >= midKb ? askBuf : bidBuf;
      if (vol > target[row]) {
        target[row] = vol;
      }
    }
  }
}

/**
 * Create a WebGL2 heatmap adapter backed by vendor/flowmap-gl.
 *
 * @param {object} [options]
 * @param {'bookmap'|'mono'|'gray'} [options.palette='bookmap']
 * @param {number} [options.gamma=0.85]
 * @param {number} [options.gain=1.0]
 * @param {number} [options.lowCutoffPct=0]
 * @param {number} [options.highCutoffPct=100]
 * @param {boolean} [options.logScale=true]
 */
export function createHeatmapGlAdapter(options = {}) {
  let config = {
    palette: options.palette === 'mono' || options.palette === 'gray' || options.palette === 'bookmap_pro' ? options.palette : 'bookmap',
    gamma: clampNum(options.gamma, 0.2, 3.0, 0.85),
    gain: clampNum(options.gain, 0.1, 5.0, 1.0),
    lowCutoffPct: clampNum(options.lowCutoffPct, 0, 99, 0),
    highCutoffPct: clampNum(options.highCutoffPct, 1, 100, 100),
    logScale: options.logScale !== false,
  };

  let probed = false;
  let available = false;
  let canvas = null;
  let gl = null;
  let caps = null;
  let destroyed = false;

  let tileRing = null;
  let mips = null;
  let lutTex = null;
  let lutPalette = null;
  let heatmap = null;

  let lastDataVersion = -1;
  let lastColumnCount = 0;
  let lastBucket = 0;
  let currentGrid = null;
  let bidScratch = null;
  let askScratch = null;

  function ensureGl() {
    if (destroyed) return false;
    if (!probed) {
      probed = true;
      const probe = probeWebGL2();
      available = probe.ok;
      canvas = probe.canvas;
      gl = probe.gl;
      caps = probe.caps;
    }
    return available && gl !== null && canvas !== null;
  }

  function syncLutPalette(paletteName) {
    if (!ensureGl() || !flowmapGl || !lutTex) return;
    if (lutPalette === paletteName) return;
    const theme = resolveThemeStops(paletteName);
    if (theme && typeof flowmapGl.buildLUTAtlas === 'function' && typeof flowmapGl.uploadLUTAtlas === 'function') {
      const atlas = flowmapGl.buildLUTAtlas(theme);
      flowmapGl.uploadLUTAtlas(gl, lutTex, atlas);
      lutPalette = paletteName;
    }
  }

  function disposeRingAndHeatmap() {
    if (heatmap && typeof heatmap.dispose === 'function') {
      try { heatmap.dispose(); } catch {}
    }
    if (mips && typeof mips.dispose === 'function') {
      try { mips.dispose(); } catch {}
    }
    if (tileRing && typeof tileRing.dispose === 'function') {
      try { tileRing.dispose(); } catch {}
    }
    heatmap = null;
    mips = null;
    tileRing = null;
  }

  function ensurePipeline(rowCount, colCapacity, forceReset = false) {
    if (!ensureGl() || !flowmapGl) return false;
    const { TileRing, Heatmap, MipChain, createLUTTexture, COLS_PER_TILE } = flowmapGl;
    if (typeof TileRing !== 'function' || typeof Heatmap !== 'function' || typeof createLUTTexture !== 'function') {
      return false;
    }

    if (!lutTex) {
      const theme = resolveThemeStops(config.palette);
      const atlas = theme && typeof flowmapGl.buildLUTAtlas === 'function'
        ? flowmapGl.buildLUTAtlas(theme)
        : undefined;
      lutTex = createLUTTexture(gl, atlas);
      lutPalette = config.palette;
    }

    const needNewRing = forceReset
      || !tileRing
      || !heatmap
      || tileRing.rows !== rowCount
      || tileRing.capacityCols < colCapacity;

    if (needNewRing) {
      disposeRingAndHeatmap();
      const colsPerTile = COLS_PER_TILE || 256;
      const maxLayers = caps?.maxArrayTextureLayers || 2048;
      const targetCols = Math.max(DEFAULT_RING_CAPACITY, colCapacity);
      const layers = Math.min(maxLayers, Math.max(1, Math.ceil(targetCols / colsPerTile)));
      tileRing = new TileRing(gl, rowCount, layers);
      heatmap = new Heatmap({ gl }, tileRing, lutTex);
      if (typeof MipChain === 'function' && caps?.colorBufferFloat) {
        try {
          mips = new MipChain({ gl, caps }, tileRing);
          if (mips.usable) {
            heatmap.mips = mips;
          }
        } catch {
          mips = null;
        }
      }
    }

    return Boolean(tileRing && heatmap);
  }

  function isAvailable() {
    return ensureGl();
  }

  function syncColumns(columns, bucket, dataVersion) {
    if (!ensureGl()) return false;
    if (!Array.isArray(columns) || columns.length === 0 || !(bucket > 0)) {
      lastDataVersion = dataVersion ?? -1;
      lastColumnCount = 0;
      currentGrid = null;
      return false;
    }
    if (
      dataVersion !== undefined
      && dataVersion === lastDataVersion
      && columns.length === lastColumnCount
      && bucket === lastBucket
      && currentGrid
      && tileRing
      && heatmap
    ) {
      return true;
    }

    const maxTex = caps?.maxTextureSize
      ? Math.min(DEFAULT_MAX_ROWS, caps.maxTextureSize)
      : DEFAULT_MAX_ROWS;
    const grid = computeGridBounds(columns, bucket, maxTex);
    if (!grid) {
      currentGrid = null;
      return false;
    }

    const sameGrid = currentGrid
      && currentGrid.minKb === grid.minKb
      && currentGrid.stride === grid.stride
      && currentGrid.rowCount === grid.rowCount;
    const canAppend = Boolean(
      tileRing
      && heatmap
      && sameGrid
      && lastBucket === bucket
      && lastColumnCount > 0
      && columns.length > lastColumnCount
      && columns.length <= tileRing.capacityCols
    );

    if (!ensurePipeline(grid.rowCount, columns.length, !canAppend)) {
      return false;
    }

    if (!bidScratch || bidScratch.length !== grid.rowCount) {
      bidScratch = new Float32Array(grid.rowCount);
      askScratch = new Float32Array(grid.rowCount);
    }

    const startCi = canAppend ? lastColumnCount : 0;
    const uploadLimit = Math.min(columns.length, tileRing.capacityCols);
    const colStartOffset = columns.length > tileRing.capacityCols
      ? columns.length - tileRing.capacityCols
      : 0;
    const effectiveStart = canAppend ? startCi : colStartOffset;

    const dirtyLayers = mips && mips.usable ? new Set() : null;
    for (let ci = effectiveStart; ci < columns.length && (ci - colStartOffset) < uploadLimit; ci++) {
      packColumnBidAsk(columns[ci], grid, bucket, bidScratch, askScratch);
      tileRing.append(ci, 0, bidScratch, askScratch, grid.rowCount, false);
      if (dirtyLayers) {
        const loc = tileRing.locate(ci);
        dirtyLayers.add(loc.layer);
      }
    }

    if (dirtyLayers && mips && typeof mips.rebuildLayer === 'function') {
      for (const layer of dirtyLayers) {
        try { mips.rebuildLayer(layer); } catch {}
      }
    }

    currentGrid = grid;
    lastDataVersion = dataVersion ?? -1;
    lastColumnCount = columns.length;
    lastBucket = bucket;
    return true;
  }

  function render(ctx, rc, params = {}) {
    if (!ensureGl() || !ctx || typeof ctx.drawImage !== 'function' || !rc) {
      return false;
    }

    const {
      columns,
      bucket,
      startIdx = 0,
      endIdx = 0,
      colOffset: paramColOffset,
      colScale: paramColScale,
      yPriceMin,
      yPriceMax,
      settings,
      logMax = 0,
      logMin = 0,
      dataVersion,
    } = params;

    if (!Array.isArray(columns) || columns.length === 0 || !(bucket > 0)) {
      return false;
    }

    const plotW = Number.isFinite(rc.plotWidth) && rc.plotWidth > 0 ? rc.plotWidth : 0;
    const plotH = Number.isFinite(rc.plotHeight) && rc.plotHeight > 0 ? rc.plotHeight : 0;
    if (plotW <= 0 || plotH <= 0) return false;

    const dpr = Number.isFinite(rc.dpr) && rc.dpr > 0 ? rc.dpr : 1;
    const targetW = Math.max(1, Math.round(plotW * dpr));
    const targetH = Math.max(1, Math.round(plotH * dpr));

    if (!syncColumns(columns, bucket, dataVersion)) {
      return false;
    }
    if (!currentGrid || !tileRing || !heatmap) {
      return false;
    }

    try {
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const activeSettings = settings && typeof settings === 'object' ? settings : config;
      const paletteName = activeSettings.palette || config.palette;
      const logScale = activeSettings.logScale !== undefined ? activeSettings.logScale !== false : config.logScale;
      syncLutPalette(paletteName);

      const transfer = computeGlTransferParams({
        logMax,
        logMin,
        logScale,
        gain: activeSettings.gain ?? config.gain,
        gamma: activeSettings.gamma ?? config.gamma,
        lowCutoffPct: activeSettings.lowCutoffPct ?? config.lowCutoffPct,
        highCutoffPct: activeSettings.highCutoffPct ?? config.highCutoffPct,
      });

      heatmap.encoding.decodeScale = 1;
      heatmap.encoding.ramp = resolveRampConstant(paletteName);
      heatmap.encoding.norm = transfer.norm;
      heatmap.gamma = transfer.gamma;
      heatmap.floor = transfer.floor;
      heatmap.knee = transfer.knee;
      heatmap.lowSpan = transfer.lowSpan;
      heatmap.dpr = dpr;
      heatmap.channel = flowmapGl.DEPTH_CHANNEL_CODE?.sum ?? 0;

      const rowPriceStep = currentGrid.stride * bucket;
      const pMin = Number.isFinite(yPriceMin) ? yPriceMin : currentGrid.minPrice;
      const pMax = Number.isFinite(yPriceMax) ? yPriceMax : currentGrid.maxPrice;
      const rowOffset = (pMin - currentGrid.minPrice) / rowPriceStep;
      const rowScale = Math.max(1e-6, (pMax - pMin) / rowPriceStep);

      const colOffset = Number.isFinite(paramColOffset) ? paramColOffset : startIdx;
      const colScale = Number.isFinite(paramColScale) && paramColScale > 0
        ? paramColScale
        : Math.max(1, endIdx - startIdx + 1);

      heatmap.draw({
        colOffset,
        colScale,
        rowOffset,
        rowScale,
      });

      const overlayAlpha = Number.isFinite(params.overlayAlpha) ? clampNum(params.overlayAlpha, 0.1, 1.0, 0.72) : 0.72;
      if (typeof ctx.save === 'function' && typeof ctx.restore === 'function') {
        ctx.save();
        ctx.globalAlpha = overlayAlpha;
        ctx.drawImage(canvas, 0, 0, plotW, plotH);
        ctx.restore();
      } else {
        ctx.drawImage(canvas, 0, 0, plotW, plotH);
      }
      return true;
    } catch {
      return false;
    }
  }

  function destroy() {
    destroyed = true;
    disposeRingAndHeatmap();
    if (gl && lutTex) {
      try { gl.deleteTexture(lutTex); } catch {}
    }
    if (gl) {
      try {
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext && typeof ext.loseContext === 'function') {
          ext.loseContext();
        }
      } catch {}
    }
    lutTex = null;
    lutPalette = null;
    gl = null;
    caps = null;
    canvas = null;
    available = false;
    currentGrid = null;
    bidScratch = null;
    askScratch = null;
  }

  return {
    isAvailable,
    syncColumns,
    render,
    destroy,
  };
}
