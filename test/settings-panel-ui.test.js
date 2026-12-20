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
  for (let i = parts.length - 1; i >= 0; i--) {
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
  return selector
    .split(',')
    .some(sel => matchesSingleSelector(el, sel));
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

function assertNoPlaintextInDom(root, forbiddenSecrets) {
  const nodes = collectAllNodes(root);
  for (const node of nodes) {
    for (const secret of forbiddenSecrets) {
      assert.equal(
        String(node.value ?? '').includes(secret),
        false,
        `DOM node <${node.tagName}> value leaked secret`,
      );
      assert.equal(
        String(node._text ?? '').includes(secret),
        false,
        `DOM node <${node.tagName}> text leaked secret`,
      );
      for (const [attrName, attrVal] of node.attributes.entries()) {
        assert.equal(
          String(attrVal).includes(secret),
          false,
          `DOM node <${node.tagName}> attr ${attrName} leaked secret`,
        );
      }
    }
  }
}

function createMockDesktopApp(handlers = {}) {
  const calls = [];
  const state = {
    settings: {
      userDataDir: 'C:\\Users\\test\\AppData\\Roaming\\market-desk',
      closeToTray: true,
      desktopNotifications: false,
      autoStart: false,
    },
    secrets: {
      encryptionAvailable: true,
      configured: {
        kiwoomAppKey: true,
        kiwoomSecretKey: false,
        alpacaKeyId: false,
        alpacaSecretKey: true,
        databentoApiKey: false,
      },
      alpacaFeed: 'iex',
    },
  };

  async function callApp(action, params) {
    calls.push({ action, params });
    if (typeof handlers[action] === 'function') {
      return handlers[action](params, state);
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
      case 'secrets.save': {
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
      }
      case 'app.openDataDir':
        return { ok: true };
      default:
        throw new Error(`Unexpected desktopApp action: ${action}`);
    }
  }

  return { callApp, calls, state };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

test('1. mountSettingsPanel loads masked configured status without echoing plaintext secrets into DOM inputs/attributes', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  container.hidden = true;
  doc.body.appendChild(container);

  const plaintextSecrets = [
    'KW_APP_SUPER_SECRET_123',
    'KW_SEC_SUPER_SECRET_456',
    'ALP_KEY_SUPER_SECRET_789',
    'ALP_SEC_SUPER_SECRET_000',
    'DB_API_SUPER_SECRET_XYZ',
  ];

  // Even if an upstream payload unexpectedly had extra string fields, UI must only read configured flags.
  const desktopApp = createMockDesktopApp({
    'secrets.status': async () => ({
      encryptionAvailable: true,
      configured: {
        kiwoomAppKey: true,
        kiwoomSecretKey: false,
        alpacaKeyId: { saved: true },
        alpacaSecretKey: { configured: false },
        databentoApiKey: true,
      },
      alpacaFeed: 'sip',
      kiwoomAppKey: plaintextSecrets[0],
      databentoApiKey: plaintextSecrets[4],
    }),
  });

  const panel = mountSettingsPanel(container, { callApp: desktopApp.callApp });
  assert.equal(panel.isOpen(), false);

  const loaded = await panel.open();
  assert.equal(panel.isOpen(), true);
  assert.equal(container.hidden, false);
  assert.equal(container.querySelector('.settings-overlay').hidden, false);

  assert.deepEqual(loaded.secrets.configured, {
    kiwoomAppKey: true,
    kiwoomSecretKey: false,
    alpacaKeyId: true,
    alpacaSecretKey: false,
    databentoApiKey: true,
  });
  assert.equal(loaded.secrets.alpacaFeed, 'sip');

  // Verify badges reflect configured status & delete buttons match configured flags
  const expectedConfigured = {
    kiwoomAppKey: true,
    kiwoomSecretKey: false,
    alpacaKeyId: true,
    alpacaSecretKey: false,
    databentoApiKey: true,
  };
  for (const [key, isConfigured] of Object.entries(expectedConfigured)) {
    const badge = container.querySelector(`[data-secret-badge="${key}"]`);
    const input = container.querySelector(`[data-secret-input="${key}"]`);
    const deleteBtn = container.querySelector(`[data-secret-delete="${key}"]`);

    assert.equal(badge.getAttribute('data-configured'), isConfigured ? 'true' : 'false');
    assert.equal(badge.textContent, isConfigured ? '저장됨' : '미설정');
    assert.equal(input.getAttribute('type'), 'password');
    assert.equal(input.getAttribute('autocomplete'), 'off');
    assert.equal(input.value, '');
    assert.equal(input.getAttribute('value'), null);
    assert.equal(deleteBtn.disabled, !isConfigured);
  }

  assert.equal(container.querySelector('[data-user-data-dir]').textContent, desktopApp.state.settings.userDataDir);
  assert.equal(container.querySelector('[data-alpaca-feed]').value, 'sip');
  assert.equal(container.querySelector('[data-encryption-warning]').hidden, true);
  assertNoPlaintextInDom(container, plaintextSecrets);

  // Verify encryptionAvailable=false shows warning and disables save
  const disabledBridge = createMockDesktopApp({
    'secrets.status': async () => ({
      encryptionAvailable: false,
      configured: {},
      alpacaFeed: 'iex',
    }),
  });
  const container2 = doc.createElement('div');
  doc.body.appendChild(container2);
  const toasts = [];
  const panel2 = mountSettingsPanel(container2, {
    callApp: disabledBridge.callApp,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  await panel2.open();
  assert.equal(container2.querySelector('[data-encryption-warning]').hidden, false);
  assert.equal(container2.querySelector('[data-secrets-save]').disabled, true);

  panel2.destroy();
  panel.destroy();
});

test('2. saving and deleting credentials invokes desktopApp RPCs and handles IPC errors gracefully', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const desktopApp = createMockDesktopApp();
  const accessEvents = [];
  const toasts = [];
  const panel = mountSettingsPanel(container, {
    callApp: desktopApp.callApp,
    onAccessChanged: payload => accessEvents.push(payload),
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });

  await panel.open();

  const forms = container.querySelectorAll('form');
  const secretsForm = forms[0];

  // Empty submit without changes should not call secrets.save
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(desktopApp.calls.filter(c => c.action === 'secrets.save').length, 0);
  assert.equal(container.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'info');

  // Fill secret inputs (with surrounding whitespace to verify trim) and submit
  const kiwoomSecretInput = container.querySelector('[data-secret-input="kiwoomSecretKey"]');
  const databentoInput = container.querySelector('[data-secret-input="databentoApiKey"]');
  kiwoomSecretInput.value = '  NEW_KW_SECRET_999  ';
  databentoInput.value = '  NEW_DB_KEY_888  ';

  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  const saveCalls = desktopApp.calls.filter(c => c.action === 'secrets.save');
  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0].params, {
    kiwoomSecretKey: 'NEW_KW_SECRET_999',
    databentoApiKey: 'NEW_DB_KEY_888',
  });

  // Inputs cleared immediately and plaintext never retained in DOM
  assert.equal(kiwoomSecretInput.value, '');
  assert.equal(databentoInput.value, '');
  assertNoPlaintextInDom(container, ['NEW_KW_SECRET_999', 'NEW_DB_KEY_888']);
  assert.equal(container.querySelector('[data-secret-badge="kiwoomSecretKey"]').getAttribute('data-configured'), 'true');
  assert.equal(container.querySelector('[data-secret-badge="databentoApiKey"]').getAttribute('data-configured'), 'true');
  assert.equal(container.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'success');
  assert.equal(accessEvents.length, 1);
  assert.equal(toasts.at(-1)?.kind, 'success');

  // Delete flow: open confirm bar, cancel first (no RPC), then confirm delete
  const deleteBtn = container.querySelector('[data-secret-delete="kiwoomAppKey"]');
  const confirmBar = container.querySelector('[data-secret-confirm="kiwoomAppKey"]');
  const cancelBtn = container.querySelector('[data-secret-delete-cancel="kiwoomAppKey"]');
  const confirmYesBtn = container.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]');

  deleteBtn.click();
  assert.equal(confirmBar.hidden, false);
  assert.equal(deleteBtn.hidden, true);

  cancelBtn.click();
  assert.equal(confirmBar.hidden, true);
  assert.equal(deleteBtn.hidden, false);
  assert.equal(desktopApp.calls.filter(c => c.action === 'secrets.save').length, 1);

  deleteBtn.click();
  confirmYesBtn.click();
  await flushMicrotasks();

  const allSaveCalls = desktopApp.calls.filter(c => c.action === 'secrets.save');
  assert.equal(allSaveCalls.length, 2);
  assert.deepEqual(allSaveCalls[1].params, { kiwoomAppKey: '' });
  assert.equal(container.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'false');
  assert.equal(container.querySelector('[data-secret-badge="kiwoomAppKey"]').textContent, '미설정');
  assert.equal(container.querySelector('[data-secret-delete="kiwoomAppKey"]').disabled, true);
  assert.equal(confirmBar.hidden, true);
  assert.equal(accessEvents.length, 2);

  // IPC error handling: secrets.save rejects during save & delete without crashing
  const failingBridge = createMockDesktopApp({
    'settings.get': async () => { throw new Error('settings IPC offline'); },
    'secrets.status': async () => { throw new Error('secrets status IPC offline'); },
    'secrets.save': async () => { throw new Error('safeStorage write failed'); },
  });
  const errContainer = doc.createElement('div');
  doc.body.appendChild(errContainer);
  const errToasts = [];
  const errPanel = mountSettingsPanel(errContainer, {
    callApp: failingBridge.callApp,
    onToast: (msg, kind) => errToasts.push({ msg, kind }),
  });

  await assert.doesNotReject(() => errPanel.open());
  assert.equal(errContainer.querySelector('[data-user-data-dir]').textContent, '(경로 조회 실패)');
  assert.equal(errContainer.querySelector('[data-settings-status]').textContent, 'settings IPC offline');
  assert.equal(errContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  assert.equal(errContainer.querySelector('[data-secrets-status]').textContent, 'secrets status IPC offline');
  assert.equal(errContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');

  errContainer.querySelector('[data-secret-input="alpacaKeyId"]').value = 'TEMP_FAIL_KEY';
  errContainer.querySelectorAll('form')[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  assert.equal(errContainer.querySelector('[data-secrets-status]').textContent, 'safeStorage write failed');
  assert.equal(errContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(errToasts.at(-1)?.kind, 'error');
  assert.equal(errContainer.querySelector('[data-secrets-save]').disabled, false);

  // Missing bridge also degrades gracefully
  const noBridgeContainer = doc.createElement('div');
  doc.body.appendChild(noBridgeContainer);
  const noBridgePanel = mountSettingsPanel(noBridgeContainer);
  await assert.doesNotReject(() => noBridgePanel.open());
  assert.equal(noBridgeContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(noBridgeContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');

  // Delete IPC failure also degrades gracefully when key was configured
  const deleteErrBridge = createMockDesktopApp({
    'secrets.save': async () => { throw new Error('delete IPC failed'); },
  });
  const delErrContainer = doc.createElement('div');
  doc.body.appendChild(delErrContainer);
  const delErrPanel = mountSettingsPanel(delErrContainer, { callApp: deleteErrBridge.callApp });
  await delErrPanel.open();
  delErrContainer.querySelector('[data-secret-delete="kiwoomAppKey"]').click();
  delErrContainer.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]').click();
  await flushMicrotasks();
  assert.equal(delErrContainer.querySelector('[data-secrets-status]').textContent, 'delete IPC failed');
  assert.equal(delErrContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(delErrContainer.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]').disabled, false);

  delErrPanel.destroy();
  noBridgePanel.destroy();
  errPanel.destroy();
  panel.destroy();
});

test('3. toggle options (autoStart, closeToTray, desktopNotifications, alpacaFeed), openDataDir action, and destroy() cleanup', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const desktopApp = createMockDesktopApp();
  const toasts = [];
  const closes = [];
  const panel = mountSettingsPanel(container, {
    callApp: desktopApp.callApp,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
    onClose: () => closes.push(true),
  });

  await panel.open();
  assert.equal(doc.listenerCount('keydown'), 1);

  const closeToTrayBox = container.querySelector('[data-setting="closeToTray"]');
  const notificationsBox = container.querySelector('[data-setting="desktopNotifications"]');
  const autoStartBox = container.querySelector('[data-setting="autoStart"]');
  const feedSelect = container.querySelector('[data-alpaca-feed]');

  assert.equal(closeToTrayBox.checked, true);
  assert.equal(notificationsBox.checked, false);
  assert.equal(autoStartBox.checked, false);
  assert.equal(feedSelect.value, 'iex');

  // Toggle desktop options and save
  closeToTrayBox.checked = false;
  notificationsBox.checked = true;
  autoStartBox.checked = true;

  const forms = container.querySelectorAll('form');
  const secretsForm = forms[0];
  const desktopForm = forms[1];
  desktopForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  const settingsSaveCall = desktopApp.calls.find(c => c.action === 'settings.save');
  assert.ok(settingsSaveCall);
  assert.deepEqual(settingsSaveCall.params, {
    closeToTray: false,
    desktopNotifications: true,
    autoStart: true,
  });
  assert.equal(container.querySelector('[data-settings-status]').getAttribute('data-kind'), 'success');

  // Toggle alpacaFeed alone and submit secrets form
  feedSelect.value = 'sip';
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  const feedSaveCalls = desktopApp.calls.filter(c => c.action === 'secrets.save');
  assert.equal(feedSaveCalls.length, 1);
  assert.deepEqual(feedSaveCalls[0].params, { alpacaFeed: 'sip' });

  // Submitting again with unchanged alpacaFeed does not re-invoke secrets.save
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(desktopApp.calls.filter(c => c.action === 'secrets.save').length, 1);

  // Open data folder action
  const openDirBtn = container.querySelector('[data-open-data-dir]');
  openDirBtn.click();
  await flushMicrotasks();
  assert.equal(desktopApp.calls.filter(c => c.action === 'app.openDataDir').length, 1);
  assert.equal(openDirBtn.disabled, false);

  // Open data folder IPC error and settings.save IPC error are handled cleanly
  let rejectNext = true;
  const errDesktopApp = createMockDesktopApp({
    'app.openDataDir': async () => {
      if (rejectNext) throw new Error('shell open failed');
      return { ok: true };
    },
    'settings.save': async () => {
      throw new Error('settings write failed');
    },
  });
  const errContainer = doc.createElement('div');
  doc.body.appendChild(errContainer);
  const errPanel = mountSettingsPanel(errContainer, { callApp: errDesktopApp.callApp });
  await errPanel.open();
  assert.equal(doc.listenerCount('keydown'), 2);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]').getAttribute('data-settings-panel-style'), '2');

  errContainer.querySelector('[data-open-data-dir]').click();
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-settings-status]').textContent, 'shell open failed');
  assert.equal(errContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  assert.equal(errContainer.querySelector('[data-open-data-dir]').disabled, false);

  errContainer.querySelectorAll('form')[1].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-settings-status]').textContent, 'settings write failed');
  assert.equal(errContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  assert.equal(errContainer.querySelector('[data-settings-save]').disabled, false);

  errPanel.destroy();
  assert.equal(doc.listenerCount('keydown'), 1);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]').getAttribute('data-settings-panel-style'), '1');

  // Escape closes panel and removes keydown listener
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(panel.isOpen(), false);
  assert.equal(closes.length, 1);
  assert.equal(doc.listenerCount('keydown'), 0);

  // Re-open, then verify destroy() removes overlay, style, and all listeners
  await panel.open();
  assert.equal(doc.listenerCount('keydown'), 1);

  const overlay = container.querySelector('.settings-overlay');
  const closeBtn = container.querySelector('[data-settings-close]');
  assert.ok(overlay.listenerCount('click') > 0);
  assert.ok(closeBtn.listenerCount('click') > 0);
  assert.ok(secretsForm.listenerCount('submit') > 0);
  assert.ok(desktopForm.listenerCount('submit') > 0);
  assert.ok(openDirBtn.listenerCount('click') > 0);

  panel.destroy();

  assert.equal(panel.isOpen(), false);
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(overlay.listenerCount(), 0);
  assert.equal(closeBtn.listenerCount(), 0);
  assert.equal(secretsForm.listenerCount(), 0);
  assert.equal(desktopForm.listenerCount(), 0);
  assert.equal(openDirBtn.listenerCount(), 0);
  assert.equal(container.children.length, 0);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]'), null);

  // Subsequent interactions after destroy are no-ops and do not call desktopApp
  const callsBeforePostDestroy = desktopApp.calls.length;
  await panel.open();
  await panel.refresh();
  assert.equal(panel.toggle(), false);
  panel.close();
  panel.destroy();
  secretsForm.dispatchEvent({ type: 'submit' });
  desktopForm.dispatchEvent({ type: 'submit' });
  openDirBtn.click();
  await flushMicrotasks();
  assert.equal(desktopApp.calls.length, callsBeforePostDestroy);
});

test('4. parseSecretsStatus supports provider-level secrets-store payloads and per-field overrides', async () => {
  const doc = createFakeDom();

  // Provider-level payload matching electron/secrets-store.mjs getSecretStatus()
  const providerContainer = doc.createElement('div');
  doc.body.appendChild(providerContainer);
  const providerBridge = createMockDesktopApp({
    'secrets.status': async () => ({
      kiwoom: true,
      alpaca: false,
      databento: true,
      alpacaFeed: 'sip',
      encryptionAvailable: true,
    }),
  });
  const providerPanel = mountSettingsPanel(providerContainer, { callApp: providerBridge.callApp });
  const providerLoaded = await providerPanel.open();

  assert.deepEqual(providerLoaded.secrets.configured, {
    kiwoomAppKey: true,
    kiwoomSecretKey: true,
    alpacaKeyId: false,
    alpacaSecretKey: false,
    databentoApiKey: true,
  });
  assert.equal(providerLoaded.secrets.alpacaFeed, 'sip');
  assert.equal(providerContainer.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'true');
  assert.equal(providerContainer.querySelector('[data-secret-badge="kiwoomSecretKey"]').getAttribute('data-configured'), 'true');
  assert.equal(providerContainer.querySelector('[data-secret-badge="alpacaKeyId"]').getAttribute('data-configured'), 'false');
  assert.equal(providerContainer.querySelector('[data-secret-badge="alpacaSecretKey"]').getAttribute('data-configured'), 'false');
  assert.equal(providerContainer.querySelector('[data-secret-badge="databentoApiKey"]').getAttribute('data-configured'), 'true');
  providerPanel.destroy();

  // Combined payload where per-field boolean flags take precedence over provider-level booleans
  const mixedContainer = doc.createElement('div');
  doc.body.appendChild(mixedContainer);
  const mixedBridge = createMockDesktopApp({
    'secrets.status': async () => ({
      kiwoom: false,
      alpaca: true,
      databento: false,
      kiwoomAppKey: true,
      kiwoomSecretKey: false,
      alpacaKeyId: true,
      alpacaSecretKey: true,
      databentoApiKey: false,
      alpacaFeed: 'iex',
      encryptionAvailable: true,
    }),
  });
  const mixedPanel = mountSettingsPanel(mixedContainer, { callApp: mixedBridge.callApp });
  const mixedLoaded = await mixedPanel.open();

  assert.deepEqual(mixedLoaded.secrets.configured, {
    kiwoomAppKey: true,
    kiwoomSecretKey: false,
    alpacaKeyId: true,
    alpacaSecretKey: true,
    databentoApiKey: false,
  });
  assert.equal(mixedContainer.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'true');
  assert.equal(mixedContainer.querySelector('[data-secret-badge="kiwoomSecretKey"]').getAttribute('data-configured'), 'false');
  mixedPanel.destroy();
});
