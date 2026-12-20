import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_KEY,
  FOOTPRINT_SUMMARY_ROW_OPTIONS,
  createFootprintSettingsController,
  loadFootprintSettings,
} from '../src/footprint-settings.js';
import { createFootprintRowBar } from '../src/footprint-view.js';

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
  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this._textContent = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.focused = false;
      this.style = {};
      this.dataset = {};
    }

    get className() {
      return this.attributes.get('class') ?? '';
    }

    set className(val) {
      this.attributes.set('class', String(val || ''));
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'hidden') this.hidden = true;
      if (name === 'value') this.value = str;
      if (name.startsWith('data-')) {
        const key = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[key] = str;
      }
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
    }

    focus() {
      this.focused = true;
      this.ownerDocument.activeElement = this;
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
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
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    addEventListener(type, handler) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(handler);
    }

    removeEventListener(type, handler) {
      this.listeners.get(type)?.delete(handler);
    }

    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      evt.target ??= this;
      const handlers = this.listeners.get(evt.type);
      if (handlers) {
        for (const fn of [...handlers]) fn(evt);
      }
      return true;
    }

    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el, selector) {
    const attrMatch = selector.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      if (val !== undefined && el.getAttribute(attr) !== val) return false;
      return true;
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return el.className.split(/\s+/).includes(cls);
    }
    return el.tagName === selector.toUpperCase();
  }

  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    documentElement: null,
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    addEventListener(type, handler) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(handler);
    },
    removeEventListener(type, handler) {
      docListeners.get(type)?.delete(handler);
    },
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : event;
      const handlers = docListeners.get(evt.type);
      if (handlers) {
        for (const fn of [...handlers]) fn(evt);
      }
      return true;
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

test('X03-1: footprint settings dialog matches heatmap header/tabs/footer structure and switches tabs via click and keyboard', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const ctrl = createFootprintSettingsController({
    container,
    storage: null,
    locale: 'ko',
  });

  const root = ctrl.element;
  const header = root.querySelector('.fp-settings-header');
  const footer = root.querySelector('.fp-settings-footer');
  const tabList = root.querySelector('[role="tablist"]');
  assert.ok(header, 'header must exist');
  assert.ok(footer, 'footer must exist');
  assert.ok(tabList, 'tablist must exist');

  // Header contains title + close button only; reset is in footer left
  assert.equal(header.querySelector('button[data-action="close"]')?.textContent, '×');
  assert.equal(header.querySelector('button[data-action="reset"]'), null);
  assert.equal(footer.querySelector('button[data-action="reset"]')?.textContent, '기본값');
  assert.equal(footer.querySelector('button[data-action="cancel"]')?.textContent, '취소');
  assert.equal(footer.querySelector('button[data-action="confirm"]')?.textContent, '확인');

  // 3 tabs: 입력 / 스타일 / 표시
  const tabs = tabList.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 3);
  assert.deepEqual(tabs.map((t) => t.textContent), ['입력', '스타일', '표시']);
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[1].getAttribute('aria-selected'), 'false');
  assert.equal(tabs[2].getAttribute('aria-selected'), 'false');

  const inputsSec = root.querySelector('section[data-section="inputs"]');
  const styleSec = root.querySelector('section[data-section="style"]');
  const summarySec = root.querySelector('section[data-section="summary-rows"]');
  assert.equal(inputsSec.hidden, false);
  assert.equal(styleSec.hidden, true);
  assert.equal(summarySec.hidden, true);

  // Click tab 2 -> Style panel shown
  tabs[1].click();
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(inputsSec.hidden, true);
  assert.equal(styleSec.hidden, false);
  assert.equal(summarySec.hidden, true);

  // Keyboard ArrowRight -> Display (Summary Rows) panel shown and focused
  tabs[1].dispatchEvent({ type: 'keydown', key: 'ArrowRight', preventDefault() {} });
  assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[2].focused, true);
  assert.equal(summarySec.hidden, false);

  // Keyboard Home -> back to Inputs
  tabs[2].dispatchEvent({ type: 'keydown', key: 'Home', preventDefault() {} });
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');
  assert.equal(inputsSec.hidden, false);

  // Programmatic switchTab API
  ctrl.switchTab('style');
  assert.equal(styleSec.hidden, false);

  ctrl.destroy();
});

test('X03-2: cancel reverts edits made since open() while confirm preserves them and storage key stays intact', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const storage = createFakeStorage();
  const changes = [];
  let closes = 0;

  const ctrl = createFootprintSettingsController({
    container,
    storage,
    locale: 'ko',
    initialSettings: { displayMode: 'bidask', cellStyle: 'profile' },
    onChange: (next) => changes.push(next),
    onClose: () => { closes += 1; },
  });

  ctrl.open();
  const displaySelect = ctrl.element.querySelector('select[name="displayMode"]');
  displaySelect.value = 'delta';
  displaySelect.dispatchEvent('change');
  assert.equal(ctrl.getSettings().displayMode, 'delta');
  assert.equal(loadFootprintSettings(storage).displayMode, 'delta');

  // Cancel reverts back to 'bidask'
  ctrl.element.querySelector('button[data-action="cancel"]').click();
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closes, 1);
  assert.equal(ctrl.getSettings().displayMode, 'bidask');
  assert.equal(loadFootprintSettings(storage).displayMode, 'bidask');
  assert.equal(changes.at(-1).displayMode, 'bidask');
  assert.ok(storage.getItem(FOOTPRINT_SETTINGS_KEY));

  // Re-open, edit, and Confirm -> keeps 'volume'
  ctrl.open();
  displaySelect.value = 'volume';
  displaySelect.dispatchEvent('change');
  ctrl.element.querySelector('button[data-action="confirm"]').click();
  assert.equal(ctrl.isOpen(), false);
  assert.equal(closes, 2);
  assert.equal(ctrl.getSettings().displayMode, 'volume');
  assert.equal(loadFootprintSettings(storage).displayMode, 'volume');

  ctrl.destroy();
});

test('X03-3: long estimate explanation is collapsed by default behind a help toggle and summary row quick actions work', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const ctrl = createFootprintSettingsController({
    container,
    storage: null,
    locale: 'ko',
  });

  const helpToggle = ctrl.element.querySelector('[data-fp-estimate-help-toggle="1"]');
  const hintEl = ctrl.element.querySelector('[data-fp-estimate-hint="1"]');
  assert.ok(helpToggle, 'estimate help toggle button must exist');
  assert.ok(hintEl, 'estimate hint element must exist');
  assert.equal(helpToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(hintEl.hidden, true);

  helpToggle.click();
  assert.equal(helpToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(hintEl.hidden, false);

  helpToggle.click();
  assert.equal(helpToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(hintEl.hidden, true);

  // Summary row count + select all / hide all
  const countEl = ctrl.element.querySelector('[data-fp-summary-count]');
  assert.equal(countEl.textContent, `${DEFAULT_FOOTPRINT_SETTINGS.summaryRows.length} / ${FOOTPRINT_SUMMARY_ROW_OPTIONS.length}`);

  ctrl.element.querySelector('button[data-summary-action="all"]').click();
  assert.equal(ctrl.getSettings().summaryRows.length, FOOTPRINT_SUMMARY_ROW_OPTIONS.length);
  assert.equal(countEl.textContent, `${FOOTPRINT_SUMMARY_ROW_OPTIONS.length} / ${FOOTPRINT_SUMMARY_ROW_OPTIONS.length}`);

  ctrl.element.querySelector('button[data-summary-action="none"]').click();
  assert.deepEqual(ctrl.getSettings().summaryRows, []);
  assert.equal(countEl.textContent, `0 / ${FOOTPRINT_SUMMARY_ROW_OPTIONS.length}`);

  ctrl.destroy();
});

test('X03-4: top footprint row bar uses theme tokens (light-theme safe) and focus-visible styles while preserving layout contracts', () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const bar = createFootprintRowBar({ container, docked: true });
  bar.setVisible(true);

  const styleEl = doc.head.querySelector('style[data-footprint-row-bar-style]');
  assert.ok(styleEl, 'row bar style tag must be injected');
  const css = styleEl.textContent;

  assert.ok(css.includes('.fp-row-bar.fp-row-bar--docked'));
  assert.ok(css.includes('top: 48px;'));
  assert.ok(css.includes(':focus-visible'), 'row bar controls must expose focus-visible outlines');
  assert.equal(css.includes('rgba(15, 20, 30, 0.72)'), false, 'must not hardcode dark-only font group background');
  assert.equal(css.includes('#e0f2fe'), false, 'must not hardcode light-theme-unreadable vzoom text color');
  assert.ok(css.includes('var(--panel'), 'must use theme panel token');
  assert.ok(css.includes('var(--surface'), 'must use theme surface token');
  assert.ok(css.includes('var(--accent-text'), 'vzoom button must use theme accent-text token');

  bar.destroy();
});
