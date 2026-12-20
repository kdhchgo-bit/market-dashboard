import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FOOTPRINT_SETTINGS_KEY,
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_DISPLAY_MODES,
  FOOTPRINT_CELL_STYLES,
  FOOTPRINT_AGG_PERIOD_OPTIONS,
  FOOTPRINT_SUMMARY_ROW_OPTIONS,
  normalizeFootprintSettings,
  loadFootprintSettings,
  saveFootprintSettings,
  toFootprintPrimitiveOptions,
  createFootprintSettingsController,
} from '../src/footprint-settings.js';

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
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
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
      const handlers = this.listeners.get(evt.type);
      if (handlers) {
        for (const fn of [...handlers]) {
          fn(evt);
        }
      }
      return true;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) {
            results.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el, selector) {
    const attrMatch = selector.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      if (val !== undefined && el.getAttribute(attr) !== val) return false;
      return true;
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return el.className.split(/\s+/).includes(cls);
    }
    return el.tagName === selector.toUpperCase();
  }

  const doc = {
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

test('constants match expected defaults and key', () => {
  assert.equal(FOOTPRINT_SETTINGS_KEY, 'market-desk-footprint-settings-v1');
  assert.deepEqual(DEFAULT_FOOTPRINT_SETTINGS, {
    rowSizeMode: 'auto',
    rowTicks: 1,
    displayMode: 'bidask',
    cellStyle: 'profile',
    imbalanceRatio: 3,
    stackedImbalances: 3,
    imbalanceBuyColor: '#22b8a3',
    imbalanceSellColor: '#e66c81',
    showPoc: true,
    pocStyle: 'outline',
    pocColor: '#f7cd8a',
    showValueArea: true,
    valueAreaPercent: 0.7,
    valueAreaColor: '#5682b6',
    aggPeriodSec: 0,
    minTradeSize: 0,
    summaryRows: ['volume', 'askVolume', 'bidVolume', 'delta', 'deltaPct', 'cvd'],
    showDeltaLabels: true,
    cvdReset: 'none',
  });
  assert.equal(Object.isFrozen(DEFAULT_FOOTPRINT_SETTINGS), true);
  assert.equal(Object.isFrozen(DEFAULT_FOOTPRINT_SETTINGS.summaryRows), true);
});

test('normalizeFootprintSettings validates, clamps, and clones fields', () => {
  const defaults = normalizeFootprintSettings(null);
  assert.deepEqual(defaults, DEFAULT_FOOTPRINT_SETTINGS);
  assert.notEqual(defaults.summaryRows, DEFAULT_FOOTPRINT_SETTINGS.summaryRows);

  const normalized = normalizeFootprintSettings({
    rowSizeMode: 'MANUAL',
    rowTicks: 4.6,
    displayMode: 'deltaShadedVolume',
    cellStyle: 'HEATMAP',
    imbalanceRatio: 25,
    stackedImbalances: -2,
    imbalanceBuyColor: ' #00ff00 ',
    imbalanceSellColor: '',
    showPoc: false,
    pocStyle: 'marker',
    pocColor: '#ffffff',
    showValueArea: false,
    valueAreaPercent: 68,
    valueAreaColor: '#112233',
    aggPeriodSec: 300,
    minTradeSize: -5,
    summaryRows: ['delta', 'volume', 'delta', 'invalidRow', 'cvd'],
    showDeltaLabels: false,
    cvdReset: 'session',
  });

  assert.equal(normalized.rowSizeMode, 'manual');
  assert.equal(normalized.rowTicks, 5);
  assert.equal(normalized.displayMode, 'deltaShadedVolume');
  assert.equal(normalized.cellStyle, 'heatmap');
  assert.equal(normalized.imbalanceRatio, 20);
  assert.equal(normalized.stackedImbalances, 0);
  assert.equal(normalized.imbalanceBuyColor, '#00ff00');
  assert.equal(normalized.imbalanceSellColor, DEFAULT_FOOTPRINT_SETTINGS.imbalanceSellColor);
  assert.equal(normalized.showPoc, false);
  assert.equal(normalized.pocStyle, 'marker');
  assert.equal(normalized.pocColor, '#ffffff');
  assert.equal(normalized.showValueArea, false);
  assert.equal(normalized.valueAreaPercent, 0.68);
  assert.equal(normalized.valueAreaColor, '#112233');
  assert.equal(normalized.aggPeriodSec, 300);
  assert.equal(normalized.minTradeSize, 0);
  assert.deepEqual(normalized.summaryRows, ['delta', 'volume', 'cvd']);
  assert.equal(normalized.showDeltaLabels, false);
  assert.equal(normalized.cvdReset, 'session');

  // Empty summaryRows array is valid and disables table
  const emptyRows = normalizeFootprintSettings({ summaryRows: [] });
  assert.deepEqual(emptyRows.summaryRows, []);

  // Value area percentage edge cases
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 10 }).valueAreaPercent, 0.1);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 99 }).valueAreaPercent, 0.99);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 0.02 }).valueAreaPercent, 0.1);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 1.5 }).valueAreaPercent, 0.1);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 150 }).valueAreaPercent, 0.99);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: 0 }).valueAreaPercent, 0.7);
  assert.equal(normalizeFootprintSettings({ valueAreaPercent: Number.NaN }).valueAreaPercent, 0.7);

  // Base parameter preserved for omitted fields
  const withBase = normalizeFootprintSettings(
    { displayMode: 'deltaPct' },
    { ...DEFAULT_FOOTPRINT_SETTINGS, rowSizeMode: 'manual', rowTicks: 3 },
  );
  assert.equal(withBase.displayMode, 'deltaPct');
  assert.equal(withBase.rowSizeMode, 'manual');
  assert.equal(withBase.rowTicks, 3);

  // All display modes & cell styles supported
  for (const mode of FOOTPRINT_DISPLAY_MODES) {
    assert.equal(normalizeFootprintSettings({ displayMode: mode }).displayMode, mode);
  }
  for (const style of FOOTPRINT_CELL_STYLES) {
    assert.equal(normalizeFootprintSettings({ cellStyle: style }).cellStyle, style);
  }
});

test('loadFootprintSettings and saveFootprintSettings persist and recover safely', () => {
  const storage = createFakeStorage();
  assert.deepEqual(loadFootprintSettings(storage), DEFAULT_FOOTPRINT_SETTINGS);

  const saved = saveFootprintSettings({
    displayMode: 'imbalance',
    imbalanceRatio: 4.5,
    valueAreaPercent: 75,
    summaryRows: ['volume', 'delta'],
  }, storage);

  assert.equal(saved.displayMode, 'imbalance');
  assert.equal(saved.imbalanceRatio, 4.5);
  assert.equal(saved.valueAreaPercent, 0.75);
  assert.deepEqual(saved.summaryRows, ['volume', 'delta']);

  const loaded = loadFootprintSettings(storage);
  assert.deepEqual(loaded, saved);

  // Corrupt JSON falls back to defaults
  storage.setItem(FOOTPRINT_SETTINGS_KEY, '{bad-json');
  assert.deepEqual(loadFootprintSettings(storage), DEFAULT_FOOTPRINT_SETTINGS);

  // Null / throwing storage is handled gracefully
  assert.deepEqual(loadFootprintSettings(null), DEFAULT_FOOTPRINT_SETTINGS);
  const throwingStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('quota'); },
  };
  assert.deepEqual(loadFootprintSettings(throwingStorage), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(saveFootprintSettings({ rowTicks: 2 }, throwingStorage).rowTicks, 2);
});

test('toFootprintPrimitiveOptions maps settings for openalgo-charts/profile Footprint', async () => {
  const opts = toFootprintPrimitiveOptions({
    displayMode: 'delta',
    cellStyle: 'ladder',
    imbalanceRatio: 4,
    stackedImbalances: 5,
    imbalanceBuyColor: '#11aa99',
    imbalanceSellColor: '#ee3344',
    showPoc: false,
    pocStyle: 'marker',
    pocColor: '#abcdef',
    showValueArea: true,
    valueAreaPercent: 72,
    valueAreaColor: '#334455',
    summaryRows: ['volume', 'delta', 'cvd'],
    showDeltaLabels: false,
    cvdReset: 'session',
    rowSizeMode: 'manual',
    rowTicks: 5,
    aggPeriodSec: 300,
    minTradeSize: 10,
  });

  assert.deepEqual(opts, {
    displayMode: 'delta',
    cellStyle: 'ladder',
    imbalanceRatio: 4,
    stackedImbalances: 5,
    imbalanceBuyColor: '#11aa99',
    imbalanceSellColor: '#ee3344',
    showPoc: false,
    pocStyle: 'marker',
    pocColor: '#abcdef',
    showValueArea: true,
    valueAreaPercent: 0.72,
    valueAreaColor: '#334455',
    tableRows: ['volume', 'delta', 'cvd'],
    showDeltaLabels: false,
    cvdReset: 'session',
  });
  assert.equal('rowSizeMode' in opts, false);
  assert.equal('rowTicks' in opts, false);
  assert.equal('aggPeriodSec' in opts, false);
  assert.equal('minTradeSize' in opts, false);

  // Verify compatibility with actual openalgo-charts/profile Footprint.setOptions
  const { Footprint } = await import('openalgo-charts/profile');
  const fp = new Footprint();
  fp.setOptions(opts);
  const applied = fp.options();
  assert.equal(applied.displayMode, 'delta');
  assert.equal(applied.cellStyle, 'ladder');
  assert.equal(applied.imbalanceRatio, 4);
  assert.equal(applied.stackedImbalances, 5);
  assert.equal(applied.pocStyle, 'marker');
  assert.equal(applied.valueAreaPercent, 0.72);
  assert.deepEqual(applied.tableRows, ['volume', 'delta', 'cvd']);
  assert.equal(applied.cvdReset, 'session');
});

test('createFootprintSettingsController injects style once, renders sections, and handles interactions', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const changes = [];
  let closeCount = 0;

  const ctrl = createFootprintSettingsController({
    container,
    initialSettings: { displayMode: 'bidask', rowSizeMode: 'auto' },
    onChange: (next) => changes.push(next),
    onClose: () => { closeCount += 1; },
  });

  // Style injected once
  const styles = doc.querySelectorAll('style[data-footprint-settings-style]');
  assert.equal(styles.length, 1);

  // Second controller reuses existing style
  const container2 = doc.createElement('div');
  doc.body.appendChild(container2);
  const ctrl2 = createFootprintSettingsController({ container: container2 });
  assert.equal(doc.querySelectorAll('style[data-footprint-settings-style]').length, 1);
  ctrl2.destroy();

  // Grouped sections exist
  assert.ok(ctrl.element.querySelector('section[data-section="inputs"]'));
  assert.ok(ctrl.element.querySelector('section[data-section="style"]'));
  assert.ok(ctrl.element.querySelector('section[data-section="summary-rows"]'));

  // Initially closed; open() & close() toggle visibility
  assert.equal(ctrl.isOpen(), false);
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  assert.equal(ctrl.element.hidden, false);

  // Row ticks disabled in auto mode, enabled in manual mode
  const rowSizeSelect = ctrl.element.querySelector('select[name="rowSizeMode"]');
  const rowTicksInput = ctrl.element.querySelector('input[name="rowTicks"]');
  assert.equal(rowTicksInput.disabled, true);

  rowSizeSelect.value = 'manual';
  rowSizeSelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().rowSizeMode, 'manual');
  assert.equal(rowTicksInput.disabled, false);
  assert.equal(changes.length, 1);

  // Update displayMode & valueAreaPercent via DOM
  const displaySelect = ctrl.element.querySelector('select[name="displayMode"]');
  displaySelect.value = 'deltaPct';
  displaySelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().displayMode, 'deltaPct');

  const vaInput = ctrl.element.querySelector('input[name="valueAreaPercent"]');
  vaInput.value = '80';
  vaInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().valueAreaPercent, 0.8);

  // Toggle summary row checkbox
  const cvdCheckbox = ctrl.element.querySelector('input[data-summary-row="cvd"]');
  cvdCheckbox.checked = false;
  cvdCheckbox.dispatchEvent('change');
  assert.equal(ctrl.getSettings().summaryRows.includes('cvd'), false);

  // setSettings updates state and DOM without emitting by default
  const prevChanges = changes.length;
  ctrl.setSettings({ cellStyle: 'heatmap', aggPeriodSec: 900 });
  assert.equal(ctrl.getSettings().cellStyle, 'heatmap');
  assert.equal(ctrl.getSettings().aggPeriodSec, 900);
  assert.equal(ctrl.element.querySelector('select[name="cellStyle"]').value, 'heatmap');
  assert.equal(changes.length, prevChanges);

  // Close via button triggers onClose
  const closeBtn = ctrl.element.querySelector('button[data-action="close"]');
  closeBtn.dispatchEvent('click');
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closeCount, 1);

  // Destroy detaches element and stops listeners
  ctrl.destroy();
  assert.equal(ctrl.element.parentNode, null);
  displaySelect.value = 'volume';
  displaySelect.dispatchEvent('change');
  assert.equal(changes.length, prevChanges);
});

test('createFootprintSettingsController works safely without DOM', () => {
  let closed = false;
  const ctrl = createFootprintSettingsController({
    initialSettings: { rowTicks: 2 },
    onClose: () => { closed = true; },
  });
  assert.equal(ctrl.element, null);
  assert.equal(ctrl.getSettings().rowTicks, 2);
  ctrl.open();
  assert.equal(ctrl.isOpen(), true);
  ctrl.close();
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closed, true);
  ctrl.destroy();
});

test('createFootprintSettingsController renders all TradingView-style sections and controls', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const ctrl = createFootprintSettingsController({ container });
  const root = ctrl.element;

  assert.equal(root.getAttribute('role'), 'dialog');
  assert.equal(root.getAttribute('aria-label'), 'Footprint Settings');
  assert.equal(root.getAttribute('aria-hidden'), 'true');
  assert.equal(root.hidden, true);
  assert.equal(root.querySelector('.fp-settings-title')?.textContent, 'Footprint Settings');
  assert.ok(root.querySelector('button[data-action="reset"]'));
  assert.ok(root.querySelector('button[data-action="close"]'));

  const sections = root.querySelectorAll('section');
  assert.equal(sections.length, 3);
  assert.deepEqual(
    sections.map((s) => s.getAttribute('data-section')),
    ['inputs', 'style', 'summary-rows'],
  );
  assert.deepEqual(
    sections.map((s) => s.querySelector('.fp-settings-section-title')?.textContent),
    ['Inputs', 'Style', 'Summary Rows'],
  );

  // Inputs section controls
  const inputsSection = sections[0];
  assert.ok(inputsSection.querySelector('select[name="rowSizeMode"]'));
  assert.ok(inputsSection.querySelector('input[name="rowTicks"]'));
  const aggSelect = inputsSection.querySelector('select[name="aggPeriodSec"]');
  assert.ok(aggSelect);
  assert.equal(aggSelect.querySelectorAll('option').length, FOOTPRINT_AGG_PERIOD_OPTIONS.length);
  assert.ok(inputsSection.querySelector('input[name="minTradeSize"]'));
  assert.ok(inputsSection.querySelector('select[name="cvdReset"]'));

  // Style section controls
  const styleSection = sections[1];
  const displaySelect = styleSection.querySelector('select[name="displayMode"]');
  assert.ok(displaySelect);
  assert.equal(displaySelect.querySelectorAll('option').length, FOOTPRINT_DISPLAY_MODES.length);
  const cellStyleSelect = styleSection.querySelector('select[name="cellStyle"]');
  assert.ok(cellStyleSelect);
  assert.equal(cellStyleSelect.querySelectorAll('option').length, FOOTPRINT_CELL_STYLES.length);
  assert.ok(styleSection.querySelector('input[name="imbalanceRatio"]'));
  assert.ok(styleSection.querySelector('input[name="stackedImbalances"]'));
  assert.ok(styleSection.querySelector('input[name="imbalanceBuyColor"]'));
  assert.ok(styleSection.querySelector('input[name="imbalanceSellColor"]'));
  assert.ok(styleSection.querySelector('input[name="showPoc"]'));
  assert.ok(styleSection.querySelector('select[name="pocStyle"]'));
  assert.ok(styleSection.querySelector('input[name="pocColor"]'));
  assert.ok(styleSection.querySelector('input[name="showValueArea"]'));
  assert.ok(styleSection.querySelector('input[name="valueAreaPercent"]'));
  assert.ok(styleSection.querySelector('input[name="valueAreaColor"]'));
  assert.ok(styleSection.querySelector('input[name="showDeltaLabels"]'));

  // Summary Rows section checkboxes
  const summarySection = sections[2];
  const summaryInputs = summarySection.querySelectorAll('input[type="checkbox"]');
  assert.equal(summaryInputs.length, FOOTPRINT_SUMMARY_ROW_OPTIONS.length);
  const defaultChecked = new Set(DEFAULT_FOOTPRINT_SETTINGS.summaryRows);
  for (const opt of FOOTPRINT_SUMMARY_ROW_OPTIONS) {
    const cb = summarySection.querySelector(`input[data-summary-row="${opt.value}"]`);
    assert.ok(cb, `missing summary row checkbox for ${opt.value}`);
    assert.equal(cb.checked, defaultChecked.has(opt.value));
  }

  // open() / close() aria-hidden sync
  ctrl.open();
  assert.equal(root.hidden, false);
  assert.equal(root.getAttribute('aria-hidden'), 'false');
  ctrl.close();
  assert.equal(root.hidden, true);
  assert.equal(root.getAttribute('aria-hidden'), 'true');

  ctrl.destroy();
});

test('DOM interactions update all settings, emit onChange, round-trip storage, and map to Footprint options', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const changes = [];

  const ctrl = createFootprintSettingsController({
    container,
    storage,
    onChange: (next) => changes.push(next),
  });

  const dispatchChange = (selector, prop, val) => {
    const el = ctrl.element.querySelector(selector);
    assert.ok(el, `missing element ${selector}`);
    el[prop] = val;
    el.dispatchEvent('change');
    return el;
  };

  // Row size mode & row ticks
  const rowTicksEl = ctrl.element.querySelector('input[name="rowTicks"]');
  assert.equal(rowTicksEl.disabled, true);
  assert.equal(rowTicksEl.parentNode.parentNode.hidden, true);

  dispatchChange('select[name="rowSizeMode"]', 'value', 'manual');
  assert.equal(rowTicksEl.disabled, false);
  assert.equal(rowTicksEl.parentNode.parentNode.hidden, false);
  assert.equal(changes.at(-1).rowSizeMode, 'manual');

  dispatchChange('input[name="rowTicks"]', 'value', '4');
  assert.equal(changes.at(-1).rowTicks, 4);

  // Aggregation period, min trade size, CVD reset
  dispatchChange('select[name="aggPeriodSec"]', 'value', '300');
  assert.equal(changes.at(-1).aggPeriodSec, 300);

  dispatchChange('input[name="minTradeSize"]', 'value', '25');
  assert.equal(changes.at(-1).minTradeSize, 25);

  dispatchChange('select[name="cvdReset"]', 'value', 'session');
  assert.equal(changes.at(-1).cvdReset, 'session');

  // Display mode, cell style, imbalance ratio, stacked imbalances, value area %
  dispatchChange('select[name="displayMode"]', 'value', 'deltaShadedVolume');
  assert.equal(changes.at(-1).displayMode, 'deltaShadedVolume');

  dispatchChange('select[name="cellStyle"]', 'value', 'ladder');
  assert.equal(changes.at(-1).cellStyle, 'ladder');

  dispatchChange('input[name="imbalanceRatio"]', 'value', '4.5');
  assert.equal(changes.at(-1).imbalanceRatio, 4.5);

  dispatchChange('input[name="stackedImbalances"]', 'value', '6');
  assert.equal(changes.at(-1).stackedImbalances, 6);

  dispatchChange('input[name="valueAreaPercent"]', 'value', '75');
  assert.equal(changes.at(-1).valueAreaPercent, 0.75);

  // Toggle summaryRows checkboxes (uncheck 2, check 3)
  dispatchChange('input[data-summary-row="askVolume"]', 'checked', false);
  dispatchChange('input[data-summary-row="bidVolume"]', 'checked', false);
  dispatchChange('input[data-summary-row="minDelta"]', 'checked', true);
  dispatchChange('input[data-summary-row="maxDelta"]', 'checked', true);
  dispatchChange('input[data-summary-row="trades"]', 'checked', true);

  const expectedSummaryRows = ['volume', 'delta', 'deltaPct', 'cvd', 'minDelta', 'maxDelta', 'trades'];
  assert.deepEqual(changes.at(-1).summaryRows, expectedSummaryRows);
  assert.equal(changes.length, 15);

  // Storage round-trip via loadFootprintSettings & explicit saveFootprintSettings
  const current = ctrl.getSettings();
  assert.deepEqual(loadFootprintSettings(storage), current);

  const storage2 = createFakeStorage();
  const saved = saveFootprintSettings(current, storage2);
  const reloaded = loadFootprintSettings(storage2);
  assert.deepEqual(reloaded, current);
  assert.deepEqual(saved, current);

  // Re-mounting from storage restores DOM state
  const container2 = doc.createElement('div');
  doc.body.appendChild(container2);
  const ctrl2 = createFootprintSettingsController({ container: container2, storage: storage2 });
  assert.equal(ctrl2.element.querySelector('select[name="rowSizeMode"]').value, 'manual');
  assert.equal(ctrl2.element.querySelector('input[name="rowTicks"]').value, '4');
  assert.equal(ctrl2.element.querySelector('input[name="rowTicks"]').disabled, false);
  assert.equal(ctrl2.element.querySelector('select[name="displayMode"]').value, 'deltaShadedVolume');
  assert.equal(ctrl2.element.querySelector('select[name="cellStyle"]').value, 'ladder');
  assert.equal(ctrl2.element.querySelector('input[name="imbalanceRatio"]').value, '4.5');
  assert.equal(ctrl2.element.querySelector('input[name="stackedImbalances"]').value, '6');
  assert.equal(ctrl2.element.querySelector('input[name="valueAreaPercent"]').value, '75');
  assert.equal(ctrl2.element.querySelector('select[name="aggPeriodSec"]').value, '300');
  assert.equal(ctrl2.element.querySelector('input[name="minTradeSize"]').value, '25');
  assert.equal(ctrl2.element.querySelector('input[data-summary-row="askVolume"]').checked, false);
  assert.equal(ctrl2.element.querySelector('input[data-summary-row="trades"]').checked, true);

  // toFootprintPrimitiveOptions maps persisted settings accurately
  const primitiveOpts = toFootprintPrimitiveOptions(reloaded);
  assert.deepEqual(primitiveOpts, {
    displayMode: 'deltaShadedVolume',
    cellStyle: 'ladder',
    imbalanceRatio: 4.5,
    stackedImbalances: 6,
    imbalanceBuyColor: DEFAULT_FOOTPRINT_SETTINGS.imbalanceBuyColor,
    imbalanceSellColor: DEFAULT_FOOTPRINT_SETTINGS.imbalanceSellColor,
    showPoc: DEFAULT_FOOTPRINT_SETTINGS.showPoc,
    pocStyle: DEFAULT_FOOTPRINT_SETTINGS.pocStyle,
    pocColor: DEFAULT_FOOTPRINT_SETTINGS.pocColor,
    showValueArea: DEFAULT_FOOTPRINT_SETTINGS.showValueArea,
    valueAreaPercent: 0.75,
    valueAreaColor: DEFAULT_FOOTPRINT_SETTINGS.valueAreaColor,
    tableRows: expectedSummaryRows,
    showDeltaLabels: DEFAULT_FOOTPRINT_SETTINGS.showDeltaLabels,
    cvdReset: 'session',
  });
  assert.equal('rowSizeMode' in primitiveOpts, false);
  assert.equal('rowTicks' in primitiveOpts, false);
  assert.equal('aggPeriodSec' in primitiveOpts, false);
  assert.equal('minTradeSize' in primitiveOpts, false);

  ctrl.destroy();
  ctrl2.destroy();
});

test('Reset button and setSettings({ emit: true }) sync DOM, storage, and onChange', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const changes = [];

  const ctrl = createFootprintSettingsController({
    container,
    storage,
    initialSettings: {
      rowSizeMode: 'manual',
      rowTicks: 5,
      displayMode: 'imbalance',
      cellStyle: 'heatmap',
      summaryRows: ['delta'],
    },
    onChange: (next) => changes.push(next),
  });

  // Reset restores defaults and emits
  const resetBtn = ctrl.element.querySelector('button[data-action="reset"]');
  resetBtn.dispatchEvent('click');

  assert.deepEqual(ctrl.getSettings(), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0], DEFAULT_FOOTPRINT_SETTINGS);
  assert.deepEqual(loadFootprintSettings(storage), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(ctrl.element.querySelector('select[name="rowSizeMode"]').value, 'auto');
  assert.equal(ctrl.element.querySelector('input[name="rowTicks"]').disabled, true);
  assert.equal(ctrl.element.querySelector('select[name="displayMode"]').value, 'bidask');

  // setSettings with emit: true updates DOM, storage, and fires onChange
  ctrl.setSettings({ displayMode: 'volume', valueAreaPercent: 65 }, { emit: true });
  assert.equal(changes.length, 2);
  assert.equal(changes[1].displayMode, 'volume');
  assert.equal(changes[1].valueAreaPercent, 0.65);
  assert.equal(ctrl.element.querySelector('select[name="displayMode"]').value, 'volume');
  assert.equal(ctrl.element.querySelector('input[name="valueAreaPercent"]').value, '65');
  assert.equal(loadFootprintSettings(storage).displayMode, 'volume');
  assert.equal(loadFootprintSettings(storage).valueAreaPercent, 0.65);

  ctrl.destroy();
});
