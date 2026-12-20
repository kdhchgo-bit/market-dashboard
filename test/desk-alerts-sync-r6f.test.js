import test from 'node:test';
import assert from 'node:assert/strict';
import { deskClient } from '../src/desk-client.js';
import { mountAlerts } from '../src/desk-alerts.js';

function createMockElement(tag = 'div') {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    children,
    textContent: '',
    hidden: false,
    type: '',
    className: '',
    value: '',
    selected: false,
    disabled: false,
    checked: false,
    dataset: {},
    attributes: new Map(),
    parentNode: null,
    classList: {
      _set: new Set(),
      add(...names) { names.forEach(n => this._set.add(n)); },
    },
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
    },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = { currentTarget: el, target: el, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of listeners.get(event.type) ?? []) fn(evt);
    },
    click() {
      if (typeof el.onclick === 'function') el.onclick({ currentTarget: el, target: el });
      el.dispatchEvent({ type: 'click' });
    },
    focus() {},
    appendChild(node) {
      if (node && typeof node === 'object') {
        node.parentNode = el;
        children.push(node);
      }
      return node;
    },
    removeChild(node) {
      const idx = children.indexOf(node);
      if (idx !== -1) {
        children.splice(idx, 1);
        node.parentNode = null;
      }
      return node;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') continue;
        el.appendChild(n);
      }
    },
    replaceChildren(...nodes) {
      for (const c of children) c.parentNode = null;
      children.length = 0;
      el.append(...nodes);
    },
    after(...nodes) {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx === -1) return;
      const toInsert = nodes.filter(n => typeof n !== 'string');
      for (const n of toInsert) n.parentNode = el.parentNode;
      el.parentNode.children.splice(idx + 1, 0, ...toInsert);
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.removeChild(el);
    },
    add(opt) {
      children.push(opt);
    },
    querySelector(selector) {
      const parts = selector.split(',').map(s => s.trim());
      const matches = node => parts.some(p => {
        if (p.startsWith('style[')) {
          const attr = p.slice(6, -1);
          return node.tagName === 'STYLE' && node.attributes?.has(attr);
        }
        if (p.startsWith('[data-')) {
          const eqIdx = p.indexOf('=');
          const attrName = eqIdx === -1 ? p.slice(1, -1) : p.slice(1, eqIdx);
          if (node.attributes?.has(attrName)) return true;
          const key = attrName.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          return Boolean(node.dataset && key in node.dataset);
        }
        if (p.startsWith('#')) return node.id === p.slice(1);
        if (p.startsWith('.')) return Boolean(node.className?.split(/\s+/).includes(p.slice(1)));
        return node.tagName === p.toUpperCase();
      });
      const walk = node => {
        for (const c of node.children ?? []) {
          if (matches(c)) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(el);
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const c of node.children ?? []) {
          if (selector === '.compound-alert' && c.className.split(/\s+/).includes('compound-alert')) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
  };
  return el;
}

function installMockDom(t) {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const head = createMockElement('head');
  const body = createMockElement('body');
  const root = createMockElement('html');
  root.append(head, body);

  globalThis.Option = function Option(text, value) {
    return { text, value };
  };
  globalThis.document = {
    hidden: false,
    head,
    body,
    documentElement: root,
    activeElement: null,
    getElementById() { return null; },
    createElement(tag) { return createMockElement(tag); },
    querySelector(sel) { return root.querySelector(sel); },
    addEventListener() {},
    removeEventListener() {},
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  });
  return { body };
}

test('onCreateClick wires vertical-line to openAlertDialog with autoSave=false and sends targetTime + geometry', async t => {
  const { body } = installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
  });

  const mutations = [];
  deskClient.getAlerts = async () => ({ enabled: true, desktop: false, rules: [], history: [] });
  deskClient.mutateAlerts = async (payload) => {
    mutations.push(payload);
    return { snapshot: { enabled: true, desktop: false, rules: [], history: [] } };
  };

  const vlineDrawing = { id: 'draw-vline-1', tool: 'vertical-line', points: [{ time: 1732723200 }] };
  let alertsAddCalls = 0;
  let openAlertsCalls = 0;
  const widget = {
    symbol: () => '005930',
    exchange: () => 'kr',
    interval: () => '1m',
    alerts: {
      list: () => [],
      setPaused() {},
      add() { alertsAddCalls++; },
    },
    draw: {
      selected: () => 'draw-vline-1',
      get: (id) => (id === 'draw-vline-1' ? vlineDrawing : null),
      alertInfo: () => ({ available: false }),
    },
    chart: { on: () => () => {}, off() {}, indicators: () => [] },
    openAlerts() { openAlertsCalls++; },
  };

  const panel = createMockElement('section');
  const handle = mountAlerts(widget, { container: panel, syncDrawings: true });
  t.after(() => handle.destroy());
  await new Promise(r => setTimeout(r, 0));

  const createBtn = panel.querySelector('[data-alerts-create]');
  createBtn.click();

  const dialog = body.querySelector('.iad-dialog');
  assert.ok(dialog, 'openAlertDialog should mount for vertical-line');
  assert.equal(openAlertsCalls, 0);

  const saveBtn = dialog.querySelector('[data-iad-save]');
  saveBtn.click();
  await new Promise(r => setTimeout(r, 0));

  assert.equal(alertsAddCalls, 0, 'vertical-line must use autoSave: false and not call widget.alerts.add');
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'create');
  assert.equal(mutations[0].targetTime, 1732723200);
  assert.deepEqual(mutations[0].geometry, { drawing: vlineDrawing, targetTime: 1732723200 });
  assert.equal(mutations[0].alert.source.kind, 'drawing');
  assert.equal(mutations[0].alert.source.drawingId, 'draw-vline-1');
  assert.deepEqual(mutations[0].alert.scope, { exchange: 'kr', symbol: '005930', interval: '1m' });
  assert.equal(typeof mutations[0].alert.id, 'string');
});

test('onCreateClick blocks info-line, trend-angle, and arrow from creating drawing alerts', async t => {
  const { body } = installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGetAlerts; });
  deskClient.getAlerts = async () => ({ enabled: true, desktop: false, rules: [], history: [] });

  for (const tool of ['info-line', 'trend-angle', 'arrow']) {
    let openAlertsCalls = 0;
    const drawing = { id: `draw-${tool}`, tool, points: [{ time: 1732723200, price: 70000 }] };
    const widget = {
      symbol: () => '005930',
      exchange: () => 'kr',
      interval: () => '1m',
      alerts: { list: () => [], setPaused() {}, add() {} },
      draw: {
        selected: () => drawing.id,
        get: () => drawing,
        alertInfo: () => ({ available: true }),
      },
      chart: { on: () => () => {}, off() {}, indicators: () => [] },
      openAlerts() { openAlertsCalls++; },
    };

    const panel = createMockElement('section');
    const handle = mountAlerts(widget, { container: panel, syncDrawings: true });
    await new Promise(r => setTimeout(r, 0));

    panel.querySelector('[data-alerts-create]').click();
    assert.equal(body.querySelector('.iad-dialog'), null, `${tool} must not open drawing alert dialog`);
    assert.equal(openAlertsCalls, 1, `${tool} should fall back to widget.openAlerts`);
    handle.destroy();
  }
});

test('edit button opens openAlertDialog with autoSave=false and sends action=edit with vertical-line geometry', async t => {
  const { body } = installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
  });

  const vlineDrawing = { id: 'draw-vline-edit', tool: 'vertical-line', points: [{ time: 1732726800 }] };
  const existingRule = {
    key: 'kr/005930/1m/vl-1',
    alert: {
      id: 'vl-1',
      title: '기존 수직선',
      message: '체크',
      state: 'armed',
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      cooldownSeconds: 0,
      scope: { exchange: 'kr', symbol: '005930', interval: '1m' },
      source: { kind: 'drawing', drawingId: 'draw-vline-edit' },
      payload: { uiCondition: 'timeReach', trigger: 'once', targetTime: 1732726800 },
    },
    status: { checked: true },
  };

  const mutations = [];
  deskClient.getAlerts = async () => ({ enabled: true, desktop: false, rules: [existingRule], history: [] });
  deskClient.mutateAlerts = async (payload) => {
    mutations.push(payload);
    return { snapshot: { enabled: true, desktop: false, rules: [existingRule], history: [] } };
  };

  let alertsAddCalls = 0;
  const widget = {
    symbol: () => '005930',
    exchange: () => 'kr',
    interval: () => '1m',
    alerts: {
      list: () => [],
      setPaused() {},
      add() { alertsAddCalls++; },
    },
    draw: {
      get: (id) => (id === 'draw-vline-edit' ? vlineDrawing : null),
    },
    chart: { on: () => () => {}, off() {}, indicators: () => [] },
  };

  const panel = createMockElement('section');
  const handle = mountAlerts(widget, { container: panel, syncDrawings: true });
  t.after(() => handle.destroy());
  await new Promise(r => setTimeout(r, 0));

  const rulesList = panel.querySelector('[data-alerts-list]');
  const actionsDiv = rulesList.children[0].children.find(c => c.className === 'alert-row-actions');
  const editBtn = actionsDiv.children.find(b => b.textContent === '편집');
  editBtn.click();

  const dialog = body.querySelector('.iad-dialog');
  assert.ok(dialog, 'edit button should open openAlertDialog');
  const titleInput = dialog.querySelector('[data-iad-title]');
  assert.equal(titleInput.value, '기존 수직선');
  titleInput.value = '수정된 수직선';

  dialog.querySelector('[data-iad-save]').click();
  await new Promise(r => setTimeout(r, 0));

  assert.equal(alertsAddCalls, 0);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'edit');
  assert.equal(mutations[0].key, 'kr/005930/1m/vl-1');
  assert.equal(mutations[0].alert.id, 'vl-1');
  assert.equal(mutations[0].alert.title, '수정된 수직선');
  assert.equal(mutations[0].targetTime, 1732726800);
  assert.deepEqual(mutations[0].geometry, { drawing: vlineDrawing, targetTime: 1732726800 });
});

test('syncWidgetAlerts never throws when syncing persisted vertical-line or unsupported rules', async t => {
  installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGetAlerts; });

  const vlineRule = {
    key: 'kr/005930/1m/vl-sync',
    alert: {
      id: 'vl-sync',
      title: '수직선 동기화',
      state: 'armed',
      scope: { exchange: 'kr', symbol: '005930', interval: '1m' },
      source: { kind: 'drawing', drawingId: 'draw-vl-sync' },
    },
  };
  const throwingRule = {
    key: 'kr/005930/1m/bad-sync',
    alert: {
      id: 'bad-sync',
      title: '지원되지 않는 규칙',
      state: 'armed',
      scope: { exchange: 'kr', symbol: '005930', interval: '1m' },
      source: { kind: 'drawing', drawingId: 'draw-other' },
    },
  };

  deskClient.getAlerts = async () => ({
    enabled: true,
    desktop: false,
    rules: [vlineRule, throwingRule],
    history: [],
  });

  const addedIds = [];
  const widget = {
    symbol: () => '005930',
    exchange: () => 'kr',
    interval: () => '1m',
    alerts: {
      list: () => [],
      setPaused() {},
      add(saved) {
        addedIds.push(saved.id);
        throw new Error('unsupported alert');
      },
    },
    draw: {
      get(id) {
        if (id === 'draw-vl-sync') return { id, tool: 'vertical-line', points: [{ time: 1732723200 }] };
        if (id === 'draw-other') return { id, tool: 'trend-line', points: [{ time: 1732723200, price: 70000 }] };
        return null;
      },
    },
    chart: { on: () => () => {}, off() {}, indicators: () => [] },
  };

  const panel = createMockElement('section');
  const handle = mountAlerts(widget, { container: panel, syncDrawings: true });
  t.after(() => handle.destroy());

  await assert.doesNotReject(() => handle.refresh());
  assert.deepEqual(addedIds, ['bad-sync'], 'vertical-line is skipped and throwing add() is caught');
});
