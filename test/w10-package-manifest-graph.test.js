import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { isBuiltin } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { minimatch } from 'minimatch';
import { createRouteLocator } from '../shared/app-routes.mjs';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER_CONFIG_PATH = join(ROOT_DIR, 'electron', 'electron-builder.json');

// Web-only script tag in index.html / detached.html intentionally excluded from Electron packages
// (enforced by u11-packaging-deploy.test.js; Electron uses preload.cjs MessagePort bridge).
const INTENTIONAL_WEB_ONLY = new Set(['src/ws-port.js']);

function loadBuilderConfig() {
  return JSON.parse(readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
}

function toPosix(relPath) {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Evaluate electron-builder `files` glob array in order (last match wins).
 */
function isIncludedByBuilder(relPath, patterns) {
  const norm = toPosix(relPath);
  let included = false;
  for (const pat of patterns) {
    if (typeof pat !== 'string') continue;
    const neg = pat.startsWith('!');
    const clean = neg ? pat.slice(1) : pat;
    if (minimatch(norm, clean, { dot: true })) {
      included = !neg;
    }
  }
  return included;
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function extractModuleSpecifiers(source) {
  const code = stripComments(source);
  const specs = new Set();
  const patterns = [
    /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /new\s+Worker\s*\(\s*new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g,
    /new\s+Worker\s*\(\s*['"]([^'"]+)['"]/g,
  ];
  for (const re of patterns) {
    for (const match of code.matchAll(re)) {
      if (match[1]) specs.add(match[1]);
    }
  }
  return [...specs];
}

function parseHtmlPage(htmlRel) {
  const html = readFileSync(join(ROOT_DIR, htmlRel), 'utf8');
  const importMap = {};
  const imMatch = html.match(/<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i);
  if (imMatch) {
    Object.assign(importMap, JSON.parse(imMatch[1]).imports ?? {});
  }
  const assets = [];
  for (const match of html.matchAll(/(?:href|src)=["'](\/[^"'?#]+)["']/g)) {
    assets.push(match[1]);
  }
  return { assets, importMap };
}

function resolveNodePackageEntry(spec) {
  const parts = spec.startsWith('@') ? spec.split('/').slice(0, 2) : [spec.split('/')[0]];
  const pkgName = parts.join('/');
  const subpath = spec.slice(pkgName.length);
  const pkgDir = join(ROOT_DIR, 'node_modules', pkgName);
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) return null;

  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  const exp = pkgJson.exports;
  let resolved = null;
  if (exp) {
    const key = subpath ? `.${subpath}` : '.';
    const entry = exp[key];
    if (typeof entry === 'string') {
      resolved = entry;
    } else if (entry && typeof entry === 'object') {
      const nodeBranch = entry.node ?? entry.import ?? entry.default;
      if (typeof nodeBranch === 'string') {
        resolved = nodeBranch;
      } else if (nodeBranch && typeof nodeBranch === 'object') {
        const imp = nodeBranch.import ?? nodeBranch.default;
        resolved = typeof imp === 'string' ? imp : imp?.default ?? null;
      }
    }
  }
  if (!resolved && !subpath) {
    resolved = pkgJson.module || pkgJson.main || null;
  }
  return {
    pkgJsonRel: toPosix(join('node_modules', pkgName, 'package.json')),
    entryRel: resolved ? posix.normalize(posix.join('node_modules', pkgName, resolved)) : null,
  };
}

function collectProductionPackages() {
  const lock = JSON.parse(readFileSync(join(ROOT_DIR, 'package-lock.json'), 'utf8'));
  const prod = new Set();
  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath || meta?.dev) continue;
    if (pkgPath.startsWith('node_modules/')) prod.add(pkgPath);
  }
  return prod;
}

function walkPackagedCandidates() {
  const prodPkgs = collectProductionPackages();
  const files = [];
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      const rel = toPosix(relative(ROOT_DIR, full));
      if (rel === '.git') continue;
      if (rel === 'node_modules') {
        for (const pkg of prodPkgs) {
          const pkgDir = join(ROOT_DIR, pkg);
          if (existsSync(pkgDir)) walk(pkgDir);
        }
        continue;
      }
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) files.push({ rel, size: statSync(full).size });
    }
  }
  walk(ROOT_DIR);
  return files;
}

test('W10-1: Node runtime import graph from Electron entrypoints is fully included in electron-builder.json', () => {
  const config = loadBuilderConfig();
  const visited = new Map();
  const queue = [];

  const enqueue = (rel, from, walk = true) => {
    const norm = toPosix(rel);
    if (!visited.has(norm)) {
      visited.set(norm, new Set([from]));
      if (walk) queue.push(norm);
    } else {
      visited.get(norm).add(from);
    }
  };

  // Electron main, utility engine process, preload, and required manifests
  enqueue('electron/main.mjs', '<entry>');
  enqueue('electron/engine.mjs', '<entry>');
  enqueue('electron/preload.cjs', '<entry>');
  enqueue('electron/package.json', '<entry>', false);
  enqueue('package.json', '<entry>', false);

  while (queue.length > 0) {
    const rel = queue.shift();
    const full = join(ROOT_DIR, rel);
    assert.equal(existsSync(full), true, `Node runtime dependency missing on disk: ${rel}`);
    const source = readFileSync(full, 'utf8');
    for (const spec of extractModuleSpecifiers(source)) {
      if (isBuiltin(spec) || spec === 'electron' || spec.startsWith('http://') || spec.startsWith('https://')) {
        continue;
      }
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = posix.normalize(posix.join(posix.dirname(rel), spec));
        enqueue(target, rel);
      } else {
        const resolved = resolveNodePackageEntry(spec);
        assert.ok(resolved?.entryRel, `Unable to resolve bare package "${spec}" imported by ${rel}`);
        enqueue(resolved.pkgJsonRel, rel, false);
        enqueue(resolved.entryRel, rel);
      }
    }
  }

  const missingInPackage = [];
  for (const [rel, froms] of visited.entries()) {
    if (!isIncludedByBuilder(rel, config.files)) {
      missingInPackage.push(`${rel} (imported by ${[...froms].join(', ')})`);
    }
  }
  assert.deepEqual(
    missingInPackage,
    [],
    `Node runtime files excluded from electron-builder.json:\n${missingInPackage.join('\n')}`,
  );
  assert.ok(visited.size >= 25, `Expected full Node graph (>= 25 files), got ${visited.size}`);
});

test('W10-2: Renderer import graph, Web Workers, vendor catalogs, and static assets are all included in electron-builder.json', () => {
  const config = loadBuilderConfig();
  const locate = createRouteLocator({ root: ROOT_DIR, here: join(ROOT_DIR, 'electron'), protoMode: false });

  const indexPage = parseHtmlPage('index.html');
  const detachedPage = parseHtmlPage('detached.html');
  const importMap = { ...indexPage.importMap, ...detachedPage.importMap };

  const visited = new Map();
  const queue = [];

  const enqueue = (rel, from, isCode = false) => {
    const norm = toPosix(rel);
    if (!visited.has(norm)) {
      visited.set(norm, new Set([from]));
      if (isCode) queue.push(norm);
    } else {
      visited.get(norm).add(from);
    }
  };

  const mapUrl = (urlPath) => {
    const resolved = locate(urlPath);
    if (!resolved) return null;
    return toPosix(relative(ROOT_DIR, resolved));
  };

  // HTML entrypoints + static routes served by app://desk
  enqueue('index.html', '<entry>', false);
  enqueue('detached.html', '<entry>', false);
  for (const staticRoute of ['/favicon.ico', '/icon.png', '/icon.svg', '/THIRD_PARTY_LICENSES.txt']) {
    const rel = mapUrl(staticRoute);
    assert.ok(rel, `Static route ${staticRoute} must resolve`);
    enqueue(rel, `app://desk${staticRoute}`, false);
  }

  for (const [pageRel, page] of [['index.html', indexPage], ['detached.html', detachedPage]]) {
    for (const assetUrl of page.assets) {
      const rel = mapUrl(assetUrl);
      assert.ok(rel, `${pageRel} references unroutable asset: ${assetUrl}`);
      enqueue(rel, pageRel, /\.(m?js)$/.test(rel));
    }
  }

  // All importmap targets must also be traced (including lazy widget chunks in openalgo-charts)
  for (const [spec, urlPath] of Object.entries(importMap)) {
    const rel = mapUrl(urlPath);
    assert.ok(rel, `Importmap entry "${spec}" -> "${urlPath}" must resolve`);
    enqueue(rel, `importmap:${spec}`, true);
  }

  // Dynamic indicator catalog modules loaded via template literal in vendor/lwc-indicators/loader.mjs
  for (const sub of ['standard', 'community']) {
    const dir = join(ROOT_DIR, 'vendor', 'lwc-indicators', sub);
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith('.mjs')) {
        enqueue(`vendor/lwc-indicators/${sub}/${ent.name}`, 'vendor/lwc-indicators/loader.mjs', true);
      }
    }
  }

  while (queue.length > 0) {
    const rel = queue.shift();
    if (INTENTIONAL_WEB_ONLY.has(rel)) continue;
    const full = join(ROOT_DIR, rel);
    assert.equal(existsSync(full), true, `Renderer/worker dependency missing on disk: ${rel}`);
    const source = readFileSync(full, 'utf8');
    for (const spec of extractModuleSpecifiers(source)) {
      if (spec.startsWith('http://') || spec.startsWith('https://') || spec.startsWith('data:') || spec.includes('${')) {
        continue;
      }
      let target = null;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        target = posix.normalize(posix.join(posix.dirname(rel), spec));
      } else if (spec.startsWith('/')) {
        target = mapUrl(spec);
        assert.ok(target, `Unroutable absolute URL "${spec}" referenced by ${rel}`);
      } else if (importMap[spec]) {
        target = mapUrl(importMap[spec]);
      }
      if (target) {
        enqueue(target, rel, /\.(m?js)$/.test(target));
      }
    }
  }

  // Verify all 3 Web Workers were discovered by the graph
  for (const workerRel of [
    'src/study-worker.js',
    'vendor/open-dom-heatmap/worker.js',
    'vendor/flowmap-gl/viewWorkerRuntime.mjs',
  ]) {
    assert.equal(visited.has(workerRel), true, `Worker must be reachable in runtime graph: ${workerRel}`);
  }

  const missingInPackage = [];
  for (const [rel, froms] of visited.entries()) {
    if (INTENTIONAL_WEB_ONLY.has(rel)) continue;
    if (!isIncludedByBuilder(rel, config.files)) {
      missingInPackage.push(`${rel} (referenced by ${[...froms].join(', ')})`);
    }
  }
  assert.deepEqual(
    missingInPackage,
    [],
    `Renderer/worker/asset files excluded from electron-builder.json:\n${missingInPackage.join('\n')}`,
  );
  assert.ok(visited.size >= 150, `Expected full renderer+vendor graph (>= 150 files), got ${visited.size}`);
});

test('W10-3: Oversized unused node_modules bundles and docs/types are excluded and packaged payload stays lean', () => {
  const config = loadBuilderConfig();
  const candidates = walkPackagedCandidates();
  const packaged = candidates.filter((f) => isIncludedByBuilder(f.rel, config.files));
  const packagedSet = new Set(packaged.map((f) => f.rel));

  const mustExclude = [
    'node_modules/pinets/dist/pinets.min.es.js',
    'node_modules/pinets/dist/pinets.min.browser.js',
    'node_modules/pinets/dist/pinets.min.cjs',
    'node_modules/acorn/dist/acorn.js',
    'node_modules/acorn/dist/acorn.mjs',
    'node_modules/astring/dist/astring.js',
    'node_modules/openalgo-charts/dist/openalgo-charts.trade.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.webgl.mjs',
    'node_modules/fflate/esm/browser.js',
    'node_modules/fflate/esm/index.d.mts',
    'node_modules/openalgo-charts/README.md',
    'node_modules/pinets/README.md',
  ];
  for (const rel of mustExclude) {
    assert.equal(packagedSet.has(rel), false, `Unused oversized file must be excluded: ${rel}`);
  }

  const mustInclude = [
    'node_modules/pinets/dist/pinets.min.browser.es.js',
    'node_modules/fflate/esm/index.mjs',
    'node_modules/fflate/package.json',
    'node_modules/openalgo-charts/dist/openalgo-charts.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.widget.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.draw.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.indicators.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.profile.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.transform.mjs',
    'node_modules/openalgo-charts/dist/openalgo-charts.workspace.mjs',
  ];
  for (const rel of mustInclude) {
    assert.equal(packagedSet.has(rel), true, `Required runtime package file must be included: ${rel}`);
  }

  const totalBytes = packaged.reduce((sum, f) => sum + f.size, 0);
  assert.ok(
    totalBytes < 8 * 1024 * 1024,
    `Packaged app.asar payload should stay under 8 MB after excluding unused bundles, got ${(totalBytes / 1024 / 1024).toFixed(2)} MB`,
  );
});

test('W10-4: Packaged layout materialized from electron-builder.json rules boots engine, fflate, pinets, and app routes', async (t) => {
  const config = loadBuilderConfig();
  const outDir = mkdtempSync(join(tmpdir(), 'md-w10-pkg-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'md-w10-data-'));
  t.after(() => {
    rmSync(outDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  });

  const candidates = walkPackagedCandidates();
  for (const { rel } of candidates) {
    if (!isIncludedByBuilder(rel, config.files)) continue;
    const dst = join(outDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(ROOT_DIR, rel), dst);
  }
  for (const res of config.extraResources) {
    const dst = join(outDir, 'resources', res.to);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(ROOT_DIR, res.from), dst);
  }

  // Confirm pruned packages are physically absent in materialized package
  assert.equal(existsSync(join(outDir, 'node_modules/acorn')), false);
  assert.equal(existsSync(join(outDir, 'node_modules/astring')), false);
  assert.equal(existsSync(join(outDir, 'node_modules/pinets/dist/pinets.min.es.js')), false);
  assert.equal(existsSync(join(outDir, 'node_modules/fflate/esm/browser.js')), false);

  // 1. Engine + fflate Node ESM boot cleanly
  const svcMod = await import(pathToFileURL(join(outDir, 'market-service.mjs')).href);
  const engine = svcMod.createMarketEngine({
    dataDirectory: dataDir,
    bundledRanksFile: join(outDir, 'resources/data/market-cap.json'),
  });
  t.after(() => engine.close?.());
  const status = await engine.call('access.get', {});
  assert.equal(typeof status, 'object');

  // 2. pinets browser ESM bundle loads standalone without acorn/acorn-walk/astring
  const pinetsMod = await import(
    pathToFileURL(join(outDir, 'node_modules/pinets/dist/pinets.min.browser.es.js')).href
  );
  assert.equal(typeof pinetsMod.PineTS, 'function', 'pinets.min.browser.es.js must export PineTS');

  // 3. Route locator resolves all key app://desk URLs inside materialized package
  const locate = createRouteLocator({ root: outDir, here: join(outDir, 'electron'), protoMode: false });
  const keyRoutes = [
    '/',
    '/detached',
    '/favicon.ico',
    '/icon.png',
    '/icon.svg',
    '/THIRD_PARTY_LICENSES.txt',
    '/src/main.js',
    '/src/detached.js',
    '/src/study-worker.js',
    '/vendor/pinets.mjs',
    '/vendor/openalgo/openalgo-charts.mjs',
    '/vendor/openalgo/openalgo-charts.widget.mjs',
    '/vendor/open-dom-heatmap/worker.js',
    '/vendor/flowmap-gl/viewWorkerRuntime.mjs',
    '/vendor/oakscript/index.mjs',
    '/vendor/lwc-indicators/loader.mjs',
  ];
  for (const route of keyRoutes) {
    const target = locate(route);
    assert.ok(target && existsSync(target), `Packaged route ${route} must resolve to existing file`);
  }
});
