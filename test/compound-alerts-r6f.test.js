import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';
import {
  createCompoundRule,
  MAX_EVERY_TIME_HITS_PER_POLL,
  watchCompound,
} from '../feeds/compound-alerts.mjs';

const makeBar = (time, close = time) => ({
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
      policy: overrides.policy ?? 'onBarClose',
      repeat: overrides.repeat ?? 'everyTime',
      state: overrides.state ?? 'armed',
    },
  };
}

test('watchCompound sorts intersecting timestamps ascending before firing triggered', () => {
  const rA = makeRule('alpha');
  const rB = makeRule('beta');
  const everyRule = createCompoundRule([rA, rB], { keys: [rA.key, rB.key], repeat: 'everyTime' });

  const emittedEvery = [];
  const wEvery = watchCompound(everyRule, [], event => emittedEvery.push(event), (part, _seed, onHit) => ({
    advance(bars) {
      // Emit timestamps intentionally out of chronological order
      const order = part.alert.id === 'alpha' ? [300, 100, 200] : [200, 300, 100];
      for (const t of order) onHit({ time: t });
      part.alert.lastClosedTime = Math.max(...bars.map(b => b.time));
    },
    close() {},
  }));

  wEvery.advance([makeBar(100, 101), makeBar(200, 102), makeBar(300, 103)]);
  assert.deepEqual(emittedEvery.map(e => e.time), [100, 200, 300]);
  assert.deepEqual(emittedEvery.map(e => e.price), [101, 102, 103]);
  assert.equal(everyRule.alert.lastTriggeredTime, 300);
  wEvery.close();

  // For repeat='once', ascending sort ensures the earliest intersecting bar triggers
  const onceRule = createCompoundRule([rA, rB], { keys: [rA.key, rB.key], repeat: 'once' });
  const emittedOnce = [];
  const wOnce = watchCompound(onceRule, [], event => emittedOnce.push(event), (part, _seed, onHit) => ({
    advance(bars) {
      for (const t of [300, 100, 200]) onHit({ time: t });
      part.alert.lastClosedTime = Math.max(...bars.map(b => b.time));
    },
    close() {},
  }));

  wOnce.advance([makeBar(100, 101), makeBar(200, 102), makeBar(300, 103)]);
  assert.deepEqual(emittedOnce.map(e => e.time), [100]);
  assert.equal(onceRule.alert.state, 'triggered');
  assert.equal(onceRule.alert.lastTriggeredTime, 100);
  wOnce.close();
});

test('watchCompound caps everyTime backlog per poll to newest MAX_EVERY_TIME_HITS_PER_POLL hits', () => {
  assert.equal(MAX_EVERY_TIME_HITS_PER_POLL, 10);

  const rA = makeRule('alpha');
  const rB = makeRule('beta');
  const rule = createCompoundRule([rA, rB], { keys: [rA.key, rB.key], repeat: 'everyTime' });

  const totalHits = MAX_EVERY_TIME_HITS_PER_POLL + 5;
  const times = Array.from({ length: totalHits }, (_, i) => (i + 1) * 60);
  const bars = times.map(t => makeBar(t, t / 10));

  const emitted = [];
  const watcher = watchCompound(rule, [], event => emitted.push(event), (part, _seed, onHit) => ({
    advance(currBars) {
      // Emit out of order plus one timestamp not in bars
      const shuffled = [...times].reverse();
      if (part.alert.id === 'alpha') {
        shuffled.push(999999);
      } else {
        shuffled.unshift(999999);
      }
      for (const t of shuffled) onHit({ time: t });
      part.alert.lastClosedTime = Math.max(...currBars.map(b => b.time));
    },
    close() {},
  }));

  watcher.advance(bars);

  const expected = times.slice(-MAX_EVERY_TIME_HITS_PER_POLL);
  assert.equal(emitted.length, MAX_EVERY_TIME_HITS_PER_POLL);
  assert.deepEqual(emitted.map(e => e.time), expected);
  assert.equal(rule.alert.lastTriggeredTime, expected[expected.length - 1]);
  assert.equal(rule.alert.lastClosedTime, times[times.length - 1]);
  watcher.close();
});

test('createCompoundRule + createMonitor evaluates drawing (trend-line) + price compound AND alert', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-compound-draw-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

  // Trend-line: x=-2 -> 102, x=4 -> 108 => at x=0 (now) line=104, x=1 line=105, x=2 line=106, x=3 line=107
  const drawingRule = {
    key: `spot/BTCUSDT/1m/tl-up`,
    alert: {
      id: 'tl-up',
      scope,
      title: 'TrendLine Up',
      source: { kind: 'drawing', drawingId: 'tl-up' },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      state: 'armed',
    },
    geometry: {
      drawing: {
        id: 'tl-up',
        tool: 'trend-line',
        points: [{ time: now - 120, price: 102 }, { time: now + 240, price: 108 }],
        style: {},
      },
      xs: [-2, 4],
      refTime: now,
    },
  };
  const priceRule = makeRule('gt107', {
    scope,
    title: 'GT107',
    source: { kind: 'price', price: 107 },
    condition: 'greaterThan',
  });

  const compound = createCompoundRule([drawingRule, priceRule], {
    keys: [drawingRule.key, priceRule.key],
    repeat: 'once',
  });
  assert.equal(compound.managed, 'compound');
  assert.equal(compound.alert.source.kind, 'compound');
  const drawingPart = compound.parts.find(p => p.alert.source.kind === 'drawing');
  const pricePart = compound.parts.find(p => p.alert.source.kind === 'price');
  assert.equal(drawingPart.geometry.drawing.tool, 'trend-line');
  assert.equal(pricePart.alert.source.price, 107);

  writeFileSync(file, JSON.stringify({ enabled: true, desktop: true, rules: [compound], history: [] }), 'utf8');

  const bars = Array.from({ length: 40 }, (_, i) => makeBar(now - (39 - i) * 60, 100));
  const notifications = [];
  const monitor = createMonitor(
    async () => ({ bars: structuredClone(bars) }),
    file,
    3600000,
    { notify: event => notifications.push(event) }
  );
  t.after(() => {
    monitor.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await new Promise(resolve => setImmediate(resolve));

  // Poll 1: baseline bars at 100 (below trend-line and <= 107)
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0);

  // Poll 2: now+60 closes at 106 -> crosses trend-line (105) up, but 106 <= 107 so AND must NOT fire
  bars.push(makeBar(now + 60, 106), makeBar(now + 120, 105));
  await monitor.poll();
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(monitor.snapshot().rules[0].alert.state, 'armed');

  // Poll 3: now+120 closes at 105 (below line 106), then now+180 closes at 109 (crosses line 107 up AND > 107)
  bars.push(makeBar(now + 180, 109), makeBar(now + 240, 109));
  await monitor.poll();

  const snap = monitor.snapshot();
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0].time, now + 180);
  assert.equal(snap.history[0].value, 109);
  assert.equal(snap.rules[0].alert.state, 'triggered');
  assert.equal(notifications.length, 1);
});
