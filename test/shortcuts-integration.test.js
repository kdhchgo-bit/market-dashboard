import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutManager } from '../src/shortcuts.js';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';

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
    dispatchEvent(type, event) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn(event);
      }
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
  let stopped = false;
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
    stopPropagation() {
      stopped = true;
    },
    get wasPrevented() {
      return prevented;
    },
    get wasStopped() {
      return stopped;
    },
    ...overrides,
  };
}

function createPipeline({
  modalOpen = false,
  validIntervals = ['1m', '5m', '15m', '1h', '1d'],
} = {}) {
  const dom = createFakeDom();
  const actionCalls = [];
  const appliedIntervals = [];
  let isModal = modalOpen;

  const actions = new Proxy(
    {},
    {
      get(_target, prop) {
        if (String(prop).startsWith('interval.')) {
          return undefined;
        }
        return (...args) => {
          actionCalls.push({ action: String(prop), args });
        };
      },
    }
  );

  const isTextInputFn = (event) => {
    const target = event?.target;
    if (!target || typeof target.tagName !== 'string') return false;
    const tag = target.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  };

  const quickInterval = createQuickIntervalPrompt({
    doc: dom.doc,
    host: dom.body,
    validIntervals,
    onApplyInterval: (interval) => {
      appliedIntervals.push(interval);
    },
  });

  const shortcuts = createShortcutManager({
    actions,
    isTextInput: isTextInputFn,
    isModalOpen: () => isModal,
  });

  /**
   * Combined keyboard event pipeline:
   * - If quickInterval popup is open, it owns Escape / Enter before shortcuts.
   * - Otherwise, shortcuts runs first; if unhandled and no app modal is open, quickInterval handles trigger chars.
   */
  function dispatchKeyDown(event) {
    if (quickInterval.isOpen()) {
      const qiHandled = quickInterval.handleKeyDown(event);
      if (qiHandled) return { source: 'quickInterval', handled: true };
      const scHandled = shortcuts.handleKeyDown(event);
      return { source: scHandled ? 'shortcuts' : 'none', handled: scHandled };
    }

    const scHandled = shortcuts.handleKeyDown(event);
    if (scHandled) {
      return { source: 'shortcuts', handled: true };
    }

    if (isModal) {
      return { source: 'none', handled: false };
    }

    const qiHandled = quickInterval.handleKeyDown(event);
    return { source: qiHandled ? 'quickInterval' : 'none', handled: qiHandled };
  }

  return {
    dom,
    shortcuts,
    quickInterval,
    actionCalls,
    appliedIntervals,
    dispatchKeyDown,
    setModalOpen(next) {
      isModal = Boolean(next);
    },
  };
}

test('1. digit 5 is ignored by shortcuts, opens quickInterval popup, and Enter applies 5m', () => {
  const { shortcuts, quickInterval, actionCalls, appliedIntervals, dispatchKeyDown } = createPipeline();

  const evDigit = makeEvent({ code: 'Digit5', key: '5' });
  assert.equal(shortcuts.handleKeyDown(evDigit), false);
  assert.equal(evDigit.wasPrevented, false);

  const qiOpened = quickInterval.handleKeyDown(evDigit);
  assert.equal(qiOpened, true);
  assert.equal(evDigit.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), true);

  const evEnter = makeEvent({ code: 'Enter', key: 'Enter' });
  const result = dispatchKeyDown(evEnter);
  assert.deepEqual(result, { source: 'quickInterval', handled: true });
  assert.equal(evEnter.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), false);
  assert.deepEqual(appliedIntervals, ['5m']);
  // shortcuts' chart.confirm must not fire when quickInterval consumed Enter
  assert.equal(actionCalls.length, 0);
});

test('2. Escape while quickInterval popup is open closes only the popup and does not propagate to app modal/deselect', () => {
  const { dom, quickInterval, actionCalls, dispatchKeyDown } = createPipeline();

  const evDigit = makeEvent({ code: 'Digit5', key: '5' });
  dispatchKeyDown(evDigit);
  assert.equal(quickInterval.isOpen(), true);

  // 2a. Pipeline-level Escape: quickInterval consumes it, tool.cursor is NOT called
  const evEsc = makeEvent({ code: 'Escape', key: 'Escape' });
  const res = dispatchKeyDown(evEsc);
  assert.deepEqual(res, { source: 'quickInterval', handled: true });
  assert.equal(evEsc.wasPrevented, true);
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(actionCalls.some((c) => c.action === 'tool.cursor'), false);

  // 2b. Input-element-level Escape: stops propagation so window/app listeners never see it
  dispatchKeyDown(makeEvent({ code: 'Digit5', key: '5' }));
  assert.equal(quickInterval.isOpen(), true);
  const inputEl = dom.body.querySelector('.qi-input');
  const evInputEsc = makeEvent({ code: 'Escape', key: 'Escape', target: inputEl });
  inputEl.dispatchEvent('keydown', evInputEsc);
  assert.equal(evInputEsc.wasPrevented, true);
  assert.equal(evInputEsc.wasStopped, true);
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(actionCalls.length, 0);
});

test('3. modifier combinations (Alt+T, Ctrl+K, Alt+R) are handled by shortcuts and ignored by quickInterval', () => {
  const { shortcuts, quickInterval, actionCalls } = createPipeline();

  const cases = [
    { event: makeEvent({ code: 'KeyT', key: 't', altKey: true }), expectedAction: 'tool.trendLine' },
    { event: makeEvent({ code: 'KeyK', key: 'k', ctrlKey: true }), expectedAction: 'symbol.search' },
    { event: makeEvent({ code: 'KeyR', key: 'r', altKey: true }), expectedAction: 'scale.reset' },
  ];

  for (const { event, expectedAction } of cases) {
    actionCalls.length = 0;
    const scHandled = shortcuts.handleKeyDown(event);
    assert.equal(scHandled, true, `shortcuts should handle ${expectedAction}`);
    assert.equal(event.wasPrevented, true);
    assert.equal(actionCalls.length, 1);
    assert.equal(actionCalls[0].action, expectedAction);

    // quickInterval must also ignore modifier combos (even on fresh un-prevented event)
    const freshModEvent = makeEvent({
      code: event.code,
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
    });
    assert.equal(quickInterval.handleKeyDown(freshModEvent), false);
    assert.equal(quickInterval.isOpen(), false);
  }

  // Also verify Alt+D / Ctrl+H (letters in quickInterval trigger regex) are ignored by quickInterval
  const altD = makeEvent({ code: 'KeyD', key: 'd', altKey: true });
  assert.equal(quickInterval.handleKeyDown(altD), false);
  assert.equal(quickInterval.isOpen(), false);
});

test('4. both modules ignore events during isTextInput, isModalOpen, and isComposing states', () => {
  const { dom, shortcuts, quickInterval, actionCalls, dispatchKeyDown, setModalOpen } = createPipeline();

  // 4a. isTextInput
  const inputTarget = dom.doc.createElement('input');
  inputTarget.setAttribute('type', 'text');
  const textAltT = makeEvent({ code: 'KeyT', key: 't', altKey: true, target: inputTarget });
  const textDigit5 = makeEvent({ code: 'Digit5', key: '5', target: inputTarget });

  assert.equal(shortcuts.handleKeyDown(textAltT), false);
  assert.equal(quickInterval.handleKeyDown(textDigit5), false);
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(actionCalls.length, 0);

  // 4b. isModalOpen
  setModalOpen(true);
  const modalAltT = makeEvent({ code: 'KeyT', key: 't', altKey: true });
  const modalCtrlK = makeEvent({ code: 'KeyK', key: 'k', ctrlKey: true });
  const modalDigit5 = makeEvent({ code: 'Digit5', key: '5' });

  assert.deepEqual(dispatchKeyDown(modalAltT), { source: 'none', handled: false });
  assert.deepEqual(dispatchKeyDown(modalCtrlK), { source: 'none', handled: false });
  assert.deepEqual(dispatchKeyDown(modalDigit5), { source: 'none', handled: false });
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(actionCalls.length, 0);
  setModalOpen(false);

  // 4c. isComposing (IME)
  const imeAltR = makeEvent({ code: 'KeyR', key: 'r', altKey: true, isComposing: true });
  const imeDigit5 = makeEvent({ code: 'Digit5', key: '5', isComposing: true });
  const imeKeyCode229 = makeEvent({ code: 'KeyT', key: 'Process', altKey: true, keyCode: 229 });

  assert.equal(shortcuts.handleKeyDown(imeAltR), false);
  assert.equal(shortcuts.handleKeyDown(imeKeyCode229), false);
  assert.equal(quickInterval.handleKeyDown(imeDigit5), false);
  assert.equal(quickInterval.isOpen(), false);
  assert.equal(actionCalls.length, 0);
});
