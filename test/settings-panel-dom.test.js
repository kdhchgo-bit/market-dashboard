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

test('mount/open/close/toggle lifecycle, focus trap, and noop fallback', async () => {
  const noop = mountSettingsPanel(null);
  assert.equal(noop.isOpen(), false);
  assert.equal(noop.toggle(), false);
  assert.equal(await noop.refresh(), null);
  noop.open();
  noop.close();
  noop.destroy();

  const doc = createFakeDom();
  const triggerBtn = doc.createElement('button');
  doc.body.appendChild(triggerBtn);
  triggerBtn.focus();

  const container = doc.createElement('div');
  container.hidden = true;
  doc.body.appendChild(container);

  const app = createMockApp();
  let closeCount = 0;
  const panel = mountSettingsPanel(container, {
    callApp: app.callApp,
    onClose: () => {
      closeCount += 1;
      throw new Error('onClose failure must not break close()');
    },
  });

  const styleEl = doc.head.querySelector('style[data-settings-panel-style]');
  assert.ok(styleEl);
  assert.equal(styleEl.getAttribute('data-settings-panel-style'), '1');

  const overlay = container.querySelector('.settings-overlay');
  const dialog = container.querySelector('.settings-drawer');
  const closeBtn = container.querySelector('[data-settings-close]');
  assert.equal(overlay.hidden, true);
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(panel.isOpen(), false);

  // Opening updates visibility, moves focus to close button, attaches keydown, and loads state
  await panel.open();
  assert.equal(panel.isOpen(), true);
  assert.equal(container.hidden, false);
  assert.equal(overlay.hidden, false);
  assert.equal(doc.activeElement, closeBtn);
  assert.equal(doc.listenerCount('keydown'), 1);

  // Calling open() while already open refreshes data without attaching duplicate listeners
  await panel.open();
  assert.equal(doc.listenerCount('keydown'), 1);
  assert.equal(app.calls.filter(c => c.action === 'settings.get').length, 2);

  // Clicking inside dialog does not close; clicking overlay backdrop closes and restores focus
  overlay.dispatchEvent({ type: 'click', target: dialog });
  assert.equal(panel.isOpen(), true);

  overlay.dispatchEvent({ type: 'click', target: overlay });
  assert.equal(panel.isOpen(), false);
  assert.equal(overlay.hidden, true);
  assert.equal(container.hidden, true);
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(closeCount, 1);

  // toggle(true) opens, Tab wraps focus inside dialog, toggle(false) closes
  assert.equal(panel.toggle(true), true);
  await flushMicrotasks();
  assert.equal(panel.isOpen(), true);

  const saveSettingsBtn = container.querySelector('[data-settings-save]');
  saveSettingsBtn.focus();
  const tabForwardResult = doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: false,
  });
  assert.equal(tabForwardResult, false);
  assert.equal(doc.activeElement, closeBtn);

  const tabBackwardResult = doc.dispatchEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
  });
  assert.equal(tabBackwardResult, false);
  assert.equal(doc.activeElement, saveSettingsBtn);

  // Close button click closes
  closeBtn.click();
  assert.equal(panel.isOpen(), false);
  assert.equal(closeCount, 2);

  panel.destroy();
});

test('credential status display masks secrets and never exposes plaintext in DOM', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const leakedValues = [
    'KW_APP_RAW_SECRET_01',
    'KW_SEC_RAW_SECRET_02',
    'ALP_KEY_RAW_SECRET_03',
    'ALP_SEC_RAW_SECRET_04',
    'DB_API_RAW_SECRET_05',
  ];

  const app = createMockApp({
    'secrets.status': async () => ({
      encryptionAvailable: true,
      keys: {
        kiwoomAppKey: { saved: true },
        kiwoomSecretKey: { hasValue: false },
        alpaca: { set: true },
        alpacaSecretKey: { configured: false },
        databentoApiKey: true,
      },
      feed: 'sip',
      // Unexpected extra plaintext fields from an upstream payload must never reach DOM
      kiwoomAppKey: leakedValues[0],
      kiwoomSecretKey: leakedValues[1],
      alpacaKeyId: leakedValues[2],
      alpacaSecretKey: leakedValues[3],
      databentoApiKey: leakedValues[4],
    }),
  });

  const panel = mountSettingsPanel(container, { callApp: app.callApp });
  const result = await panel.open();

  assert.deepEqual(result.secrets.configured, {
    kiwoomAppKey: true,
    kiwoomSecretKey: false,
    alpacaKeyId: true,
    alpacaSecretKey: false,
    databentoApiKey: true,
  });
  assert.equal(result.secrets.alpacaFeed, 'sip');
  assert.equal(container.querySelector('[data-alpaca-feed]').value, 'sip');
  assert.equal(container.querySelector('[data-encryption-warning]').hidden, true);
  assert.equal(container.querySelector('[data-secrets-save]').disabled, false);

  for (const [key, expected] of Object.entries(result.secrets.configured)) {
    const badge = container.querySelector(`[data-secret-badge="${key}"]`);
    const input = container.querySelector(`[data-secret-input="${key}"]`);
    const delBtn = container.querySelector(`[data-secret-delete="${key}"]`);
    assert.equal(badge.getAttribute('data-configured'), expected ? 'true' : 'false');
    assert.equal(badge.textContent, expected ? '저장됨' : '미설정');
    assert.equal(input.getAttribute('type'), 'password');
    assert.equal(input.getAttribute('autocomplete'), 'off');
    assert.equal(input.getAttribute('spellcheck'), 'false');
    assert.equal(input.value, '');
    assert.equal(delBtn.disabled, !expected);
  }

  assertNoPlaintextInDom(container, leakedValues);

  // When encryptionAvailable is false, warning shows and save is blocked
  const warnContainer = doc.createElement('div');
  doc.body.appendChild(warnContainer);
  const toasts = [];
  const warnApp = createMockApp({
    'secrets.status': async () => ({
      encryptionAvailable: false,
      configured: {},
    }),
  });
  const warnPanel = mountSettingsPanel(warnContainer, {
    callApp: warnApp.callApp,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  await warnPanel.open();
  assert.equal(warnContainer.querySelector('[data-encryption-warning]').hidden, false);
  assert.equal(warnContainer.querySelector('[data-secrets-save]').disabled, true);

  warnContainer.querySelector('[data-secret-input="kiwoomAppKey"]').value = 'WILL_NOT_SAVE';
  warnContainer.querySelectorAll('form')[0].dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(warnApp.calls.filter(c => c.action === 'secrets.save').length, 0);
  assert.equal(warnContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(toasts.at(-1)?.kind, 'error');

  warnPanel.destroy();
  panel.destroy();
});

test('save actions for secrets, feed, delete confirmation (with Escape cancel), and openDataDir', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  const app = createMockApp();
  const accessUpdates = [];
  const toasts = [];
  const panel = mountSettingsPanel(container, {
    callApp: app.callApp,
    onAccessChanged: payload => accessUpdates.push(payload),
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });

  await panel.open();
  const [secretsForm] = container.querySelectorAll('form');

  // No inputs and unchanged feed -> info status, no RPC
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 0);
  assert.equal(container.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'info');
  assert.equal(toasts.at(-1)?.kind, 'info');

  // Save trimmed keys and changed feed
  const kiwoomInput = container.querySelector('[data-secret-input="kiwoomAppKey"]');
  const alpacaFeed = container.querySelector('[data-alpaca-feed]');
  kiwoomInput.value = '  KW_KEY_SECRET_ABC  ';
  alpacaFeed.value = 'sip';

  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  const saveCalls = app.calls.filter(c => c.action === 'secrets.save');
  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0].params, {
    kiwoomAppKey: 'KW_KEY_SECRET_ABC',
    alpacaFeed: 'sip',
  });
  assert.equal(kiwoomInput.value, '');
  assertNoPlaintextInDom(container, ['KW_KEY_SECRET_ABC']);
  assert.equal(container.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'true');
  assert.equal(container.querySelector('[data-secret-delete="kiwoomAppKey"]').disabled, false);
  assert.equal(container.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'success');
  assert.equal(accessUpdates.length, 1);
  assert.equal(toasts.at(-1)?.kind, 'success');

  // Delete confirmation bar: Escape cancels confirm bar without closing panel
  const deleteBtn = container.querySelector('[data-secret-delete="kiwoomAppKey"]');
  const confirmBar = container.querySelector('[data-secret-confirm="kiwoomAppKey"]');
  const confirmYesBtn = container.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]');

  deleteBtn.click();
  assert.equal(confirmBar.hidden, false);
  assert.equal(deleteBtn.hidden, true);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(panel.isOpen(), true);
  assert.equal(confirmBar.hidden, true);
  assert.equal(deleteBtn.hidden, false);
  assert.equal(doc.activeElement, deleteBtn);
  assert.equal(app.calls.filter(c => c.action === 'secrets.save').length, 1);

  // Confirm delete clears configured flag via empty string patch
  deleteBtn.click();
  confirmYesBtn.click();
  await flushMicrotasks();

  const saveCallsAfterDelete = app.calls.filter(c => c.action === 'secrets.save');
  assert.equal(saveCallsAfterDelete.length, 2);
  assert.deepEqual(saveCallsAfterDelete[1].params, { kiwoomAppKey: '' });
  assert.equal(container.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'false');
  assert.equal(container.querySelector('[data-secret-delete="kiwoomAppKey"]').disabled, true);
  assert.equal(accessUpdates.length, 2);

  // Open data directory button invokes app.openDataDir
  const openDirBtn = container.querySelector('[data-open-data-dir]');
  openDirBtn.click();
  await flushMicrotasks();
  assert.equal(app.calls.filter(c => c.action === 'app.openDataDir').length, 1);
  assert.equal(openDirBtn.disabled, false);

  panel.destroy();
});

test('autostart toggle handling loads, saves, and reconciles normalized server responses', async () => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  doc.body.appendChild(container);

  let serverAutoStart = true;
  const app = createMockApp({
    'settings.get': async () => ({
      settings: {
        userDataDir: 'C:\\Users\\demo\\market-desk',
        closeToTray: false,
        desktopNotifications: true,
        autoStart: serverAutoStart,
      },
    }),
    'settings.save': async params => {
      // Simulate main process rejecting or normalizing autoStart when toggling on
      const normalizedAutoStart = params.autoStart === true ? false : Boolean(params.autoStart);
      serverAutoStart = normalizedAutoStart;
      return {
        settings: {
          userDataDir: 'C:\\Users\\demo\\market-desk',
          closeToTray: Boolean(params.closeToTray),
          desktopNotifications: Boolean(params.desktopNotifications),
          autoStart: normalizedAutoStart,
        },
      };
    },
  });

  const toasts = [];
  const panel = mountSettingsPanel(container, {
    callApp: app.callApp,
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });

  await panel.open();

  const closeToTrayBox = container.querySelector('[data-setting="closeToTray"]');
  const notificationsBox = container.querySelector('[data-setting="desktopNotifications"]');
  const autoStartBox = container.querySelector('[data-setting="autoStart"]');
  const desktopForm = container.querySelectorAll('form')[1];

  assert.equal(closeToTrayBox.checked, false);
  assert.equal(notificationsBox.checked, true);
  assert.equal(autoStartBox.checked, true);
  assert.equal(container.querySelector('[data-user-data-dir]').textContent, 'C:\\Users\\demo\\market-desk');

  // Toggle autoStart off and save
  autoStartBox.checked = false;
  closeToTrayBox.checked = true;
  desktopForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  let saveCalls = app.calls.filter(c => c.action === 'settings.save');
  assert.equal(saveCalls.length, 1);
  assert.deepEqual(saveCalls[0].params, {
    closeToTray: true,
    desktopNotifications: true,
    autoStart: false,
  });
  assert.equal(autoStartBox.checked, false);
  assert.equal(container.querySelector('[data-settings-status]').getAttribute('data-kind'), 'success');
  assert.equal(toasts.at(-1)?.kind, 'success');

  // Toggle autoStart back on; returned normalized false updates checkbox back to false
  autoStartBox.checked = true;
  desktopForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();

  saveCalls = app.calls.filter(c => c.action === 'settings.save');
  assert.equal(saveCalls.length, 2);
  assert.equal(saveCalls[1].params.autoStart, true);
  assert.equal(autoStartBox.checked, false);

  panel.destroy();
});

test('error handling for missing bridge, partial/full IPC failures, stale refresh, and save rejections', async () => {
  const doc = createFakeDom();

  // 1) Missing callApp bridge
  const noBridgeContainer = doc.createElement('div');
  doc.body.appendChild(noBridgeContainer);
  const noBridgePanel = mountSettingsPanel(noBridgeContainer);
  assert.equal(await noBridgePanel.open(), null);
  assert.equal(noBridgeContainer.querySelector('[data-user-data-dir]').textContent, '(경로 정보 없음)');
  assert.equal(noBridgeContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(noBridgeContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  noBridgePanel.destroy();

  // 2) Partial refresh failure: settings.get fails while secrets.status succeeds
  const partialContainer = doc.createElement('div');
  doc.body.appendChild(partialContainer);
  const partialApp = createMockApp({
    'settings.get': async () => {
      throw new Error('settings read timeout');
    },
    'secrets.status': async () => ({
      encryptionAvailable: true,
      configured: { databentoApiKey: true },
      alpacaFeed: 'iex',
    }),
  });
  const partialPanel = mountSettingsPanel(partialContainer, { callApp: partialApp.callApp });
  const partialResult = await partialPanel.open();
  assert.equal(partialResult.settings, null);
  assert.equal(partialResult.secrets.configured.databentoApiKey, true);
  assert.equal(partialContainer.querySelector('[data-user-data-dir]').textContent, '(경로 조회 실패)');
  assert.equal(partialContainer.querySelector('[data-settings-status]').textContent, 'settings read timeout');
  assert.equal(partialContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  assert.equal(partialContainer.querySelector('[data-secret-badge="databentoApiKey"]').getAttribute('data-configured'), 'true');
  partialPanel.destroy();

  // 3) Save / delete / openDataDir rejections restore button states and surface error status + toast
  const errContainer = doc.createElement('div');
  doc.body.appendChild(errContainer);
  const errToasts = [];
  const errApp = createMockApp({
    'secrets.status': async () => ({
      encryptionAvailable: true,
      configured: { kiwoomAppKey: true },
      alpacaFeed: 'iex',
    }),
    'secrets.save': async () => {
      throw new Error('DPAPI write denied');
    },
    'settings.save': async () => {
      throw new Error('settings disk full');
    },
    'app.openDataDir': async () => {
      throw new Error('explorer launch failed');
    },
  });
  const errPanel = mountSettingsPanel(errContainer, {
    callApp: errApp.callApp,
    onToast: (msg, kind) => errToasts.push({ msg, kind }),
  });
  await errPanel.open();

  const [secretsForm, desktopForm] = errContainer.querySelectorAll('form');
  errContainer.querySelector('[data-secret-input="alpacaKeyId"]').value = 'SECRET_FAIL';
  secretsForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-secrets-status]').textContent, 'DPAPI write denied');
  assert.equal(errContainer.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'error');
  assert.equal(errContainer.querySelector('[data-secrets-save]').disabled, false);
  assert.equal(errToasts.at(-1)?.kind, 'error');

  errContainer.querySelector('[data-secret-delete="kiwoomAppKey"]').click();
  errContainer.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]').click();
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-secrets-status]').textContent, 'DPAPI write denied');
  assert.equal(errContainer.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]').disabled, false);

  desktopForm.dispatchEvent({ type: 'submit' });
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-settings-status]').textContent, 'settings disk full');
  assert.equal(errContainer.querySelector('[data-settings-status]').getAttribute('data-kind'), 'error');
  assert.equal(errContainer.querySelector('[data-settings-save]').disabled, false);

  errContainer.querySelector('[data-open-data-dir]').click();
  await flushMicrotasks();
  assert.equal(errContainer.querySelector('[data-settings-status]').textContent, 'explorer launch failed');
  assert.equal(errContainer.querySelector('[data-open-data-dir]').disabled, false);

  errPanel.destroy();

  // 4) Stale refresh result is ignored if a newer refresh finishes first
  const staleContainer = doc.createElement('div');
  doc.body.appendChild(staleContainer);
  const firstSettings = createDeferred();
  let getCount = 0;
  const staleApp = createMockApp({
    'settings.get': async () => {
      getCount += 1;
      if (getCount === 1) return firstSettings.promise;
      return {
        userDataDir: 'C:\\fresh-dir',
        closeToTray: true,
        desktopNotifications: true,
        autoStart: true,
      };
    },
  });
  const stalePanel = mountSettingsPanel(staleContainer, { callApp: staleApp.callApp });
  const firstRefresh = stalePanel.open();
  const secondRefresh = stalePanel.refresh();
  await secondRefresh;
  assert.equal(staleContainer.querySelector('[data-user-data-dir]').textContent, 'C:\\fresh-dir');
  assert.equal(staleContainer.querySelector('[data-setting="autoStart"]').checked, true);

  firstSettings.resolve({
    userDataDir: 'C:\\stale-dir',
    closeToTray: false,
    desktopNotifications: false,
    autoStart: false,
  });
  assert.equal(await firstRefresh, null);
  assert.equal(staleContainer.querySelector('[data-user-data-dir]').textContent, 'C:\\fresh-dir');
  assert.equal(staleContainer.querySelector('[data-setting="autoStart"]').checked, true);

  stalePanel.destroy();
});

test('destroy() removes DOM, shared style refcounts, document/element listeners, and ignores late async/API calls', async () => {
  const doc = createFakeDom();
  const containerA = doc.createElement('div');
  const containerB = doc.createElement('div');
  doc.body.append(containerA, containerB);

  const pendingSave = createDeferred();
  const appA = createMockApp({
    'secrets.save': async () => pendingSave.promise,
  });
  const appB = createMockApp();

  const accessCallbacks = [];
  const toasts = [];
  const panelA = mountSettingsPanel(containerA, {
    callApp: appA.callApp,
    onAccessChanged: v => accessCallbacks.push(v),
    onToast: (msg, kind) => toasts.push({ msg, kind }),
  });
  const panelB = mountSettingsPanel(containerB, { callApp: appB.callApp });

  assert.equal(doc.head.querySelector('style[data-settings-panel-style]').getAttribute('data-settings-panel-style'), '2');

  await panelA.open();
  await panelB.open();
  assert.equal(doc.listenerCount('keydown'), 2);

  const overlayA = containerA.querySelector('.settings-overlay');
  const closeBtnA = containerA.querySelector('[data-settings-close]');
  const [secretsFormA, desktopFormA] = containerA.querySelectorAll('form');
  const openDirBtnA = containerA.querySelector('[data-open-data-dir]');
  const inputA = containerA.querySelector('[data-secret-input="kiwoomAppKey"]');
  inputA.value = 'IN_FLIGHT_SECRET';

  // Trigger in-flight secrets.save, then destroy before it resolves
  secretsFormA.dispatchEvent({ type: 'submit' });
  await flushMicrotasks(2);

  panelA.destroy();

  // DOM, listeners, input values, and refcounted style updated cleanly
  assert.equal(panelA.isOpen(), false);
  assert.equal(inputA.value, '');
  assert.equal(containerA.children.length, 0);
  assert.equal(doc.listenerCount('keydown'), 1);
  assert.equal(overlayA.listenerCount(), 0);
  assert.equal(closeBtnA.listenerCount(), 0);
  assert.equal(secretsFormA.listenerCount(), 0);
  assert.equal(desktopFormA.listenerCount(), 0);
  assert.equal(openDirBtnA.listenerCount(), 0);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]').getAttribute('data-settings-panel-style'), '1');

  // Resolving in-flight save after destroy does not invoke callbacks or alter state
  pendingSave.resolve({ configured: { kiwoomAppKey: true } });
  await flushMicrotasks();
  assert.equal(accessCallbacks.length, 0);
  assert.equal(toasts.filter(t => t.kind === 'success').length, 0);

  // Post-destroy API calls and DOM events are no-ops
  const callsBefore = appA.calls.length;
  assert.equal(await panelA.open(), null);
  assert.equal(await panelA.refresh(), null);
  assert.equal(panelA.toggle(true), false);
  panelA.close();
  panelA.destroy();
  secretsFormA.dispatchEvent({ type: 'submit' });
  desktopFormA.dispatchEvent({ type: 'submit' });
  openDirBtnA.click();
  await flushMicrotasks();
  assert.equal(appA.calls.length, callsBefore);

  // Destroying last panel removes style tag and remaining document listener
  panelB.destroy();
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(doc.head.querySelector('style[data-settings-panel-style]'), null);
});
