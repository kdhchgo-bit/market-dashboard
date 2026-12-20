import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HEATMAP_SETTINGS_KEY,
  DEFAULT_HEATMAP_SETTINGS,
  loadHeatmapSettings,
  saveHeatmapSettings,
  mountHeatmapControls,
} from '../src/heatmap-controls.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function createFakeDom() {
  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }

    _syncFromAttr(value) {
      this._set = new Set(String(value || '').split(/\s+/).filter(Boolean));
    }

    add(...names) {
      for (const n of names) {
        if (n) this._set.add(n);
      }
    }

    remove(...names) {
      for (const n of names) this._set.delete(n);
    }

    contains(name) {
      return this._set.has(name);
    }

    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.classList = new FakeClassList(this);
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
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

    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const ev = { target: this, currentTarget: this, ...event };
      for (const fn of [...(this.listeners.get(ev.type) || [])]) {
        fn.call(this, ev);
      }
      return true;
    }

    _walk(predicate, out = []) {
      for (const child of this.children) {
        if (predicate(child)) out.push(child);
        child._walk(predicate, out);
      }
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    querySelectorAll(selector) {
      return this._walk((el) => matchesSimple(el, selector));
    }
  }

  function matchesSimple(el, selector) {
    const sel = selector.trim();
    if (sel.startsWith('.')) {
      return el.classList.contains(sel.slice(1));
    }
    const tagAttr = /^([a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (tagAttr) {
      const [, tag, attr, val] = tagAttr;
      if (el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      return val === undefined || el.getAttribute(attr) === val;
    }
    const attrOnly = /^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/.exec(sel);
    if (attrOnly) {
      return el.getAttribute(attrOnly[1]) === attrOnly[2];
    }
    return el.tagName === sel.toUpperCase();
  }

  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  return doc;
}

test('loadHeatmapSettings returns defaults when storage is empty, invalid, or throws', () => {
  assert.deepEqual(loadHeatmapSettings(null), DEFAULT_HEATMAP_SETTINGS);
  assert.deepEqual(loadHeatmapSettings(createFakeStorage()), {
    gamma: 0.85,
    gain: 1.0,
    showBubbles: true,
    bubbleMinVol: 0,
    showLadder: true,
    showSubpanel: true,
  });

  const corrupt = createFakeStorage({ [HEATMAP_SETTINGS_KEY]: '{not-json' });
  assert.deepEqual(loadHeatmapSettings(corrupt), DEFAULT_HEATMAP_SETTINGS);

  const nonObject = createFakeStorage({ [HEATMAP_SETTINGS_KEY]: 'null' });
  assert.deepEqual(loadHeatmapSettings(nonObject), DEFAULT_HEATMAP_SETTINGS);

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
  };
  assert.deepEqual(loadHeatmapSettings(throwingStorage), DEFAULT_HEATMAP_SETTINGS);
});

test('saveHeatmapSettings normalizes and persists under market-desk-heatmap-settings-v1', () => {
  const storage = createFakeStorage();
  const saved = saveHeatmapSettings(
    {
      gamma: 1.4,
      gain: 2.2,
      showBubbles: false,
      bubbleMinVol: 25,
      showLadder: false,
      showSubpanel: false,
    },
    storage,
  );

  assert.deepEqual(saved, {
    gamma: 1.4,
    gain: 2.2,
    showBubbles: false,
    bubbleMinVol: 25,
    showLadder: false,
    showSubpanel: false,
  });

  const raw = storage.getItem(HEATMAP_SETTINGS_KEY);
  assert.ok(raw, 'settings should be stored under HEATMAP_SETTINGS_KEY');
  assert.deepEqual(loadHeatmapSettings(storage), saved);

  // Out-of-range / invalid values are clamped or defaulted
  const clamped = saveHeatmapSettings(
    {
      gamma: 99,
      gain: -5,
      showBubbles: 'yes',
      bubbleMinVol: -10,
    },
    storage,
  );
  assert.equal(clamped.gamma, 3.0);
  assert.equal(clamped.gain, 0.1);
  assert.equal(clamped.showBubbles, true);
  assert.equal(clamped.bubbleMinVol, 0);
});

test('mountHeatmapControls injects <style> matching heatmap-controls.css and cleans up on destroy', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const cssFile = readFileSync(join(ROOT_DIR, 'src/heatmap-controls.css'), 'utf8').trim();
  const storage = createFakeStorage();

  const h1 = mountHeatmapControls(container, { storage });
  const styles1 = doc.head.querySelectorAll('style[data-heatmap-controls-style]');
  assert.equal(styles1.length, 1);
  assert.equal(styles1[0].textContent.trim(), cssFile);
  assert.equal(styles1[0].getAttribute('data-heatmap-controls-style'), '1');

  const container2 = doc.createElement('div');
  doc.body.appendChild(container2);
  const h2 = mountHeatmapControls(container2, { storage });
  assert.equal(doc.head.querySelectorAll('style[data-heatmap-controls-style]').length, 1);
  assert.equal(styles1[0].getAttribute('data-heatmap-controls-style'), '2');

  h1.destroy();
  assert.equal(doc.head.querySelectorAll('style[data-heatmap-controls-style]').length, 1);
  assert.equal(styles1[0].getAttribute('data-heatmap-controls-style'), '1');

  h2.destroy();
  assert.equal(doc.head.querySelectorAll('style[data-heatmap-controls-style]').length, 0);

  // Idempotent destroy
  h2.destroy();
});

test('mountHeatmapControls renders sliders/checkboxes, emits onChange, persists, and toggles visibility', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const events = [];

  const ctrl = mountHeatmapControls(container, {
    storage,
    onChange(next) {
      events.push(next);
    },
  });

  assert.equal(ctrl.isVisible(), true);
  const root = container.querySelector('.heatmap-controls');
  assert.ok(root, 'root .heatmap-controls must be mounted');

  const gainInput = root.querySelector('[data-setting="gain"]');
  const gammaInput = root.querySelector('[data-setting="gamma"]');
  const bubblesInput = root.querySelector('[data-setting="showBubbles"]');
  const ladderInput = root.querySelector('[data-setting="showLadder"]');
  const gainVal = root.querySelector('[data-value-for="gain"]');
  const gammaVal = root.querySelector('[data-value-for="gamma"]');

  assert.equal(gainInput.value, '1');
  assert.equal(gainVal.textContent, '1.0');
  assert.equal(gammaInput.value, '0.85');
  assert.equal(gammaVal.textContent, '0.85');
  assert.equal(bubblesInput.checked, true);
  assert.equal(ladderInput.checked, true);

  // Adjust gain slider
  gainInput.value = '1.8';
  gainInput.dispatchEvent({ type: 'input' });
  assert.equal(gainVal.textContent, '1.8');
  assert.equal(events.length, 1);
  assert.equal(events[0].gain, 1.8);
  assert.equal(loadHeatmapSettings(storage).gain, 1.8);

  // Adjust gamma slider
  gammaInput.value = '1.25';
  gammaInput.dispatchEvent({ type: 'input' });
  assert.equal(gammaVal.textContent, '1.25');
  assert.equal(events.length, 2);
  assert.equal(events[1].gamma, 1.25);

  // Toggle checkboxes
  bubblesInput.checked = false;
  bubblesInput.dispatchEvent({ type: 'change' });
  assert.equal(events.length, 3);
  assert.equal(events[2].showBubbles, false);

  ladderInput.checked = false;
  ladderInput.dispatchEvent({ type: 'change' });
  assert.equal(events.length, 4);
  assert.equal(events[3].showLadder, false);
  assert.equal(loadHeatmapSettings(storage).showLadder, false);

  // Notice slot
  const noticeEl = root.querySelector('.hc-notice');
  assert.equal(noticeEl.hidden, true);

  ctrl.setNotice('지금부터 이력이 쌓입니다(약 1분 뒤 선명해집니다)');
  assert.equal(noticeEl.hidden, false);
  assert.equal(noticeEl.textContent, '지금부터 이력이 쌓입니다(약 1분 뒤 선명해집니다)');

  ctrl.setNotice('08:53부터 수집됨');
  assert.equal(noticeEl.hidden, false);
  assert.equal(noticeEl.textContent, '08:53부터 수집됨');

  ctrl.setNotice('');
  assert.equal(noticeEl.hidden, true);
  assert.equal(noticeEl.textContent, '');

  // show() / hide()
  ctrl.hide();
  assert.equal(ctrl.isVisible(), false);
  assert.equal(root.hidden, true);

  ctrl.show();
  assert.equal(ctrl.isVisible(), true);
  assert.equal(root.hidden, false);

  // destroy() removes element and stops listening
  ctrl.destroy();
  assert.equal(container.querySelector('.heatmap-controls'), null);
  assert.equal(ctrl.isVisible(), false);
  gainInput.value = '2.5';
  gainInput.dispatchEvent({ type: 'input' });
  assert.equal(events.length, 4);
});

test('mountHeatmapControls returns safe noop handle when container is missing', () => {
  const handle = mountHeatmapControls(null);
  assert.equal(handle.isVisible(), false);
  handle.show();
  handle.hide();
  handle.setNotice('08:53부터 수집됨');
  assert.deepEqual(handle.getSettings(), DEFAULT_HEATMAP_SETTINGS);
  handle.destroy();
});
