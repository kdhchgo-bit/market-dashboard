import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountSettingsPanel } from '../src/settings-panel.js';
import { createSecretsStore, DEFAULT_SETTINGS, SECRET_KEYS } from '../electron/secrets-store.mjs';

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

function createXorSafeStorage(initialAvailable = true, xorKey = 0x5a) {
  let available = Boolean(initialAvailable);
  const magic = Buffer.from('XOR1');

  return {
    setAvailable(next) {
      available = Boolean(next);
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plaintext) {
      if (!available) {
        throw new Error('safeStorage encryption unavailable');
      }
      const raw = Buffer.from(String(plaintext), 'utf8');
      const out = Buffer.allocUnsafe(magic.length + raw.length);
      magic.copy(out, 0);
      for (let i = 0; i < raw.length; i++) {
        out[magic.length + i] = raw[i] ^ ((xorKey + i) & 0xff);
      }
      return out;
    },
    decryptString(buf) {
      if (!available) {
        throw new Error('safeStorage encryption unavailable');
      }
      if (!Buffer.isBuffer(buf) || buf.length < magic.length || !buf.subarray(0, magic.length).equals(magic)) {
        throw new Error('invalid XOR payload');
      }
      const len = buf.length - magic.length;
      const plain = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) {
        plain[i] = buf[magic.length + i] ^ ((xorKey + i) & 0xff);
      }
      return plain.toString('utf8');
    },
  };
}

function createStoreBridge({ store, userDataDir }) {
  const calls = [];
  const replies = [];
  const inFlight = new Set();

  async function callApp(action, params) {
    const p = (async () => {
      calls.push({ action, params });
      let result;
      switch (action) {
        case 'settings.get': {
          const loaded = await store.loadSettings();
          result = { ...loaded, userDataDir };
          break;
        }
        case 'settings.save': {
          const next = await store.saveSettings(params);
          result = { ...next, userDataDir };
          break;
        }
        case 'secrets.status': {
          result = await store.getSecretStatus();
          break;
        }
        case 'secrets.save': {
          result = await store.saveSecretUpdates(params ?? {});
          break;
        }
        case 'app.openDataDir': {
          result = { ok: true, path: userDataDir };
          break;
        }
        default:
          throw new Error(`Unsupported IPC action: ${action}`);
      }
      replies.push({ action, result });
      return result;
    })();
    inFlight.add(p);
    try {
      return await p;
    } finally {
      inFlight.delete(p);
    }
  }

  async function waitIdle() {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
      await new Promise(resolve => setImmediate(resolve));
    }
    await new Promise(resolve => setImmediate(resolve));
  }

  return { callApp, calls, replies, waitIdle };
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
      assert.equal(
        String(node.textContent ?? '').includes(secret),
        false,
        `DOM node <${node.tagName}> textContent leaked secret`,
      );
      for (const [attrName, attrVal] of node.attributes.entries()) {
        assert.equal(
          String(attrVal).includes(secret),
          false,
          `DOM node <${node.tagName}> attr ${attrName} leaked secret`,
        );
      }
      for (const [dsKey, dsVal] of Object.entries(node.dataset)) {
        assert.equal(
          String(dsVal).includes(secret),
          false,
          `DOM node <${node.tagName}> dataset.${dsKey} leaked secret`,
        );
      }
    }
  }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for async UI/store state');
    }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'market-desk-settings-int-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('1. Saving Kiwoom/Alpaca/Databento keys through Settings UI persists encrypted secrets.enc and exposes boolean-only UI status without plaintext echo', async () => {
  await withTempDir(async dir => {
    const safeStorage = createXorSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const bridge = createStoreBridge({ store, userDataDir: dir });

    const doc = createFakeDom();
    const container = doc.createElement('div');
    container.hidden = true;
    doc.body.appendChild(container);

    const accessEvents = [];
    const toasts = [];
    const panel = mountSettingsPanel(container, {
      callApp: bridge.callApp,
      onAccessChanged: status => accessEvents.push(status),
      onToast: (msg, kind) => toasts.push({ msg, kind }),
    });

    await panel.open();
    assert.equal(panel.isOpen(), true);
    assert.equal(container.querySelector('[data-user-data-dir]').textContent, dir);

    for (const key of SECRET_KEYS) {
      const badge = container.querySelector(`[data-secret-badge="${key}"]`);
      assert.equal(badge.getAttribute('data-configured'), 'false');
      assert.equal(badge.textContent, '미설정');
      assert.equal(container.querySelector(`[data-secret-delete="${key}"]`).disabled, true);
    }

    const secretValues = {
      kiwoomAppKey: 'KW_LIVE_APP_9911',
      kiwoomSecretKey: 'KW_LIVE_SEC_8822',
      alpacaKeyId: 'PK_ALPACA_7733',
      alpacaSecretKey: 'SK_ALPACA_6644',
      databentoApiKey: 'DB_KEY_5555',
    };

    for (const [key, val] of Object.entries(secretValues)) {
      const input = container.querySelector(`[data-secret-input="${key}"]`);
      assert.equal(input.getAttribute('type'), 'password');
      input.value = val;
    }

    const forms = container.querySelectorAll('form');
    const secretsForm = forms[0];
    secretsForm.dispatchEvent({ type: 'submit' });
    await bridge.waitIdle();
    await waitFor(() => container.querySelector('[data-secrets-status]').getAttribute('data-kind') === 'success');

    // Verify encrypted secrets.enc on disk contains ciphertext, not plaintext
    const secretsPath = join(dir, 'secrets.enc');
    const rawEnc = await readFile(secretsPath);
    assert.equal(rawEnc.subarray(0, 4).toString('utf8'), 'XOR1');
    for (const val of Object.values(secretValues)) {
      assert.equal(rawEnc.includes(Buffer.from(val, 'utf8')), false, 'secrets.enc must not contain plaintext');
    }
    const decryptedJson = JSON.parse(safeStorage.decryptString(rawEnc));
    assert.deepEqual(decryptedJson, secretValues);

    // Verify bridge replies never exposed plaintext keys (boolean-only provider flags)
    const statusReplies = bridge.replies.filter(r => r.action === 'secrets.status' || r.action === 'secrets.save');
    assert.ok(statusReplies.length >= 2);
    for (const { result } of statusReplies) {
      for (const secretKey of SECRET_KEYS) {
        assert.equal(Object.hasOwn(result, secretKey), false);
      }
      const serialized = JSON.stringify(result);
      for (const val of Object.values(secretValues)) {
        assert.equal(serialized.includes(val), false);
      }
    }

    const lastSaveReply = bridge.replies.findLast(r => r.action === 'secrets.save').result;
    assert.deepEqual(lastSaveReply, {
      kiwoom: true,
      alpaca: true,
      databento: true,
      alpacaFeed: 'iex',
      encryptionAvailable: true,
    });

    // Verify UI badges show configured: true and inputs + DOM hold zero plaintext
    for (const key of SECRET_KEYS) {
      const badge = container.querySelector(`[data-secret-badge="${key}"]`);
      const input = container.querySelector(`[data-secret-input="${key}"]`);
      const delBtn = container.querySelector(`[data-secret-delete="${key}"]`);
      assert.equal(badge.getAttribute('data-configured'), 'true');
      assert.equal(badge.textContent, '저장됨');
      assert.equal(input.value, '');
      assert.equal(delBtn.disabled, false);
    }

    assertNoPlaintextInDom(doc.documentElement, Object.values(secretValues));
    assert.equal(container.querySelector('[data-secrets-status]').getAttribute('data-kind'), 'success');
    assert.equal(accessEvents.length, 1);
    assert.deepEqual(accessEvents[0], {
      encryptionAvailable: true,
      configured: {
        kiwoomAppKey: true,
        kiwoomSecretKey: true,
        alpacaKeyId: true,
        alpacaSecretKey: true,
        databentoApiKey: true,
      },
      alpacaFeed: 'iex',
    });
    assert.equal(toasts.at(-1)?.kind, 'success');

    // Re-mounting a fresh panel against the same store preserves configured: true without plaintext
    panel.destroy();
    const container2 = doc.createElement('div');
    doc.body.appendChild(container2);
    const panel2 = mountSettingsPanel(container2, { callApp: bridge.callApp });
    await panel2.open();
    for (const key of SECRET_KEYS) {
      assert.equal(container2.querySelector(`[data-secret-badge="${key}"]`).getAttribute('data-configured'), 'true');
    }
    assertNoPlaintextInDom(doc.documentElement, Object.values(secretValues));
    panel2.destroy();
  });
});

test('2. Clearing/deleting a single provider via empty string + confirm deletes only that provider while preserving sibling providers', async () => {
  await withTempDir(async dir => {
    const safeStorage = createXorSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const bridge = createStoreBridge({ store, userDataDir: dir });

    await store.saveSecretUpdates({
      kiwoomAppKey: 'KW_APP_KEEP',
      kiwoomSecretKey: 'KW_SEC_KEEP',
      alpacaKeyId: 'AL_ID_KEEP',
      alpacaSecretKey: 'AL_SEC_KEEP',
      databentoApiKey: 'DB_TO_DELETE',
    });

    const doc = createFakeDom();
    const container = doc.createElement('div');
    doc.body.appendChild(container);

    const accessEvents = [];
    const panel = mountSettingsPanel(container, {
      callApp: bridge.callApp,
      onAccessChanged: status => accessEvents.push(status),
    });

    await panel.open();

    // Step A: Click delete on databentoApiKey -> confirm bar opens, cancel keeps it intact
    const dbDeleteBtn = container.querySelector('[data-secret-delete="databentoApiKey"]');
    const dbConfirmBar = container.querySelector('[data-secret-confirm="databentoApiKey"]');
    const dbCancelBtn = container.querySelector('[data-secret-delete-cancel="databentoApiKey"]');
    const dbConfirmBtn = container.querySelector('[data-secret-delete-confirm="databentoApiKey"]');

    assert.equal(dbDeleteBtn.disabled, false);
    assert.equal(dbConfirmBar.hidden, true);

    dbDeleteBtn.click();
    assert.equal(dbConfirmBar.hidden, false);
    assert.equal(dbDeleteBtn.hidden, true);

    dbCancelBtn.click();
    assert.equal(dbConfirmBar.hidden, true);
    assert.equal(dbDeleteBtn.hidden, false);

    // Step B: Click delete again and confirm -> sends { databentoApiKey: '' }
    dbDeleteBtn.click();
    dbConfirmBtn.click();
    await bridge.waitIdle();
    await waitFor(() => container.querySelector('[data-secret-badge="databentoApiKey"]').getAttribute('data-configured') === 'false');

    const deleteCall = bridge.calls.findLast(c => c.action === 'secrets.save');
    assert.deepEqual(deleteCall, {
      action: 'secrets.save',
      params: { databentoApiKey: '' },
    });

    // Databento cleared in UI and secrets.enc; Kiwoom & Alpaca completely preserved
    assert.equal(container.querySelector('[data-secret-badge="databentoApiKey"]').getAttribute('data-configured'), 'false');
    assert.equal(container.querySelector('[data-secret-badge="databentoApiKey"]').textContent, '미설정');
    assert.equal(container.querySelector('[data-secret-delete="databentoApiKey"]').disabled, true);

    for (const preservedKey of ['kiwoomAppKey', 'kiwoomSecretKey', 'alpacaKeyId', 'alpacaSecretKey']) {
      assert.equal(
        container.querySelector(`[data-secret-badge="${preservedKey}"]`).getAttribute('data-configured'),
        'true',
        `${preservedKey} should remain configured`,
      );
      assert.equal(container.querySelector(`[data-secret-delete="${preservedKey}"]`).disabled, false);
    }

    assert.deepEqual(accessEvents.at(-1), {
      encryptionAvailable: true,
      configured: {
        kiwoomAppKey: true,
        kiwoomSecretKey: true,
        alpacaKeyId: true,
        alpacaSecretKey: true,
        databentoApiKey: false,
      },
      alpacaFeed: 'iex',
    });

    let persisted = await store.loadSecrets();
    assert.deepEqual(persisted, {
      kiwoomAppKey: 'KW_APP_KEEP',
      kiwoomSecretKey: 'KW_SEC_KEEP',
      alpacaKeyId: 'AL_ID_KEEP',
      alpacaSecretKey: 'AL_SEC_KEEP',
      databentoApiKey: '',
      alpacaFeed: 'iex',
    });

    // Step C: Delete one key of Kiwoom via confirm -> sends { kiwoomAppKey: '' }
    // Kiwoom status becomes false while kiwoomSecretKey and all Alpaca keys remain stored in secrets.enc
    container.querySelector('[data-secret-delete="kiwoomAppKey"]').click();
    container.querySelector('[data-secret-delete-confirm="kiwoomAppKey"]').click();
    await bridge.waitIdle();
    await waitFor(() => container.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured') === 'false');

    const kwDeleteCall = bridge.calls.findLast(c => c.action === 'secrets.save');
    assert.deepEqual(kwDeleteCall, {
      action: 'secrets.save',
      params: { kiwoomAppKey: '' },
    });

    assert.equal(container.querySelector('[data-secret-badge="kiwoomAppKey"]').getAttribute('data-configured'), 'false');
    assert.equal(container.querySelector('[data-secret-badge="kiwoomSecretKey"]').getAttribute('data-configured'), 'false');
    assert.equal(container.querySelector('[data-secret-badge="alpacaKeyId"]').getAttribute('data-configured'), 'true');
    assert.equal(container.querySelector('[data-secret-badge="alpacaSecretKey"]').getAttribute('data-configured'), 'true');

    persisted = await store.loadSecrets();
    assert.deepEqual(persisted, {
      kiwoomAppKey: '',
      kiwoomSecretKey: 'KW_SEC_KEEP',
      alpacaKeyId: 'AL_ID_KEEP',
      alpacaSecretKey: 'AL_SEC_KEEP',
      databentoApiKey: '',
      alpacaFeed: 'iex',
    });

    assertNoPlaintextInDom(doc.documentElement, [
      'KW_APP_KEEP',
      'KW_SEC_KEEP',
      'AL_ID_KEEP',
      'AL_SEC_KEEP',
      'DB_TO_DELETE',
    ]);

    panel.destroy();
  });
});

test('3. Saving alpacaFeed (sip vs iex), closeToTray, desktopNotifications, autoStart updates settings.json cleanly and destroy() cleans up listeners', async () => {
  await withTempDir(async dir => {
    const safeStorage = createXorSafeStorage(true);
    const store = createSecretsStore({ userDataDir: dir, safeStorage });
    const bridge = createStoreBridge({ store, userDataDir: dir });

    await store.saveSecretUpdates({ databentoApiKey: 'DB_PERSIST_CHECK' });

    const doc = createFakeDom();
    const container = doc.createElement('div');
    container.hidden = true;
    doc.body.appendChild(container);

    const panel = mountSettingsPanel(container, { callApp: bridge.callApp });
    await panel.open();

    const [secretsForm, desktopForm] = container.querySelectorAll('form');
    const feedSelect = container.querySelector('[data-alpaca-feed]');
    const closeToTrayEl = container.querySelector('[data-setting="closeToTray"]');
    const notificationsEl = container.querySelector('[data-setting="desktopNotifications"]');
    const autoStartEl = container.querySelector('[data-setting="autoStart"]');

    // Initial defaults loaded into UI
    assert.equal(feedSelect.value, DEFAULT_SETTINGS.alpacaFeed);
    assert.equal(closeToTrayEl.checked, DEFAULT_SETTINGS.closeToTray);
    assert.equal(notificationsEl.checked, DEFAULT_SETTINGS.desktopNotifications);
    assert.equal(autoStartEl.checked, DEFAULT_SETTINGS.autoStart);

    // Switch alpacaFeed from iex -> sip through secretsForm submit
    feedSelect.value = 'sip';
    secretsForm.dispatchEvent({ type: 'submit' });
    await bridge.waitIdle();
    await waitFor(() => container.querySelector('[data-secrets-status]').getAttribute('data-kind') === 'success');

    const settingsPath = join(dir, 'settings.json');
    let settingsJson = JSON.parse(await readFile(settingsPath, 'utf8'));
    assert.deepEqual(settingsJson, {
      closeToTray: true,
      desktopNotifications: true,
      autoStart: false,
      alpacaFeed: 'sip',
    });
    assert.equal(feedSelect.value, 'sip');

    // Update closeToTray, desktopNotifications, autoStart through desktopForm submit
    closeToTrayEl.checked = false;
    notificationsEl.checked = false;
    autoStartEl.checked = true;
    desktopForm.dispatchEvent({ type: 'submit' });
    await bridge.waitIdle();
    await waitFor(() => container.querySelector('[data-settings-status]').getAttribute('data-kind') === 'success');

    assert.equal(container.querySelector('[data-settings-status]').getAttribute('data-kind'), 'success');
    settingsJson = JSON.parse(await readFile(settingsPath, 'utf8'));
    assert.deepEqual(settingsJson, {
      closeToTray: false,
      desktopNotifications: false,
      autoStart: true,
      alpacaFeed: 'sip',
    });

    // Switch alpacaFeed back from sip -> iex and verify desktop settings + secrets remain intact
    feedSelect.value = 'iex';
    secretsForm.dispatchEvent({ type: 'submit' });
    await bridge.waitIdle();
    await waitFor(() => feedSelect.value === 'iex' && !container.querySelector('[data-secrets-save]').disabled);

    settingsJson = JSON.parse(await readFile(settingsPath, 'utf8'));
    assert.deepEqual(settingsJson, {
      closeToTray: false,
      desktopNotifications: false,
      autoStart: true,
      alpacaFeed: 'iex',
    });
    assert.equal((await store.loadSecrets()).databentoApiKey, 'DB_PERSIST_CHECK');

    // Verify no leftover .tmp files in userDataDir
    const dirEntries = await readdir(dir);
    assert.deepEqual(dirEntries.filter(name => name.includes('.tmp')), []);

    // Capture mounted elements before destroy() to assert full listener & DOM cleanup
    const overlayEl = container.querySelector('.settings-overlay');
    const closeBtnEl = container.querySelector('[data-settings-close]');
    const openDirBtnEl = container.querySelector('[data-open-data-dir]');
    const deleteBtns = container.querySelectorAll('[data-secret-delete]');
    const confirmBtns = container.querySelectorAll('[data-secret-delete-confirm]');
    const cancelBtns = container.querySelectorAll('[data-secret-delete-cancel]');

    assert.equal(doc.listenerCount('keydown'), 1);
    assert.ok(closeBtnEl.listenerCount('click') > 0);
    assert.ok(overlayEl.listenerCount('click') > 0);
    assert.ok(secretsForm.listenerCount('submit') > 0);
    assert.ok(desktopForm.listenerCount('submit') > 0);
    assert.ok(openDirBtnEl.listenerCount('click') > 0);
    assert.equal(doc.head.querySelectorAll('style[data-settings-panel-style]').length, 1);

    // Destroy panel and verify complete cleanup
    const callCountBeforeDestroy = bridge.calls.length;
    panel.destroy();

    assert.equal(panel.isOpen(), false);
    assert.equal(doc.listenerCount('keydown'), 0);
    assert.equal(closeBtnEl.listenerCount(), 0);
    assert.equal(overlayEl.listenerCount(), 0);
    assert.equal(secretsForm.listenerCount(), 0);
    assert.equal(desktopForm.listenerCount(), 0);
    assert.equal(openDirBtnEl.listenerCount(), 0);
    for (const el of [...deleteBtns, ...confirmBtns, ...cancelBtns]) {
      assert.equal(el.listenerCount(), 0);
    }
    assert.equal(overlayEl.parentNode, null);
    assert.equal(container.children.length, 0);
    assert.equal(doc.head.querySelectorAll('style[data-settings-panel-style]').length, 0);

    // Post-destroy operations and dispatches must be safe no-ops with zero IPC calls
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    secretsForm.dispatchEvent({ type: 'submit' });
    desktopForm.dispatchEvent({ type: 'submit' });
    closeBtnEl.dispatchEvent({ type: 'click' });
    assert.equal(await panel.open(), null);
    assert.equal(await panel.refresh(), null);
    panel.close();
    panel.destroy();
    await bridge.waitIdle();

    assert.equal(bridge.calls.length, callCountBeforeDestroy);
  });
});
