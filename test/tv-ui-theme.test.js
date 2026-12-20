import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TV_ICONS, DESK_BAR_ICON_MAP, createTvIcon, injectDeskBarIcons } from '../src/tv-ui-icons.js';
import {
  OAC_KO_LABELS,
  compactIndicatorParams,
  localizeOpenAlgoContainer,
  compactIndicatorLegends,
  enhanceSymbolPicker,
  initTvChrome,
} from '../src/tv-ui-chrome.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function extractRootDefs(styleCss) {
  const clean = stripComments(styleCss);
  const defs = new Set();
  for (const m of clean.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const p of m[1].matchAll(/(?:^|[;\s])(--[A-Za-z0-9_-]+)\s*:/g)) {
      defs.add(p[1]);
    }
  }
  return defs;
}

test('tv-theme.css, tpo-table.css, shortcuts-quick-interval.css only reference :root variables from style.css', () => {
  const rootDefs = extractRootDefs(read('src/style.css'));
  for (const rel of ['src/tv-theme.css', 'src/tpo-table.css', 'src/shortcuts-quick-interval.css']) {
    const clean = stripComments(read(rel));
    const missing = [];
    for (const m of clean.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
      if (!rootDefs.has(m[1])) missing.push(m[1]);
    }
    assert.deepEqual(missing, [], `${rel} references undefined CSS variables: ${missing.join(', ')}`);
  }
});

test('tv-theme.css covers all 9 TradingView UI areas and preserves z-index tokens', () => {
  const css = stripComments(read('src/tv-theme.css'));
  const requiredSelectors = [
    '.desk-bar',
    '.oac-topbar',
    '.oac-sym',
    '.oac-symbol-picker',
    '.oac-pills',
    '.oac-timeframe-menu',
    '.oac-rail',
    '.oac-fly',
    '.oac-statusline',
    '.indicator-legend',
    '.chart-scale-controls',
    '.dock-tab',
    '.desk-status-bar',
    '.oac-dialog',
    '.oac-ctx',
    '.oac-tip',
    '.shortcuts-modal',
    '.desk-toast',
  ];
  for (const sel of requiredSelectors) {
    assert.ok(css.includes(sel), `tv-theme.css must style ${sel}`);
  }
  // Must not override z-index on audited stacking layers
  assert.ok(!/\.desk-toast-stack\s*\{[^}]*z-index/s.test(css));
  assert.ok(!/\.desk-drawer\s*\{[^}]*z-index/s.test(css));
  assert.ok(!/\.shortcuts-backdrop\s*\{[^}]*z-index/s.test(css));
});

test('R09 JS modules satisfy static audit (no /api/, fetch, EventSource, or legacy copy)', () => {
  const prohibited = [
    /\/api\//i,
    /\bfetch\s*\(/,
    /\bEventSource\s*\(/,
    /서버/,
  ];
  for (const rel of [
    'src/tv-ui-icons.js',
    'src/tv-ui-chrome.js',
    'src/shortcuts-quick-interval.js',
    'src/shortcuts.js',
    'src/shortcuts-actions.js',
    'src/shortcuts-help.js',
    'src/shortcuts-symbol-trigger.js',
  ]) {
    const content = read(rel);
    for (const re of prohibited) {
      assert.equal(re.test(content), false, `${rel} matched prohibited pattern ${re}`);
    }
  }
});

test('compactIndicatorParams trims empty and style noise tokens while keeping core params', () => {
  assert.equal(
    compactIndicatorParams('20, 0.015, , SMA, 20, 2, 100, 1.5, solid, line, 100, 1.5, solid, line, 100'),
    '20, 0.015, SMA, 20',
  );
  assert.equal(compactIndicatorParams('14, 70, 30'), '14, 70, 30');
  assert.equal(compactIndicatorParams(''), '');
  assert.equal(compactIndicatorParams(null), '');
});

test('createTvIcon and injectDeskBarIcons inject Lucide SVG spans idempotently', () => {
  const buttons = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const children = [];
    return {
      tagName: tag.toUpperCase(),
      className: '',
      innerHTML: '',
      children,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      prepend(child) { children.unshift(child); },
      querySelector(sel) {
        if (sel === '.tv-icon') return children.find((c) => c.className === 'tv-icon') || null;
        return null;
      },
    };
  };

  for (const id of Object.keys(DESK_BAR_ICON_MAP)) {
    buttons.set(id, makeEl('button'));
  }

  const fakeDoc = {
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => buttons.get(id) || null,
    querySelectorAll: () => [],
  };

  const icon = createTvIcon('settings', { doc: fakeDoc });
  assert.ok(icon);
  assert.equal(icon.getAttribute('aria-hidden'), 'true');
  assert.ok(icon.innerHTML.includes('<svg '));
  assert.ok(Object.keys(TV_ICONS).length >= 10);

  const firstCount = injectDeskBarIcons(fakeDoc);
  assert.equal(firstCount, Object.keys(DESK_BAR_ICON_MAP).length);
  const secondCount = injectDeskBarIcons(fakeDoc);
  assert.equal(secondCount, 0);
});

test('localizeOpenAlgoContainer translates residual English labels and preserves dynamic counts', () => {
  const makeNode = (text, placeholder = null) => {
    const attrs = new Map();
    if (placeholder) attrs.set('placeholder', placeholder);
    return {
      textContent: text,
      children: [],
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
    };
  };

  const input = makeNode('', 'Search indicators');
  const btnDone = makeNode('Done');
  const rowRemove = makeNode('Remove all drawings (3)');
  const rowCopy = makeNode('Copy drawing');

  const container = {
    querySelectorAll(sel) {
      if (sel.includes('placeholder')) return [input];
      return [btnDone, rowRemove, rowCopy];
    },
  };

  const count = localizeOpenAlgoContainer(container);
  assert.equal(count, 4);
  assert.equal(input.getAttribute('placeholder'), OAC_KO_LABELS['Search indicators']);
  assert.equal(btnDone.textContent, '완료');
  assert.equal(rowRemove.textContent, '모든 작도 삭제 (3)');
  assert.equal(rowCopy.textContent, '도형 복사');
});

test('compactIndicatorLegends and enhanceSymbolPicker handle DOM interactions safely', () => {
  const attrs = new Map();
  const paramNode = {
    textContent: '20, 0.015, , SMA, 20, solid, line',
    getAttribute: (k) => attrs.get(k) ?? null,
    setAttribute: (k, v) => attrs.set(k, String(v)),
  };
  const root = { querySelectorAll: () => [paramNode] };
  assert.equal(compactIndicatorLegends(root), 1);
  assert.equal(paramNode.textContent, '20, 0.015, SMA, 20');
  assert.equal(paramNode.getAttribute('title'), '20, 0.015, , SMA, 20, solid, line');
  assert.equal(compactIndicatorLegends(root), 0);

  // Symbol picker keyboard nav
  const clicked = [];
  const makeRow = (name) => {
    const classes = new Set();
    return {
      hidden: false,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        has: (c) => classes.has(c),
      },
      click: () => clicked.push(name),
    };
  };
  const rows = [makeRow('BTCUSDT'), makeRow('ETHUSDT')];
  let keydownHandler = null;
  const pickerAttrs = new Map();
  const picker = {
    getAttribute: (k) => pickerAttrs.get(k) ?? null,
    setAttribute: (k, v) => pickerAttrs.set(k, String(v)),
    querySelectorAll: () => rows,
    addEventListener: (ev, fn) => { if (ev === 'keydown') keydownHandler = fn; },
  };
  assert.equal(enhanceSymbolPicker(picker), true);
  assert.equal(enhanceSymbolPicker(picker), false);

  keydownHandler({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(rows[0].classList.has('tv-kbd-active'), true);
  keydownHandler({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(rows[1].classList.has('tv-kbd-active'), true);
  keydownHandler({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(clicked, ['ETHUSDT']);
});

test('initTvChrome sets data-tv-theme and disconnects MutationObserver on destroy()', () => {
  let disconnected = false;
  let observed = false;
  const rootAttrs = new Map();
  class FakeObserver {
    observe() { observed = true; }
    disconnect() { disconnected = true; }
  }
  const fakeDoc = {
    documentElement: { setAttribute: (k, v) => rootAttrs.set(k, String(v)) },
    body: {},
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  const ctrl = initTvChrome({ doc: fakeDoc, win: { MutationObserver: FakeObserver } });
  assert.equal(rootAttrs.get('data-tv-theme'), 'dark');
  assert.equal(observed, true);
  ctrl.destroy();
  assert.equal(disconnected, true);
});
