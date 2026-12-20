import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { mountSplitChart } from '../src/split-chart.js';

const ROOT = resolve(import.meta.dirname, '..');

test('R12-c12-1: split-chart.js & split-chart.css use LF line endings and Korean actionable messages', () => {
  const js = readFileSync(resolve(ROOT, 'src/split-chart.js'), 'utf8');
  const css = readFileSync(resolve(ROOT, 'src/split-chart.css'), 'utf8');
  assert.equal(js.includes('\r\n'), false, 'src/split-chart.js must use LF');
  assert.equal(css.includes('\r\n'), false, 'src/split-chart.css must use LF');

  assert.match(js, /import\s*\{\s*formatUserError\s*\}\s*from\s*'\.\/error-format\.js'/);
  assert.match(js, /formatUserError\(state\.error,/);
  assert.match(js, /조회 구간에 봉이 없습니다\. 봉 주기를 바꾸거나 다시 조회하세요\./);
  assert.match(js, /지원하는 봉 주기를 입력하세요/);
  assert.match(js, /바이낸스 선물/);
  assert.match(js, /국내 주식/);
  assert.match(js, /미국 주식/);
});

test('R12-c12-2: split-chart.css covers 2/4-split topbar & symbol selector fit, focus rings, and light theme contrast', () => {
  const css = readFileSync(resolve(ROOT, 'src/split-chart.css'), 'utf8');

  // 2-split and 4-split compact topbar & symbol selector rules
  assert.match(css, /\.oac-grid\[data-layout="1x2"\]\s+\.oac-topbar/);
  assert.match(css, /\.oac-grid\[data-layout="2x2"\]\s+\.oac-topbar/);
  assert.match(css, /\.oac-grid\[data-layout="1x2"\]\s+\.oac-topbar\s+\.oac-sym\s+input/);
  assert.match(css, /\.oac-grid\[data-layout="2x2"\]\s+\.oac-topbar\s+\.oac-sym__ex\s*\{[^}]*display:\s*none;/s);

  // Narrow viewport (1000x640) guard
  assert.match(css, /@media\s*\(max-width:\s*1120px\)/);
  assert.match(css, /#chart-grid\s+\.oac-symbol-picker\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/s);

  // Split pane header anti-crush & focus rings
  assert.match(css, /\.split-pane-head\s+strong\s*\{[^}]*min-width:\s*44px;[^}]*max-width:\s*42%;/s);
  assert.match(css, /\.split-pane-head\s+button:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent/s);
  assert.match(css, /\.split-pane-head\s+input:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent/s);
  assert.match(css, /#chart-time-link:focus-within\s*\{[^}]*outline:\s*2px solid var\(--accent/s);

  // Light theme contrast rules using CSS variables
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.split-pane-head\s*\{/);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.split-quote\[data-state="error"\]\s*\{[^}]*var\(--ui-bad-text\)/s);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+\.split-quote\[data-state="loading"\]\s*\{[^}]*var\(--ui-warn-text\)/s);
  assert.match(css, /:root\[data-tv-theme="light"\]\s+#chart-time-link\s*\{/);
});

test('R12-c12-3: mountSplitChart sets disabled state and Korean tooltip on time-link in 1x1 layout', () => {
  const makeEl = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    className: '',
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    title: '',
    value: '1x1',
    checked: false,
    options: [{ value: '1x1' }, { value: '1x2' }, { value: '2x2' }],
    children: [],
    setAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    after() {},
    remove() {},
    querySelector() { return this._input; },
  });

  const layoutEl = makeEl('select');
  const gridEl = makeEl('div');
  const timeLabelEl = makeEl('label');
  timeLabelEl._input = makeEl('input');

  const prevDoc = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const prevOption = globalThis.Option;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const store = new Map();
  globalThis.document = {
    hidden: false,
    getElementById(id) {
      if (id === 'chart-layout') return layoutEl;
      if (id === 'chart-grid') return gridEl;
      if (id === 'chart-time-link') return timeLabelEl;
      return null;
    },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.localStorage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
  };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};

  try {
    const primary = {
      exchange: () => 'crypto',
      symbol: () => 'BTCUSDT',
      interval: () => '5m',
      on: () => () => {},
      chart: {
        timezone: () => 'Asia/Seoul',
        theme: () => ({}),
        dataLayer: {},
        panes: () => [],
        getVisibleLogicalRange: () => null,
        setVisibleLogicalRange() {},
        resize() {},
        on: () => () => {},
      },
    };

    const sc = mountSplitChart(primary);
    assert.equal(gridEl.dataset.panes, '1');
    assert.equal(timeLabelEl.hidden, true);
    assert.equal(timeLabelEl._input.disabled, true);
    assert.match(timeLabelEl.title, /2분할 이상에서 시간축 연동/);
    sc.destroy();
  } finally {
    globalThis.document = prevDoc;
    globalThis.localStorage = prevStorage;
    globalThis.Option = prevOption;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});
