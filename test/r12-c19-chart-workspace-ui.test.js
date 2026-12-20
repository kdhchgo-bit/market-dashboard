import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { translateChartLabel } from '../src/chart-workspace.js';
import { localizeOpenAlgoContainer, enhanceSymbolPicker } from '../src/tv-ui-chrome.js';
import { createChartInteractions } from '../src/chart-interactions.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT_DIR, rel), 'utf8');

test('R12-c19-1: translateChartLabel localizes context menu, topbar, tooltip, disabled-reason & quick-entry keys', () => {
  const expected = [
    ['Chart menu', '차트 메뉴'],
    ['Move the scale to the left', '가격 축을 왼쪽으로 이동'],
    ['Move the scale to the right', '가격 축을 오른쪽으로 이동'],
    ['Pin price per bar', '봉당 가격 비율 고정'],
    ['Nothing measured on this scale yet', '이 가격 축에 표시된 값이 없습니다'],
    ['Not offered for this interval', '현재 주기에서는 지원하지 않습니다'],
    ['Go to needs a time-based interval', '날짜 이동은 시간 기준 주기에서만 사용할 수 있습니다'],
    ['Copy image of every chart', '전체 차트 이미지 복사'],
    ['Download PNG of every chart', '전체 차트 PNG 다운로드'],
    ['Order entry is locked during replay', '리플레이 중에는 주문을 입력할 수 없습니다'],
    ['Autosave stopped: the layout could not be saved', '자동 저장이 중지되었습니다: 레이아웃을 저장하지 못했습니다'],
    ['schema.ui.symbolSearchFailed', '종목 검색을 사용할 수 없습니다'],
    ['schema.ui.enterSymbol', '종목 입력'],
    ['schema.ui.enterInterval', '주기 입력'],
    ['schema.ui.symbol', '종목'],
    ['schema.ui.interval', '주기'],
  ];
  for (const [key, ko] of expected) {
    assert.equal(translateChartLabel(key), ko, `expected Korean label for "${key}"`);
  }
});

test('R12-c19-2: localizeOpenAlgoContainer translates tooltip titles, disabled notes, and mirrors disabled reason to title', () => {
  const makeNode = (text, cls = '', attrsInit = {}) => {
    const attrs = new Map(Object.entries(attrsInit));
    const children = [];
    return {
      className: cls,
      textContent: text,
      children,
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      querySelector(sel) {
        if (sel.includes('.oac-ctx__note')) {
          return children.find((c) => c.className.includes('oac-ctx__note')) ?? null;
        }
        return null;
      },
    };
  };

  const tipTitle = makeNode('Chart menu', 'oac-tip__title');
  const noteEl = makeNode('at the top', 'oac-ctx__note');
  const disabledRow = makeNode('', 'oac-ctx__row', { 'aria-disabled': 'true' });
  disabledRow.children.push(noteEl);

  const container = {
    querySelectorAll(sel) {
      if (sel.includes('placeholder')) return [];
      if (sel.includes('[title]')) return [];
      if (sel.includes('aria-disabled="true"')) return [disabledRow];
      return [tipTitle, noteEl];
    },
  };

  const changed = localizeOpenAlgoContainer(container);
  assert.equal(changed, 3);
  assert.equal(tipTitle.textContent, '차트 메뉴');
  assert.equal(noteEl.textContent, '맨 위');
  assert.equal(disabledRow.getAttribute('title'), '맨 위');
});

test('R12-c19-3: enhanceSymbolPicker syncs aria-selected and handles Home, End, and Escape', () => {
  const clicked = [];
  const makeRow = (name) => {
    const classes = new Set();
    const attrs = new Map();
    return {
      hidden: false,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        has: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      click: () => clicked.push(name),
    };
  };

  const rows = [makeRow('BTCUSDT'), makeRow('ETHUSDT'), makeRow('SOLUSDT')];
  let keydownHandler = null;
  const pickerAttrs = new Map();
  const picker = {
    getAttribute: (k) => pickerAttrs.get(k) ?? null,
    setAttribute: (k, v) => pickerAttrs.set(k, String(v)),
    querySelectorAll: () => rows,
    addEventListener: (ev, fn) => { if (ev === 'keydown') keydownHandler = fn; },
  };

  assert.equal(enhanceSymbolPicker(picker), true);

  keydownHandler({ key: 'End', preventDefault() {} });
  assert.equal(rows[2].classList.has('tv-kbd-active'), true);
  assert.equal(rows[2].getAttribute('aria-selected'), 'true');
  assert.equal(rows[0].getAttribute('aria-selected'), 'false');

  keydownHandler({ key: 'Home', preventDefault() {} });
  assert.equal(rows[0].classList.has('tv-kbd-active'), true);
  assert.equal(rows[0].getAttribute('aria-selected'), 'true');
  assert.equal(rows[2].getAttribute('aria-selected'), 'false');

  keydownHandler({ key: 'Escape', preventDefault() {} });
  assert.equal(rows.every((r) => !r.classList.has('tv-kbd-active')), true);
  assert.equal(rows.every((r) => r.getAttribute('aria-selected') === 'false'), true);

  keydownHandler({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(clicked, []);
});

test('R12-c19-4: createChartInteractions sets accessible labels, group role, and tooltips on overlay controls', () => {
  const created = [];
  const makeEl = (tag) => {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      title: '',
      hidden: false,
      style: {},
      children,
      parentNode: null,
      ownerDocument: null,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      remove() {},
      contains: () => false,
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
    };
    created.push(el);
    return el;
  };

  const doc = {
    head: makeEl('head'),
    defaultView: { getComputedStyle: () => ({ position: 'relative' }) },
    getElementById: () => null,
    createElement: (tag) => {
      const el = makeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
  };
  const container = doc.createElement('div');
  const interactions = createChartInteractions({ container });

  const scales = created.find((el) => el.className === 'chart-scale-controls');
  const btnReturn = created.find((el) => el.className === 'chart-return-btn');
  const btnLatest = created.find((el) => el.className === 'chart-latest-btn');
  const scaleBtns = created.filter((el) => el.className === 'chart-scale-btn');

  assert.equal(scales.getAttribute('role'), 'group');
  assert.equal(scales.getAttribute('aria-label'), '가격 축 스케일');
  assert.ok(btnReturn.title.includes('자동 스케일'));
  assert.ok(btnReturn.getAttribute('aria-label').includes('차트로 돌아가기'));
  assert.equal(btnLatest.title, '최신 봉으로 이동');
  assert.equal(btnLatest.getAttribute('aria-label'), '최신 봉으로 이동');
  assert.deepEqual(
    scaleBtns.map((b) => b.getAttribute('aria-label')),
    ['자동 스케일 (Alt+A)', '로그 스케일 (Alt+L)', '퍼센트 스케일 (Alt+P)'],
  );

  interactions.destroy();
});

test('R12-c19-5: tv-theme.css appends R12-c19 block for viewport bounds, disabled rows, focus-visible & quick-entry', () => {
  const css = read('src/tv-theme.css');
  const start = css.indexOf('/* R12-c19 시작 */');
  const end = css.indexOf('/* R12-c19 끝 */');
  assert.ok(start >= 0 && end > start, 'tv-theme.css must contain R12-c19 block');
  const block = css.slice(start, end);
  assert.match(block, /\.oac-ctx,\s*\.oac-menu/);
  assert.match(block, /\.oac-ctx__row\[aria-disabled="true"\]/);
  assert.match(block, /\.oac-ctx__row:focus-visible/);
  assert.match(block, /\.chart-scale-btn:focus-visible/);
  assert.match(block, /\.oac-quick-entry/);
});
