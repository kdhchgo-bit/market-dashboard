import test from 'node:test';
import assert from 'node:assert/strict';
import { createTpoSettingsController } from '../src/tpo-settings.js';
import { computeTpoSessions } from '../src/tpo-calc.js';
import { TPO_PERIOD_COLORS, drawTpoProfiles } from '../src/tpo-renderer.js';
import { drawTpoSummaryTable } from '../src/tpo-table.js';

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
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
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

function createMockCanvas2D(width = 1200, height = 700) {
  const stateStack = [];
  const state = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    font: '10px sans-serif',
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
        text,
        x,
        y,
        fillStyle: state.fillStyle,
        font: state.font,
      });
    },
    stroke() {
      strokes.push({
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
        path: [...currentPath],
      });
    },
    fill() {},
  };

  return { ctx, fillRects, fillTexts, strokes };
}

function adaptCalcResult(calcResult) {
  return {
    ...calcResult,
    sessions: calcResult.sessions.map((s) => ({
      ...s,
      levels: s.rows.map((r) => ({
        price: r.price,
        count: r.count,
        periods: r.blocks.map((b) => b.periodIndex),
      })),
      initialBalance: Number.isFinite(s.ibHigh) && Number.isFinite(s.ibLow)
        ? { high: s.ibHigh, low: s.ibLow }
        : undefined,
    })),
  };
}

function createPipelineHarness(bars, { initialSettings, timeRange, priceRange } = {}) {
  const doc = createFakeDom();
  const anchor = doc.createElement('button');
  doc.body.appendChild(anchor);

  const history = [];
  const tMin = timeRange[0];
  const tMax = timeRange[1];
  const pMin = priceRange[0];
  const pMax = priceRange[1];

  const timeToX = (t) => 100 + ((t - tMin) / Math.max(1, tMax - tMin)) * 900;
  const priceToY = (p) => 520 - ((p - pMin) / Math.max(1, pMax - pMin)) * 460;

  function runPipeline(settings) {
    const calcResult = computeTpoSessions(bars, {
      sessionInterval: settings.session,
      sessionMode: settings.sessionMode,
      blockInterval: settings.blockMinutes,
      priceStep: settings.rowSizeMode === 'manual' ? settings.rowSize : 'auto',
    });

    const adapted = adaptCalcResult(calcResult);
    const profileCanvas = createMockCanvas2D(1200, 700);
    const renderStats = drawTpoProfiles(profileCanvas.ctx, {
      sessions: adapted.sessions,
      rowSize: adapted.priceStep,
      priceToY,
      timeToX,
      plotWidth: 1200,
      plotHeight: 700,
      options: {
        showInitialBalance: settings.showInitialBalance,
        fillValueArea: settings.fillValueArea,
        showNakedPoc: settings.showNakedPoc,
      },
    });

    let tableCanvas = null;
    let tableResult = null;
    if (settings.showSummaryTable) {
      tableCanvas = createMockCanvas2D(1200, 700);
      tableResult = drawTpoSummaryTable(tableCanvas.ctx, {
        sessions: adapted.sessions,
        timeToCoordinate: timeToX,
        sessionMode: settings.sessionMode,
        timeframe: settings.session,
        width: 1200,
        height: 700,
      });
    }

    const entry = {
      settings: { ...settings },
      calcResult,
      adapted,
      renderStats,
      profileCanvas,
      tableResult,
      tableCanvas,
    };
    history.push(entry);
    return entry;
  }

  const controller = createTpoSettingsController({
    anchorEl: anchor,
    initialSettings,
    onChange(nextSettings) {
      runPipeline(nextSettings);
    },
  });

  // Initial run with starting settings
  runPipeline(controller.getSettings());

  return {
    controller,
    history,
    latest() {
      return history[history.length - 1];
    },
    select(key, value) {
      const el = controller.element.querySelector(`[data-setting="${key}"]`);
      assert.ok(el, `Missing setting control: ${key}`);
      el.value = String(value);
      el.dispatchEvent('change');
      return this.latest();
    },
    setNumber(key, value) {
      const el = controller.element.querySelector(`[data-setting="${key}"]`);
      assert.ok(el, `Missing number input: ${key}`);
      el.value = String(value);
      el.dispatchEvent('change');
      return this.latest();
    },
    toggle(key, checked) {
      const el = controller.element.querySelector(`[data-setting="${key}"]`);
      assert.ok(el, `Missing checkbox: ${key}`);
      el.checked = Boolean(checked);
      el.dispatchEvent('change');
      return this.latest();
    },
  };
}

function makeIntradayBars(startSec, count, stepSec = 900, basePrice = 60000) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.5) * 180;
    const open = basePrice + wave;
    const close = open + (i % 2 === 0 ? 70 : -50);
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 110;
    bars.push({
      time: startSec + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 100 + i * 5,
    });
  }
  return bars;
}

test('E2E option propagation: 4h -> 1h splits session, profile draw, and summary table columns', () => {
  const start = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  // 4 hours of 15m bars = 16 bars
  const bars = makeIntradayBars(start, 16, 900, 60000);
  const harness = createPipelineHarness(bars, {
    timeRange: [start, start + 4 * 3600],
    priceRange: [59500, 60500],
  });

  const initial = harness.latest();
  assert.equal(initial.settings.session, '4h');
  assert.equal(initial.calcResult.sessionInterval, '4h');
  assert.equal(initial.calcResult.sessions.length, 1);
  assert.equal(initial.renderStats.drawnSessions, 1);
  assert.equal(initial.tableResult.visibleColumns, 1);

  const after1h = harness.select('session', '1h');
  assert.equal(after1h.settings.session, '1h');
  assert.equal(after1h.calcResult.sessionInterval, '1h');
  assert.equal(after1h.calcResult.sessions.length, 4);
  assert.equal(after1h.renderStats.drawnSessions, 4);
  assert.equal(after1h.tableResult.visibleColumns, 4);

  harness.controller.destroy();
});

test('E2E option propagation: 1d KST aligns session boundary to 15:00 UTC and formats KST day labels', () => {
  // Bars around 2026-11-26 15:00 UTC (= 2026-11-27 00:00 KST)
  const tBeforeKstMidnight = Date.UTC(2026, 10, 26, 14, 0, 0) / 1000; // 23:00 KST Nov 26
  const tAfterKstMidnight = Date.UTC(2026, 10, 26, 15, 0, 0) / 1000;  // 00:00 KST Nov 27
  const bars = [
    { time: tBeforeKstMidnight, open: 60000, high: 60300, low: 59900, close: 60200 },
    { time: tBeforeKstMidnight + 1800, open: 60200, high: 60400, low: 60000, close: 60100 },
    { time: tAfterKstMidnight, open: 60100, high: 60500, low: 60050, close: 60400 },
    { time: tAfterKstMidnight + 1800, open: 60400, high: 60600, low: 60200, close: 60300 },
  ];

  const harness = createPipelineHarness(bars, {
    timeRange: [Date.UTC(2026, 10, 25, 15, 0, 0) / 1000, Date.UTC(2026, 10, 27, 15, 0, 0) / 1000],
    priceRange: [59800, 60700],
  });

  // Switch to 1d (UTC initially): both bars fall on 2026-11-26 UTC -> 1 session
  const dailyUtc = harness.select('session', '1d');
  assert.equal(dailyUtc.settings.session, '1d');
  assert.equal(dailyUtc.settings.sessionMode, 'utc');
  assert.equal(dailyUtc.calcResult.sessions.length, 1);

  const sessionModeEl = harness.controller.element.querySelector('[data-setting="sessionMode"]');
  assert.equal(sessionModeEl.disabled, false);

  // Switch to KST: splits into 2 sessions (Nov 26 KST starting Nov 25 15:00Z, Nov 27 KST starting Nov 26 15:00Z)
  const dailyKst = harness.select('sessionMode', 'kst');
  assert.equal(dailyKst.settings.session, '1d');
  assert.equal(dailyKst.settings.sessionMode, 'kst');
  assert.equal(dailyKst.calcResult.sessionMode, 'kst');
  assert.equal(dailyKst.calcResult.sessions.length, 2);
  assert.equal(dailyKst.calcResult.sessions[0].startTime, Date.UTC(2026, 10, 25, 15, 0, 0) / 1000);
  assert.equal(dailyKst.calcResult.sessions[1].startTime, Date.UTC(2026, 10, 26, 15, 0, 0) / 1000);
  assert.equal(dailyKst.renderStats.drawnSessions, 2);
  assert.equal(dailyKst.tableResult.visibleColumns, 2);

  const renderedTexts = dailyKst.tableCanvas.fillTexts.map((t) => t.text);
  assert.ok(renderedTexts.includes('26'), 'Expected KST day label "26" in summary table');
  assert.ok(renderedTexts.includes('27'), 'Expected KST day label "27" in summary table');

  harness.controller.destroy();
});

test('E2E option propagation: blockMinutes: 15 creates 4 periods/hour and renders 4 period colors', () => {
  const start = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  // 1 hour of 5m bars = 12 bars
  const bars = makeIntradayBars(start, 12, 300, 60000);
  const harness = createPipelineHarness(bars, {
    initialSettings: { session: '4h', blockMinutes: 30 },
    timeRange: [start, start + 4 * 3600],
    priceRange: [59500, 60500],
  });

  const before = harness.latest();
  assert.equal(before.calcResult.sessions[0].periods.length, 2);

  const after15m = harness.select('blockMinutes', '15');
  assert.equal(after15m.settings.blockMinutes, 15);
  assert.equal(after15m.calcResult.blockInterval, 15);
  assert.equal(after15m.calcResult.sessions[0].periods.length, 4);
  assert.deepEqual(
    after15m.calcResult.sessions[0].periods.map((p) => p.letter),
    ['A', 'B', 'C', 'D'],
  );

  const blockColorsUsed = new Set(
    after15m.profileCanvas.fillRects.map((r) => r.fillStyle),
  );
  for (let i = 0; i < 4; i++) {
    assert.ok(
      blockColorsUsed.has(TPO_PERIOD_COLORS[i]),
      `Expected period ${i} color ${TPO_PERIOD_COLORS[i]} to be drawn`,
    );
  }

  harness.controller.destroy();
});

test('E2E option propagation: rowSizeMode manual + rowSize 100 fixes priceStep and renderer rowSize', () => {
  const start = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const bars = makeIntradayBars(start, 16, 900, 60000);
  const harness = createPipelineHarness(bars, {
    timeRange: [start, start + 4 * 3600],
    priceRange: [59500, 60500],
  });

  const autoRun = harness.latest();
  assert.equal(autoRun.settings.rowSizeMode, 'auto');
  assert.notEqual(autoRun.calcResult.priceStep, 100);

  harness.select('rowSizeMode', 'manual');
  const rowSizeInput = harness.controller.element.querySelector('[data-setting="rowSize"]');
  assert.equal(rowSizeInput.hidden, false);
  assert.equal(rowSizeInput.disabled, false);

  const manual100 = harness.setNumber('rowSize', 100);
  assert.equal(manual100.settings.rowSizeMode, 'manual');
  assert.equal(manual100.settings.rowSize, 100);
  assert.equal(manual100.calcResult.priceStep, 100);

  const prices = manual100.calcResult.sessions[0].rows.map((r) => r.price);
  assert.ok(prices.length >= 2);
  for (const p of prices) {
    assert.equal(p % 100, 0, `Expected row price ${p} to align to manual rowSize 100`);
  }

  // Verify block heights in renderer reflect rowSize 100 (~46px height minus 1px gap on 1000px span -> 460px plot)
  const expectedRowPx = (100 / 1000) * 460;
  const tpoBlockRects = manual100.profileCanvas.fillRects.filter(
    (r) => TPO_PERIOD_COLORS.includes(r.fillStyle),
  );
  assert.ok(tpoBlockRects.length > 0);
  assert.ok(
    Math.abs(tpoBlockRects[0].h - (expectedRowPx - 1)) < 0.01,
    `Expected block height ~${expectedRowPx - 1}, got ${tpoBlockRects[0].h}`,
  );

  harness.controller.destroy();
});

test('E2E option propagation: showSummaryTable: false skips table, and visual toggles control renderer output', () => {
  const start = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  // 2 sessions (8 hours of 1h bars) so session 1 has a naked POC
  const bars = [
    ...makeIntradayBars(start, 4, 3600, 60000),
    ...makeIntradayBars(start + 4 * 3600, 4, 3600, 62000),
  ];
  const harness = createPipelineHarness(bars, {
    timeRange: [start, start + 8 * 3600],
    priceRange: [59500, 62500],
  });

  const withAllOn = harness.latest();
  assert.equal(withAllOn.settings.showSummaryTable, true);
  assert.ok(withAllOn.tableResult !== null && withAllOn.tableResult.visibleColumns === 2);
  assert.ok(
    withAllOn.profileCanvas.fillRects.some((r) => r.fillStyle === 'rgba(66, 133, 244, 0.08)'),
    'Expected VA shading fillRect when fillValueArea is true',
  );
  assert.ok(
    withAllOn.profileCanvas.fillRects.some((r) => r.fillStyle === '#94a3b8'),
    'Expected IB vertical bar fillRect when showInitialBalance is true',
  );
  assert.ok(
    withAllOn.profileCanvas.strokes.some((s) => s.strokeStyle === 'rgba(235, 130, 195, 0.35)'),
    'Expected Naked POC stroke when showNakedPoc is true',
  );

  const tableOff = harness.toggle('showSummaryTable', false);
  assert.equal(tableOff.settings.showSummaryTable, false);
  assert.equal(tableOff.tableResult, null);
  assert.equal(tableOff.tableCanvas, null);
  assert.equal(tableOff.renderStats.drawnSessions, 2);

  harness.toggle('fillValueArea', false);
  harness.toggle('showInitialBalance', false);
  const togglesOff = harness.toggle('showNakedPoc', false);

  assert.equal(togglesOff.settings.fillValueArea, false);
  assert.equal(togglesOff.settings.showInitialBalance, false);
  assert.equal(togglesOff.settings.showNakedPoc, false);
  assert.equal(
    togglesOff.profileCanvas.fillRects.some((r) => r.fillStyle === 'rgba(66, 133, 244, 0.08)'),
    false,
  );
  assert.equal(
    togglesOff.profileCanvas.fillRects.some((r) => r.fillStyle === '#131722'),
    false,
  );
  assert.equal(
    togglesOff.profileCanvas.strokes.some((s) => s.strokeStyle === 'rgba(235, 130, 195, 0.35)'),
    false,
  );

  harness.controller.destroy();
});
