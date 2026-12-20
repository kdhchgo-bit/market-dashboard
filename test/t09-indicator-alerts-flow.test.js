import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAlertsDocument } from 'openalgo-charts';
import {
  CONDITION_OPTIONS,
  TRIGGER_OPTIONS,
  buildAlertInput,
  openAlertDialog,
  resolveIndicatorChoices,
} from '../src/indicator-alert-dialog.js';
import { deskClient } from '../src/desk-client.js';
import { mountAlerts } from '../src/desk-alerts.js';

function createMockElement(tag = 'div', docRef = null) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    children,
    _text: '',
    hidden: false,
    type: '',
    _className: '',
    _value: '',
    selected: false,
    disabled: false,
    checked: false,
    dataset: {},
    attributes: new Map(),
    parentNode: null,
    classList: {
      _set: new Set(),
      add(...names) {
        names.filter(Boolean).forEach(n => this._set.add(n));
        el._className = [...this._set].join(' ');
      },
      remove(...names) {
        names.forEach(n => this._set.delete(n));
        el._className = [...this._set].join(' ');
      },
      contains(n) {
        return this._set.has(n);
      },
    },
    get className() {
      return this._className;
    },
    set className(val) {
      this._className = String(val ?? '');
      this.classList._set = new Set(this._className.split(/\s+/).filter(Boolean));
    },
    get textContent() {
      return this._text + children.map(c => c.textContent).join('');
    },
    set textContent(val) {
      for (const c of children) c.parentNode = null;
      children.length = 0;
      this._text = String(val ?? '');
    },
    get value() {
      if (this.tagName === 'SELECT') {
        const opts = children.filter(c => c.tagName === 'OPTION');
        const sel = opts.find(o => o.selected);
        return sel ? sel.value : (this._value || (opts[0]?.value ?? ''));
      }
      return this._value;
    },
    set value(val) {
      const str = String(val ?? '');
      this._value = str;
      if (this.tagName === 'SELECT') {
        for (const opt of children) {
          if (opt.tagName === 'OPTION') opt.selected = opt.value === str;
        }
      }
    },
    setAttribute(k, v) {
      const str = String(v);
      this.attributes.set(k, str);
      if (k === 'class') this.className = str;
      if (k === 'value') this._value = str;
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[key] = str;
      }
    },
    getAttribute(k) {
      if (this.attributes.has(k)) return this.attributes.get(k);
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (key in this.dataset) return String(this.dataset[key]);
      }
      return null;
    },
    hasAttribute(k) {
      return this.attributes.has(k);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = { currentTarget: el, target: el, preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(listeners.get(event.type) ?? [])]) fn(evt);
    },
    click() {
      if (typeof el.onclick === 'function') el.onclick({ currentTarget: el, target: el });
      el.dispatchEvent({ type: 'click' });
    },
    focus() {
      if (docRef) docRef.activeElement = el;
    },
    appendChild(node) {
      if (node && typeof node === 'object') {
        node.parentNode = el;
        children.push(node);
        if (el.tagName === 'SELECT' && node.selected) el._value = node.value;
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
    querySelectorAll(selector) {
      const parts = selector.split(',').map(s => s.trim());
      const matches = node => parts.some(p => {
        if (p.startsWith('style[')) {
          const attr = p.slice(6, -1);
          return node.tagName === 'STYLE' && node.attributes?.has(attr);
        }
        if (p.startsWith('[') && p.endsWith(']')) {
          const inner = p.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq < 0) return node.getAttribute(inner) !== null;
          const key = inner.slice(0, eq);
          const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
          return node.getAttribute(key) === val;
        }
        if (p.startsWith('#')) return node.id === p.slice(1);
        if (p.startsWith('.')) return node.classList.contains(p.slice(1));
        return node.tagName === p.toUpperCase();
      });
      const out = [];
      const walk = node => {
        for (const c of node.children ?? []) {
          if (matches(c)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] ?? null;
    },
  };
  return el;
}

function installDom(t) {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const docListeners = new Map();
  const doc = {
    hidden: false,
    head: null,
    body: null,
    documentElement: null,
    activeElement: null,
    getElementById() { return null; },
    createElement(tag) { return createMockElement(tag, doc); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const fn of [...(docListeners.get(evt.type) ?? [])]) fn(evt);
    },
  };
  doc.documentElement = createMockElement('html', doc);
  doc.head = createMockElement('head', doc);
  doc.body = createMockElement('body', doc);
  doc.documentElement.append(doc.head, doc.body);

  globalThis.Option = function Option(text, value) {
    const opt = createMockElement('option', doc);
    opt.textContent = text;
    opt.value = value ?? text;
    return opt;
  };
  globalThis.document = doc;

  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  });
  return doc;
}

test('all TradingView indicator conditions and triggers produce valid openalgo-charts AlertInputs', () => {
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' };
  const source = { kind: 'indicator', instanceId: 'macd-1', plotKey: 'macd', value: 12 };

  for (const cond of CONDITION_OPTIONS.filter(c => c.value !== 'timeReach')) {
    for (const trig of TRIGGER_OPTIONS) {
      const input = buildAlertInput(
        {
          condition: cond.value,
          value: 10,
          upperValue: 25,
          delta: 3.5,
          trigger: trig.value,
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
          title: `테스트 ${cond.value}`,
          message: '알림 메시지',
        },
        source,
      );
      assert.equal(input.payload.uiCondition, cond.value);
      assert.equal(input.payload.trigger, trig.value);
      if (cond.needsDelta) assert.equal(input.payload.delta, 3.5);
      const parsed = parseAlertsDocument([{ id: `id-${cond.value}-${trig.value}`, scope, ...input }]);
      assert.equal(parsed.alerts.length, 1);
    }
  }
});

test('buildAlertInput and dialog validate range order, positive delta, and custom expiration', t => {
  const doc = installDom(t);
  const source = { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 50, title: 'RSI(14)' };

  assert.throws(
    () => buildAlertInput({ condition: 'enteringRange', value: 70, upperValue: 30 }, source),
    /상한 값은 하한 값보다 크거나 같아야/,
  );
  assert.throws(
    () => buildAlertInput({ condition: 'movingUpPct', value: 50, delta: 0 }, source),
    /변동률\(%\)/,
  );
  assert.throws(
    () => buildAlertInput({ condition: 'movingDown', value: 50, delta: -2 }, source),
    /변동폭은 0보다 큰/,
  );

  let saveCount = 0;
  const handle = openAlertDialog({
    doc,
    source,
    autoSave: false,
    onSave() { saveCount += 1; },
  });
  t.after(() => handle.destroy());

  const expirySelect = handle.element.querySelector('[data-iad-expiry]');
  const customInput = handle.element.querySelector('[data-iad-expiry-custom]');
  const saveBtn = handle.element.querySelector('[data-iad-save]');
  const errorBox = handle.element.querySelector('[role="alert"]');

  // Empty custom expiry is rejected
  expirySelect.value = 'custom';
  expirySelect.dispatchEvent({ type: 'change' });
  customInput.value = '';
  saveBtn.click();
  assert.equal(errorBox.hidden, false);
  assert.match(errorBox.textContent, /만료 시각을 올바르게/);
  assert.equal(saveCount, 0);

  // Past custom expiry is rejected
  customInput.value = '2020-01-01T00:00';
  saveBtn.click();
  assert.equal(errorBox.hidden, false);
  assert.match(errorBox.textContent, /현재 시각 이후/);
  assert.equal(saveCount, 0);

  // Future custom expiry succeeds
  const future = new Date(Date.now() + 7200 * 1000).toISOString().slice(0, 16);
  customInput.value = future;
  saveBtn.click();
  assert.equal(saveCount, 1);
});

test('indicator More -> Add Alert pre-selects indicator & plot and supports plot/indicator switching', t => {
  const doc = installDom(t);
  const widget = {
    chart: {
      indicators: () => [
        {
          id: 'macd-1',
          indicatorId: 'macd',
          name: 'MACD(12,26,9)',
          plots: [
            { key: 'macd', title: 'MACD', lastValue: 1.25 },
            { key: 'signal', title: 'Signal', lastValue: 0.85 },
            { key: 'histogram', title: 'Histogram', lastValue: 0.4 },
          ],
        },
        {
          id: 'rsi-1',
          indicatorId: 'rsi',
          name: 'RSI(14)',
          plots: [{ key: 'rsi', title: 'RSI', lastValue: 62.4 }],
        },
      ],
    },
  };

  const choices = resolveIndicatorChoices(widget, { kind: 'indicator', instanceId: 'macd-1', plotKey: 'signal' });
  assert.equal(choices.length, 2);
  assert.equal(choices[0].plots.length, 3);

  let saved = null;
  const handle = openAlertDialog({
    doc,
    widget,
    source: { kind: 'indicator', instanceId: 'macd-1', plotKey: 'signal', value: 0.85, title: 'MACD(12,26,9)' },
    autoSave: false,
    onSave(input) { saved = input; },
  });
  t.after(() => handle.destroy());

  const indSelect = handle.element.querySelector('[data-iad-indicator]');
  const plotSelect = handle.element.querySelector('[data-iad-plot]');
  const valueInput = handle.element.querySelector('[data-iad-value]');

  assert.equal(indSelect.value, 'macd-1');
  assert.equal(plotSelect.value, 'signal');
  assert.equal(valueInput.value, '0.85');

  // Switch plot from signal -> histogram updates value automatically
  plotSelect.value = 'histogram';
  plotSelect.dispatchEvent({ type: 'change' });
  assert.equal(valueInput.value, '0.4');

  // Switch indicator from macd-1 -> rsi-1 repopulates plots and updates value
  indSelect.value = 'rsi-1';
  indSelect.dispatchEvent({ type: 'change' });
  assert.equal(plotSelect.value, 'rsi');
  assert.equal(valueInput.value, '62.4');

  handle.element.querySelector('[data-iad-save]').click();
  assert.equal(saved.source.instanceId, 'rsi-1');
  assert.equal(saved.source.plotKey, 'rsi');
  assert.equal(saved.source.value, 62.4);
});

test('save -> list -> edit (clear expiry/message & re-arm expired) -> pause/resume -> filter -> delete lifecycle', async t => {
  const doc = installDom(t);
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
  });

  const snapshot = {
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'spot/BTCUSDT/5m/ind-1',
        alert: {
          id: 'ind-1',
          title: 'RSI 과매수',
          message: '기존 메시지',
          state: 'expired',
          condition: 'crossingUp',
          policy: 'onTouch',
          repeat: 'once',
          cooldownSeconds: 0,
          expiresAt: 1700000000,
          scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'indicator', instanceId: 'rsi-inst', plotKey: 'rsi', value: 70 },
          payload: { uiCondition: 'crossingUp', trigger: 'once' },
        },
        status: { checked: true },
      },
      {
        key: 'spot/BTCUSDT/5m/and-1',
        managed: 'compound',
        alert: {
          id: 'and-1',
          title: '복합 조건',
          state: 'armed',
          repeat: 'everyTime',
          scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' },
          source: { kind: 'compound' },
        },
        status: { checked: true },
      },
    ],
    history: [],
  };

  const mutations = [];
  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = async cmd => {
    mutations.push(structuredClone(cmd));
    if (cmd.action === 'edit') {
      const idx = snapshot.rules.findIndex(r => r.key === cmd.key);
      if (idx >= 0) snapshot.rules[idx] = { ...snapshot.rules[idx], alert: cmd.alert };
    } else if (cmd.action === 'toggle') {
      const target = snapshot.rules.find(r => r.key === cmd.key);
      if (target) target.alert.state = cmd.enabled ? 'armed' : 'disabled';
    } else if (cmd.action === 'remove') {
      snapshot.rules = snapshot.rules.filter(r => r.key !== cmd.key);
    }
    return { snapshot: structuredClone(snapshot) };
  };

  const chartListeners = new Map();
  const widget = {
    exchange: () => 'spot',
    symbol: () => 'BTCUSDT',
    interval: () => '5m',
    alerts: { list: () => [], setPaused() {}, add() {}, update() {}, remove() {} },
    series: { getData: () => [{ time: 1000, close: 90000 }, { time: 1300, close: 91000 }], priceScale: () => ({ options: { mode: 'normal' } }) },
    chart: {
      on(ev, fn) {
        if (!chartListeners.has(ev)) chartListeners.set(ev, new Set());
        chartListeners.get(ev).add(fn);
        return () => chartListeners.get(ev)?.delete(fn);
      },
      off(ev, fn) { chartListeners.get(ev)?.delete(fn); },
      emit(ev, payload) { for (const fn of chartListeners.get(ev) ?? []) fn(payload); },
      seriesTransform: () => null,
      indicators: () => [{ id: 'rsi-inst', indicatorId: 'rsi', name: 'RSI(14)', settings: () => ({ length: 14 }), plots: [{ key: 'rsi', title: 'RSI', lastValue: 68 }] }],
    },
  };

  const panel = doc.createElement('section');
  doc.body.appendChild(panel);
  const handle = mountAlerts(widget, { container: panel });
  t.after(() => handle.destroy());
  await new Promise(r => setTimeout(r, 0));

  const rulesList = panel.querySelector('[data-alerts-list]');
  assert.equal(rulesList.children.length, 2);

  // Compound (managed) rule must NOT have an '편집' button
  const compoundButtons = rulesList.children[1].querySelectorAll('button').map(b => b.textContent);
  assert.ok(!compoundButtons.includes('편집'), 'managed compound rule should not render edit button');

  // Filter bar works
  const armedFilter = panel.querySelector('[data-alerts-filter="armed"]');
  assert.ok(armedFilter);
  armedFilter.click();
  assert.equal(rulesList.children.length, 1);
  panel.querySelector('[data-alerts-filter="all"]').click();
  assert.equal(rulesList.children.length, 2);

  // Edit expired indicator alert: clear expiry ('none') & message (''), verify save button says '저장'
  const editBtn = rulesList.children[0].querySelectorAll('button').find(b => b.textContent === '편집');
  editBtn.click();
  const dialog = doc.body.querySelector('.iad-dialog');
  assert.ok(dialog);
  assert.equal(dialog.querySelector('[data-iad-save]').textContent, '저장');

  const expirySelect = dialog.querySelector('[data-iad-expiry]');
  expirySelect.value = 'none';
  expirySelect.dispatchEvent({ type: 'change' });
  dialog.querySelector('[data-iad-message]').value = '';
  dialog.querySelector('[data-iad-value]').value = '75';
  dialog.querySelector('[data-iad-save]').click();
  await new Promise(r => setTimeout(r, 0));

  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'edit');
  assert.equal(mutations[0].alert.state, 'armed', 'clearing expiry on expired alert should re-arm it');
  assert.equal('expiresAt' in mutations[0].alert, false, 'cleared expiresAt must be deleted');
  assert.equal('message' in mutations[0].alert, false, 'cleared message must be deleted');
  assert.equal(mutations[0].alert.source.value, 75);
  assert.deepEqual(mutations[0].study, { id: 'rsi', settings: { length: 14 } });

  // Pause (끄기) -> Delete (삭제)
  const toggleBtn = rulesList.children[0].querySelectorAll('button')[0];
  assert.equal(toggleBtn.textContent, '끄기');
  toggleBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(mutations[1].action, 'toggle');
  assert.equal(mutations[1].enabled, false);

  const deleteBtn = rulesList.children[0].querySelectorAll('button')[1];
  deleteBtn.click();
  await new Promise(r => setTimeout(r, 0));
  assert.equal(mutations[2].action, 'remove');
  assert.equal(rulesList.children.length, 1);

  // alert:updated changing BOTH state and condition must send action='edit', not 'toggle'
  widget.chart.emit('alert:updated', {
    alert: {
      ...snapshot.rules[0].alert,
      id: 'ind-1',
      state: 'disabled',
      condition: 'lessThan',
      source: { kind: 'indicator', instanceId: 'rsi-inst', plotKey: 'rsi', value: 30 },
    },
  });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(mutations[3].action, 'create'); // ind-1 was removed above, so treated as create rather than toggle
});
