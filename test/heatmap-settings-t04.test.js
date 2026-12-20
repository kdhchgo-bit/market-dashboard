import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HEATMAP_SETTINGS,
  HEATMAP_SETTINGS_KEY,
  HEATMAP_SETTING_PRESETS,
  normalizeHeatmapSettings,
  loadHeatmapSettings,
  saveHeatmapSettings,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';
import {
  mountHeatmapControls,
} from '../src/heatmap-controls.js';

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
    constructor() {
      this._set = new Set();
    }
    _syncFromAttr(value) {
      this._set = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    contains(name) {
      return this._set.has(name);
    }
    toString() {
      return [...this._set].join(' ');
    }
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
        preventDefault() {},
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
      const ev = { target: doc.body, currentTarget: doc, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn.call(doc, ev);
      return true;
    },
    querySelector(sel) {
      return doc.head.querySelector(sel) || doc.body.querySelector(sel);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

test('T04: all 21 heatmap settings roundtrip and cutoff invariant holds', () => {
  const storage = createFakeStorage();
  const full = {
    priceGroupMode: 'manual',
    priceGroup: 2.5,
    rangePct: 15,
    snapshotMs: 500,
    displayPeriodMin: 60,
    bubbleAggMs: 250,
    palette: 'mono',
    gain: 3.5,
    gamma: 1.2,
    lowCutoffPct: 18,
    highCutoffPct: 88,
    logScale: false,
    bubbleScale: 1.8,
    bubbleMinVol: 12.5,
    showHeatmap: false,
    showBubbles: false,
    showLadder: false,
    showSvp: false,
    showSubpanel: false,
    showVolume: false,
    showCvd: false,
  };
  const saved = saveHeatmapSettings(full, storage);
  assert.deepEqual(saved, full);
  assert.deepEqual(loadHeatmapSettings(storage), full);

  // Cutoff invariant: lowCutoffPct and highCutoffPct cannot collide at 50/50
  const boundary = normalizeHeatmapSettings({ lowCutoffPct: 50, highCutoffPct: 50 });
  assert.ok(boundary.highCutoffPct > boundary.lowCutoffPct, 'highCutoffPct must exceed lowCutoffPct');
});

test('T04: keyboard tab navigation, focus restoration, presets, and cancel revert', () => {
  const doc = createFakeDom();
  const trigger = doc.createElement('button');
  doc.body.appendChild(trigger);
  trigger.focus();

  const storage = createFakeStorage();
  const emitted = [];
  const initial = { ...DEFAULT_HEATMAP_SETTINGS, gain: 1.4, palette: 'mono' };
  const dialog = openHeatmapSettingsDialog({
    settings: initial,
    storage,
    doc,
    host: doc.body,
    onChange: (next) => emitted.push(next),
  });

  const tabBar = doc.body.querySelector('[role="tablist"]');
  const tabs = doc.body.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  assert.equal(doc.activeElement, tabs[0]);
  assert.equal(tabs[0].getAttribute('tabindex'), '0');
  assert.equal(tabs[1].getAttribute('tabindex'), '-1');

  // ArrowRight -> 스타일, End -> 표시, Home -> 입력
  tabBar.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(doc.activeElement, tabs[1]);

  tabBar.dispatchEvent({ type: 'keydown', key: 'End' });
  assert.equal(tabs[2].getAttribute('aria-selected'), 'true');

  tabBar.dispatchEvent({ type: 'keydown', key: 'Home' });
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');

  // Apply preset (스캘핑)
  const presetBtn = doc.body.querySelector('[data-preset="scalping"]');
  assert.ok(presetBtn);
  presetBtn.click();
  assert.equal(dialog.getSettings().gain, HEATMAP_SETTING_PRESETS.scalping.values.gain);
  assert.equal(dialog.getSettings().bubbleAggMs, 250);
  assert.ok(emitted.length >= 1);

  // Cancel reverts to initial snapshot and restores focus to trigger
  const cancelBtn = doc.body.querySelector('[data-action="cancel"]');
  assert.ok(cancelBtn);
  cancelBtn.click();
  assert.equal(dialog.isOpen(), false);
  assert.deepEqual(emitted[emitted.length - 1], initial);
  assert.deepEqual(loadHeatmapSettings(storage), initial);
  assert.equal(doc.activeElement, trigger);
});

test('T04: decimal typing in number inputs does not clobber intermediate text, and dependency dimming works', () => {
  const doc = createFakeDom();
  const storage = createFakeStorage();
  const emitted = [];
  const dialog = openHeatmapSettingsDialog({
    settings: { ...DEFAULT_HEATMAP_SETTINGS, priceGroupMode: 'manual', priceGroup: 1 },
    storage,
    doc,
    host: doc.body,
    onChange: (next) => emitted.push(next),
  });

  const priceGroupInput = doc.body.querySelectorAll('input').find((el) => el.name === 'priceGroup');
  assert.ok(priceGroupInput);

  // Typing incomplete decimal "0." should not overwrite the field or emit invalid reset
  priceGroupInput.value = '0.';
  priceGroupInput.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(priceGroupInput.value, '0.');
  assert.equal(emitted.length, 0);

  // Completing to "0.25" emits immediately
  priceGroupInput.value = '0.25';
  priceGroupInput.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].priceGroup, 0.25);

  // Dependency dimming: turning off showSubpanel dims showVolume & showCvd
  const subpanelCb = doc.body.querySelectorAll('input').find((el) => el.name === 'showSubpanel');
  const volRow = doc.body.querySelector('[data-row-for="showVolume"]');
  const cvdRow = doc.body.querySelector('[data-row-for="showCvd"]');
  assert.equal(volRow.classList.contains('is-muted'), false);

  subpanelCb.checked = false;
  subpanelCb.dispatchEvent({ type: 'change', bubbles: true });
  assert.equal(volRow.classList.contains('is-muted'), true);
  assert.equal(cvdRow.classList.contains('is-muted'), true);

  dialog.close();
});

test('T04: mountHeatmapControls preserves extended settings and passes storage to dialog', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const events = [];

  const ctrl = mountHeatmapControls(container, {
    storage,
    onChange: (next) => events.push(next),
  });

  // setSettings with extended keys preserves them
  ctrl.setSettings({ palette: 'gray', lowCutoffPct: 20, bubbleAggMs: 500, gain: 4.2 }, { silent: true });
  const ext = ctrl.getExtendedSettings();
  assert.equal(ext.palette, 'gray');
  assert.equal(ext.lowCutoffPct, 20);
  assert.equal(ext.bubbleAggMs, 500);
  assert.equal(ext.gain, 4.2);

  // Clicking ⚙ 설정 opens dialog backed by the same storage and toggles aria-expanded
  const settingsBtn = container.querySelector('.hc-settings-btn');
  assert.equal(settingsBtn.getAttribute('aria-expanded'), 'false');
  settingsBtn.click();
  assert.equal(settingsBtn.getAttribute('aria-expanded'), 'true');

  // Changing palette inside dialog persists to the injected storage and emits full settings
  const paletteSelect = doc.body.querySelectorAll('select').find((el) => el.name === 'palette');
  assert.ok(paletteSelect);
  assert.equal(paletteSelect.value, 'gray');
  paletteSelect.value = 'mono';
  paletteSelect.dispatchEvent({ type: 'change', bubbles: true });

  assert.equal(loadHeatmapSettings(storage).palette, 'mono');
  assert.equal(events[events.length - 1].palette, 'mono');
  assert.equal(ctrl.getExtendedSettings().palette, 'mono');

  // Clicking ⚙ 설정 again closes the dialog
  settingsBtn.click();
  assert.equal(settingsBtn.getAttribute('aria-expanded'), 'false');

  ctrl.destroy();
});
