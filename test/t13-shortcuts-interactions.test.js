import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutManager } from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';
import { createChartInteractions } from '../src/chart-interactions.js';
import { createShortcutsModal } from '../src/status-ui.js';

function makeKeyEvent(overrides = {}) {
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
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) { this._set.delete(name); return false; }
        this._set.add(name); return true;
      }
      if (force) { this._set.add(name); return true; }
      this._set.delete(name); return false;
    }
    contains(name) {
      return this._set.has(name);
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument = null) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList();
      this.style = {};
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = 0;
      this.value = '';
      this.clientWidth = 800;
      this.clientHeight = 500;
      this._text = '';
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
    set textContent(v) {
      this.children.forEach(c => { c.parentNode = null; });
      this.children = [];
      this._text = String(v ?? '');
    }
    get textContent() {
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set innerHTML(html) {
      this._innerHTML = String(html);
      this.children = [];
      if (this._innerHTML.includes('qi-input')) {
        const preview = new FakeElement('span', this.ownerDocument);
        preview.className = 'qi-preview';
        const input = new FakeElement('input', this.ownerDocument);
        input.className = 'qi-input';
        input.setAttribute('type', 'text');
        const hint = new FakeElement('div', this.ownerDocument);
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
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      if (this.ownerDocument && !child.ownerDocument) child.ownerDocument = this.ownerDocument;
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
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
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c === target || c.contains(target));
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    setSelectionRange() {}
    closest() {
      return null;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
    }
    addEventListener(type, fn, opts) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn, opts) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const set = this.listeners.get(event.type);
      if (!set) return;
      for (const fn of [...set]) fn(event);
    }
    getListenerCount(type) {
      if (type) return this.listeners.get(type)?.size ?? 0;
      let total = 0;
      for (const s of this.listeners.values()) total += s.size;
      return total;
    }
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this._find(el => el.classList.contains(cls));
      }
      const attrMatch = /^([a-z]+)\[([^\]]+)\]$/.exec(sel);
      if (attrMatch) {
        const [, tag, attr] = attrMatch;
        return this._find(el => el.tagName.toLowerCase() === tag && el.attributes.has(attr));
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = node => {
        for (const ch of node.children) {
          if (cls && ch.classList.contains(cls)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    _find(pred) {
      for (const ch of this.children) {
        if (pred(ch)) return ch;
        const found = ch._find(pred);
        if (found) return found;
      }
      return null;
    }
  }

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(winListeners.get(event.type) ?? [])]) fn(event);
    },
    getListenerCount(type) {
      if (type) return winListeners.get(type)?.size ?? 0;
      let total = 0;
      for (const s of winListeners.values()) total += s.size;
      return total;
    },
  };

  const docListeners = new Map();
  const doc = {
    defaultView: win,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    head: null,
    body: null,
    documentElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById() {
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of [...(docListeners.get(event.type) ?? [])]) fn(event);
    },
    getListenerCount(type) {
      if (type) return docListeners.get(type)?.size ?? 0;
      let total = 0;
      for (const s of docListeners.values()) total += s.size;
      return total;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return { doc, win, FakeElement };
}

test('TradingView shortcuts: Home, 0, Alt+Shift+R/L/M and macOS Meta->Ctrl fallback', () => {
  const calls = [];
  const actions = new Proxy({}, {
    get(_t, prop) {
      return () => { calls.push(String(prop)); return true; };
    },
  });
  const mgr = createShortcutManager({ actions });

  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'Home', key: 'Home' })), true);
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'Digit0', key: '0' })), true);
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyR', key: 'R', altKey: true, shiftKey: true })), true);
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyL', key: 'L', altKey: true, shiftKey: true })), true);
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyM', key: 'M', altKey: true, shiftKey: true })), true);
  // macOS Cmd+Z / Cmd+K
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyZ', key: 'z', metaKey: true })), true);
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyK', key: 'k', metaKey: true })), true);

  assert.deepEqual(calls, [
    'scale.reset',
    'scale.reset',
    'tool.rectangle',
    'tool.extendedLine',
    'tool.measure',
    'chart.undo',
    'symbol.search',
  ]);
});

test('shortcuts.js: window blur & visibilitychange release held magnet/snap keys and detach removes all listeners', () => {
  const { doc, win } = createFakeDom();
  const holdEvents = [];
  const actions = createShortcutActions({
    getActiveWidget: () => ({ draw: { magnetMode: () => 'off', setOptions() {}, setSnap() {} } }),
    onHoldMagnet: (active) => holdEvents.push(['magnet', active]),
    onHoldSnap: (active) => holdEvents.push(['snap', active]),
  });

  const mgr = createShortcutManager({ actions, target: doc });
  mgr.attach();

  doc.dispatchEvent(makeKeyEvent({ type: 'keydown', code: 'ControlLeft', key: 'Control', ctrlKey: true }));
  doc.dispatchEvent(makeKeyEvent({ type: 'keydown', code: 'ShiftLeft', key: 'Shift', shiftKey: true }));
  assert.deepEqual(mgr.getHeldKeys().sort(), ['Control', 'Shift']);

  win.dispatchEvent({ type: 'blur' });
  assert.deepEqual(mgr.getHeldKeys(), []);
  assert.equal(holdEvents.some(([k, a]) => k === 'magnet' && a === false), true);
  assert.equal(holdEvents.some(([k, a]) => k === 'snap' && a === false), true);

  // visibilitychange hidden also releases
  doc.dispatchEvent(makeKeyEvent({ type: 'keydown', code: 'MetaLeft', key: 'Meta', metaKey: true }));
  assert.deepEqual(mgr.getHeldKeys(), ['Meta']);
  doc.hidden = true;
  doc.visibilityState = 'hidden';
  doc.dispatchEvent({ type: 'visibilitychange' });
  assert.deepEqual(mgr.getHeldKeys(), []);

  mgr.destroy();
  assert.equal(doc.getListenerCount(), 0);
  assert.equal(win.getListenerCount(), 0);
});

test('shortcuts.js & quick-interval: ignore ARIA textbox and IME keyCode 229', () => {
  const { doc, FakeElement } = createFakeDom();
  const textbox = new FakeElement('div', doc);
  textbox.setAttribute('role', 'textbox');

  const calls = [];
  const mgr = createShortcutManager({
    actions: { 'tool.trendLine': () => calls.push('trendLine') },
  });
  assert.equal(mgr.handleKeyDown(makeKeyEvent({ code: 'KeyT', key: 't', altKey: true, target: textbox })), false);
  assert.deepEqual(calls, []);

  const applied = [];
  const qi = createQuickIntervalPrompt({ doc, onApplyInterval: iv => applied.push(iv) });
  // keyCode 229 during IME composition must not trigger quick interval
  assert.equal(qi.handleKeyDown(makeKeyEvent({ key: '5', code: 'Digit5', keyCode: 229 })), false);
  assert.equal(qi.isOpen(), false);
  qi.destroy();
});

test('chart-interactions: inverted plot-pan, stuck drag guard (buttons=0 / blur), log zoom, and zero-leak destroy', () => {
  const { doc, win } = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const priceState = {
    autoScale: false,
    mode: 1, // logarithmic
    invertScale: true,
    visibleRange: { from: 50, to: 150 },
  };
  const priceScale = {
    options: () => ({ ...priceState }),
    applyOptions(o = {}) { Object.assign(priceState, o); },
    getVisibleRange: () => ({ ...priceState.visibleRange }),
    setVisibleRange(r) { priceState.visibleRange = { from: r.from, to: r.to }; },
  };
  const timeScale = {
    rightOffset: 4,
    getVisibleLogicalRange: () => ({ from: 0, to: 99 }),
  };
  const chart = {
    plotRect: () => ({ left: 0, top: 0, width: 736, height: 460 }),
    primaryPaneIndex: () => 0,
    panes: () => [{ priceScale: () => priceScale }],
    timeScale: () => timeScale,
    primarySeries: () => ({ getData: () => [{ time: 1, close: 100 }], priceScale: () => priceScale }),
  };

  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const ci = createChartInteractions({ chart, container });

    // Logarithmic zoom out repeatedly never hits <= 0
    for (let i = 0; i < 10; i += 1) {
      ci.zoomPrice(0.5, 115);
    }
    const afterZoom = ci.getScaleState().priceRange;
    assert.ok(afterZoom.from > 0 && afterZoom.to > afterZoom.from);

    // Inverted plot-pan fallback: dragging down (dy > 0) decreases price range when inverted=true
    const beforePan = { ...priceScale.getVisibleRange() };
    container.dispatchEvent({
      type: 'pointerdown', button: 0, pointerId: 1, clientX: 200, clientY: 200, target: container,
      preventDefault() {}, stopPropagation() {},
    });
    container.dispatchEvent({
      type: 'pointermove', pointerId: 1, buttons: 1, clientX: 200, clientY: 250,
      preventDefault() {}, stopPropagation() {},
    });
    const afterPan = priceScale.getVisibleRange();
    assert.ok(afterPan.from < beforePan.from, 'inverted plot-pan dy>0 should shift range down');

    // Moving with buttons=0 clears dragState so subsequent move is ignored
    container.dispatchEvent({
      type: 'pointermove', pointerId: 1, buttons: 0, clientX: 200, clientY: 300,
      preventDefault() {}, stopPropagation() {},
    });
    const afterRelease = { ...priceScale.getVisibleRange() };
    container.dispatchEvent({
      type: 'pointermove', pointerId: 1, buttons: 1, clientX: 200, clientY: 350,
      preventDefault() {}, stopPropagation() {},
    });
    assert.deepEqual(priceScale.getVisibleRange(), afterRelease);

    // Wheel with deltaY=0 does not zoom
    const beforeWheel = { ...priceScale.getVisibleRange() };
    container.dispatchEvent({
      type: 'wheel', ctrlKey: true, deltaY: 0, clientX: 200, clientY: 200,
      preventDefault() {}, stopPropagation() {},
    });
    assert.deepEqual(priceScale.getVisibleRange(), beforeWheel);

    ci.destroy();
    assert.equal(container.getListenerCount(), 0);
    assert.equal(doc.getListenerCount(), 0);
    assert.equal(win.getListenerCount(), 0);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('status-ui createShortcutsModal: destroy removes all DOM listeners cleanly', () => {
  const { doc } = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const modal = createShortcutsModal(host);
  modal.open();
  assert.equal(doc.getListenerCount('keydown'), 1);

  const backdrop = host.children[0];
  assert.ok(backdrop.getListenerCount('click') >= 1);

  modal.destroy();
  assert.equal(doc.getListenerCount('keydown'), 0);
  assert.equal(backdrop.getListenerCount('click'), 0);
});
