import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TPO_SETTINGS,
  TPO_TABLE_ROW_KEYS,
  createTpoSettingsController,
  bindTpoSettingsButton,
} from '../src/tpo-settings.js';
import { createTpoSummaryTableDom } from '../src/tpo-table.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function makeMockElement(tagName, doc) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const styleProps = new Map();
  const style = {
    setProperty(k, v) { styleProps.set(k, String(v)); },
    getPropertyValue(k) { return styleProps.get(k) ?? ''; },
  };
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    type: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    textContent: '',
    parentNode: null,
    children: [],
    ownerDocument: doc,
    focused: false,
    style,
    offsetWidth: 440,
    offsetHeight: 240,
    scrollHeight: 425,
    _rect: { left: 480, top: 42, bottom: 282, right: 920, width: 440, height: 240 },
    getBoundingClientRect() { return this._rect; },
    classList: {
      add(...names) { names.forEach((n) => { if (n) classes.add(n); }); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); },
    },
    get className() { return [...classes].join(' '); },
    set className(val) {
      classes.clear();
      String(val || '').split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k === 'type') this.type = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    },
    remove() { this.parentNode?.removeChild(this); },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains?.(target));
    },
    closest(sel) {
      if (sel.startsWith('.') && this.classList.contains(sel.slice(1))) return this;
      return this.parentNode?.closest?.(sel) ?? null;
    },
    querySelectorAll(sel) {
      const out = [];
      const match = (node) => {
        if (sel.startsWith('.')) return node.classList?.contains(sel.slice(1));
        if (sel.startsWith('#')) return node.id === sel.slice(1);
        const attrMatch = sel.match(/^([a-z0-9-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/i);
        if (attrMatch) {
          const [, tag, attr, val] = attrMatch;
          if (tag && node.tagName !== tag.toUpperCase()) return false;
          const got = node.getAttribute?.(attr);
          return val === undefined ? got !== null : got === val;
        }
        return node.tagName === sel.toUpperCase();
      };
      const walk = (node) => {
        for (const child of node.children || []) {
          if (match(child)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt } : (evt || {});
      e.target = e.target || this;
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
      if (e.bubbles && this.parentNode) this.parentNode.dispatchEvent(e);
    },
    click() { this.dispatchEvent({ type: 'click', target: this, bubbles: true }); },
    focus() { this.focused = true; doc.activeElement = this; },
  };
  return el;
}

function makeMockDocument() {
  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) { return makeMockElement(tag, doc); },
    getElementById() { return null; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatch(type, evt = {}) {
      const e = { type, ...evt };
      for (const fn of [...(docListeners.get(type) || [])]) fn(e);
    },
  };
  doc.head = makeMockElement('head', doc);
  doc.body = makeMockElement('body', doc);
  return doc;
}

test('R12-c14-1: 비활성 필드 이유 표시, 한국어 라벨, 집계표 전체 선택/모두 숨김·빈 상태 안내가 동작한다', () => {
  const doc = makeMockDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const ctrl = createTpoSettingsController({
    anchorEl: host,
    placement: 'append',
    storage: null,
  });
  const root = ctrl.element;

  // 한국어 라벨 확인
  const tzOptions = root.querySelector('select[data-setting="exchangeTimezone"]').children.map((o) => o.textContent);
  assert.ok(tzOptions.includes('서울 (KST)'), '시간대 선택지가 쉬운 한국어로 표시되어야 한다');
  assert.ok(tzOptions.includes('뉴욕 (ET)'), '뉴욕 시간대가 한국어로 표시되어야 한다');

  const poorHl = root.querySelector('input[data-setting="showPoorHighLow"]');
  assert.equal(poorHl.getAttribute('aria-label'), '취약 고/저가 (Poor H/L)');

  // 비활성 필드(customStartTime/customEndTime)의 이유 안내 및 is-disabled 클래스
  const customStartWrap = root.querySelector('[data-field="customStartTime"]');
  const customHint = root.querySelector('[data-role="custom-window-hint"]');
  const rowSizeHint = root.querySelector('[data-role="row-size-hint"]');
  assert.equal(customStartWrap.classList.contains('is-disabled'), true);
  assert.ok(customStartWrap.getAttribute('title'), '비활성 시작 시간 필드에 이유 툴팁이 있어야 한다');
  assert.equal(customHint.hidden, false);
  assert.equal(rowSizeHint.hidden, false);

  // custom 세션으로 전환하면 활성화되고 안내 숨김
  ctrl.setSettings({ session: 'custom', rowSizeMode: 'ticks' });
  assert.equal(customStartWrap.classList.contains('is-disabled'), false);
  assert.equal(customHint.hidden, true);
  assert.equal(rowSizeHint.hidden, true);

  // 집계표 항목 카운트, 전체 선택, 모두 숨김 및 빈 상태 안내
  const countEl = root.querySelector('[data-role="table-rows-count"]');
  const emptyHint = root.querySelector('[data-role="table-rows-empty"]');
  const disabledHint = root.querySelector('[data-role="table-rows-hint"]');
  const selectAllBtn = root.querySelector('button[data-action="table-rows-all"]');
  const clearAllBtn = root.querySelector('button[data-action="table-rows-none"]');

  assert.equal(countEl.textContent, `선택 ${DEFAULT_TPO_SETTINGS.tableRows.length} / ${TPO_TABLE_ROW_KEYS.length}`);
  assert.equal(emptyHint.hidden, true);
  assert.equal(disabledHint.hidden, true);

  clearAllBtn.click();
  assert.equal(ctrl.getSettings().tableRows.length, 0);
  assert.equal(countEl.textContent, `선택 0 / ${TPO_TABLE_ROW_KEYS.length}`);
  assert.equal(emptyHint.hidden, false, '항목이 0개이면 다음 행동 안내가 보여야 한다');

  selectAllBtn.click();
  assert.equal(ctrl.getSettings().tableRows.length, TPO_TABLE_ROW_KEYS.length);
  assert.equal(emptyHint.hidden, true);

  // 하단 집계표 토글을 끄면 비활성 안내 표시
  ctrl.setSettings({ showSummaryTable: false });
  assert.equal(disabledHint.hidden, false);

  ctrl.destroy();
});

test('R12-c14-2: 잘못된 수동 행 크기 입력 시 안내 문구를 표시하고 키보드 초점·Esc 닫기가 동작한다', () => {
  const doc = makeMockDocument();
  const host = doc.createElement('div');
  const topBtn = doc.createElement('button');
  topBtn._rect = { left: 480, top: 8, bottom: 36, right: 540, width: 60, height: 28 };
  doc.body.appendChild(host);
  doc.body.appendChild(topBtn);

  const ctrl = createTpoSettingsController({
    anchorEl: host,
    placement: 'append',
    storage: null,
    initialSettings: { rowSizeMode: 'manual', rowSize: 10 },
  });
  ctrl.hide();
  const toggle = bindTpoSettingsButton(topBtn, ctrl);
  toggle.sync(true);

  topBtn.click();
  assert.equal(ctrl.element.focused, true, '열릴 때 패널로 키보드 초점이 이동해야 한다');

  const rowSizeInput = ctrl.element.querySelector('input[data-setting="rowSize"]');
  const noticeEl = ctrl.element.querySelector('.tpo-settings-notice');
  rowSizeInput.value = '-5';
  rowSizeInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().rowSize, 10);
  assert.equal(noticeEl.hidden, false);
  assert.match(noticeEl.textContent, /0보다 큰 숫자/);

  rowSizeInput.value = '20';
  rowSizeInput.dispatchEvent('change');
  assert.equal(ctrl.getSettings().rowSize, 20);
  assert.equal(noticeEl.hidden, true);

  // 세부 설정 열기 시 포커스 이동 + Esc 닫기 시 detailBtn으로 포커스 복귀
  const detailBtn = ctrl.element.querySelector('.tpo-settings-detail-btn');
  const popover = ctrl.element.querySelector('.tpo-settings-popover');
  detailBtn.click();
  assert.equal(popover.hidden, false);
  assert.equal(popover.focused, true);

  detailBtn.focused = false;
  doc.dispatch('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(popover.hidden, true);
  assert.equal(detailBtn.focused, true);

  ctrl.destroy();
});

test('R12-c14-3: tpo-settings.css가 풋프린트 설정창과 모양(반경·높이·초점 링·반응형)을 통일하고 tpo-table.css는 테마 변수만 사용한다', () => {
  const settingsCss = readFileSync(resolve(REPO_ROOT, 'src/tpo-settings.css'), 'utf8');
  const tableCss = readFileSync(resolve(REPO_ROOT, 'src/tpo-table.css'), 'utf8');

  assert.match(settingsCss, /border-radius:\s*var\(--ui-radius-lg,\s*8px\)/);
  assert.match(settingsCss, /height:\s*30px/);
  assert.match(settingsCss, /\.tpo-settings-check input:focus-visible/);
  assert.match(settingsCss, /\.tpo-settings-mini-btn:focus-visible/);
  assert.match(settingsCss, /@media\s*\(max-width:\s*480px\)/);

  // tpo-table.css는 하드코딩된 hex/rgba 색상 없이 CSS 변수만 사용
  assert.doesNotMatch(tableCss, /#[0-9a-f]{3,6}\b/i, 'tpo-table.css should not hardcode hex colors');
  assert.doesNotMatch(tableCss, /rgba?\(/i, 'tpo-table.css should not hardcode rgb/rgba colors');
  assert.match(tableCss, /height:\s*var\(--tpo-row-height,\s*18px\)/);
  assert.match(tableCss, /height:\s*var\(--tpo-session-row-height,\s*20px\)/);
});

test('R12-c14-4: createTpoSummaryTableDom은 표시할 세션이 없을 때 다음 행동이 포함된 빈 상태 안내를 렌더링한다', (t) => {
  const prevDoc = globalThis.document;
  const doc = makeMockDocument();
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });

  const container = doc.createElement('div');
  const table = createTpoSummaryTableDom(container);
  table.update({ sessions: [] });

  const emptyEl = table.element.querySelector('.tpo-table__empty');
  assert.ok(emptyEl, '세션이 없으면 빈 상태 안내 요소가 렌더링되어야 한다');
  assert.equal(emptyEl.getAttribute('role'), 'status');
  assert.match(emptyEl.textContent, /표시할 TPO 세션이 없습니다/);

  table.destroy();
});
