import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountToolbarOverflow } from '../src/panel-manager.js';
import { createFootprintSettingsController } from '../src/footprint-settings.js';
import { openHeatmapSettingsDialog } from '../src/heatmap-settings.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => {
    const v = parseInt(clean.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createMockDoc() {
  const listeners = new Map();
  let activeElement = null;

  class MockEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this._getDoc = () => doc;
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this._classList = new Set();
      this.classList = {
        add: (...names) => names.forEach((n) => n && this._classList.add(n)),
        remove: (...names) => names.forEach((n) => this._classList.delete(n)),
        contains: (n) => this._classList.has(n),
        toggle: (n, force) => {
          const next = force === undefined ? !this._classList.has(n) : Boolean(force);
          if (next) this._classList.add(n);
          else this._classList.delete(n);
          return next;
        },
      };
    }
    get ownerDocument() { return this._getDoc(); }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get className() { return [...this._classList].join(' '); }
    set className(v) {
      this._classList.clear();
      for (const part of String(v || '').split(/\s+/).filter(Boolean)) this._classList.add(part);
    }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const i = this.parentNode.children.indexOf(this);
      return i >= 0 ? this.parentNode.children[i + 1] || null : null;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    focus() { activeElement = this; }
    contains(t) { return t === this || this.children.some((c) => typeof c.contains === 'function' && c.contains(t)); }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (part === '[hidden]') return Boolean(this.hidden);
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part.startsWith('.')) return this._classList.has(part.slice(1));
        if (part.startsWith('[')) {
          const m = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          if (m[2] === undefined) return this.attrs.has(m[1]);
          return this.attrs.get(m[1]) === m[2];
        }
        const tag = part.split(':')[0].toUpperCase();
        if (tag && tag !== this.tagName) return false;
        if (part.includes(':not([disabled])') && this.disabled) return false;
        return true;
      });
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (typeof c.matches === 'function' && c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!listeners.has(this)) listeners.set(this, new Map());
      const m = listeners.get(this);
      if (!m.has(type)) m.set(type, new Set());
      m.get(type).add(fn);
    }
    removeEventListener(type, fn) { listeners.get(this)?.get(type)?.delete(fn); }
    dispatchEvent(ev) {
      ev.target ??= this;
      ev.preventDefault ??= () => { ev.defaultPrevented = true; };
      ev.stopPropagation ??= () => {};
      for (const fn of [...(listeners.get(this)?.get(ev.type) ?? [])]) fn(ev);
    }
  }

  const head = new MockEl('head');
  const body = new MockEl('body');
  const doc = {
    head,
    body,
    defaultView: null,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement: (tag) => new MockEl(tag),
    createComment: (text) => ({ nodeType: 8, text, parentNode: null, remove() { this.parentNode?.removeChild?.(this); } }),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelector: (sel) => head.querySelector(sel) || body.querySelector(sel),
    querySelectorAll: (sel) => [...head.querySelectorAll(sel), ...body.querySelectorAll(sel)],
    addEventListener(type, fn) {
      if (!listeners.has(doc)) listeners.set(doc, new Map());
      const m = listeners.get(doc);
      if (!m.has(type)) m.set(type, new Set());
      m.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(doc)?.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      ev.target ??= activeElement || body;
      ev.preventDefault ??= () => { ev.defaultPrevented = true; };
      ev.stopPropagation ??= () => {};
      for (const fn of [...(listeners.get(doc)?.get(ev.type) ?? [])]) fn(ev);
    },
  };
  return { doc, MockEl };
}

test('V05-1: Light theme semantic colors meet WCAG AA (>= 4.5:1) and .oac-widget inherits light theme tokens', () => {
  const tv = read('src/tv-theme.css');
  assert.match(tv, /:root\[data-tv-theme="light"\],\s*:root\[data-tv-theme="light"\]\s+\.oac-widget\s*\{/,
    'light theme tokens must also apply to .oac-widget so symbol bar & statusline do not stay dark');

  // Extract light-theme block
  const lightStart = tv.indexOf(':root[data-tv-theme="light"]');
  const lightEnd = tv.indexOf('}', lightStart);
  const lightBlock = tv.slice(lightStart, lightEnd + 1);

  for (const token of ['--good', '--warn', '--bad', '--oac-up', '--oac-down', '--oac-warn', '--oac-amber', '--oac-danger']) {
    const m = lightBlock.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(m, `light theme must define ${token}`);
    const crWhite = contrastRatio(m[1], '#ffffff');
    const crPanel = contrastRatio(m[1], '#f8f9fd');
    assert.ok(crWhite >= 4.5, `${token} (${m[1]}) contrast on #ffffff must be >= 4.5 (got ${crWhite.toFixed(2)})`);
    assert.ok(crPanel >= 4.5, `${token} (${m[1]}) contrast on #f8f9fd must be >= 4.5 (got ${crPanel.toFixed(2)})`);
  }

  // Ensure hover rules use var(--text-strong) instead of hardcoded #f0f3fa
  assert.doesNotMatch(tv, /\.desk-bar #shortcuts-open:hover[\s\S]{0,80}#f0f3fa/,
    '#shortcuts-open hover must use var(--text-strong) for light theme contrast');

  // Ensure depth.js preset buttons use theme CSS vars instead of hardcoded #f8fafc/#cbd5e1
  const depthSrc = read('src/depth.js');
  assert.ok(depthSrc.includes('var(--accent-text, #f8fafc)'), 'depth.js selected preset button must use var(--accent-text)');
  assert.ok(depthSrc.includes('var(--text, #cbd5e1)'), 'depth.js unselected preset button must use var(--text)');
});

test('V05-2: Narrow window toolbar overflow includes heatmap-overlay/venue/workspace-select and supports keyboard menu navigation', () => {
  const pmSrc = read('src/panel-manager.js');
  for (const id of ['heatmap-overlay', 'venue', 'workspace-select']) {
    assert.ok(pmSrc.includes(`'${id}'`), `TOOLBAR_OVERFLOW_ORDER must include '${id}' for narrow windows (<= 800px)`);
  }

  const { doc } = createMockDoc();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const bar = doc.createElement('header');
    bar.clientWidth = 760;
    const items = ['workspace-select', 'venue', 'heatmap-overlay', 'bar-replay-open'];
    const els = items.map((id) => {
      const el = doc.createElement(id === 'venue' || id === 'workspace-select' ? 'select' : 'button');
      el.id = id;
      bar.appendChild(el);
      return el;
    });
    const wrap = doc.createElement('div');
    wrap.id = 'desk-bar-more-wrap';
    wrap.hidden = true;
    const trigger = doc.createElement('button');
    trigger.id = 'desk-bar-more';
    const menu = doc.createElement('div');
    menu.id = 'desk-bar-more-menu';
    menu.hidden = true;
    wrap.appendChild(trigger);
    wrap.appendChild(menu);
    bar.appendChild(wrap);
    doc.body.appendChild(bar);

    // Simulate bar overflowing until all 4 items are moved into menu
    Object.defineProperty(bar, 'scrollWidth', {
      get() {
        const remaining = els.filter((e) => e.parentNode !== menu).length;
        return 700 + remaining * 60;
      },
    });

    const ctrl = mountToolbarOverflow(bar);
    assert.equal(wrap.hidden, false, 'more wrap should appear on narrow overflow');
    assert.equal(menu.children.length >= 3, true, 'overflowing controls should move into #desk-bar-more-menu');

    // Click trigger -> opens menu and moves focus to first item
    trigger.dispatchEvent({ type: 'click' });
    assert.equal(menu.hidden, false);
    assert.equal(menu.contains(doc.activeElement), true, 'opening overflow menu must move focus inside menu');
    const firstFocused = doc.activeElement;

    // ArrowDown moves focus to next item
    doc.dispatchEvent({ type: 'keydown', key: 'ArrowDown', target: doc.activeElement });
    assert.notEqual(doc.activeElement, firstFocused, 'ArrowDown must advance focus within overflow menu');

    // Escape closes menu and restores focus to #desk-bar-more
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.activeElement });
    assert.equal(menu.hidden, true);
    assert.equal(doc.activeElement, trigger, 'Escape must restore focus to #desk-bar-more');
    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('V05-3: FootprintSettings dialog sets aria-modal, traps Tab, and restores focus to #desk-bar-more when trigger is hidden in overflow menu', () => {
  const { doc } = createMockDoc();
  const moreWrap = doc.createElement('div');
  moreWrap.id = 'desk-bar-more-wrap';
  const moreBtn = doc.createElement('button');
  moreBtn.id = 'desk-bar-more';
  const moreMenu = doc.createElement('div');
  moreMenu.id = 'desk-bar-more-menu';
  moreMenu.hidden = true;
  const trigger = doc.createElement('button');
  trigger.id = 'footprint-options';
  moreMenu.appendChild(trigger);
  moreWrap.appendChild(moreBtn);
  moreWrap.appendChild(moreMenu);
  doc.body.appendChild(moreWrap);

  const ctrl = createFootprintSettingsController({ container: doc.body, doc, storage: null });
  assert.equal(ctrl.element.getAttribute('role'), 'dialog');
  assert.equal(ctrl.element.getAttribute('aria-modal'), 'true');

  // Focus trigger (inside closed overflow menu) then open dialog
  trigger.focus();
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  assert.equal(ctrl.element.contains(doc.activeElement), true, 'open() must move focus into FootprintSettings dialog');

  // Shift+Tab from first focusable wraps to last focusable inside dialog
  const first = doc.activeElement;
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, target: first });
  assert.equal(ctrl.element.contains(doc.activeElement), true, 'Shift+Tab must remain trapped inside dialog');
  assert.notEqual(doc.activeElement, first, 'Shift+Tab from first focusable must wrap to last focusable');

  // Tab from last focusable wraps back to first focusable
  const last = doc.activeElement;
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, target: last });
  assert.equal(doc.activeElement, first, 'Tab from last focusable must wrap to first focusable');

  // Escape closes dialog and restores focus to #desk-bar-more (since #footprint-options is inside hidden menu)
  doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: doc.activeElement });
  assert.equal(ctrl.isOpen(), false);
  assert.equal(doc.activeElement, moreBtn, 'closing dialog opened from hidden overflow menu must restore focus to #desk-bar-more');
  ctrl.destroy();
});

test('V05-4: HeatmapSettings restores focus to #desk-bar-more when trigger is hidden inside closed overflow menu', () => {
  const { doc } = createMockDoc();
  const moreWrap = doc.createElement('div');
  const moreBtn = doc.createElement('button');
  moreBtn.id = 'desk-bar-more';
  const moreMenu = doc.createElement('div');
  moreMenu.hidden = true;
  const trigger = doc.createElement('button');
  trigger.id = 'heatmap-settings';
  moreMenu.appendChild(trigger);
  moreWrap.appendChild(moreBtn);
  moreWrap.appendChild(moreMenu);
  doc.body.appendChild(moreWrap);

  trigger.focus();
  const dlg = openHeatmapSettingsDialog({ doc, container: doc.body, options: {} });
  assert.equal(dlg.isOpen(), true);
  dlg.close();
  assert.equal(doc.activeElement, moreBtn, 'HeatmapSettings close() must fall back to #desk-bar-more when trigger is hidden');
});

test('V05-5: Keyboard shortcut guards prevent stale modal lock, ? stacking over modals, [/] behind modals, and Space hijacking non-play replay buttons', () => {
  const mainSrc = read('src/main.js');
  assert.ok(mainSrc.includes('.fp-settings-dialog:not([hidden])'),
    'isAnyModalOpen() must use .fp-settings-dialog:not([hidden]) so closed footprint dialog does not permanently block shortcuts');
  assert.ok(mainSrc.includes('(!anyModalOpen || shortcutsModal.isOpen())'),
    '? shortcut must not open ShortcutsHelp on top of another active modal');

  const cwSrc = read('src/chart-workspace.js');
  assert.match(cwSrc, /onKeyRowStep[\s\S]{0,450}defaultPrevented[\s\S]{0,100}isComposing/,
    'chart-workspace onKeyRowStep must guard defaultPrevented and isComposing');
  assert.match(cwSrc, /onKeyRowStep[\s\S]{0,650}aria-modal="true"/,
    'chart-workspace onKeyRowStep must not step footprint rows while a modal dialog is open');

  const brSrc = read('src/bar-replay.js');
  assert.match(brSrc, /event\.key === 'Escape'[\s\S]{0,220}aria-modal="true"/,
    'bar-replay Escape must not close replay behind an open modal dialog');
  assert.match(brSrc, /event\.key === ' '[\s\S]{0,160}target !== play/,
    'bar-replay Space must not hijack activation of non-play buttons inside replay panel');
});
