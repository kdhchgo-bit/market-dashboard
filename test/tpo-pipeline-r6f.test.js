import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TPO_TABLE_ROWS,
  createTpoSettingsController,
  saveTpoSettings,
  loadTpoSettings,
} from '../src/tpo-settings.js';
import {
  createTpoController,
  TpoPrimitive,
} from '../src/tpo.js';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { drawTpoProfiles } from '../src/tpo-renderer.js';
import {
  ALL_TPO_TABLE_ROWS,
  createTpoSummaryTableDom,
} from '../src/tpo-table.js';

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

    toggle(token, force) {
      if (force === undefined) {
        if (this._set.has(token)) {
          this._set.delete(token);
          this._syncToAttr();
          return false;
        }
        this._set.add(token);
        this._syncToAttr();
        return true;
      }
      if (force) this._set.add(token);
      else this._set.delete(token);
      this._syncToAttr();
      return Boolean(force);
    }

    contains(token) {
      return this._set.has(token);
    }
  }

  class FakeStyle {
    constructor() {
      this._props = new Map();
    }

    setProperty(name, value) {
      this._props.set(name, String(value));
    }

    getPropertyValue(name) {
      return this._props.get(name) ?? '';
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = new FakeStyle();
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
      return this._className;
    }

    set className(val) {
      this._className = String(val || '');
      this.attributes.set('class', this._className);
      this.classList._syncFromString(this._className);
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
      if (name === 'class') this.className = str;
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

    replaceChildren(...nodes) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children = [];
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    insertBefore(newNode, referenceNode) {
      if (!referenceNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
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
      if (selector.startsWith('.')) {
        return this.classList.contains(selector.slice(1));
      }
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
      return this.tagName === selector.toUpperCase();
    }

    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (child._matchesSimpleSelector(selector)) {
            results.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return results;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    head: null,
    body: null,
    createElement(tagName) {
      return new FakeElement(tagName, doc);
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`) ?? doc.head.querySelector(`#${id}`);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

function createMockCanvas2D(width = 1280, height = 720) {
  const stateStack = [];
  const state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '11px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    lineDash: [],
  };

  let currentPath = [];
  const fillRects = [];
  const fillTexts = [];
  const strokes = [];

  const ctx = {
    canvas: { width, height },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get globalAlpha() { return state.globalAlpha; },
    set globalAlpha(v) { state.globalAlpha = v; },
    get font() { return state.font; },
    set font(v) { state.font = v; },
    get textAlign() { return state.textAlign; },
    set textAlign(v) { state.textAlign = v; },
    get textBaseline() { return state.textBaseline; },
    set textBaseline(v) { state.textBaseline = v; },

    save() {
      stateStack.push({ ...state, lineDash: [...state.lineDash] });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) Object.assign(state, prev);
    },
    scale() {},
    setLineDash(dash) {
      state.lineDash = [...dash];
    },
    beginPath() {
      currentPath = [];
    },
    moveTo(x, y) {
      currentPath.push({ op: 'moveTo', x, y });
    },
    lineTo(x, y) {
      currentPath.push({ op: 'lineTo', x, y });
    },
    rect(x, y, w, h) {
      currentPath.push({ op: 'rect', x, y, w, h });
    },
    closePath() {
      currentPath.push({ op: 'closePath' });
    },
    clip() {},
    measureText(text) {
      return { width: String(text).length * 6 };
    },
    fillRect(x, y, w, h) {
      fillRects.push({
        x,
        y,
        w,
        h,
        fillStyle: state.fillStyle,
        globalAlpha: state.globalAlpha,
      });
    },
    fillText(text, x, y) {
      fillTexts.push({
        text: String(text),
        x,
        y,
        fillStyle: state.fillStyle,
        textAlign: state.textAlign,
      });
    },
    stroke() {
      strokes.push({
        path: [...currentPath],
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
      });
    },
    fill() {},
  };

  return { ctx, fillRects, fillTexts, strokes };
}

function buildNewYorkMultiMonthBars() {
  // 2026-10-28 (EDT, UTC-4): 09:30-11:00 ET = 13:30-15:00 UTC (6 x 15m bars)
  // 2026-11-02 (EST, UTC-5): 09:30-11:00 ET = 14:30-16:00 UTC (6 x 15m bars)
  const bars = [];
  const octStart = Date.UTC(2026, 9, 28, 13, 30, 0) / 1000;
  const octPrices = [
    { open: 10000, high: 10120, low: 9980, close: 10100, volume: 120 },
    { open: 10100, high: 10180, low: 10040, close: 10150, volume: 150 },
    { open: 10150, high: 10240, low: 10090, close: 10200, volume: 180 },
    { open: 10200, high: 10260, low: 10110, close: 10140, volume: 210 },
    { open: 10140, high: 10190, low: 10060, close: 10110, volume: 160 },
    { open: 10110, high: 10150, low: 10020, close: 10080, volume: 140 },
  ];
  for (let i = 0; i < octPrices.length; i++) {
    bars.push({ time: octStart + i * 900, ...octPrices[i] });
  }

  const novStart = Date.UTC(2026, 10, 2, 14, 30, 0) / 1000;
  const novPrices = [
    { open: 10300, high: 10420, low: 10280, close: 10390, volume: 220 },
    { open: 10390, high: 10480, low: 10350, close: 10440, volume: 260 },
    { open: 10440, high: 10540, low: 10400, close: 10500, volume: 300 },
    { open: 10500, high: 10560, low: 10430, close: 10460, volume: 240 },
    { open: 10460, high: 10500, low: 10380, close: 10410, volume: 190 },
    { open: 10410, high: 10450, low: 10330, close: 10370, volume: 170 },
  ];
  for (let i = 0; i < novPrices.length; i++) {
    bars.push({ time: novStart + i * 900, ...novPrices[i] });
  }

  return bars;
}

function setControlValue(root, selector, value, eventType = 'change') {
  const el = root.querySelector(selector);
  assert.ok(el, `Expected control matching ${selector}`);
  el.value = String(value);
  el.dispatchEvent({ type: eventType, target: el });
  return el;
}

function setCheckboxState(root, selector, checked) {
  const el = root.querySelector(selector);
  assert.ok(el, `Expected checkbox matching ${selector}`);
  el.checked = Boolean(checked);
  el.dispatchEvent({ type: 'change', target: el });
  return el;
}

test('R6F E2E pipeline: settings controller -> storage round-trip -> tpo controller -> TpoPrimitive.draw -> summary table DOM (1m, ticks, letters, volume)', () => {
  const doc = createFakeDom();
  const prevDocument = globalThis.document;
  globalThis.document = doc;

  try {
    const storage = createFakeStorage();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);

    const observedChanges = [];
    const settingsController = createTpoSettingsController({
      anchorEl: anchor,
      storage,
      onChange(next) {
        observedChanges.push(next);
      },
    });

    const root = settingsController.element;
    setControlValue(root, 'select[data-setting="session"]', '1m');
    setControlValue(root, 'select[data-setting="sessionMode"]', 'exchange');
    setControlValue(root, 'select[data-setting="exchangeTimezone"]', 'America/New_York');
    setControlValue(root, 'select[data-setting="blockMinutes"]', '15');
    setControlValue(root, 'select[data-setting="rowSizeMode"]', 'ticks');
    setControlValue(root, 'input[data-setting="rowTicks"]', '5');
    setControlValue(root, 'input[data-setting="valueAreaPct"]', '80');
    setControlValue(root, 'input[data-setting="ibPeriods"]', '3');
    setControlValue(root, 'select[data-setting="displayMode"]', 'letters');
    setCheckboxState(root, 'input[data-setting="splitProfile"]', true);
    setCheckboxState(root, 'input[data-table-row="volume"]', true);

    assert.ok(observedChanges.length >= 11);
    const current = settingsController.getSettings();
    assert.equal(current.session, '1m');
    assert.equal(current.sessionMode, 'exchange');
    assert.equal(current.exchangeTimezone, 'America/New_York');
    assert.equal(current.blockMinutes, 15);
    assert.equal(current.rowSizeMode, 'ticks');
    assert.equal(current.rowTicks, 5);
    assert.equal(current.valueAreaPct, 80);
    assert.equal(current.ibPeriods, 3);
    assert.equal(current.displayMode, 'letters');
    assert.equal(current.splitProfile, true);
    assert.ok(current.tableRows.includes('volume'));
    assert.equal(current.tableRows.length, DEFAULT_TPO_TABLE_ROWS.length + 1);

    // Explicit save/load round-trip verification
    saveTpoSettings(current, storage);
    const loaded = loadTpoSettings(storage);
    assert.deepEqual(loaded, current);

    // Feed loaded settings into createTpoController
    const bars = buildNewYorkMultiMonthBars();
    const tpoController = createTpoController({
      ...loaded,
      tickSize: 10,
    });
    const result = tpoController.compute(bars, { tickSize: 10 });

    assert.equal(result.sessions.length, 2);
    assert.equal(result.sessionInterval, '1m');
    assert.equal(result.sessionMode, 'exchange');
    assert.equal(result.options.exchangeTimezone, 'America/New_York');
    assert.equal(result.priceStep, 50); // rowTicks(5) * tickSize(10)
    assert.equal(result.sessions[0].volume, 960);
    assert.equal(result.sessions[1].volume, 1380);

    // Also verify direct computeTpoSessions + drawTpoProfiles compatibility
    const directCalc = computeTpoSessions(bars, {
      sessionInterval: loaded.session,
      sessionMode: loaded.sessionMode,
      exchangeTimezone: loaded.exchangeTimezone,
      blockInterval: '15m',
      rowSizeMode: loaded.rowSizeMode,
      rowTicks: loaded.rowTicks,
      tickSize: 10,
      valueAreaPct: loaded.valueAreaPct,
      ibPeriods: loaded.ibPeriods,
    });
    assert.equal(directCalc.sessions.length, 2);

    // Verify TpoPrimitive.draw() on mock 2D canvas
    const primitive = tpoController.getPrimitive();
    assert.ok(primitive instanceof TpoPrimitive);

    const tMin = result.sessions[0].startTime;
    const tMax = result.sessions[result.sessions.length - 1].endTime;
    const timeToX = (t) => 80 + ((t - tMin) / Math.max(1, tMax - tMin)) * 960;
    const priceToY = (p) => 500 - ((p - 9900) / 700) * 440;

    const { ctx, fillRects, fillTexts, strokes } = createMockCanvas2D(1280, 720);
    primitive.draw(ctx, {
      plotWidth: 1280,
      plotHeight: 720,
      timeToX,
      priceToY,
    });

    assert.ok(fillRects.length > 0, 'Expected fillRect calls from TpoPrimitive.draw');
    assert.ok(strokes.length > 0, 'Expected stroke calls from TpoPrimitive.draw');
    assert.ok(
      fillTexts.some((t) => /^[A-Za-z]$/.test(t.text) && t.y < 520),
      'Expected TPO letter glyphs when displayMode is letters',
    );
    assert.ok(
      fillTexts.some((t) => t.text === '거래량'),
      'Expected summary table canvas to render 거래량 label',
    );

    // Verify drawTpoProfiles direct call as well
    const directCanvas = createMockCanvas2D(1280, 500);
    const renderStats = drawTpoProfiles(directCanvas.ctx, {
      sessions: result.sessions,
      rowSize: result.priceStep,
      priceToY,
      timeToX,
      plotWidth: 1280,
      plotHeight: 500,
      options: {
        displayMode: loaded.displayMode,
        splitProfile: loaded.splitProfile,
      },
    });
    assert.equal(renderStats.drawnSessions, 2);
    assert.ok(renderStats.drawnBlocks > 0);

    // Verify createTpoSummaryTableDom row count & 거래량 row rendering
    const tableContainer = doc.createElement('div');
    doc.body.appendChild(tableContainer);
    const tableDom = createTpoSummaryTableDom(tableContainer, {
      tableRows: loaded.tableRows,
      sessionMode: loaded.sessionMode,
      timezone: loaded.exchangeTimezone,
      timeframe: loaded.session,
      minColWidth: 20,
    });

    tableDom.update({
      sessions: result.sessions,
      result,
      tickSize: 10,
      timeToCoordinate: timeToX,
    });

    const labelCells = tableDom.element.querySelectorAll('.tpo-table__label-cell');
    assert.equal(ALL_TPO_TABLE_ROWS.length, 13);
    assert.equal(labelCells.length, loaded.tableRows.length);
    assert.equal(labelCells.length, 8);
    assert.equal(labelCells[labelCells.length - 1].textContent, '거래량');

    const cols = tableDom.element.querySelectorAll('.tpo-table__col');
    assert.equal(cols.length, 2);
    for (const col of cols) {
      const cells = col.querySelectorAll('.tpo-table__cell');
      assert.equal(cells.length, 8);
      const volText = cells[cells.length - 1].textContent;
      assert.notEqual(volText, '—');
      assert.ok(volText.length > 0);
    }

    tableDom.destroy();
    settingsController.destroy();
  } finally {
    globalThis.document = prevDocument;
  }
});

test('R6F E2E pipeline: custom session, rowSizeMode=rows, setOptions() & VA/IB sensitivity', () => {
  const doc = createFakeDom();
  const prevDocument = globalThis.document;
  globalThis.document = doc;

  try {
    const storage = createFakeStorage();
    const anchor = doc.createElement('button');
    doc.body.appendChild(anchor);

    const settingsController = createTpoSettingsController({
      anchorEl: anchor,
      storage,
    });
    const root = settingsController.element;

    setControlValue(root, 'select[data-setting="session"]', 'custom');
    setControlValue(root, 'input[data-setting="customStartTime"]', '09:30');
    setControlValue(root, 'input[data-setting="customEndTime"]', '11:30');
    setControlValue(root, 'select[data-setting="sessionMode"]', 'exchange');
    setControlValue(root, 'select[data-setting="exchangeTimezone"]', 'America/New_York');
    setControlValue(root, 'select[data-setting="blockMinutes"]', '15');
    setControlValue(root, 'select[data-setting="rowSizeMode"]', 'rows');
    setControlValue(root, 'input[data-setting="rowCount"]', '12');
    setControlValue(root, 'input[data-setting="valueAreaPct"]', '80');
    setControlValue(root, 'input[data-setting="ibPeriods"]', '3');
    setControlValue(root, 'select[data-setting="displayMode"]', 'letters');
    setCheckboxState(root, 'input[data-setting="splitProfile"]', true);
    setCheckboxState(root, 'input[data-table-row="volume"]', true);

    const loaded = loadTpoSettings(storage);
    assert.equal(loaded.session, 'custom');
    assert.equal(loaded.rowSizeMode, 'rows');
    assert.equal(loaded.rowCount, 12);

    const bars = buildNewYorkMultiMonthBars();
    const tpoController = createTpoController({ tickSize: 10 });
    tpoController.setOptions(loaded);
    const customResult = tpoController.compute(bars, { tickSize: 10 });

    assert.equal(customResult.sessionInterval, 'custom');
    assert.equal(customResult.sessions.length, 2);
    assert.ok(customResult.priceStep > 0);
    assert.ok(customResult.sessions[0].ibHigh >= customResult.sessions[0].ibLow);

    // Compare against narrower VA (50%) and smaller IB (1 period) via setOptions()
    tpoController.setOptions({ valueAreaPct: 50, ibPeriods: 1 });
    const narrowResult = tpoController.compute(bars, { tickSize: 10 });

    const wideVaSpan = customResult.sessions[0].vah - customResult.sessions[0].val;
    const narrowVaSpan = narrowResult.sessions[0].vah - narrowResult.sessions[0].val;
    assert.ok(
      wideVaSpan >= narrowVaSpan,
      `Expected 80% VA (${wideVaSpan}) >= 50% VA (${narrowVaSpan})`,
    );

    const wideIbSpan = customResult.sessions[0].ibHigh - customResult.sessions[0].ibLow;
    const narrowIbSpan = narrowResult.sessions[0].ibHigh - narrowResult.sessions[0].ibLow;
    assert.ok(
      wideIbSpan > narrowIbSpan,
      `Expected 3-period IB (${wideIbSpan}) > 1-period IB (${narrowIbSpan})`,
    );

    // Draw custom session result via TpoPrimitive.draw()
    const tMin = customResult.sessions[0].startTime;
    const tMax = customResult.sessions[customResult.sessions.length - 1].endTime;
    const timeToX = (t) => 80 + ((t - tMin) / Math.max(1, tMax - tMin)) * 960;
    const priceToY = (p) => 500 - ((p - 9900) / 700) * 440;

    const { ctx, fillRects, fillTexts } = createMockCanvas2D(1280, 720);
    tpoController.getPrimitive().draw(ctx, {
      plotWidth: 1280,
      plotHeight: 720,
      timeToX,
      priceToY,
    });
    assert.ok(fillRects.length > 0);
    assert.ok(fillTexts.some((t) => t.text === '거래량'));

    settingsController.destroy();
  } finally {
    globalThis.document = prevDocument;
  }
});
