import test from 'node:test';
import assert from 'node:assert/strict';

import { renderQualityBadge } from '../src/status-ui.js';
import { createTpoSettingsController } from '../src/tpo-settings.js';
import { enhanceSymbolPicker } from '../src/tv-ui-chrome.js';

function makeDoc() {
  const listeners = new Map();
  const doc = {
    activeElement: null,
    defaultView: { innerWidth: 1000, innerHeight: 640 },
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    fire: (type, ev) => listeners.get(type)?.(ev),
    createElement() {
      const attrs = new Map();
      const handlers = new Map();
      const el = {
        ownerDocument: doc,
        parentNode: null,
        children: [],
        style: {},
        textContent: '',
        get firstChild() { return this.children[0] ?? null; },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: (type, fn) => handlers.set(type, fn),
        click: () => handlers.get('click')?.({ stopPropagation() {} }),
        appendChild(n) { n.parentNode = this; this.children.push(n); return n; },
        removeChild(n) { this.children.splice(this.children.indexOf(n), 1); n.parentNode = null; return n; },
        contains(n) { return n === this || this.children.some((c) => c.contains(n)); },
        focus() { doc.activeElement = this; },
        getBoundingClientRect: () => ({ top: 0, bottom: 20, left: 0, right: 50, width: 50, height: 20 }),
      };
      return el;
    },
  };
  doc.body = doc.createElement();
  return doc;
}

test('품질 도움말은 같은 품질로 다시 그려도 닫히지 않는다', () => {
  const doc = makeDoc();
  const host = doc.body.appendChild(doc.createElement());
  renderQualityBadge(host, { mode: 'delayed' }, 'kr');
  host.children[0].click();
  assert.equal(doc.body.children.length, 2);

  renderQualityBadge(host, { mode: 'delayed' }, 'kr');
  assert.equal(doc.body.children.length, 2, '도움말 유지');
  const badge = host.children[0];
  assert.equal(badge.getAttribute('aria-expanded'), 'true');
  doc.fire('pointerdown', { target: badge });
  assert.equal(doc.body.children.length, 2, '새 배지 위 누름은 바깥이 아니다');
  badge.click();
  assert.equal(doc.body.children.length, 1, '다시 누르면 닫힘');
});

test('종목 검색어가 있는 입력칸의 Home/End 는 가로채지 않는다', () => {
  let keydown;
  enhanceSymbolPicker({
    getAttribute: () => null,
    setAttribute() {},
    querySelectorAll: () => [],
    addEventListener: (_type, fn) => { keydown = fn; },
  });
  for (const key of ['Home', 'End']) {
    let prevented = false;
    keydown({ key, target: { tagName: 'INPUT', value: 'BTC' }, preventDefault() { prevented = true; } });
    assert.equal(prevented, false, key);
  }
});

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

test('TPO 행 크기 검증 안내는 다른 설정을 바꾸면 지워진다', () => {
  const doc = makeMockDocument();
  const host = doc.body.appendChild(doc.createElement('div'));
  const ctrl = createTpoSettingsController({ anchorEl: host, placement: 'append', storage: null });
  const shows = () => ctrl.element.querySelectorAll('.tpo-settings-notice')
    .some((el) => !el.hidden && el.textContent.includes('0보다 큰 숫자'));
  const input = ctrl.element.querySelector('input[data-setting="rowSize"]');
  input.value = '-5';
  input.dispatchEvent('change');
  assert.equal(shows(), true);
  ctrl.setSettings({ session: 'custom' });
  assert.equal(shows(), false);
  ctrl.destroy?.();
});
