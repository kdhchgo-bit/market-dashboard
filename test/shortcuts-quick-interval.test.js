import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuickIntervalPrompt, parseQuickInterval } from '../src/shortcuts-quick-interval.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList();
      this.hidden = false;
      this.value = '';
      this.textContent = '';
      this.focused = false;
      this._innerHTML = '';
    }
    set className(v) {
      this.attributes.set('class', v);
      this.classList = new FakeClassList();
      for (const part of String(v).split(/\s+/).filter(Boolean)) this.classList.add(part);
    }
    get className() {
      return [...this.classList._set].join(' ');
    }
    set innerHTML(html) {
      this._innerHTML = String(html);
      this.children = [];
      if (this._innerHTML.includes('qi-input')) {
        const preview = new FakeElement('span');
        preview.className = 'qi-preview';
        const input = new FakeElement('input');
        input.className = 'qi-input';
        input.setAttribute('type', 'text');
        const hint = new FakeElement('div');
        hint.className = 'qi-hint';
        this.appendChild(preview);
        this.appendChild(input);
        this.appendChild(hint);
      }
    }
    get innerHTML() {
      return this._innerHTML;
    }
    setAttribute(name, val) {
      this.attributes.set(name, String(val));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    appendChild(child) {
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
    }
    remove() {
      this.parentNode?.removeChild(this);
    }
    focus() {
      this.focused = true;
    }
    setSelectionRange() {}
    closest() {
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(type, event) {
      for (const fn of this.listeners.get(type) ?? []) fn(event);
    }
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this._find((el) => el.classList.contains(cls));
      }
      const attrMatch = /^([a-z]+)\[([^\]]+)\]$/.exec(sel);
      if (attrMatch) {
        const [, tag, attr] = attrMatch;
        return this._find((el) => el.tagName.toLowerCase() === tag && el.attributes.has(attr));
      }
      return null;
    }
    _find(pred) {
      for (const ch of this.children) {
        if (pred(ch)) return ch;
        const nested = ch._find(pred);
        if (nested) return nested;
      }
      return null;
    }
  }

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const doc = {
    head,
    body,
    createElement: (tag) => new FakeElement(tag),
  };
  return { doc, head, body, FakeElement };
}

test('parseQuickInterval parses numeric and unit inputs', () => {
  assert.equal(parseQuickInterval('1'), '1m');
  assert.equal(parseQuickInterval('3'), '3m');
  assert.equal(parseQuickInterval('5'), '5m');
  assert.equal(parseQuickInterval('15'), '15m');
  assert.equal(parseQuickInterval('30'), '30m');
  assert.equal(parseQuickInterval('60'), '1h');
  assert.equal(parseQuickInterval('1h'), '1h');
  assert.equal(parseQuickInterval('240'), '4h');
  assert.equal(parseQuickInterval('4h'), '4h');
  assert.equal(parseQuickInterval('d'), '1d');
  assert.equal(parseQuickInterval('D'), '1d');
  assert.equal(parseQuickInterval('1d'), '1d');
  assert.equal(parseQuickInterval('w'), '1w');
  assert.equal(parseQuickInterval('1w'), '1w');
  assert.equal(parseQuickInterval('M'), '1M');
  assert.equal(parseQuickInterval('1M'), '1M');
  assert.equal(parseQuickInterval('s'), '1s');
  assert.equal(parseQuickInterval('15S'), '15s');

  assert.equal(parseQuickInterval(''), null);
  assert.equal(parseQuickInterval('0'), null);
  assert.equal(parseQuickInterval('m'), null);
  assert.equal(parseQuickInterval('abc'), null);
  assert.equal(parseQuickInterval('99999'), null);
});

test('parseQuickInterval respects validIntervals and resolves D/W/M aliases', () => {
  const chartIntervals = ['1m', '3m', '5m', '10m', '15m', '30m', '45m', '1h', '2h', '4h', 'D', 'W', 'M'];
  assert.equal(parseQuickInterval('5', chartIntervals), '5m');
  assert.equal(parseQuickInterval('60', chartIntervals), '1h');
  assert.equal(parseQuickInterval('240', chartIntervals), '4h');
  assert.equal(parseQuickInterval('d', chartIntervals), 'D');
  assert.equal(parseQuickInterval('1d', chartIntervals), 'D');
  assert.equal(parseQuickInterval('w', chartIntervals), 'W');
  assert.equal(parseQuickInterval('M', chartIntervals), 'M');
  assert.equal(parseQuickInterval('7', chartIntervals), null);
});

test('createQuickIntervalPrompt lifecycle, key handling, validation, and style injection', () => {
  const { doc, head, body, FakeElement } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    onApplyInterval: (iv) => applied.push(iv),
  });

  const styleEl = head.querySelector('style[data-quick-interval-style]');
  assert.ok(styleEl, 'injects <style> into head');
  assert.equal(styleEl.getAttribute('data-quick-interval-style'), '1');

  const popup = body.querySelector('.quick-interval-popup');
  const input = popup.querySelector('.qi-input');
  const preview = popup.querySelector('.qi-preview');
  assert.ok(popup && input && preview);
  assert.equal(prompt.isOpen(), false);

  // Ignores text input targets and modifier keys
  const textInput = new FakeElement('input');
  textInput.setAttribute('type', 'text');
  assert.equal(prompt.handleKeyDown({ key: '5', target: textInput }), false);
  assert.equal(prompt.handleKeyDown({ key: '5', ctrlKey: true }), false);
  assert.equal(prompt.isOpen(), false);

  // Opens on numeric/unit keydown
  let prevented = false;
  assert.equal(prompt.handleKeyDown({ key: '6', preventDefault() { prevented = true; } }), true);
  assert.equal(prevented, true);
  assert.equal(prompt.isOpen(), true);
  assert.equal(input.value, '6');

  // Typing '0' -> '60' -> preview '→ 1h', Enter applies '1h' and closes
  input.value = '60';
  input.dispatchEvent('input');
  assert.equal(preview.textContent, '→ 1h');
  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.deepEqual(applied, ['1h']);
  assert.equal(prompt.isOpen(), false);

  // Invalid input shows is-invalid and stays open
  prompt.openWithChar('9999');
  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), true);
  assert.equal(popup.classList.contains('is-invalid'), true);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(applied, ['1h']);

  // Escape cancels and closes
  assert.equal(prompt.handleKeyDown({ key: 'Escape', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), false);

  // destroy removes DOM and style
  prompt.destroy();
  assert.equal(body.querySelector('.quick-interval-popup'), null);
  assert.equal(head.querySelector('style[data-quick-interval-style]'), null);
});

test('shortcuts-quick-interval.css matches injected CSS', () => {
  const css = readFileSync(join(ROOT_DIR, 'src/shortcuts-quick-interval.css'), 'utf8').trim();
  const js = readFileSync(join(ROOT_DIR, 'src/shortcuts-quick-interval.js'), 'utf8');
  assert.ok(js.includes(css), 'JS injected CSS matches shortcuts-quick-interval.css');
});
