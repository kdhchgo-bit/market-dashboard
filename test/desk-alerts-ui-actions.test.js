import test from 'node:test';
import assert from 'node:assert/strict';
import { deskClient } from '../src/desk-client.js';
import { mountAlerts } from '../src/desk-alerts.js';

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
      this.disabled = false;
      this.selected = false;
      this.checked = false;
      this.type = '';
      this.id = '';
      this._value = '';
      this._text = '';
      this._listeners = new Map();
    }

    get className() {
      return this.classList.toString();
    }

    set className(val) {
      this.classList._syncFromString(val);
    }

    get value() {
      if (this.tagName === 'SELECT') {
        const opts = this.children.filter(c => c.tagName === 'OPTION');
        const sel = opts.find(o => o.selected);
        return sel ? sel.value : (opts[0]?.value ?? '');
      }
      return this._value;
    }

    set value(val) {
      const str = String(val ?? '');
      if (this.tagName === 'SELECT') {
        const opts = this.children.filter(c => c.tagName === 'OPTION');
        for (const opt of opts) {
          opt.selected = opt.value === str;
        }
      }
      this._value = str;
    }

    get textContent() {
      if (this.nodeType === 3) return this._text;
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

    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.className = str;
      else if (name === 'id') this.id = str;
      else if (name === 'type') this.type = str;
      else if (name === 'value') this._value = str;
      else if (name === 'selected') this.selected = true;
      else if (name === 'disabled') this.disabled = true;
      else if (name === 'hidden') this.hidden = true;
      else if (name.startsWith('data-')) {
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

    remove() {
      this.parentNode?.removeChild(this);
    }

    append(...nodes) {
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        this.appendChild(node);
      }
    }

    after(...nodes) {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      const idx = siblings.indexOf(this);
      if (idx === -1) return;
      let insertAt = idx + 1;
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        if (!node) continue;
        if (node.parentNode) node.parentNode.removeChild(node);
        node.parentNode = this.parentNode;
        siblings.splice(insertAt++, 0, node);
      }
    }

    replaceChildren(...nodes) {
      for (const child of [...this.children]) {
        this.removeChild(child);
      }
      this._text = '';
      for (const item of nodes) {
        const node = typeof item === 'string' ? this.ownerDocument.createTextNode(item) : item;
        this.appendChild(node);
      }
    }

    add(option) {
      if (this.tagName === 'SELECT' && option) {
        this.appendChild(option);
      }
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }

    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }

    listenerCount(type) {
      return this._listeners.get(type)?.size ?? 0;
    }

    dispatchEvent(event) {
      const evt = {
        type: event.type,
        target: event.target ?? this,
        currentTarget: this,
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

      let node = evt.target;
      while (node) {
        evt.currentTarget = node;
        const propHandler = node[`on${evt.type}`];
        if (typeof propHandler === 'function') {
          propHandler(evt);
        }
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
    hidden: false,
    body: null,
    createElement(tag) {
      return new FakeNode(tag, doc, 1);
    },
    createTextNode(text) {
      const node = new FakeNode('#text', doc, 3);
      node._text = String(text ?? '');
      return node;
    },
    getElementById(id) {
      const visit = node => {
        for (const child of node.children) {
          if (child.nodeType === 1 && child.id === id) return child;
          const nested = visit(child);
          if (nested) return nested;
        }
        return null;
      };
      return visit(doc.body);
    },
  };
  doc.body = new FakeNode('body', doc, 1);

  function FakeOption(text = '', value = text, defaultSelected = false, selected = false) {
    const opt = doc.createElement('option');
    opt.textContent = text;
    opt.value = value;
    opt.selected = Boolean(defaultSelected || selected);
    return opt;
  }

  const storageMap = new Map();
  const fakeLocalStorage = {
    getItem: key => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, val) => { storageMap.set(key, String(val)); },
    removeItem: key => { storageMap.delete(key); },
    clear: () => { storageMap.clear(); },
  };

  return { doc, FakeOption, fakeLocalStorage };
}

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  const created = [];
  const cleared = [];

  return {
    active,
    created,
    cleared,
    setInterval(fn, delay) {
      const id = nextId++;
      const entry = { id, fn, delay };
      active.set(id, entry);
      created.push(entry);
      return id;
    },
    clearInterval(id) {
      cleared.push(id);
      active.delete(id);
    },
  };
}

function createMockWidget({ exchange = 'kr', symbol = '005930', interval = 'D' } = {}) {
  const chartHandlers = new Map();
  let openAlertsCount = 0;

  return {
    exchange: () => exchange,
    symbol: () => symbol,
    interval: () => interval,
    openAlerts: () => { openAlertsCount += 1; },
    getOpenAlertsCount: () => openAlertsCount,
    alerts: {
      list: () => [],
      setPaused: () => {},
      add: () => {},
      update: () => {},
      remove: () => {},
    },
    chart: {
      on(event, fn) {
        if (!chartHandlers.has(event)) chartHandlers.set(event, new Set());
        chartHandlers.get(event).add(fn);
        return () => { chartHandlers.get(event)?.delete(fn); };
      },
      off(event, fn) {
        chartHandlers.get(event)?.delete(fn);
      },
      emit(event, payload) {
        for (const fn of [...(chartHandlers.get(event) ?? [])]) {
          fn(payload);
        }
      },
      listenerCount(event) {
        return chartHandlers.get(event)?.size ?? 0;
      },
      indicators: () => [],
      seriesTransform: () => null,
      primaryPaneIndex: () => 0,
      timeToCoordinate: t => t,
    },
    series: {
      getData: () => [{ time: 1000, close: 60000 }, { time: 2000, close: 61000 }],
      priceScale: () => ({ options: { mode: 'normal' } }),
    },
  };
}

function setupHarness(t) {
  const { doc, FakeOption, fakeLocalStorage } = createFakeDom();
  const timers = createFakeTimers();

  const prevDocument = globalThis.document;
  const prevOption = globalThis.Option;
  const prevLocalStorage = globalThis.localStorage;
  const prevSetInterval = globalThis.setInterval;
  const prevClearInterval = globalThis.clearInterval;
  const prevGetAlerts = deskClient.getAlerts;
  const prevMutateAlerts = deskClient.mutateAlerts;

  globalThis.document = doc;
  globalThis.Option = FakeOption;
  globalThis.localStorage = fakeLocalStorage;
  globalThis.setInterval = (fn, delay) => timers.setInterval(fn, delay);
  globalThis.clearInterval = id => timers.clearInterval(id);

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Option = prevOption;
    globalThis.localStorage = prevLocalStorage;
    globalThis.setInterval = prevSetInterval;
    globalThis.clearInterval = prevClearInterval;
    deskClient.getAlerts = prevGetAlerts;
    deskClient.mutateAlerts = prevMutateAlerts;
  });

  return { doc, timers };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function makeRule({
  exchange = 'kr',
  symbol = '005930',
  interval = 'D',
  id,
  title,
  state = 'armed',
  managed,
  repeat = 'everyTime',
  source = { kind: 'price', price: 60000 },
  status = { checked: true, time: 1732492800 },
}) {
  const key = [exchange, symbol, interval, id].join('/');
  return {
    key,
    ...(managed ? { managed } : {}),
    alert: {
      id,
      title,
      state,
      repeat,
      scope: { exchange, symbol, interval },
      source,
    },
    status,
  };
}

test('enabled/desktop checkboxes and per-rule toggle/delete buttons send exact mutateAlerts payloads', async t => {
  const { doc } = setupHarness(t);

  const ruleA = makeRule({ id: 'r1', title: '60000 돌파', state: 'armed', source: { kind: 'price', price: 60000 } });
  const ruleB = makeRule({ id: 'r2', title: '55000 이탈', state: 'disabled', source: { kind: 'price', price: 55000 } });

  const snapshot = {
    enabled: true,
    desktop: false,
    rules: [ruleA, ruleB],
    history: [],
  };

  const mutated = [];
  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = async cmd => {
    mutated.push(structuredClone(cmd));
    if (cmd.action === 'settings') {
      if (Object.hasOwn(cmd, 'enabled')) snapshot.enabled = cmd.enabled;
      if (Object.hasOwn(cmd, 'desktop')) snapshot.desktop = cmd.desktop;
    } else if (cmd.action === 'toggle') {
      const target = snapshot.rules.find(r => r.key === cmd.key);
      if (target) target.alert.state = cmd.enabled ? 'armed' : 'disabled';
    } else if (cmd.action === 'remove') {
      snapshot.rules = snapshot.rules.filter(r => r.key !== cmd.key);
    }
    return { snapshot: structuredClone(snapshot) };
  };

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  doc.body.appendChild(panel);

  const alerts = mountAlerts(null, { container: panel });
  t.after(() => alerts.destroy());
  await flushMicrotasks();

  const enabledInput = panel.querySelector('[data-alerts-enabled]');
  const desktopInput = panel.querySelector('[data-alerts-desktop]');
  const rulesList = panel.querySelector('[data-alerts-list]');

  assert.equal(enabledInput.checked, true);
  assert.equal(desktopInput.checked, false);
  assert.equal(rulesList.children.length, 2);

  // Toggle global enabled checkbox off -> on
  enabledInput.checked = false;
  enabledInput.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.deepEqual(mutated[0], { action: 'settings', enabled: false });
  assert.match(rulesList.children[0].textContent, /전체 감시 꺼짐/);

  enabledInput.checked = true;
  enabledInput.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.deepEqual(mutated[1], { action: 'settings', enabled: true });

  // Toggle desktop notification checkbox on -> off
  desktopInput.checked = true;
  desktopInput.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.deepEqual(mutated[2], { action: 'settings', desktop: true });
  assert.equal(desktopInput.checked, true);

  desktopInput.checked = false;
  desktopInput.dispatchEvent({ type: 'change' });
  await flushMicrotasks();
  assert.deepEqual(mutated[3], { action: 'settings', desktop: false });
  assert.equal(desktopInput.checked, false);

  // Click per-rule '끄기' then '다시 켜기'
  const firstRowButtons = () => rulesList.children[0].querySelectorAll('button');
  assert.equal(firstRowButtons()[0].textContent, '끄기');
  firstRowButtons()[0].dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.deepEqual(mutated[4], { action: 'toggle', key: 'kr/005930/D/r1', enabled: false });
  assert.match(rulesList.children[0].textContent, /꺼짐/);
  assert.equal(firstRowButtons()[0].textContent, '다시 켜기');

  firstRowButtons()[0].dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.deepEqual(mutated[5], { action: 'toggle', key: 'kr/005930/D/r1', enabled: true });
  assert.match(rulesList.children[0].textContent, /감시 중/);
  assert.equal(firstRowButtons()[0].textContent, '끄기');

  // Click per-rule '삭제' on second rule
  const secondRowDelete = rulesList.children[1].querySelectorAll('button')[1];
  assert.equal(secondRowDelete.textContent, '삭제');
  secondRowDelete.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.deepEqual(mutated[6], { action: 'remove', key: 'kr/005930/D/r2' });
  assert.equal(rulesList.children.length, 1);
});

test('compoundEditor submits exact combine payload and disables submit while request is in flight', async t => {
  const { doc } = setupHarness(t);

  const rule1 = makeRule({ id: 'p1', title: '60000 돌파', source: { kind: 'price', price: 60000 } });
  const rule2 = makeRule({ id: 'p2', title: 'RSI 과매수', source: { kind: 'indicator', instanceId: 'ind-1', plotKey: 'rsi' } });
  const otherScopeRule = makeRule({
    exchange: 'us',
    symbol: 'AAPL',
    interval: '60',
    id: 'p3',
    title: 'AAPL 돌파',
    source: { kind: 'price', price: 220 },
  });

  const snapshot = {
    enabled: true,
    desktop: true,
    rules: [rule1, rule2, otherScopeRule],
    history: [],
  };

  const mutated = [];
  let pendingResolve = null;
  let pendingReject = null;

  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = cmd => {
    mutated.push(structuredClone(cmd));
    return new Promise((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
    });
  };

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  doc.body.appendChild(panel);

  const alerts = mountAlerts(null, { container: panel });
  t.after(() => alerts.destroy());
  await flushMicrotasks();

  const section = panel.querySelector('.compound-alert');
  assert.ok(section);
  assert.equal(section.querySelector('summary').textContent, '두 조건 AND 알림');

  const [firstSelect, secondSelect, repeatSelect] = section.querySelectorAll('select');
  const submitBtn = section.querySelector('button');
  const rulesList = panel.querySelector('[data-alerts-list]');
  const statusOut = panel.querySelector('[data-alerts-status]');

  // First select lists all 3 non-compound rules; second lists only compatible scope partner
  assert.equal(firstSelect.children.length, 3);
  assert.equal(firstSelect.value, rule1.key);
  assert.deepEqual(secondSelect.children.map(o => o.value), [rule2.key]);
  assert.equal(submitBtn.disabled, false);

  // Selecting incompatible scope disables partner select & submit
  firstSelect.value = otherScopeRule.key;
  firstSelect.dispatchEvent({ type: 'change' });
  assert.equal(secondSelect.disabled, true);
  assert.equal(submitBtn.disabled, true);

  // Switch back to compatible rule and pick repeat = 'once'
  firstSelect.value = rule1.key;
  firstSelect.dispatchEvent({ type: 'change' });
  assert.equal(secondSelect.disabled, false);
  assert.equal(secondSelect.value, rule2.key);
  assert.equal(submitBtn.disabled, false);

  repeatSelect.value = 'once';

  // Trigger submit and verify button is disabled immediately and while in-flight
  submitBtn.dispatchEvent({ type: 'click' });
  assert.equal(submitBtn.disabled, true);
  await flushMicrotasks();
  assert.equal(submitBtn.disabled, true);
  assert.deepEqual(mutated, [
    {
      action: 'combine',
      keys: [rule1.key, rule2.key],
      repeat: 'once',
    },
  ]);

  // Resolve in-flight combine request -> submit re-enables and compound rule renders
  snapshot.rules.push(
    makeRule({
      id: 'combo1',
      title: '60000 돌파 + RSI 과매수',
      managed: 'compound',
      repeat: 'once',
      source: { kind: 'compound' },
      status: { checked: false },
    }),
  );
  pendingResolve({ snapshot: structuredClone(snapshot) });
  await flushMicrotasks();

  assert.equal(submitBtn.disabled, false);
  assert.equal(rulesList.children.length, 4);
  assert.match(rulesList.children[3].textContent, /AND · 봉 마감 · 처음 한 번/);
  assert.equal(statusOut.textContent, '이 PC에 저장했습니다.');

  // Verify failed in-flight request also restores submit disabled state via finally
  submitBtn.dispatchEvent({ type: 'click' });
  assert.equal(submitBtn.disabled, true);
  await flushMicrotasks();
  assert.equal(submitBtn.disabled, true);
  pendingReject(new Error('조합 실패'));
  await flushMicrotasks();
  assert.equal(submitBtn.disabled, false);
  assert.match(statusOut.textContent, /조합 실패/);
});

test('onNotify triggers only for newly seen history entries after initial seed', async t => {
  const { doc } = setupHarness(t);

  const seed1 = { at: 1732490000000, symbol: '005930', interval: 'D', title: '초기 알림 1', value: 58000, message: 'seed1' };
  const seed2 = { at: 1732490060000, symbol: '000660', interval: '60', title: '초기 알림 2', value: 190000 };

  const snapshot = {
    enabled: true,
    desktop: true,
    rules: [],
    history: [seed1, seed2],
  };

  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = async () => ({ snapshot: structuredClone(snapshot) });

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  doc.body.appendChild(panel);

  const notifications = [];
  const alerts = mountAlerts(null, {
    container: panel,
    onNotify: (message, level) => notifications.push({ message, level }),
  });
  t.after(() => alerts.destroy());

  // Initial seed must not notify
  await flushMicrotasks();
  assert.equal(notifications.length, 0);

  // Subsequent refresh with identical entries must not notify
  await alerts.refresh();
  assert.equal(notifications.length, 0);

  // Add new entries (one with value, one with null value) alongside old ones
  const fresh1 = { at: 1732490120000, symbol: '005930', interval: 'D', title: '돌파 알림', value: 61500 };
  const fresh2 = { at: 1732490180000, symbol: '000660', interval: '60', title: '거래량 급증', value: null };
  snapshot.history = [seed1, seed2, fresh1, fresh2];

  await alerts.refresh();
  assert.deepEqual(notifications, [
    { message: '005930 · 돌파 알림 (61500)', level: 'info' },
    { message: '000660 · 거래량 급증', level: 'info' },
  ]);

  // Repeating refresh with same history deduplicates previously notified entries
  await alerts.refresh();
  assert.equal(notifications.length, 2);

  // One more newly seen entry triggers a single new notification
  const fresh3 = { at: 1732490240000, symbol: '035420', interval: '15', title: '골든크로스', value: 215000 };
  snapshot.history.push(fresh3);
  await alerts.refresh();
  assert.equal(notifications.length, 3);
  assert.deepEqual(notifications[2], { message: '035420 · 골든크로스 (215000)', level: 'info' });
});

test('destroy() clears 5000ms interval, detaches widget listeners, removes control listeners, and destroys compoundEditor', async t => {
  const { doc, timers } = setupHarness(t);

  const rule1 = makeRule({ id: 'r1', title: '조건 A', source: { kind: 'price', price: 60000 } });
  const rule2 = makeRule({ id: 'r2', title: '조건 B', source: { kind: 'price', price: 62000 } });
  const snapshot = {
    enabled: true,
    desktop: true,
    rules: [rule1, rule2],
    history: [],
  };

  let getCount = 0;
  let mutateCount = 0;
  deskClient.getAlerts = async () => {
    getCount += 1;
    return structuredClone(snapshot);
  };
  deskClient.mutateAlerts = async () => {
    mutateCount += 1;
    return { snapshot: structuredClone(snapshot) };
  };

  // Pre-populate controls so ownsDom === false and controls stay inspectable after destroy()
  const toggleBtn = doc.createElement('button');
  toggleBtn.id = 'alerts-toggle';
  doc.body.appendChild(toggleBtn);

  const panel = doc.createElement('div');
  panel.id = 'desk-alerts';
  panel.hidden = false;

  const enabledInput = doc.createElement('input');
  enabledInput.type = 'checkbox';
  enabledInput.dataset.alertsEnabled = '';

  const desktopInput = doc.createElement('input');
  desktopInput.type = 'checkbox';
  desktopInput.dataset.alertsDesktop = '';

  const createBtn = doc.createElement('button');
  createBtn.dataset.alertsCreate = '';

  const closeBtn = doc.createElement('button');
  closeBtn.dataset.alertsClose = '';

  const statusOut = doc.createElement('output');
  statusOut.dataset.alertsStatus = '';

  const listEl = doc.createElement('ul');
  listEl.dataset.alertsList = '';

  const historyEl = doc.createElement('ol');
  historyEl.dataset.alertsHistory = '';

  panel.append(enabledInput, desktopInput, createBtn, closeBtn, statusOut, listEl, historyEl);
  doc.body.appendChild(panel);

  const widget = createMockWidget();
  const alerts = mountAlerts(() => widget, { container: panel });
  await flushMicrotasks();

  const compoundSection = panel.querySelector('.compound-alert');
  const firstSelect = compoundSection.querySelectorAll('select')[0];
  const compoundSubmit = compoundSection.querySelector('button');

  // Verify active timers, widget listeners, control listeners, and compoundEditor wiring before destroy()
  assert.equal(timers.created.length, 1);
  assert.equal(timers.created[0].delay, 5000);
  assert.equal(timers.active.size, 1);

  const getsBeforeInterval = getCount;
  timers.created[0].fn();
  await flushMicrotasks();
  assert.equal(getCount, getsBeforeInterval + 1);

  assert.equal(widget.chart.listenerCount('alert:created'), 1);
  assert.equal(widget.chart.listenerCount('alert:updated'), 1);
  assert.equal(widget.chart.listenerCount('alert:removed'), 1);

  assert.equal(enabledInput.listenerCount('change'), 1);
  assert.equal(desktopInput.listenerCount('change'), 1);
  assert.equal(toggleBtn.listenerCount('click'), 1);
  assert.equal(closeBtn.listenerCount('click'), 1);
  assert.equal(createBtn.listenerCount('click'), 1);

  assert.equal(typeof firstSelect.onchange, 'function');
  assert.equal(typeof compoundSubmit.onclick, 'function');
  assert.equal(compoundSection.parentNode, panel);

  // Destroy instance
  alerts.destroy();

  // 1. 5000ms interval cleared and polling callback becomes a no-op
  assert.deepEqual(timers.cleared, [timers.created[0].id]);
  assert.equal(timers.active.size, 0);
  const getsAtDestroy = getCount;
  timers.created[0].fn();
  await flushMicrotasks();
  assert.equal(getCount, getsAtDestroy);

  // 2. Widget chart listeners detached and chart events no longer trigger mutateAlerts
  assert.equal(widget.chart.listenerCount('alert:created'), 0);
  assert.equal(widget.chart.listenerCount('alert:updated'), 0);
  assert.equal(widget.chart.listenerCount('alert:removed'), 0);
  widget.chart.emit('alert:created', { alert: rule1.alert });
  widget.chart.emit('alert:removed', { alert: rule1.alert, reason: 'removed' });
  await flushMicrotasks();
  assert.equal(mutateCount, 0);

  // 3. Checkbox and button listeners removed and post-destroy events do nothing
  assert.equal(enabledInput.listenerCount('change'), 0);
  assert.equal(desktopInput.listenerCount('change'), 0);
  assert.equal(toggleBtn.listenerCount('click'), 0);
  assert.equal(closeBtn.listenerCount('click'), 0);
  assert.equal(createBtn.listenerCount('click'), 0);

  enabledInput.checked = false;
  enabledInput.dispatchEvent({ type: 'change' });
  desktopInput.checked = false;
  desktopInput.dispatchEvent({ type: 'change' });
  toggleBtn.dispatchEvent({ type: 'click' });
  closeBtn.dispatchEvent({ type: 'click' });
  createBtn.dispatchEvent({ type: 'click' });
  await flushMicrotasks();

  assert.equal(mutateCount, 0);
  assert.equal(getCount, getsAtDestroy);
  assert.equal(widget.getOpenAlertsCount(), 0);
  assert.equal(panel.hidden, false);

  // 4. compoundEditor destroyed (handlers nulled, DOM section removed)
  assert.equal(firstSelect.onchange, null);
  assert.equal(compoundSubmit.onclick, null);
  assert.equal(compoundSection.parentNode, null);
  assert.equal(panel.querySelector('.compound-alert'), null);
  compoundSubmit.dispatchEvent({ type: 'click' });
  await flushMicrotasks();
  assert.equal(mutateCount, 0);

  // Also verify ownsDom === true cleans generated panel children on destroy()
  const ownedPanel = doc.createElement('div');
  ownedPanel.id = 'owned-alerts';
  doc.body.appendChild(ownedPanel);
  const ownedAlerts = mountAlerts(null, { container: ownedPanel });
  await flushMicrotasks();
  assert.ok(ownedPanel.children.length > 0);
  assert.ok(ownedPanel.querySelector('.compound-alert'));
  ownedAlerts.destroy();
  assert.equal(ownedPanel.children.length, 0);
});
