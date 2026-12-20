import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';

const bar = (time, close = 100) => ({ time, open: close, high: close, low: close, close, volume: 10 });
const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };

test('vertical-line alert validates and normalizes targetTime without xs or refTime', t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-vline-val-'));
  const file = join(dir, 'alerts.json');
  const monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

  monitor.change({ action: 'settings', enabled: false, desktop: false });

  const targetTime = 1700000600;
  monitor.change({
    action: 'create',
    alert: { id: 'v1', scope, source: { kind: 'drawing', drawingId: 'v1' }, repeat: 'once', title: '지정 시각 도달' },
    geometry: {
      drawing: { id: 'v1', tool: 'vertical-line', points: [{ time: targetTime }] },
      log: true,
    },
  });

  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.rules.length, 1);
  assert.equal(saved.rules[0].geometry.targetTime, targetTime);
  assert.equal(saved.rules[0].geometry.xs, undefined);
  assert.equal(saved.rules[0].geometry.refTime, undefined);

  assert.throws(() => monitor.change({
    action: 'create',
    alert: { id: 'v-bad-time', scope, source: { kind: 'drawing', drawingId: 'v-bad-time' } },
    geometry: { drawing: { id: 'v-bad-time', tool: 'vertical-line', points: [{ time: Number.NaN }] } },
  }));

  assert.throws(() => monitor.change({
    action: 'create',
    alert: { id: 'v-bad-id', scope, source: { kind: 'drawing', drawingId: 'v-bad-id' } },
    geometry: { drawing: { id: 'other', tool: 'vertical-line', points: [{ time: targetTime }] } },
  }));

  assert.throws(() => monitor.change({
    action: 'create',
    alert: { id: 'v-viewport', scope, source: { kind: 'drawing', drawingId: 'v-viewport' } },
    geometry: { drawing: { id: 'v-viewport', tool: 'vertical-line', space: 'viewport', points: [{ time: targetTime }] } },
  }));

  assert.throws(() => monitor.change({
    action: 'create',
    alert: { id: 'v-input', scope, source: { kind: 'drawing', drawingId: 'v-input', input: 'close' } },
    geometry: { drawing: { id: 'v-input', tool: 'vertical-line', points: [{ time: targetTime }] } },
  }));
});

test('parseState normalizes missing targetTime for vertical-line and rejects invalid persisted rules', t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-vline-state-'));
  const file = join(dir, 'alerts.json');
  const targetTime = 1700001200;

  writeFileSync(file, JSON.stringify({
    enabled: false,
    desktop: false,
    rules: [{
      key: 'spot/BTCUSDT/1m/v-load',
      alert: {
        id: 'v-load',
        scope,
        source: { kind: 'drawing', drawingId: 'v-load' },
        condition: 'crossingUp',
        policy: 'onTouch',
        repeat: 'once',
        state: 'armed',
      },
      geometry: {
        drawing: { id: 'v-load', tool: 'vertical-line', points: [{ time: targetTime, price: 0 }] },
      },
    }],
    history: [],
  }), 'utf8');

  let monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(monitor.snapshot().recoveredFrom, undefined);
  assert.equal(monitor.snapshot().rules.length, 1);
  monitor.close();

  writeFileSync(file, JSON.stringify({
    enabled: false,
    desktop: false,
    rules: [{
      key: 'spot/BTCUSDT/1m/v-corrupt',
      alert: {
        id: 'v-corrupt',
        scope,
        source: { kind: 'drawing', drawingId: 'v-corrupt' },
        state: 'armed',
      },
      geometry: {
        drawing: { id: 'v-corrupt', tool: 'vertical-line', points: [{ time: null }] },
      },
    }],
    history: [],
  }), 'utf8');

  monitor = createMonitor(async () => ({ bars: [] }), file, 3600000, { notify: () => {} });
  assert.match(monitor.snapshot().recoveredFrom, /\.corrupt-/);
  assert.deepEqual(monitor.snapshot().rules, []);
  assert.equal(readdirSync(dir).filter(f => f.startsWith('alerts.json.corrupt-')).length, 1);
});

test('vertical-line triggers on >= targetTime, records history & desktop notification, and ignores already-past timestamps', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-vline-run-'));
  const file = join(dir, 'alerts.json');
  const now = Math.floor(Date.now() / 60000) * 60;
  const bars = Array.from({ length: 10 }, (_, i) => bar(now - (9 - i) * 60, 100 + i));
  const notifications = [];

  let monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: event => notifications.push(event) }
  );
  t.after(() => { monitor.close(); rmSync(dir, { recursive: true, force: true }); });

  monitor.change({ action: 'settings', enabled: false, desktop: true });

  // Future vertical-line between now+60 and now+120 (at now+90)
  monitor.change({
    action: 'create',
    alert: { id: 'v-future', scope, source: { kind: 'drawing', drawingId: 'v-future' }, repeat: 'once', title: '목표 시각 도달' },
    geometry: { drawing: { id: 'v-future', tool: 'vertical-line', points: [{ time: now + 90 }] } },
  });

  // Already-past vertical-line (at now-60)
  monitor.change({
    action: 'create',
    alert: { id: 'v-past', scope, source: { kind: 'drawing', drawingId: 'v-past' }, repeat: 'once', title: '과거 시각' },
    geometry: { drawing: { id: 'v-past', tool: 'vertical-line', points: [{ time: now - 60 }] } },
  });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Initial seed: neither should fire.
  assert.equal(notifications.length, 0);
  assert.equal(monitor.snapshot().history.length, 0);

  // Advance before targetTime (now+60 < now+90): must not trigger early.
  bars.push(bar(now + 60, 120));
  await monitor.poll();
  assert.equal(notifications.length, 0);
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(monitor.snapshot().rules.find(r => r.alert.id === 'v-future').alert.state, 'armed');
  assert.equal(monitor.snapshot().rules.find(r => r.alert.id === 'v-past').alert.state, 'armed');

  // Advance to >= targetTime (now+120 >= now+90): future alert triggers, past alert stays silent.
  bars.push(bar(now + 120, 125));
  await monitor.poll();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].symbol, 'BTCUSDT');
  assert.equal(notifications[0].title, '목표 시각 도달');
  assert.equal(notifications[0].time, now + 120);

  const snap = monitor.snapshot();
  assert.equal(snap.history.length, 1);
  assert.equal(snap.history[0].time, now + 120);
  assert.equal(snap.history[0].value, 125);

  const futureRule = snap.rules.find(r => r.alert.id === 'v-future');
  assert.equal(futureRule.alert.state, 'triggered');
  assert.equal(futureRule.alert.lastTriggeredTime, now + 120);
  assert.equal(Number.isFinite(futureRule.alert.lastTriggeredAt), true);
  assert.equal(snap.rules.find(r => r.alert.id === 'v-past').alert.state, 'armed');

  // Restart: triggered alert must not re-fire.
  monitor.close();
  monitor = createMonitor(
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    file,
    3600000,
    { notify: event => notifications.push(event) }
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notifications.length, 1);
  assert.equal(monitor.snapshot().history.length, 1);
});
