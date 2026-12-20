import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  createShortcutManager,
  parseShortcut,
  formatShortcutSignature,
} from '../src/shortcuts.js';

/**
 * Expected action names from:
 * - 통합요청/인터페이스_shortcuts.md (Section 3.1 - 3.5)
 * - 통합요청/인터페이스_chart-interactions.md (Section 3)
 */
const SPEC_ALL_ACTIONS = new Set([
  // 3.1 chart.*
  'chart.zoomTimeIn',
  'chart.zoomTimeOut',
  'chart.zoomPriceIn',
  'chart.zoomPriceOut',
  'chart.panLeft',
  'chart.panRight',
  'chart.panUp',
  'chart.panDown',
  'chart.scrollToLatest',
  'chart.undo',
  'chart.redo',
  'chart.screenshot',

  // 3.2 scale.*
  'scale.toggleAuto',
  'scale.toggleLog',
  'scale.togglePercent',
  'scale.invert',
  'scale.reset',

  // 3.3 tool.*
  'tool.cursor',
  'tool.trendLine',
  'tool.ray',
  'tool.extendedLine',
  'tool.arrow',
  'tool.horizontalLine',
  'tool.horizontalRay',
  'tool.verticalLine',
  'tool.crossLine',
  'tool.parallelChannel',
  'tool.fibRetracement',
  'tool.fibExtension',
  'tool.rectangle',
  'tool.text',
  'tool.brush',
  'tool.highlighter',
  'tool.measure',
  'tool.toggleMagnet',
  'tool.eraser',
  'tool.deleteSelected',
  'tool.clearAll',

  // 3.4 interval.*, symbol.*
  'symbol.search',
  'interval.1m',
  'interval.5m',
  'interval.15m',
  'interval.1h',
  'interval.4h',
  'interval.1d',
  'interval.1w',

  // 3.5 panel.*, layout.*, workspace.*, window.*, overlay.*
  'panel.toggleRight',
  'panel.toggleBottom',
  'panel.shortcuts',
  'layout.preset1x1',
  'layout.preset1x2',
  'layout.preset2x2',
  'workspace.save',
  'window.fullscreen',
  'overlay.toggleFootprint',
  'overlay.toggleTpo',
  'overlay.toggleHeatmap',
]);

/**
 * Expected key -> action mappings from 인터페이스_shortcuts.md & 인터페이스_chart-interactions.md
 */
const SPEC_KEYED_BINDINGS = [
  // chart.*
  { key: '+', action: 'chart.zoomTimeIn' },
  { key: '=', action: 'chart.zoomTimeIn' },
  { key: '-', action: 'chart.zoomTimeOut' },
  { key: 'Shift++', action: 'chart.zoomPriceIn' },
  { key: 'Shift+-', action: 'chart.zoomPriceOut' },
  { key: 'ArrowLeft', action: 'chart.panLeft' },
  { key: 'ArrowRight', action: 'chart.panRight' },
  { key: 'ArrowUp', action: 'chart.panUp' },
  { key: 'ArrowDown', action: 'chart.panDown' },
  { key: 'End', action: 'chart.scrollToLatest' },
  { key: 'Space', action: 'chart.scrollToLatest' },
  { key: 'Ctrl+Z', action: 'chart.undo' },
  { key: 'Ctrl+Y', action: 'chart.redo' },
  { key: 'Ctrl+Shift+Z', action: 'chart.redo' },
  { key: 'Alt+Shift+S', action: 'chart.screenshot' },

  // scale.* (also in 인터페이스_chart-interactions.md Section 3)
  { key: 'Alt+A', action: 'scale.toggleAuto' },
  { key: 'Alt+L', action: 'scale.toggleLog' },
  { key: 'Alt+P', action: 'scale.togglePercent' },
  { key: 'Alt+I', action: 'scale.invert' },
  { key: 'Alt+R', action: 'scale.reset' },
  { key: 'Alt+0', action: 'scale.reset' },

  // tool.*
  { key: 'Escape', action: 'tool.cursor' },
  { key: 'Alt+T', action: 'tool.trendLine' },
  { key: 'Alt+H', action: 'tool.horizontalLine' },
  { key: 'Alt+J', action: 'tool.horizontalRay' },
  { key: 'Alt+V', action: 'tool.verticalLine' },
  { key: 'Alt+C', action: 'tool.crossLine' },
  { key: 'Alt+F', action: 'tool.fibRetracement' },
  { key: 'Alt+B', action: 'tool.rectangle' },
  { key: 'Alt+X', action: 'tool.text' },
  { key: 'Alt+D', action: 'tool.brush' },
  { key: 'Alt+M', action: 'tool.toggleMagnet' },
  { key: 'Alt+E', action: 'tool.eraser' },
  { key: 'Delete', action: 'tool.deleteSelected' },
  { key: 'Backspace', action: 'tool.deleteSelected' },

  // symbol.* & interval.*
  { key: 'Ctrl+K', action: 'symbol.search' },
  { key: '1', action: 'interval.1m' },
  { key: '2', action: 'interval.5m' },
  { key: '3', action: 'interval.15m' },
  { key: '4', action: 'interval.1h' },
  { key: '5', action: 'interval.4h' },
  { key: '6', action: 'interval.1d' },
  { key: '7', action: 'interval.1w' },

  // panel.*, layout.*, workspace.*, window.*, overlay.*
  { key: 'Ctrl+B', action: 'panel.toggleRight' },
  { key: 'Ctrl+J', action: 'panel.toggleBottom' },
  { key: '?', action: 'panel.shortcuts' },
  { key: 'Ctrl+1', action: 'layout.preset1x1' },
  { key: 'Ctrl+2', action: 'layout.preset1x2' },
  { key: 'Ctrl+4', action: 'layout.preset2x2' },
  { key: 'Ctrl+S', action: 'workspace.save' },
  { key: 'F11', action: 'window.fullscreen' },
  { key: 'Alt+Shift+F', action: 'overlay.toggleFootprint' },
  { key: 'Alt+Shift+T', action: 'overlay.toggleTpo' },
  { key: 'Alt+Shift+H', action: 'overlay.toggleHeatmap' },
];

function canonicalSig(keyStr) {
  return formatShortcutSignature(parseShortcut(keyStr));
}

test('contract: all action names in DEFAULT_SHORTCUT_BINDINGS match 인터페이스_shortcuts.md', () => {
  const unknownActions = DEFAULT_SHORTCUT_BINDINGS.filter(
    binding => !SPEC_ALL_ACTIONS.has(binding.action),
  ).map(binding => `${binding.key} -> ${binding.action}`);

  assert.deepEqual(
    unknownActions,
    [],
    `Actions in src/shortcuts.js not found in 인터페이스_shortcuts.md:\n${unknownActions.join('\n')}`,
  );
});

test('contract: all keyed bindings in 인터페이스_shortcuts.md exist with matching action names', () => {
  const actualBySig = new Map();
  for (const binding of DEFAULT_SHORTCUT_BINDINGS) {
    actualBySig.set(canonicalSig(binding.key), binding.action);
  }

  const mismatches = [];
  for (const expected of SPEC_KEYED_BINDINGS) {
    const sig = canonicalSig(expected.key);
    const actualAction = actualBySig.get(sig);
    if (actualAction !== expected.action) {
      mismatches.push(
        `${expected.key}: expected "${expected.action}", got ${actualAction ? `"${actualAction}"` : 'MISSING'}`,
      );
    }
  }

  assert.deepEqual(
    mismatches,
    [],
    `Keyed action mismatches against 인터페이스_shortcuts.md:\n${mismatches.join('\n')}`,
  );
});

test('contract: createShortcutManager dispatches 인터페이스_chart-interactions.md Section 3 actions', () => {
  const chartInteractionCases = [
    { key: 'Alt+A', event: { code: 'KeyA', altKey: true }, expectedAction: 'scale.toggleAuto' },
    { key: 'Alt+L', event: { code: 'KeyL', altKey: true }, expectedAction: 'scale.toggleLog' },
    { key: 'Alt+P', event: { code: 'KeyP', altKey: true }, expectedAction: 'scale.togglePercent' },
    { key: 'Alt+I', event: { code: 'KeyI', altKey: true }, expectedAction: 'scale.invert' },
    { key: 'Alt+R', event: { code: 'KeyR', altKey: true }, expectedAction: 'scale.reset' },
    { key: 'End', event: { code: 'End' }, expectedAction: 'chart.scrollToLatest' },
    { key: 'Space', event: { code: 'Space' }, expectedAction: 'chart.scrollToLatest' },
    { key: '+', event: { code: 'Equal', shiftKey: true }, expectedAction: 'chart.zoomTimeIn' },
    { key: '-', event: { code: 'Minus' }, expectedAction: 'chart.zoomTimeOut' },
    { key: 'Shift++', event: { code: 'NumpadAdd', shiftKey: true }, expectedAction: 'chart.zoomPriceIn' },
    { key: 'Shift+-', event: { code: 'Minus', shiftKey: true }, expectedAction: 'chart.zoomPriceOut' },
    { key: 'ArrowLeft', event: { code: 'ArrowLeft' }, expectedAction: 'chart.panLeft' },
    { key: 'ArrowRight', event: { code: 'ArrowRight' }, expectedAction: 'chart.panRight' },
    { key: 'ArrowUp', event: { code: 'ArrowUp' }, expectedAction: 'chart.panUp' },
    { key: 'ArrowDown', event: { code: 'ArrowDown' }, expectedAction: 'chart.panDown' },
  ];

  const dispatched = [];
  const actions = new Proxy(
    {},
    {
      get(_target, prop) {
        return () => {
          dispatched.push(String(prop));
        };
      },
    },
  );

  const manager = createShortcutManager({ actions });
  const mismatches = [];

  for (const item of chartInteractionCases) {
    dispatched.length = 0;
    manager.handleKeyDown({
      key: '',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      defaultPrevented: false,
      preventDefault() {},
      ...item.event,
    });
    const actual = dispatched[0] ?? 'NONE';
    if (actual !== item.expectedAction) {
      mismatches.push(`${item.key}: expected "${item.expectedAction}", dispatched "${actual}"`);
    }
  }

  assert.deepEqual(
    mismatches,
    [],
    `Dispatched action mismatches against 인터페이스_chart-interactions.md:\n${mismatches.join('\n')}`,
  );
});
