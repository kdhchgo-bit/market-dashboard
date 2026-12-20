import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TPO_TABLE_ROWS,
  ALL_TPO_TABLE_ROWS,
  DEFAULT_TPO_TABLE_ROW_KEYS,
  extractTpoSessionMetrics,
  drawTpoSummaryTable,
  createTpoSummaryTablePrimitive,
  createTpoSummaryTableDom,
} from '../src/tpo-table.js';
import {
  TPO_TABLE_ROW_KEYS,
  DEFAULT_TPO_TABLE_ROWS,
  normalizeTpoSettings,
} from '../src/tpo-settings.js';

function createMockCtx(width = 900, height = 500) {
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

    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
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

    get className() {
      return this._className;
    }

    set className(val) {
      this._className = String(val || '');
      this.classList._syncFromString(this._className);
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    replaceChildren(...nodes) {
      this.children = [];
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
  }

  return {
    createElement(tagName) {
      return new FakeElement(tagName);
    },
  };
}

test('ALL_TPO_TABLE_ROWS includes volume row while TPO_TABLE_ROWS stays at 7 default rows', () => {
  assert.equal(TPO_TABLE_ROWS.length, 7);
  assert.equal(ALL_TPO_TABLE_ROWS.length, 13);
  assert.deepEqual(
    DEFAULT_TPO_TABLE_ROW_KEYS,
    ['vaRange', 'vah', 'val', 'poc', 'tpoAbovePoc', 'tpoBelowPoc', 'rotationFactor'],
  );
  const volumeRow = ALL_TPO_TABLE_ROWS.find((r) => r.key === 'volume');
  assert.deepEqual(volumeRow, { key: 'volume', label: '거래량', kind: 'compact' });
});

test('extractTpoSessionMetrics extracts finite volume and defaults invalid/missing volume to 0', () => {
  assert.equal(extractTpoSessionMetrics(null).volume, 0);
  assert.equal(extractTpoSessionMetrics({ vah: 100, val: 90, poc: 95 }).volume, 0);
  assert.equal(extractTpoSessionMetrics({ volume: Number.NaN }).volume, 0);
  assert.equal(extractTpoSessionMetrics({ volume: 67800 }).volume, 67800);
});

test('drawTpoSummaryTable filters activeRows by opts.tableRows and formats volume compactly', () => {
  const ctx = createMockCtx(900, 500);
  const t1 = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const res = drawTpoSummaryTable(ctx, {
    width: 900,
    height: 500,
    tickSize: 1,
    tableRows: ['vah', 'val', 'volume'],
    sessions: [
      {
        startTime: t1,
        endTime: t1 + 3600,
        startX: 100,
        endX: 220,
        vah: 67800,
        val: 65200,
        poc: 67250,
        volume: 1_250_000,
      },
    ],
  });

  assert.equal(res.rowCount, 3);
  assert.equal(res.totalHeight, 2 + 3 * 18 + 18 + 4);
  assert.equal(res.visibleColumns, 1);

  const renderedTexts = ctx.texts.map((t) => t.text);
  assert.ok(renderedTexts.includes('VAH'));
  assert.ok(renderedTexts.includes('VAL'));
  assert.ok(renderedTexts.includes('거래량'));
  assert.ok(!renderedTexts.includes('POC'));
  assert.ok(renderedTexts.includes('1.3M'));
});

test('TpoSummaryTablePrimitive forwards tableRows and updates via setOptions', () => {
  const t1 = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const primitive = createTpoSummaryTablePrimitive(
    {
      options: { tickSize: 1 },
      sessions: [
        {
          startTime: t1,
          endTime: t1 + 3600,
          startX: 80,
          endX: 200,
          vah: 100,
          val: 90,
          poc: 95,
          volume: 67800,
        },
      ],
    },
    { tableRows: ['poc', 'volume'] },
  );

  const ctx1 = createMockCtx(800, 400);
  primitive.draw(ctx1, { width: 800, height: 400 });
  const texts1 = ctx1.texts.map((t) => t.text);
  assert.ok(texts1.includes('POC'));
  assert.ok(texts1.includes('거래량'));
  assert.ok(texts1.includes('67.8K'));
  assert.ok(!texts1.includes('VAH'));

  primitive.setOptions({ tableRows: [...DEFAULT_TPO_TABLE_ROW_KEYS, 'volume'] });
  const ctx2 = createMockCtx(800, 400);
  primitive.draw(ctx2, { width: 800, height: 400 });
  const texts2 = ctx2.texts.map((t) => t.text);
  assert.ok(texts2.includes('VAH'));
  assert.ok(texts2.includes('거래량'));
});

test('createTpoSummaryTableDom updates --tpo-row-count and rebuilds labelCol when tableRows changes', () => {
  const prevDoc = globalThis.document;
  globalThis.document = createFakeDom();
  try {
    const container = globalThis.document.createElement('div');
    const table = createTpoSummaryTableDom(container, {
      tableRows: ['vah', 'volume'],
    });

    assert.equal(table.element.style.getPropertyValue('--tpo-row-count'), '2');
    const labelCol = table.element.children[1];
    assert.deepEqual(
      labelCol.children.slice(0, -1).map((c) => c.textContent),
      ['VAH', '거래량'],
    );

    const t1 = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
    table.update({
      tickSize: 1,
      tableRows: ['vaRange', 'poc', 'volume'],
      sessions: [
        {
          startTime: t1,
          endTime: t1 + 3600,
          startX: 50,
          endX: 150,
          vah: 120,
          val: 100,
          poc: 110,
          volume: 4200,
        },
      ],
    });

    assert.equal(table.element.style.getPropertyValue('--tpo-row-count'), '3');
    assert.deepEqual(
      labelCol.children.slice(0, -1).map((c) => c.textContent),
      ['VA 레인지', 'POC', '거래량'],
    );

    const dataLayer = table.element.children[0];
    assert.equal(dataLayer.children.length, 1);
    const colCells = dataLayer.children[0].children;
    assert.equal(colCells.length, 4); // 3 data rows + 1 session row
    assert.equal(colCells[0].textContent, '20');
    assert.equal(colCells[1].textContent, '110');
    assert.equal(colCells[2].textContent, '4.2K');

    table.destroy();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('src/tpo-table.css uses CSS custom properties for dynamic row count height', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const css = fs.readFileSync(path.resolve(__dirname, '../src/tpo-table.css'), 'utf8');
  assert.ok(
    css.includes('height: calc(var(--tpo-row-count, 7) * var(--tpo-row-height, 18px) + var(--tpo-session-row-height, 20px) + 4px);'),
  );
});

test('ALL_TPO_TABLE_ROWS has 13 TradingView rows while default remains 7 rows', () => {
  assert.equal(TPO_TABLE_ROWS.length, 7);
  assert.equal(DEFAULT_TPO_TABLE_ROW_KEYS.length, 7);
  assert.equal(ALL_TPO_TABLE_ROWS.length, 13);
  assert.deepEqual(
    ALL_TPO_TABLE_ROWS.map((r) => r.key),
    [
      'vaRange',
      'vah',
      'val',
      'poc',
      'tpoAbovePoc',
      'tpoBelowPoc',
      'rotationFactor',
      'volume',
      'hlRange',
      'totalTpo',
      'ibHigh',
      'ibLow',
      'ibRange',
    ],
  );
  assert.deepEqual(
    ALL_TPO_TABLE_ROWS.slice(-5),
    [
      { key: 'hlRange', label: '고저 폭', kind: 'price' },
      { key: 'totalTpo', label: '전체 TPO', kind: 'count' },
      { key: 'ibHigh', label: 'IB 고가', kind: 'price' },
      { key: 'ibLow', label: 'IB 저가', kind: 'price' },
      { key: 'ibRange', label: 'IB 폭', kind: 'price' },
    ],
  );
});

test('extractTpoSessionMetrics extracts hlRange, totalTpo, ibHigh, ibLow, ibRange and guards missing IB with NaN', () => {
  const direct = extractTpoSessionMetrics({
    hlRange: 25.5,
    totalTpo: 42,
    ibHigh: 112,
    ibLow: 102,
    ibRange: 10,
  });
  assert.equal(direct.hlRange, 25.5);
  assert.equal(direct.totalTpo, 42);
  assert.equal(direct.ibHigh, 112);
  assert.equal(direct.ibLow, 102);
  assert.equal(direct.ibRange, 10);

  const derived = extractTpoSessionMetrics({
    high: 130,
    low: 100,
    levels: [
      { price: 100, count: 3 },
      { price: 110, count: 5 },
    ],
    initialBalance: { high: 115, low: 105 },
  });
  assert.equal(derived.hlRange, 30);
  assert.equal(derived.totalTpo, 8);
  assert.equal(derived.ibHigh, 115);
  assert.equal(derived.ibLow, 105);
  assert.equal(derived.ibRange, 10);

  const missing = extractTpoSessionMetrics({
    vah: 120,
    val: 100,
    poc: 110,
    ibHigh: null,
    ibLow: undefined,
  });
  assert.ok(Number.isNaN(missing.hlRange));
  assert.ok(Number.isNaN(missing.totalTpo));
  assert.ok(Number.isNaN(missing.ibHigh));
  assert.ok(Number.isNaN(missing.ibLow));
  assert.ok(Number.isNaN(missing.ibRange));

  const nullSession = extractTpoSessionMetrics(null);
  assert.ok(Number.isNaN(nullSession.hlRange));
  assert.ok(Number.isNaN(nullSession.totalTpo));
  assert.ok(Number.isNaN(nullSession.ibHigh));
  assert.ok(Number.isNaN(nullSession.ibLow));
  assert.ok(Number.isNaN(nullSession.ibRange));
});

test('drawTpoSummaryTable renders em-dash for missing IB instead of 0 and formats all 13 rows', () => {
  const ctx = createMockCtx(900, 600);
  const t1 = Date.UTC(2026, 10, 27, 0, 0, 0) / 1000;
  const allKeys = ALL_TPO_TABLE_ROWS.map((r) => r.key);

  const resMissingIb = drawTpoSummaryTable(ctx, {
    tickSize: 1,
    tableRows: allKeys,
    sessions: [
      {
        startTime: t1,
        endTime: t1 + 3600,
        startX: 100,
        endX: 220,
        vah: 120,
        val: 100,
        poc: 110,
        high: 125,
        low: 95,
        totalTpo: 36,
        volume: 1500,
        ibHigh: null,
        ibLow: null,
      },
    ],
  });
  assert.equal(resMissingIb.rowCount, 13);
  const texts = ctx.texts.map((t) => t.text);
  assert.ok(texts.includes('고저 폭'));
  assert.ok(texts.includes('전체 TPO'));
  assert.ok(texts.includes('IB 고가'));
  assert.ok(texts.includes('IB 저가'));
  assert.ok(texts.includes('IB 폭'));
  assert.ok(texts.includes('30')); // hlRange = 125 - 95
  assert.ok(texts.includes('36')); // totalTpo
  // Missing IB rows must render '—', not '0'
  assert.equal(texts.filter((t) => t === '—').length, 3);
});

test('tpo-settings TPO_TABLE_ROW_KEYS and normalizeTpoSettings support all 13 row keys', () => {
  assert.equal(DEFAULT_TPO_TABLE_ROWS.length, 7);
  assert.equal(TPO_TABLE_ROW_KEYS.length, 13);
  for (const key of ['hlRange', 'totalTpo', 'ibHigh', 'ibLow', 'ibRange']) {
    assert.ok(TPO_TABLE_ROW_KEYS.includes(key));
  }
  const normalized = normalizeTpoSettings({
    tableRows: ['vaRange', 'hlRange', 'totalTpo', 'ibHigh', 'ibLow', 'ibRange', 'unknownKey'],
  });
  assert.deepEqual(normalized.tableRows, [
    'vaRange',
    'hlRange',
    'totalTpo',
    'ibHigh',
    'ibLow',
    'ibRange',
  ]);
});
