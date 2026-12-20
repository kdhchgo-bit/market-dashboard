import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createShortcutManager,
  parseShortcut,
  formatShortcutSignature,
  normalizeKeyEvent,
  RESERVED_MARKETDESK_BINDINGS,
  TRADINGVIEW_DEFAULT_BINDINGS,
  DEFAULT_SHORTCUT_BINDINGS,
} from '../src/shortcuts.js';

function makeEvent(overrides = {}) {
  let prevented = false;
  return {
    key: '',
    code: '',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    preventDefault() {
      prevented = true;
      this.defaultPrevented = true;
    },
    get wasPrevented() {
      return prevented;
    },
    ...overrides,
  };
}

function createActionRecorder(extra = {}) {
  const calls = [];
  const actions = new Proxy(
    { ...extra },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) => {
          calls.push({ action: String(prop), args });
        };
      },
    }
  );
  return { actions, calls };
}

test('parseShortcut & formatShortcutSignature handle standard, alias, and special keys', () => {
  assert.equal(formatShortcutSignature(parseShortcut('Ctrl+Shift+Z')), 'Ctrl+Shift+z');
  assert.equal(formatShortcutSignature(parseShortcut('Alt+T')), 'Alt+t');
  assert.equal(formatShortcutSignature(parseShortcut('+')), '+');
  assert.equal(formatShortcutSignature(parseShortcut('Ctrl++')), 'Ctrl++');
  assert.equal(formatShortcutSignature(parseShortcut('?')), 'Shift+?');
  assert.equal(formatShortcutSignature(parseShortcut('Esc')), 'Escape');
  assert.equal(formatShortcutSignature(parseShortcut('Del')), 'Delete');
  assert.equal(formatShortcutSignature(parseShortcut('Up')), 'ArrowUp');
});

test('all TradingView default bindings invoke expected actions', () => {
  const cases = [
    ['+ (Shift+Equal)', { code: 'Equal', key: '+', shiftKey: true }, 'chart.zoomTimeIn'],
    ['+ (NumpadAdd)', { code: 'NumpadAdd', key: '+' }, 'chart.zoomTimeIn'],
    ['= (Equal)', { code: 'Equal', key: '=' }, 'chart.zoomTimeIn'],
    ['- (Minus)', { code: 'Minus', key: '-' }, 'chart.zoomTimeOut'],
    ['- (NumpadSubtract)', { code: 'NumpadSubtract', key: '-' }, 'chart.zoomTimeOut'],
    ['Shift++ (Shift+NumpadAdd)', { code: 'NumpadAdd', key: '+', shiftKey: true }, 'chart.zoomPriceIn'],
    ['Shift+- (Shift+Minus)', { code: 'Minus', key: '_', shiftKey: true }, 'chart.zoomPriceOut'],
    ['ArrowLeft', { code: 'ArrowLeft', key: 'ArrowLeft' }, 'chart.panLeft'],
    ['ArrowRight', { code: 'ArrowRight', key: 'ArrowRight' }, 'chart.panRight'],
    ['ArrowUp', { code: 'ArrowUp', key: 'ArrowUp' }, 'chart.panUp'],
    ['ArrowDown', { code: 'ArrowDown', key: 'ArrowDown' }, 'chart.panDown'],
    ['End', { code: 'End', key: 'End' }, 'chart.scrollToLatest'],
    ['Space', { code: 'Space', key: ' ' }, 'chart.scrollToLatest'],
    ['Ctrl+Z', { code: 'KeyZ', key: 'z', ctrlKey: true }, 'chart.undo'],
    ['Ctrl+Y', { code: 'KeyY', key: 'y', ctrlKey: true }, 'chart.redo'],
    ['Ctrl+Shift+Z', { code: 'KeyZ', key: 'Z', ctrlKey: true, shiftKey: true }, 'chart.redo'],
    ['Alt+Shift+S', { code: 'KeyS', key: 'S', altKey: true, shiftKey: true }, 'chart.screenshot'],
    ['Alt+A', { code: 'KeyA', key: 'a', altKey: true }, 'scale.toggleAuto'],
    ['Alt+L', { code: 'KeyL', key: 'l', altKey: true }, 'scale.toggleLog'],
    ['Alt+P', { code: 'KeyP', key: 'p', altKey: true }, 'scale.togglePercent'],
    ['Alt+I', { code: 'KeyI', key: 'i', altKey: true }, 'scale.invert'],
    ['Alt+R', { code: 'KeyR', key: 'r', altKey: true }, 'scale.reset'],
    ['Alt+0', { code: 'Digit0', key: '0', altKey: true }, 'scale.reset'],
    ['Alt+T', { code: 'KeyT', key: 't', altKey: true }, 'tool.trendLine'],
    ['Alt+H', { code: 'KeyH', key: 'h', altKey: true }, 'tool.horizontalLine'],
    ['Alt+J', { code: 'KeyJ', key: 'j', altKey: true }, 'tool.horizontalRay'],
    ['Alt+V', { code: 'KeyV', key: 'v', altKey: true }, 'tool.verticalLine'],
    ['Alt+C', { code: 'KeyC', key: 'c', altKey: true }, 'tool.crossLine'],
    ['Alt+F', { code: 'KeyF', key: 'f', altKey: true }, 'tool.fibRetracement'],
    ['Alt+B', { code: 'KeyB', key: 'b', altKey: true }, 'tool.rectangle'],
    ['Alt+X', { code: 'KeyX', key: 'x', altKey: true }, 'tool.text'],
    ['Alt+D', { code: 'KeyD', key: 'd', altKey: true }, 'tool.brush'],
    ['Alt+M', { code: 'KeyM', key: 'm', altKey: true }, 'tool.toggleMagnet'],
    ['Alt+E', { code: 'KeyE', key: 'e', altKey: true }, 'tool.eraser'],
    ['Delete', { code: 'Delete', key: 'Delete' }, 'tool.deleteSelected'],
    ['Backspace', { code: 'Backspace', key: 'Backspace' }, 'tool.deleteSelected'],
    ['1', { code: 'Digit1', key: '1' }, 'interval.1m'],
    ['2', { code: 'Digit2', key: '2' }, 'interval.5m'],
    ['3', { code: 'Digit3', key: '3' }, 'interval.15m'],
    ['4', { code: 'Digit4', key: '4' }, 'interval.1h'],
    ['5', { code: 'Digit5', key: '5' }, 'interval.4h'],
    ['6', { code: 'Digit6', key: '6' }, 'interval.1d'],
    ['7', { code: 'Digit7', key: '7' }, 'interval.1w'],
    ['Alt+Shift+F', { code: 'KeyF', key: 'F', altKey: true, shiftKey: true }, 'overlay.toggleFootprint'],
    ['Alt+Shift+T', { code: 'KeyT', key: 'T', altKey: true, shiftKey: true }, 'overlay.toggleTpo'],
    ['Alt+Shift+H', { code: 'KeyH', key: 'H', altKey: true, shiftKey: true }, 'overlay.toggleHeatmap'],
  ];

  const { actions, calls } = createActionRecorder();
  const manager = createShortcutManager({ actions });

  for (const [label, eventInit, expectedAction] of cases) {
    calls.length = 0;
    const ev = makeEvent(eventInit);
    const handled = manager.handleKeyDown(ev);
    assert.equal(handled, true, `${label} should be handled`);
    assert.equal(ev.wasPrevented, true, `${label} should call preventDefault`);
    assert.equal(calls.length, 1, `${label} should trigger exactly one action`);
    assert.equal(calls[0].action, expectedAction, `${label} action mismatch`);
  }

  assert.equal(
    DEFAULT_SHORTCUT_BINDINGS.length,
    RESERVED_MARKETDESK_BINDINGS.length + TRADINGVIEW_DEFAULT_BINDINGS.length
  );
});

test('Korean IME layout (event.code) works and composing events are ignored', () => {
  const { actions, calls } = createActionRecorder();
  const manager = createShortcutManager({ actions });

  // Korean IME active: event.key is Hangul jamo, but event.code identifies physical key
  const imeCases = [
    [{ code: 'KeyT', key: 'ㅅ', altKey: true }, 'tool.trendLine'],
    [{ code: 'KeyA', key: 'ㅁ', altKey: true }, 'scale.toggleAuto'],
    [{ code: 'KeyZ', key: 'ㅋ', ctrlKey: true }, 'chart.undo'],
    [{ code: 'KeyZ', key: 'ㅋ', ctrlKey: true, shiftKey: true }, 'chart.redo'],
    [{ code: 'KeyK', key: 'ㅏ', ctrlKey: true }, 'symbol.search'],
  ];

  for (const [eventInit, expectedAction] of imeCases) {
    calls.length = 0;
    const ev = makeEvent(eventInit);
    const handled = manager.handleKeyDown(ev);
    assert.equal(handled, true);
    assert.equal(calls[0]?.action, expectedAction);
  }

  // Composing state (isComposing: true or keyCode: 229) must be ignored
  calls.length = 0;
  const composingTrue = makeEvent({ code: 'KeyT', key: 'ㅅ', altKey: true, isComposing: true });
  assert.equal(manager.handleKeyDown(composingTrue), false);
  assert.equal(composingTrue.wasPrevented, false);

  const keyCode229 = makeEvent({ code: 'KeyZ', key: 'Process', ctrlKey: true, keyCode: 229 });
  assert.equal(manager.handleKeyDown(keyCode229), false);
  assert.equal(keyCode229.wasPrevented, false);

  // Process key without code should also normalize to null
  assert.equal(normalizeKeyEvent({ key: 'Process', code: '' }), null);
  assert.equal(calls.length, 0);
});

test('isTextInput and isModalOpen block general shortcuts and hold keys, but allow Escape', () => {
  let inTextInput = true;
  let modalOpen = false;
  const { actions, calls } = createActionRecorder();
  const manager = createShortcutManager({
    actions,
    isTextInput: () => inTextInput,
    isModalOpen: () => modalOpen,
  });

  // In text input: normal shortcuts and modifier hold are blocked
  for (const evInit of [
    { code: 'KeyT', key: 't', altKey: true },
    { code: 'KeyK', key: 'k', ctrlKey: true },
    { code: 'Space', key: ' ' },
    { code: 'Slash', key: '/' },
    { code: 'ControlLeft', key: 'Control', ctrlKey: true },
  ]) {
    const ev = makeEvent(evInit);
    assert.equal(manager.handleKeyDown(ev), false);
    assert.equal(ev.wasPrevented, false);
  }
  assert.deepEqual(manager.getHeldKeys(), []);
  assert.equal(calls.length, 0);

  // Escape is allowed in text input
  const escInInput = makeEvent({ code: 'Escape', key: 'Escape' });
  assert.equal(manager.handleKeyDown(escInInput), true);
  assert.equal(escInInput.wasPrevented, true);
  assert.equal(calls.at(-1)?.action, 'tool.cursor');

  // Switch to modal open
  inTextInput = false;
  modalOpen = true;
  calls.length = 0;

  for (const evInit of [
    { code: 'KeyT', key: 't', altKey: true },
    { code: 'KeyK', key: 'k', ctrlKey: true },
    { code: 'Enter', key: 'Enter' },
    { code: 'Delete', key: 'Delete' },
    { code: 'ShiftLeft', key: 'Shift', shiftKey: true },
  ]) {
    const ev = makeEvent(evInit);
    assert.equal(manager.handleKeyDown(ev), false);
    assert.equal(ev.wasPrevented, false);
  }
  assert.deepEqual(manager.getHeldKeys(), []);
  assert.equal(calls.length, 0);

  // Escape is allowed in modal
  const escInModal = makeEvent({ code: 'Escape', key: 'Escape' });
  assert.equal(manager.handleKeyDown(escInModal), true);
  assert.equal(escInModal.wasPrevented, true);
  assert.equal(calls.at(-1)?.action, 'tool.cursor');
});

test('reserved MarketDesk bindings work and take priority over conflicting custom bindings', () => {
  const { actions, calls } = createActionRecorder();
  const customBindings = [
    { key: 'Ctrl+K', action: 'custom.overrideK' },
    { key: 'Ctrl+1', action: 'custom.override1' },
    { key: 'Ctrl+2', action: 'custom.override2' },
    { key: 'Ctrl+4', action: 'custom.override4' },
    { key: 'Ctrl+B', action: 'custom.overrideB' },
    { key: 'Ctrl+J', action: 'custom.overrideJ' },
    { key: 'Ctrl+S', action: 'custom.overrideS' },
    { key: 'F11', action: 'custom.overrideF11' },
    { key: 'Escape', action: 'custom.overrideEsc' },
    { key: '?', action: 'custom.overrideHelp' },
    { key: 'Alt+T', action: 'custom.trendline' },
  ];

  const manager = createShortcutManager({ actions, bindings: customBindings });

  const reservedCases = [
    [{ code: 'KeyK', key: 'k', ctrlKey: true }, 'symbol.search'],
    [{ code: 'Digit1', key: '1', ctrlKey: true }, 'layout.preset1x1'],
    [{ code: 'Digit2', key: '2', ctrlKey: true }, 'layout.preset1x2'],
    [{ code: 'Digit4', key: '4', ctrlKey: true }, 'layout.preset2x2'],
    [{ code: 'KeyB', key: 'b', ctrlKey: true }, 'panel.toggleRight'],
    [{ code: 'KeyJ', key: 'j', ctrlKey: true }, 'panel.toggleBottom'],
    [{ code: 'KeyS', key: 's', ctrlKey: true }, 'workspace.save'],
    [{ code: 'F11', key: 'F11' }, 'window.fullscreen'],
    [{ code: 'Escape', key: 'Escape' }, 'tool.cursor'],
    [{ code: 'Slash', key: '?', shiftKey: true }, 'panel.shortcuts'],
  ];

  for (const [evInit, expectedAction] of reservedCases) {
    calls.length = 0;
    const ev = makeEvent(evInit);
    assert.equal(manager.handleKeyDown(ev), true);
    assert.equal(calls[0]?.action, expectedAction);
  }

  // Non-reserved custom binding still applies
  calls.length = 0;
  assert.equal(manager.handleKeyDown(makeEvent({ code: 'KeyT', key: 't', altKey: true })), true);
  assert.equal(calls[0]?.action, 'custom.trendline');

  const listed = manager.list();
  const ctrlKEntry = listed.find(b => b.key === 'Ctrl+K');
  assert.equal(ctrlKEntry?.action, 'symbol.search');
  assert.equal(ctrlKEntry?.reserved, true);
});

test('Control/Shift hold state tracks handleKeyDown, handleKeyUp, repeat, and setEnabled(false)', () => {
  const holdEvents = [];
  const { actions, calls } = createActionRecorder();
  const manager = createShortcutManager({
    actions,
    onHoldChange: payload => holdEvents.push(payload),
  });

  // Control down -> hold.magnet active
  assert.equal(
    manager.handleKeyDown(makeEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true })),
    false
  );
  assert.deepEqual(manager.getHeldKeys(), ['Control']);
  assert.deepEqual(calls.at(-1), { action: 'hold.magnet', args: [true, ['Control']] });
  assert.deepEqual(holdEvents.at(-1), {
    key: 'Control',
    action: 'hold.magnet',
    active: true,
    heldKeys: ['Control'],
  });

  // Repeat keydown should not re-notify
  const countBeforeRepeat = calls.length;
  manager.handleKeyDown(
    makeEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true, repeat: true })
  );
  assert.equal(calls.length, countBeforeRepeat);

  // Shift down -> hold.snap active
  manager.handleKeyDown(makeEvent({ code: 'ShiftRight', key: 'Shift', shiftKey: true }));
  assert.deepEqual(manager.getHeldKeys(), ['Control', 'Shift']);
  assert.deepEqual(calls.at(-1), { action: 'hold.snap', args: [true, ['Control', 'Shift']] });

  // Control up -> releases only Control
  assert.equal(manager.handleKeyUp(makeEvent({ code: 'ControlLeft', key: 'Control' })), true);
  assert.deepEqual(manager.getHeldKeys(), ['Shift']);
  assert.deepEqual(calls.at(-1), { action: 'hold.magnet', args: [false, ['Shift']] });

  // Releasing unheld key returns false
  assert.equal(manager.handleKeyUp(makeEvent({ code: 'ControlLeft', key: 'Control' })), false);

  // setEnabled(false) releases remaining held keys and blocks further keydowns
  manager.setEnabled(false);
  assert.equal(manager.isEnabled(), false);
  assert.deepEqual(manager.getHeldKeys(), []);
  assert.deepEqual(calls.at(-1), { action: 'hold.snap', args: [false, []] });
  assert.deepEqual(holdEvents.at(-1), {
    key: 'Shift',
    action: 'hold.snap',
    active: false,
    heldKeys: [],
  });

  assert.equal(
    manager.handleKeyDown(makeEvent({ code: 'KeyT', key: 't', altKey: true })),
    false
  );
  manager.setEnabled(true);
  assert.equal(manager.isEnabled(), true);
  assert.equal(
    manager.handleKeyDown(makeEvent({ code: 'KeyT', key: 't', altKey: true })),
    true
  );
});

test('defaultPrevented events and actions returning false do not preventDefault', () => {
  const { actions } = createActionRecorder({
    'tool.trendLine': () => false,
  });
  const manager = createShortcutManager({ actions });

  const canceled = makeEvent({ code: 'KeyT', key: 't', altKey: true });
  assert.equal(manager.handleKeyDown(canceled), false);
  assert.equal(canceled.wasPrevented, false);

  const alreadyPrevented = makeEvent({ code: 'KeyR', key: 'r', altKey: true, defaultPrevented: true });
  assert.equal(manager.handleKeyDown(alreadyPrevented), false);
});
