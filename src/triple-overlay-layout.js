export const TRIPLE_TABLES_PREF_KEY = 'marketdesk.tripleOverlay.tablesCollapsed.v1';
export const TRIPLE_MIN_CHART_HEIGHT_RATIO = 0.45;
export const TRIPLE_BOTTOM_MARGIN_PAD_PX = 20;

const DEFAULT_FP_ROW_HEIGHT = 16;
const DEFAULT_TPO_ROW_HEIGHT = 15;
const DEFAULT_TPO_SESSION_ROW_HEIGHT = 16;
const TPO_PADDING_TOP = 2;
const TPO_PADDING_BOTTOM = 4;

const COMPACT_FP_ROW_HEIGHT = 14;
const COMPACT_TPO_ROW_HEIGHT = 13;
const COMPACT_TPO_SESSION_ROW_HEIGHT = 14;

const COMPACT_FP_PRIORITY = Object.freeze([
  'volume',
  'delta',
  'cvd',
  'deltaPct',
  'askVolume',
  'bidVolume',
  'minDelta',
  'maxDelta',
  'trades',
  'cumVolume',
  'cvdRatio',
  'session',
]);

const COMPACT_TPO_PRIORITY = Object.freeze([
  'vaRange',
  'poc',
  'vah',
  'val',
  'rotationFactor',
  'volume',
  'tpoAbovePoc',
  'tpoBelowPoc',
  'hlRange',
  'totalTpo',
  'ibHigh',
  'ibLow',
  'ibRange',
]);

const KNOWN_TPO_ROW_KEYS = new Set(COMPACT_TPO_PRIORITY);

/**
 * Normalize triple-overlay summary table preference to `'auto' | 'collapsed' | 'expanded'`.
 * @param {unknown} raw
 * @returns {'auto' | 'collapsed' | 'expanded'}
 */
export function normalizeTripleOverlayTablesPref(raw) {
  if (raw === true || raw === 1) return 'collapsed';
  if (raw === false || raw === 0) return 'expanded';
  const str = String(raw ?? '').trim().toLowerCase();
  if (str === 'collapsed' || str === '1' || str === 'true') return 'collapsed';
  if (str === 'expanded' || str === '0' || str === 'false') return 'expanded';
  return 'auto';
}

/**
 * Load persisted triple-overlay summary table preference from storage.
 * @param {Storage | { getItem?: (k: string) => string | null } | null | undefined} storage
 * @returns {'auto' | 'collapsed' | 'expanded'}
 */
export function loadTripleOverlayTablesPref(storage) {
  if (!storage || typeof storage.getItem !== 'function') return 'auto';
  try {
    const raw = storage.getItem(TRIPLE_TABLES_PREF_KEY);
    return raw == null ? 'auto' : normalizeTripleOverlayTablesPref(raw);
  } catch {
    return 'auto';
  }
}

/**
 * Persist triple-overlay summary table preference to storage.
 * @param {'auto' | 'collapsed' | 'expanded' | boolean} pref
 * @param {Storage | { setItem?: (k: string, v: string) => void } | null | undefined} storage
 * @returns {'auto' | 'collapsed' | 'expanded'}
 */
export function saveTripleOverlayTablesPref(pref, storage) {
  const normalized = normalizeTripleOverlayTablesPref(pref);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(TRIPLE_TABLES_PREF_KEY, normalized);
    } catch {
      // Ignore storage write failures.
    }
  }
  return normalized;
}

/**
 * Select up to `maxCount` priority rows from `userRows`, preserving user order.
 * @param {string[]} userRows
 * @param {readonly string[]} priorityOrder
 * @param {number} maxCount
 * @returns {string[]}
 */
export function pickCompactRows(userRows, priorityOrder, maxCount) {
  if (!Array.isArray(userRows) || userRows.length === 0 || maxCount <= 0) return [];
  if (userRows.length <= maxCount) return [...userRows];
  const userSet = new Set(userRows);
  const picked = new Set();
  for (const key of priorityOrder) {
    if (picked.size >= maxCount) break;
    if (userSet.has(key)) picked.add(key);
  }
  for (const key of userRows) {
    if (picked.size >= maxCount) break;
    picked.add(key);
  }
  return userRows.filter((key) => picked.has(key));
}

function resolveTpoRowCount(tableRows) {
  if (!Array.isArray(tableRows)) return 7;
  const seen = new Set();
  for (const key of tableRows) {
    if (KNOWN_TPO_ROW_KEYS.has(key)) seen.add(key);
  }
  return seen.size;
}

/**
 * Compute TPO summary table height in CSS pixels matching `tpo.js`.
 * @param {string[]} tableRows
 * @param {{ rowHeight?: number, sessionRowHeight?: number }} [opts]
 * @returns {number}
 */
export function computeTpoTablePixelHeight(tableRows, opts = {}) {
  const rowCount = resolveTpoRowCount(tableRows);
  const rowH = Number.isFinite(opts.rowHeight) && opts.rowHeight > 0 ? opts.rowHeight : DEFAULT_TPO_ROW_HEIGHT;
  const sessH = Number.isFinite(opts.sessionRowHeight) && opts.sessionRowHeight > 0
    ? opts.sessionRowHeight
    : DEFAULT_TPO_SESSION_ROW_HEIGHT;
  return TPO_PADDING_TOP + rowCount * rowH + sessH + TPO_PADDING_BOTTOM;
}

function buildCompactTier({
  hasFootprintTable,
  rawFpRows,
  hasTpoTable,
  rawTpoRows,
  maxRowsPerTable,
}) {
  const fpRows = hasFootprintTable
    ? pickCompactRows(rawFpRows, COMPACT_FP_PRIORITY, maxRowsPerTable)
    : [];
  const fpCanvasFooterPx = fpRows.length * COMPACT_FP_ROW_HEIGHT;
  const fpPx = fpRows.length > 0 ? Math.max(20, fpCanvasFooterPx + 4) : 0;

  const tpoRows = hasTpoTable
    ? pickCompactRows(rawTpoRows, COMPACT_TPO_PRIORITY, maxRowsPerTable)
    : [];
  const tpoShowSummaryTable = Boolean(hasTpoTable && tpoRows.length > 0);
  const tpoPx = tpoShowSummaryTable
    ? computeTpoTablePixelHeight(tpoRows, {
        rowHeight: COMPACT_TPO_ROW_HEIGHT,
        sessionRowHeight: COMPACT_TPO_SESSION_ROW_HEIGHT,
      })
    : 0;

  return {
    fpTableRows: fpRows,
    fpRowHeight: COMPACT_FP_ROW_HEIGHT,
    fpCanvasFooterPx,
    fpPx,
    tpoShowSummaryTable,
    tpoTableRows: tpoRows,
    tpoRowHeight: COMPACT_TPO_ROW_HEIGHT,
    tpoSessionRowHeight: COMPACT_TPO_SESSION_ROW_HEIGHT,
    tpoPx,
    total: fpPx + tpoPx,
  };
}

/**
 * Resolve effective bottom summary table layout for a chart cell.
 * When Footprint + TPO + Heatmap are all enabled and the plot height is too tight
 * to keep >= 45% usable chart height, shrinks to compact rows or collapses tables
 * while keeping wider/taller windows untouched.
 *
 * @param {object} params
 * @returns {object}
 */
export function computeTripleOverlayBottomLayout({
  activeFootprint = false,
  activeTpo = false,
  activeHeatmap = false,
  plotHeight = 0,
  rawFpPx = 0,
  rawFpRows = [],
  rawFpRowHeight = DEFAULT_FP_ROW_HEIGHT,
  rawTpoShowTable = false,
  rawTpoPx = 0,
  rawTpoRows = [],
  rawTpoRowHeight = DEFAULT_TPO_ROW_HEIGHT,
  rawTpoSessionRowHeight = DEFAULT_TPO_SESSION_ROW_HEIGHT,
  hmPx = 0,
  pref = 'auto',
} = {}) {
  const fpActive = Boolean(activeFootprint);
  const tpoActive = Boolean(activeTpo);
  const hmActive = Boolean(activeHeatmap);
  const allThreeActive = fpActive && tpoActive && hmActive;
  const normalizedPref = normalizeTripleOverlayTablesPref(pref);

  const safeFpRows = Array.isArray(rawFpRows) ? [...rawFpRows] : [];
  const safeTpoRows = Array.isArray(rawTpoRows) ? [...rawTpoRows] : [];
  const safeRawFpPx = fpActive && Number.isFinite(rawFpPx) && rawFpPx > 0 ? rawFpPx : 0;
  const safeFpCanvasFooterPx = fpActive ? safeFpRows.length * rawFpRowHeight : 0;
  const safeRawTpoShow = Boolean(tpoActive && rawTpoShowTable);
  const safeRawTpoPx = safeRawTpoShow && Number.isFinite(rawTpoPx) && rawTpoPx > 0 ? rawTpoPx : 0;
  const safeHmPx = Number.isFinite(hmPx) && hmPx > 0 ? hmPx : 0;
  const hasPlotHeight = Number.isFinite(plotHeight) && plotHeight > 0;
  const safePlotHeight = hasPlotHeight ? plotHeight : 0;

  const maxTablesPx = hasPlotHeight
    ? Math.max(0, Math.floor(safePlotHeight * (1 - TRIPLE_MIN_CHART_HEIGHT_RATIO)) - TRIPLE_BOTTOM_MARGIN_PAD_PX - safeHmPx)
    : Infinity;

  const makeResult = ({
    mode,
    constrained,
    autoCollapsed = false,
    fpTableRows,
    fpRowHeight,
    fpCanvasFooterPx,
    fpPx,
    tpoShowSummaryTable,
    tpoTableRows,
    tpoRowHeight,
    tpoSessionRowHeight,
    tpoPx,
  }) => {
    const tablesHeightPx = fpPx + tpoPx;
    const totalBottomPx = tablesHeightPx + safeHmPx;
    const chartHeightPx = hasPlotHeight ? Math.max(0, safePlotHeight - totalBottomPx) : 0;
    const chartHeightRatio = hasPlotHeight ? chartHeightPx / safePlotHeight : 1;
    const padPx = totalBottomPx > 0 ? TRIPLE_BOTTOM_MARGIN_PAD_PX : 0;
    const usableChartRatio = hasPlotHeight
      ? Math.max(0, safePlotHeight - totalBottomPx - padPx) / safePlotHeight
      : 1;
    return {
      allThreeActive,
      activeFootprint: fpActive,
      preference: normalizedPref,
      mode,
      constrained,
      collapsed: mode === 'collapsed',
      compact: mode === 'compact',
      autoCollapsed,
      plotHeight: safePlotHeight,
      maxTablesPx,
      fpTableRows,
      fpRowHeight,
      fpCanvasFooterPx,
      fpPx,
      tpoShowSummaryTable,
      tpoTableRows,
      tpoRowHeight,
      tpoSessionRowHeight,
      tpoPx,
      hmPx: safeHmPx,
      tablesHeightPx,
      totalBottomPx,
      chartHeightPx,
      chartHeightRatio,
      usableChartRatio,
    };
  };

  const fullResult = (constrained = false) => makeResult({
    mode: 'full',
    constrained,
    fpTableRows: safeFpRows,
    fpRowHeight: rawFpRowHeight,
    fpCanvasFooterPx: safeFpCanvasFooterPx,
    fpPx: safeRawFpPx,
    tpoShowSummaryTable: safeRawTpoShow,
    tpoTableRows: safeTpoRows,
    tpoRowHeight: rawTpoRowHeight,
    tpoSessionRowHeight: rawTpoSessionRowHeight,
    tpoPx: safeRawTpoPx,
  });

  const collapsedResult = (constrained, autoCollapsed = false) => makeResult({
    mode: 'collapsed',
    constrained,
    autoCollapsed,
    fpTableRows: [],
    fpRowHeight: rawFpRowHeight,
    fpCanvasFooterPx: 0,
    fpPx: 0,
    tpoShowSummaryTable: false,
    tpoTableRows: safeTpoRows,
    tpoRowHeight: rawTpoRowHeight,
    tpoSessionRowHeight: rawTpoSessionRowHeight,
    tpoPx: 0,
  });

  if (!allThreeActive) {
    return fullResult(false);
  }

  const rawTablesPx = safeRawFpPx + safeRawTpoPx;
  const constrained = hasPlotHeight ? rawTablesPx > maxTablesPx : false;

  if (normalizedPref === 'collapsed') {
    return collapsedResult(constrained, false);
  }

  if (!hasPlotHeight || !constrained) {
    return fullResult(false);
  }

  const hasFp = safeRawFpPx > 0;
  const hasTpo = safeRawTpoPx > 0;

  for (const maxRows of [3, 2, 1]) {
    if (normalizedPref === 'auto' && maxRows < 3) {
      // Auto mode shrinks cleanly to 3 key rows when they fit; on very short cells it collapses.
      break;
    }
    const tier = buildCompactTier({
      hasFootprintTable: hasFp,
      rawFpRows: safeFpRows,
      hasTpoTable: hasTpo,
      rawTpoRows: safeTpoRows,
      maxRowsPerTable: maxRows,
    });
    if (tier.total > 0 && tier.total <= maxTablesPx) {
      return makeResult({
        mode: 'compact',
        constrained: true,
        ...tier,
      });
    }
  }

  return collapsedResult(true, normalizedPref === 'auto');
}

/**
 * Sync the per-cell expand/collapse toggle button for triple-overlay summary tables.
 * @param {HTMLButtonElement | null} btn
 * @param {ReturnType<typeof computeTripleOverlayBottomLayout>} layout
 */
export function syncTripleTablesToggleElement(btn, layout) {
  if (!btn || !layout) return;
  const show = Boolean(layout.allThreeActive);
  btn.hidden = !show;
  if (!show) return;

  const isCollapsed = Boolean(layout.collapsed);
  const isCompact = Boolean(layout.compact);
  btn.textContent = isCollapsed ? '요약표 펼치기' : '요약표 접기';
  btn.setAttribute('aria-expanded', String(!isCollapsed));
  btn.setAttribute('aria-pressed', String(isCollapsed));
  btn.dataset.mode = layout.mode;
  btn.dataset.constrained = String(Boolean(layout.constrained));
  if (layout.autoCollapsed) {
    btn.dataset.autoCollapsed = 'true';
  } else {
    delete btn.dataset.autoCollapsed;
  }

  if (layout.autoCollapsed) {
    btn.title = '차트 높이(최소 45%)를 확보하기 위해 요약표를 자동으로 접었습니다. 클릭하면 펼칩니다.';
  } else if (isCollapsed) {
    btn.title = '풋프린트·TPO 요약표가 접혀 있습니다. 클릭하면 펼칩니다.';
  } else if (isCompact) {
    btn.title = '차트 높이 확보를 위해 요약표를 축소 표시 중입니다. 클릭하면 접습니다.';
  } else {
    btn.title = '풋프린트·TPO 요약표를 접어 차트 영역을 넓힙니다.';
  }

  if (btn.style) {
    const baseBottom = 32;
    const offset = Number.isFinite(layout.totalBottomPx) && layout.totalBottomPx > 0 ? layout.totalBottomPx : 0;
    const maxBottom = layout.plotHeight > 0 ? Math.max(baseBottom, layout.plotHeight - 18) : Infinity;
    btn.style.bottom = `${Math.min(baseBottom + offset, maxBottom)}px`;
  }
}
