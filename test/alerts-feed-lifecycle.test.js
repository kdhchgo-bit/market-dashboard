import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';

const makeBar = (time, close, open = close, high = close, low = close) => ({
  time,
  open,
  high,
  low,
  close,
  volume: 10,
});

const makeBars = (endTime, count, value = 100, step = 60) =>
  Array.from({ length: count }, (_, i) => makeBar(endTime - (count - 1 - i) * step, value));

function makeTempStore(t, prefix = 'market-desk-alerts-feed-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dataDirectory = join(root, 'nested', 'data-dir');
  const file = join(dataDirectory, 'alerts.local.json');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, dataDirectory, file };
}

const listTmpFiles = dir => (existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.tmp')) : []);
const listCorruptBackups = (dir, base = 'alerts.local.json') =>
  existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith(`${base}.corrupt-`)).sort() : [];

test('alerts store creation initializes nested temp dataDirectory lazily and persists clean atomic JSON', async t => {
  const { dataDirectory, file } = makeTempStore(t, 'market-desk-store-init-');
  const notifications = [];
  let loadCalls = 0;

  const monitor = createMonitor(
    async () => {
      loadCalls++;
      return { bars: [] };
    },
    file,
    3600000,
    { notify: payload => notifications.push(payload) }
  );
  t.after(() => monitor.close());

  // Nested dataDirectory does not exist yet on fresh store before first write
  assert.equal(existsSync(dataDirectory), false);
  assert.equal(existsSync(file), false);

  const initial = monitor.snapshot();
  assert.equal(initial.enabled, true);
  assert.equal(initial.desktop, process.platform === 'win32');
  assert.deepEqual(initial.rules, []);
  assert.deepEqual(initial.history, []);
  assert.equal(initial.recoveredFrom, undefined);

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loadCalls, 0);
  assert.deepEqual(notifications, []);

  // First change triggers atomicWriteJson which creates dataDirectory and alerts.local.json with no .tmp residue
  monitor.change({ action: 'settings', enabled: false, desktop: false });
  assert.equal(existsSync(dataDirectory), true);
  assert.equal(existsSync(file), true);
  assert.deepEqual(listTmpFiles(dataDirectory), []);

  const persisted = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(persisted, {
    enabled: false,
    desktop: false,
    rules: [],
    history: [],
  });
});

test('CRUD lifecycle: create, read, edit, toggle, combine, remove, and persistence across restart', async t => {
  const { dataDirectory, file } = makeTempStore(t, 'market-desk-crud-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = makeBars(now, 40, 100);
  const notifications = [];

  let monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: payload => notifications.push(payload) }
  );
  t.after(() => monitor.close());

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  // Create two price alerts
  monitor.change({
    action: 'create',
    alert: {
      id: 'price-up',
      scope,
      title: 'BTC Cross Up',
      message: 'above 105',
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });
  monitor.change({
    action: 'create',
    alert: {
      id: 'rsi-high',
      scope,
      title: 'RSI Over 60',
      source: { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: 60 },
      condition: 'greaterThan',
      policy: 'onBarClose',
      repeat: 'everyTime',
    },
    study: { id: 'rsi', settings: { length: 14 } },
  });

  // Read via snapshot()
  let snap = monitor.snapshot();
  assert.equal(snap.rules.length, 2);
  const priceRule = snap.rules.find(r => r.alert.id === 'price-up');
  const rsiRule = snap.rules.find(r => r.alert.id === 'rsi-high');
  assert.equal(priceRule.key, 'spot/BTCUSDT/1m/price-up');
  assert.equal(rsiRule.key, 'spot/BTCUSDT/1m/rsi-high');
  assert.equal(priceRule.alert.state, 'armed');

  // Toggle disabled -> armed
  monitor.change({ action: 'toggle', key: priceRule.key, enabled: false });
  assert.equal(monitor.snapshot().rules.find(r => r.key === priceRule.key).alert.state, 'disabled');

  // Edit with previousState matching next.alert.state preserves disabled state
  monitor.change({
    action: 'edit',
    previousState: 'armed',
    alert: {
      id: 'price-up',
      scope,
      title: 'BTC Cross Up Edited',
      message: 'above 104',
      source: { kind: 'price', price: 104 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
      state: 'armed',
    },
  });
  const edited = monitor.snapshot().rules.find(r => r.key === priceRule.key);
  assert.equal(edited.alert.title, 'BTC Cross Up Edited');
  assert.equal(edited.alert.source.price, 104);
  assert.equal(edited.alert.state, 'disabled');

  monitor.change({ action: 'toggle', key: priceRule.key, enabled: true });
  assert.equal(monitor.snapshot().rules.find(r => r.key === priceRule.key).alert.state, 'armed');

  // Combine into compound rule
  monitor.change({ action: 'combine', keys: [priceRule.key, rsiRule.key], repeat: 'once' });
  const compoundRule = monitor.snapshot().rules.find(r => r.managed === 'compound');
  assert.ok(compoundRule);
  assert.equal(compoundRule.alert.source.kind, 'compound');

  // Remove one single rule and verify persistence across restart
  monitor.change({ action: 'remove', key: rsiRule.key });
  assert.equal(monitor.snapshot().rules.some(r => r.key === rsiRule.key), false);
  assert.throws(
    () => monitor.change({ action: 'edit', alert: { id: 'rsi-high', scope, source: { kind: 'price', price: 90 } } }),
    /이미 삭제된 알림/
  );
  assert.deepEqual(listTmpFiles(dataDirectory), []);

  monitor.close();
  assert.throws(() => monitor.change({ action: 'settings', enabled: true }), /알림 감시가 종료/);

  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: payload => notifications.push(payload) });
  t.after(() => monitor.close());
  snap = monitor.snapshot();
  assert.equal(snap.enabled, false);
  assert.equal(snap.desktop, false);
  assert.equal(snap.rules.length, 2);
  assert.equal(snap.rules.find(r => r.key === priceRule.key).alert.title, 'BTC Cross Up Edited');
  assert.equal(snap.rules.find(r => r.key === compoundRule.key).managed, 'compound');
  assert.deepEqual(notifications, []);
});

test('alert limits and input validation enforce batch caps, indicator bounds, market scopes, and drawing rules', t => {
  const { file } = makeTempStore(t, 'market-desk-limits-');
  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  // Bulk limits: 0 and 101 instruments fail; 100 instruments succeed; RSI outside [0, 100] fails
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [], interval: 'D', metric: 'price', condition: 'crossingUp', value: 100 }),
    /종목 1~100개/
  );
  const instruments101 = Array.from({ length: 101 }, (_, i) => ({ exchange: 'spot', symbol: `PAIR${i}USDT` }));
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: instruments101, interval: 'D', metric: 'price', condition: 'crossingUp', value: 100 }),
    /종목 1~100개/
  );
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [{ exchange: 'us', symbol: 'AAPL' }], interval: 'D', metric: 'rsi', condition: 'greaterThan', value: -0.1 }),
    /종목 1~100개/
  );
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [{ exchange: 'us', symbol: 'AAPL' }], interval: 'D', metric: 'rsi', condition: 'greaterThan', value: 100.1 }),
    /종목 1~100개/
  );

  const instruments100 = instruments101.slice(0, 100);
  assert.deepEqual(
    monitor.change({ action: 'bulk', instruments: instruments100, interval: 'D', metric: 'price', condition: 'crossingUp', value: 100 }),
    { created: 100, existing: 0 }
  );
  assert.equal(monitor.snapshot().rules.length, 100);

  // Market scope / interval / variant / barCondition checks
  for (const badScope of [
    { exchange: 'unknown', symbol: 'BTCUSDT', interval: '1m' },
    { exchange: 'kr', symbol: 'AAPL', interval: 'D' },
    { exchange: 'us', symbol: '005930', interval: 'D' },
    { exchange: 'upbit', symbol: 'BTCUSDT', interval: '1m' },
    { exchange: 'spot', symbol: 'BTCUSDT', interval: '0m' },
    { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m', variant: { session: 'regular' } },
  ]) {
    assert.throws(
      () => monitor.change({ action: 'create', alert: { id: 'bad-scope', scope: badScope, source: { kind: 'price', price: 100 } } }),
      /백그라운드 감시를 지원하지 않습니다/
    );
  }
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'bad-barcond', scope, source: { kind: 'barCondition', id: 'nope' } } }),
    /지원하지 않는 봉 조건/
  );

  // Indicator study whitelist, plot key, numeric limit (max 1200), source/timeframe checks
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-study', scope, source: { kind: 'indicator', instanceId: 'x1', plotKey: 'supertrend', value: 1 }, condition: 'greaterThan' },
      study: { id: 'supertrend' },
    }),
    /백그라운드 감시 지표/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-plot', scope, source: { kind: 'indicator', instanceId: 'r1', plotKey: 'badPlot', value: 50 }, condition: 'greaterThan' },
      study: { id: 'rsi', settings: { length: 14 } },
    }),
    /지표 출력을 확인하세요/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-len-hi', scope, source: { kind: 'indicator', instanceId: 'r2', plotKey: 'rsi', value: 50 }, condition: 'greaterThan' },
      study: { id: 'rsi', settings: { length: 1201 } },
    }),
    /지표 기간 또는 숫자 설정/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-len-lo', scope, source: { kind: 'indicator', instanceId: 'r3', plotKey: 'rsi', value: 50 }, condition: 'greaterThan' },
      study: { id: 'rsi', settings: { length: 0 } },
    }),
    /지표 기간 또는 숫자 설정/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-src', scope, source: { kind: 'indicator', instanceId: 's1', plotKey: 'ma', value: 50 }, condition: 'greaterThan' },
      study: { id: 'sma', settings: { length: 20, source: 'vwap' } },
    }),
    /현재 봉 주기의 시세/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-tf', scope, source: { kind: 'indicator', instanceId: 's2', plotKey: 'ma', value: 50 }, condition: 'greaterThan' },
      study: { id: 'sma', settings: { length: 20, timeframe: '1h' } },
    }),
    /현재 봉 주기의 시세/
  );

  // Drawing geometry validation (>32 points, viewport space, log<=0)
  const points33 = Array.from({ length: 33 }, (_, i) => ({ time: 60 * (i + 1), price: 100 + i }));
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-draw-pts', scope, source: { kind: 'drawing', drawingId: 'd1' }, condition: 'crossingUp' },
      geometry: {
        drawing: { id: 'd1', tool: 'extended-line', points: points33 },
        xs: points33.map((_, i) => i - 33),
        refTime: 60 * 34,
      },
    }),
    /가격 차트의 추세선/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-draw-vp', scope, source: { kind: 'drawing', drawingId: 'd1' }, condition: 'crossingUp' },
      geometry: {
        drawing: { id: 'd1', tool: 'extended-line', space: 'viewport', points: [{ time: 60, price: 100 }, { time: 120, price: 101 }] },
        xs: [-2, -1],
        refTime: 180,
      },
    }),
    /가격 차트의 추세선/
  );

  // Duplicate create & managed edit rejection & unknown action
  monitor.change({ action: 'create', alert: { id: 'single-1', scope, source: { kind: 'price', price: 100 } } });
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'single-1', scope, source: { kind: 'price', price: 101 } } }),
    /같은 알림이 이미 있습니다/
  );
  const firstBatch = monitor.snapshot().rules.find(r => r.managed === 'batch');
  assert.throws(
    () => monitor.change({ action: 'edit', alert: { id: firstBatch.alert.id, scope: firstBatch.alert.scope, source: { kind: 'price', price: 200 } } }),
    /일괄·복합 알림은/
  );
  assert.throws(() => monitor.change({ action: 'noop' }), /알림 또는 변경 항목/);
});

test('cooldown suppression, trigger timestamp tracking, edit preservation, and history cap', async t => {
  const { dataDirectory, file } = makeTempStore(t, 'market-desk-cooldown-');
  let fakeNowMs = 1_760_000_000_000;
  t.mock.method(Date, 'now', () => fakeNowMs);

  const nowSec = Math.floor(fakeNowMs / 60000) * 60;
  const bars = makeBars(nowSec, 40, 100);
  const notifications = [];

  let monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: payload => notifications.push(payload) }
  );
  t.after(() => monitor.close());

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  monitor.change({ action: 'settings', enabled: false, desktop: true });
  monitor.change({
    action: 'create',
    alert: {
      id: 'cd-touch',
      scope,
      title: 'Cooldown Touch',
      message: 'crossed 105',
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 60,
    },
  });
  monitor.change({ action: 'settings', enabled: true });

  // Initial seed poll at 100: no trigger
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(notifications.length, 0);
  assert.equal(monitor.snapshot().rules[0].status.time, nowSec);

  // Trigger #1 at fakeNowMs
  bars[bars.length - 1] = makeBar(nowSec, 106);
  await monitor.poll();
  let snap = monitor.snapshot();
  assert.equal(snap.history.length, 1);
  assert.equal(notifications.length, 1);
  assert.equal(snap.history[0].time, nowSec);
  assert.equal(snap.history[0].at, fakeNowMs);
  assert.equal(snap.rules[0].alert.lastTriggeredAt, fakeNowMs / 1000);
  assert.equal(snap.rules[0].alert.lastTriggeredTime, nowSec);
  assert.equal(snap.rules[0].alert.lastTouchedTime, nowSec);
  assert.equal(snap.rules[0].alert.state, 'armed');

  // Within cooldown (30s < 60s): pull back and cross again -> touch consumed, trigger suppressed
  fakeNowMs += 30_000;
  bars.push(makeBar(nowSec + 60, 100), makeBar(nowSec + 120, 107));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.history.length, 1);
  assert.equal(notifications.length, 1);
  assert.equal(snap.rules[0].alert.lastTriggeredAt, (fakeNowMs - 30_000) / 1000);
  assert.equal(snap.rules[0].alert.lastTriggeredTime, nowSec);
  assert.equal(snap.rules[0].alert.lastTouchedTime, nowSec + 120);

  // Past cooldown (+35s => 65s total >= 60s): pull back and cross again -> triggers #2
  fakeNowMs += 35_000;
  bars.push(makeBar(nowSec + 180, 100), makeBar(nowSec + 240, 108));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.history.length, 2);
  assert.equal(notifications.length, 2);
  assert.equal(snap.history[0].time, nowSec + 240);
  assert.equal(snap.rules[0].alert.lastTriggeredAt, fakeNowMs / 1000);
  assert.equal(snap.rules[0].alert.lastTriggeredTime, nowSec + 240);
  assert.equal(snap.rules[0].alert.lastTouchedTime, nowSec + 240);

  // Edit preserves lastTriggeredAt / lastTriggeredTime / lastTouchedTime
  monitor.change({
    action: 'edit',
    alert: {
      id: 'cd-touch',
      scope,
      title: 'Cooldown Touch Updated',
      source: { kind: 'price', price: 109 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 60,
    },
  });
  const afterEdit = monitor.snapshot().rules[0].alert;
  assert.equal(afterEdit.lastTriggeredAt, fakeNowMs / 1000);
  assert.equal(afterEdit.lastTriggeredTime, nowSec + 240);
  assert.equal(afterEdit.lastTouchedTime, nowSec + 240);

  // Persisted state reloads trigger tracking without duplicate fire on same bars
  monitor.close();
  assert.deepEqual(listTmpFiles(dataDirectory), []);
  monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: payload => notifications.push(payload) }
  );
  t.after(() => monitor.close());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(monitor.snapshot().history.length, 2);
  assert.equal(notifications.length, 2);
});

test('corrupt state recovery creates timestamped backups, handles same-ms collisions, and recovers cleanly', t => {
  t.mock.method(console, 'error', () => {});
  const { dataDirectory, file } = makeTempStore(t, 'market-desk-corrupt-');

  // Ensure parent dataDirectory exists and test malformed JSON bytes
  monitorSeedAndDelete(file);
  const badJson = Buffer.from('{"enabled":true,"rules":[', 'utf8');
  writeFileSync(file, badJson);

  let monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  let snap = monitor.snapshot();
  assert.equal(snap.enabled, true);
  assert.deepEqual(snap.rules, []);
  assert.deepEqual(snap.history, []);
  assert.equal(typeof snap.recoveredFrom, 'string');
  assert.equal(existsSync(file), false);
  assert.equal(Buffer.compare(readFileSync(snap.recoveredFrom), badJson), 0);
  monitor.close();

  // Schema-invalid state + same-millisecond collision appends random hex suffix
  t.mock.method(Date.prototype, 'toISOString', () => '2026-11-26T13:37:00.000Z');
  const schemaInvalid1 = Buffer.from(JSON.stringify({ enabled: true, rules: 'not-array', history: [] }), 'utf8');
  const schemaInvalid2 = Buffer.from(JSON.stringify({ enabled: true, rules: [{ key: 'bad' }], history: [] }), 'utf8');

  writeFileSync(file, schemaInvalid1);
  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  const backup1 = monitor.snapshot().recoveredFrom;
  monitor.close();

  writeFileSync(file, schemaInvalid2);
  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  const backup2 = monitor.snapshot().recoveredFrom;
  t.after(() => monitor.close());

  assert.notEqual(backup1, backup2);
  assert.match(basename(backup1), /^alerts\.local\.json\.corrupt-2026-11-26T13-37-00-000Z$/);
  assert.match(basename(backup2), /^alerts\.local\.json\.corrupt-2026-11-26T13-37-00-000Z-[0-9a-f]{4}$/);
  assert.equal(Buffer.compare(readFileSync(backup1), schemaInvalid1), 0);
  assert.equal(Buffer.compare(readFileSync(backup2), schemaInvalid2), 0);
  assert.equal(listCorruptBackups(dataDirectory).length, 3);

  // Writing clean state afterwards succeeds without touching backups
  monitor.change({ action: 'settings', enabled: false, desktop: false });
  assert.equal(existsSync(file), true);
  assert.equal(listCorruptBackups(dataDirectory).length, 3);
  assert.deepEqual(listTmpFiles(dataDirectory), []);
});

test('notification callback receives single/multi summary payloads and respects desktop=false without spawning OS popups', async t => {
  const { file } = makeTempStore(t, 'market-desk-notify-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'AVAXUSDT'];
  const barsBySym = Object.fromEntries(symbols.map(sym => [sym, makeBars(now, 40, 100)]));
  const notifications = [];

  const monitor = createMonitor(
    async (_ex, sym) => ({ bars: barsBySym[sym].map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: payload => notifications.push(payload) }
  );
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: false, desktop: true });
  for (const sym of symbols) {
    monitor.change({
      action: 'create',
      alert: {
        id: `n-${sym}`,
        scope: { exchange: 'spot', symbol: sym, interval: '1m' },
        title: `${sym} Alert`,
        message: 'price crossed',
        source: { kind: 'price', price: 105 },
        condition: 'crossingUp',
        policy: 'onTouch',
        repeat: 'everyTime',
        cooldownSeconds: 0,
      },
    });
  }
  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.length, 0);

  // Single delivery passes full entry object
  barsBySym.BTCUSDT[barsBySym.BTCUSDT.length - 1] = makeBar(now, 106);
  await monitor.poll();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].symbol, 'BTCUSDT');
  assert.equal(notifications[0].exchange, 'spot');
  assert.equal(notifications[0].interval, '1m');
  assert.equal(notifications[0].title, 'BTCUSDT Alert');
  assert.equal(notifications[0].message, 'price crossed');
  assert.equal(notifications[0].value, 105);
  assert.equal(notifications[0].time, now);

  // Multi delivery aggregates count and caps unique symbols to 5
  for (const sym of symbols) {
    barsBySym[sym].push(makeBar(now + 60, 100), makeBar(now + 120, 107));
  }
  await monitor.poll();
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].symbol, '알림 6건');
  assert.equal(notifications[1].title.split(', ').length, 5);
  assert.equal(notifications[1].message, '백그라운드 알림에서 발생 기록을 확인하세요.');

  // desktop=false suppresses notify while still recording history
  monitor.change({ action: 'settings', desktop: false });
  barsBySym.ETHUSDT.push(makeBar(now + 180, 100), makeBar(now + 240, 108));
  await monitor.poll();
  assert.equal(notifications.length, 2);
  assert.equal(monitor.snapshot().history.length, 8);
});

function monitorSeedAndDelete(file) {
  const m = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  m.change({ action: 'settings', enabled: false, desktop: false });
  m.close();
}
