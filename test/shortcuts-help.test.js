import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUT_CATEGORIES,
  SHORTCUTS_HELP,
  groupShortcutsByCategory,
} from '../src/shortcuts-help.js';

const EXPECTED_CATEGORIES = [
  '기존 앱 단축키',
  '차트 이동·확대',
  '스케일',
  '그리기 도구',
  '주기·종목',
  '편집/기타',
];

test('SHORTCUT_CATEGORIES includes all 6 required categories in order', () => {
  assert.deepEqual([...SHORTCUT_CATEGORIES], EXPECTED_CATEGORIES);
  assert.ok(Object.isFrozen(SHORTCUT_CATEGORIES));
});

test('SHORTCUTS_HELP entries have valid { category, keys, description } and cover every category', () => {
  assert.ok(Object.isFrozen(SHORTCUTS_HELP));
  assert.ok(SHORTCUTS_HELP.length >= 25);

  const seenCategories = new Set();
  for (const entry of SHORTCUTS_HELP) {
    assert.ok(Object.isFrozen(entry));
    assert.ok(EXPECTED_CATEGORIES.includes(entry.category), `Unexpected category: ${entry.category}`);
    assert.equal(typeof entry.keys, 'string');
    assert.ok(entry.keys.trim().length > 0);
    assert.equal(typeof entry.description, 'string');
    assert.ok(entry.description.trim().length > 0);
    seenCategories.add(entry.category);
  }

  for (const cat of EXPECTED_CATEGORIES) {
    assert.ok(seenCategories.has(cat), `Missing entries for category: ${cat}`);
  }
});

test('groupShortcutsByCategory preserves category order and filters invalid entries', () => {
  const groups = groupShortcutsByCategory();
  assert.deepEqual(groups.map(g => g.category), EXPECTED_CATEGORIES);

  const custom = groupShortcutsByCategory([
    null,
    { category: '스케일', keys: 'Alt+F', description: '전체 봉' },
    { category: '기존 앱 단축키', keys: 'Ctrl+K', description: '검색' },
    { category: '사용자 정의', keys: 'X', description: '커스텀' },
    { category: '스케일', keys: 123, description: 'invalid' },
  ]);

  assert.deepEqual(
    custom.map(g => [g.category, g.items.length]),
    [
      ['기존 앱 단축키', 1],
      ['스케일', 1],
      ['사용자 정의', 1],
    ],
  );
});
