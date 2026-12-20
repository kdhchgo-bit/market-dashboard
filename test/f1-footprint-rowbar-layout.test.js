import test from 'node:test';
import assert from 'node:assert/strict';
import { createFootprintRowBar, computeAdaptiveFootprintLayout } from '../src/footprint-view.js';

function createFakeDom() {
  const head = {
    children: [],
    appendChild(node) {
      node.parentNode = this;
      node.parentElement = this;
      this.children.push(node);
      return node;
    },
    querySelector(sel) {
      if (sel.includes('data-footprint-row-bar-style')) {
        return this.children.find((c) => c.attrs?.has?.('data-footprint-row-bar-style')) || null;
      }
      return null;
    },
  };

  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      className: '',
      classList: {
        _set: new Set(),
        add(...names) { names.forEach((n) => this._set.add(n)); el.className = [...this._set].join(' '); },
        contains(n) { return this._set.has(n) || String(el.className).split(/\s+/).includes(n); },
      },
      style: {},
      hidden: false,
      attrs: new Map(),
      children: [],
      parentNode: null,
      parentElement: null,
      textContent: '',
      value: '',
      ownerDocument: null,
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.get(k) ?? null; },
      appendChild(child) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = this;
        child.parentElement = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
        this.parentElement = null;
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return el;
  }

  const doc = {
    head,
    body: makeEl('body'),
    createElement(tag) {
      const el = makeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    querySelector(sel) {
      return head.querySelector(sel);
    },
  };
  doc.body.ownerDocument = doc;
  return doc;
}

test('F1-1: computeAdaptiveFootprintLayout preserves R5 textFade=4 contract', () => {
  const layout = computeAdaptiveFootprintLayout({ avgRowsPerBar: 12, rowHeightPx: 18 });
  assert.equal(layout.textFade, 4);
});

test('F1-2: createFootprintRowBar docks before #chart-grid when docked=true and shifts floating fallback below top toolbar', () => {
  const doc = createFakeDom();
  const stack = doc.createElement('div');
  stack.classList.add('chart-stack');
  const grid = doc.createElement('div');
  stack.appendChild(grid);
  doc.body.appendChild(stack);

  const bar = createFootprintRowBar({
    container: stack,
    insertBefore: grid,
    docked: true,
  });

  assert.equal(stack.children[0], bar.element, 'Docked row bar must be inserted before #chart-grid');
  assert.equal(stack.children[1], grid);
  assert.ok(bar.element.className.includes('fp-row-bar--docked'));

  const styleEl = doc.head.querySelector('style[data-footprint-row-bar-style]');
  assert.ok(styleEl, 'Row bar style must be injected');
  assert.ok(styleEl.textContent.includes('.fp-row-bar.fp-row-bar--docked'), 'Docked CSS rule must exist');
  assert.ok(!styleEl.textContent.includes('top: 8px;'), 'Floating fallback must not use top: 8px over the top toolbar');
  assert.ok(styleEl.textContent.includes('top: 48px;'), 'Floating fallback must clear the top toolbar');

  bar.destroy();
  assert.equal(stack.children.length, 1);
  assert.equal(stack.children[0], grid);
});
