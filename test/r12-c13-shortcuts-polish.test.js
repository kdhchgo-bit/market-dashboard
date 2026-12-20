import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHORTCUTS_HELP } from '../src/shortcuts-help.js';
import { createQuickIntervalPrompt } from '../src/shortcuts-quick-interval.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function createCloseDom() {
  class ClassList {
    constructor() { this._set = new Set(); }
    add(...names) { for (const n of names) if (n) this._set.add(n); }
    remove(...names) { for (const n of names) this._set.delete(n); }
    contains(name) { return this._set.has(name); }
  }

  class El {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new ClassList();
      this.hidden = false;
      this.value = '';
      this.textContent = '';
      this._innerHTML = '';
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.head) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    set className(v) {
      this.classList = new ClassList();
      for (const p of String(v).split(/\s+/).filter(Boolean)) this.classList.add(p);
    }
    get className() { return [...this.classList._set].join(' '); }
    set innerHTML(html) {
      this._innerHTML = String(html);
      this.children = [];
      if (this._innerHTML.includes('qi-input')) {
        const preview = new El('span', this.ownerDocument);
        preview.className = 'qi-preview';
        const closeBtn = new El('button', this.ownerDocument);
        closeBtn.className = 'qi-close';
        closeBtn.setAttribute('aria-label', '빠른 주기 창 닫기');
        const input = new El('input', this.ownerDocument);
        input.className = 'qi-input';
        input.setAttribute('type', 'text');
        const hint = new El('div', this.ownerDocument);
        hint.className = 'qi-hint';
        this.appendChild(preview);
        this.appendChild(closeBtn);
        this.appendChild(input);
        this.appendChild(hint);
      }
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(ch) {
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    }
    removeChild(ch) {
      const idx = this.children.indexOf(ch);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        ch.parentNode = null;
      }
    }
    remove() { this.parentNode?.removeChild(this); }
    focus() { this.ownerDocument.activeElement = this; }
    setSelectionRange() {}
    closest() { return null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(type, ev = {}) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
    }
    querySelector(sel) {
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this._find((el) => el.classList.contains(cls));
      }
      const attrMatch = /^([a-z]+)\[([^\]]+)\]$/.exec(sel);
      if (attrMatch) {
        const [, tag, attr] = attrMatch;
        return this._find((el) => el.tagName.toLowerCase() === tag && el.attributes.has(attr));
      }
      return null;
    }
    _find(pred) {
      for (const ch of this.children) {
        if (pred(ch)) return ch;
        const found = ch._find(pred);
        if (found) return found;
      }
      return null;
    }
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => new El(tag, doc),
  };
  doc.head = new El('head', doc);
  doc.body = new El('body', doc);
  return { doc };
}

test('R12-c13: SHORTCUTS_HELP uses plain Korean wording and accurate quick-interval/symbol keys', () => {
  const joined = SHORTCUTS_HELP.map((e) => `${e.keys} ${e.description}`).join('\n');
  for (const banned of ['에디터', '도크', '모달', '토글', '홀드', '스냅', '(Undo)', '(Redo)']) {
    assert.equal(joined.includes(banned), false, `SHORTCUTS_HELP still contains "${banned}"`);
  }

  const quickEntry = SHORTCUTS_HELP.find((e) => e.category === '주기·종목' && e.keys.includes('1~9'));
  assert.ok(quickEntry, 'quick interval entry should specify 1~9 (not 0~9)');
  assert.match(quickEntry.description, /0은 보기 초기화/);

  const symEntry = SHORTCUTS_HELP.find((e) => e.category === '주기·종목' && e.keys.includes('A~Z'));
  assert.ok(symEntry, 'symbol search entry should exist');
  assert.match(symEntry.keys, /D·W·M·S 제외/);
});

test('R12-c13: quick-interval close button, persistent is-error after shake, and unsupported interval guidance', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { doc } = createCloseDom();
  const triggerBtn = doc.createElement('button');
  doc.body.appendChild(triggerBtn);
  triggerBtn.focus();

  const prompt = createQuickIntervalPrompt({
    doc,
    validIntervals: ['1m', '5m', '15m', '1h', 'D'],
  });

  const popup = doc.body.querySelector('.quick-interval-popup');
  const closeBtn = popup.querySelector('.qi-close');
  const input = popup.querySelector('.qi-input');
  const hint = popup.querySelector('.qi-hint');
  assert.ok(closeBtn, 'close button should exist');
  assert.equal(closeBtn.getAttribute('aria-label'), '빠른 주기 창 닫기');

  // Unsupported interval (syntax valid 7m, not in validIntervals) shows specific guidance
  prompt.openWithChar('7');
  assert.equal(prompt.handleKeyDown({ key: 'Enter', preventDefault() {} }), true);
  assert.equal(prompt.isOpen(), true);
  assert.equal(popup.classList.contains('is-invalid'), true);
  assert.equal(popup.classList.contains('is-error'), true);
  assert.match(hint.textContent, /지원하지 않는 주기/);

  // After 320ms shake ends, is-invalid is removed but is-error & aria-invalid persist
  t.mock.timers.tick(320);
  assert.equal(popup.classList.contains('is-invalid'), false);
  assert.equal(popup.classList.contains('is-error'), true);
  assert.equal(input.getAttribute('aria-invalid'), 'true');

  // Clicking close button closes popup, clears error state, and restores focus
  closeBtn.dispatchEvent('click');
  assert.equal(prompt.isOpen(), false);
  assert.equal(popup.classList.contains('is-error'), false);
  assert.equal(doc.activeElement, triggerBtn);

  // Escape on close button closes popup and stops propagation
  prompt.openWithChar('5');
  let escPrevented = false;
  let escStopped = false;
  closeBtn.dispatchEvent('keydown', {
    key: 'Escape',
    preventDefault() { escPrevented = true; },
    stopPropagation() { escStopped = true; },
  });
  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);
  assert.equal(prompt.isOpen(), false);
  assert.equal(doc.activeElement, triggerBtn);

  prompt.destroy();
});

test('R12-c13: quick-interval.css and tv-theme.css polish narrow viewport, focus ring, and light theme contrast', () => {
  const qiCss = read('src/shortcuts-quick-interval.css');
  assert.match(qiCss, /width:\s*min\(296px,\s*calc\(100vw - 24px\)\)/);
  assert.match(qiCss, /\.qi-input[\s\S]*height:\s*32px/);
  assert.match(qiCss, /\.qi-close[\s\S]*height:\s*28px/);
  assert.match(qiCss, /\.qi-input:focus[\s\S]*outline:\s*2px solid var\(--accent/);
  assert.match(qiCss, /\.qi-close:focus-visible[\s\S]*outline:\s*2px solid var\(--accent/);
  assert.match(qiCss, /var\(--shadow-pop/);
  assert.match(qiCss, /var\(--accent-text/);

  const tvCss = read('src/tv-theme.css');
  assert.equal(tvCss.includes('\r\n'), false, 'tv-theme.css must stay LF-only');
  const startIdx = tvCss.indexOf('/* R12-c13 시작 */');
  const endIdx = tvCss.indexOf('/* R12-c13 끝 */');
  assert.ok(startIdx > 0 && endIdx > startIdx, 'R12-c13 block must exist at end of tv-theme.css');
  const block = tvCss.slice(startIdx, endIdx);
  assert.match(block, /\.shortcuts-group-title/);
  assert.match(block, /:root\[data-tv-theme="light"\] \.shortcuts-list kbd/);
  assert.match(block, /:root\[data-tv-theme="light"\] \.shortcuts-list li/);
  assert.match(block, /\.shortcuts-close:focus-visible/);
});
