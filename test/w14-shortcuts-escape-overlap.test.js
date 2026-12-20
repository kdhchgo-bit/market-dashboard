import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountSettingsPanel } from '../src/settings-panel.js';
import { createShortcutsModal } from '../src/status-ui.js';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';
import { bindTpoSettingsButton, createTpoSettingsController } from '../src/tpo-settings.js';
import { HeatmapControls } from '../src/heatmap-pro/controls.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function createSimDom() {
  class ClassList {
    constructor() { this._set = new Set(); }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) { this._set.delete(name); return false; }
        this._set.add(name); return true;
      }
      if (force) { this._set.add(name); return true; }
      this._set.delete(name); return false;
    }
    contains(name) { return this._set.has(name); }
  }

  const byId = new Map();

  function matchesSimple(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    let s = sel.trim();
    if (!s) return false;
    let requireNotHidden = false;
    if (s.endsWith(':not([hidden])')) {
      requireNotHidden = true;
      s = s.slice(0, -':not([hidden])'.length).trim();
    }
    if (requireNotHidden && el.hidden) return false;
    if (s === '[hidden]') return Boolean(el.hidden);
    if (s.startsWith('#')) {
      return el.id === s.slice(1);
    }
    if (s.startsWith('.')) {
      const classes = s.split('.').filter(Boolean);
      return classes.every(c => el.classList.contains(c));
    }
    const attrMatch = /^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(s);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (attr === 'hidden') return Boolean(el.hidden);
      if (val !== undefined) return el.getAttribute(attr) === val;
      return el.hasAttribute(attr);
    }
    return el.tagName.toLowerCase() === s.toLowerCase();
  }

  function matchesSelectorList(el, selector) {
    return String(selector).split(',').some(part => matchesSimple(el, part));
  }

  class SimElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new ClassList();
      this.style = {};
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.value = '';
      this.checked = false;
      this.type = '';
      this._id = '';
      this._text = '';
      this._innerHTML = '';
      this.offsetWidth = 240;
      this.offsetHeight = 32;
      this._rect = { left: 100, top: 8, right: 160, bottom: 36, width: 60, height: 28 };
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v ?? '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this.classList._set].join(' '); }
    set className(v) {
      this.classList = new ClassList();
      for (const part of String(v ?? '').split(/\s+/).filter(Boolean)) this.classList.add(part);
    }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) {
      for (const ch of this.children) ch.parentNode = null;
      this.children = [];
      this._text = String(v ?? '');
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(html) {
      this._innerHTML = String(html ?? '');
      for (const ch of this.children) ch.parentNode = null;
      this.children = [];
      if (this._innerHTML.includes('qi-input')) {
        const preview = new SimElement('span', this.ownerDocument);
        preview.className = 'qi-preview';
        const input = new SimElement('input', this.ownerDocument);
        input.className = 'qi-input';
        input.setAttribute('type', 'text');
        const hint = new SimElement('div', this.ownerDocument);
        hint.className = 'qi-hint';
        this.append(preview, input, hint);
      }
    }
    setAttribute(name, val) {
      const k = String(name);
      const v = String(val);
      if (k === 'id') this.id = v;
      else if (k === 'class') this.className = v;
      else if (k === 'hidden') this.hidden = true;
      else this.attributes.set(k, v);
    }
    getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
    hasAttribute(name) { return name === 'hidden' ? Boolean(this.hidden) : this.attributes.has(name); }
    removeAttribute(name) {
      if (name === 'hidden') this.hidden = false;
      this.attributes.delete(name);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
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
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    remove() { this.parentNode?.removeChild(this); }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesSelectorList(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      for (const ch of this.children) {
        if (matchesSelectorList(ch, selector)) return ch;
        const found = ch.querySelector(selector);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const ch of node.children) {
          if (matchesSelectorList(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() {
      if (this.hidden || this.closest('[hidden]')) {
        return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      }
      return { ...this._rect };
    }
    focus() { this.ownerDocument.activeElement = this; }
    setSelectionRange() {}
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!this.listeners.has(key)) this.listeners.set(key, new Set());
      this.listeners.get(key).add(fn);
    }
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      this.listeners.get(key)?.delete(fn);
    }
    dispatchEvent(event) {
      if (!event.target) event.target = this;
      const run = (node, phase) => {
        const set = node.listeners?.get(`${event.type}:${phase}`);
        if (!set) return;
        for (const fn of [...set]) {
          if (event._stoppedImmediate) break;
          fn.call(node, event);
        }
      };
      // Capture on doc then target
      run(this.ownerDocument, 'c');
      if (!event._stopped) run(this, 'c');
      if (!event._stopped) run(this, 'b');
      if (!event._stopped && event.bubbles !== false) run(this.ownerDocument, 'b');
      return !event.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent(makeEvent('click', { target: this }));
    }
  }

  const doc = {
    activeElement: null,
    listeners: new Map(),
    createElement(tag) { return new SimElement(tag, doc); },
    getElementById(id) { return byId.get(id) ?? null; },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      if (!doc.listeners.has(key)) doc.listeners.set(key, new Set());
      doc.listeners.get(key).add(fn);
    },
    removeEventListener(type, fn, opts) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const key = `${type}:${capture ? 'c' : 'b'}`;
      doc.listeners.get(key)?.delete(fn);
    },
    dispatchEvent(event) {
      if (!event.target) event.target = doc.body;
      for (const phase of ['c', 'b']) {
        if (event._stopped) break;
        const set = doc.listeners.get(`${event.type}:${phase}`);
        if (!set) continue;
        for (const fn of [...set]) {
          if (event._stoppedImmediate) break;
          fn.call(doc, event);
        }
      }
      return !event.defaultPrevented;
    },
  };

  doc.documentElement = new SimElement('html', doc);
  doc.head = new SimElement('head', doc);
  doc.body = new SimElement('body', doc);
  doc.documentElement.append(doc.head, doc.body);
  return { doc, SimElement };
}

function makeEvent(type, overrides = {}) {
  return {
    type,
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    keyCode: 0,
    bubbles: true,
    defaultPrevented: false,
    _stopped: false,
    _stoppedImmediate: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._stopped = true; },
    stopImmediatePropagation() { this._stopped = true; this._stoppedImmediate = true; },
    ...overrides,
  };
}

test('W14-1: main.js isAnyModalOpen removes unguarded merge-artifact selectors, covers all popovers, and isolates #bar-replay focus', () => {
  const mainSrc = readFileSync(path.resolve(repoRoot, 'src/main.js'), 'utf8');
  const modalStart = mainSrc.indexOf('function isAnyModalOpen()');
  const modalBlock = mainSrc.slice(modalStart, mainSrc.indexOf("byId('editor')", modalStart));
  assert.ok(modalBlock.length > 50);

  // Must NOT contain unguarded .fp-settings-dialog or .hm-settings-backdrop (without :not([hidden]))
  assert.doesNotMatch(modalBlock, /\.fp-settings-dialog(?!:not\(\[hidden\]\))/);
  assert.doesNotMatch(modalBlock, /\.hm-settings-backdrop(?!:not\(\[hidden\]\))/);

  // Must cover overflow menu, context menu, heatmap-pro popover, anchored TPO panel, workspace menu
  assert.match(modalBlock, /#desk-bar-more-menu:not\(\[hidden\]\)/);
  assert.match(modalBlock, /\.oac-ctx:not\(\[hidden\]\)/);
  assert.match(modalBlock, /\.hmp-popover\.is-open/);
  assert.match(modalBlock, /\.tpo-settings\.tpo-settings--anchored:not\(\[hidden\]\)/);
  assert.match(modalBlock, /#workspace-menu \[role="menu"\]:not\(\[hidden\]\)/);

  // Must isolate #bar-replay focus from quickIntervalPrompt, /, shortcutManager, and symbol search
  assert.match(mainSrc, /const inBarReplay = Boolean\(barReplay\?\.isOpen\?\.\(\) && event\.target\?\.closest\?\.\('#bar-replay'\)\);/);
  assert.match(mainSrc, /if \(!anyModalOpen && inBarReplay\) return;/);
});

test('W14-2: Escape stacking closes inner TPO popover first, then anchored TPO panel, restoring focus to #desk-bar-more in narrow windows', () => {
  const { doc } = createSimDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const moreBtn = doc.createElement('button');
    moreBtn.id = 'desk-bar-more';
    moreBtn._rect = { left: 680, top: 8, right: 712, bottom: 36, width: 32, height: 28 };
    const moreMenu = doc.createElement('div');
    moreMenu.id = 'desk-bar-more-menu';
    moreMenu.hidden = true; // Closed right after clicking overflow item

    const tpoBtn = doc.createElement('button');
    tpoBtn.id = 'tpo-options';
    moreMenu.appendChild(tpoBtn);

    const anchorEl = doc.createElement('div');
    doc.body.append(moreBtn, moreMenu, anchorEl);

    const ctrl = createTpoSettingsController({ anchorEl, storage: null });
    const toggle = bindTpoSettingsButton(tpoBtn, ctrl);
    toggle.sync(false);
    toggle.sync(true);

    // Clicking #tpo-options while inside hidden #desk-bar-more-menu anchors to #desk-bar-more
    tpoBtn.click();
    assert.equal(toggle.isOpen(), true);
    assert.equal(ctrl.element.classList.contains('tpo-settings--anchored'), true);
    assert.ok(ctrl.element.style.top, 'anchored TPO panel should be positioned near #desk-bar-more fallback');

    // Open inner detail popover
    const detailBtn = ctrl.element.querySelector('.tpo-settings-detail-btn');
    const popover = ctrl.element.querySelector('.tpo-settings-popover');
    detailBtn.click();
    assert.equal(popover.hidden, false);

    // 1st Escape: closes ONLY inner popover, anchored panel stays open, focus returns to detailBtn
    const esc1 = makeEvent('keydown', { key: 'Escape', target: popover });
    doc.dispatchEvent(esc1);
    assert.equal(esc1.defaultPrevented, true);
    assert.equal(popover.hidden, true, '1st Escape must close inner TPO popover');
    assert.equal(toggle.isOpen(), true, '1st Escape must keep anchored TPO panel open');
    assert.equal(doc.activeElement, detailBtn);

    // 2nd Escape: closes anchored TPO panel and restores focus to #desk-bar-more (since #tpo-options is hidden)
    const esc2 = makeEvent('keydown', { key: 'Escape', target: detailBtn });
    doc.dispatchEvent(esc2);
    assert.equal(esc2.defaultPrevented, true);
    assert.equal(toggle.isOpen(), false, '2nd Escape must close anchored TPO panel');
    assert.equal(doc.activeElement, moreBtn, 'Focus must fall back to visible #desk-bar-more');

    ctrl.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('W14-2b: HeatmapControls Escape stops propagation and restores focus to settings button', () => {
  const { doc } = createSimDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const renderer = {
    container: host,
    options: { palette: 'bookmap', mode: 'intensity', lowCutoffPct: 5, highCutoffPct: 98, gamma: 1, gain: 1, bubbleScale: 1, bubbleMinVol: 0, showBubbles: true, showCob: true, showSvp: false, showCvd: true, showSubpanel: true },
    follow: true,
    autoPrice: true,
    setOptions() {},
    resetSettings() {},
    fitView() {},
    setFollow() {},
  };

  let bubbledEscape = false;
  doc.addEventListener('keydown', e => {
    if (e.key === 'Escape') bubbledEscape = true;
  }, false);

  const controls = new HeatmapControls(renderer, { storage: null });
  controls.setOpen(true);
  assert.equal(controls.isOpen(), true);

  const esc = makeEvent('keydown', { key: 'Escape', target: doc.body });
  doc.dispatchEvent(esc);
  assert.equal(controls.isOpen(), false);
  assert.equal(esc.defaultPrevented, true);
  assert.equal(bubbledEscape, false, 'Escape on open HeatmapPro popover must not leak to lower layers');
  assert.equal(doc.activeElement, controls.btnSettings, 'Focus must return to HeatmapPro settings button');

  controls.destroy();
});

test('W14-3: Narrow-window overflow menu focus restoration for SettingsPanel, ShortcutsModal, and QuickIntervalPrompt', async () => {
  const { doc } = createSimDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const moreBtn = doc.createElement('button');
    moreBtn.id = 'desk-bar-more';
    const moreMenu = doc.createElement('div');
    moreMenu.id = 'desk-bar-more-menu';
    moreMenu.hidden = false;

    const settingsTrigger = doc.createElement('button');
    const shortcutsTrigger = doc.createElement('button');
    moreMenu.append(settingsTrigger, shortcutsTrigger);

    const settingsHost = doc.createElement('div');
    const shortcutsHost = doc.createElement('div');
    const qiHost = doc.createElement('div');
    doc.body.append(moreBtn, moreMenu, settingsHost, shortcutsHost, qiHost);

    // 1. SettingsPanel
    settingsTrigger.focus();
    const panel = mountSettingsPanel(settingsHost, {
      callApp: async () => ({}),
      callEngine: async () => ({}),
    });
    await panel.open();
    moreMenu.hidden = true; // Overflow menu closes on item click
    panel.close();
    assert.equal(doc.activeElement, moreBtn, 'SettingsPanel must restore focus to #desk-bar-more when trigger is hidden');
    panel.destroy();

    // 2. ShortcutsModal
    moreMenu.hidden = false;
    shortcutsTrigger.focus();
    const modal = createShortcutsModal(shortcutsHost);
    modal.open();
    moreMenu.hidden = true;
    modal.close();
    assert.equal(doc.activeElement, moreBtn, 'ShortcutsModal must restore focus to #desk-bar-more when trigger is hidden');
    modal.destroy();

    // 3. QuickIntervalPrompt saves and restores focus on Escape close
    const chartFocusTarget = doc.createElement('button');
    doc.body.appendChild(chartFocusTarget);
    chartFocusTarget.focus();
    const qi = createQuickIntervalPrompt({ doc, host: qiHost, onApplyInterval() {} });
    qi.openWithChar('5');
    assert.equal(qi.isOpen(), true);
    const esc = makeEvent('keydown', { key: 'Escape', target: doc.activeElement });
    assert.equal(qi.handleKeyDown(esc), true);
    assert.equal(qi.isOpen(), false);
    assert.equal(doc.activeElement, chartFocusTarget, 'QuickIntervalPrompt must restore previous focus on close');
    qi.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('W14-4: chart-workspace.js and bar-replay.js guard against open popovers and bar-replay focus', () => {
  const wsSrc = readFileSync(path.resolve(repoRoot, 'src/chart-workspace.js'), 'utf8');
  assert.match(wsSrc, /\.tpo-settings-popover:not\(\[hidden\]\).*#desk-bar-more-menu:not\(\[hidden\]\).*\.hmp-popover\.is-open/);
  assert.match(wsSrc, /if \(event\.target\?\.closest\?\.\('#bar-replay'\)\) return;/);

  const brSrc = readFileSync(path.resolve(repoRoot, 'src/bar-replay.js'), 'utf8');
  assert.match(brSrc, /\.tpo-settings-popover:not\(\[hidden\]\).*#desk-bar-more-menu:not\(\[hidden\]\).*\.hmp-popover\.is-open/);
  assert.match(brSrc, /doc\.getElementById\('desk-bar-more'\)/);
});

test('W14-5: Light theme & narrow-window CSS rules avoid dark-on-light unreadable hardcoded colors and edge clipping', () => {
  const tvCss = readFileSync(path.resolve(repoRoot, 'src/tv-theme.css'), 'utf8');
  const tpoPopBlock = tvCss.slice(
    tvCss.indexOf('.desk-status-bar .tpo-settings-popover {'),
    tvCss.indexOf('.tv-tool-collapse-btn {'),
  );
  assert.match(tpoPopBlock, /background:\s*var\(--panel\)/, '.desk-status-bar .tpo-settings-popover must use var(--panel)');
  assert.doesNotMatch(tpoPopBlock, /#1e222d/i, '.desk-status-bar .tpo-settings-popover must not hardcode dark #1e222d');

  assert.match(tvCss, /:root\[data-tv-theme="light"\] \.tpo-settings-effective/);
  assert.doesNotMatch(tvCss, /\.oac-symbol-picker__category:hover\s*\{\s*background:\s*#2a2e39/i);

  const settingsSrc = readFileSync(path.resolve(repoRoot, 'src/settings-panel.js'), 'utf8');
  assert.match(settingsSrc, /\.settings-confirm-bar\{[^}]*color:var\(--ui-bad-text,#ffd0da\)\}/);

  const fpSrc = readFileSync(path.resolve(repoRoot, 'src/footprint-settings.js'), 'utf8');
  assert.match(fpSrc, /width:\s*min\(440px,\s*calc\(100vw - 24px\)\)/);
});
