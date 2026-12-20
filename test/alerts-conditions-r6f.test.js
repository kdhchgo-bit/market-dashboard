import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitor } from '../feeds/alerts.mjs';

const scope = { exchange: 'spot', symbol: 'BTCUSDT', interval: '1m' };
const bar = (time, close) => ({ time, open: close, high: close, low: close, close, volume: 10 });

function makeMonitor(t, load, { notify = () => {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'md-r6f-alert-cond-'));
  const file = join(dir, 'alerts.json');
  const monitor = createMonitor(load, file, 3600000, { notify });
  t.after(() => {
    monitor.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return monitor;
}

test('drawing alerts: trend-line, ray, horizontal-line, parallel-channel, vertical-line across all conditions', async t => {
  const now = Math.floor(Date.now() / 60000) * 60;
  // Seed 40 bars ending at `now`, all at close=100
  const bars = Array.from({ length: 40 }, (_, i) => bar(now - (39 - i) * 60, 100));
  const notifications = [];
  const monitor = makeMonitor(
    t,
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    { notify: event => notifications.push(event) }
  );

  monitor.change({ action: 'settings', enabled: false, desktop: true });

  // 1. trend-line: crossingUp (line at x=-2 -> 102, x=4 -> 108 => at x=0 line=104, at x=1 line=105)
  monitor.change({
    action: 'create',
    alert: {
      id: 'tl-up',
      scope,
      source: { kind: 'drawing', drawingId: 'tl-up' },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      title: 'TrendLine Up',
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
  });

  // 2. trend-line: crossingDown (line at x=-2 -> 98, x=4 -> 92 => at x=0 line=96, at x=1 line=95)
  monitor.change({
    action: 'create',
    alert: {
      id: 'tl-down',
      scope,
      source: { kind: 'drawing', drawingId: 'tl-down' },
      condition: 'crossingDown',
      policy: 'onTouch',
      repeat: 'once',
      title: 'TrendLine Down',
    },
    geometry: {
      drawing: {
        id: 'tl-down',
        tool: 'trend-line',
        points: [{ time: now - 120, price: 98 }, { time: now + 240, price: 92 }],
        style: {},
      },
      xs: [-2, 4],
      refTime: now,
    },
  });

  // 3. ray: crossing (extends right: x=-2 -> 102, x=-1 -> 103 => at x=0 ray=104, at x=1 ray=105)
  monitor.change({
    action: 'create',
    alert: {
      id: 'ray-cross',
      scope,
      source: { kind: 'drawing', drawingId: 'ray-cross' },
      condition: 'crossing',
      policy: 'onTouch',
      repeat: 'once',
      title: 'Ray Cross',
    },
    geometry: {
      drawing: {
        id: 'ray-cross',
        tool: 'ray',
        points: [{ time: now - 120, price: 102 }, { time: now - 60, price: 103 }],
        style: {},
      },
      xs: [-2, -1],
      refTime: now,
    },
  });

  // 4. horizontal-line: greaterThan (105)
  monitor.change({
    action: 'create',
    alert: {
      id: 'hl-gt',
      scope,
      source: { kind: 'drawing', drawingId: 'hl-gt' },
      condition: 'greaterThan',
      policy: 'onTouch',
      repeat: 'once',
      title: 'HLine > 105',
    },
    geometry: {
      drawing: {
        id: 'hl-gt',
        tool: 'horizontal-line',
        points: [{ time: now - 60, price: 105 }],
        style: {},
      },
      xs: [-1],
      refTime: now,
    },
  });

  // 5. horizontal-line: lessThan (95)
  monitor.change({
    action: 'create',
    alert: {
      id: 'hl-lt',
      scope,
      source: { kind: 'drawing', drawingId: 'hl-lt' },
      condition: 'lessThan',
      policy: 'onTouch',
      repeat: 'once',
      title: 'HLine < 95',
    },
    geometry: {
      drawing: {
        id: 'hl-lt',
        tool: 'horizontal-line',
        points: [{ time: now - 60, price: 95 }],
        style: {},
      },
      xs: [-1],
      refTime: now,
    },
  });

  // 6. parallel-channel: enteringRange [105, 115] (seed at 100 is outside)
  monitor.change({
    action: 'create',
    alert: {
      id: 'pc-enter',
      scope,
      source: { kind: 'drawing', drawingId: 'pc-enter', level: 'band' },
      condition: 'enteringRange',
      policy: 'onTouch',
      repeat: 'once',
      title: 'Channel Enter',
    },
    geometry: {
      drawing: {
        id: 'pc-enter',
        tool: 'parallel-channel',
        points: [
          { time: now - 120, price: 105 },
          { time: now + 240, price: 105 },
          { time: now, price: 115 },
        ],
        style: {},
      },
      xs: [-2, 4, 0],
      refTime: now,
    },
  });

  // 7. parallel-channel: leavingRange [96, 104] (seed at 100 is inside)
  monitor.change({
    action: 'create',
    alert: {
      id: 'pc-leave',
      scope,
      source: { kind: 'drawing', drawingId: 'pc-leave', level: 'band' },
      condition: 'leavingRange',
      policy: 'onTouch',
      repeat: 'once',
      title: 'Channel Leave',
    },
    geometry: {
      drawing: {
        id: 'pc-leave',
        tool: 'parallel-channel',
        points: [
          { time: now - 120, price: 96 },
          { time: now + 240, price: 96 },
          { time: now, price: 104 },
        ],
        style: {},
      },
      xs: [-2, 4, 0],
      refTime: now,
    },
  });

  // 8. vertical-line: targetTime at now + 90
  monitor.change({
    action: 'create',
    alert: {
      id: 'vl-target',
      scope,
      source: { kind: 'drawing', drawingId: 'vl-target' },
      repeat: 'once',
      title: 'Vertical Line Reached',
    },
    geometry: {
      drawing: {
        id: 'vl-target',
        tool: 'vertical-line',
        points: [{ time: now + 90 }],
      },
    },
  });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  // Seed poll: nothing should trigger yet
  assert.equal(monitor.snapshot().history.length, 0);
  assert.equal(notifications.length, 0);

  // Move bar at `now` to 107:
  // - tl-up (line=104): 100 -> 107 crosses up -> triggers
  // - ray-cross (ray=104): 100 -> 107 crosses -> triggers
  // - hl-gt (105): 107 > 105 -> triggers
  // - pc-enter ([105, 115]): 100 -> 107 enters range -> triggers
  // - pc-leave ([96, 104]): 100 -> 107 leaves range -> triggers
  bars[bars.length - 1] = bar(now, 107);
  await monitor.poll();

  const byId = () => new Map(monitor.snapshot().rules.map(r => [r.alert.id, r.alert]));
  let map = byId();
  assert.equal(map.get('tl-up').state, 'triggered');
  assert.equal(map.get('ray-cross').state, 'triggered');
  assert.equal(map.get('hl-gt').state, 'triggered');
  assert.equal(map.get('pc-enter').state, 'triggered');
  assert.equal(map.get('pc-leave').state, 'triggered');
  assert.equal(map.get('tl-down').state, 'armed');
  assert.equal(map.get('hl-lt').state, 'armed');
  assert.equal(map.get('vl-target').state, 'armed');
  assert.equal(monitor.snapshot().history.length, 5);

  // Push bar at now+60 with close=93:
  // - tl-down (line at x=1 is 95): 107 -> 93 crosses down -> triggers
  // - hl-lt (95): 93 < 95 -> triggers
  // - vl-target (now+90): now+60 < now+90 -> still armed
  bars.push(bar(now + 60, 93));
  await monitor.poll();

  map = byId();
  assert.equal(map.get('tl-down').state, 'triggered');
  assert.equal(map.get('hl-lt').state, 'triggered');
  assert.equal(map.get('vl-target').state, 'armed');
  assert.equal(monitor.snapshot().history.length, 7);

  // Push bar at now+120:
  // - vl-target (now+90): now+60 < now+90 <= now+120 -> triggers
  bars.push(bar(now + 120, 93));
  await monitor.poll();

  map = byId();
  assert.equal(map.get('vl-target').state, 'triggered');
  assert.equal(monitor.snapshot().history.length, 8);
});

test('indicator alerts: onTouch/once, onBarClose/everyTime, and cooldownSeconds=60 (perMinute)', async t => {
  let fakeNowMs = Math.floor(Date.now() / 60000) * 60 * 1000;
  t.mock.method(Date, 'now', () => fakeNowMs);

  const nowSec = Math.floor(fakeNowMs / 1000);
  // 40 bars at close=100 => SMA(5) = 100
  const bars = Array.from({ length: 40 }, (_, i) => bar(nowSec - (39 - i) * 60, 100));
  const notifications = [];
  const monitor = makeMonitor(
    t,
    async () => ({ bars: bars.map(b => ({ ...b })) }),
    { notify: event => notifications.push(event) }
  );

  monitor.change({ action: 'settings', enabled: false, desktop: true });

  // 1. onTouch + once: SMA(5) crossingUp 102
  monitor.change({
    action: 'create',
    alert: {
      id: 'sma-touch-once',
      scope,
      source: { kind: 'indicator', instanceId: 'sma-1', plotKey: 'ma', value: 102 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'once',
      title: 'SMA Touch Once',
    },
    study: { id: 'sma', settings: { length: 5 } },
  });

  // 2. onBarClose + everyTime: SMA(5) crossingUp 102
  monitor.change({
    action: 'create',
    alert: {
      id: 'sma-close-every',
      scope,
      source: { kind: 'indicator', instanceId: 'sma-2', plotKey: 'ma', value: 102 },
      condition: 'crossingUp',
      policy: 'onBarClose',
      repeat: 'everyTime',
      title: 'SMA Close EveryTime',
    },
    study: { id: 'sma', settings: { length: 5 } },
  });

  // 3. onTouch + everyTime + cooldownSeconds: 60 (perMinute): SMA(5) crossingUp 102
  monitor.change({
    action: 'create',
    alert: {
      id: 'sma-per-min',
      scope,
      source: { kind: 'indicator', instanceId: 'sma-3', plotKey: 'ma', value: 102 },
      condition: 'crossingUp',
      policy: 'onTouch',
      repeat: 'everyTime',
      cooldownSeconds: 60,
      title: 'SMA PerMinute',
    },
    study: { id: 'sma', settings: { length: 5 } },
  });

  monitor.change({ action: 'settings', enabled: true });
  await new Promise(resolve => setImmediate(resolve));

  const getRule = id => monitor.snapshot().rules.find(r => r.alert.id === id).alert;
  const titles = () => monitor.snapshot().history.map(h => h.title);

  // Seed poll: SMA(5)=100, nothing fires
  assert.equal(monitor.snapshot().history.length, 0);

  // Update bar at nowSec to 115 => SMA(5) = (100*4 + 115)/5 = 103 > 102
  // - sma-touch-once: fires immediately & becomes 'triggered'
  // - sma-per-min: fires #1 & stays 'armed'
  // - sma-close-every: does NOT fire yet (waiting for bar close)
  bars[bars.length - 1] = bar(nowSec, 115);
  await monitor.poll();

  assert.equal(getRule('sma-touch-once').state, 'triggered');
  assert.equal(getRule('sma-per-min').state, 'armed');
  assert.equal(getRule('sma-close-every').state, 'armed');
  assert.deepEqual(titles(), ['SMA PerMinute', 'SMA Touch Once']);

  // Advance 15s and close bar at nowSec by pushing nowSec+60 at close=115:
  // - sma-close-every: fires #1 on bar close!
  // - sma-touch-once: already 'triggered', does not fire again
  // - sma-per-min: did not cross up again
  fakeNowMs += 15_000;
  bars.push(bar(nowSec + 60, 115));
  await monitor.poll();

  assert.equal(getRule('sma-close-every').state, 'armed');
  assert.deepEqual(titles(), ['SMA Close EveryTime', 'SMA PerMinute', 'SMA Touch Once']);

  // Pull SMA(5) back below 102: push 5 bars at close=95 (SMA(5)=95), then cross up at close=140 (SMA(5)=(95*4+140)/5=104)
  // Total elapsed since first sma-per-min trigger: 15s + 20s = 35s (< 60s cooldown)
  fakeNowMs += 20_000;
  for (let i = 1; i <= 5; i++) {
    bars.push(bar(nowSec + (1 + i) * 60, 95));
  }
  bars.push(bar(nowSec + 7 * 60, 140));
  await monitor.poll();

  // Because 35s < 60s, sma-per-min is suppressed by cooldown;
  // sma-close-every has not closed the bar at nowSec+7*60 yet.
  assert.equal(monitor.snapshot().history.length, 3);

  // Close the bar at nowSec+7*60 by pushing nowSec+8*60 at close=140:
  // - sma-close-every: fires #2 on bar close!
  fakeNowMs += 10_000; // elapsed 45s
  bars.push(bar(nowSec + 8 * 60, 140));
  await monitor.poll();

  assert.equal(monitor.snapshot().history.length, 4);
  assert.equal(monitor.snapshot().history[0].title, 'SMA Close EveryTime');

  // Now advance past 60s cooldown (+20s => 65s total >= 60s), pull SMA(5) below 102 and cross up again:
  fakeNowMs += 20_000;
  for (let i = 1; i <= 5; i++) {
    bars.push(bar(nowSec + (8 + i) * 60, 95));
  }
  bars.push(bar(nowSec + 14 * 60, 140));
  await monitor.poll();

  // sma-per-min fires #2!
  assert.equal(monitor.snapshot().history.length, 5);
  assert.equal(monitor.snapshot().history[0].title, 'SMA PerMinute');
  assert.equal(getRule('sma-touch-once').state, 'triggered');
});
