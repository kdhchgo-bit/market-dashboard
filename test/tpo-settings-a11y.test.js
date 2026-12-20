import test from 'node:test';
import assert from 'node:assert/strict';
import { createTpoSettingsController } from '../src/tpo-settings.js';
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

  function parseTagAttrs(attrStr) {
    const attrs = new Map();
    const re = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let m;
    while ((m = re.exec(attrStr)) !== null) {
      attrs.set(m[1], m[2] ?? '');
    }
    return attrs;
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = tagName.toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList();
      this._textContent = '';
      this._innerHTML = '';
      this.value = '';
      this.checked = false;
      this.hidden = false;
      this.disabled = false;
      this.selectionArgs = null;
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }

    get className() {
      return [...this.classList._set].join(' ');
    }

    set className(val) {
      const str = String(val || '');
      this.attributes.set('class', str);
      this.classList = new FakeClassList();
      for (const part of str.split(/\s+/).filter(Boolean)) {
        this.classList.add(part);
      }
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }

    set textContent(val) {
      this._textContent = val == null ? '' : String(val);
      this.children = [];
    }

    get innerHTML() {
      return this._innerHTML;
    }

    set innerHTML(html) {
      this._innerHTML = String(html);
      this.children = [];
      const tagRe = /<(div|span|input)\b([^>]*)>(?:([^<]*)<\/\1>)?/g;
      let match;
      while ((match = tagRe.exec(this._innerHTML)) !== null) {
        const [, tag, attrStr, innerText] = match;
        const el = new FakeElement(tag, this.ownerDocument);
        const attrs = parseTagAttrs(attrStr);
        for (const [k, v] of attrs.entries()) {
          if (k === 'class') {
            el.className = v;
          } else {
            el.setAttribute(k, v);
          }
        }
        if (innerText !== undefined) {
          el.textContent = innerText;
        }
        this.appendChild(el);
      }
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

    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(newNode, referenceNode) {
      if (!referenceNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.children.indexOf(referenceNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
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

    focus() {
      if (this.ownerDocument) {
        this.ownerDocument.activeElement = this;
      }
    }

    setSelectionRange(start, end) {
      this.selectionArgs = [start, end];
    }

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

    dispatchEvent(typeOrEvent, maybeEvent) {
      const type = typeof typeOrEvent === 'string' ? typeOrEvent : typeOrEvent?.type;
      const event = typeof typeOrEvent === 'string' ? (maybeEvent ?? { type }) : typeOrEvent;
      for (const fn of this.listeners.get(type) ?? []) {
        fn(event);
      }
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }

    querySelectorAll(sel) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, sel)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  function matchesSelector(el, sel) {
    if (sel.startsWith('.')) {
      return el.classList.contains(sel.slice(1));
    }
    const attrMatch = /^([a-z]+)\[([^\]=]+)(?:="([^"]*)")?\]$/i.exec(sel);
    if (attrMatch) {
      const [, tag, attr, val] = attrMatch;
      if (el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
      if (!el.hasAttribute(attr)) return false;
      return val === undefined ? true : el.getAttribute(attr) === val;
    }
    return el.tagName.toLowerCase() === sel.toLowerCase();
  }

  const doc = {
    activeElement: null,
    head: null,
    body: null,
    elementsById: new Map(),
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    getElementById(id) {
      return doc.elementsById.get(id) ?? null;
    },
  };
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);

  return { doc, FakeElement };
}

test('TPO 설정 패널의 region role 및 모든 컨트롤의 aria-label 속성을 검증한다', () => {
  const { doc } = createFakeDom();
  const anchor = doc.createElement('div');
  doc.body.appendChild(anchor);

  const ctrl = createTpoSettingsController({ anchorEl: anchor, doc });
  const root = ctrl.element;

  assert.equal(root.getAttribute('role'), 'region');
  assert.equal(root.getAttribute('aria-label'), 'TPO 설정');

  const expectedSelectLabels = {
    session: '세션 길이',
    sessionMode: '일간 기준',
    blockMinutes: '블록 길이',
    rowSizeMode: '행 크기',
  };

  for (const [key, expectedLabel] of Object.entries(expectedSelectLabels)) {
    const select = root.querySelector(`select[data-setting="${key}"]`);
    assert.ok(select, `select[data-setting="${key}"]가 존재해야 한다`);
    assert.equal(select.getAttribute('aria-label'), expectedLabel);
    assert.equal(select.parentNode.tagName, 'LABEL');
  }

  const rowSizeInput = root.querySelector('input[data-setting="rowSize"]');
  assert.ok(rowSizeInput, 'rowSize 숫자 입력이 존재해야 한다');
  assert.equal(rowSizeInput.getAttribute('type'), 'number');
  assert.equal(rowSizeInput.getAttribute('aria-label'), '행 크기 숫자 입력');

  const expectedToggleLabels = {
    showInitialBalance: 'IB 표시',
    fillValueArea: '값영역(VA) 음영',
    showNakedPoc: '미테스트 POC',
    showSummaryTable: '하단 집계표',
  };

  for (const [key, expectedLabel] of Object.entries(expectedToggleLabels)) {
    const checkbox = root.querySelector(`input[data-setting="${key}"]`);
    assert.ok(checkbox, `checkbox[data-setting="${key}"]가 존재해야 한다`);
    assert.equal(checkbox.getAttribute('type'), 'checkbox');
    assert.equal(checkbox.getAttribute('aria-label'), expectedLabel);
    assert.equal(checkbox.parentNode.tagName, 'LABEL');
  }

  ctrl.destroy();
});

test('TPO 설정의 조건부 필드(일간 기준, 수동 행 크기)는 비활성 상태에서 hidden과 disabled가 동기화된다', () => {
  const { doc } = createFakeDom();
  const anchor = doc.createElement('div');
  doc.body.appendChild(anchor);

  const ctrl = createTpoSettingsController({
    anchorEl: anchor,
    initialSettings: { session: '4h', rowSizeMode: 'auto' },
  });
  const root = ctrl.element;

  const sessionModeSelect = root.querySelector('select[data-setting="sessionMode"]');
  const rowSizeInput = root.querySelector('input[data-setting="rowSize"]');

  assert.equal(sessionModeSelect.parentNode.hidden, true);
  assert.equal(sessionModeSelect.disabled, true);
  assert.equal(rowSizeInput.hidden, true);
  assert.equal(rowSizeInput.disabled, true);

  ctrl.setSettings({ session: '1d', rowSizeMode: 'manual' });
  assert.equal(sessionModeSelect.parentNode.hidden, false);
  assert.equal(sessionModeSelect.disabled, false);
  assert.equal(rowSizeInput.hidden, false);
  assert.equal(rowSizeInput.disabled, false);

  ctrl.destroy();
});

test('빠른 주기 변경 팝업의 dialog role, aria-label, aria-modal, aria-live 속성을 검증한다', () => {
  const { doc } = createFakeDom();
  const prompt = createQuickIntervalPrompt({ doc });

  const popup = doc.body.querySelector('.quick-interval-popup');
  assert.ok(popup, '빠른 주기 변경 팝업이 DOM에 마운트되어야 한다');
  assert.equal(popup.hidden, true);
  assert.equal(popup.getAttribute('role'), 'dialog');
  assert.equal(popup.getAttribute('aria-label'), '빠른 주기 변경');
  assert.equal(popup.getAttribute('aria-modal'), 'false');

  const preview = popup.querySelector('.qi-preview');
  const input = popup.querySelector('.qi-input');
  const hint = popup.querySelector('.qi-hint');

  assert.equal(preview.getAttribute('aria-live'), 'off');
  assert.equal(input.getAttribute('aria-label'), '차트 주기 입력');
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.equal(hint.getAttribute('role'), 'status');
  assert.equal(hint.getAttribute('aria-live'), 'polite');

  prompt.destroy();
});

test('빠른 주기 변경 팝업 열기 시 입력창에 포커스되고 잘못된 입력 시 aria-invalid="true"가 설정되며 입력/Escape로 해제된다', () => {
  const { doc } = createFakeDom();
  const applied = [];
  const prompt = createQuickIntervalPrompt({
    doc,
    onApplyInterval: (val) => applied.push(val),
  });

  const popup = doc.body.querySelector('.quick-interval-popup');
  const input = popup.querySelector('.qi-input');
  const hint = popup.querySelector('.qi-hint');

  let prevented = false;
  const handled = prompt.handleKeyDown({
    key: '5',
    target: doc.body,
    preventDefault() { prevented = true; },
  });

  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(prompt.isOpen(), true);
  assert.equal(popup.hidden, false);
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, '5');
  assert.deepEqual(input.selectionArgs, [1, 1]);

  // 잘못된 값 입력 후 Enter 제출 -> aria-invalid="true" 및 status 안내 갱신
  input.value = 'invalid';
  let enterPrevented = false;
  let enterStopped = false;
  input.dispatchEvent('keydown', {
    key: 'Enter',
    preventDefault() { enterPrevented = true; },
    stopPropagation() { enterStopped = true; },
  });

  assert.equal(enterPrevented, true);
  assert.equal(enterStopped, true);
  assert.equal(prompt.isOpen(), true);
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(popup.classList.contains('is-invalid'), true);
  assert.match(hint.textContent, /유효하지 않은 주기/);
  assert.deepEqual(applied, []);

  // 재입력 시 aria-invalid 해제
  input.value = '15';
  input.dispatchEvent('input', { type: 'input' });
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.equal(popup.classList.contains('is-invalid'), false);

  // 다시 오류 유발 후 입력창 Escape 키로 닫기 및 aria-invalid 초기화 검증
  input.value = 'bad';
  input.dispatchEvent('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.equal(input.getAttribute('aria-invalid'), 'true');

  let escPrevented = false;
  let escStopped = false;
  input.dispatchEvent('keydown', {
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });

  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);
  assert.equal(prompt.isOpen(), false);
  assert.equal(popup.hidden, true);
  assert.equal(input.value, '');
  assert.equal(input.getAttribute('aria-invalid'), null);
  assert.equal(hint.textContent, 'Enter 적용 · Esc 취소');

  prompt.destroy();
});

test('전역 handleKeyDown의 Escape는 열린 팝업을 닫고 텍스트 입력 포커스 중에는 팝업을 열지 않는다', () => {
  const { doc } = createFakeDom();
  const prompt = createQuickIntervalPrompt({ doc });

  const textInput = doc.createElement('input');
  textInput.setAttribute('type', 'text');
  doc.body.appendChild(textInput);

  // 텍스트 입력 중에는 숫자 키로 열리지 않아야 한다
  assert.equal(prompt.handleKeyDown({ key: '5', target: textInput }), false);
  assert.equal(prompt.isOpen(), false);

  // 일반 영역에서는 열리고, handleKeyDown Escape로 닫혀야 한다
  assert.equal(prompt.handleKeyDown({ key: '1', target: doc.body }), true);
  assert.equal(prompt.isOpen(), true);

  let escPrevented = false;
  const escHandled = prompt.handleKeyDown({
    key: 'Escape',
    preventDefault() { escPrevented = true; },
  });
  assert.equal(escHandled, true);
  assert.equal(escPrevented, true);
  assert.equal(prompt.isOpen(), false);

  prompt.destroy();
});
