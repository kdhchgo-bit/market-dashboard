import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const mainSrc = readFileSync(path.join(repoRoot, 'src', 'main.js'), 'utf8');
const settingsSrc = readFileSync(path.join(repoRoot, 'src', 'settings-panel.js'), 'utf8');

function sliceFrom(src, marker, length = 1800) {
  const idx = src.indexOf(marker);
  assert.notEqual(idx, -1, `marker not found: ${marker}`);
  return src.slice(idx, idx + length);
}

test('global keydown handler gates Ctrl/Meta shortcuts and F11 behind isAnyModalOpen()', () => {
  assert.match(mainSrc, /function isAnyModalOpen\(\)\s*\{[^}]*shortcutsModal[^}]*settingsPanel[^}]*renameDialog/);
  const body = sliceFrom(mainSrc, "document.addEventListener('keydown', event => {\n  if (event.defaultPrevented) return;");
  assert.match(body, /const anyModalOpen = isAnyModalOpen\(\);/);
  assert.match(body, /if \(!anyModalOpen && mod && !event\.shiftKey && !event\.altKey\)/);
  assert.match(body, /if \(!anyModalOpen && event\.key === 'F11'/);
  assert.match(body, /!settingsPanel\.isOpen\(\)/);
  assert.match(body, /!renameDialog\.isOpen\(\)/);
});

test('editor Ctrl+Enter run shortcut is ignored while a modal is open', () => {
  const body = sliceFrom(mainSrc, "byId('editor')?.addEventListener('keydown'", 400);
  const guardIdx = body.indexOf('isAnyModalOpen()');
  const runIdx = body.indexOf('applyStudy()');
  assert.ok(guardIdx !== -1 && runIdx !== -1 && guardIdx < runIdx, 'modal guard must precede applyStudy()');
});

test('modal Escape listeners are registered in the capture phase (priority over bubble listeners)', () => {
  assert.match(settingsSrc, /doc\.addEventListener\?\.\('keydown', handleDocKeyDown, true\)/);
  assert.match(settingsSrc, /doc\.removeEventListener\?\.\('keydown', handleDocKeyDown, true\)/);
  assert.match(mainSrc, /document\.addEventListener\('keydown', docKeyHandler, true\)/);
  assert.match(mainSrc, /document\.removeEventListener\('keydown', docKeyHandler, true\)/);
  assert.doesNotMatch(settingsSrc, /addEventListener\?\.\('keydown', handleDocKeyDown\)/);
  assert.doesNotMatch(settingsSrc, /addEventListener\?\.\('keydown', handleDocKeyDown, false\)/);
});
