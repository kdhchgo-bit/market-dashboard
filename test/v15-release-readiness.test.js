import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTENT_TYPES, createRouteLocator } from '../shared/app-routes.mjs';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { mountWatchlist } from '../src/watchlist.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
      toggle: (c, f) => (f === undefined ? (classSet.has(c) ? classSet.delete(c) : classSet.add(c)) : (f ? classSet.add(c) : classSet.delete(c))),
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
      return { _isFragment: true, children: [], append(n) { this.children.push(n); }, appendChild(n) { this.children.push(n); } };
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

test('V15-1: custom self-made app icons exist, are valid multi-size ICO/PNG/SVG, and are wired into routes', () => {
  const icoPath = join(ROOT_DIR, 'build', 'icon.ico');
  const pngPath = join(ROOT_DIR, 'build', 'icon.png');
  const svgPath = join(ROOT_DIR, 'build', 'icon.svg');

  assert.equal(existsSync(icoPath), true, 'build/icon.ico must exist');
  assert.equal(existsSync(pngPath), true, 'build/icon.png must exist');
  assert.equal(existsSync(svgPath), true, 'build/icon.svg must exist');

  // Verify ICO header and multi-resolution frames (at least 16, 32, 48, 256)
  const ico = readFileSync(icoPath);
  assert.equal(ico.readUInt16LE(0), 0, 'ICO reserved must be 0');
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type must be 1');
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 4, `ICO must contain at least 4 sizes, found ${count}`);
  const widths = new Set();
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const w = ico[off] === 0 ? 256 : ico[off];
    const bytesInRes = ico.readUInt32LE(off + 8);
    const imgOff = ico.readUInt32LE(off + 12);
    assert.ok(bytesInRes > 0 && imgOff + bytesInRes <= ico.length, `ICO frame ${i} bounds valid`);
    assert.equal(ico.subarray(imgOff, imgOff + 8).equals(PNG_MAGIC), true, `ICO frame ${i} must be valid PNG`);
    widths.add(w);
  }
  for (const sz of [16, 32, 48, 256]) {
    assert.equal(widths.has(sz), true, `ICO must include ${sz}px frame`);
  }

  // Verify PNG 256x256
  const png = readFileSync(pngPath);
  assert.equal(png.subarray(0, 8).equals(PNG_MAGIC), true, 'build/icon.png must have PNG header');
  assert.equal(png.readUInt32BE(16), 256, 'build/icon.png width must be 256');
  assert.equal(png.readUInt32BE(20), 256, 'build/icon.png height must be 256');

  // Verify SVG
  const svg = readFileSync(svgPath, 'utf8');
  assert.match(svg, /<svg\b[^>]*viewBox="0 0 256 256"/);

  // Verify routes & content types
  assert.equal(CONTENT_TYPES['.ico'], 'image/x-icon');
  assert.equal(CONTENT_TYPES['.png'], 'image/png');
  assert.equal(CONTENT_TYPES['.svg'], 'image/svg+xml');
  assert.equal(CONTENT_TYPES['.txt'], 'text/plain; charset=utf-8');

  const locate = createRouteLocator({ root: ROOT_DIR });
  assert.equal(locate('/favicon.ico'), icoPath);
  assert.equal(locate('/icon.png'), pngPath);
  assert.equal(locate('/icon.svg'), svgPath);
  assert.equal(locate('/THIRD_PARTY_LICENSES.txt'), join(ROOT_DIR, 'THIRD_PARTY_LICENSES.txt'));
});

test('V15-2 & V15-3: product name/version consistency and NSIS installer config', () => {
  const rootPkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'));
  const electronPkg = JSON.parse(readFileSync(join(ROOT_DIR, 'electron', 'package.json'), 'utf8'));
  const builderCfg = JSON.parse(readFileSync(join(ROOT_DIR, 'electron', 'electron-builder.json'), 'utf8'));

  assert.equal(builderCfg.productName, 'Market Desk');
  assert.equal(electronPkg.version, rootPkg.version, 'electron/package.json version must match root package.json');

  assert.equal(builderCfg.win?.icon, 'build/icon.ico');
  assert.equal(builderCfg.nsis?.installerIcon, 'build/icon.ico');
  assert.equal(builderCfg.nsis?.uninstallerIcon, 'build/icon.ico');
  assert.equal(builderCfg.nsis?.installerHeaderIcon, 'build/icon.ico');
  assert.equal(builderCfg.nsis?.deleteAppDataOnUninstall, false);
  assert.equal(builderCfg.nsis?.language, '1042');
  for (const asset of ['build/icon.ico', 'build/icon.png', 'build/icon.svg']) {
    assert.equal(builderCfg.files.includes(asset), true, `electron-builder files must include ${asset}`);
  }

  const indexHtml = readFileSync(join(ROOT_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, new RegExp(`data-app-version="${rootPkg.version.replace(/\./g, '\\.')}"`));
});

test('V15-4 & V15-5: unsigned SmartScreen notice and open-source license viewer in Settings, README, and PACKAGING_GUIDE', async () => {
  const readme = readFileSync(join(ROOT_DIR, 'README.md'), 'utf8');
  assert.match(readme, /SmartScreen/);
  assert.match(readme, /추가 정보/);
  assert.match(readme, /THIRD_PARTY_LICENSES\.txt/);

  const guide = readFileSync(join(ROOT_DIR, 'electron', 'PACKAGING_GUIDE.md'), 'utf8');
  assert.match(guide, /build\/icon\.ico/);
  assert.match(guide, /deleteAppDataOnUninstall/);
  assert.match(guide, /12개 구성요소/);

  const doc = createFakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  try {
    const panel = mountSettingsPanel(host, {
      callApp: async action => {
        if (action === 'app.licenses') {
          return { text: 'Market Desk — Third-Party Software Licenses and Notices\n1. OpenAlgo Charts' };
        }
        if (action === 'settings.get') {
          return {
            closeToTray: true,
            desktopNotifications: true,
            autoStart: false,
            userDataDir: 'C:\\Users\\test\\AppData\\Roaming\\Market Desk',
            appInfo: {
              productName: 'Market Desk',
              version: '1.0.0',
              signed: false,
              runtime: 'electron',
              licensePath: '/THIRD_PARTY_LICENSES.txt',
            },
          };
        }
        if (action === 'secrets.status') {
          return { encryptionAvailable: true, configured: {}, alpacaFeed: 'iex' };
        }
        return {};
      },
    });

    await panel.open();

    const productEl = host.querySelector('[data-app-product-name]');
    const versionEl = host.querySelector('[data-app-version]');
    const unsignedEl = host.querySelector('[data-unsigned-notice]');
    const toggleBtn = host.querySelector('[data-license-toggle]');
    const viewer = host.querySelector('[data-license-viewer]');

    assert.equal(productEl?.textContent, 'Market Desk');
    assert.match(versionEl?.textContent || '', /v1\.0\.0/);
    assert.match(unsignedEl?.textContent || '', /코드 서명.*SmartScreen.*추가 정보/);
    assert.equal(viewer?.hidden, true);

    toggleBtn.click();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(viewer.hidden, false);
    assert.match(viewer.textContent, /Third-Party Software Licenses/);

    toggleBtn.click();
    assert.equal(viewer.hidden, true);
    panel.destroy();
  } finally {
    doc.body.replaceChildren();
  }
});

test('V15-6: first-run empty watchlist shows starter actions and populates default crypto symbols on click', () => {
  const store = new Map();
  const origDoc = globalThis.document;
  const origStorage = globalThis.localStorage;
  const origWin = globalThis.window;

  const doc = createFakeDocument();
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };

  try {
    const host = doc.createElement('div');
    let openedScreener = 0;
    let openedSettings = 0;
    const ctrl = mountWatchlist(host, {
      selectSymbol() {},
      onOpenScreener: () => { openedScreener += 1; },
      onOpenSettings: () => { openedSettings += 1; },
    });

    const emptyCard = host.querySelector('[data-first-run-empty]');
    const starterBtn = host.querySelector('[data-starter-watchlist]');
    const screenerBtn = host.querySelector('[data-open-screener]');
    const settingsBtn = host.querySelector('[data-open-settings]');

    assert.ok(emptyCard, 'first-run empty card must render');
    assert.equal(emptyCard.hidden, false, 'empty card must be visible on first run');
    assert.ok(starterBtn, 'starter watchlist button must exist');
    assert.ok(screenerBtn, 'open screener button must exist');
    assert.ok(settingsBtn, 'open settings button must exist');

    screenerBtn.click();
    settingsBtn.click();
    assert.equal(openedScreener, 1);
    assert.equal(openedSettings, 1);

    starterBtn.click();
    assert.equal(emptyCard.hidden, true, 'empty card must hide after adding starter symbols');
    const saved = JSON.parse(store.get('market-desk.screener.watchlist.v1') || '[]');
    assert.deepEqual(saved.map(s => s.symbol), ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

    ctrl.destroy();
  } finally {
    globalThis.document = origDoc;
    globalThis.localStorage = origStorage;
    globalThis.window = origWin;
  }
});
