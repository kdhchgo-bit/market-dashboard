import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_HEATMAP_SETTINGS,
  DEFAULT_BUBBLE_OPACITY,
  loadHeatmapSettings,
  saveHeatmapSettings,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';
import {
  HEATMAP_LADDER_COLLAPSED_KEY,
  loadHeatmapLadderCollapsed,
  saveHeatmapLadderCollapsed,
  mountHeatmapControls,
} from '../src/heatmap-controls.js';
import {
  LiquidityHeatmapPrimitive,
  createLiquidityHeatmapController,
} from '../src/liquidity-heatmap.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor() { this._set = new Set(); }
    _syncFromAttr(v) { this._set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    contains(name) { return this._set.has(name); }
    toString() { return [...this._set].join(' '); }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.classList = new FakeClassList();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.focused = false;
    }
    get id() { return this.getAttribute('id') || ''; }
    set id(v) { this.setAttribute('id', v); }
    get type() { return this.getAttribute('type') || ''; }
    set type(v) { this.setAttribute('type', v); }
    get className() { return this.classList.toString(); }
    set className(v) {
      this.classList._syncFromAttr(v);
      this.attributes.set('class', String(v || ''));
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._textContent = v == null ? '' : String(v);
      this.children = [];
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.classList._syncFromAttr(str);
      if (name === 'value') this.value = str;
      if (name === 'hidden') this.hidden = true;
      if (name.startsWith('data-')) {
        const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return this.attributes.has(name); }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    focus() {
      this.focused = true;
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    click() {
      this.dispatchEvent({ type: 'click', bubbles: true });
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const ev = {
        target: this,
        currentTarget: this,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
        ...event,
      };
      let node = this;
      while (node) {
        ev.currentTarget = node;
        for (const fn of [...(node.listeners?.get(ev.type) || [])]) {
          fn.call(node, ev);
        }
        if (!ev.bubbles || ev._stopped) break;
        node = node.parentNode || (node === this.ownerDocument?.body ? this.ownerDocument : null);
      }
      return true;
    }
    _walk(pred, out = []) {
      for (const c of this.children) {
        if (pred(c)) out.push(c);
        c._walk(pred, out);
      }
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
      return this._walk((el) => parts.some((p) => {
        if (p.startsWith('.')) return el.classList.contains(p.slice(1));
        const m = /^([a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(p);
        if (m) {
          const [, tag, attr, val] = m;
          if (tag && el.tagName !== tag.toUpperCase()) return false;
          if (!el.hasAttribute(attr)) return false;
          return val === undefined || el.getAttribute(attr) === val;
        }
        return el.tagName === p.toUpperCase();
      }));
    }
  }

  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchEvent(event) {
      const ev = {
        target: doc.body,
        currentTarget: doc,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn.call(doc, ev);
      return ev;
    },
    querySelector(sel) {
      return doc.head.querySelector(sel) || doc.body.querySelector(sel);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

test('U8-1: showCurrentBook (수집 전 연장) toggles, persists, restores, cancels, and resets properly', () => {
  const doc = createFakeDom();
  const storage = createFakeStorage();
  const emitted = [];

  const dialog = openHeatmapSettingsDialog({
    settings: { ...DEFAULT_HEATMAP_SETTINGS },
    storage,
    doc,
    host: doc.body,
    onChange: (next) => emitted.push(next),
  });

  const cb = doc.body.querySelectorAll('input').find((el) => el.name === 'showCurrentBook');
  assert.ok(cb, 'showCurrentBook checkbox must exist');
  assert.equal(cb.checked, true, 'showCurrentBook defaults to checked');

  // Uncheck -> must emit and persist showCurrentBook: false
  cb.checked = false;
  cb.dispatchEvent({ type: 'change', bubbles: true });
  assert.equal(emitted.length, 1, 'unchecking showCurrentBook must emit onChange');
  assert.equal(emitted[0].showCurrentBook, false);
  assert.equal(loadHeatmapSettings(storage).showCurrentBook, false, 'showCurrentBook: false must persist');

  // Re-check -> must emit and persist showCurrentBook: true
  cb.checked = true;
  cb.dispatchEvent({ type: 'change', bubbles: true });
  assert.equal(emitted.length, 2, 're-checking showCurrentBook must emit onChange');
  assert.equal(emitted[1].showCurrentBook, true);
  assert.equal(loadHeatmapSettings(storage).showCurrentBook, true);

  // Uncheck then cancel -> must revert to initial (true)
  cb.checked = false;
  cb.dispatchEvent({ type: 'change', bubbles: true });
  assert.equal(loadHeatmapSettings(storage).showCurrentBook, false);
  const cancelBtn = doc.body.querySelector('[data-action="cancel"]');
  cancelBtn.click();
  assert.equal(loadHeatmapSettings(storage).showCurrentBook !== false, true, 'cancel must revert showCurrentBook');
  assert.equal(emitted[emitted.length - 1].showCurrentBook !== false, true);

  // Re-open with persisted false, then click 기본값 -> resets to default (enabled)
  saveHeatmapSettings({ ...DEFAULT_HEATMAP_SETTINGS, showCurrentBook: false }, storage);
  const emitted2 = [];
  const dialog2 = openHeatmapSettingsDialog({
    settings: loadHeatmapSettings(storage),
    storage,
    doc,
    host: doc.body,
    onChange: (next) => emitted2.push(next),
  });
  const cb2 = doc.body.querySelectorAll('input').find((el) => el.name === 'showCurrentBook');
  assert.equal(cb2.checked, false, 'reopened dialog restores showCurrentBook: false');
  doc.body.querySelector('[data-action="reset"]').click();
  assert.equal(cb2.checked, true, 'reset restores showCurrentBook checkbox to checked');
  assert.equal(loadHeatmapSettings(storage).showCurrentBook !== false, true);
  dialog2.close();
});

test('U8-2: COB 접기 (ladderCollapsed) persists and restores across mountHeatmapControls and LiquidityHeatmapPrimitive', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();

  assert.equal(loadHeatmapLadderCollapsed(storage), false);

  const ctrl1 = mountHeatmapControls(container, { storage });
  assert.equal(ctrl1.isLadderCollapsed(), false);

  const collapseBtn = container.querySelector('[data-action="toggle-ladder-collapse"]');
  assert.ok(collapseBtn);
  collapseBtn.click();
  assert.equal(ctrl1.isLadderCollapsed(), true);
  assert.equal(storage.getItem(HEATMAP_LADDER_COLLAPSED_KEY), '1');
  assert.equal(loadHeatmapLadderCollapsed(storage), true);
  ctrl1.destroy();

  // New mount without explicit ladderCollapsed restores persisted true
  const ctrl2 = mountHeatmapControls(container, { storage });
  assert.equal(ctrl2.isLadderCollapsed(), true);
  assert.equal(
    container.querySelector('[data-action="toggle-ladder-collapse"]').textContent,
    'COB 펼치기',
  );
  ctrl2.destroy();

  // LiquidityHeatmapPrimitive restores ladderCollapsed from storage and persists updates
  const prim = new LiquidityHeatmapPrimitive({ storage, bucket: 10 });
  assert.equal(prim.isLadderCollapsed(), true);
  prim.setLadderCollapsed(false);
  assert.equal(prim.isLadderCollapsed(), false);
  assert.equal(loadHeatmapLadderCollapsed(storage), false);
  saveHeatmapLadderCollapsed(true, storage);
  const prim2 = new LiquidityHeatmapPrimitive({ storage, bucket: 10 });
  assert.equal(prim2.isLadderCollapsed(), true);
});

test('U8-3: LiquidityHeatmapPrimitive preserves bubbleOpacity, applies bookmap_pro distinct field palette, and notifies onSettingsChange from controls', () => {
  const doc = createFakeDom();
  const cell = doc.createElement('div');
  cell.className = 'oac-grid__cell';
  doc.body.appendChild(cell);
  const storage = createFakeStorage();
  const synced = [];

  const ctrl = createLiquidityHeatmapController({
    field: true,
    bucket: 10,
    storage,
    onSettingsChange: (next) => synced.push(next),
  });

  // bubbleOpacity preserved & clamped
  const applied = ctrl.setSettings({ bubbleOpacity: 0.72, palette: 'bookmap_pro' });
  assert.equal(applied.bubbleOpacity, 0.72);
  assert.equal(applied.palette, 'bookmap_pro');
  assert.equal(ctrl.getSettings().bubbleOpacity, 0.72);

  // _fieldPaletteSet produces distinct LUTs for bookmap, bookmap_pro, mono, gray
  const signatures = new Set();
  for (const pal of ['bookmap', 'bookmap_pro', 'mono', 'gray']) {
    ctrl.setSettings({ palette: pal });
    const set = ctrl.primitive._fieldPaletteSet(1);
    signatures.add(`${set.main[64]}:${set.main[160]}:${set.main[240]}`);
  }
  assert.equal(signatures.size, 4, 'all 4 palettes (bookmap, bookmap_pro, mono, gray) must produce distinct field LUTs');

  // Bottom bar controls change notifies workspace via onSettingsChange
  ctrl.primitive.attached({ container: cell, requestUpdate() {} });
  const gainSlider = cell.querySelector('input[data-setting="gain"]');
  assert.ok(gainSlider);
  gainSlider.value = '2.4';
  gainSlider.dispatchEvent({ type: 'input', bubbles: true });
  assert.ok(synced.length >= 1, 'bottom controls input must notify onSettingsChange');
  assert.equal(synced[synced.length - 1].gain, 2.4);

  // Opening dialog from bottom bar and clicking 기본값 resets showCurrentBook and bubbleOpacity in primitive
  ctrl.setSettings({ showCurrentBook: false, bubbleOpacity: 0.85 });
  const settingsBtn = cell.querySelector('.hc-settings-btn');
  settingsBtn.click();
  const resetBtn = doc.body.querySelector('[data-action="reset"]');
  resetBtn.click();
  assert.equal(ctrl.getSettings().showCurrentBook, true, 'reset via dialog restores showCurrentBook: true in primitive');
  assert.equal(ctrl.getSettings().bubbleOpacity, DEFAULT_BUBBLE_OPACITY, 'reset via dialog restores bubbleOpacity in primitive');

  ctrl.destroy();
});

test('U8-4: settings dialog handles Esc variants, Tab/Shift+Tab focus trap, focus restoration, and narrow-screen CSS', () => {
  const doc = createFakeDom();
  const trigger = doc.createElement('button');
  doc.body.appendChild(trigger);
  trigger.focus();

  const dialog = openHeatmapSettingsDialog({
    settings: { ...DEFAULT_HEATMAP_SETTINGS },
    doc,
    host: doc.body,
  });

  // Tab trap wraps from last focusable to first, and Shift+Tab wraps from first to last
  const closeBtn = doc.body.querySelector('.hm-settings-close');
  const confirmBtn = doc.body.querySelector('.hm-settings-btn-primary');
  assert.ok(closeBtn && confirmBtn);

  confirmBtn.focus();
  const tabEv = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabEv.defaultPrevented, true, 'Tab on last focusable element must wrap');
  assert.equal(doc.activeElement, closeBtn);

  closeBtn.focus();
  const shiftTabEv = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(shiftTabEv.defaultPrevented, true, 'Shift+Tab on first focusable element must wrap');
  assert.equal(doc.activeElement, confirmBtn);

  // Esc via keyCode 27 / code Escape closes dialog and restores focus to trigger
  const escEv = doc.dispatchEvent({ type: 'keydown', key: 'Esc', code: 'Escape', keyCode: 27 });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(dialog.isOpen(), false);
  assert.equal(doc.activeElement, trigger, 'focus must return to trigger button on Esc');

  // Narrow-screen responsive CSS rules exist in both heatmap-settings.js and heatmap-controls.css
  const settingsSrc = fs.readFileSync(path.join(repoRoot, 'src/heatmap-settings.js'), 'utf8');
  const controlsCss = fs.readFileSync(path.join(repoRoot, 'src/heatmap-controls.css'), 'utf8');
  assert.match(settingsSrc, /@media\s*\(max-width:\s*480px\)[\s\S]*?\.hm-settings-row\s*\{\s*grid-template-columns:\s*1fr;/);
  assert.match(controlsCss, /@media\s*\(max-width:\s*480px\)[\s\S]*?\.hc-range\s*\{\s*width:\s*64px;/);
});
