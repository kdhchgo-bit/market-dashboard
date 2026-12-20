import { getDrawingTool, hasDrawingTool } from 'openalgo-charts/draw';
import { getIndicatorI18n } from './indicator-i18n-catalog.js';
import { markets } from './markets.js';

/**
 * Drawing tools explicitly excluded from drawing alerts even if they expose
 * `alertValue` (e.g. `trend-angle`) or are line-like annotations.
 */
export const EXCLUDED_DRAWING_ALERT_TOOLS = new Set([
  'info-line',
  'trend-angle',
  'arrow',
]);

/**
 * Built-in drawing tools supported for chart drawing alerts:
 * 12 `alertValue` tools + `'vertical-line'` (13 total).
 */
export const SUPPORTED_DRAWING_ALERT_TOOLS = new Set([
  'trend-line',
  'ray',
  'extended-line',
  'horizontal-line',
  'horizontal-ray',
  'parallel-channel',
  'fib-retracement',
  'fib-extension',
  'fib-channel',
  'disjoint-channel',
  'flat-top-bottom',
  'fib-extension-two-point',
  'vertical-line',
]);

export const DRAWING_TOOL_LABELS_KO = Object.freeze({
  'trend-line': '추세선',
  ray: '레이',
  'extended-line': '연장선',
  'horizontal-line': '수평선',
  'horizontal-ray': '수평 레이',
  'parallel-channel': '평행 채널',
  'vertical-line': '수직선',
  'fib-retracement': '피보나치 되돌림',
  'fib-extension': '피보나치 확장',
  'fib-channel': '피보나치 채널',
  'disjoint-channel': '비평행 채널',
  'flat-top-bottom': '플랫 채널',
  'fib-extension-two-point': '2점 피보나치 확장',
});

const DRAWING_TOOL_EXTRA_LABELS_KO = Object.freeze({
  'info-line': '정보선',
  'trend-angle': '추세 각도',
  arrow: '화살표',
  'cross-line': '십자선',
  'regression-channel': '회귀 추세 채널',
  pitchfork: '피치포크',
  'schiff-pitchfork': '쉬프 피치포크',
  'modified-schiff-pitchfork': '수정 쉬프 피치포크',
  'inside-pitchfork': '인사이드 피치포크',
  'fib-time-zone': '피보나치 시간대',
  'fib-fan': '피보나치 팬',
  'fib-circles': '피보나치 원',
  'fib-wedge': '피보나치 쐐기',
  'fib-spiral': '피보나치 나선',
  'fib-speed-resistance-fan': '피보나치 스피드 저항 팬',
  'trend-fib-time': '추세 기반 피보나치 시간',
  'fib-speed-resistance-arcs': '피보나치 스피드 저항 호',
  'gann-fan': '간 팬',
  'gann-box': '간 박스',
  'gann-square': '간 스퀘어',
  rectangle: '사각형',
  'rotated-rectangle': '회전 사각형',
  ellipse: '타원',
  circle: '원',
  triangle: '삼각형',
  brush: '브러시',
  highlighter: '형광펜',
  text: '텍스트',
  note: '메모',
  callout: '말풍선',
  balloon: '풍선 메모',
  comment: '코멘트',
  'price-note': '가격 메모',
  table: '표',
  'price-label': '가격 라벨',
  measure: '측정',
});

export const DRAWING_LEVEL_LABELS_KO = Object.freeze({
  Line: '선',
  line: '선',
  Upper: '상단선',
  upper: '상단선',
  Lower: '하단선',
  lower: '하단선',
  Middle: '중심선',
  middle: '중심선',
  Mid: '중심선',
  mid: '중심선',
  Center: '중심선',
  center: '중심선',
  Top: '상단',
  top: '상단',
  Bottom: '하단',
  bottom: '하단',
  Base: '기준선',
  base: '기준선',
  Boundary: '경계선',
  boundary: '경계선',
  'Upper boundary': '상단 경계선',
  'Lower boundary': '하단 경계선',
  Entry: '진입가',
  Target: '목표가',
  Stop: '손절가',
  Time: '시각',
  'Default level': '기본 레벨',
});

const CONDITION_TITLE_KO = Object.freeze({
  crossing: '돌파',
  crossingUp: '상향 돌파',
  crossingDown: '하향 돌파',
  greaterThan: '초과',
  lessThan: '미만',
  enteringRange: '범위 진입',
  leavingRange: '범위 이탈',
  exitingRange: '범위 이탈',
  insideRange: '범위 안',
  outsideRange: '범위 밖',
  movingUp: '상승 이동',
  movingDown: '하락 이동',
  movingUpPct: '상승률 이동',
  movingDownPct: '하락률 이동',
  timeReach: '시각 도달',
  matches: '패턴 충족',
});

export function localizeDrawingLevelTitle(title) {
  if (typeof title !== 'string' || !title) return title;
  const trimmed = title.trim();
  const direct = DRAWING_LEVEL_LABELS_KO[trimmed] ?? DRAWING_LEVEL_LABELS_KO[trimmed.toLowerCase()];
  if (direct) return direct;
  const ratioMatch = /^ratio:([\d.]+)$/i.exec(trimmed);
  if (ratioMatch) return `${ratioMatch[1]} 레벨`;
  return title;
}

export function buildDefaultAlertTitle({
  symbol,
  kind,
  tool,
  drawingLabel,
  indicatorName,
  plotTitle,
  condition = 'crossing',
  conditionLabel,
} = {}) {
  const sym = typeof symbol === 'string' ? symbol.trim() : '';
  const condText =
    CONDITION_TITLE_KO[condition] ??
    (typeof conditionLabel === 'string' && conditionLabel.trim()
      ? conditionLabel.trim().replace(/^양방향\s+돌파$/, '돌파')
      : '돌파');

  let target = '';
  if (kind === 'drawing') {
    const baseLabel = (typeof drawingLabel === 'string' && drawingLabel.trim())
      ? drawingLabel.trim()
      : getDrawingToolLabel(tool);
    target = baseLabel;
    if (tool === 'vertical-line') {
      return [sym, target, '시각 도달'].filter(Boolean).join(' ');
    }
  } else if (kind === 'indicator') {
    const base = (typeof indicatorName === 'string' && indicatorName.trim()) ? indicatorName.trim() : '지표';
    const plot = (typeof plotTitle === 'string' && plotTitle.trim() && plotTitle.trim().toLowerCase() !== base.toLowerCase())
      ? plotTitle.trim()
      : '';
    target = plot ? `${base} ${plot}` : base;
  } else if (kind === 'barCondition') {
    target = '봉 패턴';
  } else {
    target = '가격';
  }

  return [sym, target, condText].filter(Boolean).join(' ');
}

const BADGE_STYLE_ID = 'md-drawing-alert-badge-css';
const CLOCK_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="8" cy="8.5" r="5.25"/>' +
  '<path d="M8 5.6v3.1l2.1 1.3"/>' +
  '<path d="M3.2 2.9 1.9 4.2M12.8 2.9l1.3 1.3"/>' +
  '</svg>';

const TOOLBAR_CLOCK_SVG =
  '<svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="9" cy="9.5" r="5.5"/>' +
  '<path d="M9 6.5v3.2l2.1 1.3"/>' +
  '<path d="M4 3.5 2.5 5M14 3.5 15.5 5"/>' +
  '</svg>';

const DRAWING_ALERT_UI_CSS = `
.md-drawing-alert-badges {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 22;
  overflow: hidden;
}
.md-drawing-alert-badge {
  position: absolute;
  transform: translate(-50%, -50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--oac-acc, #2962ff);
  background: var(--oac-panel, rgba(19, 23, 34, 0.92));
  color: var(--accent-text, var(--oac-acc, #2962ff));
  box-shadow: var(--oac-shadow, 0 2px 6px rgba(0, 0, 0, 0.42));
  pointer-events: auto;
  cursor: pointer;
  transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.md-drawing-alert-badge:hover,
.md-drawing-alert-badge:focus-visible {
  transform: translate(-50%, -50%) scale(1.1);
  background: var(--oac-elev-2, #2a2e39);
  outline: none;
}
.md-drawing-alert-badge:focus-visible {
  box-shadow: 0 0 0 2px var(--accent, #2962ff), var(--oac-shadow, 0 2px 6px rgba(0, 0, 0, 0.42));
}
.md-drawing-alert-badge[data-active="false"] {
  border-color: var(--oac-bd-hover, #434651);
  color: var(--oac-mut, #787b86);
  opacity: 0.92;
}
.md-drawing-alert-badge[data-triggered="true"] {
  border-color: var(--oac-warn, var(--warn, #ff9800));
  background: color-mix(in srgb, var(--oac-warn, var(--warn, #ff9800)) 12%, var(--oac-panel, #1e222d));
  color: var(--oac-warn, var(--warn, #ff9800));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--oac-warn, var(--warn, #ff9800)) 28%, transparent), var(--oac-shadow, 0 2px 6px rgba(0, 0, 0, 0.35));
  opacity: 1;
}
.md-drawing-alert-badge__count {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: var(--oac-acc, #2962ff);
  color: #ffffff;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.md-drawing-alert-badge[data-active="false"] .md-drawing-alert-badge__count {
  background: #5d606b;
  color: #ffffff;
}
.oac-drawbar .oac-drawbar__alert {
  position: relative;
}
.oac-drawbar .oac-drawbar__alert:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}
.oac-drawbar .oac-drawbar__alert[data-has-alerts="true"] {
  color: var(--accent-text, var(--oac-acc, #2962ff));
}
.oac-drawbar .oac-drawbar__alert-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--oac-acc, #2962ff);
  pointer-events: none;
}
`;

function safeGetDrawingTool(tool) {
  if (typeof tool !== 'string' || !tool || !hasDrawingTool(tool)) return null;
  return getDrawingTool(tool);
}

export function getDrawingToolLabel(tool) {
  if (typeof tool !== 'string' || !tool) return '작도';
  return (
    DRAWING_TOOL_LABELS_KO[tool] ??
    DRAWING_TOOL_EXTRA_LABELS_KO[tool] ??
    safeGetDrawingTool(tool)?.name ??
    tool
  );
}

function cloneDrawingWithStyle(drawing) {
  return {
    ...drawing,
    style: drawing.style ? { ...drawing.style } : {},
    points: Array.isArray(drawing.points) ? drawing.points.map(p => ({ ...p })) : [],
  };
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function ensureDrawingAlertStyles(doc) {
  if (!doc || typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') {
    return;
  }
  if (doc.getElementById(BADGE_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = BADGE_STYLE_ID;
  style.textContent = DRAWING_ALERT_UI_CSS;
  const target = doc.head ?? doc.body ?? doc.documentElement;
  target?.appendChild?.(style);
}

function findLinkedCompoundRules(rules, drawingId) {
  if (!Array.isArray(rules) || !drawingId) return [];
  return rules.filter(
    rule =>
      rule?.managed === 'compound' &&
      Array.isArray(rule.parts) &&
      rule.parts.some(
        part => part?.alert?.source?.kind === 'drawing' && part.alert.source.drawingId === drawingId,
      ),
  );
}

function computeWidgetGeometry(widget, normalizedDrawing) {
  if (
    !normalizedDrawing ||
    typeof widget?.series?.getData !== 'function' ||
    typeof widget?.chart?.timeToCoordinate !== 'function'
  ) {
    return null;
  }
  const bars = widget.series.getData();
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const refTime = bars.at(-1).time;
  const refX = widget.chart.timeToCoordinate(refTime);
  const prevX = widget.chart.timeToCoordinate(bars.at(-2).time);
  const step = refX - prevX;
  if (!Number.isFinite(step) || step <= 0) return null;
  const xs = normalizedDrawing.points.map(
    p => (widget.chart.timeToCoordinate(p.time) - refX) / step,
  );
  if (!xs.every(Number.isFinite)) return null;
  const log = widget.series.priceScale?.()?.options?.mode === 'logarithmic';
  return { drawing: normalizedDrawing, refTime, xs, log };
}

/**
 * Returns true if the given drawing tool id supports drawing alerts.
 * Strictly rejects `EXCLUDED_DRAWING_ALERT_TOOLS`, accepts `SUPPORTED_DRAWING_ALERT_TOOLS`,
 * and falls back to `getDrawingTool(tool)?.alertValue` for custom registered tools.
 */
export function isDrawingAlertSupported(tool) {
  if (typeof tool !== 'string' || !tool) return false;
  if (EXCLUDED_DRAWING_ALERT_TOOLS.has(tool)) return false;
  if (SUPPORTED_DRAWING_ALERT_TOOLS.has(tool)) return true;
  const descriptor = safeGetDrawingTool(tool);
  return typeof descriptor?.alertValue === 'function';
}

/**
 * Evaluates a drawing's alert price at `barTime` using `getDrawingTool(drawing.tool)?.alertValue`.
 * Returns `null` for `vertical-line`, unsupported/viewport drawings, or invalid geometry.
 */
export function computeDrawingAlertPrice(drawing, barTime, level) {
  if (!drawing || typeof drawing.tool !== 'string' || !isDrawingAlertSupported(drawing.tool)) {
    return null;
  }
  if (drawing.tool === 'vertical-line' || drawing.space === 'viewport') {
    return null;
  }
  if (!Array.isArray(drawing.points) || !drawing.points.length || !Number.isFinite(barTime)) {
    return null;
  }
  const descriptor = safeGetDrawingTool(drawing.tool);
  if (typeof descriptor?.alertValue !== 'function') return null;

  const pts = [];
  for (const point of drawing.points) {
    if (!point || !Number.isFinite(point.time) || !Number.isFinite(point.price)) {
      return null;
    }
    pts.push({ x: point.time, y: point.price });
  }

  const normalized = cloneDrawingWithStyle(drawing);
  const context = {
    drawing: normalized,
    pts,
    time: barTime,
    x: barTime,
    fromY: y => y,
  };

  let value = descriptor.alertValue(context, level);
  if (!value && level === undefined && typeof descriptor.alertLevels === 'function') {
    const firstLevel = descriptor.alertLevels(normalized)?.[0]?.id;
    if (firstLevel !== undefined) {
      value = descriptor.alertValue(context, firstLevel);
    }
  }

  return Number.isFinite(value?.price) ? value.price : null;
}

/**
 * Builds a pre-filled alert configuration seed for a chart drawing.
 */
export function buildDrawingAlertSeed(
  drawing,
  { exchange, symbol, interval, barTime, currentPrice, level } = {},
) {
  if (!drawing || typeof drawing.id !== 'string' || !drawing.id) {
    throw new Error('유효한 작도 ID가 필요합니다.');
  }
  if (!isDrawingAlertSupported(drawing.tool)) {
    throw new Error(`알림을 지원하지 않는 작도 도구입니다: ${getDrawingToolLabel(drawing.tool)}`);
  }
  if (drawing.space === 'viewport') {
    throw new Error('화면 고정 작도는 가격 차트 알림을 지원하지 않습니다.');
  }
  if (!Array.isArray(drawing.points) || !drawing.points.length) {
    throw new Error('작도 기준점이 없습니다. 차트에서 지점을 지정한 뒤 다시 시도하세요.');
  }

  const descriptor = safeGetDrawingTool(drawing.tool);
  const normalized = cloneDrawingWithStyle(drawing);
  const source = { kind: 'drawing', drawingId: drawing.id, tool: drawing.tool };
  const scope = (exchange || symbol || interval)
    ? {
        ...(exchange ? { exchange } : {}),
        ...(symbol ? { symbol } : {}),
        ...(interval ? { interval } : {}),
      }
    : undefined;
  const prefix = symbol ? `${symbol} · ` : '';
  const toolName = getDrawingToolLabel(drawing.tool);

  if (drawing.tool === 'vertical-line') {
    const targetTime = drawing.points[0]?.time;
    if (!Number.isFinite(targetTime)) {
      throw new Error('수직선의 기준 시각을 확인할 수 없습니다.');
    }
    return {
      source,
      ...(scope ? { scope } : {}),
      geometry: { drawing: normalized, targetTime },
      condition: 'crossingUp',
      targetTime,
      levels: [],
      title: `${prefix}${toolName} 도달`,
    };
  }

  const levels = typeof descriptor?.alertLevels === 'function'
    ? [...descriptor.alertLevels(normalized)]
    : [];
  const selectedLevel = level ?? levels[0]?.id;
  const targetPrice = Number.isFinite(barTime)
    ? computeDrawingAlertPrice(normalized, barTime, selectedLevel)
    : null;
  const condition = Number.isFinite(currentPrice) && Number.isFinite(targetPrice)
    ? (currentPrice < targetPrice ? 'crossingUp' : 'crossingDown')
    : 'crossingUp';

  const levelInfo = selectedLevel
    ? levels.find(item => item.id === selectedLevel)
    : undefined;
  const levelTitle = levelInfo?.title ? localizeDrawingLevelTitle(levelInfo.title) : '';
  const levelSuffix = levelTitle ? ` (${levelTitle})` : '';

  return {
    source,
    ...(scope ? { scope } : {}),
    geometry: { drawing: normalized },
    condition,
    levels,
    ...(selectedLevel !== undefined ? { level: selectedLevel } : {}),
    ...(targetPrice !== null ? { targetPrice } : {}),
    title: `${prefix}${toolName}${levelSuffix}`,
  };
}

/**
 * Synchronizes `geometry` (and `targetTime` for `vertical-line`) on existing
 * drawing-linked rules when a chart drawing is moved or edited.
 * Optionally recalculates bar-index geometry when `widget` is supplied and
 * notifies via `onNotify` (including compound alert warnings).
 */
export function syncDrawingAlertOnUpdate(
  drawing,
  { rules, updateRule, widget, onNotify } = {},
) {
  if (!drawing?.id || !isDrawingAlertSupported(drawing.tool) || drawing.space === 'viewport') {
    return [];
  }
  if (!Array.isArray(rules) || typeof updateRule !== 'function') {
    return [];
  }

  const isVertical = drawing.tool === 'vertical-line';
  const targetTime = isVertical ? drawing.points?.[0]?.time : undefined;
  if (isVertical && !Number.isFinite(targetTime)) {
    return [];
  }

  const normalized = cloneDrawingWithStyle(drawing);
  const recomputed = !isVertical && widget ? computeWidgetGeometry(widget, normalized) : null;
  const updated = [];

  for (const rule of rules) {
    const src = rule?.alert?.source;
    if (src?.kind !== 'drawing' || src.drawingId !== drawing.id) continue;

    const nextGeometry = {
      ...(rule.geometry ?? {}),
      ...(recomputed ?? {}),
      drawing: normalized,
      ...(isVertical ? { targetTime } : {}),
    };
    const patch = {
      geometry: nextGeometry,
      ...(isVertical ? { targetTime } : {}),
    };
    updated.push(updateRule(rule, patch));
  }

  const compoundRules = findLinkedCompoundRules(rules, drawing.id);
  if ((updated.length > 0 || compoundRules.length > 0) && typeof onNotify === 'function') {
    const label = getDrawingToolLabel(drawing.tool);
    const parts = [];
    if (updated.length > 0) {
      parts.push(`${label} 이동에 따라 연결된 알림 ${updated.length}건의 기준을 갱신했습니다.`);
    }
    if (compoundRules.length > 0) {
      parts.push(`복합 알림 ${compoundRules.length}건은 기존 등록 기준 위치로 유지됩니다.`);
    }
    onNotify({
      kind: compoundRules.length > 0 ? 'warning' : 'info',
      event: 'drawing-alert-updated',
      drawingId: drawing.id,
      count: updated.length,
      compoundCount: compoundRules.length,
      message: parts.join(' '),
    });
  }

  return updated;
}

/**
 * Cleans up alert rules linked to a deleted drawing.
 * Supports optional `confirmDelete(linkedRules, meta)` confirmation guard
 * and `onNotify(notice)` warning callback.
 */
export function handleDrawingAlertOnDelete(
  drawingId,
  { rules, removeRule, confirmDelete, onNotify } = {},
) {
  if (typeof drawingId !== 'string' || !drawingId) return [];
  if (!Array.isArray(rules) || typeof removeRule !== 'function') return [];

  const linked = [];
  for (const rule of rules) {
    const src = rule?.alert?.source;
    if (src?.kind !== 'drawing' || src.drawingId !== drawingId) continue;
    linked.push(rule);
  }
  const compoundRules = findLinkedCompoundRules(rules, drawingId);

  if (!linked.length) {
    if (compoundRules.length > 0 && typeof onNotify === 'function') {
      onNotify({
        kind: 'warning',
        event: 'drawing-alert-deleted',
        drawingId,
        count: 0,
        compoundCount: compoundRules.length,
        message: `삭제된 작도를 참조하는 복합 알림 ${compoundRules.length}건이 있습니다. 알림 패널에서 확인하세요.`,
      });
    }
    return [];
  }

  if (typeof confirmDelete === 'function') {
    const approved = confirmDelete(linked, { drawingId, compoundRules });
    if (approved === false) return [];
  }

  const removed = [];
  for (const rule of linked) {
    removeRule(rule);
    removed.push(rule);
  }

  if (typeof onNotify === 'function') {
    const extra = compoundRules.length > 0
      ? ` (복합 알림 ${compoundRules.length}건은 별도 확인 필요)`
      : '';
    onNotify({
      kind: 'warning',
      event: 'drawing-alert-deleted',
      drawingId,
      count: removed.length,
      compoundCount: compoundRules.length,
      message: `알림이 연결된 작도가 삭제되어 알림 ${removed.length}건을 해제했습니다.${extra}`,
    });
  }

  return removed;
}

/**
 * Aggregates detailed alert counts per `drawingId`, including `triggeredCount`.
 * Returns `Map<drawingId, { count: number, activeCount: number, triggeredCount: number }>`.
 */
export function getDrawingAlertBadgeStats(rules) {
  const map = new Map();
  if (!Array.isArray(rules)) return map;

  for (const rule of rules) {
    const src = rule?.alert?.source;
    if (src?.kind !== 'drawing' || typeof src.drawingId !== 'string' || !src.drawingId) {
      continue;
    }
    const entry = map.get(src.drawingId) ?? { count: 0, activeCount: 0, triggeredCount: 0 };
    entry.count += 1;
    if (rule.alert.state === 'armed') {
      entry.activeCount += 1;
    } else if (rule.alert.state === 'triggered') {
      entry.triggeredCount += 1;
    }
    map.set(src.drawingId, entry);
  }

  return map;
}

/**
 * Aggregates alert counts per `drawingId` for clock badge rendering on chart drawings.
 * Returns `Map<drawingId, { count: number, activeCount: number }>`.
 * Use `getDrawingAlertBadgeStats(rules)` when an enumerable `triggeredCount` field is needed.
 */
export function getDrawingAlertBadgeMap(rules) {
  const statsMap = getDrawingAlertBadgeStats(rules);
  const map = new Map();
  for (const [drawingId, stats] of statsMap.entries()) {
    const entry = { count: stats.count, activeCount: stats.activeCount };
    Object.defineProperty(entry, 'triggeredCount', {
      value: stats.triggeredCount,
      writable: true,
      enumerable: false,
      configurable: true,
    });
    map.set(drawingId, entry);
  }
  return map;
}

/**
 * Computes screen-space anchor `{ x, y }` for a drawing's clock alert badge.
 * Returns `null` when the drawing is hidden, viewport-pinned, or lacks finite coordinates.
 */
export function computeDrawingBadgeAnchor(
  drawing,
  { widget, screenPoints, chartWidth, chartHeight } = {},
) {
  if (!drawing || drawing.visible === false || drawing.space === 'viewport') return null;
  if (!isDrawingAlertSupported(drawing.tool)) return null;

  let pts = Array.isArray(screenPoints) ? screenPoints : null;
  if (!pts && typeof widget?.draw?.screenPoints === 'function') {
    pts = widget.draw.screenPoints(drawing.id) ?? null;
  }
  if (!pts && Array.isArray(drawing.points)) {
    const chart = widget?.chart;
    const series = widget?.series;
    const mapped = [];
    for (const p of drawing.points) {
      const x = typeof chart?.timeToCoordinate === 'function' ? chart.timeToCoordinate(p.time) : NaN;
      let y = NaN;
      if (drawing.tool === 'vertical-line') {
        y = 20;
      } else if (typeof series?.priceToCoordinate === 'function') {
        y = series.priceToCoordinate(p.price);
      } else if (typeof chart?.priceToCoordinate === 'function') {
        y = chart.priceToCoordinate(p.price, drawing.paneIndex ?? 0);
      }
      if (Number.isFinite(x) && Number.isFinite(y)) {
        mapped.push({ x, y });
      }
    }
    pts = mapped;
  }

  const valid = (pts ?? []).filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!valid.length) return null;

  const width = Number.isFinite(chartWidth) && chartWidth > 0 ? chartWidth : null;
  const height = Number.isFinite(chartHeight) && chartHeight > 0 ? chartHeight : null;

  let x;
  let y;
  if (drawing.tool === 'vertical-line') {
    x = valid[0].x + 14;
    y = 20;
  } else if (drawing.tool === 'horizontal-line' || drawing.tool === 'horizontal-ray') {
    x = valid[0].x + 18;
    y = valid[0].y - 14;
  } else if (valid.length >= 2) {
    x = (valid[0].x + valid[1].x) / 2;
    y = (valid[0].y + valid[1].y) / 2 - 14;
  } else {
    x = valid[0].x + 14;
    y = valid[0].y - 14;
  }

  if (width !== null) {
    if (x < -24 || x > width + 24) return null;
    x = clamp(x, 16, Math.max(16, width - 16));
  }
  if (height !== null) {
    if (y < -24 || y > height + 24) return null;
    y = clamp(y, 16, Math.max(16, height - 16));
  }

  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * Builds a server-compatible alert mutation payload (`create` or `edit`)
 * for `feeds/alerts.mjs` / `deskClient.mutateAlerts(...)`, including
 * `targetTime` for `vertical-line` or chart geometry for price drawings.
 */
export function buildServerAlertPayload(widget, alertInput, drawing) {
  const isVertical =
    drawing?.tool === 'vertical-line' ||
    alertInput?.source?.tool === 'vertical-line' ||
    alertInput?.payload?.uiCondition === 'timeReach';

  const scope = alertInput?.scope ?? {
    exchange: widget?.exchange?.() ?? '',
    symbol: widget?.symbol?.() ?? '',
    interval: widget?.interval?.() ?? '',
  };

  const id = alertInput?.id || `drawing-${drawing?.id ?? alertInput?.source?.drawingId ?? 'alert'}-${Date.now()}`;
  const alert = {
    ...alertInput,
    id,
    state: alertInput?.state ?? 'armed',
    scope,
  };

  const action = alertInput?.id ? 'edit' : 'create';
  const normalizedDrawing = drawing ? cloneDrawingWithStyle(drawing) : undefined;

  if (isVertical) {
    const targetTime = drawing?.points?.[0]?.time ?? alertInput?.payload?.targetTime;
    return {
      action,
      alert,
      ...(Number.isFinite(targetTime) ? { targetTime } : {}),
      ...(normalizedDrawing
        ? {
            geometry: {
              drawing: normalizedDrawing,
              ...(Number.isFinite(targetTime) ? { targetTime } : {}),
            },
          }
        : {}),
    };
  }

  const geometry = normalizedDrawing
    ? (computeWidgetGeometry(widget, normalizedDrawing) ?? { drawing: normalizedDrawing })
    : undefined;

  return {
    action,
    alert,
    ...(geometry ? { geometry } : {}),
  };
}

/**
 * Opens the unified alert dialog pre-configured for a chart drawing.
 * Uses `openDialog` if provided, or lazily imports `./indicator-alert-dialog.js`.
 */
export async function openDrawingAlertDialog(
  drawing,
  { widget, level, alertId, initialValues, onSave, openDialog, autoSave, doc, container, onClose, conditions } = {},
) {
  if (!drawing || typeof drawing.id !== 'string' || !drawing.id) {
    throw new Error('유효한 작도 ID가 필요합니다.');
  }
  if (!isDrawingAlertSupported(drawing.tool)) {
    throw new Error(`알림을 지원하지 않는 작도 도구입니다: ${getDrawingToolLabel(drawing.tool)}`);
  }
  if (drawing.space === 'viewport') {
    throw new Error('화면 고정 작도는 가격 차트 알림을 지원하지 않습니다.');
  }

  const isVertical = drawing.tool === 'vertical-line';
  const time = drawing.points?.[0]?.time;
  const price = drawing.points?.[0]?.price;

  const source = {
    kind: 'drawing',
    drawingId: drawing.id,
    tool: drawing.tool,
    ...(isVertical
      ? { time }
      : {
          ...(level !== undefined ? { level } : {}),
          ...(Number.isFinite(price) ? { price } : {}),
        }),
    points: Array.isArray(drawing.points) ? drawing.points.map(p => ({ ...p })) : [],
  };

  const shouldAutoSave = autoSave ?? (!isVertical && !alertId);
  const opener = typeof openDialog === 'function'
    ? openDialog
    : (await import('./indicator-alert-dialog.js')).openAlertDialog;

  return opener({
    widget,
    source,
    alertId,
    initialValues,
    autoSave: shouldAutoSave,
    ...(conditions ? { conditions } : {}),
    ...(doc ? { doc } : {}),
    ...(container ? { container } : {}),
    ...(onClose ? { onClose } : {}),
    onSave: (alertInput, addedResult) => {
      const serverPayload = (isVertical || !shouldAutoSave || Boolean(alertId))
        ? buildServerAlertPayload(widget, alertInput, drawing)
        : null;
      return onSave?.(alertInput, addedResult, serverPayload);
    },
  });
}

function parseDrawingIdFromTarget(target) {
  if (!target || typeof target !== 'object') return null;
  if (typeof target.drawingId === 'string' && target.drawingId) return target.drawingId;
  if (target.kind === 'drawing' && typeof target.id === 'string' && target.id) {
    if (target.id.startsWith('draw:')) {
      const rest = target.id.slice(5);
      const hash = rest.indexOf('#');
      return hash < 0 ? rest : rest.slice(0, hash);
    }
    return target.id;
  }
  return null;
}

function resolveDrawingFromEvent(widget, event) {
  if (!event) return null;
  if (event.drawing && typeof event.drawing === 'object') {
    return event.drawing;
  }
  const candidateId =
    event.drawingId ??
    parseDrawingIdFromTarget(event.target) ??
    event.id;
  if (typeof candidateId === 'string' && candidateId) {
    return widget?.draw?.get?.(candidateId) ?? null;
  }
  if (typeof widget?.draw?.hitTest === 'function') {
    const x = event.point?.x ?? event.x ?? event.clientX;
    const y = event.point?.y ?? event.y ?? event.clientY;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const hit = widget.draw.hitTest(x, y);
      if (typeof hit === 'string') return widget.draw.get?.(hit) ?? null;
      if (hit && typeof hit === 'object') {
        return hit.tool ? hit : (hit.id ? widget.draw.get?.(hit.id) ?? null : null);
      }
    }
  }
  return null;
}

function collectScopedRules(widget, externalRules) {
  const exchange = widget?.exchange?.();
  const symbol = widget?.symbol?.();
  const interval = widget?.interval?.();
  const matchesScope = scope => {
    if (!scope || (!exchange && !symbol && !interval)) return true;
    if (exchange && scope.exchange && scope.exchange !== exchange) return false;
    if (symbol && scope.symbol && scope.symbol !== symbol) return false;
    if (interval && scope.interval && scope.interval !== interval) return false;
    return true;
  };

  const merged = [];
  const seenIds = new Set();

  if (Array.isArray(externalRules)) {
    for (const rule of externalRules) {
      if (!rule?.alert) continue;
      if (!matchesScope(rule.alert.scope)) continue;
      merged.push(rule);
      if (rule.alert.id) seenIds.add(rule.alert.id);
    }
  }

  const localAlerts = typeof widget?.alerts?.list === 'function' ? widget.alerts.list() : [];
  if (Array.isArray(localAlerts)) {
    for (const alert of localAlerts) {
      if (!alert || (alert.id && seenIds.has(alert.id))) continue;
      if (!matchesScope(alert.scope)) continue;
      merged.push({ key: alert.id, alert });
      if (alert.id) seenIds.add(alert.id);
    }
  }

  return merged;
}

/**
 * Mounts an overlay of TradingView-style clock alert badges on drawings that
 * have attached alerts. Safe to call in headless environments (no-op without DOM).
 */
export function mountDrawingAlertBadges(
  widget,
  { getRules, onBadgeClick, doc, container } = {},
) {
  const host =
    container ??
    widget?.chart?._container ??
    widget?.root?.querySelector?.('.oac-chart') ??
    null;
  const ownerDoc = doc ?? host?.ownerDocument ?? null;

  if (!host || !ownerDoc || typeof ownerDoc.createElement !== 'function') {
    return {
      element: null,
      refresh: () => new Map(),
      destroy: () => {},
    };
  }

  ensureDrawingAlertStyles(ownerDoc);
  const layer = ownerDoc.createElement('div');
  layer.className = 'md-drawing-alert-badges';
  layer.setAttribute('aria-label', '작도 알림 배지');
  host.appendChild(layer);

  let destroyed = false;
  let lastRulesOverride;
  const badges = new Map();

  function refresh(rulesOverride) {
    if (destroyed) return new Map();
    if (rulesOverride !== undefined) lastRulesOverride = rulesOverride;
    const rawRules = lastRulesOverride !== undefined
      ? lastRulesOverride
      : (typeof getRules === 'function' ? getRules() : []);
    const scopedRules = collectScopedRules(widget, rawRules);
    const badgeStatsMap = getDrawingAlertBadgeStats(scopedRules);

    const rect = typeof host.getBoundingClientRect === 'function'
      ? host.getBoundingClientRect()
      : null;
    const chartWidth = rect?.width || host.clientWidth || null;
    const chartHeight = rect?.height || host.clientHeight || null;

    const visibleIds = new Set();
    for (const [drawingId, stats] of badgeStatsMap.entries()) {
      const drawing = widget?.draw?.get?.(drawingId);
      if (!drawing) continue;
      const anchor = computeDrawingBadgeAnchor(drawing, { widget, chartWidth, chartHeight });
      if (!anchor) continue;

      visibleIds.add(drawingId);
      let btn = badges.get(drawingId);
      if (!btn) {
        btn = ownerDoc.createElement('button');
        btn.type = 'button';
        btn.className = 'md-drawing-alert-badge';
        btn.dataset.drawingId = drawingId;
        btn.addEventListener('pointerdown', ev => ev.stopPropagation());
        btn.addEventListener('keydown', ev => {
          if (ev.key === 'Escape') {
            btn.blur?.();
          }
        });
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          const currentDrawing = widget?.draw?.get?.(drawingId) ?? drawing;
          const linked = scopedRules.filter(
            r => r?.alert?.source?.kind === 'drawing' && r.alert.source.drawingId === drawingId,
          );
          onBadgeClick?.(currentDrawing, linked);
        });
        layer.appendChild(btn);
        badges.set(drawingId, btn);
      }

      const active = stats.activeCount > 0;
      const triggered = (stats.triggeredCount ?? 0) > 0;
      const label = getDrawingToolLabel(drawing.tool);
      const statusText = active
        ? `활성 ${stats.activeCount}건`
        : triggered
          ? `발동됨 ${stats.triggeredCount}건`
          : '비활성';
      const tooltip = `${label} 알림 ${stats.count}건 (${statusText}) · 클릭하여 설정`;

      btn.dataset.active = String(active);
      btn.dataset.triggered = String(triggered);
      const safeCount = Math.max(0, Math.trunc(Number(stats.count) || 0));
      btn.dataset.count = String(safeCount);
      btn.title = tooltip;
      btn.setAttribute('aria-label', tooltip);
      btn.style.left = `${anchor.x}px`;
      btn.style.top = `${anchor.y}px`;
      btn.innerHTML =
        CLOCK_ICON_SVG +
        (safeCount > 1 ? `<span class="md-drawing-alert-badge__count">${safeCount}</span>` : '');
    }

    for (const [drawingId, btn] of badges.entries()) {
      if (!visibleIds.has(drawingId)) {
        btn.remove();
        badges.delete(drawingId);
      }
    }

    return badgeStatsMap;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const btn of badges.values()) btn.remove();
    badges.clear();
    layer.remove();
  }

  refresh();
  return { element: layer, refresh, destroy };
}

/**
 * Attaches drawing alert helpers to a chart widget:
 * - Wraps `widget.draw.alertInfo(id)` for excluded tools and `vertical-line`.
 * - Mounts a floating drawing toolbar alert button (`.oac-drawbar__alert`) when DOM exists.
 * - Mounts clock alert badges (`.md-drawing-alert-badges`) on drawings with alerts.
 * - Syncs / warns on drawing move (`draw:update`) and delete (`draw:remove`).
 * - Provides `getContextMenuItems(event)`, `openForDrawing(drawingOrId, opts)`,
 *   `refreshBadges(rulesOverride)`, and `syncToolbar()`.
 */
const ATTACHED_BY_WIDGET = new WeakMap();

/**
 * Korean translation map for openalgo-charts built-in alert editor & drawing context menu.
 * Can be merged into chart-workspace CHART_LABELS so library dialogs stay fully localized.
 */
export const DRAWING_ALERT_TRANSLATIONS = Object.freeze({
  'Create drawing alert...': '작도 알림 만들기...',
  'Create study alert...': '지표 알림 만들기...',
  'Create alert at {price}...': '{price} 가격 알림 만들기...',
  'Create alert': '알림 만들기',
  'Edit alert': '알림 수정',
  'Alerts...': '차트 알림 목록...',
  Alerts: '알림',
  'Chart alerts': '차트 알림',
  Drawing: '작도',
  'Drawing level': '작도 레벨',
  'Study plot': '지표 출력',
  Study: '지표',
  Plot: '출력',
  Source: '대상',
  'Candle condition': '봉 조건',
  Level: '레벨',
  'Default level': '기본 레벨',
  Line: '선',
  Boundary: '경계선',
  boundary: '경계선',
  'Compare with': '비교 대상',
  'Input plot': '비교 출력',
  Price: '가격',
  'Price {price}': '가격 {price}',
  'Price {price} to {upper}': '가격 {price} ~ {upper}',
  Name: '이름',
  Length: '기간',
  Timeframe: '시간프레임',
  Chart: '차트',
  'Chart alert': '차트 알림',
  Above: '초과',
  Below: '미만',
  Crossing: '교차',
  'Crossing up': '상향 돌파',
  'Crossing down': '하향 돌파',
  'Entering range': '채널 진입',
  'Leaving range': '채널 이탈',
  Matches: '조건 일치',
  'Bar close': '봉 마감',
  'Intrabar touch': '봉 진행 중',
  Once: '한 번',
  'Every match': '매번',
  Repeat: '반복',
  'Cooldown (seconds)': '재알림 대기(초)',
  Expires: '만료 시각',
  'Expires ({zone})': '만료 시각 ({zone})',
  'Leave empty for no expiry.': '비워 두면 만료 없이 유지됩니다.',
  Message: '메시지',
  Enabled: '활성화',
  Cancel: '취소',
  Save: '저장',
  OK: '확인',
  'Upper bound': '상한값',
  'Bar close evaluates confirmed values. Intrabar touch can fire on a wick that is absent from final history.':
    '봉 마감은 확정된 값으로 평가합니다. 봉 진행 중은 최종 기록에 남지 않는 꼬리에서도 발동할 수 있습니다.',
  'Enter a name': '이름을 입력하세요',
  'Enter an expiry date and time': '만료 날짜와 시각을 입력하세요',
  'Could not save this alert': '알림을 저장하지 못했습니다',
  'No alerts': '등록된 알림이 없습니다',
  'No alerts. Create an alert for this chart.': '등록된 알림이 없습니다. 이 차트에 알림을 만들어 보세요.',
  'Alerts are unavailable in this host': '이 화면에서는 알림 기능을 사용할 수 없습니다',
  'This alert was removed': '이 알림은 삭제되었습니다',
  'Edit the expiry before enabling this alert': '알림을 활성화하기 전에 만료 시각을 수정하세요',
  'The instrument context changed. Reopen the editor for the intended instrument.':
    '종목이 변경되었습니다. 원하는 종목에서 편집기를 다시 열어주세요.',
  'The current plot value is unavailable. The alert waits for observed values.':
    '현재 지표 값을 확인할 수 없습니다. 관측된 값이 들어오면 평가합니다.',
  'Alerts are paused': '백그라운드 감시 중',
  Paused: '일시정지',
  Pause: '일시정지',
  Resume: '재개',
  'Paused during replay': '리플레이 중 일시정지',
  'Alert is unavailable': '알림을 사용할 수 없음',
  'Instrument context differs': '다른 종목의 알림',
  'Plot value is unavailable': '지표 값 대기 중',
  'Source data is unavailable': '시세 데이터 대기 중',
  'Study instance is unavailable': '지표를 찾을 수 없음',
  'Study plot is unavailable': '지표 출력을 찾을 수 없음',
  'Candle condition is unavailable': '봉 조건을 사용할 수 없음',
  'Drawing provider is unavailable': '작도 정보를 찾을 수 없음',
  'Unavailable candle condition': '사용할 수 없는 봉 조건',
  'Unavailable drawing': '사용할 수 없는 작도',
  'Unavailable study': '사용할 수 없는 지표',
  'Select an input plot for this drawing pane': '작도가 있는 패널의 비교 출력을 선택하세요',
  'Drawing level, time, input plot or condition is unavailable': '작도 레벨·시각·비교 출력 또는 조건을 사용할 수 없습니다',
  'Switch to the data variant this alert was set on to evaluate it': '이 알림이 설정된 데이터 유형으로 전환하세요',
  armed: '감시 중',
  Active: '감시 중',
  Disabled: '꺼짐',
  Expired: '만료됨',
  Triggered: '발동됨',
  Enable: '켜기',
  Disable: '끄기',
  'Disable {name}': '{name} 끄기',
  'Enable {name}': '{name} 켜기',
  Edit: '편집',
  Delete: '삭제',
  Lock: '잠금',
  Unlock: '잠금 해제',
  Hide: '숨기기',
  Show: '표시',
  Color: '색상',
  'Line width': '선 굵기',
  'Line style': '선 스타일',
  Duplicate: '복제',
  'Bring to front': '맨 앞으로 가져오기',
  'Send to back': '맨 뒤로 보내기',
  'In front of the series': '차트 앞으로',
  'Behind the series': '차트 뒤로',
  Trigger: '발동 시점',
  Condition: '조건',
  Value: '기준값',
  Cooldown: '재알림 대기',
  'Once per bar': '봉마다 한 번',
  'Only once': '한 번만',
  'Every time': '매번',
  'At most once per minute': '분당 최대 1회',
  'Drawing alert': '작도 알림',
  'Time reached': '시각 도달',
  locked: '잠금됨',
  'read-only': '읽기 전용',
  'Restore defaults': '기본값 복원',
  'Edit levels...': '레벨 편집...',
  'Edit text': '텍스트 편집',
  'Show labels': '라벨 표시',
  'Add level': '레벨 추가',
  Reset: '초기화',
  'No levels. Add one, or reset to the defaults.': '레벨이 없습니다. 레벨을 추가하거나 기본값으로 초기화하세요.',
  'These drawings share no settings.': '선택한 작도 간 공통 설정이 없습니다.',
  'Select a drawing with levels first': '먼저 레벨이 있는 작도를 선택하세요',
  '{seconds}s cooldown': '{seconds}초 대기',
  '{count} alert': '알림 {count}건',
  '{count} alerts': '알림 {count}건',
  'Expires {time}': '만료 {time}',
  'Last fired {time}': '최근 발동 {time}',
  'Current plot value is unavailable. The alert waits for observed values.':
    '현재 지표 값을 확인할 수 없습니다. 관측된 값이 들어오면 평가합니다.',
  'Select an input plot on the drawing pane': '작도가 있는 패널의 비교 출력을 선택하세요',
  'Drawing level is unavailable': '작도 기준 레벨을 사용할 수 없습니다',
  'Alert name': '알림 이름',
  Upper: '상단선',
  Lower: '하단선',
  Middle: '중심선',
  Mid: '중심선',
  Center: '중심선',
  Top: '상단',
  Bottom: '하단',
  Base: '기준선',
  'Lower bound': '하한값',
  '{name} / {plot}: {value}': '{name} / {plot}: {value}',
  '{name} / {plot}: {value} to {upper}': '{name} / {plot}: {value} ~ {upper}',
  'Bullish bar': '양봉',
  'Bearish bar': '음봉',
  'Inside bar': '인사이드 바',
  'Outside bar': '아웃사이드 바',
  'Gap up': '상승 갭',
  'Gap down': '하락 갭',
  'BB Upper': '볼린저 상단',
  'BB Basis': '볼린저 중심',
  'BB Lower': '볼린저 하단',
  'Volume average': '거래량 이동평균',
});

const ALERT_EXCHANGE_LABELS_KO = Object.freeze({
  crypto: '코인 선물',
  spot: '코인 현물',
  upbit: '업비트',
  kr: '국내 주식',
  us: '미국 주식',
});

const ALERT_PLOT_KEY_LABELS_KO = Object.freeze({
  upperLevel: '상단선',
  lowerLevel: '하단선',
  midLevel: '중심선',
  middleLevel: '중심선',
  upper: '상단선',
  lower: '하단선',
  middle: '중심선',
  mid: '중심선',
  center: '중심선',
  basis: '기준선',
  base: '기준선',
  upperBand: '상단 밴드',
  lowerBand: '하단 밴드',
  middleBand: '중심 밴드',
  signal: '시그널',
  histogram: '히스토그램',
  hist: '히스토그램',
  macd: 'MACD',
  rsi: 'RSI',
  ema: 'EMA',
  sma: 'SMA',
  wma: 'WMA',
  vwap: 'VWAP',
  atr: 'ATR',
  adx: 'ADX',
  cci: 'CCI',
  obv: 'OBV',
  mfi: 'MFI',
  roc: 'ROC',
  dmi: 'DMI',
  plusDI: '+DI',
  minusDI: '-DI',
  k: '%K',
  d: '%D',
  value: '값',
  line: '선',
  main: '메인선',
  close: '종가',
  open: '시가',
  high: '고가',
  low: '저가',
  volume: '거래량',
  ma: '이동평균',
  fast: '단기선',
  slow: '장기선',
  tenkan: '전환선',
  kijun: '기준선',
  senkouA: '선행스팬 A',
  senkouB: '선행스팬 B',
  chikou: '후행스팬',
  supertrend: '슈퍼트렌드',
  sar: '파라볼릭 SAR',
  'bb upper': '볼린저 상단',
  'bb basis': '볼린저 중심',
  'bb lower': '볼린저 하단',
  'volume average': '거래량 이동평균',
  ewo: 'EWO',
  ao: 'AO',
});

export function localizeAlertExchange(exchange) {
  if (typeof exchange !== 'string') return '';
  const trimmed = exchange.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(ALERT_EXCHANGE_LABELS_KO, lower)) {
    return ALERT_EXCHANGE_LABELS_KO[lower];
  }
  return markets?.[lower]?.name ?? trimmed;
}

export function localizeAlertPlotKey(plotKey, plotTitle = '') {
  const titleStr = typeof plotTitle === 'string' ? plotTitle.trim() : '';
  if (titleStr) {
    if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, titleStr)) {
      return ALERT_PLOT_KEY_LABELS_KO[titleStr];
    }
    const lowerTitle = titleStr.toLowerCase();
    if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, lowerTitle)) {
      return ALERT_PLOT_KEY_LABELS_KO[lowerTitle];
    }
    const lvl = localizeDrawingLevelTitle(titleStr);
    if (lvl !== titleStr) return lvl;
    if (titleStr !== plotKey) return titleStr;
  }
  if (typeof plotKey !== 'string') return '';
  const key = plotKey.trim();
  if (!key) return '';
  if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, key)) {
    return ALERT_PLOT_KEY_LABELS_KO[key];
  }
  const lower = key.toLowerCase();
  if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, lower)) {
    return ALERT_PLOT_KEY_LABELS_KO[lower];
  }
  const lvl = localizeDrawingLevelTitle(key);
  if (lvl !== key) return lvl;
  return key;
}

export function localizeAlertIndicatorTitle(indicatorId, fallbackTitle = '') {
  const rawFallback = typeof fallbackTitle === 'string' ? fallbackTitle.trim() : '';
  const idStr = typeof indicatorId === 'string' ? indicatorId.trim() : '';
  if (idStr) {
    const meta = getIndicatorI18n(idStr, rawFallback || idStr);
    const ko = (meta?.ko ?? meta?.koName ?? '').trim();
    if (ko && ko !== idStr) {
      if (rawFallback && rawFallback.includes(ko)) return rawFallback;
      const parenMatch = rawFallback.match(/(\([^)]+\))$/);
      if (parenMatch) return `${ko} ${parenMatch[1]}`;
      return ko;
    }
  }
  if (rawFallback) {
    const lower = rawFallback.toLowerCase();
    if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, lower)) {
      return ALERT_PLOT_KEY_LABELS_KO[lower];
    }
    return rawFallback;
  }
  return idStr;
}

export function formatAlertNumber(value, { market, maxDecimals } = {}) {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return value == null ? '' : String(value);
  const abs = Math.abs(num);
  let decimals = maxDecimals;
  if (!Number.isInteger(decimals)) {
    const m = typeof market === 'string' ? market.toLowerCase() : '';
    if ((m === 'kr' || m === 'upbit') && abs >= 100) decimals = 0;
    else if (abs >= 1000) decimals = 2;
    else if (abs >= 1) decimals = 4;
    else if (abs >= 0.01) decimals = 5;
    else if (abs === 0) decimals = 0;
    else decimals = 8;
  }
  const fixed = num.toFixed(decimals);
  return decimals > 0 ? fixed.replace(/(?:\.0+|(\.\d*?[1-9])0+)$/, '$1') : fixed;
}

function roundLongDecimalsInText(text) {
  return text.replace(/-?\d+\.\d{5,}/g, match => formatAlertNumber(Number(match)));
}

export function localizeAlertDynamicText(rawText) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  if (!trimmed) return rawText;
  if (Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, trimmed)) {
    return DRAWING_ALERT_TRANSLATIONS[trimmed];
  }
  let m;
  if ((m = /^Expires \((.+)\)$/.exec(trimmed))) {
    return `만료 시각 (${m[1]})`;
  }
  if ((m = /^Expires (.+)$/.exec(trimmed))) {
    return `만료 ${m[1]}`;
  }
  if ((m = /^Last fired (.+)$/.exec(trimmed))) {
    return `최근 발동 ${m[1]}`;
  }
  if ((m = /^(\d+)s cooldown$/.exec(trimmed))) {
    return `${m[1]}초 대기`;
  }
  if ((m = /^(\d+) alerts?$/.exec(trimmed))) {
    return `알림 ${m[1]}건`;
  }
  if ((m = /^Switch to (.+) to evaluate this alert$/.exec(trimmed))) {
    return `이 알림을 평가하려면 ${m[1]} 주기로 전환하세요`;
  }
  if ((m = /^Price (.+) to (.+)$/.exec(trimmed))) {
    return `가격 ${roundLongDecimalsInText(m[1])} ~ ${roundLongDecimalsInText(m[2])}`;
  }
  if ((m = /^Price (.+)$/.exec(trimmed))) {
    return `가격 ${roundLongDecimalsInText(m[1])}`;
  }
  if ((m = /^Disable (.+)$/.exec(trimmed))) {
    return `${m[1]} 끄기`;
  }
  if ((m = /^Enable (.+)$/.exec(trimmed))) {
    return `${m[1]} 켜기`;
  }
  return trimmed;
}

function localizeAlertStatusLine(text) {
  if (typeof text !== 'string' || !text.trim()) return text;
  const parts = text.split(' / ').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (part === 'Alerts are paused' || part === 'Paused') continue;
    out.push(localizeAlertDynamicText(part));
  }
  return out.join(' / ');
}

function localizeAlertSummaryText(text) {
  if (typeof text !== 'string' || !text.trim()) return text;
  return text.split('\n').map((line, lineIdx) => {
    const trimmedLine = line.trim();
    const dynamicLine = localizeAlertDynamicText(trimmedLine);
    if (dynamicLine !== trimmedLine) {
      return roundLongDecimalsInText(dynamicLine);
    }
    let next = line;
    // Line 1 in openalgo-charts summary is "SYMBOL / exchange / interval"
    if (lineIdx === 1 || next.includes(' / ')) {
      next = next
        .split(' / ')
        .map(seg => {
          const s = seg.trim();
          const lower = s.toLowerCase();
          if (Object.hasOwn(ALERT_EXCHANGE_LABELS_KO, lower)) {
            return ALERT_EXCHANGE_LABELS_KO[lower];
          }
          const dynSeg = localizeAlertDynamicText(s);
          if (dynSeg !== s) return dynSeg;
          return s;
        })
        .join(' / ');
    }
    // Translate raw plot keys & condition words
    next = next.replace(
      /\b(Crossing up|Crossing down|Entering range|Leaving range|Crossing|Above|Below|Matches|upperLevel|lowerLevel|midLevel|middleLevel|upperBand|lowerBand|middleBand|Unavailable candle condition|Unavailable drawing|Unavailable study|Default level|Bullish bar|Bearish bar|Inside bar|Outside bar|Gap up|Gap down|BB Upper|BB Basis|BB Lower|Volume average|Boundary|boundary)\b/g,
      token => {
        if (Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, token)) return DRAWING_ALERT_TRANSLATIONS[token];
        if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, token)) return ALERT_PLOT_KEY_LABELS_KO[token];
        const lowerTok = token.toLowerCase();
        if (Object.hasOwn(ALERT_PLOT_KEY_LABELS_KO, lowerTok)) return ALERT_PLOT_KEY_LABELS_KO[lowerTok];
        return token;
      },
    );
    next = next.replace(/\bratio:([\d.]+)/gi, '$1 레벨');
    next = next.replace(/:\s*([^\s]+)\s+to\s+([^\s]+)/g, ': $1 ~ $2');
    next = next.replace(/ \(upper\)/g, ' (상한)').replace(/ \(lower\)/g, ' (하한)');
    next = roundLongDecimalsInText(next);
    return next;
  }).join('\n');
}

const CREATE_ALERT_MENU_LABELS = new Set([
  '작도 알림 만들기...',
  '작도 알림 만들기…',
  'Create drawing alert...',
  '지표 알림 만들기...',
  '지표 알림 만들기…',
  'Create study alert...',
  '알림 추가…',
  '알림 추가...',
]);

const GENERIC_ALERTS_MENU_LABELS = new Set([
  '알림...',
  '알림…',
  'Alerts...',
  '차트 알림 목록...',
  '차트 알림 목록…',
]);

const DEFAULT_GENERIC_ALERT_NAMES = new Set([
  '',
  'Chart alert',
  '차트 알림',
]);

/**
 * Deduplicates redundant drawing/study alert menu items in openalgo-charts `.oac-menu`
 * and localizes any remaining untranslated alert menu labels.
 */
export function dedupeAlertContextMenu(menuEl) {
  if (!menuEl || typeof menuEl.querySelectorAll !== 'function') return false;
  const rows = Array.from(menuEl.querySelectorAll('.oac-ctx__row, .oac-menu__row'));
  if (!rows.length) return false;

  let hasSpecificCreate = false;
  for (const row of rows) {
    const labelEl = row.querySelector?.('.oac-ctx__label, .oac-menu__label') ?? row;
    const raw = (labelEl.textContent ?? '').trim();
    if (Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, raw)) {
      labelEl.textContent = DRAWING_ALERT_TRANSLATIONS[raw];
    }
    const normalized = (labelEl.textContent ?? '').trim();
    if (CREATE_ALERT_MENU_LABELS.has(normalized) || CREATE_ALERT_MENU_LABELS.has(raw)) {
      hasSpecificCreate = true;
    }
  }

  let removed = false;
  if (hasSpecificCreate) {
    for (const row of rows) {
      const labelEl = row.querySelector?.('.oac-ctx__label, .oac-menu__label') ?? row;
      const text = (labelEl.textContent ?? '').trim();
      if (GENERIC_ALERTS_MENU_LABELS.has(text)) {
        row.remove?.();
        removed = true;
      }
    }
  }
  return removed;
}

function resolveEditorTitle(editorEl, widget) {
  const ctxText = editorEl.querySelector?.('.oac-alert-context')?.textContent ?? '';
  const symbolFromCtx = ctxText.split('/')[0]?.trim() ?? '';
  const symbol = widget?.symbol?.() || symbolFromCtx;

  const kindSelect = editorEl.querySelector?.('[data-key="kind"] select');
  const drawingSelect = editorEl.querySelector?.('[data-key="drawingId"] select');
  const indicatorSelect = editorEl.querySelector?.('[data-key="instanceId"] select');
  const plotSelect = editorEl.querySelector?.('[data-key="plotKey"] select');
  const conditionSelect = editorEl.querySelector?.('[data-key="condition"] select');

  const kind = kindSelect?.value || (drawingSelect ? 'drawing' : indicatorSelect ? 'indicator' : 'price');
  const selectedOptText = sel => {
    if (!sel) return '';
    const idx = typeof sel.selectedIndex === 'number' ? sel.selectedIndex : -1;
    const opt = idx >= 0 ? sel.options?.[idx] : Array.from(sel.options ?? []).find(o => o.value === sel.value);
    return (opt?.textContent ?? '').trim();
  };

  let tool;
  if (kind === 'drawing' && drawingSelect?.value) {
    tool = widget?.draw?.get?.(drawingSelect.value)?.tool;
  }

  return buildDefaultAlertTitle({
    symbol,
    kind,
    tool,
    drawingLabel: selectedOptText(drawingSelect),
    indicatorName: selectedOptText(indicatorSelect),
    plotTitle: selectedOptText(plotSelect),
    condition: conditionSelect?.value || 'crossing',
    conditionLabel: selectedOptText(conditionSelect),
  });
}

/**
 * Localizes openalgo-charts built-in `.oac-alert-editor` and `.oac-alerts` dialogs
 * (level names like `Line` -> `선`, bottom English help text, and smart Korean default name).
 */
export function localizeAlertEditorDom(editorEl, widget) {
  if (!editorEl || typeof editorEl.querySelectorAll !== 'function') return;

  // 1. Translate help paragraphs, error text, empty states, labels, buttons, options, status & summary rows
  const textSelectors = [
    '.oac-alert-help',
    '.oac-alert-error',
    '.oac-empty',
    '.oac-alerts__status',
    '.oac-alerts__summary',
    '.oac-alerts__count',
    '.oac-alert-context',
    '.oac-dialog__title',
    '.oac-popover__title',
    'label',
    'button',
    'option',
  ].join(', ');
  for (const el of editorEl.querySelectorAll(textSelectors)) {
    const raw = (el.textContent ?? '').trim();
    if (!raw) continue;
    if (el.classList?.contains('oac-alerts__status')) {
      const next = localizeAlertStatusLine(raw);
      if (next !== raw) el.textContent = next;
      continue;
    }
    if (el.classList?.contains('oac-alert-context')) {
      const dyn = localizeAlertDynamicText(raw);
      const next = dyn !== raw ? dyn : localizeAlertSummaryText(el.textContent ?? '');
      if (next !== el.textContent) el.textContent = next;
      continue;
    }
    if (el.classList?.contains('oac-alerts__summary')) {
      const next = localizeAlertSummaryText(el.textContent ?? '');
      if (next !== el.textContent) el.textContent = next;
      continue;
    }
    if (el.tagName === 'OPTION') {
      const translatedLevel = localizeAlertPlotKey(raw, raw);
      if (translatedLevel !== raw) {
        el.textContent = translatedLevel;
        continue;
      }
    }
    const hasChildEls = Boolean(el.children && el.children.length > 0);
    if (hasChildEls && el.childNodes && typeof el.childNodes[Symbol.iterator] === 'function') {
      for (const child of el.childNodes) {
        if (child?.nodeType !== 3) continue;
        const cRaw = (child.nodeValue ?? '').trim();
        if (!cRaw) continue;
        const cTrans = localizeAlertDynamicText(cRaw);
        if (cTrans !== cRaw) {
          child.nodeValue = child.nodeValue.replace(cRaw, cTrans);
        }
      }
    } else if (!hasChildEls) {
      const translated = localizeAlertDynamicText(raw);
      if (translated !== raw) {
        el.textContent = translated;
      }
    }
    if (typeof el.title === 'string' && el.title.trim()) {
      const nextTitle = localizeAlertDynamicText(el.title);
      if (nextTitle !== el.title) el.title = nextTitle;
    }
    const ariaLabel = typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : null;
    if (typeof ariaLabel === 'string' && ariaLabel.trim()) {
      const nextAria = localizeAlertDynamicText(ariaLabel);
      if (nextAria !== ariaLabel) el.setAttribute('aria-label', nextAria);
    }
  }

  // 2. Smart Korean default alert title in `.oac-alert-editor`
  const titleInput = editorEl.querySelector?.('[data-key="title"] input');
  if (titleInput && titleInput.dataset?.mdUserEdited !== 'true') {
    const current = (titleInput.value ?? '').trim();
    const prevAuto = titleInput.dataset?.mdAutoTitle ?? '';
    if (DEFAULT_GENERIC_ALERT_NAMES.has(current) || (prevAuto && current === prevAuto)) {
      const nextTitle = resolveEditorTitle(editorEl, widget);
      if (nextTitle && nextTitle !== current) {
        titleInput.value = nextTitle;
        if (titleInput.dataset) titleInput.dataset.mdAutoTitle = nextTitle;
        const ownerWin = editorEl.ownerDocument?.defaultView ?? globalThis;
        if (typeof ownerWin?.Event === 'function' && typeof titleInput.dispatchEvent === 'function') {
          titleInput.dispatchEvent(new ownerWin.Event('input', { bubbles: true }));
          titleInput.dispatchEvent(new ownerWin.Event('change', { bubbles: true }));
        }
      }
    }
    if (titleInput.dataset && titleInput.dataset.mdAlertTitleBound !== 'true') {
      titleInput.dataset.mdAlertTitleBound = 'true';
      titleInput.addEventListener?.('input', () => {
        const val = (titleInput.value ?? '').trim();
        if (val !== (titleInput.dataset?.mdAutoTitle ?? '')) {
          titleInput.dataset.mdUserEdited = 'true';
        }
      });
    }
  }

  // 3. Disabled Save / Create button guidance & empty drawing state explanation
  const saveBtn = editorEl.querySelector?.('[data-action="save-alert"]');
  const errEl = editorEl.querySelector?.('.oac-alert-error');
  if (saveBtn) {
    if (saveBtn.disabled) {
      let reason = (errEl?.textContent ?? '').trim();
      if (!reason) {
        const kindVal = editorEl.querySelector?.('[data-key="kind"] select')?.value;
        const drawingSel = editorEl.querySelector?.('[data-key="drawingId"] select');
        if (kindVal === 'drawing' || drawingSel) {
          const drawingId = drawingSel?.value;
          const optsLen = drawingSel?.options?.length ?? 0;
          if (optsLen === 0 || !drawingId) {
            reason = '차트에 알림을 설정할 수 있는 작도가 없습니다. 추세선·수평선·피보나치 등의 작도를 먼저 그려주세요.';
          } else {
            const d = widget?.draw?.get?.(drawingId);
            if (d && EXCLUDED_DRAWING_ALERT_TOOLS.has(d.tool)) {
              reason = `${getDrawingToolLabel(d.tool)} 도구는 작도 알림을 지원하지 않습니다. 추세선·수평선·수직선·채널·피보나치 도구를 선택하세요.`;
            } else if (d && d.space === 'viewport') {
              reason = '화면 고정 작도는 가격 차트 알림을 지원하지 않습니다. 시간·가격 고정 작도를 선택하세요.';
            } else if (d && !isDrawingAlertSupported(d.tool)) {
              reason = `${getDrawingToolLabel(d.tool)} 도구는 작도 알림을 지원하지 않습니다.`;
            } else {
              reason = '현재 선택한 조건으로는 알림을 저장할 수 없습니다. 대상과 기준 레벨을 확인하세요.';
            }
          }
          if (errEl) {
            errEl.textContent = reason;
          }
        }
      }
      if (reason && !saveBtn.title) {
        saveBtn.title = reason;
        if (saveBtn.dataset) saveBtn.dataset.mdDisabledReason = 'true';
      }
    } else if (saveBtn.dataset?.mdDisabledReason === 'true') {
      saveBtn.title = '';
      delete saveBtn.dataset.mdDisabledReason;
    }
  }

  const createBtn = editorEl.querySelector?.('[data-action="create-alert"]');
  if (createBtn?.disabled && !createBtn.title) {
    createBtn.title = '이 화면에서는 알림을 만들 수 없습니다';
  }
}

function localizeDisabledReasonSuffix(rawText) {
  if (typeof rawText !== 'string' || !rawText) return rawText;
  let next = rawText;
  if (Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, next)) {
    return DRAWING_ALERT_TRANSLATIONS[next];
  }
  const suffixMatch = /^(.*?)\s*\((read-only|locked)\)$/.exec(next.trim());
  if (suffixMatch) {
    const baseRaw = suffixMatch[1].trim();
    const baseKo = DRAWING_ALERT_TRANSLATIONS[baseRaw] ?? baseRaw;
    const reasonKo = suffixMatch[2] === 'locked' ? '잠금됨' : '읽기 전용';
    next = `${baseKo} (${reasonKo})`;
  }
  return next;
}

/**
 * Localizes openalgo-charts `.oac-props`, `.oac-levels`, and `.oac-drawbar` DOM nodes
 * and ensures disabled actions and empty coordinates state show clear Korean explanations.
 */
export function localizeDrawingDialogDom(containerEl) {
  if (!containerEl || typeof containerEl.querySelectorAll !== 'function') return 0;
  let updated = 0;

  const textNodes = containerEl.querySelectorAll(
    'button, label, span, p, div, b, h2, h3, .oac-empty',
  );
  for (const el of textNodes) {
    if (el.children && el.children.length > 0) continue;
    const raw = (el.textContent ?? '').trim();
    if (!raw) continue;
    if (Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, raw)) {
      el.textContent = DRAWING_ALERT_TRANSLATIONS[raw];
      updated += 1;
    }
  }

  const withAttr = containerEl.querySelectorAll('button, [title], [aria-label]');
  for (const el of withAttr) {
    if (typeof el.title === 'string' && el.title.trim()) {
      const nextTitle = localizeDisabledReasonSuffix(el.title.trim());
      if (nextTitle !== el.title) {
        el.title = nextTitle;
        updated += 1;
      }
    }
    const aria = el.getAttribute?.('aria-label');
    if (typeof aria === 'string' && aria.trim()) {
      const nextAria = localizeDisabledReasonSuffix(aria.trim());
      if (nextAria !== aria) {
        el.setAttribute('aria-label', nextAria);
        updated += 1;
      }
    }
    if (el.tagName === 'BUTTON' && el.disabled) {
      if (!el.title || !el.title.trim()) {
        const act = el.dataset?.act;
        if (act === 'edit-levels') {
          el.title = '잠금 또는 읽기 전용 상태에서는 레벨을 편집할 수 없습니다';
        } else if (act === 'edit-text') {
          el.title = '잠금 또는 읽기 전용 상태에서는 텍스트를 편집할 수 없습니다';
        } else if ((el.textContent ?? '').trim() === '기본값 복원' || (el.textContent ?? '').trim() === 'Restore defaults') {
          el.title = '읽기 전용 작도는 기본값으로 복원할 수 없습니다';
        } else {
          el.title = '잠금 또는 읽기 전용 상태에서는 사용할 수 없습니다';
        }
        if (el.dataset) el.dataset.mdDisabledReason = 'true';
        updated += 1;
      }
    } else if (el.tagName === 'BUTTON' && !el.disabled && el.dataset?.mdDisabledReason === 'true') {
      el.title = '';
      delete el.dataset.mdDisabledReason;
    }
  }

  const coordsWrap = containerEl.classList?.contains('oac-coords')
    ? containerEl
    : containerEl.querySelector?.('.oac-coords');
  if (coordsWrap) {
    const rows = coordsWrap.querySelectorAll?.('.oac-coords__row') ?? [];
    const notes = coordsWrap.querySelectorAll?.('.oac-coords__note') ?? [];
    const existingEmpty = coordsWrap.querySelector?.('[data-md-coords-empty="true"]');
    if (rows.length === 0 && notes.length === 0) {
      if (!existingEmpty && containerEl.ownerDocument?.createElement) {
        const emptyEl = containerEl.ownerDocument.createElement('p');
        emptyEl.className = 'oac-empty';
        if (emptyEl.dataset) emptyEl.dataset.mdCoordsEmpty = 'true';
        emptyEl.setAttribute?.('data-md-coords-empty', 'true');
        emptyEl.textContent = '선택한 작도의 좌표를 표시할 수 없습니다. 차트에서 작도를 먼저 선택하세요.';
        coordsWrap.appendChild?.(emptyEl);
        updated += 1;
      }
    } else if (existingEmpty) {
      existingEmpty.remove?.();
    }
  }

  return updated;
}

export function attachDrawingAlerts(
  widget,
  {
    getRules,
    mutateAlerts,
    openDialog,
    onNotify,
    confirmDelete,
    autoSyncDrawings = false,
    forceContextMenuItem = false,
    doc,
    container,
  } = {},
) {
  if (widget && typeof widget === 'object') {
    const prev = ATTACHED_BY_WIDGET.get(widget);
    if (prev) {
      try { prev.detach?.(); } catch {}
      ATTACHED_BY_WIDGET.delete(widget);
    }
  }
  let detached = false;
  const draw = widget?.draw;
  const chart = widget?.chart;
  const originalAlertInfo = typeof draw?.alertInfo === 'function' ? draw.alertInfo : null;
  const cleanups = [];

  const notify = notice => {
    if (!notice?.message) return;
    if (typeof onNotify === 'function') {
      onNotify(notice);
      return;
    }
    const toastKind = notice.kind === 'warning' ? 'info' : (notice.kind ?? 'info');
    widget?.context?.toast?.(notice.message, toastKind);
  };

  let wrappedAlertInfo = null;
  if (draw) {
    wrappedAlertInfo = (id, ...rest) => {
      const d = draw.get?.(id);
      if (d && EXCLUDED_DRAWING_ALERT_TOOLS.has(d.tool)) {
        return { available: false };
      }
      if (d?.tool === 'vertical-line') {
        return {
          available: true,
          paneIndex: d.paneIndex ?? 0,
          levels: [{ id: 'time', title: '시각' }],
        };
      }
      const localizeLevels = list => (Array.isArray(list)
        ? list.map(lvl => (lvl && typeof lvl === 'object'
            ? { ...lvl, title: localizeDrawingLevelTitle(lvl.title) }
            : lvl))
        : []);
      if (originalAlertInfo) {
        const info = originalAlertInfo.call(draw, id, ...rest);
        if (info && Array.isArray(info.levels)) {
          return { ...info, levels: localizeLevels(info.levels) };
        }
        return info;
      }
      if (d && isDrawingAlertSupported(d.tool) && d.space !== 'viewport') {
        const descriptor = safeGetDrawingTool(d.tool);
        const levels = typeof descriptor?.alertLevels === 'function'
          ? localizeLevels(descriptor.alertLevels(d))
          : [{ id: 'line', title: '선' }];
        return {
          available: true,
          paneIndex: d.paneIndex ?? 0,
          levels,
        };
      }
      return { available: false };
    };
    draw.alertInfo = wrappedAlertInfo;
  }

  function openForDrawing(drawingOrId, extraOptions = {}) {
    if (detached) return Promise.resolve(null);
    const drawing = typeof drawingOrId === 'string'
      ? draw?.get?.(drawingOrId)
      : drawingOrId;
    if (!drawing) {
      throw new Error('선택한 작도를 찾을 수 없습니다.');
    }
    const { onSave: extraOnSave, ...restOptions } = extraOptions;
    return openDrawingAlertDialog(drawing, {
      widget,
      openDialog,
      ...restOptions,
      onSave: async (alertInput, addedResult, serverPayload) => {
        if (serverPayload && typeof mutateAlerts === 'function') {
          await mutateAlerts(serverPayload);
        }
        const result = await extraOnSave?.(alertInput, addedResult, serverPayload);
        refreshBadges();
        syncToolbar();
        return result;
      },
    });
  }

  // 1. Mount clock badges overlay on chart
  const badgeOverlay = mountDrawingAlertBadges(widget, {
    getRules,
    doc,
    container,
    onBadgeClick: (drawing, linkedRules) => {
      if (detached || !drawing) return;
      const primary = linkedRules?.length === 1 ? linkedRules[0]?.alert : null;
      void openForDrawing(drawing, primary?.id ? { alertId: primary.id } : {});
    },
  });

  function refreshBadges(rulesOverride) {
    if (detached) return new Map();
    const map = badgeOverlay.refresh(rulesOverride);
    syncToolbar(rulesOverride);
    return map;
  }

  // 2. Mount floating drawing toolbar alert button into `.oac-drawbar`
  let toolbarBtn = null;
  function ensureToolbarButton() {
    if (detached) return null;
    if (toolbarBtn && toolbarBtn.isConnected !== false) return toolbarBtn;
    const drawbar = widget?.root?.querySelector?.('.oac-drawbar') ?? null;
    const ownerDoc = doc ?? drawbar?.ownerDocument ?? null;
    if (!drawbar || !ownerDoc || typeof ownerDoc.createElement !== 'function') return null;

    ensureDrawingAlertStyles(ownerDoc);
    const existing = drawbar.querySelector?.('[data-drawbar="alert"]');
    if (existing) {
      toolbarBtn = existing;
      return toolbarBtn;
    }

    const btn = ownerDoc.createElement('button');
    btn.type = 'button';
    btn.className = 'oac-btn oac-btn--icon oac-drawbar__alert';
    btn.dataset.drawbar = 'alert';
    btn.setAttribute('aria-label', '작도 알림 추가');
    btn.title = '작도 알림 추가';
    btn.hidden = true;
    btn.innerHTML = TOOLBAR_CLOCK_SVG;
    btn.addEventListener('pointerdown', ev => ev.stopPropagation());
    btn.addEventListener('click', ev => {
      ev.stopPropagation();
      const selection = typeof draw?.selection === 'function' ? draw.selection() : [];
      if (selection.length !== 1) return;
      const selected = draw.get?.(selection[0]);
      if (!selected || selected.space === 'viewport' || !isDrawingAlertSupported(selected.tool)) return;
      void openForDrawing(selected);
    });

    const moreBtn = drawbar.querySelector?.('[data-drawbar="more"]');
    if (moreBtn && moreBtn.parentNode === drawbar) {
      drawbar.insertBefore(btn, moreBtn);
    } else {
      drawbar.appendChild(btn);
    }
    toolbarBtn = btn;
    return toolbarBtn;
  }

  function syncToolbar(rulesOverride) {
    if (detached) return;
    const btn = ensureToolbarButton();
    if (!btn) return;
    const selection = typeof draw?.selection === 'function' ? draw.selection() : [];
    const selected = selection.length === 1 ? draw?.get?.(selection[0]) : null;
    const supported = Boolean(
      selected && selected.space !== 'viewport' && isDrawingAlertSupported(selected.tool),
    );
    btn.hidden = !supported;
    btn.disabled = !supported;
    if (!supported) {
      btn.dataset.hasAlerts = 'false';
      btn.setAttribute('aria-pressed', 'false');
      return;
    }

    const rawRules = rulesOverride !== undefined
      ? rulesOverride
      : (typeof getRules === 'function' ? getRules() : []);
    const scopedRules = collectScopedRules(widget, rawRules);
    const stats = getDrawingAlertBadgeStats(scopedRules).get(selected.id);
    const hasAlerts = Boolean(stats && stats.count > 0);
    const label = getDrawingToolLabel(selected.tool);
    const tip = hasAlerts
      ? `${label} 알림 추가 (현재 ${stats.count}건 · 활성 ${stats.activeCount}건)`
      : `${label} 알림 추가`;

    btn.dataset.hasAlerts = String(hasAlerts);
    btn.setAttribute('aria-pressed', String(Boolean(stats && stats.activeCount > 0)));
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
    btn.innerHTML =
      TOOLBAR_CLOCK_SVG +
      (hasAlerts ? '<span class="oac-drawbar__alert-dot" aria-hidden="true"></span>' : '');
    const drawbarEl = btn.parentNode;
    if (drawbarEl) {
      localizeDrawingDialogDom(drawbarEl);
    }
  }

  // 3. Subscribe to chart/draw lifecycle events for badges, toolbar, and move/delete warnings
  const subscribe = (emitter, eventName, handler) => {
    if (!emitter || typeof emitter.on !== 'function') return;
    const off = emitter.on(eventName, handler);
    if (typeof off === 'function') cleanups.push(off);
    else if (typeof emitter.off === 'function') cleanups.push(() => emitter.off(eventName, handler));
  };

  // Only subscribe to chart/draw lifecycle events when the widget actually exposes a draw API.
  // Widgets without `draw` (such as headless workspace grid stubs) should not accumulate listeners.
  if (draw) {
    const eventBus = chart ?? draw;
    const refreshEvents = [
      'pan',
      'zoom',
      'resize',
      'layout:change',
      'data:update',
      'draw:add',
      'draw:restore',
      'drawing:change',
      'draw:select',
      'drawing:select',
      'draw:tool',
      'alert:created',
      'alert:updated',
      'alert:removed',
      'alert:triggered',
      'alert:expired',
      'alerts:restored',
    ];
    for (const evName of refreshEvents) {
      subscribe(eventBus, evName, () => {
        if (detached) return;
        badgeOverlay.refresh();
        syncToolbar();
      });
    }

    const drawEventBus = typeof draw?.on === 'function' ? draw : chart;
    subscribe(drawEventBus, 'draw:update', ({ drawing } = {}) => {
      if (detached || !drawing?.id) return;
      badgeOverlay.refresh();
      syncToolbar();
      if (typeof getRules !== 'function') return;
      const rules = collectScopedRules(widget, getRules());
      syncDrawingAlertOnUpdate(drawing, {
        rules,
        widget,
        updateRule: (rule, patch) => {
          if (autoSyncDrawings && typeof mutateAlerts === 'function') {
            const payload = buildServerAlertPayload(widget, rule.alert, drawing);
            void mutateAlerts({
              ...payload,
              action: 'edit',
              key: rule.key,
              previousState: rule.alert?.state,
            });
          }
          return patch;
        },
        onNotify: notify,
      });
    });

    subscribe(drawEventBus, 'draw:remove', ({ drawing } = {}) => {
      if (detached || !drawing?.id) return;
      badgeOverlay.refresh();
      syncToolbar();
      if (typeof getRules !== 'function') return;
      const rules = collectScopedRules(widget, getRules());
      handleDrawingAlertOnDelete(drawing.id, {
        rules,
        confirmDelete,
        removeRule: rule => {
          if (autoSyncDrawings && typeof mutateAlerts === 'function' && rule?.key) {
            void mutateAlerts({ action: 'remove', key: rule.key });
          }
        },
        onNotify: notify,
      });
    });
  }

  syncToolbar();

  // 4. Observe openalgo-charts context menus and alert editor modals for deduplication & Korean localization
  const observerDoc = doc ?? widget?.root?.ownerDocument ?? globalThis.document ?? null;
  const MutationObs = observerDoc?.defaultView?.MutationObserver ?? globalThis.MutationObserver;
  if (observerDoc && typeof MutationObs === 'function') {
    const scanNode = node => {
      if (!node || node.nodeType !== 1) return;
      if (node.classList?.contains('oac-ctx') || node.classList?.contains('oac-menu')) {
        dedupeAlertContextMenu(node);
      } else {
        for (const menu of node.querySelectorAll?.('.oac-ctx, .oac-menu') ?? []) {
          dedupeAlertContextMenu(menu);
        }
      }
      if (node.classList?.contains('oac-alert-editor') || node.classList?.contains('oac-alerts')) {
        localizeAlertEditorDom(node, widget);
      } else {
        for (const editor of node.querySelectorAll?.('.oac-alert-editor, .oac-alerts') ?? []) {
          localizeAlertEditorDom(editor, widget);
        }
      }
      if (
        node.classList?.contains('oac-props') ||
        node.classList?.contains('oac-levels') ||
        node.classList?.contains('oac-drawbar')
      ) {
        localizeDrawingDialogDom(node);
      } else {
        for (const dlg of node.querySelectorAll?.('.oac-props, .oac-levels, .oac-drawbar') ?? []) {
          localizeDrawingDialogDom(dlg);
        }
      }
      const ancestorMenu = node.closest?.('.oac-ctx, .oac-menu');
      if (ancestorMenu) dedupeAlertContextMenu(ancestorMenu);
      const ancestorEditor = node.closest?.('.oac-alert-editor, .oac-alerts');
      if (ancestorEditor) {
        localizeAlertEditorDom(ancestorEditor, widget);
      }
      const ancestorDrawingDlg = node.closest?.('.oac-props, .oac-levels, .oac-drawbar');
      if (ancestorDrawingDlg) {
        localizeDrawingDialogDom(ancestorDrawingDlg);
      }
    };

    let localizingDom = false;
    const obs = new MutationObs(mutations => {
      if (detached || localizingDom) return;
      localizingDom = true;
      try {
        for (const m of mutations) {
          for (const added of m.addedNodes ?? []) {
            scanNode(added);
          }
          const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
          if (targetEl?.nodeType === 1) {
            const ancestorMenu = targetEl.closest?.('.oac-ctx, .oac-menu');
            if (ancestorMenu) dedupeAlertContextMenu(ancestorMenu);
            const ancestorEditor = targetEl.closest?.('.oac-alert-editor, .oac-alerts');
            if (ancestorEditor) localizeAlertEditorDom(ancestorEditor, widget);
            const ancestorDrawingDlg = targetEl.closest?.('.oac-props, .oac-levels, .oac-drawbar');
            if (ancestorDrawingDlg) localizeDrawingDialogDom(ancestorDrawingDlg);
          }
        }
      } finally {
        localizingDom = false;
      }
    });

    const targets = new Set();
    if (observerDoc.body) targets.add(observerDoc.body);
    if (widget?.root && !observerDoc.body?.contains?.(widget.root)) targets.add(widget.root);
    for (const target of targets) {
      try {
        obs.observe(target, { childList: true, subtree: true, characterData: true });
      } catch {}
    }
    cleanups.push(() => {
      try { obs.disconnect(); } catch {}
    });
  }

  function getContextMenuItems(event) {
    if (detached) return [];
    // When widget.alerts is active, openalgo-charts already provides its built-in
    // "Create drawing alert..." menu entry. Avoid duplicating it unless forced.
    if (widget?.alerts && !forceContextMenuItem) return [];
    const drawing = resolveDrawingFromEvent(widget, event);
    if (!drawing || drawing.space === 'viewport' || !isDrawingAlertSupported(drawing.tool)) {
      return [];
    }
    const run = () => openForDrawing(drawing, { level: event?.level });
    const rawRules = typeof getRules === 'function' ? getRules() : [];
    const stats = getDrawingAlertBadgeStats(collectScopedRules(widget, rawRules)).get(drawing.id);
    return [
      {
        id: 'drawing-add-alert',
        label: '알림 추가…',
        icon: 'bell',
        ...(stats?.count ? { note: `활성 ${stats.activeCount}/${stats.count}` } : {}),
        action: run,
        run,
      },
    ];
  }

  function detach() {
    if (detached) return;
    detached = true;
    if (widget && typeof widget === 'object' && ATTACHED_BY_WIDGET.get(widget) === handle) {
      ATTACHED_BY_WIDGET.delete(widget);
    }
    for (const off of cleanups.splice(0)) {
      try { off(); } catch {}
    }
    badgeOverlay.destroy();
    if (toolbarBtn) {
      try { toolbarBtn.remove(); } catch {}
      toolbarBtn = null;
    }
    if (draw && draw.alertInfo === wrappedAlertInfo) {
      if (originalAlertInfo) {
        draw.alertInfo = originalAlertInfo;
      } else {
        delete draw.alertInfo;
      }
    }
  }

  const handle = {
    detach,
    getContextMenuItems,
    openForDrawing,
    refreshBadges,
    syncToolbar,
  };
  if (widget && typeof widget === 'object') {
    ATTACHED_BY_WIDGET.set(widget, handle);
  }
  return handle;
}

export function refreshDrawingAlertBadgesForWidget(widget, rulesOverride) {
  if (!widget || typeof widget !== 'object') return null;
  return ATTACHED_BY_WIDGET.get(widget)?.refreshBadges?.(rulesOverride) ?? null;
}
