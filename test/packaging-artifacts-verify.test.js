import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER_CONFIG_PATH = join(ROOT_DIR, 'electron', 'electron-builder.json');
const ASAR_PATH = join(ROOT_DIR, 'dist-electron', 'win-unpacked', 'resources', 'app.asar');

function readAsarHeader(path) {
  const fd = openSync(path, 'r');
  try {
    const prefix = Buffer.alloc(16);
    readSync(fd, prefix, 0, 16, 0);
    const jsonLen = prefix.readUInt32LE(12);
    const json = Buffer.alloc(jsonLen);
    readSync(fd, json, 0, jsonLen, 16);
    return JSON.parse(json.toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

function hasEntry(header, relPath) {
  let node = header;
  for (const part of relPath.split('/').filter(Boolean)) {
    if (!node?.files || !Object.hasOwn(node.files, part)) return false;
    node = node.files[part];
  }
  return true;
}

test('electron-builder.json enforces asInvoker and perMachine NSIS with elevation allowed', () => {
  const config = JSON.parse(readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
  assert.equal(config.win?.requestedExecutionLevel, 'asInvoker');
  assert.equal(config.nsis?.perMachine, true);
  assert.equal(config.nsis?.allowElevation, true);
});

test('built app.asar contains required files and excludes forbidden ones', (t) => {
  if (!existsSync(ASAR_PATH)) {
    t.skip('dist-electron/win-unpacked/resources/app.asar not present');
    return;
  }
  const header = readAsarHeader(ASAR_PATH);
  const required = [
    'index.html',
    'detached.html',
    'electron/main.mjs',
    'electron/engine.mjs',
    'electron/preload.cjs',
    'market-service.mjs',
    'src',
    'vendor',
    'feeds',
  ];
  for (const p of required) assert.equal(hasEntry(header, p), true, `asar must contain ${p}`);
  for (const p of ['test', 'bench', '.fast', 'feeds/rankings.mjs', '.env', 'dist']) {
    assert.equal(hasEntry(header, p), false, `asar must not contain ${p}`);
  }

  // These land via extraResources as real files beside app.asar.
  const config = JSON.parse(readFileSync(BUILDER_CONFIG_PATH, 'utf8'));
  const resDir = dirname(ASAR_PATH);
  for (const [from, to] of [
    ['data/market-cap.json', 'data/market-cap.json'],
    ['THIRD_PARTY_LICENSES.txt', 'THIRD_PARTY_LICENSES.txt'],
  ]) {
    assert.ok(
      config.extraResources.some((r) => r.from === from && r.to === to),
      `extraResources must map ${from}`,
    );
    assert.equal(existsSync(join(resDir, to)), true, `resources/${to} must exist`);
  }
});
