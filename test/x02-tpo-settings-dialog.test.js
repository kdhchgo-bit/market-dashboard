import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TPO_SETTINGS,
  computeTpoPopoverPosition,
  createTpoSettingsController,
  bindTpoSettingsButton,
} from '../src/tpo-settings.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

function makeMockElement(tagName, doc) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const style = {};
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
    offsetWidth: 460,
    offsetHeight: 240,
    scrollHeight: 425,
    _rect: { left: 520, top: 42, bottom: 282, right: 980, width: 460, height: 240 },
    getBoundingClientRect() {
      return this._rect;
    },
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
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
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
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
    remove() { this.parentNode?.removeChild(this); },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c.contains?.(target));
    },
    closest(sel) {
      if (sel.startsWith('.') && this.classList.contains(sel.slice(1))) return this;
      return this.parentNode?.closest?.(sel) ?? null;
    },
    querySelector(sel) {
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
          if (match(child)) return child;
          const found = walk(child);
          if (found) return found;
        }
        return null;
      };
      return walk(this);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt } : (evt || {});
      e.target = e.target || this;
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
      if (e.bubbles && this.parentNode) {
        this.parentNode.dispatchEvent(e);
      }
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this, bubbles: true });
    },
    focus() {
      this.focused = true;
    },
  };
  return el;
}

function makeMockDocument() {
  const docListeners = new Map();
  const doc = {
    head: null,
    body: null,
    createElement(tag) { return makeMockElement(tag, doc); },
    getElementById() { return null; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      const e = { type, ...evt };
      for (const fn of [...(docListeners.get(type) || [])]) fn(e);
    },
  };
  doc.head = makeMockElement('head', doc);
  doc.body = makeMockElement('body', doc);
  return doc;
}

test('X02-1: 상단 고정(.tpo-settings--anchored) 시 1600x950, 1280x720, 1000x640 모두에서 세부 설정이 화면 안에 아래로 열린다', () => {
  const viewports = [
    { width: 1600, height: 950 },
    { width: 1280, height: 720 },
    { width: 1000, height: 640 },
  ];

  for (const vp of viewports) {
    const anchorRect = { left: 520, top: 42, bottom: 290, width: 460, height: 248 };
    const pos = computeTpoPopoverPosition(
      anchorRect,
      { width: 480, height: 425 },
      vp,
      { preferBelow: true },
    );

    assert.equal(pos.placement, 'bottom', `${vp.width}x${vp.height} anchored popover should open downward`);
    assert.ok(pos.top >= 8, `${vp.width}x${vp.height} top=${pos.top} must be >= 8 (never y=-391 offscreen)`);
    assert.ok(
      pos.top + Math.min(425, pos.maxHeight) <= vp.height - 8,
      `${vp.width}x${vp.height} bottom must stay inside viewport`,
    );
    assert.ok(pos.left >= 8, `${vp.width}x${vp.height} left=${pos.left} must be >= 8`);
    assert.ok(
      pos.left + 480 <= vp.width - 8,
      `${vp.width}x${vp.height} right=${pos.left + 480} must stay inside viewport`,
    );
  }
});

test('X02-2: 하단 상태바 위치에서도 1600x950, 1280x720, 1000x640 모두에서 세부 설정이 화면 안에 위로 열린다', () => {
  const viewports = [
    { width: 1600, height: 950 },
    { width: 1280, height: 720 },
    { width: 1000, height: 640 },
  ];

  for (const vp of viewports) {
    const anchorRect = { left: 10, top: vp.height - 44, bottom: vp.height - 8, width: vp.width - 20, height: 36 };
    const pos = computeTpoPopoverPosition(
      anchorRect,
      { width: 480, height: 425 },
      vp,
      { preferBelow: false },
    );

    assert.equal(pos.placement, 'top', `${vp.width}x${vp.height} bottom-bar popover should open upward`);
    assert.ok(pos.top >= 8, `${vp.width}x${vp.height} top=${pos.top} must be >= 8`);
    assert.ok(
      pos.top + Math.min(425, pos.maxHeight) <= anchorRect.top - 8 + 1,
      `${vp.width}x${vp.height} popover must sit above bottom bar`,
    );
    assert.ok(pos.left >= 8 && pos.left + 480 <= vp.width - 8);
  }
});

test('X02-3: tv-theme.css는 하단 막대 기본 위 방향 계약과 상단 고정(.tpo-settings--anchored) 아래 방향 분리를 함께 만족한다', () => {
  const tvCss = readFileSync(resolve(REPO_ROOT, 'src/tv-theme.css'), 'utf8');
  assert.match(tvCss, /\.desk-status-bar \.tpo-settings-popover\s*\{[^}]*bottom:\s*calc\(100% \+ 6px\)[^}]*background:\s*var\(--panel\)/s);
  assert.match(tvCss, /\.desk-status-bar \.tpo-settings--anchored \.tpo-settings-popover\s*\{[^}]*top:\s*calc\(100% \+ 8px\)[^}]*bottom:\s*auto/s);
  assert.ok(tvCss.includes('.desk-bar > #tpo-options {\n  order: 0;\n}'));
});

test('X02-4: 대화상자 머리/본문/바닥 구조, 직계 자식 계약(배지·세부설정 버튼), 닫기·확인 버튼, 기본값 복원 한 번에 동작을 검증한다', () => {
  const doc = makeMockDocument();
  const host = doc.createElement('div');
  const topBtn = doc.createElement('button');
  topBtn._rect = { left: 520, top: 8, bottom: 36, right: 580, width: 60, height: 28 };
  doc.body.appendChild(host);
  doc.body.appendChild(topBtn);

  const ctrl = createTpoSettingsController({
    anchorEl: host,
    placement: 'append',
    storage: null,
    initialSettings: { session: '1d', sessionMode: 'kst', blockMinutes: 60, valueAreaPct: 68 },
  });
  ctrl.hide();
  const toggle = bindTpoSettingsButton(topBtn, ctrl);
  toggle.sync(true);

  // Open main anchored dialog
  topBtn.click();
  assert.equal(toggle.isOpen(), true);
  assert.ok(ctrl.element.querySelector('.tpo-settings-head'));
  assert.ok(ctrl.element.querySelector('.tpo-settings-body'));

  // Direct-child contracts required by existing A5 tests
  const effectiveBadge = ctrl.element.children.find((el) => el.getAttribute?.('data-role') === 'tpo-effective-badge');
  const detailBtn = ctrl.element.children.find((el) => el.className === 'tpo-settings-detail-btn');
  const popover = ctrl.element.children.find((el) => el.className === 'tpo-settings-popover');
  assert.ok(effectiveBadge, 'effective badge must remain a direct child of root');
  assert.ok(detailBtn, 'detail button must remain a direct child of root');
  assert.ok(popover, 'popover must remain a direct child of root');

  // Open detail popover
  detailBtn.click();
  assert.equal(popover.hidden, false);
  assert.ok(popover.querySelector('.tpo-settings-popover-head'));
  assert.ok(popover.querySelector('.tpo-settings-popover-body'));
  assert.ok(popover.querySelector('.tpo-settings-popover-footer'));
  assert.equal(popover.getAttribute('data-popover-placement'), 'bottom');

  // One-click reset restores defaults immediately
  const resetBtn = popover.querySelector('button[data-action="reset"]');
  resetBtn.click();
  const afterReset = ctrl.getSettings();
  assert.equal(afterReset.session, DEFAULT_TPO_SETTINGS.session);
  assert.equal(afterReset.sessionMode, DEFAULT_TPO_SETTINGS.sessionMode);
  assert.equal(afterReset.blockMinutes, DEFAULT_TPO_SETTINGS.blockMinutes);
  assert.equal(afterReset.valueAreaPct, DEFAULT_TPO_SETTINGS.valueAreaPct);

  // Confirm button closes detail popover and returns focus to detailBtn
  const doneBtn = popover.querySelector('button[data-action="done"]');
  detailBtn.focused = false;
  doneBtn.click();
  assert.equal(popover.hidden, true);
  assert.equal(detailBtn.focused, true);

  // Quick-bar close button closes anchored dialog and returns focus to topBtn
  const panelCloseBtn = ctrl.element.querySelector('.tpo-settings-close-btn');
  topBtn.focused = false;
  panelCloseBtn.click();
  assert.equal(toggle.isOpen(), false);
  assert.equal(topBtn.focused, true);

  ctrl.destroy();
});
