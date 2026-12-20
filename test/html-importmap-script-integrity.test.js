import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_SRC = readFileSync(join(ROOT, 'electron', 'main.mjs'), 'utf8');

// Mirrors locate() in electron/main.mjs (non-proto mode).
function locateSource(path) {
  if (path === '/') return join(ROOT, 'index.html');
  if (path === '/detached' || path === '/detached.html') return join(ROOT, 'detached.html');
  if (/^\/src\/[a-z][a-z\d-]*\.(js|css)$/.test(path)) return join(ROOT, path);
  if (path === '/vendor/pinets.mjs') return join(ROOT, 'node_modules/pinets/dist/pinets.min.browser.es.js');
  const chart = path.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
  if (chart) return join(ROOT, 'node_modules/openalgo-charts/dist', chart[1]);
  const dom = path.match(/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/);
  if (dom) return join(ROOT, 'vendor/open-dom-heatmap', dom[1]);
  return undefined;
}

// Packaged layout: dist/ mirrors the served URL space, so the same URL grammar maps 1:1.
function locateDist(path) {
  if (path === '/') return join(ROOT, 'dist', 'index.html');
  if (path === '/detached' || path === '/detached.html') return join(ROOT, 'dist', 'detached.html');
  if (/^\/src\/[a-z][a-z\d-]*\.(js|css)$/.test(path)) return join(ROOT, 'dist', path);
  if (path === '/vendor/pinets.mjs') return join(ROOT, 'dist/vendor/pinets.mjs');
  const chart = path.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
  if (chart) return join(ROOT, 'dist/vendor/openalgo', chart[1]);
  const dom = path.match(/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/);
  if (dom) return join(ROOT, 'dist/vendor/open-dom-heatmap', dom[1]);
  return undefined;
}

const PAGES = [
  { name: 'index.html', file: join(ROOT, 'index.html'), locate: locateSource },
  { name: 'detached.html', file: join(ROOT, 'detached.html'), locate: locateSource },
  { name: 'dist/index.html', file: join(ROOT, 'dist', 'index.html'), locate: locateDist },
  { name: 'dist/detached.html', file: join(ROOT, 'dist', 'detached.html'), locate: locateDist },
];

function strip(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function collect(html) {
  const clean = strip(html);
  const refs = [];
  const importMaps = [];
  for (const m of clean.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1];
    if (/type\s*=\s*["']importmap["']/i.test(attrs)) {
      const parsed = JSON.parse(m[2]);
      importMaps.push(parsed);
      for (const section of [parsed.imports ?? {}, ...Object.values(parsed.scopes ?? {})]) {
        for (const [key, value] of Object.entries(section)) refs.push({ kind: `importmap[${key}]`, url: String(value) });
      }
    }
    const src = attrs.match(/\bsrc\s*=\s*["']([^"']*)["']/i);
    if (src) refs.push({ kind: 'script[src]', url: src[1] });
  }
  for (const m of clean.matchAll(/<link\b([^>]*)>/gi)) {
    const href = m[1].match(/\bhref\s*=\s*["']([^"']*)["']/i);
    if (href) refs.push({ kind: 'link[href]', url: href[1] });
  }
  return { refs, importMaps, clean };
}

test('main.mjs locate() still contains the resolver rules mirrored by this test', () => {
  for (const frag of [
    "path === '/vendor/pinets.mjs'",
    'node_modules/pinets/dist/pinets.min.browser.es.js',
    String.raw`/^\/src\/[a-z][a-z\d-]*\.(js|css)$/`,
    String.raw`/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/`,
    String.raw`/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/`,
    "url.host === 'desk'",
  ]) {
    assert.ok(MAIN_SRC.includes(frag), `main.mjs missing resolver fragment: ${frag}`);
  }
});

for (const page of PAGES) {
  test(`${page.name}: every importmap/script src/link href resolves to a non-empty file via app:// rules`, () => {
    assert.ok(existsSync(page.file), `${page.name} must exist`);
    const { refs, importMaps } = collect(readFileSync(page.file, 'utf8'));
    assert.equal(importMaps.length, 1, `${page.name} must have exactly one importmap`);
    assert.ok(refs.some(r => r.kind === 'script[src]'), `${page.name} must load a module script`);
    assert.ok(refs.some(r => r.kind.startsWith('importmap[')), `${page.name} must map importmap entries`);
    for (const ref of refs) {
      assert.ok(ref.url.startsWith('/') && !ref.url.startsWith('//'), `${page.name} ${ref.kind} must be root-absolute app path: ${ref.url}`);
      assert.ok(!/[?#\\]|\.\./.test(ref.url), `${page.name} ${ref.kind} has query/hash/backslash/traversal: ${ref.url}`);
      const target = page.locate(ref.url);
      assert.ok(target, `${page.name} ${ref.kind} ${ref.url} is rejected by the resolver (would 404)`);
      assert.ok(existsSync(target), `${page.name} ${ref.kind} ${ref.url} -> missing file ${target}`);
      assert.ok(statSync(target).isFile() && statSync(target).size > 0, `${page.name} ${ref.kind} ${ref.url} -> empty or non-file ${target}`);
    }
  });

  test(`${page.name}: no external http(s)/ws(s) origins in script src, link href, importmap, or inline script`, () => {
    const { refs, clean } = collect(readFileSync(page.file, 'utf8'));
    for (const ref of refs) {
      assert.ok(!/^[a-z][a-z\d+.-]*:/i.test(ref.url) && !ref.url.startsWith('//'), `${page.name} ${ref.kind} has absolute origin: ${ref.url}`);
    }
    for (const m of clean.matchAll(/<(?:script|link|img|iframe|source|embed|object)\b[^>]*\b(?:src|href|data)\s*=\s*["']([^"']*)["']/gi)) {
      assert.ok(!/^(?:https?|wss?|ftp):|^\/\//i.test(m[1]), `${page.name} loads external resource: ${m[1]}`);
    }
    for (const m of clean.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
      if (/type\s*=\s*["']importmap["']/i.test(m[0])) continue;
      assert.ok(!/\b(?:https?|wss?):\/\//i.test(m[1]), `${page.name} inline script references external origin`);
    }
  });
}

test('root and dist importmaps and script/link sets are identical', () => {
  const sets = PAGES.map(p => {
    const { refs } = collect(readFileSync(p.file, 'utf8'));
    return refs.map(r => `${r.kind}=${r.url}`).sort();
  });
  assert.deepEqual(sets[2], sets[0], 'dist/index.html refs differ from index.html');
  assert.deepEqual(sets[3], sets[1], 'dist/detached.html refs differ from detached.html');
});
