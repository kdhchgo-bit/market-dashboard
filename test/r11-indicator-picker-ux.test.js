import test from 'node:test';
import assert from 'node:assert/strict';
import { registerBuiltinIndicators } from 'openalgo-charts/indicators';
import {
  mountKoreanIndicatorPicker,
  formatIndicatorInfoTitle,
} from '../src/desk-indicators.js';

registerBuiltinIndicators();

function createMockDoc() {
  const doc = {
    activeElement: null,
    head: null,
    body: null,
    createElement: null,
    addEventListener() {},
    removeEventListener() {},
  };

  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      children: [],
      parentNode: null,
      style: {},
      dataset: {},
      attributes: new Map(),
      listeners: new Map(),
      hidden: false,
      disabled: false,
      value: '',
      _text: '',
      get textContent() {
        return this._text || this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      classList: {
        add(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.add(c));
          node.className = [...s].join(' ');
        },
        remove(...cls) {
          const s = new Set(node.className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => s.delete(c));
          node.className = [...s].join(' ');
        },
        toggle(c, force) {
          const has = node.className.split(/\s+/).includes(c);
          const on = force === undefined ? !has : Boolean(force);
          if (on) this.add(c);
          else this.remove(c);
          return on;
        },
        contains(c) {
          return node.className.split(/\s+/).includes(c);
        },
      },
      setAttribute(k, v) {
        node.attributes.set(k, String(v));
      },
      getAttribute(k) {
        return node.attributes.has(k) ? node.attributes.get(k) : null;
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        node.parentNode?.removeChild(node);
      },
      addEventListener(ev, fn) {
        if (!node.listeners.has(ev)) node.listeners.set(ev, new Set());
        node.listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        node.listeners.get(ev)?.delete(fn);
      },
      focus() {
        doc.activeElement = node;
      },
      scrollIntoView() {},
      dispatch(ev, payload = {}) {
        const event = {
          target: node,
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          ...payload,
        };
        for (const fn of [...(node.listeners.get(ev) || [])]) {
          fn(event);
        }
        return event;
      },
      click() {
        if (node.disabled) return;
        return node.dispatch('click');
      },
      contains(el) {
        if (el === node) return true;
        return node.children.some((c) => c.contains(el));
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel.startsWith('.')) {
            return n.className.split(/\s+/).includes(sel.slice(1));
          }
          const attrMatch = /^([a-z0-9-]+)\[([a-z0-9-]+)\]$/i.exec(sel);
          if (attrMatch) {
            return n.tagName.toLowerCase() === attrMatch[1].toLowerCase() && n.attributes.has(attrMatch[2]);
          }
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
    };
    return node;
  };

  doc.createElement = (tag) => makeNode(tag);
  doc.head = makeNode('head');
  doc.body = makeNode('body');
  return doc;
}

function createMockChart(initial = []) {
  const active = [...initial];
  const listeners = new Map();
  const emit = (ev, payload) => {
    for (const fn of [...(listeners.get(ev) || [])]) fn(payload);
  };
  return {
    indicators: () => active,
    addIndicator(id, opts = {}) {
      let vis = opts.visible !== false;
      const inst = {
        id: `inst_${active.length + 1}_${id}`,
        indicatorId: id,
        name: id.toUpperCase(),
        policy: () => ({ listed: true, removable: opts.removable !== false }),
        ...(opts.noVisibility
          ? {}
          : {
              visible: () => vis,
              setVisible: (v) => {
                vis = Boolean(v);
                emit('objects:change', {});
              },
            }),
      };
      active.push(inst);
      emit('objects:change', {});
      return inst;
    },
    removeIndicator(id) {
      const idx = active.findIndex((x) => x.id === id);
      if (idx >= 0) {
        active.splice(idx, 1);
        emit('indicatorRemoved', { id });
      }
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
  };
}

test('R11-B3-1: picker CSS enforces flexible list height, 360-560px dialog bounds, hidden clear button, and light theme tokens', () => {
  const doc = createMockDoc();
  const chart = createMockChart();
  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast() {},
    openOverlay: (_el, o) => () => o?.onClose?.(),
  });

  const styleEl = doc.head.querySelector('style[data-md-ind-picker-style]');
  assert.ok(styleEl, 'picker style element should be injected');
  const css = styleEl.textContent;

  assert.match(css, /min-width:\s*min\(360px/);
  assert.match(css, /max-width:\s*min\(560px/);
  assert.match(css, /height:\s*min\(660px,\s*calc\(100% - 24px\)\)/);
  assert.match(css, /\.oac-pick__list\s*\{[^}]*flex:\s*1 1 0;[^}]*min-height:\s*180px;[^}]*max-height:\s*none;/s);
  assert.match(css, /\.oac-dialog__body\s*\{[^}]*overflow-y:\s*auto;/s);
  assert.match(css, /\.md-ind-picker__clear\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  assert.match(css, /:root\[data-tv-theme="light"\] \.oac-widget \.oac-pick\.md-ind-picker/);

  handle.close();
});

test('R11-B3-2: applied indicators support hide/show toggle, duplicate numbering, and removal', () => {
  const doc = createMockDoc();
  const chart = createMockChart();
  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast() {},
    openOverlay: (_el, o) => () => o?.onClose?.(),
  });

  chart.addIndicator('rsi');
  let runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows.length, 1);

  // Single instance should not show #1 number
  assert.equal(runningRows[0].querySelector('.oac-pick__running-number').textContent, '');

  // Hide indicator via toggle button
  const toggleBtn = runningRows[0].querySelector('.md-ind-picker__running-toggle');
  assert.ok(toggleBtn);
  assert.equal(toggleBtn.textContent, '숨기기');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

  toggleBtn.click();
  runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows[0].classList.contains('is-hidden'), true);
  assert.equal(runningRows[0].querySelector('.md-ind-picker__running-state')?.textContent, '숨김');
  assert.equal(runningRows[0].querySelector('.md-ind-picker__running-toggle').textContent, '표시');
  assert.equal(runningRows[0].querySelector('.md-ind-picker__running-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(chart.indicators()[0].visible(), false);

  // Show indicator again
  runningRows[0].querySelector('.md-ind-picker__running-toggle').click();
  runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows[0].classList.contains('is-hidden'), false);
  assert.equal(runningRows[0].querySelector('.md-ind-picker__running-state'), null);
  assert.equal(chart.indicators()[0].visible(), true);

  // Adding duplicate RSI shows #1 and #2
  chart.addIndicator('rsi');
  runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows.length, 2);
  assert.equal(runningRows[0].querySelector('.oac-pick__running-number').textContent, '#1');
  assert.equal(runningRows[1].querySelector('.oac-pick__running-number').textContent, '#2');

  // Instance without setVisible disables toggle button gracefully
  chart.addIndicator('sma', { noVisibility: true });
  runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows[2].querySelector('.md-ind-picker__running-toggle').disabled, true);

  // Remove first RSI instance
  runningRows[0].querySelector('.oac-pick__remove').click();
  runningRows = handle.el.querySelectorAll('.oac-pick__running-row');
  assert.equal(runningRows.length, 2);

  handle.close();
});

test('R11-B3-3: description panel formats titles without duplicate acronyms and updates on hover and keyboard navigation', () => {
  assert.equal(
    formatIndicatorInfoTitle({ ko: '상대강도지수 (RSI)', en: 'Relative Strength Index (RSI)' }),
    '상대강도지수 · Relative Strength Index (RSI)'
  );
  assert.equal(
    formatIndicatorInfoTitle({ ko: '볼린저 밴드', en: 'Bollinger Bands' }),
    '볼린저 밴드 · Bollinger Bands'
  );
  assert.equal(
    formatIndicatorInfoTitle({ ko: 'MACD', en: 'MACD' }),
    'MACD'
  );

  const doc = createMockDoc();
  const chart = createMockChart();
  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast() {},
    openOverlay: (_el, o) => () => o?.onClose?.(),
  });

  const rows = handle.el.querySelectorAll('.md-ind-picker__row');
  assert.ok(rows.length >= 2);
  const infoTitle = handle.el.querySelector('.md-ind-picker__info-title');
  const infoMeta = handle.el.querySelector('.md-ind-picker__info-meta');
  assert.ok(infoMeta.children.length >= 2, 'infoMeta should show category and placement badges');

  const firstTitle = infoTitle.textContent;
  // Hover second row -> updates info panel
  rows[1].dispatch('mouseenter');
  const secondTitle = infoTitle.textContent;
  assert.notEqual(secondTitle, firstTitle);

  // Hover first row, then press ArrowDown -> keyboard nav overrides hoveredItem
  rows[0].dispatch('mouseenter');
  assert.equal(infoTitle.textContent, firstTitle);
  handle.el.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(infoTitle.textContent, secondTitle);

  handle.close();
});

test('R11-B3-4: search UX handles initial focus, IME guard, two-step Escape, category fallback action, and empty search reset', () => {
  const doc = createMockDoc();
  const chart = createMockChart();
  const handle = mountKoreanIndicatorPicker({
    chart,
    document: doc,
    toast() {},
    openOverlay: (_el, o) => () => o?.onClose?.(),
  });

  const search = handle.el.querySelector('.md-ind-picker__search');
  const clearBtn = handle.el.querySelector('.md-ind-picker__clear');
  const lead = handle.el.querySelector('.oac-dialog__lead');

  assert.equal(doc.activeElement, search, 'search input should receive initial focus');
  assert.equal(clearBtn.hidden, true, 'clear button hidden when search is empty');

  // Type query -> clear button visible, footer lead shows result count
  search.value = 'rsi';
  search.dispatch('input');
  assert.equal(clearBtn.hidden, false);
  assert.match(lead.textContent, /^검색 결과 \d+종/);

  // IME composing Enter should be ignored (not add indicator)
  handle.el.dispatch('keydown', { key: 'Enter', isComposing: true });
  assert.equal(chart.indicators().length, 0);

  // Switch to a category tab where 'rsi' has 0 matches -> shows fallback action button
  const zeroMatchTab = handle.el.querySelectorAll('.md-ind-picker__tab').find(
    (b) => {
      const cat = b.getAttribute('data-category');
      if (cat === '전체' || cat === '즐겨찾기' || b.hidden) return false;
      return b.querySelector('.md-ind-picker__tab-count')?.textContent === '0';
    }
  );
  assert.ok(zeroMatchTab, 'should have a visible category tab with 0 matches for rsi');
  zeroMatchTab.click();
  const fallbackBtn = handle.el.querySelector('.md-ind-picker__empty-action');
  assert.ok(fallbackBtn, 'should show fallback button to view matches in 전체');
  assert.match(fallbackBtn.textContent, /전체 분류에서 보기/);
  fallbackBtn.click();
  assert.ok(handle.el.querySelectorAll('.md-ind-picker__row').length > 0, 'fallback switches to 전체 and shows matches');

  // Non-matching query -> shows 검색어 지우기 reset button
  search.value = 'zzznomatch999';
  search.dispatch('input');
  const resetBtn = handle.el.querySelector('.md-ind-picker__empty-action');
  assert.ok(resetBtn);
  assert.equal(resetBtn.textContent, '검색어 지우기');
  resetBtn.click();
  assert.equal(search.value, '');
  assert.equal(clearBtn.hidden, true);

  // Two-step Escape: first clears query without closing, second closes dialog
  search.value = 'ema';
  search.dispatch('input');
  const esc1 = handle.el.dispatch('keydown', { key: 'Escape' });
  assert.equal(esc1.propagationStopped, true);
  assert.equal(search.value, '');
  assert.equal(handle.isOpen(), true);

  handle.el.dispatch('keydown', { key: 'Escape' });
  assert.equal(handle.isOpen(), false);
});
