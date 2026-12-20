import test from 'node:test';
import assert from 'node:assert/strict';
import { createPineInputsController } from '../src/pine-inputs.js';

function createFakeDom() {
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.className = '';
      this.id = '';
      this.type = '';
      this.value = '';
      this.checked = false;
      this.min = '';
      this.max = '';
      this.step = '';
      this.htmlFor = '';
      this._textContent = '';
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
    }

    setAttribute(name, val) {
      this.attributes.set(name, String(val));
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
      for (const child of [...this.children]) {
        child.parentNode = null;
      }
      this.children = [];
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(type) {
      const set = this.listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        fn({ type, target: this, currentTarget: this });
      }
    }

    querySelectorAll(predicate) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (predicate(child)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    }
  }

  const doc = {
    head: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    querySelector(selector) {
      if (selector === 'style[data-pine-inputs-style]') {
        return (
          doc.head.children.find(
            (el) => el.tagName === 'STYLE' && el.getAttribute('data-pine-inputs-style') !== null
          ) || null
        );
      }
      return null;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.appendChild(doc.head);
  return doc;
}

const SAMPLE_META = [
  { id: 'in_0', name: 'Len', title: 'Length', type: 'int', defval: 14, minval: 1, maxval: 200, step: 1 },
  { id: 'in_1', name: 'Mult', title: 'Multiplier', type: 'float', defval: 2.5, minval: 0.5, maxval: 10, step: 0.5 },
  { id: 'in_2', name: 'Show', title: 'Show Line', type: 'bool', defval: true },
  { id: 'in_3', name: 'Type', title: 'MA Type', type: 'string', defval: 'SMA', options: ['SMA', 'EMA', 'WMA'] },
  { id: 'in_4', name: 'Src', title: 'Source', type: 'source', defval: 'close', options: ['open', 'high', 'low', 'close'] },
  { id: 'in_5', name: 'Col', title: 'Line Color', type: 'color', defval: '#FF0000FF' },
  { id: 'in_6', name: 'Txt', title: 'Label', type: 'string', defval: 'Signal' },
];

test('1. injects <style data-pine-inputs-style> once with MarketDesk theme tokens', () => {
  const doc = createFakeDom();
  const c1 = doc.createElement('div');
  const c2 = doc.createElement('div');

  const ctrl1 = createPineInputsController({ container: c1 });
  const ctrl2 = createPineInputsController({ container: c2 });

  const styles = doc.head.children.filter(
    (el) => el.tagName === 'STYLE' && el.getAttribute('data-pine-inputs-style') !== null
  );
  assert.equal(styles.length, 1);
  const css = styles[0].textContent;
  assert.match(css, /--surface/);
  assert.match(css, /--border/);
  assert.match(css, /--text/);
  assert.match(css, /--accent/);

  ctrl1.destroy();
  ctrl2.destroy();
});

test('2. setInputsMeta renders controls for all Pine input types and applies currentValues', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const ctrl = createPineInputsController({ container });

  ctrl.setInputsMeta(SAMPLE_META, {
    Length: 21,
    'Show Line': false,
    'MA Type': 'EMA',
  });

  const controls = container.querySelectorAll((el) => el.getAttribute('data-pine-input-key') !== null);
  assert.equal(controls.length, 7);

  const byKey = Object.fromEntries(controls.map((el) => [el.getAttribute('data-pine-input-key'), el]));

  assert.equal(byKey['Length'].tagName, 'INPUT');
  assert.equal(byKey['Length'].type, 'number');
  assert.equal(byKey['Length'].min, '1');
  assert.equal(byKey['Length'].max, '200');
  assert.equal(byKey['Length'].step, '1');
  assert.equal(byKey['Length'].value, '21');

  assert.equal(byKey['Multiplier'].tagName, 'INPUT');
  assert.equal(byKey['Multiplier'].type, 'number');
  assert.equal(byKey['Multiplier'].min, '0.5');
  assert.equal(byKey['Multiplier'].max, '10');
  assert.equal(byKey['Multiplier'].step, '0.5');
  assert.equal(byKey['Multiplier'].value, '2.5');

  assert.equal(byKey['Show Line'].tagName, 'INPUT');
  assert.equal(byKey['Show Line'].type, 'checkbox');
  assert.equal(byKey['Show Line'].checked, false);

  assert.equal(byKey['MA Type'].tagName, 'SELECT');
  assert.equal(byKey['MA Type'].children.length, 3);
  assert.equal(byKey['MA Type'].value, 'EMA');

  assert.equal(byKey['Source'].tagName, 'SELECT');
  assert.equal(byKey['Source'].children.length, 4);
  assert.equal(byKey['Source'].value, 'close');

  assert.equal(byKey['Line Color'].tagName, 'INPUT');
  assert.equal(byKey['Line Color'].type, 'color');
  assert.equal(byKey['Line Color'].value, '#ff0000');

  assert.equal(byKey['Label'].tagName, 'INPUT');
  assert.equal(byKey['Label'].type, 'text');
  assert.equal(byKey['Label'].value, 'Signal');

  assert.deepEqual(ctrl.getValues(), {
    Length: 21,
    Multiplier: 2.5,
    'Show Line': false,
    'MA Type': 'EMA',
    Source: 'close',
    'Line Color': '#ff0000',
    Label: 'Signal',
  });

  ctrl.destroy();
});

test('3. emits typed onChange(valuesMap) when any input changes and deduplicates', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const changes = [];
  const ctrl = createPineInputsController({
    container,
    onChange: (vals) => changes.push(vals),
  });

  ctrl.setInputsMeta(SAMPLE_META);
  const controls = container.querySelectorAll((el) => el.getAttribute('data-pine-input-key') !== null);
  const byKey = Object.fromEntries(controls.map((el) => [el.getAttribute('data-pine-input-key'), el]));

  byKey['Length'].value = '50.9';
  byKey['Length'].dispatchEvent('input');
  byKey['Length'].dispatchEvent('change'); // same coerced value -> should not double emit
  assert.equal(changes.length, 1);
  assert.equal(changes[0].Length, 50);

  byKey['Multiplier'].value = '3.25';
  byKey['Multiplier'].dispatchEvent('change');
  assert.equal(changes.length, 2);
  assert.equal(changes[1].Multiplier, 3.25);

  byKey['Show Line'].checked = false;
  byKey['Show Line'].dispatchEvent('change');
  assert.equal(changes.length, 3);
  assert.equal(changes[2]['Show Line'], false);

  byKey['Source'].value = 'hl2';
  byKey['Source'].dispatchEvent('change');
  assert.equal(changes.length, 4);
  assert.equal(changes[3].Source, 'hl2');

  byKey['Line Color'].value = '#00FF88';
  byKey['Line Color'].dispatchEvent('change');
  assert.equal(changes.length, 5);
  assert.equal(changes[4]['Line Color'], '#00ff88');

  byKey['Label'].value = 'Updated';
  byKey['Label'].dispatchEvent('input');
  assert.equal(changes.length, 6);
  assert.equal(changes[5].Label, 'Updated');

  // getValues returns a shallow copy
  const snapshot = ctrl.getValues();
  snapshot.Length = 999;
  assert.equal(ctrl.getValues().Length, 50);

  ctrl.destroy();
});

test('4. clear() and destroy() reset state, remove DOM and listeners', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const changes = [];
  const ctrl = createPineInputsController({
    container,
    onChange: (vals) => changes.push(vals),
  });

  ctrl.setInputsMeta(SAMPLE_META);
  const controls = container.querySelectorAll((el) => el.getAttribute('data-pine-input-key') !== null);
  const lenInput = controls[0];

  ctrl.clear();
  assert.equal(container.children.length, 0);
  assert.deepEqual(ctrl.getValues(), {});

  // Listener was removed by clear()
  lenInput.value = '99';
  lenInput.dispatchEvent('change');
  assert.equal(changes.length, 0);

  // Empty inputsMeta clears cleanly
  ctrl.setInputsMeta(SAMPLE_META);
  assert.equal(container.children.length, 1);
  ctrl.setInputsMeta([]);
  assert.equal(container.children.length, 0);
  assert.deepEqual(ctrl.getValues(), {});

  // destroy() prevents subsequent renders
  ctrl.destroy();
  ctrl.setInputsMeta(SAMPLE_META);
  assert.equal(container.children.length, 0);
  assert.deepEqual(ctrl.getValues(), {});
});
