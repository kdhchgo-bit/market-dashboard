const DEFAULT_LADDER_WIDTH = 76;
const DEFAULT_SPLIT_LADDER_WIDTH = 136;
const COLLAPSED_LADDER_WIDTH = 20;
const MIN_LABEL_GAP_PX = 14;
const HEADER_HEIGHT = 18;
// Half a 10px label plus a small gap: label centres closer than this to the price badge would touch it.
const BADGE_LABEL_CLEARANCE_PX = 7;

const DEFAULT_PALETTE = {
  backdrop: 'rgba(13, 18, 26, 0.84)',
  headerBackdrop: 'rgba(11, 15, 23, 0.95)',
  divider: 'rgba(148, 163, 184, 0.28)',
  headerText: '#cbd5e1',
  bidBar: 'rgba(20, 184, 166, 0.55)',
  askBar: 'rgba(249, 115, 22, 0.55)',
  bidText: '#5eead4',
  askText: '#fdba74',
  svpBar: 'rgba(167, 139, 250, 0.35)',
  svpText: '#e2e8f0',
  lastPriceLine: '#facc15',
  lastPriceBg: 'rgba(250, 204, 21, 0.94)',
  lastPriceText: '#0f172a',
};

const COMPACT_PALETTE = {
  ...DEFAULT_PALETTE,
  backdrop: 'rgba(11, 16, 24, 0.72)',
  headerBackdrop: 'rgba(11, 15, 23, 0.88)',
  divider: 'rgba(148, 163, 184, 0.22)',
  bidBar: 'rgba(20, 184, 166, 0.62)',
  askBar: 'rgba(249, 115, 22, 0.62)',
  lastPriceLine: 'rgba(250, 204, 21, 0.82)',
  lastPriceBg: 'rgba(250, 204, 21, 0.90)',
};

const SVP_HEAT_STOPS = [
  [0.0, 20, 184, 166],
  [0.35, 132, 204, 22],
  [0.65, 250, 204, 21],
  [0.85, 249, 115, 22],
  [1.0, 239, 68, 68],
];

function sampleSvpHeatColor(ratio, alpha = 0.72) {
  const t = Math.max(0, Math.min(1, ratio));
  let k = 0;
  while (k < SVP_HEAT_STOPS.length - 2 && t > SVP_HEAT_STOPS[k + 1][0]) {
    k++;
  }
  const [t0, r0, g0, b0] = SVP_HEAT_STOPS[k];
  const [t1, r1, g1, b1] = SVP_HEAT_STOPS[k + 1];
  const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
  const r = Math.round(r0 + (r1 - r0) * f);
  const g = Math.round(g0 + (g1 - g0) * f);
  const b = Math.round(b0 + (b1 - b0) * f);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Round a raw step size up/down to a clean 1/2/5 * 10^n tick increment.
 * @param {number} raw
 * @returns {number}
 */
function niceStep(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const exp = Math.floor(Math.log10(raw));
  const pow = Math.pow(10, exp);
  const frac = raw / pow;
  let nice = 1;
  if (frac >= 5) nice = 5;
  else if (frac >= 1.5) nice = 2;
  return Number((nice * pow).toFixed(10));
}

/**
 * Compute an automatic price group step from valid [price, qty] levels.
 * @param {Array<[number, number]>} validLevels
 * @returns {number}
 */
function computeAutoPriceGroup(validLevels) {
  if (validLevels.length === 0) return 0;
  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < validLevels.length; i++) {
    const p = validLevels[i][0];
    if (p < minP) minP = p;
    if (p > maxP) maxP = p;
  }
  const span = maxP - minP;
  const rawStep = span > 0 ? span / 48 : Math.abs(minP) * 0.001;
  return niceStep(rawStep);
}

/**
 * Aggregate orderbook [price, qty] levels into price buckets.
 * Bids round down (`Math.floor(p / g) * g`), asks round up (`Math.ceil(p / g) * g`).
 *
 * @param {Array<[number, number]>|undefined|null} levels
 * @param {number|'auto'} [priceGroup=0]
 * @param {'bid'|'ask'} [side='bid']
 * @returns {Array<[number, number]>}
 */
export function groupOrderbookLevels(levels, priceGroup = 0, side = 'bid') {
  if (!Array.isArray(levels) || levels.length === 0) return [];

  const valid = [];
  for (let i = 0; i < levels.length; i++) {
    const entry = levels[i];
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const price = Number(entry[0]);
    const qty = Number(entry[1]);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;
    valid.push([price, qty]);
  }
  if (valid.length === 0) return [];

  const isAuto = typeof priceGroup === 'string' && priceGroup.trim().toLowerCase() === 'auto';
  const g = isAuto ? computeAutoPriceGroup(valid) : Number(priceGroup);
  if (!Number.isFinite(g) || g <= 0) {
    return valid;
  }

  const isAsk = side === 'ask';
  const buckets = new Map();
  for (let i = 0; i < valid.length; i++) {
    const [price, qty] = valid[i];
    const ratio = price / g;
    const snapped = isAsk
      ? Math.ceil(ratio - 1e-9) * g
      : Math.floor(ratio + 1e-9) * g;
    const bucketPrice = Number(snapped.toFixed(10));
    buckets.set(bucketPrice, (buckets.get(bucketPrice) || 0) + qty);
  }

  const out = Array.from(buckets.entries());
  out.sort((a, b) => (isAsk ? a[0] - b[0] : b[0] - a[0]));
  return out;
}

/**
 * Filter [price, qty] levels to within ±rangePct of lastPrice.
 * @param {Array<[number, number]>|undefined|null} levels
 * @param {number|undefined} lastPrice
 * @param {number} rangePct
 * @returns {Array<[number, number]>}
 */
function filterLevelsByRange(levels, lastPrice, rangePct) {
  if (!Array.isArray(levels) || levels.length === 0) return [];
  if (!Number.isFinite(lastPrice) || lastPrice <= 0 || !Number.isFinite(rangePct) || rangePct <= 0) {
    return levels;
  }
  const maxDiff = (lastPrice * rangePct) / 100;
  const minP = lastPrice - maxDiff;
  const maxP = lastPrice + maxDiff;
  const out = [];
  for (let i = 0; i < levels.length; i++) {
    const entry = levels[i];
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const p = Number(entry[0]);
    if (Number.isFinite(p) && p >= minP && p <= maxP) {
      out.push(entry);
    }
  }
  return out;
}

/**
 * Format orderbook quantity compactly for narrow ladder cells.
 * @param {number} qty
 * @returns {string}
 */
function formatQty(qty) {
  if (!Number.isFinite(qty) || qty <= 0) return '0';
  if (qty >= 1e6) return `${(qty / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (qty >= 1e3) return `${(qty / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  if (qty >= 100) return String(Math.round(qty));
  if (qty >= 1) return qty.toFixed(2).replace(/\.?0+$/, '');
  return qty.toFixed(4).replace(/\.?0+$/, '');
}

/**
 * Format last price label compactly.
 * @param {number} price
 * @returns {string}
 */
function formatPrice(price) {
  if (!Number.isFinite(price)) return '';
  const abs = Math.abs(price);
  if (abs >= 1000) return price.toFixed(2);
  if (abs >= 1) return price.toFixed(4).replace(/\.?0+$/, '');
  return price.toPrecision(4);
}

/**
 * Collect and project valid [price, qty] levels onto Y coordinates within the plot.
 * @param {Array<[number, number]>|undefined} levels
 * @param {(price: number) => number} priceToY
 * @param {number} plotHeight
 * @param {'bid'|'ask'} side
 * @param {number} [maxY]
 * @returns {Array<{ price: number, qty: number, y: number, side: 'bid'|'ask' }>}
 */
function projectLevels(levels, priceToY, plotHeight, side, maxY = plotHeight + 16) {
  if (!Array.isArray(levels) || levels.length === 0) return [];
  const out = [];
  for (let i = 0; i < levels.length; i++) {
    const entry = levels[i];
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const price = Number(entry[0]);
    const qty = Number(entry[1]);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || qty <= 0) continue;
    const y = priceToY(price);
    if (!Number.isFinite(y) || y < -16 || y > maxY) continue;
    out.push({ price, qty, y, side });
  }
  return out;
}

/**
 * Estimate bar height from minimum vertical spacing between projected levels.
 * @param {Array<{ y: number }>} items
 * @returns {number}
 */
function computeBarHeight(items) {
  if (items.length < 2) return 10;
  const ys = items.map((item) => item.y).sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < ys.length; i++) {
    const gap = ys[i] - ys[i - 1];
    if (gap > 0.5 && gap < minGap) minGap = gap;
  }
  if (!Number.isFinite(minGap)) return 10;
  return Math.max(2, Math.min(13, minGap * 0.82));
}

/**
 * Draw Session Volume Profile (SVP) bars and optional volume labels.
 * Uses Bookmap heat gradient + volume labels when `useHeatStyle` / `showSvpLabels` are enabled,
 * while preserving the legacy `svpColor` fill when `showHeader` is false.
 */
function drawSvpLayer(
  ctx,
  svpBuckets,
  priceToY,
  colRight,
  plotHeight,
  colWidth,
  svpColor = DEFAULT_PALETTE.svpBar,
  minY = -8,
  lastPrice,
  rangePct = 0,
  { useHeatStyle = false, showSvpLabels = false, svpTextColor = DEFAULT_PALETTE.svpText, maxY = plotHeight + 8, avoidYRange = null } = {},
) {
  if (!Array.isArray(svpBuckets) || svpBuckets.length === 0) return 0;

  const hasRange = Number.isFinite(lastPrice) && lastPrice > 0 && Number.isFinite(rangePct) && rangePct > 0;
  const maxDiff = hasRange ? (lastPrice * rangePct) / 100 : Infinity;

  const projected = [];
  let maxVol = 0;
  for (let i = 0; i < svpBuckets.length; i++) {
    const b = svpBuckets[i];
    if (!b || typeof b !== 'object') continue;
    const price = Number(b.price);
    const volume = Number(b.volume);
    if (!Number.isFinite(price) || !Number.isFinite(volume) || volume <= 0) continue;
    if (hasRange && Math.abs(price - lastPrice) > maxDiff) continue;
    const y = priceToY(price);
    if (!Number.isFinite(y) || y < minY || y > maxY) continue;
    projected.push({ y, volume });
    if (volume > maxVol) maxVol = volume;
  }

  if (projected.length === 0 || maxVol <= 0) return 0;

  const maxBarW = Math.max(4, colWidth - 4);
  const rawBarH = computeBarHeight(projected);
  const barH = useHeatStyle
    ? Math.max(3, Math.min(13, rawBarH))
    : Math.max(2, Math.min(4, rawBarH * 0.45));

  if (!useHeatStyle) {
    ctx.fillStyle = svpColor;
  }

  let count = 0;
  for (let i = 0; i < projected.length; i++) {
    const { y, volume } = projected[i];
    const ratio = volume / maxVol;
    const w = Math.max(2, ratio * maxBarW);
    if (useHeatStyle) {
      ctx.fillStyle = sampleSvpHeatColor(ratio, 0.72);
    }
    ctx.fillRect(colRight - w, y - barH / 2, w, barH);
    count++;
  }

  if (showSvpLabels && colWidth >= 34 && typeof ctx.fillText === 'function') {
    ctx.font = '10px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const sorted = projected.slice().sort((a, b) => a.y - b.y);
    let lastLabelY = -Infinity;
    for (let i = 0; i < sorted.length; i++) {
      const item = sorted[i];
      if (item.y - lastLabelY < MIN_LABEL_GAP_PX) continue;
      if (avoidYRange && item.y >= avoidYRange[0] && item.y <= avoidYRange[1]) continue;
      // SVP numbers sit on top of the bright heat bars, so outline them to keep them readable.
      if (useHeatStyle && typeof ctx.strokeText === 'function') {
        ctx.strokeStyle = 'rgba(8, 12, 20, 0.92)';
        ctx.lineWidth = 3;
        ctx.lineJoin = 'round';
        ctx.strokeText(formatQty(item.volume), colRight - 4, item.y);
      }
      ctx.fillStyle = item.volume >= maxVol * 0.85 ? '#ffffff' : svpTextColor;
      ctx.fillText(formatQty(item.volume), colRight - 4, item.y);
      lastLabelY = item.y;
      count++;
    }
  }

  return count;
}

/**
 * Draw COB | SVP column headers at the top of the ladder.
 * @returns {number} number of header labels drawn
 */
function drawLadderHeaders(ctx, x0, effWidth, colRightEdge, topY, effectiveHeight, showCob, showSvp, colors) {
  if (!showCob && !showSvp) return 0;

  ctx.fillStyle = colors.headerBackdrop;
  ctx.fillRect(x0, topY, effWidth, HEADER_HEIGHT);
  ctx.fillStyle = colors.divider;
  ctx.fillRect(x0, topY + HEADER_HEIGHT - 1, effWidth, 1);

  const midX = Math.round(x0 + effWidth / 2);
  if (showCob && showSvp) {
    ctx.fillStyle = colors.divider;
    ctx.fillRect(midX, topY, 1, Math.max(0, effectiveHeight - topY));
  }

  if (typeof ctx.fillText !== 'function') return 0;

  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colors.headerText;

  let labels = 0;
  const labelY = topY + HEADER_HEIGHT / 2;
  if (showCob && showSvp) {
    ctx.fillText('COB', x0 + (midX - x0) / 2, labelY);
    ctx.fillText('SVP', midX + (colRightEdge - midX) / 2, labelY);
    labels = 2;
  } else if (showCob) {
    ctx.fillText('COB', x0 + effWidth / 2, labelY);
    labels = 1;
  } else {
    ctx.fillText('SVP', x0 + effWidth / 2, labelY);
    labels = 1;
  }
  return labels;
}

/**
 * Render collapsed COB tab on the right margin when user collapses the ladder.
 */
function drawCollapsedLadderTab(ctx, rightEdge, plotHeight, colors, topY = 0) {
  const tabW = Math.min(COLLAPSED_LADDER_WIDTH, rightEdge);
  const availH = Math.max(24, plotHeight - topY);
  const tabH = Math.min(54, availH);
  const x0 = rightEdge - tabW;
  ctx.fillStyle = colors.headerBackdrop;
  ctx.fillRect(x0, topY, tabW, tabH);
  ctx.fillStyle = colors.divider;
  ctx.fillRect(x0, topY, 1, tabH);
  ctx.fillRect(x0, topY + tabH - 1, tabW, 1);

  if (typeof ctx.fillText === 'function') {
    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = colors.headerText;
    ctx.fillText('‹', x0 + tabW / 2, topY + 11);
    ctx.fillText('C', x0 + tabW / 2, topY + 24);
    ctx.fillText('O', x0 + tabW / 2, topY + 34);
    ctx.fillText('B', x0 + tabW / 2, topY + 44);
  }
  return 1;
}

/**
 * Render right-margin Current Order Book (COB) ladder, optional SVP bars, and last-price marker.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ bids?: Array<[number, number]>, asks?: Array<[number, number]> } | null | undefined} snapshot
 * @param {object} [options]
 * @param {(price: number) => number} options.priceToY
 * @param {number} options.plotWidth
 * @param {number} options.plotHeight
 * @param {number} [options.ladderWidth] Defaults to 136 when split COB|SVP header is shown, else 76
 * @param {number} [options.lastPrice]
 * @param {number} [options.midPrice]
 * @param {Array<{ price: number, volume: number }>} [options.svpBuckets]
 * @param {boolean} [options.showCob=true]
 * @param {boolean} [options.showSvp=true]
 * @param {boolean} [options.showSvpLabels] Draw numeric volume labels in SVP column
 * @param {number|'auto'} [options.priceGroup=0]
 * @param {number} [options.rangePct=10]
 * @param {Partial<typeof DEFAULT_PALETTE>} [options.palette]
 * @param {boolean} [options.showHeader=false]
 * @param {boolean} [options.compact=false] Use sleek translucent Bookmap/TradingView styling
 * @param {boolean} [options.collapsed=false] Render only a narrow collapsed tab at top-right
 * @param {number} [options.bottomInset=0] Reserve bottom pixels (e.g., for A/L/% scale controls)
 * @param {number} [options.rightInset=0] Optional inset from plotWidth right edge
 * @param {boolean} [options.showLastPriceBadge=true] Show compact last-price badge inside ladder
 * @param {number} [options.priceLineY] Y of the chart's own last-price line, kept clear of the badge
 * @returns {number} total count of rendered bars and labels
 */
export function drawOrderbookLadder(
  ctx,
  snapshot,
  {
    priceToY,
    plotWidth,
    plotHeight,
    ladderWidth,
    lastPrice,
    midPrice,
    svpBuckets,
    showCob = true,
    showSvp = true,
    showSvpLabels,
    priceGroup = 0,
    rangePct = 10,
    palette,
    showHeader = false,
    compact = false,
    collapsed = false,
    topInset = 0,
    bottomInset = 0,
    rightInset = 0,
    showLastPriceBadge = true,
    priceLineY,
  } = {},
) {
  if (
    !ctx ||
    typeof priceToY !== 'function' ||
    !Number.isFinite(plotWidth) ||
    !Number.isFinite(plotHeight) ||
    plotWidth <= 0 ||
    plotHeight <= 0
  ) {
    return 0;
  }

  const safeRightInset = Number.isFinite(rightInset) && rightInset > 0
    ? Math.min(rightInset, Math.max(0, plotWidth - 24))
    : 0;
  const colRightEdge = plotWidth - safeRightInset;

  const basePalette = compact ? COMPACT_PALETTE : DEFAULT_PALETTE;
  const colors = palette && typeof palette === 'object'
    ? { ...basePalette, ...palette }
    : basePalette;

  const safeTopInset = Number.isFinite(topInset) && topInset > 0
    ? Math.min(topInset, Math.max(0, plotHeight - HEADER_HEIGHT - 32))
    : 0;

  if (collapsed) {
    const hasSave = typeof ctx.save === 'function';
    if (hasSave) ctx.save();
    const drawn = drawCollapsedLadderTab(ctx, colRightEdge, plotHeight, colors, safeTopInset);
    if (hasSave && typeof ctx.restore === 'function') ctx.restore();
    return drawn;
  }

  const splitColumns = Boolean(showHeader && showCob && showSvp);
  const autoLadderW = splitColumns
    ? Math.min(DEFAULT_SPLIT_LADDER_WIDTH, Math.max(DEFAULT_LADDER_WIDTH, Math.round(colRightEdge * 0.24)))
    : DEFAULT_LADDER_WIDTH;
  const rawWidth = ladderWidth !== undefined
    ? Number(ladderWidth)
    : autoLadderW;
  if (!Number.isFinite(rawWidth) || rawWidth <= 0) return 0;

  const safeBottomInset = Number.isFinite(bottomInset) && bottomInset > 0
    ? Math.min(bottomInset, Math.max(0, plotHeight - safeTopInset - HEADER_HEIGHT - 16))
    : 0;
  const effectiveHeight = Math.max(safeTopInset + 1, plotHeight - safeBottomInset);
  const bodyH = Math.max(1, effectiveHeight - safeTopInset);

  const effWidth = Math.min(rawWidth, colRightEdge);
  const x0 = colRightEdge - effWidth;
  let drawnCount = 0;

  const hasSave = typeof ctx.save === 'function';
  if (hasSave) ctx.save();
  if (typeof ctx.beginPath === 'function' && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(x0, safeTopInset, effWidth, bodyH);
    ctx.clip();
  }

  // Semi-transparent ladder backdrop + left divider
  ctx.fillStyle = colors.backdrop;
  ctx.fillRect(x0, safeTopInset, effWidth, bodyH);
  ctx.fillStyle = colors.divider;
  ctx.fillRect(x0, safeTopInset, 1, bodyH);

  if (showHeader) {
    drawnCount += drawLadderHeaders(ctx, x0, effWidth, colRightEdge, safeTopInset, effectiveHeight, showCob, showSvp, colors);
  }

  const midX = Math.round(x0 + effWidth / 2);
  const minY = showHeader ? safeTopInset + HEADER_HEIGHT + 3 : (safeTopInset > 0 ? safeTopInset + 2 : -8);
  const maxItemY = safeBottomInset > 0 ? effectiveHeight - 4 : plotHeight + 16;

  // Place the last-price badge first so COB/SVP numbers never collide with it
  const badgeH = compact ? 14 : 15;
  let badgeY = NaN;
  let badgeAvoidRange = null;
  const preLastY = Number.isFinite(lastPrice) ? priceToY(lastPrice) : NaN;
  if (showLastPriceBadge && preLastY >= safeTopInset && preLastY <= effectiveHeight) {
    const minBadgeY = showHeader ? safeTopInset + HEADER_HEIGHT : safeTopInset;
    const maxBadgeY = Math.max(minBadgeY, effectiveHeight - badgeH - (safeBottomInset > 0 ? 2 : 0));
    const clampY = (y) => Math.max(minBadgeY, Math.min(maxBadgeY, y));
    badgeY = clampY(preLastY - badgeH / 2);
    // The chart draws its own price line over this layer; move the badge off it so the digits stay legible.
    const lineY = Number.isFinite(priceLineY) && priceLineY > badgeY - 1 && priceLineY < badgeY + badgeH + 1
      ? priceLineY
      : NaN;
    if (Number.isFinite(lineY)) {
      badgeY = lineY - badgeH - 2 >= minBadgeY ? lineY - badgeH - 2 : clampY(lineY + 2);
    }
    if (compact) {
      badgeAvoidRange = [
        Math.min(badgeY, Number.isFinite(lineY) ? lineY : badgeY) - BADGE_LABEL_CLEARANCE_PX,
        Math.max(badgeY + badgeH, Number.isFinite(lineY) ? lineY : badgeY) + BADGE_LABEL_CLEARANCE_PX,
      ];
    }
  }
  const hasCustomSvpColor = palette && typeof palette === 'object' && 'svpBar' in palette;
  const useHeatStyle = Boolean(showHeader && !hasCustomSvpColor);
  const enableSvpLabels = typeof showSvpLabels === 'boolean'
    ? showSvpLabels
    : Boolean(splitColumns && midPrice !== undefined);

  // Optional SVP bars behind COB (or in dedicated right column when header split is active)
  if (showSvp) {
    const svpRight = colRightEdge;
    const svpWidth = splitColumns ? Math.max(4, colRightEdge - midX) : effWidth;
    drawnCount += drawSvpLayer(
      ctx,
      svpBuckets,
      priceToY,
      svpRight,
      effectiveHeight,
      svpWidth,
      colors.svpBar,
      minY,
      lastPrice,
      rangePct,
      {
        useHeatStyle,
        showSvpLabels: enableSvpLabels,
        svpTextColor: colors.svpText,
        maxY: safeBottomInset > 0 ? effectiveHeight - 4 : plotHeight + 8,
        avoidYRange: badgeAvoidRange,
      },
    );
  }

  if (showCob) {
    const filteredBids = filterLevelsByRange(snapshot?.bids, lastPrice, rangePct);
    const filteredAsks = filterLevelsByRange(snapshot?.asks, lastPrice, rangePct);

    const hasGrouping =
      (typeof priceGroup === 'string' && priceGroup.trim().toLowerCase() === 'auto') ||
      (Number.isFinite(Number(priceGroup)) && Number(priceGroup) > 0);

    const groupedBids = hasGrouping ? groupOrderbookLevels(filteredBids, priceGroup, 'bid') : filteredBids;
    const groupedAsks = hasGrouping ? groupOrderbookLevels(filteredAsks, priceGroup, 'ask') : filteredAsks;

    const bids = projectLevels(groupedBids, priceToY, effectiveHeight, 'bid', maxItemY);
    const asks = projectLevels(groupedAsks, priceToY, effectiveHeight, 'ask', maxItemY);
    const allLevels = bids.concat(asks).filter((lvl) => lvl.y >= minY && lvl.y <= maxItemY);

    if (allLevels.length > 0) {
      let maxQty = 0;
      for (let i = 0; i < allLevels.length; i++) {
        if (allLevels[i].qty > maxQty) maxQty = allLevels[i].qty;
      }

      if (maxQty > 0) {
        const cobRight = splitColumns ? midX : colRightEdge;
        const cobWidth = splitColumns ? Math.max(4, midX - x0) : effWidth;
        const barHeight = computeBarHeight(allLevels);
        const maxBarW = Math.max(4, cobWidth - (compact ? 3 : 4));

        // Draw bid/ask horizontal bars
        for (let i = 0; i < allLevels.length; i++) {
          const lvl = allLevels[i];
          const barW = Math.max(2, (lvl.qty / maxQty) * maxBarW);
          ctx.fillStyle = lvl.side === 'bid' ? colors.bidBar : colors.askBar;
          ctx.fillRect(cobRight - barW, lvl.y - barHeight / 2, barW, barHeight);
          drawnCount++;
        }

        // Draw quantity labels with overlap guard
        if (typeof ctx.fillText === 'function') {
          ctx.font = compact ? '9.5px monospace' : '10px monospace';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';

          const sorted = allLevels.slice().sort((a, b) => a.y - b.y);
          let lastLabelY = -Infinity;
          for (let i = 0; i < sorted.length; i++) {
            const lvl = sorted[i];
            if (lvl.y - lastLabelY < MIN_LABEL_GAP_PX) continue;
            if (badgeAvoidRange && lvl.y >= badgeAvoidRange[0] && lvl.y <= badgeAvoidRange[1]) continue;
            ctx.fillStyle = lvl.side === 'bid' ? colors.bidText : colors.askText;
            ctx.fillText(formatQty(lvl.qty), cobRight - (compact ? 3 : 4), lvl.y);
            lastLabelY = lvl.y;
            drawnCount++;
          }
        }
      }
    }
  }

  // Last price horizontal line + optional label badge (clamped above bottomInset so it never overlaps A L %)
  if (Number.isFinite(lastPrice)) {
    const lastY = priceToY(lastPrice);
    if (Number.isFinite(lastY) && lastY >= safeTopInset && lastY <= effectiveHeight) {
      if (
        typeof ctx.beginPath === 'function' &&
        typeof ctx.moveTo === 'function' &&
        typeof ctx.lineTo === 'function' &&
        typeof ctx.stroke === 'function'
      ) {
        ctx.strokeStyle = colors.lastPriceLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0, lastY);
        ctx.lineTo(colRightEdge, lastY);
        ctx.stroke();
      } else {
        ctx.fillStyle = colors.lastPriceLine;
        ctx.fillRect(x0, lastY - 0.5, effWidth, 1);
      }

      if (showLastPriceBadge) {
        ctx.font = compact ? 'bold 9.5px monospace' : 'bold 10px monospace';
        // A long price widens the badge so its digits never spill over the neighbouring column.
        const textW = typeof ctx.measureText === 'function'
          ? Number(ctx.measureText(formatPrice(lastPrice))?.width) || 0
          : 0;
        const badgeW = Math.min(
          Math.max(splitColumns ? Math.max(46, colRightEdge - midX - 2) : Math.max(10, effWidth - 4), Math.ceil(textW) + 6),
          effWidth - 4,
        );
        const badgeX = splitColumns ? colRightEdge - badgeW - 2 : x0 + 2;
        ctx.fillStyle = colors.lastPriceBg;
        ctx.fillRect(badgeX, badgeY, badgeW, badgeH);

        if (typeof ctx.fillText === 'function') {
          ctx.fillStyle = colors.lastPriceText;
          ctx.font = compact ? 'bold 9.5px monospace' : 'bold 10px monospace';
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(formatPrice(lastPrice), colRightEdge - 4, badgeY + badgeH / 2);
        }
      }
      drawnCount++;
    }
  }

  if (hasSave && typeof ctx.restore === 'function') ctx.restore();
  return drawnCount;
}
