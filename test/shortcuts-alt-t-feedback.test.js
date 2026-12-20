import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createShortcutManager } from '../src/shortcuts.js';
import { createShortcutActions } from '../src/shortcuts-actions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeKeyEvent(key, opts = {}) {
  let prevented = false;
  return {
    key,
    code: opts.code || '',
    ctrlKey: Boolean(opts.ctrlKey),
    altKey: Boolean(opts.altKey),
    shiftKey: Boolean(opts.shiftKey),
    metaKey: Boolean(opts.metaKey),
    isComposing: Boolean(opts.isComposing),
    target: opts.target || null,
    get defaultPrevented() { return prevented; },
    preventDefault() { prevented = true; },
  };
}

test('Alt+T invokes onToolSelected exactly once with toolId and Korean label on success', () => {
  const setToolCalls = [];
  const selectedCalls = [];
  const widget = {
    draw: {
      setTool(toolId) {
        setToolCalls.push(toolId);
      },
    },
  };

  const actions = createShortcutActions({
    getActiveWidget: () => widget,
    onToolSelected: (info) => selectedCalls.push(info),
  });

  const manager = createShortcutManager({
    actions,
    isTextInput: () => false,
    isModalOpen: () => false,
  });

  const ev = makeKeyEvent('t', { code: 'KeyT', altKey: true });
  const handled = manager.handleKeyDown(ev);

  assert.equal(handled, true);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(setToolCalls, ['trend-line']);
  assert.equal(selectedCalls.length, 1);
  assert.deepEqual(selectedCalls[0], {
    action: 'tool.trendLine',
    toolId: 'trend-line',
    label: '추세선',
  });
});

test('onToolSelected is NOT called when widget is missing, draw.setTool is absent, or setTool returns false', () => {
  const selectedCalls = [];

  // Case 1: no active widget
  const noWidgetActions = createShortcutActions({
    getActiveWidget: () => null,
    onToolSelected: (info) => selectedCalls.push(info),
  });
  assert.equal(noWidgetActions['tool.trendLine'](), false);
  assert.equal(selectedCalls.length, 0);

  // Case 2: draw.setTool missing
  const noDrawSetToolActions = createShortcutActions({
    getActiveWidget: () => ({ draw: {} }),
    onToolSelected: (info) => selectedCalls.push(info),
  });
  assert.equal(noDrawSetToolActions['tool.trendLine'](), false);
  assert.equal(selectedCalls.length, 0);

  // Case 3: draw.setTool explicitly returns false
  const failedSetToolActions = createShortcutActions({
    getActiveWidget: () => ({ draw: { setTool: () => false } }),
    onToolSelected: (info) => selectedCalls.push(info),
  });
  assert.equal(failedSetToolActions['tool.trendLine'](), false);
  assert.equal(selectedCalls.length, 0);
});

test('src/main.js wires onToolSelected to toaster.toast', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'main.js'), 'utf8');
  assert.match(mainSrc, /onToolSelected:\s*\(\{\s*toolId,\s*label\s*\}\s*=\s*\{\}\)\s*=>/);
  assert.match(mainSrc, /toaster\.toast\(`'\$\{label \|\| toolId\}' 도구를 선택했습니다\.`,\s*'info'\)/);
});
