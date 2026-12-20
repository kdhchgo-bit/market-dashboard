import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountSettingsPanel } from '../src/settings-panel.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((i) => {
    const v = parseInt(clean.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createFakeDom() {
  const docListeners = new Map();
  class FakeEl {
    constructor(tag, doc) {
      this.tagName = String(tag).toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.style = {};
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this._text = '';
    }
    get textContent() {
      return this.children.length === 0
        ? this._text
        : this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._text = v == null ? '' : String(v);
      this.children = [];
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    appendChild(n) {
      if (!n) return n;
      n.parentNode = this;
      this.children.push(n);
      return n;
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    focus() { this.ownerDocument.activeElement = this; }
    contains(t) { return t === this || this.children.some((c) => c.contains?.(t)); }
    matches(sel) {
      const m = /^([a-z0-9]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(sel);
      if (m) {
        const [, tag, attr, val] = m;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        const got = this.getAttribute(attr);
        return val === undefined ? got !== null : got === val;
      }
      if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
      return this.tagName === sel.toUpperCase();
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map((s) => s.trim());
      const walk = (node) => {
        for (const c of node.children) {
          if (parts.some((p) => c.matches(p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  }

  const doc = {
    activeElement: null,
    head: null,
    body: null,
    createElement: (tag) => new FakeEl(tag, doc),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  return doc;
}

test('R12-c20-1: Light theme tokens in style.css, ui-theme.css, and tv-theme.css satisfy WCAG AA contrast (>= 4.5:1)', () => {
  const styleCss = read('src/style.css');
  const uiThemeCss = read('src/ui-theme.css');
  const tvThemeCss = read('src/tv-theme.css');

  const styleLight = styleCss.match(/:root\[data-tv-theme="light"\]\s*\{([^}]*)\}/)?.[1] || '';
  for (const token of ['--ok', '--warn', '--bad', '--accent-text', '--muted']) {
    const hex = styleLight.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    assert.ok(hex, `style.css light theme must define ${token}`);
    assert.ok(contrastRatio(hex, '#ffffff') >= 4.5, `style.css ${token} (${hex}) contrast on #ffffff >= 4.5`);
    assert.ok(contrastRatio(hex, '#f8f9fd') >= 4.5, `style.css ${token} (${hex}) contrast on #f8f9fd >= 4.5`);
  }

  const uiLight = uiThemeCss.match(/:root\[data-tv-theme="light"\]\s*\{([^}]*)\}/)?.[1] || '';
  const warnText = uiLight.match(/--ui-warn-text:\s*(#[0-9a-fA-F]{6})/)?.[1];
  assert.ok(warnText, 'ui-theme.css light theme must define --ui-warn-text');
  assert.ok(contrastRatio(warnText, '#fff1db') >= 4.5, `--ui-warn-text (${warnText}) contrast on warn bg >= 4.5`);

  assert.match(styleCss, /:root\[data-tv-theme="light"\]\s+\.q-sample\s*\{[^}]*color:\s*#0369a1/);
  assert.match(tvThemeCss, /:root\[data-tv-theme="light"\],\s*:root\[data-tv-theme="light"\]\s+\.oac-widget\s*\{[^}]*--ok:\s*#057a66/s);
  assert.doesNotMatch(tvThemeCss, /\.oac-topbar\s+button\[aria-pressed="true"\][^}]*#5b9cf6/);
  assert.doesNotMatch(tvThemeCss, /\.oac-pills\s+button\[aria-pressed="true"\][^}]*#5b9cf6/);
  assert.doesNotMatch(tvThemeCss, /\.oac-rail__btn\[aria-pressed="true"\][^}]*#5b9cf6/);
});

test('R12-c20-2: Global scrollbars, focus rings, toggle states, and button heights are unified across owned files', () => {
  const styleCss = read('src/style.css');
  const tvThemeCss = read('src/tv-theme.css');

  // Scrollbar tokens defined for both themes and used in tv-theme.css
  assert.match(styleCss, /--sb-thumb:\s*#363a45/);
  assert.match(styleCss, /:root\[data-tv-theme="light"\][\s\S]*--sb-thumb:\s*#c8ccd6/);
  assert.match(tvThemeCss, /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--sb-thumb\)/);
  assert.match(tvThemeCss, /scrollbar-color:\s*var\(--sb-thumb\)\s+transparent/);

  // Expanded focus-visible selectors including links, summary, tabindex, and OAC widget controls
  assert.match(tvThemeCss, /a:focus-visible,\s*summary:focus-visible,\s*\[tabindex\]:not\(\[tabindex="-1"\]\):focus-visible/);
  assert.match(tvThemeCss, /:root\s+\.oac-widget\s+:is\([^)]*\[tabindex\]:not\(\[tabindex="-1"\]\)\):focus-visible/);

  // Global active toggle rule overrides brown legacy #30271e
  assert.match(tvThemeCss, /button\[aria-pressed="true"\],\s*button\[aria-expanded="true"\]\s*\{[^}]*background:\s*var\(--accent-soft\)/s);

  // Dialog action button heights unified to >= 28px excluding color triggers
  assert.match(tvThemeCss, /\.oac-dialog\s+button:not\(\.oac-color__trigger\)/);
  assert.match(tvThemeCss, /\.oac-dialog__foot\s+button:not\(\.oac-color__trigger\)[^}]*height:\s*28px/);

  // LF line endings preserved on all c20 owned files
  for (const rel of ['src/style.css', 'src/ui-theme.css', 'src/tv-theme.css', 'src/settings-panel.js']) {
    assert.equal(read(rel).includes('\r\n'), false, `${rel} must use LF`);
  }
});

test('R12-c20-3: settings-panel displays disabled reasons via title, uses plain Korean without callApp, and styles aria-expanded cleanly', async () => {
  const settingsSrc = read('src/settings-panel.js');
  assert.equal(settingsSrc.includes('callApp)를 사용할 수 없습니다'), false);
  assert.match(settingsSrc, /\.settings-drawer button\[aria-expanded="true"\]/);
  assert.match(settingsSrc, /\.settings-license-viewer:focus-visible/);

  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const panel = mountSettingsPanel(host, {
    callApp: async (action) => {
      if (action === 'secrets.status') {
        return { encryptionAvailable: false, mode: 'web', configured: {}, alpacaFeed: 'iex' };
      }
      if (action === 'settings.get') {
        return { userDataDir: '/tmp/md' };
      }
      return {};
    },
  });

  await panel.open();

  const saveSecretsBtn = host.querySelector('[data-secrets-save]');
  assert.equal(saveSecretsBtn.disabled, true);
  assert.match(saveSecretsBtn.getAttribute('title') || '', /\.env/);

  const openDirBtn = host.querySelector('[data-open-data-dir]');
  assert.equal(openDirBtn.disabled, true);
  assert.match(openDirBtn.getAttribute('title') || '', /웹 모드/);

  const desktopCheckbox = host.querySelector('[data-setting="closeToTray"]');
  assert.equal(desktopCheckbox.disabled, true);
  assert.match(desktopCheckbox.parentNode.getAttribute('title') || '', /데스크톱/);

  const storageCapInput = host.querySelector('[data-storage-max-gb]');
  const storageSaveBtn = host.querySelector('[data-storage-save]');
  const storageCleanupBtn = host.querySelector('[data-storage-cleanup]');
  assert.equal(storageCapInput.disabled, true);
  assert.match(storageCapInput.getAttribute('title') || '', /시세 엔진/);
  assert.match(storageSaveBtn.getAttribute('title') || '', /시세 엔진/);
  assert.match(storageCleanupBtn.getAttribute('title') || '', /시세 엔진/);

  panel.destroy();
});
