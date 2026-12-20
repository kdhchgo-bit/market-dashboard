import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountToolbarOverflow } from '../src/panel-manager.js';
import { createFootprintRowBar } from '../src/footprint-view.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function createDomHarness() {
  const docListeners = new Map();
  const makeEl = (tag, { id = '', width = 80, hidden = false } = {}) => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      id,
      _width: width,
      hidden,
      disabled: false,
      style: {},
      textContent: '',
      value: '',
      focused: false,
      parentNode: null,
      parentElement: null,
      children: [],
      ownerDocument: null,
      get firstChild() {
        return this.children[0] ?? null;
      },
      get className() {
        return [...classes].join(' ');
      },
      set className(val) {
        classes.clear();
        for (const c of String(val || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add(...cs) { cs.forEach((c) => classes.add(c)); },
        remove(...cs) { cs.forEach((c) => classes.delete(c)); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c);
          else classes.delete(c);
          return next;
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      focus() { this.focused = true; doc.activeElement = this; },
      appendChild(child) {
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) {
          const idx = child.parentNode.children.indexOf(child);
          if (idx >= 0) child.parentNode.children.splice(idx, 1);
        }
        child.parentNode = this;
        child.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
        this.parentElement = null;
      },
      contains(target) {
        return target === this || this.children.some((c) => c.contains?.(target));
      },
      querySelector(sel) {
        if (sel.startsWith('#')) {
          const want = sel.slice(1);
          if (this.id === want) return this;
        } else if (sel.startsWith('.')) {
          const want = sel.slice(1);
          if (classes.has(want)) return this;
        } else if (sel.includes('data-footprint-row-bar-style')) {
          if (attrs.has('data-footprint-row-bar-style')) return this;
        }
        for (const c of this.children) {
          const hit = c.querySelector?.(sel);
          if (hit) return hit;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children ?? []) {
            if (sel.startsWith('.') && c.classList?.contains(sel.slice(1))) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      closest(sel) {
        if (sel === 'button' && this.tagName === 'BUTTON') return this;
        return this.parentNode?.closest?.(sel) ?? null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, ev = {}) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
      },
    };
    return el;
  };

  const doc = {
    activeElement: null,
    head: makeEl('head'),
    body: makeEl('body'),
    createElement(tag, opts) {
      const el = makeEl(tag, opts);
      el.ownerDocument = doc;
      return el;
    },
    createComment(text) {
      return {
        nodeType: 8,
        data: text,
        parentNode: null,
        get nextSibling() {
          if (!this.parentNode) return null;
          const idx = this.parentNode.children.indexOf(this);
          return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null;
        },
        remove() {
          if (!this.parentNode) return;
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        },
      };
    },
    querySelector(sel) {
      return this.head.querySelector(sel) || this.body.querySelector(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, ev = {}) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
    },
  };
  doc.head.ownerDocument = doc;
  doc.body.ownerDocument = doc;
  return { doc, makeEl };
}

test('R11-B6-1: at 1280px with all overlays active, chart-layout folds before overlay toggles so footprint/tpo/heatmap stay together on bar', () => {
  const { doc } = createDomHarness();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const bar = doc.createElement('header', { id: 'desk-bar' });
    const wsMenu = doc.createElement('div', { id: 'workspace-menu' });
    for (const [id, w] of [
      ['workspace-select', 130],
      ['workspace-save', 56],
      ['workspace-rename', 74],
      ['workspace-delete', 54],
      ['workspace-export', 68],
      ['workspace-import', 68],
    ]) {
      wsMenu.appendChild(doc.createElement('button', { id, width: w }));
    }
    bar.appendChild(wsMenu);

    for (const [id, w] of [
      ['leaders', 96],
      ['chart-layout', 80],
      ['footprint', 78],
      ['footprint-options', 102],
      ['tpo', 60],
      ['tpo-options', 84],
      ['heatmap-overlay', 68],
      ['heatmap-settings', 92],
      ['bar-replay-open', 96],
    ]) {
      bar.appendChild(doc.createElement('button', { id, width: w }));
    }

    const wrap = doc.createElement('div', { id: 'desk-bar-more-wrap', width: 68, hidden: true });
    const trigger = doc.createElement('button', { id: 'desk-bar-more', width: 68 });
    const menu = doc.createElement('div', { id: 'desk-bar-more-menu', width: 0, hidden: true });
    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    bar.appendChild(wrap);

    Object.defineProperty(bar, 'clientWidth', { get: () => 1280 });
    Object.defineProperty(bar, 'scrollWidth', {
      get() {
        let total = 680;
        for (const child of bar.children) {
          if (child.hidden || child.nodeType === 8) continue;
          if (child === wsMenu) {
            for (const c of wsMenu.children) {
              if (!c.hidden && c.nodeType !== 8) total += c._width;
            }
          } else {
            total += child._width;
          }
        }
        return total;
      },
    });

    const ctrl = mountToolbarOverflow(bar);
    assert.ok(bar.scrollWidth <= 1281, '1280px topbar fits without overflow');
    assert.equal(menu.contains(bar.querySelector('#chart-layout')), true, 'chart-layout folds before overlay toggles at 1280px');
    assert.equal(menu.contains(bar.querySelector('#footprint')), false, 'footprint stays visible on bar at 1280px');
    assert.equal(menu.contains(bar.querySelector('#tpo')), false, 'tpo stays visible on bar at 1280px');
    assert.equal(menu.contains(bar.querySelector('#heatmap-overlay')), false, 'heatmap-overlay stays visible on bar at 1280px');
    assert.equal(menu.contains(bar.querySelector('#workspace-save')), false, 'workspace-save stays visible on bar at 1280px');
    assert.equal(menu.contains(bar.querySelector('#leaders')), false, 'leaders stays visible on bar at 1280px');
    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('R11-B6-2: mountToolbarOverflow detects #desk-bar-more-wrap overlapping .actions and folds until clear', () => {
  const { doc } = createDomHarness();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = { innerWidth: 960, addEventListener() {}, removeEventListener() {} };
  try {
    const bar = doc.createElement('header', { id: 'desk-bar' });
    bar.clientWidth = 960;
    bar.scrollWidth = 960;
    bar.getBoundingClientRect = () => ({ left: 0, right: 960, width: 960 });

    const importBtn = doc.createElement('button', { id: 'workspace-import' });
    const exportBtn = doc.createElement('button', { id: 'workspace-export' });
    const wrap = doc.createElement('div', { id: 'desk-bar-more-wrap', hidden: true });
    const trigger = doc.createElement('button', { id: 'desk-bar-more' });
    const menu = doc.createElement('div', { id: 'desk-bar-more-menu', hidden: true });
    wrap.appendChild(trigger);
    wrap.appendChild(menu);

    const actions = doc.createElement('div', { id: 'actions' });
    actions.className = 'actions';
    const settingsBtn = doc.createElement('button', { id: 'settings-open' });
    actions.appendChild(settingsBtn);

    // Simulate wrap overlapping actions until at least 2 items fold
    wrap.getBoundingClientRect = () => ({
      left: 720 - menu.children.length * 40,
      right: 790 - menu.children.length * 40,
      width: 70,
    });
    actions.getBoundingClientRect = () => ({ left: 740, right: 950, width: 210 });
    settingsBtn.getBoundingClientRect = () => ({
      left: 900,
      right: menu.children.length === 0 ? 968 : 950,
      width: 50,
    });

    bar.appendChild(importBtn);
    bar.appendChild(exportBtn);
    bar.appendChild(wrap);
    bar.appendChild(actions);

    const ctrl = mountToolbarOverflow(bar);
    assert.equal(menu.children.length, 2, 'must fold items until both settings-open clipping and wrap-vs-actions overlap clear');
    assert.equal(wrap.hidden, false);
    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('R11-B6-3: createFootprintRowBar folds overflowing controls into more menu on narrow width and restores on widen', () => {
  const { doc } = createDomHarness();
  const stack = doc.createElement('div');
  const grid = doc.createElement('div');
  stack.appendChild(grid);
  doc.body.appendChild(stack);

  let barWidth = 560;
  const bar = createFootprintRowBar({
    container: stack,
    insertBefore: grid,
    docked: true,
  });

  // Mount a child in extraSlot so it participates in overflow
  const rowsCtrl = doc.createElement('div', { id: 'rows-control', width: 220 });
  bar.extraSlot.appendChild(rowsCtrl);

  const root = bar.element;
  const widthMap = new Map([
    ['fp-row-bar-title', 42],
    ['fp-row-bar-seg', 150],
    ['fp-row-bar-stepper', 56],
    ['fp-row-bar-group', 210],
    ['fp-row-bar-summary', 150],
    ['fp-row-bar-vzoom', 70],
    ['fp-row-bar-font', 110],
    ['fp-row-bar-settings', 46],
    ['fp-row-bar-extra', 220],
    ['fp-row-bar-more-wrap', 68],
    ['fp-row-bar-collapse', 42],
  ]);

  Object.defineProperty(root, 'clientWidth', { get: () => barWidth });
  Object.defineProperty(root, 'scrollWidth', {
    get() {
      let total = 20;
      for (const c of root.children) {
        if (c.hidden || c.nodeType === 8) continue;
        let w = 40;
        for (const [cls, px] of widthMap.entries()) {
          if (c.classList?.contains(cls)) { w = px; break; }
        }
        total += w + 6;
      }
      return total;
    },
  });

  bar.setVisible(true);
  bar.sync({ rowSizeMode: 'auto' }, { rowSize: 50, avgRows: 8 });

  const moreWrap = root.querySelector('.fp-row-bar-more-wrap');
  const moreBtn = root.querySelector('.fp-row-bar-more');
  const moreMenu = root.querySelector('.fp-row-bar-more-menu');
  const modeSeg = root.querySelector('.fp-row-bar-seg');
  const stepper = root.querySelector('.fp-row-bar-stepper');

  assert.equal(moreWrap.hidden, false, 'more trigger must appear when docked row bar overflows at 560px');
  assert.ok(moreMenu.children.length >= 2, 'secondary controls must fold into .fp-row-bar-more-menu');
  assert.ok(root.scrollWidth <= barWidth + 1, `docked row bar must fit without clipping (${root.scrollWidth} <= ${barWidth})`);
  assert.equal(moreMenu.contains(modeSeg), false, 'mode selector must remain visible on bar');
  assert.equal(moreMenu.contains(stepper), false, 'stepper (-/+) must remain visible on bar');

  // Open menu and close with Escape (restoring focus to trigger)
  moreBtn.dispatch('click', { stopPropagation() {} });
  assert.equal(moreMenu.hidden, false);
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'true');
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(moreMenu.hidden, true);
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(moreBtn.focused, true);

  // Widening to 1400px restores all controls and hides more trigger
  barWidth = 1400;
  bar.relayout();
  assert.equal(moreWrap.hidden, true);
  assert.equal(moreMenu.children.length, 0);
  assert.equal(bar.extraSlot.parentNode, root, 'extraSlot restored to bar root when widened');

  bar.destroy();
});

test('R11-B6-4: createFootprintRowBar collapse toggle shrinks bar, persists to localStorage, and expands cleanly', () => {
  const { doc } = createDomHarness();
  const stack = doc.createElement('div');
  doc.body.appendChild(stack);

  const store = new Map();
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
  };
  try {
    const bar = createFootprintRowBar({ container: stack, docked: true });
    bar.setVisible(true);
    const collapseBtn = bar.element.querySelector('.fp-row-bar-collapse');
    assert.ok(collapseBtn, 'collapse toggle button must exist');
    assert.equal(bar.isCollapsed(), false);
    assert.equal(collapseBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(collapseBtn.textContent, '접기');

    collapseBtn.dispatch('click');
    assert.equal(bar.isCollapsed(), true);
    assert.equal(bar.element.classList.contains('fp-row-bar--collapsed'), true);
    assert.equal(bar.element.getAttribute('data-collapsed'), 'true');
    assert.equal(collapseBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(collapseBtn.textContent, '펼치기 ▾');
    assert.equal(store.get('marketdesk.fpRowBarCollapsed'), '1');

    // Second instance restores persisted collapsed state
    const bar2 = createFootprintRowBar({ container: stack, docked: true });
    assert.equal(bar2.isCollapsed(), true, 'collapsed state restored from localStorage');
    bar2.setCollapsed(false);
    assert.equal(bar2.isCollapsed(), false);
    assert.equal(store.get('marketdesk.fpRowBarCollapsed'), '0');

    bar.destroy();
    bar2.destroy();
  } finally {
    globalThis.localStorage = prevLS;
  }
});

test('R11-B6-5: CSS rules enforce menu specificity reset, anchored TPO collapse hiding, compact row bar height, and LF endings', () => {
  for (const rel of [
    'src/panel-manager.js',
    'src/tv-theme.css',
    'src/footprint-view.js',
    'test/r11-topbar-toolbar.test.js',
  ]) {
    assert.equal(read(rel).includes('\r\n'), false, `${rel} must use LF line endings`);
  }

  const tvCss = read('src/tv-theme.css');
  assert.ok(tvCss.includes('.desk-bar #desk-bar-more-menu > button,'), 'desk-more-menu must override desk-bar order/max-width specificity');
  assert.ok(tvCss.includes('max-height: calc(100dvh - 52px);'), 'desk-more-menu must cap height to viewport');
  assert.ok(tvCss.includes('.desk-status-bar .tpo-settings.tpo-settings--anchored > .tv-tool-collapse-btn'), 'anchored TPO panel hides docked collapse button');

  const fpSrc = read('src/footprint-view.js');
  assert.ok(fpSrc.includes('min-height: 32px;'), 'docked footprint row bar uses compact 32px min-height');
  assert.ok(fpSrc.includes('min-height: 24px;'), 'collapsed footprint row bar shrinks to 24px min-height');
});
