import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountToolbarOverflow } from '../src/panel-manager.js';
import { enhanceDrawingRail, initTvChrome } from '../src/tv-ui-chrome.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function makeOverflowNode(tag, { id = '', hidden = false, width = 80 } = {}) {
  const listeners = new Map();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    id,
    hidden,
    _width: width,
    parentNode: null,
    children: [],
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) {
        const idx = child.parentNode.children.indexOf(child);
        if (idx >= 0) child.parentNode.children.splice(idx, 1);
      }
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    contains(target) {
      return target === this || this.children.some((c) => c.contains?.(target));
    },
    querySelector(sel) {
      const wantedId = sel.startsWith('#') ? sel.slice(1) : '';
      if (wantedId && this.id === wantedId) return this;
      for (const c of this.children) {
        const hit = c.querySelector?.(sel);
        if (hit) return hit;
      }
      return null;
    },
    closest(sel) {
      if (sel === 'button' && this.tagName === 'BUTTON') return this;
      return this.parentNode?.closest?.(sel) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
  };
}

test('T15-1: toggling footprint/tpo/heatmap keeps workspace-save and leaders visible and folds secondary/overflow items first', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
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
    addEventListener() {},
    removeEventListener() {},
  };

  try {
    let viewportWidth = 1522;
    const bar = makeOverflowNode('header', { id: 'bar' });
    const wsMenu = makeOverflowNode('div', { id: 'workspace-menu' });
    for (const [id, w] of [
      ['workspace-select', 130],
      ['workspace-save', 56],
      ['workspace-rename', 74],
      ['workspace-delete', 54],
      ['workspace-export', 68],
      ['workspace-import', 68],
    ]) {
      wsMenu.appendChild(makeOverflowNode('button', { id, width: w }));
    }
    bar.appendChild(wsMenu);

    const fpOpt = makeOverflowNode('button', { id: 'footprint-options', width: 102, hidden: true });
    const tpoOpt = makeOverflowNode('button', { id: 'tpo-options', width: 84, hidden: true });
    const hmOpt = makeOverflowNode('button', { id: 'heatmap-settings', width: 92, hidden: true });

    for (const node of [
      makeOverflowNode('select', { id: 'leaders', width: 96 }),
      makeOverflowNode('select', { id: 'chart-layout', width: 80 }),
      makeOverflowNode('button', { id: 'footprint', width: 78 }),
      fpOpt,
      makeOverflowNode('button', { id: 'tpo', width: 60 }),
      tpoOpt,
      makeOverflowNode('button', { id: 'heatmap-overlay', width: 68 }),
      hmOpt,
      makeOverflowNode('button', { id: 'bar-replay-open', width: 96 }),
    ]) {
      bar.appendChild(node);
    }

    const wrap = makeOverflowNode('div', { id: 'desk-bar-more-wrap', hidden: true, width: 68 });
    const trigger = makeOverflowNode('button', { id: 'desk-bar-more', width: 68 });
    const menu = makeOverflowNode('div', { id: 'desk-bar-more-menu', hidden: true, width: 0 });
    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    bar.appendChild(wrap);

    Object.defineProperty(bar, 'clientWidth', { get: () => viewportWidth });
    Object.defineProperty(bar, 'scrollWidth', {
      get() {
        // Base fixed width: brand (110) + markets (120) + venue (160) + actions (290) = 680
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

    // 1522px: enable heatmap, footprint, tpo one by one and all together
    for (const [fpOn, tpoOn, hmOn] of [
      [false, false, false],
      [false, false, true],
      [true, false, false],
      [false, true, false],
      [true, true, true],
    ]) {
      fpOpt.hidden = !fpOn;
      tpoOpt.hidden = !tpoOn;
      hmOpt.hidden = !hmOn;
      ctrl.relayout();
      assert.ok(bar.scrollWidth <= bar.clientWidth + 1, '1522px bar must fit single line');
      assert.equal(menu.contains(bar.querySelector('#workspace-save')), false, 'workspace-save must stay on bar at 1522px');
      assert.equal(menu.contains(bar.querySelector('#leaders')), false, 'leaders must stay on bar at 1522px');
      assert.equal(menu.contains(bar.querySelector('#footprint')), false, 'footprint toggle must stay on bar at 1522px');
      assert.equal(menu.contains(bar.querySelector('#tpo')), false, 'tpo toggle must stay on bar at 1522px');
      assert.equal(menu.contains(bar.querySelector('#heatmap-overlay')), false, 'heatmap toggle must stay on bar at 1522px');
    }

    // 1280px: workspace-save and leaders still remain on bar; overflowing options go to more menu
    viewportWidth = 1280;
    fpOpt.hidden = false;
    tpoOpt.hidden = false;
    hmOpt.hidden = false;
    ctrl.relayout();
    assert.ok(bar.scrollWidth <= bar.clientWidth + 1, '1280px bar must fit single line');
    assert.equal(menu.contains(bar.querySelector('#workspace-save')), false, 'workspace-save must stay on bar at 1280px');
    assert.equal(menu.contains(bar.querySelector('#leaders')), false, 'leaders must stay on bar at 1280px');
    assert.equal(wrap.hidden, false, 'more menu trigger must be visible at 1280px');

    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('T15-2: enhanceDrawingRail adds up/down scroll indicators when rail overflows and scrolls on click', () => {
  function makeEl(tag) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      hidden: false,
      style: {},
      textContent: '',
      parentElement: null,
      parentNode: null,
      children,
      clientHeight: 400,
      scrollHeight: 600,
      scrollTop: 0,
      offsetHeight: 180,
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle(c, force) {
          if (force) classes.add(c);
          else classes.delete(c);
          return Boolean(force);
        },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(c) {
        c.parentElement = el;
        c.parentNode = el;
        children.push(c);
        return c;
      },
      remove() {
        if (!el.parentNode) return;
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
        el.parentElement = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatch(type, ev = {}) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
      },
      querySelector(sel) {
        if (sel === '.oac-rail__ctl') return children.find((c) => c.className === 'oac-rail__ctl') || null;
        return null;
      },
      scrollTo({ top }) {
        el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, Math.max(0, top));
      },
    };
    return el;
  }

  const stage = makeEl('div');
  const rail = makeEl('div');
  rail.className = 'oac-rail';
  const ctl = makeEl('div');
  ctl.className = 'oac-rail__ctl';
  ctl.offsetHeight = 200;
  rail.appendChild(ctl);
  stage.appendChild(rail);

  const doc = {
    documentElement: { setAttribute() {} },
    body: stage,
    createElement: (tag) => makeEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.oac-rail' ? [rail] : []),
  };
  const win = {
    getComputedStyle: () => ({ position: 'sticky' }),
  };

  assert.equal(enhanceDrawingRail(doc, win), 1);
  assert.equal(enhanceDrawingRail(doc, win), 0, 'idempotent on repeated calls');

  const upBtn = stage.children.find((c) => c.className.includes('tv-rail-scroll-up'));
  const downBtn = stage.children.find((c) => c.className.includes('tv-rail-scroll-down'));
  assert.ok(upBtn && downBtn, 'up/down scroll buttons must be attached to stage');
  assert.equal(upBtn.hidden, true, 'up button hidden at top');
  assert.equal(downBtn.hidden, false, 'down button visible when overflowing');
  assert.equal(downBtn.style.bottom, '200px', 'down button sits directly above sticky controls');

  // Click down scrolls rail and reveals up button
  downBtn.dispatch('click', { stopPropagation() {} });
  assert.ok(rail.scrollTop > 0, 'clicking down scrolls rail downward');
  assert.equal(upBtn.hidden, false, 'up button appears after scrolling down');

  // Scroll to bottom hides down button
  rail.scrollTop = 200;
  rail.dispatch('scroll');
  assert.equal(downBtn.hidden, true, 'down button hides at bottom');

  // When viewport is tall enough (no overflow), both buttons hide
  rail.clientHeight = 650;
  rail.scrollTop = 0;
  enhanceDrawingRail(doc, win);
  assert.equal(upBtn.hidden, true);
  assert.equal(downBtn.hidden, true);

  // initTvChrome().destroy() cleans up rail scroll buttons
  const chrome = initTvChrome({ doc, win });
  chrome.destroy();
  assert.equal(stage.children.filter((c) => c.className.includes('tv-rail-scroll-btn')).length, 0);
});

test('T15-3: CSS and HTML preserve option buttons, stable flex order, compact rail, light theme parity, and LF', () => {
  for (const rel of ['src/panel-manager.js', 'src/tv-theme.css', 'src/tv-ui-chrome.js', 'test/t15-topbar-rail-layout.test.js']) {
    assert.equal(read(rel).includes('\r\n'), false, `${rel} must use LF line endings`);
  }

  const html = read('index.html');
  for (const id of ['footprint-options', 'tpo-options', 'heatmap-settings', 'workspace-save', 'leaders']) {
    assert.ok(html.includes(`id="${id}"`), `index.html must preserve #${id}`);
  }

  const css = read('src/tv-theme.css');
  assert.ok(css.includes('.desk-bar #workspace-menu {\n  display: contents;\n}'), 'workspace-menu uses display: contents for stable flex ordering');
  assert.ok(css.includes('.desk-bar > #footprint-options,\n.desk-bar > #tpo-options,\n.desk-bar > #heatmap-settings {\n  order: 1;\n}'), 'option buttons sit after mode toggles');
  assert.ok(css.includes('.tv-rail-scroll-btn'), 'tv-theme.css styles drawing rail scroll indicators');
  assert.ok(css.includes(':root[data-tv-theme="light"] .tv-rail-scroll-btn'), 'light theme styles drawing rail scroll indicators');
});
