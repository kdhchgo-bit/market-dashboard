import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mountStrategyTester } from '../src/strategy-test.js';
import { createPineInputsController } from '../src/pine-inputs.js';

function createFakeElement(tagName, ownerDocument, id = '') {
  const listeners = new Map();
  const attributes = new Map();
  let _id = id;
  let _className = '';
  let _textContent = '';

  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument,
    parentNode: null,
    children: [],
    hidden: false,
    disabled: false,
    value: '',
    checked: false,
    type: '',
    title: '',
    htmlFor: '',
    min: '',
    max: '',
    step: '',
    onclick: null,
    get textContent() {
      if (el.children.length === 0) return _textContent;
      return el.children.map(c => c.textContent).join('');
    },
    set textContent(next) {
      _textContent = String(next ?? '');
    },
    get id() { return _id; },
    set id(next) {
      if (_id && ownerDocument._byId.get(_id) === el) ownerDocument._byId.delete(_id);
      _id = String(next);
      if (_id) ownerDocument._byId.set(_id, el);
    },
    get className() { return _className; },
    set className(next) { _className = String(next); },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.has(name) ? attributes.get(name) : null; },
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentNode) node.remove();
        node.parentNode = el;
        el.children.push(node);
      }
    },
    appendChild(node) {
      el.append(node);
      return node;
    },
    removeChild(node) {
      const idx = el.children.indexOf(node);
      if (idx !== -1) {
        el.children.splice(idx, 1);
        node.parentNode = null;
      }
      return node;
    },
    replaceChildren(...nodes) {
      for (const child of el.children) child.parentNode = null;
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
    dispatchEvent(type, extra = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({ type, target: el, preventDefault() {}, ...extra });
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    click() {
      if (el.disabled) return;
      if (typeof el.onclick === 'function') el.onclick({ type: 'click', target: el });
    },
    findAll(pred) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (pred(c)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };

  if (_id) ownerDocument._byId.set(_id, el);
  return el;
}

function createFakeDom({ languageValue = 'strategy', codeValue = '//@version=6\nstrategy("Demo")\n' } = {}) {
  const doc = {
    _byId: new Map(),
    head: null,
    documentElement: null,
    createElement(tag) { return createFakeElement(tag, doc); },
    getElementById(id) { return doc._byId.get(id) ?? null; },
    querySelector(sel) {
      if (sel === 'style[data-pine-inputs-style]') {
        return doc.head.children.find(el => el.tagName === 'STYLE' && el.getAttribute('data-pine-inputs-style') !== null) ?? null;
      }
      return null;
    },
  };
  doc.head = createFakeElement('head', doc);
  doc.documentElement = createFakeElement('html', doc);
  doc.documentElement.appendChild(doc.head);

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

function createMockWidget() {
  return {
    symbol: () => '005930',
    exchange: () => 'kr',
    interval: () => 'D',
    dataController: {
      getState: () => ({
        status: 'ready',
        bars: [{ time: 1700000000, open: 100, high: 110, low: 95, close: 105, volume: 1000 }],
        request: { symbol: '005930', exchange: 'kr', interval: 'D' },
      }),
    },
    on() { return () => {}; },
  };
}

const flush = () => new Promise(r => setTimeout(r, 0));

test('R12-c10: strategy-test renders KPI metrics, structured trades table, empty trades guide, and button running state', async t => {
  const prevDoc = globalThis.document;
  const prevWorker = globalThis.Worker;
  const dom = createFakeDom();
  const workers = [];
  globalThis.document = dom.doc;
  globalThis.Worker = class {
    constructor() { this.terminated = false; workers.push(this); }
    postMessage() {}
    terminate() { this.terminated = true; }
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.Worker = prevWorker;
  });

  const tester = mountStrategyTester(() => createMockWidget(), { resultsContainer: dom.resultsContainer });
  t.after(() => tester.destroy());

  const runBtn = dom.doc.getElementById('strategy-run');
  const panel = dom.resultsContainer.children[0];
  assert.equal(runBtn.type, 'button');
  assert.equal(runBtn.textContent, '백테스트 실행');
  assert.match(runBtn.title, /Ctrl\+Enter/);

  // Start run -> disabled reason & aria-busy
  tester.run();
  await flush();
  assert.equal(runBtn.disabled, true);
  assert.equal(runBtn.textContent, '계산 중…');
  assert.match(runBtn.title, /계산하고 있습니다/);
  assert.equal(runBtn.getAttribute('aria-busy'), 'true');
  assert.equal(panel.getAttribute('aria-busy'), 'true');

  // Result with trades -> KPI cards + table
  workers[0].onmessage({
    data: {
      backtest: {
        title: '골든크로스 전략',
        market: 'kr',
        symbol: '005930',
        interval: 'D',
        daily: true,
        bars: 120,
        from: 1700000000000,
        to: 1710000000000,
        currency: 'KRW',
        capital: 1000000,
        realized: 50000,
        drawdown: 10000,
        drawdownPercent: 1,
        commission: 1200,
        openTrades: 1,
        trades: [
          { size: 2, entry: 1700000000000, entryPrice: 70000, exit: 1705000000000, exitPrice: 75000, profit: 10000 },
          { size: -1, entry: 1706000000000, entryPrice: 76000, exit: 1709000000000, exitPrice: 77000, profit: -1000 },
        ],
      },
    },
  });

  assert.equal(runBtn.disabled, false);
  assert.equal(runBtn.textContent, '백테스트 실행');
  assert.equal(runBtn.getAttribute('aria-busy'), 'false');
  assert.equal(panel.children[0].textContent, '골든크로스 전략');

  const metrics = panel.findAll(el => el.className === 'strategy-metric');
  assert.equal(metrics.length, 6);
  const table = panel.findAll(el => el.tagName === 'TABLE')[0];
  assert.ok(table, 'should render trades table');
  const rows = table.findAll(el => el.tagName === 'TR');
  assert.equal(rows.length, 3); // 1 header + 2 trades
  const sides = table.findAll(el => el.className === 'strategy-side');
  assert.equal(sides[0].textContent, '매도');
  assert.equal(sides[0].getAttribute('data-side'), 'sell');
  assert.equal(sides[1].textContent, '매수');
  assert.equal(sides[1].getAttribute('data-side'), 'buy');

  // Result with 0 trades -> actionable Korean empty-trades guidance
  tester.run();
  await flush();
  workers[1].onmessage({
    data: {
      backtest: {
        title: '빈 거래 전략',
        market: 'kr',
        symbol: '005930',
        interval: 'D',
        daily: true,
        bars: 30,
        from: 1700000000000,
        to: 1702000000000,
        currency: 'KRW',
        capital: 1000000,
        realized: 0,
        drawdown: 0,
        drawdownPercent: 0,
        openTrades: 0,
        trades: [],
      },
    },
  });
  const emptyGuide = panel.findAll(el => el.className === 'strategy-trades-empty')[0];
  assert.ok(emptyGuide, 'should render empty trades guidance');
  assert.match(emptyGuide.textContent, /종료된 체결 내역이 없습니다/);
});

test('R12-c10: strategy-test formats technical/stack errors to Korean and supports Ctrl+Enter & Esc shortcuts', async t => {
  const prevDoc = globalThis.document;
  const prevWorker = globalThis.Worker;
  const dom = createFakeDom();
  const workers = [];
  globalThis.document = dom.doc;
  globalThis.Worker = class {
    constructor() { this.terminated = false; workers.push(this); }
    postMessage() {}
    terminate() { this.terminated = true; }
  };
  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.Worker = prevWorker;
  });

  const tester = mountStrategyTester(() => createMockWidget(), { resultsContainer: dom.resultsContainer });
  const panel = dom.resultsContainer.children[0];

  // Ctrl+Enter runs backtest
  dom.code.dispatchEvent('keydown', { ctrlKey: true, key: 'Enter' });
  await flush();
  assert.equal(workers.length, 1);
  assert.equal(workers[0].terminated, false);

  // Esc cancels running worker
  dom.code.dispatchEvent('keydown', { key: 'Escape' });
  assert.equal(workers[0].terminated, true);

  // Technical English stack error gets normalized to Korean with role="alert"
  tester.run();
  await flush();
  workers[1].onmessage({ data: { error: 'TypeError: Failed to fetch\n    at run (file:///app/worker.js:12:3)' } });
  const errEl = panel.children[0];
  assert.equal(errEl.className, 'strategy-error');
  assert.equal(errEl.getAttribute('role'), 'alert');
  assert.ok(/[가-힣]/.test(errEl.textContent));
  assert.doesNotMatch(errEl.textContent, /file:\/\/\//);

  assert.equal(dom.code.listenerCount('keydown'), 1);
  tester.destroy();
  assert.equal(dom.code.listenerCount('keydown'), 0);
});

test('R12-c10: pine-inputs renders Korean source labels, inactive reason tooltip, clamps on change, and light-theme warning CSS', () => {
  const dom = createFakeDom();
  const container = dom.doc.createElement('div');
  const changes = [];
  const ctrl = createPineInputsController({ container, onChange: v => changes.push(v) });

  ctrl.setInputsMeta([
    { id: 's0', title: '소스', type: 'source', defval: 'close' },
    { id: 'n0', title: '기간', type: 'int', defval: 14, minval: 5, maxval: 50 },
    { id: 'd0', title: '잠김 항목', type: 'int', defval: 10, active: false },
  ]);

  const controls = container.findAll(el => el.getAttribute('data-pine-input-key') !== null);
  const byKey = Object.fromEntries(controls.map(el => [el.getAttribute('data-pine-input-key'), el]));

  // Korean default source labels with exact Pine values
  const srcOptions = byKey['소스'].children;
  assert.equal(srcOptions.length, 8);
  assert.equal(srcOptions[3].value, 'close');
  assert.match(srcOptions[3].textContent, /종가/);

  // Inactive input has aria-disabled, data-pine-input-inactive, and Korean reason tooltip
  assert.equal(byKey['잠김 항목'].disabled, true);
  assert.equal(byKey['잠김 항목'].getAttribute('aria-disabled'), 'true');
  assert.match(byKey['잠김 항목'].title, /비활성/);
  assert.equal(byKey['잠김 항목'].parentNode.getAttribute('data-pine-input-inactive'), 'true');

  // Out-of-range number syncs back to clamped value on change
  byKey['기간'].value = '999';
  byKey['기간'].dispatchEvent('change');
  assert.equal(byKey['기간'].value, '50');
  assert.equal(ctrl.getValues()['기간'], 50);

  // Injected CSS has 28px min-height, focus-visible, and light-theme warnings override
  const styleEl = dom.doc.querySelector('style[data-pine-inputs-style]');
  assert.match(styleEl.textContent, /min-height:\s*28px/);
  assert.match(styleEl.textContent, /:focus-visible/);
  assert.match(styleEl.textContent, /:root\[data-tv-theme="light"\]\s+\.pine-inputs-warnings/);

  ctrl.destroy();
});

test('R12-c10: tv-theme.css appends R12-c10 strategy-results styles with light theme parity', () => {
  const css = readFileSync(new URL('../src/tv-theme.css', import.meta.url), 'utf8');
  assert.match(css, /\/\* R12-c10 시작 \*\//);
  assert.match(css, /\/\* R12-c10 끝 \*\//);
  assert.match(css, /\.strategy-results\s+\.strategy-metrics/);
  assert.match(css, /\.strategy-results\s+\.strategy-trades-table/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.strategy-results\s+\.strategy-error/);
});
