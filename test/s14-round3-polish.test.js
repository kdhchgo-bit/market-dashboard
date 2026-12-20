import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('S14 Round 3: modified files use LF line endings and preserve CSS token hygiene', () => {
  const modified = [
    'src/order-history.js',
    'src/order-history.css',
    'src/screener.js',
    'src/screener.css',
    'src/bar-replay.js',
    'src/bar-replay.css',
    'src/split-chart.js',
    'src/split-chart.css',
  ];
  for (const rel of modified) {
    const raw = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.equal(raw.includes('\r\n'), false, `${rel} must use LF line endings`);
  }

  const ohCss = fs.readFileSync(path.join(rootDir, 'src/order-history.css'), 'utf8');
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)/.test(ohCss), false, 'order-history.css must not use hardcoded color literals');
});

test('S14 Round 3: screener sorting, search, and high-volume markers exist with ARIA contracts', () => {
  const screenerJs = fs.readFileSync(path.join(rootDir, 'src/screener.js'), 'utf8');
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="rank"'));
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="name"'));
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="close"'));
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="rsi"'));
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="relativeVolume"'));
  assert.ok(screenerJs.includes('class="scan-sort" data-sort="barTime"'));
  assert.ok(screenerJs.includes("th.setAttribute('aria-sort'"));
  assert.ok(screenerJs.includes('data-search'));
  assert.ok(screenerJs.includes("volCell.dataset.volZone = 'high'"));

  const screenerCss = fs.readFileSync(path.join(rootDir, 'src/screener.css'), 'utf8');
  assert.ok(screenerCss.includes('th[aria-sort="ascending"] .scan-sort::after'));
  assert.ok(screenerCss.includes('th[aria-sort="descending"] .scan-sort::after'));
});

test('S14 Round 3: order-history detail empty state and delta coloring contracts', () => {
  const ohJs = fs.readFileSync(path.join(rootDir, 'src/order-history.js'), 'utf8');
  assert.ok(ohJs.includes('data-detail-empty'));
  assert.ok(ohJs.includes('선택한 분에 기록된 가격별 체결이 없습니다.'));
  assert.ok(ohJs.includes("td.dataset.delta = value > 0 ? 'pos' : 'neg'"));
});

test('S14 Round 3: bar-replay progress counter and OHLC direction attribute contracts', () => {
  const brJs = fs.readFileSync(path.join(rootDir, 'src/bar-replay.js'), 'utf8');
  assert.ok(brJs.includes("(state.index + 1) + '/' + state.total"));
  assert.ok(brJs.includes("ohlc.dataset.dir = bar ?"));
});
