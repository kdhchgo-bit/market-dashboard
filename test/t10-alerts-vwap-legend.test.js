import test from 'node:test';
import assert from 'node:assert/strict';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';
import {
  DRAWING_ALERT_TRANSLATIONS,
  localizeAlertEditorDom,
} from '../src/drawing-alerts.js';
import {
  attachIndicatorExchangeTimezone,
  resolveIndicatorExchangeTimezone,
} from '../src/indicator-timezone.js';
import { mountIndicatorLegend } from '../src/indicator-legend.js';
import { VWAP } from 'openalgo-charts/indicators';

function createFakeEl(tag, { className = '', text = '', rect = null } = {}) {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    className,
    classList: {
      contains: cls => String(el.className).split(/\s+/).includes(cls),
      add: (...cls) => {
        const set = new Set(String(el.className).split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        el.className = [...set].join(' ');
      },
      remove: (...cls) => {
        const drop = new Set(cls);
        el.className = String(el.className).split(/\s+/).filter(c => c && !drop.has(c)).join(' ');
      },
    },
    dataset: {},
    style: {},
    title: '',
    children,
    options: [],
    value: '',
    disabled: false,
    hidden: false,
    checked: false,
    selectedIndex: 0,
    parentNode: null,
    parentElement: null,
    _text: text,
    get textContent() {
      return this._text + children.map(c => c.textContent).join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      children.length = 0;
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') {
          this._text += n;
        } else {
          n.parentElement = this;
          n.parentNode = this;
          children.push(n);
          if (tag === 'select' && n.tagName === 'OPTION') this.options.push(n);
        }
      }
    },
    appendChild(n) { this.append(n); return n; },
    removeChild(n) {
      const i = children.indexOf(n);
      if (i >= 0) {
        children.splice(i, 1);
        n.parentElement = null;
        n.parentNode = null;
      }
      return n;
    },
    replaceChildren(...nodes) {
      this._text = '';
      children.length = 0;
      this.options.length = 0;
      this.append(...nodes);
    },
    add(opt) { this.append(opt); },
    after(node) { this._after = node; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      const e = evt || {};
      e.target ??= el;
      for (const fn of [...(listeners.get(e.type) ?? [])]) fn(e);
      return true;
    },
    click() {
      this.onclick?.();
      this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
    },
    contains(target) {
      if (target === el) return true;
      return children.some(c => c.contains?.(target));
    },
    focus() {},
    remove() {
      this.parentNode?.removeChild?.(this);
    },
    querySelectorAll(selector) {
      const sels = selector.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      const matches = (node, s) => {
        if (s.startsWith('.')) return node.classList.contains(s.slice(1));
        if (s.startsWith('[')) {
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
          if (!m) return false;
          const v = node.getAttribute(m[1]);
          return m[2] === undefined ? v !== null : v === m[2];
        }
        return node.tagName.toLowerCase() === s.toLowerCase();
      };
      const walk = node => {
        for (const c of node.children) {
          if (sels.some(s => matches(c, s))) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
  };
  if (rect) {
    el.getBoundingClientRect = () => ({ ...rect });
  }
  return el;
}

function makeFakeWidget({ symbol = 'BTCUSDT', exchange = 'crypto', interval = '5m', alertObj }) {
  let pausedFlag = false;
  const line = {
    _opts: { badge: 'Paused', leftLabel: `${alertObj.title} (upper)` },
    options() { return this._opts; },
    setOptions(next) { this._opts = next; },
  };
  const originalUpdate = function update(alert, _target, paused) {
    line._opts = {
      badge: paused ? 'Paused' : 'Alert',
      leftLabel: `${alert?.title ?? alertObj.title} (upper)`,
    };
  };
  const visuals = {
    _lines: new Map([[alertObj.id, { paneIndex: 0, lines: [line] }]]),
    update: originalUpdate,
  };
  const listArr = [alertObj];
  return {
    line,
    visuals,
    originalUpdate,
    get paused() { return pausedFlag; },
    widget: {
      symbol: () => symbol,
      exchange: () => exchange,
      interval: () => interval,
      chart: { on: () => () => {}, indicators: () => [] },
      alerts: {
        _visuals: visuals,
        setPaused(v) { pausedFlag = v; },
        list: () => listArr,
        update(id, patch) {
          const idx = listArr.findIndex(a => a.id === id);
          if (idx >= 0) listArr[idx] = { ...listArr[idx], ...patch };
        },
        add(a) { listArr.push(a); },
        remove(id) {
          const idx = listArr.findIndex(a => a.id === id);
          if (idx >= 0) listArr.splice(idx, 1);
        },
      },
    },
  };
}

test('T10-1: inactive split pane keeps Korean alert badge instead of reverting to Paused after focus switch', async () => {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const elements = new Map();
  const listEl = createFakeEl('ul');
  listEl.setAttribute('data-alerts-list', '');
  const historyEl = createFakeEl('ol');
  historyEl.setAttribute('data-alerts-history', '');
  const statusEl = createFakeEl('output');
  statusEl.setAttribute('data-alerts-status', '');
  const panelEl = createFakeEl('div');
  panelEl.append(statusEl, listEl, historyEl);
  elements.set('desk-alerts', panelEl);
  elements.set('alerts-list', listEl);
  elements.set('alerts-history', historyEl);
  elements.set('alerts-status', statusEl);

  globalThis.document = {
    getElementById: id => elements.get(id) ?? null,
    createElement: tag => createFakeEl(tag),
    querySelector: () => null,
    head: createFakeEl('head'),
    body: createFakeEl('body'),
  };
  globalThis.Option = function Option(text, value) {
    const o = createFakeEl('option', { text });
    o.value = value;
    return o;
  };

  const alertA = {
    id: 'a-pane1',
    title: 'BTC 돌파',
    state: 'armed',
    condition: 'crossingUp',
    policy: 'onBarClose',
    repeat: 'once',
    scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
    source: { kind: 'price', price: 90000 },
  };
  const alertB = {
    id: 'a-pane2',
    title: 'ETH 돌파',
    state: 'armed',
    condition: 'crossingUp',
    policy: 'onBarClose',
    repeat: 'once',
    scope: { exchange: 'crypto', symbol: 'ETHUSDT', interval: '5m' },
    source: { kind: 'price', price: 3000 },
  };
  const paneA = makeFakeWidget({ symbol: 'BTCUSDT', alertObj: alertA });
  const paneB = makeFakeWidget({ symbol: 'ETHUSDT', alertObj: alertB });

  let serverState = {
    enabled: true,
    desktop: false,
    rules: [
      { key: 'crypto/BTCUSDT/5m/a-pane1', alert: { ...alertA }, status: { checked: true } },
      { key: 'crypto/ETHUSDT/5m/a-pane2', alert: { ...alertB }, status: { checked: true } },
    ],
    history: [],
  };

  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  deskClient.getAlerts = async () => serverState;
  deskClient.mutateAlerts = async () => ({ snapshot: serverState });

  let active = paneA.widget;
  const handle = mountAlerts(() => active);
  try {
    await new Promise(r => setTimeout(r, 20));
    assert.equal(paneA.line.options().badge, '감시 중');

    // Switch active split pane to Pane B -> Pane A becomes inactive
    active = paneB.widget;
    handle.attachWidget(paneB.widget);
    assert.equal(paneB.line.options().badge, '감시 중');

    // Simulate redraw/visuals update on INACTIVE Pane A with paused=true
    paneA.visuals.update(alertA, { price: 90000 }, true);
    assert.equal(
      paneA.line.options().badge,
      '감시 중',
      'inactive split pane must NOT revert to English "Paused" badge',
    );
    assert.equal(paneA.line.options().leftLabel, 'BTC 돌파 (상한)');

    // Pause Pane A's alert on server while Pane B is active -> inactive Pane A badge updates too
    serverState = {
      ...serverState,
      rules: [
        { key: 'crypto/BTCUSDT/5m/a-pane1', alert: { ...alertA, state: 'disabled' }, status: { checked: true } },
        { key: 'crypto/ETHUSDT/5m/a-pane2', alert: { ...alertB }, status: { checked: true } },
      ],
    };
    await handle.refresh();
    assert.equal(paneA.line.options().badge, '꺼짐');
    assert.equal(paneB.line.options().badge, '감시 중');
  } finally {
    handle.destroy();
    // After full destroy, both visuals.update wrappers are cleanly restored
    assert.equal(paneA.visuals.update, paneA.originalUpdate);
    assert.equal(paneB.visuals.update, paneB.originalUpdate);
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  }
});

test('T10-2: alert create/list/pause/resume/delete/trigger wordings are localized and formatted cleanly', async () => {
  // 2a. .oac-alerts modal uses .oac-alert-context for count, Price summaries, and button aria-label/title
  const modal = createFakeEl('div', { className: 'oac-alerts' });
  const ctxCount = createFakeEl('span', { className: 'oac-alert-context', text: '2 alerts' });
  const summary = createFakeEl('div', {
    className: 'oac-alerts__summary',
    text: '가격 알림\nBTCUSDT / crypto / 5m\nPrice 64123.456789 to 65000.123456',
  });
  const toggleBtn = createFakeEl('button', { text: 'Enable' });
  toggleBtn.title = 'Edit the expiry before enabling this alert';
  toggleBtn.setAttribute('aria-label', 'Enable 가격 알림');
  modal.append(ctxCount, summary, toggleBtn);

  localizeAlertEditorDom(modal);

  assert.equal(ctxCount.textContent, '알림 2건');
  assert.ok(summary.textContent.includes('코인 선물'));
  assert.ok(summary.textContent.includes('가격 64123.46 ~ 65000.12'));
  assert.ok(!summary.textContent.includes('Price '));
  assert.equal(toggleBtn.textContent, '켜기');
  assert.equal(toggleBtn.title, '알림을 활성화하기 전에 만료 시각을 수정하세요');
  assert.equal(toggleBtn.getAttribute('aria-label'), '가격 알림 켜기');
  assert.equal(DRAWING_ALERT_TRANSLATIONS.Paused, '일시정지');

  // 2b. desk-alerts action-specific status messages & formatted trigger toast
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const elements = new Map();
  const listEl = createFakeEl('ul');
  listEl.setAttribute('data-alerts-list', '');
  const historyEl = createFakeEl('ol');
  historyEl.setAttribute('data-alerts-history', '');
  const statusEl = createFakeEl('output');
  statusEl.setAttribute('data-alerts-status', '');
  const panelEl = createFakeEl('div');
  panelEl.append(statusEl, listEl, historyEl);
  elements.set('desk-alerts', panelEl);
  elements.set('alerts-list', listEl);
  elements.set('alerts-history', historyEl);
  elements.set('alerts-status', statusEl);

  globalThis.document = {
    getElementById: id => elements.get(id) ?? null,
    createElement: tag => createFakeEl(tag),
    querySelector: () => null,
    head: createFakeEl('head'),
    body: createFakeEl('body'),
  };
  globalThis.Option = function Option(text, value) {
    const o = createFakeEl('option', { text });
    o.value = value;
    return o;
  };

  const alertObj = {
    id: 'a1',
    title: 'RSI 상향 돌파',
    state: 'armed',
    condition: 'crossingUp',
    policy: 'onBarClose',
    repeat: 'once',
    scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
    source: { kind: 'price', price: 90000 },
  };
  let serverState = {
    enabled: true,
    desktop: false,
    rules: [{ key: 'crypto/BTCUSDT/5m/a1', alert: { ...alertObj }, status: { checked: true } }],
    history: [],
  };

  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  deskClient.getAlerts = async () => serverState;
  deskClient.mutateAlerts = async (cmd) => {
    if (cmd.action === 'toggle') {
      serverState = {
        ...serverState,
        rules: [{
          ...serverState.rules[0],
          alert: { ...serverState.rules[0].alert, state: cmd.enabled ? 'armed' : 'disabled' },
        }],
      };
    } else if (cmd.action === 'remove') {
      serverState = { ...serverState, rules: [] };
    }
    return { snapshot: serverState };
  };

  const toasts = [];
  const pane = makeFakeWidget({ symbol: 'BTCUSDT', alertObj });
  const handle = mountAlerts(() => pane.widget, {
    onNotify: (msg, kind) => toasts.push({ msg, kind }),
  });

  try {
    await new Promise(r => setTimeout(r, 20));
    assert.ok(historyEl.textContent.includes('아직 발생한 알림이 없습니다.'));

    // Pause -> status says 일시정지
    const pauseBtn = listEl.children[0].querySelectorAll('button')[0];
    pauseBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(statusEl.textContent, '알림을 일시정지했습니다.');

    // Resume -> status says 재개
    const resumeBtn = listEl.children[0].querySelectorAll('button')[0];
    assert.equal(resumeBtn.textContent, '다시 켜기');
    resumeBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(statusEl.textContent, '알림 감시를 재개했습니다.');

    // Trigger event arrives -> formatted toast notification
    serverState = {
      ...serverState,
      history: [{
        at: Date.now(),
        exchange: 'crypto',
        symbol: 'BTCUSDT',
        interval: '5m',
        title: 'RSI 상향 돌파',
        value: 50.29349195730405,
        message: '매수 구간 진입',
      }],
    };
    await handle.refresh();
    assert.equal(toasts.length, 1);
    assert.ok(toasts[0].msg.includes('돌파'));
    assert.ok(toasts[0].msg.includes('50.2935'));
    assert.ok(!toasts[0].msg.includes('50.29349195730405'));
    assert.ok(toasts[0].msg.includes('매수 구간 진입'));
    assert.ok(historyEl.textContent.includes('발생값 50.2935'));

    // Delete -> status says 삭제
    const delBtn = listEl.children[0].querySelectorAll('button')[1];
    delBtn.click();
    await new Promise(r => setTimeout(r, 20));
    assert.equal(statusEl.textContent, '이 PC에 저장했습니다.');
  } finally {
    handle.destroy();
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
    globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  }
});

test('T10-3: VWAP session reset flushes immediately on addIndicator and stays UTC on KST display timezone', () => {
  assert.equal(resolveIndicatorExchangeTimezone('krx'), 'Asia/Seoul');
  assert.equal(resolveIndicatorExchangeTimezone('NASDAQ'), 'America/New_York');
  assert.equal(resolveIndicatorExchangeTimezone('upbit'), 'Etc/UTC');

  // 48h of 15m crypto bars starting 2026-01-10T00:00:00Z
  const startSec = Date.UTC(2026, 0, 10, 0, 0, 0) / 1000;
  const bars = [];
  for (let i = 0; i < 192; i += 1) {
    const p = 100 + i * 2;
    bars.push({ time: startSec + i * 900, open: p, high: p + 1, low: p - 1, close: p, volume: 10 });
  }

  let displayTz = 'Asia/Seoul';
  let invalidations = 0;
  let flushes = 0;
  const listeners = new Map();
  const instances = [];

  const chart = {
    timezone: () => displayTz,
    indicators: () => instances,
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
      return () => listeners.get(evt)?.delete(fn);
    },
    emit(evt, payload) {
      for (const fn of [...(listeners.get(evt) ?? [])]) fn(payload);
    },
    _studies: {
      _invalidateIndicators() {
        invalidations += 1;
      },
      _flushIndicators() {
        flushes += 1;
        for (const inst of instances) {
          inst._values = VWAP.calc(bars, inst._descriptorSettings());
        }
      },
    },
    addIndicator(_desc, settings = {}) {
      const inst = {
        id: 'vwap-1',
        indicatorId: 'vwap',
        _settings: { anchor: 'session', ...settings },
        _zoned: null,
        _values: null,
        _descriptorSettings() {
          return { ...this._settings, timezone: displayTz };
        },
        values() {
          return this._values;
        },
      };
      // Simulate openalgo-charts initial compute using displayTz (Asia/Seoul)
      inst._values = VWAP.calc(bars, inst._descriptorSettings());
      instances.push(inst);
      chart.emit('objects:change', {});
      return inst;
    },
  };

  const widget = {
    chart,
    exchange: () => 'crypto',
    on: () => () => {},
  };

  const tzCtrl = attachIndicatorExchangeTimezone(widget, {
    getMarket: () => widget.exchange(),
  });

  try {
    const inst = chart.addIndicator(VWAP, { anchor: 'session' });
    assert.ok(invalidations >= 1, 'should invalidate indicators');
    assert.ok(flushes >= 1, 'should flush indicators immediately so first render uses exchange timezone');

    const vwapArr = inst.values().vwap;
    const resetHoursUtc = [];
    for (let i = 1; i < bars.length; i += 1) {
      const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
      if (Math.abs(vwapArr[i] - tp) < 1e-9) {
        resetHoursUtc.push(new Date(bars[i].time * 1000).getUTCHours());
      }
    }
    assert.deepEqual(resetHoursUtc, [0], 'crypto VWAP must reset at 00:00 UTC (09:00 KST), not 15:00 UTC (00:00 KST)');

    // Changing chart display timezone must keep crypto VWAP at Etc/UTC
    displayTz = 'America/New_York';
    chart.emit('timezone:changed', { timezone: displayTz });
    assert.equal(inst._descriptorSettings().timezone, 'Etc/UTC');
  } finally {
    tzCtrl.destroy();
  }
});

test('T10-4: indicator legend More (⋯) menu portals and clamps inside small split panes without clipping', () => {
  const winListeners = new Map();
  const fakeWindow = {
    innerWidth: 360,
    innerHeight: 280,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  const docListeners = new Map();
  const body = createFakeEl('body');
  const head = createFakeEl('head');
  const doc = {
    defaultView: fakeWindow,
    head,
    body,
    documentElement: { clientWidth: 360, clientHeight: 280 },
    activeElement: null,
    createElement(tag) {
      const el = createFakeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const cellContainer = createFakeEl('div', { className: 'oac-grid__cell' });
  cellContainer.ownerDocument = doc;

  const vwapInst = {
    id: 'vwap-1',
    indicatorId: 'vwap',
    name: 'VWAP',
    settings: () => ({ anchor: 'session' }),
    values: () => ({ vwap: [91234.5] }),
    visible: () => true,
  };

  const widget = {
    exchange: () => 'crypto',
    interval: () => '5m',
    chart: {
      indicators: () => [vwapInst],
      on: () => () => {},
      moveIndicator() {},
      removeIndicator() {},
    },
    on: () => () => {},
  };

  const handle = mountIndicatorLegend(widget, {
    doc,
    container: cellContainer,
    modalContainer: body,
  });

  try {
    const moreBtn = handle.element.querySelector('.il-btn-more');
    assert.ok(moreBtn, 'More button must exist');

    // Case A: Small top-left split pane (narrow row near left edge, short height)
    moreBtn.getBoundingClientRect = () => ({ left: 44, right: 66, top: 48, bottom: 70, width: 22, height: 22 });
    moreBtn.click();

    const portalMenu = body.querySelector('.il-menu');
    assert.ok(portalMenu, 'menu must mount into portal container to avoid .oac-grid__cell overflow clipping');
    assert.ok(portalMenu.classList.contains('il-menu--portal'));
    const leftA = Number.parseInt(portalMenu.style.left, 10);
    const topA = Number.parseInt(portalMenu.style.top, 10);
    const maxHA = Number.parseInt(portalMenu.style.maxHeight, 10);
    assert.ok(leftA >= 8, `menu left (${leftA}) must not clip past left viewport edge`);
    assert.ok(leftA + 180 <= fakeWindow.innerWidth - 8, `menu right must fit inside 360px viewport (left=${leftA})`);
    assert.ok(topA >= 8 && topA <= fakeWindow.innerHeight - 16, `menu top (${topA}) must stay in viewport`);
    assert.equal(maxHA, fakeWindow.innerHeight - 16);

    // Toggle close
    moreBtn.click();
    assert.equal(body.querySelector('.il-menu'), null, 'menu must be removed from portal on close');

    // Case B: Bottom-right split pane near bottom edge -> menu flips upward
    fakeWindow.innerWidth = 800;
    fakeWindow.innerHeight = 740;
    moreBtn.getBoundingClientRect = () => ({ left: 600, right: 622, top: 680, bottom: 702, width: 22, height: 22 });
    moreBtn.click();

    const portalMenuB = body.querySelector('.il-menu');
    assert.ok(portalMenuB);
    const topB = Number.parseInt(portalMenuB.style.top, 10);
    assert.ok(topB < 680, `menu near bottom edge must flip upward (top=${topB}, anchor.top=680)`);
    assert.ok(topB >= 8, `flipped menu top (${topB}) must not clip past top edge`);
  } finally {
    handle.destroy();
  }
});
