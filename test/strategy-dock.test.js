import test from 'node:test';
import assert from 'node:assert/strict';
import { mountStrategyTester } from '../src/strategy-test.js';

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
        request: { symbol, exchange, interval },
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

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('mountStrategyTester mounts .strategy-results inside resultsContainer instead of #editor', t => {
  const prevDocument = globalThis.document;
  const dom = createFakeDom({ languageValue: 'strategy' });
  globalThis.document = dom.doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  const activeWidget = createMockWidget();
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
  });
  t.after(() => tester.destroy());

  assert.equal(dom.editor.children.length, 0);
  assert.equal(dom.resultsContainer.children.length, 1);

  const panel = dom.resultsContainer.children[0];
  assert.equal(panel.className, 'strategy-results');
  assert.equal(panel.parentNode, dom.resultsContainer);
  assert.equal(panel.hidden, false);

  const runBtn = dom.doc.getElementById('strategy-run');
  assert.ok(runBtn);
  assert.equal(runBtn.hidden, false);
  assert.equal(dom.run.hidden, true);
});

test('resultsContainer stays visible when language switches from strategy to js', t => {
  const prevDocument = globalThis.document;
  const dom = createFakeDom({ languageValue: 'strategy' });
  globalThis.document = dom.doc;
  t.after(() => {
    globalThis.document = prevDocument;
  });

  const activeWidget = createMockWidget();
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
  });
  t.after(() => tester.destroy());

  const panel = dom.resultsContainer.children[0];
  const runBtn = dom.doc.getElementById('strategy-run');
  assert.equal(panel.hidden, false);
  assert.equal(runBtn.hidden, false);

  dom.language.value = 'js';
  dom.language.dispatchEvent('change');

  assert.equal(panel.parentNode, dom.resultsContainer);
  assert.equal(panel.hidden, false);
  assert.equal(runBtn.hidden, true);
  assert.equal(dom.run.hidden, false);
  assert.equal(dom.clear.hidden, false);
  assert.equal(dom.studyVisible.hidden, false);
  assert.equal(dom.scriptStatus.hidden, false);
});

test('onResult is called on execution failure and execution start/completion', async t => {
  const prevDocument = globalThis.document;
  const prevWorker = globalThis.Worker;
  const dom = createFakeDom({ languageValue: 'strategy', codeValue: '' });
  globalThis.document = dom.doc;

  const workers = [];
  class FakeWorker {
    constructor() {
      this.terminated = false;
      this.posted = [];
      this.onmessage = null;
      this.onerror = null;
      workers.push(this);
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    terminate() {
      this.terminated = true;
    }
  }
  globalThis.Worker = FakeWorker;

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Worker = prevWorker;
  });

  let activeWidget = null;
  let resultNotifications = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      resultNotifications++;
    },
  });
  t.after(() => tester.destroy());

  const panel = dom.resultsContainer.children[0];

  // 1) Failure path: missing widget/code/bars triggers catch -> panel error + onResult()
  tester.run();
  await flush();

  assert.equal(resultNotifications, 1);
  assert.match(panel.children[0].textContent, /선택한 종목과 주기의 봉이 로드된 후/);

  // 2) Start path: valid widget & code -> immediate loading message + onResult()
  activeWidget = createMockWidget();
  dom.code.value = '//@version=6\nstrategy("t")\n';
  tester.run();
  await flush();

  assert.equal(resultNotifications, 2);
  assert.equal(panel.children[0].textContent, '마감 봉으로 전략 계산 중…');
  assert.equal(workers.length, 1);
  assert.equal(workers[0].posted.length, 1);

  // Worker error completion -> updates panel + calls onResult() again
  workers[0].onerror();
  assert.equal(resultNotifications, 3);
  assert.equal(panel.children[0].textContent, '전략 실행기를 불러오지 못했습니다.');
});

test('destroy() removes created button, panel, and all event/widget listeners', async t => {
  const prevDocument = globalThis.document;
  const prevWorker = globalThis.Worker;
  const dom = createFakeDom({
    languageValue: 'strategy',
    codeValue: '//@version=6\nstrategy("t")\n',
  });
  globalThis.document = dom.doc;

  let terminated = false;
  class FakeWorker {
    postMessage() {}
    terminate() {
      terminated = true;
    }
  }
  globalThis.Worker = FakeWorker;

  t.after(() => {
    globalThis.document = prevDocument;
    globalThis.Worker = prevWorker;
  });

  const activeWidget = createMockWidget();
  let resultNotifications = 0;
  const tester = mountStrategyTester(() => activeWidget, {
    resultsContainer: dom.resultsContainer,
    onResult: () => {
      resultNotifications++;
    },
  });

  const runBtn = dom.doc.getElementById('strategy-run');
  const panel = dom.resultsContainer.children[0];

  assert.equal(dom.language.listenerCount('change'), 1);
  assert.equal(dom.code.listenerCount('input'), 1);
  assert.equal(activeWidget.listenerCount('symbol'), 1);
  assert.equal(activeWidget.listenerCount('interval'), 1);
  assert.ok(runBtn.parentNode);
  assert.ok(panel.parentNode);

  // Start a run so an active worker exists before destroy()
  tester.run();
  await flush();
  assert.equal(resultNotifications, 1);

  tester.destroy();

  assert.equal(terminated, true);
  assert.equal(runBtn.parentNode, null);
  assert.equal(runBtn.onclick, null);
  assert.equal(panel.parentNode, null);
  assert.equal(dom.resultsContainer.children.length, 0);
  assert.equal(dom.language.listenerCount('change'), 0);
  assert.equal(dom.code.listenerCount('input'), 0);
  assert.equal(activeWidget.listenerCount('symbol'), 0);
  assert.equal(activeWidget.listenerCount('interval'), 0);

  // Subsequent interactions after destroy() are no-ops
  dom.language.value = 'js';
  dom.language.dispatchEvent('change');
  dom.code.dispatchEvent('input');
  activeWidget.emit('symbol');
  tester.run();
  await flush();
  assert.equal(resultNotifications, 1);
});
