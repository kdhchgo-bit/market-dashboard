import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

test('E6 CSS files use LF line endings and TradingView palette tokens', () => {
  for (const rel of ['src/screener.css', 'src/order-history.css', 'src/split-chart.css', 'src/bar-replay.css']) {
    const content = readFileSync(resolve(ROOT, rel), 'utf8');
    assert.equal(content.includes('\r\n'), false, `${rel} should use LF line endings`);
    assert.match(content, /#131722|#1e222d|#2a2e39|#2962ff/, `${rel} should reference TradingView palette tokens`);
  }
});

test('E6 JS files use LF line endings and preserve required exports and safety guards', () => {
  const screener = readFileSync(resolve(ROOT, 'src/screener.js'), 'utf8');
  assert.equal(screener.includes('\r\n'), false);
  assert.match(screener, /export function mountScreener/);
  assert.match(screener, /data-reset-filters/);
  assert.match(screener, /aria-current/);

  const split = readFileSync(resolve(ROOT, 'src/split-chart.js'), 'utf8');
  assert.equal(split.includes('\r\n'), false);
  assert.match(split, /export function mountSplitChart/);
  assert.match(split, /function safeChartTheme/);
  assert.match(split, /split-slot-badge/);
  assert.match(split, /requestAnimationFrame/);

  const replay = readFileSync(resolve(ROOT, 'src/bar-replay.js'), 'utf8');
  assert.equal(replay.includes('\r\n'), false);
  assert.match(replay, /export function mountBarReplay/);
  assert.match(replay, /br-progress-fill/);
  assert.match(replay, /typeof rawTheme === 'object'/);

  const oh = readFileSync(resolve(ROOT, 'src/order-history.js'), 'utf8');
  assert.equal(oh.includes('\r\n'), false);
  assert.match(oh, /export function mountOrderHistory/);
  assert.match(oh, /rgba\(8,153,129,/);
  assert.match(oh, /rgba\(242,54,69,/);
  assert.match(oh, /rgba\(41, 98, 255, 0\.16\)/);
});
