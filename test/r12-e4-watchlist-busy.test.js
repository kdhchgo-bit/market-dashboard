// 진행 중인 새로고침이 새로 받을 시세가 없는 렌더에 중단돼도 새로고침 버튼의 로딩 표시가 남지 않아야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';

import { mountWatchlist } from '../src/watchlist.js';

const WATCH_KEY = 'market-desk.screener.watchlist.v1';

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
      this.title = '';
      this._text = '';
      this._classes = new Set();
      this._listeners = new Map();
      this.classList = {
        add: (...cs) => cs.forEach(c => c && this._classes.add(c)),
        remove: (...cs) => cs.forEach(c => this._classes.delete(c)),
        contains: c => this._classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (next) this._classes.add(c);
          else this._classes.delete(c);
          return next;
        },
      };
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    set textContent(v) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = String(v ?? '');
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === 'class') this.className = str;
      else if (k === 'type') this.type = str;
      else if (k === 'title') this.title = str;
      else if (k === 'disabled') this.disabled = true;
      else if (k === 'hidden') this.hidden = true;
      else if (k.startsWith('data-')) this.dataset[toDatasetKey(k)] = str;
    }
    getAttribute(k) {
      if (this.attributes.has(k)) return this.attributes.get(k);
      if (k.startsWith('data-')) {
        const key = toDatasetKey(k);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'disabled') this.disabled = false;
      if (k === 'hidden') this.hidden = false;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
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
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._text = '';
      this.append(...nodes);
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains(target));
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    listenerCount(type) {
      return this._listeners.get(type)?.size ?? 0;
    }
    dispatchEvent(ev) {
      const evt = typeof ev === 'string' ? { type: ev } : { ...ev };
      evt.target ??= this;
      evt.preventDefault ??= () => { evt.defaultPrevented = true; };
      let cur = this;
      while (cur) {
        for (const fn of [...(cur._listeners.get(evt.type) ?? [])]) fn.call(cur, evt);
        cur = cur.parentNode;
      }
      return !evt.defaultPrevented;
    }
    click() { this.dispatchEvent({ type: 'click', target: this }); }
    matches(selector) {
      const matchPart = (el, part) => {
        let rest = part.trim();
        const tag = /^([a-zA-Z0-9_-]+)/.exec(rest);
        if (tag) {
          if (el.tagName !== tag[1].toUpperCase()) return false;
          rest = rest.slice(tag[1].length);
        }
        while (rest.length > 0) {
          if (rest[0] === '.') {
            const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
            if (!m || !el.classList.contains(m[1])) return false;
            rest = rest.slice(m[0].length);
          } else if (rest[0] === '[') {
            const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
            if (!m) return false;
            const [, attr, expected] = m;
            const actual = el.getAttribute(attr);
            if (actual === null) return false;
            if (expected !== undefined && actual !== expected) return false;
            rest = rest.slice(m[0].length);
          } else {
            return false;
          }
        }
        return true;
      };
      return selector.split(',').some(group => {
        const parts = group.trim().split(/\s+/).filter(Boolean);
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
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  }

  const doc = {
    hidden: false,
    activeElement: null,
    createElement: tag => new MiniNode(tag, doc),
    createDocumentFragment: () => new MiniNode('#FRAGMENT', doc),
  };
  return doc;
}

function installEnv(t) {
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    CustomEvent: globalThis.CustomEvent,
  };
  const doc = createFakeDom();
  const store = new Map();
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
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
    constructor(type, init = {}) { this.type = type; this.detail = init.detail ?? null; }
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.localStorage = prev.localStorage;
    globalThis.CustomEvent = prev.CustomEvent;
  });
  return { doc, win, storage };
}

test('R12-e4: refresh button leaves loading state when a cache-only render aborts the running refresh', async t => {
  const { doc, win, storage } = installEnv(t);
  storage.setItem(WATCH_KEY, JSON.stringify([{ exchange: 'crypto', symbol: 'BTCUSDT', name: '비트코인' }]));
  let gate = null;
  const host = doc.createElement('section');
  const wl = mountWatchlist(host, {
    getQuote: async () => {
      if (gate) await gate;
      return { price: 90000, changePct: 1 };
    },
  });
  t.after(() => wl.destroy());
  await new Promise(r => setTimeout(r, 25));

  const refreshBtn = host.querySelector('.watchlist-refresh');
  let release;
  gate = new Promise(r => { release = r; });
  refreshBtn.click();
  assert.equal(refreshBtn.dataset.loading, 'true');

  win.dispatchEvent({ type: 'desk:watchlist-changed' });
  release();
  await new Promise(r => setTimeout(r, 25));

  assert.equal(refreshBtn.dataset.loading, undefined);
  assert.equal(refreshBtn.getAttribute('aria-busy'), null);
});
