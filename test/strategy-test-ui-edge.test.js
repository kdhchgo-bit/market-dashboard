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
      if (_id) {
        ownerDocument._byId.set(_id, el);
      }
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
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    click() {
      if (el.disabled) return;
      if (typeof el.onclick === 'function') {
        el.onclick({ type: 'click', target: el });
      }
    },
  };

  if (_id) {
    ownerDocument._byId.set(_id, el);
  }
  return el;
}

function createFakeDom({ languageValue = 'strategy', codeValue = '' } = {}) {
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
  const controlsBar = createFakeElement('div', doc, 'controls-bar');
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

  controlsBar.append(run, clear, studyVisible, scriptStatus);
  root.append(controlsBar, language, code, editor, resultsContainer);

  return {
    doc,
    language,
    code,
    run,
    clear,
    studyVisible,
    scriptStatus,
    editor,
    resultsContainer,
  };
}

function createMockWidget({
  symbol = '005930',
  exchange = 'kr',
  interval = 'D',
  bars = [{ time: 1700000000, open: 100, high: 110, low: 95, close: 105, volume: 1000 }],
  status = 'ready',
  request = null,
} = {}) {
  const listeners = new Map();
  return {
    symbol: () => symbol,
    exchange: () => exchange,
    interval: () => interval,
    dataController: {
      getState: () => ({
        status,
        bars,
        request: request ?? { symbol, exchange, interval },
      }),
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    emit(event) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn();
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

function createWorkerHarness() {
  const workers = [];
  const lifecycle = [];

  class MockWorker {
    constructor(url, options) {
      this.id = workers.length + 1;
      this.url = url;
      this.options = options;
      this.terminated = false;
      this.terminateCount = 0;
      this.posted = [];
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
      lifecycle.push(`construct:${this.id}`);
    }

    postMessage(msg) {
      this.posted.push(msg);
      lifecycle.push(`postMessage:${this.id}`);
    }

    terminate() {
      this.terminated = true;
      this.terminateCount++;
      lifecycle.push(`terminate:${this.id}`);
    }
  }

  return { workers, lifecycle, MockWorker };
}

function setupEnv(t, { languageValue = 'strategy', codeValue = '' } = {}) {
  const prevDocument = globalThis.document;
  const prevWorker = globalThis.Worker;
  const dom = createFakeDom({ languageValue, codeValue });
  const workerHarness = createWorkerHarness();

  globalThis.document = dom.doc;
  globalThis.Worker = workerHarness.MockWorker;

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Worker = prevWorker;
  });

  return { dom, ...workerHarness };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const sampleBacktest = {
  title: '테스트 전략',
  market: 'kr',
  symbol: '005930',
  interval: 'D',
  daily: true,
  bars: 1,
  from: 1700000000000,
  to: 1700000000000,
  currency: 'KRW',
  capital: 1000000,
  realized: 12000,
  drawdown: 1500,
  drawdownPercent: 0.15,
  trades: [],
  openTrades: 0,
};

test('strategy execution error handling: empty code, missing widget, mismatched state, and worker runtime error', async t => {
  const { dom, workers } = setupEnv(t, {
    languageValue: 'strategy',
    codeValue: '   \n\t  ',
  });

  let activeWidget = createMockWidget();
  let onResultCalls = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      onResultCalls++;
    },
  });
  t.after(() => tester.destroy());

  const panel = dom.resultsContainer.children[0];
  const runBtn = dom.doc.getElementById('strategy-run');

  // 1) Empty / whitespace-only code with active ready widget
  tester.run();
  await flush();
  assert.equal(onResultCalls, 1);
  assert.equal(workers.length, 0);
  assert.equal(runBtn.disabled, false);
  assert.equal(panel.children[0].textContent, '선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');

  // 2) Missing active widget with non-empty code
  activeWidget = null;
  dom.code.value = '//@version=6\nstrategy("t")\n';
  tester.run();
  await flush();
  assert.equal(onResultCalls, 2);
  assert.equal(workers.length, 0);
  assert.equal(runBtn.disabled, false);
  assert.equal(panel.children[0].textContent, '선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');

  // 3) Active widget whose loaded bars are not ready / mismatched
  activeWidget = createMockWidget({ status: 'loading' });
  tester.run();
  await flush();
  assert.equal(onResultCalls, 3);
  assert.equal(workers.length, 0);
  assert.equal(panel.children[0].textContent, '선택한 종목과 주기의 봉이 로드된 후 전략 코드를 실행하세요.');

  // 4) Valid run followed by worker runtime error event (onerror)
  activeWidget = createMockWidget();
  tester.run();
  await flush();
  assert.equal(onResultCalls, 4);
  assert.equal(workers.length, 1);
  assert.equal(runBtn.disabled, true);
  assert.equal(panel.children[0].textContent, '마감 봉으로 전략 계산 중…');

  workers[0].onerror(new Error('boom'));
  assert.equal(workers[0].terminated, true);
  assert.equal(runBtn.disabled, false);
  assert.equal(onResultCalls, 5);
  assert.equal(panel.children[0].textContent, '전략 실행기를 불러오지 못했습니다.');

  // Late message from already-finished worker must be ignored
  workers[0].onmessage({ data: { backtest: sampleBacktest } });
  assert.equal(onResultCalls, 5);
  assert.equal(panel.children[0].textContent, '전략 실행기를 불러오지 못했습니다.');

  // 5) Worker runtime error payload via onmessage({ data: { error } })
  tester.run();
  await flush();
  assert.equal(onResultCalls, 6);
  assert.equal(workers.length, 2);
  assert.equal(runBtn.disabled, true);

  workers[1].onmessage({ data: { error: 'PineTS 실행 오류' } });
  assert.equal(workers[1].terminated, true);
  assert.equal(runBtn.disabled, false);
  assert.equal(onResultCalls, 7);
  assert.equal(panel.children[0].textContent, 'PineTS 실행 오류');
});

test('strategy execution error handling: symbolInfo lookup failure updates status and calls onResult', async t => {
  const { dom, workers } = setupEnv(t, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("t")\n',
  });

  const prevGetSymbols = deskClient.getSymbols;
  deskClient.getSymbols = async () => {
    throw new Error('network down');
  };
  t.after(() => {
    deskClient.getSymbols = prevGetSymbols;
  });

  const activeWidget = createMockWidget({ symbol: 'BTCUSDT', exchange: 'crypto', interval: '1h' });
  let onResultCalls = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      onResultCalls++;
    },
  });
  t.after(() => tester.destroy());

  const panel = dom.resultsContainer.children[0];
  const runBtn = dom.doc.getElementById('strategy-run');

  tester.run();
  await flush();

  assert.equal(workers.length, 0);
  assert.equal(runBtn.disabled, false);
  assert.equal(onResultCalls, 2); // loading start + symbolInfo catch
  assert.equal(panel.children[0].textContent, '종목의 호가 통화를 조회할 수 없습니다.');
});

test('re-triggering strategy run while earlier run is in flight terminates prior Worker before starting new Worker', async t => {
  const { dom, workers, lifecycle } = setupEnv(t, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("t")\n',
  });

  const activeWidget = createMockWidget();
  let onResultCalls = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      onResultCalls++;
    },
  });
  t.after(() => tester.destroy());

  const panel = dom.resultsContainer.children[0];
  const runBtn = dom.doc.getElementById('strategy-run');

  // Start run 1
  tester.run();
  await flush();
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
  assert.equal(runBtn.disabled, true);
  assert.equal(onResultCalls, 1);

  // Re-trigger via onclick directly while run 1 is still in flight
  runBtn.onclick();
  await flush();

  assert.equal(workers.length, 2);
  assert.equal(workers[0].terminated, true);
  assert.equal(workers[1].terminated, false);
  assert.equal(runBtn.disabled, true);
  assert.equal(onResultCalls, 2);

  // Verify strict ordering: worker 1 terminated before worker 2 constructed
  const terminateIdx = lifecycle.indexOf('terminate:1');
  const constructSecondIdx = lifecycle.indexOf('construct:2');
  assert.notEqual(terminateIdx, -1);
  assert.notEqual(constructSecondIdx, -1);
  assert.ok(terminateIdx < constructSecondIdx, `Expected terminate:1 before construct:2, got ${lifecycle.join(' -> ')}`);

  // Stale events from worker 1 must not interfere with worker 2
  workers[0].onerror();
  workers[0].onmessage({ data: { error: 'stale worker error' } });
  assert.equal(workers[1].terminated, false);
  assert.equal(onResultCalls, 2);
  assert.equal(panel.children[0].textContent, '마감 봉으로 전략 계산 중…');

  // Re-triggering via code edit + run() while worker 2 is in flight also terminates worker 2 first
  dom.code.value = '//@version=6\nstrategy("t2")\n';
  dom.code.dispatchEvent('input');
  assert.equal(workers[1].terminated, true);
  assert.equal(runBtn.disabled, false);

  tester.run();
  await flush();
  assert.equal(workers.length, 3);
  assert.equal(workers[2].terminated, false);
  assert.ok(lifecycle.indexOf('terminate:2') < lifecycle.indexOf('construct:3'));

  // Complete worker 3 cleanly
  workers[2].onmessage({ data: { backtest: sampleBacktest } });
  assert.equal(workers[2].terminated, true);
  assert.equal(runBtn.disabled, false);
  assert.equal(onResultCalls, 4);
  assert.equal(panel.children[0].textContent, '테스트 전략');
});

test('re-triggering during pending async symbolInfo cancels earlier run before it spawns a stale Worker', async t => {
  const { dom, workers } = setupEnv(t, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("t")\n',
  });

  let resolveSymbols;
  const prevGetSymbols = deskClient.getSymbols;
  deskClient.getSymbols = () => new Promise(resolve => {
    resolveSymbols = resolve;
  });
  t.after(() => {
    deskClient.getSymbols = prevGetSymbols;
  });

  let activeWidget = createMockWidget({ symbol: 'BTCUSDT', exchange: 'crypto', interval: '1h' });
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
  });
  t.after(() => tester.destroy());

  const runBtn = dom.doc.getElementById('strategy-run');

  // Run 1 suspends inside symbolInfo()
  tester.run();
  await flush();
  assert.equal(workers.length, 0);
  assert.equal(runBtn.disabled, true);

  // Switch widget to kr and re-trigger immediately
  activeWidget = createMockWidget({ symbol: '005930', exchange: 'kr', interval: 'D' });
  runBtn.onclick();
  await flush();

  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted[0].market, 'kr');

  // Resolving stale run 1 symbolInfo must not spawn a second Worker
  resolveSymbols([{ symbol: 'BTCUSDT', quoteCurrency: 'USDT', tickSize: 0.01, minContract: 0.001 }]);
  await flush();

  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
});

test('destroy() terminates in-flight Worker, clears timeout, and removes DOM and widget listeners cleanly', async t => {
  const { dom, workers } = setupEnv(t, {
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("t")\n',
  });

  const prevClearTimeout = globalThis.clearTimeout;
  let clearedCount = 0;
  globalThis.clearTimeout = id => {
    if (id !== undefined) clearedCount++;
    return prevClearTimeout(id);
  };
  t.after(() => {
    globalThis.clearTimeout = prevClearTimeout;
  });

  const widgetA = createMockWidget({ symbol: '005930', exchange: 'kr' });
  const widgetB = createMockWidget({ symbol: '000660', exchange: 'kr' });
  let currentWidget = widgetA;
  let onResultCalls = 0;

  const tester = mountStrategyTester(() => currentWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      onResultCalls++;
    },
  });

  const runBtn = dom.doc.getElementById('strategy-run');
  const panel = dom.resultsContainer.children[0];

  assert.equal(dom.language.listenerCount('change'), 1);
  assert.equal(dom.code.listenerCount('input'), 1);
  assert.equal(widgetA.listenerCount('symbol'), 1);
  assert.equal(widgetA.listenerCount('interval'), 1);

  // Switch widget on run so widgetA is unbound and widgetB becomes bound with an in-flight Worker
  currentWidget = widgetB;
  tester.run();
  await flush();

  assert.equal(widgetA.listenerCount('symbol'), 0);
  assert.equal(widgetA.listenerCount('interval'), 0);
  assert.equal(widgetB.listenerCount('symbol'), 1);
  assert.equal(widgetB.listenerCount('interval'), 1);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);
  assert.equal(onResultCalls, 1);

  const clearedBeforeDestroy = clearedCount;
  tester.destroy();

  assert.equal(workers[0].terminated, true);
  assert.equal(workers[0].terminateCount, 1);
  assert.ok(clearedCount > clearedBeforeDestroy);
  assert.equal(runBtn.parentNode, null);
  assert.equal(runBtn.onclick, null);
  assert.equal(panel.parentNode, null);
  assert.equal(dom.resultsContainer.children.length, 0);
  assert.equal(dom.language.listenerCount('change'), 0);
  assert.equal(dom.code.listenerCount('input'), 0);
  assert.equal(widgetB.listenerCount('symbol'), 0);
  assert.equal(widgetB.listenerCount('interval'), 0);

  // Idempotent second destroy()
  tester.destroy();
  assert.equal(workers[0].terminateCount, 1);

  // Post-destroy interactions and late worker callbacks must be complete no-ops
  dom.language.value = 'js';
  dom.language.dispatchEvent('change');
  dom.code.dispatchEvent('input');
  widgetB.emit('symbol');
  widgetB.emit('interval');
  tester.run();
  workers[0].onmessage({ data: { backtest: sampleBacktest } });
  workers[0].onerror();
  await flush();

  assert.equal(workers.length, 1);
  assert.equal(onResultCalls, 1);
});
