import test from 'node:test';
import assert from 'node:assert/strict';
import { mountStrategyTester } from '../src/strategy-test.js';
import { deskClient } from '../src/desk-client.js';

function createFakeElement(tagName, ownerDocument, id = '') {
  const listeners = new Map();
  const attributes = new Map();
  let _id = id;
  let _className = '';

  const el = {
    tagName: tagName.toUpperCase(),
    parentNode: null,
    children: [],
    textContent: '',
    hidden: false,
    disabled: false,
    value: '',
    onclick: null,
    get id() {
      return _id;
    },
    set id(next) {
      if (_id && ownerDocument._byId.get(_id) === el) {
        ownerDocument._byId.delete(_id);
      }
      _id = String(next);
      if (_id) ownerDocument._byId.set(_id, el);
    },
    get className() {
      return _className;
    },
    set className(next) {
      _className = String(next);
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name) ?? null;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentNode) node.remove();
        node.parentNode = el;
        el.children.push(node);
      }
    },
    replaceChildren(...nodes) {
      for (const child of el.children) {
        child.parentNode = null;
      }
      el.children = [];
      el.append(...nodes);
    },
    after(...nodes) {
      const parent = el.parentNode;
      if (!parent) return;
      const idx = parent.children.indexOf(el);
      if (idx === -1) return;
      let insertAt = idx + 1;
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentNode) node.remove();
        node.parentNode = parent;
        parent.children.splice(insertAt, 0, node);
        insertAt++;
      }
    },
    remove() {
      if (!el.parentNode) return;
      const siblings = el.parentNode.children;
      const idx = siblings.indexOf(el);
      if (idx !== -1) siblings.splice(idx, 1);
      el.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ type, target: el });
      }
    },
    click() {
      if (el.disabled) return;
      if (typeof el.onclick === 'function') {
        el.onclick({ type: 'click', target: el });
      }
    },
  };

  if (_id) ownerDocument._byId.set(_id, el);
  return el;
}

function createFakeDom({ languageValue = 'strategy', codeValue = 'strategy("t")' } = {}) {
  const doc = {
    _byId: new Map(),
    createElement(tag) {
      return createFakeElement(tag, doc);
    },
    getElementById(id) {
      return doc._byId.get(id) ?? null;
    },
  };

  const root = createFakeElement('div', doc, 'root');
  const language = createFakeElement('select', doc, 'language');
  language.value = languageValue;
  const code = createFakeElement('textarea', doc, 'code');
  code.value = codeValue;
  const run = createFakeElement('button', doc, 'run');
  const clear = createFakeElement('button', doc, 'clear');
  const studyVisible = createFakeElement('input', doc, 'study-visible');
  const scriptStatus = createFakeElement('span', doc, 'script-status');
  const editor = createFakeElement('div', doc, 'editor');
  const resultsContainer = createFakeElement('div', doc, 'dock-results');

  root.append(language, code, run, clear, studyVisible, scriptStatus, editor, resultsContainer);
  return { doc, language, code, resultsContainer };
}

function createMockWidget({ symbol = '005930', exchange = 'kr', interval = 'D' } = {}) {
  const handlers = new Map();
  const state = {
    status: 'ready',
    bars: [{ time: 1700000000, open: 100, high: 110, low: 90, close: 105, volume: 10 }],
    request: { symbol, exchange, interval },
  };
  return {
    symbol: () => symbol,
    exchange: () => exchange,
    interval: () => interval,
    dataController: { getState: () => state },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(fn);
      return () => handlers.get(event)?.delete(fn);
    },
    emit(event) {
      for (const fn of [...(handlers.get(event) ?? [])]) fn();
    },
    listenerCount(event) {
      return handlers.get(event)?.size ?? 0;
    },
  };
}

function installTestEnv(t, dom) {
  const prevDocument = globalThis.document;
  const prevWorker = globalThis.Worker;
  const workers = [];

  globalThis.document = dom.doc;
  globalThis.Worker = class MockWorker {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
      workers.push(this);
    }
    postMessage() {}
    terminate() {
      this.terminated = true;
    }
  };

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Worker = prevWorker;
  });

  return { workers };
}

function panelText(resultsContainer) {
  const panel = resultsContainer.children[0];
  return panel ? panel.children.map(c => c.textContent).join(' | ') : '';
}

test('onmessage handles null/malformed worker messages without throwing', async t => {
  const dom = createFakeDom();
  const { workers } = installTestEnv(t, dom);
  const widget = createMockWidget();
  let onResultCount = 0;

  const tester = mountStrategyTester(() => widget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => { onResultCount++; },
  });
  t.after(() => tester.destroy());

  await tester.run();
  assert.equal(workers.length, 1);
  const runBtn = dom.doc.getElementById('strategy-run');
  assert.equal(runBtn.disabled, true);

  assert.doesNotThrow(() => {
    workers[0].onmessage({ data: null });
  });

  assert.equal(workers[0].terminated, true);
  assert.equal(runBtn.disabled, false);
  assert.equal(onResultCount, 2);
  assert.match(panelText(dom.resultsContainer), /전략 실행 결과를 표시할 수 없습니다/);
});

test('onmessage catches RangeError from invalid timestamps in showResult', async t => {
  const dom = createFakeDom();
  const { workers } = installTestEnv(t, dom);
  const widget = createMockWidget();
  let onResultCount = 0;

  const tester = mountStrategyTester(() => widget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => { onResultCount++; },
  });
  t.after(() => tester.destroy());

  await tester.run();
  assert.equal(workers.length, 1);

  assert.doesNotThrow(() => {
    workers[0].onmessage({
      data: {
        backtest: {
          title: 'Test',
          market: 'kr',
          symbol: '005930',
          interval: 'D',
          bars: 1,
          from: Number.NaN,
          to: Number.NaN,
          daily: true,
          currency: 'KRW',
          capital: 1000000,
          realized: 0,
          drawdown: 0,
          drawdownPercent: 0,
          trades: [],
          openTrades: 0,
        },
      },
    });
  });

  const panel = dom.resultsContainer.children[0];
  assert.equal(panel.children.length, 1);
  assert.match(panel.children[0].textContent, /전략 실행 결과를 표시할 수 없습니다/);
  assert.equal(workers[0].terminated, true);
  assert.equal(onResultCount, 2);
});

test('symbolInfo degrades cleanly on non-array rows or missing row.name', async t => {
  const dom = createFakeDom();
  const { workers } = installTestEnv(t, dom);
  const widget = createMockWidget({ symbol: 'BTCUSDT', exchange: 'binance', interval: '1h' });

  const prevGetSymbols = deskClient.getSymbols;
  t.after(() => {
    deskClient.getSymbols = prevGetSymbols;
  });

  const tester = mountStrategyTester(() => widget, {
    resultsContainer: dom.resultsContainer,
  });
  t.after(() => tester.destroy());

  deskClient.getSymbols = async () => ({ items: [] });
  tester.run();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(workers.length, 0);
  assert.equal(panelText(dom.resultsContainer), '이 종목의 호가 통화를 확인할 수 없습니다.');

  deskClient.getSymbols = async () => [{ symbol: 'BTCUSDT' }];
  tester.run();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(workers.length, 0);
  assert.equal(panelText(dom.resultsContainer), '이 종목의 호가 통화를 확인할 수 없습니다.');
});

test('bindWidget stays synced when active widget changes via setActive, mode, or stale widget event', async t => {
  const dom = createFakeDom();
  const { workers } = installTestEnv(t, dom);
  const widgetA = createMockWidget({ symbol: '005930', exchange: 'kr' });
  const widgetB = createMockWidget({ symbol: '000660', exchange: 'kr' });
  let activeWidget = widgetA;

  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
  });
  t.after(() => tester.destroy());

  assert.equal(widgetA.listenerCount('symbol'), 1);
  assert.equal(widgetB.listenerCount('symbol'), 0);

  // Switch active widget to B and sync via setActive(true)
  activeWidget = widgetB;
  tester.setActive(true);
  assert.equal(widgetA.listenerCount('symbol'), 0);
  assert.equal(widgetB.listenerCount('symbol'), 1);

  // Run strategy on widgetB and display a result
  await tester.run();
  assert.equal(workers.length, 1);
  workers[0].onmessage({
    data: {
      backtest: {
        title: 'OK',
        market: 'kr',
        symbol: '000660',
        interval: 'D',
        bars: 1,
        from: 1700000000000,
        to: 1700086400000,
        daily: true,
        currency: 'KRW',
        capital: 1000000,
        realized: 1000,
        drawdown: 0,
        drawdownPercent: 0,
        trades: [],
        openTrades: 0,
      },
    },
  });
  assert.match(panelText(dom.resultsContainer), /OK/);

  // Switch back to widgetA without calling setActive; stale widgetB symbol event
  // should rebind to widgetA without resetting the panel via widgetB's stale event
  activeWidget = widgetA;
  widgetB.emit('symbol');
  assert.equal(widgetB.listenerCount('symbol'), 0);
  assert.equal(widgetA.listenerCount('symbol'), 1);
  assert.match(panelText(dom.resultsContainer), /OK/);

  // Now widgetA emitting symbol should reset the panel
  widgetA.emit('symbol');
  assert.doesNotMatch(panelText(dom.resultsContainer), /OK/);

  // Switching again and changing language mode rebinds cleanly
  activeWidget = widgetB;
  dom.language.dispatchEvent('change');
  assert.equal(widgetA.listenerCount('symbol'), 0);
  assert.equal(widgetB.listenerCount('symbol'), 1);
});
