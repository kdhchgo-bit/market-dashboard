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
    disabled: false,
    checked: false,
    dataset: {},
    attributes: new Map(),
    parentNode: null,
    classList: {
      _set: new Set(),
      add(...names) { names.forEach(n => this._set.add(n)); },
    },
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') continue;
        n.parentNode = this;
        children.push(n);
      }
    },
    replaceChildren(...nodes) {
      children.length = 0;
      this.append(...nodes);
    },
    after(...nodes) {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx === -1) return;
      const toInsert = nodes.filter(n => typeof n !== 'string');
      for (const n of toInsert) n.parentNode = this.parentNode;
      this.parentNode.children.splice(idx + 1, 0, ...toInsert);
    },
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    },
    add(opt) {
      children.push(opt);
    },
    querySelector(selector) {
      const parts = selector.split(',').map(s => s.trim());
      const matches = node => parts.some(p => {
        if (p.startsWith('[data-')) {
          const key = p.slice(6, -1).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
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
      return walk(this);
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const c of node.children ?? []) {
          if (selector === '.compound-alert' && c.className.split(/\s+/).includes('compound-alert')) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return el;
}

function installMockDom(t) {
  const prevDoc = globalThis.document;
  const prevOption = globalThis.Option;
  globalThis.Option = function Option(text, value) {
    return { text, value };
  };
  globalThis.document = {
    hidden: false,
    getElementById() { return null; },
    createElement(tag) { return createMockElement(tag); },
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevOption === undefined) delete globalThis.Option;
    else globalThis.Option = prevOption;
  });
}

function createMockWidget() {
  const chartListeners = new Map();
  return {
    symbol: () => '005930',
    exchange: () => 'kr',
    interval: () => '1m',
    alerts: {
      list: () => [],
      setPaused() {},
    },
    chart: {
      on(event, fn) {
        if (!chartListeners.has(event)) chartListeners.set(event, new Set());
        chartListeners.get(event).add(fn);
        return () => chartListeners.get(event)?.delete(fn);
      },
      off(event, fn) {
        chartListeners.get(event)?.delete(fn);
      },
      indicators: () => [],
    },
    activeChartListenerCount() {
      let total = 0;
      for (const set of chartListeners.values()) total += set.size;
      return total;
    },
  };
}

test('R3-S04: historyKey includes exchange so same-ms alerts across exchanges are not suppressed', async t => {
  const origGetAlerts = deskClient.getAlerts;
  const origMutateAlerts = deskClient.mutateAlerts;
  t.after(() => {
    deskClient.getAlerts = origGetAlerts;
    deskClient.mutateAlerts = origMutateAlerts;
  });

  const at = 1732723200000;
  let poll = 0;
  deskClient.getAlerts = async () => {
    poll++;
    if (poll === 1) {
      return { enabled: true, desktop: false, rules: [], history: [] };
    }
    return {
      enabled: true,
      desktop: false,
      rules: [],
      history: [
        { at, exchange: 'kr', symbol: '005930', interval: '1m', title: 'Price Cross', value: 70000 },
        { at, exchange: 'nxt', symbol: '005930', interval: '1m', title: 'Price Cross', value: 70000 },
      ],
    };
  };
  deskClient.mutateAlerts = async () => ({ snapshot: { enabled: true, desktop: false, rules: [], history: [] } });

  const notifications = [];
  const handle = mountAlerts(null, {
    onNotify: (msg, kind) => notifications.push({ msg, kind }),
  });
  t.after(() => handle.destroy());

  // Wait for mountAlerts's initial refresh() to complete and seed historySeeded.
  await new Promise(r => setTimeout(r, 0));
  assert.equal(notifications.length, 0);

  await handle.refresh();
  assert.equal(notifications.length, 2);

  // Re-polling the same history entries must still deduplicate per exchange.
  await handle.refresh();
  assert.equal(notifications.length, 2);
});

test('resolveTargetWidget detaches chart listeners when getWidget transitions to null and destroy cleans up', async t => {
  installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGetAlerts; });
  deskClient.getAlerts = async () => ({ enabled: true, desktop: false, rules: [], history: [] });

  const widget = createMockWidget();
  let current = widget;
  const panel = createMockElement('section');
  const handle = mountAlerts(() => current, { container: panel });
  t.after(() => handle.destroy());

  assert.equal(widget.activeChartListenerCount(), 3);

  current = null;
  await handle.refresh();
  assert.equal(widget.activeChartListenerCount(), 0);

  // Re-attaching a widget and calling destroy() must also remove all chart listeners and owned DOM.
  current = widget;
  await handle.refresh();
  assert.equal(widget.activeChartListenerCount(), 3);

  handle.destroy();
  assert.equal(widget.activeChartListenerCount(), 0);
  assert.equal(panel.children.length, 0);
});

test('panel renders untrusted rule titles and history messages via textContent without HTML injection', async t => {
  installMockDom(t);
  const origGetAlerts = deskClient.getAlerts;
  t.after(() => { deskClient.getAlerts = origGetAlerts; });

  const xssTitle = '<img src=x onerror=alert(1)>';
  const xssMsg = '<script>window.__xss=1</script>';
  deskClient.getAlerts = async () => ({
    enabled: true,
    desktop: false,
    rules: [
      {
        key: 'kr/005930/1m/r1',
        alert: {
          id: 'r1',
          title: xssTitle,
          state: 'armed',
          scope: { exchange: 'kr', symbol: '005930', interval: '1m' },
          source: { kind: 'price', price: 70000 },
        },
        status: { checked: true, error: xssMsg },
      },
    ],
    history: [
      { at: 1732723200000, exchange: 'kr', symbol: '005930', interval: '1m', title: xssTitle, value: 70000, message: xssMsg },
    ],
  });

  const panel = createMockElement('section');
  const handle = mountAlerts(null, { container: panel });
  t.after(() => handle.destroy());

  await handle.refresh();

  const rulesList = panel.querySelector('[data-alerts-list]');
  const historyList = panel.querySelector('[data-alerts-history]');
  assert.ok(rulesList);
  assert.ok(historyList);
  assert.equal(rulesList.querySelector('img, script'), null);
  assert.equal(historyList.querySelector('img, script'), null);
  assert.equal(rulesList.children[0].children[0].textContent, xssTitle);
  assert.equal(historyList.children[0].textContent, `005930 · ${xssTitle}`);
});


test('T2-FIX-ALERTS-M18: scope-changing edit replaces rule by change.key and forgets old watcher', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createMonitor } = await import('../feeds/alerts.mjs');

  const root = mkdtempSync(join(tmpdir(), 'market-desk-r6f-m18-'));
  const file = join(root, 'alerts.local.json');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const now = Math.floor(Date.now() / 1000);
  const loadedIntervals = [];
  const monitor = createMonitor(
    async (_exchange, _symbol, interval) => {
      loadedIntervals.push(interval);
      const step = interval === '5m' ? 300 : 60;
      const base = now - (now % step);
      return {
        bars: [
          { time: base - step, open: 100, high: 100, low: 100, close: 100, volume: 10 },
          { time: base, open: 100, high: 100, low: 100, close: 100, volume: 10 },
        ],
      };
    },
    file,
    3600000,
    { notify: () => {} }
  );
  t.after(() => monitor.close());

  const baseAlert = {
    id: 'price-up',
    scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
    title: 'BTC Cross Up',
    message: 'above 105',
    source: { kind: 'price', price: 105 },
    condition: 'crossingUp',
    policy: 'onTouch',
    repeat: 'everyTime',
    cooldownSeconds: 0,
  };

  monitor.change({ action: 'create', alert: baseAlert });
  await monitor.poll();

  let snap = monitor.snapshot();
  assert.equal(snap.rules.length, 1);
  assert.equal(snap.rules[0].key, 'spot/BTCUSDT/1m/price-up');
  assert.ok(snap.rules[0].status?.checked);

  loadedIntervals.length = 0;

  // Scope-changing edit (1m -> 5m) must replace the old rule at index without throwing.
  monitor.change({
    action: 'edit',
    key: 'spot/BTCUSDT/1m/price-up',
    alert: {
      ...baseAlert,
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' },
    },
  });

  snap = monitor.snapshot();
  assert.equal(snap.rules.length, 1);
  assert.equal(snap.rules[0].key, 'spot/BTCUSDT/5m/price-up');
  assert.equal(snap.rules[0].alert.scope.interval, '5m');
  assert.equal(snap.rules[0].status, undefined);

  await monitor.poll();
  assert.deepEqual(loadedIntervals, ['5m']);
  snap = monitor.snapshot();
  assert.ok(snap.rules[0].status?.checked);

  // Editing back to 1m creates a fresh watcher (no ghost watcher left on old 1m key).
  loadedIntervals.length = 0;
  monitor.change({
    action: 'edit',
    key: 'spot/BTCUSDT/5m/price-up',
    alert: {
      ...baseAlert,
      source: { kind: 'price', price: 110 },
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
    },
  });
  await monitor.poll();
  assert.deepEqual(loadedIntervals, ['1m']);
  snap = monitor.snapshot();
  assert.equal(snap.rules.length, 1);
  assert.equal(snap.rules[0].key, 'spot/BTCUSDT/1m/price-up');
  assert.equal(snap.rules[0].alert.source.price, 110);

  // Fallback when change.key is omitted on same-scope edit still works.
  monitor.change({
    action: 'edit',
    alert: {
      ...baseAlert,
      source: { kind: 'price', price: 115 },
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
    },
  });
  assert.equal(monitor.snapshot().rules[0].alert.source.price, 115);

  // Editing a non-existent key still throws.
  assert.throws(
    () =>
      monitor.change({
        action: 'edit',
        key: 'spot/BTCUSDT/1m/missing',
        alert: baseAlert,
      }),
    /이미 삭제된 알림입니다\./
  );
});
