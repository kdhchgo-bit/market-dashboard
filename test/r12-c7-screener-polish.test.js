import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountScreener } from '../src/screener.js';
import { deskClient } from '../src/desk-client.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class MiniNode {
  constructor(tag = 'div', ownerDocument = null) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.type = '';
    this.name = '';
    this.title = '';
    this.id = '';
    this.colSpan = 1;
    this.scrollTop = 0;
    this.onclick = null;
    this.oninput = null;
    this.onchange = null;
    this._text = '';
    this._classes = new Set();
    this.classList = {
      add: (...cls) => cls.forEach(c => c && this._classes.add(c)),
      remove: (...cls) => cls.forEach(c => this._classes.delete(c)),
      contains: c => this._classes.has(c),
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = String(v ?? ''); this.children = []; }
  get valueAsNumber() {
    if (this.value === '' || this.value == null) return Number.NaN;
    return Number(this.value);
  }
  get validity() {
    if (this.type !== 'number' || this.value === '') return { valid: true };
    const num = Number(this.value);
    if (!Number.isFinite(num)) return { valid: false };
    const min = this.getAttribute('min');
    const max = this.getAttribute('max');
    if (min != null && num < Number(min)) return { valid: false };
    if (max != null && num > Number(max)) return { valid: false };
    return { valid: true };
  }
  setAttribute(k, v) {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === 'id') this.id = str;
    if (k === 'name') this.name = str;
    if (k === 'type') this.type = str;
    if (k === 'title') this.title = str;
    if (k === 'value') this.value = str;
    if (k === 'class') this.className = str;
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k) {
    if (this.attributes.has(k)) return this.attributes.get(k);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (Object.hasOwn(this.dataset, camel)) return String(this.dataset[camel]);
    }
    return null;
  }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) {
    this.attributes.delete(k);
    if (k === 'hidden') this.hidden = false;
    if (k === 'disabled') this.disabled = false;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null) continue;
      if (n.tagName === '#FRAGMENT') {
        this.append(...n.children);
        n.children = [];
        continue;
      }
      if (typeof n === 'string') {
        this._text += n;
        continue;
      }
      if (n.parentNode) n.parentNode.children = n.parentNode.children.filter(c => c !== n);
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(n) { this.append(n); return n; }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  insertCell() {
    const td = new MiniNode('td', this.ownerDocument);
    this.append(td);
    return td;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  click() {
    this.dispatchEvent({ type: 'click', target: this });
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev) {
    ev.target ??= this;
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => { ev.stopped = true; };
    let cur = ev.target;
    while (cur) {
      ev.currentTarget = cur;
      if (ev.type === 'click' && typeof cur.onclick === 'function') cur.onclick(ev);
      if (ev.type === 'input' && typeof cur.oninput === 'function') cur.oninput(ev);
      if (ev.type === 'change' && typeof cur.onchange === 'function') cur.onchange(ev);
      for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev);
      if (ev.stopped) break;
      cur = cur.parentNode;
    }
    return !ev.defaultPrevented;
  }
  matches(selector) {
    return selector.split(',').some(sel => {
      const part = sel.trim();
      if (!part) return false;
      let rest = part;
      const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
      if (tagMatch) {
        if (this.tagName !== tagMatch[1].toUpperCase()) return false;
        rest = rest.slice(tagMatch[1].length);
      }
      while (rest.length) {
        if (rest[0] === '#') {
          const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
          if (!m || this.id !== m[1]) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '.') {
          const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
          if (!m || !this.classList.contains(m[1])) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '[') {
          const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
          if (!m) return false;
          const [, attr, expected] = m;
          const actual = this.getAttribute(attr);
          if (actual == null) return false;
          if (expected !== undefined && actual !== expected) return false;
          rest = rest.slice(m[0].length);
        } else {
          return false;
        }
      }
      return true;
    });
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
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
  set innerHTML(html) {
    this.replaceChildren();
    const stack = [this];
    const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    const voidTags = new Set(['input', 'br', 'hr', 'img']);
    let m;
    while ((m = tokenRe.exec(html))) {
      const [, closing, tag, attrs, text] = m;
      const parent = stack[stack.length - 1];
      if (text !== undefined) {
        if (text.trim()) parent._text += text;
        continue;
      }
      if (closing) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = new MiniNode(tag, this.ownerDocument);
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(attrs))) {
        const [, k, v] = am;
        el.setAttribute(k, v === undefined ? '' : v);
      }
      if (tag.toLowerCase() === 'option' && el.hasAttribute('selected') && parent.tagName === 'SELECT') {
        parent.value = el.value;
      }
      parent.append(el);
      if (!voidTags.has(tag.toLowerCase()) && !attrs.trim().endsWith('/')) {
        stack.push(el);
      }
    }
    for (const sel of this.querySelectorAll('select')) {
      if (!sel.value) {
        const selectedOpt = sel.children.find(c => c.hasAttribute('selected')) ?? sel.children[0];
        if (selectedOpt) sel.value = selectedOpt.value;
      }
    }
  }
}

function setupEnv(t) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
  };
  const store = new Map();
  const winListeners = new Map();
  const doc = {
    activeElement: null,
    documentElement: new MiniNode('html'),
    body: new MiniNode('body'),
    createElement(tag) { return new MiniNode(tag, doc); },
    createDocumentFragment() { return new MiniNode('#FRAGMENT', doc); },
    getElementById(id) {
      const find = n => {
        for (const c of n.children) {
          if (c.id === id) return c;
          const nested = find(c);
          if (nested) return nested;
        }
        return null;
      };
      return find(doc.body);
    },
  };
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent() { return true; },
  };
  const storage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.localStorage = prev.localStorage;
    globalThis.CustomEvent = prev.CustomEvent;
  });
  return { doc, win, storage };
}

function flushMicrotasks() {
  return new Promise(resolve => setImmediate(resolve));
}

test('R12-c7-1: pagination displays 25 rows per page with page info, disabled reasons, reset on filter/sort, and full bulk alert target count', async t => {
  const { doc } = setupEnv(t);
  const origGetScreener = deskClient.getScreener;
  t.after(() => { deskClient.getScreener = origGetScreener; });

  const items = Array.from({ length: 60 }, (_, idx) => ({
    exchange: 'crypto',
    symbol: `COIN${idx + 1}USDT`,
    name: `코인${idx + 1}`,
    rank: idx + 1,
    close: 100 + idx,
    rsi: 30 + (idx % 50),
    relativeVolume: 1 + (idx % 3),
    barTime: 1732492800,
    source: 'Binance',
  }));
  deskClient.getScreener = async () => ({
    asOf: 1732500000,
    rankedAt: '2026-11-25T00:00:00Z',
    total: 60,
    withinTop100: 60,
    next: null,
    items,
  });

  const panel = doc.createElement('div');
  panel.id = 'screener';
  doc.body.append(panel);

  const screener = mountScreener({ getMarket: () => 'crypto', container: panel });
  t.after(() => screener.destroy());
  screener.setActive(true);
  await flushMicrotasks();

  const pager = panel.querySelector('[data-pager]');
  const prevBtn = panel.querySelector('[data-page-prev]');
  const nextBtn = panel.querySelector('[data-page-next]');
  const pageInfo = panel.querySelector('[data-page-info]');

  assert.equal(pager.hidden, false);
  assert.equal(panel.querySelector('tbody').querySelectorAll('tr[data-key]').length, 25);
  assert.equal(pageInfo.textContent, '1 / 3 페이지 (1–25 / 60개)');
  assert.equal(prevBtn.disabled, true);
  assert.match(prevBtn.title, /첫 페이지/);
  assert.equal(nextBtn.disabled, false);

  // Bulk alert covers all 60 filtered rows across pages, not only page 1
  assert.equal(panel.querySelector('[data-alert]').textContent, '60개 알림 등록');

  // Navigate to page 2
  nextBtn.click();
  assert.equal(panel.querySelector('tbody').querySelectorAll('tr[data-key]').length, 25);
  assert.equal(pageInfo.textContent, '2 / 3 페이지 (26–50 / 60개)');
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, false);

  // Navigate to page 3 (last page: 10 rows)
  nextBtn.click();
  assert.equal(panel.querySelector('tbody').querySelectorAll('tr[data-key]').length, 10);
  assert.equal(pageInfo.textContent, '3 / 3 페이지 (51–60 / 60개)');
  assert.equal(nextBtn.disabled, true);
  assert.match(nextBtn.title, /마지막 페이지/);

  // Filter resets page back to 1
  const search = panel.querySelector('[data-search]');
  search.value = 'COIN1';
  search.dispatchEvent({ type: 'input' });
  assert.match(pageInfo.textContent, /^1 \/ 1 페이지/);

  // Footnote uses friendly Korean timezone labels
  assert.match(panel.querySelector('[data-source]').textContent, /한국시간\(KST\)/);
  assert.match(panel.querySelector('[data-source]').textContent, /세계표준시\(UTC\)/);
});

test('R12-c7-2: filter validation sets aria-invalid, reset/bulk buttons explain disabled reasons, and Escape closes panel with focus management', async t => {
  const { doc } = setupEnv(t);
  const origGetScreener = deskClient.getScreener;
  t.after(() => { deskClient.getScreener = origGetScreener; });

  let failNet = false;
  deskClient.getScreener = async () => {
    if (failNet) throw new Error('Failed to fetch');
    return {
      asOf: 1732500000,
      rankedAt: '2026-11-25T00:00:00Z',
      total: 1,
      withinTop100: 1,
      next: null,
      items: [
        { exchange: 'kr', symbol: '005930', name: '삼성전자', rank: 1, close: 60000, rsi: 50, relativeVolume: 1.2, barTime: 1732492800, source: 'kis' },
      ],
    };
  };

  const toggle = doc.createElement('button');
  toggle.id = 'screener-toggle';
  const panel = doc.createElement('div');
  panel.id = 'screener';
  panel.hidden = true;
  doc.body.append(toggle, panel);

  const screener = mountScreener({ getMarket: () => 'kr', container: panel });
  t.after(() => screener.destroy());

  // Open via toggle -> focuses market select, Escape closes and returns focus to toggle
  toggle.click();
  assert.equal(panel.hidden, false);
  assert.equal(doc.activeElement, panel.querySelector('select[name="market"]'));
  await flushMicrotasks();

  // Disabled reset button explains why it is disabled
  const resetBtn = panel.querySelector('[data-reset-filters]');
  assert.equal(resetBtn.disabled, true);
  assert.match(resetBtn.title, /적용된 필터가 없어/);

  // Invalid RSI range sets aria-invalid on both inputs and renders sub-guidance
  const rsiMin = panel.querySelector('input[name="rsiMin"]');
  const rsiMax = panel.querySelector('input[name="rsiMax"]');
  rsiMin.value = '80';
  rsiMax.value = '20';
  rsiMin.dispatchEvent({ type: 'input' });
  assert.equal(rsiMin.getAttribute('aria-invalid'), 'true');
  assert.equal(rsiMax.getAttribute('aria-invalid'), 'true');
  assert.equal(resetBtn.disabled, false);
  assert.match(resetBtn.title, /2개 초기화/);
  assert.match(panel.querySelector('.scan-empty-sub').textContent, /RSI 이상 값이 RSI 이하 값보다 큽니다/);
  assert.equal(panel.querySelector('[data-pager]').hidden, true);

  resetBtn.click();
  assert.equal(rsiMin.getAttribute('aria-invalid'), null);
  assert.equal(rsiMax.getAttribute('aria-invalid'), null);

  // Bulk alert invalid value explains reason in [data-alert-reason] and sets aria-invalid
  const alertVal = panel.querySelector('input[name="value"]');
  const alertBtn = panel.querySelector('[data-alert]');
  const alertReason = panel.querySelector('[data-alert-reason]');
  alertVal.value = '150';
  alertVal.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, true);
  assert.equal(alertVal.getAttribute('aria-invalid'), 'true');
  assert.equal(alertReason.hidden, false);
  assert.match(alertReason.textContent, /0~100/);

  alertVal.value = '50';
  alertVal.dispatchEvent({ type: 'input' });
  assert.equal(alertBtn.disabled, false);
  assert.equal(alertVal.getAttribute('aria-invalid'), null);
  assert.equal(alertReason.hidden, true);

  // Error with 0 rows uses clean '조회 실패 · ...' copy instead of '조회 중단 (0개 수신)'
  failNet = true;
  await screener.refresh();
  const progressText = panel.querySelector('[data-progress]').textContent;
  assert.match(progressText, /^조회 실패 · /);
  assert.equal(progressText.includes('0개 수신'), false);

  // Escape closes panel and restores focus to toggle
  panel.dispatchEvent({ type: 'keydown', key: 'Escape', target: panel });
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, toggle);
});

test('R12-c7-3: screener.css enforces sticky header scroll-padding, focus-visible, pager, light-theme contrast, and LF', () => {
  const css = readFileSync(join(ROOT, 'src', 'screener.css'), 'utf8');
  assert.equal(css.includes('\r\n'), false, 'src/screener.css must use LF');
  assert.match(css, /\.scan-table\s*\{[^}]*scroll-padding-top:\s*28px;/);
  assert.match(css, /th\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.match(css, /:is\(button,\s*summary\):focus-visible/);
  assert.match(css, /\.scan-pager\s*\{/);
  assert.match(css, /:root\[data-tv-theme="light"\][\s\S]*--ui-warn-text/);
  assert.match(css, /:root\[data-tv-theme="light"\][\s\S]*--ui-ok-text/);
  assert.match(css, /:root\[data-tv-theme="light"\][\s\S]*--ui-bad-text/);
});
