/**
 * The heatmap draw pass (rendering).
 */

import { checkGLError } from './context.mjs';
import { RAMP_FLOW } from './lut.mjs';
import { heatmapProgram } from './heatmapProgram.mjs';
import { rowToPrice } from './priceScale.mjs';

import {
  DEPTH_CHANNEL_CODE,
  pixelBlockPx,
  TILE_UNIT,
  LUT_UNIT,
  MIP1_UNIT,
  MIP2_UNIT,
  ROWMIP_UNIT,
  GEOMETRY_UNIT,
  RESOLUTION_UNIT,
  DEFAULT_DISPLAY_GAMMA,
  TRANSFER_LOG_SCALE,
  TRANSFER_LOW_SPAN,
  DEFAULT_KNEE_FRACTION,
  clampKneeFraction,
  TOLERANCE_MAX_FLOOR,
  floorForTolerance,
  selectLevel,
  levelBlendFor,
  smoothPlanFor,
  rowSmoothDyFor,
  gaussianTaps,
  effectiveRowMode,
  rowMipSoftenFor,
  SMOOTH_ROW_MIP_SIGMA_PX,
  rowMipWeightsFor,
  sanitizeDpr,
  uploadFloatArray,
} from './heatmapMath.mjs';
export * from './heatmapMath.mjs';

export class Heatmap {
  priceScale = null;
  #tileRing;
  #lut;
  #program;
  #vao;
  #quad;
  #u;

  mips = null;
  encoding = { decodeScale: 1, norm: 1, ramp: RAMP_FLOW };
  gamma = DEFAULT_DISPLAY_GAMMA;
  floor = 0;
  toleranceValue = null;
  channel = DEPTH_CHANNEL_CODE.sum;
  pixel = false;
  dpr = 1;
  levelFloor = 0;
  knee = DEFAULT_KNEE_FRACTION;
  lowSpan = TRANSFER_LOW_SPAN;
  normalizer = null;

  #lastSample = {
    colsPerPixel: 1,
    smoothSigma: smoothPlanFor(1).sigmaCols,
    smoothTaps: smoothPlanFor(1).taps,
    rowDy: 0,
    rowMipSoften: 0,
    rowMipSigma: 0,
    rowFade: 0,
    levelFade: 0,
    finerLevel: -1,
  };

  constructor(ctx, tileRing, lut) {
    const gl = ctx.gl;
    this.gl = gl;
    this.#tileRing = tileRing;
    this.#lut = lut;

    this.#program = heatmapProgram(gl);

    const verts = new Float32Array([
      -1, -1, 0, 0,
       1, -1, 1, 0,
      -1,  1, 0, 1,
       1,  1, 1, 1,
    ]);
    const quad = gl.createBuffer();
    const vao = gl.createVertexArray();
    if (!quad || !vao) throw new Error('flowmap/heatmap: buffer/VAO alloc failed');
    this.#quad = quad;
    this.#vao = vao;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const stride = 4 * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 2 * 4);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    const loc = (n) => gl.getUniformLocation(this.#program, n);
    this.#u = {
      u_tiles: loc('u_tiles'),
      u_mip1: loc('u_mip1'),
      u_mip2: loc('u_mip2'),
      u_rowMip1: loc('u_rowMip1'),
      u_lut: loc('u_lut'),
      u_colOffset: loc('u_colOffset'),
      u_colScale: loc('u_colScale'),
      u_rowOffset: loc('u_rowOffset'),
      u_rowScale: loc('u_rowScale'),
      u_priceProjection: loc('u_priceProjection'),
      u_priceCore: loc('u_priceCore'),
      u_priceWings: loc('u_priceWings'),
      u_pricePixel: loc('u_pricePixel'),
      u_geometry: loc('u_geometry'),
      u_geometryEnabled: loc('u_geometryEnabled'),
      u_priceOriginResidual: loc('u_priceOriginResidual'),
      u_resolution: loc('u_resolution'),
      u_resolutionEnabled: loc('u_resolutionEnabled'),
      u_maxLevel: loc('u_maxLevel'),
      u_levelFloor: loc('u_levelFloor'),
      u_timeLevel: loc('u_timeLevel'),
      u_rowMipUsable: loc('u_rowMipUsable'),
      u_capacityCols: loc('u_capacityCols'),
      u_colsPerTile: loc('u_colsPerTile'),
      u_rows: loc('u_rows'),
      u_validFrom: loc('u_validFrom'),
      u_residentNewest: loc('u_residentNewest'),
      u_decodeScale: loc('u_decodeScale'),
      u_norm: loc('u_norm'),
      u_gamma: loc('u_gamma'),
      u_floor: loc('u_floor'),
      u_floorScale: loc('u_floorScale'),
      u_ramp: loc('u_ramp'),
      u_channel: loc('u_channel'),
      u_pixelMode: loc('u_pixelMode'),
      u_pixelBlock: loc('u_pixelBlock'),
      u_viewport: loc('u_viewport'),
      u_level: loc('u_level'),
      u_blk: loc('u_blk'),
      u_nRowTaps: loc('u_nRowTaps'),
      u_levelFade: loc('u_levelFade'),
      u_nRowTapsFine: loc('u_nRowTapsFine'),
      u_rowOnly: loc('u_rowOnly'),
      u_rowFade: loc('u_rowFade'),
      u_knee: loc('u_knee'),
      u_logScale: loc('u_logScale'),
      u_lowSpan: loc('u_lowSpan'),
      u_smoothTaps: loc('u_smoothTaps'),
      u_smoothOffsets: loc('u_smoothOffsets[0]'),
      u_smoothWeights: loc('u_smoothWeights[0]'),
      u_rowSmoothDy: loc('u_rowSmoothDy'),
      u_rowMipSoften: loc('u_rowMipSoften'),
      u_rowMipWeights: loc('u_rowMipWeights[0]'),
    };
    checkGLError(gl, 'Heatmap.ctor');
  }

  fitView() {
    const range = this.#tileRing.residentRange();
    const colOffset = range ? range.oldest : 0;
    const colScale = range ? range.count : 1;
    return { colOffset, colScale, rowOffset: 0, rowScale: this.#tileRing.rows };
  }

  draw(view) {
    const gl = this.gl;
    const range = this.#tileRing.residentRange();

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    gl.useProgram(this.#program);
    gl.bindVertexArray(this.#vao);

    const mips = this.mips !== null && !this.mips.usable ? null : this.mips;
    this.#bindSampleTextures(mips);
    this.#uploadView(view);
    this.#uploadGeometry();
    const scale = this.priceScale;
    const physicalProjection = scale?.kind === 'hybrid' || (scale !== null && this.#tileRing.geometry.texture !== null);
    this.#uploadPriceProjection(view, scale, physicalProjection);
    gl.uniform1i(this.#u.u_maxLevel, mips?.maxLevel ?? 0);
    gl.uniform1i(this.#u.u_rowMipUsable, mips?.rowUsable ? 1 : 0);
    gl.uniform1i(this.#u.u_levelFloor, this.levelFloor);
    gl.uniform1i(this.#u.u_timeLevel, selectLevel(0, 2, view.colScale / Math.max(1, gl.drawingBufferWidth) * sanitizeDpr(this.dpr)).level);
    this.#uploadRingState(range);
    this.#uploadTransfer();
    const plan = this.#planSampling(view, mips);
    this.#uploadSampling(plan);
    this.#uploadFloor(physicalProjection, plan.nRowTaps, plan.blk);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    checkGLError(gl, 'Heatmap.draw', true);
  }

  #bindSampleTextures(mips) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + TILE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#tileRing.texture);
    gl.uniform1i(this.#u.u_tiles, TILE_UNIT);

    gl.activeTexture(gl.TEXTURE0 + LUT_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.#lut);
    gl.uniform1i(this.#u.u_lut, LUT_UNIT);

    const mip1 = mips ? mips.tex1 : this.#tileRing.texture;
    const mip2 = mips && mips.tex2 ? mips.tex2 : this.#tileRing.texture;
    gl.activeTexture(gl.TEXTURE0 + MIP1_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mip1);
    gl.uniform1i(this.#u.u_mip1, MIP1_UNIT);
    gl.activeTexture(gl.TEXTURE0 + MIP2_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mip2);
    gl.uniform1i(this.#u.u_mip2, MIP2_UNIT);
    const rowMip = mips ? mips.texRow1 : this.#tileRing.texture;
    gl.activeTexture(gl.TEXTURE0 + ROWMIP_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, rowMip);
    gl.uniform1i(this.#u.u_rowMip1, ROWMIP_UNIT);
  }

  #uploadView(view) {
    const gl = this.gl;
    gl.uniform1f(this.#u.u_colOffset, view.colOffset);
    gl.uniform1f(this.#u.u_colScale, view.colScale);
    gl.uniform1f(this.#u.u_rowOffset, view.rowOffset);
    gl.uniform1f(this.#u.u_rowScale, view.rowScale);
  }

  #uploadGeometry() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + GEOMETRY_UNIT);
    this.#tileRing.geometry.flush();
    gl.bindTexture(gl.TEXTURE_2D, this.#tileRing.geometry.texture ?? this.#lut);
    gl.uniform1i(this.#u.u_geometry, GEOMETRY_UNIT);
    gl.uniform1i(this.#u.u_geometryEnabled, this.#tileRing.geometry.texture ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0 + RESOLUTION_UNIT);
    this.#tileRing.geometry.flushResolution();
    gl.bindTexture(gl.TEXTURE_2D, this.#tileRing.geometry.resolutionTexture ?? this.#lut);
    gl.uniform1i(this.#u.u_resolution, RESOLUTION_UNIT);
    gl.uniform1i(this.#u.u_resolutionEnabled, this.#tileRing.geometry.resolutionTexture ? 1 : 0);
  }

  #uploadPriceProjection(view, scale, physicalProjection) {
    const gl = this.gl;
    const origin = scale?.kind === 'hybrid' ? scale.coreP0 : scale?.p0 ?? 0;
    gl.uniform1f(this.#u.u_priceOriginResidual, origin - Math.fround(origin));
    gl.uniform1i(this.#u.u_priceProjection, physicalProjection ? 1 : 0);
    if (scale?.kind === 'hybrid') {
      const low = rowToPrice(scale, view.rowOffset);
      const high = rowToPrice(scale, view.rowOffset + view.rowScale);
      const coreHi = scale.coreP0 + scale.coreRows * scale.coreStep;
      const dnLog = Math.log(scale.coreP0 / scale.loPrice) / Math.max(1, scale.dnRows);
      const upLog = Math.log(scale.hiPrice / coreHi) / Math.max(1, scale.rows - scale.dnRows - scale.coreRows);
      gl.uniform4f(this.#u.u_priceCore, scale.dnRows, scale.coreRows, scale.coreStep, scale.coreP0);
      gl.uniform4f(this.#u.u_priceWings, dnLog, upLog, low - scale.coreP0, high - low);
      gl.uniform1f(this.#u.u_pricePixel, (high - low) * sanitizeDpr(this.dpr) / Math.max(1, gl.drawingBufferHeight));
    } else if (scale?.kind === 'linear' && physicalProjection) {
      const low = rowToPrice(scale, view.rowOffset - 0.5);
      const span = view.rowScale * scale.step;
      gl.uniform4f(this.#u.u_priceCore, -1, scale.rows, scale.step, scale.p0);
      gl.uniform4f(this.#u.u_priceWings, 0, 0, low - scale.p0, span);
      gl.uniform1f(this.#u.u_pricePixel, span * sanitizeDpr(this.dpr) / Math.max(1, gl.drawingBufferHeight));
    }
  }

  #uploadRingState(range) {
    const gl = this.gl;
    gl.uniform1i(this.#u.u_capacityCols, this.#tileRing.capacityCols);
    gl.uniform1i(this.#u.u_colsPerTile, this.#tileRing.colsPerTile);
    gl.uniform1i(this.#u.u_rows, this.#tileRing.rows);
    gl.uniform1i(
      this.#u.u_validFrom,
      range ? Math.max(this.#tileRing.validFromSeq(), range.oldest) : 1,
    );
    gl.uniform1i(this.#u.u_residentNewest, range ? range.newest : 0);
  }

  #uploadTransfer() {
    const gl = this.gl;
    gl.uniform1f(this.#u.u_decodeScale, this.encoding.decodeScale);
    gl.uniform1f(this.#u.u_norm, this.encoding.norm);
    gl.uniform1f(this.#u.u_gamma, this.gamma);
    const pcts = this.normalizer !== null ? this.normalizer.currentPercentiles : null;
    const kneeFraction =
      pcts !== null && Number.isFinite(pcts.white) && pcts.white > 0
        ? clampKneeFraction(pcts.knee / pcts.white)
        : clampKneeFraction(this.knee);
    gl.uniform1f(this.#u.u_knee, kneeFraction);
    gl.uniform1f(this.#u.u_logScale, TRANSFER_LOG_SCALE);
    gl.uniform1f(this.#u.u_lowSpan, this.lowSpan);
    gl.uniform1i(this.#u.u_ramp, this.encoding.ramp);
    gl.uniform1i(this.#u.u_channel, this.channel);
    gl.uniform1i(this.#u.u_pixelMode, this.pixel ? 1 : 0);
    gl.uniform1f(this.#u.u_pixelBlock, pixelBlockPx(sanitizeDpr(this.dpr)));
    gl.uniform2f(this.#u.u_viewport, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  #planSampling(view, mips) {
    const gl = this.gl;
    const maxLevel = mips ? mips.maxLevel : 0;
    const rowsPerPixel = view.rowScale / Math.max(1, gl.drawingBufferHeight);
    const colsPerPixel = view.colScale / Math.max(1, gl.drawingBufferWidth);
    const dpr = sanitizeDpr(this.dpr);
    const rppCss = rowsPerPixel * dpr;
    const cppCss = colsPerPixel * dpr;
    const sel = selectLevel(rppCss, maxLevel, cppCss, this.levelFloor);
    const rowEligible = sel.rowOnly === true && mips !== null && mips.rowUsable;
    const rowFade = effectiveRowMode(rppCss, rowEligible).rowFade;
    let level;
    let blk;
    let nRowTaps;
    let levelFade = 0;
    let nRowTapsFine = 1;
    let finerLevel = -1;
    if (rowFade > 0) {
      level = 0;
      blk = 4;
      nRowTaps = Math.max(1, Math.min(4, Math.ceil(rppCss / 4)));
    } else {
      const fp = Math.max(rppCss, cppCss);
      const blend = levelBlendFor(fp, maxLevel, this.levelFloor);
      if (blend.fade <= 0) {
        level = sel.level;
        blk = sel.blk;
        nRowTaps = sel.nRowTaps;
      } else {
        level = blend.level;
        blk = 4 ** level;
        nRowTaps = Math.max(1, Math.min(4, Math.ceil(rppCss / blk)));
        levelFade = blend.fade;
        nRowTapsFine = Math.max(1, Math.min(4, Math.ceil(rppCss / (blk / 4))));
        finerLevel = blend.finerLevel;
      }
    }
    const smooth = smoothPlanFor(cppCss);
    const rowDy = rowSmoothDyFor(rppCss);
    const rowMipSoften = rowMipSoftenFor(rppCss);
    const rowMipWeights = rowMipWeightsFor(rppCss);
    const rowMipSigma = rowMipSoften > 0 ? (SMOOTH_ROW_MIP_SIGMA_PX * rppCss) / 4 : 0;
    return {
      colsPerPixel,
      level,
      blk,
      nRowTaps,
      levelFade,
      nRowTapsFine,
      finerLevel,
      rowFade,
      smooth,
      taps: gaussianTaps(smooth.sigmaCols, smooth.taps),
      rowDy,
      rowMipSoften,
      rowMipWeights,
      rowMipSigma,
    };
  }

  #uploadSampling(plan) {
    const gl = this.gl;
    gl.uniform1i(this.#u.u_level, plan.level);
    gl.uniform1i(this.#u.u_blk, plan.blk);
    gl.uniform1i(this.#u.u_nRowTaps, plan.nRowTaps);
    gl.uniform1f(this.#u.u_levelFade, plan.levelFade);
    gl.uniform1i(this.#u.u_nRowTapsFine, plan.nRowTapsFine);
    gl.uniform1i(this.#u.u_rowOnly, plan.rowFade > 0 ? 1 : 0);
    gl.uniform1f(this.#u.u_rowFade, plan.rowFade);
    this.#lastSample = {
      colsPerPixel: plan.colsPerPixel,
      smoothSigma: plan.smooth.sigmaCols,
      smoothTaps: plan.smooth.taps,
      rowDy: plan.rowDy,
      rowMipSoften: plan.rowMipSoften,
      rowMipSigma: plan.rowMipSigma,
      rowFade: plan.rowFade,
      levelFade: plan.levelFade,
      finerLevel: plan.finerLevel,
    };
    gl.uniform1i(this.#u.u_smoothTaps, plan.smooth.taps);
    uploadFloatArray(gl, this.#u.u_smoothOffsets, plan.taps.offsets);
    uploadFloatArray(gl, this.#u.u_smoothWeights, plan.taps.weights);
    gl.uniform1f(this.#u.u_rowSmoothDy, plan.rowDy);
    gl.uniform1f(this.#u.u_rowMipSoften, plan.rowMipSoften);
    uploadFloatArray(gl, this.#u.u_rowMipWeights, plan.rowMipWeights);
  }

  #uploadFloor(physicalProjection, nRowTaps, blk) {
    const gl = this.gl;
    const floorRows = physicalProjection ? 1 : nRowTaps * blk;
    const calibratedFloor = this.toleranceValue === null
      ? this.floor
      : floorForTolerance(this.toleranceValue, this.normalizer);
    const floor = Math.min(
      TOLERANCE_MAX_FLOOR,
      Math.max(0, calibratedFloor) * floorRows,
    );
    gl.uniform1f(this.#u.u_floor, floor);
    gl.uniform1f(this.#u.u_floorScale, 1 / Math.max(1 - floor, 1e-6));
  }

  sampleInfo() {
    return { ...this.#lastSample };
  }

  dispose() {
    const gl = this.gl;
    gl.deleteBuffer(this.#quad);
    gl.deleteVertexArray(this.#vao);
  }
}
