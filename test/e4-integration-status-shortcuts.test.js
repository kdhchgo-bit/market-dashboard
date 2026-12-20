import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('E4: src/main.js uses LF line endings and integrates S05/S06/S11/S13 requests', async () => {
  const src = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('\r\n'), 'src/main.js must use LF line endings');

  // S06: remaining time formatting & phase labels
  assert.ok(src.includes('function formatBackfillDuration(ms)'), 'formatBackfillDuration helper exists');
  assert.ok(src.includes('BACKFILL_PHASE_LABELS'), 'BACKFILL_PHASE_LABELS exists');
  assert.ok(src.includes('bf?.retryAfterMs'), 'reads bf.retryAfterMs');
  assert.ok(src.includes('bf?.etaMs'), 'reads bf.etaMs');
  assert.ok(src.includes('bf?.remainingMs'), 'reads bf.remainingMs');
  assert.ok(src.includes('남은 ${etaStr}'), 'shows remaining ETA in footprint badge');
  assert.ok(src.includes('대기 ${waitStr}'), 'shows wait countdown in footprint badge');
  assert.ok(src.includes('초 대기)`'), 'formatCompactFeedStatus uses Korean 초 unit');
  assert.ok(!src.includes('s 대기)`'), 'formatCompactFeedStatus no longer mixes English s unit');

  // S13: Korean line/column format & warning forwarding
  assert.ok(src.includes('${data.line}번 줄'), 'Pine error location uses Korean 번 줄');
  assert.ok(!src.includes('[Line ${data.line}'), 'No leftover English [Line ...] prefix');
  assert.ok(src.includes('scriptStatus.title = errorMessage'), 'Preserves full error message in scriptStatus.title');
  assert.ok(src.includes('pineInputsCtrl?.setWarnings?.(pineWarnings)'), 'Forwards Pine warnings to pineInputsCtrl');
  assert.ok(src.includes('const { richPlots, indicatorMeta, warning } = await activeCatalogStudy.run'), 'Forwards S11 catalog warning');

  // Symbol search Escape blur guard even when picker dropdown is not mounted
  assert.ok(src.includes("const isSymInputFocused = Boolean(event.target?.classList?.contains?.('oac-sym__input'))"), 'Escape blurs .oac-sym__input regardless of picker mount');
});

test('E4: formatBackfillDuration & formatCompactFeedStatus logic behaves accurately', async () => {
  const src = await readFile(new URL('../src/main.js', import.meta.url), 'utf8');
  const durMatch = src.match(/function formatBackfillDuration\(ms\)\s*\{[\s\S]*?\n\}/);
  const feedMatch = src.match(/function formatCompactFeedStatus\(message\)\s*\{[\s\S]*?\n\}/);
  assert.ok(durMatch, 'extract formatBackfillDuration');
  assert.ok(feedMatch, 'extract formatCompactFeedStatus');

  const formatBackfillDuration = new Function(`return (${durMatch[0]})`)();
  const formatCompactFeedStatus = new Function(`return (${feedMatch[0]})`)();

  assert.equal(formatBackfillDuration(0), '');
  assert.equal(formatBackfillDuration(-500), '');
  assert.equal(formatBackfillDuration(NaN), '');
  assert.equal(formatBackfillDuration(1200), '2초');
  assert.equal(formatBackfillDuration(51000), '51초');
  assert.equal(formatBackfillDuration(60000), '1분');
  assert.equal(formatBackfillDuration(85000), '1분 25초');

  assert.equal(formatCompactFeedStatus('Binance 선물 · 속도 제한(51초 대기)'), '속도 제한(51초 대기)');
  assert.equal(formatCompactFeedStatus('Binance rate limit 30s'), '속도 제한(30초 대기)');
  assert.equal(formatCompactFeedStatus('속도 제한 1분 15초 대기'), '속도 제한(1분 15초 대기)');
  assert.equal(formatCompactFeedStatus('Binance · 실시간 체결'), '실시간 체결');
  assert.equal(formatCompactFeedStatus('공개 시세 모드'), '공개 시세 모드');
});
