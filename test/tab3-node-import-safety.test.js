import test from 'node:test';
import assert from 'node:assert/strict';

const TAB3_MODULES = [
  '../src/tpo.js',
  '../src/tpo-calc.js',
  '../src/tpo-renderer.js',
  '../src/tpo-table.js',
  '../src/tpo-settings.js',
  '../src/shortcuts.js',
  '../src/shortcuts-actions.js',
  '../src/shortcuts-quick-interval.js',
  '../src/shortcuts-symbol-trigger.js',
  '../src/shortcuts-help.js',
];

test('Node environment has no DOM globals (window/document undefined)', () => {
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(typeof globalThis.document, 'undefined');
});

for (const specifier of TAB3_MODULES) {
  test(`dynamic import(${specifier}) succeeds in Node without DOM globals`, async () => {
    const mod = await import(specifier);
    assert.ok(mod && typeof mod === 'object');
    assert.ok(Object.keys(mod).length > 0, `${specifier} should export at least one binding`);
  });
}
