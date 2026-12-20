import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  translateChartLabel,
  CHART_TIME_NAVIGATOR_LABELS_KO,
  formatWorkspaceStorageError,
} from '../src/chart-workspace.js';
import { OAC_KO_LABELS, localizeOpenAlgoContainer } from '../src/tv-ui-chrome.js';
import { createLogView } from '../src/status-ui.js';

function extractPlaceholders(str) {
  return [...new Set([...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: String(tag).toUpperCase(),
    className: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    children,
    scrollTop: 0,
    scrollHeight: 0,
    setAttribute(name, val) {
      attrs.set(name, String(val));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) children.push(n);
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
    querySelectorAll(selector) {
      const result = [];
      const walk = (node) => {
        for (const child of node.children ?? []) {
          if (
            (selector.includes('[title]') && child.getAttribute('title') !== null)
            || (selector.includes('[aria-label]') && child.getAttribute('aria-label') !== null)
            || (selector.includes('input[placeholder]') && child.tagName === 'INPUT' && child.getAttribute('placeholder') !== null)
            || (selector.includes('.oac-empty') && child.className.split(/\s+/).includes('oac-empty'))
          ) {
            result.push(child);
          }
          walk(child);
        }
      };
      walk(el);
      return result;
    },
  };
  return el;
}

function makeFakeDoc() {
  return {
    createElement(tag) {
      return makeFakeElement(tag);
    },
  };
}

test('T11-1: translateChartLabel translates openalgo-charts status/error/retry labels while preserving placeholders', () => {
  const cases = [
    'Could not load {symbol} {interval}',
    'Could not load {symbol} {interval}: {error}',
    'Retry chart data',
    'Retry older history',
    'Loading {symbol} {interval}',
    'No bars for {symbol} {interval}',
    'History is stale for {symbol} {interval}',
    'History is stale. Refreshing {symbol} {interval}',
    'Could not load history: {error}',
    'Could not load older history',
    'Not available from this source: {variant}',
    'The chart layout could not be saved: {error}',
    'Saved chart settings could not be written: {error}',
    'The drawings for {instrument} could not be saved',
    'Zoom out',
    'Zoom in',
    'Reset view',
    'Move left',
    'Move right',
  ];

  for (const key of cases) {
    const translated = translateChartLabel(key, key);
    assert.equal(typeof translated, 'string', `missing translation for: ${key}`);
    assert.ok(translated.length > 0, `empty translation for: ${key}`);
    assert.notEqual(translated, key, `untranslated key: ${key}`);
    assert.deepEqual(
      extractPlaceholders(translated),
      extractPlaceholders(key),
      `placeholder mismatch for "${key}" -> "${translated}"`,
    );
  }
});

test('T11-2: formatWorkspaceStorageError converts "no answer within 4000 ms" into Korean guidance', async () => {
  const msg = formatWorkspaceStorageError(new Error('no answer within 4000 ms'));
  assert.match(msg, /4000ms/);
  assert.match(msg, /응답 시간.*초과/);
  assert.equal(msg.includes('no answer within'), false);

  const timeoutMsg = formatWorkspaceStorageError('Request timed out');
  assert.match(timeoutMsg, /응답 시간.*초과/);

  const keptKorean = formatWorkspaceStorageError(new Error('작업공간 이름을 입력하세요.'));
  assert.equal(keptKorean, '작업공간 이름을 입력하세요.');

  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(mainSrc.includes('formatWorkspaceStorageError('), 'src/main.js uses formatWorkspaceStorageError');
});

test('T11-3: #engine-error-banner is readable in light theme and does not hardcode #f0f3fa', async () => {
  const css = await readFile(new URL('../src/tv-theme.css', import.meta.url), 'utf8');
  assert.equal(css.includes('\r\n'), false, 'src/tv-theme.css must use LF');

  const bannerBlockMatch = css.match(/#engine-error-banner\s*\{[\s\S]*?\}/);
  assert.ok(bannerBlockMatch, '#engine-error-banner block exists');
  assert.equal(bannerBlockMatch[0].includes('#f0f3fa'), false, '#engine-error-banner must not hardcode #f0f3fa');
  assert.ok(bannerBlockMatch[0].includes('color: var(--text)'), '#engine-error-banner uses var(--text)');

  assert.match(
    css,
    /:root\[data-tv-theme="light"\]\s+#engine-error-banner\s*\{[\s\S]*?color:\s*#7a121b/i,
    'light theme defines dark high-contrast text color for #engine-error-banner',
  );
});

test('T11-4: engine failure screen prevents banner/.oac-data-status overlap and removes misleading "공개 시세 모드" error notice', async () => {
  const css = await readFile(new URL('../src/tv-theme.css', import.meta.url), 'utf8');
  assert.ok(
    css.includes('#engine-error-banner:not([hidden]) ~ #chart-grid .oac-data-status'),
    'hides redundant per-cell .oac-data-status when #engine-error-banner is visible',
  );

  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.equal(mainSrc.includes('\r\n'), false, 'src/main.js must use LF');
  assert.equal(
    mainSrc.includes('공개 시세 모드로 표시합니다.'),
    false,
    'loadAccess failure must not falsely claim 공개 시세 모드',
  );
  assert.ok(
    mainSrc.includes('시세 엔진 연결을 확인하세요.'),
    'loadAccess failure guides user to check engine connection',
  );
  assert.ok(
    mainSrc.includes("classList?.add?.('is-engine-error')"),
    'syncs body.is-engine-error when engine banner is shown',
  );
});

test('T11-5: Zoom out/in tooltips, empty states, and terminology unification', async () => {
  // timeNavigator Korean labels wired into createGrid
  assert.equal(CHART_TIME_NAVIGATOR_LABELS_KO.zoomOut, '축소');
  assert.equal(CHART_TIME_NAVIGATOR_LABELS_KO.zoomIn, '확대');
  assert.equal(CHART_TIME_NAVIGATOR_LABELS_KO.resetScale, '화면 초기화');
  assert.equal(CHART_TIME_NAVIGATOR_LABELS_KO.panLeftBar, '왼쪽으로 이동');
  assert.equal(CHART_TIME_NAVIGATOR_LABELS_KO.panRightBar, '오른쪽으로 이동');

  const cwSrc = await readFile(new URL('../src/chart-workspace.js', import.meta.url), 'utf8');
  assert.ok(cwSrc.includes('timeNavigator: { labels: CHART_TIME_NAVIGATOR_LABELS_KO }'));

  // localizeOpenAlgoContainer translates title and aria-label attributes
  assert.equal(OAC_KO_LABELS['Zoom out'], '축소');
  assert.equal(OAC_KO_LABELS['Zoom in'], '확대');
  const root = makeFakeElement('div');
  const zoomBtn = makeFakeElement('button');
  zoomBtn.setAttribute('title', 'Zoom out');
  zoomBtn.setAttribute('aria-label', 'Zoom out');
  root.appendChild(zoomBtn);
  const changed = localizeOpenAlgoContainer(root);
  assert.equal(changed, 2);
  assert.equal(zoomBtn.getAttribute('title'), '축소');
  assert.equal(zoomBtn.getAttribute('aria-label'), '축소');

  // createLogView empty state transitions cleanly without polluting listEl.children
  const doc = makeFakeDoc();
  const logContainer = makeFakeElement('section');
  logContainer.ownerDocument = doc;
  const logView = createLogView(logContainer);
  const logRoot = logContainer.children[0];
  const emptyEl = logRoot.children.find((c) => c.className === 'log-empty');
  const listEl = logRoot.children.find((c) => c.className === 'log-list');
  assert.ok(emptyEl, 'log view renders empty state element');
  assert.equal(emptyEl.hidden, false);
  assert.equal(listEl.children.length, 0);

  logView.push({ level: 'info', scope: 'app', message: '테스트 로그' });
  assert.equal(emptyEl.hidden, true);
  assert.equal(listEl.children.length, 1);

  logView.setFilter('error');
  assert.equal(emptyEl.hidden, false);
  assert.match(emptyEl.textContent, /선택한 레벨/);

  logView.clear();
  assert.equal(emptyEl.hidden, false);
  assert.match(emptyEl.textContent, /표시할 로그가 없습니다/);

  // index.html strategy-results empty state & terminology unification
  const indexHtml = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(indexHtml.includes('class="strategy-empty"'), 'strategy-results has initial empty state');

  const mainSrc = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const settingsSrc = await readFile(new URL('../src/settings-panel.js', import.meta.url), 'utf8');
  assert.equal(mainSrc.includes('앱 브릿지'), false, 'src/main.js unifies 앱 브리지 spelling');
  assert.equal(settingsSrc.includes('앱 브릿지'), false, 'src/settings-panel.js unifies 앱 브리지 spelling');
});
