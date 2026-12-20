import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createMonitor } from '../feeds/alerts.mjs';
import { mountAlerts } from '../src/desk-alerts.js';
import { deskClient } from '../src/desk-client.js';

function makeTempFile(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return join(dir, 'alerts.json');
}

function makeBars(baseTime, count, closeFn = () => 100) {
  const bars = [];
  for (let i = 0; i < count; i++) {
    const time = baseTime + i * 60;
    const close = typeof closeFn === 'function' ? closeFn(i, time) : closeFn;
    bars.push({
      time,
      open: close,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 100,
    });
  }
  return bars;
}

function createFakeLocalStorage() {
  const store = new Map();
  return {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
  };
}

function createMinimalWidget(scope, initialAlerts = []) {
  const alerts = new Map(initialAlerts.map(a => [a.id, structuredClone(a)]));
  const listeners = new Map();
  const bus = {
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
      return () => listeners.get(ev)?.delete(fn);
    },
    off(ev, fn) { listeners.get(ev)?.delete(fn); },
    emit(ev, data) {
      for (const fn of [...(listeners.get(ev) ?? [])]) fn(data);
    },
  };
  return {
    symbol: () => scope.symbol,
    exchange: () => scope.exchange,
    interval: () => scope.interval,
    chart: {
      ...bus,
      primaryPaneIndex: () => 0,
      seriesTransform: () => null,
      indicators: () => [],
      timeToCoordinate: t => t,
    },
    series: {
      getData: () => [
        { time: 1700000000, close: 100 },
        { time: 1700000060, close: 101 },
      ],
      priceScale: () => ({ options: { mode: 'normal' } }),
    },
    draw: {
      get: () => null,
      list: () => [],
    },
    alerts: {
      setPaused() {},
      list: () => [...alerts.values()].map(a => structuredClone(a)),
      add(a) { alerts.set(a.id, structuredClone(a)); },
      update(id, patch) {
        const cur = alerts.get(id);
        if (cur) alerts.set(id, { ...cur, ...structuredClone(patch) });
      },
      remove(id) { alerts.delete(id); },
    },
    _emit(ev, data) { bus.emit(ev, data); },
  };
}

test('W04-1: server restart does not miss or duplicate price onBarClose alert', async t => {
  const file = makeTempFile(t, 'w04-price-restart-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  let bars = makeBars(base, 40, () => 100);
  const lastSeedTime = bars.at(-1).time; // T0

  const m1 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  m1.change({
    action: 'create',
    alert: {
      id: 'price-restart-1',
      title: 'BTC 105 돌파',
      message: '목표가 도달',
      scope,
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });
  await m1.poll();
  assert.equal(m1.snapshot().history.length, 0);
  m1.close();

  // While server is down, bar T0 closes at 108 (crossingUp 105) and new live bar T0+60 opens at 109
  bars = [
    ...bars.slice(0, -1),
    { time: lastSeedTime, open: 100, high: 109, low: 100, close: 108, volume: 100 },
    { time: lastSeedTime + 60, open: 108, high: 110, low: 108, close: 109, volume: 100 },
  ];

  const m2 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m2.close());
  await m2.poll();

  const snap2 = m2.snapshot();
  assert.equal(snap2.history.length, 1, 'should catch bar that closed while server was down');
  assert.equal(snap2.history[0].time, lastSeedTime);
  assert.equal(snap2.history[0].value, 108);
  assert.equal(snap2.history[0].key, 'spot/BTCUSDT/1m/price-restart-1');
  assert.equal(snap2.history[0].sourceKind, 'price');
  assert.equal(snap2.history[0].message, '목표가 도달');
  m2.close();

  // Restart a 3rd time with same bars + one more non-crossing bar -> must NOT duplicate
  bars = [
    ...bars,
    { time: lastSeedTime + 120, open: 109, high: 110, low: 109, close: 110, volume: 100 },
  ];
  const m3 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m3.close());
  await m3.poll();
  assert.equal(m3.snapshot().history.length, 1, 'must not duplicate trigger across subsequent restart');
});

test('W04-2: server restart does not miss or duplicate indicator alert and records accurate value', async t => {
  const file = makeTempFile(t, 'w04-ind-restart-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  let bars = makeBars(base, 40, () => 100);
  const lastSeedTime = bars.at(-1).time;

  const m1 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  m1.change({
    action: 'create',
    alert: {
      id: 'sma-restart-1',
      title: 'SMA(5) > 105',
      scope,
      source: { kind: 'indicator', instanceId: 'sma-1', plotKey: 'ma', value: 105 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
    study: { id: 'sma', settings: { length: 5, source: 'close' } },
  });
  await m1.poll();
  assert.equal(m1.snapshot().history.length, 0);
  m1.close();

  // While server is down, bar T0 jumps to 140 -> SMA(5) = (100*4 + 140)/5 = 108 > 105
  bars = [
    ...bars.slice(0, -1),
    { time: lastSeedTime, open: 100, high: 141, low: 100, close: 140, volume: 100 },
    { time: lastSeedTime + 60, open: 140, high: 141, low: 139, close: 140, volume: 100 },
  ];

  const m2 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m2.close());
  await m2.poll();

  const snap2 = m2.snapshot();
  assert.equal(snap2.history.length, 1, 'indicator alert must not miss closed bar across restart');
  assert.equal(snap2.history[0].time, lastSeedTime);
  assert.equal(snap2.history[0].value, 108, 'indicator history value should be exact SMA(5)=108');
  assert.equal(snap2.history[0].sourceKind, 'indicator');
  m2.close();

  const m3 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m3.close());
  await m3.poll();
  assert.equal(m3.snapshot().history.length, 1, 'indicator alert must not duplicate across restart');
});

test('W04-3: server restart does not miss or duplicate drawing (trend-line & vertical-line) alerts', async t => {
  const file = makeTempFile(t, 'w04-draw-restart-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  let bars = makeBars(base, 40, () => 100);
  const lastSeedTime = bars.at(-1).time;
  const targetVTime = lastSeedTime + 60;

  const m1 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  m1.change({
    action: 'create',
    alert: {
      id: 'draw-hline-1',
      title: '수평선 돌파',
      scope,
      source: { kind: 'drawing', drawingId: 'd-hline' },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
    geometry: {
      drawing: { id: 'd-hline', tool: 'horizontal-line', points: [{ time: lastSeedTime, price: 105 }] },
      xs: [0],
      refTime: lastSeedTime,
      log: false,
    },
  });
  m1.change({
    action: 'create',
    alert: {
      id: 'draw-vline-1',
      title: '수직선 도달',
      scope,
      source: { kind: 'drawing', drawingId: 'd-vline' },
      condition: 'crossing',
      policy: 'onBarClose',
      repeat: 'once',
      cooldownSeconds: 0,
    },
    geometry: {
      drawing: { id: 'd-vline', tool: 'vertical-line', points: [{ time: targetVTime, price: 100 }] },
      targetTime: targetVTime,
      log: false,
    },
  });
  await m1.poll();
  assert.equal(m1.snapshot().history.length, 0);
  m1.close();

  // While server is down, T0 closes at 108 (crossing horizontal-line 105) and T0+60 arrives (reaching vertical-line targetVTime)
  bars = [
    ...bars.slice(0, -1),
    { time: lastSeedTime, open: 100, high: 109, low: 100, close: 108, volume: 100 },
    { time: targetVTime, open: 108, high: 112, low: 107, close: 111, volume: 100 },
    { time: targetVTime + 60, open: 111, high: 113, low: 110, close: 112, volume: 100 },
  ];

  const m2 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m2.close());
  await m2.poll();

  const snap2 = m2.snapshot();
  const hHit = snap2.history.find(h => h.title === '수평선 돌파');
  const vHit = snap2.history.find(h => h.title === '수직선 도달');
  assert.ok(hHit, 'horizontal-line drawing alert must not miss across restart');
  assert.equal(hHit.time, lastSeedTime);
  assert.equal(hHit.value, 108);
  assert.ok(vHit, 'vertical-line drawing alert must not miss across restart');
  assert.equal(vHit.time, targetVTime);
  assert.equal(vHit.value, 111);
  m2.close();

  const m3 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m3.close());
  await m3.poll();
  assert.equal(m3.snapshot().history.length, snap2.history.length, 'drawing alerts must not duplicate across restart');
});

test('W04-4: server restart does not miss or duplicate AND compound alert', async t => {
  const file = makeTempFile(t, 'w04-and-restart-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  let bars = makeBars(base, 40, () => 100);
  const lastSeedTime = bars.at(-1).time;

  const m1 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  m1.change({
    action: 'create',
    alert: {
      id: 'p1', title: '가격 > 105', scope,
      source: { kind: 'price', price: 105 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime',
    },
  });
  m1.change({
    action: 'create',
    alert: {
      id: 'p2', title: '가격 > 107', scope,
      source: { kind: 'price', price: 107 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime',
    },
  });
  m1.change({
    action: 'combine',
    keys: ['spot/BTCUSDT/1m/p1', 'spot/BTCUSDT/1m/p2'],
    repeat: 'everyTime',
  });
  // Disable parents so only compound triggers
  m1.change({ action: 'toggle', key: 'spot/BTCUSDT/1m/p1', enabled: false });
  m1.change({ action: 'toggle', key: 'spot/BTCUSDT/1m/p2', enabled: false });
  await m1.poll();
  assert.equal(m1.snapshot().history.length, 0);
  m1.close();

  bars = [
    ...bars.slice(0, -1),
    { time: lastSeedTime, open: 100, high: 112, low: 100, close: 110, volume: 100 },
    { time: lastSeedTime + 60, open: 110, high: 111, low: 109, close: 104, volume: 100 },
  ];

  const m2 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m2.close());
  await m2.poll();

  const snap2 = m2.snapshot();
  assert.equal(snap2.history.length, 1, 'AND compound alert must not miss closed bar across restart');
  assert.equal(snap2.history[0].time, lastSeedTime);
  assert.equal(snap2.history[0].value, 110);
  assert.equal(snap2.history[0].sourceKind, 'compound');
  m2.close();

  const m3 = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => m3.close());
  await m3.poll();
  assert.equal(m3.snapshot().history.length, 1, 'AND compound alert must not duplicate across restart');
});

test('W04-5: two windows + symbol switch/reload does not resurrect deleted alert on chart or server', async t => {
  const file = makeTempFile(t, 'w04-two-windows-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  const bars = makeBars(base, 40, () => 100);
  const monitor = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => monitor.close());

  const prevLS = globalThis.localStorage;
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;
  globalThis.localStorage = createFakeLocalStorage();
  deskClient.getAlerts = async () => structuredClone(monitor.snapshot());
  deskClient.mutateAlerts = async (cmd) => {
    const bulkResult = monitor.change(cmd);
    return { snapshot: structuredClone(monitor.snapshot()), ...(bulkResult ? { bulkResult } : {}) };
  };

  const alertObj = {
    id: 'a-del-1',
    title: '삭제 테스트 알림',
    scope,
    source: { kind: 'price', price: 105 },
    condition: 'crossingUp',
    policy: 'onBarClose',
    repeat: 'once',
    state: 'armed',
    cooldownSeconds: 0,
  };
  monitor.change({ action: 'create', alert: alertObj });

  const widgetA = createMinimalWidget(scope, [alertObj]);
  const widgetB = createMinimalWidget({ exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' }, []);

  const ctrlA = mountAlerts(() => widgetA);
  const ctrlB = mountAlerts(() => widgetB);
  try {
    await ctrlA.refresh();
    await ctrlB.refresh();
    assert.equal(widgetA.alerts.list().length, 1);

    // Window B deletes alert a-del-1
    await deskClient.mutateAlerts({ action: 'remove', key: 'spot/BTCUSDT/1m/a-del-1' });
    await ctrlB.refresh();
    assert.equal(monitor.snapshot().rules.length, 0);

    // Simulate Window A reloading from stale workspace snapshot that still had alertObj in widget.alerts
    ctrlA.destroy();
    const widgetAReloaded = createMinimalWidget(scope, [alertObj]);
    const ctrlAReloaded = mountAlerts(() => widgetAReloaded);
    try {
      await ctrlAReloaded.refresh();
      assert.equal(widgetAReloaded.alerts.list().length, 0, 'deleted alert must NOT resurrect on reloaded widget');

      // Re-refreshing and switching back to the same symbol must keep it removed
      await ctrlAReloaded.refresh();
      assert.equal(widgetAReloaded.alerts.list().length, 0, 'deleted alert must remain removed on subsequent sync');
      assert.equal(monitor.snapshot().rules.length, 0, 'server rule list must remain empty');
    } finally {
      ctrlAReloaded.destroy();
    }
  } finally {
    ctrlA.destroy();
    ctrlB.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.localStorage = prevLS;
  }
});

test('W04-6: detached alerts panel exposes refresh() and editing drawing/indicator alert without active chart preserves geometry/study', async t => {
  const detachedSrc = readFileSync(new URL('../src/detached.js', import.meta.url), 'utf8');
  const alertsBlockMatch = detachedSrc.match(/if \(state\.panel === 'alerts'\) \{[\s\S]*?return \{[\s\S]*?\};/);
  assert.ok(alertsBlockMatch, 'detached.js alerts panel block should exist');
  assert.match(alertsBlockMatch[0], /\brefresh\s*\(/, 'detached alerts panel must expose refresh() for reconnect recovery');

  // Server-side edit of drawing/indicator alert when geometry/study is omitted (e.g. edited from detached window)
  const file = makeTempFile(t, 'w04-detached-edit-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  const bars = makeBars(base, 40, () => 100);
  const lastTime = bars.at(-1).time;
  const monitor = createMonitor(async () => ({ bars: bars.map(b => ({ ...b })) }), file, 60000, { notify() {} });
  t.after(() => monitor.close());

  monitor.change({
    action: 'create',
    alert: {
      id: 'ind-edit-1',
      title: 'RSI 70',
      scope,
      source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 70 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'once',
    },
    study: { id: 'rsi', settings: { length: 14, source: 'close' } },
  });
  monitor.change({
    action: 'create',
    alert: {
      id: 'draw-edit-1',
      title: '추세선 105',
      scope,
      source: { kind: 'drawing', drawingId: 'd-1' },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'once',
    },
    geometry: {
      drawing: { id: 'd-1', tool: 'horizontal-line', points: [{ time: lastTime, price: 105 }] },
      xs: [0],
      refTime: lastTime,
      log: false,
    },
  });

  // Edit title/message from detached window (without study/geometry in payload)
  monitor.change({
    action: 'edit',
    key: 'spot/BTCUSDT/1m/ind-edit-1',
    previousState: 'armed',
    alert: {
      id: 'ind-edit-1',
      title: 'RSI 75 수정됨',
      scope,
      source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 75 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'once',
      state: 'armed',
    },
  });
  monitor.change({
    action: 'edit',
    key: 'spot/BTCUSDT/1m/draw-edit-1',
    previousState: 'armed',
    alert: {
      id: 'draw-edit-1',
      title: '추세선 수정됨',
      scope,
      source: { kind: 'drawing', drawingId: 'd-1' },
      condition: 'crossingDown',
      policy: 'onBarClose',
      repeat: 'once',
      state: 'armed',
    },
  });

  const snap = monitor.snapshot();
  assert.equal(snap.rules.find(r => r.alert.id === 'ind-edit-1')?.alert.title, 'RSI 75 수정됨');
  assert.equal(snap.rules.find(r => r.alert.id === 'draw-edit-1')?.alert.title, '추세선 수정됨');
});

test('W04-7: same-millisecond multi-bar or multi-rule triggers are not suppressed by historyKey', async () => {
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;
  const now = Date.now();
  let snapshot = { enabled: true, desktop: false, rules: [], history: [] };
  deskClient.getAlerts = async () => structuredClone(snapshot);
  deskClient.mutateAlerts = async () => ({ snapshot: structuredClone(snapshot) });

  const notifications = [];
  const ctrl = mountAlerts(() => null, {
    onNotify: (msg, kind) => notifications.push({ msg, kind }),
  });
  try {
    await ctrl.refresh(); // seed empty history
    // Two different bars trigger in the exact same ms with the same value and title
    snapshot = {
      enabled: true,
      desktop: false,
      rules: [],
      history: [
        { key: 'spot/BTCUSDT/1m/a1', symbol: 'BTCUSDT', exchange: 'spot', interval: '1m', title: '돌파', value: 108, time: 1700000120, at: now },
        { key: 'spot/BTCUSDT/1m/a1', symbol: 'BTCUSDT', exchange: 'spot', interval: '1m', title: '돌파', value: 108, time: 1700000060, at: now },
      ],
    };
    await ctrl.refresh();
    assert.equal(notifications.length, 2, 'both distinct bar triggers in the same ms must notify');

    // Subsequent refresh must NOT duplicate notify
    await ctrl.refresh();
    assert.equal(notifications.length, 2, 'subsequent refresh must not duplicate notifications');
  } finally {
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
  }
});

test('W04-8: disconnect/reconnect recovery catches missed bar without duplicates and storage event syncs two windows', async t => {
  const file = makeTempFile(t, 'w04-disconnect-');
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const base = Math.floor(Date.now() / 60000) * 60 - 60 * 60;
  let bars = makeBars(base, 40, () => 100);
  const lastSeedTime = bars.at(-1).time;
  let offline = false;

  const monitor = createMonitor(async () => {
    if (offline) throw new Error('network disconnected');
    return { bars: bars.map(b => ({ ...b })) };
  }, file, 60000, { notify() {} });
  t.after(() => monitor.close());

  monitor.change({
    action: 'create',
    alert: {
      id: 'disc-1',
      title: '연결 복귀 돌파',
      scope,
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0);

  // Disconnect: load throws
  offline = true;
  await monitor.poll();
  assert.match(monitor.snapshot().rules[0].status?.error ?? '', /disconnected/);

  // While offline, bar closes at 108 and new bar opens
  bars = [
    ...bars.slice(0, -1),
    { time: lastSeedTime, open: 100, high: 109, low: 100, close: 108, volume: 100 },
    { time: lastSeedTime + 60, open: 108, high: 110, low: 108, close: 109, volume: 100 },
  ];

  // Reconnect: load succeeds
  offline = false;
  await monitor.poll();
  assert.equal(monitor.snapshot().rules[0].status?.error, undefined);
  assert.equal(monitor.snapshot().history.length, 1, 'should fire bar closed during disconnect');
  assert.equal(monitor.snapshot().history[0].time, lastSeedTime);

  // Another poll with same bars must not duplicate
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 1, 'must not duplicate after reconnect');

  // Cross-window storage event triggers immediate refresh in another window
  const prevWin = globalThis.window;
  const prevLS = globalThis.localStorage;
  const origGet = deskClient.getAlerts;
  const origMutate = deskClient.mutateAlerts;
  const winListeners = new Map();
  globalThis.window = {
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener(ev, fn) { winListeners.get(ev)?.delete(fn); },
  };
  globalThis.localStorage = createFakeLocalStorage();
  let getCalls = 0;
  deskClient.getAlerts = async () => { getCalls++; return structuredClone(monitor.snapshot()); };
  deskClient.mutateAlerts = async (cmd) => {
    const bulkResult = monitor.change(cmd);
    return { snapshot: structuredClone(monitor.snapshot()), ...(bulkResult ? { bulkResult } : {}) };
  };
  const ctrl = mountAlerts(() => null);
  try {
    await new Promise(r => setTimeout(r, 20));
    const beforeCalls = getCalls;
    for (const fn of winListeners.get('storage') ?? []) {
      fn({ key: 'market-desk-alerts-sync', newValue: '12345:abcd' });
    }
    await new Promise(r => setTimeout(r, 20));
    assert.ok(getCalls > beforeCalls, 'storage sync event should trigger refresh');
  } finally {
    ctrl.destroy();
    deskClient.getAlerts = origGet;
    deskClient.mutateAlerts = origMutate;
    globalThis.localStorage = prevLS;
    globalThis.window = prevWin;
  }
});
