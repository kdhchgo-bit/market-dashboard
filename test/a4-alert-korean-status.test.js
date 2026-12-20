import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAWING_ALERT_TRANSLATIONS,
  formatAlertNumber,
  getDrawingAlertBadgeMap,
  getDrawingAlertBadgeStats,
  localizeAlertDynamicText,
  localizeAlertEditorDom,
  localizeAlertExchange,
  localizeAlertIndicatorTitle,
  localizeAlertPlotKey,
} from '../src/drawing-alerts.js';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';
import {
  CONDITION_OPTIONS,
  mountIndicatorAlertDialog,
  resolveIndicatorChoices,
} from '../src/indicator-alert-dialog.js';
import { CHART_LABELS, translateChartLabel } from '../src/chart-workspace.js';

function createFakeEl(tag, { className = '', text = '' } = {}) {
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    nodeType: 1,
    className,
    classList: {
      contains: cls => String(el.className).split(/\s+/).includes(cls),
      add: (...cls) => { el.className = [el.className, ...cls].filter(Boolean).join(' '); },
    },
    dataset: {},
    style: {},
    children,
    options: [],
    value: '',
    disabled: false,
    hidden: false,
    checked: false,
    selectedIndex: 0,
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
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === 'string') {
          this._text += n;
        } else {
          n.parentElement = this;
          children.push(n);
          if (tag === 'select' && n.tagName === 'OPTION') this.options.push(n);
        }
      }
    },
    appendChild(n) { this.append(n); return n; },
    removeChild(n) {
      const i = children.indexOf(n);
      if (i >= 0) children.splice(i, 1);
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
    addEventListener() {},
    removeEventListener() {},
    focus() {},
    remove() {},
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
  return el;
}

test('A4-1: DRAWING_ALERT_TRANSLATIONS merged into CHART_LABELS and Close is context-aware', () => {
  const requiredKeys = [
    'Expires {time}',
    'Last fired {time}',
    'Expires ({zone})',
    'Above',
    'Below',
    'Input plot',
    'Cooldown (seconds)',
    'Message',
    'Name',
    'Length',
    'Timeframe',
    'Chart',
  ];
  for (const key of requiredKeys) {
    assert.ok(Object.hasOwn(DRAWING_ALERT_TRANSLATIONS, key), `missing in DRAWING_ALERT_TRANSLATIONS: ${key}`);
    assert.ok(Object.hasOwn(CHART_LABELS, key), `missing in CHART_LABELS: ${key}`);
    assert.equal(translateChartLabel(key, key), DRAWING_ALERT_TRANSLATIONS[key]);
  }

  // Close button remains 닫기, while indicator source option Close becomes 종가
  assert.equal(translateChartLabel('Close', 'Close'), '닫기');
  assert.equal(translateChartLabel('schema.indicator.ema.source.option.close', 'Close'), '종가');
  assert.equal(translateChartLabel('schema.indicator.sma.source.option.open', 'Open'), '시가');
  assert.equal(translateChartLabel('schema.indicator.sma.source.option.high', 'High'), '고가');
  assert.equal(translateChartLabel('schema.indicator.sma.source.option.low', 'Low'), '저가');
});

test('A4-2: alert helper formatters eliminate raw crypto, upperLevel, and 14-digit decimals', () => {
  assert.equal(localizeAlertExchange('crypto'), '코인 선물');
  assert.equal(localizeAlertExchange('spot'), '코인 현물');
  assert.equal(localizeAlertExchange('upbit'), '업비트');
  assert.equal(localizeAlertExchange('kr'), '국내 주식');
  assert.equal(localizeAlertExchange('us'), '미국 주식');

  assert.equal(localizeAlertPlotKey('upperLevel'), '상단선');
  assert.equal(localizeAlertPlotKey('lowerLevel'), '하단선');
  assert.equal(localizeAlertPlotKey('rsi'), 'RSI');

  assert.equal(formatAlertNumber(50.29349195730405), '50.2935');
  assert.equal(formatAlertNumber(70), '70');
  assert.equal(formatAlertNumber(64123.456789), '64123.46');
  assert.equal(formatAlertNumber(190900.000, { market: 'kr' }), '190900');

  assert.equal(localizeAlertDynamicText('Expires 2026-12-05 10:00'), '만료 2026-12-05 10:00');
  assert.equal(localizeAlertDynamicText('Last fired 2026-12-05 09:30'), '최근 발동 2026-12-05 09:30');
  assert.equal(localizeAlertDynamicText('Expires (Asia/Seoul)'), '만료 시각 (Asia/Seoul)');
  assert.equal(localizeAlertDynamicText('60s cooldown'), '60초 대기');
  assert.equal(localizeAlertDynamicText('2 alerts'), '알림 2건');
});

test('A4-3: localizeAlertEditorDom removes Alerts are paused and localizes .oac-alerts rows', () => {
  const modal = createFakeEl('div', { className: 'oac-alerts' });
  const count = createFakeEl('span', { className: 'oac-alerts__count', text: '2 alerts' });
  const summary = createFakeEl('div', {
    className: 'oac-alerts__summary',
    text: 'RSI 알림\nBTCUSDT / crypto / 5m\nAbove upperLevel 50.29349195730405 (upper)',
  });
  const status = createFakeEl('div', {
    className: 'oac-alerts__status',
    text: 'Active / Bar close / Once / 60s cooldown / Expires 2026-12-05 12:00 / Last fired 2026-12-05 11:00 / Alerts are paused',
  });
  modal.append(count, summary, status);

  localizeAlertEditorDom(modal);

  assert.equal(count.textContent, '알림 2건');
  assert.ok(!status.textContent.includes('Alerts are paused'));
  assert.ok(!status.textContent.includes('Active'));
  assert.ok(!status.textContent.includes('Expires '));
  assert.ok(!status.textContent.includes('Last fired '));
  assert.ok(status.textContent.includes('감시 중'));
  assert.ok(status.textContent.includes('봉 마감'));
  assert.ok(status.textContent.includes('만료 2026-12-05 12:00'));
  assert.ok(status.textContent.includes('최근 발동 2026-12-05 11:00'));

  assert.ok(!summary.textContent.includes('crypto'));
  assert.ok(!summary.textContent.includes('Above'));
  assert.ok(!summary.textContent.includes('upperLevel'));
  assert.ok(!summary.textContent.includes('(upper)'));
  assert.ok(!summary.textContent.includes('50.29349195730405'));
  assert.ok(summary.textContent.includes('코인 선물'));
  assert.ok(summary.textContent.includes('초과'));
  assert.ok(summary.textContent.includes('상단선'));
  assert.ok(summary.textContent.includes('50.2935'));
  assert.ok(summary.textContent.includes('(상한)'));
});

test('A4-4: desk-alerts replaces Paused and (upper)/(lower) on chart alert lines while keeping setPaused(true)', async () => {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  const prevWindow = globalThis.window;
  const elements = new Map();
  const listEl = createFakeEl('ul');
  listEl.setAttribute('data-alerts-list', '');
  const historyEl = createFakeEl('ul');
  historyEl.setAttribute('data-alerts-history', '');
  const panelEl = createFakeEl('div');
  panelEl.append(listEl, historyEl);
  const createBtn = createFakeEl('button');
  elements.set('alerts-list', listEl);
  elements.set('alerts-history', historyEl);
  elements.set('desk-alerts', panelEl);
  elements.set('alert-create', createBtn);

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

  try {
    let pausedFlag = false;
    const lineA = {
      _opts: { badge: 'Paused', leftLabel: 'RSI 범위 (upperLevel) (lower)' },
      options() { return this._opts; },
      setOptions(next) { this._opts = next; },
    };
    const lineB = {
      _opts: { badge: 'Paused', leftLabel: 'RSI 범위 (upperLevel) (upper)' },
      options() { return this._opts; },
      setOptions(next) { this._opts = next; },
    };
    const visuals = {
      _lines: new Map([['a1', { paneIndex: 0, lines: [lineA, lineB] }]]),
      update(alert, target, paused) {
        lineA._opts = { badge: paused ? 'Paused' : 'Alert', leftLabel: `${alert.title} (upperLevel) (lower)` };
        lineB._opts = { badge: paused ? 'Paused' : 'Alert', leftLabel: `${alert.title} (upperLevel) (upper)` };
      },
    };
    const alertObj = {
      id: 'a1',
      title: 'RSI 범위',
      state: 'armed',
      condition: 'enteringRange',
      policy: 'onBarClose',
      repeat: 'once',
      scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '5m' },
      source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'upperLevel', value: 50.29349195730405, upperValue: 70.123456789 },
    };
    const widget = {
      symbol: () => 'BTCUSDT',
      exchange: () => 'crypto',
      interval: () => '5m',
      chart: { on: () => () => {}, indicators: () => [] },
      alerts: {
        _visuals: visuals,
        setPaused(v) { pausedFlag = v; },
        list: () => [alertObj],
        update() {},
        add() {},
        remove() {},
      },
    };

    const serverState = {
      enabled: true,
      desktop: false,
      rules: [{ key: 'crypto/BTCUSDT/5m/a1', alert: alertObj, status: { checked: true } }],
      history: [{
        at: Date.now(),
        exchange: 'crypto',
        symbol: 'BTCUSDT',
        interval: '5m',
        title: 'RSI 범위',
        value: 50.29349195730405,
      }],
    };

    const origGetAlerts = deskClient.getAlerts;
    const origMutateAlerts = deskClient.mutateAlerts;
    deskClient.getAlerts = async () => serverState;
    deskClient.mutateAlerts = async () => ({ snapshot: serverState });
    const handle = mountAlerts(widget);
    try {
    await new Promise(r => setTimeout(r, 20));

    // setPaused(true) must stay true (no double firing)
    assert.equal(pausedFlag, true);

    // Chart alert lines must NOT say Paused or (upper)/(lower) or (upperLevel)
    assert.equal(lineA.options().badge, '감시 중');
    assert.equal(lineB.options().badge, '감시 중');
    assert.equal(lineA.options().leftLabel, 'RSI 범위 (상단선) (하한)');
    assert.equal(lineB.options().leftLabel, 'RSI 범위 (상단선) (상한)');

    // Subsequent visuals.update(alert, target, true) re-applies Korean badge & labels
    visuals.update(alertObj, { price: 50, upperPrice: 70 }, true);
    assert.equal(lineA.options().badge, '감시 중');
    assert.equal(lineB.options().leftLabel, 'RSI 범위 (상단선) (상한)');

    // Panel list and history must not leak crypto, upperLevel, or 14-digit floats
    const listText = listEl.textContent;
    assert.ok(!listText.includes('crypto'), `raw crypto leaked: ${listText}`);
    assert.ok(!listText.includes('upperLevel'), `raw upperLevel leaked: ${listText}`);
    assert.ok(!listText.includes('50.29349195730405'), `raw float leaked: ${listText}`);
    assert.ok(listText.includes('코인 선물'));
    assert.ok(listText.includes('상단선'));
    assert.ok(listText.includes('50.2935~70.1235'));

    const histText = historyEl.textContent;
    assert.ok(!histText.includes('50.29349195730405'));
    assert.ok(histText.includes('50.2935'));

    } finally {
      handle.destroy();
      deskClient.getAlerts = origGetAlerts;
      deskClient.mutateAlerts = origMutateAlerts;
    }
  } finally {
    globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test('A4-5: indicator-alert-dialog localizes condition labels, indicator/plot titles, and rounds initial value', () => {
  for (const opt of CONDITION_OPTIONS) {
    assert.ok(!/[A-Za-z]/.test(opt.label), `English leaked in CONDITION_OPTIONS: ${opt.label}`);
  }
  const choices = resolveIndicatorChoices({
    chart: {
      indicators: () => [{
        id: 'bb-1',
        indicatorId: 'bb',
        name: 'Bollinger Bands',
        plots: [
          { key: 'upperLevel', title: 'upperLevel', lastValue: 50.29349195730405 },
          { key: 'lowerLevel', title: 'lowerLevel', lastValue: 40.123456789 },
        ],
      }],
    },
  });
  assert.equal(choices[0].plots[0].title, '상단선');
  assert.equal(choices[0].plots[1].title, '하단선');
  assert.ok(localizeAlertIndicatorTitle('rsi', 'RSI').includes('상대강도지수'));

  const doc = {
    createElement: tag => createFakeEl(tag),
    querySelector: () => null,
    head: createFakeEl('head'),
    body: createFakeEl('body'),
    addEventListener() {},
    removeEventListener() {},
  };
  const dlg = mountIndicatorAlertDialog({
    doc,
    widget: { exchange: () => 'crypto', symbol: () => 'BTCUSDT', chart: { indicators: () => [] } },
    source: { kind: 'indicator', instanceId: 'bb-1', plotKey: 'upperLevel', value: 50.29349195730405 },
  });
  const valInput = dlg.element.querySelector('[data-iad-value="true"]');
  assert.equal(valInput.value, '50.2935');
  assert.ok(!dlg.element.textContent.includes('upperLevel'));
  assert.ok(dlg.element.textContent.includes('상단선'));
  dlg.destroy();
});

test('A4-6: badge stats contract remains intact', () => {
  const rules = [
    { key: 'r1', alert: { state: 'triggered', source: { kind: 'drawing', drawingId: 'd1' } } },
  ];
  const stats = getDrawingAlertBadgeStats(rules).get('d1');
  assert.deepEqual({ ...stats }, { count: 1, activeCount: 0, triggeredCount: 1 });
  const mapEntry = getDrawingAlertBadgeMap(rules).get('d1');
  assert.deepEqual(mapEntry, { count: 1, activeCount: 0 });
  assert.equal(mapEntry.triggeredCount, 1);
});
