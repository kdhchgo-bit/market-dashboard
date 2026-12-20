import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readUtf8 = (relPath) => readFileSync(join(ROOT_DIR, relPath), 'utf8');

test('V06-1: .gitignore covers runtime data, secrets, DB/WAL, logs, temp/corrupt files, and internal folders', () => {
  const gitignore = readUtf8('.gitignore');
  const lines = new Set(
    gitignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  );

  const requiredPatterns = [
    'node_modules/',
    'electron/node_modules/',
    'dist/',
    'dist-electron/',
    '.env',
    '.env.*',
    '!.env.example',
    'data/alerts.local*.json*',
    'data/order-history.local*.sqlite*',
    'data/service-data/',
    'data/backfill-cache/',
    'data/logs/',
    'data/settings.json',
    'data/secrets*.json',
    'data/service-token.json',
    'data/storage-quota.json',
    'data/heatmap-*.json',
    '*.sqlite',
    '*.sqlite-wal',
    '*.sqlite-shm',
    '*.enc',
    '*.log',
    '*.log.*',
    '*.tmp',
    '.tmp-*',
    '*.bak',
    '*.corrupt-*',
    '_gemini/',
    '.fast/',
  ];

  for (const pattern of requiredPatterns) {
    assert.ok(lines.has(pattern), `.gitignore must include "${pattern}"`);
  }
});

test('V06-2: electron/electron-builder.json excludes dev demos, unused legacy modules, vendor provenance docs, and runtime artifacts', () => {
  const config = JSON.parse(readUtf8('electron/electron-builder.json'));
  const files = new Set(config.files ?? []);

  const requiredV06Exclusions = [
    '!src/heatmap-pro/demo.html',
    '!src/split-chart.js',
    '!vendor/**/ORIGIN.md',
    '!electron/package-lock.json',
    '!data/service-data/**/*',
    '!data/backfill-cache/**/*',
    '!data/alerts.local*.json*',
    '!data/order-history.local*.sqlite*',
    '!**/*.tmp',
    '!**/*.bak',
    '!**/*.corrupt-*',
  ];

  for (const pattern of requiredV06Exclusions) {
    assert.ok(files.has(pattern), `electron-builder.json files must exclude "${pattern}"`);
  }

  // Ensure core runtime entries remain intact.
  for (const required of ['index.html', 'detached.html', 'electron/main.mjs', 'market-service.mjs', 'src/**/*']) {
    assert.ok(files.has(required), `electron-builder.json files must keep "${required}"`);
  }
});

test('V06-3: README.md and docs/REPO_STRUCTURE.md document repository layout and use LF line endings', () => {
  assert.equal(existsSync(join(ROOT_DIR, 'docs/REPO_STRUCTURE.md')), true, 'docs/REPO_STRUCTURE.md must exist');

  const readme = readUtf8('README.md');
  const repoStructure = readUtf8('docs/REPO_STRUCTURE.md');

  assert.ok(readme.includes('## 저장소 구조'), 'README.md must include a 저장소 구조 section');
  assert.ok(readme.includes('docs/REPO_STRUCTURE.md'), 'README.md must link to docs/REPO_STRUCTURE.md');

  for (const dirName of ['src/', 'feeds/', 'electron/', 'server/', 'shared/', 'mcp/', 'vendor/', 'data/', 'docs/', 'bench/', 'test/']) {
    assert.ok(repoStructure.includes(`\`${dirName}\``), `docs/REPO_STRUCTURE.md must document ${dirName}`);
  }

  for (const relPath of ['.gitignore', 'electron/electron-builder.json', 'README.md', 'docs/REPO_STRUCTURE.md', 'test/v06-repo-hygiene.test.js']) {
    assert.equal(readUtf8(relPath).includes('\r\n'), false, `${relPath} must use LF line endings`);
  }
});
