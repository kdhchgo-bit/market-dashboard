import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuickIntervalPrompt, parseQuickInterval } from '../src/shortcuts-quick-interval.js';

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
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) {
            out.push(ch);
          } else {
            const attrMatch = /^([a-z]+)\[([^\]]+)\]$/.exec(sel);
            if (attrMatch && ch.tagName.toLowerCase() === attrMatch[1] && ch.attributes.has(attrMatch[2])) {
              out.push(ch);
            }
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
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
  return { doc, head, body };
}

test('Numpad5 (key="5", code="Numpad5") opens prompt and applies 5m', () => {
  const { doc, body } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    onApplyInterval: (iv) => applied.push(iv),
  });

  let prevented = false;
  const handled = prompt.handleKeyDown({
    key: '5',
    code: 'Numpad5',
    preventDefault() {
      prevented = true;
    },
  });

  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(prompt.isOpen(), true);

  const input = body.querySelector('.qi-input');
  const preview = body.querySelector('.qi-preview');
  assert.equal(input.value, '5');
  assert.equal(preview.textContent, '→ 5m');

  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.deepEqual(applied, ['5m']);
  assert.equal(prompt.isOpen(), false);

  prompt.destroy();
});

test('D/W/M case sensitivity: D/d, W/w, M vs m', () => {
  const chartIntervals = ['1m', '5m', '1h', 'D', 'W', 'M'];

  assert.equal(parseQuickInterval('d'), '1d');
  assert.equal(parseQuickInterval('D'), '1d');
  assert.equal(parseQuickInterval('2D'), '2d');
  assert.equal(parseQuickInterval('w'), '1w');
  assert.equal(parseQuickInterval('W'), '1w');
  assert.equal(parseQuickInterval('2W'), '2w');
  assert.equal(parseQuickInterval('M'), '1M');
  assert.equal(parseQuickInterval('2M'), '2M');
  assert.equal(parseQuickInterval('m'), null);
  assert.equal(parseQuickInterval('5m'), '5m');

  assert.equal(parseQuickInterval('d', chartIntervals), 'D');
  assert.equal(parseQuickInterval('D', chartIntervals), 'D');
  assert.equal(parseQuickInterval('w', chartIntervals), 'W');
  assert.equal(parseQuickInterval('W', chartIntervals), 'W');
  assert.equal(parseQuickInterval('M', chartIntervals), 'M');
  assert.equal(parseQuickInterval('m', chartIntervals), null);

  const { doc } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    validIntervals: chartIntervals,
    onApplyInterval: (iv) => applied.push(iv),
  });

  // Lowercase 'm' alone does not trigger the popup
  assert.equal(prompt.handleKeyDown({ key: 'm' }), false);
  assert.equal(prompt.isOpen(), false);

  for (const [key, expected] of [['d', 'D'], ['W', 'W'], ['M', 'M']]) {
    assert.equal(prompt.handleKeyDown({ key, preventDefault() {} }), true);
    assert.equal(prompt.isOpen(), true);
    assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
    assert.equal(prompt.isOpen(), false);
    assert.equal(applied.at(-1), expected);
  }

  assert.deepEqual(applied, ['D', 'W', 'M']);
  prompt.destroy();
});

test('invalid input (999x) triggers shake class, aria-invalid, error hint, and auto-clears shake', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const { doc, body } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    onApplyInterval: (iv) => applied.push(iv),
  });

  const popup = body.querySelector('.quick-interval-popup');
  const input = popup.querySelector('.qi-input');
  const preview = popup.querySelector('.qi-preview');
  const hint = popup.querySelector('.qi-hint');

  prompt.openWithChar('9');
  input.value = '999x';
  input.dispatchEvent('input');
  assert.equal(preview.textContent, '');

  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), true);
  assert.deepEqual(applied, []);
  assert.equal(popup.classList.contains('is-invalid'), true);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(hint.textContent, '유효하지 않은 주기입니다 (예: 5, 15, 60, 1h, D, W, M)');

  // Shake class is removed after 320ms timeout
  t.mock.timers.tick(320);
  assert.equal(popup.classList.contains('is-invalid'), false);
  assert.equal(input.getAttribute('aria-invalid'), 'true');

  prompt.destroy();
});

test('Backspace editing updates preview and clears invalid state', () => {
  const { doc, body } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    onApplyInterval: (iv) => applied.push(iv),
  });

  const popup = body.querySelector('.quick-interval-popup');
  const input = popup.querySelector('.qi-input');
  const preview = popup.querySelector('.qi-preview');
  const hint = popup.querySelector('.qi-hint');

  // Open with '1', type '5' -> '15m', then Backspace back to '1' -> '1m'
  prompt.openWithChar('1');
  input.value = '15';
  input.dispatchEvent('input');
  assert.equal(preview.textContent, '→ 15m');
  assert.equal(hint.textContent, 'Enter 적용: 15m · Esc 취소');

  assert.equal(prompt.handleKeyDown({ key: 'Backspace' }), false);
  input.dispatchEvent('keydown', { key: 'Backspace' });
  input.value = '1';
  input.dispatchEvent('input');
  assert.equal(prompt.isOpen(), true);
  assert.equal(preview.textContent, '→ 1m');
  assert.equal(hint.textContent, 'Enter 적용: 1m · Esc 취소');

  // Invalid '999x' -> Enter -> Backspace removes 'x' -> '999' clears error and previews 999m
  input.value = '999x';
  input.dispatchEvent('input');
  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.equal(popup.classList.contains('is-invalid'), true);
  assert.equal(input.getAttribute('aria-invalid'), 'true');

  input.value = '999';
  input.dispatchEvent('input');
  assert.equal(popup.classList.contains('is-invalid'), false);
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.equal(preview.textContent, '→ 999m');

  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.deepEqual(applied, ['999m']);
  assert.equal(prompt.isOpen(), false);

  prompt.destroy();
});

test('isComposing events are ignored when prompt is closed', () => {
  const { doc } = createFakeDom();
  const prompt = createQuickIntervalPrompt({ doc });

  assert.equal(prompt.handleKeyDown({ key: '5', isComposing: true }), false);
  assert.equal(prompt.isOpen(), false);

  assert.equal(prompt.handleKeyDown({ key: 'D', isComposing: true }), false);
  assert.equal(prompt.isOpen(), false);

  prompt.destroy();
});

test('destroy cleans up <style> and popup DOM with ref-counting across instances', () => {
  const { doc, head, body } = createFakeDom();
  const p1 = createQuickIntervalPrompt({ doc });
  const p2 = createQuickIntervalPrompt({ doc });

  const styles = head.querySelectorAll('style[data-quick-interval-style]');
  assert.equal(styles.length, 1);
  assert.equal(styles[0].getAttribute('data-quick-interval-style'), '2');
  assert.equal(body.querySelectorAll('.quick-interval-popup').length, 2);

  p1.openWithChar('5');
  assert.equal(p1.isOpen(), true);

  // Destroying p1 decrements style ref-count and removes only p1 popup
  p1.destroy();
  assert.equal(p1.isOpen(), false);
  assert.equal(p1.handleKeyDown({ key: '5' }), false);
  assert.equal(body.querySelectorAll('.quick-interval-popup').length, 1);
  assert.equal(head.querySelector('style[data-quick-interval-style]')?.getAttribute('data-quick-interval-style'), '1');

  // Idempotent second destroy does not decrement ref-count again
  p1.destroy();
  assert.equal(head.querySelector('style[data-quick-interval-style]')?.getAttribute('data-quick-interval-style'), '1');

  // Destroying p2 removes both remaining popup and <style>
  p2.destroy();
  assert.equal(body.querySelectorAll('.quick-interval-popup').length, 0);
  assert.equal(head.querySelector('style[data-quick-interval-style]'), null);
});
