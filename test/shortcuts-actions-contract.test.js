import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRADINGVIEW_DEFAULT_BINDINGS,
  RESERVED_MARKETDESK_BINDINGS,
  DEFAULT_SHORTCUT_BINDINGS,
  createShortcutManager,
} from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';

function collectActions(bindings) {
  return [...new Set(bindings.map((binding) => binding.action))];
}

test('TRADINGVIEW_DEFAULT_BINDINGS의 모든 액션이 createShortcutActions() 반환 맵에 함수로 존재한다', () => {
  const actions = createShortcutActions();
  const requiredActions = collectActions(TRADINGVIEW_DEFAULT_BINDINGS);

  assert.ok(requiredActions.length > 0, 'TRADINGVIEW_DEFAULT_BINDINGS must not be empty');

  const missing = requiredActions.filter((action) => typeof actions[action] !== 'function');
  assert.deepEqual(
    missing,
    [],
    `Missing handlers in createShortcutActions() for TRADINGVIEW_DEFAULT_BINDINGS: ${missing.join(', ')}`,
  );
});

test('RESERVED_MARKETDESK_BINDINGS의 모든 액션이 createShortcutActions() 반환 맵에 함수로 존재한다', () => {
  const actions = createShortcutActions();
  const requiredActions = collectActions(RESERVED_MARKETDESK_BINDINGS);

  assert.ok(requiredActions.length > 0, 'RESERVED_MARKETDESK_BINDINGS must not be empty');

  const missing = requiredActions.filter((action) => typeof actions[action] !== 'function');
  assert.deepEqual(
    missing,
    [],
    `Missing handlers in createShortcutActions() for RESERVED_MARKETDESK_BINDINGS: ${missing.join(', ')}`,
  );
});

test('shortcuts.js의 모든 등록 바인딩과 hold 액션이 createShortcutActions()에 존재하며 manager와 계약이 일치한다', () => {
  const actions = createShortcutActions();
  const manager = createShortcutManager({ actions });
  const registeredActions = collectActions([
    ...RESERVED_MARKETDESK_BINDINGS,
    ...TRADINGVIEW_DEFAULT_BINDINGS,
  ]);
  const defaultActions = collectActions(DEFAULT_SHORTCUT_BINDINGS);
  const listedActions = collectActions(manager.list());

  assert.deepEqual(new Set(defaultActions), new Set(registeredActions));
  assert.deepEqual(new Set(listedActions), new Set(registeredActions));

  for (const action of [...registeredActions, 'hold.magnet', 'hold.snap']) {
    assert.equal(
      typeof actions[action],
      'function',
      `Expected createShortcutActions()["${action}"] to be a function`,
    );
  }
});
