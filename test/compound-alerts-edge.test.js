import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import { createCompoundRule, watchCompound } from '../feeds/compound-alerts.mjs';

const bar = (time, close) => ({ time, open: close, high: close, low: close, close, volume: 10 });

function makeSingleRule(id, overrides = {}) {
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m', ...overrides.scope };
  return {
    key: [scope.exchange, scope.symbol, scope.interval, id].join('/'),
    alert: {
      id,
      scope,
      title: overrides.title ?? id,
      source: overrides.source ?? { kind: 'price', price: 100 },
      condition: overrides.condition ?? 'greaterThan',
      policy: 'onBarClose',
      repeat: overrides.repeat ?? 'everyTime',
      state: overrides.state ?? 'armed',
    },
    ...(overrides.study ? { study: overrides.study } : {}),
    ...(overrides.geometry ? { geometry: overrides.geometry } : {}),
    ...(overrides.managed ? { managed: overrides.managed } : {}),
  };
}

test('watchCompound deduplicates repeated bars, out-of-order older hits, missing bar timestamps, and repeat once vs everyTime', () => {
  const r1 = makeSingleRule('a');
  const r2 = makeSingleRule('b');
  const bars = [bar(100, 99), bar(160, 101), bar(220, 102), bar(280, 103), bar(340, 104)];

  // 1. repeat: 'everyTime' deduplication across repeated bars, out-of-order older timestamps, and missing bar time
  const everyRule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
  const everyEvents = [];
  const scriptedHits = [
    { part0: [160, 220, 999], part1: [220, 160, 999], closed0: 220, closed1: 220 },
    // Repeated poll with same bars + out-of-order older hit (160) already <= lastClosedTime (220)
    { part0: [220, 160], part1: [160, 220], closed0: 220, closed1: 220 },
    // Part0 advances to 340, part1 only closes 280 -> compound lastClosedTime becomes min(340, 280) = 280
    { part0: [280], part1: [280], closed0: 340, closed1: 280 },
    // Out-of-order hit at 280 is ignored, new hit at 340 fires when part1 catches up
    { part0: [280, 340], part1: [340, 280], closed0: 340, closed1: 340 },
  ];
  let step = 0;
  const everyWatcher = watchCompound(everyRule, bars, e => everyEvents.push(e), (part, _seed, onHit) => {
    const idx = part.alert.id === 'a' ? 0 : 1;
    return {
      advance() {
        const s = scriptedHits[step];
        for (const t of idx === 0 ? s.part0 : s.part1) onHit({ time: t });
        part.alert.lastClosedTime = idx === 0 ? s.closed0 : s.closed1;
      },
      close() {},
    };
  });

  for (let i = 0; i < scriptedHits.length; i++) {
    step = i;
    everyWatcher.advance(bars);
  }
  everyWatcher.close();

  // 999 is absent from bars so skipped; repeated/older timestamps <= lastClosedTime are deduplicated
  assert.deepEqual(
    everyEvents.map(e => ({ time: e.time, price: e.price })),
    [
      { time: 160, price: 101 },
      { time: 220, price: 102 },
      { time: 280, price: 103 },
      { time: 340, price: 104 },
    ],
  );
  assert.equal(everyRule.alert.lastClosedTime, 340);
  assert.equal(everyRule.alert.lastTriggeredTime, 340);
  assert.equal(everyRule.alert.state, 'armed');

  // 2. repeat: 'once' fires at most once even when multiple intersecting hits occur in a single advance
  const onceRule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });
  const onceEvents = [];
  let childAdvanceCalls = 0;
  const onceWatcher = watchCompound(onceRule, bars, e => onceEvents.push(e), (part, _seed, onHit) => ({
    advance() {
      childAdvanceCalls++;
      onHit({ time: 160 });
      onHit({ time: 220 });
      part.alert.lastClosedTime = 220;
    },
    close() {},
  }));

  onceWatcher.advance(bars);
  assert.equal(onceEvents.length, 1);
  assert.equal(onceEvents[0].time, 160);
  assert.equal(onceRule.alert.state, 'triggered');
  assert.equal(childAdvanceCalls, 2);

  // Subsequent advance calls must short-circuit because state !== 'armed'
  onceWatcher.advance(bars);
  assert.equal(onceEvents.length, 1);
  assert.equal(childAdvanceCalls, 2);
  onceWatcher.close();
});

test('createMonitor evaluates multi-rule compound alerts across out-of-order and duplicate bars with once vs everyTime deduplication', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-compound-bars-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  let currentBars = Array.from({ length: 45 }, (_, i) => bar(now - (44 - i) * 60, 95));
  const monitor = createMonitor(async () => ({ bars: structuredClone(currentBars) }), file, 3600000, { notify: () => {} });
  t.after(() => {
    monitor.close();
    rmSync(dir, { recursive: true, force: true });
  });

  monitor.change({ action: 'settings', desktop: false, enabled: false });
  monitor.change({
    action: 'create',
    alert: { id: 'p1', scope, title: '가격>100', source: { kind: 'price', price: 100 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime' },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'e1', scope, title: 'EWO>0', source: { kind: 'indicator', instanceId: 'ewo-1', plotKey: 'ewo', value: 0 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime' },
    study: { id: 'ewo' },
  });

  const singleKeys = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: singleKeys, repeat: 'once' });
  monitor.change({ action: 'combine', keys: singleKeys, repeat: 'everyTime' });
  for (const key of singleKeys) monitor.change({ action: 'remove', key });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Feed out-of-order bars with a duplicate timestamp where the later bar (105) replaces the stale one (90)
  currentBars = [
    ...currentBars,
    bar(now + 180, 96),
    bar(now + 60, 90),
    bar(now + 120, 106),
    bar(now + 60, 105),
  ];
  await monitor.poll();

  const afterFirst = monitor.snapshot();
  const onceCompound = afterFirst.rules.find(r => r.alert.repeat === 'once');
  const everyCompound = afterFirst.rules.find(r => r.alert.repeat === 'everyTime');
  assert.equal(onceCompound.alert.state, 'triggered');
  assert.equal(everyCompound.alert.state, 'armed');
  // 'once' fires 1 time (now+60), 'everyTime' fires 2 times (now+60 and now+120; now+180 is unclosed)
  assert.equal(afterFirst.history.length, 3);
  assert.deepEqual(afterFirst.history.map(h => h.time).sort((a, b) => a - b), [now + 60, now + 60, now + 120]);

  // Repeated poll with identical bars (and reversed order) must not emit duplicates
  currentBars = [...currentBars].reverse();
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 3);

  // Add a genuinely new matching bar (now+240 closes now+180=96, then now+300 closes now+240=108)
  currentBars.push(bar(now + 300, 97), bar(now + 240, 108));
  await monitor.poll();

  const afterSecond = monitor.snapshot();
  assert.equal(afterSecond.history.length, 4);
  assert.equal(afterSecond.history[0].time, now + 240);
  assert.equal(afterSecond.history[0].value, 108);
});

test('parent rule state disabled/expired and compound rule state disabled/expired handling', async t => {
  const disabledParent = makeSingleRule('dis', { state: 'disabled' });
  const expiredParent = makeSingleRule('exp', { state: 'expired' });
  const compound = createCompoundRule([disabledParent, expiredParent], { keys: [disabledParent.key, expiredParent.key], repeat: 'everyTime' });

  // Compound rule clones independent armed parts even when parents were disabled/expired
  assert.equal(compound.alert.state, 'armed');
  assert.deepEqual(compound.parts.map(p => p.alert.state), ['armed', 'armed']);

  // When compound rule itself is disabled or expired, watchCompound.advance does nothing
  for (const state of ['disabled', 'expired']) {
    const gated = structuredClone(compound);
    gated.alert.state = state;
    let advanced = 0;
    let fired = 0;
    const watcher = watchCompound(gated, [bar(100, 99)], () => fired++, () => ({
      advance() { advanced++; },
      close() {},
    }));
    watcher.advance([bar(100, 99), bar(160, 105)]);
    watcher.close();
    assert.equal(advanced, 0);
    assert.equal(fired, 0);
  }

  // In createMonitor, expired compound rules (expiresAt in the past) transition to 'expired' and do not fire
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-compound-exp-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const bars = [bar(now - 120, 95), bar(now - 60, 95), bar(now, 95)];

  // Pre-seed state file with an armed compound rule whose expiresAt is already in the past
  const p1 = makeSingleRule('p1', { state: 'disabled' });
  const p2 = makeSingleRule('p2', { state: 'expired' });
  const expiredCompound = createCompoundRule([p1, p2], { keys: [p1.key, p2.key], repeat: 'everyTime' });
  expiredCompound.alert.expiresAt = Math.floor(Date.now() / 1000) - 60;
  writeFileSync(file, JSON.stringify({ enabled: true, desktop: false, rules: [p1, p2, expiredCompound], history: [] }), 'utf8');

  const monitor = createMonitor(async () => ({ bars: structuredClone(bars) }), file, 3600000, { notify: () => {} });
  t.after(() => {
    monitor.close();
    rmSync(dir, { recursive: true, force: true });
  });

  bars.push(bar(now + 60, 120), bar(now + 120, 125));
  await monitor.poll();

  const snap = monitor.snapshot();
  assert.equal(snap.history.length, 0);
  assert.equal(snap.rules.find(r => r.key === expiredCompound.key).alert.state, 'expired');
  assert.equal(snap.rules.find(r => r.key === p1.key).alert.state, 'disabled');
  assert.equal(snap.rules.find(r => r.key === p2.key).alert.state, 'expired');
});

test('disabling or deleting constituent and compound rules cleans up watchers without crashing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-compound-cleanup-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const bars = Array.from({ length: 10 }, (_, i) => bar(now - (9 - i) * 60, 95));

  const monitor = createMonitor(async () => ({ bars: structuredClone(bars) }), file, 3600000, { notify: () => {} });
  t.after(() => {
    monitor.close();
    rmSync(dir, { recursive: true, force: true });
  });

  monitor.change({ action: 'settings', desktop: false, enabled: true });
  monitor.change({
    action: 'create',
    alert: { id: 'c1', scope, title: 'C1', source: { kind: 'price', price: 100 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime' },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'c2', scope, title: 'C2', source: { kind: 'price', price: 110 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime' },
  });
  const [k1, k2] = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'everyTime' });
  const compoundKey = monitor.snapshot().rules.find(r => r.managed === 'compound').key;

  await new Promise(resolve => setImmediate(resolve));

  // Disable one constituent rule (k1) and delete the other (k2)
  monitor.change({ action: 'toggle', key: k1, enabled: false });
  monitor.change({ action: 'remove', key: k2 });

  bars.push(bar(now + 60, 115), bar(now + 120, 116));
  await monitor.poll();

  let snap = monitor.snapshot();
  assert.equal(snap.rules.some(r => r.key === k2), false);
  assert.equal(snap.rules.find(r => r.key === k1).alert.state, 'disabled');
  // Only the compound rule fired on now+60 (c1 disabled, c2 deleted)
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0].title, 'C1 AND C2');
  assert.equal(snap.history[0].time, now + 60);

  // Disable the compound rule itself -> disarms evaluation without crashing
  monitor.change({ action: 'toggle', key: compoundKey, enabled: false });
  bars.push(bar(now + 180, 120), bar(now + 240, 121));
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 1);

  // Re-arm and then delete the compound rule -> cleans up watchers and survives further polls
  monitor.change({ action: 'toggle', key: compoundKey, enabled: true });
  await new Promise(resolve => setImmediate(resolve));
  monitor.change({ action: 'remove', key: compoundKey });
  bars.push(bar(now + 300, 125));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.rules.some(r => r.key === compoundKey), false);
  assert.equal(snap.history.length, 1);
});

test('watchCompound closes already-created child watchers on close() and on constructor error, and disarms if a part is disabled', () => {
  const r1 = makeSingleRule('w1');
  const r2 = makeSingleRule('w2');
  const rule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });

  // 1. close() closes both child watchers
  let closed = 0;
  const w = watchCompound(rule, [bar(100, 99)], () => {}, () => ({
    advance() {},
    close() { closed++; },
  }));
  w.close();
  assert.equal(closed, 2);

  // 2. If second part watcher throws during setup, first watcher is closed cleanly
  let firstClosed = 0;
  let calls = 0;
  assert.throws(() => watchCompound(rule, [bar(100, 99)], () => {}, () => {
    calls++;
    if (calls === 1) return { advance() {}, close() { firstClosed++; } };
    throw new Error('boom-part-2');
  }), /boom-part-2/);
  assert.equal(firstClosed, 1);

  // 3. Disabling one constituent part inside rule.parts disarms intersection without crashing
  const disarmedRule = structuredClone(rule);
  disarmedRule.parts[1].alert.state = 'disabled';
  const fired = [];
  const w2 = watchCompound(disarmedRule, [bar(100, 99)], e => fired.push(e), (part, _seed, onHit) => ({
    advance() {
      if (part.alert.state === 'armed') onHit({ time: 160 });
    },
    close() {},
  }));
  w2.advance([bar(100, 99), bar(160, 105)]);
  w2.close();
  assert.equal(fired.length, 0);
});

test('createCompoundRule validates invalid rule shapes, missing keys, repeat options, and mismatched market-symbol-interval', () => {
  const base = makeSingleRule('base');
  const peer = makeSingleRule('peer', { condition: 'crossingUp' });
  const diffExchange = makeSingleRule('ex', { scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' } });
  const diffSymbol = makeSingleRule('sym', { scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' } });
  const diffInterval = makeSingleRule('int', { scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '15m' } });
  const compound = createCompoundRule([base, peer], { keys: [base.key, peer.key], repeat: 'everyTime' });
  const rules = [base, peer, diffExchange, diffSymbol, diffInterval, compound];

  // Invalid keys shapes
  for (const badKeys of [undefined, null, 'not-array', {}, [], [base.key], [base.key, peer.key, diffSymbol.key], [base.key, base.key]]) {
    assert.throws(() => createCompoundRule(rules, { keys: badKeys }), /서로 다른 알림 조건 두 개를 선택하세요/);
  }
  assert.throws(() => createCompoundRule(rules, undefined), TypeError);

  // Invalid repeat values
  for (const badRepeat of ['always', '', null, 123]) {
    assert.throws(() => createCompoundRule(rules, { keys: [base.key, peer.key], repeat: badRepeat }), /반복 방식을 확인하세요/);
  }

  // Missing keys or compound parent rules
  for (const badPair of [[base.key, 'spot/BTCUSDT/1m/missing'], ['missing', peer.key], [base.key, undefined], [base.key, compound.key]]) {
    assert.throws(() => createCompoundRule(rules, { keys: badPair }), /저장된 단일 조건 두 개를 선택하세요/);
  }

  // Mismatched exchange, symbol, and interval
  for (const other of [diffExchange, diffSymbol, diffInterval]) {
    assert.throws(() => createCompoundRule(rules, { keys: [base.key, other.key] }), /두 조건의 거래소, 종목, 봉 주기가 같아야 합니다/);
  }

  // Duplicate everyTime combination even with reversed key order
  assert.throws(() => createCompoundRule(rules, { keys: [peer.key, base.key], repeat: 'everyTime' }), /같은 조건 조합과 반복 방식이 이미 등록되어 있습니다/);
});

test('createMonitor recovers cleanly from persisted invalid compound rule shapes', async t => {
  const r1 = makeSingleRule('a');
  const r2 = makeSingleRule('b');
  const validCompound = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });

  const invalidCases = [
    () => { const bad = structuredClone(validCompound); bad.parts = [bad.parts[0]]; return bad; },
    () => { const bad = structuredClone(validCompound); bad.parts.push(structuredClone(bad.parts[0])); return bad; },
    () => { const bad = structuredClone(validCompound); bad.alert.source = { kind: 'price', price: 100 }; return bad; },
    () => { const bad = structuredClone(validCompound); bad.parts[1] = { alert: { id: 'x' } }; return bad; },
    () => { const bad = structuredClone(validCompound); delete bad.key; return bad; },
  ];

  for (const [i, makeInvalid] of invalidCases.entries()) {
    const dir = mkdtempSync(join(tmpdir(), `market-desk-corrupt-${i}-`));
    const file = join(dir, 'alerts.json');
    writeFileSync(file, JSON.stringify({ enabled: true, desktop: false, rules: [makeInvalid()], history: [] }), 'utf8');

    const monitor = createMonitor(async () => ({ bars: [bar(Math.floor(Date.now() / 1000), 100)] }), file, 3600000, { notify: () => {} });
    t.after(() => {
      monitor.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const snap = monitor.snapshot();
    assert.ok(snap.recoveredFrom && existsSync(snap.recoveredFrom));
    assert.deepEqual(snap.rules, []);
    await monitor.poll();
    monitor.close();
  }
});
