import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_HEATMAP_SETTINGS,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';
import { mountHeatmapControls } from '../src/heatmap-controls.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function createFakeDom({ innerWidth = 1000, innerHeight = 640 } = {}) {
  class FakeClassList {
    constructor(el) { this.el = el; }
    _list() {
      const raw = this.el.attributes.get('class') || '';
      return raw ? raw.trim().split(/\s+/) : [];
    }
    add(...names) {
      const set = new Set(this._list());
      for (const n of names) if (n) set.add(n);
      this.el.attributes.set('class', [...set].join(' '));
    }
    remove(...names) {
      const drop = new Set(names);
      this.el.attributes.set('class', this._list().filter((n) => !drop.has(n)).join(' '));
    }
    contains(name) { return this._list().includes(name); }
  }

  class FakeStyle {
    constructor() { this._props = new Map(); }
    setProperty(k, v) { this._props.set(k, String(v)); this[k] = String(v); }
    getPropertyValue(k) { return this._props.get(k) ?? this[k] ?? ''; }
  }

  function matchesSelector(el, sel) {
    if (!el || !el.tagName) return false;
    const m = /^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(sel);
    if (m) {
      const [, tag, attr, val] = m;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      return val === undefined || el.getAttribute(attr) === val;
    }
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    return el.tagName === sel.toUpperCase();
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.style = new FakeStyle();
      this.dataset = {};
      this.classList = new FakeClassList(this);
      this._rectWidth = 0;
    }
    get name() { return this.attributes.get('name') || ''; }
    set name(v) { this.attributes.set('name', String(v || '')); }
    get id() { return this.attributes.get('id') || ''; }
    set id(v) { this.attributes.set('id', String(v || '')); }
    get type() { return this.attributes.get('type') || ''; }
    set type(v) { this.attributes.set('type', String(v || '')); }
    get className() { return this.attributes.get('class') || ''; }
    set className(v) { this.attributes.set('class', String(v || '')); }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) { this._textContent = v == null ? '' : String(v); this.children = []; }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === 'hidden') this.hidden = true;
      if (k === 'value') this.value = str;
      if (k.startsWith('data-')) {
        this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = str;
      }
    }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'hidden') this.hidden = false; }
    focus() { this.ownerDocument.activeElement = this; }
    getBoundingClientRect() { return { width: this._rectWidth, height: 0, top: 0, left: 0, right: this._rectWidth, bottom: 0 }; }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) { this.children.splice(idx, 1); child.parentNode = null; }
      return child;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(event) {
      const ev = typeof event === 'string' ? { type: event } : { ...event };
      ev.target ??= this;
      ev.preventDefault ??= () => { ev.defaultPrevented = true; };
      ev.stopPropagation ??= () => { ev._stopped = true; };
      let cur = this;
      while (cur) {
        for (const fn of [...(cur.listeners.get(ev.type) || [])]) fn(ev);
        if (!ev.bubbles || ev._stopped) break;
        cur = cur.parentNode;
      }
      return true;
    }
    click() { this.dispatchEvent({ type: 'click', target: this, bubbles: true }); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
      const visit = (node) => {
        for (const child of node.children) {
          if (parts.some((p) => matchesSelector(child, p))) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    }
  }

  const docListeners = new Map();
  const winListeners = new Map();
  const win = {
    innerWidth,
    innerHeight,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatchEvent(evt) {
      const type = typeof evt === 'string' ? evt : evt.type;
      for (const fn of [...(winListeners.get(type) || [])]) fn(evt);
    },
  };
  const doc = {
    defaultView: win,
    head: null,
    body: null,
    documentElement: null,
    activeElement: null,
    createElement(tag) { return new FakeElement(tag, doc); },
    getElementById(id) { return doc.documentElement.querySelector(`#${id}`); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt } : evt;
      for (const fn of [...(docListeners.get(e.type) || [])]) fn(e);
    },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.clientWidth = innerWidth;
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return { doc, win };
}

test('R12-c16-1: heatmap-controls initial disabled state exposes reason in title/aria-label/aria-disabled and CSS stays synced', () => {
  const { doc } = createFakeDom();
  const cell = doc.createElement('div');
  cell.className = 'oac-grid__cell';
  doc.body.appendChild(cell);

  const ctrl = mountHeatmapControls(cell, {
    storage: createFakeStorage(),
    initialSettings: { showLadder: false },
  });

  const collapseBtn = cell.querySelector('[data-action="toggle-ladder-collapse"]');
  assert.equal(collapseBtn.disabled, true);
  assert.equal(collapseBtn.getAttribute('aria-disabled'), 'true');
  assert.match(collapseBtn.getAttribute('title') || '', /호가 래더가 꺼져 있어/);
  assert.match(collapseBtn.getAttribute('aria-label') || '', /호가 래더가 꺼져 있어/);

  // Re-enabling ladder clears aria-disabled and restores normal tooltip
  const ladderInput = cell.querySelector('[data-setting="showLadder"]');
  ladderInput.checked = true;
  ladderInput.dispatchEvent({ type: 'change' });
  assert.equal(collapseBtn.disabled, false);
  assert.equal(collapseBtn.getAttribute('aria-disabled'), null);
  assert.equal(collapseBtn.getAttribute('title'), '우측 호가 래더를 접거나 펼칩니다');

  // Embedded CSS and standalone heatmap-controls.css must stay identical and light-theme safe
  const styleEl = doc.head.querySelector('style[data-heatmap-controls-style]');
  const cssFile = fs.readFileSync(path.join(repoRoot, 'src/heatmap-controls.css'), 'utf8').trim();
  assert.equal(styleEl.textContent.trim(), cssFile);
  assert.match(cssFile, /\.hc-settings-btn:hover:not\(:disabled\)/);
  assert.match(cssFile, /var\(--accent-soft,/);
  assert.match(cssFile, /var\(--accent-text,/);

  ctrl.destroy();
});

test('R12-c16-2: heatmap-settings inline validation errors, label-for/aria-describedby wiring, and Korean phrasing', () => {
  const { doc } = createFakeDom({ innerWidth: 1000, innerHeight: 640 });
  const dlg = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    storage: createFakeStorage(),
    settings: { ...DEFAULT_HEATMAP_SETTINGS, priceGroupMode: 'manual' },
  });

  // Label -> control 'for'/'id' linkage
  const priceGroupInput = doc.body.querySelector('input[name="priceGroup"]');
  const priceGroupRow = doc.body.querySelector('[data-row-for="priceGroup"]');
  const priceGroupLabel = priceGroupRow.querySelector('label');
  assert.ok(priceGroupInput.id, 'priceGroup input must have an id');
  assert.equal(priceGroupLabel.getAttribute('for'), priceGroupInput.id);

  // Invalid <= 0 input shows Korean alert and sets aria-invalid + aria-describedby
  priceGroupInput.value = '0';
  priceGroupInput.dispatchEvent({ type: 'input', bubbles: true });
  const pgErr = doc.body.querySelector('[data-error-for="priceGroup"]');
  assert.equal(priceGroupInput.getAttribute('aria-invalid'), 'true');
  assert.equal(pgErr.hidden, false);
  assert.equal(pgErr.getAttribute('role'), 'alert');
  assert.equal(pgErr.textContent, '0보다 큰 값을 입력하세요');
  assert.equal(priceGroupInput.getAttribute('aria-describedby'), pgErr.id);

  // Valid input clears error and aria-describedby
  priceGroupInput.value = '2.5';
  priceGroupInput.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(priceGroupInput.getAttribute('aria-invalid'), null);
  assert.equal(pgErr.hidden, true);
  assert.equal(priceGroupInput.getAttribute('aria-describedby'), null);

  // Negative bubbleMinVol shows Korean alert
  const minVolInput = doc.body.querySelector('input[name="bubbleMinVol"]');
  minVolInput.value = '-3';
  minVolInput.dispatchEvent({ type: 'input', bubbles: true });
  const minVolErr = doc.body.querySelector('[data-error-for="bubbleMinVol"]');
  assert.equal(minVolInput.getAttribute('aria-invalid'), 'true');
  assert.equal(minVolErr.hidden, false);
  assert.equal(minVolErr.textContent, '0 이상의 값을 입력하세요');

  // Switching priceGroupMode back to auto clears error and links aria-describedby to disabled reason
  const modeSelect = doc.body.querySelector('select[name="priceGroupMode"]');
  modeSelect.value = 'auto';
  modeSelect.dispatchEvent({ type: 'change', bubbles: true });
  const pgReason = doc.body.querySelector('[data-disabled-reason-for="priceGroup"]');
  assert.equal(priceGroupInput.disabled, true);
  assert.equal(pgReason.hidden, false);
  assert.equal(priceGroupInput.getAttribute('aria-describedby'), pgReason.id);

  // Consistent Korean labels (no raw '(Gain)' / '(Gamma)' tags, consistent ms/초 units)
  const gainRow = doc.body.querySelector('[data-row-for="gain"]');
  const gammaRow = doc.body.querySelector('[data-row-for="gamma"]');
  assert.equal(gainRow.querySelector('label').textContent, '감도');
  assert.equal(gammaRow.querySelector('label').textContent, '대비');

  const aggOptions = doc.body.querySelector('select[name="bubbleAggMs"]').querySelectorAll('option').map((o) => o.textContent);
  assert.deepEqual(aggOptions, ['100ms (0.1초)', '250ms (0.25초)', '500ms (0.5초)', '1초', '5초']);

  // Light-theme contrast tokens & narrow-width safety CSS present
  const css = doc.head.querySelector('style[data-heatmap-settings-style]').textContent;
  assert.match(css, /\.hm-settings-disabled-reason\s*\{[^}]*var\(--ui-warn-text,/s);
  assert.match(css, /\.hm-settings-tab\[aria-selected="true"\]\s*\{[^}]*var\(--accent-text,/s);
  assert.match(css, /\.hm-settings-backdrop\s*\{[^}]*box-sizing:\s*border-box;/s);
  assert.match(css, /\.hm-settings-title\s*\{[^}]*text-overflow:\s*ellipsis;/s);

  dlg.close();
});
