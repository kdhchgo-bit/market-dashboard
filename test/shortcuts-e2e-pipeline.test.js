import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutManager } from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';
import { extractSymbolSearchChar } from '../src/shortcuts-symbol-trigger.js';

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
      for (const part of String(v).split(/\s+/).filter(Boolean)) {
        this.classList.add(part);
      }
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
      for (const child of this.children) {
        if (pred(child)) return child;
        const found = child._find(pred);
        if (found) return found;
      }
      return null;
    }
  }

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const doc = {
    head,
    body,
    createElement(tag) {
      return new FakeElement(tag);
    },
  };
  return { doc, head, body, FakeElement };
}

function makeEvent(overrides = {}) {
  let prevented = false;
  return {
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 0,
    target: null,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      this.defaultPrevented = true;
    },
    stopPropagation() {},
    get wasPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

function createE2EPipeline({ validIntervals = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] } = {}) {
  const dom = createFakeDom();
  const calls = {
    setTool: [],
    resetScales: 0,
    setInterval: [],
    openSymbolSearch: [],
  };
  let modalOpen = false;

  const widget = {
    draw: {
      setTool(toolId) {
        calls.setTool.push(toolId);
      },
    },
  };

  const chartInteractions = {
    resetScales() {
      calls.resetScales += 1;
    },
  };

  const setIntervalFn = (interval) => {
    calls.setInterval.push(interval);
  };

  const openSymbolSearchFn = (ch) => {
    calls.openSymbolSearch.push(ch);
  };

  const isTextInputFn = (event) => {
    const target = event?.target;
    if (!target || typeof target.tagName !== 'string') return false;
    const tag = target.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };

  const actions = createShortcutActions({
    getActiveWidget: () => widget,
    getChartInteractions: () => chartInteractions,
    openSymbolSearch: openSymbolSearchFn,
    setInterval: setIntervalFn,
  });

  // Quick-interval handles bare digit/unit triggers (1-9, D, W, M, S, H)
  for (const key of Object.keys(actions)) {
    if (key.startsWith('interval.')) {
      delete actions[key];
    }
  }

  const shortcuts = createShortcutManager({
    actions,
    isTextInput: isTextInputFn,
    isModalOpen: () => modalOpen,
  });

  const quickInterval = createQuickIntervalPrompt({
    doc: dom.doc,
    host: dom.body,
    validIntervals,
    onApplyInterval: setIntervalFn,
  });

  function dispatchKeyDown(event) {
    if (quickInterval.isOpen()) {
      if (quickInterval.handleKeyDown(event)) {
        return { source: 'quickInterval', handled: true };
      }
    }

    if (shortcuts.handleKeyDown(event)) {
      return { source: 'shortcuts', handled: true };
    }

    if (modalOpen) {
      return { source: 'none', handled: false };
    }

    if (quickInterval.handleKeyDown(event)) {
      return { source: 'quickInterval', handled: true };
    }

    const symbolChar = extractSymbolSearchChar(event, {
      isTextInput: isTextInputFn(event),
      isModalOpen: modalOpen,
      isQuickIntervalOpen: quickInterval.isOpen(),
    });
    if (symbolChar) {
      openSymbolSearchFn(symbolChar);
      event.preventDefault?.();
      return { source: 'symbolSearch', handled: true, char: symbolChar };
    }

    return { source: 'none', handled: false };
  }

  return {
    dom,
    calls,
    shortcuts,
    quickInterval,
    dispatchKeyDown,
    setModalOpen(next) {
      modalOpen = Boolean(next);
    },
  };
}

test('1. Alt+T triggers widget.draw.setTool("trend-line") via shortcuts + actions', () => {
  const { calls, dispatchKeyDown, quickInterval } = createE2EPipeline();
  const ev = makeEvent({ altKey: true, code: 'KeyT', key: 't' });

  const res = dispatchKeyDown(ev);
  assert.deepEqual(res, { source: 'shortcuts', handled: true });
  assert.equal(ev.wasPrevented, true);
  assert.deepEqual(calls.setTool, ['trend-line']);
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(calls.openSymbolSearch.length, 0);
});

test('2. Alt+R triggers chartInteractions.resetScales() via shortcuts + actions', () => {
  const { calls, dispatchKeyDown } = createE2EPipeline();
  const ev = makeEvent({ altKey: true, code: 'KeyR', key: 'r' });

  const res = dispatchKeyDown(ev);
  assert.deepEqual(res, { source: 'shortcuts', handled: true });
  assert.equal(ev.wasPrevented, true);
  assert.equal(calls.resetScales, 1);
});

test('3. "5" opens quickInterval and Enter applies setInterval("5m")', () => {
  const { calls, dispatchKeyDown, quickInterval } = createE2EPipeline();

  const evDigit = makeEvent({ code: 'Digit5', key: '5' });
  const resOpen = dispatchKeyDown(evDigit);
  assert.deepEqual(resOpen, { source: 'quickInterval', handled: true });
  assert.equal(evDigit.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), true);
  assert.equal(calls.openSymbolSearch.length, 0);

  const evEnter = makeEvent({ code: 'Enter', key: 'Enter' });
  const resApply = dispatchKeyDown(evEnter);
  assert.deepEqual(resApply, { source: 'quickInterval', handled: true });
  assert.equal(evEnter.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), false);
  assert.deepEqual(calls.setInterval, ['5m']);
});

test('4. "B" returns "B" from extractSymbolSearchChar and opens symbol search', () => {
  const { calls, dispatchKeyDown, quickInterval } = createE2EPipeline();
  const ev = makeEvent({ code: 'KeyB', key: 'B' });

  assert.equal(extractSymbolSearchChar(ev), 'B');

  const res = dispatchKeyDown(ev);
  assert.deepEqual(res, { source: 'symbolSearch', handled: true, char: 'B' });
  assert.equal(ev.wasPrevented, true);
  assert.deepEqual(calls.openSymbolSearch, ['B']);
  assert.equal(quickInterval.isOpen(), false);
});

test('5. "D" opens quickInterval (reserved char, no symbol search) and Enter applies setInterval("1d")', () => {
  const { calls, dispatchKeyDown, quickInterval } = createE2EPipeline();
  const evD = makeEvent({ code: 'KeyD', key: 'D' });

  assert.equal(extractSymbolSearchChar(evD), null);

  const resOpen = dispatchKeyDown(evD);
  assert.deepEqual(resOpen, { source: 'quickInterval', handled: true });
  assert.equal(evD.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), true);
  assert.equal(calls.openSymbolSearch.length, 0);

  const evEnter = makeEvent({ code: 'Enter', key: 'Enter' });
  const resApply = dispatchKeyDown(evEnter);
  assert.deepEqual(resApply, { source: 'quickInterval', handled: true });
  assert.equal(quickInterval.isOpen(), false);
  assert.deepEqual(calls.setInterval, ['1d']);
});

test('6. Ignores all pipeline triggers during Korean IME composition (isComposing: true) and text input focus', () => {
  const { dom, calls, dispatchKeyDown, quickInterval } = createE2EPipeline();
  const inputTarget = dom.doc.createElement('input');
  inputTarget.setAttribute('type', 'text');

  const imeEvents = [
    makeEvent({ altKey: true, code: 'KeyT', key: 't', isComposing: true, keyCode: 229 }),
    makeEvent({ code: 'Digit5', key: '5', isComposing: true, keyCode: 229 }),
    makeEvent({ code: 'KeyB', key: 'Process', isComposing: true, keyCode: 229 }),
    makeEvent({ code: 'KeyD', key: 'Process', isComposing: true, keyCode: 229 }),
  ];

  for (const ev of imeEvents) {
    const res = dispatchKeyDown(ev);
    assert.deepEqual(res, { source: 'none', handled: false });
    assert.equal(ev.wasPrevented, false);
  }

  const textInputEvents = [
    makeEvent({ altKey: true, code: 'KeyT', key: 't', target: inputTarget }),
    makeEvent({ altKey: true, code: 'KeyR', key: 'r', target: inputTarget }),
    makeEvent({ code: 'Digit5', key: '5', target: inputTarget }),
    makeEvent({ code: 'KeyB', key: 'B', target: inputTarget }),
    makeEvent({ code: 'KeyD', key: 'D', target: inputTarget }),
  ];

  for (const ev of textInputEvents) {
    const res = dispatchKeyDown(ev);
    assert.deepEqual(res, { source: 'none', handled: false });
    assert.equal(ev.wasPrevented, false);
  }

  assert.equal(quickInterval.isOpen(), false);
  assert.deepEqual(calls.setTool, []);
  assert.equal(calls.resetScales, 0);
  assert.deepEqual(calls.setInterval, []);
  assert.deepEqual(calls.openSymbolSearch, []);
});
