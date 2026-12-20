import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_HEATMAP_SETTINGS,
  HEATMAP_SETTINGS_KEY,
  normalizeHeatmapSettings,
  loadHeatmapSettings,
  saveHeatmapSettings,
  openHeatmapSettingsDialog,
} from '../src/heatmap-settings.js';

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor() {
      this._set = new Set();
    }
    _syncFromAttr(value) {
      this._set = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
    }
    toggle(name, force) {
      if (force === undefined) {
        if (this._set.has(name)) {
          this._set.delete(name);
          return false;
        }
        this._set.add(name);
        return true;
      }
      if (force) this._set.add(name);
      else this._set.delete(name);
      return Boolean(force);
    }
    contains(name) {
      return this._set.has(name);
    }
    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeNode {
    constructor(ownerDocument) {
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }
  }

  class FakeTextNode extends FakeNode {
    constructor(text, ownerDocument) {
      super(ownerDocument);
      this.nodeType = 3;
      this._text = String(text ?? '');
    }
    get textContent() {
      return this._text;
    }
    set textContent(val) {
      this._text = val == null ? '' : String(val);
    }
  }

  class FakeElement extends FakeNode {
    constructor(tagName, ownerDocument) {
      super(ownerDocument);
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.attributes = new Map();
      this.classList = new FakeClassList();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.focused = false;
    }

    get id() {
      return this.getAttribute('id') || '';
    }
    set id(val) {
      this.setAttribute('id', val);
    }

    get type() {
      return this.getAttribute('type') || '';
    }
    set type(val) {
      this.setAttribute('type', val);
    }

    get className() {
      return this.classList.toString();
    }
    set className(val) {
      this.classList._syncFromAttr(val);
      this.attributes.set('class', String(val || ''));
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
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.classList._syncFromAttr(str);
      if (name === 'value') this.value = str;
      if (name === 'hidden') this.hidden = true;
      if (name.startsWith('data-')) {
        const camel = name
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          this.appendChild(new FakeTextNode(n, this.ownerDocument));
        } else if (n) {
          this.appendChild(n);
        }
      }
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    contains(target) {
      if (this === target) return true;
      return this.children.some((c) => (typeof c.contains === 'function' ? c.contains(target) : c === target));
    }

    focus() {
      this.focused = true;
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }

    click() {
      this.dispatchEvent({ type: 'click', bubbles: true });
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const ev = {
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {
          this._stopped = true;
        },
        ...event,
      };
      let node = this;
      while (node) {
        ev.currentTarget = node;
        for (const fn of [...(node.listeners?.get(ev.type) || [])]) {
          fn.call(node, ev);
        }
        if (!ev.bubbles || ev._stopped) break;
        node = node.parentNode || (node === this.ownerDocument?.body ? this.ownerDocument : null);
      }
      return true;
    }

    _walk(predicate, out = []) {
      for (const child of this.children) {
        if (child.nodeType === 1) {
          if (predicate(child)) out.push(child);
          child._walk(predicate, out);
        }
      }
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
      const parts = String(selector)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return this._walk((el) => parts.some((part) => matchesSimple(el, part)));
    }
  }

  function matchesSimple(el, selector) {
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
    }
    const tagAttr = /^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (tagAttr) {
      const [, tag, attr, val] = tagAttr;
      if (el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      return val === undefined || el.getAttribute(attr) === val;
    }
    const attrOnly = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attrOnly) {
      const [, attr, val] = attrOnly;
      if (!el.hasAttribute(attr)) return false;
      return val === undefined || el.getAttribute(attr) === val;
    }
    return el.tagName === selector.toUpperCase();
  }

  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text, doc);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const ev = {
        target: doc.body,
        currentTarget: doc,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(docListeners.get(ev.type) || [])]) {
        fn.call(doc, ev);
      }
      return true;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

function isTabActive(btn) {
  return (
    btn.getAttribute('aria-selected') === 'true'
    || btn.classList.contains('active')
    || btn.classList.contains('is-active')
  );
}

test('normalizeHeatmapSettings returns defaults for empty/invalid inputs and clamps out-of-range values', () => {
  assert.deepEqual(normalizeHeatmapSettings(), DEFAULT_HEATMAP_SETTINGS);
  assert.deepEqual(normalizeHeatmapSettings(null), DEFAULT_HEATMAP_SETTINGS);
  assert.deepEqual(normalizeHeatmapSettings([]), DEFAULT_HEATMAP_SETTINGS);
  assert.deepEqual(normalizeHeatmapSettings('invalid'), DEFAULT_HEATMAP_SETTINGS);

  const clamped = normalizeHeatmapSettings({
    gamma: 99,
    gain: -5,
    showBubbles: 'yes',
    bubbleMinVol: -10,
    showLadder: false,
  });
  assert.equal(clamped.gamma, 2.5);
  assert.equal(clamped.gain, 0.2);
  assert.equal(clamped.showBubbles, true);
  assert.equal(clamped.bubbleMinVol, 0);
  assert.equal(clamped.showLadder, false);
});

test('loadHeatmapSettings and saveHeatmapSettings roundtrip through storage', () => {
  const storage = createFakeStorage();
  assert.deepEqual(loadHeatmapSettings(storage), DEFAULT_HEATMAP_SETTINGS);

  const custom = {
    ...DEFAULT_HEATMAP_SETTINGS,
    gamma: 1.45,
    gain: 2.1,
    showBubbles: false,
    bubbleMinVol: 25,
    showLadder: false,
    showSubpanel: false,
  };
  const saved = saveHeatmapSettings(custom, storage);
  assert.equal(saved.gamma, 1.45);
  assert.equal(saved.gain, 2.1);
  assert.equal(saved.showBubbles, false);
  assert.equal(saved.bubbleMinVol, 25);
  assert.equal(saved.showLadder, false);
  assert.equal(saved.showSubpanel, false);

  assert.ok(storage.getItem(HEATMAP_SETTINGS_KEY));
  assert.deepEqual(loadHeatmapSettings(storage), saved);

  const corrupt = createFakeStorage({ [HEATMAP_SETTINGS_KEY]: '{broken-json' });
  assert.deepEqual(loadHeatmapSettings(corrupt), DEFAULT_HEATMAP_SETTINGS);
});

test('openHeatmapSettingsDialog supports 3-tab switching (입력/스타일/표시)', () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const dialog = openHeatmapSettingsDialog({
    settings: { ...DEFAULT_HEATMAP_SETTINGS },
    doc,
    host,
  });

  const tabs = host.querySelectorAll('button[role="tab"], [role="tab"]');
  const findTab = (label) =>
    tabs.find((el) => el.textContent.trim().includes(label))
    || host.querySelectorAll('button').find((el) => el.textContent.trim().includes(label));

  const inputTab = findTab('입력');
  const styleTab = findTab('스타일');
  const displayTab = findTab('표시');

  assert.ok(inputTab, '입력 tab must exist');
  assert.ok(styleTab, '스타일 tab must exist');
  assert.ok(displayTab, '표시 tab must exist');

  assert.equal(isTabActive(inputTab), true);
  assert.equal(isTabActive(styleTab), false);
  assert.equal(isTabActive(displayTab), false);

  const panels = host.querySelectorAll('[role="tabpanel"]');
  if (panels.length === 3) {
    assert.equal(panels[0].hidden, false);
    assert.equal(panels[1].hidden, true);
    assert.equal(panels[2].hidden, true);
  }

  styleTab.click();
  assert.equal(isTabActive(inputTab), false);
  assert.equal(isTabActive(styleTab), true);
  assert.equal(isTabActive(displayTab), false);
  if (panels.length === 3) {
    assert.equal(panels[0].hidden, true);
    assert.equal(panels[1].hidden, false);
    assert.equal(panels[2].hidden, true);
  }

  displayTab.click();
  assert.equal(isTabActive(inputTab), false);
  assert.equal(isTabActive(styleTab), false);
  assert.equal(isTabActive(displayTab), true);
  if (panels.length === 3) {
    assert.equal(panels[0].hidden, true);
    assert.equal(panels[1].hidden, true);
    assert.equal(panels[2].hidden, false);
  }

  dialog?.close?.();
});

test('openHeatmapSettingsDialog emits live onChange, resets via 기본값, and closes on Escape', () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const changes = [];
  const dialog = openHeatmapSettingsDialog({
    settings: {
      ...DEFAULT_HEATMAP_SETTINGS,
      gain: 1.9,
      gamma: 1.5,
      showBubbles: false,
    },
    onChange(next) {
      changes.push(next);
    },
    doc,
    host,
  });

  // Live onChange when a setting control changes
  const checkboxes = host.querySelectorAll('input[type="checkbox"]');
  const rangeOrNumber = host.querySelectorAll('input[type="range"], input[type="number"]');
  const targetInput = checkboxes[0] || rangeOrNumber[0];
  assert.ok(targetInput, 'at least one setting input should be rendered');

  if (targetInput.type === 'checkbox') {
    targetInput.checked = !targetInput.checked;
    targetInput.dispatchEvent({ type: 'change', bubbles: true });
  } else {
    targetInput.value = '1.2';
    targetInput.dispatchEvent({ type: 'input', bubbles: true });
  }
  assert.ok(changes.length >= 1, 'live onChange should fire on input/change');

  // 기본값 reset button
  const resetBtn = host
    .querySelectorAll('button')
    .find((btn) => btn.textContent.includes('기본값'));
  assert.ok(resetBtn, '기본값 reset button must exist');
  resetBtn.click();

  const lastChange = changes[changes.length - 1];
  assert.deepEqual(lastChange, DEFAULT_HEATMAP_SETTINGS);

  // Escape closes dialog
  assert.ok(host.children.length > 0, 'dialog should be mounted before Escape');
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(host.children.length, 0, 'dialog should unmount on Escape');

  // Idempotent close
  dialog?.close?.();
});
