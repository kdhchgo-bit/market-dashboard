/**
 * The density tile ring (storage) + full-res residency.
 */

import { checkGLError } from './context.mjs';
import { ColumnGeometry } from './columnGeometry.mjs';

export const COLS_PER_TILE = 256;

/** GPU bytes per texel of a full-res tile: RG32F, 2 channels × 4 bytes. */
export const FULLRES_BYTES_PER_TEXEL = 8;

export function fullResRingBytes(capacityCols, rows) {
  return capacityCols * rows * FULLRES_BYTES_PER_TEXEL;
}

/**
 * Pure full-res residency book-keeping — the resident absolute-col_seq window
 * plus a per-tile-layer last-touched clock. No GL.
 */
export class Residency {
  #oldest = -1;
  #newest = -1;
  #validFrom = -1;
  #clock = 0;
  #layerTouch;

  constructor(capacityCols, colsPerTile, layers) {
    this.capacityCols = capacityCols;
    this.colsPerTile = colsPerTile;
    this.layers = layers;
    this.#layerTouch = new Float64Array(layers);
  }

  /** Full-res residency budget in columns (== ring capacity). */
  get budgetCols() {
    return this.capacityCols;
  }

  note(colSeq, gapZeroed = false) {
    const cap = this.capacityCols;
    if (this.#oldest < 0) {
      this.#oldest = colSeq;
      this.#newest = colSeq;
      this.#validFrom = colSeq;
    } else if (colSeq >= this.#oldest && colSeq <= this.#newest) {
      if (colSeq === this.#validFrom - 1) this.#validFrom = colSeq;
    } else if (colSeq >= this.#newest) {
      if (colSeq > this.#newest + 1 && !gapZeroed) {
        this.#validFrom = colSeq;
      }
      this.#newest = colSeq;
      if (this.#newest - this.#oldest + 1 > cap) this.#oldest = this.#newest - cap + 1;
    } else if (colSeq < this.#oldest - 1) {
      this.#oldest = colSeq;
      this.#newest = colSeq;
      this.#validFrom = colSeq;
    } else {
      const fullyValid = this.#validFrom === this.#oldest;
      this.#oldest = colSeq;
      if (fullyValid) this.#validFrom = colSeq;
      if (this.#newest - this.#oldest + 1 > cap) this.#newest = this.#oldest + cap - 1;
    }
    if (this.#validFrom < this.#oldest) this.#validFrom = this.#oldest;
    if (this.#validFrom > this.#newest) {
      this.#oldest = colSeq;
      this.#newest = colSeq;
      this.#validFrom = colSeq;
    }
    const slot = ((colSeq % cap) + cap) % cap;
    const layer = (slot / this.colsPerTile) | 0;
    this.#layerTouch[layer] = ++this.#clock;
  }

  range() {
    if (this.#oldest < 0) return null;
    return { oldest: this.#oldest, newest: this.#newest, count: this.#newest - this.#oldest + 1 };
  }

  validFromSeq() {
    return this.#validFrom;
  }

  isResident(colSeq) {
    return this.#oldest >= 0 && colSeq >= this.#oldest && colSeq <= this.#newest;
  }

  lruLayerOrder() {
    return Array.from({ length: this.layers }, (_, i) => i).sort(
      (a, b) => this.#layerTouch[a] - this.#layerTouch[b],
    );
  }

  reset() {
    this.#oldest = -1;
    this.#newest = -1;
    this.#validFrom = -1;
    this.#clock = 0;
    this.#layerTouch.fill(0);
  }
}

export class TileRing {
  colsPerTile = COLS_PER_TILE;
  #residency;
  #scratch;
  #zeroScratch = null;

  constructor(gl, rows, layers) {
    if (rows <= 0 || layers <= 0) {
      throw new Error(`flowmap/tileRing: rows and layers must be > 0 (got ${rows}, ${layers})`);
    }
    this.gl = gl;
    this.rows = rows;
    this.layers = layers;
    this.capacityCols = this.colsPerTile * layers;
    this.geometry = new ColumnGeometry(gl, this.colsPerTile, layers);
    this.#residency = new Residency(this.capacityCols, this.colsPerTile, layers);
    this.#scratch = new Float32Array(rows * 2);

    const tex = gl.createTexture();
    if (!tex) throw new Error('flowmap/tileRing: gl.createTexture returned null');
    this.texture = tex;

    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RG32F, this.colsPerTile, rows, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    checkGLError(gl, 'TileRing.alloc');
  }

  locate(colSeq) {
    const slot = ((colSeq % this.capacityCols) + this.capacityCols) % this.capacityCols;
    return { layer: (slot / this.colsPerTile) | 0, x: slot % this.colsPerTile };
  }

  append(colSeq, _epoch, bid, ask, rows, gapZeroed = false) {
    if (rows !== this.rows) {
      throw new Error(`flowmap/tileRing: append rows ${rows} ≠ ring rows ${this.rows}`);
    }
    if (bid.length !== rows) {
      throw new Error(`flowmap/tileRing: bid length ${bid.length} ≠ rows ${rows}`);
    }
    if (ask !== null && ask.length !== rows) {
      throw new Error(`flowmap/tileRing: ask length ${ask.length} ≠ rows ${rows}`);
    }

    const rg = this.#scratch;
    if (ask !== null) {
      for (let r = 0; r < rows; r++) {
        rg[r * 2] = bid[r];
        rg[r * 2 + 1] = ask[r];
      }
    } else {
      for (let r = 0; r < rows; r++) {
        rg[r * 2] = bid[r];
        rg[r * 2 + 1] = 0;
      }
    }

    const { layer, x } = this.locate(colSeq);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage3D(
      gl.TEXTURE_2D_ARRAY,
      0,
      x,
      0,
      layer,
      1,
      rows,
      1,
      gl.RG,
      gl.FLOAT,
      rg,
    );
    checkGLError(gl, 'TileRing.append', true);

    this.#residency.note(colSeq, gapZeroed);
  }

  zeroColumns(lo, hi) {
    if (hi < lo) return;
    const gl = this.gl;
    if (this.#zeroScratch === null) this.#zeroScratch = new Float32Array(this.rows * 2);
    const zeros = this.#zeroScratch;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (let c = lo; c <= hi; c++) {
      const { layer, x } = this.locate(c);
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY,
        0,
        x,
        0,
        layer,
        1,
        this.rows,
        1,
        gl.RG,
        gl.FLOAT,
        zeros,
      );
    }
    checkGLError(gl, 'TileRing.zeroColumns', true);
  }

  residentRange() {
    return this.#residency.range();
  }

  isResidentFullRes(colSeq) {
    return this.#residency.isResident(colSeq);
  }

  validFromSeq() {
    return this.#residency.validFromSeq();
  }

  get budgetCols() {
    return this.capacityCols;
  }

  fullResBytes() {
    return fullResRingBytes(this.capacityCols, this.rows);
  }

  lruLayerOrder() {
    return this.#residency.lruLayerOrder();
  }

  dispose() {
    this.geometry.dispose();
    this.gl.deleteTexture(this.texture);
  }
}
