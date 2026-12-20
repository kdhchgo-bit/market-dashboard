import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeDrawingBadgeAnchor,
  mountDrawingAlertBadges,
  syncDrawingAlertOnUpdate,
  handleDrawingAlertOnDelete,
  attachDrawingAlerts,
} from '../src/drawing-alerts.js';
import { createMonitor } from '../feeds/alerts.mjs';
import { findCompoundRulesForDrawing } from '../feeds/compound-alerts.mjs';

const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
const bar = (time, close = 100) => ({ time, open: close, high: close, low: close, close, volume: 10 });

function createMockElement(tagName, ownerDocument) {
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
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    children,
    clientWidth: 800,
    clientHeight: 400,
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
    dispatch(type, ev = {}) {
      const event = { stopPropagation() {}, preventDefault() {}, ...ev };
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    querySelector(selector) {
      const match = node => {
        if (selector.startsWith('.')) {
          const cls = selector.slice(1);
          return String(node.className || '').split(/\s+/).includes(cls);
        }
        const attrMatch = /^\[data-drawbar="([^"]+)"\]$/.exec(selector);
        if (attrMatch) return node.dataset?.drawbar === attrMatch[1];
        return false;
      };
      const walk = node => {
        for (const c of node.children) {
          if (match(c)) return c;
          const nested = walk(c);
          if (nested) return nested;
        }
        return null;
      };
      return walk(this);
    },
  };
  return el;
}

function createMockDoc() {
  const doc = {
    head: null,
    body: null,
    createElement(tag) {
      return createMockElement(tag, doc);
    },
    getElementById(id) {
      const search = node => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const c of node.children) {
          const found = search(c);
          if (found) return found;
        }
        return null;
      };
      return search(doc.head) ?? search(doc.body);
    },
  };
  doc.head = createMockElement('head', doc);
  doc.body = createMockElement('body', doc);
  return doc;
}

test('feeds/alerts.mjs accepts all 6 core price drawings + vertical-line and strictly rejects info-line, trend-angle, arrow', t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-t10-tools-'));
  const file = join(dir, 'alerts.json');
  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  const twoPt = [{ time: 1000, price: 100 }, { time: 1060, price: 110 }];
  const onePt = [{ time: 1000, price: 105 }];
  const threePt = [{ time: 1000, price: 100 }, { time: 1060, price: 110 }, { time: 1030, price: 120 }];

  const supportedCases = [
    { id: 'd-tl', tool: 'trend-line', points: twoPt, xs: [-1, 0] },
    { id: 'd-ray', tool: 'ray', points: twoPt, xs: [-1, 0] },
    { id: 'd-ext', tool: 'extended-line', points: twoPt, xs: [-1, 0] },
    { id: 'd-hl', tool: 'horizontal-line', points: onePt, xs: [0] },
    { id: 'd-hray', tool: 'horizontal-ray', points: onePt, xs: [0] },
    { id: 'd-ch', tool: 'parallel-channel', points: threePt, xs: [-1, 0, -0.5] },
  ];

  for (const c of supportedCases) {
    monitor.change({
      action: 'create',
      alert: { id: c.id, scope, source: { kind: 'drawing', drawingId: c.id }, condition: 'crossingUp', title: c.tool },
      geometry: { drawing: { id: c.id, tool: c.tool, points: c.points }, refTime: 1060, xs: c.xs, log: false },
    });
  }

  monitor.change({
    action: 'create',
    alert: { id: 'd-vl', scope, source: { kind: 'drawing', drawingId: 'd-vl' }, repeat: 'once', title: '수직선' },
    geometry: { drawing: { id: 'd-vl', tool: 'vertical-line', points: [{ time: 1700000600 }] } },
  });

  assert.equal(monitor.snapshot().rules.length, 7);

  // Excluded tools MUST be rejected on server even though trend-angle has alertValue
  for (const excluded of ['info-line', 'trend-angle', 'arrow']) {
    assert.throws(
      () => monitor.change({
        action: 'create',
        alert: { id: `ex-${excluded}`, scope, source: { kind: 'drawing', drawingId: `ex-${excluded}` }, condition: 'crossingUp', title: excluded },
        geometry: { drawing: { id: `ex-${excluded}`, tool: excluded, points: twoPt }, refTime: 1060, xs: [-1, 0], log: false },
      }),
      /지원하지 않습니다/,
    );
  }
});

test('feeds/alerts.mjs rejects persisted excluded drawing rules and supports vertical-line in compound alerts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-t10-compound-'));
  const file = join(dir, 'alerts.json');

  // 1. Corrupt/excluded persisted trend-angle rule triggers recovery
  writeFileSync(file, JSON.stringify({
    enabled: false,
    desktop: false,
    rules: [{
      key: 'spot/BTCUSDT/1m/bad-ta',
      alert: { id: 'bad-ta', scope, source: { kind: 'drawing', drawingId: 'bad-ta' }, state: 'armed' },
      geometry: { drawing: { id: 'bad-ta', tool: 'trend-angle', points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }, refTime: 200, xs: [-1, 0] },
    }],
    history: [],
  }), 'utf8');

  let monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.match(monitor.snapshot().recoveredFrom, /\.corrupt-/);
  assert.equal(monitor.snapshot().rules.length, 0);
  monitor.close();

  // 2. Vertical-line + price compound AND alert fires when both coincide on the same bar
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = Array.from({ length: 10 }, (_, i) => bar(now - (9 - i) * 60, 100));
  const notifications = [];
  monitor = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 3600000, {
    notify: ev => notifications.push(ev),
  });
  monitor.change({ action: 'settings', enabled: false, desktop: true });
  monitor.change({
    action: 'create',
    alert: { id: 'vl-cmp', scope, source: { kind: 'drawing', drawingId: 'vl-cmp' }, repeat: 'once', title: '수직선 시각' },
    geometry: { drawing: { id: 'vl-cmp', tool: 'vertical-line', points: [{ time: now + 60 }] } },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'px-cmp', scope, source: { kind: 'price', price: 105 }, condition: 'crossingUp', policy: 'onBarClose', repeat: 'everyTime', title: '105 돌파' },
  });
  monitor.change({
    action: 'combine',
    keys: ['spot/BTCUSDT/1m/vl-cmp', 'spot/BTCUSDT/1m/px-cmp'],
    repeat: 'once',
  });

  const compoundMatches = findCompoundRulesForDrawing(
    monitor.snapshot().rules.map(r => ({ ...r, parts: r.managed === 'compound' ? [{ alert: { source: { kind: 'drawing', drawingId: 'vl-cmp' } } }] : undefined })),
    'vl-cmp',
  );
  assert.equal(compoundMatches.length, 1);

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(r => setImmediate(r));
  assert.equal(notifications.length, 0);

  // Bar at now+60 crosses 105 AND reaches vertical-line targetTime; next bar closes now+60
  bars.push(bar(now + 60, 110));
  bars.push(bar(now + 120, 112));
  await monitor.poll();

  const compoundRule = monitor.snapshot().rules.find(r => r.managed === 'compound');
  assert.equal(compoundRule.alert.state, 'triggered');
  assert.equal(compoundRule.alert.lastTriggeredTime, now + 60);
});

test('computeDrawingBadgeAnchor and mountDrawingAlertBadges render clock badges and handle clicks', () => {
  const doc = createMockDoc();
  const chartHost = doc.createElement('div');
  chartHost.className = 'oac-chart';
  doc.body.appendChild(chartHost);

  const drawings = new Map([
    ['tl-1', { id: 'tl-1', tool: 'trend-line', points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
    ['vl-1', { id: 'vl-1', tool: 'vertical-line', points: [{ time: 150, price: 0 }] }],
    ['hidden-1', { id: 'hidden-1', tool: 'horizontal-line', visible: false, points: [{ time: 100, price: 50 }] }],
  ]);

  const screenCoords = new Map([
    ['tl-1', [{ x: 100, y: 200 }, { x: 300, y: 100 }]],
    ['vl-1', [{ x: 240, y: 200 }]],
    ['hidden-1', [{ x: 200, y: 150 }]],
  ]);

  const widget = {
    exchange: () => 'spot',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    draw: {
      get: id => drawings.get(id),
      screenPoints: id => screenCoords.get(id),
    },
  };

  assert.deepEqual(
    computeDrawingBadgeAnchor(drawings.get('tl-1'), { widget, chartWidth: 800, chartHeight: 400 }),
    { x: 200, y: 136 },
  );
  assert.deepEqual(
    computeDrawingBadgeAnchor(drawings.get('vl-1'), { widget, chartWidth: 800, chartHeight: 400 }),
    { x: 254, y: 20 },
  );
  assert.equal(computeDrawingBadgeAnchor(drawings.get('hidden-1'), { widget, chartWidth: 800, chartHeight: 400 }), null);

  let rules = [
    { key: 'r1', alert: { id: 'a1', state: 'armed', scope, source: { kind: 'drawing', drawingId: 'tl-1' } } },
    { key: 'r2', alert: { id: 'a2', state: 'disabled', scope, source: { kind: 'drawing', drawingId: 'tl-1' } } },
    { key: 'r3', alert: { id: 'a3', state: 'triggered', scope, source: { kind: 'drawing', drawingId: 'vl-1' } } },
    { key: 'r4', alert: { id: 'a4', state: 'armed', scope, source: { kind: 'drawing', drawingId: 'hidden-1' } } },
  ];

  const clicked = [];
  const overlay = mountDrawingAlertBadges(widget, {
    getRules: () => rules,
    container: chartHost,
    doc,
    onBadgeClick: (drawing, linked) => clicked.push({ id: drawing.id, count: linked.length }),
  });

  assert.ok(doc.getElementById('md-drawing-alert-badge-css'));
  assert.equal(overlay.element.children.length, 2);

  const tlBadge = overlay.element.children.find(c => c.dataset.drawingId === 'tl-1');
  assert.equal(tlBadge.dataset.active, 'true');
  assert.equal(tlBadge.dataset.count, '2');
  assert.match(tlBadge.innerHTML, /<svg/);
  assert.match(tlBadge.innerHTML, /md-drawing-alert-badge__count/);
  assert.equal(tlBadge.style.left, '200px');
  assert.equal(tlBadge.style.top, '136px');

  const vlBadge = overlay.element.children.find(c => c.dataset.drawingId === 'vl-1');
  assert.equal(vlBadge.dataset.active, 'false');
  assert.equal(vlBadge.dataset.count, '1');

  tlBadge.dispatch('click');
  assert.deepEqual(clicked, [{ id: 'tl-1', count: 2 }]);

  rules = [];
  overlay.refresh();
  assert.equal(overlay.element.children.length, 0);

  overlay.destroy();
  assert.equal(overlay.element.parentNode, null);
});

test('attachDrawingAlerts mounts toolbar button, supports openalgo-charts ContextMenuEvent, and notifies on move/delete', async () => {
  const doc = createMockDoc();
  const root = doc.createElement('div');
  const drawbar = doc.createElement('div');
  drawbar.className = 'oac-drawbar';
  const moreBtn = doc.createElement('button');
  moreBtn.dataset.drawbar = 'more';
  drawbar.appendChild(moreBtn);
  const chartHost = doc.createElement('div');
  chartHost.className = 'oac-chart';
  root.appendChild(drawbar);
  root.appendChild(chartHost);
  doc.body.appendChild(root);

  const bus = new EventEmitter();
  let selectedIds = [];
  const drawings = new Map([
    ['tl-1', { id: 'tl-1', tool: 'trend-line', points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
    ['ta-1', { id: 'ta-1', tool: 'trend-angle', points: [{ time: 100, price: 10 }, { time: 200, price: 20 }] }],
  ]);

  const rules = [
    { key: 'spot/BTCUSDT/1m/a1', alert: { id: 'a1', state: 'armed', scope, source: { kind: 'drawing', drawingId: 'tl-1' } } },
    {
      key: 'spot/BTCUSDT/1m/and-1',
      managed: 'compound',
      alert: { id: 'and-1', state: 'armed', scope, source: { kind: 'compound' } },
      parts: [{ alert: { source: { kind: 'drawing', drawingId: 'tl-1' } } }],
    },
  ];

  const widget = {
    root,
    exchange: () => 'spot',
    symbol: () => 'BTCUSDT',
    interval: () => '1m',
    chart: {
      _container: chartHost,
      on: (ev, fn) => { bus.on(ev, fn); return () => bus.off(ev, fn); },
      timeToCoordinate: t => t,
    },
    series: {
      getData: () => [{ time: 100, close: 10 }, { time: 200, close: 20 }],
      priceToCoordinate: p => 300 - p,
    },
    draw: {
      get: id => drawings.get(id),
      selection: () => selectedIds,
      screenPoints: id => (id === 'tl-1' ? [{ x: 100, y: 200 }, { x: 200, y: 150 }] : []),
    },
  };

  const notices = [];
  const opened = [];
  const mutations = [];
  const attached = attachDrawingAlerts(widget, {
    getRules: () => rules,
    mutateAlerts: payload => mutations.push(payload),
    onNotify: notice => notices.push(notice),
    autoSyncDrawings: true,
    openDialog: opts => { opened.push(opts); return { ok: true }; },
    doc,
  });

  // Toolbar button exists and is inserted before 'more'
  const alertBtn = drawbar.querySelector('[data-drawbar="alert"]');
  assert.ok(alertBtn);
  assert.equal(drawbar.children[0], alertBtn);
  assert.equal(alertBtn.hidden, true);

  // Select supported trend-line -> toolbar button becomes visible with active dot
  selectedIds = ['tl-1'];
  bus.emit('draw:select', { id: 'tl-1' });
  assert.equal(alertBtn.hidden, false);
  assert.equal(alertBtn.dataset.hasAlerts, 'true');
  assert.equal(alertBtn.getAttribute('aria-pressed'), 'true');

  // Click toolbar button -> opens dialog for tl-1
  alertBtn.dispatch('click');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].source.drawingId, 'tl-1');

  // Select excluded trend-angle -> toolbar button hides
  selectedIds = ['ta-1'];
  bus.emit('draw:select', { id: 'ta-1' });
  assert.equal(alertBtn.hidden, true);

  // openalgo-charts ContextMenuEvent format (`target: { kind: 'drawing', id: 'draw:tl-1#handle' }`)
  const ctxItems = attached.getContextMenuItems({ target: { kind: 'drawing', id: 'draw:tl-1#handle' } });
  assert.equal(ctxItems.length, 1);
  assert.equal(ctxItems[0].icon, 'bell');
  assert.equal(ctxItems[0].note, '활성 1/1');
  assert.equal(typeof ctxItems[0].run, 'function');
  await ctxItems[0].run();
  assert.equal(opened.length, 2);

  // Move drawing -> auto-syncs edit mutation + notifies (including compound warning)
  const movedTl = { id: 'tl-1', tool: 'trend-line', points: [{ time: 100, price: 12 }, { time: 200, price: 22 }] };
  bus.emit('draw:update', { drawing: movedTl });
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'edit');
  assert.equal(mutations[0].key, 'spot/BTCUSDT/1m/a1');
  assert.equal(notices.at(-1).event, 'drawing-alert-updated');
  assert.equal(notices.at(-1).compoundCount, 1);

  // Delete drawing -> removes linked rule + warns
  bus.emit('draw:remove', { drawing: movedTl });
  assert.equal(mutations.length, 2);
  assert.deepEqual(mutations[1], { action: 'remove', key: 'spot/BTCUSDT/1m/a1' });
  assert.equal(notices.at(-1).event, 'drawing-alert-deleted');
  assert.equal(notices.at(-1).kind, 'warning');

  // confirmDelete guard can cancel removal
  const removedCancelled = handleDrawingAlertOnDelete('tl-1', {
    rules,
    confirmDelete: () => false,
    removeRule: () => { throw new Error('should not remove'); },
  });
  assert.deepEqual(removedCancelled, []);

  // detach cleans up toolbar button & badge overlay
  attached.detach();
  assert.equal(drawbar.querySelector('[data-drawbar="alert"]'), null);
  assert.equal(chartHost.querySelector('.md-drawing-alert-badges'), null);
});
