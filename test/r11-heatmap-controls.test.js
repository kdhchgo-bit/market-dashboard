import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_HEATMAP_SETTINGS as EXTENDED_DEFAULTS,
  HEATMAP_SETTINGS_KEY as EXTENDED_KEY,
  HEATMAP_SETTING_PRESETS,
  loadHeatmapSettings as loadExtendedSettings,
  saveHeatmapSettings as saveExtendedSettings,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';
import {
  HEATMAP_SETTINGS_KEY,
  mountHeatmapControls,
} from '../src/heatmap-controls.js';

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

test('R11-B2-1: bidirectional live sync between bottom bar controls and open settings dialog', () => {
  const doc = createFakeDom();
  const cell = doc.createElement('div');
  cell.className = 'oac-grid__cell';
  doc.body.appendChild(cell);
  const storage = createFakeStorage();
  const emitted = [];

  const ctrl = mountHeatmapControls(cell, {
    storage,
    onChange: (next) => emitted.push(next),
  });

  // Open settings dialog via bottom bar button
  const settingsBtn = cell.querySelector('.hc-settings-btn');
  settingsBtn.click();
  assert.equal(settingsBtn.getAttribute('aria-expanded'), 'true');

  const dlgGain = doc.body.querySelectorAll('input').find((el) => el.name === 'gain');
  const dlgGamma = doc.body.querySelectorAll('input').find((el) => el.name === 'gamma');
  const dlgBubbles = doc.body.querySelectorAll('input').find((el) => el.name === 'showBubbles');
  const dlgLadder = doc.body.querySelectorAll('input').find((el) => el.name === 'showLadder');
  const dlgGainReadout = doc.body.querySelector('[data-for="gain"]');
  assert.ok(dlgGain && dlgGamma && dlgBubbles && dlgLadder);

  // 1) Bottom bar -> Open dialog live sync (sliders & checkboxes)
  const barGain = cell.querySelector('[data-setting="gain"]');
  const barGamma = cell.querySelector('[data-setting="gamma"]');
  const barBubbles = cell.querySelector('[data-setting="showBubbles"]');
  const barLadder = cell.querySelector('[data-setting="showLadder"]');
  const barGainVal = cell.querySelector('[data-value-for="gain"]');
  const collapseBtn = cell.querySelector('[data-action="toggle-ladder-collapse"]');

  assert.equal(barGain.getAttribute('step'), '0.05');

  barGain.value = '2.4';
  barGain.dispatchEvent({ type: 'input' });
  assert.equal(dlgGain.value, '2.4');
  assert.equal(dlgGainReadout.textContent, '2.40');

  barGamma.value = '1.35';
  barGamma.dispatchEvent({ type: 'input' });
  assert.equal(dlgGamma.value, '1.35');

  barBubbles.checked = false;
  barBubbles.dispatchEvent({ type: 'change' });
  assert.equal(dlgBubbles.checked, false);

  barLadder.checked = false;
  barLadder.dispatchEvent({ type: 'change' });
  assert.equal(dlgLadder.checked, false);
  assert.equal(collapseBtn.disabled, true);

  // 2) Programmatic setSettings() while dialog is open -> syncs both bar & dialog
  ctrl.setSettings({ gain: 1.75, showLadder: true, palette: 'mono' }, { silent: true });
  assert.equal(barGain.value, '1.75');
  assert.equal(barGainVal.textContent, '1.75');
  assert.equal(dlgGain.value, '1.75');
  assert.equal(dlgLadder.checked, true);
  assert.equal(collapseBtn.disabled, false);

  // 3) Dialog preset (유동성 벽 -> gain: 1.15) -> bottom bar preserves 0.05 precision
  const wallsBtn = doc.body.querySelector('[data-preset="walls"]');
  wallsBtn.click();
  assert.equal(barGain.value, String(HEATMAP_SETTING_PRESETS.walls.values.gain));
  assert.equal(barGainVal.textContent, '1.15');
  assert.equal(loadExtendedSettings(storage).gain, 1.15);

  // 4) Dialog reset -> bottom bar resets
  const resetBtn = doc.body.querySelector('[data-action="reset"]');
  resetBtn.click();
  assert.equal(barGain.value, String(EXTENDED_DEFAULTS.gain));
  assert.equal(barGainVal.textContent, '1.0');
  assert.equal(barBubbles.checked, true);
  assert.equal(barLadder.checked, true);

  ctrl.destroy();
});

test('R11-B2-2: mount restores extended storage when legacy key absent, and syncs external extended writes without clobbering', () => {
  const doc = createFakeDom();
  const storage = createFakeStorage();

  // Pre-seed only extended key (as when settings dialog was used before bottom bar mounted)
  saveExtendedSettings({
    ...EXTENDED_DEFAULTS,
    gain: 2.35,
    gamma: 0.7,
    showBubbles: false,
    showLadder: false,
    palette: 'mono',
  }, storage);
  assert.equal(storage.getItem(HEATMAP_SETTINGS_KEY), null);

  const cell = doc.createElement('div');
  doc.body.appendChild(cell);
  const ctrl = mountHeatmapControls(cell, { storage });

  assert.equal(ctrl.getSettings().gain, 2.35);
  assert.equal(ctrl.getSettings().gamma, 0.7);
  assert.equal(ctrl.getSettings().showBubbles, false);
  assert.equal(ctrl.getSettings().showLadder, false);
  assert.equal(cell.querySelector('[data-value-for="gain"]').textContent, '2.35');
  assert.equal(cell.querySelector('[data-action="toggle-ladder-collapse"]').disabled, true);

  // External dialog updates extended storage while bottom bar is mounted
  const extDlg = openHeatmapSettingsDialog({
    settings: loadExtendedSettings(storage),
    storage,
    doc,
    host: doc.body,
  });
  const palSelect = doc.body.querySelectorAll('select').find((el) => el.name === 'palette');
  palSelect.value = 'gray';
  palSelect.dispatchEvent({ type: 'change', bubbles: true });
  extDlg.close();

  // Adjusting gamma on bottom bar must NOT overwrite external palette='gray'
  const barGamma = cell.querySelector('[data-setting="gamma"]');
  barGamma.value = '1.15';
  barGamma.dispatchEvent({ type: 'input' });

  assert.equal(ctrl.getExtendedSettings().palette, 'gray');
  assert.equal(loadExtendedSettings(storage).palette, 'gray');
  assert.equal(loadExtendedSettings(storage).gamma, 1.15);

  ctrl.destroy();
});

test('R11-B2-3: Korean tooltips/labels, preserved COB button text, notice title, and narrow responsive CSS', () => {
  const doc = createFakeDom();
  const cell = doc.createElement('div');
  cell.className = 'oac-grid__cell';
  doc.body.appendChild(cell);

  const ctrl = mountHeatmapControls(cell, { storage: createFakeStorage() });
  const root = cell.querySelector('.heatmap-controls');

  // Check Korean titles without raw English (Gain)/(Gamma)/(COB)
  const titled = root.querySelectorAll('[title]').map((el) => el.getAttribute('title'));
  assert.ok(titled.length >= 6);
  for (const t of titled) {
    assert.equal(/\((?:Gain|Gamma|COB)\)/i.test(t), false, `unexpected English tag in title: ${t}`);
  }

  // Preserved button texts required by existing tests
  const collapseBtn = root.querySelector('[data-action="toggle-ladder-collapse"]');
  assert.equal(collapseBtn.textContent, 'COB 접기');

  // Notice sets full title tooltip for narrow ellipsis truncation and clears it when hidden
  const longNotice = '호가 데이터 수집 대기 중 · 미장 공개 호가는 장중·지원 종목만 제공됩니다';
  ctrl.setNotice(longNotice);
  const noticeEl = root.querySelector('.hc-notice');
  assert.equal(noticeEl.getAttribute('title'), longNotice);
  ctrl.setNotice('');
  assert.equal(noticeEl.getAttribute('title'), null);

  // Narrow-screen & container-query responsive CSS rules exist and match CSS file
  const cssText = fs.readFileSync(path.join(repoRoot, 'src/heatmap-controls.css'), 'utf8');
  assert.match(cssText, /container-type:\s*inline-size;/);
  assert.match(cssText, /@container\s*\(max-width:\s*560px\)/);
  assert.match(cssText, /@container\s*\(max-width:\s*340px\)/);
  assert.match(cssText, /\.hc-notice[\s\S]*?text-overflow:\s*ellipsis;/);
  assert.match(cssText, /--surface-hover/);
  assert.doesNotMatch(cssText, /#1d2633;\s*\n\}/);
  assert.match(cssText, /@media\s*\(max-width:\s*900px\)[\s\S]*?bottom:\s*86px;/);
  assert.match(cssText, /@media\s*\(max-width:\s*480px\)[\s\S]*?bottom:\s*100px;/);

  ctrl.destroy();
});
