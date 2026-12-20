import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mountWatchlist } from '../src/watchlist.js';
import { mountScreener } from '../src/screener.js';
import { deskClient } from '../src/desk-client.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function toDatasetKey(attr) {
  return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function createFakeDom() {
  class MiniNode {
    constructor(tag = 'div', ownerDocument = null) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = ownerDocument;
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.draggable = false;
      this.value = '';
      this.type = '';
      this.name = '';
      this.title = '';
      this.id = '';
      this.colSpan = 1;
      this.scrollTop = 0;
      this._text = '';
      this._classes = new Set();
      this._listeners = new Map();
      this.onclick = null;
      this.oninput = null;
      this.onchange = null;
      this.classList = {
        add: (...cs) => cs.forEach(c => c && this._classes.add(c)),
        remove: (...cs) => cs.forEach(c => this._classes.delete(c)),
        contains: c => this._classes.has(c),
        toggle: (c, f) => {
          const next = f === undefined ? !this._classes.has(c) : Boolean(f);
          if (next) this._classes.add(c);
          else this._classes.delete(c);
          return next;
        },
      };
    }
    get className() {
      return [...this._classes].join(' ');
    }
    set className(v) {
      this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean));
    }
    get textContent() {
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this._text = String(v ?? '');
    }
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
      if (k === 'value') this.value = str;
      if (k === 'class') this.className = str;
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
      if (k.startsWith('data-')) this.dataset[toDatasetKey(k)] = str;
    }
    getAttribute(k) {
      if (this.attributes.has(k)) return this.attributes.get(k);
      if (k.startsWith('data-')) {
        const key = toDatasetKey(k);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }
    hasAttribute(k) {
      if (this.attributes.has(k)) return true;
      if (k.startsWith('data-')) return Object.hasOwn(this.dataset, toDatasetKey(k));
      return false;
    }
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
        if (n.parentNode) {
          n.parentNode.children = n.parentNode.children.filter(c => c !== n);
        }
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(n) {
      this.append(n);
      return n;
    }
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
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains(target));
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const e = typeof ev === 'string' ? { type: ev } : ev;
      e.target ??= this;
      e.preventDefault ??= () => { e.defaultPrevented = true; };
      e.stopPropagation ??= () => {};
      for (const fn of [...(this._listeners.get(e.type) ?? [])]) fn(e);
      if (e.type === 'click' && typeof this.onclick === 'function') this.onclick(e);
      if (e.type === 'input' && typeof this.oninput === 'function') this.oninput(e);
      if (e.type === 'change' && typeof this.onchange === 'function') this.onchange(e);
      return !e.defaultPrevented;
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
    matches(selector) {
      const matchPart = (el, part) => {
        if (!part) return false;
        let rest = part;
        const tag = /^([a-zA-Z0-9_-]+)/.exec(rest);
        if (tag) {
          if (el.tagName !== tag[1].toUpperCase()) return false;
          rest = rest.slice(tag[1].length);
        }
        while (rest.length) {
          if (rest[0] === '#') {
            const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
            if (!m || el.id !== m[1]) return false;
            rest = rest.slice(m[0].length);
          } else if (rest[0] === '.') {
            const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
            if (!m || !el.classList.contains(m[1])) return false;
            rest = rest.slice(m[0].length);
          } else if (rest[0] === '[') {
            const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
            if (!m) return false;
            const [, attr, expected] = m;
            if (!el.hasAttribute(attr)) return false;
            if (expected !== undefined && el.getAttribute(attr) !== expected) return false;
            rest = rest.slice(m[0].length);
          } else {
            return false;
          }
        }
        return true;
      };
      return selector.split(',').some(sel => {
        const parts = sel.trim().split(/\s+/).filter(Boolean);
        if (!parts.length || !matchPart(this, parts[parts.length - 1])) return false;
        let cur = this.parentNode;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !matchPart(cur, parts[i])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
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
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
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

  const doc = {
    hidden: false,
    activeElement: null,
    createElement(tag) {
      return new MiniNode(tag, doc);
    },
    createDocumentFragment() {
      return new MiniNode('#FRAGMENT', doc);
    },
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
  };
  return { doc, MiniNode };
}

function installFakeEnv(t) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
  };
  const { doc } = createFakeDom();
  const store = new Map();
  const listeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  const storage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = storage;
  globalThis.CustomEvent = class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };
  globalThis.Event = class Event {
    constructor(type) {
      this.type = type;
    }
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.localStorage = prev.localStorage;
    globalThis.CustomEvent = prev.CustomEvent;
    globalThis.Event = prev.Event;
  });
  return { doc, win, storage, store };
}

const flushMicrotasks = () => new Promise(r => setTimeout(r, 15));

test('R11-B10-1: empty watchlist renders search-focus action, preserves required copy, and localizes search errors', async t => {
  const { doc } = installFakeEnv(t);
  const host = doc.createElement('section');

  let searchMode = 'empty';
  const wl = mountWatchlist(host, {
    selectSymbol() {},
    onOpenScreener() {},
    onOpenSettings() {},
    searchSymbols: async () => {
      if (searchMode === 'network-err') throw new Error('Failed to fetch');
      if (searchMode === 'timeout-err') throw new Error('Request timed out');
      return [];
    },
  });
  t.after(() => wl.destroy());

  const empty = host.querySelector('p.watchlist-empty');
  assert.equal(empty.textContent, '등록된 관심종목이 없습니다. 스크리너에서 ☆를 눌러 추가하세요.');

  const focusSearchBtn = host.querySelector('[data-focus-watchlist-search]');
  assert.ok(focusSearchBtn, 'empty watchlist must provide search-focus next action button');
  focusSearchBtn.click();
  const searchInput = host.querySelector('.watchlist-search');
  assert.equal(doc.activeElement, searchInput, 'clicking search button focuses watchlist search input');

  searchInput.value = 'ZZZZ';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  const emptyNote = host.querySelector('.watchlist-search-note');
  assert.match(emptyNote.textContent, /검색 결과가 없습니다/);
  assert.match(emptyNote.textContent, /티커/);

  searchMode = 'network-err';
  searchInput.value = 'AAPL';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  assert.equal(host.querySelector('.watchlist-search-note').textContent.includes('Failed to fetch'), false);
  assert.match(host.querySelector('.watchlist-search-note').textContent, /네트워크 연결/);

  searchMode = 'timeout-err';
  searchInput.value = 'MSFT';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks();
  assert.equal(host.querySelector('.watchlist-search-note').textContent.includes('timed out'), false);
  assert.match(host.querySelector('.watchlist-search-note').textContent, /초과/);
});

test('R11-B10-2: screener empty/initial/filtered/saved/error states provide actionable next-step buttons and Korean errors', async t => {
  const { doc } = installFakeEnv(t);
  const origGetScreener = deskClient.getScreener;
  t.after(() => { deskClient.getScreener = origGetScreener; });

  let mode = 'ok';
  let calls = 0;
  deskClient.getScreener = async ({ group }) => {
    calls += 1;
    if (mode === 'net-err') throw new Error('Failed to fetch');
    return {
      asOf: 1732500000,
      rankedAt: '2026-11-25T00:00:00Z',
      total: 1,
      withinTop100: 1,
      next: null,
      items: [
        {
          exchange: group === 'kr' ? 'kr' : group === 'us' ? 'us' : 'crypto',
          symbol: group === 'kr' ? '005930' : group === 'us' ? 'AAPL' : 'BTCUSDT',
          name: group === 'kr' ? '삼성전자' : group === 'us' ? 'Apple' : '비트코인',
          rank: 1,
          close: 100,
          rsi: 55,
          relativeVolume: 1.5,
          barTime: 1732492800,
          source: 'test',
        },
      ],
    };
  };

  let openedSettings = 0;
  let openedWatchlist = 0;
  let access = { kr: false, us: false, usDepth: false };

  const panel = doc.createElement('aside');
  const screener = mountScreener({
    getMarket: () => 'crypto',
    getAccess: () => access,
    onOpenSettings: () => { openedSettings += 1; },
    onOpenWatchlist: () => { openedWatchlist += 1; },
    container: panel,
  });
  t.after(() => screener.destroy());

  // 1. Initial pre-active state renders start button instead of blank tbody
  const startBtn = panel.querySelector('[data-screener-retry]');
  assert.ok(startBtn, 'initial screener state must offer a start-loading button');
  assert.match(panel.querySelector('[data-progress]').textContent, /대기/);

  // 2. Load data
  screener.setActive(true);
  await flushMicrotasks();
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 1);

  // Access guide hidden on crypto
  const accessGuide = panel.querySelector('[data-screener-access-guide]');
  assert.equal(accessGuide.hidden, true);

  // 3. Saved view empty state offers "전체 종목 보기" and "관심종목 열기"
  const viewSelect = panel.querySelector('select[name="view"]');
  viewSelect.value = 'saved';
  viewSelect.dispatchEvent({ type: 'change' });
  const showAllBtn = panel.querySelector('[data-screener-show-all]');
  const openWlBtn = panel.querySelector('[data-open-watchlist]');
  assert.ok(showAllBtn, 'empty saved view must render show-all button');
  assert.ok(openWlBtn, 'empty saved view must render open-watchlist button');
  openWlBtn.click();
  assert.equal(openedWatchlist, 1);
  showAllBtn.click();
  assert.equal(viewSelect.value, 'all');
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 1);

  // 4. Filter mismatch empty state offers inline "필터 초기화"
  const rsiMin = panel.querySelector('input[name="rsiMin"]');
  rsiMin.value = '95';
  rsiMin.dispatchEvent({ type: 'input' });
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 0);
  const inlineResetBtn = panel.querySelector('[data-screener-reset-empty]');
  assert.ok(inlineResetBtn, 'empty filtered result must render inline filter reset button');
  inlineResetBtn.click();
  assert.equal(rsiMin.value, '');
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 1);

  // 5. Switch to KR without API key -> shows API key guidance bar & click opens settings
  const marketSelect = panel.querySelector('select[name="market"]');
  marketSelect.value = 'kr';
  marketSelect.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.equal(accessGuide.hidden, false);
  assert.match(accessGuide.textContent, /키움 API 키/);
  const guideSettingsBtn = accessGuide.querySelector('[data-open-settings]');
  assert.ok(guideSettingsBtn);
  guideSettingsBtn.click();
  assert.equal(openedSettings, 1);

  // Saving API key hides the guidance bar on refreshAccess()
  access = { kr: true, us: true, usDepth: true };
  screener.refreshAccess();
  assert.equal(accessGuide.hidden, true);

  // 6. Network failure localizes English error and provides retry button
  mode = 'net-err';
  const beforeCalls = calls;
  screener.refresh();
  await flushMicrotasks();
  const tbodyText = panel.querySelector('tbody').textContent;
  assert.equal(tbodyText.includes('Failed to fetch'), false, 'raw English error must not leak');
  assert.match(tbodyText, /네트워크 연결/);
  const retryBtn = panel.querySelector('[data-screener-retry]');
  assert.ok(retryBtn, 'error empty state must render retry button');
  mode = 'ok';
  retryBtn.click();
  await flushMicrotasks();
  assert.ok(calls > beforeCalls);
  assert.equal(panel.querySelectorAll('tbody tr[data-key]').length, 1);
});

test('R11-B10-3: index.html, main.js, detached.js, and tv-theme.css wire first-run next actions, Korean labels, and clean empty card CSS', () => {
  const indexHtml = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const mainSrc = readFileSync(join(ROOT, 'src', 'main.js'), 'utf8');
  const detachedSrc = readFileSync(join(ROOT, 'src', 'detached.js'), 'utf8');
  const tvCss = readFileSync(join(ROOT, 'src', 'tv-theme.css'), 'utf8');
  const screenerCss = readFileSync(join(ROOT, 'src', 'screener.css'), 'utf8');

  for (const [name, content] of [
    ['index.html', indexHtml],
    ['src/main.js', mainSrc],
    ['src/detached.js', detachedSrc],
    ['src/tv-theme.css', tvCss],
    ['src/screener.css', screenerCss],
  ]) {
    assert.equal(content.includes('\r\n'), false, `${name} must use LF line endings`);
  }

  assert.ok(indexHtml.includes('id="feed-settings-action"'), 'status bar exposes API key settings shortcut button');
  assert.ok(indexHtml.includes('id="strategy-open-editor"'), 'strategy-results empty state exposes open-editor button');

  assert.match(mainSrc, /defaultAccessFeedGuidance/);
  assert.match(mainSrc, /syncFeedSettingsAction/);
  assert.match(mainSrc, /getAccess:\s*\(\)\s*=>\s*\(\{\s*\.\.\.access\s*\}\)/);
  assert.match(mainSrc, /onOpenWatchlist:\s*\(\)\s*=>\s*panelManager\?\.openRightTab\('watchlist'\)/);
  assert.match(mainSrc, /screenerCtrl\.refreshAccess\?\.\(\)/);
  assert.equal(mainSrc.includes("return 'Upbit';"), false, 'main.js uses Korean 업비트 instead of raw Upbit');

  assert.match(detachedSrc, /getAccess:\s*\(\)\s*=>\s*\(\{\s*\.\.\.state\.access\s*\}\)/);
  assert.match(detachedSrc, /activePanel\?\.refreshAccess\?\.\(\)/);

  assert.match(tvCss, /\.watchlist-empty-card\s+\.watchlist-empty\s*\{[^}]*border:\s*0;/);
  assert.match(tvCss, /\.desk-status-bar\s+\.status-action-btn/);
  assert.match(tvCss, /\.strategy-empty-btn/);
});
