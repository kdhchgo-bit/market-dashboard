import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { translateChartLabel } from '../src/chart-workspace.js';
import { OAC_KO_LABELS, localizeOpenAlgoContainer } from '../src/tv-ui-chrome.js';
import { attachDrawingTextEditor } from '../src/drawing-usability.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

function extractPlaceholders(str) {
  return [...String(str).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
}

function makeNode(tag, { className = '', text = '', attrs = {} } = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
  const node = {
    tagName: tag.toUpperCase(),
    className,
    textContent: text,
    children: [],
    parentNode: null,
    getAttribute(k) {
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    setAttribute(k, v) {
      attrMap.set(k, String(v));
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    querySelectorAll(selector) {
      const sels = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const matchesSingle = (el, sel) => {
        if (sel.startsWith('[')) {
          const m = /^\[([^\]]+)\]$/.exec(sel);
          return m ? el.getAttribute(m[1]) !== null : false;
        }
        const parts = sel.split(/\s+/);
        const last = parts[parts.length - 1];
        if (last.startsWith('.')) {
          return String(el.className).split(/\s+/).includes(last.slice(1));
        }
        if (last.includes('[')) {
          const [t, attr] = last.split('[');
          const attrName = attr.replace(/\]$/, '');
          return el.tagName === t.toUpperCase() && el.getAttribute(attrName) !== null;
        }
        return el.tagName === last.toUpperCase();
      };
      const walk = (cur) => {
        for (const ch of cur.children) {
          if (sels.some((s) => matchesSingle(ch, s))) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
  };
  return node;
}

test('R11-b9-1: tv-theme.css overrides openalgo-charts width, height, focus ring, and light parity for goto, data-window, props, levels, and textedit', () => {
  const css = read('src/tv-theme.css');
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must remain LF');

  // Higher-specificity selectors beating `.oac-widget .oac-*`
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel\.oac-goto\s*\{[\s\S]*min-width:\s*min\(360px/);
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel\.oac-goto\s+:is\(button,\s*input\):focus-visible[\s\S]*outline:\s*2px solid var\(--accent\)/);

  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel-dock\s*:is\(button,\s*\[tabindex\]\):focus-visible[\s\S]*outline:\s*2px solid var\(--accent\)/);
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-data-window\s*\{[\s\S]*font-variant-numeric:\s*tabular-nums/);

  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel\.oac-props\s*\{[\s\S]*min-width:\s*min\(360px[\s\S]*max-width:\s*min\(560px/);
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel\.oac-levels\s*\{[\s\S]*min-width:\s*min\(360px/);
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-panel\.oac-props\s+:is\([^)]+\):focus-visible/);

  assert.match(css, /:root\s+\.oac-widget\s+\.oac-textedit\s*\{[\s\S]*min-width:\s*80px[\s\S]*min-height:\s*28px[\s\S]*background:\s*var\(--panel\)/);
  assert.match(css, /:root\s+\.oac-widget\s+\.oac-textedit:focus,\s*\n:root\s+\.oac-widget\s+\.oac-textedit:focus-visible\s*\{[\s\S]*outline:\s*2px solid var\(--accent\)/);

  // Light theme explicit parity
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.oac-widget\s+\.oac-panel\.oac-goto/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.oac-widget\s+\.oac-panel\.oac-props/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.oac-widget\s+\.oac-panel\.oac-levels/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.oac-widget\s+\.oac-data-window/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.oac-widget\s+\.oac-textedit/);
});

test('R11-b9-2: translateChartLabel covers residual Go-to-Date, Data Window dock, Drawing Properties, and Level Editor English labels', () => {
  const literalCases = [
    'Dates are in {zone}.',
    'Times are in {zone}. A blank time is the start of the day, or its end for To.',
    'Enter a valid date',
    'The end must not be before the start',
    'Showing {from} to {to}',
    'Showing {date}',
    'Drawing actions',
    'Properties of the selection...',
    'Select a drawing first',
    '{count} drawings',
    'These drawings share no settings.',
    'protected',
    'Edit text',
    'Edit levels...',
    'Show labels',
    'Add level',
    'No levels. Add one, or reset to the defaults.',
    'Select a drawing with levels first',
    'Level {level} enabled',
    'Level {level} ratio',
    'Level {level} color',
    'Level {level} label',
    'Remove level {level}',
  ];

  for (const key of literalCases) {
    const tr = translateChartLabel(key, key);
    assert.notEqual(tr, key, `untranslated literal: ${key}`);
    assert.deepEqual(extractPlaceholders(tr), extractPlaceholders(key), `placeholder mismatch: ${key}`);
  }

  const schemaCases = [
    ['schema.ui.dock.panels', 'Information panels'],
    ['schema.ui.dock.close', 'Close'],
    ['schema.ui.dock.data', 'Data'],
    ['schema.ui.dock.objects', 'Objects'],
  ];
  for (const [key, fallback] of schemaCases) {
    const tr = translateChartLabel(key, fallback);
    assert.notEqual(tr, fallback, `untranslated schema key: ${key}`);
  }
});

test('R11-b9-3: localizeOpenAlgoContainer localizes Go-to-Date, Panel Dock, Drawing Properties, and Level Editor DOM nodes', () => {
  const root = makeNode('div', { className: 'oac-widget' });

  const gotoPanel = makeNode('div', { className: 'oac-panel oac-goto' });
  const dateHint = makeNode('p', { text: 'Dates are in Asia/Seoul.' });
  const errMsg = makeNode('p', { text: 'Enter a valid date' });
  gotoPanel.appendChild(dateHint);
  gotoPanel.appendChild(errMsg);

  const dock = makeNode('aside', { className: 'oac-panel-dock', attrs: { 'aria-label': 'Chart information' } });
  const dataBtn = makeNode('button', { text: 'Data' });
  const objBtn = makeNode('button', { text: 'Objects' });
  dock.appendChild(dataBtn);
  dock.appendChild(objBtn);

  const propsPanel = makeNode('div', { className: 'oac-panel oac-props' });
  const countTitle = makeNode('h3', { text: '3 drawings' });
  const pointLabel = makeNode('label', { text: 'Point 2' });
  const editTextBtn = makeNode('button', { text: 'Edit text' });
  const editLevelsBtn = makeNode('button', { text: 'Edit levels...' });
  propsPanel.appendChild(countTitle);
  propsPanel.appendChild(pointLabel);
  propsPanel.appendChild(editTextBtn);
  propsPanel.appendChild(editLevelsBtn);

  const levelsPanel = makeNode('div', { className: 'oac-panel oac-levels' });
  const showLabels = makeNode('span', { text: 'Show labels' });
  const addLevel = makeNode('button', { text: 'Add level' });
  levelsPanel.appendChild(showLabels);
  levelsPanel.appendChild(addLevel);

  root.appendChild(gotoPanel);
  root.appendChild(dock);
  root.appendChild(propsPanel);
  root.appendChild(levelsPanel);

  const changed = localizeOpenAlgoContainer(root);
  assert.ok(changed >= 10, `expected >= 10 translated nodes, got ${changed}`);
  assert.equal(dateHint.textContent, '날짜 기준: Asia/Seoul.');
  assert.equal(errMsg.textContent, OAC_KO_LABELS['Enter a valid date']);
  assert.equal(dock.getAttribute('aria-label'), '차트 정보');
  assert.equal(dataBtn.textContent, '데이터');
  assert.equal(objBtn.textContent, '개체');
  assert.equal(countTitle.textContent, '작도 3개');
  assert.equal(pointLabel.textContent, '지점 2');
  assert.equal(editTextBtn.textContent, '텍스트 편집');
  assert.equal(editLevelsBtn.textContent, '레벨 편집...');
  assert.equal(showLabels.textContent, '라벨 표시');
  assert.equal(addLevel.textContent, '레벨 추가');
});

test('R11-b9-4: attachDrawingTextEditor clamps .oac-textedit inside chart bounds and enforces >= 80x28 min size', () => {
  const children = [];
  const createEl = () => {
    const attrs = new Map();
    const el = {
      className: '',
      dataset: {},
      style: {},
      tabIndex: 0,
      textContent: '',
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      addEventListener() {},
      focus() {},
      remove() {
        const i = children.indexOf(el);
        if (i >= 0) children.splice(i, 1);
      },
    };
    return el;
  };

  const root = {
    ownerDocument: { createElement: createEl },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }),
    querySelector: () => null,
    appendChild(el) { children.push(el); return el; },
  };

  const drawing = {
    id: 'edge-txt',
    tool: 'text',
    paneIndex: 0,
    points: [{ time: 100, price: 100 }],
    text: { value: '가장자리 메모', fontSize: 12 },
    style: { color: '#ffffff' },
  };

  const widget = {
    root,
    chart: {
      _container: root,
      on: () => () => {},
      timeToCoordinate: () => 590,
      priceToCoordinate: () => 395,
    },
    draw: {
      get: (id) => (id === 'edge-txt' ? drawing : null),
      screenPoints: () => [{ x: 590, y: 395 }],
      update() {},
    },
  };

  const ctrl = attachDrawingTextEditor(widget);
  const session = ctrl.openEditor('edge-txt');
  assert.ok(session && session.el);
  assert.equal(session.el.style.minWidth, '80px');
  assert.ok(parseInt(session.el.style.minHeight, 10) >= 28);
  assert.ok(parseInt(session.el.style.left, 10) <= 600 - 80 - 8, `left should be clamped inside 600px, got ${session.el.style.left}`);
  assert.ok(parseInt(session.el.style.top, 10) <= 400 - 28 - 8, `top should be clamped inside 400px, got ${session.el.style.top}`);
  ctrl.destroy();
});
