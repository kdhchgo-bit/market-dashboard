import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import {
  attachDrawingAlerts,
  openDrawingAlertDialog,
  getDrawingAlertBadgeMap,
  DRAWING_ALERT_TRANSLATIONS,
} from '../src/drawing-alerts.js';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';

const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
const makeBar = (time, close, { open = close, high = close, low = close, volume = 10 } = {}) => ({
  time,
  open,
  high,
  low,
  close,
  volume,
});

function createMockEl(tagName, ownerDocument) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    ownerDocument,
    parentNode: null,
    id: '',
    type: '',
    className: '',
    title: '',
    hidden: false,
    disabled: false,
    checked: false,
    value: '',
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    children,
    clientWidth: 800,
    clientHeight: 400,
    classList: {
      add(...cls) {
        const cur = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        for (const c of cls) cur.add(c);
        el.className = [...cur].join(' ');
      },
      remove(...cls) {
        const cur = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        for (const c of cls) cur.delete(c);
        el.className = [...cur].join(' ');
      },
      contains(c) {
        return String(el.className || '').split(/\s+/).includes(c);
      },
    },
    get isConnected() {
      return this.parentNode !== null;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') this.appendChild(n);
      }
    },
    replaceChildren(...nodes) {
      for (const c of children) c.parentNode = null;
      children.length = 0;
      this.append(...nodes);
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx < 0) children.push(child);
      else children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) {
        children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    querySelectorAll(selector) {
      const parts = selector.split(',').map(s => s.trim());
      const matches = node => parts.some(p => {
        if (p.startsWith('.')) return node.classList.contains(p.slice(1));
        if (p.startsWith('#')) return node.id === p.slice(1);
        const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p);
        if (attrMatch) {
          const [, key, val] = attrMatch;
          const actual = key.startsWith('data-')
            ? (node.getAttribute(key) ?? node.dataset?.[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())])
            : node.getAttribute(key);
          return val === undefined ? actual !== null && actual !== undefined : String(actual) === val;
        }
        return node.tagName === p.toUpperCase();
      });
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (matches(c)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
  };
  return el;
}

function installMockDoc(t) {
  const prevDoc = globalThis.document;
  const doc = {
    hidden: false,
    head: null,
    body: null,
    createElement(tag) {
      return createMockEl(tag, doc);
    },
    getElementById(id) {
      const find = node => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(doc.head) ?? find(doc.body);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.head = createMockEl('head', doc);
  doc.body = createMockEl('body', doc);
  globalThis.document = doc;
  t.after(() => { globalThis.document = prevDoc; });
  return doc;
}

test('R04 E2E: trend-line, ray, vertical-line alerts save -> list -> trigger (fake bars) -> badge update', async t => {
  const doc = installMockDoc(t);
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-r04-e2e-'));
  const file = join(dir, 'alerts.json');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const notifications = [];
  let bars = [
    makeBar(1000, 100),
    makeBar(1440, 135),
    makeBar(1500, 140),
  ];

  const monitor = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60_000, {
    notify: payload => notifications.push(payload),
  });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: true, desktop: true });

  const drawings = new Map([
    [
      'tl-e2e',
      {
        id: 'tl-e2e',
        tool: 'trend-line',
        paneIndex: 0,
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 200 },
        ],
      },
    ],
    [
      'ray-e2e',
      {
        id: 'ray-e2e',
        tool: 'ray',
        paneIndex: 0,
        points: [
          { time: 1000, price: 100 },
          { time: 2000, price: 120 },
        ],
      },
    ],
    [
      'vl-e2e',
      {
        id: 'vl-e2e',
        tool: 'vertical-line',
        paneIndex: 0,
        points: [{ time: 3000, price: 0 }],
      },
    ],
  ]);

  const bus = new EventEmitter();
  const root = doc.createElement('div');
  const chartHost = doc.createElement('div');
  root.appendChild(chartHost);
  doc.body.appendChild(root);

  const widget = {
    root,
    exchange: () => scope.exchange,
    symbol: () => scope.symbol,
    interval: () => scope.interval,
    chart: {
      _container: chartHost,
      on: (ev, fn) => { bus.on(ev, fn); return () => bus.off(ev, fn); },
      timeToCoordinate: time => Math.round((time - 1000) / 5),
    },
    series: {
      getData: () => bars,
      priceToCoordinate: price => Math.round(300 - price),
    },
    draw: {
      get: id => drawings.get(id),
      selection: () => [],
      screenPoints: id => {
        if (id === 'tl-e2e') return [{ x: 100, y: 200 }, { x: 250, y: 120 }];
        if (id === 'ray-e2e') return [{ x: 100, y: 200 }, { x: 260, y: 180 }];
        if (id === 'vl-e2e') return [{ x: 400, y: 100 }];
        return [];
      },
    },
  };

  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
  });
  deskClient.getAlerts = async () => monitor.snapshot();
  deskClient.mutateAlerts = async payload => monitor.change(payload);

  const attached = attachDrawingAlerts(widget, {
    getRules: () => monitor.snapshot().rules,
    mutateAlerts: payload => monitor.change(payload),
    doc,
    container: chartHost,
  });
  t.after(() => attached.detach());

  // 1. Save trend-line, ray, vertical-line alerts via openDrawingAlertDialog -> monitor.mutate
  const cases = [
    {
      drawing: drawings.get('tl-e2e'),
      alertInput: {
        source: { kind: 'drawing', drawingId: 'tl-e2e', tool: 'trend-line' },
        condition: 'crossingUp',
        policy: 'onTouch',
        repeat: 'once',
        cooldownSeconds: 0,
        title: '추세선 상향 돌파',
        message: '추세선 돌파됨',
      },
    },
    {
      drawing: drawings.get('ray-e2e'),
      alertInput: {
        source: { kind: 'drawing', drawingId: 'ray-e2e', tool: 'ray' },
        condition: 'crossingUp',
        policy: 'onTouch',
        repeat: 'once',
        cooldownSeconds: 0,
        title: '반직선 상향 돌파',
        message: '반직선 돌파됨',
      },
    },
    {
      drawing: drawings.get('vl-e2e'),
      alertInput: {
        source: { kind: 'drawing', drawingId: 'vl-e2e', tool: 'vertical-line' },
        condition: 'crossingUp',
        policy: 'onTouch',
        repeat: 'once',
        cooldownSeconds: 0,
        title: '수직선 시각 도달',
        message: '목표 시각 도달',
        payload: { trigger: 'once', uiCondition: 'timeReach', targetTime: 3000 },
      },
    },
  ];

  for (const c of cases) {
    let pendingSave = null;
    await openDrawingAlertDialog(c.drawing, {
      widget,
      autoSave: false,
      openDialog: opts => {
        pendingSave = opts.onSave(c.alertInput, undefined);
        return { ok: true };
      },
      onSave: (_input, _added, serverPayload) => monitor.change(serverPayload),
    });
    await pendingSave;
  }

  // 2. Verify saved rules appear in monitor snapshot & desk-alerts panel list
  const snapAfterSave = monitor.snapshot();
  assert.equal(snapAfterSave.rules.length, 3);

  const panel = doc.createElement('section');
  const alertsUi = mountAlerts(null, { container: panel });
  t.after(() => alertsUi.destroy());
  await alertsUi.refresh();

  const rulesList = panel.querySelector('[data-alerts-list]');
  assert.equal(rulesList.children.length, 3);
  const renderedTitles = rulesList.children.map(li => li.children[0].textContent);
  assert.ok(renderedTitles.includes('추세선 상향 돌파'));
  assert.ok(renderedTitles.includes('반직선 상향 돌파'));
  assert.ok(renderedTitles.includes('수직선 시각 도달'));

  // 3. Verify drawing alert badges show activeCount=1 for all 3 drawings
  attached.refreshBadges(snapAfterSave.rules);
  const badgesBefore = getDrawingAlertBadgeMap(snapAfterSave.rules);
  for (const id of ['tl-e2e', 'ray-e2e', 'vl-e2e']) {
    assert.deepEqual(badgesBefore.get(id), { count: 1, activeCount: 1 });
  }
  const badgeNodesBefore = chartHost.querySelectorAll('.md-drawing-alert-badge');
  assert.equal(badgeNodesBefore.length, 3);

  // 4. First poll seeds baseline (price 140 at t=1500 is below trend-line=150, above ray=110 -> let's seed ray below 110 first)
  bars = [
    makeBar(1000, 95),
    makeBar(1440, 102),
    makeBar(1500, 105), // at t=1500: trend-line=150 (below), ray=110 (below), vertical=3000 (not reached)
  ];
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0, 'baseline poll must not trigger');

  // 5. Feed fake bars that cross trend-line (t=1560: line=156, close=165), ray (t=2500: ray=130, close=135), and vertical-line (t=3000)
  bars = [
    makeBar(1000, 95),
    makeBar(1440, 102),
    makeBar(1500, 105),
    makeBar(1560, 165, { open: 105, high: 170, low: 105 }), // crosses trend-line (156) & ray (111.2)
    makeBar(2500, 138, { open: 125, high: 140, low: 125 }), // ray extrapolated = 130
    makeBar(3000, 142, { open: 138, high: 145, low: 138 }), // reaches vertical-line (t=3000)
  ];
  await monitor.poll();

  const snapAfterTrigger = monitor.snapshot();
  const triggeredTitles = snapAfterTrigger.history.map(h => h.title);
  assert.ok(triggeredTitles.includes('추세선 상향 돌파'), `expected trend-line trigger, got ${JSON.stringify(triggeredTitles)}`);
  assert.ok(triggeredTitles.includes('반직선 상향 돌파'), `expected ray trigger, got ${JSON.stringify(triggeredTitles)}`);
  assert.ok(triggeredTitles.includes('수직선 시각 도달'), `expected vertical-line trigger, got ${JSON.stringify(triggeredTitles)}`);
  assert.ok(notifications.length >= 1, 'notify should be called upon trigger');

  // 6. Refresh badges & panel after trigger: all 3 once-alerts transition to activeCount=0
  attached.refreshBadges(snapAfterTrigger.rules);
  const badgesAfter = getDrawingAlertBadgeMap(snapAfterTrigger.rules);
  for (const id of ['tl-e2e', 'ray-e2e', 'vl-e2e']) {
    assert.deepEqual(badgesAfter.get(id), { count: 1, activeCount: 0 });
  }
  await alertsUi.refresh();
  const historyList = panel.querySelector('[data-alerts-history]');
  assert.equal(historyList.children.length, 3);
});

test('R04: context menu suppresses duplicate entry when widget.alerts exists, and DRAWING_ALERT_TRANSLATIONS covers Korean UI labels', () => {
  const drawing = { id: 'tl-dup', tool: 'trend-line', paneIndex: 0, points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] };
  const widgetWithBuiltInAlerts = {
    alerts: { add() {} },
    draw: { get: id => (id === 'tl-dup' ? drawing : null) },
  };
  const attached = attachDrawingAlerts(widgetWithBuiltInAlerts, { getRules: () => [] });
  assert.deepEqual(attached.getContextMenuItems({ drawingId: 'tl-dup' }), []);
  attached.detach();

  const forced = attachDrawingAlerts(widgetWithBuiltInAlerts, { getRules: () => [], forceContextMenuItem: true });
  assert.equal(forced.getContextMenuItems({ drawingId: 'tl-dup' }).length, 1);
  forced.detach();

  for (const key of [
    'Create drawing alert...',
    'Drawing',
    'Level',
    'Compare with',
    'Name',
    'Repeat',
    'Cooldown (seconds)',
    'Expires',
    'Message',
    'Enabled',
    'Cancel',
    'Save',
    'Bar close evaluates confirmed values. Intrabar touch can fire on a wick that is absent from final history.',
  ]) {
    assert.equal(typeof DRAWING_ALERT_TRANSLATIONS[key], 'string', `missing translation for ${key}`);
    assert.ok(DRAWING_ALERT_TRANSLATIONS[key].length > 0);
  }
});
