import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMarketProfile,
  MarketProfile,
  TpoPrimitive,
  createTpoController,
  createTpoPrimitive,
  resolveSessionTimezone,
  rowTicksFor,
} from '../src/tpo.js';

const BASE_UTC = Date.UTC(2026, 0, 15, 0, 0, 0) / 1000;

function makeSingleSessionBars() {
  return [
    { time: BASE_UTC + 0 * 1800, open: 100, high: 104, low: 100, close: 103, volume: 10 },
    { time: BASE_UTC + 1 * 1800, open: 103, high: 103, low: 101, close: 102, volume: 10 },
    { time: BASE_UTC + 2 * 1800, open: 102, high: 102, low: 101, close: 101, volume: 10 },
    { time: BASE_UTC + 3 * 1800, open: 101, high: 102, low: 100, close: 102, volume: 10 },
  ];
}

test('createTpoController computes expected POC, VAH, VAL, letters, IB, and poorHigh/poorLow', () => {
  const bars = makeSingleSessionBars();
  const controller = createTpoController({
    rowTicks: 1,
    sessionMode: 'utc',
    blockMinutes: 30,
  });

  const result = controller.compute(bars, { tickSize: 1 });
  const direct = computeMarketProfile(bars, {
    tickSize: 1,
    rowTicks: 1,
    blockMinutes: 30,
    timezone: 'UTC',
  });

  assert.deepEqual(result, direct);
  assert.equal(controller.getSessionCount(), 1);
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 1,
    sessionMode: 'utc',
  });

  const session = result.sessions[0];
  assert.equal(session.poc, 102);
  assert.equal(session.vah, 103);
  assert.equal(session.val, 101);
  assert.deepEqual(session.initialBalance, { high: 104, low: 100 });
  assert.equal(session.poorHigh, false);
  assert.equal(session.poorLow, true);
  assert.deepEqual(
    session.levels.map((l) => ({ price: l.price, letters: l.letters, count: l.count })),
    [
      { price: 104, letters: 'A', count: 1 },
      { price: 103, letters: 'AB', count: 2 },
      { price: 102, letters: 'ABCD', count: 4 },
      { price: 101, letters: 'ABCD', count: 4 },
      { price: 100, letters: 'AD', count: 2 },
    ],
  );
});

test('createTpoController detects poorHigh and shifted IB when second half breaks out', () => {
  // Periods A & B stay inside [200, 202]; periods C & D trade up to 204 twice (poorHigh)
  const bars = [
    { time: BASE_UTC + 0 * 1800, open: 200, high: 202, low: 200, close: 201, volume: 5 },
    { time: BASE_UTC + 1 * 1800, open: 201, high: 202, low: 201, close: 202, volume: 5 },
    { time: BASE_UTC + 2 * 1800, open: 202, high: 204, low: 202, close: 204, volume: 5 },
    { time: BASE_UTC + 3 * 1800, open: 204, high: 204, low: 203, close: 203, volume: 5 },
  ];
  const controller = createTpoController({ rowTicks: 1, sessionMode: 'utc', blockMinutes: 30 });
  const result = controller.compute(bars, { tickSize: 1 });
  const session = result.sessions[0];

  assert.deepEqual(session.initialBalance, { high: 202, low: 200 });
  assert.equal(session.poorHigh, true);
  assert.equal(session.poorLow, false);
  assert.equal(session.levels.find((l) => l.price === 204).letters, 'CD');
  assert.equal(session.levels.find((l) => l.price === 200).letters, 'A');
  assert.equal(session.poc, 202);
});

test('UTC vs KST sessionMode separates sessions at 15:00 UTC (00:00 KST)', () => {
  // 2026-01-15 14:30 UTC (23:30 KST Jan 15) and 2026-01-15 15:30 UTC (00:30 KST Jan 16)
  const tBeforeKstMidnight = Date.UTC(2026, 0, 15, 14, 30, 0) / 1000;
  const tAfterKstMidnight = Date.UTC(2026, 0, 15, 15, 30, 0) / 1000;
  const bars = [
    { time: tBeforeKstMidnight, open: 500, high: 502, low: 500, close: 501, volume: 10 },
    { time: tAfterKstMidnight, open: 501, high: 503, low: 501, close: 502, volume: 10 },
  ];

  assert.equal(resolveSessionTimezone('utc'), 'UTC');
  assert.equal(resolveSessionTimezone('kst'), 'Asia/Seoul');

  const utcCtrl = createTpoController({ rowTicks: 1, sessionMode: 'utc' });
  const utcResult = utcCtrl.compute(bars, { tickSize: 1 });
  assert.equal(utcCtrl.getSessionCount(), 1);
  assert.equal(utcResult.sessions[0].levels.find((l) => l.price === 501).letters, 'AC');

  const kstCtrl = createTpoController({ rowTicks: 1, sessionMode: 'kst' });
  const kstResult = kstCtrl.compute(bars, { tickSize: 1 });
  assert.equal(kstCtrl.getSessionCount(), 2);
  assert.deepEqual(kstCtrl.getState(), {
    enabled: true,
    sessions: 2,
    sessionMode: 'kst',
  });
  assert.equal(kstResult.sessions[0].startTime, tBeforeKstMidnight);
  assert.equal(kstResult.sessions[1].startTime, tAfterKstMidnight);
  assert.equal(kstResult.sessions[0].poc, 502);
  assert.equal(kstResult.sessions[1].poc, 503);
});

test('TpoPrimitive disables autoscaleInfo and enables expected TPO visual defaults', () => {
  const controller = createTpoController({
    rowTicks: 10,
    sessionMode: 'utc',
    blockMinutes: 30,
    primitiveOptions: { blockDisplay: 'blocks+letters' },
  });

  const primitive = controller.getPrimitive();
  assert.ok(primitive instanceof MarketProfile);
  assert.ok(primitive instanceof TpoPrimitive);

  // Even after loading real session data, autoscaleInfo must remain null
  const result = controller.compute(makeSingleSessionBars(), { tickSize: 1, rowTicks: 1 });
  assert.equal(primitive.autoscaleInfo(), null);

  // Base MarketProfile returns { min, max } for the same data
  const basePrimitive = new MarketProfile(result);
  assert.deepEqual(basePrimitive.autoscaleInfo(), { min: 100, max: 104 });

  const opts = primitive.options();
  assert.equal(opts.blockDisplay, 'blocks+letters');
  assert.equal(opts.showPoc, true);
  assert.equal(opts.showValueArea, true);
  assert.equal(opts.fillValueArea, true);
  assert.equal(opts.showInitialBalance, true);
  assert.equal(opts.showPoorHighLow, true);

  // Default createTpoPrimitive uses blockDisplay: 'auto'
  const defaultPrim = createTpoPrimitive();
  assert.equal(defaultPrim.options().blockDisplay, 'auto');
  assert.equal(defaultPrim.options().showPoorHighLow, true);
  assert.equal(defaultPrim.autoscaleInfo(), null);
});

test('controller supports rowSize via rowTicksFor, empty bars, and state updates', () => {
  const controller = createTpoController();
  assert.deepEqual(controller.getState(), {
    enabled: true,
    sessions: 0,
    sessionMode: 'utc',
  });

  const emptyResult = controller.compute([]);
  assert.equal(emptyResult.sessions.length, 0);
  assert.equal(controller.getSessionCount(), 0);

  // rowSize 2 with tickSize 0.1 -> rowTicks = 20
  const bars = [
    { time: BASE_UTC, open: 10, high: 14, low: 10, close: 12, volume: 1 },
  ];
  const res = controller.compute(bars, { tickSize: 0.1, rowSize: 2 });
  assert.equal(res.options.rowTicks, rowTicksFor(2, 0.1));
  assert.equal(res.options.rowTicks, 20);

  controller.setEnabled(false);
  controller.setSessionMode('kst');
  assert.deepEqual(controller.getState(), {
    enabled: false,
    sessions: 1,
    sessionMode: 'kst',
  });
});
