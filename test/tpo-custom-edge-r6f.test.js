import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeTpoSessions,
  getSessionStartTime,
} from '../src/tpo-calc.js';
import {
  DEFAULT_TPO_TABLE_OPTIONS,
  drawTpoSummaryTable,
  createTpoSummaryTableDom,
} from '../src/tpo-table.js';
import {
  TpoPrimitive,
  createTpoController,
} from '../src/tpo.js';

function utcSec(year, month, day, hour = 0, minute = 0, second = 0) {
  return Math.floor(Date.UTC(year, month - 1, day, hour, minute, second) / 1000);
}

function makeBar(time, low, high, volume = 100) {
  return {
    time,
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
    volume,
  };
}

function createMockCtx(width = 640, height = 360) {
  const texts = [];
  const rects = [];
  return {
    canvas: { width, height },
    texts,
    rects,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    beginPath() {},
    rect(x, y, w, h) {
      rects.push({ x, y, w, h });
    },
    clip() {},
    fillRect(x, y, w, h) {
      rects.push({ fill: true, x, y, w, h });
    },
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText(text, x, y) {
      texts.push({ text: String(text), x, y });
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }

    _syncToAttr() {
      this._el._className = Array.from(this._set).join(' ');
    }

    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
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
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this._className = '';
      this.classList = new FakeClassList(this);
      this.style = new FakeStyle();
      this._textContent = '';
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    get className() {
      return this._className;
    }

    set className(val) {
      this._className = String(val || '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }

    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }

    querySelectorAll(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null;
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (cls && child.classList.contains(cls)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
  }

  return {
    createElement(tag) {
      return new FakeElement(tag);
    },
  };
}

test('1. Overnight custom session (22:00 to 06:00) in America/New_York groups into a single session', () => {
  // 2026-01-15 is EST (UTC-5):
  //   21:30 EST = 2026-01-16 02:30 UTC (outside, before start)
  //   22:00 EST = 2026-01-16 03:00 UTC (inside, session start)
  //   23:30 EST = 2026-01-16 04:30 UTC (inside)
  //   01:00 EST = 2026-01-16 06:00 UTC (inside, next calendar day)
  //   05:30 EST = 2026-01-16 10:30 UTC (inside, next calendar day)
  //   06:00 EST = 2026-01-16 11:00 UTC (outside, exclusive end)
  const expectedStart = utcSec(2026, 1, 16, 3, 0);
  const expectedEnd = utcSec(2026, 1, 16, 11, 0);

  const opts = {
    sessionInterval: 'custom',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    customStartTime: '22:00',
    customEndTime: '06:00',
    blockInterval: '30m',
    priceStep: 1,
  };

  assert.equal(getSessionStartTime(utcSec(2026, 1, 16, 3, 0), 'custom', 'exchange', opts), expectedStart);
  assert.equal(getSessionStartTime(utcSec(2026, 1, 16, 10, 30), 'custom', 'exchange', opts), expectedStart);

  const bars = [
    makeBar(utcSec(2026, 1, 16, 2, 30), 90, 92),   // 21:30 EST - excluded
    makeBar(utcSec(2026, 1, 16, 3, 0), 100, 102),  // 22:00 EST - included
    makeBar(utcSec(2026, 1, 16, 4, 30), 101, 104), // 23:30 EST - included
    makeBar(utcSec(2026, 1, 16, 6, 0), 102, 105),  // 01:00 EST - included
    makeBar(utcSec(2026, 1, 16, 10, 30), 103, 106),// 05:30 EST - included
    makeBar(utcSec(2026, 1, 16, 11, 0), 110, 112), // 06:00 EST - excluded
  ];

  const result = computeTpoSessions(bars, opts);
  assert.equal(result.sessions.length, 1);

  const session = result.sessions[0];
  assert.equal(session.startTime, expectedStart);
  assert.equal(session.endTime, expectedEnd);
  assert.equal(session.high, 106);
  assert.equal(session.low, 100);
});

test('2. 1m monthly boundary on leap year (2024-02-29 vs 2024-03-01)', () => {
  const febStartUtc = utcSec(2024, 2, 1, 0, 0);
  const marStartUtc = utcSec(2024, 3, 1, 0, 0);
  const aprStartUtc = utcSec(2024, 4, 1, 0, 0);

  assert.equal(getSessionStartTime(utcSec(2024, 2, 29, 23, 59), '1m', 'utc'), febStartUtc);
  assert.equal(getSessionStartTime(utcSec(2024, 3, 1, 0, 0), '1m', 'utc'), marStartUtc);

  const utcBars = [
    makeBar(utcSec(2024, 2, 1, 12, 0), 100, 105),
    makeBar(utcSec(2024, 2, 29, 23, 30), 104, 108),
    makeBar(utcSec(2024, 3, 1, 0, 0), 109, 112),
  ];

  const utcResult = computeTpoSessions(utcBars, {
    sessionInterval: '1m',
    sessionMode: 'utc',
    blockInterval: '1h',
    priceStep: 1,
  });

  assert.equal(utcResult.sessions.length, 2);
  assert.equal(utcResult.sessions[0].startTime, febStartUtc);
  assert.equal(utcResult.sessions[0].endTime, marStartUtc);
  assert.equal(utcResult.sessions[0].endTime - utcResult.sessions[0].startTime, 29 * 86400);
  assert.equal(utcResult.sessions[0].high, 108);
  assert.equal(utcResult.sessions[1].startTime, marStartUtc);
  assert.equal(utcResult.sessions[1].endTime, aprStartUtc);
  assert.equal(utcResult.sessions[1].low, 109);

  // Also verify exchange timezone (America/New_York):
  // 2024-02-29 23:30 EST = 2024-03-01 04:30 UTC (still Feb in NY)
  // 2024-03-01 00:00 EST = 2024-03-01 05:00 UTC (Mar in NY)
  const nyFebStart = utcSec(2024, 2, 1, 5, 0);
  const nyMarStart = utcSec(2024, 3, 1, 5, 0);
  const nyOpts = {
    sessionInterval: '1m',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    blockInterval: '1h',
    priceStep: 1,
  };
  const nyResult = computeTpoSessions(
    [
      makeBar(utcSec(2024, 3, 1, 4, 30), 200, 202),
      makeBar(utcSec(2024, 3, 1, 5, 0), 210, 212),
    ],
    nyOpts,
  );
  assert.equal(nyResult.sessions.length, 2);
  assert.equal(nyResult.sessions[0].startTime, nyFebStart);
  assert.equal(nyResult.sessions[0].endTime, nyMarStart);
  assert.equal(nyResult.sessions[1].startTime, nyMarStart);
});

test('3. DST spring-forward (2026-03-08 America/New_York) with rthOnly: true (09:30-16:00)', () => {
  // 2026-03-07 is EST (UTC-5): 09:30 EST = 14:30 UTC, 16:00 EST = 21:00 UTC
  // 2026-03-08 is DST spring-forward day (02:00 EST -> 03:00 EDT, UTC-4):
  //   09:00 EDT = 13:00 UTC (excluded)
  //   09:30 EDT = 13:30 UTC (included - session start)
  //   15:30 EDT = 19:30 UTC (included)
  //   16:00 EDT = 20:00 UTC (excluded - exclusive end)
  const bars = [
    makeBar(utcSec(2026, 3, 7, 14, 30), 100, 102), // 2026-03-07 09:30 EST
    makeBar(utcSec(2026, 3, 7, 20, 30), 101, 103), // 2026-03-07 15:30 EST
    makeBar(utcSec(2026, 3, 8, 13, 0), 95, 97),    // 2026-03-08 09:00 EDT - excluded
    makeBar(utcSec(2026, 3, 8, 13, 30), 104, 106), // 2026-03-08 09:30 EDT - included
    makeBar(utcSec(2026, 3, 8, 19, 30), 105, 108), // 2026-03-08 15:30 EDT - included
    makeBar(utcSec(2026, 3, 8, 20, 0), 120, 122),  // 2026-03-08 16:00 EDT - excluded
  ];

  const result = computeTpoSessions(bars, {
    sessionInterval: '1d',
    sessionMode: 'exchange',
    exchangeTimezone: 'America/New_York',
    rthOnly: true,
    customStartTime: '09:30',
    customEndTime: '16:00',
    blockInterval: '30m',
    priceStep: 1,
  });

  assert.equal(result.sessions.length, 2);

  const preDst = result.sessions[0];
  assert.equal(preDst.startTime, utcSec(2026, 3, 7, 14, 30));
  assert.equal(preDst.endTime, utcSec(2026, 3, 7, 21, 0));
  assert.equal(preDst.endTime - preDst.startTime, 6.5 * 3600);

  const dstDay = result.sessions[1];
  assert.equal(dstDay.startTime, utcSec(2026, 3, 8, 13, 30));
  assert.equal(dstDay.endTime, utcSec(2026, 3, 8, 20, 0));
  assert.equal(dstDay.endTime - dstDay.startTime, 6.5 * 3600);
  assert.equal(dstDay.low, 104);
  assert.equal(dstDay.high, 108);
});

test('4. tableRows: [] empty selection in tpo-table.js and computeTpoTableHeight([])', () => {
  const expectedEmptyHeight = DEFAULT_TPO_TABLE_OPTIONS.paddingTop
    + DEFAULT_TPO_TABLE_OPTIONS.sessionRowHeight
    + DEFAULT_TPO_TABLE_OPTIONS.paddingBottom;

  const sampleSession = {
    startTime: utcSec(2026, 3, 8, 13, 30),
    endTime: utcSec(2026, 3, 8, 20, 0),
    vah: 108,
    val: 104,
    poc: 106,
    tpoCountAbovePoc: 5,
    tpoCountBelowPoc: 4,
    totalVolume: 2500,
    periodDetails: [
      { high: 106, low: 104 },
      { high: 108, low: 105 },
    ],
  };

  // Canvas renderer with tableRows: []
  const ctx = createMockCtx(600, 300);
  const drawMetrics = drawTpoSummaryTable(ctx, {
    width: 600,
    height: 300,
    sessions: [sampleSession],
    tableRows: [],
    timeToCoordinate: (t) => (t === sampleSession.startTime ? 100 : 220),
  });
  assert.equal(drawMetrics.rowCount, 0);
  assert.equal(drawMetrics.totalHeight, expectedEmptyHeight);
  assert.equal(drawMetrics.visibleColumns, 1);
  // Only session header label should be drawn (no metric row labels or metric cell values)
  assert.equal(ctx.texts.length, 1);

  // DOM renderer with tableRows: []
  const prevDoc = globalThis.document;
  globalThis.document = createFakeDom();
  try {
    const container = globalThis.document.createElement('div');
    const domTable = createTpoSummaryTableDom(container, {
      tableRows: [],
      sessions: [sampleSession],
      timeToCoordinate: (t) => (t === sampleSession.startTime ? 100 : 220),
    });
    domTable.update({
      tableRows: [],
      sessions: [sampleSession],
      timeToCoordinate: (t) => (t === sampleSession.startTime ? 100 : 220),
    });

    assert.equal(domTable.element.style.getPropertyValue('--tpo-row-count'), '0');
    assert.equal(domTable.element.querySelectorAll('.tpo-table__label-cell').length, 0);
    assert.equal(domTable.element.querySelectorAll('.tpo-table__cell').length, 0);
    assert.equal(domTable.element.querySelectorAll('.tpo-table__session-cell').length, 1);
    domTable.destroy();
  } finally {
    globalThis.document = prevDoc;
  }

  // computeTpoTableHeight([]) via TpoPrimitive.getTableHeight() and createTpoController.getTableHeight()
  const primitiveEmpty = new TpoPrimitive(null, { tableRows: [] });
  assert.equal(primitiveEmpty.getTableHeight(), expectedEmptyHeight);

  const controllerEmpty = createTpoController({ tableRows: [] });
  assert.equal(controllerEmpty.getTableHeight(), expectedEmptyHeight);

  const primitiveDefault = new TpoPrimitive(null, {});
  assert.ok(primitiveEmpty.getTableHeight() < primitiveDefault.getTableHeight());
});
