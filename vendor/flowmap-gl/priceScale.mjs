/**
 * Price↔row scale — the map between a grid row and a price.
 *
 *   rows [0, dnRows)                 lower LOG wing  — geometric, loPrice → coreLo
 *   rows [dnRows, dnRows+coreRows)   linear CORE     — coreP0 + (row−dnRows)·coreStep
 *   rows [dnRows+coreRows, rows)     upper LOG wing  — geometric, coreHi → hiPrice
 */

/** Top of the linear core (price at row `dnRows + coreRows`). */
export function coreHiPrice(s) {
  return s.coreP0 + s.coreRows * s.coreStep;
}

/** Rows in the upper log wing. May be 0 (no upper wing). */
export function upperRows(s) {
  return Math.max(0, s.rows - s.dnRows - s.coreRows);
}

/**
 * Whether a hybrid scale is well-formed. A malformed one (a non-positive
 * `loPrice`, an inverted wing, a zero core) would produce NaN or a
 * non-monotone map, which would silently scatter liquidity across the grid —
 * so callers degrade to the linear branch instead of trusting it.
 */
export function isUsableHybrid(s) {
  const hi = coreHiPrice(s);
  return (
    Number.isFinite(s.loPrice) &&
    s.loPrice > 0 &&
    Number.isFinite(s.coreP0) &&
    Number.isFinite(s.coreStep) &&
    s.coreStep > 0 &&
    s.coreRows >= 1 &&
    s.dnRows >= 0 &&
    s.rows >= s.dnRows + s.coreRows &&
    s.coreP0 > s.loPrice &&
    (upperRows(s) === 0 || (Number.isFinite(s.hiPrice) && s.hiPrice > hi))
  );
}

/**
 * Price at a (fractional) row. Total and monotonically increasing across the
 * whole domain, including outside `[0, rows]` — both wings extrapolate
 * geometrically rather than clamping.
 */
export function rowToPrice(s, row) {
  if (s.kind === 'linear') return s.p0 + row * s.step;
  if (!isUsableHybrid(s)) return Number.NaN;

  const coreLo = s.coreP0;
  const coreHi = coreHiPrice(s);
  const coreEnd = s.dnRows + s.coreRows;

  if (row >= s.dnRows && row <= coreEnd) {
    return coreLo + (row - s.dnRows) * s.coreStep;
  }
  if (row < s.dnRows) {
    if (s.dnRows <= 0) return coreLo * Math.exp((row - s.dnRows) * (s.coreStep / coreLo));
    return coreLo * Math.exp(((row - s.dnRows) / s.dnRows) * Math.log(coreLo / s.loPrice));
  }
  const up = upperRows(s);
  if (up <= 0) return coreHi * Math.exp((row - coreEnd) * (s.coreStep / coreHi));
  return coreHi * Math.exp(((row - coreEnd) / up) * Math.log(s.hiPrice / coreHi));
}

/**
 * Row carrying a price — the exact inverse of {@link rowToPrice}. Returns NaN
 * for a non-positive price on a hybrid scale.
 */
export function priceToRow(s, price) {
  if (s.kind === 'linear') return s.step === 0 ? Number.NaN : (price - s.p0) / s.step;
  if (!isUsableHybrid(s)) return Number.NaN;
  if (!(price > 0)) return Number.NaN;

  const coreLo = s.coreP0;
  const coreHi = coreHiPrice(s);
  const coreEnd = s.dnRows + s.coreRows;

  if (price >= coreLo && price <= coreHi) {
    return s.dnRows + (price - coreLo) / s.coreStep;
  }
  if (price < coreLo) {
    if (s.dnRows <= 0) return s.dnRows + (coreLo / s.coreStep) * Math.log(price / coreLo);
    return s.dnRows * (1 + Math.log(price / coreLo) / Math.log(coreLo / s.loPrice));
  }
  const up = upperRows(s);
  if (up <= 0) return coreEnd + (coreHi / s.coreStep) * Math.log(price / coreHi);
  return coreEnd + up * (Math.log(price / coreHi) / Math.log(s.hiPrice / coreHi));
}

/** Plot real prices exactly on a hybrid axis. */
export function priceToPlotRow(s, price) {
  return priceToRow(s, price) + (s.kind === 'linear' ? 0.5 : 0);
}

/** LOCAL price height of one row at `row` — what a "tick" is worth there. */
export function stepAtRow(s, row) {
  if (s.kind === 'linear') return s.step;
  if (!isUsableHybrid(s)) return Number.NaN;
  return rowToPrice(s, row + 0.5) - rowToPrice(s, row - 0.5);
}

/** Build a hybrid scale centred on `mid`. */
export function makeHybrid(spec) {
  const { mid, rows, coreRows, coreStep, upMult, dnFloor } = spec;
  if (!Number.isFinite(mid) || mid <= 0) return null;
  if (!Number.isFinite(coreStep) || coreStep <= 0) return null;
  if (!(rows > coreRows) || coreRows < 1) return null;
  if (!(upMult > 1) || !(dnFloor > 0) || dnFloor >= 1) return null;

  const coreSpan = coreRows * coreStep;
  const coreP0 = mid - coreSpan / 2;
  const coreHi = coreP0 + coreSpan;
  const loPrice = mid * dnFloor;
  const hiPrice = mid * upMult;
  if (!(loPrice > 0) || loPrice >= coreP0 || hiPrice <= coreHi) return null;

  const logDn = Math.log(coreP0 / loPrice);
  const logUp = Math.log(hiPrice / coreHi);
  if (!(logDn > 0) || !(logUp > 0)) return null;

  const wing = rows - coreRows;
  let dnRows = Math.round((wing * logDn) / (logDn + logUp));
  dnRows = Math.min(wing - 1, Math.max(1, dnRows));

  const scale = {
    kind: 'hybrid',
    rows,
    dnRows,
    coreRows,
    coreP0,
    coreStep,
    loPrice,
    hiPrice,
  };
  return isUsableHybrid(scale) ? scale : null;
}

/** Wire discriminator for the hybrid scale (mirrors the server's SCALE_HYBRID). */
export const SCALE_KIND_HYBRID = 1;

/** The scale an epoch denotes — the single place the compatibility rule lives. */
export function scaleFromEpoch(ep) {
  const linear = {
    kind: 'linear',
    p0: ep.p0,
    step: ep.tick * ep.tick_multiple,
    rows: ep.rows,
  };
  if (ep.scale_kind !== SCALE_KIND_HYBRID) return linear;
  const hybrid = {
    kind: 'hybrid',
    rows: ep.rows,
    dnRows: ep.dn_rows ?? 0,
    coreRows: ep.core_rows ?? 0,
    coreP0: ep.core_p0 ?? 0,
    coreStep: ep.core_step ?? 0,
    loPrice: ep.lo_price ?? 0,
    hiPrice: ep.hi_price ?? 0,
  };
  return isUsableHybrid(hybrid) ? hybrid : linear;
}
