import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mountIndicatorAlertDialog,
  buildAlertInput,
} from '../src/indicator-alert-dialog.js';

function createFakeDom() {
  const docListeners = new Map();

  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.selected = false;
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.focused = false;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attrs.set(name, str);
      if (name === 'value') this.value = str;
    }

    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }

    removeAttribute(name) {
      this.attrs.delete(name);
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
      return child;
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchEvent(event) {
      const ev = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of this.listeners.get(ev.type) ?? []) {
        fn(ev);
      }
    }

    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click' });
    }

    focus() {
      this.focused = true;
      doc.activeElement = this;
    }

    matches(selector) {
      const attrMatch = selector.match(/^([a-z0-9_-]*)\[([^\]=]+)(?:="([^"]*)")?\]$/i);
      if (attrMatch) {
        const [, tag, attr, val] = attrMatch;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        if (!this.attrs.has(attr)) return false;
        return val === undefined ? true : this.attrs.get(attr) === val;
      }
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return this.className.split(/\s+/).includes(cls);
      }
      return this.tagName === selector.toUpperCase();
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const root = new FakeElement('html');
  root.appendChild(head);
  root.appendChild(body);

  const doc = {
    head,
    body,
    documentElement: root,
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag);
    },
    querySelector(selector) {
      return root.querySelector(selector);
    },
    querySelectorAll(selector) {
      return root.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchKeyDown(event) {
      const ev = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of docListeners.get('keydown') ?? []) {
        fn(ev);
      }
      return ev;
    },
  };
  return doc;
}

test('R12-c1: injected CSS satisfies width, narrow viewport height, light theme, and focus-visible rules', () => {
  const doc = createFakeDom();
  const handle = mountIndicatorAlertDialog({
    doc,
    source: { kind: 'price', price: 100 },
  });

  const styleEl = doc.querySelector('style[data-indicator-alert-dialog-style]');
  assert.ok(styleEl, 'dialog style tag should be injected');
  const css = styleEl.textContent;

  assert.match(css, /width:\s*min\(460px,\s*100%\)/, 'width should be within 360~560px');
  assert.match(css, /max-height:\s*min\(calc\(100vh - 32px\),\s*680px\)/, 'fits 1000x640 narrow window');
  assert.match(css, /height:\s*30px/, 'input/select height should be 28~32px');
  assert.match(css, /:root\[data-tv-theme="light"\]/, 'light theme override should be present');
  assert.match(css, /:focus-visible/, 'keyboard focus-visible ring should be defined');
  assert.match(css, /var\(--panel/, 'uses theme CSS variables');
  assert.match(css, /var\(--ui-bad-text/, 'uses semantic error CSS variables');

  handle.destroy();
});

test('R12-c1: Korean labels, input constraints, and single-row layout flags are applied', () => {
  const doc = createFakeDom();
  const widget = {
    symbol: () => 'BTCUSDT',
    chart: {
      indicators: () => [
        { id: 'rsi-1', indicatorId: 'rsi', name: 'RSI', plots: [{ key: 'rsi', title: 'RSI', lastValue: 55.1234 }] },
      ],
    },
  };

  const handle = mountIndicatorAlertDialog({
    doc,
    widget,
    source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 55.1234 },
  });

  const labels = handle.element.querySelectorAll('.iad-label').map((el) => el.textContent);
  assert.ok(labels.includes('출력선'), 'uses 출력선 instead of 출력');
  assert.ok(labels.includes('발동 빈도'), 'uses 발동 빈도 instead of 트리거');
  assert.ok(!labels.includes('트리거'), 'does not expose raw 트리거 label');

  const titleInput = handle.element.querySelector('[data-iad-title]');
  const msgInput = handle.element.querySelector('[data-iad-message]');
  assert.equal(titleInput.getAttribute('maxlength'), '120');
  assert.equal(msgInput.getAttribute('maxlength'), '500');
  assert.ok(titleInput.getAttribute('placeholder')?.includes('자동 입력'));
  assert.ok(msgInput.getAttribute('placeholder')?.includes('500자'));

  // Single-column class when upper field / custom expiry is hidden
  const rows = handle.element.querySelectorAll('.iad-row');
  const singleRows = rows.filter((r) => r.className.includes('iad-row--single'));
  assert.ok(singleRows.length >= 2, 'valuesRow and expiryRow collapse to single column when second field is hidden');

  handle.destroy();
});

test('R12-c1: pre-save validation sets aria-invalid, focuses invalid input, and clears on input', () => {
  const doc = createFakeDom();
  const handle = mountIndicatorAlertDialog({
    doc,
    source: { kind: 'price', price: 100 },
  });

  const valueInput = handle.element.querySelector('[data-iad-value]');
  const saveBtn = handle.element.querySelector('[data-iad-save]');
  const errorBox = handle.element.querySelector('[role="alert"]');

  valueInput.value = '';
  saveBtn.click();
  assert.equal(errorBox.hidden, false);
  assert.match(errorBox.textContent, /기준 가격/);
  assert.equal(valueInput.getAttribute('aria-invalid'), 'true');
  assert.equal(doc.activeElement, valueInput);

  // Typing clears error and aria-invalid
  valueInput.value = '105';
  valueInput.dispatchEvent({ type: 'input' });
  assert.equal(errorBox.hidden, true);
  assert.equal(valueInput.getAttribute('aria-invalid'), null);

  // Custom expiry validation uses Korean wording without loanword "프리셋"
  const expirySelect = handle.element.querySelector('[data-iad-expiry]');
  const customExpiryInput = handle.element.querySelector('[data-iad-expiry-custom]');
  expirySelect.value = 'custom';
  expirySelect.dispatchEvent({ type: 'change' });
  customExpiryInput.value = 'invalid-date';
  saveBtn.click();
  assert.equal(errorBox.hidden, false);
  assert.match(errorBox.textContent, /만료 기간/);
  assert.doesNotMatch(errorBox.textContent, /프리셋/);
  assert.equal(customExpiryInput.getAttribute('aria-invalid'), 'true');

  handle.destroy();
});

test('R12-c1: empty indicator state and disabled controls show clear Korean reasons', () => {
  const doc = createFakeDom();

  // 1) No indicators on chart
  const emptyHandle = mountIndicatorAlertDialog({
    doc,
    widget: { chart: { indicators: () => [] } },
    source: { kind: 'indicator' },
  });
  const emptyBox = emptyHandle.element.querySelector('[data-iad-indicator-empty]');
  const emptySaveBtn = emptyHandle.element.querySelector('[data-iad-save]');
  const emptyReason = emptyHandle.element.querySelector('[data-iad-save-reason]');
  assert.ok(emptyBox, 'empty state box should render');
  assert.match(emptyBox.textContent, /차트에 지표를 먼저 추가/);
  assert.equal(emptySaveBtn.disabled, true);
  assert.equal(emptyReason.hidden, false);
  assert.match(emptyReason.textContent, /만들기 버튼이 비활성화/);
  emptyHandle.destroy();

  // 2) Indicator without plots in edit mode (alertId set -> 저장)
  const noPlotHandle = mountIndicatorAlertDialog({
    doc,
    alertId: 'edit-1',
    widget: { chart: { indicators: () => [{ id: 'custom-1', name: '빈 지표', plots: [] }] } },
    source: { kind: 'indicator', instanceId: 'custom-1' },
  });
  const plotSelect = noPlotHandle.element.querySelector('[data-iad-plot]');
  const plotNote = noPlotHandle.element.querySelector('[data-iad-plot-empty]');
  const editSaveBtn = noPlotHandle.element.querySelector('[data-iad-save]');
  const editReason = noPlotHandle.element.querySelector('[data-iad-save-reason]');
  assert.equal(plotSelect.disabled, true);
  assert.equal(plotNote.hidden, false);
  assert.equal(editSaveBtn.disabled, true);
  assert.equal(editReason.hidden, false);
  assert.match(editReason.textContent, /저장 버튼이 비활성화/);
  noPlotHandle.destroy();

  // 3) Single-condition source (vertical-line) explains disabled condition select
  const vlineHandle = mountIndicatorAlertDialog({
    doc,
    source: { kind: 'drawing', drawingId: 'v-1', tool: 'vertical-line', time: 1700000900 },
  });
  const condSelect = vlineHandle.element.querySelector('[data-iad-condition]');
  const reasons = vlineHandle.element.querySelectorAll('.iad-disabled-reason');
  assert.equal(condSelect.disabled, true);
  assert.ok(reasons.some((r) => r.textContent.includes('지정 시각 도달 조건만 지원')));
  vlineHandle.destroy();
});

test('R12-c1: Tab focus trap, Escape focus restore, IME guard, and symbol in buildAlertInput default title', () => {
  const doc = createFakeDom();
  const triggerEl = doc.createElement('button');
  triggerEl.focus();

  const handle = mountIndicatorAlertDialog({
    doc,
    source: { kind: 'price', price: 100 },
  });

  const closeBtn = handle.element.querySelector('.iad-close');
  const saveBtn = handle.element.querySelector('[data-iad-save]');

  // Shift+Tab from first focusable wraps to last
  closeBtn.focus();
  doc.dispatchKeyDown({ key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement, saveBtn);

  // Tab from last focusable wraps to first
  doc.dispatchKeyDown({ key: 'Tab', shiftKey: false });
  assert.equal(doc.activeElement, closeBtn);

  // IME composing Escape does not close dialog
  doc.dispatchKeyDown({ key: 'Escape', isComposing: true });
  assert.equal(doc.body.children.length, 1);

  // Normal Escape closes dialog and restores focus
  doc.dispatchKeyDown({ key: 'Escape' });
  assert.equal(doc.body.children.length, 0);
  assert.equal(doc.activeElement, triggerEl);

  // buildAlertInput includes symbol in default title when title is blank
  const built = buildAlertInput(
    { condition: 'crossingUp', value: 120, trigger: 'once', symbol: 'NVDA', title: '' },
    { kind: 'price', price: 120 }
  );
  assert.match(built.title, /^NVDA /);
});
