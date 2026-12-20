import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { WebSocket } from 'ws';
import { startDeskService } from '../server/server.mjs';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { mountWatchlist } from '../src/watchlist.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function createFakeElement(tag, doc) {
  const attrs = new Map();
  const listeners = new Map();
  const classSet = new Set();
  const el = {
    tagName: String(tag).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    children: [],
    hidden: false,
    disabled: false,
    value: '',
    checked: false,
    draggable: false,
    style: {},
    dataset: new Proxy({}, {
      get(_t, prop) {
        const key = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        return attrs.get(key);
      },
      set(_t, prop, val) {
        const key = 'data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        attrs.set(key, String(val));
        return true;
      },
    }),
    get className() {
      return [...classSet].join(' ');
    },
    set className(v) {
      classSet.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c);
    },
    classList: {
      add: (...cs) => cs.forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
      toggle: (c, f) => (f === undefined
        ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c))
        : (f ? classSet.add(c) : classSet.delete(c))),
    },
    _text: '',
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    },
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    },
    appendChild(node) {
      if (!node) return node;
      if (node._isFragment) {
        for (const c of node.children) this.appendChild(c);
        node.children = [];
        return node;
      }
      node.parentNode = this;
      this.children.push(node);
      return node;
    },
    replaceChildren(...nodes) {
      this.children = [];
      this._text = '';
      this.append(...nodes);
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const e = typeof evt === 'string' ? { type: evt } : evt;
      e.target = e.target ?? this;
      e.preventDefault = e.preventDefault ?? (() => {});
      for (const fn of [...(listeners.get(e.type) ?? [])]) fn(e);
      return true;
    },
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    },
    focus() {
      doc.activeElement = this;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains?.(target));
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    },
    querySelectorAll(sel) {
      const out = [];
      const matches = node => {
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          const eqIdx = inner.indexOf('=');
          if (eqIdx === -1) return node.hasAttribute(inner);
          const k = inner.slice(0, eqIdx);
          const v = inner.slice(eqIdx + 1).replace(/^["']|["']$/g, '');
          return node.getAttribute(k) === v;
        }
        if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
        return node.tagName === sel.toUpperCase();
      };
      const walk = node => {
        for (const c of node.children) {
          if (matches(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

function createFakeDocument() {
  const doc = {
    activeElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return createFakeElement(tag, doc);
    },
    createDocumentFragment() {
      return {
        _isFragment: true,
        children: [],
        append(n) { this.children.push(n); },
        appendChild(n) { this.children.push(n); },
      };
    },
    addEventListener() {},
    removeEventListener() {},
    querySelector(sel) {
      return this.head?.querySelector(sel) ?? this.body?.querySelector(sel) ?? null;
    },
  };
  doc.head = createFakeElement('head', doc);
  doc.body = createFakeElement('body', doc);
  return doc;
}

test('W11-1: web bridge (src/ws-port.js) forwards app.licenses to server and settings panel renders full license text', async () => {
  const emptyDataDir = mkdtempSync(join(tmpdir(), 'md-w11-empty-'));
  const service = await startDeskService({
    port: 0,
    dataDirectory: emptyDataDir,
    quiet: true,
  });

  try {
    const wsPortCode = readFileSync(join(ROOT_DIR, 'src', 'ws-port.js'), 'utf8');
    const listeners = new Map();
    const pendingApp = new Map();

    const fakeWindow = {
      location: {
        protocol: 'http:',
        port: String(service.port),
        origin: `http://127.0.0.1:${service.port}`,
        href: `http://127.0.0.1:${service.port}/?t=${encodeURIComponent(service.token)}`,
      },
      sessionStorage: {
        _m: new Map(),
        getItem(k) { return this._m.get(k) ?? null; },
        setItem(k, v) { this._m.set(k, String(v)); },
      },
      history: { state: null, replaceState() {} },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      postMessage(data) {
        if (data?.type === 'desk-app-res' && pendingApp.has(data.id)) {
          const { resolve, reject } = pendingApp.get(data.id);
          pendingApp.delete(data.id);
          if (data.ok) resolve(data.data);
          else reject(new Error(data.error || '앱 요청 실패'));
        }
      },
    };
    const fakeDocument = {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
    };

    class BrowserWS extends WebSocket {
      constructor(url) {
        super(url, { headers: { Origin: `http://127.0.0.1:${service.port}` } });
      }
    }

    const ctx = vm.createContext({
      window: fakeWindow,
      document: fakeDocument,
      URL,
      URLSearchParams,
      WebSocket: BrowserWS,
      MessageChannel,
      setTimeout,
      clearTimeout,
      console,
    });
    vm.runInContext(wsPortCode, ctx);
    await new Promise(r => setTimeout(r, 150));

    let callSeq = 0;
    const callAppViaWsPort = (action, params = {}) => new Promise((resolve, reject) => {
      const id = `w11-${++callSeq}`;
      pendingApp.set(id, { resolve, reject });
      for (const fn of listeners.get('message') ?? []) {
        fn({
          source: fakeWindow,
          origin: fakeWindow.location.origin,
          data: { type: 'desk-app-call', id, action, params },
        });
      }
    });

    const doc = createFakeDocument();
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const panel = mountSettingsPanel(host, { callApp: callAppViaWsPort });
    await panel.open();

    const versionEl = host.querySelector('[data-app-version]');
    assert.match(versionEl?.textContent || '', /v\d+\.\d+\.\d+\s*·\s*웹/);

    const toggleBtn = host.querySelector('[data-license-toggle]');
    const viewer = host.querySelector('[data-license-viewer]');
    assert.equal(viewer.hidden, true);

    toggleBtn.click();
    await new Promise(r => setTimeout(r, 150));
    assert.equal(viewer.hidden, false);
    assert.match(viewer.textContent, /Third-Party Software Licenses/i);
    assert.equal(viewer.textContent.includes('설치 폴더의 THIRD_PARTY_LICENSES.txt'), false);

    panel.destroy();
    for (const fn of listeners.get('beforeunload') ?? []) fn();
  } finally {
    await service.close();
  }
});

test('W11-2: Electron bridge preload allows app.licenses and main.mjs includes resourcesPath fallback', () => {
  const preloadSrc = readFileSync(join(ROOT_DIR, 'electron', 'preload.cjs'), 'utf8');
  assert.match(preloadSrc, /'app\.licenses':\s*true/);

  const mainSrc = readFileSync(join(ROOT_DIR, 'electron', 'main.mjs'), 'utf8');
  assert.match(mainSrc, /'app\.licenses':\s*async/);
  assert.ok(mainSrc.includes("join(root, 'THIRD_PARTY_LICENSES.txt')"));
  assert.ok(mainSrc.includes("join(process.resourcesPath, 'THIRD_PARTY_LICENSES.txt')"));
});

test('W11-3: watchlist starter button adds default crypto symbols atomically (1 write, 1 event) and restores keyboard focus', () => {
  const store = new Map();
  let setCalls = 0;
  let dispatched = 0;

  const origDoc = globalThis.document;
  const origStorage = globalThis.localStorage;
  const origWin = globalThis.window;

  const doc = createFakeDocument();
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { setCalls += 1; store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent(evt) {
      if (evt?.type === 'desk:watchlist-changed') dispatched += 1;
    },
  };

  try {
    const host = doc.createElement('div');
    const ctrl = mountWatchlist(host, {
      selectSymbol() {},
      onOpenScreener() {},
      onOpenSettings() {},
    });

    const starterBtn = host.querySelector('[data-starter-watchlist]');
    starterBtn.focus();
    assert.equal(doc.activeElement, starterBtn);

    starterBtn.click();

    assert.equal(setCalls, 1, 'starter button must write localStorage once atomically');
    assert.equal(dispatched, 1, 'starter button must dispatch desk:watchlist-changed once');
    const saved = JSON.parse(store.get('market-desk.screener.watchlist.v1') || '[]');
    assert.deepEqual(saved.map(s => s.symbol), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

    const firstSelectBtn = host.querySelector('.watchlist-select');
    assert.ok(firstSelectBtn, 'first watchlist item button must exist');
    assert.equal(doc.activeElement, firstSelectBtn, 'focus must move out of hidden emptyCard onto first item');

    ctrl.destroy();
  } finally {
    globalThis.document = origDoc;
    globalThis.localStorage = origStorage;
    globalThis.window = origWin;
  }
});

test('W11-4: settings panel web mode uses accurate Korean wording, notifies onAccessChanged on feed change, and formats storage errors consistently', async () => {
  const doc = createFakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  let savedFeed = 'iex';
  const accessEvents = [];
  const toasts = [];

  try {
    const panel = mountSettingsPanel(host, {
      callApp: async (action, params) => {
        if (action === 'settings.get') {
          return {
            closeToTray: false,
            desktopNotifications: false,
            autoStart: false,
            alpacaFeed: savedFeed,
            userDataDir: '/tmp/md-web-data',
            appInfo: { productName: 'Market Desk', version: '1.0.0', signed: false, runtime: 'web' },
          };
        }
        if (action === 'secrets.status') {
          return {
            encryptionAvailable: false,
            mode: 'web',
            configured: {},
            alpacaFeed: savedFeed,
          };
        }
        if (action === 'settings.save') {
          if (params?.alpacaFeed) savedFeed = params.alpacaFeed;
          return {
            closeToTray: false,
            desktopNotifications: false,
            autoStart: false,
            alpacaFeed: savedFeed,
            userDataDir: '/tmp/md-web-data',
          };
        }
        return {};
      },
      callEngine: async (method) => {
        if (method === 'storage.status') {
          throw new Error('');
        }
        return {};
      },
      onAccessChanged: payload => { accessEvents.push(payload); },
      onToast: (msg, kind) => { toasts.push({ msg, kind }); },
    });

    await panel.open();

    const storageStatus = host.querySelector('[data-storage-status]');
    assert.equal(storageStatus?.textContent, '저장 용량 조회에 실패했습니다.');
    assert.equal(storageStatus?.getAttribute('data-kind'), 'error');

    const feedSelect = host.querySelector('[data-alpaca-feed]');
    feedSelect.value = 'sip';
    const forms = host.querySelectorAll('form');
    forms[1].dispatchEvent({ type: 'submit' });
    await new Promise(r => setTimeout(r, 20));

    const settingsStatus = host.querySelector('[data-settings-status]');
    assert.equal(settingsStatus?.textContent, '설정을 저장했습니다.');
    assert.equal(settingsStatus?.getAttribute('data-kind'), 'success');
    assert.equal(accessEvents.length, 1);
    assert.equal(accessEvents[0].alpacaFeed, 'sip');
    assert.equal(toasts.at(-1)?.msg, '설정을 저장했습니다.');

    panel.destroy();
  } finally {
    doc.body.replaceChildren();
  }
});
