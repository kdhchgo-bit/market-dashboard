import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountSettingsPanel } from '../src/settings-panel.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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
      this.type = '';
      this._text = '';
      this.scrolledIntoView = 0;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._text = v == null ? '' : String(v);
      this.children = [];
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'hidden') this.hidden = true;
      if (k === 'disabled') this.disabled = true;
      if (k === 'type') this.type = String(v);
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) {
      return this.attrs.has(k);
    }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'hidden') this.hidden = false;
      if (k === 'disabled') this.disabled = false;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(n) {
      if (!n) return n;
      n.parentNode = this;
      this.children.push(n);
      return n;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const e = typeof ev === 'string' ? { type: ev } : ev;
      e.target = e.target ?? this;
      e.preventDefault = e.preventDefault ?? (() => { e.defaultPrevented = true; });
      e.stopPropagation = e.stopPropagation ?? (() => {});
      for (const fn of [...(this.listeners.get(e.type) ?? [])]) fn(e);
      return !e.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    scrollIntoView() {
      this.scrolledIntoView += 1;
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some(c => c.contains?.(target));
    }
    matches(sel) {
      const attrMatch = /^([a-z0-9]*)?\[([^=\]]+)(?:=["']?([^"'\]]*)["']?)?\]$/i.exec(sel);
      if (attrMatch) {
        const [, tag, attr, val] = attrMatch;
        if (tag && this.tagName !== tag.toUpperCase()) return false;
        const got = this.getAttribute(attr);
        return val === undefined ? got !== null : got === val;
      }
      if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
      return this.tagName === sel.toUpperCase();
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map(s => s.trim());
      const walk = node => {
        for (const c of node.children) {
          if (parts.some(p => c.matches(p))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] ?? null;
    }
  }

  const doc = {
    activeElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return new FakeEl(tag, doc);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      ev.preventDefault = ev.preventDefault ?? (() => { ev.defaultPrevented = true; });
      ev.stopPropagation = ev.stopPropagation ?? (() => {});
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return !ev.defaultPrevented;
    },
  };
  doc.head = new FakeEl('head', doc);
  doc.body = new FakeEl('body', doc);
  return doc;
}

test('X01-1: settings-panel CSS overrides global form centering, double borders, and hides unconfigured delete buttons', () => {
  const src = readFileSync(join(ROOT_DIR, 'src', 'settings-panel.js'), 'utf8');
  assert.match(src, /\.settings-drawer\s+form,\.settings-drawer\s+\.settings-checks\{[^}]*align-items:stretch/);
  assert.match(src, /\.settings-drawer\s+\.settings-group\{[^}]*width:100%[^}]*border:1px solid var\(--border/);
  assert.equal(src.includes('.settings-group:first-of-type{padding-top:0;border-top:0}'), false);
  assert.match(src, /\.settings-drawer\s+\.settings-secret-delete\[data-configured="false"\]\{display:none\}/);
  assert.match(src, /\.settings-drawer\s+\.settings-secret-controls\{[^}]*flex-wrap:nowrap/);
  assert.match(src, /\.settings-drawer\s+\.settings-check\{[^}]*justify-content:flex-start/);
  assert.equal(/\/api\/|\bfetch\s*\(|서버/.test(src), false);
});

test('X01-2: provider cards display verified one-line descriptions and aligned delete visibility states', async () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const panel = mountSettingsPanel(host, {
    callApp: async action => {
      if (action === 'settings.get') {
        return { userDataDir: '/tmp/md', closeToTray: true, desktopNotifications: true, autoStart: false };
      }
      if (action === 'secrets.status') {
        return {
          encryptionAvailable: true,
          mode: 'electron',
          configured: { kiwoomAppKey: false, kiwoomSecretKey: false, alpacaKeyId: true, alpacaSecretKey: false, databentoApiKey: false },
          alpacaFeed: 'iex',
        };
      }
      return {};
    },
  });

  await panel.open();

  assert.match(host.querySelector('[data-provider-desc="kiwoom"]')?.textContent || '', /국내 주식/);
  assert.match(host.querySelector('[data-provider-desc="alpaca"]')?.textContent || '', /미국 주식/);
  assert.match(host.querySelector('[data-provider-desc="databento"]')?.textContent || '', /Nasdaq TotalView/);

  const unsetDel = host.querySelector('[data-secret-delete="kiwoomAppKey"]');
  const setDel = host.querySelector('[data-secret-delete="alpacaKeyId"]');
  assert.equal(unsetDel.disabled, true);
  assert.equal(unsetDel.getAttribute('data-configured'), 'false');
  assert.equal(setDel.disabled, false);
  assert.equal(setDel.getAttribute('data-configured'), 'true');

  panel.destroy();
});

test('X01-3: show/hide toggle switches input type and resets cleanly on save and close without leaking secrets', async () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const toasts = [];
  const saved = { kiwoomAppKey: false };

  const panel = mountSettingsPanel(host, {
    callApp: async (action, params) => {
      if (action === 'settings.get') return { userDataDir: '/tmp/md' };
      if (action === 'secrets.status') {
        return { encryptionAvailable: true, mode: 'electron', configured: { ...saved }, alpacaFeed: 'iex' };
      }
      if (action === 'secrets.save') {
        if (params.kiwoomAppKey) saved.kiwoomAppKey = true;
        return { encryptionAvailable: true, mode: 'electron', configured: { ...saved }, alpacaFeed: 'iex' };
      }
      return {};
    },
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });

  await panel.open();

  const input = host.querySelector('[data-secret-input="kiwoomAppKey"]');
  const toggleBtn = host.querySelector('[data-secret-toggle="kiwoomAppKey"]');

  assert.equal(input.getAttribute('type'), 'password');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(toggleBtn.textContent, '보기');

  const secretVal = 'TOP_SECRET_DO_NOT_LEAK';
  input.value = secretVal;
  toggleBtn.click();
  assert.equal(input.getAttribute('type'), 'text');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(toggleBtn.textContent, '가리기');

  // Closing resets type back to password and wipes value
  panel.close();
  assert.equal(input.value, '');
  assert.equal(input.getAttribute('type'), 'password');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');

  // Reopen, reveal, save -> resets type, updates status & badge, never leaks secret
  await panel.open();
  input.value = secretVal;
  toggleBtn.click();
  assert.equal(input.getAttribute('type'), 'text');

  const [secretsForm] = host.querySelectorAll('form');
  secretsForm.dispatchEvent({ type: 'submit', target: secretsForm });
  await new Promise(r => setTimeout(r, 20));

  assert.equal(input.value, '');
  assert.equal(input.getAttribute('type'), 'password');
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(host.querySelector('[data-secret-badge="kiwoomAppKey"]').textContent, '저장됨');
  assert.equal(host.querySelector('[data-secret-delete="kiwoomAppKey"]').getAttribute('data-configured'), 'true');
  assert.equal(host.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'success');
  assert.equal(host.textContent.includes(secretVal), false);
  assert.equal(toasts.some(t => t.msg.includes(secretVal)), false);

  panel.destroy();
});

test('X01-4: top section navigation updates aria-current and scrolls target section into view', async () => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const panel = mountSettingsPanel(host, {
    callApp: async action => (action === 'settings.get' ? { userDataDir: '/tmp/md' } : { encryptionAvailable: true, configured: {} }),
  });

  await panel.open();

  const nav = host.querySelector('[data-settings-nav]');
  assert.ok(nav, 'settings nav TOC must exist');

  const tabs = ['secrets', 'datadir', 'appinfo', 'desktop', 'storage'];
  for (const id of tabs) {
    assert.ok(host.querySelector(`[data-settings-tab="${id}"]`), `tab ${id} must exist`);
    assert.ok(host.querySelector(`[data-settings-section="${id}"]`), `section ${id} must exist`);
  }

  assert.equal(host.querySelector('[data-settings-tab="secrets"]').getAttribute('aria-current'), 'true');

  const storageTab = host.querySelector('[data-settings-tab="storage"]');
  const storageSec = host.querySelector('[data-settings-section="storage"]');
  storageTab.click();
  assert.equal(storageTab.getAttribute('aria-current'), 'true');
  assert.equal(host.querySelector('[data-settings-tab="secrets"]').getAttribute('aria-current'), 'false');
  assert.equal(storageSec.scrolledIntoView, 1);

  panel.destroy();
});
