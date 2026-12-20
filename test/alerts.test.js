import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getIndicator } from 'openalgo-charts';
import { createMonitor } from '../feeds/alerts.mjs';
import { candleEnd, candleStart, sourceInterval, timeframe } from '../src/markets.js';

const utc = iso => Date.parse(iso) / 1000;
test('custom bars respect the stock open, short last bars, Monday and calendar months', () => {
  const two = timeframe('2h');
  for (const open of ['2026-11-24T14:30Z', '2026-07-07T13:30Z']) {
    const t = utc(open);
    assert.equal(candleStart(two, t + 600, 'us'), t);
    assert.equal(candleEnd(two, t + 6 * 3600, 'us'), t + 6.5 * 3600);
  }
  assert.equal(sourceInterval(timeframe('7m'), 'spot'), '1m');
  assert.equal(candleEnd(timeframe('7m'), utc('2026-11-25T23:55Z'), 'spot'), utc('2026-11-26T00:00Z'));
  assert.equal(candleStart(timeframe('W'), utc('2026-11-25T12:00Z'), 'kr'), utc('2026-11-23T00:00Z'));
  assert.equal(candleEnd(timeframe('M'), utc('2024-02-01T00:00Z'), 'spot'), utc('2024-03-01T00:00Z'));
  assert.equal(timeframe('0m'), null);
});

test('EWO uses the midpoint and waits for the selected slow average', () => {
  const bars = Array.from({ length: 35 }, (_, i) => ({ high: i+2, low: i, close: 100-i }));
  const { ewo } = getIndicator('ewo').calc(bars, { fast: 5, slow: 35 });
  assert.equal(ewo[33], null);
  assert.equal(ewo[34], 15);
});

test('batch alerts validate together, keep prior switches and deduplicate retried requests', t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-batch-'));
  const monitor = createMonitor(async () => ({ bars: [] }), join(dir, 'alerts.json'));
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true }); });
  monitor.change({ action: 'settings', enabled: false });
  const a = { exchange: 'us', symbol: 'AAPL' }, b = { exchange: 'kr', symbol: '005930' };
  const draft = { action: 'bulk', interval: 'D', metric: 'rsi', condition: 'crossingUp', value: 50 };
  assert.throws(() => monitor.change({ ...draft, instruments: [a, { ...b, symbol: 'invalid' }] }));
  assert.deepEqual(monitor.snapshot().rules, []);
  assert.deepEqual(monitor.change({ ...draft, instruments: [a, a, b] }), { created: 2, existing: 0 });
  const first = monitor.snapshot().rules[0];
  monitor.change({ action: 'toggle', key: first.key, enabled: false });
  assert.deepEqual(monitor.change({ ...draft, instruments: [b, a] }), { created: 0, existing: 2 });
  assert.equal(monitor.snapshot().rules[0].alert.state, 'disabled');
  assert.equal(first.managed, 'batch');
});

test('one market fetch evaluates trend and EWO crossings, pauses, deduplicates and survives restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-alerts-'));
  const file = join(dir, 'alerts.json'), now = Math.floor(Date.now()/60000)*60;
  const bar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
  const bars = Array.from({ length: 40 }, (_, i) => bar(now - (39-i)*60, 100));
  let loads = 0;
  const load = async () => { loads++; return { bars: bars.map(b => ({...b})) }; };
  let monitor = createMonitor(load, file, 3600000);
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true }); });
  const change = cmd => monitor.change(cmd);
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const drawing = { id: 'd1', tool: 'extended-line', points: [{ time: now-120, price: 102 },{ time: now-60, price: 103 }], style: {}, paneIndex: 0 };
  change({ action: 'settings', desktop: false });
  change({ action: 'create', alert: { id: 'trend', scope, source: { kind: 'drawing', drawingId: 'd1' }, condition: 'crossingUp', policy: 'onTouch' },
    geometry: { drawing, xs: [-2,-1], refTime: now } });
  change({ action: 'create', alert: { id: 'wave', scope, source: { kind: 'indicator', instanceId: 'ewo-1', plotKey: 'ewo', value: 0 }, condition: 'crossingUp', policy: 'onBarClose' }, study: { id: 'ewo' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads, 1);
  assert.equal(monitor.snapshot().history.length, 0);
  bars[bars.length-1] = bar(now, 106);
  await monitor.poll();
  assert.equal(monitor.snapshot().rules[0].alert.state, 'triggered');
  bars.push(bar(now+60, 105));
  await monitor.poll();
  assert.equal(monitor.snapshot().rules[1].alert.state, 'triggered');
  assert.equal(monitor.snapshot().history.length, 2);
  change({ action: 'settings', enabled: false });
  const count = loads;
  await monitor.poll();
  assert.equal(loads, count);
  monitor.close();
  monitor = createMonitor(load, file, 3600000);
  assert.equal(monitor.snapshot().history.length, 2);
  assert.equal(monitor.snapshot().enabled, false);
  change({ action: 'settings', enabled: true });
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 2);
});

test('close during parallel poll preserves enabled=true when another symbol already dirtied state', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-close-dirty-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
  const baseBars = Array.from({ length: 40 }, (_, i) => bar(now - (39 - i) * 60, 100));
  let phase = 1;
  let resolveAStarted, resolveB;
  const aStarted = new Promise(r => { resolveAStarted = r; });
  const bGate = new Promise(r => { resolveB = r; });

  const load = async (_exchange, symbol) => {
    if (phase === 1) return { bars: baseBars.map(b => ({ ...b })) };
    if (symbol === 'BTCUSDT') {
      resolveAStarted();
      const next = baseBars.map(b => ({ ...b }));
      next[next.length - 1] = bar(now, 105);
      return { bars: next };
    }
    return bGate;
  };

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });
  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({ action: 'create', alert: { id: 'a1', scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 101 }, condition: 'crossingUp', policy: 'onTouch', repeat: 'once' } });
  monitor.change({ action: 'create', alert: { id: 'b1', scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' }, source: { kind: 'price', price: 101 }, condition: 'crossingUp', policy: 'onTouch', repeat: 'once' } });
  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  phase = 2;
  const polling = monitor.poll();
  await aStarted;
  await new Promise(resolve => setImmediate(resolve));
  monitor.close();
  resolveB({ bars: baseBars.map(b => ({ ...b })) });
  await polling;

  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.enabled, true);
  assert.equal(saved.history.length, 1);
  assert.equal(saved.rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'triggered');

  monitor = createMonitor(async () => ({ bars: baseBars.map(b => ({ ...b })) }), file, 3600000, { notify: () => {} });
  assert.equal(monitor.snapshot().enabled, true);
  assert.equal(monitor.snapshot().history.length, 1);
});

test('close during poll after rule expiry keeps enabled=true and saves expired state', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-close-expiry-'));
  const file = join(dir, 'alerts.json');
  let resolvePending, resolveLoadCalled;
  const loadCalled = new Promise(r => { resolveLoadCalled = r; });
  const pendingLoad = new Promise(r => { resolvePending = r; });

  let monitor = createMonitor(async () => {
    resolveLoadCalled();
    return pendingLoad;
  }, file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({ action: 'create', alert: { id: 'exp1', scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 100 }, condition: 'crossingUp', expiresAt: Date.now() / 1000 + 0.05 } });
  monitor.change({ action: 'create', alert: { id: 'act1', scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' }, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });
  await new Promise(r => setTimeout(r, 80));

  monitor.change({ action: 'settings', enabled: true });
  await loadCalled;
  monitor.close();
  resolvePending({ bars: [] });
  await new Promise(r => setImmediate(r));

  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.enabled, true);
  assert.equal(saved.rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'expired');

  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  assert.equal(monitor.snapshot().enabled, true);
  assert.equal(monitor.snapshot().rules.find(r => r.key.includes('BTCUSDT')).alert.state, 'expired');
});

test('late load resolution after close and directory removal causes no unhandled errors or extra load/notify', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-close-rmdir-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
  const bars = Array.from({ length: 40 }, (_, i) => bar(now - (39 - i) * 60, 100 + i));

  let loadCalls = 0, notifyCalls = 0;
  let resolveLoad, resolveLoadCalled;
  const loadCalled = new Promise(r => { resolveLoadCalled = r; });
  const pending = new Promise(r => { resolveLoad = r; });
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => {
    process.off('unhandledRejection', onUnhandled);
    rmSync(dir, { recursive: true, force: true });
  });

  const monitor = createMonitor(async () => {
    loadCalls++;
    resolveLoadCalled();
    return pending;
  }, file, 3600000, { notify: () => { notifyCalls++; } });

  monitor.change({ action: 'settings', enabled: false, desktop: true });
  monitor.change({ action: 'create', alert: { id: 'late1', scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 110 }, condition: 'crossingUp', policy: 'onTouch' } });
  monitor.change({ action: 'settings', enabled: true });
  await loadCalled;

  monitor.close();
  assert.throws(() => monitor.change({ action: 'settings', enabled: false }), /종료/);
  rmSync(dir, { recursive: true, force: true });
  resolveLoad({ bars });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setTimeout(r, 20));

  assert.equal(loadCalls, 1);
  assert.equal(notifyCalls, 0);
  assert.deepEqual(unhandled, []);
});

test('recovers corrupt truncated, empty, and NUL alert files with backup and allows subsequent save/restart', t => {
  const cases = [
    ['truncated', '{"enabled":true,"rules":['],
    ['empty', ''],
    ['nul', '\0\0\0\0'],
  ];
  for (const [name, content] of cases) {
    const dir = mkdtempSync(join(tmpdir(), `market-desk-corrupt-${name}-`));
    const file = join(dir, 'alerts.json');
    writeFileSync(file, content, 'utf8');
    let monitor = createMonitor(async () => ({ bars: [] }), file, 3600000);
    t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

    const snap = monitor.snapshot();
    assert.equal(snap.enabled, true);
    assert.deepEqual(snap.rules, []);
    assert.deepEqual(snap.history, []);
    assert.match(snap.recoveredFrom, /\.corrupt-/);

    const backups = readdirSync(dir).filter(f => f.startsWith('alerts.json.corrupt-'));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), content);

    monitor.change({ action: 'settings', enabled: false, desktop: false });
    monitor.change({ action: 'create', alert: { id: 'ok1', scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 100 } } });
    monitor.close();

    monitor = createMonitor(async () => ({ bars: [] }), file, 3600000);
    assert.equal(monitor.snapshot().enabled, false);
    assert.equal(monitor.snapshot().desktop, false);
    assert.equal(monitor.snapshot().rules.length, 1);
    assert.equal(monitor.snapshot().recoveredFrom, undefined);
  }
});

test('recovers valid JSON with invalid alert state schema with backup', t => {
  for (const content of ['null', '[]', '{"enabled":true}']) {
    const dir = mkdtempSync(join(tmpdir(), 'market-desk-schema-'));
    const file = join(dir, 'alerts.json');
    writeFileSync(file, content, 'utf8');
    const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000);
    t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

    const snap = monitor.snapshot();
    assert.equal(snap.enabled, true);
    assert.deepEqual(snap.rules, []);
    assert.deepEqual(snap.history, []);
    assert.match(snap.recoveredFrom, /\.corrupt-/);

    const backups = readdirSync(dir).filter(f => f.startsWith('alerts.json.corrupt-'));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), content);
  }
});

test('atomic save leaves no tmp files and round-trips regular and compound rules', t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-roundtrip-'));
  const file = join(dir, 'alerts.json');
  let monitor = createMonitor(async () => ({ bars: [] }), file, 3600000);
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({ action: 'create', alert: { id: 'p1', scope, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });
  monitor.change({ action: 'create', alert: { id: 'r1', scope, source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 50 }, condition: 'greaterThan' }, study: { id: 'rsi', settings: { length: 14 } } });
  const keys = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys, repeat: 'once' });

  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
  monitor.close();

  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000);
  const restored = monitor.snapshot();
  assert.equal(restored.rules.length, 3);
  assert.equal(restored.rules.filter(r => r.managed === 'compound').length, 1);
  assert.equal(restored.recoveredFrom, undefined);
  assert.deepEqual(readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
});

test('notify is called when an alert triggers on the second and subsequent polls after no trigger on the first poll', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-notify-subsequent-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
  const bars = Array.from({ length: 40 }, (_, i) => bar(now - (39 - i) * 60, 100));
  const notifications = [];

  const monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: event => notifications.push(event) }
  );
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

  monitor.change({ action: 'settings', enabled: false, desktop: true });
  monitor.change({
    action: 'create',
    alert: {
      id: 'price-cross-up',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });
  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // First poll: condition is not met, watcher is registered without notification.
  assert.equal(notifications.length, 0);
  assert.equal(monitor.snapshot().history.length, 0);

  // Second poll: price crosses above 105 -> notify() must be called with the trigger entry.
  bars[bars.length - 1] = bar(now, 106);
  await monitor.poll();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].symbol, 'BTCUSDT');
  assert.equal(notifications[0].value, 105);
  assert.equal(notifications[0].time, now);
  assert.equal(monitor.snapshot().history.length, 1);

  // Third poll: price drops back below threshold -> no notification.
  bars.push(bar(now + 60, 100));
  await monitor.poll();
  assert.equal(notifications.length, 1);

  // Fourth poll: price crosses above 105 again -> notify() receives only the new single event.
  bars.push(bar(now + 120, 107));
  await monitor.poll();
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].symbol, 'BTCUSDT');
  assert.equal(notifications[1].value, 105);
  assert.equal(notifications[1].time, now + 120);
  assert.equal(monitor.snapshot().history.length, 2);
});
