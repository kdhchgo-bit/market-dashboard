import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('R12-f2-1: #toast-host toasts are styled outside .oac-widget with theme variables', () => {
  const style = read('src/style.css');
  const rule = /#toast-host \.oac-toast \{([^}]*)\}/.exec(style)?.[1] ?? '';
  for (const re of [/background:\s*var\(--panel\)/, /border:\s*1px solid var\(--border\)/, /box-shadow:\s*var\(--shadow-pop\)/, /padding:/]) {
    assert.match(rule, re);
  }
});

test('R12-f2-2: split topbar wraps and shortens labels in narrow cells', () => {
  const css = read('src/split-chart.css');
  assert.match(css, /\[data-panes="2"\] \.oac-widget > \.oac-topbar,[^{]*\{[^}]*flex-wrap:\s*wrap !important/);
  assert.match(css, /@container \(max-width: 780px\)/);
});

test('R12-f2-3: tooltip width follows its text', () => {
  assert.match(read('src/tv-theme.css'), /\.oac-tip \{[^}]*width:\s*max-content/);
});
