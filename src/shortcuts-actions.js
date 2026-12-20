/**
 * Action map factory connecting MarketDesk keyboard shortcuts (`src/shortcuts.js`)
 * to `openalgo-charts` widget APIs, `chart-interactions`, and workspace callbacks.
 *
 * Implements all canonical actions defined in:
 * - 통합요청/인터페이스_shortcuts.md
 * - 통합요청/인터페이스_chart-interactions.md
 */

const TIME_ZOOM_IN_FACTOR = 1.2;
const TIME_ZOOM_OUT_FACTOR = 1 / 1.2;
const PRICE_ZOOM_IN_FACTOR = 1.2;
const PRICE_ZOOM_OUT_FACTOR = 1 / 1.2;
const PAN_BARS_STEP = 5;
const PAN_PRICE_RATIO = 0.1;

const MAGNET_CYCLE = ['off', 'weak', 'strong'];

const TOOL_ID_BY_ACTION = Object.freeze({
  'tool.trendLine': 'trend-line',
  'tool.ray': 'ray',
  'tool.extendedLine': 'extended-line',
  'tool.arrow': 'arrow',
  'tool.horizontalLine': 'horizontal-line',
  'tool.horizontalRay': 'horizontal-ray',
  'tool.verticalLine': 'vertical-line',
  'tool.crossLine': 'cross-line',
  'tool.parallelChannel': 'parallel-channel',
  'tool.fibRetracement': 'fib-retracement',
  'tool.fibExtension': 'fib-extension',
  'tool.rectangle': 'rectangle',
  'tool.text': 'text',
  'tool.brush': 'brush',
  'tool.highlighter': 'highlighter',
  'tool.measure': 'measure',
});

const TOOL_LABEL_BY_ID = Object.freeze({
  'trend-line': '추세선',
  ray: '반직선',
  'extended-line': '연장선',
  arrow: '화살표',
  'horizontal-line': '수평선',
  'horizontal-ray': '수평 반직선',
  'vertical-line': '수직선',
  'cross-line': '십자선',
  'parallel-channel': '평행 채널',
  'fib-retracement': '피보나치 되돌림',
  'fib-extension': '피보나치 확장',
  rectangle: '사각형',
  text: '텍스트',
  brush: '브러시(자유곡선)',
  highlighter: '형광펜',
  measure: '측정',
});

const INTERVAL_CODES = Object.freeze(['1m', '5m', '15m', '1h', '4h', '1d', '1w']);

/**
 * Create a shortcut actions map for `createShortcutManager({ actions })`.
 *
 * @param {object} [deps]
 * @param {() => any} [deps.getActiveWidget]
 * @param {() => any} [deps.getChartInteractions]
 * @param {() => any} [deps.openSymbolSearch]
 * @param {(panel: 'right' | 'bottom' | 'shortcuts') => any} [deps.togglePanel]
 * @param {(preset: '1x1' | '1x2' | '2x2') => any} [deps.setLayout]
 * @param {() => any} [deps.saveWorkspace]
 * @param {(overlay: 'footprint' | 'tpo' | 'heatmap') => any} [deps.toggleOverlay]
 * @param {(interval: string, widget?: any) => any} [deps.setInterval]
 * @param {() => any} [deps.toggleFullscreen]
 * @param {(active: boolean, heldKeys?: string[]) => any} [deps.onHoldMagnet]
 * @param {(active: boolean, heldKeys?: string[]) => any} [deps.onHoldSnap]
 * @param {(info: { action: string, toolId: string, label: string }) => any} [deps.onToolSelected]
 * @returns {Record<string, (...args: any[]) => boolean>}
 */
export function createShortcutActions({
  getActiveWidget = () => null,
  getChartInteractions = () => null,
  openSymbolSearch = null,
  togglePanel = null,
  setLayout = null,
  saveWorkspace = null,
  toggleOverlay = null,
  setInterval = null,
  toggleFullscreen = null,
  onHoldMagnet = null,
  onHoldSnap = null,
  onToolSelected = null,
} = {}) {
  let savedMagnetMode = null;

  function withWidget(fn) {
    const widget = getActiveWidget?.();
    if (!widget) return false;
    return fn(widget) !== false;
  }

  function withDraw(fn) {
    return withWidget((widget) => {
      const draw = widget.draw;
      if (!draw) return false;
      return fn(draw, widget) !== false;
    });
  }

  function withInteractions(fn) {
    const ci = getChartInteractions?.();
    if (!ci) return false;
    return fn(ci) !== false;
  }

  function hasSelectedDrawing() {
    const draw = getActiveWidget?.()?.draw;
    if (!draw) return false;
    if (typeof draw.selection === 'function') {
      const sel = draw.selection();
      if (Array.isArray(sel)) return sel.length > 0;
      if (sel != null) return true;
    }
    if (typeof draw.selected === 'function') {
      return draw.selected() != null;
    }
    return false;
  }

  // 방향키로 작도를 옮길 때만 차트 이동을 막는다(메뉴·버튼의 이동 명령은 그대로).
  const arrowMovesDrawing = (event) => Boolean(event?.key?.startsWith?.('Arrow')) && hasSelectedDrawing();

  function invokeCallback(fn, ...args) {
    if (typeof fn !== 'function') return false;
    return fn(...args) !== false;
  }

  const actions = {
    // 3.1 chart.*
    'chart.zoomTimeIn': () => withInteractions((ci) => {
      if (typeof ci.zoomTime !== 'function') return false;
      ci.zoomTime(TIME_ZOOM_IN_FACTOR);
      return true;
    }),
    'chart.zoomTimeOut': () => withInteractions((ci) => {
      if (typeof ci.zoomTime !== 'function') return false;
      ci.zoomTime(TIME_ZOOM_OUT_FACTOR);
      return true;
    }),
    'chart.zoomPriceIn': () => withInteractions((ci) => {
      if (typeof ci.zoomPrice !== 'function') return false;
      ci.zoomPrice(PRICE_ZOOM_IN_FACTOR);
      return true;
    }),
    'chart.zoomPriceOut': () => withInteractions((ci) => {
      if (typeof ci.zoomPrice !== 'function') return false;
      ci.zoomPrice(PRICE_ZOOM_OUT_FACTOR);
      return true;
    }),
    'chart.panLeft': (event) => {
      if (arrowMovesDrawing(event)) return false;
      return withInteractions((ci) => {
        if (typeof ci.panBars !== 'function') return false;
        ci.panBars(-PAN_BARS_STEP);
        return true;
      });
    },
    'chart.panRight': (event) => {
      if (arrowMovesDrawing(event)) return false;
      return withInteractions((ci) => {
        if (typeof ci.panBars !== 'function') return false;
        ci.panBars(PAN_BARS_STEP);
        return true;
      });
    },
    'chart.panUp': (event) => {
      if (arrowMovesDrawing(event)) return false;
      return withInteractions((ci) => {
        if (typeof ci.panPrice !== 'function') return false;
        ci.panPrice(PAN_PRICE_RATIO);
        return true;
      });
    },
    'chart.panDown': (event) => {
      if (arrowMovesDrawing(event)) return false;
      return withInteractions((ci) => {
        if (typeof ci.panPrice !== 'function') return false;
        ci.panPrice(-PAN_PRICE_RATIO);
        return true;
      });
    },
    'chart.scrollToLatest': () => withInteractions((ci) => {
      if (typeof ci.scrollToLatest !== 'function') return false;
      ci.scrollToLatest();
      return true;
    }),
    'chart.undo': () => withWidget((widget) => {
      if (typeof widget.history?.undo === 'function' && !widget.history.isDestroyed) {
        widget.history.undo();
        widget._rail?.refresh?.();
        return true;
      }
      if (typeof widget.draw?.undo === 'function') {
        widget.draw.undo();
        widget._rail?.refresh?.();
        return true;
      }
      return false;
    }),
    'chart.redo': () => withWidget((widget) => {
      if (typeof widget.history?.redo === 'function' && !widget.history.isDestroyed) {
        widget.history.redo();
        widget._rail?.refresh?.();
        return true;
      }
      if (typeof widget.draw?.redo === 'function') {
        widget.draw.redo();
        widget._rail?.refresh?.();
        return true;
      }
      return false;
    }),
    'chart.screenshot': () => withWidget((widget) => {
      if (typeof widget.chart?.downloadScreenshot !== 'function') return false;
      widget.chart.downloadScreenshot();
      return true;
    }),

    // 3.2 scale.*
    'scale.toggleAuto': () => withInteractions((ci) => {
      if (typeof ci.setAutoScale !== 'function' || typeof ci.getScaleState !== 'function') return false;
      ci.setAutoScale(!ci.getScaleState().auto);
      return true;
    }),
    'scale.toggleLog': () => withInteractions((ci) => {
      if (typeof ci.setLog !== 'function' || typeof ci.getScaleState !== 'function') return false;
      ci.setLog(!ci.getScaleState().log);
      return true;
    }),
    'scale.togglePercent': () => withInteractions((ci) => {
      if (typeof ci.setPercent !== 'function' || typeof ci.getScaleState !== 'function') return false;
      ci.setPercent(!ci.getScaleState().percent);
      return true;
    }),
    'scale.invert': () => withInteractions((ci) => {
      if (typeof ci.invert !== 'function') return false;
      ci.invert();
      return true;
    }),
    'scale.reset': () => withInteractions((ci) => {
      if (typeof ci.resetScales !== 'function') return false;
      ci.resetScales();
      return true;
    }),

    // 3.3 tool.*
    'tool.cursor': (event) => withDraw((draw, widget) => {
      const isEscape = event?.key === 'Escape';
      const hasStateInspect =
        typeof draw.activeTool === 'function'
        || typeof draw.erasing === 'function'
        || typeof draw.selection === 'function';

      if (isEscape && hasStateInspect) {
        const wasErasing = typeof draw.erasing === 'function' && Boolean(draw.erasing());
        const activeTool = typeof draw.activeTool === 'function' ? draw.activeTool() : null;
        const selected = typeof draw.selection === 'function' ? draw.selection() : [];
        const hasSelection = Array.isArray(selected) ? selected.length > 0 : selected != null;

        if (wasErasing) {
          draw.setEraser?.(false);
          widget?._rail?.refresh?.();
          return true;
        }
        if (activeTool != null) {
          if (typeof draw.cancel === 'function') {
            draw.cancel();
          }
          if (typeof draw.activeTool !== 'function' || draw.activeTool() != null) {
            draw.setTool?.(null);
          }
          if (typeof draw.activeTool !== 'function' || draw.activeTool() == null) {
            widget?._rail?.setDrawLock?.(false);
          }
          widget?._rail?.refresh?.();
          return true;
        }
        if (hasSelection && typeof draw.select === 'function') {
          draw.select(null);
          widget?._rail?.refresh?.();
          return true;
        }
        return false;
      }

      let handled = false;
      if (typeof draw.setEraser === 'function') {
        draw.setEraser(false);
        handled = true;
      }
      if (typeof draw.setTool === 'function') {
        draw.setTool(null);
        handled = true;
      }
      if (handled) {
        widget?._rail?.setDrawLock?.(false);
        widget?._rail?.refresh?.();
      }
      return handled;
    }),
    'tool.toggleMagnet': () => withDraw((draw) => {
      if (typeof draw.setOptions !== 'function') return false;
      const current = typeof draw.magnetMode === 'function' ? draw.magnetMode() : 'off';
      const idx = MAGNET_CYCLE.indexOf(current);
      const next = idx >= 0 ? MAGNET_CYCLE[(idx + 1) % MAGNET_CYCLE.length] : 'weak';
      draw.setOptions({ magnet: next });
      return true;
    }),
    'tool.eraser': () => withDraw((draw) => {
      if (typeof draw.setEraser !== 'function') return false;
      const active = typeof draw.erasing === 'function' ? Boolean(draw.erasing()) : false;
      draw.setEraser(!active);
      return true;
    }),
    'tool.deleteSelected': (event) => withDraw((draw, widget) => {
      if (typeof draw.selection !== 'function') return false;
      if (typeof draw.removeMany !== 'function' && typeof draw.remove !== 'function') return false;
      // While placing a multi-point drawing, let Backspace drop the last anchor in widget keymap.
      if (event?.key === 'Backspace' && typeof draw.activeTool === 'function' && draw.activeTool() != null) {
        return false;
      }
      const rawSelected = draw.selection();
      const ids = Array.isArray(rawSelected)
        ? rawSelected.filter((id) => typeof id === 'string' && id.length > 0)
        : (typeof rawSelected === 'string' && rawSelected.length > 0 ? [rawSelected] : []);
      if (ids.length === 0) {
        return false;
      }
      const deletable = typeof draw.get === 'function'
        ? ids.filter((id) => {
            const item = draw.get(id);
            if (!item) return true;
            if (item.policy?.editable === false) return false;
            if (item.locked === true) return false;
            return true;
          })
        : ids;
      if (deletable.length === 0) {
        return false;
      }
      const runDelete = () => {
        if (typeof draw.removeMany === 'function') {
          draw.removeMany(deletable);
        } else {
          draw.remove(deletable);
        }
      };
      if (typeof widget?.history?.transact === 'function') {
        widget.history.transact(runDelete, 'delete');
      } else {
        runDelete();
      }
      widget?._rail?.refresh?.();
      return true;
    }),
    'tool.clearAll': () => withDraw((draw) => {
      if (typeof draw.clear !== 'function') return false;
      draw.clear();
      return true;
    }),

    // 3.4 symbol.*
    'symbol.search': () => invokeCallback(openSymbolSearch),

    // 3.5 panel.*, layout.*, workspace.*, window.*, overlay.*
    'panel.toggleRight': () => invokeCallback(togglePanel, 'right'),
    'panel.toggleBottom': () => invokeCallback(togglePanel, 'bottom'),
    'panel.shortcuts': () => invokeCallback(togglePanel, 'shortcuts'),
    'layout.preset1x1': () => invokeCallback(setLayout, '1x1'),
    'layout.preset1x2': () => invokeCallback(setLayout, '1x2'),
    'layout.preset2x2': () => invokeCallback(setLayout, '2x2'),
    'workspace.save': () => invokeCallback(saveWorkspace),
    'window.fullscreen': () => invokeCallback(toggleFullscreen),
    'overlay.toggleFootprint': () => invokeCallback(toggleOverlay, 'footprint'),
    'overlay.toggleTpo': () => invokeCallback(toggleOverlay, 'tpo'),
    'overlay.toggleHeatmap': () => invokeCallback(toggleOverlay, 'heatmap'),

    // Hold-state shortcuts (Control -> magnet, Shift -> snap)
    'hold.magnet': (active, heldKeys) => {
      const isActive = Boolean(active);
      const widget = getActiveWidget?.();
      const draw = widget?.draw;

      if (draw && typeof draw.setOptions === 'function') {
        if (isActive) {
          if (savedMagnetMode === null) {
            const current = typeof draw.magnetMode === 'function' ? draw.magnetMode() : 'off';
            savedMagnetMode = current ?? 'off';
          }
          const next = savedMagnetMode === 'off' ? 'weak' : 'off';
          draw.setOptions({ magnet: next });
        } else if (savedMagnetMode !== null) {
          draw.setOptions({ magnet: savedMagnetMode });
          savedMagnetMode = null;
        }
      } else if (!isActive) {
        savedMagnetMode = null;
      }

      if (typeof onHoldMagnet === 'function') {
        onHoldMagnet(isActive, heldKeys);
      }
      return Boolean(draw || onHoldMagnet);
    },
    'hold.snap': (active, heldKeys) => {
      const isActive = Boolean(active);
      const widget = getActiveWidget?.();
      const draw = widget?.draw;

      if (typeof draw?.setSnap === 'function') {
        draw.setSnap(isActive);
      }
      if (typeof onHoldSnap === 'function') {
        onHoldSnap(isActive, heldKeys);
      }
      return Boolean(draw?.setSnap || onHoldSnap);
    },
  };

  for (const [actionName, toolId] of Object.entries(TOOL_ID_BY_ACTION)) {
    actions[actionName] = () => withDraw((draw) => {
      if (typeof draw.setTool !== 'function') return false;
      if (draw.setTool(toolId) === false) return false;
      if (typeof onToolSelected === 'function') {
        onToolSelected({
          action: actionName,
          toolId,
          label: TOOL_LABEL_BY_ID[toolId] || toolId,
        });
      }
      return true;
    });
  }

  for (const tf of INTERVAL_CODES) {
    actions[`interval.${tf}`] = () => {
      const widget = getActiveWidget?.();
      if (typeof setInterval === 'function') {
        return setInterval(tf, widget) !== false;
      }
      if (typeof widget?.setInterval === 'function') {
        widget.setInterval(tf);
        return true;
      }
      return false;
    };
  }

  // Compatibility aliases for bindings in src/shortcuts.js
  actions['chart.resetView'] = actions['scale.reset'];
  actions['chart.toggleLogScale'] = actions['scale.toggleLog'];
  actions['chart.togglePercentScale'] = actions['scale.togglePercent'];
  actions['chart.invertScale'] = actions['scale.invert'];
  actions['chart.zoomIn'] = actions['chart.zoomTimeIn'];
  actions['chart.zoomOut'] = actions['chart.zoomTimeOut'];
  actions['chart.stepLeft'] = (event) => {
    if (arrowMovesDrawing(event)) return false;
    return withInteractions((ci) => {
      if (typeof ci.panBars !== 'function') return false;
      ci.panBars(-1);
      return true;
    });
  };
  actions['chart.stepRight'] = (event) => {
    if (arrowMovesDrawing(event)) return false;
    return withInteractions((ci) => {
      if (typeof ci.panBars !== 'function') return false;
      ci.panBars(1);
      return true;
    });
  };
  actions['draw.trendline'] = actions['tool.trendLine'];
  actions['draw.horizontalLine'] = actions['tool.horizontalLine'];
  actions['draw.verticalLine'] = actions['tool.verticalLine'];
  actions['draw.fibonacci'] = actions['tool.fibRetracement'];
  actions['draw.horizontalRay'] = actions['tool.horizontalRay'];
  actions['draw.undo'] = actions['chart.undo'];
  actions['draw.redo'] = actions['chart.redo'];
  actions['draw.deleteSelected'] = actions['tool.deleteSelected'];
  actions['desk.symbolSearch'] = actions['symbol.search'];
  actions['desk.layout1x1'] = actions['layout.preset1x1'];
  actions['desk.layout1x2'] = actions['layout.preset1x2'];
  actions['desk.layout2x2'] = actions['layout.preset2x2'];
  actions['desk.toggleRightDock'] = actions['panel.toggleRight'];
  actions['desk.toggleBottomDock'] = actions['panel.toggleBottom'];
  actions['desk.saveWorkspace'] = actions['workspace.save'];
  actions['desk.fullscreen'] = actions['window.fullscreen'];
  actions['desk.escape'] = actions['tool.cursor'];
  actions['desk.shortcutsHelp'] = actions['panel.shortcuts'];

  return actions;
}

export default createShortcutActions;
