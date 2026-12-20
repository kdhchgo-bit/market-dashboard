import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(ROOT_DIR, 'src');

function readProjectFile(relPath) {
  return readFileSync(join(ROOT_DIR, relPath), 'utf8');
}

function listSrcFiles(ext) {
  return readdirSync(SRC_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(ext))
    .map((entry) => `src/${entry.name}`)
    .sort();
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findPatternMatches(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const hits = [];
  let match;
  while ((match = re.exec(text)) !== null) {
    hits.push({
      match: match[0],
      line: lineNumberAt(text, match.index),
    });
  }
  return hits;
}

function extractRootCustomProperties(styleCss) {
  const clean = stripCssComments(styleCss);
  const defs = new Set();
  const rootRe = /:root\s*\{([^}]*)\}/g;
  let rootMatch;
  while ((rootMatch = rootRe.exec(clean)) !== null) {
    const body = rootMatch[1];
    const propRe = /(?:^|[;\s])(--[A-Za-z0-9_-]+)\s*:/g;
    let propMatch;
    while ((propMatch = propRe.exec(body)) !== null) {
      defs.add(propMatch[1]);
    }
  }
  return defs;
}

function findUndefinedCssVars(cssText, rootDefs) {
  const clean = stripCssComments(cssText);
  const undefinedRefs = [];
  const varRe = /var\(\s*(--[A-Za-z0-9_-]+)/g;
  let match;
  while ((match = varRe.exec(clean)) !== null) {
    const name = match[1];
    if (!rootDefs.has(name)) {
      undefinedRefs.push({
        name,
        line: lineNumberAt(clean, match.index),
      });
    }
  }
  return undefinedRefs;
}

test('UI & JS static audit: zero /api/ URLs, fetch() calls, EventSource() calls, or legacy "서버" copy', () => {
  const jsFiles = listSrcFiles('.js');
  assert.ok(jsFiles.length > 0, 'Expected active src/*.js files to exist');

  const targetFiles = ['index.html', 'detached.html', ...jsFiles];
  const rules = [
    { label: '/api/ URL string', pattern: /\/api\//i },
    { label: 'fetch() call', pattern: /\bfetch\s*\(/ },
    { label: 'EventSource() call', pattern: /\bEventSource\s*\(/ },
    { label: 'legacy "서버" copy', pattern: /서버/ },
  ];

  const violations = [];
  for (const relPath of targetFiles) {
    const content = readProjectFile(relPath);
    for (const rule of rules) {
      for (const hit of findPatternMatches(content, rule.pattern)) {
        violations.push(`${relPath}:${hit.line} matched ${rule.label} (${JSON.stringify(hit.match)})`);
      }
    }
  }

  assert.deepEqual(violations, [], `Found prohibited patterns:\n${violations.join('\n')}`);
});

test('CSS custom property audit: all var(--...) across src/*.css resolve to :root in src/style.css', () => {
  const styleCss = readProjectFile('src/style.css');
  const rootDefs = extractRootCustomProperties(styleCss);
  assert.ok(rootDefs.size > 0, 'src/style.css must define :root custom properties');

  const cssFiles = listSrcFiles('.css');
  assert.ok(cssFiles.includes('src/style.css'), 'Expected src/style.css in src/*.css');

  const undefinedErrors = [];
  for (const relPath of cssFiles) {
    const css = readProjectFile(relPath);
    for (const missing of findUndefinedCssVars(css, rootDefs)) {
      undefinedErrors.push(`${relPath}:${missing.line} references undefined ${missing.name}`);
    }
  }

  assert.deepEqual(
    undefinedErrors,
    [],
    `Found undefined CSS custom properties in src/*.css:\n${undefinedErrors.join('\n')}`
  );
});

test('settings-panel.js audit: .settings-overlay z-index >= 95 and Escape listener uses capture phase (true)', () => {
  const src = readProjectFile('src/settings-panel.js');

  const overlayRuleMatch = /\.settings-overlay\s*\{([^}]*)\}/.exec(src);
  assert.ok(overlayRuleMatch, 'src/settings-panel.js must define .settings-overlay CSS rule');

  const zIndexMatch = /\bz-index\s*:\s*(\d+)\b/.exec(overlayRuleMatch[1]);
  assert.ok(zIndexMatch, '.settings-overlay rule must define a numeric z-index');

  const zIndex = Number(zIndexMatch[1]);
  assert.ok(
    Number.isInteger(zIndex) && zIndex >= 95,
    `.settings-overlay z-index must be >= 95, got ${zIndex}`
  );

  const keyHandlerMatch = /function\s+handleDocKeyDown\s*\([^)]*\)\s*\{[\s\S]*?\n\s*\}/.exec(src);
  assert.ok(keyHandlerMatch, 'src/settings-panel.js must define handleDocKeyDown(event)');
  assert.match(
    keyHandlerMatch[0],
    /event\.key\s*===\s*['"]Escape['"]/,
    'handleDocKeyDown must handle Escape key'
  );

  const addCaptureMatches = findPatternMatches(
    src,
    /doc\.addEventListener\?\.\(\s*['"]keydown['"]\s*,\s*handleDocKeyDown\s*,\s*true\s*\)/
  );
  assert.equal(
    addCaptureMatches.length,
    1,
    'src/settings-panel.js must register keydown handleDocKeyDown in capture phase (true)'
  );

  const removeCaptureMatches = findPatternMatches(
    src,
    /doc\.removeEventListener\?\.\(\s*['"]keydown['"]\s*,\s*handleDocKeyDown\s*,\s*true\s*\)/
  );
  assert.ok(
    removeCaptureMatches.length >= 1,
    'src/settings-panel.js must remove keydown handleDocKeyDown with capture phase (true)'
  );
});
