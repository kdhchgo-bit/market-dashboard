import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/settings-panel.js', import.meta.url), 'utf8');

test('R11 settings: plain-language secrets title, flat provider cards, base confirm-bar rule', () => {
  assert.match(src, /text: 'API 키 \(암호화 저장\)'/);
  assert.doesNotMatch(src, /text: 'API 키 보관 \(safeStorage\)'/);
  assert.match(src, /\[data-settings-section="secrets"\]\{padding:0;border:0;background:transparent/);
  assert.match(src, /\.settings-confirm-bar\{[^}]*color:var\(--ui-bad-text,#ffd0da\)\}/);
});
