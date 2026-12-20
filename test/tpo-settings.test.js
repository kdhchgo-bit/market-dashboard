import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TPO_SETTINGS,
  TPO_SETTINGS_KEY,
  TPO_SESSION_LENGTHS,
  TPO_BLOCK_MINUTES,
  normalizeTpoSettings,
  loadTpoSettings,
  saveTpoSettings,
  createTpoSettingsController,
} from '../src/tpo-settings.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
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
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }

    get className() {
      return this.attributes.get('class') ?? '';
    }

    set className(val) {
      this.attributes.set('class', String(val || ''));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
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
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(newNode, referenceNode) {
      if (!referenceNode) return this.appendChild(newNode);
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
      const idx = this.children.indexOf(referenceNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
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
      this.parentNode?.removeChild(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const ev = typeof event === 'string' ? { type: event, target: this } : event;
      if (ev && !('target' in ev)) {
        ev.target = this;
      }
      const set = this.listeners.get(ev.type);
      if (!set) return true;
      for (const fn of [...set]) fn(ev);
      return true;
    }

    _matchesSimpleSelector(selector) {
      const attrMatch = selector.match(/^([a-zA-Z0-9_-]*)\[([^\]=]+)(?:="([^"]*)")?\]$/);
      if (attrMatch) {
        const [, tag, attr, expected] = attrMatch;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        if (!this.hasAttribute(attr)) return false;
        if (expected !== undefined && this.getAttribute(attr) !== expected) return false;
        return true;
      }
      if (selector.startsWith('#')) {
        return this.getAttribute('id') === selector.slice(1);
      }
      if (selector.startsWith('.')) {
        const classes = this.className.split(/\s+/).filter(Boolean);
        return classes.includes(selector.slice(1));
      }
      return this.tagName === selector.toUpperCase();
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child._matchesSimpleSelector(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

test('DEFAULT_TPO_SETTINGS and normalizeTpoSettings validate all fields', () => {
  assert.deepEqual(DEFAULT_TPO_SETTINGS, {
    session: '4h',
    sessionMode: 'utc',
    blockMinutes: 30,
    rowSizeMode: 'auto',
    rowSize: 10,
    showInitialBalance: true,
    fillValueArea: true,
    showNakedPoc: true,
    showSummaryTable: true,
  });
  assert.deepEqual(TPO_SESSION_LENGTHS, ['30m', '1h', '2h', '4h', '8h', '1d', '1w']);
  assert.deepEqual(TPO_BLOCK_MINUTES, [5, 15, 30, 60]);

  const normalized = normalizeTpoSettings({
    session: '1D',
    sessionMode: 'KST',
    blockMinutes: '1h',
    rowSizeMode: 'manual',
    rowSize: 25,
    showInitialBalance: false,
    fillValueArea: false,
    showNakedPoc: false,
    showSummaryTable: false,
  });
  assert.deepEqual(normalized, {
    session: '1d',
    sessionMode: 'kst',
    blockMinutes: 60,
    rowSizeMode: 'manual',
    rowSize: 25,
    showInitialBalance: false,
    fillValueArea: false,
    showNakedPoc: false,
    showSummaryTable: false,
  });

  const fallback = normalizeTpoSettings({
    session: 'invalid',
    sessionMode: 'est',
    blockMinutes: 99,
    rowSizeMode: 'bogus',
    rowSize: -5,
  });
  assert.deepEqual(fallback, DEFAULT_TPO_SETTINGS);
});

test('createTpoSettingsController injects style, mounts next to toolbar button, and handles all controls', () => {
  const doc = createFakeDom();
  const header = doc.createElement('header');
  const tpoBtn = doc.createElement('button');
  tpoBtn.setAttribute('id', 'tpo');
  const afterBtn = doc.createElement('button');
  afterBtn.setAttribute('id', 'heatmap-overlay');
  header.appendChild(tpoBtn);
  header.appendChild(afterBtn);
  doc.body.appendChild(header);

  const legacySelect = doc.createElement('select');
  legacySelect.setAttribute('id', 'tpo-session-mode');
  for (const v of ['utc', 'kst']) {
    const opt = doc.createElement('option');
    opt.value = v;
    legacySelect.appendChild(opt);
  }
  legacySelect.value = 'utc';
  doc.body.appendChild(legacySelect);

  const changes = [];
  const ctrl = createTpoSettingsController({
    anchorEl: tpoBtn,
    onChange: (next) => changes.push(next),
  });

  // Style injected into head
  const styleEl = doc.head.querySelector('style[data-tpo-settings-style]');
  assert.ok(styleEl, 'should inject <style data-tpo-settings-style>');
  assert.match(styleEl.textContent, /\.tpo-settings/);

  // Mounted right after #tpo button
  assert.equal(header.children[0], tpoBtn);
  assert.equal(header.children[1], ctrl.element);
  assert.equal(header.children[2], afterBtn);
  assert.equal(legacySelect.hidden, true);
  assert.equal(legacySelect.getAttribute('data-tpo-absorbed'), 'true');

  // Initial settings
  assert.deepEqual(ctrl.getSettings(), DEFAULT_TPO_SETTINGS);

  // Daily mode select is hidden when session is 4h, shown when session is 1d
  const sessionSelect = ctrl.element.querySelector('[data-setting="session"]');
  const modeField = ctrl.element.querySelector('[data-field="sessionMode"]');
  const modeSelect = ctrl.element.querySelector('[data-setting="sessionMode"]');
  assert.equal(modeField.hidden, true);
  assert.equal(modeSelect.disabled, true);

  sessionSelect.value = '1d';
  sessionSelect.dispatchEvent('change');
  assert.equal(modeField.hidden, false);
  assert.equal(modeSelect.disabled, false);
  assert.equal(changes.at(-1).session, '1d');

  // Changing UTC/KST syncs #tpo-session-mode and dispatches change on it
  let legacyChangeCount = 0;
  legacySelect.addEventListener('change', () => { legacyChangeCount += 1; });
  modeSelect.value = 'kst';
  modeSelect.dispatchEvent('change');
  assert.equal(legacySelect.value, 'kst');
  assert.equal(legacyChangeCount, 1);
  assert.equal(changes.at(-1).sessionMode, 'kst');

  // External change on #tpo-session-mode syncs back to controller
  legacySelect.value = 'utc';
  legacySelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().sessionMode, 'utc');
  assert.equal(modeSelect.value, 'utc');

  // Block length
  const blockSelect = ctrl.element.querySelector('[data-setting="blockMinutes"]');
  blockSelect.value = '15';
  blockSelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().blockMinutes, 15);

  // Row size: auto -> manual -> numeric input
  const rowModeSelect = ctrl.element.querySelector('[data-setting="rowSizeMode"]');
  const rowSizeInput = ctrl.element.querySelector('[data-setting="rowSize"]');
  assert.equal(rowSizeInput.hidden, true);
  assert.equal(rowSizeInput.disabled, true);

  rowModeSelect.value = 'manual';
  rowModeSelect.dispatchEvent('change');
  assert.equal(rowSizeInput.hidden, false);
  assert.equal(rowSizeInput.disabled, false);

  rowSizeInput.value = '25.5';
  rowSizeInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().rowSize, 25.5);

  // Invalid row size reverts
  rowSizeInput.value = '-3';
  rowSizeInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().rowSize, 25.5);
  assert.equal(rowSizeInput.value, '25.5');

  // 4 toggles
  for (const key of ['showInitialBalance', 'fillValueArea', 'showNakedPoc', 'showSummaryTable']) {
    const input = ctrl.element.querySelector(`[data-setting="${key}"]`);
    assert.equal(input.checked, true);
    input.checked = false;
    input.dispatchEvent('change');
    assert.equal(ctrl.getSettings()[key], false);
  }

  // setSettings restores workspace state without firing onChange unless emit: true
  const beforeRestoreCount = changes.length;
  ctrl.setSettings({ session: '1w', blockMinutes: 5, showNakedPoc: true });
  assert.equal(changes.length, beforeRestoreCount);
  assert.equal(ctrl.getSettings().session, '1w');
  assert.equal(ctrl.getSettings().blockMinutes, 5);
  assert.equal(ctrl.getSettings().showNakedPoc, true);

  // show / hide
  ctrl.hide();
  assert.equal(ctrl.isVisible(), false);
  ctrl.show();
  assert.equal(ctrl.isVisible(), true);

  // destroy cleans up DOM and style
  ctrl.destroy();
  assert.equal(header.children.length, 2);
  assert.equal(doc.head.querySelector('style[data-tpo-settings-style]'), null);
});

test('loadTpoSettings / saveTpoSettings roundtrip and CSS file parity', () => {
  const storage = createFakeStorage();
  const saved = saveTpoSettings({ session: '8h', blockMinutes: 60, showSummaryTable: false }, storage);
  assert.equal(saved.session, '8h');
  assert.equal(saved.blockMinutes, 60);
  assert.equal(saved.showSummaryTable, false);
  assert.ok(storage.getItem(TPO_SETTINGS_KEY));

  const loaded = loadTpoSettings(storage);
  assert.deepEqual(loaded, saved);

  const cssText = readFileSync(join(ROOT_DIR, 'src', 'tpo-settings.css'), 'utf8');
  assert.match(cssText, /\.tpo-settings\s*\{/);
  assert.match(cssText, /\.tpo-settings-number/);
});
