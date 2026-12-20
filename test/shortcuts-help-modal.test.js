import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUT_CATEGORIES,
  SHORTCUTS_HELP,
  groupShortcutsByCategory,
} from '../src/shortcuts-help.js';

/**
 * Lightweight DOM mock sufficient for verifying modal DOM tree construction in Node.
 */
function createMockDocument() {
  class MockElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.textContent = '';
      this.children = [];
      this.attributes = new Map();
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }

    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }

    append(...nodes) {
      for (const node of nodes) {
        if (node) this.children.push(node);
      }
    }

    appendChild(node) {
      if (node) this.children.push(node);
      return node;
    }

    findAllByClass(cls) {
      const results = [];
      const walk = node => {
        const classes = node.className ? node.className.split(/\s+/) : [];
        if (classes.includes(cls)) results.push(node);
        for (const child of node.children) walk(child);
      };
      walk(this);
      return results;
    }

    findAllByTag(tag) {
      const target = String(tag).toUpperCase();
      const results = [];
      const walk = node => {
        if (node.tagName === target) results.push(node);
        for (const child of node.children) walk(child);
      };
      walk(this);
      return results;
    }
  }

  return {
    createElement(tagName) {
      return new MockElement(tagName);
    },
  };
}

/**
 * Build the categorized shortcuts modal body DOM using `groupShortcutsByCategory()`,
 * matching the structure specified in 통합요청/탭3_status-ui.js.md.
 */
function renderCategorizedShortcutsBody(doc, items = SHORTCUTS_HELP) {
  const groupsWrap = doc.createElement('div');
  groupsWrap.className = 'shortcuts-groups';

  for (const group of groupShortcutsByCategory(items)) {
    const section = doc.createElement('section');
    section.className = 'shortcuts-group';

    const heading = doc.createElement('h3');
    heading.className = 'shortcuts-group-title';
    heading.textContent = group.category;

    const list = doc.createElement('ul');
    list.className = 'shortcuts-list';

    for (const item of group.items) {
      const li = doc.createElement('li');
      const kbd = doc.createElement('kbd');
      kbd.textContent = item.keys;
      const desc = doc.createElement('span');
      desc.textContent = item.description;
      li.append(kbd, desc);
      list.appendChild(li);
    }

    section.append(heading, list);
    groupsWrap.appendChild(section);
  }

  return groupsWrap;
}

test('modal DOM renders all SHORTCUT_CATEGORIES sections in exact order', () => {
  const doc = createMockDocument();
  const body = renderCategorizedShortcutsBody(doc);

  assert.equal(body.tagName, 'DIV');
  assert.equal(body.className, 'shortcuts-groups');

  const sections = body.findAllByClass('shortcuts-group');
  assert.equal(sections.length, SHORTCUT_CATEGORIES.length);

  const renderedTitles = sections.map(sec => {
    assert.equal(sec.tagName, 'SECTION');
    const titles = sec.findAllByClass('shortcuts-group-title');
    assert.equal(titles.length, 1);
    assert.equal(titles[0].tagName, 'H3');
    return titles[0].textContent;
  });

  assert.deepEqual(renderedTitles, [...SHORTCUT_CATEGORIES]);
});

test('modal DOM renders every SHORTCUTS_HELP item into kbd + span rows without loss', () => {
  const doc = createMockDocument();
  const body = renderCategorizedShortcutsBody(doc);
  const groups = groupShortcutsByCategory();
  const sections = body.findAllByClass('shortcuts-group');

  let totalRenderedItems = 0;

  sections.forEach((section, idx) => {
    const expectedGroup = groups[idx];
    const lists = section.findAllByClass('shortcuts-list');
    assert.equal(lists.length, 1);
    assert.equal(lists[0].tagName, 'UL');

    const rows = lists[0].findAllByTag('LI');
    assert.equal(rows.length, expectedGroup.items.length);

    rows.forEach((li, rowIdx) => {
      const expectedItem = expectedGroup.items[rowIdx];
      assert.equal(li.children.length, 2);
      const [kbd, desc] = li.children;
      assert.equal(kbd.tagName, 'KBD');
      assert.equal(kbd.textContent, expectedItem.keys);
      assert.equal(desc.tagName, 'SPAN');
      assert.equal(desc.textContent, expectedItem.description);
    });

    totalRenderedItems += rows.length;
  });

  assert.equal(totalRenderedItems, SHORTCUTS_HELP.length);
});

test('modal DOM omits empty categories and filters invalid entries for custom items', () => {
  const doc = createMockDocument();
  const customItems = [
    null,
    { category: '스케일', keys: 'Alt+L', description: '로그 스케일 토글' },
    { category: '기존 앱 단축키', keys: 'Ctrl+K', description: '종목 검색 및 전환' },
    { category: '커스텀', keys: 'F9', description: '사용자 동작' },
    { category: '스케일', keys: 123, description: 'invalid keys' },
    { category: '스케일', keys: 'Alt+A', description: null },
  ];

  const body = renderCategorizedShortcutsBody(doc, customItems);
  const sections = body.findAllByClass('shortcuts-group');

  assert.deepEqual(
    sections.map(sec => sec.findAllByClass('shortcuts-group-title')[0].textContent),
    ['기존 앱 단축키', '스케일', '커스텀'],
  );

  const scaleRows = sections[1].findAllByTag('LI');
  assert.equal(scaleRows.length, 1);
  assert.equal(scaleRows[0].children[0].textContent, 'Alt+L');
  assert.equal(scaleRows[0].children[1].textContent, '로그 스케일 토글');
});

test('modal DOM renders zero sections when given an empty shortcut list', () => {
  const doc = createMockDocument();
  const body = renderCategorizedShortcutsBody(doc, []);

  assert.equal(body.className, 'shortcuts-groups');
  assert.equal(body.children.length, 0);
  assert.equal(body.findAllByClass('shortcuts-group').length, 0);
});
