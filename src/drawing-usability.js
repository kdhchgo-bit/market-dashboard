/**
 * Drawing usability enhancements (V02):
 * 1. Auto inline text editing right after placing text-content drawings,
 *    plus double-click inline editing on existing text-content drawings.
 * 2. Fill-interior hit testing for filled drawings whose upstream distance()
 *    only checks edges (triangle, parallel-channel), so clicking/dragging
 *    inside the shape selects and moves it consistently.
 */
import {
  drawingSettingsSchema,
  getDrawingTool,
  hasDrawingTool,
  registerDrawingTool,
} from 'openalgo-charts/draw';

const DEFAULT_FONT_SIZE = 14;
const DEFAULT_LINE_HEIGHT_RATIO = 1.35;
const DEFAULT_FONT_FAMILY = 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
const HIT_THRESHOLD_PX = 8;

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Patch filled drawing tools whose upstream distance() ignores interior fill,
 * so clicking/dragging inside the filled area selects and moves the shape.
 * Idempotent.
 */
export function patchFilledDrawingHitTest() {
  if (hasDrawingTool('triangle')) {
    const tri = getDrawingTool('triangle');
    if (tri && !tri.__v02FillHitPatched && typeof tri.distance === 'function') {
      const baseDistance = tri.distance;
      registerDrawingTool({
        ...tri,
        __v02FillHitPatched: true,
        distance(x, y, hit) {
          if (hit?.drawing?.style?.fill !== false && Array.isArray(hit.pts) && hit.pts.length >= 3) {
            if (pointInPolygon(x, y, hit.pts.slice(0, 3))) return 0;
          }
          return baseDistance(x, y, hit);
        },
      });
    }
  }

  if (hasDrawingTool('parallel-channel')) {
    const ch = getDrawingTool('parallel-channel');
    if (ch && !ch.__v02FillHitPatched && typeof ch.distance === 'function') {
      const baseDistance = ch.distance;
      registerDrawingTool({
        ...ch,
        __v02FillHitPatched: true,
        distance(x, y, hit) {
          if (hit?.drawing?.style?.fill !== false && Array.isArray(hit.pts) && hit.pts.length >= 3) {
            const [a, b, c] = hit.pts;
            const dy = c.y - (a.y + 0.5 * (b.y - a.y));
            const poly = [
              a,
              b,
              { x: b.x, y: b.y + dy },
              { x: a.x, y: a.y + dy },
            ];
            if (pointInPolygon(x, y, poly)) return 0;
          }
          return baseDistance(x, y, hit);
        },
      });
    }
  }
}

export function isTextContentTool(toolId) {
  if (typeof toolId !== 'string' || !toolId) return false;
  try {
    return drawingSettingsSchema(toolId)?.textIsContent === true;
  } catch {
    return false;
  }
}

function buildFontString(textStyle, fontSize) {
  const italic = textStyle?.italic === true ? 'italic ' : '';
  const bold = textStyle?.bold === true ? '700 ' : '';
  const family =
    typeof textStyle?.fontFamily === 'string' && textStyle.fontFamily.trim()
      ? textStyle.fontFamily
      : DEFAULT_FONT_FAMILY;
  return `${italic}${bold}${fontSize}px ${family}`;
}

function hexRelativeLuminance(hex) {
  if (typeof hex !== 'string') return null;
  const clean = hex.trim().replace(/^#/, '');
  let full = clean;
  if (clean.length === 3) {
    full = clean.split('').map((c) => c + c).join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const rgb = [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function resolveReadableEditorColor(rawColor, doc) {
  const candidate = typeof rawColor === 'string' ? rawColor.trim() : '';
  if (!candidate) return 'var(--text-strong, inherit)';
  const isLight = doc?.documentElement?.getAttribute?.('data-tv-theme') === 'light';
  const lum = hexRelativeLuminance(candidate);
  if (lum !== null) {
    const panelLum = isLight ? 0.955 : 0.017; // #f8f9fd vs #1e222d
    const contrast = (Math.max(lum, panelLum) + 0.05) / (Math.min(lum, panelLum) + 0.05);
    if (contrast < 3.0) {
      return 'var(--text-strong, inherit)';
    }
  }
  return candidate;
}

function readEditableText(el) {
  if (!el) return '';
  if (typeof el.innerText === 'string') {
    return el.innerText.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  }
  return String(el.textContent ?? '').replace(/\r\n?/g, '\n');
}

function resolveDrawingAnchorPoint(widget, drawing) {
  const { chart, draw } = widget;
  if (typeof draw?.screenPoints === 'function') {
    const pts = draw.screenPoints(drawing.id);
    if (Array.isArray(pts) && pts.length > 0) {
      const idx = drawing.tool === 'callout' && pts.length >= 2 ? 1 : 0;
      const pt = pts[idx] ?? pts[0];
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        return pt;
      }
    }
  }
  const p = drawing.points?.[drawing.tool === 'callout' && drawing.points.length >= 2 ? 1 : 0] ?? drawing.points?.[0];
  if (!p || !chart) return null;
  const x = chart.timeToCoordinate?.(p.time);
  const y = chart.priceToCoordinate?.(p.price, drawing.paneIndex ?? 0);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function getRelativeOffset(rootEl, chartEl) {
  if (!rootEl || !chartEl || rootEl === chartEl) return { left: 0, top: 0 };
  if (typeof rootEl.getBoundingClientRect !== 'function' || typeof chartEl.getBoundingClientRect !== 'function') {
    return { left: 0, top: 0 };
  }
  const r1 = rootEl.getBoundingClientRect();
  const r2 = chartEl.getBoundingClientRect();
  return {
    left: (r2.left ?? 0) - (r1.left ?? 0),
    top: (r2.top ?? 0) - (r1.top ?? 0),
  };
}

function hitTestTextDrawing(widget, paneIndex, x, y) {
  const { chart, draw } = widget;
  if (!chart || !draw || typeof draw.drawings !== 'function') return null;

  const plotRect = chart.plotRect?.(paneIndex) ?? { left: 0, top: 0, width: 10000, height: 10000 };
  const plotLeft = Number.isFinite(plotRect.left) ? plotRect.left : 0;
  const plotTop = Number.isFinite(plotRect.top) ? plotRect.top : 0;
  const localX = x - plotLeft;
  const localY = y - plotTop;

  const pane = chart.panes?.()?.[paneIndex];
  const priceScale = pane?.priceScale ?? chart.priceScale?.() ?? { format: (v) => String(v) };
  const rc = {
    plotWidth: Number.isFinite(plotRect.width) ? plotRect.width : 10000,
    plotHeight: Number.isFinite(plotRect.height) ? plotRect.height : 10000,
    dpr: 1,
    priceScale: typeof priceScale?.format === 'function' ? priceScale : { format: (v) => String(v) },
  };

  const candidates = draw
    .drawings()
    .filter(
      (d) =>
        d
        && (d.paneIndex ?? 0) === paneIndex
        && d.visible !== false
        && d.locked !== true
        && d.policy?.editable !== false
        && d.policy?.selectable !== false
        && isTextContentTool(d.tool),
    )
    .sort((a, b) => (Number.isFinite(b.zIndex) ? b.zIndex : 0) - (Number.isFinite(a.zIndex) ? a.zIndex : 0));

  for (const d of candidates) {
    if (!hasDrawingTool(d.tool)) continue;
    const toolDef = getDrawingTool(d.tool);
    if (typeof toolDef?.distance !== 'function') continue;

    let screenPts = typeof draw.screenPoints === 'function' ? draw.screenPoints(d.id) : null;
    if (!Array.isArray(screenPts) || screenPts.length === 0) {
      screenPts = (d.points ?? [])
        .map((pt) => {
          const px = chart.timeToCoordinate?.(pt.time);
          const py = chart.priceToCoordinate?.(pt.price, paneIndex);
          return Number.isFinite(px) && Number.isFinite(py) ? { x: px, y: py } : null;
        })
        .filter(Boolean);
    }
    if (screenPts.length === 0) continue;

    const plotPts = screenPts.map((pt) => ({ x: pt.x - plotLeft, y: pt.y - plotTop }));
    let dist = null;
    try {
      dist = toolDef.distance(localX, localY, { pts: plotPts, drawing: d, rc });
    } catch {
      dist = null;
    }
    if (dist !== null && Number.isFinite(dist) && dist <= HIT_THRESHOLD_PX) {
      return d;
    }
  }
  return null;
}

/**
 * Attach inline text editing on placement (`draw:add`) and double-click (`dblclick`)
 * for text-content drawings on a chart widget.
 *
 * @param {object} widget
 * @returns {{ openEditor: (id: string, opts?: { selectAll?: boolean }) => any, closeEditor: (commit?: boolean) => void, isOpen: () => boolean, destroy: () => void }}
 */
export function attachDrawingTextEditor(widget) {
  if (!widget?.chart || !widget?.draw) {
    return {
      openEditor: () => null,
      closeEditor: () => {},
      isOpen: () => false,
      destroy: () => {},
    };
  }

  const { chart, draw } = widget;
  const unsubs = [];
  let destroyed = false;
  let activeSession = null;

  function closeEditor(shouldCommit = false) {
    const session = activeSession;
    if (!session) return;
    if (shouldCommit) {
      session.commit();
    } else {
      session.cancel();
    }
  }

  function openEditor(id, { selectAll = false, notify = false } = {}) {
    if (destroyed || !id) return null;
    const notifyBlocked = (msg) => {
      if (!notify) return;
      if (typeof widget.toast === 'function') widget.toast(msg, 'info');
      else widget.context?.toast?.(msg, 'info');
    };
    const drawing = draw.get?.(id);
    if (!drawing || !isTextContentTool(drawing.tool)) return null;
    if (drawing.locked === true) {
      notifyBlocked('잠긴 작도는 텍스트를 편집할 수 없습니다. 잠금을 해제한 뒤 다시 시도하세요.');
      return null;
    }
    if (drawing.policy?.editable === false) {
      notifyBlocked('읽기 전용 작도는 텍스트를 편집할 수 없습니다.');
      return null;
    }

    if (activeSession) {
      activeSession.commit();
    }

    const rootEl = widget.root;
    const doc = rootEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!rootEl || !doc || typeof doc.createElement !== 'function') return null;

    const anchor = resolveDrawingAnchorPoint(widget, drawing);
    if (!anchor) {
      notifyBlocked('해당 텍스트가 차트 화면 밖에 있습니다. 차트를 이동한 뒤 다시 시도하세요.');
      return null;
    }

    const chartEl = chart._container || rootEl.querySelector?.('.oac-chart') || rootEl;
    const offset = getRelativeOffset(rootEl, chartEl);
    const layer = rootEl.querySelector?.('.oac-layer') || rootEl;

    const textStyle = drawing.text ?? { value: '' };
    const fontSize = Number.isFinite(textStyle.fontSize) ? textStyle.fontSize : DEFAULT_FONT_SIZE;
    const lineHeight = fontSize * DEFAULT_LINE_HEIGHT_RATIO;
    const fontStr = buildFontString(textStyle, fontSize);
    const originalValue = typeof textStyle.value === 'string' ? textStyle.value : '';

    const el = doc.createElement('div');
    el.className = 'oac-textedit';
    el.dataset.drawingId = id;
    el.setAttribute('contenteditable', 'plaintext-only');
    if (el.isContentEditable === false) {
      el.setAttribute('contenteditable', 'true');
    }
    el.setAttribute('spellcheck', 'false');
    el.setAttribute('role', 'textbox');
    el.setAttribute('aria-multiline', 'true');
    el.setAttribute('aria-label', '작도 텍스트');
    el.setAttribute('aria-description', 'Enter 키로 저장, Shift+Enter로 줄바꿈, Esc 키로 취소합니다.');
    el.title = 'Enter: 저장 · Shift+Enter: 줄바꿈 · Esc: 취소';
    el.tabIndex = 0;

    const valign = textStyle.valign ?? 'top';
    const align = textStyle.align ?? 'left';
    const estHeight = Math.max(28, Math.ceil(lineHeight + 10));
    const estWidth = textStyle.wrap === true ? Math.max(80, Math.ceil(textStyle.wrapWidth ?? 220)) : 80;
    const topCoord =
      valign === 'middle'
        ? anchor.y - estHeight / 2
        : valign === 'bottom'
          ? anchor.y - estHeight
          : anchor.y;
    const leftBase =
      align === 'center'
        ? anchor.x - estWidth / 2
        : align === 'right'
          ? anchor.x - estWidth
          : anchor.x;

    let leftPx = Math.max(4, Math.round(leftBase + offset.left));
    let topPx = Math.max(4, Math.round(topCoord + offset.top));
    let maxWidthPx = null;
    if (typeof rootEl.getBoundingClientRect === 'function') {
      const rootRect = rootEl.getBoundingClientRect();
      if (Number.isFinite(rootRect?.width) && rootRect.width > estWidth + 16) {
        leftPx = Math.min(leftPx, Math.round(rootRect.width - estWidth - 8));
        if (textStyle.wrap !== true) {
          maxWidthPx = Math.max(80, Math.round(rootRect.width - leftPx - 8));
        }
      }
      if (Number.isFinite(rootRect?.height) && rootRect.height > estHeight + 16) {
        topPx = Math.min(topPx, Math.round(rootRect.height - estHeight - 8));
      }
    }

    el.style.position = 'absolute';
    el.style.zIndex = '40';
    el.style.left = `${leftPx}px`;
    el.style.top = `${topPx}px`;
    el.style.font = fontStr;
    el.style.lineHeight = `${lineHeight}px`;
    el.style.color = resolveReadableEditorColor(textStyle.color ?? drawing.style?.color, doc);
    el.style.textAlign = align;
    el.style.minWidth = '80px';
    el.style.minHeight = `${estHeight}px`;
    el.style.whiteSpace = textStyle.wrap === true ? 'pre-wrap' : 'pre';
    if (textStyle.wrap === true) {
      el.style.width = `${estWidth}px`;
    } else if (maxWidthPx !== null) {
      el.style.maxWidth = `${maxWidthPx}px`;
      el.style.overflowX = 'auto';
    }
    el.textContent = originalValue;

    let closed = false;

    const cleanupDom = (restoreFocus = false) => {
      if (closed) return;
      closed = true;
      const hadFocus = doc.activeElement === el;
      if (activeSession?.el === el) {
        activeSession = null;
      }
      el.remove?.();
      if (restoreFocus && hadFocus && typeof chartEl?.focus === 'function') {
        chartEl.focus();
      }
    };

    const commit = (restoreFocus = false) => {
      if (closed) return;
      const nextValue = readEditableText(el);
      cleanupDom(restoreFocus);
      const latest = draw.get?.(id);
      if (!latest || latest.locked === true || latest.policy?.editable === false) return;
      if (nextValue !== originalValue) {
        const applyUpdate = () => {
          draw.update?.(id, {
            text: {
              ...(latest.text ?? { value: '' }),
              value: nextValue,
            },
          });
        };
        if (typeof widget.history?.transact === 'function' && !widget.history.isDestroyed) {
          widget.history.transact(applyUpdate, 'text');
        } else {
          applyUpdate();
        }
        widget._rail?.refresh?.();
      }
    };

    const cancel = (restoreFocus = false) => {
      if (closed) return;
      cleanupDom(restoreFocus);
    };

    const stopOnly = (ev) => {
      ev.stopPropagation?.();
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'click', 'dblclick', 'contextmenu', 'keyup', 'keypress']) {
      el.addEventListener?.(type, stopOnly);
    }

    el.addEventListener?.('keydown', (ev) => {
      if (ev.key !== 'Tab') {
        ev.stopPropagation?.();
      }
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault?.();
        cancel(true);
        return;
      }
      if (ev.key === 'Enter' && (!ev.shiftKey || ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault?.();
        commit(true);
      }
    });

    el.addEventListener?.('blur', () => {
      commit(false);
    });

    layer.appendChild?.(el);
    el.focus?.();

    try {
      const win = doc.defaultView;
      if (win && typeof win.getSelection === 'function' && typeof doc.createRange === 'function') {
        const range = doc.createRange();
        range.selectNodeContents(el);
        if (!selectAll) {
          range.collapse(false);
        }
        const sel = win.getSelection();
        sel?.removeAllRanges?.();
        sel?.addRange?.(range);
      }
    } catch {
      // Ignore selection API errors in headless/mock DOM environments.
    }

    activeSession = { id, el, commit, cancel, isOpen: () => !closed };
    return activeSession;
  }

  // 1. Auto-open inline text editor immediately after placing a text-content drawing.
  const offAdd = chart.on?.('draw:add', (payload) => {
    if (destroyed || !payload?.drawing) return;
    if (payload.history === true) return;
    const d = payload.drawing;
    if (!isTextContentTool(d.tool)) return;
    if (d.locked === true || d.policy?.editable === false) return;
    // During DrawingController._commit(), activeTool() still equals d.tool when draw:add fires.
    // External draw.add(), paste(), duplicate(), and restore() do not have activeTool() === d.tool.
    if (draw.activeTool?.() !== d.tool) return;

    const id = d.id;
    const defaultText = hasDrawingTool(d.tool) ? getDrawingTool(d.tool)?.defaultText?.value : undefined;
    const isDefaultVal = !d.text?.value || (typeof defaultText === 'string' && d.text.value === defaultText);
    queueMicrotask(() => {
      if (destroyed || !draw.get?.(id)) return;
      openEditor(id, { selectAll: isDefaultVal });
    });
  });

  // 2. Open inline text editor on double-click of a text-content drawing.
  const offDblClick = chart.on?.('dblclick', (event) => {
    if (destroyed || !event || event.handled) return;
    if (draw.activeTool?.() != null || draw.erasing?.()) return;
    const paneIndex = Number.isInteger(event.paneIndex) ? event.paneIndex : 0;
    const hit = hitTestTextDrawing(widget, paneIndex, event.x, event.y);
    if (!hit) return;
    event.handled = true;
    draw.select?.(hit.id);
    openEditor(hit.id, { selectAll: false });
  });

  // 3. Commit editor cleanly if viewport moves or context changes.
  const commitIfOpen = () => {
    if (activeSession) activeSession.commit();
  };
  const offPan = chart.on?.('pan', commitIfOpen);
  const offZoom = chart.on?.('zoom', commitIfOpen);
  const offContext = chart.on?.('data:context', commitIfOpen);
  const offDestroy = chart.on?.('destroy', () => destroy());

  for (const off of [offAdd, offDblClick, offPan, offZoom, offContext, offDestroy]) {
    if (typeof off === 'function') unsubs.push(off);
  }

  widget.editDrawingText = (id, opts) => openEditor(id, { notify: true, ...opts });

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    closeEditor(false);
    for (const off of unsubs.splice(0)) {
      try { off(); } catch { /* ignore */ }
    }
    if (widget.editDrawingText) {
      delete widget.editDrawingText;
    }
  }

  return {
    openEditor,
    closeEditor,
    isOpen: () => Boolean(activeSession?.isOpen?.()),
    destroy,
  };
}
