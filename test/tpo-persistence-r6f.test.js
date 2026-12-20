import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TPO_SETTINGS_KEY,
  DEFAULT_TPO_SETTINGS,
  createTpoSettingsController,
  saveTpoSettings,
  loadTpoSettings,
} from '../src/tpo-settings.js';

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
    _dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }

    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }

    _syncToAttr() {
      this._el._className = Array.from(this._set).join(' ');
      this._el.attributes.set('class', this._el._className);
    }

    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
      this._syncToAttr();
    }

    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
      this._syncToAttr();
    }

    contains(token) {
      return this._set.has(token);
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList(this);
      this._className = '';
      this._value = '';
      this._textContent = '';
      this.hidden = false;
      this.checked = false;
      this.disabled = false;
      this.type = '';
    }

    get className() {
      return this._className;
    }

    set className(val) {
      this._className = String(val ?? '');
      this.attributes.set('class', this._className);
      this.classList._syncFromString(this._className);
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
    }

    get value() {
      return this._value;
    }

    set value(val) {
      this._value = String(val ?? '');
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(newNode, refNode) {
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
      newNode.parentNode = this;
      if (!refNode) {
        this.children.push(newNode);
        return newNode;
      }
      const idx = this.children.indexOf(refNode);
      if (idx < 0) {
        this.children.push(newNode);
      } else {
        this.children.splice(idx, 0, newNode);
      }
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
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }

    setAttribute(name, value) {
      const key = String(name);
      const str = String(value);
      this.attributes.set(key, str);
      if (key === 'class') {
        this._className = str;
        this.classList._syncFromString(str);
      } else if (key === 'value') {
        this._value = str;
      } else if (key === 'type') {
        this.type = str;
      }
    }

    getAttribute(name) {
      const key = String(name);
      return this.attributes.has(key) ? this.attributes.get(key) : null;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : (event || {});
      if (!evt.target) evt.target = this;
      const set = this.listeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) {
          fn.call(this, evt);
        }
      }
      return true;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const matchers = parseSelector(selector);
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesAny(child, matchers)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  function parseSelector(selector) {
    return String(selector || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  }

  function matchesSingle(el, sel) {
    const attrMatch = /^([a-zA-Z0-9_-]+)?\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(sel);
    if (attrMatch) {
      const [, tag, attrName, attrVal] = attrMatch;
      if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      const actual = el.getAttribute(attrName);
      if (actual === null) return false;
      if (attrVal !== undefined && actual !== attrVal) return false;
      return true;
    }
    if (sel.startsWith('.')) {
      return el.classList.contains(sel.slice(1));
    }
    if (sel.startsWith('#')) {
      return el.getAttribute('id') === sel.slice(1);
    }
    return el.tagName.toLowerCase() === sel.toLowerCase();
  }

  function matchesAny(el, matchers) {
    return matchers.some((sel) => matchesSingle(el, sel));
  }

  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.body?.querySelector(`#${id}`) ?? null;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

const R6F_ALL_FIELDS_VARIANT_A = {
  session: '1m',
  sessionMode: 'exchange',
  customStartTime: '08:30',
  customEndTime: '16:15',
  rthOnly: true,
  exchangeTimezone: 'America/New_York',
  rowSizeMode: 'ticks',
  rowTicks: 25,
  rowCount: 64,
  valueAreaPct: 68,
  ibPeriods: 4,
  showIbExtension: true,
  displayMode: 'blocks',
  splitProfile: true,
  showSinglePrints: false,
  showPoc: false,
  showValueArea: false,
  showMid: false,
  showPoorHighLow: false,
  extendPoc: true,
  extendVa: true,
  profilePosition: 'right',
  blockWidth: 12,
  colorScheme: 'cool',
  tableRows: ['vah', 'val', 'poc', 'volume'],
};

const R6F_ALL_FIELDS_VARIANT_B = {
  session: 'custom',
  sessionMode: 'exchange',
  customStartTime: '09:30',
  customEndTime: '16:00',
  rthOnly: false,
  exchangeTimezone: 'Asia/Seoul',
  rowSizeMode: 'rows',
  rowTicks: 15,
  rowCount: 80,
  valueAreaPct: 75,
  ibPeriods: 3,
  showIbExtension: false,
  displayMode: 'letters',
  splitProfile: false,
  showSinglePrints: true,
  showPoc: true,
  showValueArea: true,
  showMid: true,
  showPoorHighLow: true,
  extendPoc: false,
  extendVa: false,
  profilePosition: 'left',
  blockWidth: 8,
  colorScheme: 'warm',
  tableRows: [],
};

function assertAllR6fFieldsMatch(actual, expected) {
  assert.equal(actual.session, expected.session);
  assert.equal(actual.sessionMode, expected.sessionMode);
  assert.equal(actual.customStartTime, expected.customStartTime);
  assert.equal(actual.customEndTime, expected.customEndTime);
  assert.equal(actual.rthOnly, expected.rthOnly);
  assert.equal(actual.exchangeTimezone, expected.exchangeTimezone);
  assert.equal(actual.rowSizeMode, expected.rowSizeMode);
  assert.equal(actual.rowTicks, expected.rowTicks);
  assert.equal(actual.rowCount, expected.rowCount);
  assert.equal(actual.valueAreaPct, expected.valueAreaPct);
  assert.equal(actual.ibPeriods, expected.ibPeriods);
  assert.equal(actual.showIbExtension, expected.showIbExtension);
  assert.equal(actual.displayMode, expected.displayMode);
  assert.equal(actual.splitProfile, expected.splitProfile);
  assert.equal(actual.showSinglePrints, expected.showSinglePrints);
  assert.equal(actual.showPoc, expected.showPoc);
  assert.equal(actual.showValueArea, expected.showValueArea);
  assert.equal(actual.showMid, expected.showMid);
  assert.equal(actual.showPoorHighLow, expected.showPoorHighLow);
  assert.equal(actual.extendPoc, expected.extendPoc);
  assert.equal(actual.extendVa, expected.extendVa);
  assert.equal(actual.profilePosition, expected.profilePosition);
  assert.equal(actual.blockWidth, expected.blockWidth);
  assert.equal(actual.colorScheme, expected.colorScheme);
  assert.deepEqual(actual.tableRows, expected.tableRows);
}

test('saveTpoSettings / loadTpoSettings: round-trips ALL R6F fields (1m, exchange, ticks)', () => {
  const storage = createFakeStorage();

  const saved = saveTpoSettings(R6F_ALL_FIELDS_VARIANT_A, storage);
  assertAllR6fFieldsMatch(saved, R6F_ALL_FIELDS_VARIANT_A);

  const rawJson = storage.getItem(TPO_SETTINGS_KEY);
  assert.ok(rawJson, 'expected settings JSON to be written under TPO_SETTINGS_KEY');
  const parsed = JSON.parse(rawJson);
  assertAllR6fFieldsMatch(parsed, R6F_ALL_FIELDS_VARIANT_A);

  const reloaded = loadTpoSettings(storage);
  assertAllR6fFieldsMatch(reloaded, R6F_ALL_FIELDS_VARIANT_A);
});

test('saveTpoSettings / loadTpoSettings: round-trips ALL R6F fields (custom, rows, letters, empty tableRows)', () => {
  const storage = createFakeStorage();

  const saved = saveTpoSettings(R6F_ALL_FIELDS_VARIANT_B, storage);
  assertAllR6fFieldsMatch(saved, R6F_ALL_FIELDS_VARIANT_B);

  const reloaded = loadTpoSettings(storage);
  assertAllR6fFieldsMatch(reloaded, R6F_ALL_FIELDS_VARIANT_B);
});

test('createTpoSettingsController: UI interactions persist ALL R6F fields across reload (1m, exchange, ticks)', () => {
  const storage = createFakeStorage();

  // Session 1: user changes every R6F field via DOM controls
  const doc1 = createFakeDom();
  const anchor1 = doc1.createElement('div');
  doc1.body.appendChild(anchor1);

  const ctrl1 = createTpoSettingsController({ anchorEl: anchor1, storage });
  const root1 = ctrl1.element;

  const setControlValue = (settingKey, value) => {
    const el = root1.querySelector(`[data-setting="${settingKey}"]`);
    assert.ok(el, `missing control for [data-setting="${settingKey}"]`);
    if (el.type === 'checkbox') {
      el.checked = Boolean(value);
    } else {
      el.value = String(value);
    }
    el.dispatchEvent('change');
  };

  setControlValue('session', R6F_ALL_FIELDS_VARIANT_A.session);
  setControlValue('sessionMode', R6F_ALL_FIELDS_VARIANT_A.sessionMode);
  setControlValue('customStartTime', R6F_ALL_FIELDS_VARIANT_A.customStartTime);
  setControlValue('customEndTime', R6F_ALL_FIELDS_VARIANT_A.customEndTime);
  setControlValue('rthOnly', R6F_ALL_FIELDS_VARIANT_A.rthOnly);
  setControlValue('exchangeTimezone', R6F_ALL_FIELDS_VARIANT_A.exchangeTimezone);
  setControlValue('rowSizeMode', R6F_ALL_FIELDS_VARIANT_A.rowSizeMode);
  setControlValue('rowTicks', R6F_ALL_FIELDS_VARIANT_A.rowTicks);
  setControlValue('rowCount', R6F_ALL_FIELDS_VARIANT_A.rowCount);
  setControlValue('valueAreaPct', R6F_ALL_FIELDS_VARIANT_A.valueAreaPct);
  setControlValue('ibPeriods', R6F_ALL_FIELDS_VARIANT_A.ibPeriods);
  setControlValue('showIbExtension', R6F_ALL_FIELDS_VARIANT_A.showIbExtension);
  setControlValue('displayMode', R6F_ALL_FIELDS_VARIANT_A.displayMode);
  setControlValue('splitProfile', R6F_ALL_FIELDS_VARIANT_A.splitProfile);
  setControlValue('showSinglePrints', R6F_ALL_FIELDS_VARIANT_A.showSinglePrints);
  setControlValue('showPoc', R6F_ALL_FIELDS_VARIANT_A.showPoc);
  setControlValue('showValueArea', R6F_ALL_FIELDS_VARIANT_A.showValueArea);
  setControlValue('showMid', R6F_ALL_FIELDS_VARIANT_A.showMid);
  setControlValue('showPoorHighLow', R6F_ALL_FIELDS_VARIANT_A.showPoorHighLow);
  setControlValue('extendPoc', R6F_ALL_FIELDS_VARIANT_A.extendPoc);
  setControlValue('extendVa', R6F_ALL_FIELDS_VARIANT_A.extendVa);
  setControlValue('profilePosition', R6F_ALL_FIELDS_VARIANT_A.profilePosition);
  setControlValue('blockWidth', R6F_ALL_FIELDS_VARIANT_A.blockWidth);
  setControlValue('colorScheme', R6F_ALL_FIELDS_VARIANT_A.colorScheme);

  const tableRowInputs = root1.querySelectorAll('input[data-table-row]');
  assert.ok(tableRowInputs.length >= 8, 'expected table row checkboxes');
  for (const input of tableRowInputs) {
    const key = input.getAttribute('data-table-row');
    input.checked = R6F_ALL_FIELDS_VARIANT_A.tableRows.includes(key);
    input.dispatchEvent('change');
  }

  assertAllR6fFieldsMatch(ctrl1.getSettings(), R6F_ALL_FIELDS_VARIANT_A);
  ctrl1.destroy();

  // Session 2: fresh DOM + new controller reading from the same storage
  const doc2 = createFakeDom();
  const anchor2 = doc2.createElement('div');
  doc2.body.appendChild(anchor2);

  const ctrl2 = createTpoSettingsController({ anchorEl: anchor2, storage });
  const reloaded = ctrl2.getSettings();
  assertAllR6fFieldsMatch(reloaded, R6F_ALL_FIELDS_VARIANT_A);

  // Verify DOM controls hydrated with persisted values on reload
  const root2 = ctrl2.element;
  assert.equal(root2.querySelector('[data-setting="session"]').value, '1m');
  assert.equal(root2.querySelector('[data-setting="sessionMode"]').value, 'exchange');
  assert.equal(root2.querySelector('[data-setting="customStartTime"]').value, '08:30');
  assert.equal(root2.querySelector('[data-setting="customEndTime"]').value, '16:15');
  assert.equal(root2.querySelector('[data-setting="rthOnly"]').checked, true);
  assert.equal(root2.querySelector('[data-setting="exchangeTimezone"]').value, 'America/New_York');
  assert.equal(root2.querySelector('[data-setting="rowSizeMode"]').value, 'ticks');
  assert.equal(root2.querySelector('[data-setting="rowTicks"]').value, '25');
  assert.equal(root2.querySelector('[data-setting="rowCount"]').value, '64');
  assert.equal(root2.querySelector('[data-setting="valueAreaPct"]').value, '68');
  assert.equal(root2.querySelector('[data-setting="ibPeriods"]').value, '4');
  assert.equal(root2.querySelector('[data-setting="showIbExtension"]').checked, true);
  assert.equal(root2.querySelector('[data-setting="displayMode"]').value, 'blocks');
  assert.equal(root2.querySelector('[data-setting="splitProfile"]').checked, true);
  assert.equal(root2.querySelector('[data-setting="showSinglePrints"]').checked, false);
  assert.equal(root2.querySelector('[data-setting="showPoc"]').checked, false);
  assert.equal(root2.querySelector('[data-setting="showValueArea"]').checked, false);
  assert.equal(root2.querySelector('[data-setting="showMid"]').checked, false);
  assert.equal(root2.querySelector('[data-setting="showPoorHighLow"]').checked, false);
  assert.equal(root2.querySelector('[data-setting="extendPoc"]').checked, true);
  assert.equal(root2.querySelector('[data-setting="extendVa"]').checked, true);
  assert.equal(root2.querySelector('[data-setting="profilePosition"]').value, 'right');
  assert.equal(root2.querySelector('[data-setting="blockWidth"]').value, '12');
  assert.equal(root2.querySelector('[data-setting="colorScheme"]').value, 'cool');

  const checkedRows2 = root2
    .querySelectorAll('input[data-table-row]')
    .filter((el) => el.checked)
    .map((el) => el.getAttribute('data-table-row'));
  assert.deepEqual(checkedRows2, R6F_ALL_FIELDS_VARIANT_A.tableRows);

  ctrl2.destroy();
});

test('createTpoSettingsController: setSettings persists custom session / rows / mono / letters across reload', () => {
  const storage = createFakeStorage();

  const doc1 = createFakeDom();
  const anchor1 = doc1.createElement('div');
  doc1.body.appendChild(anchor1);

  const ctrl1 = createTpoSettingsController({ anchorEl: anchor1, storage });
  ctrl1.setSettings({ ...R6F_ALL_FIELDS_VARIANT_B, colorScheme: 'mono' }, { emit: true });
  ctrl1.destroy();

  const doc2 = createFakeDom();
  const anchor2 = doc2.createElement('div');
  doc2.body.appendChild(anchor2);

  const ctrl2 = createTpoSettingsController({ anchorEl: anchor2, storage });
  assertAllR6fFieldsMatch(ctrl2.getSettings(), { ...R6F_ALL_FIELDS_VARIANT_B, colorScheme: 'mono' });
  assert.equal(ctrl2.element.querySelector('[data-setting="session"]').value, 'custom');
  assert.equal(ctrl2.element.querySelector('[data-setting="rowSizeMode"]').value, 'rows');
  assert.equal(ctrl2.element.querySelector('[data-setting="displayMode"]').value, 'letters');
  assert.equal(ctrl2.element.querySelector('[data-setting="colorScheme"]').value, 'mono');
  ctrl2.destroy();
});

test('createTpoSettingsController (noop/headless): persists all R6F fields across reload', () => {
  const storage = createFakeStorage();

  const noop1 = createTpoSettingsController({ storage });
  noop1.setSettings(R6F_ALL_FIELDS_VARIANT_A);
  noop1.destroy();

  const noop2 = createTpoSettingsController({ storage });
  assertAllR6fFieldsMatch(noop2.getSettings(), R6F_ALL_FIELDS_VARIANT_A);
  noop2.destroy();
});

test('loadTpoSettings: sanitizes invalid R6F fields on reload while preserving valid ones', () => {
  const storage = createFakeStorage({
    [TPO_SETTINGS_KEY]: JSON.stringify({
      session: 'invalid-session',
      sessionMode: 'exchange',
      customStartTime: '25:99',
      customEndTime: '14:45',
      rthOnly: 'yes',
      exchangeTimezone: '   ',
      rowSizeMode: 'ticks',
      rowTicks: -5,
      rowCount: 50,
      valueAreaPct: 150,
      ibPeriods: 99,
      showIbExtension: true,
      displayMode: 'invalid-mode',
      splitProfile: true,
      profilePosition: 'center',
      blockWidth: 999,
      colorScheme: 'neon',
      tableRows: ['poc', 'nonexistent_key', 'poc', 'volume'],
    }),
  });

  const loaded = loadTpoSettings(storage);
  assert.equal(loaded.session, DEFAULT_TPO_SETTINGS.session);
  assert.equal(loaded.sessionMode, 'exchange');
  assert.equal(loaded.customStartTime, DEFAULT_TPO_SETTINGS.customStartTime);
  assert.equal(loaded.customEndTime, '14:45');
  assert.equal(loaded.rthOnly, DEFAULT_TPO_SETTINGS.rthOnly);
  assert.equal(loaded.exchangeTimezone, DEFAULT_TPO_SETTINGS.exchangeTimezone);
  assert.equal(loaded.rowSizeMode, 'ticks');
  assert.equal(loaded.rowTicks, DEFAULT_TPO_SETTINGS.rowTicks);
  assert.equal(loaded.rowCount, 50);
  assert.equal(loaded.valueAreaPct, DEFAULT_TPO_SETTINGS.valueAreaPct);
  assert.equal(loaded.ibPeriods, DEFAULT_TPO_SETTINGS.ibPeriods);
  assert.equal(loaded.showIbExtension, true);
  assert.equal(loaded.displayMode, DEFAULT_TPO_SETTINGS.displayMode);
  assert.equal(loaded.splitProfile, true);
  assert.equal(loaded.profilePosition, DEFAULT_TPO_SETTINGS.profilePosition);
  assert.equal(loaded.blockWidth, DEFAULT_TPO_SETTINGS.blockWidth);
  assert.equal(loaded.colorScheme, DEFAULT_TPO_SETTINGS.colorScheme);
  assert.deepEqual(loaded.tableRows, ['poc', 'volume']);
});
