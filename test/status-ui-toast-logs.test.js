import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountToasts } from 'openalgo-charts/widget';
import {
  createLogView,
  createShortcutsModal,
  createToaster,
} from '../src/status-ui.js';
import { groupShortcutsByCategory } from '../src/shortcuts-help.js';

function createFakeDom() {
  const docListeners = new Map();

  class FakeClassList {
    constructor() {
      this._set = new Set();
    }

    _syncFromString(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }

    add(...tokens) {
      for (const token of tokens) {
        if (token) this._set.add(token);
      }
    }

    remove(...tokens) {
      for (const token of tokens) {
        this._set.delete(token);
      }
    }

    contains(token) {
      return this._set.has(token);
    }

    toString() {
      return [...this._set].join(' ');
    }
  }

  class FakeNode {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = String(tagName || '').toUpperCase();
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new FakeClassList();
      this.hidden = false;
      this.tabIndex = 0;
      this.disabled = false;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.id = '';
      this.scrollHeight = 120;
      this.scrollTop = 0;
      this._text = '';
      this._innerHtml = '';
      this._innerHtmlWrites = 0;
      this._listeners = new Map();
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) {
          return true;
        }
        cur = cur.parentNode;
      }
      return false;
    }

    get className() {
      return this.classList.toString();
    }

    set className(val) {
      this.classList._syncFromString(val);
    }

    get firstChild() {
      return this.children[0] ?? null;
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

    get innerHTML() {
      return this._innerHtml;
    }

    set innerHTML(val) {
      this._innerHtml = String(val ?? '');
      this._innerHtmlWrites += 1;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'id') this.id = str;
    }

    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    hasAttribute(name) {
      return this.attributes.has(name);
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

      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const handlers = node._listeners.get(evt.type);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(evt);
          }
        }
        if (evt.stopPropagationCalled) break;
        node = node.parentNode;
      }
      return evt;
    }

    matches(selector) {
      const matchesPart = (el, part) => {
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
          } else {
            return false;
          }
        }
        return true;
      };

      return selector.split(',').some(sel => {
        const parts = sel.trim().split(/\s+/);
        let current = this;
        for (let i = parts.length - 1; i >= 0; i--) {
          if (!current) return false;
          if (i === parts.length - 1) {
            if (!matchesPart(current, parts[i])) return false;
            current = current.parentNode;
          } else {
            while (current && !matchesPart(current, parts[i])) {
              current = current.parentNode;
            }
            if (!current) return false;
            current = current.parentNode;
          }
        }
        return true;
      });
    }

    querySelectorAll(selector) {
      const result = [];
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.matches(selector)) {
            result.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return result;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  const doc = {
    activeElement: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!docListeners.has(key)) docListeners.set(key, new Set());
      docListeners.get(key).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      docListeners.get(key)?.delete(fn);
    },
    listenerCount(type) {
      const bubble = docListeners.get(`${type}:false`)?.size ?? 0;
      const capture = docListeners.get(`${type}:true`)?.size ?? 0;
      return bubble + capture;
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
      for (const key of [`${evt.type}:true`, `${evt.type}:false`]) {
        const handlers = docListeners.get(key);
        if (handlers) {
          for (const handler of [...handlers]) {
            handler(evt);
          }
        }
        if (evt.stopPropagationCalled) break;
      }
      return evt;
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');
  doc.documentElement.appendChild(doc.body);

  return doc;
}

function installFakeTimers(t) {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let nextId = 1;
  const pending = new Map();

  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    pending.set(id, { id, fn, ms, cleared: false });
    return id;
  };
  globalThis.clearTimeout = id => {
    const entry = pending.get(id);
    if (entry) entry.cleared = true;
    pending.delete(id);
  };

  t.after(() => {
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  });

  return {
    list() {
      return [...pending.values()];
    },
    flushAll() {
      while (pending.size > 0) {
        const batch = [...pending.values()];
        for (const item of batch) {
          if (pending.delete(item.id) && !item.cleared) {
            item.fn();
          }
        }
      }
    },
    runNext() {
      const next = pending.values().next().value;
      if (!next) return null;
      pending.delete(next.id);
      if (!next.cleared) next.fn();
      return next;
    },
  };
}

test('mountToasts: info/warn/error variants, max stack bound (5), auto-dismiss, and manual close', t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const timers = installFakeTimers(t);

  const toaster = mountToasts(host, doc);
  t.after(() => toaster.destroy());

  assert.equal(host.classList.contains('oac-toasts'), true);
  assert.equal(host.getAttribute('role'), 'status');
  assert.equal(host.getAttribute('aria-live'), 'polite');

  // info variant schedules 4000ms auto-dismiss
  const infoHandle = toaster.toast('정보 메시지', 'info');
  assert.equal(infoHandle.node.classList.contains('oac-toast--info'), true);
  assert.equal(infoHandle.node.querySelector('.oac-toast__msg').textContent, '정보 메시지');
  assert.equal(timers.list().length, 1);
  assert.equal(timers.list()[0].ms, 4000);

  // warn is not in openalgo-charts' Ea map, so it normalizes to info (4000ms)
  const warnHandle = toaster.toast('경고 메시지', 'warn');
  assert.equal(warnHandle.node.classList.contains('oac-toast--info'), true);
  assert.equal(timers.list().length, 2);
  assert.equal(timers.list()[1].ms, 4000);

  // error variant persists without auto-dismiss timer (ms = 0)
  const errHandle = toaster.toast('오류 메시지', 'error');
  assert.equal(errHandle.node.classList.contains('oac-toast--error'), true);
  assert.equal(timers.list().length, 2);
  assert.equal(toaster.count(), 3);

  // Auto-dismiss fires for info toast -> adds is-out, decrements count, removes node after 160ms
  const infoTimer = timers.runNext();
  assert.equal(infoTimer.ms, 4000);
  assert.equal(infoHandle.node.classList.contains('is-out'), true);
  assert.equal(toaster.count(), 2);
  assert.equal(infoHandle.node.parentNode, host);
  const leaveTimer = timers.list().find(item => item.ms === 160);
  assert.ok(leaveTimer);
  leaveTimer.fn();
  assert.equal(infoHandle.node.parentNode, null);

  // Manual close via close button cancels pending auto-dismiss timer and removes node after leave delay
  const closeBtn = warnHandle.node.querySelector('.oac-toast__x');
  assert.ok(closeBtn);
  closeBtn.dispatchEvent({ type: 'click' });
  assert.equal(warnHandle.node.classList.contains('is-out'), true);
  assert.equal(toaster.count(), 1);
  timers.flushAll();
  assert.equal(warnHandle.node.parentNode, null);

  // Error toast remains until manual dismiss()
  assert.equal(errHandle.node.parentNode, host);
  errHandle.dismiss();
  timers.flushAll();
  assert.equal(errHandle.node.parentNode, null);
  assert.equal(toaster.count(), 0);

  // Max stack bound = 5: pushing 7 toasts retains only the latest 5 in stack
  for (let i = 1; i <= 7; i++) {
    toaster.toast(`msg-${i}`, 'error');
  }
  assert.equal(toaster.count(), 5);
  assert.deepEqual(
    host.children.map(node => node.querySelector('.oac-toast__msg').textContent),
    ['msg-3', 'msg-4', 'msg-5', 'msg-6', 'msg-7'],
  );

  // clear() dismisses all remaining toasts
  toaster.clear();
  assert.equal(toaster.count(), 0);
  timers.flushAll();
  assert.equal(host.children.length, 0);
});

test('createToaster: delegates to mountToasts with onLog and falls back safely when mountToasts cannot attach', t => {
  const doc = createFakeDom();
  const timers = installFakeTimers(t);

  // 1. Primary path with hostElement
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const logged = [];
  const primary = createToaster(host, { onLog: entry => logged.push(entry) });

  primary.toast('일반 알림', 'info');
  primary.toast('경고 알림', 'warn');
  primary.toast('치명 오류', 'error');

  assert.deepEqual(
    logged.map(e => ({ level: e.level, scope: e.scope, message: e.message })),
    [
      { level: 'info', scope: 'ui', message: '일반 알림' },
      { level: 'info', scope: 'ui', message: '경고 알림' },
      { level: 'error', scope: 'ui', message: '치명 오류' },
    ],
  );
  assert.equal(host.children.length, 3);
  primary.destroy();
  timers.flushAll();
  const noopHandle = primary.toast('after destroy', 'info');
  assert.equal(noopHandle.node, null);

  // 2. Fallback path when mountToasts throws on a minimal host lacking classList/setAttribute
  const prevDocument = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  const fallback = createToaster(null);
  t.after(() => fallback.destroy());

  const stack = doc.body.querySelector('.desk-toast-stack');
  assert.ok(stack);

  const fbInfo = fallback.toast('fb-info', 'info');
  const fbErr = fallback.toast('fb-error', 'error');
  assert.equal(fbInfo.node.className, 'desk-toast toast-info');
  assert.equal(fbInfo.node.getAttribute('role'), 'status');
  assert.equal(fbErr.node.className, 'desk-toast toast-error');
  assert.equal(fbErr.node.getAttribute('role'), 'alert');

  // Auto-dismiss for fallback info (3500ms) and manual dismiss for error
  assert.equal(timers.list()[0].ms, 3500);
  assert.equal(timers.list()[1].ms, 5000);
  timers.runNext();
  assert.equal(fbInfo.node.parentNode, null);
  fbErr.dismiss();
  assert.equal(fbErr.node.parentNode, null);

  // Fallback max stack bound = 5
  for (let i = 1; i <= 7; i++) {
    fallback.toast(`fb-${i}`, 'info', { ms: 0 });
  }
  assert.equal(stack.children.length, 5);
  assert.deepEqual(
    stack.children.map(n => n.textContent),
    ['fb-3', 'fb-4', 'fb-5', 'fb-6', 'fb-7'],
  );
});

test('createLogView: append entries, level filter, clear, 500-entry buffer cap, and XSS-safe textContent rendering', t => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const logView = createLogView(container);
  t.after(() => logView.destroy());

  const listEl = container.querySelector('.log-list');
  const selectEl = container.querySelector('select');
  const clearBtn = container.querySelectorAll('button').find(b => b.textContent === '지우기');
  assert.ok(listEl);
  assert.ok(selectEl);
  assert.ok(clearBtn);

  // Append entries via push and pushMany, normalizing scope/level/at
  logView.push({ level: 'info', scope: 'feed', message: 'connected', at: 1700000001000 });
  logView.pushMany([
    { level: 'warn', scope: 'ws', message: 'slow tick', at: 1700000002000 },
    { level: 'error', scope: 'engine', message: 'boom', at: 1700000003000 },
    { level: 'debug', message: 'defaulted fields' },
  ]);

  assert.equal(logView.getEntries().length, 4);
  assert.equal(listEl.children.length, 4);
  assert.equal(logView.getEntries()[3].level, 'info');
  assert.equal(logView.getEntries()[3].scope, 'app');

  // Filter by level (warn shows warn + error; error shows error only; select change updates filter)
  logView.setFilter('warn');
  assert.deepEqual(
    logView.getEntries().map(e => e.message),
    ['slow tick', 'boom'],
  );
  assert.equal(listEl.children.length, 2);

  logView.setFilter('error');
  assert.deepEqual(
    logView.getEntries().map(e => `${e.scope}:${e.message}`),
    ['engine:boom'],
  );
  assert.equal(listEl.children.length, 1);

  selectEl.value = 'all';
  selectEl.dispatchEvent({ type: 'change' });
  assert.equal(logView.getEntries().length, 4);
  assert.equal(listEl.children.length, 4);

  // Clear via button click and clear() API
  clearBtn.dispatchEvent({ type: 'click' });
  assert.equal(logView.getEntries().length, 0);
  assert.equal(listEl.children.length, 0);

  // Buffer cap = 500 via push()
  for (let i = 1; i <= 512; i++) {
    logView.push({
      level: i % 3 === 0 ? 'error' : i % 2 === 0 ? 'warn' : 'info',
      scope: `src-${i}`,
      message: `entry-${i}`,
      at: 1700000000000 + i * 1000,
    });
  }
  assert.equal(logView.getEntries().length, 500);
  assert.equal(logView.getEntries()[0].message, 'entry-13');
  assert.equal(logView.getEntries()[499].message, 'entry-512');
  assert.equal(listEl.children.length, 500);

  // Buffer cap = 500 via pushMany()
  logView.clear();
  const batch = Array.from({ length: 520 }, (_, idx) => ({
    level: 'info',
    scope: 'batch',
    message: `batch-${idx + 1}`,
    at: 1700001000000 + idx * 1000,
  }));
  logView.pushMany(batch);
  assert.equal(logView.getEntries().length, 500);
  assert.equal(logView.getEntries()[0].message, 'batch-21');
  assert.equal(logView.getEntries()[499].message, 'batch-520');

  // XSS payload safety: textContent only, zero innerHTML writes, no injected elements
  const xssScope = '<img src=x onerror="window.__xss=1">';
  const xssMsg = '<script>alert("xss")</script>';
  logView.push({ level: 'error', scope: xssScope, message: xssMsg, at: 1700002000000 });
  const lastRow = listEl.children[listEl.children.length - 1];
  assert.equal(lastRow._innerHtmlWrites, 0);
  assert.equal(lastRow.querySelector('.log-scope')._innerHtmlWrites, 0);
  assert.equal(lastRow.querySelector('.log-message')._innerHtmlWrites, 0);
  assert.equal(listEl.querySelector('script'), null);
  assert.equal(listEl.querySelector('img'), null);
  assert.equal(lastRow.querySelector('.log-scope').textContent, xssScope);
  assert.equal(lastRow.querySelector('.log-message').textContent, xssMsg);
});

test('createShortcutsModal: open/close/Escape/backdrop handling, focus restoration, and shortcut keys match app', t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  const triggerBtn = doc.createElement('button');
  doc.body.append(triggerBtn, host);

  const modal = createShortcutsModal(host, { getActiveWidget: () => null });
  t.after(() => modal.destroy());

  // Open via toggle and check initial focus + DOM
  triggerBtn.focus();
  assert.equal(modal.isOpen(), false);
  modal.open();
  assert.equal(modal.isOpen(), true);

  const backdrop = host.querySelector('.shortcuts-backdrop');
  const dialog = host.querySelector('.shortcuts-modal');
  const closeBtn = host.querySelector('.shortcuts-close');
  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  assert.equal(backdrop.hidden, false);
  assert.equal(doc.activeElement, closeBtn);
  assert.equal(doc.listenerCount('keydown'), 1);

  // Tab and Shift+Tab wrap focus inside modal
  chartBtn.focus();
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(doc.activeElement, closeBtn);
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(doc.activeElement, chartBtn);

  // Clicking inside dialog does NOT close modal
  backdrop.dispatchEvent({ type: 'click', target: dialog });
  assert.equal(modal.isOpen(), true);

  // Clicking backdrop itself closes modal and restores focus
  backdrop.dispatchEvent({ type: 'click', target: backdrop });
  assert.equal(modal.isOpen(), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(doc.activeElement, triggerBtn);
  assert.equal(doc.listenerCount('keydown'), 0);

  // Escape key prevents default, stops propagation, closes modal, and restores focus
  const secondTrigger = doc.createElement('button');
  doc.body.appendChild(secondTrigger);
  secondTrigger.focus();
  modal.toggle();
  assert.equal(modal.isOpen(), true);

  const escEvent = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(escEvent.defaultPrevented, true);
  assert.equal(escEvent.stopPropagationCalled, true);
  assert.equal(modal.isOpen(), false);
  assert.equal(doc.activeElement, secondTrigger);

  // Disconnected previousFocus must not steal focus on close
  const detachedBtn = doc.createElement('button');
  detachedBtn.focus();
  modal.open();
  assert.equal(doc.activeElement, closeBtn);
  modal.close();
  assert.equal(doc.activeElement, closeBtn);

  // Listed shortcut keys match the app's actual keybindings in src/main.js and src/status-ui.js
  const displayedKeys = host.querySelectorAll('.shortcuts-list kbd').map(el => el.textContent);
  assert.deepEqual(
    displayedKeys,
    groupShortcutsByCategory().flatMap(group => group.items.map(item => item.keys))
  );
  for (const coreKey of [
    'Ctrl+K',
    'Ctrl+1 / 2 / 4',
    'Ctrl+B',
    'Ctrl+J',
    'Ctrl+S',
    'F11',
    'Esc',
  ]) {
    assert.ok(displayedKeys.includes(coreKey), `Expected displayedKeys to include ${coreKey}`);
  }

  const mainSrc = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /key === 'k'/);
  assert.match(mainSrc, /key === '1' \|\| key === '2' \|\| key === '4'/);
  assert.match(mainSrc, /key === 'b'/);
  assert.match(mainSrc, /key === 'j'/);
  assert.match(mainSrc, /key === 's'/);
  assert.match(mainSrc, /event\.key === 'F11'/);
  assert.match(mainSrc, /event\.key === 'Escape'/);
});
