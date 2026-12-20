import test from 'node:test';
import assert from 'node:assert/strict';
import { createPanelManager } from '../src/panel-manager.js';
import {
  createLogView,
  createStatusBar,
  formatQualityBadge,
  renderQualityBadge,
} from '../src/status-ui.js';
import { mountWatchlist } from '../src/watchlist.js';

function createFakeStyle() {
  const props = new Map();
  const style = {
    setProperty(name, value) {
      props.set(name, String(value));
    },
    getPropertyValue(name) {
      return props.get(name) ?? '';
    },
  };
  return style;
}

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
    constructor(owner) {
      this._owner = owner;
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
      this.style = createFakeStyle();
      this.classList = new FakeClassList(this);
      this.hidden = false;
      this.tabIndex = 0;
      this.disabled = false;
      this.isContentEditable = false;
      this.type = '';
      this.value = '';
      this.checked = false;
      this.title = '';
      this.id = '';
      this.scrollHeight = 120;
      this.scrollTop = 0;
      this._text = '';
      this._listeners = new Map();
      this._innerHtmlWrites = 0;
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
      return '';
    }

    set innerHTML(_val) {
      this._innerHtmlWrites += 1;
    }

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'title') this.title = str;
      if (name === 'id') this.id = str;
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
      if (name === 'title') this.title = '';
    }

    appendChild(node) {
      if (!node) return node;
      if (node.nodeType === 11) {
        const moved = [...node.children];
        node.children.length = 0;
        for (const child of moved) {
          this.appendChild(child);
        }
        return node;
      }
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

    replaceChildren(...nodes) {
      for (const child of [...this.children]) {
        this.removeChild(child);
      }
      this._text = '';
      for (const node of nodes) {
        this.appendChild(node);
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

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
        key: event.key,
        shiftKey: Boolean(event.shiftKey),
        button: event.button,
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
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
      return !evt.defaultPrevented;
    }

    matches(selector) {
      return matchesSelector(this, selector);
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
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
    createDocumentFragment() {
      return new FakeNode('#fragment', doc, 11);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };
  doc.documentElement = doc.createElement('html');
  doc.body = doc.createElement('body');

  return doc;
}

function buildPanelFixtures(doc) {
  const rightDock = doc.createElement('aside');
  const rightTabWatch = doc.createElement('button');
  rightTabWatch.setAttribute('role', 'tab');
  rightTabWatch.dataset.tab = 'watchlist';
  const rightTabScreener = doc.createElement('button');
  rightTabScreener.setAttribute('role', 'tab');
  rightTabScreener.dataset.tab = 'screener';
  const rightPanelWatch = doc.createElement('div');
  rightPanelWatch.setAttribute('role', 'tabpanel');
  rightPanelWatch.dataset.panel = 'watchlist';
  const rightPanelScreener = doc.createElement('div');
  rightPanelScreener.setAttribute('role', 'tabpanel');
  rightPanelScreener.dataset.panel = 'screener';
  const rightInput = doc.createElement('input');
  const rightTextarea = doc.createElement('textarea');
  const rightButton = doc.createElement('button');
  rightDock.append(
    rightTabWatch,
    rightTabScreener,
    rightPanelWatch,
    rightPanelScreener,
    rightInput,
    rightTextarea,
    rightButton,
  );

  const bottomDock = doc.createElement('section');
  const bottomTabDepth = doc.createElement('button');
  bottomTabDepth.setAttribute('role', 'tab');
  bottomTabDepth.dataset.tab = 'depth';
  const bottomTabLogs = doc.createElement('button');
  bottomTabLogs.setAttribute('role', 'tab');
  bottomTabLogs.dataset.tab = 'logs';
  const bottomPanelDepth = doc.createElement('div');
  bottomPanelDepth.setAttribute('role', 'tabpanel');
  bottomPanelDepth.dataset.panel = 'depth';
  const bottomPanelLogs = doc.createElement('div');
  bottomPanelLogs.setAttribute('role', 'tabpanel');
  bottomPanelLogs.dataset.panel = 'logs';
  bottomDock.append(bottomTabDepth, bottomTabLogs, bottomPanelDepth, bottomPanelLogs);

  const rightResizer = doc.createElement('div');
  const bottomResizer = doc.createElement('div');
  const rightToggle = doc.createElement('button');
  const bottomToggle = doc.createElement('button');

  return {
    rightDock,
    bottomDock,
    rightResizer,
    bottomResizer,
    rightToggle,
    bottomToggle,
    rightTabWatch,
    rightTabScreener,
    rightPanelWatch,
    rightPanelScreener,
    rightInput,
    rightTextarea,
    rightButton,
    bottomTabLogs,
    bottomPanelLogs,
  };
}

test('createPanelManager validates initial state, clamping, tab callbacks, applyState/getState, and Escape handling', t => {
  const prevDocument = globalThis.document;
  const doc = createFakeDom();
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  const fx = buildPanelFixtures(doc);
  const tabEvents = [];
  const stateChanges = [];

  const pm = createPanelManager({
    rightDock: fx.rightDock,
    bottomDock: fx.bottomDock,
    rightResizer: fx.rightResizer,
    bottomResizer: fx.bottomResizer,
    rightToggle: fx.rightToggle,
    bottomToggle: fx.bottomToggle,
    onTabActive: evt => tabEvents.push(evt),
    onStateChange: next => stateChanges.push(next),
  });
  t.after(() => pm.destroy());

  assert.deepEqual(pm.getState(), {
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 340,
    bottomOpen: false,
    bottomTab: 'depth',
    bottomHeight: 220,
  });
  assert.deepEqual(tabEvents, [{ dock: 'right', tab: 'watchlist', active: true }]);
  assert.equal(doc.documentElement.style.getPropertyValue('--right-width'), '340px');
  assert.equal(doc.documentElement.style.getPropertyValue('--bottom-height'), '220px');

  // Width (240~560) and height (140~460) clamping via applyState
  const minClamped = pm.applyState({ rightWidth: 100, bottomHeight: 50 });
  assert.equal(minClamped.rightWidth, 240);
  assert.equal(minClamped.bottomHeight, 140);
  assert.deepEqual(pm.getState(), minClamped);

  const maxClamped = pm.applyState({ rightWidth: 999, bottomHeight: 900 });
  assert.equal(maxClamped.rightWidth, 560);
  assert.equal(maxClamped.bottomHeight, 460);
  assert.deepEqual(pm.getState(), maxClamped);

  // applyState -> getState round-trip with valid values
  const customState = pm.applyState({
    rightOpen: true,
    rightTab: 'watchlist',
    rightWidth: 420,
    bottomOpen: true,
    bottomTab: 'depth',
    bottomHeight: 300,
  });
  assert.deepEqual(pm.getState(), customState);
  assert.equal(customState.rightWidth, 420);
  assert.equal(customState.bottomHeight, 300);

  // openRightTab / openBottomTab trigger onTabActive transition callbacks
  tabEvents.length = 0;
  pm.openRightTab('screener');
  assert.deepEqual(tabEvents, [
    { dock: 'right', tab: 'watchlist', active: false },
    { dock: 'right', tab: 'screener', active: true },
  ]);
  assert.equal(fx.rightTabScreener.getAttribute('aria-selected'), 'true');
  assert.equal(fx.rightTabWatch.getAttribute('aria-selected'), 'false');
  assert.equal(fx.rightPanelScreener.hidden, false);
  assert.equal(fx.rightPanelWatch.hidden, true);

  tabEvents.length = 0;
  pm.openBottomTab('logs');
  assert.deepEqual(tabEvents, [
    { dock: 'bottom', tab: 'depth', active: false },
    { dock: 'bottom', tab: 'logs', active: true },
  ]);
  assert.equal(fx.bottomPanelLogs.hidden, false);

  // Escape inside INPUT or TEXTAREA must NOT close the dock
  fx.rightInput.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pm.getState().rightOpen, true);

  fx.rightTextarea.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pm.getState().rightOpen, true);

  // Escape on a non-input element inside the dock closes it and focuses toggle
  fx.rightButton.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(pm.getState().rightOpen, false);
  assert.equal(doc.activeElement, fx.rightToggle);
  assert.ok(stateChanges.length > 0);
});

test('formatQualityBadge and renderQualityBadge map badges and render safely using textContent only', () => {
  const doc = createFakeDom();

  assert.deepEqual(formatQualityBadge({ mode: 'realtime' }, 'kr').items, [
    { label: '실시간', tone: 'realtime' },
  ]);
  assert.deepEqual(formatQualityBadge({ mode: 'delayed' }, 'kr').items, [
    { label: '지연', tone: 'delayed' },
  ]);
  assert.deepEqual(formatQualityBadge({ mode: 'sample' }, 'us').items, [
    { label: '표본', tone: 'sample' },
  ]);
  assert.deepEqual(formatQualityBadge({ mode: 'unavailable' }, 'us').items, [
    { label: '호가 없음', tone: 'unavailable' },
  ]);
  assert.deepEqual(
    formatQualityBadge({ mode: 'delayed', stale: true, note: '최근 체결 없음' }, 'kr').items,
    [{ label: '없음', tone: 'unavailable' }],
  );
  assert.deepEqual(
    formatQualityBadge({ mode: 'realtime', sideInferred: true }, 'spot').items,
    [
      { label: '실시간', tone: 'realtime' },
      { label: '방향 추정', tone: 'delayed' },
    ],
  );

  // XSS string in note / market stays plain text without HTML escaping or innerHTML
  const xssPayload = '<script>alert("xss")</script>';
  const host = doc.createElement('div');
  const formatted = renderQualityBadge(
    host,
    { mode: 'delayed', sideInferred: true, note: xssPayload },
    xssPayload,
  );

  assert.equal(host._innerHtmlWrites, 0);
  assert.equal(host.children.length, 2);
  assert.equal(host.children[0].textContent, '지연');
  assert.equal(host.children[1].textContent, '방향 추정');
  assert.equal(host.querySelector('script'), null);
  assert.ok(formatted.title.includes(xssPayload));
  assert.equal(host.title, formatted.title);
  assert.equal(host.children[0].title, formatted.title);

  // Direct textContent rendering check when label is inspected on spans (no &lt; escaping)
  assert.ok(!formatted.title.includes('&lt;script&gt;'));
});

test('createLogView enforces 500-entry ring buffer, level filters, and safe textContent rendering for XSS payloads', t => {
  const doc = createFakeDom();
  const container = doc.createElement('div');
  const logView = createLogView(container);
  t.after(() => logView.destroy());

  // Push 505 entries -> ring buffer caps at 500 (drops oldest 5)
  for (let i = 1; i <= 505; i++) {
    logView.push({
      level: i % 10 === 0 ? 'error' : i % 5 === 0 ? 'warn' : 'info',
      scope: 'engine',
      message: `msg-${i}`,
      at: 1700000000000 + i * 1000,
    });
  }

  const allEntries = logView.getEntries();
  assert.equal(allEntries.length, 500);
  assert.equal(allEntries[0].message, 'msg-6');
  assert.equal(allEntries[499].message, 'msg-505');

  const listEl = container.querySelector('ul.log-list');
  assert.equal(listEl.children.length, 500);

  // Level filter: all / warn / error
  logView.setFilter('warn');
  const warnEntries = logView.getEntries();
  assert.ok(warnEntries.every(e => e.level === 'warn' || e.level === 'error'));
  assert.equal(warnEntries.length, 100);
  assert.equal(listEl.children.length, 100);

  logView.setFilter('error');
  const errorEntries = logView.getEntries();
  assert.ok(errorEntries.every(e => e.level === 'error'));
  assert.equal(errorEntries.length, 50);
  assert.equal(listEl.children.length, 50);

  // Also test select element change event back to 'all'
  const selectEl = container.querySelector('select');
  selectEl.value = 'all';
  selectEl.dispatchEvent({ type: 'change' });
  assert.equal(logView.getEntries().length, 500);

  // XSS payload safety: raw string stored via textContent, never innerHTML or <script> element
  const xss = '<script>window.__pwned = true;</script>';
  logView.push({ level: 'error', scope: xss, message: xss, at: 1700000600000 });
  const lastRow = listEl.children[listEl.children.length - 1];
  assert.equal(lastRow._innerHtmlWrites, 0);
  assert.equal(listEl.querySelector('script'), null);
  assert.equal(lastRow.querySelector('.log-scope').textContent, xss);
  assert.equal(lastRow.querySelector('.log-message').textContent, xss);
});

test('createStatusBar updates engine state, venue summary, and clears clock timer on destroy', () => {
  const doc = createFakeDom();
  const engineEl = doc.createElement('span');
  const venuesEl = doc.createElement('span');
  const clockEl = doc.createElement('span');

  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const createdTimers = [];
  const clearedTimers = [];

  globalThis.setInterval = (fn, ms) => {
    const handle = { id: createdTimers.length + 1, fn, ms };
    createdTimers.push(handle);
    return handle;
  };
  globalThis.clearInterval = handle => {
    clearedTimers.push(handle);
  };

  let bar;
  try {
    bar = createStatusBar({ engineEl, venuesEl, clockEl });

    // Clock initialized and interval registered
    assert.match(clockEl.textContent, /^\d{2}:\d{2}:\d{2} KST$/);
    assert.equal(createdTimers.length, 1);
    assert.equal(createdTimers[0].ms, 1000);

    // Engine states
    bar.setEngineState('ready');
    assert.equal(engineEl.textContent, '● 엔진 정상');
    assert.equal(engineEl.classList.contains('dot-ok'), true);
    assert.equal(engineEl.dataset.state, 'ready');

    bar.setEngineState('restarting');
    assert.equal(engineEl.textContent, '◐ 엔진 재시작 중');
    assert.equal(engineEl.classList.contains('dot-warn'), true);

    bar.setEngineState('crashed');
    assert.equal(engineEl.textContent, '○ 엔진 오류');
    assert.equal(engineEl.classList.contains('dot-off'), true);

    // Venue summary: KR delayed + US depth unavailable
    bar.setVenueSummary({
      market: 'kr',
      access: { kr: false, usDepth: false },
      depthQuality: { mode: 'unavailable' },
      quoteSource: 'binance',
    });
    assert.equal(venuesEl.children.length, 3);
    assert.equal(venuesEl.children[0].textContent, '● Binance');
    assert.equal(venuesEl.children[1].textContent, '◐ 국장 지연 · 표본');
    assert.equal(venuesEl.children[1].classList.contains('is-active'), true);
    assert.equal(venuesEl.children[2].textContent, '○ 미장 호가 없음');
    assert.equal(venuesEl.children[2].classList.contains('dot-off'), true);

    // Venue summary: KR realtime + US depth active + Upbit
    bar.setVenueSummary({
      market: 'us',
      access: { kr: true, usDepth: true },
      depthQuality: { mode: 'realtime' },
      quoteSource: 'upbit',
    });
    assert.equal(venuesEl.children[0].textContent, '● Upbit');
    assert.equal(venuesEl.children[1].textContent, '● 국장 실시간');
    assert.equal(venuesEl.children[2].textContent, '● 미장 호가');
    assert.equal(venuesEl.children[2].classList.contains('is-active'), true);

    // destroy() clears interval and prevents further updates
    bar.destroy();
    assert.deepEqual(clearedTimers, [createdTimers[0]]);

    bar.setEngineState('ready');
    assert.equal(engineEl.textContent, '○ 엔진 오류');
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  }
});

test('mountWatchlist renders saved items safely, selects/removes entries, and cleans up on destroy', t => {
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const prevLocalStorage = globalThis.localStorage;

  const doc = createFakeDom();
  const winListeners = new Map();
  const dispatchedEvents = [];
  const storageMap = new Map();

  globalThis.document = doc;
  globalThis.window = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      dispatchedEvents.push(evt.type);
    },
  };
  globalThis.localStorage = {
    getItem(key) {
      return storageMap.has(key) ? storageMap.get(key) : null;
    },
    setItem(key, val) {
      storageMap.set(key, String(val));
    },
  };

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocalStorage;
  });

  const xssName = '<script>alert(1)</script>';
  globalThis.localStorage.setItem(
    'market-desk.screener.watchlist.v1',
    JSON.stringify([
      { exchange: 'kr', symbol: '005930', name: xssName },
      { exchange: 'us', symbol: 'AAPL', name: 'Apple' },
    ]),
  );

  const container = doc.createElement('div');
  const selected = [];
  const wl = mountWatchlist(container, {
    selectSymbol: (exchange, symbol) => selected.push({ exchange, symbol }),
  });

  assert.equal(container.querySelector('.watchlist-count').textContent, '2개');
  const rows = container.querySelectorAll('li[data-key]');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].querySelector('.watchlist-name').textContent, xssName);
  assert.equal(container.querySelector('script'), null);

  rows[1].querySelector('.watchlist-select').dispatchEvent({ type: 'click' });
  assert.deepEqual(selected, [{ exchange: 'us', symbol: 'AAPL' }]);

  rows[0].querySelector('.watchlist-remove').dispatchEvent({ type: 'click' });
  assert.equal(container.querySelector('.watchlist-count').textContent, '1개');
  assert.ok(dispatchedEvents.includes('desk:watchlist-changed'));

  wl.destroy();
  assert.equal(container.children.length, 0);
  assert.equal(winListeners.get('desk:watchlist-changed')?.size ?? 0, 0);
  assert.equal(winListeners.get('storage')?.size ?? 0, 0);
});
