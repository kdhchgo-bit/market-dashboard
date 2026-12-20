const RIGHT_TABS = new Set(['watchlist', 'screener', 'alerts', 'editor']);
const BOTTOM_TABS = new Set(['depth', 'order-history', 'strategy-results', 'logs', 'journal']);
const DOCK_LIMITS = {
  right: { min: 240, max: 560 },
  bottom: { min: 140, max: 460 },
};
const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden',
]);

const DEFAULT_STATE = {
  rightOpen: true,
  rightTab: 'watchlist',
  rightWidth: 340,
  bottomOpen: false,
  bottomTab: 'depth',
  bottomHeight: 220,
};

function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function parsePositiveLimit(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function isTextInput(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable || Boolean(target.closest?.('[contenteditable]:not([contenteditable="false"])'))) {
    return true;
  }
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = String(target.getAttribute?.('type') || target.type || 'text').trim().toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(type);
}

export function createPanelManager({
  rightDock,
  bottomDock,
  rightResizer,
  bottomResizer,
  rightToggle,
  bottomToggle,
  maxBottomHeight,
  depthMinHeight,
  onTabActive,
  onStateChange,
} = {}) {
  const configuredBottomMax = parsePositiveLimit(maxBottomHeight ?? bottomDock?.dataset?.maxHeight) ?? DOCK_LIMITS.bottom.max;
  const configuredDepthMin = parsePositiveLimit(depthMinHeight ?? bottomDock?.dataset?.depthMinHeight);
  const limits = {
    right: { ...DOCK_LIMITS.right },
    bottom: { min: DOCK_LIMITS.bottom.min, max: Math.max(DOCK_LIMITS.bottom.min, configuredBottomMax) },
  };

  function getEffectiveBottomMax() {
    const stack = bottomDock?.parentElement;
    const stackHeight = Number(stack?.clientHeight) || 0;
    if (stackHeight > limits.bottom.min) {
      let siblingOverhead = 0;
      if (typeof stack?.querySelector === 'function') {
        for (const sel of ['#bar-replay-host', '#engine-error-banner']) {
          const el = stack.querySelector(sel);
          if (el && !el.hidden) {
            const h = Number(el.offsetHeight ?? el.clientHeight) || 0;
            if (h > 0) siblingOverhead += h;
          }
        }
      }
      const safeCap = Math.max(limits.bottom.min, Math.floor(stackHeight - 160 - siblingOverhead));
      return Math.min(limits.bottom.max, safeCap);
    }
    return limits.bottom.max;
  }

  function getEffectiveRightMax() {
    const shell = rightDock?.parentElement;
    const shellWidth = Number(shell?.clientWidth) || 0;
    const winWidth = typeof window !== 'undefined' ? (Number(window.innerWidth) || 0) : 0;
    const viewportWidth = shellWidth > 0 ? shellWidth : winWidth;
    let cap = limits.right.max;
    if (viewportWidth > 0) {
      const ratio = viewportWidth <= 900 ? 0.44 : viewportWidth <= 1366 ? 0.42 : 0.55;
      const ratioCap = Math.floor(viewportWidth * ratio);
      const roomCap = Math.floor(viewportWidth - 280);
      cap = Math.min(cap, ratioCap, roomCap > 0 ? roomCap : ratioCap);
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && rightDock) {
      try {
        const cssMax = parseFloat(window.getComputedStyle(rightDock)?.maxWidth);
        if (Number.isFinite(cssMax) && cssMax > 0) {
          cap = Math.min(cap, Math.floor(cssMax));
        }
      } catch {}
    }
    return Math.max(limits.right.min, cap);
  }

  function normalizeState(next = {}, base = DEFAULT_STATE) {
    const rightMax = getEffectiveRightMax();
    const bottomMax = getEffectiveBottomMax();
    return {
      rightOpen: typeof next.rightOpen === 'boolean' ? next.rightOpen : base.rightOpen,
      rightTab: RIGHT_TABS.has(next.rightTab) ? next.rightTab : base.rightTab,
      rightWidth: clamp(next.rightWidth, limits.right.min, rightMax, Math.min(rightMax, base.rightWidth)),
      bottomOpen: typeof next.bottomOpen === 'boolean' ? next.bottomOpen : base.bottomOpen,
      bottomTab: BOTTOM_TABS.has(next.bottomTab) ? next.bottomTab : base.bottomTab,
      bottomHeight: clamp(next.bottomHeight, limits.bottom.min, bottomMax, Math.min(bottomMax, base.bottomHeight)),
    };
  }

  let state = { ...DEFAULT_STATE };
  let activeTabs = { right: null, bottom: null };
  let savedDepthBaseHeight = null;
  const cleanups = [];

  function syncDockDom(side, dock, resizer, toggle, open, activeTab, sizeProp, cssVar, sizePx) {
    if (typeof document !== 'undefined' && document.documentElement?.style) {
      document.documentElement.style.setProperty(cssVar, `${sizePx}px`);
    }
    if (dock) {
      dock.hidden = !open;
      dock.style[sizeProp] = `${sizePx}px`;
      if (side === 'right' && dock.classList && typeof dock.classList.toggle === 'function') {
        dock.classList.toggle('is-compact-head', sizePx < 316);
      }
      for (const tabEl of dock.querySelectorAll('[role="tab"][data-tab]')) {
        const selected = tabEl.dataset.tab === activeTab;
        tabEl.setAttribute('aria-selected', String(selected));
        tabEl.tabIndex = selected ? 0 : -1;
      }
      for (const panelEl of dock.querySelectorAll('[role="tabpanel"][data-panel]')) {
        panelEl.hidden = panelEl.dataset.panel !== activeTab;
      }
    }
    if (resizer) {
      const min = limits[side].min;
      const max = side === 'bottom' ? getEffectiveBottomMax() : getEffectiveRightMax();
      if (!dock?.contains(resizer)) resizer.hidden = !open;
      resizer.setAttribute('aria-orientation', side === 'right' ? 'vertical' : 'horizontal');
      resizer.setAttribute('aria-valuemin', String(min));
      resizer.setAttribute('aria-valuemax', String(max));
      resizer.setAttribute('aria-valuenow', String(sizePx));
      resizer.setAttribute('aria-valuetext', `${sizePx}px`);
    }
    if (toggle) {
      toggle.setAttribute('aria-expanded', String(open));
    }
  }

  function notifyTabTransitions() {
    const nextActive = {
      right: state.rightOpen ? state.rightTab : null,
      bottom: state.bottomOpen ? state.bottomTab : null,
    };
    for (const side of ['right', 'bottom']) {
      const prev = activeTabs[side];
      const next = nextActive[side];
      if (prev === next) continue;
      if (prev) onTabActive?.({ dock: side, tab: prev, active: false });
      activeTabs[side] = next;
      if (next) onTabActive?.({ dock: side, tab: next, active: true });
    }
  }

  function notifyViewportResize() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
      window.dispatchEvent(new Event('resize'));
    }
  }

  function render({ emitChange = false } = {}) {
    syncDockDom('right', rightDock, rightResizer, rightToggle, state.rightOpen, state.rightTab, 'width', '--right-width', state.rightWidth);
    syncDockDom('bottom', bottomDock, bottomResizer, bottomToggle, state.bottomOpen, state.bottomTab, 'height', '--bottom-height', state.bottomHeight);
    notifyTabTransitions();
    if (emitChange) onStateChange?.(getState());
  }

  function getState() {
    return { ...state };
  }

  function applyState(next, { silent = false } = {}) {
    const prev = state;
    const nextState = normalizeState(next, prev);
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    const restoreRightFocus = prev.rightOpen && !nextState.rightOpen && Boolean(rightDock && activeEl && rightDock.contains?.(activeEl));
    const restoreBottomFocus = prev.bottomOpen && !nextState.bottomOpen && Boolean(bottomDock && activeEl && bottomDock.contains?.(activeEl));
    state = nextState;
    render({ emitChange: !silent });
    if (restoreRightFocus) rightToggle?.focus?.();
    if (restoreBottomFocus) bottomToggle?.focus?.();
    return getState();
  }

  function toggleRight(force) {
    const open = typeof force === 'boolean' ? force : !state.rightOpen;
    return applyState({ rightOpen: open });
  }

  function toggleBottom(force) {
    const open = typeof force === 'boolean' ? force : !state.bottomOpen;
    const patch = { bottomOpen: open };
    if (open && state.bottomTab === 'depth' && configuredDepthMin && state.bottomHeight < configuredDepthMin) {
      patch.bottomHeight = Math.min(configuredDepthMin, getEffectiveBottomMax());
    }
    return applyState(patch);
  }

  function openRightTab(tab) {
    if (!RIGHT_TABS.has(tab)) return getState();
    return applyState({ rightOpen: true, rightTab: tab });
  }

  function openBottomTab(tab) {
    if (!BOTTOM_TABS.has(tab)) return getState();
    const patch = { bottomOpen: true, bottomTab: tab };
    if (tab === 'depth' && configuredDepthMin && state.bottomHeight < configuredDepthMin) {
      patch.bottomHeight = Math.min(configuredDepthMin, getEffectiveBottomMax());
    }
    return applyState(patch);
  }

  function bindDock(side, dock, toggle) {
    if (!dock) return;
    const onClick = event => {
      const tabBtn = event.target?.closest?.('[role="tab"][data-tab]');
      if (tabBtn && dock.contains(tabBtn)) {
        const tab = tabBtn.dataset.tab;
        if (side === 'right') openRightTab(tab);
        else openBottomTab(tab);
        return;
      }
      const depthExpandBtn = event.target?.closest?.('[data-depth-expand]');
      if (side === 'bottom' && depthExpandBtn && dock.contains(depthExpandBtn)) {
        const expanded = depthExpandBtn.getAttribute?.('aria-pressed') === 'true';
        const depthPanel = dock.querySelector?.('#depth');
        if (depthPanel?.style) depthPanel.style.minHeight = '';
        const cap = getEffectiveBottomMax();
        if (expanded) {
          if (savedDepthBaseHeight == null) savedDepthBaseHeight = state.bottomHeight;
          const stackH = Number(dock.parentElement?.clientHeight) || 0;
          const preferred = stackH > 0 ? Math.round(stackH * 0.62) : 520;
          const target = Math.min(cap, Math.max(configuredDepthMin || 360, preferred));
          applyState({ bottomOpen: true, bottomHeight: target });
        } else {
          const fallbackHeight = configuredDepthMin ? Math.min(configuredDepthMin, cap) : DEFAULT_STATE.bottomHeight;
          const target = Math.min(cap, savedDepthBaseHeight ?? fallbackHeight);
          savedDepthBaseHeight = null;
          applyState({ bottomHeight: target });
        }
        notifyViewportResize();
        return;
      }
      const closeBtn = event.target?.closest?.('[data-dock-close], .dock-head [data-close]');
      if (closeBtn && dock.contains(closeBtn)) {
        if (side === 'right') toggleRight(false);
        else toggleBottom(false);
        toggle?.focus?.();
      }
    };
    const onKeyDown = event => {
      if (event.defaultPrevented) return;
      const tabBtn = event.target?.closest?.('[role="tab"][data-tab]');
      if (
        tabBtn
        && dock.contains(tabBtn)
        && !event.altKey
        && !event.ctrlKey
        && !event.metaKey
        && (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End')
      ) {
        const tablist = tabBtn.closest?.('[role="tablist"]') || dock;
        const tabs = [...tablist.querySelectorAll('[role="tab"][data-tab]')].filter(el => !el.disabled && !el.hidden);
        const currentIndex = tabs.indexOf(tabBtn);
        if (currentIndex !== -1 && tabs.length > 0) {
          event.preventDefault();
          let nextIndex = currentIndex;
          if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
          else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
          else if (event.key === 'Home') nextIndex = 0;
          else if (event.key === 'End') nextIndex = tabs.length - 1;
          const nextTab = tabs[nextIndex];
          if (nextTab) {
            if (side === 'right') openRightTab(nextTab.dataset.tab);
            else openBottomTab(nextTab.dataset.tab);
            nextTab.focus?.();
          }
        }
        return;
      }
      if (event.key !== 'Escape') return;
      if (!dock.contains(event.target) || isTextInput(event.target)) return;
      event.preventDefault();
      if (side === 'right') toggleRight(false);
      else toggleBottom(false);
      toggle?.focus?.();
    };
    dock.addEventListener('click', onClick);
    dock.addEventListener('keydown', onKeyDown);
    cleanups.push(() => {
      dock.removeEventListener('click', onClick);
      dock.removeEventListener('keydown', onKeyDown);
    });
  }

  function bindResizer(side, resizer) {
    if (!resizer) return;
    const min = limits[side].min;
    const getMax = () => (side === 'bottom' ? getEffectiveBottomMax() : getEffectiveRightMax());
    resizer.setAttribute('aria-valuemin', String(min));
    resizer.setAttribute('aria-valuemax', String(getMax()));
    let dragging = null;
    let lostCaptureBound = false;
    let lastDoubleClickResetAt = 0;

    const resetSize = () => {
      if (side === 'right') {
        applyState({ rightWidth: DEFAULT_STATE.rightWidth });
      } else {
        const defaultH = state.bottomTab === 'depth' && configuredDepthMin
          ? Math.min(configuredDepthMin, getEffectiveBottomMax())
          : DEFAULT_STATE.bottomHeight;
        applyState({ bottomHeight: defaultH });
      }
    };

    const stopDrag = event => {
      if (!dragging || (event?.pointerId != null && event.pointerId !== dragging.pointerId)) return;
      const pointerId = dragging.pointerId;
      dragging = null;
      if (lostCaptureBound) {
        resizer.removeEventListener('lostpointercapture', stopDrag);
        lostCaptureBound = false;
      }
      if (resizer.hasPointerCapture?.(pointerId)) {
        resizer.releasePointerCapture(pointerId);
      }
      delete resizer.dataset.dragging;
      if (typeof document !== 'undefined') document.body?.classList?.remove('is-resizing-dock');
      onStateChange?.(getState());
    };

    const onPointerDown = event => {
      if (event.button != null && event.button !== 0) return;
      if (event.detail >= 2) {
        event.preventDefault();
        lastDoubleClickResetAt = Date.now();
        resetSize();
        return;
      }
      event.preventDefault();
      const max = getMax();
      let startWidth = state.rightWidth;
      if (side === 'right') {
        const renderedWidth = Number(rightDock?.offsetWidth ?? rightDock?.clientWidth) || 0;
        const effectiveWidth = renderedWidth > 0 ? Math.min(state.rightWidth, renderedWidth) : state.rightWidth;
        startWidth = clamp(effectiveWidth, min, max, Math.min(max, state.rightWidth));
        if (startWidth !== state.rightWidth) {
          state = { ...state, rightWidth: startWidth };
          syncDockDom('right', rightDock, rightResizer, rightToggle, state.rightOpen, state.rightTab, 'width', '--right-width', state.rightWidth);
        }
      }
      dragging = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWidth,
        startHeight: state.bottomHeight,
      };
      resizer.dataset.dragging = 'true';
      if (typeof document !== 'undefined') document.body?.classList?.add('is-resizing-dock');
      if (!lostCaptureBound) {
        resizer.addEventListener('lostpointercapture', stopDrag);
        lostCaptureBound = true;
      }
      resizer.setPointerCapture?.(event.pointerId);
    };

    const onPointerMove = event => {
      if (!dragging || event.pointerId !== dragging.pointerId) return;
      const max = getMax();
      if (side === 'right') {
        const nextWidth = clamp(dragging.startWidth + (dragging.startX - event.clientX), min, max, state.rightWidth);
        if (nextWidth !== state.rightWidth) {
          state = { ...state, rightWidth: nextWidth };
          syncDockDom('right', rightDock, rightResizer, rightToggle, state.rightOpen, state.rightTab, 'width', '--right-width', state.rightWidth);
        }
      } else {
        const nextHeight = clamp(dragging.startHeight + (dragging.startY - event.clientY), min, max, state.bottomHeight);
        if (nextHeight !== state.bottomHeight) {
          state = { ...state, bottomHeight: nextHeight };
          syncDockDom('bottom', bottomDock, bottomResizer, bottomToggle, state.bottomOpen, state.bottomTab, 'height', '--bottom-height', state.bottomHeight);
        }
      }
    };

    const onDblClick = event => {
      event?.preventDefault?.();
      if (Date.now() - lastDoubleClickResetAt < 400) return;
      resetSize();
    };

    const onKeyDown = event => {
      const step = event.shiftKey ? 32 : 12;
      const max = getMax();
      if (side === 'right' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const delta = event.key === 'ArrowLeft' ? step : -step;
        applyState({ rightWidth: state.rightWidth + delta });
      } else if (side === 'bottom' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        const delta = event.key === 'ArrowUp' ? step : -step;
        applyState({ bottomHeight: state.bottomHeight + delta });
      } else if (event.key === 'Home') {
        event.preventDefault();
        applyState(side === 'right' ? { rightWidth: min } : { bottomHeight: min });
      } else if (event.key === 'End') {
        event.preventDefault();
        applyState(side === 'right' ? { rightWidth: max } : { bottomHeight: max });
      } else if (event.key === 'Enter') {
        event.preventDefault();
        resetSize();
      }
    };

    const prevOnDblClick = resizer.ondblclick ?? null;
    resizer.ondblclick = onDblClick;
    resizer.addEventListener('pointerdown', onPointerDown);
    resizer.addEventListener('pointermove', onPointerMove);
    resizer.addEventListener('pointerup', stopDrag);
    resizer.addEventListener('pointercancel', stopDrag);
    resizer.addEventListener('keydown', onKeyDown);
    cleanups.push(() => {
      if (typeof document !== 'undefined') document.body?.classList?.remove('is-resizing-dock');
      if (lostCaptureBound) {
        resizer.removeEventListener('lostpointercapture', stopDrag);
        lostCaptureBound = false;
      }
      if (resizer.ondblclick === onDblClick) resizer.ondblclick = prevOnDblClick;
      resizer.removeEventListener('pointerdown', onPointerDown);
      resizer.removeEventListener('pointermove', onPointerMove);
      resizer.removeEventListener('pointerup', stopDrag);
      resizer.removeEventListener('pointercancel', stopDrag);
      resizer.removeEventListener('keydown', onKeyDown);
    });
  }

  function bindToggle(side, toggle) {
    if (!toggle) return;
    const onClick = () => {
      if (side === 'right') toggleRight();
      else toggleBottom();
    };
    toggle.addEventListener('click', onClick);
    cleanups.push(() => toggle.removeEventListener('click', onClick));
  }

  bindDock('right', rightDock, rightToggle);
  bindDock('bottom', bottomDock, bottomToggle);
  bindResizer('right', rightResizer);
  bindResizer('bottom', bottomResizer);
  bindToggle('right', rightToggle);
  bindToggle('bottom', bottomToggle);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && (rightDock || bottomDock)) {
    const onViewportResize = () => {
      if (rightDock) {
        const rightCap = getEffectiveRightMax();
        if (state.rightWidth > rightCap) {
          state = { ...state, rightWidth: rightCap };
          syncDockDom('right', rightDock, rightResizer, rightToggle, state.rightOpen, state.rightTab, 'width', '--right-width', state.rightWidth);
        } else if (rightResizer) {
          rightResizer.setAttribute('aria-valuemax', String(rightCap));
        }
      }
      if (bottomDock) {
        const cap = getEffectiveBottomMax();
        if (state.bottomHeight > cap) {
          state = { ...state, bottomHeight: cap };
          syncDockDom('bottom', bottomDock, bottomResizer, bottomToggle, state.bottomOpen, state.bottomTab, 'height', '--bottom-height', state.bottomHeight);
        } else if (bottomResizer) {
          bottomResizer.setAttribute('aria-valuemax', String(cap));
        }
      }
    };
    const boundWindow = window;
    boundWindow.addEventListener('resize', onViewportResize);
    cleanups.push(() => boundWindow.removeEventListener?.('resize', onViewportResize));
  }

  render({ emitChange: false });

  if (typeof document !== 'undefined') {
    const deskBar = document.querySelector?.('header.desk-bar');
    if (deskBar) {
      const toolbarOverflow = mountToolbarOverflow(deskBar);
      cleanups.push(() => toolbarOverflow.destroy());
    }
  }

  return {
    toggleRight,
    toggleBottom,
    openRightTab,
    openBottomTab,
    getState,
    applyState,
    destroy() {
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
    },
  };
}


const TOOLBAR_OVERFLOW_ORDER = [
  'workspace-import',
  'workspace-export',
  'workspace-delete',
  'workspace-rename',
  'bar-replay-open',
  'chart-time-link',
  'chart-layout',
  'heatmap-settings',
  'footprint-options',
  'tpo-options',
  'tpo',
  'footprint',
  'heatmap-overlay',
  'leaders',
  'workspace-save',
  'venue',
  'workspace-select',
];

export function mountToolbarOverflow(bar) {
  if (!bar || typeof document === 'undefined') {
    return { relayout() {}, close() {}, destroy() {} };
  }
  const wrap = bar.querySelector('#desk-bar-more-wrap');
  const trigger = bar.querySelector('#desk-bar-more');
  const menu = bar.querySelector('#desk-bar-more-menu');
  if (!wrap || !trigger || !menu) {
    return { relayout() {}, close() {}, destroy() {} };
  }

  const slots = new Map();
  const orderedIds = TOOLBAR_OVERFLOW_ORDER.filter(id => Boolean(bar.querySelector('#' + id)));
  let isOpen = false;
  let relayouting = false;
  let rafId = null;

  function ensureSlot(id, el) {
    if (slots.has(id)) return slots.get(id);
    const marker = document.createComment('overflow-slot:' + id);
    if (el.parentNode) el.parentNode.insertBefore(marker, el);
    const info = { el, marker };
    slots.set(id, info);
    return info;
  }

  function restoreAll() {
    for (const id of orderedIds) {
      const info = slots.get(id);
      if (!info) continue;
      if (info.el.parentNode === menu && info.marker.parentNode) {
        info.marker.parentNode.insertBefore(info.el, info.marker.nextSibling);
      }
    }
  }

  function getMenuItems() {
    if (typeof menu.querySelectorAll !== 'function') return [];
    return Array.from(menu.querySelectorAll('button, select, input, a[href], [tabindex]:not([tabindex="-1"])'))
      .filter(el => !el.hidden && !el.disabled && el.getAttribute?.('aria-hidden') !== 'true');
  }

  function setMenuOpen(open, { restoreFocus = false, focusFirst = false } = {}) {
    const next = Boolean(open) && !wrap.hidden;
    isOpen = next;
    menu.hidden = !next;
    trigger.setAttribute('aria-expanded', String(next));
    mutationObserver?.takeRecords();
    if (next && focusFirst) {
      getMenuItems()[0]?.focus?.();
    } else if (!next && restoreFocus) {
      trigger.focus?.();
    }
  }

  function isBarOverflowing() {
    const clientWidth = bar.clientWidth;
    if (!clientWidth) return false;
    if (bar.scrollWidth > clientWidth + 1) return true;
    if (typeof bar.getBoundingClientRect !== 'function') return false;
    const barRect = bar.getBoundingClientRect();
    if (!barRect || !(barRect.width > 0)) return false;
    const winWidth = typeof window !== 'undefined' && Number(window.innerWidth) > 0
      ? Number(window.innerWidth)
      : barRect.right;
    const limitRight = Math.min(barRect.right, winWidth) - 1;
    const actions = bar.querySelector?.('.actions');
    const actRect = actions && typeof actions.getBoundingClientRect === 'function'
      ? actions.getBoundingClientRect()
      : null;
    if (actRect && actRect.width > 0 && actRect.right > limitRight) return true;
    if (!wrap.hidden && actRect && actRect.width > 0 && typeof wrap.getBoundingClientRect === 'function') {
      const wrapRect = wrap.getBoundingClientRect();
      if (wrapRect && wrapRect.width > 0 && wrapRect.right > actRect.left + 1) return true;
    }
    const shortcutsBtn = bar.querySelector?.('#shortcuts-open');
    if (shortcutsBtn && !shortcutsBtn.hidden && typeof shortcutsBtn.getBoundingClientRect === 'function') {
      const btnRect = shortcutsBtn.getBoundingClientRect();
      if (btnRect && btnRect.width > 0 && btnRect.right > limitRight) return true;
    }
    const settingsBtn = bar.querySelector?.('#settings-open');
    if (settingsBtn && !settingsBtn.hidden && typeof settingsBtn.getBoundingClientRect === 'function') {
      const setRect = settingsBtn.getBoundingClientRect();
      if (setRect && setRect.width > 0 && setRect.right > limitRight) return true;
    }
    return false;
  }

  function relayout() {
    if (relayouting) return;
    relayouting = true;
    try {
      restoreAll();
      menu.hidden = true;
      wrap.hidden = true;
      const clientWidth = bar.clientWidth;
      if (!clientWidth || !isBarOverflowing()) {
        setMenuOpen(false);
        return;
      }

      wrap.hidden = false;
      let moved = 0;
      for (const id of orderedIds) {
        if (!isBarOverflowing()) break;
        const el = bar.querySelector('#' + id);
        if (!el || el.hidden) continue;
        ensureSlot(id, el);
        if (typeof menu.insertBefore === 'function' && menu.firstChild) {
          menu.insertBefore(el, menu.firstChild);
        } else {
          menu.appendChild(el);
        }
        moved += 1;
      }

      if (moved === 0) {
        wrap.hidden = true;
        setMenuOpen(false);
      } else {
        trigger.setAttribute('aria-label', '더보기 메뉴 (' + moved + '개)');
        menu.hidden = !isOpen;
      }
    } finally {
      mutationObserver?.takeRecords();
      relayouting = false;
    }
  }

  function scheduleRelayout() {
    if (relayouting) return;
    if (typeof requestAnimationFrame === 'function') {
      if (rafId != null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        relayout();
      });
    } else {
      relayout();
    }
  }

  const onTriggerClick = event => {
    event.stopPropagation();
    setMenuOpen(!isOpen, { focusFirst: !isOpen });
  };
  const onMenuClick = event => {
    const target = event.target?.closest?.('button');
    if (target && menu.contains(target)) {
      setMenuOpen(false);
    }
  };
  const onDocClick = event => {
    if (!isOpen) return;
    if (!wrap.contains(event.target)) setMenuOpen(false);
  };
  const onDocKeyDown = event => {
    if (!isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false, { restoreFocus: true });
      return;
    }
    if (menu.contains?.(event.target) && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End')) {
      const items = getMenuItems();
      if (!items.length) return;
      const idx = items.indexOf(event.target);
      let nextIdx = idx;
      if (event.key === 'ArrowDown') nextIdx = idx < 0 ? 0 : (idx + 1) % items.length;
      else if (event.key === 'ArrowUp') nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = items.length - 1;
      event.preventDefault();
      items[nextIdx]?.focus?.();
    }
  };

  trigger.addEventListener('click', onTriggerClick);
  menu.addEventListener('click', onMenuClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown, true);

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => scheduleRelayout());
    resizeObserver.observe(bar);
    // 막대 폭은 그대로인데 안쪽 항목만 늦게 넓어지는 경우(늦게 적용되는 스타일·글꼴, 선택 목록 채움)도 다시 계산한다.
    for (const child of Array.from(bar.children || [])) {
      resizeObserver.observe(child);
      for (const inner of Array.from(child.children || [])) {
        if (inner !== menu) resizeObserver.observe(inner);
      }
    }
  }
  document.fonts?.ready?.then(() => scheduleRelayout());
  const onWinResize = () => scheduleRelayout();
  if (typeof window !== 'undefined') window.addEventListener('resize', onWinResize);

  let mutationObserver = null;
  if (typeof MutationObserver === 'function') {
    mutationObserver = new MutationObserver(() => scheduleRelayout());
    mutationObserver.observe(bar, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'style', 'class'],
    });
  }

  relayout();

  return {
    relayout,
    close: () => setMenuOpen(false),
    destroy() {
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (typeof window !== 'undefined') window.removeEventListener('resize', onWinResize);
      trigger.removeEventListener('click', onTriggerClick);
      menu.removeEventListener('click', onMenuClick);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeyDown, true);
      setMenuOpen(false);
      restoreAll();
      for (const { marker } of slots.values()) marker.remove();
      slots.clear();
    },
  };
}
