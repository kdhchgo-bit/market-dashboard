import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const openShortcutsSpy = {
  calls: [],
  closersCreated: 0,
  closersInvoked: 0,
  throwOnOpen: false,
  throwOnClose: false,
  reset() {
    this.calls = [];
    this.closersCreated = 0;
    this.closersInvoked = 0;
    this.throwOnOpen = false;
    this.throwOnClose = false;
  },
};

globalThis.__STATUS_UI_SHORTCUTS_SPY__ = openShortcutsSpy;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'openalgo-charts/widget' && context.parentURL?.endsWith('/src/status-ui.js')) {
      return { shortCircuit: true, url: 'mock://openalgo-charts-widget-status-ui-test' };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'mock://openalgo-charts-widget-status-ui-test') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `
          export function mountToasts() {
            return {
              toast() { return { node: null, dismiss() {} }; },
              clear() {},
              destroy() {},
            };
          }
          export function openShortcutsPanel(ctx) {
            const spy = globalThis.__STATUS_UI_SHORTCUTS_SPY__;
            spy.calls.push(ctx);
            if (spy.throwOnOpen) {
              throw new Error('openShortcutsPanel failure');
            }
            const id = ++spy.closersCreated;
            return () => {
              spy.closersInvoked += 1;
              if (spy.throwOnClose) {
                throw new Error('closer failure ' + id);
              }
            };
          }
        `,
      };
    }
    return nextLoad(url, context);
  },
});

const { createShortcutsModal, createLogView } = await import('../src/status-ui.js');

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

  class FakeElement {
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
      this.disabled = false;
      this.tabIndex = 0;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.id = '';
      this.scrollHeight = 160;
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

    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'id') this.id = '';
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
          } else if (rest[0] === '[') {
            const m = /^\[([a-zA-Z0-9_-]+)(?:=["']([^"']*)["'])?\]/.exec(rest);
            if (!m) return false;
            const [, attr, expected] = m;
            if (!el.hasAttribute(attr)) return false;
            if (expected !== undefined && el.getAttribute(attr) !== expected) return false;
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
      return new FakeElement(tag, doc, 1);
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

test('createShortcutsModal: Tab and Shift+Tab focus trapping across enabled, single, and disabled controls', t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  const trigger = doc.createElement('button');
  doc.body.append(trigger, host);

  const modal = createShortcutsModal(host, { getActiveWidget: () => null });
  t.after(() => modal.destroy());

  trigger.focus();
  modal.open();

  const dialog = host.querySelector('.shortcuts-modal');
  const closeBtn = host.querySelector('.shortcuts-close');
  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  assert.equal(dialog.getAttribute('role'), 'dialog');
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(dialog.tabIndex, -1);
  assert.equal(doc.activeElement, closeBtn);

  // Tab on first control lets browser move naturally (not prevented)
  const tabFromFirst = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabFromFirst.defaultPrevented, false);

  // Tab on last control wraps focus back to first control
  chartBtn.focus();
  const tabFromLast = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(tabFromLast.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);

  // Shift+Tab on first control wraps focus to last control
  const shiftTabFromFirst = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(shiftTabFromFirst.defaultPrevented, true);
  assert.equal(doc.activeElement, chartBtn);

  // Shift+Tab when dialog itself has focus wraps to last control
  dialog.focus();
  const shiftTabFromDialog = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(shiftTabFromDialog.defaultPrevented, true);
  assert.equal(doc.activeElement, chartBtn);

  // Shift+Tab on last control does not prevent default
  const shiftTabFromLast = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(shiftTabFromLast.defaultPrevented, false);

  // When only one control is enabled, Tab and Shift+Tab trap onto that single control
  chartBtn.disabled = true;
  closeBtn.focus();
  const singleTab = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(singleTab.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);
  const singleShiftTab = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true });
  assert.equal(singleShiftTab.defaultPrevented, true);
  assert.equal(doc.activeElement, closeBtn);

  // When all controls are disabled, Tab falls back to focusing dialog container
  closeBtn.disabled = true;
  trigger.focus();
  const noControlsTab = doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false });
  assert.equal(noControlsTab.defaultPrevented, true);
  assert.equal(doc.activeElement, dialog);
});

test('createShortcutsModal: Escape closes modal, restores connected prior focus, and ignores detached prior focus', t => {
  const doc = createFakeDom();
  const host = doc.createElement('div');
  const firstTrigger = doc.createElement('button');
  const secondTrigger = doc.createElement('button');
  doc.body.append(firstTrigger, secondTrigger, host);

  const modal = createShortcutsModal(host, { getActiveWidget: () => null });
  t.after(() => modal.destroy());

  // Closed state ignores Escape
  const closedEsc = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(closedEsc.defaultPrevented, false);
  assert.equal(modal.isOpen(), false);

  // Open -> Escape prevents default, stops propagation, hides backdrop, removes listener, restores focus
  firstTrigger.focus();
  modal.open();
  assert.equal(modal.isOpen(), true);
  assert.equal(doc.listenerCount('keydown'), 1);

  const backdrop = host.querySelector('.shortcuts-backdrop');
  const closeBtn = host.querySelector('.shortcuts-close');
  assert.equal(backdrop.hidden, false);
  assert.equal(doc.activeElement, closeBtn);

  const escEvt = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(escEvt.defaultPrevented, true);
  assert.equal(escEvt.stopPropagationCalled, true);
  assert.equal(modal.isOpen(), false);
  assert.equal(backdrop.hidden, true);
  assert.equal(doc.listenerCount('keydown'), 0);
  assert.equal(doc.activeElement, firstTrigger);

  // If prior focus is disconnected before close, focus is not restored to detached node
  secondTrigger.focus();
  modal.toggle();
  assert.equal(modal.isOpen(), true);
  assert.equal(doc.activeElement, closeBtn);
  secondTrigger.remove();

  const escEvt2 = doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(escEvt2.defaultPrevented, true);
  assert.equal(modal.isOpen(), false);
  assert.equal(doc.activeElement, closeBtn);

  // destroy() removes backdrop and prevents future open()
  modal.destroy();
  assert.equal(backdrop.parentNode, null);
  modal.open();
  assert.equal(modal.isOpen(), false);
});

test('createShortcutsModal: "차트 작도 단축키 보기" opens chart shortcuts panel when activeWidget exists and shows fallback notice when null', t => {
  openShortcutsSpy.reset();

  const doc = createFakeDom();
  const host = doc.createElement('div');
  const trigger = doc.createElement('button');
  doc.body.append(trigger, host);

  let currentWidget = null;
  const modal = createShortcutsModal(host, { getActiveWidget: () => currentWidget });
  t.after(() => {
    modal.destroy();
    openShortcutsSpy.reset();
  });

  // 1. activeWidget is null -> shows fallback notice and keeps modal open without calling openShortcutsPanel
  trigger.focus();
  modal.open();
  const chartBtn = host.querySelector('.shortcuts-chart-btn');
  const noteEl = host.querySelector('.shortcuts-note');
  assert.equal(chartBtn.textContent, '차트 작도 단축키 보기');
  assert.equal(noteEl.hidden, true);

  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(openShortcutsSpy.calls.length, 0);
  assert.equal(modal.isOpen(), true);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');
  assert.equal(noteEl.getAttribute('role'), 'status');

  // Reopening clears stale fallback notice
  modal.close();
  assert.equal(doc.activeElement, trigger);
  modal.open();
  assert.equal(noteEl.hidden, true);
  assert.equal(noteEl.textContent, '');

  // 2. activeWidget exists without .context -> still falls back safely
  currentWidget = {};
  chartBtn.dispatchEvent({ type: 'click' });
  assert.equal(openShortcutsSpy.calls.length, 0);
  assert.equal(noteEl.hidden, false);
  assert.equal(noteEl.textContent, '활성 차트 위젯이 없습니다.');

  // 3. activeWidget has context -> closes modal, restores focus, and calls openShortcutsPanel(activeWidget.context)
  const chartContextA = { id: 'pane-1', symbol: 'KRW-BTC' };
  currentWidget = { context: chartContextA };
  chartBtn.dispatchEvent({ type: 'click' });

  assert.equal(modal.isOpen(), false);
  assert.equal(doc.activeElement, trigger);
  assert.equal(openShortcutsSpy.calls.length, 1);
  assert.equal(openShortcutsSpy.calls[0], chartContextA);
  assert.equal(openShortcutsSpy.closersInvoked, 0);

  // 4. Subsequent invocation closes previous chart shortcuts panel before opening new one
  const chartContextB = { id: 'pane-2', symbol: 'NVDA' };
  currentWidget = { context: chartContextB };
  modal.open();
  chartBtn.dispatchEvent({ type: 'click' });

  assert.equal(openShortcutsSpy.closersInvoked, 1);
  assert.equal(openShortcutsSpy.calls.length, 2);
  assert.equal(openShortcutsSpy.calls[1], chartContextB);

  // 5. Errors in stale closer or openShortcutsPanel are caught gracefully; destroy() closes active panel
  openShortcutsSpy.throwOnClose = true;
  openShortcutsSpy.throwOnOpen = true;
  modal.open();
  assert.doesNotThrow(() => chartBtn.dispatchEvent({ type: 'click' }));
  assert.equal(openShortcutsSpy.closersInvoked, 2);
  assert.equal(openShortcutsSpy.calls.length, 3);

  openShortcutsSpy.throwOnOpen = false;
  openShortcutsSpy.throwOnClose = false;
  modal.open();
  chartBtn.dispatchEvent({ type: 'click' });
  const beforeDestroyCalls = openShortcutsSpy.closersInvoked;
  modal.destroy();
  assert.equal(openShortcutsSpy.closersInvoked, beforeDestroyCalls + 1);
});

test('createLogView: level filtering (info/warn/error), scope and message text formatting, and copy output', t => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const logView = createLogView(container);
  t.after(() => logView.destroy());

  let copiedText = '';
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText(text) {
          copiedText = text;
          return Promise.resolve();
        },
      },
    },
  });
  t.after(() => {
    if (origNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
    } else {
      delete globalThis.navigator;
    }
  });

  const listEl = container.querySelector('.log-list');
  const selectEl = container.querySelector('select');
  const copyBtn = container.querySelectorAll('button').find(b => b.textContent === '복사');
  assert.ok(listEl);
  assert.ok(selectEl);
  assert.ok(copyBtn);

  logView.push({ level: 'info', scope: 'feed', message: 'upbit connected', at: 1700000001000 });
  logView.push({ level: 'warn', scope: 'ws', message: 'reconnect backoff', at: 1700000002000 });
  logView.push({ level: 'error', scope: 'engine', message: 'rpc timeout', at: 1700000003000 });
  logView.push({ level: 'unknown', message: 'fallback level and scope', at: 1700000004000 });

  // 'info' filter normalizes to 'all' and displays info/warn/error entries with scope & message text
  logView.setFilter('info');
  assert.equal(selectEl.value, 'all');
  assert.equal(logView.getEntries().length, 4);
  assert.equal(listEl.children.length, 4);
  assert.equal(listEl.children[0].querySelector('.log-level').textContent, '정보');
  assert.equal(listEl.children[0].querySelector('.log-scope').textContent, 'feed');
  assert.equal(listEl.children[0].querySelector('.log-message').textContent, 'upbit connected');
  assert.equal(listEl.children[3].querySelector('.log-level').textContent, '정보');
  assert.equal(listEl.children[3].querySelector('.log-scope').textContent, 'app');

  // 'warn' filter keeps warn + error, and new info pushes are buffered without appending to filtered DOM
  logView.setFilter('warn');
  assert.equal(selectEl.value, 'warn');
  assert.deepEqual(
    logView.getEntries().map(e => `${e.level}:${e.scope}:${e.message}`),
    ['warn:ws:reconnect backoff', 'error:engine:rpc timeout'],
  );
  assert.equal(listEl.children.length, 2);

  logView.push({ level: 'info', scope: 'ui', message: 'hidden under warn filter', at: 1700000005000 });
  assert.equal(listEl.children.length, 2);

  // 'error' filter keeps error only; copy exports only matching filtered entries with scope + text
  selectEl.value = 'error';
  selectEl.dispatchEvent({ type: 'change' });
  assert.deepEqual(
    logView.getEntries().map(e => `${e.level}:${e.scope}:${e.message}`),
    ['error:engine:rpc timeout'],
  );
  assert.equal(listEl.children.length, 1);
  assert.equal(listEl.children[0].querySelector('.log-level').textContent, '오류');

  copyBtn.dispatchEvent({ type: 'click' });
  assert.match(copiedText, /\[ERROR\] \[engine\] rpc timeout$/);
  assert.doesNotMatch(copiedText, /reconnect backoff/);
  assert.doesNotMatch(copiedText, /upbit connected/);

  // Switching back to 'all' reveals buffered info entries in order
  logView.setFilter('all');
  assert.equal(logView.getEntries().length, 5);
  assert.equal(listEl.children.length, 5);
  assert.equal(logView.getEntries()[4].message, 'hidden under warn filter');
});

test('createLogView: 500-entry ring buffer cap, clear(), and XSS-safe textContent rendering', t => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const logView = createLogView(container);
  t.after(() => logView.destroy());

  const listEl = container.querySelector('.log-list');
  const clearBtn = container.querySelectorAll('button').find(b => b.textContent === '지우기');
  assert.ok(listEl);
  assert.ok(clearBtn);

  // 1. 500-entry ring buffer cap via push() while filtered and unfiltered
  logView.setFilter('error');
  for (let i = 1; i <= 515; i++) {
    logView.push({
      level: i % 10 === 0 ? 'error' : 'info',
      scope: `scope-${i}`,
      message: `msg-${i}`,
      at: 1700000000000 + i * 1000,
    });
  }
  // Latest 500 entries are msg-16 .. msg-515; errors are multiples of 10 from 20..510 (50 entries)
  assert.equal(logView.getEntries().length, 50);
  assert.equal(logView.getEntries()[0].message, 'msg-20');
  assert.equal(logView.getEntries()[49].message, 'msg-510');
  assert.equal(listEl.children.length, 50);

  logView.setFilter('all');
  assert.equal(logView.getEntries().length, 500);
  assert.equal(logView.getEntries()[0].message, 'msg-16');
  assert.equal(logView.getEntries()[499].message, 'msg-515');
  assert.equal(listEl.children.length, 500);

  // 2. clear() empties entries and DOM even when filtered, and clear button works too
  logView.setFilter('warn');
  logView.clear();
  assert.equal(listEl.children.length, 0);
  assert.equal(logView.getEntries().length, 0);
  logView.setFilter('all');
  assert.equal(logView.getEntries().length, 0);
  assert.equal(listEl.children.length, 0);

  // 3. 500-entry cap via pushMany() + clear button
  const batch = Array.from({ length: 525 }, (_, idx) => ({
    level: 'warn',
    scope: 'bulk',
    message: `bulk-${idx + 1}`,
    at: 1700001000000 + idx * 1000,
  }));
  logView.pushMany(batch);
  assert.equal(logView.getEntries().length, 500);
  assert.equal(logView.getEntries()[0].message, 'bulk-26');
  assert.equal(logView.getEntries()[499].message, 'bulk-525');
  assert.equal(listEl.children.length, 500);

  clearBtn.dispatchEvent({ type: 'click' });
  assert.equal(logView.getEntries().length, 0);
  assert.equal(listEl.children.length, 0);

  // 4. XSS-safe textContent rendering for HTML-like strings
  const xssImg = '<img src=x onerror="globalThis.__xssTriggered=true">';
  const xssScript = '<script>alert("xss")</script><svg onload=alert(1)>';
  logView.push({ level: 'error', scope: xssImg, message: xssScript, at: 1700002000000 });

  assert.equal(listEl.children.length, 1);
  const row = listEl.children[0];
  const scopeEl = row.querySelector('.log-scope');
  const msgEl = row.querySelector('.log-message');

  assert.equal(row._innerHtmlWrites, 0);
  assert.equal(scopeEl._innerHtmlWrites, 0);
  assert.equal(msgEl._innerHtmlWrites, 0);
  assert.equal(scopeEl.children.length, 0);
  assert.equal(msgEl.children.length, 0);
  assert.equal(listEl.querySelector('img'), null);
  assert.equal(listEl.querySelector('script'), null);
  assert.equal(listEl.querySelector('svg'), null);
  assert.equal(scopeEl.textContent, xssImg);
  assert.equal(msgEl.textContent, xssScript);
  assert.equal(globalThis.__xssTriggered, undefined);
});
