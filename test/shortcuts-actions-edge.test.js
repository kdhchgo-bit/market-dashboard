import test from 'node:test';
import assert from 'node:assert/strict';
import { createShortcutActions } from '../src/shortcuts-actions.js';

function createDrawWidget({
  initialMagnet = 'off',
  initialErasing = false,
  withMagnetMode = true,
  withErasing = true,
  history = undefined,
} = {}) {
  let magnet = initialMagnet;
  let erasing = initialErasing;
  const calls = [];

  const draw = {
    setOptions(opts) {
      if (opts && 'magnet' in opts) {
        magnet = opts.magnet;
      }
      calls.push(['draw.setOptions', opts]);
    },
    setEraser(active) {
      erasing = Boolean(active);
      calls.push(['draw.setEraser', erasing]);
    },
    undo() {
      calls.push(['draw.undo']);
    },
    redo() {
      calls.push(['draw.redo']);
    },
  };

  if (withMagnetMode) {
    draw.magnetMode = () => magnet;
  }
  if (withErasing) {
    draw.erasing = () => erasing;
  }

  const widget = { draw };
  if (history !== undefined) {
    widget.history = history;
  }

  return {
    widget,
    calls,
    getMagnet: () => magnet,
    getErasing: () => erasing,
  };
}

test('tool.toggleMagnet cycles off -> weak -> strong -> off', () => {
  const ctx = createDrawWidget({ initialMagnet: 'off' });
  const actions = createShortcutActions({ getActiveWidget: () => ctx.widget });

  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(ctx.getMagnet(), 'weak');

  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(ctx.getMagnet(), 'strong');

  assert.equal(actions['tool.toggleMagnet'](), true);
  assert.equal(ctx.getMagnet(), 'off');

  assert.deepEqual(ctx.calls, [
    ['draw.setOptions', { magnet: 'weak' }],
    ['draw.setOptions', { magnet: 'strong' }],
    ['draw.setOptions', { magnet: 'off' }],
  ]);
});

test('tool.toggleMagnet edge cases: missing magnetMode, unknown mode, missing setOptions', () => {
  const noModeCtx = createDrawWidget({ withMagnetMode: false });
  const noModeActions = createShortcutActions({ getActiveWidget: () => noModeCtx.widget });
  assert.equal(noModeActions['tool.toggleMagnet'](), true);
  assert.equal(noModeCtx.getMagnet(), 'weak');

  const unknownCtx = createDrawWidget({ initialMagnet: 'unexpected' });
  const unknownActions = createShortcutActions({ getActiveWidget: () => unknownCtx.widget });
  assert.equal(unknownActions['tool.toggleMagnet'](), true);
  assert.equal(unknownCtx.getMagnet(), 'weak');

  const noSetOptionsActions = createShortcutActions({
    getActiveWidget: () => ({ draw: {} }),
  });
  assert.equal(noSetOptionsActions['tool.toggleMagnet'](), false);
});

test('hold.magnet press/release restores previous magnet state for off, weak, and strong', () => {
  for (const [initial, expectedDuringHold] of [
    ['off', 'weak'],
    ['weak', 'off'],
    ['strong', 'off'],
  ]) {
    const ctx = createDrawWidget({ initialMagnet: initial });
    const holdEvents = [];
    const actions = createShortcutActions({
      getActiveWidget: () => ctx.widget,
      onHoldMagnet: (active, heldKeys) => holdEvents.push([active, heldKeys]),
    });

    assert.equal(actions['hold.magnet'](true, ['Control']), true);
    assert.equal(ctx.getMagnet(), expectedDuringHold);

    // Repeated keydown while held must not overwrite savedMagnetMode
    assert.equal(actions['hold.magnet'](true, ['Control']), true);
    assert.equal(ctx.getMagnet(), expectedDuringHold);

    assert.equal(actions['hold.magnet'](false, []), true);
    assert.equal(ctx.getMagnet(), initial);

    assert.deepEqual(holdEvents, [
      [true, ['Control']],
      [true, ['Control']],
      [false, []],
    ]);
  }
});

test('hold.magnet edge cases: release without prior press and missing draw', () => {
  const ctx = createDrawWidget({ initialMagnet: 'strong' });
  let activeWidget = ctx.widget;
  const actions = createShortcutActions({ getActiveWidget: () => activeWidget });

  // Release before any press should not mutate magnet options
  assert.equal(actions['hold.magnet'](false, []), true);
  assert.equal(ctx.calls.length, 0);
  assert.equal(ctx.getMagnet(), 'strong');

  // Press with draw, then widget disappears before release -> clears saved state cleanly
  assert.equal(actions['hold.magnet'](true, ['Control']), true);
  assert.equal(ctx.getMagnet(), 'off');

  activeWidget = null;
  assert.equal(actions['hold.magnet'](false, []), false);

  // Subsequent press/release with widget back uses current mode rather than stale saved state
  activeWidget = ctx.widget;
  assert.equal(actions['hold.magnet'](true, ['Control']), true);
  assert.equal(ctx.getMagnet(), 'weak');
  assert.equal(actions['hold.magnet'](false, []), true);
  assert.equal(ctx.getMagnet(), 'off');
});

test('tool.eraser toggles erasing state and handles missing erasing/setEraser', () => {
  const ctx = createDrawWidget({ initialErasing: false });
  const actions = createShortcutActions({ getActiveWidget: () => ctx.widget });

  assert.equal(actions['tool.eraser'](), true);
  assert.equal(ctx.getErasing(), true);

  assert.equal(actions['tool.eraser'](), true);
  assert.equal(ctx.getErasing(), false);

  assert.deepEqual(ctx.calls, [
    ['draw.setEraser', true],
    ['draw.setEraser', false],
  ]);

  const noErasingGetterCtx = createDrawWidget({ withErasing: false });
  const noGetterActions = createShortcutActions({
    getActiveWidget: () => noErasingGetterCtx.widget,
  });
  assert.equal(noGetterActions['tool.eraser'](), true);
  assert.equal(noErasingGetterCtx.getErasing(), true);

  const noSetEraserActions = createShortcutActions({
    getActiveWidget: () => ({ draw: {} }),
  });
  assert.equal(noSetEraserActions['tool.eraser'](), false);
});

test('chart.undo and chart.redo fall back to widget.draw.undo/redo when widget.history is absent', () => {
  const ctxNoHistory = createDrawWidget({ history: undefined });
  const actionsNoHistory = createShortcutActions({
    getActiveWidget: () => ctxNoHistory.widget,
  });

  assert.equal(actionsNoHistory['chart.undo'](), true);
  assert.equal(actionsNoHistory['chart.redo'](), true);
  assert.equal(actionsNoHistory['draw.undo'](), true);
  assert.equal(actionsNoHistory['draw.redo'](), true);
  assert.deepEqual(ctxNoHistory.calls, [
    ['draw.undo'],
    ['draw.redo'],
    ['draw.undo'],
    ['draw.redo'],
  ]);

  // Empty history object without undo/redo methods also falls back to draw
  const ctxEmptyHistory = createDrawWidget({ history: {} });
  const actionsEmptyHistory = createShortcutActions({
    getActiveWidget: () => ctxEmptyHistory.widget,
  });
  assert.equal(actionsEmptyHistory['chart.undo'](), true);
  assert.equal(actionsEmptyHistory['chart.redo'](), true);
  assert.deepEqual(ctxEmptyHistory.calls, [['draw.undo'], ['draw.redo']]);

  // When widget.history.undo/redo exist, prefer widget.history over widget.draw
  const historyCalls = [];
  const ctxWithHistory = createDrawWidget({
    history: {
      undo: () => historyCalls.push('history.undo'),
      redo: () => historyCalls.push('history.redo'),
    },
  });
  const actionsWithHistory = createShortcutActions({
    getActiveWidget: () => ctxWithHistory.widget,
  });
  assert.equal(actionsWithHistory['chart.undo'](), true);
  assert.equal(actionsWithHistory['chart.redo'](), true);
  assert.deepEqual(historyCalls, ['history.undo', 'history.redo']);
  assert.deepEqual(ctxWithHistory.calls, []);

  // Neither widget.history nor widget.draw.undo/redo -> returns false
  const actionsEmpty = createShortcutActions({ getActiveWidget: () => ({}) });
  assert.equal(actionsEmpty['chart.undo'](), false);
  assert.equal(actionsEmpty['chart.redo'](), false);
});
