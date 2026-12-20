import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TPO_TABLE_ROWS,
  createTpoSummaryTableDom,
} from '../src/tpo-table.js';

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
      if (force) {
        this._set.add(token);
      } else {
        this._set.delete(token);
      }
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
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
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

    replaceChildren(...nodes) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children = [];
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }
  }

  return {
    createElement(tagName) {
      return new FakeElement(tagName);
    },
  };
}

function withFakeDocument(t) {
  const prevDocument = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  });
  return doc;
}

test('createTpoSummaryTableDom mounts root and renders the 7 row labels in order', (t) => {
  const doc = withFakeDocument(t);
  const container = doc.createElement('div');
  const table = createTpoSummaryTableDom(container);

  assert.equal(container.children.length, 1);
  assert.equal(container.children[0], table.element);
  assert.equal(table.element.className, 'tpo-table');
  assert.equal(table.element.getAttribute('role'), 'region');
  assert.equal(table.element.getAttribute('aria-label'), 'TPO 세션 집계표');

  assert.equal(table.element.children.length, 2);
  const [dataLayer, labelCol] = table.element.children;
  assert.equal(dataLayer.className, 'tpo-table__data');
  assert.equal(labelCol.className, 'tpo-table__labels');

  const labelCells = labelCol.children.filter((c) => c.classList.contains('tpo-table__label-cell'));
  assert.equal(labelCells.length, 7);
  assert.deepEqual(
    labelCells.map((c) => c.textContent),
    TPO_TABLE_ROWS.map((r) => r.label),
  );

  const spacer = labelCol.children[labelCol.children.length - 1];
  assert.equal(spacer.className, 'tpo-table__label-session-spacer');
});

test('createTpoSummaryTableDom updates session columns, formatting, styles, and replaces prior columns', (t) => {
  const doc = withFakeDocument(t);
  const container = doc.createElement('div');
  const table = createTpoSummaryTableDom(container, {
    tickSize: 1,
    sessionMode: 'utc',
    timeframe: '30m',
  });

  const t1 = Date.UTC(2026, 10, 26, 12, 0, 0) / 1000;
  const t2 = Date.UTC(2026, 10, 27, 12, 0, 0) / 1000;

  table.update({
    sessions: [
      {
        startTime: t1,
        endTime: t1 + 3600,
        vah: 67800,
        val: 65200,
        poc: 67250,
        tpoAbovePoc: 45,
        tpoBelowPoc: 235,
        rotationFactor: 11,
      },
      {
        startTime: t2,
        endTime: t2 + 3600,
        vah: 65600,
        val: 64400,
        poc: 64950,
        tpoAbovePoc: 91,
        tpoBelowPoc: 120,
        rotationFactor: -4,
      },
    ],
    sessionBoxes: [
      { startX: 40, endX: 140 },
      { startX: 160, endX: 200 }, // width 40 < compactColWidth (56)
    ],
  });

  const dataLayer = table.element.children[0];
  assert.equal(dataLayer.children.length, 2);

  const col1 = dataLayer.children[0];
  assert.equal(col1.className, 'tpo-table__col');
  assert.equal(col1.style.left, '40px');
  assert.equal(col1.style.width, '100px');
  assert.deepEqual(
    col1.children.slice(0, 7).map((c) => c.textContent),
    ['2,600', '67,800', '65,200', '67,250', '45', '235', '11'],
  );
  assert.equal(col1.children[6].classList.contains('is-positive'), true);
  assert.equal(col1.children[6].classList.contains('is-negative'), false);
  assert.equal(col1.children[7].className, 'tpo-table__session-cell');
  assert.equal(col1.children[7].textContent, '11/26 12:00');

  const col2 = dataLayer.children[1];
  assert.equal(col2.style.left, '160px');
  assert.equal(col2.style.width, '40px');
  assert.deepEqual(
    col2.children.slice(0, 7).map((c) => c.textContent),
    ['1.2K', '65.6K', '64.4K', '65K', '91', '120', '-4'],
  );
  assert.equal(col2.children[6].classList.contains('is-negative'), true);
  assert.equal(col2.children[6].classList.contains('is-positive'), false);
  assert.equal(col2.children[7].textContent, '11/27 12:00');

  // Re-update with new options and single session: old columns replaced, options reflected
  table.update({
    labelPosition: 'left',
    theme: 'light',
    footprintBottomOffset: 30,
    bottomOffset: 12,
    labelColumnWidth: 110,
    rowHeight: 20,
    sessionRowHeight: 24,
    sessions: [
      {
        startTime: t2,
        endTime: t2 + 3600,
        vah: 66000,
        val: 65000,
        poc: 65500,
        tpoAbovePoc: 50,
        tpoBelowPoc: 50,
        rotationFactor: 0,
      },
      {
        startTime: t2 + 3600,
        endTime: t2 + 7200,
        vah: 66100,
        val: 65100,
        poc: 65600,
        tpoAbovePoc: 10,
        tpoBelowPoc: 10,
        rotationFactor: 1,
      },
    ],
    sessionBoxes: [
      { startX: 120, endX: 200 },
      { startX: 210, endX: 225 }, // width 15 < minColWidth (22) -> skipped
    ],
  });

  assert.equal(table.element.classList.contains('tpo-table--label-left'), true);
  assert.equal(table.element.classList.contains('tpo-table--light'), true);
  assert.equal(table.element.style.bottom, '42px');
  assert.equal(table.element.style.getPropertyValue('--tpo-label-width'), '110px');
  assert.equal(table.element.style.getPropertyValue('--tpo-row-height'), '20px');
  assert.equal(table.element.style.getPropertyValue('--tpo-session-row-height'), '24px');

  assert.equal(dataLayer.children.length, 1);
  const updatedCol = dataLayer.children[0];
  assert.equal(updatedCol.children[0].textContent, '1,000');
  assert.equal(updatedCol.children[6].textContent, '0');
  assert.equal(updatedCol.children[6].classList.contains('is-positive'), false);
  assert.equal(updatedCol.children[6].classList.contains('is-negative'), false);
});

test('createTpoSummaryTableDom destroy() detaches root element cleanly and is idempotent', (t) => {
  const doc = withFakeDocument(t);
  const container = doc.createElement('div');
  const table = createTpoSummaryTableDom(container);

  assert.equal(container.children.length, 1);
  assert.equal(table.element.parentNode, container);

  table.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(table.element.parentNode, null);

  assert.doesNotThrow(() => table.destroy());

  const detachedTable = createTpoSummaryTableDom(null);
  assert.equal(detachedTable.element.parentNode, null);
  assert.doesNotThrow(() => detachedTable.destroy());
});
