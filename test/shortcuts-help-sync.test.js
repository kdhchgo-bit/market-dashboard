import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUT_CATEGORIES,
  SHORTCUTS_HELP,
  groupShortcutsByCategory,
} from '../src/shortcuts-help.js';

/**
 * Helper: match a canonical shortcut token against SHORTCUTS_HELP `keys` strings
 * (supporting combined labels like "Ctrl+Shift+Z / Ctrl+Y").
 */
function hasKeyTokenInHelp(token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|\\s|/)${escaped}($|\\s|/)`, 'i');
  return SHORTCUTS_HELP.some(entry => pattern.test(entry.keys));
}

test('SHORTCUTS_HELP entries have exact schema { category, keys, description } without typos or whitespace issues', () => {
  assert.ok(Array.isArray(SHORTCUTS_HELP));
  assert.ok(Object.isFrozen(SHORTCUTS_HELP));
  assert.ok(SHORTCUTS_HELP.length > 0);

  const validCategories = new Set(SHORTCUT_CATEGORIES);
  const seenPairs = new Set();

  for (const [idx, entry] of SHORTCUTS_HELP.entries()) {
    assert.ok(entry && typeof entry === 'object', `Entry #${idx} must be an object`);
    assert.ok(Object.isFrozen(entry), `Entry #${idx} must be frozen`);
    assert.deepEqual(
      Object.keys(entry).sort(),
      ['category', 'description', 'keys'],
      `Entry #${idx} has unexpected keys`,
    );

    assert.ok(validCategories.has(entry.category), `Entry #${idx} has unknown category: ${entry.category}`);

    assert.equal(typeof entry.keys, 'string');
    assert.equal(entry.keys, entry.keys.trim(), `Entry #${idx} keys has leading/trailing whitespace: "${entry.keys}"`);
    assert.ok(entry.keys.length > 0, `Entry #${idx} keys must be non-empty`);

    assert.equal(typeof entry.description, 'string');
    assert.equal(
      entry.description,
      entry.description.trim(),
      `Entry #${idx} description has leading/trailing whitespace: "${entry.description}"`,
    );
    assert.ok(entry.description.length > 0, `Entry #${idx} description must be non-empty`);

    const pairKey = `${entry.category}::${entry.keys}`;
    assert.ok(!seenPairs.has(pairKey), `Duplicate (category, keys) entry: ${pairKey}`);
    seenPairs.add(pairKey);
  }
});

test('groupShortcutsByCategory includes every SHORTCUTS_HELP entry without loss', () => {
  const groups = groupShortcutsByCategory();
  const totalGrouped = groups.reduce((sum, g) => sum + g.items.length, 0);
  assert.equal(totalGrouped, SHORTCUTS_HELP.length);
  assert.deepEqual(
    groups.map(g => g.category),
    [...SHORTCUT_CATEGORIES],
  );
});

test('SHORTCUTS_HELP includes all reserved MarketDesk global shortcuts from 인터페이스_shortcuts.md', () => {
  const requiredGlobalKeys = [
    'Ctrl+K',
    'Ctrl+B',
    'Ctrl+J',
    'Ctrl+S',
    'Ctrl+Enter',
    'F11',
    '?',
    'Esc',
  ];

  const missing = requiredGlobalKeys.filter(k => !hasKeyTokenInHelp(k));
  assert.deepEqual(missing, [], `Missing reserved global shortcuts in SHORTCUTS_HELP: ${missing.join(', ')}`);

  // Ctrl+1 / 2 / 4 is documented as combined entry
  const hasLayoutPreset = SHORTCUTS_HELP.some(e => /Ctrl\+1/.test(e.keys) && /2/.test(e.keys) && /4/.test(e.keys));
  assert.ok(hasLayoutPreset, 'Missing Ctrl+1 / 2 / 4 layout preset entry in SHORTCUTS_HELP');
});

test('SHORTCUTS_HELP stays in sync with 인터페이스_shortcuts.md Section 3 keyed bindings', () => {
  const specRequiredBindings = [
    // 3.1 chart.*
    { key: 'Shift++', action: 'chart.zoomPriceIn' },
    { key: 'Shift+-', action: 'chart.zoomPriceOut' },
    { key: 'End', action: 'chart.scrollToLatest' },
    { key: 'Space', action: 'chart.scrollToLatest' },
    { key: 'Ctrl+Z', action: 'chart.undo' },
    { key: 'Ctrl+Y', action: 'chart.redo' },
    { key: 'Ctrl+Shift+Z', action: 'chart.redo' },
    { key: 'Alt+Shift+S', action: 'chart.screenshot' },

    // 3.2 scale.*
    { key: 'Alt+A', action: 'scale.toggleAuto' },
    { key: 'Alt+L', action: 'scale.toggleLog' },
    { key: 'Alt+P', action: 'scale.togglePercent' },
    { key: 'Alt+I', action: 'scale.invert' },
    { key: 'Alt+R', action: 'scale.reset' },

    // 3.3 tool.*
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

    // 3.5 overlay.*
    { key: 'Alt+Shift+F', action: 'overlay.toggleFootprint' },
    { key: 'Alt+Shift+T', action: 'overlay.toggleTpo' },
    { key: 'Alt+Shift+H', action: 'overlay.toggleHeatmap' },
  ];

  const missing = specRequiredBindings.filter(b => !hasKeyTokenInHelp(b.key));
  assert.deepEqual(
    missing,
    [],
    `SHORTCUTS_HELP is missing bindings from 인터페이스_shortcuts.md: ${missing.map(m => `${m.key} (${m.action})`).join(', ')}`,
  );
});

test('SHORTCUTS_HELP Alt+F description matches tool.fibRetracement (피보나치 되돌림) in 인터페이스_shortcuts.md', () => {
  const altFEntries = SHORTCUTS_HELP.filter(e => hasKeyTokenInHelp('Alt+F') && e.keys === 'Alt+F');
  assert.ok(altFEntries.length > 0, 'Alt+F entry should exist');
  const hasFibDescription = altFEntries.some(
    e => e.category === '그리기 도구' && /피보나치/.test(e.description),
  );
  assert.ok(
    hasFibDescription,
    `Expected Alt+F to be documented as '그리기 도구' / '피보나치 되돌림', got: ${JSON.stringify(altFEntries)}`,
  );
});
