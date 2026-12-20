import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import { createCompoundRule, watchCompound } from '../feeds/compound-alerts.mjs';

const makeBar = (time, close) => ({
  time,
  open: close,
  high: close,
  low: close,
  close,
  volume: 10,
});

function makeRule(id, overrides = {}) {
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m', ...overrides.scope };
  return {
    key: [scope.exchange, scope.symbol, scope.interval, id].join('/'),
    alert: {
      id,
      scope,
      title: overrides.title ?? id,
      source: overrides.source ?? { kind: 'price', price: 100 },
      condition: overrides.condition ?? 'greaterThan',
      policy: overrides.policy ?? 'onTouch',
      repeat: overrides.repeat ?? 'once',
      state: overrides.state ?? 'disabled',
      ...(overrides.cooldownSeconds !== undefined ? { cooldownSeconds: overrides.cooldownSeconds } : {}),
    },
    ...(overrides.study ? { study: overrides.study } : {}),
    ...(overrides.geometry ? { geometry: overrides.geometry } : {}),
    ...(overrides.managed ? { managed: overrides.managed } : {}),
  };
}

function makeTempAlertsFile(t, prefix = 'market-desk-compound-lifecycle-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'alerts.json') };
}

test('createCompoundRule builds deterministic normalized compound rules and clones parts independently', () => {
  const rB = makeRule('beta', {
    title: 'Beta EWO',
    source: { kind: 'indicator', instanceId: 'ewo-1', plotKey: 'ewo', value: 0 },
    study: { id: 'ewo', settings: { fast: 5, slow: 35 } },
    cooldownSeconds: 30,
  });
  const rA = makeRule('alpha', {
    title: 'Alpha Price',
    source: { kind: 'price', price: 100 },
    condition: 'crossingUp',
    policy: 'onTouch',
    repeat: 'once',
    state: 'expired',
    cooldownSeconds: 60,
  });

  // Default repeat is 'everyTime', key order is sorted before hashing/titling
  const defaultRule = createCompoundRule([rB, rA], { keys: [rB.key, rA.key] });
  const reversedSame = createCompoundRule([rB, rA], { keys: [rA.key, rB.key] });
  assert.equal(defaultRule.key, reversedSame.key);
  assert.equal(defaultRule.alert.id, reversedSame.alert.id);
  assert.match(defaultRule.alert.id, /^and-[0-9a-f]{24}$/);
  assert.equal(defaultRule.key, `spot/BTCUSDT/1m/${defaultRule.alert.id}`);
  assert.equal(defaultRule.managed, 'compound');
  assert.equal(defaultRule.alert.repeat, 'everyTime');
  assert.equal(defaultRule.alert.policy, 'onBarClose');
  assert.equal(defaultRule.alert.state, 'armed');
  assert.deepEqual(defaultRule.alert.source, { kind: 'compound' });
  assert.equal(defaultRule.alert.title, 'Alpha Price AND Beta EWO');

  // Parts are sorted by parent key and normalized to independent armed onBarClose everyTime watchers
  assert.equal(defaultRule.parts.length, 2);
  assert.equal(defaultRule.parts[0].alert.id, 'alpha');
  assert.equal(defaultRule.parts[1].alert.id, 'beta');
  assert.deepEqual(defaultRule.parts[1].study, { id: 'ewo', settings: { fast: 5, slow: 35 } });
  for (const part of defaultRule.parts) {
    assert.equal(part.alert.state, 'armed');
    assert.equal(part.alert.policy, 'onBarClose');
    assert.equal(part.alert.repeat, 'everyTime');
    assert.equal(part.alert.cooldownSeconds, 0);
  }

  // Mutating parent objects does not affect cloned compound parts
  rB.study.settings.fast = 99;
  rA.alert.scope.symbol = 'ETHUSDT';
  assert.equal(defaultRule.parts[1].study.settings.fast, 5);
  assert.equal(defaultRule.parts[0].alert.scope.symbol, 'BTCUSDT');

  // 복제 독립성 확인이 끝났으므로, 아래의 같은 범위 쌍 검증이 유효하도록 변경한 부모 값을 되돌린다.
  rB.study.settings.fast = 5;
  rA.alert.scope.symbol = 'BTCUSDT';

  // Same pair with 'once' produces a distinct rule key and id
  const onceRule = createCompoundRule([rB, rA], { keys: [rA.key, rB.key], repeat: 'once' });
  assert.notEqual(onceRule.key, defaultRule.key);
  assert.equal(onceRule.alert.repeat, 'once');
});

test('createCompoundRule enforces scope, duplicate, parent-type, and supported repeat mode validation', () => {
  const base = makeRule('base', { state: 'armed' });
  const peer = makeRule('peer', { condition: 'crossingDown', state: 'armed' });
  const diffExchange = makeRule('ex', { scope: { exchange: 'us', symbol: 'BTCUSDT', interval: '1m' } });
  const diffSymbol = makeRule('sym', { scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' } });
  const diffInterval = makeRule('int', { scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' } });

  const existingOnce = createCompoundRule([base, peer], { keys: [base.key, peer.key], repeat: 'once' });
  const existingEvery = createCompoundRule([base, peer], { keys: [base.key, peer.key], repeat: 'everyTime' });
  const rules = [base, peer, diffExchange, diffSymbol, diffInterval, existingOnce, existingEvery];

  // Key count / uniqueness validation
  for (const badKeys of [undefined, null, 'spot/BTCUSDT/1m/base', [], [base.key], [base.key, base.key], [base.key, peer.key, diffSymbol.key]]) {
    assert.throws(() => createCompoundRule(rules, { keys: badKeys }), /서로 다른 알림 조건 두 개를 선택하세요/);
  }
  assert.throws(() => createCompoundRule(rules), TypeError);

  // Only 'once' and 'everyTime' are supported ('every' and other strings must be rejected)
  for (const unsupportedRepeat of ['every', 'always', '', null, 1, false]) {
    assert.throws(
      () => createCompoundRule(rules, { keys: [base.key, peer.key], repeat: unsupportedRepeat }),
      /반복 방식을 확인하세요/,
    );
  }

  // Missing parent or nested compound rule as parent
  for (const badPair of [
    [base.key, 'spot/BTCUSDT/1m/missing'],
    ['missing', peer.key],
    [base.key, existingOnce.key],
  ]) {
    assert.throws(() => createCompoundRule(rules, { keys: badPair }), /저장된 단일 조건 두 개를 선택하세요/);
  }

  // Same exchange, symbol, and interval required
  for (const mismatched of [diffExchange, diffSymbol, diffInterval]) {
    assert.throws(
      () => createCompoundRule(rules, { keys: [base.key, mismatched.key] }),
      /두 조건의 거래소, 종목, 봉 주기가 같아야 합니다/,
    );
  }

  // Duplicate rejection applies per (sorted pair, repeat), regardless of key ordering
  assert.throws(
    () => createCompoundRule(rules, { keys: [peer.key, base.key], repeat: 'once' }),
    /같은 조건 조합과 반복 방식이 이미 등록되어 있습니다/,
  );
  assert.throws(
    () => createCompoundRule(rules, { keys: [peer.key, base.key], repeat: 'everyTime' }),
    /같은 조건 조합과 반복 방식이 이미 등록되어 있습니다/,
  );
});

test('createMonitor persists compound rules, trigger history, and once/everyTime state across reload in a temp directory', async t => {
  const { file } = makeTempAlertsFile(t, 'market-desk-compound-persist-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const bars = Array.from({ length: 12 }, (_, i) => makeBar(now - (11 - i) * 60, 95));
  const load = async () => ({ bars: structuredClone(bars) });

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: false, desktop: false });
  monitor.change({
    action: 'create',
    alert: { id: 'gt100', scope, title: 'GT100', source: { kind: 'price', price: 100 }, condition: 'greaterThan' },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'lt120', scope, title: 'LT120', source: { kind: 'price', price: 120 }, condition: 'lessThan' },
  });

  const [k1, k2] = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'once' });
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'everyTime' });

  // Remove original standalone rules so only compound rules remain under test
  monitor.change({ action: 'remove', key: k1 });
  monitor.change({ action: 'remove', key: k2 });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // First coinciding closed bar (now+60 = 108), while now+120 = 110 is still forming
  bars.push(makeBar(now + 60, 108), makeBar(now + 120, 110));
  await monitor.poll();

  let snap = monitor.snapshot();
  assert.equal(snap.history.length, 2);
  assert.equal(snap.rules.find(r => r.alert.repeat === 'once').alert.state, 'triggered');
  assert.equal(snap.rules.find(r => r.alert.repeat === 'everyTime').alert.state, 'armed');
  monitor.close();

  // Inspect persisted JSON directly on disk
  const persisted = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(persisted.rules.length, 2);
  assert.equal(persisted.history.length, 2);
  const savedOnce = persisted.rules.find(r => r.alert.repeat === 'once');
  const savedEvery = persisted.rules.find(r => r.alert.repeat === 'everyTime');
  assert.equal(savedOnce.managed, 'compound');
  assert.equal(savedOnce.alert.state, 'triggered');
  assert.equal(savedOnce.alert.lastTriggeredTime, now + 60);
  assert.equal(savedEvery.alert.state, 'armed');
  assert.equal(savedEvery.alert.lastClosedTime, now + 60);

  // Reload from disk in a fresh monitor instance
  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));

  // Re-polling identical bars must not emit duplicate history entries
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 2);

  // Closing now+120 (110) with now+180 (90) fires only the reloaded 'everyTime' rule
  bars.push(makeBar(now + 180, 90));
  await monitor.poll();

  snap = monitor.snapshot();
  assert.equal(snap.history.length, 3);
  assert.equal(snap.history[0].time, now + 120);
  assert.equal(snap.history[0].value, 110);
  assert.equal(snap.rules.find(r => r.alert.repeat === 'once').alert.state, 'triggered');
  assert.equal(snap.rules.find(r => r.alert.repeat === 'everyTime').alert.state, 'armed');
});

test('removing a component alert cleans up its watcher/state while compound rule persists and evaluates independently', async t => {
  const { file } = makeTempAlertsFile(t, 'market-desk-compound-component-removal-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const bars = Array.from({ length: 10 }, (_, i) => makeBar(now - (9 - i) * 60, 95));
  const load = async () => ({ bars: structuredClone(bars) });

  let monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', enabled: true, desktop: false });
  monitor.change({
    action: 'create',
    alert: { id: 'comp-a', scope, title: 'A>100', source: { kind: 'price', price: 100 }, condition: 'greaterThan', policy: 'onBarClose', repeat: 'everyTime' },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'comp-b', scope, title: 'B<115', source: { kind: 'price', price: 115 }, condition: 'lessThan', policy: 'onBarClose', repeat: 'everyTime' },
  });

  const [keyA, keyB] = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: [keyA, keyB], repeat: 'everyTime' });
  const compoundKey = monitor.snapshot().rules.find(r => r.managed === 'compound').key;

  await new Promise(resolve => setImmediate(resolve));

  // Remove one component rule while armed, and try combining with a removed key
  monitor.change({ action: 'remove', key: keyA });
  assert.throws(
    () => monitor.change({ action: 'combine', keys: [keyA, keyB], repeat: 'once' }),
    /저장된 단일 조건 두 개를 선택하세요/,
  );

  // Removed component rule must not fire (125 satisfies A>100 alone on closed bar now+60),
  // whereas now+120=108 satisfies both cloned parts of the compound rule (and only B<115 for standalone keyB)
  bars.push(makeBar(now + 60, 125), makeBar(now + 120, 108), makeBar(now + 180, 95));
  await monitor.poll();

  let snap = monitor.snapshot();
  assert.equal(snap.rules.some(r => r.key === keyA), false);
  assert.equal(snap.rules.some(r => r.key === keyB), true);
  assert.equal(snap.rules.some(r => r.key === compoundKey), true);

  // History should include: compound on now+120 (A>100 AND B<115) and standalone B on now+120,
  // plus initial baseline/closed B<115 bars, with ZERO triggers from removed rule A>100 on now+60 (125)
  assert.equal(snap.history.some(h => h.title === 'A>100'), false);
  const compoundHit = snap.history.find(h => h.title === 'A>100 AND B<115');
  assert.ok(compoundHit);
  assert.equal(compoundHit.time, now + 120);
  assert.equal(compoundHit.value, 108);

  // Remove second component rule and reload from disk
  monitor.change({ action: 'remove', key: keyB });
  monitor.close();

  monitor = createMonitor(load, file, 3600000, { notify: () => {} });
  await new Promise(resolve => setImmediate(resolve));
  snap = monitor.snapshot();
  assert.deepEqual(snap.rules.map(r => r.key), [compoundKey]);

  // Compound rule still triggers after both original component alerts were removed and process restarted
  bars.push(makeBar(now + 240, 109), makeBar(now + 300, 95));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.equal(snap.history[0].title, 'A>100 AND B<115');
  assert.equal(snap.history[0].time, now + 240);

  // Removing the compound rule itself cleans up persisted state and survives subsequent polls
  monitor.change({ action: 'remove', key: compoundKey });
  bars.push(makeBar(now + 360, 107), makeBar(now + 420, 95));
  await monitor.poll();
  assert.deepEqual(monitor.snapshot().rules, []);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).rules.length, 0);
});

test('watchCompound edge cases: cleanup on close/setup failure, state gating, non-finite lastClosedTime, missing bars, and monotonic deduplication', () => {
  const r1 = makeRule('p1', { title: 'P1' });
  const r2 = makeRule('p2', { title: 'P2' });
  const bars = [makeBar(100, 98), makeBar(160, 101), makeBar(220, 102), makeBar(280, 103)];

  // 1. Setup error on second child cleans up the first child's watcher immediately
  const rule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
  let firstClosed = 0;
  let setups = 0;
  assert.throws(
    () => watchCompound(rule, bars, () => {}, () => {
      setups++;
      if (setups === 1) return { advance() {}, close() { firstClosed++; } };
      throw new Error('child-init-error');
    }),
    /child-init-error/,
  );
  assert.equal(firstClosed, 1);

  // 2. Partial lastClosedTime (one child undefined) keeps compound lastClosedTime undefined;
  // missing bar timestamps in `bars` are skipped; monotonic lastClosedTime clamps to min(child0, child1)
  const events = [];
  const childClosed = [0, 0];
  let step = 0;
  const scripted = [
    // Step 0: hits only on 160 & missing 999; part1 has no finite lastClosedTime -> compound lastClosedTime stays undefined
    { h0: [999, 160], h1: [160, 999], c0: 160, c1: undefined },
    // Step 1: part0 advances to 220, part1 only at 160 -> min(220, 160) = 160; non-overlapping 220 vs 280 does not fire
    { h0: [220], h1: [280], c0: 220, c1: 160 },
    // Step 2: stale hit at 160 (<= lastClosedTime 160) ignored; part1 regresses lastClosedTime to 100 -> compound keeps max(160, 100) = 160
    { h0: [160, 220], h1: [160, 220], c0: 220, c1: 100 },
  ];

  const watcher = watchCompound(rule, bars, e => events.push(e), (part, _seed, onHit) => {
    const idx = part.alert.id === 'p1' ? 0 : 1;
    return {
      advance() {
        const s = scripted[step];
        for (const t of idx === 0 ? s.h0 : s.h1) onHit({ time: t });
        part.alert.lastClosedTime = idx === 0 ? s.c0 : s.c1;
      },
      close() { childClosed[idx]++; },
    };
  });

  watcher.advance(bars);
  assert.deepEqual(events.map(e => e.time), [160]);
  assert.equal(rule.alert.lastClosedTime, undefined);

  step = 1;
  watcher.advance(bars);
  assert.deepEqual(events.map(e => e.time), [160]);
  assert.equal(rule.alert.lastClosedTime, 160);

  step = 2;
  watcher.advance(bars);
  assert.deepEqual(events.map(e => ({ time: e.time, price: e.price })), [
    { time: 160, price: 101 },
    { time: 220, price: 102 },
  ]);
  assert.equal(rule.alert.lastClosedTime, 160);
  assert.equal(rule.alert.lastTriggeredTime, 220);
  assert.equal(typeof rule.alert.lastTriggeredAt, 'number');

  watcher.close();
  assert.deepEqual(childClosed, [1, 1]);

  // 3. 'once' triggers once on first intersecting timestamp, flips state to 'triggered', and skips child advances thereafter
  const onceRule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });
  const onceEvents = [];
  let childAdvances = 0;
  const onceWatcher = watchCompound(onceRule, bars, e => onceEvents.push(e), (part, _seed, onHit) => ({
    advance() {
      childAdvances++;
      onHit({ time: 160 });
      onHit({ time: 220 });
      part.alert.lastClosedTime = 220;
    },
    close() {},
  }));

  onceWatcher.advance(bars);
  assert.deepEqual(onceEvents.map(e => e.time), [160]);
  assert.equal(onceRule.alert.state, 'triggered');
  assert.equal(childAdvances, 2);

  onceWatcher.advance(bars);
  assert.equal(onceEvents.length, 1);
  assert.equal(childAdvances, 2);
  onceWatcher.close();

  // 4. Disabled or expired compound rule short-circuits without invoking child advance()
  for (const state of ['disabled', 'expired']) {
    const gated = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
    gated.alert.state = state;
    let invoked = 0;
    const gatedWatcher = watchCompound(gated, bars, () => { throw new Error('should not trigger'); }, () => ({
      advance() { invoked++; },
      close() {},
    }));
    gatedWatcher.advance(bars);
    gatedWatcher.close();
    assert.equal(invoked, 0);
  }
});

test('createMonitor expires compound rules with past expiresAt and recovers corrupted persisted compound rules', async t => {
  const { file } = makeTempAlertsFile(t, 'market-desk-compound-expire-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const r1 = makeRule('e1');
  const r2 = makeRule('e2');
  const expiredCompound = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
  expiredCompound.alert.expiresAt = Math.floor(Date.now() / 1000) - 30;

  writeFileSync(file, JSON.stringify({ enabled: true, desktop: false, rules: [expiredCompound], history: [] }), 'utf8');
  const monitor = createMonitor(
    async () => ({ bars: [makeBar(now - 60, 105), makeBar(now, 105)] }),
    file,
    3600000,
    { notify: () => {} },
  );
  t.after(() => monitor.close());

  await monitor.poll();
  const snap = monitor.snapshot();
  assert.equal(snap.history.length, 0);
  assert.equal(snap.rules[0].alert.state, 'expired');

  // Corrupted persisted compound rule shape (missing second part) triggers recovery backup
  const { file: corruptFile } = makeTempAlertsFile(t, 'market-desk-compound-corrupt-');
  const broken = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });
  broken.parts.pop();
  writeFileSync(corruptFile, JSON.stringify({ enabled: true, desktop: false, rules: [broken], history: [] }), 'utf8');

  const recovered = createMonitor(async () => ({ bars: [] }), corruptFile, 3600000, { notify: () => {} });
  t.after(() => recovered.close());
  const recoveredSnap = recovered.snapshot();
  assert.ok(recoveredSnap.recoveredFrom && existsSync(recoveredSnap.recoveredFrom));
  assert.deepEqual(recoveredSnap.rules, []);
});
