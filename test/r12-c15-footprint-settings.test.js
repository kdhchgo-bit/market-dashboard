import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FOOTPRINT_SETTINGS,
  FOOTPRINT_SETTINGS_LABELS,
  createFootprintSettingsController,
} from '../src/footprint-settings.js';

function createBubblingDom() {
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
      this.scrollTop = 0;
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

    focus() {
      this.ownerDocument.activeElement = this;
    }

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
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
      const evt = typeof event === 'string' ? { type: event } : { ...event };
      evt.target ??= this;
      let stopped = false;
      const origStop = evt.stopPropagation;
      evt.stopPropagation = () => {
        stopped = true;
        origStop?.();
      };
      evt.preventDefault ??= () => {};
      let cur = this;
      while (cur && !stopped) {
        const handlers = cur.listeners.get(evt.type);
        if (handlers) {
          for (const fn of [...handlers]) fn(evt);
        }
        cur = cur.parentNode;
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
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) return parts.some((p) => matchesSelector(el, p));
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
    addEventListener(type, handler, capture = false) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add({ handler, capture: Boolean(capture) });
    },
    removeEventListener(type, handler) {
      const set = docListeners.get(type);
      if (!set) return;
      for (const entry of set) {
        if (entry.handler === handler) set.delete(entry);
      }
    },
    dispatchEvent(event) {
      const evt = typeof event === 'string' ? { type: event } : { ...event };
      evt.preventDefault ??= () => {};
      evt.stopPropagation ??= () => {};
      for (const entry of [...(docListeners.get(evt.type) ?? [])]) {
        entry.handler(evt);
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

test('R12-c15: Korean UI labels localize aggregation periods, avoid technical jargon, and update row-size hint', () => {
  const doc = createBubblingDom();
  const ctrl = createFootprintSettingsController({
    container: doc.body,
    storage: null,
    locale: 'ko',
  });

  const aggOptions = ctrl.element
    .querySelector('select[name="aggPeriodSec"]')
    .querySelectorAll('option')
    .map((o) => o.textContent);
  assert.deepEqual(aggOptions, ['차트 주기', '1분', '5분', '15분', '1시간']);

  assert.equal(FOOTPRINT_SETTINGS_LABELS.ko.estimateHint.includes('kline'), false);
  assert.match(FOOTPRINT_SETTINGS_LABELS.ko.estimateHint, /흐린 점선 봉/);
  assert.match(FOOTPRINT_SETTINGS_LABELS.ko.estimateHint, /추정/);
  assert.equal(FOOTPRINT_SETTINGS_LABELS.ko.displayModes.bidask, '매도 × 매수');
  assert.equal(FOOTPRINT_SETTINGS_LABELS.ko.cellStyles.profile, '프로파일');

  const rowSizeSelect = ctrl.element.querySelector('select[name="rowSizeMode"]');
  const rowSizeHint = ctrl.element.querySelector('[data-fp-row-size-hint="1"]');
  assert.ok(rowSizeHint);
  assert.equal(rowSizeHint.textContent, FOOTPRINT_SETTINGS_LABELS.ko.rowSizeModeHints.auto);

  rowSizeSelect.value = 'count';
  rowSizeSelect.dispatchEvent('change');
  assert.equal(rowSizeHint.textContent, FOOTPRINT_SETTINGS_LABELS.ko.rowSizeModeHints.count);

  ctrl.destroy();
});

test('R12-c15: disabled controls show clear Korean reason messages when parent toggles are off', () => {
  const doc = createBubblingDom();
  const ctrl = createFootprintSettingsController({
    container: doc.body,
    storage: null,
    locale: 'ko',
  });

  const pocReason = ctrl.element.querySelector('[data-fp-disabled-reason="poc"]');
  const vaReason = ctrl.element.querySelector('[data-fp-disabled-reason="valueArea"]');
  const estReason = ctrl.element.querySelector('[data-fp-disabled-reason="estimate"]');
  assert.equal(pocReason.hidden, true);
  assert.equal(vaReason.hidden, true);
  assert.equal(estReason.hidden, true);

  const showPoc = ctrl.element.querySelector('input[name="showPoc"]');
  showPoc.checked = false;
  showPoc.dispatchEvent('change');
  assert.equal(pocReason.hidden, false);
  assert.match(pocReason.textContent, /POC 표시/);

  const showVa = ctrl.element.querySelector('input[name="showValueArea"]');
  showVa.checked = false;
  showVa.dispatchEvent('change');
  assert.equal(vaReason.hidden, false);
  assert.match(vaReason.textContent, /값 영역 표시/);

  const showEst = ctrl.element.querySelector('input[name="showEstimate"]');
  showEst.checked = false;
  showEst.dispatchEvent('change');
  assert.equal(estReason.hidden, false);
  assert.match(estReason.textContent, /추정/);

  // Re-enabling hides the reason again
  showPoc.checked = true;
  showPoc.dispatchEvent('change');
  assert.equal(pocReason.hidden, true);

  ctrl.destroy();
});

test('R12-c15: empty summary state, numeric validation, storage failure notice, and reset feedback work properly', () => {
  const doc = createBubblingDom();
  let failStorage = false;
  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => {
      if (failStorage) throw new Error('QuotaExceededError');
      backing.set(k, String(v));
    },
  };

  const ctrl = createFootprintSettingsController({
    container: doc.body,
    storage,
    locale: 'ko',
  });
  ctrl.open();

  const emptyNote = ctrl.element.querySelector('[data-fp-summary-empty="1"]');
  const validationEl = ctrl.element.querySelector('[data-fp-validation="1"]');
  assert.equal(emptyNote.hidden, true);
  assert.equal(validationEl.hidden, true);

  // Empty summary rows shows actionable empty state
  ctrl.element.querySelector('button[data-summary-action="none"]').click();
  assert.equal(emptyNote.hidden, false);
  assert.match(emptyNote.textContent, /전체 선택/);

  ctrl.element.querySelector('button[data-summary-action="all"]').click();
  assert.equal(emptyNote.hidden, true);

  // Out-of-range Value Area % input clamps and displays validation message (Enter also commits)
  const vaInput = ctrl.element.querySelector('input[name="valueAreaPercent"]');
  vaInput.value = '150';
  vaInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  assert.equal(ctrl.getSettings().valueAreaPercent, 0.99);
  assert.equal(vaInput.value, '99');
  assert.equal(validationEl.hidden, false);
  assert.match(validationEl.textContent, /10~99/);

  // Invalid non-numeric input reverts and displays error notice
  vaInput.value = 'abc';
  vaInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().valueAreaPercent, 0.99);
  assert.equal(validationEl.hidden, false);
  assert.equal(validationEl.className.includes('is-error'), true);
  assert.match(validationEl.textContent, /올바른 숫자/);

  // Tab switch clears validation notice
  ctrl.element.querySelector('button[data-tab="inputs"]').click();
  assert.equal(validationEl.hidden, true);

  // Storage write failure displays non-blocking error notice
  failStorage = true;
  const minTrade = ctrl.element.querySelector('input[name="minTradeSize"]');
  minTrade.value = '5';
  minTrade.dispatchEvent('change');
  assert.equal(validationEl.hidden, false);
  assert.equal(validationEl.className.includes('is-error'), true);
  assert.match(validationEl.textContent, /저장 공간/);

  // Reset restores defaults and shows info notice when storage succeeds
  failStorage = false;
  ctrl.element.querySelector('button[data-action="reset"]').click();
  assert.deepEqual(ctrl.getSettings(), DEFAULT_FOOTPRINT_SETTINGS);
  assert.equal(validationEl.hidden, false);
  assert.equal(validationEl.className.includes('is-info'), true);
  assert.match(validationEl.textContent, /기본값으로 복원/);

  ctrl.destroy();
});

test('R12-c15: tab ArrowRight does not double-step on bubbling DOM, and CSS meets light theme & control height rules', () => {
  const doc = createBubblingDom();
  const ctrl = createFootprintSettingsController({
    container: doc.body,
    storage: null,
    locale: 'ko',
  });
  ctrl.open();

  const tabs = ctrl.element.querySelectorAll('[role="tab"]');
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true');

  // Dispatching ArrowRight on tab[0] with bubbling to tabBar must advance only once -> tab[1]
  tabs[0].dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(tabs[2].getAttribute('aria-selected'), 'false');

  const styleEl = doc.head.querySelector('style[data-footprint-settings-style]');
  const css = styleEl.textContent;
  assert.match(css, /width:\s*min\(440px,\s*calc\(100vw - 24px\)\)/);
  assert.match(css, /var\(--surface-hover/);
  assert.match(css, /\.fp-settings-mini-btn\s*\{[^}]*height:\s*28px/);
  assert.match(css, /\.fp-settings-disabled-reason/);
  assert.match(css, /\.fp-settings-validation/);

  ctrl.destroy();
});
