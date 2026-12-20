import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAlertsDocument } from 'openalgo-charts';
import {
  buildAlertInput,
  getConditionsForSource,
  mapConditionToEngine,
  mapTriggerToAlertFields,
  mountIndicatorAlertDialog,
  openAlertDialog,
  resolveExpiresAt,
} from '../src/indicator-alert-dialog.js';

function createFakeDom() {
  const docListeners = new Map();

  class FakeClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    _sync(str) {
      this._set = new Set(String(str || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      for (const t of tokens) if (t) this._set.add(t);
      this._el._className = [...this._set].join(' ');
    }
    remove(...tokens) {
      for (const t of tokens) this._set.delete(t);
      this._el._className = [...this._set].join(' ');
    }
    contains(t) {
      return this._set.has(t);
    }
  }

  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.classList = new FakeClassList(this);
      this._className = '';
      this._textContent = '';
      this.value = '';
      this.hidden = false;
      this.selected = false;
      this.focused = false;
    }
    get className() {
      return this._className;
    }
    set className(val) {
      this._className = String(val ?? '');
      this.classList._sync(this._className);
    }
    get textContent() {
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this.children = [];
    }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === 'class') this.className = str;
      if (name === 'value') this.value = str;
    }
    getAttribute(name) {
      if (name === 'class') return this._className;
      return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      if (this.tagName === 'SELECT' && child.selected) {
        this.value = child.value;
      }
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(event) {
      const evt = {
        target: this,
        currentTarget: this,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(this.listeners.get(evt.type) ?? [])]) {
        fn(evt);
      }
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this, currentTarget: this });
    }
    focus() {
      this.focused = true;
      doc.activeElement = this;
    }
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (matches(child, selector)) results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  function matches(el, selector) {
    if (selector.startsWith('style[')) {
      const attr = selector.slice(6, -1);
      return el.tagName === 'STYLE' && el.hasAttribute(attr);
    }
    if (selector.startsWith('[') && selector.endsWith(']')) {
      const inner = selector.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq < 0) return el.hasAttribute(inner);
      const key = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
      return el.getAttribute(key) === val;
    }
    if (selector.startsWith('.')) {
      return el.classList.contains(selector.slice(1));
    }
    return el.tagName === selector.toUpperCase();
  }

  const root = new FakeElement('html');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  root.appendChild(head);
  root.appendChild(body);

  const doc = {
    documentElement: root,
    head,
    body,
    activeElement: null,
    createElement(tag) {
      return new FakeElement(tag);
    },
    querySelector(selector) {
      return root.querySelector(selector);
    },
    querySelectorAll(selector) {
      return root.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const evt = {
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(docListeners.get(evt.type) ?? [])]) {
        fn(evt);
      }
    },
  };

  return doc;
}

test('getConditionsForSource filters conditions by indicator, drawing, and vertical-line', () => {
  const vlineConds = getConditionsForSource({ kind: 'drawing', drawingId: 'v1', tool: 'vertical-line' });
  assert.deepEqual(vlineConds.map((c) => c.value), ['timeReach']);

  const trendConds = getConditionsForSource({ kind: 'drawing', drawingId: 't1', tool: 'trend-line' });
  assert.ok(trendConds.some((c) => c.value === 'crossingUp'));
  assert.ok(trendConds.some((c) => c.value === 'exitingRange'));
  assert.ok(!trendConds.some((c) => c.value === 'timeReach'));
  assert.ok(!trendConds.some((c) => c.value === 'movingUp'));

  const indConds = getConditionsForSource({ kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 70 });
  assert.ok(indConds.some((c) => c.value === 'crossing'));
  assert.ok(indConds.some((c) => c.value === 'movingUpPct'));
  assert.ok(!indConds.some((c) => c.value === 'timeReach'));
});

test('mapTriggerToAlertFields maps all four trigger modes to policy, repeat, cooldownSeconds', () => {
  assert.deepEqual(mapTriggerToAlertFields('once'), {
    policy: 'onTouch',
    repeat: 'once',
    cooldownSeconds: 0,
  });
  assert.deepEqual(mapTriggerToAlertFields('perBar'), {
    policy: 'onTouch',
    repeat: 'everyTime',
    cooldownSeconds: 0,
  });
  assert.deepEqual(mapTriggerToAlertFields('onBarClose'), {
    policy: 'onBarClose',
    repeat: 'everyTime',
    cooldownSeconds: 0,
  });
  assert.deepEqual(mapTriggerToAlertFields('perMinute'), {
    policy: 'onTouch',
    repeat: 'everyTime',
    cooldownSeconds: 60,
  });
});

test('buildAlertInput produces AlertInput accepted by openalgo-charts parseAlertsDocument', () => {
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  const indAlert = buildAlertInput(
    {
      condition: 'exitingRange',
      value: 30,
      upperValue: 70,
      trigger: 'perMinute',
      expiresAt: 1800000000,
      title: 'RSI 범위 이탈',
      message: '과매수/과매도 구간 이탈',
    },
    { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 50 }
  );
  assert.equal(indAlert.condition, 'leavingRange');
  assert.equal(indAlert.source.value, 30);
  assert.equal(indAlert.source.upperValue, 70);
  assert.equal(indAlert.cooldownSeconds, 60);
  assert.equal(indAlert.payload.uiCondition, 'exitingRange');

  const parsedInd = parseAlertsDocument([{ id: 'a1', scope, ...indAlert }]);
  assert.equal(parsedInd.alerts.length, 1);
  assert.equal(parsedInd.alerts[0].cooldownSeconds, 60);

  const vlineAlert = buildAlertInput(
    { condition: 'timeReach', trigger: 'once', title: '시각 도달' },
    { kind: 'drawing', drawingId: 'v1', tool: 'vertical-line', time: 1700000600 }
  );
  assert.equal(vlineAlert.condition, mapConditionToEngine('timeReach'));
  assert.equal(vlineAlert.payload.targetTime, 1700000600);

  const parsedVline = parseAlertsDocument([{ id: 'v1', scope, ...vlineAlert }]);
  assert.equal(parsedVline.alerts[0].source.drawingId, 'v1');
});

test('resolveExpiresAt computes preset offsets and custom ISO timestamps', () => {
  assert.equal(resolveExpiresAt('none', '', 1000), undefined);
  assert.equal(resolveExpiresAt('1h', '', 1000), 4600);
  assert.equal(resolveExpiresAt('1d', '', 1000), 87400);
  assert.equal(resolveExpiresAt('custom', '2026-12-01T00:00:00Z', 1000), 1796083200);
});

test('openAlertDialog mounts accessible modal, injects style once, and closes on Escape', () => {
  const doc = createFakeDom();
  let closeCalls = 0;

  const handle1 = openAlertDialog({
    doc,
    source: { kind: 'indicator', instanceId: 'ema-1', plotKey: 'ema', value: 100 },
    onClose: () => {
      closeCalls += 1;
    },
  });

  const dialog = handle1.element.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(doc.querySelectorAll('style[data-indicator-alert-dialog-style]').length, 1);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(closeCalls, 1);
  assert.equal(doc.body.children.length, 0);

  const handle2 = mountIndicatorAlertDialog({
    doc,
    source: { kind: 'indicator', instanceId: 'ema-1', plotKey: 'ema', value: 100 },
  });
  assert.equal(doc.querySelectorAll('style[data-indicator-alert-dialog-style]').length, 1);
  handle2.destroy();
  assert.equal(doc.body.children.length, 0);
});

test('openAlertDialog saves indicator range alert via widget.alerts.add and onSave', () => {
  const doc = createFakeDom();
  const added = [];
  let savedPayload = null;

  const widget = {
    alerts: {
      add(input) {
        added.push(input);
        return { id: 'created-1', ...input };
      },
    },
  };

  const handle = openAlertDialog({
    doc,
    widget,
    source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 50, title: 'RSI(14)' },
    onSave(alertInput, res) {
      savedPayload = { alertInput, res };
    },
  });

  const condSelect = handle.element.querySelector('[data-iad-condition]');
  const upperInput = handle.element.querySelector('[data-iad-upper]');
  const valueInput = handle.element.querySelector('[data-iad-value]');
  const perMinuteBtn = handle.element.querySelector('[data-iad-trigger="perMinute"]');
  const titleInput = handle.element.querySelector('[data-iad-title]');
  const msgInput = handle.element.querySelector('[data-iad-message]');
  const saveBtn = handle.element.querySelector('[data-iad-save]');

  // Initially crossing -> upperValue field is hidden
  assert.equal(upperInput.parentNode.hidden, true);

  condSelect.value = 'enteringRange';
  condSelect.dispatchEvent({ type: 'change' });
  assert.equal(upperInput.parentNode.hidden, false);

  valueInput.value = '30';
  upperInput.value = '70';
  perMinuteBtn.click();
  titleInput.value = 'RSI 채널 진입';
  msgInput.value = '30~70 진입';

  saveBtn.click();

  assert.equal(added.length, 1);
  assert.equal(added[0].condition, 'enteringRange');
  assert.equal(added[0].source.value, 30);
  assert.equal(added[0].source.upperValue, 70);
  assert.equal(added[0].cooldownSeconds, 60);
  assert.equal(added[0].title, 'RSI 채널 진입');
  assert.equal(added[0].message, '30~70 진입');
  assert.equal(savedPayload.res.id, 'created-1');
  assert.equal(doc.body.children.length, 0);
});

test('openAlertDialog enriches vertical-line and multi-level drawing sources', () => {
  const doc = createFakeDom();
  const added = [];
  const widget = {
    draw: {
      get(id) {
        if (id === 'v-1') return { id: 'v-1', tool: 'vertical-line', points: [{ time: 1700000900 }] };
        if (id === 'fib-1') return { id: 'fib-1', tool: 'fib-retracement', points: [{ time: 1, price: 100 }, { time: 2, price: 200 }] };
        return null;
      },
      alertInfo(id) {
        if (id === 'fib-1') {
          return {
            available: true,
            levels: [
              { id: '0.5', title: '50%' },
              { id: '0.618', title: '61.8%' },
            ],
          };
        }
        return null;
      },
    },
    alerts: {
      add(input) {
        added.push(input);
        return input;
      },
    },
  };

  const vHandle = openAlertDialog({
    doc,
    widget,
    source: { kind: 'drawing', drawingId: 'v-1' },
  });
  const vCond = vHandle.element.querySelector('[data-iad-condition]');
  assert.equal(vCond.value, 'timeReach');
  vHandle.element.querySelector('[data-iad-save]').click();
  assert.equal(added[0].source.drawingId, 'v-1');
  assert.equal(added[0].payload.targetTime, 1700000900);

  const fHandle = openAlertDialog({
    doc,
    widget,
    source: { kind: 'drawing', drawingId: 'fib-1' },
  });
  const levelSelect = fHandle.element.querySelector('[data-iad-level]');
  assert.ok(levelSelect);
  levelSelect.value = '0.618';
  fHandle.element.querySelector('[data-iad-save]').click();
  assert.equal(added[1].source.level, '0.618');
});

test('openAlertDialog keeps dialog open and displays error if widget.alerts.add throws', () => {
  const doc = createFakeDom();
  let closeCalled = false;
  const widget = {
    alerts: {
      add() {
        throw new Error('엔진 연결 실패');
      },
    },
  };

  const handle = openAlertDialog({
    doc,
    widget,
    source: { kind: 'indicator', instanceId: 'sma-1', plotKey: 'sma', value: 200 },
    onClose() {
      closeCalled = true;
    },
  });

  handle.element.querySelector('[data-iad-save]').click();
  const errorBox = handle.element.querySelector('[role="alert"]');
  assert.equal(errorBox.hidden, false);
  assert.equal(errorBox.textContent, '엔진 연결 실패');
  assert.equal(closeCalled, false);
  assert.equal(doc.body.children.length, 1);

  handle.destroy();
});
