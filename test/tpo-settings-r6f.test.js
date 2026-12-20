import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TPO_SETTINGS,
  TPO_ALL_SESSION_LENGTHS,
  TPO_SESSION_MODES,
  TPO_ROW_SIZE_MODES,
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
      if (ev && !('target' in ev)) ev.target = this;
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
      if (selector.startsWith('#')) return this.getAttribute('id') === selector.slice(1);
      if (selector.startsWith('.')) {
        return this.className.split(/\s+/).filter(Boolean).includes(selector.slice(1));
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

test('R6F extended DEFAULT_TPO_SETTINGS fields and enum constants', () => {
  assert.ok(TPO_ALL_SESSION_LENGTHS.includes('1m'));
  assert.ok(TPO_ALL_SESSION_LENGTHS.includes('custom'));
  assert.ok(TPO_SESSION_MODES.includes('exchange'));
  assert.deepEqual(TPO_ROW_SIZE_MODES, ['auto', 'ticks', 'rows', 'manual']);

  assert.equal(DEFAULT_TPO_SETTINGS.customStartTime, '09:00');
  assert.equal(DEFAULT_TPO_SETTINGS.customEndTime, '15:30');
  assert.equal(DEFAULT_TPO_SETTINGS.rthOnly, false);
  assert.equal(DEFAULT_TPO_SETTINGS.exchangeTimezone, 'UTC');
  assert.equal(DEFAULT_TPO_SETTINGS.rowTicks, 10);
  assert.equal(DEFAULT_TPO_SETTINGS.rowCount, 40);
  assert.equal(DEFAULT_TPO_SETTINGS.valueAreaPct, 70);
  assert.equal(DEFAULT_TPO_SETTINGS.ibPeriods, 2);
  assert.equal(DEFAULT_TPO_SETTINGS.showIbExtension, false);
  assert.equal(DEFAULT_TPO_SETTINGS.displayMode, 'auto');
  assert.equal(DEFAULT_TPO_SETTINGS.splitProfile, false);
  assert.equal(DEFAULT_TPO_SETTINGS.showSinglePrints, true);
  assert.equal(DEFAULT_TPO_SETTINGS.showPoc, true);
  assert.equal(DEFAULT_TPO_SETTINGS.showValueArea, true);
  assert.equal(DEFAULT_TPO_SETTINGS.showMid, true);
  assert.equal(DEFAULT_TPO_SETTINGS.showPoorHighLow, true);
  assert.equal(DEFAULT_TPO_SETTINGS.extendPoc, false);
  assert.equal(DEFAULT_TPO_SETTINGS.extendVa, false);
  assert.equal(DEFAULT_TPO_SETTINGS.profilePosition, 'left');
  assert.equal(DEFAULT_TPO_SETTINGS.blockWidth, 5);
  assert.equal(DEFAULT_TPO_SETTINGS.colorScheme, 'gradient');
  assert.deepEqual(DEFAULT_TPO_SETTINGS.tableRows, [
    'vaRange',
    'vah',
    'val',
    'poc',
    'tpoAbovePoc',
    'tpoBelowPoc',
    'rotationFactor',
  ]);
});

test('R6F normalizeTpoSettings validates all new fields and roundtrips through storage', () => {
  const valid = normalizeTpoSettings({
    session: 'CUSTOM',
    sessionMode: 'EXCHANGE',
    rowSizeMode: 'ticks',
    customStartTime: '9:05',
    customEndTime: '16:00',
    rthOnly: true,
    exchangeTimezone: ' America/New_York ',
    rowTicks: 12.6,
    rowCount: 50,
    valueAreaPct: 68,
    ibPeriods: 3,
    showIbExtension: true,
    displayMode: 'LETTERS',
    splitProfile: true,
    showSinglePrints: false,
    showPoc: false,
    showValueArea: false,
    showMid: false,
    showPoorHighLow: false,
    extendPoc: true,
    extendVa: true,
    profilePosition: 'RIGHT',
    blockWidth: 8,
    colorScheme: 'COOL',
    tableRows: ['poc', 'volume', 'bogus', 'poc', 'vah'],
  });

  assert.equal(valid.session, 'custom');
  assert.equal(valid.sessionMode, 'exchange');
  assert.equal(valid.rowSizeMode, 'ticks');
  assert.equal(valid.customStartTime, '09:05');
  assert.equal(valid.customEndTime, '16:00');
  assert.equal(valid.rthOnly, true);
  assert.equal(valid.exchangeTimezone, 'America/New_York');
  assert.equal(valid.rowTicks, 13);
  assert.equal(valid.rowCount, 50);
  assert.equal(valid.valueAreaPct, 68);
  assert.equal(valid.ibPeriods, 3);
  assert.equal(valid.showIbExtension, true);
  assert.equal(valid.displayMode, 'letters');
  assert.equal(valid.splitProfile, true);
  assert.equal(valid.showSinglePrints, false);
  assert.equal(valid.showPoc, false);
  assert.equal(valid.showValueArea, false);
  assert.equal(valid.showMid, false);
  assert.equal(valid.showPoorHighLow, false);
  assert.equal(valid.extendPoc, true);
  assert.equal(valid.extendVa, true);
  assert.equal(valid.profilePosition, 'right');
  assert.equal(valid.blockWidth, 8);
  assert.equal(valid.colorScheme, 'cool');
  assert.deepEqual(valid.tableRows, ['poc', 'volume', 'vah']);

  const invalid = normalizeTpoSettings({
    session: '1M',
    rowSizeMode: 'ROWS',
    customStartTime: '25:99',
    customEndTime: 'not-a-time',
    rthOnly: 'yes',
    exchangeTimezone: '   ',
    rowTicks: 0,
    rowCount: -5,
    valueAreaPct: 120,
    ibPeriods: 99,
    displayMode: 'bars',
    profilePosition: 'center',
    blockWidth: 100,
    colorScheme: 'neon',
    tableRows: 'invalid',
  });

  assert.equal(invalid.session, '1m');
  assert.equal(invalid.rowSizeMode, 'rows');
  assert.equal(invalid.customStartTime, '09:00');
  assert.equal(invalid.customEndTime, '15:30');
  assert.equal(invalid.rthOnly, false);
  assert.equal(invalid.exchangeTimezone, 'UTC');
  assert.equal(invalid.rowTicks, 10);
  assert.equal(invalid.rowCount, 40);
  assert.equal(invalid.valueAreaPct, 70);
  assert.equal(invalid.ibPeriods, 2);
  assert.equal(invalid.displayMode, 'auto');
  assert.equal(invalid.profilePosition, 'left');
  assert.equal(invalid.blockWidth, 5);
  assert.equal(invalid.colorScheme, 'gradient');
  assert.deepEqual(invalid.tableRows, DEFAULT_TPO_SETTINGS.tableRows);

  const storage = createFakeStorage();
  const saved = saveTpoSettings(valid, storage);
  const loaded = loadTpoSettings(storage);
  assert.deepEqual(loaded, saved);
});

test('R6F popover UI toggles, updates extended controls, and CSS parity matches', () => {
  const doc = createFakeDom();
  const anchor = doc.createElement('div');
  doc.body.appendChild(anchor);

  const changes = [];
  const ctrl = createTpoSettingsController({
    anchorEl: anchor,
    onChange: (next) => changes.push(next),
  });
  const root = ctrl.element;

  // CSS parity between injected <style> and src/tpo-settings.css
  const styleEl = doc.head.querySelector('style[data-tpo-settings-style]');
  const cssFileText = readFileSync(join(ROOT_DIR, 'src', 'tpo-settings.css'), 'utf8').trim();
  assert.equal(styleEl.textContent.trim(), cssFileText);

  // Popover toggle button & region
  const detailBtn = root.querySelector('.tpo-settings-detail-btn');
  const popover = root.querySelector('.tpo-settings-popover');
  assert.ok(detailBtn, '세부 설정 버튼이 존재해야 한다');
  assert.ok(popover, '세부 설정 팝오버가 존재해야 한다');
  assert.equal(detailBtn.textContent, '세부 설정');
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(detailBtn.getAttribute('aria-controls'), popover.getAttribute('id'));
  assert.equal(popover.getAttribute('role'), 'region');
  assert.equal(popover.getAttribute('aria-label'), 'TPO 세부 설정');
  assert.equal(popover.hidden, true);

  detailBtn.dispatchEvent('click');
  assert.equal(popover.hidden, false);
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'true');

  // sessionMode shown for 1d, 1w, 1m, custom
  const sessionSelect = root.querySelector('select[data-setting="session"]');
  const modeField = root.querySelector('[data-field="sessionMode"]');
  const customStart = popover.querySelector('input[data-setting="customStartTime"]');
  assert.equal(customStart.disabled, true);

  for (const sess of ['1d', '1w', '1m', 'custom']) {
    sessionSelect.value = sess;
    sessionSelect.dispatchEvent('change');
    assert.equal(modeField.hidden, false, `session=${sess} should show sessionMode`);
    assert.equal(customStart.disabled, sess !== 'custom');
  }

  // Update popover controls
  customStart.value = '08:30';
  customStart.dispatchEvent('change');
  assert.equal(ctrl.getSettings().customStartTime, '08:30');

  const vaInput = popover.querySelector('input[data-setting="valueAreaPct"]');
  vaInput.value = '68';
  vaInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().valueAreaPct, 68);

  const displaySelect = popover.querySelector('select[data-setting="displayMode"]');
  displaySelect.value = 'letters';
  displaySelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().displayMode, 'letters');

  const colorSelect = popover.querySelector('select[data-setting="colorScheme"]');
  colorSelect.value = 'warm';
  colorSelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().colorScheme, 'warm');

  const splitCheck = popover.querySelector('input[data-setting="splitProfile"]');
  splitCheck.checked = true;
  splitCheck.dispatchEvent('change');
  assert.equal(ctrl.getSettings().splitProfile, true);

  // Table row checkboxes including volume
  const volRowCheck = popover.querySelector('input[data-table-row="volume"]');
  assert.ok(volRowCheck);
  assert.equal(volRowCheck.checked, false);
  volRowCheck.checked = true;
  volRowCheck.dispatchEvent('change');
  assert.ok(ctrl.getSettings().tableRows.includes('volume'));

  // hide() closes popover
  ctrl.hide();
  assert.equal(popover.hidden, true);
  assert.equal(detailBtn.getAttribute('aria-expanded'), 'false');

  assert.ok(changes.length >= 6);
  ctrl.destroy();
});

test('R6F normalizeTpoSettings accepts openalgo-charts/profile aliases and scales valueAreaPercent', () => {
  const fromAliases = normalizeTpoSettings({
    valueAreaPercent: 0.68,
    initialBalancePeriods: 4,
    timezone: ' Asia/Seoul ',
    split: true,
    showNakedLevels: false,
  });

  assert.equal(fromAliases.valueAreaPct, 68);
  assert.equal(fromAliases.ibPeriods, 4);
  assert.equal(fromAliases.exchangeTimezone, 'Asia/Seoul');
  assert.equal(fromAliases.splitProfile, true);
  assert.equal(fromAliases.showNakedPoc, false);

  // Extended alias-populated fields must be enumerable so storage roundtrip preserves them
  const storage = createFakeStorage();
  const saved = saveTpoSettings(fromAliases, storage);
  const loaded = loadTpoSettings(storage);
  assert.equal(loaded.valueAreaPct, 68);
  assert.equal(loaded.ibPeriods, 4);
  assert.equal(loaded.exchangeTimezone, 'Asia/Seoul');
  assert.equal(loaded.splitProfile, true);
  assert.equal(loaded.showNakedPoc, false);
  assert.deepEqual(loaded, saved);

  // valueAreaPct <= 1 scaling and edge cases
  assert.equal(normalizeTpoSettings({ valueAreaPct: 0.7 }).valueAreaPct, 70);
  assert.equal(normalizeTpoSettings({ valueAreaPercent: 1 }).valueAreaPct, 100);
  assert.equal(normalizeTpoSettings({ valueAreaPercent: 0.57 }).valueAreaPct, 57);
  assert.equal(normalizeTpoSettings({ valueAreaPercent: 75 }).valueAreaPct, 75);
  assert.equal(normalizeTpoSettings({ valueAreaPercent: 0 }).valueAreaPct, 70);
  assert.equal(normalizeTpoSettings({ valueAreaPercent: -0.2 }).valueAreaPct, 70);

  // Alias keys take precedence over canonical keys when both are provided
  const precedence = normalizeTpoSettings({
    valueAreaPercent: 0.72,
    valueAreaPct: 65,
    initialBalancePeriods: 5,
    ibPeriods: 2,
    timezone: 'America/Chicago',
    exchangeTimezone: 'UTC',
    split: true,
    splitProfile: false,
    showNakedLevels: false,
    showNakedPoc: true,
  });
  assert.equal(precedence.valueAreaPct, 72);
  assert.equal(precedence.ibPeriods, 5);
  assert.equal(precedence.exchangeTimezone, 'America/Chicago');
  assert.equal(precedence.splitProfile, true);
  assert.equal(precedence.showNakedPoc, false);
});
