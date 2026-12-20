import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER_CONFIG_PATH = join(ROOT_DIR, 'electron', 'electron-builder.json');
const LICENSES_PATH = join(ROOT_DIR, 'THIRD_PARTY_LICENSES.txt');
const PACKAGING_GUIDE_PATH = join(ROOT_DIR, 'electron', 'PACKAGING_GUIDE.md');
const ELECTRON_PKG_PATH = join(ROOT_DIR, 'electron', 'package.json');

const GLOB_META_RE = /[*?[{]/;

function loadBuilderConfig() {
  const raw = readFileSync(BUILDER_CONFIG_PATH, 'utf8');
  return JSON.parse(raw);
}

function assertNonEmptyFile(relPath, label = relPath) {
  const fullPath = join(ROOT_DIR, relPath);
  assert.equal(existsSync(fullPath), true, `${label} must exist at ${relPath}`);
  const stats = statSync(fullPath);
  assert.equal(stats.isFile(), true, `${label} must be a regular file at ${relPath}`);
  assert.ok(stats.size > 0, `${label} must be non-empty at ${relPath}`);
}

test('electron/electron-builder.json parses cleanly and enforces Windows NSIS/asar security settings', () => {
  const config = loadBuilderConfig();
  const electronPkg = JSON.parse(readFileSync(ELECTRON_PKG_PATH, 'utf8'));
  const guide = readFileSync(PACKAGING_GUIDE_PATH, 'utf8');

  assert.equal(config.asar, true, 'asar must be enabled');
  assert.equal(
    config.electronVersion,
    electronPkg.devDependencies?.electron,
    'electronVersion must match electron/package.json',
  );

  assert.equal(
    config.win?.requestedExecutionLevel,
    'asInvoker',
    'win.requestedExecutionLevel must be asInvoker',
  );

  assert.equal(config.nsis?.perMachine, true, 'nsis.perMachine must be true');
  assert.equal(config.nsis?.oneClick, false, 'nsis.oneClick must be false');
  assert.equal(config.nsis?.allowElevation, true, 'nsis.allowElevation must be true');
  assert.equal(
    config.nsis?.allowToChangeInstallationDirectory,
    true,
    'nsis.allowToChangeInstallationDirectory must be true',
  );

  assert.ok(Array.isArray(config.asarUnpack), 'asarUnpack must be an array');
  assert.ok(config.asarUnpack.includes('**/*.node'), 'asarUnpack must include **/*.node');
  assert.ok(config.asarUnpack.includes('**/*.dll'), 'asarUnpack must include **/*.dll');

  assert.ok(guide.includes('perMachine: true'), 'PACKAGING_GUIDE.md must document perMachine: true');
  assert.ok(guide.includes('asar: true'), 'PACKAGING_GUIDE.md must document asar: true');
});

test('every positive non-glob files entry and extraResources.from entry exists and is non-empty', () => {
  const config = loadBuilderConfig();

  assert.ok(Array.isArray(config.files) && config.files.length > 0, 'files must be a non-empty array');
  const positiveNonGlobFiles = config.files.filter(
    (entry) => typeof entry === 'string' && !entry.startsWith('!') && !GLOB_META_RE.test(entry),
  );
  assert.ok(positiveNonGlobFiles.length > 0, 'files must include at least one non-glob entry');

  for (const relPath of positiveNonGlobFiles) {
    assertNonEmptyFile(relPath, `files entry "${relPath}"`);
  }

  assert.ok(
    Array.isArray(config.extraResources) && config.extraResources.length > 0,
    'extraResources must be a non-empty array',
  );

  const resourceSources = new Set();
  for (const resource of config.extraResources) {
    assert.equal(typeof resource?.from, 'string', 'extraResources entry must define string "from"');
    assert.equal(typeof resource?.to, 'string', 'extraResources entry must define string "to"');
    assert.ok(resource.from.length > 0, 'extraResources.from must be non-empty');
    assert.ok(resource.to.length > 0, 'extraResources.to must be non-empty');
    assertNonEmptyFile(resource.from, `extraResources.from "${resource.from}"`);
    resourceSources.add(resource.from);
  }

  const requiredResources = [
    'THIRD_PARTY_LICENSES.txt',
    'data/market-cap.json',
    'node_modules/openalgo-charts/LICENSE',
    'node_modules/openalgo-charts/NOTICE',
    'node_modules/pinets/LICENSE',
    'vendor/open-dom-heatmap/LICENSE',
    'node_modules/fflate/LICENSE',
  ];
  for (const required of requiredResources) {
    assert.ok(resourceSources.has(required), `extraResources must include "${required}"`);
  }

  const licensesText = readFileSync(LICENSES_PATH, 'utf8');
  for (const licensePath of requiredResources.slice(2)) {
    assert.ok(
      licensesText.includes(licensePath),
      `THIRD_PARTY_LICENSES.txt must reference "${licensePath}"`,
    );
  }
});

test('legacy, dev tool, build output, doc/test/bench, map, and d.ts paths are explicitly excluded from files', () => {
  const config = loadBuilderConfig();
  assert.ok(Array.isArray(config.files), 'files must be an array');

  const exclusions = config.files
    .filter((entry) => typeof entry === 'string' && entry.startsWith('!'))
    .map((entry) => entry.slice(1));

  const requiredExclusions = [
    { label: 'server.mjs', pattern: /^server\.mjs$/ },
    { label: 'desktop/', pattern: /^desktop\/\*+/ },
    { label: 'src/desktop-bridge.js', pattern: /^src\/desktop-bridge\.js$/ },
    { label: 'feeds/rankings.mjs', pattern: /^feeds\/rankings\.mjs$/ },
    { label: '@el4cteo', pattern: /(?:^|\/)@el4cteo(?:\/|$)/ },
    { label: 'electron-builder', pattern: /(?:^|\/)electron-builder(?:\/|$)/ },
    { label: 'app-builder-bin', pattern: /(?:^|\/)app-builder-bin(?:\/|$)/ },
    { label: '.vite', pattern: /(?:^|\/)\.vite(?:\/|$)/ },
    { label: '@esbuild', pattern: /(?:^|\/)@esbuild(?:\/|$)/ },
    { label: '@rollup', pattern: /(?:^|\/)@rollup(?:\/|$)/ },
    { label: 'dist/', pattern: /^dist(?:\/|$)/ },
    { label: 'docs/', pattern: /^docs(?:\/|$)/ },
    { label: 'test/', pattern: /^test(?:\/|$)/ },
    { label: 'bench/', pattern: /^bench(?:\/|$)/ },
    { label: '*.map', pattern: /^(?:\*\*\/)?\*\.map$/ },
    { label: '*.d.ts', pattern: /^(?:\*\*\/)?\*\.d\.ts$/ },
  ];

  for (const { label, pattern } of requiredExclusions) {
    assert.ok(
      exclusions.some((entry) => pattern.test(entry)),
      `files must explicitly exclude ${label}`,
    );
  }

  const positiveEntries = config.files.filter(
    (entry) => typeof entry === 'string' && !entry.startsWith('!'),
  );
  for (const forbidden of ['server.mjs', 'desktop', 'src/desktop-bridge.js', 'feeds/rankings.mjs', 'dist', 'docs', 'test', 'bench']) {
    assert.equal(
      positiveEntries.some((entry) => entry === forbidden || entry.startsWith(`${forbidden}/`)),
      false,
      `files must not positively include ${forbidden}`,
    );
  }
});
