/**
 * 메인 차트 배경용 호가 유동성 "열선" 렌더러.
 *
 * 화면 x 를 고정 폭(기본 2 CSS px)의 시간 칸으로 나누고, 각 칸에 실제로 관측된 호가 컬럼만 칠한다.
 * 봉 폭과 무관하게 시간 위치가 맞고, 관측 간격 안에서는 마지막 상태를 이어 그려 가로 띠가 끊기지 않는다.
 * 관측 간격을 크게 넘는 공백(앱 종료 등)에는 관측 컬럼을 이어 그리지 않는다. 수집하지 않은 구간(최초 수집 전,
 * 그리고 저장해 둔 이전 수집분과 지금 수집분 사이)은 선택 시 "현재 호가"를 옅게 연장한다.
 * 첫 관측 앞만 연장하면, 히트맵을 다시 켰을 때 오래된 저장분 하나 때문에 그 뒤 구간의 배경이 통째로 사라진다.
 */

export const FIELD_BIN_CSS_PX = 2;
export const FIELD_MIN_HOLD_MS = 90_000;
export const FIELD_MAX_HOLD_MS = 30 * 60_000;
export const FIELD_CURRENT_BOOK_ALPHA = 0.4;
const MAX_SAMPLES_PER_BIN = 4;
const MAX_SCALE_COLUMNS = 40;

// [위치, r, g, b, alpha]. 약한 잔량은 남색/청록, 강한 벽은 노랑/주황/빨강.
export const FIELD_STOPS = Object.freeze([
  [0.0, 9, 32, 46, 0.62],
  [0.2, 12, 52, 82, 0.72],
  [0.42, 8, 90, 134, 0.8],
  [0.6, 10, 142, 178, 0.84],
  [0.7, 112, 178, 170, 0.86],
  [0.79, 236, 208, 58, 0.9],
  [0.89, 250, 128, 26, 0.93],
  [1.0, 226, 24, 40, 0.96],
]);

// 분위수 위치 → 팔레트 위치. 상위 약 7%만 따뜻한 색, 상위 1% 안팎이 빨강.
const SCALE_ANCHORS = Object.freeze([
  [0.05, 0.06],
  [0.5, 0.26],
  [0.8, 0.46],
  [0.93, 0.66],
  [0.975, 0.82],
  [0.995, 1.0],
]);
// 평평한 호가가 전부 벽처럼 칠해지지 않도록, 따뜻한 색은 중앙값 대비 최소 배수를 요구한다.
const MIN_RATIO_TO_MEDIAN = Object.freeze([0, 1, 1.25, 1.8, 2.5, 3.5]);

export function buildFieldPalette(stops = FIELD_STOPS, alphaScale = 1) {
  const abgr = new Uint32Array(256);
  // 0 은 "호가 없음" (투명). 유효 잔량 단계 1..255 만 팔레트 스톱에 매핑한다.
  abgr[0] = 0;
  for (let i = 1; i < 256; i++) {
    const x = (i - 1) / 254;
    let k = 0;
    while (k < stops.length - 2 && x > stops[k + 1][0]) k++;
    const lo = stops[k];
    const hi = stops[k + 1];
    const f = Math.min(1, Math.max(0, (x - lo[0]) / (hi[0] - lo[0] || 1)));
    const mix = (n, fallback) => {
      const a = lo[n] ?? fallback;
      const b = hi[n] ?? fallback;
      return a + (b - a) * f;
    };
    const alpha = Math.min(1, Math.max(0, mix(4, 0.62 + 0.34 * x) * alphaScale));
    abgr[i] = ((Math.round(alpha * 255) << 24)
      | (Math.round(mix(3, 0)) << 16)
      | (Math.round(mix(2, 0)) << 8)
      | Math.round(mix(1, 0))) >>> 0;
  }
  return abgr;
}

function lowerBound(cols, targetMs) {
  let lo = 0;
  let hi = cols.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cols[mid].observed < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * 컬럼 i 의 상태를 다음 관측 없이 얼마나 이어 그려도 되는지(ms).
 * 직전 두 간격 중 작은 값을 관측 주기로 보아, 앱이 꺼져 있던 공백이 주기로 오인되지 않게 한다.
 */
export function columnHoldMs(cols, i) {
  const a = i > 0 ? cols[i].observed - cols[i - 1].observed : Infinity;
  const b = i > 1 ? cols[i - 1].observed - cols[i - 2].observed : a;
  const next = i + 2 < cols.length ? cols[i + 2].observed - cols[i + 1].observed : Infinity;
  const prevStep = Math.min(a, b);
  const step = Number.isFinite(prevStep) ? prevStep : next;
  if (!Number.isFinite(step)) return FIELD_MIN_HOLD_MS;
  return Math.min(FIELD_MAX_HOLD_MS, Math.max(FIELD_MIN_HOLD_MS, step * 2.5));
}

/**
 * 할당 없이 시간 칸 [t0, t1) 의 컬럼 인덱스를 outBuf(Int32Array(4)) 에 쓰고 개수를 반환한다.
 */
function selectBinColumnsInto(cols, t0, t1, outBuf) {
  if (!cols.length || !(t1 > t0)) return 0;
  const i0 = lowerBound(cols, t0);
  const i1 = lowerBound(cols, t1);
  const count = i1 - i0;
  if (count <= 0) {
    const p = i0 - 1;
    if (p < 0) return 0;
    if (t0 - cols[p].observed <= columnHoldMs(cols, p)) {
      outBuf[0] = p;
      return 1;
    }
    return 0;
  }
  const n = count < MAX_SAMPLES_PER_BIN ? count : MAX_SAMPLES_PER_BIN;
  for (let s = 0; s < n; s++) {
    outBuf[s] = i1 - 1 - Math.floor((s * count) / n);
  }
  return n;
}

/**
 * 시간 칸 [t0, t1) 에 칠할 컬럼 인덱스를 고른다. 관측이 없으면 유효 시간 안의 직전 컬럼.
 * @returns {number[]}
 */
export function selectBinColumns(cols, t0, t1) {
  const buf = new Int32Array(MAX_SAMPLES_PER_BIN);
  const n = selectBinColumnsInto(cols, t0, t1, buf);
  if (n === 0) return [];
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = buf[i];
  return out;
}

function columnBucket(col, fallback) {
  return Number(col?.bucket) > 0 ? Number(col.bucket) : fallback;
}

function resolveBand(col) {
  const hasFar = Boolean(col?.far && col.far.step > 0 && (col.far.bids?.length || col.far.asks?.length));
  const hasNear = Boolean(col?.v && col.v.length > 0);
  if (hasNear) {
    if (hasFar) return col.far;
    return col.wide && col.wide.step > 0 ? col.wide : null;
  }
  if (col?.wide && col.wide.step > 0) return col.wide;
  return hasFar ? col.far : null;
}

function quantile(sorted, p) {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function buildAnchors(samples, useLog) {
  if (!samples.length) return null;
  const sorted = Float64Array.from(samples);
  sorted.sort();
  const median = quantile(sorted, 0.5);
  const xs = [];
  const ys = [];
  for (let i = 0; i < SCALE_ANCHORS.length; i++) {
    const [p, y] = SCALE_ANCHORS[i];
    let q = quantile(sorted, p);
    if (MIN_RATIO_TO_MEDIAN[i] > 1) q = Math.max(q, median * MIN_RATIO_TO_MEDIAN[i]);
    let x = useLog ? Math.log1p(q) : q;
    if (i > 0 && !(x > xs[i - 1])) x = xs[i - 1] + Math.max(1e-9, Math.abs(xs[i - 1]) * 1e-6);
    xs.push(x);
    ys.push(y);
  }
  return { xs, ys, useLog };
}

/**
 * 두 스케일의 앵커가 의미 있게 달라졌는지 비교(기본 3% 이상 변동 시 true).
 */
export function fieldScaleChanged(a, b, relTol = 0.03) {
  if (a === b) return false;
  if (!a || !b) return true;
  const diffSide = (sa, sb) => {
    if (sa === sb) return false;
    if (!sa || !sb) return true;
    if (sa.useLog !== sb.useLog || sa.xs.length !== sb.xs.length) return true;
    for (let i = 0; i < sa.xs.length; i++) {
      const denom = Math.max(1e-6, Math.abs(sa.xs[i]), Math.abs(sb.xs[i]));
      if (Math.abs(sa.xs[i] - sb.xs[i]) / denom > relTol) return true;
    }
    return false;
  };
  return diffSide(a.near, b.near) || diffSide(a.far, b.far);
}

/**
 * 보이는 가격 범위의 잔량 분포로 near/far 두 스케일을 만든다.
 */
export function computeFieldScale(cols, { startIdx = 0, endIdx = cols.length - 1, bucket = 1, priceMin = -Infinity, priceMax = Infinity, logScale = true } = {}) {
  const near = [];
  const far = [];
  const span = endIdx - startIdx;
  const n = Math.min(MAX_SCALE_COLUMNS, span + 1);
  for (let s = 0; s < n; s++) {
    const col = cols[n > 1 ? startIdx + Math.round((s * span) / (n - 1)) : endIdx];
    if (!col) continue;
    const b = columnBucket(col, bucket);
    const v = col.v;
    if (v && v.length) {
      const kb = col.kb | 0;
      const from = Number.isFinite(priceMin) ? Math.max(0, Math.floor(priceMin / b) - kb - 1) : 0;
      const to = Number.isFinite(priceMax) ? Math.min(v.length, Math.ceil(priceMax / b) - kb + 1) : v.length;
      for (let i = from; i < to; i++) {
        const val = v[i];
        if (val > 0) near.push(val);
      }
    }
    const band = resolveBand(col);
    if (band) {
      const step = band.step;
      const bids = band.bids;
      if (Array.isArray(bids)) {
        for (let i = 0; i < bids.length; i++) {
          const entry = bids[i];
          const p = entry?.[0] * step;
          if (entry?.[1] > 0 && p + step >= priceMin && p <= priceMax) far.push(entry[1]);
        }
      }
      const asks = band.asks;
      if (Array.isArray(asks)) {
        for (let i = 0; i < asks.length; i++) {
          const entry = asks[i];
          const p = entry?.[0] * step;
          if (entry?.[1] > 0 && p + step >= priceMin && p <= priceMax) far.push(entry[1]);
        }
      }
    }
  }
  const useLog = logScale !== false;
  const nearScale = buildAnchors(near, useLog);
  const farScale = far.length >= 8 ? buildAnchors(far, useLog) : null;
  return { near: nearScale ?? farScale, far: farScale ?? nearScale };
}

/**
 * 잔량 → 팔레트 단계(1..255). 0 은 "호가 없음".
 */
export function volumeToFieldStep(vol, anchors, { gain = 1, gamma = 0.85, lowT = 0, highT = 1 } = {}) {
  if (!(vol > 0) || !anchors) return 0;
  const { xs, ys, useLog } = anchors;
  const x = useLog ? Math.log1p(vol) : vol;
  const last = xs.length - 1;
  let t;
  if (x <= xs[0]) {
    t = xs[0] > 0 ? (ys[0] * Math.max(0, x)) / xs[0] : ys[0];
  } else if (x >= xs[last]) {
    t = ys[last];
  } else {
    let k = 0;
    while (x > xs[k + 1]) k++;
    t = ys[k] + ((ys[k + 1] - ys[k]) * (x - xs[k])) / (xs[k + 1] - xs[k]);
  }
  t = Math.min(1, t * gain);
  if (lowT > 0 || highT < 1) {
    if (t < lowT) return 0;
    t = t >= highT ? 1 : (t - lowT) / Math.max(1e-6, highT - lowT);
  }
  if (gamma !== 0.85) t = Math.pow(t, gamma / 0.85);
  return Math.max(1, Math.min(255, Math.round(t * 255)));
}

function makeYMapper(priceToY, p0, p1, dpr) {
  const y0 = priceToY(p0);
  const y1 = priceToY(p1);
  const ym = priceToY((p0 + p1) / 2);
  if (Number.isFinite(y0) && Number.isFinite(y1) && Number.isFinite(ym) && p1 !== p0
    && Math.abs((y0 + y1) / 2 - ym) < 0.25) {
    const slope = (y1 - y0) / (p1 - p0);
    return { isLinear: true, y0, p0, slope, dpr, fn: null };
  }
  const cache = new Map();
  const fn = (p) => {
    let y = cache.get(p);
    if (y === undefined) {
      y = priceToY(p);
      cache.set(p, y);
    }
    return y;
  };
  return { isLinear: false, y0: 0, p0: 0, slope: 0, dpr, fn };
}

function fastVolStep(vol, xs, ys, last, useLog, gain, hasCutoff, lowT, highT, invCutoffSpan, hasGamma, gammaExp) {
  const x = useLog ? Math.log1p(vol) : vol;
  let t;
  if (x <= xs[0]) {
    t = xs[0] > 0 ? (ys[0] * (x > 0 ? x : 0)) / xs[0] : ys[0];
  } else if (x >= xs[last]) {
    t = ys[last];
  } else {
    let k = 0;
    while (x > xs[k + 1]) k++;
    t = ys[k] + ((ys[k + 1] - ys[k]) * (x - xs[k])) / (xs[k + 1] - xs[k]);
  }
  t = t * gain;
  if (t > 1) t = 1;
  if (hasCutoff) {
    if (t < lowT) return 0;
    t = t >= highT ? 1 : (t - lowT) * invCutoffSpan;
  }
  if (hasGamma) t = Math.pow(t, gammaExp);
  const s = (t * 255 + 0.5) | 0;
  return s < 1 ? 1 : (s > 255 ? 255 : s);
}

/** 한 컬럼을 세로 단계 버퍼에 최대값으로 합친다(큰 벽이 약한 이웃에 덮이지 않음). */
function paintColumn(steps, col, args) {
  const height = steps.length;
  const {
    yMapper, dpr, bucket, scale, priceMin, priceMax,
    gain, hasCutoff, lowT, highT, invCutoffSpan, hasGamma, gammaExp,
  } = args;
  const isLinear = yMapper.isLinear;
  const y0 = yMapper.y0;
  const p0 = yMapper.p0;
  const slope = yMapper.slope;
  const yFn = yMapper.fn;

  const v = col.v;
  const b = columnBucket(col, bucket);
  let nearLow = NaN;
  let nearHigh = NaN;
  if (v && v.length) {
    const kb = col.kb | 0;
    nearLow = kb * b;
    nearHigh = (kb + v.length) * b;
    const from = Number.isFinite(priceMin) ? Math.max(0, Math.floor(priceMin / b) - kb - 1) : 0;
    const to = Number.isFinite(priceMax) ? Math.min(v.length, Math.ceil(priceMax / b) - kb + 1) : v.length;
    const nearAnchors = scale.near;
    if (nearAnchors) {
      const { xs, ys, useLog } = nearAnchors;
      const last = xs.length - 1;
      for (let i = from; i < to; i++) {
        const vol = v[i];
        if (!(vol > 0)) continue;
        const step = fastVolStep(vol, xs, ys, last, useLog, gain, hasCutoff, lowT, highT, invCutoffSpan, hasGamma, gammaExp);
        if (step <= 0) continue;
        const pLow = (kb + i) * b;
        const pHigh = (kb + i + 1) * b;
        const ya = (isLinear ? (y0 + (pHigh - p0) * slope) : yFn(pHigh)) * dpr;
        const yb = (isLinear ? (y0 + (pLow - p0) * slope) : yFn(pLow)) * dpr;
        let top = Math.floor((ya < yb ? ya : yb) + 0.5);
        let bottom = Math.floor((ya > yb ? ya : yb) + 0.5);
        if (bottom <= top) bottom = top + 1;
        if (step >= 190 && bottom - top < 2) top -= 1;
        if (top < 0) top = 0;
        if (bottom > height) bottom = height;
        for (let y = top; y < bottom; y++) {
          if (step > steps[y]) steps[y] = step;
        }
      }
    }
  }
  const band = resolveBand(col);
  if (band && scale.far) {
    const bandStep = band.step;
    const { xs, ys, useLog } = scale.far;
    const last = xs.length - 1;
    for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
      const list = sideIdx === 0 ? band.bids : band.asks;
      if (!Array.isArray(list)) continue;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (!entry) continue;
        const vol = entry[1];
        if (!(vol > 0)) continue;
        const low = entry[0] * bandStep;
        const high = low + bandStep;
        if (high < priceMin || low > priceMax) continue;
        if (high > nearLow && low < nearHigh) continue;
        const step = fastVolStep(vol, xs, ys, last, useLog, gain, hasCutoff, lowT, highT, invCutoffSpan, hasGamma, gammaExp);
        if (step <= 0) continue;
        const ya = (isLinear ? (y0 + (high - p0) * slope) : yFn(high)) * dpr;
        const yb = (isLinear ? (y0 + (low - p0) * slope) : yFn(low)) * dpr;
        let top = Math.floor((ya < yb ? ya : yb) + 0.5);
        let bottom = Math.floor((ya > yb ? ya : yb) + 0.5);
        if (bottom <= top) bottom = top + 1;
        if (step >= 190 && bottom - top < 2) top -= 1;
        if (top < 0) top = 0;
        if (bottom > height) bottom = height;
        for (let y = top; y < bottom; y++) {
          if (step > steps[y]) steps[y] = step;
        }
      }
    }
  }
}

/** 화면 x → 시각(ms). 마지막 봉 구간 오른쪽은 Infinity. */
export function createXToTime(bars, timeScale, barSpacing, defaultDurSec, refIdx) {
  const refCenter = timeScale.indexToX(refIdx);
  if (!Number.isFinite(refCenter) || !(barSpacing > 0)) return () => NaN;
  const refLeft = refCenter - barSpacing / 2;
  return (x) => {
    const pos = refIdx + (x - refLeft) / barSpacing;
    if (pos >= bars.length) return Infinity;
    const i = Math.max(0, Math.floor(pos));
    const bar = bars[i];
    const nextTime = i + 1 < bars.length ? bars[i + 1].time : bar.time + defaultDurSec;
    const dur = nextTime > bar.time ? nextTime - bar.time : defaultDurSec;
    return (bar.time + (pos - i) * dur) * 1000;
  };
}

// 0=empty, 1=history, 2=current, 3=live
const KIND_EMPTY = 0;
const KIND_HISTORY = 1;
const KIND_CURRENT = 2;
const KIND_LIVE = 3;

function sameBinSpec(kindA, countA, bufA, kindB, countB, bufB) {
  if (kindA !== kindB) return false;
  if (kindA !== KIND_HISTORY) return true;
  if (countA !== countB) return false;
  for (let i = 0; i < countA; i++) {
    if (bufA[i] !== bufB[i]) return false;
  }
  return true;
}

/**
 * 열선 필드를 imageData(가로 = 시간 칸, 세로 = 장치 픽셀)에 그린다.
 * `dirtyRanges` 를 넘기면 지정된 [startBin, endBin) 구간만 증분 갱신해 라이브 틱 프레임 시간을 줄인다.
 *
 * @returns {{ historyBins: number, currentBins: number, liveBins: number, paintedRows: number, currentRightX: number, liveStartBin: number, dirtyBinsPainted: number }}
 */
export function renderHeatmapField(imageData, {
  columns,
  currentColumn = null,
  bucket,
  xToTime,
  priceToY,
  priceMin,
  priceMax,
  binCssPx = FIELD_BIN_CSS_PX,
  dpr = 1,
  scale,
  palette,
  currentPalette,
  mapping,
  showCurrentBook = true,
  lastBarStartMs = NaN,
  stepsBuffer = null,
  dirtyRanges = null,
}) {
  const width = imageData.width;
  const height = imageData.height;
  const pixels = new Uint32Array(imageData.data.buffer, imageData.data.byteOffset, width * height);
  const isPartial = Array.isArray(dirtyRanges) && dirtyRanges.length > 0;
  if (!isPartial) {
    pixels.fill(0);
  }
  const stats = {
    historyBins: 0,
    currentBins: 0,
    liveBins: 0,
    paintedRows: 0,
    currentRightX: 0,
    currentRanges: [],
    liveStartBin: width,
    dirtyBinsPainted: 0,
  };
  if (!scale?.near || !(priceMax > priceMin)) return stats;

  const yMapper = makeYMapper(priceToY, priceMin, priceMax, dpr);
  const steps = stepsBuffer instanceof Uint8Array && stepsBuffer.length === height
    ? stepsBuffer
    : new Uint8Array(height);
  const gain = mapping?.gain ?? 1;
  const gamma = mapping?.gamma ?? 0.85;
  const lowT = mapping?.lowT ?? 0;
  const highT = mapping?.highT ?? 1;
  const hasCutoff = lowT > 0 || highT < 1;
  const invCutoffSpan = hasCutoff ? 1 / Math.max(1e-6, highT - lowT) : 1;
  const hasGamma = gamma !== 0.85;
  const gammaExp = hasGamma ? gamma / 0.85 : 1;
  const paintArgs = {
    yMapper, dpr, bucket, scale, priceMin, priceMax,
    gain, hasCutoff, lowT, highT, invCutoffSpan, hasGamma, gammaExp,
  };
  const cols = columns;
  const lastIdx = cols.length - 1;
  const latest = lastIdx >= 0 ? cols[lastIdx] : currentColumn;
  const firstObserved = lastIdx >= 0 ? cols[0].observed : Infinity;
  // 마지막 관측이 현재 봉에 닿아 있을 때만 오른쪽 여백을 "지금의 호가"로 채운다.
  const latestIsLive = Boolean(latest) && (
    lastIdx < 0 || !Number.isFinite(lastBarStartMs) || latest.observed >= lastBarStartMs - columnHoldMs(cols, lastIdx)
  );

  const curPicked = new Int32Array(MAX_SAMPLES_PER_BIN);
  const runPicked = new Int32Array(MAX_SAMPLES_PER_BIN);
  const ranges = isPartial ? dirtyRanges : [[0, width]];

  // 최신 호가(current/live) 단계 버퍼는 한 프레임 안에서 최대 1회만 계산한다.
  let latestSteps = null;
  let latestPainted = 0;
  const getLatestSteps = () => {
    if (latestSteps !== null) return latestSteps;
    steps.fill(0);
    if (latest) paintColumn(steps, latest, paintArgs);
    latestSteps = new Uint8Array(steps);
    let p = 0;
    for (let y = 0; y < height; y++) {
      if (latestSteps[y] > 0) p++;
    }
    latestPainted = p;
    return latestSteps;
  };

  const flushRun = (runKind, runCount, runStart, runEnd) => {
    if (runEnd <= runStart) return;
    if (runKind === KIND_EMPTY) {
      if (isPartial) {
        for (let y = 0, rowOff = 0; y < height; y++, rowOff += width) {
          pixels.fill(0, rowOff + runStart, rowOff + runEnd);
        }
      }
      return;
    }

    let srcSteps;
    let painted = 0;
    if (runKind === KIND_HISTORY) {
      steps.fill(0);
      for (let s = 0; s < runCount; s++) {
        paintColumn(steps, cols[runPicked[s]], paintArgs);
      }
      srcSteps = steps;
    } else {
      srcSteps = getLatestSteps();
      painted = latestPainted;
    }

    const lut = runKind === KIND_CURRENT ? currentPalette : palette;
    const runLen = runEnd - runStart;
    if (runLen === 1) {
      if (runKind === KIND_HISTORY) {
        for (let y = 0, idx = runStart; y < height; y++, idx += width) {
          const st = srcSteps[y];
          if (st > 0) {
            painted++;
            pixels[idx] = lut[st];
          } else if (isPartial) {
            pixels[idx] = 0;
          }
        }
      } else {
        for (let y = 0, idx = runStart; y < height; y++, idx += width) {
          const st = srcSteps[y];
          if (st > 0) {
            pixels[idx] = lut[st];
          } else if (isPartial) {
            pixels[idx] = 0;
          }
        }
      }
    } else if (runLen <= 8) {
      if (runKind === KIND_HISTORY) {
        for (let y = 0, rowOff = 0; y < height; y++, rowOff += width) {
          const st = srcSteps[y];
          if (st > 0) {
            painted++;
            const c = lut[st];
            for (let x = rowOff + runStart, xEnd = rowOff + runEnd; x < xEnd; x++) pixels[x] = c;
          } else if (isPartial) {
            for (let x = rowOff + runStart, xEnd = rowOff + runEnd; x < xEnd; x++) pixels[x] = 0;
          }
        }
      } else {
        for (let y = 0, rowOff = 0; y < height; y++, rowOff += width) {
          const st = srcSteps[y];
          if (st > 0) {
            const c = lut[st];
            for (let x = rowOff + runStart, xEnd = rowOff + runEnd; x < xEnd; x++) pixels[x] = c;
          } else if (isPartial) {
            for (let x = rowOff + runStart, xEnd = rowOff + runEnd; x < xEnd; x++) pixels[x] = 0;
          }
        }
      }
    } else if (runKind === KIND_HISTORY) {
      for (let y = 0, rowOff = 0; y < height; y++, rowOff += width) {
        const st = srcSteps[y];
        if (st > 0) {
          painted++;
          pixels.fill(lut[st], rowOff + runStart, rowOff + runEnd);
        } else if (isPartial) {
          pixels.fill(0, rowOff + runStart, rowOff + runEnd);
        }
      }
    } else {
      for (let y = 0, rowOff = 0; y < height; y++, rowOff += width) {
        const st = srcSteps[y];
        if (st > 0) {
          pixels.fill(lut[st], rowOff + runStart, rowOff + runEnd);
        } else if (isPartial) {
          pixels.fill(0, rowOff + runStart, rowOff + runEnd);
        }
      }
    }
    if (painted > stats.paintedRows) stats.paintedRows = painted;
  };

  for (let r = 0; r < ranges.length; r++) {
    const startBin = Math.max(0, Math.min(width, ranges[r][0] | 0));
    const endBin = Math.max(startBin, Math.min(width, ranges[r][1] | 0));
    if (endBin <= startBin) continue;

    let runKind = -1;
    let runCount = 0;
    let runStart = startBin;

    for (let ix = startBin; ix < endBin; ix++) {
      stats.dirtyBinsPainted++;
      const t0 = xToTime(ix * binCssPx);
      const t1 = xToTime((ix + 1) * binCssPx);
      let kind = KIND_EMPTY;
      let pickedCount = 0;
      if (!Number.isFinite(t0) && t0 !== Infinity) {
        // 시간축 좌표를 구할 수 없는 칸은 비워 둔다.
      } else if (t0 === Infinity) {
        if (latestIsLive) kind = KIND_LIVE;
      } else if (t1 <= firstObserved) {
        if (showCurrentBook && latest) kind = KIND_CURRENT;
      } else {
        pickedCount = selectBinColumnsInto(cols, t0, t1 === Infinity ? Number.MAX_SAFE_INTEGER : t1, curPicked);
        if (pickedCount > 0) kind = KIND_HISTORY;
        // 진행 중인 마지막 봉(예: 5분봉)의 아직 도래하지 않은 잔여 구간도 끊기지 않게 이어 그린다.
        else if (latestIsLive && latest && t0 >= latest.observed) kind = KIND_LIVE;
        // 저장분 사이의 미수집 구간도 최초 수집 전과 똑같이 옅은 현재 호가로 표시한다.
        else if (showCurrentBook && latest && t1 <= latest.observed) kind = KIND_CURRENT;
      }
      if (kind === KIND_LIVE && ix < stats.liveStartBin) stats.liveStartBin = ix;

      if (kind === KIND_HISTORY) stats.historyBins++;
      else if (kind === KIND_CURRENT) {
        stats.currentBins++;
        const rx = (ix + 1) * binCssPx;
        if (rx > stats.currentRightX) stats.currentRightX = rx;
        const lastRange = stats.currentRanges[stats.currentRanges.length - 1];
        if (lastRange && lastRange[1] === ix) lastRange[1] = ix + 1;
        else stats.currentRanges.push([ix, ix + 1]);
      } else if (kind === KIND_LIVE) {
        stats.liveBins++;
      }

      if (runKind === -1) {
        runKind = kind;
        runCount = pickedCount;
        runStart = ix;
        for (let s = 0; s < pickedCount; s++) runPicked[s] = curPicked[s];
      } else if (!sameBinSpec(runKind, runCount, runPicked, kind, pickedCount, curPicked)) {
        flushRun(runKind, runCount, runStart, ix);
        runKind = kind;
        runCount = pickedCount;
        runStart = ix;
        for (let s = 0; s < pickedCount; s++) runPicked[s] = curPicked[s];
      }
    }
    if (runKind !== -1) {
      flushRun(runKind, runCount, runStart, endBin);
    }
  }
  return stats;
}
