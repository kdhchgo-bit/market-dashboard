import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const screener = readFileSync(new URL('../src/screener.js', import.meta.url), 'utf8');

function tagOf(source, id) {
  const m = new RegExp(String.raw`<[a-z]+[^>]*\bid="${id}"[^>]*>`).exec(source);
  assert.ok(m, `#${id} must exist`);
  return m[0];
}

test('#status-engine is a polite status live region', () => {
  const tag = tagOf(html, 'status-engine');
  assert.match(tag, /role="status"/);
  assert.match(tag, /aria-live="polite"/);
});

test('separators expose aria-valuemin/max/now with min <= now <= max', () => {
  for (const id of ['bottom-resizer', 'right-resizer']) {
    const tag = tagOf(html, id);
    assert.match(tag, /role="separator"/);
    const [min, max, now] = ['min', 'max', 'now'].map(k => Number(new RegExp(String.raw`aria-value${k}="(\d+)"`).exec(tag)?.[1]));
    assert.ok(min <= now && now <= max, `#${id} value range`);
  }
});

test('screener results region announces a summary only, atomically', () => {
  const results = /<p data-results[^>]*>/.exec(screener)?.[0] ?? '';
  assert.match(results, /role="status"/);
  assert.match(results, /aria-live="polite"/);
  assert.match(results, /aria-atomic="true"/);
  // per-batch progress is silenced until complete or failed
  assert.match(/<p data-progress[^>]*>/.exec(screener)?.[0] ?? '', /aria-live="off"/);
  assert.match(screener, /\[data-progress\]'\)\.setAttribute\('aria-live', failure \|\| complete \? 'polite' : 'off'\)/);
  assert.match(screener, /\[data-results\]'\)\.setAttribute\('aria-live', complete \|\| !filtersValid \? 'polite' : 'off'\)/);
  // table rows are never inside a live region
  assert.ok(!/<table[^>]*aria-live/.test(screener));
});
