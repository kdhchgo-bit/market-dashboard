/**
 * SUM-mips for correct zoom-out.
 */

import { checkGLError, checkGLHotPath } from './context.mjs';
import { downsampleProgram } from './heatmapProgram.mjs';
export { DOWNSAMPLE_FRAG } from './shaders/downsample.mjs';

function allocLevel(gl, cols, rows, layers) {
  const tex = gl.createTexture();
  if (!tex) throw new Error('flowmap/mips: createTexture returned null');
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG32F, cols, rows, layers);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return tex;
}

export function mipGroupCols(groupNewest) {
  return [groupNewest - 3, groupNewest - 2, groupNewest - 1, groupNewest];
}

export class MipChain {
  #prog;
  #vao;
  #quad;
  #fbo;
  #uSrc;
  #uSrcLayer;
  #uValidFrom;
  #uGroupNewest;
  #uXEnd;
  #uRowOnly;
  #usableFlag = true;
  #checkedTargets = new Map();

  get usable() {
    return this.#usableFlag;
  }

  get rowUsable() {
    return this.#usableFlag;
  }

  constructor(ctx, colsPerTile, rows, layers) {
    const gl = ctx.gl;
    if (!ctx.caps.colorBufferFloat) {
      throw new Error(
        'flowmap/mips: EXT_color_buffer_float required (RG32F must be color-renderable for SUM mip FBO passes)',
      );
    }
    if (colsPerTile % 16 !== 0) {
      throw new Error(`flowmap/mips: colsPerTile ${colsPerTile} must be a multiple of 16`);
    }
    if (rows % 4 !== 0) {
      throw new Error(`flowmap/mips: rows ${rows} must be a multiple of 4 for level-1 mips`);
    }
    this.gl = gl;
    this.colsPerTile = colsPerTile;
    this.rows = rows;
    this.layers = layers;
    this.maxLevel = rows % 16 === 0 ? 2 : 1;

    this.tex1 = allocLevel(gl, colsPerTile / 4, rows / 4, layers);
    this.tex2 = this.maxLevel >= 2 ? allocLevel(gl, colsPerTile / 16, rows / 16, layers) : null;
    this.texRow1 = allocLevel(gl, colsPerTile, rows / 4, layers);

    const prog = downsampleProgram(gl);
    this.#prog = prog;
    this.#uSrc = gl.getUniformLocation(prog, 'u_src');
    this.#uSrcLayer = gl.getUniformLocation(prog, 'u_srcLayer');
    this.#uValidFrom = gl.getUniformLocation(prog, 'u_validFrom');
    this.#uGroupNewest = gl.getUniformLocation(prog, 'u_groupNewest');
    this.#uXEnd = gl.getUniformLocation(prog, 'u_xEnd');
    this.#uRowOnly = gl.getUniformLocation(prog, 'u_rowOnly');

    const quad = gl.createBuffer();
    const vao = gl.createVertexArray();
    const fbo = gl.createFramebuffer();
    if (!quad || !vao || !fbo) throw new Error('flowmap/mips: buffer/VAO/FBO alloc failed');
    this.#quad = quad;
    this.#vao = vao;
    this.#fbo = fbo;

    const verts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    checkGLError(gl, 'MipChain.ctor');
  }

  updateFrom(ring, appendedColSeq) {
    if (!this.#usableFlag) return;

    const cap = ring.capacityCols;
    const slot = ((appendedColSeq % cap) + cap) % cap;
    const x0 = slot % this.colsPerTile;
    const layer = (slot / this.colsPerTile) | 0;

    this.#pass(
      ring.texture,
      this.texRow1,
      x0,
      1,
      this.rows / 4,
      layer,
      ring.validFromSeq(),
      appendedColSeq,
      x0,
      true,
    );

    if (this.#usableFlag && x0 % 4 === 3) {
      this.#pass(
        ring.texture,
        this.tex1,
        (x0 / 4) | 0,
        1,
        this.rows / 4,
        layer,
        ring.validFromSeq(),
        appendedColSeq,
        (x0 / 4) | 0,
      );
    }
    if (this.#usableFlag && this.tex2 !== null && x0 % 16 === 15) {
      if (appendedColSeq - 15 >= ring.validFromSeq()) {
        this.#pass(this.tex1, this.tex2, (x0 / 16) | 0, 1, this.rows / 16, layer, null, appendedColSeq, (x0 / 16) | 0);
      }
    }

    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    checkGLError(this.gl, 'MipChain.updateFrom', true);
  }

  updateRange(ring, fromSeq, toSeq) {
    if (!this.#usableFlag || toSeq < fromSeq) return;

    const range = ring.residentRange();
    const hi = Math.min(toSeq, range !== null ? range.newest : toSeq);
    if (hi < fromSeq) return;

    const cap = ring.capacityCols;
    const a0 = fromSeq - (fromSeq % 4);
    const b0 = hi - ((hi + 1) % 4);
    const validFrom = ring.validFromSeq();

    if (range !== null) {
      let r = fromSeq;
      while (r <= hi) {
        const segEnd = Math.min(
          hi,
          r - (r % this.colsPerTile) + this.colsPerTile - 1,
        );
        const layer = ((((r % cap) + cap) % cap) / this.colsPerTile) | 0;
        const x0 = (r % this.colsPerTile) | 0;
        const x1 = (segEnd % this.colsPerTile) | 0;
        this.#pass(
          ring.texture,
          this.texRow1,
          x0,
          x1 - x0 + 1,
          this.rows / 4,
          layer,
          validFrom,
          segEnd,
          x1,
          true,
        );
        r = segEnd + 1;
      }
    }

    if (b0 < a0) {
      this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
      checkGLError(this.gl, 'MipChain.updateRange', true);
      return;
    }

    let s = a0;
    while (s <= b0) {
      const segEnd = Math.min(
        b0,
        s - (s % this.colsPerTile) + this.colsPerTile - 1,
      );
      const layer = (((s % cap) + cap) % cap) / this.colsPerTile | 0;
      const dstX0 = ((s % this.colsPerTile) / 4) | 0;
      const dstX1 = ((segEnd % this.colsPerTile) / 4) | 0;
      this.#pass(
        ring.texture,
        this.tex1,
        dstX0,
        dstX1 - dstX0 + 1,
        this.rows / 4,
        layer,
        validFrom,
        segEnd,
        dstX1,
      );
      s = segEnd + 1;
    }

    if (this.tex2 !== null && this.maxLevel >= 2 && b0 >= 15) {
      const align16Up = (v) => v + ((16 - (v % 16)) % 16);
      const c0 = Math.max(align16Up(a0), align16Up(validFrom));
      const c1 = b0 - 15 - ((b0 - 15) % 16);
      let g = c0;
      while (g <= c1) {
        const segEnd = Math.min(
          c1 + 15,
          g - (g % this.colsPerTile) + this.colsPerTile - 1,
        );
        const layer = (((g % cap) + cap) % cap) / this.colsPerTile | 0;
        const dstX0 = ((g % this.colsPerTile) / 16) | 0;
        const dstX1 = ((segEnd % this.colsPerTile) / 16) | 0;
        this.#pass(
          this.tex1,
          this.tex2,
          dstX0,
          dstX1 - dstX0 + 1,
          this.rows / 16,
          layer,
          null,
          segEnd,
          dstX1,
        );
        g = segEnd + 1;
      }
    }

    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    checkGLError(this.gl, 'MipChain.updateRange', true);
  }

  #pass(
    srcTex,
    dstTex,
    dstCol,
    dstCols,
    dstRows,
    layer,
    maskFrom,
    groupNewest,
    xEnd,
    rowOnly = false,
  ) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.#fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, dstTex, 0, layer);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    let checked = this.#checkedTargets.get(dstTex);
    if (checkGLHotPath && !checked?.has(layer)) {
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        this.#usableFlag = false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return;
      }
      if (!checked) this.#checkedTargets.set(dstTex, checked = new Set());
      checked.add(layer);
    }

    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.viewport(dstCol, 0, dstCols, dstRows);

    gl.useProgram(this.#prog);
    gl.bindVertexArray(this.#vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, srcTex);
    gl.uniform1i(this.#uSrc, 0);
    gl.uniform1i(this.#uSrcLayer, layer);
    gl.uniform1i(this.#uValidFrom, maskFrom !== null ? maskFrom : -0x7fffffff);
    gl.uniform1i(this.#uGroupNewest, groupNewest);
    gl.uniform1i(this.#uXEnd, xEnd);
    gl.uniform1i(this.#uRowOnly, rowOnly ? 1 : 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteFramebuffer(this.#fbo);
    gl.deleteBuffer(this.#quad);
    gl.deleteVertexArray(this.#vao);
    gl.deleteTexture(this.tex1);
    gl.deleteTexture(this.texRow1);
    if (this.tex2 !== null) gl.deleteTexture(this.tex2);
  }
}
