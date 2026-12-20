import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { translateChartLabel, CHART_LABELS } from '../src/chart-workspace.js';
import { OAC_KO_LABELS, localizeOpenAlgoContainer } from '../src/tv-ui-chrome.js';
import { FOOTPRINT_SETTINGS_LABELS, createFootprintSettingsController } from '../src/footprint-settings.js';
import { resolveElectronEngineOptions } from '../electron/engine.mjs';

function extractPlaceholders(str) {
  return [...new Set([...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const style = {};
  const classListSet = new Set();
  const el = {
    tagName: String(tag).toUpperCase(),
    get className() {
      return [...classListSet].join(' ');
    },
    set className(val) {
      classListSet.clear();
      for (const token of String(val || '').split(/\s+/).filter(Boolean)) {
        classListSet.add(token);
      }
    },
    classList: {
      add(...tokens) { for (const t of tokens) classListSet.add(t); },
      remove(...tokens) { for (const t of tokens) classListSet.delete(t); },
      contains(t) { return classListSet.has(t); },
      toggle(t, force) {
        if (force === undefined) {
          if (classListSet.has(t)) { classListSet.delete(t); return false; }
          classListSet.add(t); return true;
        }
        if (force) classListSet.add(t); else classListSet.delete(t);
        return Boolean(force);
      },
    },
    style,
    dataset: {},
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    children,
    setAttribute(name, val) {
      if (name === 'class') this.className = val;
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      if (name === 'class') return this.className;
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = el;
      return child;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          el.textContent += n;
        } else if (n) {
          el.appendChild(n);
        }
      }
    },
    remove() {
      if (el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    focus() {},
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
      const matchesPart = (node, part, ancestors) => {
        if (part === '[title]') return node.getAttribute('title') !== null;
        if (part === '[aria-label]') return node.getAttribute('aria-label') !== null;
        if (part === 'input[placeholder]') return node.tagName === 'INPUT' && node.getAttribute('placeholder') !== null;
        if (part === 'textarea[placeholder]') return node.tagName === 'TEXTAREA' && node.getAttribute('placeholder') !== null;
        const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
        if (attrMatch) {
          const val = node.getAttribute(attrMatch[1]);
          return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
        }
        const tokens = part.split(/\s+/);
        const matchSingle = (n, tok) => {
          if (tok.startsWith('.')) return n.classList.contains(tok.slice(1));
          return n.tagName === tok.toUpperCase();
        };
        if (tokens.length === 1) return matchSingle(node, tokens[0]);
        if (tokens.length === 2) {
          return matchSingle(node, tokens[1]) && ancestors.some((a) => matchSingle(a, tokens[0]));
        }
        return false;
      };
      const result = [];
      const walk = (node, ancestors) => {
        for (const child of node.children ?? []) {
          if (parts.some((p) => matchesPart(child, p, ancestors))) {
            result.push(child);
          }
          walk(child, [...ancestors, child]);
        }
      };
      walk(el, [el]);
      return result;
    },
  };
  return el;
}

function makeFakeDoc() {
  const body = makeFakeElement('body');
  const head = makeFakeElement('head');
  const doc = {
    body,
    head,
    getElementById() { return null; },
    addEventListener() {},
    removeEventListener() {},
    createElement(tag) {
      const el = makeFakeElement(tag);
      el.ownerDocument = doc;
      return el;
    },
  };
  body.ownerDocument = doc;
  head.ownerDocument = doc;
  return doc;
}

test('U5-1: translateChartLabel covers Objects panel, Data Window, and residual schema.ui.* keys with placeholder parity', () => {
  const literalCases = [
    'Search name, type or pane',
    'Search objects',
    'Chart objects',
    'Group name',
    'Group selected',
    'Earlier',
    'Later',
    'Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.',
    'Move {name} earlier',
    'Move {name} later',
    'Add {name} to selection',
    'Remove {name} from selection',
    'Select {name}',
    'Move {name} to pane',
    'New pane',
    'Data window',
    'Price',
    'Open interest',
    'Unavailable',
    'No objects',
    'No matching objects',
    'No drawings',
  ];

  for (const key of literalCases) {
    const translated = translateChartLabel(key, key);
    assert.equal(typeof translated, 'string', `missing translation for literal: ${key}`);
    assert.notEqual(translated, key, `untranslated literal: ${key}`);
    assert.deepEqual(extractPlaceholders(translated), extractPlaceholders(key), `placeholder mismatch: ${key}`);
  }

  const schemaCases = [
    ['schema.ui.objects.orderHint', 'Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.'],
    ['schema.ui.objects.groupName', 'Group name'],
    ['schema.ui.objects.group', 'Group selected'],
    ['schema.ui.objects.earlier', 'Earlier'],
    ['schema.ui.objects.later', 'Later'],
    ['schema.ui.objects.earlierLabel', 'Move {name} earlier'],
    ['schema.ui.objects.laterLabel', 'Move {name} later'],
    ['schema.ui.objects.selectMore', 'Select'],
    ['schema.ui.objects.deselect', 'Deselect'],
    ['schema.ui.objects.selectMoreLabel', 'Add {name} to selection'],
    ['schema.ui.objects.deselectLabel', 'Remove {name} from selection'],
    ['schema.ui.objects.movePane', 'Move {name} to pane'],
    ['schema.ui.objects.newPane', 'New pane'],
    ['schema.ui.data.title', 'Data window'],
    ['schema.ui.data.price', 'Price'],
    ['schema.ui.data.open', 'Open'],
    ['schema.ui.data.high', 'High'],
    ['schema.ui.data.low', 'Low'],
    ['schema.ui.data.close', 'Close'],
    ['schema.ui.data.volume', 'Volume'],
    ['schema.ui.data.oi', 'Open interest'],
    ['schema.ui.data.unavailable', 'Unavailable'],
    ['schema.ui.rangeResult.placed', '{range}: {from} to {to}'],
    ['schema.ui.rangeResult.empty', 'No bars for {range}'],
    ['schema.ui.bottombar.badZone', 'Unknown timezone: {zone}'],
    ['schema.ui.mobile.drawings.pin', 'Pin {name} to rail'],
  ];

  for (const [schemaKey, fallback] of schemaCases) {
    const translated = translateChartLabel(schemaKey, fallback);
    assert.equal(typeof translated, 'string', `missing schema translation: ${schemaKey}`);
    assert.notEqual(translated, fallback, `untranslated schema key: ${schemaKey}`);
    assert.deepEqual(extractPlaceholders(translated), extractPlaceholders(fallback), `placeholder mismatch: ${schemaKey}`);
  }

  // Keep button Close -> 닫기 while Data window schema.ui.data.close -> 종가
  assert.equal(CHART_LABELS.Close, '닫기');
  assert.equal(translateChartLabel('schema.ui.data.close', 'Close'), '종가');
});

test('U5-2: localizeOpenAlgoContainer localizes Objects panel & Data Window DOM elements while preserving Close button context', () => {
  const doc = makeFakeDoc();
  const root = doc.createElement('div');

  const objectsPanel = doc.createElement('div');
  objectsPanel.className = 'oac-objects';

  const searchInput = doc.createElement('input');
  searchInput.className = 'oac-objects__find';
  searchInput.setAttribute('placeholder', 'Search name, type or pane');
  searchInput.setAttribute('aria-label', 'Search objects');
  objectsPanel.appendChild(searchInput);

  const hint = doc.createElement('p');
  hint.className = 'oac-objects__hint';
  hint.textContent = 'Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.';
  objectsPanel.appendChild(hint);

  const groupInput = doc.createElement('input');
  groupInput.className = 'oac-objects__group-name';
  groupInput.setAttribute('placeholder', 'Group name');
  objectsPanel.appendChild(groupInput);

  const groupBtn = doc.createElement('button');
  groupBtn.textContent = 'Group selected';
  objectsPanel.appendChild(groupBtn);

  const earlierBtn = doc.createElement('button');
  earlierBtn.textContent = 'Earlier';
  objectsPanel.appendChild(earlierBtn);

  const laterBtn = doc.createElement('button');
  laterBtn.textContent = 'Later';
  objectsPanel.appendChild(laterBtn);

  const dwPanel = doc.createElement('div');
  dwPanel.className = 'oac-data-window';
  dwPanel.setAttribute('aria-label', 'Data window');

  const dwTitle = doc.createElement('div');
  dwTitle.className = 'oac-data-window__title';
  dwTitle.textContent = 'Price';
  dwPanel.appendChild(dwTitle);

  const dwOpen = doc.createElement('span');
  dwOpen.className = 'oac-data-window__label';
  dwOpen.textContent = 'Open';
  dwPanel.appendChild(dwOpen);

  const dwClose = doc.createElement('span');
  dwClose.className = 'oac-data-window__label';
  dwClose.textContent = 'Close';
  dwPanel.appendChild(dwClose);

  const dwUnavailable = doc.createElement('span');
  dwUnavailable.className = 'oac-data-window__value';
  dwUnavailable.textContent = 'Unavailable';
  dwPanel.appendChild(dwUnavailable);

  const dialog = doc.createElement('div');
  dialog.className = 'oac-dialog';
  const closeBtn = doc.createElement('button');
  closeBtn.textContent = 'Close';
  dialog.appendChild(closeBtn);

  root.append(objectsPanel, dwPanel, dialog);

  const count = localizeOpenAlgoContainer(root);
  assert.ok(count >= 10, `expected >= 10 translated nodes, got ${count}`);
  assert.equal(searchInput.getAttribute('placeholder'), OAC_KO_LABELS['Search name, type or pane']);
  assert.equal(searchInput.getAttribute('aria-label'), OAC_KO_LABELS['Search objects']);
  assert.equal(hint.textContent, OAC_KO_LABELS['Each pane lists back to front. Drag a row, or press Alt with an arrow key, to move it.']);
  assert.equal(groupInput.getAttribute('placeholder'), '그룹 이름');
  assert.equal(groupBtn.textContent, '선택 항목 그룹화');
  assert.equal(earlierBtn.textContent, '뒤로');
  assert.equal(laterBtn.textContent, '앞으로');
  assert.equal(dwPanel.getAttribute('aria-label'), '데이터 창');
  assert.equal(dwTitle.textContent, '가격');
  assert.equal(dwOpen.textContent, '시가');
  assert.equal(dwClose.textContent, '종가');
  assert.equal(dwUnavailable.textContent, '데이터 없음');
  assert.equal(closeBtn.textContent, '닫기');
});

test('U5-3: Startup rate-limit mitigation defers background work without raising Binance 900/min cap', async () => {
  const opts = resolveElectronEngineOptions({ dataDirectory: '/tmp/u5-nonexistent-dir', argv: [], env: {} });
  assert.equal(opts.enableWatchlistDepthRecorder, true);
  assert.equal(opts.enableWatchlistPrefill, true);
  assert.ok(opts.depthRecorderStartDelayMs >= 10_000, `depthRecorderStartDelayMs should be >= 10000, got ${opts.depthRecorderStartDelayMs}`);
  assert.ok(opts.prefillDelayMs >= 10_000, `prefillDelayMs should be >= 10000, got ${opts.prefillDelayMs}`);
  assert.ok(opts.prefillResumeDelayMs >= 10_000, `prefillResumeDelayMs should be >= 10000, got ${opts.prefillResumeDelayMs}`);
  assert.ok(opts.prefillWindowMs <= 60 * 300 * 1000, `prefillWindowMs should be <= 5h, got ${opts.prefillWindowMs}`);
  assert.ok(opts.prefillWeightRatio > 0 && opts.prefillWeightRatio <= 0.25, `prefillWeightRatio should be <= 0.25, got ${opts.prefillWeightRatio}`);

  // Verify 900/min cap is preserved in market-service.mjs
  const msSrc = await readFile(new URL('../market-service.mjs', import.meta.url), 'utf8');
  assert.match(msSrc, /const backfillWeightLimit = Math\.min\(900,\s*resolvedRestWeightLimit\)/);
  assert.match(msSrc, /prefillWeightRatio\s*=\s*0\.2/);
});

test('U5-4: Release help explains 흐린 점선 봉 in footprint settings dialog and README.md', async () => {
  assert.match(FOOTPRINT_SETTINGS_LABELS.ko.estimateHint, /흐린 점선 봉/);
  assert.match(FOOTPRINT_SETTINGS_LABELS.ko.estimateHint, /추정/);
  assert.match(FOOTPRINT_SETTINGS_LABELS.en.estimateHint, /faded dashed candles/i);

  const doc = makeFakeDoc();
  const dialog = createFootprintSettingsController({
    document: doc,
    container: doc.body,
    locale: 'ko',
  });
  dialog.open();
  const hintEl = doc.body.querySelector('[data-fp-estimate-hint="1"]');
  assert.ok(hintEl, 'settings dialog must render a visible estimate hint element');
  assert.match(hintEl.textContent, /흐린 점선 봉/);
  assert.match(hintEl.textContent, /추정/);
  dialog.destroy();

  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(readme, /흐린 점선 봉/);
  assert.match(readme, /추정/);
  assert.match(readme, /900/);
});
