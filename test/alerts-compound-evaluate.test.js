import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import { createCompoundRule, watchCompound } from '../feeds/compound-alerts.mjs';

const makeBar = (time, close) => ({ time, open: close, high: close, low: close, close, volume: 10 });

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
      policy: overrides.policy ?? 'onBarClose',
      repeat: overrides.repeat ?? 'everyTime',
      state: overrides.state ?? 'armed',
      ...(overrides.cooldownSeconds !== undefined ? { cooldownSeconds: overrides.cooldownSeconds } : {}),
    },
    ...(overrides.study ? { study: overrides.study } : {}),
    ...(overrides.geometry ? { geometry: overrides.geometry } : {}),
    ...(overrides.managed ? { managed: overrides.managed } : {}),
  };
}

function makeTempFile(t, prefix = 'market-desk-compound-eval-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, 'alerts.json') };
}

test('watchCompound everyTime vs once on coinciding closed bars vs non-overlapping bars', () => {
  const r1 = makeRule('cond-a', { title: 'A' });
  const r2 = makeRule('cond-b', { title: 'B' });
  const bars = [
    makeBar(100, 95),
    makeBar(160, 101),
    makeBar(220, 102),
    makeBar(280, 103),
    makeBar(340, 104),
    makeBar(400, 105),
  ];

  // 1. Non-overlapping hits across closed bars must never trigger either repeat mode
  for (const repeat of ['everyTime', 'once']) {
    const rule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat });
    const fired = [];
    const watcher = watchCompound(rule, bars.slice(0, 4), e => fired.push(e), (part, _seed, onHit) => {
      const idx = part.alert.id === 'cond-a' ? 0 : 1;
      return {
        advance() {
          for (const t of idx === 0 ? [100, 220] : [160, 280]) onHit({ time: t });
          part.alert.lastClosedTime = 280;
        },
        close() {},
      };
    });

    watcher.advance(bars.slice(0, 4));
    watcher.close();
    assert.equal(fired.length, 0);
    assert.equal(rule.alert.state, 'armed');
    assert.equal(rule.alert.lastTriggeredTime, undefined);
    assert.equal(rule.alert.lastClosedTime, 280);
  }

  // 2. everyTime fires on every coinciding closed bar and ignores already-closed timestamps
  const everyRule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
  const everyEvents = [];
  const everyScript = [
    { a: [100, 160, 220], b: [160, 280], closedA: 280, closedB: 280 }, // only 160 overlaps
    { a: [160, 340], b: [160, 340], closedA: 340, closedB: 340 }, // 160 <= 280 ignored, 340 fires
    { a: [340, 400], b: [340, 400], closedA: 400, closedB: 400 }, // 340 <= 340 ignored, 400 fires
  ];
  let step = 0;
  const everyWatcher = watchCompound(everyRule, bars, e => everyEvents.push(e), (part, _seed, onHit) => {
    const idx = part.alert.id === 'cond-a' ? 0 : 1;
    return {
      advance() {
        const s = everyScript[step];
        for (const t of idx === 0 ? s.a : s.b) onHit({ time: t });
        part.alert.lastClosedTime = idx === 0 ? s.closedA : s.closedB;
      },
      close() {},
    };
  });

  for (let i = 0; i < everyScript.length; i++) {
    step = i;
    everyWatcher.advance(bars);
  }
  everyWatcher.close();

  assert.deepEqual(
    everyEvents.map(e => ({ title: e.title, time: e.time, price: e.price })),
    [
      { title: 'A AND B', time: 160, price: 101 },
      { title: 'A AND B', time: 340, price: 104 },
      { title: 'A AND B', time: 400, price: 105 },
    ],
  );
  assert.equal(everyRule.alert.state, 'armed');
  assert.equal(everyRule.alert.lastTriggeredTime, 400);
  assert.equal(everyRule.alert.lastClosedTime, 400);

  // 3. once fires on the first coinciding bar, transitions to 'triggered', breaks out, and short-circuits future advances
  const onceRule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });
  const onceEvents = [];
  let childAdvances = 0;
  const onceWatcher = watchCompound(onceRule, bars, e => onceEvents.push(e), (part, _seed, onHit) => {
    const idx = part.alert.id === 'cond-a' ? 0 : 1;
    return {
      advance() {
        childAdvances++;
        for (const t of idx === 0 ? [100, 220, 340] : [160, 220, 340]) onHit({ time: t });
        part.alert.lastClosedTime = 340;
      },
      close() {},
    };
  });

  onceWatcher.advance(bars);
  assert.deepEqual(onceEvents.map(e => e.time), [220]);
  assert.equal(onceRule.alert.state, 'triggered');
  assert.equal(onceRule.alert.lastTriggeredTime, 220);
  assert.equal(childAdvances, 2);

  onceWatcher.advance(bars);
  assert.equal(onceEvents.length, 1);
  assert.equal(childAdvances, 2);
  onceWatcher.close();
});

test('createMonitor compound evaluation distinguishes forming lastBar vs closed bars and non-overlapping vs coinciding bars', async t => {
  const { file } = makeTempFile(t);
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  // Start with baseline bars well below both thresholds
  const bars = Array.from({ length: 15 }, (_, i) => makeBar(now - (14 - i) * 60, 90));
  const monitor = createMonitor(async () => ({ bars: structuredClone(bars) }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', desktop: false, enabled: false });
  monitor.change({
    action: 'create',
    alert: { id: 'above-100', scope, title: '>100', source: { kind: 'price', price: 100 }, condition: 'greaterThan' },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'below-110', scope, title: '<110', source: { kind: 'price', price: 110 }, condition: 'lessThan' },
  });
  const [k1, k2] = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'once' });
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'everyTime' });
  monitor.change({ action: 'remove', key: k1 });
  monitor.change({ action: 'remove', key: k2 });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Add non-overlapping closed bars (115: only >100; 95: only <110) and a coinciding forming lastBar (105)
  bars.push(makeBar(now + 60, 115), makeBar(now + 120, 95), makeBar(now + 180, 105));
  await monitor.poll();

  // lastBar (now+180, close=105) is still forming so onBarClose compound rules must NOT fire yet
  assert.equal(monitor.snapshot().history.length, 0);

  // Adding now+240 closes now+180 (105 satisfies both >100 and <110); now+240 itself (107) remains forming
  bars.push(makeBar(now + 240, 107));
  await monitor.poll();

  let snap = monitor.snapshot();
  assert.equal(snap.history.length, 2);
  assert.deepEqual(snap.history.map(h => h.time), [now + 180, now + 180]);
  assert.deepEqual(snap.history.map(h => h.value), [105, 105]);
  assert.equal(snap.rules.find(r => r.alert.repeat === 'once').alert.state, 'triggered');
  assert.equal(snap.rules.find(r => r.alert.repeat === 'everyTime').alert.state, 'armed');

  // Closing now+240 (107) by appending now+300 (80) fires only everyTime
  bars.push(makeBar(now + 300, 80));
  await monitor.poll();

  snap = monitor.snapshot();
  assert.equal(snap.history.length, 3);
  assert.equal(snap.history[0].time, now + 240);
  assert.equal(snap.history[0].value, 107);
});

test('watchCompound handles partial child lastClosedTime, closed-world missing bar boundaries, constructor errors, and close()', () => {
  const r1 = makeRule('p1');
  const r2 = makeRule('p2');
  const bars = [makeBar(100, 99), makeBar(160, 101), makeBar(220, 102)];

  // 1. Stale/asymmetric lastClosedTime and closed-world missing bar timestamp
  const rule = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'everyTime' });
  const events = [];
  let phase = 0;
  let closeCalls = [0, 0];

  const watcher = watchCompound(rule, bars, e => events.push(e), (part, _seed, onHit) => {
    const idx = part.alert.id === 'p1' ? 0 : 1;
    return {
      advance() {
        if (phase === 0) {
          // Part 0 advances to 160, part 1 has no finite lastClosedTime yet -> compound lastClosedTime stays undefined
          if (idx === 0) {
            onHit({ time: 160 });
            part.alert.lastClosedTime = 160;
          } else {
            onHit({ time: 160 });
          }
        } else if (phase === 1) {
          // Both emit a timestamp outside `bars` (999) plus a valid closed bar (160);
          // part 0 is at 220 (forming boundary), part 1 only closed 160 -> min is 160
          onHit({ time: 999 });
          onHit({ time: 160 });
          part.alert.lastClosedTime = idx === 0 ? 220 : 160;
        }
      },
      close() {
        closeCalls[idx]++;
      },
    };
  });

  // Phase 0: fires 160 because lastClosedTime was undefined, and remains undefined (non-finite min ignored)
  watcher.advance(bars);
  assert.deepEqual(events.map(e => e.time), [160]);
  assert.equal(rule.alert.lastClosedTime, undefined);

  // Phase 1: 999 absent from bars is ignored; 160 fires once and compound lastClosedTime clamps to min(220, 160) = 160
  phase = 1;
  watcher.advance(bars);
  assert.deepEqual(events.map(e => e.time), [160, 160]);
  assert.equal(rule.alert.lastClosedTime, 160);

  // close() cancels both child watchers cleanly
  watcher.close();
  assert.deepEqual(closeCalls, [1, 1]);

  // 2. Partial construction error: if second child setup throws, first child watcher is closed immediately
  let firstClosed = 0;
  let setups = 0;
  assert.throws(
    () => watchCompound(rule, bars, () => {}, () => {
      setups++;
      if (setups === 1) return { advance() {}, close() { firstClosed++; } };
      throw new Error('child-2-init-failed');
    }),
    /child-2-init-failed/,
  );
  assert.equal(firstClosed, 1);
});

test('createMonitor tolerates transient load errors / stale empty responses and cleans up watchers on partial geometry errors', async t => {
  const { file } = makeTempFile(t, 'market-desk-compound-stale-');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  let mode = 'bars';
  const bars = [
    makeBar(now - 180, 95),
    makeBar(now - 120, 95),
    makeBar(now - 60, 95),
    makeBar(now, 95),
  ];

  const monitor = createMonitor(
    async () => {
      if (mode === 'error') throw new Error('upstream-timeout');
      if (mode === 'empty') return { bars: [] };
      return { bars: structuredClone(bars) };
    },
    file,
    3600000,
    { notify: () => {} },
  );
  t.after(() => monitor.close());

  monitor.change({ action: 'settings', desktop: false, enabled: false });
  const drawing = {
    id: 'line-1',
    tool: 'extended-line',
    points: [
      { time: now - 120, price: 100 },
      { time: now - 60, price: 100 },
    ],
    style: {},
    paneIndex: 0,
  };
  monitor.change({
    action: 'create',
    alert: { id: 'draw', scope, title: 'Line', source: { kind: 'drawing', drawingId: 'line-1' }, condition: 'crossingUp' },
    geometry: { drawing, xs: [-2, -1], refTime: now },
  });
  monitor.change({
    action: 'create',
    alert: { id: 'px', scope, title: 'Px>100', source: { kind: 'price', price: 100 }, condition: 'greaterThan' },
  });
  const [k1, k2] = monitor.snapshot().rules.map(r => r.key);
  monitor.change({ action: 'combine', keys: [k1, k2], repeat: 'everyTime' });
  monitor.change({ action: 'remove', key: k1 });
  monitor.change({ action: 'remove', key: k2 });
  const compoundKey = monitor.snapshot().rules[0].key;

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Initial seed poll (no trigger)
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0);

  // Stale empty feed response after seed: preserves state without error or spurious triggers
  mode = 'empty';
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(monitor.snapshot().rules.find(r => r.key === compoundKey).status.time, now);

  // Transient feed error: records status.error cleanly without crashing or dropping rule
  mode = 'error';
  await monitor.poll();
  assert.equal(monitor.snapshot().rules.find(r => r.key === compoundKey).status.error, 'upstream-timeout');

  // Recovery with coinciding closed bar (now+60=105, forming lastBar now+120=99) triggers once and clears error
  mode = 'bars';
  bars.push(makeBar(now + 60, 105), makeBar(now + 120, 99));
  await monitor.poll();
  let snap = monitor.snapshot();
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0].time, now + 60);
  assert.equal(snap.rules.find(r => r.key === compoundKey).status.error, undefined);

  // Partial geometry out-of-range error (refTime evicted past retention window) forgets compound watcher and records error
  bars.splice(0, bars.length, ...Array.from({ length: 1400 }, (_, i) => makeBar(now + (i + 3) * 60, 105)));
  await monitor.poll();
  snap = monitor.snapshot();
  assert.match(snap.rules.find(r => r.key === compoundKey).status.error, /기준 봉이 조회 범위 밖/);
  assert.equal(snap.history.length, 1);
});

test('createCompoundRule rejects invalid rule shapes, cross-exchange/symbol/interval pairs, and normalizes part lifecycles', () => {
  const base = makeRule('r1', {
    title: 'Base',
    policy: 'onTouch',
    repeat: 'once',
    state: 'disabled',
    cooldownSeconds: 45,
  });
  const peer = makeRule('r2', { title: 'Peer', condition: 'crossingUp' });
  const crossExchange = makeRule('ex', { scope: { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' } });
  const crossSymbol = makeRule('sym', { scope: { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' } });
  const crossInterval = makeRule('int', { scope: { exchange: 'spot', symbol: 'BTCUSDT', interval: '5m' } });
  const existingCompound = createCompoundRule([base, peer], { keys: [base.key, peer.key], repeat: 'once' });
  const rules = [base, peer, crossExchange, crossSymbol, crossInterval, existingCompound];

  // Invalid options / keys shapes
  assert.throws(() => createCompoundRule(rules), TypeError);
  for (const badKeys of [undefined, null, 'spot/BTCUSDT/1m/r1', {}, [], [base.key], [base.key, base.key], [base.key, peer.key, crossSymbol.key]]) {
    assert.throws(() => createCompoundRule(rules, { keys: badKeys }), /서로 다른 알림 조건 두 개를 선택하세요/);
  }

  // Invalid repeat options
  for (const badRepeat of ['always', 'never', '', null, 0, false]) {
    assert.throws(() => createCompoundRule(rules, { keys: [base.key, peer.key], repeat: badRepeat }), /반복 방식을 확인하세요/);
  }

  // Missing rules or compound rule used as parent
  for (const badPair of [
    [base.key, 'spot/BTCUSDT/1m/unknown'],
    ['unknown', peer.key],
    [base.key, undefined],
    [base.key, existingCompound.key],
  ]) {
    assert.throws(() => createCompoundRule(rules, { keys: badPair }), /저장된 단일 조건 두 개를 선택하세요/);
  }

  // Cross-exchange, cross-symbol, and cross-interval combinations must be rejected
  for (const incompatible of [crossExchange, crossSymbol, crossInterval]) {
    assert.throws(
      () => createCompoundRule(rules, { keys: [base.key, incompatible.key] }),
      /두 조건의 거래소, 종목, 봉 주기가 같아야 합니다/,
    );
  }

  // Duplicate rejection ignores key order, while allowing distinct repeat mode
  assert.throws(
    () => createCompoundRule(rules, { keys: [peer.key, base.key], repeat: 'once' }),
    /같은 조건 조합과 반복 방식이 이미 등록되어 있습니다/,
  );

  const every = createCompoundRule(rules, { keys: [peer.key, base.key], repeat: 'everyTime' });
  assert.equal(every.managed, 'compound');
  assert.equal(every.alert.state, 'armed');
  assert.equal(every.alert.repeat, 'everyTime');
  assert.equal(every.alert.policy, 'onBarClose');
  assert.deepEqual(every.alert.source, { kind: 'compound' });
  assert.equal(every.alert.title, 'Base AND Peer');
  assert.equal(every.parts.length, 2);
  for (const part of every.parts) {
    assert.equal(part.alert.state, 'armed');
    assert.equal(part.alert.policy, 'onBarClose');
    assert.equal(part.alert.repeat, 'everyTime');
    assert.equal(part.alert.cooldownSeconds, 0);
  }
});

test('createMonitor rejects invalid combine requests and recovers from invalid persisted compound rule shapes', async t => {
  const { file } = makeTempFile(t, 'market-desk-compound-invalid-');
  const scopeA = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
  const scopeB = { exchange: 'spot', symbol: 'ETHUSDT', interval: '1m' };
  const scopeC = { exchange: 'spot', symbol: 'BTCUSDT', interval: '15m' };

  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => monitor.close());
  monitor.change({ action: 'settings', enabled: false, desktop: false });

  monitor.change({ action: 'create', alert: { id: 'a', scope: scopeA, source: { kind: 'price', price: 100 } } });
  monitor.change({ action: 'create', alert: { id: 'b', scope: scopeB, source: { kind: 'price', price: 200 } } });
  monitor.change({ action: 'create', alert: { id: 'c', scope: scopeC, source: { kind: 'price', price: 100 } } });
  const [ka, kb, kc] = monitor.snapshot().rules.map(r => r.key);

  assert.throws(() => monitor.change({ action: 'combine', keys: [ka, kb] }), /거래소, 종목, 봉 주기/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [ka, kc] }), /거래소, 종목, 봉 주기/);
  assert.throws(() => monitor.change({ action: 'combine', keys: [ka, ka] }), /서로 다른/);
  monitor.close();

  // Corrupted persisted compound rule shapes must recover cleanly via backup
  const r1 = makeRule('p1');
  const r2 = makeRule('p2');
  const valid = createCompoundRule([r1, r2], { keys: [r1.key, r2.key], repeat: 'once' });
  const malformedList = [
    () => { const x = structuredClone(valid); x.parts = []; return x; },
    () => { const x = structuredClone(valid); x.parts = [x.parts[0]]; return x; },
    () => { const x = structuredClone(valid); x.alert.source = { kind: 'price', price: 100 }; return x; },
    () => { const x = structuredClone(valid); x.parts[0] = null; return x; },
  ];

  for (const [idx, buildMalformed] of malformedList.entries()) {
    const { file: badFile } = makeTempFile(t, `market-desk-bad-compound-${idx}-`);
    writeFileSync(badFile, JSON.stringify({ enabled: true, desktop: false, rules: [buildMalformed()], history: [] }), 'utf8');
    const recoveredMonitor = createMonitor(async () => ({ bars: [] }), badFile, 3600000, { notify: () => {} });
    t.after(() => recoveredMonitor.close());
    const snap = recoveredMonitor.snapshot();
    assert.ok(snap.recoveredFrom && existsSync(snap.recoveredFrom));
    assert.deepEqual(snap.rules, []);
  }
});
