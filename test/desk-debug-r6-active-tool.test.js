import test from 'node:test';
import assert from 'node:assert/strict';

import { createDeskDebug } from '../src/desk-debug.js';

test('createDeskDebug passes through string activeTool in base and extended states', () => {
  const baseDebug = createDeskDebug({
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '5m',
      barCount: 100,
      activeTool: 'trend-line',
    }),
  });
  const baseState = baseDebug.getState();
  assert.equal(baseState.activeTool, 'trend-line');
  assert.equal(Object.isFrozen(baseState), true);

  const extDebug = createDeskDebug({
    extended: true,
    getWorkspaceState: () => ({
      symbol: 'BTCUSDT',
      interval: '5m',
      barCount: 100,
      activeTool: 'fib-retracement',
    }),
  });
  const extState = extDebug.getState();
  assert.equal(extState.activeTool, 'fib-retracement');
  assert.equal(Object.isFrozen(extState), true);
});

test('createDeskDebug normalizes non-string activeTool values to null', () => {
  for (const badValue of [null, undefined, 123, true, false, {}, [], () => 'trend-line']) {
    const debug = createDeskDebug({
      getWorkspaceState: () => ({
        symbol: 'ETHUSDT',
        interval: '15m',
        barCount: 50,
        activeTool: badValue,
      }),
    });
    const state = debug.getState();
    assert.equal(state.activeTool, null, `expected null for ${typeof badValue}`);
  }
});
