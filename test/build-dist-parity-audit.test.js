import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = join(ROOT_DIR, 'dist');
const HTML_PAGES = ['index.html', 'detached.html'];

function readUtf8(relPath) {
  return readFileSync(join(ROOT_DIR, relPath), 'utf8');
}

function assertFileParity(sourceRelPath, distRelPath, label = distRelPath) {
  const srcFull = join(ROOT_DIR, sourceRelPath);
  const distFull = join(ROOT_DIR, distRelPath);
  assert.equal(existsSync(srcFull), true, `Source missing for ${label}: ${sourceRelPath}`);
  assert.equal(existsSync(distFull), true, `Built file missing for ${label}: ${distRelPath}`);
  assert.equal(statSync(srcFull).isFile(), true, `Source is not a regular file: ${sourceRelPath}`);
  assert.equal(statSync(distFull).isFile(), true, `Built target is not a regular file: ${distRelPath}`);

  const srcBytes = readFileSync(srcFull);
  const distBytes = readFileSync(distFull);
  assert.ok(distBytes.length > 0, `Built file must be non-empty: ${distRelPath}`);
  assert.equal(
    Buffer.compare(srcBytes, distBytes),
    0,
    `Parity mismatch between ${sourceRelPath} and ${distRelPath}`,
  );
}

function walkRelativeFiles(baseRelDir) {
  const baseFull = join(ROOT_DIR, baseRelDir);
  assert.equal(existsSync(baseFull), true, `Directory must exist: ${baseRelDir}`);
  assert.equal(statSync(baseFull).isDirectory(), true, `Path must be a directory: ${baseRelDir}`);

  const results = [];
  function visit(currentFull) {
    const entries = readdirSync(currentFull, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(currentFull, entry.name);
      if (entry.isDirectory()) {
        visit(fullPath);
      } else if (entry.isFile()) {
        results.push(relative(baseFull, fullPath).replace(/\\/g, '/'));
      }
    }
  }
  visit(baseFull);
  return results.sort();
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function extractImportMap(filePath, html) {
  const [, importMap] =
    html.match(/<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i) ?? [];
  assert.ok(importMap, `${filePath} is missing the chart <script type="importmap">`);
  const parsed = JSON.parse(importMap);
  assert.ok(parsed && typeof parsed === 'object' && parsed.imports, `${filePath} importmap must define imports`);
  return parsed.imports;
}

function collectExpectedOpenAlgoModules() {
  const modules = new Set();
  for (const page of HTML_PAGES) {
    const html = readUtf8(page);
    for (const mappedPath of Object.values(extractImportMap(page, html))) {
      const match = String(mappedPath).match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
      if (match) modules.add(match[1]);
    }
  }
  assert.ok(modules.size > 0, 'No OpenAlgo entry point found in index.html / detached.html importmaps');

  for (const filename of modules) {
    const source = readUtf8(`node_modules/openalgo-charts/dist/${filename}`);
    for (const [, dependency] of source.matchAll(/["']\.\/([\w.-]+\.mjs)["']/g)) {
      modules.add(dependency);
    }
  }
  return modules;
}

function parseTagAttributes(attrSlice) {
  const attrs = Object.create(null);
  const attrList = [];
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrSlice)) !== null) {
    const rawName = match[1];
    const name = rawName.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = value;
    attrList.push({ rawName, name, value });
  }
  return { attrs, attrList };
}

function collectHtmlElements(html) {
  const clean = stripHtmlComments(html);
  const elements = [];
  const tagRe = /<([a-zA-Z][a-zA-Z\d-]*)(\s[^<>]*?)?>/g;
  let match;
  while ((match = tagRe.exec(clean)) !== null) {
    const tag = match[1].toLowerCase();
    const { attrs, attrList } = parseTagAttributes(match[2] ?? '');
    elements.push({ tag, attrs, attrList, endIndex: tagRe.lastIndex });
  }
  return { clean, elements };
}

test('package.json, electron/package.json, and build.mjs define consistent build and runtime entrypoints', () => {
  const rootPkg = JSON.parse(readUtf8('package.json'));
  const electronPkg = JSON.parse(readUtf8('electron/package.json'));
  const buildScript = readUtf8('build.mjs');

  assert.equal(rootPkg.type, 'module');
  assert.equal(rootPkg.scripts?.build, 'node build.mjs', 'package.json scripts.build must invoke node build.mjs');
  assert.equal(electronPkg.type, 'module');
  assert.equal(electronPkg.main, 'main.mjs', 'electron/package.json main must point to main.mjs');
  assert.equal(existsSync(join(ROOT_DIR, 'electron', electronPkg.main)), true, 'electron/main.mjs must exist');
  assert.ok(typeof electronPkg.devDependencies?.electron === 'string' && electronPkg.devDependencies.electron.length > 0);

  for (const snippet of [
    "['index.html', 'detached.html']",
    "await cp('src', 'dist/src', { recursive: true })",
    "await cp('vendor', 'dist/vendor', { recursive: true })",
    "await copyFile('node_modules/pinets/dist/pinets.min.browser.es.js', 'dist/vendor/pinets.mjs')",
    "await copyFile('node_modules/pinets/LICENSE', 'dist/vendor/PineTS-LICENSE')",
    "await copyFile('THIRD_PARTY_LICENSES.txt', 'dist/THIRD_PARTY_LICENSES.txt')",
    "await copyFile('data/market-cap.json', 'dist/data/market-cap.json')",
  ]) {
    assert.ok(buildScript.includes(snippet), `build.mjs must include expected step: ${snippet}`);
  }
});

test('dist/ matches build.mjs outputs byte-for-byte against root HTML, src/, vendor/, node_modules vendors, licenses, and data/', () => {
  assert.equal(existsSync(DIST_DIR), true, 'dist/ directory must exist');

  const topEntries = readdirSync(DIST_DIR).sort();
  assert.deepEqual(
    topEntries,
    ['THIRD_PARTY_LICENSES.txt', 'data', 'detached.html', 'index.html', 'src', 'vendor'],
    'dist/ top-level entries must match build.mjs output structure',
  );

  for (const page of HTML_PAGES) {
    assertFileParity(page, `dist/${page}`);
  }

  assertFileParity('THIRD_PARTY_LICENSES.txt', 'dist/THIRD_PARTY_LICENSES.txt');
  assertFileParity('data/market-cap.json', 'dist/data/market-cap.json');
  assert.deepEqual(readdirSync(join(DIST_DIR, 'data')), ['market-cap.json'], 'dist/data/ must contain only market-cap.json');
  const marketCapData = JSON.parse(readUtf8('dist/data/market-cap.json'));
  assert.ok(marketCapData && typeof marketCapData === 'object' && Object.keys(marketCapData).length > 0, 'dist/data/market-cap.json must be non-empty JSON');

  const srcFiles = walkRelativeFiles('src');
  const distSrcFiles = walkRelativeFiles('dist/src');
  assert.deepEqual(distSrcFiles, srcFiles, 'dist/src/ file tree must exactly match src/');
  assert.ok(distSrcFiles.includes('style.css'), 'dist/src/style.css must exist (linked as /src/style.css)');
  for (const relFile of srcFiles) {
    assertFileParity(`src/${relFile}`, `dist/src/${relFile}`);
  }

  const vendorFiles = walkRelativeFiles('vendor');
  for (const relFile of vendorFiles) {
    assertFileParity(`vendor/${relFile}`, `dist/vendor/${relFile}`);
  }

  assertFileParity('node_modules/pinets/dist/pinets.min.browser.es.js', 'dist/vendor/pinets.mjs');
  assertFileParity('node_modules/pinets/LICENSE', 'dist/vendor/PineTS-LICENSE');
  assertFileParity('node_modules/openalgo-charts/LICENSE', 'dist/vendor/openalgo/LICENSE');
  assertFileParity('node_modules/openalgo-charts/NOTICE', 'dist/vendor/openalgo/NOTICE');

  const expectedOpenAlgoModules = collectExpectedOpenAlgoModules();
  const distOpenAlgoFiles = walkRelativeFiles('dist/vendor/openalgo');
  const expectedOpenAlgoFiles = [...expectedOpenAlgoModules, 'LICENSE', 'NOTICE'].sort();
  assert.deepEqual(
    distOpenAlgoFiles,
    expectedOpenAlgoFiles,
    'dist/vendor/openalgo/ must contain exactly the transitive importmap modules plus LICENSE and NOTICE',
  );
  for (const modFile of expectedOpenAlgoModules) {
    assertFileParity(`node_modules/openalgo-charts/dist/${modFile}`, `dist/vendor/openalgo/${modFile}`);
  }

  const expectedDistVendorFiles = new Set([
    ...vendorFiles,
    'pinets.mjs',
    'PineTS-LICENSE',
    ...expectedOpenAlgoFiles.map((file) => `openalgo/${file}`),
  ]);
  const actualDistVendorFiles = walkRelativeFiles('dist/vendor');
  assert.deepEqual(
    actualDistVendorFiles,
    [...expectedDistVendorFiles].sort(),
    'dist/vendor/ must not contain stale or unexpected files outside build.mjs outputs',
  );
});

test('dist/index.html and dist/detached.html enforce offline CSP hygiene, local assets, zero external script/link URLs, and zero /api/ refs', () => {
  const mainSource = readUtf8('electron/main.mjs');
  assert.match(
    mainSource,
    /function buildDocumentCsp\(body\)/,
    'electron/main.mjs must define buildDocumentCsp(body) to apply CSP headers on app://desk',
  );
  assert.match(
    mainSource,
    /default-src 'none'; script-src \$\{scriptSrc\}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'/,
    'electron/main.mjs buildDocumentCsp must enforce strict offline CSP directives',
  );

  for (const page of HTML_PAGES) {
    const distPage = `dist/${page}`;
    const html = readUtf8(distPage);
    const { clean, elements } = collectHtmlElements(html);

    // Note: CSP is delivered via electron/main.mjs Content-Security-Policy HTTP response header,
    // which computes a SHA-256 hash for <script type="importmap">...</script>. If a CSP <meta> tag
    // is ever added, ensure it does not weaken directives with unsafe-inline/unsafe-eval or http(s):.
    const cspMetas = elements.filter(
      (el) => el.tag === 'meta' && (el.attrs['http-equiv'] ?? '').toLowerCase() === 'content-security-policy',
    );
    for (const meta of cspMetas) {
      const content = meta.attrs.content ?? '';
      assert.doesNotMatch(content, /unsafe-eval|https?:|http:/i, `${distPage}: CSP meta must not allow unsafe-eval or external schemes`);
      assert.match(content, /default-src\s+'none'/i, `${distPage}: CSP meta must enforce default-src 'none'`);
    }

    const importMapMatch = clean.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    assert.ok(importMapMatch, `${distPage}: must match electron/main.mjs importmap CSP hash selector`);
    const expectedHash = createHash('sha256')
      .update(importMapMatch[1].replace(/\r\n/g, '\n'))
      .digest('base64');
    assert.ok(expectedHash.length > 0, `${distPage}: importmap SHA-256 CSP hash must be computable`);

    const scripts = elements.filter((el) => el.tag === 'script');
    assert.ok(scripts.length >= 2, `${distPage}: expected importmap and module entrypoint script`);
    for (const scriptEl of scripts) {
      const type = (scriptEl.attrs.type ?? '').toLowerCase();
      if (type === 'importmap') {
        assert.equal(Object.hasOwn(scriptEl.attrs, 'src'), false, `${distPage}: importmap script must not have src`);
        continue;
      }
      const src = (scriptEl.attrs.src ?? '').trim();
      assert.ok(src.length > 0, `${distPage}: non-importmap <script> must use src attribute`);
      assert.doesNotMatch(src, /^(?:https?:)?\/\//i, `${distPage}: <script src="${src}"> must not be external http(s)://`);
      const closeIdx = clean.indexOf('</script>', scriptEl.endIndex);
      assert.notEqual(closeIdx, -1, `${distPage}: unclosed <script src="${src}">`);
      assert.equal(clean.slice(scriptEl.endIndex, closeIdx).trim(), '', `${distPage}: external script must have empty body`);

      const resolved = join(DIST_DIR, src.replace(/^\//, ''));
      assert.equal(existsSync(resolved), true, `${distPage}: referenced script missing in dist/: ${src}`);
    }

    const links = elements.filter((el) => el.tag === 'link');
    assert.ok(links.length > 0, `${distPage}: expected local stylesheet <link> tags`);
    for (const linkEl of links) {
      const href = (linkEl.attrs.href ?? '').trim();
      assert.ok(href.length > 0, `${distPage}: <link> must define href`);
      assert.doesNotMatch(href, /^(?:https?:)?\/\//i, `${distPage}: <link href="${href}"> must not be external http(s)://`);
      const resolved = join(DIST_DIR, href.replace(/^\//, ''));
      assert.equal(existsSync(resolved), true, `${distPage}: referenced stylesheet/asset missing in dist/: ${href}`);
    }

    assert.equal(
      elements.some((el) => el.tag === 'style'),
      false,
      `${distPage}: must not contain inline <style> tags`,
    );

    for (const el of elements) {
      for (const attr of el.attrList) {
        assert.doesNotMatch(
          attr.name,
          /^on[a-z]+$/i,
          `${distPage}: <${el.tag}> must not define inline event handler "${attr.rawName}"`,
        );
      }
    }

    assert.equal(/\/api\//i.test(clean), false, `${distPage}: must have zero /api/ references`);
  }
});

test('dist/src/ contains zero /api/ references and zero localhost/127.0.0.1 server URLs', () => {
  const distSrcFiles = walkRelativeFiles('dist/src');
  assert.ok(distSrcFiles.length > 0, 'dist/src/ must not be empty');

  for (const relFile of distSrcFiles) {
    const content = readUtf8(`dist/src/${relFile}`);
    assert.equal(/\/api\//i.test(content), false, `dist/src/${relFile} must not reference /api/`);
    assert.equal(
      /https?:\/\/(?:localhost|127\.0\.0\.1)\b/i.test(content),
      false,
      `dist/src/${relFile} must not reference localhost/127.0.0.1 HTTP servers`,
    );
  }
});
