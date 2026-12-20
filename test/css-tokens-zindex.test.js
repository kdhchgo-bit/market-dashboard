import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(root, p), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function zOf(css, selector) {
  const esc = selector.replace(/\./g, '\\.');
  const m = new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  assert.ok(m, `rule ${selector} exists`);
  const z = /z-index\s*:\s*(-?\d+)/.exec(m[1]);
  assert.ok(z, `${selector} has numeric z-index`);
  return Number(z[1]);
}

test('order-history.css has no hardcoded colors', () => {
  const css = stripComments(read('src/order-history.css'));
  const hits = css.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g) || [];
  assert.deepEqual(hits, []);
});

test('order-history.css only uses variables defined in style.css', () => {
  const defined = new Set([...stripComments(read('src/style.css')).matchAll(/^\s*(--[\w-]+)\s*:/gm)].map((m) => m[1]));
  const used = [...stripComments(read('src/order-history.css')).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]);
  for (const name of used) assert.ok(defined.has(name), `${name} defined in style.css`);
});

test('z-index layering: toast < drawer < settings overlay < shortcuts modal', () => {
  const style = stripComments(read('src/style.css'));
  const toast = zOf(style, '.desk-toast-stack');
  const drawer = zOf(style, '.desk-drawer');
  const shortcuts = zOf(style, '.shortcuts-backdrop');
  const panelSrc = read('src/settings-panel.js');
  const m = /\.settings-overlay\{[^}]*z-index\s*:\s*(\d+)/.exec(panelSrc);
  assert.ok(m, '.settings-overlay z-index rule');
  const settings = Number(m[1]);
  assert.ok(settings >= 95, 'settings overlay >= 95');
  assert.ok(toast < drawer && drawer < settings && settings < shortcuts,
    `order ${toast} < ${drawer} < ${settings} < ${shortcuts}`);
});
