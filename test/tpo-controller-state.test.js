import test from 'node:test';
import assert from 'node:assert/strict';
import { createTpoController } from '../src/tpo.js';

// 2026-01-05 00:00:00 UTC is a Monday (clean boundary for all sessions 30m..1w)
const BASE_MONDAY_UTC = Date.UTC(2026, 0, 5, 0, 0, 0) / 1000;

const SESSION_CASES = [
  { session: '30m', seconds: 1800 },
  { session: '1h', seconds: 3600 },
  { session: '2h', seconds: 7200 },
  { session: '4h', seconds: 14400 },
  { session: '8h', seconds: 28800 },
  { session: '1d', seconds: 86400 },
  { session: '1w', seconds: 604800 },
];

function makeTwoSessionBars(stepSeconds) {
  return [
    { time: BASE_MONDAY_UTC + 60, open: 100, high: 105, low: 99, close: 103, volume: 10 },
    { time: BASE_MONDAY_UTC + 120, open: 103, high: 106, low: 101, close: 104, volume: 10 },
    { time: BASE_MONDAY_UTC + stepSeconds + 60, open: 104, high: 108, low: 102, close: 107, volume: 10 },
    { time: BASE_MONDAY_UTC + stepSeconds + 120, open: 107, high: 109, low: 105, close: 106, volume: 10 },
  ];
}

function makeOneHour5mBars() {
  const bars = [];
  for (let i = 0; i < 12; i += 1) {
    const base = 1000 + (i % 4) * 5;
    bars.push({
      time: BASE_MONDAY_UTC + i * 300,
      open: base,
      high: base + 10,
      low: base - 5,
      close: base + 4,
      volume: 10,
    });
  }
  return bars;
}

test('createTpoController supports all 7 session lengths (30m, 1h, 2h, 4h, 8h, 1d, 1w)', () => {
  for (const { session, seconds } of SESSION_CASES) {
    const controller = createTpoController({
      session,
      sessionMode: 'utc',
      blockMinutes: 30,
      tickSize: 1,
    });

    const bars = makeTwoSessionBars(seconds);
    const result = controller.compute(bars);

    assert.equal(result.sessionInterval, session, `sessionInterval for ${session}`);
    assert.equal(result.options.session, session, `options.session for ${session}`);
    assert.equal(controller.getPrimitive().options().sessionInterval, session, `primitive sessionInterval for ${session}`);
    assert.equal(controller.getSessionCount(), 2, `2 sessions expected for ${session}`);
    assert.equal(controller.getState().sessions, 2, `getState().sessions for ${session}`);
  }

  // Transitioning across all 7 session lengths via setOptions on a single controller
  const shared = createTpoController({ session: '30m', sessionMode: 'utc', tickSize: 1 });
  for (const { session, seconds } of SESSION_CASES) {
    shared.setOptions({ session });
    const result = shared.compute(makeTwoSessionBars(seconds));
    assert.equal(result.sessionInterval, session);
    assert.equal(shared.getSessionCount(), 2);
    assert.equal(shared.getPrimitive().options().sessionInterval, session);
  }

  assert.throws(() => createTpoController({ session: '15m' }), RangeError);
  assert.throws(() => shared.setOptions({ session: 'invalid' }), RangeError);
});

test('createTpoController transitions between UTC and KST sessionMode', () => {
  // 2026-01-15 14:30 UTC (23:30 KST Jan 15) and 2026-01-15 15:30 UTC (00:30 KST Jan 16)
  const bars = [
    { time: Date.UTC(2026, 0, 15, 14, 30, 0) / 1000, open: 500, high: 505, low: 499, close: 502, volume: 10 },
    { time: Date.UTC(2026, 0, 15, 15, 30, 0) / 1000, open: 502, high: 506, low: 500, close: 504, volume: 10 },
  ];

  const controller = createTpoController({
    session: '1d',
    sessionMode: 'utc',
    tickSize: 1,
  });

  assert.equal(controller.getState().sessionMode, 'utc');
  assert.equal(controller.getPrimitive().options().sessionMode, 'utc');

  const utcResult = controller.compute(bars);
  assert.equal(utcResult.sessionMode, 'utc');
  assert.equal(utcResult.options.timezone, 'UTC');
  assert.equal(controller.getSessionCount(), 1);

  // Switch via setSessionMode
  assert.equal(controller.setSessionMode('KST'), 'kst');
  assert.equal(controller.getState().sessionMode, 'kst');
  assert.equal(controller.getPrimitive().options().sessionMode, 'kst');

  const kstResult = controller.compute(bars);
  assert.equal(kstResult.sessionMode, 'kst');
  assert.equal(kstResult.options.timezone, 'Asia/Seoul');
  assert.equal(controller.getSessionCount(), 2);

  // Switch back via setOptions
  controller.setOptions({ sessionMode: ' utc ' });
  assert.equal(controller.getState().sessionMode, 'utc');
  assert.equal(controller.getPrimitive().options().sessionMode, 'utc');

  const backToUtc = controller.compute(bars);
  assert.equal(backToUtc.sessionMode, 'utc');
  assert.equal(controller.getSessionCount(), 1);

  // Per-call override in compute()
  const overrideResult = controller.compute(bars, { sessionMode: 'kst' });
  assert.equal(overrideResult.sessionMode, 'kst');
  assert.equal(overrideResult.options.timezone, 'Asia/Seoul');
  assert.equal(controller.getSessionCount(), 2);
  assert.equal(controller.getPrimitive().options().sessionMode, 'kst');

  assert.throws(() => controller.setSessionMode('est'), RangeError);
  assert.throws(() => controller.setOptions({ sessionMode: 'pst' }), RangeError);
  assert.throws(() => controller.compute(bars, { sessionMode: 'invalid' }), RangeError);
});

test('createTpoController handles blockMinutes 5, 15, 30, 60', () => {
  const bars = makeOneHour5mBars();
  const expected = [
    { blockMinutes: 5, blockInterval: '5m', periodCount: 12 },
    { blockMinutes: 15, blockInterval: '15m', periodCount: 4 },
    { blockMinutes: 30, blockInterval: '30m', periodCount: 2 },
    { blockMinutes: 60, blockInterval: '1h', periodCount: 1 },
  ];

  const controller = createTpoController({
    session: '4h',
    sessionMode: 'utc',
    blockMinutes: 30,
    tickSize: 1,
  });

  for (const { blockMinutes, blockInterval, periodCount } of expected) {
    controller.setOptions({ blockMinutes });
    const result = controller.compute(bars);
    assert.equal(result.blockInterval, blockInterval);
    assert.equal(result.options.blockMinutes, blockMinutes);
    assert.equal(result.sessions.length, 1);
    assert.equal(result.sessions[0].periods.length, periodCount);
  }

  // Per-call compute override
  const callOverride = controller.compute(bars, { blockMinutes: 15 });
  assert.equal(callOverride.blockInterval, '15m');
  assert.equal(callOverride.options.blockMinutes, 15);
  assert.equal(callOverride.sessions[0].periods.length, 4);
});

test('createTpoController transitions between rowSizeMode auto and manual', () => {
  const bars = makeOneHour5mBars();

  const controller = createTpoController({
    session: '4h',
    sessionMode: 'utc',
    rowSizeMode: 'auto',
    rowSize: 25,
    tickSize: 1,
  });

  // In auto mode, rowSize: 25 should not be forced as manual priceStep
  const autoResult = controller.compute(bars);
  assert.ok(Number.isFinite(autoResult.priceStep) && autoResult.priceStep > 0);
  assert.equal(autoResult.rowSize, autoResult.priceStep);
  assert.notEqual(autoResult.priceStep, 25);

  // Switch to manual mode via setOptions
  controller.setOptions({ rowSizeMode: 'manual', rowSize: 5 });
  const manualResult = controller.compute(bars);
  assert.equal(manualResult.priceStep, 5);
  assert.equal(manualResult.rowSize, 5);
  assert.equal(manualResult.options.rowSize, 5);

  // Switch back to auto mode via setOptions (should ignore previously set manual rowSize: 5)
  controller.setOptions({ rowSizeMode: 'auto' });
  const backAutoResult = controller.compute(bars);
  assert.equal(backAutoResult.priceStep, autoResult.priceStep);

  // Per-call override to manual
  const overrideManual = controller.compute(bars, { rowSizeMode: 'manual', rowSize: 10 });
  assert.equal(overrideManual.priceStep, 10);
  assert.equal(overrideManual.rowSize, 10);

  assert.throws(() => createTpoController({ rowSizeMode: 'fixed' }), RangeError);
  assert.throws(() => controller.setOptions({ rowSizeMode: 'invalid' }), RangeError);
});

test('createTpoController getState(), getSessionCount(), and setEnabled() state transitions', () => {
  const controller = createTpoController({
    session: '4h',
    sessionMode: 'utc',
    enabled: false,
    tickSize: 1,
  });

  // Initial state before any compute
  assert.equal(controller.getResult(), null);
  assert.equal(controller.getSessionCount(), 0);
  assert.deepEqual(controller.getState(), {
    enabled: false,
    sessions: 0,
    sessionMode: 'utc',
  });

  // Enable via setEnabled
  assert.equal(controller.setEnabled(true), true);
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 0,
    sessionMode: 'utc',
  });

  // Compute 2 sessions
  const bars = makeTwoSessionBars(14400);
  const result = controller.compute(bars);
  assert.equal(controller.getResult(), result);
  assert.equal(controller.getSessionCount(), 2);
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 2,
    sessionMode: 'utc',
  });

  // Disable via setEnabled(false) preserves last computed session count
  assert.equal(controller.setEnabled(0), false);
  assert.equal(controller.getSessionCount(), 2);
  assert.deepEqual(controller.getState(), {
    enabled: false,
    sessions: 2,
    sessionMode: 'utc',
  });

  // Re-enable via setOptions({ enabled: true }) and change sessionMode
  controller.setOptions({ enabled: true, sessionMode: 'kst' });
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 2,
    sessionMode: 'kst',
  });

  // Compute empty bars resets session count to 0
  controller.compute([]);
  assert.equal(controller.getSessionCount(), 0);
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 0,
    sessionMode: 'kst',
  });
});
