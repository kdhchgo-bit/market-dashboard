import test from 'node:test';
import assert from 'node:assert/strict';
import { mountSettingsPanel } from '../src/settings-panel.js';

function toDatasetKey(attrName) {
  return attrName
    .slice(5)
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function matchesSimpleSelector(el, part) {
  let rest = part.trim();
  if (!rest) return false;

  const tagMatch = /^([a-zA-Z0-9_-]+)/.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  while (rest.length > 0) {
    if (rest[0] === '.') {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '[') {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
      if (!m) return false;
      const [, attr, expected] = m;
      let hasAttr = el.hasAttribute(attr);
      let actual = el.getAttribute(attr);
      if (!hasAttr && attr.startsWith('data-')) {
        const dsKey = toDatasetKey(attr);
        if (Object.hasOwn(el.dataset, dsKey)) {
          hasAttr = true;
          actual = String(el.dataset[dsKey]);
        }
      }
      if (!hasAttr) return false;
      if (expected !== undefined && actual !== expected) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSingleSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  let current = el;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    if (!current) return false;
    if (i === parts.length - 1) {
      if (!matchesSimpleSelector(current, parts[i])) return false;
      current = current.parentNode;
    } else {
      while (current && !matchesSimpleSelector(current, parts[i])) {
        current = current.parentNode;
      }
      if (!current) return false;
      current = current.parentNode;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  return selector.split(',').some(sel => matchesSingleSelector(el, sel));
}

function createFakeDom() {
  const docListeners = new Map();

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }

    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }

    contains(token) {
      return this._set.has(token);
    }

    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = 1;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new FakeClassList();
      this.hidden = false;
      this.disabled = false;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.id = '';
      this._text = '';
      this._listeners = new Map();
    }

    get className() {
      return this.classList.toString();
    }

    set className(val) {
      this.classList._syncFromString(val);
    }

    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }

    set textContent(val) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
      this._text = String(val ?? '');
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
      if (name === 'type') this.type = str;
      if (name === 'value') this.value = str;
      if (name === 'hidden') this.hidden = true;
      if (name === 'disabled') this.disabled = true;
      if (name.startsWith('data-')) {
        this.dataset[toDatasetKey(name)] = str;
      }
    }

    getAttribute(name) {
      if (this.attributes.has(name)) return this.attributes.get(name);
      if (name.startsWith('data-')) {
        const key = toDatasetKey(name);
        if (Object.hasOwn(this.dataset, key)) return String(this.dataset[key]);
      }
      return null;
    }

    hasAttribute(name) {
      if (this.attributes.has(name)) return true;
      if (name.startsWith('data-')) {
        return Object.hasOwn(this.dataset, toDatasetKey(name));
      }
      return false;
    }

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'hidden') this.hidden = false;
      if (name === 'disabled') this.disabled = false;
    }

    appendChild(node) {
      if (!node) return node;
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
      node.parentNode = this;
      this.children.push(node);
      return node;
    }

    removeChild(node) {
      const idx = this.children.indexOf(node);
      if (idx === -1) return node;
      this.children.splice(idx, 1);
      node.parentNode = null;
      return node;
    }

    append(...nodes) {
      for (const node of nodes) {
        this.appendChild(node);
      }
    }

    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }

    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    focus() {
      this.ownerDocument.activeElement = this;
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    listenerCount(type) {
      if (type) return this._listeners.get(type)?.size ?? 0;
      let total = 0;
      for (const set of this._listeners.values()) total += set.size;
      return total;
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
        key: event.key,
        shiftKey: Boolean(event.shiftKey),
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopPropagationCalled = true;
        },
        ...event,
      };
      if (!evt.target) evt.target = this;
      const set = this._listeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) {
          fn(evt);
        }
      }
      return !evt.defaultPrevented;
    }

    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? doc.body,
        key: event.key,
        shiftKey: Boolean(event.shiftKey),
        defaultPrevented: false,
        stopPropagationCalled: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopPropagationCalled = true;
        },
        ...event,
      };
      const set = docListeners.get(evt.type);
      if (set) {
        for (const fn of [...set]) {
          fn(evt);
        }
      }
      return !evt.defaultPrevented;
    },
    listenerCount(type) {
      if (type) return docListeners.get(type)?.size ?? 0;
      let total = 0;
      for (const set of docListeners.values()) total += set.size;
      return total;
    },
  };

  doc.documentElement = new FakeElement('html', doc);
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.append(doc.head, doc.body);
  doc.activeElement = doc.body;

  return doc;
}

function collectAllNodes(root, out = []) {
  out.push(root);
  for (const child of root.children) {
    collectAllNodes(child, out);
  }
  return out;
}

function assertNoPlaintextInDom(root, secrets) {
  for (const node of collectAllNodes(root)) {
    for (const secret of secrets) {
      assert.equal(
        String(node.value ?? '').includes(secret),
        false,
        `<${node.tagName}>.value exposed plaintext secret`,
      );
      assert.equal(
        String(node._text ?? '').includes(secret),
        false,
        `<${node.tagName}>.textContent exposed plaintext secret`,
      );
      for (const [attr, val] of node.attributes.entries()) {
        assert.equal(
          String(val).includes(secret),
          false,
          `<${node.tagName}>[${attr}] exposed plaintext secret`,
        );
      }
    }
  }
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockApp(overrides = {}) {
  const calls = [];
  const state = {
    settings: {
      userDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\market-desk',
      closeToTray: true,
      desktopNotifications: false,
      autoStart: false,
    },
    secrets: {
      encryptionAvailable: true,
      configured: {
        kiwoomAppKey: false,
        kiwoomSecretKey: false,
        alpacaKeyId: false,
        alpacaSecretKey: false,
        databentoApiKey: false,
      },
      alpacaFeed: 'iex',
    },
  };

  async function callApp(action, params) {
    calls.push({ action, params });
    if (typeof overrides[action] === 'function') {
      return overrides[action](params, state, calls);
    }
    switch (action) {
      case 'settings.get':
        return { ...state.settings };
      case 'settings.save':
        state.settings = { ...state.settings, ...params };
        return { ...state.settings };
      case 'secrets.status':
        return {
          encryptionAvailable: state.secrets.encryptionAvailable,
          configured: { ...state.secrets.configured },
          alpacaFeed: state.secrets.alpacaFeed,
        };
      case 'secrets.save':
        for (const [key, val] of Object.entries(params || {})) {
          if (key === 'alpacaFeed') {
            state.secrets.alpacaFeed = val === 'sip' ? 'sip' : 'iex';
          } else if (Object.hasOwn(state.secrets.configured, key)) {
            state.secrets.configured[key] = Boolean(val);
          }
        }
        return {
          encryptionAvailable: state.secrets.encryptionAvailable,
          configured: { ...state.secrets.configured },
          alpacaFeed: state.secrets.alpacaFeed,
        };
      case 'app.openDataDir':
        return { ok: true };
      default:
        throw new Error(`Unexpected action: ${action}`);
    }
  }

  return { callApp, calls, state };
}

async function flushMicrotasks(turns = 8) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function setup(overrides, opts = {}) {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const app = createMockApp(overrides);
  const toasts = [];
  const panel = mountSettingsPanel(container, {
    callApp: app.callApp,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
    ...opts,
  });
  const q = sel => container.querySelector(sel);
  return { doc, container, app, panel, toasts, q };
}

test('typed secret stays masked (password) and is wiped on close/reopen without saving', async () => {
  const { app, panel, q } = setup();
  await panel.open();
  const input = q('[data-secret-input="databentoApiKey"]');
  assert.equal(input.getAttribute('type'), 'password');
  input.value = 'DUMMY_TYPED_VALUE';
  panel.close();
  assert.equal(input.value, '');
  await panel.open();
  assert.equal(input.value, '');
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 0);
  panel.destroy();
});

test('whitespace-only key inputs are ignored and unchanged feed makes no RPC', async () => {
  const { app, panel, q, container } = setup();
  await panel.open();
  q('[data-secret-input="kiwoomAppKey"]').value = '   \t ';
  container.querySelectorAll('form')[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 0);
  assert.equal(q('[data-secrets-status]').getAttribute('data-kind'), 'info');
  panel.destroy();
});

test('failed save keeps typed input for retry, then close wipes it', async () => {
  const { app, panel, q, container } = setup({
    'secrets.save': async () => { throw new Error('boom'); },
  });
  await panel.open();
  const input = q('[data-secret-input="alpacaSecretKey"]');
  input.value = 'DUMMY_RETRY';
  container.querySelectorAll('form')[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(input.value, 'DUMMY_RETRY');
  assert.equal(q('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(input.disabled, false);
  panel.close();
  assert.equal(input.value, '');
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 1);
  panel.destroy();
});

test('double submit while a save is in flight sends only one RPC', async () => {
  const pending = createDeferred();
  const { app, panel, q, container } = setup({ 'secrets.save': () => pending.promise });
  await panel.open();
  q('[data-secret-input="kiwoomAppKey"]').value = 'DUMMY_A';
  const form = container.querySelectorAll('form')[0];
  form.dispatchEvent({ type: 'submit' });
  await flushMicrotasks(2);
  assert.equal(q('[data-secrets-save]').disabled, true);
  form.dispatchEvent({ type: 'submit' });
  await flushMicrotasks(2);
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 1);
  pending.resolve({ configured: { kiwoomAppKey: true } });
  await flushMicrotasks(12);
  assert.equal(q('[data-secrets-save]').disabled, false);
  panel.destroy();
});

test('Escape: ignored while closed, closes when open, two-step with pending delete', async () => {
  const { doc, panel, q, container } = setup({
    'secrets.status': async () => ({ encryptionAvailable: true, configured: { kiwoomAppKey: true }, alpacaFeed: 'iex' }),
  });
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'Escape' }), true);

  await panel.open();
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'a' }), true);
  assert.equal(panel.isOpen(), true);

  q('[data-secret-delete="kiwoomAppKey"]').click();
  assert.equal(q('[data-secret-confirm="kiwoomAppKey"]').hidden, false);
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'Escape' }), false);
  assert.equal(panel.isOpen(), true);
  assert.equal(q('[data-secret-confirm="kiwoomAppKey"]').hidden, true);
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(panel.isOpen(), false);
  assert.equal(container.querySelector('.settings-overlay').hidden, true);
  assert.equal(doc.listenerCount('keydown'), 0);
  panel.destroy();
});

test('cancel button and closing the panel dismiss delete confirmation without RPC', async () => {
  const { app, panel, q } = setup({
    'secrets.status': async () => ({ encryptionAvailable: true, configured: { databentoApiKey: true }, alpacaFeed: 'iex' }),
  });
  await panel.open();
  q('[data-secret-delete="databentoApiKey"]').click();
  q('[data-secret-delete-cancel="databentoApiKey"]').click();
  assert.equal(q('[data-secret-confirm="databentoApiKey"]').hidden, true);
  q('[data-secret-delete="databentoApiKey"]').click();
  panel.close();
  assert.equal(q('[data-secret-confirm="databentoApiKey"]').hidden, true);
  await panel.open();
  assert.equal(q('[data-secret-confirm="databentoApiKey"]').hidden, true);
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 0);
  panel.destroy();
});

test('empty state: all badges unset, delete disabled and inert even if click is dispatched', async () => {
  const { app, panel, q, container } = setup();
  await panel.open();
  for (const b of container.querySelectorAll('[data-secret-badge]')) {
    assert.equal(b.getAttribute('data-configured'), 'false');
    assert.equal(b.textContent, '미설정');
  }
  const del = q('[data-secret-delete="kiwoomAppKey"]');
  assert.equal(del.disabled, true);
  del.dispatchEvent({ type: 'click' });
  assert.equal(q('[data-secret-confirm="kiwoomAppKey"]').hidden, true);
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 0);
  panel.destroy();
});

test('invalid server values: unknown feed -> iex, junk replies -> safe defaults', async () => {
  const junk = [null, undefined, 'str', 42, [], { configured: 'yes' }, { configured: { kiwoomAppKey: 1, alpacaKeyId: 'true' } }];
  for (const reply of junk) {
    const { panel, q, container } = setup({
      'secrets.status': async () => reply,
      'settings.get': async () => reply,
    });
    const res = await panel.open();
    assert.equal(q('[data-alpaca-feed]').value, 'iex');
    for (const b of container.querySelectorAll('[data-secret-badge]')) {
      assert.equal(b.getAttribute('data-configured'), 'false');
    }
    assert.equal(q('[data-user-data-dir]').textContent, '(경로 정보 없음)');
    assert.equal(res.secrets.encryptionAvailable, true);
    panel.destroy();
  }
  const { panel, q } = setup({
    'secrets.status': async () => ({ configured: {}, alpacaFeed: 'BOGUS' }),
  });
  await panel.open();
  assert.equal(q('[data-alpaca-feed]').value, 'iex');
  panel.destroy();
});

test('repeated open/close and toggle cycles do not leak document listeners or duplicate handlers', async () => {
  const { doc, app, panel, q, container } = setup();
  const closeBtn = q('[data-settings-close]');
  const forms = container.querySelectorAll('form');
  const before = { close: closeBtn.listenerCount(), f0: forms[0].listenerCount(), f1: forms[1].listenerCount() };
  for (let i = 0; i < 25; i += 1) {
    await panel.open();
    assert.equal(doc.listenerCount('keydown'), 1);
    panel.close();
    assert.equal(doc.listenerCount('keydown'), 0);
    panel.close();
    panel.toggle(true);
    panel.toggle(true);
    assert.equal(doc.listenerCount('keydown'), 1);
    panel.toggle(false);
  }
  await flushMicrotasks();
  assert.equal(closeBtn.listenerCount(), before.close);
  assert.equal(forms[0].listenerCount(), before.f0);
  assert.equal(forms[1].listenerCount(), before.f1);
  await panel.open();
  q('[data-secret-input="kiwoomAppKey"]').value = 'DUMMY_X';
  forms[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 1);
  panel.destroy();
  assert.equal(doc.listenerCount('keydown'), 0);
});

test('onClose fires once per real close only, and focus returns to trigger', async () => {
  let n = 0;
  const { doc, panel } = setup(undefined, { onClose: () => { n += 1; } });
  const trigger = doc.createElement('button');
  doc.body.appendChild(trigger);
  trigger.focus();
  panel.close();
  assert.equal(n, 0);
  await panel.open();
  panel.close();
  panel.close();
  assert.equal(n, 1);
  assert.equal(doc.activeElement, trigger);
  panel.destroy();
});

test('secret save falls back to save reply when status refetch fails; onAccessChanged errors are swallowed', async () => {
  const access = [];
  let statusCalls = 0;
  const { panel, q, container } = setup({
    'secrets.status': async () => {
      statusCalls += 1;
      if (statusCalls === 1) return { encryptionAvailable: true, configured: {}, alpacaFeed: 'iex' };
      throw new Error('status down');
    },
    'secrets.save': async () => ({ encryptionAvailable: true, configured: { alpacaKeyId: true }, alpacaFeed: 'iex' }),
  }, { onAccessChanged: v => { access.push(v); throw new Error('listener bug'); } });
  await panel.open();
  q('[data-secret-input="alpacaKeyId"]').value = 'DUMMY_K';
  container.querySelectorAll('form')[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks(12);
  assert.equal(q('[data-secret-badge="alpacaKeyId"]').getAttribute('data-configured'), 'true');
  assert.equal(q('[data-secrets-status]').getAttribute('data-kind'), 'success');
  assert.equal(access.length, 1);
  assert.equal(q('[data-secret-input="alpacaKeyId"]').value, '');
  panel.destroy();
});

test('Tab handling: focus outside dialog is pulled in; other keys ignored', async () => {
  const { doc, panel, q } = setup();
  const outside = doc.createElement('button');
  doc.body.appendChild(outside);
  await panel.open();
  outside.focus();
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false }), false);
  assert.equal(doc.activeElement, q('[data-settings-close]'));
  outside.focus();
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true }), false);
  assert.equal(doc.activeElement, q('[data-settings-save]'));
  assert.equal(doc.dispatchEvent({ type: 'keydown', key: 'Enter' }), true);
  panel.destroy();
});

test('desktop settings: non-object save reply leaves checkbox state and reports success', async () => {
  const { panel, q, container, app } = setup({
    'settings.save': async () => 'ok',
  });
  await panel.open();
  const box = q('[data-setting="autoStart"]');
  box.checked = true;
  container.querySelectorAll('form')[1].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(box.checked, true);
  assert.equal(q('[data-settings-status]').getAttribute('data-kind'), 'success');
  assert.equal(app.calls.find(c => c.action === 'settings.save').params.autoStart, true);
  panel.destroy();
});
