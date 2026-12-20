import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';

const makeBar = (time, value) => ({ time, open: value, high: value, low: value, close: value, volume: 10 });
const makeBars = (endTime, count, value = 100, step = 60) =>
  Array.from({ length: count }, (_, i) => makeBar(endTime - (count - 1 - i) * step, value));

function makeTempFile(t, prefix = 'market-desk-alerts-edge-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'alerts.json') };
}

test('rule validation rejects invalid source kinds, missing/invalid symbols or thresholds, and bad study/drawing inputs', t => {
  const { file } = makeTempFile(t);
  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  // Invalid source kinds
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'bad-kind', scope, source: { kind: 'unknown', price: 100 } } }),
    /Unknown alert source/
  );
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'raw-compound', scope, source: { kind: 'compound' } } }),
    /Unknown alert source/
  );
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'bad-barcond', scope, source: { kind: 'barCondition', id: 'nonexistent-bar-cond' } } }),
    /지원하지 않는 봉 조건/
  );

  // Missing / invalid exchange, symbol, interval, variant
  for (const badScope of [
    { exchange: 'spot', interval: '1m' }, // missing symbol
    { exchange: 'spot', symbol: '', interval: '1m' },
    { exchange: 'spot', symbol: 'BTC!USDT', interval: '1m' },
    { exchange: 'kr', symbol: 'AAPL', interval: 'D' },
    { exchange: 'upbit', symbol: 'BTCUSDT', interval: '1m' },
    { exchange: 'unknownEx', symbol: 'BTCUSDT', interval: '1m' },
    { exchange: 'spot', symbol: 'BTCUSDT', interval: '0m' },
    { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m', variant: { session: 'regular' } },
  ]) {
    assert.throws(
      () => monitor.change({ action: 'create', alert: { id: 'bad-scope', scope: badScope, source: { kind: 'price', price: 100 } } }),
      /지원하지 않습니다/
    );
  }
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'bad-variant', scope: { ...scope, variant: 'heikinAshi' }, source: { kind: 'price', price: 100 } } }),
    /Invalid alert scope variant/
  );

  // Missing or non-finite thresholds
  for (const badSource of [
    { kind: 'price' },
    { kind: 'price', price: NaN },
    { kind: 'price', price: Infinity },
    { kind: 'price', price: '100' },
  ]) {
    assert.throws(
      () => monitor.change({ action: 'create', alert: { id: 'bad-price', scope, source: badSource } }),
      /Alert bounds must be finite/
    );
  }
  for (const badIndSource of [
    { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi' },
    { kind: 'indicator', instanceId: 'rsi-1', plotKey: 'rsi', value: '50' },
  ]) {
    assert.throws(
      () => monitor.change({
        action: 'create',
        alert: { id: 'bad-ind-val', scope, source: badIndSource, condition: 'crossingUp' },
        study: { id: 'rsi', settings: { length: 14 } },
      }),
      /Alert bounds must be finite/
    );
  }

  // Indicator study / plotKey / settings validation
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-study', scope, source: { kind: 'indicator', instanceId: 's1', plotKey: 'supertrend', value: 1 }, condition: 'greaterThan' },
      study: { id: 'supertrend' },
    }),
    /백그라운드 감시 지표/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-plot', scope, source: { kind: 'indicator', instanceId: 'r1', plotKey: 'wrong', value: 50 }, condition: 'greaterThan' },
      study: { id: 'rsi', settings: { length: 14 } },
    }),
    /지표 출력/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-len', scope, source: { kind: 'indicator', instanceId: 'r1', plotKey: 'rsi', value: 50 }, condition: 'greaterThan' },
      study: { id: 'rsi', settings: { length: 1201 } },
    }),
    /지표 기간/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-src', scope, source: { kind: 'indicator', instanceId: 's1', plotKey: 'ma', value: 50 }, condition: 'greaterThan' },
      study: { id: 'sma', settings: { length: 20, source: 'vwap' } },
    }),
    /현재 봉 주기/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-tf', scope, source: { kind: 'indicator', instanceId: 's2', plotKey: 'ma', value: 50 }, condition: 'greaterThan' },
      study: { id: 'sma', settings: { length: 20, timeframe: '1h' } },
    }),
    /현재 봉 주기/
  );

  // Drawing geometry validation
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-draw', scope, source: { kind: 'drawing', drawingId: 'd1' }, condition: 'crossingUp' },
      geometry: {
        drawing: { id: 'd1', tool: 'extended-line', space: 'viewport', points: [{ time: 60, price: 100 }, { time: 120, price: 101 }] },
        xs: [-2, -1],
        refTime: 180,
      },
    }),
    /추세선/
  );
  assert.throws(
    () => monitor.change({
      action: 'create',
      alert: { id: 'bad-draw-log', scope, source: { kind: 'drawing', drawingId: 'd1' }, condition: 'crossingUp' },
      geometry: {
        drawing: { id: 'd1', tool: 'extended-line', points: [{ time: 60, price: 0 }, { time: 120, price: 101 }] },
        xs: [-2, -1],
        refTime: 180,
        log: true,
      },
    }),
    /추세선/
  );

  // Bulk validation & action validation
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [], interval: 'D', metric: 'price', condition: 'crossingUp', value: 100 }),
    /종목 1~100개/
  );
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [{ exchange: 'us', symbol: 'AAPL' }], interval: 'D', metric: 'rsi', condition: 'crossingUp', value: 101 }),
    /종목 1~100개/
  );
  assert.throws(
    () => monitor.change({ action: 'bulk', instruments: [{ exchange: 'us', symbol: 'AAPL' }], interval: 'D', metric: 'price', condition: 'crossingUp', value: NaN }),
    /종목 1~100개/
  );
  assert.throws(() => monitor.change({ action: 'unknown-action' }), /알림 또는 변경 항목/);

  // Create duplicate, edit missing, edit managed
  monitor.change({ action: 'create', alert: { id: 'p1', scope, source: { kind: 'price', price: 100 } } });
  const p1Key = monitor.snapshot().rules[0].key;
  assert.throws(
    () => monitor.change({ action: 'create', alert: { id: 'p1', scope, source: { kind: 'price', price: 101 } } }),
    /같은 알림이 이미 있습니다/
  );
  assert.throws(
    () => monitor.change({ action: 'edit', alert: { id: 'missing', scope, source: { kind: 'price', price: 101 } } }),
    /이미 삭제된 알림/
  );
  monitor.change({ action: 'bulk', instruments: [{ exchange: 'us', symbol: 'AAPL' }], interval: 'D', metric: 'price', condition: 'crossingUp', value: 150 });
  const batchRule = monitor.snapshot().rules.find(r => r.managed === 'batch');
  assert.throws(
    () => monitor.change({ action: 'edit', alert: { id: batchRule.alert.id, scope: batchRule.alert.scope, source: { kind: 'price', price: 160 } } }),
    /일괄·복합 알림은/
  );
  assert.ok(p1Key);
});

test('compound rule creation rejects invalid key counts, duplicates, missing/compound refs, mismatched scopes, and corrupt persisted compound state', t => {
  const { dir, file } = makeTempFile(t, 'market-desk-compound-edge-');
  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  const base = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  monitor.change({ action: 'create', alert: { id: 'r1', scope: base, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });
  monitor.change({ action: 'create', alert: { id: 'r2', scope: base, source: { kind: 'price', price: 110 }, condition: 'crossingDown' } });
  monitor.change({ action: 'create', alert: { id: 'r3-sym', scope: { ...base, symbol: 'ETHUSDT' }, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });
  monitor.change({ action: 'create', alert: { id: 'r4-ex', scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' }, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });
  monitor.change({ action: 'create', alert: { id: 'r5-iv', scope: { ...base, interval: '5m' }, source: { kind: 'price', price: 100 }, condition: 'crossingUp' } });

  const [k1, k2, kSym, kEx, kIv] = monitor.snapshot().rules.map(r => r.key);

  assert.throws(() => monitor.change({ action: 'combine', keys: [k1] }), /서로 다른 알림 조건 두 개/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, k2, kSym] }), /서로 다른 알림 조건 두 개/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, k1] }), /서로 다른 알림 조건 두 개/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'always' }), /반복 방식/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, 'spot/BTCUSDT/1m/does-not-exist'] }), /저장된 단일 조건 두 개/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, kSym] }), /거래소, 종목, 봉 주기/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, kEx] }), /거래소, 종목, 봉 주기/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, kIv] }), /거래소, 종목, 봉 주기/);

  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'once' });
  const compKey = monitor.snapshot().rules.find(r => r.managed === 'compound').key;
  assert.throws(() => monitor.change({ action: 'combine', keys: [k1, compKey] }), /저장된 단일 조건 두 개/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [k2, k1], repeat: 'once' }), /이미 등록/);
  monitor.close();

  // Persisted corrupt compound rule (parts length != 2 or invalid source.kind) triggers recovery backup
  writeFileSync(file, JSON.stringify({
    enabled: true,
    desktop: false,
    history: [],
    rules: [{
      key: 'spot/BTCUSDT/1m/bad-and',
      managed: 'compound',
      parts: [{ alert: { id: 'p1', scope: base, source: { kind: 'price', price: 100 }, state: 'armed' } }],
      alert: { id: 'bad-and', scope: base, source: { kind: 'compound' }, state: 'armed' },
    }],
  }), 'utf8');

  const recovered = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => recovered.close());
  assert.deepEqual(recovered.snapshot().rules, []);
  assert.match(recovered.snapshot().recoveredFrom, /\.corrupt-/);
  assert.equal(readdirSync(dir).filter(f => f.startsWith('alerts.json.corrupt-')).length, 1);
});

test('expiresAt prunes expired rules from polling, blocks re-enable until updated, and persists expired state across restarts', async t => {
  const { file } = makeTempFile(t, 'market-desk-expiry-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = makeBars(now, 40, 100);
  const loadedSymbols = [];
  const load = async (_exchange, symbol) => {
    loadedSymbols.push(symbol);
    return { bars: bars.map(b => ({ ...b })) };
  };

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({
    action: 'create',
    alert: {
      id: 'exp-only',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 90 },
      condition: 'greaterThan',
      expiresAt: Date.now() / 1000 - 10,
    },
  });
  monitor.change({
    action: 'create',
    alert: {
      id: 'live-only',
      scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' },
      source: { kind: 'price', price: 200 },
      condition: 'crossingUp',
      expiresAt: Date.now() / 1000 + 3600,
    },
  });

  const expRule = monitor.snapshot().rules.find(r => r.alert.id === 'exp-only');
  assert.throws(() => monitor.change({ action: 'toggle', key: expRule.key, enabled: true }), /만료 시각/);

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Expired BTCUSDT scope must not be loaded; active ETHUSDT scope is loaded.
  assert.deepEqual(loadedSymbols, ['ETHUSDT']);
  const afterPoll = monitor.snapshot();
  assert.equal(afterPoll.rules.find(r => r.alert.id === 'exp-only').alert.state, 'expired');
  assert.equal(afterPoll.rules.find(r => r.alert.id === 'live-only').alert.state, 'armed');
  assert.equal(afterPoll.history.length, 0);

  // Disk persistence and restart retain expired state and still skip expired scope
  monitor.close();
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.rules.find(r => r.alert.id === 'exp-only').alert.state, 'expired');

  loadedSymbols.length = 0;
  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(loadedSymbols, ['ETHUSDT']);
  assert.equal(monitor.snapshot().rules.find(r => r.alert.id === 'exp-only').alert.state, 'expired');

  // Extending expiresAt via edit re-arms the rule and resumes loading its scope
  monitor.change({
    action: 'edit',
    alert: {
      id: 'exp-only',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 90 },
      condition: 'greaterThan',
      state: 'armed',
      expiresAt: Date.now() / 1000 + 3600,
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(loadedSymbols.includes('BTCUSDT'));
  assert.equal(monitor.snapshot().rules.find(r => r.alert.id === 'exp-only').alert.state, 'armed');
});

test('per-rule disabled (paused) vs global enabled persistence across edits, polls, and restarts', async t => {
  const { file } = makeTempFile(t, 'market-desk-pause-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = makeBars(now, 40, 100);
  let loads = 0;
  const load = async () => {
    loads++;
    return { bars: bars.map(b => ({ ...b })) };
  };

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({
    action: 'create',
    alert: {
      id: 'rule-a',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });

  const key = monitor.snapshot().rules[0].key;
  // Disable rule while global monitor is enabled
  monitor.change({ action: 'toggle', key, enabled: false });
  assert.equal(monitor.snapshot().rules[0].alert.state, 'disabled');

  // Edit with previousState === next.alert.state preserves disabled state
  monitor.change({
    action: 'edit',
    previousState: 'armed',
    alert: {
      id: 'rule-a',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 104 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
      state: 'armed',
    },
  });
  assert.equal(monitor.snapshot().rules[0].alert.state, 'disabled');

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  bars[bars.length - 1] = makeBar(now, 108);
  await monitor.poll();
  // No armed rules -> load is skipped and nothing triggers
  assert.equal(loads, 0);
  assert.equal(monitor.snapshot().history.length, 0);

  // Restart preserves enabled=true and rule state=disabled
  monitor.close();
  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads, 0);
  assert.equal(monitor.snapshot().enabled, true);
  assert.equal(monitor.snapshot().rules[0].alert.state, 'disabled');

  // Re-enabling rule resumes polling and triggers on next crossing
  bars[bars.length - 1] = makeBar(now, 100);
  monitor.change({ action: 'toggle', key, enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(loads, 1);
  assert.equal(monitor.snapshot().rules[0].alert.state, 'armed');

  bars.push(makeBar(now + 60, 108));
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 1);

  // Global pause persists enabled=false across restart and blocks polls
  monitor.change({ action: 'settings', enabled: false });
  const loadsAtPause = loads;
  await monitor.poll();
  assert.equal(loads, loadsAtPause);
  monitor.close();

  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(monitor.snapshot().enabled, false);
  await monitor.poll();
  assert.equal(loads, loadsAtPause);
});

test('history caps at 200 entries and deduplicates already-triggered bars across restarts', async t => {
  const { file } = makeTempFile(t, 'market-desk-history-cap-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  // Seed 199 existing history entries on disk
  const seedHistory = Array.from({ length: 199 }, (_, i) => ({
    symbol: 'BTCUSDT',
    exchange: 'spot',
    interval: '1m',
    title: `seed-${i}`,
    message: 'seed',
    value: 100,
    time: now - (300 - i) * 60,
    at: 1700000000000 - i,
  }));
  writeFileSync(file, JSON.stringify({ enabled: false, desktop: false, rules: [], history: seedHistory }), 'utf8');

  const bars = makeBars(now, 40, 100);
  const load = async () => ({ bars: bars.map(b => ({ ...b })) });

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({
    action: 'create',
    alert: {
      id: 'every-1',
      scope,
      title: 'Every Cross',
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
      id: 'once-1',
      scope,
      title: 'Once Cross',
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
    },
  });
  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(monitor.snapshot().history.length, 199);

  // Trigger both alerts (+2 entries -> 201 total, capped at 200, newest unshifted to index 0)
  bars[bars.length - 1] = makeBar(now, 106);
  await monitor.poll();
  let snap = monitor.snapshot();
  assert.equal(snap.history.length, 200);
  assert.equal(snap.history[0].time, now);
  assert.equal(snap.history.at(-1).title, 'seed-197'); // oldest seed-198 evicted
  assert.equal(snap.rules.find(r => r.alert.id === 'once-1').alert.state, 'triggered');

  // Restart and poll identical bars -> zero duplicates (history stays 200, no re-trigger)
  monitor.close();
  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.history.length, 200);
  assert.equal(snap.history[0].time, now);

  // Next bar pulls back then crosses again -> only every-1 fires, oldest seed-196 evicted
  bars.push(makeBar(now + 60, 100), makeBar(now + 120, 107));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.history.length, 200);
  assert.equal(snap.history[0].time, now + 120);
  assert.equal(snap.history[0].title, 'Every Cross');
  assert.equal(snap.history[1].time, now);
  assert.equal(snap.history.at(-1).title, 'seed-196');
});

test('notify callback receives single-entry and multi-symbol capped summary payloads and respects desktop=false', async t => {
  const { file } = makeTempFile(t, 'market-desk-notify-shape-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'ADAUSDT', 'DOGEUSDT'];
  const barsBySym = Object.fromEntries(symbols.map(s => [s, makeBars(now, 40, 100)]));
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
        id: `cross-${sym}`,
        scope: { exchange: 'spot', symbol: sym, interval: '1m' },
        title: `${sym} 돌파`,
        message: '상향 돌파 감지',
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

  // 1) Single trigger payload shape
  barsBySym.BTCUSDT[barsBySym.BTCUSDT.length - 1] = makeBar(now, 106);
  await monitor.poll();
  assert.equal(notifications.length, 1);
  const single = notifications[0];
  assert.equal(single.symbol, 'BTCUSDT');
  assert.equal(single.exchange, 'spot');
  assert.equal(single.interval, '1m');
  assert.equal(single.title, 'BTCUSDT 돌파');
  assert.equal(single.message, '상향 돌파 감지');
  assert.equal(single.value, 105);
  assert.equal(single.time, now);
  assert.ok(Number.isFinite(single.at) && single.at > 0);

  // 2) Multi-trigger (>5 symbols) summary payload shape caps title symbols at 5
  barsBySym.BTCUSDT.push(makeBar(now + 60, 100), makeBar(now + 120, 107));
  for (const sym of symbols.slice(1)) {
    barsBySym[sym].push(makeBar(now + 60, 100), makeBar(now + 120, 107));
  }
  await monitor.poll();
  assert.equal(notifications.length, 2);
  const summary = notifications[1];
  assert.equal(summary.symbol, '알림 6건');
  assert.equal(summary.message, '백그라운드 알림에서 발생 기록을 확인하세요.');
  const listed = summary.title.split(', ');
  assert.equal(listed.length, 5);
  assert.equal(new Set(listed).size, 5);
  assert.equal(summary.value, undefined);

  // 3) desktop=false suppresses notify while still recording history
  const prevHistory = monitor.snapshot().history.length;
  monitor.change({ action: 'settings', desktop: false });
  barsBySym.ETHUSDT.push(makeBar(now + 180, 100), makeBar(now + 240, 108));
  await monitor.poll();
  assert.equal(notifications.length, 2);
  assert.equal(monitor.snapshot().history.length, prevHistory + 1);
});

test('close() cancels active interval timers, handles AbortSignal load cancellation cleanly, and suppresses late notifications', async t => {
  const { file } = makeTempFile(t, 'market-desk-timer-abort-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = makeBars(now, 40, 100);
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  let loadCalls = 0;
  let notifyCalls = 0;
  let resolveSecondStarted;
  const secondStarted = new Promise(r => { resolveSecondStarted = r; });
  const ac = new AbortController();

  const monitor = createMonitor(
    async () => {
      loadCalls++;
      if (loadCalls === 2) {
        resolveSecondStarted();
        return await new Promise((_, reject) => {
          const onAbort = () => reject(new DOMException('The operation was aborted', 'AbortError'));
          if (ac.signal.aborted) return onAbort();
          ac.signal.addEventListener('abort', onAbort, { once: true });
        });
      }
      return { bars: bars.map(b => ({ ...b })) };
    },
    file,
    40,
    { notify: () => { notifyCalls++; } }
  );
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: false, desktop: true });
  monitor.change({
    action: 'create',
    alert: {
      id: 'timer-1',
      scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      source: { kind: 'price', price: 105 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 0,
    },
  });
  monitor.change({ action: 'settings', enabled: true });

  // Wait deterministically for initial microtask poll (#1) and interval timer tick (#2, blocked on AbortSignal)
  await secondStarted;
  assert.equal(loadCalls, 2);

  // Aborting an in-flight load while open records error in status cleanly without unhandledRejection
  ac.abort();
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  const statusAfterAbort = monitor.snapshot().rules[0].status;
  assert.match(statusAfterAbort.error, /aborted/i);

  // Subsequent timer tick (#3) recovers cleanly and triggers on crossing bar
  bars[bars.length - 1] = makeBar(now, 107);
  await new Promise(r => setTimeout(r, 60));
  assert.ok(notifyCalls >= 1);

  // close() clears active interval timer and prevents further load/notify calls
  monitor.close();
  monitor.close(); // idempotent
  const loadsAtClose = loadCalls;
  const notifiesAtClose = notifyCalls;
  assert.throws(() => monitor.change({ action: 'settings', enabled: false }), /종료/);

  await new Promise(r => setTimeout(r, 100));
  assert.equal(loadCalls, loadsAtClose);
  assert.equal(notifyCalls, notifiesAtClose);
  assert.deepEqual(unhandled, []);
});
