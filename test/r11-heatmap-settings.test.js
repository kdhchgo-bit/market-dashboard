import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_BUBBLE_OPACITY,
  DEFAULT_HEATMAP_SETTINGS,
  HEATMAP_SETTING_PRESETS,
  HEATMAP_SETTINGS_KEY,
  loadHeatmapSettings,
  openHeatmapSettingsDialog,
  saveHeatmapSettings,
} from '../src/heatmap-settings.js';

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

function createFakeDom({ innerWidth = 1536, innerHeight = 794 } = {}) {
  class FakeClassList {
    constructor(el) {
      this.el = el;
    }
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
      const removeSet = new Set(names);
      const next = this._list().filter((n) => !removeSet.has(n));
      this.el.attributes.set('class', next.join(' '));
    }
    contains(name) {
      return this._list().includes(name);
    }
  }

  class FakeStyle {
    constructor() {
      this._props = new Map();
    }
    setProperty(name, value) {
      this._props.set(name, String(value));
      this[name] = String(value);
    }
    getPropertyValue(name) {
      return this._props.get(name) ?? this[name] ?? '';
    }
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
    get name() {
      return this.attributes.get('name') || '';
    }
    set name(val) {
      this.attributes.set('name', String(val || ''));
    }
    get id() {
      return this.attributes.get('id') || '';
    }
    set id(val) {
      this.attributes.set('id', String(val || ''));
    }
    get className() {
      return this.attributes.get('class') ?? '';
    }
    set className(val) {
      this.attributes.set('class', String(val || ''));
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'hidden') this.hidden = true;
      if (name === 'value') this.value = str;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = str;
      }
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    getBoundingClientRect() {
      return { width: this._rectWidth, height: 0, top: 0, left: 0, right: this._rectWidth, bottom: 0 };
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
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    addEventListener(type, handler) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(handler);
    }
    removeEventListener(type, handler) {
      this.listeners.get(type)?.delete(handler);
    }
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      evt.target ??= this;
      let cur = this;
      while (cur) {
        const handlers = cur.listeners.get(evt.type);
        if (handlers) {
          for (const fn of [...handlers]) fn(evt);
        }
        cur = evt.bubbles ? cur.parentNode : null;
      }
      return true;
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this, bubbles: true });
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el, selector) {
    if (!el || !el.tagName) return false;
    const attrMatch = selector.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      if (val !== undefined && el.getAttribute(attr) !== val) return false;
      return true;
    }
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
    }
    if (selector.startsWith('#')) {
      return el.id === selector.slice(1);
    }
    return el.tagName === selector.toUpperCase();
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
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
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
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt } : evt;
      for (const fn of [...(docListeners.get(e.type) || [])]) fn(e);
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.clientWidth = innerWidth;
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return { doc, win };
}

test('R11-b1-1: dialog avoids overlapping #right-dock, responds to resize, and aligns CSS structure with footprint-settings', () => {
  const { doc, win } = createFakeDom({ innerWidth: 1536, innerHeight: 794 });
  const rightDock = doc.createElement('aside');
  rightDock.id = 'right-dock';
  rightDock._rectWidth = 340;
  doc.body.appendChild(rightDock);

  const dlg = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    settings: { ...DEFAULT_HEATMAP_SETTINGS },
  });

  assert.equal(dlg.element.style.getPropertyValue('--hm-dialog-right'), '356px');

  // Hiding #right-dock + resize shifts dialog back to 16px right padding
  rightDock.hidden = true;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(dlg.element.style.getPropertyValue('--hm-dialog-right'), '16px');

  // Re-opening #right-dock on narrow viewport (640px) avoids squeezing dialog below 360px
  rightDock.hidden = false;
  win.innerWidth = 640;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(dlg.element.style.getPropertyValue('--hm-dialog-right'), '16px');

  // CSS-hidden #right-dock (e.g. detached window with stale inline style.width) stays at 16px
  win.innerWidth = 1536;
  rightDock._rectWidth = 0;
  rightDock.style.width = '340px';
  win.getComputedStyle = () => ({ display: 'none', visibility: 'visible' });
  win.dispatchEvent({ type: 'resize' });
  assert.equal(dlg.element.style.getPropertyValue('--hm-dialog-right'), '16px');
  delete win.getComputedStyle;

  dlg.close();

  const styleEl = doc.head.querySelector('style[data-heatmap-settings-style]');
  assert.ok(styleEl, 'heatmap settings stylesheet must exist');
  const css = styleEl.textContent;

  // Footprint-aligned theme tokens, viewport-safe sizing, compact checkbox density, light-theme safety
  assert.match(css, /\.hm-settings-dialog\s*\{[^}]*width:\s*min\(440px,\s*100%\)/s);
  assert.match(css, /\.hm-settings-dialog\s*\{[^}]*height:\s*min\(660px,\s*calc\(100vh - 64px\)\)/s);
  assert.match(css, /\.hm-settings-check\s*\{[^}]*min-height:\s*28px;[^}]*padding:\s*4px 8px;/s);
  assert.match(css, /\.hm-settings-btn\s*\{[^}]*height:\s*30px;/s);
  assert.match(css, /\.hm-settings-btn-primary\s*\{[^}]*color:\s*#ffffff;/s);
  assert.equal(css.includes('rgba(17, 21, 28, 0.55)'), false, 'must not hardcode dark-only preset bar background');
  assert.ok(css.includes('.hm-settings-preset-btn[aria-pressed="true"]'), 'preset selected state CSS must exist');
  assert.ok(css.includes('.hm-settings-disabled-reason'), 'disabled reason CSS must exist');
});

test('R11-b1-2: disabled items set disabled state and display clear Korean reasons across all 3 tabs', () => {
  const { doc } = createFakeDom();
  const dlg = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    settings: {
      ...DEFAULT_HEATMAP_SETTINGS,
      priceGroupMode: 'auto',
      showBubbles: false,
      showLadder: false,
      showSubpanel: false,
    },
  });

  const expectedDisabled = [
    ['priceGroup', '자동'],
    ['bubbleScale', '체결 거품'],
    ['bubbleOpacity', '체결 거품'],
    ['bubbleMinVol', '체결 거품'],
    ['showSvp', '호가 래더'],
    ['showVolume', '하단 서브패널'],
    ['showCvd', '하단 서브패널'],
  ];

  for (const [key, expectedKeyword] of expectedDisabled) {
    const input = doc.body.querySelector(`[name="${key}"]`);
    const row = doc.body.querySelector(`[data-row-for="${key}"]`);
    const reason = doc.body.querySelector(`[data-disabled-reason-for="${key}"]`);
    assert.ok(input, `${key} input must exist`);
    assert.equal(input.disabled, true, `${key} input must be disabled`);
    assert.equal(input.getAttribute('aria-disabled'), 'true');
    assert.equal(row.classList.contains('is-muted'), true, `${key} row must have is-muted`);
    assert.equal(row.getAttribute('data-disabled'), 'true');
    assert.ok(reason, `${key} disabled reason element must exist`);
    assert.equal(reason.hidden, false, `${key} disabled reason must be visible`);
    assert.ok(reason.textContent.includes(expectedKeyword), `${key} reason should explain "${expectedKeyword}", got "${reason.textContent}"`);
  }

  // Enabling parent toggles clears disabled state & hides reasons
  const modeSelect = doc.body.querySelector('select[name="priceGroupMode"]');
  modeSelect.value = 'manual';
  modeSelect.dispatchEvent({ type: 'change', bubbles: true });

  for (const toggleName of ['showBubbles', 'showLadder', 'showSubpanel']) {
    const cb = doc.body.querySelector(`input[name="${toggleName}"]`);
    cb.checked = true;
    cb.dispatchEvent({ type: 'change', bubbles: true });
  }

  for (const [key] of expectedDisabled) {
    const input = doc.body.querySelector(`[name="${key}"]`);
    const row = doc.body.querySelector(`[data-row-for="${key}"]`);
    const reason = doc.body.querySelector(`[data-disabled-reason-for="${key}"]`);
    assert.equal(input.disabled, false, `${key} input must re-enable`);
    assert.equal(input.getAttribute('aria-disabled'), null);
    assert.equal(row.classList.contains('is-muted'), false);
    assert.equal(reason.hidden, true, `${key} disabled reason must hide when enabled`);
    assert.equal(reason.textContent, '');
  }

  dlg.close();
});

test('R11-b1-3: preset buttons show selected indicator (aria-pressed + .is-active) and update on edits, reset, and cancel', () => {
  const { doc } = createFakeDom();
  const initial = { ...DEFAULT_HEATMAP_SETTINGS, ...HEATMAP_SETTING_PRESETS.walls.values };
  const dlg = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    settings: initial,
  });

  const scalpingBtn = doc.body.querySelector('[data-preset="scalping"]');
  const wallsBtn = doc.body.querySelector('[data-preset="walls"]');
  const cleanBtn = doc.body.querySelector('[data-preset="clean"]');

  // Initial state matches 'walls'
  assert.equal(wallsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(wallsBtn.classList.contains('is-active'), true);
  assert.equal(scalpingBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(cleanBtn.getAttribute('aria-pressed'), 'false');

  // Switch to 'scalping'
  scalpingBtn.click();
  assert.equal(scalpingBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(scalpingBtn.classList.contains('is-active'), true);
  assert.equal(wallsBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(wallsBtn.classList.contains('is-active'), false);

  // Tweaking gain clears active preset
  const gainInput = doc.body.querySelector('input[name="gain"]');
  gainInput.value = '2.4';
  gainInput.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(scalpingBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(scalpingBtn.classList.contains('is-active'), false);

  // Cancel restores initial 'walls' preset indicator
  doc.body.querySelector('[data-action="cancel"]').click();
  assert.equal(wallsBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(wallsBtn.classList.contains('is-active'), true);

  // Re-open with scalping, click 기본값 -> clears preset indicator
  const dlg2 = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    settings: { ...DEFAULT_HEATMAP_SETTINGS, ...HEATMAP_SETTING_PRESETS.scalping.values },
  });
  const scalpingBtn2 = doc.body.querySelector('[data-preset="scalping"]');
  assert.equal(scalpingBtn2.getAttribute('aria-pressed'), 'true');
  doc.body.querySelector('[data-action="reset"]').click();
  assert.equal(scalpingBtn2.getAttribute('aria-pressed'), 'false');
  assert.equal(scalpingBtn2.classList.contains('is-active'), false);

  dlg2.close();
});

test('R11-b1-4: Cancel restores full initial state (including bubbleOpacity, showCurrentBook, disabled reasons) and Reset restores defaults', () => {
  const { doc } = createFakeDom();
  const storage = createFakeStorage();
  const emitted = [];
  const initial = {
    ...DEFAULT_HEATMAP_SETTINGS,
    priceGroupMode: 'manual',
    priceGroup: 2.5,
    palette: 'bookmap_pro',
    gain: 1.75,
    bubbleOpacity: 0.72,
    showCurrentBook: false,
    showBubbles: false,
  };
  saveHeatmapSettings(initial, storage);

  const dlg = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    storage,
    settings: initial,
    onChange: (next) => emitted.push(next),
  });

  // Apply clean preset then reset to defaults, then cancel -> must revert to initial
  doc.body.querySelector('[data-preset="clean"]').click();
  doc.body.querySelector('[data-action="reset"]').click();
  const afterReset = emitted.at(-1);
  assert.deepEqual(afterReset, DEFAULT_HEATMAP_SETTINGS);
  assert.equal(doc.body.querySelector('[name="priceGroup"]').disabled, true);
  assert.equal(doc.body.querySelector('[data-disabled-reason-for="priceGroup"]').hidden, false);
  assert.equal(doc.body.querySelector('[name="bubbleOpacity"]').value, String(DEFAULT_BUBBLE_OPACITY));
  assert.equal(doc.body.querySelector('[name="showCurrentBook"]').checked, true);

  // Cancel reverts back to initial
  doc.body.querySelector('[data-action="cancel"]').click();
  assert.equal(dlg.isOpen(), false);
  assert.deepEqual(loadHeatmapSettings(storage), initial);
  assert.deepEqual(emitted.at(-1), initial);

  // Re-open and click 기본값 -> persists DEFAULT_HEATMAP_SETTINGS and keeps it on 확인
  const dlg2 = openHeatmapSettingsDialog({
    doc,
    host: doc.body,
    storage,
    settings: loadHeatmapSettings(storage),
  });
  doc.body.querySelector('[data-action="reset"]').click();
  const confirmBtn = doc.body.querySelectorAll('button').find(
    (b) => b.getAttribute('data-action') === 'close' && b.classList.contains('hm-settings-btn-primary'),
  );
  confirmBtn.click();
  assert.equal(dlg2.isOpen(), false);
  assert.deepEqual(loadHeatmapSettings(storage), DEFAULT_HEATMAP_SETTINGS);
  assert.equal(storage.getItem(HEATMAP_SETTINGS_KEY) !== null, true);
});
