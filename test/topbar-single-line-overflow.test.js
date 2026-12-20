import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountToolbarOverflow } from '../src/panel-manager.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const styleCss = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');

test('index.html and style.css configure single-line topbar with overflow menu container', () => {
  assert.match(html, /href="\/src\/ui-theme\.css"/);
  assert.match(html, /id="desk-bar-more-wrap"/);
  assert.match(html, /id="desk-bar-more"[^>]*aria-haspopup="menu"/);
  assert.match(html, /id="desk-bar-more-menu"[^>]*role="menu"/);
  const barRule = /\.desk-bar\s*\{([^}]*)\}/.exec(styleCss);
  assert.ok(barRule, '.desk-bar rule exists in src/style.css');
  assert.match(barRule[1], /flex-wrap\s*:\s*nowrap/);
});

test('mountToolbarOverflow moves overflowing controls into more menu and restores when widened', () => {
  const listeners = new Map();
  const doc = {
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
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
    },
  };

  function makeNode(tag, { id = '', hidden = false, width = 80 } = {}) {
    const nodeListeners = new Map();
    const attrs = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      id,
      hidden,
      _width: width,
      parentNode: null,
      children: [],
      focused: false,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      focus() { this.focused = true; },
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
        if (!ref) {
          this.children.push(child);
        } else {
          const idx = this.children.indexOf(ref);
          if (idx >= 0) this.children.splice(idx, 0, child);
          else this.children.push(child);
        }
        return child;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some(c => c === target || c.contains?.(target));
      },
      querySelector(sel) {
        const wantedId = sel.startsWith('#') ? sel.slice(1) : '';
        for (const c of this.children) {
          if (wantedId && c.id === wantedId) return c;
          const nested = c.querySelector?.(sel);
          if (nested) return nested;
        }
        return null;
      },
      closest(sel) {
        if (sel === 'button' && this.tagName === 'BUTTON') return this;
        return this.parentNode?.closest?.(sel) ?? null;
      },
      addEventListener(type, fn) {
        if (!nodeListeners.has(type)) nodeListeners.set(type, new Set());
        nodeListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        nodeListeners.get(type)?.delete(fn);
      },
      dispatch(type, event = {}) {
        for (const fn of [...(nodeListeners.get(type) ?? [])]) fn(event);
      },
    };
    return node;
  }

  let viewportWidth = 1280;
  const bar = makeNode('header', { id: 'bar' });
  const wsMenu = makeNode('div', { id: 'workspace-menu' });
  for (const [id, w] of [
    ['workspace-select', 140],
    ['workspace-save', 70],
    ['workspace-rename', 80],
    ['workspace-delete', 70],
    ['workspace-export', 80],
    ['workspace-import', 80],
  ]) {
    wsMenu.appendChild(makeNode('button', { id, width: w }));
  }
  bar.appendChild(wsMenu);
  for (const [id, w, hidden] of [
    ['leaders', 90, false],
    ['chart-layout', 80, false],
    ['footprint', 80, false],
    ['tpo', 60, false],
    ['heatmap-overlay', 80, false],
    ['heatmap-settings', 100, false],
    ['bar-replay-open', 100, false],
  ]) {
    bar.appendChild(makeNode('button', { id, width: w, hidden }));
  }
  const wrap = makeNode('div', { id: 'desk-bar-more-wrap', hidden: true, width: 76 });
  const trigger = makeNode('button', { id: 'desk-bar-more', width: 76 });
  const menu = makeNode('div', { id: 'desk-bar-more-menu', hidden: true, width: 0 });
  wrap.appendChild(trigger);
  wrap.appendChild(menu);
  bar.appendChild(wrap);
  const actions = makeNode('div', { id: 'actions', width: 320 });
  bar.appendChild(actions);

  Object.defineProperty(bar, 'clientWidth', { get: () => viewportWidth });
  Object.defineProperty(bar, 'scrollWidth', {
    get: () => {
      let total = 180; // brand + markets + venue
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

  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const ctrl = mountToolbarOverflow(bar);
    // At 1280px, overflow items must move into menu so scrollWidth <= clientWidth
    assert.equal(wrap.hidden, false);
    assert.ok(menu.children.length > 0, 'overflow menu received items at 1280px');
    assert.ok(bar.scrollWidth <= bar.clientWidth + 1, `bar fits single line (${bar.scrollWidth} <= ${bar.clientWidth})`);

    // Trigger opens menu; Escape closes menu and restores focus
    trigger.dispatch('click', { stopPropagation() {} });
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(menu.hidden, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(trigger.focused, true);

    // Widening to 2000px restores all items back to original parents and hides trigger
    viewportWidth = 2000;
    ctrl.relayout();
    assert.equal(wrap.hidden, true);
    assert.equal(menu.children.length, 0);
    assert.equal(wsMenu.querySelector('#workspace-import')?.parentNode, wsMenu);

    ctrl.destroy();
    assert.equal(listeners.get('click')?.size ?? 0, 0);
    assert.equal(listeners.get('keydown')?.size ?? 0, 0);
  } finally {
    globalThis.document = prevDoc;
  }
});
